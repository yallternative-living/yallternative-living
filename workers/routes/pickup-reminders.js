/**
 * @fileoverview Automated 24-hour pre-market transactional pickup reminders.
 *
 *   runPickupReminders(env, ctx, now)  the hourly cron's once-a-day pass
 *
 * Scans `events.upcoming` from `assets/data/events.json` for markets starting
 * tomorrow in `America/New_York`, matches them to paid, active pickup orders
 * (`delivery = 'pickup'` and `status IN ('processing', 'paid')`) in D1 without
 * an active `cancel_order` or `convert_to_shipping` request, and sends one
 * transactional reminder email per `(session_id, market_id)` via Resend.
 *
 * TRANSACTIONAL, NOT MARKETING
 * Paid pickup buyers are owed the market hours, venue, directions, and
 * order-management link for an order they paid to collect. Reminders still send
 * to buyers who opted out of marketing emails, while skipping hard-bounced or
 * invalid addresses via `suppressionReason`.
 *
 * ZERO PII IN D1 OR LOGS
 * Idempotency is recorded in `order_emails` keyed by
 * `pickup-reminder:<session_id>:<market_id>` (swept after 90 days by the
 * existing `order-email sweep`). Console logs record only counts and the day.
 */

import { escapeHtml, intOr, resolveSiteOrigin } from "./http.js";
import { ensureSchema } from "../state/migrations.js";
import { claimDaily, nyClock, setJobState, withD1Retry } from "../state/job-state.js";
import { loadEvents, loadSiteSettings } from "../state/site-data.js";
import { emailForHash, shortOrderRef } from "../state/orders.js";
import { getOrderSignal, suppressionReason } from "../state/retention.js";
import {
  orderEmailSent,
  PICKUP_REMINDER,
  pickupReminderSendId,
  recordOrderEmail
} from "../state/order-emails.js";
import {
  addDays,
  DEFAULT_REMINDER_HOUR,
  eventsStartingOn,
  eventStartDay,
  MARKET_REMINDER_BATCH
} from "./market-alerts.js";
import { pickupEventLocation, pickupGoogleMapsUrl, pickupLabelFor } from "./stripe-webhook.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailLink,
  emailP,
  renderEmailButton,
  renderEmailShell,
  renderKeyValueTable
} from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";

/** The job's row in `job_state`. */
export const PICKUP_REMINDER_JOB = "pickup-reminders";

/** Cap per cron invocation, matching `MARKET_REMINDER_BATCH`. */
export const PICKUP_REMINDER_BATCH = MARKET_REMINDER_BATCH;

/** Copy used when `site.automations.pickupReminderIntro` is empty. */
export const DEFAULT_PICKUP_REMINDER_INTRO =
  "Quick reminder that your local market pickup is tomorrow! Your order will be packed and waiting at the Y'allternative Living table — look for the rainbow-stag banner.";

/**
 * Checks whether a persisted `orders` row's `pickup_market` matches `market`.
 */
export function orderMatchesPickupMarket(orderRow, market) {
  const stored = String((orderRow && (orderRow.pickup_market || orderRow.pickupMarket)) || "")
    .trim()
    .toLowerCase();
  if (!stored || !market || typeof market !== "object") return false;
  const label = pickupLabelFor(market).trim().toLowerCase();
  if (label && stored === label) return true;
  const id = String(market.id || "")
    .trim()
    .toLowerCase();
  return Boolean(id && stored === id);
}

/**
 * Transactional 24-hour pickup reminder email with market name, date/hours,
 * venue address, Google Maps directions, short order ref, pickup note, and
 * clean `/orders.html` link (no PII or tokens in URL).
 */
export function pickupReminderEmail(market, orderRef, siteOrigin, intro) {
  const origin = resolveSiteOrigin(siteOrigin);
  const name = String((market && market.name) || "Your Local Market Pick-Up")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const rawWhen = String(
    (market && market.dateLabel) || eventStartDay(market) || "tomorrow"
  ).trim();
  const hours = String((market && (market.hours || market.time)) || "").trim();
  const when = hours && !rawWhen.includes(hours) ? `${rawWhen} (${hours})` : rawWhen;
  const where = pickupEventLocation(market);
  const mapsUrl = pickupGoogleMapsUrl(market);
  const note = String((market && market.note) || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const ordersUrl = `${origin}/orders.html`;
  const lead = (typeof intro === "string" && intro.trim()) || DEFAULT_PICKUP_REMINDER_INTRO;

  const detailRows = [
    ["Market", name],
    ["When", when],
    ...(where ? [["Where", where]] : []),
    ...(orderRef ? [["Order", `#${orderRef}`]] : []),
    ...(note ? [["Pickup note", note]] : [])
  ];

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    renderKeyValueTable(detailRows, {
      width: 96,
      margin: "8px 0 12px",
      pad: 6,
      nowrap: true
    }) +
    (mapsUrl ? emailP(emailLink(mapsUrl, "Get directions")) : "") +
    renderEmailButton(ordersUrl, "Manage your pickup") +
    emailP(
      `Can't make it tomorrow? Visit ${emailLink(ordersUrl, "Your Orders")} to move your pickup to another upcoming market, switch to US shipping, or cancel before market day.`,
      { muted: true, margin: "0" }
    );

  const html = renderEmailShell({
    preheader: `Reminder: pick up your order tomorrow at ${name} (${when}).`,
    heading: `Tomorrow: ${name}`,
    bodyHtml
  });

  const textLines = [
    `Tomorrow: ${name}`,
    "",
    lead,
    "",
    ...detailRows.map((r) => `${r[0]}: ${r[1]}`),
    ""
  ];
  if (mapsUrl) textLines.push(`Directions: ${mapsUrl}`);
  textLines.push(
    `Manage your pickup (reschedule, switch to shipping, or cancel): ${ordersUrl}`,
    "",
    "— Y'allternative Living, Landrum, SC"
  );

  return {
    subject: `Pickup reminder: ${name} is tomorrow`,
    html,
    text: textLines.join("\n") + "\n"
  };
}

async function resolveBuyerEmailForOrder(db, orderRow) {
  const signal = await getOrderSignal(db, orderRow.session_id);
  if (signal && typeof signal.email === "string" && signal.email.trim()) {
    return signal.email.trim();
  }
  if (orderRow.email_hash) {
    const byHash = await emailForHash(db, orderRow.email_hash);
    if (typeof byHash === "string" && byHash.trim()) {
      return byHash.trim();
    }
  }
  return "";
}

/**
 * Sends the 24-hour transactional pickup reminder for every upcoming market
 * starting tomorrow in `America/New_York`.
 *
 * @returns {Promise<{reason: string, day?: string, markets?: number, sent?: number,
 *                    skipped?: number, failed?: number, truncated?: boolean}>}
 */
export async function runPickupReminders(env, ctx, now = Date.now()) {
  const db = env && env.STATE_DB;
  if (!db) return { reason: "no-database" };

  const site = await loadSiteSettings(env, ctx);
  if (site.enablePickupReminders === false) return { reason: "disabled" };

  const automations =
    (site.automations && typeof site.automations === "object" && site.automations) || {};
  const hourOpts = { max: 23, rejectBlank: true };
  const fallbackHour = intOr(automations.marketReminderHour, DEFAULT_REMINDER_HOUR, hourOpts);
  const hour = intOr(automations.pickupReminderHour, fallbackHour, hourOpts);
  const clock = nyClock(now);
  if (clock.hour < hour) return { reason: "too-early", day: clock.day };

  if (!env.RESEND_API_KEY) {
    console.log("pickup-reminders: RESEND_API_KEY is not set -- no reminders sent");
    return { reason: "unconfigured", day: clock.day };
  }

  await ensureSchema(db);
  const claimed = await claimDaily(db, PICKUP_REMINDER_JOB, hour, now);
  if (!claimed) return { reason: "already-ran", day: clock.day };

  const tomorrow = addDays(clock.day, 1);
  let result;
  try {
    const markets = eventsStartingOn(await loadEvents(env, ctx), tomorrow);
    result = {
      reason: "ran",
      day: clock.day,
      markets: markets.length,
      sent: 0,
      skipped: 0,
      failed: 0,
      truncated: false
    };
    if (!markets.length) return { ...result, reason: "no-market-tomorrow" };

    const pendingOrdersRes = await withD1Retry(
      () =>
        db
          .prepare(
            "SELECT o.session_id, o.email_hash, o.pickup_market FROM orders o " +
              "WHERE o.delivery = 'pickup' AND LOWER(o.status) IN ('processing', 'paid', 'ready_for_pickup') " +
              "AND o.pickup_market IS NOT NULL AND TRIM(o.pickup_market) != '' " +
              "AND NOT EXISTS ( " +
              "SELECT 1 FROM order_change_requests ocr WHERE ocr.session_id = o.session_id " +
              "AND ( " +
              "(ocr.request_type IN ('cancel_order', 'convert_to_shipping') AND LOWER(ocr.status) != 'rejected') " +
              "OR (ocr.request_type = 'reschedule_pickup' AND LOWER(ocr.status) = 'pending') " +
              ") ) " +
              "ORDER BY o.created ASC, o.session_id ASC"
          )
          .all(),
      { label: "pickup-reminders:select-orders" }
    );
    const activeOrders = (pendingOrdersRes && pendingOrdersRes.results) || [];
    if (!activeOrders.length) return result;

    const config = retentionConfig(env);
    const intro = String(automations.pickupReminderIntro || DEFAULT_PICKUP_REMINDER_INTRO).trim();
    let budget = PICKUP_REMINDER_BATCH;

    for (const market of markets) {
      const marketId = String(market.id || "").trim();
      if (!marketId) continue;
      const matchedOrders = activeOrders.filter((row) => orderMatchesPickupMarket(row, market));

      for (const orderRow of matchedOrders) {
        const sendId = pickupReminderSendId(orderRow.session_id, marketId);
        const alreadySent = await withD1Retry(() => orderEmailSent(db, PICKUP_REMINDER, sendId), {
          label: "pickup-reminders:check-sent"
        });
        if (alreadySent) continue;

        const buyerEmail = await resolveBuyerEmailForOrder(db, orderRow);
        if (!buyerEmail) {
          result.skipped++;
          continue;
        }

        if (budget <= 0) {
          result.truncated = true;
          break;
        }

        const reason = await suppressionReason(db, buyerEmail);
        if (reason === "bounce" || reason === "invalid") {
          result.skipped++;
          continue;
        }

        const orderRef = shortOrderRef(orderRow.session_id);
        const message = pickupReminderEmail(market, orderRef, config.siteOrigin, intro);
        const idempotencyKey = `pickup-reminder-${orderRow.session_id}-${marketId}`.slice(0, 255);

        let delivery;
        try {
          delivery = await sendEmail(
            env,
            {
              from: fromAddress(env),
              to: buyerEmail,
              reply_to: CANONICAL_ORDERS_EMAIL,
              subject: message.subject,
              html: message.html,
              text: message.text
            },
            idempotencyKey
          );
        } catch (err) {
          delivery = { ok: false, status: 0, error: err && err.message };
        }
        budget--;

        if (!delivery || !delivery.ok) {
          result.failed++;
          console.error(
            `pickup-reminders: send refused for ${orderRow.session_id} (${(delivery && delivery.status) || "error"})`
          );
          continue;
        }

        await withD1Retry(() => recordOrderEmail(db, PICKUP_REMINDER, sendId, now), {
          label: "pickup-reminders:record-sent"
        });
        result.sent++;
      }

      if (result.truncated) break;
    }
  } catch (err) {
    try {
      await setJobState(db, PICKUP_REMINDER_JOB, `${clock.day}:partial`, now, { attempts: 1 });
    } catch (rollbackErr) {
      console.warn(
        "pickup-reminders: could not roll back daily marker:",
        rollbackErr && rollbackErr.message
      );
    }
    throw err;
  }

  if (result.truncated || result.failed) {
    await setJobState(db, PICKUP_REMINDER_JOB, `${clock.day}:partial`, now);
  }
  console.log(
    `pickup-reminders: ${result.day} -> ${result.sent} sent, ${result.skipped} skipped, ` +
      `${result.failed} failed${result.truncated || result.failed ? ", more queued for the next tick" : ""}`
  );
  return result;
}

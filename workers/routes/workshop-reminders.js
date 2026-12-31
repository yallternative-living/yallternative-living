/**
 * @fileoverview Automated 24-hour pre-workshop transactional reminders.
 *
 *   runWorkshopReminders(env, ctx, now)  the hourly cron's once-a-day pass
 *
 * Scans `events.workshops` from `assets/data/events.json` for workshops whose
 * start date matches tomorrow in `America/New_York`, matches them to paid,
 * active workshop orders (`delivery = 'workshop'` and `status = 'processing'`)
 * in D1 without an active `cancel_order` hold, and sends one transactional
 * reminder email per `(session_id, workshop_id)` via Resend.
 *
 * TRANSACTIONAL, NOT MARKETING
 * Paid attendees are owed the time, venue, directions, and seat-management
 * link for a class they bought. Reminders still send to buyers who opted out
 * of marketing emails, but skip hard-bounced or invalid addresses via
 * `suppressionReason`.
 *
 * ZERO PII IN D1 OR LOGS
 * Idempotency is recorded in `order_emails` keyed by
 * `workshop-reminder:<session_id>:<workshop_id>` (swept after 90 days by the
 * existing `order-email sweep`). Console logs record only counts and the day.
 */

import { escapeHtml, intOr, resolveSiteOrigin } from "./http.js";
import { ensureSchema } from "../state/migrations.js";
import { claimDaily, nyClock, setJobState, withD1Retry } from "../state/job-state.js";
import { loadEvents, loadSiteSettings } from "../state/site-data.js";
import { TICKET_ID_PREFIX, workshopIdOf } from "../state/tickets.js";
import { emailForHash, shortOrderRef } from "../state/orders.js";
import { getOrderSignal, hashEmail, suppressionReason } from "../state/retention.js";
import { getConfirmedAttendeesForWorkshop } from "../state/workshop-attendees.js";
import {
  orderEmailSent,
  recordOrderEmail,
  WORKSHOP_REMINDER,
  workshopReminderSendId
} from "../state/order-emails.js";
import {
  addDays,
  DEFAULT_REMINDER_HOUR,
  eventStartDay,
  MARKET_REMINDER_BATCH
} from "./market-alerts.js";
import {
  pickupEventLocation,
  pickupGoogleMapsUrl,
  workshopGoogleCalendarUrl
} from "./stripe-webhook.js";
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
export const WORKSHOP_REMINDER_JOB = "workshop-reminders";

/** Cap per cron invocation, matching `MARKET_REMINDER_BATCH`. */
export const WORKSHOP_REMINDER_BATCH = MARKET_REMINDER_BATCH;

/** Copy used when `site.automations.workshopReminderIntro` is empty. */
export const DEFAULT_WORKSHOP_REMINDER_INTRO =
  "Quick reminder that your workshop is tomorrow! We'll have all your supplies ready and waiting.";

/** Workshops in `events.workshops` that start on `day` (America/New_York). */
export function workshopsStartingOn(events, day) {
  const list = (events && Array.isArray(events.workshops) && events.workshops) || [];
  return list.filter((ev) => ev && workshopIdOf(ev) && eventStartDay(ev) === day);
}

/**
 * Checks whether a persisted `orders` row includes a ticket for `workshopId`.
 * Matches `productId === "ticket-<workshopId>"` (or `productId === workshopId`
 * when `kind === "ticket"`).
 */
export function orderMatchesWorkshop(orderRow, workshopId) {
  const wid = String(workshopId || "").trim();
  if (!orderRow || !wid) return false;
  let items = orderRow.items;
  if (!Array.isArray(items)) {
    try {
      items = JSON.parse(String(orderRow.line_items_json || "[]"));
    } catch {
      items = [];
    }
  }
  if (!Array.isArray(items) || !items.length) return false;
  const expectedTicketId = `${TICKET_ID_PREFIX}${wid}`;
  return items.some((item) => {
    if (!item || typeof item !== "object") return false;
    const pid = String(item.productId || "").trim();
    if (pid === expectedTicketId) return true;
    const kind = String(item.kind || "")
      .trim()
      .toLowerCase();
    return kind === "ticket" && pid === wid;
  });
}

/**
 * Transactional 24-hour workshop reminder email with venue address, Google Maps
 * directions, Google Calendar link, and `/orders.html` seat-management link.
 */
export function workshopReminderEmail(workshop, orderRef, siteOrigin, intro) {
  const origin = resolveSiteOrigin(siteOrigin);
  const name = String((workshop && workshop.name) || "Your Y'allternative Living Workshop")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const when = String(
    (workshop && workshop.dateLabel) || eventStartDay(workshop) || "tomorrow"
  ).trim();
  const where = pickupEventLocation(workshop);
  const mapsUrl = pickupGoogleMapsUrl(workshop);
  const calUrl = workshopGoogleCalendarUrl(workshop);
  const ordersUrl = `${origin}/orders.html`;
  const lead = (typeof intro === "string" && intro.trim()) || DEFAULT_WORKSHOP_REMINDER_INTRO;

  const detailRows = [
    ["Workshop", name],
    ["When", when],
    ...(where ? [["Where", where]] : []),
    ...(orderRef ? [["Order", `#${orderRef}`]] : [])
  ];

  const utilityLinks = [];
  if (mapsUrl) utilityLinks.push(emailLink(mapsUrl, "Get directions"));
  if (calUrl) utilityLinks.push(emailLink(calUrl, "Add to Google Calendar"));

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    renderKeyValueTable(detailRows, {
      width: 86,
      margin: "8px 0 12px",
      pad: 6,
      nowrap: true
    }) +
    (utilityLinks.length ? emailP(utilityLinks.join(" &middot; ")) : "") +
    renderEmailButton(ordersUrl, "Manage your seat") +
    emailP(
      `Plans changed? Visit ${emailLink(ordersUrl, "Your Orders")} to transfer your seat to a friend or request a cancellation, or reply to this email if you have any questions.`,
      { muted: true, margin: "0" }
    );

  const html = renderEmailShell({
    preheader: `Reminder: ${name} is tomorrow (${when}).`,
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
  if (calUrl) textLines.push(`Add to Google Calendar: ${calUrl}`);
  textLines.push(
    `Manage your seat (transfer or cancel): ${ordersUrl}`,
    "",
    "— Y'allternative Living, Landrum, SC"
  );

  return {
    subject: `Reminder: ${name} is tomorrow`,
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
 * Sends the 24-hour transactional reminder for every workshop starting tomorrow
 * in `America/New_York`.
 *
 * @returns {Promise<{reason: string, day?: string, workshops?: number, sent?: number,
 *                    skipped?: number, failed?: number, truncated?: boolean}>}
 */
export async function runWorkshopReminders(env, ctx, now = Date.now()) {
  const db = env && env.STATE_DB;
  if (!db) return { reason: "no-database" };

  const site = await loadSiteSettings(env, ctx);
  if (site.enableWorkshopReminders === false) return { reason: "disabled" };

  const automations =
    (site.automations && typeof site.automations === "object" && site.automations) || {};
  const hourOpts = { max: 23, rejectBlank: true };
  const fallbackHour = intOr(automations.marketReminderHour, DEFAULT_REMINDER_HOUR, hourOpts);
  const hour = intOr(automations.workshopReminderHour, fallbackHour, hourOpts);
  const clock = nyClock(now);
  if (clock.hour < hour) return { reason: "too-early", day: clock.day };

  if (!env.RESEND_API_KEY) {
    console.log("workshop-reminders: RESEND_API_KEY is not set -- no reminders sent");
    return { reason: "unconfigured", day: clock.day };
  }

  await ensureSchema(db);
  const claimed = await claimDaily(db, WORKSHOP_REMINDER_JOB, hour, now);
  if (!claimed) return { reason: "already-ran", day: clock.day };

  const tomorrow = addDays(clock.day, 1);
  let result;
  try {
    const workshops = workshopsStartingOn(await loadEvents(env, ctx), tomorrow);
    result = {
      reason: "ran",
      day: clock.day,
      workshops: workshops.length,
      sent: 0,
      skipped: 0,
      failed: 0,
      truncated: false
    };
    if (!workshops.length) return { ...result, reason: "no-workshop-tomorrow" };

    const pendingOrdersRes = await withD1Retry(
      () =>
        db
          .prepare(
            "SELECT o.session_id, o.email_hash, o.line_items_json FROM orders o WHERE ( (o.delivery = " +
              "'workshop' AND LOWER(o.status) IN ('processing', 'paid')) OR ( o.line_items_json LIKE " +
              "'%ticket-%' AND LOWER(o.status) IN ('processing', 'paid', 'shipped') ) ) AND NOT EXISTS ( " +
              "SELECT 1 FROM order_change_requests ocr WHERE ocr.session_id = o.session_id AND ( " +
              "(ocr.request_type = 'cancel_order' AND LOWER(ocr.status) != 'rejected') OR " +
              "(ocr.request_type = 'transfer_seat' AND LOWER(ocr.status) IN ('resolved', 'completed')) ) " +
              ") ORDER BY o.created ASC, o.session_id ASC"
          )
          .all(),
      { label: "workshop-reminders:select-orders" }
    );
    const activeOrders = (pendingOrdersRes && pendingOrdersRes.results) || [];
    if (!activeOrders.length) return result;

    const config = retentionConfig(env);
    const intro = String(
      automations.workshopReminderIntro || DEFAULT_WORKSHOP_REMINDER_INTRO
    ).trim();
    let budget = WORKSHOP_REMINDER_BATCH;

    for (const workshop of workshops) {
      const wid = workshopIdOf(workshop);
      if (!wid) continue;
      const matchedOrders = activeOrders.filter((row) => orderMatchesWorkshop(row, wid));

      for (const orderRow of matchedOrders) {
        const buyerEmail = await resolveBuyerEmailForOrder(db, orderRow);
        const attendees = await withD1Retry(
          () => getConfirmedAttendeesForWorkshop(db, orderRow.session_id, wid),
          { label: "workshop-reminders:select-attendees" }
        );

        const recipients = [];
        const seenEmails = new Set();
        if (buyerEmail) {
          const normBuyer = buyerEmail.toLowerCase();
          seenEmails.add(normBuyer);
          recipients.push({
            email: buyerEmail,
            isGuest: false,
            sendId: workshopReminderSendId(orderRow.session_id, wid),
            idempotencyKey: `workshop-reminder-${orderRow.session_id}-${wid}`.slice(0, 255)
          });
        }

        for (const att of attendees || []) {
          const guestEmail =
            att && typeof att.attendee_email === "string" ? att.attendee_email.trim() : "";
          if (!guestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(guestEmail)) continue;
          const normGuest = guestEmail.toLowerCase();
          if (seenEmails.has(normGuest)) continue;
          seenEmails.add(normGuest);
          const guestKey = (await hashEmail(normGuest)).slice(0, 16);
          recipients.push({
            email: guestEmail,
            isGuest: true,
            sendId: workshopReminderSendId(orderRow.session_id, wid, guestKey),
            idempotencyKey: `workshop-reminder-${orderRow.session_id}-${wid}-${guestKey}`.slice(
              0,
              255
            )
          });
        }

        if (!recipients.length) {
          result.skipped++;
          continue;
        }

        const orderRef = shortOrderRef(orderRow.session_id);
        const message = workshopReminderEmail(workshop, orderRef, config.siteOrigin, intro);

        for (const recipient of recipients) {
          const alreadySent = await withD1Retry(
            () => orderEmailSent(db, WORKSHOP_REMINDER, recipient.sendId),
            { label: "workshop-reminders:check-sent" }
          );
          if (alreadySent) continue;

          if (budget <= 0) {
            result.truncated = true;
            break;
          }

          const reason = await suppressionReason(db, recipient.email);
          if (
            reason === "bounce" ||
            reason === "invalid" ||
            (recipient.isGuest && reason === "complaint")
          ) {
            result.skipped++;
            continue;
          }

          let delivery;
          try {
            delivery = await sendEmail(
              env,
              {
                from: fromAddress(env),
                to: recipient.email,
                reply_to: CANONICAL_ORDERS_EMAIL,
                subject: message.subject,
                html: message.html,
                text: message.text
              },
              recipient.idempotencyKey
            );
          } catch (err) {
            delivery = { ok: false, status: 0, error: err && err.message };
          }
          budget--;

          if (!delivery || !delivery.ok) {
            result.failed++;
            console.error(
              `workshop-reminders: send refused for ${orderRow.session_id} (${(delivery && delivery.status) || "error"})`
            );
            continue;
          }

          await withD1Retry(() => recordOrderEmail(db, WORKSHOP_REMINDER, recipient.sendId, now), {
            label: "workshop-reminders:record-sent"
          });
          result.sent++;
        }

        if (result.truncated) break;
      }

      if (result.truncated) break;
    }
  } catch (err) {
    try {
      await setJobState(db, WORKSHOP_REMINDER_JOB, `${clock.day}:partial`, now, { attempts: 1 });
    } catch (rollbackErr) {
      console.warn(
        "workshop-reminders: could not roll back daily marker:",
        rollbackErr && rollbackErr.message
      );
    }
    throw err;
  }

  if (result.truncated || result.failed) {
    await setJobState(db, WORKSHOP_REMINDER_JOB, `${clock.day}:partial`, now);
  }
  console.log(
    `workshop-reminders: ${result.day} -> ${result.sent} sent, ${result.skipped} skipped, ` +
      `${result.failed} failed${result.truncated || result.failed ? ", more queued for the next tick" : ""}`
  );
  return result;
}

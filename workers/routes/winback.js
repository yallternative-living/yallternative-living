/**
 * @fileoverview Single-touch 75-day lapsed-buyer winback flow.
 *
 * Runs once per New York calendar day at or after 9 AM via the hourly cron in
 * `workers/checkout.js`. Selects buyers whose most recent order in
 * `order_signals` is 75-365 days old, excludes active/trialing/past-due
 * subscribers, suppressed addresses (global or `lifecycle` topic), and anyone
 * already sent a winback email within the 180-day cooldown window, then mints
 * a single-use 30-day Stripe Promotion Code and enqueues a `winback` send.
 *
 * FTC 16 CFR 465: this template contains zero review requests, rating prompts,
 * or review links so the promo incentive stays strictly separate from reviews.
 */

import { escapeHtml } from "./http.js";
import { emailP, renderCodeWell, renderEmailButton, renderEmailShell } from "./email-shell.js";
import { createPromotionCode } from "./stripe.js";
import { retentionConfig, shopDateParts } from "./retention-emails.js";
import { loadSiteSettings } from "../state/site-data.js";
import { getJobState, nyClock, setJobState } from "../state/job-state.js";
import {
  WINBACK_QUEUE_RETENTION_DAYS,
  enqueueEmail,
  existingQueuedEmailIds,
  hashEmail,
  normalizeEmail,
  suppressedEmails
} from "../state/retention.js";

const DAY_MS = 86400000;

export const WINBACK_JOB_NAME = "winback";
export const WINBACK_SEND_HOUR = 9;
export const WINBACK_MIN_DAYS = 75;
export const WINBACK_LOOKBACK_DAYS = 365;
export const WINBACK_COOLDOWN_DAYS = WINBACK_QUEUE_RETENTION_DAYS;
export const WINBACK_CODE_DAYS = 30;
export const WINBACK_MIN_ORDER_CENTS = 2000;
export const WINBACK_BATCH_LIMIT = 500;

/**
 * CMS kill switch (`site.enableWinbackEmails`). Absent means on, matching
 * `usageGuideEnabled` and `replenishmentEnabled`. Checked at both enqueue and
 * send time so turning it off halts queued sends too.
 */
export function winbackEnabled(site) {
  return (site || {}).enableWinbackEmails !== false;
}

/**
 * Renders the single-touch 75-day lapsed-buyer winback email.
 * Neutral shop phrasing (`Y'allternative Living`, `the shop`) with genuine
 * plural `we`/`our` where appropriate, no solo first-person bio voice, and
 * zero review/rating mentions (FTC 16 CFR 465).
 */
export function winbackEmail(code, siteOrigin, intro) {
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const origin = String(siteOrigin || "").replace(/\/+$/, "");
  const shopUrl = `${origin}/shop.html?promo=${encodeURIComponent(code)}`;
  const lead =
    customIntro ||
    "It's been a little while since your last order from Y'allternative Living, and the shop has been busy pouring fresh small batches. If your stash is running low or you've been eyeing something new, here's a single-use code to welcome you back.";

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    renderCodeWell({
      label: "Your welcome-back code",
      value: code,
      subline: "One use, yours only, good for 30 days on orders $20+."
    }) +
    renderEmailButton(shopUrl, "Stop back by the shop") +
    emailP(
      "Tap the button above to apply it automatically, or enter it in your cart under &ldquo;Add promo code&rdquo;.",
      { muted: true, margin: "0" }
    );

  const html = renderEmailShell({
    preheader:
      "It's been a little while — here is a single-use code for your next order at the shop.",
    heading: "Hey y'all, we saved you a little something",
    bodyHtml
  });

  const text =
    "Hey y'all, we saved you a little something.\n\n" +
    `${lead}\n\n` +
    `Your welcome-back code: ${code}\n` +
    "One use, yours only, good for 30 days on orders $20+. Tap the link below to apply it automatically, or enter it at checkout.\n\n" +
    shopUrl;

  return {
    subject: "Checking in from Y'allternative Living — here's a little something off",
    html,
    text
  };
}

/**
 * Queries `order_signals` for buyers whose most recent order is between 75 and
 * 365 days old, excluding active/trialing/past-due subscribers and anyone with
 * a `winback` row in `email_queue` within the 180-day cooldown window.
 */
export async function lapsedBuyersForWinback(db, now = Date.now(), limit = WINBACK_BATCH_LIMIT) {
  if (!db) return [];
  const cap = Math.min(Math.max(Number(limit) || WINBACK_BATCH_LIMIT, 1), WINBACK_BATCH_LIMIT);
  const maxPlacedAt = Math.round(now - WINBACK_MIN_DAYS * DAY_MS);
  const minPlacedAt = Math.round(now - WINBACK_LOOKBACK_DAYS * DAY_MS);
  const cooldownSince = Math.round(now - WINBACK_COOLDOWN_DAYS * DAY_MS);
  const res = await db
    .prepare(
      "SELECT o.order_id, o.email, o.email_hash, o.last_placed_at " +
        "FROM (SELECT order_id, email, email_hash, MAX(placed_at) AS last_placed_at " +
        "FROM order_signals GROUP BY email HAVING MAX(placed_at) <= ? AND MAX(placed_at) >= ?) o " +
        "WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.email_hash = o.email_hash " +
        "AND s.status IN ('active', 'trialing', 'past_due')) " +
        "AND NOT EXISTS (SELECT 1 FROM email_queue q WHERE q.kind = 'winback' " +
        "AND q.email = o.email AND q.created_at >= ?) " +
        "ORDER BY o.last_placed_at ASC LIMIT ?"
    )
    .bind(maxPlacedAt, minPlacedAt, cooldownSince, cap)
    .all();
  return (res && res.results) || [];
}

/**
 * Daily NY-day gated (9 AM+) lapsed-buyer winback sweep.
 *
 * @returns {Promise<{day: string, matched: number, minted: number, queued: number, skipped: number}>}
 */
export async function runWinback(env, ctx, now = Date.now()) {
  const db = env && env.STATE_DB;
  const { hour } = shopDateParts(now);
  const todayNy = nyClock(now).day;
  const result = { day: todayNy, matched: 0, minted: 0, queued: 0, skipped: 0 };
  if (!db) return result;
  if (hour < WINBACK_SEND_HOUR) return result;
  if ((await getJobState(db, WINBACK_JOB_NAME)) === todayNy) return result;

  const site = await loadSiteSettings(env, ctx);
  if (!winbackEnabled(site)) return result;

  const config = retentionConfig(env);
  if (!config.winbackCouponId) {
    console.error(
      "winback: STRIPE_WINBACK_COUPON_ID and STRIPE_WELCOME_COUPON_ID are unset -- winback codes cannot be minted"
    );
    return result;
  }

  const candidates = await lapsedBuyersForWinback(db, now, WINBACK_BATCH_LIMIT);
  result.matched = candidates.length;
  if (!candidates.length) {
    await setJobState(db, WINBACK_JOB_NAME, todayNy, now);
    return result;
  }

  const prepared = [];
  for (const row of candidates) {
    let normEmail;
    try {
      normEmail = normalizeEmail(row.email);
    } catch {
      result.skipped++;
      continue;
    }
    const emailHash =
      typeof row.email_hash === "string" && row.email_hash
        ? row.email_hash
        : await hashEmail(normEmail);
    const lastOrderId = String(row.order_id || "").trim();
    if (!lastOrderId) {
      result.skipped++;
      continue;
    }
    prepared.push({
      email: normEmail,
      emailHash,
      lastOrderId,
      lastPlacedAt: Number(row.last_placed_at) || 0,
      queueId: `winback:${emailHash}:${lastOrderId}`
    });
  }

  const [existingIds, suppressedSet] = await Promise.all([
    existingQueuedEmailIds(
      db,
      prepared.map((p) => p.queueId)
    ),
    suppressedEmails(
      db,
      prepared.map((p) => p.email),
      "lifecycle"
    )
  ]);

  let promoFailures = 0;
  for (const item of prepared) {
    if (existingIds.has(item.queueId) || suppressedSet.has(item.email)) {
      result.skipped++;
      continue;
    }

    const promo = await createPromotionCode(
      env,
      {
        couponId: config.winbackCouponId,
        maxRedemptions: 1,
        minimumAmountCents: WINBACK_MIN_ORDER_CENTS,
        firstTimeTransaction: false,
        expiresAt: Math.floor(now / 1000) + WINBACK_CODE_DAYS * 86400,
        metadata: {
          purpose: "winback",
          email_hash: item.emailHash,
          last_order_id: item.lastOrderId
        }
      },
      `winback-${item.emailHash}-${item.lastOrderId}`
    );
    if (!promo) {
      promoFailures++;
      console.error(`winback: Stripe refused the winback code for ${item.emailHash}`);
      continue;
    }
    result.minted++;
    const queued = await enqueueEmail(
      db,
      {
        id: item.queueId,
        kind: "winback",
        email: item.email,
        payload: {
          code: promo.code,
          lastOrderId: item.lastOrderId,
          lastPlacedAt: item.lastPlacedAt
        },
        sendAfter: now
      },
      now
    );
    if (queued.queued) result.queued++;
  }

  if (promoFailures === 0 && candidates.length < WINBACK_BATCH_LIMIT) {
    await setJobState(db, WINBACK_JOB_NAME, todayNy, now);
  }
  return result;
}

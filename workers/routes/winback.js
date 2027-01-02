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
import { createPromotionCode, stripeGet } from "./stripe.js";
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
 * CMS kill switch (`site.enableWinbackEmails`). Fails CLOSED (off) when absent
 * or when `content.json` is unreachable so a transient fetch error can never
 * mint promo codes or send disabled winback emails.
 */
export function winbackEnabled(site) {
  return Boolean(site && site.enableWinbackEmails === true);
}

/**
 * "15% off" / "$5 off" from a Stripe Coupon, or "" when the coupon carries
 * neither. The email states exactly what the code is worth, so an unreadable
 * coupon means no email rather than a vague one.
 */
export function winbackDiscountLabel(coupon) {
  if (!coupon || typeof coupon !== "object") return "";
  const pct = Number(coupon.percent_off);
  if (Number.isFinite(pct) && pct > 0) {
    return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}% off`;
  }
  const cents = Number(coupon.amount_off);
  if (Number.isFinite(cents) && cents > 0 && String(coupon.currency || "usd") === "usd") {
    const dollars = cents / 100;
    return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)} off`;
  }
  return "";
}

function extractBareEmail(raw) {
  const s = String(raw || "").trim();
  const angle = /<([^<>]+)>/.exec(s);
  return (angle ? angle[1] : s).trim().toLowerCase();
}

function stripPlusTag(email) {
  const at = email.indexOf("@");
  if (at <= 0) return email;
  const local = email.slice(0, at);
  const plus = local.indexOf("+");
  return plus > 0 ? `${local.slice(0, plus)}${email.slice(at)}` : email;
}

/**
 * Shop-owned addresses never get a winback: the owner's own test orders land
 * in `order_signals` like anyone else's. Covers the shop's domain (and
 * subdomains) and every notify/alert/sender address the Worker is configured
 * with, including `+tag` aliases and RFC 5322 `"Name <addr>"` strings.
 */
export function winbackExcludedEmails(env, siteOrigin) {
  const set = new Set();
  const baseSet = new Set();
  for (const key of [
    "ALERT_NOTIFY_EMAIL",
    "ORDER_NOTIFY_EMAIL",
    "RESTOCK_NOTIFY_EMAIL",
    "CONTACT_NOTIFY_EMAIL",
    "REVIEW_NOTIFY_EMAIL",
    "SAFETY_REPORT_EMAIL",
    "WHOLESALE_NOTIFY_EMAIL",
    "RETENTION_FROM_EMAIL",
    "GIFT_CARD_FROM_EMAIL"
  ]) {
    const raw = env && typeof env[key] === "string" ? env[key] : "";
    for (const part of raw.split(",")) {
      const v = extractBareEmail(part);
      if (v) {
        set.add(v);
        baseSet.add(stripPlusTag(v));
      }
    }
  }
  const domains = new Set(["yallternativeliving.com"]);
  try {
    if (siteOrigin) {
      const host = new URL(siteOrigin).hostname.replace(/^www\./, "").toLowerCase();
      if (host) domains.add(host);
    }
  } catch {
    /* keep the default */
  }
  return {
    addresses: set,
    baseAddresses: baseSet,
    domain: "yallternativeliving.com",
    domains
  };
}

function isExcludedFromWinback(email, excluded) {
  const e = extractBareEmail(email);
  if (!e) return false;
  if (excluded.addresses.has(e)) return true;
  if (excluded.baseAddresses && excluded.baseAddresses.has(stripPlusTag(e))) return true;
  const domains = excluded.domains || new Set([excluded.domain]);
  for (const d of domains) {
    if (d && (e.endsWith(`@${d}`) || e.endsWith(`.${d}`))) return true;
  }
  return false;
}

/**
 * Renders the single-touch 75-day lapsed-buyer winback email.
 * Shop voice only (`Y'allternative Living`, `the shop`): no we/us/our and no
 * first-person bio voice. States exactly what the code is worth. Zero
 * review/rating mentions (FTC 16 CFR 465).
 */
export function winbackEmail(code, siteOrigin, intro, discount) {
  const off = String(discount || "").trim();
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const origin = String(siteOrigin || "").replace(/\/+$/, "");
  const shopUrl = `${origin}/shop.html?promo=${encodeURIComponent(code)}`;
  const lead =
    customIntro ||
    `It's been a little while since your last order, and the shop has poured plenty of fresh small batches since. If your stash is running low or something new caught your eye, this code takes ${off} your next order.`;
  const terms = `${off} · one use, just for you · good for 30 days on orders $20+.`;

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    renderCodeWell({
      label: "Your welcome-back code",
      value: code,
      subline: terms.charAt(0).toUpperCase() + terms.slice(1)
    }) +
    renderEmailButton(shopUrl, "Back to the shop") +
    emailP(
      "The button applies the code automatically, or enter it in your cart under &ldquo;Add promo code&rdquo;.",
      { muted: true, margin: "0" }
    );

  const heading = `Hey y'all, here's ${off} your next order`;
  const html = renderEmailShell({
    preheader: `A one-time code for ${off} your next Y'allternative Living order, good for 30 days.`,
    heading,
    bodyHtml
  });

  const text =
    `${heading}.\n\n` +
    `${lead}\n\n` +
    `Your welcome-back code: ${code}\n` +
    `${terms.charAt(0).toUpperCase() + terms.slice(1)} The link below applies it automatically, or enter it at checkout.\n\n` +
    shopUrl;

  return {
    subject: `Your ${off} code for Y'allternative Living`,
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
        "AND NOT EXISTS (SELECT 1 FROM email_suppression es WHERE es.email = o.email) " +
        "AND NOT EXISTS (SELECT 1 FROM email_topic_preferences tp " +
        "WHERE tp.email = o.email AND tp.topic = 'lifecycle' AND tp.subscribed = 0) " +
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

  // Read what the coupon is worth once per run. The email states it in the
  // subject and body, so a coupon Stripe will not describe mints nothing.
  const coupon = await stripeGet(
    env,
    `/coupons/${encodeURIComponent(config.winbackCouponId)}`
  ).catch(() => null);
  const discount = winbackDiscountLabel(coupon);
  if (!discount) {
    console.error(
      `winback: could not read a percent_off/amount_off from coupon ${config.winbackCouponId} -- no codes minted`
    );
    return result;
  }
  const excluded = winbackExcludedEmails(env, config.siteOrigin);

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
    if (isExcludedFromWinback(normEmail, excluded)) {
      result.skipped++;
      continue;
    }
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
          discount,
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

/**
 * @fileoverview The retention sends themselves: templates, the one send
 * function every marketing email goes through, and the three jobs the cron
 * handler runs (drain the queue, run the birthday club, pay out loyalty).
 *
 * THE SEQUENCE
 *   checkout.session.completed -> order_signals row
 *                              -> "how to use your <product>"   at dispatch + 4d
 *                              -> review request                at dispatch + 7d
 *                                 (apparel / gift cards) or +12d (salves,
 *                                 soaks, body butter -- long enough for a few
 *                                 real uses; see research-J §6)
 *   hourly ship-notice sweep   -> both of the above re-anchored on the real
 *                                 dispatch moment (routes/ship-notice.js; no
 *                                 Stripe event fires for a metadata edit)
 *   checkout.session.expired   -> recovery link                 at +45 minutes
 *   cron, daily                -> birthday code                 on the day
 *   loyalty balance >= threshold -> $5 code, debited atomically
 *
 * EVERY POST-PURCHASE DELAY IS MEASURED FROM DISPATCH, NOT FROM PAYMENT.
 * These emails talk to someone holding the thing -- "here's how to use it",
 * "how's it treating you" -- so the clock has to start when the parcel leaves,
 * not when the card clears. They were hung off `placed_at` originally, which
 * put "how to get the most out of your salve" in the inbox 2.5 days after
 * checkout while policies.html was still promising to dispatch within 1-3
 * BUSINESS days: a Friday order was asked about a jar that had not been packed
 * yet. Nothing here knows about delivery, so dispatch is the best anchor
 * available, and it arrives two ways -- assumed at enqueue time, then corrected
 * by `reanchorOrderSequence` the moment the shop actually marks the order
 * shipped.
 *
 * EVERY SEND IN THIS FILE IS A MARKETING SEND, and all of them go through
 * `sendMarketingEmail`, which does three things no caller may skip:
 *   1. Refuses if the address is on `email_suppression` -- checked at SEND
 *      time, not at enqueue time, so an unsubscribe on day 3 stops the review
 *      request that was queued on day 0.
 *   2. Adds `List-Unsubscribe` and `List-Unsubscribe-Post` so a one-click
 *      unsubscribe in Gmail or Apple Mail actually works (RFC 8058).
 *   3. Adds the visible opt-out line to the body.
 * The unsubscribe URL carries an HMAC-derived opaque id, never the address:
 * a URL ends up in logs, proxies, referrers and screenshots.
 *
 * REVIEWS ARE NEVER INCENTIVISED, CONDITIONALLY OR OTHERWISE.
 * The FTC's Rule on Consumer Reviews (16 CFR 465, effective 2024-10-21) bans
 * conditioning a reward on the review being positive. The simplest way to stay
 * on the right side of that line at this volume is to offer nothing at all for
 * a review, which is what these templates do -- there is no code, no discount
 * and no "we'd love five stars" anywhere in them. If a reward is ever added it
 * has to be unconditional AND disclosed; do not add one here casually.
 */

import { escapeHtml, resolveSiteOrigin } from "./http.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import {
  CANONICAL_HELLO_EMAIL,
  emailLink,
  emailP,
  injectEmailFooter,
  renderCodeWell,
  renderEmail,
  renderEmailButton
} from "./email-shell.js";
import { alertOwner } from "./alerts.js";
import {
  createPromotionCode,
  deactivatePromotionCode,
  stripeGet,
  stripeGetDetailed
} from "./stripe.js";
import {
  automationsOf,
  loadPointsPerDollar,
  loadProductIndex,
  loadSiteSettings,
  normalizeLoyaltyConfig
} from "../state/site-data.js";
import {
  balance,
  credit,
  debit,
  findRewardForOrder,
  getRewardById,
  getRewardByPromoId,
  listActiveRewards,
  markRewardStatus,
  recordReward
} from "../state/loyalty.js";
import {
  getReferralAttribution,
  getReferralAttributionByRewardPromoId
} from "../state/referrals.js";
import { isPromoExhaustedInD1 } from "../state/promo-redemptions.js";
import { signToken } from "../state/magic-link.js";
import { getOrderLineItems, hasOrders, shortOrderRef } from "../state/orders.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { getJobState, nyClock, setJobState } from "../state/job-state.js";
import { availableCounts, trackedProductsOf } from "../state/inventory.js";
import { isOptionCounted, optionStock, optionsOf } from "../state/stock-units.js";
import { isVariantInStock, stockLevel } from "./restock.js";
import { hasActiveSubscription } from "../state/subscriptions.js";
import { winbackEmail, winbackEnabled } from "./winback.js";
import {
  birthdaysOn,
  canonicalEmailForDedupe,
  dueEmails,
  enqueueEmail,
  existingQueuedEmailIds,
  getOrderSignal,
  getWelcomeCode,
  hashEmail,
  hasOrderAfter,
  isSuppressed,
  isValidEmailTopic,
  markEmailFailed,
  markEmailSent,
  markEmailSkipped,
  normalizeEmail,
  rememberContact,
  reorderedProductIdsAfter,
  rescheduleQueuedEmail,
  saveWelcomeCode,
  suppressedEmails,
  topicForEmailKind,
  unsubscribeId,
  unsubscribeToken
} from "../state/retention.js";

const REPLY_TO = CANONICAL_HELLO_EMAIL;
const HOUR = 3600000;
const DAY = 24 * HOUR;

/**
 * How long after DISPATCH the how-to-use email waits: research-J §8's day-2-3
 * cadence, plus enough ground transit for the parcel to have landed first.
 * The default behind the `usageGuideDelayDays` CMS field.
 */
export const USAGE_GUIDE_AFTER_DISPATCH_MS = 4 * DAY;

/** The range the CMS field is clamped to. Zero is legitimate: "on dispatch". */
export const USAGE_GUIDE_DELAY_MAX_DAYS = 60;

/**
 * The how-to-use delay Savanna has set, in ms.
 *
 * `site.usageGuideDelayDays` is a number field at /admin. Anything unset, blank
 * or unparseable falls back to the default rather than to zero -- a fat-fingered
 * field must not turn a considered email into one that arrives while the parcel
 * is still on the van.
 *
 * @param {object} site the `site` object from content.json
 */
export function usageGuideDelayMs(site) {
  const raw = (site || {}).usageGuideDelayDays;
  // Tested BEFORE Number(), because Number("") and Number(null) are both 0 --
  // a field the CMS cleared would otherwise read as a deliberate "on dispatch"
  // and mail the guide while the parcel was still on the van.
  if (raw === "" || raw === null || raw === undefined) return USAGE_GUIDE_AFTER_DISPATCH_MS;
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 0) return USAGE_GUIDE_AFTER_DISPATCH_MS;
  return Math.min(days, USAGE_GUIDE_DELAY_MAX_DAYS) * DAY;
}

/**
 * The how-to-use email's on/off switch (`site.enableUsageGuideEmails`).
 *
 * ABSENT MEANS ON, which is how every other `enable*` switch in content.json
 * behaves and how this email shipped. Read at SEND time, not at enqueue time,
 * for the same reason the suppression list is: turning it off has to stop the
 * guides already sitting in the queue, not just future ones.
 */
export function usageGuideEnabled(site) {
  return (site || {}).enableUsageGuideEmails !== false;
}

/** Categories whose SKUs are consumables eligible for replenishment reminders. */
export const CONSUMABLE_CATEGORIES = ["salves", "soaks", "body", "ritual"];

/**
 * Default replenishment delay (days after dispatch) by consumable category.
 * Starts with 40 days for 2 oz salves (research-J §8's 35-45 day cycle),
 * firing slightly before expected run-out.
 */
export const REPLENISHMENT_DELAY_DAYS_BY_CATEGORY = {
  salves: 40,
  soaks: 30,
  body: 45,
  ritual: 45
};

export const DEFAULT_REPLENISHMENT_DELAY_DAYS = 40;
export const REPLENISHMENT_DELAY_MIN_DAYS = 7;
export const REPLENISHMENT_DELAY_MAX_DAYS = 180;

/** Does the comma-joined category list include at least one consumable category? */
export function hasConsumableCategory(categories) {
  const list = String(categories || "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  return list.some((c) => CONSUMABLE_CATEGORIES.includes(c));
}

/**
 * Default replenishment delay in days for a comma-joined category list.
 * Mixed consumable orders take the earliest expected run-out so the customer
 * gets a nudge before their fastest-finishing item runs dry.
 */
export function replenishmentCategoryDelayDays(categories) {
  const list = String(categories || "")
    .split(",")
    .map((c) => c.trim())
    .filter((c) => CONSUMABLE_CATEGORIES.includes(c));
  if (!list.length) return DEFAULT_REPLENISHMENT_DELAY_DAYS;
  let minDays = Infinity;
  for (const cat of list) {
    const days = REPLENISHMENT_DELAY_DAYS_BY_CATEGORY[cat] || DEFAULT_REPLENISHMENT_DELAY_DAYS;
    if (days < minDays) minDays = days;
  }
  return Number.isFinite(minDays) ? minDays : DEFAULT_REPLENISHMENT_DELAY_DAYS;
}

/**
 * The replenishment delay in ms. Uses `site.replenishmentDelayDays` when set
 * to a positive number (clamped to [7, 180]), or falls back to the category
 * default interval when blank, unset, or invalid.
 */
export function replenishmentDelayMs(categories, site) {
  const fallbackMs = replenishmentCategoryDelayDays(categories) * DAY;
  const raw = (site || {}).replenishmentDelayDays;
  if (raw === "" || raw === null || raw === undefined) return fallbackMs;
  const days = Number(raw);
  if (!Number.isFinite(days) || days <= 0) return fallbackMs;
  const clamped = Math.min(
    Math.max(Math.round(days), REPLENISHMENT_DELAY_MIN_DAYS),
    REPLENISHMENT_DELAY_MAX_DAYS
  );
  return clamped * DAY;
}

/**
 * The replenishment email's on/off switch (`site.enableReplenishmentEmails`).
 * Checked at SEND time like `usageGuideEnabled` so turning it off stops
 * reminders already queued.
 */
export function replenishmentEnabled(site) {
  return (site || {}).enableReplenishmentEmails !== false;
}

/**
 * What we assume dispatch was, until the shop tells us otherwise.
 *
 * The top of the window policies.html promises ("most orders ship in 1-3
 * business days"), so an order nobody ever marks shipped -- the fulfilment
 * metadata is typed by hand, and a busy week is exactly when it gets skipped --
 * still cannot be asked about before the shop's own stated dispatch date.
 * Deliberately pessimistic: an email that lands a day late reads as considered,
 * one that lands before the box does reads as a bot.
 */
export const ASSUMED_DISPATCH_MS = 3 * DAY;

/**
 * Categories that are never packed, so their "dispatch" is the checkout itself.
 *
 * A gift card is minted and emailed by the same webhook that records the order
 * (issuePurchasedCards in routes/stripe-webhook.js); it has no parcel, no
 * tracking and no ship notice to re-anchor it later. Charging it the assumed
 * dispatch window would delay a how-to-use email for something the recipient
 * already had in their inbox before the tab closed.
 */
export const INSTANT_DELIVERY_CATEGORIES = ["gift-cards"];

/**
 * How long to assume this order sat before it was dispatched.
 *
 * A MIXED order is treated as shipped goods even when a gift card is in it:
 * something in the box still has to be packed, and the later email is the safe
 * error in the same way the slow review delay is.
 */
function assumedDispatchMs(categories) {
  const list = String(categories || "")
    .split(",")
    .filter(Boolean);
  if (list.length && list.every((c) => INSTANT_DELIVERY_CATEGORIES.includes(c))) return 0;
  return ASSUMED_DISPATCH_MS;
}

/** Recovery touch 1 ("within the hour") and touch 2 (24h follow-up) -- see research-J. */
export const RECOVERY_DELAY_MS = 45 * 60 * 1000;
export const RECOVERY_FOLLOWUP_DELAY_MS = DAY;

/**
 * Review-request delay, by category. Apparel and gift cards can be judged on
 * arrival; a salve or a soak needs a few uses first.
 */
export const REVIEW_DELAY_DAYS = { fast: 7, slow: 12 };
export const FAST_REVIEW_CATEGORIES = ["apparel", "gift-cards"];

/** The birthday club sends at or after 9am in the shop's own timezone. */
export const SHOP_TIMEZONE = "America/New_York";
export const BIRTHDAY_SEND_HOUR = 9;

/**
 * How long the "check your Alt-Points" token at the foot of a post-purchase
 * email stays valid. Long, because people read these emails weeks late; safe,
 * because the token only reads a balance -- spending is never client-initiated.
 */
export const POINTS_TOKEN_TTL_SECONDS = 120 * 24 * 60 * 60;

/** Promotion-code lifetimes, in days. */
export const WELCOME_CODE_DAYS = 45;
export const REWARD_CODE_DAYS = 30;

/** Lead time before code expiration when a single reminder is scheduled. */
export const REWARD_EXPIRY_REMINDER_DAYS_BEFORE = 5;
export const REWARD_EXPIRY_REMINDER_LEAD_MS = REWARD_EXPIRY_REMINDER_DAYS_BEFORE * DAY;

/**
 * CMS kill switch (`site.enableRewardExpiryReminders`). Fails CLOSED (off)
 * when absent or when `content.json` is unreachable so turning it off pauses
 * queued expiry reminders without a deploy.
 */
export function rewardExpiryRemindersEnabled(site) {
  return Boolean(site && site.enableRewardExpiryReminders === true);
}

/** Defaults for the LOYALTY_* vars. 100 points = $5 at 1 point per dollar. */
export const DEFAULT_LOYALTY_THRESHOLD = 100;
export const DEFAULT_LOYALTY_REWARD_CENTS = 500;

function intVar(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

/**
 * Everything the retention layer reads out of `env`, in one place so the
 * README and the tests have a single list to agree with.
 */
export function retentionConfig(env) {
  const e = env || {};
  return {
    siteOrigin: resolveSiteOrigin(e),
    from: e.RETENTION_FROM_EMAIL || fromAddress(e),
    signingSecret: e.MAGIC_LINK_SECRET,
    welcomeCouponId: e.STRIPE_WELCOME_COUPON_ID || "",
    winbackCouponId: e.STRIPE_WINBACK_COUPON_ID || e.STRIPE_WELCOME_COUPON_ID || "",
    birthdayCouponId: e.STRIPE_BIRTHDAY_COUPON_ID || "",
    // One $5-off coupon can back both payouts, so LOYALTY falls back to the
    // birthday coupon rather than silently doing nothing when only one is set.
    loyaltyCouponId: e.STRIPE_LOYALTY_COUPON_ID || e.STRIPE_BIRTHDAY_COUPON_ID || "",
    // Referral friend and referrer $5 codes share the same $5 coupon fallback.
    referralCouponId:
      e.STRIPE_REFERRAL_COUPON_ID ||
      e.STRIPE_LOYALTY_COUPON_ID ||
      e.STRIPE_BIRTHDAY_COUPON_ID ||
      "",
    loyaltyThreshold: intVar(e.LOYALTY_REDEEM_THRESHOLD, DEFAULT_LOYALTY_THRESHOLD),
    loyaltyRewardCents: intVar(e.LOYALTY_REWARD_CENTS, DEFAULT_LOYALTY_REWARD_CENTS)
  };
}

/** `MM-DD` and the hour, both in the shop's timezone rather than UTC. */
export function shopDateParts(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false
  }).formatToParts(new Date(now));
  const read = (type) => (parts.find((p) => p.type === type) || {}).value || "";
  // Intl renders midnight as "24" in some ICU versions; normalise it to 0.
  const hour = Number(read("hour")) % 24;
  return { year: Number(read("year")), monthDay: `${read("month")}-${read("day")}`, hour };
}

/* --------------------------------------------------------------- templates */

/**
 * The "check your Alt-Points" link. The token in it is what POST
 * /api/loyalty-balance requires alongside the address, so a balance can never
 * be read by typing somebody else's email into a form.
 *
 * Omitted entirely when no token could be minted -- a dead link is worse than
 * no link.
 */
function pointsLine(pointsUrl, loyaltyConfig) {
  const loyalty = normalizeLoyaltyConfig(loyaltyConfig);
  if (!pointsUrl || !loyalty.enabled) return "";
  return emailP(
    `Curious what your ${escapeHtml(loyalty.name)} are up to? ${emailLink(pointsUrl, "Check your balance")}.`,
    { muted: true }
  );
}

function renderLoyaltyEmail(opts, loyaltyConfig) {
  const { html, text } = renderEmail(opts);
  const { name } = normalizeLoyaltyConfig(loyaltyConfig);
  return { html, text: text.replace("Check your balance:", `Check your ${name} balance:`) };
}

/** Fallback intros when the matching `site.automations.*` CMS field is blank. */
export const DEFAULT_USAGE_GUIDE_INTRO =
  "Here's how to actually use the thing, before you just smell it and put it on a shelf. (I see you. I do it too.)";
export const DEFAULT_RECOVERY_INTRO =
  "No judgment — checkout is a whole ordeal sometimes. Everything's still where you left it, and this link picks it right back up.";
export const DEFAULT_REPLENISHMENT_INTRO =
  "Running low? I built you a shortcut before you have to think about it. One click drops your usual back into your cart — no account, no hunting through the shop.";

/**
 * Day 4 after dispatch (USAGE_GUIDE_AFTER_DISPATCH_MS): how to actually use the thing.
 *
 * The copy comes from `usageGuide` in products.json -- the same object the
 * product page renders -- so the email cannot drift from the label.
 */
export function usageGuideEmail(products, siteOrigin, pointsUrl, intro, loyaltyConfig) {
  const named = products.filter((p) => p && p.usageGuide);
  const lead = named[0] || products[0] || { name: "order", id: "" };
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const sections = named
    .map((p) => {
      const g = p.usageGuide || {};
      const rows = [
        ["How to use it", g.howToApply],
        ["Keeping it happy", g.storage],
        ["Before you go all in", g.patchTest]
      ].filter((row) => typeof row[1] === "string" && row[1].trim());
      if (!rows.length) return "";
      return (
        `<h2 class="yl-subheading" style="margin:22px 0 10px;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:18px;line-height:1.3;font-weight:400;color:#7f4a13;">${escapeHtml(p.name)}</h2>` +
        rows
          .map((row) =>
            emailP(`<strong>${escapeHtml(row[0])}:</strong> ${escapeHtml(row[1])}`, {
              margin: "0 0 10px"
            })
          )
          .join("")
      );
    })
    .join("");

  const bodyHtml =
    emailP(escapeHtml(customIntro || DEFAULT_USAGE_GUIDE_INTRO)) +
    sections +
    renderEmailButton(`${siteOrigin}/faq.html`, "More answers") +
    pointsLine(pointsUrl, loyaltyConfig) +
    emailP("Questions about anything in this box? Just hit reply — a real person reads it.", {
      muted: true,
      margin: "0"
    });

  return {
    subject: `How to get the most out of your ${lead.name}`,
    ...renderLoyaltyEmail(
      {
        preheader: `How to get the most out of your ${lead.name}.`,
        heading: `Your ${lead.name} made it.`,
        bodyHtml
      },
      loyaltyConfig
    )
  };
}

/**
 * Day 7 / day 12: the review ask.
 *
 * No incentive, conditional or otherwise -- see the file header. The link goes
 * straight to the product's own review block so nobody has to hunt for it.
 */
export function reviewRequestEmail(productOrList, siteOrigin, intro, orderId = "") {
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const ref = orderId ? shortOrderRef(orderId) : "";
  const rawList = Array.isArray(productOrList)
    ? productOrList
    : productOrList
      ? [productOrList]
      : [];
  const seen = new Set();
  const items = [];
  for (const p of rawList) {
    if (!p || typeof p !== "object") continue;
    const id = String(p.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      name: p.name || id,
      variant: typeof p.variant === "string" ? p.variant.trim() : ""
    });
  }
  const urlFor = (item) => {
    if (!item || !item.id) return `${siteOrigin}/reviews.html#write-a-review`;
    const qs = [];
    if (item.variant) qs.push(`variant=${encodeURIComponent(item.variant)}`);
    if (ref) qs.push(`order=${encodeURIComponent(ref)}`);
    return `${siteOrigin}/products/${item.id}.html${qs.length ? `?${qs.join("&")}` : ""}#pdpReviews`;
  };
  const closingHtml = emailP(
    "No code, no bribe, no strings — I just want the honest version. If something went wrong instead, hit reply and I&#39;ll make it right.",
    { muted: true, margin: "0" }
  );

  if (items.length <= 1) {
    const product = items[0] || (Array.isArray(productOrList) ? null : productOrList);
    const name = (product && product.name) || "your order";
    const url = urlFor(product);
    const bodyHtml =
      (customIntro
        ? emailP(escapeHtml(customIntro))
        : emailP(
            "You&#39;ve had it a little while now. Tell me the truth. Good, bad, or &ldquo;it&#39;s fine, I guess.&rdquo; I can take it, and the next person reading the page genuinely needs to know."
          )) +
      renderEmailButton(url, "Leave a review") +
      closingHtml;
    return {
      subject: `Quick one — how's the ${name} treating you?`,
      ...renderEmail({
        preheader: `Tell me honestly how ${name} has been treating you.`,
        heading: `How's the ${name} treating you?`,
        bodyHtml
      })
    };
  }

  const ordersPortalUrl = `${siteOrigin}/orders.html`;
  const introCopy =
    customIntro ||
    "You've had your order a little while now — tell me the truth on any item you've tried. Good, bad, or \"it's fine, I guess.\" I can take it, and the next person reading the page genuinely needs to know.";
  const listHtml =
    '<ul style="margin:0 0 20px;padding-left:20px;">' +
    items
      .map(
        (it) =>
          `<li style="margin:0 0 8px;">${emailLink(urlFor(it), `Review ${escapeHtml(it.name)}`)}</li>`
      )
      .join("") +
    "</ul>";
  const bodyHtml =
    emailP(escapeHtml(introCopy)) +
    renderEmailButton(ordersPortalUrl, "Review all items on Your Orders") +
    emailP("Or jump straight to an individual product page:", { muted: true, margin: "0 0 10px" }) +
    listHtml +
    closingHtml;
  return {
    subject: "Quick one — how's your recent order treating you?",
    ...renderEmail({
      preheader: "Tell me honestly how your recent order has been treating you.",
      heading: "How's your order treating you?",
      bodyHtml
    })
  };
}

/**
 * Encodes consumable reorder lines into the compact `?cart=` token format
 * shared by `assets/js/cart.js` and `workers/checkout.js` (`id:qty` or
 * `id:qty:variant`, comma-joined).
 */
export function buildReplenishmentCartParam(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const id = String((item && (item.id || (item.product && item.product.id))) || "").trim();
      if (!id) return "";
      const qty = Math.max(1, Math.min(99, Math.round(Number(item.qty || item.quantity) || 1)));
      const variant = typeof item.variant === "string" ? item.variant.trim() : "";
      return variant ? `${id}:${qty}:${variant}` : `${id}:${qty}`;
    })
    .filter(Boolean)
    .join(",");
}

/**
 * Replenishment reminder: nudges the buyer before their consumables run out,
 * with a one-click `/shop.html?cart=<compact>&replenish=1` reorder link and an
 * optional Subscribe & Save 10% upgrade link for buyers without an active
 * subscription. No automatic discount code and no login required.
 */
export function replenishmentEmail(
  items,
  reorderUrl,
  siteOrigin,
  intro,
  unavailableItems = [],
  subscribeUrl = ""
) {
  const list = (Array.isArray(items) ? items : []).filter((it) => it && it.name);
  const unavailable = (Array.isArray(unavailableItems) ? unavailableItems : []).filter(
    (it) => it && it.name
  );
  const origin = String(siteOrigin || "").replace(/\/+$/, "");
  const lead = list[0] || { name: "order" };
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const leadCopy = customIntro || DEFAULT_REPLENISHMENT_INTRO;

  const listItemsHtml = list
    .map((it) => {
      const label = it.variant ? `${it.name} (${it.variant})` : it.name;
      const qtySuffix = Number(it.qty) > 1 ? ` × ${Math.round(Number(it.qty))}` : "";
      return `<li style="margin-bottom:6px;"><strong>${escapeHtml(label)}</strong>${escapeHtml(qtySuffix)}</li>`;
    })
    .join("");

  const unavailableHtml = unavailable.length
    ? emailP(
        "Heads up — I left these out of your one-click cart because the exact option you ordered is currently sold out. Visit the product page to check other options or join the restock list:",
        { margin: "0 0 8px" }
      ) +
      `<ul style="margin:0 0 18px;padding-left:20px;color:#2b2118;font-size:14px;line-height:1.6;">` +
      unavailable
        .map((it) => {
          const label = it.variant ? `${it.name} (${it.variant})` : it.name;
          const href = it.id ? `${origin}/products/${encodeURIComponent(it.id)}.html` : "";
          return `<li style="margin-bottom:6px;">${escapeHtml(label)}${
            href
              ? ` — <a href="${escapeHtml(href)}" style="color:#b65c32;text-decoration:underline;">View product</a>`
              : ""
          }</li>`;
        })
        .join("") +
      `</ul>`
    : "";

  const cleanSubscribeUrl = typeof subscribeUrl === "string" ? subscribeUrl.trim() : "";
  const subscribeHtml = cleanSubscribeUrl
    ? emailP(
        `Want to keep these coming automatically? ${emailLink(
          cleanSubscribeUrl,
          "Subscribe & Save 10%"
        )} on repeat deliveries — pause, skip, or cancel anytime.`,
        { margin: "0 0 18px" }
      )
    : "";

  const bodyHtml =
    emailP(escapeHtml(leadCopy)) +
    (listItemsHtml
      ? `<ul style="margin:0 0 18px;padding-left:20px;color:#2b2118;font-size:15px;line-height:1.6;">${listItemsHtml}</ul>`
      : "") +
    renderEmailButton(reorderUrl, "Restock my cart") +
    subscribeHtml +
    unavailableHtml +
    emailP(
      "Small-batch stock moves fast, so availability is checked again at checkout. Still got plenty left? Ignore this and carry on — no hard feelings.",
      { muted: true, margin: "0" }
    );

  const preheader =
    list.length > 1
      ? `One-click restock for ${lead.name} and ${list.length - 1} more.`
      : `One-click restock for your ${lead.name}.`;

  return {
    subject: `Running low on your ${lead.name}?`,
    ...renderEmail({
      preheader,
      heading: "Running low, y'all?",
      bodyHtml
    })
  };
}

/**
 * Parses compact `metadata.recovery_cart` tokens (`id:qty`, `id:qty:variant`,
 * `id:qty:~pid=label|...`) against `productIndex` into itemized display rows.
 * Unrecognized product IDs or malformed tokens are skipped without throwing so
 * callers can fall back cleanly to generic recovery copy.
 */
export function parseRecoveryCartItems(recoveryCart, productIndex) {
  if (typeof recoveryCart !== "string" || !recoveryCart.trim()) return [];
  if (!productIndex || typeof productIndex.get !== "function") return [];

  const items = [];
  for (const rawToken of recoveryCart.split(",")) {
    const token = rawToken.trim();
    if (!token) continue;
    const parts = token.split(":");
    const id = (parts[0] || "").trim();
    if (!id) continue;
    const qty = Math.max(1, Math.min(99, Math.round(Number(parts[1]) || 1)));
    const variantRaw = parts.slice(2).join(":").trim();

    if (id === "custom-box") {
      if (!variantRaw.startsWith("~")) continue;
      const memberLabels = [];
      for (const pair of variantRaw.slice(1).split("|")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx === -1) continue;
        let pid;
        let label;
        try {
          pid = decodeURIComponent(pair.slice(0, eqIdx)).trim();
          label = decodeURIComponent(pair.slice(eqIdx + 1)).trim();
        } catch {
          continue;
        }
        const member = pid ? productIndex.get(pid) : null;
        if (!member || !member.name) continue;
        memberLabels.push(label ? `${member.name} (${label})` : member.name);
      }
      if (!memberLabels.length) continue;
      items.push({
        id,
        name: "Build-Your-Own Box",
        variant: memberLabels.join(", "),
        qty,
        unitPrice: null
      });
      continue;
    }

    const entry = productIndex.get(id);
    if (!entry || !entry.name) continue;

    let variant = "";
    let unitPrice = Number.isFinite(entry.price) ? entry.price : null;

    if (variantRaw.startsWith("~")) {
      const choiceParts = [];
      let deltaSum = 0;
      for (const pair of variantRaw.slice(1).split("|")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx === -1) continue;
        let pid;
        let label;
        try {
          pid = decodeURIComponent(pair.slice(0, eqIdx)).trim();
          label = decodeURIComponent(pair.slice(eqIdx + 1)).trim();
        } catch {
          continue;
        }
        if (!pid || !label) continue;
        const member = productIndex.get(pid);
        choiceParts.push(member && member.name ? `${member.name}: ${label}` : label);
        const memberOpts =
          member && member.variants && Array.isArray(member.variants.options)
            ? member.variants.options
            : [];
        const matchedOpt = memberOpts.find((o) => o && o.label === label);
        if (matchedOpt && Number.isFinite(Number(matchedOpt.priceDelta))) {
          deltaSum += Number(matchedOpt.priceDelta);
        }
      }
      variant = choiceParts.join(", ");
      if (unitPrice !== null) unitPrice = Math.max(0, unitPrice + deltaSum);
    } else if (variantRaw) {
      variant = variantRaw;
      const opts =
        entry.variants && Array.isArray(entry.variants.options) ? entry.variants.options : [];
      const matchedOpt = opts.find((o) => o && o.label === variantRaw);
      if (matchedOpt && unitPrice !== null && Number.isFinite(Number(matchedOpt.priceDelta))) {
        unitPrice = Math.max(0, unitPrice + Number(matchedOpt.priceDelta));
      }
    }

    items.push({ id: entry.id, name: entry.name, variant, qty, unitPrice });
  }
  return items;
}

/**
 * Abandoned checkout: the Stripe-issued or storefront recovery URL, sent at
 * +45 minutes (step 1) and once more at +24 hours (`followup: true`).
 *
 * Renders an itemized list of left-behind products (name, variant, quantity,
 * unit price) when `options.items` is non-empty, falling back cleanly to
 * generic recovery copy when cart item data is unavailable.
 */
export function recoveryEmail(recoveryUrl, intro, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const isFollowup = Boolean(opts.followup);
  const items = (Array.isArray(opts.items) ? opts.items : []).filter((it) => it && it.name);
  const isStorefrontLink =
    typeof recoveryUrl === "string" && /[?&]recovery=1(?:&|$)/.test(recoveryUrl);

  const defaultLead = isFollowup
    ? isStorefrontLink
      ? "Just one quick follow-up from Y'allternative Living in case yesterday got busy. This link reloads your cart in the shop whenever you're ready — this is the last reminder."
      : "Just one quick follow-up from Y'allternative Living in case yesterday got busy. Your checkout link is still ready whenever you want to pick back up — this is the last reminder."
    : isStorefrontLink
      ? "No judgment — checkout is a whole ordeal sometimes. This link reloads your cart in the shop so you can pick up right where you left off."
      : DEFAULT_RECOVERY_INTRO;
  const lead = (typeof intro === "string" && intro.trim()) || defaultLead;
  const buttonLabel = isStorefrontLink ? "Return to your cart" : "Finish checking out";
  const footerHtml = isStorefrontLink
    ? "Small-batch items aren&#39;t held while you decide, so availability is checked again at checkout. If you changed your mind, that&#39;s allowed too — nothing has been charged."
    : "This link is good for 30 days. If you changed your mind, that&#39;s allowed too — nothing has been charged.";
  const heading = isFollowup ? "Still thinking it over?" : "You left something in your cart";
  const subject = isFollowup
    ? "Still thinking it over? Your cart is waiting"
    : "You left something in your cart";
  const preheader = isFollowup
    ? isStorefrontLink
      ? "A quick reminder — reload your cart at Y'allternative Living whenever you're ready."
      : "A quick reminder — your cart at Y'allternative Living is still ready when you are."
    : isStorefrontLink
      ? "Reload your cart in the shop whenever you're ready."
      : "Everything is still waiting in your cart whenever you're ready.";

  const listItemsHtml = items
    .map((it) => {
      const label = it.variant ? `${it.name} (${it.variant})` : it.name;
      const qty = Math.max(1, Math.round(Number(it.qty) || 1));
      const priceText =
        it.unitPrice !== null && it.unitPrice !== undefined && Number.isFinite(Number(it.unitPrice))
          ? ` &mdash; $${Number(it.unitPrice).toFixed(2)}`
          : "";
      return `<li style="margin-bottom:6px;"><strong>${escapeHtml(label)}</strong> &times; ${qty}${priceText}</li>`;
    })
    .join("");
  const itemsBlockHtml = listItemsHtml
    ? `<ul style="margin:0 0 18px;padding-left:20px;color:#2b2118;font-size:15px;line-height:1.6;">${listItemsHtml}</ul>`
    : "";

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    itemsBlockHtml +
    renderEmailButton(recoveryUrl, buttonLabel) +
    emailP(footerHtml, { muted: true, margin: "0" });
  return {
    subject,
    ...renderEmail({
      preheader,
      heading,
      bodyHtml
    })
  };
}

function renderPromoCodeEmail({
  leadHtml,
  codeLabel,
  code,
  subline,
  ctaUrl,
  ctaLabel,
  extraHtml = "",
  closingHtml,
  subject,
  preheader,
  heading,
  loyalty
}) {
  const bodyHtml =
    emailP(leadHtml) +
    renderCodeWell({ label: codeLabel, value: code, subline }) +
    renderEmailButton(ctaUrl, ctaLabel) +
    extraHtml +
    emailP(closingHtml, { muted: true, margin: "0" });
  const opts = { preheader, heading, bodyHtml };
  return { subject, ...(loyalty ? renderLoyaltyEmail(opts, loyalty) : renderEmail(opts)) };
}

const DEFAULT_PROMO_CLOSING =
  "Tap the button above to apply it automatically, or enter it in your cart under &ldquo;Add promo code&rdquo;.";

/** Birthday club: a single-use $5 code, on the day. */
export function birthdayEmail(code, amountCents, siteOrigin, intro) {
  const amount = (amountCents / 100).toFixed(2);
  const customIntro = typeof intro === "string" ? intro.trim() : "";
  const rendered = renderPromoCodeEmail({
    leadHtml: customIntro
      ? escapeHtml(customIntro)
      : `Here&#39;s <strong>$${escapeHtml(amount)} off</strong>, because you told me when to celebrate you and I wrote it down.`,
    codeLabel: "Your birthday code",
    code,
    subline: customIntro
      ? `$${amount} off on orders $20+ — one use, yours only, good for 30 days.`
      : "One use, yours only, good for 30 days on orders $20+.",
    ctaUrl: `${siteOrigin}/shop.html?promo=${encodeURIComponent(code)}`,
    ctaLabel: "Go treat yourself",
    closingHtml: DEFAULT_PROMO_CLOSING,
    subject: `Happy birthday — here's $${amount} on me`,
    preheader: `Happy birthday — here is $${amount} off your next order.`,
    heading: "Happy birthday, y'all"
  });
  return customIntro
    ? { ...rendered, text: rendered.text.replace(code, `$${amount} off: ${code}`) }
    : rendered;
}

/**
 * The welcome code, sent to the address it was minted for. Includes both the
 * single-use promo code and (when provided) a signed claim link to
 * `welcome.html?t=<token>` that reveals the code card and auto-applies it to
 * the cart in one click.
 */
export function welcomeCodeEmail(code, siteOrigin, claimUrl) {
  const hasClaimUrl = typeof claimUrl === "string" && claimUrl.trim().length > 0;
  return renderPromoCodeEmail({
    leadHtml:
      "Thanks for joining the list. Here&#39;s the 10% off I promised for your first order.",
    codeLabel: "Your welcome code",
    code,
    subline: `One use, first order only, good for ${WELCOME_CODE_DAYS} days.`,
    ctaUrl: hasClaimUrl
      ? claimUrl.trim()
      : `${siteOrigin}/shop.html?promo=${encodeURIComponent(code)}`,
    ctaLabel: hasClaimUrl ? "Apply 10% off & start shopping" : "Start shopping",
    closingHtml: DEFAULT_PROMO_CLOSING,
    subject: "Your Y'allternative Living welcome code",
    preheader: "Your 10% welcome code is inside.",
    heading: "Welcome to the list, y'all"
  });
}

/**
 * "Did you mean to change your birthday?" -- the only way a birthday already
 * on file is changed. The form on thank-you.html is unauthenticated, so the
 * new date only lands when someone who can read this inbox clicks through.
 */
export function birthdayChangeEmail(monthDay, confirmUrl) {
  const [mm, dd] = String(monthDay).split("-");
  const pretty = `${mm}/${dd}`;
  const bodyHtml =
    emailP(
      `Someone (hopefully you) asked me to change the birthday on file for this address to <strong>${escapeHtml(pretty)}</strong>.`
    ) +
    renderEmailButton(confirmUrl, "Yes, change it") +
    emailP(
      "If that wasn&#39;t you, ignore this email and nothing changes. The link stops working in 24 hours.",
      { muted: true, margin: "0" }
    );
  return {
    subject: "Confirm your new birthday",
    ...renderEmail({
      preheader: `Confirm your new birthday: ${pretty}.`,
      heading: "Confirm your birthday",
      bodyHtml
    })
  };
}

/** Loyalty payout: the points turned into a code without anyone asking. */
export function loyaltyRewardEmail(
  code,
  amountCents,
  pointsSpent,
  siteOrigin,
  pointsUrl,
  loyaltyConfig
) {
  const loyalty = normalizeLoyaltyConfig(loyaltyConfig);
  const unit = pointsSpent === 1 ? loyalty.singular : loyalty.name;
  const amount = (amountCents / 100).toFixed(2);
  return renderPromoCodeEmail({
    leadHtml: `That&#39;s ${escapeHtml(String(pointsSpent))} ${escapeHtml(unit)} cashed in. No account to log into, no balance to babysit — I did it for you.`,
    codeLabel: "Your reward code",
    code,
    subline: "One use, yours only, good for 30 days.",
    ctaUrl: `${siteOrigin}/shop.html?promo=${encodeURIComponent(code)}`,
    ctaLabel: "Spend it",
    extraHtml: pointsLine(pointsUrl, loyalty),
    closingHtml:
      "Tap the button above to apply it automatically. Points keep adding up from here; the next code turns up on its own.",
    subject: `Your ${loyalty.name} just turned into $${amount} off`,
    preheader: `Your ${pointsSpent} ${unit} turned into $${amount} off.`,
    heading: `You just earned $${amount} off`,
    loyalty
  });
}

/** Referral reward: a friend completed their first order using your link. */
export function referralRewardEmail(code, amountCents, siteOrigin) {
  const amount = (amountCents / 100).toFixed(2);
  return renderPromoCodeEmail({
    leadHtml:
      "Your friend just placed their first order using your referral link, so here is your thank-you from the workbench.",
    codeLabel: "Your $5 referral reward code",
    code,
    subline: "One use, yours only, good for 30 days.",
    ctaUrl: `${siteOrigin}/shop.html?promo=${encodeURIComponent(code)}`,
    ctaLabel: "Shop with your $5 off",
    closingHtml:
      "Tap the button above to apply it automatically in your cart. Your personal referral link in Your Orders keeps working for every new friend you send my way.",
    subject: `Your friend ordered — here's $${amount} off`,
    preheader: `Your friend ordered — here is your $${amount} off code.`,
    heading: `You earned $${amount} off`
  });
}

const REWARD_EXPIRY_LABELS = Object.freeze({
  welcome: "welcome code",
  birthday: "birthday code",
  loyalty: "reward code",
  referral: "referral reward code"
});

function formatRewardExpiryDate(expiresAtSec) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIMEZONE,
    month: "long",
    day: "numeric",
    year: "numeric"
  }).format(new Date(expiresAtSec * 1000));
}

function formatRewardDiscountLabel(discount, amountCents) {
  if (typeof discount === "string" && discount.trim()) return discount.trim();
  const cents = Number(amountCents);
  if (Number.isFinite(cents) && cents > 0) {
    const dollars = cents / 100;
    return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)} off`;
  }
  return "";
}

/**
 * Shared 5-day pre-expiry reminder for welcome, birthday, Alt-Points, and
 * referral promo codes. Warm solo-maker voice, zero review links (FTC 16 CFR 465).
 */
export function rewardExpiryReminderEmail(args) {
  const params = args || {};
  const source = String(params.source || "").trim();
  const code = String(params.code || "").trim();
  const label = REWARD_EXPIRY_LABELS[source] || "reward code";
  const discount = formatRewardDiscountLabel(params.discount, params.amountCents) || "discount";
  const expiresAt = Number(params.expiresAt) || 0;
  const expiryDate = formatRewardExpiryDate(expiresAt);
  const origin = String(params.siteOrigin || "").replace(/\/+$/, "");
  const shopUrl = `${origin}/shop.html?promo=${encodeURIComponent(code)}`;
  const minCents = Number(params.minimumAmountCents);
  const minDollars =
    Number.isFinite(minCents) && minCents > 0
      ? Number.isInteger(minCents / 100)
        ? String(minCents / 100)
        : (minCents / 100).toFixed(2)
      : "";
  const subline =
    source === "welcome"
      ? `One use, first order only — expires ${expiryDate}.`
      : minDollars
        ? `One use on orders $${minDollars}+ — expires ${expiryDate}.`
        : `One use — expires ${expiryDate}.`;

  return renderPromoCodeEmail({
    leadHtml: `Quick heads-up before it slips away — your <strong>${escapeHtml(discount)}</strong> ${escapeHtml(label)} expires on <strong>${escapeHtml(expiryDate)}</strong>, and I didn&#39;t want you to lose it.`,
    codeLabel: `Your ${label}`,
    code,
    subline,
    ctaUrl: shopUrl,
    ctaLabel: `Use your ${discount} in the shop`,
    closingHtml: DEFAULT_PROMO_CLOSING,
    subject: `Your ${discount} Y'allternative Living ${label} expires ${expiryDate}`,
    preheader: `Use your ${discount} ${label} before ${expiryDate}.`,
    heading: `Your ${discount} code expires soon`
  });
}

/**
 * Schedules one idempotent `reward-expiry-reminder` row in `email_queue` 5 days
 * before `expiresAt` (Unix seconds). Safe to call on retries.
 */
export async function scheduleRewardExpiryReminder(db, args, now = Date.now()) {
  const params = args || {};
  const id = String(params.id || "").trim();
  const source = String(params.source || "").trim();
  const code = String(params.code || "").trim();
  const promoId = String(params.promoId || "").trim();
  const expiresAt = Math.round(Number(params.expiresAt) || 0);
  if (!db || !id || !REWARD_EXPIRY_LABELS[source] || !code || !promoId || expiresAt * 1000 <= now) {
    return { queued: false };
  }
  const sendAfter = Math.max(now, expiresAt * 1000 - REWARD_EXPIRY_REMINDER_LEAD_MS);
  const payload = { source, code, promoId, expiresAt };
  if (typeof params.discount === "string" && params.discount.trim()) {
    payload.discount = params.discount.trim();
  }
  if (Number.isFinite(Number(params.amountCents)) && Number(params.amountCents) > 0) {
    payload.amountCents = Math.round(Number(params.amountCents));
  }
  if (Number.isFinite(Number(params.minimumAmountCents)) && Number(params.minimumAmountCents) > 0) {
    payload.minimumAmountCents = Math.round(Number(params.minimumAmountCents));
  }
  if (typeof params.rewardId === "string" && params.rewardId.trim()) {
    payload.rewardId = params.rewardId.trim();
  }
  if (typeof params.sessionId === "string" && params.sessionId.trim()) {
    payload.sessionId = params.sessionId.trim();
  }
  if (typeof params.canonicalHash === "string" && params.canonicalHash.trim()) {
    payload.canonicalHash = params.canonicalHash.trim();
  }
  return enqueueEmail(
    db,
    {
      id,
      kind: "reward-expiry-reminder",
      email: params.email,
      payload,
      sendAfter
    },
    now
  );
}

/* -------------------------------------------------------------- the sender */

/**
 * The ONLY way a marketing email leaves this Worker.
 *
 * @param {object} env
 * @param {object} db D1 binding
 * @param {{to: string, topic: string, subject: string, html: string, text: string,
 *          idempotencyKey: string}} message
 * @returns {Promise<{ok: boolean, skipped?: boolean, reason?: string}>}
 */
export async function sendMarketingEmail(env, db, message) {
  const topic = message && message.topic;
  if (!isValidEmailTopic(topic)) {
    throw new TypeError(`retention: sendMarketingEmail requires a valid topic (got "${topic}").`);
  }
  const config = retentionConfig(env);
  let to;
  try {
    to = normalizeEmail(message.to);
  } catch {
    return { ok: false, skipped: true, reason: "invalid_address" };
  }
  if (await isSuppressed(db, to, topic)) {
    return { ok: false, skipped: true, reason: "suppressed" };
  }
  if (!config.signingSecret) {
    // No secret means no unsubscribe link can be signed, and an email without a
    // working opt-out is not one this shop is willing to send. Refusing is the
    // point: a "best effort" send here would be the first CAN-SPAM problem.
    return { ok: false, skipped: true, reason: "unconfigured_signing_secret" };
  }

  const token = await unsubscribeToken(config.signingSecret, to);
  const unsubUrl = `${config.siteOrigin}/api/unsubscribe?t=${token}`;
  await rememberContact(db, await unsubscribeId(config.signingSecret, to), to);

  const postal =
    env && typeof env.SHOP_POSTAL_ADDRESS === "string" && env.SHOP_POSTAL_ADDRESS.trim()
      ? env.SHOP_POSTAL_ADDRESS.trim()
      : "Y'allternative Living, Landrum, SC";
  const footerHtml =
    '<p class="yl-muted" style="font-size:12px;line-height:1.6;color:#5b4d3d;margin:0;">You are getting this because you ' +
    "ordered from Y&#39;allternative Living or signed up for its emails. " +
    `<a class="yl-link" style="color:#7f4a13;text-decoration:underline;" href="${escapeHtml(unsubUrl)}">Manage email preferences or unsubscribe</a>, ` +
    `or email <a class="yl-link" style="color:#7f4a13;text-decoration:underline;" href="mailto:${REPLY_TO}?subject=unsubscribe">${REPLY_TO}</a>, ` +
    `and these emails stop. ${escapeHtml(postal)}.</p>`;
  const footerText =
    "\n\n---\nYou are getting this because you ordered from Y'allternative Living or signed up for " +
    `its emails. Manage email preferences or unsubscribe: ${unsubUrl} (or email ${REPLY_TO}).\n${postal}.`;

  return sendEmail(
    env,
    {
      from: config.from,
      to,
      reply_to: REPLY_TO,
      subject: message.subject,
      html: injectEmailFooter(message.html, footerHtml),
      text: `${message.text}${footerText}`,
      headers: {
        // RFC 8058 one-click: the mail client POSTs the URL below, which is
        // exactly what POST /api/unsubscribe answers.
        "List-Unsubscribe": `<${unsubUrl}>, <mailto:${REPLY_TO}?subject=unsubscribe>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
      }
    },
    message.idempotencyKey
  );
}

/* ------------------------------------------------------------- the schedule */

function categoryDelayDays(categories) {
  const list = String(categories || "")
    .split(",")
    .filter(Boolean);
  // Mixed orders take the SLOW delay: a shirt can be judged on arrival, a salve
  // cannot, and asking too early about the salve is the mistake that matters.
  if (list.length && list.every((c) => FAST_REVIEW_CATEGORIES.includes(c))) {
    return REVIEW_DELAY_DAYS.fast;
  }
  return REVIEW_DELAY_DAYS.slow;
}

/**
 * When each post-purchase row is due, given the moment the parcel left.
 *
 * The one place the two delays are turned into timestamps, so the enqueue and
 * the later re-anchor cannot drift apart on the arithmetic.
 */
function sequenceDueAt(dispatchAt, categories, guideDelayMs, replenishDelayMs) {
  const guide = Number.isFinite(guideDelayMs) ? guideDelayMs : USAGE_GUIDE_AFTER_DISPATCH_MS;
  const replenish = Number.isFinite(replenishDelayMs)
    ? replenishDelayMs
    : replenishmentCategoryDelayDays(categories) * DAY;
  return {
    "usage-guide": dispatchAt + guide,
    "review-request": dispatchAt + categoryDelayDays(categories) * DAY,
    replenishment: dispatchAt + replenish
  };
}

/**
 * Queues the post-purchase sequence for one recorded order. All rows are
 * INSERT OR IGNORE, so a redelivered webhook queues nothing.
 *
 * Scheduled against ASSUMED dispatch, because at this point the order has been
 * paid for and nothing more: it has not been packed, and the shop has not typed
 * a fulfilment status onto it yet. `reanchorOrderSequence` corrects all pending
 * rows when that happens.
 *
 * @returns {Promise<{usageGuide: boolean, reviewRequest: boolean, replenishment: boolean}>}
 */
export async function scheduleOrderSequence(db, signal, now = Date.now(), site = null) {
  const orderId = signal.order_id || signal.orderId;
  const placedAt = Number(signal.placed_at || signal.placedAt || now);
  const productIds = String(signal.product_ids || signal.productIds || "");
  const categories = String(signal.categories || "");
  const email = signal.email;
  const due = sequenceDueAt(
    placedAt + assumedDispatchMs(categories),
    categories,
    usageGuideDelayMs(site),
    replenishmentDelayMs(categories, site)
  );

  const usage = await enqueueEmail(
    db,
    {
      id: `usage-guide:${orderId}`,
      kind: "usage-guide",
      email,
      payload: { orderId, productIds },
      sendAfter: due["usage-guide"]
    },
    now
  );
  const review = await enqueueEmail(
    db,
    {
      id: `review-request:${orderId}`,
      kind: "review-request",
      email,
      payload: { orderId, productIds },
      sendAfter: due["review-request"]
    },
    now
  );
  const replenish = hasConsumableCategory(categories)
    ? await enqueueEmail(
        db,
        {
          id: `replenishment:${orderId}`,
          kind: "replenishment",
          email,
          payload: { orderId, productIds, placedAt },
          sendAfter: due.replenishment
        },
        now
      )
    : { queued: false };
  return {
    usageGuide: usage.queued,
    reviewRequest: review.queued,
    replenishment: replenish.queued
  };
}

/**
 * Moves this order's post-purchase rows onto the REAL dispatch moment.
 *
 * Called from the ship notice (routes/ship-notice.js), because that is the one
 * point in the system where somebody has said out loud that the parcel is gone.
 * The passed `dispatchAt` is the moment the notice went out rather than the
 * `shipped_at` metadata string beside it: that field is free text the shop types
 * by hand, and a mistyped date that parses is far more dangerous here than no
 * date at all -- it would pull a review request forward into the week of the
 * order.
 *
 * Both directions are allowed. An order dispatched the same afternoon is asked
 * about EARLIER than the pessimistic assumption booked, and one that sat for a
 * week is asked about later; a `dispatchAt` before the order was even placed is
 * ignored in favour of the original schedule, because it cannot be real.
 *
 * Only pending rows move. A guide already sent stays sent, and a row the drain
 * has given up on is not quietly revived.
 *
 * @returns {Promise<{usageGuide: boolean, reviewRequest: boolean}>} which rows moved
 */
export async function reanchorOrderSequence(
  db,
  orderId,
  dispatchAt,
  now = Date.now(),
  site = null
) {
  const signal = await getOrderSignal(db, orderId);
  if (!signal) return { usageGuide: false, reviewRequest: false, replenishment: false };

  const placedAt = Number(signal.placed_at) || now;
  const dispatched = Number(dispatchAt);
  const anchor = Number.isFinite(dispatched) ? Math.max(dispatched, placedAt) : placedAt;
  const due = sequenceDueAt(
    anchor,
    signal.categories,
    usageGuideDelayMs(site),
    replenishmentDelayMs(signal.categories, site)
  );

  const usage = await rescheduleQueuedEmail(db, `usage-guide:${orderId}`, due["usage-guide"]);
  const review = await rescheduleQueuedEmail(
    db,
    `review-request:${orderId}`,
    due["review-request"]
  );
  const replenish = await rescheduleQueuedEmail(db, `replenishment:${orderId}`, due.replenishment);
  return {
    usageGuide: usage.moved,
    reviewRequest: review.moved,
    replenishment: replenish.moved
  };
}

/**
 * Mints the balance link for one recipient. Returns "" when no signing secret
 * is configured, which drops the line rather than emitting a link that cannot
 * be verified.
 */
async function pointsUrlFor(config, email) {
  if (!config.signingSecret) return "";
  try {
    const minted = await signToken(config.signingSecret, {
      email,
      purpose: "points",
      ttlSeconds: POINTS_TOKEN_TTL_SECONDS,
      maxTtlSeconds: POINTS_TOKEN_TTL_SECONDS
    });
    return `${config.siteOrigin}/thank-you.html#points=${minted.token}`;
  } catch (err) {
    console.warn("retention: could not mint a points token:", err && err.message);
    return "";
  }
}

/**
 * Is a consumable product (or specific ordered variant) currently buyable?
 * Checks `comingSoon`, `inStock === false`, variant `soldOut`, and live or
 * catalogue stock counts.
 */
function isConsumableInStock(entry, variant, liveCounts) {
  if (!entry || entry.comingSoon || entry.inStock === false) return false;
  if (variant) return isVariantInStock(entry, variant, liveCounts);
  const options = optionsOf(entry);
  if (options.length) {
    const anyAvailable = options.some((opt) => {
      if (!opt || opt.soldOut === true) return false;
      if (isOptionCounted(entry)) {
        return optionStock(entry, opt, liveCounts) > 0;
      }
      return true;
    });
    if (!anyAvailable) return false;
  }
  const count = stockLevel(entry, liveCounts);
  return count === null || count > 0;
}

async function verifyRewardExpiryReminder(env, db, row, payload, now) {
  const source = String(payload.source || "").trim();
  const code = String(payload.code || "").trim();
  const promoId = String(payload.promoId || "").trim();
  const expiresAt = Number(payload.expiresAt);
  if (
    !REWARD_EXPIRY_LABELS[source] ||
    !code ||
    !promoId ||
    !Number.isFinite(expiresAt) ||
    expiresAt * 1000 <= now
  ) {
    return false;
  }

  if (db) {
    if (source === "loyalty") {
      const reward =
        (payload.rewardId ? await getRewardById(db, payload.rewardId) : null) ||
        (await getRewardByPromoId(db, promoId));
      if (reward) {
        if (reward.status !== "active") return false;
        if (Number(reward.expiresAt) > 0 && Number(reward.expiresAt) * 1000 <= now) return false;
      }
    } else if (source === "referral") {
      const attr =
        (payload.sessionId ? await getReferralAttribution(db, payload.sessionId) : null) ||
        (await getReferralAttributionByRewardPromoId(db, promoId));
      if (attr && attr.status !== "rewarded") return false;
    } else if (source === "welcome") {
      if (await hasOrderAfter(db, row.email, 0)) return false;
      const exactHash = await hashEmail(row.email).catch(() => "");
      if (exactHash && (await hasOrders(db, exactHash))) return false;
      const canonHash =
        typeof payload.canonicalHash === "string" && payload.canonicalHash.trim()
          ? payload.canonicalHash.trim()
          : await hashEmail(canonicalEmailForDedupe(row.email)).catch(() => "");
      if (canonHash && canonHash !== exactHash && (await hasOrders(db, canonHash))) return false;
    }

    if (
      await isPromoExhaustedInD1(env, { id: promoId, max_redemptions: 1, times_redeemed: 0 }, now)
    ) {
      return false;
    }
  }

  if (env && env.STRIPE_SECRET_KEY) {
    const res = await stripeGetDetailed(env, `/promotion_codes/${encodeURIComponent(promoId)}`);
    if (!res.ok) {
      if (
        res.status === 400 ||
        res.status === 404 ||
        (res.status >= 200 && res.status < 300 && res.data && res.data.error)
      ) {
        return false;
      }
      throw new Error(
        `Stripe promotion_codes lookup failed (${res.status || res.errorCode || "error"})`
      );
    }
    const promoObj = res.data;
    if (!promoObj || typeof promoObj !== "object") return false;
    if (promoObj.active === false || Number(promoObj.times_redeemed || 0) > 0) return false;
    if (Number(promoObj.expires_at) > 0 && Number(promoObj.expires_at) * 1000 <= now) return false;
  }

  return true;
}

/**
 * Builds the message for one queued row. Returns null when the row can no
 * longer produce a sensible email (a recovery row with no URL, say), which the
 * drain records as `skipped` rather than retrying forever.
 */
async function renderQueuedEmail(
  env,
  ctx,
  row,
  productIndex,
  site,
  liveCounts = null,
  now = Date.now()
) {
  const config = retentionConfig(env);
  let payload;
  try {
    payload = JSON.parse(row.payload || "{}") || {};
  } catch {
    payload = {};
  }
  const ids = String(payload.productIds || "")
    .split(",")
    .filter(Boolean);
  const products = ids.map((id) => productIndex.get(id)).filter(Boolean);

  const automations = automationsOf(site);

  const loyalty = normalizeLoyaltyConfig(site);

  if (row.kind === "usage-guide") {
    // Savanna's switch, read here rather than at enqueue time so turning it off
    // stops the guides already queued behind it.
    if (!usageGuideEnabled(site)) return null;
    if (!products.some((p) => p && p.usageGuide)) return null;
    return usageGuideEmail(
      products,
      config.siteOrigin,
      loyalty.enabled ? await pointsUrlFor(config, row.email) : null,
      automations.usageGuideIntro,
      loyalty
    );
  }
  if (row.kind === "review-request") {
    const db = env && env.STATE_DB;
    const orderId = String(payload.orderId || "").trim();
    const seen = new Set();
    const reviewItems = [];
    const pushReviewable = (id, variant = "") => {
      if (!id || id === "gift-card" || id === "yallternative-gift-card" || seen.has(id)) return;
      const p = productIndex.get(id);
      if (!p || !p.id || p.category === "gift-cards" || p.category === "workshops") return;
      seen.add(p.id);
      reviewItems.push({ id: p.id, name: p.name || p.id, variant: String(variant || "").trim() });
    };
    const orderLines = db && orderId ? await getOrderLineItems(db, orderId).catch(() => []) : [];
    for (const line of orderLines) {
      if (!line || line.kind === "gift-card" || line.kind === "workshop") continue;
      if (Array.isArray(line.boxProductIds) && line.boxProductIds.length) {
        for (const bid of line.boxProductIds) pushReviewable(bid, "");
      } else {
        pushReviewable(line.productId, line.variant);
      }
    }
    for (const p of products) {
      if (p && p.id) pushReviewable(p.id, "");
    }
    if (!reviewItems.length) return null;
    return reviewRequestEmail(
      reviewItems,
      config.siteOrigin,
      automations.reviewRequestIntro,
      orderId
    );
  }
  if (row.kind === "replenishment") {
    if (!replenishmentEnabled(site)) return null;
    const db = env && env.STATE_DB;
    const orderId = String(payload.orderId || "").trim();
    let placedAt = Number(payload.placedAt);
    if ((!Number.isFinite(placedAt) || placedAt <= 0) && db && orderId) {
      const sig = await getOrderSignal(db, orderId).catch(() => null);
      placedAt = sig ? Number(sig.placed_at) || 0 : 0;
    }
    const reorderedIds = db
      ? await reorderedProductIdsAfter(db, row.email, orderId, placedAt)
      : new Set();

    // Prefer persisted order line items when present so quantities and variants
    // carry over into the reorder link; fall back to payload.productIds.
    const orderLines = db && orderId ? await getOrderLineItems(db, orderId) : [];
    const candidateLines = [];
    if (orderLines.length) {
      for (const line of orderLines) {
        if (!line || line.kind !== "product" || !line.productId) continue;
        const product = productIndex.get(line.productId);
        if (!product || !CONSUMABLE_CATEGORIES.includes(product.category)) continue;
        if (reorderedIds.has(product.id)) continue;
        candidateLines.push({
          id: product.id,
          name: product.name,
          product,
          qty: Math.max(1, Math.round(Number(line.quantity) || 1)),
          variant: typeof line.variant === "string" ? line.variant.trim() : ""
        });
      }
    } else {
      for (const product of products) {
        if (!product || !CONSUMABLE_CATEGORIES.includes(product.category)) continue;
        if (reorderedIds.has(product.id)) continue;
        candidateLines.push({
          id: product.id,
          name: product.name,
          product,
          qty: 1,
          variant: ""
        });
      }
    }

    const inStockLines = [];
    const unavailableLines = [];
    for (const line of candidateLines) {
      const hasVariants = optionsOf(line.product).length > 0;
      if (line.variant) {
        if (isConsumableInStock(line.product, line.variant, liveCounts)) {
          inStockLines.push(line);
        } else {
          unavailableLines.push(line);
        }
      } else if (!hasVariants && isConsumableInStock(line.product, "", liveCounts)) {
        inStockLines.push(line);
      } else {
        unavailableLines.push(line);
      }
    }
    if (!inStockLines.length) return null;

    const compact = buildReplenishmentCartParam(inStockLines);
    if (!compact) return null;
    const origin = String(config.siteOrigin || "").replace(/\/+$/, "");
    const reorderUrl = `${origin}/shop.html?cart=${encodeURIComponent(compact)}&replenish=1`;
    let hasSub = false;
    if (db) {
      const emailHash = await hashEmail(row.email).catch(() => "");
      if (emailHash) hasSub = await hasActiveSubscription(db, emailHash);
    }
    const subscribeUrl = hasSub ? "" : `${reorderUrl}&subscribe=1&interval=every-30-days`;
    return replenishmentEmail(
      inStockLines,
      reorderUrl,
      config.siteOrigin,
      automations.replenishmentEmailIntro,
      unavailableLines,
      subscribeUrl
    );
  }
  if (row.kind === "recovery" || row.kind === "recovery-followup") {
    const recoveryUrl = String(payload.recoveryUrl || "");
    if (!recoveryUrl || !/^https:\/\//.test(recoveryUrl)) return null;
    const isFollowup = row.kind === "recovery-followup";
    const delayMs = isFollowup ? RECOVERY_FOLLOWUP_DELAY_MS : RECOVERY_DELAY_MS;
    const expiredAt = Number.isFinite(Number(payload.expiredAt))
      ? Number(payload.expiredAt)
      : Math.max(0, Number(row.send_after) - delayMs);
    const db = env && env.STATE_DB;
    if (db && (await hasOrderAfter(db, row.email, expiredAt))) return null;
    let cartStr = typeof payload.recoveryCart === "string" ? payload.recoveryCart.trim() : "";
    if (!cartStr && /[?&]recovery=1(?:&|$)/.test(recoveryUrl)) {
      try {
        cartStr = new URL(recoveryUrl).searchParams.get("cart") || "";
      } catch {
        cartStr = "";
      }
    }
    const items = parseRecoveryCartItems(cartStr, productIndex);
    return recoveryEmail(recoveryUrl, isFollowup ? "" : automations.recoveryEmailIntro, {
      items,
      followup: isFollowup
    });
  }
  if (row.kind === "birthday") {
    if (!payload.code) return null;
    return birthdayEmail(
      String(payload.code),
      Number(payload.amountCents) || 500,
      config.siteOrigin,
      automations.birthdayEmailIntro
    );
  }
  if (row.kind === "loyalty-reward") {
    if (!payload.code) return null;
    return loyaltyRewardEmail(
      String(payload.code),
      Number(payload.amountCents) || 500,
      Number(payload.points) || 0,
      config.siteOrigin,
      loyalty.enabled ? await pointsUrlFor(config, row.email) : null,
      loyalty
    );
  }
  if (row.kind === "referral-reward") {
    if (!payload.code) return null;
    return referralRewardEmail(
      String(payload.code),
      Number(payload.amountCents) || 500,
      config.siteOrigin
    );
  }
  if (row.kind === "winback") {
    if (!winbackEnabled(site)) return null;
    if (!payload.code) return null;
    const db = env && env.STATE_DB;
    const lastPlacedAt = Number(payload.lastPlacedAt);
    if (db && Number.isFinite(lastPlacedAt) && lastPlacedAt > 0) {
      if (await hasOrderAfter(db, row.email, lastPlacedAt + 1)) return null;
    }
    if (db) {
      const emailHash = await hashEmail(row.email).catch(() => "");
      if (emailHash && (await hasActiveSubscription(db, emailHash))) return null;
    }
    // Rows minted before the discount was recorded cannot say what the code
    // is worth; skip them rather than send a vague "something off" email.
    if (!payload.discount) return null;
    return winbackEmail(
      String(payload.code),
      config.siteOrigin,
      automations.winbackEmailIntro,
      String(payload.discount)
    );
  }
  if (row.kind === "reward-expiry-reminder") {
    if (!rewardExpiryRemindersEnabled(site)) return null;
    const db = env && env.STATE_DB;
    const valid = await verifyRewardExpiryReminder(env, db, row, payload, now);
    if (!valid) return null;
    const discount = formatRewardDiscountLabel(payload.discount, payload.amountCents);
    if (!discount) return null;
    return rewardExpiryReminderEmail({
      source: payload.source,
      code: payload.code,
      discount,
      amountCents: payload.amountCents,
      expiresAt: payload.expiresAt,
      minimumAmountCents: payload.minimumAmountCents,
      siteOrigin: config.siteOrigin
    });
  }
  console.error(`retention: queued row ${row.id} has unknown kind "${row.kind}"`);
  return null;
}

/** Welcome emails one address may be sent per hour, whoever is asking. */
export const WELCOME_CODE_EMAIL_RATE_LIMIT = { limit: 3, period: 3600 };

/** Magic-link purpose and TTL (45 days, matching the promo code lifetime) for inbox claim links. */
export const WELCOME_CLAIM_PURPOSE = "welcome-claim";
export const WELCOME_CLAIM_TTL_SECONDS = WELCOME_CODE_DAYS * 24 * 60 * 60;

/**
 * Idempotently mints a single-use 45-day Stripe Promotion Code for an eligible
 * first-time subscriber and sends one welcome email containing both the code
 * and a signed claim link to `welcome.html?t=<token>`.
 *
 * Shared by POST /api/newsletter-signup, POST /api/welcome-code,
 * POST /api/kit-webhook, and the queued `welcome-code` recovery drain.
 *
 * @returns {Promise<{ok: boolean, status?: number, error?: string, skipped?: string, sent?: boolean}>}
 */
export async function mintAndSendWelcomeCode(env, email, canonical, config, opts = {}) {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const hash = await hashEmail(canonical);
  if (!opts.skipRateLimit) {
    const perAddress = await checkRateLimit(env, `welcome-code-mail:${hash}`, {
      ...WELCOME_CODE_EMAIL_RATE_LIMIT,
      failOpen: true
    });
    if (!perAddress.success) return { ok: true, sent: false, skipped: "rate_limited" };
  }

  // Stop before minting a Stripe Promotion Code if the address cannot receive
  // lifecycle mail (unsubscribed, bounced, or manual lock).
  if (await isSuppressed(env.STATE_DB, email, "lifecycle")) {
    return { ok: true, sent: false, skipped: "suppressed" };
  }

  let stored = await getWelcomeCode(env.STATE_DB, canonical);
  if (!stored) {
    // First order only, in the Worker's own records: Stripe's restriction
    // cannot see a returning shopper (see retention.js header).
    const exact = await hashEmail(email);
    if ((await hasOrders(env.STATE_DB, exact)) || (await hasOrders(env.STATE_DB, hash))) {
      return { ok: true, sent: false, skipped: "existing_customer" };
    }
    const expiresAt = Math.floor(now / 1000) + WELCOME_CODE_DAYS * 86400;
    const promo = await createPromotionCode(
      env,
      {
        couponId: config.welcomeCouponId,
        maxRedemptions: 1,
        expiresAt,
        firstTimeTransaction: true,
        metadata: { purpose: "welcome", email_hash: hash, order_email_hash: exact }
      },
      // Same address, same key, same code -- even if two tabs race.
      `welcome-${hash}`
    );
    if (!promo) {
      console.error("welcome-code: Stripe refused the promotion code");
      return {
        ok: false,
        status: 502,
        error: "Could not make your code just now. Please try again shortly."
      };
    }
    await saveWelcomeCode(env.STATE_DB, {
      email: canonical,
      code: promo.code,
      promoId: promo.id,
      expiresAt: promo.expiresAt || expiresAt
    });
    // Re-read rather than trusting the mint: if two tabs raced, the INSERT OR
    // IGNORE above kept the first code and this sends that one.
    stored = (await getWelcomeCode(env.STATE_DB, canonical)) || {
      code: promo.code,
      promoId: promo.id,
      expiresAt: promo.expiresAt || expiresAt
    };
    await scheduleRewardExpiryReminder(
      env.STATE_DB,
      {
        id: `reward-expiry-reminder:welcome:${hash}`,
        email,
        source: "welcome",
        code: stored.code,
        promoId: stored.promoId || promo.id,
        discount: "10% off",
        expiresAt: stored.expiresAt,
        canonicalHash: hash
      },
      now
    );
  }

  const { token } = await signToken(config.signingSecret, {
    email: canonical,
    purpose: WELCOME_CLAIM_PURPOSE,
    ttlSeconds: WELCOME_CLAIM_TTL_SECONDS,
    maxTtlSeconds: WELCOME_CLAIM_TTL_SECONDS
  });
  const claimUrl = `${config.siteOrigin}/welcome.html?t=${encodeURIComponent(token)}`;
  const message = welcomeCodeEmail(stored.code, config.siteOrigin, claimUrl);

  let sent;
  try {
    sent = await sendMarketingEmail(env, env.STATE_DB, {
      to: email,
      topic: "lifecycle",
      subject: message.subject,
      html: message.html,
      text: message.text,
      // One send per address per hour at most (the limiter above), and a
      // Resend retry inside that hour is the same email, not a second one.
      idempotencyKey:
        opts.idempotencyKey || `welcome-code-${hash.slice(0, 24)}-${Math.floor(now / 3600000)}`
    });
  } catch (err) {
    console.error("welcome-code: the email could not be sent:", err && err.message);
    sent = { ok: false };
  }
  // A suppressed address (unsubscribed or bounced) is told the same thing as
  // everyone else: it is not a subscriber, and saying so would say who is.
  if (sent && sent.ok) {
    return { ok: true, sent: true };
  }
  if (sent && sent.reason === "suppressed") {
    return { ok: true, sent: false, skipped: "suppressed" };
  }
  console.error(
    `welcome-code: the welcome email was not sent (${(sent && (sent.reason || sent.status)) || "error"})`
  );
  return {
    ok: false,
    status: 502,
    error: "Could not send your code just now. Please try again shortly."
  };
}

/**
 * Sends everything that is due. Called from the `scheduled` handler in
 * workers/checkout.js.
 *
 * @returns {Promise<{processed: number, sent: number, skipped: number, failed: number}>}
 */
function payloadOf(row) {
  try {
    const parsed = JSON.parse((row && row.payload) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function drainEmailQueue(env, ctx, now = Date.now(), limit = 25) {
  const db = env.STATE_DB;
  const summary = { processed: 0, sent: 0, skipped: 0, failed: 0 };
  if (!db) return summary;

  const rows = await dueEmails(db, now, limit);
  if (!rows.length) return summary;

  // One catalogue fetch for the whole batch, not one per row -- and one
  // settings fetch, for the same reason.
  const productIndex = await loadProductIndex(env, ctx);
  const site = await loadSiteSettings(env, ctx);
  let liveCounts = null;
  if (rows.some((r) => r.kind === "replenishment")) {
    try {
      const tracked = trackedProductsOf(productIndex);
      if (tracked.length) liveCounts = await availableCounts(db, tracked, now);
    } catch {
      liveCounts = null;
    }
  }

  for (const row of rows) {
    summary.processed++;
    let result;
    if (row.kind === "welcome-code") {
      const config = retentionConfig(env);
      let email;
      let canonical;
      try {
        email = normalizeEmail(row.email);
        const payload = payloadOf(row);
        canonical =
          typeof payload.canonical === "string" && payload.canonical.trim()
            ? payload.canonical.trim()
            : canonicalEmailForDedupe(email);
      } catch {
        await markEmailSkipped(db, row.id, now);
        summary.skipped++;
        continue;
      }
      if (
        !config.welcomeCouponId ||
        !env.STRIPE_SECRET_KEY ||
        !config.signingSecret ||
        !env.RESEND_API_KEY
      ) {
        result = { ok: false };
      } else {
        try {
          const minted = await mintAndSendWelcomeCode(env, email, canonical, config, {
            idempotencyKey: row.id,
            now,
            skipRateLimit: true
          });
          if (minted.ok && minted.sent) {
            result = { ok: true };
          } else if (minted.ok) {
            result = { ok: false, skipped: true };
          } else {
            result = { ok: false };
          }
        } catch (err) {
          console.error(`retention: welcome-code drain failed for ${row.id}:`, err && err.message);
          result = { ok: false };
        }
      }
    } else {
      let message;
      try {
        message = await renderQueuedEmail(env, ctx, row, productIndex, site, liveCounts, now);
      } catch (err) {
        console.error(`retention: render failed for ${row.id}:`, err && err.message);
        result = { ok: false };
      }
      if (!result) {
        if (!message) {
          await markEmailSkipped(db, row.id, now);
          summary.skipped++;
          continue;
        }
        const topic =
          row.kind === "reward-expiry-reminder" && payloadOf(row).source === "birthday"
            ? "birthday"
            : topicForEmailKind(row.kind);
        if (!topic) {
          await markEmailSkipped(db, row.id, now);
          summary.skipped++;
          continue;
        }
        try {
          result = await sendMarketingEmail(env, db, {
            ...message,
            to: row.email,
            topic,
            idempotencyKey: row.id
          });
        } catch (err) {
          console.error(`retention: send failed for ${row.id}:`, err && err.message);
          result = { ok: false };
        }
      }
    }
    if (result.ok) {
      await markEmailSent(db, row.id, now);
      summary.sent++;
    } else if (result.skipped) {
      // Suppressed, or unsendable by construction. Terminal, never retried.
      await markEmailSkipped(db, row.id, now);
      summary.skipped++;
    } else {
      const state = await markEmailFailed(db, row.id, now);
      summary.failed++;
      if (state.exhausted) {
        console.error(`retention: giving up on ${row.id} after ${state.attempts} attempts`);
        // The row is now terminal; nothing retries it. Keyed on the kind so
        // a Resend outage that exhausts a whole queue is one email.
        alertOwner(env, ctx, {
          key: `retention:${row.kind}`,
          subject: `A "${row.kind}" email could not be sent and has been given up on`,
          details: {
            "queue row": row.id,
            kind: row.kind,
            attempts: state.attempts,
            "what to check": "Resend -> Emails and Domains (is the domain still verified?)"
          }
        });
      }
    }
  }
  return summary;
}

/* --------------------------------------------------------------- birthdays */

/**
 * Mints and queues today's birthday codes.
 *
 * Idempotent per member per YEAR twice over: the queue row id carries the year,
 * and the Stripe idempotency key does too, so running this every hour (which
 * the cron does) sends exactly one code per person per birthday.
 *
 * @returns {Promise<{monthDay: string, matched: number, queued: number, minted: number}>}
 */
export async function runBirthdayClub(env, ctx, now = Date.now()) {
  const db = env.STATE_DB;
  const { monthDay, year, hour } = shopDateParts(now);
  const result = { monthDay, matched: 0, queued: 0, minted: 0 };
  if (!db) return result;
  // Not before breakfast, local time. The idempotency keys -- not this gate --
  // are what stop a second send, so a missed 9am tick is picked up at 10.
  if (hour < BIRTHDAY_SEND_HOUR) return result;

  const todayNy = nyClock(now).day;
  if ((await getJobState(db, "birthday-club")) === todayNy) return result;

  const config = retentionConfig(env);
  const members = await birthdaysOn(db, monthDay, 500, now);
  result.matched = members.length;
  if (!members.length) {
    await setJobState(db, "birthday-club", todayNy, now);
    return result;
  }
  if (!config.birthdayCouponId) {
    console.error(
      "retention: STRIPE_BIRTHDAY_COUPON_ID is not set -- birthday codes cannot be minted"
    );
    return result;
  }

  const prepared = await Promise.all(
    members.map(async (member) => {
      const hash = await hashEmail(member.email);
      return { member, hash, queueId: `birthday:${hash}:${year}` };
    })
  );
  const [existingIds, suppressedSet] = await Promise.all([
    existingQueuedEmailIds(
      db,
      prepared.map((p) => p.queueId)
    ),
    suppressedEmails(
      db,
      prepared.map((p) => p.member.email),
      "birthday"
    )
  ]);

  let promoFailures = 0;
  for (const { member, hash, queueId } of prepared) {
    if (existingIds.has(queueId)) continue; // already handled this year
    let normKey;
    try {
      normKey = normalizeEmail(member.email);
    } catch {
      continue;
    }
    if (suppressedSet.has(normKey)) continue;

    const expiresAt = Math.floor(now / 1000) + REWARD_CODE_DAYS * 86400;
    const promo = await createPromotionCode(
      env,
      {
        couponId: config.birthdayCouponId,
        maxRedemptions: 1,
        minimumAmountCents: 2000,
        expiresAt,
        metadata: { purpose: "birthday", email_hash: hash, year: String(year) }
      },
      `birthday-${hash}-${year}`
    );
    if (!promo) {
      promoFailures++;
      console.error(`retention: Stripe refused the birthday code for ${hash}`);
      continue;
    }
    result.minted++;
    const rewardExpiresAt = Number(promo.expiresAt) || expiresAt;
    const queued = await enqueueEmail(
      db,
      {
        id: queueId,
        kind: "birthday",
        email: member.email,
        payload: { code: promo.code, amountCents: DEFAULT_LOYALTY_REWARD_CENTS },
        sendAfter: now
      },
      now
    );
    if (queued.queued) result.queued++;
    await scheduleRewardExpiryReminder(
      db,
      {
        id: `reward-expiry-reminder:birthday:${hash}:${year}`,
        email: member.email,
        source: "birthday",
        code: promo.code,
        promoId: promo.id,
        amountCents: DEFAULT_LOYALTY_REWARD_CENTS,
        minimumAmountCents: 2000,
        expiresAt: rewardExpiresAt
      },
      now
    );
  }
  if (promoFailures === 0 && members.length < 500) {
    await setJobState(db, "birthday-club", todayNy, now);
  }
  return result;
}

/* ----------------------------------------------------------------- loyalty */

/**
 * Turns a paid order into points, then pays them out if the balance has
 * reached the threshold.
 *
 * @param {object} env
 * @param {object} ctx
 * @param {{orderId: string, email: string, amountCents: number}} order
 * @returns {Promise<{points: number, credited: boolean, reward: object|null}>}
 */
export async function creditLoyaltyForOrder(env, ctx, order, now = Date.now()) {
  const db = env.STATE_DB;
  if (!db) return { points: 0, credited: false, reward: null };
  // Honour the CMS switch: when loyalty is off, never credit points, never
  // write emails into loyalty_ledger, and never auto-mint reward codes.
  const site = await loadSiteSettings(env, ctx);
  if (site && site.enableLoyaltyPoints === false) {
    return { points: 0, credited: false, reward: null, disabled: true };
  }
  const email = normalizeEmail(order.email);
  const rate = await loadPointsPerDollar(env, ctx);
  // Whole dollars only, matching the "Earn N Alt-Points" badge the product
  // card renders from the same rate (assets/js/cart.js).
  const points = Math.floor(Math.floor(Number(order.amountCents) / 100) * rate);
  if (!(points > 0)) return { points: 0, credited: false, reward: null };

  const result = await credit(db, { email, points, orderId: order.orderId, reason: "order" }, now);
  const reward = await payOutLoyalty(env, db, { email, orderId: order.orderId }, now);
  return { points, credited: result.credited, reward };
}

/**
 * Redemption without accounts: once the balance reaches the threshold, the
 * Worker spends it on the customer's behalf and emails the code.
 *
 * ORDER OF OPERATIONS, AND WHY.
 * The debit happens FIRST, because `debit()` is the only atomic step available
 * -- its balance check lives inside the INSERT, so two concurrent webhooks
 * cannot both pay out. Minting after it is safe to retry: a repeated debit
 * returns `duplicate` rather than spending again, and the Stripe idempotency
 * key returns the SAME promotion code, so a webhook that dies between the
 * debit and the email is fully recovered by Stripe's redelivery.
 *
 * @returns {Promise<{paid: boolean, reason?: string, code?: string}|null>}
 */
export async function payOutLoyalty(env, db, args, now = Date.now()) {
  const config = retentionConfig(env);
  const email = normalizeEmail(args.email);
  const orderId = String(args.orderId || "").trim();
  if (!orderId) return null;

  const current = await balance(db, email);
  if (current < config.loyaltyThreshold) return { paid: false, reason: "below_threshold" };
  if (!config.loyaltyCouponId) {
    console.error("retention: STRIPE_LOYALTY_COUPON_ID is not set -- points cannot be paid out");
    return { paid: false, reason: "unconfigured" };
  }

  const refId = `loyalty-${orderId}`;
  const spent = await debit(
    db,
    { email, points: config.loyaltyThreshold, reason: "redemption", refId },
    now
  );
  if (!spent.ok && spent.reason !== "duplicate") {
    return { paid: false, reason: spent.reason };
  }

  const hash = await hashEmail(email);
  const expiresAt = Math.floor(now / 1000) + REWARD_CODE_DAYS * 86400;
  const promo = await createPromotionCode(
    env,
    {
      couponId: config.loyaltyCouponId,
      maxRedemptions: 1,
      expiresAt,
      metadata: { purpose: "loyalty", email_hash: hash, order_id: orderId }
    },
    `loyalty-${hash}-${orderId}`
  );
  if (!promo) {
    // The points are already spent. Throwing puts the whole webhook into
    // Stripe's retry loop, where the duplicate debit is a no-op and this mint
    // is tried again -- which is the only outcome that does not lose the code.
    throw new Error(`Stripe refused the loyalty promotion code for order ${orderId}`);
  }

  const rewardExpiresAt = Number(promo.expiresAt) || expiresAt;
  await recordReward(
    db,
    {
      id: refId,
      email,
      code: promo.code,
      promoId: promo.id,
      amountCents: config.loyaltyRewardCents,
      pointsSpent: config.loyaltyThreshold,
      orderId,
      expiresAt: rewardExpiresAt
    },
    now
  );

  // Skip only the marketing email when lifecycle mail is suppressed: the code
  // is still minted and stored in the customer's reward vault so earned points
  // are never stranded.
  const lifecycleSuppressed = await isSuppressed(db, email, "lifecycle");
  if (!lifecycleSuppressed) {
    await enqueueEmail(
      db,
      {
        id: `loyalty-reward:${hash}:${orderId}`,
        kind: "loyalty-reward",
        email,
        payload: {
          code: promo.code,
          promoId: promo.id,
          orderId,
          amountCents: config.loyaltyRewardCents,
          points: config.loyaltyThreshold
        },
        sendAfter: now
      },
      now
    );
  }
  await scheduleRewardExpiryReminder(
    db,
    {
      id: `reward-expiry-reminder:loyalty:${refId}`,
      email,
      source: "loyalty",
      rewardId: refId,
      code: promo.code,
      promoId: promo.id,
      amountCents: config.loyaltyRewardCents,
      expiresAt: rewardExpiresAt
    },
    now
  );
  return {
    paid: true,
    code: promo.code,
    promoId: promo.id,
    points: config.loyaltyThreshold,
    emailSuppressed: lifecycleSuppressed
  };
}

/**
 * Claws back earned Alt-Points (and deactivates any unredeemed `$5` reward
 * promo code triggered by the same order) on a full refund or chargeback.
 * Idempotent per `sessionId`.
 */
export async function revokeLoyaltyForOrder(
  env,
  sessionId,
  reason = "refund",
  now = Date.now(),
  ctx = null
) {
  const db = env && env.STATE_DB;
  const sid = String(sessionId || "").trim();
  if (!db || !sid) return { revoked: false };

  const revokeRef = `loyalty-revoke:${sid}`;
  const already = await db
    .prepare("SELECT 1 FROM loyalty_ledger WHERE ref_id = ? LIMIT 1")
    .bind(revokeRef)
    .first();
  if (already) return { revoked: false, duplicate: true };

  const earned = await db
    .prepare("SELECT email, points FROM loyalty_ledger WHERE order_id = ? AND points > 0 LIMIT 1")
    .bind(sid)
    .first();
  if (!earned || !earned.email || !(Number(earned.points) > 0)) {
    return { revoked: false, reason: "no_credit" };
  }

  let promoDeactivated = false;
  let restoredPayoutPoints = 0;
  const rewardRow = await db
    .prepare(
      "SELECT id, status, payload FROM email_queue WHERE kind = 'loyalty-reward' AND id LIKE ? LIMIT 1"
    )
    .bind(`%:${sid}`)
    .first();
  const vaultRow = await findRewardForOrder(db, sid);
  const alreadyRedeemedOrderReward = Boolean(vaultRow && vaultRow.status === "redeemed");
  if ((rewardRow || vaultRow) && !alreadyRedeemedOrderReward) {
    if (rewardRow && rewardRow.status === "pending") {
      await markEmailSkipped(db, rewardRow.id, now);
    }
    const qPayload = rewardRow ? payloadOf(rewardRow) : {};
    const promoId =
      (vaultRow && typeof vaultRow.promoId === "string" && vaultRow.promoId.trim()) ||
      (typeof qPayload.promoId === "string" ? qPayload.promoId.trim() : "");
    let unredeemed = Boolean(rewardRow && rewardRow.status === "pending" && !promoId);
    if (promoId) {
      const exhaustedInD1 = await isPromoExhaustedInD1(env, {
        id: promoId,
        max_redemptions: 1,
        times_redeemed: 0
      });
      if (!exhaustedInD1 && env.STRIPE_SECRET_KEY) {
        try {
          const promoObj = await stripeGet(env, `/promotion_codes/${encodeURIComponent(promoId)}`);
          const stripeUnused =
            promoObj && promoObj.active !== false && Number(promoObj.times_redeemed || 0) === 0;
          if (stripeUnused) {
            promoDeactivated = await deactivatePromotionCode(env, promoId);
            unredeemed = promoDeactivated;
          }
        } catch (err) {
          console.warn(
            `loyalty: could not deactivate reward promo ${promoId}:`,
            err && err.message
          );
        }
      } else if (
        !exhaustedInD1 &&
        !env.STRIPE_SECRET_KEY &&
        rewardRow &&
        rewardRow.status === "pending"
      ) {
        unredeemed = true;
      }
    }
    if (unredeemed && (promoDeactivated || (rewardRow && rewardRow.status === "pending"))) {
      if (vaultRow) {
        await markRewardStatus(db, { id: vaultRow.id }, "revoked", now);
      } else if (promoId) {
        await markRewardStatus(db, { promoId }, "revoked", now);
      }
      const payoutDebit = await db
        .prepare("SELECT points FROM loyalty_ledger WHERE ref_id = ? AND points < 0 LIMIT 1")
        .bind(`loyalty-${sid}`)
        .first();
      const restorePts = payoutDebit ? Math.abs(Number(payoutDebit.points) || 0) : 0;
      if (restorePts > 0) {
        const restoreRef = `loyalty-payout-restore:${sid}`;
        const existingRestore = await db
          .prepare("SELECT 1 FROM loyalty_ledger WHERE ref_id = ? LIMIT 1")
          .bind(restoreRef)
          .first();
        if (!existingRestore) {
          await db
            .prepare(
              "INSERT INTO loyalty_ledger (email, points, order_id, reason, ref_id, created_at) VALUES " +
                "(?, ?, NULL, 'payout_restored', ?, ?)"
            )
            .bind(earned.email, restorePts, restoreRef, now)
            .run();
          restoredPayoutPoints = restorePts;
        }
      }
    }
  }

  const revokePts = Math.round(Number(earned.points));
  await db
    .prepare(
      "INSERT INTO loyalty_ledger (email, points, order_id, reason, ref_id, created_at) VALUES " +
        "(?, ?, NULL, ?, ?, ?)"
    )
    .bind(earned.email, -revokePts, String(reason || "refund").slice(0, 64), revokeRef, now)
    .run();

  // Claw back any remaining unredeemed vault rewards (including manually
  // redeemed codes with order_id IS NULL) if reversing this order pushed the
  // customer's points balance negative.
  let postBalance = await balance(db, earned.email);
  let clawedBackVaultCount = 0;
  if (postBalance < 0) {
    const activeVault = await listActiveRewards(db, earned.email, now, 20);
    for (const rw of activeVault) {
      if (postBalance >= 0) break;
      if (!rw || !rw.promoId) continue;
      const exhaustedInD1 = await isPromoExhaustedInD1(env, {
        id: rw.promoId,
        max_redemptions: 1,
        times_redeemed: 0
      });
      if (exhaustedInD1) continue;
      let deactivated = false;
      if (env.STRIPE_SECRET_KEY) {
        try {
          const promoObj = await stripeGet(
            env,
            `/promotion_codes/${encodeURIComponent(rw.promoId)}`
          );
          if (promoObj && promoObj.active !== false && Number(promoObj.times_redeemed || 0) === 0) {
            deactivated = await deactivatePromotionCode(env, rw.promoId);
          }
        } catch (err) {
          console.warn(
            `loyalty: could not deactivate manual reward promo ${rw.promoId}:`,
            err && err.message
          );
        }
      }
      if (!deactivated) continue;
      promoDeactivated = true;
      clawedBackVaultCount += 1;
      await markRewardStatus(db, { id: rw.id }, "revoked", now);
      const restoreRef = `loyalty-clawback-restore:${sid}:${rw.id}`;
      const existingRestore = await db
        .prepare("SELECT 1 FROM loyalty_ledger WHERE ref_id = ? LIMIT 1")
        .bind(restoreRef)
        .first();
      if (!existingRestore && rw.pointsSpent > 0) {
        await db
          .prepare(
            "INSERT INTO loyalty_ledger (email, points, order_id, reason, ref_id, created_at) VALUES " +
              "(?, ?, NULL, 'payout_restored', ?, ?)"
          )
          .bind(earned.email, rw.pointsSpent, restoreRef, now)
          .run();
        restoredPayoutPoints += rw.pointsSpent;
        postBalance += rw.pointsSpent;
      }
    }
    if (postBalance < 0) {
      await alertOwner(env, ctx, {
        key: `loyalty:negative-balance:${sid}`,
        subject: `Negative Alt-Points balance after ${reason} (${sid})`,
        details: {
          order: sid,
          reason: String(reason || "refund"),
          "points reversed": String(revokePts),
          "unredeemed codes revoked": String(clawedBackVaultCount),
          "remaining balance": String(postBalance)
        }
      });
    }
  }

  return {
    revoked: true,
    pointsReversed: revokePts,
    promoDeactivated,
    restoredPayoutPoints,
    clawedBackVaultCount,
    postBalance
  };
}

/* ------------------------------------------------------ abandoned checkout */

/**
 * Queues the recovery email for an expired session, once.
 *
 * Three things must all be true: Stripe generated a recovery URL (it only does
 * when `after_expiration[recovery][enabled]` was set on the session), the
 * shopper got as far as entering an email, and they said yes to promotional
 * email in Checkout's own consent box. Consent is not implied by abandoning a
 * cart -- `consent_collection[promotions]=auto` is what asks, and
 * `session.consent.promotions === "opt_in"` is what answers.
 *
 * @returns {Promise<{queued: boolean, reason?: string}>}
 */
export async function scheduleRecoveryEmail(db, session, now = Date.now(), siteOrigin = "") {
  const recovery =
    (session.after_expiration && session.after_expiration.recovery) || session.recovery || {};
  const recoveryCart =
    session.metadata && typeof session.metadata.recovery_cart === "string"
      ? session.metadata.recovery_cart.trim()
      : "";
  let url = typeof recovery.url === "string" ? recovery.url : "";
  if (!url || !/^https:\/\//.test(url)) {
    const origin = typeof siteOrigin === "string" ? siteOrigin.trim().replace(/\/+$/, "") : "";
    if (recoveryCart && origin && /^https:\/\//.test(origin)) {
      url = `${origin}/shop.html?cart=${encodeURIComponent(recoveryCart)}&recovery=1`;
    } else {
      url = "";
    }
  }
  if (!url || !/^https:\/\//.test(url)) return { queued: false, reason: "no_recovery_url" };

  const email =
    (session.customer_details && session.customer_details.email) || session.customer_email || "";
  if (!email) return { queued: false, reason: "no_email" };

  const promotions = (session.consent && session.consent.promotions) || "";
  if (promotions !== "opt_in") return { queued: false, reason: "no_consent" };

  const payload = {
    recoveryUrl: url,
    expiredAt: now,
    ...(recoveryCart ? { recoveryCart } : {})
  };
  const first = await enqueueEmail(
    db,
    {
      id: `recovery:${session.id}`,
      kind: "recovery",
      email,
      payload,
      sendAfter: now + RECOVERY_DELAY_MS
    },
    now
  );
  const followup = await enqueueEmail(
    db,
    {
      id: `recovery-followup:${session.id}`,
      kind: "recovery-followup",
      email,
      payload,
      sendAfter: now + RECOVERY_FOLLOWUP_DELAY_MS
    },
    now
  );
  const queued = first.queued || followup.queued;
  return {
    queued,
    followupQueued: followup.queued,
    reason: queued ? undefined : "already_queued"
  };
}

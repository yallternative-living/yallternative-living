/**
 * @fileoverview Transactional Subscribe & Save renewal notices (`invoice.upcoming`)
 * and payment recovery emails (`invoice.payment_failed`).
 *
 * Both emails are transactional (marketing opt-outs do not block delivery),
 * while hard bounces and invalid addresses are still skipped via
 * `suppressionReason`. Deduplication uses `order_emails` with zero-PII keys
 * written ONLY after Resend accepts delivery, paired with deterministic
 * Resend `Idempotency-Key` headers.
 */

import { escapeHtml, resolveSiteOrigin } from "./http.js";
import { stripeGet } from "./stripe.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailLink,
  emailP,
  renderEmailButton,
  renderEmailShell,
  renderKeyValueTable
} from "./email-shell.js";
import { suppressionReason } from "../state/retention.js";
import { getSubscriptionById } from "../state/subscriptions.js";
import {
  orderEmailSent,
  recordOrderEmail,
  SUB_PAYMENT_FAILED,
  SUB_RENEWAL_NOTICE,
  SUB_WELCOME
} from "../state/order-emails.js";
import { SUBSCRIBE_INTERVALS, extractSubscriptionSummary } from "../checkout-internals.js";

const REPLY_TO = CANONICAL_ORDERS_EMAIL;
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MULTI_ITEM_SUMMARY_RE = /(?:\(\+\d+\s+more\)|\s+\+\s+\d+\s+more\b)/i;

function hasMultipleSubscribeItems(raw) {
  if (Array.isArray(raw)) return raw.length > 1;
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 1;
  } catch {
    return false;
  }
}

function formatSubscriptionProductLabel({ baseName, variant, qty, subscribeItems }) {
  const isMultiItem =
    MULTI_ITEM_SUMMARY_RE.test(baseName) || hasMultipleSubscribeItems(subscribeItems);

  let productLabel = baseName;
  if (!isMultiItem) {
    if (variant && !productLabel.toLowerCase().includes(variant.toLowerCase())) {
      productLabel = `${productLabel} (${variant})`;
    }
    if (qty > 1) {
      productLabel = `${productLabel} × ${qty}`;
    }
  }
  return productLabel;
}

function cleanKeyPart(value, maxLen = 120) {
  return String(value || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "")
    .slice(0, maxLen);
}

/**
 * Builds a deterministic, zero-PII `order_emails` id keyed on subscription and
 * invoice (or billing cycle timestamp when `invoice.upcoming` has no `id`).
 */
export function subscriptionInvoiceSendId(subscriptionId, inv, fallbackSuffix = "cycle") {
  const subPart = cleanKeyPart(subscriptionId, 120);
  const invPart = cleanKeyPart(inv && inv.id, 120);
  if (invPart) return `${subPart}:${invPart}`;
  const line = inv && inv.lines && Array.isArray(inv.lines.data) ? inv.lines.data[0] : null;
  const ts =
    Number(inv && inv.next_payment_attempt) ||
    Number(inv && inv.period_end) ||
    Number(line && line.period && line.period.start) ||
    Number(line && line.period && line.period.end) ||
    Number(inv && inv.created) ||
    0;
  const cyclePart = ts > 0 ? String(Math.floor(ts)) : cleanKeyPart(fallbackSuffix, 40) || "cycle";
  return `${subPart}:${cyclePart}`;
}

function formatUsd(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n) || n < 0) return "";
  return `$${(n / 100).toFixed(2)}`;
}

function formatUtcDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(n));
}

function extractInvoiceDetails(inv, subRow) {
  const line = inv && inv.lines && Array.isArray(inv.lines.data) ? inv.lines.data[0] : null;
  const subObj =
    inv && inv.subscription && typeof inv.subscription === "object" ? inv.subscription : null;
  const md =
    (inv && inv.subscription_details && inv.subscription_details.metadata) ||
    (line && line.metadata) ||
    (subObj && subObj.metadata) ||
    {};

  const baseName =
    String(md.yl_product_name || "").trim() ||
    String((subRow && subRow.productName) || "").trim() ||
    String((line && line.description) || "").trim() ||
    "Subscribe & Save order";
  const variant =
    String(md.yl_variant_label || "").trim() ||
    String((subRow && subRow.variantLabel) || "").trim();
  const qty =
    Number(md.yl_quantity) ||
    Number(subRow && subRow.quantity) ||
    Number(line && line.quantity) ||
    1;

  const productLabel = formatSubscriptionProductLabel({
    baseName,
    variant,
    qty,
    subscribeItems: md.yl_subscribe_items
  });

  const intervalKey =
    String(md.yl_interval_key || "").trim() || String((subRow && subRow.intervalKey) || "").trim();
  const cadenceLabel =
    (Object.hasOwn(SUBSCRIBE_INTERVALS, intervalKey) && SUBSCRIBE_INTERVALS[intervalKey].label) ||
    "";

  const renewalSec =
    Number(inv && inv.next_payment_attempt) ||
    Number(inv && inv.period_end) ||
    Number(line && line.period && line.period.start) ||
    Number(line && line.period && line.period.end) ||
    0;
  const renewalMs =
    renewalSec > 0 ? renewalSec * 1000 : Number(subRow && subRow.currentPeriodEnd) || 0;
  const renewalDate = formatUtcDate(renewalMs);

  const rawAmount =
    inv && inv.amount_due !== undefined && inv.amount_due !== null
      ? Number(inv.amount_due)
      : inv && inv.total !== undefined && inv.total !== null
        ? Number(inv.total)
        : subRow && subRow.unitAmountCents
          ? subRow.unitAmountCents * (subRow.quantity || 1)
          : NaN;
  const amountFormatted = Number.isFinite(rawAmount) && rawAmount > 0 ? formatUsd(rawAmount) : "";

  return { productSummary: baseName, productLabel, cadenceLabel, renewalDate, amountFormatted };
}

async function resolveSubscriberEmail(inv, subRow, env) {
  const direct = inv && typeof inv.customer_email === "string" ? inv.customer_email.trim() : "";
  if (direct) return direct;

  const embedded =
    inv &&
    inv.customer &&
    typeof inv.customer === "object" &&
    typeof inv.customer.email === "string"
      ? inv.customer.email.trim()
      : "";
  if (embedded) return embedded;

  const custId =
    (inv && typeof inv.customer === "string" && inv.customer.trim()) ||
    (inv && inv.customer && typeof inv.customer === "object" && inv.customer.id) ||
    (subRow && subRow.customerId) ||
    "";
  if (custId && env && env.STRIPE_SECRET_KEY) {
    const cust = await stripeGet(env, `/customers/${encodeURIComponent(custId)}`).catch(() => null);
    if (cust && typeof cust.email === "string" && cust.email.trim()) {
      return cust.email.trim();
    }
  }
  return "";
}

async function isAddressBlocked(db, email) {
  if (!email) return true;
  if (db) {
    const reason = await suppressionReason(db, email);
    return reason === "bounce" || reason === "invalid";
  }
  return !BASIC_EMAIL_RE.test(email);
}

/**
 * Builds the transactional advance renewal notice email (HTML + plain text).
 */
export function subscriptionRenewalNoticeEmail(details, siteOrigin) {
  const ordersUrl = `${siteOrigin}/orders.html`;
  const { productSummary, productLabel, cadenceLabel, renewalDate, amountFormatted } = details;
  const rows = [["Item", productLabel]];
  if (cadenceLabel) rows.push(["Cadence", cadenceLabel]);
  if (renewalDate) rows.push(["Renewal date", renewalDate]);
  if (amountFormatted) rows.push(["Estimated total", amountFormatted]);

  const bodyHtml =
    emailP(
      `Your Y&#39;allternative Living Subscribe &amp; Save order is scheduled to renew automatically${
        renewalDate ? ` on <strong>${escapeHtml(renewalDate)}</strong>` : " soon"
      }.`
    ) +
    renderKeyValueTable(rows) +
    renderEmailButton(ordersUrl, "Manage your subscription") +
    emailP(
      `Unless skipped, paused, or canceled before the renewal date, the payment method on file will be charged automatically for each recurring cycle. To skip this shipment, change delivery cadence, update your payment method, or cancel at any time, sign in on the shop&#39;s Orders page at ${emailLink(ordersUrl, ordersUrl)} or reply to this email for help from Y&#39;allternative Living.`,
      { muted: true, margin: "0" }
    );

  const preheader = `Your Y'allternative Living Subscribe & Save order renews${
    renewalDate ? ` on ${renewalDate}` : " soon"
  }${amountFormatted ? ` (${amountFormatted})` : ""}.`;

  const html = renderEmailShell({
    preheader,
    heading: "Upcoming subscription renewal",
    bodyHtml
  });

  const textLines = [
    "Upcoming subscription renewal",
    "",
    `Your Y'allternative Living Subscribe & Save order is scheduled to renew automatically${
      renewalDate ? ` on ${renewalDate}` : " soon"
    }.`,
    "",
    `Item: ${productLabel}`,
    ...(cadenceLabel ? [`Cadence: ${cadenceLabel}`] : []),
    ...(renewalDate ? [`Renewal date: ${renewalDate}`] : []),
    ...(amountFormatted ? [`Estimated total: ${amountFormatted}`] : []),
    "",
    `Manage your subscription: ${ordersUrl}`,
    "",
    "Unless skipped, paused, or canceled before the renewal date, the payment method on file will be charged automatically for each recurring cycle. To skip this shipment, change delivery cadence, update your payment method, or cancel at any time, sign in on the shop's Orders page or reply to this email for help from Y'allternative Living."
  ];

  return {
    subject: `Upcoming Subscribe & Save renewal — ${productSummary}`,
    html,
    text: textLines.join("\n")
  };
}

/**
 * Builds the transactional payment recovery email for a failed renewal charge.
 */
export function subscriptionPaymentFailedEmail(details, siteOrigin) {
  const ordersUrl = `${siteOrigin}/orders.html`;
  const { productSummary, productLabel, amountFormatted } = details;
  const rows = [["Item", productLabel]];
  if (amountFormatted) rows.push(["Amount due", amountFormatted]);
  rows.push(["Status", "Past due"]);

  const bodyHtml =
    emailP(
      "The automatic renewal charge for your Y&#39;allternative Living Subscribe &amp; Save order did not go through, and your subscription is currently marked past due."
    ) +
    renderKeyValueTable(rows) +
    renderEmailButton(ordersUrl, "Update payment method") +
    emailP(
      `Sign in on the shop&#39;s Orders page at ${emailLink(ordersUrl, ordersUrl)} and open Manage billing to update your card and keep deliveries active. You can also pause or cancel your subscription there at any time, or reply to this email for help from Y&#39;allternative Living.`,
      { muted: true, margin: "0" }
    );

  const preheader = `A Subscribe & Save renewal payment${
    amountFormatted ? ` of ${amountFormatted}` : ""
  } did not go through. Update your payment method on the shop's Orders page.`;

  const html = renderEmailShell({
    preheader,
    heading: "Subscription payment did not go through",
    bodyHtml
  });

  const textLines = [
    "Subscription payment did not go through",
    "",
    "The automatic renewal charge for your Y'allternative Living Subscribe & Save order did not go through, and your subscription is currently marked past due.",
    "",
    `Item: ${productLabel}`,
    ...(amountFormatted ? [`Amount due: ${amountFormatted}`] : []),
    "Status: Past due",
    "",
    `Update your payment method: ${ordersUrl}`,
    "",
    "Sign in on the shop's Orders page and open Manage billing to update your card and keep deliveries active. You can also pause or cancel your subscription there at any time, or reply to this email for help from Y'allternative Living."
  ];

  return {
    subject: `Action needed: subscription payment failed — ${productSummary}`,
    html,
    text: textLines.join("\n")
  };
}

function shouldSkipUpcoming(inv, subRow) {
  const subObj =
    inv && inv.subscription && typeof inv.subscription === "object" ? inv.subscription : null;
  const statuses = [subObj && subObj.status, subRow && subRow.status]
    .filter(Boolean)
    .map((s) => String(s).toLowerCase());
  if (statuses.some((s) => s === "canceled" || s === "paused")) return true;
  if (subObj && (subObj.cancel_at_period_end || subObj.pause_collection)) return true;
  if (subRow && subRow.cancelAtPeriodEnd) return true;
  return false;
}

async function deliverSubscriptionEmail({ inv, subId, env, kind, fallbackSuffix, buildEmail }) {
  const db = env && env.STATE_DB ? env.STATE_DB : null;
  const subRow = db ? await getSubscriptionById(db, subId) : null;

  if (kind === SUB_RENEWAL_NOTICE && shouldSkipUpcoming(inv, subRow)) {
    return { sent: false, reason: "inactive-subscription" };
  }

  const sendId = subscriptionInvoiceSendId(subId, inv, fallbackSuffix);
  if (db && (await orderEmailSent(db, kind, sendId))) {
    return { sent: false, reason: "already-sent", sendId };
  }

  if (!env || !env.RESEND_API_KEY) {
    console.log(`subscription-emails: RESEND_API_KEY is not set -- skipping ${kind} for ${subId}`);
    return { sent: false, reason: "resend-unconfigured", sendId };
  }

  const email = await resolveSubscriberEmail(inv, subRow, env);
  if (!email) {
    return { sent: false, reason: "no-email", sendId };
  }

  if (await isAddressBlocked(db, email)) {
    return { sent: false, reason: "suppressed", sendId };
  }

  const details = extractInvoiceDetails(inv, subRow);
  const message = buildEmail(details, resolveSiteOrigin(env));
  const idempotencyKey = `${kind}-${sendId}`.slice(0, 255);
  const delivery = await sendEmail(
    env,
    {
      from: fromAddress(env),
      to: email,
      reply_to: REPLY_TO,
      subject: message.subject,
      html: message.html,
      text: message.text
    },
    idempotencyKey
  );

  if (!delivery || !delivery.ok) {
    throw new Error(`${kind}: Resend refused delivery (${(delivery && delivery.status) || 502})`);
  }

  if (db) {
    await recordOrderEmail(db, kind, sendId);
  }
  return { sent: true, sendId };
}

/**
 * Builds the Day-0 transactional Subscribe & Save welcome and cadence confirmation email.
 */
export function subscriptionWelcomeEmail(details, siteOrigin) {
  const ordersUrl = `${siteOrigin}/orders.html`;
  const { productSummary, productLabel, cadenceLabel, discountPercent, renewalDate } = details;
  const rows = [["Plan", productLabel]];
  if (cadenceLabel) rows.push(["Cadence", cadenceLabel]);
  if (Number.isFinite(discountPercent) && discountPercent > 0) {
    rows.push(["Recurring savings", `${discountPercent}% off`]);
  }
  if (renewalDate) rows.push(["Next renewal", renewalDate]);

  const bodyHtml =
    emailP(
      "Your Y&#39;allternative Living Subscribe &amp; Save plan is active. Here are your recurring delivery details for future reference."
    ) +
    renderKeyValueTable(rows) +
    renderEmailButton(ordersUrl, "Manage your subscription") +
    emailP(
      `Your subscription renews automatically at the cadence above unless you skip, pause, or cancel before the next renewal date. Manage your cadence, skip a shipment, update your payment method, or cancel anytime with a passwordless link on the shop&#39;s Orders page at ${emailLink(ordersUrl, ordersUrl)}, or reply to this email for help from Y&#39;allternative Living.`,
      { muted: true, margin: "0" }
    );

  const preheader = `Subscribe & Save active (${cadenceLabel || "recurring"}${
    Number.isFinite(discountPercent) && discountPercent > 0 ? `, ${discountPercent}% off` : ""
  }) — manage anytime on Your Orders.`;

  const html = renderEmailShell({
    preheader,
    heading: "Subscribe & Save confirmed",
    bodyHtml
  });

  const textLines = [
    "Subscribe & Save confirmed",
    "",
    "Your Y'allternative Living Subscribe & Save plan is active. Here are your recurring delivery details for future reference.",
    "",
    `Plan: ${productLabel}`,
    ...(cadenceLabel ? [`Cadence: ${cadenceLabel}`] : []),
    ...(Number.isFinite(discountPercent) && discountPercent > 0
      ? [`Recurring savings: ${discountPercent}% off`]
      : []),
    ...(renewalDate ? [`Next renewal: ${renewalDate}`] : []),
    "",
    `Manage your subscription: ${ordersUrl}`,
    "",
    "Your subscription renews automatically at the cadence above unless you skip, pause, or cancel before the next renewal date. Manage your cadence, skip a shipment, update your payment method, or cancel anytime with a passwordless link on the shop's Orders page or reply to this email for help from Y'allternative Living."
  ];

  return {
    subject: `Subscribe & Save confirmed — ${productSummary}`,
    html,
    text: textLines.join("\n")
  };
}

/**
 * Sends a deduplicated Day-0 Subscribe & Save confirmation email for a paid
 * subscription Checkout Session.
 */
export async function sendSubscriptionWelcomeEmail(session, env) {
  const db = env && env.STATE_DB ? env.STATE_DB : null;
  const subId =
    session && typeof session.subscription === "string"
      ? session.subscription
      : (session && session.subscription && session.subscription.id) || "";
  const sessionId = String((session && session.id) || "").trim();
  const sendId = cleanKeyPart(subId, 120) || cleanKeyPart(sessionId, 120);
  if (!sendId) return { sent: false, reason: "missing-id" };

  if (db && (await orderEmailSent(db, SUB_WELCOME, sendId))) {
    return { sent: false, reason: "already-sent", sendId };
  }

  if (!env || !env.RESEND_API_KEY) {
    console.log(
      `subscription-emails: RESEND_API_KEY is not set -- skipping ${SUB_WELCOME} for ${sendId}`
    );
    return { sent: false, reason: "resend-unconfigured", sendId };
  }

  const email =
    String(
      (session && session.customer_details && session.customer_details.email) ||
        (session && session.customer_email) ||
        ""
    ).trim() || (await resolveSubscriberEmail(session, null, env));
  if (!email) return { sent: false, reason: "no-email", sendId };

  if (await isAddressBlocked(db, email)) {
    return { sent: false, reason: "suppressed", sendId };
  }

  const md = (session && session.metadata) || {};
  const subSummary = extractSubscriptionSummary(session);
  const baseName = String(
    md.yl_product_name || md.yl_product_id || "Subscribe & Save order"
  ).trim();
  const variant = String(md.yl_variant_label || "").trim();
  const qty = Math.max(1, Number(md.yl_quantity) || 1);
  const productLabel = formatSubscriptionProductLabel({
    baseName,
    variant,
    qty,
    subscribeItems: md.yl_subscribe_items
  });

  const message = subscriptionWelcomeEmail(
    {
      productSummary: baseName,
      productLabel,
      cadenceLabel: subSummary.cadenceLabel,
      discountPercent: subSummary.discountPercent,
      renewalDate: formatUtcDate(subSummary.nextRenewalMs)
    },
    resolveSiteOrigin(env)
  );
  const idempotencyKey = `${SUB_WELCOME}-${sendId}`.slice(0, 255);
  const delivery = await sendEmail(
    env,
    {
      from: fromAddress(env),
      to: email,
      reply_to: REPLY_TO,
      subject: message.subject,
      html: message.html,
      text: message.text
    },
    idempotencyKey
  );

  if (!delivery || !delivery.ok) {
    throw new Error(
      `${SUB_WELCOME}: Resend refused delivery (${(delivery && delivery.status) || 502})`
    );
  }

  if (db) {
    await recordOrderEmail(db, SUB_WELCOME, sendId);
  }
  return { sent: true, sendId };
}

/**
 * Sends a transactional advance renewal notice for a Stripe `invoice.upcoming` event.
 */
export async function sendSubscriptionRenewalNotice(inv, subId, env) {
  return deliverSubscriptionEmail({
    inv,
    subId,
    env,
    kind: SUB_RENEWAL_NOTICE,
    fallbackSuffix: "upcoming",
    buildEmail: subscriptionRenewalNoticeEmail
  });
}

/**
 * Sends a transactional payment recovery email for a Stripe `invoice.payment_failed` event.
 */
export async function sendSubscriptionPaymentFailedEmail(inv, subId, env) {
  return deliverSubscriptionEmail({
    inv,
    subId,
    env,
    kind: SUB_PAYMENT_FAILED,
    fallbackSuffix: "failed",
    buildEmail: subscriptionPaymentFailedEmail
  });
}

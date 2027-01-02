/**
 * @fileoverview "Your order is on its way" -- the one email between the Stripe
 * receipt and the how-to-use guide.
 *
 * WHAT TRIGGERS IT: THE HOURLY CRON, NOT A WEBHOOK.
 * The shop marks an order shipped the way order-status.html already reads it:
 * three metadata keys typed onto the PaymentIntent in the Stripe Dashboard
 * (`fulfillment_status`, `tracking_url`, `shipped_at` -- see
 * state/stripe-orders.js). Nothing in Stripe fires when that metadata is
 * written -- see runShipNoticeSweep below for the event list that proves it --
 * so the Worker's hourly cron lists recent PaymentIntents and sends for every
 * one that now reads as shipped and has not been told yet. Expect the email
 * within the hour of the save, not within seconds.
 *
 * WHY IT EXISTS
 * thank-you.html has always closed with "we'll follow up once it ships" and
 * policies.html tells a customer whose parcel goes missing to "contact the
 * carrier directly with your tracking number" -- a number nothing had ever
 * sent them. The fulfilment metadata was readable only by someone who
 * remembered the order-status page existed, came back to it unprompted, and
 * still had their `cs_...` reference. This closes that: the status page stays
 * the pull, this is the push.
 *
 * IT IS TRANSACTIONAL, NOT MARKETING.
 * It is a fact about a parcel somebody paid for, so it goes through `sendEmail`
 * and NOT `sendMarketingEmail`: no unsubscribe footer, no suppression check.
 * Someone who opted out of the review request is still owed their tracking
 * number. That is also why it is not queued in `email_queue` -- everything the
 * drain touches is a marketing send by construction.
 *
 * SENT ONCE PER PARCEL, NOT ONCE PER TICK.
 * The sweep sees the same shipped order on every hourly pass for 45 days, and
 * a typo fixed in the tracking link the next day changes nothing about that.
 * `order_emails` (state/order-emails.js) records the send against the
 * PaymentIntent id AFTER Resend accepts it, so every later pass does nothing --
 * and a refused send records nothing, so the next pass retries it.
 */

import { escapeHtml, resolveSiteOrigin } from "./http.js";
import { buyerEmailOf, findSessionByPaymentIntent, stripeGet } from "./stripe.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailLink,
  emailP,
  renderEmail,
  renderEmailButton
} from "./email-shell.js";
import { deliveryKindOf, deliveryKindOfPaymentIntent, safeUrl } from "../state/stripe-orders.js";
import { automationsOf, loadSiteSettings } from "../state/site-data.js";
import {
  DELIVERED_NOTICE,
  orderEmailSent,
  PICKUP_READY,
  recordOrderEmail,
  sentOrderEmailKeys,
  SHIP_NOTICE
} from "../state/order-emails.js";
import {
  emailForHash,
  findOrderByPaymentIntent,
  findOrderBySessionId,
  findShipmentsByPaymentIntents,
  mergeShipment
} from "../state/orders.js";
import { reanchorOrderSequence } from "./retention-emails.js";

const REPLY_TO = CANONICAL_ORDERS_EMAIL;

/**
 * The `fulfillment_status` values that mean the parcel is gone.
 *
 * MUST STAY IN STEP WITH `orderStatusPlainWords` in assets/js/main.js, which
 * turns the same three strings into the word "Shipped" on order-status.html. A
 * status that says "Shipped" on the page but sends no email, or the reverse, is
 * the kind of drift nobody notices until a customer asks.
 */
export const SHIPPED_STATUSES = ["shipped", "delivered", "fulfilled"];
export const PICKUP_READY_STATUS = "ready_for_pickup";

/**
 * Maps a fulfillment status to the transactional email kind due for it, or
 * `null` when no milestone email applies.
 */
export function emailKindForStatus(value) {
  const s = String(value || "")
    .trim()
    .toLowerCase();
  if (s === "shipped" || s === "fulfilled") return SHIP_NOTICE;
  if (s === "delivered") return DELIVERED_NOTICE;
  if (s === PICKUP_READY_STATUS) return PICKUP_READY;
  return null;
}

/** Fallback opening line when `site.automations.shipNoticeIntro` is unset. */
export const DEFAULT_SHIP_NOTICE_INTRO =
  "Packed by hand, taped up, and handed over to the carrier. Your order has left Landrum, SC and is officially somebody else's problem for a few days.";

/**
 * The buyer's shipping email.
 *
 * `reference` is the `cs_...` the customer already has -- it is on the
 * thank-you page and in Stripe's receipt -- and order-status.html reads
 * `?session_id=` to prefill its lookup form, so the link lands on a page that
 * is one click from answering "where is it".
 */
export function shipNoticeEmail(reference, trackingUrl, siteOrigin, intro) {
  const statusUrl = `${siteOrigin}/order-status.html?session_id=${encodeURIComponent(reference)}`;
  const lead = (typeof intro === "string" && intro.trim()) || DEFAULT_SHIP_NOTICE_INTRO;
  const track = trackingUrl
    ? renderEmailButton(trackingUrl, "Track this shipment")
    : emailP(
        "No tracking link on this one yet. If it has not turned up in a few days, hit reply and I'll chase it down.",
        { muted: true }
      );

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    track +
    emailP(
      `Your reference is <strong>${escapeHtml(reference)}</strong>. You can check where it stands anytime on ${emailLink(statusUrl, "order status")}.`,
      { muted: true }
    ) +
    emailP(
      "Anything not right when it lands — wrong item, damaged jar, or missing parcel — just hit reply. A real person reads it.",
      { muted: true, margin: "0" }
    );

  return {
    subject: "Your order just left Landrum",
    ...renderEmail({
      preheader: "Your order has left Landrum, SC and is on its way.",
      heading: "It's on its way",
      bodyHtml
    })
  };
}

/**
 * Delivery confirmation email sent when a physical order is marked `delivered`.
 */
export function deliveredNoticeEmail(reference, trackingUrl, siteOrigin) {
  const statusUrl = `${siteOrigin}/order-status.html?session_id=${encodeURIComponent(reference)}`;
  const track = trackingUrl ? renderEmailButton(trackingUrl, "View tracking details") : "";
  const bodyHtml =
    emailP("Your Y'allternative Living order has been marked delivered.") +
    track +
    emailP(
      `Your reference is <strong>${escapeHtml(reference)}</strong>. You can review your order anytime on ${emailLink(statusUrl, "order status")}.`,
      { muted: true }
    ) +
    emailP(
      "If anything arrived damaged, missing, or not quite right, just hit reply — a real person at the shop reads every message.",
      { muted: true, margin: "0" }
    );

  return {
    subject: "Your Y'allternative Living order was delivered",
    ...renderEmail({
      preheader: "Your Y'allternative Living order has been marked delivered.",
      heading: "Your order was delivered",
      bodyHtml
    })
  };
}

/**
 * Market pickup-ready email sent when a pickup order is marked `ready_for_pickup`.
 */
export function pickupReadyEmail(reference, pickupMarket, siteOrigin) {
  const market = typeof pickupMarket === "string" ? pickupMarket.trim() : "";
  const statusUrl = `${siteOrigin}/order-status.html?session_id=${encodeURIComponent(reference)}`;
  const lead = market
    ? `Your order is packed and ready for pick-up at ${market}. Stop by the Y'allternative Living booth and share your order reference.`
    : "Your order is packed and ready for market pick-up. Stop by the Y'allternative Living booth and share your order reference.";

  const bodyHtml =
    emailP(escapeHtml(lead)) +
    emailP(
      `Your reference is <strong>${escapeHtml(reference)}</strong>. You can check your order details anytime on ${emailLink(statusUrl, "order status")}.`,
      { muted: true }
    ) +
    emailP(
      "Need to coordinate pick-up or have a question before market day? Just hit reply — a real person at the shop reads every message.",
      { muted: true, margin: "0" }
    );

  return {
    subject: market
      ? `Your order is ready for pick-up at ${market}`
      : "Your Y'allternative Living order is ready for pick-up",
    ...renderEmail({
      preheader: market
        ? `Packed and waiting at the Y'allternative Living booth at ${market}.`
        : "Packed and waiting for market pick-up.",
      heading: "Ready for market pick-up",
      bodyHtml
    })
  };
}

/**
 * Sends the notice for one PaymentIntent, if it is due one.
 *
 * Called for every shipped intent the sweep finds, every hour, so ORDER OF THE
 * CHECKS IS THE COST CONTROL: is the status a shipped one, and has this order
 * already been written to -- both answered before the Stripe session lookup,
 * so an order told last week costs one D1 read and no API call per tick.
 *
 * A REFUSED SEND THROWS, with nothing recorded. The sweep catches it, counts
 * it, carries on with the rest, and the next hourly pass tries this order
 * again. (The dormant webhook branch in stripe-webhook.js catches the same
 * throw as a failure, which would make Stripe redeliver -- if Stripe ever
 * sent the event.)
 *
 * @param {object} intent the PaymentIntent, from the sweep's list
 * @param {object} env    needs STRIPE_SECRET_KEY, RESEND_API_KEY; STATE_DB optional
 * @param {object} [ctx]  the Worker execution context, for the settings fetch
 * @returns {Promise<object>} an outcome for the sweep log
 */
async function resolveExpressBuyerEmail(intent, db, env) {
  const receiptEmail =
    intent && typeof intent.receipt_email === "string" ? intent.receipt_email.trim() : "";
  if (receiptEmail) return receiptEmail;

  const latestCharge =
    intent && intent.latest_charge && typeof intent.latest_charge === "object"
      ? intent.latest_charge
      : null;
  const billingEmail =
    latestCharge &&
    latestCharge.billing_details &&
    typeof latestCharge.billing_details.email === "string"
      ? latestCharge.billing_details.email.trim()
      : "";
  if (billingEmail) return billingEmail;

  const intentId = intent && typeof intent.id === "string" ? intent.id : "";
  if (db && intentId) {
    try {
      const orderRow = await findOrderByPaymentIntent(db, intentId);
      if (orderRow && orderRow.email_hash) {
        const d1Email = await emailForHash(db, orderRow.email_hash);
        if (typeof d1Email === "string" && d1Email.trim()) return d1Email.trim();
      }
    } catch (err) {
      console.warn(
        "ship-notice: could not resolve express buyer email from D1:",
        err && err.message
      );
    }
  }

  if (!latestCharge && intentId && env && env.STRIPE_SECRET_KEY) {
    try {
      const expanded = await stripeGet(
        env,
        `/payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`
      );
      if (expanded && typeof expanded === "object") {
        const expandedReceipt =
          typeof expanded.receipt_email === "string" ? expanded.receipt_email.trim() : "";
        if (expandedReceipt) return expandedReceipt;
        const expandedCharge =
          expanded.latest_charge && typeof expanded.latest_charge === "object"
            ? expanded.latest_charge
            : null;
        const expandedBilling =
          expandedCharge &&
          expandedCharge.billing_details &&
          typeof expandedCharge.billing_details.email === "string"
            ? expandedCharge.billing_details.email.trim()
            : "";
        if (expandedBilling) return expandedBilling;
      }
    } catch (err) {
      console.warn("ship-notice: could not expand PaymentIntent charge:", err && err.message);
    }
  }

  return "";
}

function normalizedShipmentFromMetadata(metadata) {
  const rawStatus =
    typeof metadata.fulfillment_status === "string" ? metadata.fulfillment_status : "";
  const status = rawStatus.slice(0, 40).trim().toLowerCase() || "shipped";
  const trackingUrl = safeUrl(metadata.tracking_url) || null;
  const rawShippedAt =
    typeof metadata.shipped_at === "string" ? metadata.shipped_at.trim().slice(0, 40) : "";
  const shippedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawShippedAt) ? rawShippedAt : null;
  return { status, trackingUrl, shippedAt };
}

function deliveryGuardSkip(kind, deliveryKind, trackingUrl, metadata) {
  if (kind === PICKUP_READY) {
    return deliveryKind === "pickup" ? null : `non-pickup:${deliveryKind || "unknown"}`;
  }
  if (
    deliveryKind === "workshop" ||
    (deliveryKind === "pickup" && !trackingUrl) ||
    (metadata && metadata.yl_has_physical === "false" && !trackingUrl)
  ) {
    return `non-shipping:${deliveryKind}`;
  }
  return null;
}

async function sendFulfillmentEmail({
  kind,
  idempotencyTarget,
  orderRef,
  to,
  trackingUrl,
  pickupMarket,
  env,
  ctx,
  db,
  now
}) {
  const siteOrigin = resolveSiteOrigin(env);
  const site = await loadSiteSettings(env, ctx).catch(() => ({}));
  const automations = automationsOf(site);

  let body;
  if (kind === DELIVERED_NOTICE) {
    body = deliveredNoticeEmail(orderRef, trackingUrl, siteOrigin);
  } else if (kind === PICKUP_READY) {
    body = pickupReadyEmail(orderRef, pickupMarket, siteOrigin);
  } else {
    body = shipNoticeEmail(orderRef, trackingUrl, siteOrigin, automations.shipNoticeIntro);
  }

  const delivery = await sendEmail(
    env,
    { from: fromAddress(env), to, reply_to: REPLY_TO, ...body },
    `${kind}-${idempotencyTarget}`
  );
  if (!delivery.ok) {
    // Nothing recorded, so the next pass or retry gets a clean run at it.
    throw new Error(`Resend refused the ${kind} email for ${idempotencyTarget}`);
  }

  const outcome = { emailed: to, order: orderRef, kind, tracking: Boolean(trackingUrl) };
  if (!db) {
    console.warn("ship-notice: STATE_DB is missing; this send is not recorded");
    return { ...outcome, recorded: false, reanchored: null };
  }
  await recordOrderEmail(db, kind, idempotencyTarget, now);

  /* Anchor the post-purchase retention sequence to actual dispatch or confirmed
     delivery. rescheduleQueuedEmail updates only pending rows in place, so
     re-anchoring on delivery never duplicates scheduled marketing emails. */
  let reanchored = null;
  if (kind === SHIP_NOTICE || kind === DELIVERED_NOTICE) {
    try {
      reanchored = await reanchorOrderSequence(db, orderRef, now, now, site);
    } catch (err) {
      console.warn("ship-notice: could not re-anchor the sequence:", err && err.message);
    }
  }
  return { ...outcome, recorded: true, reanchored };
}

export async function emailShipNotice(intent, env, ctx, now = Date.now(), options = {}) {
  const { skipMerge = false, skipSentCheck = false, d1Order = null } = options || {};
  const metadata = (intent && intent.metadata) || {};
  const kind = emailKindForStatus(metadata.fulfillment_status);
  if (!kind) return { skipped: "not-shipped" };

  const intentId = intent && typeof intent.id === "string" ? intent.id : "";
  if (!intentId) return { skipped: "no-payment-intent-id" };

  const db = env.STATE_DB || null;
  /* The customer's order history (state/orders.js) takes the status and the
     tracking link from the same metadata, BEFORE the already-sent check: a
     tracking link corrected the day after the notice went out still has to
     reach the page. Costs a write only when the values changed. Non-fatal --
     the notice itself is the thing that must not be lost. */
  if (db && !skipMerge) {
    try {
      await mergeShipment(
        db,
        {
          paymentIntent: intentId,
          status: metadata.fulfillment_status,
          trackingUrl: safeUrl(metadata.tracking_url),
          shippedAt:
            typeof metadata.shipped_at === "string"
              ? metadata.shipped_at.trim().slice(0, 40) || null
              : null
        },
        now
      );
    } catch (err) {
      console.warn("ship-notice: could not merge tracking into orders:", err && err.message);
    }
  }
  if (db && !skipSentCheck && (await orderEmailSent(db, kind, intentId))) {
    return { skipped: "already-sent" };
  }

  let orderRef;
  let to;
  let deliveryKind;
  let pickupMarket;
  if (db && d1Order && kind !== PICKUP_READY && d1Order.session_id && d1Order.email_hash) {
    try {
      const d1Email = await emailForHash(db, d1Order.email_hash);
      if (typeof d1Email === "string" && d1Email.trim()) {
        orderRef = d1Order.session_id;
        to = d1Email.trim();
        deliveryKind = d1Order.delivery || "ship";
        pickupMarket = String(metadata.pickup_market || "").trim();
      }
    } catch (err) {
      console.warn("ship-notice: could not resolve buyer email from D1:", err && err.message);
    }
  }
  if (!to) {
    const session = await findSessionByPaymentIntent(env, intentId);
    if (session) {
      orderRef = session.id;
      to = buyerEmailOf(session);
      deliveryKind = deliveryKindOf(session);
      pickupMarket = String(
        (session.metadata && session.metadata.pickup_market) || metadata.pickup_market || ""
      ).trim();
    } else if (metadata.yl_checkout_flow === "express") {
      orderRef = intentId;
      to = await resolveExpressBuyerEmail(intent, db, env);
      deliveryKind = deliveryKindOfPaymentIntent(intent, null);
      pickupMarket = String(metadata.pickup_market || "").trim();
    } else {
      return { skipped: "no-session" };
    }
  }
  const trackingUrl = safeUrl(metadata.tracking_url);
  const skipReason = deliveryGuardSkip(kind, deliveryKind, trackingUrl, metadata);
  if (skipReason) return { skipped: skipReason };
  if (!to) return { skipped: "no-buyer-email" };

  return sendFulfillmentEmail({
    kind,
    idempotencyTarget: intentId,
    orderRef,
    to,
    trackingUrl,
    pickupMarket,
    env,
    ctx,
    db,
    now
  });
}

/**
 * Sends a fulfillment milestone email for a $0 / 100%-gift-card-covered
 * Checkout Session that has no Stripe PaymentIntent. Keys `order_emails` and
 * Resend idempotency on `sessionId` and resolves buyer email + delivery mode
 * from D1 (`orders` + `emailForHash`) or Stripe Checkout Session fallback.
 */
export async function emailSessionFulfillmentNotice(args, env, ctx, now = Date.now()) {
  const params = args || {};
  const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
  if (!sessionId) return { skipped: "no-session-id" };

  const kind = emailKindForStatus(params.status);
  if (!kind) return { skipped: "not-shipped" };

  const db = (env && env.STATE_DB) || null;
  if (db && (await orderEmailSent(db, kind, sessionId))) {
    return { skipped: "already-sent" };
  }

  let to = "";
  let deliveryKind = null;
  let pickupMarket = "";

  if (db) {
    try {
      const orderRow = await findOrderBySessionId(db, sessionId);
      if (orderRow) {
        if (orderRow.delivery) deliveryKind = orderRow.delivery;
        if (typeof orderRow.pickupMarket === "string" && orderRow.pickupMarket.trim()) {
          pickupMarket = orderRow.pickupMarket.trim();
        }
        if (orderRow.emailHash) {
          const d1Email = await emailForHash(db, orderRow.emailHash);
          if (typeof d1Email === "string" && d1Email.trim()) to = d1Email.trim();
        }
      }
    } catch (err) {
      console.warn("ship-notice: could not read $0 order from D1:", err && err.message);
    }
  }

  const needsSession = !to || !deliveryKind || (kind === PICKUP_READY && !pickupMarket);
  if (needsSession && env && env.STRIPE_SECRET_KEY) {
    if (sessionId.startsWith("in_")) {
      try {
        const invoice = await stripeGet(env, `/invoices/${encodeURIComponent(sessionId)}`);
        if (invoice && typeof invoice === "object") {
          const invMeta =
            invoice.metadata && typeof invoice.metadata === "object" ? invoice.metadata : null;
          const parentSubMeta =
            invoice.parent &&
            invoice.parent.subscription_details &&
            invoice.parent.subscription_details.metadata &&
            typeof invoice.parent.subscription_details.metadata === "object"
              ? invoice.parent.subscription_details.metadata
              : null;
          const legacySubMeta =
            invoice.subscription_details &&
            invoice.subscription_details.metadata &&
            typeof invoice.subscription_details.metadata === "object"
              ? invoice.subscription_details.metadata
              : null;
          if (!to && typeof invoice.customer_email === "string" && invoice.customer_email.trim()) {
            to = invoice.customer_email.trim();
          }
          if (!pickupMarket) {
            pickupMarket =
              (invMeta &&
                typeof invMeta.pickup_market === "string" &&
                invMeta.pickup_market.trim()) ||
              (parentSubMeta &&
                typeof parentSubMeta.pickup_market === "string" &&
                parentSubMeta.pickup_market.trim()) ||
              (legacySubMeta &&
                typeof legacySubMeta.pickup_market === "string" &&
                legacySubMeta.pickup_market.trim()) ||
              "";
          }
          if (!deliveryKind) {
            if (pickupMarket) {
              deliveryKind = "pickup";
            } else if (invoice.customer_shipping || invoice.shipping_details) {
              deliveryKind = "ship";
            }
          }
        }
      } catch (err) {
        console.warn("ship-notice: could not look up Invoice:", err && err.message);
      }
    } else {
      try {
        const session = await stripeGet(env, `/checkout/sessions/${encodeURIComponent(sessionId)}`);
        if (session && typeof session === "object") {
          if (!to) to = buyerEmailOf(session);
          if (!deliveryKind) deliveryKind = deliveryKindOf(session);
          if (!pickupMarket) {
            pickupMarket = String(
              (session.metadata && session.metadata.pickup_market) || ""
            ).trim();
          }
        }
      } catch (err) {
        console.warn("ship-notice: could not look up Checkout Session:", err && err.message);
      }
    }
  }

  const trackingUrl = safeUrl(params.trackingUrl);
  const resolvedDelivery = deliveryKind || (kind === PICKUP_READY ? "unknown" : "ship");
  const skipReason = deliveryGuardSkip(kind, resolvedDelivery, trackingUrl, null);
  if (skipReason) return { skipped: skipReason };
  if (!to) return { skipped: "no-buyer-email" };

  return sendFulfillmentEmail({
    kind,
    idempotencyTarget: sessionId,
    orderRef: sessionId,
    to,
    trackingUrl,
    pickupMarket,
    env,
    ctx,
    db,
    now
  });
}

/* ------------------------------------------------------------- the sweep */

/** How far back the sweep looks. An order older than this that is only now
    being marked shipped is a correction, not a dispatch worth an email. */
export const SWEEP_WINDOW_DAYS = 45;
const SWEEP_PAGE = 100;
const SWEEP_MAX_PAGES = 10;

/**
 * The real trigger for the ship notice.
 *
 * Stripe fires NO event when the metadata on a PaymentIntent is edited --
 * checked against the full snapshot-event list on 2026-09-04: the
 * payment_intent.* events are created, succeeded, payment_failed, canceled,
 * processing, requires_action, amount_capturable_updated and
 * partially_funded, and `payment_intent.updated` does not exist (only
 * `charge.updated` and `transfer.updated` fire on a metadata edit). The
 * webhook branch that listens for it is therefore never reached; this sweep,
 * run from the Worker's hourly cron, is what actually sends the email.
 *
 * It lists the PaymentIntents of the last SWEEP_WINDOW_DAYS and hands every
 * one whose `fulfillment_status` reads shipped to emailShipNotice(), which
 * already refuses to send twice (order_emails) and already returns early for
 * everything that is not a dispatch. A Resend failure for one order is
 * logged and does not stop the rest; the next tick retries it, because
 * nothing was recorded.
 *
 * @param {object} env needs STRIPE_SECRET_KEY, RESEND_API_KEY, STATE_DB
 * @param {object} [ctx]
 * @param {number} [now]
 * @returns {Promise<object>} counts for the cron log
 */
export async function runShipNoticeSweep(env, ctx, now = Date.now()) {
  if (!env || !env.STRIPE_SECRET_KEY) return { skipped: "no-stripe-key" };
  const createdGte = Math.floor(now / 1000) - SWEEP_WINDOW_DAYS * 86400;
  const counts = { scanned: 0, shipped: 0, sent: 0, skipped: 0, failed: 0 };
  let startingAfter = null;
  const db = env.STATE_DB || null;
  for (let page = 0; page < SWEEP_MAX_PAGES; page++) {
    const params = new URLSearchParams({
      limit: String(SWEEP_PAGE),
      "created[gte]": String(createdGte)
    });
    if (startingAfter) params.set("starting_after", startingAfter);
    const list = await stripeGet(env, `/payment_intents?${params.toString()}`);
    if (!list || !Array.isArray(list.data)) break;
    const shippedIntents = [];
    for (const intent of list.data) {
      counts.scanned++;
      const metadata = (intent && intent.metadata) || {};
      const kind = emailKindForStatus(metadata.fulfillment_status);
      if (!kind) continue;
      counts.shipped++;
      shippedIntents.push({ intent, kind });
    }

    let batchReady = false;
    let sentKeys = null;
    let existingShipments = null;
    if (db && shippedIntents.length > 0) {
      const pairs = [];
      const ids = [];
      for (const { intent, kind } of shippedIntents) {
        const id = intent && typeof intent.id === "string" ? intent.id : "";
        if (!id) continue;
        ids.push(id);
        pairs.push([kind, id]);
      }
      if (ids.length > 0) {
        try {
          [sentKeys, existingShipments] = await Promise.all([
            sentOrderEmailKeys(db, pairs),
            findShipmentsByPaymentIntents(db, ids)
          ]);
          batchReady = true;
        } catch (err) {
          console.warn(
            "ship-notice sweep: batch D1 pre-read failed, falling back per-intent:",
            err && err.message
          );
        }
      }
    }

    for (const { intent, kind } of shippedIntents) {
      const intentId = intent && typeof intent.id === "string" ? intent.id : "";
      const metadata = (intent && intent.metadata) || {};
      try {
        if (batchReady && intentId) {
          const existing = existingShipments.get(intentId);
          if (
            existing &&
            existing.status !== "refunded" &&
            existing.status !== "disputed" &&
            existing.status !== "disputed_lost"
          ) {
            const next = normalizedShipmentFromMetadata(metadata);
            const changed =
              existing.status !== next.status ||
              existing.trackingUrl !== next.trackingUrl ||
              (next.shippedAt !== null && existing.shippedAt !== next.shippedAt);
            if (changed) {
              try {
                await mergeShipment(
                  db,
                  {
                    paymentIntent: intentId,
                    status: metadata.fulfillment_status,
                    trackingUrl: next.trackingUrl,
                    shippedAt: next.shippedAt
                  },
                  now
                );
              } catch (err) {
                console.warn(
                  "ship-notice: could not merge tracking into orders:",
                  err && err.message
                );
              }
            }
          }
          if (sentKeys.has(`${kind}:${intentId}`)) {
            counts.skipped++;
            continue;
          }
          const outcome = await emailShipNotice(intent, env, ctx, now, {
            skipMerge: true,
            skipSentCheck: true
          });
          if (outcome && outcome.emailed) counts.sent++;
          else counts.skipped++;
        } else {
          const outcome = await emailShipNotice(intent, env, ctx, now);
          if (outcome && outcome.emailed) counts.sent++;
          else counts.skipped++;
        }
      } catch (err) {
        counts.failed++;
        console.error("ship-notice sweep:", intent && intent.id, err && err.message);
      }
    }
    if (!list.has_more || !list.data.length) break;
    startingAfter = list.data[list.data.length - 1].id;
  }
  return counts;
}

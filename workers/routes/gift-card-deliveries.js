/**
 * @fileoverview Scheduled digital gift card dispatch (hourly Worker cron) and
 * self-serve resend / send-now endpoint (`POST /api/orders/gift-card-resend`).
 *
 * GUARDRAILS
 *   - Never stores plaintext gift card codes in D1 or returns them from any
 *     order-history / resend API response. Codes are re-derived on demand via
 *     `deriveGiftCardCode(sessionId, unitKey, env.STRIPE_WEBHOOK_SECRET)`.
 *   - Transactional delivery ONLY: sends directly via `sendEmail` (Resend),
 *     completely separate from `drainEmailQueue` / `sendMarketingEmail`, so
 *     marketing `email_suppression` never blocks a paid gift card and no
 *     marketing unsubscribe footer is attached.
 *   - Stable idempotency keys:
 *       * Scheduled or early "send now": `gift-email-${sessionId}-${unitKey}`
 *       * Resend #N:                     `gift-resend-${sessionId}-${unitKey}-${N}`
 *   - Rate limits: per-IP (10 / 10 min), per-emailHash (10 / hour), plus a
 *     per-card 5-minute cooldown and 5-resend cap.
 */

import { ClientError, cleanText, json, readJson, stripControlChars } from "./http.js";
import { findOrderForEmailHash } from "../state/orders.js";
import {
  claimGiftCardDeliveryForSend,
  evaluateGiftCardDeliveryEligibility,
  evaluateGiftCardEditEligibility,
  findGiftCardDelivery,
  fulfillDigitalOrderIfAllGiftCardsSent,
  getSerializedGiftCardDelivery,
  GIFT_CARD_RESEND_COOLDOWN_MS,
  hasPendingCancelRequest,
  listDueGiftCardDeliveries,
  markGiftCardDeliverySent,
  MAX_DELIVERY_ATTEMPTS,
  MAX_GIFT_CARD_RESENDS,
  recordGiftCardDeliveryAttemptFailure,
  recordGiftCardResend,
  releaseGiftCardDeliveryLease,
  serializeGiftCardDelivery,
  updateGiftCardDelivery
} from "../state/gift-card-deliveries.js";
import { giftCardLedger } from "../state/gift-card-ledger.js";
import { suppressionReason } from "../state/retention.js";
import { ensureSchema } from "../state/migrations.js";
import { loadSiteSettings } from "../state/site-data.js";
import { CANONICAL_ORDERS_EMAIL } from "./email-shell.js";
import {
  deriveGiftCardCode,
  fromAddress,
  recipientEmailBody,
  sendEmail,
  validateGiftCardDeliverOn
} from "./gift-cards.js";
import { alertOwner } from "./alerts.js";
import { runOrderSelfService } from "./order-self-service.js";

export const GIFT_CARD_RESEND_IP_RATE_LIMIT = { limit: 10, period: 600 };
export const GIFT_CARD_RESEND_EMAIL_RATE_LIMIT = { limit: 10, period: 3600 };
export const GIFT_CARD_UPDATE_IP_RATE_LIMIT = { limit: 15, period: 600 };
export const GIFT_CARD_UPDATE_EMAIL_RATE_LIMIT = { limit: 20, period: 3600 };

const MAX_RECIPIENT_EMAIL_LEN = 254;
const MAX_PERSONAL_MESSAGE_LEN = 500;
const RECIPIENT_EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/;

const BAD_SESSION_MESSAGE =
  "Your order session has expired or is invalid. Request a fresh link on Your Orders to manage your gift card.";

/**
 * Builds the Resend idempotency key for an initial, scheduled, or edited-retry
 * gift card delivery. Unedited rows retain `gift-email-${sessionId}-${unitKey}`;
 * edited rows append `-v${editVersion}` so failed retries of the same version
 * still deduplicate while buyer edits mint a fresh Resend key.
 */
export function giftCardDeliveryIdempotencyKey(row) {
  const base = `gift-email-${row.sessionId}-${row.unitKey}`;
  const editVersion = Number(row.editVersion != null ? row.editVersion : row.edit_version) || 0;
  if (editVersion > 0) {
    return `${base}-v${editVersion}`;
  }
  return base;
}

/**
 * Hourly transactional cron step: delivers all due `scheduled` gift cards
 * (`status = 'scheduled' AND deliver_at <= now`) directly via Resend.
 *
 * Completely independent of `drainEmailQueue` / `email_suppression`.
 *
 * @param {object} env
 * @param {object} ctx
 * @param {number} [now]
 * @returns {Promise<{processed: number, sent: number, failed: number, retried: number}>}
 */
export async function runScheduledGiftCardDeliveries(env, ctx, now = Date.now()) {
  if (!env || !env.STATE_DB || !env.STRIPE_WEBHOOK_SECRET) {
    return { processed: 0, sent: 0, failed: 0, retried: 0 };
  }
  await ensureSchema(env.STATE_DB);
  const due = await listDueGiftCardDeliveries(env.STATE_DB, now, 50);
  if (!due.length) {
    return { processed: 0, sent: 0, failed: 0, retried: 0 };
  }

  const site = await loadSiteSettings(env, ctx).catch(() => ({}));
  const automations =
    (site && site.automations && typeof site.automations === "object" && site.automations) || {};
  const shopGiftNote = automations.giftCardRecipientNote || "";

  let sent = 0;
  let failed = 0;
  let retried = 0;

  for (const row of due) {
    const claim = await claimGiftCardDeliveryForSend(
      env.STATE_DB,
      row.sessionId,
      row.unitKey,
      now,
      { expectedUpdatedAt: row.updatedAt }
    );
    if (!claim.claimed) continue;

    let deliveryOk = false;
    let errorDetail = "";
    try {
      const code = await deriveGiftCardCode(row.sessionId, row.unitKey, env.STRIPE_WEBHOOK_SECRET);
      const body = recipientEmailBody(
        code,
        row.amountCents,
        row.senderName,
        row.personalMessage,
        shopGiftNote
      );
      const res = await sendEmail(
        env,
        {
          from: fromAddress(env),
          to: row.recipientEmail,
          reply_to: CANONICAL_ORDERS_EMAIL,
          ...body
        },
        giftCardDeliveryIdempotencyKey(row)
      );
      deliveryOk = Boolean(res && res.ok);
      if (!deliveryOk) errorDetail = `Resend HTTP ${res ? res.status : "unknown"}`;
    } catch (err) {
      errorDetail = (err && err.message) || "send threw";
    }

    if (deliveryOk) {
      try {
        await markGiftCardDeliverySent(env.STATE_DB, row.sessionId, row.unitKey, now, claim.leaseAt);
        await fulfillDigitalOrderIfAllGiftCardsSent(env.STATE_DB, row.sessionId, now);
      } catch (err) {
        console.error(
          `gift-card-deliveries: failed to mark ${row.sessionId}/${row.unitKey} sent:`,
          err && err.message
        );
      }
      sent += 1;
    } else {
      let attempt = { attempts: row.attempts + 1, failed: false };
      try {
        attempt = await recordGiftCardDeliveryAttemptFailure(
          env.STATE_DB,
          row.sessionId,
          row.unitKey,
          now,
          MAX_DELIVERY_ATTEMPTS,
          claim.leaseAt
        );
      } catch (err) {
        console.error(
          `gift-card-deliveries: failed to record attempt failure for ${row.sessionId}/${row.unitKey}:`,
          err && err.message
        );
      }
      if (attempt.failed) {
        failed += 1;
        alertOwner(env, ctx, {
          key: `gift-card-delivery-failed:${row.sessionId}:${row.unitKey}`,
          subject: "Scheduled gift card delivery failed after repeated attempts",
          now,
          details: {
            "checkout session": row.sessionId,
            unit: row.unitKey,
            amount: `$${(row.amountCents / 100).toFixed(2)}`,
            "scheduled date": row.deliverOn || "scheduled",
            attempts: String(attempt.attempts),
            error: errorDetail || "Resend refused delivery",
            "what to do":
              "Check Resend logs and resend the gift card manually or via the buyer's order page."
          }
        });
      } else {
        retried += 1;
      }
    }
  }

  return { processed: due.length, sent, failed, retried };
}

/**
 * `POST /api/orders/gift-card-resend` -- authenticated buyer self-serve resend
 * (for sent/failed gift cards) or early "Send now" (for scheduled gift cards).
 *
 * Uses `runOrderSelfService` for the shared auth, rate-limiting, schema, and
 * order ownership verification lifecycle.
 */
export async function handleGiftCardResend(request, env, origin, ctx) {
  return runOrderSelfService(request, env, origin, ctx, {
    unavailableMessage: "Gift card resend is temporarily unavailable.",
    rateLimitPrefix: "gift-card-resend",
    ipRateLimit: GIFT_CARD_RESEND_IP_RATE_LIMIT,
    ipRateLimitMessage: "Too many resend requests. Please wait a few minutes and try again.",
    emailRateLimit: GIFT_CARD_RESEND_EMAIL_RATE_LIMIT,
    emailRateLimitMessage:
      "You've reached the hourly gift card resend limit. Please try again later.",
    badSessionMessage: BAD_SESSION_MESSAGE,
    logPrefix: "gift-card-resend",
    requireInboxAuth: true,
    parsePayload: async (req) => {
      const fields = await readJson(req);
      return { fields };
    },
    validateFields: (fields) => {
      const sessionId = cleanText(fields.session_id || fields.sessionId, 255);
      const unitKey = cleanText(fields.unit_key || fields.unitKey, 64);
      const confirmEarlySend =
        fields.confirm_early_send === true || fields.confirmEarlySend === true;
      if (!sessionId || !/^(cs|pi)_[A-Za-z0-9_]+$/.test(sessionId)) {
        throw new ClientError("A valid order reference is required.", 400);
      }
      if (!unitKey || !/^\d+-\d+$/.test(unitKey)) {
        throw new ClientError("A valid gift card unit identifier is required.", 400);
      }
      return { sessionId, unitKey, confirmEarlySend, actionType: "gift_card_resend" };
    },
    findOrder: (db, sessionId, emailHash) => findOrderForEmailHash(db, sessionId, emailHash),
    prepareRecord: async (db, { order, validated }) => {
      if (!env.STRIPE_WEBHOOK_SECRET || !env.RESEND_API_KEY) {
        return {
          conflict: {
            status: 503,
            body: { error: "Gift card delivery is temporarily unavailable." }
          }
        };
      }
      const [delivery, pendingCancel] = await Promise.all([
        findGiftCardDelivery(db, validated.sessionId, validated.unitKey, order.emailHash),
        hasPendingCancelRequest(db, validated.sessionId)
      ]);
      if (!delivery) {
        return {
          conflict: {
            status: 404,
            body: { error: "That gift card could not be found on this order." }
          }
        };
      }
      const eligibilityContext = {
        orderStatus: order.status,
        hasPendingCancel: pendingCancel
      };
      const eligibility = evaluateGiftCardDeliveryEligibility(delivery, eligibilityContext);
      const serializedDelivery = serializeGiftCardDelivery(delivery, eligibilityContext);

      if (!eligibility.canAct) {
        if (eligibility.blockedReason === "resend_limit_reached") {
          return {
            conflict: {
              status: 429,
              body: {
                error: `This gift card has reached the maximum of ${MAX_GIFT_CARD_RESENDS} resends. Please contact us if you still need help.`,
                code: "resend_limit_reached",
                delivery: serializedDelivery
              }
            }
          };
        }
        if (eligibility.blockedReason === "cancelled") {
          return {
            conflict: {
              status: 409,
              body: {
                error: "This gift card delivery has been cancelled.",
                code: "cancelled",
                delivery: serializedDelivery
              }
            }
          };
        }
        return {
          conflict: {
            status: 409,
            body: {
              error:
                "Gift cards on a refunded, disputed, or cancelling order cannot be sent or resent.",
              code: eligibility.blockedReason,
              delivery: serializedDelivery
            }
          }
        };
      }
      if (eligibility.requiresConfirmation && !validated.confirmEarlySend) {
        return {
          conflict: {
            status: 400,
            body: {
              error: "Please confirm that you want to send this scheduled gift card early.",
              code: "confirm_early_send_required",
              delivery: serializedDelivery
            }
          }
        };
      }
      const now = Date.now();
      if (delivery.status === "sent") {
        if (
          delivery.lastResentAt &&
          now - delivery.lastResentAt < GIFT_CARD_RESEND_COOLDOWN_MS
        ) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((GIFT_CARD_RESEND_COOLDOWN_MS - (now - delivery.lastResentAt)) / 1000)
          );
          return {
            conflict: {
              status: 429,
              body: {
                error: "Please wait a few minutes before resending this gift card again.",
                code: "resend_cooldown",
                retryAfterSeconds,
                delivery: serializedDelivery
              }
            }
          };
        }
      }
      return { delivery, eligibilityContext };
    },
    execute: async ({ env: execEnv, origin: execOrigin, site, validated, prepared, now }) => {
      const { delivery, eligibilityContext } = prepared;
      const isEarlyOrRetrySend = delivery.status === "scheduled" || delivery.status === "failed";
      let sendLeaseAt = null;
      if (isEarlyOrRetrySend) {
        const claim = await claimGiftCardDeliveryForSend(
          execEnv.STATE_DB,
          validated.sessionId,
          validated.unitKey,
          now,
          { expectedUpdatedAt: delivery.updatedAt }
        );
        if (!claim.claimed) {
          const current = await getSerializedGiftCardDelivery(
            execEnv.STATE_DB,
            validated.sessionId,
            validated.unitKey,
            eligibilityContext
          );
          return json(
            {
              error: "This gift card is already being delivered or was just updated.",
              code: "status_changed",
              delivery: current
            },
            409,
            execOrigin,
            execEnv
          );
        }
        sendLeaseAt = claim.leaseAt;
      }

      const automations =
        (site && site.automations && typeof site.automations === "object" && site.automations) ||
        {};
      const shopGiftNote = automations.giftCardRecipientNote || "";

      const code = await deriveGiftCardCode(
        validated.sessionId,
        validated.unitKey,
        execEnv.STRIPE_WEBHOOK_SECRET
      );
      const body = recipientEmailBody(
        code,
        delivery.amountCents,
        delivery.senderName,
        delivery.personalMessage,
        shopGiftNote
      );

      const idempotencyKey = isEarlyOrRetrySend
        ? giftCardDeliveryIdempotencyKey(delivery)
        : `gift-resend-${validated.sessionId}-${validated.unitKey}-${delivery.resendCount + 1}`;

      let sendRes;
      try {
        sendRes = await sendEmail(
          execEnv,
          {
            from: fromAddress(execEnv),
            to: delivery.recipientEmail,
            reply_to: CANONICAL_ORDERS_EMAIL,
            ...body
          },
          idempotencyKey
        );
      } catch (err) {
        if (sendLeaseAt) {
          await releaseGiftCardDeliveryLease(
            execEnv.STATE_DB,
            validated.sessionId,
            validated.unitKey,
            sendLeaseAt
          ).catch(() => {});
        }
        console.error("gift-card-resend: send threw:", err && err.message);
        return json(
          { error: "We couldn't send the gift card right now. Please try again in a moment." },
          502,
          execOrigin,
          execEnv
        );
      }
      if (!sendRes || !sendRes.ok) {
        if (sendLeaseAt) {
          await releaseGiftCardDeliveryLease(
            execEnv.STATE_DB,
            validated.sessionId,
            validated.unitKey,
            sendLeaseAt
          ).catch(() => {});
        }
        console.error(
          `gift-card-resend: Resend refused (${sendRes ? sendRes.status : "unknown"}) for ${validated.sessionId}/${validated.unitKey}`
        );
        return json(
          { error: "We couldn't send the gift card right now. Please try again in a moment." },
          502,
          execOrigin,
          execEnv
        );
      }

      let updated;
      if (isEarlyOrRetrySend) {
        await markGiftCardDeliverySent(
          execEnv.STATE_DB,
          validated.sessionId,
          validated.unitKey,
          now,
          sendLeaseAt
        );
        await fulfillDigitalOrderIfAllGiftCardsSent(execEnv.STATE_DB, validated.sessionId, now);
        updated = await getSerializedGiftCardDelivery(
          execEnv.STATE_DB,
          validated.sessionId,
          validated.unitKey,
          eligibilityContext
        );
      } else {
        updated = await recordGiftCardResend(
          execEnv.STATE_DB,
          validated.sessionId,
          validated.unitKey,
          now,
          eligibilityContext,
          {
            expectedCount: Number(delivery.resendCount) || 0,
            cooldownCutoff: now - GIFT_CARD_RESEND_COOLDOWN_MS
          }
        );
        if (!updated) {
          return json(
            {
              error: "Please wait a few minutes before resending this gift card again.",
              reason: "resend_cooldown"
            },
            429,
            execOrigin,
            execEnv
          );
        }
      }

      return json(
        {
          ok: true,
          action: isEarlyOrRetrySend ? "sent_now" : "resent",
          delivery: updated
        },
        200,
        execOrigin,
        execEnv
      );
    }
  });
}

function validateUpdatedRecipientEmail(raw) {
  if (typeof raw !== "string") {
    throw new ClientError("Please enter a valid email address for your gift card recipient.", 400);
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_RECIPIENT_EMAIL_LEN ||
    stripControlChars(trimmed) !== trimmed ||
    /\s/.test(trimmed) ||
    !RECIPIENT_EMAIL_RE.test(trimmed)
  ) {
    throw new ClientError("Please enter a valid email address for your gift card recipient.", 400);
  }
  return trimmed;
}

function validateUpdatedPersonalMessage(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new ClientError("Personal message must be text.", 400);
  }
  const clean = stripControlChars(raw.replace(/\r\n?/g, "\n")).trim();
  if (clean.length > MAX_PERSONAL_MESSAGE_LEN) {
    throw new ClientError(
      `Personal message must be ${MAX_PERSONAL_MESSAGE_LEN} characters or fewer.`,
      400
    );
  }
  return clean;
}

/**
 * `POST /api/orders/gift-card-update` -- authenticated buyer self-serve editor
 * for `scheduled` or `failed` gift cards (recipient email, delivery date, and
 * personal message). Never returns plaintext gift card codes.
 */
export async function handleGiftCardUpdate(request, env, origin, ctx) {
  return runOrderSelfService(request, env, origin, ctx, {
    unavailableMessage: "Gift card editing is temporarily unavailable.",
    rateLimitPrefix: "gift-card-update",
    ipRateLimit: GIFT_CARD_UPDATE_IP_RATE_LIMIT,
    ipRateLimitMessage: "Too many edit requests. Please wait a few minutes and try again.",
    emailRateLimit: GIFT_CARD_UPDATE_EMAIL_RATE_LIMIT,
    emailRateLimitMessage: "You've reached the hourly gift card edit limit. Please try again later.",
    badSessionMessage: BAD_SESSION_MESSAGE,
    logPrefix: "gift-card-update",
    requireInboxAuth: true,
    parsePayload: async (req) => {
      const fields = await readJson(req);
      return { fields };
    },
    validateFields: (fields) => {
      const sessionId = cleanText(fields.session_id || fields.sessionId, 255);
      const unitKey = cleanText(fields.unit_key || fields.unitKey, 64);
      if (!sessionId || !/^(cs|pi)_[A-Za-z0-9_]+$/.test(sessionId)) {
        throw new ClientError("A valid order reference is required.", 400);
      }
      if (!unitKey || !/^\d+-\d+$/.test(unitKey)) {
        throw new ClientError("A valid gift card unit identifier is required.", 400);
      }

      const rawRecipient =
        fields.recipient_email !== undefined ? fields.recipient_email : fields.recipientEmail;
      const recipientEmail = validateUpdatedRecipientEmail(rawRecipient);

      const hasDeliverOn = fields.deliver_on !== undefined || fields.deliverOn !== undefined;
      const rawDeliverOn = fields.deliver_on !== undefined ? fields.deliver_on : fields.deliverOn;
      let deliverOnProvided = false;
      let deliverOn = null;
      let deliverAtMs = null;
      if (hasDeliverOn) {
        deliverOnProvided = true;
        if (rawDeliverOn !== null && rawDeliverOn !== undefined && typeof rawDeliverOn !== "string") {
          throw new ClientError("Please enter a valid send date (YYYY-MM-DD).", 400);
        }
        const trimmedDate =
          rawDeliverOn === null || rawDeliverOn === undefined ? "" : rawDeliverOn.trim();
        if (trimmedDate) {
          const dateCheck = validateGiftCardDeliverOn(trimmedDate);
          if (!dateCheck || !dateCheck.valid) {
            throw new ClientError(
              (dateCheck && dateCheck.error) || "Please enter a valid send date (YYYY-MM-DD).",
              400
            );
          }
          deliverOn = dateCheck.deliverOn;
          deliverAtMs = dateCheck.deliverAtMs;
        }
      }

      const hasPersonalMessage =
        fields.personal_message !== undefined || fields.personalMessage !== undefined;
      const rawMessage =
        fields.personal_message !== undefined ? fields.personal_message : fields.personalMessage;
      const personalMessage = hasPersonalMessage ? validateUpdatedPersonalMessage(rawMessage) : null;

      return {
        sessionId,
        unitKey,
        recipientEmail,
        deliverOnProvided,
        deliverOn,
        deliverAtMs,
        hasPersonalMessage,
        personalMessage,
        actionType: "gift_card_update"
      };
    },
    findOrder: (db, sessionId, emailHash) => findOrderForEmailHash(db, sessionId, emailHash),
    prepareRecord: async (db, { order, validated }) => {
      const [delivery, pendingCancel] = await Promise.all([
        findGiftCardDelivery(db, validated.sessionId, validated.unitKey, order.emailHash),
        hasPendingCancelRequest(db, validated.sessionId)
      ]);
      if (!delivery) {
        return {
          conflict: {
            status: 404,
            body: { error: "That gift card could not be found on this order." }
          }
        };
      }
      const eligibilityContext = {
        orderStatus: order.status,
        hasPendingCancel: pendingCancel
      };
      const editEligibility = evaluateGiftCardEditEligibility(delivery, eligibilityContext);
      const serializedDelivery = serializeGiftCardDelivery(delivery, eligibilityContext);

      if (!editEligibility.canEdit) {
        let errorMessage = "This gift card can no longer be edited.";
        if (editEligibility.blockedReason === "already_sent") {
          errorMessage = "This gift card has already been sent and can no longer be edited.";
        } else if (editEligibility.blockedReason === "cancelled") {
          errorMessage = "This gift card delivery has been cancelled and cannot be edited.";
        } else if (
          editEligibility.blockedReason === "order_refunded" ||
          editEligibility.blockedReason === "order_disputed" ||
          editEligibility.blockedReason === "pending_cancel"
        ) {
          errorMessage =
            "Gift cards on a refunded, disputed, or cancelling order cannot be edited.";
        }
        return {
          conflict: {
            status: 409,
            body: {
              error: errorMessage,
              code: editEligibility.blockedReason,
              delivery: serializedDelivery
            }
          }
        };
      }
      const suppressed = await suppressionReason(db, validated.recipientEmail);
      if (suppressed === "bounce" || suppressed === "invalid") {
        throw new ClientError(
          "Emails to that recipient address have previously bounced. Please double-check the address or enter a different one.",
          400
        );
      }
      return { delivery, eligibilityContext };
    },
    execute: async ({ env: execEnv, origin: execOrigin, order, validated, prepared, now }) => {
      const { delivery, eligibilityContext } = prepared;
      let nextDeliverOn;
      let nextDeliverAt;
      if (validated.deliverOnProvided) {
        nextDeliverOn = validated.deliverOn;
        nextDeliverAt = validated.deliverAtMs != null ? validated.deliverAtMs : now;
      } else if (delivery.status === "failed") {
        nextDeliverOn = null;
        nextDeliverAt = now;
      } else {
        nextDeliverOn = delivery.deliverOn;
        nextDeliverAt = delivery.deliverAt || now;
      }

      const nextPersonalMessage = validated.hasPersonalMessage
        ? validated.personalMessage
        : delivery.personalMessage || "";

      const updated = await updateGiftCardDelivery(
        execEnv.STATE_DB,
        validated.sessionId,
        validated.unitKey,
        order.emailHash,
        {
          recipientEmail: validated.recipientEmail,
          personalMessage: nextPersonalMessage,
          deliverOn: nextDeliverOn,
          deliverAt: nextDeliverAt
        },
        now,
        eligibilityContext,
        { expectedUpdatedAt: delivery.updatedAt }
      );

      if (!updated) {
        const [freshOrder, freshPendingCancel] = await Promise.all([
          findOrderForEmailHash(execEnv.STATE_DB, validated.sessionId, order.emailHash),
          hasPendingCancelRequest(execEnv.STATE_DB, validated.sessionId)
        ]);
        const freshContext = {
          orderStatus: (freshOrder && freshOrder.status) || order.status,
          hasPendingCancel: freshPendingCancel
        };
        const current = await getSerializedGiftCardDelivery(
          execEnv.STATE_DB,
          validated.sessionId,
          validated.unitKey,
          freshContext
        );
        return json(
          {
            error: "This gift card could not be updated because its delivery status changed.",
            code: "status_changed",
            delivery: current
          },
          409,
          execOrigin,
          execEnv
        );
      }

      // Keep GiftCardLedger DO's recipient_email synchronized so future balance
      // updates or refunds never email the live bearer code to the old address.
      if (execEnv.GIFT_CARD_LEDGER && execEnv.STRIPE_WEBHOOK_SECRET) {
        try {
          const code = await deriveGiftCardCode(
            validated.sessionId,
            validated.unitKey,
            execEnv.STRIPE_WEBHOOK_SECRET
          );
          await giftCardLedger(execEnv, code).updateRecipientEmail({
            recipientEmail: validated.recipientEmail
          });
        } catch (err) {
          if (!err || err.code !== "not_issued") {
            console.error(
              `gift-card-update: ledger recipient sync failed for ${validated.sessionId}/${validated.unitKey}:`,
              err && err.message
            );
          }
        }
      }

      return json(
        {
          ok: true,
          delivery: updated
        },
        200,
        execOrigin,
        execEnv
      );
    }
  });
}

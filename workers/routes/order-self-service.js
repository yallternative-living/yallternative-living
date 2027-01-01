/**
 * @fileoverview Shared authenticated request lifecycle for order self-service
 * endpoints (`POST /api/orders/change-request` and `POST /api/orders/claims`).
 *
 * Both routes enforce the exact same security, persistence, suppression, and
 * notification sequence:
 *   1. Verify `env.STATE_DB` and `retentionConfig(env).signingSecret` (503).
 *   2. Check `loadSiteSettings(env, ctx).enableOrderHistory !== false` (404).
 *   3. Enforce per-IP rate limit (429).
 *   4. Parse request payload via route-specific parser (JSON or multipart).
 *   5. Extract strict Bearer or body token, verify `ORDER_CLAIM_TOKEN_PURPOSE`,
 *      and unseal `emailHash` (403).
 *   6. Enforce per-`emailHash` rate limit (429).
 *   7. Validate route fields, `ensureSchema`, look up order for `emailHash`
 *      (403), run eligibility / active-record checks (409), and write D1 first
 *      (503 on failure).
 *   8. Conditionally suppress pending post-purchase retention emails via
 *      `cancelPendingOrderEmails` inside a try-catch block.
 *   9. Resolve `buyerEmail`, deliver owner and buyer Resend notifications with
 *      route-specific idempotency keys and optional attachments, log null-safe
 *      refusal statuses without PII, and return the route's HTTP status/shape.
 */

import { bearerToken, clientIp, json } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { openSubject, verifyToken } from "../state/magic-link.js";
import {
  cancelPendingOrderEmails,
  emailForHash,
  findOrderBySessionId,
  shortOrderRef
} from "../state/orders.js";
import { loadSiteSettings } from "../state/site-data.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import { CANONICAL_ORDERS_EMAIL } from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";
import { verifyGiftReceiptToken } from "./gift-receipt.js";

export const ORDER_CLAIM_TOKEN_PURPOSE = "order_claim";

function isUniqueConstraintError(err) {
  const msg = String((err && err.message) || err || "");
  return /UNIQUE constraint|SQLITE_CONSTRAINT.*UNIQUE/i.test(msg);
}

/**
 * Executes the shared order self-service lifecycle for a route specification.
 *
 * @param {Request} request
 * @param {object} env
 * @param {string} origin
 * @param {object} ctx
 * @param {object} spec Route-specific hooks, messages, and limits.
 * @returns {Promise<Response>}
 */
export async function runOrderSelfService(request, env, origin, ctx, spec) {
  // 1. Verify required bindings and signing secret.
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return json({ error: spec.unavailableMessage }, 503, origin, env);
  }

  // 2. Check feature gate.
  const site = await loadSiteSettings(env, ctx);
  if (site.enableOrderHistory === false) {
    return json({ error: "Order history is switched off." }, 404, origin, env);
  }

  // 3. Per-IP rate limit.
  const ipLimit = await checkRateLimit(env, `${spec.rateLimitPrefix}:${clientIp(request)}`, {
    ...spec.ipRateLimit,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: spec.ipRateLimitMessage }, 429, origin, env);
  }

  // 4. Parse request payload.
  const parsed = await spec.parsePayload(request);
  const fields = parsed && parsed.fields && typeof parsed.fields === "object" ? parsed.fields : {};

  // 5. Authenticate sealed order-claim session token (or scoped gift_receipt token when opted in).
  const token =
    bearerToken(request) ||
    (spec.allowGiftReceiptToken === true && typeof fields.gift_receipt_token === "string"
      ? fields.gift_receipt_token.trim()
      : "") ||
    (typeof fields.claim_token === "string" ? fields.claim_token.trim() : "") ||
    (typeof fields.token === "string" ? fields.token.trim() : "");

  let isGiftRecipient = false;
  let emailHash = "";
  let tokenScope;

  const check = await verifyToken(config.signingSecret, token, {
    purpose: ORDER_CLAIM_TOKEN_PURPOSE
  });
  if (check.valid && check.subject) {
    emailHash = (await openSubject(config.signingSecret, check.subject)) || "";
    if (!emailHash) {
      return json({ error: spec.badSessionMessage }, 403, origin, env);
    }
    tokenScope = typeof check.scope === "string" && check.scope ? check.scope : null;
    if (spec.requireInboxAuth && tokenScope) {
      return json(
        {
          error:
            "Please request a fresh sign-in link on Your Orders to verify your email before completing this action."
        },
        403,
        origin,
        env
      );
    }
  } else if (spec.allowGiftReceiptToken === true) {
    const giftCheck = await verifyGiftReceiptToken(config.signingSecret, token);
    if (!giftCheck.valid || !giftCheck.sessionId) {
      return json({ error: spec.badSessionMessage }, 403, origin, env);
    }
    isGiftRecipient = true;
    tokenScope = giftCheck.sessionId;
  } else {
    return json({ error: spec.badSessionMessage }, 403, origin, env);
  }

  // 6. Per-emailHash (buyer) or per-order (gift recipient) rate limit.
  const targetRateKey = isGiftRecipient
    ? `${spec.rateLimitPrefix}:o:${tokenScope.toLowerCase()}`
    : `${spec.rateLimitPrefix}:h:${emailHash}`;
  const targetLimit = await checkRateLimit(env, targetRateKey, {
    ...spec.emailRateLimit,
    failOpen: true
  });
  if (!targetLimit.success) {
    return json({ error: spec.emailRateLimitMessage }, 429, origin, env);
  }

  // 7. Route validation, schema migration, order verification, eligibility/conflict, D1-first write.
  const validated = spec.validateFields(fields, parsed, { isGiftRecipient, scope: tokenScope });
  const { sessionId, actionType } = validated;
  if (tokenScope && tokenScope !== sessionId) {
    return json(
      { error: "That session is only valid for the order you looked up." },
      403,
      origin,
      env
    );
  }

  await ensureSchema(env.STATE_DB);

  const order = isGiftRecipient
    ? await findOrderBySessionId(env.STATE_DB, sessionId)
    : await spec.findOrder(env.STATE_DB, sessionId, emailHash);
  if (!order || (isGiftRecipient && !order.isGiftOrder && !order.hidePrices)) {
    return json(
      { error: "That order could not be verified for your current session." },
      403,
      origin,
      env
    );
  }
  if (isGiftRecipient) {
    emailHash = order.emailHash || "";
  }

  const prepared = await spec.prepareRecord(env.STATE_DB, {
    order,
    validated,
    parsed,
    scope: tokenScope
  });
  if (prepared && prepared.conflict) {
    return json(prepared.conflict.body, prepared.conflict.status || 409, origin, env);
  }

  if (typeof spec.execute === "function") {
    return spec.execute({
      env,
      origin,
      ctx,
      site,
      order,
      emailHash,
      validated,
      prepared,
      now: Date.now()
    });
  }

  const reference = spec.generateReference();
  const now = Date.now();

  let record;
  try {
    record = await spec.writeRecord(env.STATE_DB, {
      reference,
      sessionId,
      emailHash,
      validated,
      prepared,
      isGiftRecipient,
      now
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return json(
        {
          error:
            spec.duplicateConflictMessage || "An active request is already on file for this order."
        },
        409,
        origin,
        env
      );
    }
    console.error(`${spec.logPrefix}: D1 write failed:`, err && err.message);
    return json({ error: spec.writeFailureMessage }, 503, origin, env);
  }

  // 8. Conditional post-purchase retention email suppression.
  if (spec.shouldSuppressEmails && spec.shouldSuppressEmails(validated)) {
    try {
      await cancelPendingOrderEmails(env.STATE_DB, sessionId, now);
    } catch {
      console.error(
        `${spec.logPrefix}: ${reference} (${actionType}) failed to cancel pending emails`
      );
    }
  }

  // 9. Resolve notification contact (recipient for gift claims, buyer otherwise) and deliver via Resend.
  const buyerEmail = isGiftRecipient ? null : await emailForHash(env.STATE_DB, emailHash);
  const recipientEmail = isGiftRecipient ? validated.recipientEmail || null : null;
  const confirmTo = isGiftRecipient ? recipientEmail : buyerEmail;
  const ownerReplyTo = isGiftRecipient ? recipientEmail : buyerEmail;
  const ownerTo = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || CANONICAL_ORDERS_EMAIL;
  const from = fromAddress(env);
  const orderRef = shortOrderRef(sessionId);

  let ownerDelivered = false;
  let confirmDelivered = false;

  if (!env.RESEND_API_KEY) {
    console.error(`${spec.logPrefix}: ${reference} (${actionType}) stored; resend=unconfigured`);
  } else {
    const ownerMail = spec.buildOwnerEmail({
      reference,
      order,
      validated,
      prepared,
      buyerEmail,
      recipientEmail,
      isGiftRecipient,
      createdAt: now
    });
    const attachments = Array.isArray(prepared && prepared.attachments) ? prepared.attachments : [];
    try {
      const ownerPayload = {
        from,
        to: ownerTo,
        ...(ownerReplyTo ? { reply_to: ownerReplyTo } : {}),
        subject: ownerMail.subject,
        html: ownerMail.html,
        text: ownerMail.text,
        ...(attachments.length > 0 ? { attachments } : {})
      };
      const ownerRes = await sendEmail(
        env,
        ownerPayload,
        `${spec.emailIdempotencyPrefix}-owner-${reference}`
      );
      ownerDelivered = Boolean(ownerRes && ownerRes.ok);
      if (!ownerDelivered) {
        console.error(
          `${spec.logPrefix}: ${reference} (${actionType}) owner_email=refused_${ownerRes && ownerRes.status}`
        );
      }
    } catch {
      console.error(`${spec.logPrefix}: ${reference} (${actionType}) owner_email=error`);
    }

    if (confirmTo) {
      const confirmMail = spec.buildBuyerEmail({
        reference,
        orderRef,
        validated,
        prepared,
        isGiftRecipient
      });
      try {
        const confirmRes = await sendEmail(
          env,
          {
            from,
            to: confirmTo,
            reply_to: CANONICAL_ORDERS_EMAIL,
            subject: confirmMail.subject,
            html: confirmMail.html,
            text: confirmMail.text
          },
          `${spec.emailIdempotencyPrefix}-${isGiftRecipient ? "recipient" : "buyer"}-${reference}`
        );
        confirmDelivered = Boolean(confirmRes && confirmRes.ok);
        if (!confirmDelivered) {
          console.error(
            `${spec.logPrefix}: ${reference} (${actionType}) ${isGiftRecipient ? "recipient" : "buyer"}_email=refused_${confirmRes && confirmRes.status}`
          );
        }
      } catch {
        console.error(
          `${spec.logPrefix}: ${reference} (${actionType}) ${isGiftRecipient ? "recipient" : "buyer"}_email=error`
        );
      }
    }

    console.log(
      `${spec.logPrefix}: ${reference} (${actionType}) stored; owner=${ownerDelivered ? "sent" : "failed"} ${isGiftRecipient ? "recipient" : "buyer"}=${confirmDelivered ? "sent" : "skipped_or_failed"}`
    );
  }

  const responseRecord =
    typeof spec.sanitizeResponseRecord === "function"
      ? spec.sanitizeResponseRecord(record, { isGiftRecipient })
      : record;

  return json(
    {
      ok: true,
      reference,
      [spec.responseKey]: responseRecord,
      emailed: confirmDelivered
    },
    spec.successStatus,
    origin,
    env
  );
}

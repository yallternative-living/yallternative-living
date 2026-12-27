/**
 * @fileoverview GET /api/gift-receipt -- price-free gift receipt lookup for
 * gift recipients holding a signed `gift_receipt` HMAC token.
 *
 * AUTHORISATION & PRIVACY
 *   - Tokens carry an AES-256-GCM sealed `session_id` (random IV per token,
 *     key derived from `MAGIC_LINK_SECRET`) bound by a domain-separated
 *     HMAC-SHA256 (`gift_receipt|<sealed>|<exp>`). Plaintext Stripe session or
 *     PaymentIntent IDs NEVER appear in the URL, token, or JSON response, so a
 *     recipient cannot pivot to `/api/order-summary` or `/api/referral`.
 *   - Multi-use until expiry (default 180 days) so a recipient can revisit the
 *     link or submit an exchange/damage claim without asking the buyer for
 *     their email address.
 *   - NEVER exposes Stripe session/intent IDs, unit prices, order totals,
 *     buyer email, buyer email_hash, payment details, or street addresses.
 */

import { bearerToken, clientIp, json } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import {
  MIN_SECRET_LENGTH,
  bytesToBase64Url,
  hmacSha256,
  isUsableSecret,
  timingSafeEqualStrings
} from "../state/crypto.js";
import { openText, sealText } from "../state/magic-link.js";
import { findOrderBySessionId, shortOrderRef } from "../state/orders.js";
import { listClaimsForSession } from "../state/claims.js";
import { safeUrl } from "../state/stripe-orders.js";
import { loadSiteSettings } from "../state/site-data.js";
import { retentionConfig } from "./retention-emails.js";
import { ORDER_STATUS_RATE_LIMIT, ORDER_STATUS_TARGET_RATE_LIMIT } from "./order-status.js";

const SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9_]{8,255}$/;
const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;
const TOKEN_RE = /^([A-Za-z0-9_-]{32,512})\.(\d{1,12})\.([A-Za-z0-9_-]{20,128})$/;

export const GIFT_RECEIPT_TOKEN_PURPOSE = "gift_receipt";
const GIFT_RECEIPT_SEAL_DOMAIN = "gift-receipt-seal";
export const GIFT_RECEIPT_TTL_SECONDS = 180 * 24 * 60 * 60;
const GIFT_RECEIPT_SECRET_ERROR = `gift-receipt: MAGIC_LINK_SECRET must be a string of at least ${MIN_SECRET_LENGTH} characters.`;
const INVALID_TOKEN_MESSAGE =
  "This gift receipt link is invalid or has expired. Ask the gift giver for a fresh link or email orders@yallternativeliving.com.";

function isOrderId(value) {
  const id = String(value || "");
  return SESSION_ID_RE.test(id) || PAYMENT_INTENT_ID_RE.test(id);
}

/**
 * Mints a scoped, sealed `gift_receipt` token bound to `sessionId`.
 * The Stripe order id is encrypted with AES-256-GCM before signing so it
 * never appears in plaintext in URLs, logs, or recipient browsers.
 *
 * @param {string} secret MAGIC_LINK_SECRET
 * @param {string} sessionId Stripe Checkout Session or PaymentIntent id
 * @param {{now?: number, ttlSeconds?: number}} [opts]
 * @returns {Promise<{token: string, expiresAt: number}>}
 */
export async function signGiftReceiptToken(secret, sessionId, opts = {}) {
  if (!isUsableSecret(secret)) {
    throw new Error(GIFT_RECEIPT_SECRET_ERROR);
  }
  if (!isOrderId(sessionId)) {
    throw new TypeError("gift-receipt: not a Checkout Session or PaymentIntent id.");
  }
  const nowSec = Math.floor((opts.now || Date.now()) / 1000);
  const exp = nowSec + Math.max(60, Number(opts.ttlSeconds) || GIFT_RECEIPT_TTL_SECONDS);
  const sealed = await sealText(
    secret,
    sessionId,
    GIFT_RECEIPT_SEAL_DOMAIN,
    `${GIFT_RECEIPT_TOKEN_PURPOSE}|${exp}`
  );
  const sig = bytesToBase64Url(
    await hmacSha256(
      secret,
      `${GIFT_RECEIPT_TOKEN_PURPOSE}|${sealed}|${exp}`,
      GIFT_RECEIPT_SECRET_ERROR
    )
  );
  return {
    token: `${sealed}.${exp}.${sig}`,
    expiresAt: exp * 1000
  };
}

/**
 * Verifies a sealed `gift_receipt` token and recovers its bound `sessionId`.
 *
 * @param {string} secret MAGIC_LINK_SECRET
 * @param {string} token
 * @param {number} [now]
 * @returns {Promise<{valid: boolean, sessionId?: string, expiresAt?: number}>}
 */
export async function verifyGiftReceiptToken(secret, token, now = Date.now()) {
  if (!isUsableSecret(secret)) return { valid: false };
  const match = TOKEN_RE.exec(String(token || "").trim());
  if (!match) return { valid: false };
  const sealed = match[1];
  const exp = Number(match[2]);
  const providedSig = match[3];
  if (!Number.isFinite(exp) || exp * 1000 < now) {
    return { valid: false };
  }
  const expected = bytesToBase64Url(
    await hmacSha256(
      secret,
      `${GIFT_RECEIPT_TOKEN_PURPOSE}|${sealed}|${exp}`,
      GIFT_RECEIPT_SECRET_ERROR
    )
  );
  if (!timingSafeEqualStrings(expected, providedSig)) {
    return { valid: false };
  }
  const sessionId = await openText(
    secret,
    sealed,
    GIFT_RECEIPT_SEAL_DOMAIN,
    `${GIFT_RECEIPT_TOKEN_PURPOSE}|${exp}`
  );
  if (!isOrderId(sessionId)) {
    return { valid: false };
  }
  return {
    valid: true,
    sessionId,
    expiresAt: exp * 1000
  };
}

/**
 * Builds the shareable `/orders.html?gift_receipt=<token>` URL for a gift order.
 *
 * @param {string} secret MAGIC_LINK_SECRET
 * @param {string} sessionId
 * @param {string} siteOrigin
 * @param {{now?: number, ttlSeconds?: number}} [opts]
 * @returns {Promise<{url: string, token: string, expiresAt: number}>}
 */
export async function giftReceiptLink(secret, sessionId, siteOrigin, opts = {}) {
  const signed = await signGiftReceiptToken(secret, sessionId, opts);
  const base = String(siteOrigin || "https://yallternativeliving.com").replace(/\/+$/, "");
  return {
    url: `${base}/orders.html?gift_receipt=${encodeURIComponent(signed.token)}`,
    token: signed.token,
    expiresAt: signed.expiresAt
  };
}

/**
 * Sanitizes an order record into a strictly price-free, PII-free payload for
 * gift recipients.
 */
function sanitizeGiftOrder(order, claims) {
  const items = (Array.isArray(order.items) ? order.items : []).map((line) => ({
    name: String((line && line.name) || "Item"),
    variant: String((line && line.variant) || ""),
    quantity: Number(line && line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1,
    productId: String((line && line.productId) || ""),
    kind: String((line && line.kind) || "product")
  }));

  return {
    orderNumber: shortOrderRef(order.sessionId),
    placedAt: order.placedAt,
    status: order.status || "processing",
    delivery: order.delivery || null,
    trackingUrl: safeUrl(order.trackingUrl),
    shippedAt: order.shippedAt || null,
    isGiftOrder: true,
    hidePrices: true,
    items,
    claims: Array.isArray(claims) ? claims : []
  };
}

/* ----------------------------------------------------- GET /api/gift-receipt */

export async function handleGiftReceipt(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env || !env.STATE_DB || !isUsableSecret(config.signingSecret)) {
    return json({ error: "Gift receipts are temporarily unavailable." }, 503, origin, env);
  }

  const site = await loadSiteSettings(env, ctx);
  if (site.enableOrderHistory === false) {
    return json({ error: "Order history is switched off." }, 404, origin, env);
  }

  const ipLimit = await checkRateLimit(env, `gift-receipt:${clientIp(request)}`, {
    ...ORDER_STATUS_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json(
      { error: "Too many gift receipt lookups. Please try again in a minute." },
      429,
      origin,
      env
    );
  }

  const queryToken = new URL(request.url).searchParams.get("token") || "";
  const token = queryToken.trim() || bearerToken(request);
  const check = await verifyGiftReceiptToken(config.signingSecret, token);
  if (!check.valid || !check.sessionId) {
    return json({ error: INVALID_TOKEN_MESSAGE }, 403, origin, env);
  }

  const orderLimit = await checkRateLimit(
    env,
    `gift-receipt:o:${check.sessionId.toLowerCase()}`,
    {
      ...ORDER_STATUS_TARGET_RATE_LIMIT,
      failOpen: true
    }
  );
  if (!orderLimit.success) {
    return json(
      { error: "Too many gift receipt lookups. Please try again in a minute." },
      429,
      origin,
      env
    );
  }

  await ensureSchema(env.STATE_DB);

  const order = await findOrderBySessionId(env.STATE_DB, check.sessionId);
  if (!order || (!order.isGiftOrder && !order.hidePrices)) {
    return json({ error: INVALID_TOKEN_MESSAGE }, 404, origin, env);
  }

  const claims = await listClaimsForSession(env.STATE_DB, order.sessionId);
  return json(
    {
      ok: true,
      giftReceipt: true,
      order: sanitizeGiftOrder(order, claims)
    },
    200,
    origin,
    env
  );
}

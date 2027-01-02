/**
 * @fileoverview The passwordless order history behind /orders.html.
 *
 *   POST /api/orders/request-link  { email }   -> a one-time link by email
 *   GET  /api/orders?token=...                 -> the orders behind that link
 *
 * NO ACCOUNTS, NO PASSWORDS. A repeat buyer types the address they ordered
 * with; if the shop has orders for it, a signed link lands in that inbox. The
 * link proves the person can read that mailbox, which is the same proof
 * Stripe's receipt already relies on, and it costs the shop no password
 * database to lose.
 *
 * NEUTRALITY. request-link answers the SAME `200` whatever the address --
 * known, unknown, unsubscribed, or one whose email could not be sent. The
 * send itself runs behind ctx.waitUntil so the response time does not
 * change with the answer either. This endpoint must not become a way to test
 * whether an address has shopped here. The only non-200 answers are a
 * malformed address (400 -- the caller typed it and can see it), a rate
 * limit (429, the same for every address), feature disabled (404), Turnstile
 * failure or unavailability (403/503), and a missing binding (503).
 *
 * RATE LIMITS. 3 requests per 10 minutes per client AND per address hash,
 * plus 10 per day per address, so neither one caller cycling addresses nor
 * many callers hammering one address can spend the Resend budget or flood a
 * mailbox. The list endpoint is limited per client too; a token is
 * single-use so a second call with the same one is refused before the
 * limiter matters.
 *
 * THE TOKEN carries the SHA-256 of the address as its subject, never the
 * address -- and that hash is SEALED (state/magic-link.js sealSubject:
 * AES-GCM under a key derived from the signing secret, a fresh IV per link)
 * because a bare hash is still the address to anyone holding a list of
 * likely addresses. So the URL a mail client logs, a browser keeps in
 * history and a proxy writes down holds nothing that names the customer,
 * and two links for one address never look alike. Purpose `orders` only: a
 * points token or an unsubscribe token cannot be replayed here. 24 hours,
 * then it expires; one use, then it is burned (`burned_tokens`) -- burned
 * LAST, after the list is read, so a D1 hiccup mid-request does not spend
 * the link on an error page.
 *
 * SUPPRESSION. This is a transactional message the person asked for a moment
 * ago, so someone who unsubscribed from marketing still gets it; only an
 * address that BOUNCED is skipped, because nobody is there to read it.
 *
 * WHAT COMES BACK. The orders for that hash and nothing else (state/orders.js
 * -- no address, no name, no street, no gift text), plus the points balance
 * when the loyalty switch in /admin is on. `Cache-Control: no-store`, like
 * every JSON answer on this Worker (routes/http.js).
 *
 * The page itself, its wording and its switch (`site.enableOrderHistory`)
 * are the owner's, in content.json and /admin. Off means both endpoints
 * answer 404 and the page shows the contact hand-off instead of a form.
 */

import { ClientError, bearerToken, clientIp, escapeHtml, json, readJson } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { burnToken, sealSubject, sealText, signToken } from "../state/magic-link.js";
import { bytesToHex, hexToBytes, hmacSha256, timingSafeEqualBytes } from "../state/crypto.js";
import { buildLoyaltySnapshot } from "../state/loyalty.js";
import {
  canonicalEmailForDedupe,
  EMAIL_TOPICS,
  getEmailPreferences,
  hashEmail,
  normalizeEmail,
  setEmailPreferences,
  suppressionReason
} from "../state/retention.js";
import {
  backfillOrderTotals,
  DEFAULT_ORDERS_PAGE_SIZE,
  deriveOrderSubtotalCents,
  emailForHash,
  extractOrderTotals,
  findOrderForEmailHash,
  hasOrders,
  MAX_ORDERS_LISTED,
  ORDER_STATUS_FILTERS,
  queryOrders,
  shortOrderRef
} from "../state/orders.js";
import { fetchStripeOrder, isOrderId } from "./stripe.js";
import { listClaimsForOrders } from "../state/claims.js";
import { getAllowedChangeActions, listChangeRequestsForOrders } from "../state/change-requests.js";
import {
  hasReceivedGiftCards,
  listGiftCardDeliveriesForOrders,
  listReceivedGiftCardsForEmail,
  withGiftCardDeliveryEligibility
} from "../state/gift-card-deliveries.js";
import { giftCardLedger } from "../state/gift-card-ledger.js";
import { ORDER_CLAIM_TOKEN_PURPOSE, ORDER_CLAIM_TOKEN_TTL_SECONDS } from "./claims.js";
import { giftReceiptLink } from "./gift-receipt.js";
import { loadProductIndex, loadSiteSettings } from "../state/site-data.js";
import { availableCounts } from "../state/inventory.js";
import {
  deleteRestockSignupForEmail,
  hasPendingRestockSignups,
  listRestockSignupsForEmail
} from "../state/restock-signups.js";
import { findVariantOption, isVariantInStock } from "./restock.js";
import { TICKET_ID_PREFIX, TICKET_NAME_PREFIX } from "../state/tickets.js";
import { deriveGiftCardCode, fromAddress, sendEmail } from "./gift-cards.js";
import { CANONICAL_ORDERS_EMAIL, emailP, renderEmail, renderEmailButton } from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";
import { getReferralSummaryForBuyer } from "./referrals.js";
import {
  ORDERS_SESSION_EMAIL_DOMAIN,
  ORDERS_SESSION_PURPOSE,
  resolveEmailForOrdersSession,
  verifyOrdersSession
} from "./orders-session.js";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "./turnstile.js";

export { ORDERS_SESSION_EMAIL_DOMAIN, ORDERS_SESSION_PURPOSE };

export const ORDERS_LINK_RATE_LIMIT = { limit: 3, period: 600 };
/** Per address, per day: 3 per 10 minutes alone still allows 432 unasked-for
 *  emails a day to one inbox from callers rotating addresses of their own. */
export const ORDERS_LINK_DAILY_LIMIT = { limit: 10, period: 86400 };
export const ORDERS_LIST_RATE_LIMIT = { limit: 10, period: 60 };
export const ORDERS_EMAIL_PREFS_RATE_LIMIT = { limit: 15, period: 60 };
export const ORDERS_RECEIPT_TOTALS_RATE_LIMIT = { limit: 20, period: 60 };
export const ORDERS_RESTOCK_CANCEL_RATE_LIMIT = { limit: 15, period: 60 };
export const ORDERS_VERIFY_EMAIL_RATE_LIMIT = { limit: 10, period: 600 };
export const ORDERS_TOKEN_PURPOSE = "orders";
export const ORDERS_TOKEN_TTL_SECONDS = 24 * 60 * 60;
export const ORDERS_SESSION_TTL_SECONDS = 30 * 60;
export const ORDERS_CODE_TTL_SECONDS = 10 * 60;
export const ORDERS_CODE_MAX_ATTEMPTS = 5;

const REPLY_TO = CANONICAL_ORDERS_EMAIL;

/** The one answer request-link gives for any address. */
export const NEUTRAL_MESSAGE =
  "If we have orders for that address, a link is on its way. It works once and expires in 24 hours.";

/** The one answer request-code gives for any address. */
export const NEUTRAL_CODE_MESSAGE =
  "If we have orders for that address, a 6-digit code is on its way. It expires in 10 minutes.";

/** The one refusal the list endpoint gives, whatever went wrong with the token. */
const BAD_LINK_MESSAGE = "That link is not valid any more. Ask for a fresh one below.";

/** Refusal for missing, mismatched, or expired 6-digit codes. */
const BAD_CODE_MESSAGE = "That code is invalid or has expired. Request a new code to try again.";

const CODE_SECRET_ERROR = "orders-code: signing secret is missing or too short.";

function unavailable(origin, env, message) {
  return json({ error: message }, 503, origin, env);
}

function switchedOff(origin, env) {
  return json({ error: "Order history is switched off." }, 404, origin, env);
}

async function historyEnabled(env, ctx) {
  const site = await loadSiteSettings(env, ctx);
  return site.enableOrderHistory !== false;
}

/** Fallback opening line when `site.automations.orderLinkIntro` is unset. */
export const DEFAULT_ORDER_LINK_INTRO =
  "Somebody — hopefully you — asked to see the orders placed with this email address. Here is your one-time sign-in link:";

/**
 * The email carrying the link. Plain, transactional, no unsubscribe footer:
 * the customer asked for it thirty seconds ago.
 */
export function orderLinkEmail(linkUrl, intro) {
  const lead = (typeof intro === "string" && intro.trim()) || DEFAULT_ORDER_LINK_INTRO;
  const bodyHtml =
    emailP(escapeHtml(lead)) +
    renderEmailButton(linkUrl, "See my orders") +
    emailP(
      "This link works once and expires in 24 hours. If you did not ask for it, you can ignore this email — nothing happens unless it is clicked, and it only ever opens for whoever holds this inbox.",
      { muted: true, margin: "0" }
    );
  return {
    subject: "Your Y'allternative Living orders",
    ...renderEmail({
      preheader: "Your one-time link to view your Y'allternative Living orders.",
      heading: "Your orders, one click away",
      bodyHtml
    })
  };
}

/**
 * Mints and sends the link for one address, when there is anything to show.
 * Every early return is silent by design -- see NEUTRALITY above.
 *
 * @returns {Promise<{sent: boolean, reason?: string}>} for the log and tests
 */
export async function sendOrderLink(env, email, emailHash, now = Date.now(), intro = "") {
  const db = env.STATE_DB;
  const config = retentionConfig(env);
  const buyerHasOrders = await hasOrders(db, emailHash);
  const buyerHasWaitlists = buyerHasOrders ? false : await hasPendingRestockSignups(db, email);
  const buyerHasReceivedGiftCards =
    buyerHasOrders || buyerHasWaitlists ? false : await hasReceivedGiftCards(db, email);
  if (!buyerHasOrders && !buyerHasWaitlists && !buyerHasReceivedGiftCards) {
    return { sent: false, reason: "no-orders" };
  }
  const suppressed = await suppressionReason(db, email);
  if (suppressed === "bounce" || suppressed === "invalid") {
    return { sent: false, reason: "suppressed" };
  }
  const resolvedEmail = await emailForHash(db, emailHash);
  const sealedEmail = resolvedEmail
    ? undefined
    : await sealText(config.signingSecret, email, ORDERS_SESSION_EMAIL_DOMAIN);
  const minted = await signToken(config.signingSecret, {
    subject: await sealSubject(config.signingSecret, emailHash),
    purpose: ORDERS_TOKEN_PURPOSE,
    ...(sealedEmail ? { scope: sealedEmail } : {}),
    ttlSeconds: ORDERS_TOKEN_TTL_SECONDS,
    now
  });
  const link = `${config.siteOrigin}/orders.html?token=${encodeURIComponent(minted.token)}`;
  const body = orderLinkEmail(link, intro);
  const delivery = await sendEmail(
    env,
    { from: fromAddress(env), to: email, reply_to: REPLY_TO, ...body },
    `orders-link-${minted.tokenId}`
  );
  if (!delivery.ok) {
    console.error(`orders: Resend refused the link email (${delivery.status})`);
    return { sent: false, reason: "resend-refused" };
  }
  return { sent: true };
}

/* --------------------------------------------- POST /api/orders/request-link */

async function orderAuthPrelude(request, env, origin, ctx, isCode, validateBody) {
  const body = await readJson(request);
  let email;
  try {
    email = normalizeEmail(body.email);
  } catch {
    throw new ClientError("Please enter the email address you ordered with.");
  }
  if (validateBody) validateBody(body);
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return { res: unavailable(origin, env, "Order history is temporarily unavailable.") };
  }
  const site = await loadSiteSettings(env, ctx);
  if (
    isCode
      ? site.enableOrderHistory === false && site.enableLoyaltyPoints === false
      : site.enableOrderHistory === false
  ) {
    return { res: switchedOff(origin, env) };
  }
  return { body, email, config, site };
}

async function handleOrdersAuth(request, env, origin, ctx, isCode) {
  const auth = await orderAuthPrelude(request, env, origin, ctx, isCode);
  if (auth.res) return auth.res;
  const { body, email, site } = auth;

  const prefix = isCode ? "orders-code" : "orders-link";
  const message = isCode ? NEUTRAL_CODE_MESSAGE : NEUTRAL_MESSAGE;
  const emailHash = await hashEmail(email);
  const perClient = await checkRateLimit(env, `${prefix}:${clientIp(request)}`, {
    ...ORDERS_LINK_RATE_LIMIT,
    failOpen: true
  });
  if (!perClient.success) {
    return json({ error: "Too many requests. Please try again in ten minutes." }, 429, origin, env);
  }

  const turnstileToken =
    typeof body["cf-turnstile-response"] === "string" ? body["cf-turnstile-response"].trim() : "";
  const turnstileCheck = await verifyTurnstileToken({
    request,
    env,
    token: turnstileToken,
    expectedAction: isCode ? TURNSTILE_ACTIONS.ORDER_CODE : TURNSTILE_ACTIONS.ORDER_LINK
  });
  if (!turnstileCheck.ok) {
    return json(
      {
        error:
          turnstileCheck.reason === "unavailable"
            ? "Verification is temporarily unavailable. Please try again in a minute."
            : "Bot check failed. Please try again."
      },
      turnstileCheck.reason === "unavailable" ? 503 : 403,
      origin,
      env
    );
  }

  const perAddress = await checkRateLimit(env, `${prefix}:h:${emailHash}`, {
    ...ORDERS_LINK_RATE_LIMIT,
    failOpen: true
  });
  const perAddressDaily = await checkRateLimit(env, `orders-auth:d:${emailHash}`, {
    ...ORDERS_LINK_DAILY_LIMIT,
    failOpen: true
  });
  if (!perAddress.success || !perAddressDaily.success) {
    // Return the same neutral 200 without sending so an attacker flooding a
    // victim's email cannot turn the daily allowance into a visible lockout
    // or existence oracle.
    return json({ ok: true, message }, 200, origin, env);
  }

  await ensureSchema(env.STATE_DB);
  const intro =
    (site && site.automations && typeof site.automations === "object"
      ? site.automations.orderLinkIntro
      : "") || "";
  // Behind waitUntil so the answer takes the same time whether or not an
  // email goes out. A ctx without waitUntil (the unit harness) awaits it.
  const work = (
    isCode
      ? sendOrderCode(env, email, emailHash, Date.now())
      : sendOrderLink(env, email, emailHash, Date.now(), intro)
  ).catch((err) => {
    console.error(`orders: ${isCode ? "code" : "link"} send failed:`, err && err.message);
    return { sent: false, reason: "threw" };
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
  else await work;

  return json({ ok: true, message }, 200, origin, env);
}

export async function handleOrdersRequestLink(request, env, origin, ctx) {
  return handleOrdersAuth(request, env, origin, ctx, false);
}

/* ------------------------------------------- POST /api/orders/request-code */

function generateSixDigitCode() {
  // Rejection sampling eliminates modulo bias over 0..999999.
  const limit = Math.floor(0x100000000 / 1000000) * 1000000;
  const buf = new Uint32Array(1);
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return String(value % 1000000).padStart(6, "0");
}

async function hashOrderCode(secret, emailHash, code) {
  const bytes = await hmacSha256(secret, `order-code:${emailHash}:${code}`, CODE_SECRET_ERROR);
  return bytesToHex(bytes);
}

/**
 * The email carrying the 6-digit verification code for inline cart sign-in.
 */
export function orderCodeEmail(code) {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const bodyHtml =
    emailP(
      "Use this 6-digit code in your cart drawer to view and redeem your Y'allternative Living Alt-Points:"
    ) +
    `<p style="margin:18px 0;padding:14px 18px;background:#1e1b19;border:1px solid #544437;border-radius:6px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:0.25em;color:#ffb77a;">${escapeHtml(spaced)}</p>` +
    emailP(
      "This code works once and expires in 10 minutes. If you did not ask for it, you can ignore this email.",
      { muted: true, margin: "0" }
    );
  const rendered = renderEmail({
    preheader: `Your Y'allternative Living verification code is ${code}.`,
    heading: "Your 6-digit sign-in code",
    bodyHtml
  });
  return {
    subject: `${code} is your Y'allternative Living code`,
    html: rendered.html,
    text: rendered.text.replace(spaced, code)
  };
}

async function hasOrdersOrRewards(db, email, emailHash) {
  if (await hasOrders(db, emailHash)) return true;
  const canonical = canonicalEmailForDedupe(email);
  const [ledgerRow, rewardRow, refRow, waitlist, receivedGiftCard] = await Promise.all([
    db.prepare("SELECT 1 FROM loyalty_ledger WHERE email = ? LIMIT 1").bind(email).first(),
    db.prepare("SELECT 1 FROM loyalty_rewards WHERE email = ? LIMIT 1").bind(email).first(),
    db
      .prepare("SELECT 1 FROM referral_codes WHERE canonical_email = ? LIMIT 1")
      .bind(canonical)
      .first(),
    hasPendingRestockSignups(db, email),
    hasReceivedGiftCards(db, email)
  ]);
  return Boolean(ledgerRow || rewardRow || refRow || waitlist || receivedGiftCard);
}

/**
 * Generates, hashes, emails, and stores a 10-minute 6-digit verification code
 * when the address has past orders or Alt-Points/referral records and is not
 * hard-bounced.
 *
 * @returns {Promise<{sent: boolean, reason?: string}>}
 */
export async function sendOrderCode(env, email, emailHash, now = Date.now()) {
  const db = env.STATE_DB;
  const config = retentionConfig(env);
  if (!(await hasOrdersOrRewards(db, email, emailHash))) {
    return { sent: false, reason: "no-orders" };
  }
  const suppressed = await suppressionReason(db, email);
  if (suppressed === "bounce" || suppressed === "invalid") {
    return { sent: false, reason: "suppressed" };
  }

  const code = generateSixDigitCode();
  const codeHash = await hashOrderCode(config.signingSecret, emailHash, code);
  const nowSeconds = Math.floor(now / 1000);
  const expiresAt = nowSeconds + ORDERS_CODE_TTL_SECONDS;

  const body = orderCodeEmail(code);
  const delivery = await sendEmail(
    env,
    { from: fromAddress(env), to: email, reply_to: REPLY_TO, ...body },
    `orders-code-${emailHash.slice(0, 12)}-${now}`
  );
  if (!delivery.ok) {
    console.error(`orders: Resend refused the code email (${delivery.status})`);
    return { sent: false, reason: "resend-refused" };
  }

  await db
    .prepare(
      "INSERT INTO order_auth_codes (email_hash, code_hash, attempts, expires_at, created_at) " +
        "VALUES (?, ?, 0, ?, ?) ON CONFLICT(email_hash) DO UPDATE SET code_hash = " +
        "excluded.code_hash, attempts = 0, expires_at = excluded.expires_at, created_at = " +
        "excluded.created_at"
    )
    .bind(emailHash, codeHash, expiresAt, nowSeconds)
    .run();

  return { sent: true };
}

export async function handleOrdersRequestCode(request, env, origin, ctx) {
  return handleOrdersAuth(request, env, origin, ctx, true);
}

/* -------------------------------------------- POST /api/orders/verify-code */

export async function handleOrdersVerifyCode(request, env, origin, ctx) {
  let rawCode;
  const auth = await orderAuthPrelude(request, env, origin, ctx, true, (body) => {
    rawCode = typeof body.code === "string" ? body.code.replace(/[\s-]+/g, "") : "";
    if (!/^\d{6}$/.test(rawCode)) {
      throw new ClientError("Please enter the 6-digit code from your email.");
    }
  });
  if (auth.res) return auth.res;
  const { email, config } = auth;

  const emailHash = await hashEmail(email);
  const ipLimit = await checkRateLimit(env, `orders-verify:${clientIp(request)}`, {
    ...ORDERS_LIST_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }
  const emailLimit = await checkRateLimit(env, `orders-verify:h:${emailHash}`, {
    ...ORDERS_VERIFY_EMAIL_RATE_LIMIT,
    failOpen: false
  });
  if (!emailLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  await ensureSchema(env.STATE_DB);
  const nowSeconds = Math.floor(Date.now() / 1000);
  // Atomically reserve an attempt slot BEFORE comparing digests so concurrent
  // verify requests cannot bypass the 5-attempt cap.
  const claimed = await env.STATE_DB.prepare(
    "UPDATE order_auth_codes SET attempts = attempts + 1 WHERE email_hash = ? AND expires_at > " +
      "? AND attempts < ? RETURNING code_hash, attempts"
  )
    .bind(emailHash, nowSeconds, ORDERS_CODE_MAX_ATTEMPTS)
    .first();

  if (!claimed) {
    await env.STATE_DB.prepare(
      "DELETE FROM order_auth_codes WHERE email_hash = ? AND (expires_at <= ? OR attempts >= ?)"
    )
      .bind(emailHash, nowSeconds, ORDERS_CODE_MAX_ATTEMPTS)
      .run();
    return json({ error: BAD_CODE_MESSAGE }, 403, origin, env);
  }

  const providedHash = await hashOrderCode(config.signingSecret, emailHash, rawCode);
  let matches;
  try {
    matches = timingSafeEqualBytes(hexToBytes(String(claimed.code_hash)), hexToBytes(providedHash));
  } catch {
    matches = false;
  }

  if (!matches) {
    if (Number(claimed.attempts) >= ORDERS_CODE_MAX_ATTEMPTS) {
      await env.STATE_DB.prepare(
        "DELETE FROM order_auth_codes WHERE email_hash = ? AND code_hash = ?"
      )
        .bind(emailHash, String(claimed.code_hash))
        .run();
    }
    // Always return the same neutral 403 whether the account has a live code,
    // no code, or just hit lockout -- preventing an account-existence oracle.
    return json({ error: BAD_CODE_MESSAGE }, 403, origin, env);
  }

  // Burn the challenge atomically so two concurrent requests cannot both win.
  const burned = await env.STATE_DB.prepare(
    "DELETE FROM order_auth_codes WHERE email_hash = ? AND code_hash = ?"
  )
    .bind(emailHash, String(claimed.code_hash))
    .run();
  if (!burned || !burned.meta || Number(burned.meta.changes) !== 1) {
    return json({ error: BAD_CODE_MESSAGE }, 403, origin, env);
  }

  // Loyalty-only accounts without an order_signals/referral_codes row still
  // need /api/loyalty-balance and /api/loyalty/redeem to resolve their email.
  // Seal the verified email under AES-256-GCM into the Bearer session scope
  // only when emailForHash cannot already resolve it.
  const existingEmail = await emailForHash(env.STATE_DB, emailHash);
  const sealedEmail = existingEmail
    ? undefined
    : await sealText(config.signingSecret, email, ORDERS_SESSION_EMAIL_DOMAIN);

  const session = await signToken(config.signingSecret, {
    subject: await sealSubject(config.signingSecret, emailHash),
    purpose: ORDERS_SESSION_PURPOSE,
    ...(sealedEmail ? { scope: sealedEmail } : {}),
    ttlSeconds: ORDERS_SESSION_TTL_SECONDS
  });

  return json(
    { ok: true, sessionToken: session.token, expiresAt: session.expiresAt },
    200,
    origin,
    env
  );
}

async function listReviewedProductsByOrderRef(db, emailHash) {
  const byRef = new Map();
  if (!db || !emailHash) return byRef;
  try {
    const res = await db
      .prepare(
        "SELECT categories AS order_ref, product_ids AS product_id FROM order_signals WHERE email_hash = ?"
      )
      .bind(`review:${emailHash}`)
      .all();
    for (const row of (res && res.results) || []) {
      const ref = String((row && row.order_ref) || "")
        .trim()
        .toUpperCase();
      const pid = String((row && row.product_id) || "")
        .trim()
        .toLowerCase();
      if (!ref || !pid) continue;
      let set = byRef.get(ref);
      if (!set) {
        set = new Set();
        byRef.set(ref, set);
      }
      set.add(pid);
    }
  } catch (err) {
    console.error("orders: failed to read review signals:", err && err.message);
  }
  return byRef;
}

const VISIBLE_GIFT_CARD_LEDGER_KINDS = new Set(["issue", "commit", "restore", "void"]);

function sanitizeGiftCardHistory(historyResult, includeOrderRef) {
  const ledgerRows = Array.isArray(historyResult && historyResult.ledger)
    ? historyResult.ledger
    : [];
  const reservations = Array.isArray(historyResult && historyResult.reservations)
    ? historyResult.reservations
    : [];
  const committedBySession = new Map();
  for (const r of reservations) {
    if (r && r.session_id && r.state === "committed") {
      committedBySession.set(String(r.session_id), Number(r.cents) || 0);
    }
  }
  const events = [];
  for (const row of ledgerRows) {
    if (!row || !VISIBLE_GIFT_CARD_LEDGER_KINDS.has(row.kind)) continue;
    const ms = Number(row.created_at) || 0;
    const at = ms > 0 ? Math.floor(ms / 1000) : null;
    let deltaCents = Number(row.delta_cents) || 0;
    if (row.kind === "commit" && row.external_id) {
      const committed = committedBySession.get(String(row.external_id));
      if (committed > 0) deltaCents = -committed;
    }
    const entry = {
      kind: row.kind,
      at,
      deltaCents,
      balanceAfterCents: Number(row.balance_after) || 0
    };
    if (includeOrderRef && row.kind === "commit" && row.external_id) {
      const ref = shortOrderRef(String(row.external_id));
      if (ref) entry.orderRef = ref;
    }
    events.push(entry);
  }
  events.reverse();
  return events;
}

async function readGiftCardLedgerSummary(env, sessionId, unitKey, cache) {
  if (!env || !env.GIFT_CARD_LEDGER || !env.STRIPE_WEBHOOK_SECRET || !sessionId || !unitKey) {
    return null;
  }
  const cacheKey = `${sessionId}:${unitKey}`;
  if (cache && cache.has(cacheKey)) return cache.get(cacheKey);
  let result = null;
  try {
    const code = await deriveGiftCardCode(sessionId, unitKey, env.STRIPE_WEBHOOK_SECRET);
    const stub = giftCardLedger(env, code);
    const [snapshot, historyResult] = await Promise.all([stub.getBalance(), stub.history()]);
    result = { snapshot, historyResult };
  } catch (err) {
    console.warn("orders: gift card ledger lookup failed:", err && err.message);
  }
  if (cache) cache.set(cacheKey, result);
  return result;
}

async function enrichGiftCardWithLedger(env, card, { includeOrderRef = false, ledgerCache } = {}) {
  if (!card) return {};
  const status = String(card.status || "").toLowerCase();
  if (status === "scheduled") {
    return {
      balanceCents: Number(card.amountCents) || 0,
      pendingCents: 0,
      spentCents: 0,
      cardStatus: "scheduled",
      history: []
    };
  }
  if (status !== "sent") return {};
  const ledger = await readGiftCardLedgerSummary(env, card.sessionId, card.unitKey, ledgerCache);
  if (!ledger || !ledger.snapshot || !ledger.snapshot.issued) return {};
  const balanceCents = Number(ledger.snapshot.balanceCents) || 0;
  const pendingCents = Number(ledger.snapshot.pendingCents) || 0;
  const spentCents = Number(ledger.snapshot.spentCents) || 0;
  return {
    balanceCents,
    pendingCents,
    spentCents,
    cardStatus: balanceCents > 0 || pendingCents > 0 ? "active" : "used",
    history: sanitizeGiftCardHistory(ledger.historyResult, includeOrderRef)
  };
}

/* ----------------------------------------------------------- GET /api/orders */

export async function handleOrdersList(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return unavailable(origin, env, "Order history is temporarily unavailable.");
  }
  if (!(await historyEnabled(env, ctx))) return switchedOff(origin, env);

  const limit = await checkRateLimit(env, `orders-list:${clientIp(request)}`, {
    ...ORDERS_LIST_RATE_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const reqUrl = new URL(request.url);
  const queryToken = reqUrl.searchParams.get("token") || "";
  const headerToken = bearerToken(request);

  const usingMagicLink = queryToken.length > 0;
  const token = usingMagicLink ? queryToken : headerToken;
  const purpose = usingMagicLink ? ORDERS_TOKEN_PURPOSE : ORDERS_SESSION_PURPOSE;
  const auth = await verifyOrdersSession(config.signingSecret, token, { purpose });
  // One message for every refusal: expired, tampered, wrong purpose, a points
  // token, an email-bearing token -- saying which would say something.
  if (!auth) {
    return json({ error: BAD_LINK_MESSAGE }, 403, origin, env);
  }
  const { emailHash } = auth;

  // Validate filter/pagination query params BEFORE burning a magic-link token.
  const rawStatus = (reqUrl.searchParams.get("status") || "all").trim().toLowerCase();
  if (!Object.hasOwn(ORDER_STATUS_FILTERS, rawStatus)) {
    return json({ error: "Invalid status filter." }, 400, origin, env);
  }
  const rawLimit = reqUrl.searchParams.get("limit");
  let pageLimit = DEFAULT_ORDERS_PAGE_SIZE;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
      return json({ error: "Invalid limit parameter." }, 400, origin, env);
    }
    pageLimit = Math.min(Number(rawLimit), MAX_ORDERS_LISTED);
  }
  const rawOffset = reqUrl.searchParams.get("offset");
  let pageOffset = 0;
  if (rawOffset !== null && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset) || Number(rawOffset) > 10000) {
      return json({ error: "Invalid offset parameter." }, 400, origin, env);
    }
    pageOffset = Number(rawOffset);
  }
  const qParam = (reqUrl.searchParams.get("q") || "").trim().slice(0, 80);
  const ordersOnly = !usingMagicLink && reqUrl.searchParams.get("ordersOnly") === "1";

  await ensureSchema(env.STATE_DB);
  // Read first, burn last: nothing here moves money, so the moment between
  // two concurrent reads is harmless, while a D1 error AFTER the burn would
  // spend the link on the page's "try again" -- which would then be a 403.
  const paged = await queryOrders(env.STATE_DB, emailHash, {
    limit: pageLimit,
    offset: pageOffset,
    status: rawStatus,
    q: qParam
  });
  const orders = paged.orders;
  const sessionIds = orders.map((o) => o.sessionId);
  const [claims, changeRequests, giftCardDeliveries, reviewedByRef] = await Promise.all([
    listClaimsForOrders(env.STATE_DB, emailHash, sessionIds),
    listChangeRequestsForOrders(env.STATE_DB, emailHash, sessionIds),
    listGiftCardDeliveriesForOrders(env.STATE_DB, emailHash, sessionIds),
    listReviewedProductsByOrderRef(env.STATE_DB, emailHash)
  ]);
  const claimsBySession = new Map();
  for (const claim of claims) {
    const bucket = claimsBySession.get(claim.sessionId);
    if (bucket) bucket.push(claim);
    else claimsBySession.set(claim.sessionId, [claim]);
  }
  const changeRequestsBySession = new Map();
  const pendingCancelSessions = new Set();
  for (const req of changeRequests) {
    const bucket = changeRequestsBySession.get(req.sessionId);
    if (bucket) bucket.push(req);
    else changeRequestsBySession.set(req.sessionId, [req]);
    if (req && req.requestType === "cancel_order" && req.status === "pending") {
      pendingCancelSessions.add(req.sessionId);
    }
  }
  const orderStatusBySession = new Map();
  for (const order of orders) {
    orderStatusBySession.set(order.sessionId, order.status);
  }
  const ledgerCache = new Map();
  const enrichedGiftCardDeliveries = await Promise.all(
    giftCardDeliveries.map(async (card) => {
      const withEligibility = withGiftCardDeliveryEligibility(card, {
        orderStatus: orderStatusBySession.get(card.sessionId),
        hasPendingCancel: pendingCancelSessions.has(card.sessionId)
      });
      const ledgerFields = await enrichGiftCardWithLedger(env, withEligibility, {
        includeOrderRef: false,
        ledgerCache
      });
      return { ...withEligibility, ...ledgerFields };
    })
  );
  const giftCardsBySession = new Map();
  for (const card of enrichedGiftCardDeliveries) {
    const bucket = giftCardsBySession.get(card.sessionId);
    if (bucket) bucket.push(card);
    else giftCardsBySession.set(card.sessionId, [card]);
  }
  const ordersWithClaims = await Promise.all(
    orders.map(async (order) => {
      const orderChangeRequests = changeRequestsBySession.get(order.sessionId) || [];
      const orderGiftCards = giftCardsBySession.get(order.sessionId) || [];
      const allowedChangeActions = getAllowedChangeActions(order, {
        changeRequests: orderChangeRequests,
        giftCardDeliveries: orderGiftCards
      });
      const orderRef = shortOrderRef(order.sessionId);
      const reviewedSet = orderRef ? reviewedByRef.get(orderRef.toUpperCase()) : null;
      const baseOrder = {
        ...order,
        claims: claimsBySession.get(order.sessionId) || [],
        changeRequests: orderChangeRequests,
        giftCardDeliveries: orderGiftCards,
        allowedChangeActions,
        changeRequestEligible: allowedChangeActions.length > 0,
        reviewedProductIds: reviewedSet ? Array.from(reviewedSet) : []
      };
      if ((order.isGiftOrder || order.hidePrices) && config.signingSecret) {
        try {
          const giftLink = await giftReceiptLink(
            config.signingSecret,
            order.sessionId,
            config.siteOrigin
          );
          baseOrder.giftReceiptToken = giftLink.token;
          baseOrder.giftReceiptUrl = giftLink.url;
        } catch {
          // Non-fatal: omit giftReceiptUrl if order id is not eligible.
        }
      }
      return baseOrder;
    })
  );

  let sessionToken = null;
  if (usingMagicLink) {
    const first = await burnToken(env.STATE_DB, auth.tokenId, auth.expiresAt);
    if (!first) return json({ error: BAD_LINK_MESSAGE }, 403, origin, env);
    const session = await signToken(config.signingSecret, {
      subject: await sealSubject(config.signingSecret, emailHash),
      purpose: ORDERS_SESSION_PURPOSE,
      ...(auth.scope ? { scope: auth.scope } : {}),
      ttlSeconds: ORDERS_SESSION_TTL_SECONDS
    });
    sessionToken = session.token;
  }

  let loyalty = null;
  let referral = null;
  let emailPreferences = null;
  let restockSignups = [];
  let receivedGiftCards = [];
  if (!ordersOnly) {
    const site = await loadSiteSettings(env, ctx);
    const buyerEmail = await resolveEmailForOrdersSession(
      env.STATE_DB,
      config.signingSecret,
      emailHash,
      auth.scope
    );
    if (buyerEmail) {
      const [prefs, signups, rawReceived] = await Promise.all([
        getEmailPreferences(env.STATE_DB, buyerEmail),
        loadEnrichedRestockSignups(env, ctx, buyerEmail),
        listReceivedGiftCardsForEmail(env.STATE_DB, buyerEmail)
      ]);
      emailPreferences = {
        bounced: Boolean(prefs.bounced),
        manualSuppressed: Boolean(prefs.manualSuppressed),
        topics: prefs.topics
      };
      restockSignups = signups;
      receivedGiftCards = await Promise.all(
        rawReceived.map(async (card) => {
          const ledgerFields = await enrichGiftCardWithLedger(env, card, {
            includeOrderRef: true,
            ledgerCache
          });
          return {
            amountCents: card.amountCents,
            senderName: card.senderName,
            personalMessage: card.personalMessage,
            theme: card.theme,
            status: card.status,
            sentAt: card.sentAt,
            balanceCents:
              typeof ledgerFields.balanceCents === "number"
                ? ledgerFields.balanceCents
                : card.amountCents,
            pendingCents: ledgerFields.pendingCents || 0,
            spentCents: ledgerFields.spentCents || 0,
            cardStatus: ledgerFields.cardStatus || "active",
            history: ledgerFields.history || []
          };
        })
      );
    }
    if (site.enableLoyaltyPoints !== false && buyerEmail) {
      loyalty = await buildLoyaltySnapshot(env.STATE_DB, buyerEmail, config);
    }
    if (site.enablePromoCodes !== false && buyerEmail) {
      referral = await getReferralSummaryForBuyer(env, env.STATE_DB, buyerEmail);
    }
  }

  const claimSession = await signToken(config.signingSecret, {
    subject: await sealSubject(config.signingSecret, emailHash),
    purpose: ORDER_CLAIM_TOKEN_PURPOSE,
    ttlSeconds: ORDER_CLAIM_TOKEN_TTL_SECONDS
  });

  const payload = {
    orders: ordersWithClaims,
    totalCount: paged.totalCount,
    totalAllCount: paged.totalAllCount,
    hasMore: paged.hasMore,
    nextOffset: paged.nextOffset,
    statusCounts: paged.statusCounts,
    loyalty,
    claims,
    changeRequests,
    giftCardDeliveries: enrichedGiftCardDeliveries,
    receivedGiftCards,
    restockSignups,
    claimToken: claimSession.token,
    claimTokenExpiresAt: claimSession.expiresAt
  };
  if (emailPreferences) payload.emailPreferences = emailPreferences;
  if (referral) payload.referral = referral;
  if (sessionToken) payload.sessionToken = sessionToken;

  return json(payload, 200, origin, env);
}

/**
 * Loads the authenticated shopper's pending `restock_signups` rows and enriches
 * each with catalog metadata and live inventory availability.
 *
 * @param {object} env
 * @param {object} ctx
 * @param {string} buyerEmail
 * @returns {Promise<Array<object>>}
 */
async function loadEnrichedRestockSignups(env, ctx, buyerEmail) {
  const rows = await listRestockSignupsForEmail(env.STATE_DB, buyerEmail);
  if (!rows.length) return [];
  const [index, liveCounts] = await Promise.all([
    loadProductIndex(env, ctx),
    availableCounts(env.STATE_DB)
  ]);
  return rows.map((row) => {
    const entry = index.get(row.productId) || null;
    const isWorkshop = Boolean(
      (entry && entry.isTicket) || row.productId.startsWith(TICKET_ID_PREFIX)
    );
    const kind = isWorkshop ? "workshop" : "product";
    let name = (entry && entry.name) || row.productId;
    if (isWorkshop && name.startsWith(TICKET_NAME_PREFIX)) {
      name = name.slice(TICKET_NAME_PREFIX.length);
    }
    const inStock = entry ? isVariantInStock(entry, row.variant, liveCounts) : false;
    let price = entry && Number.isFinite(Number(entry.price)) ? Number(entry.price) : null;
    if (price !== null && entry && row.variant) {
      const opt = findVariantOption(entry, row.variant);
      if (opt && Number.isFinite(Number(opt.priceDelta))) {
        price = Math.round((price + Number(opt.priceDelta)) * 100) / 100;
      }
    }
    let url = "";
    if (isWorkshop) {
      const workshopId =
        (entry && entry.workshopId) ||
        row.productId.slice(
          row.productId.startsWith(TICKET_ID_PREFIX) ? TICKET_ID_PREFIX.length : 0
        );
      url = workshopId ? `/events.html#${encodeURIComponent(workshopId)}` : "/events.html";
    } else if (row.productId) {
      const base = `/products/${encodeURIComponent(row.productId)}.html`;
      url = row.variant ? `${base}?variant=${encodeURIComponent(row.variant)}` : base;
    }
    return {
      id: row.id,
      productId: row.productId,
      variant: row.variant,
      name,
      kind,
      createdAt: row.createdAt,
      inStock,
      price,
      url
    };
  });
}

/* -------------------------------------- POST /api/orders/email-preferences */

export async function handleOrdersEmailPreferences(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return unavailable(origin, env, "Order history is temporarily unavailable.");
  }
  if (!(await historyEnabled(env, ctx))) return switchedOff(origin, env);

  const ipLimit = await checkRateLimit(env, `orders-email-prefs:${clientIp(request)}`, {
    ...ORDERS_EMAIL_PREFS_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const token = bearerToken(request);
  const auth = await verifyOrdersSession(config.signingSecret, token);
  if (!auth) {
    return json({ error: BAD_LINK_MESSAGE }, 403, origin, env);
  }
  const { emailHash } = auth;

  const addrLimit = await checkRateLimit(env, `orders-email-prefs:h:${emailHash}`, {
    ...ORDERS_EMAIL_PREFS_RATE_LIMIT,
    failOpen: true
  });
  if (!addrLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const body = await readJson(request);
  if (body && body.unsubscribeAll !== undefined && typeof body.unsubscribeAll !== "boolean") {
    throw new ClientError("Invalid unsubscribeAll flag.", 400);
  }
  const nextTopics = {};
  if (body && body.unsubscribeAll === true) {
    for (const topic of EMAIL_TOPICS) nextTopics[topic] = false;
  } else if (
    body &&
    body.topics &&
    typeof body.topics === "object" &&
    !Array.isArray(body.topics)
  ) {
    const keys = Object.keys(body.topics);
    if (!keys.every((k) => EMAIL_TOPICS.includes(k))) {
      throw new ClientError("Unknown email preference topic.", 400);
    }
    for (const topic of EMAIL_TOPICS) {
      if (!Object.hasOwn(body.topics, topic) || typeof body.topics[topic] !== "boolean") {
        throw new ClientError("Please specify a boolean preference for every email topic.", 400);
      }
      nextTopics[topic] = body.topics[topic];
    }
  } else {
    throw new ClientError("Please specify your email topic preferences.");
  }

  await ensureSchema(env.STATE_DB);
  const buyerEmail = await resolveEmailForOrdersSession(
    env.STATE_DB,
    config.signingSecret,
    emailHash,
    auth.scope
  );
  if (!buyerEmail) {
    return json(
      { error: "We could not find an email address for this session." },
      404,
      origin,
      env
    );
  }

  const result = await setEmailPreferences(env.STATE_DB, buyerEmail, nextTopics);
  return json(
    {
      ok: Boolean(result.updated),
      emailPreferences: {
        bounced: Boolean(result.bounced),
        manualSuppressed: Boolean(result.manualSuppressed),
        topics: result.topics
      }
    },
    200,
    origin,
    env
  );
}

/* ------------------------------------------- POST /api/orders/restock-cancel */

export async function handleOrdersRestockCancel(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return unavailable(origin, env, "Order history is temporarily unavailable.");
  }
  if (!(await historyEnabled(env, ctx))) return switchedOff(origin, env);

  const ipLimit = await checkRateLimit(env, `orders-restock-cancel:${clientIp(request)}`, {
    ...ORDERS_RESTOCK_CANCEL_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const token = bearerToken(request);
  const auth = await verifyOrdersSession(config.signingSecret, token);
  if (!auth) {
    return json({ error: BAD_LINK_MESSAGE }, 403, origin, env);
  }
  const { emailHash } = auth;

  const addrLimit = await checkRateLimit(env, `orders-restock-cancel:h:${emailHash}`, {
    ...ORDERS_RESTOCK_CANCEL_RATE_LIMIT,
    failOpen: true
  });
  if (!addrLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const body = await readJson(request);
  const id = typeof (body && body.id) === "string" ? body.id.trim() : "";
  if (!id || id.length > 128) {
    throw new ClientError("Please specify which waitlist alert to remove.", 400);
  }

  await ensureSchema(env.STATE_DB);
  const buyerEmail = await resolveEmailForOrdersSession(
    env.STATE_DB,
    config.signingSecret,
    emailHash,
    auth.scope
  );
  if (!buyerEmail) {
    return json(
      { error: "We could not find an email address for this session." },
      404,
      origin,
      env
    );
  }

  const { deleted } = await deleteRestockSignupForEmail(env.STATE_DB, id, buyerEmail);
  if (!deleted) {
    return json({ error: "Waitlist alert not found." }, 404, origin, env);
  }

  const restockSignups = await loadEnrichedRestockSignups(env, ctx, buyerEmail);
  return json({ ok: true, restockSignups }, 200, origin, env);
}

/* ---------------------------------------- POST /api/orders/receipt-totals */

/**
 * Lazy backfill for legacy D1 `orders` rows whose itemized breakdown columns
 * are still NULL. Authenticates the customer's Bearer `orders-session` token,
 * verifies ownership in D1, returns cached totals immediately if already
 * populated, or fetches from Stripe once and caches the breakdown in D1.
 */
export async function handleOrderReceiptTotals(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return unavailable(origin, env, "Order history is temporarily unavailable.");
  }
  if (!(await historyEnabled(env, ctx))) return switchedOff(origin, env);

  const ipLimit = await checkRateLimit(env, `orders-receipt-totals:${clientIp(request)}`, {
    ...ORDERS_RECEIPT_TOTALS_RATE_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const token = bearerToken(request);
  const auth = await verifyOrdersSession(config.signingSecret, token);
  if (!auth) {
    return json({ error: BAD_LINK_MESSAGE }, 403, origin, env);
  }
  const { emailHash } = auth;

  const addrLimit = await checkRateLimit(env, `orders-receipt-totals:h:${emailHash}`, {
    ...ORDERS_RECEIPT_TOTALS_RATE_LIMIT,
    failOpen: true
  });
  if (!addrLimit.success) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const body = await readJson(request);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  if (!isOrderId(sessionId)) {
    throw new ClientError("Invalid order reference.", 400);
  }

  await ensureSchema(env.STATE_DB);
  const existing = await findOrderForEmailHash(env.STATE_DB, sessionId, emailHash);
  if (!existing) {
    return json({ error: "Order not found." }, 404, origin, env);
  }

  if (existing.amountSubtotalCents !== null) {
    return json(
      {
        ok: true,
        cached: true,
        sessionId: existing.sessionId,
        amountSubtotalCents: existing.amountSubtotalCents,
        amountDiscountCents: existing.amountDiscountCents ?? 0,
        discountCode: existing.discountCode || null,
        giftCardAppliedCents: existing.giftCardAppliedCents ?? 0,
        amountShippingCents: existing.amountShippingCents ?? 0,
        amountTaxCents: existing.amountTaxCents ?? 0,
        amountTotalCents: existing.amountTotalCents
      },
      200,
      origin,
      env
    );
  }

  if (!env.STRIPE_SECRET_KEY) {
    return unavailable(origin, env, "Itemized receipt totals are temporarily unavailable.");
  }

  const lookup = await fetchStripeOrder(env, sessionId);
  if (!lookup || !lookup.ok || !lookup.order) {
    if (lookup && lookup.reason === "not_found") {
      return json({ error: "Receipt breakdown not found." }, 404, origin, env);
    }
    return unavailable(origin, env, "Could not load itemized receipt totals right now.");
  }

  const extracted = extractOrderTotals(lookup.order);
  const normalized = {
    amountSubtotalCents: deriveOrderSubtotalCents(
      lookup.order,
      extracted,
      existing.amountTotalCents
    ),
    amountDiscountCents: extracted.amountDiscountCents,
    discountCode: extracted.discountCode,
    giftCardAppliedCents: extracted.giftCardAppliedCents,
    amountShippingCents: extracted.amountShippingCents,
    amountTaxCents: extracted.amountTaxCents,
    amountTotalCents: existing.amountTotalCents
  };
  if (normalized.amountSubtotalCents !== null) {
    await backfillOrderTotals(env.STATE_DB, sessionId, emailHash, normalized);
  }

  return json(
    {
      ok: true,
      cached: false,
      sessionId: existing.sessionId,
      ...normalized
    },
    200,
    origin,
    env
  );
}

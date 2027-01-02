/**
 * @fileoverview The one place this repository names a Stripe API version, plus
 * the small request helpers every route shares.
 *
 * It used to be "ONE VALUE, FOUR FILES": workers/checkout.js and the three
 * Netlify functions each pinned `2026-06-24.dahlia` in their own const, and
 * they read and wrote the SAME Stripe objects. A version bumped in one file and
 * not the others meant one side sent a shape the other could not parse. The
 * Netlify functions are retired and all Worker callers (including
 * workers/state/stripe-orders.js) import the pinned constants and shared order
 * lookup helpers from here, so the version stays explicit and pinned.
 *
 * Pinned explicitly rather than left to the account's dashboard default, so a
 * change made in the Stripe Dashboard can never silently alter these requests.
 * Bump it deliberately -- re-check every `session.…` field read in this
 * directory still holds -- rather than letting it age for years.
 */
export const STRIPE_API_VERSION = "2026-06-24.dahlia";

export const STRIPE_API_BASE = "https://api.stripe.com/v1";

const SESSION_ID_RE = /^cs_[A-Za-z0-9_]{8,255}$/;
const STRICT_SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9]{8,255}$/;
const PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;

export function isSessionId(value, { strict = false } = {}) {
  return typeof value === "string" && (strict ? STRICT_SESSION_ID_RE : SESSION_ID_RE).test(value);
}

export function isPaymentIntentId(value) {
  return typeof value === "string" && PAYMENT_INTENT_ID_RE.test(value);
}

export function isOrderId(value, options) {
  return isSessionId(value, options) || isPaymentIntentId(value);
}

function authHeaders(env, extra) {
  return {
    Authorization: `Bearer ${env && env.STRIPE_SECRET_KEY ? env.STRIPE_SECRET_KEY : ""}`,
    "Stripe-Version": STRIPE_API_VERSION,
    ...(extra || {})
  };
}

/**
 * Low-level Stripe REST fetch that injects `STRIPE_API_BASE`, Bearer auth, and
 * `STRIPE_API_VERSION`. Supports optional custom headers, fetch options
 * (`method`, `body`, `signal`, etc.), and an explicit `options.fetchImpl`
 * override for tests.
 *
 * @param {object} env
 * @param {string} pathAndQuery e.g. "/payment_intents/pi_123"
 * @param {object} [options]
 * @returns {Promise<Response>}
 */
export function stripeFetch(env, pathAndQuery, options = {}) {
  const { headers, fetchImpl, ...rest } = options || {};
  const doFetch = fetchImpl || fetch;
  return doFetch(`${STRIPE_API_BASE}${pathAndQuery}`, {
    ...rest,
    headers: authHeaders(env, headers)
  });
}

/** GET a Stripe resource. Returns the parsed body, or null on any failure. */
export async function stripeGet(env, pathAndQuery) {
  let res;
  try {
    res = await stripeFetch(env, pathAndQuery);
  } catch (err) {
    console.error(
      `stripe: GET ${pathAndQuery} network failure:`,
      err && err.message ? err.message : err
    );
    return null;
  }
  if (!res || !res.ok) return null;
  try {
    return await res.json();
  } catch (err) {
    console.error(
      `stripe: GET ${pathAndQuery} invalid JSON:`,
      err && err.message ? err.message : err
    );
    return null;
  }
}

/**
 * GET a Stripe resource while preserving HTTP status and Stripe error code so
 * callers can distinguish missing/invalid lookups (400/404) from upstream
 * outages (5xx/429/network failures).
 *
 * @param {object} env
 * @param {string} pathAndQuery
 * @param {{fetchImpl?: Function}} [options]
 * @returns {Promise<{ok: boolean, status: number, data: object|null, errorCode: string|null}>}
 */
export async function stripeGetDetailed(env, pathAndQuery, options = {}) {
  const fetchImpl = (options && options.fetchImpl) || (env && env.fetchImpl);
  let res;
  try {
    res = await stripeFetch(env, pathAndQuery, { method: "GET", fetchImpl });
  } catch (err) {
    console.error(
      `stripe: GET ${pathAndQuery} network failure:`,
      err && err.message ? err.message : err
    );
    return { ok: false, status: 0, data: null, errorCode: "network_error" };
  }
  if (!res) return { ok: false, status: 0, data: null, errorCode: "no_response" };
  const status = typeof res.status === "number" ? res.status : res.ok ? 200 : 0;
  let parsed = null;
  let parseFailed = false;
  if (typeof res.json === "function") {
    try {
      parsed = await res.json();
    } catch {
      parseFailed = true;
    }
  }
  if (!res.ok || (parsed && parsed.error)) {
    const errObj = parsed && parsed.error;
    const errorCode =
      (errObj && typeof errObj.code === "string" && errObj.code) ||
      (errObj && typeof errObj.type === "string" && errObj.type) ||
      null;
    return { ok: false, status, data: parsed, errorCode };
  }
  if (parseFailed) {
    return { ok: false, status, data: null, errorCode: "invalid_json" };
  }
  return { ok: true, status, data: parsed, errorCode: null };
}

function formatExpandQuery(expand) {
  if (!expand) return "";
  if (typeof expand === "string") {
    const trimmed = expand.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("?")) return trimmed;
    if (trimmed.includes("=")) return `?${trimmed}`;
    return `?expand[]=${encodeURIComponent(trimmed)}`;
  }
  if (Array.isArray(expand)) {
    const parts = expand
      .filter((entry) => typeof entry === "string" && entry.trim())
      .map((entry) => `expand[]=${encodeURIComponent(entry.trim())}`);
    return parts.length ? `?${parts.join("&")}` : "";
  }
  return "";
}

/**
 * Fetch and validate a Stripe Checkout Session (`cs_...`) or Express Checkout
 * PaymentIntent (`pi_...`) using the pinned API version.
 *
 * Maps 400/404 responses, missing payloads, `obj.error`, mismatched `obj.id`,
 * non-express PaymentIntents (`metadata.yl_checkout_flow !== "express"`), and
 * (when `requirePaidComplete` is true) unpaid/incomplete orders to
 * `{ ok: false, kind, reason: "not_found", status, order: null }`.
 * Other non-ok responses return `{ ok: false, kind, reason: "stripe_error",
 * status, errorCode, order: null }` so callers can throw loudly.
 *
 * @param {object} env
 * @param {string} orderId
 * @param {{
 *   fetchImpl?: Function,
 *   strictSessionId?: boolean,
 *   expand?: string|string[],
 *   sessionExpand?: string|string[],
 *   paymentIntentExpand?: string|string[],
 *   requirePaidComplete?: boolean
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   kind: "payment_intent"|"session"|null,
 *   reason: "invalid_id"|"missing_key"|"not_found"|"stripe_error"|null,
 *   status: number,
 *   errorCode?: string|null,
 *   order: object|null
 * }>}
 */
export async function fetchStripeOrder(env, orderId, options = {}) {
  const opts = options || {};
  const id = typeof orderId === "string" ? orderId.trim() : "";
  const isPi = isPaymentIntentId(id);
  const isSess = !isPi && isSessionId(id, { strict: Boolean(opts.strictSessionId) });
  if (!isPi && !isSess) {
    return { ok: false, kind: null, reason: "invalid_id", status: 0, order: null };
  }
  const kind = isPi ? "payment_intent" : "session";

  if (!env || !env.STRIPE_SECRET_KEY) {
    return { ok: false, kind, reason: "missing_key", status: 0, order: null };
  }

  const expandSpec = isPi
    ? opts.paymentIntentExpand !== undefined
      ? opts.paymentIntentExpand
      : opts.expand
    : opts.sessionExpand !== undefined
      ? opts.sessionExpand
      : opts.expand;
  const query = formatExpandQuery(expandSpec);
  const pathname = isPi
    ? `/payment_intents/${encodeURIComponent(id)}${query}`
    : `/checkout/sessions/${encodeURIComponent(id)}${query}`;

  const result = await stripeGetDetailed(env, pathname, { fetchImpl: opts.fetchImpl });
  if (!result.ok) {
    if (
      result.status === 404 ||
      result.status === 400 ||
      (result.status >= 200 && result.status < 300 && result.data && result.data.error)
    ) {
      return { ok: false, kind, reason: "not_found", status: result.status || 404, order: null };
    }
    return {
      ok: false,
      kind,
      reason: "stripe_error",
      status: result.status,
      errorCode: result.errorCode,
      order: null
    };
  }

  const obj = result.data;
  if (!obj || obj.error || obj.id !== id) {
    return { ok: false, kind, reason: "not_found", status: 404, order: null };
  }

  if (isPi) {
    const meta = obj.metadata && typeof obj.metadata === "object" ? obj.metadata : {};
    if (meta.yl_checkout_flow !== "express") {
      return { ok: false, kind, reason: "not_found", status: 404, order: null };
    }
    if (opts.requirePaidComplete && obj.status !== "succeeded") {
      return { ok: false, kind, reason: "not_found", status: 404, order: null };
    }
  } else if (opts.requirePaidComplete) {
    const paid = obj.payment_status === "paid" || obj.payment_status === "no_payment_required";
    if (!paid || obj.status !== "complete") {
      return { ok: false, kind, reason: "not_found", status: 404, order: null };
    }
  }

  return { ok: true, kind, reason: null, status: result.status, order: obj };
}

/**
 * POST form-encoded params to Stripe.
 *
 * @param {object} env             needs STRIPE_SECRET_KEY
 * @param {string} pathname        e.g. "/coupons"
 * @param {URLSearchParams|object} params
 * @param {string} [idempotencyKey] Stripe replays the original response for a
 *   repeated key, which is what makes a redelivered webhook safe to re-run.
 * @returns {Promise<object|null>} parsed body, or null when Stripe refused
 */
export async function stripePost(env, pathname, params, idempotencyKey) {
  const result = await stripePostDetailed(env, pathname, params, idempotencyKey);
  return result.ok ? result.data : null;
}

/**
 * POST form-encoded params to Stripe while preserving HTTP status and Stripe
 * error code so callers can distinguish client rejections (400/422) from
 * upstream outages (5xx/429/network failures).
 *
 * @param {object} env
 * @param {string} pathname
 * @param {URLSearchParams|object} params
 * @param {string} [idempotencyKey]
 * @returns {Promise<{ok: boolean, status: number, data: object|null, errorCode: string|null}>}
 */
export async function stripePostDetailed(env, pathname, params, idempotencyKey) {
  const body = params instanceof URLSearchParams ? params : new URLSearchParams(params);
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let res;
  try {
    res = await stripeFetch(env, pathname, {
      method: "POST",
      headers,
      body: body.toString()
    });
  } catch (err) {
    console.error(
      `stripe: POST ${pathname} network failure:`,
      err && err.message ? err.message : err
    );
    return { ok: false, status: 0, data: null, errorCode: "network_error" };
  }
  if (!res) return { ok: false, status: 0, data: null, errorCode: "no_response" };
  const parsed = await res.json().catch(() => null);
  if (!res.ok || (parsed && parsed.error)) {
    // Log Stripe's own reason server-side. Returning a bare null made every
    // refusal look identical in the Worker log ("Stripe refused the promotion
    // code") with nothing to act on. The message never reaches the browser:
    // callers answer their own generic copy.
    console.error(
      `stripe: POST ${pathname} refused (${res.status})`,
      parsed && parsed.error ? JSON.stringify(parsed.error).slice(0, 400) : "(no body)"
    );
    const errObj = parsed && parsed.error;
    const errorCode =
      (errObj && typeof errObj.code === "string" && errObj.code) ||
      (errObj && typeof errObj.type === "string" && errObj.type) ||
      null;
    return { ok: false, status: res.status, data: parsed, errorCode };
  }
  return { ok: true, status: res.status, data: parsed, errorCode: null };
}

/** DELETE a Stripe resource. Returns the parsed body on 2xx, or null on any failure. */
export async function stripeDelete(env, pathAndQuery) {
  let res;
  try {
    res = await stripeFetch(env, pathAndQuery, { method: "DELETE" });
  } catch (err) {
    console.error(
      `stripe: DELETE ${pathAndQuery} network failure:`,
      err && err.message ? err.message : err
    );
    return null;
  }
  if (!res || !res.ok) return null;
  try {
    return await res.json();
  } catch (err) {
    console.error(
      `stripe: DELETE ${pathAndQuery} invalid JSON:`,
      err && err.message ? err.message : err
    );
    return null;
  }
}

/**
 * Delete the ephemeral coupon a gift-card redemption minted.
 *
 * An abandoned checkout otherwise leaves a live `amount_off` coupon in the
 * Stripe account, usable by anyone who learns its id, for a balance the shopper
 * still holds. A coupon that is already gone (404) counts as deleted: this runs
 * from a webhook that must be safe to redeliver.
 *
 * @returns {Promise<boolean>} true when the coupon is definitely gone
 */
export async function deleteCoupon(env, couponId) {
  if (!couponId) return true;
  try {
    const res = await stripeFetch(env, `/coupons/${encodeURIComponent(couponId)}`, {
      method: "DELETE"
    });
    return Boolean(res && (res.ok || res.status === 404));
  } catch (err) {
    console.error(
      `stripe: DELETE /coupons/${couponId} network failure:`,
      err && err.message ? err.message : err
    );
    return false;
  }
}

/**
 * Deactivates an exhausted Stripe Promotion Code (e.g., after a single-use code
 * was redeemed via Express Checkout or stacked with a gift card, where Stripe
 * never incremented `times_redeemed`).
 */
export async function deactivatePromotionCode(env, promoId) {
  if (!promoId) return false;
  const updated = await stripePost(env, `/promotion_codes/${encodeURIComponent(promoId)}`, {
    active: "false"
  });
  return Boolean(updated && updated.active === false);
}

/**
 * Expire a Checkout Session that must not be paid.
 *
 * Used when the ledger refuses the hold after the session already exists: the
 * shopper must not be able to walk back to that tab and pay a total that was
 * discounted by money the card no longer has.
 */
export async function expireSession(env, sessionId) {
  if (!sessionId) return false;
  try {
    const res = await stripeFetch(
      env,
      `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      {
        method: "POST"
      }
    );
    return Boolean(res && res.ok);
  } catch (err) {
    console.error(
      `stripe: POST /checkout/sessions/${sessionId}/expire network failure:`,
      err && err.message ? err.message : err
    );
    return false;
  }
}

/**
 * Cancel a PaymentIntent that must not be paid (e.g., when an inventory or
 * gift-card hold fails after PaymentIntent creation in Express Checkout).
 * Treats an already-canceled PaymentIntent as canceled so retries and unwinds
 * remain idempotent.
 */
export async function cancelPaymentIntent(env, paymentIntentId) {
  if (!paymentIntentId) return false;
  let res;
  try {
    res = await stripeFetch(env, `/payment_intents/${encodeURIComponent(paymentIntentId)}/cancel`, {
      method: "POST"
    });
  } catch (err) {
    console.error(
      `stripe: POST /payment_intents/${paymentIntentId}/cancel network failure:`,
      err && err.message ? err.message : err
    );
    return false;
  }
  if (!res) return false;
  if (res.ok) return true;
  if (res.status === 400) {
    const body = await res.json().catch(() => null);
    const err = body && body.error;
    if (
      err &&
      err.code === "payment_intent_unexpected_state" &&
      ((err.payment_intent && err.payment_intent.status === "canceled") ||
        /already.*cancel/i.test(String(err.message || "")))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Commit a Stripe Tax calculation into a Tax Transaction once payment succeeds
 * (Express Checkout uses `/v1/tax/calculations` instead of Checkout Sessions).
 *
 * Returns `{ ok: true, transactionId }` on creation, `{ ok: true, alreadyRecorded: true }`
 * if Stripe reports the calculation was already converted, `{ ok: false, retryable: false }`
 * for non-retryable 4xx errors (e.g., expired calculation), and `{ ok: false, retryable: true }`
 * for 5xx/network failures so the webhook asks Stripe to retry.
 */
export async function createTaxTransactionFromCalculation(
  env,
  calculationId,
  reference,
  idempotencyKey
) {
  if (!calculationId) return { ok: false, retryable: false, reason: "missing_calculation_id" };
  const params = new URLSearchParams();
  params.append("calculation", String(calculationId));
  params.append("reference", String(reference || calculationId));
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey);
  let res;
  try {
    res = await stripeFetch(env, "/tax/transactions/create_from_calculation", {
      method: "POST",
      headers,
      body: params.toString()
    });
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      error: (err && err.message) || "network_error"
    };
  }
  if (!res) return { ok: false, retryable: true, error: "no_response" };
  const parsed = await res.json().catch(() => null);
  if (res.ok && parsed && parsed.id) {
    return { ok: true, transactionId: String(parsed.id) };
  }
  const errObj = parsed && parsed.error;
  const errCode = errObj && errObj.code ? String(errObj.code) : "";
  const errMsg = errObj && errObj.message ? String(errObj.message) : "";
  if (
    res.status === 400 &&
    (errCode === "tax_calculation_already_used" ||
      errCode === "tax_transaction_already_created" ||
      /already (been )?(used|created|recorded)/i.test(errMsg))
  ) {
    return { ok: true, alreadyRecorded: true };
  }
  if (res.status >= 400 && res.status < 500 && res.status !== 429) {
    console.error(
      `stripe: tax transaction refused (${res.status}) for ${calculationId}:`,
      errObj ? JSON.stringify(errObj).slice(0, 400) : "(no body)"
    );
    return { ok: false, retryable: false, status: res.status, code: errCode || null };
  }
  return {
    ok: false,
    retryable: true,
    status: res.status,
    error: errMsg || `stripe_${res.status}`
  };
}

/**
 * The Checkout Session behind a PaymentIntent. A charge carries no session
 * metadata, so this is how a refund finds what the gift card actually paid.
 *
 * THROWS when the lookup itself fails, and returns null only when Stripe
 * genuinely has no session for that intent. The difference matters: "no
 * session" is a final answer (an invoice or a dashboard charge, nothing to
 * restore), while a failed request must become a non-2xx so Stripe retries --
 * swallowing it silently loses a real refund.
 */
export async function findSessionByPaymentIntent(env, paymentIntentId) {
  if (!paymentIntentId) return null;
  const res = await stripeFetch(
    env,
    `/checkout/sessions?payment_intent=${encodeURIComponent(paymentIntentId)}&limit=1`
  );
  if (!res || !res.ok) {
    throw new Error(`Could not look up the checkout session for ${paymentIntentId}`);
  }
  const list = await res.json();
  return list && Array.isArray(list.data) && list.data.length ? list.data[0] : null;
}

/**
 * Mint a Stripe Promotion Code against an existing Coupon.
 *
 * This is the mechanism that makes a discount NOT shareable, and it is a
 * property of the Promotion Code, not of the Coupon behind it: one shared
 * coupon (10% off, or $5 off) can back thousands of codes, each with its own
 * `max_redemptions`, `expires_at` and restrictions
 * (https://docs.stripe.com/api/promotion_codes/object).
 *
 * The `code` string is deliberately NOT supplied -- Stripe generates one, so
 * two concurrent mints can never collide on a string we chose. `expiresAt` is
 * epoch SECONDS, as Stripe expects.
 *
 * @param {object} env needs STRIPE_SECRET_KEY
 * @param {{couponId: string, maxRedemptions?: number, expiresAt?: number,
 *          firstTimeTransaction?: boolean, minimumAmountCents?: number,
 *          metadata?: object}} options
 * @param {string} [idempotencyKey] Stripe replays the original response for a
 *   repeated key, so a retried cron tick or a redelivered webhook re-uses the
 *   SAME code instead of minting a second one.
 * @returns {Promise<{id: string, code: string, expiresAt: number|null}|null>}
 *   null when Stripe refused (including a missing or deleted coupon).
 */
export async function createPromotionCode(env, options, idempotencyKey) {
  const opts = options || {};
  if (!opts.couponId) return null;
  const params = new URLSearchParams();
  // Stripe API 2026-06-24.dahlia takes the coupon nested under `promotion`;
  // the flat `coupon` parameter this used to send is refused outright
  // ("Received unknown parameter: coupon"), which silently broke every
  // welcome, birthday and loyalty code on 2026-09-02.
  params.append("promotion[type]", "coupon");
  params.append("promotion[coupon]", String(opts.couponId));
  if (opts.maxRedemptions !== null) {
    params.append("max_redemptions", String(Math.max(1, Number(opts.maxRedemptions) || 1)));
  }
  if (Number.isFinite(Number(opts.expiresAt)) && Number(opts.expiresAt) > 0) {
    params.append("expires_at", String(Math.round(Number(opts.expiresAt))));
  }
  if (opts.firstTimeTransaction) {
    params.append("restrictions[first_time_transaction]", "true");
  }
  if (Number.isFinite(Number(opts.minimumAmountCents)) && Number(opts.minimumAmountCents) > 0) {
    params.append("restrictions[minimum_amount]", String(Math.round(opts.minimumAmountCents)));
    params.append("restrictions[minimum_amount_currency]", "usd");
  }
  for (const [key, value] of Object.entries(opts.metadata || {})) {
    // Metadata is world-readable in the Stripe Dashboard and shows up in
    // exports: hashes and ids only, never the customer's address.
    params.append(`metadata[${key}]`, String(value).slice(0, 500));
  }
  const created = await stripePost(env, "/promotion_codes", params, idempotencyKey);
  if (!created || typeof created.code !== "string") return null;
  return {
    id: String(created.id),
    code: created.code,
    expiresAt: Number.isFinite(Number(created.expires_at)) ? Number(created.expires_at) : null
  };
}

/**
 * The address the buyer typed into Checkout.
 *
 * Lives here rather than in one route because three of them need the SAME
 * answer: the webhook writes it onto the retention signal, the ship notice
 * mails it, and the owner's order copy prints it. Checkout fills
 * `customer_details.email` for every session; `customer_email` is the older
 * spelling and is still set when the session was created with one.
 *
 * @returns {string|null} the trimmed address, or null when there is none
 */
export function buyerEmailOf(session) {
  const source = session || {};
  const email = (source.customer_details && source.customer_details.email) || source.customer_email;
  return typeof email === "string" && email.trim() ? email.trim() : null;
}

/**
 * Collect unique, trimmed Stripe Promotion Code IDs from a Checkout Session
 * (or Express PaymentIntent) in deterministic priority order:
 *   1. `session.metadata.promo_id`
 *   2. `session.discounts`
 *   3. `session.total_details.breakdown.discounts`
 *
 * Lives here alongside `buyerEmailOf` so referral attribution and webhook
 * reward settlement read the exact same discount fields.
 *
 * @param {object|null|undefined} session
 * @returns {string[]}
 */
export function extractSessionPromoIds(session) {
  const s = session || {};
  const ids = new Set();
  const meta = s.metadata || {};
  if (!s.recovered_from && typeof meta.promo_id === "string" && meta.promo_id.trim()) {
    ids.add(meta.promo_id.trim());
  }
  const collect = (list) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      const d = (entry && entry.discount) || entry;
      const pc = d && d.promotion_code;
      if (typeof pc === "string" && pc.trim()) ids.add(pc.trim());
      else if (pc && typeof pc.id === "string" && pc.id.trim()) ids.add(pc.id.trim());
    }
  };
  collect(s.discounts);
  collect(s.total_details && s.total_details.breakdown && s.total_details.breakdown.discounts);
  return Array.from(ids);
}

/**
 * Resolve Stripe Promotion Code IDs applied to a Checkout Session (or Express
 * PaymentIntent), falling back to a single expanded Checkout Session fetch
 * when manual promotion codes entered inside Stripe Checkout are not expanded
 * on the webhook payload.
 *
 * Logs a warning and returns `[]` if the Stripe expansion request returns null
 * or throws, so webhook processing never fails on a lookup error.
 *
 * @param {object} env
 * @param {object|null|undefined} session
 * @returns {Promise<string[]>}
 */
export async function resolveSessionPromoIds(env, session) {
  const direct = extractSessionPromoIds(session);
  if (direct.length > 0) return direct;
  if (
    env &&
    env.STRIPE_SECRET_KEY &&
    session &&
    typeof session.id === "string" &&
    session.id.startsWith("cs_") &&
    Number(session.total_details && session.total_details.amount_discount) > 0
  ) {
    try {
      const expanded = await stripeGet(
        env,
        `/checkout/sessions/${encodeURIComponent(session.id)}?expand[]=discounts&expand[]=total_details.breakdown`
      );
      if (expanded) return extractSessionPromoIds(expanded);
      console.warn(
        "stripe: could not expand manual promo on session (empty response):",
        session.id
      );
    } catch (err) {
      console.warn("stripe: could not expand manual promo on session:", err && err.message);
    }
  }
  return [];
}

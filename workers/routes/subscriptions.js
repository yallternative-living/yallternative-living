/**
 * @fileoverview Stripe Subscribe-and-Save Checkout, orders subscription list,
 * and Stripe Billing Portal session routes.
 */

import { ClientError, clientIp, json, readJson, resolveSiteOrigin } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { findOwnedCustomerId, listSubscriptionsByEmailHash } from "../state/subscriptions.js";
import { hashEmail } from "../state/retention.js";
import { availableCounts } from "../state/inventory.js";
import { stripePost } from "./stripe.js";
import { resolveOrdersSessionEmail } from "./orders-session.js";
import { retentionConfig } from "./retention-emails.js";
import {
  SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT,
  SUBSCRIBE_INTERVALS,
  computeSubscriptionUnitCents,
  findVariantOption,
  isSubscribableProduct,
  loadCatalog
} from "../checkout-internals.js";

export const SUBSCRIBE_CHECKOUT_RATE_LIMIT = { limit: 10, period: 60 };
const MAX_SUB_QTY = 10;

function readBearerToken(request) {
  const h = String(request.headers.get("Authorization") || "").trim();
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : "";
}

async function requireOrdersSessionEmail(request, env) {
  const token = readBearerToken(request);
  const cfg = retentionConfig(env);
  if (!token || !cfg || !cfg.signingSecret) return null;
  return resolveOrdersSessionEmail(env, cfg, token);
}

export async function handleSubscribeCheckout(request, env, origin, ctx) {
  const lim = await checkRateLimit(env, `subscribe:${clientIp(request)}`, {
    ...SUBSCRIBE_CHECKOUT_RATE_LIMIT,
    failOpen: true
  });
  if (!lim.success) {
    return json({ error: "Too many checkout attempts. Please wait a moment." }, 429, origin, env);
  }
  const body = await readJson(request, "Invalid subscription request.");
  const productId = String((body && body.productId) || "").trim();
  const variantLabel = String((body && body.variantLabel) || "").trim();
  const intervalKey = String((body && body.intervalKey) || "every-30-days").trim();
  const qty = Math.max(1, Math.min(MAX_SUB_QTY, parseInt(body && body.qty, 10) || 1));

  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  if (!spec) throw new ClientError("Invalid delivery cadence.", 400);

  const catalog = await loadCatalog(env, ctx);
  const product = ((catalog && catalog.products) || []).find((p) => p && p.id === productId);
  if (!product || !isSubscribableProduct(product)) {
    throw new ClientError("This item is not eligible for Subscribe & Save.", 400);
  }

  let opt = null;
  if (
    Array.isArray(product.variants && product.variants.options) &&
    product.variants.options.length
  ) {
    opt = variantLabel ? findVariantOption(product, variantLabel) : product.variants.options[0];
    if (!opt || opt.soldOut || opt.inStock === false || opt.stock === 0) {
      throw new ClientError("Selected option is out of stock.", 409, { errorCode: "sold_out" });
    }
  }

  let liveStock = typeof product.stock === "number" ? product.stock : null;
  if (env.STATE_DB) {
    await ensureSchema(env.STATE_DB);
    const counts = await availableCounts(env.STATE_DB, [productId]).catch(() => null);
    if (counts && typeof counts.get === "function" && typeof counts.get(productId) === "number") {
      liveStock = counts.get(productId);
    }
  }
  if (typeof opt?.stock === "number") {
    liveStock = liveStock === null ? opt.stock : Math.min(liveStock, opt.stock);
  }
  if (liveStock !== null && (liveStock <= 0 || qty > liveStock)) {
    throw new ClientError("Not enough small-batch stock left to start that subscription.", 409, {
      errorCode: "sold_out"
    });
  }

  const basePrice = Number(product.price) || 0;
  const delta = opt && typeof opt.priceDelta === "number" ? opt.priceDelta : 0;
  const chosenLabel = opt ? String(opt.label || "") : "";
  const unitCents = computeSubscriptionUnitCents(
    basePrice,
    delta,
    SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT
  );
  const siteOrigin = resolveSiteOrigin(env);
  const params = new URLSearchParams();
  params.append("mode", "subscription");
  params.append("line_items[0][price_data][currency]", "usd");
  params.append(
    "line_items[0][price_data][product_data][name]",
    `${product.name || productId}${chosenLabel ? ` (${chosenLabel})` : ""} — ${spec.label}`
  );
  params.append("line_items[0][price_data][unit_amount]", String(unitCents));
  params.append("line_items[0][price_data][recurring][interval]", spec.interval);
  params.append("line_items[0][price_data][recurring][interval_count]", String(spec.intervalCount));
  params.append("line_items[0][quantity]", String(qty));
  params.append("shipping_address_collection[allowed_countries][0]", "US");
  const subMeta = {
    yl_product_id: productId,
    yl_product_name: String(product.name || productId),
    yl_variant_label: chosenLabel,
    yl_interval_key: intervalKey,
    yl_quantity: String(qty),
    yl_unit_amount_cents: String(unitCents),
    yl_discount_percent: String(SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT)
  };
  for (const [k, v] of Object.entries(subMeta)) {
    params.append(`metadata[${k}]`, v);
    params.append(`subscription_data[metadata][${k}]`, v);
  }
  params.append(
    "success_url",
    `${siteOrigin}/thank-you.html?session_id={CHECKOUT_SESSION_ID}&subscription=1`
  );
  params.append("cancel_url", `${siteOrigin}/products/${encodeURIComponent(productId)}.html`);
  if (body && body.locale === "es") params.append("locale", "es-419");

  const session = await stripePost(env, "/checkout/sessions", params);
  if (!session || !session.url) {
    return json({ error: "Could not start subscription checkout." }, 502, origin, env);
  }
  return json({ ok: true, url: session.url }, 200, origin, env);
}

export async function handleOrdersSubscriptionsGet(request, env, origin) {
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return json({ error: "Unauthorized" }, 401, origin, env);
  if (!env.STATE_DB)
    return json({ ok: true, subscriptions: [], canOpenBillingPortal: false }, 200, origin, env);
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const subscriptions = await listSubscriptionsByEmailHash(env.STATE_DB, emailHash, 25);
  return json(
    { ok: true, subscriptions, canOpenBillingPortal: subscriptions.length > 0 },
    200,
    origin,
    env
  );
}

export async function handleOrdersBillingPortal(request, env, origin) {
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return json({ error: "Unauthorized" }, 401, origin, env);
  if (!env.STATE_DB) return json({ error: "STATE_DB unavailable" }, 503, origin, env);
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const customerId = await findOwnedCustomerId(env.STATE_DB, emailHash);
  if (!customerId) {
    return json({ error: "No active subscription billing profile found." }, 404, origin, env);
  }
  const siteOrigin = resolveSiteOrigin(env);
  const params = new URLSearchParams();
  params.append("customer", customerId);
  params.append("return_url", `${siteOrigin}/orders.html`);
  const portal = await stripePost(env, "/billing_portal/sessions", params);
  if (!portal || !portal.url) {
    return json({ error: "Could not open billing portal." }, 502, origin, env);
  }
  return json({ ok: true, url: portal.url }, 200, origin, env);
}

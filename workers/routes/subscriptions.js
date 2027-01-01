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
import { availabilityForCheckout, reserveForCheckout } from "./inventory.js";
import { unitFor } from "../state/stock-units.js";
import { expireSession, stripePost } from "./stripe.js";
import { resolveOrdersSessionEmail } from "./orders-session.js";
import { retentionConfig } from "./retention-emails.js";
import {
  CUSTOM_BOX_ID,
  GIFT_CARD_ID,
  SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT,
  SUBSCRIBE_INTERVALS,
  computeSubscriptionUnitCents,
  findEntry,
  findVariantOption,
  isSubscribableProduct,
  loadCatalog,
  resolveBundlePriceDollars,
  resolveCustomBoxCents,
  resolveFreeShippingThresholdCents
} from "../checkout-internals.js";

export const SUBSCRIBE_CHECKOUT_RATE_LIMIT = { limit: 10, period: 60 };
const MAX_SUB_QTY = 10;
const FLAT_SHIPPING_CENTS = 1000;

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

function appendLineItem(params, idx, item) {
  params.append(`line_items[${idx}][price_data][currency]`, "usd");
  params.append(`line_items[${idx}][price_data][product_data][name]`, item.name);
  params.append(`line_items[${idx}][price_data][unit_amount]`, String(item.unitCents));
  if (item.recurring) {
    params.append(`line_items[${idx}][price_data][recurring][interval]`, item.recurring.interval);
    params.append(
      `line_items[${idx}][price_data][recurring][interval_count]`,
      String(item.recurring.intervalCount)
    );
  }
  if (item.productId) {
    params.append(
      `line_items[${idx}][price_data][product_data][metadata][yl_product_id]`,
      item.productId
    );
  }
  if (item.variantLabel) {
    params.append(
      `line_items[${idx}][price_data][product_data][metadata][yl_variant]`,
      item.variantLabel
    );
  }
  if (item.kind) {
    params.append(`line_items[${idx}][price_data][product_data][metadata][yl_kind]`, item.kind);
  }
  params.append(`line_items[${idx}][quantity]`, String(item.qty));
}

function addHold(holdsByKey, key, name, qty, lineId, label) {
  const prev = holdsByKey.get(key);
  if (prev) prev.qty += qty;
  else holdsByKey.set(key, { productId: key, name, qty, lineId, ...(label ? { label } : {}) });
}

async function handleMixedCartSubscribeCheckout(body, env, origin, ctx) {
  const rawItems = body.items;
  if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 50) {
    throw new ClientError("Invalid cart items.", 400);
  }
  if (body.pickup === true || body.pickupMarket || body.pickup_market) {
    throw new ClientError(
      "Subscriptions ship directly and cannot be combined with local market pickup.",
      400
    );
  }
  if (rawItems.some((it) => it && String(it.id) === GIFT_CARD_ID)) {
    throw new ClientError(
      "Gift cards cannot be combined with Subscribe & Save. Please check out gift cards separately.",
      400
    );
  }
  const intervalKey = String(
    body.subscribeInterval || body.subscribe_interval || body.intervalKey || "every-30-days"
  ).trim();
  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  if (!spec) throw new ClientError("Invalid delivery cadence.", 400);

  if (!rawItems.some((it) => it && it.subscribe === true)) {
    throw new ClientError("Select at least one Subscribe & Save item.", 400);
  }

  const catalog = await loadCatalog(env, ctx);
  const liveCounts = await availabilityForCheckout(env, catalog);
  const holdsByKey = new Map();
  const stockCaps = new Map();
  const stripeLines = [];
  const subItems = [];
  const metaItems = [];
  let physicalSubtotalCents = 0;

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || !raw.id) {
      throw new ClientError("Invalid cart item.", 400);
    }
    const id = String(raw.id).trim();
    const qty = Math.max(1, Math.min(MAX_SUB_QTY, parseInt(raw.qty, 10) || 1));
    const isSub = raw.subscribe === true;
    const variantLabel = String(raw.variant || raw.variantLabel || "").trim();

    if (id === CUSTOM_BOX_ID) {
      if (isSub) {
        throw new ClientError("Custom boxes are not eligible for Subscribe & Save.", 400);
      }
      const boxIds = Array.isArray(raw.boxProductIds) ? raw.boxProductIds.map(String) : [];
      const boxCents = resolveCustomBoxCents(catalog, boxIds, liveCounts, raw.bundleVariants);
      if (!(boxCents > 0)) {
        throw new ClientError("Custom box contents are unavailable.", 400);
      }
      stripeLines.push({
        name: `Build-Your-Own Box (${boxIds.length} items)`,
        unitCents: boxCents,
        qty,
        productId: CUSTOM_BOX_ID,
        kind: "custom-box"
      });
      metaItems.push({
        id: CUSTOM_BOX_ID,
        n: "Build-Your-Own Box",
        q: qty,
        a: boxCents,
        v: "",
        k: "custom-box"
      });
      physicalSubtotalCents += boxCents * qty;
      continue;
    }

    const entry = findEntry(catalog, id);
    if (!entry) throw new ClientError("Unknown item in cart.", 400);

    const isBundle = Boolean(
      entry.kind === "bundle" || Array.isArray(entry.items) || id.startsWith("bundle-")
    );
    if (isBundle) {
      if (isSub) {
        throw new ClientError("Bundles are not eligible for Subscribe & Save.", 400);
      }
      const dollars = resolveBundlePriceDollars(catalog, entry, raw.bundleVariants);
      const unitCents = Math.max(50, Math.round((Number(dollars) || 0) * 100));
      const bName = String(entry.name || id);
      stripeLines.push({ name: bName, unitCents, qty, productId: id, kind: "bundle" });
      metaItems.push({ id, n: bName.slice(0, 80), q: qty, a: unitCents, v: "", k: "bundle" });
      physicalSubtotalCents += unitCents * qty;
      continue;
    }

    const product = entry;
    if (product.isGiftCard || product.category === "gift-cards") {
      throw new ClientError(
        "Subscriptions cannot be combined with gift cards in the same checkout.",
        400
      );
    }
    if (product.comingSoon || product.inStock === false) {
      throw new ClientError("An item in your cart is currently unavailable.", 409, {
        errorCode: "sold_out"
      });
    }
    if (isSub && !isSubscribableProduct(product)) {
      throw new ClientError("This item is not eligible for Subscribe & Save.", 400);
    }

    let opt = null;
    if (Array.isArray(product.variants?.options) && product.variants.options.length) {
      opt = variantLabel ? findVariantOption(product, variantLabel) : product.variants.options[0];
      if (!opt || opt.soldOut || opt.inStock === false || opt.stock === 0) {
        throw new ClientError("Selected option is out of stock.", 409, { errorCode: "sold_out" });
      }
    }

    const chosenLabel = opt ? String(opt.label || "") : "";
    const stockUnit = unitFor(product, chosenLabel);
    const stockKey = (stockUnit && stockUnit.id) || product.id;
    let avail = typeof product.stock === "number" ? product.stock : null;
    if (liveCounts && typeof liveCounts.get === "function") {
      if (typeof liveCounts.get(stockKey) === "number") avail = liveCounts.get(stockKey);
      else if (typeof liveCounts.get(product.id) === "number") avail = liveCounts.get(product.id);
    }
    if (typeof opt?.stock === "number") {
      avail = avail === null ? opt.stock : Math.min(avail, opt.stock);
    }
    if (avail !== null) {
      stockCaps.set(stockKey, avail);
      addHold(
        holdsByKey,
        stockKey,
        String(product.name || product.id),
        qty,
        product.id,
        chosenLabel
      );
    }

    const basePrice = Number(product.price) || 0;
    const delta = opt && typeof opt.priceDelta === "number" ? opt.priceDelta : 0;
    const unitCents = isSub
      ? computeSubscriptionUnitCents(basePrice, delta, SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT)
      : Math.max(50, Math.round(Math.max(0, basePrice + delta) * 100));
    const displayName = `${product.name || product.id}${chosenLabel ? ` (${chosenLabel})` : ""}${
      isSub ? ` — ${spec.label}` : ""
    }`;

    stripeLines.push({
      name: displayName,
      unitCents,
      qty,
      productId: product.id,
      variantLabel: chosenLabel,
      kind: isSub ? "subscription" : "product",
      recurring: isSub ? spec : null
    });
    metaItems.push({
      id: product.id,
      n: String(product.name || product.id).slice(0, 80),
      q: qty,
      a: unitCents,
      v: chosenLabel.slice(0, 60),
      k: isSub ? "subscription" : "product"
    });
    if (isSub) {
      subItems.push({
        id: product.id,
        name: String(product.name || product.id),
        variant: chosenLabel,
        qty,
        unitCents
      });
    }
    physicalSubtotalCents += unitCents * qty;
  }

  for (const [stockKey, hold] of holdsByKey.entries()) {
    const cap = stockCaps.get(stockKey);
    if (cap !== undefined && (cap <= 0 || hold.qty > cap)) {
      throw new ClientError("Not enough small-batch stock left to start that subscription.", 409, {
        errorCode: "sold_out"
      });
    }
  }

  const freeShipThresholdCents = resolveFreeShippingThresholdCents(catalog);
  if (
    physicalSubtotalCents > 0 &&
    !(freeShipThresholdCents > 0 && physicalSubtotalCents >= freeShipThresholdCents)
  ) {
    stripeLines.push({
      name: "Flat-rate tracked shipping",
      unitCents: FLAT_SHIPPING_CENTS,
      qty: 1,
      kind: "shipping"
    });
  }

  const siteOrigin = resolveSiteOrigin(env);
  const params = new URLSearchParams();
  params.append("mode", "subscription");
  stripeLines.forEach((li, idx) => appendLineItem(params, idx, li));
  params.append("shipping_address_collection[allowed_countries][0]", "US");

  const firstSub = subItems[0];
  const recurringTotalCents = subItems.reduce((s, it) => s + it.unitCents * it.qty, 0);
  const summaryName =
    subItems.length === 1 ? firstSub.name : `${firstSub.name} + ${subItems.length - 1} more`;
  const compactSubItems = JSON.stringify(
    subItems.map((s) => ({ id: s.id, q: s.qty, ...(s.variant ? { v: s.variant } : {}) }))
  );
  const compactAllItems = JSON.stringify(metaItems);

  const subMeta = {
    yl_product_id: firstSub.id,
    yl_product_name: summaryName.slice(0, 200),
    yl_variant_label: firstSub.variant,
    yl_interval_key: intervalKey,
    yl_quantity: String(
      subItems.length === 1 ? firstSub.qty : subItems.reduce((s, i) => s + i.qty, 0)
    ),
    yl_unit_amount_cents: String(subItems.length === 1 ? firstSub.unitCents : recurringTotalCents),
    yl_discount_percent: String(SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT),
    yl_mixed_cart: "1"
  };
  if (compactSubItems.length <= 490) subMeta.yl_subscribe_items = compactSubItems;
  for (const [k, v] of Object.entries(subMeta)) {
    params.append(`metadata[${k}]`, v);
    params.append(`subscription_data[metadata][${k}]`, v);
  }
  if (compactAllItems.length <= 490) {
    params.append("metadata[yl_items]", compactAllItems);
  }
  params.append(
    "success_url",
    `${siteOrigin}/thank-you.html?session_id={CHECKOUT_SESSION_ID}&subscription=1`
  );
  params.append("cancel_url", `${siteOrigin}/shop.html`);
  if (body.locale === "es") params.append("locale", "es-419");

  const session = await stripePost(env, "/checkout/sessions", params);
  if (!session || !session.url) {
    return json({ error: "Could not start subscription checkout." }, 502, origin, env);
  }

  const holds = Array.from(holdsByKey.values());
  if (env.STATE_DB && holds.length && session.id) {
    const res = await reserveForCheckout(env, session.id, holds);
    if (!res.ok) {
      await expireSession(env, session.id).catch(() => {});
      throw new ClientError("Not enough small-batch stock left to start that subscription.", 409, {
        errorCode: "sold_out"
      });
    }
  }

  return json({ ok: true, url: session.url, sessionId: session.id }, 200, origin, env);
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
  if (Array.isArray(body && body.items)) {
    return handleMixedCartSubscribeCheckout(body, env, origin, ctx);
  }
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

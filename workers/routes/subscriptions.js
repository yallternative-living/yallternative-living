/**
 * @fileoverview Stripe Subscribe-and-Save Checkout, orders subscription list,
 * and Stripe Billing Portal session routes.
 */

import { ClientError, clientIp, json, readJson, resolveSiteOrigin } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import {
  findOwnedCustomerId,
  getOwnedSubscription,
  listSubscriptionsByEmailHash,
  toPublicSubscription,
  updateSubscriptionStatus
} from "../state/subscriptions.js";
import { hashEmail } from "../state/retention.js";
import { availableCounts } from "../state/inventory.js";
import { availabilityForCheckout, holdsFromAllocation, reserveForCheckout } from "./inventory.js";
import { expireSession, stripeGet, stripePost } from "./stripe.js";
import { resolveOrdersSessionEmail } from "./orders-session.js";
import { retentionConfig } from "./retention-emails.js";
import {
  CUSTOM_BOX_ID,
  GIFT_CARD_ID,
  STRIPE_MIN_CHARGE_CENTS,
  SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT,
  SUBSCRIBE_INTERVALS,
  allocateStock,
  assertBundleMembersAvailable,
  bundleMapOf,
  computeSubscriptionUnitCents,
  findEntry,
  findVariantOption,
  isSubscribableProduct,
  loadCatalog,
  productMapOf,
  resolveBundlePriceDollars,
  resolveBundleVariantChoices,
  resolveCustomBoxCents,
  resolveFreeShippingThresholdCents,
  unavailableDetails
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
  const productMap = productMapOf(catalog);
  const bundleMap = bundleMapOf(catalog);
  const allocationItems = [];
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
      allocationItems.push({
        id: CUSTOM_BOX_ID,
        qty,
        boxProductIds: boxIds,
        bundleVariants: raw.bundleVariants
      });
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
      entry.kind === "bundle" ||
      Array.isArray(entry.items) ||
      id.startsWith("bundle-") ||
      (!productMap.has(id) && bundleMap.has(entry.id))
    );
    if (isBundle) {
      if (isSub) {
        throw new ClientError("Bundles are not eligible for Subscribe & Save.", 400);
      }
      if (entry.comingSoon) {
        throw new ClientError(`Not available yet: ${entry.name || id}`, 400, {
          ...unavailableDetails({ id, reason: "coming_soon" }),
          errorCode: "item_coming_soon",
          errorParams: { item: String(entry.name || id) }
        });
      }
      if (entry.inStock === false) {
        throw new ClientError(`Sold out: ${entry.name || id}`, 400, {
          ...unavailableDetails({ id, reason: "sold_out" }),
          errorCode: "item_sold_out",
          errorParams: { item: String(entry.name || id) }
        });
      }
      assertBundleMembersAvailable(catalog, entry, id, liveCounts);
      const bundleChoices = resolveBundleVariantChoices(catalog, entry, raw.bundleVariants, id);
      const dollars = resolveBundlePriceDollars(catalog, entry, bundleChoices);
      if (dollars === null || !Number.isFinite(dollars) || !(dollars > 0)) {
        throw new ClientError(`Product not purchasable: ${id}`, 400, {
          errorCode: "product_not_purchasable",
          errorParams: { item: String(id) }
        });
      }
      const unitCents = Math.round(dollars * 100);
      if (unitCents < STRIPE_MIN_CHARGE_CENTS) {
        throw new ClientError(`Product not purchasable: ${id}`, 400, {
          errorCode: "product_not_purchasable",
          errorParams: { item: String(entry.name || id) }
        });
      }
      const bName = String(entry.name || id);
      const canonicalBundleVariants = bundleChoices.length
        ? Object.fromEntries(bundleChoices.map((c) => [c.productId, c.label]))
        : raw.bundleVariants;
      allocationItems.push({ id, qty, bundleVariants: canonicalBundleVariants });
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
    allocationItems.push({
      id: product.id,
      qty,
      ...(chosenLabel ? { variant: chosenLabel } : {})
    });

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

  const allocation = allocateStock(allocationItems, catalog, liveCounts);
  for (let i = 0; i < allocationItems.length; i++) {
    if (allocation[i].qty < allocationItems[i].qty) {
      throw new ClientError("Not enough small-batch stock left to start that subscription.", 409, {
        errorCode: "sold_out"
      });
    }
  }
  const holds = holdsFromAllocation(allocationItems, allocation, CUSTOM_BOX_ID);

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

const SUB_ID_RE = /^sub_[A-Za-z0-9_]{4,200}$/;

function addMonthsUtc(ms, months) {
  const d = new Date(ms);
  const targetMonth = d.getUTCMonth() + months;
  const next = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      targetMonth,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds()
    )
  );
  const expectedMonth = ((targetMonth % 12) + 12) % 12;
  if (next.getUTCMonth() !== expectedMonth) next.setUTCDate(0);
  return next.getTime();
}

async function requireOwnedActiveSubscription(request, env, origin, subscriptionId) {
  const email = await requireOrdersSessionEmail(request, env);
  if (!email) return { response: json({ error: "Unauthorized" }, 401, origin, env) };
  if (!env.STATE_DB) return { response: json({ error: "STATE_DB unavailable" }, 503, origin, env) };
  const id = String(subscriptionId || "").trim();
  if (!SUB_ID_RE.test(id)) {
    return { response: json({ error: "Subscription not found." }, 404, origin, env) };
  }
  await ensureSchema(env.STATE_DB);
  const emailHash = await hashEmail(email);
  const sub = await getOwnedSubscription(env.STATE_DB, id, emailHash);
  if (!sub) return { response: json({ error: "Subscription not found." }, 404, origin, env) };
  if (sub.status !== "active" || sub.cancelAtPeriodEnd) {
    return {
      response: json({ error: "Only active subscriptions can be updated." }, 409, origin, env)
    };
  }
  return { sub };
}

export async function handleOrdersSubscriptionSkip(request, env, origin, subscriptionId) {
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const spec = SUBSCRIBE_INTERVALS[sub.intervalKey] || SUBSCRIBE_INTERVALS["every-30-days"];
  let baseMs = Number(sub.currentPeriodEnd) || 0;
  if (!baseMs) {
    const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
    const resumesAt =
      live && live.pause_collection && Number(live.pause_collection.resumes_at) > 0
        ? Number(live.pause_collection.resumes_at) * 1000
        : 0;
    const periodEnd =
      live && Number(live.current_period_end) > 0 ? Number(live.current_period_end) * 1000 : 0;
    baseMs = Math.max(resumesAt, periodEnd, Date.now());
  }
  const nextRenewalMs = addMonthsUtc(baseMs, spec.intervalCount);
  const resumesAtSec = Math.floor(nextRenewalMs / 1000);
  const params = new URLSearchParams();
  params.append("pause_collection[behavior]", "void");
  params.append("pause_collection[resumes_at]", String(resumesAtSec));
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not skip the next shipment right now." }, 502, origin, env);
  }
  const persistedMs =
    (updated.pause_collection && Number(updated.pause_collection.resumes_at) > 0
      ? Number(updated.pause_collection.resumes_at) * 1000
      : null) || nextRenewalMs;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    currentPeriodEnd: persistedMs
  });
  return json(
    { ok: true, subscription: toPublicSubscription({ ...sub, currentPeriodEnd: persistedMs }) },
    200,
    origin,
    env
  );
}

export async function handleOrdersSubscriptionCadence(request, env, origin, subscriptionId) {
  const owned = await requireOwnedActiveSubscription(request, env, origin, subscriptionId);
  if (owned.response) return owned.response;
  const { sub } = owned;
  const body = await readJson(request, "Invalid cadence update request.");
  const intervalKey = String((body && body.intervalKey) || "").trim();
  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  if (!spec) throw new ClientError("Invalid delivery cadence.", 400);
  if (sub.intervalKey === intervalKey) {
    return json({ ok: true, subscription: toPublicSubscription(sub) }, 200, origin, env);
  }
  const live = await stripeGet(env, `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`);
  const items = live && live.items && Array.isArray(live.items.data) ? live.items.data : [];
  if (!live || !items.length) {
    return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
  }
  const params = new URLSearchParams();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemId = item && item.id ? String(item.id).trim() : "";
    const productId =
      item && item.price
        ? typeof item.price.product === "string"
          ? item.price.product.trim()
          : String((item.price.product && item.price.product.id) || "").trim()
        : "";
    const currency =
      (item &&
        item.price &&
        typeof item.price.currency === "string" &&
        item.price.currency.trim().toLowerCase()) ||
      "usd";
    const rawUnitAmount = item && item.price ? item.price.unit_amount : undefined;
    const hasLiveUnitAmount = rawUnitAmount !== undefined && rawUnitAmount !== null;
    const unitAmount = hasLiveUnitAmount
      ? Number(rawUnitAmount)
      : items.length === 1
        ? Number(sub.unitAmountCents)
        : 0;
    if (!itemId || !productId || !Number.isFinite(unitAmount) || unitAmount <= 0) {
      return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
    }
    params.append(`items[${i}][id]`, itemId);
    params.append(`items[${i}][price_data][currency]`, currency);
    params.append(`items[${i}][price_data][product]`, productId);
    params.append(`items[${i}][price_data][unit_amount]`, String(Math.round(unitAmount)));
    params.append(`items[${i}][price_data][recurring][interval]`, spec.interval);
    params.append(`items[${i}][price_data][recurring][interval_count]`, String(spec.intervalCount));
  }
  params.append("proration_behavior", "none");
  params.append("metadata[yl_interval_key]", intervalKey);
  const updated = await stripePost(
    env,
    `/subscriptions/${encodeURIComponent(sub.subscriptionId)}`,
    params
  );
  if (!updated || !updated.id) {
    return json({ error: "Could not update delivery cadence right now." }, 502, origin, env);
  }
  const resumesAtMs =
    updated.pause_collection && Number(updated.pause_collection.resumes_at) > 0
      ? Number(updated.pause_collection.resumes_at) * 1000
      : null;
  const periodEndMs =
    Number(updated.current_period_end) > 0 ? Number(updated.current_period_end) * 1000 : null;
  const persistedMs =
    (resumesAtMs && (!periodEndMs || resumesAtMs > periodEndMs) ? resumesAtMs : periodEndMs) ||
    sub.currentPeriodEnd;
  await updateSubscriptionStatus(env.STATE_DB, sub.subscriptionId, {
    intervalKey,
    ...(persistedMs ? { currentPeriodEnd: persistedMs } : {})
  });
  return json(
    {
      ok: true,
      subscription: toPublicSubscription({
        ...sub,
        intervalKey,
        currentPeriodEnd: persistedMs
      })
    },
    200,
    origin,
    env
  );
}

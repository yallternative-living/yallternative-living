/**
 * @fileoverview Read-only access to the site's own JSON data from inside the
 * Worker, for the code that is NOT on the money path.
 *
 * `workers/checkout.js` has its own `loadCatalog`/`loadEvents` pair and keeps
 * it: that path validates prices and must not gain a dependency on anything
 * outside itself. This module is the same fetch-and-cache pattern for the
 * retention layer, which needs two things checkout does not:
 *
 *   - `assets/data/products.json` for a product's display name, category and
 *     `usageGuide`, so the day-4 "how to use your …" email is written from the
 *     same single source of truth the product page renders from (AGENTS.md §2).
 *   - `assets/data/content.json` for `site.loyaltyPointsPerDollar`, so the
 *     points a customer earns are the number the CMS shows them on the product
 *     card -- not a constant in a Worker nobody can edit.
 *
 * Everything degrades: a failed fetch returns an empty index or the documented
 * default rather than throwing, because a missing catalogue must not stop a
 * webhook from crediting points or recording an order.
 */

import { easternToday, ticketEntriesOf } from "./tickets.js";
import { fetchCachedSiteResponse, responseServedAt } from "./site-fetch.js";
import { resolveSiteOrigin } from "../routes/http.js";

/** Used when content.json is unreachable or has no value. Matches storefront-utils.js. */
export const DEFAULT_POINTS_PER_DOLLAR = 1;
export const DEFAULT_LOYALTY_POINTS_NAME = "Alt-Points";
export const DEFAULT_LOYALTY_POINTS_SINGULAR = "Alt-Point";
export const DEFAULT_LOYALTY_BADGE_EMOJI = "★";

export async function loadSiteJson(env, ctx, pathname) {
  const origin = resolveSiteOrigin(env);
  const res = await fetchCachedSiteResponse(`${origin}${pathname}`, ctx);
  if (!res || !res.ok) return null;
  return res.json();
}

/**
 * loadSiteJson, plus when the site served the copy (see responseServedAt in
 * site-fetch.js). Falls back to `Date.now()` when there is no usable Date
 * header, which keeps the inventory reseed guard strictly forward-moving.
 */
async function loadSiteJsonWithAge(env, ctx, pathname) {
  const origin = resolveSiteOrigin(env);
  const res = await fetchCachedSiteResponse(`${origin}${pathname}`, ctx);
  if (!res || !res.ok) return { data: null, fetchedAt: null };
  const served = responseServedAt(res);
  return { data: await res.json(), fetchedAt: served !== null ? served : Date.now() };
}

/**
 * `{ id -> { id, name, category, usageGuide } }` for every product AND bundle.
 * Bundles are included because a bundle line item is what a shopper actually
 * bought; it just has no usage guide of its own.
 *
 * The Map carries a non-enumerable `fetchedAt` -- when the site served this
 * catalogue (see responseServedAt in site-fetch.js) -- for callers that seed
 * the inventory ledger from it. Non-enumerable so nothing that iterates or
 * serialises the index sees it.
 *
 * @returns {Promise<Map<string, object>>} empty when the catalogue is unreachable
 */
export async function loadProductIndex(env, ctx) {
  const index = new Map();
  const [productsRes, eventsRes] = await Promise.allSettled([
    loadSiteJsonWithAge(env, ctx, "/assets/data/products.json"),
    loadSiteJsonWithAge(env, ctx, "/assets/data/events.json")
  ]);
  if (productsRes.status !== "fulfilled") {
    console.warn(
      "site-data: products.json is unreachable:",
      productsRes.reason && productsRes.reason.message
    );
    return index;
  }
  const { data: catalog, fetchedAt } = productsRes.value;
  if (!catalog) return index;
  Object.defineProperty(index, "fetchedAt", {
    value: fetchedAt,
    enumerable: false,
    configurable: true,
    writable: true
  });
  for (const list of [catalog.products, catalog.bundles]) {
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry.id !== "string") continue;
      index.set(entry.id, {
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : entry.id,
        category: typeof entry.category === "string" ? entry.category : "",
        price: Number.isFinite(Number(entry.price)) ? Number(entry.price) : null,
        usageGuide:
          entry.usageGuide && typeof entry.usageGuide === "object" ? entry.usageGuide : null,
        // Availability, carried verbatim (including `undefined`, which for
        // `stock` means "not counted" and is NOT the same as zero) so the
        // restock-alert and low-stock jobs read the same three fields the
        // product card does. See variantStockLevel() and isVariantInStock() in
        // routes/restock.js.
        stock: entry.stock,
        inStock: entry.inStock,
        comingSoon: entry.comingSoon,
        // The options and their own counts, where the owner counts sizes
        // separately (workers/state/stock-units.js reads exactly this shape):
        // the ledger seeds a row per option from it, and the register's SKUs
        // resolve to one.
        variants:
          entry.variants && Array.isArray(entry.variants.options)
            ? {
                options: entry.variants.options
                  .filter((o) => o && typeof o.label === "string")
                  .map((o) => ({
                    label: o.label,
                    stock: o.stock,
                    soldOut: o.soldOut === true,
                    priceDelta: Number(o.priceDelta) || 0,
                    squareSku: typeof o.squareSku === "string" ? o.squareSku.trim() : ""
                  }))
              }
            : null,
        // The register's names for this entry (workers/state/square-sync.js
        // resolveSku): Square SKUs that mean this product when they are not
        // simply its id. The CMS field "Square SKUs"; empty for most products.
        squareSkus: Array.isArray(entry.squareSkus)
          ? entry.squareSkus.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim())
          : [],
        // A bundle's members, so a bundle rung up at the register counts its
        // parts down the way allocateStock does online. Empty for a product.
        productIds: Array.isArray(entry.productIds)
          ? entry.productIds.filter((id) => typeof id === "string")
          : []
      });
    }
  }
  /* Workshop tickets sold on the site (workers/state/tickets.js), the same
     entries workers/checkout.js loadCatalog adds, so /api/inventory syncs and
     reports them with the products. Without the calendar this index must not
     be synced into the ledger at all -- ticketsUnavailable tells
     routes/inventory.js so (see the note in tickets.js). */
  let events = null;
  let eventsFetchedAt = null;
  if (eventsRes.status === "fulfilled") {
    ({ data: events, fetchedAt: eventsFetchedAt } = eventsRes.value);
  } else {
    console.warn(
      "site-data: events.json is unreachable:",
      eventsRes.reason && eventsRes.reason.message
    );
  }
  if (!events || typeof events !== "object") {
    Object.defineProperty(index, "ticketsUnavailable", {
      value: true,
      enumerable: false,
      configurable: true
    });
    return index;
  }
  for (const ticket of ticketEntriesOf(events, easternToday())) {
    if (index.has(ticket.id)) continue;
    index.set(ticket.id, {
      id: ticket.id,
      name: ticket.name,
      category: ticket.category,
      price: Number.isFinite(Number(ticket.price)) ? Number(ticket.price) : null,
      usageGuide: null,
      stock: ticket.stock,
      inStock: undefined,
      comingSoon: undefined,
      squareSkus: [],
      productIds: [],
      isTicket: true,
      workshopId: ticket.workshopId,
      // Judged by events.json's own fetch time in the ledger, not
      // products.json's (workers/state/inventory.js syncInventory).
      ...(Number.isFinite(eventsFetchedAt) ? { fetchedAt: eventsFetchedAt } : {})
    });
  }
  return index;
}

/**
 * `site` from content.json, or `{}`.
 *
 * @returns {Promise<object>}
 */
export async function loadSiteSettings(env, ctx) {
  let content;
  try {
    content = await loadSiteJson(env, ctx, "/assets/data/content.json");
  } catch (err) {
    console.warn("site-data: content.json is unreachable:", err && err.message);
    return {};
  }
  return (content && content.site && typeof content.site === "object" && content.site) || {};
}

/** `site.automations` from content.json, or `{}`. */
export function automationsOf(site) {
  const a = site && site.automations;
  return a && typeof a === "object" ? a : {};
}

/**
 * Normalizes CMS loyalty settings into a consistent contract matching
 * `getLoyaltyConfig()` in `assets/js/storefront-utils.js`.
 *
 * Accepts either a raw `site` object from `content.json` (`enableLoyaltyPoints`,
 * `loyaltyPointsName`, `loyaltyPointsSingular`, `loyaltyPointsPerDollar`,
 * `loyaltyBadgeEmoji`) or an already-normalized config object.
 *
 * @param {object} [site]
 * @returns {{enabled: boolean, name: string, singular: string, rate: number, emoji: string}}
 */
function cleanLoyaltyLabel(raw) {
  if (typeof raw !== "string") return "";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : raw[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

export function normalizeLoyaltyConfig(site) {
  const s = site && typeof site === "object" ? site : {};
  const rawName =
    typeof s.loyaltyPointsName === "string"
      ? s.loyaltyPointsName
      : typeof s.name === "string"
        ? s.name
        : "";
  const rawSingular =
    typeof s.loyaltyPointsSingular === "string"
      ? s.loyaltyPointsSingular
      : typeof s.singular === "string"
        ? s.singular
        : "";
  const rawEmoji =
    typeof s.loyaltyBadgeEmoji === "string"
      ? s.loyaltyBadgeEmoji
      : typeof s.emoji === "string"
        ? s.emoji
        : "";
  const rawRate = s.loyaltyPointsPerDollar !== undefined ? s.loyaltyPointsPerDollar : s.rate;
  const parsedRate = Number(rawRate);
  const rawEnabled = s.enableLoyaltyPoints !== undefined ? s.enableLoyaltyPoints : s.enabled;

  return {
    enabled: rawEnabled !== false,
    name: cleanLoyaltyLabel(rawName) || DEFAULT_LOYALTY_POINTS_NAME,
    singular: cleanLoyaltyLabel(rawSingular) || DEFAULT_LOYALTY_POINTS_SINGULAR,
    rate: Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : DEFAULT_POINTS_PER_DOLLAR,
    emoji: cleanLoyaltyLabel(rawEmoji) || DEFAULT_LOYALTY_BADGE_EMOJI
  };
}

/**
 * Loads and normalizes the loyalty configuration from `content.json`.
 *
 * @returns {Promise<{enabled: boolean, name: string, singular: string, rate: number, emoji: string}>}
 */
export async function loadLoyaltyConfig(env, ctx) {
  return normalizeLoyaltyConfig(await loadSiteSettings(env, ctx));
}

/**
 * Points awarded per whole dollar spent. Reads `site.loyaltyPointsPerDollar`
 * (the CMS field at admin/config.yml, the same one the product-card badge and
 * the cart drawer read) and falls back to 1.
 *
 * A zero or negative value is treated as "not configured" rather than "award
 * nothing", matching how assets/js/cart.js reads the same field.
 */
export async function loadPointsPerDollar(env, ctx) {
  const loyalty = await loadLoyaltyConfig(env, ctx);
  return loyalty.rate;
}

/**
 * The market calendar, `{ upcoming: [], past: [] }`.
 *
 * Read from `assets/data/events.json` -- the JSON in `assets/data/` is the
 * single source of truth (AGENTS.md §2) and `assets/js/events-data.js` is the
 * generated wrap of it, so the Worker reads the source rather than parsing a
 * `window.YL_EVENTS = …` assignment out of a script file.
 *
 * `workers/checkout.js` has its own `loadEvents` and keeps it, for the same
 * reason it keeps its own `loadCatalog`: the money path does not take a
 * dependency on this module. The difference that matters here is the failure
 * mode -- checkout THROWS on an unreachable calendar (a pickup order must not
 * be silently taxed at the wrong address), while this returns an empty
 * calendar, because a cron job that cannot read the calendar should send
 * nothing rather than blow up the rest of the tick.
 *
 * @returns {Promise<{upcoming: object[], past: object[]}>}
 */
export async function loadEvents(env, ctx) {
  const empty = { upcoming: [], workshops: [], past: [] };
  let data;
  try {
    data = await loadSiteJson(env, ctx, "/assets/data/events.json");
  } catch (err) {
    console.warn("site-data: events.json is unreachable:", err && err.message);
    return empty;
  }
  if (!data || typeof data !== "object") return empty;
  return {
    upcoming: Array.isArray(data.upcoming) ? data.upcoming : [],
    workshops: Array.isArray(data.workshops) ? data.workshops : [],
    past: Array.isArray(data.past) ? data.past : []
  };
}

/**
 * `{ reviewId -> { id, productId } }` loaded from `assets/data/site-reviews.json`.
 * Returns `null` (not an empty Map) when the site JSON is unreachable or malformed
 * so callers like `/api/reviews/helpfulness` can fail closed with 503 rather than
 * rejecting every valid review or accepting unknown ids.
 *
 * @returns {Promise<Map<string, {id: string, productId: string}>|null>}
 */
export async function loadReviewIndex(env, ctx) {
  let data;
  try {
    data = await loadSiteJson(env, ctx, "/assets/data/site-reviews.json");
  } catch (err) {
    console.warn("site-data: site-reviews.json is unreachable:", err && err.message);
    return null;
  }
  if (!data || !Array.isArray(data.reviews)) return null;
  const index = new Map();
  for (const entry of data.reviews) {
    if (!entry || typeof entry.id !== "string") continue;
    const id = entry.id.trim();
    if (!id) continue;
    const productId =
      typeof entry.productId === "string" ? entry.productId.trim().toLowerCase() : "";
    index.set(id, { id, productId });
  }
  return index;
}

let cachedPreferenceCopy = null;
let cachedPreferenceOrigin = "";

export function resetPreferenceCopyCache() {
  cachedPreferenceCopy = null;
  cachedPreferenceOrigin = "";
}

/**
 * Loads bilingual `/api/unsubscribe` preference-center copy from static JSON
 * (`assets/data/email-preference-copy.json`) and caches the parsed object in
 * isolate memory on top of `loadSiteJson`'s edge cache.
 *
 * Returns `null` on fetch/parse failure without caching the error so callers
 * can fall back to the compact inline English dictionary cleanly.
 *
 * @returns {Promise<{en: object, es?: object}|null>}
 */
export async function loadPreferenceCopy(env, ctx) {
  const origin = resolveSiteOrigin(env || {});
  if (cachedPreferenceCopy && cachedPreferenceOrigin === origin) {
    return cachedPreferenceCopy;
  }
  let data;
  try {
    data = await loadSiteJson(env || {}, ctx, "/assets/data/email-preference-copy.json");
  } catch (err) {
    console.warn("site-data: email-preference-copy.json is unreachable:", err && err.message);
    return null;
  }
  if (!data || typeof data !== "object" || !data.en || typeof data.en !== "object") {
    return null;
  }
  cachedPreferenceCopy = data;
  cachedPreferenceOrigin = origin;
  return data;
}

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
 *     `usageGuide`, so the day-2 "how to use your …" email is written from the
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
import { fetchSiteFile } from "./site-fetch.js";

/** Used when content.json is unreachable or has no value. Matches cart.js. */
export const DEFAULT_POINTS_PER_DOLLAR = 1;

async function loadSiteJson(env, ctx, pathname) {
  const origin = (env && env.SITE_ORIGIN) || "https://yallternativeliving.com";
  const url = `${origin}${pathname}`;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = typeof Request === "function" ? new Request(url) : url;
  let res = cache ? await cache.match(cacheKey) : null;
  if (!res) {
    res = await fetchSiteFile(url);
    if (res && res.ok && ctx && cache) {
      const toCache = new Response(res.clone().body, res);
      toCache.headers.set("Cache-Control", "max-age=300");
      ctx.waitUntil(cache.put(cacheKey, toCache));
    }
  }
  if (!res || !res.ok) return null;
  return res.json();
}

/**
 * When the site served this copy, in the site's own clock -- Netlify's Date
 * header survives the edge cache, so a cache hit still reports the ORIGIN
 * fetch. The inventory ledger refuses a reseed from a catalogue older than
 * the last owner correction (workers/state/inventory.js syncInventory), and
 * that refusal only works if every caller reports the catalogue's real age:
 * stamping "now" on a 300-second-old cached copy is how a sale got erased
 * once already (red team, 2026-09-09) and how this module's readers could
 * have erased one again (red team, 2026-09-10). Falls back to `now` when
 * there is no usable header, which keeps the guard strictly forward-moving.
 */
function servedAt(res, now = Date.now()) {
  const header =
    res && res.headers && typeof res.headers.get === "function" ? res.headers.get("date") : null;
  const served = Date.parse(header || "");
  return Number.isFinite(served) ? served : now;
}

/** loadSiteJson, plus when the site served the copy (see servedAt). */
async function loadSiteJsonWithAge(env, ctx, pathname) {
  const origin = (env && env.SITE_ORIGIN) || "https://yallternativeliving.com";
  const url = `${origin}${pathname}`;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = typeof Request === "function" ? new Request(url) : url;
  let res = cache ? await cache.match(cacheKey) : null;
  if (!res) {
    res = await fetchSiteFile(url);
    if (res && res.ok && ctx && cache) {
      const toCache = new Response(res.clone().body, res);
      toCache.headers.set("Cache-Control", "max-age=300");
      ctx.waitUntil(cache.put(cacheKey, toCache));
    }
  }
  if (!res || !res.ok) return { data: null, fetchedAt: null };
  return { data: await res.json(), fetchedAt: servedAt(res) };
}

/**
 * `{ id -> { id, name, category, usageGuide } }` for every product AND bundle.
 * Bundles are included because a bundle line item is what a shopper actually
 * bought; it just has no usage guide of its own.
 *
 * The Map carries a non-enumerable `fetchedAt` -- when the site served this
 * catalogue (see servedAt) -- for callers that seed the inventory ledger from
 * it. Non-enumerable so nothing that iterates or serialises the index sees it.
 *
 * @returns {Promise<Map<string, object>>} empty when the catalogue is unreachable
 */
export async function loadProductIndex(env, ctx) {
  const index = new Map();
  let catalog = null;
  let fetchedAt = null;
  try {
    ({ data: catalog, fetchedAt } = await loadSiteJsonWithAge(
      env,
      ctx,
      "/assets/data/products.json"
    ));
  } catch (err) {
    console.warn("site-data: products.json is unreachable:", err && err.message);
    return index;
  }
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
        usageGuide:
          entry.usageGuide && typeof entry.usageGuide === "object" ? entry.usageGuide : null,
        // Availability, carried verbatim (including `undefined`, which for
        // `stock` means "not counted" and is NOT the same as zero) so the
        // restock-alert and low-stock jobs read the same three fields the
        // product card does. See isInStock() in routes/restock.js.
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
  try {
    ({ data: events, fetchedAt: eventsFetchedAt } = await loadSiteJsonWithAge(
      env,
      ctx,
      "/assets/data/events.json"
    ));
  } catch (err) {
    console.warn("site-data: events.json is unreachable:", err && err.message);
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
      usageGuide: null,
      stock: ticket.stock,
      inStock: undefined,
      comingSoon: undefined,
      squareSkus: [],
      productIds: [],
      isTicket: true,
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
  let content = null;
  try {
    content = await loadSiteJson(env, ctx, "/assets/data/content.json");
  } catch (err) {
    console.warn("site-data: content.json is unreachable:", err && err.message);
    return {};
  }
  return (content && content.site && typeof content.site === "object" && content.site) || {};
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
  const site = await loadSiteSettings(env, ctx);
  const rate = Number(site.loyaltyPointsPerDollar);
  return Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_POINTS_PER_DOLLAR;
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
  const empty = { upcoming: [], past: [] };
  let data = null;
  try {
    data = await loadSiteJson(env, ctx, "/assets/data/events.json");
  } catch (err) {
    console.warn("site-data: events.json is unreachable:", err && err.message);
    return empty;
  }
  if (!data || typeof data !== "object") return empty;
  return {
    upcoming: Array.isArray(data.upcoming) ? data.upcoming : [],
    past: Array.isArray(data.past) ? data.past : []
  };
}

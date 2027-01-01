/**
 * @fileoverview Shared product catalog and events fetchers for Cloudflare
 * Workers (`yallternative-checkout` and `yallternative-storefront-api`).
 *
 * Extracted from `workers/checkout-internals.js` so `yallternative-storefront-api`
 * and public routes (`product-questions.js`, `quiz-routine.js`, `live-feeds.js`)
 * fetch and validate catalog data identically to `workers/checkout.js` without
 * pulling Stripe or checkout pricing code into the storefront API bundle.
 */

import { easternToday, ticketEntriesOf } from "./state/tickets.js";
import { fetchCachedSiteResponse, responseServedAt } from "./state/site-fetch.js";

// Bake active sales into a freshly loaded catalog, mirroring
// scripts/build-site-data.js's "Process Products" step (and qa-check.js's
// copy of it -- change one, change all three). The shop pages render prices
// from the generated, sale-adjusted catalog, so the raw products.json this
// Worker fetches must get the same transform before any price is validated
// against it: without this, a live category sale displays one price on the
// site and charges another at checkout. Bundle math is unaffected on
// purpose -- resolveBundlePriceDollars() prefers originalPrice (the
// pre-sale price), exactly like main.js's bundlesHTML(), so bundle
// discounts don't stack with a sale on either side.
export function applySales(catalog) {
  const salesByCategory = {};
  for (const s of Array.isArray(catalog.sales) ? catalog.sales : []) {
    if (s && s.category) salesByCategory[s.category] = s;
  }
  for (const p of Array.isArray(catalog.products) ? catalog.products : []) {
    if (p.sale && p.sale.price) {
      p.originalPrice = p.price;
      p.price = p.sale.price;
    } else if (salesByCategory[p.category] && typeof p.price === "number") {
      const catSale = salesByCategory[p.category];
      p.originalPrice = p.price;
      p.price = Math.round(p.price * (1 - catSale.percentOff / 100) * 100) / 100;
      p.sale = { label: catSale.label };
    }
  }
  return catalog;
}

// Same fetch+cache treatment for the market calendar. Only needed when a
// pickup order has to be taxed at the market rather than the buyer's home
// address, so failures here are non-fatal -- see resolvePickupAddress.
export async function loadEvents(env, ctx) {
  const res = await fetchCachedSiteResponse(`${env.SITE_ORIGIN}/assets/data/events.json`, ctx);
  if (!res || !res.ok) throw new Error("Could not load events");
  const events = await res.json();
  // When the site served it (see loadCatalog): ticket rows in the inventory
  // ledger are seeded from this file, guarded by this time.
  const served = responseServedAt(res);
  if (events && typeof events === "object" && served !== null) {
    Object.defineProperty(events, "fetchedAt", {
      value: served,
      enumerable: false,
      configurable: true
    });
  }
  return events;
}

// Fetch + cache the canonical catalog from the deployed site so prices here
// always match assets/data/products.json (the single source of truth).
export async function loadCatalog(env, ctx) {
  const [res, eventsResult] = await Promise.all([
    fetchCachedSiteResponse(`${env.SITE_ORIGIN}/assets/data/products.json`, ctx),
    loadEvents(env, ctx)
      .then((data) => ({ ok: true, data }))
      .catch((err) => ({ ok: false, err }))
  ]);
  if (!res || !res.ok) throw new Error("Could not load product catalog");
  const catalog = applySales(await res.json());
  /* When the site served this copy, in the site's own clock (the origin Date
     header survives the edge cache, so a cache hit still reports the ORIGIN
     fetch). The inventory ledger uses it to refuse a reseed from a catalog
     older than the last owner correction. Non-enumerable: nothing that
     serialises or fingerprints the catalog should see it. */
  const served = responseServedAt(res);
  Object.defineProperty(catalog, "fetchedAt", {
    value: served !== null ? served : Date.now(),
    enumerable: false,
    configurable: true,
    writable: true
  });
  /* Workshop tickets sold on the site are catalogue entries too, built from
     events.json's "Workshops & classes" list (workers/state/tickets.js), so
     pricing, the sold-out refusals and the inventory ledger treat a ticket
     exactly like a tracked product. Added after applySales on purpose: a
     category sale never touches a ticket, which is priced as the CMS says on
     the card. When the calendar cannot be read, no ticket can be sold (its
     line is refused as unknown) and the catalogue is flagged so
     availabilityForCheckout does not sync a ticket-less list into the ledger
     -- that would mark every ticket row untracked and erase the sales. */
  if (!Array.isArray(catalog.products)) catalog.products = [];
  if (eventsResult.ok) {
    const events = eventsResult.data;
    Object.defineProperty(catalog, "events", {
      value: events,
      enumerable: false,
      configurable: true
    });
    Object.defineProperty(catalog, "ticketsUnavailable", {
      value: false,
      enumerable: false,
      configurable: true
    });
    const eventsFetchedAt = events && events.fetchedAt;
    /* Each ticket carries the fetch time of events.json, where its spots
       come from, so the ledger's reseed guard judges it by that file and
       the products by theirs (workers/state/inventory.js syncInventory). */
    const ticketEntries = ticketEntriesOf(events, easternToday()).map((t) =>
      Number.isFinite(eventsFetchedAt) ? { ...t, fetchedAt: eventsFetchedAt } : t
    );
    catalog.products = catalog.products.concat(ticketEntries);
  } else {
    console.warn(
      "checkout: events.json unreachable, no tickets on sale:",
      eventsResult.err && eventsResult.err.message
    );
    Object.defineProperty(catalog, "events", {
      value: null,
      enumerable: false,
      configurable: true
    });
    Object.defineProperty(catalog, "ticketsUnavailable", {
      value: true,
      enumerable: false,
      configurable: true
    });
  }
  return catalog;
}

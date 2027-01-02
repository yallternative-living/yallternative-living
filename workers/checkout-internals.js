/**
 * @fileoverview Internal pricing, catalog, pickup, gift, and routing helpers
 * shared by `workers/checkout.js` and Node unit tests.
 *
 * Keeping these helpers out of the `workers/checkout.js` entry-point export
 * surface lets Cloudflare Wrangler / esbuild mangle internal symbols and
 * tree-shake test-only helpers (such as `resolveFreeGiftThresholdCents`) out
 * of the production Worker bundle while keeping `workers/checkout.js` limited
 * to its Wrangler-required exports (`default`, `GiftCardLedger`,
 * `RateLimitCounter`).
 */

import { ClientError, stripControlChars } from "./routes/http.js";
import { stripeFetch } from "./routes/stripe.js";
import { alertOwner } from "./routes/alerts.js";
import { pickupLabelFor } from "./routes/stripe-webhook.js";
import { easternToday, ticketEntriesOf } from "./state/tickets.js";
import { fetchCachedSiteResponse, responseServedAt } from "./state/site-fetch.js";
import {
  findVariantOption,
  normalizeVariantLabel,
  productStock,
  unitFor
} from "./state/stock-units.js";

export { pickupLabelFor, findVariantOption, normalizeVariantLabel };

export const MAX_QTY_PER_ITEM = 99;

export const GIFT_CARD_ID = "yallternative-gift-card";
export const GIFT_CARD_MIN = 10;
export const GIFT_CARD_MAX = 500;

export const SUBSCRIBE_ELIGIBLE_CATEGORIES = new Set(["salves", "soaks", "body", "ritual"]);
export const SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT = 10;
export const SUBSCRIBE_INTERVALS = Object.freeze({
  "every-30-days": { interval: "month", intervalCount: 1, label: "Every 30 days" },
  "every-60-days": { interval: "month", intervalCount: 2, label: "Every 60 days" },
  "every-90-days": { interval: "month", intervalCount: 3, label: "Every 90 days" }
});

export function addUtcMonths(baseMs, months) {
  const ms = Number(baseMs);
  const count = Number(months);
  if (!Number.isFinite(ms) || ms <= 0 || !Number.isFinite(count) || count <= 0) return null;
  const d = new Date(ms);
  const targetMonth = d.getUTCMonth() + Math.round(count);
  const day = d.getUTCDate();
  const res = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      targetMonth,
      1,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds()
    )
  );
  const lastDay = new Date(Date.UTC(res.getUTCFullYear(), res.getUTCMonth() + 1, 0)).getUTCDate();
  res.setUTCDate(Math.min(day, lastDay));
  return res.getTime();
}

export function extractSubscriptionSummary(session) {
  const md = (session && session.metadata) || {};
  const rawKey = String(md.yl_interval_key || "").trim();
  const intervalKey = Object.hasOwn(SUBSCRIBE_INTERVALS, rawKey) ? rawKey : "every-30-days";
  const spec = SUBSCRIBE_INTERVALS[intervalKey];
  const rawPct = Number(md.yl_discount_percent);
  const discountPercent =
    Number.isFinite(rawPct) && rawPct >= 0 && rawPct <= 50
      ? Math.round(rawPct)
      : SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT;
  const subObj =
    session && session.subscription && typeof session.subscription === "object"
      ? session.subscription
      : null;
  const periodEndSec = Number(subObj && subObj.current_period_end);
  let nextRenewalMs =
    Number.isFinite(periodEndSec) && periodEndSec > 0 ? periodEndSec * 1000 : null;
  if (!nextRenewalMs) {
    const createdSec = Number(session && session.created);
    const baseMs = Number.isFinite(createdSec) && createdSec > 0 ? createdSec * 1000 : Date.now();
    nextRenewalMs = addUtcMonths(baseMs, spec.intervalCount);
  }
  return {
    intervalKey,
    cadenceLabel: spec.label,
    discountPercent,
    nextRenewalMs,
    nextRenewalAt: nextRenewalMs ? new Date(nextRenewalMs).toISOString() : null
  };
}

export function isSubscribableProduct(p) {
  return Boolean(
    p &&
    p.id &&
    p.id !== GIFT_CARD_ID &&
    !p.comingSoon &&
    p.inStock !== false &&
    SUBSCRIBE_ELIGIBLE_CATEGORIES.has(String(p.category || "").toLowerCase())
  );
}

export function computeSubscriptionUnitCents(
  basePrice,
  variantDelta = 0,
  discountPercent = SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT
) {
  const baseCents = Math.max(
    0,
    Math.round(((Number(basePrice) || 0) + (Number(variantDelta) || 0)) * 100)
  );
  const pct = Math.max(0, Math.min(50, Number(discountPercent) || 0));
  return Math.max(50, Math.round(baseCents * (1 - pct / 100)));
}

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
function applySales(catalog) {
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
  /* When the site served this copy, in the site's own clock (Netlify's Date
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

/**
 * Decide whether to send automatic_tax on this Checkout Session.
 *
 * Default is "auto": ask Stripe whether Tax is actually ready
 * (GET /v1/tax/settings -> status "active" means the account has the
 * required info to calculate), and turn tax on the moment it is. That means
 * Savanna finishing her registration in the Stripe Dashboard is the whole
 * switch -- no code change, no redeploy, nobody to notify. It also handles
 * test vs. live correctly for free, since Tax settings are per-mode and the
 * answer follows whichever key this Worker is using.
 *
 * Why not simply always send automatic_tax and let Stripe sort it out:
 * calling it while Tax is still `pending` makes Stripe reject the entire
 * Checkout Session, so an unconditional version breaks every purchase until
 * the paperwork is done. Hence the probe.
 *
 * Env override (`STRIPE_TAX_ENABLED`):
 *   unset / "auto"  -> probe Stripe (default)
 *   "true"          -> force on, skip the probe
 *   "false" / "off" -> force off; kill switch if tax ever needs stopping
 *                      faster than a Dashboard change can be made
 *
 * Anything unrecognised falls back to "auto" rather than guessing.
 *
 * The probe is cached for an hour and keyed per site+mode, so this is not a
 * per-checkout API call. Any failure -- network, bad key, unexpected shape
 * -- resolves to false, which is the safe direction: an order that should
 * have charged tax is a bookkeeping problem, an order Stripe refuses to
 * create is a lost sale.
 */
export async function isTaxEnabled(env, ctx) {
  const override = String(env.STRIPE_TAX_ENABLED || "auto").toLowerCase();
  if (override === "true") return true;
  if (override === "false" || override === "off") return false;

  const mode = String(env.STRIPE_SECRET_KEY || "").includes("_live_") ? "live" : "test";
  const cache = typeof caches !== "undefined" ? caches.default : null;
  // Synthetic key: never contains the API key, only site + mode.
  const cacheKey = new Request(`${env.SITE_ORIGIN}/__internal/tax-status?mode=${mode}`);

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try {
        const cached = await hit.json();
        return Boolean(cached.active);
      } catch (e) {
        // Fall through and re-probe on an unreadable cache entry.
      }
    }
  }

  let active = false;
  // Did we actually get a definitive answer from Stripe? A probe that never
  // reached a good response (network error, non-2xx, unparseable body) leaves
  // this false. We still fail open -- active stays false, so the order is
  // created without tax -- but a *failed* probe must not be cached like a
  // genuine "tax is off" result. Otherwise one transient Stripe blip would
  // pin every SC order to untaxed for the full hour-long cache window.
  let probeSucceeded = false;
  let probeFailure = "";
  try {
    const res = await stripeFetch(env, "/tax/settings");
    if (res.ok) {
      const settings = await res.json();
      active = settings && settings.status === "active";
      probeSucceeded = true;
    } else {
      probeFailure = `Stripe answered HTTP ${res.status || "?"}`;
    }
  } catch (e) {
    active = false;
    probeFailure = (e && e.message) || "network error";
  }

  if (!probeSucceeded) {
    // Failing open is the right call for the shopper, but it is invisible to
    // the shop: every order created while the probe is down is untaxed and
    // nothing else says so. One alert per six hours, not per checkout.
    alertOwner(env, ctx, {
      key: "tax-probe",
      subject: "Sales-tax check failed -- orders are being created WITHOUT tax",
      details: {
        cause: probeFailure,
        mode,
        "what happens":
          "checkout keeps working; Stripe Tax is left off until the check succeeds again",
        "what to check":
          "Stripe Dashboard -> Tax -> Settings, and that STRIPE_SECRET_KEY has Tax Settings read"
      }
    });
  }

  if (cache && ctx) {
    // Cache a real result for the full hour; cache a failed probe for only
    // 60s so we re-probe soon instead of serving stale "no tax" for an hour.
    const maxAge = probeSucceeded ? 3600 : 60;
    const toCache = new Response(JSON.stringify({ active }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `max-age=${maxAge}`
      }
    });
    ctx.waitUntil(cache.put(cacheKey, toCache));
  }
  return active;
}

/**
 * Work out where a pickup order is actually delivered, for tax purposes.
 *
 * South Carolina (like most states) sources sales tax to the point of
 * delivery, and for a market pickup that's the market -- not wherever the
 * buyer happens to live. Counties add 1-3% on top of the 6% state rate, so
 * rating a Landrum pickup at a Charleston home address is simply the wrong
 * number.
 *
 * The market label arrives from the client, so it's re-derived from
 * events.json here rather than trusted -- same rule as prices. A caller who
 * invents a label, or picks a market with no ZIP recorded, gets null back
 * and the checkout quietly falls back to collecting a shipping address,
 * which is the pre-existing behaviour. Returning null is always safe.
 *
 * Stripe needs country + state + 5-digit ZIP to resolve a US jurisdiction;
 * the state is read off the tail of the "City, ST" location string, since
 * markets aren't always in SC (past events include Flat Rock, NC).
 */
const DEFAULT_PICKUP_CUTOFF_HOUR = 18;

function easternOffsetForDate(dateObj) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      timeZoneName: "shortOffset"
    }).formatToParts(dateObj);
    const tzPart = parts.find((p) => p.type === "timeZoneName");
    const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(tzPart ? tzPart.value : "");
    if (!m) return null;
    return `${m[1]}${m[2].padStart(2, "0")}:${m[3] || "00"}`;
  } catch {
    return null;
  }
}

function extractEventIsoDay(rawDate) {
  const str = typeof rawDate === "string" ? rawDate.trim() : "";
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(str);
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  if (mo < 1 || mo > 12 || day < 1) return "";
  const maxDay =
    mo === 2 ? (y % 4 || (!(y % 100) && y % 400) ? 28 : 29) : 30 + ((mo + (mo > 7 ? 1 : 0)) & 1);
  if (day > maxDay) return "";
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function parseStartClockForCutoff(label) {
  const text = String(label || "");
  const m =
    /(?:^|[^\d:])(?:\b(?:12\s*)?(noon|midnight)\b|(\d{1,2})(?::([0-5]\d))?(?!\d)\s*(?:([ap])\.?\s?m(?![a-z])\.?|([ap])(?![a-z])|(?:\s*(?:-|–|—|to)\s*\d{1,2}(?::[0-5]\d)?\s*([ap])\.?\s?m?)))/i.exec(
      text
    );
  if (!m) return { hour: 9, minute: 0 };
  if (m[1]) return { hour: m[1].toLowerCase() === "noon" ? 12 : 0, minute: 0 };
  const h = parseInt(m[2], 10);
  const min = m[3] ? parseInt(m[3], 10) : 0;
  const mer = (m[4] || m[5] || m[6] || "").toLowerCase();
  if (!mer || h < 1 || h > 12) return { hour: 9, minute: 0 };
  return { hour: (h % 12) + (mer === "p" ? 12 : 0), minute: min };
}

function easternWallTimeMs(isoDay, hour, minute = 0) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!parts) return NaN;
  const y = Number(parts[1]);
  const m = Number(parts[2]);
  const d = Number(parts[3]);
  const offset = easternOffsetForDate(new Date(Date.UTC(y, m - 1, d, 12))) || "-05:00";
  return Date.parse(
    `${isoDay}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00${offset}`
  );
}

/**
 * Returns the Eastern-time pre-market pickup cutoff timestamp in ms, anchored
 * to `evt.date` (the first day for multi-day events), or `null` for dateless
 * standing markets.
 */
export function pickupCutoffMs(evt) {
  const day = extractEventIsoDay(evt && evt.date);
  if (!day) return null;
  const rawHours = evt && evt.pickupCutoffHours;
  if (
    rawHours !== undefined &&
    rawHours !== null &&
    rawHours !== "" &&
    typeof rawHours !== "boolean"
  ) {
    const hrs = Number(rawHours);
    if (Number.isFinite(hrs) && hrs >= 0) {
      let startMs;
      if (/T\d{2}:\d{2}/.test(String(evt.date))) {
        startMs = Date.parse(evt.date);
      } else {
        const clk = parseStartClockForCutoff(evt && evt.dateLabel);
        startMs = easternWallTimeMs(day, clk.hour, clk.minute);
      }
      if (Number.isFinite(startMs)) return startMs - hrs * 3600000;
    }
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const prev = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]) - 1));
  const prevIso = `${String(prev.getUTCFullYear()).padStart(4, "0")}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}-${String(prev.getUTCDate()).padStart(2, "0")}`;
  return easternWallTimeMs(prevIso, DEFAULT_PICKUP_CUTOFF_HOUR, 0);
}

function resolveCutoffClock(nowOrToday) {
  if (nowOrToday instanceof Date) {
    const ms = nowOrToday.getTime();
    return { nowMs: ms, todayStr: easternToday(nowOrToday) };
  }
  if (typeof nowOrToday === "number" && Number.isFinite(nowOrToday)) {
    return { nowMs: nowOrToday, todayStr: easternToday(new Date(nowOrToday)) };
  }
  if (typeof nowOrToday === "string" && /^\d{4}-\d{2}-\d{2}$/.test(nowOrToday)) {
    return { nowMs: easternWallTimeMs(nowOrToday, 12, 0), todayStr: nowOrToday };
  }
  const now = new Date();
  return { nowMs: now.getTime(), todayStr: easternToday(now) };
}

/**
 * Resolves a submitted pickup market label against the calendar and enforces
 * the Eastern-time pre-market pickup cutoff.
 *
 * Returns `{ ok: true, event }` when pickup is open, or
 * `{ ok: false, reason: "cutoff_passed" | "unknown_market", event }`.
 */
export function lookupPickupEvent(events, pickupMarket, nowOrToday) {
  if (!events || !pickupMarket || typeof pickupMarket !== "string") {
    return { ok: false, reason: "unknown_market", event: null };
  }
  const { nowMs, todayStr } = resolveCutoffClock(nowOrToday);
  const active = (Array.isArray(events.upcoming) ? events.upcoming : []).concat(
    Array.isArray(events.workshops) ? events.workshops : []
  );
  const matchedActive = active.find((e) => e && pickupLabelFor(e) === pickupMarket) || null;
  if (matchedActive) {
    if (!isStillOnCalendar(matchedActive, todayStr)) {
      return { ok: false, reason: "cutoff_passed", event: matchedActive };
    }
    const cutoff = pickupCutoffMs(matchedActive);
    if (cutoff !== null && nowMs >= cutoff) {
      return { ok: false, reason: "cutoff_passed", event: matchedActive };
    }
    return { ok: true, event: matchedActive };
  }
  const past = Array.isArray(events.past) ? events.past : [];
  const matchedPast = past.find((e) => e && pickupLabelFor(e) === pickupMarket) || null;
  if (matchedPast) {
    return { ok: false, reason: "cutoff_passed", event: matchedPast };
  }
  return { ok: false, reason: "unknown_market", event: null };
}

// Is this label a market that's actually on the calendar and before its
// pre-market pickup cutoff? This is the single gate on whether an order is
// treated as a pickup at all -- it runs on every checkout, tax on or off.
export function findPickupEvent(events, pickupMarket, nowOrToday) {
  const res = lookupPickupEvent(events, pickupMarket, nowOrToday);
  return res.ok ? res.event : null;
}

/**
 * Is this entry still one a shopper could collect at? Exactly the rule the
 * build archives by (scripts/build-site-data.js: an entry moves to "Where
 * We've Been" once `endDate || date` sorts before today), judged on today in
 * Eastern time rather than on the day of the last build. events.json's
 * `upcoming` keeps a market until someone moves it, and `workshops` keeps
 * every class ever listed, so without this a pickup label for "Old Class --
 * Jan 1, 2020" waived shipping (red team, 2026-10-09). An entry with no date
 * at all -- a standing market like "Saturdays 9am-12pm" -- stays, as the
 * build keeps it.
 */
function isStillOnCalendar(evt, todayStr) {
  const lastDay = evt.endDate || evt.date;
  return !lastDay || !(String(lastDay) < todayStr);
}

export function resolvePickupAddress(events, pickupMarket) {
  const evt = findPickupEvent(events, pickupMarket);
  if (!evt) return null;

  const zip = String(evt.zip || "").trim();
  if (!/^\d{5}$/.test(zip)) return null;

  const stateMatch = String(evt.location || "").match(/,\s*([A-Za-z]{2})\s*$/);
  const state = stateMatch ? stateMatch[1].toUpperCase() : "SC";

  return { state, postal_code: zip, country: "US" };
}

// Bundle buttons render data-item-id="bundle-<id>" (see main.js's
// bundlesHTML()), but a bundle's own `id` in products.json never carries
// that prefix (e.g. button id "bundle-starter-self-care-set" vs. catalog id
// "starter-self-care-set") -- strip it back off before searching the
// bundles array, or every bundle checkout would 404 against its own catalog.
// A single checkout validates every line item against the same catalog, so
// each item was rebuilding an identical id->product (and id->bundle) Map and
// running O(N) `.find()` scans. Build each lookup Map once per catalog object
// and cache it in a WeakMap keyed by that catalog, turning findEntry and the
// price resolvers into O(1) lookups with no repeated allocation. The WeakMap
// key means a fresh catalog (e.g. after cache expiry) transparently gets its
// own maps, and old ones are garbage-collected with the catalog they belong to.
const productMapCache = new WeakMap();
const bundleMapCache = new WeakMap();

export function productMapOf(catalog) {
  let map = productMapCache.get(catalog);
  if (!map) {
    const products = Array.isArray(catalog.products) ? catalog.products : [];
    map = new Map(products.map((p) => [p.id, p]));
    productMapCache.set(catalog, map);
  }
  return map;
}

export function bundleMapOf(catalog) {
  let map = bundleMapCache.get(catalog);
  if (!map) {
    const bundles = Array.isArray(catalog.bundles) ? catalog.bundles : [];
    map = new Map(bundles.map((b) => [b.id, b]));
    bundleMapCache.set(catalog, map);
  }
  return map;
}

export function findEntry(catalog, id) {
  const found = productMapOf(catalog).get(id);
  if (found) return found;
  const bundleId = id.startsWith("bundle-") ? id.slice("bundle-".length) : id;
  return bundleMapOf(catalog).get(bundleId) || null;
}

// Variant labels arrive from the client and are matched against the catalog's
// own option list via normalizeVariantLabel/findVariantOption (imported from
// ./state/stock-units.js), never trusted as free text. Callers treat null as
// "fail closed" when hasVariantOptions(entry) is true.
export function hasVariantOptions(entry) {
  return Boolean(
    entry &&
    entry.variants &&
    Array.isArray(entry.variants.options) &&
    entry.variants.options.length
  );
}

/**
 * Which members of a gift set are sold in sizes/scents/blends, and therefore
 * need a choice from the shopper before the set can be packed.
 *
 * Derived from the bundle's own productIds against the live catalog -- the
 * bundle records carry no variant slot of their own, and the client derives
 * the identical list in main.js's bundleVariantMembers(). A product that
 * grows an option starts being required here on the next catalog fetch,
 * with no data migration and nothing for the client to assert.
 */
function bundleVariantMembers(catalog, bundle) {
  if (!bundle || !Array.isArray(bundle.productIds)) return [];
  const productMap = productMapOf(catalog);
  const members = [];
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    if (!hasVariantOptions(p)) continue;
    members.push({ productId: id, product: p });
  }
  return members;
}

/**
 * Validate the per-member choices a gift-set line arrived with.
 *
 * Until the 2026-09-02 live audit a gift set checked out as `{id, qty}` with
 * no variant field anywhere in the payload, and this Worker never asked:
 * $45 was taken for a Pride Set containing a tee (4 sizes) and an oil
 * (3 scents), and the order carried neither. Every choice is now matched
 * against the catalog's real option list -- an unknown label, a sold-out
 * one, or a missing one is a 400 the cart drawer surfaces, never a silent
 * fallback to "the first size".
 *
 * Returns [{productId, productName, variantName, label, priceDelta}] using
 * the CATALOG's spelling of every label, which is what reaches Stripe.
 */
export function resolveBundleVariantChoices(catalog, bundle, rawChoices, lineId) {
  const members = bundleVariantMembers(catalog, bundle);
  if (!members.length) return [];
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const setName = bundle.name || bundle.id;

  // A choice naming something that is not a variant-bearing member of THIS
  // set is a tampered or stale payload, not a harmless extra.
  const memberIds = new Set(members.map((m) => m.productId));
  for (const key of Object.keys(choices)) {
    if (!memberIds.has(key)) {
      throw new ClientError(`"${key}" is not part of the ${setName}.`, 400, {
        errorCode: "bundle_invalid_choice",
        errorParams: { key: String(key), set: String(setName) }
      });
    }
  }

  const resolved = [];
  for (const m of members) {
    const variantName = (m.product.variants && m.product.variants.name) || "Option";
    const requested = choices[m.productId];
    if (requested === undefined || requested === null || requested === "") {
      throw new ClientError(
        `Please choose a ${variantName.toLowerCase()} for the ${m.product.name} in the ${setName}.`,
        400,
        {
          errorCode: "bundle_missing_choice",
          errorParams: {
            variant: variantName.toLowerCase(),
            product: String(m.product.name),
            set: String(setName)
          }
        }
      );
    }
    const opt = findVariantOption(m.product, requested);
    if (!opt) {
      throw new ClientError(
        `That ${variantName.toLowerCase()} isn't available for the ${m.product.name} in the ${setName}.`,
        400,
        {
          errorCode: "bundle_unavailable_choice",
          errorParams: {
            variant: variantName.toLowerCase(),
            product: String(m.product.name),
            set: String(setName)
          }
        }
      );
    }
    if (opt.soldOut) {
      throw new ClientError(
        `${m.product.name} (${opt.label}) is sold out, so the ${setName} can't be made up that way.`,
        400,
        {
          ...unavailableDetails({
            id: lineId || bundle.id,
            variant: opt.label,
            reason: "sold_out",
            member: m.productId
          }),
          errorCode: "bundle_member_sold_out",
          errorParams: {
            product: String(m.product.name),
            variant: String(opt.label),
            set: String(setName)
          }
        }
      );
    }
    resolved.push({
      productId: m.productId,
      productName: m.product.name,
      variantName,
      label: opt.label,
      priceDelta: typeof opt.priceDelta === "number" ? opt.priceDelta : 0
    });
  }
  return resolved;
}

/**
 * The members of a build-your-own box that are sold in sizes/scents/blends,
 * with all valid catalog options eligible. Each chosen option's catalog
 * priceDelta is folded into the box subtotal before the box discount in
 * resolveCustomBoxCents(). cart.js's boxChoiceMembers() holds the identical
 * rule and the two MUST agree.
 */
export function boxVariantMembers(catalog, productIds) {
  const productMap = productMapOf(catalog);
  const seen = new Set();
  const members = [];
  for (const rawId of Array.isArray(productIds) ? productIds : []) {
    const id = String(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const p = productMap.get(id);
    if (!hasVariantOptions(p)) continue;
    const boxable = p.variants.options.filter((o) => o && typeof o.label === "string" && o.label);
    members.push({ productId: id, product: p, boxable, open: boxable.filter((o) => !o.soldOut) });
  }
  return members;
}

/**
 * Validate the per-member choices a build-your-own box arrived with.
 *
 * Until the 2026-12 audit a box checked out as `{id, qty, boxProductIds}` and
 * nothing else: a box holding the Shimmer Body Oil (three scents) or a tee
 * was paid for with no scent or size anywhere on the order, and its stock
 * hold was taken from whichever size the product page happens to pre-select.
 * Same contract as resolveBundleVariantChoices() above -- an unknown,
 * sold-out or missing choice is a 400 the drawer surfaces -- with one
 * difference: a member with exactly ONE option a box may hold needs no
 * choice, because there is nothing to choose.
 *
 * Returns [{productId, productName, variantName, label}] in the catalog's
 * own spelling.
 */
export function resolveBoxVariantChoices(catalog, productIds, rawChoices) {
  const members = boxVariantMembers(catalog, productIds);
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const memberIds = new Set(members.map((m) => m.productId));
  for (const key of Object.keys(choices)) {
    if (!memberIds.has(key)) {
      throw new ClientError(`"${key}" is not a choice this box needs.`, 400, {
        errorCode: "box_invalid_choice",
        errorParams: { key: String(key) }
      });
    }
  }
  const resolved = [];
  for (const m of members) {
    const variantName = (m.product.variants && m.product.variants.name) || "Option";
    const requested = choices[m.productId];
    let opt;
    if (requested === undefined || requested === null || requested === "") {
      if (m.open.length !== 1) {
        throw new ClientError(
          m.open.length
            ? `Please choose a ${variantName.toLowerCase()} for the ${m.product.name} in your box.`
            : `Sold out: ${m.product.name}`,
          400,
          m.open.length
            ? {
                errorCode: "box_missing_choice",
                errorParams: {
                  variant: variantName.toLowerCase(),
                  product: String(m.product.name)
                }
              }
            : {
                ...unavailableDetails({
                  id: CUSTOM_BOX_ID,
                  reason: "member_unavailable",
                  member: m.productId
                }),
                errorCode: "item_sold_out",
                errorParams: { item: String(m.product.name) }
              }
        );
      }
      opt = m.open[0];
    } else {
      opt = findVariantOption(m.product, requested);
      if (!opt || !m.boxable.includes(opt)) {
        throw new ClientError(
          `That ${variantName.toLowerCase()} of the ${m.product.name} can't go in a box.`,
          400,
          {
            errorCode: "box_unavailable_choice",
            errorParams: {
              variant: variantName.toLowerCase(),
              product: String(m.product.name)
            }
          }
        );
      }
      if (opt.soldOut) {
        throw new ClientError(
          `${m.product.name} (${opt.label}) is sold out, so the box can't be made up that way.`,
          400,
          {
            ...unavailableDetails({
              id: CUSTOM_BOX_ID,
              variant: opt.label,
              reason: "member_unavailable",
              member: m.productId
            }),
            errorCode: "box_member_sold_out",
            errorParams: {
              product: String(m.product.name),
              variant: String(opt.label)
            }
          }
        );
      }
    }
    resolved.push({
      productId: m.productId,
      productName: m.product.name,
      variantName,
      label: opt.label,
      priceDelta: typeof opt.priceDelta === "number" ? opt.priceDelta : 0
    });
  }
  return resolved;
}

/**
 * The same choices as a plain `{memberId: label}` map, WITHOUT refusing
 * anything: allocateStock() runs before the line is validated and only needs
 * to know which size's count to draw from. A choice that will be refused a
 * moment later simply contributes nothing here.
 */
export function boxChoiceLabels(catalog, productIds, rawChoices) {
  const choices =
    rawChoices && typeof rawChoices === "object" && !Array.isArray(rawChoices) ? rawChoices : {};
  const labels = {};
  for (const m of boxVariantMembers(catalog, productIds)) {
    const asked = findVariantOption(m.product, choices[m.productId]);
    const opt = asked && m.boxable.includes(asked) ? asked : m.open.length === 1 ? m.open[0] : null;
    if (opt) labels[m.productId] = opt.label;
  }
  return labels;
}

// A bundle's price is either set outright (`price`) or worked out as a
// percentage off the sum of its parts (`discountPercent`, the older form
// and still the fallback). A chosen member option that costs more (the
// 8 oz shea, the 24 oz soak) is added ON TOP:
//   - explicit price: at face value, so a $5 upgrade costs $5;
//   - percentage: folded into the full price before the discount, which is
//     what that model has always done.
// Either way the picker never hands out a free upgrade. The identical rule
// lives in assets/js/cart.js, workers/checkout.js and
// scripts/build-site-data.js and the three MUST agree -- the Worker is the
// one that actually charges, and a mismatch means the drawer quotes a price
// the customer is not billed.
// The deltas come from the catalog options resolved above, never from the
// payload.
export function resolveBundlePriceDollars(catalog, bundle, variantChoices) {
  if (!bundle || !Array.isArray(bundle.productIds) || !bundle.productIds.length) return null;
  const productMap = productMapOf(catalog);
  let baseSum = 0;
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    if (!p || typeof p.price !== "number") return null; // referential integrity issue -- fail closed
    baseSum += typeof p.originalPrice === "number" ? p.originalPrice : p.price;
  }
  let deltaSum = 0;
  if (Array.isArray(variantChoices)) {
    for (const choice of variantChoices) {
      deltaSum += Number(choice.priceDelta) || 0;
    }
  }
  const fixed = bundle.price;
  if (typeof fixed === "number" && Number.isFinite(fixed) && fixed > 0) {
    return Math.round((fixed + deltaSum) * 100) / 100;
  }
  return Math.round((baseSum + deltaSum) * (1 - (bundle.discountPercent || 0) / 100) * 100) / 100;
}

/**
 * The structured half of an availability refusal. It rides on the ClientError
 * as `details` and reaches the browser as a top-level `unavailable` array next
 * to the human `error`, so the cart drawer can drop the line it names instead
 * of just quoting the refusal (assets/js/cart.js dropUnavailableLines()).
 *   id      the cart line id exactly as the client sent it
 *   variant the chosen option label, when the refusal is about one option
 *   reason  "sold_out" | "coming_soon" | "member_unavailable"
 *   member  for a set or box, the member product id that is unavailable
 */
export function unavailableDetails(entry) {
  return { unavailable: [entry] };
}

/** `live` is the ledger's count by unit id; the catalogue's stands in without it. */
export function unavailableReasonOf(product, live) {
  if (!product) return "Product not found";
  if (product.comingSoon) return "Not available yet";
  if (product.inStock === false) return "Sold out";
  // What the product has left as a whole: its own count, or across its sizes
  // when they are counted separately (workers/state/stock-units.js).
  const left = productStock(product, live);
  if (left !== undefined && left <= 0) return "Sold out";
  return null;
}

/**
 * A gift set is only sellable when every one of its members is. Until the
 * 2026-09-08 audit only the bundle's OWN `inStock` was checked, so a member
 * that had sold out as a standalone product could still be sold inside a set
 * (the member's variant options were checked; the member itself was not).
 * Throws the same ClientError a sold-out variant does, naming the member and
 * the set, so the drawer can show it -- fail closed, never take money for a
 * set that cannot be made up.
 */
export function assertBundleMembersAvailable(catalog, bundle, lineId, availability) {
  if (!bundle || !Array.isArray(bundle.productIds)) return;
  const productMap = productMapOf(catalog);
  const live = availability instanceof Map ? availability : null;
  const setName = bundle.name || bundle.id;
  for (const id of bundle.productIds) {
    const p = productMap.get(id);
    const reason = unavailableReasonOf(p, live);
    if (!reason) continue;
    const memberName = (p && p.name) || id;
    throw new ClientError(
      `${reason}: ${memberName}, so the ${setName} can't be made up right now.`,
      400,
      {
        ...unavailableDetails({
          id: lineId || bundle.id,
          reason: "member_unavailable",
          member: id
        }),
        errorCode: "bundle_member_unavailable",
        errorParams: { product: String(memberName), set: String(setName) }
      }
    );
  }
}

/**
 * The quantity of a line the Worker will actually sell, from the client's
 * `qty` and the catalog entry it resolved to. Two caps, applied in order:
 * the per-line ceiling (MAX_QTY_PER_ITEM), then the tracked on-hand `stock`
 * where the CMS records one (null/absent = not tracked, e.g. made to order).
 * A shopper who asks for 10 of the 3 that exist gets 3 -- charged for what
 * can actually be shipped. A tracked stock of 0 returns 0; the line-item
 * path refuses that before pricing, this helper only counts.
 *
 * ONE function on purpose: the volume-price tiers count units across the
 * cart BEFORE each line is priced, and until the 2026-09-08 audit that count
 * used the raw client qty while the line itself was capped later -- so qty 2
 * of a stock-1 salve unlocked the multi-buy price on the single unit that
 * shipped. Both places now count through here, so they cannot disagree.
 */
export function sellableQty(rawQty, entry) {
  const parsed = parseInt(rawQty, 10);
  let qty = Number.isNaN(parsed) || parsed < 1 ? 1 : Math.min(parsed, MAX_QTY_PER_ITEM);
  if (entry && typeof entry.stock === "number" && Number.isFinite(entry.stock)) {
    qty = Math.min(qty, Math.max(0, Math.floor(entry.stock)));
  }
  return qty;
}

/**
 * Sellable quantity of EVERY line, allocated against tracked stock across the
 * whole cart -- one pass, in cart order, so the volume-tier count and the
 * line items below agree with each other AND with the shelf.
 *
 * sellableQty() caps one line. Stock is counted per STOCK UNIT
 * (workers/state/stock-units.js): the product, or each of its sizes when the
 * owner counts them separately. Lines are per product-and-option and a
 * custom box is a line that holds several products at once, so a per-line
 * cap alone oversold (2026-09-09 audit): a tee with `stock: 3` sold as a
 * Small line and a Medium line was capped at 3 twice and sold 6, and five
 * boxes each holding a stock-1 salve went through with no stock check on the
 * contents at all. Here each line takes what is left of its unit's count
 * after the lines before it, a box takes one unit of each of its contents
 * per box, a gift set takes the size chosen for each member, and a line that
 * finds nothing left gets 0 -- which the line-item mapping refuses by name,
 * so the drawer drops exactly that line.
 *
 * @returns {Array<{qty: number, exhausted: (string|null), holds: Array}>} one entry per
 *   cart line; `exhausted` names the product that ran out when qty is 0.
 */
export function allocateStock(items, catalog, availability) {
  const remaining = new Map();
  const productMap = productMapOf(catalog);
  // The ledger's live count where it has one (routes/inventory.js), else the
  // catalog's own `stock` -- the pre-ledger behaviour, and the fail-open one.
  const live = availability instanceof Map ? availability : null;
  const opening = (unit) => (live && live.has(unit.id) ? live.get(unit.id) : unit.stock);
  const left = (unit) => (remaining.has(unit.id) ? remaining.get(unit.id) : opening(unit));
  // `unit` is null for anything nothing counts (made to order, a gift card).
  const take = (unit, wanted) => {
    if (!unit) return wanted;
    const got = Math.min(wanted, left(unit));
    remaining.set(unit.id, left(unit) - got);
    return got;
  };

  const bundleMap = bundleMapOf(catalog);
  // `choices` is `{memberId: option label}` for a gift set or a custom box
  // (boxChoiceLabels); a member nobody chose a size for draws from the size
  // its own page pre-selects (stock-units.js unitFor).
  const allocateComposite = (memberIds, wanted, choices) => {
    const picked = choices && typeof choices === "object" ? choices : {};
    const perUnit = new Map();
    for (const rawId of memberIds) {
      const member = productMap.get(String(rawId));
      const unit = member ? unitFor(member, picked[member.id]) : null;
      if (!unit) continue;
      const prior = perUnit.get(unit.id);
      perUnit.set(unit.id, { unit, member, units: (prior ? prior.units : 0) + 1 });
    }
    let qty = wanted;
    let exhausted = null;
    for (const { unit, member, units } of perUnit.values()) {
      const sets = Math.floor(left(unit) / units);
      if (sets < qty) {
        qty = sets;
        if (qty <= 0) exhausted = member.id;
      }
    }
    qty = Math.max(0, qty);
    for (const { unit, units } of perUnit.values()) take(unit, qty * units);
    const holds = [...perUnit.values()].map(({ unit, units }) => ({
      productId: unit.id,
      name: unit.name,
      units,
      ...(unit.label ? { label: unit.label } : {})
    }));
    return { qty, exhausted, holds };
  };

  return items.map((item) => {
    const wanted = sellableQty(item && item.qty, null);
    if (!item || typeof item.id !== "string") return { qty: wanted, exhausted: null, holds: [] };
    if (item.id === CUSTOM_BOX_ID) {
      const ids = Array.isArray(item.boxProductIds) ? item.boxProductIds : [];
      return allocateComposite(ids, wanted, boxChoiceLabels(catalog, ids, item.bundleVariants));
    }
    // The storefront sends a gift set as "bundle-<id>" (cart.js) while the
    // catalog keys it by the bare id. Looking the line up by the id as sent
    // missed every real gift-set line, which then fell through to findEntry,
    // resolved to the bundle itself (no tracked stock of its own) and held
    // nothing: sets sold past their members' stock and a paid set never
    // decremented a member. Resolve it exactly the way findEntry does, a
    // product id winning over a bundle of the same name.
    const bundle = productMap.has(item.id)
      ? null
      : bundleMap.get(item.id.startsWith("bundle-") ? item.id.slice("bundle-".length) : item.id);
    if (bundle && Array.isArray(bundle.productIds)) {
      return allocateComposite(bundle.productIds, wanted, item.bundleVariants);
    }
    const entry = findEntry(catalog, item.id);
    if (!entry) return { qty: wanted, exhausted: null, holds: [] };
    // The count this line draws from: the size it names when the product's
    // sizes are counted separately, else the product's one count.
    const unit = unitFor(entry, item.variant);
    const qty = take(unit, wanted);
    // A workshop ticket's hold says so: when the ledger cannot count or hold
    // it, checkout refuses the line instead of selling it on its starting
    // spots (routes/inventory.js uncountedTickets).
    const holds = unit
      ? [
          {
            productId: unit.id,
            name: unit.name,
            units: 1,
            // The size, where it is counted on its own: a refusal names it
            // so the drawer drops that size's line and not its siblings.
            ...(unit.label ? { label: unit.label } : {}),
            ...(entry.isTicket === true ? { isTicket: true } : {})
          }
        ]
      : [];
    return { qty, exhausted: qty <= 0 && unit ? entry.id : null, holds };
  });
}

// The least Stripe will charge in USD. A total of exactly zero is allowed (a
// card that covers everything); anything between is refused at session
// creation.
export const STRIPE_MIN_CHARGE_CENTS = 50;
export const FLAT_SHIPPING_CENTS = 1000;

const QUALIFYING_2OZ_SALVE_PRICE_CENTS = 1500;

const DEFAULT_VOLUME_PRICING = [
  {
    id: "salves-2oz",
    name: "2 oz Salve Multi-Buy",
    category: "salves",
    qualifyingVariant: "2 oz",
    minQuantity: 2,
    unitPrice: QUALIFYING_2OZ_SALVE_PRICE_CENTS / 100,
    label: "2+ for $15 each",
    enabled: true
  }
];

export function getVolumePricingRules(catalog) {
  if (catalog && Array.isArray(catalog.volumePricing)) {
    return catalog.volumePricing.filter((r) => r && r.enabled !== false);
  }
  if (catalog && catalog.shop && Array.isArray(catalog.shop.volumePricing)) {
    return catalog.shop.volumePricing.filter((r) => r && r.enabled !== false);
  }
  return DEFAULT_VOLUME_PRICING;
}

// Volume pricing decides how many units of a rule's product are in the cart,
// which is what unlocks the cheaper unit price. Every input to that decision
// therefore has to come from the catalog, not from the payload (F11): a
// client that could assert its own `category`, or have an unrecognised
// `variant` string taken at face value, could mix two unrelated products and
// still collect the multi-buy price. So:
//   - the category is ONLY ever the catalog entry's category (no
//     item.category fallback, no per-id hardcodes for products whose entry
//     failed to load -- an unknown id simply doesn't qualify),
//   - a variant claim is resolved against the entry's real option list and
//     the CATALOG's label is what gets compared to the rule.
// Products with no options at all can still qualify (Sleep Salve is a 2oz
// salve with nothing to choose), but only on the catalog's own text.
export function itemMatchesVolumeRule(item, rule, catalog) {
  if (!item || !item.id || !rule || rule.enabled === false) return false;
  if (!catalog) return false;
  const entry = findEntry(catalog, String(item.id));
  if (!entry) return false;
  if ((entry.category || "") !== rule.category) return false;

  if (rule.qualifyingVariant) {
    // Whitespace is stripped entirely here (not just collapsed) so a rule
    // written "2 oz" still matches a catalog option labelled "2oz".
    const normQ = String(rule.qualifyingVariant).trim().toLowerCase().replace(/\s+/g, "");
    if (hasVariantOptions(entry)) {
      const opt = findVariantOption(entry, item.variant || item.variantLabel);
      if (!opt || opt.soldOut) return false;
      return String(opt.label).trim().toLowerCase().replace(/\s+/g, "") === normQ;
    }
    const text = (
      String(entry.name || "") +
      " " +
      String(entry.blurb || "") +
      " " +
      String(entry.description || "")
    )
      .toLowerCase()
      .replace(/\s+/g, "");
    return text.includes(normQ);
  }
  return true;
}

export function isQualifying2ozSalve(item, catalog) {
  const rules = getVolumePricingRules(catalog);
  const salveRule = rules.find((r) => r.category === "salves") || DEFAULT_VOLUME_PRICING[0];
  return itemMatchesVolumeRule(item, salveRule, catalog);
}

// Resolve a validated unit price (in cents) for an item, honoring a chosen
// variant's priceDelta when one is supplied and valid. `isBundle` picks the
// bundle-pricing path above instead of a plain product's own `price` field.
export function resolveUnitAmountCents(
  catalog,
  entry,
  variantLabel,
  isBundle,
  ruleCountsOrSalveCount,
  bundleVariantChoices
) {
  let matchedDiscountCents = null;
  if (!isBundle && entry) {
    const rules = getVolumePricingRules(catalog);

    if (typeof ruleCountsOrSalveCount === "number") {
      if (
        ruleCountsOrSalveCount >= 2 &&
        isQualifying2ozSalve(
          { id: entry.id, category: entry.category, variant: variantLabel },
          catalog
        )
      ) {
        const salveRule = rules.find((r) => r.category === "salves") || DEFAULT_VOLUME_PRICING[0];
        matchedDiscountCents = Math.round(Number(salveRule.unitPrice) * 100);
      }
    } else if (ruleCountsOrSalveCount && typeof ruleCountsOrSalveCount.get === "function") {
      for (const rule of rules) {
        const ruleKey = rule.id || rule.name || rule.category;
        const count = ruleCountsOrSalveCount.get(ruleKey) || 0;
        const minQ = typeof rule.minQuantity === "number" ? rule.minQuantity : 2;
        if (
          count >= minQ &&
          itemMatchesVolumeRule(
            { id: entry.id, category: entry.category, variant: variantLabel },
            rule,
            catalog
          )
        ) {
          const discountCents = Math.round(Number(rule.unitPrice) * 100);
          if (matchedDiscountCents === null || discountCents < matchedDiscountCents) {
            matchedDiscountCents = discountCents;
          }
        }
      }
    }
  }

  let price;
  if (isBundle) {
    price = resolveBundlePriceDollars(catalog, entry, bundleVariantChoices);
  } else {
    price = typeof entry.price === "number" ? entry.price : null;
  }
  if (price === null || price === undefined) return null;
  if (!isBundle && hasVariantOptions(entry)) {
    // A product with options is only sold AS one of those options. Anything
    // else -- an unknown label, a sold-out one, or no label at all -- is not
    // purchasable, rather than quietly falling back to the base price:
    //   - an unknown label used to charge base price for a product no page
    //     ever offered at that price (and left fulfilment with no size),
    //   - "no label" can only reach here from a stale cart or a tampered
    //     client, since every add-to-cart control picks an option.
    // Matching is by the CATALOG's label (normalised for case/whitespace),
    // and the matched option is what names the Stripe line item.
    const opt = findVariantOption(entry, variantLabel);
    if (!opt || opt.soldOut) return null;
    if (typeof opt.priceDelta === "number") price += opt.priceDelta;
  }

  const baseCents = Math.round(price * 100);
  if (matchedDiscountCents !== null) {
    return Math.min(baseCents, matchedDiscountCents);
  }
  return baseCents;
}

// Gift card: parse "Preset $NN" -- see the file-level comment above for why
// this doesn't go through the normal variants.options lookup. Anything that
// is not a well-formed preset inside the allowed range is NOT purchasable
// (null, the same answer an unknown variant gets), never clamped: until the
// 2026-09-09 audit an unparseable label sold a $10 card and a "$999" label
// sold a $500 one, the only fallback-to-a-price left in a file whose rule is
// to fail closed -- and a card issued for an amount nobody chose is a refund.
export function resolveGiftCardAmountCents(variantLabel) {
  const m = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(String(variantLabel || "").trim());
  const raw = m ? parseFloat(m[1]) : NaN;
  if (!Number.isFinite(raw) || raw < GIFT_CARD_MIN || raw > GIFT_CARD_MAX) return null;
  return Math.round(raw * 100);
}

/**
 * Validate a gift-card recipient address before it becomes the destination of
 * a real email carrying real money.
 *
 * This is the one client-supplied string this Worker hands to an outbound
 * mailer: routes/stripe-webhook.js sends the redeemable code to whatever address
 * lands in session metadata. An unvalidated value meant a typo silently
 * burned the card (the code exists, nobody can receive it), and a value
 * carrying a CR/LF or a control byte is header-injection material on the way
 * out. Reject at checkout, where the shopper can still fix it, with a message
 * they're allowed to see (ClientError -> 400 with this text).
 */
const MAX_EMAIL_LEN = 254; // RFC 5321 practical maximum

export function validateGiftRecipientEmail(raw) {
  const clean = stripControlChars(raw);
  if (
    !clean ||
    clean.length > MAX_EMAIL_LEN ||
    !/^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(clean)
  ) {
    throw new ClientError("Please enter a valid email address for your gift card recipient.", 400, {
      errorCode: "gift_card_invalid_email"
    });
  }
  return clean;
}

// Automatic free gift resolution. Reads the dedicated CMS-editable
// `shop.freeGift` object ({ threshold, name }) so editors can disable (0),
// rename, or change the threshold without icon/keyword guessing. Only falls
// back to the legacy `shop.shippingMilestones` scan and $60 pocket salve
// default when `shop.freeGift` is completely absent from an older products.json.
const DEFAULT_FREE_GIFT_THRESHOLD_CENTS = 6000; // $60.00
const DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";
export const FREE_GIFT_LINE_NAME = "Free Handcrafted Pocket Salve (gift)";

function normalizeFreeGiftName(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return DEFAULT_FREE_GIFT_NAME;
  return /^free /i.test(trimmed) ? trimmed : `Free ${trimmed}`;
}

function formatFreeGiftLineName(name) {
  const normalized = normalizeFreeGiftName(name);
  return /\(gift\)\s*$/i.test(normalized) ? normalized : `${normalized} (gift)`;
}

export function resolveFreeGift(catalog) {
  const shop = catalog && catalog.shop && typeof catalog.shop === "object" ? catalog.shop : null;
  const fg = shop ? shop.freeGift : undefined;
  if (fg === false) return null;
  if (fg && typeof fg === "object") {
    if (fg.enabled === false) return null;
    const raw = fg.threshold;
    let thresholdCents;
    if (raw === null || raw === undefined || raw === "") {
      thresholdCents = DEFAULT_FREE_GIFT_THRESHOLD_CENTS;
    } else {
      const dollars = Number(raw);
      if (!Number.isFinite(dollars)) {
        thresholdCents = DEFAULT_FREE_GIFT_THRESHOLD_CENTS;
      } else if (dollars <= 0) {
        return null;
      } else {
        thresholdCents = Math.round(dollars * 100);
      }
    }
    const name = normalizeFreeGiftName(fg.name);
    const options = Array.isArray(fg.options)
      ? fg.options.map((id) => (typeof id === "string" ? id.trim() : "")).filter(Boolean)
      : null;
    return { thresholdCents, name, lineName: formatFreeGiftLineName(name), options };
  }
  const milestones = shop && Array.isArray(shop.shippingMilestones) ? shop.shippingMilestones : [];
  for (const m of milestones) {
    if (!m) continue;
    const reward = String(m.reward || "").trim();
    const isGiftMilestone = m.icon === "gift" || /salve|gift/i.test(reward);
    const dollars = Number(m.threshold);
    if (isGiftMilestone && Number.isFinite(dollars) && dollars > 0) {
      const name = normalizeFreeGiftName(reward);
      return {
        thresholdCents: Math.round(dollars * 100),
        name,
        lineName: formatFreeGiftLineName(name)
      };
    }
  }
  return {
    thresholdCents: DEFAULT_FREE_GIFT_THRESHOLD_CENTS,
    name: DEFAULT_FREE_GIFT_NAME,
    lineName: FREE_GIFT_LINE_NAME
  };
}

export function resolveFreeGiftThresholdCents(catalog) {
  const gift = resolveFreeGift(catalog);
  return gift ? gift.thresholdCents : 0;
}

export function applyFreeGift(
  body,
  catalog,
  physicalSubtotalCents,
  metadata,
  lineItems,
  availability = null
) {
  const freeGift = resolveFreeGift(catalog);
  if (
    !freeGift ||
    freeGift.thresholdCents <= 0 ||
    physicalSubtotalCents < freeGift.thresholdCents
  ) {
    return;
  }
  const optedOut = Boolean(
    body &&
    (body.freeGiftOptOut === true ||
      body.freeGiftOptOut === "true" ||
      body.free_gift_opt_out === true ||
      body.free_gift_opt_out === "true")
  );
  if (optedOut) {
    metadata.free_gift = "declined";
    return;
  }

  const rawId = body && (body.freeGiftId !== undefined ? body.freeGiftId : body.free_gift_id);
  const requestedId = typeof rawId === "string" ? rawId.trim() : "";
  const products = catalog && Array.isArray(catalog.products) ? catalog.products : [];
  const byId = new Map(products.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const optionIds = Array.isArray(freeGift.options) ? freeGift.options : [];
  const validOptions = optionIds
    .map((id) => byId.get(id))
    .filter(
      (p) => p && !p.comingSoon && p.inStock !== false && productStock(p, availability) !== 0
    );
  if (optionIds.length && !validOptions.length) {
    return;
  }
  const chosen = validOptions.find((p) => String(p.id) === requestedId) || validOptions[0] || null;

  metadata.free_gift = "true";
  if (chosen) {
    metadata.free_gift_id = String(chosen.id);
    const ingList = Array.isArray(chosen.ingredients)
      ? chosen.ingredients
          .map((i) => (typeof i === "string" ? i : (i && i.name) || ""))
          .filter(Boolean)
      : [];
    const descParts = [];
    if (ingList.length) descParts.push(`Ingredients: ${ingList.join(", ")}`);
    if (chosen.ingredientsNote) descParts.push(String(chosen.ingredientsNote).trim());
    lineItems.push({
      name: formatFreeGiftLineName(`${freeGift.name} — ${chosen.name}`),
      image: null,
      description: descParts.length ? descParts.join(". ") : null,
      unitAmount: 0,
      qty: 1,
      isGiftCard: false,
      taxCode: null,
      noTax: true
    });
    return;
  }

  lineItems.push({
    name: freeGift.lineName,
    image: null,
    description: null,
    unitAmount: 0,
    qty: 1,
    isGiftCard: false,
    taxCode: null,
    noTax: true
  });
}

function formatGiftWrapLineName(label) {
  const cleaned = String(label || "")
    .trim()
    .replace(/^add\s+/i, "")
    .trim();
  if (!cleaned) return "Gift wrapping";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function resolveGiftWrap(catalog) {
  const shop = catalog && catalog.shop && typeof catalog.shop === "object" ? catalog.shop : null;
  const gw = shop ? shop.giftWrap : undefined;
  if (!gw || typeof gw !== "object" || Array.isArray(gw) || gw.enabled !== true) return null;
  if (typeof gw.price === "boolean" || (typeof gw.price === "object" && gw.price !== null)) {
    return null;
  }
  const dollars = Number(gw.price);
  if (!Number.isFinite(dollars) || dollars < 0.01 || dollars > 100) return null;
  const priceCents = Math.round(dollars * 100);
  if (!(priceCents > 0)) return null;
  const label = String(gw.label || "").trim() || "Add gift wrapping";
  const description = String(gw.description || "").trim();
  return {
    enabled: true,
    label,
    description,
    priceCents,
    lineName: formatGiftWrapLineName(label)
  };
}

//   - every chosen product must be in an eligible category,
//   - the count must sit within the configured min/max,
//   - the price is recomputed from the real product prices, never trusted.
// Any failure throws, which the caller turns into a 400 -- fail closed.
export const CUSTOM_BOX_ID = "custom-box";

export function resolveCustomBoxCents(catalog, productIds, live, rawChoices) {
  const cfg = (catalog.shop && catalog.shop.customBox) || null;
  if (!cfg) {
    throw new ClientError("Custom boxes are not enabled.", 400, {
      errorCode: "custom_box_disabled"
    });
  }
  if (!Array.isArray(productIds) || !productIds.length) {
    throw new ClientError("Custom box is empty.", 400, { errorCode: "custom_box_empty" });
  }

  const minItems = Number.isFinite(cfg.minItems) ? cfg.minItems : 1;
  const maxItems = Number.isFinite(cfg.maxItems) ? cfg.maxItems : 12;
  if (productIds.length < minItems || productIds.length > maxItems) {
    throw new ClientError(
      `A custom box must contain between ${minItems} and ${maxItems} items.`,
      400,
      {
        errorCode: "custom_box_count",
        errorParams: { min: String(minItems), max: String(maxItems) }
      }
    );
  }

  const eligible = Array.isArray(cfg.eligibleCategories) ? cfg.eligibleCategories : null;
  const productMap = productMapOf(catalog);

  const products = [];
  for (const rawId of productIds) {
    const p = productMap.get(String(rawId));
    if (!p || typeof p.price !== "number") {
      throw new ClientError(`Product not found in box: ${rawId}`, 400, {
        errorCode: "custom_box_product_not_found",
        errorParams: { item: String(rawId) }
      });
    }
    // Coming soon, `inStock === false` or a tracked stock of 0: the same
    // three fields the shop hides a product behind, so a stale builder or an
    // edited payload cannot put an unsellable product in a box.
    const unavailable = unavailableReasonOf(p, live);
    if (unavailable) {
      throw new ClientError(`${unavailable}: ${p.name || rawId}`, 400, {
        ...unavailableDetails({
          id: CUSTOM_BOX_ID,
          reason: "member_unavailable",
          member: String(rawId)
        }),
        errorCode: unavailable === "Not available yet" ? "item_coming_soon" : "item_sold_out",
        errorParams: { item: String(p.name || rawId) }
      });
    }
    if (eligible && eligible.indexOf(p.category) === -1) {
      throw new ClientError(`Not eligible for a custom box: ${rawId}`, 400, {
        errorCode: "custom_box_not_eligible",
        errorParams: { item: String(rawId) }
      });
    }
    products.push(p);
  }

  // Resolve variant choices against the catalog so priceDelta is always
  // derived server-side and never trusted from client payloads.
  const choiceMapInput = Array.isArray(rawChoices)
    ? Object.fromEntries(
        rawChoices
          .filter((c) => c && typeof c.productId === "string" && typeof c.label === "string")
          .map((c) => [c.productId, c.label])
      )
    : rawChoices;
  const resolvedChoices = resolveBoxVariantChoices(catalog, productIds, choiceMapInput);
  const deltaById = new Map(resolvedChoices.map((c) => [c.productId, Number(c.priceDelta) || 0]));

  let fullPrice = 0;
  for (const p of products) {
    const delta = deltaById.get(String(p.id)) || 0;
    fullPrice += Math.max(0, p.price + delta);
  }
  fullPrice = Math.max(0, fullPrice);

  const pct = Number.isFinite(cfg.discountPercent) ? cfg.discountPercent : 0;
  // Clamp the discount defensively: a mis-typed 500 in the CMS shouldn't be
  // able to produce a negative line total.
  const safePct = Math.min(Math.max(pct, 0), 90);
  return Math.round(fullPrice * (1 - safePct / 100) * 100);
}

// Free-shipping threshold, in cents, straight from the catalog the site is
// already rendering from (products.json shop.freeShippingThreshold, editable
// in the CMS). Keeping this out of a constant is the whole point: the
// announcement bar, the product cards and the cart drawer all read that
// value, so hardcoding it here means changing it in the CMS updates every
// promise on the site while Stripe quietly keeps billing at the old number.
//
// Semantics match the client (assets/js/cart.js freeShipThreshold() and
// main.js's announcement bar):
//   missing / non-numeric -> DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS
//   <= 0                  -> free shipping disabled (admin/config.yml:
//                            "Set to 0 to disable"), flat rate always applies
const DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS = 4000; // $40.00

export function resolveFreeShippingThresholdCents(catalog) {
  const raw = catalog && catalog.shop ? catalog.shop.freeShippingThreshold : undefined;
  if (raw === null || raw === undefined || raw === "") {
    return DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS;
  }
  const dollars = Number(raw);
  if (!Number.isFinite(dollars)) return DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS;
  if (dollars <= 0) return 0; // promise switched off
  return Math.round(dollars * 100);
}

/**
 * Which route is this? Accepts both the path Netlify's `/api/*` proxy forwards
 * (`/checkout`, because `:splat` drops the prefix) and the full `/api/checkout`
 * a Cloudflare route on the apex domain would deliver -- see the file header.
 * A trailing slash is ignored; anything else is not a route.
 */
export function routeOf(pathname) {
  let path = String(pathname || "").replace(/\/+$/, "");
  if (path === "/api" || path.startsWith("/api/")) path = path.slice(4);
  if (path === "") path = "/checkout"; // the bare proxy target, historically
  return path;
}

/**
 * Session creation per client per minute. Every other public route already
 * runs through checkRateLimit; this one -- the only route that creates
 * Stripe objects (a Customer, a Coupon, a Session) on every call -- did not
 * (2026-09-09 audit). An honest shopper clicks Checkout a handful of times in
 * a minute at the very most; a loop hitting it costs Stripe API quota and
 * clutters the account for free. Fails OPEN like order-status: a limiter
 * that cannot count must not take checkout offline.
 */
export const CHECKOUT_RATE_LIMIT = { limit: 12, period: 60 };

/** How long an unpaid Checkout Session stays payable. Stripe's minimum is 30 minutes. */
export const SESSION_EXPIRES_SECONDS = 31 * 60;

export function hasTaxableExpressItems(lineItems, chargeShippingCents) {
  return (
    (Array.isArray(lineItems) &&
      lineItems.some((li) => li && !li.noTax && li.unitAmount > 0 && li.qty > 0)) ||
    chargeShippingCents > 0
  );
}

const STRIPE_PRODUCT_METADATA_VALUE_MAX_LEN = 500;

function truncateMetadataText(value, max) {
  return String(value || "").slice(0, max);
}

/**
 * Formats resolved composite-item variant choices (for a custom box or gift
 * set) into the canonical human-readable string consumed by Stripe receipts,
 * packing slips (`stripe-webhook.js:contentsOf`), and daily digests
 * (`order-digest.js:recordedChoice`).
 */
export function formatCompositeChoiceText(choices) {
  if (!Array.isArray(choices) || !choices.length) return "";
  return choices.map((c) => `${c.productName} — ${c.variantName}: ${c.label}`).join(" · ");
}

/**
 * Canonical sorted `{ [productId]: label }` map for reorder persistence in D1
 * (`yl_bundle_variants`), or `null` when no choices were resolved.
 */
export function canonicalizeCompositeVariants(choices) {
  if (!Array.isArray(choices) || !choices.length) return null;
  return Object.fromEntries(
    choices.map((c) => [c.productId, c.label]).sort(([a], [b]) => a.localeCompare(b))
  );
}

/**
 * Pure builder for Build-Your-Own Box session metadata, Stripe line item
 * description, and reorder fields. Keeps `custom_box_N` strictly as
 * comma-separated catalog product names (no variant suffixes) so
 * `order-digest.js:customBoxContents` resolves every member name accurately.
 */
export function buildCustomBoxCompositeFields({
  productIds,
  productMap,
  boxChoices = [],
  lineIndex,
  maxTextLen = STRIPE_PRODUCT_METADATA_VALUE_MAX_LEN
}) {
  const boxProductIds = (Array.isArray(productIds) ? productIds : []).map((pid) => String(pid));
  const contents = boxProductIds
    .map((id) => ((productMap && productMap.get(id)) || {}).name || id)
    .join(", ");
  const choiceText = formatCompositeChoiceText(boxChoices);
  const metadata = {
    [`custom_box_${lineIndex}`]: truncateMetadataText(contents, maxTextLen)
  };
  if (choiceText) {
    metadata[`custom_box_${lineIndex}_choices`] = truncateMetadataText(choiceText, maxTextLen);
  }
  const bundleVariants = canonicalizeCompositeVariants(boxChoices);
  return {
    name: `Build-Your-Own Box (${boxProductIds.length} items)`,
    contents,
    choiceText,
    description: [contents, choiceText].filter(Boolean).join(" | ") || null,
    boxProductIds,
    bundleVariants,
    metadata
  };
}

/**
 * Pure builder for bundle / gift-set session metadata, Stripe line item
 * description, `kind` (`"gift-set"` when variant choices exist, `"bundle"`
 * otherwise), and reorder fields.
 */
export function buildBundleCompositeFields({
  bundleName,
  bundleChoices = [],
  lineIndex,
  maxTextLen = STRIPE_PRODUCT_METADATA_VALUE_MAX_LEN
}) {
  const hasChoices = Array.isArray(bundleChoices) && bundleChoices.length > 0;
  const choiceText = hasChoices ? formatCompositeChoiceText(bundleChoices) : "";
  const description = hasChoices ? choiceText : null;
  const metadata = {};
  if (hasChoices) {
    metadata[`gift_set_${lineIndex}`] = truncateMetadataText(
      `${bundleName}: ${choiceText}`,
      maxTextLen
    );
  }
  return {
    choiceText,
    description,
    kind: hasChoices ? "gift-set" : "bundle",
    bundleVariants: hasChoices ? canonicalizeCompositeVariants(bundleChoices) : null,
    metadata
  };
}

/**
 * Serializes `yl_product_id`, `yl_kind`, `yl_variant`, `yl_bundle_variants`,
 * and `yl_box_product_ids` onto Stripe Checkout Session `line_items[idx]`
 * `product_data.metadata` while enforcing Stripe's 500-character per-value cap
 * and omitting `yl_box_product_ids` if `yl_bundle_variants` does not fit.
 */
export function appendStripeProductMetadata(params, idx, item) {
  if (!item || typeof item !== "object") return;
  const prefix = `line_items[${idx}][price_data][product_data][metadata]`;
  if (item.productId) {
    params.append(`${prefix}[yl_product_id]`, truncateMetadataText(item.productId, 80));
    if (item.kind) {
      params.append(`${prefix}[yl_kind]`, String(item.kind));
    }
    const variant = item.variant || item.variantLabel;
    if (variant) {
      params.append(`${prefix}[yl_variant]`, truncateMetadataText(variant, 80));
    }
    let bundleVariantsFit = true;
    if (item.bundleVariants && typeof item.bundleVariants === "object") {
      const bvJson = JSON.stringify(item.bundleVariants);
      if (bvJson.length <= STRIPE_PRODUCT_METADATA_VALUE_MAX_LEN) {
        params.append(`${prefix}[yl_bundle_variants]`, bvJson);
      } else {
        bundleVariantsFit = false;
      }
    }
    if (bundleVariantsFit && Array.isArray(item.boxProductIds) && item.boxProductIds.length) {
      const boxIdsJson = JSON.stringify(item.boxProductIds);
      if (boxIdsJson.length <= STRIPE_PRODUCT_METADATA_VALUE_MAX_LEN) {
        params.append(`${prefix}[yl_box_product_ids]`, boxIdsJson);
      }
    }
    return;
  }
  if (item.kind) {
    params.append(`${prefix}[yl_kind]`, String(item.kind));
  }
}

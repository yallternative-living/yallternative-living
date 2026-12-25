/**
 * @fileoverview One fetch of the site's own JSON (products.json, events.json,
 * content.json), with a single retry.
 *
 * The Worker reads its catalogue and calendar from the deployed site and
 * caches them for five minutes per Cloudflare location. Every cache miss was
 * exactly one attempt: a dropped connection or a 5xx from the edge in that
 * moment and `/api/inventory` answered 503 "Live stock is unavailable" (the
 * page then keeps its stale build-time count, which is how a sold-out product
 * showed "Only 5 left" with a live Add to Cart) and checkout answered "Could
 * not load product catalog". Production returned that 503 on roughly one
 * call in fourteen on 2026-12-09.
 *
 * So: try again once, after a short pause, on a thrown fetch or a 5xx. A
 * 4xx is an answer, not a blip, and is returned as it is. The second result
 * is returned whatever it is; callers keep their own `res.ok` handling, so
 * nothing here can turn a failure into a success.
 */

/** Pause before the one retry. Short: a shopper is waiting on this. */
export const SITE_FETCH_RETRY_DELAY_MS = 200;

const SITE_FETCH_INIT = { cf: { cacheTtl: 300, cacheEverything: true } };

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} url
 * @param {{delayMs: (number|undefined)}=} options
 * @returns {Promise<Response>} rejects only when BOTH attempts threw
 */
export async function fetchSiteFile(url, options) {
  const delayMs =
    options && Number.isFinite(options.delayMs) ? options.delayMs : SITE_FETCH_RETRY_DELAY_MS;
  let first = null;
  try {
    first = await fetch(url, SITE_FETCH_INIT);
    if (first && (first.ok || first.status < 500)) return first;
  } catch (err) {
    console.warn(`site-fetch: ${url} failed, retrying once:`, err && err.message);
  }
  if (first) console.warn(`site-fetch: ${url} answered ${first.status}, retrying once`);
  await pause(delayMs);
  return fetch(url, SITE_FETCH_INIT);
}

/**
 * Look up a site JSON URL in Cloudflare's edge cache (`caches.default`),
 * falling back to `fetchSiteFile` on a miss and caching `ok` responses for
 * 300 seconds via `ctx.waitUntil`.
 *
 * Callers keep their own `!res || !res.ok` handling (degrading to null vs.
 * throwing) so failure semantics never drift across routes.
 *
 * @param {string} url
 * @param {{waitUntil?: (p: Promise<unknown>) => void}|null=} ctx
 * @param {{delayMs?: number}=} options
 * @returns {Promise<Response>}
 */
export async function fetchCachedSiteResponse(url, ctx, options) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = typeof Request === "function" ? new Request(url) : url;
  let res = cache ? await cache.match(cacheKey) : null;
  if (!res) {
    res = await fetchSiteFile(url, options);
    if (res && res.ok && cache && ctx && typeof ctx.waitUntil === "function") {
      const toCache = new Response(res.clone().body, res);
      toCache.headers.set("Cache-Control", "max-age=300");
      ctx.waitUntil(cache.put(cacheKey, toCache));
    }
  }
  return res;
}

/**
 * When the site served this copy, in the site's own clock -- Netlify's Date
 * header survives the edge cache, so a cache hit still reports the ORIGIN
 * fetch. The inventory ledger refuses a reseed from a catalogue older than
 * the last owner correction (workers/state/inventory.js syncInventory), and
 * that refusal only works if every caller reports the catalogue's real age:
 * stamping "now" on a 300-second-old cached copy is how a sale got erased
 * once already (red team, 2026-09-09) and how site-data's readers could
 * have erased one again (red team, 2026-09-10).
 *
 * @param {Response|null|undefined} res
 * @returns {number|null} finite timestamp in ms, or null when missing/invalid
 */
export function responseServedAt(res) {
  const header =
    res && res.headers && typeof res.headers.get === "function" ? res.headers.get("date") : null;
  const served = Date.parse(header || "");
  return Number.isFinite(served) ? served : null;
}

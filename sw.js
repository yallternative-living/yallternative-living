/**
 * @fileoverview Service Worker for Y'allternative Living website.
 * Provides caching of static assets and stale-while-revalidate strategy
 * for offline capabilities.
 */

/** @const {string} Cache name key, updated on assets release. */
const CACHE_NAME = "yallternative-cache-v20097d014fea";

/**
 * The site not-found page is deliberately NOT on this list. A host answers a
 * direct request for it with a 404 status -- correctly, that is what it is for
 * -- and cache.add() rejects on any non-2xx. Under the old cache.addAll() that
 * one entry rejected the whole batch, so NOTHING was precached in production:
 * verified on the live site 2026-09-03, where addAll of the shell plus that
 * page rejected with "Request failed" and cached 0 of 2, and the live cache
 * held only pages the visitor had already opened. The offline fallback page --
 * the one asset this worker exists to have ready -- was never in it. The
 * install handler is per-asset now as well, so re-adding a bad path can only
 * lose that path.
 *
 * /assets/js/embedded-checkout.js (loaded on demand by assets/js/buy-now.js)
 * is deliberately NOT on this list: embedded checkout requires a live network,
 * so it relies on the network-first runtime handler below to cache after first
 * use rather than inflating the install precache.
 *
 * Page-only stylesheets for un-precached HTML pages (/assets/css/quiz.css,
 * /assets/css/gift-card.css, /assets/css/pdp.css) and header/footer logo
 * variants (/assets/img-optimized/logo-*.avif and logo-*.webp, plus large
 * 192px/512px manifest icons and apple-touch-icon) are deliberately NOT on
 * this list either: each browser selects only one logo format and resolution
 * from <picture> and caches it via the runtime stale-while-revalidate handler
 * below, while un-precached page stylesheets are cached on first visit by the
 * network-first runtime handler for non-precached code assets.
 *
 * Keep prose in this block, not inside the array below: scripts/smoke-test.js
 * and scripts/qa-check.js both parse the array by pulling every single-quoted
 * run out of it, so an apostrophe in an inline comment reads as the start of a
 * cached path.
 *
 * @const {!Array<string>} Array of absolute URLs to be cached on installation.
 */
// prettier-ignore
const ASSETS_TO_CACHE = [
  '/',
  '/offline.html',
  '/shop.html',
  '/ingredients.html',
  '/assets/css/styles.css',
  '/assets/css/hero.css',
  '/assets/css/product-cards.css',
  '/assets/css/card-gallery.css',
  '/assets/css/home.css',
  '/assets/css/home-discovery.css',
  '/assets/css/global-search.css',
  '/assets/css/shop.css',
  '/assets/css/ingredients.css',
  '/assets/css/ugc.css',
  '/assets/js/dispatch.js',
  '/assets/js/storefront-utils.js',
  '/assets/js/event-time-utils.js',
  '/assets/js/product-card-utils.js',
  '/assets/js/product-card-helpers.js',
  '/assets/js/bundle-card-utils.js',
  '/assets/js/workshop-utils.js',
  '/assets/js/allergen-profile.js',
  '/assets/js/product-card-grid.js',
  '/assets/js/shop-filters.js',
  '/assets/js/shop-bundles.js',
  '/assets/js/shop-tools-bootstrap.js',
  '/assets/js/shop-tools.js',
  '/assets/js/ingredients-filter.js',
  '/assets/js/global-search-bootstrap.js',
  '/assets/js/global-search.js',
  '/assets/js/modules/a11y-focus-live.js',
  '/assets/js/main.js',
  '/assets/js/cart.js',
  '/assets/js/cart-engine.js',
  '/assets/js/express-checkout.js',
  '/assets/js/content-data.js',
  '/assets/js/products-data.js',
  '/assets/js/search-data.js',
  '/assets/js/translator.js',
  // The eager English-first translator shim and English runtime dictionary
  // (carrying tpl.* templates). The brand glossary (assets/js/locales-data.js),
  // lazy translation engine (assets/js/translator-engine.js), static English
  // reverse-lookup index (assets/js/locales/en-index.js), and Spanish
  // dictionary (assets/js/locales/es.js) are deliberately NOT precached: each
  // is fetched the first time a shopper actually reads the shop in a
  // non-English language, and the network-first-then-cache handler below stores
  // them, so switching back to a language they have used works offline.
  //
  // The trade, stated plainly: going offline and switching to a language this
  // browser has never displayed cannot work. translator.js fails closed there
  // -- English copy, English badge -- rather than claiming a language it
  // cannot render. scripts/translation-privacy-flow.browser.test.js §6.3
  // asserts both halves of that.
  '/assets/js/locales/en.js',
  // Self-hosted webfonts (2026-09 perf pass, plus dm-sans-600). Precaching
  // them is cheap -- 83KB of WOFF2 all told -- and it is what makes an offline
  // repeat visit render in the real typefaces instead of the metric-matched
  // fallback stack. They were never cacheable while they came from
  // fonts.gstatic.com: those are opaque cross-origin responses.
  '/assets/fonts/gloock-400.woff2',
  '/assets/fonts/dm-sans-400.woff2',
  '/assets/fonts/dm-sans-500.woff2',
  '/assets/fonts/dm-sans-600.woff2',
  '/assets/fonts/dm-sans-700.woff2',
  '/site.webmanifest',
  '/favicon.ico',
  '/assets/img/favicon-32.png'
];

/**
 * The absolute-last-resort offline page: served only when /offline.html
 * ITSELF is missing from the cache (a failed precache add at install that
 * the 'activate' retry below has not yet run or has also failed). The old
 * fallback for this case was caches.match('/index.html'), but index.html's
 * asset links are root-RELATIVE ("assets/css/styles.css", no leading
 * slash) -- fine at "/", broken under any other path (a product page, a
 * typo), where the browser resolves them against the wrong directory and
 * the page renders raw and unstyled. This string is the entire response:
 * no stylesheet, script or image request it could ever fail to resolve, so
 * no request path can break it. Kept in sync with offline.html's tone, not
 * its markup -- this is the fallback for when THAT page is unavailable.
 *
 * @const {string}
 */
const OFFLINE_FALLBACK_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
  '<meta name="robots" content="noindex, nofollow">' +
  "<title>You're offline | Y'allternative Living</title>" +
  "<style>" +
  "body{margin:0;min-height:100vh;display:flex;flex-direction:column;" +
  "align-items:center;justify-content:center;padding:48px 20px;" +
  "background:#17130f;color:#f3ead9;" +
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;" +
  "text-align:center;box-sizing:border-box}" +
  "@media (prefers-color-scheme:light){body{background:#faf5ea;color:#1b1712}}" +
  "h1{font-size:1.5rem;margin:0 0 12px}" +
  "p{max-width:40ch;margin:0 0 24px;line-height:1.5}" +
  "a{color:inherit;font-weight:700;text-decoration:underline}" +
  "</style></head><body>" +
  "<h1>You're offline right now</h1>" +
  "<p>This page isn't saved on your device yet, so we can't show it without " +
  "a connection. Everything comes back the moment you're online.</p>" +
  '<p><a href="/">Go home</a></p>' +
  "</body></html>";

/**
 * Event listener for service worker 'install' phase.
 * Opens the cache and adds all required static assets to it.
 *
 * @param {!ExtendableEvent} event The install event object.
 */
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => {
        /* Per-asset add(), never addAll(). addAll() is all-or-nothing: one URL
           the host answers with a non-2xx status rejects the entire batch, and
           the .catch() that used to sit here turned that into a console warning
           nobody reads -- the worker still installed, still called skipWaiting,
           and reported healthy with an empty precache. Runtime
           stale-while-revalidate hid it, because pages a visitor had already
           opened were cached anyway; the hole only showed up offline, where
           /offline.html was missing. A failure now costs exactly one asset. */
        return Promise.all(
          ASSETS_TO_CACHE.map((url) =>
            cache.add(url).catch((err) => {
              console.warn("Service worker could not precache " + url + ":", err);
            })
          )
        );
      })
      .then(() => self.skipWaiting())
  );
});

/**
 * Event listener for service worker 'activate' phase.
 * Deletes old caches that do not match the current CACHE_NAME.
 *
 * @param {!ExtendableEvent} event The activate event object.
 */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Navigation Preload: lets the browser start the network request for a
      // navigation *in parallel* with the service worker booting up, instead
      // of waiting for the SW to spin up before the fetch even starts. Pure
      // win for the network-first HTML path below -- shaves the SW startup
      // cost off every page load. Safe no-op where unsupported (iOS Safari).
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch (e) {
          /* not fatal -- fall back to a normal fetch */
        }
      }
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
      // Self-heal a precache that came up without /offline.html -- the one
      // asset this worker exists to have ready, and the one whose absence
      // the fetch handler above has to synthesize a page around. install's
      // per-asset add() already logs a failure here; this gives it another
      // chance every time the worker activates, rather than only at the one
      // moment the original install ran.
      try {
        const cache = await caches.open(CACHE_NAME);
        const hasOfflinePage = await cache.match("/offline.html");
        if (!hasOfflinePage) {
          await cache.add("/offline.html").catch((err) => {
            console.warn("Service worker could not precache /offline.html on retry:", err);
          });
        }
      } catch (err) {
        /* not fatal -- the fetch handler's synthesized fallback still covers this */
      }
      await self.clients.claim();
    })()
  );
});

/**
 * Returns true when a Response is eligible to be written into Cache Storage.
 * Rejects non-200, opaque, redirect, error, and Cache-Control: no-store
 * responses so private or uncacheable payloads are never persisted.
 *
 * @param {?Response} response The network response to inspect.
 * @return {boolean}
 */
function isCacheableResponse(response) {
  if (
    !response ||
    response.status !== 200 ||
    response.type === "opaque" ||
    response.type === "opaqueredirect" ||
    response.type === "error" ||
    response.redirected
  ) {
    return false;
  }
  const cacheControl =
    response.headers && typeof response.headers.get === "function"
      ? response.headers.get("Cache-Control") || ""
      : "";
  const hasNoStore = cacheControl
    .split(",")
    .some((directive) => directive.trim().toLowerCase().split("=")[0].trim() === "no-store");
  if (hasNoStore) {
    return false;
  }
  return true;
}

/**
 * Event listener for service worker 'fetch' phase.
 * Leaves API, admin, private order/receipt no-store routes, and analytics-proxy
 * paths to the network, uses network-first for HTML navigations, uses
 * stale-while-revalidate with conditional revalidation for same-origin JS/CSS,
 * and uses stale-while-revalidate for other same-origin static assets (images,
 * fonts, etc.). Strips query parameters from the cache key to avoid mismatching.
 *
 * @param {!FetchEvent} event The fetch event object.
 */
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Dynamic endpoints and private no-store routes are never cached and never
  // intercepted. /.netlify/ (legacy serverless function paths, now retired)
  // and /api/ (the direct Cloudflare Worker Route, see workers/wrangler.toml)
  // return
  // per-request, often personalised, sometimes single-use payloads. Serving
  // one of those from the cache -- or writing one into it -- hands the next
  // shopper someone else's gift-card balance or a dead checkout session.
  // Returning BEFORE any caches.match/caches.put and before respondWith()
  // leaves them entirely to the network.
  //
  // /orders.html, /thank-you.html, and /order-status.html (and their clean-URL
  // equivalents) carry Cache-Control: no-store and Referrer-Policy: no-referrer
  // in _headers because they display order history or receipt
  // details; leave them strictly to the live network.
  //
  // /admin/ (the Sveltia CMS: admin/index.html, admin/config.yml and its
  // helper scripts) is on the list for a different reason. It is not
  // personalised, but it is the one part of the site where a stale copy
  // does real damage: the network-first branch below cached /admin/
  // navigations and config.yml on every visit, so an offline or flaky
  // connection could hand the owner an old editor with an old schema and
  // let it commit against today's data files. The CMS is a tool for the
  // owner, not a page for shoppers, and it has no offline story -- it
  // needs GitHub to do anything at all -- so it is never served from, or
  // written into, this cache. Bare /admin is matched too because _redirects
  // answers it with a 301 redirect to /admin/ and that first hop is what a
  // bookmark actually requests.
  if (
    url.pathname.startsWith("/.netlify/") ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/admin" ||
    url.pathname.startsWith("/admin/") ||
    url.pathname === "/orders.html" ||
    url.pathname === "/orders" ||
    url.pathname === "/thank-you.html" ||
    url.pathname === "/thank-you" ||
    url.pathname === "/order-status.html" ||
    url.pathname === "/order-status" ||
    url.pathname === "/welcome.html" ||
    url.pathname === "/welcome"
  ) {
    return;
  }

  // The analytics proxy (scripts/lib/analytics-proxy.js). Same-origin paths,
  // but not this site's code: they are proxied straight through to Umami
  // Cloud by site-worker/index.js. Left entirely to the browser.
  //
  // The send endpoint is a POST and the method guard above already skips it.
  // The SCRIPT is the reason this rule exists: it ends in .js, so without it
  // the network-first branch below would fetch it with `cache: "reload"` --
  // bypassing the browser's HTTP cache on EVERY page load, turning a script
  // Umami serves with `max-age=86400` into a real origin round trip per view
  // -- and would then write a third-party file into this site's own cache,
  // where the offline branch would keep serving it after a deploy.
  if (url.pathname.startsWith("/porch-light/")) {
    return;
  }

  // Handle local same-origin assets (exact origin equality, never string prefix)
  if (url.origin === self.location.origin) {
    const hadSearch = url.search !== "";
    url.search = "";
    if (url.pathname === "/index.html") url.pathname = "/";
    const cleanRequest = new Request(url.toString());

    // Determine if the request is an HTML page navigation or a code asset (JS, CSS).
    // Only precached JS/CSS (whose cache busts atomically via CACHE_NAME) use
    // stale-while-revalidate; non-precached JS/CSS (e.g. order-status.js,
    // embedded-checkout.js, buy-now.js) stay network-first so a deploy that
    // updates only a lazy script never serves 1-load-stale code alongside fresh HTML.
    const isNavigation =
      event.request.mode === "navigate" ||
      (event.request.headers.get("accept") &&
        event.request.headers.get("accept").includes("text/html"));
    const isCodeAsset = url.pathname.endsWith(".js") || url.pathname.endsWith(".css");
    // Locale dictionaries stay Network-First even when precached (/assets/js/locales/en.js)
    // so en.js, en-index.js, and es.js never mix pre-deploy and post-deploy key orders.
    const isPrecachedCodeAsset =
      isCodeAsset &&
      ASSETS_TO_CACHE.includes(url.pathname) &&
      !url.pathname.startsWith("/assets/js/locales/");

    if (isNavigation) {
      // Network-First strategy for HTML navigations: prefer live server data when online,
      // fall back to cache only when offline or connection is lost.
      event.respondWith(
        (async () => {
          try {
            // For navigations, a preloaded response (started in parallel with
            // the SW booting -- see 'activate') is already in flight; use it
            // instead of kicking off a second fetch.
            let response = await event.preloadResponse;
            if (!response) {
              // cache: "no-cache" forces conditional revalidation (If-None-Match /
              // ETag) with Cloudflare on every fetch instead of trusting a fresh
              // browser disk-cache entry, while still honoring 304 Not Modified.
              response = await fetch(event.request, { cache: "no-cache" });
            }
            if (isCacheableResponse(response)) {
              const responseClone = response.clone();
              const entry = hadSearch
                ? new Response(responseClone.body, {
                    status: responseClone.status,
                    statusText: responseClone.statusText,
                    headers: responseClone.headers
                  })
                : responseClone;
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(cleanRequest, entry);
              });
            }
            return response;
          } catch (err) {
            const cached = await caches.match(cleanRequest);
            // Last-resort offline fallback for navigations so users get the
            // branded shell instead of the browser's dinosaur error page.
            // A non-precached URL (any product page, a typo) used to get
            // index.html's markup under the requested path, where its
            // relative asset links 404 and it renders unstyled. offline.html
            // uses root-absolute paths and says what is going on.
            if (cached) return cached;
            const offlinePage = await caches.match("/offline.html");
            if (offlinePage) return offlinePage;
            // /offline.html itself is missing from the cache -- see
            // OFFLINE_FALLBACK_HTML above for why this no longer falls
            // through to index.html.
            return new Response(OFFLINE_FALLBACK_HTML, {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" }
            });
          }
        })()
      );
    } else if (isPrecachedCodeAsset) {
      // Stale-While-Revalidate strategy for precached same-origin CSS and JS:
      // serve cached entries immediately from CACHE_NAME to avoid render-blocking
      // origin round-trips, while running a conditional background fetch
      // ({ cache: "no-cache" }) so Cloudflare honors ETag/304 validation and
      // refreshes CACHE_NAME for subsequent loads.
      event.respondWith(
        caches
          .open(CACHE_NAME)
          .then((cache) =>
            cache.match(cleanRequest).then((cachedResponse) => {
              const revalidate = fetch(event.request, { cache: "no-cache" }).then((response) => {
                if (isCacheableResponse(response)) {
                  const responseClone = response.clone();
                  return cache
                    .put(cleanRequest, responseClone)
                    .catch(() => {})
                    .then(() => response);
                }
                return response;
              });

              if (cachedResponse) {
                const bgRevalidate = revalidate.catch(() => {
                  // Ignore background network errors when cache is available.
                });
                if (typeof event.waitUntil === "function") {
                  event.waitUntil(bgRevalidate);
                }
                return cachedResponse;
              }

              return revalidate.catch(() => Response.error());
            })
          )
          .catch(() => fetch(event.request, { cache: "no-cache" }).catch(() => Response.error()))
      );
    } else if (isCodeAsset) {
      // Network-First strategy for non-precached lazy JS/CSS so deployments
      // that only change lazy modules never pair fresh HTML with stale JS.
      event.respondWith(
        fetch(event.request, { cache: "no-cache" })
          .then((response) => {
            if (isCacheableResponse(response)) {
              const responseClone = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(cleanRequest, responseClone))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => caches.match(cleanRequest).then((cached) => cached || Response.error()))
      );
    } else {
      // Stale-While-Revalidate strategy for other static assets (images, fonts, etc.):
      // serve instantly from cache, update cache from network in background.
      event.respondWith(
        caches.match(cleanRequest).then((cachedResponse) => {
          const networkFetch = fetch(event.request).then((response) => {
            if (isCacheableResponse(response)) {
              const responseClone = response.clone();
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(cleanRequest, responseClone);
              });
            }
            return response;
          });

          if (cachedResponse) {
            networkFetch.catch(() => {
              // Ignore background network errors when cache is available.
            });
            return cachedResponse;
          }

          return networkFetch;
        })
      );
    }
  }
});

/**
 * @fileoverview Standalone mobile browser test suite for `sw.js` offline
 * guarantees, private cache isolation, and lazy-chunk graceful degradation.
 *
 * Verifies against real Chromium Cache Storage on a 390x844 mobile viewport
 * with a socket-tracked loopback server that is destroyed before offline checks:
 *   1. `/sw.js` registers, activates, claims the page, and precaches `/`,
 *      `/offline.html`, and `/shop.html` while keeping lazy `cart-drawer.js`
 *      out of the precache.
 *   2. Private routes bypassed by `sw.js` (`/api/*`, `/orders.html`,
 *      `/thank-you.html`, `/order-status.html`, `/welcome.html`, `/admin/`,
 *      `/porch-light/*`) and `Cache-Control: no-store` responses never enter
 *      Cache Storage.
 *   3. With CDP offline mode enabled and the origin server destroyed, an
 *      uncached navigation renders `/offline.html` with working links to
 *      `/shop.html` and `/` and zero horizontal overflow.
 *   4. Navigating to precached `/shop.html` while offline renders cleanly from
 *      Cache Storage with zero horizontal overflow.
 *   5. Triggering uncached lazy `cart-drawer.js` while offline via `.cart-toggle`
 *      produces zero uncaught `pageerror` events and renders
 *      `#yl-lazy-load-alert` with `role="alert"`.
 *
 * Run: node scripts/service-worker-offline.browser.test.js
 */

"use strict";

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow
} = require("./lib/mobile-viewport.js");

const REPO_ROOT = path.resolve(__dirname, "..");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED]: ${message}`);
  }
}

/**
 * Starts a local loopback static server with deterministic stub routes for
 * private/no-store verification and socket tracking so `kill()` destroys every
 * open connection before offline assertions run.
 *
 * @returns {Promise<{url: string, kill: function(): Promise<void>, close: function(): Promise<void>}>}
 */
function createTestServer() {
  const server = createStaticServer(REPO_ROOT, {
    headers: { "Service-Worker-Allowed": "/" },
    onRequest(req, res, { pathname }) {
      if (pathname === "/api/private-probe") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-cache"
        });
        res.end(JSON.stringify({ ok: true, private: true, source: "local-stub" }));
        return true;
      }
      if (pathname === "/porch-light/script.js") {
        res.writeHead(200, {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "no-cache"
        });
        res.end("window.__ylPorchLightStub = true;");
        return true;
      }
      if (pathname === "/order-status.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache"
        });
        res.end(
          '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
            "<title>Order Status</title></head><body><main>Order status stub</main></body></html>"
        );
        return true;
      }
      if (pathname === "/no-store-probe.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store"
        });
        res.end(
          '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
            "<title>No Store Probe</title></head><body><main>Private no-store payload</main></body></html>"
        );
        return true;
      }
      if (pathname === "/no-store-probe.js") {
        res.writeHead(200, {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "no-store"
        });
        res.end("window.__ylNoStoreScriptStub = true;");
        return true;
      }
      return false;
    }
  });

  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  let closed = false;
  function shutdown(destroySockets) {
    if (destroySockets) {
      sockets.forEach((socket) => socket.destroy());
      sockets.clear();
    }
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return listenLoopback(server, 0).then(() => ({
    url: `http://127.0.0.1:${server.address().port}`,
    kill: () => shutdown(true),
    close: () => shutdown(true)
  }));
}

/**
 * Reads every cached pathname across all Cache Storage buckets for the current origin.
 *
 * @param {import("puppeteer-core").Page} page
 * @returns {Promise<{cacheNames: string[], pathnames: string[]}>}
 */
async function readAllCachedPathnames(page) {
  return page.evaluate(async () => {
    const cacheNames = await caches.keys();
    const pathnames = new Set();
    for (const name of cacheNames) {
      const cache = await caches.open(name);
      const requests = await cache.keys();
      for (const req of requests) {
        try {
          pathnames.add(new URL(req.url).pathname);
        } catch {
          pathnames.add(req.url);
        }
      }
    }
    return {
      cacheNames,
      pathnames: Array.from(pathnames).sort()
    };
  });
}

async function runServiceWorkerOfflineTests() {
  console.log("==========================================================================");
  console.log("Starting Mobile Service Worker Offline & Cache Isolation Browser Suite");
  console.log("==========================================================================\n");

  const server = await createTestServer();
  const baseUrl = server.url;
  const screenshotDir = process.env.SW_OFFLINE_SCREENSHOT_DIR || "";
  console.log(`Local loopback static server active at ${baseUrl}\n`);

  let offlineMode = false;
  const browser = await launchBrowser({
    localOnly: { allowServiceWorkerScript: true },
    errorGuard: {
      ignoreFailedRequests: () => offlineMode
    }
  });
  const pageErrors = [];
  let passCount = 0;

  function pass(message) {
    passCount++;
    console.log(`  PASS [${passCount}]: ${message}`);
  }

  try {
    const page = await browser.newPage();
    const viewport = await applyPuppeteerMobileViewport(page);
    assert(
      viewport.width === 390 && viewport.height === 844,
      `Expected 390x844 mobile viewport, got ${viewport.width}x${viewport.height}`
    );

    page.on("pageerror", (err) => {
      pageErrors.push(err && err.message ? err.message : String(err));
    });

    // 1. Register /sw.js, await ready + active controller, and verify precache entries
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle0" });
    const swState = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) {
        return { supported: false, controlled: false, scriptURL: "" };
      }
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }
      return {
        supported: true,
        controlled: !!navigator.serviceWorker.controller,
        scriptURL:
          (navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL) ||
          (registration.active && registration.active.scriptURL) ||
          ""
      };
    });

    assert(swState.supported, "navigator.serviceWorker must be supported");
    assert(swState.controlled, "Page must be controlled by active /sw.js");
    assert(
      swState.scriptURL.endsWith("/sw.js"),
      `Expected active service worker /sw.js, got ${swState.scriptURL}`
    );
    pass("Registered /sw.js and confirmed active service worker controller on mobile viewport.");

    const precache = await readAllCachedPathnames(page);
    assert(precache.cacheNames.length > 0, "Expected at least one Cache Storage bucket");
    for (const requiredPath of ["/", "/offline.html", "/shop.html"]) {
      assert(
        precache.pathnames.includes(requiredPath),
        `Expected precached entry ${requiredPath} in Cache Storage; found: ${precache.pathnames.join(", ")}`
      );
    }
    assert(
      !precache.pathnames.includes("/assets/js/cart-drawer.js"),
      "Lazy chunk /assets/js/cart-drawer.js must not be precached on install"
    );
    pass(
      `Verified Cache Storage precaches /, /offline.html, and /shop.html (and omits lazy /assets/js/cart-drawer.js).`
    );

    // 2. Fetch private bypassed routes and Cache-Control: no-store responses,
    //    then assert none appear in Cache Storage.
    const privateAndNoStoreProbes = [
      { path: "/api/private-probe", headers: { Accept: "application/json" } },
      { path: "/orders.html", headers: { Accept: "text/html" } },
      { path: "/thank-you.html", headers: { Accept: "text/html" } },
      { path: "/order-status.html", headers: { Accept: "text/html" } },
      { path: "/welcome.html", headers: { Accept: "text/html" } },
      { path: "/admin/", headers: { Accept: "text/html" } },
      { path: "/porch-light/script.js", headers: {} },
      { path: "/no-store-probe.html", headers: { Accept: "text/html" } },
      { path: "/no-store-probe.js", headers: {} }
    ];

    const probeStatuses = await page.evaluate(async (probes) => {
      const results = [];
      for (const probe of probes) {
        const res = await fetch(probe.path, { headers: probe.headers, cache: "no-store" });
        await res.text();
        results.push({
          path: probe.path,
          status: res.status,
          cacheControl: res.headers.get("cache-control") || ""
        });
      }
      return results;
    }, privateAndNoStoreProbes);

    for (const result of probeStatuses) {
      assert(
        result.status === 200,
        `Expected HTTP 200 for ${result.path} before cache audit, got ${result.status}`
      );
    }

    // Also perform a real navigation to the no-store HTML probe to exercise navigation mode.
    await page.goto(`${baseUrl}/no-store-probe.html`, { waitUntil: "domcontentloaded" });
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });

    // Allow any async caches.open().then(cache.put) promises to settle before inspecting.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const postProbeCache = await readAllCachedPathnames(page);
    const forbiddenPaths = privateAndNoStoreProbes.map((p) => p.path);
    const leaked = postProbeCache.pathnames.filter(
      (cachedPath) =>
        forbiddenPaths.includes(cachedPath) ||
        cachedPath.startsWith("/api/") ||
        cachedPath === "/admin" ||
        cachedPath.startsWith("/admin/") ||
        cachedPath.startsWith("/porch-light/")
    );
    assert(
      leaked.length === 0,
      `Private or no-store entries leaked into Cache Storage: ${leaked.join(", ")}`
    );
    pass(
      "Verified /api/*, /orders.html, /thank-you.html, /order-status.html, /welcome.html, /admin/, /porch-light/*, and Cache-Control: no-store responses are absent from Cache Storage."
    );

    // 2b. Verify #sw-update-toast clearance on orders.html (expanded receipt lookup + footer) across viewports.
    for (const vp of [
      { width: 1280, height: 800, label: "1280x800" },
      { width: 400, height: 909, label: "400x909" },
      { width: 390, height: 667, label: "390x667" }
    ]) {
      const tPage = await browser.newPage();
      await tPage.setViewport({ width: vp.width, height: vp.height });
      await tPage.setBypassServiceWorker(true);
      await tPage.goto(`${baseUrl}/orders.html`, { waitUntil: "domcontentloaded" });
      await tPage.evaluate(async () => {
        if (typeof window.YL_LOAD_LAZY_STYLESHEET === "function") {
          await window.YL_LOAD_LAZY_STYLESHEET("sw-toast");
        }
        const d = document.getElementById("ordersReceiptLookup");
        if (d) d.open = true;
        const t = document.createElement("div");
        t.id = "sw-update-toast";
        t.className = "sw-update-toast visible";
        t.setAttribute("role", "status");
        t.innerHTML =
          '<span>A new version is available!</span><div class="sw-update-toast-actions"><button type="button" class="btn btn-sm btn-primary">Update now</button><button type="button" class="btn btn-sm btn-outline sw-update-toast-dismiss" aria-label="Dismiss">&times;</button></div>';
        (document.querySelector("main") || document.body).appendChild(t);
      });
      const clearance = await tPage.evaluate(() => {
        const t = document.getElementById("sw-update-toast");
        const bodyPad = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
        const tr = t.getBoundingClientRect();
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
        const lastLink = [...document.querySelectorAll("footer a")].pop();
        const lr = lastLink ? lastLink.getBoundingClientRect() : null;
        return {
          bodyPad,
          toastTop: Math.round(tr.top),
          lastLinkBottom: lr ? Math.round(lr.bottom) : 0,
          toastRightAligned: window.innerWidth >= 768 ? tr.left > window.innerWidth * 0.4 : true
        };
      });
      assert(
        clearance.bodyPad >= 80 &&
          clearance.toastRightAligned &&
          clearance.lastLinkBottom <= clearance.toastTop + 2,
        `sw-update-toast clearance failed @${vp.label}: ${JSON.stringify(clearance)}`
      );
      await tPage.close();
    }
    pass(
      "Verified #sw-update-toast clears expanded orders.html and footer links at 1280x800, 400x909, and 390x667."
    );

    // 3. Enable CDP offline mode AND destroy the origin server so only Cache Storage can respond.
    offlineMode = true;
    await page.setOfflineMode(true);
    await server.kill();

    // 4. Navigate to an uncached URL while offline -> must render /offline.html with 0px overflow.
    await page.goto(`${baseUrl}/uncached-offline-check-page.html`, {
      waitUntil: "domcontentloaded"
    });
    const offlinePageCheck = await page.evaluate(() => {
      const h1 = document.querySelector("h1");
      const shopLink = document.querySelector('a[href="/shop.html"]');
      const homeLink = document.querySelector('a[href="/"]');
      const isVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      return {
        title: document.title,
        heading: h1 ? h1.textContent.trim() : "",
        hasShopLink: isVisible(shopLink),
        hasHomeLink: isVisible(homeLink)
      };
    });
    assert(
      offlinePageCheck.title.toLowerCase().includes("offline"),
      `Expected offline page title, got "${offlinePageCheck.title}"`
    );
    assert(
      offlinePageCheck.heading.toLowerCase().includes("offline"),
      `Expected offline page heading, got "${offlinePageCheck.heading}"`
    );
    assert(offlinePageCheck.hasShopLink, "Expected visible /shop.html link on /offline.html");
    assert(offlinePageCheck.hasHomeLink, "Expected visible / link on /offline.html");

    const offlineOverflow = await measureHorizontalOverflow(page);
    assert(
      !offlineOverflow.hasOverflow,
      `Expected zero horizontal overflow on /offline.html at 390x844, got ${offlineOverflow.overflowPx}px (${JSON.stringify(offlineOverflow.offenders)})`
    );
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "sw-offline-fallback.png") });
    }
    pass(
      "Offline uncached navigation rendered /offline.html with /shop.html and / links and 0px mobile horizontal overflow."
    );

    // 5. Navigate to precached /shop.html while offline (clicking the link on /offline.html).
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.click('a[href="/shop.html"]')
    ]);
    await page.waitForSelector("#main-content .cart-toggle, header .cart-toggle", {
      timeout: 5000
    });
    // Wait for any cross-document View Transition to finish before clicking;
    // Cache Storage serves /shop.html fast enough that ::view-transition still
    // covers the viewport and hit-tests as <html> during the crossfade.
    await page.evaluate(async () => {
      if (document.activeViewTransition && document.activeViewTransition.finished) {
        await document.activeViewTransition.finished.catch(() => {});
      }
      const vtAnims = document
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.pseudoElement?.startsWith("::view-transition"));
      await Promise.all(vtAnims.map((a) => a.finished.catch(() => {})));
    });

    const shopOfflineCheck = await page.evaluate(() => {
      const h1 = document.querySelector("h1");
      const cartToggle = document.querySelector(".cart-toggle");
      return {
        pathname: window.location.pathname,
        title: document.title,
        heading: h1 ? h1.textContent.trim() : "",
        hasCartToggle: !!cartToggle
      };
    });
    assert(
      shopOfflineCheck.pathname === "/shop.html",
      `Expected pathname /shop.html, got ${shopOfflineCheck.pathname}`
    );
    assert(
      shopOfflineCheck.title.toLowerCase().includes("shop"),
      `Expected shop page title from cache, got "${shopOfflineCheck.title}"`
    );
    assert(shopOfflineCheck.hasCartToggle, "Expected .cart-toggle button on cached /shop.html");

    const shopOverflow = await measureHorizontalOverflow(page);
    assert(
      !shopOverflow.hasOverflow,
      `Expected zero horizontal overflow on cached /shop.html at 390x844, got ${shopOverflow.overflowPx}px (${JSON.stringify(shopOverflow.offenders)})`
    );
    pass(
      "Offline navigation to precached /shop.html rendered cleanly from cache with 0px overflow."
    );

    // 6. Trigger uncached lazy chunk (cart-drawer.js) while offline -> #yl-lazy-load-alert with role="alert".
    const cacheBeforeCartClick = await readAllCachedPathnames(page);
    assert(
      !cacheBeforeCartClick.pathnames.includes("/assets/js/cart-drawer.js"),
      "cart-drawer.js must remain uncached before triggering offline lazy load"
    );

    await page.click(".cart-toggle");
    await page.waitForFunction(
      () => {
        const el = document.getElementById("yl-lazy-load-alert");
        return !!(el && !el.hidden && el.textContent && el.textContent.trim().length > 0);
      },
      { timeout: 5000 }
    );

    const lazyAlertState = await page.evaluate(() => {
      const el = document.getElementById("yl-lazy-load-alert");
      const rect = el ? el.getBoundingClientRect() : null;
      return {
        exists: !!el,
        role: el ? el.getAttribute("role") : null,
        hidden: el ? el.hidden : true,
        text: el ? el.textContent.trim() : "",
        visible: !!(rect && rect.width > 0 && rect.height > 0)
      };
    });
    assert(lazyAlertState.exists, "Expected #yl-lazy-load-alert to be created");
    assert(
      lazyAlertState.role === "alert",
      `Expected #yl-lazy-load-alert role="alert", got "${lazyAlertState.role}"`
    );
    assert(
      !lazyAlertState.hidden && lazyAlertState.visible,
      "Expected #yl-lazy-load-alert to be visible when cart-drawer.js fails offline"
    );
    assert(lazyAlertState.text.length > 0, "Expected non-empty alert copy in #yl-lazy-load-alert");
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "sw-offline-lazy-alert.png") });
    }
    pass(
      `Offline click on .cart-toggle rendered #yl-lazy-load-alert (role="alert"): "${lazyAlertState.text}".`
    );

    assert(
      pageErrors.length === 0,
      `Expected 0 uncaught pageerror events, got ${pageErrors.length}: ${pageErrors.join(" | ")}`
    );
    pass("Zero uncaught pageerror events occurred across the entire offline session.");

    console.log("\n==========================================================================");
    console.log(`ALL ${passCount} MOBILE SERVICE WORKER OFFLINE CHECKS PASSED!`);
    console.log("==========================================================================\n");
  } finally {
    await browser.close();
    await server.close();
  }
}

runServiceWorkerOfflineTests().catch((err) => {
  console.error("Fatal error in service-worker-offline.browser.test.js:", err);
  process.exit(1);
});

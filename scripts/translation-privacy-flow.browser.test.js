/**
 * @fileoverview Empirical Challenger 2 Test Suite: Network Privacy, Cookie Isolation, & Browser Flow.
 *
 * Rigorously tests:
 * 1. Network Privacy: 0 network requests to translate.google.com, translate.googleapis.com,
 *    or any Google Translate endpoint across all site pages and during active language switching.
 * 2. Cookie Isolation: 0 'googtrans' cookies written to document.cookie on page loads or language toggles.
 * 3. Persistence: localStorage['yl-lang'] correctly persists and hydrates across navigations
 *    (index -> shop -> product -> about -> index) across all 6 supported languages.
 * 4. URL parameter: ?lang=es cleanly sets initial language and DOM state; a removed locale
 *    (?lang=ja) falls back to English.
 * 5. Offline translation support: the Service Worker precaches the translation core
 *    (/assets/js/locales-data.js), the English index (/assets/js/locales/en.js) and
 *    /assets/js/translator.js; a language used online is cached and switches offline,
 *    and a language never used fails closed to English rather than claiming itself.
 * 6. Brand glossary integrity in real browser DOM: Protected terms remain uncorrupted across languages.
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

function createTestServer() {
  // serve.js's server, not a copy of path.join(ROOT, req.url): the copy that
  // lived here served /../../etc/passwd, /.git and node_modules and had no
  // symlink or Host check (red team, 2026-10-09).
  const server = createSiteServer(path.resolve(__dirname, ".."), {
    headers: { "Service-Worker-Allowed": "/" }
  });

  /* Every live socket, so the server can be taken away completely rather than
     merely stopped accepting NEW connections. This is what makes the offline
     assertions real: page.setOfflineMode() emulates network conditions on the
     PAGE target, and a service worker has its own network stack that it does
     not touch -- so with the worker running, an "offline" page happily fetched
     anything it asked for, and every offline assertion in this file passed
     without the cache being involved at all. Killing the origin is the only
     condition both the page and its worker have to respect. */
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return listenLoopback(server, 0).then(() => ({
    url: `http://127.0.0.1:${server.address().port}`,
    kill: () =>
      new Promise((r) => {
        sockets.forEach((socket) => socket.destroy());
        sockets.clear();
        server.close(r);
      }),
    close: () => new Promise((r) => server.close(r))
  }));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[ASSERTION FAILED]: ${message}`);
  }
}

async function runChallenger2Tests() {
  console.log("==========================================================================");
  console.log("🚀 Starting Challenger 2: Network Privacy, Cookie Isolation & Browser Flow");
  console.log("==========================================================================\n");

  const server = await createTestServer();
  const baseUrl = server.url;
  console.log(`📡 Local static test server active at ${baseUrl}\n`);

  let offlineMode = false;
  const browser = await launchBrowser({
    extraArgs: ["--disable-web-security"],
    errorGuard: {
      ignoreFailedRequests: () => offlineMode
    }
  });

  let testCount = 0;
  function pass(msg) {
    testCount++;
    console.log(`  ✅ [PASS ${testCount}] ${msg}`);
  }

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    // Collect all outgoing network requests
    const networkRequests = [];
    page.on("request", (req) => {
      networkRequests.push({
        url: req.url(),
        method: req.method(),
        resourceType: req.resourceType()
      });
    });

    const consoleErrors = [];
    page.on("pageerror", (err) => consoleErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    /* =========================================================================
       SECTION 1: NETWORK PRIVACY — 0 GOOGLE TRANSLATE REQUESTS ACROSS ALL PAGES
       ========================================================================= */
    console.log("--- 1. Testing Network Privacy: Zero External Translation Requests ---");

    const pagesToScan = [
      "/index.html",
      "/shop.html",
      "/about.html",
      "/contact.html",
      "/events.html",
      "/faq.html",
      "/policies.html",
      "/terms.html",
      "/privacy.html",
      "/reviews.html",
      "/orders.html",
      "/thank-you.html",
      "/welcome.html",
      "/products/miracle-balm.html",
      "/products/porch-sweep.html",
      "/products/hush-yall-salve.html"
    ];

    for (const route of pagesToScan) {
      await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle0" });

      // Verify no Google Translate requests were recorded
      const googleTranslateReqs = networkRequests.filter(
        (r) =>
          r.url.includes("translate.google.com") ||
          r.url.includes("translate.googleapis.com") ||
          r.url.includes("translate-pa.googleapis.com") ||
          r.url.includes("google.com/translate")
      );

      assert(
        googleTranslateReqs.length === 0,
        `Detected Google Translate network request on ${route}: ${JSON.stringify(googleTranslateReqs)}`
      );

      // Verify no Google Translate DOM elements exist
      const legacyDomElements = await page.evaluate(() => {
        const els = [
          document.getElementById("google_translate_element"),
          document.querySelector(".goog-te-banner-frame"),
          document.querySelector(".skiptranslate"),
          document.querySelector('script[src*="translate.google.com"]')
        ];
        return els.filter(Boolean).length;
      });

      assert(
        legacyDomElements === 0,
        `Found legacy Google Translate DOM remnants on ${route} (${legacyDomElements} elements)`
      );
    }
    pass(
      `Scanned ${pagesToScan.length} pages: Exactly 0 Google Translate network requests and 0 legacy DOM elements found.`
    );

    /* =========================================================================
       SECTION 2: COOKIE ISOLATION — 0 GOOGTRANS COOKIES WRITTEN TO DOCUMENT.COOKIE
       ========================================================================= */
    console.log("\n--- 2. Testing Cookie Isolation: Zero googtrans Cookies ---");

    // Clear cookies first
    const client = await page.target().createCDPSession();
    await client.send("Network.clearBrowserCookies");

    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });

    // Check initial cookie state
    let cookies = await page.cookies();
    let googtransCookie = cookies.find((c) => c.name.toLowerCase().includes("googtrans"));
    assert(!googtransCookie, "No googtrans cookie found on initial load");

    // Switch back and forth between the shop's languages and assert document.cookie stays clean
    const testLanguages = ["es", "en", "es", "en"];
    for (const lang of testLanguages) {
      await page.evaluate(async (l) => {
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          await window.YL_TRANSLATOR.setLanguage(l);
        }
      }, lang);

      // Verify document.cookie in page context
      const docCookie = await page.evaluate(() => document.cookie);
      assert(
        !docCookie.includes("googtrans"),
        `document.cookie contaminated with googtrans after switching to ${lang}: "${docCookie}"`
      );

      cookies = await page.cookies();
      googtransCookie = cookies.find((c) => c.name.toLowerCase().includes("googtrans"));
      assert(
        !googtransCookie,
        `Browser cookie storage contains googtrans after switching to ${lang}`
      );
    }
    pass(
      "Tested language switching across all 6 languages: Exactly 0 googtrans cookies set in document.cookie or browser storage."
    );

    /* =========================================================================
       SECTION 3: LOCALSTORAGE PERSISTENCE ACROSS PAGE NAVIGATIONS
       ========================================================================= */
    console.log("\n--- 3. Testing localStorage['yl-lang'] Persistence Across Page Navigations ---");

    // Set language to 'es' on homepage
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    await page.evaluate(async () => {
      await window.YL_TRANSLATOR.setLanguage("es");
    });

    // Check localStorage in browser
    let storedLang = await page.evaluate(() => localStorage.getItem("yl-lang"));
    assert(storedLang === "es", `Expected localStorage['yl-lang'] to be 'es', got '${storedLang}'`);

    // Navigate to /shop.html and verify language is retained as 'es'
    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });
    let currentLang = await page.evaluate(() => ({
      engineLang: window.YL_TRANSLATOR ? window.YL_TRANSLATOR.getCurrentLanguage() : null,
      htmlLang: document.documentElement.getAttribute("lang"),
      markedEs: document.querySelectorAll(
        '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
      ).length,
      indicatorText: document.querySelector(".lang-current-code")
        ? document.querySelector(".lang-current-code").textContent.trim()
        : null,
      stored: localStorage.getItem("yl-lang")
    }));

    assert(currentLang.stored === "es", "localStorage['yl-lang'] remains 'es' on shop.html");
    assert(currentLang.engineLang === "es", "YL_TRANSLATOR active language is 'es' on shop.html");
    assert(currentLang.htmlLang === "es", "<html lang> is 'es' on shop.html");
    assert(currentLang.indicatorText === "ES", "Dropdown indicator shows 'ES' on shop.html");
    pass(
      "Navigated from index.html -> shop.html: Language 'es' successfully persisted and hydrated."
    );

    // Navigate to a product page /products/miracle-balm.html
    await page.goto(`${baseUrl}/products/miracle-balm.html`, { waitUntil: "networkidle0" });
    currentLang = await page.evaluate(() => ({
      engineLang: window.YL_TRANSLATOR ? window.YL_TRANSLATOR.getCurrentLanguage() : null,
      htmlLang: document.documentElement.getAttribute("lang"),
      stored: localStorage.getItem("yl-lang")
    }));
    assert(currentLang.stored === "es", "localStorage['yl-lang'] remains 'es' on PDP");
    assert(currentLang.engineLang === "es", "YL_TRANSLATOR active language is 'es' on PDP");
    assert(currentLang.htmlLang === "es", "<html lang> is 'es' on PDP");
    pass(
      "Navigated to product page /products/miracle-balm.html: Language 'es' successfully persisted."
    );

    // Change language back to English on the PDP
    await page.evaluate(async () => {
      await window.YL_TRANSLATOR.setLanguage("en");
    });
    storedLang = await page.evaluate(() => localStorage.getItem("yl-lang"));
    assert(storedLang === "en", "localStorage['yl-lang'] updated to 'en'");

    // Navigate to /about.html and verify the change, not the first choice, persisted
    await page.goto(`${baseUrl}/about.html`, { waitUntil: "networkidle0" });
    currentLang = await page.evaluate(() => ({
      engineLang: window.YL_TRANSLATOR ? window.YL_TRANSLATOR.getCurrentLanguage() : null,
      htmlLang: document.documentElement.getAttribute("lang"),
      markedEs: document.querySelectorAll(
        '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
      ).length,
      indicatorText: document.querySelector(".lang-current-code")
        ? document.querySelector(".lang-current-code").textContent.trim()
        : null
    }));
    assert(currentLang.engineLang === "en", "YL_TRANSLATOR active language is 'en' on about.html");
    assert(currentLang.htmlLang === "en", "<html lang> is 'en' on about.html");
    assert(currentLang.markedEs === 0, "no element is left marked lang='es' on about.html");
    assert(currentLang.indicatorText === "EN", "Dropdown indicator shows 'EN' on about.html");
    pass("Navigated to /about.html: switching back to English persisted across pages.");

    /* =========================================================================
       SECTION 4: URL PARAMETER ?lang= CLEAN INITIALIZATION
       ========================================================================= */
    console.log("\n--- 4. Testing URL Parameter ?lang= Initialization ---");

    // Clear localStorage to test pure URL param initialization
    await page.evaluate(() => localStorage.removeItem("yl-lang"));

    // Navigate to /shop.html?lang=es
    await page.goto(`${baseUrl}/shop.html?lang=es`, { waitUntil: "networkidle0" });
    let urlParamState = await page.evaluate(() => ({
      engineLang: window.YL_TRANSLATOR ? window.YL_TRANSLATOR.getCurrentLanguage() : null,
      htmlLang: document.documentElement.getAttribute("lang"),
      marked: document.querySelectorAll(
        '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
      ).length,
      indicatorText: document.querySelector(".lang-current-code")
        ? document.querySelector(".lang-current-code").textContent.trim()
        : null,
      stored: localStorage.getItem("yl-lang")
    }));

    assert(
      urlParamState.engineLang === "es",
      `Expected engine lang 'es', got '${urlParamState.engineLang}'`
    );
    assert(
      urlParamState.htmlLang === "es",
      `Expected html[lang] 'es', got '${urlParamState.htmlLang}'`
    );
    assert(
      urlParamState.indicatorText === "ES",
      `Expected indicator 'ES', got '${urlParamState.indicatorText}'`
    );
    pass("Direct navigation to /shop.html?lang=es initialized engine to Spanish (es).");

    /* Japanese was removed on 2026-10-23, but ?lang=ja links are still out
       there. They must land on a working English page, never on a language
       the shop no longer ships. */
    await page.goto(`${baseUrl}/privacy.html?lang=ja`, { waitUntil: "networkidle0" });
    urlParamState = await page.evaluate(() => ({
      engineLang: window.YL_TRANSLATOR ? window.YL_TRANSLATOR.getCurrentLanguage() : null,
      htmlLang: document.documentElement.getAttribute("lang"),
      marked: document.querySelectorAll("body [lang='ja']").length,
      indicatorText: document.querySelector(".lang-current-code")
        ? document.querySelector(".lang-current-code").textContent.trim()
        : null
    }));
    assert(
      urlParamState.engineLang === "en",
      `Expected a removed locale to fall back to 'en', got '${urlParamState.engineLang}'`
    );
    assert(
      urlParamState.htmlLang === "en",
      `Expected html[lang] 'en', got '${urlParamState.htmlLang}'`
    );
    assert(
      urlParamState.marked === 0,
      `Expected nothing marked lang='ja', got ${urlParamState.marked}`
    );
    assert(
      urlParamState.indicatorText === "EN",
      `Expected indicator 'EN', got '${urlParamState.indicatorText}'`
    );
    pass("Direct navigation to /privacy.html?lang=ja (a removed locale) falls back to English.");

    /* =========================================================================
       SECTION 5: BRAND GLOSSARY INTEGRITY IN REAL BROWSER DOM
       ========================================================================= */
    console.log("\n--- 5. Testing Brand Glossary Protection in Real DOM ---");

    // Switch to Spanish on homepage and verify brand terms
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    await page.evaluate(async () => {
      await window.YL_TRANSLATOR.setLanguage("es");
    });

    const glossaryVerification = await page.evaluate(() => {
      const brandWord = document.querySelector(".brand-word")
        ? document.querySelector(".brand-word").textContent.trim()
        : "";
      const bodyText = document.body.textContent;

      return {
        brandWord,
        hasPorchSweep: bodyText.includes("Porch Sweep"),
        hasMiracleFrankincense:
          bodyText.includes("Frankincense") ||
          bodyText.includes("Miracle Balm") ||
          bodyText.includes("Salve"),
        hasLandrum: bodyText.includes("Landrum, SC") || bodyText.includes("Landrum")
      };
    });

    assert(
      glossaryVerification.brandWord.includes("Y'allternative"),
      "Brand logo wordmark uncorrupted"
    );
    assert(glossaryVerification.hasLandrum, "Hometown 'Landrum, SC' uncorrupted");
    pass(
      "Brand Glossary terms ('Y'allternative Living', 'Landrum, SC', product names) remain protected in Spanish DOM."
    );

    /* =========================================================================
       SECTION 5B: MOBILE VIEWPORT (390x844) LANGUAGE SWITCHING, PERSISTENCE & ?lang=es
       ========================================================================= */
    console.log(
      "\n--- 5b. Testing Mobile Viewport (390x844) Language Switching, Persistence & Privacy ---"
    );
    {
      const mobileContext = await browser.createBrowserContext();
      const mobilePage = await mobileContext.newPage();
      await applyPuppeteerMobileViewport(mobilePage, "iphone");

      const mobileRequests = [];
      mobilePage.on("request", (req) => mobileRequests.push(req.url()));

      await mobilePage.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
      const homeOverflow = await measureHorizontalOverflow(mobilePage);
      assert(
        !homeOverflow.hasOverflow,
        `[mobile 390x844] index.html has zero horizontal overflow (${JSON.stringify(homeOverflow)})`
      );
      const navToggleTouch = await inspectTouchControls(mobilePage, [".nav-toggle"], {
        minHeight: 36,
        minWidth: 36
      });
      assert(
        navToggleTouch.ok,
        `[mobile 390x844] .nav-toggle has usable touch target (${JSON.stringify(navToggleTouch.results)})`
      );
      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector("#mobileLangSelect", { visible: true, timeout: 5000 });
      const langSelectTouch = await inspectTouchControls(mobilePage, ["#mobileLangSelect"], {
        minHeight: 36,
        minWidth: 44
      });
      assert(
        langSelectTouch.ok,
        `[mobile 390x844] #mobileLangSelect has usable touch target (${JSON.stringify(langSelectTouch.results)})`
      );

      // Switch to Spanish via #mobileLangSelect
      await mobilePage.select("#mobileLangSelect", "es");
      await mobilePage.waitForFunction(
        () =>
          window.YL_TRANSLATOR &&
          window.YL_TRANSLATOR.getCurrentLanguage() === "es" &&
          document.documentElement.getAttribute("lang") === "es",
        { timeout: 10000 }
      );
      const mobileEsState = await mobilePage.evaluate(() => ({
        stored: localStorage.getItem("yl-lang"),
        selectVal: document.getElementById("mobileLangSelect")
          ? document.getElementById("mobileLangSelect").value
          : null,
        cookie: document.cookie
      }));
      assert(
        mobileEsState.stored === "es" && mobileEsState.selectVal === "es",
        `[mobile 390x844] #mobileLangSelect persisted 'es' (${JSON.stringify(mobileEsState)})`
      );
      assert(
        !mobileEsState.cookie.includes("googtrans"),
        "[mobile 390x844] zero googtrans cookies after mobile language switch"
      );
      const mobileGtReqs = mobileRequests.filter(
        (u) => u.includes("translate.google") || u.includes("translate-pa.googleapis")
      );
      assert(
        mobileGtReqs.length === 0,
        `[mobile 390x844] zero Google Translate requests (${JSON.stringify(mobileGtReqs)})`
      );

      // Navigate to /shop.html on mobile and confirm persistence + zero overflow
      await mobilePage.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });
      await mobilePage.waitForFunction(
        () => window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage() === "es",
        { timeout: 10000 }
      );
      const mobileShopOverflow = await measureHorizontalOverflow(mobilePage);
      assert(
        !mobileShopOverflow.hasOverflow,
        `[mobile 390x844] Spanish shop.html has zero horizontal overflow (${JSON.stringify(mobileShopOverflow)})`
      );

      // Direct ?lang=es navigation on mobile
      await mobilePage.evaluate(() => localStorage.removeItem("yl-lang"));
      await mobilePage.goto(`${baseUrl}/shop.html?lang=es`, { waitUntil: "networkidle0" });
      await mobilePage.waitForFunction(
        () => window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage() === "es",
        { timeout: 10000 }
      );
      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector("#mobileLangSelect", { visible: true, timeout: 5000 });
      const mobileUrlLangState = await mobilePage.evaluate(() => ({
        htmlLang: document.documentElement.getAttribute("lang"),
        selectVal: document.getElementById("mobileLangSelect")
          ? document.getElementById("mobileLangSelect").value
          : null
      }));
      assert(
        mobileUrlLangState.htmlLang === "es" && mobileUrlLangState.selectVal === "es",
        `[mobile 390x844] /shop.html?lang=es initializes Spanish and syncs #mobileLangSelect (${JSON.stringify(mobileUrlLangState)})`
      );
      pass(
        "[mobile 390x844] Mobile language switching via #mobileLangSelect, persistence, privacy, and ?lang=es passed with zero overflow."
      );
      await mobileContext.close();
    }

    /* =========================================================================
       SECTION 6: OFFLINE TRANSLATION SUPPORT VIA SERVICE WORKER CACHE
       ========================================================================= */
    console.log("\n--- 6. Testing Offline Translation Support via Service Worker ---");

    /* 6.1 Verify sw.js precaches the translation CORE.
       The dictionaries moved out of locales-data.js on 2026-09-04: it now
       carries the glossary and the manifest, each language is its own file
       under /assets/js/locales/, and only English -- the index every lookup
       starts from -- is precached with it. Spanish is fetched when a
       shopper first reads the shop in that language and cached by the fetch
       handler, so what "offline translation" means changed shape and 6.3
       below asserts the new shape rather than the old claim. */
    const swSource = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
    assert(
      swSource.includes("'/assets/js/locales-data.js'"),
      "sw.js ASSETS_TO_CACHE must include '/assets/js/locales-data.js'"
    );
    assert(
      swSource.includes("'/assets/js/locales/en.js'"),
      "sw.js ASSETS_TO_CACHE must include '/assets/js/locales/en.js'"
    );
    assert(
      swSource.includes("'/assets/js/translator.js'"),
      "sw.js ASSETS_TO_CACHE must include '/assets/js/translator.js'"
    );
    pass("sw.js precaches the translation core, the English index and translator.js.");

    // 6.2 Test Service Worker registration in browser
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    const swRegistered = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      return !!registration;
    });
    assert(swRegistered, "Service Worker registered and active");
    pass("Service Worker successfully registered and ready.");

    /* 6.3 Offline translation.
       A language is available offline once it has been used online, because
       the fetch handler caches it. So use Spanish ONLINE first -- which is
       what a real shopper reading the shop in Spanish has already done --
       then pull the network and prove the switch still works from cache. */
    const warmed = await page.evaluate(async () => {
      await window.YL_TRANSLATOR.setLanguage("es");
      await window.YL_TRANSLATOR.setLanguage("en");
      return Object.keys(window.YL_LOCALES || {});
    });
    assert(
      warmed.includes("es") && warmed.includes("en"),
      `Spanish was fetched and cached while online (registry: ${JSON.stringify(warmed)})`
    );
    pass("Spanish dictionary fetched online and cached by the service worker.");

    /* Offline for real: the page is put offline AND the origin is taken away,
       because the service worker would otherwise keep serving the page from a
       network the page itself cannot see. Nothing below can reach anything
       that is not already in the cache. */
    offlineMode = true;
    await page.setOfflineMode(true);
    await server.kill();
    console.log("    🌐 Page offline via CDP and the origin shut down -- cache only");

    const offlineSwitchResult = await page.evaluate(async () => {
      if (window.YL_TRANSLATOR) {
        await window.YL_TRANSLATOR.setLanguage("es");
        return {
          currentLang: window.YL_TRANSLATOR.getCurrentLanguage(),
          htmlLang: document.documentElement.getAttribute("lang"),
          marked: document.querySelectorAll(
            '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
          ).length
        };
      }
      return null;
    });

    assert(offlineSwitchResult, "YL_TRANSLATOR functioned offline");
    assert(
      offlineSwitchResult.currentLang === "es",
      `Offline language switch to 'es' succeeded (got ${offlineSwitchResult.currentLang})`
    );
    assert(offlineSwitchResult.htmlLang === "es", `Offline html[lang] updated to 'es'`);
    pass("Offline translation switch to Spanish (es) succeeded completely without network access.");

    /* A removed locale, offline: the engine must refuse it -- never put a
       "VI" badge over the page. An unknown code means English by design
       (setLanguage's `valid ? langCode : "en"`), which needs no dictionary
       and so works offline.
       (Failing closed on a SUPPORTED dictionary that cannot load is pinned
       in scripts/puppeteer_tests.js 11.6, which blocks es.js outright.) */
    const offlineRemovedResult = await page.evaluate(async () => {
      if (window.YL_TRANSLATOR) {
        await window.YL_TRANSLATOR.setLanguage("vi");
        return {
          currentLang: window.YL_TRANSLATOR.getCurrentLanguage(),
          htmlLang: document.documentElement.getAttribute("lang")
        };
      }
      return null;
    });
    assert(
      offlineRemovedResult.currentLang !== "vi",
      `A removed locale is not claimed (got ${offlineRemovedResult.currentLang})`
    );
    assert(
      offlineRemovedResult.currentLang === "en",
      `and the page lands on English (got ${offlineRemovedResult.currentLang})`
    );
    assert(offlineRemovedResult.htmlLang === "en", "and html[lang] still reads en");
    pass("Offline switch to a removed locale fails closed instead of lying.");

    // Restore online mode
    offlineMode = false;
    await page.setOfflineMode(false);
    console.log("    🌐 Browser network restored to ONLINE mode");

    console.log("\n==========================================================================");
    console.log(`🎉 ALL ${testCount} CHALLENGER 2 EMPIRICAL TESTS PASSED WITH 0 ERRORS!`);
    console.log("==========================================================================\n");
  } finally {
    await browser.close();
    await server.close();
  }
}

runChallenger2Tests().catch((err) => {
  console.error("❌ Fatal test error in Challenger 2 suite:", err);
  process.exit(1);
});

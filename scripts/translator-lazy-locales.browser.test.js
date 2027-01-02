/**
 * @fileoverview The dictionaries are one file per language, fetched on demand.
 *
 * Until 2026-09-04 every dictionary shipped in one precached bundle:
 * assets/js/locales-data.js, 234KB at 515 keys x 6 locales, downloaded in
 * full by every visitor -- and most visitors read the shop in English and
 * need none of it. At 713 keys x 9 locales that file would have been near
 * half a megabyte on a first paint.
 *
 * What ships now is a small core (glossary + manifest) plus
 * assets/js/locales/<code>.js, fetched the first time somebody actually reads
 * the shop in that language. This suite pins the three things that split has
 * to be true for:
 *
 *   1. An English visitor requests NO dictionary at all. This is the whole
 *      point, and it is the assertion that fails if someone folds the phrase
 *      data back into the core or preloads every language "just in case".
 *   2. Switching to Spanish fetches exactly es and en -- en because the
 *      matcher looks a node's text up in the English index first -- and the
 *      page then really translates.
 *   3. When the dictionary cannot be fetched, the page STAYS ENGLISH and the
 *      badge stays EN. Fail closed. A page that says ES over English copy is
 *      the exact defect the 2026-09-02 audit found in the first translator,
 *      and on-demand loading reintroduces the opportunity for it: there is
 *      now a network request between "the shopper clicked Español" and "the
 *      shop can render Español".
 *
 * Run: node scripts/translator-lazy-locales.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { waitForIntentionalCooldown } = require("./lib/browser-readiness.js");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const PORT = 0;
const SETTLE_TIMEOUT_MS = 12000;

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readNav(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("#navLinks a")).map((a) => a.textContent.trim())
  );
}

async function waitFor(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(100);
  }
}

/**
 * Every /assets/js/locales/<code>.js THE PAGE asked for, in request order.
 *
 * Filtered to script requests on purpose: the service worker precaches the
 * English index at install, and those fetches are the worker's, not the
 * page's. Counting them would make scenario 1 fail for a reason that has
 * nothing to do with what the page loaded.
 */
function trackLocaleRequests(page) {
  const seen = [];
  page.on("request", (req) => {
    if (req.resourceType() !== "script") return;
    const m = req.url().match(/\/assets\/js\/locales\/([a-z-]+)\.js/);
    if (m) seen.push(m[1]);
  });
  return seen;
}

function trackLazyCoreRequests(page) {
  const seen = [];
  page.on("request", (req) => {
    if (req.resourceType() !== "script") return;
    const m = req.url().match(/\/assets\/js\/(locales-data|translator-engine|translator-menu)\.js/);
    if (m) seen.push(m[1]);
  });
  return seen;
}

function countScriptTags(page, substring) {
  return page.evaluate(
    (sub) =>
      Array.from(document.querySelectorAll("script")).filter((s) =>
        (s.getAttribute("src") || s.src || "").includes(sub)
      ).length,
    substring
  );
}

async function main() {
  const server = await startStaticServer({ root: ROOT, port: PORT });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`\n=== Lazy per-locale dictionaries (${base}) ===\n`);

  const browser = await launchBrowser({
    errorGuard: {
      ignoreFailedRequests: [
        /\/assets\/js\/locales\/[a-z-]+\.js(?:$|\?)/,
        /\/assets\/js\/(?:translator-engine|translator-menu|locales-data)\.js(?:$|\?)/
      ]
    }
  });

  try {
    /* --------------------------------------------------------------
       1. The English visitor pays nothing.
       -------------------------------------------------------------- */
    console.log("Scenario 1: an English visit fetches ENGLISH shim + en.js and nothing else");
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const localeRequests = trackLocaleRequests(page);
      const lazyCoreRequests = trackLazyCoreRequests(page);
      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      /* Control first: the shim must actually be present, while the lazy
         glossary/manifest and non-English engine stay deferred on English. */
      const ready = await page.evaluate(() => ({
        hasShim: !!window.YL_TRANSLATOR,
        hasGlossary: !!window.YL_BRAND_GLOSSARY,
        hasManifest: !!window.YL_LOCALE_MANIFEST,
        hasEngine: !!window.__YL_TE,
        hasMenu: !!window.__YL_TM
      }));
      check("control: translator shim is present", ready.hasShim === true, JSON.stringify(ready));
      check(
        "lazy menu, engine, and locales-data globals are NOT loaded on an English visit",
        !ready.hasGlossary && !ready.hasManifest && !ready.hasEngine && !ready.hasMenu,
        JSON.stringify(ready)
      );
      check(
        "zero requests for locales-data.js, translator-menu.js, or translator-engine.js on /",
        lazyCoreRequests.length === 0,
        JSON.stringify(lazyCoreRequests)
      );

      /* English IS fetched, and must be: en.js carries the tpl.* templates
         that cart.js and main.js render on an English page. Shipping without
         it put the literal string "tpl.milestoneFirst" in the cart drawer.
         What must NOT be fetched is any of the other dictionaries. */
      check(
        "exactly one dictionary was requested, and it is en",
        localeRequests.length === 1 && localeRequests[0] === "en",
        JSON.stringify(localeRequests)
      );

      const registry = await page.evaluate(() => Object.keys(window.YL_LOCALES || {}));
      check(
        "the registry holds English alone",
        registry.length === 1 && registry[0] === "en",
        JSON.stringify(registry)
      );

      /* The thing the regression actually broke, asserted directly. */
      const rendered = await page.evaluate(() =>
        window.YL_TRANSLATOR.t("tpl.milestoneFirst", { amount: "$10.00", reward: "free shipping" })
      );
      check(
        "a tpl.* template renders English copy, not its own key",
        typeof rendered === "string" &&
          rendered.indexOf("tpl.") === -1 &&
          rendered.indexOf("$10.00") !== -1,
        JSON.stringify(rendered)
      );

      const pickerCodes = await page.evaluate(() =>
        (window.YL_TRANSLATOR.LANGUAGES || []).map((l) => l.code)
      );
      check(
        "the picker offers English and Spanish",
        JSON.stringify(pickerCodes) === JSON.stringify(["en", "es"]),
        JSON.stringify(pickerCodes)
      );

      /* Verify /shop.html also defers locales-data.js and translator-engine.js on English. */
      await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
      check(
        "zero requests for locales-data.js or translator-engine.js on /shop.html",
        lazyCoreRequests.length === 0,
        JSON.stringify(lazyCoreRequests)
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       2. Switching fetches exactly what it needs, and translates.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 2: switching to Spanish fetches lazy core + en-index + es and translates"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const localeRequests = trackLocaleRequests(page);
      const lazyCoreRequests = trackLazyCoreRequests(page);
      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      const before = await readNav(page);
      check(
        "control: nav is English to begin with",
        before.includes("Shop"),
        JSON.stringify(before)
      );

      await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      const nav = await waitFor(async () => {
        const labels = await readNav(page);
        return labels.includes("Tienda") ? labels : null;
      }, SETTLE_TIMEOUT_MS);
      check(
        "the nav is Spanish after the switch",
        nav !== null,
        JSON.stringify(await readNav(page))
      );

      const sortedCore = lazyCoreRequests.slice().sort();
      check(
        "switching to Spanish fetches locales-data.js, translator-engine.js, and translator-menu.js once each",
        sortedCore.length === 3 &&
          sortedCore[0] === "locales-data" &&
          sortedCore[1] === "translator-engine" &&
          sortedCore[2] === "translator-menu",
        JSON.stringify(lazyCoreRequests)
      );

      const lazyGlobals = await page.evaluate(() => ({
        hasGlossary: !!(
          window.YL_BRAND_GLOSSARY && Array.isArray(window.YL_BRAND_GLOSSARY.protectedTerms)
        ),
        manifestCodes: (window.YL_LOCALE_MANIFEST || []).map((e) => e.code),
        pickerCodes: (window.YL_TRANSLATOR.LANGUAGES || []).map((l) => l.code)
      }));
      check(
        "glossary and manifest are populated after switching to Spanish",
        lazyGlobals.hasGlossary &&
          lazyGlobals.manifestCodes.length === lazyGlobals.pickerCodes.length &&
          lazyGlobals.pickerCodes.every((c) => lazyGlobals.manifestCodes.includes(c)),
        JSON.stringify(lazyGlobals)
      );

      const sorted = localeRequests.slice().sort();
      check(
        "exactly en, en-index, and es were fetched -- en by the page, en-index + es by the switch",
        sorted.length === 3 && sorted[0] === "en" && sorted[1] === "en-index" && sorted[2] === "es",
        JSON.stringify(localeRequests)
      );

      /* Switching back and forth must not re-fetch: one file per language,
         once per page. */
      await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("en"));
      await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      await sleep(300);
      check(
        "a second switch to the same language re-fetches nothing",
        localeRequests.length === 3 && lazyCoreRequests.length === 3,
        JSON.stringify({ localeRequests, lazyCoreRequests })
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       3. A dictionary that cannot be fetched leaves the page English.
       -------------------------------------------------------------- */
    console.log("\nScenario 3: a failed dictionary fetch fails closed");
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      /* The site registers a service worker, and a request the worker
         satisfies never reaches page-level interception -- the first run of
         this scenario blocked 0 requests and translated happily, which is
         exactly what its control assertion is for. Bypassing the worker makes
         the page fetch for itself, which is the state this scenario is about:
         a shopper whose dictionary request does not come back. */
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);
      let blocked = 0;
      page.on("request", (req) => {
        if (/\/assets\/js\/locales\/[a-z-]+\.js/.test(req.url())) {
          blocked++;
          req.abort().catch(() => {});
          return;
        }
        req.continue().catch(() => {});
      });
      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      const applied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check("the request was actually blocked", blocked > 0, `blocked=${blocked}`);
      check("setLanguage reports en, not es", applied === "en", String(applied));

      const nav = await readNav(page);
      check("the nav is still English", nav.includes("Shop"), JSON.stringify(nav));

      const state = await page.evaluate(() => ({
        current: window.YL_TRANSLATOR.getCurrentLanguage(),
        badge: (document.querySelector(".lang-current-code") || {}).textContent || "",
        stored: window.localStorage.getItem("yl-lang")
      }));
      check("the engine still reports en", state.current === "en", state.current);
      check(
        "the header badge does not claim Spanish",
        state.badge.trim().toUpperCase() !== "ES",
        JSON.stringify(state.badge)
      );
      check(
        "and nothing was written to storage",
        state.stored === null || state.stored === "en",
        JSON.stringify(state.stored)
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       4. Partial chunk failure (en-index.js 500) fails closed and
          recovers cleanly on retry without re-fetching es.js.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 4: en-index.js HTTP 500 fails closed and retries cleanly without re-fetching es.js"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);

      let failEnIndex = true;
      const requestCounts = { en: 0, "en-index": 0, es: 0 };
      page.on("request", (req) => {
        const m = req.url().match(/\/assets\/js\/locales\/([a-z-]+)\.js/);
        if (m && req.resourceType() === "script") {
          const code = m[1];
          requestCounts[code] = (requestCounts[code] || 0) + 1;
          if (code === "en-index" && failEnIndex) {
            req
              .respond({
                status: 500,
                contentType: "text/plain",
                body: "Simulated en-index failure"
              })
              .catch(() => {});
            return;
          }
        }
        req.continue().catch(() => {});
      });

      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      const beforeNav = await readNav(page);
      check(
        "control: nav starts English before partial failure",
        beforeNav.includes("Shop"),
        JSON.stringify(beforeNav)
      );

      // First attempt: en-index.js returns 500 while en.js and es.js succeed.
      const firstApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "en-index.js was requested once and es.js loaded normally",
        requestCounts["en-index"] === 1 && requestCounts.es === 1,
        JSON.stringify(requestCounts)
      );
      check(
        "setLanguage('es') returns 'en' when en-index.js fails",
        firstApplied === "en",
        String(firstApplied)
      );

      const navAfterFail = await readNav(page);
      check(
        "nav stays English after en-index.js failure",
        navAfterFail.includes("Shop") && !navAfterFail.includes("Tienda"),
        JSON.stringify(navAfterFail)
      );

      const failedState = await page.evaluate(() => {
        const esLocale = window.YL_LOCALES && window.YL_LOCALES.es;
        return {
          badge: (document.querySelector(".lang-current-code") || {}).textContent || "",
          hasValues: !!(esLocale && Array.isArray(esLocale.values) && esLocale.values.length > 0),
          hasPhrases: !!(esLocale && esLocale.phrases)
        };
      });
      check(
        "header badge does not show ES after en-index.js failure",
        failedState.badge.trim().toUpperCase() !== "ES",
        JSON.stringify(failedState.badge)
      );
      check(
        "window.YL_LOCALES.es keeps unhydrated values array without phrases",
        failedState.hasValues === true && failedState.hasPhrases === false,
        JSON.stringify(failedState)
      );
      const enIndexScriptsAfterFail = await countScriptTags(page, "/assets/js/locales/en-index.js");
      check(
        "failed en-index.js <script> tag is removed from the DOM",
        enIndexScriptsAfterFail === 0,
        `scriptCount=${enIndexScriptsAfterFail}`
      );

      // Allow HTTP 200 on the second en-index.js request and retry.
      failEnIndex = false;
      const retryApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "setLanguage('es') returns 'es' on retry after en-index.js recovers",
        retryApplied === "es",
        String(retryApplied)
      );

      const navAfterRetry = await waitFor(async () => {
        const labels = await readNav(page);
        return labels.includes("Tienda") ? labels : null;
      }, SETTLE_TIMEOUT_MS);
      check(
        "nav updates to Spanish after retry",
        navAfterRetry !== null,
        JSON.stringify(await readNav(page))
      );
      check(
        "en-index.js retried once and es.js was not re-fetched",
        requestCounts["en-index"] === 2 && requestCounts.es === 1,
        JSON.stringify(requestCounts)
      );
      const scriptCountsAfterRetry = {
        enIndex: await countScriptTags(page, "/assets/js/locales/en-index.js"),
        es: await countScriptTags(page, "/assets/js/locales/es.js")
      };
      check(
        "at most one <script> tag per loaded locale chunk remains after retry",
        scriptCountsAfterRetry.enIndex === 1 && scriptCountsAfterRetry.es === 1,
        JSON.stringify(scriptCountsAfterRetry)
      );

      const hydratedState = await page.evaluate(() => {
        const esLocale = window.YL_LOCALES && window.YL_LOCALES.es;
        return {
          hasPhrases: !!(esLocale && esLocale.phrases && Object.keys(esLocale.phrases).length > 0),
          hasValues: !!(esLocale && Array.isArray(esLocale.values))
        };
      });
      check(
        "window.YL_LOCALES.es.phrases is hydrated after retry",
        hydratedState.hasPhrases === true && hydratedState.hasValues === false,
        JSON.stringify(hydratedState)
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       5. Batch 58 and Batch 59 audited UI strings translate to Spanish
          and restore cleanly back to English.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 5: Batch 58/59 UI strings translate es and restore en across home, contact, and PDP"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();

      async function verifyRoundTrip(url, probes) {
        await page.goto(`${base}${url}`, { waitUntil: "networkidle2" });
        const readAll = () =>
          page.evaluate((list) => {
            return list.map((p) => {
              const el = document.querySelector(p.selector);
              if (!el) return null;
              return p.attr ? el.getAttribute(p.attr) : el.textContent.trim();
            });
          }, probes);

        await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
        const esVals = await waitFor(async () => {
          const vals = await readAll();
          return vals.every((v, i) => v === probes[i].es) ? vals : null;
        }, SETTLE_TIMEOUT_MS);
        const actualEs = esVals || (await readAll());
        probes.forEach((p, i) => {
          check(
            `${url} es: ${p.label}`,
            actualEs[i] === p.es,
            `expected ${JSON.stringify(p.es)}, got ${JSON.stringify(actualEs[i])}`
          );
        });

        await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("en"));
        const enVals = await waitFor(async () => {
          const vals = await readAll();
          return vals.every((v, i) => v === probes[i].en) ? vals : null;
        }, SETTLE_TIMEOUT_MS);
        const actualEn = enVals || (await readAll());
        probes.forEach((p, i) => {
          check(
            `${url} en restore: ${p.label}`,
            actualEn[i] === p.en,
            `expected ${JSON.stringify(p.en)}, got ${JSON.stringify(actualEn[i])}`
          );
        });
      }

      await verifyRoundTrip("/", [
        {
          label: "home discovery heading",
          selector: "#homeDiscoveryHeading",
          en: "Shop by Category",
          es: "Compra por categoría"
        },
        {
          label: "home vibe & scent label",
          selector: "#homeVibeScentLabel",
          en: "Browse by Vibe & Scent:",
          es: "Explora por vibra y aroma:"
        },
        {
          label: "home lavender scent pill",
          selector: '.home-discovery-pill[href*="Lavender"]',
          en: "Lavender",
          es: "Lavanda"
        },
        {
          label: "home salves subtitle",
          selector: '.home-category-tile[href*="salves"] p',
          en: "Frankincense, sleep & miracle tins",
          es: "Latas de incienso, descanso y alivio"
        }
      ]);

      await verifyRoundTrip("/contact.html", [
        {
          label: "self-serve aria-label",
          selector: ".contact-self-serve",
          attr: "aria-label",
          en: "Quick self-serve tools",
          es: "Herramientas rápidas de autoservicio"
        },
        {
          label: "self-serve title",
          selector: ".contact-self-serve-title",
          en: "Need a faster answer?",
          es: "¿Necesitas una respuesta más rápida?"
        },
        {
          label: "order reference placeholder",
          selector: "#orderRef",
          attr: "placeholder",
          en: "e.g., YL-2026-889",
          es: "p. ej., YL-2026-889"
        }
      ]);

      const productsDir = path.join(ROOT, "products");
      const pdpFile = fs
        .readdirSync(productsDir)
        .filter((name) => name.endsWith(".html"))
        .sort()
        .find((name) => {
          const html = fs.readFileSync(path.join(productsDir, name), "utf8");
          return html.includes('id="pdpQaHeading"') && html.includes('id="pdpSubscribeBox"');
        });
      check("found a built product page with Q&A and Subscribe & Save", Boolean(pdpFile));
      if (pdpFile) {
        await verifyRoundTrip(`/products/${pdpFile}`, [
          {
            label: "Q&A heading",
            selector: "#pdpQaHeading",
            en: "Questions & Answers",
            es: "Preguntas y respuestas"
          },
          {
            label: "Q&A toggle button",
            selector: "#pdpQaToggleBtn",
            en: "Ask a Question",
            es: "Hacer una pregunta"
          },
          {
            label: "Q&A question placeholder",
            selector: "#qa_question",
            attr: "placeholder",
            en: "Ask about scent, texture, or ingredients...",
            es: "Pregunta sobre el aroma, la textura o los ingredientes..."
          },
          {
            label: "Subscribe & Save label",
            selector: '#pdpSubscribeBox .pdp-subscribe-option input[value="subscribe"] + span',
            en: "Subscribe & Save 10%",
            es: "Suscríbete y ahorra 10%"
          },
          {
            label: "Subscribe & Save reassurance note",
            selector: "#pdpSubscribeReassurance",
            en: "Skip, pause, or cancel anytime from your order link.",
            es: "Omite, pausa o cancela en cualquier momento desde el enlace de tu pedido."
          }
        ]);
      }

      await context.close();
    }

    /* --------------------------------------------------------------
       6. translator-engine.js HTTP 500 fails closed, removes the failed
          <script> tag, and retries cleanly without re-fetching locales-data.js.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 6: translator-engine.js HTTP 500 fails closed, cleans up <script>, and recovers on retry"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);

      let failEngine = true;
      const counts = { engine: 0, localesData: 0, es: 0 };
      page.on("request", (req) => {
        const url = req.url();
        if (req.resourceType() === "script") {
          if (/\/assets\/js\/translator-engine\.js(?:$|\?)/.test(url)) {
            counts.engine++;
            if (failEngine) {
              req
                .respond({
                  status: 500,
                  contentType: "text/plain",
                  body: "Simulated translator-engine failure"
                })
                .catch(() => {});
              return;
            }
          } else if (/\/assets\/js\/locales-data\.js(?:$|\?)/.test(url)) {
            counts.localesData++;
          } else if (/\/assets\/js\/locales\/es\.js(?:$|\?)/.test(url)) {
            counts.es++;
          }
        }
        req.continue().catch(() => {});
      });

      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      const firstApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "setLanguage('es') fails closed to 'en' when translator-engine.js returns 500",
        firstApplied === "en",
        String(firstApplied)
      );
      check(
        "translator-engine.js was attempted once and es.js was not requested",
        counts.engine === 1 && counts.es === 0,
        JSON.stringify(counts)
      );
      const engineScriptsAfterFail = await countScriptTags(page, "/assets/js/translator-engine.js");
      check(
        "failed translator-engine.js <script> tag is removed from the DOM",
        engineScriptsAfterFail === 0,
        `scriptCount=${engineScriptsAfterFail}`
      );
      const stateAfterFail = await page.evaluate(() => ({
        current: window.YL_TRANSLATOR.getCurrentLanguage(),
        badge: (document.querySelector(".lang-current-code") || {}).textContent || "",
        stored: window.localStorage.getItem("yl-lang")
      }));
      check(
        "page stays English and does not persist 'es' on translator-engine.js failure",
        stateAfterFail.current === "en" &&
          stateAfterFail.badge.trim().toUpperCase() === "EN" &&
          stateAfterFail.stored === null,
        JSON.stringify(stateAfterFail)
      );

      failEngine = false;
      const retryApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "setLanguage('es') recovers cleanly after translator-engine.js succeeds",
        retryApplied === "es",
        String(retryApplied)
      );
      const navAfterRetry = await waitFor(async () => {
        const labels = await readNav(page);
        return labels.includes("Tienda") ? labels : null;
      }, SETTLE_TIMEOUT_MS);
      check(
        "nav translates to Spanish after translator-engine.js retry",
        navAfterRetry !== null,
        JSON.stringify(await readNav(page))
      );
      check(
        "retry fetches translator-engine.js once more without re-fetching locales-data.js",
        counts.engine === 2 && counts.localesData === 1 && counts.es === 1,
        JSON.stringify(counts)
      );
      const scriptCounts = {
        engine: await countScriptTags(page, "/assets/js/translator-engine.js"),
        localesData: await countScriptTags(page, "/assets/js/locales-data.js")
      };
      check(
        "exactly one <script> tag remains for translator-engine.js and locales-data.js",
        scriptCounts.engine === 1 && scriptCounts.localesData === 1,
        JSON.stringify(scriptCounts)
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       7. locales-data.js HTTP 500 fails closed, removes the failed
          <script> tag, and retries cleanly without re-fetching engine/locales.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 7: locales-data.js HTTP 500 fails closed, cleans up <script>, and recovers on retry"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);

      let failLocalesData = true;
      const counts = { engine: 0, localesData: 0, enIndex: 0, es: 0 };
      page.on("request", (req) => {
        const url = req.url();
        if (req.resourceType() === "script") {
          if (/\/assets\/js\/locales-data\.js(?:$|\?)/.test(url)) {
            counts.localesData++;
            if (failLocalesData) {
              req
                .respond({
                  status: 500,
                  contentType: "text/plain",
                  body: "Simulated locales-data failure"
                })
                .catch(() => {});
              return;
            }
          } else if (/\/assets\/js\/translator-engine\.js(?:$|\?)/.test(url)) {
            counts.engine++;
          } else if (/\/assets\/js\/locales\/en-index\.js(?:$|\?)/.test(url)) {
            counts.enIndex++;
          } else if (/\/assets\/js\/locales\/es\.js(?:$|\?)/.test(url)) {
            counts.es++;
          }
        }
        req.continue().catch(() => {});
      });

      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      const firstApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "setLanguage('es') fails closed to 'en' when locales-data.js returns 500",
        firstApplied === "en",
        String(firstApplied)
      );
      const localesDataScriptsAfterFail = await countScriptTags(page, "/assets/js/locales-data.js");
      check(
        "failed locales-data.js <script> tag is removed from the DOM",
        localesDataScriptsAfterFail === 0,
        `scriptCount=${localesDataScriptsAfterFail}`
      );
      const stateAfterFail = await page.evaluate(() => ({
        current: window.YL_TRANSLATOR.getCurrentLanguage(),
        badge: (document.querySelector(".lang-current-code") || {}).textContent || "",
        stored: window.localStorage.getItem("yl-lang")
      }));
      check(
        "page stays English and does not persist 'es' on locales-data.js failure",
        stateAfterFail.current === "en" &&
          stateAfterFail.badge.trim().toUpperCase() === "EN" &&
          stateAfterFail.stored === null,
        JSON.stringify(stateAfterFail)
      );

      failLocalesData = false;
      const retryApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "setLanguage('es') recovers cleanly after locales-data.js succeeds",
        retryApplied === "es",
        String(retryApplied)
      );
      const navAfterRetry = await waitFor(async () => {
        const labels = await readNav(page);
        return labels.includes("Tienda") ? labels : null;
      }, SETTLE_TIMEOUT_MS);
      check(
        "nav translates to Spanish after locales-data.js retry",
        navAfterRetry !== null,
        JSON.stringify(await readNav(page))
      );
      check(
        "retry fetches only locales-data.js without re-fetching engine, en-index, or es",
        counts.localesData === 2 && counts.engine === 1 && counts.enIndex === 1 && counts.es === 1,
        JSON.stringify(counts)
      );
      const scriptCounts = {
        localesData: await countScriptTags(page, "/assets/js/locales-data.js"),
        engine: await countScriptTags(page, "/assets/js/translator-engine.js")
      };
      check(
        "exactly one <script> tag remains for locales-data.js and translator-engine.js",
        scriptCounts.localesData === 1 && scriptCounts.engine === 1,
        JSON.stringify(scriptCounts)
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       8. Booting /?lang=es with persistent translator-engine.js failure
          fails closed immediately with zero polling or es.js requests.
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 8: /?lang=es boot with persistent translator-engine.js failure terminates cleanly"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);

      const counts = { engine: 0, es: 0 };
      page.on("request", (req) => {
        const url = req.url();
        if (req.resourceType() === "script") {
          if (/\/assets\/js\/translator-engine\.js(?:$|\?)/.test(url)) {
            counts.engine++;
            req
              .respond({
                status: 500,
                contentType: "text/plain",
                body: "Persistent translator-engine failure"
              })
              .catch(() => {});
            return;
          }
          if (/\/assets\/js\/locales\/es\.js(?:$|\?)/.test(url)) {
            counts.es++;
          }
        }
        req.continue().catch(() => {});
      });

      await page.goto(`${base}/?lang=es`, { waitUntil: "networkidle2" });
      await waitForIntentionalCooldown(
        600,
        "confirm no 50ms boot polling fires after translator-engine.js failure"
      );

      check(
        "persistent translator-engine.js boot failure triggers only 1 request and 0 es.js requests",
        counts.engine === 1 && counts.es === 0,
        JSON.stringify(counts)
      );
      const engineScripts = await countScriptTags(page, "/assets/js/translator-engine.js");
      check(
        "zero orphaned translator-engine.js <script> tags remain after boot failure",
        engineScripts === 0,
        `scriptCount=${engineScripts}`
      );
      const nav = await readNav(page);
      const bootState = await page.evaluate(() => ({
        current: window.YL_TRANSLATOR.getCurrentLanguage(),
        badge: (document.querySelector(".lang-current-code") || {}).textContent || ""
      }));
      check(
        "page stays in English with EN badge after translator-engine.js boot failure",
        nav.includes("Shop") &&
          !nav.includes("Tienda") &&
          bootState.current === "en" &&
          bootState.badge.trim().toUpperCase() === "EN",
        JSON.stringify({ nav, bootState })
      );

      await context.close();
    }

    /* --------------------------------------------------------------
       9. Booting /?lang=es with persistent locales-data.js failure does
          not enter a 50ms retry storm, cleans up its <script> tag, and
          recovers cleanly on a later user-initiated setLanguage("es").
       -------------------------------------------------------------- */
    console.log(
      "\nScenario 9: /?lang=es boot with persistent locales-data.js failure stops without retry storm"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);

      let failLocalesData = true;
      const counts = { localesData: 0, engine: 0, es: 0 };
      page.on("request", (req) => {
        const url = req.url();
        if (req.resourceType() === "script") {
          if (/\/assets\/js\/locales-data\.js(?:$|\?)/.test(url)) {
            counts.localesData++;
            if (failLocalesData) {
              req
                .respond({
                  status: 500,
                  contentType: "text/plain",
                  body: "Persistent locales-data failure"
                })
                .catch(() => {});
              return;
            }
          } else if (/\/assets\/js\/translator-engine\.js(?:$|\?)/.test(url)) {
            counts.engine++;
          } else if (/\/assets\/js\/locales\/es\.js(?:$|\?)/.test(url)) {
            counts.es++;
          }
        }
        req.continue().catch(() => {});
      });

      await page.goto(`${base}/?lang=es`, { waitUntil: "networkidle2" });
      await waitForIntentionalCooldown(
        600,
        "confirm no 50ms retry storm fires after locales-data.js boot failure"
      );

      check(
        "persistent locales-data.js boot failure triggers exactly 1 request over 600ms (no retry storm)",
        counts.localesData === 1,
        JSON.stringify(counts)
      );
      const localesDataScripts = await countScriptTags(page, "/assets/js/locales-data.js");
      check(
        "zero orphaned locales-data.js <script> tags remain after boot failure",
        localesDataScripts === 0,
        `scriptCount=${localesDataScripts}`
      );
      const bootState = await page.evaluate(() => ({
        current: window.YL_TRANSLATOR.getCurrentLanguage(),
        badge: (document.querySelector(".lang-current-code") || {}).textContent || ""
      }));
      check(
        "page stays in English with EN badge after locales-data.js boot failure",
        bootState.current === "en" && bootState.badge.trim().toUpperCase() === "EN",
        JSON.stringify(bootState)
      );

      // Connectivity returns: user clicks Español / calls setLanguage("es")
      failLocalesData = false;
      const retryApplied = await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      check(
        "subsequent setLanguage('es') succeeds once locales-data.js recovers",
        retryApplied === "es",
        String(retryApplied)
      );
      const navAfterRetry = await waitFor(async () => {
        const labels = await readNav(page);
        return labels.includes("Tienda") ? labels : null;
      }, SETTLE_TIMEOUT_MS);
      check(
        "nav translates to Spanish after recovery from boot failure",
        navAfterRetry !== null,
        JSON.stringify(await readNav(page))
      );
      check(
        "recovery fetches locales-data.js once more without duplicating engine or es.js",
        counts.localesData === 2 && counts.engine === 1 && counts.es === 1,
        JSON.stringify(counts)
      );

      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${"=".repeat(50)}`);
  console.log(`${passed} checks passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
  if (passed === 0) {
    console.error("No checks ran.");
    process.exit(1);
  }
  console.log("All good.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

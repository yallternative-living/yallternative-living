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

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const PORT = 0;
const SETTLE_TIMEOUT_MS = 12000;

function createServer() {
  // serve.js's server, not a copy of path.join(ROOT, req.url): the copy that
  // lived here served /../../etc/passwd, /.git and node_modules and had no
  // symlink or Host check (red team, 2026-10-09).
  return listenLoopback(createSiteServer(ROOT), PORT);
}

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

async function main() {
  const server = await createServer();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`\n=== Lazy per-locale dictionaries (${base}) ===\n`);

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
  });

  try {
    /* --------------------------------------------------------------
       1. The English visitor pays nothing.
       -------------------------------------------------------------- */
    console.log(
      "Scenario 1: an English visit fetches 0 locale dictionaries and skips translator.js"
    );
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const localeRequests = trackLocaleRequests(page);
      const i18nRequests = [];
      page.on("request", (req) => {
        if (/\/assets\/js\/(translator|locales-data)\.js/.test(req.url())) {
          i18nRequests.push(req.url());
        }
      });
      await page.goto(`${base}/`, { waitUntil: "networkidle2" });

      /* Control first: the bootstrap language switcher and English template
         renderer must be present so "no dictionary was fetched" cannot pass
         on a broken page. */
      const ready = await page.evaluate(
        () =>
          !!(
            window.YL_TRANSLATOR &&
            typeof window.YL_T === "function" &&
            window.YL_EN_TEMPLATES &&
            document.getElementById("langSelectorWrap")
          )
      );
      check("control: bootstrap switcher, YL_T, and en-templates are present", ready === true);

      /* Default English visits must NOT fetch en.js, es.js, locales-data.js,
         or translator.js -- tpl.* templates come from en-templates.js (~1.7 KB gz). */
      check(
        "zero locale dictionaries were requested on a default English load",
        localeRequests.length === 0,
        JSON.stringify(localeRequests)
      );
      check(
        "neither locales-data.js nor translator.js was requested on a default English load",
        i18nRequests.length === 0,
        JSON.stringify(i18nRequests)
      );

      /* The thing the regression actually broke, asserted directly. */
      const rendered = await page.evaluate(() =>
        window.YL_T("tpl.milestoneFirst", { amount: "$10.00", reward: "free shipping" })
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

      await context.close();
    }

    /* --------------------------------------------------------------
       2. Switching fetches exactly what it needs, and translates.
       -------------------------------------------------------------- */
    console.log("\nScenario 2: switching to Spanish fetches en + es and translates");
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const localeRequests = trackLocaleRequests(page);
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

      const sorted = localeRequests.slice().sort();
      check(
        "exactly en and es were fetched on demand by the switch",
        sorted.length === 2 && sorted[0] === "en" && sorted[1] === "es",
        JSON.stringify(localeRequests)
      );

      /* Switching back and forth must not re-fetch: one file per language,
         once per page. */
      await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("en"));
      await page.evaluate(() => window.YL_TRANSLATOR.setLanguage("es"));
      await sleep(300);
      check(
        "a second switch to the same language re-fetches nothing",
        localeRequests.length === 2,
        JSON.stringify(localeRequests)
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

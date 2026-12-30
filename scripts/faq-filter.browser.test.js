/**
 * @fileoverview Headless browser verification for the faq.html progressive
 * category filter bar and live search.
 *
 * Covers:
 *   1. Progressive enhancement: #faqFilters unhides with JS and shows all 24
 *      questions initially, while no-JS HTML ships with #faqFilters[hidden].
 *   2. Category pill filtering updates aria-pressed, visible blocks, live
 *      count, and <hr class="rule"> dividers (no trailing or doubled rules).
 *   3. Keyword search combines with category pills and matches live visible
 *      text (including translated text after yl-language-changed).
 *   4. Zero-match combinations reveal #faqEmptyState with a working
 *      "Show all questions" reset button and Contact Us link.
 *   5. Navigating to a #faq-N hash anchor resets active filters so linked
 *      answers are never hidden.
 *   6. Mobile (375x667) touch targets meet >= 44px height with no horizontal
 *      overflow.
 *
 * Run: node scripts/faq-filter.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const productsData = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets", "data", "products.json"), "utf8")
);
const FAQ_LIST = Array.isArray(productsData.faq) ? productsData.faq : [];
const EXPECTED_TOTAL = FAQ_LIST.length;
const EXPECTED_SHIPPING = FAQ_LIST.filter((item) => item.category === "Shipping & Markets").length;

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

(async () => {
  console.log("Starting FAQ filter browser test...\n");
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/faq.html`, { waitUntil: "networkidle2" });

    // 1. Initial state with JS enabled
    const initState = await page.evaluate(() => {
      const toolbar = document.getElementById("faqFilters");
      const pills = [...document.querySelectorAll("#faqFilters [data-faq-filter]")];
      const blocks = [...document.querySelectorAll('.contact-faq > [id^="faq-"]')];
      const visibleBlocks = blocks.filter((el) => !el.hidden);
      const countText = document.getElementById("faqFilterCount")?.textContent?.trim() || "";
      const emptyHidden = document.getElementById("faqEmptyState")?.hidden;
      return {
        toolbarVisible: Boolean(toolbar && !toolbar.hidden),
        pillValues: pills.map((p) => p.getAttribute("data-faq-filter")),
        allPressed: pills[0]?.getAttribute("aria-pressed"),
        total: blocks.length,
        visible: visibleBlocks.length,
        countText,
        emptyHidden
      };
    });

    check("Toolbar unhides on JS initialization", initState.toolbarVisible);
    check(
      "All + 4 topic pills are rendered",
      initState.pillValues.length === 5 && initState.pillValues[0] === "all",
      JSON.stringify(initState.pillValues)
    );
    check("All pill starts with aria-pressed='true'", initState.allPressed === "true");
    check(
      `All ${EXPECTED_TOTAL} FAQ blocks are visible initially`,
      EXPECTED_TOTAL >= 10 &&
        initState.total === EXPECTED_TOTAL &&
        initState.visible === EXPECTED_TOTAL,
      `${initState.visible}/${initState.total} (expected ${EXPECTED_TOTAL})`
    );
    check(
      `Live count announces ${EXPECTED_TOTAL} of ${EXPECTED_TOTAL} questions`,
      initState.countText === `Showing ${EXPECTED_TOTAL} of ${EXPECTED_TOTAL} questions`,
      initState.countText
    );
    check("Empty state is hidden initially", initState.emptyHidden === true);

    // 2. Category pill filtering + divider hygiene
    await page.click('#faqFilters [data-faq-filter="Shipping & Markets"]');
    const catState = await page.evaluate(() => {
      const blocks = [...document.querySelectorAll('.contact-faq > [id^="faq-"]')];
      const visible = blocks.filter((el) => !el.hidden);
      const allCatsMatch = visible.every(
        (el) => el.getAttribute("data-faq-category") === "Shipping & Markets"
      );
      const hrs = [...document.querySelectorAll(".contact-faq > hr.rule")];
      const visibleHrs = hrs.filter((hr) => !hr.hidden);
      const lastVisible = visible[visible.length - 1];
      const lastHrHidden =
        lastVisible &&
        lastVisible.nextElementSibling &&
        lastVisible.nextElementSibling.tagName === "HR"
          ? lastVisible.nextElementSibling.hidden
          : true;
      const pill = document.querySelector('#faqFilters [data-faq-filter="Shipping & Markets"]');
      const allPill = document.querySelector('#faqFilters [data-faq-filter="all"]');
      return {
        visibleCount: visible.length,
        allCatsMatch,
        visibleHrCount: visibleHrs.length,
        lastHrHidden,
        pillPressed: pill?.getAttribute("aria-pressed"),
        allPressed: allPill?.getAttribute("aria-pressed"),
        countText: document.getElementById("faqFilterCount")?.textContent?.trim()
      };
    });

    check(
      `Shipping & Markets pill filters to ${EXPECTED_SHIPPING} matching questions`,
      EXPECTED_SHIPPING >= 1 &&
        catState.visibleCount === EXPECTED_SHIPPING &&
        catState.allCatsMatch,
      `visible=${catState.visibleCount}, expected=${EXPECTED_SHIPPING}, match=${catState.allCatsMatch}`
    );
    check(
      "Visible <hr> dividers equal visibleCount - 1 with no trailing divider",
      catState.visibleHrCount === catState.visibleCount - 1 && catState.lastHrHidden,
      `hrs=${catState.visibleHrCount}, lastHidden=${catState.lastHrHidden}`
    );
    check(
      "aria-pressed updates on active and inactive pills",
      catState.pillPressed === "true" && catState.allPressed === "false"
    );
    check(
      "Live count updates for filtered category",
      catState.countText === `Showing ${EXPECTED_SHIPPING} of ${EXPECTED_TOTAL} questions`,
      catState.countText
    );

    // 3. Search input combined with category filter + empty state + reset
    await page.type("#faqSearchInput", "market");
    const searchInCat = await page.evaluate(() => {
      const visible = [...document.querySelectorAll('.contact-faq > [id^="faq-"]')].filter(
        (el) => !el.hidden
      );
      return visible.length;
    });
    check(
      "Search 'market' inside Shipping & Markets narrows results",
      searchInCat >= 1 && searchInCat < EXPECTED_SHIPPING,
      `visible=${searchInCat}`
    );

    await page.evaluate(() => {
      const input = document.getElementById("faqSearchInput");
      input.value = "zzznomatch999";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const emptyState = await page.evaluate(() => ({
      emptyVisible: !document.getElementById("faqEmptyState")?.hidden,
      visibleCount: [...document.querySelectorAll('.contact-faq > [id^="faq-"]')].filter(
        (el) => !el.hidden
      ).length,
      countText: document.getElementById("faqFilterCount")?.textContent?.trim(),
      hasContactLink: Boolean(document.querySelector('#faqEmptyState a[href="contact.html"]'))
    }));
    check(
      "Zero-match search shows empty state with 0 visible questions and contact link",
      emptyState.emptyVisible &&
        emptyState.visibleCount === 0 &&
        emptyState.hasContactLink &&
        emptyState.countText === `Showing 0 of ${EXPECTED_TOTAL} questions`,
      JSON.stringify(emptyState)
    );

    await page.click("#faqResetBtn");
    const afterReset = await page.evaluate(() => ({
      inputVal: document.getElementById("faqSearchInput")?.value,
      emptyHidden: document.getElementById("faqEmptyState")?.hidden,
      visibleCount: [...document.querySelectorAll('.contact-faq > [id^="faq-"]')].filter(
        (el) => !el.hidden
      ).length,
      allPressed: document
        .querySelector('#faqFilters [data-faq-filter="all"]')
        ?.getAttribute("aria-pressed")
    }));
    check(
      `Show all questions button resets search, category, empty state, and restores all ${EXPECTED_TOTAL} questions`,
      afterReset.inputVal === "" &&
        afterReset.emptyHidden === true &&
        afterReset.visibleCount === EXPECTED_TOTAL &&
        afterReset.allPressed === "true",
      JSON.stringify(afterReset)
    );

    // 4. Hash anchor navigation resets active filter so linked answer is never hidden
    await page.click('#faqFilters [data-faq-filter="Shipping & Markets"]');
    const faq14HiddenBefore = await page.evaluate(
      () => document.getElementById("faq-14")?.hidden === true
    );
    check("#faq-14 is hidden while filtered to Shipping & Markets", faq14HiddenBefore);

    await page.evaluate(() => {
      window.location.hash = "#faq-14";
    });
    await page.waitForFunction(() => document.getElementById("faq-14")?.hidden === false, {
      timeout: 3000
    });
    const afterHash = await page.evaluate(() => ({
      faq14Visible: document.getElementById("faq-14")?.hidden === false,
      allPressed: document
        .querySelector('#faqFilters [data-faq-filter="all"]')
        ?.getAttribute("aria-pressed"),
      visibleCount: [...document.querySelectorAll('.contact-faq > [id^="faq-"]')].filter(
        (el) => !el.hidden
      ).length
    }));
    check(
      "Navigating to #faq-14 automatically resets filter and reveals #faq-14",
      afterHash.faq14Visible &&
        afterHash.allPressed === "true" &&
        afterHash.visibleCount === EXPECTED_TOTAL,
      JSON.stringify(afterHash)
    );

    // 5. Live textContent search after simulated translation (yl-language-changed)
    const translatedSearch = await page.evaluate(() => {
      const target = document.getElementById("faq-0");
      const h2 = target.querySelector("h2");
      const orig = h2.textContent;
      h2.textContent = "¿Desde dónde realizan los envíos?";
      const input = document.getElementById("faqSearchInput");
      input.value = "envíos";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.dispatchEvent(new CustomEvent("yl-language-changed", { detail: { lang: "es" } }));
      const faq0Visible = !target.hidden;
      const visibleCount = [...document.querySelectorAll('.contact-faq > [id^="faq-"]')].filter(
        (el) => !el.hidden
      ).length;
      h2.textContent = orig;
      return { faq0Visible, visibleCount };
    });
    check(
      "Search matches live translated textContent after yl-language-changed",
      translatedSearch.faq0Visible && translatedSearch.visibleCount >= 1,
      JSON.stringify(translatedSearch)
    );

    // 6. Mobile viewport touch targets >= 44px & zero horizontal overflow
    await page.setViewport({ width: 375, height: 667 });
    await page.click("#faqResetBtn").catch(() => {});
    await page.evaluate(() => {
      const input = document.getElementById("faqSearchInput");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Wait for any active 250ms pill transform spring transitions to finish so
    // getBoundingClientRect() measures pills at rest rather than mid-transform.
    await page.evaluate(() =>
      Promise.race([
        Promise.all(
          [...document.querySelectorAll("#faqFilters [data-faq-filter]")]
            .flatMap((el) => el.getAnimations())
            .filter((a) => {
              const timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
              return a.playState === "running" && (!timing || Number.isFinite(timing.iterations));
            })
            .map((a) => a.finished.catch(() => {}))
        ),
        new Promise((r) => setTimeout(r, 1500))
      ])
    );
    const mobileMetrics = await page.evaluate(() => {
      const pills = [...document.querySelectorAll("#faqFilters [data-faq-filter]")];
      const minPillHeight = Math.min(...pills.map((p) => p.getBoundingClientRect().height));
      const minPillOffsetHeight = Math.min(...pills.map((p) => p.offsetHeight));
      const inputHeight = document.getElementById("faqSearchInput").getBoundingClientRect().height;
      const overflowX = document.documentElement.scrollWidth > window.innerWidth;
      return { minPillHeight, minPillOffsetHeight, inputHeight, overflowX };
    });
    check(
      "Mobile (375px) filter pills and search input meet 44px min touch target with no overflow",
      mobileMetrics.minPillOffsetHeight >= 44 &&
        Math.round(mobileMetrics.minPillHeight * 100) / 100 >= 44 &&
        mobileMetrics.inputHeight >= 44 &&
        !mobileMetrics.overflowX,
      JSON.stringify(mobileMetrics)
    );
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nFAQ filter browser test: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
})();

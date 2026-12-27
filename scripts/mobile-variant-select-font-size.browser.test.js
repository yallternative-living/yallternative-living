/**
 * @fileoverview Browser regression suite verifying that all storefront variant
 * pickers (shop cards, featured cards, gift sets, custom box, and PDP sticky
 * bar) use accessible radio-button pills or the anchored sticky-bar trigger
 * instead of native <select> dropdowns, meet >=44px touch target height, keep
 * the PDP sticky bar single-row with zero overlap, and have zero horizontal
 * overflow across mobile (390/375/360px) and desktop (1280px) viewports.
 *
 * Run: node scripts/mobile-variant-select-font-size.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

const MOBILE_VIEWPORTS = [
  { name: "390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: "375x667", width: 375, height: 667, isMobile: true, hasTouch: true },
  { name: "360x640", width: 360, height: 640, isMobile: true, hasTouch: true }
];

const DESKTOP_VIEWPORT = {
  name: "1280x800",
  width: 1280,
  height: 800,
  isMobile: false,
  hasTouch: false
};

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(browser, base, urlPath, vp) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    isMobile: !!vp.isMobile,
    hasTouch: !!vp.hasTouch
  });
  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(base + urlPath, { waitUntil: "networkidle2", timeout: 45000 });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(200);
  return { context, page };
}

function measurePills(page, selector, scopeSelector) {
  return page.evaluate(
    (sel, scope) => {
      const els = Array.from(document.querySelectorAll(sel));
      const visible = els.filter((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
      });
      const root = scope ? document.querySelector(scope) : document;
      const nativeSelects = root ? root.querySelectorAll("select").length : 0;
      return {
        total: els.length,
        nativeSelects,
        visible: visible.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            text: (el.textContent || "").trim().slice(0, 32),
            width: r.width,
            height: r.height
          };
        }),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    },
    selector,
    scopeSelector || ""
  );
}

async function run() {
  const productsDir = path.join(ROOT, "products");
  const variantProductPages = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .filter((f) =>
      fs.readFileSync(path.join(productsDir, f), "utf8").includes('id="pdpStickyVariantTrigger"')
    );

  console.log("\n0. Subject existence");
  check(
    `Found generated product pages with #pdpStickyVariantTrigger (${variantProductPages.length})`,
    variantProductPages.length > 0
  );
  if (!variantProductPages.length) {
    process.exit(1);
  }

  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    const launchOpts = {
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    };
    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
      launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
    }
    browser = await puppeteer.launch(launchOpts);

    /* ---- 1. Home page (/) variant pills on mobile viewports ---- */
    console.log("\n1. Home page (/) variant pills on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const { context, page } = await openPage(browser, base, "/", vp);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#featuredGrid .variant-pill-group").length > 0,
          { timeout: 15000 }
        );
        const m = await measurePills(
          page,
          "#featuredGrid .variant-pill-group .pdp-variant-option",
          "#featuredGrid"
        );
        check(
          `[${vp.name}] / renders visible variant pills (${m.visible.length}) with zero <select>`,
          m.visible.length > 0 && m.nativeSelects === 0,
          `selects=${m.nativeSelects}`
        );
        const tooShort = m.visible.filter((s) => s.height < 44);
        check(
          `[${vp.name}] / every visible variant pill has height >= 44px`,
          m.visible.length > 0 && tooShort.length === 0,
          tooShort.map((s) => `${s.text}:${Math.round(s.height)}px`).join(", ")
        );
        check(
          `[${vp.name}] / has zero horizontal overflow`,
          m.scrollWidth <= m.innerWidth,
          `scrollWidth=${m.scrollWidth} innerWidth=${m.innerWidth}`
        );
      } finally {
        await context.close();
      }
    }

    /* ---- 2. Shop page (/shop.html) catalog pills, gift sets, and custom box ---- */
    console.log("\n2. Shop page (/shop.html) catalog, gift-set, and custom-box pills on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const { context, page } = await openPage(browser, base, "/shop.html", vp);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#shopGrid .variant-pill-group").length > 0,
          { timeout: 15000 }
        );

        const catalog = await measurePills(
          page,
          "#shopGrid .variant-pill-group .pdp-variant-option",
          "#shopGrid"
        );
        check(
          `[${vp.name}] /shop.html renders visible catalog variant pills (${catalog.visible.length}) with zero <select>`,
          catalog.visible.length > 0 && catalog.nativeSelects === 0,
          `selects=${catalog.nativeSelects}`
        );
        const shortCatalog = catalog.visible.filter((s) => s.height < 44);
        check(
          `[${vp.name}] /shop.html every catalog variant pill has height >= 44px`,
          catalog.visible.length > 0 && shortCatalog.length === 0,
          shortCatalog.map((s) => `${s.text}:${Math.round(s.height)}px`).join(", ")
        );
        check(
          `[${vp.name}] /shop.html catalog grid has zero horizontal overflow`,
          catalog.scrollWidth <= catalog.innerWidth,
          `scrollWidth=${catalog.scrollWidth} innerWidth=${catalog.innerWidth}`
        );

        // Gift-set bundle variant pills
        await page.waitForSelector('#filterRow button[data-filter="gift-sets"]', {
          timeout: 10000
        });
        await page.evaluate(() => {
          const btn = document.querySelector('#filterRow button[data-filter="gift-sets"]');
          if (btn) {
            btn.scrollIntoView({ block: "nearest", inline: "center" });
            btn.click();
          }
        });
        await page.waitForSelector(".bundle-card .bundle-variant-field .pdp-variant-option", {
          timeout: 10000
        });
        await sleep(200);

        const bundles = await measurePills(
          page,
          ".bundle-card .bundle-variant-field .pdp-variant-option",
          "#shopGrid"
        );
        check(
          `[${vp.name}] /shop.html gift sets render visible variant pills (${bundles.visible.length}) with zero <select>`,
          bundles.visible.length > 0 && bundles.nativeSelects === 0,
          `selects=${bundles.nativeSelects}`
        );
        const shortBundles = bundles.visible.filter((s) => s.height < 44);
        check(
          `[${vp.name}] /shop.html every gift-set variant pill has height >= 44px`,
          bundles.visible.length > 0 && shortBundles.length === 0,
          shortBundles.map((s) => `${s.text}:${Math.round(s.height)}px`).join(", ")
        );
        check(
          `[${vp.name}] /shop.html gift sets view has zero horizontal overflow`,
          bundles.scrollWidth <= bundles.innerWidth,
          `scrollWidth=${bundles.scrollWidth} innerWidth=${bundles.innerWidth}`
        );

        // Custom box builder variant pills (scroll into view for lazy IO hydration)
        await page.evaluate(() => {
          const sec = document.getElementById("custom-box-section");
          if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
        });
        await page
          .waitForSelector('#custom-box-section .custom-box-options input[type="checkbox"]', {
            timeout: 5000
          })
          .catch(() => {});
        const customBoxActivated = await page.evaluate(() => {
          const section = document.getElementById("custom-box-section");
          if (!section || section.hidden) return false;
          const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
          const multiOptionIds = new Set(
            products
              .filter((p) => {
                const opts =
                  p && p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
                const zeroDeltaOpen = opts.filter(
                  (o) => !o.soldOut && !(Number(o.priceDelta) || 0)
                );
                return zeroDeltaOpen.length > 1;
              })
              .map((p) => p.id)
          );
          const checkboxes = Array.from(
            section.querySelectorAll('.custom-box-options input[type="checkbox"]:not(:disabled)')
          );
          const target = checkboxes.find((cb) => multiOptionIds.has(cb.value));
          if (!target) return false;
          if (!target.checked) target.click();
          return section.querySelectorAll(".custom-box-choice-group").length > 0;
        });
        await sleep(150);

        check(
          `[${vp.name}] /shop.html custom box renders .custom-box-choice-group for multi-option item`,
          customBoxActivated === true
        );
        const customBox = await measurePills(
          page,
          "#custom-box-section .custom-box-choice-group .pdp-variant-option",
          "#custom-box-section"
        );
        check(
          `[${vp.name}] /shop.html custom box renders visible variant pills (${customBox.visible.length}) with zero <select>`,
          customBox.visible.length > 0 && customBox.nativeSelects === 0,
          `selects=${customBox.nativeSelects}`
        );
        const shortCustom = customBox.visible.filter((s) => s.height < 44);
        check(
          `[${vp.name}] /shop.html every custom-box variant pill has height >= 44px`,
          customBox.visible.length > 0 && shortCustom.length === 0,
          shortCustom.map((s) => `${s.text}:${Math.round(s.height)}px`).join(", ")
        );
        check(
          `[${vp.name}] /shop.html custom box has zero horizontal overflow`,
          customBox.scrollWidth <= customBox.innerWidth,
          `scrollWidth=${customBox.scrollWidth} innerWidth=${customBox.innerWidth}`
        );
      } finally {
        await context.close();
      }
    }

    /* ---- 3. Product detail pages (products/*.html) sticky bar on mobile ---- */
    console.log("\n3. Product pages (products/*.html) #pdpStickyVariantTrigger on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const selectFails = [];
      const overflowFails = [];
      const layoutFails = [];
      let checkedCount = 0;

      for (const file of variantProductPages) {
        const slug = file.replace(/\.html$/, "");
        const { context, page } = await openPage(browser, base, "/products/" + file, vp);
        try {
          // Scroll down so the sticky bar is guaranteed visible on every product page.
          await page.evaluate(() => {
            window.scrollTo({ top: document.body.scrollHeight * 0.6, behavior: "instant" });
          });
          await sleep(250);

          const m = await page.evaluate(() => {
            const bar = document.getElementById("pdpStickyBar");
            const trig = document.getElementById("pdpStickyVariantTrigger");
            const price = bar ? bar.querySelector(".pdp-sticky-price") : null;
            const btn = bar ? bar.querySelector(".pdp-sticky-add-btn") : null;
            if (!bar || !trig || !price || !btn) {
              return { missing: true };
            }
            const barRect = bar.getBoundingClientRect();
            const trigRect = trig.getBoundingClientRect();
            const priceRect = price.getBoundingClientRect();
            const btnRect = btn.getBoundingClientRect();
            return {
              missing: false,
              nativeSelects: bar.querySelectorAll("select").length,
              barVisible: bar.classList.contains("is-visible") && barRect.height > 0,
              trigHeight: trigRect.height,
              barHeight: barRect.height,
              priceRect: {
                left: priceRect.left,
                right: priceRect.right,
                top: priceRect.top,
                bottom: priceRect.bottom
              },
              trigRect: {
                left: trigRect.left,
                right: trigRect.right,
                top: trigRect.top,
                bottom: trigRect.bottom
              },
              btnRect: {
                left: btnRect.left,
                right: btnRect.right,
                top: btnRect.top,
                bottom: btnRect.bottom
              },
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth
            };
          });

          checkedCount++;
          if (m.missing || !m.barVisible) {
            layoutFails.push(`${slug}: sticky bar missing or hidden`);
            continue;
          }
          if (m.nativeSelects > 0) {
            selectFails.push(`${slug}:selects=${m.nativeSelects}`);
          }
          if (m.scrollWidth > m.innerWidth) {
            overflowFails.push(`${slug}:${m.scrollWidth}>${m.innerWidth}`);
          }
          // Single-row check and non-overlap check between price, trigger, and add button
          const priceRight = m.priceRect.right;
          const trigLeft = m.trigRect.left;
          const trigRight = m.trigRect.right;
          const btnLeft = m.btnRect.left;
          const priceMidY = (m.priceRect.top + m.priceRect.bottom) / 2;
          const trigMidY = (m.trigRect.top + m.trigRect.bottom) / 2;
          const btnMidY = (m.btnRect.top + m.btnRect.bottom) / 2;

          const overlapsHoriz = priceRight > trigLeft + 1 || trigRight > btnLeft + 1;
          const multiRow =
            m.barHeight > 88 ||
            Math.abs(priceMidY - trigMidY) > 24 ||
            Math.abs(trigMidY - btnMidY) > 16;
          if (overlapsHoriz || multiRow || m.trigHeight < 44) {
            layoutFails.push(
              `${slug}: barH=${Math.round(m.barHeight)} trigH=${Math.round(m.trigHeight)} ` +
                `priceR=${Math.round(priceRight)} trigL=${Math.round(trigLeft)} ` +
                `trigR=${Math.round(trigRight)} btnL=${Math.round(btnLeft)}`
            );
          }
        } finally {
          await context.close();
        }
      }

      check(
        `[${vp.name}] all ${checkedCount} variant product pages have zero <select> in sticky bar`,
        checkedCount === variantProductPages.length && selectFails.length === 0,
        selectFails.join(", ")
      );
      check(
        `[${vp.name}] all ${checkedCount} variant product pages have zero horizontal overflow`,
        checkedCount === variantProductPages.length && overflowFails.length === 0,
        overflowFails.join(", ")
      );
      check(
        `[${vp.name}] all ${checkedCount} variant product pages keep sticky bar single-row (>=44px trigger, zero overlap)`,
        checkedCount === variantProductPages.length && layoutFails.length === 0,
        layoutFails.join("; ")
      );
    }

    /* ---- 4. Desktop (1280x800) renders pills with zero overflow and zero <select> ---- */
    console.log("\n4. Desktop (1280x800) variant pills and zero overflow");
    {
      const { context, page } = await openPage(browser, base, "/shop.html", DESKTOP_VIEWPORT);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#shopGrid .variant-pill-group").length > 0,
          { timeout: 15000 }
        );
        const catalog = await measurePills(
          page,
          "#shopGrid .variant-pill-group .pdp-variant-option",
          "#shopGrid"
        );
        check(
          `[1280x800] /shop.html catalog renders variant pills (${catalog.visible.length}) with zero <select> and zero overflow`,
          catalog.visible.length > 0 &&
            catalog.nativeSelects === 0 &&
            catalog.scrollWidth <= catalog.innerWidth,
          `selects=${catalog.nativeSelects} scroll=${catalog.scrollWidth}/${catalog.innerWidth}`
        );

        await page.click('#filterRow button[data-filter="gift-sets"]');
        await page.waitForSelector(".bundle-card .bundle-variant-field .pdp-variant-option", {
          timeout: 10000
        });
        await sleep(200);
        const bundles = await measurePills(
          page,
          ".bundle-card .bundle-variant-field .pdp-variant-option",
          "#shopGrid"
        );
        check(
          `[1280x800] /shop.html gift sets render variant pills (${bundles.visible.length}) with zero <select> and zero overflow`,
          bundles.visible.length > 0 &&
            bundles.nativeSelects === 0 &&
            bundles.scrollWidth <= bundles.innerWidth,
          `selects=${bundles.nativeSelects} scroll=${bundles.scrollWidth}/${bundles.innerWidth}`
        );
      } finally {
        await context.close();
      }
    }
    {
      const samplePdp = "/products/" + variantProductPages[0];
      const { context, page } = await openPage(browser, base, samplePdp, DESKTOP_VIEWPORT);
      try {
        const pdpCheck = await page.evaluate(() => {
          const trig = document.getElementById("pdpStickyVariantTrigger");
          const sheet = document.getElementById("pdpStickyVariantSheet");
          const bar = document.getElementById("pdpStickyBar");
          return {
            hasTrigger: Boolean(trig),
            hasSheet: Boolean(sheet),
            barSelects: bar ? bar.querySelectorAll("select").length : -1,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });
        check(
          `[1280x800] ${samplePdp} renders sticky trigger + sheet with zero <select> and zero overflow`,
          pdpCheck.hasTrigger &&
            pdpCheck.hasSheet &&
            pdpCheck.barSelects === 0 &&
            pdpCheck.scrollWidth <= pdpCheck.innerWidth,
          JSON.stringify(pdpCheck)
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFailures:\n" + errors.join("\n"));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

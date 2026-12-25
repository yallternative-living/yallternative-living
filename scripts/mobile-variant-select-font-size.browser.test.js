/**
 * @fileoverview Browser regression suite enforcing the >=16px mobile font-size
 * floor on variant <select> controls (.variant-select, .bundle-variant-select,
 * .pdp-sticky-variant-select) so iOS Safari does not auto-zoom on tap, while
 * verifying zero horizontal overflow, single-row PDP sticky bar layout without
 * overlap, and unchanged desktop fine-pointer font sizes.
 *
 * Run: node scripts/mobile-variant-select-font-size.browser.test.js
 */

/* global window, document, getComputedStyle */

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

function measureSelects(page, selector) {
  return page.evaluate((sel) => {
    const els = Array.from(document.querySelectorAll(sel));
    const visible = els.filter((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
    });
    return {
      total: els.length,
      visible: visible.map((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          id: el.id || "",
          cls: el.className || "",
          fontSize: parseFloat(s.fontSize) || 0,
          height: r.height,
          whiteSpace: s.whiteSpace,
          textOverflow: s.textOverflow
        };
      }),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    };
  }, selector);
}

async function run() {
  const productsDir = path.join(ROOT, "products");
  const variantProductPages = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .filter((f) =>
      fs.readFileSync(path.join(productsDir, f), "utf8").includes('id="pdpStickyVariantSelect"')
    );

  console.log("\n0. Subject existence");
  check(
    `Found generated product pages with #pdpStickyVariantSelect (${variantProductPages.length})`,
    variantProductPages.length > 0
  );
  if (!variantProductPages.length) {
    process.exit(1);
  }

  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });

    /* ---- 1. Home page (/) .variant-select on mobile viewports ---- */
    console.log("\n1. Home page (/) .variant-select on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const { context, page } = await openPage(browser, base, "/", vp);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#featuredGrid .variant-select").length > 0,
          { timeout: 15000 }
        );
        const m = await measureSelects(page, "#featuredGrid .variant-select");
        check(
          `[${vp.name}] / renders visible .variant-select controls (${m.visible.length})`,
          m.visible.length > 0
        );
        const tooSmall = m.visible.filter((s) => s.fontSize < 16);
        check(
          `[${vp.name}] / every visible .variant-select computes font-size >= 16px`,
          m.visible.length > 0 && tooSmall.length === 0,
          tooSmall.map((s) => `${s.id}:${s.fontSize}px`).join(", ")
        );
        const tooShort = m.visible.filter((s) => s.height < 44);
        check(
          `[${vp.name}] / every visible .variant-select has height >= 44px`,
          m.visible.length > 0 && tooShort.length === 0,
          tooShort.map((s) => `${s.id}:${Math.round(s.height)}px`).join(", ")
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

    /* ---- 2. Shop page (/shop.html) .variant-select, gift sets, and custom box ---- */
    console.log("\n2. Shop page (/shop.html) .variant-select and .bundle-variant-select on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const { context, page } = await openPage(browser, base, "/shop.html", vp);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#shopGrid .variant-select").length > 0,
          { timeout: 15000 }
        );

        const catalog = await measureSelects(page, "#shopGrid .variant-select");
        check(
          `[${vp.name}] /shop.html renders visible .variant-select controls (${catalog.visible.length})`,
          catalog.visible.length > 0
        );
        const smallCatalog = catalog.visible.filter((s) => s.fontSize < 16);
        check(
          `[${vp.name}] /shop.html every visible .variant-select computes font-size >= 16px`,
          catalog.visible.length > 0 && smallCatalog.length === 0,
          smallCatalog.map((s) => `${s.id}:${s.fontSize}px`).join(", ")
        );
        check(
          `[${vp.name}] /shop.html catalog grid has zero horizontal overflow`,
          catalog.scrollWidth <= catalog.innerWidth,
          `scrollWidth=${catalog.scrollWidth} innerWidth=${catalog.innerWidth}`
        );

        // Gift-set bundle variant selects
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
        await page.waitForSelector(".bundle-card .bundle-variant-select", { timeout: 10000 });
        await sleep(200);

        const bundles = await measureSelects(page, ".bundle-card .bundle-variant-select");
        check(
          `[${vp.name}] /shop.html gift sets render visible .bundle-variant-select controls (${bundles.visible.length})`,
          bundles.visible.length > 0
        );
        const smallBundles = bundles.visible.filter((s) => s.fontSize < 16);
        check(
          `[${vp.name}] /shop.html every gift-set .bundle-variant-select computes font-size >= 16px`,
          bundles.visible.length > 0 && smallBundles.length === 0,
          smallBundles.map((s) => `${s.id}:${s.fontSize}px`).join(", ")
        );
        check(
          `[${vp.name}] /shop.html gift sets view has zero horizontal overflow`,
          bundles.scrollWidth <= bundles.innerWidth,
          `scrollWidth=${bundles.scrollWidth} innerWidth=${bundles.innerWidth}`
        );

        // Custom box builder variant selects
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
          return section.querySelectorAll(".custom-box-choice-select").length > 0;
        });
        await sleep(150);

        check(
          `[${vp.name}] /shop.html custom box renders .custom-box-choice-select for multi-option item`,
          customBoxActivated === true
        );
        const customBox = await measureSelects(page, "#custom-box-section .bundle-variant-select");
        check(
          `[${vp.name}] /shop.html custom box renders visible .bundle-variant-select controls (${customBox.visible.length})`,
          customBox.visible.length > 0
        );
        const smallCustom = customBox.visible.filter((s) => s.fontSize < 16);
        check(
          `[${vp.name}] /shop.html every custom-box .bundle-variant-select computes font-size >= 16px`,
          customBox.visible.length > 0 && smallCustom.length === 0,
          smallCustom.map((s) => `${s.id}:${s.fontSize}px`).join(", ")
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
    console.log("\n3. Product pages (products/*.html) #pdpStickyVariantSelect on mobile");
    for (const vp of MOBILE_VIEWPORTS) {
      const fontFails = [];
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
            const sel = document.getElementById("pdpStickyVariantSelect");
            const price = bar ? bar.querySelector(".pdp-sticky-price") : null;
            const btn = bar ? bar.querySelector(".pdp-sticky-add-btn") : null;
            if (!bar || !sel || !price || !btn) {
              return { missing: true };
            }
            const sStyle = getComputedStyle(sel);
            const barRect = bar.getBoundingClientRect();
            const selRect = sel.getBoundingClientRect();
            const priceRect = price.getBoundingClientRect();
            const btnRect = btn.getBoundingClientRect();
            return {
              missing: false,
              barVisible: bar.classList.contains("is-visible") && barRect.height > 0,
              fontSize: parseFloat(sStyle.fontSize) || 0,
              selHeight: selRect.height,
              barHeight: barRect.height,
              priceRect: {
                left: priceRect.left,
                right: priceRect.right,
                top: priceRect.top,
                bottom: priceRect.bottom
              },
              selRect: {
                left: selRect.left,
                right: selRect.right,
                top: selRect.top,
                bottom: selRect.bottom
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
          if (m.fontSize < 16) {
            fontFails.push(`${slug}:${m.fontSize}px`);
          }
          if (m.scrollWidth > m.innerWidth) {
            overflowFails.push(`${slug}:${m.scrollWidth}>${m.innerWidth}`);
          }
          // Single-row check and non-overlap check between price, selector, and add button
          const priceRight = m.priceRect.right;
          const selLeft = m.selRect.left;
          const selRight = m.selRect.right;
          const btnLeft = m.btnRect.left;
          const priceMidY = (m.priceRect.top + m.priceRect.bottom) / 2;
          const selMidY = (m.selRect.top + m.selRect.bottom) / 2;
          const btnMidY = (m.btnRect.top + m.btnRect.bottom) / 2;

          const overlapsHoriz = priceRight > selLeft + 1 || selRight > btnLeft + 1;
          const multiRow =
            m.barHeight > 88 ||
            Math.abs(priceMidY - selMidY) > 24 ||
            Math.abs(selMidY - btnMidY) > 16;
          if (overlapsHoriz || multiRow || m.selHeight < 44) {
            layoutFails.push(
              `${slug}: barH=${Math.round(m.barHeight)} selH=${Math.round(m.selHeight)} ` +
                `priceR=${Math.round(priceRight)} selL=${Math.round(selLeft)} ` +
                `selR=${Math.round(selRight)} btnL=${Math.round(btnLeft)}`
            );
          }
        } finally {
          await context.close();
        }
      }

      check(
        `[${vp.name}] all ${checkedCount} variant product pages have #pdpStickyVariantSelect font-size >= 16px`,
        checkedCount === variantProductPages.length && fontFails.length === 0,
        fontFails.join(", ")
      );
      check(
        `[${vp.name}] all ${checkedCount} variant product pages have zero horizontal overflow`,
        checkedCount === variantProductPages.length && overflowFails.length === 0,
        overflowFails.join(", ")
      );
      check(
        `[${vp.name}] all ${checkedCount} variant product pages keep sticky bar single-row with zero overlap`,
        checkedCount === variantProductPages.length && layoutFails.length === 0,
        layoutFails.join("; ")
      );
    }

    /* ---- 4. Desktop fine-pointer (>768px) preserves original compact font sizes ---- */
    console.log("\n4. Desktop fine-pointer (1280x800) preserves original font sizes");
    {
      const { context, page } = await openPage(browser, base, "/shop.html", DESKTOP_VIEWPORT);
      try {
        await page.waitForFunction(
          () => document.querySelectorAll("#shopGrid .variant-select").length > 0,
          { timeout: 15000 }
        );
        const catalog = await measureSelects(page, "#shopGrid .variant-select");
        check(
          `[1280x800] /shop.html .variant-select keeps compact desktop size (< 16px)`,
          catalog.visible.length > 0 && catalog.visible.every((s) => s.fontSize < 16),
          catalog.visible
            .slice(0, 3)
            .map((s) => `${s.fontSize}px`)
            .join(", ")
        );

        await page.click('#filterRow button[data-filter="gift-sets"]');
        await page.waitForSelector(".bundle-card .bundle-variant-select", { timeout: 10000 });
        await sleep(200);
        const bundles = await measureSelects(page, ".bundle-card .bundle-variant-select");
        check(
          `[1280x800] /shop.html .bundle-variant-select keeps compact desktop size (< 16px)`,
          bundles.visible.length > 0 && bundles.visible.every((s) => s.fontSize < 16),
          bundles.visible
            .slice(0, 3)
            .map((s) => `${s.fontSize}px`)
            .join(", ")
        );
      } finally {
        await context.close();
      }
    }
    {
      const samplePdp = "/products/" + variantProductPages[0];
      const { context, page } = await openPage(browser, base, samplePdp, DESKTOP_VIEWPORT);
      try {
        const fontSize = await page.evaluate(() => {
          const sel = document.getElementById("pdpStickyVariantSelect");
          return sel ? parseFloat(getComputedStyle(sel).fontSize) : 0;
        });
        check(
          `[1280x800] ${samplePdp} #pdpStickyVariantSelect keeps compact desktop size (< 16px)`,
          fontSize > 0 && fontSize < 16,
          `${fontSize}px`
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

/**
 * @fileoverview Browser regression suite enforcing the mobile touch-target
 * height floor (>=44px via --touch-target-min) and mobile micro-label font-size
 * floor (>=12px via --font-size-micro-mobile) across product pages, recently
 * viewed cards, and the cart drawer, with zero horizontal overflow at 390x844,
 * 360x640, and 1280x800.
 *
 * Auto-discovered by scripts/run-integration-tests.js via *.browser.test.js.
 * Run: node scripts/pdp-mobile-touch-type-floor.browser.test.js
 * Set CAPTURE_SCREENSHOTS=1 to save verification screenshots to /tmp/.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === "1";

const MOBILE_VIEWPORTS = [
  {
    name: "390x844",
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  },
  {
    name: "360x640",
    width: 360,
    height: 640,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true
  }
];

const DESKTOP_VIEWPORT = {
  name: "1280x800",
  width: 1280,
  height: 800,
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false
};

const MIN_TOUCH_HEIGHT_PX = 44;
const MIN_MOBILE_FONT_PX = 12;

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

function discoverProductPages() {
  const productsDir = path.join(ROOT, "products");
  const files = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort();

  const fullFeatured = [];
  for (const file of files) {
    const html = fs.readFileSync(path.join(productsDir, file), "utf8");
    const hasRating = /<a[^>]+class="[^"]*pdp-rating-summary/.test(html);
    const hasBundle = /<a[^>]+class="[^"]*pdp-bundle-shop-link/.test(html);
    const hasRitualLink = /<a[^>]+class="[^"]*pdp-ritual-item-name/.test(html);
    const hasRitualVar = /pdp-ritual-variant-group/.test(html);
    const hasVariantSmall = /pdp-variant-option[\s\S]{0,200}<small/.test(html);
    const hasMutedSmall = /<small[^>]+class="[^"]*muted/.test(html);
    if (
      hasRating &&
      hasBundle &&
      hasRitualLink &&
      hasRitualVar &&
      hasVariantSmall &&
      hasMutedSmall
    ) {
      fullFeatured.push(file);
    }
  }
  return { files, fullFeatured };
}

function discoverPricedVariantProducts() {
  const productsPath = path.join(ROOT, "assets", "data", "products.json");
  const data = JSON.parse(fs.readFileSync(productsPath, "utf8"));
  const list = Array.isArray(data.products) ? data.products : [];
  return list
    .filter(
      (p) =>
        p &&
        p.id &&
        !p.comingSoon &&
        p.inStock !== false &&
        p.stock !== 0 &&
        p.variants &&
        Array.isArray(p.variants.options) &&
        p.variants.options.length > 1 &&
        p.variants.options.some((o) => o && Number(o.priceDelta))
    )
    .map((p, idx) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      image: p.image,
      category: p.category,
      timestamp: Date.now() - idx * 1000
    }));
}

async function openPage(browser, base, urlPath, vp, opts = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.deviceScaleFactor || 1,
    isMobile: !!vp.isMobile,
    hasTouch: !!vp.hasTouch
  });
  await page.setCacheEnabled(false);

  if (opts.seedRecentlyViewed) {
    await page.evaluateOnNewDocument((items) => {
      try {
        localStorage.setItem("yl-recently-viewed", JSON.stringify(items));
      } catch {
        /* ignore */
      }
    }, opts.seedRecentlyViewed);
  }

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/inventory")) {
      return void req
        .respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ products: {} })
        })
        .catch(() => {});
    }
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
  await sleep(250);
  return { context, page };
}

function measureSelector(page, selector) {
  return page.evaluate((sel) => {
    const els = Array.from(document.querySelectorAll(sel));
    const visible = els.filter((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
    });
    return visible.map((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return {
        text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40),
        width: r.width,
        height: r.height,
        fontSize: parseFloat(s.fontSize) || 0,
        minHeight: s.minHeight
      };
    });
  }, selector);
}

async function run() {
  const { files, fullFeatured } = discoverProductPages();
  const variantProducts = discoverPricedVariantProducts();

  console.log("\n0. Subject existence");
  check(`Found generated product pages (${files.length})`, files.length > 0);
  check(
    `Found full-featured product pages with rating, bundle, ritual, variant, and review form (${fullFeatured.length})`,
    fullFeatured.length > 0
  );
  check(
    `Found multi-variant products with price deltas for recently viewed seeding (${variantProducts.length})`,
    variantProducts.length >= 3
  );
  if (!fullFeatured.length || variantProducts.length < 3) {
    process.exit(1);
  }

  // Pick a representative set of full-featured PDPs (prefer frankincense-salve first if present)
  const targetPages = [
    ...fullFeatured.filter((f) => f === "frankincense-salve.html"),
    ...fullFeatured.filter((f) => f !== "frankincense-salve.html")
  ].slice(0, 3);

  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    browser = await launchBrowser();

    /* ---- 1. Mobile viewports (390x844 and 360x640) ---- */
    console.log("\n1. Mobile touch-target heights (>=44px) and micro-label floors (>=12px)");
    for (const vp of MOBILE_VIEWPORTS) {
      for (let i = 0; i < targetPages.length; i++) {
        const file = targetPages[i];
        const slug = file.replace(/\.html$/, "");
        const seedItems = variantProducts.filter((p) => p.id !== slug).slice(0, 3);
        const { context, page } = await openPage(browser, base, "/products/" + file, vp, {
          seedRecentlyViewed: seedItems
        });

        try {
          if (i === 0) {
            // Check shared CSS custom properties in :root
            const tokens = await page.evaluate(() => {
              const cs = getComputedStyle(document.documentElement);
              return {
                touchMin: cs.getPropertyValue("--touch-target-min").trim(),
                microMobile: cs.getPropertyValue("--font-size-micro-mobile").trim()
              };
            });
            check(
              `[${vp.name}] :root defines --touch-target-min (44px) and --font-size-micro-mobile (0.75rem)`,
              tokens.touchMin === "44px" && tokens.microMobile === "0.75rem",
              JSON.stringify(tokens)
            );
          }

          // Touch targets >= 44px
          const touchSelectors = [
            "a.pdp-rating-summary",
            "a.pdp-bundle-shop-link",
            "a.pdp-ritual-item-name"
          ];
          for (const sel of touchSelectors) {
            const items = await measureSelector(page, sel);
            const tooShort = items.filter((item) => item.height < MIN_TOUCH_HEIGHT_PX - 0.5);
            check(
              `[${vp.name}] ${slug}: ${sel} (${items.length}) height >= ${MIN_TOUCH_HEIGHT_PX}px`,
              items.length > 0 && tooShort.length === 0,
              items.length === 0
                ? "no visible elements found"
                : tooShort.map((x) => `${x.text}:${x.height.toFixed(1)}px`).join(", ")
            );
          }

          // PDP micro-label font sizes >= 12px
          const pdpTypeSelectors = [
            ".pdp-variant-option small",
            ".pdp-ritual-variant-group .pdp-variant-option small",
            ".field label small.muted"
          ];
          for (const sel of pdpTypeSelectors) {
            const items = await measureSelector(page, sel);
            const tooSmall = items.filter((item) => item.fontSize < MIN_MOBILE_FONT_PX - 0.05);
            check(
              `[${vp.name}] ${slug}: ${sel} (${items.length}) font-size >= ${MIN_MOBILE_FONT_PX}px`,
              items.length > 0 && tooSmall.length === 0,
              items.length === 0
                ? "no visible elements found"
                : tooSmall.map((x) => `${x.text}:${x.fontSize.toFixed(2)}px`).join(", ")
            );
          }

          // Recently viewed cards + nested variant pills (first target page per viewport)
          if (i === 0) {
            await page.evaluate(() => {
              const sec = document.getElementById("pdpRecentlyViewedSection");
              if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
            });
            await page.waitForFunction(
              () => {
                const sec = document.getElementById("pdpRecentlyViewedSection");
                const css = document.querySelector(
                  'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
                );
                return !!(
                  sec &&
                  !sec.hidden &&
                  css &&
                  css.sheet &&
                  sec.querySelector(".recently-viewed-foot .pdp-variant-option small")
                );
              },
              { timeout: 15000 }
            );
            await sleep(250);

            const rvSelectors = [
              ".recently-viewed-foot .pdp-variant-option",
              ".recently-viewed-foot .pdp-variant-option small"
            ];
            for (const sel of rvSelectors) {
              const items = await measureSelector(page, sel);
              const tooSmall = items.filter((item) => item.fontSize < MIN_MOBILE_FONT_PX - 0.05);
              check(
                `[${vp.name}] ${slug}: ${sel} (${items.length}) font-size >= ${MIN_MOBILE_FONT_PX}px`,
                items.length > 0 && tooSmall.length === 0,
                items.length === 0
                  ? "no visible elements found"
                  : tooSmall.map((x) => `${x.text}:${x.fontSize.toFixed(2)}px`).join(", ")
              );
            }

            const rvOverflow = await page.evaluate(() => {
              const cards = Array.from(document.querySelectorAll(".recently-viewed-card"));
              return cards.map((card) => ({
                scrollWidth: card.scrollWidth,
                clientWidth: card.clientWidth
              }));
            });
            const rvOverflowFails = rvOverflow.filter((c) => c.scrollWidth > c.clientWidth + 1);
            check(
              `[${vp.name}] ${slug}: recently viewed cards (${rvOverflow.length}) have zero internal horizontal overflow`,
              rvOverflow.length > 0 && rvOverflowFails.length === 0,
              JSON.stringify(rvOverflowFails)
            );

            // Capture ritual bundle screenshot at 390x844 when requested
            if (CAPTURE && vp.name === "390x844") {
              await page.evaluate(() => {
                document.documentElement.setAttribute("data-theme", "light");
                const ritual = document.querySelector(".pdp-ritual-section, .pdp-ritual-box");
                if (ritual) ritual.scrollIntoView({ behavior: "instant", block: "start" });
              });
              await sleep(250);
              await page.screenshot({ path: "/tmp/pdp-ritual-mobile-390.png" });
            }

            // Cart drawer: add an item, open drawer, verify milestone labels & trust badges >= 12px and zero overflow
            await page.waitForFunction(
              () => window.YLCart && typeof window.YLCart.addItem === "function",
              { timeout: 10000 }
            );
            await page.evaluate(() => {
              window.YLCart.addItem({
                id: "frankincense-salve",
                name: "Y'all Heal Now Miracle Frankincense Salve",
                variant: "2 oz",
                image: "/assets/img/frankincense-salve.jpg",
                price: 20,
                qty: 1
              });
              if (typeof window.YLCart.open === "function") {
                window.YLCart.open();
              }
            });
            await page.waitForSelector("#yl-cart-drawer .yl-cart-trust-badges", {
              timeout: 10000
            });
            await sleep(250);

            const cartTypeSelectors = [
              ".yl-cart-trust-badges",
              ".yl-cart-milestone-pin .yl-cart-milestone-label"
            ];
            for (const sel of cartTypeSelectors) {
              const items = await measureSelector(page, sel);
              const tooSmall = items.filter((item) => item.fontSize < MIN_MOBILE_FONT_PX - 0.05);
              check(
                `[${vp.name}] cart drawer: ${sel} (${items.length}) font-size >= ${MIN_MOBILE_FONT_PX}px`,
                items.length > 0 && tooSmall.length === 0,
                items.length === 0
                  ? "no visible elements found"
                  : tooSmall.map((x) => `${x.text}:${x.fontSize.toFixed(2)}px`).join(", ")
              );
            }

            const milestoneOverlap = await page.evaluate(() => {
              const labels = Array.from(
                document.querySelectorAll(".yl-cart-milestone-pin .yl-cart-milestone-label")
              ).map((el) => {
                const r = el.getBoundingClientRect();
                return { text: (el.textContent || "").trim(), left: r.left, right: r.right };
              });
              const collisions = [];
              for (let k = 0; k < labels.length - 1; k++) {
                if (labels[k].right > labels[k + 1].left - 2) {
                  collisions.push(
                    `${labels[k].text}(${labels[k].right.toFixed(1)}) vs ${labels[k + 1].text}(${labels[k + 1].left.toFixed(1)})`
                  );
                }
              }
              return { count: labels.length, collisions };
            });
            check(
              `[${vp.name}] cart drawer milestone labels (${milestoneOverlap.count}) do not overlap`,
              milestoneOverlap.count >= 2 && milestoneOverlap.collisions.length === 0,
              milestoneOverlap.collisions.join(", ")
            );

            const drawerOverflow = await page.evaluate(() => {
              const drawer = document.getElementById("yl-cart-drawer");
              if (!drawer) return { missing: true };
              return {
                missing: false,
                scrollWidth: drawer.scrollWidth,
                clientWidth: drawer.clientWidth
              };
            });
            check(
              `[${vp.name}] cart drawer has zero horizontal overflow`,
              !drawerOverflow.missing &&
                drawerOverflow.scrollWidth <= drawerOverflow.clientWidth + 1,
              JSON.stringify(drawerOverflow)
            );

            if (CAPTURE && vp.name === "360x640") {
              await page.screenshot({ path: "/tmp/cart-drawer-mobile-360.png" });
            }
          }

          // Page horizontal overflow check
          const pageOverflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          }));
          check(
            `[${vp.name}] ${slug}: page has zero horizontal overflow`,
            pageOverflow.scrollWidth <= pageOverflow.innerWidth,
            `scrollWidth=${pageOverflow.scrollWidth} innerWidth=${pageOverflow.innerWidth}`
          );
        } finally {
          await context.close();
        }
      }
    }

    /* ---- 2. Desktop (1280x800) layout preservation and zero overflow ---- */
    console.log("\n2. Desktop (1280x800) layout preservation and zero overflow");
    {
      const sampleFile = targetPages[0];
      const slug = sampleFile.replace(/\.html$/, "");
      const { context, page } = await openPage(
        browser,
        base,
        "/products/" + sampleFile,
        DESKTOP_VIEWPORT
      );
      try {
        const desktop = await page.evaluate(() => {
          const bundleLink = document.querySelector("a.pdp-bundle-shop-link");
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            bundleMinHeight: bundleLink ? getComputedStyle(bundleLink).minHeight : null
          };
        });
        check(
          `[1280x800] ${slug}: zero horizontal overflow`,
          desktop.scrollWidth <= desktop.innerWidth,
          `scrollWidth=${desktop.scrollWidth} innerWidth=${desktop.innerWidth}`
        );
        check(
          `[1280x800] ${slug}: desktop .pdp-bundle-shop-link preserves 36px min-height`,
          desktop.bundleMinHeight === "36px",
          `minHeight=${desktop.bundleMinHeight}`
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

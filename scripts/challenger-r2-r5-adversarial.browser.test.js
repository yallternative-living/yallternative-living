/**
 * @fileoverview Empirical Adversarial Test Suite for R2 ("Complete the Ritual") and R5 (Google Merchant JSON-LD).
 *
 * Vector 1: R5 structured data -- shop.html ItemList offers plus noindex PDP doorways
 * Vector 2: R2 "Complete the Ritual" Interactive DOM State, Checkbox Toggling, Recalculation & Badge Triggers
 * Vector 3: R2 "Add All" / "Add Selected" / "Add Item" Cart Engine Synchronization & Milestone Triggers
 * Vector 4: R2 Shop Modal / Quick-View Ritual Section Interactivity
 * Vector 5: R2 Concurrency & Stress Behavior
 */

const fs = require("fs");
const path = require("path");
const PRODUCT_COUNT = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "assets", "data", "products.json"), "utf8")
).products.length;
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const {
  startFixtureStaticServer,
  formatCatalogPrice,
  selectRitualProduct
} = require("./lib/fixture-static-server.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");

let fixtureServer;
let fixtureCatalog;
let BASE;
let browser;
let passedCount = 0;
let failedCount = 0;
const failures = [];

function assert(condition, message) {
  if (condition) {
    passedCount++;
    console.log(`  ✓ ${message}`);
  } else {
    failedCount++;
    console.error(`  ✗ FAIL: ${message}`);
    failures.push(message);
  }
}

/* Every PDP and shop.html carry the Tawk.to chat loader, armed on the first
   pointerdown, keydown, scroll or touchstart -- the checkbox and button
   clicks below are exactly those. It inserts
   `<script async src="https://embed.tawk.to/...">`, and Chromium reports
   networkIdle (`networkidle0`) only once nothing has been in flight for
   500ms, so the navigations to shop.html and frankincense-salve.html after
   the ritual clicks were timed by tawk.to, not by the page: ~12.5s to
   net::ERR_CONNECTION_RESET without egress, the SDK's own widget traffic
   with it. This suite asserts nothing about chat or analytics, so abort
   whatever is not its own server and let idle depend on that alone. */
async function blockThirdPartyRequests(page) {
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    const local = url.startsWith(BASE) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
}

/* The cart drawer enters and leaves with a 320ms `translate` transition
   (cart.css). `:popover-open` flips at showPopover()/hidePopover(), i.e. at
   the START of each slide, so the DOM says "open" while the drawer is still
   entirely off the right edge and "closed" while it still covers the right
   420px of the page. Both bit this suite:

   - Clicking inside the drawer before it has slid on screen: Puppeteer clips
     the target's client rects to the viewport and throws "Node is either not
     clickable or not an Element" when nothing is left. Reproduced on demand
     with the transition slowed 5x, on the .yl-cart-close click.
   - Clicking the page behind the drawer before it has slid off: the click
     lands on the drawer. At 1280px the third ritual checkbox sits at x~864
     and the open drawer starts at x=860, so a fixed 200ms pause after
     .yl-cart-close (a 320ms transition) needed the runner to have started the
     transition promptly. CI run 353 (34069373060) lost that: the uncheck did
     not register, "Add Selected" added all three items, and the four cart
     assertions that followed failed on $48 instead of $29.99 -- with no
     relevant change in the tree, and green on the next push.

   Wait for the drawer to be where it will stay instead of for a clock. */
async function waitForDrawerOpen(page) {
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return false;
      const open = d.matches(":popover-open") || d.getAttribute("data-open") === "true";
      const r = d.getBoundingClientRect();
      return open && r.width > 0 && r.right <= document.documentElement.clientWidth + 0.5;
    },
    { timeout: 5000, polling: "raf" }
  );
}

async function waitForDrawerClosed(page) {
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return true;
      if (d.matches(":popover-open") || d.getAttribute("data-open") === "true") return false;
      const r = d.getBoundingClientRect();
      return (
        window.getComputedStyle(d).display === "none" ||
        r.width === 0 ||
        r.left >= document.documentElement.clientWidth - 0.5
      );
    },
    { timeout: 3000, polling: "raf" }
  );
}

function startServer() {
  return startFixtureStaticServer({
    root: ROOT,
    // A PDP redirects to the shop grid on load; neutralise it so the PDP
    // DOM and its interactions can be driven directly.
    transform: (body, info) =>
      info.pathname.startsWith("/products/") && info.pathname.endsWith(".html")
        ? body
            .toString("utf8")
            .replace(/window\.location\.replace\(.*?\);/g, "/* redirect neutralized for test */;")
        : body
  }).then((s) => {
    fixtureServer = s;
    fixtureCatalog = s.catalog;
    BASE = s.baseUrl;
    console.log(`Test server running at ${BASE}`);
  });
}

function stopServer() {
  return fixtureServer ? fixtureServer.close() : Promise.resolve();
}

// -----------------------------------------------------------------------------
// VECTOR 1: R5 GOOGLE MERCHANT JSON-LD SCHEMA VALIDATION
// -----------------------------------------------------------------------------
function testGoogleMerchantJsonLd() {
  console.log("\n================================================================================");
  console.log("VECTOR 1: R5 Structured Data -- indexable PDPs + lightweight shop.html ItemList");
  console.log("================================================================================");

  /* Every products/*.html page is a real, indexable, self-canonical PDP
     carrying its own Product or ProductGroup + BreadcrumbList JSON-LD.
     shop.html carries a lightweight URL-only ItemList of ListItem entries
     (position, url, name) pointing to those canonical product pages without
     embedding Product, Offer, AggregateRating, or Review graphs. */

  const productsDir = path.join(ROOT, "products");
  const htmlFiles = fs.readdirSync(productsDir).filter((f) => f.endsWith(".html"));
  assert(
    htmlFiles.length === PRODUCT_COUNT,
    `Found exactly ${PRODUCT_COUNT} PDP HTML files (found ${htmlFiles.length})`
  );

  const productsData = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  ).products;
  const productMap = new Map(productsData.map((p) => [p.id, p]));

  const validUrlRegex = /^https:\/\/[a-zA-Z0-9-._~:/?#[\]@!$&'()*+,;=]+$/;

  htmlFiles.forEach((file) => {
    const content = fs.readFileSync(path.join(productsDir, file), "utf8");
    const prodId = file.replace(".html", "");
    const rawProd = productMap.get(prodId);

    assert(Boolean(rawProd), `[${file}] has a matching entry in products.json`);

    // Real, indexable product pages (2026-09-02): own Product/ProductGroup +
    // BreadcrumbList JSON-LD, no noindex, self-canonical, no redirect.
    const isMultiVariant = Boolean(
      rawProd &&
      rawProd.variants &&
      Array.isArray(rawProd.variants.options) &&
      rawProd.variants.options.filter((o) => o && o.label).length > 1
    );
    const isProductGroup =
      isMultiVariant &&
      String((rawProd.variants && rawProd.variants.name) || "")
        .trim()
        .toLowerCase() !== "amount";
    const expectedType = isProductGroup ? "ProductGroup" : "Product";
    const jsonLdRegex = /<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi;
    const blocks = content.match(jsonLdRegex) || [];
    const types = blocks.map((b) => {
      try {
        return JSON.parse(b.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, ""))["@type"];
      } catch (e) {
        return "unparseable";
      }
    });
    assert(
      types.includes(expectedType) && types.includes("BreadcrumbList"),
      `[${file}] carries ${expectedType} and BreadcrumbList JSON-LD (found ${types.join(", ") || "none"})`
    );
    assert(
      !/<meta name="robots" content="[^"]*noindex/.test(content),
      `[${file}] is indexable (no noindex)`
    );
    assert(
      content.includes(
        `<link rel="canonical" href="https://yallternativeliving.com/products/${prodId}.html">`
      ),
      `[${file}] canonicalises to itself`
    );
    assert(!content.includes("window.location.replace"), `[${file}] does not redirect away`);

    // The visible breadcrumb is what a human landing here uses. Category and
    // product anchors are plain ids now; the old "#category-" prefix pointed
    // at an anchor nothing on shop.html handled.
    const crumbMatch = content.match(/<p class="breadcrumb">([\s\S]*?)<\/p>/);
    assert(Boolean(crumbMatch), `[${file}] renders a visible breadcrumb`);
    if (crumbMatch && rawProd) {
      const crumb = crumbMatch[1];
      assert(
        crumb.includes('<a href="/">Home</a>') &&
          crumb.includes('<a href="../shop.html">Shop</a>') &&
          crumb.includes(`href="../shop.html#${rawProd.category}"`),
        `[${file}] breadcrumb is Home > Shop > Category(#${rawProd && rawProd.category}) > Product`
      );
    }
  });

  // ---- shop.html: lightweight URL-only ItemList pointing to canonical PDPs ----
  const shopHtml = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
  const shopBlocks =
    shopHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
  const shopSchemas = [];
  shopBlocks.forEach((b, idx) => {
    try {
      shopSchemas.push(
        JSON.parse(
          b
            .replace(/^<script[^>]*>/, "")
            .replace(/<\/script>$/, "")
            .trim()
        )
      );
    } catch (err) {
      assert(false, `[shop.html] JSON-LD block #${idx + 1} parses: ${err.message}`);
    }
  });

  const itemList = shopSchemas.find((s) => s["@type"] === "ItemList");
  assert(Boolean(itemList), "shop.html carries an @type: ItemList block");

  if (itemList && Array.isArray(itemList.itemListElement)) {
    assert(
      itemList.itemListElement.length === productsData.length,
      `shop.html ItemList covers all ${productsData.length} products (found ${itemList.itemListElement.length})`
    );

    const byUrl = new Map(
      itemList.itemListElement.filter((e) => e && typeof e.url === "string").map((e) => [e.url, e])
    );

    productsData.forEach((prod, idx) => {
      const expectedUrl = `https://yallternativeliving.com/products/${prod.id}.html`;
      const entry = byUrl.get(expectedUrl);
      if (!entry) {
        assert(false, `[shop.html] ItemList has a ListItem entry for ${prod.id}`);
        return;
      }

      assert(entry["@type"] === "ListItem", `[shop.html] ${prod.id} entry is a ListItem`);
      assert(
        entry.position === idx + 1,
        `[shop.html] ${prod.id} position is ${idx + 1} (got ${entry.position})`
      );
      assert(entry.name === prod.name, `[shop.html] ${prod.id} name matches products.json`);
      assert(
        validUrlRegex.test(entry.url) && entry.url === expectedUrl,
        `[shop.html] ${prod.id} url is the canonical product page (${entry.url})`
      );
      assert(
        entry.item === undefined &&
          entry.offers === undefined &&
          entry.aggregateRating === undefined &&
          entry.review === undefined,
        `[shop.html] ${prod.id} ListItem has no embedded Product, Offer, AggregateRating, or Review fields`
      );
    });
  }
}

// -----------------------------------------------------------------------------
// VECTOR 2, 3, 4, 5: R2 PDP & MODAL RITUAL INTERACTIVE TESTS (PUPPETEER)
// -----------------------------------------------------------------------------
//
// From here on, `document`, `window` and `localStorage` appear only inside
// callbacks handed to page.evaluate()/$eval(), which Puppeteer serialises and
// runs in the page rather than in Node. Declaring those three names is the
// correct fix; a file-wide `eslint-disable no-undef` would also silence a real
// typo in the Node half of this suite (VECTOR 1 runs entirely in Node).
async function testRitualInteractivity() {
  console.log("\n================================================================================");
  console.log("VECTOR 2 & 3: R2 'Complete the Ritual' PDP Checkbox & Cart Synchronization");
  console.log("================================================================================");

  const page = await browser.newPage();
  await blockThirdPartyRequests(page);
  await page.setViewport({ width: 1280, height: 800 });

  page.on("pageerror", (err) => console.error("  [Page Error]", err.message));

  const freeShipThreshold = 40;
  const freeGiftThreshold = 60;
  const freeShipLabel = formatCatalogPrice(freeShipThreshold);
  const freeGiftLabel = formatCatalogPrice(freeGiftThreshold);
  const ritualThreshold = selectRitualProduct(fixtureCatalog, {
    minBuyablePairs: 2,
    minTotal: freeShipThreshold,
    requireUncheckLastDropsBelow: freeShipThreshold
  });
  const ritualStress = selectRitualProduct(fixtureCatalog, {
    minBuyablePairs: 2,
    excludeIds: [ritualThreshold.product.id]
  });
  const expectedCount3 = 1 + ritualThreshold.pairs.length;
  const total3 = ritualThreshold.total;
  const price3 = formatCatalogPrice(total3);
  const total2 =
    Math.round(ritualThreshold.defaultPrices.slice(0, -1).reduce((acc, n) => acc + n, 0) * 100) /
    100;
  const price2 = formatCatalogPrice(total2);
  const total1 = ritualThreshold.defaultPrices[0];
  const price1 = formatCatalogPrice(total1);
  const distanceToFreeShip = Math.round((freeShipThreshold - total2) * 100) / 100;
  const distanceLabel = formatCatalogPrice(distanceToFreeShip);
  const stressItemCount = 1 + ritualStress.pairs.length;
  const stressTotalQty = stressItemCount * 5;

  const navResp = await page.goto(`${BASE}${ritualThreshold.route}`, {
    waitUntil: "networkidle0"
  });
  assert(navResp.status() === 200, `${ritualThreshold.route} loaded successfully (HTTP 200)`);

  const ritualSectionExists = await page.$("#pdpRitualSection");
  assert(Boolean(ritualSectionExists), `${ritualThreshold.product.id} renders #pdpRitualSection`);

  // Verify initial multi-item state
  const checkboxes = await page.$$("#pdpRitualSection .pdp-ritual-checkbox");
  assert(
    checkboxes.length === expectedCount3,
    `${ritualThreshold.product.id} ritual section renders ${expectedCount3} checkboxes (got ${checkboxes.length})`
  );

  const initialTotal = await page.$eval("#pdpRitualTotalPrice", (el) => el.textContent.trim());
  assert(
    initialTotal === price3,
    `Initial ${expectedCount3}-item ritual total is ${price3} (got ${initialTotal})`
  );

  const initialBtnText = await page.$eval("#pdpRitualAddBtn", (el) => el.textContent.trim());
  assert(
    initialBtnText.includes("Add All to Cart"),
    `Initial button text is 'Add All to Cart' (got '${initialBtnText}')`
  );
  assert(initialBtnText.includes(price3), `Initial button displays price '${price3}'`);

  const initialBadgeHidden = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    initialBadgeHidden === false,
    `Free shipping badge is visible when bundle total (${price3}) >= ${freeShipLabel}`
  );

  // Verify 'This item' checkbox is disabled (cannot be unchecked alone)
  const firstCbDisabled = await page.$eval(
    "#pdpRitualSection .pdp-ritual-checkbox",
    (el) => el.disabled
  );
  assert(
    firstCbDisabled === true,
    "'This item' primary checkbox is disabled to guarantee anchor product"
  );

  // Step 1: Uncheck pairing 2 so remaining subtotal drops below free shipping threshold
  await checkboxes[2].click();
  await new Promise((r) => setTimeout(r, 100));

  const totalAfter1Uncheck = await page.$eval("#pdpRitualTotalPrice", (el) =>
    el.textContent.trim()
  );
  assert(
    totalAfter1Uncheck === price2,
    `Recalculated total for 2 items is ${price2} (got ${totalAfter1Uncheck})`
  );

  const btnText2Items = await page.$eval("#pdpRitualAddBtn", (el) => el.textContent.trim());
  assert(
    btnText2Items.includes("Add Selected (2) to Cart"),
    `Button text updated to 'Add Selected (2) to Cart' (got '${btnText2Items}')`
  );
  assert(btnText2Items.includes(price2), `Button displays updated price '${price2}'`);

  const badge2Items = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    badge2Items === true,
    `Free shipping badge is hidden when 2-item total (${price2}) < ${freeShipLabel}`
  );

  // Verify label is-checked class removed from unchecked item
  const item3Checked = await page.evaluate(() => {
    const items = document.querySelectorAll("#pdpRitualSection .pdp-ritual-item");
    return items[2].classList.contains("is-checked");
  });
  assert(item3Checked === false, "Unchecked ritual item had .is-checked class removed");

  // Step 2: Uncheck pairing 1 so only the anchor item remains
  await checkboxes[1].click();
  await new Promise((r) => setTimeout(r, 100));

  const totalAfter2Uncheck = await page.$eval("#pdpRitualTotalPrice", (el) =>
    el.textContent.trim()
  );
  assert(
    totalAfter2Uncheck === price1,
    `Recalculated total for 1 item is ${price1} (got ${totalAfter2Uncheck})`
  );

  const btnText1Item = await page.$eval("#pdpRitualAddBtn", (el) => el.textContent.trim());
  assert(
    btnText1Item.includes("Add Item to Cart"),
    `Button text updated to 'Add Item to Cart' (got '${btnText1Item}')`
  );
  assert(btnText1Item.includes(price1), `Button displays updated price '${price1}'`);

  const badge1Item = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    badge1Item === true,
    `Free shipping badge remains hidden when 1-item total (${price1}) < ${freeShipLabel}`
  );

  // Step 3: Re-check pairing 1 & 2
  await checkboxes[1].click();
  await new Promise((r) => setTimeout(r, 100));
  await checkboxes[2].click();
  await new Promise((r) => setTimeout(r, 100));

  const restoredTotal = await page.$eval("#pdpRitualTotalPrice", (el) => el.textContent.trim());
  assert(
    restoredTotal === price3,
    `Restored ${expectedCount3}-item total is ${price3} (got ${restoredTotal})`
  );
  const restoredBtn = await page.$eval("#pdpRitualAddBtn", (el) => el.textContent.trim());
  assert(restoredBtn.includes("Add All to Cart"), `Restored button text is 'Add All to Cart'`);
  const restoredBadge = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    restoredBadge === false,
    `Restored free shipping badge is visible (${price3} >= ${freeShipLabel})`
  );

  // ---------------------------------------------------------------------------
  // VECTOR 3: CART ENGINE SYNCHRONIZATION & MILESTONE TRIGGERS
  // ---------------------------------------------------------------------------
  console.log("\n>>> VECTOR 3: 1-Click Multi-Item Add Cart State & Drawer Synchronization");

  // Clear cart before testing add
  await page.evaluate(() => {
    localStorage.removeItem("yl_cart");
    if (window.YLCart && typeof window.YLCart.clear === "function") {
      window.YLCart.clear();
    }
  });

  // Click Add All to Cart
  await page.click("#pdpRitualAddBtn");
  await new Promise((r) => setTimeout(r, 300));

  // Check cart drawer open
  const isDrawerOpen = await page.$eval("#yl-cart-drawer", (el) => {
    return el.hasAttribute("data-open") || el.getAttribute("popover") !== null;
  });
  assert(
    isDrawerOpen === true,
    "Cart drawer opened automatically after clicking ritual Add All button"
  );

  // Verify cart item count and contents
  const cartState = await page.evaluate(() => {
    const items = window.YLCart
      ? window.YLCart.items()
      : JSON.parse(localStorage.getItem("yl_cart") || "[]");
    const count = window.YLCart ? window.YLCart.count() : 0;
    const subtotal = items.reduce(
      (acc, it) => acc + (it.price + (it.variantDelta || 0)) * (it.qty || 1),
      0
    );
    return { items, count, subtotal };
  });

  assert(
    cartState.items.length === expectedCount3,
    `Cart has exactly ${expectedCount3} items added (got ${cartState.items.length})`
  );
  assert(
    cartState.count === expectedCount3,
    `Cart total count is ${expectedCount3} (got ${cartState.count})`
  );
  assert(
    Math.abs(cartState.subtotal - total3) < 0.01,
    `Cart subtotal matches ${price3} (got ${formatCatalogPrice(cartState.subtotal)})`
  );

  // Check Milestone 1 (Free shipping) is unlocked, Milestone 2 (Free gift) not yet unlocked
  const pinStates = await page.evaluate(() => {
    const pins = document.querySelectorAll("#yl-cart-drawer .yl-cart-milestone-pin");
    return Array.from(pins).map((p) => p.classList.contains("is-reached"));
  });

  assert(
    pinStates.length >= 2,
    `Cart drawer renders at least 2 milestone pins (found ${pinStates.length})`
  );
  assert(
    pinStates[0] === true,
    `Milestone 1 (${freeShipLabel} Free Shipping) pin is marked reached in cart drawer (${price3} >= ${freeShipLabel})`
  );
  assert(
    pinStates[1] === false,
    `Milestone 2 (${freeGiftLabel} Free Salve) pin is not reached in cart drawer (${price3} < ${freeGiftLabel})`
  );

  // Close drawer -- once it has finished opening, and only move on once it
  // has finished closing (see waitForDrawerOpen/Closed above).
  await waitForDrawerOpen(page);
  await page.click(".yl-cart-close");
  await waitForDrawerClosed(page);

  // Test Adding 2-Item Selection
  await page.evaluate(() => {
    localStorage.removeItem("yl_cart");
    if (window.YLCart && typeof window.YLCart.clear === "function") {
      window.YLCart.clear();
    }
  });

  // Uncheck item 3, click Add Selected (2)
  await checkboxes[2].click();
  await new Promise((r) => setTimeout(r, 100));
  await page.click("#pdpRitualAddBtn");
  await new Promise((r) => setTimeout(r, 300));

  const cartState2 = await page.evaluate(() => {
    const items = window.YLCart ? window.YLCart.items() : [];
    const subtotal = items.reduce(
      (acc, it) => acc + (it.price + (it.variantDelta || 0)) * (it.qty || 1),
      0
    );
    return { items, subtotal };
  });

  assert(
    cartState2.items.length === 2,
    `Cart has 2 items after Add Selected (got ${cartState2.items.length})`
  );
  assert(
    Math.abs(cartState2.subtotal - total2) < 0.01,
    `Cart subtotal matches ${price2} (got ${formatCatalogPrice(cartState2.subtotal)})`
  );

  // Milestone 1 is NOT reached
  const pinStates2 = await page.evaluate(() => {
    const pins = document.querySelectorAll("#yl-cart-drawer .yl-cart-milestone-pin");
    return Array.from(pins).map((p) => p.classList.contains("is-reached"));
  });
  assert(
    pinStates2[0] === false,
    `Milestone 1 is not reached with ${price2} subtotal (< ${freeShipLabel})`
  );

  const countdownMsg = await page.$eval(".yl-cart-milestones-msg", (el) => el.textContent.trim());
  assert(
    countdownMsg.includes(`Add ${distanceLabel} `),
    `Milestone countdown correctly calculates distance to ${freeShipLabel} milestone (got: '${countdownMsg}')`
  );

  // ---------------------------------------------------------------------------
  // VECTOR 4: FOCUSED PHOTO LIGHTBOX (NO DUPLICATE RITUAL UPSELL)
  // ---------------------------------------------------------------------------
  console.log("\n>>> VECTOR 4: Focused Photo Lightbox (No Duplicate Ritual Upsell)");

  await page.goto(`${BASE}/shop.html`, { waitUntil: "networkidle0" });

  // Open lightbox modal for stress ritual product
  const lightboxImage = ritualStress.product.image || "assets/img/placeholder.jpg";
  const openedLightbox = await page.evaluate(
    (imgSrc, prodId) => {
      if (typeof window.openLightbox === "function") {
        window.openLightbox([imgSrc], imgSrc, prodId);
        return true;
      }
      return false;
    },
    lightboxImage,
    ritualStress.product.id
  );
  assert(openedLightbox === true, "window.openLightbox function executed on shop.html");
  await page.waitForSelector("#imageLightboxModal[open] #lightboxImage", { timeout: 5000 });

  const lightboxCheck = await page.evaluate(() => {
    const dialog = document.getElementById("imageLightboxModal");
    const img = document.getElementById("lightboxImage");
    return {
      open: Boolean(dialog && dialog.open),
      hasImage: Boolean(img && img.getAttribute("src")),
      hasRitualWrap: Boolean(document.getElementById("lightboxRitualWrap")),
      hasModalRitual: Boolean(document.getElementById("modalRitualSection"))
    };
  });
  assert(
    lightboxCheck.open && lightboxCheck.hasImage,
    "Shop lightbox modal opens and displays product image"
  );
  assert(
    !lightboxCheck.hasRitualWrap && !lightboxCheck.hasModalRitual,
    "Shop lightbox modal renders no #lightboxRitualWrap or #modalRitualSection upsell"
  );

  await page.click("#imageLightboxModal .lightbox-close");
  await page.waitForFunction(() => !document.querySelector("#imageLightboxModal[open]"));

  // ---------------------------------------------------------------------------
  // VECTOR 5: CONCURRENCY & RAPID MULTI-CLICK STRESS
  // ---------------------------------------------------------------------------
  console.log("\n>>> VECTOR 5: Concurrency & Rapid Stress Testing on Ritual Add Button");

  await page.goto(`${BASE}${ritualStress.route}`, { waitUntil: "networkidle0" });
  await page.evaluate(() => {
    localStorage.removeItem("yl_cart");
    if (window.YLCart && typeof window.YLCart.clear === "function") {
      window.YLCart.clear();
    }
  });

  // Rapidly click ritual Add All button 5 times in < 300ms
  await page.evaluate(() => {
    const btn = document.getElementById("pdpRitualAddBtn");
    if (btn) {
      for (let i = 0; i < 5; i++) {
        btn.click();
      }
    }
  });
  await new Promise((r) => setTimeout(r, 500));

  const stressCart = await page.evaluate(() => {
    return {
      items: window.YLCart ? window.YLCart.items() : [],
      count: window.YLCart ? window.YLCart.count() : 0
    };
  });

  assert(
    stressCart.items.length === stressItemCount,
    `Items array has ${stressItemCount} distinct product IDs without duplicates (got ${stressCart.items.length})`
  );
  assert(
    stressCart.count === stressTotalQty,
    `Rapid 5x clicks deterministically resulted in ${stressTotalQty} total items (got ${stressCart.count})`
  );

  await page.close();
}

async function testMobileRitualInteractivity() {
  console.log("\n================================================================================");
  console.log("VECTOR 6: Mobile Viewport (390x844) PDP Ritual, Cart Drawer Milestones & 5x Stress");
  console.log("================================================================================");

  const freeShipThreshold = 40;
  const ritualThreshold = selectRitualProduct(fixtureCatalog, {
    minBuyablePairs: 2,
    minTotal: freeShipThreshold,
    requireUncheckLastDropsBelow: freeShipThreshold
  });
  const ritualStress = selectRitualProduct(fixtureCatalog, {
    minBuyablePairs: 2,
    excludeIds: [ritualThreshold.product.id]
  });
  const expectedCount3 = 1 + ritualThreshold.pairs.length;
  const price3 = formatCatalogPrice(ritualThreshold.total);
  const total2 =
    Math.round(ritualThreshold.defaultPrices.slice(0, -1).reduce((acc, n) => acc + n, 0) * 100) /
    100;
  const price2 = formatCatalogPrice(total2);
  const stressItemCount = 1 + ritualStress.pairs.length;
  const stressTotalQty = stressItemCount * 5;

  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await blockThirdPartyRequests(page);
  await applyPuppeteerMobileViewport(page, "iphone");
  page.on("pageerror", (err) => console.error("  [Mobile Page Error]", err.message));

  const navResp = await page.goto(`${BASE}${ritualThreshold.route}`, {
    waitUntil: "networkidle0"
  });
  assert(
    navResp && navResp.status() === 200,
    `[mobile 390x844] ${ritualThreshold.route} loaded (HTTP ${navResp ? navResp.status() : "null"})`
  );

  const pdpOverflow = await measureHorizontalOverflow(page);
  assert(
    !pdpOverflow.hasOverflow,
    `[mobile 390x844] ${ritualThreshold.route} has zero horizontal overflow (${JSON.stringify(pdpOverflow)})`
  );

  await page.evaluate(() => {
    document
      .getElementById("pdpRitualSection")
      ?.scrollIntoView({ behavior: "instant", block: "center" });
  });
  await new Promise((r) => setTimeout(r, 100));

  const ritualTouch = await inspectTouchControls(page, ["#pdpRitualAddBtn"], {
    minHeight: 36,
    minWidth: 44
  });
  assert(
    ritualTouch.ok,
    `[mobile 390x844] #pdpRitualAddBtn has usable touch target (${JSON.stringify(ritualTouch.results)})`
  );

  const checkboxes = await page.$$("#pdpRitualSection .pdp-ritual-checkbox");
  assert(
    checkboxes.length === expectedCount3,
    `[mobile 390x844] ${ritualThreshold.product.id} ritual renders ${expectedCount3} checkboxes (got ${checkboxes.length})`
  );

  const initialTotal = await page.$eval("#pdpRitualTotalPrice", (el) => el.textContent.trim());
  const initialBadgeHidden = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    initialTotal === price3 && initialBadgeHidden === false,
    `[mobile 390x844] initial ritual total is ${price3} with free-shipping badge visible (got ${initialTotal}, badgeHidden=${initialBadgeHidden})`
  );

  // Uncheck pairing 2 -> drops below free-shipping threshold, badge hidden
  await checkboxes[2].click();
  await new Promise((r) => setTimeout(r, 100));
  const actualTotal2 = await page.$eval("#pdpRitualTotalPrice", (el) => el.textContent.trim());
  const badge2Hidden = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    actualTotal2 === price2 && badge2Hidden === true,
    `[mobile 390x844] 2-item ritual updates total to ${price2} and hides free-shipping badge (got ${actualTotal2}, badgeHidden=${badge2Hidden})`
  );

  // Re-check pairing 2 -> restores full total and badge visible
  await checkboxes[2].click();
  await new Promise((r) => setTimeout(r, 100));
  const restoredTotal = await page.$eval("#pdpRitualTotalPrice", (el) => el.textContent.trim());
  const restoredBadgeHidden = await page.$eval(
    "#pdpRitualShippingBadge",
    (el) => el.hidden || el.hasAttribute("hidden")
  );
  assert(
    restoredTotal === price3 && restoredBadgeHidden === false,
    `[mobile 390x844] re-checked ritual restores ${price3} and free-shipping badge`
  );

  // 1-click multi-item add-to-cart & #yl-cart-drawer milestone pin sync
  await page.evaluate(() => {
    localStorage.removeItem("yl_cart");
    if (window.YLCart && typeof window.YLCart.clear === "function") window.YLCart.clear();
  });
  await page.click("#pdpRitualAddBtn");
  await waitForDrawerOpen(page);

  const mobileCartState = await page.evaluate(() => {
    const items = window.YLCart ? window.YLCart.items() : [];
    const count = window.YLCart ? window.YLCart.count() : 0;
    const pins = Array.from(
      document.querySelectorAll("#yl-cart-drawer .yl-cart-milestone-pin")
    ).map((p) => p.classList.contains("is-reached"));
    return { itemLen: items.length, count, pins };
  });
  const drawerOverflow = await measureHorizontalOverflow(page);
  const drawerTouch = await inspectTouchControls(page, ["#yl-cart-drawer .yl-cart-close"], {
    minHeight: 36,
    minWidth: 36
  });
  assert(
    mobileCartState.itemLen === expectedCount3 &&
      mobileCartState.count === expectedCount3 &&
      mobileCartState.pins.length >= 2 &&
      mobileCartState.pins[0] === true &&
      mobileCartState.pins[1] === false,
    `[mobile 390x844] 1-click ritual add synced ${expectedCount3} items and milestone pins (${JSON.stringify(mobileCartState)})`
  );
  assert(
    !drawerOverflow.hasOverflow && drawerTouch.ok,
    `[mobile 390x844] open #yl-cart-drawer has zero horizontal overflow and usable close target (${JSON.stringify({ drawerOverflow, drawerTouch })})`
  );

  await page.click(".yl-cart-close");
  await waitForDrawerClosed(page);

  // Rapid 5x click stress at 390x844
  await page.goto(`${BASE}${ritualStress.route}`, { waitUntil: "networkidle0" });
  await page.evaluate(() => {
    localStorage.removeItem("yl_cart");
    if (window.YLCart && typeof window.YLCart.clear === "function") window.YLCart.clear();
    const btn = document.getElementById("pdpRitualAddBtn");
    if (btn) {
      for (let i = 0; i < 5; i++) btn.click();
    }
  });
  await waitForDrawerOpen(page);
  const stressCart = await page.evaluate(() => ({
    items: window.YLCart ? window.YLCart.items() : [],
    count: window.YLCart ? window.YLCart.count() : 0
  }));
  const stressOverflow = await measureHorizontalOverflow(page);
  assert(
    stressCart.items.length === stressItemCount &&
      stressCart.count === stressTotalQty &&
      !stressOverflow.hasOverflow,
    `[mobile 390x844] rapid 5x click stress produced ${stressItemCount} distinct items, count ${stressTotalQty}, and zero overflow (${JSON.stringify({ len: stressCart.items.length, count: stressCart.count, stressOverflow })})`
  );

  await page.close();
  await context.close();
}
// -----------------------------------------------------------------------------
async function run() {
  console.log("Starting Empirical Challenger 2 Test Suite (R2 & R5)...");
  await startServer();

  browser = await launchBrowser();

  try {
    testGoogleMerchantJsonLd();
    await testRitualInteractivity();
    await testMobileRitualInteractivity();
  } catch (err) {
    console.error("Unexpected test runner crash:", err);
    assert(false, `Test runner crashed: ${err.message}`);
  } finally {
    if (browser) await browser.close();
    await stopServer();
  }

  console.log("\n================================================================================");
  console.log(`CHALLENGER 2 SUITE SUMMARY: ${passedCount} checks passed, ${failedCount} failed.`);
  console.log("================================================================================");

  if (failedCount > 0) {
    console.error("\nFAILURES IDENTIFIED:");
    failures.forEach((f, idx) => console.error(`  ${idx + 1}. ${f}`));
    process.exit(1);
  } else {
    console.log("\nALL ADVERSARIAL STRESS & EMPIRICAL INTERACTION CHECKS PASSED EMPIRICALLY.");
    process.exit(process.exitCode ? 1 : 0);
  }
}

run();

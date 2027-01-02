/**
 * @fileoverview Adversarial Empirical Stress Test Suite for Milestone 4 (Apothecary Journal & Content Hub)
 * Empirical Challenger Verification Suite covering:
 *
 * Dimension 1: Mini-Card 1-Click Add to Cart DOM & Responsive Reflow (Mobile 375x667, Tablet 768x1024, Desktop 1200x800)
 * Dimension 2: 1-Click Add to Cart Browser Integration, YLCart State Mutation, Loyalty Points, & Smooth Drawer Transition
 * Dimension 3: Edge Cases, Referential Alias Resolution, Fuzzing, & XSS Defenses
 * Dimension 4: Tag Filter Interactivity & URL Hash-based SPA Navigation (both enableJournal=true and enableJournal=false)
 * Dimension 5: Axe-Core WCAG 2.2 AA Audits on Rendered Journal List, Post Detail, & Active Cart Drawer
 * Dimension 6: Playwright Multi-Engine Cross-Browser Compatibility (Chromium, Firefox, WebKit)
 *
 * Run: node scripts/m4-adversarial-challenger.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  playwrightLocalOnlyContextOptions,
  waitForAnimationFrames,
  waitForCondition,
  waitForFontsReady,
  waitForScrollSettled
} = require("./lib/browser-readiness.js");
// Required unguarded on purpose. This used to sit in a try/catch that set
// `playwright = null`, and Dimension 6 then logged "skipping" and passed --
// so the three-engine gate quietly reported green on any machine where the
// engines were not installed, which is every machine but the CI `browser`
// job (audit H-19). A missing engine is now a failure, not a skip.
const playwright = require("playwright");

const ROOT = path.resolve(__dirname, "..");

const { installMockDomGlobals } = require("./lib/mock-dom.js");

// Setup mock DOM environment before importing main.js
installMockDomGlobals({ pathname: "/journal.html" });

const mainScript = require("../assets/js/main.js");

let passed = 0;
let failed = 0;
const findings = [];

function assert(condition, label, detail = "") {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    const errMsg = `  ✗ ${label}${detail ? ` — ${detail}` : ""}`;
    console.error(errMsg);
    findings.push({ label, detail, status: "FAIL" });
  }
}

/* The Apothecary Journal is a content switch (content.json site.enableJournal).
   With it off, the build emits zero posts into journal-data.js and journal.html
   renders a "coming soon" notice -- so every dimension of this suite, which
   exists to test the journal, would have nothing to drive.

   Rather than skipping (a suite that quietly asserts nothing is worse than no
   suite) or hard-coding the flag's current value, the harness serves a
   journal-enabled FIXTURE: the two generated files the feature reads are
   replaced in flight with `enableJournal: true` and the posts from the
   unfiltered assets/data/journal/ posts. Everything else is served from disk.
   The suite therefore tests the journal feature itself, in either switch
   position, and challenger-m4-stress.browser.test.js separately asserts that
   the SWITCH is honoured (no posts, no feed items) when it is off.

   Dimension 4 Test 1 asserts the switched-OFF page, so it flips
   `serveJournalEnabled` to false for the duration. Both positions are
   fixtures now: the OFF fixture used to be "the real files", which was only
   true while the Journal was switched off in content.json -- the day it was
   switched on (2026-09-09) that test started asserting Coming Soon against a
   page full of posts. The switch position under test is never read off the
   repository's current setting. */
let serveJournalEnabled = true;

function journalPostHtmlFixture(reqPath) {
  if (!serveJournalEnabled) return null;
  const m = /^\/journal\/([a-z0-9-]+)\.html$/.exec(reqPath);
  if (!m) return null;
  const diskPath = path.join(ROOT, "journal", m[1] + ".html");
  if (fs.existsSync(diskPath)) return null;
  const bsd = require(path.join(ROOT, "scripts/build-site-data.js"));
  const content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
  const loaded = bsd.loadJournal(content);
  const posts = (loaded && loaded.posts) || [];
  const idx = posts.findIndex((p) => p && p.id === m[1]);
  if (idx === -1) return null;
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
  const productsById = {};
  (catalog.products || []).forEach((p) => {
    if (p && p.id) productsById[p.id] = p;
  });
  const categoryLabelMap = {};
  (catalog.categories || []).forEach((c) => {
    if (c && c.id) categoryLabelMap[c.id] = c.label || c.id;
  });
  let manifest = {};
  try {
    const manifestSrc = fs.readFileSync(path.join(ROOT, "assets/js/image-manifest.js"), "utf8");
    const mm = /window\.YL_IMAGE_MANIFEST\s*=\s*(\{[\s\S]*\});/.exec(manifestSrc);
    if (mm) manifest = JSON.parse(mm[1]);
  } catch (_e) {
    manifest = {};
  }
  const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const fm = /<footer\b[^>]*>([\s\S]*?)<\/footer>/i.exec(indexHtml);
  return bsd.renderJournalPostHtml(posts[idx], loaded, "https://yallternativeliving.com", {
    manifest,
    footerInner: fm ? fm[1] : "",
    productsById,
    categoryLabelMap,
    enableJournal: true,
    useBrandedOgCard: true,
    site: Object.assign({}, content.site || {}, { enableJournal: true }),
    search: content.search || {},
    newer: idx > 0 ? posts[idx - 1] : null,
    older: idx + 1 < posts.length ? posts[idx + 1] : null
  });
}

function journalFixture(reqPath) {
  if (reqPath === "/assets/js/journal-data.js") {
    const loaded = require(path.join(ROOT, "scripts/build-site-data.js")).loadJournal(
      JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"))
    );
    // Off = the wrapper without its posts, exactly what build-site-data.js
    // emits while site.enableJournal is false.
    const journal = JSON.stringify(
      serveJournalEnabled ? loaded : Object.assign({}, loaded, { posts: [] })
    );
    return `window.YL_JOURNAL = ${journal};`;
  }
  if (reqPath === "/assets/js/content-data.js") {
    const content = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    content.site.enableJournal = serveJournalEnabled;
    return `window.YL_CONTENT = ${JSON.stringify(content)};`;
  }
  return null;
}

async function runAdversarialStressSuite() {
  console.log("================================================================================");
  console.log("EMPIRICAL ADVERSARIAL CHALLENGER SUITE: MILESTONE 4 (JOURNAL & CONTENT HUB)");
  console.log("================================================================================");

  let server;
  let browser;

  try {
    server = await startStaticServer({
      root: ROOT,
      port: 0,
      onRequest(req, res, ctx) {
        const reqPath = ctx.pathname === "/" ? "/index.html" : ctx.pathname;
        const postHtml = journalPostHtmlFixture(reqPath);
        if (postHtml !== null) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store"
          });
          res.end(postHtml);
          return true;
        }
        const fixture = journalFixture(reqPath);
        if (fixture === null) return false;
        res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
        res.end(fixture);
        return true;
      }
    });
    const PORT = server.address().port;
    browser = await launchBrowser({ protocolTimeout: 60000 });

    // =========================================================================
    // DIMENSION 1: Mini-Card 1-Click Add to Cart DOM & Viewport Layout Reflow
    // =========================================================================
    console.log(
      "\n>>> DIMENSION 1: Mini-Card DOM & Responsive Viewport Layout (Mobile/Tablet/Desktop)"
    );

    const viewports = [
      { name: "Mobile (375x667)", width: 375, height: 667, isMobile: true },
      { name: "Tablet (768x1024)", width: 768, height: 1024, isMobile: false },
      { name: "Desktop (1200x800)", width: 1200, height: 800, isMobile: false }
    ];

    for (const vp of viewports) {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      try {
        await page.setViewport({ width: vp.width, height: vp.height });
        /* The old fragment address. main.js replaces it with the post's own
           static page (journal/<slug>.html), so this also proves the redirect
           lands on the page the cards, feed and sitemap link to. */
        await page.goto(`http://127.0.0.1:${PORT}/journal.html#post-magnesium-salve-benefits`, {
          waitUntil: "networkidle2"
        });
        await waitForCondition(
          page,
          () =>
            window.location.pathname === "/journal/magnesium-salve-benefits.html" &&
            document.readyState === "complete" &&
            Boolean(document.querySelector(".journal-featured-card")),
          { timeout: 5000 }
        );
        await waitForFontsReady(page);
        assert(
          (await page.evaluate(() => window.location.pathname)) ===
            "/journal/magnesium-salve-benefits.html",
          `${vp.name}: journal.html#post-<slug> redirects to the post's static page`
        );

        const cardMetrics = await page.evaluate(() => {
          const card = document.querySelector(".journal-featured-card");
          if (!card) return null;
          const rect = card.getBoundingClientRect();
          const btn = card.querySelector(".yl-add-item");
          const btnRect = btn ? btn.getBoundingClientRect() : null;
          const thumb = card.querySelector(".journal-featured-thumb");
          const thumbRect = thumb ? thumb.getBoundingClientRect() : null;
          const hasHScroll = document.documentElement.scrollWidth > window.innerWidth + 1;

          return {
            exists: true,
            cardWidth: rect.width,
            cardLeft: rect.left,
            cardRight: rect.right,
            windowWidth: window.innerWidth,
            hasHScroll,
            btnExists: !!btn,
            btnWidth: btnRect ? btnRect.width : 0,
            btnHeight: btnRect ? btnRect.height : 0,
            thumbExists: !!thumb,
            thumbWidth: thumbRect ? thumbRect.width : 0,
            thumbHeight: thumbRect ? thumbRect.height : 0
          };
        });

        assert(
          cardMetrics && cardMetrics.exists,
          `${vp.name}: .journal-featured-card renders in DOM`
        );
        assert(
          cardMetrics && !cardMetrics.hasHScroll,
          `${vp.name}: zero horizontal overflow (no horizontal scrollbar)`
        );
        assert(
          cardMetrics && cardMetrics.cardRight <= cardMetrics.windowWidth + 2,
          `${vp.name}: featured mini-card fits completely within viewport bounds`
        );
        assert(
          cardMetrics && cardMetrics.btnExists && cardMetrics.btnHeight >= 30,
          `${vp.name}: Add to Cart button meets accessible touch target size (height=${cardMetrics?.btnHeight}px >= 30px)`
        );
        assert(
          cardMetrics && cardMetrics.thumbExists && cardMetrics.thumbWidth > 0,
          `${vp.name}: Product thumbnail renders with positive dimension (${cardMetrics?.thumbWidth}x${cardMetrics?.thumbHeight}px)`
        );

        // Theme switching verification (Light Mode & Dark Mode)
        await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
        const lightBg = await page.evaluate(() => {
          const card = document.querySelector(".journal-featured-card");
          return card ? getComputedStyle(card).backgroundColor : "";
        });
        assert(
          lightBg && lightBg !== "rgba(0, 0, 0, 0)",
          `${vp.name}: renders distinct background in Light Mode (${lightBg})`
        );

        await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
        const darkBg = await page.evaluate(() => {
          const card = document.querySelector(".journal-featured-card");
          return card ? getComputedStyle(card).backgroundColor : "";
        });
        assert(
          darkBg && darkBg !== "rgba(0, 0, 0, 0)",
          `${vp.name}: renders distinct background in Dark Mode (${darkBg})`
        );
      } finally {
        await page.close();
      }
    }

    // =========================================================================
    // DIMENSION 2: 1-Click Add to Cart Integration, State, Points & Drawer
    // =========================================================================
    console.log(
      "\n>>> DIMENSION 2: 1-Click Add to Cart Integration, YLCart State, Loyalty Points & Drawer Reflow"
    );

    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      try {
        await page.setViewport({ width: 1200, height: 800 });
        await page.goto(`http://127.0.0.1:${PORT}/journal.html#post-magnesium-salve-benefits`, {
          waitUntil: "networkidle2"
        });
        await waitForCondition(
          page,
          () =>
            window.location.pathname === "/journal/magnesium-salve-benefits.html" &&
            document.readyState === "complete" &&
            Boolean(document.querySelector(".journal-featured-card .yl-add-item")) &&
            Boolean(window.YLCart),
          { timeout: 5000 }
        );
        await waitForFontsReady(page);

        // Clear cart first to ensure sterile test state
        await page.evaluate(() => {
          if (window.YLCart && typeof window.YLCart.clear === "function") {
            window.YLCart.clear();
          }
        });

        const initialCartCount = await page.evaluate(() => window.YLCart.count());
        assert(initialCartCount === 0, "Initial cart count is 0 before adding item");

        // Scroll to the featured button and settle
        await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          if (btn) btn.scrollIntoView({ block: "center", behavior: "instant" });
        });
        await waitForScrollSettled(page);

        // Record scroll position right before clicking Add to Cart
        const scrollBefore = await page.evaluate(() => window.scrollY);

        // Trigger Add to Cart via click() on the button element
        await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          if (btn) btn.click();
        });
        await waitForCondition(
          page,
          () => {
            const drawer = document.getElementById("yl-cart-drawer");
            const isOpen = drawer
              ? drawer.hasAttribute("data-open") ||
                drawer.classList.contains("open") ||
                drawer.matches(":popover-open")
              : false;
            return Boolean(window.YLCart && window.YLCart.count() >= 1 && isOpen);
          },
          { timeout: 5000 }
        );
        await waitForAnimationFrames(page, 2);

        const afterClickState = await page.evaluate(() => {
          const items = window.YLCart.items();
          const count = window.YLCart.count();
          const drawer = document.getElementById("yl-cart-drawer");
          const isOpen = drawer
            ? drawer.hasAttribute("data-open") ||
              (typeof drawer.matches === "function" && drawer.matches(":popover-open"))
            : false;
          const pointsCounterPresent = !!document.getElementById("cart-points-count");
          const scrollAfter = window.scrollY;

          return {
            count,
            items,
            isOpen,
            pointsCounterPresent,
            scrollAfter
          };
        });

        assert(
          afterClickState.count === 1,
          `Clicking Add to Cart increments count to 1 (got: ${afterClickState.count})`
        );
        assert(
          afterClickState.items.length === 1 && afterClickState.items[0].id === "sleep-salve",
          `Item ID correctly resolved to 'sleep-salve' via alias 'magnesium-body-butter' (got: ${afterClickState.items[0]?.id})`
        );
        assert(
          afterClickState.items[0].price === 20,
          `Item price correctly parsed as 20 (got: ${afterClickState.items[0]?.price})`
        );
        assert(
          afterClickState.isOpen,
          "Cart drawer opened automatically after clicking Add to Cart"
        );
        assert(
          Math.abs(afterClickState.scrollAfter - scrollBefore) < 5,
          `Page scroll remained perfectly stable without jump (delta: ${Math.abs(afterClickState.scrollAfter - scrollBefore)}px)`
        );
        assert(
          afterClickState.pointsCounterPresent === false,
          "Cart drawer shows no Alt-Points counter: nothing credits the points and " +
            "redeem-points answers 410 (audit C-1), so the promise was withdrawn"
        );

        // Close drawer and navigate to second post (#post-small-batch-difference)
        await page.evaluate(() => {
          if (window.YLCart && typeof window.YLCart.close === "function") {
            window.YLCart.close();
          }
        });
        // The second post is its own page now; go there directly.
        await page.goto(`http://127.0.0.1:${PORT}/journal/small-batch-difference.html`, {
          waitUntil: "networkidle2"
        });
        await waitForCondition(
          page,
          () =>
            document.readyState === "complete" &&
            Boolean(document.querySelector(".journal-featured-card .yl-add-item")),
          { timeout: 5000 }
        );
        await waitForFontsReady(page);

        // Scroll to featured card on second post
        await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          if (btn) btn.scrollIntoView({ block: "center", behavior: "instant" });
        });
        await waitForScrollSettled(page);

        // Click Add to Cart for the second post's featured product. Which
        // product that is, and what it costs, is read from the data the page
        // renders from (journal/*.json + products.json) rather than pinned
        // here: the data-integrity fix repointed this post's feature, and a
        // hardcoded pair would fail on every legitimate content edit.
        const journalData = require("./build-site-data.js").loadJournal(
          JSON.parse(
            fs.readFileSync(path.join(__dirname, "..", "assets", "data", "content.json"), "utf8")
          )
        );
        const productsData = JSON.parse(
          fs.readFileSync(path.join(__dirname, "..", "assets", "data", "products.json"), "utf8")
        );
        const journalPosts = Array.isArray(journalData) ? journalData : journalData.posts || [];
        const productList = Array.isArray(productsData)
          ? productsData
          : productsData.products || [];
        const secondPost = journalPosts.find(
          (post) => (post.id || post.slug) === "small-batch-difference"
        );
        const secondFeaturedRef =
          (secondPost &&
            (secondPost.featuredProduct ||
              secondPost.featured_product ||
              secondPost.featuredProductId)) ||
          null;
        assert(
          Boolean(secondFeaturedRef),
          "journal post 'small-batch-difference' names a featured product"
        );
        const resolveProduct = (ref) =>
          productList.find(
            (pr) => pr.id === ref || (Array.isArray(pr.aliases) && pr.aliases.indexOf(ref) !== -1)
          ) || null;
        const secondProduct = resolveProduct(secondFeaturedRef);
        assert(
          Boolean(secondProduct),
          `Featured reference '${secondFeaturedRef}' resolves to a catalogue product`
        );
        const secondId = secondProduct ? secondProduct.id : secondFeaturedRef;
        // Whole-dollar display: every catalogue price is an integer.
        const expectedSubtotal = String(20 + (secondProduct ? Number(secondProduct.price) : 0));
        await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          if (btn) btn.click();
        });
        await waitForCondition(
          page,
          () => {
            const drawer = document.getElementById("yl-cart-drawer");
            const isOpen = drawer
              ? drawer.hasAttribute("data-open") ||
                drawer.classList.contains("open") ||
                drawer.matches(":popover-open")
              : false;
            const subtotalEl =
              document.querySelector(".yl-cart-subtotal-val") ||
              document.querySelector(".yl-cart-subtotal strong");
            return Boolean(
              window.YLCart &&
              window.YLCart.count() >= 2 &&
              isOpen &&
              subtotalEl &&
              subtotalEl.textContent.trim()
            );
          },
          { timeout: 5000 }
        );
        await waitForAnimationFrames(page, 2);

        const multiItemState = await page.evaluate(() => {
          const items = window.YLCart.items();
          const count = window.YLCart.count();
          const pointsCounterPresent = !!document.getElementById("cart-points-count");
          const subtotalEl =
            document.querySelector(".yl-cart-subtotal-val") ||
            document.querySelector(".yl-cart-subtotal strong");
          const subtotalText = subtotalEl ? subtotalEl.textContent.trim() : null;

          return {
            count,
            itemsCount: items.length,
            itemIds: items.map((i) => i.id),
            pointsCounterPresent,
            subtotalText
          };
        });

        assert(multiItemState.count === 2, `Cart count is now 2 (got: ${multiItemState.count})`);
        assert(
          multiItemState.itemIds.includes("sleep-salve") &&
            multiItemState.itemIds.includes(secondId) &&
            secondId !== "sleep-salve",
          `Cart contains both resolved items ['sleep-salve', '${secondId}'] (got: ${JSON.stringify(multiItemState.itemIds)})`
        );
        assert(
          multiItemState.pointsCounterPresent === false &&
            typeof multiItemState.subtotalText === "string" &&
            multiItemState.subtotalText.includes(expectedSubtotal),
          `Cart drawer quotes the real $${expectedSubtotal} subtotal and no Alt-Points counter ` +
            `(got: '${multiItemState.subtotalText}', counter present: ${multiItemState.pointsCounterPresent})`
        );

        // Rapid multi-click stress testing: click Add button 5 times rapidly.
        // The second post's featured product carries real stock (`shea-butter` has stock: 4),
        // so the cart's stock cap clamps its quantity at Math.min(1 + 5, maxQty) instead of
        // overselling stock.
        const secondMaxQty = await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          return btn ? Number(btn.getAttribute("data-item-max-quantity")) || 99 : 99;
        });
        for (let i = 0; i < 5; i++) {
          await page.evaluate(() => {
            const btn = document.querySelector(".journal-featured-card .yl-add-item");
            if (btn) btn.click();
          });
        }
        await waitForAnimationFrames(page, 2);

        const expectedRapidCount = 1 + Math.min(1 + 5, secondMaxQty);
        const rapidClickCount = await page.evaluate(() => window.YLCart.count());
        assert(
          rapidClickCount === expectedRapidCount,
          `Rapid multi-clicking handled deterministically within stock cap (count: ${rapidClickCount} == ${expectedRapidCount})`
        );
      } finally {
        await page.close();
      }
    }

    // =========================================================================
    // DIMENSION 3: Edge Cases, Referential Resolution, Fuzzing & XSS Defenses
    // =========================================================================
    console.log("\n>>> DIMENSION 3: Referential Resolution, Fuzzing & XSS Defenses");

    // Unit level testing of exported helpers
    const {
      findFeaturedProduct,
      getReadingTime,
      renderJournalTagsHtml,
      renderFeaturedProductCardHtml
    } = mainScript;

    // 1. Referential product resolution
    assert(typeof findFeaturedProduct === "function", "findFeaturedProduct helper is exported");

    // Inject mock products catalog into window.YL_PRODUCTS
    global.window.YL_PRODUCTS = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve (2oz)",
          price: 20,
          category: "salves",
          image: "assets/img/sleep.jpg"
        },
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          price: 20,
          category: "salves",
          image: "assets/img/frank.jpg"
        },
        {
          id: "shea-butter",
          name: "Whipped Shea Butter",
          price: 16.0,
          category: "body",
          image: "assets/img/shea.jpg"
        }
      ]
    };

    // Direct resolution
    const directProd = findFeaturedProduct("sleep-salve");
    assert(
      directProd && directProd.id === "sleep-salve",
      "findFeaturedProduct resolves exact product ID"
    );

    // Alias resolution
    const alias1 = findFeaturedProduct("magnesium-body-butter");
    assert(
      alias1 && alias1.id === "sleep-salve",
      "findFeaturedProduct resolves alias 'magnesium-body-butter' -> 'sleep-salve'"
    );

    const alias2 = findFeaturedProduct("pine-tar-salve");
    assert(
      alias2 && alias2.id === "frankincense-salve",
      "findFeaturedProduct resolves alias 'pine-tar-salve' -> 'frankincense-salve'"
    );

    const alias3 = findFeaturedProduct("lavender-butter");
    assert(
      alias3 && alias3.id === "shea-butter",
      "findFeaturedProduct resolves alias 'lavender-butter' -> 'shea-butter'"
    );

    // Fuzz invalid / missing product IDs
    assert(findFeaturedProduct(null) === null, "findFeaturedProduct(null) returns null");
    assert(findFeaturedProduct(undefined) === null, "findFeaturedProduct(undefined) returns null");
    assert(findFeaturedProduct("") === null, "findFeaturedProduct('') returns null");
    assert(
      findFeaturedProduct("completely-non-existent-product-999") === null,
      "findFeaturedProduct(nonExistent) returns null"
    );

    // 2. Reading time calculation
    assert(typeof getReadingTime === "function", "getReadingTime helper is exported");
    assert(
      getReadingTime(null) === "1 min read",
      "getReadingTime(null) returns fallback '1 min read'"
    );
    assert(getReadingTime({}) === "1 min read", "getReadingTime({}) returns fallback '1 min read'");
    assert(
      getReadingTime({ readingTime: "7 min read" }) === "7 min read",
      "getReadingTime honors explicit readingTime property"
    );

    const postWithWords = {
      content: Array(600).fill("botanical").join(" "),
      excerpt: "Short excerpt"
    };
    assert(
      getReadingTime(postWithWords) === "4 min read",
      "getReadingTime calculates dynamic reading time from word count (600 words -> ~4 min)"
    );

    const postWithHtml = {
      content: "<div>" + Array(400).fill("<p>herbal</p>").join(" ") + "</div>"
    };
    assert(
      getReadingTime(postWithHtml) === "2 min read",
      "getReadingTime strips HTML tags before counting words (400 words -> 2 min)"
    );

    // 3. Topical tags rendering & XSS defense
    assert(typeof renderJournalTagsHtml === "function", "renderJournalTagsHtml helper is exported");
    assert(renderJournalTagsHtml(null) === "", "renderJournalTagsHtml(null) returns empty string");
    assert(renderJournalTagsHtml([]) === "", "renderJournalTagsHtml([]) returns empty string");

    const xssTags = [
      '<script>alert("xss")</script>',
      '"><img src=x onerror=alert(1)>',
      "Normal Tag"
    ];
    const tagsHtml = renderJournalTagsHtml(xssTags);
    assert(!tagsHtml.includes("<script>"), "renderJournalTagsHtml escapes <script> tag");
    assert(
      tagsHtml.includes("&quot;&gt;&lt;img"),
      "renderJournalTagsHtml encodes quotes and angle brackets preventing attribute breakout"
    );
    assert(
      tagsHtml.includes("&lt;script&gt;"),
      "renderJournalTagsHtml encodes HTML entities properly"
    );

    // 4. Featured product card rendering & non-existent safety
    assert(
      typeof renderFeaturedProductCardHtml === "function",
      "renderFeaturedProductCardHtml helper is exported"
    );
    assert(
      renderFeaturedProductCardHtml("non-existent-id") === "",
      "renderFeaturedProductCardHtml returns '' for unresolvable ID"
    );

    // =========================================================================
    // DIMENSION 4: Tag Filter Interactivity & URL Hash-based Navigation
    // =========================================================================
    console.log("\n>>> DIMENSION 4: Tag Filter Interactivity & SPA Hash Navigation");

    // Test 1: switched-OFF state -> Coming Soon, served from the OFF fixture
    // (content-data.js with enableJournal false, journal-data.js with no
    // posts) so the assertion holds whichever way the real switch is set.
    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      serveJournalEnabled = false;
      try {
        await page.goto(`http://127.0.0.1:${PORT}/journal.html`, { waitUntil: "networkidle2" });
        await waitForCondition(page, () => Boolean(document.querySelector("#journalApp h2")), {
          timeout: 5000
        });

        const comingSoonRendered = await page.evaluate(() => {
          const h2 = document.querySelector("#journalApp h2");
          return h2 ? h2.textContent.includes("Journal Coming Soon") : false;
        });
        assert(
          comingSoonRendered,
          "When enableJournal is false, journalApp displays 'Journal Coming Soon' notice"
        );
      } finally {
        serveJournalEnabled = true;
        await page.close();
      }
    }

    // Test 2: Active Journal State (enableJournal=true intercept via Object.defineProperty)
    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      try {
        await page.evaluateOnNewDocument(() => {
          let _val = null;
          Object.defineProperty(window, "YL_CONTENT", {
            get: () => _val,
            set: (v) => {
              if (v && v.site) v.site.enableJournal = true;
              _val = v;
            },
            configurable: true
          });
        });

        await page.goto(`http://127.0.0.1:${PORT}/journal.html`, { waitUntil: "networkidle2" });
        await waitForCondition(
          page,
          () => document.querySelectorAll("#journalApp article.card").length >= 2,
          { timeout: 5000 }
        );

        // Verify active list view rendered cards
        const activeCards = await page.evaluate(
          () => document.querySelectorAll("#journalApp article.card").length
        );
        assert(activeCards >= 2, `Active journal list view displays ${activeCards} post cards`);

        // Click first topical tag button on first card
        const tagText = await page.evaluate(() => {
          const firstTag = document.querySelector("#journalApp .journal-tag");
          if (!firstTag) return null;
          const t = firstTag.getAttribute("data-tag");
          firstTag.click();
          return t;
        });
        await waitForCondition(
          page,
          () => Boolean(document.querySelector(".journal-filter-banner")),
          { timeout: 3000 }
        );

        const filterBanner = await page.evaluate(() => {
          const banner = document.querySelector(".journal-filter-banner");
          const clearBtn = document.getElementById("journalClearFilter");
          return {
            exists: !!banner,
            bannerText: banner ? banner.textContent : "",
            clearBtnExists: !!clearBtn
          };
        });

        assert(filterBanner.exists, `Clicking tag '${tagText}' activates .journal-filter-banner`);
        assert(filterBanner.clearBtnExists, "Filter banner provides 'Clear Filter ✕' button");

        // Clear filter
        await page.evaluate(() => {
          const btn = document.getElementById("journalClearFilter");
          if (btn) btn.click();
        });
        await waitForCondition(
          page,
          () => document.querySelector(".journal-filter-banner") === null,
          { timeout: 3000 }
        );

        const clearedBanner = await page.evaluate(() =>
          document.querySelector(".journal-filter-banner")
        );
        assert(clearedBanner === null, "Clicking 'Clear Filter' successfully clears tag filter");

        // Navigate to post via card title link -- a real link to the post's
        // static page now, not a hash the list re-renders on.
        await Promise.all([
          page.waitForNavigation({ waitUntil: "networkidle2" }),
          page.evaluate(() => {
            const link = document.querySelector(
              '#journalApp article.card h3 a[href="/journal/magnesium-salve-benefits.html"]'
            );
            if (link) link.click();
          })
        ]);
        await waitForCondition(
          page,
          () =>
            Boolean(
              document.querySelector(".journal-detail") && document.getElementById("journalBackBtn")
            ),
          { timeout: 5000 }
        );

        const isDetailView = await page.evaluate(() => {
          const detail = document.querySelector(".journal-detail");
          const backBtn = document.getElementById("journalBackBtn");
          return (
            !!detail &&
            !!backBtn &&
            window.location.pathname === "/journal/magnesium-salve-benefits.html"
          );
        });
        assert(
          isDetailView,
          "Card link opens journal/magnesium-salve-benefits.html with its .journal-detail view"
        );

        // Click Back link
        await Promise.all([
          page.waitForNavigation({ waitUntil: "networkidle2" }),
          page.evaluate(() => {
            const back = document.getElementById("journalBackBtn");
            if (back) back.click();
          })
        ]);
        await waitForCondition(
          page,
          () => document.querySelectorAll("#journalApp article.card").length > 0,
          { timeout: 5000 }
        );

        const backToList = await page.evaluate(
          () => document.querySelectorAll("#journalApp article.card").length > 0
        );
        assert(backToList, "Clicking '← Back to Journal' returns to full post listing");
      } finally {
        await page.close();
      }
    }

    // =========================================================================
    // DIMENSION 5: Axe-Core WCAG 2.2 AA Audit on Journal Views & Open Drawer
    // =========================================================================
    console.log(
      "\n>>> DIMENSION 5: Axe-Core WCAG 2.2 AA Audit on Journal List, Post Detail & Open Cart"
    );

    const axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
    const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      try {
        // 1. Audit List View (with enableJournal enabled)
        await page.evaluateOnNewDocument(() => {
          let _val = null;
          Object.defineProperty(window, "YL_CONTENT", {
            get: () => _val,
            set: (v) => {
              if (v && v.site) v.site.enableJournal = true;
              _val = v;
            },
            configurable: true
          });
        });
        await page.goto(`http://127.0.0.1:${PORT}/journal.html`, { waitUntil: "networkidle2" });
        await waitForCondition(
          page,
          () => document.querySelectorAll("#journalApp article.card").length > 0,
          { timeout: 5000 }
        );
        await waitForFontsReady(page);

        await page.evaluate(axeSource);
        const listAxeResult = await page.evaluate(async (tags) => {
          // eslint-disable-next-line no-undef
          return await axe.run(document, { runOnly: { type: "tag", values: tags } });
        }, AXE_TAGS);

        assert(
          listAxeResult.violations.length === 0,
          `Axe-core WCAG 2.2 AA on journal.html (List View): 0 violations (found: ${listAxeResult.violations.length})`
        );
        if (listAxeResult.violations.length > 0) {
          listAxeResult.violations.forEach((v) =>
            console.error(`    [Axe Violation] ${v.id}: ${v.help}`)
          );
        }

        // 2. Audit Detail View (the post's static page) with Featured Product Card & Open Cart Drawer
        await page.goto(`http://127.0.0.1:${PORT}/journal/magnesium-salve-benefits.html`, {
          waitUntil: "networkidle2"
        });
        await page.evaluate(() => {
          const btn = document.querySelector(".journal-featured-card .yl-add-item");
          if (btn) btn.click();
        });
        await waitForCondition(
          page,
          () => {
            const drawer = document.getElementById("yl-cart-drawer");
            return Boolean(
              drawer &&
              (drawer.hasAttribute("data-open") ||
                drawer.classList.contains("open") ||
                drawer.matches(":popover-open"))
            );
          },
          { timeout: 5000 }
        );
        await waitForFontsReady(page);

        await page.evaluate(axeSource);
        const detailAxeResult = await page.evaluate(async (tags) => {
          // eslint-disable-next-line no-undef
          return await axe.run(document, { runOnly: { type: "tag", values: tags } });
        }, AXE_TAGS);

        assert(
          detailAxeResult.violations.length === 0,
          `Axe-core WCAG 2.2 AA on journal/magnesium-salve-benefits.html (Detail View + Open Drawer): 0 violations (found: ${detailAxeResult.violations.length})`
        );
        if (detailAxeResult.violations.length > 0) {
          detailAxeResult.violations.forEach((v) =>
            console.error(`    [Axe Violation] ${v.id}: ${v.help}`)
          );
        }
      } finally {
        await page.close();
      }
    }

    // =========================================================================
    // DIMENSION 6: Playwright Multi-Engine Cross-Browser Compatibility
    // =========================================================================
    console.log("\n>>> DIMENSION 6: Playwright Cross-Browser Testing (Chromium, Firefox, WebKit)");

    {
      const engines = [
        { name: "Chromium", type: playwright.chromium },
        { name: "Firefox", type: playwright.firefox },
        { name: "WebKit", type: playwright.webkit }
      ];

      for (const engine of engines) {
        let pwBrowser;
        try {
          pwBrowser = wrapBrowserWithErrorCollector(await engine.type.launch({ headless: true }));
          const context = await pwBrowser.newContext(
            playwrightLocalOnlyContextOptions({ viewport: { width: 1280, height: 800 } })
          );
          const page = await context.newPage();
          await enableLocalOnlyRequestInterception(page);

          await page.goto(`http://127.0.0.1:${PORT}/journal.html#post-magnesium-salve-benefits`, {
            waitUntil: "domcontentloaded"
          });
          /* main.js redirects this legacy address to the static post page.
             A fixed sleep raced that navigation on CI WebKit ("Execution
             context was destroyed"), so wait for the redirect to land and
             the card to exist before evaluating anything. Both waits throw
             on timeout, which the catch below reports as a failure. */
          await page.waitForURL("**/journal/magnesium-salve-benefits.html", { timeout: 10000 });
          await page.waitForLoadState("load");
          await page.waitForSelector(".journal-featured-card .yl-add-item", {
            state: "attached",
            timeout: 10000
          });

          const cardRendered = await page.evaluate(() => {
            const card = document.querySelector(".journal-featured-card");
            const btn = document.querySelector(".journal-featured-card .yl-add-item");
            return !!card && !!btn;
          });

          assert(
            cardRendered,
            `${engine.name}: journal post and featured mini-card render cleanly`
          );

          // Click Add to Cart in Playwright
          await page.evaluate(() => {
            const btn = document.querySelector(".journal-featured-card .yl-add-item");
            if (btn) btn.click();
          });
          await waitForCondition(page, () => Boolean(window.YLCart && window.YLCart.count() >= 1), {
            timeout: 5000
          });

          const pwCartCount = await page.evaluate(() => window.YLCart.count());
          assert(
            pwCartCount >= 1,
            `${engine.name}: 1-click Add to Cart triggers YLCart state mutation`
          );

          await pwBrowser.close();
        } catch (err) {
          assert(false, `${engine.name}: cross-browser execution`, err.message);
          if (pwBrowser) await pwBrowser.close();
        }
      }
    }
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================================");
  console.log(`MILESTONE 4 ADVERSARIAL STRESS RESULTS: ${passed} passed, ${failed} failed.`);
  console.log("================================================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runAdversarialStressSuite().catch((err) => {
    console.error("Adversarial Stress Suite crashed:", err);
    process.exit(1);
  });
}

module.exports = { runAdversarialStressSuite };

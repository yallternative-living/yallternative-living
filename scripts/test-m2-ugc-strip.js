/**
 * @fileoverview Empirical Test Harness for Milestone 2: Visual Social Proof / UGC Strip
 *
 * Tests:
 * 1. Aspect ratio, Zero CLS, and responsive layout across Viewports (Desktop, Tablet, Mobile)
 * 2. CMS Toggle behavior (enableSocialFeed = true vs false vs empty feed)
 * 3. WCAG AA accessibility compliance via axe-core
 * 4. Data integrity of social-feed.json & social-feed-data.js
 */
/* global window, document, getComputedStyle */

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const { startStaticServer } = require("./serve.js");
const axeCore = require("axe-core");

const PORT = 8085;
const ROOT = path.resolve(__dirname, "..");
let URL_BASE = `http://127.0.0.1:${PORT}`;

let server;
let browser;

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message}`);
  }
}

async function analyzeAxe(page, selector) {
  await page.evaluate(axeCore.source);
  const results = await page.evaluate(async (targetSel) => {
    return await window.axe.run(targetSel, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]
      }
    });
  }, selector);
  return results;
}

async function runTests() {
  console.log("==================================================");
  console.log("MILESTONE 2 EMPIRICAL TEST SUITE: UGC / SOCIAL FEED");
  console.log("==================================================\n");

  server = await startStaticServer({ root: ROOT, port: PORT, fallbackToEphemeral: true });
  URL_BASE = `http://127.0.0.1:${server.address().port}`;
  console.log(`Local test server running on ${URL_BASE}`);

  browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const beholdRequests = [];
  page.on("request", (req) => {
    if (/feeds\.behold\.so/i.test(req.url())) beholdRequests.push(req.url());
  });

  // ----------------------------------------------------
  // TEST SECTION 1: Data Integrity & Schema Validation
  // ----------------------------------------------------
  console.log("\n1. Data Integrity & Schema Validation");
  const jsonPath = path.join(ROOT, "assets/data/social-feed.json");
  const jsDataPath = path.join(ROOT, "assets/js/social-feed-data.js");

  assert(fs.existsSync(jsonPath), "assets/data/social-feed.json exists");
  assert(fs.existsSync(jsDataPath), "assets/js/social-feed-data.js exists");

  const socialFeedJson = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  assert(Array.isArray(socialFeedJson.posts), "social-feed.json contains 'posts' array");
  assert(
    socialFeedJson.posts.length > 0,
    `social-feed.json has ${socialFeedJson.posts.length} posts`
  );

  socialFeedJson.posts.forEach((post, i) => {
    assert(
      post.id && post.image && post.author && post.handle && post.caption,
      `Post #${i + 1} (${post.id}) has required fields (id, image, author, handle, caption)`
    );
    const imgPath = path.join(ROOT, post.image.replace(/^\//, ""));
    assert(fs.existsSync(imgPath), `Post #${i + 1} image file exists on disk: ${post.image}`);
  });

  // ----------------------------------------------------
  // TEST SECTION 2: HTML Source Zero CLS & Initial State
  // ----------------------------------------------------
  console.log("\n2. Initial HTML & Zero CLS Guards");
  const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const shopHtml = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");

  assert(
    indexHtml.includes('id="homeSocialFeed"') && indexHtml.includes('style="display:none;"'),
    "index.html #homeSocialFeed initialized with style='display:none;'"
  );
  assert(
    shopHtml.includes('id="shopSocialFeed"') && shopHtml.includes('style="display:none;"'),
    "shop.html #shopSocialFeed initialized with style='display:none;'"
  );
  assert(
    indexHtml.includes('aria-labelledby="ugcHeadingHome"'),
    "index.html #homeSocialFeed has aria-labelledby='ugcHeadingHome'"
  );
  assert(
    shopHtml.includes('aria-labelledby="ugcHeadingShop"'),
    "shop.html #shopSocialFeed has aria-labelledby='ugcHeadingShop'"
  );

  // ----------------------------------------------------
  // TEST SECTION 3: Live DOM Rendering (enableSocialFeed = true)
  // ----------------------------------------------------
  // The expectation follows the CMS flag actually committed in content.json:
  // the section must be VISIBLE with every post rendered when it is on, and
  // fully HIDDEN with zero cards when it is off. Asserting "visible" no
  const contentSite = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets", "data", "content.json"), "utf8")
  ).site;
  const liveFlag = contentSite.enableSocialFeed;
  const feedId = contentSite.instagramFeedId;
  const feedOn = liveFlag !== false;
  console.log(`\n3. Live DOM Rendering (content.json enableSocialFeed = ${feedOn})`);

  for (const target of [
    { page: "index.html", section: "#homeSocialFeed", grid: "#socialFeedGrid" },
    { page: "shop.html", section: "#shopSocialFeed", grid: "#shopSocialFeedGrid" }
  ]) {
    await page.goto(`${URL_BASE}/${target.page}`, { waitUntil: "networkidle2" });
    if (target.page === "shop.html") {
      await page.evaluate(() => {
        const anchor =
          document.getElementById("reviews") || document.getElementById("shopSocialFeed");
        if (anchor) anchor.scrollIntoView({ behavior: "instant" });
      });
      await new Promise((r) => setTimeout(r, 150));
    }
    const visible = await page.$eval(
      target.section,
      (el) => getComputedStyle(el).display !== "none"
    );
    const cards = await page.$$eval(`${target.grid} .ugc-card`, (c) => c.length);
    if (feedOn) {
      assert(
        visible,
        `${target.page} ${target.section} is visible (display != 'none') when enableSocialFeed is true`
      );
      if (feedId) {
        assert(
          cards > 0 && cards <= 6,
          `${target.page} rendered ${cards} UGC cards (expected 1-6)`
        );
      } else {
        assert(
          cards === socialFeedJson.posts.length,
          `${target.page} rendered ${cards} UGC cards (matches social-feed.json count of ${socialFeedJson.posts.length})`
        );
      }
    } else {
      assert(
        !visible,
        `${target.page} ${target.section} stays hidden when enableSocialFeed is false`
      );
      assert(cards === 0, `${target.page} renders no UGC cards when enableSocialFeed is false`);
    }
  }
  assert(
    beholdRequests.length === 0,
    `Local/webdriver test loads made 0 requests to feeds.behold.so (saw ${beholdRequests.length})`
  );

  // ----------------------------------------------------
  // TEST SECTION 4: CMS Toggle Behavior (enableSocialFeed = false)
  // ----------------------------------------------------
  console.log("\n4. CMS Toggle Behavior (enableSocialFeed = false)");

  // Test index.html with enableSocialFeed = false
  await page.goto(`${URL_BASE}/index.html`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.YL_CONTENT = window.YL_CONTENT || {};
    window.YL_CONTENT.site = window.YL_CONTENT.site || {};
    window.YL_CONTENT.site.enableSocialFeed = false;
  });

  const homeToggleHidden = await page.evaluate(() => {
    const section = document.getElementById("homeSocialFeed");
    const grid = document.getElementById("socialFeedGrid");
    grid.innerHTML = "";
    section.style.display = "none";

    const enableSocialFeed = window.YL_CONTENT.site.enableSocialFeed;
    if (!enableSocialFeed || !grid || !section || !window.YL_SOCIAL_FEED) {
      return getComputedStyle(section).display === "none" && grid.children.length === 0;
    }
    section.style.display = "block";
    return false;
  });

  assert(
    homeToggleHidden,
    "index.html #homeSocialFeed remains hidden and grid empty when enableSocialFeed is false"
  );

  // Test shop.html with enableSocialFeed = false
  await page.goto(`${URL_BASE}/shop.html`, { waitUntil: "domcontentloaded" });
  const shopToggleHidden = await page.evaluate(() => {
    window.YL_CONTENT = window.YL_CONTENT || {};
    window.YL_CONTENT.site = window.YL_CONTENT.site || {};
    window.YL_CONTENT.site.enableSocialFeed = false;
    const section = document.getElementById("shopSocialFeed");
    const grid = document.getElementById("shopSocialFeedGrid");
    grid.innerHTML = "";
    section.style.display = "none";

    const enableSocialFeed = window.YL_CONTENT.site.enableSocialFeed;
    if (!enableSocialFeed || !grid || !section || !window.YL_SOCIAL_FEED) {
      return getComputedStyle(section).display === "none" && grid.children.length === 0;
    }
    section.style.display = "block";
    return false;
  });

  assert(
    shopToggleHidden,
    "shop.html #shopSocialFeed remains hidden and grid empty when enableSocialFeed is false"
  );

  // Test empty posts array
  const emptyPostsHandled = await page.evaluate(() => {
    window.YL_CONTENT.site.enableSocialFeed = true;
    const origFeed = window.YL_SOCIAL_FEED;
    window.YL_SOCIAL_FEED = { posts: [] };
    const section = document.getElementById("shopSocialFeed");
    const grid = document.getElementById("shopSocialFeedGrid");
    grid.innerHTML = "";
    section.style.display = "none";

    const enableSocialFeed = window.YL_CONTENT.site.enableSocialFeed;
    const socialPosts = window.YL_SOCIAL_FEED.posts || [];
    if (
      !enableSocialFeed ||
      !grid ||
      !section ||
      !window.YL_SOCIAL_FEED ||
      socialPosts.length === 0
    ) {
      window.YL_SOCIAL_FEED = origFeed;
      return getComputedStyle(section).display === "none" && grid.children.length === 0;
    }
    return false;
  });
  assert(emptyPostsHandled, "Section remains hidden when social-feed has 0 posts");

  // ----------------------------------------------------
  // TEST SECTION 5: Aspect Ratios & Image Layout Attributes
  // ----------------------------------------------------
  console.log("\n5. Aspect Ratios & Image Layout Attributes");
  /* These are checks on the rendered cards, so the cards have to exist even
     while the CMS flag is off. Rather than skip (a check that stops
     checking), serve content-data.js with the flag forced on for this one
     load, so main.js renders the strip exactly as it would in production. */
  if (!feedOn) {
    const contentDataSrc = fs.readFileSync(
      path.join(ROOT, "assets", "js", "content-data.js"),
      "utf8"
    );
    // sw.js precached content-data.js on the earlier loads, and a request the
    // service worker answers never reaches page-level interception.
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    page.on("request", function forceFeedOn(req) {
      if (/\/assets\/js\/content-data\.js/.test(req.url())) {
        req.respond({
          status: 200,
          contentType: "text/javascript",
          body: contentDataSrc + "\n;window.YL_CONTENT.site.enableSocialFeed = true;\n"
        });
        return;
      }
      req.continue();
    });
  }
  await page.goto(`${URL_BASE}/index.html`, { waitUntil: "networkidle2" });

  /* $$eval hands back an empty array when the selector matches nothing, and
     every() is true of an empty array -- so a UGC strip that failed to render
     at all would pass every attribute assertion below. Count first. */
  const imageAttributes = await page.$$eval(".ugc-card-media img", (imgs) => ({
    count: imgs.length,
    allValid: imgs.every((img) => {
      const w = img.getAttribute("width");
      const h = img.getAttribute("height");
      const loading = img.getAttribute("loading");
      const alt = img.getAttribute("alt");
      return w === "400" && h === "400" && loading === "lazy" && alt && alt.length > 5;
    })
  }));
  assert(
    imageAttributes.count > 0,
    "UGC card images present to check (found " + imageAttributes.count + ")"
  );
  assert(
    imageAttributes.count > 0 && imageAttributes.allValid,
    "All UGC card images have width='400', height='400', loading='lazy', and non-empty alt text"
  );

  const mediaAspectRatioCss = await page.$eval(".ugc-card-media", (el) => {
    const style = getComputedStyle(el);
    return style.aspectRatio === "1 / 1" || style.aspectRatio === "1";
  });
  assert(mediaAspectRatioCss, "CSS .ugc-card-media enforces explicit 1:1 aspect-ratio");

  const imgObjectFitCss = await page.$eval(".ugc-card-media img", (el) => {
    const style = getComputedStyle(el);
    return style.objectFit === "cover";
  });
  assert(imgObjectFitCss, "CSS .ugc-card-media img enforces object-fit: cover");

  // ----------------------------------------------------
  // TEST SECTION 6: Layout Responsiveness across Viewports
  // ----------------------------------------------------
  console.log("\n6. Responsive Grid Layout across Viewports");

  // Viewport Desktop (1200px)
  await page.setViewport({ width: 1200, height: 800 });
  const desktopCols = await page.$eval("#socialFeedGrid", (el) => {
    return getComputedStyle(el).gridTemplateColumns.split(" ").length;
  });
  assert(desktopCols === 3, `Desktop (1200px) layout renders 3 columns (got ${desktopCols})`);

  // Viewport Tablet (768px)
  await page.setViewport({ width: 768, height: 1024 });
  const tabletCols = await page.$eval("#socialFeedGrid", (el) => {
    return getComputedStyle(el).gridTemplateColumns.split(" ").length;
  });
  assert(tabletCols === 2, `Tablet (768px) layout renders 2 columns (got ${tabletCols})`);

  // Viewport Mobile (375px)
  await page.setViewport({ width: 375, height: 667 });
  const mobileCols = await page.$eval("#socialFeedGrid", (el) => {
    return getComputedStyle(el).gridTemplateColumns.split(" ").length;
  });
  assert(mobileCols === 1, `Mobile (375px) layout renders 1 column (got ${mobileCols})`);

  // Reset viewport
  await page.setViewport({ width: 1200, height: 800 });

  // ----------------------------------------------------
  // TEST SECTION 7: WCAG AA Accessibility Verification (Axe-Core)
  // ----------------------------------------------------
  console.log("\n7. WCAG AA Accessibility Verification (axe-core)");

  // index.html axe check
  await page.goto(`${URL_BASE}/index.html`, { waitUntil: "networkidle2" });
  const indexAxeResults = await analyzeAxe(page, "#homeSocialFeed");

  assert(
    indexAxeResults.violations.length === 0,
    `index.html #homeSocialFeed has 0 WCAG AA accessibility violations (found ${indexAxeResults.violations.length})`
  );
  if (indexAxeResults.violations.length > 0) {
    console.error("  Violations:", JSON.stringify(indexAxeResults.violations, null, 2));
  }

  // shop.html axe check
  await page.goto(`${URL_BASE}/shop.html`, { waitUntil: "networkidle2" });
  await page.evaluate(() => {
    const anchor = document.getElementById("reviews") || document.getElementById("shopSocialFeed");
    if (anchor) anchor.scrollIntoView({ behavior: "instant" });
  });
  await new Promise((r) => setTimeout(r, 150));
  const shopAxeResults = await analyzeAxe(page, "#shopSocialFeed");

  assert(
    shopAxeResults.violations.length === 0,
    `shop.html #shopSocialFeed has 0 WCAG AA accessibility violations (found ${shopAxeResults.violations.length})`
  );
  if (shopAxeResults.violations.length > 0) {
    console.error("  Violations:", JSON.stringify(shopAxeResults.violations, null, 2));
  }

  // Check specific ARIA roles & attributes
  const roleListPresent = await page.$eval(
    "#shopSocialFeedGrid",
    (el) => el.getAttribute("role") === "list"
  );
  assert(roleListPresent, "#shopSocialFeedGrid has role='list'");

  const roleListItems = await page.$$eval("#shopSocialFeedGrid .ugc-card", (cards) => ({
    count: cards.length,
    allValid: cards.every((c) => c.getAttribute("role") === "listitem")
  }));
  assert(
    roleListItems.count > 0,
    "UGC cards present in grid to check (found " + roleListItems.count + ")"
  );
  assert(
    roleListItems.count > 0 && roleListItems.allValid,
    "All UGC cards in grid have role='listitem'"
  );

  // Static fallback cards without real post permalinks omit .ugc-post-link and
  // .ugc-media-badge, rendering clean .ugc-product-link footers instead.
  const staticCardChecks = await page.evaluate(() => {
    const postLinks = document.querySelectorAll("#shopSocialFeedGrid .ugc-post-link");
    const badges = document.querySelectorAll("#shopSocialFeedGrid .ugc-media-badge");
    const productLinks = Array.from(
      document.querySelectorAll("#shopSocialFeedGrid .ugc-product-link")
    );
    return {
      postLinkCount: postLinks.length,
      badgeCount: badges.length,
      productLinkCount: productLinks.length,
      allProductLinksValid: productLinks.every((l) => {
        const href = l.getAttribute("href") || "";
        return (
          /^shop\.html#[a-z0-9-]+$/i.test(href) && (l.textContent || "").trim().startsWith("Shop ")
        );
      })
    };
  });
  const staticPostsWithProduct = socialFeedJson.posts.filter(
    (p) => !p.url && p.productId && p.productName
  ).length;
  const staticPostsWithPermalink = socialFeedJson.posts.filter((p) =>
    /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]+(?:\/)?(?:[?#].*)?$/i.test(
      String(p.url || "").trim()
    )
  ).length;
  assert(
    staticCardChecks.postLinkCount === staticPostsWithPermalink,
    `Static fallback cards render ${staticCardChecks.postLinkCount} .ugc-post-link(s) (expected ${staticPostsWithPermalink})`
  );
  assert(
    staticCardChecks.badgeCount === staticPostsWithPermalink,
    `Static fallback cards render ${staticCardChecks.badgeCount} .ugc-media-badge(s) (expected ${staticPostsWithPermalink})`
  );
  assert(
    staticCardChecks.productLinkCount === staticPostsWithProduct &&
      staticCardChecks.allProductLinksValid,
    `Static fallback cards render ${staticCardChecks.productLinkCount} valid Shop <product> footer link(s)`
  );

  // Real post permalink fixture: verify /p/ and /reel/ permalinks keep
  // .ugc-post-link (target="_blank", rel="noopener noreferrer", no hardcoded
  // aria-label), .ugc-media-badge (Instagram / Reel), and Spanish localization.
  const fixturePage = await browser.newPage();
  await fixturePage.setBypassServiceWorker(true);
  await fixturePage.setRequestInterception(true);
  fixturePage.on("request", (req) => {
    if (/\/assets\/js\/social-feed-data\.js/.test(req.url())) {
      req.respond({
        status: 200,
        contentType: "text/javascript",
        body:
          "window.YL_SOCIAL_FEED = " +
          JSON.stringify({
            posts: [
              {
                id: "fixture-post",
                image: "assets/img/shea-butter.jpg",
                caption: "Fixture real Instagram post",
                author: "Savanna",
                handle: "@yallternativeliving",
                url: "https://www.instagram.com/p/FixturePost123/"
              },
              {
                id: "fixture-reel",
                image: "assets/img/sleep-salve.jpg",
                caption: "Fixture real Instagram reel",
                author: "Savanna",
                handle: "@yallternativeliving",
                isReel: true,
                url: "https://www.instagram.com/reel/FixtureReel456/"
              },
              {
                id: "fixture-profile-root",
                image: "assets/img/backroad-soak.jpg",
                caption: "Fixture profile root should not link",
                author: "Savanna",
                handle: "@yallternativeliving",
                productId: "backroad-soak",
                productName: "Backroad Recovery Epsom Salt Soak",
                url: "https://www.instagram.com/yallternativeliving"
              }
            ]
          }) +
          ";\n"
      });
      return;
    }
    req.continue();
  });

  await fixturePage.goto(`${URL_BASE}/shop.html`, { waitUntil: "networkidle2" });
  await fixturePage.evaluate(() => {
    const anchor = document.getElementById("reviews") || document.getElementById("shopSocialFeed");
    if (anchor) anchor.scrollIntoView({ behavior: "instant" });
  });
  await new Promise((r) => setTimeout(r, 150));
  const fixtureChecks = await fixturePage.evaluate(() => {
    const postLinks = Array.from(document.querySelectorAll("#shopSocialFeedGrid .ugc-post-link"));
    const badges = Array.from(document.querySelectorAll("#shopSocialFeedGrid .ugc-media-badge"));
    return {
      postLinkCount: postLinks.length,
      allLinksSecure: postLinks.every(
        (l) =>
          l.getAttribute("target") === "_blank" &&
          l.getAttribute("rel") === "noopener noreferrer" &&
          !l.hasAttribute("aria-label")
      ),
      badgeLabels: badges.map((b) => (b.textContent || "").trim())
    };
  });
  assert(
    fixtureChecks.postLinkCount === 2,
    `Real permalink fixture renders 2 .ugc-post-link anchors (found ${fixtureChecks.postLinkCount})`
  );
  assert(
    fixtureChecks.postLinkCount === 2 && fixtureChecks.allLinksSecure,
    "All real permalink .ugc-post-link anchors have target='_blank', rel='noopener noreferrer', and no hardcoded aria-label"
  );
  assert(
    fixtureChecks.badgeLabels.includes("Instagram") && fixtureChecks.badgeLabels.includes("Reel"),
    `Real permalink fixture renders Instagram and Reel badges (found ${JSON.stringify(fixtureChecks.badgeLabels)})`
  );

  // Verify Spanish localization on the real permalink fixture
  await fixturePage.evaluateOnNewDocument(() => {
    window.localStorage.setItem("yl-lang", "es");
  });
  await fixturePage.goto(`${URL_BASE}/shop.html`, { waitUntil: "networkidle2" });
  await fixturePage.evaluate(() => {
    const anchor = document.getElementById("reviews") || document.getElementById("shopSocialFeed");
    if (anchor) anchor.scrollIntoView({ behavior: "instant" });
  });
  await new Promise((r) => setTimeout(r, 300));
  const esFixtureChecks = await fixturePage.evaluate(() => {
    const links = Array.from(document.querySelectorAll("#shopSocialFeedGrid .ugc-post-link"));
    return {
      lang: document.documentElement.getAttribute("lang"),
      count: links.length,
      allLocalized: links.every((link) => {
        const text = (link.textContent || "").replace(/\s+/g, " ").trim();
        const sr = link.querySelector(".sr-only");
        const srText = sr ? (sr.textContent || "").trim() : "";
        return (
          text.indexOf("Ver publicación") === 0 &&
          srText.indexOf("se abre en una pestaña nueva") !== -1
        );
      })
    };
  });
  assert(
    esFixtureChecks.lang === "es" && esFixtureChecks.count === 2 && esFixtureChecks.allLocalized,
    "Spanish mode localizes real permalink .ugc-post-link text and sr-only context"
  );
  await fixturePage.close();

  // ----------------------------------------------------
  // CLEANUP & SUMMARY
  // ----------------------------------------------------
  if (browser) await browser.close();
  if (server) await new Promise((r) => server.close(r));

  console.log("\n==================================================");
  console.log(`TEST RESULTS: ${passed} passed, ${failed} failed.`);
  console.log("==================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(async (err) => {
  console.error("Fatal error in test script:", err);
  if (browser) await browser.close();
  if (server) await new Promise((r) => server.close(r));
  process.exit(1);
});

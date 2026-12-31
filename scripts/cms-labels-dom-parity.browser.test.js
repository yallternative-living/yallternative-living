/**
 * @fileoverview Live browser DOM parity test for admin/cms-labels.js against
 * the pinned @sveltia/cms bundle.
 *
 * Verifies against real rendered Sveltia DOM on desktop (1440x900) and mobile
 * (375x812) that:
 *   1. All 6 singleton routes render "Sections › <Section>" (never "Files ›")
 *      inside <bdi>-wrapped h2 span.truncated-text breadcrumbs.
 *   2. Core editor and collection-list controls ("View on Live Site",
 *      "Show Side-by-Side Preview", "Duplicate", and route-aware "New")
 *      receive expected hover tooltips without overwriting custom titles.
 *   3. #/assets, the portaled "+" quick-create menu, and collection media
 *      panel toggles expose zero raw "Assets" strings in visible UI text or
 *      aria-label attributes, while user-authored copy stays untouched.
 *
 * Auto-discovered by scripts/run-integration-tests.js via *.browser.test.js.
 */

const assert = require("assert");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const { readPackageSveltiaVersion } = require("./lib/sveltia-pins.js");
const { buildMockTree, readAdminCsp, installGitHubMock } = require("./lib/cms-github-mock.js");

const ROOT_DIR = path.resolve(__dirname, "..");
const SVELTIA_CMS_VERSION = readPackageSveltiaVersion(ROOT_DIR);
const SAVE_SCREENSHOTS = process.env.SAVE_SCREENSHOTS === "1";

const MOCK_REPO_FILES = [
  {
    repoPath: "assets/data/products/cleansing-spray.json",
    fixturePath: "scripts/fixtures/catalog/products/cleansing-spray.json"
  },
  {
    repoPath: "assets/data/journal/magnesium-salve-benefits.json",
    fixturePath: "scripts/fixtures/catalog/journal/magnesium-salve-benefits.json"
  },
  {
    repoPath: "assets/data/catalog-config.json",
    fixturePath: "scripts/fixtures/catalog/catalog-config.json"
  },
  {
    repoPath: "assets/data/events.json",
    fixturePath: "scripts/fixtures/catalog/events.json"
  },
  {
    repoPath: "assets/data/site-reviews.json",
    fixturePath: "scripts/fixtures/catalog/site-reviews.json"
  },
  {
    repoPath: "assets/data/content.json",
    fixturePath: "scripts/fixtures/catalog/content.json"
  },
  {
    repoPath: "assets/data/quiz.json",
    fixturePath: "scripts/fixtures/catalog/quiz.json"
  },
  {
    repoPath: "assets/data/social-feed.json",
    fixturePath: "scripts/fixtures/catalog/social-feed.json"
  },
  {
    repoPath: "assets/img/logo.png",
    fixturePath: "assets/img/logo.png"
  }
];

const SINGLETON_NAMES = ["storeConfig", "events", "reviews", "content", "quiz", "socialFeed"];

const EXPECTED_TOOLTIPS = Object.freeze({
  viewOnLiveSite: "Open this page on yallternativeliving.com in a new tab.",
  sideBySidePreview: "Preview how this entry looks on the shop.",
  duplicate: "Make a copy of this entry — great for launching a new scent or similar product.",
  newProduct: "Create a new product page.",
  newPost: "Write a new Journal post."
});

async function waitForCmsShell(page, timeout = 25000) {
  await page.waitForFunction(() => document.querySelectorAll(".app-shell button").length > 4, {
    timeout
  });
  await new Promise((r) => setTimeout(r, 400));
}

async function navigateHash(page, targetHash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, targetHash);
  await new Promise((r) => setTimeout(r, 500));
}

async function waitForSingletonBreadcrumb(page, timeout = 15000) {
  await page.waitForFunction(
    () => {
      const spans = Array.from(document.querySelectorAll("h2 span.truncated-text"));
      return spans.some((s) => /›/.test((s.textContent || "").trim()));
    },
    { timeout }
  );
  await new Promise((r) => setTimeout(r, 350));
}

async function createCmsPage(browser, baseUrl, tree, viewport) {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.setRequestInterception(true);
  installGitHubMock(page, tree, { rootDir: ROOT_DIR, sveltiaVersion: SVELTIA_CMS_VERSION });
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem(
      "sveltia-cms.user",
      JSON.stringify({
        backendName: "github",
        login: "savanna",
        token: "gho_test_token"
      })
    );
  });
  return { page, pageErrors };
}

async function collectRawAssetsLeaks(page) {
  return page.evaluate(() => {
    const leaks = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) continue;
      if (el.getAttribute("role") === "status") continue;
      const rect = el.getBoundingClientRect();
      const isVisible = rect.width > 0 && rect.height > 0;
      if (!isVisible) continue;
      const aria = el.getAttribute("aria-label") || "";
      if (/\bAssets\b/.test(aria)) {
        leaks.push({
          kind: "aria-label",
          tag: el.tagName,
          role: el.getAttribute("role"),
          value: aria
        });
      }
      for (const n of el.childNodes) {
        if (n.nodeType === 3 && /\bAssets\b/.test(n.textContent || "")) {
          leaks.push({
            kind: "text",
            tag: el.tagName,
            role: el.getAttribute("role"),
            value: n.textContent.trim()
          });
        }
      }
    }
    return leaks;
  });
}

async function verifyDesktopParity(browser, baseUrl, tree) {
  const { page, pageErrors } = await createCmsPage(browser, baseUrl, tree, {
    width: 1440,
    height: 900
  });

  try {
    // 1. Products collection list: New tooltip, Show Photos & Media toggle, and + quick-create menu
    await page.goto(`${baseUrl}/admin/index.html#/collections/products`, {
      waitUntil: "networkidle2",
      timeout: 30000
    });
    await waitForCmsShell(page);
    await page.waitForFunction(
      () => Boolean(document.querySelector('button[aria-label="Create New Entry"]')),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 350));

    const productsState = await page.evaluate(() => {
      const newBtn = document.querySelector('button[aria-label="Create New Entry"]');
      const mediaToggle = document.querySelector('button[aria-label="Show Photos & Media"]');
      const rawShowAssets = document.querySelector('button[aria-label="Show Assets"]');
      const plusBtn = document.querySelector('button[aria-label="Create Entry or Photos & Media"]');
      return {
        newTitle: newBtn ? newBtn.getAttribute("title") : null,
        hasMediaToggle: Boolean(mediaToggle),
        hasRawShowAssets: Boolean(rawShowAssets),
        hasPlusBtn: Boolean(plusBtn)
      };
    });
    assert.strictEqual(
      productsState.newTitle,
      EXPECTED_TOOLTIPS.newProduct,
      `Desktop products list New button tooltip mismatch: ${JSON.stringify(productsState)}`
    );
    assert.strictEqual(
      productsState.hasMediaToggle,
      true,
      "Desktop products list must rewrite media toggle aria-label to 'Show Photos & Media'"
    );
    assert.strictEqual(
      productsState.hasRawShowAssets,
      false,
      "Desktop products list must not expose raw 'Show Assets' aria-label"
    );
    assert.strictEqual(
      productsState.hasPlusBtn,
      true,
      "Desktop + quick-create button must rewrite aria-label to 'Create Entry or Photos & Media'"
    );

    // Open + quick-create menu and verify portaled menu + menuitem labels
    await page.click('button[aria-label="Create Entry or Photos & Media"]');
    await page.waitForFunction(
      () => document.querySelectorAll('[role="menu"] [role="menuitem"]').length > 0,
      { timeout: 10000 }
    );
    await new Promise((r) => setTimeout(r, 350));

    const plusMenuState = await page.evaluate(() => {
      const menus = Array.from(document.querySelectorAll('[role="menu"]'));
      const openMenu = menus.find((m) => {
        const r = m.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const items = openMenu
        ? Array.from(openMenu.querySelectorAll('[role="menuitem"]')).map((el) =>
            (el.textContent || "").replace(/\s+/g, " ").trim()
          )
        : [];
      return {
        menuAria: openMenu ? openMenu.getAttribute("aria-label") : null,
        items
      };
    });
    assert.strictEqual(
      plusMenuState.menuAria,
      "Create Entry or Photos & Media",
      `Portaled + menu aria-label mismatch: ${JSON.stringify(plusMenuState)}`
    );
    assert(
      plusMenuState.items.includes("Photos & Media") &&
        !plusMenuState.items.some((txt) => /\bAssets\b/.test(txt)),
      `Portaled + menu items must use Photos & Media instead of Assets: ${JSON.stringify(plusMenuState)}`
    );
    if (SAVE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/cms-dom-parity-plus-menu.png" });
    }
    await page.keyboard.press("Escape");
    await new Promise((r) => setTimeout(r, 200));

    // 2. Journal collection list: New tooltip switches to New Post
    await navigateHash(page, "#/collections/journal");
    await page.waitForFunction(
      () => {
        const b = document.querySelector('button[aria-label="Create New Entry"]');
        return Boolean(b && b.getAttribute("title") === "Write a new Journal post.");
      },
      { timeout: 10000 }
    );
    const journalNewTitle = await page.evaluate(() => {
      const b = document.querySelector('button[aria-label="Create New Entry"]');
      return b ? b.getAttribute("title") : null;
    });
    assert.strictEqual(
      journalNewTitle,
      EXPECTED_TOOLTIPS.newPost,
      "Journal collection list New button must show New Post tooltip"
    );

    // 3. Product entry editor: View on Live Site, Show Side-by-Side Preview, Duplicate tooltips & user copy guard
    await navigateHash(page, "#/collections/products/entries/cleansing-spray");
    await page.waitForFunction(
      () => Boolean(document.querySelector('button[aria-label="Show Editor Options"]')),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 400));

    const viewLiveTitle = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll("button"));
      const match = btns.find((b) =>
        (b.textContent || "").replace(/\s+/g, " ").includes("View on Live Site")
      );
      return match ? match.getAttribute("title") : null;
    });
    assert.strictEqual(
      viewLiveTitle,
      EXPECTED_TOOLTIPS.viewOnLiveSite,
      `Product editor View on Live Site button tooltip mismatch: ${JSON.stringify(viewLiveTitle)}`
    );

    // Verify user-authored textbox copy containing "Assets" or "Contents" stays untouched
    const userCopyPreserved = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('.app-shell input[role="textbox"]'));
      const target = inputs.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !el.disabled && !el.readOnly;
      });
      if (!target) return { found: false };
      const original = target.value;
      target.value = "Assets and Contents";
      if (window.YL_CMS_LABELS && typeof window.YL_CMS_LABELS.renameJargon === "function") {
        window.YL_CMS_LABELS.renameJargon();
      }
      const after = target.value;
      target.value = original;
      return { found: true, after };
    });
    assert.strictEqual(userCopyPreserved.found, true, "Expected visible textbox in product editor");
    assert.strictEqual(
      userCopyPreserved.after,
      "Assets and Contents",
      "renameJargon() must not mutate user-authored input values containing Assets or Contents"
    );

    await page.click('button[aria-label="Show Editor Options"]');
    await page.waitForFunction(() => Boolean(document.querySelector('[role="menuitemcheckbox"]')), {
      timeout: 10000
    });
    await new Promise((r) => setTimeout(r, 350));

    const editorMenuState = await page.evaluate(() => {
      const items = Array.from(
        document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')
      );
      const findByLabel = (needle) =>
        items.find((el) => (el.textContent || "").replace(/\s+/g, " ").includes(needle));
      const sideBySide = findByLabel("Show Side-by-Side Preview");
      const duplicate = findByLabel("Duplicate");
      return {
        sideBySideRole: sideBySide ? sideBySide.getAttribute("role") : null,
        sideBySideTitle: sideBySide ? sideBySide.getAttribute("title") : null,
        duplicateAria: duplicate ? duplicate.getAttribute("aria-label") : null,
        duplicateTitle: duplicate ? duplicate.getAttribute("title") : null
      };
    });
    assert.strictEqual(
      editorMenuState.sideBySideRole,
      "menuitemcheckbox",
      `Expected Show Side-by-Side Preview to be menuitemcheckbox: ${JSON.stringify(editorMenuState)}`
    );
    assert.strictEqual(
      editorMenuState.sideBySideTitle,
      EXPECTED_TOOLTIPS.sideBySidePreview,
      `Show Side-by-Side Preview tooltip mismatch: ${JSON.stringify(editorMenuState)}`
    );
    assert.strictEqual(
      editorMenuState.duplicateTitle,
      EXPECTED_TOOLTIPS.duplicate,
      `Duplicate menuitem tooltip mismatch: ${JSON.stringify(editorMenuState)}`
    );
    if (SAVE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/cms-dom-parity-editor-menu.png" });
    }
    await page.keyboard.press("Escape");
    await new Promise((r) => setTimeout(r, 200));

    // 4. All 6 singletons: header breadcrumb must read "Sections › <Section>" (zero "Files ›")
    for (const singleton of SINGLETON_NAMES) {
      await navigateHash(page, "#/collections/products");
      await navigateHash(page, `#/collections/_singletons/entries/${singleton}`);
      await waitForSingletonBreadcrumb(page);
      const breadcrumbs = await page.evaluate(() =>
        Array.from(document.querySelectorAll("h2 span.truncated-text")).map((s) =>
          (s.textContent || "").replace(/[⁨⁩]/g, "").replace(/\s+/g, " ").trim()
        )
      );
      assert(
        breadcrumbs.some((t) => /^Sections › .+/.test(t)),
        `Singleton '${singleton}' must render 'Sections › <Section>', got ${JSON.stringify(breadcrumbs)}`
      );
      assert(
        !breadcrumbs.some((t) => /^Files › /.test(t)),
        `Singleton '${singleton}' must not render raw 'Files › ', got ${JSON.stringify(breadcrumbs)}`
      );
      if (SAVE_SCREENSHOTS && singleton === "content") {
        await page.screenshot({ path: "/tmp/cms-dom-parity-singleton-breadcrumb.png" });
      }
    }

    // 5. #/assets route: zero raw "Assets" strings in visible UI text or aria-label attributes
    await navigateHash(page, "#/assets");
    await page.waitForFunction(
      () => Boolean(document.querySelector('button[aria-label="Upload New Photos & Media"]')),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 400));

    const assetsLeaks = await collectRawAssetsLeaks(page);
    assert.deepStrictEqual(
      assetsLeaks,
      [],
      `#/assets exposed raw 'Assets' strings: ${JSON.stringify(assetsLeaks)}`
    );
    const assetsButtons = await page.evaluate(() => ({
      upload: Boolean(document.querySelector('button[aria-label="Upload New Photos & Media"]')),
      del: Boolean(document.querySelector('button[aria-label="Delete Selected Photos & Media"]')),
      heading: Array.from(document.querySelectorAll("h2")).map((h) =>
        (h.textContent || "").replace(/\s+/g, " ").trim()
      )
    }));
    assert.strictEqual(
      assetsButtons.upload,
      true,
      "Expected 'Upload New Photos & Media' aria-label on #/assets"
    );
    assert.strictEqual(
      assetsButtons.del,
      true,
      "Expected 'Delete Selected Photos & Media' aria-label on #/assets"
    );
    assert(
      assetsButtons.heading.some((h) => h.includes("All Photos & Media")),
      `Expected 'All Photos & Media' heading on #/assets, got ${JSON.stringify(assetsButtons.heading)}`
    );
    if (SAVE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/cms-dom-parity-assets.png" });
    }

    assert.deepStrictEqual(
      pageErrors,
      [],
      `Uncaught desktop page errors: ${pageErrors.join("; ")}`
    );
    console.log(
      "  ✓ desktop (1440x900): 6/6 singleton breadcrumbs, 4/4 tooltips, + menu & #/assets parity verified"
    );
  } finally {
    await page.close();
  }
}

async function verifyMobileParity(browser, baseUrl, tree) {
  const { page, pageErrors } = await createCmsPage(browser, baseUrl, tree, {
    width: 375,
    height: 812,
    hasTouch: true,
    isMobile: true
  });

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/_singletons/entries/content`, {
      waitUntil: "networkidle2",
      timeout: 30000
    });
    await waitForCmsShell(page);
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll("h2")).some((h) => {
          const t = (h.textContent || "").replace(/[⁨⁩]/g, "").trim();
          return /Site Settings|Sections/.test(t);
        }),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 350));
    const mobileHeadings = await page.evaluate(() =>
      Array.from(document.querySelectorAll("h2")).map((h) =>
        (h.textContent || "").replace(/[⁨⁩]/g, "").replace(/\s+/g, " ").trim()
      )
    );
    assert(
      !mobileHeadings.some((t) => t === "Files" || /^Files › /.test(t)),
      `Mobile singleton heading must not expose raw 'Files', got ${JSON.stringify(mobileHeadings)}`
    );

    await navigateHash(page, "#/assets/-/all");
    await page.waitForFunction(
      () => Boolean(document.querySelector('button[aria-label="Upload New Photos & Media"]')),
      { timeout: 15000 }
    );
    await new Promise((r) => setTimeout(r, 400));
    const mobileAssetsLeaks = await collectRawAssetsLeaks(page);
    assert.deepStrictEqual(
      mobileAssetsLeaks,
      [],
      `Mobile #/assets exposed raw 'Assets' strings: ${JSON.stringify(mobileAssetsLeaks)}`
    );

    assert.deepStrictEqual(pageErrors, [], `Uncaught mobile page errors: ${pageErrors.join("; ")}`);
    console.log("  ✓ mobile (375x812): singleton heading and #/assets parity verified");
  } finally {
    await page.close();
  }
}

async function run() {
  console.log("Starting Sveltia CMS Labels DOM Parity Browser Test...");
  const tree = buildMockTree(MOCK_REPO_FILES, ROOT_DIR);
  const adminCsp = readAdminCsp(ROOT_DIR);
  const server = createStaticServer(ROOT_DIR, {
    headers: (info) =>
      info.pathname.startsWith("/admin") ? { "Content-Security-Policy": adminCsp } : {}
  });
  let browser;
  try {
    await listenLoopback(server, 0);
    const { port } = server.address();
    const baseUrl = `http://localhost:${port}`;
    browser = await launchBrowser();

    await verifyDesktopParity(browser, baseUrl, tree);
    await verifyMobileParity(browser, baseUrl, tree);

    console.log("All Sveltia CMS Labels DOM parity checks passed.");
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

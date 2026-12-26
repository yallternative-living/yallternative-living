/**
 * @fileoverview Browser regression test for Sveltia CMS 5.1.0 mobile typography
 * (>= 16px inputs to prevent iOS Safari auto-zoom) and 44x44px touch targets
 * across editor controls, collections/assets search views, and live previews.
 *
 * Auto-discovered by scripts/run-integration-tests.js via the *.browser.test.js
 * naming contract.
 */

const puppeteer = require("puppeteer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT_DIR = path.resolve(__dirname, "..");

const MOCK_REPO_FILES = [
  "assets/data/products/cleansing-spray.json",
  "assets/data/catalog-config.json",
  "assets/data/content.json",
  "assets/img/logo.png"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS"
};

function buildMockTree() {
  return MOCK_REPO_FILES.map((relPath) => {
    const absPath = path.join(ROOT_DIR, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Required fixture file missing from repo: ${relPath}`);
    }
    const buf = fs.readFileSync(absPath);
    const sha = crypto.createHash("sha1").update(buf).digest("hex");
    return {
      path: relPath,
      mode: "100644",
      type: "blob",
      sha,
      size: buf.length
    };
  });
}

function readAdminCsp() {
  const headersFile = fs.readFileSync(path.join(ROOT_DIR, "_headers"), "utf8");
  const match = headersFile.match(/\/admin\/\*\s*\n\s*Content-Security-Policy:\s*(.+)/);
  if (!match || !match[1].trim()) {
    throw new Error("_headers has no Content-Security-Policy for /admin/*");
  }
  return match[1].trim();
}

function installGitHubMock(page, tree) {
  page.on("request", (req) => {
    const url = req.url();
    if (!url.includes("api.github.com")) {
      return req.continue();
    }
    if (req.method() === "OPTIONS") {
      return req.respond({ status: 204, headers: CORS_HEADERS });
    }
    if (url.endsWith("/user")) {
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({
          login: "savanna",
          name: "Savanna",
          email: "savanna@example.com"
        })
      });
    }
    if (url.includes("/git/trees/")) {
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ sha: "tree123", tree, truncated: false })
      });
    }
    if (
      url.includes("/repos/yallternative-living/yallternative-living") &&
      !url.includes("/graphql")
    ) {
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ permissions: { push: true }, default_branch: "main" })
      });
    }
    if (url.includes("/graphql")) {
      let body;
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {
        body = {};
      }
      const query = body.query || "";
      if (query.includes("pullRequests")) {
        return req.respond({
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({ data: { repository: { pullRequests: { nodes: [] } } } })
        });
      }
      if (query.includes("history(first: 1)")) {
        return req.respond({
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({
            data: {
              repository: {
                ref: {
                  target: {
                    history: {
                      nodes: [{ oid: "deadbeef1234", message: "init" }]
                    }
                  }
                }
              }
            }
          })
        });
      }
      if (
        query.includes("blob_") ||
        query.includes("object(oid:") ||
        query.includes("object(expression:")
      ) {
        const repoObj = {};
        const re = /(\w+):\s*object\((?:oid:\s*"([^"]+)"|expression:\s*"([^"]+)")\)/g;
        let m;
        while ((m = re.exec(query)) !== null) {
          const alias = m[1];
          const oid = m[2];
          const expr = m[3];
          const entry = oid
            ? tree.find((t) => t.sha === oid)
            : tree.find((t) => expr && expr.endsWith(":" + t.path));
          if (entry) {
            repoObj[alias] = {
              text: fs.readFileSync(path.join(ROOT_DIR, entry.path), "utf8")
            };
          }
        }
        return req.respond({
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({ data: { repository: repoObj } })
        });
      }
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ data: {} })
      });
    }
    return req.respond({
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({})
    });
  });
}

async function navigateHash(page, hash) {
  await page.evaluate((targetHash) => {
    window.location.hash = targetHash;
  }, hash);
  await new Promise((r) => setTimeout(r, 400));
}

async function waitForVisibleInput(page, selector, timeout = 12000) {
  await page.waitForFunction(
    (sel) => {
      const els = Array.from(document.querySelectorAll(sel));
      return els.some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    },
    { timeout },
    selector
  );
}

async function verifyMobileViewport(browser, baseUrl, tree, viewport) {
  const label = `${viewport.width}x${viewport.height}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.setRequestInterception(true);
  installGitHubMock(page, tree);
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

  try {
    // 1. Product editor: #/collections/products/entries/cleansing-spray
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await new Promise((r) => setTimeout(r, 400));

    const editorAudit = await page.evaluate(() => {
      const shell = document.querySelector(".app-shell");
      if (!shell) return { hasShell: false };

      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const inputs = Array.from(shell.querySelectorAll("input, textarea"))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute("role"),
            fontSize: parseFloat(cs.fontSize),
            width: r.width,
            height: r.height
          };
        });

      const comboboxes = Array.from(shell.querySelectorAll('[role="combobox"]'))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return {
            fontSize: parseFloat(cs.fontSize),
            width: r.width,
            height: r.height
          };
        });

      const toolbarLabels = [
        "Cancel Editing",
        "Show Editor Options",
        "Preview",
        "Show Content Options"
      ];
      const toolbarButtons = toolbarLabels.map((lbl) => {
        const btn = shell.querySelector(`[role="toolbar"] button[aria-label="${lbl}"]`);
        if (!btn) return { label: lbl, found: false };
        const r = btn.getBoundingClientRect();
        return { label: lbl, found: true, width: r.width, height: r.height };
      });
      const saveBtn = Array.from(shell.querySelectorAll('[role="toolbar"] button')).find(
        (b) => b.textContent.trim() === "Save" && visible(b)
      );
      if (saveBtn) {
        const r = saveBtn.getBoundingClientRect();
        toolbarButtons.push({ label: "Save", found: true, width: r.width, height: r.height });
      } else {
        toolbarButtons.push({ label: "Save", found: false });
      }

      const expandToggles = Array.from(
        shell.querySelectorAll(
          'button[aria-controls][aria-label="Expand"], button[aria-controls][aria-label="Collapse"]'
        )
      )
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });

      const switches = Array.from(shell.querySelectorAll('button[role="switch"]'))
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height };
        });

      const steppers = Array.from(
        shell.querySelectorAll('button[aria-label="Increase"], button[aria-label="Decrease"]')
      )
        .filter(visible)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });

      return {
        hasShell: true,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        inputs,
        comboboxes,
        toolbarButtons,
        expandToggles,
        switches,
        steppers
      };
    });

    if (!editorAudit.hasShell) {
      throw new Error(`[${label}] Sveltia .app-shell did not render on cleansing-spray`);
    }
    if (editorAudit.scrollWidth > editorAudit.innerWidth + 1) {
      throw new Error(
        `[${label}] Horizontal overflow on product editor: scrollWidth=${editorAudit.scrollWidth} > innerWidth=${editorAudit.innerWidth}`
      );
    }
    if (editorAudit.inputs.length < 4) {
      throw new Error(
        `[${label}] Expected >= 4 visible inputs/textareas on cleansing-spray, found ${editorAudit.inputs.length}`
      );
    }
    const badInputs = editorAudit.inputs.filter(
      (i) => i.fontSize < 16 || (i.tag === "input" && i.height < 43.5)
    );
    if (badInputs.length > 0) {
      throw new Error(
        `[${label}] Product editor inputs failed >=16px font / >=44px height: ${JSON.stringify(badInputs)}`
      );
    }
    if (editorAudit.comboboxes.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible combobox on cleansing-spray`);
    }
    const badCombos = editorAudit.comboboxes.filter(
      (c) => c.fontSize < 16 || c.width < 43.5 || c.height < 43.5
    );
    if (badCombos.length > 0) {
      throw new Error(`[${label}] Comboboxes below 16px / 44x44px: ${JSON.stringify(badCombos)}`);
    }
    const badToolbar = editorAudit.toolbarButtons.filter(
      (b) => !b.found || b.width < 43.5 || b.height < 43.5
    );
    if (badToolbar.length > 0) {
      throw new Error(
        `[${label}] Editor toolbar buttons missing or below 44x44px: ${JSON.stringify(badToolbar)}`
      );
    }
    if (editorAudit.expandToggles.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible Expand/Collapse toggle on cleansing-spray`);
    }
    const badExpand = editorAudit.expandToggles.filter((b) => b.width < 43.5 || b.height < 43.5);
    if (badExpand.length > 0) {
      throw new Error(
        `[${label}] Expand/Collapse toggles below 44x44px: ${JSON.stringify(badExpand)}`
      );
    }
    if (editorAudit.switches.length < 1) {
      throw new Error(`[${label}] Expected >= 1 visible switch on cleansing-spray`);
    }
    const badSwitches = editorAudit.switches.filter((s) => s.width < 43.5 || s.height < 43.5);
    if (badSwitches.length > 0) {
      throw new Error(`[${label}] Switches below 44x44px: ${JSON.stringify(badSwitches)}`);
    }
    if (editorAudit.steppers.length < 2) {
      throw new Error(`[${label}] Expected >= 2 visible number stepper buttons on cleansing-spray`);
    }
    const badSteppers = editorAudit.steppers.filter((s) => s.width < 43.5 || s.height < 43.5);
    if (badSteppers.length > 0) {
      throw new Error(`[${label}] Number steppers below 44x44px: ${JSON.stringify(badSteppers)}`);
    }

    // 2. Open ProductPreview pane on mobile and verify theme toggles & card layout
    await page.click('.app-shell [role="toolbar"] button[aria-label="Preview"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-preview-theme-btn").length === 2
        );
      },
      { timeout: 10000 }
    );
    await new Promise((r) => setTimeout(r, 300));

    const productPreviewCheck = await page.evaluate(() => {
      const iframe = document.querySelector("iframe");
      const doc = iframe.contentDocument;
      const btns = Array.from(doc.querySelectorAll(".cms-preview-theme-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return {
          text: b.textContent.trim(),
          active: b.classList.contains("is-active"),
          width: r.width,
          height: r.height,
          bottom: r.bottom
        };
      });
      const card = doc.querySelector(".cms-preview-card-wrap");
      const cardRect = card ? card.getBoundingClientRect() : null;
      const overflow = doc.documentElement.scrollWidth > iframe.contentWindow.innerWidth + 1;
      return {
        btns,
        cardTop: cardRect ? cardRect.top : null,
        overflow
      };
    });
    if (productPreviewCheck.btns.length !== 2) {
      throw new Error(
        `[${label}] Expected 2 .cms-preview-theme-btn buttons in ProductPreview, got ${productPreviewCheck.btns.length}`
      );
    }
    const badThemeBtns = productPreviewCheck.btns.filter((b) => b.width < 43.5 || b.height < 43.5);
    if (badThemeBtns.length > 0) {
      throw new Error(
        `[${label}] ProductPreview theme buttons below 44x44px: ${JSON.stringify(badThemeBtns)}`
      );
    }
    if (
      productPreviewCheck.cardTop !== null &&
      productPreviewCheck.btns.some((b) => b.bottom > productPreviewCheck.cardTop + 0.5)
    ) {
      throw new Error(
        `[${label}] ProductPreview theme buttons overlap preview card: ${JSON.stringify(productPreviewCheck)}`
      );
    }
    if (productPreviewCheck.overflow) {
      throw new Error(`[${label}] Horizontal overflow inside ProductPreview iframe`);
    }

    // 3. #/collections search input & global toolbar
    await navigateHash(page, "#/collections");
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    const collectionsAudit = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll(".app-shell input, .app-shell textarea"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            fontSize: parseFloat(window.getComputedStyle(el).fontSize),
            height: r.height
          };
        });
      const navBtns = Array.from(
        document.querySelectorAll('.app-shell [role="toolbar"][aria-label="Global"] button')
      )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), width: r.width, height: r.height };
        });
      return {
        inputs,
        navBtns,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (collectionsAudit.inputs.length < 1) {
      throw new Error(`[${label}] Expected visible search input on #/collections`);
    }
    if (collectionsAudit.inputs.some((i) => i.fontSize < 16 || i.height < 43.5)) {
      throw new Error(
        `[${label}] #/collections input failed >=16px / >=44px: ${JSON.stringify(collectionsAudit.inputs)}`
      );
    }
    if (collectionsAudit.navBtns.length < 2) {
      throw new Error(`[${label}] Expected visible Global toolbar buttons on #/collections`);
    }
    if (collectionsAudit.navBtns.some((b) => b.width < 43.5 || b.height < 43.5)) {
      throw new Error(
        `[${label}] Global toolbar buttons below 44x44px on #/collections: ${JSON.stringify(collectionsAudit.navBtns)}`
      );
    }
    if (collectionsAudit.scrollWidth > collectionsAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow on #/collections`);
    }

    // 4. #/assets search input
    await navigateHash(page, "#/assets");
    await waitForVisibleInput(page, '.app-shell input[role="searchbox"]');
    const assetsAudit = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll(".app-shell input, .app-shell textarea"))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            fontSize: parseFloat(window.getComputedStyle(el).fontSize),
            height: r.height
          };
        });
      return {
        inputs,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    if (assetsAudit.inputs.length < 1) {
      throw new Error(`[${label}] Expected visible search input on #/assets`);
    }
    if (assetsAudit.inputs.some((i) => i.fontSize < 16 || i.height < 43.5)) {
      throw new Error(
        `[${label}] #/assets input failed >=16px / >=44px: ${JSON.stringify(assetsAudit.inputs)}`
      );
    }
    if (assetsAudit.scrollWidth > assetsAudit.innerWidth + 1) {
      throw new Error(`[${label}] Horizontal overflow on #/assets`);
    }

    // 5. ContentPreview (12 .cms-section-tab pills + 2 .cms-preview-theme-btn toggles)
    await navigateHash(page, "#/collections/_singletons/entries/content");
    await page.waitForSelector('.app-shell [role="toolbar"] button[aria-label="Preview"]', {
      timeout: 12000
    });
    await page.click('.app-shell [role="toolbar"] button[aria-label="Preview"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-section-tab").length === 12
        );
      },
      { timeout: 10000 }
    );
    await new Promise((r) => setTimeout(r, 300));

    const contentPreviewAudit = await page.evaluate(() => {
      const iframe = document.querySelector("iframe");
      const doc = iframe.contentDocument;
      const themeBtns = Array.from(doc.querySelectorAll(".cms-preview-theme-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), width: r.width, height: r.height, bottom: r.bottom };
      });
      const sectionTabs = Array.from(doc.querySelectorAll(".cms-section-tab")).map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), width: r.width, height: r.height, bottom: r.bottom };
      });
      const contentBody = doc.querySelector(".cms-singleton-preview");
      const contentTop = contentBody ? contentBody.getBoundingClientRect().top : null;
      const overflow = doc.documentElement.scrollWidth > iframe.contentWindow.innerWidth + 1;
      return { themeBtns, sectionTabs, contentTop, overflow };
    });

    if (contentPreviewAudit.themeBtns.length !== 2) {
      throw new Error(
        `[${label}] Expected 2 theme buttons in ContentPreview, got ${contentPreviewAudit.themeBtns.length}`
      );
    }
    if (contentPreviewAudit.sectionTabs.length !== 12) {
      throw new Error(
        `[${label}] Expected 12 .cms-section-tab buttons in ContentPreview, got ${contentPreviewAudit.sectionTabs.length}`
      );
    }
    const badContentTheme = contentPreviewAudit.themeBtns.filter(
      (b) => b.width < 43.5 || b.height < 43.5
    );
    if (badContentTheme.length > 0) {
      throw new Error(
        `[${label}] ContentPreview theme buttons below 44x44px: ${JSON.stringify(badContentTheme)}`
      );
    }
    const badTabs = contentPreviewAudit.sectionTabs.filter(
      (b) => b.width < 43.5 || b.height < 43.5
    );
    if (badTabs.length > 0) {
      throw new Error(
        `[${label}] ContentPreview section tabs below 44x44px: ${JSON.stringify(badTabs)}`
      );
    }
    if (
      contentPreviewAudit.contentTop !== null &&
      contentPreviewAudit.sectionTabs.some((t) => t.bottom > contentPreviewAudit.contentTop + 0.5)
    ) {
      throw new Error(`[${label}] ContentPreview section tabs overlap preview cards`);
    }
    if (contentPreviewAudit.overflow) {
      throw new Error(`[${label}] Horizontal overflow inside ContentPreview iframe`);
    }

    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    console.log(
      `  ✓ ${label}: 16px+ inputs (${editorAudit.inputs.length} product + collections + assets), 44x44px editor/preview/tab controls, zero overflow`
    );
  } finally {
    await page.close();
  }
}

async function verifyDesktopBaseline(browser, baseUrl, tree) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  installGitHubMock(page, tree);
  await page.setViewport({ width: 1280, height: 800 });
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

  try {
    await page.goto(`${baseUrl}/admin/index.html#/collections/products/entries/cleansing-spray`, {
      waitUntil: "networkidle2",
      timeout: 25000
    });
    await waitForVisibleInput(page, '.app-shell input[role="textbox"]');
    await page.waitForFunction(
      () => {
        const f = document.querySelector("iframe");
        return (
          f &&
          f.contentDocument &&
          f.contentDocument.querySelectorAll(".cms-preview-theme-btn").length === 2
        );
      },
      { timeout: 10000 }
    );
    await new Promise((r) => setTimeout(r, 300));

    const desktop = await page.evaluate(() => {
      const input = document.querySelector('.app-shell input[role="textbox"]');
      const backBtn = document.querySelector(
        '.app-shell [role="toolbar"] button[aria-label="Cancel Editing"]'
      );
      const iframe = document.querySelector("iframe");
      const themeBtn = iframe.contentDocument.querySelector(".cms-preview-theme-btn");
      return {
        inputFontSize: parseFloat(window.getComputedStyle(input).fontSize),
        inputHeight: input.getBoundingClientRect().height,
        backHeight: backBtn.getBoundingClientRect().height,
        themeBtnHeight: themeBtn.getBoundingClientRect().height
      };
    });

    if (
      desktop.inputFontSize !== 15 ||
      desktop.inputHeight > 36 ||
      desktop.backHeight > 36 ||
      desktop.themeBtnHeight > 32
    ) {
      throw new Error(`Desktop 1280x800 baseline altered unexpectedly: ${JSON.stringify(desktop)}`);
    }
    console.log(
      `  ✓ 1280x800 desktop baseline unchanged (input=${desktop.inputFontSize}px/${Math.round(desktop.inputHeight)}px, toolbar=${Math.round(desktop.backHeight)}px, previewBtn=${Math.round(desktop.themeBtnHeight)}px)`
    );
  } finally {
    await page.close();
  }
}

async function run() {
  console.log("Starting Sveltia CMS Mobile Typography & 44px Touch Targets Browser Test...");
  const tree = buildMockTree();
  const adminCsp = readAdminCsp();
  const server = createStaticServer(ROOT_DIR, {
    headers: (info) =>
      info.pathname.startsWith("/admin") ? { "Content-Security-Policy": adminCsp } : {}
  });
  let browser;
  try {
    await listenLoopback(server, 0);
    const { port } = server.address();
    const baseUrl = `http://localhost:${port}`;

    browser = await puppeteer.launch({
      headless: "new",
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });

    await verifyMobileViewport(browser, baseUrl, tree, { width: 375, height: 812 });
    await verifyMobileViewport(browser, baseUrl, tree, { width: 390, height: 844 });
    await verifyDesktopBaseline(browser, baseUrl, tree);

    console.log("All CMS mobile typography & 44px touch-target checks passed.");
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

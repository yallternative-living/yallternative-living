/**
 * @fileoverview Browser regression test verifying that untouched `/new` entries
 * in Sveltia CMS (`#/collections/products/new` and `#/collections/journal/new`)
 * exit cleanly without opening `#unsaved-guard-dialog`, while editing any field
 * (text input or custom Svelte switch) arms the unsaved-changes guard on both
 * mobile (`375x812`) and desktop (`1440x900`).
 *
 * Auto-discovered by scripts/run-integration-tests.js via the *.browser.test.js
 * naming contract.
 */

const { launchBrowser } = require("./lib/puppeteer-launch.js");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createStaticServer, listenLoopback } = require("./serve.js");
const { readPackageSveltiaVersion } = require("./lib/sveltia-pins.js");

const ROOT_DIR = path.resolve(__dirname, "..");
const SVELTIA_CMS_VERSION = readPackageSveltiaVersion(ROOT_DIR);
const SAVE_SCREENSHOTS = process.env.SAVE_SCREENSHOTS === "1";

const MOCK_REPO_FILES = [
  {
    repoPath: "assets/data/products/cleansing-spray.json",
    fixturePath: "scripts/fixtures/catalog/products/cleansing-spray.json"
  },
  {
    repoPath: "assets/data/catalog-config.json",
    fixturePath: "scripts/fixtures/catalog/catalog-config.json"
  },
  {
    repoPath: "assets/data/content.json",
    fixturePath: "scripts/fixtures/catalog/content.json"
  },
  {
    repoPath: "assets/img/logo.png",
    fixturePath: "assets/img/logo.png"
  }
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS"
};

function buildMockTree() {
  return MOCK_REPO_FILES.map(({ repoPath, fixturePath }) => {
    const absPath = path.join(ROOT_DIR, fixturePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Required fixture file missing from repo: ${fixturePath}`);
    }
    const buf = fs.readFileSync(absPath);
    const sha = crypto.createHash("sha1").update(buf).digest("hex");
    return {
      path: repoPath,
      fixturePath,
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
    if (url.includes("www.githubstatus.com/api/v2/status.json")) {
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({
          status: { indicator: "none", description: "All Systems Operational" }
        })
      });
    }
    if (url === "https://unpkg.com/@sveltia/cms/package.json") {
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ version: SVELTIA_CMS_VERSION })
      });
    }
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
      const apiTree = tree.map(({ path: p, mode, type, sha, size }) => ({
        path: p,
        mode,
        type,
        sha,
        size
      }));
      return req.respond({
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ sha: "tree123", tree: apiTree, truncated: false })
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
              text: fs.readFileSync(path.join(ROOT_DIR, entry.fixturePath), "utf8")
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

async function waitForEditorReady(page, timeout = 15000, diag = null) {
  try {
    await page.waitForFunction(
      () => {
        const discardBtn = Array.from(document.querySelectorAll(".app-shell button")).find(
          (b) => (b.textContent || "").trim() === "Discard" && !b.disabled
        );
        if (discardBtn) {
          discardBtn.click();
          return false;
        }
        const backBtn = document.querySelector('.app-shell button[aria-label="Cancel Editing"]');
        const saveBtn = Array.from(document.querySelectorAll(".app-shell button")).find(
          (b) => (b.textContent || "").trim() === "Save"
        );
        const inputs = Array.from(document.querySelectorAll('.app-shell input[role="textbox"]'));
        const hasVisibleInput = inputs.some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !el.disabled;
        });
        return Boolean(backBtn && saveBtn && hasVisibleInput);
      },
      { timeout }
    );
  } catch (err) {
    const state = await page
      .evaluate(() => ({
        hash: window.location.hash,
        hasCMS: typeof window.CMS !== "undefined",
        buttons: document.querySelectorAll(".app-shell button").length,
        inputs: document.querySelectorAll('.app-shell input[role="textbox"]').length
      }))
      .catch(() => ({ evalFailed: true }));
    const extra = diag
      ? ` cdnFailures=${JSON.stringify(diag.cdnFailures)} pageErrors=${JSON.stringify(diag.pageErrors)}`
      : "";
    throw new Error(
      `waitForEditorReady timed out (${timeout}ms): ${err && err.message ? err.message : err} state=${JSON.stringify(state)}${extra}`,
      { cause: err }
    );
  }
  await new Promise((r) => setTimeout(r, 350));
}

async function navigateHash(page, targetHash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, targetHash);
  await new Promise((r) => setTimeout(r, 350));
}

async function getGuardSnapshot(page) {
  return page.evaluate(() => {
    const dlg = document.getElementById("unsaved-guard-dialog");
    const saveBtn = Array.from(document.querySelectorAll(".app-shell button")).find(
      (b) => (b.textContent || "").trim() === "Save"
    );
    return {
      hash: window.location.hash,
      dialogOpen: Boolean(dlg && (dlg.open || dlg.hasAttribute("open"))),
      saveEnabled: Boolean(
        saveBtn && !saveBtn.disabled && saveBtn.getAttribute("aria-disabled") !== "true"
      )
    };
  });
}

async function clickCancelEditing(page) {
  const clicked = await page.evaluate(() => {
    const btn = document.querySelector('.app-shell button[aria-label="Cancel Editing"]');
    if (!btn) return false;
    btn.focus();
    btn.click();
    return true;
  });
  if (!clicked) {
    throw new Error("Could not find Cancel Editing button in .app-shell");
  }
  await new Promise((r) => setTimeout(r, 400));
}

async function typeIntoFirstVisibleTextbox(page, text) {
  await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('.app-shell input[role="textbox"]'));
    const target = inputs.find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !el.disabled && !el.readOnly;
    });
    if (!target) {
      throw new Error("No visible editable textbox found in editor");
    }
    target.focus();
  });
  await page.keyboard.type(text);
  await new Promise((r) => setTimeout(r, 250));
}

async function verifyViewport(browser, baseUrl, tree, viewport, tag) {
  const label = `${tag} (${viewport.width}x${viewport.height})`;
  const page = await browser.newPage();
  const pageErrors = [];
  const cdnFailures = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("requestfailed", (req) => {
    const u = req.url();
    if (u.includes("unpkg.com")) {
      cdnFailures.push(`${u} (${(req.failure() && req.failure().errorText) || "failed"})`);
    }
  });
  page.on("response", (res) => {
    const u = res.url();
    if (u.includes("unpkg.com") && res.status() >= 400) {
      cdnFailures.push(`${u} (HTTP ${res.status()})`);
    }
  });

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
    // 1. Untouched products/new -> Save is enabled by defaults, but Cancel Editing exits cleanly
    const coldBootUrl = `${baseUrl}/admin/index.html#/collections/products/new`;
    try {
      await page.goto(coldBootUrl, {
        waitUntil: "networkidle2",
        timeout: 25000
      });
      await waitForEditorReady(page, 30000, { cdnFailures, pageErrors });
    } catch (bootErr) {
      const hasCms = await page
        .evaluate(() => typeof window.CMS !== "undefined")
        .catch(() => false);
      if (
        !hasCms ||
        cdnFailures.length > 0 ||
        /timeout/i.test(String(bootErr && bootErr.message))
      ) {
        cdnFailures.length = 0;
        await page.goto(coldBootUrl, {
          waitUntil: "networkidle2",
          timeout: 25000
        });
        await waitForEditorReady(page, 30000, { cdnFailures, pageErrors });
      } else {
        throw bootErr;
      }
    }
    const untouchedProductBefore = await getGuardSnapshot(page);
    if (!untouchedProductBefore.saveEnabled) {
      throw new Error(
        `[${label}] Expected Sveltia Save button to be enabled on untouched products/new so this regression test exercises the real bug`
      );
    }
    await clickCancelEditing(page);
    const untouchedProductAfter = await getGuardSnapshot(page);
    if (untouchedProductAfter.dialogOpen) {
      throw new Error(
        `[${label}] Untouched products/new must NOT open #unsaved-guard-dialog on Cancel Editing`
      );
    }
    if (untouchedProductAfter.hash.endsWith("/new")) {
      throw new Error(
        `[${label}] Untouched products/new failed to exit route (still at ${untouchedProductAfter.hash})`
      );
    }
    if (SAVE_SCREENSHOTS) {
      await page.screenshot({ path: `/tmp/new-entry-clean-exit-${tag}.png` });
    }

    // 2. Edited products/new (typing) -> Cancel Editing opens #unsaved-guard-dialog
    await navigateHash(page, "#/collections/products/new");
    await waitForEditorReady(page);
    await typeIntoFirstVisibleTextbox(page, "Test Balm");
    await clickCancelEditing(page);
    const editedProductGuard = await getGuardSnapshot(page);
    if (!editedProductGuard.dialogOpen) {
      throw new Error(
        `[${label}] Edited products/new MUST open #unsaved-guard-dialog on Cancel Editing`
      );
    }
    if (!editedProductGuard.hash.includes("/collections/products/new")) {
      throw new Error(
        `[${label}] Guarded products/new navigated away prematurely (${editedProductGuard.hash})`
      );
    }
    if (SAVE_SCREENSHOTS) {
      await page.screenshot({ path: `/tmp/new-entry-edited-guard-${tag}.png` });
    }

    // Verify dialog focus, touch target sizing, and landscape scroll containment
    const dialogMetrics = await page.evaluate(() => {
      const dlg = document.getElementById("unsaved-guard-dialog");
      const rect = dlg.getBoundingClientRect();
      const cs = window.getComputedStyle(dlg);
      const buttons = Array.from(dlg.querySelectorAll(".unsaved-guard-btn")).map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.id, width: r.width, height: r.height };
      });
      return {
        activeId: document.activeElement ? document.activeElement.id : null,
        height: rect.height,
        innerHeight: window.innerHeight,
        overflowY: cs.overflowY,
        buttons
      };
    });
    if (dialogMetrics.activeId !== "unsaved-guard-save") {
      throw new Error(
        `[${label}] Opening #unsaved-guard-dialog must focus #unsaved-guard-save, got ${dialogMetrics.activeId}`
      );
    }
    if (dialogMetrics.height > dialogMetrics.innerHeight) {
      throw new Error(
        `[${label}] #unsaved-guard-dialog height (${dialogMetrics.height}px) exceeded viewport (${dialogMetrics.innerHeight}px)`
      );
    }
    if (dialogMetrics.overflowY !== "auto" && dialogMetrics.overflowY !== "scroll") {
      throw new Error(
        `[${label}] #unsaved-guard-dialog overflow-y must be auto, got ${dialogMetrics.overflowY}`
      );
    }
    if (viewport.hasTouch || viewport.width <= 767 || viewport.height <= 500) {
      const smallBtns = dialogMetrics.buttons.filter((b) => b.width < 43.5 || b.height < 43.5);
      if (smallBtns.length > 0) {
        throw new Error(
          `[${label}] .unsaved-guard-btn below 44x44px: ${JSON.stringify(smallBtns)}`
        );
      }
    }

    // Stay & Keep Editing closes dialog, keeps user on /new, and restores focus to triggering control
    await page.click("#unsaved-guard-stay");
    await new Promise((r) => setTimeout(r, 200));
    const afterStay = await getGuardSnapshot(page);
    const activeAfterStay = await page.evaluate(
      () => document.activeElement && document.activeElement.getAttribute("aria-label")
    );
    if (afterStay.dialogOpen || !afterStay.hash.includes("/collections/products/new")) {
      throw new Error(
        `[${label}] Stay & Keep Editing must close dialog and keep route on products/new: ${JSON.stringify(afterStay)}`
      );
    }
    if (activeAfterStay !== "Cancel Editing") {
      throw new Error(
        `[${label}] Keep Editing must restore focus to triggering Cancel Editing button, got aria-label="${activeAfterStay}"`
      );
    }

    // Escape key dismisses dialog and restores focus to triggering control
    await clickCancelEditing(page);
    await page.keyboard.press("Escape");
    await new Promise((r) => setTimeout(r, 200));
    const afterEscape = await getGuardSnapshot(page);
    const activeAfterEscape = await page.evaluate(
      () => document.activeElement && document.activeElement.getAttribute("aria-label")
    );
    if (afterEscape.dialogOpen || !afterEscape.hash.includes("/collections/products/new")) {
      throw new Error(
        `[${label}] Escape must close #unsaved-guard-dialog and keep route on products/new: ${JSON.stringify(afterEscape)}`
      );
    }
    if (activeAfterEscape !== "Cancel Editing") {
      throw new Error(
        `[${label}] Escape dismissal must restore focus to triggering Cancel Editing button, got aria-label="${activeAfterEscape}"`
      );
    }

    // Cancel Editing again -> Leave Without Saving exits cleanly
    await clickCancelEditing(page);
    await page.click("#unsaved-guard-leave");
    await new Promise((r) => setTimeout(r, 400));
    const afterLeave = await getGuardSnapshot(page);
    if (afterLeave.dialogOpen || afterLeave.hash.endsWith("/new")) {
      throw new Error(
        `[${label}] Leave Without Saving must close dialog and exit products/new: ${JSON.stringify(afterLeave)}`
      );
    }

    // 3. Re-entering products/new in the same session must start clean again
    await navigateHash(page, "#/collections/products/new");
    await waitForEditorReady(page);
    await clickCancelEditing(page);
    const reenteredClean = await getGuardSnapshot(page);
    if (reenteredClean.dialogOpen || reenteredClean.hash.endsWith("/new")) {
      throw new Error(
        `[${label}] Re-entered untouched products/new must exit cleanly: ${JSON.stringify(reenteredClean)}`
      );
    }

    // 4. Custom Svelte switch toggle on products/new arms the guard
    await navigateHash(page, "#/collections/products/new");
    await waitForEditorReady(page);
    const toggledSwitch = await page.evaluate(() => {
      const sw = Array.from(document.querySelectorAll('.app-shell button[role="switch"]')).find(
        (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }
      );
      if (!sw) return false;
      sw.click();
      return true;
    });
    if (!toggledSwitch) {
      throw new Error(`[${label}] Expected at least one visible [role="switch"] on products/new`);
    }
    await new Promise((r) => setTimeout(r, 250));
    await clickCancelEditing(page);
    const afterSwitchGuard = await getGuardSnapshot(page);
    if (!afterSwitchGuard.dialogOpen) {
      throw new Error(
        `[${label}] Toggling a Svelte [role="switch"] on products/new MUST arm #unsaved-guard-dialog`
      );
    }
    await page.click("#unsaved-guard-leave");
    await new Promise((r) => setTimeout(r, 400));

    // 5. Untouched journal/new exits cleanly without dialog
    await navigateHash(page, "#/collections/journal/new");
    await waitForEditorReady(page);
    const untouchedJournalBefore = await getGuardSnapshot(page);
    if (!untouchedJournalBefore.saveEnabled) {
      throw new Error(
        `[${label}] Expected Sveltia Save button to be enabled on untouched journal/new`
      );
    }
    await clickCancelEditing(page);
    const untouchedJournalAfter = await getGuardSnapshot(page);
    if (untouchedJournalAfter.dialogOpen || untouchedJournalAfter.hash.endsWith("/new")) {
      throw new Error(
        `[${label}] Untouched journal/new must exit cleanly without #unsaved-guard-dialog: ${JSON.stringify(untouchedJournalAfter)}`
      );
    }

    // 6. Edited journal/new opens #unsaved-guard-dialog and leaves on Leave Without Saving
    await navigateHash(page, "#/collections/journal/new");
    await waitForEditorReady(page);
    await typeIntoFirstVisibleTextbox(page, "Field Notes");
    await clickCancelEditing(page);
    const editedJournalGuard = await getGuardSnapshot(page);
    if (!editedJournalGuard.dialogOpen) {
      throw new Error(
        `[${label}] Edited journal/new MUST open #unsaved-guard-dialog on Cancel Editing`
      );
    }
    await page.click("#unsaved-guard-leave");
    await new Promise((r) => setTimeout(r, 400));
    const afterJournalLeave = await getGuardSnapshot(page);
    if (afterJournalLeave.dialogOpen || afterJournalLeave.hash.endsWith("/new")) {
      throw new Error(
        `[${label}] Leave Without Saving must exit journal/new: ${JSON.stringify(afterJournalLeave)}`
      );
    }

    if (pageErrors.length > 0) {
      throw new Error(`[${label}] Uncaught page errors: ${pageErrors.join("; ")}`);
    }

    console.log(
      `  ✓ ${label}: untouched products/new & journal/new exit cleanly; text & switch edits trigger unsaved guard`
    );
  } finally {
    await page.close();
  }
}

async function run() {
  console.log("Starting Sveltia CMS New-Entry Unsaved Guard Browser Test...");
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

    browser = await launchBrowser();

    await verifyViewport(browser, baseUrl, tree, { width: 375, height: 812 }, "mobile");
    await verifyViewport(
      browser,
      baseUrl,
      tree,
      { width: 768, height: 1024, hasTouch: true, isMobile: true },
      "tablet-coarse"
    );
    await verifyViewport(
      browser,
      baseUrl,
      tree,
      { width: 667, height: 375, hasTouch: true, isMobile: true },
      "landscape-phone"
    );
    await verifyViewport(browser, baseUrl, tree, { width: 1440, height: 900 }, "desktop");

    console.log("All CMS new-entry unsaved guard checks passed.");
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

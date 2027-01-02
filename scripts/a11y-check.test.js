"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  PAGE_SKIP_RULES,
  INCOMPLETE_BASELINE,
  isAllowedA11yUrl,
  configurePageInterception,
  gotoPage
} = require("./a11y-check.js");
const { LOCAL_SVELTIA_MIME } = require("./lib/cms-github-mock.js");

function createFakePage() {
  const listeners = new Map();
  let bypassServiceWorker = false;
  let requestInterception = false;
  return {
    async setBypassServiceWorker(enabled) {
      bypassServiceWorker = enabled;
    },
    async setRequestInterception(enabled) {
      requestInterception = enabled;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emitRequest(req) {
      const fns = listeners.get("request") || [];
      return Promise.all(fns.map((fn) => fn(req)));
    },
    get bypassServiceWorker() {
      return bypassServiceWorker;
    },
    get requestInterception() {
      return requestInterception;
    }
  };
}

function createFakeRequest(url) {
  const responses = [];
  let continued = false;
  let aborted = false;
  return {
    url: () => url,
    respond(payload) {
      responses.push(payload);
      return Promise.resolve();
    },
    continue() {
      continued = true;
      return Promise.resolve();
    },
    abort() {
      aborted = true;
      return Promise.resolve();
    },
    get responses() {
      return responses;
    },
    get continued() {
      return continued;
    },
    get aborted() {
      return aborted;
    }
  };
}

test("isAllowedA11yUrl blocks live unpkg.com and other external hosts while allowing local origins", () => {
  assert.equal(isAllowedA11yUrl("http://127.0.0.1:8084/admin/index.html"), true);
  assert.equal(isAllowedA11yUrl("http://localhost:8084/index.html"), true);
  assert.equal(isAllowedA11yUrl("data:image/png;base64,AAAA"), true);
  assert.equal(isAllowedA11yUrl("blob:http://127.0.0.1:8084/123"), true);
  assert.equal(isAllowedA11yUrl("about:blank"), true);

  assert.equal(
    isAllowedA11yUrl("https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js"),
    false
  );
  assert.equal(isAllowedA11yUrl("https://unpkg.com/@sveltia/cms/package.json"), false);
  assert.equal(isAllowedA11yUrl("https://api.github.com/user"), false);
  assert.equal(isAllowedA11yUrl(""), false);
  assert.equal(isAllowedA11yUrl(null), false);
});

test("configurePageInterception serves local @sveltia/cms for admin/index.html and aborts traversal and external hosts", async () => {
  const page = createFakePage();
  await configurePageInterception(page, "admin/index.html");
  assert.equal(page.bypassServiceWorker, true);
  assert.equal(page.requestInterception, true);

  const pkgReq = createFakeRequest("https://unpkg.com/@sveltia/cms/package.json");
  await page.emitRequest(pkgReq);
  assert.equal(pkgReq.responses.length, 1);
  assert.equal(pkgReq.continued, false);
  assert.equal(pkgReq.aborted, false);
  assert.equal(pkgReq.responses[0].headers["Access-Control-Allow-Origin"], "*");

  const bundleReq = createFakeRequest("https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js");
  await page.emitRequest(bundleReq);
  assert.equal(bundleReq.responses.length, 1);
  assert.equal(bundleReq.responses[0].status, 200);
  assert.equal(bundleReq.responses[0].headers["Access-Control-Allow-Origin"], "*");
  assert.equal(bundleReq.responses[0].contentType, LOCAL_SVELTIA_MIME[".js"]);
  assert.ok(Buffer.isBuffer(bundleReq.responses[0].body));
  assert.ok(bundleReq.responses[0].body.length > 0);

  const traversalReq = createFakeRequest(
    "https://unpkg.com/@sveltia/cms@5.26.2/../../../package.json"
  );
  await page.emitRequest(traversalReq);
  assert.equal(traversalReq.responses.length, 0);
  assert.equal(traversalReq.continued, false);
  assert.equal(traversalReq.aborted, true);

  const otherUnpkgReq = createFakeRequest("https://unpkg.com/other-package@1.0.0/index.js");
  await page.emitRequest(otherUnpkgReq);
  assert.equal(otherUnpkgReq.responses.length, 0);
  assert.equal(otherUnpkgReq.aborted, true);

  const githubReq = createFakeRequest("https://api.github.com/user");
  await page.emitRequest(githubReq);
  assert.equal(githubReq.responses.length, 0);
  assert.equal(githubReq.aborted, true);

  const localReq = createFakeRequest("http://127.0.0.1:8084/admin/config.yml");
  await page.emitRequest(localReq);
  assert.equal(localReq.continued, true);
  assert.equal(localReq.aborted, false);
});

test("configurePageInterception aborts @sveltia/cms requests on non-admin pages", async () => {
  const page = createFakePage();
  await configurePageInterception(page, "index.html");

  const bundleReq = createFakeRequest("https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js");
  await page.emitRequest(bundleReq);
  assert.equal(bundleReq.responses.length, 0);
  assert.equal(bundleReq.continued, false);
  assert.equal(bundleReq.aborted, true);
});

test("gotoPage throws when @sveltia/cms fails to mount on admin/index.html", async () => {
  let gotoOptions = null;
  const fakePage = {
    async goto(_url, opts) {
      gotoOptions = opts;
    },
    async waitForFunction() {
      throw new Error("Waiting failed: 10000ms exceeded");
    },
    async evaluate() {
      return true;
    }
  };

  await assert.rejects(
    () => gotoPage(fakePage, 8084, "admin/index.html"),
    /Timed out waiting for local @sveltia\/cms to mount on admin\/index\.html/
  );
  assert.equal(gotoOptions.waitUntil, "domcontentloaded");
});

test("gotoPage waits for @sveltia/cms mount and .font-loader detachment on admin/index.html", async () => {
  let predicate = null;
  const fakePage = {
    async goto() {},
    async waitForFunction(fn) {
      predicate = fn;
    },
    async evaluate() {
      return true;
    }
  };

  await gotoPage(fakePage, 8084, "admin/index.html");
  assert.equal(typeof predicate, "function");
  assert.match(
    predicate.toString(),
    /!document\.querySelector\(["']\.font-loader["']\)/,
    "admin/index.html settle predicate must wait for .font-loader to detach before axe.run()"
  );
});

test("admin/index.html enforces page-has-heading-one and 0 incomplete baseline while skipping third-party login shell landmarks", () => {
  assert.deepEqual(PAGE_SKIP_RULES["admin/index.html"], ["region", "landmark-one-main"]);
  assert.equal(INCOMPLETE_BASELINE["admin/index.html [dark]"], 0);
  assert.equal(INCOMPLETE_BASELINE["admin/index.html [light]"], 0);
});

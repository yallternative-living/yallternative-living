"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  CORS_HEADERS,
  LOCAL_SVELTIA_MIME,
  buildMockTree,
  readAdminCsp,
  createLocalSveltiaResponder,
  installGitHubMock
} = require("./lib/cms-github-mock.js");

const ROOT_DIR = path.resolve(__dirname, "..");

function createFakePage() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    emitRequest(req) {
      const fns = listeners.get("request") || [];
      return Promise.all(fns.map((fn) => fn(req)));
    }
  };
}

function createFakeRequest(url, { method = "GET", postData = "", respondImpl, continueImpl } = {}) {
  const responses = [];
  let continued = false;
  return {
    url: () => url,
    method: () => method,
    postData: () => postData,
    respond:
      respondImpl ||
      ((payload) => {
        responses.push(payload);
        return Promise.resolve();
      }),
    continue:
      continueImpl ||
      (() => {
        continued = true;
        return Promise.resolve();
      }),
    get responses() {
      return responses;
    },
    get continued() {
      return continued;
    }
  };
}

test("buildMockTree hashes fixture files and throws when a fixture is missing", () => {
  const tree = buildMockTree(
    [
      {
        repoPath: "assets/data/content.json",
        fixturePath: "scripts/fixtures/catalog/content.json"
      }
    ],
    ROOT_DIR
  );

  assert.equal(tree.length, 1);
  assert.equal(tree[0].path, "assets/data/content.json");
  assert.equal(tree[0].fixturePath, "scripts/fixtures/catalog/content.json");
  assert.equal(tree[0].mode, "100644");
  assert.equal(tree[0].type, "blob");
  assert.match(tree[0].sha, /^[0-9a-f]{40}$/);
  assert.ok(tree[0].size > 0);

  assert.throws(
    () =>
      buildMockTree(
        [
          {
            repoPath: "assets/data/missing.json",
            fixturePath: "scripts/fixtures/does-not-exist.json"
          }
        ],
        ROOT_DIR
      ),
    /Required fixture file missing from repo/
  );
});

test("readAdminCsp extracts the /admin/* CSP from _headers", () => {
  const csp = readAdminCsp(ROOT_DIR);
  assert.ok(csp.includes("default-src"));
  assert.ok(csp.includes("https://unpkg.com/@sveltia/cms@"));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cms-mock-csp-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "_headers"), "/*\n  X-Frame-Options: DENY\n", "utf8");
    assert.throws(() => readAdminCsp(tmpDir), /no Content-Security-Policy for \/admin\/\*/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("installGitHubMock serves local @sveltia/cms assets and blocks path traversal", async () => {
  const page = createFakePage();
  installGitHubMock(page, [], { rootDir: ROOT_DIR, sveltiaVersion: "5.26.2" });

  const pkgReq = createFakeRequest("https://unpkg.com/@sveltia/cms/package.json");
  await page.emitRequest(pkgReq);
  assert.equal(pkgReq.responses.length, 1);
  assert.deepEqual(JSON.parse(pkgReq.responses[0].body), {
    name: "@sveltia/cms",
    version: "5.26.2"
  });

  const bundleReq = createFakeRequest(
    "https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js?v=1"
  );
  await page.emitRequest(bundleReq);
  assert.equal(bundleReq.responses.length, 1);
  assert.equal(bundleReq.responses[0].status, 200);
  assert.equal(bundleReq.responses[0].contentType, LOCAL_SVELTIA_MIME[".js"]);
  assert.ok(Buffer.isBuffer(bundleReq.responses[0].body));
  assert.ok(bundleReq.responses[0].body.length > 0);

  const traversalReq = createFakeRequest(
    "https://unpkg.com/@sveltia/cms@5.26.2/../../../package.json"
  );
  await page.emitRequest(traversalReq);
  assert.equal(traversalReq.responses.length, 0);
  assert.equal(traversalReq.continued, true);
});

test("installGitHubMock invokes beforeRequest before non-GitHub safeContinue fallback", async () => {
  const page = createFakePage();
  installGitHubMock(page, [], {
    rootDir: ROOT_DIR,
    sveltiaVersion: "5.26.2",
    beforeRequest({ req, url, safeRespond }) {
      if (url.includes("/api/custom-route")) {
        return safeRespond(req, {
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({ ok: true })
        });
      }
      return false;
    }
  });

  const customReq = createFakeRequest("http://localhost:8080/api/custom-route");
  await page.emitRequest(customReq);
  assert.equal(customReq.responses.length, 1);
  assert.equal(customReq.continued, false);
  assert.deepEqual(JSON.parse(customReq.responses[0].body), { ok: true });

  const passthroughReq = createFakeRequest("http://localhost:8080/admin/index.html");
  await page.emitRequest(passthroughReq);
  assert.equal(passthroughReq.responses.length, 0);
  assert.equal(passthroughReq.continued, true);
});

test("installGitHubMock handles contentJsonOverride, commitOid, inline entry.text, and teardown rejections", async () => {
  const baseTree = buildMockTree(
    [
      {
        repoPath: "assets/data/content.json",
        fixturePath: "scripts/fixtures/catalog/content.json"
      }
    ],
    ROOT_DIR
  );
  const tree = [
    ...baseTree,
    {
      path: "assets/data/products/inline.json",
      mode: "100644",
      type: "blob",
      sha: "1111111111111111111111111111111111111111",
      size: 15,
      text: '{"inline":true}'
    }
  ];

  const page = createFakePage();
  installGitHubMock(page, tree, {
    rootDir: ROOT_DIR,
    sveltiaVersion: "5.26.2",
    commitOid: "customoid999",
    contentJsonOverride: '{"override":true}'
  });

  const overrideReq = createFakeRequest("http://localhost:8080/assets/data/content.json");
  await page.emitRequest(overrideReq);
  assert.equal(overrideReq.responses[0].body, '{"override":true}');

  const historyReq = createFakeRequest("https://api.github.com/graphql", {
    method: "POST",
    postData: JSON.stringify({
      query: "query { repository { ref { target { history(first: 1) { nodes { oid } } } } } }"
    })
  });
  await page.emitRequest(historyReq);
  const historyBody = JSON.parse(historyReq.responses[0].body);
  assert.equal(historyBody.data.repository.ref.target.history.nodes[0].oid, "customoid999");

  const blobReq = createFakeRequest("https://api.github.com/graphql", {
    method: "POST",
    postData: JSON.stringify({
      query: `query { repository { blob_inline: object(oid: "${tree[1].sha}") { text } blob_disk: object(expression: "HEAD:assets/data/content.json") { text } } }`
    })
  });
  await page.emitRequest(blobReq);
  const blobBody = JSON.parse(blobReq.responses[0].body);
  assert.equal(blobBody.data.repository.blob_inline.text, '{"inline":true}');
  assert.ok(blobBody.data.repository.blob_disk.text.length > 0);

  // Verify safeRespond and safeContinue swallow teardown rejections without unhandled promise rejections.
  const failingRespondReq = createFakeRequest("https://api.github.com/graphql", {
    method: "POST",
    postData: JSON.stringify({ query: "query { repository { pullRequests { nodes { id } } } }" }),
    respondImpl: () => Promise.reject(new Error("Target closed"))
  });
  await page.emitRequest(failingRespondReq);

  const failingContinueReq = createFakeRequest("http://localhost:8080/other", {
    continueImpl: () => Promise.reject(new Error("Target closed"))
  });
  await page.emitRequest(failingContinueReq);
});

test("createLocalSveltiaResponder serves local @sveltia/cms files with CORS headers and rejects traversal", () => {
  const matchAsset = createLocalSveltiaResponder({
    rootDir: ROOT_DIR,
    sveltiaVersion: "5.26.2"
  });

  const pkg = matchAsset("https://unpkg.com/@sveltia/cms/package.json");
  assert.ok(pkg);
  assert.equal(pkg.status, 200);
  assert.equal(pkg.headers["Access-Control-Allow-Origin"], "*");
  assert.deepEqual(JSON.parse(pkg.body), { name: "@sveltia/cms", version: "5.26.2" });

  const bundle = matchAsset("https://unpkg.com/@sveltia/cms@5.26.2/dist/sveltia-cms.js?cache=1");
  assert.ok(bundle);
  assert.equal(bundle.status, 200);
  assert.equal(bundle.headers["Access-Control-Allow-Origin"], "*");
  assert.equal(bundle.contentType, LOCAL_SVELTIA_MIME[".js"]);
  assert.ok(Buffer.isBuffer(bundle.body));
  assert.ok(bundle.body.length > 0);

  assert.equal(matchAsset("https://unpkg.com/@sveltia/cms@5.26.2/../../../package.json"), null);
  assert.equal(matchAsset("https://unpkg.com/@sveltia/cms@5.26.2/does-not-exist.js"), null);
  assert.equal(matchAsset("https://unpkg.com/other-pkg@1.0.0/index.js"), null);
  assert.equal(matchAsset("https://api.github.com/user"), null);
  assert.equal(matchAsset(""), null);
});

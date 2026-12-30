/**
 * @fileoverview Unit tests for `site-worker/index.js`.
 *
 * Covers every route and branch:
 *   1. `/porch-light/script.js` (GET, HEAD, 405, 502, cookie/header stripping)
 *   2. `/porch-light/api/send` (POST, 405, 502, strict header allow-list)
 *   3. `/404` and `/404.html` (serves /404.html with HTTP 404, HEAD body null)
 *   4. Missing `/products/*` (302 -> /shop.html)
 *   5. Unmatched paths (404 from /404.html)
 *   6. Fallback plain-text 404 when env.ASSETS is missing or throws
 *
 * Run: node scripts/site-worker.test.js
 */

"use strict";

const assert = require("assert");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (err) {
    failed++;
    console.error("  ✗ " + name);
    console.error("    " + (err && err.stack ? err.stack : String(err)));
  }
}

function makeAssets(handler) {
  return {
    ASSETS: {
      fetch: handler
    }
  };
}

(async () => {
  const mod = await import("../site-worker/index.js");
  const {
    ANALYTICS_SCRIPT_PATH,
    ANALYTICS_SEND_PATH,
    UMAMI_SCRIPT_URL,
    UMAMI_SEND_URL,
    handleRequest
  } = mod;

  assert.strictEqual(typeof mod.default?.fetch, "function", "default export must have fetch()");

  console.log("Testing site-worker/index.js...");

  await test("exports match analytics-proxy constants", () => {
    const proxy = require("./lib/analytics-proxy.js");
    assert.strictEqual(ANALYTICS_SCRIPT_PATH, proxy.ANALYTICS_SCRIPT_PATH);
    assert.strictEqual(ANALYTICS_SEND_PATH, proxy.ANALYTICS_SEND_PATH);
    assert.strictEqual(UMAMI_SCRIPT_URL, proxy.UMAMI_SCRIPT_URL);
    assert.strictEqual(UMAMI_SEND_URL, proxy.UMAMI_SEND_URL);
  });

  await test("GET /porch-light/script.js proxies to UMAMI_SCRIPT_URL and strips cookies", async () => {
    let capturedUrl = null;
    let capturedInit = null;
    const mockFetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response("console.log('umami');", {
        status: 200,
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "set-cookie": "session=secret; Path=/",
          "x-upstream-secret": "nope"
        }
      });
    };

    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SCRIPT_PATH}`, {
      method: "GET",
      headers: {
        cookie: "visitor=abc",
        authorization: "Bearer secret"
      }
    });
    const res = await handleRequest(req, {}, mockFetch);

    assert.strictEqual(capturedUrl, UMAMI_SCRIPT_URL);
    assert.strictEqual(capturedInit.method, "GET");
    assert.deepStrictEqual(capturedInit.cf, { cacheTtl: 3600, cacheEverything: true });
    assert.strictEqual(capturedInit.headers, undefined, "must not forward inbound headers");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("set-cookie"), null);
    assert.strictEqual(res.headers.get("x-upstream-secret"), null);
    assert.strictEqual(res.headers.get("cache-control"), "public, max-age=3600");
    assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
    assert.strictEqual(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.strictEqual(res.headers.get("content-type"), "application/javascript; charset=utf-8");
    assert.strictEqual(await res.text(), "console.log('umami');");
  });

  await test("GET /porch-light/script.js defaults content-type when upstream omits it", async () => {
    const mockFetch = async () => ({
      status: 200,
      headers: new Headers(),
      body: "/* ok */"
    });
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SCRIPT_PATH}`);
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("content-type"), "application/javascript; charset=utf-8");
  });

  await test("HEAD /porch-light/script.js returns null body with headers", async () => {
    let capturedMethod = null;
    const mockFetch = async (_url, init) => {
      capturedMethod = init.method;
      return new Response("ignored", {
        status: 200,
        headers: { "content-type": "text/javascript" }
      });
    };
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SCRIPT_PATH}`, {
      method: "HEAD"
    });
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(capturedMethod, "HEAD");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body, null);
    assert.strictEqual(res.headers.get("content-type"), "text/javascript");
  });

  await test("POST /porch-light/script.js returns 405 with Allow: GET, HEAD", async () => {
    let called = false;
    const mockFetch = async () => {
      called = true;
      return new Response("should not run");
    };
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SCRIPT_PATH}`, {
      method: "POST"
    });
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(called, false);
    assert.strictEqual(res.status, 405);
    assert.strictEqual(res.headers.get("allow"), "GET, HEAD");
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
  });

  await test("GET /porch-light/script.js returns 502 when upstream fetch throws", async () => {
    const mockFetch = async () => {
      throw new Error("network down");
    };
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SCRIPT_PATH}`);
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(res.status, 502);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
    assert.strictEqual(await res.text(), "Bad Gateway");
  });

  await test("POST /porch-light/api/send forwards only safe headers and strips cookies/auth", async () => {
    let capturedUrl = null;
    let capturedInit = null;
    const mockFetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "umami_cookie=bad",
          "x-debug": "strip-me"
        }
      });
    };

    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SEND_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "TestAgent/1.0",
        "accept-language": "en-US,en;q=0.9",
        "x-umami-cache": "cache-token-123",
        cookie: "session=supersecret",
        authorization: "Bearer topsecret",
        "x-custom-pii": "do-not-forward"
      },
      body: JSON.stringify({ type: "event", payload: { name: "pageview" } })
    });
    const res = await handleRequest(req, {}, mockFetch);

    assert.strictEqual(capturedUrl, UMAMI_SEND_URL);
    assert.strictEqual(capturedInit.method, "POST");
    assert.strictEqual(capturedInit.headers.get("content-type"), "application/json");
    assert.strictEqual(capturedInit.headers.get("user-agent"), "TestAgent/1.0");
    assert.strictEqual(capturedInit.headers.get("accept-language"), "en-US,en;q=0.9");
    assert.strictEqual(capturedInit.headers.get("x-umami-cache"), "cache-token-123");
    assert.strictEqual(capturedInit.headers.get("cookie"), null);
    assert.strictEqual(capturedInit.headers.get("authorization"), null);
    assert.strictEqual(capturedInit.headers.get("x-custom-pii"), null);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("content-type"), "application/json");
    assert.strictEqual(res.headers.get("set-cookie"), null);
    assert.strictEqual(res.headers.get("x-debug"), null);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
    assert.deepStrictEqual(await res.json(), { ok: true });
  });

  await test("GET /porch-light/api/send returns 405 with Allow: POST", async () => {
    let called = false;
    const mockFetch = async () => {
      called = true;
      return new Response("no");
    };
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SEND_PATH}`, {
      method: "GET"
    });
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(called, false);
    assert.strictEqual(res.status, 405);
    assert.strictEqual(res.headers.get("allow"), "POST");
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
  });

  await test("POST /porch-light/api/send returns 502 when upstream fetch throws", async () => {
    const mockFetch = async () => {
      throw new Error("timeout");
    };
    const req = new Request(`https://yallternativeliving.com${ANALYTICS_SEND_PATH}`, {
      method: "POST",
      body: "{}"
    });
    const res = await handleRequest(req, {}, mockFetch);
    assert.strictEqual(res.status, 502);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(await res.text(), "Bad Gateway");
  });

  for (const path404 of ["/404", "/404.html"]) {
    await test(`GET ${path404} serves /404.html with HTTP 404 and security headers`, async () => {
      let requestedPath = null;
      let requestedMethod = null;
      const env = makeAssets(async (assetReq) => {
        requestedPath = new URL(assetReq.url).pathname;
        requestedMethod = assetReq.method;
        return new Response("<h1>Lost in the holler</h1>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      });
      const req = new Request(`https://yallternativeliving.com${path404}`, { method: "GET" });
      const res = await handleRequest(req, env);
      assert.strictEqual(requestedPath, "/404.html");
      assert.strictEqual(requestedMethod, "GET");
      assert.strictEqual(res.status, 404);
      assert.strictEqual(res.headers.get("x-frame-options"), "DENY");
      assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
      assert.strictEqual(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.strictEqual(res.headers.get("cache-control"), "no-store");
      assert.ok(res.headers.get("strict-transport-security").includes("max-age=63072000"));
      assert.strictEqual(await res.text(), "<h1>Lost in the holler</h1>");
    });
  }

  await test("HEAD /404.html serves status 404 with null body", async () => {
    let requestedMethod = null;
    const env = makeAssets(async (assetReq) => {
      requestedMethod = assetReq.method;
      return new Response("<h1>404</h1>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    });
    const req = new Request("https://yallternativeliving.com/404.html", { method: "HEAD" });
    const res = await handleRequest(req, env);
    assert.strictEqual(requestedMethod, "HEAD");
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.body, null);
  });

  await test("missing /products/* redirects 302 to /shop.html", async () => {
    const req = new Request("https://yallternativeliving.com/products/retired-salve.html");
    const res = await handleRequest(req, {});
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.get("location"), "/shop.html");
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(res.headers.get("x-content-type-options"), "nosniff");
  });

  await test("unknown path returns 404 via ASSETS /404.html", async () => {
    let requestedPath = null;
    const env = makeAssets(async (assetReq) => {
      requestedPath = new URL(assetReq.url).pathname;
      return new Response("missing page html", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    });
    const req = new Request("https://yallternativeliving.com/does-not-exist");
    const res = await handleRequest(req, env);
    assert.strictEqual(requestedPath, "/404.html");
    assert.strictEqual(res.status, 404);
    assert.strictEqual(await res.text(), "missing page html");
  });

  await test("fallback plain-text 404 when env.ASSETS.fetch throws", async () => {
    const env = makeAssets(async () => {
      throw new Error("ASSETS binding unavailable");
    });
    const req = new Request("https://yallternativeliving.com/missing");
    const res = await handleRequest(req, env);
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(res.headers.get("x-frame-options"), "DENY");
    assert.strictEqual(await res.text(), "Not Found");
  });

  await test("fallback plain-text 404 when env.ASSETS is absent (and HEAD body is null)", async () => {
    const getRes = await handleRequest(new Request("https://yallternativeliving.com/missing"), {});
    assert.strictEqual(getRes.status, 404);
    assert.strictEqual(await getRes.text(), "Not Found");

    const headRes = await handleRequest(
      new Request("https://yallternativeliving.com/404", { method: "HEAD" }),
      {}
    );
    assert.strictEqual(headRes.status, 404);
    assert.strictEqual(headRes.body, null);
  });

  console.log(`\nsite-worker.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

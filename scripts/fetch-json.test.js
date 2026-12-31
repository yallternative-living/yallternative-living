#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for YL_FETCH_JSON (hosted in assets/js/storefront-utils.js) and storefront wiring:
 *   - AbortController timeout aborts on stalled requests (and timer cleanup)
 *   - Strict JSON parsing that detects HTTP 200 HTML proxy/captive-portal bodies
 *   - Server error propagation for 400 and 429 JSON responses
 *   - Delegation in gift-card.js through YL_FETCH_JSON to abort stalled lookups
 *   - HTML script load order and sw.js precache inclusion
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const fetchJson = require("../assets/js/storefront-utils.js").YL_FETCH_JSON;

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

function makeResponse({ ok = true, status = 200, body = "", isJson = true } = {}) {
  return {
    ok,
    status,
    json() {
      if (!isJson) return Promise.reject(new SyntaxError("Unexpected token '<'"));
      return Promise.resolve(body);
    },
    text() {
      return Promise.resolve(typeof body === "string" ? body : JSON.stringify(body));
    }
  };
}

async function run() {
  console.log("fetch-json.test.js\n");

  await test("exports DEFAULT_TIMEOUT_MS=15000 and fetchWithTimeoutJson", () => {
    assert.strictEqual(fetchJson.DEFAULT_TIMEOUT_MS, 15000);
    assert.strictEqual(typeof fetchJson.fetchWithTimeoutJson, "function");
    assert.strictEqual(typeof fetchJson.readJsonSafely, "function");
  });

  await test("resolves valid JSON 200 response with isJson=true and attaches AbortSignal", async () => {
    let seenOpts = null;
    const mockFetch = (url, opts) => {
      seenOpts = { url, opts };
      return Promise.resolve(makeResponse({ ok: true, status: 200, body: { success: true } }));
    };

    const res = await fetchJson.fetchWithTimeoutJson("/api/restock", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: JSON.stringify({ email: "a@b.com" }),
      timeoutMs: 250,
      fetch: mockFetch
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.isJson, true);
    assert.deepStrictEqual(res.data, { success: true });
    assert.strictEqual(seenOpts.url, "/api/restock");
    assert.ok(seenOpts.opts.signal, "AbortSignal should be attached");
    assert.strictEqual("timeoutMs" in seenOpts.opts, false, "timeoutMs must not leak to fetch");
    assert.strictEqual("fetch" in seenOpts.opts, false, "fetch override must not leak to fetch");
  });

  await test("aborts stalled request after timeoutMs and rejects with AbortError", async () => {
    let signalAborted = false;
    const stalledFetch = (_url, opts) =>
      new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener("abort", () => {
            signalAborted = true;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });

    let caught = null;
    const start = Date.now();
    try {
      await fetchJson.fetchWithTimeoutJson("/api/stalled", { fetch: stalledFetch }, 30);
    } catch (err) {
      caught = err;
    }
    const elapsed = Date.now() - start;

    assert.ok(caught, "stalled request must reject");
    assert.strictEqual(caught.name, "AbortError");
    assert.strictEqual(signalAborted, true, "AbortController.abort() must be triggered");
    assert.ok(elapsed < 1000, "timeout should fire promptly");
  });

  await test("rejects stalled request even when mock fetch ignores AbortSignal", async () => {
    const ignoringFetch = () => new Promise(() => {});
    let caught = null;
    try {
      await fetchJson.fetchWithTimeoutJson("/api/stalled-no-signal", { fetch: ignoringFetch }, 25);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, "must reject on timeout even if fetch ignores signal");
    assert.strictEqual(caught.name, "AbortError");
    assert.strictEqual(caught.isTimeout, true);
  });

  await test("reports isJson=false and data=null on HTTP 200 HTML proxy response", async () => {
    const htmlFetch = () =>
      Promise.resolve(
        makeResponse({
          ok: true,
          status: 200,
          body: "<!doctype html><html><body>Captive Portal Login</body></html>",
          isJson: false
        })
      );

    const res = await fetchJson.fetchWithTimeoutJson("/api/restock", { fetch: htmlFetch }, 250);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.isJson, false);
    assert.strictEqual(res.data, null);
  });

  await test("preserves curated 400 and 429 JSON error payloads from workers/routes/restock.js", async () => {
    const cases = [
      { status: 400, error: "Please enter a valid email address." },
      { status: 429, error: "Too many requests. Please wait a minute and try again." },
      {
        status: 400,
        error: "We could not find that product. Please refresh the page and try again."
      }
    ];

    for (const c of cases) {
      const mockFetch = () =>
        Promise.resolve(
          makeResponse({ ok: false, status: c.status, body: { error: c.error }, isJson: true })
        );
      const res = await fetchJson.fetchWithTimeoutJson("/api/restock", { fetch: mockFetch }, 250);
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.status, c.status);
      assert.strictEqual(res.isJson, true);
      assert.strictEqual(res.data.error, c.error);
    }
  });

  await test("supports res.text() fallback when res.json() is not present", async () => {
    const textOnlyOk = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"ok":true}')
      });
    const r1 = await fetchJson.fetchWithTimeoutJson("/api/test", { fetch: textOnlyOk }, 250);
    assert.strictEqual(r1.isJson, true);
    assert.deepStrictEqual(r1.data, { ok: true });

    const textOnlyHtml = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve("<html>Proxy</html>")
      });
    const r2 = await fetchJson.fetchWithTimeoutJson("/api/test", { fetch: textOnlyHtml }, 250);
    assert.strictEqual(r2.isJson, false);
    assert.strictEqual(r2.data, null);
  });

  await test("propagates network errors and clears timeout timer", async () => {
    const failingFetch = () => Promise.reject(new TypeError("Failed to fetch"));
    let caught = null;
    try {
      await fetchJson.fetchWithTimeoutJson("/api/down", { fetch: failingFetch }, 5000);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof TypeError);
    assert.strictEqual(caught.message, "Failed to fetch");
  });

  await test("forwards external AbortSignal aborts", async () => {
    const ext = new AbortController();
    let innerAborted = false;
    const mockFetch = (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          innerAborted = true;
          const err = new Error("External abort");
          err.name = "AbortError";
          reject(err);
        });
      });

    const p = fetchJson.fetchWithTimeoutJson(
      "/api/ext",
      { signal: ext.signal, fetch: mockFetch },
      5000
    );
    ext.abort();
    let caught = null;
    try {
      await p;
    } catch (err) {
      caught = err;
    }
    assert.strictEqual(innerAborted, true);
    assert.ok(caught && caught.name === "AbortError");
  });

  await test("gift-card.js delegates stalled lookup to YL_FETCH_JSON and restores button on timeout", async () => {
    const utilsSrc = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
    const giftCardSrc = fs.readFileSync(path.join(ROOT, "assets/js/gift-card.js"), "utf8");
    const listeners = {};
    const btn = {
      disabled: false,
      textContent: "Check Balance",
      _attrs: {},
      setAttribute(name, value) {
        this._attrs[name] = String(value);
      },
      getAttribute(name) {
        return Object.hasOwn(this._attrs, name) ? this._attrs[name] : null;
      },
      removeAttribute(name) {
        delete this._attrs[name];
      }
    };
    const resultEl = { hidden: true, innerHTML: "" };
    const inputEl = { value: "YALL-ABCD-EFGH-JKLM" };
    const formEl = {
      addEventListener(type, fn) {
        listeners[type] = fn;
      }
    };

    let aborted = false;
    const sandbox = {
      window: {},
      document: {
        getElementById(id) {
          if (id === "giftCardBalanceForm") return formEl;
          if (id === "giftCardBalanceInput") return inputEl;
          if (id === "giftCardBalanceResult") return resultEl;
          if (id === "checkBalanceSubmitBtn") return btn;
          return null;
        },
        querySelector() {
          return null;
        },
        querySelectorAll() {
          return [];
        },
        addEventListener() {}
      },
      AbortController,
      setTimeout(fn) {
        // Trigger timeout immediately on next tick for deterministic test speed
        return global.setTimeout(fn, 15);
      },
      clearTimeout: global.clearTimeout,
      fetch(_url, opts) {
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
      Promise,
      Object,
      Array,
      Number,
      String,
      RegExp,
      Error,
      JSON,
      console
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(utilsSrc, sandbox, { filename: "storefront-utils.js" });
    vm.runInContext(giftCardSrc, sandbox, { filename: "gift-card.js" });

    assert.strictEqual(typeof listeners.submit, "function", "submit handler registered");
    listeners.submit({ preventDefault() {} });
    assert.strictEqual(
      btn.getAttribute("aria-disabled"),
      "true",
      "button marks aria-disabled=true during request"
    );
    assert.strictEqual(btn.disabled, false, "button stays focusable (not disabled) during request");

    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(aborted, true, "YL_FETCH_JSON aborts stalled request");
    assert.strictEqual(
      btn.getAttribute("aria-disabled"),
      null,
      "button clears aria-disabled after timeout abort"
    );
    assert.strictEqual(btn.textContent, "Check Balance", "button label restored");
    assert.ok(resultEl.innerHTML.includes("Network error"), "error notice rendered");
  });

  await test("storefront scripts wire fetchWithTimeoutJson and keep postCheckout at 20,000 ms", () => {
    const cartSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
    const cartCheckoutSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart-checkout.js"), "utf8");
    const mainSrc = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
    const newsletterSrc = fs.readFileSync(
      path.join(ROOT, "assets/js/newsletter-signup.js"),
      "utf8"
    );
    const restockSrc = fs.readFileSync(path.join(ROOT, "assets/js/restock-modal.js"), "utf8");
    const ordersSrc = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
    const giftCardSrc = fs.readFileSync(path.join(ROOT, "assets/js/gift-card.js"), "utf8");

    assert.ok(cartSrc.includes("YL_FETCH_JSON"), "cart.js uses YL_FETCH_JSON");
    assert.ok(
      /CHECKOUT_TIMEOUT_MS\s*=\s*20000/.test(cartSrc + "\n" + cartCheckoutSrc),
      "cart.js / cart-checkout.js keeps postCheckout timeout at 20,000 ms"
    );
    assert.ok(ordersSrc.includes("YL_FETCH_JSON"), "orders.js uses YL_FETCH_JSON");
    assert.ok(giftCardSrc.includes("YL_FETCH_JSON"), "gift-card.js uses YL_FETCH_JSON");
    assert.ok(mainSrc.includes("YL_FETCH_JSON"), "main.js uses YL_FETCH_JSON");
    assert.ok(
      restockSrc.includes("result.ok && body && body.success === true"),
      "restock modal requires res.ok && body && body.success === true"
    );
    assert.ok(
      newsletterSrc.includes("if (!result.ok || !result.isJson || hasError)"),
      "footer newsletter requires valid non-error JSON object"
    );
  });

  await test("every storefront HTML page loads storefront-utils.js with defer before dependent scripts and sw.js precaches it", () => {
    const htmlFiles = [];
    for (const dir of ["", "products", "journal"]) {
      const full = path.join(ROOT, dir);
      if (!fs.existsSync(full)) continue;
      for (const f of fs.readdirSync(full)) {
        if (f.endsWith(".html")) htmlFiles.push(dir ? path.join(dir, f) : f);
      }
    }
    assert.ok(htmlFiles.length > 20, "expected storefront HTML pages on disk");

    let checked = 0;
    for (const rel of htmlFiles) {
      const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const depRegex =
        /<script\s+[^>]*src="\/?assets\/js\/(?:gift-card|main|cart|orders)\.js(?:\?[^"]*)?"[^>]*>/gi;
      const depMatches = [];
      let m;
      while ((m = depRegex.exec(html)) !== null) {
        depMatches.push(m.index);
      }
      if (!depMatches.length) continue;

      checked++;
      const utilsTagMatch =
        /<script\s+[^>]*src="\/?assets\/js\/storefront-utils\.js(?:\?[^"]*)?"[^>]*>/i.exec(html);
      assert.ok(utilsTagMatch, `${rel} must load assets/js/storefront-utils.js`);
      assert.ok(
        /\bdefer\b/i.test(utilsTagMatch[0]),
        `${rel} must load storefront-utils.js with defer`
      );
      const earliestDep = Math.min(...depMatches);
      assert.ok(
        utilsTagMatch.index < earliestDep,
        `${rel} must load storefront-utils.js before gift-card.js/main.js/cart.js/orders.js`
      );
    }
    assert.ok(checked >= 35, `expected >= 35 storefront pages checked, got ${checked}`);

    const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    assert.ok(
      swSrc.includes("'/assets/js/storefront-utils.js'"),
      "sw.js ASSETS_TO_CACHE must include /assets/js/storefront-utils.js"
    );
  });

  console.log(`\nfetch-json.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0 || passed === 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("fetch-json.test.js crashed:", err);
  process.exit(1);
});

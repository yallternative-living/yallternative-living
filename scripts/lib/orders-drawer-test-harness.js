/**
 * @fileoverview Shared happy-dom + VM test harness for orders drawer unit tests.
 *
 * Centralizes the test runner, microtask/deferred helpers, orders.html happy-dom
 * Window + vm.runInNewContext sandbox, DOM/i18n helpers, ARIA error helpers,
 * order badge mocks, and request recording for:
 *   - scripts/orders-change-request.test.js
 *   - scripts/orders-claim-drawer.test.js
 *   - scripts/orders-gift-cards.test.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_ORDERS_URL = "https://yallternativeliving.com/orders.html";

const sourceCache = new Map();

function loadScriptSource(scriptPath) {
  const fullPath = path.isAbsolute(scriptPath) ? scriptPath : path.join(ROOT, scriptPath);
  if (!sourceCache.has(fullPath)) {
    sourceCache.set(fullPath, fs.readFileSync(fullPath, "utf8"));
  }
  return sourceCache.get(fullPath);
}

/**
 * Creates a minimal async test runner with pass/fail counters and exit helper.
 */
function createTestRunner(suiteName) {
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${name}: ${err && err.stack ? err.stack : err}`);
    }
  }

  function getCounts() {
    return { passed, failed };
  }

  function finish() {
    console.log(`\n${suiteName}: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }

  return { test, getCounts, finish };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tr(_key, vars, fallback) {
  let out = String(fallback || "");
  if (vars && typeof vars === "object") {
    Object.keys(vars).forEach((k) => {
      out = out.replace(new RegExp("\\{" + k + "\\}", "g"), String(vars[k]));
    });
  }
  return out;
}

function showErr(errorBox, msg, errOpts) {
  errorBox.textContent = msg;
  errorBox.hidden = false;
  const targets = errOpts && errOpts.invalidTargets;
  const list = targets ? (targets.length !== undefined ? Array.from(targets) : [targets]) : [];
  list.forEach((t) => {
    if (t && typeof t.setAttribute === "function") {
      t.setAttribute("aria-invalid", "true");
      t.setAttribute("aria-describedby", errorBox.id);
    }
  });
}

function clearErr(errorBox) {
  errorBox.textContent = "";
  errorBox.hidden = true;
}

function clearFieldErr(inputs) {
  const list = inputs ? (inputs.length !== undefined ? Array.from(inputs) : [inputs]) : [];
  list.forEach((t) => {
    if (t && typeof t.removeAttribute === "function") {
      t.removeAttribute("aria-invalid");
      t.removeAttribute("aria-describedby");
    }
  });
}

function shortOrderRef(id) {
  return String(id || "")
    .slice(-6)
    .toUpperCase();
}

function createBadgeRecorder() {
  const calls = [];
  function paintClaimBadges(wrap, claims, changeRequests) {
    calls.push({
      wrap,
      claims: claims ? claims.slice() : [],
      changeRequests: changeRequests ? changeRequests.slice() : []
    });
  }
  return { calls, paintClaimBadges };
}

/**
 * Loads a browser script into an isolated happy-dom Window at orders.html
 * using vm.runInNewContext, returning DOM helpers, a request recorder, and
 * cleanup() to close the Window.
 */
function createOrdersVmHarness(options = {}) {
  const {
    scriptPath,
    url = DEFAULT_ORDERS_URL,
    sandboxGlobals = {},
    parseJsonBody = true,
    onRequest,
    defaultResponse = { status: 200, data: { ok: true } }
  } = options;

  if (!scriptPath) {
    throw new Error("createOrdersVmHarness requires a scriptPath option");
  }

  const src = loadScriptSource(scriptPath);
  const win = new Window({ url });
  const doc = win.document;
  const requests = [];

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  const sandbox = {
    window: win,
    document: doc,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    ...sandboxGlobals
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: scriptPath });

  function request(reqUrl, reqOpts) {
    const entry = {
      url: reqUrl,
      method: reqOpts.method,
      headers: reqOpts.headers,
      body: parseJsonBody ? JSON.parse(reqOpts.body) : reqOpts.body
    };
    requests.push(entry);
    if (typeof onRequest === "function") {
      return onRequest(entry, requests.length);
    }
    return Promise.resolve(structuredClone(defaultResponse));
  }

  function cleanup() {
    win.close();
  }

  return {
    win,
    doc,
    el,
    tr,
    requests,
    request,
    cleanup
  };
}

module.exports = {
  DEFAULT_ORDERS_URL,
  createTestRunner,
  flushMicrotasks,
  deferred,
  tr,
  showErr,
  clearErr,
  clearFieldErr,
  shortOrderRef,
  createBadgeRecorder,
  createOrdersVmHarness
};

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

function createDrawerHelpers({
  doc,
  el,
  tr: translate = tr,
  request,
  token,
  shortOrderRef: formatRef = shortOrderRef,
  placedOn = () => ""
}) {
  const isFn = (x) => typeof x === "function";
  const isOpen = (d) => !!(d && (d.open || d.hasAttribute?.("open")));
  const mkBtn = (cls, text, onClick, type) => {
    const b = el("button", cls, text);
    b.type = type || "button";
    if (onClick) b.addEventListener("click", onClick);
    return b;
  };
  return {
    isOpen,
    open(d) {
      if (d && !d.open) {
        if (isFn(d.showModal)) d.showModal();
        else d.setAttribute("open", "");
      }
    },
    close(d) {
      if (d) {
        if (isFn(d.close) && d.open) d.close();
        else d.removeAttribute("open");
      }
    },
    restoreFocus(s) {
      if (!s) return;
      const t = s.triggerBtn;
      if (t && !t.disabled && isFn(t.focus)) {
        t.focus();
        return;
      }
      let f = s.badgesWrap;
      if (!f || f.hidden) f = s.card || t?.closest?.(".orders-card, .order-status-result");
      if (f && isFn(f.focus)) {
        if (!f.hasAttribute("tabindex")) f.setAttribute("tabindex", "-1");
        f.focus();
      }
    },
    subtitle(o) {
      const r = formatRef(o?.sessionId);
      const w = placedOn(o?.placedAt);
      return (
        (r ? translate("orders.orderNumber", { ref: r }, "Order #" + r) : "Order") +
        (w ? " · " + translate("orders.placedOn", { date: w }, "Placed " + w) : "")
      );
    },
    shell(p, t, cl, sl, oc, ox) {
      const d = el("dialog", "orders-claim-dialog");
      const hd = el("div", "orders-claim-header");
      const tw = el("div", "");
      const h2 = el("h2", "", t);
      const sb = el("p", "orders-claim-subtitle", "");
      const cb = mkBtn("orders-claim-close", "×", oc);
      const bd = el("div", "orders-claim-body");
      const fm = el("form", "orders-claim-form");
      const er = el("div", "field-error", "");
      const ac = el("div", "orders-claim-actions");
      const su = mkBtn("btn btn-primary", sl, null, "submit");
      const cn = mkBtn("btn btn-outline", translate("orders.claimCancel", null, "Cancel"), oc);
      const ok = el("div", "orders-claim-success");
      d.id = p + "Dialog";
      d.setAttribute("aria-labelledby", p + "Title");
      d.setAttribute("aria-modal", "true");
      h2.id = p + "Title";
      sb.id = p + "Subtitle";
      tw.append(h2, sb);
      cb.id = p + "CloseBtn";
      cb.setAttribute("aria-label", cl);
      hd.append(tw, cb);
      d.append(hd);
      fm.id = p + "Form";
      fm.setAttribute("novalidate", "");
      er.id = p + "Error";
      er.setAttribute("role", "alert");
      er.hidden = true;
      su.id = p + "SubmitBtn";
      ac.append(su, cn);
      ok.id = p + "Success";
      ok.setAttribute("role", "status");
      ok.hidden = true;
      return {
        dlg: d,
        form: fm,
        errorBox: er,
        submitBtn: su,
        successBox: ok,
        mount() {
          fm.append(er, ac);
          bd.append(fm, ok);
          d.append(bd);
          doc.body.append(d);
          if (ox) d.addEventListener("cancel", ox);
          return d;
        }
      };
    },
    renderSuccess(b, f, h, r, d, o) {
      f.hidden = true;
      b.textContent = "";
      const a = el("div", "orders-claim-actions");
      a.append(mkBtn("btn btn-primary", translate("orders.claimDone", null, "Done"), o));
      b.append(
        el("p", "", h),
        el("p", "orders-claim-success-ref", String(r)),
        el("p", "muted", d),
        a
      );
      b.hidden = false;
      b.setAttribute("tabindex", "-1");
      if (isFn(b.focus)) b.focus();
    },
    post(u, b, j) {
      const h = { Accept: "application/json" };
      if (j) h["Content-Type"] = "application/json";
      const tok = typeof token === "function" ? token() : "";
      if (tok) h.Authorization = "Bearer " + tok;
      return request(u, { method: "POST", headers: h, body: j ? JSON.stringify(b) : b });
    },
    flight() {
      const m = Object.create(null);
      return {
        pending(i) {
          return !!(i && m[i]);
        },
        start(i) {
          if (i) m[i] = true;
        },
        finish(k, d, a, e) {
          if (k) delete m[k];
          return isOpen(d) && !!a && (a === e || (!!k && String(a.order?.sessionId || "") === k));
        }
      };
    }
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
  createDrawerHelpers,
  createOrdersVmHarness
};

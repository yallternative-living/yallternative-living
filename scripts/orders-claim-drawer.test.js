/**
 * @fileoverview Adversarial unit tests for assets/js/orders-claim-drawer.js.
 * Uses static inline fixtures and a local happy-dom harness (zero reads of live
 * assets/data/ catalog files).
 *
 * Covers:
 *   - item selection validation and empty-items disabled state
 *   - photo validation for damaged claims and photo picker errors
 *   - duplicate Enter / repeat submit guards while a claim is in flight
 *   - reopen reset of submitBtn.textContent and submitBtn.disabled
 *   - cross-order photoCount and badgesWrap isolation and dialog protection
 *
 * Run: node scripts/orders-claim-drawer.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders-claim-drawer.js"), "utf8");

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

function createHarness(opts = {}) {
  const win = new Window({ url: "https://yallternativeliving.com/orders.html" });
  const doc = win.document;
  const requests = [];
  const calls = {
    paintClaimBadges: []
  };

  let tokenValue = opts.token !== undefined ? opts.token : "v1.static-claim-token.sig";

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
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

  function clearClaimErrs(itemsList, photoInput) {
    if (itemsList) {
      clearFieldErr(itemsList.querySelectorAll('input[type="checkbox"]'));
    }
    if (photoInput) clearFieldErr(photoInput);
  }

  function validateClaimPhotos(files, claimType) {
    const list = Array.isArray(files) ? files : [];
    if ((claimType === "damaged" || claimType === "wrong_item") && list.length === 0) {
      return "Please attach at least one photo for damaged or wrong items.";
    }
    if (list.length > 3) {
      return "You can attach up to 3 photos.";
    }
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    for (const f of list) {
      if (!allowed.has(String((f && f.type) || ""))) {
        return "Photos must be JPEG, PNG, or WebP.";
      }
      if (Number(f.size) > 4 * 1024 * 1024) {
        return "Each photo must be 4 MB or smaller.";
      }
    }
    return null;
  }

  function collectItems(itemsList) {
    const selected = [];
    const rows = Array.from(itemsList.querySelectorAll(".orders-claim-item-row"));
    for (const row of rows) {
      const cb = row.querySelector('input[type="checkbox"]');
      if (!cb || !cb.checked) continue;
      const qtySel = row.querySelector("select");
      selected.push({
        name: row.getAttribute("data-item-name") || "Item",
        productId: row.getAttribute("data-product-id") || "",
        variant: row.getAttribute("data-variant") || "",
        quantity: Number((qtySel && qtySel.value) || 1)
      });
    }
    return selected;
  }

  class FakeFormData {
    constructor() {
      this.entries = [];
    }
    append(k, v) {
      this.entries.push([k, v]);
    }
    getAll(k) {
      return this.entries.filter(([key]) => key === k).map(([, v]) => v);
    }
    get(k) {
      const found = this.entries.find(([key]) => key === k);
      return found ? found[1] : null;
    }
  }

  const sandbox = {
    window: win,
    document: doc,
    FormData: FakeFormData,
    console,
    setTimeout,
    clearTimeout,
    Promise
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: "assets/js/orders-claim-drawer.js" });

  const mod = win.YL_ORDERS_CLAIM_DRAWER.create({
    el,
    tr,
    request(url, reqOpts) {
      const entry = { url, method: reqOpts.method, headers: reqOpts.headers, body: reqOpts.body };
      requests.push(entry);
      if (typeof opts.onRequest === "function") {
        return opts.onRequest(entry, requests.length);
      }
      return Promise.resolve({
        status: 200,
        data: { ok: true, reference: "YL-RC-STATIC-1", emailed: true }
      });
    },
    token: () => tokenValue,
    placedOn: () => "Jan 10, 2026",
    showErr,
    clearErr,
    clearClaimErrs,
    clearFieldErr,
    photoStatus(container) {
      let region = doc.getElementById("ordersClaimPhotoStatus");
      if (!region && container) {
        region = el("p", "sr-only", "");
        region.id = "ordersClaimPhotoStatus";
        container.appendChild(region);
      }
      return region;
    },
    photoLabel(labelEl, claimType) {
      if (labelEl) {
        labelEl.textContent =
          claimType === "exchange" ? "Photos (optional, up to 3)" : "Photos (required, up to 3)";
      }
    },
    renderPhotos(photoList, state) {
      while (photoList.firstChild) photoList.removeChild(photoList.firstChild);
      photoList.hidden = !state.files.length;
      state.files.forEach((f) => {
        photoList.appendChild(el("li", "", f.name || "photo.jpg"));
      });
    },
    collectItems,
    a11y: () => null,
    api: {
      shortOrderRef: (id) =>
        String(id || "")
          .slice(-6)
          .toUpperCase(),
      validateClaimPhotos,
      paintClaimBadges(wrap, claims, changeRequests) {
        calls.paintClaimBadges.push({
          wrap,
          claims: claims ? claims.slice() : [],
          changeRequests: changeRequests ? changeRequests.slice() : []
        });
      }
    }
  });

  function makeOrderDom(sessionId, items) {
    const badgesWrap = el("div", "orders-badges");
    const triggerBtn = el("button", "orders-claim-btn", "Report issue");
    doc.body.appendChild(badgesWrap);
    doc.body.appendChild(triggerBtn);
    const order = {
      sessionId,
      placedAt: 1768046400,
      status: "delivered",
      items:
        items !== undefined
          ? items
          : [
              {
                name: "Moonlight Salve",
                productId: "moonlight-salve",
                variant: "2 oz",
                quantity: 2
              },
              { name: "Cedar Soak", productId: "cedar-soak", variant: "", quantity: 1 }
            ],
      claims: [],
      changeRequests: []
    };
    return { order, badgesWrap, triggerBtn };
  }

  function attachFiles(files) {
    const photoInput = doc.getElementById("ordersClaimPhotos");
    Object.defineProperty(photoInput, "files", {
      configurable: true,
      value: files
    });
    photoInput.dispatchEvent(new win.Event("change", { bubbles: true }));
  }

  function dispatchSubmit() {
    const form = doc.getElementById("ordersClaimForm");
    form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  }

  return {
    win,
    doc,
    mod,
    requests,
    calls,
    makeOrderDom,
    attachFiles,
    dispatchSubmit,
    cleanup() {
      win.close();
    }
  };
}

async function main() {
  console.log("Running orders-claim-drawer.test.js...\n");

  await test("validates item selection and photo requirements before submitting claim", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_claim_validate");
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);

      const errorBox = h.doc.getElementById("ordersClaimError");
      const itemsList = h.doc.getElementById("ordersClaimItems");
      const photoInput = h.doc.getElementById("ordersClaimPhotos");

      // Multi-item order starts with checkboxes unchecked -> submit rejected
      h.dispatchSubmit();
      assert.strictEqual(errorBox.hidden, false);
      assert.match(errorBox.textContent, /select at least one item/i);
      assert.strictEqual(h.requests.length, 0);

      // Check first item, still missing required photo for damaged claim
      const firstCheckbox = itemsList.querySelector('input[type="checkbox"]');
      firstCheckbox.checked = true;
      firstCheckbox.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(errorBox.hidden, true);

      h.dispatchSubmit();
      assert.strictEqual(errorBox.hidden, false);
      assert.match(errorBox.textContent, /at least one photo/i);
      assert.strictEqual(photoInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // Reject invalid MIME type on photo input
      h.attachFiles([{ name: "bad.gif", type: "image/gif", size: 1024 }]);
      assert.strictEqual(errorBox.hidden, false);
      assert.match(errorBox.textContent, /JPEG, PNG, or WebP/i);

      // Attach valid photo and submit
      h.attachFiles([{ name: "broken-jar.jpg", type: "image/jpeg", size: 2048 }]);
      h.dispatchSubmit();
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].url, "/api/orders/claims");
      assert.strictEqual(h.requests[0].body.get("session_id"), "cs_claim_validate");
      assert.strictEqual(h.requests[0].body.get("claim_type"), "damaged");
      assert.strictEqual(h.requests[0].body.getAll("photos").length, 1);
      assert.strictEqual(h.doc.getElementById("ordersClaimSuccess").hidden, false);
    } finally {
      h.cleanup();
    }
  });

  await test("duplicate submit events (double Enter) while claim is in flight send only one API call", async () => {
    const req1 = deferred();
    const h = createHarness({ onRequest: () => req1.promise });
    try {
      const orderA = h.makeOrderDom("cs_claim_dup", [
        { name: "Moonlight Salve", productId: "moonlight-salve", variant: "", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      h.attachFiles([{ name: "photo1.png", type: "image/png", size: 1024 }]);

      h.dispatchSubmit();
      const submitBtn = h.doc.getElementById("ordersClaimSubmitBtn");
      assert.strictEqual(submitBtn.disabled, true);

      // Repeat Enter / submit while request is active must be ignored
      h.dispatchSubmit();
      h.dispatchSubmit();
      assert.strictEqual(
        h.requests.length,
        1,
        `Expected 1 network request on repeat submit, got ${h.requests.length}`
      );

      req1.resolve({
        status: 200,
        data: { ok: true, reference: "YL-RC-DUP-1", emailed: true }
      });
      await flushMicrotasks();
      assert.strictEqual(submitBtn.disabled, false);
      assert.strictEqual(submitBtn.textContent, "Submit claim");
    } finally {
      h.cleanup();
    }
  });

  await test("reopening claim drawer for second order resets submit label and isolates photoCount, badgesWrap, and dialog state", async () => {
    const req1 = deferred();
    const req2 = deferred();
    const h = createHarness({
      onRequest: (_entry, count) => (count === 1 ? req1.promise : req2.promise)
    });
    try {
      const order1 = h.makeOrderDom("cs_claim_first", [
        { name: "Moonlight Salve", productId: "moonlight-salve", variant: "", quantity: 1 }
      ]);
      const order2 = h.makeOrderDom("cs_claim_second", [
        { name: "Cedar Soak", productId: "cedar-soak", variant: "", quantity: 1 }
      ]);

      // Open Order 1, attach 2 photos, submit
      h.mod.openClaimDrawer(order1.order, order1.badgesWrap, order1.triggerBtn);
      h.attachFiles([
        { name: "p1.jpg", type: "image/jpeg", size: 1000 },
        { name: "p2.jpg", type: "image/jpeg", size: 1000 }
      ]);
      h.dispatchSubmit();

      const submitBtn = h.doc.getElementById("ordersClaimSubmitBtn");
      assert.strictEqual(submitBtn.disabled, true);
      assert.match(submitBtn.textContent, /Submitting/i);

      // Close drawer during slow request and open Order 2 (0 photos attached)
      h.mod.closeClaimDrawer();
      h.mod.openClaimDrawer(order2.order, order2.badgesWrap, order2.triggerBtn);

      assert.strictEqual(submitBtn.disabled, false, "submitBtn.disabled must be false for Order 2");
      assert.strictEqual(
        submitBtn.textContent,
        "Submit claim",
        "submitBtn.textContent must reset to 'Submit claim' on reopen"
      );

      // Order 2 can submit concurrently while Order 1 is still in flight
      h.attachFiles([{ name: "p3.jpg", type: "image/jpeg", size: 900 }]);
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 2, "Order 2 should submit independently of Order 1");

      // Order 1's response arrives without a server-provided `claim` object,
      // forcing the client fallback that uses snapshotted photoCount.
      req1.resolve({
        status: 200,
        data: { ok: true, reference: "YL-RC-FIRST-77", emailed: true }
      });
      await flushMicrotasks();

      assert.strictEqual(order1.order.claims.length, 1);
      assert.strictEqual(
        order1.order.claims[0].photoCount,
        2,
        `Order 1 claim must record snapshotted photoCount 2, got ${order1.order.claims[0].photoCount}`
      );
      assert.strictEqual(order2.order.claims.length, 0);
      assert.strictEqual(h.calls.paintClaimBadges.length, 1);
      assert.strictEqual(
        h.calls.paintClaimBadges[0].wrap,
        order1.badgesWrap,
        "Order 1 response must paint Order 1 badgesWrap, not Order 2"
      );

      // Order 2's open dialog must remain untouched and still in submitting state
      assert.strictEqual(
        h.doc.getElementById("ordersClaimForm").hidden,
        false,
        "Order 2 form must remain visible when Order 1 settles"
      );
      assert.strictEqual(
        h.doc.getElementById("ordersClaimSuccess").hidden,
        true,
        "Order 2 dialog must not show Order 1's success panel"
      );
      assert.strictEqual(
        submitBtn.disabled,
        true,
        "Order 2 submitBtn stays disabled until req2 settles"
      );

      // Now Order 2 settles cleanly with its own snapshotted photoCount (1)
      req2.resolve({
        status: 200,
        data: { ok: true, reference: "YL-RC-SECOND-88", emailed: false }
      });
      await flushMicrotasks();

      assert.strictEqual(order2.order.claims.length, 1);
      assert.strictEqual(order2.order.claims[0].photoCount, 1);
      assert.strictEqual(h.doc.getElementById("ordersClaimSuccess").hidden, false);

      // Also verify empty-items order disables submitBtn with default label
      h.mod.closeClaimDrawer();
      const emptyOrder = h.makeOrderDom("cs_claim_empty", []);
      h.mod.openClaimDrawer(emptyOrder.order, emptyOrder.badgesWrap, emptyOrder.triggerBtn);
      assert.strictEqual(submitBtn.disabled, true);
      assert.strictEqual(submitBtn.textContent, "Submit claim");
    } finally {
      h.cleanup();
    }
  });

  await test("stale non-200 error and network rejection do not leak into newly opened order dialog", async () => {
    const req1 = deferred();
    const req2 = deferred();
    const h = createHarness({
      onRequest: (_entry, count) => (count === 1 ? req1.promise : req2.promise)
    });
    try {
      const order1 = h.makeOrderDom("cs_claim_err_1", [
        { name: "Balm", productId: "balm", variant: "", quantity: 1 }
      ]);
      const order2 = h.makeOrderDom("cs_claim_err_2", [
        { name: "Soak", productId: "soak", variant: "", quantity: 1 }
      ]);
      const order3 = h.makeOrderDom("cs_claim_err_3", [
        { name: "Scrub", productId: "scrub", variant: "", quantity: 1 }
      ]);

      h.mod.openClaimDrawer(order1.order, order1.badgesWrap, order1.triggerBtn);
      h.attachFiles([{ name: "e1.png", type: "image/png", size: 500 }]);
      h.dispatchSubmit();
      h.mod.closeClaimDrawer();

      h.mod.openClaimDrawer(order2.order, order2.badgesWrap, order2.triggerBtn);
      req1.resolve({ status: 400, data: { error: "Order 1 validation failure" } });
      await flushMicrotasks();
      assert.strictEqual(
        h.doc.getElementById("ordersClaimError").hidden,
        true,
        "Order 1 non-200 error must not show in Order 2's dialog"
      );

      h.attachFiles([{ name: "e2.png", type: "image/png", size: 500 }]);
      h.dispatchSubmit();
      h.mod.closeClaimDrawer();

      h.mod.openClaimDrawer(order3.order, order3.badgesWrap, order3.triggerBtn);
      req2.reject(new Error("Network offline"));
      await flushMicrotasks();
      assert.strictEqual(
        h.doc.getElementById("ordersClaimError").hidden,
        true,
        "Order 2 network rejection must not show in Order 3's dialog"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("closing and reopening the same order while claim is in flight blocks duplicate POST and closed settle never focuses dialog", async () => {
    const req1 = deferred();
    const req2 = deferred();
    const h = createHarness({
      onRequest: (_entry, count) => (count === 1 ? req1.promise : req2.promise)
    });
    try {
      const orderA = h.makeOrderDom("cs_claim_same_order", [
        { name: "Salve", productId: "salve", variant: "", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      h.attachFiles([{ name: "same.png", type: "image/png", size: 700 }]);
      h.dispatchSubmit();
      const submitBtn = h.doc.getElementById("ordersClaimSubmitBtn");
      assert.strictEqual(h.requests.length, 1);

      // Close and reopen SAME order while req1 is pending
      h.mod.closeClaimDrawer();
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      assert.strictEqual(submitBtn.disabled, true);
      assert.match(submitBtn.textContent, /Submitting/i);
      h.attachFiles([{ name: "same2.png", type: "image/png", size: 700 }]);
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 1, "No duplicate claim POST for same order");

      req1.resolve({ status: 200, data: { ok: true, reference: "YL-RC-SAME-1", emailed: true } });
      await flushMicrotasks();
      assert.strictEqual(submitBtn.disabled, false);
      assert.strictEqual(h.doc.getElementById("ordersClaimSuccess").hidden, false);

      // Verify closing dialog before settle updates order without focusing closed success box
      const orderB = h.makeOrderDom("cs_claim_closed_settle", [
        { name: "Salve", productId: "salve", variant: "", quantity: 1 }
      ]);
      h.mod.closeClaimDrawer();
      h.mod.openClaimDrawer(orderB.order, orderB.badgesWrap, orderB.triggerBtn);
      h.attachFiles([{ name: "closed.png", type: "image/png", size: 700 }]);
      h.dispatchSubmit();
      h.mod.closeClaimDrawer();

      const successBox = h.doc.getElementById("ordersClaimSuccess");
      let focused = false;
      successBox.focus = () => {
        focused = true;
      };
      req2.resolve({
        status: 200,
        data: { ok: true, reference: "YL-RC-CLOSED-2", emailed: false }
      });
      await flushMicrotasks();

      assert.strictEqual(orderB.order.claims.length, 1);
      assert.strictEqual(successBox.hidden, true);
      assert.strictEqual(focused, false);
    } finally {
      h.cleanup();
    }
  });

  console.log(`\norders-claim-drawer.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

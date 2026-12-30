/**
 * @fileoverview Adversarial unit tests for assets/js/orders-change-request.js.
 * Uses static inline fixtures and a local happy-dom harness (zero reads of live
 * assets/data/ catalog files).
 *
 * Covers:
 *   - validateTransferAttendeeDetailed (missing name, invalid email, valid input)
 *   - transfer_seat payload building
 *   - duplicate Enter / repeat submit guards while a request is in flight
 *   - reopen reset of submitBtn.disabled and submitBtn.textContent
 *   - cross-order async callback isolation (201 success, 409 conflict, network error)
 *
 * Run: node scripts/orders-change-request.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders-change-request.js"), "utf8");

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
    paintClaimBadges: [],
    refreshGC: [],
    markHold: []
  };

  let tokenValue = opts.token !== undefined ? opts.token : "v1.static-test-token.sig";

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

  function getChangeActionMeta(order) {
    const delivery = String((order && order.delivery) || "").toLowerCase();
    const actions = Array.isArray(order && order.allowedChangeActions)
      ? order.allowedChangeActions
      : delivery === "workshop"
        ? ["transfer_seat", "cancel_order"]
        : ["cancel_order", "edit_address"];
    const hasTransfer = actions.indexOf("transfer_seat") !== -1;
    const isWorkshop = delivery === "workshop" || hasTransfer;
    const transferOnly =
      hasTransfer &&
      actions.indexOf("cancel_order") === -1 &&
      actions.indexOf("edit_address") === -1;
    const editAddressOnly =
      actions.indexOf("edit_address") !== -1 &&
      actions.indexOf("cancel_order") === -1 &&
      !hasTransfer;
    const cancelOnly = actions.length === 1 && actions[0] === "cancel_order";
    return {
      actions,
      eligible: actions.length > 0,
      isWorkshop,
      hasTransfer,
      transferOnly,
      editAddressOnly,
      cancelOnly,
      dialogTitle: isWorkshop ? "Manage workshop seat" : "Cancel order or update shipping address"
    };
  }

  const sandbox = {
    window: win,
    document: doc,
    console,
    setTimeout,
    clearTimeout,
    Promise
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: "assets/js/orders-change-request.js" });

  const mod = win.YL_ORDERS_CHANGE_REQUEST.create({
    el,
    tr,
    request(url, reqOpts) {
      const entry = {
        url,
        method: reqOpts.method,
        headers: reqOpts.headers,
        body: JSON.parse(reqOpts.body)
      };
      requests.push(entry);
      if (typeof opts.onRequest === "function") {
        return opts.onRequest(entry, requests.length);
      }
      return Promise.resolve({
        status: 201,
        data: { ok: true, reference: "YL-CR-STATIC-1", emailed: true }
      });
    },
    token: () => tokenValue,
    placedOn: () => "Jan 15, 2026",
    refreshGC(card, order) {
      calls.refreshGC.push({ card, order });
    },
    markHold(triggerBtn, reference, shortRef) {
      calls.markHold.push({ triggerBtn, reference, shortRef });
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = `Hold active (${reference})`;
      }
    },
    addrErr(addr) {
      if (!addr.line1) return { field: "line1", message: "Street address is required." };
      return null;
    },
    showErr,
    clearErr,
    clearFieldErr,
    api: {
      shortOrderRef: (id) =>
        String(id || "")
          .slice(-6)
          .toUpperCase(),
      paintClaimBadges(wrap, claims, changeRequests) {
        calls.paintClaimBadges.push({
          wrap,
          claims: claims ? claims.slice() : [],
          changeRequests: changeRequests ? changeRequests.slice() : []
        });
      },
      getChangeActionMeta
    }
  });

  function makeOrderDom(sessionId, extra = {}) {
    const card = el("article", "orders-card");
    card.dataset.sessionId = sessionId;
    const badgesWrap = el("div", "orders-badges");
    const triggerBtn = el("button", "orders-change-btn", "Manage order");
    card.appendChild(badgesWrap);
    card.appendChild(triggerBtn);
    doc.body.appendChild(card);
    const order = Object.assign(
      {
        sessionId,
        placedAt: 1768478400,
        status: "processing",
        delivery: "shipping",
        claims: [],
        changeRequests: []
      },
      extra
    );
    return { order, card, badgesWrap, triggerBtn };
  }

  function dispatchSubmit() {
    const form = doc.getElementById("ordersChangeForm");
    form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  }

  return {
    win,
    doc,
    mod,
    requests,
    calls,
    makeOrderDom,
    dispatchSubmit,
    setToken(next) {
      tokenValue = next;
    },
    cleanup() {
      win.close();
    }
  };
}

async function main() {
  console.log("Running orders-change-request.test.js...\n");

  await test("validateTransferAttendeeDetailed rejects missing name and invalid email, then submits valid transfer_seat payload", async () => {
    const h = createHarness();
    try {
      const workshop = h.makeOrderDom("cs_workshop_001", {
        delivery: "workshop",
        allowedChangeActions: ["transfer_seat", "cancel_order"]
      });

      h.mod.openChangeRequestDrawer(
        workshop.order,
        workshop.badgesWrap,
        workshop.triggerBtn,
        workshop.card
      );

      const typeSelect = h.doc.getElementById("ordersChangeType");
      const nameInput = h.doc.getElementById("ordersChangeAttendeeName");
      const emailInput = h.doc.getElementById("ordersChangeAttendeeEmail");
      const notesInput = h.doc.getElementById("ordersChangeNotes");
      const errorBox = h.doc.getElementById("ordersChangeError");

      assert.strictEqual(typeSelect.value, "transfer_seat");
      assert.strictEqual(h.doc.getElementById("ordersChangeTransferFields").hidden, false);

      // 1. Missing attendee name
      nameInput.value = "   ";
      emailInput.value = "sam@example.com";
      h.dispatchSubmit();
      assert.strictEqual(errorBox.hidden, false);
      assert.match(errorBox.textContent, /attendee's name/i);
      assert.strictEqual(nameInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // 2. Invalid attendee email
      nameInput.value = "Sam Rivera";
      emailInput.value = "not-a-valid-email";
      h.dispatchSubmit();
      assert.strictEqual(errorBox.hidden, false);
      assert.match(errorBox.textContent, /valid email/i);
      assert.strictEqual(emailInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // 3. Valid attendee submits transfer_seat payload
      emailInput.value = "  sam.rivera@example.com  ";
      notesInput.value = "  Friend taking my spot  ";
      h.dispatchSubmit();
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].url, "/api/orders/change-request");
      assert.strictEqual(h.requests[0].headers.Authorization, "Bearer v1.static-test-token.sig");
      assert.deepStrictEqual(h.requests[0].body, {
        session_id: "cs_workshop_001",
        request_type: "transfer_seat",
        notes: "Friend taking my spot",
        attendee_name: "Sam Rivera",
        attendee_email: "sam.rivera@example.com"
      });
      assert.strictEqual(h.doc.getElementById("ordersChangeSuccess").hidden, false);
      assert.strictEqual(h.doc.getElementById("ordersChangeForm").hidden, true);
    } finally {
      h.cleanup();
    }
  });

  await test("duplicate submit events (double Enter) while request is in flight send only one API call", async () => {
    const req1 = deferred();
    const h = createHarness({
      onRequest: () => req1.promise
    });
    try {
      const orderA = h.makeOrderDom("cs_order_dup_01");
      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );

      h.dispatchSubmit();
      const submitBtn = h.doc.getElementById("ordersChangeSubmitBtn");
      assert.strictEqual(submitBtn.disabled, true);

      // Second Enter / submit while in flight must be ignored
      h.dispatchSubmit();
      h.dispatchSubmit();
      assert.strictEqual(
        h.requests.length,
        1,
        `Expected 1 network request on repeat submit, got ${h.requests.length}`
      );

      req1.resolve({
        status: 201,
        data: { ok: true, reference: "YL-CR-DUP-1", emailed: true }
      });
      await flushMicrotasks();
      assert.strictEqual(submitBtn.disabled, false);
      assert.strictEqual(submitBtn.textContent, "Submit request");
    } finally {
      h.cleanup();
    }
  });

  await test("reopening drawer for a second order during slow request resets submit button and isolates async callback to first order", async () => {
    const req1 = deferred();
    const req2 = deferred();
    const h = createHarness({
      onRequest: (_entry, count) => (count === 1 ? req1.promise : req2.promise)
    });
    try {
      const order1 = h.makeOrderDom("cs_order_first");
      const order2 = h.makeOrderDom("cs_order_second");

      // Open Order 1 and submit
      h.mod.openChangeRequestDrawer(
        order1.order,
        order1.badgesWrap,
        order1.triggerBtn,
        order1.card
      );
      h.dispatchSubmit();
      const submitBtn = h.doc.getElementById("ordersChangeSubmitBtn");
      assert.strictEqual(submitBtn.disabled, true);
      assert.match(submitBtn.textContent, /Submitting/i);

      // Close drawer while Order 1 is still in flight and open Order 2
      h.mod.closeChangeRequestDrawer();
      h.mod.openChangeRequestDrawer(
        order2.order,
        order2.badgesWrap,
        order2.triggerBtn,
        order2.card
      );

      // Reopen must restore default enabled submit button state & label
      assert.strictEqual(
        submitBtn.disabled,
        false,
        "submitBtn.disabled must reset to false on reopen"
      );
      assert.strictEqual(
        submitBtn.textContent,
        "Submit request",
        "submitBtn.textContent must reset to default label on reopen"
      );

      // Now Order 1's response arrives while Order 2's dialog is open
      req1.resolve({
        status: 201,
        data: {
          ok: true,
          reference: "YL-CR-FIRST-99",
          emailed: true,
          changeRequest: {
            id: "YL-CR-FIRST-99",
            sessionId: "cs_order_first",
            requestType: "cancel_order",
            status: "pending"
          }
        }
      });
      await flushMicrotasks();

      // Order 1's card, badges, and trigger button must be updated (NOT Order 2's)
      assert.strictEqual(order1.order.changeRequests.length, 1);
      assert.strictEqual(order2.order.changeRequests.length, 0);
      assert.strictEqual(h.calls.paintClaimBadges.length, 1);
      assert.strictEqual(
        h.calls.paintClaimBadges[0].wrap,
        order1.badgesWrap,
        "Order 1 response must paint Order 1 badgesWrap, not Order 2"
      );
      assert.strictEqual(
        h.calls.refreshGC[0].card,
        order1.card,
        "Order 1 response must refresh Order 1 card, not Order 2"
      );
      assert.strictEqual(
        h.calls.markHold[0].triggerBtn,
        order1.triggerBtn,
        "Order 1 response must mark Order 1 triggerBtn, not Order 2"
      );

      // Order 2's open dialog must NOT be overwritten with Order 1's success panel
      assert.strictEqual(
        h.doc.getElementById("ordersChangeForm").hidden,
        false,
        "Order 2 form must remain visible when Order 1 finishes"
      );
      assert.strictEqual(
        h.doc.getElementById("ordersChangeSuccess").hidden,
        true,
        "Order 2 dialog must not show Order 1's success panel"
      );

      // Order 2 can still submit cleanly
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 2);
      assert.strictEqual(h.requests[1].body.session_id, "cs_order_second");
      req2.resolve({
        status: 201,
        data: { ok: true, reference: "YL-CR-SECOND-2", emailed: false }
      });
      await flushMicrotasks();
      assert.strictEqual(h.doc.getElementById("ordersChangeSuccess").hidden, false);
    } finally {
      h.cleanup();
    }
  });

  await test("409 conflict and network rejection from stale order do not clobber newly opened order dialog", async () => {
    const req1 = deferred();
    const req2 = deferred();
    const h = createHarness({
      onRequest: (_entry, count) => (count === 1 ? req1.promise : req2.promise)
    });
    try {
      const order1 = h.makeOrderDom("cs_order_409");
      const order2 = h.makeOrderDom("cs_order_net");
      const order3 = h.makeOrderDom("cs_order_active");

      // Submit order 1, switch to order 2
      h.mod.openChangeRequestDrawer(
        order1.order,
        order1.badgesWrap,
        order1.triggerBtn,
        order1.card
      );
      h.dispatchSubmit();
      h.mod.closeChangeRequestDrawer();
      h.mod.openChangeRequestDrawer(
        order2.order,
        order2.badgesWrap,
        order2.triggerBtn,
        order2.card
      );

      // Order 1 returns 409 conflict -> should update Order 1's badges/card/btn without showing error on Order 2
      req1.resolve({
        status: 409,
        data: { error: "Already pending", reference: "YL-CR-EXISTING-1" }
      });
      await flushMicrotasks();

      assert.strictEqual(h.calls.paintClaimBadges[0].wrap, order1.badgesWrap);
      assert.strictEqual(h.calls.markHold[0].triggerBtn, order1.triggerBtn);
      assert.strictEqual(
        h.doc.getElementById("ordersChangeError").hidden,
        true,
        "Order 1 409 error must not appear in Order 2's open dialog"
      );

      // Submit order 2, switch to order 3, then reject order 2
      h.dispatchSubmit();
      h.mod.closeChangeRequestDrawer();
      h.mod.openChangeRequestDrawer(
        order3.order,
        order3.badgesWrap,
        order3.triggerBtn,
        order3.card
      );

      req2.reject(new Error("Network down"));
      await flushMicrotasks();

      assert.strictEqual(
        h.doc.getElementById("ordersChangeError").hidden,
        true,
        "Order 2 network rejection must not show error in Order 3's open dialog"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("closing and reopening the same order while request is in flight blocks duplicate POST and updates reopened dialog on settle", async () => {
    const req1 = deferred();
    const h = createHarness({ onRequest: () => req1.promise });
    try {
      const order1 = h.makeOrderDom("cs_order_same_reopen");
      h.mod.openChangeRequestDrawer(
        order1.order,
        order1.badgesWrap,
        order1.triggerBtn,
        order1.card
      );
      h.dispatchSubmit();
      const submitBtn = h.doc.getElementById("ordersChangeSubmitBtn");
      assert.strictEqual(h.requests.length, 1);

      // Close and immediately reopen the SAME order while req1 is still pending
      h.mod.closeChangeRequestDrawer();
      h.mod.openChangeRequestDrawer(
        order1.order,
        order1.badgesWrap,
        order1.triggerBtn,
        order1.card
      );
      assert.strictEqual(
        submitBtn.disabled,
        true,
        "Reopening same order while in flight must keep submit disabled"
      );
      assert.match(submitBtn.textContent, /Submitting/i);

      // Attempting a second submit must not fire a duplicate POST
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 1, "No duplicate POST when same order is reopened");

      req1.resolve({
        status: 201,
        data: { ok: true, reference: "YL-CR-SAME-1", emailed: true }
      });
      await flushMicrotasks();

      assert.strictEqual(submitBtn.disabled, false);
      assert.strictEqual(submitBtn.textContent, "Submit request");
      assert.strictEqual(
        h.doc.getElementById("ordersChangeSuccess").hidden,
        false,
        "Reopened dialog for same order receives success confirmation when req1 settles"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("late response after closing drawer updates order card without mutating or focusing closed dialog", async () => {
    const req1 = deferred();
    const h = createHarness({ onRequest: () => req1.promise });
    try {
      const order1 = h.makeOrderDom("cs_order_closed_settle");
      h.mod.openChangeRequestDrawer(
        order1.order,
        order1.badgesWrap,
        order1.triggerBtn,
        order1.card
      );
      h.dispatchSubmit();
      h.mod.closeChangeRequestDrawer();

      const successBox = h.doc.getElementById("ordersChangeSuccess");
      let focusCalled = false;
      successBox.focus = () => {
        focusCalled = true;
      };

      req1.resolve({
        status: 201,
        data: { ok: true, reference: "YL-CR-CLOSED-1", emailed: false }
      });
      await flushMicrotasks();

      assert.strictEqual(order1.order.changeRequests.length, 1);
      assert.strictEqual(h.calls.markHold.length, 1);
      assert.strictEqual(
        successBox.hidden,
        true,
        "Closed dialog must not render success panel in background"
      );
      assert.strictEqual(focusCalled, false, "Closed dialog must not steal focus");
    } finally {
      h.cleanup();
    }
  });

  console.log(`\norders-change-request.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

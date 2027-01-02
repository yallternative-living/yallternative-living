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
const {
  createTestRunner,
  flushMicrotasks,
  deferred,
  showErr,
  clearErr,
  clearFieldErr,
  shortOrderRef,
  createBadgeRecorder,
  createDrawerHelpers,
  createOrdersVmHarness
} = require("./lib/orders-drawer-test-harness.js");

const { test, finish } = createTestRunner("orders-change-request.test.js");

function createHarness(opts = {}) {
  const { win, doc, el, tr, requests, request, cleanup } = createOrdersVmHarness({
    scriptPath: "assets/js/orders-change-request.js",
    onRequest: opts.onRequest,
    defaultResponse: {
      status: 201,
      data: { ok: true, reference: "YL-CR-STATIC-1", emailed: true }
    }
  });
  const badgeRecorder = createBadgeRecorder();
  const calls = {
    paintClaimBadges: badgeRecorder.calls,
    refreshGC: [],
    markHold: []
  };

  let tokenValue = opts.token !== undefined ? opts.token : "v1.static-test-token.sig";

  function getChangeActionMeta(order) {
    const delivery = String((order && order.delivery) || "").toLowerCase();
    const actions = Array.isArray(order && order.allowedChangeActions)
      ? order.allowedChangeActions
      : delivery === "workshop"
        ? ["transfer_seat", "cancel_order"]
        : delivery === "pickup"
          ? ["reschedule_pickup", "convert_to_shipping", "cancel_order"]
          : ["cancel_order", "edit_address"];
    const hasTransfer = actions.indexOf("transfer_seat") !== -1;
    const hasReschedule = actions.indexOf("reschedule_pickup") !== -1;
    const hasConvert = actions.indexOf("convert_to_shipping") !== -1;
    const isWorkshop = delivery === "workshop" || hasTransfer;
    const isPickup = delivery === "pickup" || hasReschedule || hasConvert;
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
      isPickup,
      hasTransfer,
      hasReschedule,
      hasConvert,
      transferOnly,
      editAddressOnly,
      cancelOnly,
      dialogTitle: isWorkshop
        ? "Manage workshop seat"
        : isPickup
          ? "Manage pickup or cancel"
          : "Cancel order or update shipping address"
    };
  }

  const drawer = createDrawerHelpers({
    doc,
    el,
    tr,
    request,
    token: () => tokenValue,
    shortOrderRef,
    placedOn: () => "Jan 15, 2026"
  });

  const mod = win.YL_ORDERS_CHANGE_REQUEST.create({
    el,
    tr,
    request,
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
    drawer,
    api: {
      shortOrderRef,
      paintClaimBadges: badgeRecorder.paintClaimBadges,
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
    drawer,
    requests,
    calls,
    makeOrderDom,
    dispatchSubmit,
    setToken(next) {
      tokenValue = next;
    },
    cleanup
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

  await test("disabled trigger restores focus to badgesWrap or card fallback on close and cancel", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_order_focus_fb");
      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );
      orderA.triggerBtn.disabled = true;
      let badgesFocused = false;
      orderA.badgesWrap.focus = () => {
        badgesFocused = true;
      };
      h.mod.closeChangeRequestDrawer();
      assert.strictEqual(badgesFocused, true, "Disabled trigger should fall back to badgesWrap");
      assert.strictEqual(orderA.badgesWrap.getAttribute("tabindex"), "-1");

      // When badgesWrap is hidden, cancel event falls back to the order card
      orderA.badgesWrap.hidden = true;
      let cardFocused = false;
      orderA.card.focus = () => {
        cardFocused = true;
      };
      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );
      const dlg = h.doc.getElementById("ordersChangeDialog");
      dlg.dispatchEvent(new h.win.Event("cancel", { bubbles: false, cancelable: true }));
      assert.strictEqual(cardFocused, true, "Hidden badgesWrap should fall back to order card");
      assert.strictEqual(orderA.card.getAttribute("tabindex"), "-1");
    } finally {
      h.cleanup();
    }
  });

  await test("showModal() and close() fall back to open attribute when native dialog methods are absent", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_order_modal_fb");
      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );
      h.mod.closeChangeRequestDrawer();

      const dlg = h.doc.getElementById("ordersChangeDialog");
      dlg.showModal = undefined;
      dlg.close = undefined;
      Object.defineProperty(dlg, "open", { configurable: true, get: () => false });

      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );
      assert.strictEqual(dlg.hasAttribute("open"), true, "Fallback open must set open attribute");
      assert.strictEqual(h.drawer.isOpen(dlg), true, "isOpen must detect open attribute fallback");

      h.mod.closeChangeRequestDrawer();
      assert.strictEqual(
        dlg.hasAttribute("open"),
        false,
        "Fallback close must remove open attribute"
      );
      assert.strictEqual(h.drawer.isOpen(dlg), false);
    } finally {
      h.cleanup();
    }
  });

  await test("per-drawer flight guards isolate concurrent requests for the same order", async () => {
    const req1 = deferred();
    const h = createHarness({ onRequest: () => req1.promise });
    try {
      const orderA = h.makeOrderDom("cs_order_shared_flight");
      const otherFlight = h.drawer.flight();
      otherFlight.start(orderA.order.sessionId);

      // An in-flight request in another drawer must not block this drawer
      h.mod.openChangeRequestDrawer(
        orderA.order,
        orderA.badgesWrap,
        orderA.triggerBtn,
        orderA.card
      );
      const submitBtn = h.doc.getElementById("ordersChangeSubmitBtn");
      assert.strictEqual(submitBtn.disabled, false);

      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 1);

      req1.resolve({ status: 201, data: { ok: true, reference: "YL-CR-ISO-1", emailed: true } });
      await flushMicrotasks();

      // Settling this drawer must not clear the other drawer's in-flight state
      assert.strictEqual(otherFlight.pending(orderA.order.sessionId), true);
    } finally {
      h.cleanup();
    }
  });

  await test("pickup drawer populates upcoming markets excluding current market and submits reschedule_pickup and convert_to_shipping", async () => {
    const h = createHarness();
    try {
      h.win.YLCart = require("../assets/js/cart.js");
      const currentMarket = "Landrum Farmers Market — Saturday, May 9, 2099 (Landrum, SC)";
      const nextMarket = "Tryon Market — Saturday, May 16, 2099 (Tryon, NC)";
      h.win.YL_EVENTS = {
        upcoming: [
          {
            id: "landrum-2099-05-09",
            name: "Landrum Farmers Market",
            date: "2099-05-09",
            dateLabel: "Saturday, May 9, 2099",
            location: "Landrum, SC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "tryon-2099-05-16",
            name: "Tryon Market",
            date: "2099-05-16",
            dateLabel: "Saturday, May 16, 2099",
            location: "Tryon, NC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "ws-2099-05-20",
            name: "Tallow Workshop",
            date: "2099-05-20",
            dateLabel: "Wednesday, May 20, 2099",
            location: "Landrum, SC",
            kind: "workshop",
            status: "upcoming"
          }
        ]
      };
      const pickupOrder = h.makeOrderDom("cs_pickup_drawer_1", {
        delivery: "pickup",
        pickupMarket: currentMarket,
        allowedChangeActions: ["reschedule_pickup", "convert_to_shipping", "cancel_order"]
      });
      h.mod.openChangeRequestDrawer(
        pickupOrder.order,
        pickupOrder.badgesWrap,
        pickupOrder.triggerBtn,
        pickupOrder.card
      );

      assert.strictEqual(
        h.doc.getElementById("ordersChangeTitle").textContent,
        "Manage pickup or cancel"
      );
      const typeSelect = h.doc.getElementById("ordersChangeType");
      assert.strictEqual(typeSelect.value, "reschedule_pickup");
      assert.strictEqual(h.doc.getElementById("ordersChangePickupFields").hidden, false);
      assert.strictEqual(h.doc.getElementById("ordersChangeAddressFields").hidden, true);
      assert.strictEqual(h.doc.getElementById("ordersChangeWorkshopReminderNote").hidden, false);

      const pickupSelect = h.doc.getElementById("ordersChangePickupMarket");
      const opts = Array.from(pickupSelect.querySelectorAll("option")).map((o) => o.value);
      assert.deepStrictEqual(
        opts,
        [nextMarket],
        "market picker excludes current market and workshop events"
      );

      // Submit reschedule_pickup
      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 1);
      const body1 = h.requests[0].body;
      assert.strictEqual(body1.request_type, "reschedule_pickup");
      assert.strictEqual(body1.target_pickup_market, nextMarket);

      // Open second pickup order and switch to convert_to_shipping
      h.mod.closeChangeRequestDrawer();
      const pickupOrder2 = h.makeOrderDom("cs_pickup_drawer_2", {
        delivery: "pickup",
        pickupMarket: currentMarket,
        allowedChangeActions: ["reschedule_pickup", "convert_to_shipping", "cancel_order"]
      });
      h.mod.openChangeRequestDrawer(
        pickupOrder2.order,
        pickupOrder2.badgesWrap,
        pickupOrder2.triggerBtn,
        pickupOrder2.card
      );
      typeSelect.value = "convert_to_shipping";
      typeSelect.dispatchEvent(new h.win.Event("change"));
      assert.strictEqual(h.doc.getElementById("ordersChangePickupFields").hidden, true);
      assert.strictEqual(h.doc.getElementById("ordersChangeAddressFields").hidden, false);
      assert.strictEqual(h.doc.getElementById("ordersChangeWorkshopReminderNote").hidden, true);

      // Incomplete address fails client-side validation
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 1, "incomplete address blocked before POST");
      assert.strictEqual(h.doc.getElementById("ordersChangeError").hidden, false);

      // Fill valid US address and submit
      h.doc.getElementById("ordersChangeAddrName").value = "Sam Trail";
      h.doc.getElementById("ordersChangeAddrLine1").value = "456 Pine Rd";
      h.doc.getElementById("ordersChangeAddrCity").value = "Landrum";
      h.doc.getElementById("ordersChangeAddrState").value = "SC";
      h.doc.getElementById("ordersChangeAddrZip").value = "29356";
      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 2);
      const body2 = h.requests[1].body;
      assert.strictEqual(body2.request_type, "convert_to_shipping");
      assert.strictEqual(body2.shipping_address.line1, "456 Pine Rd");
      assert.strictEqual(body2.shipping_address.postal_code, "29356");
    } finally {
      h.cleanup();
    }
  });

  await test("pickup drawer delegates formatting to YLCart.pickupLabelFor, uses YL_UTILS.todayInEastern, and keeps active multi-day and dateless markets", async () => {
    const fs = require("fs");
    const path = require("path");
    const eventTimeUtils = require("../assets/js/event-time-utils.js");
    const cartMod = require("../assets/js/cart.js");
    const src = fs.readFileSync(
      path.join(__dirname, "..", "assets/js/orders-change-request.js"),
      "utf8"
    );
    assert.strictEqual(
      /pickupAvailable/.test(src),
      false,
      "orders-change-request.js must not reference unused pickupAvailable flag"
    );
    assert.strictEqual(
      /easternTodayIso/.test(src),
      false,
      "orders-change-request.js must not reference nonexistent easternTodayIso helper"
    );

    const h = createHarness();
    try {
      let delegatedCalls = 0;
      h.win.YLCart = {
        pickupLabelFor(ev) {
          delegatedCalls++;
          return cartMod.pickupLabelFor(ev);
        }
      };
      // Eastern today is 2026-08-21 even if UTC has rolled over
      h.win.YL_UTILS = {
        todayInEastern() {
          return "2026-08-21";
        }
      };
      const fixedNowMs = Date.parse("2026-08-21T12:00:00-04:00");
      h.win.YL_EVENT_TIME_UTILS = {
        isStillOnCalendar: eventTimeUtils.isStillOnCalendar,
        isPickupCutoffPassed(ev) {
          // Multi-day event already started yesterday has cutoff passed unless
          // it has no date; keep a separate test below for cutoffPassed vs multi-day.
          return eventTimeUtils.isPickupCutoffPassed(ev, fixedNowMs);
        }
      };

      h.win.YL_EVENTS = {
        upcoming: [
          {
            id: "defaults-future",
            // Missing name, dateLabel, and location -> must get canonical defaults
            date: "2026-08-29",
            kind: "market",
            status: "upcoming",
            pickupAvailable: false
          },
          {
            id: "multiday-open",
            name: "Mountain Heritage Festival",
            date: "2026-08-22",
            endDate: "2026-08-24",
            dateLabel: "August 22–24, 2026",
            location: "Tryon, NC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "dateless-standing",
            name: "Standing Porch Pickup",
            dateLabel: "Saturdays 9am–12pm",
            location: "Landrum, SC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "cutoff-passed-same-day",
            name: "Same Day Market",
            date: "2026-08-21",
            dateLabel: "August 21, 2026 · 10am–4pm",
            location: "Landrum, SC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "past-single",
            name: "Yesterday Market",
            date: "2026-08-20",
            dateLabel: "August 20, 2026",
            location: "Landrum, SC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "past-multiday",
            name: "Ended Festival",
            date: "2026-08-18",
            endDate: "2026-08-20",
            dateLabel: "August 18–20, 2026",
            location: "Landrum, SC",
            kind: "market",
            status: "upcoming"
          },
          {
            id: "cancelled-future",
            name: "Cancelled Market",
            date: "2026-09-05",
            dateLabel: "September 5, 2026",
            location: "Landrum, SC",
            kind: "market",
            status: "cancelled"
          }
        ]
      };

      const pickupOrder = h.makeOrderDom("cs_pickup_consolidated_1", {
        delivery: "pickup",
        pickupMarket: "Some Other Market — August 15, 2026 (Landrum, SC)",
        allowedChangeActions: ["reschedule_pickup", "convert_to_shipping", "cancel_order"]
      });
      h.mod.openChangeRequestDrawer(
        pickupOrder.order,
        pickupOrder.badgesWrap,
        pickupOrder.triggerBtn,
        pickupOrder.card
      );

      const opts = Array.from(
        h.doc.getElementById("ordersChangePickupMarket").querySelectorAll("option")
      ).map((o) => o.value);

      assert.ok(
        delegatedCalls >= 3,
        "must delegate label formatting to window.YLCart.pickupLabelFor"
      );
      assert.deepStrictEqual(opts, [
        "Pop-up Market —  (Landrum, SC)",
        "Mountain Heritage Festival — August 22–24, 2026 (Tryon, NC)",
        "Standing Porch Pickup — Saturdays 9am–12pm (Landrum, SC)"
      ]);

      // Active multi-day market whose start date is before Eastern today but endDate >= today
      // is kept by isStillOnCalendar when cutoff has not passed (e.g., cutoff check returns false)
      h.mod.closeChangeRequestDrawer();
      h.win.YL_EVENT_TIME_UTILS = {
        isStillOnCalendar: eventTimeUtils.isStillOnCalendar,
        isPickupCutoffPassed() {
          return false;
        }
      };
      h.win.YL_EVENTS = {
        upcoming: [
          {
            id: "multiday-in-progress",
            name: "Weekend Artisan Fair",
            date: "2026-08-20",
            endDate: "2026-08-22",
            dateLabel: "August 20–22, 2026",
            location: "Greer, SC",
            kind: "market",
            status: "upcoming"
          }
        ]
      };
      const pickupOrder2 = h.makeOrderDom("cs_pickup_consolidated_2", {
        delivery: "pickup",
        pickupMarket: "Other Market — August 15, 2026 (Landrum, SC)",
        allowedChangeActions: ["reschedule_pickup", "cancel_order"]
      });
      h.mod.openChangeRequestDrawer(
        pickupOrder2.order,
        pickupOrder2.badgesWrap,
        pickupOrder2.triggerBtn,
        pickupOrder2.card
      );
      const opts2 = Array.from(
        h.doc.getElementById("ordersChangePickupMarket").querySelectorAll("option")
      ).map((o) => o.value);
      assert.deepStrictEqual(opts2, ["Weekend Artisan Fair — August 20–22, 2026 (Greer, SC)"]);
    } finally {
      h.cleanup();
    }
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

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

const { test, finish } = createTestRunner("orders-claim-drawer.test.js");

function createHarness(opts = {}) {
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

  const { win, doc, el, tr, requests, request, cleanup } = createOrdersVmHarness({
    scriptPath: "assets/js/orders-claim-drawer.js",
    sandboxGlobals: { FormData: FakeFormData },
    parseJsonBody: false,
    onRequest: opts.onRequest,
    defaultResponse: {
      status: 200,
      data: { ok: true, reference: "YL-RC-STATIC-1", emailed: true }
    }
  });
  if (opts.products !== undefined) win.YL_PRODUCTS = opts.products;
  if (opts.fetch !== undefined) win.fetch = opts.fetch;
  const badgeRecorder = createBadgeRecorder();
  const calls = {
    paintClaimBadges: badgeRecorder.calls
  };

  let tokenValue = opts.token !== undefined ? opts.token : "v1.static-claim-token.sig";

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

  const drawer = createDrawerHelpers({
    doc,
    el,
    tr,
    request,
    token: () => tokenValue,
    shortOrderRef,
    placedOn: () => "Jan 10, 2026"
  });

  const mod = win.YL_ORDERS_CLAIM_DRAWER.create({
    el,
    tr,
    request,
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
          claimType === "damaged" || claimType === "wrong_item"
            ? "Photos (required, up to 3)"
            : "Photos (optional, up to 3)";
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
    drawer,
    api: {
      shortOrderRef,
      validateClaimPhotos,
      paintClaimBadges: badgeRecorder.paintClaimBadges,
      claimPolicyCopy(claimType) {
        if (claimType === "missing_item") {
          return {
            opt: "Missing item from my package",
            rule: "Missing items are on us within 7 days of delivery. Check your packing slip first — if something was left out, let us know below. A photo of the packing slip or open box is optional.",
            placeholder: "Tell us which item was missing and whether the packing slip listed it."
          };
        }
        if (claimType === "lost_in_transit") {
          return {
            opt: "Package lost in transit",
            rule: "If USPS or UPS tracking shows no movement for 7+ days past the estimate, or a parcel never arrived, let us know and we'll file a carrier claim and send a replacement or refund. Orders marked delivered by the carrier cannot be refunded for porch theft — contact your local post office first.",
            placeholder:
              "Share when tracking last updated, or any details from USPS/UPS or your local post office."
          };
        }
        if (claimType === "exchange") {
          return {
            placeholder:
              "Optional — any extra notes (the replacement size or scent is selected above)."
          };
        }
        if (claimType === "store_credit") {
          return {
            opt: "Store credit (digital gift card)",
            note: "Y'allternative Living emails a digital gift card once the shop approves your claim. Your live balance appears on Your Orders."
          };
        }
        return null;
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
    el,
    mod,
    drawer,
    requests,
    calls,
    makeOrderDom,
    attachFiles,
    dispatchSubmit,
    cleanup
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

  await test("disabled trigger restores focus to badgesWrap or card fallback on close and cancel", async () => {
    const h = createHarness();
    try {
      const card = h.el("article", "orders-card");
      const orderA = h.makeOrderDom("cs_claim_focus_fb", [
        { name: "Salve", productId: "salve", variant: "", quantity: 1 }
      ]);
      card.appendChild(orderA.badgesWrap);
      card.appendChild(orderA.triggerBtn);
      h.doc.body.appendChild(card);

      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      orderA.triggerBtn.disabled = true;
      let badgesFocused = false;
      orderA.badgesWrap.focus = () => {
        badgesFocused = true;
      };
      h.mod.closeClaimDrawer();
      assert.strictEqual(badgesFocused, true, "Disabled trigger should fall back to badgesWrap");
      assert.strictEqual(orderA.badgesWrap.getAttribute("tabindex"), "-1");

      // When badgesWrap is hidden, cancel falls back to closest .orders-card
      orderA.badgesWrap.hidden = true;
      let cardFocused = false;
      card.focus = () => {
        cardFocused = true;
      };
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      const dlg = h.doc.getElementById("ordersClaimDialog");
      dlg.dispatchEvent(new h.win.Event("cancel", { bubbles: false, cancelable: true }));
      assert.strictEqual(cardFocused, true, "Hidden badgesWrap should fall back to .orders-card");
      assert.strictEqual(card.getAttribute("tabindex"), "-1");
    } finally {
      h.cleanup();
    }
  });

  await test("showModal() and close() fall back to open attribute and FormData omits Content-Type header", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_claim_modal_fb", [
        { name: "Salve", productId: "salve", variant: "", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      h.mod.closeClaimDrawer();

      const dlg = h.doc.getElementById("ordersClaimDialog");
      dlg.showModal = undefined;
      dlg.close = undefined;
      Object.defineProperty(dlg, "open", { configurable: true, get: () => false });

      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      assert.strictEqual(dlg.hasAttribute("open"), true, "Fallback open must set open attribute");
      assert.strictEqual(h.drawer.isOpen(dlg), true);

      h.attachFiles([{ name: "jar.jpg", type: "image/jpeg", size: 512 }]);
      h.dispatchSubmit();
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(
        h.requests[0].headers["Content-Type"],
        undefined,
        "FormData POST must not set JSON Content-Type header"
      );
      assert.strictEqual(h.requests[0].headers.Accept, "application/json");
      assert.strictEqual(h.requests[0].headers.Authorization, "Bearer v1.static-claim-token.sig");

      h.mod.closeClaimDrawer();
      assert.strictEqual(
        dlg.hasAttribute("open"),
        false,
        "Fallback close must remove open attribute"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("per-drawer flight guards isolate concurrent claim and change requests for the same order", async () => {
    const req1 = deferred();
    const h = createHarness({ onRequest: () => req1.promise });
    try {
      const orderA = h.makeOrderDom("cs_claim_shared_flight", [
        { name: "Salve", productId: "salve", variant: "", quantity: 1 }
      ]);
      const changeFlight = h.drawer.flight();
      changeFlight.start(orderA.order.sessionId);

      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      const submitBtn = h.doc.getElementById("ordersClaimSubmitBtn");
      assert.strictEqual(submitBtn.disabled, false);

      h.attachFiles([{ name: "iso.png", type: "image/png", size: 512 }]);
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 1);

      req1.resolve({ status: 200, data: { ok: true, reference: "YL-RC-ISO-1", emailed: true } });
      await flushMicrotasks();

      assert.strictEqual(changeFlight.pending(orderA.order.sessionId), true);
    } finally {
      h.cleanup();
    }
  });

  const STATIC_CATALOG = {
    products: [
      {
        id: "tank-top",
        name: "Y'allternative Living Tank Top",
        stockByOption: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", soldOut: false },
            { label: "M", soldOut: false },
            { label: "L", soldOut: false },
            { label: "1X", soldOut: true }
          ]
        }
      },
      {
        id: "sleep-salve",
        name: "Sleep Salve",
        inStock: true
      }
    ]
  };

  await test("exchange renders inline replacement variant buttons, fetches live stock once, validates selection, and submits requestedVariant", async () => {
    let inventoryCalls = 0;
    const h = createHarness({
      products: STATIC_CATALOG,
      fetch: async (url) => {
        if (String(url).includes("/api/inventory")) {
          inventoryCalls++;
          return {
            ok: true,
            json: async () => ({
              products: {
                "tank-top": {
                  tracked: true,
                  available: 5,
                  options: { S: 0, M: 3, L: 2, "1X": 0 }
                }
              }
            })
          };
        }
        return { ok: false, json: async () => ({}) };
      }
    });
    try {
      const orderA = h.makeOrderDom("cs_claim_exchange_picker", [
        { name: "Y'allternative Living Tank Top", productId: "tank-top", variant: "M", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      await flushMicrotasks();
      assert.strictEqual(inventoryCalls, 1, "GET /api/inventory fetched once per drawer open");

      const group = h.doc.querySelector(".orders-claim-variant-group");
      assert.strictEqual(group.hidden, true, "Variant picker hidden on damaged claim type");

      const typeSelect = h.doc.getElementById("ordersClaimType");
      const notes = h.doc.getElementById("ordersClaimNotes");
      typeSelect.value = "exchange";
      typeSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));

      assert.strictEqual(
        group.hidden,
        false,
        "Variant picker visible on exchange for checked multi-variant item"
      );
      assert.ok(
        /selected above/i.test(notes.placeholder),
        "Notes placeholder updates for exchange claims"
      );
      assert.strictEqual(inventoryCalls, 1, "Switching claim type does not refetch /api/inventory");

      const btns = Array.from(h.doc.querySelectorAll(".orders-claim-variant-btn"));
      assert.strictEqual(btns.length, 4, "Renders all 4 sibling options");
      assert.strictEqual(btns[0].disabled, true, "Live zero-stock option S is disabled");
      assert.ok(/Sold out/i.test(btns[0].textContent), "S shows Sold out");
      assert.strictEqual(btns[1].disabled, true, "Ordered option M is disabled");
      assert.ok(/Current/i.test(btns[1].textContent), "M shows Current");
      assert.strictEqual(btns[2].disabled, false, "In-stock option L is enabled");
      assert.ok(/In stock/i.test(btns[2].textContent), "L shows In stock");
      assert.strictEqual(btns[2].getAttribute("aria-pressed"), "false");
      assert.strictEqual(btns[3].disabled, true, "Sold-out option 1X is disabled");

      // Submitting without choosing a replacement variant blocks POST and marks enabled buttons invalid
      h.dispatchSubmit();
      assert.strictEqual(h.requests.length, 0, "Missing replacement variant blocks submit");
      const errBox = h.doc.getElementById("ordersClaimError");
      assert.strictEqual(errBox.hidden, false);
      assert.ok(/replacement/i.test(errBox.textContent));
      assert.strictEqual(btns[2].getAttribute("aria-invalid"), "true");

      // Selecting L clears error, updates aria-pressed, and submits requestedVariant
      btns[2].click();
      assert.strictEqual(btns[2].getAttribute("aria-pressed"), "true");
      assert.strictEqual(btns[2].getAttribute("aria-invalid"), null);
      assert.strictEqual(errBox.hidden, true);

      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 1);
      const sentItems = JSON.parse(h.requests[0].body.get("items"));
      assert.strictEqual(sentItems[0].requestedVariant, "L");
      assert.strictEqual(sentItems[0].variant, "M");
    } finally {
      h.cleanup();
    }
  });

  await test("exchange picker fails open to static soldOut flags when /api/inventory fails", async () => {
    const h = createHarness({
      products: STATIC_CATALOG,
      fetch: async () => {
        throw new Error("network down");
      }
    });
    try {
      const orderA = h.makeOrderDom("cs_claim_exchange_failopen", [
        { name: "Y'allternative Living Tank Top", productId: "tank-top", variant: "M", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      await flushMicrotasks();

      const typeSelect = h.doc.getElementById("ordersClaimType");
      typeSelect.value = "exchange";
      typeSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));

      const btns = Array.from(h.doc.querySelectorAll(".orders-claim-variant-btn"));
      assert.strictEqual(
        btns[0].disabled,
        false,
        "S remains enabled from static catalog when live stock fails"
      );
      assert.strictEqual(btns[1].disabled, true, "Ordered M stays disabled");
      assert.strictEqual(btns[3].disabled, true, "Static soldOut 1X stays disabled");

      btns[0].click();
      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 1);
      const sentItems = JSON.parse(h.requests[0].body.get("items"));
      assert.strictEqual(sentItems[0].requestedVariant, "S");
    } finally {
      h.cleanup();
    }
  });

  await test("single-variant item hides variant picker and submits exchange without requestedVariant", async () => {
    let inventoryCalls = 0;
    const h = createHarness({
      products: STATIC_CATALOG,
      fetch: async () => {
        inventoryCalls++;
        return { ok: true, json: async () => ({ products: {} }) };
      }
    });
    try {
      const orderA = h.makeOrderDom("cs_claim_exchange_single", [
        { name: "Sleep Salve", productId: "sleep-salve", variant: "", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      await flushMicrotasks();

      const typeSelect = h.doc.getElementById("ordersClaimType");
      typeSelect.value = "exchange";
      typeSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));

      assert.strictEqual(
        inventoryCalls,
        0,
        "No /api/inventory call when order has no multi-variant items"
      );
      assert.strictEqual(h.doc.querySelector(".orders-claim-variant-group"), null);

      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 1);
      const sentItems = JSON.parse(h.requests[0].body.get("items"));
      assert.strictEqual(sentItems[0].requestedVariant, undefined);
    } finally {
      h.cleanup();
    }
  });

  await test("missing_item and lost_in_transit allow zero photos and lost_in_transit pre-selects all items", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_claim_nonreceipt_1", [
        { name: "Sleep Salve", productId: "sleep-salve", variant: "", quantity: 1 },
        { name: "Lavender Soak", productId: "lavender-soak", variant: "", quantity: 2 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      await flushMicrotasks();

      const typeSelect = h.doc.getElementById("ordersClaimType");
      const optionValues = Array.from(typeSelect.querySelectorAll("option")).map((o) => o.value);
      assert.deepStrictEqual(optionValues, [
        "damaged",
        "wrong_item",
        "missing_item",
        "lost_in_transit",
        "exchange"
      ]);

      // Multi-item order starts unchecked; switching to lost_in_transit checks all items
      const checkboxes = Array.from(
        h.doc.querySelectorAll('#ordersClaimItems input[type="checkbox"]')
      );
      assert.strictEqual(
        checkboxes.every((cb) => !cb.checked),
        true
      );
      typeSelect.value = "lost_in_transit";
      typeSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(
        checkboxes.every((cb) => cb.checked),
        true,
        "lost_in_transit pre-selects all order items"
      );
      assert.strictEqual(
        h.doc.getElementById("ordersClaimPhotosLabel").textContent,
        "Photos (optional, up to 3)",
        "lost_in_transit marks photos optional"
      );
      assert.strictEqual(
        h.mod.validateClaimPhotos([], "lost_in_transit"),
        "",
        "validateClaimPhotos allows 0 photos for lost_in_transit"
      );
      assert.strictEqual(
        h.mod.validateClaimPhotos([], "missing_item"),
        "",
        "validateClaimPhotos allows 0 photos for missing_item"
      );

      // Submit missing_item with zero photos and 1 selected item
      typeSelect.value = "missing_item";
      typeSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      checkboxes[1].checked = false;
      h.dispatchSubmit();
      await flushMicrotasks();
      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].body.get("claim_type"), "missing_item");
      assert.strictEqual(h.requests[0].body.getAll("photos").length, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("store_credit option toggles inline info note and submits resolution=store_credit", async () => {
    const h = createHarness();
    try {
      const orderA = h.makeOrderDom("cs_claim_store_credit_1", [
        { name: "Sleep Salve", productId: "sleep-salve", variant: "", quantity: 1 }
      ]);
      h.mod.openClaimDrawer(orderA.order, orderA.badgesWrap, orderA.triggerBtn);
      await flushMicrotasks();

      const resSelect = h.doc.getElementById("ordersClaimResolution");
      const creditNote = h.doc.getElementById("ordersClaimCreditNote");
      const resValues = Array.from(resSelect.querySelectorAll("option")).map((o) => o.value);
      assert.deepStrictEqual(resValues, ["replacement", "refund", "exchange", "store_credit"]);
      assert.strictEqual(creditNote.hidden, true, "credit note starts hidden");

      resSelect.value = "store_credit";
      resSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(creditNote.hidden, false, "credit note shows when store_credit selected");
      assert.match(creditNote.textContent, /digital gift card/i);

      resSelect.value = "refund";
      resSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      assert.strictEqual(creditNote.hidden, true, "credit note hides when switching away");

      resSelect.value = "store_credit";
      resSelect.dispatchEvent(new h.win.Event("change", { bubbles: true }));
      h.attachFiles([{ name: "jar.jpg", type: "image/jpeg", size: 2048 }]);
      h.dispatchSubmit();
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].body.get("resolution"), "store_credit");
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

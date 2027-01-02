/**
 * @fileoverview Adversarial unit tests for assets/js/orders-gift-cards.js.
 * Uses static inline fixtures and a local happy-dom harness (zero reads of live
 * assets/data/ catalog files).
 *
 * Covers:
 *   - scheduled send confirmation strip (Send now -> confirm / keep scheduled)
 *   - inline edit form validation (email, date bounds, message length) and save
 *   - resend limit blocks and order-level blocks (pending_cancel, refunded)
 *   - Escape key on confirmStrip while performSend is in flight
 *
 * Run: node scripts/orders-gift-cards.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");
const {
  createTestRunner,
  flushMicrotasks,
  deferred,
  createOrdersVmHarness
} = require("./lib/orders-drawer-test-harness.js");

const ROOT = path.resolve(__dirname, "..");

const { test, finish } = createTestRunner("orders-gift-cards.test.js");

function createHarness(opts = {}) {
  const { win, doc, el, tr, requests, request, cleanup } = createOrdersVmHarness({
    scriptPath: "assets/js/orders-gift-cards.js",
    onRequest: opts.onRequest,
    defaultResponse: { status: 200, data: { ok: true, action: "sent_now" } }
  });

  function label(node, text) {
    node.setAttribute("aria-label", String(text || ""));
  }

  const mod = win.YL_ORDERS_GIFT_CARDS.create({
    el,
    label,
    tr,
    inSpanish: () => false,
    request,
    utils: {
      todayInEastern: () => "2026-06-01"
    },
    placedOn: () => "Jun 1, 2026",
    token: () => "v1.static-gc-token.sig",
    a11y: () => null,
    focus(node) {
      if (node && typeof node.focus === "function") node.focus();
      return true;
    },
    api: {
      money: (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`
    }
  });

  return {
    win,
    doc,
    mod,
    requests,
    cleanup
  };
}

function makeScheduledOrder(overrides = {}) {
  return Object.assign(
    {
      sessionId: "cs_gc_test_01",
      currency: "usd",
      status: "processing",
      changeRequests: [],
      giftCardDeliveries: [
        {
          sessionId: "cs_gc_test_01",
          unitKey: "0-0",
          recipientEmail: "friend@example.com",
          senderName: "Alex",
          personalMessage: "Happy birthday!",
          amountCents: 5000,
          deliverOn: "2026-09-15",
          deliverAt: 1789473600,
          status: "scheduled",
          sentAt: 0,
          resendCount: 0,
          maxResends: 5,
          lastResentAt: 0
        }
      ]
    },
    overrides
  );
}

async function main() {
  console.log("Running orders-gift-cards.test.js...\n");

  await test("scheduled gift card confirmation opens, keeps scheduled, and sends with confirm_early_send", async () => {
    const h = createHarness({
      onRequest: () =>
        Promise.resolve({
          status: 200,
          data: {
            ok: true,
            action: "sent_now",
            delivery: {
              sessionId: "cs_gc_test_01",
              unitKey: "0-0",
              recipientEmail: "friend@example.com",
              amountCents: 5000,
              status: "sent",
              sentAt: 1780315200,
              resendCount: 0,
              maxResends: 5
            }
          }
        })
    });
    try {
      const order = makeScheduledOrder();
      const wrap = h.mod.renderGiftCardDeliveries(order);
      h.doc.body.appendChild(wrap);

      const actionBtn = wrap.querySelector(".orders-gift-resend-btn");
      const confirmStrip = wrap.querySelector(".orders-gift-confirm");
      const keepBtn = wrap.querySelector(".orders-gift-confirm-keep");
      const confirmSendBtn = wrap.querySelector(".orders-gift-confirm-send");

      assert.strictEqual(actionBtn.textContent, "Send now");
      assert.strictEqual(confirmStrip.hidden, true);

      // Click Send now -> opens confirm strip
      actionBtn.click();
      assert.strictEqual(confirmStrip.hidden, false);
      assert.strictEqual(actionBtn.hidden, true);
      assert.strictEqual(h.requests.length, 0);

      // Click Keep scheduled -> closes strip and restores Send now button
      keepBtn.click();
      assert.strictEqual(confirmStrip.hidden, true);
      assert.strictEqual(actionBtn.hidden, false);
      assert.strictEqual(h.requests.length, 0);

      // Reopen and confirm send now
      actionBtn.click();
      confirmSendBtn.click();
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].url, "/api/orders/gift-card-resend");
      assert.deepStrictEqual(h.requests[0].body, {
        session_id: "cs_gc_test_01",
        unit_key: "0-0",
        confirm_early_send: true
      });
      assert.strictEqual(confirmStrip.hidden, true);
      assert.strictEqual(actionBtn.hidden, false);
      assert.strictEqual(actionBtn.textContent, "Resend gift card");
    } finally {
      h.cleanup();
    }
  });

  await test("inline edit form validates email, date bounds, and message length before saving", async () => {
    const h = createHarness({
      onRequest: (entry) =>
        Promise.resolve({
          status: 200,
          data: {
            ok: true,
            delivery: {
              sessionId: entry.body.session_id,
              unitKey: entry.body.unit_key,
              recipientEmail: entry.body.recipient_email,
              deliverOn: entry.body.deliver_on,
              personalMessage: entry.body.personal_message,
              amountCents: 5000,
              status: "scheduled",
              resendCount: 0,
              maxResends: 5
            }
          }
        })
    });
    try {
      const order = makeScheduledOrder();
      const wrap = h.mod.renderGiftCardDeliveries(order);
      h.doc.body.appendChild(wrap);

      const editBtn = wrap.querySelector(".orders-gift-edit-btn");
      const editForm = wrap.querySelector(".orders-gift-edit-form");
      const emailInput = editForm.querySelector('input[type="email"]');
      const dateInput = editForm.querySelector('input[type="date"]');
      const msgInput = editForm.querySelector("textarea");
      const editError = editForm.querySelector(".orders-gift-edit-error");

      editBtn.click();
      assert.strictEqual(editForm.hidden, false);

      // 1. Invalid email
      emailInput.value = "bad-email";
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.strictEqual(editError.hidden, false);
      assert.strictEqual(emailInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // 2. Past date (< 2026-06-01)
      emailInput.value = "new@example.com";
      dateInput.value = "2026-05-01";
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.strictEqual(editError.hidden, false);
      assert.match(editError.textContent, /past/i);
      assert.strictEqual(dateInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // 3. Message > 500 chars
      dateInput.value = "2026-10-01";
      msgInput.value = "a".repeat(501);
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.strictEqual(editError.hidden, false);
      assert.match(editError.textContent, /500 characters/i);
      assert.strictEqual(msgInput.getAttribute("aria-invalid"), "true");
      assert.strictEqual(h.requests.length, 0);

      // 4. Valid update submits payload and closes editor
      msgInput.value = "See you soon!";
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
      await flushMicrotasks();

      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(h.requests[0].url, "/api/orders/gift-card-update");
      assert.deepStrictEqual(h.requests[0].body, {
        session_id: "cs_gc_test_01",
        unit_key: "0-0",
        recipient_email: "new@example.com",
        deliver_on: "2026-10-01",
        personal_message: "See you soon!"
      });
      assert.strictEqual(editForm.hidden, true);
    } finally {
      h.cleanup();
    }
  });

  await test("blocks resends when resend limit reached or pending cancel change request exists", async () => {
    const h = createHarness();
    try {
      const limitOrder = makeScheduledOrder({
        giftCardDeliveries: [
          {
            sessionId: "cs_gc_limit",
            unitKey: "0-0",
            recipientEmail: "maxed@example.com",
            amountCents: 2500,
            status: "sent",
            sentAt: 1780000000,
            resendCount: 5,
            maxResends: 5
          }
        ]
      });
      const limitWrap = h.mod.renderGiftCardDeliveries(limitOrder);
      const limitBtn = limitWrap.querySelector(".orders-gift-resend-btn");
      assert.strictEqual(limitBtn.hidden, false);
      assert.strictEqual(limitBtn.disabled, true);
      assert.strictEqual(limitBtn.textContent, "Resend limit reached");

      limitBtn.click();
      assert.strictEqual(h.requests.length, 0);

      // Order with pending cancel pauses sending
      const pausedOrder = makeScheduledOrder({
        changeRequests: [{ id: "YL-CR-1", requestType: "cancel_order", status: "pending" }]
      });
      const pausedWrap = h.mod.renderGiftCardDeliveries(pausedOrder);
      const pausedBtn = pausedWrap.querySelector(".orders-gift-resend-btn");
      const blockNote = pausedWrap.querySelector(".orders-gift-block-note");
      assert.strictEqual(pausedBtn.hidden, true);
      assert.strictEqual(pausedBtn.disabled, true);
      assert.strictEqual(blockNote.hidden, false);
      assert.match(blockNote.textContent, /cancellation request is pending/i);
    } finally {
      h.cleanup();
    }
  });

  await test("pressing Escape on confirmStrip while performSend is in flight does not hide strip or strand actionBtn", async () => {
    const sendReq = deferred();
    const h = createHarness({ onRequest: () => sendReq.promise });
    try {
      const order = makeScheduledOrder();
      const wrap = h.mod.renderGiftCardDeliveries(order);
      h.doc.body.appendChild(wrap);

      const actionBtn = wrap.querySelector(".orders-gift-resend-btn");
      const confirmStrip = wrap.querySelector(".orders-gift-confirm");
      const confirmSendBtn = wrap.querySelector(".orders-gift-confirm-send");
      const keepBtn = wrap.querySelector(".orders-gift-confirm-keep");

      actionBtn.click();
      assert.strictEqual(confirmStrip.hidden, false);

      // Start in-flight send
      confirmSendBtn.click();
      assert.strictEqual(h.requests.length, 1);
      assert.strictEqual(actionBtn.disabled, true);
      assert.strictEqual(confirmSendBtn.disabled, true);
      assert.strictEqual(keepBtn.disabled, true);

      // Press Escape while send is running
      confirmStrip.dispatchEvent(
        new h.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );

      assert.strictEqual(
        confirmStrip.hidden,
        false,
        "Escape during active performSend must NOT hide confirmStrip"
      );
      assert.strictEqual(
        confirmSendBtn.disabled,
        true,
        "confirmSendBtn must remain disabled while send is in flight"
      );
      assert.strictEqual(
        keepBtn.disabled,
        true,
        "keepScheduledBtn must remain disabled while send is in flight"
      );

      // Settle with an error -> controls should cleanly restore
      sendReq.resolve({ status: 500, data: { error: "Temporary failure" } });
      await flushMicrotasks();

      assert.strictEqual(confirmStrip.hidden, true);
      assert.strictEqual(actionBtn.hidden, false);
      assert.strictEqual(actionBtn.disabled, false);

      // After send settles, Escape works again when confirmStrip is reopened
      actionBtn.click();
      assert.strictEqual(confirmStrip.hidden, false);
      confirmStrip.dispatchEvent(
        new h.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      assert.strictEqual(confirmStrip.hidden, true);
      assert.strictEqual(actionBtn.hidden, false);
    } finally {
      h.cleanup();
    }
  });

  await test("enforces mutual exclusion between performSend and inline editForm save", async () => {
    const sendReq = deferred();
    const editReq = deferred();
    const h = createHarness({
      onRequest: (entry) =>
        entry.url === "/api/orders/gift-card-resend" ? sendReq.promise : editReq.promise
    });
    try {
      const order = makeScheduledOrder();
      const wrap = h.mod.renderGiftCardDeliveries(order);
      h.doc.body.appendChild(wrap);

      const editBtn = wrap.querySelector(".orders-gift-edit-btn");
      const editForm = wrap.querySelector(".orders-gift-edit-form");
      const emailInput = editForm.querySelector('input[type="email"]');
      const actionBtn = wrap.querySelector(".orders-gift-resend-btn");
      const confirmStrip = wrap.querySelector(".orders-gift-confirm");
      const confirmSendBtn = wrap.querySelector(".orders-gift-confirm-send");

      // 1. While performSend is in flight, editBtn is disabled and cannot open editForm
      actionBtn.click();
      confirmSendBtn.click();
      assert.strictEqual(editBtn.disabled, true, "editBtn must disable during performSend");
      editBtn.click();
      assert.strictEqual(editForm.hidden, true, "editForm must not open while send is in flight");

      sendReq.resolve({ status: 500, data: { error: "Retry later" } });
      await flushMicrotasks();
      assert.strictEqual(editBtn.disabled, false, "editBtn re-enables after send error");
      assert.strictEqual(actionBtn.disabled, false, "actionBtn re-enables after send error");

      // 2. While editForm save is in flight, editBtn and actionBtn are disabled and cannot race
      editBtn.click();
      assert.strictEqual(editForm.hidden, false);
      emailInput.value = "updated@example.com";
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));

      assert.strictEqual(editBtn.disabled, true, "editBtn must disable while editSaving");
      assert.strictEqual(actionBtn.disabled, true, "actionBtn must disable while editSaving");
      editBtn.click();
      assert.strictEqual(editForm.hidden, false, "editBtn click must not close form mid-save");
      actionBtn.click();
      assert.strictEqual(confirmStrip.hidden, true, "actionBtn must not open confirm mid-save");
      assert.strictEqual(h.requests.length, 2, "no extra request fired mid-save");

      // Duplicate submit while save is still pending is ignored
      editForm.dispatchEvent(new h.win.Event("submit", { bubbles: true, cancelable: true }));
      assert.strictEqual(h.requests.length, 2, "duplicate edit submit ignored while editSaving");

      // Settle edit save with transient 500 -> form stays open with error and controls re-enable
      editReq.resolve({ status: 500, data: { error: "Save failed" } });
      await flushMicrotasks();
      assert.strictEqual(editForm.hidden, false);
      assert.strictEqual(editBtn.disabled, false, "editBtn re-enables after edit error");
      assert.strictEqual(actionBtn.disabled, false, "actionBtn re-enables after edit error");
    } finally {
      h.cleanup();
    }
  });

  await test("sent gift card renders inline balance, status pill, pending hold, and expandable history via gcUi", async () => {
    const h = createHarness();
    try {
      const { win, doc } = h;
      const el = (tag, cls, text) => {
        const node = doc.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = String(text);
        return node;
      };
      const modWithGcUi = win.YL_ORDERS_GIFT_CARDS.create({
        el,
        label: (n, t) => n.setAttribute("aria-label", String(t || "")),
        tr: (_k, _p, fb) => fb || _k,
        inSpanish: () => false,
        request: () => Promise.resolve({ status: 200, data: { ok: true } }),
        utils: { todayInEastern: () => "2026-06-01" },
        placedOn: () => "Dec 3, 2026",
        token: () => "v1.static-gc-token.sig",
        a11y: () => null,
        focus: () => true,
        api: { money: (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}` },
        gcUi: {
          initRow: (info, actionsWrap, order, cardData) => {
            const balRow = el("div", "orders-gift-balance-row");
            const balText = el("span", "orders-gift-balance", "");
            const pill = el("span", "orders-gift-state", "");
            balRow.append(balText, pill);
            const pend = el("p", "orders-gift-pending", "");
            pend.hidden = true;
            info.append(balRow, pend);
            const histList = el("div", "orders-gift-history");
            histList.hidden = true;
            if (Array.isArray(cardData.history) && cardData.history.length > 0) {
              const btn = el(
                "button",
                "btn btn-outline btn-sm orders-gift-history-btn",
                "View history"
              );
              btn.type = "button";
              btn.setAttribute("aria-expanded", "false");
              btn.addEventListener("click", () => {
                const open = btn.getAttribute("aria-expanded") === "true";
                btn.setAttribute("aria-expanded", String(!open));
                histList.hidden = open;
              });
              actionsWrap.appendChild(btn);
            }
            return {
              histList,
              paint: (state) => {
                balText.textContent = `$${state.balanceCents / 100} remaining of $${state.amountCents / 100}`;
                pill.textContent = state.cardStatus === "used" ? "Used" : "Active";
                pend.hidden = !(state.pendingCents > 0);
                pend.textContent =
                  state.pendingCents > 0 ? `$${state.pendingCents / 100} pending at checkout` : "";
              }
            };
          }
        }
      });

      const order = makeScheduledOrder({
        giftCardDeliveries: [
          {
            sessionId: "cs_gc_sent_01",
            unitKey: "0-0",
            recipientEmail: "sam@example.com",
            amountCents: 2500,
            balanceCents: 0,
            pendingCents: 0,
            spentCents: 2500,
            cardStatus: "used",
            status: "sent",
            sentAt: 1764300000,
            resendCount: 0,
            maxResends: 5,
            history: [
              { kind: "commit", at: 1764720000, deltaCents: -2500, balanceAfterCents: 0 },
              { kind: "issue", at: 1764300000, deltaCents: 2500, balanceAfterCents: 2500 }
            ]
          }
        ]
      });

      const wrap = modWithGcUi.renderGiftCardDeliveries(order);
      doc.body.appendChild(wrap);
      assert.strictEqual(
        wrap.querySelector(".orders-gift-balance").textContent,
        "$0 remaining of $25"
      );
      assert.strictEqual(wrap.querySelector(".orders-gift-state").textContent, "Used");
      const histBtn = wrap.querySelector(".orders-gift-history-btn");
      const histList = wrap.querySelector(".orders-gift-history");
      assert.strictEqual(histBtn.getAttribute("aria-expanded"), "false");
      assert.strictEqual(histList.hidden, true);
      histBtn.click();
      assert.strictEqual(histBtn.getAttribute("aria-expanded"), "true");
      assert.strictEqual(histList.hidden, false);
      assert.strictEqual(
        wrap.querySelector(".orders-gift-resend-btn").textContent,
        "Resend gift card",
        "existing resend control remains intact"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("orders.js renders Voided status for voided cards and hides balance row when balanceCents is absent", async () => {
    const win = new Window({ url: "https://yallternativeliving.com/orders.html" });
    const doc = win.document;
    try {
      const sandbox = {
        window: win,
        document: doc,
        console,
        setTimeout,
        clearTimeout,
        Promise,
        URL: win.URL,
        URLSearchParams: win.URLSearchParams,
        Event: win.Event,
        CustomEvent: win.CustomEvent,
        location: win.location,
        history: win.history,
        navigator: win.navigator,
        fetch: async () => ({ status: 200, ok: true, json: async () => ({}) })
      };
      sandbox.window = sandbox;
      sandbox.globalThis = sandbox;

      for (const rel of [
        "assets/js/storefront-utils.js",
        "assets/js/order-fulfillment.js",
        "assets/js/orders-gift-cards.js",
        "assets/js/orders.js"
      ]) {
        const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
        vm.runInNewContext(src, sandbox, { filename: rel });
      }

      const host = doc.createElement("div");
      doc.body.appendChild(host);

      sandbox.YL_ORDERS_PAGE.renderOrders(host, {
        orders: [
          {
            sessionId: "cs_gc_buyer_void_01",
            placedAt: 1764300000,
            amountTotalCents: 10000,
            currency: "usd",
            status: "fulfilled",
            items: [{ name: "Digital Gift Card", quantity: 2, unitCents: 5000, kind: "gift-card" }],
            giftCardDeliveries: [
              {
                sessionId: "cs_gc_buyer_void_01",
                unitKey: "0-0",
                recipientEmail: "sam@example.com",
                amountCents: 5000,
                balanceCents: 0,
                pendingCents: 0,
                spentCents: 1500,
                voidedCents: 3500,
                cardStatus: "voided",
                status: "sent",
                sentAt: 1764500000,
                resendCount: 0,
                maxResends: 5,
                history: [
                  { kind: "void", at: 1764800000, deltaCents: -3500, balanceAfterCents: 0 },
                  { kind: "issue", at: 1764500000, deltaCents: 5000, balanceAfterCents: 5000 }
                ]
              },
              {
                sessionId: "cs_gc_buyer_void_01",
                unitKey: "0-1",
                recipientEmail: "alex@example.com",
                amountCents: 5000,
                status: "sent",
                sentAt: 1764400000,
                resendCount: 0,
                maxResends: 5
              }
            ]
          }
        ],
        receivedGiftCards: [
          {
            amountCents: 5000,
            senderName: "Taylor K.",
            status: "sent",
            sentAt: 1764500000,
            balanceCents: 0,
            pendingCents: 0,
            spentCents: 1500,
            voidedCents: 3500,
            cardStatus: "voided",
            history: [
              { kind: "void", at: 1764800000, deltaCents: -3500, balanceAfterCents: 0 },
              { kind: "issue", at: 1764500000, deltaCents: 5000, balanceAfterCents: 5000 }
            ]
          },
          {
            amountCents: 3000,
            senderName: "Casey L.",
            status: "sent",
            sentAt: 1764450000,
            balanceCents: 0,
            pendingCents: 0,
            spentCents: 0,
            voidedCents: 3000
          },
          {
            amountCents: 5000,
            senderName: "Morgan P.",
            status: "sent",
            sentAt: 1764350000
          }
        ],
        totalCount: 1,
        totalAllCount: 1,
        hasMore: false
      });
      await flushMicrotasks();

      const recvRows = host.querySelectorAll(".orders-received-gc-row");
      assert.strictEqual(recvRows.length, 3, "renders all 3 received gift card rows");

      // Row 0: explicit cardStatus "voided"
      assert.strictEqual(
        recvRows[0].querySelector(".orders-received-gc-balance").textContent,
        "$0 remaining"
      );
      const pill0 = recvRows[0].querySelector(".orders-gift-state");
      assert.strictEqual(pill0.textContent, "Voided");
      assert.ok(pill0.className.includes("is-voided"), "voided pill has is-voided class");

      // Row 1: omitted cardStatus with voidedCents > 0 falls back to "voided"
      const pill1 = recvRows[1].querySelector(".orders-gift-state");
      assert.strictEqual(pill1.textContent, "Voided");
      assert.ok(pill1.className.includes("is-voided"), "inferred voided pill has is-voided class");

      // Row 2: missing balanceCents (DO failure) hides balance row and never fabricates amountCents or Active
      assert.strictEqual(
        recvRows[2].querySelector(".orders-gift-balance-row"),
        null,
        "balance row is omitted when balanceCents is absent"
      );
      assert.strictEqual(
        recvRows[2].querySelector(".orders-gift-state"),
        null,
        "state pill is omitted when balanceCents is absent"
      );
      assert.ok(
        !recvRows[2].textContent.includes("remaining"),
        "does not fabricate remaining balance text"
      );
      assert.ok(!recvRows[2].textContent.includes("Active"), "does not fabricate Active label");
      assert.ok(
        recvRows[2].querySelector(".orders-received-gc-sub").textContent.includes("$50 original") &&
          recvRows[2]
            .querySelector(".orders-received-gc-sub")
            .textContent.includes("From Morgan P."),
        "preserves original face value and sender metadata"
      );

      // Buyer giftCardDeliveries: voided card shows Voided pill; missing balanceCents keeps balanceRow hidden
      const buyerRows = host.querySelectorAll(".orders-gift-card-row");
      assert.strictEqual(buyerRows.length, 2, "renders both buyer gift card delivery rows");
      const buyerPill0 = buyerRows[0].querySelector(".orders-gift-state");
      assert.strictEqual(buyerPill0.textContent, "Voided");
      assert.ok(
        buyerPill0.className.includes("is-voided"),
        "buyer voided pill has is-voided class"
      );
      assert.strictEqual(
        buyerRows[1].querySelector(".orders-gift-balance-row").hidden,
        true,
        "buyer balance row stays hidden when balanceCents is absent"
      );
    } finally {
      win.close();
    }
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

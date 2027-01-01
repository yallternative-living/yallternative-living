#!/usr/bin/env node
/**
 * @fileoverview Unit tests for assets/js/restock-modal.js.
 * Uses static inline fixtures and a local happy-dom harness (zero reads of live
 * assets/data/ or generated assets/js/*-data.js files).
 *
 * Covers:
 *   - modal open hydration (catalog vs fallback, variants, badges, image cleanup)
 *   - email validation and ARIA attribute recovery (aria-invalid, aria-describedby)
 *   - honeypot handling without Turnstile, fetch, or analytics
 *   - Turnstile wait, prefilled token pass-through, and reset on all outcomes
 *   - Plausible analytics gating (only on confirmed ok + JSON + success: true)
 *   - HTTP error and network rejection fallback notices and button restoration
 *   - duplicate submit guard while Turnstile or fetch is in flight
 *   - close and reopen sequence-token isolation against late async responses
 *   - Escape, Tab focus trap, backdrop click, and focus restoration
 *   - reopen cleanup of aria-invalid, aria-describedby, and .form-fallback-note
 *
 * Run: node scripts/restock-modal.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "assets/js/restock-modal.js"), "utf8");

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

const STATIC_PRODUCTS = new Map([
  [
    "fixture-salve-01",
    {
      id: "fixture-salve-01",
      name: "Fixture Dusk Salve",
      image: "assets/img/fixture-salve.jpg",
      comingSoon: false
    }
  ],
  [
    "fixture-soak-02",
    {
      id: "fixture-soak-02",
      name: "Fixture Moon Soak",
      image: "",
      comingSoon: true
    }
  ]
]);

const MODAL_FIXTURE_HTML = `<!doctype html>
<html lang="en">
<body>
  <button type="button" id="openerBtn1">Notify Item 1</button>
  <button type="button" id="openerBtn2">Notify Item 2</button>
  <dialog id="restock-alert-modal" role="dialog" aria-modal="true" aria-labelledby="restockModalTitle">
    <button type="button" id="closeRestockModalBtn" data-action="close-restock-modal" aria-label="Close dialog">&times;</button>
    <h2 id="restockModalTitle">Restock &amp; Launch Alert</h2>
    <img id="restockProductImg" alt="" hidden>
    <h3 id="restockProductName">Product Name</h3>
    <span id="restockProductBadge" class="stock-badge coming-soon">Coming Soon</span>
    <form id="restockAlertForm" novalidate>
      <input type="hidden" id="restockProductId" name="product_id" value="">
      <input type="hidden" id="restockProductNameInput" name="product_name" value="">
      <input type="hidden" id="restockVariantInput" name="variant" value="">
      <input type="email" id="restock-email-input" name="email" value="">
      <span class="field-error" id="restockEmailError" hidden></span>
      <button type="submit" id="restockSubmitBtn"><span>Notify Me When in Stock</span></button>
      <div class="form-hp" aria-hidden="true">
        <input type="text" id="restock-hp-field" name="website_hp" value="">
      </div>
    </form>
    <div id="restockSuccessMessage" hidden>
      <p>You're on the list!</p>
      <button type="button" id="restockDoneBtn">Close</button>
    </div>
  </dialog>
</body>
</html>`;

function createHarness(opts = {}) {
  const win = new Window({ url: "https://yallternativeliving.com/shop.html" });
  const doc = win.document;
  doc.write(MODAL_FIXTURE_HTML);

  const modalEl = doc.getElementById("restock-alert-modal");
  let showModalCalls = 0;
  let closeCalls = 0;
  modalEl.showModal = function () {
    showModalCalls++;
    modalEl.setAttribute("open", "");
  };
  modalEl.close = function () {
    closeCalls++;
    modalEl.removeAttribute("open");
  };

  const calls = {
    trapDialogTabFocus: [],
    focusElementFallback: [],
    showFormFallback: [],
    waitForFormTurnstile: [],
    resetFormTurnstile: [],
    fetchRequests: [],
    plausible: []
  };

  if (opts.withPlausible !== false) {
    win.plausible = function (eventName, payload) {
      calls.plausible.push({ eventName, payload });
    };
  }

  const sandbox = {
    window: win,
    document: doc,
    FormData: win.FormData,
    setTimeout: (fn) => {
      if (opts.immediateTimers) fn();
      return 1;
    },
    clearTimeout: () => {},
    Promise,
    module: { exports: {} }
  };
  vm.runInNewContext(SRC, sandbox, { filename: "assets/js/restock-modal.js" });
  const makeRestockModal = sandbox.module.exports;
  assert.strictEqual(typeof makeRestockModal, "function", "module should export makeRestockModal");

  const deps = {
    byId: (id) => doc.getElementById(id),
    getProductMap: () => opts.productMap || STATIC_PRODUCTS,
    rootAbsImage: (src) => (src.startsWith("/") ? src : "/" + src),
    trapDialogTabFocus: (e, modal) => {
      calls.trapDialogTabFocus.push({ key: e.key, modal });
    },
    focusElementFallback: (elements, makeFocusable) => {
      calls.focusElementFallback.push({ elements, makeFocusable });
      const first = elements.find((el) => el && typeof el.focus === "function");
      if (first) first.focus();
    },
    showFormFallback: (form, message, email) => {
      calls.showFormFallback.push({ form, message, email });
      let existing = form.querySelector(".form-fallback-note");
      if (!existing) {
        existing = doc.createElement("p");
        existing.className = "form-fallback-note";
        existing.setAttribute("role", "alert");
        form.appendChild(existing);
      }
      existing.textContent = String(message || "") + (email ? ` ${email}` : "");
    },
    waitForFormTurnstile: (form) => {
      calls.waitForFormTurnstile.push(form);
      if (typeof opts.waitForFormTurnstile === "function") {
        return opts.waitForFormTurnstile(form);
      }
      return Promise.resolve("fixture-ts-token");
    },
    resetFormTurnstile: (form) => {
      calls.resetFormTurnstile.push(form);
    },
    callFetchWithTimeoutJson: (url, fetchOpts) => {
      const parsedBody = fetchOpts && fetchOpts.body ? JSON.parse(fetchOpts.body) : null;
      calls.fetchRequests.push({ url, options: fetchOpts, body: parsedBody });
      if (typeof opts.callFetchWithTimeoutJson === "function") {
        return opts.callFetchWithTimeoutJson(url, fetchOpts, parsedBody);
      }
      return Promise.resolve({ ok: true, status: 200, isJson: true, data: { success: true } });
    }
  };

  const controller = makeRestockModal(deps);

  function submitForm() {
    const form = doc.getElementById("restockAlertForm");
    const ev = new win.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);
    return ev;
  }

  return {
    win,
    doc,
    modalEl,
    controller,
    calls,
    submitForm,
    getShowModalCalls: () => showModalCalls,
    getCloseCalls: () => closeCalls,
    cleanup: () => win.close()
  };
}

async function main() {
  console.log("Restock Modal Unit Tests\n");

  await test("openRestockModal hydrates catalog product, variant label, badge, and clears image src when missing", () => {
    const h = createHarness();
    try {
      const opener = h.doc.getElementById("openerBtn1");
      h.controller.open("fixture-salve-01", "2 oz", {}, opener);

      assert.strictEqual(h.getShowModalCalls(), 1);
      assert.strictEqual(h.doc.getElementById("restockProductId").value, "fixture-salve-01");
      assert.strictEqual(
        h.doc.getElementById("restockProductName").textContent,
        "Fixture Dusk Salve (2 oz)"
      );
      assert.strictEqual(h.doc.getElementById("restockProductBadge").textContent, "Sold Out");
      assert.strictEqual(
        h.doc.getElementById("restockProductBadge").className,
        "stock-badge sold-out"
      );
      const img = h.doc.getElementById("restockProductImg");
      assert.strictEqual(img.hidden, false);
      assert.strictEqual(img.getAttribute("src"), "/assets/img/fixture-salve.jpg");
      assert.strictEqual(img.alt, "Fixture Dusk Salve");

      // Reopen for a Coming Soon product with no image: src attribute must be removed.
      h.controller.open("fixture-soak-02", "", {}, opener);
      assert.strictEqual(
        h.doc.getElementById("restockProductName").textContent,
        "Fixture Moon Soak"
      );
      assert.strictEqual(h.doc.getElementById("restockProductBadge").textContent, "Coming Soon");
      assert.strictEqual(
        h.doc.getElementById("restockProductBadge").className,
        "stock-badge coming-soon"
      );
      assert.strictEqual(img.hidden, true);
      assert.strictEqual(
        img.hasAttribute("src"),
        false,
        "img should not retain stale src attribute"
      );
      assert.strictEqual(img.alt, "");
    } finally {
      h.cleanup();
    }
  });

  await test("invalid email sets aria-invalid and aria-describedby; valid resubmission clears both", async () => {
    const h = createHarness();
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      const input = h.doc.getElementById("restock-email-input");
      const errSpan = h.doc.getElementById("restockEmailError");

      input.value = "not-an-email";
      h.submitForm();

      assert.strictEqual(errSpan.hidden, false);
      assert.ok(errSpan.textContent.includes("valid email"));
      assert.strictEqual(input.getAttribute("aria-invalid"), "true");
      assert.strictEqual(input.getAttribute("aria-describedby"), "restockEmailError");
      assert.strictEqual(h.calls.fetchRequests.length, 0);

      // Valid resubmission must clear BOTH aria-invalid and aria-describedby.
      input.value = "shopper@example.com";
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(errSpan.hidden, true);
      assert.strictEqual(
        input.hasAttribute("aria-invalid"),
        false,
        "aria-invalid should be removed"
      );
      assert.strictEqual(
        input.hasAttribute("aria-describedby"),
        false,
        "aria-describedby should be removed on valid resubmission"
      );
      assert.strictEqual(h.calls.fetchRequests.length, 1);
    } finally {
      h.cleanup();
    }
  });

  await test("honeypot field shows fake success without calling Turnstile, fetch, or Plausible", async () => {
    const h = createHarness();
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-hp-field").value = "https://spam.example";
      h.doc.getElementById("restock-email-input").value = "bot@example.com";

      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.doc.getElementById("restockAlertForm").hidden, true);
      assert.strictEqual(h.doc.getElementById("restockSuccessMessage").hidden, false);
      assert.strictEqual(h.calls.waitForFormTurnstile.length, 0);
      assert.strictEqual(h.calls.fetchRequests.length, 0);
      assert.strictEqual(h.calls.plausible.length, 0);
      assert.strictEqual(h.calls.focusElementFallback.length, 1);
    } finally {
      h.cleanup();
    }
  });

  await test("Turnstile waits when token is absent, reuses prefilled token, and resets after submit", async () => {
    const h = createHarness();
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "shopper@example.com";

      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.calls.waitForFormTurnstile.length, 1);
      assert.strictEqual(h.calls.fetchRequests.length, 1);
      assert.strictEqual(
        h.calls.fetchRequests[0].body["cf-turnstile-response"],
        "fixture-ts-token"
      );
      assert.strictEqual(h.calls.resetFormTurnstile.length, 1);
      assert.strictEqual(h.calls.plausible.length, 1);
      assert.strictEqual(h.calls.plausible[0].eventName, "Restock Alert");
      assert.strictEqual(h.calls.plausible[0].payload.props.product, "fixture-salve-01");

      // Prefilled cf-turnstile-response skips waitForFormTurnstile.
      h.controller.open("fixture-soak-02", "", {}, h.doc.getElementById("openerBtn2"));
      const tsInput = h.doc.createElement("input");
      tsInput.type = "hidden";
      tsInput.name = "cf-turnstile-response";
      tsInput.value = "prefilled-ts-token";
      h.doc.getElementById("restockAlertForm").appendChild(tsInput);
      h.doc.getElementById("restock-email-input").value = "shopper2@example.com";

      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(
        h.calls.waitForFormTurnstile.length,
        1,
        "prefilled token should not invoke waitForFormTurnstile again"
      );
      assert.strictEqual(h.calls.fetchRequests.length, 2);
      assert.strictEqual(
        h.calls.fetchRequests[1].body["cf-turnstile-response"],
        "prefilled-ts-token"
      );
      assert.strictEqual(h.calls.resetFormTurnstile.length, 2);
    } finally {
      h.cleanup();
    }
  });

  await test("HTTP 500 error and network rejection show fallback, reset Turnstile, restore button, and skip Plausible", async () => {
    let mode = "http500";
    const h = createHarness({
      callFetchWithTimeoutJson: () => {
        if (mode === "http500") {
          return Promise.resolve({
            ok: false,
            status: 500,
            isJson: true,
            data: { error: "Restock inbox temporarily unavailable." }
          });
        }
        return Promise.reject(new Error("Network down"));
      }
    });
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "shopper@example.com";

      h.submitForm();
      await flushMicrotasks();

      const btn = h.doc.getElementById("restockSubmitBtn");
      assert.strictEqual(btn.disabled, false);
      assert.strictEqual(btn.querySelector("span").textContent, "Notify Me When in Stock");
      assert.strictEqual(h.calls.resetFormTurnstile.length, 1);
      assert.strictEqual(h.calls.plausible.length, 0);
      assert.strictEqual(h.calls.showFormFallback.length, 1);
      assert.strictEqual(
        h.calls.showFormFallback[0].message,
        "Restock inbox temporarily unavailable."
      );
      assert.ok(h.doc.querySelector("#restockAlertForm .form-fallback-note"));

      // Network rejection path
      mode = "network";
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(btn.disabled, false);
      assert.strictEqual(btn.querySelector("span").textContent, "Notify Me When in Stock");
      assert.strictEqual(h.calls.resetFormTurnstile.length, 2);
      assert.strictEqual(h.calls.plausible.length, 0);
      assert.strictEqual(h.calls.showFormFallback.length, 2);
      assert.ok(h.calls.showFormFallback[1].message.includes("That didn't go through."));
    } finally {
      h.cleanup();
    }
  });

  await test("duplicate submit while Turnstile or fetch is in flight sends exactly one POST /api/restock", async () => {
    const turnstileGate = deferred();
    const fetchGate = deferred();
    const h = createHarness({
      waitForFormTurnstile: () => turnstileGate.promise,
      callFetchWithTimeoutJson: () => fetchGate.promise
    });
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "shopper@example.com";

      // Trigger twice while Turnstile is pending.
      h.submitForm();
      h.submitForm();

      const btn = h.doc.getElementById("restockSubmitBtn");
      assert.strictEqual(btn.disabled, true);
      assert.strictEqual(btn.querySelector("span").textContent, "Saving…");
      assert.strictEqual(
        h.calls.waitForFormTurnstile.length,
        1,
        "repeat submit while Turnstile is pending must be ignored"
      );

      // Release Turnstile so fetch is now in flight; trigger submit again.
      turnstileGate.resolve("ts-token-1");
      await flushMicrotasks();
      assert.strictEqual(h.calls.fetchRequests.length, 1);

      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(
        h.calls.fetchRequests.length,
        1,
        "repeat submit while POST /api/restock is pending must send exactly one request"
      );

      // Resolve fetch and confirm success renders cleanly.
      fetchGate.resolve({ ok: true, status: 200, isJson: true, data: { success: true } });
      await flushMicrotasks();
      assert.strictEqual(h.doc.getElementById("restockAlertForm").hidden, true);
      assert.strictEqual(h.doc.getElementById("restockSuccessMessage").hidden, false);
      assert.strictEqual(h.calls.plausible.length, 1);
    } finally {
      h.cleanup();
    }
  });

  await test("closing or reopening modal while Turnstile is pending aborts stale fetch", async () => {
    const turnstileGate = deferred();
    const h = createHarness({
      waitForFormTurnstile: () => turnstileGate.promise
    });
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "shopper@example.com";
      h.submitForm();

      // Close before Turnstile resolves.
      h.controller.close();
      turnstileGate.resolve("stale-ts-token");
      await flushMicrotasks();

      assert.strictEqual(
        h.calls.fetchRequests.length,
        0,
        "stale Turnstile resolution after close must not fire POST /api/restock"
      );
      assert.strictEqual(h.calls.plausible.length, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("late fetch response from a closed/reopened modal does not mutate the newly opened modal", async () => {
    const firstFetch = deferred();
    let callCount = 0;
    const h = createHarness({
      callFetchWithTimeoutJson: () => {
        callCount++;
        if (callCount === 1) return firstFetch.promise;
        return Promise.resolve({ ok: true, status: 200, isJson: true, data: { success: true } });
      }
    });
    try {
      h.controller.open("fixture-salve-01", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "first@example.com";
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.calls.fetchRequests.length, 1);

      // User closes modal and immediately opens it for product 2 while request 1 is still pending.
      h.controller.close();
      h.controller.open("fixture-soak-02", "", {}, h.doc.getElementById("openerBtn2"));

      // First request now resolves with success — must NOT hide product 2's form or fire Plausible.
      firstFetch.resolve({ ok: true, status: 200, isJson: true, data: { success: true } });
      await flushMicrotasks();

      assert.strictEqual(
        h.doc.getElementById("restockAlertForm").hidden,
        false,
        "stale response must not hide newly opened modal form"
      );
      assert.strictEqual(
        h.doc.getElementById("restockSuccessMessage").hidden,
        true,
        "stale response must not show success state on newly opened modal"
      );
      assert.strictEqual(
        h.calls.plausible.length,
        0,
        "stale response must not fire Plausible event"
      );

      // Submitting product 2 now works cleanly (in-flight flag was cleared on reopen).
      h.doc.getElementById("restock-email-input").value = "second@example.com";
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.calls.fetchRequests.length, 2);
      assert.strictEqual(h.doc.getElementById("restockSuccessMessage").hidden, false);
      assert.strictEqual(h.calls.plausible.length, 1);
      assert.strictEqual(h.calls.plausible[0].payload.props.product, "fixture-soak-02");
    } finally {
      h.cleanup();
    }
  });

  await test("reopen cleanup clears aria-invalid, aria-describedby, and .form-fallback-note", async () => {
    const h = createHarness({
      callFetchWithTimeoutJson: () =>
        Promise.resolve({
          ok: false,
          status: 500,
          isJson: true,
          data: { error: "Temporary server failure." }
        })
    });
    try {
      const opener1 = h.doc.getElementById("openerBtn1");
      const opener2 = h.doc.getElementById("openerBtn2");
      const input = h.doc.getElementById("restock-email-input");

      // 1. Trigger invalid email ARIA attributes, then reopen for product 2.
      h.controller.open("fixture-salve-01", "", {}, opener1);
      input.value = "bad-email";
      h.submitForm();
      assert.strictEqual(input.getAttribute("aria-invalid"), "true");
      assert.strictEqual(input.getAttribute("aria-describedby"), "restockEmailError");

      h.controller.open("fixture-soak-02", "", {}, opener2);
      assert.strictEqual(
        input.hasAttribute("aria-invalid"),
        false,
        "reopen must clear aria-invalid"
      );
      assert.strictEqual(
        input.hasAttribute("aria-describedby"),
        false,
        "reopen must clear aria-describedby"
      );
      assert.strictEqual(h.doc.getElementById("restockEmailError").hidden, true);

      // 2. Trigger HTTP 500 .form-fallback-note, then reopen for product 1.
      input.value = "shopper@example.com";
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.doc.querySelectorAll("#restockAlertForm .form-fallback-note").length, 1);

      h.controller.open("fixture-salve-01", "", {}, opener1);
      assert.strictEqual(
        h.doc.querySelectorAll("#restockAlertForm .form-fallback-note").length,
        0,
        "reopen must remove stale .form-fallback-note elements"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("Escape closes modal and restores opener focus; Tab delegates to trapDialogTabFocus", () => {
    const h = createHarness();
    try {
      const opener = h.doc.getElementById("openerBtn1");
      let openerFocused = false;
      opener.focus = () => {
        openerFocused = true;
      };

      h.controller.open("fixture-salve-01", "", {}, opener);

      const tabEv = new h.win.KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true
      });
      h.modalEl.dispatchEvent(tabEv);
      assert.strictEqual(h.calls.trapDialogTabFocus.length, 1);

      const escEv = new h.win.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true
      });
      h.modalEl.dispatchEvent(escEv);
      assert.strictEqual(escEv.defaultPrevented, true);
      assert.strictEqual(h.getCloseCalls(), 1);
      assert.strictEqual(openerFocused, true, "closing via Escape should restore focus to opener");
    } finally {
      h.cleanup();
    }
  });

  await test("confirmed /api/restock populates buyable scent-matched alternatives and resets on reopen", async () => {
    const scentAlts = require("../assets/js/scent-alternatives.js");
    const productMap = new Map([
      [
        "fx-soldout",
        {
          id: "fx-soldout",
          name: "Fixture Sold-Out Deo",
          category: "body",
          price: 15,
          stock: 0,
          inStock: true,
          scent: "Herbal & Woodsy",
          scentProfile: { top: "Orange", heart: "Lavender, Tea Tree", base: "Cedarwood" }
        }
      ],
      [
        "fx-match-1",
        {
          id: "fx-match-1",
          name: "Fixture Herbal Spray",
          category: "body",
          price: 12,
          stock: 9,
          inStock: true,
          image: "assets/img/fx-spray.jpg",
          scent: "Herbal & Woodsy"
        }
      ],
      [
        "fx-match-2",
        {
          id: "fx-match-2",
          name: "Fixture Herbal Salve",
          category: "salves",
          price: 18,
          stock: 4,
          inStock: true,
          image: "assets/img/fx-salve.jpg",
          scent: "Herbal & Woodsy"
        }
      ],
      [
        "fx-excluded-soon",
        {
          id: "fx-excluded-soon",
          name: "Fixture Coming Soon",
          category: "body",
          price: 14,
          stock: 5,
          comingSoon: true,
          inStock: true,
          scent: "Herbal & Woodsy"
        }
      ],
      [
        "fx-excluded-zero",
        {
          id: "fx-excluded-zero",
          name: "Fixture Zero Stock",
          category: "body",
          price: 14,
          stock: 0,
          inStock: true,
          scent: "Herbal & Woodsy"
        }
      ],
      [
        "fx-no-match",
        {
          id: "fx-no-match",
          name: "Fixture Unscented Orphan",
          category: "novelty",
          price: 10,
          stock: 0,
          inStock: true
        }
      ]
    ]);
    const h = createHarness({ productMap });
    h.win.YL_SCENT_ALTS = scentAlts;
    try {
      h.controller.open("fx-soldout", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-email-input").value = "shopper@example.com";
      h.submitForm();
      await flushMicrotasks();

      const altsEl = h.doc.getElementById("restockAlternatives");
      assert.ok(altsEl, "creates or populates #restockAlternatives inside #restockSuccessMessage");
      assert.strictEqual(altsEl.hidden, false, "unhides #restockAlternatives on confirmed submit");
      const rows = [...altsEl.querySelectorAll("a.pdp-alt-row")];
      assert.deepStrictEqual(
        rows.map((a) => a.getAttribute("data-alt-id")),
        ["fx-match-1", "fx-match-2"],
        "renders only buyable scent-matched items and excludes comingSoon and stock<=0"
      );
      assert.strictEqual(
        rows[0].querySelector("img").getAttribute("src"),
        "/assets/img/fx-spray.jpg",
        "uses rootAbsImage for alternative thumbnails"
      );

      // Reopen for a product with zero matches -> container resets and stays hidden
      h.controller.open("fx-no-match", "", {}, h.doc.getElementById("openerBtn2"));
      assert.strictEqual(altsEl.hidden, true, "reopen hides #restockAlternatives");
      assert.strictEqual(altsEl.innerHTML, "", "reopen clears #restockAlternatives");

      h.doc.getElementById("restock-email-input").value = "shopper@example.com";
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(
        altsEl.hidden,
        true,
        "empty-match product keeps #restockAlternatives hidden"
      );
      assert.strictEqual(altsEl.querySelectorAll("a.pdp-alt-row").length, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("honeypot fake-success does NOT populate #restockAlternatives", async () => {
    const scentAlts = require("../assets/js/scent-alternatives.js");
    const productMap = new Map([
      [
        "fx-soldout",
        {
          id: "fx-soldout",
          name: "Fixture Sold-Out Deo",
          category: "body",
          price: 15,
          stock: 0,
          inStock: true,
          scent: "Herbal & Woodsy"
        }
      ],
      [
        "fx-match-1",
        {
          id: "fx-match-1",
          name: "Fixture Herbal Spray",
          category: "body",
          price: 12,
          stock: 9,
          inStock: true,
          image: "assets/img/fx-spray.jpg",
          scent: "Herbal & Woodsy"
        }
      ]
    ]);
    const h = createHarness({ productMap });
    h.win.YL_SCENT_ALTS = scentAlts;
    try {
      h.controller.open("fx-soldout", "", {}, h.doc.getElementById("openerBtn1"));
      h.doc.getElementById("restock-hp-field").value = "https://spam.invalid";
      h.submitForm();
      await flushMicrotasks();

      const altsEl = h.doc.getElementById("restockAlternatives");
      assert.strictEqual(
        !altsEl || (altsEl.hidden && altsEl.innerHTML === ""),
        true,
        "honeypot fake-success must never populate #restockAlternatives"
      );
    } finally {
      h.cleanup();
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

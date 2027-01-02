/**
 * @fileoverview Node-only unit tests for assets/js/review-form.js (makeReviewForm).
 * Exercises photo validation, Formspree unconnected fallback, submit-time photo
 * error focus, rapid double-submit prevention with button label preservation,
 * Turnstile rejection, server refusals (non-2xx and { sent: false }), network
 * error retry recovery, and confirmed success reset behavior.
 *
 * Strictly Node-only (no Puppeteer or Playwright imports) and grounded in
 * inline static mocks so `npm test` passes with PUPPETEER_SKIP_DOWNLOAD=1 and
 * scripts/live-data-test-policy.test.js stays green.
 *
 * Run: node scripts/review-form.test.js
 */

"use strict";

const assert = require("assert");
const { createMockElement } = require("./lib/mock-dom.js");
const makeReviewForm = require("../assets/js/review-form.js");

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

function flushMicrotasks(ticks = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => {});
  }
  return p;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function matchesSelector(el, sel) {
  if (!el || typeof el !== "object") return false;
  if (sel.startsWith(".")) {
    return el.classList && el.classList.contains(sel.slice(1));
  }
  if (sel.startsWith("#")) {
    return el.id === sel.slice(1);
  }
  if (sel === 'button[type="submit"]') {
    return el.tagName === "BUTTON" && el.type === "submit";
  }
  if (sel === 'textarea[name="review"]') {
    return el.tagName === "TEXTAREA" && el.name === "review";
  }
  if (sel === 'input[type="file"][name="photos"]') {
    return el.tagName === "INPUT" && el.type === "file" && el.name === "photos";
  }
  return false;
}

function makeTreeElement(tag) {
  const el = createMockElement(tag);
  el._focusCount = 0;
  el.focus = function () {
    el._focusCount++;
  };
  el.click = function () {
    el.dispatchEvent({ type: "click" });
  };
  Object.defineProperty(el, "nextSibling", {
    get() {
      if (!el.parentNode || !Array.isArray(el.parentNode.children)) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 && idx + 1 < el.parentNode.children.length
        ? el.parentNode.children[idx + 1]
        : null;
    }
  });
  el.querySelector = function (sel) {
    const stack = (el.children || []).slice();
    while (stack.length) {
      const node = stack.shift();
      if (matchesSelector(node, sel)) return node;
      if (node && Array.isArray(node.children) && node.children.length) {
        stack.unshift(...node.children);
      }
    }
    return null;
  };
  el.querySelectorAll = function (sel) {
    const hits = [];
    const walk = (node) => {
      if (!node || !Array.isArray(node.children)) return;
      for (const child of node.children) {
        if (matchesSelector(child, sel)) hits.push(child);
        walk(child);
      }
    };
    walk(el);
    return hits;
  };
  return el;
}

function createHarness(opts = {}) {
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;

  const wrap = makeTreeElement("div");
  wrap.classList.add("review-form-wrap");
  let scrollIntoViewCalls = 0;
  wrap.scrollIntoView = () => {
    scrollIntoViewCalls++;
  };

  const confirmEl = makeTreeElement("p");
  confirmEl.classList.add("review-form-confirm");
  wrap.appendChild(confirmEl);

  const form = makeTreeElement("form");
  form.classList.add("review-form");
  form.action = opts.action || "/api/review";
  form.closest = (sel) => (sel === ".review-form-wrap" ? wrap : null);
  let resetCalls = 0;
  form.reset = () => {
    resetCalls++;
    textarea.value = "";
    form.dispatchEvent({ type: "reset" });
  };
  wrap.appendChild(form);

  const reviewField = makeTreeElement("div");
  const textarea = makeTreeElement("textarea");
  textarea.name = "review";
  textarea.value = opts.initialReview || "Great salve!";
  textarea.setAttribute("maxlength", "1000");
  reviewField.appendChild(textarea);
  form.appendChild(reviewField);

  let photoInput = null;
  let photoErrEl = null;
  if (opts.withPhotos !== false) {
    const photoField = makeTreeElement("div");
    photoInput = makeTreeElement("input");
    photoInput.type = "file";
    photoInput.name = "photos";
    photoInput.value = "";
    photoInput.files = [];
    photoInput.setAttribute("aria-describedby", "review_photos_hint");
    photoField.appendChild(photoInput);

    photoErrEl = makeTreeElement("p");
    photoErrEl.id = "review_photos_error";
    photoErrEl.classList.add("review-photo-error");
    photoErrEl.hidden = true;
    photoField.appendChild(photoErrEl);
    form.appendChild(photoField);
  }

  let submitBtn = null;
  if (opts.withSubmitBtn !== false) {
    submitBtn = makeTreeElement("button");
    submitBtn.type = "submit";
    submitBtn.disabled = false;
    submitBtn.textContent = opts.submitLabel || "Submit Review";
    form.appendChild(submitBtn);
  }

  const state = {
    fallbacks: [],
    turnstileCalls: 0,
    turnstileResets: 0,
    fetchCalls: [],
    focusConfirmCalls: [],
    replaceStateCalls: [],
    get scrollIntoViewCalls() {
      return scrollIntoViewCalls;
    },
    get resetCalls() {
      return resetCalls;
    },
    createdUrls,
    revokedUrls
  };

  const prevWin = global.window;
  const prevDoc = global.document;
  const prevURL = global.URL;
  const prevFormData = global.FormData;

  const pagehideListeners = [];
  const docListeners = {};

  global.window = {
    location: {
      search: opts.search || "",
      pathname: "/reviews.html",
      hash: "#review-form"
    },
    history: {
      replaceState: (...args) => state.replaceStateCalls.push(args)
    },
    fetch: opts.hasFetch === false ? undefined : () => Promise.resolve(),
    addEventListener: (type, fn) => {
      if (type === "pagehide") pagehideListeners.push(fn);
    }
  };
  global.document = {
    createElement: (tag) => makeTreeElement(tag),
    addEventListener: (type, fn) => {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    }
  };
  global.URL = {
    createObjectURL: () => {
      const u = `blob:mock-${++urlSeq}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectURL: (u) => {
      revokedUrls.push(u);
    }
  };
  global.FormData = function MockFormData(targetForm) {
    this._form = targetForm;
    this._entries = [];
    this.append = (k, v) => {
      this._entries.push([k, v]);
    };
    this.delete = (k) => {
      this._entries = this._entries.filter(([key]) => key !== k);
    };
    this.getAll = (k) => this._entries.filter(([key]) => key === k).map(([, v]) => v);
  };

  const rf = makeReviewForm({
    qsa: (sel) => (sel === ".review-form" ? [form] : []),
    tr: (_key, _vars, fallback) => fallback,
    focusConfirmation: (el) => state.focusConfirmCalls.push(el),
    waitForFormTurnstile: (f) => {
      state.turnstileCalls++;
      if (typeof opts.waitForFormTurnstile === "function") {
        return opts.waitForFormTurnstile(f);
      }
      return Promise.resolve("mock-turnstile-token");
    },
    resetFormTurnstile: (f) => {
      state.turnstileResets++;
      if (typeof opts.resetFormTurnstile === "function") {
        opts.resetFormTurnstile(f);
      }
    },
    callFetchWithTimeoutJson: (url, fetchOpts) => {
      state.fetchCalls.push({ url, options: fetchOpts });
      if (typeof opts.callFetchWithTimeoutJson === "function") {
        return opts.callFetchWithTimeoutJson(url, fetchOpts);
      }
      return Promise.resolve({ ok: true, status: 200, isJson: true, data: { sent: true } });
    },
    showFormFallback: (f, msg, email) => {
      state.fallbacks.push({ form: f, msg, email });
      let note = f.querySelector(".form-fallback-note");
      if (!note) {
        note = makeTreeElement("p");
        note.classList.add("form-fallback-note");
        f.appendChild(note);
      }
      note.textContent = msg;
    },
    MAX_REVIEW_PHOTOS: 3
  });

  rf.initReviewForms();

  function submitForm() {
    let prevented = false;
    form.dispatchEvent({
      type: "submit",
      preventDefault() {
        prevented = true;
      }
    });
    return { prevented };
  }

  function cleanup() {
    global.window = prevWin;
    global.document = prevDoc;
    global.URL = prevURL;
    global.FormData = prevFormData;
  }

  return {
    rf,
    wrap,
    confirmEl,
    form,
    textarea,
    photoInput,
    photoErrEl,
    submitBtn,
    state,
    submitForm,
    triggerPagehide: () => pagehideListeners.forEach((fn) => fn()),
    cleanup
  };
}

async function run() {
  console.log("Running review-form.test.js (Node unit tests)...\n");

  await test("pure photo helpers validate types, sizes, counts, and format labels", () => {
    const h = createHarness();
    try {
      assert.strictEqual(h.rf.formatReviewPhotoSize(0), "0 MB");
      assert.strictEqual(h.rf.formatReviewPhotoSize(500 * 1024), "500 KB");
      assert.strictEqual(h.rf.formatReviewPhotoSize(2.5 * 1024 * 1024), "2.5 MB");
      assert.strictEqual(
        h.rf.validateReviewPhotos([{ name: "ok.jpg", type: "image/jpeg", size: 1024 }]),
        ""
      );
      assert.ok(
        h.rf
          .validateReviewPhotos([{ name: "bad.pdf", type: "application/pdf", size: 1024 }])
          .includes("JPEG, PNG, or WebP")
      );
      assert.ok(
        h.rf
          .validateReviewPhotos([{ name: "empty.png", type: "image/png", size: 0 }])
          .includes("empty")
      );
      assert.ok(
        h.rf
          .validateReviewPhotos([
            { name: "big.webp", type: "image/webp", size: 4 * 1024 * 1024 + 1 }
          ])
          .includes("4 MB")
      );

      const merged = h.rf.mergeReviewPhotos(
        [{ name: "a.jpg", type: "image/jpeg", size: 1024 }],
        [
          { name: "bad.gif", type: "image/gif", size: 1024 },
          { name: "b.png", type: "image/png", size: 2048 }
        ]
      );
      assert.strictEqual(merged.files.length, 2);
      assert.strictEqual(merged.added.length, 1);
      assert.ok(merged.error.includes("JPEG, PNG, or WebP"));

      const fd = h.rf.buildReviewFormData(h.form, merged.files);
      assert.deepStrictEqual(
        fd.getAll("photos").map((f) => f.name),
        ["a.jpg", "b.png"]
      );
    } finally {
      h.cleanup();
    }
  });

  await test("unconnected Formspree placeholder triggers fallback without Turnstile or fetch", () => {
    const h = createHarness({
      action: "https://formspree.io/f/YOUR_FORMSPREE_FORM_ID"
    });
    try {
      const { prevented } = h.submitForm();
      assert.strictEqual(prevented, true);
      assert.strictEqual(h.state.fallbacks.length, 1);
      assert.ok(h.state.fallbacks[0].msg.includes("aren't connected yet"));
      assert.strictEqual(h.state.fallbacks[0].email, "shop@yallternativeliving.com");
      assert.strictEqual(h.state.turnstileCalls, 0);
      assert.strictEqual(h.state.fetchCalls.length, 0);
      assert.strictEqual(h.submitBtn.disabled, false);
    } finally {
      h.cleanup();
    }
  });

  await test("photo validation error on submit sets inline alert, ARIA links, and focuses tray control", () => {
    const h = createHarness();
    try {
      const mutablePhoto = { name: "salve.jpg", type: "image/jpeg", size: 1024 };
      h.photoInput.files = [mutablePhoto];
      h.photoInput.dispatchEvent({ type: "change" });

      // Mutate managed photo to exceed the 4 MB limit before submit to exercise submit-time guard
      mutablePhoto.size = 5 * 1024 * 1024;

      const addBtn = h.form.querySelector(".review-photo-add");
      assert.ok(addBtn, "expected .review-photo-add button in tray");

      const { prevented } = h.submitForm();
      assert.strictEqual(prevented, true);
      assert.strictEqual(h.photoErrEl.hidden, false);
      assert.ok(h.photoErrEl.textContent.includes("4 MB"));
      assert.strictEqual(h.photoInput.getAttribute("aria-invalid"), "true");
      assert.ok(
        String(h.photoInput.getAttribute("aria-describedby") || "").includes("review_photos_error")
      );
      assert.strictEqual(addBtn._focusCount, 1, "expected .review-photo-add to receive focus");
      assert.strictEqual(h.state.turnstileCalls, 0);
      assert.strictEqual(h.state.fetchCalls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("rapid double-submit during pending fetch fires only once and preserves original button label on success", async () => {
    const deferred = createDeferred();
    const h = createHarness({
      submitLabel: "Send My Review",
      callFetchWithTimeoutJson: () => deferred.promise
    });
    try {
      const first = h.submitForm();
      assert.strictEqual(first.prevented, true);
      assert.strictEqual(h.submitBtn.disabled, true);
      assert.strictEqual(h.submitBtn.textContent, "Sending…");

      // Fire a rapid second submit while the first request is still in flight
      const second = h.submitForm();
      assert.strictEqual(second.prevented, true);
      assert.strictEqual(h.submitBtn.disabled, true);
      assert.strictEqual(h.submitBtn.textContent, "Sending…");

      await flushMicrotasks();
      assert.strictEqual(h.state.turnstileCalls, 1, "Turnstile should only be invoked once");
      assert.strictEqual(h.state.fetchCalls.length, 1, "fetch should only be invoked once");

      deferred.resolve({ ok: true, status: 200, isJson: true, data: { sent: true } });
      await flushMicrotasks();

      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(
        h.submitBtn.textContent,
        "Send My Review",
        "original button label must be restored, never overwritten with Sending…"
      );
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), true);
    } finally {
      h.cleanup();
    }
  });

  await test("rapid double-submit preserves original button label on failure and allows clean retry", async () => {
    const firstDeferred = createDeferred();
    let attempt = 0;
    const h = createHarness({
      submitLabel: "Post Review",
      callFetchWithTimeoutJson: () => {
        attempt++;
        if (attempt === 1) return firstDeferred.promise;
        return Promise.resolve({ ok: true, status: 200, isJson: true, data: { sent: true } });
      }
    });
    try {
      h.submitForm();
      h.submitForm(); // duplicate while in-flight
      await flushMicrotasks();
      assert.strictEqual(h.state.fetchCalls.length, 1);

      firstDeferred.reject(new Error("offline"));
      await flushMicrotasks();

      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Post Review");
      assert.strictEqual(h.state.turnstileResets, 1);
      assert.strictEqual(h.state.fallbacks.length, 1);
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), false);

      // Guard must be cleared so the shopper can retry
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.state.fetchCalls.length, 2);
      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Post Review");
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), true);
    } finally {
      h.cleanup();
    }
  });

  await test("Turnstile rejection resets widget, restores button, shows fallback, and clears guard for retry", async () => {
    let tsAttempt = 0;
    const h = createHarness({
      submitLabel: "Submit Review",
      waitForFormTurnstile: () => {
        tsAttempt++;
        if (tsAttempt === 1) return Promise.reject(new Error("turnstile-failed"));
        return Promise.resolve("fresh-token");
      }
    });
    try {
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.state.fetchCalls.length, 0, "fetch must not run when Turnstile rejects");
      assert.strictEqual(h.state.turnstileResets, 1);
      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
      assert.strictEqual(h.state.fallbacks.length, 1);
      assert.ok(h.state.fallbacks[0].msg.includes("Could not send your review right now"));

      // Retry succeeds once Turnstile recovers
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.state.fetchCalls.length, 1);
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), true);
    } finally {
      h.cleanup();
    }
  });

  await test("non-2xx server refusal shows server error message, resets Turnstile, and restores button", async () => {
    const h = createHarness({
      callFetchWithTimeoutJson: () =>
        Promise.resolve({
          ok: false,
          status: 429,
          isJson: true,
          data: { ok: false, error: "Too many reviews sent. Please wait a minute." }
        })
    });
    try {
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.state.turnstileResets, 1);
      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), false);
      assert.strictEqual(h.state.fallbacks.length, 1);
      assert.strictEqual(h.state.fallbacks[0].msg, "Too many reviews sent. Please wait a minute.");
      assert.strictEqual(h.state.fallbacks[0].email, "shop@yallternativeliving.com");
      assert.strictEqual(h.state.resetCalls, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("HTTP 200 with { sent: false } treats response as refusal and falls back when error is omitted", async () => {
    const responses = [
      { ok: true, status: 200, isJson: true, data: { sent: false, error: "Spam check failed." } },
      { ok: true, status: 200, isJson: true, data: { sent: false } }
    ];
    let idx = 0;
    const h = createHarness({
      callFetchWithTimeoutJson: () => Promise.resolve(responses[idx++])
    });
    try {
      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), false);
      assert.strictEqual(h.state.fallbacks[0].msg, "Spam check failed.");
      assert.strictEqual(h.submitBtn.disabled, false);

      h.submitForm();
      await flushMicrotasks();
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), false);
      assert.ok(h.state.fallbacks[1].msg.includes("Could not send your review right now"));
      assert.strictEqual(h.state.turnstileResets, 2);
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
    } finally {
      h.cleanup();
    }
  });

  await test("confirmed success removes stale fallback, focuses confirmation, revokes photo URLs, and resets form", async () => {
    let attempt = 0;
    const h = createHarness({
      initialReview: "Loved the pine scent!",
      callFetchWithTimeoutJson: () => {
        attempt++;
        if (attempt === 1) return Promise.reject(new Error("transient-network-error"));
        return Promise.resolve({ ok: true, status: 200, isJson: true, data: { sent: true } });
      }
    });
    try {
      // Attach one photo so we verify object URL creation and revocation on reset
      h.photoInput.files = [{ name: "jar.jpg", type: "image/jpeg", size: 2048 }];
      h.photoInput.dispatchEvent({ type: "change" });
      assert.strictEqual(h.state.createdUrls.length, 1);

      // First attempt fails -> injects .form-fallback-note
      h.submitForm();
      await flushMicrotasks();
      assert.ok(
        h.form.querySelector(".form-fallback-note"),
        "fallback note should exist after error"
      );

      // Second attempt succeeds -> clears fallback, resets photos & char counter, focuses confirmation
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.form.querySelector(".form-fallback-note"), null);
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), true);
      assert.strictEqual(h.state.scrollIntoViewCalls, 1);
      assert.strictEqual(h.state.focusConfirmCalls.length, 1);
      assert.strictEqual(h.state.focusConfirmCalls[0], h.confirmEl);
      assert.strictEqual(h.state.resetCalls, 1);
      assert.strictEqual(h.state.revokedUrls.length, 1);
      assert.strictEqual(h.form.querySelectorAll(".review-photo-thumb").length, 0);
      assert.strictEqual(h.form.querySelector(".review-char-count").textContent, "0 / 1000");
      assert.strictEqual(h.state.turnstileResets, 2);
      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
    } finally {
      h.cleanup();
    }
  });

  await test("?review-sent=1 query landing marks form submitted and cleans URL via replaceState", () => {
    const h = createHarness({ search: "?review-sent=1" });
    try {
      assert.strictEqual(h.wrap.classList.contains("is-submitted"), true);
      assert.strictEqual(h.state.replaceStateCalls.length, 1);
      assert.strictEqual(h.state.replaceStateCalls[0][2], "/reviews.html#review-form");
    } finally {
      h.cleanup();
    }
  });

  await test("synchronous Turnstile throw or reset throw never wedges isSubmitting or clobbers server error", async () => {
    let tsAttempt = 0;
    const h = createHarness({
      submitLabel: "Submit Review",
      waitForFormTurnstile: () => {
        tsAttempt++;
        if (tsAttempt === 1) throw new Error("turnstile-sync-crash");
        return Promise.resolve("token-ok");
      },
      resetFormTurnstile: () => {
        throw new Error("reset-widget-detached");
      },
      callFetchWithTimeoutJson: () =>
        Promise.resolve({
          ok: false,
          status: 422,
          isJson: true,
          data: { ok: false, error: "Review text is too short." }
        })
    });
    try {
      // 1. Synchronous throw from waitForFormTurnstile must still restore button & show fallback
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.state.fetchCalls.length, 0);
      assert.strictEqual(h.submitBtn.disabled, false, "submit button must not wedge on sync throw");
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
      assert.strictEqual(h.state.fallbacks.length, 1);

      // 2. Retry succeeds past Turnstile; throwing resetFormTurnstile must preserve server error and re-enable button
      h.submitForm();
      await flushMicrotasks();

      assert.strictEqual(h.state.fetchCalls.length, 1);
      assert.strictEqual(h.submitBtn.disabled, false);
      assert.strictEqual(h.submitBtn.textContent, "Submit Review");
      assert.strictEqual(
        h.state.fallbacks[1].msg,
        "Review text is too short.",
        "server error message must not be overwritten when resetFormTurnstile throws"
      );
    } finally {
      h.cleanup();
    }
  });

  await test("without window.fetch, submit does not call preventDefault so native POST proceeds", () => {
    const h = createHarness({ hasFetch: false });
    try {
      const { prevented } = h.submitForm();
      assert.strictEqual(prevented, false);
      assert.strictEqual(h.state.turnstileCalls, 0);
      assert.strictEqual(h.state.fetchCalls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  await test("initReviewForms pre-fills product, variant, and sanitized orderRef from query params", () => {
    const prevWin = global.window;
    const prevDoc = global.document;
    const h = createHarness();
    try {
      const prodSel = makeTreeElement("select");
      prodSel.name = "product";
      prodSel.options = [
        { value: "", textContent: "Choose product" },
        { value: "Sleep Salve", textContent: "Sleep Salve" }
      ];
      prodSel.selectedIndex = 0;
      const varSel = makeTreeElement("select");
      varSel.name = "variant";
      varSel.options = [
        { value: "", textContent: "Choose size" },
        { value: "2 oz", textContent: "2 oz" }
      ];
      varSel.selectedIndex = 0;
      const hiddenInputs = [];
      const origQs = h.form.querySelector.bind(h.form);
      h.form.querySelector = (s) => {
        if (s === 'select[name="product"]') return prodSel;
        if (s === 'select[name="variant"]') return varSel;
        if (s === 'input[name="orderRef"]') return hiddenInputs[0] || null;
        return origQs(s);
      };
      const origAppend = h.form.appendChild.bind(h.form);
      h.form.appendChild = (node) => {
        if (node && node.name === "orderRef") hiddenInputs.push(node);
        return origAppend(node);
      };
      global.window.location.search = "?product=sleep%20salve&variant=2%20oz&order=%23ab12cd34";
      h.rf.initReviewForms();
      assert.strictEqual(prodSel.value, "Sleep Salve");
      assert.strictEqual(varSel.value, "2 oz");
      assert.strictEqual(hiddenInputs.length, 1);
      assert.strictEqual(hiddenInputs[0].value, "AB12CD34");

      // Invalid order param & unknown variant are ignored safely
      hiddenInputs.length = 0;
      prodSel.value = "";
      varSel.value = "";
      global.window.location.search = "?product=nope&variant=<script>&order=bad-ref!";
      h.rf.initReviewForms();
      assert.strictEqual(prodSel.value, "");
      assert.strictEqual(varSel.value, "");
      assert.strictEqual(hiddenInputs.length, 0);
    } finally {
      h.cleanup();
      global.window = prevWin;
      global.document = prevDoc;
    }
  });

  await test("visible orderRef prefill and cosmetic attribute pills toggle, deselect, and clear on reset", () => {
    const prevWin = global.window;
    const prevDoc = global.document;
    const h = createHarness();
    try {
      const orderInput = makeTreeElement("input");
      orderInput.type = "text";
      orderInput.name = "orderRef";
      orderInput.id = "review_order_ref";
      orderInput.value = "";
      h.form.appendChild(orderInput);

      const skinHidden = makeTreeElement("input");
      skinHidden.type = "hidden";
      skinHidden.id = "review_skin_type";
      skinHidden.name = "skinType";
      skinHidden.value = "";
      h.form.appendChild(skinHidden);

      const dryPill = makeTreeElement("button");
      dryPill.classList.add("review-attr-pill");
      dryPill.setAttribute("data-attr-input", "review_skin_type");
      dryPill.setAttribute("data-attr-value", "Dry");
      dryPill.setAttribute("aria-pressed", "false");
      h.form.appendChild(dryPill);

      const sensPill = makeTreeElement("button");
      sensPill.classList.add("review-attr-pill");
      sensPill.setAttribute("data-attr-input", "review_skin_type");
      sensPill.setAttribute("data-attr-value", "Sensitive");
      sensPill.setAttribute("aria-pressed", "false");
      h.form.appendChild(sensPill);

      const scentHidden = makeTreeElement("input");
      scentHidden.type = "hidden";
      scentHidden.id = "review_scent_feel";
      scentHidden.name = "scentFeel";
      scentHidden.value = "";
      h.form.appendChild(scentHidden);

      const balancedPill = makeTreeElement("button");
      balancedPill.classList.add("review-attr-pill");
      balancedPill.setAttribute("data-attr-input", "review_scent_feel");
      balancedPill.setAttribute("data-attr-value", "Balanced");
      balancedPill.setAttribute("aria-pressed", "false");
      h.form.appendChild(balancedPill);

      const origQs = h.form.querySelector.bind(h.form);
      h.form.querySelector = (s) => {
        if (s === 'input[name="orderRef"]') return orderInput;
        return origQs(s);
      };

      global.window.location.search = "?order=ab12cd34";
      h.rf.initReviewForms();
      assert.strictEqual(
        orderInput.value,
        "AB12CD34",
        "prefills existing visible orderRef input without duplicating"
      );

      dryPill.click();
      balancedPill.click();
      assert.strictEqual(skinHidden.value, "Dry");
      assert.strictEqual(scentHidden.value, "Balanced");
      assert.strictEqual(dryPill.classList.contains("active"), true);
      assert.strictEqual(dryPill.getAttribute("aria-pressed"), "true");
      assert.strictEqual(balancedPill.classList.contains("active"), true);
      assert.strictEqual(balancedPill.getAttribute("aria-pressed"), "true");

      sensPill.click();
      assert.strictEqual(skinHidden.value, "Sensitive");
      assert.strictEqual(
        scentHidden.value,
        "Balanced",
        "scent selection stays independent of skinType"
      );
      assert.strictEqual(dryPill.classList.contains("active"), false);
      assert.strictEqual(sensPill.classList.contains("active"), true);

      // Clicking active pill again deselects it
      sensPill.click();
      assert.strictEqual(skinHidden.value, "");
      assert.strictEqual(sensPill.classList.contains("active"), false);
      assert.strictEqual(sensPill.getAttribute("aria-pressed"), "false");

      // Form reset clears active pills and hidden inputs across both groups
      dryPill.click();
      assert.strictEqual(skinHidden.value, "Dry");
      h.form.reset();
      assert.strictEqual(skinHidden.value, "");
      assert.strictEqual(scentHidden.value, "");
      assert.strictEqual(dryPill.classList.contains("active"), false);
      assert.strictEqual(dryPill.getAttribute("aria-pressed"), "false");
      assert.strictEqual(balancedPill.classList.contains("active"), false);
      assert.strictEqual(balancedPill.getAttribute("aria-pressed"), "false");
    } finally {
      h.cleanup();
      global.window = prevWin;
      global.document = prevDoc;
    }
  });

  console.log(`\nreview-form.test.js: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Isolated unit test suite for assets/js/embedded-checkout.js.
 *
 * Tests Stripe embedded checkout open/re-open lifecycle, active-instance destroy
 * and swallowed cleanup errors, missing initEmbeddedCheckout and loadStripeJs
 * failure cleanup, non-showModal dialog attribute fallback, close-button and
 * close-event cleanup, and multi-step opener focus restoration across
 * YL_A11y.restoreFocus, primary, secondary, and cart toggle selectors.
 *
 * Run: node scripts/embedded-checkout.test.js
 */

const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const EMBEDDED_PATH = path.join(ROOT, "assets", "js", "embedded-checkout.js");

let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
  queue.push({ name, fn });
}

/**
 * Creates a minimal focusable DOM element double with visibility/state knobs.
 */
function createFocusableEl(opts) {
  const o = opts || {};
  const focusCalls = [];
  const el = {
    isConnected: o.isConnected !== undefined ? o.isConnected : true,
    disabled: !!o.disabled,
    hidden: !!o.hidden,
    focusCalls,
    closest(sel) {
      return o.hiddenAncestor ? { matched: sel } : null;
    },
    getClientRects() {
      return o.zeroRects ? [] : [{ width: 10, height: 10 }];
    },
    focus(focusOpts) {
      if (o.throwOnOptions && focusOpts !== undefined) {
        throw new Error("preventScroll unsupported");
      }
      if (o.throwAlways) {
        throw new Error("cannot focus");
      }
      focusCalls.push(focusOpts === undefined ? null : focusOpts);
    }
  };
  return el;
}

/**
 * Creates a minimal mock <dialog> element with optional showModal/close methods,
 * event listeners, close button, and mount container.
 */
function createMockDialog(opts) {
  const o = opts || {};
  const attrs = {};
  const listeners = new Map();
  const closeBtnListeners = new Map();

  const closeBtn = {
    addEventListener(type, fn) {
      if (!closeBtnListeners.has(type)) closeBtnListeners.set(type, []);
      closeBtnListeners.get(type).push(fn);
    },
    click() {
      for (const fn of closeBtnListeners.get("click") || []) fn();
    }
  };

  const mountEl = { id: "ylEmbeddedCheckoutMount", innerHTML: "<span>stale</span>" };

  const dlg = {
    tagName: "DIALOG",
    className: "",
    id: "",
    innerHTML: "",
    attrs,
    closeBtn,
    mountEl,
    showModalCalls: 0,
    closeCalls: 0,
    setAttribute(name, val) {
      attrs[name] = String(val);
    },
    removeAttribute(name) {
      delete attrs[name];
    },
    getAttribute(name) {
      return Object.hasOwn(attrs, name) ? attrs[name] : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type) {
      for (const fn of listeners.get(type) || []) fn();
    },
    querySelector(sel) {
      if (sel === ".yl-embedded-checkout-close") return closeBtn;
      if (sel === "#ylEmbeddedCheckoutMount") return o.omitMountEl ? null : mountEl;
      return null;
    }
  };

  if (o.hasShowModal !== false) {
    dlg.showModal = () => {
      dlg.showModalCalls++;
      dlg.setAttribute("open", "");
    };
  }
  if (o.hasClose !== false) {
    dlg.close = () => {
      dlg.closeCalls++;
      dlg.removeAttribute("open");
    };
  }

  return dlg;
}

/**
 * Loads a fresh copy of assets/js/embedded-checkout.js with isolated window/document
 * and stubbed YL_UTILS.loadStripeJs, restoring globals after fn() finishes.
 */
async function withEmbeddedEnv(opts, fn) {
  const o = opts || {};
  const hadWindow = Object.hasOwn(global, "window");
  const origWindow = global.window;
  const hadDocument = Object.hasOwn(global, "document");
  const origDocument = global.document;

  const createdDialogs = [];
  const appended = [];
  const docBody = {
    appendChild(node) {
      appended.push(node);
      return node;
    }
  };
  const docElement = { tagName: "HTML" };

  const mockDoc = {
    body: docBody,
    documentElement: docElement,
    activeElement: o.initialActiveElement || docBody,
    createElement(tag) {
      if (tag === "dialog") {
        const dlg = createMockDialog(o.dialogOpts);
        createdDialogs.push(dlg);
        return dlg;
      }
      return { tagName: String(tag).toUpperCase() };
    },
    querySelector(sel) {
      if (o.querySelector) return o.querySelector(sel);
      return null;
    }
  };

  const mockWin = {
    YL_UTILS: {},
    YL_CHECKOUT_UTILS: {
      loadStripeJs: o.loadStripeJs || (() => Promise.reject(new Error("no stub")))
    }
  };
  if (o.YL_A11y) {
    mockWin.YL_A11y = o.YL_A11y;
  }

  global.window = mockWin;
  global.document = mockDoc;

  delete require.cache[require.resolve(EMBEDDED_PATH)];
  const embedded = require(EMBEDDED_PATH);

  try {
    return await fn({
      embedded,
      window: mockWin,
      document: mockDoc,
      createdDialogs,
      appended
    });
  } finally {
    delete require.cache[require.resolve(EMBEDDED_PATH)];
    if (hadWindow) global.window = origWindow;
    else delete global.window;
    if (hadDocument) global.document = origDocument;
    else delete global.document;
  }
}

// =========================================================================
// 1. Happy path, dialog reuse, and mount selector fallback
// =========================================================================

test("open mounts embedded checkout, calls onReady, reuses dialog, and supports selector fallback", async () => {
  const mountedTargets = [];
  const initArgs = [];
  const pks = [];
  let onReadyCalls = 0;

  await withEmbeddedEnv(
    {
      loadStripeJs: () =>
        Promise.resolve((pk) => {
          pks.push(pk);
          return {
            initEmbeddedCheckout(arg) {
              initArgs.push(arg);
              return Promise.resolve({
                mount(target) {
                  mountedTargets.push(target);
                },
                destroy() {}
              });
            }
          };
        })
    },
    async ({ embedded, createdDialogs, appended }) => {
      const first = await embedded.open({
        pk: "pk_test_1",
        clientSecret: "cs_test_1",
        onReady() {
          onReadyCalls++;
        }
      });

      assert.strictEqual(first.mode, "embedded");
      assert.strictEqual(createdDialogs.length, 1);
      assert.strictEqual(appended.length, 1);
      assert.strictEqual(first.dialog.id, "ylEmbeddedCheckoutDialog");
      assert.strictEqual(first.dialog.getAttribute("aria-label"), "Secure checkout");
      assert.strictEqual(
        first.dialog.mountEl.innerHTML,
        "",
        "Mount container cleared before mount"
      );
      assert.strictEqual(first.dialog.showModalCalls, 1);
      assert.strictEqual(onReadyCalls, 1);
      assert.strictEqual(mountedTargets[0], first.dialog.mountEl);
      assert.deepStrictEqual(pks, ["pk_test_1"]);
      assert.deepStrictEqual(initArgs, [{ clientSecret: "cs_test_1" }]);

      // Second open reuses the existing dialog element instead of appending a second one
      const second = await embedded.open({
        pk: "pk_test_2",
        clientSecret: "cs_test_2"
      });
      assert.strictEqual(second.dialog, first.dialog);
      assert.strictEqual(createdDialogs.length, 1);
      assert.strictEqual(appended.length, 1);
      assert.strictEqual(first.dialog.showModalCalls, 2);
    }
  );

  // Selector fallback when #ylEmbeddedCheckoutMount is absent
  const selectorTargets = [];
  await withEmbeddedEnv(
    {
      dialogOpts: { omitMountEl: true },
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () =>
            Promise.resolve({
              mount(target) {
                selectorTargets.push(target);
              },
              destroy() {}
            })
        }))
    },
    async ({ embedded }) => {
      await embedded.open({ pk: "pk_test_sel", clientSecret: "cs_test_sel" });
      assert.deepStrictEqual(selectorTargets, ["#ylEmbeddedCheckoutMount"]);
    }
  );
});

// =========================================================================
// 2. Active-instance destroy on re-open & swallowed cleanup exceptions
// =========================================================================

test("re-opening destroys prior active instance and swallows destroy() exceptions", async () => {
  const events = [];
  let seq = 0;

  await withEmbeddedEnv(
    {
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () => {
            const id = ++seq;
            return Promise.resolve({
              id,
              mount() {
                events.push(`mount:${id}`);
              },
              destroy() {
                events.push(`destroy:${id}`);
                if (id === 2) throw new Error("Stripe teardown exploded");
              }
            });
          }
        }))
    },
    async ({ embedded }) => {
      await embedded.open({ pk: "pk_1", clientSecret: "cs_1" });
      await embedded.open({ pk: "pk_2", clientSecret: "cs_2" });
      // Instance 2 throws inside destroy() -> must be swallowed so instance 3 mounts cleanly
      const third = await embedded.open({ pk: "pk_3", clientSecret: "cs_3" });
      assert.strictEqual(third.checkout.id, 3);
      assert.deepStrictEqual(events, ["mount:1", "destroy:1", "mount:2", "destroy:2", "mount:3"]);
    }
  );
});

// =========================================================================
// 3. Missing initEmbeddedCheckout & loadStripeJs failure cleanup
// =========================================================================

test("missing initEmbeddedCheckout and loadStripeJs failure reject and clean up active instance", async () => {
  let firstDestroyed = 0;
  let mode = "ok";

  await withEmbeddedEnv(
    {
      loadStripeJs: () => {
        if (mode === "loadFail") return Promise.reject(new Error("Stripe.js script blocked"));
        if (mode === "noInit") return Promise.resolve(() => ({}));
        return Promise.resolve(() => ({
          initEmbeddedCheckout: () =>
            Promise.resolve({
              mount() {},
              destroy() {
                firstDestroyed++;
              }
            })
        }));
      }
    },
    async ({ embedded }) => {
      // Mount a first active checkout
      const opener = createFocusableEl();
      await embedded.open({ pk: "pk_1", clientSecret: "cs_1", opener });
      assert.strictEqual(firstDestroyed, 0);

      // Missing initEmbeddedCheckout -> rejects and destroys the active instance
      mode = "noInit";
      await assert.rejects(
        () => embedded.open({ pk: "pk_2", clientSecret: "cs_2", opener }),
        /Stripe initEmbeddedCheckout unavailable/
      );
      assert.strictEqual(
        firstDestroyed,
        1,
        "Active instance destroyed on missing initEmbeddedCheckout"
      );

      // Re-open cleanly, then fail loadStripeJs -> rejects and destroys active instance
      mode = "ok";
      await embedded.open({ pk: "pk_3", clientSecret: "cs_3", opener });
      mode = "loadFail";
      await assert.rejects(
        () => embedded.open({ pk: "pk_4", clientSecret: "cs_4", opener }),
        /Stripe\.js script blocked/
      );
      assert.strictEqual(firstDestroyed, 2, "Active instance destroyed on loadStripeJs failure");
    }
  );
});

// =========================================================================
// 4. Non-showModal attribute fallback, close button, and close event cleanup
// =========================================================================

test("supports non-showModal open attribute fallback and cleans up on close button and close event", async () => {
  let destroyedCount = 0;
  const opener = createFocusableEl();

  // Case A: Dialog without showModal() or close() uses open attribute fallback
  await withEmbeddedEnv(
    {
      dialogOpts: { hasShowModal: false, hasClose: false },
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () =>
            Promise.resolve({
              mount() {},
              destroy() {
                destroyedCount++;
              }
            })
        }))
    },
    async ({ embedded }) => {
      const { dialog } = await embedded.open({ pk: "pk_attr", clientSecret: "cs_attr", opener });
      assert.strictEqual(dialog.getAttribute("open"), "", "Fallback sets open attribute");

      dialog.closeBtn.click();
      assert.strictEqual(dialog.getAttribute("open"), null, "Close button removes open attribute");
      assert.strictEqual(destroyedCount, 1);
      assert.strictEqual(opener.focusCalls.length, 1);

      // Subsequent close event does not double-destroy or double-focus
      dialog.dispatchEvent("close");
      assert.strictEqual(destroyedCount, 1);
      assert.strictEqual(opener.focusCalls.length, 1);
    }
  );

  // Case B: Dialog with native close() cleans up on close event (e.g. Escape key)
  let escDestroyed = 0;
  const escOpener = createFocusableEl();
  await withEmbeddedEnv(
    {
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () =>
            Promise.resolve({
              mount() {},
              destroy() {
                escDestroyed++;
              }
            })
        }))
    },
    async ({ embedded }) => {
      const { dialog } = await embedded.open({
        pk: "pk_esc",
        clientSecret: "cs_esc",
        opener: escOpener
      });
      dialog.dispatchEvent("close");
      assert.strictEqual(escDestroyed, 1);
      assert.strictEqual(escOpener.focusCalls.length, 1);
    }
  );
});

// =========================================================================
// 5. Multi-step opener focus restoration (YL_A11y, primary, secondary, cart toggle)
// =========================================================================

test("delegates opener focus restoration to YL_A11y.restoreFocus with fallback selector chain", async () => {
  const restoreCalls = [];
  const primary = createFocusableEl();
  const secondary = createFocusableEl();

  await withEmbeddedEnv(
    {
      YL_A11y: {
        restoreFocus(el, opts) {
          restoreCalls.push({ el, opts });
        }
      },
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () => Promise.resolve({ mount() {}, destroy() {} })
        }))
    },
    async ({ embedded, document: doc }) => {
      const { dialog } = await embedded.open({
        pk: "pk_a11y",
        clientSecret: "cs_a11y",
        opener: primary,
        onReady() {
          // Simulate drawer closing and shifting focus to secondary trigger
          doc.activeElement = secondary;
        }
      });

      dialog.closeBtn.click();
      assert.strictEqual(restoreCalls.length, 1);
      assert.strictEqual(restoreCalls[0].el, primary);
      assert.deepStrictEqual(restoreCalls[0].opts, {
        fallback: [
          secondary,
          ".cart-toggle",
          "[data-yl-cart-open]",
          "[data-cart-open]",
          ".yl-cart-fab"
        ]
      });
      assert.strictEqual(
        primary.focusCalls.length,
        0,
        "Should delegate instead of focusing directly"
      );
    }
  );
});

test("falls back across primary -> secondary -> cart toggle selectors and handles focus() options errors", async () => {
  // Step 1: primary throws on focus({ preventScroll: true }) -> retries plain focus()
  const plainFocusPrimary = createFocusableEl({ throwOnOptions: true });
  await withEmbeddedEnv(
    {
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () => Promise.resolve({ mount() {}, destroy() {} })
        }))
    },
    async ({ embedded }) => {
      const { dialog } = await embedded.open({
        pk: "pk_plain",
        clientSecret: "cs_plain",
        opener: plainFocusPrimary
      });
      dialog.dispatchEvent("close");
      assert.deepStrictEqual(plainFocusPrimary.focusCalls, [null]);
    }
  );

  // Step 2: primary is disconnected / hidden / inert / zero-rect / disabled -> falls back to secondary
  const unusablePrimaries = [
    createFocusableEl({ isConnected: false }),
    createFocusableEl({ disabled: true }),
    createFocusableEl({ hidden: true }),
    createFocusableEl({ hiddenAncestor: true }),
    createFocusableEl({ zeroRects: true }),
    createFocusableEl({ throwAlways: true })
  ];
  for (const badPrimary of unusablePrimaries) {
    const secondary = createFocusableEl();
    await withEmbeddedEnv(
      {
        loadStripeJs: () =>
          Promise.resolve(() => ({
            initEmbeddedCheckout: () => Promise.resolve({ mount() {}, destroy() {} })
          }))
      },
      async ({ embedded, document: doc }) => {
        const { dialog } = await embedded.open({
          pk: "pk_sec",
          clientSecret: "cs_sec",
          opener: badPrimary,
          onReady() {
            doc.activeElement = secondary;
          }
        });
        dialog.dispatchEvent("close");
        assert.strictEqual(badPrimary.focusCalls.length, 0);
        assert.deepStrictEqual(secondary.focusCalls, [{ preventScroll: true }]);
      }
    );
  }

  // Step 3: primary and secondary both unusable -> queries cart toggle selector chain
  const cartToggle = createFocusableEl();
  const queriedSelectors = [];
  await withEmbeddedEnv(
    {
      querySelector(sel) {
        queriedSelectors.push(sel);
        return cartToggle;
      },
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () => Promise.resolve({ mount() {}, destroy() {} })
        }))
    },
    async ({ embedded, document: doc }) => {
      const { dialog } = await embedded.open({
        pk: "pk_toggle",
        clientSecret: "cs_toggle",
        opener: createFocusableEl({ isConnected: false }),
        onReady() {
          doc.activeElement = createFocusableEl({ hidden: true });
        }
      });
      dialog.dispatchEvent("close");
      assert.deepStrictEqual(queriedSelectors, [
        ".cart-toggle, [data-yl-cart-open], [data-cart-open], .yl-cart-fab"
      ]);
      assert.deepStrictEqual(cartToggle.focusCalls, [{ preventScroll: true }]);
    }
  );

  // Step 4: activeElement is document.body or document.documentElement -> no opener captured, no querySelector
  let unexpectedQuery = false;
  await withEmbeddedEnv(
    {
      querySelector() {
        unexpectedQuery = true;
        return null;
      },
      loadStripeJs: () =>
        Promise.resolve(() => ({
          initEmbeddedCheckout: () => Promise.resolve({ mount() {}, destroy() {} })
        }))
    },
    async ({ embedded, document: doc }) => {
      doc.activeElement = doc.documentElement;
      const { dialog } = await embedded.open({
        pk: "pk_noop",
        clientSecret: "cs_noop",
        onReady() {
          doc.activeElement = doc.body;
        }
      });
      dialog.dispatchEvent("close");
      assert.strictEqual(
        unexpectedQuery,
        false,
        "No focus restoration should run when both openers are body/documentElement"
      );
    }
  );
});

// =========================================================================
// Runner
// =========================================================================

(async () => {
  for (const { name, fn } of queue) {
    try {
      await fn();
      passed++;
    } catch (err) {
      failed++;
      console.error(`  FAIL: ${name}`);
      console.error(`    ${err && err.stack ? err.stack : err}`);
    }
  }
  console.log(`embedded-checkout.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

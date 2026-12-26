/**
 * @fileoverview Unit tests for assets/js/modules/a11y-focus-live.js and
 * storefront script-order / precache wiring.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const a11y = require("../assets/js/modules/a11y-focus-live.js");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (err) {
    failed++;
    console.error("  ✗ " + name + " -- " + err.message);
  }
}

console.log("Running a11y-focus-live.js unit tests...\n");

test("exports expected YL_A11y API and loads in browser global without DOM side effects", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const sandbox = { window: {} };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  const api = sandbox.YL_A11y;
  assert.ok(api, "window.YL_A11y exposed");
  [
    "focusQuietly",
    "isFocusable",
    "buildSelector",
    "captureFocus",
    "restoreFocus",
    "focusFallback",
    "ensureLiveRegion",
    "updateLiveRegion",
    "setFieldError",
    "clearFieldError",
    "handleListRemoval"
  ].forEach((fn) => assert.strictEqual(typeof api[fn], "function", `YL_A11y.${fn} is a function`));
});

test("focusQuietly uses preventScroll and falls back to plain focus() when options throw", () => {
  let called = [];
  const modern = {
    focus(opts) {
      called.push(opts);
    }
  };
  assert.strictEqual(a11y.focusQuietly(modern), true);
  assert.deepStrictEqual(called, [{ preventScroll: true }]);

  let fallbackCalls = 0;
  const legacy = {
    focus(opts) {
      if (opts) throw new TypeError("options unsupported");
      fallbackCalls++;
    }
  };
  assert.strictEqual(a11y.focusQuietly(legacy), true);
  assert.strictEqual(fallbackCalls, 1);
  assert.strictEqual(a11y.focusQuietly(null), false);
});

test("isFocusable rejects disabled, hidden, detached, aria-hidden, and zero-rect elements", () => {
  assert.strictEqual(a11y.isFocusable(null), false);
  assert.strictEqual(a11y.isFocusable({ focus() {}, isConnected: false }), false);
  assert.strictEqual(a11y.isFocusable({ focus() {}, disabled: true }), false);
  assert.strictEqual(a11y.isFocusable({ focus() {}, hidden: true }), false);
  assert.strictEqual(
    a11y.isFocusable({ focus() {}, getAttribute: (k) => (k === "aria-hidden" ? "true" : null) }),
    false
  );
  assert.strictEqual(a11y.isFocusable({ focus() {}, getClientRects: () => [] }), false);
  assert.strictEqual(a11y.isFocusable({ focus() {}, getClientRects: () => [{}] }), true);
});

test("buildSelector produces stable selectors for id, data attributes, and classes", () => {
  assert.strictEqual(a11y.buildSelector({ nodeType: 1, id: "shareBtn" }), "#shareBtn");
  assert.strictEqual(
    a11y.buildSelector({
      nodeType: 1,
      tagName: "BUTTON",
      className: "yl-cart-share-btn",
      getAttribute: () => null
    }),
    "button.yl-cart-share-btn"
  );
  assert.strictEqual(
    a11y.buildSelector({
      nodeType: 1,
      tagName: "BUTTON",
      getAttribute: (k) => (k === "data-gc-code" ? "YALL-1234" : null)
    }),
    '[data-gc-code="YALL-1234"]'
  );
});

test("updateLiveRegion updates textContent on persistent node without replacing it", () => {
  const node = { textContent: "2 picked" };
  assert.strictEqual(a11y.updateLiveRegion(node, "3 picked"), true);
  assert.strictEqual(node.textContent, "3 picked");
  assert.strictEqual(a11y.updateLiveRegion(node, "3 picked"), true);
  assert.strictEqual(a11y.updateLiveRegion(null, "ignored"), false);
});

test("focusFallback skips hidden items and can set tabindex=-1 when allowProgrammatic is true", () => {
  let focused = null;
  const hiddenBtn = { focus() {}, hidden: true };
  const statusBox = {
    isConnected: true,
    hidden: false,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getClientRects: () => [],
    focus() {
      focused = "statusBox";
    }
  };
  assert.strictEqual(a11y.focusFallback([hiddenBtn, statusBox], { allowProgrammatic: true }), true);
  assert.strictEqual(statusBox.attrs.tabindex, "-1");
  assert.strictEqual(focused, "statusBox");
});

test("setFieldError and clearFieldError manage aria-invalid and merge/strip aria-describedby without dropping hints", () => {
  function makeMockEl(initialDescribedBy) {
    const attrs = {};
    if (initialDescribedBy) attrs["aria-describedby"] = initialDescribedBy;
    let focusCount = 0;
    return {
      attrs,
      get focusCount() {
        return focusCount;
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      focus() {
        focusCount++;
      }
    };
  }

  const photoInput = makeMockEl("ordersClaimPhotosHint");
  assert.strictEqual(a11y.setFieldError(photoInput, "ordersClaimError", { focus: true }), true);
  assert.strictEqual(photoInput.getAttribute("aria-invalid"), "true");
  assert.strictEqual(
    photoInput.getAttribute("aria-describedby"),
    "ordersClaimError ordersClaimPhotosHint"
  );
  assert.strictEqual(photoInput.focusCount, 1);

  // Calling again does not duplicate the error ID
  a11y.setFieldError(photoInput, "ordersClaimError");
  assert.strictEqual(
    photoInput.getAttribute("aria-describedby"),
    "ordersClaimError ordersClaimPhotosHint"
  );

  // Clearing removes aria-invalid and strips only the error ID, keeping the hint ID
  assert.strictEqual(a11y.clearFieldError(photoInput, "ordersClaimError"), true);
  assert.strictEqual(photoInput.getAttribute("aria-invalid"), null);
  assert.strictEqual(photoInput.getAttribute("aria-describedby"), "ordersClaimPhotosHint");

  // Element without a hint removes aria-describedby completely on clear
  const streetInput = makeMockEl("");
  a11y.setFieldError(streetInput, "ordersChangeError");
  assert.strictEqual(streetInput.getAttribute("aria-describedby"), "ordersChangeError");
  a11y.clearFieldError(streetInput, "ordersChangeError");
  assert.strictEqual(streetInput.getAttribute("aria-invalid"), null);
  assert.strictEqual(streetInput.getAttribute("aria-describedby"), null);

  // Multiple elements (e.g. checkbox list) are all updated and cleared together
  const cb1 = makeMockEl("");
  const cb2 = makeMockEl("");
  assert.strictEqual(a11y.setFieldError([cb1, cb2], "ordersClaimError", { focus: true }), true);
  assert.strictEqual(cb1.getAttribute("aria-invalid"), "true");
  assert.strictEqual(cb2.getAttribute("aria-invalid"), "true");
  assert.strictEqual(cb1.getAttribute("aria-describedby"), "ordersClaimError");
  assert.strictEqual(cb2.getAttribute("aria-describedby"), "ordersClaimError");
  assert.strictEqual(cb1.focusCount, 1);
  assert.strictEqual(cb2.focusCount, 0);

  a11y.clearFieldError([cb1, cb2], "ordersClaimError");
  assert.strictEqual(cb1.getAttribute("aria-invalid"), null);
  assert.strictEqual(cb2.getAttribute("aria-invalid"), null);
  assert.strictEqual(cb1.getAttribute("aria-describedby"), null);
  assert.strictEqual(cb2.getAttribute("aria-describedby"), null);
});

test("handleListRemoval focuses next item, previous item, or fallback and updates live region", () => {
  let focusedId = null;
  function makeBtn(id) {
    return {
      id,
      focus() {
        focusedId = id;
      }
    };
  }
  const btnA = makeBtn("remove-a");
  const btnB = makeBtn("remove-b");
  const fallbackInput = makeBtn("ordersClaimPhotos");
  const liveRegion = { textContent: "" };

  // Removing index 0 when 2 items remain -> focuses item now at index 0 (btnA)
  const r1 = a11y.handleListRemoval({
    items: [btnA, btnB],
    removedIndex: 0,
    fallback: fallbackInput,
    liveRegion,
    message: "Removed first.png"
  });
  assert.strictEqual(r1.focused, true);
  assert.strictEqual(r1.announced, true);
  assert.strictEqual(focusedId, "remove-a");
  assert.strictEqual(liveRegion.textContent, "Removed first.png");

  // Removing last item (index 1 when 1 item remains) -> focuses previous item (index 0, btnA)
  focusedId = null;
  const r2 = a11y.handleListRemoval({
    items: [btnA],
    removedIndex: 1,
    fallback: fallbackInput,
    liveRegion,
    message: "Removed last.png"
  });
  assert.strictEqual(r2.focused, true);
  assert.strictEqual(focusedId, "remove-a");
  assert.strictEqual(liveRegion.textContent, "Removed last.png");

  // Removing final item (empty list) -> focuses fallback control
  focusedId = null;
  const r3 = a11y.handleListRemoval({
    items: [],
    removedIndex: 0,
    fallback: fallbackInput,
    liveRegion,
    message: "Removed only.png"
  });
  assert.strictEqual(r3.focused, true);
  assert.strictEqual(focusedId, "ordersClaimPhotos");
  assert.strictEqual(liveRegion.textContent, "Removed only.png");
});

test("every storefront HTML page loads a11y-focus-live.js with defer before main.js and cart.js and sw.js precaches it", () => {
  const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(
    swSrc.includes("'/assets/js/modules/a11y-focus-live.js'"),
    "sw.js precaches /assets/js/modules/a11y-focus-live.js"
  );

  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs
      .readdirSync(path.join(ROOT, "products"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "products/" + f),
    ...fs
      .readdirSync(path.join(ROOT, "journal"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "journal/" + f)
  ];

  let checked = 0;
  htmlFiles.forEach((rel) => {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const consumerMatches = ["main.js", "cart.js"]
      .map((c) =>
        new RegExp(`<script\\b[^>]*src="[^"]*assets/js/${c.replace(".", "\\.")}`).exec(html)
      )
      .filter(Boolean);
    if (!consumerMatches.length) return;
    checked++;
    const helperMatch =
      /<script\b[^>]*src="[^"]*assets\/js\/modules\/a11y-focus-live\.js[^"]*"[^>]*>/.exec(html);
    assert.ok(helperMatch, `${rel} must load assets/js/modules/a11y-focus-live.js`);
    assert.ok(/\bdefer\b/.test(helperMatch[0]), `${rel} must load a11y-focus-live.js with defer`);
    const earliestConsumer = Math.min(...consumerMatches.map((m) => m.index));
    assert.ok(
      helperMatch.index < earliestConsumer,
      `${rel} must load a11y-focus-live.js before main.js and cart.js`
    );
  });
  assert.ok(checked >= 35, `Expected >= 35 storefront HTML pages checked, got ${checked}`);
});

test("main.js no longer binds a bare / global search shortcut", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
  assert.strictEqual(/e\.key\s*===\s*["']\/["']/.test(mainSrc), false, "bare / shortcut removed");
  assert.ok(mainSrc.includes("isCmdK"), "Ctrl+K / Cmd+K shortcut retained");
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);

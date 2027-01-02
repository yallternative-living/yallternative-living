/**
 * @fileoverview Unit tests for assets/js/modules/a11y-focus-live.js and
 * storefront script-order / precache wiring.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");
const a11y = require("../assets/js/modules/a11y-focus-live.js");
const a11yDrawer = require("../assets/js/modules/a11y-drawer.js");
const a11yForms = require("../assets/js/modules/a11y-forms.js");
const a11yModal = require("../assets/js/modules/a11y-modal.js");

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

test("exports expected YL_A11y, YL_A11yDrawer, YL_A11yForms, and YL_A11yModal APIs in browser globals without DOM side effects", () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const drawerSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-drawer.js"), "utf8");
  const formsSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-forms.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
  const sandbox = { window: {} };
  sandbox.window = sandbox;
  vm.runInNewContext(coreSrc, sandbox, { filename: "a11y-focus-live.js" });
  vm.runInNewContext(drawerSrc, sandbox, { filename: "a11y-drawer.js" });
  vm.runInNewContext(formsSrc, sandbox, { filename: "a11y-forms.js" });
  vm.runInNewContext(modalSrc, sandbox, { filename: "a11y-modal.js" });
  const api = sandbox.YL_A11y;
  const drawerApi = sandbox.YL_A11yDrawer;
  const formsApi = sandbox.YL_A11yForms;
  const modalApi = sandbox.YL_A11yModal;
  assert.ok(api, "window.YL_A11y exposed");
  assert.ok(drawerApi, "window.YL_A11yDrawer exposed");
  assert.ok(formsApi, "window.YL_A11yForms exposed");
  assert.ok(modalApi, "window.YL_A11yModal exposed");
  [
    "focusQuietly",
    "isFocusable",
    "restoreFocus",
    "focusFallback",
    "ensureLiveRegion",
    "updateLiveRegion",
    "announce",
    "prefersReducedMotion",
    "scrollIntoViewRespectingMotion"
  ].forEach((fn) => assert.strictEqual(typeof api[fn], "function", `YL_A11y.${fn} is a function`));
  [
    "setSiblingsInert",
    "pickOpener",
    "restoreOpener",
    "hasOtherModalDialog",
    "handoffModalDialog",
    "flashInlineConfirm",
    "focusIsIn",
    "createResizeWatcher",
    "trapDialogTabFocus"
  ].forEach((fn) => {
    assert.strictEqual(typeof modalApi[fn], "function", `YL_A11yModal.${fn} is a function`);
    assert.strictEqual(typeof a11yModal[fn], "function", `CJS a11y-modal.${fn} is a function`);
    assert.strictEqual(typeof api[fn], "function", `YL_A11y.${fn} delegates to YL_A11yModal`);
  });
  [
    "buildSelector",
    "captureFocus",
    "trapTabFocus",
    "focusWithRetry",
    "captureScroll",
    "restoreScroll",
    "markScrollGutter",
    "showPopoverOrAttr",
    "hidePopoverOrAttr",
    "bindPopoverDrawer",
    "findActionControl",
    "restoreActionFocus",
    "createDockHeightSync"
  ].forEach((fn) => {
    assert.strictEqual(typeof drawerApi[fn], "function", `YL_A11yDrawer.${fn} is a function`);
    assert.strictEqual(api[fn], undefined, `YL_A11y.${fn} extracted out of core`);
  });
  ["setFieldError", "clearFieldError", "handleListRemoval"].forEach((fn) => {
    assert.strictEqual(typeof formsApi[fn], "function", `YL_A11yForms.${fn} is a function`);
    assert.strictEqual(api[fn], undefined, `YL_A11y.${fn} extracted out of core`);
  });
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
  assert.strictEqual(a11yDrawer.buildSelector({ nodeType: 1, id: "shareBtn" }), "#shareBtn");
  assert.strictEqual(
    a11yDrawer.buildSelector({
      nodeType: 1,
      tagName: "BUTTON",
      className: "yl-cart-share-btn",
      getAttribute: () => null
    }),
    "button.yl-cart-share-btn"
  );
  assert.strictEqual(
    a11yDrawer.buildSelector({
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

function createSyntheticAnnounceEnv(opts = {}) {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const makeEl = (tagName) => {
    const attrs = {};
    const el = {
      tagName: String(tagName || "div").toUpperCase(),
      nodeType: 1,
      isConnected: true,
      hidden: false,
      className: "",
      textContent: "",
      children: [],
      parentNode: null,
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.hasOwn(attrs, k) ? attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.hasOwn(attrs, k);
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (sel.includes("[inert]") && cur.hasAttribute("inert")) return cur;
          if (sel.includes("[hidden]") && (cur.hidden || cur.hasAttribute("hidden"))) return cur;
          if (sel.includes("[aria-hidden='true']") && cur.getAttribute("aria-hidden") === "true") {
            return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      }
    };
    return el;
  };

  const body = makeEl("body");
  const selectorResults = opts.selectorResults || {};
  const documentMock = {
    body,
    createElement: makeEl,
    getElementById: () => null,
    querySelectorAll(sel) {
      if (opts.throwOnModal && sel === "dialog:modal") {
        throw new Error("Unsupported selector :modal");
      }
      return selectorResults[sel] || [];
    }
  };

  const queuedFrames = [];
  let nextFrameId = 1;
  const sandbox = {
    document: documentMock,
    requestAnimationFrame(fn) {
      const id = nextFrameId++;
      queuedFrames.push({ id, fn, cancelled: false });
      return id;
    },
    cancelAnimationFrame(id) {
      const item = queuedFrames.find((f) => f.id === id);
      if (item) item.cancelled = true;
    },
    setTimeout,
    clearTimeout
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  return {
    api: sandbox.YL_A11y,
    body,
    makeEl,
    flushFrames() {
      const batch = queuedFrames.splice(0, queuedFrames.length);
      batch.forEach((f) => {
        if (!f.cancelled) f.fn();
      });
    }
  };
}

test("announce targets topmost active modal <dialog> (:modal and dialog[open]) and reuses one sr-only status node", () => {
  const modalDialog = createSyntheticAnnounceEnv().makeEl("dialog");
  modalDialog.setAttribute("open", "");
  const ariaDrawer = createSyntheticAnnounceEnv().makeEl("div");
  ariaDrawer.setAttribute("role", "dialog");
  ariaDrawer.setAttribute("aria-modal", "true");

  const env = createSyntheticAnnounceEnv({
    selectorResults: {
      "dialog:modal": [modalDialog],
      '[role="dialog"][aria-modal="true"]': [ariaDrawer]
    }
  });

  const first = env.api.announce("13 results");
  assert.ok(first, "announce returns the live region node");
  assert.strictEqual(first.parentNode, modalDialog, "mounted inside active :modal dialog");
  assert.strictEqual(first.getAttribute("role"), "status");
  assert.strictEqual(first.getAttribute("aria-live"), "polite");
  assert.strictEqual(first.getAttribute("aria-atomic"), "true");
  assert.strictEqual(first.className, "sr-only");
  assert.strictEqual(first.textContent, "13 results");
  assert.strictEqual(env.body.children.length, 0, "did not mount on document.body");

  const second = env.api.announce("5 results");
  assert.strictEqual(second, first, "reuses the same persistent live region node");
  assert.strictEqual(modalDialog.children.length, 1, "only one live region mounted in dialog");
  assert.strictEqual(second.textContent, "5 results");

  // Fallback to dialog[open] when :modal is unsupported
  const openDialog = env.makeEl("dialog");
  openDialog.setAttribute("open", "");
  const fallbackEnv = createSyntheticAnnounceEnv({
    throwOnModal: true,
    selectorResults: {
      "dialog[open]": [openDialog]
    }
  });
  const region = fallbackEnv.api.announce("2 results");
  assert.strictEqual(region.parentNode, openDialog, "falls back to dialog[open]");
  assert.strictEqual(region.textContent, "2 results");
});

test("announce targets active non-inert aria-modal drawer and skips inert drawers", () => {
  const closedDrawer = createSyntheticAnnounceEnv().makeEl("div");
  closedDrawer.setAttribute("role", "dialog");
  closedDrawer.setAttribute("aria-modal", "true");
  closedDrawer.setAttribute("inert", "");

  const openDrawer = createSyntheticAnnounceEnv().makeEl("div");
  openDrawer.setAttribute("role", "dialog");
  openDrawer.setAttribute("aria-modal", "true");

  const env = createSyntheticAnnounceEnv({
    selectorResults: {
      '[role="dialog"][aria-modal="true"]': [openDrawer, closedDrawer]
    }
  });

  const region = env.api.announce("Wishlist link copied to clipboard");
  assert.strictEqual(region.parentNode, openDrawer, "mounted inside open non-inert drawer");
  assert.strictEqual(closedDrawer.children.length, 0, "skipped inert drawer");
  assert.strictEqual(region.textContent, "Wishlist link copied to clipboard");
});

test("announce falls back to document.body when no overlay is open and respects explicit options.container", () => {
  const env = createSyntheticAnnounceEnv();
  const inertDrawer = env.makeEl("div");
  inertDrawer.setAttribute("role", "dialog");
  inertDrawer.setAttribute("aria-modal", "true");
  inertDrawer.setAttribute("inert", "");
  env.body.appendChild(inertDrawer);

  // Pre-ensure inside inert drawer explicitly
  const drawerRegion = env.api.announce("", { container: inertDrawer });
  assert.strictEqual(drawerRegion.parentNode, inertDrawer, "explicit container honored");
  assert.strictEqual(drawerRegion.textContent, "", "pre-ensure leaves text empty");

  // Announcing without explicit container while drawer is inert falls back to document.body
  const bodyRegion = env.api.announce("Catalog updated");
  assert.strictEqual(bodyRegion.parentNode, env.body, "falls back to document.body");
  assert.notStrictEqual(bodyRegion, drawerRegion, "does not reuse inert drawer live region");
  assert.strictEqual(bodyRegion.textContent, "Catalog updated");
});

test("announce clears and re-writes text asynchronously on repeated identical messages", () => {
  const env = createSyntheticAnnounceEnv();
  const region = env.api.announce("Wishlist link copied to clipboard");
  assert.strictEqual(region.textContent, "Wishlist link copied to clipboard");

  // Repeat identical message: clears synchronously, then restores on next frame
  const repeatRegion = env.api.announce("Wishlist link copied to clipboard");
  assert.strictEqual(repeatRegion, region, "reuses the same node");
  assert.strictEqual(region.textContent, "", "cleared synchronously for repeat announcement");

  env.flushFrames();
  assert.strictEqual(
    region.textContent,
    "Wishlist link copied to clipboard",
    "restored asynchronously on next animation frame"
  );

  // A newer message cancels a pending repeat write
  env.api.announce("Wishlist link copied to clipboard");
  assert.strictEqual(region.textContent, "");
  env.api.announce("3 results");
  assert.strictEqual(region.textContent, "3 results");
  env.flushFrames();
  assert.strictEqual(
    region.textContent,
    "3 results",
    "cancelled repeat write does not clobber newer message"
  );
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
    let focusCount = 0;
    const el = createMockElement("input", {
      overrides: {
        get focusCount() {
          return focusCount;
        },
        focus() {
          focusCount++;
        }
      }
    });
    if (initialDescribedBy) el.setAttribute("aria-describedby", initialDescribedBy);
    return el;
  }

  const photoInput = makeMockEl("ordersClaimPhotosHint");
  assert.strictEqual(
    a11yForms.setFieldError(photoInput, "ordersClaimError", { focus: true }),
    true
  );
  assert.strictEqual(photoInput.getAttribute("aria-invalid"), "true");
  assert.strictEqual(
    photoInput.getAttribute("aria-describedby"),
    "ordersClaimError ordersClaimPhotosHint"
  );
  assert.strictEqual(photoInput.focusCount, 1);

  // Calling again does not duplicate the error ID
  a11yForms.setFieldError(photoInput, "ordersClaimError");
  assert.strictEqual(
    photoInput.getAttribute("aria-describedby"),
    "ordersClaimError ordersClaimPhotosHint"
  );

  // Clearing removes aria-invalid and strips only the error ID, keeping the hint ID
  assert.strictEqual(a11yForms.clearFieldError(photoInput, "ordersClaimError"), true);
  assert.strictEqual(photoInput.getAttribute("aria-invalid"), null);
  assert.strictEqual(photoInput.getAttribute("aria-describedby"), "ordersClaimPhotosHint");

  // Element without a hint removes aria-describedby completely on clear
  const streetInput = makeMockEl("");
  a11yForms.setFieldError(streetInput, "ordersChangeError");
  assert.strictEqual(streetInput.getAttribute("aria-describedby"), "ordersChangeError");
  a11yForms.clearFieldError(streetInput, "ordersChangeError");
  assert.strictEqual(streetInput.getAttribute("aria-invalid"), null);
  assert.strictEqual(streetInput.getAttribute("aria-describedby"), null);

  // Multiple elements (e.g. checkbox list) are all updated and cleared together
  const cb1 = makeMockEl("");
  const cb2 = makeMockEl("");
  assert.strictEqual(
    a11yForms.setFieldError([cb1, cb2], "ordersClaimError", { focus: true }),
    true
  );
  assert.strictEqual(cb1.getAttribute("aria-invalid"), "true");
  assert.strictEqual(cb2.getAttribute("aria-invalid"), "true");
  assert.strictEqual(cb1.getAttribute("aria-describedby"), "ordersClaimError");
  assert.strictEqual(cb2.getAttribute("aria-describedby"), "ordersClaimError");
  assert.strictEqual(cb1.focusCount, 1);
  assert.strictEqual(cb2.focusCount, 0);

  a11yForms.clearFieldError([cb1, cb2], "ordersClaimError");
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
  const r1 = a11yForms.handleListRemoval({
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
  const r2 = a11yForms.handleListRemoval({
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
  const r3 = a11yForms.handleListRemoval({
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

test("every storefront HTML page loads a11y-focus-live.js with defer before main.js, cart.js, and orders.js and sw.js precaches only core", () => {
  const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(
    swSrc.includes("'/assets/js/modules/a11y-focus-live.js'"),
    "sw.js precaches /assets/js/modules/a11y-focus-live.js"
  );
  assert.strictEqual(
    swSrc.includes("a11y-drawer.js"),
    false,
    "sw.js must not precache a11y-drawer.js"
  );
  assert.strictEqual(
    swSrc.includes("a11y-forms.js"),
    false,
    "sw.js must not precache a11y-forms.js"
  );
  assert.strictEqual(
    swSrc.includes("a11y-modal.js"),
    false,
    "sw.js must not precache a11y-modal.js"
  );

  const journalDir = path.join(ROOT, "journal");
  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs
      .readdirSync(path.join(ROOT, "products"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "products/" + f),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => f.endsWith(".html"))
          .map((f) => "journal/" + f)
      : [])
  ];

  let checked = 0;
  htmlFiles.forEach((rel) => {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.strictEqual(
      html.includes("a11y-drawer.js"),
      false,
      `${rel} must not eagerly load lazy a11y-drawer.js`
    );
    assert.strictEqual(
      html.includes("a11y-modal.js"),
      false,
      `${rel} must not eagerly load lazy a11y-modal.js`
    );
    const formsMatch =
      /<script\b[^>]*src="[^"]*assets\/js\/modules\/a11y-forms\.js[^"]*"[^>]*>/.exec(html);
    if (rel === "orders.html") {
      assert.ok(formsMatch, "orders.html must load assets/js/modules/a11y-forms.js");
      assert.ok(/\bdefer\b/.test(formsMatch[0]), "orders.html must load a11y-forms.js with defer");
      const ordersMatch = /<script\b[^>]*src="[^"]*assets\/js\/orders\.js[^"]*"[^>]*>/.exec(html);
      assert.ok(
        ordersMatch && formsMatch.index < ordersMatch.index,
        "orders.html must load a11y-forms.js before orders.js"
      );
    } else {
      assert.strictEqual(formsMatch, null, `${rel} must not load orders-only a11y-forms.js`);
    }
    const consumerMatches = ["main.js", "cart.js", "orders.js"]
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
      `${rel} must load a11y-focus-live.js before main.js, cart.js, and orders.js`
    );
  });
  assert.ok(checked >= 35, `Expected >= 35 storefront HTML pages checked, got ${checked}`);
});

test("main.js no longer binds a bare / global search shortcut", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
  assert.strictEqual(/e\.key\s*===\s*["']\/["']/.test(mainSrc), false, "bare / shortcut removed");
  assert.ok(mainSrc.includes("isCmdK"), "Ctrl+K / Cmd+K shortcut retained");
});

test("isFocusable rejects bare <main>/<div> without tabindex so restoreFocus stamps tabindex=-1", () => {
  const attrs = {};
  const mainEl = {
    nodeType: 1,
    tagName: "MAIN",
    isConnected: true,
    focusCalled: false,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    hasAttribute: (k) => k in attrs,
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    getClientRects: () => [{}],
    focus() {
      this.focusCalled = true;
    }
  };
  const divEl = {
    nodeType: 1,
    tagName: "DIV",
    isConnected: true,
    getAttribute: () => null,
    hasAttribute: () => false,
    getClientRects: () => [{}],
    focus() {}
  };
  const btnEl = {
    nodeType: 1,
    tagName: "BUTTON",
    isConnected: true,
    getAttribute: () => null,
    hasAttribute: () => false,
    getClientRects: () => [{}],
    focus() {}
  };

  assert.strictEqual(a11y.isFocusable(mainEl), false, "<main> without tabindex is not focusable");
  assert.strictEqual(a11y.isFocusable(divEl), false, "<div> without tabindex is not focusable");
  assert.strictEqual(a11y.isFocusable(btnEl), true, "<button> is focusable");

  const restored = a11y.restoreFocus(null, {
    fallback: [mainEl],
    allowProgrammatic: true
  });
  assert.strictEqual(restored, true, "restoreFocus falls back to <main>");
  assert.strictEqual(attrs.tabindex, "-1", "restoreFocus stamps tabindex='-1' on <main>");
  assert.strictEqual(mainEl.focusCalled, true, "restoreFocus calls focus() on <main>");
  assert.strictEqual(
    a11y.isFocusable(mainEl),
    true,
    "<main tabindex='-1'> is programmatically focusable"
  );
});

test("setSiblingsInert keeps inert until all overlapping data-*-inert claims are released", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
  const makeNode = (tagName) => {
    const attrs = {};
    return {
      tagName,
      get attributes() {
        return Object.keys(attrs).map((name) => ({ name, value: attrs[name] }));
      },
      hasAttribute: (k) => k in attrs,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      },
      removeAttribute: (k) => {
        delete attrs[k];
      }
    };
  };
  const main = makeNode("MAIN");
  const nav = makeNode("NAV");
  const wish = makeNode("ASIDE");
  const externalInert = makeNode("SECTION");
  externalInert.setAttribute("inert", "");
  const sandbox = {
    window: {},
    document: { body: { children: [main, nav, wish, externalInert] } }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  vm.runInNewContext(modalSrc, sandbox, { filename: "a11y-modal.js" });
  const api = sandbox.YL_A11y;

  api.setSiblingsInert(true, [nav], "data-nav-inert");
  assert.strictEqual(main.hasAttribute("inert"), true);
  assert.strictEqual(main.getAttribute("data-nav-inert"), "1");
  assert.strictEqual(externalInert.hasAttribute("data-nav-inert"), false);

  api.setSiblingsInert(true, [wish], "data-wish-inert");
  assert.strictEqual(main.getAttribute("data-nav-inert"), "1");
  assert.strictEqual(main.getAttribute("data-wish-inert"), "1");
  assert.strictEqual(nav.getAttribute("data-wish-inert"), "1");

  api.setSiblingsInert(false, [nav], "data-nav-inert");
  assert.strictEqual(main.getAttribute("data-nav-inert"), null);
  assert.strictEqual(main.getAttribute("data-wish-inert"), "1");
  assert.strictEqual(
    main.hasAttribute("inert"),
    true,
    "main remains inert while wish claim is still active"
  );

  api.setSiblingsInert(false, [wish], "data-wish-inert");
  assert.strictEqual(main.hasAttribute("inert"), false, "main un-inerts after final claim drops");
  assert.strictEqual(nav.hasAttribute("inert"), false);
  assert.strictEqual(
    externalInert.hasAttribute("inert"),
    true,
    "pre-existing unmanaged inert attribute is never clobbered"
  );
});

test("trapDialogTabFocus collapses named radio groups to one Tab stop and handles all-disabled radios", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
  const documentMock = { activeElement: null };
  const sandbox = { window: {}, document: documentMock };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  vm.runInNewContext(modalSrc, sandbox, { filename: "a11y-modal.js" });
  const api = sandbox.YL_A11y;

  const makeControl = (tagName, opts = {}) => {
    const el = {
      tagName: tagName.toUpperCase(),
      id: opts.id || "",
      type: opts.type || "",
      name: opts.name || "",
      checked: !!opts.checked,
      disabled: !!opts.disabled,
      hidden: !!opts.hidden,
      tabIndex: typeof opts.tabIndex === "number" ? opts.tabIndex : 0,
      focusCalls: 0,
      getAttribute(k) {
        if (k === "type") return el.type || null;
        if (k === "name") return el.name || null;
        return null;
      },
      hasAttribute(k) {
        if (k === "disabled") return el.disabled;
        if (k === "hidden") return el.hidden;
        return false;
      },
      closest() {
        return null;
      },
      focus() {
        el.focusCalls++;
        documentMock.activeElement = el;
      }
    };
    return el;
  };

  const makeKeyEvent = (shiftKey = false) => ({
    key: "Tab",
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    }
  });

  // Case 1: checked radio in the middle of a named group is the sole radio Tab stop
  const closeBtn = makeControl("button", { id: "pdpStickyVariantSheetClose" });
  const radioS = makeControl("input", { type: "radio", name: "pdpStickyVariant" });
  const radioM = makeControl("input", { type: "radio", name: "pdpStickyVariant", checked: true });
  const radioL = makeControl("input", { type: "radio", name: "pdpStickyVariant" });
  const container = { querySelectorAll: () => [closeBtn, radioS, radioM, radioL] };

  documentMock.activeElement = radioM;
  const tabFromRadio = makeKeyEvent(false);
  api.trapDialogTabFocus(tabFromRadio, container, "*");
  assert.strictEqual(tabFromRadio.prevented, true, "Tab from checked radio wraps to close button");
  assert.strictEqual(documentMock.activeElement, closeBtn);

  const tabFromClose = makeKeyEvent(false);
  api.trapDialogTabFocus(tabFromClose, container, "*");
  assert.strictEqual(
    tabFromClose.prevented,
    false,
    "Tab from close button allows native move to checked radio"
  );

  const shiftTabFromClose = makeKeyEvent(true);
  api.trapDialogTabFocus(shiftTabFromClose, container, "*");
  assert.strictEqual(
    shiftTabFromClose.prevented,
    true,
    "Shift+Tab from close button wraps to checked radio"
  );
  assert.strictEqual(documentMock.activeElement, radioM);

  const shiftTabFromRadio = makeKeyEvent(true);
  api.trapDialogTabFocus(shiftTabFromRadio, container, "*");
  assert.strictEqual(
    shiftTabFromRadio.prevented,
    false,
    "Shift+Tab from checked radio allows native move to close button"
  );

  // Case 2: unchecked group (or checked radio disabled) falls back to first enabled radio
  const disabledChecked = makeControl("input", {
    type: "radio",
    name: "pdpStickyVariant",
    checked: true,
    disabled: true
  });
  const firstEnabled = makeControl("input", { type: "radio", name: "pdpStickyVariant" });
  const secondEnabled = makeControl("input", { type: "radio", name: "pdpStickyVariant" });
  const fallbackContainer = {
    querySelectorAll: () => [closeBtn, disabledChecked, firstEnabled, secondEnabled]
  };
  documentMock.activeElement = closeBtn;
  const shiftWrap = makeKeyEvent(true);
  api.trapDialogTabFocus(shiftWrap, fallbackContainer, "*");
  assert.strictEqual(shiftWrap.prevented, true);
  assert.strictEqual(
    documentMock.activeElement,
    firstEnabled,
    "falls back to first enabled radio when no enabled radio is checked"
  );

  // Case 3: all radios disabled -> keeps focus on close button without throwing or escaping
  const disA = makeControl("input", { type: "radio", name: "pdpStickyVariant", disabled: true });
  const disB = makeControl("input", { type: "radio", name: "pdpStickyVariant", disabled: true });
  const allDisabledContainer = { querySelectorAll: () => [closeBtn, disA, disB] };
  documentMock.activeElement = closeBtn;
  const tabOnlyClose = makeKeyEvent(false);
  api.trapDialogTabFocus(tabOnlyClose, allDisabledContainer, "*");
  assert.strictEqual(
    tabOnlyClose.prevented,
    true,
    "Tab trapped on close button when radios disabled"
  );
  assert.strictEqual(documentMock.activeElement, closeBtn);
  const shiftTabOnlyClose = makeKeyEvent(true);
  api.trapDialogTabFocus(shiftTabOnlyClose, allDisabledContainer, "*");
  assert.strictEqual(
    shiftTabOnlyClose.prevented,
    true,
    "Shift+Tab trapped on close button when radios disabled"
  );
  assert.strictEqual(documentMock.activeElement, closeBtn);
});

test("setSiblingsInert with ancestorAware marks non-header body children and non-exempt header siblings inert and coordinates overlapping claims", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
  const allNodes = [];
  const makeNode = (tagName, id = "") => {
    const attrs = {};
    const node = {
      tagName,
      id,
      parentNode: null,
      children: [],
      get attributes() {
        return Object.keys(attrs).map((name) => ({ name, value: attrs[name] }));
      },
      hasAttribute: (k) => k in attrs,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      },
      removeAttribute: (k) => {
        delete attrs[k];
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      }
    };
    allNodes.push(node);
    return node;
  };

  const body = makeNode("BODY");
  const skipLink = body.appendChild(makeNode("A", "skip"));
  const header = body.appendChild(makeNode("HEADER", "siteHeader"));
  const nav = header.appendChild(makeNode("NAV", "mainNav"));
  const brand = nav.appendChild(makeNode("A", "brand"));
  const navLinks = nav.appendChild(makeNode("UL", "navLinks"));
  const navCta = nav.appendChild(makeNode("DIV", "navCta"));
  const wishToggle = navCta.appendChild(makeNode("BUTTON", "wishToggle"));
  const searchBtn = navCta.appendChild(makeNode("BUTTON", "globalSearchTrigger"));
  const cartToggle = navCta.appendChild(makeNode("BUTTON", "cartToggle"));
  const themeToggle = navCta.appendChild(makeNode("BUTTON", "themeToggle"));
  const navToggle = navCta.appendChild(makeNode("BUTTON", "navToggle"));
  const main = body.appendChild(makeNode("MAIN", "mainContent"));
  const footer = body.appendChild(makeNode("FOOTER", "siteFooter"));
  const unmanagedInert = body.appendChild(makeNode("SECTION", "preInert"));
  unmanagedInert.setAttribute("inert", "");
  const scriptEl = body.appendChild(makeNode("SCRIPT", "appScript"));

  const sandbox = {
    window: {},
    document: {
      body,
      querySelectorAll(sel) {
        const m = /^\[([a-z0-9-]+)="1"\]$/i.exec(sel);
        if (!m) return [];
        return allNodes.filter((n) => n.getAttribute(m[1]) === "1");
      }
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  vm.runInNewContext(modalSrc, sandbox, { filename: "a11y-modal.js" });
  const api = sandbox.YL_A11y;

  api.setSiblingsInert(true, [navLinks, navToggle], "data-nav-inert", { ancestorAware: true });

  [skipLink, main, footer, brand, wishToggle, searchBtn, cartToggle, themeToggle].forEach((el) => {
    assert.strictEqual(el.hasAttribute("inert"), true, `${el.id} must be inert`);
    assert.strictEqual(el.getAttribute("data-nav-inert"), "1", `${el.id} must have data-nav-inert`);
  });
  [header, nav, navLinks, navCta, navToggle, scriptEl].forEach((el) => {
    assert.strictEqual(el.hasAttribute("inert"), false, `${el.id} must remain non-inert`);
    assert.strictEqual(el.getAttribute("data-nav-inert"), null, `${el.id} has no data-nav-inert`);
  });
  assert.strictEqual(unmanagedInert.hasAttribute("inert"), true);
  assert.strictEqual(unmanagedInert.getAttribute("data-nav-inert"), null);

  // Overlapping modal claim (e.g. cart drawer) on main
  api.setSiblingsInert(true, [], "data-yl-cart-inert");
  assert.strictEqual(main.getAttribute("data-yl-cart-inert"), "1");
  assert.strictEqual(main.getAttribute("data-nav-inert"), "1");

  // Closing mobile nav releases data-nav-inert without stripping cart's inert
  api.setSiblingsInert(false, [navLinks, navToggle], "data-nav-inert", { ancestorAware: true });
  [skipLink, footer, brand, wishToggle, searchBtn, cartToggle, themeToggle].forEach((el) => {
    assert.strictEqual(el.getAttribute("data-nav-inert"), null, `${el.id} drops data-nav-inert`);
  });
  [brand, wishToggle, searchBtn, cartToggle, themeToggle].forEach((el) => {
    assert.strictEqual(el.hasAttribute("inert"), false, `${el.id} un-inerts on drawer close`);
  });
  assert.strictEqual(main.getAttribute("data-nav-inert"), null);
  assert.strictEqual(main.getAttribute("data-yl-cart-inert"), "1");
  assert.strictEqual(main.hasAttribute("inert"), true, "main stays inert while cart claim holds");
  assert.strictEqual(unmanagedInert.hasAttribute("inert"), true, "unmanaged inert preserved");

  // Releasing cart claim clears remaining inert on body children
  api.setSiblingsInert(false, [], "data-yl-cart-inert");
  assert.strictEqual(main.hasAttribute("inert"), false);
  assert.strictEqual(skipLink.hasAttribute("inert"), false);
  assert.strictEqual(footer.hasAttribute("inert"), false);
});

test("trapDialogTabFocus with extraStops cycles Tab and Shift+Tab strictly between drawer controls and external toggle", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-modal.js"), "utf8");
  const documentMock = { activeElement: null };
  const makeControl = (id, opts = {}) => ({
    id,
    tagName: opts.tagName || "A",
    disabled: !!opts.disabled,
    hidden: !!opts.hidden,
    tabIndex: typeof opts.tabIndex === "number" ? opts.tabIndex : 0,
    hasAttribute: (k) => (k === "inert" ? !!opts.inert : false),
    getAttribute: () => null,
    closest: () => null,
    focus() {
      documentMock.activeElement = this;
    }
  });

  const firstLink = makeControl("firstLink");
  const middleLink = makeControl("middleLink");
  const langSelect = makeControl("mobileLangSelect", { tagName: "SELECT" });
  const navToggle = makeControl("navToggle", { tagName: "BUTTON" });
  const inertBtn = makeControl("wishToggle", { tagName: "BUTTON", inert: true });
  const container = {
    querySelectorAll: () => [firstLink, middleLink, langSelect]
  };

  const sandbox = { window: {}, document: documentMock };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-focus-live.js" });
  vm.runInNewContext(modalSrc, sandbox, { filename: "a11y-modal.js" });
  const api = sandbox.YL_A11y;

  const makeTabEvent = (shiftKey) => ({
    key: "Tab",
    shiftKey: !!shiftKey,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    }
  });

  // Forward Tab from last drawer control (#mobileLangSelect) -> navToggle
  documentMock.activeElement = langSelect;
  const e1 = makeTabEvent(false);
  api.trapDialogTabFocus(e1, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e1.defaultPrevented, true, "Tab from last drawer item prevents default");
  assert.strictEqual(documentMock.activeElement, navToggle, "Tab from last item moves to toggle");

  // Forward Tab from navToggle -> wraps to firstLink
  const e2 = makeTabEvent(false);
  api.trapDialogTabFocus(e2, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e2.defaultPrevented, true, "Tab from toggle prevents default");
  assert.strictEqual(documentMock.activeElement, firstLink, "Tab from toggle wraps to first link");

  // Forward Tab from firstLink -> allows native Tab to middleLink
  const e3 = makeTabEvent(false);
  api.trapDialogTabFocus(e3, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e3.defaultPrevented, false, "Tab inside drawer uses native tab order");

  // Backward Shift+Tab from firstLink -> navToggle
  documentMock.activeElement = firstLink;
  const e4 = makeTabEvent(true);
  api.trapDialogTabFocus(e4, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e4.defaultPrevented, true, "Shift+Tab from first link prevents default");
  assert.strictEqual(
    documentMock.activeElement,
    navToggle,
    "Shift+Tab from first link moves to toggle"
  );

  // Backward Shift+Tab from navToggle -> langSelect
  const e5 = makeTabEvent(true);
  api.trapDialogTabFocus(e5, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e5.defaultPrevented, true, "Shift+Tab from toggle prevents default");
  assert.strictEqual(
    documentMock.activeElement,
    langSelect,
    "Shift+Tab from toggle moves to last drawer control"
  );

  // Backward Shift+Tab from langSelect -> allows native Shift+Tab to middleLink
  const e6 = makeTabEvent(true);
  api.trapDialogTabFocus(e6, container, "a, button, select", { extraStops: [navToggle, inertBtn] });
  assert.strictEqual(e6.defaultPrevented, false, "Shift+Tab inside drawer uses native tab order");

  // Focus outside recovers to firstLink on Tab and navToggle on Shift+Tab
  documentMock.activeElement = inertBtn;
  const e7 = makeTabEvent(false);
  api.trapDialogTabFocus(e7, container, "a, button, select", { extraStops: [navToggle] });
  assert.strictEqual(e7.defaultPrevented, true);
  assert.strictEqual(documentMock.activeElement, firstLink);

  documentMock.activeElement = inertBtn;
  const e8 = makeTabEvent(true);
  api.trapDialogTabFocus(e8, container, "a, button, select", { extraStops: [navToggle] });
  assert.strictEqual(e8.defaultPrevented, true);
  assert.strictEqual(documentMock.activeElement, navToggle);
});

test("createDockHeightSync batches reads before writes and skips redundant writes when unchanged", () => {
  const ops = [];
  let dockHeight = 180;
  let drawerHeight = 800;
  const props = {};
  const attrs = {};
  const drawer = {
    get clientHeight() {
      ops.push("read:clientHeight");
      return drawerHeight;
    },
    style: {
      setProperty(k, v) {
        ops.push("write:setProperty:" + k + "=" + v);
        props[k] = v;
      },
      removeProperty(k) {
        ops.push("write:removeProperty:" + k);
        delete props[k];
      },
      getPropertyValue(k) {
        return props[k] || "";
      }
    },
    hasAttribute(k) {
      return Object.hasOwn(attrs, k);
    },
    toggleAttribute(k, force) {
      ops.push("write:toggleAttribute:" + k + "=" + !!force);
      if (force) attrs[k] = "";
      else delete attrs[k];
    }
  };
  const dock = {
    get offsetHeight() {
      ops.push("read:offsetHeight");
      return dockHeight;
    }
  };

  const sync = a11yDrawer.createDockHeightSync(0.6);
  sync(drawer, dock);
  assert.deepStrictEqual(
    ops,
    ["read:offsetHeight", "read:clientHeight", "write:setProperty:--yl-cart-dock-h=180px"],
    "reads both offsetHeight and clientHeight before writing and skips false toggleAttribute when absent"
  );
  assert.strictEqual(props["--yl-cart-dock-h"], "180px");
  assert.strictEqual(drawer.hasAttribute("data-yl-dock-tall"), false);

  ops.length = 0;
  sync(drawer, dock);
  assert.deepStrictEqual(
    ops,
    ["read:offsetHeight", "read:clientHeight"],
    "skips style and attribute writes when height and tall state are unchanged"
  );

  ops.length = 0;
  dockHeight = 360;
  drawerHeight = 520;
  sync(drawer, dock);
  assert.deepStrictEqual(ops, [
    "read:offsetHeight",
    "read:clientHeight",
    "write:setProperty:--yl-cart-dock-h=360px",
    "write:toggleAttribute:data-yl-dock-tall=true"
  ]);
  assert.strictEqual(drawer.hasAttribute("data-yl-dock-tall"), true);

  ops.length = 0;
  sync(drawer, dock);
  assert.deepStrictEqual(ops, ["read:offsetHeight", "read:clientHeight"]);

  ops.length = 0;
  dockHeight = 180;
  drawerHeight = 800;
  sync(drawer, dock);
  assert.deepStrictEqual(ops, [
    "read:offsetHeight",
    "read:clientHeight",
    "write:setProperty:--yl-cart-dock-h=180px",
    "write:toggleAttribute:data-yl-dock-tall=false"
  ]);
  assert.strictEqual(drawer.hasAttribute("data-yl-dock-tall"), false);
});

test("markScrollGutter skips removals when gutter is 0 and attribute is absent, and sets/clears cleanly when present", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-drawer.js"), "utf8");
  const ops = [];
  const attrs = {};
  const props = {};
  let clientW = 390;
  const html = {
    get clientWidth() {
      ops.push("read:clientWidth");
      return clientW;
    },
    hasAttribute(k) {
      return Object.hasOwn(attrs, k);
    },
    setAttribute(k, v) {
      ops.push("write:setAttribute:" + k);
      attrs[k] = String(v);
    },
    removeAttribute(k) {
      ops.push("write:removeAttribute:" + k);
      delete attrs[k];
    },
    style: {
      getPropertyValue(k) {
        return props[k] || "";
      },
      setProperty(k, v) {
        ops.push("write:setProperty:" + k + "=" + v);
        props[k] = v;
      },
      removeProperty(k) {
        ops.push("write:removeProperty:" + k);
        delete props[k];
      }
    }
  };
  const sandbox = {
    window: {},
    document: { documentElement: html }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "a11y-drawer.js" });
  const api = sandbox.YL_A11yDrawer;

  api.markScrollGutter({ innerWidth: 390 }, false);
  assert.deepStrictEqual(
    ops,
    ["read:clientWidth"],
    "gutter === 0 with absent attribute performs no removeAttribute or removeProperty"
  );

  ops.length = 0;
  clientW = 1184;
  api.markScrollGutter({ innerWidth: 1200 }, false);
  assert.deepStrictEqual(ops, [
    "read:clientWidth",
    "write:setAttribute:data-yl-scroll-gutter",
    "write:setProperty:--yl-scroll-gutter=16px"
  ]);

  ops.length = 0;
  api.markScrollGutter({ innerWidth: 1200 }, false);
  assert.deepStrictEqual(ops, ["read:clientWidth"]);

  ops.length = 0;
  clientW = 1200;
  api.markScrollGutter({ innerWidth: 1200 }, false);
  assert.deepStrictEqual(ops, [
    "read:clientWidth",
    "write:removeAttribute:data-yl-scroll-gutter",
    "write:removeProperty:--yl-scroll-gutter"
  ]);
});

test("delegated YL_A11y modal methods degrade safely when YL_A11yModal is not loaded in a browser", () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, "assets/js/modules/a11y-focus-live.js"), "utf8");
  const sandbox = { window: {} };
  sandbox.window = sandbox;
  vm.runInNewContext(coreSrc, sandbox, { filename: "a11y-focus-live.js" });
  const api = sandbox.YL_A11y;
  assert.strictEqual(sandbox.YL_A11yModal, undefined);

  const openerBtn = { focus() {} };
  assert.doesNotThrow(() => {
    api.setSiblingsInert(true, [], "data-test-inert");
    assert.strictEqual(api.pickOpener(null, null), null);
    assert.strictEqual(api.pickOpener(openerBtn, null), openerBtn);
    assert.strictEqual(api.restoreOpener(null), false);
    assert.strictEqual(api.hasOtherModalDialog(null), false);
    assert.deepStrictEqual(
      { ...api.handoffModalDialog(null) },
      {
        blocked: false,
        opener: null,
        dialog: null
      }
    );
    assert.strictEqual(api.flashInlineConfirm(null), false);
    assert.strictEqual(api.focusIsIn(".any"), true);
    api.trapDialogTabFocus({ key: "Tab", preventDefault() {} }, null, "*");
  });
  const watch = api.createResizeWatcher(() => {});
  assert.strictEqual(
    typeof watch,
    "function",
    "createResizeWatcher returns a callable no-op when YL_A11yModal is absent"
  );
  assert.doesNotThrow(() => watch([{}]));
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);

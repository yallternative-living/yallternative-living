/**
 * @fileoverview Unit tests for scripts/lib/mock-dom.js
 * Verifies core DOM primitives, Web Storage mock behavior, and every opt-in
 * capability flag.
 *
 * Run: node scripts/mock-dom.test.js
 */

"use strict";

const assert = require("assert");
const { createMockElement, createMockStorage } = require("./lib/mock-dom.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log("Running mock-dom.js unit tests...\n");

// ---------------------------------------------------------------------------
// createMockStorage
// ---------------------------------------------------------------------------
test("createMockStorage: getItem / setItem / removeItem / clear / length / key", () => {
  const s = createMockStorage();
  assert.strictEqual(s.getItem("missing"), null);
  assert.strictEqual(s.length, 0);
  assert.strictEqual(s.key(0), null);

  s.setItem("count", 42);
  assert.strictEqual(s.getItem("count"), "42");
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s.key(0), "count");

  // Empty string values are preserved (not coerced to null)
  s.setItem("empty", "");
  assert.strictEqual(s.getItem("empty"), "");
  assert.strictEqual(s.length, 2);

  s.removeItem("count");
  assert.strictEqual(s.getItem("count"), null);
  assert.strictEqual(s.length, 1);

  s.clear();
  assert.strictEqual(s.length, 0);
  assert.strictEqual(s.getItem("empty"), null);
});

test("createMockStorage: instances are isolated", () => {
  const a = createMockStorage();
  const b = createMockStorage();
  a.setItem("k", "v");
  assert.strictEqual(b.getItem("k"), null);
});

// ---------------------------------------------------------------------------
// createMockElement: default core primitives
// ---------------------------------------------------------------------------
test("default: tagName, attributes, id, href, hidden, dataset, style", () => {
  const def = createMockElement();
  assert.strictEqual(def.tagName, "DIV");

  const a = createMockElement("a");
  assert.strictEqual(a.tagName, "A");
  assert.strictEqual(a.getAttribute("href"), null);
  assert.strictEqual(a.hasAttribute("href"), false);

  a.setAttribute("href", "/shop.html");
  assert.strictEqual(a.getAttribute("href"), "/shop.html");
  assert.strictEqual(a.hasAttribute("href"), true);
  assert.strictEqual(a.href, "/shop.html");

  a.href = "/events.html";
  assert.strictEqual(a.getAttribute("href"), "/events.html");

  a.id = "hero-link";
  assert.strictEqual(a.getAttribute("id"), "hero-link");
  a.setAttribute("id", "footer-link");
  assert.strictEqual(a.id, "footer-link");

  assert.strictEqual(a.hidden, false);
  a.hidden = true;
  assert.strictEqual(a.hidden, true);
  assert.strictEqual(a.hasAttribute("hidden"), true);
  a.removeAttribute("hidden");
  assert.strictEqual(a.hidden, false);

  a.setAttribute("hidden", "");
  assert.strictEqual(a.hidden, true);
  a.hidden = false;
  assert.strictEqual(a.hasAttribute("hidden"), false);

  a.dataset.slug = "witch-hazel";
  assert.strictEqual(a.dataset.slug, "witch-hazel");

  a.style.display = "none";
  assert.strictEqual(a.style.display, "none");
  assert.strictEqual(typeof a.style.setProperty, "undefined");
});

test("default: classList and className stay synchronized", () => {
  const el = createMockElement("section");
  el.classList.add("alpha", "beta");
  assert.strictEqual(el.classList.contains("alpha"), true);
  assert.strictEqual(el.className, "alpha beta");

  el.classList.remove("alpha");
  assert.strictEqual(el.className, "beta");

  assert.strictEqual(el.classList.toggle("gamma"), true);
  assert.strictEqual(el.classList.contains("gamma"), true);
  assert.strictEqual(el.classList.toggle("gamma"), false);
  assert.strictEqual(el.classList.contains("gamma"), false);

  assert.strictEqual(el.classList.toggle("forced", true), true);
  assert.strictEqual(el.classList.contains("forced"), true);
  assert.strictEqual(el.classList.toggle("forced", false), false);
  assert.strictEqual(el.classList.contains("forced"), false);

  el.className = "  one   two  ";
  assert.strictEqual(el.classList.contains("one"), true);
  assert.strictEqual(el.classList.contains("two"), true);
  assert.strictEqual(el.classList.contains("beta"), false);
  assert.strictEqual(el.className, "one two");
});

test("default: child tree mutations (appendChild, insertBefore, removeChild, remove, firstChild, parentNode)", () => {
  const parent = createMockElement("ul");
  const c1 = createMockElement("li");
  const c2 = createMockElement("li");
  const c3 = createMockElement("li");

  assert.strictEqual(parent.firstChild, null);
  assert.strictEqual(parent.appendChild(c1), c1);
  assert.strictEqual(c1.parentNode, parent);
  assert.strictEqual(parent.firstChild, c1);
  assert.strictEqual(parent.children.length, 1);

  parent.insertBefore(c2, c1);
  assert.deepStrictEqual(parent.children, [c2, c1]);
  assert.strictEqual(c2.parentNode, parent);

  // insertBefore with null/missing ref unshifts to front
  parent.insertBefore(c3, null);
  assert.deepStrictEqual(parent.children, [c3, c2, c1]);

  parent.removeChild(c2);
  assert.strictEqual(c2.parentNode, null);
  assert.deepStrictEqual(parent.children, [c3, c1]);

  c3.remove();
  assert.strictEqual(c3.parentNode, null);
  assert.deepStrictEqual(parent.children, [c1]);
});

test("default: events (addEventListener, removeEventListener, dispatchEvent, bubbling)", () => {
  const parent = createMockElement("div");
  const child = createMockElement("button");
  parent.appendChild(child);

  const calls = [];
  const onChild = (e) => calls.push(`child:${e.type}`);
  const onParent = (e) => calls.push(`parent:${e.type}`);

  child.addEventListener("click", onChild);
  parent.addEventListener("click", onParent);

  child.dispatchEvent({ type: "click", bubbles: false });
  assert.deepStrictEqual(calls, ["child:click"]);

  child.dispatchEvent({ type: "click", bubbles: true });
  assert.deepStrictEqual(calls, ["child:click", "child:click", "parent:click"]);

  child.removeEventListener("click", onChild);
  child.dispatchEvent({ type: "click", bubbles: true });
  assert.deepStrictEqual(calls, ["child:click", "child:click", "parent:click", "parent:click"]);
});

test("default: innerHTML, textContent, closest, focus, querySelector, querySelectorAll", () => {
  const el = createMockElement("div");
  el.innerHTML = "<b>hi</b>";
  assert.strictEqual(el.innerHTML, "<b>hi</b>");
  el.textContent = "plain";
  assert.strictEqual(el.textContent, "plain");
  assert.strictEqual(el.closest(".anything"), null);
  assert.doesNotThrow(() => el.focus());

  const stub1 = el.querySelector(".foo");
  const stub2 = el.querySelector(".foo");
  assert.strictEqual(stub1.tagName, "DIV");
  assert.notStrictEqual(stub1, stub2);
  assert.deepStrictEqual(el.querySelectorAll(".foo"), []);
});

// ---------------------------------------------------------------------------
// Opt-in flags
// ---------------------------------------------------------------------------
test("opt-in styleCustomProperties: setProperty, getPropertyValue, removeProperty", () => {
  const el = createMockElement("html", { styleCustomProperties: true });
  assert.strictEqual(el.style.getPropertyValue("--accent"), "");
  el.style.setProperty("--accent", "#c0392b");
  assert.strictEqual(el.style.getPropertyValue("--accent"), "#c0392b");
  el.style.removeProperty("--accent");
  assert.strictEqual(el.style.getPropertyValue("--accent"), "");
  el.style.color = "red";
  assert.strictEqual(el.style.color, "red");
});

test("opt-in autoCreateQuerySelector: boolean mode caches stubs and propagates options", () => {
  const el = createMockElement("div", { autoCreateQuerySelector: true });
  const a = el.querySelector("#cart-total");
  const b = el.querySelector("#cart-total");
  assert.strictEqual(a, b);
  assert.strictEqual(a.id, "cart-total");
  assert.deepStrictEqual(el.querySelectorAll("#cart-total"), [a]);

  // Nested querySelector inherits autoCreateQuerySelector
  const nested1 = a.querySelector(".line");
  const nested2 = a.querySelector(".line");
  assert.strictEqual(nested1, nested2);
});

test("opt-in autoCreateQuerySelector: object mode supports _qs, child lookup, _autoQs, and _qsa", () => {
  const el = createMockElement("div", {
    autoCreateQuerySelector: {
      matchChildren: true,
      cacheKey: "_autoQs",
      querySelectorAllFromQsa: true
    }
  });
  const realChild = createMockElement("span");
  realChild.classList.add("badge");
  el.appendChild(realChild);

  assert.strictEqual(el.querySelector(".badge"), realChild);

  const manual = createMockElement("button");
  el._qs = { ".manual": manual };
  assert.strictEqual(el.querySelector(".manual"), manual);

  const auto = el.querySelector("#missing");
  assert.strictEqual(auto.id, "missing");
  assert.strictEqual(el._autoQs["#missing"], auto);
  assert.strictEqual(el.querySelector("#missing"), auto);

  assert.deepStrictEqual(el.querySelectorAll(".none"), []);
  el._qsa = { ".items": [realChild] };
  assert.deepStrictEqual(el.querySelectorAll(".items"), [realChild]);
});

test("opt-in computedInnerHTML: true serializes anchor children, 'elements' also wraps span/div", () => {
  const list = createMockElement("div", { computedInnerHTML: true });
  assert.strictEqual(list.innerHTML, "");
  list.innerHTML = "fallback";
  assert.strictEqual(list.innerHTML, "fallback");

  const link = createMockElement("a", { computedInnerHTML: true });
  link.setAttribute("href", "/shop.html");
  link.textContent = "Shop";
  list.appendChild(link);
  assert.strictEqual(list.innerHTML, '<a href="/shop.html">Shop</a>');

  const rich = createMockElement("div", { computedInnerHTML: "elements" });
  const span = createMockElement("span", { computedInnerHTML: "elements" });
  span.className = "tag";
  span.textContent = "New";
  rich.appendChild(span);
  assert.strictEqual(rich.innerHTML, '<span class="tag">New</span>');
});

test("opt-in dialogMethods: showModal and close manage open state and emit close event", () => {
  const dialog = createMockElement("dialog", { dialogMethods: true });
  let closedCount = 0;
  dialog.addEventListener("close", () => {
    closedCount++;
  });

  dialog.showModal();
  assert.strictEqual(dialog.open, true);
  assert.strictEqual(dialog.hasAttribute("open"), true);

  dialog.close();
  assert.strictEqual(dialog.open, false);
  assert.strictEqual(dialog.hasAttribute("open"), false);
  assert.strictEqual(closedCount, 1);
});

test("opt-in reflectAttributes: mirrors attributes onto own properties", () => {
  const link = createMockElement("link", { reflectAttributes: true });
  link.setAttribute("rel", "prefetch");
  assert.strictEqual(link.rel, "prefetch");
  assert.strictEqual(link.getAttribute("rel"), "prefetch");
  link.removeAttribute("rel");
  assert.strictEqual(link.rel, undefined);
  assert.strictEqual(link.hasAttribute("rel"), false);

  link.as = "document";
  assert.strictEqual(link.hasAttribute("as"), true);
  assert.strictEqual(link.getAttribute("as"), "document");
});

test("opt-in overrides: installs methods and preserves getter/setter descriptors", () => {
  let backing = "init";
  const el = createMockElement("button", {
    overrides: {
      _fire(type) {
        (this._listeners[type] || []).slice().forEach((fn) => fn({ type, target: this }));
      },
      closest(sel) {
        return sel === ".btn" ? this : null;
      },
      get customProp() {
        return backing;
      },
      set customProp(val) {
        backing = String(val).toUpperCase();
      }
    }
  });

  let fired = false;
  el.addEventListener("click", (e) => {
    fired = e.target === el;
  });
  el._fire("click");
  assert.strictEqual(fired, true);
  assert.strictEqual(el.closest(".btn"), el);
  assert.strictEqual(el.closest(".other"), null);

  assert.strictEqual(el.customProp, "init");
  el.customProp = "updated";
  assert.strictEqual(el.customProp, "UPDATED");
});

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);

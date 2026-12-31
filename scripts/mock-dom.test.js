/**
 * @fileoverview Unit tests for scripts/lib/mock-dom.js
 * Verifies core DOM primitives, Web Storage mock behavior, and every opt-in
 * capability flag.
 *
 * Run: node scripts/mock-dom.test.js
 */

"use strict";

const assert = require("assert");
const {
  createMockElement,
  createMockStorage,
  createMockTextNode,
  installMockDomGlobals
} = require("./lib/mock-dom.js");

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

// ---------------------------------------------------------------------------
// Additive defaults: nodeType and class attribute synchronization
// ---------------------------------------------------------------------------
test("default: nodeType is 1 and setAttribute/removeAttribute('class') sync with className & classList", () => {
  const el = createMockElement("div");
  assert.strictEqual(el.nodeType, 1);

  el.setAttribute("class", "card featured");
  assert.strictEqual(el.getAttribute("class"), "card featured");
  assert.strictEqual(el.className, "card featured");
  assert.strictEqual(el.classList.contains("card"), true);
  assert.strictEqual(el.classList.contains("featured"), true);

  el.removeAttribute("class");
  assert.strictEqual(el.getAttribute("class"), null);
  assert.strictEqual(el.className, "");
  assert.strictEqual(el.classList.contains("card"), false);
});

// ---------------------------------------------------------------------------
// createMockTextNode & opt-in textNodes
// ---------------------------------------------------------------------------
test("createMockTextNode: creates nodeType 3 node with stringified textContent", () => {
  const t = createMockTextNode("hello");
  assert.strictEqual(t.nodeType, 3);
  assert.strictEqual(t.textContent, "hello");
  assert.strictEqual(t.parentNode, null);
  assert.deepStrictEqual(t.childNodes, []);

  assert.strictEqual(createMockTextNode(null).textContent, "");
  assert.strictEqual(createMockTextNode(undefined).textContent, "");
  assert.strictEqual(createMockTextNode(42).textContent, "42");
});

test("opt-in textNodes: separates childNodes from children, backs textContent, detaches moved nodes", () => {
  const parentA = createMockElement("div", { textNodes: true });
  const parentB = createMockElement("div", { textNodes: true });
  const span = createMockElement("span", { textNodes: true });
  span.textContent = "world";

  const lead = createMockTextNode("hello ");
  parentA.appendChild(lead);
  parentA.appendChild(span);

  assert.strictEqual(parentA.childNodes.length, 2);
  assert.strictEqual(parentA.children.length, 1);
  assert.strictEqual(parentA.children[0], span);
  assert.strictEqual(parentA.firstChild, lead);
  assert.strictEqual(parentA.textContent, "hello world");

  // Moving span to parentB detaches it from parentA
  parentB.appendChild(span);
  assert.strictEqual(span.parentNode, parentB);
  assert.strictEqual(parentA.children.length, 0);
  assert.strictEqual(parentA.textContent, "hello ");
  assert.strictEqual(parentB.textContent, "world");

  // insertBefore with null appends to end (unlike default unshift) and detaches
  const first = createMockElement("p", { textNodes: true });
  first.textContent = "1";
  const second = createMockElement("p", { textNodes: true });
  second.textContent = "2";
  parentB.insertBefore(first, span);
  parentB.insertBefore(second, null);
  assert.deepStrictEqual(parentB.children, [first, span, second]);

  // Moving first via insertBefore detaches from old position
  parentA.insertBefore(first, lead);
  assert.strictEqual(first.parentNode, parentA);
  assert.deepStrictEqual(parentA.childNodes, [first, lead]);
  assert.deepStrictEqual(parentB.children, [span, second]);

  // Setting textContent clears childNodes and inserts a text node (or empties)
  parentB.textContent = "replaced";
  assert.strictEqual(parentB.childNodes.length, 1);
  assert.strictEqual(parentB.childNodes[0].nodeType, 3);
  assert.strictEqual(parentB.children.length, 0);
  assert.strictEqual(parentB.textContent, "replaced");

  parentB.textContent = "";
  assert.strictEqual(parentB.childNodes.length, 0);
  assert.strictEqual(parentB.textContent, "");
});

// ---------------------------------------------------------------------------
// opt-in treeSelectors
// ---------------------------------------------------------------------------
test("opt-in treeSelectors: matches, querySelector, querySelectorAll, closest across selectors", () => {
  const mk = (tag) => createMockElement(tag, { textNodes: true, treeSelectors: true });
  const root = mk("section");
  root.id = "orders";
  root.className = "panel active";

  const form = mk("form");
  form.id = "claimForm";
  const radio1 = mk("input");
  radio1.type = "radio";
  radio1.name = "reason";
  radio1.value = "damaged";
  radio1.checked = false;

  const radio2 = mk("input");
  radio2.type = "radio";
  radio2.name = "reason";
  radio2.value = "wrong_item";
  radio2.checked = true;

  const note = mk("p");
  note.className = "hint muted";
  note.setAttribute("data-i18n", "orders.hint");
  note.setAttribute("data-key", "prefix-value");
  note.textContent = "Details";

  form.appendChild(radio1);
  form.appendChild(radio2);
  form.appendChild(note);
  root.appendChild(form);

  assert.strictEqual(root.matches("#orders"), true);
  assert.strictEqual(root.matches("section.panel.active"), true);
  assert.strictEqual(root.matches("div.panel"), false);
  assert.strictEqual(note.matches("[data-i18n]"), true);
  assert.strictEqual(note.matches('[data-i18n="orders.hint"]'), true);
  assert.strictEqual(note.matches('[data-key^="prefix-"]'), true);
  assert.strictEqual(note.matches('[data-key^="other-"]'), false);
  assert.strictEqual(radio2.matches('input[name="reason"]:checked'), true);
  assert.strictEqual(radio1.matches('input[name="reason"]:checked'), false);

  assert.strictEqual(root.querySelector("#claimForm"), form);
  assert.strictEqual(root.querySelector(".hint"), note);
  assert.strictEqual(root.querySelector('form input[name="reason"]:checked'), radio2);
  assert.strictEqual(root.querySelector(".missing"), null);
  assert.deepStrictEqual(root.querySelectorAll("input"), [radio1, radio2]);
  assert.deepStrictEqual(root.querySelectorAll("p, form"), [form, note]);

  assert.strictEqual(radio2.closest("form"), form);
  assert.strictEqual(radio2.closest(".panel"), root);
  assert.strictEqual(radio2.closest(".nonexistent"), null);
});

// ---------------------------------------------------------------------------
// installMockDomGlobals
// ---------------------------------------------------------------------------
test("installMockDomGlobals: installs default globals and returns mutable objects", () => {
  const env = installMockDomGlobals();
  try {
    assert.strictEqual(global.window, env.window);
    assert.strictEqual(global.document, env.document);
    assert.strictEqual(global.localStorage, env.localStorage);
    assert.strictEqual(global.navigator, env.navigator);

    assert.strictEqual(env.window.document, env.document);
    assert.strictEqual(env.window.localStorage, env.localStorage);
    assert.strictEqual(env.window.location.href, "https://yallternativeliving.com");
    assert.strictEqual(env.window.location.pathname, "/");
    assert.strictEqual(env.window.location.hostname, "yallternativeliving.com");
    assert.strictEqual(env.window.location.origin, "https://yallternativeliving.com");
    assert.strictEqual(env.window.location.search, "");
    assert.strictEqual(env.window.location.hash, "");
    assert.strictEqual(env.navigator.userAgent, "node");
    assert.strictEqual(env.document.documentElement.tagName, "HTML");
    assert.strictEqual(env.document.body.tagName, "BODY");
    assert.strictEqual(env.document.getElementById("missing"), null);
    assert.strictEqual(env.document.querySelector(".missing"), null);
    assert.deepStrictEqual(env.document.querySelectorAll(".missing"), []);
    assert.strictEqual(env.document.createElement("div").tagName, "DIV");
    assert.strictEqual(env.window.matchMedia("(prefers-reduced-motion: reduce)").matches, false);

    // Direct mutability for in-test temporary patching
    env.window.YL_CONTENT = { site: { name: "Test" } };
    env.window.location.search = "?utm=test";
    env.document.createElement = () => ({ tagName: "CUSTOM" });
    assert.strictEqual(global.window.YL_CONTENT.site.name, "Test");
    assert.strictEqual(global.window.location.search, "?utm=test");
    assert.strictEqual(global.document.createElement("span").tagName, "CUSTOM");

    env.localStorage.setItem("k", "v");
    assert.strictEqual(global.localStorage.getItem("k"), "v");
  } finally {
    env.restore();
  }
});

test("installMockDomGlobals: supports pathname, location, navigator, document, and window overrides", () => {
  const env = installMockDomGlobals({
    pathname: "/events.html",
    location: { search: "?market=landrum" },
    navigator: { platform: "MacIntel" },
    document: { title: "Events" },
    window: { innerWidth: 1200 }
  });
  try {
    assert.strictEqual(env.window.location.pathname, "/events.html");
    assert.strictEqual(env.window.location.href, "https://yallternativeliving.com/events.html");
    assert.strictEqual(env.window.location.search, "?market=landrum");
    assert.strictEqual(env.navigator.userAgent, "node");
    assert.strictEqual(env.navigator.platform, "MacIntel");
    assert.strictEqual(env.document.title, "Events");
    assert.strictEqual(env.window.innerWidth, 1200);
  } finally {
    env.restore();
  }
});

test("installMockDomGlobals: supports custom localStorage override", () => {
  const customStorage = createMockStorage();
  customStorage.setItem("seeded", "yes");

  const env = installMockDomGlobals({ localStorage: customStorage });
  try {
    assert.strictEqual(env.localStorage, customStorage);
    assert.strictEqual(env.window.localStorage, customStorage);
    assert.strictEqual(global.localStorage, customStorage);
    assert.strictEqual(global.localStorage.getItem("seeded"), "yes");
  } finally {
    env.restore();
  }
});

test("installMockDomGlobals: restore() cleans up new globals and restores prior descriptors", () => {
  const origWindowDesc = Object.getOwnPropertyDescriptor(global, "window");
  const origDocumentDesc = Object.getOwnPropertyDescriptor(global, "document");
  const origStorageDesc = Object.getOwnPropertyDescriptor(global, "localStorage");
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(global, "navigator");

  const env = installMockDomGlobals({
    pathname: "/journal.html",
    navigator: { platform: "MacIntel" }
  });
  assert.strictEqual(global.window.location.pathname, "/journal.html");
  assert.strictEqual(global.navigator.platform, "MacIntel");

  env.restore();
  // Calling restore() a second time is a safe no-op
  env.restore();

  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(global, "window"), origWindowDesc);
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(global, "document"), origDocumentDesc);
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(global, "localStorage"), origStorageDesc);
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(global, "navigator"), origNavigatorDesc);
});

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);

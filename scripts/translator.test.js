/**
 * @fileoverview Unit test suite for client-side self-hosted localization engine (assets/js/translator.js).
 * Validates DOM initialization, ARIA attributes, keyboard navigation, dictionary integrity,
 * in-place translation, brand glossary protection, MutationObserver updates, event dispatch,
 * persistence, URL params, fallback handling, and zero network/cookie invariants.
 *
 * Run: node scripts/translator.test.js
 */
const assert = require("assert");

// ==========================================================
// Mock DOM Infrastructure
// ==========================================================

class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
  }
}

class MockTextNode extends MockNode {
  constructor(text) {
    super(3);
    this.nodeValue = text !== undefined ? String(text) : "";
  }

  get textContent() {
    return this.nodeValue;
  }

  set textContent(val) {
    this.nodeValue = String(val);
  }
}

class MockElement extends MockNode {
  constructor(tagName) {
    super(1);
    this.tagName = String(tagName).toUpperCase();
    this.id = "";
    this.className = "";
    this._attributes = new Map();
    this.style = {};
    this.childNodes = [];
    this._listeners = new Map();
    this.type = "button";
    this.placeholder = "";

    const self = this;
    this.classList = {
      add(...names) {
        const classes = new Set(self.className ? self.className.split(/\s+/).filter(Boolean) : []);
        names.forEach((n) => classes.add(n));
        self.className = Array.from(classes).join(" ");
      },
      remove(...names) {
        const classes = new Set(self.className ? self.className.split(/\s+/).filter(Boolean) : []);
        names.forEach((n) => classes.delete(n));
        self.className = Array.from(classes).join(" ");
      },
      contains(name) {
        const classes = self.className ? self.className.split(/\s+/).filter(Boolean) : [];
        return classes.includes(name);
      },
      toggle(name) {
        if (this.contains(name)) {
          this.remove(name);
          return false;
        }
        this.add(name);
        return true;
      }
    };
  }

  get _children() {
    return this.childNodes;
  }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newChild, refChild) {
    if (!newChild) return newChild;
    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild);
    }
    newChild.parentNode = this;
    if (!refChild) {
      this.childNodes.push(newChild);
      return newChild;
    }
    const idx = this.childNodes.indexOf(refChild);
    if (idx === -1) {
      this.childNodes.push(newChild);
    } else {
      this.childNodes.splice(idx, 0, newChild);
    }
    return newChild;
  }

  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  getAttribute(name) {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    if (name === "placeholder")
      return this.placeholder || this._attributes.get("placeholder") || null;
    return this._attributes.has(name) ? this._attributes.get(name) : null;
  }

  setAttribute(name, val) {
    const strVal = String(val);
    if (name === "id") this.id = strVal;
    else if (name === "class") this.className = strVal;
    else if (name === "placeholder") {
      this.placeholder = strVal;
      this._attributes.set(name, strVal);
    } else {
      this._attributes.set(name, strVal);
    }
  }

  removeAttribute(name) {
    if (name === "id") this.id = "";
    else if (name === "class") this.className = "";
    else if (name === "placeholder") {
      this.placeholder = "";
      this._attributes.delete(name);
    } else {
      this._attributes.delete(name);
    }
  }

  hasAttribute(name) {
    if (name === "id") return Boolean(this.id);
    if (name === "class") return Boolean(this.className);
    if (name === "placeholder")
      return Boolean(this.placeholder || this._attributes.has("placeholder"));
    return this._attributes.has(name);
  }

  contains(other) {
    if (!other) return false;
    let curr = other;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  get textContent() {
    let text = "";
    for (const child of this.childNodes) {
      if (child.nodeType === 3) {
        text += child.nodeValue;
      } else if (child.nodeType === 1) {
        text += child.textContent;
      }
    }
    return text;
  }

  set textContent(val) {
    this.childNodes.forEach((c) => {
      c.parentNode = null;
    });
    this.childNodes = [];
    if (val !== null && val !== undefined) {
      const tn = new MockTextNode(String(val));
      tn.parentNode = this;
      this.childNodes.push(tn);
    }
  }

  get innerHTML() {
    let html = "";
    for (const child of this.childNodes) {
      if (child.nodeType === 3) {
        html += child.nodeValue;
      } else if (child.nodeType === 1) {
        const tag = child.tagName.toLowerCase();
        let attrs = "";
        if (child.id) attrs += ` id="${child.id}"`;
        if (child.className) attrs += ` class="${child.className}"`;
        child._attributes.forEach((v, k) => {
          attrs += ` ${k}="${v}"`;
        });
        html += `<${tag}${attrs}>${child.innerHTML}</${tag}>`;
      }
    }
    return html;
  }

  set innerHTML(htmlStr) {
    this.childNodes.forEach((c) => {
      c.parentNode = null;
    });
    this.childNodes = [];
    if (!htmlStr) return;

    if (htmlStr.includes('<span class="lang-current-code">')) {
      const m = htmlStr.match(/<span class="lang-current-code">([\s\S]*?)<\/span>/);
      const span = new MockElement("span");
      span.className = "lang-current-code";
      span.textContent = m ? m[1] : "";
      this.appendChild(span);
    } else if (!htmlStr.includes("<")) {
      this.textContent = htmlStr;
    } else {
      const tn = new MockTextNode(htmlStr);
      this.appendChild(tn);
    }
  }

  addEventListener(type, handler) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    if (!this._listeners.has(type)) return;
    const list = this._listeners.get(type);
    const idx = list.indexOf(handler);
    if (idx !== -1) list.splice(idx, 1);
  }

  dispatchEvent(event) {
    const list = this._listeners.get(event.type) || [];
    event.target = this;
    for (const h of list) {
      h.call(this, event);
    }
    return !event.defaultPrevented;
  }

  focus() {
    if (global.document) {
      global.document.activeElement = this;
    }
  }

  querySelector(selector) {
    const results = this.querySelectorAll(selector);
    return results.length > 0 ? results[0] : null;
  }

  /**
   * Minimal closest(): supports the "[attr]" presence form, which is the only
   * shape translator.js uses ("[lang]"). Present so the language-marking
   * cleanup pass runs here instead of being silently skipped by its
   * `typeof el.closest !== "function"` guard -- an untested branch in a mock
   * that quietly lacks the method is exactly the "absent subject is a pass"
   * failure TEST_INFRA.md warns about.
   */
  closest(selector) {
    const m = /^\[([a-zA-Z-]+)\]$/.exec(selector);
    if (!m) throw new Error("MockElement.closest only implements [attr]: " + selector);
    let curr = this;
    while (curr && curr.nodeType === 1) {
      if (curr.hasAttribute(m[1])) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const matches = [];
    function matchNode(node) {
      if (node.nodeType !== 1) return;

      if (selector.startsWith("#") && node.id === selector.slice(1)) {
        matches.push(node);
      } else if (
        selector.startsWith(".") &&
        node.classList &&
        node.classList.contains(selector.slice(1))
      ) {
        matches.push(node);
      } else if (selector.includes("[data-lang=")) {
        const m = selector.match(/\[data-lang="([^"]+)"\]/);
        if (m && node.getAttribute("data-lang") === m[1]) {
          matches.push(node);
        }
      } else if (selector === ".lang-option.active") {
        if (
          node.classList &&
          node.classList.contains("lang-option") &&
          node.classList.contains("active")
        ) {
          matches.push(node);
        }
      } else if (selector === ".lang-option") {
        if (node.classList && node.classList.contains("lang-option")) {
          matches.push(node);
        }
      } else if (selector.toUpperCase() === node.tagName) {
        matches.push(node);
      }

      for (const child of node.childNodes) {
        matchNode(child);
      }
    }

    for (const child of this.childNodes) {
      matchNode(child);
    }
    return matches;
  }
}

class MockLocalStorage {
  constructor() {
    this._store = {};
  }
  getItem(k) {
    return Object.hasOwn(this._store, k) ? this._store[k] : null;
  }
  setItem(k, v) {
    this._store[k] = String(v);
  }
  removeItem(k) {
    delete this._store[k];
  }
  clear() {
    this._store = {};
  }
}

let activeObservers = [];
class MockMutationObserver {
  constructor(callback) {
    this.callback = callback;
    this.target = null;
    this.options = null;
    activeObservers.push(this);
  }
  observe(target, options) {
    this.target = target;
    this.options = options;
  }
  disconnect() {
    const idx = activeObservers.indexOf(this);
    if (idx !== -1) activeObservers.splice(idx, 1);
  }
  trigger(mutations) {
    this.callback(mutations, this);
  }
}

class MockCustomEvent {
  constructor(type, initDict = {}) {
    this.type = type;
    this.detail = initDict.detail || null;
    this.bubbles = Boolean(initDict.bubbles);
    this.cancelable = Boolean(initDict.cancelable);
    this.defaultPrevented = false;
    this.target = null;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
}

// Load dictionaries
/* The dictionaries are one file per language now; locales-data.js carries the
   glossary and the manifest of what exists. This suite pre-loads all of them
   into the registry the way a browser would after visiting every language,
   because what it is testing is the translation engine, not the loader --
   suite 12 covers the loader. */
const localesData = require("../assets/js/locales-data.js");
const LOCALE_MANIFEST = localesData.LOCALE_MANIFEST || localesData.YL_LOCALE_MANIFEST;
const LOCALES = {};
LOCALE_MANIFEST.forEach((entry) => {
  LOCALES[entry.code] = require("../assets/js/locales/" + entry.code + ".js");
});
const BRAND_GLOSSARY = localesData.BRAND_GLOSSARY || localesData.YL_BRAND_GLOSSARY;

/**
 * The Spanish for a key, read from the shipped dictionary.
 *
 * These suites used to hard-code the Spanish ("Añadir al carrito"), which made
 * them a second copy of the dictionary: retargeting es from neutral
 * international Spanish to Latin American Spanish for US readers changed the
 * copy and reddened three suites that were testing the DOM engine, not the
 * wording. What they exist to prove is that the engine PUT THE DICTIONARY
 * VALUE in the right place, so that is what they now assert against.
 *
 * Guarded, because "assert the node equals the dictionary" is worthless if the
 * dictionary entry is missing: an absent subject must fail, not pass.
 */
function es(key) {
  return phraseIn("es", key);
}

/** The same, for any shipped locale. */
function phraseIn(code, key) {
  const value = LOCALES[code] && LOCALES[code].phrases ? LOCALES[code].phrases[key] : null;
  assert.ok(
    typeof value === "string" && value.trim(),
    `fixture: ${code}.json must carry a non-empty ${key}`
  );
  assert.notStrictEqual(
    value,
    LOCALES.en.phrases[key],
    `fixture: ${code}.${key} must differ from the English, or the assertion proves nothing`
  );
  return value;
}

// Setup full browser-like globals
let mockDocument;
let mockWindow;
let mockLocalStorage;

function setupEnvironment(initialUrlSearch = "") {
  activeObservers = [];
  mockLocalStorage = new MockLocalStorage();

  const docElement = new MockElement("html");
  docElement.setAttribute("lang", "en");
  docElement.setAttribute("dir", "ltr");

  const body = new MockElement("body");
  docElement.appendChild(body);

  const docListeners = new Map();

  mockDocument = {
    nodeType: 9,
    documentElement: docElement,
    body: body,
    activeElement: null,
    title: "Y'allternative Living | Handmade Self-Care",
    _cookie: "",
    get cookie() {
      return this._cookie;
    },
    set cookie(val) {
      this._cookie = val;
    },
    createElement: (tag) => new MockElement(tag),
    createTextNode: (text) => new MockTextNode(text),
    getElementById: (id) => {
      function findId(node) {
        if (!node) return null;
        if (node.nodeType === 1 && node.id === id) return node;
        if (node.childNodes) {
          for (const c of node.childNodes) {
            const found = findId(c);
            if (found) return found;
          }
        }
        return null;
      }
      return findId(docElement);
    },
    querySelector: (selector) => docElement.querySelector(selector),
    querySelectorAll: (selector) => docElement.querySelectorAll(selector),
    addEventListener: (type, handler) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(handler);
    },
    removeEventListener: (type, handler) => {
      if (!docListeners.has(type)) return;
      const list = docListeners.get(type);
      const idx = list.indexOf(handler);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent: (event) => {
      const list = docListeners.get(event.type) || [];
      event.target = mockDocument;
      for (const h of list) {
        h.call(mockDocument, event);
      }
      return !event.defaultPrevented;
    },
    createTreeWalker: (rootEl, whatToShow, filter) => {
      const nodes = [];
      function collect(node) {
        if (!node) return;
        if (node !== rootEl) {
          if (filter && typeof filter.acceptNode === "function") {
            const decision = filter.acceptNode(node);
            if (decision === 2) return; // FILTER_REJECT
            if (decision === 1) nodes.push(node); // FILTER_ACCEPT
          } else {
            nodes.push(node);
          }
        }
        if (node.childNodes) {
          for (const child of node.childNodes) {
            collect(child);
          }
        }
      }
      collect(rootEl);
      let idx = -1;
      return {
        nextNode: () => {
          idx++;
          return idx < nodes.length ? nodes[idx] : null;
        }
      };
    }
  };

  mockWindow = {
    document: mockDocument,
    location: {
      hostname: "yallternativeliving.com",
      search: initialUrlSearch
    },
    localStorage: mockLocalStorage,
    CustomEvent: MockCustomEvent,
    MutationObserver: MockMutationObserver,
    YL_LOCALES: LOCALES,
    YL_BRAND_GLOSSARY: BRAND_GLOSSARY,
    plausibleEvents: [],
    plausible: function (eventName, options) {
      mockWindow.plausibleEvents.push({ eventName, options });
    }
  };

  global.document = mockDocument;
  global.window = mockWindow;
  global.localStorage = mockLocalStorage;
  global.MutationObserver = MockMutationObserver;
  global.CustomEvent = MockCustomEvent;
  global.YL_LOCALES = LOCALES;
  global.YL_BRAND_GLOSSARY = BRAND_GLOSSARY;
  global.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  global.NodeFilter = {
    SHOW_ALL: 0xffffffff,
    SHOW_ELEMENT: 0x1,
    SHOW_TEXT: 0x4,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3
  };
}

// Initialize environment
setupEnvironment();
const translator = require("../assets/js/translator.js");

// ==========================================================
// Test Runner
// ==========================================================

async function runAllSuites() {
  console.log("==================================================");
  console.log("Running translator.js Unit Test Suites (11/11)");
  console.log("==================================================");

  let passed = 0;
  let failed = 0;

  async function suite(name, testFn) {
    setupEnvironment();
    translator._resetInternalState();
    try {
      await testFn();
      console.log(`  ✓ Suite: ${name}`);
      passed++;
    } catch (e) {
      console.error(`  ✗ Suite: ${name}`);
      console.error(`    Error: ${e.message}`);
      if (e.stack) {
        console.error(
          e.stack
            .split("\n")
            .slice(1, 4)
            .map((l) => "   " + l)
            .join("\n")
        );
      }
      failed++;
    }
  }

  // ----------------------------------------------------
  // Suite 1: init_and_ui
  // ----------------------------------------------------
  await suite("1. init_and_ui: DOM initialization, injection & ARIA contract", async () => {
    const navCta = new MockElement("div");
    navCta.className = "nav-cta";
    mockDocument.body.appendChild(navCta);

    const themeToggle = new MockElement("button");
    themeToggle.id = "themeToggle";
    navCta.appendChild(themeToggle);

    translator.initUI();

    const wrap = mockDocument.getElementById("langSelectorWrap");
    assert.ok(wrap, "#langSelectorWrap should be injected into the DOM");
    assert.strictEqual(
      wrap.className,
      "lang-selector-wrap notranslate",
      "Wrap must have notranslate class"
    );
    assert.strictEqual(wrap.parentNode, navCta, "Wrap must be a child of .nav-cta");

    const toggleBtn = wrap.querySelector(".lang-toggle");
    assert.ok(toggleBtn, ".lang-toggle button must exist");
    /* The accessible name carries the CURRENT language. A bare "Select
       language" overrode the visible "EN" badge, leaving a screen-reader user
       unable to tell which language was active. */
    assert.strictEqual(
      toggleBtn.getAttribute("aria-label"),
      "Select language, current language EN, English"
    );
    assert.strictEqual(toggleBtn.getAttribute("aria-expanded"), "false");
    assert.strictEqual(toggleBtn.getAttribute("aria-haspopup"), "listbox");
    /* aria-haspopup says a popup exists; aria-controls says which one. */
    assert.strictEqual(toggleBtn.getAttribute("aria-controls"), "langDropdown");
    assert.strictEqual(toggleBtn.type, "button");

    const dropdown = wrap.querySelector(".lang-dropdown");
    assert.ok(dropdown, ".lang-dropdown must exist");
    assert.strictEqual(dropdown.id, "langDropdown");
    assert.strictEqual(dropdown.getAttribute("role"), "listbox");
    assert.strictEqual(dropdown.getAttribute("aria-label"), "Select language");

    const options = dropdown.querySelectorAll(".lang-option");
    assert.strictEqual(options.length, 2, "Must contain exactly 2 language option buttons");

    const expectedCodes = ["en", "es"];
    options.forEach((opt, idx) => {
      const code = expectedCodes[idx];
      assert.strictEqual(opt.getAttribute("role"), "option");
      assert.strictEqual(opt.getAttribute("data-lang"), code);
      if (code === "en") {
        assert.strictEqual(opt.getAttribute("aria-selected"), "true");
        assert.ok(opt.classList.contains("active"), "English option should be active initially");
      } else {
        assert.strictEqual(opt.getAttribute("aria-selected"), "false");
      }
    });

    const indicator = toggleBtn.querySelector(".lang-current-code");
    assert.ok(indicator, ".lang-current-code indicator exists");
    assert.strictEqual(indicator.textContent, "EN");

    // Switching to Spanish localizes #langDropdown and .lang-toggle while preserving option endonyms
    await translator.setLanguage("es");
    assert.strictEqual(
      dropdown.getAttribute("aria-label"),
      es("nav.selectLanguage"),
      "#langDropdown aria-label localized to Spanish"
    );
    assert.strictEqual(
      toggleBtn.getAttribute("aria-label"),
      es("tpl.selectLanguageCurrent").replace("{code}", "ES").replace("{name}", "Español"),
      ".lang-toggle aria-label localized to Spanish"
    );
    options.forEach((opt, idx) => {
      assert.strictEqual(
        opt.getAttribute("lang"),
        expectedCodes[idx],
        "option endonym keeps its native lang attribute in Spanish mode"
      );
    });

    // Switching back to English restores English ARIA labels
    await translator.setLanguage("en");
    assert.strictEqual(
      dropdown.getAttribute("aria-label"),
      "Select language",
      "#langDropdown aria-label restored to English"
    );
    assert.strictEqual(
      toggleBtn.getAttribute("aria-label"),
      "Select language, current language EN, English",
      ".lang-toggle aria-label restored to English"
    );
  });

  // ----------------------------------------------------
  // Suite 2: keyboard_navigation
  // ----------------------------------------------------
  await suite("2. keyboard_navigation: ArrowDown, ArrowUp, Enter, Space, Escape, Tab", async () => {
    const navCta = new MockElement("div");
    navCta.className = "nav-cta";
    mockDocument.body.appendChild(navCta);
    translator.initUI();

    const wrap = mockDocument.getElementById("langSelectorWrap");
    const toggleBtn = wrap.querySelector(".lang-toggle");
    const dropdown = wrap.querySelector(".lang-dropdown");
    const options = dropdown.querySelectorAll(".lang-option");

    // Test ArrowDown opens dropdown and focuses active option
    const downEvt = { key: "ArrowDown", preventDefault: () => {}, defaultPrevented: false };
    toggleBtn.dispatchEvent({ type: "keydown", ...downEvt });
    assert.ok(dropdown.classList.contains("open"), "ArrowDown on toggle opens dropdown");
    assert.strictEqual(toggleBtn.getAttribute("aria-expanded"), "true");
    assert.strictEqual(
      mockDocument.activeElement,
      options[0],
      "First active option is focused on open"
    );

    // Test ArrowDown inside dropdown advances focus
    options[0].focus();
    dropdown.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault: () => {} });
    assert.strictEqual(
      mockDocument.activeElement,
      options[1],
      "ArrowDown moves focus to second option (es)"
    );

    // Test ArrowUp moves focus back
    dropdown.dispatchEvent({ type: "keydown", key: "ArrowUp", preventDefault: () => {} });
    assert.strictEqual(
      mockDocument.activeElement,
      options[0],
      "ArrowUp moves focus back to first option (en)"
    );

    /* The count, before indexing by it: options[options.length - 1] is
       simultaneously first and last in a one-option dropdown, which would
       make both the End and Home assertions below pass on a broken picker. */
    assert.strictEqual(options.length, 2, "the dropdown still offers both options");

    // Test End key focuses last option
    dropdown.dispatchEvent({ type: "keydown", key: "End", preventDefault: () => {} });
    assert.strictEqual(
      mockDocument.activeElement,
      options[options.length - 1],
      "End key moves focus to last option (pt)"
    );

    // Test Home key focuses first option
    dropdown.dispatchEvent({ type: "keydown", key: "Home", preventDefault: () => {} });
    assert.strictEqual(
      mockDocument.activeElement,
      options[0],
      "Home key moves focus to first option (en)"
    );

    // Test Escape closes dropdown and returns focus to toggle
    dropdown.dispatchEvent({ type: "keydown", key: "Escape", preventDefault: () => {} });
    assert.strictEqual(dropdown.classList.contains("open"), false, "Escape closes dropdown");
    assert.strictEqual(toggleBtn.getAttribute("aria-expanded"), "false");
    assert.strictEqual(
      mockDocument.activeElement,
      toggleBtn,
      "Escape returns focus to toggle button"
    );

    // Test Space key on toggle opens dropdown
    toggleBtn.dispatchEvent({ type: "keydown", key: " ", preventDefault: () => {} });
    assert.ok(dropdown.classList.contains("open"), "Space key opens dropdown");

    // Test Tab key closes dropdown
    dropdown.dispatchEvent({ type: "keydown", key: "Tab", preventDefault: () => {} });
    assert.strictEqual(dropdown.classList.contains("open"), false, "Tab key closes dropdown");
  });

  // ----------------------------------------------------
  // Suite 3: dictionary_loading_and_integrity
  // ----------------------------------------------------
  await suite(
    "3. dictionary_loading_and_integrity: both languages, phrase count & structure",
    async () => {
      const locales = LOCALES;
      assert.ok(locales, "LOCALES data must be loaded");

      const expectedLangs = ["en", "es"];
      expectedLangs.forEach((code) => {
        assert.ok(locales[code], `Locale ${code} must exist in dictionaries`);
        assert.strictEqual(locales[code].meta.code, code, `Locale ${code} meta.code matches`);
        assert.ok(locales[code].meta.name, `Locale ${code} has a display name`);
        assert.strictEqual(locales[code].meta.dir, "ltr", `Locale ${code} has ltr direction`);
        assert.ok(
          locales[code].phrases && typeof locales[code].phrases === "object",
          `Locale ${code} has phrases object`
        );
        const phraseCount = Object.keys(locales[code].phrases).length;
        assert.ok(
          phraseCount >= 40,
          `Locale ${code} must have at least 40 translated phrases (found ${phraseCount})`
        );
      });

      /* These used to name keys from the first, hand-imagined dictionary --
         nav.about, nav.cart ("Cart"), nav.search ("Search"),
         home.exploreShop ("Explore the Shop"). None of those strings existed
         anywhere in the shipped markup, so the suite was pinning the dictionary
         to a site that did not exist. The dictionary is now generated from the
         rendered pages (scripts/extract-i18n-strings.js) and gated against them
         (validateDictionaryCoverage in scripts/build-site-data.js), so these
         name keys whose English really is on the site. */
      const requiredKeys = [
        "nav.shop",
        "nav.faq",
        "cart.title",
        "search.popularTitle",
        "announcement.shipping",
        "home.heroTitle",
        "footer.joinTheList"
      ];

      expectedLangs.forEach((code) => {
        requiredKeys.forEach((key) => {
          assert.ok(locales[code].phrases[key], `Locale ${code} missing required key '${key}'`);
        });
      });
    }
  );

  // ----------------------------------------------------
  // Suite 4: in_place_dom_translation
  // ----------------------------------------------------
  await suite(
    "4. in_place_dom_translation: text nodes, data-i18n, placeholder, aria-label, title",
    async () => {
      // 1. Text node with leading/trailing whitespace
      const container = new MockElement("div");
      const p = new MockElement("p");
      const textNode = new MockTextNode("   Shop   ");
      p.appendChild(textNode);
      container.appendChild(p);

      // 2. data-i18n attribute
      const cartBtn = new MockElement("button");
      cartBtn.setAttribute("data-i18n", "cart.title");
      cartBtn.textContent = "Your Cart";
      container.appendChild(cartBtn);

      // 3. placeholder attribute
      const searchInput = new MockElement("input");
      searchInput.setAttribute("placeholder", "Search salves, soaks, FAQ…");
      searchInput.setAttribute("data-i18n-placeholder", "search.placeholder");
      container.appendChild(searchInput);

      // 4. aria-label attribute
      const menuBtn = new MockElement("button");
      menuBtn.setAttribute("aria-label", "Open menu");
      menuBtn.setAttribute("data-i18n-aria-label", "nav.openMenu");
      container.appendChild(menuBtn);

      // 5. title attribute
      const badgeSpan = new MockElement("span");
      badgeSpan.setAttribute(
        "title",
        "Free shipping on orders of $40 or more ✦ Small-batch, handmade with love in Landrum, SC"
      );
      badgeSpan.setAttribute("data-i18n-title", "announcement.shipping");
      container.appendChild(badgeSpan);

      /* 6. Language marking fixtures (see applyLangMarks in translator.js).
         a) fully translated element with an untranslated CHILD element -- the
            child would inherit the parent's lang without a counter-mark.
         b) one element holding both a translated and an untranslated text
            node -- no single lang attribute can describe that, so it must be
            left alone rather than described wrongly. */
      const leakHeading = new MockElement("h3");
      leakHeading.appendChild(new MockTextNode("Shop "));
      const leakChild = new MockElement("span");
      leakChild.appendChild(new MockTextNode("Zzznope untranslatable string"));
      leakHeading.appendChild(leakChild);
      container.appendChild(leakHeading);

      const mixedPara = new MockElement("p");
      mixedPara.appendChild(new MockTextNode("Contact"));
      mixedPara.appendChild(new MockTextNode("Zzznope untranslatable string"));
      container.appendChild(mixedPara);

      /* 7. Image alt fixtures: descriptive lookup, data-i18n-alt, data-i18n-tpl-alt,
         decorative empty alt="", and untranslated proper-noun product name alt. */
      const editorialImg = new MockElement("img");
      editorialImg.setAttribute("alt", "Handmade shea butter body care from Y'allternative Living");
      container.appendChild(editorialImg);

      const keyedImg = new MockElement("img");
      keyedImg.setAttribute("alt", "Enlarged product image");
      keyedImg.setAttribute("data-i18n-alt", "auto.enlargedProductImage.5c2918");
      container.appendChild(keyedImg);

      const tplImg = new MockElement("img");
      tplImg.setAttribute("alt", "Enlarge photo of Sleep Salve");
      tplImg.setAttribute("data-i18n-tpl-alt", "tpl.enlargePhoto");
      tplImg.setAttribute("data-i18n-vars", JSON.stringify({ product: "Sleep Salve" }));
      container.appendChild(tplImg);

      const decorativeImg = new MockElement("img");
      decorativeImg.setAttribute("alt", "");
      container.appendChild(decorativeImg);

      const productImg = new MockElement("img");
      productImg.setAttribute("alt", "Hush Y'all Magnesium Arnica Sleep Salve");
      container.appendChild(productImg);

      const untranslatedBtn = new MockElement("button");
      untranslatedBtn.setAttribute("aria-label", "Zzznope untranslatable aria label");
      container.appendChild(untranslatedBtn);

      mockDocument.body.appendChild(container);
      mockDocument.title = "Self-Care For The Black Sheep & Bold Hearts";

      // Translate to Spanish (es)
      await translator.setLanguage("es");

      assert.strictEqual(
        textNode.nodeValue,
        `   ${es("nav.shop")}   `,
        "Text node translated to Spanish with whitespace preserved"
      );
      assert.strictEqual(
        cartBtn.textContent,
        es("cart.regionLabel"),
        "data-i18n element translated to Spanish"
      );
      assert.strictEqual(
        searchInput.getAttribute("placeholder"),
        es("search.placeholder"),
        "Placeholder translated to Spanish"
      );
      assert.strictEqual(
        menuBtn.getAttribute("aria-label"),
        es("nav.openMenu"),
        "aria-label translated to Spanish"
      );
      assert.ok(
        badgeSpan.getAttribute("title").includes("Envío gratis"),
        "title attribute translated to Spanish"
      );
      assert.strictEqual(
        editorialImg.getAttribute("alt"),
        es("auto.handmadeSheaButterBody.659bbb"),
        "editorial img[alt] translated to Spanish via dictionary lookup"
      );
      assert.strictEqual(
        keyedImg.getAttribute("alt"),
        es("auto.enlargedProductImage.5c2918"),
        "data-i18n-alt img[alt] translated to Spanish"
      );
      assert.strictEqual(
        tplImg.getAttribute("alt"),
        es("tpl.enlargePhoto").replace("{product}", "Sleep Salve"),
        "data-i18n-tpl-alt img[alt] translated to Spanish"
      );
      assert.strictEqual(
        decorativeImg.getAttribute("alt"),
        "",
        "decorative img with alt='' remains empty"
      );
      assert.strictEqual(
        productImg.getAttribute("alt"),
        "Hush Y'all Magnesium Arnica Sleep Salve",
        "untranslated proper-noun product img[alt] stays in English"
      );
      assert.strictEqual(
        mockDocument.title,
        "Autocuidado para Black Sheep & Bold Hearts",
        "document.title translated to Spanish"
      );

      /* Language marking (WCAG SC 3.1.1 H57 & SC 3.1.2 H58).
         The document element is now lang="es", so translated elements inherit
         "es" cleanly without redundant marks, while untranslated English
         elements and attributes receive lang="en". */
      assert.strictEqual(
        mockDocument.documentElement.getAttribute("lang"),
        "es",
        "document element lang synchronized to es"
      );
      assert.strictEqual(
        p.getAttribute("lang"),
        null,
        "translated element inherits lang=es from documentElement"
      );
      assert.strictEqual(
        cartBtn.getAttribute("lang"),
        null,
        "translated data-i18n element inherits lang=es from documentElement"
      );
      assert.strictEqual(
        menuBtn.getAttribute("lang"),
        null,
        "element with translated aria-label inherits lang=es"
      );
      assert.strictEqual(
        searchInput.getAttribute("lang"),
        null,
        "element with translated placeholder inherits lang=es"
      );
      assert.strictEqual(
        editorialImg.getAttribute("lang"),
        null,
        "translated editorial img inherits lang=es"
      );
      assert.strictEqual(
        decorativeImg.getAttribute("lang"),
        null,
        "decorative img with alt='' is not marked with lang"
      );
      assert.strictEqual(
        productImg.getAttribute("lang"),
        "en",
        "untranslated product-name img[alt] is marked lang=en"
      );
      assert.strictEqual(
        untranslatedBtn.getAttribute("lang"),
        "en",
        "element with untranslated English aria-label is marked lang=en"
      );
      assert.strictEqual(
        container.getAttribute("lang"),
        null,
        "ancestor holding no text of its own is not marked"
      );
      assert.strictEqual(
        leakHeading.getAttribute("lang"),
        null,
        "fully translated heading inherits lang=es"
      );
      assert.strictEqual(
        leakChild.getAttribute("lang"),
        "en",
        "untranslated child under html[lang=es] is marked lang=en"
      );
      assert.strictEqual(
        mixedPara.getAttribute("lang"),
        null,
        "element with both translated and untranslated text of its own is left unmarked"
      );

      // Translate back to English (en) -> verify exact original restoration
      await translator.setLanguage("en");

      assert.strictEqual(textNode.nodeValue, "   Shop   ", "Text node cleanly restored to English");
      assert.strictEqual(
        cartBtn.textContent,
        "Your Cart",
        "data-i18n element cleanly restored to English"
      );
      assert.strictEqual(
        searchInput.getAttribute("placeholder"),
        "Search salves, soaks, FAQ…",
        "Placeholder restored to English"
      );
      assert.strictEqual(
        menuBtn.getAttribute("aria-label"),
        "Open menu",
        "aria-label restored to English"
      );
      assert.strictEqual(
        editorialImg.getAttribute("alt"),
        "Handmade shea butter body care from Y'allternative Living",
        "editorial img[alt] restored to English"
      );
      assert.strictEqual(
        keyedImg.getAttribute("alt"),
        "Enlarged product image",
        "data-i18n-alt img[alt] restored to English"
      );
      assert.strictEqual(
        tplImg.getAttribute("alt"),
        "Enlarge photo of Sleep Salve",
        "data-i18n-tpl-alt img[alt] restored to English"
      );
      assert.strictEqual(
        productImg.getAttribute("lang"),
        null,
        "product img lang=en mark removed on switch back"
      );
      assert.strictEqual(
        untranslatedBtn.getAttribute("lang"),
        null,
        "untranslated aria-label lang=en mark removed on switch back"
      );
      assert.strictEqual(
        mockDocument.title,
        "Self-Care For The Black Sheep & Bold Hearts",
        "document.title restored to English"
      );

      /* Every mark this engine added comes off again -- including lang="en"
         overrides. A leftover lang attribute is a wrong announcement that
         outlives the translation that justified it. */
      assert.strictEqual(p.getAttribute("lang"), null, "lang mark removed on switch back");
      assert.strictEqual(
        cartBtn.getAttribute("lang"),
        null,
        "data-i18n lang mark removed on switch back"
      );
      assert.strictEqual(
        leakHeading.getAttribute("lang"),
        null,
        "heading lang mark removed on switch back"
      );
      assert.strictEqual(
        leakChild.getAttribute("lang"),
        null,
        "lang=en mark removed on switch back"
      );
      assert.strictEqual(
        mockDocument.documentElement.getAttribute("lang"),
        "en",
        "document element lang restored to en"
      );
    }
  );

  // ----------------------------------------------------
  // Suite 5: brand_glossary_protection
  // ----------------------------------------------------
  await suite(
    "5. brand_glossary_protection: isProtectedTerm & skip classes for brand/botanical terms",
    async () => {
      assert.strictEqual(translator.isProtectedTerm("Y'allternative Living"), true);
      assert.strictEqual(translator.isProtectedTerm("Porch Sweep"), true);
      assert.strictEqual(translator.isProtectedTerm("Cathedral Dust"), true);
      assert.strictEqual(translator.isProtectedTerm("Bless Your Heart"), true);
      assert.strictEqual(translator.isProtectedTerm("Unbothered"), true);
      assert.strictEqual(translator.isProtectedTerm("Calendula officinalis"), true);
      assert.strictEqual(translator.isProtectedTerm("Arnica montana"), true);
      assert.strictEqual(translator.isProtectedTerm("Boswellia carterii"), true);
      assert.strictEqual(translator.isProtectedTerm("Lavandula angustifolia"), true);
      assert.strictEqual(translator.isProtectedTerm("Magnesium chloride"), true);
      assert.strictEqual(translator.isProtectedTerm("Shop"), false);
      assert.strictEqual(translator.isProtectedTerm("Contact"), false);

      const container = new MockElement("div");

      const brandHeader = new MockElement("h1");
      brandHeader.textContent = "Y'allternative Living";
      container.appendChild(brandHeader);

      const productTitle = new MockElement("h2");
      productTitle.textContent = "Porch Sweep Clearing Mist";
      container.appendChild(productTitle);

      const inciParagraph = new MockElement("p");
      inciParagraph.textContent = "Calendula officinalis";
      container.appendChild(inciParagraph);

      const normalParagraph = new MockElement("p");
      normalParagraph.textContent = "Shop";
      container.appendChild(normalParagraph);

      const brandSpan = new MockElement("span");
      brandSpan.className = "brand";
      brandSpan.textContent = "Shop";
      container.appendChild(brandSpan);

      mockDocument.body.appendChild(container);

      await translator.setLanguage("es");

      assert.strictEqual(
        brandHeader.textContent,
        "Y'allternative Living",
        "Brand name must never be translated"
      );
      assert.strictEqual(
        productTitle.textContent,
        "Porch Sweep Clearing Mist",
        "Product proprietary name must never be translated"
      );
      assert.strictEqual(
        inciParagraph.textContent,
        "Calendula officinalis",
        "INCI botanical name must never be translated"
      );
      assert.strictEqual(normalParagraph.textContent, "Tienda", "Normal phrase translated");
      assert.strictEqual(brandSpan.textContent, "Shop", ".brand class element skipped");
    }
  );

  // ----------------------------------------------------
  // Suite 6: dynamic_mutation_observation
  // ----------------------------------------------------
  await suite(
    "6. dynamic_mutation_observation: MutationObserver handles added DOM subtrees",
    async () => {
      mockDocument.body.childNodes = [];
      translator.init();

      await translator.setLanguage("es");

      assert.ok(activeObservers.length >= 1, "MutationObserver must be active");
      const observer = activeObservers[0];

      // Simulate adding dynamic cart drawer item to the DOM
      const dynamicCard = new MockElement("div");
      dynamicCard.className = "cart-drawer-item";
      const titleP = new MockElement("p");
      const textNode = new MockTextNode("Add to Cart");
      titleP.appendChild(textNode);
      dynamicCard.appendChild(titleP);

      mockDocument.body.appendChild(dynamicCard);

      // Trigger observer callback
      observer.trigger([
        {
          type: "childList",
          addedNodes: [dynamicCard]
        }
      ]);

      assert.strictEqual(
        textNode.nodeValue,
        es("shop.addToCart"),
        "Dynamic added DOM subtree automatically translated in-place by MutationObserver"
      );
    }
  );

  // ----------------------------------------------------
  // Suite 7: custom_event_dispatch
  // ----------------------------------------------------
  await suite(
    "7. custom_event_dispatch: yl-language-changed event payload & Plausible call",
    async () => {
      const receivedEvents = [];
      mockDocument.addEventListener("yl-language-changed", (e) => {
        receivedEvents.push(e.detail);
      });

      await translator.setLanguage("es");

      assert.strictEqual(receivedEvents.length, 1, "Dispatched yl-language-changed event");
      assert.deepStrictEqual(
        receivedEvents[0],
        { lang: "es", prevLang: "en" },
        "Event payload carries target lang and prevLang"
      );

      await translator.setLanguage("en");
      assert.strictEqual(receivedEvents.length, 2);
      assert.deepStrictEqual(
        receivedEvents[1],
        { lang: "en", prevLang: "es" },
        "Second switch carries correct prevLang"
      );

      // Verify analytics call
      assert.ok(mockWindow.plausibleEvents.length >= 2, "Plausible tracking function called");
      assert.strictEqual(mockWindow.plausibleEvents[0].eventName, "Language Changed");
      assert.strictEqual(mockWindow.plausibleEvents[0].options.props.language, "es");
    }
  );

  // ----------------------------------------------------
  // Suite 8: persistence_and_url_params
  // ----------------------------------------------------
  await suite(
    "8. persistence_and_url_params: localStorage, URL query params, HTML lang/dir",
    async () => {
      // 1. Test localStorage persistence
      await translator.setLanguage("es");
      assert.strictEqual(
        mockLocalStorage.getItem("yl-lang"),
        "es",
        "Language saved to localStorage['yl-lang']"
      );
      assert.strictEqual(
        mockDocument.documentElement.getAttribute("lang"),
        "es",
        "html[lang] synchronized to es when Spanish is active"
      );
      assert.strictEqual(
        mockDocument.documentElement.getAttribute("data-yl-lang"),
        "es",
        "html[data-yl-lang] synchronized to es"
      );
      assert.strictEqual(
        mockDocument.documentElement.getAttribute("dir"),
        "ltr",
        "html[dir] set to ltr"
      );

      // 2. Test getInitialLanguage reads localStorage
      assert.strictEqual(
        translator.getInitialLanguage(),
        "es",
        "getInitialLanguage detects stored preference"
      );

      // 3. Test URL query param takes precedence
      mockLocalStorage.setItem("yl-lang", "en");
      mockWindow.location.search = "?lang=es";
      assert.strictEqual(
        translator.getInitialLanguage(),
        "es",
        "URL ?lang=es takes precedence over localStorage"
      );

      /* 3b. The seven locales removed on 2026-10-23. Old links (?lang=de) and
         old stored choices ("ja") are still out there; neither may select a
         dictionary that no longer ships. */
      mockWindow.location.search = "?lang=de";
      assert.strictEqual(
        translator.getInitialLanguage(),
        "en",
        "a ?lang= for a removed locale is ignored, falling back to the stored en"
      );
      mockWindow.location.search = "";
      mockLocalStorage.setItem("yl-lang", "ja");
      assert.strictEqual(
        translator.getInitialLanguage(),
        "en",
        "a stored choice of a removed locale falls back to English"
      );

      /* 4. Browser-language detection. The shop is read by people whose
         phones are not in English, and until now every one of them landed on
         an English page and had to find the globe icon. What must NOT happen
         is a detector overriding a decision: an explicit ?lang= and a stored
         choice both outrank it, including a stored "en" on a Spanish
         device. */
      /* Node 21+ ships its own read-only `navigator` global, so a plain
         assignment here is silently ignored and every case below would test
         Node's own ["en-US"]. defineProperty is the only way to stand one up. */
      const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      const setNavigator = (value) => {
        Object.defineProperty(globalThis, "navigator", {
          value: value,
          configurable: true,
          writable: true
        });
      };
      const withLanguages = (tags) => setNavigator({ languages: tags, language: tags[0] });
      try {
        mockWindow.location.search = "";
        mockLocalStorage.removeItem("yl-lang");

        withLanguages(["es-MX", "en-US"]);
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          "es",
          "es-MX resolves to the Latin American Spanish dictionary"
        );
        assert.strictEqual(
          translator.getInitialLanguage(),
          "es",
          "a Spanish-language browser opens the shop in Spanish"
        );

        withLanguages(["es"]);
        assert.strictEqual(translator.detectBrowserLanguage(), "es", "a bare tag matches");
        withLanguages(["ES-us"]);
        assert.strictEqual(translator.detectBrowserLanguage(), "es", "tags are case-insensitive");
        withLanguages(["pt-BR", "zh-TW"]);
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          null,
          "removed locales detect nothing"
        );
        withLanguages(["de-DE", "es-ES"]);
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          "es",
          "an unsupported first tag is skipped for the next one the shop speaks"
        );

        withLanguages(["en-GB", "fr-FR"]);
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          "en",
          "the ORDER of navigator.languages decides: English first means English"
        );

        withLanguages(["is-IS", "fo-FO"]);
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          null,
          "a language with no dictionary detects nothing"
        );
        assert.strictEqual(
          translator.getInitialLanguage(),
          "en",
          "and the shop falls back to English"
        );

        withLanguages(["es-MX"]);
        mockLocalStorage.setItem("yl-lang", "en");
        assert.strictEqual(
          translator.getInitialLanguage(),
          "en",
          "a stored English preference outranks a Spanish device -- a choice is a choice"
        );
        withLanguages(["en-US"]);
        mockLocalStorage.setItem("yl-lang", "es");
        assert.strictEqual(
          translator.getInitialLanguage(),
          "es",
          "any stored preference outranks the browser"
        );
        mockLocalStorage.setItem("yl-lang", "en");
        mockWindow.location.search = "?lang=es";
        assert.strictEqual(translator.getInitialLanguage(), "es", "and ?lang= outranks both");

        setNavigator(undefined);
        mockWindow.location.search = "";
        mockLocalStorage.removeItem("yl-lang");
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          null,
          "no navigator at all is not a crash"
        );
        assert.strictEqual(translator.getInitialLanguage(), "en", "and still resolves to English");

        setNavigator({
          get languages() {
            throw new Error("blocked by privacy settings");
          },
          get language() {
            throw new Error("blocked by privacy settings");
          }
        });
        assert.strictEqual(
          translator.detectBrowserLanguage(),
          null,
          "a navigator that throws is not a crash either"
        );
      } finally {
        if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator);
        mockWindow.location.search = "";
        mockLocalStorage.setItem("yl-lang", "es");
      }
    }
  );

  // ----------------------------------------------------
  // Suite 8b: the switch race -- the LAST request wins, not the last to arrive
  // ----------------------------------------------------
  await suite("8b. switch_race: a slower earlier switch cannot overwrite a later one", async () => {
    /* The Spanish dictionary is held back. The shopper clicks Español and
         then English before Spanish has arrived. The page must end in English
         -- what was asked for LAST -- even though Spanish resolves last. */
    const original = translator.ensureLocale;
    const registry = global.YL_LOCALES;
    const stashedEs = registry.es;
    delete registry.es;
    let releaseEs = null;
    const gate = new Promise((resolve) => {
      releaseEs = resolve;
    });
    translator._setEnsureLocaleForTest &&
      translator._setEnsureLocaleForTest(async (code) => {
        if (code === "es") {
          await gate;
          registry.es = stashedEs;
        }
        return true;
      });
    try {
      const first = translator.setLanguage("es");
      const second = await translator.setLanguage("en");
      assert.strictEqual(second, "en", "the later request applies immediately");
      assert.strictEqual(translator.getCurrentLanguage(), "en", "and is the current language");
      releaseEs();
      const firstResult = await first;
      assert.strictEqual(
        firstResult,
        "en",
        "the earlier, slower request reports what is in effect rather than applying itself"
      );
      assert.strictEqual(
        translator.getCurrentLanguage(),
        "en",
        "the page is still English after the Spanish dictionary arrives"
      );
    } finally {
      registry.es = stashedEs;
      translator._setEnsureLocaleForTest && translator._setEnsureLocaleForTest(null);
      await translator.setLanguage("en");
      void original;
    }
  });

  // ----------------------------------------------------
  // Suite 8c: split-index detection, value-array hydration & partial-failure retry
  // ----------------------------------------------------
  await suite(
    "8c. split_index_hydration: hasEnglishIndex, isLocaleRegistered, hydrateLocale & ensureLocalesFor",
    async () => {
      const savedGlobalLocales = global.YL_LOCALES;
      const savedWindowLocales = mockWindow.YL_LOCALES;

      function setRegistry(next) {
        global.YL_LOCALES = next;
        mockWindow.YL_LOCALES = next;
      }

      try {
        // 1. hasEnglishIndex()
        setRegistry({});
        assert.strictEqual(
          translator.hasEnglishIndex(),
          false,
          "hasEnglishIndex() returns false when English dictionary is missing"
        );

        setRegistry({ en: { meta: { code: "en" } } });
        assert.strictEqual(
          translator.hasEnglishIndex(),
          false,
          "hasEnglishIndex() returns false when English phrases map is missing"
        );

        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" },
            _isPartialEager: true
          }
        });
        assert.strictEqual(
          translator.hasEnglishIndex(),
          false,
          "hasEnglishIndex() returns false for _isPartialEager: true without _hasFullIndex"
        );

        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop", "hero.title": "Welcome" },
            _isPartialEager: true,
            _hasFullIndex: true
          }
        });
        assert.strictEqual(
          translator.hasEnglishIndex(),
          true,
          "hasEnglishIndex() returns true when _hasFullIndex is true"
        );

        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" }
          }
        });
        assert.strictEqual(
          translator.hasEnglishIndex(),
          true,
          "hasEnglishIndex() returns true when _isPartialEager is absent"
        );

        // 2. isLocaleRegistered()
        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" },
            _isPartialEager: true
          }
        });
        assert.strictEqual(
          translator.isLocaleRegistered("en-index"),
          false,
          "isLocaleRegistered('en-index') delegates to hasEnglishIndex() (false on partial eager)"
        );
        assert.strictEqual(
          translator.isLocaleRegistered("es"),
          false,
          "isLocaleRegistered('es') returns false when es is absent"
        );

        global.YL_LOCALES.en._hasFullIndex = true;
        assert.strictEqual(
          translator.isLocaleRegistered("en-index"),
          true,
          "isLocaleRegistered('en-index') delegates to hasEnglishIndex() (true when _hasFullIndex)"
        );

        global.YL_LOCALES.es = {
          meta: { code: "es", dir: "ltr", name: "Español" },
          phrases: { "nav.shop": "Tienda" }
        };
        assert.strictEqual(
          translator.isLocaleRegistered("es"),
          true,
          "isLocaleRegistered('es') returns true for hydrated phrases map"
        );

        global.YL_LOCALES.es = {
          meta: { code: "es", dir: "ltr", name: "Español" },
          values: ["Tienda"]
        };
        assert.strictEqual(
          translator.isLocaleRegistered("es"),
          true,
          "isLocaleRegistered('es') returns true for unhydrated values array"
        );

        // 3. hydrateLocale()
        let hydrateCalledWith = null;
        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" },
            _isPartialEager: true
          },
          es: {
            meta: { code: "es", dir: "ltr", name: "Español" },
            values: ["Tienda", "Bienvenida"],
            _hydrate: (keys) => {
              hydrateCalledWith = keys.slice();
              const phrases = {};
              const values = ["Tienda", "Bienvenida"];
              for (let i = 0; i < keys.length && i < values.length; i++) {
                phrases[keys[i]] = values[i];
              }
              return { meta: { code: "es", dir: "ltr", name: "Español" }, phrases };
            }
          }
        });
        assert.strictEqual(
          translator.hydrateLocale("es"),
          false,
          "hydrateLocale('es') refuses hydration when _isPartialEager lacks _hasFullIndex"
        );
        assert.strictEqual(
          hydrateCalledWith,
          null,
          "_hydrate is not called before full English index is present"
        );
        assert.ok(
          Array.isArray(global.YL_LOCALES.es.values) && !global.YL_LOCALES.es.phrases,
          "es stays unhydrated when full English index is missing"
        );

        // Now mark full index present and hydrate via _hydrate(keys)
        global.YL_LOCALES.en.phrases["hero.title"] = "Welcome";
        global.YL_LOCALES.en._hasFullIndex = true;
        assert.strictEqual(
          translator.hydrateLocale("es"),
          true,
          "hydrateLocale('es') returns true once full English index is present"
        );
        assert.deepStrictEqual(
          hydrateCalledWith,
          ["nav.shop", "hero.title"],
          "hydrateLocale('es') passes ordered English keys to _hydrate(keys)"
        );
        assert.deepStrictEqual(
          global.YL_LOCALES.es.phrases,
          { "nav.shop": "Tienda", "hero.title": "Bienvenida" },
          "hydrateLocale('es') populates phrases via _hydrate(keys)"
        );

        // Hydrate via fallback values loop when _hydrate is absent
        global.YL_LOCALES.es = {
          meta: { code: "es", dir: "ltr", name: "Español" },
          values: ["Tienda", "Bienvenida"]
        };
        assert.strictEqual(
          translator.hydrateLocale("es"),
          true,
          "hydrateLocale('es') returns true via fallback values loop when _hydrate is absent"
        );
        assert.deepStrictEqual(
          global.YL_LOCALES.es.meta,
          { code: "es", dir: "ltr", name: "Español" },
          "fallback values loop preserves locale meta"
        );
        assert.deepStrictEqual(
          global.YL_LOCALES.es.phrases,
          { "nav.shop": "Tienda", "hero.title": "Bienvenida" },
          "fallback values loop maps ordered English keys to values"
        );

        // 4. ensureLocalesFor("es") partial failures & clean retry recovery
        // Case A: en-index fails while es registers unhydrated -> fails closed
        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" },
            _isPartialEager: true
          }
        });
        let enIndexShouldFail = true;
        let esShouldFail = false;
        const loadCounts = { en: 0, "en-index": 0, es: 0 };

        translator._setEnsureLocaleForTest(async (code) => {
          loadCounts[code] = (loadCounts[code] || 0) + 1;
          if (code === "en") return true;
          if (code === "en-index") {
            if (enIndexShouldFail) return false;
            global.YL_LOCALES.en.phrases["hero.title"] = "Welcome";
            global.YL_LOCALES.en._hasFullIndex = true;
            return true;
          }
          if (code === "es") {
            if (esShouldFail) return false;
            if (!global.YL_LOCALES.es) {
              const values = ["Tienda", "Bienvenida"];
              const meta = { code: "es", dir: "ltr", name: "Español" };
              global.YL_LOCALES.es = {
                meta,
                values,
                _hydrate: (keys) => {
                  const phrases = {};
                  for (let i = 0; i < keys.length && i < values.length; i++) {
                    phrases[keys[i]] = values[i];
                  }
                  return { meta, phrases };
                }
              };
            }
            return true;
          }
          return false;
        });

        const failedEnIndex = await translator.ensureLocalesFor("es");
        assert.strictEqual(
          failedEnIndex,
          false,
          "ensureLocalesFor('es') fails closed when en-index fails while es registers unhydrated"
        );
        assert.ok(
          Array.isArray(global.YL_LOCALES.es.values) && !global.YL_LOCALES.es.phrases,
          "es remains registered with unhydrated values array after en-index failure"
        );

        // Retry once en-index recovers -> hydrates cleanly
        enIndexShouldFail = false;
        const recoveredAfterEnIndex = await translator.ensureLocalesFor("es");
        assert.strictEqual(
          recoveredAfterEnIndex,
          true,
          "ensureLocalesFor('es') succeeds on retry after en-index recovers"
        );
        assert.strictEqual(
          loadCounts["en-index"],
          2,
          "en-index was retried on the second ensureLocalesFor('es') call"
        );
        assert.deepStrictEqual(
          global.YL_LOCALES.es.phrases,
          { "nav.shop": "Tienda", "hero.title": "Bienvenida" },
          "es hydrates cleanly once en-index succeeds on retry"
        );

        // Case B: es fails while en-index succeeds -> fails closed, then recovers on retry
        setRegistry({
          en: {
            meta: { code: "en" },
            phrases: { "nav.shop": "Shop" },
            _isPartialEager: true
          }
        });
        enIndexShouldFail = false;
        esShouldFail = true;

        const failedEs = await translator.ensureLocalesFor("es");
        assert.strictEqual(
          failedEs,
          false,
          "ensureLocalesFor('es') fails closed when es fails while en-index succeeds"
        );
        assert.strictEqual(
          translator.hasEnglishIndex(),
          true,
          "en-index remains loaded after es failure"
        );
        assert.strictEqual(
          global.YL_LOCALES.es,
          undefined,
          "es is not registered after es failure"
        );

        esShouldFail = false;
        const recoveredAfterEs = await translator.ensureLocalesFor("es");
        assert.strictEqual(
          recoveredAfterEs,
          true,
          "ensureLocalesFor('es') succeeds on retry once es loads"
        );
        assert.deepStrictEqual(
          global.YL_LOCALES.es.phrases,
          { "nav.shop": "Tienda", "hero.title": "Bienvenida" },
          "es hydrates cleanly on retry after es recovers"
        );
      } finally {
        global.YL_LOCALES = savedGlobalLocales;
        mockWindow.YL_LOCALES = savedWindowLocales;
        translator._setEnsureLocaleForTest(null);
        await translator.ensureLocalesFor("es");
        await translator.setLanguage("en");
      }
    }
  );

  // ----------------------------------------------------
  // Suite 9: fallback_handling
  // ----------------------------------------------------
  await suite(
    "9. fallback_handling: invalid language codes & missing dictionary keys",
    async () => {
      // Passing invalid code falls back to English
      const res = await translator.setLanguage("invalid_code_xyz");
      assert.strictEqual(res, "en", "Invalid language code returns 'en'");
      assert.strictEqual(translator.getCurrentLanguage(), "en", "currentLang set to 'en'");
      assert.strictEqual(mockDocument.documentElement.getAttribute("lang"), "en");

      // Missing key lookup fallback
      const fallbackText = translator.lookupPhrase("NonExistentPhrase12345", "es");
      assert.strictEqual(
        fallbackText,
        "NonExistentPhrase12345",
        "Missing phrase safely falls back to original string"
      );

      const fallbackKey = translator.lookupByKey("non.existent.key", "es");
      assert.strictEqual(fallbackKey, null, "lookupByKey for nonexistent key returns null");
    }
  );

  // ----------------------------------------------------
  // Suite 10: zero_network_and_zero_cookies
  // ----------------------------------------------------
  await suite(
    "10. zero_network_and_zero_cookies: 0 external requests & 0 googtrans cookies",
    async () => {
      // Assert cookie is 100% empty (no googtrans=/en/es, etc.)
      assert.strictEqual(mockDocument.cookie, "", "document.cookie must remain completely empty");

      // Assert no external script tags are ever injected into the DOM
      const scripts = mockDocument.body.querySelectorAll("script");
      const externalGoogleScript = scripts.find((s) =>
        (s.getAttribute("src") || "").includes("translate.google.com")
      );
      assert.strictEqual(
        externalGoogleScript,
        undefined,
        "Zero Google Translate script elements injected"
      );

      // Assert internal state has zero legacy Google properties
      const state = translator._getInternalState();
      assert.strictEqual(state.googleInitPromise, undefined, "No googleInitPromise in state");
      assert.strictEqual(state.isGoogleLoaded, undefined, "No isGoogleLoaded in state");
    }
  );

  // ----------------------------------------------------
  // Suite 11: template_mechanism ("tpl.*" keys -- runtime-composed strings)
  // ----------------------------------------------------
  await suite(
    "11. template_mechanism: t()/window.YL_T, data-i18n-tpl(-*), fallback, restore",
    async () => {
      /* --- t() / window.YL_T: composition-time substitution --- */
      assert.strictEqual(
        translator.t("tpl.addGiftCard", { amount: "$25" }, "es"),
        es("tpl.addGiftCard").replace("{amount}", "$25"),
        "t() fills in the Spanish template with the amount, verbatim"
      );
      /* window.YL_T === t is asserted once at module load (translator.js's
         IIFE runs exactly once per process); this harness's setupEnvironment()
         swaps in a fresh mock `window` per suite, so re-checking that
         assignment here would just be testing the harness, not the module.
         t() (exposed as translator.t on the required module) is the same
         function window.YL_T points production composition sites at. */
      assert.strictEqual(
        translator.t("tpl.addGiftCard", { amount: "$25" }, "en"),
        "Add $25 Gift Card to Cart",
        "t() renders the English template plainly when the target language is 'en'"
      );

      /* A var that is ALSO a dictionary phrase (a category name) comes back
         translated; a var that is not (a product name, an amount) comes
         back verbatim -- see renderTemplate()'s comment in translator.js. */
      assert.strictEqual(
        translator.t("tpl.ritualStepTag", { n: 2, category: "Body & Skin" }, "es"),
        es("tpl.ritualStepTag").replace("{n}", "2").replace("{category}", es("shop.bodySkin")),
        "a var that is also a dictionary phrase is translated inside the template"
      );
      assert.strictEqual(
        translator.t("tpl.enlargePhoto", { product: "Sleep Salve" }, "es"),
        es("tpl.enlargePhoto").replace("{product}", "Sleep Salve"),
        "a var that is NOT a dictionary phrase (a product name) stays verbatim"
      );

      /* A placeholder with no matching var is left literal, not dropped. */
      assert.strictEqual(
        translator.t("tpl.addGiftCard", {}, "es"),
        es("tpl.addGiftCard"),
        "a template var with nothing supplied for it is left as literal {name}"
      );

      /* Missing translation for a REAL key -- falls back to the English
         template, not to nothing and not to a crash. Temporarily blank the
         Spanish entry to prove the fallback path, not just that Spanish
         happens to have it. */
      const savedEs = LOCALES.es.phrases["tpl.addGiftCard"];
      delete LOCALES.es.phrases["tpl.addGiftCard"];
      assert.strictEqual(
        translator.t("tpl.addGiftCard", { amount: "$25" }, "es"),
        "Add $25 Gift Card to Cart",
        "a locale missing this key falls back to the English template"
      );
      LOCALES.es.phrases["tpl.addGiftCard"] = savedEs;

      /* A key that exists in no locale at all (a typo) fails loud -- the
         bare key comes back -- instead of throwing or silently vanishing. */
      assert.strictEqual(
        translator.t("tpl.thisKeyDoesNotExist", { amount: "$25" }, "es"),
        "tpl.thisKeyDoesNotExist",
        "a wholly unknown key returns itself rather than throwing"
      );

      /* --- data-i18n-tpl: the DOM half of the mechanism, standing in for
         the shop's actual gift-card button (assets/js/gift-card.js calls
         window.YL_T directly instead, since its amount can change again
         while the dialog is already open -- see translator.js's file
         header on templates -- but both paths share this same t()). --- */
      const giftBtn = new MockElement("span");
      giftBtn.setAttribute("data-i18n-tpl", "tpl.addGiftCard");
      giftBtn.setAttribute("data-i18n-vars", JSON.stringify({ amount: "$25" }));
      giftBtn.textContent = "Add $25 Gift Card to Cart";
      mockDocument.body.appendChild(giftBtn);

      await translator.setLanguage("es");
      assert.strictEqual(
        giftBtn.textContent,
        es("tpl.addGiftCard").replace("{amount}", "$25"),
        "data-i18n-tpl element translated to Spanish with the amount filled in"
      );
      assert.strictEqual(
        giftBtn.getAttribute("lang"),
        null,
        "a fully-translated template element inherits lang=es from documentElement"
      );

      // Switching away and back re-renders from the cached ENGLISH original
      // (not from whatever Spanish was on screen) -- so it lands on the same
      // correct Spanish, not on Spanish run through a second lookup.
      await translator.setLanguage("en");
      await translator.setLanguage("es");
      assert.strictEqual(
        giftBtn.textContent,
        es("tpl.addGiftCard").replace("{amount}", "$25"),
        "a second switch re-renders the template element from the English original"
      );

      /* A real TreeWalker visits the element's NEW text child right after
         the template wrote it, and the phrase path used to "restore" that
         child to its seeded English: every card rating ("5.0 · 6 reviews")
         stayed English on the Spanish site (2026-12 audit). This mock
         walker collects nodes up front, so make that visit by hand. */
      const ratingSpan = new MockElement("span");
      ratingSpan.setAttribute("data-i18n-tpl", "tpl.cardRatingVisibleOther");
      ratingSpan.setAttribute("data-i18n-vars", JSON.stringify({ value: "5.0", count: 6 }));
      ratingSpan.textContent = "5.0 · 6 reviews";
      mockDocument.body.appendChild(ratingSpan);
      translator.translateNode(ratingSpan, "es");
      translator.translateNode(ratingSpan.childNodes[0], "es");
      assert.strictEqual(
        ratingSpan.textContent,
        es("tpl.cardRatingVisibleOther").replace("{value}", "5.0").replace("{count}", "6"),
        "the walk's visit to a template's own text child leaves the translation alone"
      );

      // Switching back to English restores the exact original text.
      await translator.setLanguage("en");
      assert.strictEqual(
        giftBtn.textContent,
        "Add $25 Gift Card to Cart",
        "switching back to English restores the exact original template text"
      );
      assert.strictEqual(
        giftBtn.getAttribute("lang"),
        null,
        "lang mark removed once switched back to English"
      );

      /* --- data-i18n-tpl-aria-label: the attribute-side half, standing in
         for the shop-card gallery's "Enlarge photo of X" button. --- */
      const enlargeBtn = new MockElement("div");
      enlargeBtn.setAttribute("role", "button");
      enlargeBtn.setAttribute("aria-label", "Enlarge photo of Sleep Salve");
      enlargeBtn.setAttribute("data-i18n-tpl-aria-label", "tpl.enlargePhoto");
      enlargeBtn.setAttribute("data-i18n-vars", JSON.stringify({ product: "Sleep Salve" }));
      mockDocument.body.appendChild(enlargeBtn);

      await translator.setLanguage("es");
      assert.strictEqual(
        enlargeBtn.getAttribute("aria-label"),
        es("tpl.enlargePhoto").replace("{product}", "Sleep Salve"),
        "data-i18n-tpl-aria-label translated to Spanish with the product name filled in"
      );

      await translator.setLanguage("en");
      assert.strictEqual(
        enlargeBtn.getAttribute("aria-label"),
        "Enlarge photo of Sleep Salve",
        "aria-label template restored to the exact original English on switch back"
      );
    }
  );

  // =========================================================================
  // Suite 12: Pre-translated output tracking (WCAG SC 3.1.2)
  // =========================================================================
  await suite(
    "12. pre_translated_output_tracking: YL_T registry, active locale phrases, data-yl-localized & es->en",
    async () => {
      await translator.init();
      await translator.setLanguage("es");

      /* 1. Outputs from t() / window.YL_T are recognized in text nodes and
            attributes without stamping lang="en" or caching Spanish in __ylOriginal*. */
      const giftLabel = translator.t("tpl.addGiftCard", { amount: "$25" });
      const variantAria = translator.t("tpl.variantFor", {
        variant: "Size",
        product: "Sleep Salve"
      });
      const promoPh = translator.t("cart.promoPlaceholder", {});
      const applyTxt = translator.t("cart.apply", {});

      const giftSpan = new MockElement("span");
      giftSpan.id = "addGiftCardBtnText";
      giftSpan.textContent = giftLabel;

      const variantSelect = new MockElement("select");
      variantSelect.setAttribute("aria-label", variantAria);

      const promoInput = new MockElement("input");
      promoInput.setAttribute("placeholder", promoPh);
      promoInput.setAttribute("aria-label", promoPh);
      promoInput.setAttribute("title", promoPh);

      const applyBtn = new MockElement("button");
      applyBtn.textContent = applyTxt;

      /* 2. Composite strings built from YL_T outputs carry data-yl-localized="es". */
      const saveLbl = translator.t("cart.saveForLater", {});
      const saveBtn = new MockElement("button");
      saveBtn.className = "yl-cart-save-btn";
      saveBtn.setAttribute("data-yl-localized", "es");
      saveBtn.setAttribute("aria-label", saveLbl + ": Sleep Salve");
      saveBtn.textContent = saveLbl;

      /* 3. Active locale phrase set recognizes a Spanish dictionary value even
            when it was not produced by t() in this pass. */
      const directEs = new MockElement("span");
      directEs.textContent = es("nav.shop");

      /* 4. Genuinely untranslated English copy and protected brand terms still
            receive lang="en" for WCAG SC 3.1.2 compliance. */
      const englishCopy = new MockElement("p");
      englishCopy.textContent = "Unmapped English phrase that is not in any dictionary";

      const brandSpan = new MockElement("span");
      brandSpan.textContent = "Y'allternative Living";

      const container = new MockElement("div");
      container.appendChild(giftSpan);
      container.appendChild(variantSelect);
      container.appendChild(promoInput);
      container.appendChild(applyBtn);
      container.appendChild(saveBtn);
      container.appendChild(directEs);
      container.appendChild(englishCopy);
      container.appendChild(brandSpan);
      mockDocument.body.appendChild(container);

      translator.translateTree(container, "es");

      assert.strictEqual(
        giftSpan.getAttribute("lang"),
        null,
        "pre-translated YL_T text node must not receive lang='en'"
      );
      assert.strictEqual(
        giftSpan.childNodes[0].__ylOriginalText,
        undefined,
        "pre-translated Spanish text must not be cached in __ylOriginalText"
      );
      assert.strictEqual(
        variantSelect.getAttribute("lang"),
        null,
        "pre-translated YL_T aria-label must not receive lang='en'"
      );
      assert.strictEqual(
        variantSelect.__ylOriginalAriaLabel,
        undefined,
        "pre-translated Spanish aria-label must not be cached in __ylOriginalAriaLabel"
      );
      assert.strictEqual(
        promoInput.getAttribute("lang"),
        null,
        "pre-translated placeholder/aria-label/title must not receive lang='en'"
      );
      assert.strictEqual(
        promoInput.__ylOriginalPlaceholder,
        undefined,
        "pre-translated Spanish placeholder must not be cached in __ylOriginalPlaceholder"
      );
      assert.strictEqual(
        promoInput.__ylOriginalTitle,
        undefined,
        "pre-translated Spanish title must not be cached in __ylOriginalTitle"
      );
      assert.strictEqual(
        applyBtn.getAttribute("lang"),
        null,
        "pre-translated Apply button must not receive lang='en'"
      );
      assert.strictEqual(
        saveBtn.getAttribute("lang"),
        null,
        "composite data-yl-localized button must not receive lang='en'"
      );
      assert.strictEqual(
        saveBtn.__ylOriginalAriaLabel,
        undefined,
        "composite data-yl-localized aria-label must not be cached in __ylOriginalAriaLabel"
      );
      assert.strictEqual(
        directEs.getAttribute("lang"),
        null,
        "active locale dictionary phrase value must not receive lang='en'"
      );
      assert.strictEqual(
        englishCopy.getAttribute("lang"),
        "en",
        "genuinely untranslated English copy must still receive lang='en'"
      );
      assert.strictEqual(
        brandSpan.getAttribute("lang"),
        "en",
        "protected brand term must still receive lang='en'"
      );

      /* 5. Stale lang="en" stamped during an initial pass is cleared when a
            dynamic yl-language-changed handler replaces the element's text with Spanish. */
      const dynamicSpan = new MockElement("span");
      dynamicSpan.textContent = "Add $50 Gift Card to Cart";
      mockDocument.body.appendChild(dynamicSpan);
      translator.translateTree(dynamicSpan, "es");
      assert.strictEqual(
        dynamicSpan.getAttribute("lang"),
        "en",
        "initial untranslated English text gets lang='en'"
      );
      dynamicSpan.textContent = translator.t("tpl.addGiftCard", { amount: "$50" });
      translator.translateTree(dynamicSpan.childNodes[0], "es");
      assert.strictEqual(
        dynamicSpan.getAttribute("lang"),
        null,
        "stale lang='en' is cleared once dynamic text is updated to Spanish"
      );

      /* 6. Switching es -> en clears the registry and leaves no Spanish cached
            in __ylOriginal* so dynamic listeners can re-render English cleanly. */
      await translator.setLanguage("en");
      assert.strictEqual(
        giftSpan.childNodes[0].__ylOriginalText,
        undefined,
        "es->en switch does not cache Spanish into __ylOriginalText"
      );
      assert.strictEqual(
        saveBtn.__ylOriginalAriaLabel,
        undefined,
        "es->en switch does not cache Spanish into __ylOriginalAriaLabel"
      );
      assert.strictEqual(
        englishCopy.getAttribute("lang"),
        null,
        "lang='en' marks are cleared on switch back to English"
      );

      /* After clearing, a previously recorded dynamic template output is no longer
         in the registry until t() is called again. */
      await translator.setLanguage("es");
      const staleOutputSpan = new MockElement("span");
      staleOutputSpan.textContent = giftLabel;
      mockDocument.body.appendChild(staleOutputSpan);
      translator.translateTree(staleOutputSpan, "es");
      assert.strictEqual(
        staleOutputSpan.getAttribute("lang"),
        "en",
        "cleared registry does not leak previous-session dynamic t() outputs"
      );
    }
  );

  await suite(
    "13. batch_58_59_localization_parity: all 51 audited UI strings exist and translate in en.json/es.json",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const root = path.resolve(__dirname, "..");
      const enDoc = JSON.parse(
        fs.readFileSync(path.join(root, "assets/data/locales/en.json"), "utf8")
      );
      const esDoc = JSON.parse(
        fs.readFileSync(path.join(root, "assets/data/locales/es.json"), "utf8")
      );
      const auditedPairs = [
        // Batch 58 Home Discovery (17)
        ["home.discovery.eyebrow", "Browse The Apothecary", "Explora la botica"],
        ["home.discovery.title", "Shop by Category", "Compra por categoría"],
        [
          "home.discovery.text",
          "Jump straight to the shelf you need—mixed by hand in small batches.",
          "Ve directo al estante que necesitas: mezclado a mano en lotes pequeños."
        ],
        [
          "home.discovery.salvesSub",
          "Frankincense, sleep & miracle tins",
          "Latas de incienso, descanso y alivio"
        ],
        [
          "home.discovery.soaksSub",
          "Epsom salts & bath teas",
          "Sales de Epsom e infusiones de baño"
        ],
        [
          "home.discovery.bodySub",
          "Shea butter, scrubs & oils",
          "Manteca de karité, exfoliantes y aceites"
        ],
        [
          "home.discovery.potionsSub",
          "Keychains & spell bottles",
          "Llaveros y botellitas de hechizo"
        ],
        [
          "home.discovery.ritualSub",
          "Cleansing & porch sprays",
          "Brumas de limpieza y para el porche"
        ],
        [
          "home.discovery.apparelSub",
          "Original-art tees & tanks",
          "Camisetas y tops con arte original"
        ],
        [
          "home.discovery.giftSetsSub",
          "Curated small-batch bundles",
          "Sets seleccionados de lotes pequeños"
        ],
        ["home.discovery.giftCardsSub", "Instant email delivery", "Entrega instantánea por correo"],
        ["home.discovery.vibeScentLabel", "Browse by Vibe & Scent:", "Explora por vibra y aroma:"],
        ["home.discovery.scentHerbalWoodsy", "Herbal & Woodsy", "Herbal y amaderado"],
        ["home.discovery.scentLavender", "Lavender", "Lavanda"],
        ["home.discovery.scentBourbonVanilla", "Bourbon & Vanilla", "Bourbon y vainilla"],
        ["home.discovery.scentCitrusBright", "Citrus & Bright", "Cítrico y luminoso"],
        ["home.discovery.scentFreshClean", "Fresh & Clean", "Fresco y limpio"],
        // Batch 58 Contact Self-Serve (7)
        [
          "contact.selfServe.ariaLabel",
          "Quick self-serve tools",
          "Herramientas rápidas de autoservicio"
        ],
        [
          "contact.selfServe.title",
          "Need a faster answer?",
          "¿Necesitas una respuesta más rápida?"
        ],
        [
          "contact.selfServe.desc",
          "Check order status, gift card balances, or shop policies right away without waiting for email.",
          "Consulta el estado de tu pedido, el saldo de tarjetas de regalo o las políticas de la tienda al instante sin esperar un correo."
        ],
        ["contact.selfServe.trackOrder", "Track or Edit an Order", "Rastrear o editar un pedido"],
        ["contact.selfServe.giftCards", "Gift Cards & Balance", "Tarjetas de regalo y saldo"],
        ["contact.form.orderRefLabel", "Order Reference", "Referencia del pedido"],
        ["contact.form.orderRefPlaceholder", "e.g., YL-2026-889", "p. ej., YL-2026-889"],
        // Batch 59 PDP Q&A (6)
        ["qa.heading", "Questions & Answers", "Preguntas y respuestas"],
        ["qa.askBtn", "Ask a Question", "Hacer una pregunta"],
        [
          "qa.emailHint",
          "(optional, never published — get notified when answered)",
          "(opcional, nunca se publica — recibe aviso cuando haya respuesta)"
        ],
        ["qa.questionLabel", "Your question", "Tu pregunta"],
        [
          "qa.questionPlaceholder",
          "Ask about scent, texture, or ingredients...",
          "Pregunta sobre el aroma, la textura o los ingredientes..."
        ],
        ["qa.submitBtn", "Submit question", "Enviar pregunta"],
        // Batch 59 PDP Subscribe & Save (7)
        ["sub.oneTime", "One-time purchase", "Compra única"],
        ["sub.saveLabel", "Subscribe & Save 10%", "Suscríbete y ahorra 10%"],
        ["sub.cadenceLabel", "Delivery cadence", "Frecuencia de entrega"],
        ["sub.every30", "Every 30 days", "Cada 30 días"],
        ["sub.every60", "Every 60 days", "Cada 60 días"],
        ["sub.every90", "Every 90 days", "Cada 90 días"],
        ["sub.startBtn", "Add Subscription to Cart", "Agregar suscripción al carrito"],
        // Remaining 12
        ["shop.priceAll", "All Prices", "Todos los precios"],
        ["shop.priceUnder15", "Under $15", "Menos de $15"],
        ["faq.trackYourOrder", "Track Your Order", "Rastrea tu pedido"],
        ["events.filterState", "State", "Estado"],
        ["events.filterType", "Type", "Tipo"],
        ["pdp.whatItIs", "What it is", "Qué es"],
        ["pdp.allergenTreeNut", "Tree Nut", "Fruto seco"],
        [
          "pdp.goodToKnowUnscented",
          "Unscented, Essential oil free, Sensitive safe",
          "Sin aroma, sin aceites esenciales, apto para piel sensible"
        ],
        ["pdp.selectSizeOptional", "Select size (optional)", "Selecciona tamaño (opcional)"],
        ["form.emailPlaceholder", "you@email.com", "tu@correo.com"],
        ["form.emailExamplePlaceholder", "you@example.com", "tu@ejemplo.com"],
        ["form.yourEmailPlaceholder", "your@email.com", "nombre@correo.com"]
      ];
      assert.strictEqual(auditedPairs.length, 49, "must pin all 49 audited strings");
      const enKeys = Object.keys(enDoc.phrases);
      const esKeys = Object.keys(esDoc.phrases);
      assert.strictEqual(
        enKeys.length,
        esKeys.length,
        "en.json and es.json must maintain exact key parity"
      );
      for (const [key, expectedEn, expectedEs] of auditedPairs) {
        assert.strictEqual(enDoc.phrases[key], expectedEn, `en.json[${key}] mismatch`);
        assert.strictEqual(esDoc.phrases[key], expectedEs, `es.json[${key}] mismatch`);
        assert.notStrictEqual(
          esDoc.phrases[key],
          enDoc.phrases[key],
          `es.json[${key}] must not remain identical to English`
        );
      }
    }
  );

  await suite(
    "14. spanish_voice_and_pdp_glossary: 12 voice-drift fixes & miracle-balm.html glossary DOM roundtrip",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const root = path.resolve(__dirname, "..");
      const enDoc = JSON.parse(
        fs.readFileSync(path.join(root, "assets/data/locales/en.json"), "utf8")
      );
      const esDoc = JSON.parse(
        fs.readFileSync(path.join(root, "assets/data/locales/es.json"), "utf8")
      );

      // 1. All 18 fixed voice-drift keys avoid plural drift
      const fixedVoiceKeys = [
        "quiz.emailError",
        "qa.error",
        "sub.error",
        "orders.portalError",
        "orders.filterFailed",
        "auto.ifYoureOnlyHere.44e2a7",
        "cart.err_express_shipping_failed",
        "form.reviewFailed",
        "reviews.sendErrorFallback",
        "thankYou.birthdayBadEmail",
        "tpl.cartLoyaltySignInLoadFailed",
        "events.emptyBody",
        "qa.emailHint",
        "auto.giftCardRecipientDetails.99156c",
        "auto.questionsOrWantSomething.b54407",
        "cart.checkoutUnavailable",
        "shop.noItemsTitle",
        "auto.howToReachYou.225be3"
      ];
      const bannedPluralRe =
        /\b(No pudimos|podemos|tenemos|enviaremos|avisamos|respondamos|podamos|borremos|Lo sentimos|No encontramos|comunicarnos)\b/i;
      for (const key of fixedVoiceKeys) {
        const esVal = esDoc.phrases[key];
        assert.ok(typeof esVal === "string" && esVal.trim(), `es.json[${key}] must be non-empty`);
        assert.ok(
          !bannedPluralRe.test(esVal),
          `es.json[${key}] must not contain plural drift: ${JSON.stringify(esVal)}`
        );
      }
      assert.ok(
        esDoc.phrases["events.emptyBody"].includes("puedo enviarte"),
        "es.json[events.emptyBody] must use Savanna's singular 'puedo enviarte'"
      );
      assert.ok(
        esDoc.phrases["tpl.cartLoyaltySignInLoadFailed"].includes("{unit}"),
        "es.json[tpl.cartLoyaltySignInLoadFailed] must preserve {unit}"
      );

      // 2. All pdp.glossary.* keys stay non-tpl., maintain parity, and differ from English
      const glossaryKeys = Object.keys(enDoc.phrases).filter((k) => k.startsWith("pdp.glossary."));
      assert.ok(
        glossaryKeys.length >= 190,
        `expected >=190 pdp.glossary.* keys, got ${glossaryKeys.length}`
      );
      for (const key of glossaryKeys) {
        assert.ok(!key.startsWith("tpl."), `glossary key must not use tpl. prefix: ${key}`);
        assert.ok(
          typeof esDoc.phrases[key] === "string" && esDoc.phrases[key].trim(),
          `es.json missing glossary key ${key}`
        );
        assert.notStrictEqual(
          esDoc.phrases[key],
          enDoc.phrases[key],
          `es.json[${key}] must differ from English`
        );
      }

      // 3. DOM translation + restoration roundtrip for representative miracle-balm.html rows
      const rows = [
        {
          name: "Castor Seed Oil (Ricinus communis)",
          aria: "What it is: Castor Seed Oil (Ricinus communis)",
          note: "Rich, glossy plant oil that adds cushion, shine, and thickness to balms and salves."
        },
        {
          name: "Sweet Almond Oil (Prunus amygdalus dulcis)",
          aria: "What it is: Sweet Almond Oil (Prunus amygdalus dulcis)",
          note: "Light, fast-gliding nut oil used as a nourishing base for salves, balms, and scrubs."
        },
        {
          name: "Vitamin E (Tocopherol)",
          aria: "What it is: Vitamin E (Tocopherol)",
          note: "Oil-soluble antioxidant (tocopherol) added in small amounts to help keep carrier oils fresh."
        },
        {
          name: "Lanolin",
          aria: "What it is: Lanolin",
          note: "Rich wool-derived wax used in heavy-duty balms to help seal in moisture."
        }
      ];

      const enByVal = new Map();
      for (const [k, v] of Object.entries(enDoc.phrases)) {
        enByVal.set(v, esDoc.phrases[k]);
      }

      const list = new MockElement("ul");
      list.className = "pdp-ingredients-list";
      const refs = rows.map((row) => {
        const li = new MockElement("li");
        li.className = "ing-item";
        const spanRow = new MockElement("span");
        spanRow.className = "ing-row";
        const nameEl = new MockElement("span");
        nameEl.className = "ing-name";
        nameEl.textContent = row.name;
        spanRow.appendChild(nameEl);
        li.appendChild(spanRow);

        const details = new MockElement("details");
        details.className = "ing-glossary";
        const summary = new MockElement("summary");
        summary.className = "ing-glossary-toggle";
        summary.setAttribute("aria-label", row.aria);
        summary.textContent = "What it is";
        const noteEl = new MockElement("p");
        noteEl.className = "ing-glossary-note";
        noteEl.textContent = row.note;
        details.appendChild(summary);
        details.appendChild(noteEl);
        li.appendChild(details);
        list.appendChild(li);

        return { row, nameEl, summary, noteEl };
      });
      mockDocument.body.appendChild(list);

      const extraDomContainer = new MockElement("div");
      const extraAriaEls = [
        "What it is: Beeswax (Cera alba)",
        "What it is: Shea Butter (Butyrospermum parkii)",
        "What it is: Calendula Infused Oil (Calendula officinalis)"
      ].map((aria) => {
        const summary = new MockElement("summary");
        summary.className = "ing-glossary-toggle";
        summary.setAttribute("aria-label", aria);
        summary.textContent = "What it is";
        extraDomContainer.appendChild(summary);
        return { aria, summary };
      });
      const preservativeNoteText =
        "Paraben- and formaldehyde-free preservative keeping water-based formulas fresh.";
      const preservativeNoteEl = new MockElement("p");
      preservativeNoteEl.className = "ing-glossary-note";
      preservativeNoteEl.textContent = preservativeNoteText;
      extraDomContainer.appendChild(preservativeNoteEl);

      const pickupClosedTexts = [
        "Pre-order pickup for this event has closed.",
        "Pre-order pickup for this market has closed — shop in person at the booth!"
      ];
      const pickupClosedEls = pickupClosedTexts.map((text) => {
        const p = new MockElement("p");
        p.className = "event-goodtoknow event-pickup-cutoff";
        p.textContent = text;
        extraDomContainer.appendChild(p);
        return { text, el: p };
      });
      mockDocument.body.appendChild(extraDomContainer);

      // Seed runtime dictionaries directly from assets/data/locales/*.json so the
      // roundtrip verifies the JSON entries even before build-data regenerates bundles.
      const prevWinLocales = mockWindow.YL_LOCALES;
      const prevGlobalLocales = global.YL_LOCALES;
      const jsonLocales = {
        en: enDoc,
        es: esDoc
      };
      mockWindow.YL_LOCALES = jsonLocales;
      global.YL_LOCALES = jsonLocales;
      translator._resetInternalState();

      try {
        translator.translateTree(list, "es");
        translator.translateTree(extraDomContainer, "es");
        for (const { row, nameEl, summary, noteEl } of refs) {
          assert.strictEqual(
            nameEl.textContent,
            enByVal.get(row.name),
            `ingredient name should translate to Spanish: ${row.name}`
          );
          assert.strictEqual(
            summary.textContent,
            esDoc.phrases["pdp.whatItIs"],
            `summary text should translate to Spanish for ${row.name}`
          );
          assert.strictEqual(
            summary.getAttribute("aria-label"),
            enByVal.get(row.aria),
            `summary aria-label should translate to Spanish: ${row.aria}`
          );
          assert.strictEqual(
            noteEl.textContent,
            enByVal.get(row.note),
            `glossary note should translate to Spanish for ${row.name}`
          );
        }
        for (const { aria, summary } of extraAriaEls) {
          assert.strictEqual(
            summary.getAttribute("aria-label"),
            enByVal.get(aria),
            `miracle-balm aria-label should translate to Spanish: ${aria}`
          );
        }
        assert.strictEqual(
          preservativeNoteEl.textContent,
          enByVal.get(preservativeNoteText),
          "preservative glossary note should translate to Spanish"
        );
        for (const { text, el } of pickupClosedEls) {
          assert.strictEqual(
            el.textContent,
            enByVal.get(text),
            `pickup-closed notice should translate to Spanish: ${text}`
          );
        }

        translator.translateTree(list, "en");
        translator.translateTree(extraDomContainer, "en");
        for (const { row, nameEl, summary, noteEl } of refs) {
          assert.strictEqual(
            nameEl.textContent,
            row.name,
            `ingredient name should restore to English: ${row.name}`
          );
          assert.strictEqual(
            summary.textContent,
            "What it is",
            `summary text should restore to English for ${row.name}`
          );
          assert.strictEqual(
            summary.getAttribute("aria-label"),
            row.aria,
            `summary aria-label should restore to English: ${row.aria}`
          );
          assert.strictEqual(
            noteEl.textContent,
            row.note,
            `glossary note should restore to English for ${row.name}`
          );
        }
        for (const { aria, summary } of extraAriaEls) {
          assert.strictEqual(
            summary.getAttribute("aria-label"),
            aria,
            `miracle-balm aria-label should restore to English: ${aria}`
          );
        }
        assert.strictEqual(
          preservativeNoteEl.textContent,
          preservativeNoteText,
          "preservative glossary note should restore to English"
        );
        for (const { text, el } of pickupClosedEls) {
          assert.strictEqual(
            el.textContent,
            text,
            `pickup-closed notice should restore to English: ${text}`
          );
        }
      } finally {
        mockWindow.YL_LOCALES = prevWinLocales;
        global.YL_LOCALES = prevGlobalLocales;
        translator._resetInternalState();
      }
    }
  );

  await suite(
    "15. batch_66_68_localization_parity: Batch 66-68 strings and auto.link.d05170 translate to Spanish and restore cleanly",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const enDoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../assets/data/locales/en.json"), "utf8")
      );
      const esDoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../assets/data/locales/es.json"), "utf8")
      );

      assert.strictEqual(
        esDoc.phrases["auto.link.d05170"],
        "Enlace",
        "auto.link.d05170 should be translated to Enlace in es.json"
      );

      const enByVal = new Map();
      for (const [k, v] of Object.entries(enDoc.phrases)) {
        if (!enByVal.has(v)) enByVal.set(v, esDoc.phrases[k]);
      }

      const batch66To68Texts = [
        // Wholesale & shared footer
        "Stockist & Wholesale | Y'allternative Living",
        "Wholesale",
        "Stock Y'allternative Living in Your Shop",
        "Handmade small-batch botanical salves and mineral soaks, poured by hand in Landrum, South Carolina for independent boutiques, apothecaries, and curated general stores.",
        "Stockist Partnership",
        "Wholesale Program Terms",
        "Opening Order Minimum",
        "Reorder Minimum",
        "Wholesale Margin",
        "50% off MSRP",
        "Small-Batch Lead Time",
        "5 to 7 business days",
        "Testers & Display",
        "1 free tester per 6-unit case",
        "Volume tiers: $200–$400 (50% off MSRP) · $400–$750 (50% off MSRP + priority batch scheduling) · $750+ (52% off MSRP + complimentary testers).",
        "Shelf Staples",
        "Wholesale-Ready Bestsellers",
        "New Account Inquiry",
        "Apply for a Stockist Account",
        "Share a few details about the shop below. Y'allternative Living replies with the current wholesale line sheet, case-pack pricing, and seasonal availability.",
        "Thank you. Your stockist inquiry has been received—Y'allternative Living will send the current wholesale line sheet within two business days.",
        "Store or Business Name",
        "Storefront URL or Social Handle",
        "Retail Channel",
        "Select channel",
        "Brick-and-Mortar Boutique",
        "Online Store",
        "Both",
        "Pop-Up / Market",
        "City & State",
        "Resale Certificate Status",
        "Select status",
        "Active / On File",
        "Pending / In Progress",
        "Exempt / Not Applicable",
        "Estimated Order Tier",
        "Select tier",
        "Request Wholesale Line Sheet",
        "Apothecary Desk",
        "Direct Wholesale Support",
        "Prefer to reach out directly? The Landrum studio handles all stockist accounts in-house.",
        "Wholesale Email",
        "Response Time",
        "Y'allternative Living replies to stockist inquiries within two business days.",
        "US Shipping Details",
        "Orders ship from Landrum, SC via UPS Ground or USPS Priority. Flat-rate and calculated carrier rates are confirmed on the wholesale invoice.",
        "Wholesale & Stockists",
        // Welcome offer
        "Get 10% Off",
        "First-Order Welcome",
        "Single-use code sent straight to your inbox.",
        // Scent intensity
        "Scent Intensity",
        "All Intensities",
        "Subtle",
        "Scent: Medium",
        "Scent: Strong",
        "Scent: Unscented",
        "Scent: Subtle",
        // Verified reviews
        "Scent:",
        "Bold",
        "Order Number",
        "Used automatically to verify your buyer badge",
        "Scent Strength",
        // Gift card themes & preview
        "Classic Edition",
        "A thoughtful gift from Y'allternative Living.",
        "“A thoughtful gift from Y'allternative Living.”",
        "· From:",
        "You",
        "Live preview updates as you personalize.",
        "Select Occasion Theme",
        "Thank You",
        // Sold-out product page
        "Sold out for now. Small batches come back around; we will email you when this one does.",
        "In stock"
      ];

      const batch66To68AriaLabels = [
        "Wholesale Terms and Bestsellers",
        "First-order discount offer",
        "Dismiss 10% off teaser",
        "Close welcome modal",
        "Filter reviews by skin type",
        "Filter reviews by scent strength"
      ];

      const wholesalePlaceholder =
        "Share details about the shop, your customers, and which salves or soaks fit the shelves best.";

      for (const s of [...batch66To68Texts, ...batch66To68AriaLabels, wholesalePlaceholder]) {
        const esVal = enByVal.get(s);
        assert.ok(esVal && esVal.trim(), `en.json/es.json must cover Batch 66-68 string: ${s}`);
        assert.notStrictEqual(
          esVal,
          s,
          `Spanish translation must differ from English for Batch 66-68 string: ${s}`
        );
      }

      const container = new MockElement("div");
      const textEls = batch66To68Texts.map((text) => {
        const el = new MockElement("span");
        el.textContent = text;
        container.appendChild(el);
        return { text, el };
      });
      const ariaEls = batch66To68AriaLabels.map((label) => {
        const el = new MockElement("button");
        el.setAttribute("aria-label", label);
        container.appendChild(el);
        return { label, el };
      });
      const textarea = new MockElement("textarea");
      textarea.setAttribute("placeholder", wholesalePlaceholder);
      container.appendChild(textarea);
      mockDocument.body.appendChild(container);

      const prevWinLocales = mockWindow.YL_LOCALES;
      const prevGlobalLocales = global.YL_LOCALES;
      const jsonLocales = { en: enDoc, es: esDoc };
      mockWindow.YL_LOCALES = jsonLocales;
      global.YL_LOCALES = jsonLocales;
      translator._resetInternalState();

      try {
        translator.translateTree(container, "es");
        for (const { text, el } of textEls) {
          assert.strictEqual(
            el.textContent,
            enByVal.get(text),
            `Batch 66-68 text should translate to Spanish: ${text}`
          );
        }
        for (const { label, el } of ariaEls) {
          assert.strictEqual(
            el.getAttribute("aria-label"),
            enByVal.get(label),
            `Batch 66-68 aria-label should translate to Spanish: ${label}`
          );
        }
        assert.strictEqual(
          textarea.getAttribute("placeholder"),
          enByVal.get(wholesalePlaceholder),
          "Wholesale textarea placeholder should translate to Spanish"
        );

        translator.translateTree(container, "en");
        for (const { text, el } of textEls) {
          assert.strictEqual(
            el.textContent,
            text,
            `Batch 66-68 text should restore to English: ${text}`
          );
        }
        for (const { label, el } of ariaEls) {
          assert.strictEqual(
            el.getAttribute("aria-label"),
            label,
            `Batch 66-68 aria-label should restore to English: ${label}`
          );
        }
        assert.strictEqual(
          textarea.getAttribute("placeholder"),
          wholesalePlaceholder,
          "Wholesale textarea placeholder should restore to English"
        );
      } finally {
        mockWindow.YL_LOCALES = prevWinLocales;
        global.YL_LOCALES = prevGlobalLocales;
        translator._resetInternalState();
      }
    }
  );

  // ----------------------------------------------------
  // Suite: Browser-like VM (no CommonJS require)
  // Exercises loadScript(), ensureEngine(), ensureLocale(),
  // script-tag cleanup on error/timeout, and boot termination.
  // ----------------------------------------------------
  await suite(
    "Browser-like VM: loadScript, ensureLocale cleanup, and non-English boot termination",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const vm = require("vm");

      const translatorSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator.js"),
        "utf8"
      );
      const menuSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator-menu.js"),
        "utf8"
      );
      const engineSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator-engine.js"),
        "utf8"
      );

      const flushMicrotasks = async (rounds = 8) => {
        for (let i = 0; i < rounds; i++) {
          await Promise.resolve();
        }
      };

      function createBrowserVm({ search = "", storedLang = null, onScriptAppend }) {
        const storageMap = new Map();
        if (storedLang !== null) storageMap.set("yl-lang", storedLang);
        const timers = new Map();
        let nextTimerId = 1;
        const requestedSrcs = [];

        const head = {
          childNodes: [],
          appendChild(child) {
            child.parentNode = head;
            head.childNodes.push(child);
            requestedSrcs.push(child.src);
            if (typeof onScriptAppend === "function") {
              onScriptAppend(child, ctx, vmContext);
            }
            return child;
          },
          removeChild(child) {
            const idx = head.childNodes.indexOf(child);
            if (idx !== -1) head.childNodes.splice(idx, 1);
            child.parentNode = null;
            return child;
          }
        };

        const docAttrs = new Map();
        const doc = {
          readyState: "complete",
          head,
          body: head,
          documentElement: {
            setAttribute(k, v) {
              docAttrs.set(k, String(v));
            },
            getAttribute(k) {
              return docAttrs.has(k) ? docAttrs.get(k) : null;
            }
          },
          createElement(tag) {
            return {
              tagName: String(tag).toUpperCase(),
              src: "",
              async: true,
              parentNode: null,
              onload: null,
              onerror: null,
              setAttribute() {},
              getAttribute() {
                return null;
              }
            };
          },
          querySelector() {
            return null;
          },
          querySelectorAll() {
            return [];
          },
          getElementById() {
            return null;
          },
          addEventListener() {},
          dispatchEvent() {}
        };

        const localStorage = {
          getItem(k) {
            return storageMap.has(k) ? storageMap.get(k) : null;
          },
          setItem(k, v) {
            storageMap.set(k, String(v));
          },
          removeItem(k) {
            storageMap.delete(k);
          }
        };

        const ctx = {
          URLSearchParams,
          navigator: { language: "en-US", languages: ["en-US"] },
          localStorage,
          document: doc,
          Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
          NodeFilter: {
            SHOW_ALL: 0xffffffff,
            SHOW_ELEMENT: 0x1,
            SHOW_TEXT: 0x4,
            FILTER_ACCEPT: 1,
            FILTER_REJECT: 2,
            FILTER_SKIP: 3
          },
          setTimeout(fn, delay) {
            const id = nextTimerId++;
            timers.set(id, { id, fn, delay });
            return id;
          },
          clearTimeout(id) {
            timers.delete(id);
          },
          YL_LOCALES: {
            en: {
              meta: { code: "en", dir: "ltr", name: "English" },
              phrases: { "nav.shop": "Shop" },
              _isPartialEager: true
            }
          }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        ctx.location = { hostname: "yallternativeliving.com", search };

        const vmContext = vm.createContext(ctx);
        vm.runInContext(translatorSource, vmContext, { filename: "assets/js/translator.js" });

        return {
          ctx,
          vmContext,
          head,
          timers,
          requestedSrcs,
          localStorage,
          runTimersByDelay(delay) {
            for (const [id, entry] of Array.from(timers.entries())) {
              if (entry.delay === delay) {
                timers.delete(id);
                entry.fn();
              }
            }
          },
          countScripts(sub) {
            return head.childNodes.filter((n) => String(n.src || "").includes(sub)).length;
          },
          countRequests(sub) {
            return requestedSrcs.filter((s) => String(s || "").includes(sub)).length;
          }
        };
      }

      // Helper to populate standard chunks inside a VM context
      function hydrateScriptInVm(script, vmContext, ctx, options = {}) {
        const src = String(script.src || "");
        if (src.includes("/assets/js/translator-menu.js")) {
          if (options.failMenu) {
            queueMicrotask(() => script.onerror && script.onerror());
            return;
          }
          if (options.hangMenu) return;
          queueMicrotask(() => {
            vm.runInContext(menuSource, vmContext, {
              filename: "assets/js/translator-menu.js"
            });
            script.onload && script.onload();
          });
          return;
        }
        if (src.includes("/assets/js/translator-engine.js")) {
          if (options.failEngine) {
            queueMicrotask(() => script.onerror && script.onerror());
            return;
          }
          if (options.hangEngine) return;
          queueMicrotask(() => {
            vm.runInContext(engineSource, vmContext, {
              filename: "assets/js/translator-engine.js"
            });
            script.onload && script.onload();
          });
          return;
        }
        if (src.includes("/assets/js/locales-data.js")) {
          if (options.failLocalesData) {
            queueMicrotask(() => script.onerror && script.onerror());
            return;
          }
          if (options.hangLocalesData) return;
          queueMicrotask(() => {
            ctx.YL_BRAND_GLOSSARY = { protectedTerms: ["Y'allternative Living"] };
            script.onload && script.onload();
          });
          return;
        }
        if (src.includes("/assets/js/locales/en-index.js")) {
          if (options.failEnIndex) {
            queueMicrotask(() => script.onerror && script.onerror());
            return;
          }
          if (options.hangEnIndex) return;
          queueMicrotask(() => {
            ctx.YL_LOCALES.en._hasFullIndex = true;
            script.onload && script.onload();
          });
          return;
        }
        if (src.includes("/assets/js/locales/es.js")) {
          if (options.failEs) {
            queueMicrotask(() => script.onerror && script.onerror());
            return;
          }
          if (options.hangEs) return;
          queueMicrotask(() => {
            ctx.YL_LOCALES.es = {
              meta: { code: "es", dir: "ltr", name: "Español" },
              phrases: { "nav.shop": "Tienda" }
            };
            script.onload && script.onload();
          });
        }
      }

      // 1. Single onerror failure on translator-engine.js cleans up <script> and recovers on retry
      {
        const opts = { failEngine: true };
        const harness = createBrowserVm({
          onScriptAppend(script, ctx, vmContext) {
            hydrateScriptInVm(script, vmContext, ctx, opts);
          }
        });
        await flushMicrotasks();
        assert.strictEqual(
          harness.requestedSrcs.length,
          0,
          "English boot must not request any lazy scripts"
        );

        const first = await harness.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(first, "en", "setLanguage fails closed on translator-engine.js onerror");
        assert.strictEqual(
          harness.countScripts("translator-engine.js"),
          0,
          "failed translator-engine.js <script> must be removed from head"
        );
        assert.strictEqual(
          harness.countRequests("es.js"),
          0,
          "es.js must not be requested when translator-engine.js fails"
        );
        assert.strictEqual(harness.timers.size, 0, "no pending timers remain after onerror");

        opts.failEngine = false;
        const second = await harness.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(second, "es", "retry succeeds once translator-engine.js loads");
        assert.strictEqual(
          harness.countScripts("translator-engine.js"),
          1,
          "exactly one translator-engine.js <script> remains after retry"
        );
        assert.strictEqual(
          harness.countScripts("locales-data.js"),
          1,
          "exactly one locales-data.js <script> remains (not duplicated on retry)"
        );
        assert.strictEqual(
          harness.countScripts("en-index.js"),
          1,
          "exactly one en-index.js <script> remains"
        );
        assert.strictEqual(harness.countScripts("es.js"), 1, "exactly one es.js <script> remains");
      }

      // 2. 10s timeout in loadScript() (locales-data.js) and ensureLocale() (es.js) cleans up <script>
      {
        const opts = { hangLocalesData: true, failEnIndex: true, hangEs: true };
        const harness = createBrowserVm({
          onScriptAppend(script, ctx, vmContext) {
            hydrateScriptInVm(script, vmContext, ctx, opts);
          }
        });
        await flushMicrotasks();

        const firstPromise = harness.ctx.YL_TRANSLATOR.setLanguage("es");
        await flushMicrotasks();
        assert.strictEqual(
          harness.countScripts("locales-data.js"),
          1,
          "hanging locales-data.js <script> is in head before timeout"
        );
        assert.strictEqual(
          harness.countScripts("es.js"),
          1,
          "hanging es.js <script> is in head before timeout"
        );
        assert.strictEqual(
          harness.countScripts("en-index.js"),
          0,
          "onerror en-index.js <script> is removed immediately"
        );

        // Fire 10s fetch timeouts for locales-data.js and es.js
        harness.runTimersByDelay(10000);
        const first = await firstPromise;
        assert.strictEqual(first, "en", "setLanguage fails closed on script timeouts");
        assert.strictEqual(
          harness.countScripts("locales-data.js"),
          0,
          "timed-out locales-data.js <script> must be removed from head"
        );
        assert.strictEqual(
          harness.countScripts("es.js"),
          0,
          "timed-out es.js <script> must be removed from head"
        );
        assert.strictEqual(
          harness.countScripts("en-index.js"),
          0,
          "failed en-index.js <script> remains absent"
        );
        assert.strictEqual(harness.timers.size, 0, "no pending timers remain after timeouts");

        // Recover all three failed chunks on retry
        opts.hangLocalesData = false;
        opts.failEnIndex = false;
        opts.hangEs = false;
        const retry = await harness.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(retry, "es", "retry succeeds after timeout and onerror recovery");
        assert.strictEqual(harness.countScripts("translator-engine.js"), 1);
        assert.strictEqual(harness.countScripts("locales-data.js"), 1);
        assert.strictEqual(harness.countScripts("en-index.js"), 1);
        assert.strictEqual(harness.countScripts("es.js"), 1);
      }

      // 3. Booting with ?lang=es or stored yl-lang="es" while translator-engine.js fails
      //    terminates cleanly with zero 50ms timers and zero es.js requests.
      for (const bootCfg of [
        { label: "?lang=es", search: "?lang=es", storedLang: null },
        { label: 'stored yl-lang="es"', search: "", storedLang: "es" }
      ]) {
        const opts = { failEngine: true };
        const harness = createBrowserVm({
          search: bootCfg.search,
          storedLang: bootCfg.storedLang,
          onScriptAppend(script, ctx, vmContext) {
            hydrateScriptInVm(script, vmContext, ctx, opts);
          }
        });
        await flushMicrotasks();

        assert.strictEqual(
          harness.ctx.YL_TRANSLATOR.getCurrentLanguage(),
          "en",
          `${bootCfg.label}: failed boot stays in English`
        );
        assert.strictEqual(
          harness.countRequests("translator-engine.js"),
          1,
          `${bootCfg.label}: translator-engine.js requested once`
        );
        assert.strictEqual(
          harness.countRequests("es.js"),
          0,
          `${bootCfg.label}: es.js never requested when engine fails`
        );
        assert.strictEqual(
          harness.countScripts("translator-engine.js"),
          0,
          `${bootCfg.label}: zero orphaned translator-engine.js <script> tags`
        );
        assert.strictEqual(
          harness.timers.size,
          0,
          `${bootCfg.label}: zero pending 50ms polling timers after failed boot`
        );
      }

      // 4. Booting with ?lang=es while locales-data.js fails persistently (even when es.js
      //    populates YL_LOCALES.es.phrases) triggers only 1 request and 0 polling timers.
      {
        const opts = { failLocalesData: true };
        const harness = createBrowserVm({
          search: "?lang=es",
          onScriptAppend(script, ctx, vmContext) {
            hydrateScriptInVm(script, vmContext, ctx, opts);
          }
        });
        await flushMicrotasks();

        assert.strictEqual(
          harness.ctx.YL_TRANSLATOR.getCurrentLanguage(),
          "en",
          "?lang=es with persistent locales-data.js failure stays in English"
        );
        assert.ok(
          harness.ctx.YL_LOCALES.es && harness.ctx.YL_LOCALES.es.phrases,
          "control: es.js populated YL_LOCALES.es.phrases (the condition that previously triggered the 50ms retry storm)"
        );
        assert.strictEqual(
          harness.countRequests("locales-data.js"),
          1,
          "locales-data.js requested exactly once (no re-entrant retry storm)"
        );
        assert.strictEqual(
          harness.countScripts("locales-data.js"),
          0,
          "zero orphaned locales-data.js <script> tags remain"
        );
        assert.strictEqual(
          harness.timers.size,
          0,
          "zero pending 50ms polling timers remain after locales-data.js boot failure"
        );

        // User later retries setLanguage("es") once connectivity returns
        opts.failLocalesData = false;
        const recovered = await harness.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(recovered, "es", "manual retry succeeds once locales-data.js recovers");
        assert.strictEqual(
          harness.countRequests("locales-data.js"),
          2,
          "only locales-data.js is retried"
        );
        assert.strictEqual(
          harness.countRequests("translator-engine.js"),
          1,
          "translator-engine.js is not re-fetched"
        );
        assert.strictEqual(harness.countScripts("locales-data.js"), 1);
      }
    }
  );

  await suite(
    "16. batch_70_localization_parity: Batch 70 strings translate to Spanish and restore cleanly",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const enDoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../assets/data/locales/en.json"), "utf8")
      );
      const esDoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../assets/data/locales/es.json"), "utf8")
      );

      const batch70Keys = [
        // Allergen conflict banner & shop clear button
        "allergen.clearSavedPreferences",
        "allergen.matchesSensitivities",
        "allergen.formulaIncludes",
        "allergen.treeNutsAlmondOil",
        "allergen.whichIsAvoidList",
        "allergen.whichAreAvoidList",
        "allergen.browseAlternatives",
        // Orders subscriptions portal
        "orders.subStatusActive",
        "orders.subStatusPaused",
        "orders.subStatusPastDue",
        "orders.subStatusCanceled",
        "orders.subStatusEndingSoon",
        "orders.subSkipNext",
        "orders.subConfirmSkip",
        "orders.subKeepDate",
        "orders.subPortalHint",
        "orders.subUpdatingCadence",
        "orders.subUpdateError",
        "orders.subSkippingNext",
        "orders.subNextSkipped",
        // Orders filter bar, empty state, and review link
        "orders.filterProcessing",
        "orders.filterCancelledRefunded",
        "orders.leaveReview",
        "orders.searchLabel",
        "orders.searchPlaceholder",
        "orders.filterByStatusAria",
        "orders.updatingOrders",
        "orders.noMatchingOrders",
        "orders.emptyFilterPrompt",
        "orders.resetFilters",
        // Saved wishlist drawer and cart saved-for-later
        "wish.linkCopiedStatus",
        "wish.linkSelectedCopy",
        "cart.moveAllToBag",
        // Miracle Balm ingredient glossary labels
        "pdp.glossary.name.beeswaxCeraAlba",
        "pdp.glossary.name.sheaButterButyrospermumParkii",
        "pdp.glossary.name.calendulaInfusedOilCalendulaOfficinalis"
      ];

      assert.strictEqual(batch70Keys.length, 36, "Batch 70 must cover all 36 locale keys");

      for (const key of batch70Keys) {
        const enVal = enDoc.phrases[key];
        const esVal = esDoc.phrases[key];
        assert.ok(enVal && enVal.trim(), `en.json must define Batch 70 key: ${key}`);
        assert.ok(esVal && esVal.trim(), `es.json must define Batch 70 key: ${key}`);
        assert.notStrictEqual(
          esVal,
          enVal,
          `Spanish translation must differ from English for Batch 70 key: ${key}`
        );
      }

      const batch70StandardTextKeys = batch70Keys.filter(
        (k) =>
          k !== "allergen.formulaIncludes" &&
          k !== "orders.searchPlaceholder" &&
          k !== "orders.filterByStatusAria"
      );

      const container = new MockElement("div");
      const textEls = batch70StandardTextKeys.map((key) => {
        const el = new MockElement("span");
        el.textContent = enDoc.phrases[key];
        container.appendChild(el);
        return { key, en: enDoc.phrases[key], es: esDoc.phrases[key], el };
      });

      // Trailing-space fragment as emitted by allergen-profile.js ("This formula includes ")
      const trailingSpaceEl = new MockElement("p");
      const trailingSpaceNode = new MockTextNode(enDoc.phrases["allergen.formulaIncludes"] + " ");
      trailingSpaceEl.appendChild(trailingSpaceNode);
      container.appendChild(trailingSpaceEl);

      // Search input placeholder as emitted by orders-filters.js
      const searchInput = new MockElement("input");
      searchInput.setAttribute("placeholder", enDoc.phrases["orders.searchPlaceholder"]);
      container.appendChild(searchInput);

      // Filter group aria-label as emitted by orders-filters.js
      const pillsWrap = new MockElement("div");
      pillsWrap.setAttribute("role", "group");
      pillsWrap.setAttribute("aria-label", enDoc.phrases["orders.filterByStatusAria"]);
      container.appendChild(pillsWrap);

      mockDocument.body.appendChild(container);

      const prevWinLocales = mockWindow.YL_LOCALES;
      const prevGlobalLocales = global.YL_LOCALES;
      const jsonLocales = { en: enDoc, es: esDoc };
      mockWindow.YL_LOCALES = jsonLocales;
      global.YL_LOCALES = jsonLocales;
      translator._resetInternalState();

      try {
        translator.translateTree(container, "es");
        for (const { key, es, el } of textEls) {
          assert.strictEqual(
            el.textContent,
            es,
            `Batch 70 text node should translate to Spanish: ${key}`
          );
        }
        assert.strictEqual(
          trailingSpaceNode.nodeValue,
          esDoc.phrases["allergen.formulaIncludes"] + " ",
          "allergen.formulaIncludes should translate while preserving trailing space"
        );
        assert.strictEqual(
          searchInput.getAttribute("placeholder"),
          esDoc.phrases["orders.searchPlaceholder"],
          "orders.searchPlaceholder should translate to Spanish"
        );
        assert.strictEqual(
          pillsWrap.getAttribute("aria-label"),
          esDoc.phrases["orders.filterByStatusAria"],
          "orders.filterByStatusAria should translate to Spanish"
        );

        translator.translateTree(container, "en");
        for (const { key, en, el } of textEls) {
          assert.strictEqual(
            el.textContent,
            en,
            `Batch 70 text node should restore to English: ${key}`
          );
        }
        assert.strictEqual(
          trailingSpaceNode.nodeValue,
          enDoc.phrases["allergen.formulaIncludes"] + " ",
          "allergen.formulaIncludes should restore to English with trailing space intact"
        );
        assert.strictEqual(
          searchInput.getAttribute("placeholder"),
          enDoc.phrases["orders.searchPlaceholder"],
          "orders.searchPlaceholder should restore to English"
        );
        assert.strictEqual(
          pillsWrap.getAttribute("aria-label"),
          enDoc.phrases["orders.filterByStatusAria"],
          "orders.filterByStatusAria should restore to English"
        );
      } finally {
        mockWindow.YL_LOCALES = prevWinLocales;
        global.YL_LOCALES = prevGlobalLocales;
        translator._resetInternalState();
      }
    }
  );

  await suite(
    "17. locale_key_hash_mismatch_retry_and_fail_closed: _keyHash mismatch returns null, retries cache-busted, and fails closed to English",
    async () => {
      const fs = require("fs");
      const path = require("path");
      const vm = require("vm");

      const translatorSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator.js"),
        "utf8"
      );
      const menuSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator-menu.js"),
        "utf8"
      );
      const engineSource = fs.readFileSync(
        path.resolve(__dirname, "..", "assets/js/translator-engine.js"),
        "utf8"
      );

      const OLD_HASH = "oldhash111111";
      const NEW_HASH = "newhash222222";
      const ES_VALUES = ["Tienda", "Nosotros", "Contacto"];

      function makeHydrateFn(expectedHash, values) {
        return function hydrate(keys, keyHash) {
          if (!Array.isArray(keys) || keys.length !== values.length) return null;
          if (keyHash && keyHash !== expectedHash) return null;
          const phrases = {};
          for (let i = 0; i < keys.length; i++) phrases[keys[i]] = values[i];
          return {
            meta: { code: "es", dir: "ltr", name: "Español" },
            phrases,
            _keyHash: expectedHash
          };
        };
      }

      // Direct contract check: _hydrate returns null on _keyHash mismatch or key-length mismatch
      const directHydrate = makeHydrateFn(NEW_HASH, ES_VALUES);
      assert.strictEqual(
        directHydrate(["nav.shop", "nav.about", "nav.contact"], OLD_HASH),
        null,
        "_hydrate must return null when en._keyHash does not match KEY_HASH"
      );
      assert.strictEqual(
        directHydrate(["nav.shop", "nav.about"], NEW_HASH),
        null,
        "_hydrate must return null when keys.length does not match VALUES.length"
      );
      assert.deepStrictEqual(
        directHydrate(["nav.shop", "nav.about", "nav.contact"], NEW_HASH).phrases,
        { "nav.shop": "Tienda", "nav.about": "Nosotros", "nav.contact": "Contacto" },
        "_hydrate succeeds when keys.length and _keyHash both match"
      );

      function createHashMismatchVm(mode) {
        const timers = new Map();
        let nextTimerId = 1;
        const requestedSrcs = [];
        const hydrateCalls = [];

        const head = {
          childNodes: [],
          appendChild(child) {
            child.parentNode = head;
            head.childNodes.push(child);
            requestedSrcs.push(child.src);
            handleScript(child);
            return child;
          },
          removeChild(child) {
            const idx = head.childNodes.indexOf(child);
            if (idx !== -1) head.childNodes.splice(idx, 1);
            child.parentNode = null;
            return child;
          }
        };

        const docAttrs = new Map([["lang", "en"]]);
        const doc = {
          readyState: "complete",
          head,
          body: head,
          documentElement: {
            setAttribute(k, v) {
              docAttrs.set(k, String(v));
            },
            getAttribute(k) {
              return docAttrs.has(k) ? docAttrs.get(k) : null;
            }
          },
          createElement(tag) {
            const node = {
              tagName: String(tag).toUpperCase(),
              src: "",
              async: true,
              parentNode: null,
              onload: null,
              onerror: null,
              setAttribute() {},
              getAttribute() {
                return null;
              },
              remove() {
                if (node.parentNode) node.parentNode.removeChild(node);
              }
            };
            return node;
          },
          querySelector() {
            return null;
          },
          querySelectorAll() {
            return [];
          },
          getElementById() {
            return null;
          },
          addEventListener() {},
          dispatchEvent() {}
        };

        const storageMap = new Map();
        const ctx = {
          URLSearchParams,
          navigator: { language: "en-US", languages: ["en-US"] },
          localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
            removeItem: (k) => storageMap.delete(k)
          },
          document: doc,
          Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
          NodeFilter: {
            SHOW_ALL: 0xffffffff,
            SHOW_ELEMENT: 0x1,
            SHOW_TEXT: 0x4,
            FILTER_ACCEPT: 1,
            FILTER_REJECT: 2,
            FILTER_SKIP: 3
          },
          setTimeout(fn, delay) {
            const id = nextTimerId++;
            timers.set(id, { id, fn, delay });
            return id;
          },
          clearTimeout(id) {
            timers.delete(id);
          },
          YL_LOCALES: {
            en: {
              meta: { code: "en", dir: "ltr", name: "English" },
              phrases: { "nav.shop": "Shop" },
              _hasEager: true,
              _isPartialEager: true,
              _keyHash: OLD_HASH
            }
          }
        };
        ctx.window = ctx;
        ctx.globalThis = ctx;
        ctx.location = { hostname: "yallternativeliving.com", search: "" };

        const vmContext = vm.createContext(ctx);

        function handleScript(script) {
          const src = String(script.src || "");
          if (src.includes("/assets/js/translator-menu.js")) {
            queueMicrotask(() => {
              vm.runInContext(menuSource, vmContext, {
                filename: "assets/js/translator-menu.js"
              });
              script.onload && script.onload();
            });
            return;
          }
          if (src.includes("/assets/js/translator-engine.js")) {
            queueMicrotask(() => {
              vm.runInContext(engineSource, vmContext, {
                filename: "assets/js/translator-engine.js"
              });
              script.onload && script.onload();
            });
            return;
          }
          if (src.includes("/assets/js/locales-data.js")) {
            queueMicrotask(() => {
              ctx.YL_BRAND_GLOSSARY = { protectedTerms: ["Y'allternative Living"] };
              script.onload && script.onload();
            });
            return;
          }
          if (src === "/assets/js/locales/en-index.js?v=2.0") {
            // Initial stale en-index.js matches OLD_HASH (only 2 keys total)
            queueMicrotask(() => {
              const en = ctx.YL_LOCALES.en;
              en._indexPhrases = { "nav.about": "About" };
              en._indexKeyHash = OLD_HASH;
              en.phrases = Object.assign({}, en.phrases, en._indexPhrases);
              en._hasFullIndex = true;
              script.onload && script.onload();
            });
            return;
          }
          if (src.includes("/assets/js/locales/es.js")) {
            queueMicrotask(() => {
              const baseHydrate = makeHydrateFn(NEW_HASH, ES_VALUES);
              ctx.YL_LOCALES.es = {
                meta: { code: "es", dir: "ltr", name: "Español" },
                values: ES_VALUES,
                _keyHash: NEW_HASH,
                _hydrate(keys, keyHash) {
                  const res = baseHydrate(keys, keyHash);
                  hydrateCalls.push({ len: keys.length, keyHash, res });
                  return res;
                }
              };
              script.onload && script.onload();
            });
            return;
          }
          if (src === `/assets/js/locales/en.js?v=${NEW_HASH}`) {
            if (mode === "reload-error") {
              queueMicrotask(() => script.onerror && script.onerror());
              return;
            }
            queueMicrotask(() => {
              const existing = ctx.YL_LOCALES.en;
              const hash = mode === "recover" ? NEW_HASH : OLD_HASH;
              const nextEn = {
                meta: { code: "en", dir: "ltr", name: "English" },
                phrases: { "nav.shop": "Shop" },
                _hasEager: true,
                _isPartialEager: true,
                _keyHash: hash
              };
              if (existing && existing._indexPhrases) {
                nextEn.phrases = Object.assign({}, nextEn.phrases, existing._indexPhrases);
                nextEn._indexPhrases = existing._indexPhrases;
                nextEn._indexKeyHash = existing._indexKeyHash;
                nextEn._hasFullIndex = true;
              }
              ctx.YL_LOCALES.en = nextEn;
              script.onload && script.onload();
            });
            return;
          }
          if (src === `/assets/js/locales/en-index.js?v=${NEW_HASH}`) {
            queueMicrotask(() => {
              const en = ctx.YL_LOCALES.en;
              if (mode === "recover") {
                en._indexPhrases = { "nav.about": "About", "nav.contact": "Contact" };
                en._indexKeyHash = NEW_HASH;
                en.phrases = Object.assign({ "nav.shop": "Shop" }, en._indexPhrases);
                en._hasFullIndex = true;
              } else {
                en._indexPhrases = { "nav.about": "About" };
                en._indexKeyHash = OLD_HASH;
                en.phrases = Object.assign({ "nav.shop": "Shop" }, en._indexPhrases);
                en._hasFullIndex = true;
              }
              script.onload && script.onload();
            });
          }
        }

        vm.runInContext(translatorSource, vmContext, { filename: "assets/js/translator.js" });
        return { ctx, head, timers, requestedSrcs, hydrateCalls, docAttrs };
      }

      // 1. Mismatch triggers cache-busted reload of en.js?v=<hash> and en-index.js?v=<hash> and recovers
      {
        const h = createHashMismatchVm("recover");
        const lang = await h.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(lang, "es", "cache-busted retry recovers to Spanish");
        assert.ok(
          h.requestedSrcs.includes(`/assets/js/locales/en.js?v=${NEW_HASH}`),
          "requests cache-busted en.js?v=<hash> on _keyHash mismatch"
        );
        assert.ok(
          h.requestedSrcs.includes(`/assets/js/locales/en-index.js?v=${NEW_HASH}`),
          "requests cache-busted en-index.js?v=<hash> when _indexKeyHash mismatches"
        );
        assert.deepStrictEqual(
          h.ctx.YL_LOCALES.es.phrases,
          { "nav.shop": "Tienda", "nav.about": "Nosotros", "nav.contact": "Contacto" },
          "hydrates aligned Spanish dictionary after cache-busted reload"
        );
        assert.strictEqual(h.timers.size, 0, "no pending timers remain after recovery");
      }

      // 2. Persistent mismatch after cache-busted retry fails closed to English without corrupting es.phrases
      {
        const h = createHashMismatchVm("still-stale");
        const lang = await h.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(lang, "en", "persistent _keyHash mismatch fails closed to English");
        assert.strictEqual(
          h.ctx.YL_TRANSLATOR.getCurrentLanguage(),
          "en",
          "current language stays English on persistent mismatch"
        );
        assert.strictEqual(
          h.docAttrs.get("lang"),
          "en",
          "documentElement lang stays en on fail-closed fallback"
        );
        assert.strictEqual(
          h.ctx.YL_LOCALES.es.phrases,
          undefined,
          "misaligned es dictionary must never hydrate phrases"
        );
        assert.strictEqual(
          h.requestedSrcs.filter((s) => s === `/assets/js/locales/en.js?v=${NEW_HASH}`).length,
          1,
          "attempts cache-busted en.js reload at most once"
        );
        assert.strictEqual(h.timers.size, 0, "no pending timers remain after fail-closed fallback");
      }

      // 3. Cache-busted en.js reload error cleans up <script> and fails closed to English
      {
        const h = createHashMismatchVm("reload-error");
        const lang = await h.ctx.YL_TRANSLATOR.setLanguage("es");
        assert.strictEqual(lang, "en", "reloadScript onerror fails closed to English");
        assert.strictEqual(
          h.head.childNodes.filter((n) => n.src === `/assets/js/locales/en.js?v=${NEW_HASH}`)
            .length,
          0,
          "failed cache-busted en.js <script> tag is removed from head"
        );
        assert.strictEqual(
          h.requestedSrcs.filter((s) => s === `/assets/js/locales/en-index.js?v=${NEW_HASH}`)
            .length,
          0,
          "does not request cache-busted en-index.js after en.js reload error"
        );
        assert.strictEqual(h.timers.size, 0, "no pending timers remain after reload error");
      }
    }
  );

  await suite(
    "18. audited_spanish_static_phrases_pinned: all 23 audited English strings exist in en.json and es.json, translate to Spanish, and stay out of eager en.js",
    () => {
      const fs = require("fs");
      const path = require("path");
      const vm = require("vm");

      const rootDir = path.resolve(__dirname, "..");
      const enDoc = JSON.parse(
        fs.readFileSync(path.join(rootDir, "assets/data/locales/en.json"), "utf8")
      );
      const esDoc = JSON.parse(
        fs.readFileSync(path.join(rootDir, "assets/data/locales/es.json"), "utf8")
      );
      const enPhrases = enDoc.phrases || {};
      const esPhrases = esDoc.phrases || {};

      // Load eager en.js and lazy en-index.js in an isolated browser-like VM context
      const browserSandbox = { window: {} };
      browserSandbox.window = browserSandbox;
      vm.runInNewContext(
        fs.readFileSync(path.join(rootDir, "assets/js/locales/en.js"), "utf8"),
        browserSandbox,
        { filename: "assets/js/locales/en.js" }
      );
      const eagerEnPhrases = browserSandbox.YL_LOCALES.en._eagerPhrases || {};

      vm.runInNewContext(
        fs.readFileSync(path.join(rootDir, "assets/js/locales/en-index.js"), "utf8"),
        browserSandbox,
        { filename: "assets/js/locales/en-index.js" }
      );
      const lazyIndexPhrases = browserSandbox.YL_LOCALES.en._indexPhrases || {};

      const auditedPhrases = [
        // Cart gifts (4)
        "Hide prices on packing slip",
        "Recipient receives a price-free gift slip, even without a note.",
        "Add gift wrapping",
        "Hand-wrapped in kraft paper, twine, and dried botanical sprig.",
        // Order confirmation (4)
        "Share the Apothecary",
        "Your personal referral link",
        "· Tracks in Your Orders",
        "Your workshop seat is reserved. Check your confirmation email for venue details, or view upcoming workshops on the",
        // Shop, quiz, and events (5)
        "No Lanolin",
        "Search suggestions",
        "Share Result Link",
        "Pause slide rotation",
        "Resume slide rotation",
        // PDP controls and copy (10)
        "Filter reviews by size",
        "Size: All sizes",
        "Select blend (optional)",
        "Select scent (optional)",
        "Sizes: Single Soak · 3-Pack",
        "Contains sweet almond oil (tree nut), cosmetic mica, and fragrance. Apply 1 drop to inner wrist and wait 24 hours before full body application.",
        "Pour 1/2 to 1 cup into warm running bathwater, swirl to dissolve, and soak at least 20 minutes.",
        "Steep 1 filled muslin bag in hot running bathwater for 5 minutes, then squeeze gently while soaking for 20 minutes.",
        "Stir 1/2 cup into hot bathwater, breathe in the herbal steam, and soak 20–30 minutes.",
        "Store below 80°F (27°C) to prevent melting. Shelf life: 6–12 months."
      ];

      assert.strictEqual(auditedPhrases.length, 23, "pins all 23 audited static English phrases");

      const enEntries = Object.entries(enPhrases);
      for (const phrase of auditedPhrases) {
        const matchingKeys = enEntries.filter(([, value]) => value === phrase).map(([key]) => key);

        assert.ok(
          matchingKeys.length >= 1,
          `en.json must contain audited phrase: ${JSON.stringify(phrase)}`
        );

        for (const key of matchingKeys) {
          assert.ok(
            !key.startsWith("tpl."),
            `audited static phrase key ${key} must not use tpl.* prefix`
          );
          assert.ok(
            Object.hasOwn(esPhrases, key),
            `es.json must contain matching key ${key} for ${JSON.stringify(phrase)}`
          );
          const esValue = esPhrases[key];
          assert.ok(
            typeof esValue === "string" && esValue.trim().length > 0,
            `es.json[${key}] must be a non-empty Spanish translation`
          );
          assert.notStrictEqual(
            esValue.trim(),
            phrase.trim(),
            `es.json[${key}] must translate to non-English Spanish text`
          );
          assert.strictEqual(
            Object.hasOwn(eagerEnPhrases, key),
            false,
            `key ${key} must not enter eager assets/js/locales/en.js`
          );
          assert.strictEqual(
            lazyIndexPhrases[key],
            phrase,
            `key ${key} must route to lazy assets/js/locales/en-index.js`
          );
        }
      }
    }
  );

  console.log("==================================================");
  console.log(`Results: ${passed} passed, ${failed} failed.`);
  console.log("==================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

runAllSuites();

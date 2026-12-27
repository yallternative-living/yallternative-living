/**
 * @fileoverview Empirical Adversarial Challenger Test Suite for Milestone 2.
 * Comprehensive stress testing for:
 * 1. Apothecary Quiz scoring engine (`initApothecaryQuiz`):
 *    - Specific vibe/need/intent matrix combinations
 *    - All 48 combinatorial permutations of (vibe x need x intent)
 *    - Out-of-Stock / Coming-Soon penalty (-20)
 *    - Fallback behavior when window.YL_CONTENT.quiz is null, undefined, or empty
 *    - Edge cases: custom questions, arbitrary weights, tie-breakers, bundle resolution, loyalty points
 * 2. Announcement bar (`announcementBar`):
 *    - announcement.enabled: false (no render)
 *    - announcement.text: "" fallback to freeShippingThreshold
 *    - announcement.text: "" and threshold missing/0 (no render)
 *    - announcement.link provided vs empty
 *    - Accent themes (whiskey, moss, lavender, rust, default)
 *    - Integration with #yl-countdown-ticker vs standalone #announcement-bar
 * 3. Cart drawer seasonal notice (`render` in cart.js):
 *    - enabled: true, showInCart: true (with and without link)
 *    - enabled: false or showInCart: false (hidden)
 *    - text empty / whitespace (hidden)
 *    - null / undefined seasonalNotice config (graceful fallback)
 *    - XSS / HTML sanitization on notice text and link
 * 4. Modal Ritual Defaults Fallback (`renderModalRitualHtml`)
 *
 * Run: node scripts/challenger-m2-frontend-stress.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const contentJson = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
);
// The quiz lives in its own file; the build merges it back as YL_CONTENT.quiz.
contentJson.quiz = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/catalog/quiz.json"), "utf8")
);
// A fixed copy: see scripts/fixtures/catalog/README.md.
const productsJson = require("./fixtures/catalog/products.json");

let passed = 0;
let failed = 0;
const errors = [];

function assert(condition, label, details) {
  if (condition) {
    passed++;
    console.log(`  ✓ PASS: ${label}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${label}${details ? ` -> ${details}` : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

// ---------------------------------------------------------------------------
// Mock DOM Infrastructure
// ---------------------------------------------------------------------------
const storage = new Map();
const mockLocalStorage = {
  getItem: (key) => storage.get(key) || null,
  setItem: (key, val) => storage.set(key, String(val)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};

function createMockElement(tagName = "div") {
  const attrs = new Map();
  const children = [];
  let _hidden = false;
  let elementId = "";
  let elementValue = "";
  let isChecked = false;

  const el = {
    tagName: tagName.toUpperCase(),
    attributes: attrs,
    get id() {
      return elementId || attrs.get("id") || "";
    },
    set id(val) {
      elementId = String(val);
      attrs.set("id", String(val));
    },
    get value() {
      return elementValue || attrs.get("value") || "";
    },
    set value(val) {
      elementValue = String(val);
      attrs.set("value", String(val));
    },
    get checked() {
      return isChecked || attrs.get("checked") === "true" || attrs.has("checked");
    },
    set checked(val) {
      isChecked = !!val;
      if (val) attrs.set("checked", "true");
      else attrs.delete("checked");
    },
    get hidden() {
      return _hidden || attrs.has("hidden");
    },
    set hidden(val) {
      _hidden = !!val;
      if (val) attrs.set("hidden", "");
      else attrs.delete("hidden");
    },
    setAttribute: (name, val) => {
      attrs.set(name, String(val));
      if (name === "id") elementId = String(val);
      if (name === "value") elementValue = String(val);
      if (name === "checked") isChecked = val === "true" || val === true || val === "";
      if (name === "hidden") _hidden = true;
    },
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    removeAttribute: (name) => {
      attrs.delete(name);
      if (name === "id") elementId = "";
      if (name === "hidden") _hidden = false;
      if (name === "checked") isChecked = false;
    },
    hasAttribute: (name) => attrs.has(name),
    dataset: {},
    style: {},
    classList: {
      _list: new Set(),
      add: function (...names) {
        names.forEach((n) => this._list.add(n));
      },
      remove: function (...names) {
        names.forEach((n) => this._list.delete(n));
      },
      contains: function (name) {
        return this._list.has(name);
      },
      toggle: function (name) {
        if (this._list.has(name)) this._list.delete(name);
        else this._list.add(name);
      }
    },
    get className() {
      return Array.from(this.classList._list).join(" ");
    },
    set className(val) {
      this.classList._list = new Set(String(val).split(/\s+/).filter(Boolean));
    },
    get href() {
      return attrs.get("href") || "";
    },
    set href(val) {
      attrs.set("href", String(val));
    },
    _innerHTML: "",
    get innerHTML() {
      if (children.length > 0) {
        return children
          .map((c) => {
            if (c.tagName === "A") {
              const href = c.getAttribute("href") || c.href || "";
              const cls = c.className ? ` class="${c.className}"` : "";
              return `<a href="${href}"${cls}>${c.textContent || c.innerHTML}</a>`;
            }
            if (c.tagName === "SPAN" || c.tagName === "DIV") {
              const cls = c.className ? ` class="${c.className}"` : "";
              return `<${c.tagName.toLowerCase()}${cls}>${c.textContent || c.innerHTML}</${c.tagName.toLowerCase()}>`;
            }
            return c.innerHTML || c.textContent || "";
          })
          .join("");
      }
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = val;
    },
    _textContent: "",
    get textContent() {
      if (children.length > 0) {
        return children.map((c) => c.textContent).join("");
      }
      return this._textContent;
    },
    set textContent(val) {
      this._textContent = String(val);
      this._innerHTML = String(val);
    },
    parentNode: null,
    children: children,
    appendChild: function (child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    insertBefore: function (newChild, refChild) {
      newChild.parentNode = this;
      const idx = children.indexOf(refChild);
      if (idx !== -1) {
        children.splice(idx, 0, newChild);
      } else {
        children.unshift(newChild);
      }
      return newChild;
    },
    removeChild: function (child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove: function () {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    },
    _listeners: {},
    addEventListener: function (type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    removeEventListener: function (type, fn) {
      const list = this._listeners[type];
      if (list) this._listeners[type] = list.filter((f) => f !== fn);
    },
    dispatchEvent: function (evt) {
      const fns = this._listeners[evt.type] || [];
      fns.forEach((fn) => fn(evt));
      if (this.parentNode && evt.bubbles) {
        this.parentNode.dispatchEvent(evt);
      }
    },
    querySelector: function (sel) {
      const results = this.querySelectorAll(sel);
      if (results.length > 0) return results[0];
      if (this.tagName === "DIALOG" || this.tagName === "ASIDE" || this.id === "yl-cart-drawer") {
        const sub = createMockElement("div");
        if (sel.startsWith("#")) sub.id = sel.substring(1);
        if (sel.startsWith(".")) sub.classList.add(sel.substring(1));
        this.appendChild(sub);
        return sub;
      }
      return null;
    },
    querySelectorAll: function (sel) {
      const found = [];
      function match(node) {
        if (!node) return;
        let isMatch = false;

        if (sel.startsWith("#")) {
          const targetId = sel.substring(1);
          if (node.id === targetId) isMatch = true;
        } else if (sel.startsWith(".")) {
          const targetClass = sel.substring(1);
          if (node.classList && node.classList.contains(targetClass)) isMatch = true;
        } else if (sel.includes('[name="') && sel.includes('"]:checked')) {
          const matchName = sel.match(/\[name="([^"]+)"\]/);
          if (matchName) {
            const nameAttr = node.getAttribute("name");
            if (nameAttr === matchName[1] && node.checked) isMatch = true;
          }
        } else if (sel.includes('[name="')) {
          const matchName = sel.match(/\[name="([^"]+)"\]/);
          if (matchName) {
            const nameAttr = node.getAttribute("name");
            if (nameAttr === matchName[1]) isMatch = true;
          }
        } else if (sel === "button" && node.tagName === "BUTTON") {
          isMatch = true;
        } else if (sel === "a" && node.tagName === "A") {
          isMatch = true;
        }

        if (isMatch) found.push(node);

        if (node.children && node.children.length > 0) {
          for (let i = 0; i < node.children.length; i++) {
            match(node.children[i]);
          }
        }
      }

      for (let i = 0; i < this.children.length; i++) {
        match(this.children[i]);
      }
      return found;
    },
    closest: function (sel) {
      let curr = this;
      while (curr) {
        if (sel.startsWith("#") && curr.id === sel.substring(1)) return curr;
        if (sel.startsWith(".") && curr.classList && curr.classList.contains(sel.substring(1)))
          return curr;
        if (curr.tagName && curr.tagName.toLowerCase() === sel.toLowerCase()) return curr;
        curr = curr.parentNode;
      }
      return null;
    },
    focus: function () {}
  };
  return el;
}

const mockDocument = {
  documentElement: createMockElement("html"),
  body: createMockElement("body"),
  createElement: (tag) => {
    const el = createMockElement(tag);
    if (tag.toLowerCase() === "dialog") {
      el.showModal = () => el.setAttribute("open", "true");
      el.close = () => el.removeAttribute("open");
    }
    return el;
  },
  getElementById: function (id) {
    function findId(node) {
      if (!node) return null;
      if (node.id === id) return node;
      if (node.children) {
        for (let i = 0; i < node.children.length; i++) {
          const f = findId(node.children[i]);
          if (f) return f;
        }
      }
      return null;
    }
    return findId(mockDocument.body) || findId(mockDocument.documentElement);
  },
  querySelector: function (sel) {
    return mockDocument.body.querySelector(sel) || mockDocument.documentElement.querySelector(sel);
  },
  querySelectorAll: function (sel) {
    return mockDocument.body.querySelectorAll(sel);
  },
  addEventListener: () => {},
  readyState: "complete"
};

const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  location: {
    href: "https://yallternative-living.com/shop.html",
    pathname: "/shop.html",
    search: ""
  },
  addEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  YL_CONTENT: JSON.parse(JSON.stringify(contentJson)),
  YL_PRODUCTS: JSON.parse(JSON.stringify(productsJson))
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.navigator = { userAgent: "node" };

const main = require("../assets/js/main.js");
require("../assets/js/cart.js");
const YLCart = mockWindow.YLCart;

console.log("================================================================================");
console.log("EMPIRICAL ADVERSARIAL CHALLENGER SUITE: MILESTONE 2 CLIENT MERCHANDISING");
console.log("================================================================================\n");

/* ========================================================================== */
/* CATEGORY 1: APOTHECARY QUIZ SCORING ENGINE STRESS MATRIX                   */
/* ========================================================================== */
console.log("--- Category 1: Apothecary Quiz Scoring Engine ---");

/* The name in the result card's heading: THE match. The card also lists two
   runner-ups, so "does the HTML mention X" no longer says what was picked. */
function quizMatchName(html) {
  const m = /<h3 class="quiz-rec-name">(?:<a [^>]*>)?([^<]*)/.exec(html);
  return m ? m[1] : null;
}
function quizRunnerNames(html) {
  const out = [];
  const re = /<span class="quiz-runner-name">([^<]*)<\/span>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function resetBody() {
  const drawer = mockDocument.getElementById("yl-cart-drawer");
  while (mockDocument.body.children.length > 0) {
    mockDocument.body.children.pop();
  }
  if (drawer) {
    mockDocument.body.appendChild(drawer);
  }
}

function setupQuizDOM(questions, selectedValues = {}) {
  resetBody();

  const section = createMockElement("section");
  section.id = "apothecary-quiz-section";

  const modal = createMockElement("dialog");
  modal.id = "apothecary-quiz-modal";
  modal.showModal = () => modal.setAttribute("open", "true");
  modal.close = () => modal.removeAttribute("open");

  const openBtn = createMockElement("button");
  openBtn.id = "open-apothecary-quiz-btn";

  const closeBtn = createMockElement("button");
  closeBtn.id = "close-apothecary-quiz-modal";

  const resetBtn = createMockElement("button");
  resetBtn.id = "start-apothecary-quiz-btn";

  const resultsContainer = createMockElement("div");
  resultsContainer.id = "quiz-results-container";

  const submitBtn = createMockElement("button");
  submitBtn.id = "quiz-submit-btn";

  section.appendChild(modal);
  section.appendChild(openBtn);
  section.appendChild(closeBtn);
  section.appendChild(resetBtn);
  section.appendChild(resultsContainer);
  section.appendChild(submitBtn);

  // Build question steps with radio inputs
  if (Array.isArray(questions)) {
    questions.forEach((q, stepIdx) => {
      const stepDiv = createMockElement("div");
      stepDiv.id = "quiz-step-" + (q.step || stepIdx + 1);
      stepDiv.classList.add("quiz-step");

      const param = q.name || "quiz-" + q.id;
      const selectedVal = selectedValues[param] || selectedValues[q.id];

      (q.options || []).forEach((opt) => {
        const radio = createMockElement("input");
        radio.setAttribute("type", "radio");
        radio.setAttribute("name", param);
        radio.value = opt.value;
        /* Only what the scenario answers is checked. This fixture used to
           check the first option of every question it was not told about,
           mirroring the pre-checked radios the page shipped; the page ships
           none now (buildQuizFlowHtml), so neither does this. */
        if (selectedVal && opt.value === selectedVal) {
          radio.checked = true;
        }
        stepDiv.appendChild(radio);
      });

      section.appendChild(stepDiv);
    });
  } else {
    // Fallback static radio names (quiz-vibe, quiz-need, quiz-intent)
    ["quiz-vibe", "quiz-need", "quiz-intent"].forEach((name, stepIdx) => {
      const stepDiv = createMockElement("div");
      stepDiv.id = "quiz-step-" + (stepIdx + 1);
      stepDiv.classList.add("quiz-step");

      const radio = createMockElement("input");
      radio.setAttribute("type", "radio");
      radio.setAttribute("name", name);
      radio.value = selectedValues[name] || "";
      radio.checked = true;
      stepDiv.appendChild(radio);

      section.appendChild(stepDiv);
    });
  }

  mockDocument.body.appendChild(section);
  return { section, resultsContainer, submitBtn, modal, openBtn, closeBtn, resetBtn };
}

// 1.1 Test Scenario 1: Gothic calm / hydration / treat myself
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "gothic-calm",
    "quiz-need": "hydration",
    "quiz-intent": "treat-myself"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(dom.resultsContainer.style.display === "block", "Scenario 1: Results container displayed");
  assert(
    /* "Match", not "Prescription": the quiz used to hand the shopper a
       "prescription" on the same page whose footer says "not medicine", and
       the build already bans that word as a search synonym for exactly that
       reason (audit C, finding M1). */
    dom.resultsContainer.innerHTML.includes("Your Apothecary Match"),
    "Scenario 1: Renders quiz result header"
  );
  /* The Sleep Salve scores 9 (gothic-calm rec 5 + hydration category 4).
     Shimmer Body Oil used to win with 10 only because "Treat Myself" counted
     it twice -- once for naming it, once more for it being featured -- so a
     "Southern Gothic Calm" shopper was sent a citrus shimmer oil. An answer
     now scores an item once (2026-12 audit); this used to accept either,
     and the second name it accepted ("Sweet Dreams Sleep Salve") no longer
     exists in the catalogue. */
  const scenario1Match = quizMatchName(dom.resultsContainer.innerHTML);
  assert(
    scenario1Match !== null &&
      scenario1Match.includes("Sleep Salve") &&
      !scenario1Match.includes("Shimmer Body Oil"),
    "Scenario 1: Recommends top scored product (Sleep Salve, not the double-counted Shimmer Body Oil)",
    "match=" + scenario1Match
  );
  assert(
    dom.resultsContainer.innerHTML.includes(
      "Picked for your answers: Southern Gothic Calm / Hydration &amp; Moisture / Treat Myself."
    ),
    "Scenario 1: Generates contextual rationale with human-readable choices"
  );
  /* Sleep Salve comes in one size, so it adds straight to the cart. (A match
     with a size or scent to choose is scenario 4b.) */
  const recHtml = dom.resultsContainer.innerHTML;
  assert(
    /<button[^>]*class="[^"]*quiz-rec-add yl-add-item"[^>]*data-item-id="sleep-salve"[^>]*>Add to Cart<\/button>/.test(
      recHtml
    ) && !recHtml.includes("quiz-rec-variants"),
    "Scenario 1: a one-size match renders a working Add to Cart and no option picker"
  );
  assert(
    /<a class="quiz-rec-details" href="\/products\/sleep-salve\.html"(?: data-i18n="quiz\.seeFullDetails")?>/.test(
      recHtml
    ),
    "Scenario 1: the result links to the match's full page"
  );
  const scenario1Runners = quizRunnerNames(recHtml);
  assert(
    scenario1Runners.length === 2 && scenario1Runners.indexOf(scenario1Match) === -1,
    "Scenario 1: two runner-ups, neither of them the match itself",
    JSON.stringify(scenario1Runners)
  );
})();

// 1.2 Test Scenario 2: Ritual rest / muscle soak / gift bestie
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "ritual-rest",
    "quiz-need": "muscle-soak",
    "quiz-intent": "gift-bestie"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(dom.resultsContainer.style.display === "block", "Scenario 2: Results container displayed");
  /* One answer, not "any of four": this used to accept the keychain, the gift
     card, the Burnout kit or a coming-soon bath tea, so it could not tell a
     gift from a guess. Ritual Rest names this set and so does Long-Day Soaks
     (it is the one with a soak in it), and a gift answer outweighs both.
     scripts/quiz-outcomes.test.js holds the rules for all 48 combinations. */
  assert(
    /<h3[^>]*>\s*Frost &amp; Flannel Reset\s*<\/h3>/.test(dom.resultsContainer.innerHTML),
    "Scenario 2: Ritual rest + muscle soak + gift bestie recommends the Frost & Flannel Reset set"
  );
  assert(
    dom.resultsContainer.innerHTML.includes(
      "Picked for your answers: Ritual Rest / Long-Day Soaks / Gift for a Bestie."
    ),
    "Scenario 2: Correct rationale formulation"
  );
})();

// 1.3 Test Scenario 3: Hexing energy / apparel / ritual bath
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "hexing-energy",
    "quiz-need": "apparel-lifestyle",
    "quiz-intent": "ritual-bath"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(dom.resultsContainer.style.display === "block", "Scenario 3: Results container displayed");
  assert(
    dom.resultsContainer.innerHTML.includes("Protection Potion Keychain") ||
      dom.resultsContainer.innerHTML.includes("Shimmer Body Oil") ||
      dom.resultsContainer.innerHTML.includes("Lavender Epsom Salt Soak") ||
      dom.resultsContainer.innerHTML.includes("Porch Sweep Cleansing Spray"),
    "Scenario 3: Matches hexing energy + apparel-lifestyle + ritual bath options"
  );
  assert(
    dom.resultsContainer.innerHTML.includes(
      "Picked for your answers: Hexing Energy / Apparel &amp; Accessories / Ritual Bath &amp; Unwind."
    ),
    "Scenario 3: Correct rationale formulation"
  );
})();

// 1.4 Test Scenario 4: Daily soothe / herbal salve / treat myself
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "daily-soothe",
    "quiz-need": "herbal-salve",
    "quiz-intent": "treat-myself"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(dom.resultsContainer.style.display === "block", "Scenario 4: Results container displayed");
  const scenario4Match = quizMatchName(dom.resultsContainer.innerHTML) || "";
  assert(
    scenario4Match.includes("Frankincense") ||
      scenario4Match.includes("Miracle Balm") ||
      scenario4Match.includes("Bug Off"),
    "Scenario 4: Recommends herbal salve for daily soothe + herbal salve + treat myself",
    "match=" + scenario4Match
  );
  assert(
    dom.resultsContainer.innerHTML.includes(
      "Picked for your answers: Everyday Softness / Herbal Salve &amp; Armor / Treat Myself."
    ),
    "Scenario 4: Correct rationale formulation"
  );
})();

// 1.4a A match with a size to choose: picked on the result, never for the shopper
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));
  const frank = productsJson.products.find((p) => p.id === "frankincense-salve");
  const openSizes = ((frank && frank.variants && frank.variants.options) || []).filter(
    (o) => !o.soldOut
  );
  assert(
    openSizes.length > 1,
    "Scenario 4a: the catalogue still sells the Frankincense Salve in more than one size (the subject of this scenario)"
  );

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "daily-soothe",
    "quiz-need": "hydration",
    "quiz-intent": "treat-myself"
  });
  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });
  const html = dom.resultsContainer.innerHTML;
  assert(
    (quizMatchName(html) || "").includes("Frankincense"),
    "Scenario 4a: Everyday Softness + Hydration + Treat Myself matches the Frankincense Salve",
    "match=" + quizMatchName(html)
  );
  const radios = html.match(/<input type="radio" name="quizRecVariant"[^>]*>/g) || [];
  assert(
    radios.length === frank.variants.options.length && radios.every((r) => !/\bchecked\b/.test(r)),
    "Scenario 4a: every size is offered as a pill on the result and none is pre-picked",
    radios.join(" ")
  );
  const addBtn = (html.match(/<button[^>]*class="[^"]*quiz-rec-add[^"]*"[^>]*>/) || [""])[0];
  assert(
    addBtn !== "" &&
      !/\byl-add-item\b/.test(addBtn) &&
      !addBtn.includes("data-item-custom1-value") &&
      addBtn.includes('data-item-custom1-name="Size"'),
    "Scenario 4a: Add to Cart is inert until a size is picked (no silent first size in the cart)",
    addBtn
  );
  assert(
    !html.includes("tpl.chooseOptionsAdd"),
    "Scenario 4a: the shopper is no longer sent to the product page to choose"
  );
})();

// 1.4b One answer scores an item once; a tie goes to the purpose (2026-12 audit)
(() => {
  /* "Gift for a Bestie" listed the keychain and the gift card by id AND
     matchBundles hard-wired both of them in again, so each scored 8 where a
     gift set scored 4, and the keychain (which also matches "Apparel &
     Accessories") took every gift answer it could. With one score per
     answer, a Southern Gothic Calm + Hydration shopper buying a gift sees
     the Backwoods Burnout Recovery Kit (gothic pick + a gift set, 9) rather
     than a lone Sleep Salve that only tied it on catalogue order. */
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));
  const set = productsJson.bundles.find((b) => b.id === "night-ritual-set");
  assert(Boolean(set && set.name), "Scenario 4b: the night ritual set exists (subject present)");
  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "gothic-calm",
    "quiz-need": "hydration",
    "quiz-intent": "gift-bestie"
  });
  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });
  assert(
    Boolean(set) && dom.resultsContainer.innerHTML.includes(set.name),
    "Scenario 4b: a gift answer breaks a tie toward the gift set, not the single salve"
  );

  /* Everyday Softness + Long-Day Soaks + Gift: nothing in the keychain fits
     the first two answers. It won here on 8 points from the gift answer
     alone (counted twice) over the Frankincense salve's 5. */
  const dom2 = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "daily-soothe",
    "quiz-need": "muscle-soak",
    "quiz-intent": "gift-bestie"
  });
  main.initApothecaryQuiz();
  dom2.section.dispatchEvent({ type: "click", target: dom2.submitBtn, bubbles: true });
  assert(
    !dom2.resultsContainer.innerHTML.includes("Protection Potion Keychain"),
    "Scenario 4b: the keychain no longer wins a gift answer it only matched by being counted twice"
  );
})();

// 1.5 Adversarial Test: Out-of-Stock / Coming Soon Penalty (-20)
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  const testProducts = JSON.parse(JSON.stringify(productsJson));

  // In Scenario 1, top products were shimmer-oil (10) and sleep-salve (9).
  // Set shimmer-oil and sleep-salve to stock: 0
  const shimmerOil = testProducts.products.find((p) => p.id === "shimmer-oil");
  const sleepSalve = testProducts.products.find((p) => p.id === "sleep-salve");
  if (shimmerOil) shimmerOil.stock = 0;
  if (sleepSalve) sleepSalve.stock = 0;

  mockWindow.YL_PRODUCTS = testProducts;

  const dom = setupQuizDOM(contentJson.quiz.questions, {
    "quiz-vibe": "gothic-calm",
    "quiz-need": "hydration",
    "quiz-intent": "treat-myself"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(
    !dom.resultsContainer.innerHTML.includes("Shimmer Body Oil") &&
      !dom.resultsContainer.innerHTML.includes("Sleep Salve"),
    "Penalty Test (OOS): OOS products with stock: 0 are penalized by -20 and bypassed"
  );
  assert(
    dom.resultsContainer.innerHTML.includes("Frankincense") ||
      dom.resultsContainer.innerHTML.includes("Beard Salve") ||
      dom.resultsContainer.innerHTML.includes("Lavender"),
    "Penalty Test (OOS): In-stock runner-up selected as top recommendation"
  );

  // Set comingSoon: true on the runner up
  const frankincense = testProducts.products.find((p) => p.id === "frankincense-salve");
  if (frankincense) {
    frankincense.comingSoon = true;
  }
  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(
    !dom.resultsContainer.innerHTML.includes("Frankincense"),
    "Penalty Test (comingSoon): Coming Soon product is penalized by -20 and bypassed"
  );
})();

// 1.6 Fallback Behavior: window.YL_CONTENT.quiz is null or undefined
(() => {
  mockWindow.YL_CONTENT = {
    site: {
      enableLoyaltyPoints: true,
      loyaltyBadgeEmoji: "✨",
      loyaltyPointsPerDollar: 1,
      loyaltyPointsName: "Alt-Points"
    }
  };
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  // Test with quiz: null
  let dom = setupQuizDOM(null, {
    "quiz-vibe": "gothic-calm",
    "quiz-need": "hydration",
    "quiz-intent": "treat-myself"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(
    dom.resultsContainer.style.display === "block",
    "Fallback (quiz: null): Results container displayed"
  );
  assert(
    dom.resultsContainer.innerHTML.includes("Sleep Salve") ||
      dom.resultsContainer.innerHTML.includes("Lavender") ||
      dom.resultsContainer.innerHTML.includes("Bath Tea"),
    "Fallback (quiz: null): Hardcoded rule fallback recommends gothic-calm item"
  );

  // Test with YL_CONTENT undefined entirely
  mockWindow.YL_CONTENT = null;
  dom = setupQuizDOM(null, {
    "quiz-vibe": "ritual-rest",
    "quiz-need": "muscle-soak",
    "quiz-intent": "gift-bestie"
  });

  main.initApothecaryQuiz();
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

  assert(
    dom.resultsContainer.style.display === "block",
    "Fallback (YL_CONTENT: null): Does not crash and computes recommendation"
  );
})();

// 1.7 Combinatorial Matrix Fuzz: All 48 Combinations of Vibe x Need x Intent
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const vibes = ["gothic-calm", "ritual-rest", "hexing-energy", "daily-soothe"];
  const needs = ["hydration", "muscle-soak", "herbal-salve", "apparel-lifestyle"];
  const intents = ["treat-myself", "gift-bestie", "ritual-bath"];

  let combinationsTested = 0;
  let allValid = true;
  const failures = [];

  vibes.forEach((vibe) => {
    needs.forEach((need) => {
      intents.forEach((intent) => {
        const dom = setupQuizDOM(contentJson.quiz.questions, {
          "quiz-vibe": vibe,
          "quiz-need": need,
          "quiz-intent": intent
        });

        main.initApothecaryQuiz();
        dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });

        const html = dom.resultsContainer.innerHTML;
        const hasCard = html.includes("quiz-recommended-card");
        /* Exactly one way to act on the match: add it (armed, or waiting on
           a size / scent / blend picked from the pills beside it), choose a
           gift card amount, or choose a gift set's options. */
        const addBtn = (html.match(/<button[^>]*class="[^"]*quiz-rec-add[^"]*"[^>]*>/) || [""])[0];
        const armed = /\byl-add-item\b/.test(addBtn);
        const hasPills = html.includes('name="quizRecVariant"');
        const ctas = [
          addBtn !== "" && html.includes(">Add to Cart</button>") && armed !== hasPills,
          html.includes("Choose Gift Card Amount"),
          html.includes("Choose Options &amp; Add ($")
        ].filter(Boolean).length;
        const hasPriceAndPage =
          /<p class="quiz-rec-price">[^<]*(?:<span[^>]*>)?(?:From )?\$\d/.test(html) &&
          html.includes('<a class="quiz-rec-details" href="/');

        if (!hasCard || ctas !== 1 || !hasPriceAndPage) {
          allValid = false;
          failures.push([vibe, need, intent].join("/"));
        }
        combinationsTested++;
      });
    });
  });

  assert(
    combinationsTested === 48 && allValid,
    `Combinatorial Matrix: Successfully scored and rendered all ${combinationsTested} combinations without error`,
    failures.join(", ")
  );
})();

// 1.8 Step Navigation and Reset Button Wiring
(() => {
  mockWindow.YL_CONTENT = JSON.parse(JSON.stringify(contentJson));
  mockWindow.YL_PRODUCTS = JSON.parse(JSON.stringify(productsJson));

  const dom = setupQuizDOM(contentJson.quiz.questions, { "quiz-vibe": "gothic-calm" });

  const nextBtn = createMockElement("button");
  nextBtn.className = "quiz-next-step";
  nextBtn.setAttribute("data-next", "2");
  dom.section.appendChild(nextBtn);

  const prevBtn = createMockElement("button");
  prevBtn.className = "quiz-prev-step";
  prevBtn.setAttribute("data-prev", "1");
  dom.section.appendChild(prevBtn);

  main.initApothecaryQuiz();

  // Test Next Step
  dom.section.dispatchEvent({ type: "click", target: nextBtn, bubbles: true });
  const step2 = mockDocument.getElementById("quiz-step-2");
  assert(
    step2 && step2.style.display === "block",
    "Quiz Step Nav: Next button transitions to Step 2"
  );

  // Test Prev Step
  dom.section.dispatchEvent({ type: "click", target: prevBtn, bubbles: true });
  const step1 = mockDocument.getElementById("quiz-step-1");
  assert(
    step1 && step1.style.display === "block",
    "Quiz Step Nav: Prev button transitions back to Step 1"
  );

  /* Only the first question is answered so far. Find My Match is hidden on
     the page until its question has an answer; a scripted click on it must
     not produce a match out of answers nobody gave (the first option of
     every question used to ship pre-checked, so it always did). */
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });
  assert(
    dom.resultsContainer.style.display !== "block" && dom.resultsContainer.innerHTML === "",
    "Quiz Guard: no match is rendered while a question is unanswered"
  );
  assert(
    step2 && step2.style.display === "block" && step1.style.display === "none",
    "Quiz Guard: the first unanswered question (2) is shown instead"
  );

  /* Next, from inside a question nobody answered, goes nowhere. */
  const innerNext = createMockElement("button");
  innerNext.className = "quiz-next-step";
  innerNext.setAttribute("data-next", "3");
  step2.appendChild(innerNext);
  dom.section.dispatchEvent({ type: "click", target: innerNext, bubbles: true });
  const step3 = mockDocument.getElementById("quiz-step-3");
  assert(
    step3 && step3.style.display !== "block" && step2.style.display === "block",
    "Quiz Guard: Next does not leave a question with no answer"
  );

  // Answer the other two, as a shopper would, then ask for the match.
  ["quiz-need", "quiz-intent"].forEach((name) => {
    const first = dom.section.querySelectorAll('[name="' + name + '"]')[0];
    assert(!!first, "Quiz fixture has a radio for " + name + " (absent = failure)");
    if (first) first.checked = true;
  });
  dom.section.dispatchEvent({ type: "click", target: innerNext, bubbles: true });
  assert(
    step3 && step3.style.display === "block",
    "Quiz Step Nav: Next moves on once the question is answered"
  );

  // Test Retake / Reset Button
  dom.section.dispatchEvent({ type: "click", target: dom.submitBtn, bubbles: true });
  assert(dom.resultsContainer.style.display === "block", "Quiz Results shown before reset");
  assert(
    dom.resetBtn.hidden === true,
    "Quiz Reset: hidden on the result (Take Quiz Again is there)"
  );

  dom.resetBtn.dispatchEvent({ type: "click", target: dom.resetBtn, bubbles: true });
  assert(
    dom.resultsContainer.style.display === "none",
    "Quiz Reset: start-apothecary-quiz-btn resets quiz and hides results"
  );
})();

/* ========================================================================== */
/* CATEGORY 2: ANNOUNCEMENT BAR CONFIGURATIONS & THEMES                       */
/* ========================================================================== */
console.log("\n--- Category 2: Announcement Bar Configurations & Themes ---");

function setupAnnouncementDOM(hasCountdownTicker = false) {
  resetBody();
  if (hasCountdownTicker) {
    const ticker = createMockElement("div");
    ticker.id = "yl-countdown-ticker";
    mockDocument.body.appendChild(ticker);
  }
}

// 2.1 announcement.enabled: false
(() => {
  setupAnnouncementDOM(false);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: false,
        text: "Special Promo",
        link: "shop.html",
        accent: "whiskey"
      }
    }
  };
  mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 40 } };

  main.announcementBar();

  const bar = mockDocument.body.querySelector(".announcement-bar");
  assert(bar === null, "announcementBar: enabled: false renders nothing");
})();

// 2.2 announcement.text empty -> fallback to freeShippingThreshold
(() => {
  setupAnnouncementDOM(false);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: true,
        text: "",
        link: "",
        accent: "default"
      }
    }
  };
  mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 40 } };

  main.announcementBar();

  const bar = mockDocument.body.querySelector(".announcement-bar");
  assert(bar !== null, "announcementBar: renders fallback when text is empty");
  assert(
    /* "of $40 or more", not "over $40": the Worker waives shipping at
       >= the threshold, so an exactly-$40.00 cart ships free and the old
       wording left that case undefined in the prose (audit C, L11). */
    bar.textContent.includes("Free shipping on orders of $40 or more"),
    "announcementBar: renders free shipping message with threshold value"
  );
  assert(
    bar.getAttribute("role") === "region" || bar.getAttribute("role") === "status",
    "announcementBar: has role='region' or 'status'"
  );
})();

// 2.3 announcement.text empty and freeShippingThreshold missing or 0 -> renders nothing
(() => {
  setupAnnouncementDOM(false);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: true,
        text: "   ",
        link: ""
      }
    }
  };
  mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 0 } };

  main.announcementBar();

  const bar = mockDocument.body.querySelector(".announcement-bar");
  assert(bar === null, "announcementBar: whitespace text + 0 threshold renders nothing");
})();

// 2.4 announcement.link provided vs empty
(() => {
  // With Link
  setupAnnouncementDOM(false);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: true,
        text: "Limited Release Drop",
        link: "shop.html?category=salves",
        accent: "moss"
      }
    }
  };
  main.announcementBar();

  let bar = mockDocument.body.querySelector(".announcement-bar");
  assert(bar !== null, "announcementBar: standalone bar created");
  const linkEl = bar.querySelector("a");
  assert(linkEl !== null, "announcementBar (with link): text wrapped in <a> tag");
  assert(
    /* announcementBar() makes site-relative links root-absolute so the bar
       works from /products/ pages too */
    linkEl.getAttribute("href") === "/shop.html?category=salves",
    "announcementBar (with link): href matches config"
  );
  assert(
    linkEl.textContent === "Limited Release Drop",
    "announcementBar (with link): link text matches message"
  );

  // Without Link
  setupAnnouncementDOM(false);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: true,
        text: "In-Store Pop-Up Today",
        link: "",
        accent: "default"
      }
    }
  };
  main.announcementBar();

  bar = mockDocument.body.querySelector(".announcement-bar");
  assert(
    bar.querySelector("a") === null,
    "announcementBar (no link): renders plaintext without <a>"
  );
  assert(
    bar.textContent === "In-Store Pop-Up Today",
    "announcementBar (no link): text content matches message"
  );
})();

// 2.5 Accent themes (whiskey, moss, lavender, rust, default)
(() => {
  const accents = [
    { accent: "whiskey", expectedClass: "announcement-accent-whiskey" },
    { accent: "moss", expectedClass: "announcement-accent-moss" },
    { accent: "lavender", expectedClass: "announcement-accent-lavender" },
    { accent: "rust", expectedClass: "announcement-accent-rust" },
    { accent: "default", expectedClass: null }
  ];

  accents.forEach((tc) => {
    setupAnnouncementDOM(false);
    mockWindow.YL_CONTENT = {
      site: {
        announcement: {
          enabled: true,
          text: `Accent test ${tc.accent}`,
          link: "",
          accent: tc.accent
        }
      }
    };
    main.announcementBar();

    const bar = mockDocument.body.querySelector(".announcement-bar");
    if (tc.expectedClass) {
      assert(
        bar.classList.contains(tc.expectedClass),
        `announcementBar: accent '${tc.accent}' adds class .${tc.expectedClass}`
      );
    } else {
      assert(
        !bar.className.includes("announcement-accent-"),
        `announcementBar: accent 'default' does not add extra accent class`
      );
    }
  });
})();

// 2.6 Integration with #yl-countdown-ticker
(() => {
  setupAnnouncementDOM(true);
  mockWindow.YL_CONTENT = {
    site: {
      announcement: {
        enabled: true,
        text: "Special Flash Sale",
        link: "shop.html",
        accent: "lavender"
      }
    }
  };

  main.announcementBar();

  const ticker = mockDocument.getElementById("yl-countdown-ticker");
  assert(ticker !== null, "Countdown ticker DOM preserved");
  assert(
    ticker.classList.contains("announcement-accent-lavender"),
    "Countdown ticker adopts announcement accent class"
  );

  const seg = ticker.querySelector(".announcement-segment");
  assert(seg !== null, "Countdown ticker contains .announcement-segment child");
  const linkInSeg = seg.querySelector("a");
  assert(
    linkInSeg !== null && linkInSeg.href === "/shop.html",
    "Segment contains linked announcement text (root-absolutized by rootAbsLink)"
  );
  assert(
    ticker.querySelector(".announcement-sep") !== null,
    "Countdown ticker includes visual separator span"
  );
})();

/* ========================================================================== */
/* CATEGORY 3: CART DRAWER SEASONAL NOTICE                                    */
/* ========================================================================== */
console.log("\n--- Category 3: Cart Drawer Seasonal Notice ---");

function setupCartDOM() {
  resetBody();
  YLCart.init();
}

// 3.1 Seasonal Notice Enabled with Link
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: true,
        showInCart: true,
        text: "🌿 Spring Hiatus: Orders ship soon.",
        link: "events.html"
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl !== null, "Seasonal notice element exists in cart drawer");
  assert(
    noticeEl.style.display === "block",
    "Seasonal notice is displayed when enabled and showInCart: true"
  );
  assert(
    noticeEl.innerHTML.includes("yl-cart-seasonal-link"),
    "Seasonal notice with link wraps text in .yl-cart-seasonal-link"
  );
  assert(
    noticeEl.innerHTML.includes('href="/events.html"'),
    "Seasonal notice href points to /events.html"
  );
  assert(
    noticeEl.innerHTML.includes("Spring Hiatus: Orders ship soon"),
    "Seasonal notice text rendered"
  );
})();

// 3.2 Seasonal Notice Enabled without Link
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: true,
        showInCart: true,
        text: "Winter Holiday Market Break",
        link: ""
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl.style.display === "block", "Seasonal notice without link is displayed");
  assert(
    !noticeEl.innerHTML.includes("<a "),
    "Seasonal notice without link does not render <a> tag"
  );
  assert(
    noticeEl.innerHTML.includes("Winter Holiday Market Break"),
    "Seasonal notice plaintext rendered"
  );
})();

// 3.3 Seasonal Notice Disabled
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: false,
        showInCart: true,
        text: "Hidden notice",
        link: "events.html"
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl.style.display === "none", "Seasonal notice hidden when enabled: false");
  assert(noticeEl.innerHTML === "", "Seasonal notice content emptied when disabled");
})();

// 3.4 Seasonal Notice showInCart: false
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: true,
        showInCart: false,
        text: "Header only notice",
        link: "events.html"
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl.style.display === "none", "Seasonal notice hidden when showInCart: false");
})();

// 3.5 Seasonal Notice text empty or whitespace
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: true,
        showInCart: true,
        text: "",
        link: "events.html"
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl.style.display === "none", "Seasonal notice hidden when text is empty");
})();

// 3.6 Seasonal Notice Null / Undefined Config
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = { site: {} };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(noticeEl.style.display === "none", "Seasonal notice hidden when config is missing");
})();

// 3.7 Seasonal Notice XSS Sanitization
(() => {
  setupCartDOM();
  mockWindow.YL_CONTENT = {
    site: {
      seasonalNotice: {
        enabled: true,
        showInCart: true,
        text: '<script>alert("XSS")</script> & "Dangerous"',
        link: 'events.html?a="><script>alert(1)</script>'
      }
    }
  };

  YLCart.render();

  const noticeEl = mockDocument.getElementById("yl-cart-seasonal-notice");
  assert(
    !noticeEl.innerHTML.includes("<script>"),
    "Seasonal notice HTML escapes raw <script> tag in text"
  );
  assert(
    noticeEl.innerHTML.includes("&lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;") ||
      noticeEl.innerHTML.includes("&lt;script&gt;"),
    "Seasonal notice text properly encoded"
  );
})();

/* ========================================================================== */
/* CATEGORY 4: MODAL RITUAL DEFAULTS FALLBACK                                 */
/* ========================================================================== */
console.log("\n--- Category 4: Modal Ritual Defaults Fallback ---");

(() => {
  mockWindow.YL_CONTENT = {
    site: {
      ritualDefaults: {
        title: "Botanical Pairing",
        subtitle: "Pair this item with complementary botanicals crafted to work together."
      }
    }
  };

  const testProductWithoutRitualTitle = {
    id: "test-salve",
    name: "Test Healing Salve",
    price: 15,
    category: "salves",
    pairsWith: ["lavender-soak"]
  };

  const testMap = new Map([
    ["lavender-soak", { id: "lavender-soak", name: "Lavender Bath Soak", price: 16, stock: 5 }]
  ]);

  const html = main.renderModalRitualHtml(testProductWithoutRitualTitle, testMap);
  assert(
    html.includes("Complete the Ritual: Botanical Pairing"),
    "renderModalRitualHtml uses ritualDefaults.title when ritualTitle is omitted"
  );
  assert(
    html.includes("Pair this item with complementary botanicals crafted to work together."),
    "renderModalRitualHtml includes ritualDefaults.subtitle"
  );

  // Test when ritualDefaults is missing entirely
  mockWindow.YL_CONTENT = { site: {} };
  const fallbackHtml = main.renderModalRitualHtml(testProductWithoutRitualTitle, testMap);
  assert(
    fallbackHtml.includes("Complete the Ritual: Botanical Pairing"),
    "renderModalRitualHtml uses hardcoded default 'Botanical Pairing' when ritualDefaults is undefined"
  );
})();

console.log("\n================================================================================");
console.log(`Empirical Adversarial Challenger Suite: ${passed} passed, ${failed} failed.`);
console.log("================================================================================");

process.exit(failed ? 1 : 0);

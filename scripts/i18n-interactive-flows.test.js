#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Localization regression tests for the six interactive storefront flows:
 *   1. Apothecary Quiz results (data-i18n + live onLang refresh preserving match & variant)
 *   2. Custom Box sold-out preselection alert (data-i18n-tpl + data-i18n-vars + protected name)
 *   3. Express Checkout shipping, tax, payment confirmation, and generic fallback errors
 *   4. Promo banner dismissal screen-reader announcement
 *   5. Order Status partial refund notice rendered as a separate keyed DOM node (no innerHTML)
 *   6. Review form unconnected + request-failure fallbacks, and thank-you.html pickup iCal link
 *
 * Run: node scripts/i18n-interactive-flows.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const enLocale = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
);
const esLocale = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
);

function makeTranslator(getLang) {
  return function tr(key, vars, fallback) {
    const lang = getLang();
    const dict = lang === "es" ? esLocale.phrases : enLocale.phrases;
    let out = dict && dict[key];
    if (!out) return fallback !== undefined ? fallback : key;
    if (vars && typeof vars === "object") {
      Object.keys(vars).forEach((k) => {
        out = out.split("{" + k + "}").join(String(vars[k]));
      });
    }
    return out;
  };
}

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log("  [PASS] " + name);
  } catch (err) {
    failed++;
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  [PASS] " + name);
  } catch (err) {
    failed++;
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
  }
}

function makeEl(tag) {
  const attrs = new Map();
  const listeners = {};
  const classes = new Set();
  const children = [];
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    nodeType: 1,
    attributes: attrs,
    children,
    style: {},
    hidden: false,
    disabled: false,
    inert: false,
    checked: false,
    value: "",
    id: "",
    parentNode: null,
    _text: "",
    _html: "",
    get className() {
      return [...classes].join(" ");
    },
    set className(v) {
      classes.clear();
      String(v || "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    },
    classList: {
      add: (...xs) => xs.forEach((c) => classes.add(c)),
      remove: (...xs) => xs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        if (f === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (f) classes.add(c);
        else classes.delete(c);
      }
    },
    setAttribute(k, v) {
      if (k === "class") this.className = v;
      if (k === "id") this.id = String(v);
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      if (k === "class") return this.className;
      if (k === "id") return this.id || attrs.get("id") || null;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    get textContent() {
      if (children.length) return children.map((c) => c.textContent).join("");
      return this._text;
    },
    set textContent(v) {
      children.length = 0;
      this._text = String(v == null ? "" : v);
    },
    get innerHTML() {
      return this._html;
    },
    set innerHTML(v) {
      this._html = String(v == null ? "" : v);
    },
    appendChild(child) {
      if (child) {
        child.parentNode = this;
        children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    },
    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === "function") {
        this.parentNode.removeChild(this);
      }
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(evt) {
      const fns = listeners[evt.type] || [];
      fns.forEach((fn) => fn(evt));
    },
    focus() {},
    closest() {
      return null;
    },
    matches() {
      return false;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (!n || n.nodeType !== 1) return false;
        if (sel === "[data-i18n]") return n.hasAttribute("data-i18n");
        if (sel.startsWith(".")) return n.classList.contains(sel.slice(1));
        if (sel.startsWith("#")) return n.id === sel.slice(1);
        return n.tagName.toLowerCase() === sel.toLowerCase();
      };
      (function walk(node) {
        (node.children || []).forEach((c) => {
          if (match(c)) out.push(c);
          walk(c);
        });
      })(this);
      return out;
    }
  };
  return el;
}

/**
 * Parses data-i18n elements from an HTML string into child nodes on `container`
 * so live onLang updates can be exercised without a full browser DOM.
 */
function hydrateDataI18nChildren(container, html) {
  container.children.length = 0;
  const re =
    /<(span|a|button|h4|p)\b([^>]*)\bdata-i18n(?:-tpl)?="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const [, tag, before, key, after, inner] = m;
    const allAttrs = before + " " + after;
    const node = makeEl(tag);
    if (/\bdata-i18n-tpl=/.test(m[0])) node.setAttribute("data-i18n-tpl", key);
    else node.setAttribute("data-i18n", key);
    const clsM = /class="([^"]+)"/.exec(allAttrs);
    if (clsM) node.className = clsM[1];
    const idM = /id="([^"]+)"/.exec(allAttrs);
    if (idM) node.id = idM[1];
    const varsM = /data-i18n-vars="([^"]+)"/.exec(allAttrs);
    if (varsM) {
      node.setAttribute("data-i18n-vars", varsM[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    }
    node.textContent = inner.replace(/<[^>]+>/g, "");
    container.appendChild(node);
  }
}

async function run() {
  console.log("Interactive Flows Localization Regression Tests\n");

  // 1. Dictionary parity
  check("All required EN and ES locale keys exist and Spanish entries are translated", () => {
    const mustDiffer = [
      "quiz.resultsTitle",
      "quiz.chooseGiftCardAmount",
      "shop.addToCart",
      "quiz.seeFullDetails",
      "quiz.alsoGoodFit",
      "quiz.retake",
      "tpl.boxSoldOut",
      "cart.err_express_checkout_failed",
      "cart.err_express_shipping_failed",
      "cart.err_express_tax_updated",
      "cart.err_express_payment_unconfirmed",
      "promo.bannerDismissed",
      "status.partialRefund",
      "reviews.unconnectedFallback",
      "reviews.sendErrorFallback"
    ];
    mustDiffer.forEach((k) => {
      assert.strictEqual(typeof enLocale.phrases[k], "string", "en.json missing " + k);
      assert.strictEqual(typeof esLocale.phrases[k], "string", "es.json missing " + k);
      assert.notStrictEqual(esLocale.phrases[k].trim(), "", "es.json empty for " + k);
      assert.notStrictEqual(
        esLocale.phrases[k],
        enLocale.phrases[k],
        "es.json left untranslated for " + k
      );
    });
    assert.strictEqual(
      enLocale.phrases["events.icalAppleCalendar"],
      "iCal / Apple Calendar (.ics)",
      "events.icalAppleCalendar matches expected text"
    );
  });

  // 2. Apothecary Quiz + Custom Box in shop-tools.js
  check(
    "Apothecary Quiz renders all 6 result keys with data-i18n and updates live on onLang without losing match or variant",
    () => {
      let lang = "es";
      const tr = makeTranslator(() => lang);
      const langListeners = [];
      const attrEsc = (s) =>
        String(s == null ? "" : s)
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");

      const quizSection = makeEl("section");
      const results = makeEl("div");
      results.id = "quiz-results-container";
      const origSetHtml = Object.getOwnPropertyDescriptor(results, "innerHTML").set;
      Object.defineProperty(results, "innerHTML", {
        get() {
          return this._html;
        },
        set(v) {
          origSetHtml.call(this, v);
          hydrateDataI18nChildren(this, v);
        }
      });

      const radio = makeEl("input");
      radio.value = "gothic-calm";
      radio.checked = true;
      quizSection.querySelector = (sel) => {
        if (sel.includes(":checked")) return radio;
        return null;
      };
      quizSection.querySelectorAll = () => [];

      const byIdMap = {
        "apothecary-quiz-section": quizSection,
        "quiz-results-container": results
      };

      const prevDoc = global.document;
      const prevWin = global.window;
      global.document = {
        getElementById: (id) => byIdMap[id] || null,
        activeElement: null
      };
      global.window = {
        YL_CONTENT: {
          quiz: {
            questions: [
              {
                id: "vibe",
                options: [
                  {
                    value: "gothic-calm",
                    label: "Gothic Calm",
                    products: ["sleep-salve", "lavender-soak"],
                    categories: ["salves", "soaks"]
                  }
                ]
              }
            ]
          }
        },
        YL_PRODUCTS: {
          products: [
            {
              id: "sleep-salve",
              name: "Sleep Salve",
              price: 18,
              blurb: "Calm balm",
              category: "salves",
              featured: true,
              variants: {
                name: "Size",
                options: [
                  { label: "2 oz", priceDelta: 0 },
                  { label: "4 oz", priceDelta: 10 }
                ]
              }
            },
            {
              id: "lavender-soak",
              name: "Lavender Soak",
              price: 16,
              blurb: "Bath soak",
              category: "soaks"
            }
          ],
          bundles: []
        }
      };

      try {
        const makeShopTools = require("../assets/js/shop-tools.js");
        const tools = makeShopTools({
          attrEsc,
          cssAttrEsc: (s) => String(s),
          i18nVarsAttr: (v) => attrEsc(JSON.stringify(v)),
          i18nTplAttr: (k, v) =>
            ' data-i18n-tpl="' +
            k +
            '"' +
            (v ? ' data-i18n-vars="' + attrEsc(JSON.stringify(v)) + '"' : ""),
          i18nTr: tr,
          variantAttrs: () => ' data-item-custom1-name="Size"',
          onLang: (fn) => langListeners.push(fn),
          formatMoney: (n) => "$" + Number(n).toFixed(2).replace(/\.00$/, ""),
          pictureHTML: () => "<img />",
          wireReveal: () => {},
          rootAbsLink: (u) => "/" + u,
          pricePrefixFrom: () => null,
          priceFromHTML: (n) => "From $" + n,
          getProductMap: () => new Map(global.window.YL_PRODUCTS.products.map((p) => [p.id, p])),
          bundlePriceFor: () => 0,
          getLoyaltyConfig: () => ({ enabled: false }),
          loyaltyPointsForPrice: () => 0,
          quizParamName: (q) => "quiz-" + q.id,
          onStockChange: () => {}
        });

        tools.initApothecaryQuiz();
        assert.strictEqual(
          langListeners.length,
          1,
          "initApothecaryQuiz registers an onLang listener"
        );

        // Trigger #quiz-submit-btn click
        quizSection.dispatchEvent({
          type: "click",
          target: { closest: (sel) => (sel === "#quiz-submit-btn" ? {} : null) }
        });

        assert.strictEqual(results.style.display, "block", "quiz results became visible");
        const keyed = new Map(
          results.querySelectorAll("[data-i18n]").map((n) => [n.getAttribute("data-i18n"), n])
        );
        for (const k of [
          "quiz.resultsTitle",
          "shop.addToCart",
          "quiz.seeFullDetails",
          "quiz.alsoGoodFit",
          "quiz.retake"
        ]) {
          assert.ok(keyed.has(k), "rendered result includes data-i18n=" + k);
          assert.strictEqual(
            keyed.get(k).textContent,
            esLocale.phrases[k],
            "Spanish initial render for " + k
          );
        }

        // Simulate selecting a variant on the open result
        const addBtn = keyed.get("shop.addToCart");
        addBtn.setAttribute("data-item-custom1-value", "4 oz");
        addBtn.classList.add("yl-add-item");

        // Switch live to English
        lang = "en";
        langListeners.forEach((fn) => fn());
        for (const k of [
          "quiz.resultsTitle",
          "shop.addToCart",
          "quiz.seeFullDetails",
          "quiz.alsoGoodFit",
          "quiz.retake"
        ]) {
          assert.strictEqual(
            keyed.get(k).textContent,
            enLocale.phrases[k],
            "live switch to EN for " + k
          );
        }
        assert.strictEqual(
          addBtn.getAttribute("data-item-custom1-value"),
          "4 oz",
          "selected variant is preserved across language switch"
        );
        assert.ok(
          addBtn.classList.contains("yl-add-item"),
          "add button state preserved across language switch"
        );

        // Switch live back to Spanish
        lang = "es";
        langListeners.forEach((fn) => fn());
        assert.strictEqual(
          keyed.get("quiz.resultsTitle").textContent,
          esLocale.phrases["quiz.resultsTitle"],
          "live switch back to ES updates resultsTitle"
        );

        // Also check gift card CTA carries quiz.chooseGiftCardAmount
        global.window.YL_PRODUCTS.products = [
          { id: "yallternative-gift-card", name: "Gift Card", price: 25, category: "gifts" }
        ];
        quizSection.dispatchEvent({
          type: "click",
          target: { closest: (sel) => (sel === "#quiz-submit-btn" ? {} : null) }
        });
        assert.ok(
          results.innerHTML.includes('data-i18n="quiz.chooseGiftCardAmount"'),
          "gift card match carries data-i18n=quiz.chooseGiftCardAmount"
        );
        assert.ok(
          results.innerHTML.includes(esLocale.phrases["quiz.chooseGiftCardAmount"]),
          "gift card CTA renders in Spanish"
        );
      } finally {
        global.document = prevDoc;
        global.window = prevWin;
      }
    }
  );

  check(
    "Custom Box sold-out preselection alert uses tpl.boxSoldOut with protected product name and updates on language switch",
    () => {
      let lang = "es";
      const tr = makeTranslator(() => lang);
      const langListeners = [];
      const attrEsc = (s) =>
        String(s == null ? "" : s)
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");

      const section = makeEl("section");
      const card = makeEl("div");
      const origSetHtml = Object.getOwnPropertyDescriptor(card, "innerHTML").set;
      Object.defineProperty(card, "innerHTML", {
        get() {
          return this._html;
        },
        set(v) {
          origSetHtml.call(this, v);
          hydrateDataI18nChildren(this, v);
        }
      });

      const prevDoc = global.document;
      const prevWin = global.window;
      global.document = {
        getElementById: (id) =>
          id === "custom-box-section" ? section : id === "customBoxCard" ? card : null,
        activeElement: null
      };
      global.window = {
        location: { search: "?box=sleep-salve", hash: "" },
        YL_CONTENT: { site: { enableCustomBoxBuilder: true } },
        YL_PRODUCTS: {
          shop: { customBox: { minItems: 3, maxItems: 5, discountPercent: 10 } },
          products: [
            {
              id: "sleep-salve",
              name: "Y'all Sleep Salve",
              price: 18,
              stock: 0,
              category: "salves"
            },
            { id: "p1", name: "Item 1", price: 10, stock: 5, category: "salves" },
            { id: "p2", name: "Item 2", price: 12, stock: 5, category: "salves" },
            { id: "p3", name: "Item 3", price: 14, stock: 5, category: "salves" }
          ]
        }
      };

      try {
        const makeShopTools = require("../assets/js/shop-tools.js");
        const tools = makeShopTools({
          attrEsc,
          cssAttrEsc: (s) => String(s),
          i18nVarsAttr: (v) => attrEsc(JSON.stringify(v)),
          i18nTplAttr: (k, v) =>
            ' data-i18n-tpl="' +
            k +
            '"' +
            (v ? ' data-i18n-vars="' + attrEsc(JSON.stringify(v)) + '"' : ""),
          i18nTr: tr,
          variantAttrs: () => "",
          onLang: (fn) => langListeners.push(fn),
          formatMoney: (n) => "$" + n,
          pictureHTML: () => "",
          wireReveal: () => {},
          rootAbsLink: (u) => "/" + u,
          pricePrefixFrom: () => null,
          priceFromHTML: (n) => "$" + n,
          getProductMap: () => new Map(),
          bundlePriceFor: () => 0,
          getLoyaltyConfig: () => ({ enabled: false }),
          loyaltyPointsForPrice: () => 0,
          quizParamName: (q) => q.id,
          onStockChange: () => {}
        });

        tools.initCustomBox();
        const notice = card.querySelector(".custom-box-notice");
        assert.ok(notice, "sold-out notice element rendered");
        assert.strictEqual(
          notice.getAttribute("data-i18n-tpl"),
          "tpl.boxSoldOut",
          "notice carries data-i18n-tpl=tpl.boxSoldOut"
        );
        assert.deepStrictEqual(
          JSON.parse(notice.getAttribute("data-i18n-vars")),
          { product: "Y'all Sleep Salve" },
          "data-i18n-vars carries exact untranslated product name"
        );

        langListeners.forEach((fn) => fn());
        assert.strictEqual(
          notice.textContent,
          esLocale.phrases["tpl.boxSoldOut"].replace("{product}", "Y'all Sleep Salve"),
          "Spanish sold-out alert preserves product name and translates surrounding copy"
        );
      } finally {
        global.document = prevDoc;
        global.window = prevWin;
      }
    }
  );

  // 3. Express Checkout fallback errors
  await checkAsync(
    "Express Checkout routes shipping, tax, payment confirmation, and generic fallback errors through tr()",
    async () => {
      const tr = makeTranslator(() => "es");
      const handlers = {};
      const errors = [];
      let updateShouldThrow = false;
      let confirmResult = { error: {} };
      let fetchResponder = () =>
        Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });

      const prevFetch = global.fetch;
      const prevWin = global.window;
      global.fetch = () => fetchResponder();
      global.window = {
        location: { origin: "https://yallternativeliving.com" },
        YL_UTILS: {
          loadStripeJs: () =>
            Promise.resolve(() => ({
              elements: () => ({
                create: () => ({
                  on: (ev, fn) => {
                    handlers[ev] = fn;
                  },
                  mount: () => {},
                  unmount: () => {},
                  destroy: () => {}
                }),
                update: () => {
                  if (updateShouldThrow) throw new Error("amount mismatch");
                },
                submit: () => Promise.resolve({})
              }),
              confirmPayment: () => Promise.resolve(confirmResult)
            })),
          rememberCheckoutSession: () => {},
          readCheckoutSessions: () => []
        }
      };

      delete require.cache[require.resolve("../assets/js/express-checkout.js")];
      const expressCheckout = require("../assets/js/express-checkout.js");

      try {
        const mountEl = makeEl("div");
        const fallbackEl = makeEl("div");
        await expressCheckout.mount({
          surface: "cart",
          pk: "pk_test_123",
          mountEl,
          fallbackEl,
          amountCents: 2000,
          tr,
          getPayload: () => ({ items: [{ id: "sleep-salve", qty: 1 }] }),
          onError: (msg) => errors.push(msg)
        });

        // 3a. Shipping quote failure
        await new Promise((resolve) => {
          handlers.shippingaddresschange({
            address: { state: "SC", postal_code: "29356", country: "US" },
            reject: resolve,
            resolve
          });
        });
        assert.strictEqual(
          errors.pop(),
          esLocale.phrases["cart.err_express_shipping_failed"],
          "shipping quote failure uses Spanish locale key"
        );

        // 3b. Generic express checkout failure
        await new Promise((resolve) => {
          handlers.confirm({
            paymentFailed: resolve,
            billingDetails: { email: "a@b.com" }
          });
          setTimeout(resolve, 25);
        });
        assert.strictEqual(
          errors.pop(),
          esLocale.phrases["cart.err_express_checkout_failed"],
          "generic create failure uses Spanish cart.err_express_checkout_failed"
        );

        // 3c. Tax delta update failure
        updateShouldThrow = true;
        fetchResponder = () =>
          Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                clientSecret: "pi_secret_1",
                paymentIntentId: "pi_1",
                amountCents: 2150
              })
          });
        await new Promise((resolve) => {
          handlers.confirm({
            paymentFailed: () => {},
            billingDetails: { email: "a@b.com" }
          });
          setTimeout(resolve, 25);
        });
        assert.strictEqual(
          errors.pop(),
          esLocale.phrases["cart.err_express_tax_updated"],
          "sales tax total update failure uses Spanish locale key"
        );

        // 3d. Payment confirmation fallback (no error.message)
        updateShouldThrow = false;
        confirmResult = { error: {} };
        fetchResponder = () =>
          Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                clientSecret: "pi_secret_2",
                paymentIntentId: "pi_2",
                amountCents: 2150
              })
          });
        await new Promise((resolve) => {
          handlers.confirm({
            paymentFailed: () => {},
            billingDetails: { email: "a@b.com" }
          });
          setTimeout(resolve, 25);
        });
        assert.strictEqual(
          errors.pop(),
          esLocale.phrases["cart.err_express_payment_unconfirmed"],
          "payment confirmation failure uses Spanish locale key"
        );
      } finally {
        expressCheckout.unmount("cart");
        global.fetch = prevFetch;
        global.window = prevWin;
      }
    }
  );

  // 4. Promo banner dismissal announcement
  check("Promo banner dismissal announces localized Spanish message via ctx.tr", () => {
    const tr = makeTranslator(() => "es");
    const announcements = [];
    const bodyEl = makeEl("body");
    const bannerHolder = {};

    const prevDoc = global.document;
    const prevWin = global.window;
    global.document = {
      body: bodyEl,
      documentElement: makeEl("html"),
      getElementById: (id) => bannerHolder[id] || null,
      querySelector: () => null,
      createElement: (tag) => {
        const node = makeEl(tag);
        const origSetId = Object.getOwnPropertyDescriptor(node, "id");
        Object.defineProperty(node, "id", {
          get() {
            return origSetId ? origSetId.value : this._id || "";
          },
          set(v) {
            this._id = String(v);
            bannerHolder[this._id] = this;
          }
        });
        return node;
      }
    };
    global.window = {
      sessionStorage: { getItem: () => "", setItem: () => {}, removeItem: () => {} },
      YL_TRANSLATOR: { getCurrentLanguage: () => "es" }
    };

    delete require.cache[require.resolve("../assets/js/promo-banner.js")];
    const promoBanner = require("../assets/js/promo-banner.js");

    try {
      promoBanner.sync({
        siteConf: () => ({ enablePromoCodes: true }),
        state: {
          appliedPromo: { code: "SAVE10", percentOff: 10 },
          items: [{ id: "sleep-salve", price: 25, qty: 1 }]
        },
        pendingPromo: () => "",
        subtotal: () => 25,
        promoDiscountFor: () => 2.5,
        tr,
        announce: (msg) => announcements.push(msg),
        removePromo: () => {}
      });
      const bannerEl = bannerHolder["yl-promo-banner"];
      assert.ok(bannerEl, "promo banner element was created");
      const dismissBtn = bannerEl.querySelector(".yl-promo-banner-dismiss");
      assert.ok(dismissBtn, "dismiss button exists");
      assert.strictEqual(
        dismissBtn.getAttribute("aria-label"),
        esLocale.phrases["promo.bannerDismiss"],
        "dismiss button aria-label is localized"
      );
      dismissBtn.dispatchEvent({ type: "click" });
      assert.strictEqual(
        announcements[announcements.length - 1],
        esLocale.phrases["promo.bannerDismissed"],
        "dismissal announces Spanish promo.bannerDismissed"
      );
    } finally {
      global.document = prevDoc;
      global.window = prevWin;
    }
  });

  // 5. Order Status partial refund separate keyed DOM node (zero innerHTML)
  check(
    "Order Status renders partial refund as a separate data-i18n=status.partialRefund node with zero innerHTML",
    () => {
      const makeOrderStatus = require("../assets/js/order-status.js");
      const doc = { createElement: (tag) => makeEl(tag) };
      const os = makeOrderStatus({
        byId: () => null,
        attrEsc: (s) => String(s),
        safeLinkUrl: (u) => u,
        formatMoney: (n) => "$" + n,
        setTpl: (el, eng, key, vars) => {
          el.textContent = eng;
          el.setAttribute("data-i18n-tpl", key);
          el.setAttribute("data-i18n-vars", JSON.stringify(vars));
        },
        siteFlagEnabled: () => true
      });

      assert.ok(
        !/innerHTML/.test(os.renderOrderStatusResult.toString()),
        "renderOrderStatusResult contains zero innerHTML references"
      );

      const container = makeEl("div");
      container.ownerDocument = doc;
      os.renderOrderStatusResult(container, {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" },
        refund: "partial"
      });

      const nextNodes = container.querySelectorAll(".order-status-next");
      assert.strictEqual(
        nextNodes.length,
        2,
        "primary next-step and partial refund are separate <p> elements"
      );
      assert.strictEqual(
        nextNodes[0].textContent,
        enLocale.phrases["status.packedNext"],
        "primary next-step matches exact status.packedNext locale phrase"
      );
      assert.strictEqual(
        nextNodes[1].getAttribute("data-i18n"),
        "status.partialRefund",
        "partial refund node carries data-i18n=status.partialRefund"
      );
      assert.strictEqual(
        nextNodes[1].textContent,
        enLocale.phrases["status.partialRefund"],
        "partial refund node text matches status.partialRefund"
      );
    }
  );

  // 6. Review form fallbacks + thank-you.html iCal link
  await checkAsync(
    "Review form unconnected and network-error fallbacks use Spanish shared.tr copy",
    async () => {
      const tr = makeTranslator(() => "es");
      const fallbacks = [];
      const form1 = makeEl("form");
      form1.action = "https://formspree.io/f/YOUR_FORMSPREE_FORM_ID";
      const form2 = makeEl("form");
      form2.action = "/api/contact";

      const prevWin = global.window;
      const prevDoc = global.document;
      const prevFormData = global.FormData;
      global.window = {
        location: { search: "" },
        fetch: () => Promise.reject(new Error("offline"))
      };
      global.document = { addEventListener: () => {} };
      global.FormData = function FormData() {
        this.append = () => {};
        this.delete = () => {};
      };

      const makeReviewForm = require("../assets/js/review-form.js");
      try {
        const rf = makeReviewForm({
          qsa: () => [form1, form2],
          tr,
          focusConfirmation: () => {},
          waitForFormTurnstile: () => Promise.resolve(),
          resetFormTurnstile: () => {},
          callFetchWithTimeoutJson: () => Promise.reject(new Error("network")),
          showFormFallback: (form, msg, email) => fallbacks.push({ form, msg, email })
        });
        rf.initReviewForms();

        form1.dispatchEvent({ type: "submit", preventDefault: () => {} });
        assert.strictEqual(fallbacks.length, 1, "unconnected form triggered fallback");
        assert.strictEqual(
          fallbacks[0].msg,
          esLocale.phrases["reviews.unconnectedFallback"] + " ",
          "unconnected form uses Spanish reviews.unconnectedFallback"
        );
        assert.strictEqual(fallbacks[0].email, "shop@yallternativeliving.com");

        form2.dispatchEvent({ type: "submit", preventDefault: () => {} });
        await new Promise((r) => setTimeout(r, 25));
        assert.strictEqual(fallbacks.length, 2, "failed request triggered fallback");
        assert.strictEqual(
          fallbacks[1].msg,
          esLocale.phrases["reviews.sendErrorFallback"] + " ",
          "request failure uses Spanish reviews.sendErrorFallback"
        );
        assert.strictEqual(fallbacks[1].email, "shop@yallternativeliving.com");
      } finally {
        global.window = prevWin;
        global.document = prevDoc;
        global.FormData = prevFormData;
      }
    }
  );

  check("thank-you.html pickup iCal link aligns with events.icalAppleCalendar", () => {
    const html = fs.readFileSync(path.join(ROOT, "thank-you.html"), "utf8");
    const m = /<a\b[^>]*id="thankYouPickupIcs"[^>]*>([^<]+)<\/a>/.exec(html);
    assert.ok(m, "thankYouPickupIcs link exists in thank-you.html");
    assert.ok(
      m[0].includes('data-i18n="events.icalAppleCalendar"'),
      "thankYouPickupIcs carries data-i18n=events.icalAppleCalendar"
    );
    assert.strictEqual(
      m[1].trim(),
      enLocale.phrases["events.icalAppleCalendar"],
      "thankYouPickupIcs text matches events.icalAppleCalendar"
    );
  });

  console.log(`\nInteractive localization tests: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

run();

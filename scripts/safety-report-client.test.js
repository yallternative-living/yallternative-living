/**
 * @fileoverview Fixture-backed Node VM unit tests for the MoCRA adverse reaction
 * form client in assets/js/safety.js:
 *   - fillProducts(): gift card exclusion, ordering before "other", pre-populated guard
 *   - Missing window.YL_UTILS fallback initialization (no throw, form.noValidate = true)
 *   - Client validation & cross-field date error clearing on input and change events
 *   - collect() payload formatting & submit button in-flight state
 *   - Every Worker response contract (emailed:true/false, missing ref, honeypot
 *     filed:false, honeypot retry to success hiding #safetyEmailUs, 429, 500/503,
 *     non-JSON, network error, missing fetch passthrough)
 *   - 303 return-trip handling & query scrubbing preserving ?lang=es and hash
 *   - yl-language-changed dynamic copy re-rendering
 *
 * Grounded exclusively in static fixtures under scripts/fixtures/catalog/ with
 * zero live network or live catalog dependencies.
 *
 * Run: node scripts/safety-report-client.test.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const SAFETY_JS_PATH = path.join(ROOT, "assets/js/safety.js");
const UTILS_JS_PATH = path.join(ROOT, "assets/js/storefront-utils.js");

const safetySrc = fs.readFileSync(SAFETY_JS_PATH, "utf8");
const utilsSrc = fs.readFileSync(UTILS_JS_PATH, "utf8");
const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function matchesSimpleSelector(node, selector) {
  if (!node || node.nodeType !== 1) return false;
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) {
    return sel.split(",").some((part) => matchesSimpleSelector(node, part));
  }

  let rest = sel;
  const attrMatches = [];
  rest = rest.replace(/\[([^\]=^]+)(?:(\^?=)"([^"]*)")?\]/g, (_, k, op, v) => {
    attrMatches.push([k, op || "", v]);
    return "";
  });

  const tagMatch = /^([a-zA-Z0-9-]+)/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rest);
  if (idMatch && node.id !== idMatch[1]) return false;

  for (const [attr, op, expectedVal] of attrMatches) {
    const actualVal =
      attr === "type" && node.type !== undefined
        ? node.type
        : attr === "name" && node.name !== undefined
          ? node.name
          : attr === "value" && node.value !== undefined
            ? node.value
            : node.getAttribute(attr);
    if (expectedVal === undefined) {
      if (actualVal === null || actualVal === undefined) return false;
    } else if (op === "^=") {
      if (!String(actualVal || "").startsWith(expectedVal)) return false;
    } else if (String(actualVal) !== expectedVal) {
      return false;
    }
  }

  return true;
}

function collectAll(root, predicate, out = []) {
  for (const child of root.childNodes || []) {
    if (predicate(child)) out.push(child);
    collectAll(child, predicate, out);
  }
  return out;
}

function makeTextNode(text) {
  return {
    nodeType: 3,
    textContent: String(text == null ? "" : text),
    parentNode: null,
    childNodes: []
  };
}

function makeFakeElement(tag) {
  const attrs = {};
  const listeners = {};
  const childNodes = [];

  const el = {
    nodeType: 1,
    tagName: String(tag || "div").toUpperCase(),
    id: "",
    name: "",
    type: "",
    value: "",
    href: "",
    checked: false,
    disabled: false,
    hidden: false,
    noValidate: false,
    parentNode: null,
    childNodes,
    _focused: false,
    _scrolledIntoView: false,
    get children() {
      return childNodes.filter((n) => n.nodeType === 1);
    },
    get textContent() {
      return childNodes.map((n) => n.textContent || "").join("");
    },
    set textContent(v) {
      childNodes.length = 0;
      const s = String(v == null ? "" : v);
      if (s) childNodes.push(makeTextNode(s));
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") el.id = String(v);
      if (k === "name") el.name = String(v);
      if (k === "type") el.type = String(v);
      if (k === "href") el.href = String(v);
    },
    getAttribute(k) {
      if (k === "id" && el.id) return el.id;
      if (k === "name" && el.name) return el.name;
      if (k === "type" && el.type) return el.type;
      if (k === "href" && el.href) return el.href;
      return Object.hasOwn(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      childNodes.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      const idx = refNode ? childNodes.indexOf(refNode) : -1;
      if (idx === -1) childNodes.push(child);
      else childNodes.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = childNodes.indexOf(child);
      if (idx !== -1) {
        childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(event) {
      const ev = event || { type: "" };
      if (!ev.preventDefault) {
        ev.preventDefault = () => {
          ev.defaultPrevented = true;
        };
      }
      ev.target = el;
      const list = listeners[ev.type] || [];
      for (const fn of list.slice()) fn(ev);
      return !ev.defaultPrevented;
    },
    focus() {
      el._focused = true;
    },
    scrollIntoView() {
      el._scrolledIntoView = true;
    },
    querySelector(sel) {
      return collectAll(el, (n) => matchesSimpleSelector(n, sel))[0] || null;
    },
    querySelectorAll(sel) {
      return collectAll(el, (n) => matchesSimpleSelector(n, sel));
    }
  };
  return el;
}

class FakeFormData {
  constructor(formEl) {
    this._entries = [];
    if (!formEl) return;
    const controls = collectAll(
      formEl,
      (n) =>
        n.nodeType === 1 &&
        (n.tagName === "INPUT" || n.tagName === "SELECT" || n.tagName === "TEXTAREA")
    );
    for (const ctrl of controls) {
      if (!ctrl.name || ctrl.disabled) continue;
      if ((ctrl.type === "checkbox" || ctrl.type === "radio") && !ctrl.checked) continue;
      this._entries.push([ctrl.name, ctrl.value == null ? "" : String(ctrl.value)]);
    }
  }
  get(key) {
    const found = this._entries.find(([k]) => k === key);
    return found ? found[1] : null;
  }
  getAll(key) {
    return this._entries.filter(([k]) => k === key).map(([, v]) => v);
  }
}

function buildSafetyDom(options = {}) {
  const body = makeFakeElement("body");

  const successPanel = makeFakeElement("div");
  successPanel.id = "safetySuccess";
  successPanel.hidden = true;
  const referenceOut = makeFakeElement("strong");
  referenceOut.id = "safetyReference";
  const emailedNote = makeFakeElement("span");
  emailedNote.id = "safetyEmailedNote";
  emailedNote.hidden = true;
  successPanel.appendChild(referenceOut);
  successPanel.appendChild(emailedNote);
  body.appendChild(successPanel);

  let emailUsPanel = null;
  if (options.includeEmailUsPanel !== false) {
    emailUsPanel = makeFakeElement("div");
    emailUsPanel.id = "safetyEmailUs";
    emailUsPanel.hidden = true;
    body.appendChild(emailUsPanel);
  }

  const formError = makeFakeElement("div");
  formError.id = "safetyFormError";
  formError.hidden = true;
  body.appendChild(formError);

  const form = makeFakeElement("form");
  form.id = "safetyForm";
  if (options.action !== undefined) {
    form.setAttribute("action", options.action);
  } else {
    form.setAttribute("action", "/api/safety-report");
  }

  const productSelect = makeFakeElement("select");
  productSelect.id = "safety-product";
  productSelect.name = "product_id";

  const placeholderOpt = makeFakeElement("option");
  placeholderOpt.value = "";
  placeholderOpt.textContent = "Choose one…";
  productSelect.appendChild(placeholderOpt);

  if (Array.isArray(options.prepopulatedOptions)) {
    for (const opt of options.prepopulatedOptions) {
      const o = makeFakeElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      productSelect.appendChild(o);
    }
  }

  if (options.includeOtherOption !== false) {
    const otherOpt = makeFakeElement("option");
    otherOpt.value = "other";
    otherOpt.textContent = "Other, or I'm not sure";
    productSelect.appendChild(otherOpt);
  }
  form.appendChild(productSelect);

  function addControl(tag, id, name, type = "") {
    const el = makeFakeElement(tag);
    if (id) el.id = id;
    if (name) el.name = name;
    if (type) el.type = type;
    form.appendChild(el);
    return el;
  }

  const lot = addControl("input", "safety-lot", "lot", "text");
  const channel = addControl("select", "safety-channel", "channel");
  const firstUse = addControl("input", "safety-first-use", "first_use_date", "date");
  const firstUseError = makeFakeElement("p");
  firstUseError.id = "safety-first-use-error";
  firstUseError.hidden = true;
  form.appendChild(firstUseError);

  const reactionDate = addControl("input", "safety-reaction-date", "reaction_date", "date");
  const reactionDateError = makeFakeElement("p");
  reactionDateError.id = "safety-reaction-date-error";
  reactionDateError.hidden = true;
  form.appendChild(reactionDateError);

  const bodyArea = addControl("input", "safety-body-area", "body_area", "text");
  const description = addControl("textarea", "safety-description", "description");
  const descriptionError = makeFakeElement("p");
  descriptionError.id = "safety-description-error";
  descriptionError.hidden = true;
  form.appendChild(descriptionError);

  const outcomeHospital = addControl(
    "input",
    "safety-outcome-hospitalization",
    "outcomes",
    "checkbox"
  );
  outcomeHospital.value = "hospitalization";
  const outcomeDoctor = addControl("input", "safety-outcome-doctor-visit", "outcomes", "checkbox");
  outcomeDoctor.value = "doctor-visit";

  const stoppedYes = addControl("input", "safety-stopped-use-yes", "stopped_use", "radio");
  stoppedYes.value = "yes";
  const stoppedNo = addControl("input", "safety-stopped-use-no", "stopped_use", "radio");
  stoppedNo.value = "no";

  const reporterName = addControl("input", "safety-name", "reporter_name", "text");
  const email = addControl("input", "safety-email", "email", "email");
  const emailError = makeFakeElement("p");
  emailError.id = "safety-email-error";
  emailError.hidden = true;
  form.appendChild(emailError);

  const phone = addControl("input", "safety-phone", "reporter_phone", "tel");
  const age = addControl("select", "safety-age", "age_range");
  const sex = addControl("select", "safety-sex", "sex");
  const consent = addControl("input", "safety-consent", "contact_consent", "checkbox");
  consent.value = "yes";

  const honeypot = addControl("input", "website_hp", "website_hp", "text");

  const submitBtn = makeFakeElement("button");
  submitBtn.id = "safetySubmit";
  submitBtn.type = "submit";
  submitBtn.textContent = "Send Report";
  form.appendChild(submitBtn);

  body.appendChild(form);

  return {
    body,
    form,
    successPanel,
    emailUsPanel,
    referenceOut,
    emailedNote,
    formError,
    submitBtn,
    productSelect,
    lot,
    channel,
    firstUse,
    firstUseError,
    reactionDate,
    reactionDateError,
    bodyArea,
    description,
    descriptionError,
    outcomeHospital,
    outcomeDoctor,
    stoppedYes,
    stoppedNo,
    reporterName,
    email,
    emailError,
    phone,
    age,
    sex,
    consent,
    honeypot
  };
}

function loadSafetySandbox(options = {}) {
  const dom = buildSafetyDom(options);
  const docListeners = {};
  const fakeDoc = {
    body: dom.body,
    createElement: makeFakeElement,
    createTextNode: makeTextNode,
    getElementById(id) {
      return collectAll(dom.body, (n) => n.nodeType === 1 && n.id === id)[0] || null;
    },
    querySelector(sel) {
      return dom.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return dom.body.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    dispatchEvent(event) {
      const ev = event || { type: "" };
      const list = docListeners[ev.type] || [];
      for (const fn of list.slice()) fn(ev);
    }
  };

  const fetchCalls = [];
  const replaceStateCalls = [];

  const defaultFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, reference: "YL-AE-2026-0001", emailed: true })
  });

  const fetchFn =
    options.fetch === null
      ? undefined
      : (url, init) => {
          fetchCalls.push({ url: String(url), init });
          const impl = options.fetch || defaultFetch;
          return impl(url, init);
        };

  const sandbox = {
    console,
    document: fakeDoc,
    URL,
    URLSearchParams,
    FormData: FakeFormData,
    fetch: fetchFn,
    encodeURIComponent,
    location: {
      pathname: options.pathname || "/safety.html",
      search: options.search || "",
      hash: options.hash || ""
    },
    history: {
      replaceState(state, title, url) {
        replaceStateCalls.push({ state, title, url });
      }
    },
    YL_PRODUCTS:
      options.products !== undefined ? options.products : structuredClone(fixtureProducts)
  };
  if (typeof options.ylT === "function") {
    sandbox.YL_T = options.ylT;
  }
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  if (options.loadUtils !== false) {
    vm.runInNewContext(utilsSrc, sandbox, { filename: "assets/js/storefront-utils.js" });
  }
  vm.runInNewContext(safetySrc, sandbox, { filename: "assets/js/safety.js" });

  return { sandbox, dom, fakeDoc, fetchCalls, replaceStateCalls };
}

function fillValidMinimum(dom) {
  dom.description.value = "Mild redness on forearm after applying salve.";
  dom.email.value = "reporter@example.com";
}

async function main() {
  console.log("\n1. fillProducts() with static fixture catalog");
  {
    const env = loadSafetySandbox();
    const options = env.dom.productSelect.querySelectorAll("option");
    const values = options.map((o) => o.value);
    const nonGiftFixtures = fixtureProducts.products.filter(
      (p) => p.id !== "yallternative-gift-card" && p.category !== "gift-cards"
    );

    eq(values[0], "", "keeps empty placeholder option first");
    eq(values[values.length - 1], "other", "keeps 'other' option last");
    eq(
      options.length,
      nonGiftFixtures.length + 2,
      "inserts every non-gift-card fixture product plus placeholder and other"
    );
    assert(
      !values.includes("yallternative-gift-card"),
      "excludes yallternative-gift-card from product dropdown"
    );
    assert(
      values.includes(nonGiftFixtures[0].id),
      "includes first non-gift-card fixture product by id"
    );

    // Excludes arbitrary category === "gift-cards" products too
    const customGiftEnv = loadSafetySandbox({
      products: {
        products: [
          { id: "salve-a", name: "Salve A", category: "salves" },
          { id: "custom-gc", name: "Holiday Gift Card", category: "gift-cards" },
          { id: "yallternative-gift-card", name: "Digital Gift Card", category: "other" },
          { id: "missing-name" }
        ]
      }
    });
    eq(
      customGiftEnv.dom.productSelect.querySelectorAll("option").map((o) => o.value),
      ["", "salve-a", "other"],
      "excludes gift-cards category, yallternative-gift-card id, and incomplete entries"
    );

    // Appends when "other" option is absent
    const noOtherEnv = loadSafetySandbox({
      includeOtherOption: false,
      products: { products: [{ id: "salve-a", name: "Salve A", category: "salves" }] }
    });
    eq(
      noOtherEnv.dom.productSelect.querySelectorAll("option").map((o) => o.value),
      ["", "salve-a"],
      "appends products when no 'other' option exists"
    );

    // Pre-populated markup guard (> 2 options already in DOM)
    const prePopEnv = loadSafetySandbox({
      prepopulatedOptions: [{ value: "pre-salve", label: "Pre-built Salve" }]
    });
    eq(
      prePopEnv.dom.productSelect.querySelectorAll("option").map((o) => o.value),
      ["", "pre-salve", "other"],
      "does not duplicate options when static build already populated productSelect"
    );
  }

  console.log("\n2. Initialization without window.YL_UTILS (Regression 1)");
  {
    let threw = null;
    let env = null;
    try {
      env = loadSafetySandbox({
        loadUtils: false,
        search: "?report=received&ref=AE-NO-UTILS&emailed=1&lang=es",
        hash: "#safetySuccess"
      });
    } catch (err) {
      threw = err;
    }
    eq(threw, null, "loads safety.js without throwing when window.YL_UTILS is missing");
    assert(
      Boolean(env && env.dom.form.noValidate === true),
      "sets form.noValidate = true without YL_UTILS"
    );
    assert(
      Boolean(
        env &&
        env.dom.successPanel.hidden === false &&
        env.dom.referenceOut.textContent === "AE-NO-UTILS"
      ),
      "still processes return-trip state when window.YL_UTILS is missing"
    );
    assert(
      Boolean(env && env.dom.productSelect.querySelectorAll("option").length > 2),
      "still populates product dropdown when window.YL_UTILS is missing"
    );

    // Validation copy falls back to English without YL_UTILS
    let noUtilsFormEnv = null;
    try {
      noUtilsFormEnv = loadSafetySandbox({ loadUtils: false });
      noUtilsFormEnv.dom.form.dispatchEvent({ type: "submit" });
    } catch (err) {
      threw = err;
    }
    eq(threw, null, "validates form without throwing when window.YL_UTILS is missing");
    assert(
      Boolean(
        noUtilsFormEnv &&
        noUtilsFormEnv.dom.descriptionError.textContent.includes("tell us what happened") &&
        noUtilsFormEnv.dom.formError.textContent.includes("still missing")
      ),
      "falls back to English validation copy when window.YL_UTILS is missing"
    );
  }

  console.log("\n3. Client validation & cross-field date error clearing (Regression 2)");
  {
    const env = loadSafetySandbox();

    // Missing description + invalid email blocks fetch and sets aria-invalid
    env.dom.description.value = "a";
    env.dom.email.value = "not-an-email";
    env.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();

    eq(env.fetchCalls.length, 0, "invalid description/email blocks fetch");
    eq(env.dom.descriptionError.hidden, false, "shows description error");
    eq(
      env.dom.description.getAttribute("aria-invalid"),
      "true",
      "sets aria-invalid on description"
    );
    eq(env.dom.emailError.hidden, false, "shows email error");
    eq(env.dom.email.getAttribute("aria-invalid"), "true", "sets aria-invalid on email");
    eq(env.dom.description._focused, true, "focuses first invalid control");
    eq(env.dom.formError.hidden, false, "shows form-level missing fields error");

    // Typing valid values clears description and email errors
    env.dom.description.value = "Red itchy patch on wrist";
    env.dom.description.dispatchEvent({ type: "input" });
    eq(env.dom.descriptionError.hidden, true, "input clears description error when valid");
    eq(
      env.dom.description.getAttribute("aria-invalid"),
      null,
      "input removes aria-invalid on description"
    );

    env.dom.email.value = "shopper@example.com";
    env.dom.email.dispatchEvent({ type: "change" });
    eq(env.dom.emailError.hidden, true, "change clears email error when valid");
    eq(env.dom.email.getAttribute("aria-invalid"), null, "change removes aria-invalid on email");

    // Future first-use date fails validation
    env.dom.firstUse.value = "2099-01-01";
    env.dom.reactionDate.value = "";
    env.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(env.dom.firstUseError.hidden, false, "flags future first_use_date");
    eq(env.dom.reactionDateError.hidden, true, "does not flag blank reaction_date");

    // Inverted dates: reaction before first use flags safety-reaction-date
    env.dom.firstUse.value = "2026-03-10";
    env.dom.reactionDate.value = "2026-03-01";
    env.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(env.dom.firstUseError.hidden, true, "valid first_use_date clears its own error");
    eq(
      env.dom.reactionDateError.hidden,
      false,
      "reaction before first_use flags safety-reaction-date"
    );
    eq(
      env.dom.reactionDate.getAttribute("aria-invalid"),
      "true",
      "sets aria-invalid on safety-reaction-date"
    );

    // Updating safety-first-use to an earlier date via 'input' clears stale safety-reaction-date error
    env.dom.firstUse.value = "2026-02-28";
    env.dom.firstUse.dispatchEvent({ type: "input" });
    eq(
      env.dom.reactionDateError.hidden,
      true,
      "input on safety-first-use clears stale #safety-reaction-date-error"
    );
    eq(
      env.dom.reactionDate.getAttribute("aria-invalid"),
      null,
      "input on safety-first-use removes aria-invalid from safety-reaction-date"
    );

    // Repeat with 'change' event (mobile date pickers often fire change)
    env.dom.firstUse.value = "2026-03-10";
    env.dom.reactionDate.value = "2026-03-01";
    env.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(
      env.dom.reactionDateError.hidden,
      false,
      "re-triggers inverted date error before change test"
    );

    env.dom.firstUse.value = "2026-02-20";
    env.dom.firstUse.dispatchEvent({ type: "change" });
    eq(
      env.dom.reactionDateError.hidden,
      true,
      "change on safety-first-use clears stale #safety-reaction-date-error"
    );
    eq(
      env.dom.reactionDate.getAttribute("aria-invalid"),
      null,
      "change on safety-first-use removes aria-invalid from safety-reaction-date"
    );
  }

  console.log("\n4. collect() payload formatting & in-flight submit button state");
  {
    let resolveFetch;
    const env = loadSafetySandbox({
      fetch: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    });
    env.dom.productSelect.value = "frankincense-salve";
    env.dom.lot.value = "LOT-2026-03A";
    env.dom.channel.value = "site";
    env.dom.firstUse.value = "2026-03-01";
    env.dom.reactionDate.value = "2026-03-02";
    env.dom.bodyArea.value = "Left forearm";
    env.dom.description.value = "Red rash after 20 minutes.";
    env.dom.outcomeHospital.checked = true;
    env.dom.outcomeDoctor.checked = true;
    env.dom.stoppedYes.checked = true;
    env.dom.reporterName.value = "Alex Rivera";
    env.dom.email.value = "alex@example.com";
    env.dom.phone.value = "555-0100";
    env.dom.age.value = "25-34";
    env.dom.sex.value = "prefer-not-to-say";
    env.dom.consent.checked = true;

    env.dom.form.dispatchEvent({ type: "submit" });

    eq(env.dom.submitBtn.disabled, true, "disables submit button while request is in flight");
    eq(env.dom.submitBtn.textContent, "Sending…", "updates submit button label while in flight");
    eq(env.fetchCalls.length, 1, "issues one POST request");
    eq(env.fetchCalls[0].url, "/api/safety-report", "posts to /api/safety-report");
    eq(env.fetchCalls[0].init.method, "POST", "uses POST method");
    eq(
      env.fetchCalls[0].init.headers["Content-Type"],
      "application/json",
      "sends application/json Content-Type"
    );

    const payload = JSON.parse(env.fetchCalls[0].init.body);
    eq(
      payload,
      {
        product_id: "frankincense-salve",
        lot: "LOT-2026-03A",
        channel: "site",
        first_use_date: "2026-03-01",
        reaction_date: "2026-03-02",
        body_area: "Left forearm",
        description: "Red rash after 20 minutes.",
        stopped_use: "yes",
        reporter_name: "Alex Rivera",
        email: "alex@example.com",
        reporter_phone: "555-0100",
        age_range: "25-34",
        sex: "prefer-not-to-say",
        website_hp: "",
        outcomes: ["hospitalization", "doctor-visit"],
        contact_consent: true
      },
      "collect() formats all 14 string fields, outcomes array, and contact_consent boolean"
    );

    resolveFetch({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, reference: "YL-AE-2026-0099", emailed: true })
    });
    await flushMicrotasks();

    eq(env.dom.submitBtn.disabled, false, "re-enables submit button after response");
    eq(env.dom.submitBtn.textContent, "Send Report", "restores submit button label after response");
  }

  console.log("\n5. Worker response contracts & honeypot retry cleanup (Regression 3)");
  {
    // 5a. emailed: true
    const envTrue = loadSafetySandbox({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, reference: "YL-AE-2026-1001", emailed: true })
      })
    });
    fillValidMinimum(envTrue.dom);
    envTrue.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(envTrue.dom.successPanel.hidden, false, "emailed:true shows #safetySuccess");
    eq(envTrue.dom.form.hidden, true, "emailed:true hides #safetyForm");
    eq(envTrue.dom.referenceOut.textContent, "YL-AE-2026-1001", "renders reference number");
    eq(envTrue.dom.emailedNote.hidden, false, "emailed:true shows #safetyEmailedNote");

    // 5b. emailed: false
    const envFalse = loadSafetySandbox({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, reference: "YL-AE-2026-1002", emailed: false })
      })
    });
    fillValidMinimum(envFalse.dom);
    envFalse.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(envFalse.dom.successPanel.hidden, false, "emailed:false shows #safetySuccess");
    eq(envFalse.dom.emailedNote.hidden, true, "emailed:false hides #safetyEmailedNote");

    // 5c. Missing reference with emailed: true vs emailed: false
    const envNoRefTrue = loadSafetySandbox({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, reference: "", emailed: true })
      })
    });
    fillValidMinimum(envNoRefTrue.dom);
    envNoRefTrue.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(
      envNoRefTrue.dom.referenceOut.textContent,
      "in the email we just sent you",
      "missing ref with emailed:true points to email"
    );

    const envNoRefFalse = loadSafetySandbox({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, reference: "", emailed: false })
      })
    });
    fillValidMinimum(envNoRefFalse.dom);
    envNoRefFalse.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(
      envNoRefFalse.dom.referenceOut.textContent,
      "not shown here, so email us and we will look it up",
      "missing ref with emailed:false does not claim an email was sent"
    );

    // 5d. Honeypot { ok: true, filed: false } followed by valid retry -> hides #safetyEmailUs
    let attempt = 0;
    const envRetry = loadSafetySandbox({
      fetch: async () => {
        attempt++;
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              filed: false,
              message: "We could not file this report automatically and nothing was saved."
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, reference: "YL-AE-2026-RETRY", emailed: true })
        };
      }
    });
    fillValidMinimum(envRetry.dom);
    envRetry.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();

    eq(envRetry.dom.emailUsPanel.hidden, false, "honeypot response shows #safetyEmailUs");
    eq(envRetry.dom.form.hidden, false, "honeypot response keeps #safetyForm visible for retry");
    eq(envRetry.dom.successPanel.hidden, true, "honeypot response keeps #safetySuccess hidden");

    // Retry succeeds
    envRetry.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();

    eq(
      envRetry.dom.emailUsPanel.hidden,
      true,
      "successful retry after honeypot hides #safetyEmailUs"
    );
    eq(envRetry.dom.form.hidden, true, "successful retry hides #safetyForm");
    eq(envRetry.dom.successPanel.hidden, false, "successful retry shows #safetySuccess");
    eq(envRetry.dom.referenceOut.textContent, "YL-AE-2026-RETRY", "successful retry renders ref");

    // 5e. Honeypot fallback when #safetyEmailUs is absent from DOM
    const envNoPanel = loadSafetySandbox({
      includeEmailUsPanel: false,
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, filed: false })
      })
    });
    fillValidMinimum(envNoPanel.dom);
    envNoPanel.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(
      envNoPanel.dom.formError.hidden,
      false,
      "missing #safetyEmailUs falls back to #safetyFormError"
    );
    assert(
      Boolean(
        envNoPanel.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "fallback #safetyFormError links safety@yallternativeliving.com"
    );

    // 5f. HTTP 429 rate limit
    const env429 = loadSafetySandbox({
      fetch: async () => ({
        ok: false,
        status: 429,
        json: async () => ({ error: "INTERNAL_RATE_LIMIT_RAW_STRING" })
      })
    });
    fillValidMinimum(env429.dom);
    env429.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(env429.dom.formError.hidden, false, "429 shows #safetyFormError");
    assert(
      env429.dom.formError.textContent.includes("few tries in a row"),
      "429 renders friendly rate-limit copy"
    );
    assert(
      !env429.dom.formError.textContent.includes("INTERNAL_RATE_LIMIT_RAW_STRING"),
      "429 does not leak raw server error text"
    );
    assert(
      Boolean(
        env429.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "429 error renders clickable mailto: link"
    );

    // 5g. HTTP 500 server failure & non-JSON body
    const env500 = loadSafetySandbox({
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error("not json");
        }
      })
    });
    fillValidMinimum(env500.dom);
    env500.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(env500.dom.formError.hidden, false, "500 non-JSON shows #safetyFormError");
    assert(
      env500.dom.formError.textContent.includes("could not file that report just now"),
      "500 renders friendly submission failure copy"
    );
    assert(
      Boolean(
        env500.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "500 error renders clickable mailto: link"
    );

    // 5h. Network error (fetch rejects)
    const envNet = loadSafetySandbox({
      fetch: async () => {
        throw new Error("ECONNRESET");
      }
    });
    fillValidMinimum(envNet.dom);
    envNet.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(envNet.dom.formError.hidden, false, "network rejection shows #safetyFormError");
    assert(
      envNet.dom.formError.textContent.includes("could not reach the server"),
      "network error renders friendly connection message"
    );
    assert(
      Boolean(
        envNet.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "network error renders clickable mailto: link"
    );

    // 5i. Missing window.fetch leaves native HTML form submission alone
    const envNoFetch = loadSafetySandbox({ fetch: null });
    const submitEvent = { type: "submit", defaultPrevented: false };
    envNoFetch.dom.form.dispatchEvent(submitEvent);
    eq(submitEvent.defaultPrevented, false, "without window.fetch, does not preventDefault()");
  }

  console.log("\n6. 303 return-trip handling & query scrubbing (Regression 4)");
  {
    // 6a. report=received with ?lang=es and hash preserved
    const envEs = loadSafetySandbox({
      pathname: "/safety.html",
      search: "?report=received&ref=AE-TEST&emailed=1&lang=es",
      hash: "#safetySuccess"
    });
    eq(envEs.dom.successPanel.hidden, false, "report=received shows #safetySuccess");
    eq(envEs.dom.referenceOut.textContent, "AE-TEST", "report=received renders ref");
    eq(envEs.dom.emailedNote.hidden, false, "emailed=1 shows #safetyEmailedNote");
    eq(envEs.dom.form.hidden, true, "report=received hides form");
    eq(envEs.replaceStateCalls.length, 1, "calls history.replaceState once");
    eq(
      envEs.replaceStateCalls[0].url,
      "/safety.html?lang=es#safetySuccess",
      "scrubs report, ref, emailed while preserving ?lang=es#safetySuccess"
    );

    // 6b. report=received without extra query params leaves no dangling '?'
    const envClean = loadSafetySandbox({
      pathname: "/safety.html",
      search: "?report=received&ref=AE-CLEAN&emailed=0",
      hash: "#safetySuccess"
    });
    eq(envClean.dom.emailedNote.hidden, true, "emailed=0 hides #safetyEmailedNote");
    eq(
      envClean.replaceStateCalls[0].url,
      "/safety.html#safetySuccess",
      "removes '?' completely when no other query params remain"
    );

    // 6c. report=email-us preserves ?lang=es#safetyEmailUs
    const envEmailUs = loadSafetySandbox({
      pathname: "/safety.html",
      search: "?report=email-us&lang=es",
      hash: "#safetyEmailUs"
    });
    eq(envEmailUs.dom.emailUsPanel.hidden, false, "report=email-us shows #safetyEmailUs");
    eq(
      envEmailUs.replaceStateCalls[0].url,
      "/safety.html?lang=es#safetyEmailUs",
      "report=email-us preserves ?lang=es#safetyEmailUs"
    );

    // 6d. report=error preserves ?lang=es#reaction-report
    const envErr = loadSafetySandbox({
      pathname: "/safety.html",
      search: "?report=error&lang=es",
      hash: "#reaction-report"
    });
    eq(envErr.dom.formError.hidden, false, "report=error shows #safetyFormError");
    assert(
      Boolean(
        envErr.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "report=error includes clickable mailto: link"
    );
    eq(
      envErr.replaceStateCalls[0].url,
      "/safety.html?lang=es#reaction-report",
      "report=error preserves ?lang=es#reaction-report"
    );

    // 6e. No report param does not touch history
    const envNoReport = loadSafetySandbox({ search: "?lang=es", hash: "#reaction-report" });
    eq(
      envNoReport.replaceStateCalls.length,
      0,
      "does not call replaceState when report param absent"
    );
  }

  console.log("\n7. yl-language-changed dynamic copy re-rendering");
  {
    let lang = "en";
    const ES_DICT = {
      "safety.errDescription": "Por favor cuéntanos qué pasó, con tus propias palabras.",
      "safety.errMissingFields": "Todavía falta algo. Revisa los campos resaltados abajo.",
      "safety.errNetwork":
        "No pudimos comunicarnos con el servidor. Escribe a safety@yallternativeliving.com.",
      "safety.sendReport": "Enviar reporte",
      "safety.refNotShown": "no se muestra aquí, así que escríbenos y lo buscaremos"
    };
    const env = loadSafetySandbox({
      ylT: (key) => (lang === "es" && ES_DICT[key] ? ES_DICT[key] : key)
    });

    // Trigger field validation error + form error in English
    env.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    assert(
      env.dom.descriptionError.textContent.includes("tell us what happened"),
      "initial validation error is in English"
    );

    // Switch to Spanish and dispatch yl-language-changed
    lang = "es";
    env.fakeDoc.dispatchEvent({ type: "yl-language-changed" });
    eq(
      env.dom.descriptionError.textContent,
      ES_DICT["safety.errDescription"],
      "yl-language-changed re-renders visible field error in Spanish"
    );
    eq(
      env.dom.formError.textContent,
      ES_DICT["safety.errMissingFields"],
      "yl-language-changed re-renders visible form error in Spanish"
    );
    eq(
      env.dom.submitBtn.textContent,
      ES_DICT["safety.sendReport"],
      "yl-language-changed re-renders submit button label in Spanish"
    );

    // Verify network error with mailto: link re-renders with link preserved
    const envNetLang = loadSafetySandbox({
      ylT: (key) => (lang === "es" && ES_DICT[key] ? ES_DICT[key] : key),
      fetch: async () => {
        throw new Error("offline");
      }
    });
    lang = "en";
    fillValidMinimum(envNetLang.dom);
    envNetLang.dom.form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    lang = "es";
    envNetLang.fakeDoc.dispatchEvent({ type: "yl-language-changed" });
    assert(
      envNetLang.dom.formError.textContent.includes("No pudimos comunicarnos"),
      "yl-language-changed translates network error copy"
    );
    assert(
      Boolean(
        envNetLang.dom.formError.querySelector('a[href^="mailto:safety@yallternativeliving.com"]')
      ),
      "yl-language-changed preserves clickable mailto: link in form error"
    );

    // Verify empty-reference success copy re-renders in Spanish
    const envRefLang = loadSafetySandbox({
      ylT: (key) => (lang === "es" && ES_DICT[key] ? ES_DICT[key] : key),
      search: "?report=received&emailed=0"
    });
    lang = "es";
    envRefLang.fakeDoc.dispatchEvent({ type: "yl-language-changed" });
    eq(
      envRefLang.dom.referenceOut.textContent,
      ES_DICT["safety.refNotShown"],
      "yl-language-changed re-renders empty-reference fallback copy"
    );
  }

  console.log(`\nsafety-report-client.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * @fileoverview Unit tests for renderLoyalty() in assets/js/orders.js with
 * shared loyalty configuration from storefront-utils.js and EN/ES locales.
 * Run: node scripts/orders-loyalty.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`
    );
  }
}

function makeFakeElement(tag) {
  const attrs = {};
  const children = [];
  return {
    tagName: String(tag || "").toUpperCase(),
    className: "",
    textContent: "",
    hidden: false,
    children,
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    addEventListener() {}
  };
}

function loadOrdersSandbox(initialSite, lang) {
  const enDict = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
  );
  const esDict = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
  );
  let currentLang = lang || "en";

  const fakeDoc = {
    readyState: "complete",
    documentElement: { lang: currentLang },
    createElement: makeFakeElement,
    getElementById: () => null,
    addEventListener: () => {}
  };

  const sandbox = {
    console,
    document: fakeDoc,
    location: {
      search: "",
      pathname: "/orders.html",
      hash: "",
      origin: "https://yallternativeliving.com"
    },
    history: { replaceState() {} },
    localStorage: {
      getItem(k) {
        return k === "yl-lang" ? currentLang : null;
      },
      setItem() {},
      removeItem() {}
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },
    YL_CONTENT: { site: initialSite || {} },
    YL_TRANSLATOR: {
      getCurrentLanguage: () => currentLang
    },
    YL_T(key, vars) {
      const dict = currentLang === "es" ? esDict.phrases : enDict.phrases;
      let tpl = dict[key];
      if (typeof tpl !== "string") return key;
      if (vars && typeof vars === "object") {
        Object.keys(vars).forEach((k) => {
          tpl = tpl.replace(new RegExp("\\{" + k + "\\}", "g"), String(vars[k]));
        });
      }
      return tpl;
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const utilsSrc = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
  const ordersSrc = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
  vm.runInNewContext(utilsSrc, sandbox, { filename: "assets/js/storefront-utils.js" });
  vm.runInNewContext(ordersSrc, sandbox, { filename: "assets/js/orders.js" });

  return {
    sandbox,
    setLang(next) {
      currentLang = next;
      fakeDoc.documentElement.lang = next;
    },
    setSite(site) {
      sandbox.YL_CONTENT = { site: site || {} };
    }
  };
}

console.log("Running orders-loyalty.test.js...\n");

const env = loadOrdersSandbox({}, "en");
const { renderLoyalty } = env.sandbox.YL_ORDERS_PAGE;

// 1. Default fallback in English
const enDefault = renderLoyalty({ balance: 42, pointsToReward: 58, rewardCents: 500 });
eq(
  enDefault.children[0].textContent,
  "Alt-Points balance: 42",
  "renderLoyalty falls back to Alt-Points in English when unset"
);

// 2. Default fallback in Spanish
env.setLang("es");
const esDefault = renderLoyalty({ balance: 42, pointsToReward: 58, rewardCents: 500 });
eq(
  esDefault.children[0].textContent,
  "Saldo de Alt-Points: 42",
  "renderLoyalty falls back to Alt-Points in Spanish when unset"
);

// 3. Custom loyaltyPointsName in English
env.setLang("en");
env.setSite({ loyaltyPointsName: "Porch Points", loyaltyPointsSingular: "Porch Point" });
const enCustom = renderLoyalty({ balance: 75, pointsToReward: 25, rewardCents: 500 });
eq(
  enCustom.children[0].textContent,
  "Porch Points balance: 75",
  "renderLoyalty renders custom loyaltyPointsName in English"
);

// 4. Custom loyaltyPointsName in Spanish
env.setLang("es");
const esCustom = renderLoyalty({ balance: 75, pointsToReward: 25, rewardCents: 500 });
eq(
  esCustom.children[0].textContent,
  "Saldo de Porch Points: 75",
  "renderLoyalty renders custom loyaltyPointsName in Spanish"
);

// 5. Blank/whitespace loyaltyPointsName falls back to Alt-Points
env.setLang("en");
env.setSite({ loyaltyPointsName: "   " });
const blankFallback = renderLoyalty({ balance: 10, pointsToReward: 90, rewardCents: 500 });
eq(
  blankFallback.children[0].textContent,
  "Alt-Points balance: 10",
  "renderLoyalty falls back to Alt-Points when loyaltyPointsName is blank"
);

console.log(`\norders-loyalty.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

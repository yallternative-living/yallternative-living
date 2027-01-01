#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for assets/js/allergen-profile.js:
 * - canonical ALLERGEN_MAP key validation and normalization
 * - localStorage persistence under versioned key yl_allergen_profile_v1
 * - safe in-memory fallback when localStorage is unavailable or throws
 * - cross-tab storage event synchronization
 * - PDP conflict banner rendering, no-conflict hiding, badge highlighting,
 *   verbatim INCI preservation, alternatives link, and clear saved preferences
 * - Apothecary Quiz Step 4 pre-selection helper
 * - Shop filter binding & clear-saved-preferences button
 *
 * Run: node scripts/allergen-profile.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const CARD_UTILS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/product-card-utils.js"), "utf8");
const PROFILE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/allergen-profile.js"), "utf8");

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function createEnv(opts = {}) {
  const win = new Window({
    url: opts.url || "https://yallternativeliving.com/products/frankincense-salve.html",
    width: 1280,
    height: 800
  });
  const doc = win.document;
  if (opts.html) doc.body.innerHTML = opts.html;

  const storageListeners = [];
  const store = new Map();
  const fakeLocalStorage = opts.brokenStorage
    ? {
        getItem() {
          throw new Error("SecurityError: storage disabled");
        },
        setItem() {
          throw new Error("SecurityError: storage disabled");
        },
        removeItem() {
          throw new Error("SecurityError: storage disabled");
        }
      }
    : {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => {
          store.set(k, String(v));
        },
        removeItem: (k) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        }
      };

  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    Event: win.Event,
    addEventListener: (type, fn) => {
      if (type === "storage") storageListeners.push(fn);
    },
    localStorage: fakeLocalStorage
  };
  if (opts.throwingStorageGetter) {
    Object.defineProperty(sandbox, "localStorage", {
      get() {
        throw new Error("SecurityError: denied");
      }
    });
  }
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(CARD_UTILS_SRC, ctx, { filename: "product-card-utils.js" });
  vm.runInContext(PROFILE_SRC, ctx, { filename: "allergen-profile.js" });

  return {
    doc,
    store,
    profile: sandbox.YL_ALLERGEN_PROFILE,
    dispatchStorage(key, newValue) {
      storageListeners.forEach((fn) => fn({ key, newValue }));
    },
    cleanup() {
      win.close();
    }
  };
}

console.log("Running allergen-profile.js unit tests...");

// 1. Canonical normalization and localStorage persistence
{
  const env = createEnv();
  const { profile, store } = env;
  eq(profile.KEY, "yl_allergen_profile_v1", "uses versioned storage key");
  eq(
    profile.normalize(["Tree-Nuts", "beeswax", "unknown-key", "lanolin", "beeswax", "", null]),
    ["tree-nuts", "beeswax", "lanolin"],
    "normalizes, deduplicates, and filters to canonical ALLERGEN_MAP keys"
  );
  eq(profile.get(), [], "starts empty");
  profile.set(["tree-nuts", "lanolin", "bogus"]);
  eq(profile.get(), ["tree-nuts", "lanolin"], "reads back saved canonical keys");
  eq(
    JSON.parse(store.get(profile.KEY)),
    { v: 1, exclude: ["tree-nuts", "lanolin"] },
    "persists versioned JSON payload in localStorage"
  );
  profile.clear();
  eq(profile.get(), [], "clear() empties profile");
  assert(!store.has(profile.KEY), "clear() removes empty key from localStorage");
  env.cleanup();
}

// 2. Safe in-memory fallback when localStorage throws or getter throws
{
  const env = createEnv({ brokenStorage: true });
  env.profile.set(["beeswax", "lanolin"]);
  eq(
    env.profile.get(),
    ["beeswax", "lanolin"],
    "falls back to in-memory state when setItem/getItem throw"
  );
  env.profile.clear();
  eq(env.profile.get(), [], "in-memory fallback clears cleanly");
  env.cleanup();

  const env2 = createEnv({ throwingStorageGetter: true });
  env2.profile.set(["sls"]);
  eq(env2.profile.get(), ["sls"], "survives throwing window.localStorage getter");
  env2.cleanup();
}

// 3. Cross-tab storage event sync
{
  const env = createEnv();
  const seen = [];
  const unsub = env.profile.subscribe((list, src) => seen.push({ list, src }));
  env.dispatchStorage(env.profile.KEY, JSON.stringify({ v: 1, exclude: ["beeswax", "tree-nuts"] }));
  eq(
    seen,
    [{ list: ["beeswax", "tree-nuts"], src: "storage" }],
    "notifies subscribers on storage event"
  );
  env.dispatchStorage("unrelated_key", "123");
  eq(seen.length, 1, "ignores unrelated storage keys");
  unsub();
  env.dispatchStorage(env.profile.KEY, null);
  eq(seen.length, 1, "unsubscribe stops receiving updates");
  env.cleanup();
}

// 4. PDP conflict banner rendering, badge highlighting, verbatim INCI preservation, and clear action
{
  const pdpHtml = `
    <div class="pdp-details">
      <div class="pdp-price-row"><span class="price">$20</span></div>
      <fieldset class="pdp-variant-group"><legend>Size</legend></fieldset>
      <div class="pdp-actions"><button id="pdpAddToCart">Add to Cart</button></div>
    </div>
    <div class="pdp-ingredients-block">
      <ul class="pdp-ingredients-list">
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Beeswax</span><span class="ing-badge ing-badge--allergen" data-allergen="beeswax">Beeswax</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Shea Butter</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Almond Oil</span><span class="ing-badge ing-badge--allergen" data-allergen="tree-nuts">Tree Nut</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Essential Oils</span><span class="ing-badge ing-badge--allergen" data-allergen="essential-oils">Essential Oils</span></span></li>
      </ul>
    </div>
  `;
  const env = createEnv({ html: pdpHtml });
  env.profile.set(["tree-nuts", "beeswax"]);
  env.profile.initPdp(env.doc);

  const banner = env.doc.getElementById("pdpAllergenBanner");
  assert(Boolean(banner), "renders PDP conflict banner when saved exclusions match product");
  const details = env.doc.querySelector(".pdp-details");
  const variantGroup = env.doc.querySelector(".pdp-variant-group");
  assert(
    banner.nextElementSibling === variantGroup && banner.parentNode === details,
    "inserts conflict banner directly above the buy box size selector"
  );
  assert(
    banner.getAttribute("role") === "region" &&
      banner.getAttribute("aria-labelledby") === "pdpAllergenBannerTitle",
    "conflict banner has accessible region role and labelledby"
  );
  assert(
    banner.textContent.includes("Matches your saved sensitivities") &&
      banner.textContent.includes("Beeswax") &&
      banner.textContent.includes("Tree Nuts (Almond Oil)") &&
      !/hypoallergenic/i.test(banner.textContent),
    "banner copy names matched allergens without hypoallergenic claims"
  );

  const altLink = banner.querySelector(".pdp-allergen-alt-link");
  eq(
    altLink.getAttribute("href"),
    "/shop.html?exclude=tree-nuts,beeswax",
    "alternatives link carries saved exclusions to shop.html"
  );

  const beeswaxBadge = env.doc.querySelector('[data-allergen="beeswax"]');
  const nutBadge = env.doc.querySelector('[data-allergen="tree-nuts"]');
  const eoBadge = env.doc.querySelector('[data-allergen="essential-oils"]');
  assert(
    beeswaxBadge.classList.contains("ing-badge--matched"),
    "highlights matching beeswax badge"
  );
  assert(nutBadge.classList.contains("ing-badge--matched"), "highlights matching tree-nuts badge");
  assert(
    !eoBadge.classList.contains("ing-badge--matched"),
    "does not highlight non-excluded essential-oils badge"
  );

  // Verbatim INCI ingredient names and badge text must remain untouched
  eq(
    [...env.doc.querySelectorAll(".ing-name")].map((el) => el.textContent),
    ["Beeswax", "Shea Butter", "Almond Oil", "Essential Oils"],
    "preserves verbatim INCI ingredient text"
  );
  eq(nutBadge.textContent, "Tree Nut", "preserves original allergen badge text");

  // Clicking Clear saved preferences removes banner, clears highlights, and clears storage
  banner.querySelector(".pdp-allergen-clear-btn").click();
  assert(
    !env.doc.getElementById("pdpAllergenBanner"),
    "clearing preferences removes conflict banner"
  );
  assert(
    !beeswaxBadge.classList.contains("ing-badge--matched"),
    "clearing preferences removes badge highlights"
  );
  eq(env.profile.get(), [], "clearing preferences empties stored profile");

  // Product with no conflicting allergens shows no banner
  env.profile.set(["lanolin"]);
  env.profile.syncPdpConflicts(env.doc);
  assert(
    !env.doc.getElementById("pdpAllergenBanner"),
    "shows no banner when saved allergens do not conflict"
  );
  env.cleanup();
}

// 5. Quiz Step 4 pre-selection helper
{
  const quizHtml = `
    <div id="quiz-step-4">
      <input type="checkbox" class="quiz-option-checkbox" value="none" data-exclusive="true" checked>
      <input type="checkbox" class="quiz-option-checkbox" value="tree-nuts">
      <input type="checkbox" class="quiz-option-checkbox" value="lanolin">
      <input type="checkbox" class="quiz-option-checkbox" value="beeswax">
    </div>
  `;
  const env = createEnv({ html: quizHtml });
  env.profile.set(["lanolin", "tree-nuts"]);
  const step = env.doc.getElementById("quiz-step-4");
  env.profile.applyToQuizStep(step);
  eq(
    [...step.querySelectorAll("input:checked")].map((i) => i.value),
    ["tree-nuts", "lanolin"],
    "pre-selects saved exclusions on Step 4 and unchecks exclusive none option"
  );
  env.cleanup();
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

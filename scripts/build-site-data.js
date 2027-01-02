#!/usr/bin/env node
/* ==========================================================
   Y'ALLTERNATIVE LIVING -- SEO/data build script
   ----------------------------------------------------------
   Regenerates every file on this site that's DERIVED from the four
   canonical source files in assets/data/ -- products.json, events.json,
   site-reviews.json, and content.json -- so adding, editing, or removing
   a product, event, review, or bit of page wording propagates
   everywhere automatically instead of requiring hand-edits in five
   different files.

   assets/data/products.json is plain JSON on purpose: it's the file
   Savanna's product editor (Sveltia CMS, see admin/config.yml and
   docs/DEVELOPMENT.md section 20) commits to directly, and a CMS can't write into
   a hand-rolled JS file with a `window.YL_PRODUCTS = ...` wrapper
   around it. (Until mid-2026 this direction was reversed -- products-
   data.js was upstream and this script generated products.json FROM
   it. Flipped once the CMS needed a plain-JSON file to edit; if you're
   reading old notes that say to edit products-data.js directly, that's
   now stale -- edit products.json instead, by hand or via the CMS.)

   Run this any time you:
   - add/edit/remove a product, bundle, or FAQ entry in products.json
     (by hand, or by merging a commit the CMS made)
   - change a price
   - add/edit a page and want it in the sitemap
   This ALSO now runs automatically as part of every real deploy (see
   netlify.toml) --
   see docs/DEVELOPMENT.md section 20 for why that became necessary once a CMS
   commit could update products.json without a human remembering to
   run this script by hand first.

   Usage (from the repository root):
     node scripts/build-site-data.js

   What it regenerates:
   1. assets/js/products-data.js, events-data.js, site-reviews-data.js,
      content-data.js, journal-data.js, social-feed-data.js, search-data.js,
      and locales-data.js / locales/*.js (`window.YL_* = ...` wrappers around
      the canonical JSON, for pages that load them as plain <script> tags with
      zero build step -- see the note at each file's own top; never hand-edit
      these, they're 100% generated)
   2. Bundle referential-integrity check (every bundle's productIds must
      resolve to a real product -- fails the build loudly if not)
   3. shop.html's Product/ItemList JSON-LD block, plus generated
      products/*.html and journal/*.html pages
   4. faq.html's FAQPage JSON-LD + visible FAQ prose, and shop.html's
      5-question FAQ accordion + matching FAQPage JSON-LD (both generated from
      products.json's "faq" array)
   5. index.html/about.html's page copy (hero headline/text, About's
      story) -- generated from content.json, filled into the
      <!--YL:page.key-->...<!--/YL:page.key--> markers in each page
   5b. every page's <footer> -- one canonical copy in
      assets/data/footer.html, replaced into every page so the footer
      is edit-once instead of duplicated across every HTML file
   6. sitemap.xml
   7. robots.txt (its Sitemap: line always matches DOMAIN below)
   8. llms.txt, llms-full.txt, feed.xml, and merchant-feed.xml
   9. Once a real DOMAIN is set below (see step 7 in the script itself):
      turns on every page's canonical link + og:url tag, and updates
      every JSON-LD @id/url/image/
      breadcrumb entry, across every page in one pass -- no more
      manual find-and-replace across the whole site to go live.

   It never touches product PHOTOS -- those still need to be uploaded
   separately (the CMS's Image field handles this for CMS-added
   products; see docs/DEVELOPMENT.md section 20). Safe to run as many times as you
   want.
   ========================================================== */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const vm = require("vm");
/* The Markdown renderer for journal post text -- the SAME file journal.html
   loads in the browser, so a post renders identically on its static page
   and in the in-page fallback (see the header of assets/js/markdown.js). */
const { renderMarkdown, markdownToPlainText } = require("../assets/js/markdown.js");
/* The first-party analytics paths. Shared with build-security-headers.js,
   which emits the proxy rules these paths depend on -- a mismatch between the
   two would load a tracker that posts into a 404, so they come from one file.
   scripts/analytics.test.js asserts the emitted tag and the emitted rules
   still agree. */
const { ANALYTICS_LOADER_PATH } = require("./lib/analytics-proxy");
const { extractJsLiterals } = require("./lib/js-literals");
const {
  escapeHtml,
  truncateForMeta,
  productImageSrc,
  TOP_PAGES
} = require("./lib/site-metadata.js");
const cmsRules = require("../admin/cms-validation-rules.js");
const { workshopSellsOnSite } = require("../assets/js/workshop-utils.js");
const { getEasternOffsetForDate } = require("../assets/js/event-time-utils.js");
const {
  resolveVariantSalePricing,
  getMatchingVolumeRule,
  getUnitPricing
} = require("../assets/js/product-card-utils.js");
const scentAlternatives = require("../assets/js/scent-alternatives.js");
/* Shared variant-attribute mapper used by both this static build and the
   live Cloudflare Worker feed (workers/routes/live-feeds.js). */
const {
  VARIANT_OVERRIDE_KEYS,
  VARIANT_DIMENSION_REGISTRY,
  resolveVariantDimension,
  resolveVariantOptionAttrs,
  variantFeedId
} = require("../workers/state/merchant-variants.js");
const ROOT = path.join(__dirname, "..");

/* Read + parse one of the canonical assets/data/*.json source files.
   A bare JSON.parse() on a file the CMS (or a hand-edit) broke throws
   "SyntaxError: Unexpected token } in JSON at position 1234" with no
   filename -- useless to a non-developer staring at a failed deploy
   log. This wraps every source read so a malformed file instead fails
   with the exact file name, the human-readable parser message, and a
   pointer at what to do. It still exits non-zero (the build MUST stop
   so nothing half-written ships), but now the log actually says which
   file to fix. The last-known-good deploy keeps serving in the
   meantime -- a broken commit can't take the live site down, only
   block the next publish until the JSON is valid again. */
function readJson(relPath, root = ROOT) {
  const full = path.join(root, relPath);
  let raw;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch (e) {
    console.error("\n[build] Could not read " + relPath + ": " + e.message);
    process.exit(1);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error(
      "\n[build] " +
        relPath +
        " is not valid JSON and the build can't continue.\n" +
        "        Parser said: " +
        e.message +
        "\n" +
        "        Most likely a stray comma, quote, or bracket from a hand-edit.\n" +
        "        The live site is unaffected -- it keeps serving the last good\n" +
        "        version until this file is valid again. (Editing through /admin\n" +
        "        instead of by hand avoids this: the editor writes valid JSON for you.)\n"
    );
    process.exit(1);
  }
}

/* Journal posts are one JSON file each in assets/data/journal/ -- a Sveltia
   folder collection, so /admin shows a real post list with a "New post"
   button instead of one giant file. The FILE NAME is the post id (the CMS
   names a new file from its title); an `id` key inside a file is ignored so
   a renamed file can never disagree with itself. The page title and lede
   live in content.json's `journal` key, edited under "Site Images & Page
   Wording". Posts come back newest first so journal.html, feed.xml and the
   search index read like a blog without each sorting on its own. */
/* Whether `git log` can answer "when did this file last change?" truthfully.

   A SHALLOW clone is the trap this guards. git is present and answers every
   query, so the naive check ("did git return a date?") passes -- but a file
   whose real last change sits below the graft point reports the boundary
   commit's date instead of its own. Every page then resolves to the same
   date, which is precisely the all-32-entries-identical state the sitemap's
   lastmod block was written to escape (live audit 2026-09-02, L-1). It fails
   silently and it looks plausible, which is the worst combination.

   This is not a local-checkout curiosity. Netlify's build clone is shallow
   and the deploy runs scripts/build-site-data.js, so the published sitemap
   takes this path; so does CI, and so does any agent container. Every
   committed revision of sitemap.xml carries exactly one distinct date.

   Treat an incomplete history as "git cannot answer" and fall back, rather
   than trusting a number that is wrong. Not a repository at all (a tarball
   export) lands here too, which is the behaviour that was already intended. */
let gitHistoryComplete = null;
function gitHistoryIsComplete() {
  if (gitHistoryComplete !== null) return gitHistoryComplete;
  try {
    const shallow = require("child_process")
      .execSync("git rev-parse --is-shallow-repository", {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      })
      .trim();
    // Old git answers with the .git/shallow path instead of a boolean; any
    // answer that is not a plain "false" is treated as not-complete.
    gitHistoryComplete = shallow === "false";
  } catch (e) {
    gitHistoryComplete = false;
  }
  return gitHistoryComplete;
}

const JOURNAL_DIR = "assets/data/journal";
function listJournalFiles(root = ROOT) {
  const dir = path.join(root, JOURNAL_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(function (f) {
      return f.endsWith(".json");
    })
    .sort()
    .map(function (f) {
      return JOURNAL_DIR + "/" + f;
    });
}
const PRODUCTS_DATA_DIR = "assets/data/products";
/* A product id becomes a file name (products/<id>.html), a URL and a cart
   key, so it is restricted to a lowercase slug. Anything else -- a slash, a
   dot segment, a space, upper case -- fails the build with the file named: a
   committed id of "../admin/index" would otherwise be written straight over
   admin/index.html by the product-page pass. */
const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
function validateProductId(id, source) {
  if (typeof id !== "string" || !PRODUCT_ID_RE.test(id)) {
    throw new Error(
      "[build] " +
        source +
        ": product id " +
        JSON.stringify(id) +
        " is not a valid slug. Ids may only contain lowercase letters, digits and dashes " +
        "(1-81 characters, starting with a letter or digit) because the id becomes the " +
        "products/<id>.html file name."
    );
  }
  return id;
}
function listProductFiles(root = ROOT) {
  const dir = path.join(root, PRODUCTS_DATA_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(function (f) {
      return f.endsWith(".json");
    })
    .sort()
    .map(function (f) {
      return PRODUCTS_DATA_DIR + "/" + f;
    });
}
/* ---------- Stock counted per size ----------
   The rule lives in workers/state/stock-units.js (read its header): a product
   is OPTION-COUNTED when every one of its options carries a whole-number
   `stock`. This is the build's copy of that rule, and cart.js carries the
   drawer's; scripts/stock-units.test.js drives all three with one set of
   fixtures so they cannot drift.

   normalizeOptionStock() runs on the catalogue in memory, AFTER products.json
   is written (the Worker reads that file raw and applies the rule itself), so
   everything this script generates -- the pages, the JSON-LD, the feeds, the
   search index, products-data.js -- sees an option-counted product the way
   every existing reader already understands a product:
     - `stock` is what is left across the sizes still on sale, so "Sold out"
       and "Only 3 left" mean the whole product, as they always did;
     - a size whose count is 0 is `soldOut`, exactly as if the owner had
       flipped its switch (`countSoldOut` marks that it came from the count,
       so a live restock can switch it back on; a switch the owner flipped by
       hand stays off);
     - `stockByOption: true` tells the client to cap and badge by the size
       the shopper picks. */
function stockOptionKey(label) {
  return String(label === null || label === undefined ? "" : label)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
function isOptionCounted(p) {
  const options = p && p.variants && p.variants.options;
  if (!Array.isArray(options) || !options.length) return false;
  const seen = new Set();
  for (const o of options) {
    if (!o || typeof o.label !== "string") return false;
    const key = stockOptionKey(o.label);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    if (typeof o.stock !== "number" || !Number.isFinite(o.stock)) return false;
  }
  return true;
}
function normalizeOptionStock(products) {
  (products || []).forEach(function (p) {
    if (!isOptionCounted(p)) return;
    let total = 0;
    p.variants.options.forEach(function (o) {
      o.stock = Math.max(0, Math.floor(o.stock));
      if (o.stock === 0 && !o.soldOut) {
        o.soldOut = true;
        o.countSoldOut = true;
      }
      if (!o.soldOut) total += o.stock;
    });
    p.stock = total;
    p.stockByOption = true;
  });
  return products;
}
/* The count behind the quantity cap and the "Only N left" line a page is
   built with: the size it pre-selects (the first one on sale) when sizes are
   counted separately, else the product's own. main.js re-reads it when the
   shopper picks another size. */
function selectedStock(p) {
  if (p && p.stockByOption === true) {
    const open = p.variants.options.find(function (o) {
      return o && !o.soldOut;
    });
    return open ? open.stock : 0;
  }
  return p ? p.stock : undefined;
}

/* Pure, non-mutating projection of the canonical catalog for window.YL_PRODUCTS.
   Omits build-only keys (top-level faq, product etsyUrl and ritualTitle, empty
   description, null originalPrice) and lazy-loaded fields (usageGuide,
   scentProfile, and pairsWith emitted in assets/js/products-details-data.js;
   keywords emitted in assets/js/search-data.js) so later build steps still
   read the full CATALOG while every storefront page ships a smaller core JS
   bundle. */
function projectClientCatalog(catalog) {
  if (!catalog || typeof catalog !== "object") return catalog;
  const out = {};
  Object.keys(catalog).forEach(function (key) {
    if (key === "faq") return;
    if (key === "products" && Array.isArray(catalog.products)) {
      out.products = catalog.products.map(function (p) {
        if (!p || typeof p !== "object") return p;
        const proj = {};
        Object.keys(p).forEach(function (pk) {
          if (
            pk === "etsyUrl" ||
            pk === "ritualTitle" ||
            pk === "usageGuide" ||
            pk === "scentProfile" ||
            pk === "keywords" ||
            pk === "pairsWith"
          ) {
            return;
          }
          if (pk === "description" && p[pk] === "") return;
          if (pk === "originalPrice" && p[pk] === null) return;
          proj[pk] = p[pk];
        });
        if (
          p.scentProfile &&
          typeof p.scentProfile.intensity === "string" &&
          p.scentProfile.intensity.trim()
        ) {
          proj.intensity = p.scentProfile.intensity.trim();
        }
        return proj;
      });
    } else {
      out[key] = catalog[key];
    }
  });
  return out;
}

/* Pure, non-mutating projection of lazy product details (scentProfile,
   usageGuide.storage, and pairsWith) keyed by product id for
   window.YL_PRODUCT_DETAILS. Omits products that have none of these fields
   so the companion script stays small. */
function projectProductDetails(catalog) {
  const out = {};
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.products)) return out;
  catalog.products.forEach(function (p) {
    if (!p || typeof p !== "object" || typeof p.id !== "string" || !p.id) return;
    const entry = {};
    if (p.scentProfile && typeof p.scentProfile === "object") {
      entry.scentProfile = Object.assign({}, p.scentProfile);
    }
    if (
      p.usageGuide &&
      typeof p.usageGuide.storage === "string" &&
      p.usageGuide.storage.length > 0
    ) {
      entry.storage = p.usageGuide.storage;
    }
    if (Array.isArray(p.pairsWith) && p.pairsWith.length > 0) {
      entry.pairsWith = p.pairsWith.slice();
    }
    if (Object.keys(entry).length > 0) {
      out[p.id] = entry;
    }
  });
  return out;
}

const CANONICAL_ALLERGENS = [
  "tree-nuts",
  "beeswax",
  "baking-soda",
  "essential-oils",
  "lanolin",
  "sls"
];

const ALLERGEN_INGREDIENT_RULES = [
  {
    key: "tree-nuts",
    re: /\balmond\b|\btree\s*nuts?\b|\bprunus\s+amygdalus\b|\bwalnut\b|\bjuglans\b|\bhazelnut\b|\bcorylus\b|\bmacadamia\b|\bpecan\b|\bcarya\b|\bcashew\b|\banacardium\b|\bpistachio\b|\bbrazil\s+nut\b|\bbertholletia\b|\bkukui\b/i
  },
  { key: "beeswax", re: /\bbeeswax\b|\bcera\s+alba\b/i },
  { key: "baking-soda", re: /\bbaking\s+soda\b|\bsodium\s+bicarbonate\b/i },
  {
    key: "essential-oils",
    re: /\bessential\s+oils?\b|\b(?:lavender|lavandula(?:\s+[a-z]+)?|peppermint|mentha(?:\s+[a-z]+)?|eucalyptus|tea\s+tree|melaleuca(?:\s+[a-z]+)?|rosemary|rosmarinus(?:\s+[a-z]+)?|frankincense|boswellia(?:\s+[a-z]+)?|cedarwood|lemongrass|citronella|patchouli|clary\s+sage|bergamot|ylang|chamomile|geranium|vetiver|pine|fir|sweet\s+orange|lemon|grapefruit|clove|cinnamon|spearmint|wintergreen)\s+(?:essential\s+)?oil\b/i
  },
  { key: "lanolin", re: /\blanolin\b|\badeps\s+lanae\b|\bwool\s+wax\b/i },
  { key: "sls", re: /\bsodium\s+lauryl\s+sulfate\b|\bsodium\s+dodecyl\s+sulfate\b|\bsls\b/i }
];

const NON_TOPICAL_CATEGORIES = new Set(["apparel", "gift-cards"]);

const INGREDIENT_CROSS_REFS = {
  "Almond Oil": ["Sweet Almond Oil"],
  "Sweet Almond Oil": ["Almond Oil"],
  Calendula: ["Calendula Infused Oil"],
  "Calendula Infused Oil": ["Calendula"],
  "Cane Sugar": ["Sugar"],
  Sugar: ["Cane Sugar"],
  "Coconut Oil": ["Fractionated Coconut Oil"],
  "Fractionated Coconut Oil": ["Coconut Oil"],
  "Dried Lavender": ["Dried Lavender Buds"],
  "Dried Lavender Buds": ["Dried Lavender"],
  Fragrance: ["Skin-Safe Fragrance", "Fragrance & Essential Oils"],
  "Skin-Safe Fragrance": ["Fragrance"],
  "Fragrance & Essential Oils": ["Fragrance", "Essential Oils"],
  "Essential Oils": ["Fragrance & Essential Oils"],
  Glycerin: ["Vegetable Glycerin"],
  "Vegetable Glycerin": ["Glycerin"],
  "Himalayan Pink Salt": ["Pink Himalayan Salt"],
  "Pink Himalayan Salt": ["Himalayan Pink Salt"],
  "Vitamin E": ["Vitamin E Oil"],
  "Vitamin E Oil": ["Vitamin E"]
};

function slugifyIngredient(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loadIngredientGlossary(root) {
  const base = root || ROOT;
  const full = path.join(base, "assets/data/ingredient-glossary.json");
  if (!fs.existsSync(full)) return { allergens: {}, entries: {}, _lowerMap: {}, _keyMap: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8"));
    const entries = raw && typeof raw.entries === "object" ? raw.entries : {};
    const _lowerMap = {};
    const _keyMap = {};
    Object.keys(entries).forEach(function (k) {
      const lower = k.toLowerCase();
      _lowerMap[lower] = entries[k];
      _keyMap[lower] = k;
    });
    return {
      allergens: raw && typeof raw.allergens === "object" ? raw.allergens : {},
      entries: entries,
      _lowerMap: _lowerMap,
      _keyMap: _keyMap
    };
  } catch {
    return { allergens: {}, entries: {}, _lowerMap: {}, _keyMap: {} };
  }
}

function lookupGlossaryEntry(rawIngredient, glossary) {
  if (!glossary) return { key: "", slug: "", note: "" };
  let lowerMap = glossary._lowerMap;
  let keyMap = glossary._keyMap;
  if (!lowerMap || !keyMap) {
    const entries = glossary.entries || {};
    lowerMap = {};
    keyMap = {};
    Object.keys(entries).forEach(function (k) {
      const lower = k.toLowerCase();
      lowerMap[lower] = entries[k];
      keyMap[lower] = k;
    });
  }
  const raw = String(rawIngredient || "").trim();
  const lower = raw.toLowerCase();
  if (lowerMap[lower]) {
    const canonical = keyMap[lower] || raw;
    return { key: canonical, slug: slugifyIngredient(canonical), note: lowerMap[lower] };
  }
  const base = lower.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (base && lowerMap[base]) {
    const canonicalBase = keyMap[base] || raw.replace(/\s*\([^)]*\)\s*$/, "").trim();
    return {
      key: canonicalBase,
      slug: slugifyIngredient(canonicalBase),
      note: lowerMap[base]
    };
  }
  return { key: "", slug: "", note: "" };
}

function annotateIngredient(rawIngredient, options) {
  const opts = options || {};
  const glossary = opts.glossary || { allergens: {}, entries: {} };
  const text = String(rawIngredient || "");
  const allergens = [];
  if (opts.isTopical) {
    const labels = (glossary && glossary.allergens) || {};
    ALLERGEN_INGREDIENT_RULES.forEach(function (rule) {
      if (rule.re.test(text)) {
        allergens.push({ key: rule.key, label: labels[rule.key] || rule.key });
      }
    });
  }
  const matched = lookupGlossaryEntry(text, glossary);
  return {
    text: text,
    allergens: allergens,
    note: matched.note,
    baseName: matched.key,
    slug: matched.slug
  };
}

function buildClientIngredientGlossary(catalog, glossary) {
  const g = glossary || { allergens: {}, entries: {} };
  const allergens = Object.assign({}, g.allergens || {});
  const items = {};
  const products = (catalog && Array.isArray(catalog.products) && catalog.products) || [];
  products.forEach(function (p) {
    if (!p || !Array.isArray(p.ingredients)) return;
    const cat = String(p.category || "")
      .trim()
      .toLowerCase();
    const isTopical =
      !NON_TOPICAL_CATEGORIES.has(cat) && resolveIngredientsLabel(p) !== "Materials";
    p.ingredients.forEach(function (ing) {
      const raw = String(ing || "").trim();
      if (!raw) return;
      const key = raw.toLowerCase();
      const ann = annotateIngredient(raw, { isTopical: isTopical, glossary: g });
      if (!ann.allergens.length && !ann.note) return;
      const existing = items[key] || {};
      if (ann.allergens.length) {
        existing.a = ann.allergens.map(function (a) {
          return a.key;
        });
      }
      if (ann.note && !existing.n) existing.n = ann.note;
      if (ann.slug && !existing.s) existing.s = ann.slug;
      if (ann.baseName && !existing.b) existing.b = ann.baseName;
      items[key] = existing;
    });
  });
  return { allergens: allergens, items: items };
}

function buildIngredientDirectoryData(catalog, glossary) {
  const g = glossary || { allergens: {}, entries: {} };
  const allergenLabels = Object.assign({}, g.allergens || {});
  const entryMap = g.entries || {};
  const entryKeys = Object.keys(entryMap).sort(function (a, b) {
    return a.localeCompare(b, "en", { sensitivity: "base" });
  });

  const byKey = {};
  entryKeys.forEach(function (name) {
    byKey[name] = {
      name: name,
      slug: slugifyIngredient(name),
      letter: name.charAt(0).toUpperCase(),
      definition: String(entryMap[name] || "").trim(),
      allergenKeys: new Set(),
      products: []
    };
  });

  const products = (catalog && Array.isArray(catalog.products) && catalog.products) || [];
  products.forEach(function (p) {
    if (!p || !p.id || !Array.isArray(p.ingredients)) return;
    const cat = String(p.category || "")
      .trim()
      .toLowerCase();
    const isTopical =
      !NON_TOPICAL_CATEGORIES.has(cat) && resolveIngredientsLabel(p) !== "Materials";
    p.ingredients.forEach(function (rawIng) {
      const ann = annotateIngredient(rawIng, { isTopical: isTopical, glossary: g });
      if (!ann.baseName || !byKey[ann.baseName]) return;
      const record = byKey[ann.baseName];
      if (
        !record.products.some(function (item) {
          return item.id === p.id;
        })
      ) {
        record.products.push({ id: p.id, name: p.name || p.id });
      }
      ann.allergens.forEach(function (a) {
        record.allergenKeys.add(a.key);
      });
    });
  });

  const allergenFirstSlug = {};
  const allergenCounts = {};
  Object.keys(allergenLabels).forEach(function (k) {
    allergenCounts[k] = 0;
  });

  const entries = entryKeys.map(function (name) {
    const rec = byKey[name];
    rec.products.sort(function (a, b) {
      return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
    });
    const allergens = Object.keys(allergenLabels)
      .filter(function (k) {
        return rec.allergenKeys.has(k);
      })
      .map(function (k) {
        allergenCounts[k] = (allergenCounts[k] || 0) + 1;
        if (!allergenFirstSlug[k]) allergenFirstSlug[k] = rec.slug;
        return { key: k, label: allergenLabels[k] };
      });
    const crossRefs = (INGREDIENT_CROSS_REFS[name] || [])
      .filter(function (refName) {
        return Boolean(byKey[refName]);
      })
      .map(function (refName) {
        return { name: refName, slug: byKey[refName].slug };
      });
    return {
      name: rec.name,
      slug: rec.slug,
      letter: rec.letter,
      definition: rec.definition,
      allergens: allergens,
      products: rec.products,
      crossRefs: crossRefs
    };
  });

  const sectionsMap = {};
  entries.forEach(function (entry) {
    if (!sectionsMap[entry.letter]) sectionsMap[entry.letter] = [];
    sectionsMap[entry.letter].push(entry);
  });

  const allergenSummary = Object.keys(allergenLabels).map(function (k) {
    return {
      key: k,
      label: allergenLabels[k],
      count: allergenCounts[k] || 0,
      firstSlug: allergenFirstSlug[k] || ""
    };
  });

  return {
    totalCount: entries.length,
    entries: entries,
    sectionsMap: sectionsMap,
    allergenSummary: allergenSummary
  };
}

function renderIngredientsPageHtml(catalog, glossary, domain, ctx) {
  const c = ctx || {};
  const manifest = c.manifest || null;
  const dir = buildIngredientDirectoryData(catalog, glossary);
  const pageUrl = domain + "/ingredients.html";
  const pageTitle = "Ingredient Glossary | Y'allternative Living";
  const pageDesc =
    "Plain-English cosmetic definitions for all " +
    dir.totalCount +
    " botanicals, waxes, and minerals at Y'allternative Living, with allergen tags and product links.";
  const ogImage = domain + "/assets/img/og-image.jpg";

  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const azHtml = ALPHABET.map(function (letter) {
    if (dir.sectionsMap[letter] && dir.sectionsMap[letter].length) {
      return (
        '            <li><a class="az-link" data-letter="' +
        letter +
        '" href="#section-' +
        letter +
        '">' +
        letter +
        "</a></li>"
      );
    }
    return (
      '            <li><span class="az-link is-empty" aria-hidden="true">' + letter + "</span></li>"
    );
  }).join("\n");

  const legendItemsHtml = dir.allergenSummary
    .filter(function (a) {
      return a.count > 0 && a.firstSlug;
    })
    .map(function (a) {
      return (
        '        <a class="ingredients-legend-item" href="#' +
        escapeHtml(a.firstSlug) +
        '" data-allergen="' +
        escapeHtml(a.key) +
        '">' +
        escapeHtml(a.label) +
        ' <span aria-hidden="true">(' +
        a.count +
        ")</span></a>"
      );
    })
    .join("\n");

  const filterPillsHtml =
    '          <button class="ing-filter-pill active" type="button" data-allergen-filter="all" aria-pressed="true" data-i18n="ingredients.filterAll">All</button>\n' +
    dir.allergenSummary
      .map(function (a) {
        return (
          '          <button class="ing-filter-pill" type="button" data-allergen-filter="' +
          escapeHtml(a.key) +
          '" aria-pressed="false">' +
          escapeHtml(a.label) +
          "</button>"
        );
      })
      .join("\n");

  const sectionsHtml = ALPHABET.filter(function (letter) {
    return dir.sectionsMap[letter] && dir.sectionsMap[letter].length;
  })
    .map(function (letter) {
      const cardsHtml = dir.sectionsMap[letter]
        .map(function (entry) {
          const allergenKeysAttr = entry.allergens
            .map(function (a) {
              return a.key;
            })
            .join(",");
          const badgesHtml = entry.allergens.length
            ? '              <div class="ingredient-card-badges">' +
              entry.allergens
                .map(function (a) {
                  return (
                    '<span class="ing-dir-badge" data-allergen="' +
                    escapeHtml(a.key) +
                    '">' +
                    escapeHtml(a.label) +
                    "</span>"
                  );
                })
                .join("") +
              "</div>\n"
            : "";
          const xrefHtml = entry.crossRefs.length
            ? '            <p class="ingredient-card-xref"><span data-i18n="ingredients.seeAlso">See also:</span> ' +
              entry.crossRefs
                .map(function (ref) {
                  return '<a href="#' + escapeHtml(ref.slug) + '">' + escapeHtml(ref.name) + "</a>";
                })
                .join(", ") +
              "</p>\n"
            : "";
          const foundInHtml = entry.products.length
            ? entry.products
                .map(function (prod) {
                  return (
                    '<a href="/products/' +
                    escapeHtml(prod.id) +
                    '.html">' +
                    escapeHtml(prod.name) +
                    "</a>"
                  );
                })
                .join(" ")
            : "";
          const shopHref = "/shop.html?q=" + encodeURIComponent(entry.name);
          const count = entry.products.length;
          return (
            '          <article class="ingredient-card" id="' +
            escapeHtml(entry.slug) +
            '" data-allergens="' +
            escapeHtml(allergenKeysAttr) +
            '" data-name="' +
            escapeHtml(entry.name.toLowerCase()) +
            '">\n' +
            "            <div>\n" +
            '              <div class="ingredient-card-head">\n' +
            '                <h3 class="ingredient-card-title">' +
            escapeHtml(entry.name) +
            "</h3>\n" +
            badgesHtml +
            "              </div>\n" +
            '              <p class="ingredient-card-def">' +
            escapeHtml(entry.definition) +
            "</p>\n" +
            xrefHtml +
            "            </div>\n" +
            '            <div class="ingredient-card-footer">\n' +
            '              <div class="ingredient-found-in"><span class="ingredient-found-label" data-i18n="ingredients.foundIn">Found in:</span> ' +
            foundInHtml +
            "</div>\n" +
            '              <a class="ingredient-shop-all" href="' +
            escapeHtml(shopHref) +
            '"><span data-i18n="ingredients.shopAll">Shop all</span> (' +
            count +
            ") &rarr;</a>\n" +
            "            </div>\n" +
            "          </article>"
          );
        })
        .join("\n");

      return (
        '      <section class="glossary-letter-section" id="section-' +
        letter +
        '" data-letter="' +
        letter +
        '" aria-labelledby="heading-' +
        letter +
        '">\n' +
        '        <h2 class="glossary-letter-heading" id="heading-' +
        letter +
        '">' +
        letter +
        "</h2>\n" +
        '        <div class="glossary-grid">\n' +
        cardsHtml +
        "\n        </div>\n" +
        "      </section>"
      );
    })
    .join("\n");

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: domain + "/" },
      { "@type": "ListItem", position: 2, name: "Ingredient Glossary", item: pageUrl }
    ]
  };

  const definedTermSetLd = {
    "@context": "https://schema.org",
    "@type": "DefinedTermSet",
    name: "Y'allternative Living Ingredient Glossary",
    description: pageDesc,
    url: pageUrl,
    hasDefinedTerm: dir.entries.map(function (entry) {
      return {
        "@type": "DefinedTerm",
        name: entry.name,
        description: entry.definition,
        url: pageUrl + "#" + entry.slug
      };
    })
  };

  const footerHtml = c.footerInner
    ? '<footer class="site-footer">\n' + c.footerInner + "\n</footer>\n"
    : "";

  return (
    "<!DOCTYPE html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '<meta charset="UTF-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
    '<meta name="mobile-web-app-capable" content="yes">\n' +
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n' +
    '<meta name="apple-mobile-web-app-title" content="Y\'allternative">\n' +
    '<meta name="color-scheme" content="dark light">\n' +
    '<meta name="view-transition" content="same-origin">\n' +
    "<title>" +
    escapeHtml(pageTitle) +
    "</title>\n" +
    '<meta name="description" content="' +
    escapeHtml(pageDesc) +
    '">\n' +
    '<link rel="canonical" href="' +
    escapeHtml(pageUrl) +
    '">\n' +
    '<meta property="og:type" content="website">\n' +
    '<meta property="og:site_name" content="Y\'allternative Living">\n' +
    '<meta property="og:title" content="' +
    escapeHtml(pageTitle) +
    '">\n' +
    '<meta property="og:description" content="' +
    escapeHtml(pageDesc) +
    '">\n' +
    '<meta property="og:image" content="' +
    escapeHtml(ogImage) +
    '">\n' +
    '<meta property="og:url" content="' +
    escapeHtml(pageUrl) +
    '">\n' +
    '<meta name="twitter:card" content="summary_large_image">\n' +
    '<meta name="twitter:title" content="' +
    escapeHtml(pageTitle) +
    '">\n' +
    '<meta name="twitter:description" content="' +
    escapeHtml(pageDesc) +
    '">\n' +
    '<meta name="twitter:image" content="' +
    escapeHtml(ogImage) +
    '">\n' +
    '<link rel="icon" href="assets/img/favicon-32.png" sizes="32x32" type="image/png">\n' +
    '<link rel="icon" href="assets/img/favicon-192.png" sizes="192x192" type="image/png">\n' +
    '<link rel="apple-touch-icon" href="assets/img/apple-touch-icon.png">\n' +
    '<link rel="manifest" href="site.webmanifest">\n' +
    '<meta name="theme-color" content="#c65a6d">\n' +
    "<!--YL:site.umamiPreconnect--><!--/YL:site.umamiPreconnect-->\n" +
    '<link rel="stylesheet" href="assets/css/styles.css?v=2.0">\n' +
    '<link rel="stylesheet" href="assets/css/ingredients.css?v=2.0">\n' +
    '<link rel="stylesheet" href="assets/css/print.css" media="print">\n' +
    "<script>\n" +
    "  // No-flash theme init: runs before paint, before main.js.\n" +
    "  (function(){\n" +
    "    var t = localStorage.getItem('yl-theme');\n" +
    "    if(!t){ t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }\n" +
    "    document.documentElement.setAttribute('data-theme', t);\n" +
    "  })();\n" +
    "</script>\n" +
    "<!--YL:site.umamiWebsiteId--><!--/YL:site.umamiWebsiteId-->\n" +
    '<script type="application/ld+json">\n' +
    escapeJsonForScript(JSON.stringify(breadcrumbLd, null, 2)) +
    "\n</script>\n" +
    '<script type="application/ld+json">\n' +
    escapeJsonForScript(JSON.stringify(definedTermSetLd, null, 2)) +
    "\n</script>\n" +
    "<!--YL:featureStyles--><!--/YL:featureStyles-->\n" +
    "</head>\n" +
    "<body>\n" +
    '<a href="#main-content" class="skip-link">Skip to main content</a>\n' +
    renderSiteHeaderHtml(manifest, { enableJournal: !!c.enableJournal }) +
    '<main id="main-content">\n' +
    '  <div class="page-hero ingredients-hero">\n' +
    '    <div class="container">\n' +
    '      <nav class="breadcrumb-nav" aria-label="Breadcrumb">\n' +
    '        <p class="breadcrumb"><a href="/">Home</a> / <span aria-current="page" data-i18n="ingredients.title">Ingredient Glossary</span></p>\n' +
    "      </nav>\n" +
    '      <p class="eyebrow"><span data-i18n="ingredients.eyebrowPrefix">Full Transparency</span> &middot; ' +
    dir.totalCount +
    ' <span data-i18n="ingredients.eyebrowUnit">Ingredients</span></p>\n' +
    '      <h1 data-i18n="ingredients.title">Ingredient Glossary</h1>\n' +
    '      <p class="lede" data-i18n="ingredients.lede">Plain-English cosmetic definitions for every botanical, butter, wax, and mineral used across the shop.</p>\n' +
    '      <p class="ingredients-disclaimer" data-i18n="ingredients.disclaimer">Handmade self-care, not medicine. Nothing sold here is intended to diagnose, treat, cure, or prevent any condition.</p>\n' +
    '      <div class="ingredients-legend" role="region" aria-label="Allergen badge legend">\n' +
    '        <span class="ingredients-legend-label" data-i18n="ingredients.allergenLegend">Allergen badges:</span>\n' +
    legendItemsHtml +
    "\n      </div>\n" +
    "    </div>\n" +
    "  </div>\n" +
    '  <section class="ingredients-utility" aria-label="Filter and browse ingredients">\n' +
    '    <div class="container ingredients-utility-inner">\n' +
    '      <div class="ingredients-filter-bar" id="ingredientsFilterBar" hidden>\n' +
    '        <div class="ingredients-search-wrap">\n' +
    '          <label class="sr-only" for="ingredientSearchInput" data-i18n="ingredients.searchLabel">Filter ingredients</label>\n' +
    '          <svg class="ingredients-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>\n' +
    '          <input class="ingredients-search-input" id="ingredientSearchInput" name="ingredient_q" type="search" placeholder="Filter ingredients..." autocomplete="off">\n' +
    "        </div>\n" +
    '        <div class="ingredients-allergen-pills" role="group" aria-label="Filter by allergen">\n' +
    filterPillsHtml +
    "\n        </div>\n" +
    '        <p class="ingredients-filter-status" id="ingredientsFilterStatus" role="status" aria-live="polite">Showing ' +
    dir.totalCount +
    " of " +
    dir.totalCount +
    " ingredients</p>\n" +
    "      </div>\n" +
    '      <nav class="az-jump-nav" aria-label="Alphabetical Jump Bar">\n' +
    '        <ul class="az-jump-list">\n' +
    azHtml +
    "\n        </ul>\n" +
    "      </nav>\n" +
    "    </div>\n" +
    "  </section>\n" +
    '  <div class="container ingredients-directory">\n' +
    sectionsHtml +
    '\n    <div class="ingredients-empty" id="ingredientsEmptyState" hidden>\n' +
    '      <p class="ingredients-empty-title" data-i18n="ingredients.emptyTitle">No matching ingredients</p>\n' +
    '      <p class="ingredients-empty-desc" data-i18n="ingredients.emptyDesc">Try clearing your search or selecting "All" in the allergen filter.</p>\n' +
    '      <button class="btn btn-secondary btn-sm" id="ingredientsResetBtn" type="button" data-i18n="ingredients.resetBtn">Show all ingredients</button>\n' +
    "    </div>\n" +
    "  </div>\n" +
    "</main>\n" +
    renderGlobalSearchModalHtml(c.search, { withMarkers: true }) +
    footerHtml +
    '<script src="assets/js/content-data.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/storefront-utils.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/product-card-utils.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/modules/a11y-focus-live.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/dispatch.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/main.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/ingredients-filter.js?v=2.0" defer></script>\n' +
    '<script src="assets/js/cart.js" defer></script>\n' +
    '<script src="assets/js/telemetry.js?v=2.0" defer></script>\n' +
    renderTawkChatHtml(c.site) +
    "</body>\n" +
    "</html>\n"
  );
}

function compileProductAllergens(p, sourceRel) {
  const seen = new Set();
  if (Array.isArray(p && p.allergens)) {
    p.allergens.forEach(function (raw) {
      const key = String(raw || "")
        .trim()
        .toLowerCase();
      if (key) seen.add(key);
    });
  }
  const cat = String((p && p.category) || "")
    .trim()
    .toLowerCase();
  const isTopical = !NON_TOPICAL_CATEGORIES.has(cat) && resolveIngredientsLabel(p) !== "Materials";
  const ingredientsText = Array.isArray(p && p.ingredients)
    ? p.ingredients
        .map(function (i) {
          return typeof i === "string" ? i : (i && i.name) || "";
        })
        .join(" ")
    : "";
  if (isTopical && ingredientsText) {
    ALLERGEN_INGREDIENT_RULES.forEach(function (rule) {
      if (rule.re.test(ingredientsText)) seen.add(rule.key);
    });
  }
  const compiled = Array.from(seen).sort(function (a, b) {
    const ia = CANONICAL_ALLERGENS.indexOf(a);
    const ib = CANONICAL_ALLERGENS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  const veganIssues = cmsRules.validateProductVeganConflict(p, {
    compiledAllergens: compiled
  });
  if (veganIssues.length) {
    throw new Error(
      "[build] " +
        (sourceRel || (p && p.id) || "product") +
        ": " +
        veganIssues[0].message +
        " " +
        veganIssues[0].fix
    );
  }
  return compiled;
}

/* A product's own rating is typed in /admin (from Etsy); the reviews beside it
   are added one at a time. Once the site holds more reviews of a product than
   the typed count, the typed pair is out of date and the page would claim "2
   reviews" over three of them, so both figures come from the reviews. */
function refreshOutgrownRatings(products, reviews) {
  products.forEach(function (p) {
    if (!p.rating || typeof p.rating !== "object") return;
    const mine = (reviews || []).filter(function (r) {
      return r && r.productId === p.id && Number(r.rating) >= 1;
    });
    if (mine.length <= Number(p.rating.count)) return;
    const total = mine.reduce(function (sum, r) {
      return sum + Number(r.rating);
    }, 0);
    p.rating = Object.assign({}, p.rating, {
      value: Math.round((total / mine.length) * 10) / 10,
      count: mine.length
    });
  });
  return products;
}

/* Deleting a product in /admin leaves its id behind wherever it was picked:
   other products' "Pairs well with", the gift sets, the quiz answers, a
   journal post's featured product. The build used to stop there, so the delete
   never published and nothing in the editor said why. Every one of those
   fields is a picker, so an id with no product is a removed product:
     - a pairing, a quiz pick or a featured product just goes, and a review
       of it stays up as a review of the shop;
     - a gift set comes off the shop whole. Its name, price and description
       were written for what was in it, and selling it one item short would be
       a different set at the old price. It returns when it is edited.
   Changes what the site is built from, never the files /admin holds, and
   returns one line per change for the build log. */
function dropRemovedProducts(source) {
  const notes = [];
  const products = source.products || [];
  const live = {};
  products.forEach(function (p) {
    live[p.id] = true;
  });
  products.forEach(function (p) {
    if (!Array.isArray(p.pairsWith)) return;
    const kept = p.pairsWith.filter(function (id) {
      return live[id];
    });
    if (kept.length === p.pairsWith.length) return;
    notes.push("'" + p.id + "' no longer pairs with a removed product");
    if (kept.length) p.pairsWith = kept;
    else delete p.pairsWith;
  });
  const bundles = (source.bundles || []).filter(function (b) {
    const gone = (Array.isArray(b.productIds) ? b.productIds : []).filter(function (id) {
      return !live[id];
    });
    if (!gone.length) return true;
    notes.push(
      "gift set '" +
        (b.name || b.id) +
        "' is OFF the shop: it contains " +
        gone.join(", ") +
        ", which was removed. Choose its products again under Gift bundles to bring it back"
    );
    return false;
  });
  const sets = {};
  bundles.forEach(function (b) {
    sets[b.id] = true;
  });
  /* Categories and vibes can be deleted too, and a quiz answer may point at
     one. The answer stays and stops pointing. Skipped when the caller has no
     such list to judge by. */
  const idsOf = function (list) {
    return Array.isArray(list) && list.length
      ? new Set(
          list.map(function (entry) {
            return entry && entry.id;
          })
        )
      : null;
  };
  const categoryIds = idsOf(source.categories);
  const concernIds = idsOf(source.concerns);
  ((source.quiz && source.quiz.questions) || []).forEach(function (q) {
    ((q && q.options) || []).forEach(function (opt) {
      if (!opt) return;
      const answer = "quiz answer '" + (opt.label || opt.value) + "'";
      [
        ["categories", categoryIds, "category"],
        ["concerns", concernIds, "vibe"]
      ].forEach(function (rule) {
        if (!rule[1] || !Array.isArray(opt[rule[0]])) return;
        const kept = opt[rule[0]].filter(function (id) {
          return rule[1].has(id);
        });
        if (kept.length === opt[rule[0]].length) return;
        notes.push(answer + " skips a removed " + rule[2]);
        opt[rule[0]] = kept;
      });
      if (concernIds && opt.shopConcern && !concernIds.has(opt.shopConcern)) {
        notes.push(answer + " opens the whole shop: its vibe was removed");
        opt.shopConcern = "";
      }
      [
        ["recommendedProductIds", Object.assign({}, live, sets)],
        ["recommendedBundleIds", sets]
      ].forEach(function (pair) {
        if (!opt || !Array.isArray(opt[pair[0]])) return;
        const kept = opt[pair[0]].filter(function (id) {
          return pair[1][id];
        });
        if (kept.length === opt[pair[0]].length) return;
        notes.push("quiz answer '" + (opt.label || opt.value) + "' skips a removed product or set");
        opt[pair[0]] = kept;
      });
    });
  });
  /* The review stays, word for word, as one about the shop. */
  (source.reviews || []).forEach(function (r) {
    if (!r || !r.productId || live[r.productId]) return;
    notes.push("the review '" + r.id + "' is shown without its product");
    delete r.productId;
  });
  (source.posts || []).forEach(function (post) {
    if (!post.featuredProductId || live[post.featuredProductId]) return;
    notes.push("journal post '" + (post.title || post.id) + "' features no product now");
    post.featuredProductId = "";
  });
  (source.socialPosts || []).forEach(function (post, idx) {
    if (!post || !post.productId || live[post.productId]) return;
    notes.push(
      "social feed post '" +
        (post.id || post.productName || "post #" + (idx + 1)) +
        "' drops its removed product tag (" +
        post.productId +
        ")"
    );
    post.productId = "";
    post.productName = "";
  });
  const freeGift =
    source.shop &&
    source.shop.freeGift &&
    typeof source.shop.freeGift === "object" &&
    !Array.isArray(source.shop.freeGift)
      ? source.shop.freeGift
      : null;
  if (freeGift && Array.isArray(freeGift.options)) {
    const rawOptions = freeGift.options
      .map(function (id) {
        return typeof id === "string" ? id.trim() : "";
      })
      .filter(Boolean);
    const keptOptions = [];
    const removedOptions = [];
    rawOptions.forEach(function (id) {
      if (live[id]) {
        keptOptions.push(id);
      } else {
        removedOptions.push(id);
      }
    });
    if (removedOptions.length) {
      freeGift.options = keptOptions;
      if (rawOptions.length && !keptOptions.length) {
        freeGift.enabled = false;
        freeGift.threshold = 0;
        notes.push(
          "free gift is OFF the shop: all configured free gift options (" +
            removedOptions.join(", ") +
            ") were removed"
        );
      } else {
        notes.push("free gift options dropped removed product(s): " + removedOptions.join(", "));
      }
    }
  }
  return { bundles: bundles, notes: notes };
}

function warnRemovedProducts(notes) {
  notes.forEach(function (note) {
    console.warn("[build] WARNING removed product: " + note + ".");
  });
}

/* The free-shipping amount, read the way the Worker reads it
   (resolveFreeShippingThresholdCents): blank means $40, 0 means switched off. */
function freeShippingDollars(shop) {
  const raw = shop ? shop.freeShippingThreshold : undefined;
  const n = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.max(n, 0) : 40;
}

/* "orders of $40 or more", "shipping at $40+", and the same in Spanish. */
const FREE_SHIPPING_FIGURE =
  /((?:orders of|shipping at|[oó]rdenes de|pedidos de|a partir de) )\$\d+(?:\.\d{1,2})?(?= or more| o más|\+)/gi;

/** `text` with its free-shipping figure set to `dollars`. */
function withFreeShippingFigure(text, dollars) {
  return String(text || "").replace(FREE_SHIPPING_FIGURE, function (m, lead) {
    return lead + formatMoney(dollars);
  });
}

/**
 * The owner sets one number. The cart's shipping tier and the FAQ repeat it, and
 * a copy left behind advertises free shipping the checkout then charges for. So
 * both follow the number; when it is 0, the tier and the free-shipping question
 * come off the site.
 */
function applyFreeShippingToCatalog(catalog) {
  const dollars = freeShippingDollars(catalog.shop);
  const tiers = catalog.shop && catalog.shop.shippingMilestones;
  const isShippingTier = function (t) {
    return Boolean(t) && /shipping|postage/i.test(String(t.reward || ""));
  };
  if (Array.isArray(tiers)) {
    catalog.shop.shippingMilestones = tiers
      .filter(function (t) {
        return dollars > 0 || !isShippingTier(t);
      })
      .map(function (t) {
        return isShippingTier(t) ? Object.assign({}, t, { threshold: dollars }) : t;
      });
  }
  catalog.faq = (catalog.faq || [])
    .filter(function (f) {
      return dollars > 0 || !/free shipping/i.test(String((f && f.question) || ""));
    })
    .map(function (f) {
      return dollars > 0 && f
        ? Object.assign({}, f, { answer: withFreeShippingFigure(f.answer, dollars) })
        : f;
    });
  return catalog;
}

const DEFAULT_FREE_GIFT_THRESHOLD = 60;
const DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";

function normalizeFreeGiftName(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return DEFAULT_FREE_GIFT_NAME;
  return /^free /i.test(trimmed) ? trimmed : "Free " + trimmed;
}

function freeGiftConfig(shop) {
  const raw = shop ? shop.freeGift : undefined;
  if (raw === false) {
    return { threshold: 0, name: DEFAULT_FREE_GIFT_NAME, explicit: true };
  }
  if (raw && typeof raw === "object") {
    if (raw.enabled === false) {
      return { threshold: 0, name: normalizeFreeGiftName(raw.name), explicit: true };
    }
    const rawT = raw.threshold;
    const n = rawT === null || rawT === undefined || rawT === "" ? NaN : Number(rawT);
    const threshold = Number.isFinite(n) ? Math.max(n, 0) : DEFAULT_FREE_GIFT_THRESHOLD;
    return { threshold: threshold, name: normalizeFreeGiftName(raw.name), explicit: true };
  }
  const tiers = shop && Array.isArray(shop.shippingMilestones) ? shop.shippingMilestones : [];
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    if (!t) continue;
    const reward = String(t.reward || "").trim();
    const isShipping = /shipping|postage/i.test(reward);
    const isGift = !isShipping && (t.icon === "gift" || /salve|gift/i.test(reward));
    const dollars = Number(t.threshold);
    if (isGift && Number.isFinite(dollars) && dollars > 0) {
      return { threshold: dollars, name: normalizeFreeGiftName(reward), explicit: false };
    }
  }
  return { threshold: DEFAULT_FREE_GIFT_THRESHOLD, name: DEFAULT_FREE_GIFT_NAME, explicit: false };
}

/**
 * Keeps `shop.shippingMilestones` in sync with `shop.freeGift` (mirroring
 * `applyFreeShippingToCatalog`). When the dedicated free gift setting is off
 * (`threshold <= 0`), any gift tier is stripped; when active, the gift tier's
 * threshold and reward label are updated (or appended if missing).
 */
function applyFreeGiftToCatalog(catalog) {
  if (!catalog || !catalog.shop || typeof catalog.shop !== "object") return catalog;
  const cfg = freeGiftConfig(catalog.shop);
  if (!cfg.explicit) return catalog;
  const tiers = Array.isArray(catalog.shop.shippingMilestones)
    ? catalog.shop.shippingMilestones
    : [];
  const isShippingTier = function (t) {
    return Boolean(t) && /shipping|postage/i.test(String(t.reward || ""));
  };
  const isGiftTier = function (t) {
    return (
      Boolean(t) &&
      !isShippingTier(t) &&
      (t.icon === "gift" || /salve|gift/i.test(String(t.reward || "")))
    );
  };
  if (cfg.threshold <= 0) {
    catalog.shop.shippingMilestones = tiers.filter(function (t) {
      return !isGiftTier(t);
    });
    return catalog;
  }
  const fg =
    catalog.shop.freeGift &&
    typeof catalog.shop.freeGift === "object" &&
    !Array.isArray(catalog.shop.freeGift)
      ? catalog.shop.freeGift
      : null;
  if (fg && Array.isArray(fg.options) && Array.isArray(catalog.products)) {
    const configuredOptions = fg.options
      .map(function (id) {
        return typeof id === "string" ? id.trim() : "";
      })
      .filter(Boolean);
    if (configuredOptions.length > 0) {
      const productsById = {};
      catalog.products.forEach(function (p) {
        if (p && p.id) productsById[p.id] = p;
      });
      const hasValidOption = configuredOptions.some(function (id) {
        const p = productsById[id];
        return Boolean(
          p &&
          p.draft !== true &&
          !p.comingSoon &&
          p.inStock !== false &&
          !(typeof p.stock === "number" && p.stock <= 0)
        );
      });
      if (!hasValidOption) {
        fg.enabled = false;
        fg.threshold = 0;
        catalog.shop.shippingMilestones = tiers.filter(function (t) {
          return !isGiftTier(t);
        });
        console.warn(
          "[build] WARNING free gift: disabled because none of the configured options (" +
            configuredOptions.join(", ") +
            ") are currently live and in stock."
        );
        return catalog;
      }
    }
  }
  let updated = false;
  const next = tiers.map(function (t) {
    if (!updated && isGiftTier(t)) {
      updated = true;
      return Object.assign({}, t, {
        threshold: cfg.threshold,
        reward: cfg.name,
        icon: "gift"
      });
    }
    return t;
  });
  if (!updated) {
    next.push({
      threshold: cfg.threshold,
      reward: cfg.name,
      icon: "gift"
    });
  }
  catalog.shop.shippingMilestones = next;
  return catalog;
}

/** The announcement bar, likewise: 0 clears a free-shipping promise from it. */
function applyFreeShippingToAnnouncement(announcement, dollars) {
  if (!announcement || !announcement.text) return;
  const promises = announcement.text.search(FREE_SHIPPING_FIGURE) !== -1;
  if (!promises) return;
  announcement.text = dollars > 0 ? withFreeShippingFigure(announcement.text, dollars) : "";
}

/** Etsy listing ids in scripts/etsy-snapshot.json, or null when it is unreadable. */
function etsyListingIds() {
  const snapPath = path.join(__dirname, "etsy-snapshot.json");
  if (!fs.existsSync(snapPath)) return null;
  try {
    return new Set(
      (JSON.parse(fs.readFileSync(snapPath, "utf8")).listings || [])
        .filter((l) => l && l.listingId)
        .map((l) => String(l.listingId))
    );
  } catch (e) {
    console.warn("[build] Warning: could not read scripts/etsy-snapshot.json: " + e.message);
    return null;
  }
}

/**
 * A product's aggregateRating goes to Google. It is legitimate when the product
 * has a live Etsy listing in the snapshot, or at least one review on the site.
 * Anything else is a figure nobody can check.
 */
function ratingIsBacked(product, reviews, listingIds) {
  const listing = /\/listing\/(\d+)(?:\/|$)/.exec(String(product.etsyUrl || ""));
  if (listing && (listingIds === null || listingIds.has(listing[1]))) return true;
  return (reviews || []).some((r) => r && r.productId === product.id);
}

/**
 * Takes unbacked ratings off. Deleting a product's last review used to stop the
 * build, and with it the owner's publish; the page now goes without stars.
 */
function dropUnbackedRatings(products, reviews, listingIds) {
  return products.filter(function (p) {
    if (!p.rating || ratingIsBacked(p, reviews, listingIds)) return false;
    delete p.rating;
    console.warn(
      "[build] WARNING " + p.id + ": its rating is left off; no Etsy listing or review backs it."
    );
    return true;
  });
}

function loadCatalog(opts) {
  const root = (opts && opts.root) || ROOT;
  const productFiles = listProductFiles(root);
  const catalogConfigPath = path.join(root, "assets/data/catalog-config.json");
  if (!productFiles.length || !fs.existsSync(catalogConfigPath)) {
    return readJson("assets/data/products.json", root);
  }
  const config = readJson("assets/data/catalog-config.json", root);
  const allEntries = productFiles.map(function (rel) {
    const p = readJson(rel, root);
    const fileId = path.basename(rel, ".json");
    if (!p.id) p.id = fileId;
    validateProductId(p.id, rel);
    /* The file name is the id the CMS wrote; a JSON body that claims another
       id would publish a page under a name the catalog config, cart and
       inventory ledger cannot see. */
    if (p.id !== fileId) {
      throw new Error(
        "[build] " +
          rel +
          ": product id " +
          JSON.stringify(p.id) +
          " must match the file name (" +
          fileId +
          "). Rename the file or fix the id."
      );
    }
    return { product: p, rel: rel };
  });
  const draftRefs = allEntries
    .filter(function (entry) {
      return entry.product.draft === true;
    })
    .map(function (entry) {
      return {
        id: entry.product.id,
        name: entry.product.name || entry.product.id
      };
    })
    .sort(function (a, b) {
      return String(a.id).localeCompare(String(b.id));
    });
  const draftRefsJson = JSON.stringify({ drafts: draftRefs }, null, 2) + "\n";
  const draftRefsPath = path.join(root, "assets/data/product-draft-refs.json");
  const existingDraftRefs = fs.existsSync(draftRefsPath)
    ? fs.readFileSync(draftRefsPath, "utf8")
    : "";
  if (draftRefsJson !== existingDraftRefs) {
    fs.writeFileSync(draftRefsPath, draftRefsJson, "utf8");
    console.log(
      "[build] compiled assets/data/product-draft-refs.json from " +
        draftRefs.length +
        " draft product files"
    );
  }
  const products = allEntries
    .filter(function (entry) {
      return entry.product.draft !== true;
    })
    .map(function (entry) {
      entry.product.allergens = compileProductAllergens(entry.product, entry.rel);
      return entry.product;
    });
  if (fs.existsSync(path.join(root, "assets/data/site-reviews.json"))) {
    const reviews = readJson("assets/data/site-reviews.json", root).reviews;
    refreshOutgrownRatings(products, reviews);
    dropUnbackedRatings(products, reviews, etsyListingIds());
  }
  const order = Array.isArray(config.productOrder) ? config.productOrder : [];
  if (order.length) {
    products.sort(function (a, b) {
      const idxA = order.indexOf(a.id);
      const idxB = order.indexOf(b.id);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.id.localeCompare(b.id);
    });
  }
  const cleaned = dropRemovedProducts({
    products: products,
    bundles: config.bundles,
    shop: config.shop
  });
  warnRemovedProducts(cleaned.notes);
  const catalog = {
    products: products,
    volumePricing: config.volumePricing || [],
    sales: config.sales || [],
    bundles: cleaned.bundles,
    faq: config.faq || [],
    concerns: config.concerns || [],
    categories: config.categories || [],
    shop: config.shop || {}
  };
  applyFreeShippingToCatalog(catalog);
  applyFreeGiftToCatalog(catalog);
  const compiledJson = JSON.stringify(catalog, null, 2) + "\n";
  const productsJsonPath = path.join(root, "assets/data/products.json");
  const existing = fs.existsSync(productsJsonPath) ? fs.readFileSync(productsJsonPath, "utf8") : "";
  if (compiledJson !== existing) {
    fs.writeFileSync(productsJsonPath, compiledJson, "utf8");
    console.log(
      "[build] compiled assets/data/products.json from " + products.length + " product files"
    );
  }
  return catalog;
}

function loadJournal(content, opts) {
  const root = (opts && opts.root) || ROOT;
  const wording = (content && content.journal) || {};
  const posts = listJournalFiles(root)
    .map(function (rel) {
      const post = readJson(rel, root);
      post.id = path.basename(rel, ".json");
      return post;
    })
    .filter(function (post) {
      return post.draft !== true;
    });
  posts.sort(function (a, b) {
    return (
      String(b.date || "").localeCompare(String(a.date || "")) ||
      String(a.title || "").localeCompare(String(b.title || ""))
    );
  });
  return {
    title: wording.title || "Root & Ritual",
    lede: wording.lede || "Stories, science, and small-batch updates straight from the kitchen.",
    /* The static post pages' owner-facing labels (Back link, newer/older
       pager); content.json's `journal` key, edited under "Site Images & Page
       Wording". Defaults live in journalWording(). */
    wording: {
      backLabel: wording.backLabel || "",
      newerLabel: wording.newerLabel || "",
      olderLabel: wording.olderLabel || ""
    },
    posts: posts
  };
}

/* Serializes vars for a data-i18n-vars attribute (see the "TEMPLATES" section
   of assets/js/translator.js's file header): JSON.stringify, then escapeHtml
   so the quotes JSON needs -- and anything in a product name, like the
   apostrophe in "Y'all Means All" -- can't break out of the attribute. */
function i18nVarsAttr(vars) {
  return escapeHtml(JSON.stringify(vars));
}

/* "$20" for whole dollars, "$21.60" only when there are cents -- the rule
   every shopper-visible price follows (main.js formatMoney, cart.js money).
   Machine-facing values (data-item-price, the [+6.00] option tokens, JSON-LD
   and Open Graph prices) keep toFixed(2). */
function formatMoney(n) {
  const v = Number(n);
  if (!isFinite(v)) return "$0";
  const cents = Math.round(v * 100);
  return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
}

/**
 * Renders `<label class="pdp-variant-option">` radio pill items for a product
 * or bundle variant option list. Shared across product cards, PDP rituals,
 * mobile sticky variant sheets, main PDP pickers, and gift-set bundle pickers.
 */
function renderVariantPillOptionsHtml(options, opts) {
  if (!Array.isArray(options) || !options.length) return "";
  const cfg = opts || {};
  const radioName = escapeHtml(cfg.radioName || "");
  const hasFiniteBase = typeof cfg.basePrice === "number" && Number.isFinite(cfg.basePrice);
  const basePrice = hasFiniteBase ? cfg.basePrice : 0;
  const showPriceSuffix = cfg.showPriceSuffix !== false && hasFiniteBase;
  const showUnitPrice = cfg.showUnitPrice !== false && showPriceSuffix;
  const disableSoldOut = Boolean(cfg.disableSoldOut);
  const selectFirstAvailable = Boolean(cfg.selectFirstAvailable);
  const inputClassAttr = cfg.inputClass ? ' class="' + escapeHtml(cfg.inputClass) + '"' : "";
  const productIdAttr = cfg.productId ? ' data-product-id="' + escapeHtml(cfg.productId) + '"' : "";
  const idPrefix = cfg.idPrefix ? escapeHtml(cfg.idPrefix) : "";
  const includeImage = Boolean(cfg.includeImage);
  const indent = typeof cfg.indent === "string" ? cfg.indent : "";
  const innerIndent = indent ? indent + "  " : "";
  const nl = indent ? "\n" : "";

  const pricesDiffer = options.some(function (o) {
    const d = Number(o && o.priceDelta);
    return (Number.isFinite(d) ? d : 0) !== 0;
  });

  let firstSelected = false;
  return options
    .map(function (o, i) {
      const opt = o || {};
      const label = opt.label != null ? String(opt.label) : "";
      const escapedLabel = escapeHtml(label);
      const rawDelta = Number(opt.priceDelta);
      const delta = Number.isFinite(rawDelta) ? rawDelta : 0;
      const optImg = includeImage && opt.image ? rootImage(opt.image) : "";
      const imgAttr = optImg ? ' data-image="' + escapeHtml(optImg) + '"' : "";
      const id = idPrefix ? idPrefix + i : "";
      const forAttr = id ? ' for="' + id + '"' : "";
      const idAttr = id ? ' id="' + id + '"' : "";

      let stateAttrs = "";
      let suffixHtml = "";
      if (opt.soldOut) {
        stateAttrs = disableSoldOut
          ? ' disabled aria-disabled="true" data-sold-out="true"'
          : ' data-sold-out="true"';
        suffixHtml = " <small>sold out</small>";
      } else {
        if (pricesDiffer && showPriceSuffix) {
          const optPrice = basePrice + delta;
          suffixHtml =
            ' <small class="pdp-variant-price">&middot; ' + formatMoney(optPrice) + "</small>";
          const up = showUnitPrice ? getUnitPricing(label, optPrice, options, basePrice) : null;
          if (up) {
            const unitPriceStr = "$" + up.perUnit.toFixed(2);
            const unitTpl =
              up.unit === "soak"
                ? "tpl.unitPricePerSoak"
                : up.unit === "each"
                  ? "tpl.unitPriceEach"
                  : "tpl.unitPricePerOz";
            const unitSuffix =
              up.unit === "soak" ? " per soak" : up.unit === "each" ? " each" : " per oz";
            suffixHtml +=
              ' <small class="pdp-variant-unit" data-i18n-tpl="' +
              unitTpl +
              '" data-i18n-vars="' +
              i18nVarsAttr({ price: unitPriceStr }) +
              '">' +
              unitPriceStr +
              unitSuffix +
              "</small>";
            if (up.savingsPct > 0) {
              suffixHtml +=
                ' <small class="pdp-variant-savings" data-i18n-tpl="tpl.savePct" data-i18n-vars="' +
                i18nVarsAttr({ pct: String(up.savingsPct) }) +
                '">Save ' +
                up.savingsPct +
                "%</small>";
            }
          }
        }
        if (selectFirstAvailable && !firstSelected) {
          firstSelected = true;
          stateAttrs = " checked";
        }
      }

      return (
        indent +
        '<label class="pdp-variant-option' +
        (opt.soldOut ? " is-sold-out" : "") +
        '"' +
        forAttr +
        ">" +
        nl +
        innerIndent +
        '<input type="radio"' +
        inputClassAttr +
        ' name="' +
        radioName +
        '"' +
        idAttr +
        ' value="' +
        escapedLabel +
        '" data-delta="' +
        delta +
        '"' +
        productIdAttr +
        imgAttr +
        stateAttrs +
        ">" +
        nl +
        innerIndent +
        "<span>" +
        escapedLabel +
        suffixHtml +
        "</span>" +
        nl +
        indent +
        "</label>"
      );
    })
    .join(nl);
}

function resolveIngredientsLabel(p) {
  if (p && typeof p.ingredientsLabel === "string" && p.ingredientsLabel.trim()) {
    return p.ingredientsLabel.trim();
  }
  const cat = (p && p.category) || "";
  return cat === "apparel" || cat === "potions" ? "Materials" : "Ingredients";
}

/* ---------- JSON embedded in HTML ----------
   The contents of a <script> element are RAW TEXT: the HTML parser never
   decodes entities inside them, but it DOES end the element at the first
   "</script" and treats "<!--" as the start of a comment-like state. So a
   product name, blurb or FAQ answer containing "</script>" -- all of them
   CMS-editable -- closes a JSON-LD block early and everything after it is
   parsed as markup. That is finding C-4 in docs/archive/2026-09-01/AUDIT-2026-09-01.md, and it
   applied to every JSON-LD block this script emits.

   The fix neutralizes those characters INSIDE the JSON source text using
   JSON's own \uXXXX escapes rather than HTML entities. Both stop the
   breakout; only this one round-trips. Script content is not entity-decoded,
   so writing "&amp;" would put those literal five characters into the
   structured data every consumer reads (this catalogue has 32 ampersands in
   category and scent names alone), whereas the JSON \u0026 escape parses
   back to exactly "&". Same technique the CMS auth worker uses at
   cms-auth/sveltia-auth.js:94-96.

   U+2028/U+2029 are legal in JSON strings but are line terminators in
   JavaScript, so they are escaped too. */
function escapeJsonForScript(jsonText) {
  return String(jsonText)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/* Serialize a value into a JS string literal that is safe both as JavaScript
   and inside an HTML <script> block. Used for the Tawk.to IDs the CMS writes
   into the inline chat snippet on 11 pages -- previously concatenated raw
   between two quote characters, so a value of `"; fetch(...); //` executed,
   and build-security-headers.js then certified the result with a fresh CSP
   hash (C-4 / H-13). */
function jsStringLiteral(value) {
  const str = String(value === null || value === undefined ? "" : value);
  return escapeJsonForScript(JSON.stringify(str));
}

/* One JSON-LD <script> block, escaped as above. `indent` is the leading
   whitespace the block's closing tag carries in the page, so re-running the
   build re-finds and replaces the block byte-for-byte. Pass `{ compact: true }`
   for very large catalog graphs (such as shop.html's ItemList) to avoid
   shipping tens of kilobytes of leading-space indentation in <head>. */
function jsonLdScriptBlock(data, indent, opts) {
  const pad = indent || "";
  const compact = !!(opts && opts.compact);
  return (
    '<script type="application/ld+json">\n' +
    escapeJsonForScript(compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)) +
    "\n" +
    pad +
    "</script>"
  );
}

/* Clamp a CMS-supplied star rating into the 0-5 range schema.org allows.
   A non-numeric rating used to reach `Array(NaN)` and crash the build, and a
   rating of 500 used to be published verbatim (Low findings in the audit). */
function clampRating(value, fallback) {
  const n = Number(value);
  if (!isFinite(n)) return typeof fallback === "number" ? fallback : 0;
  return Math.min(5, Math.max(0, n));
}

function safeUrl(url) {
  // Only lets http(s) and protocol-relative/root-relative links through.
  // ev.url comes from assets/data/events.json (editable via /admin) and is
  // dropped straight into an <a href="..."> -- escapeHtml() alone stops
  // attribute-breakout but not a same-quote-safe `javascript:` URL, which
  // still executes on click. Empty string means "render no link" upstream.
  if (!url) return "";
  const trimmed = String(url).trim();
  if (/^(https?:)?\/\//i.test(trimmed) || /^\//.test(trimmed)) return trimmed;
  return "";
}

/* A link target for CMS-authored Markdown ([text](url)) in the FAQ.
   safeUrl() above is deliberately stricter -- it only allows absolute and
   root-relative URLs, because an event's "More info" link is always one of
   those -- but the FAQ legitimately links to "events.html", a document-
   relative path safeUrl() would drop. This mirrors safeLinkUrl() in
   assets/js/main.js:622: strip control characters, allow http/https/mailto
   and anything with no scheme at all, reject every other scheme
   (javascript:, data:, vbscript:). Empty string means "render the link text
   without a link", which is what the FAQ renderer below does. */
function safeLinkUrl(url) {
  if (!url) return "";
  let cleaned = "";
  const raw = String(url);
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code > 32 && code !== 127) cleaned += raw.charAt(i);
  }
  if (!cleaned) return "";
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name !== "http" && name !== "https" && name !== "mailto") return "";
  }
  return cleaned;
}

/* ---------- Search settings (content.json "search", editable in /admin) ----------
   The popular-search chips are visible copy, so they are validated like copy:
   a label, a query and an icon name from the fixed set below. The same icon
   set lives in assets/js/main.js (SEARCH_CHIP_ICONS) for the no-results
   state; scripts/global-search.test.js asserts the two stay identical. */
const SEARCH_CHIP_ICONS = {
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  waves:
    '<path d="M2 6c2 0 3-1.5 5-1.5S10 6 12 6s3-1.5 5-1.5S20 6 22 6"/><path d="M2 12c2 0 3-1.5 5-1.5S10 12 12 12s3-1.5 5-1.5S20 12 22 12"/><path d="M2 18c2 0 3-1.5 5-1.5S10 18 12 18s3-1.5 5-1.5S20 18 22 18"/>',
  droplet: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>'
};

const DEFAULT_SEARCH_CHIPS = [
  { label: "Bedtime & Wind-Down", query: "sleep", icon: "moon" },
  { label: "Bath Soaks", query: "soak", icon: "waves" },
  { label: "Dry, Rough Skin", query: "dry skin", icon: "droplet" },
  { label: "Bug Defense", query: "bug spray", icon: "shield" },
  { label: "Pop-Up Markets", query: "events", icon: "calendar" },
  { label: "Gift Cards", query: "gift card", icon: "gift" }
];

function getSearchConfig(content) {
  const raw = (content && content.search) || {};
  const title =
    typeof raw.chipsTitle === "string" && raw.chipsTitle.trim()
      ? raw.chipsTitle.trim().slice(0, 60)
      : "Popular Searches";
  let chips = Array.isArray(raw.popularChips) ? raw.popularChips : [];
  chips = chips
    .filter(function (c) {
      return c && typeof c.label === "string" && typeof c.query === "string";
    })
    .map(function (c) {
      return {
        label: c.label.trim().slice(0, 40),
        query: c.query.trim().slice(0, 60),
        icon: SEARCH_CHIP_ICONS[c.icon] ? c.icon : "sparkle"
      };
    })
    .filter(function (c) {
      return c.label && c.query;
    })
    .slice(0, 8);
  if (!chips.length) chips = DEFAULT_SEARCH_CHIPS.slice();
  return { chipsTitle: title, popularChips: chips };
}

function renderSearchChipsHtml(chips, indent) {
  const pad = indent || "";
  return chips
    .map(function (c) {
      return (
        pad +
        '<button type="button" class="search-chip" data-search-query="' +
        escapeHtml(c.query) +
        '"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        SEARCH_CHIP_ICONS[c.icon] +
        "</svg><span>" +
        escapeHtml(c.label) +
        "</span></button>"
      );
    })
    .join("\n");
}

/* Extra search words from /admin are merged into the built-in synonym
   table. They only ever translate what a shopper typed (query side), which
   is why symptom words are acceptable here and not in product keywords --
   but the build still refuses the handful of words that would read as a
   treatment claim anywhere. */
const SEARCH_SYNONYM_BANNED = cmsRules.SEARCH_SYNONYM_BANNED;

function buildSearchSynonyms(defaults, extra) {
  const out = {};
  Object.keys(defaults).forEach(function (k) {
    out[k] = defaults[k].slice();
  });
  if (extra === undefined || extra === null) return out;
  const synIssues = cmsRules.validateSearchExtraSynonyms(extra).filter(function (issue) {
    return issue.severity === "error";
  });
  if (synIssues.length) {
    throw new Error(synIssues[0].message);
  }
  extra.forEach(function (entry) {
    const key = cmsRules.normalizeSynonymKey(entry.key);
    const terms = (Array.isArray(entry.terms) ? entry.terms : [])
      .filter(function (t) {
        return typeof t === "string" && t.trim();
      })
      .map(function (t) {
        return t.trim().toLowerCase().slice(0, 60);
      });
    out[key] = (out[key] || []).concat(
      terms.filter(function (t) {
        return (out[key] || []).indexOf(t) === -1;
      })
    );
  });
  return out;
}

/* ==== BEGIN search-enrichment merge (scripts/search-enrich.js owns the data) ====
   assets/data/search-enrichment.json is written by the enrichment bot and by
   nothing else. It exists so the search index can carry the words a shopper
   actually types -- "that bug stuff", "stocking stuffer", "post hike",
   misspellings -- WITHOUT any of them being written back into products.json,
   which is the owner's file and stays hers.

   Two surfaces, merged in two different places and on two different rules:

     keywords       appended to the product's own `keywords` HERE, in the
                    search index only. The owner's words come first and win
                    every tie, so if she later types a word the bot suggested,
                    hers is the one that survives the dedupe. products.json and
                    assets/js/products-data.js never see any of this.
     querySynonyms  merged through buildSearchSynonyms() -- the SAME call
                    content.json's search.extraSynonyms goes through, so
                    SEARCH_SYNONYM_BANNED still throws on a bot entry exactly
                    as it would on one the owner typed. That throw is the last
                    line of defence and is meant to stay able to veto: the bot
                    re-runs this build after it writes and restores the
                    previous file if the build refuses its work.

   A missing or unparseable file is not an error. The site shipped without this
   file for its whole life; the search index simply falls back to the owner's
   own keywords. A HALF-WRITTEN one cannot be read here at all -- the bot writes
   to a temp file and renames. */
const SEARCH_ENRICHMENT_PATH = "assets/data/search-enrichment.json";

function readSearchEnrichment(relPath) {
  const target = relPath || SEARCH_ENRICHMENT_PATH;
  const full = path.isAbsolute(target) ? target : path.join(ROOT, target);
  let raw;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch {
    return {};
  }
  try {
    const doc = JSON.parse(raw);
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch (e) {
    console.warn(
      "[build] " +
        (relPath || SEARCH_ENRICHMENT_PATH) +
        " is not valid JSON -- ignoring it and using only the owner's own keywords. (" +
        e.message +
        ")"
    );
    return {};
  }
}

/** Owner's keywords first, then the bot's, case-insensitively deduped. */
function mergeEnrichedKeywords(ownKeywords, botKeywords) {
  const out = [];
  const seen = new Set();
  [Array.isArray(ownKeywords) ? ownKeywords : [], Array.isArray(botKeywords) ? botKeywords : []]
    .reduce(function (a, b) {
      return a.concat(b);
    }, [])
    .forEach(function (k) {
      if (typeof k !== "string") return;
      const trimmed = k.trim();
      const key = trimmed.toLowerCase();
      if (!trimmed || seen.has(key)) return;
      seen.add(key);
      out.push(trimmed);
    });
  return out;
}

/**
 * The bot's keywords ALONE, in a field of their own, deduped against the
 * owner's.
 *
 * They used to be appended straight into `keywords`, which scores 20 for a
 * direct hit -- the same as a word the owner typed. The bot's first successful
 * run (2026-09-10) showed what that costs: "woodsy" landed on the deodorant
 * and knocked the frankincense salve out of the top three, "vegan" pushed the
 * hand scrub out, "pride gift" put a body butter above the Pride bundle.
 * Eleven curated rankings overturned by a machine that was asked to widen
 * recall, not to re-rank the shop. Search scores this field below every field
 * the owner authored, so a product the bot alone can match still surfaces --
 * just underneath anything a human said matched.
 */
function enrichedKeywordsOnly(ownKeywords, botKeywords) {
  const owned = new Set(
    (Array.isArray(ownKeywords) ? ownKeywords : [])
      .filter(function (k) {
        return typeof k === "string";
      })
      .map(function (k) {
        return k.trim().toLowerCase();
      })
  );
  const out = [];
  const seen = new Set();
  (Array.isArray(botKeywords) ? botKeywords : []).forEach(function (k) {
    if (typeof k !== "string") return;
    const trimmed = k.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || owned.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  });
  return out;
}

/** Every product's querySynonyms, flattened into the extraSynonyms shape. */
function enrichedQuerySynonyms(enrichment, productIds) {
  const live = productIds ? new Set(productIds) : null;
  const out = [];
  Object.keys(enrichment || {}).forEach(function (id) {
    if (live && !live.has(id)) return;
    const entries = (enrichment[id] || {}).querySynonyms;
    if (!Array.isArray(entries)) return;
    entries.forEach(function (entry) {
      out.push(entry);
    });
  });
  return out;
}
/* ==== END search-enrichment merge ==== */

/* Render one FAQ answer through the shared Markdown pipeline
   (assets/js/markdown.js). HTML is escaped first and every link URL is
   checked with safeLinkUrl(); headings start at <h3> so they sit cleanly
   below the <h2> question/section headings on faq.html and shop.html. */
function renderFaqAnswerHtml(answer) {
  return renderMarkdown(answer, { headingLevel: 3 });
}

/* ---------- Localization ----------
   The locale codes whose dictionaries assets/data/locales/ ships. This drives
   the dictionary load and the build-time validation below. It deliberately
   does NOT drive any SEO annotation -- see the note on hreflang at the
   robots.txt block. */
const SUPPORTED_LOCALES = ["en", "es"];

function validateLocalesAndGlossary(locales, glossary) {
  if (!glossary || !Array.isArray(glossary.protectedTerms) || !glossary.protectedTerms.length) {
    throw new Error("brand-glossary.json must define a non-empty protectedTerms array.");
  }
  const protectedTerms = glossary.protectedTerms;
  const nonEnglishLocales = SUPPORTED_LOCALES.slice(1);

  if (!locales || !locales.en || !locales.en.phrases) {
    throw new Error("Canonical English locale (en.json) is missing or has no phrases.");
  }

  const enPhrases = locales.en.phrases;

  nonEnglishLocales.forEach(function (lang) {
    const loc = locales[lang];
    if (!loc || !loc.phrases) {
      throw new Error("Locale '" + lang + "' is missing or has no phrases.");
    }

    Object.keys(enPhrases).forEach(function (key) {
      const enText = enPhrases[key];
      const targetText = loc.phrases[key];
      if (!targetText) return;
      protectedTerms.forEach(function (term) {
        if (enText.indexOf(term) !== -1) {
          if (targetText.indexOf(term) === -1) {
            throw new Error(
              "Protected term violation in locale '" +
                lang +
                "' for key '" +
                key +
                "': expected protected term '" +
                term +
                "' to be preserved verbatim in '" +
                targetText +
                "'."
            );
          }
        }
      });
    });
  });
  return true;
}

/* ---------- Dictionary coverage gate ----------

   The first cut of the locale files was authored against an imagined shop:
   120 of its 206 English values (58%) matched nothing on any page, because
   the lookup in assets/js/translator.js is exact string equality on a node's
   trimmed text. "Your cart is empty" never fired because the DOM says "Your
   cart is empty."; "Patch Test" never fired because the DOM says "Patch
   Test:". Nothing caught it: validateLocalesAndGlossary only checks that a
   translation keeps its protected terms, and it `return`s early on a missing
   key, so a locale missing half its entries passed.

   These four rules are the check that would have caught all of it:

     1. every English value is reachable -- it appears verbatim in a built
        HTML file, or in the runtime manifest of strings that only
        main.js/cart.js render;
     2. every locale carries every key, non-empty;
     3. every locale value differs from English, unless the key/locale pair is
        on IDENTICAL_BY_DESIGN below with a stated reason;
     4. every English value still matches the digest recorded in
        assets/data/i18n-translation-basis.json, so editing a page's copy
        cannot quietly leave five stale translations behind reporting green.

   All four are static and browserless on purpose: they have to run inside
   `npm run build-data` and CI's `qa` job, which sets PUPPETEER_SKIP_DOWNLOAD.
   scripts/extract-i18n-strings.js is the browser-driven authoring tool that
   produces the candidate strings; this is the gate that keeps them honest. */

/* Locale values that are legitimately identical to the English. Every entry
   needs a reason -- "the word is the same in that language" is a reason,
   "we did not get to it" is not. */
const IDENTICAL_BY_DESIGN = {
  "search.esc": { es: "ESC is the key legend printed on the keyboard" },
  "events.icalAppleCalendar": {
    es: "iCal and Apple Calendar are product names, .ics is a file extension"
  },
  "cart.subtotal": { es: "Subtotal is the ordinary Spanish word" },
  "orders.subtotal": { es: "Subtotal is the ordinary Spanish word" },
  "reviews.general": { es: "General is the ordinary Spanish word" },
  "auto.festival.9f8f3e": { es: "Festival is the ordinary Spanish word" },
  "tpl.bundleVariantLabel": {
    es: "just an em-dash joining two already-translated vars, same as in English"
  },
  "auto.applePay.3a7a99": { es: "Apple Pay is a product name" },
  "auto.googlePay.18fa48": { es: "Google Pay is a product name" },
  "auto.link.d05170": { es: "Link is Stripe's product name for its saved-payment wallet" },
  "auto.no.816c52": { es: "No is the ordinary Spanish word" }
};

/* Every named entity the built pages actually use, plus the structural four.
   This list is not decoration: "Next Step &rarr;" is a single text node in the
   DOM and the dictionary key for it is "Next Step →", so a decoder that stops
   at &amp; reports a live string as a dead one. */
const HTML_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&middot;": "·",
  "&times;": "×",
  "&mdash;": "—",
  "&ndash;": "–",
  "&minus;": "−",
  "&copy;": "©",
  "&rsquo;": "’",
  "&lsquo;": "‘",
  "&rdquo;": "”",
  "&ldquo;": "“",
  "&hellip;": "…",
  "&rarr;": "→",
  "&larr;": "←",
  "&bull;": "•",
  "&deg;": "°",
  "&apos;": "'",
  "&nbsp;": " "
};

function decodeHtmlEntities(html) {
  let out = html;
  Object.keys(HTML_ENTITIES).forEach(function (ent) {
    out = out.split(ent).join(HTML_ENTITIES[ent]);
  });
  out = out.replace(/&#(\d+);/g, function (_m, dec) {
    return String.fromCodePoint(Number(dec));
  });
  out = out.replace(/&#x([0-9a-fA-F]+);/g, function (_m, hex) {
    return String.fromCodePoint(parseInt(hex, 16));
  });
  return out;
}

function collectBuiltHtml() {
  const files = fs
    .readdirSync(ROOT)
    .filter(function (f) {
      return f.endsWith(".html");
    })
    .map(function (f) {
      return path.join(ROOT, f);
    });
  ["products", JOURNAL_PAGE_DIR].forEach(function (sub) {
    const dir = path.join(ROOT, sub);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir)
      .filter(function (f) {
        return f.endsWith(".html");
      })
      .forEach(function (f) {
        files.push(path.join(dir, f));
      });
  });
  return files.map(function (p) {
    /* Comments are stripped because build-site-data wraps replaceable copy in
       <!--YL:key--> markers, which land in the middle of a sentence that the
       browser still exposes as one text node. */
    const raw = fs.readFileSync(p, "utf8").replace(/<!--[\s\S]*?-->/g, "");
    return { name: path.relative(ROOT, p), text: decodeHtmlEntities(raw) };
  });
}

/* Scripts that ship but are not copy: the dictionaries themselves (reading
   them would make every key trivially reachable) and the image manifest
   (paths). */
const SHIPPED_SCRIPT_EXCLUDE = new Set([
  "assets/js/locales-data.js",
  "assets/js/image-manifest.js"
]);

/**
 * The string and template literals of every script the site ships, one
 * pseudo-page per file, in the same {name, text} shape collectBuiltHtml
 * returns.
 *
 * The cart drawer, event cards, journal list and search results are rendered
 * from these files, not from any .html, so "appears somewhere in the built
 * site" has to include them or every string they render is either a dead-key
 * failure or a hand-written runtime-manifest entry. Before 2026-10-23 it was
 * the latter, and 102 rendered strings sat deferred as runtime-only because
 * nobody had written their manifest entries.
 *
 * Literals only (scripts/lib/js-literals.js): a comment that quotes old copy
 * ("Your cart is empty") must not keep a dead key alive, and a regex literal
 * must not be misread as a string. A string assembled at runtime from a
 * template and data is a literal nowhere, so it still needs the manifest.
 */
function collectShippedScripts() {
  const files = [];
  ["assets/js"].forEach(function (sub) {
    const dir = path.join(ROOT, sub);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir)
      .filter(function (f) {
        return f.endsWith(".js");
      })
      .sort()
      .forEach(function (f) {
        const rel = sub + "/" + f;
        if (!SHIPPED_SCRIPT_EXCLUDE.has(rel)) files.push(rel);
      });
  });
  return files.map(function (rel) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const literals = extractJsLiterals(src);
    const joined = literals.join("\n");
    return { name: rel, text: joined + "\n" + decodeHtmlEntities(joined) };
  });
}

function digestEnglish(value) {
  return crypto.createHash("sha1").update(value, "utf8").digest("hex").slice(0, 10);
}

/* Rules 1 and 4 and runtime manifest fragment verification are WARNINGS for
   CMS-owned keys and CMS-sourced manifest entries, and hard failures for
   code-owned UI chrome. The reasoning, because this is a real if narrow
   relaxation of a gate that was written strict on purpose:

   `auto.*` keys are minted by scripts/i18n-new-strings.js from CMS-authored
   copy, and CMS_OWNED_KEYS holds the hand-named keys in en.json whose English
   copy also comes from CMS-editable files (content.json, quiz.json,
   catalog-config.json, products/*.json, events.json, site-reviews.json,
   social-feed.json, journal/*.json). The owner edits a blurb, announcement,
   hero headline, FAQ, or quiz option in Sveltia CMS at /admin; that branch
   runs scripts/build-site-data.js and lands on main BEFORE anyone has
   re-translated it (and cms-publish.yml deliberately withholds locale files
   from CMS branches). For that deploy cycle the old English is unreachable
   (rule 1), the recorded digest may be stale (rule 4), or a CMS-sourced
   runtime manifest verify fragment no longer matches the edited JSON. Under
   a hard gate that rolls back the CMS publish -- and the owner cannot tell
   "expected, the translation is behind" from "the site is broken". The cost
   of warning instead is one deploy showing a stale or English string, and
   assets/js/translator.js already falls back to English on any text it cannot
   match, so nothing renders wrong; it renders untranslated until a maintainer
   runs `npm run i18n:new -- --write` and adds Spanish translations.

   Code-owned keys keep the hard gate unchanged: those are the static UI
   labels in HTML/JS that a developer edits in code, and an unreachable one is
   the exact bug the rule was written for (120 of the first dictionary's 206
   values matched nothing on any page). Rules 2 and 3 stay hard for every key,
   CMS-owned included -- a locale missing a key, carrying an extra key, or
   carrying English in a locale slot is never a timing artefact. */
const CMS_DATA_FILES = new Set([
  "assets/data/catalog-config.json",
  "assets/data/content.json",
  "assets/data/events.json",
  "assets/data/products.json",
  "assets/data/quiz.json",
  "assets/data/site-reviews.json",
  "assets/data/social-feed.json",
  "assets/data/wholesale.json"
]);

function isCmsDataSource(relPath) {
  if (typeof relPath !== "string") return false;
  const normalized = relPath.replace(/\\/g, "/");
  if (CMS_DATA_FILES.has(normalized)) return true;
  return /^assets\/data\/(?:products|journal)\/[^/]+\.json$/.test(normalized);
}

const CMS_OWNED_KEYS = new Set([
  "announcement.shipping",
  "box.catBody",
  "box.catPotions",
  "box.catSalves",
  "box.catSoaks",
  "cart.apply",
  "cart.catSoak",
  "cart.freePocketSalve",
  "cart.freeTrackedShipping",
  "cart.havePromoCode",
  "cart.remove",
  "contact.customOrders",
  "contact.messageHint",
  "faq.comingSoon",
  "faq.gotQuestions",
  "faq.qCustom",
  "faq.qFreeShipping",
  "faq.qMeet",
  "faq.qReturn",
  "faq.qShelfLife",
  "faq.qShipFrom",
  "faq.qUnscented",
  "faq.title",
  "faq.whenShip",
  "gift.lede",
  "home.badge1Text",
  "home.badge1Title",
  "home.badge2Text",
  "home.badge2Title",
  "home.badge3Text",
  "home.badge3Title",
  "home.badge4Text",
  "home.badge4Title",
  "home.communityInAction",
  "home.communityText",
  "home.communityTitle",
  "home.faqIntro",
  "home.featuredEyebrow",
  "home.featuredText",
  "home.featuredTitle",
  "home.findUsInPerson",
  "home.heroText",
  "home.heroTitle",
  "home.howYallUse",
  "home.madeByHandTitle",
  "home.popUpInTheWild",
  "home.reviewsEyebrowEtsy",
  "home.ugcText",
  "home.whatYallAreSaying",
  "nav.ourStory",
  "orderStatus.emailUsedColon",
  "orderStatus.eyebrow",
  "pdp.customerReviews",
  "pdp.essentialOilsWarning",
  "pdp.externalUseOnly",
  "pdp.hadAReaction",
  "pdp.intensityMedium",
  "pdp.intensityStrong",
  "pdp.nutAllergyNote",
  "pdp.patchTestNote",
  "pdp.shippingNote",
  "pdp.stopIfIrritation",
  "quiz.eyebrow",
  "quiz.modalEyebrow",
  "quiz.modalSubtitle",
  "quiz.needApparel",
  "quiz.needApparelDesc",
  "quiz.needHydration",
  "quiz.needHydrationDesc",
  "quiz.needSalve",
  "quiz.needSalveDesc",
  "quiz.needSoaks",
  "quiz.needSoaksDesc",
  "quiz.purposeBath",
  "quiz.purposeBathDesc",
  "quiz.purposeGift",
  "quiz.purposeGiftDesc",
  "quiz.purposeSelf",
  "quiz.purposeSelfDesc",
  "quiz.start",
  "quiz.step1",
  "quiz.step2",
  "quiz.step3",
  "quiz.subtitle",
  "quiz.threeQuestions",
  "quiz.title",
  "quiz.vibeEveryday",
  "quiz.vibeEverydayDesc",
  "quiz.vibeGothic",
  "quiz.vibeGothicDesc",
  "quiz.vibeHexing",
  "quiz.vibeHexingDesc",
  "quiz.vibeRest",
  "quiz.vibeRestDesc",
  "reviews.pageHeading",
  "reviews.yourNamePlaceholder",
  "search.bathSoaks",
  "search.bedtime",
  "search.bugDefense",
  "search.drySkin",
  "search.popUpMarkets",
  "search.popularTitle",
  "shop.allergenHeading",
  "shop.apparel",
  "shop.bestseller",
  "shop.bodySkin",
  "shop.concernGlow",
  "shop.concernLongDay",
  "shop.concernOutdoor",
  "shop.concernWindDown",
  "shop.formulaHeading",
  "shop.giftCards",
  "shop.giftSets",
  "shop.inStockOnly",
  "shop.potionsSpellwork",
  "shop.ritualHome",
  "shop.salvesBalms",
  "shop.soaks",
  "shop.sort",
  "shop.title",
  "shop.unscented",
  "tpl.variantAmount",
  "tpl.variantBlend",
  "tpl.variantScent",
  "tpl.variantSize"
]);

function isBotManagedKey(key) {
  return String(key).indexOf("auto.") === 0;
}

function isCmsOwnedKey(key, runtimeManifest) {
  const k = String(key);
  if (isBotManagedKey(k) || CMS_OWNED_KEYS.has(k)) return true;
  if (runtimeManifest && Array.isArray(runtimeManifest.strings)) {
    return runtimeManifest.strings.some(function (entry) {
      return entry && entry.key === k && isCmsDataSource(entry.source);
    });
  }
  return false;
}

/* The same holds for a hand-written key whose English is text the owner types
   in /admin: the homepage headline, the quiz, the category names. Rewording
   any of them failed this gate, so the save never published (found by making
   the edits, 2026-12-11: 127 keys). They cannot be recognised afterwards --
   the old wording is gone by then -- so each good build records which keys
   those are in CMS_KEYS_PATH, and the next one knows. A key leaves the list
   only when it leaves the dictionary. */
const CMS_KEYS_PATH = "assets/data/i18n-cms-keys.json";

/* Sentences this build writes around a number the owner sets (the free
   shipping amount): in no CMS file word for word, and hers all the same. */
const CMS_NUMBER_KEYS = ["pdp.shippingNote"];

/** Every string the CMS can edit, from the files admin/config.yml writes. */
function cmsAuthoredStrings() {
  const out = [];
  const walk = function (value) {
    if (typeof value === "string") out.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  const files = ["content", "catalog-config", "events", "quiz", "site-reviews"].map(function (n) {
    return "assets/data/" + n + ".json";
  });
  ["products", "journal"].forEach(function (dir) {
    const abs = path.join(ROOT, "assets/data", dir);
    if (!fs.existsSync(abs)) return;
    fs.readdirSync(abs).forEach(function (f) {
      if (f.endsWith(".json")) files.push("assets/data/" + dir + "/" + f);
    });
  });
  files.forEach(function (rel) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) walk(JSON.parse(fs.readFileSync(abs, "utf8")));
  });
  return out;
}

/** The recorded keys still in the dictionary, plus those CMS text matches now. */
function cmsOwnedKeys(enPhrases, recorded, authored) {
  const whole = new Set(authored);
  const known = new Set(recorded.concat(CMS_NUMBER_KEYS));
  return Object.keys(enPhrases)
    .filter(function (key) {
      if (isBotManagedKey(key)) return false;
      if (known.has(key)) return true;
      /* The page adds "Note: " to the ingredients note the CMS holds. */
      const value = enPhrases[key].replace(/^Note: /, "");
      if (whole.has(value)) return true;
      /* Part of a longer answer; short words would match by accident. */
      return (
        value.length > 14 &&
        authored.some(function (text) {
          return text.indexOf(value) !== -1;
        })
      );
    })
    .sort();
}

/** Reads the record, brings it up to date on disk, and returns it as a Set. */
function syncCmsOwnedKeys(enPhrases) {
  const abs = path.join(ROOT, CMS_KEYS_PATH);
  const doc = JSON.parse(fs.readFileSync(abs, "utf8"));
  const keys = cmsOwnedKeys(enPhrases, doc.keys, cmsAuthoredStrings());
  if (JSON.stringify(keys) !== JSON.stringify(doc.keys)) {
    doc.keys = keys;
    fs.writeFileSync(abs, JSON.stringify(doc, null, 2) + "\n", "utf8");
  }
  return new Set(keys);
}

function validateDictionaryCoverage(locales, runtimeManifest, basisDoc, cmsKeys, translatedFrom) {
  const followsCms = function (key) {
    return (
      isCmsOwnedKey(key, runtimeManifest) ||
      cmsManifestKeys.has(key) ||
      Boolean(cmsKeys && cmsKeys.has(key))
    );
  };
  const problems = [];
  const warnings = [];
  const enPhrases = locales.en.phrases;
  const keys = Object.keys(enPhrases);
  if (!keys.length) {
    throw new Error("Canonical English locale has no phrases -- nothing to gate.");
  }

  const manifestStrings = (runtimeManifest && runtimeManifest.strings) || [];
  if (!manifestStrings.length) {
    throw new Error(
      "assets/data/i18n-runtime-strings.json declares no strings. The cart drawer, " +
        "search results and quiz results exist only at runtime, so an empty manifest " +
        "means this gate would report them as dead dictionary entries."
    );
  }
  const runtimeTexts = new Set(
    manifestStrings.map(function (s) {
      return s.text;
    })
  );

  /* The manifest is only trustworthy while the copy it describes still exists.
     Without this, editing a string in cart.js would leave the manifest
     asserting a string nothing renders, and rule 1 would keep passing over a
     dictionary entry that can never match again. Each entry names the file that
     decides its wording and the literal fragments of that file which have to
     survive -- for a string the site assembles from data plus a template
     ("+ Item 1", "SALVES") the fragments are the template and the datum, since
     the finished string is a literal nowhere. */
  const sourceCache = {};
  function readSource(rel) {
    if (!Object.hasOwn(sourceCache, rel)) {
      const p = path.join(ROOT, rel);
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, "utf8");
        sourceCache[rel] = { raw: raw, decoded: decodeHtmlEntities(raw) };
      } else {
        sourceCache[rel] = null;
      }
    }
    return sourceCache[rel];
  }
  const cmsManifestKeys = new Set();
  manifestStrings.forEach(function (entry) {
    const isCmsEntry = isCmsDataSource(entry.source);
    if (isCmsEntry && entry.key) cmsManifestKeys.add(entry.key);
    const cached = entry.source ? readSource(entry.source) : null;
    if (cached === null) {
      problems.push(
        "runtime manifest entry '" +
          entry.key +
          "' names a source that does not exist: " +
          JSON.stringify(entry.source)
      );
      return;
    }
    const src = cached.raw;
    const decoded = cached.decoded;
    const fragments =
      Array.isArray(entry.verify) && entry.verify.length ? entry.verify : [entry.text];
    const missing = fragments.filter(function (frag) {
      return src.indexOf(frag) === -1 && decoded.indexOf(frag) === -1;
    });
    if (missing.length) {
      const detail =
        "runtime manifest entry '" +
        entry.key +
        "' no longer matches " +
        entry.source +
        " -- missing " +
        JSON.stringify(missing);
      const owned = isCmsEntry || (cmsKeys && entry.source.indexOf("assets/data/") === 0);
      if (owned) {
        warnings.push(
          "CMS-sourced " +
            detail +
            ". Expected after a CMS copy edit until translations and " +
            "i18n-runtime-strings.json are synced."
        );
      } else {
        problems.push(detail);
      }
    }
  });

  // Rule 1: reachability.
  const htmlPages = collectBuiltHtml();
  if (!htmlPages.length) {
    throw new Error("No built HTML pages found -- refusing to report dictionary coverage.");
  }
  const scripts = collectShippedScripts();
  const pages = htmlPages.concat(scripts);
  /* Copy a page shows only in some state of the catalogue ("Notify me when it
     launches", with nothing left to launch) is on no page today and still in
     the template that writes it. */
  const template = fs.readFileSync(path.join(ROOT, "scripts/build-site-data.js"), "utf8");
  const templateText = decodeHtmlEntities(template);
  const unreachable = [];
  const unreachableCmsKeys = [];
  keys.forEach(function (key) {
    const value = enPhrases[key];
    if (runtimeTexts.has(value)) return;
    const found = pages.some(function (page) {
      return page.text.indexOf(value) !== -1;
    });
    if (found || template.indexOf(value) !== -1 || templateText.indexOf(value) !== -1) return;
    if (followsCms(key)) {
      unreachableCmsKeys.push(key + " = " + JSON.stringify(value));
    } else {
      unreachable.push(key + " = " + JSON.stringify(value));
    }
  });
  if (unreachable.length) {
    problems.push(
      unreachable.length +
        " English dictionary value(s) appear nowhere in the built site and are not " +
        "declared as runtime strings, so the translator can never match them:\n    " +
        unreachable.join("\n    ")
    );
  }
  if (unreachableCmsKeys.length) {
    warnings.push(
      unreachableCmsKeys.length +
        " CMS-owned key(s) appear nowhere in the built site -- the CMS copy they came " +
        "from was edited or removed. `npm run i18n:new -- --write` prunes the auto.* " +
        "ones and mints the new copy; re-word the others in locales/en.json and es.json:\n    " +
        unreachableCmsKeys.join("\n    ")
    );
  }

  // Rules 2 and 3: completeness, and difference from English.
  SUPPORTED_LOCALES.slice(1).forEach(function (lang) {
    const phrases = locales[lang] && locales[lang].phrases;
    if (!phrases) {
      problems.push("locale '" + lang + "' has no phrases");
      return;
    }
    const missing = [];
    const identical = [];
    keys.forEach(function (key) {
      const value = phrases[key];
      if (typeof value !== "string" || !value.trim()) {
        missing.push(key);
        return;
      }
      if (value === enPhrases[key]) {
        const allowed = IDENTICAL_BY_DESIGN[key] && IDENTICAL_BY_DESIGN[key][lang];
        if (!allowed) identical.push(key + " = " + JSON.stringify(value));
      }
    });
    const extra = Object.keys(phrases).filter(function (k) {
      return !Object.hasOwn(enPhrases, k);
    });
    if (missing.length) {
      /* The `auto.` prefix is minted by scripts/i18n-new-strings.js, so a run
         of missing auto.* keys is not a mistake -- it is the expected state
         between discovery and translation, and saying so here is the
         difference between "the build is broken" and "the next step has not
         run yet". */
      const fromDiscovery = missing.filter(function (k) {
        return k.indexOf("auto.") === 0;
      });
      problems.push(
        "locale '" +
          lang +
          "' is missing or has empty values for " +
          missing.length +
          " key(s): " +
          missing.slice(0, 12).join(", ") +
          (missing.length > 12 ? ", ... (+" + (missing.length - 12) + " more)" : "") +
          (fromDiscovery.length
            ? "\n    " +
              fromDiscovery.length +
              " of them are auto.* keys that `npm run i18n:new -- --write` just added; " +
              "the translation step fills them in. Re-run `npm run i18n:new` for the full list."
            : "")
      );
    }
    if (extra.length) {
      problems.push(
        "locale '" +
          lang +
          "' has " +
          extra.length +
          " key(s) that en.json does not: " +
          extra.slice(0, 12).join(", ")
      );
    }
    if (identical.length) {
      problems.push(
        "locale '" +
          lang +
          "' leaves " +
          identical.length +
          " value(s) identical to English with no entry in IDENTICAL_BY_DESIGN:\n    " +
          identical.join("\n    ")
      );
    }
  });

  // Rule 4: the English has not drifted away from what was translated.
  const basis = (basisDoc && basisDoc.basis) || null;
  if (!basis) {
    throw new Error(
      "assets/data/i18n-translation-basis.json is missing or has no `basis` map. " +
        "Without it nothing detects an English string that changed after it was translated."
    );
  }
  const stale = [];
  const staleCmsKeys = [];
  keys.forEach(function (key) {
    const recorded = basis[key];
    const actual = digestEnglish((translatedFrom || enPhrases)[key]);
    let detail = null;
    if (recorded === undefined) detail = key + " (no recorded basis)";
    else if (recorded !== actual) detail = key + " -> " + JSON.stringify(enPhrases[key]);
    if (!detail) return;
    if (followsCms(key)) staleCmsKeys.push(detail);
    else stale.push(detail);
  });
  if (stale.length) {
    problems.push(
      stale.length +
        " key(s) whose English changed since the five translations were authored " +
        "against it. Re-translate them, then re-record with " +
        "`node scripts/extract-i18n-strings.js --record-basis`:\n    " +
        stale.join("\n    ")
    );
  }
  if (staleCmsKeys.length) {
    warnings.push(
      staleCmsKeys.length +
        " CMS-owned key(s) whose English drifted from its recorded basis. Expected " +
        "after a CMS copy edit until the key is re-translated by hand and its digest " +
        "re-recorded:\n    " +
        staleCmsKeys.join("\n    ")
    );
  }

  /* Warnings print whether the gate passes or fails, and before the failure, so
     a maintainer reading a red build is not told about the lag instead of the
     break. */
  warnings.forEach(function (warning) {
    console.warn("[build] WARNING dictionary coverage: " + warning);
  });

  if (problems.length) {
    throw new Error("Dictionary coverage gate failed:\n  - " + problems.join("\n  - "));
  }
  console.log(
    "[build] dictionary coverage: " +
      keys.length +
      " key(s) x " +
      SUPPORTED_LOCALES.length +
      " locales, all reachable in " +
      htmlPages.length +
      " built pages, " +
      scripts.length +
      " shipped scripts or the runtime manifest"
  );
  return true;
}

/* ---------- CMS integration IDs ----------
   Every one of these lands in either an HTML attribute or a JavaScript
   string literal inside a CSP-hashed inline script, and all of them are
   editable from /admin. The sinks below escape properly now, but a value
   that isn't a plausible ID is a mistake or an attack either way, so the
   build refuses it outright rather than shipping an escaped payload. The
   same patterns are declared as `pattern:` validators in admin/config.yml so
   the CMS rejects them before they are ever committed -- this check is the
   backstop for a hand-edit or a direct commit. */
const SITE_ID_RULES = [
  {
    key: "tawkToPropertyId",
    re: /^[A-Za-z0-9]{1,40}$/,
    placeholders: ["YOUR_TAWKTO_PROPERTY_ID"],
    describe: "letters and digits only, 1-40 characters"
  },
  {
    key: "tawkToWidgetId",
    re: /^[A-Za-z0-9]{1,40}$/,
    placeholders: ["YOUR_TAWKTO_WIDGET_ID"],
    describe: "letters and digits only, 1-40 characters"
  },
  {
    key: "umamiWebsiteId",
    re: /^[A-Za-z0-9-]{0,64}$/,
    placeholders: ["YOUR_UMAMI_WEBSITE_ID"],
    describe: "letters, digits and hyphens only, up to 64 characters"
  },
  {
    key: "formspreeContactId",
    re: /^[A-Za-z0-9_-]{1,64}$/,
    placeholders: ["YOUR_FORM_ID"],
    describe: "letters, digits, underscore and hyphen only, 1-64 characters"
  },
  {
    key: "formspreeReviewId",
    re: /^[A-Za-z0-9_-]{1,64}$/,
    placeholders: ["YOUR_FORMSPREE_FORM_ID"],
    describe: "letters, digits, underscore and hyphen only, 1-64 characters"
  },
  {
    key: "formspreeRestockId",
    re: /^[A-Za-z0-9_-]{1,64}$/,
    placeholders: ["YOUR_FORMSPREE_FORM_ID"],
    describe: "letters, digits, underscore and hyphen only, 1-64 characters"
  },
  {
    key: "stripePublishableKey",
    re: /^pk_(?:live|test)_[A-Za-z0-9]{10,128}$/,
    placeholders: [],
    describe:
      "empty or a Stripe publishable key starting with pk_live_ or pk_test_ (never sk_live_, sk_test_, rk_live_, or rk_test_)"
  },
  {
    key: "turnstileSiteKey",
    re: /^(?:0x4|[1-3]x)[A-Za-z0-9_-]{16,64}$/,
    placeholders: [],
    describe:
      "empty or a Cloudflare Turnstile site key (0x4... or 1x/2x/3x test key, 18-67 characters)"
  }
];

function validateSiteIds(site) {
  const problems = [];
  SITE_ID_RULES.forEach(function (rule) {
    const value = site ? site[rule.key] : undefined;
    if (value === undefined || value === null) return;
    const str = String(value).trim();
    // An empty field means "not configured yet" -- every one of these is
    // optional in /admin and the sinks below already handle the empty case.
    if (str === "") return;
    if (rule.placeholders.indexOf(str) !== -1) return;
    if (rule.key === "stripePublishableKey" && /^(?:sk|rk)_(?:live|test)_/i.test(str)) {
      const prefix = str.slice(0, 8);
      problems.push(
        '  - site.stripePublishableKey starts with secret/restricted key prefix "' +
          prefix +
          '..."\n      allowed: ' +
          rule.describe +
          " — remove this secret key from content.json and rotate it in Stripe immediately"
      );
      return;
    }
    if (!rule.re.test(str)) {
      const placeholderNote = rule.placeholders.length
        ? " (or the placeholder " + rule.placeholders[0] + ")"
        : "";
      problems.push(
        "  - site." +
          rule.key +
          ' is "' +
          str +
          '"\n      allowed: ' +
          rule.describe +
          placeholderNote
      );
    }
  });
  if (problems.length) {
    console.error(
      "\n[build] assets/data/content.json has integration IDs that don't look like IDs:\n" +
        problems.join("\n") +
        "\n\n        These values are written into HTML attributes and into the inline\n" +
        "        live-chat script, so the build stops rather than publishing them.\n" +
        "        Fix the field in /admin (Site Settings) or in content.json and rebuild.\n"
    );
    process.exit(1);
  }
}

// Default storefront copy for optional footer and newsletter CMS fields when left blank.
const SITE_FOOTER_COPY_DEFAULTS = {
  footerTagline:
    "Handmade self-care for the black sheep & bold hearts. Mixed, poured, and stirred in small batches.",
  newsletterTitle: "Get 10% Off Your First Order",
  newsletterSubtext:
    "Drop your email for a welcome code, plus new batch alerts, market dates, and the occasional bad pun. No spam, unsubscribe whenever."
};

function resolveSiteFooterCopy(site, key) {
  const raw = site && typeof site[key] === "string" ? site[key].trim() : "";
  return raw || SITE_FOOTER_COPY_DEFAULTS[key] || "";
}

const CONTACT_PLACEHOLDER_DEFAULTS = {
  name: "Your name or handle",
  email: "you@email.com",
  message:
    "Got a custom salve blend in mind, need 50 favors for your gay wedding, or checking market stock before Saturday?"
};

// Rewrite the placeholder="" of an <input> or <textarea> carrying id="elementId".
// HTML comment markers cannot live inside attribute values (see stripMarkersInsideAttributes),
// so contact form placeholders are updated idempotently by element id.
function setControlPlaceholder(html, elementId, placeholderValue) {
  const targetId = String(elementId || "");
  if (!targetId) return html;
  const escaped = escapeHtml(String(placeholderValue || ""));
  return html.replace(/<(?:input|textarea)\b[^>]*>/gi, function (tag) {
    const idAttr = /\sid=(["'])([^"']*)\1/i.exec(tag);
    if (!idAttr || idAttr[2] !== targetId) return tag;
    if (/\splaceholder=(["'])[^"']*\1/i.test(tag)) {
      return tag.replace(/(\splaceholder=)(["'])[^"']*\2/i, function (m, pre) {
        return pre + '"' + escaped + '"';
      });
    }
    return tag.replace(/(\s*\/?>)$/, function (m, end) {
      return ' placeholder="' + escaped + '"' + end;
    });
  });
}

// Rewrite the action="" of every <form> carrying `className`. Class matching
// is by whole token, so "contact-form" never matches "contact-form-col".
function setFormAction(html, className, actionValue) {
  return html.replace(/<form\b[^>]*>/g, function (tag) {
    const classAttr = /\sclass="([^"]*)"/.exec(tag);
    if (!classAttr || classAttr[1].trim().split(/\s+/).indexOf(className) === -1) return tag;
    if (!/\saction="/.test(tag)) return tag;
    return tag.replace(/(\saction=")[^"]*(")/, function (m, pre, post) {
      return pre + actionValue + post;
    });
  });
}

function slugify(text) {
  if (!text) return "";
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function generateUniqueId(existingSet, rawName, fallbackPrefix, index) {
  const base = slugify(rawName) || fallbackPrefix + "-" + (index + 1);
  let candidate = base;
  let counter = 2;
  while (existingSet.has(candidate)) {
    candidate = base + "-" + counter;
    counter++;
  }
  existingSet.add(candidate);
  return candidate;
}

function assignVolumePricingIds(volumePricing) {
  const rules = Array.isArray(volumePricing) ? volumePricing : [];
  const usedIds = new Set();
  rules.forEach(function (rule) {
    if (rule && typeof rule.id === "string" && rule.id.trim()) {
      usedIds.add(rule.id.trim());
    }
  });
  rules.forEach(function (rule, idx) {
    if (!rule || typeof rule !== "object") return;
    if (!rule.id || !String(rule.id).trim()) {
      rule.id = generateUniqueId(usedIds, rule.name || rule.label, "deal", idx);
    }
  });
  return rules;
}

function assignSocialFeedIds(socialFeed) {
  const posts = socialFeed && Array.isArray(socialFeed.posts) ? socialFeed.posts : [];
  const usedIds = new Set();
  posts.forEach(function (post) {
    if (post && typeof post.id === "string" && post.id.trim()) {
      usedIds.add(post.id.trim());
    }
  });
  posts.forEach(function (post, idx) {
    if (!post || typeof post !== "object") return;
    if (!post.id || !String(post.id).trim()) {
      const captionSnippet = post.caption ? String(post.caption).slice(0, 30) : "";
      post.id = generateUniqueId(usedIds, captionSnippet || post.productName, "social", idx);
    }
  });
  return posts;
}

function assignQuizIds(quiz) {
  if (!quiz || !Array.isArray(quiz.questions)) return quiz;
  const usedQuestionIds = new Set();
  const usedQuestionNames = new Set();
  quiz.questions.forEach(function (q) {
    if (!q || typeof q !== "object") return;
    if (typeof q.id === "string" && q.id.trim()) usedQuestionIds.add(q.id.trim());
    if (typeof q.name === "string" && q.name.trim()) usedQuestionNames.add(q.name.trim());
  });
  quiz.questions.forEach(function (q, qIdx) {
    if (!q || typeof q !== "object") return;
    if (!q.id || !String(q.id).trim()) {
      q.id = generateUniqueId(usedQuestionIds, q.title, "question", qIdx);
    }
    if (!q.name || !String(q.name).trim()) {
      q.name = generateUniqueId(usedQuestionNames, "quiz-" + q.id, "quiz-question", qIdx);
    }
    if (Array.isArray(q.options)) {
      const usedOptionValues = new Set();
      q.options.forEach(function (opt) {
        if (opt && typeof opt.value === "string" && opt.value.trim()) {
          usedOptionValues.add(opt.value.trim());
        }
      });
      q.options.forEach(function (opt, optIdx) {
        if (!opt || typeof opt !== "object") return;
        if (!opt.value || !String(opt.value).trim()) {
          opt.value = generateUniqueId(usedOptionValues, opt.label, "option", optIdx);
        }
      });
    }
  });
  return quiz;
}

/* Unlike products/bundles/reviews/social posts, events.json has never had
   its own id auto-generation -- a blank id shipped "events.html#undefined"
   (search results, the ICS UID and the event card's own `id` attribute all
   read ev.id; see build-site-data's searchEvents mapping and
   assets/js/main.js's eventCardHTML). Assign one from name + date rather
   than name alone, so two recurring markets that share a name but not a
   date get distinct slugs without falling through to the counter suffix
   (which is stable only as long as array order doesn't change), and never
   touch an id that's already there. */
function ensureEventId(evt, usedIds, idx) {
  if (!evt.id) {
    const base = [evt.name, evt.date].filter(Boolean).join(" ");
    evt.id = generateUniqueId(usedIds, base, "event", idx);
  } else {
    usedIds.add(evt.id);
  }
  return evt.id;
}

/* Every event's id, for the whole calendar. Ids the file already holds are
   claimed FIRST, so a blank one is generated around them: one pass in array
   order used to let a market with no id take "<name>-<date>" and then a
   workshop that already held that very id (its ticket's ledger key) claim it
   too, unchecked -- two cards with one DOM id, one pickup label, and a share
   link landing on the wrong card (red team, 2026-10-08). Two upcoming
   entries holding the same id is a build error; a duplicate among past
   entries (a record, nothing sells there) is only warned about. */
function assignEventIds(events) {
  const upcoming = events && Array.isArray(events.upcoming) ? events.upcoming : [];
  const past = events && Array.isArray(events.past) ? events.past : [];
  const used = new Set();
  const holder = new Map(); // id -> the name of the upcoming entry holding it
  upcoming.forEach(function (evt) {
    if (!evt || !evt.id) return;
    if (used.has(evt.id)) {
      /* The cause is the ID field, not the names: an entry copied in the CMS
         keeps the ID of the one it was copied from, and the field is
         read-only there -- so "rename one of them", which this used to say,
         could not fix it (red team, 2026-10-09). */
      throw new Error(
        "Two upcoming events in assets/data/events.json have the same ID, " +
          JSON.stringify(evt.id) +
          ": " +
          JSON.stringify(holder.get(evt.id)) +
          " and " +
          JSON.stringify(evt.name || "(no name)") +
          ". The ID field causes this, not the names: an event or workshop copied in the " +
          "CMS keeps the ID of the one it was copied from, and the CMS shows that field " +
          "read-only, so renaming will not fix it. Run `node scripts/stamp-workshop-ids.js` " +
          "(the CMS publish runs it before every build), which gives the copy an ID of its " +
          'own -- or, editing the file by hand, delete the copy\'s "id" line.'
      );
    }
    used.add(evt.id);
    holder.set(evt.id, evt.name || "(no name)");
  });
  past.forEach(function (evt) {
    if (!evt || !evt.id) return;
    if (used.has(evt.id)) {
      console.warn('[events] more than one event has the id "' + evt.id + '".');
    }
    used.add(evt.id);
  });
  upcoming.forEach(function (evt, idx) {
    if (evt && !evt.id) ensureEventId(evt, used, idx);
  });
  past.forEach(function (evt, idx) {
    if (evt && !evt.id) ensureEventId(evt, used, idx);
  });
  return events;
}

/* Workshops & classes (the CMS's "Workshops & classes" list, events.json
   `workshops`). The same rule workers/state/tickets.js sellsTicketsOnSite()
   applies before the Worker will price a ticket -- the two MUST agree, or a
   card offers a ticket checkout refuses (scripts/worker-tickets.test.js pins
   them together): a positive price, a whole number of spots, and no outside
   ticket link. */
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* "Tickets available" was actually filled in: a number, or a string with
   something in it. Shared with assets/js/main.js and admin/preview-templates.js
   via assets/js/workshop-utils.js (mirror of workers/state/tickets.js). */

/* Folds events.json's `workshops` into `upcoming`, so everything that reads
   the calendar -- the events page, the countdown, search, Event JSON-LD, the
   day-after archive and the cart's pickup list -- has them with no second
   code path. Each one gets `kind: "workshop"`, its id (the CMS id, else the
   slug of "<name> <date>" ensureEventId would make; the Worker derives the
   same one, so it has to be the bare slug -- never a "-2" suffix) and, when
   tickets sell on the site, the cart line id `ticketId`. Mutates and returns
   `events`; `workshops` is removed so nothing reads them twice. */
/* An upcoming market or a workshop that ends before it starts is refused,
   naming the event. Built anyway, a market dated 2026-12-12 with an end date
   of 2026-12-11 shipped a zero-length calendar (.ics) entry -- DTSTART =
   DTEND -- and was archived to "Recent Appearances" on its own opening day,
   because the archive judges by endDate (red team, 2026-10-09). Compared
   only when both are written YYYY-MM-DD; a workshop's dates are held to
   that format below, and a market's free-form dates are not this check's
   business. Past entries are a record and are left alone. */
function assertEventDateRanges(events) {
  const issues = cmsRules.validateEventDateRanges(events).filter(function (issue) {
    return issue.severity === "error";
  });
  if (issues.length) {
    throw new Error(issues[0].message + " " + issues[0].fix);
  }
}

function isPastWorkshopEvent(ev) {
  if (!ev || typeof ev !== "object") return false;
  if (ev.kind === "workshop") return true;
  if (typeof ev.ticketId === "string" && ev.ticketId.trim()) return true;
  if (typeof ev.type === "string" && ev.type.trim().toLowerCase() === "workshop") return true;
  return false;
}

function splitEventsForClient(events) {
  const src = events && typeof events === "object" ? events : {};
  const allPast = Array.isArray(src.past) ? src.past : [];
  const pastWorkshops = [];
  const pastMarkets = [];
  allPast.forEach(function (ev) {
    if (isPastWorkshopEvent(ev)) {
      pastWorkshops.push(ev);
    } else {
      pastMarkets.push(ev);
    }
  });
  return {
    coreEvents: Object.assign({}, src, { past: pastWorkshops }),
    pastMarkets: pastMarkets
  };
}

function mergeWorkshopsIntoUpcoming(events) {
  if (!events || typeof events !== "object") return events;
  assertEventDateRanges(events);
  const workshops = Array.isArray(events.workshops) ? events.workshops : [];
  if (!Array.isArray(events.upcoming)) events.upcoming = [];
  const seen = new Map(); // id -> the name of the workshop holding it
  workshops.forEach(function (w) {
    if (!w || typeof w !== "object") return;
    const id =
      typeof w.id === "string" && w.id.trim()
        ? w.id.trim()
        : slugify([w.name, w.date].filter(Boolean).join(" "));
    if (!id) {
      throw new Error(
        "A workshop in assets/data/events.json has neither a name nor a date -- it needs both."
      );
    }
    /* Both, not either: workers/state/tickets.js ticketEntriesOf() prices
       only a workshop with a name and a YYYY-MM-DD date, so a card without
       one would offer a Buy Tickets button checkout refuses as unknown -- and
       a date the archive cannot compare ("11/20/2026" sorts before any
       "2026-..." string) moves the workshop to "Recent Appearances" the day it
       is published, with no warning (red team, 2026-10-08). The CMS form
       requires both and writes the date as YYYY-MM-DD; this catches a hand
       edit. */
    if (!w.name || !ISO_DAY_RE.test(String(w.date || ""))) {
      throw new Error(
        'The workshop "' +
          (w.name || id) +
          '" in assets/data/events.json needs a name and a date written YYYY-MM-DD (got ' +
          JSON.stringify(w.date === undefined ? null : w.date) +
          ")."
      );
    }
    if (w.endDate !== undefined && w.endDate !== "" && !ISO_DAY_RE.test(String(w.endDate))) {
      throw new Error(
        'The workshop "' +
          w.name +
          '" in assets/data/events.json has an end date not written YYYY-MM-DD (got ' +
          JSON.stringify(w.endDate) +
          ")."
      );
    }
    if (seen.has(id)) {
      /* Name the ID as the cause, and a fix that works: a copied workshop
         keeps the Workshop ID of the one it was copied from, and that field
         is read-only in the CMS -- "give one of them a different name",
         which this used to say, could not fix it (red team, 2026-10-09). */
      throw new Error(
        "Two workshops in assets/data/events.json have the same Workshop ID, " +
          JSON.stringify(id) +
          ": " +
          JSON.stringify(seen.get(id)) +
          " and " +
          JSON.stringify(w.name) +
          ". Either one was copied from the other (a copy keeps the Workshop ID, which the " +
          "CMS shows read-only, so renaming will not fix it), or two have the same name and " +
          "date and no ID yet. Run `node scripts/stamp-workshop-ids.js` (the CMS publish " +
          "runs it before every build), which gives the copy an ID of its own -- or, editing " +
          'the file by hand, delete the copy\'s "id" line.'
      );
    }
    seen.set(id, w.name);
    const merged = Object.assign({}, w, { id: id, kind: "workshop" });
    if (workshopSellsOnSite(w)) merged.ticketId = "ticket-" + id;
    /* Reuse the shared CMS workshop ticketing validator so CI build logs and
       the CMS pre-save banner report the exact same diagnostics. */
    const ticketIssues = cmsRules.validateWorkshopTicketing({ workshops: [merged] });
    ticketIssues.forEach(function (issue) {
      console.warn("[workshops] " + issue.message + " " + issue.fix);
    });
    if (typeof w.image === "string" && w.image.trim()) {
      const rel = w.image.trim().replace(/^\/+/, "");
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(w.image.trim())) {
        console.warn(
          '[workshops] "' +
            (w.name || id) +
            '" ticket image ' +
            w.image +
            " is an outside link -- upload the photo instead; the cart and checkout use the logo."
        );
      } else if (!fs.existsSync(path.join(ROOT, rel))) {
        console.warn(
          '[workshops] "' + (w.name || id) + '" ticket image ' + w.image + " is not in the repo."
        );
      }
    }
    events.upcoming.push(merged);
  });
  delete events.workshops;
  return events;
}
/* A bundle's price is either set outright (`price`) or worked out as a
   percentage off the sum of its parts (`discountPercent`, the older form
   and still the fallback). A chosen member option that costs more (the
   8 oz shea, the 24 oz soak) is added ON TOP:
     - explicit price: at face value, so a $5 upgrade costs $5;
     - percentage: folded into the full price before the discount, which is
       what that model has always done.
   Either way the picker never hands out a free upgrade. The identical rule
   lives in assets/js/cart.js, workers/checkout.js and
   scripts/build-site-data.js and the three MUST agree -- the Worker is the
   one that actually charges, and a mismatch means the drawer quotes a price
   the customer is not billed.

   fullPrice stays the sum of the parts either way -- it is the crossed-out
   "was" price on the card. A hand-set price CAN drift out of sync after a
   component's price changes, which the percentage form could not, so
   assertBundlePricesSane() below refuses to build a set that has stopped
   being a saving. Returns null (and lets the caller fail loudly) if a
   bundle references a product ID that doesn't exist. */
function bundlePricing(b, productsMap) {
  return cmsRules.bundlePricing(b, productsMap || PRODUCTS_BY_ID || {});
}

/* A hand-set bundle price is a number somebody typed, so it can quietly stop
   making sense after a component's price moves: a set that costs the same as
   (or more than) buying the pieces separately is worse than no set at all,
   and one that has drifted to a huge discount is usually a typo. Fail the
   build on the first, warn on the second (enforced via cmsRules.validateBundles). */
function assertBundlePricesSane(bundles, productsMap) {
  const issues = cmsRules.validateBundles(bundles || [], {
    productsById: productsMap || PRODUCTS_BY_ID || {},
    includeBundleDiscountWarnings: true
  });
  issues.forEach(function (issue) {
    if (issue.ruleId === "bundle-price-inversion") {
      throw new Error(issue.message + "\n        " + issue.fix);
    }
    if (issue.ruleId === "bundle-discount-range") {
      console.warn("[build] " + issue.message);
    }
  });
}

function formatEventMapDestination(ev) {
  if (!ev) return "Landrum, SC";
  if (ev.coordinates) {
    if (typeof ev.coordinates === "string" && ev.coordinates.trim()) {
      return ev.coordinates.trim();
    }
    if (typeof ev.coordinates === "object" && ev.coordinates !== null) {
      var lat = ev.coordinates.lat != null ? ev.coordinates.lat : ev.coordinates.latitude;
      var lng =
        ev.coordinates.lng != null
          ? ev.coordinates.lng
          : ev.coordinates.lon != null
            ? ev.coordinates.lon
            : ev.coordinates.longitude;
      if (lat != null && lng != null) {
        return lat + "," + lng;
      }
    }
  }
  if (ev.address) {
    var addr = String(ev.address).trim();
    var addrParts = [];
    if (ev.venue && addr.indexOf(ev.venue) === -1) {
      addrParts.push(String(ev.venue).trim());
    }
    addrParts.push(addr);
    if (ev.location && addr.indexOf(ev.location) === -1) {
      addrParts.push(ev.location);
    }
    if (
      ev.zip &&
      addr.indexOf(ev.zip) === -1 &&
      (!ev.location || ev.location.indexOf(ev.zip) === -1)
    ) {
      addrParts.push(ev.zip);
    }
    return addrParts.join(", ");
  }
  if (ev.note && ev.zip && ev.note.indexOf(ev.zip) !== -1) {
    var match = ev.note.match(/^([^.]+?\b\d{5}\b)/);
    if (match) return match[1].trim();
  }
  var parts = [];
  if (ev.venue) {
    parts.push(ev.venue);
  } else if (ev.name) {
    parts.push(ev.name);
  }
  if (ev.location) parts.push(ev.location);
  if (ev.zip && (!ev.location || ev.location.indexOf(ev.zip) === -1)) parts.push(ev.zip);
  return parts.length ? parts.join(", ") : "Landrum, SC";
}

/* Escapes a string for literal use inside `new RegExp(...)`. Needed wherever
   CMS-supplied text is compiled into a pattern: an event location such as
   "Asheville (NC" is an unbalanced group and would otherwise throw a
   SyntaxError and fail the whole build. */
function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* Matches one comma-split piece of an event's location (plus the comma and
   space before it) inside the street line. The piece must not run on into a
   word character -- `(?!\w)` -- which is what `\b` meant for a piece ending
   in a letter. `\b` itself was wrong for a piece that ENDS in punctuation:
   after "Asheville (NC)" it needs a word character next, so at the end of
   the street it never matched and the city stayed on the card twice. Same
   rule in main.js's resolveEventDetails(). */
function locationPartPattern(part) {
  return new RegExp(",?\\s*" + escapeRegExp(part) + "(?!\\w)", "gi");
}

/* Works out an event's venue / street / note from whichever of the CMS
   fields are filled in. Older entries carried the whole address inside
   `note`, so when venue or address is blank the note is parsed for a
   street-and-zip prefix. Module-level (not inside buildSiteData) so the
   unit suite can feed it hostile locations directly. */
function resolveEventDetails(ev) {
  let venue = ev && ev.venue ? String(ev.venue).trim() : "";
  let street = ev && ev.address ? String(ev.address).trim() : "";
  const rawNote = ev && ev.note ? String(ev.note).trim() : "";
  let note = rawNote;

  if ((!venue || !street) && rawNote) {
    const m = rawNote.match(/^([^.]+?\b(?:[A-Z]{2}\s+\d{5}|\d{5})\b)\.?\s*(.*)$/);
    if (m) {
      const addrPart = m[1].trim();
      const rest = m[2] ? m[2].trim() : "";
      const chunks = addrPart.split(/\s*,\s*/);
      const locStr = ev && ev.location ? ev.location.toLowerCase() : "";
      const zipStr = ev && ev.zip ? String(ev.zip).trim() : "";
      const remaining = [];
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i].trim();
        const cLower = c.toLowerCase();
        if (zipStr && c === zipStr) continue;
        if (/^[A-Z]{2}\s+\d{5}$/i.test(c)) continue;
        if (locStr && (locStr.indexOf(cLower) !== -1 || cLower.indexOf(locStr) !== -1)) continue;
        if (/^(?:NC|SC|GA|TN|VA)\b/i.test(c) && /\d{5}/.test(c)) continue;
        remaining.push(c);
      }
      if (!venue && !street) {
        if (remaining.length >= 2) {
          venue = remaining[0];
          street = remaining.slice(1).join(", ");
        } else if (remaining.length === 1) {
          if (/\d/.test(remaining[0])) {
            street = remaining[0];
          } else {
            venue = remaining[0];
          }
        }
      } else if (!street && remaining.length) {
        street = remaining.join(", ");
      }
      note = rest;
    }
  }

  if (street && ev && ev.location) {
    const locParts = ev.location.split(/\s*,\s*/);
    for (let j = 0; j < locParts.length; j++) {
      const lp = locParts[j].trim();
      if (lp && street.indexOf(lp) !== -1) {
        street = street.replace(locationPartPattern(lp), "").trim();
      }
    }
  }

  return {
    venue: venue,
    street: street,
    note: note
  };
}

const EVENT_CALENDAR_ICON_SVG =
  '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>';

const EVENT_MAP_PIN_ICON_SVG =
  '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>';

/* Renders the shared <div class="card-body"> markup used by both the
   past-events carousel and the upcoming-markets grid in events.html. */
function renderEventCardBodyHtml(ev, opts) {
  const event = ev || {};
  const cfg = opts || {};
  const indent =
    typeof cfg.indent === "string"
      ? cfg.indent
      : typeof cfg.indent === "number"
        ? " ".repeat(cfg.indent)
        : "";
  const inner = indent + "  ";
  const category = event.type || cfg.defaultCategory || "";
  const cardCat = category
    ? inner + '<span class="card-cat">' + escapeHtml(category) + "</span>\n"
    : "";
  const details = resolveEventDetails(event);
  const venue = details.venue;
  const street = details.street;
  /* A past card kept its invitation ("Come find our table.") after
     the market closed (2026-12 audit); main.js trims it the same way. */
  const note = cfg.trimPastInvitation
    ? String(details.note || "")
        .replace(/\s*Come find our table\.?\s*$/i, "")
        .trim()
    : details.note;

  let venueAddressHtml = "";
  if (venue && street) {
    venueAddressHtml =
      inner +
      '<p class="event-venue-address">' +
      '<span class="event-place">' +
      escapeHtml(venue) +
      '</span> <span class="event-addr-divider" aria-hidden="true">·</span> <span class="event-street">' +
      escapeHtml(street) +
      "</span></p>\n";
  } else if (venue) {
    venueAddressHtml =
      inner +
      '<p class="event-venue-address"><span class="event-place">' +
      escapeHtml(venue) +
      "</span></p>\n";
  } else if (street) {
    venueAddressHtml =
      inner +
      '<p class="event-venue-address"><span class="event-street">' +
      escapeHtml(street) +
      "</span></p>\n";
  }

  const cardNote = note ? inner + '<p class="event-desc">' + escapeHtml(note) + "</p>\n" : "";
  const actionsHtml = cfg.actionsHtml || "";

  return (
    indent +
    '<div class="card-body">\n' +
    cardCat +
    inner +
    "<h3>" +
    escapeHtml(event.name) +
    "</h3>\n" +
    inner +
    '<p class="event-date"><time datetime="' +
    escapeHtml(event.date || "") +
    '">' +
    EVENT_CALENDAR_ICON_SVG +
    " " +
    escapeHtml(event.dateLabel) +
    "</time></p>\n" +
    (event.location
      ? inner +
        '<p class="event-location"><span class="event-venue-name">' +
        EVENT_MAP_PIN_ICON_SVG +
        " " +
        escapeHtml(event.location) +
        "</span></p>\n"
      : "") +
    venueAddressHtml +
    cardNote +
    actionsHtml +
    indent +
    "</div>\n"
  );
}

function generateGoogleMapsDirUrl(ev) {
  var dest = formatEventMapDestination(ev);
  return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(dest);
}

function generateAppleMapsDirUrl(ev) {
  var dest = formatEventMapDestination(ev);
  return "https://maps.apple.com/?daddr=" + encodeURIComponent(dest);
}

function validatePairsWith(products, productsMap) {
  const map = productsMap || PRODUCTS_BY_ID || {};
  (products || []).forEach(function (p) {
    const issues = cmsRules
      .validatePairsWithProduct(p, { productsById: map })
      .filter(function (issue) {
        return issue.severity === "error";
      });
    if (issues.length) {
      throw new Error(issues[0].message);
    }
  });
  return true;
}

function renderSocialRowHtml(social) {
  const soc = social || {};
  const links = [];

  const icons = {
    instagram: {
      label: "Instagram (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1"/></svg>'
    },
    tiktok: {
      label: "TikTok (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M15 3c.4 2.3 2 4 4.7 4.2v3c-1.7 0-3.3-.5-4.7-1.4v6.7c0 3.1-2.5 5.5-5.6 5.5S3.8 18.6 3.8 15.5c0-3 2.4-5.5 5.6-5.5.4 0 .8 0 1.1.1v3.1c-.3-.1-.7-.2-1.1-.2-1.3 0-2.4 1.1-2.4 2.5s1.1 2.5 2.4 2.5 2.5-1 2.6-2.4V3H15z"/></svg>'
    },
    facebook: {
      label: "Facebook (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 8.5h2.5V5H14c-2 0-3.5 1.6-3.5 3.5V11H8v3.5h2.5V21H14v-6.5h2.3l.7-3.5h-3V9c0-.3.2-.5.5-.5z"/></svg>'
    },
    etsy: {
      label: "Etsy shop (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 8l1-4h14l1 4"/><path d="M4 8h16v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8z"/><path d="M9 12a3 3 0 0 0 6 0"/></svg>'
    },
    pinterest: {
      label: "Pinterest (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 2a10 10 0 0 0-3.6 19.3c-.05-.8-.1-2.1.02-3 .12-.8 1-4.2 1-4.2s-.25-.5-.25-1.3c0-1.2.7-2.1 1.6-2.1.75 0 1.1.56 1.1 1.24 0 .76-.48 1.9-.74 2.95-.2.9.46 1.63 1.34 1.63 1.6 0 2.85-1.7 2.85-4.14 0-2.16-1.55-3.68-3.77-3.68-2.57 0-4.08 1.93-4.08 3.92 0 .78.3 1.6.67 2.06a.3.3 0 0 1 .07.29c-.07.3-.23.95-.26 1.09-.04.18-.15.22-.34.13-1.27-.6-2.07-2.45-2.07-3.95 0-3.2 2.33-6.15 6.72-6.15 3.53 0 6.27 2.52 6.27 5.88 0 3.5-2.21 6.33-5.28 6.33-1.03 0-2-.54-2.33-1.17l-.64 2.43c-.23.9-.86 2.02-1.28 2.72A10 10 0 1 0 12 2z"/></svg>'
    },
    youtube: {
      label: "YouTube (opens in new tab)",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.33z"/><polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" fill="currentColor"/></svg>'
    }
  };

  ["instagram", "tiktok", "facebook", "etsy", "pinterest", "youtube"].forEach(function (key) {
    const rawUrl = soc[key];
    if (typeof rawUrl === "string" && rawUrl.trim()) {
      const sanitized = safeUrl(rawUrl.trim());
      if (sanitized) {
        const item = icons[key];
        links.push(
          '          <a href="' +
            escapeHtml(sanitized) +
            '" target="_blank" rel="noopener noreferrer" aria-label="' +
            item.label +
            '">\n            ' +
            item.svg +
            "\n          </a>"
        );
      }
    }
  });

  return '<div class="social-row">\n' + links.join("\n") + "\n        </div>";
}

/* schema.org availability for a workshop's ticket Offer, from the CMS's
   "Tickets available" count -- the same number the ticket card reads (a
   count of 0 is sold out; see workshopTicketHTML in main.js). A blank count
   makes no claim at all: tickets are not on sale yet, or are sold somewhere
   whose stock this site cannot see. Without this a sold-out workshop went on
   advertising an open Offer to search engines (red team, 2026-10-09). There
   is no on-sale date in the CMS, so the Offer carries no validFrom either. */
function workshopOfferAvailability(ev) {
  const raw = ev ? ev.spots : undefined;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string" && !raw.trim()) return null;
  const spots = Number(raw);
  if (!Number.isInteger(spots) || spots < 0) return null;
  return spots === 0 ? "https://schema.org/SoldOut" : "https://schema.org/InStock";
}

/* Writes the CMS's social URLs into the LocalBusiness block's "sameAs" array
   on every page that has one. The URLs only have to pass safeUrl()'s scheme
   check, so they are untrusted text going into a <script> block. Two ways
   that went wrong (red team, 2026-10-09):
     - raw JSON.stringify output: a URL holding `</SCRIPT><meta
       http-equiv=refresh ...>` closed the block and redirected the page.
       escapeJsonForScript() writes every <, > and & as a \u escape -- the
       same JSON, never markup;
     - a plain-string replacement: String.replace() expands `$'`, `` $` ``
       and `$&` in a replacement STRING, so a URL carrying one pasted the rest
       of the page into the block (39.5KB -> 80.5KB, and the damage outlived
       restoring the URL). A function's return value is inserted literally;
       .eslintrc.json now refuses any other kind of replacement in this file.
   SAME_AS_RE matches the array by its JSON strings, so a `]` inside a URL
   cannot end the match early on the next build. */
const SAME_AS_RE = /"sameAs":\s*\[(?:\s*"(?:[^"\\]|\\.)*"\s*,?)*\s*\]/;
function injectSameAs(html, urls) {
  const sameAsJson = escapeJsonForScript(
    JSON.stringify(Array.isArray(urls) ? urls : [], null, 2)
      .split("\n")
      .map((line, idx) => (idx === 0 ? line : "  " + line))
      .join("\n")
  );
  return String(html).replace(SAME_AS_RE, function () {
    return '"sameAs": ' + sameAsJson;
  });
}

function getActiveSocialUrls(social) {
  const soc = social || {};
  const urls = [];
  ["etsy", "facebook", "instagram", "tiktok", "pinterest", "youtube"].forEach(function (key) {
    const rawUrl = soc[key];
    if (typeof rawUrl === "string" && rawUrl.trim()) {
      const sanitized = safeUrl(rawUrl.trim());
      if (sanitized && urls.indexOf(sanitized) === -1) {
        urls.push(sanitized);
      }
    }
  });
  urls.sort();
  return urls;
}

function validateQuizData(quiz, productsMap, categoriesMap, bundlesMap, concernsMap) {
  if (!quiz) return true;
  const issues = cmsRules
    .validateQuizReferences(quiz, {
      productsById: productsMap || {},
      categoriesById: categoriesMap || {},
      bundlesById: bundlesMap || {},
      concernsById: concernsMap || {},
      strictRefs: true
    })
    .filter(function (issue) {
      return issue.severity === "error";
    });
  if (issues.length) {
    throw new Error(issues[0].message);
  }
  return true;
}

/**
 * The radio-group name of one quiz question. MUST stay the same rule as
 * quizParamName() in assets/js/main.js, which reads the inputs this build
 * writes: a question added in /admin has neither `name` nor `id`, and the two
 * sides used to disagree about what to call it.
 * @param {?Object} q A question from quiz.json.
 * @param {number} idx Its position in quiz.questions (0-based).
 * @return {string}
 */
function quizParamName(q, idx) {
  return (q && q.name) || "quiz-" + ((q && q.id) || "step" + (idx + 1));
}

/* The quiz's question screens, written between the YL:quiz.flow markers in
   shop.html. One question to a screen, and main.js moves on when an answer is
   tapped, so (rendered audit 2026-12-11):

   - NO answer is pre-checked. The first option of every question used to be,
     which let a shopper press Next three times and be "matched" on answers
     they never gave.
   - Each question's options are a radiogroup named by its heading, and the
     heading takes focus when its screen appears (tabindex="-1"): that is what
     reads "Step 2 of 4: ..." to a screen reader.
   - Every screen ends in one nav row. Back is always there from the second
     question on; Next / Find My Match ship `hidden` and main.js reveals them
     once that question has an answer. They are the keyboard path, and the way
     forward again for someone who came Back.
   - Every forward button has its own id. The middle ones used to share
     "quiz-next-btn", so a fourth question added in /admin shipped a duplicate
     id. */
function buildQuizFlowHtml(quiz) {
  if (!quiz || !Array.isArray(quiz.questions) || !quiz.questions.length) return "";
  const questions = quiz.questions;
  const total = questions.length;
  let out = "";
  questions.forEach(function (q, qIdx) {
    const stepNum = qIdx + 1;
    const isLast = qIdx === total - 1;
    const isMulti = q.type === "multi";
    const isOptional = Boolean(q.optional || isMulti);
    const paramName = quizParamName(q, qIdx);
    const rawTitle = (q.title || "").replace(/^Step\s+\d+\s+of\s+\d+:\s*/i, "");
    const cleanTitle = "Step " + stepNum + " of " + total + ": " + rawTitle;
    const stepDisplay = qIdx === 0 ? "" : ' style="display: none;"';
    const headingId = "quiz-step-" + stepNum + "-heading";
    const subtitleId = "quiz-step-" + stepNum + "-subtitle";
    out += "            <!-- Step " + stepNum + " -->\n";
    out +=
      '            <div id="quiz-step-' +
      stepNum +
      '" class="quiz-step"' +
      (isMulti ? ' data-step-type="multi"' : "") +
      (isOptional ? ' data-optional="true"' : "") +
      stepDisplay +
      ">\n";
    out +=
      '              <h3 class="quiz-step-heading" id="' +
      headingId +
      '" tabindex="-1">' +
      escapeHtml(cleanTitle) +
      "</h3>\n";
    if (q.subtitle) {
      out +=
        '              <p class="quiz-step-subtitle" id="' +
        subtitleId +
        '">' +
        escapeHtml(q.subtitle) +
        "</p>\n";
    }
    out +=
      '              <div class="grid grid-2 gap-sm quiz-options-grid' +
      (isMulti ? " quiz-options-multi" : "") +
      '" role="' +
      (isMulti ? "group" : "radiogroup") +
      '" aria-labelledby="' +
      headingId +
      '"' +
      (q.subtitle ? ' aria-describedby="' + subtitleId + '"' : "") +
      ">\n";
    (q.options || []).forEach(function (opt, optIdx) {
      const val = opt.value || slugify(opt.label) || "opt-" + optIdx;
      const optId = escapeHtml(paramName + "-" + val);
      const isExclusive = Boolean(opt.exclusive);
      out +=
        '                <label class="quiz-option-card' +
        (isExclusive ? " quiz-option-exclusive" : "") +
        '" for="' +
        optId +
        '">\n';
      out +=
        '                  <input type="' +
        (isMulti ? "checkbox" : "radio") +
        '" class="' +
        (isMulti ? "quiz-option-checkbox" : "quiz-option-radio") +
        '" id="' +
        optId +
        '" name="' +
        escapeHtml(paramName) +
        '" value="' +
        escapeHtml(val) +
        '"' +
        (isExclusive ? ' data-exclusive="true"' : "") +
        ">\n";
      out += "                  <strong>" + escapeHtml(opt.label || "") + "</strong>\n";
      if (opt.description) {
        out +=
          '                  <p class="quiz-option-desc">' + escapeHtml(opt.description) + "</p>\n";
      }
      out += "                </label>\n";
    });
    out += "              </div>\n";
    out += '              <div class="quiz-step-nav">\n';
    if (qIdx > 0) {
      out +=
        '                <button type="button" class="btn btn-outline quiz-prev-step" data-prev="' +
        (stepNum - 1) +
        '">&larr; Back</button>\n';
    }
    const forwardHidden = isOptional ? "" : " hidden";
    if (isLast) {
      out +=
        '                <button type="button" id="quiz-submit-btn" class="btn btn-primary quiz-forward"' +
        forwardHidden +
        ">Find My Match &rarr;</button>\n";
    } else {
      out +=
        '                <button type="button" id="quiz-next-btn-' +
        stepNum +
        '" class="btn btn-primary quiz-next-step quiz-forward" data-next="' +
        (stepNum + 1) +
        '"' +
        forwardHidden +
        ">Next Step &rarr;</button>\n";
    }
    out += "              </div>\n";
    out += "            </div>\n";
  });
  return out;
}

function readText(relPath, label, root = ROOT) {
  const full = path.join(root, relPath);
  try {
    return fs.readFileSync(full, "utf8");
  } catch (e) {
    console.error("\n[build] Could not read " + (label || relPath) + ": " + e.message);
    process.exit(1);
  }
}

// The YL:key injection markers are HTML comments. Inside element text (and
// CSS /* */ context) they're invisible and are kept so the build can re-run
// idempotently. But when a templated value lands inside a real HTML ATTRIBUTE
// value (placeholder="...", href="mailto:...", action="..."), an HTML comment
// is NOT a comment -- it renders as literal text ("<!--YL:contact.name...-->")
// in the field, or breaks a mailto:/action URL. Strip the markers that sit
// inside a double-quoted attribute value, keeping the value itself. Element-
// text markers (between tags) are left untouched so re-injection still works.
function stripMarkersInsideAttributes(html) {
  return html.replace(/(=")([^"]*)(")/g, function (m, pre, val, post) {
    if (val.indexOf("<!--YL:") === -1 && val.indexOf("<!--/YL:") === -1) return m;
    return pre + val.replace(/<!--\/?YL:[^>]*?-->/g, "") + post;
  });
}

/* Resolves a build output path and refuses anything that lands outside the
   repository root. Every writer in this file goes through it, so an id or
   slug that smuggles in "../" (or an absolute path) throws instead of
   clobbering a file elsewhere in the tree. */
function resolveOutputPath(relPath, root = ROOT) {
  const rootAbs = path.resolve(root);
  const full = path.resolve(rootAbs, String(relPath));
  if (full === rootAbs || full.indexOf(rootAbs + path.sep) !== 0) {
    throw new Error(
      "[build] Refusing to write outside the repository: " +
        JSON.stringify(relPath) +
        " resolves to " +
        full
    );
  }
  return full;
}

function writeFile(relPath, contents, root = ROOT) {
  const full = resolveOutputPath(relPath, root);
  const dir = path.dirname(full);
  const nextBuf = Buffer.isBuffer(contents) ? contents : Buffer.from(String(contents), "utf8");
  try {
    if (fs.existsSync(full) && fs.readFileSync(full).equals(nextBuf)) {
      return;
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(full, nextBuf);
    console.log("wrote " + relPath);
  } catch (e) {
    console.error("\n[build] Could not write " + relPath + ": " + e.message);
    process.exit(1);
  }
}

/* ---------- Variant helpers ---------- */
function variantPriceRange(p) {
  if (!p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
    return { low: p.price, high: p.price, offerCount: 1 };
  }
  // Sold-out options are excluded: a sold-out size's price shouldn't set the
  // advertised low/high or be counted as a live offer. If every option is
  // sold out, fall back to the full list so the JSON-LD still carries a sane
  // price range (the shop page itself renders the product as Sold Out).
  const available = p.variants.options.filter(function (o) {
    return !o.soldOut;
  });
  const pool = available.length ? available : p.variants.options;
  const prices = pool.map(function (o) {
    return p.price + (o.priceDelta || 0);
  });
  return {
    low: Math.min(...prices),
    high: Math.max(...prices),
    offerCount: pool.length
  };
}

/* Availability for schema.org, derived from the real catalogue flags.
   shop.html's ItemList used to read `p.image.indexOf("placeholder")` instead,
   so the day a coming-soon product got a real photo the shop page started
   advertising it as InStock while the PDP still said PreOrder (Medium finding
   in the audit's data-integrity section). One helper, one answer. */
function schemaAvailability(product) {
  const p = product || {};
  if (p.inStock === false || p.stock === 0) return "https://schema.org/OutOfStock";
  /* Coming-soon products used to be marked PreOrder. schema.org/PreOrder means
     "orderable now, ships later" -- and Google Merchant reads it that way too,
     expecting a working purchase path and a ship date. Nothing here is
     orderable: the only control on a coming-soon PDP is a "Notify me when it
     launches" toggle, and the sticky bar's buy button is `disabled` and reads
     "Coming Soon". A shopping crawler that believed the old markup would have
     listed a buyable price against a page with no way to buy, which is the
     classic availability-mismatch disapproval (live audit 2026-09-02, M-5).
     BackOrder is no better -- Merchant Center defines it as a previously
     stocked item coming back that you ARE accepting orders for, and it wants
     an availability_date too. OutOfStock is the term in this vocabulary that
     means exactly what is true: not purchasable right now. Google supports it
     directly and it carries no disapproval risk, unlike advertising a price
     as orderable against a page with no purchase path.

     The alternative considered and rejected: drop the whole `offers` block
     while the waitlist is the only action, so the page asserts nothing at all
     about price or availability. That is arguably the purest answer, but it
     costs the page its Product offer and price signal for a state that ends
     on launch day, and it would mean loosening four existing gates that
     currently assert every product carries a priced offer (qa-check's
     ItemList section, challenger-r2-r5, verify-pdp-metadata,
     build-site-data.test). OutOfStock keeps every one of those honest and
     still tells the truth. The price stays on the Offer -- an Offer with no
     price is invisible in Merchant Center, and the price IS what the product
     will cost. The page stays indexable, because a launch page that ranks
     before launch day is the entire point of the waitlist. */
  if (p.comingSoon === true) return "https://schema.org/OutOfStock";
  return "https://schema.org/InStock";
}

/* Page <title> for a product, kept inside the ~60 characters Google renders
   before it truncates. Four product names are long enough that the full
   " | Y'allternative Living" suffix pushed the title past that and the brand
   -- the half most worth keeping -- was what got cut (live audit 2026-09-02,
   L-7). Shorten the suffix rather than the product name: a shopper scanning a
   SERP needs the product, and "Y'allternative" alone still reads as the shop.
   A name that already carries the brand drops the suffix entirely instead of
   saying it twice. scripts/qa-check.js enforces the 60-character ceiling on
   every page so this cannot quietly regress. */
const PDP_TITLE_MAX = 60;
function pdpPageTitle(name, seoTitle) {
  const override = String(seoTitle == null ? "" : seoTitle).trim();
  if (override) {
    return override.includes("|")
      ? truncateForMeta(override, PDP_TITLE_MAX)
      : pdpPageTitle(override);
  }
  const clean = String(name == null ? "" : name).trim();
  if (/y'?allternative/i.test(clean)) return truncateForMeta(clean, PDP_TITLE_MAX);
  const full = clean + " | Y'allternative Living";
  if (full.length <= PDP_TITLE_MAX) return full;
  const short = clean + " | Y'allternative";
  return short.length <= PDP_TITLE_MAX ? short : truncateForMeta(clean, PDP_TITLE_MAX);
}

/* ---------- raster stand-ins for the coming-soon SVG (audit C, H3) ----------
   The five coming-soon products carry assets/img/placeholder-coming-soon.svg
   as their only photo. That renders fine ON the page, but it was also being
   emitted as <meta property="og:image"> and as the schema.org Product image,
   and neither of those consumers accepts SVG: Facebook, X, LinkedIn, Slack
   and iMessage all render an imageless card, and Google Merchant rejects SVG
   product imagery outright. Every share of those five produced a blank card.

   So social and structured-data images go through here and never see an SVG.
   The two rasters are pre-rendered from the same SVG with the "sharp" dep
   this repo already uses; regenerate them after editing the SVG with:

     node -e "const s=require('sharp');const bg={r:0x17,g:0x13,b:0x0f,alpha:1};\
     const f='assets/img/placeholder-coming-soon';\
     s(f+'.svg',{density:400}).resize({width:1200,height:1200,fit:'contain',background:bg})\
       .flatten({background:bg}).png({compressionLevel:9}).toFile(f+'-1200.png');\
     s(f+'.svg',{density:400}).resize({width:1200,height:630,fit:'contain',background:bg})\
       .flatten({background:bg}).jpeg({quality:86,progressive:true}).toFile(f+'-og.jpg')"

   Any OTHER .svg that ever becomes a product image falls back to the site's
   own og-image.jpg, which is a known-good 1200x630 JPEG -- a generic brand
   card beats a card that renders nothing. */
const COMING_SOON_SVG = "assets/img/placeholder-coming-soon.svg";
const RASTER_SOCIAL_IMAGE = "assets/img/placeholder-coming-soon-og.jpg"; // 1200x630
const RASTER_PRODUCT_IMAGE = "assets/img/placeholder-coming-soon-1200.png"; // 1200x1200
const SITE_OG_IMAGE = "assets/img/og-image.jpg"; // 1200x630

function rasterImagePath(imagePath, kind) {
  const raw = String(imagePath == null ? "" : imagePath).replace(/^\/+/, "");
  if (!/\.svg$/i.test(raw)) return raw;
  if (raw === COMING_SOON_SVG) {
    return kind === "product" ? RASTER_PRODUCT_IMAGE : RASTER_SOCIAL_IMAGE;
  }
  return SITE_OG_IMAGE;
}

/**
 * Extracts editor-authored alt text from a paired `{ photo, alt }` gallery
 * entry, falling back to `fallback` when blank or when given a legacy string.
 *
 * @param {string|!Object|null|undefined} item Gallery entry.
 * @param {string=} fallback Fallback alt text.
 * @return {string}
 */
function productImageAlt(item, fallback) {
  if (item && typeof item === "object" && typeof item.alt === "string" && item.alt.trim()) {
    return item.alt.trim();
  }
  return fallback || "";
}

let PRODUCTS_BY_ID = {};

/* The shop's canonical origin. Module-scoped because both the in-build DOMAIN
   constant (canonical URLs, sitemap, JSON-LD) and the analytics tag's
   data-domains allow-list have to agree about what "this site" is. */
const SITE_ORIGIN = "https://yallternativeliving.com";

/* Umami analytics, emitted only when the CMS holds a real website id. Both
   halves (the preconnect and the script) come from here so the hand-written
   pages and the generated PDPs cannot drift apart -- the PDPs, where Add to
   Cart actually happens, shipped without analytics until 2026-09-02. */
function umamiIsConfigured(site) {
  if (!site || site.umamiWebsiteId === undefined) return false;
  const val = String(site.umamiWebsiteId).trim();
  return Boolean(val && val !== "YOUR_UMAMI_WEBSITE_ID");
}

/* The hostnames that ARE this shop. data-domains is a client-side allow-list
   matched against window.location.hostname: on anything else the tracker
   disables itself entirely -- no pageview, no events, no request. That is what
   keeps localhost, 127.0.0.1 (the port the Puppeteer suites serve on), Netlify
   deploy previews at *.netlify.app and any agent's local checkout out of the
   production dataset. It is not a nicety: Umami's server-side bot filter is the
   `isbot` User-Agent matcher, and Chrome's modern headless mode sends an
   ordinary Chrome User-Agent, so nothing upstream would have caught a test run.
   Umami Cloud's IP-filter feature, the other lever, starts at the Pro plan.
   Derived from DOMAIN so it cannot drift from the canonical URLs. */
function umamiDomains() {
  const host = SITE_ORIGIN.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return host + ",www." + host;
}

/* Tracker attributes, and why each one is there:
   - src: this tag does NOT load the tracker. It loads our own
     assets/js/porch-light.js, which injects exactly one of two copies: the
     direct cloud.umami.is one first, and the first-party /porch-light/ one
     only if that fails to load. Read that file, and docs/ANALYTICS.md §7, for
     why -- the short version is that proxying everybody would cost everybody
     their real session id and country to recover the blocked minority, so the
     proxy is the fallback rather than the default.

     Every data-* attribute below is copied verbatim onto whichever copy the
     loader injects, so this list stays the single description of the tracker's
     configuration. The loader adds two of its own to the fallback copy only:
     data-host-url (the first-party send path) and data-tag="fallback", which
     is what lets the dashboard tell proxied sessions apart from real ones.
   - data-domains: see umamiDomains() above.
   - data-performance: Core Web Vitals (LCP, INP, CLS, FCP, TTFB) measured on
     real visitors' devices instead of guessed at from a lab run. One extra
     request per page load, which on the free Hobby tier costs one of the
     100,000 events a month -- roughly doubling the pageview spend. Worth it for
     a shop whose visitors are mostly on phones on rural connections; set it
     back to "false" (or drop the attribute) if the quota ever gets tight.
     Requires tracker v3.1.0+.
   - data-exclude-search: the tracker drops the query string from the recorded
     URL *and* the recorded referrer before anything is sent. This site puts a
     Stripe Checkout Session id in thank-you.html?session_id=, a subscriber's
     address in welcome.html?email= and an adverse-reaction report reference in
     safety.html?ref=, and the in-page history.replaceState() scrubs those pages
     perform all run too late to help -- the tracker reads location.href when its
     own script evaluates. Excluding the search string is the layer that fails
     closed if none of our own JavaScript runs at all.
   - data-exclude-hash: the fragment is dropped too. Nothing secret lives in a
     hash here, but it keeps /shop.html and /shop.html#apparel from splitting
     into two rows in the Pages report, and it closes the channel rather than
     leaving it open for whatever a later feature decides to put there.
   - data-do-not-track is deliberately ABSENT. Umami ignores the browser's Do
     Not Track header unless that attribute is set to "true", and this shop
     does not set it: DNT was retired by the browsers that shipped it (Firefox
     removed the setting, Safari removed it in 2018), it carries no legal force
     over cookieless aggregate measurement that stores no personal data, and
     the only thing honouring it achieved here was a smaller number. What the
     privacy page promises instead is what the code actually does -- no
     cookies, no cross-site identity, no personal data in any payload -- plus
     the localStorage switch that turns analytics off completely
     (`localStorage.setItem("umami.disabled", 1)`), which is honoured by the
     tracker itself. Owner decision, 2026-09-02.
   - data-before-send: names window.ylAnalyticsBeforeSend (assets/js/main.js),
     which puts the utm_* campaign parameters back so Etsy/Instagram/market-QR
     attribution still works, drops prerendered pageviews, and scrubs event
     properties. Umami resolves the name on window at send time, so it does not
     matter that main.js runs after this tag on some pages. */
function umamiScriptHtml(site) {
  return umamiIsConfigured(site)
    ? '<script defer src="' +
        escapeHtml(ANALYTICS_LOADER_PATH) +
        '" data-website-id="' +
        escapeHtml(String(site.umamiWebsiteId).trim()) +
        '" data-domains="' +
        escapeHtml(umamiDomains()) +
        '" data-exclude-search="true" data-exclude-hash="true"' +
        ' data-performance="true" data-before-send="ylAnalyticsBeforeSend"></script>'
    : "";
}
/* Deliberately empty now, and the marker stays so the slot is still there.
   The tracker is served from THIS origin (see umamiScriptHtml above), which
   the browser is already connected to, so a preconnect would buy nothing --
   and the old `<link rel="preconnect" href="https://cloud.umami.is">` opened a
   TLS connection to Umami on every page load, handing them the visitor's IP
   and the SNI for their hostname before any decision to track had been made.
   The proxy removes that; emitting nothing here is what removes it from the
   already-built pages. */
function umamiPreconnectHtml() {
  return "";
}

/* ---------- Runtime YL_CONTENT allowlist ----------
   assets/js/content-data.js loads on every storefront page. Keep only the
   keys actually read by browser scripts so build-only HTML copy and
   Cloudflare Worker automation settings stay out of the core JS bundle. */
const RUNTIME_CONTENT_SITE_KEYS = [
  "announcement",
  "welcomeOffer",
  "seasonalNotice",
  "newsletterTitle",
  "newsletterSubtext",
  "social",
  "welcomeCode",
  "enablePromoCodes",
  "promoCodePrompt",
  "stripePublishableKey",
  "turnstileSiteKey",
  "enableJournal",
  "enableSocialFeed",
  "instagramFeedId",
  "enableRestockAlerts",
  "showLiveStock",
  "enableCustomBoxBuilder",
  "enableScentFilter",
  "enableAllergenFilters",
  "enableIngredientsModal",
  "enableLocalPickup",
  "enableCountdownTicker",
  "enableOrderStatusLookup",
  "enableOrderHistory",
  "enableLoyaltyPoints",
  "enableEventJsonLd",
  "loyaltyPointsName",
  "loyaltyPointsSingular",
  "loyaltyPointsPerDollar",
  "loyaltyBadgeEmoji",
  "enableApothecaryQuiz",
  "enableDispatchCountdown",
  "dispatch",
  "enableGiftOrders",
  "enableShareCart",
  "freeShippingThreshold"
];

const RUNTIME_CONTENT_SECTION_KEYS = {
  shop: ["safetyNotes"],
  contact: ["email"],
  journal: ["title"],
  search: ["popularChips"]
};

const RUNTIME_QUIZ_KEYS = ["eyebrow", "title", "subtitle", "questions"];

function pickAllowedKeys(source, allowedKeys) {
  if (!source || typeof source !== "object") return undefined;
  const out = {};
  let hasAny = false;
  for (const key of allowedKeys) {
    if (Object.hasOwn(source, key)) {
      out[key] = source[key];
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function projectRuntimeContent(content) {
  const src = content && typeof content === "object" ? content : {};
  const projected = {};
  const site = pickAllowedKeys(src.site, RUNTIME_CONTENT_SITE_KEYS);
  if (site) projected.site = site;
  for (const [section, keys] of Object.entries(RUNTIME_CONTENT_SECTION_KEYS)) {
    const sectionObj = pickAllowedKeys(src[section], keys);
    if (sectionObj) projected[section] = sectionObj;
  }
  return projected;
}

function projectRuntimeQuiz(quiz) {
  return pickAllowedKeys(quiz, RUNTIME_QUIZ_KEYS) || {};
}

const SEARCH_SYNONYM_DEFAULTS = {
  // Tier 1: Botanicals, herbs, ingredients
  lavender: ["lavendar", "lavandre", "lavandula", "french lavender", "lavender oil", "sleep"],
  magnesium: [
    "mg",
    "mag",
    "magnesium oil",
    "magnesium salve",
    "mineral soak",
    "transdermal",
    "muscle"
  ],
  arnica: ["arnica montana", "mountain arnica", "bruise herb", "arnika", "soreness", "bruises"],
  /* "healing" left this group on 2026-09-04: it is a 21 USC 321(g)(1)(B)
     word and belongs to the router, not to a botanical. See the note on
     assertNoRouterWordInSynonyms() above. */
  calendula: ["marigold", "calendula officinalis", "calendula flower", "calendula oil"],
  chamomile: ["camomile", "german chamomile", "matricaria", "calming tea", "soothing"],
  frankincense: [
    "olibanum",
    "boswellia",
    "frankensense",
    "frankencense",
    "frankinsense",
    "frankinscense",
    "frankinsence",
    "resin"
  ],
  shea: [
    "shea butter",
    "karite",
    "raw shea",
    "african shea",
    "shay butter",
    "tallow",
    "body butter",
    "moisture"
  ],
  beeswax: ["cera alba", "wax", "honeycomb"],
  peppermint: ["mint", "mentha piperita", "cooling mint", "pepermint"],
  eucalyptus: ["eucalypt", "blue gum", "eucalyptus oil"],
  citronella: ["citronela", "cymbopogon", "fever grass", "lemon grass", "lemongrass", "bug"],
  lemongrass: ["lemon grass", "citronella", "cymbopogon"],
  cedarwood: ["cedar", "red cedar", "juniperus", "woodsy"],
  epsom: [
    "epsom salt",
    "epson salt",
    "epsum salt",
    "magnesium sulfate",
    "bath salt",
    "mineral salt",
    "soak"
  ],
  salt: ["epsom salt", "bath salt", "lava salt", "black salt", "sea salt"],
  tea_tree: ["melaleuca", "tea tree oil", "teatree"],
  sage: ["white sage", "salvia apiana", "smudge", "clearing"],
  palo_santo: ["holy wood", "sacred wood", "bursera", "smudge"],
  lanolin: ["wool wax", "lanoline", "emollient"],
  squalane: ["shimmer", "glow", "oil"],
  pumice: ["exfoliant", "scrub", "pumice stone"],

  /* Tier 2: Concerns, symptoms, intent.

     LAY vocabulary only. "insomnia" and "anxiety" left this group on
     2026-09-04, "arthritis"/"pain"/"joint pain" left `muscles`, "eczema"
     left `dry_skin`, "repellent" left `bug_spray` and "treat yourself" left
     `gift_cards`: every one of them is a MEDICAL_QUERY_TERMS word, and a
     named disease or statutory verb sitting next to a product key is the
     disease-to-product mapping brief section 7(b) is about. What stays is
     what a person says about her own evening or her own skin -- "restless",
     "wind down", "itchy", "cracked", "sore", "tired legs" -- which is
     surface 3's whole purpose and carries the traffic. */
  sleep: [
    "bedtime",
    "nighttime",
    "tired",
    "restless",
    "rest",
    "unwind",
    "calm",
    "relax",
    "stress",
    "sleepy",
    "somnolence",
    "wind down",
    "wind-down",
    "night",
    "evening",
    "lights out",
    "bedtime ritual",
    "chill",
    "de-stress",
    "decompress",
    "overthinking",
    "drowsy"
  ],
  muscles: [
    "sore muscles",
    "muscle ache",
    "tension",
    "stiffness",
    "workout",
    "gym",
    "recovery",
    "sore",
    "cramps",
    "long day",
    "tired legs",
    "legs",
    "feet",
    "neck",
    "shoulders",
    "back",
    "knots",
    "post hike",
    "after the gym",
    "post workout",
    "leg day",
    "yard work",
    "hard day",
    "on my feet all day"
  ],
  dry_skin: [
    "dry skin",
    "cracked heels",
    "chapped hands",
    "ashy",
    "rough skin",
    "cuticles",
    "rash",
    "dry",
    "moisturizer",
    "hydrate",
    "barrier",
    "cracked",
    "chapped",
    "flaky",
    "itchy",
    "windburn",
    "winter skin",
    "heels",
    "elbows",
    "knees",
    "hands",
    "lips",
    "chapped lips",
    "hardworking hands",
    "gardener hands",
    "mechanic hands",
    "lotion",
    "moisturizing",
    "hydrating"
  ],
  /* No pest is named here, and that is a FIFRA rule rather than an FD&C one.
     7 USC 136(u) makes an article a pesticide when it is intended for
     "repelling ... any pest", and 40 CFR 152.15 reaches the claim however it
     is made -- "(by labeling or otherwise)". "mosquito", "mosquitos",
     "bites" and "ticks" left this group on 2026-09-04 for the router, where
     "repellent" had already gone; brief section 7(g)'s bug-spray paragraph.
     What is left is where a person is, not what is biting her. */
  bug_spray: [
    "bug spray",
    "bugs",
    "gnats",
    "camping",
    "hiking",
    "outdoor",
    "bug off",
    "insect",
    "skeeters",
    "chiggers",
    "no see ums",
    "deet free",
    "deet-free",
    "trail",
    "porch",
    "picnic",
    "bonfire",
    "fishing",
    "yard",
    "backyard",
    "summer nights"
  ],
  // No "hypoallergenic" and no "baby safe": both are substantiation claims
  // (brief 7(g) -- Technical Document Annex IV rules the first out for an
  // essential-oil line outright), and a synonym entry would map them onto
  // these products in a shipped file. "sensitive skin" and "gentle" are
  // the lay words shoppers actually type.
  sensitive_skin: ["sensitive skin", "unscented", "fragrance free", "allergy", "gentle", "pure"],
  gift_cards: [
    "gift card",
    "gift certificate",
    "voucher",
    "present",
    "birthday",
    "e-gift",
    "store credit",
    "gifting",
    "gifts",
    "gift for him",
    "gift for her",
    "gift for mom",
    "gift for dad",
    "gift for friend",
    "stocking stuffer",
    "stocking stuffers",
    "bridesmaid gift",
    "hostess gift",
    "housewarming",
    "care package",
    "self care gift",
    "holiday gift",
    "christmas",
    "valentines",
    "mothers day",
    "fathers day",
    "graduation",
    "teacher gift",
    "last minute gift"
  ],
  pride: [
    "queer",
    "rainbow",
    "lgbtq",
    "stag",
    "festival",
    "pride gift",
    "queer owned",
    "lgbt",
    "gay",
    "trans",
    "nonbinary",
    "ally",
    "parade"
  ],
  witchy: [
    "spell",
    "amulet",
    "energy",
    "smudge",
    "clearing",
    "ritual",
    "protection",
    "potion",
    "magic",
    "talisman"
  ],
  /* Policy and service intents are FOUR groups, deliberately, and every
     term in each is chosen so that its INDIVIDUAL words stay on-intent.

     Both halves of that matter. These used to be a single "shipping"
     grab-bag holding "refund", "gift card balance", "balance" and
     "landrum" side by side, and because a reverse match pulls in every
     sibling of whatever group it matched -- tokenised down to single
     words -- typing "refund" injected "gift", "card", "balance" and
     "landrum" into the query. A return-policy question came back as six
     gift sets and four farmers' markets with the return-policy FAQ
     nowhere in the results (live audit M1).

     The tokenisation itself is deliberate and is not the thing to change:
     the ingredient and intent groups rely on it ("body butter" has to
     contribute "body" and "butter" for shea-butter to rank first, which
     scripts/global-search.test.js pins). So the rule here is that a
     policy group may not carry a term with an off-intent word in it --
     no "free shipping" (leaks "free" into every fragrance-free product),
     no "money back" or "final sale" (leaks "money", "back", "final",
     "sale"), and no place names. */
  shipping: [
    "delivery",
    "dispatch",
    "postage",
    "courier",
    "shipped",
    "ships",
    "shipment",
    "transit"
  ],
  returns: [
    "return",
    "returns",
    "return policy",
    "refund",
    "refunds",
    "refunded",
    "exchange",
    "exchanges",
    "exchanged"
  ],
  tracking: [
    "track",
    "tracked",
    "order tracking",
    "track my order",
    "where is my order",
    "order status"
  ],
  gift_card_balance: [
    "gift card balance",
    "check balance",
    "card balance",
    "remaining balance",
    "redeem gift card"
  ],

  // Tier 3: product types and forms (added 2026-09-02 from shopper-vocabulary research;
  // query-side only, never rendered as product copy)
  salve: ["salves", "balm", "balms", "ointment", "herbal salve", "chapstick", "lip balm"],
  soak: [
    "soaks",
    "bath soak",
    "bath soaks",
    "bath salts",
    "bath salt",
    "tub soak",
    "foot soak",
    "spa night",
    "bath night",
    "self care night",
    "bath"
  ],
  bath_tea: [
    "bath tea",
    "tub tea",
    "tea bath",
    "herbal bath",
    "botanical bath",
    "bath sachet",
    "bath herbs",
    "flower bath",
    "petal bath",
    "steep",
    "tea"
  ],
  scrub: [
    "scrubs",
    "body polish",
    "exfoliator",
    "exfoliant",
    "exfoliate",
    "exfoliating",
    "exfoliation",
    "polish",
    "smoothing"
  ],
  body_butter: [
    "body butter",
    "whipped butter",
    "whipped body butter",
    "body cream",
    "body lotion",
    "lotion",
    "cream",
    "butter",
    "fluffy",
    "whipped"
  ],
  shimmer_oil: [
    "body shimmer",
    "shimmer oil",
    "glow oil",
    "glitter oil",
    "body glitter",
    "highlighter",
    "illuminator",
    "bronzer",
    "bronzing oil"
  ],
  beard: [
    "beard salve",
    "beard balm",
    "beard oil",
    "beard butter",
    "beard conditioner",
    "beard care",
    "mustache",
    "moustache",
    "facial hair",
    "stubble",
    "grooming",
    "barber",
    "for him",
    "mens",
    "boyfriend",
    "husband",
    "dad"
  ],
  room_spray: [
    "room spray",
    "room mist",
    "linen spray",
    "pillow spray",
    "air freshener",
    "home fragrance",
    "space clearing",
    "smudge spray",
    "sage spray",
    "cleansing spray",
    "clearing mist",
    "clearing spray",
    "aura spray",
    "energy spray",
    "house blessing",
    "porch sweep",
    "banishing",
    "smokeless",
    "mist",
    "spray"
  ],
  keychain: [
    "key chain",
    "keyring",
    "key ring",
    "spell jar",
    "protection jar",
    "charm",
    "car charm",
    "bag charm",
    "keychains",
    "wax sealed",
    "witch bottle"
  ],
  apparel: [
    "tee",
    "t-shirt",
    "tshirt",
    "t shirt",
    "shirt",
    "shirts",
    "tank",
    "tank top",
    "merch",
    "clothing",
    "clothes",
    "graphic tee",
    "unisex tee",
    "racerback",
    "rainbow stag",
    "wear"
  ],
  vegan: [
    "plant based",
    "plant-based",
    "beeswax free",
    "no beeswax",
    "vegan friendly",
    "no animal products",
    "cruelty free"
  ],
  unscented: [
    "fragrance free",
    "scent free",
    "no scent",
    "no fragrance",
    "plain",
    "kids",
    "babies",
    "sensitive"
  ],
  coming_soon: [
    "coming soon",
    "preorder",
    "pre-order",
    "pre order",
    "waitlist",
    "notify me",
    "restock",
    "back in stock",
    "upcoming",
    "new products",
    "new arrivals",
    "whats new",
    "new"
  ],
  events: [
    "pop up",
    "popup",
    "pop-up",
    "market",
    "markets",
    "farmers market",
    "flea market",
    "vendor",
    "booth",
    "fair",
    "faire",
    "in person",
    "where to find",
    "meet you",
    "upcoming events",
    "calendar",
    "spartanburg",
    "greenville",
    "upstate",
    "south carolina"
  ],

  deodorant: [
    "deoderant",
    "cream deodorant",
    "aluminum free",
    "aluminium free",
    "underarm",
    "underarms",
    "pit cream",
    "body odor",
    "odor",
    "sweat",
    "feral"
  ],

  // Tier 4: scent families (match the product scent labels)
  bourbon: ["bourbon vanilla", "whiskey", "whisky", "boozy", "vanilla", "smoky", "warm", "cozy"],
  citrus: [
    "citrusy",
    "lemon",
    "orange",
    "grapefruit",
    "bergamot",
    "bright",
    "zesty",
    "sunny",
    "summer"
  ],
  woodsy: ["woody", "woods", "forest", "pine", "earthy", "cabin", "campfire", "herbal", "green"],
  floral: ["flowery", "flowers", "rose", "jasmine", "meadow", "botanical", "petals"],
  // "clean" left out on purpose: as a scent word it is harmless, but the
  // same string is the "clean formulation" claim DGCCRF lists as unlawful
  // (brief 7(g)), and a shipped table cannot tell the two senses apart.
  fresh: ["crisp", "rain", "airy", "light scent", "subtle"],

  // Tier 5: brand and place words shoppers use
  southern: [
    "appalachian",
    "appalachia",
    "carolina",
    "landrum",
    "upstate sc",
    "holler",
    "yall",
    "y all",
    "yallternative"
  ],
  goth: ["gothic", "southern gothic", "punk", "emo", "alternative", "moody", "edgy", "dark"]
};

/* ---------- Shared Storefront Bundle Emitters (10 *-data.js bundles) ----------
   Pure, deterministic string emitters shared between buildSiteData() (live
   assets/js/*-data.js) and scripts/build-fixture-catalog.js (checked-in
   scripts/fixtures/catalog/*-data.js) so fixture bundles cannot drift from
   the live build contract. */

function emitProductsDataBundle(catalog, ingredientGlossary, opts) {
  const preamble = (opts && opts.preamble) || "";
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated shop products catalog source of truth.\n" +
    " * Wrap of assets/data/products.json into a global variable YL_PRODUCTS.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_PRODUCTS = " +
    JSON.stringify(projectClientCatalog(catalog), null, 2) +
    ";\nwindow.YL_INGREDIENT_GLOSSARY = " +
    JSON.stringify(buildClientIngredientGlossary(catalog, ingredientGlossary), null, 2) +
    ";\n"
  );
}

function emitProductsDetailsDataBundle(catalog, opts) {
  const preamble = (opts && opts.preamble) || "";
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated lazy product details (scentProfile, storage, and pairsWith).\n" +
    " * Loaded on demand into global variable YL_PRODUCT_DETAILS.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_PRODUCT_DETAILS = " +
    JSON.stringify(projectProductDetails(catalog), null, 2) +
    ";\n"
  );
}

function emitEventsDataBundle(events, opts) {
  const preamble = (opts && opts.preamble) || "";
  const splitEvents = splitEventsForClient(events);
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated events and markets appearances data.\n" +
    " * Wrap of assets/data/events.json (upcoming events and past workshops)\n" +
    " * into a global variable YL_EVENTS.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_EVENTS = " +
    JSON.stringify(splitEvents.coreEvents, null, 2) +
    ";\n"
  );
}

function emitEventsPastDataBundle(events, opts) {
  const preamble = (opts && opts.preamble) || "";
  const splitEvents = splitEventsForClient(events);
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated archived non-workshop markets data.\n" +
    " * Loaded on events.html and lazy-loaded by global search to merge archived\n" +
    " * market appearances into window.YL_EVENTS.past without duplicates.\n" +
    " * Do not hand-edit this file.\n" +
    " */\n" +
    "(function (list) {\n" +
    "  window.YL_EVENTS_PAST = list;\n" +
    "  var ev = (window.YL_EVENTS = window.YL_EVENTS || { upcoming: [], workshops: [], past: [] });\n" +
    "  var past = Array.isArray(ev.past) ? ev.past : (ev.past = []);\n" +
    "  var seen = Object.create(null);\n" +
    "  var keyOf = function (item) {\n" +
    '    return item && (item.id || (item.name || "") + "|" + (item.date || ""));\n' +
    "  };\n" +
    "  for (var i = 0; i < past.length; i++) {\n" +
    "    var existingKey = keyOf(past[i]);\n" +
    "    if (existingKey) seen[existingKey] = 1;\n" +
    "  }\n" +
    "  for (var j = 0; j < list.length; j++) {\n" +
    "    var item = list[j];\n" +
    "    var key = keyOf(item);\n" +
    "    if (!item || (key && seen[key])) continue;\n" +
    "    if (key) seen[key] = 1;\n" +
    "    past.push(item);\n" +
    "  }\n" +
    "})(" +
    JSON.stringify(splitEvents.pastMarkets, null, 2) +
    ");\n"
  );
}

function emitSiteReviewsDataBundle(siteReviews, opts) {
  const preamble = (opts && opts.preamble) || "";
  const reviewsList = Array.isArray(siteReviews)
    ? siteReviews
    : siteReviews && Array.isArray(siteReviews.reviews)
      ? siteReviews.reviews
      : [];
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated site-submitted customer reviews data.\n" +
    " * Wrap of assets/data/site-reviews.json into a global variable YL_SITE_REVIEWS.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_SITE_REVIEWS = " +
    JSON.stringify(reviewsList, null, 2) +
    ";\n"
  );
}

function emitContentDataBundle(content, opts) {
  const preamble = (opts && opts.preamble) || "";
  const runtimeContent = projectRuntimeContent(content);
  const catalogShop = opts && opts.catalog && opts.catalog.shop;
  const rawThreshold =
    opts && Object.hasOwn(opts, "freeShippingThreshold")
      ? opts.freeShippingThreshold
      : catalogShop && Object.hasOwn(catalogShop, "freeShippingThreshold")
        ? catalogShop.freeShippingThreshold
        : undefined;
  if (rawThreshold !== undefined && rawThreshold !== null && rawThreshold !== "") {
    const n = Number(rawThreshold);
    if (Number.isFinite(n)) {
      runtimeContent.site = runtimeContent.site || {};
      runtimeContent.site.freeShippingThreshold = n > 0 ? n : 0;
    }
  }
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated runtime site content/config.\n" +
    " * Allowlisted runtime projection of assets/data/content.json\n" +
    " * into a global variable YL_CONTENT.\n" +
    " * Do not hand-edit this file -- edit assets/data/content.json (or use\n" +
    " * the CMS at /admin) and re-run scripts/build-site-data.js.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_CONTENT = " +
    JSON.stringify(runtimeContent, null, 2) +
    ";\n"
  );
}

function emitQuizDataBundle(quiz, opts) {
  const preamble = (opts && opts.preamble) || "";
  const runtimeQuiz = projectRuntimeQuiz(quiz);
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated Apothecary Quiz runtime data (shop-only).\n" +
    " * Allowlisted runtime projection of assets/data/quiz.json attached to\n" +
    " * window.YL_CONTENT.quiz.\n" +
    " * Do not hand-edit this file -- edit assets/data/quiz.json (or use\n" +
    " * the CMS at /admin) and re-run scripts/build-site-data.js.\n" +
    " */\n" +
    "(window.YL_CONTENT = window.YL_CONTENT || {}).quiz = " +
    JSON.stringify(runtimeQuiz, null, 2) +
    ";\n"
  );
}

function emitJournalDataBundle(journal, opts) {
  const preamble = (opts && opts.preamble) || "";
  const published = Boolean(opts && opts.published);
  const src = journal && typeof journal === "object" ? journal : { posts: [] };
  const journalForPages = published ? src : Object.assign({}, src, { posts: [] });
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated Apothecary Journal data.\n" +
    " * Wrap of assets/data/journal/*.json (plus content.json's journal wording) into YL_JOURNAL.\n" +
    " * Posts are only included while site.enableJournal is on in content.json.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_JOURNAL = " +
    JSON.stringify(journalForPages, null, 2) +
    ";\n"
  );
}

function emitSocialFeedDataBundle(socialFeed, opts) {
  const preamble = (opts && opts.preamble) || "";
  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated Social Feed data.\n" +
    " * Wrap of assets/data/social-feed.json into a global variable YL_SOCIAL_FEED.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_SOCIAL_FEED = " +
    JSON.stringify(socialFeed, null, 2) +
    ";\n"
  );
}

function emitSearchDataBundle(params, opts) {
  const preamble = (opts && opts.preamble) || "";
  const catalog = (params && params.catalog) || {};
  const content = (params && params.content) || {};
  const journal = (params && params.journal) || { posts: [] };
  const products = Array.isArray(catalog.products) ? catalog.products : [];
  const bundles = Array.isArray(catalog.bundles) ? catalog.bundles : [];
  const faq = Array.isArray(catalog.faq) ? catalog.faq : [];
  const searchEnrichment = (params && params.searchEnrichment) || {};
  const journalPublished =
    params && params.journalPublished !== undefined
      ? Boolean(params.journalPublished)
      : Boolean(content.site && content.site.enableJournal);

  const categoryLabel =
    (params && params.categoryLabel) ||
    (catalog.categories || []).reduce(function (acc, c) {
      if (c && c.id) acc[c.id] = c.label;
      return acc;
    }, {});

  const productsById =
    (params && params.productsById) ||
    products.reduce(function (acc, p) {
      if (p && p.id) acc[p.id] = p;
      return acc;
    }, {});

  const productOverlays = {};
  products.forEach(function (p) {
    const overlay = {};
    const autoKw = enrichedKeywordsOnly(p.keywords, (searchEnrichment[p.id] || {}).keywords);
    if (autoKw.length) {
      overlay.autoKeywords = autoKw;
    }
    const ingLabel = resolveIngredientsLabel(p);
    if (ingLabel && ingLabel !== "Ingredients") {
      overlay.ingredientsLabel = ingLabel;
    }
    const mergedKw = mergeEnrichedKeywords(p.keywords, []);
    if (mergedKw.length) {
      overlay.keywords = mergedKw;
    }
    const expectedCatLabel = categoryLabel[p.category] || p.category || "Apothecary";
    const runtimeCatLabel =
      (
        (catalog.categories || []).find(function (c) {
          return c && c.id === p.category;
        }) || {}
      ).label ||
      p.category ||
      "Apothecary";
    if (expectedCatLabel !== runtimeCatLabel) {
      overlay.categoryLabel = expectedCatLabel;
    }
    if (Object.keys(overlay).length) {
      productOverlays[p.id] = overlay;
    }
  });

  const bundleOverlays = {};
  bundles.forEach(function (b) {
    const pricing = bundlePricing(b, productsById) || { fullPrice: 0, bundlePrice: 0 };
    const overlay = { originalPrice: pricing.fullPrice };
    if (pricing.bundlePrice !== b.price) {
      overlay.price = pricing.bundlePrice;
    }
    bundleOverlays[b.id] = overlay;
  });

  const searchJournalSource = journalPublished
    ? Array.isArray(journal)
      ? journal
      : journal.posts || []
    : [];
  const searchJournal = searchJournalSource.map(function (post) {
    return {
      id: post.id,
      title: post.title,
      date: post.date,
      image: post.image || "assets/img/sleep-salve.jpg",
      readTime: post.readingTime || post.readTime || "4 min read",
      tags: Array.isArray(post.tags) ? post.tags : [],
      excerpt: post.excerpt || post.lede || "",
      content: (post.content || "")
        .replace(/[#*`_[\]()]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
      featuredProductId: post.featuredProductId || "",
      url: JOURNAL_PAGE_DIR + "/" + encodeURIComponent(post.id) + ".html"
    };
  });

  const searchFaq = faq.map(function (f, idx) {
    return {
      id: "faq-" + idx,
      question: f.question,
      answer: markdownToPlainText(f.answer),
      category: f.category || "General",
      keywords: Array.isArray(f.keywords) ? f.keywords : [],
      url: "faq.html#faq-" + idx
    };
  });

  const ownerSynonyms = buildSearchSynonyms(
    SEARCH_SYNONYM_DEFAULTS,
    (content.search || {}).extraSynonyms
  );
  const autoSynonyms = {};
  try {
    const botSynonyms = buildSearchSynonyms(
      {},
      enrichedQuerySynonyms(
        searchEnrichment,
        products.map(function (p) {
          return p.id;
        })
      )
    );
    Object.keys(botSynonyms).forEach(function (key) {
      const owned = new Set(ownerSynonyms[key] || []);
      const extras = botSynonyms[key].filter(function (term) {
        return !owned.has(term);
      });
      if (extras.length) autoSynonyms[key] = extras;
    });
  } catch (e) {
    throw new Error(
      SEARCH_ENRICHMENT_PATH +
        " carries a query synonym this build refuses: " +
        e.message +
        "\n        That file is generated by scripts/search-enrich.js -- fix the rule in" +
        "\n        scripts/lib/search-enrichment-rules.js, or delete the entry and re-run the bot.",
      { cause: e }
    );
  }
  const searchSynonyms = ownerSynonyms;

  const searchRules = require("./lib/search-enrichment-rules.js");
  const medicalQueryTerms = searchRules.medicalQueryTermList();
  if (
    !Array.isArray(medicalQueryTerms) ||
    !medicalQueryTerms.length ||
    medicalQueryTerms.some(function (t) {
      return typeof t !== "string" || !t.trim();
    })
  ) {
    throw new Error(
      "search-enrichment-rules.medicalQueryTermList() must return a non-empty array of " +
        "strings -- the client's medical-query note is silent without it."
    );
  }

  Object.keys(searchSynonyms).forEach(function (key) {
    searchRules.assertQuerySideClean(key, searchSynonyms[key]);
  });
  Object.keys(autoSynonyms).forEach(function (key) {
    searchRules.assertQuerySideClean(key, autoSynonyms[key]);
  });

  const searchIndexPayload = {
    version: "2026.09.04",
    productOverlays: productOverlays,
    bundleOverlays: bundleOverlays,
    journal: searchJournal,
    faq: searchFaq,
    synonyms: searchSynonyms,
    autoSynonyms: autoSynonyms,
    medicalQueryTerms: medicalQueryTerms
  };

  return (
    preamble +
    "/**\n" +
    " * @fileoverview Auto-generated Global Search Index.\n" +
    " * Generated by scripts/build-site-data.js -- Do not hand-edit.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "window.YL_SEARCH_INDEX = (function () {\n" +
    "  var data = " +
    JSON.stringify(searchIndexPayload, null, 2) +
    ";\n" +
    "  var hasOwn = Object.prototype.hasOwnProperty;\n" +
    '  var catalog = (typeof window !== "undefined" && window.YL_PRODUCTS) || {};\n' +
    "  var rawProducts = Array.isArray(catalog.products) ? catalog.products : [];\n" +
    "  var rawBundles = Array.isArray(catalog.bundles) ? catalog.bundles : [];\n" +
    "  var catLabels = {};\n" +
    "  if (Array.isArray(catalog.categories)) {\n" +
    "    catalog.categories.forEach(function (c) {\n" +
    "      if (c && c.id) catLabels[c.id] = c.label;\n" +
    "    });\n" +
    "  }\n" +
    "  var prodById = {};\n" +
    "  var pOverlays = data.productOverlays || {};\n" +
    "  var hydratedProducts = rawProducts.map(function (p) {\n" +
    "    prodById[p.id] = p;\n" +
    "    var o = hasOwn.call(pOverlays, p.id) ? pOverlays[p.id] : {};\n" +
    "    return {\n" +
    "      id: p.id,\n" +
    "      name: p.name,\n" +
    "      category: p.category,\n" +
    '      categoryLabel: o.categoryLabel || catLabels[p.category] || p.category || "Apothecary",\n' +
    "      price: p.price,\n" +
    "      originalPrice: p.originalPrice || null,\n" +
    "      image: p.image,\n" +
    "      inStock: p.inStock !== false && p.stock !== 0,\n" +
    "      comingSoon: !!p.comingSoon,\n" +
    "      estimatedBatchDate: p.estimatedBatchDate || null,\n" +
    "      featured: !!p.featured,\n" +
    "      bestseller: !!p.bestseller,\n" +
    '      blurb: p.blurb || p.description || "",\n' +
    "      ingredients: Array.isArray(p.ingredients) ? p.ingredients : [],\n" +
    '      ingredientsLabel: o.ingredientsLabel || "Ingredients",\n' +
    '      scent: p.scent || "",\n' +
    "      tags: Array.isArray(p.tags) ? p.tags : [],\n" +
    "      concerns: Array.isArray(p.concerns) ? p.concerns : [],\n" +
    "      keywords: Array.isArray(o.keywords) ? o.keywords : Array.isArray(p.keywords) ? p.keywords : [],\n" +
    "      autoKeywords: Array.isArray(o.autoKeywords) ? o.autoKeywords : [],\n" +
    "      variants: p.variants || null,\n" +
    "      pairsWith: Array.isArray(p.pairsWith) ? p.pairsWith : [],\n" +
    '      url: "products/" + p.id + ".html"\n' +
    "    };\n" +
    "  });\n" +
    "  var bOverlays = data.bundleOverlays || {};\n" +
    '  var bundleTags = ["bundle", "gift-set", "bestseller"];\n' +
    '  var bundleKeywords = ["bundle", "set", "gift set", "package", "gift", "deal", "discount", "gift box"];\n' +
    "  var hydratedBundles = rawBundles.map(function (b) {\n" +
    "    var bo = hasOwn.call(bOverlays, b.id) ? bOverlays[b.id] : {};\n" +
    "    var firstId = Array.isArray(b.productIds) && b.productIds.length ? b.productIds[0] : null;\n" +
    "    var firstProd = firstId && hasOwn.call(prodById, firstId) ? prodById[firstId] : null;\n" +
    "    return {\n" +
    '      id: "bundle-" + b.id,\n' +
    "      name: b.name,\n" +
    '      category: "gift-sets",\n' +
    '      categoryLabel: "Gift Sets & Bundles",\n' +
    "      price: bo.price != null ? bo.price : b.price || 0,\n" +
    "      originalPrice: bo.originalPrice != null ? bo.originalPrice : 0,\n" +
    '      image: b.image || (firstProd && firstProd.image) || "assets/img/gift-card.png",\n' +
    "      inStock: true,\n" +
    "      comingSoon: false,\n" +
    "      estimatedBatchDate: null,\n" +
    "      featured: !!b.featured,\n" +
    '      blurb: b.description || b.blurb || "Curated botanical bundle with special multi-item savings.",\n' +
    "      ingredients: [],\n" +
    '      scent: "",\n' +
    "      tags: bundleTags.slice(),\n" +
    "      concerns: [],\n" +
    "      keywords: bundleKeywords.slice(),\n" +
    "      variants: null,\n" +
    '      url: "shop.html#bundle-" + b.id\n' +
    "    };\n" +
    "  });\n" +
    '  var eventsData = (typeof window !== "undefined" && window.YL_EVENTS) || {};\n' +
    "  var upcoming = Array.isArray(eventsData.upcoming) ? eventsData.upcoming : [];\n" +
    "  var past = Array.isArray(eventsData.past) ? eventsData.past : [];\n" +
    "  var upcomingIds = {};\n" +
    "  upcoming.forEach(function (u) {\n" +
    "    if (u && u.id) upcomingIds[u.id] = true;\n" +
    "  });\n" +
    "  var hydratedEvents = upcoming.concat(past).map(function (ev) {\n" +
    "    return {\n" +
    "      id: ev.id,\n" +
    "      name: ev.name,\n" +
    "      title: ev.name,\n" +
    "      date: ev.date,\n" +
    "      dateLabel: ev.dateLabel || ev.date,\n" +
    "      endDate: ev.endDate || null,\n" +
    '      type: ev.type || "Market",\n' +
    '      location: ev.location || "",\n' +
    '      zip: ev.zip || "",\n' +
    '      note: ev.note || "",\n' +
    '      description: ev.note || "",\n' +
    "      isUpcoming: hasOwn.call(upcomingIds, ev.id),\n" +
    '      url: "events.html#" + ev.id\n' +
    "    };\n" +
    "  });\n" +
    "  return {\n" +
    "    version: data.version,\n" +
    "    products: hydratedProducts.concat(hydratedBundles),\n" +
    "    journal: data.journal,\n" +
    "    events: hydratedEvents,\n" +
    "    faq: data.faq,\n" +
    "    synonyms: data.synonyms,\n" +
    "    autoSynonyms: data.autoSynonyms,\n" +
    "    medicalQueryTerms: data.medicalQueryTerms\n" +
    "  };\n" +
    "})();\n"
  );
}

function buildSiteData() {
  PRODUCTS_BY_ID = {};
  const CATALOG = loadCatalog();
  normalizeOptionStock(CATALOG.products);
  const PRODUCTS = CATALOG.products;
  /* The one product the shop's code names: gift card balances, checkout and
     the market register all rest on it, so it can be switched off, not deleted. */
  if (
    !PRODUCTS.some(function (p) {
      return p.id === "yallternative-gift-card";
    })
  ) {
    throw new Error(
      "[build] The gift card was deleted. Gift cards already sold depend on it, so it has " +
        "to stay: restore assets/data/products/yallternative-gift-card.json and untick " +
        "'In stock' to stop selling it."
    );
  }
  const BUNDLES = CATALOG.bundles || [];
  const FAQ = CATALOG.faq || [];
  // Markets/Pride dates: assets/data/events.json is now the canonical, CMS-edited
  // source (plain JSON, editable at /admin); assets/js/events-data.js -- the
  // window.YL_EVENTS global the pages load -- is GENERATED from it below, exactly
  // like products.json -> products-data.js. (Previously events-data.js was the
  // hand-edited source; flipped so Savanna can edit dates in the /admin editor.)
  const EVENTS = mergeWorkshopsIntoUpcoming(readJson("assets/data/events.json"));
  // Customer reviews: assets/data/site-reviews.json is the canonical, CMS-edited
  // source (Savanna approves + adds reviews at /admin); assets/js/site-reviews-data.js
  // -- the window.YL_SITE_REVIEWS global shop.html loads -- is generated from it
  // below. These are NEVER folded into aggregateRating JSON-LD (reserved for
  // genuine Etsy-verified ratings only).
  const { syncSocialFeed } = require("./sync-social-feed");
  syncSocialFeed();

  const SITE_REVIEWS = readJson("assets/data/site-reviews.json").reviews || [];
  const SOCIAL_FEED = readJson("assets/data/social-feed.json");
  const CONTENT = readJson("assets/data/content.json");
  const INGREDIENT_GLOSSARY = loadIngredientGlossary(ROOT);
  /* The quiz has its own file so /admin can offer it as its own section;
     main.js still reads it as YL_CONTENT.quiz, so it is merged back here. */
  CONTENT.quiz = readJson("assets/data/quiz.json");
  /* Phone filter-bar wording (shop.html's Filter / Sort row, its slide-up
     panel and the active-filter chips). Every field is optional in /admin and
     a blank one keeps the standard word, so an owner who clears a box by
     accident does not ship a button with no label. Same shape as
     resolveSafetyNotes() below. */
  CONTENT.shop = CONTENT.shop || {};
  CONTENT.shop.filterUi = resolveShopFilterUi(CONTENT.shop.filterUi);
  const JOURNAL = loadJournal(CONTENT);
  warnRemovedProducts(
    dropRemovedProducts({
      products: PRODUCTS,
      bundles: BUNDLES,
      shop: CATALOG.shop,
      quiz: CONTENT.quiz,
      categories: CATALOG.categories,
      concerns: CATALOG.concerns,
      reviews: SITE_REVIEWS,
      posts: JOURNAL.posts,
      socialPosts: SOCIAL_FEED.posts
    }).notes
  );
  const BRAND_GLOSSARY = readJson("assets/data/brand-glossary.json");
  const LOCALES = {};
  SUPPORTED_LOCALES.forEach(function (lang) {
    LOCALES[lang] = readJson("assets/data/locales/" + lang + ".json");
  });
  validateLocalesAndGlossary(LOCALES, BRAND_GLOSSARY);
  /* Translations are checked against the English they were written from, so
     that copy is taken before the owner's number goes into both languages. */
  const TRANSLATED_FROM = Object.assign({}, LOCALES.en.phrases);
  const FREE_SHIPPING = freeShippingDollars(CATALOG.shop);
  applyFreeShippingToAnnouncement(CONTENT.site && CONTENT.site.announcement, FREE_SHIPPING);
  if (FREE_SHIPPING > 0) {
    Object.keys(TRANSLATED_FROM).forEach(function (key) {
      FREE_SHIPPING_FIGURE.lastIndex = 0;
      if (!FREE_SHIPPING_FIGURE.test(TRANSLATED_FROM[key])) return;
      Object.values(LOCALES).forEach(function (doc) {
        if (doc.phrases && typeof doc.phrases[key] === "string") {
          doc.phrases[key] = withFreeShippingFigure(doc.phrases[key], FREE_SHIPPING);
        }
      });
    });
  }
  const I18N_RUNTIME_STRINGS = readJson("assets/data/i18n-runtime-strings.json");
  const I18N_TRANSLATION_BASIS = readJson("assets/data/i18n-translation-basis.json");

  const SEARCH_CONFIG = getSearchConfig(CONTENT);
  const SITE_CONFIG = CONTENT.site || {};
  validateSiteIds(SITE_CONFIG);

  /* 1. Process Categories & Guards */
  const CATEGORY_IDS = new Set();
  const CATEGORY_LABEL = {};
  (CATALOG.categories || []).forEach(function (c, idx) {
    if (!c.id) {
      if (!c.label) {
        console.error(
          "\n[build] Category at index " + idx + " in products.json has no label or id."
        );
        process.exit(1);
      }
      c.id = generateUniqueId(CATEGORY_IDS, c.label, "category", idx);
    } else {
      if (CATEGORY_IDS.has(c.id)) {
        console.error("\n[build] Duplicate category ID found: '" + c.id + "'.");
        process.exit(1);
      }
      CATEGORY_IDS.add(c.id);
    }
    CATEGORY_LABEL[c.id] = c.label;
  });

  /* 2. Process Products & Guards */
  PRODUCTS_BY_ID = {};
  /* Concern filters carry the same "Leave blank on a new one" promise in
     /admin as products and bundles, but nothing ever generated one -- a
     blank id shipped a filter pill whose data-concern was "undefined", so it
     matched no product and the filter did nothing (found alongside the event
     ids, 2026-09-04). Same helper, same rules: slugified from the name,
     unique within the file, an existing id is never rewritten. */
  const USED_CONCERN_IDS = new Set();
  (Array.isArray(CATALOG.concerns) ? CATALOG.concerns : []).forEach(function (c, idx) {
    if (!c.id) {
      if (!c.name) {
        console.error("\n[build] Concern at index " + idx + " in products.json has no name or id.");
        process.exit(1);
      }
      c.id = generateUniqueId(USED_CONCERN_IDS, c.name, "concern", idx);
    } else {
      if (USED_CONCERN_IDS.has(c.id)) {
        console.error("\n[build] Duplicate concern ID found: '" + c.id + "'.");
        process.exit(1);
      }
      USED_CONCERN_IDS.add(c.id);
    }
  });

  const USED_PRODUCT_IDS = new Set();
  const SALES = CATALOG.sales || [];
  const salesByCategory = {};
  SALES.forEach(function (s) {
    salesByCategory[s.category] = s;
  });

  PRODUCTS.forEach(function (p, idx) {
    if (!p.id) {
      if (!p.name) {
        console.error("\n[build] Product at index " + idx + " in products.json has no name or id.");
        process.exit(1);
      }
      p.id = generateUniqueId(USED_PRODUCT_IDS, p.name, "product", idx);
    } else {
      // products.json may be hand-written (no per-file catalog): the same
      // slug rule applies before the id is ever used as a path.
      validateProductId(p.id, "products.json product #" + (idx + 1));
      if (USED_PRODUCT_IDS.has(p.id)) {
        console.error(
          "\n[build] Duplicate product ID found: '" + p.id + "' on product '" + p.name + "'."
        );
        process.exit(1);
      }
      USED_PRODUCT_IDS.add(p.id);
    }
    PRODUCTS_BY_ID[p.id] = p;

    if (p.category && !CATEGORY_IDS.has(p.category)) {
      console.warn(
        "\n[build] Warning: Product '" +
          (p.name || p.id) +
          "' specifies unknown category '" +
          p.category +
          "'."
      );
    }

    // Sale baking below is mirrored by qa-check.js's products-data.js
    // freshness check AND workers/checkout.js's applySales() (the Worker
    // fetches the raw products.json, so it must bake sales itself before
    // validating checkout prices) -- change one, change all three.
    if (p.sale && p.sale.price) {
      p.originalPrice = p.price;
      p.price = p.sale.price;
    } else if (salesByCategory[p.category]) {
      const catSale = salesByCategory[p.category];
      p.originalPrice = p.price;
      p.price = Math.round(p.price * (1 - catSale.percentOff / 100) * 100) / 100;
      p.sale = { label: catSale.label };
    }
  });

  /* 2b. Validate PairsWith Referential Integrity */
  validatePairsWith(PRODUCTS, PRODUCTS_BY_ID);

  /* 3. Process Bundles & Guards */
  const USED_BUNDLE_IDS = new Set();
  BUNDLES.forEach(function (b, idx) {
    if (!b.id) {
      if (!b.name) {
        console.error("\n[build] Bundle at index " + idx + " in products.json has no name or id.");
        process.exit(1);
      }
      b.id = generateUniqueId(USED_BUNDLE_IDS, b.name, "bundle", idx);
    } else {
      if (USED_BUNDLE_IDS.has(b.id)) {
        console.error("\n[build] Duplicate bundle ID found: '" + b.id + "'.");
        process.exit(1);
      }
      USED_BUNDLE_IDS.add(b.id);
    }
  });

  /* 4. Process Reviews & Guards */
  const USED_REVIEW_IDS = new Set();
  SITE_REVIEWS.forEach(function (r, idx) {
    if (!r.id) {
      r.id = generateUniqueId(USED_REVIEW_IDS, r.name, "review", idx);
    } else {
      USED_REVIEW_IDS.add(r.id);
    }
  });

  /* 5. Journal post guards (ids come from the file names, see loadJournal) */
  JOURNAL.posts.forEach(function (post) {
    if (!post.title || !post.date) {
      console.error(
        "\n[build] " + JOURNAL_DIR + "/" + post.id + ".json needs both a title and a date."
      );
      process.exit(1);
    }
    /* The file name is the post's URL (journal/<id>.html); one the CMS would
       never write -- spaces, slashes, quotes -- is refused with the file
       named rather than turned into a page nobody can link to. */
    if (!JOURNAL_ID_RE.test(post.id)) {
      console.error(
        "\n[build] " +
          JOURNAL_DIR +
          "/" +
          post.id +
          ".json: the file name becomes the post's URL and may only contain letters, digits, dots, dashes and underscores. Rename the file (the CMS names new posts from their title)."
      );
      process.exit(1);
    }
  });

  /* 5b. Journal -> product referential integrity.
   Bundles and pairsWith have been checked since they existed; this relation
   was not, and both shipped posts pointed at products that do not exist
   ("magnesium-body-butter", "pine-tar-salve"), so journal.html rendered a
   featured-product card for nothing at all. */
  ((JOURNAL && JOURNAL.posts) || []).forEach(function (post) {
    const jIssues = cmsRules
      .validateJournalPost(post, { productsById: PRODUCTS_BY_ID })
      .filter(function (issue) {
        return issue.severity === "error";
      });
    if (jIssues.length) {
      console.error("\n[build] " + jIssues[0].message + "\n        " + jIssues[0].fix + "\n");
      process.exit(1);
    }
  });

  /* 5c. Ratings must be backed by something real.
   A product's aggregateRating is published to Google. It is legitimate when
   the product has a live Etsy listing in scripts/etsy-snapshot.json (whose
   per-listing rating is what apply-etsy-snapshot.js writes) OR when at least
   one review for it exists in assets/data/site-reviews.json -- website
   reviews are real reviews and keep arriving. Anything else is a fabricated
   rating and a structured-data manual-action risk (audit, data integrity,
   High), so the build stops. */
  const REVIEWED_PRODUCT_IDS = {};
  SITE_REVIEWS.forEach(function (r) {
    if (r && r.productId) REVIEWED_PRODUCT_IDS[r.productId] = true;
  });
  const ETSY_LISTING_IDS = etsyListingIds();
  const ETSY_LISTING_MAP = ETSY_LISTING_IDS
    ? Object.fromEntries(Array.from(ETSY_LISTING_IDS, (id) => [id, true]))
    : null;
  const unbackedRatings = [];
  PRODUCTS.forEach(function (p) {
    if (!p.rating) return;
    const rIssues = cmsRules
      .validateProductRating(p, {
        reviewedProductIds: REVIEWED_PRODUCT_IDS,
        etsyListingIds: ETSY_LISTING_MAP
      })
      .filter(function (issue) {
        return issue.ruleId === "product-rating-unbacked" && issue.severity === "error";
      });
    if (rIssues.length) {
      unbackedRatings.push(p.id + " (" + p.name + ")");
    }
  });
  if (unbackedRatings.length) {
    console.error(
      "\n[build] These products carry a `rating` with nothing behind it:\n" +
        unbackedRatings
          .map(function (x) {
            return "  - " + x;
          })
          .join("\n") +
        "\n\n        A rating needs EITHER an Etsy listing present in\n" +
        "        scripts/etsy-snapshot.json (matched on the /listing/<id> in etsyUrl)\n" +
        "        OR at least one review for that product in\n" +
        "        assets/data/site-reviews.json. Remove the rating, or add the review.\n"
    );
    process.exit(1);
  }

  /* 5d. "Verified buyer" reviews on products nobody can have bought yet.
   A warning, not a failure: the review may be a real tester's, and the owner
   decides. Only the verifiedBuyer badge is in question, not the review. */
  SITE_REVIEWS.forEach(function (r) {
    if (!r || r.verifiedBuyer !== true) return;
    // A review copied from Etsy is a purchase on Etsy: the product may be
    // coming soon HERE and still have been bought there.
    if (/\(Etsy\)\s*$/.test(String(r.name || ""))) return;
    const target = PRODUCTS_BY_ID[r.productId];
    if (target && target.comingSoon) {
      console.warn(
        "[build] Warning: review '" +
          r.id +
          "' is flagged verifiedBuyer but '" +
          r.productId +
          "' has never been on sale (comingSoon). Set verifiedBuyer to false unless it really was purchased."
      );
    }
  });

  /* 5f. Quiz -> product referential integrity */
  const BUNDLES_BY_ID = {};
  BUNDLES.forEach(function (b) {
    if (b.id) BUNDLES_BY_ID[b.id] = b;
  });
  const CATEGORIES_BY_ID = {};
  (CATALOG.categories || []).forEach(function (c) {
    if (c.id) CATEGORIES_BY_ID[c.id] = c;
  });
  const CONCERNS_BY_ID = {};
  (CATALOG.concerns || []).forEach(function (con) {
    if (con.id) CONCERNS_BY_ID[con.id] = con;
  });
  /* Before any derived file is written: a bad bundle price must not leave
     products-data.js rewritten while the HTML, sitemap and feed are stale. */
  assertBundlePricesSane(BUNDLES, PRODUCTS_BY_ID);
  assignQuizIds(CONTENT.quiz);
  try {
    validateQuizData(CONTENT.quiz, PRODUCTS_BY_ID, CATEGORIES_BY_ID, BUNDLES_BY_ID, CONCERNS_BY_ID);
  } catch (e) {
    console.error("\n[build] Quiz data validation failed: " + e.message);
    process.exit(1);
  }

  /* 5e. Volume-pricing ID fallback & sanity.
   The rule advertises "N+ for $unitPrice each", so a qualifying product whose
   own price is already at or below unitPrice makes the badge a lie (and the
   Worker's min(base, rule) means the shopper is charged the lower one
   anyway). Matching mirrors itemMatchesVolumeRule() in workers/checkout.js:
   whitespace-stripped, case-insensitive, variant labels first and the
   product's own text only when it has no variants. */
  assignVolumePricingIds(CATALOG.volumePricing);
  cmsRules
    .validateVolumePricing(CATALOG.volumePricing || [], null, PRODUCTS)
    .forEach(function (issue) {
      if (issue.ruleId === "volume-pricing-no-saving") {
        console.warn("[build] Warning: " + issue.message);
      }
    });

  /* 6. Process Social Feed & Guards */
  assignSocialFeedIds(SOCIAL_FEED);

  /* 6b. Process Event IDs & Guards (see ensureEventId above). Runs before
     archiving so a market that's about to move to "past" already carries
     its own id instead of a blank one. */
  assignEventIds(EVENTS);

  /* 7. Auto-Archive Past Events & Sort Upcoming Events Chronologically */
  const todayStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
  if (EVENTS && Array.isArray(EVENTS.upcoming)) {
    const stillUpcoming = [];
    EVENTS.upcoming.forEach(function (evt) {
      // Multi-day events stay "upcoming" through their final day: archive by
      // endDate when present, otherwise by the single date.
      const evtCutoff = evt.endDate || evt.date;
      if (evtCutoff && evtCutoff < todayStr) {
        EVENTS.past = EVENTS.past || [];
        // Carry the dates across. main.js sorts "Recent Appearances"
        // most-recent-first and falls back to 1970-01-01 for a dateless
        // entry, so dropping `date` here used to bury the market that JUST
        // happened at the bottom of the list -- past the 3-card carousel,
        // i.e. off the page entirely -- and left events.html rendering an
        // empty <time datetime="">.
        EVENTS.past.unshift({
          // `id` and `zip` used to be dropped here. Search results link to
          // "events.html#" + ev.id, so three of eight results pointed at
          // events.html#undefined, and the pickup ZIP that decides sales-tax
          // sourcing vanished the moment a market moved to the past list.
          id: evt.id,
          date: evt.date,
          endDate: evt.endDate,
          dateLabel: evt.dateLabel,
          name: evt.name,
          type: evt.type,
          location: evt.location,
          venue: evt.venue,
          address: evt.address,
          zip: evt.zip,
          emoji: evt.emoji,
          url: evt.url,
          note: evt.note,
          kind: evt.kind
        });
      } else {
        stillUpcoming.push(evt);
      }
    });
    EVENTS.upcoming = stillUpcoming;
    EVENTS.upcoming.sort(function (a, b) {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date.localeCompare(b.date);
    });
  }

  /* 8. Auto-Calculate Estimated Reading Time for Journal Posts */
  if (JOURNAL && Array.isArray(JOURNAL.posts)) {
    JOURNAL.posts.forEach(function (post) {
      if (post.content && !post.readTime) {
        const wordCount = post.content.trim().split(/\s+/).length;
        const mins = Math.max(1, Math.ceil(wordCount / 200));
        post.readTime = mins + " min read";
      }
    });
  }

  /* 8b. The card image each post shows on journal.html, resolved against the
     image manifest here so the static cards (written into journal.html
     below) and main.js's renderJournalCardHtml() build the same <picture>
     from the same strings. See journalCardImage(). */
  const IMAGE_MANIFEST = readImageManifest();
  if (JOURNAL && Array.isArray(JOURNAL.posts)) {
    JOURNAL.posts.forEach(function (post) {
      const cardImage = journalCardImage(post, IMAGE_MANIFEST);
      if (cardImage) post.cardImage = cardImage;
    });
  }

  // There's no live domain yet -- every generated absolute URL below uses this
  // placeholder. Update this ONE constant (and re-run the script) once a real
  // domain exists, instead of hand-editing every file again.
  const DOMAIN = SITE_ORIGIN;
  /* ---------- 1) assets/js/products-data.js ----------
   A thin `window.YL_PRODUCTS = ...;` wrapper around the exact same data
   in assets/data/products.json (the real, canonical, CMS-edited source
   -- see the big comment at the top of this file). Pages load this
   generated .js file directly as a plain <script> tag (no build step,
   works instantly off file://) rather than fetch()-ing the JSON, which
   would need a real HTTP server and CORS headers just to open the site
   locally. Never hand-edit this file -- edit products.json instead (by
   hand, or through the CMS at /admin) and re-run this script. */
  writeFile("assets/js/products-data.js", emitProductsDataBundle(CATALOG, INGREDIENT_GLOSSARY));

  /* ---------- 1a) assets/js/products-details-data.js ----------
   Lazy companion script holding scentProfile (read only by product-compare.js),
   usageGuide.storage (read only by webmcp-tools.js), and pairsWith (read only
   by cart-drawer.js) keyed by product id. Loaded on demand via <script> tag
   for file:// compatibility without inflating the core products-data.js payload
   on every page. */
  writeFile("assets/js/products-details-data.js", emitProductsDetailsDataBundle(CATALOG));

  /* ---------- 1b) assets/js/events-data.js & assets/js/events-past-data.js ----------
   window.YL_EVENTS wrapper around assets/data/events.json (the canonical,
   CMS-edited source for markets/Pride dates). Core pages load events-data.js
   with upcoming events and past workshops only; archived non-workshop markets
   live in assets/js/events-past-data.js, loaded by events.html and lazy-loaded
   by global search, which merges entries into window.YL_EVENTS.past without
   duplicates. Never hand-edit either file -- edit events.json (by hand, or via
   /admin) and re-run this script. */
  writeFile("assets/js/events-data.js", emitEventsDataBundle(EVENTS));
  writeFile("assets/js/events-past-data.js", emitEventsPastDataBundle(EVENTS));

  /* ---------- 1c) assets/js/site-reviews-data.js ----------
   window.YL_SITE_REVIEWS wrapper around assets/data/site-reviews.json (the
   canonical, CMS-edited source). Generated -- never hand-edit; edit
   site-reviews.json (by hand, or via /admin) and re-run this script. */
  writeFile("assets/js/site-reviews-data.js", emitSiteReviewsDataBundle(SITE_REVIEWS));

  /* ---------- assets/js/content-data.js ----------
   window.YL_CONTENT runtime projection of assets/data/content.json.

   assets/js/cart.js and assets/js/main.js read window.YL_CONTENT.site for
   runtime feature switches and config, plus narrow sub-keys in shop, contact,
   journal, and search. Project through an explicit allowlist so build-only
   static HTML copy and Worker-only automation settings never leak into the
   core browser bundle. Shop-only quiz copy lives in assets/js/quiz-data.js. */
  writeFile("assets/js/content-data.js", emitContentDataBundle(CONTENT, { catalog: CATALOG }));

  /* ---------- assets/js/quiz-data.js ----------
   Shop-only runtime projection of assets/data/quiz.json, loaded on shop.html
   immediately after assets/js/content-data.js so window.YL_CONTENT.quiz stays
   identical for shop-tools.js and main.js without shipping quiz copy on the
   other 39 pages or in the service worker precache. */
  writeFile("assets/js/quiz-data.js", emitQuizDataBundle(CONTENT.quiz));

  /* With the Journal switched off in /admin the page is unlinked, noindexed
   and out of the sitemap -- but both posts still shipped here in full, so an
   unpublished draft was one view-source away and searchable on every page.
   The wrapper is still emitted (journal.html and the search engine both read
   the global unconditionally); it just carries no posts until the switch is
   on. Same gate is applied to the search index, feed.xml and the service
   worker's precache below. */
  const journalPublished = !!SITE_CONFIG.enableJournal;
  writeFile(
    "assets/js/journal-data.js",
    emitJournalDataBundle(JOURNAL, { published: journalPublished })
  );

  /* Small compiled reference index of non-draft journal posts' featuredProductId
     and SERP fields so /admin can show inbound journal notices and check
     cross-entry SERP uniqueness (even while site.enableJournal is off). */
  const journalRefs = {
    posts: ((JOURNAL && JOURNAL.posts) || [])
      .map(function (post) {
        return {
          id: post.id,
          title: post.title || post.id,
          seoTitle: post.seoTitle || "",
          seoDescription: post.seoDescription || "",
          excerpt: post.excerpt || "",
          summary: post.summary || "",
          featuredProductId: post.featuredProductId || ""
        };
      })
      .sort(function (a, b) {
        return String(a.id).localeCompare(String(b.id));
      })
  };
  writeFile("assets/data/journal-refs.json", JSON.stringify(journalRefs, null, 2) + "\n");

  writeFile("assets/js/social-feed-data.js", emitSocialFeedDataBundle(SOCIAL_FEED));

  /* ---------- assets/js/locales-data.js + assets/js/locales/<code>.js ----------
   Split, on purpose, and the split is the point.

   One bundle held every dictionary: 234KB at 515 keys x 6 locales, precached
   by sw.js, downloaded in full by every visitor -- including the English ones
   who are most of them, and who need none of it. At 713 keys x 9 locales that
   file lands near half a megabyte. So what ships now is:

     locales-data.js        the glossary, the protected terms and the manifest
                            of what exists. Small, precached, always loaded.
     locales/<code>.js      one dictionary, fetched only when somebody reads
                            the shop in that language.

   An English visitor now downloads none of the phrase data; a Spanish one
   downloads en (the index the matcher looks strings up in) and es. sw.js
   needs no new rule: its fetch handler is network-first-then-cache for every
   same-origin .js, so a locale file is cached the first time it is used and
   works offline afterwards. The one thing that changes for a shopper is that
   switching OFFLINE to a language they have never used before cannot work --
   the bytes were never fetched. That is the trade, and it is written into
   TEST_INFRA.md rather than left to be discovered. */
  const localeManifest = SUPPORTED_LOCALES.map(function (code) {
    const meta = (LOCALES[code] && LOCALES[code].meta) || {};
    return {
      code: code,
      name: meta.name || code,
      dir: meta.dir || "ltr",
      src: "/assets/js/locales/" + code + ".js"
    };
  });

  const glossaryCategories = (BRAND_GLOSSARY && BRAND_GLOSSARY.categories) || {};
  const categorizedTermSet = new Set();
  Object.keys(glossaryCategories).forEach(function (cat) {
    if (Array.isArray(glossaryCategories[cat])) {
      glossaryCategories[cat].forEach(function (term) {
        categorizedTermSet.add(term);
      });
    }
  });
  const extraProtectedTerms = ((BRAND_GLOSSARY && BRAND_GLOSSARY.protectedTerms) || []).filter(
    function (term) {
      return !categorizedTermSet.has(term);
    }
  );
  const compactGlossary = {
    categories: glossaryCategories,
    extraTerms: extraProtectedTerms,
    rules: (BRAND_GLOSSARY && BRAND_GLOSSARY.rules) || {}
  };

  const localesDataJs =
    "/**\n" +
    " * @fileoverview Auto-generated brand glossary and locale manifest.\n" +
    " * The dictionaries themselves are one file each, in assets/js/locales/.\n" +
    " * Wrap of assets/data/brand-glossary.json and the meta block of\n" +
    " * assets/data/locales/*.json. Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "/* global module */\n" +
    "(function () {\n" +
    "  var LOCALE_MANIFEST = " +
    JSON.stringify(localeManifest, null, 2) +
    ";\n" +
    "  var GLOSSARY_DATA = " +
    JSON.stringify(compactGlossary, null, 2) +
    ";\n" +
    "  var BRAND_GLOSSARY = {\n" +
    "    protectedTerms: Array.from(\n" +
    "      new Set(\n" +
    "        Object.values(GLOSSARY_DATA.categories || {})\n" +
    "          .reduce(function (a, b) {\n" +
    "            return a.concat(b);\n" +
    "          }, [])\n" +
    "          .concat(GLOSSARY_DATA.extraTerms || [])\n" +
    "      )\n" +
    "    ),\n" +
    "    categories: GLOSSARY_DATA.categories,\n" +
    "    rules: GLOSSARY_DATA.rules\n" +
    "  };\n\n" +
    "  if (typeof window !== 'undefined') {\n" +
    "    /* The registry the per-locale files write into. Created here rather\n" +
    "       than by whichever file happens to land first. */\n" +
    "    window.YL_LOCALES = window.YL_LOCALES || {};\n" +
    "    window.YL_LOCALE_MANIFEST = LOCALE_MANIFEST;\n" +
    "    window.YL_BRAND_GLOSSARY = BRAND_GLOSSARY;\n" +
    "  }\n\n" +
    "  if (typeof module !== 'undefined' && module.exports) {\n" +
    "    module.exports = {\n" +
    "      LOCALE_MANIFEST: LOCALE_MANIFEST,\n" +
    "      BRAND_GLOSSARY: BRAND_GLOSSARY,\n" +
    "      YL_LOCALE_MANIFEST: LOCALE_MANIFEST,\n" +
    "      YL_BRAND_GLOSSARY: BRAND_GLOSSARY\n" +
    "    };\n" +
    "  }\n" +
    "})();\n";
  writeFile("assets/js/locales-data.js", localesDataJs);

  const enDoc = LOCALES.en;
  const enAllKeys = Object.keys((enDoc && enDoc.phrases) || {});
  const enKeySet = new Set(enAllKeys);
  const referencedJsKeys = new Set();
  const jsDirAbs = path.join(ROOT, "assets/js");
  if (fs.existsSync(jsDirAbs)) {
    const keyTokenRe = /[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9_-]+)+/g;
    fs.readdirSync(jsDirAbs)
      .filter(function (f) {
        return f.endsWith(".js") && !f.endsWith("-data.js") && f !== "image-manifest.js";
      })
      .sort()
      .forEach(function (f) {
        const src = fs.readFileSync(path.join(jsDirAbs, f), "utf8");
        let m;
        while ((m = keyTokenRe.exec(src)) !== null) {
          if (enKeySet.has(m[0])) referencedJsKeys.add(m[0]);
        }
      });
  }
  const eagerEnKeys = [];
  const indexEnKeys = [];
  enAllKeys.forEach(function (k) {
    if (k.indexOf("tpl.") === 0 || referencedJsKeys.has(k)) {
      eagerEnKeys.push(k);
    } else {
      indexEnKeys.push(k);
    }
  });
  const orderedLocaleKeys = eagerEnKeys.concat(indexEnKeys);
  const localeKeyHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(orderedLocaleKeys))
    .digest("hex")
    .slice(0, 12);

  const eagerEnPhrases = {};
  eagerEnKeys.forEach(function (k) {
    eagerEnPhrases[k] = enDoc.phrases[k];
  });
  const indexEnPhrases = {};
  indexEnKeys.forEach(function (k) {
    indexEnPhrases[k] = enDoc.phrases[k];
  });

  const enLocaleJs =
    "/**\n" +
    " * @fileoverview Auto-generated en runtime dictionary (eager subset of assets/data/locales/en.json).\n" +
    " * Static HTML reverse-lookup keys live in assets/js/locales/en-index.js and load on demand.\n" +
    " * Registers itself into window.YL_LOCALES. Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "/* global module, require */\n" +
    "(function () {\n" +
    "  var LOCALE = " +
    JSON.stringify({ meta: enDoc.meta, phrases: eagerEnPhrases }, null, 2) +
    ";\n\n" +
    "  if (typeof window !== 'undefined') {\n" +
    "    window.YL_LOCALES = window.YL_LOCALES || {};\n" +
    "    var existing = window.YL_LOCALES['en'];\n" +
    "    LOCALE._hasEager = true;\n" +
    "    LOCALE._isPartialEager = true;\n" +
    "    LOCALE._keyHash = " +
    JSON.stringify(localeKeyHash) +
    ";\n" +
    "    LOCALE._eagerPhrases = Object.assign({}, LOCALE.phrases);\n" +
    "    if (existing && existing._indexPhrases) {\n" +
    "      LOCALE.phrases = Object.assign({}, LOCALE.phrases, existing._indexPhrases);\n" +
    "      LOCALE._indexPhrases = existing._indexPhrases;\n" +
    "      if (existing._indexKeyHash) LOCALE._indexKeyHash = existing._indexKeyHash;\n" +
    "      LOCALE._hasFullIndex = true;\n" +
    "    }\n" +
    "    window.YL_LOCALES['en'] = LOCALE;\n" +
    "  }\n\n" +
    "  if (typeof module !== 'undefined' && module.exports) {\n" +
    "    var fullPhrases = Object.assign({}, LOCALE.phrases);\n" +
    "    try {\n" +
    "      var idx = require('./en-index.js');\n" +
    "      if (idx && idx.phrases) Object.assign(fullPhrases, idx.phrases);\n" +
    "    } catch {\n" +
    "      // Fall back to eager phrases if en-index.js is unavailable.\n" +
    "    }\n" +
    "    module.exports = {\n" +
    "      meta: LOCALE.meta,\n" +
    "      phrases: fullPhrases,\n" +
    "      _eagerPhrases: LOCALE.phrases,\n" +
    "      _keyHash: " +
    JSON.stringify(localeKeyHash) +
    ",\n" +
    "      _hasFullIndex: true\n" +
    "    };\n" +
    "  }\n" +
    "})();\n";
  writeFile("assets/js/locales/en.js", enLocaleJs);

  const enIndexJs =
    "/**\n" +
    " * @fileoverview Auto-generated en static HTML reverse-lookup index (lazy subset of assets/data/locales/en.json).\n" +
    " * Loaded on demand by assets/js/translator.js before non-English translation.\n" +
    " * Merges into window.YL_LOCALES.en. Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n" +
    "/* global module */\n" +
    "(function () {\n" +
    "  var PHRASES = " +
    JSON.stringify(indexEnPhrases, null, 2) +
    ";\n\n" +
    "  if (typeof window !== 'undefined') {\n" +
    "    window.YL_LOCALES = window.YL_LOCALES || {};\n" +
    "    window.YL_LOCALES['en'] = window.YL_LOCALES['en'] || {\n" +
    "      meta: " +
    JSON.stringify(enDoc.meta) +
    ",\n" +
    "      phrases: {}\n" +
    "    };\n" +
    "    window.YL_LOCALES['en']._indexPhrases = PHRASES;\n" +
    "    window.YL_LOCALES['en']._indexKeyHash = " +
    JSON.stringify(localeKeyHash) +
    ";\n" +
    "    if (window.YL_LOCALES['en']._hasEager) {\n" +
    "      var target = window.YL_LOCALES['en'].phrases;\n" +
    "      for (var k in PHRASES) {\n" +
    "        if (\n" +
    "          Object.prototype.hasOwnProperty.call(PHRASES, k) &&\n" +
    "          !Object.prototype.hasOwnProperty.call(target, k)\n" +
    "        ) {\n" +
    "          target[k] = PHRASES[k];\n" +
    "        }\n" +
    "      }\n" +
    "      window.YL_LOCALES['en']._hasFullIndex = true;\n" +
    "    }\n" +
    "  }\n\n" +
    "  if (typeof module !== 'undefined' && module.exports) {\n" +
    "    module.exports = { phrases: PHRASES, _keyHash: " +
    JSON.stringify(localeKeyHash) +
    " };\n" +
    "  }\n" +
    "})();\n";
  writeFile("assets/js/locales/en-index.js", enIndexJs);

  SUPPORTED_LOCALES.forEach(function (code) {
    if (code === "en") return;
    const doc = LOCALES[code];
    const values = orderedLocaleKeys.map(function (k) {
      return doc.phrases[k];
    });
    const localeJs =
      "/**\n" +
      " * @fileoverview Auto-generated " +
      code +
      " dictionary (value-array encoded). Wrap of assets/data/locales/" +
      code +
      ".json.\n" +
      " * Loaded on demand by assets/js/translator.js; hydrates against the combined\n" +
      " * key order of en.js + en-index.js into window.YL_LOCALES. Do not hand-edit this file.\n" +
      " * @const {!Object}\n" +
      " */\n" +
      "/* global module, require */\n" +
      "(function () {\n" +
      "  var META = " +
      JSON.stringify(doc.meta, null, 2) +
      ";\n" +
      "  var VALUES = " +
      JSON.stringify(values, null, 2) +
      ";\n" +
      "  var KEY_HASH = " +
      JSON.stringify(localeKeyHash) +
      ";\n\n" +
      "  function hydrate(keys, keyHash) {\n" +
      "    if (!Array.isArray(keys) || keys.length !== VALUES.length) return null;\n" +
      "    if (keyHash && keyHash !== KEY_HASH) return null;\n" +
      "    var phrases = {};\n" +
      "    for (var i = 0; i < keys.length; i++) {\n" +
      "      phrases[keys[i]] = VALUES[i];\n" +
      "    }\n" +
      "    return { meta: META, phrases: phrases, _keyHash: KEY_HASH };\n" +
      "  }\n\n" +
      "  if (typeof window !== 'undefined') {\n" +
      "    window.YL_LOCALES = window.YL_LOCALES || {};\n" +
      "    var en = window.YL_LOCALES['en'];\n" +
      "    var hydrated =\n" +
      "      en && en._hasFullIndex && en.phrases && (!en._keyHash || en._keyHash === KEY_HASH)\n" +
      "        ? hydrate(Object.keys(en.phrases), en._keyHash)\n" +
      "        : null;\n" +
      "    if (hydrated) {\n" +
      "      window.YL_LOCALES[" +
      JSON.stringify(code) +
      "] = hydrated;\n" +
      "    } else {\n" +
      "      window.YL_LOCALES[" +
      JSON.stringify(code) +
      "] = { meta: META, values: VALUES, _keyHash: KEY_HASH, _hydrate: hydrate };\n" +
      "    }\n" +
      "  }\n\n" +
      "  if (typeof module !== 'undefined' && module.exports) {\n" +
      "    var enDoc = require('./en.js');\n" +
      "    var enIndexDoc = require('./en-index.js');\n" +
      "    var keys = Object.keys((enDoc && enDoc._eagerPhrases) || (enDoc && enDoc.phrases) || {});\n" +
      "    if (enIndexDoc && enIndexDoc.phrases) {\n" +
      "      var seen = Object.create(null);\n" +
      "      for (var i = 0; i < keys.length; i++) seen[keys[i]] = true;\n" +
      "      var idxKeys = Object.keys(enIndexDoc.phrases);\n" +
      "      for (var j = 0; j < idxKeys.length; j++) {\n" +
      "        if (!seen[idxKeys[j]]) keys.push(idxKeys[j]);\n" +
      "      }\n" +
      "    }\n" +
      "    module.exports = hydrate(keys, enDoc && enDoc._keyHash) || { meta: META, phrases: {}, _keyHash: KEY_HASH };\n" +
      "  }\n" +
      "})();\n";
    writeFile("assets/js/locales/" + code + ".js", localeJs);
  });

  /* ---------- assets/js/search-data.js (Global Search Index) ---------- */
  /* ==== BEGIN search-enrichment merge ==== */
  const SEARCH_ENRICHMENT = readSearchEnrichment(SEARCH_ENRICHMENT_PATH);
  /* ==== END search-enrichment merge ==== */
  const searchDataJs = emitSearchDataBundle({
    catalog: CATALOG,
    content: CONTENT,
    journal: JOURNAL,
    journalPublished: journalPublished,
    searchEnrichment: SEARCH_ENRICHMENT,
    categoryLabel: CATEGORY_LABEL,
    productsById: PRODUCTS_BY_ID
  });
  writeFile("assets/js/search-data.js", searchDataJs);

  /* ---------- 2) Bundle referential integrity check ----------
   Every bundle in products.json's `bundles` array (each its own single
   cart line item, id "bundle-<id>", at a computed discounted price --
   simpler and less error-prone at checkout than trying to add multiple
   separate items with a cart-level percent-off) must reference real
   product IDs. Fail the build loudly here rather than let a typo'd
   productId silently produce a broken/undiscounted bundle at checkout. */
  BUNDLES.forEach(function (b) {
    if (!bundlePricing(b)) {
      throw new Error(
        'Bundle "' +
          b.id +
          "\" references a productId that doesn't exist in products-data.js -- fix before building."
      );
    }
  });

  /* ---------- 3) shop.html ItemList JSON-LD ----------
     Since 2026-09-01 every products/<id>.html page is a real, indexable,
     self-canonical PDP carrying its own Product or ProductGroup, Offer,
     AggregateRating, and Review JSON-LD (see renderProductPdpHtml). Per
     Google Search Central structured data policies, Product/Review markup
     belongs on single-product pages rather than category listings, and
     structured data must not mark up content hidden from the visible DOM.
     shop.html therefore emits a lightweight ordered ItemList of URL-only
     ListItem entries (position, url, name) pointing at each canonical PDP. */
  const itemListElement = PRODUCTS.map(function (p, i) {
    return {
      "@type": "ListItem",
      position: i + 1,
      url: DOMAIN + "/products/" + p.id + ".html",
      name: p.name
    };
  });
  const shopJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Y'allternative Living | Full Shop Catalog",
    itemListElement: itemListElement
  };
  let shopHtml = readText("shop.html", "shop page");

  /* ---------- gift card amount options ----------
   The gift card button's data-item-custom1-options attribute used to
   enumerate every dollar value from $10 to $500 -- 491 options, a 10 KB
   attribute in the HTML of every visitor's shop page (Medium finding in the
   audit's SEO section). Only the presets the catalogue actually declares are
   emitted now. The custom-amount path does not need them: gift-card.js
   builds the label itself ("Preset $" + clamped amount, see
   assets/js/gift-card.js:156,190) and workers/checkout.js re-derives the
   charge from that label alone via resolveGiftCardAmountCents(), which
   refuses anything outside $10-$500 rather than clamping it. The labels live in products.json's variants so
   the published catalogue, the button and the Worker's parser all agree --
   they used to read "$200", which the Worker's /^Preset \$(\d+)$/ does not
   match, so it fell back to the $10 floor. */
  const giftCardProduct = PRODUCTS_BY_ID["yallternative-gift-card"];
  const giftCardOptions =
    giftCardProduct && giftCardProduct.variants && Array.isArray(giftCardProduct.variants.options)
      ? giftCardProduct.variants.options
      : [];
  if (giftCardOptions.length) {
    giftCardOptions.forEach(function (o) {
      if (!cmsRules.GIFT_CARD_OPTION_LABEL_RE.test(String(o.label))) {
        console.error(
          "\n[build] Gift card variant label '" +
            o.label +
            "' does not match the checkout protocol.\n" +
            '        workers/checkout.js parses these as "Preset $NN" and falls back to the\n' +
            "        $10 minimum for anything else -- a $200 card would be charged $10.\n" +
            "        Fix the label in assets/data/products.json (or /admin) and rebuild.\n"
        );
        process.exit(1);
      }
    });
    const giftCardOptionsStr = giftCardOptions
      .map(function (o) {
        const delta = Number.isFinite(Number(o.priceDelta)) ? Number(o.priceDelta) : 0;
        return (
          escapeHtml(o.label) + "[" + (delta < 0 ? "-" : "+") + Math.abs(delta).toFixed(2) + "]"
        );
      })
      .join("|");
    const optionsPlaceholderRe = /data-item-custom1-options="Preset \$10\[\+0\.00\][^"]*"/;
    if (optionsPlaceholderRe.test(shopHtml)) {
      shopHtml = shopHtml.replace(optionsPlaceholderRe, function () {
        return 'data-item-custom1-options="' + giftCardOptionsStr + '"';
      });
    }
  }

  const NUMBER_WORDS = [
    "Zero",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
    "Twenty"
  ];
  const productCount = CATALOG.products.filter(function (p) {
    return p.image && p.image.indexOf("placeholder") === -1 && p.id !== "yallternative-gift-card";
  }).length;
  const productCountWord = NUMBER_WORDS[productCount] || String(productCount);

  shopHtml = shopHtml.replace(/Shop \d+ handmade goods/, function () {
    return "Shop " + productCount + " handmade goods";
  });
  shopHtml = shopHtml.replace(/\b\d+ handmade goods across/g, function () {
    return productCount + " handmade goods across";
  });

  const countMarkerRe = /(<!--YL:productCount-->)\d+(<!--\/YL:productCount-->)/;
  if (countMarkerRe.test(shopHtml)) {
    shopHtml = shopHtml.replace(countMarkerRe, function (m, open, close) {
      return open + productCount + close;
    });
  }

  const wordMarkerRe = /(<!--YL:productCountWord-->)[A-Za-z]+(<!--\/YL:productCountWord-->)/;
  if (wordMarkerRe.test(shopHtml)) {
    shopHtml = shopHtml.replace(wordMarkerRe, function (m, open, close) {
      return open + productCountWord + close;
    });
  }

  const shopBlockRe =
    /<script type="application\/ld\+json">\n?\{\s*"@context":\s*"https:\/\/schema\.org",\s*"@type":\s*"ItemList"[\s\S]*?\n?<\/script>/;
  if (!shopBlockRe.test(shopHtml)) {
    throw new Error(
      "Could not find the ItemList JSON-LD block in shop.html -- aborting so nothing gets corrupted. Check the block still starts with @type: ItemList."
    );
  }
  const newBlock = jsonLdScriptBlock(shopJsonLd, "", { compact: true });
  shopHtml = shopHtml.replace(shopBlockRe, function () {
    return newBlock;
  });

  /* Only the questions the shop page actually SHOWS (the first five, below):
     FAQ rich-result rules want the marked-up Q&A visible on the page, and
     faq.html carries the full FAQPage for the rest. */
  const shopFaqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.slice(0, 5).map(function (item) {
      return {
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: markdownToPlainText(item.answer)
        }
      };
    })
  };
  const faqLdBlockRe =
    /<script type="application\/ld\+json">\n\{\n\s*"@context": "https:\/\/schema\.org",\n\s*"@type": "FAQPage"[\s\S]*?\n<\/script>/;
  let newFaqLdBlock = jsonLdScriptBlock(shopFaqLd, "");

  if (faqLdBlockRe.test(shopHtml)) {
    shopHtml = shopHtml.replace(faqLdBlockRe, function () {
      return newFaqLdBlock;
    });
  } else {
    shopHtml = shopHtml.replace("</head>", function () {
      return "\n  " + newFaqLdBlock + "\n</head>";
    });
  }

  const shopFaqMarkerRe = /(<!-- SHOP_FAQ:START -->)[\s\S]*?(<!-- SHOP_FAQ:END -->)/;
  if (!shopFaqMarkerRe.test(shopHtml)) {
    throw new Error(
      "Could not find SHOP_FAQ:START/SHOP_FAQ:END markers in shop.html -- aborting so nothing gets corrupted."
    );
  }
  const topFaq = FAQ.slice(0, 5);
  const shopFaqAccordionHtml =
    '      <div class="faq-accordion">\n' +
    topFaq
      .map(function (item) {
        const escQuestion = escapeHtml(item.question);
        const renderedAnswer = renderFaqAnswerHtml(item.answer);
        return (
          '        <details class="faq-accordion-item">\n' +
          '          <summary class="faq-accordion-summary">' +
          escQuestion +
          "</summary>\n" +
          '          <div class="faq-accordion-content">\n' +
          "            " +
          renderedAnswer +
          "\n" +
          "          </div>\n" +
          "        </details>"
        );
      })
      .join("\n") +
    "\n      </div>";

  shopHtml = shopHtml.replace(shopFaqMarkerRe, function (m, start, end) {
    return start + "\n" + shopFaqAccordionHtml + "\n      " + end;
  });

  writeFile("shop.html", shopHtml);

  /* ---------- 4) faq.html FAQ (JSON-LD + visible prose) ----------
   The site's ONE FAQ. assets/data/products.json's "faq" array is the only place
   to add/edit/reorder a question -- this generates both the FAQPage
   JSON-LD and the visible Q&A prose in faq.html's .contact-faq block from
   it, so the two can never drift out of sync with each other again. */
  let faqHtml = readText("faq.html", "FAQ page");

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(function (item) {
      return {
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: markdownToPlainText(item.answer)
        }
      };
    })
  };
  if (!faqLdBlockRe.test(faqHtml)) {
    throw new Error(
      "Could not find the FAQPage JSON-LD block in faq.html -- aborting so nothing gets corrupted. Check the block still starts with @type: FAQPage."
    );
  }
  newFaqLdBlock = jsonLdScriptBlock(faqJsonLd, "");
  faqHtml = faqHtml.replace(faqLdBlockRe, function () {
    return newFaqLdBlock;
  });

  const faqVisibleHtml = FAQ.map(function (item, i) {
    let renderedAnswer = renderFaqAnswerHtml(item.answer);
    if (SITE_CONFIG.enableWholesale === false) {
      renderedAnswer = renderedAnswer.replace(
        /\bhref=(["'])\/?wholesale\.html(?:\1)/gi,
        'href="contact.html?topic=custom"'
      );
    }
    const category = (item.category && String(item.category).trim()) || "General";
    /* id="faq-N" is the anchor the search index links to (faq.html#faq-N,
       see the searchFaq entries above); without it every FAQ search result
       landed at the top of the page. */
    const block =
      '        <div class="reveal" id="faq-' +
      i +
      '" data-faq-category="' +
      escapeHtml(category) +
      '">\n' +
      "          <h2>" +
      escapeHtml(item.question) +
      "</h2>\n" +
      "          " +
      renderedAnswer +
      "\n" +
      "        </div>";
    return i < FAQ.length - 1 ? block + '\n        <hr class="rule">\n' : block;
  }).join("\n");
  const faqMarkerRe = /(<!-- FAQ:START[\s\S]*?-->)[\s\S]*?(<!-- FAQ:END -->)/;
  if (!faqMarkerRe.test(faqHtml)) {
    throw new Error(
      "Could not find the FAQ:START/FAQ:END markers in faq.html's .contact-faq block -- aborting so nothing gets corrupted."
    );
  }
  faqHtml = faqHtml.replace(faqMarkerRe, function (m, start, end) {
    return start + "\n" + faqVisibleHtml + "\n        " + end;
  });

  /* Progressive-enhancement filter toolbar above FAQ:START. Ships hidden so
     visitors without JavaScript see all 24 Q&A blocks and the collapsed
     nav.page-index without dead controls; main.js unhides it on init. */
  const faqFiltersRe = /(<!-- FAQ_FILTERS:START -->)[\s\S]*?(<!-- FAQ_FILTERS:END -->)/;
  if (!faqFiltersRe.test(faqHtml)) {
    throw new Error(
      "Could not find the FAQ_FILTERS:START/FAQ_FILTERS:END markers in faq.html -- aborting so the filter toolbar is not silently dropped."
    );
  }
  const faqCategories = [];
  FAQ.forEach(function (item) {
    const cat = item.category && String(item.category).trim();
    if (cat && faqCategories.indexOf(cat) === -1) {
      faqCategories.push(cat);
    }
  });
  const faqCategoryKeyMap = {
    "Shipping & Markets": "faq.catShippingMarkets",
    "Returns & Orders": "faq.catReturnsOrders",
    "Payments & Gift Cards": "faq.catPaymentsGiftCards",
    "Products & Ingredients": "faq.catProductsIngredients"
  };
  const faqFilterPillsHtml = [
    '          <button type="button" class="filter-pill active" data-faq-filter="all" aria-pressed="true" data-i18n="shop.all">All</button>'
  ]
    .concat(
      faqCategories.map(function (cat) {
        const escCat = escapeHtml(cat);
        const catKey = faqCategoryKeyMap[cat];
        const i18nAttr = catKey ? ' data-i18n="' + catKey + '"' : "";
        return (
          '          <button type="button" class="filter-pill" data-faq-filter="' +
          escCat +
          '" aria-pressed="false"' +
          i18nAttr +
          ">" +
          escCat +
          "</button>"
        );
      })
    )
    .join("\n");
  const faqCountTpl = FAQ.length === 1 ? "tpl.faqShowingOne" : "tpl.faqShowing";
  const faqCountLabel =
    "Showing " + FAQ.length + " of " + FAQ.length + (FAQ.length === 1 ? " question" : " questions");
  const faqFiltersHtml =
    '      <div class="faq-filters" id="faqFilters" hidden>\n' +
    '        <div class="faq-filter-search">\n' +
    '          <label class="sr-only" for="faqSearchInput" data-i18n="faq.searchLabel">Search frequently asked questions</label>\n' +
    '          <input type="search" id="faqSearchInput" name="faq-search" class="faq-search-input" placeholder="Search questions (e.g., shipping, returns, almond, gift card)…" data-i18n-placeholder="faq.searchPlaceholder" autocomplete="off">\n' +
    "        </div>\n" +
    '        <div class="filter-row faq-filter-pills" role="group" aria-label="Filter questions by topic" data-i18n-aria-label="faq.filterByTopic">\n' +
    faqFilterPillsHtml +
    "\n        </div>\n" +
    '        <p class="faq-filter-count" id="faqFilterCount" aria-live="polite" aria-atomic="true" data-i18n-tpl="' +
    faqCountTpl +
    '" data-i18n-vars="' +
    i18nVarsAttr({ visible: FAQ.length, total: FAQ.length }) +
    '">' +
    faqCountLabel +
    "</p>\n" +
    '        <div class="faq-empty" id="faqEmptyState" hidden>\n' +
    '          <p data-i18n="faq.noMatch">No questions match your filter.</p>\n' +
    '          <div class="faq-empty-actions">\n' +
    '            <button type="button" class="btn btn-outline" id="faqResetBtn" data-i18n="faq.showAll">Show all questions</button>\n' +
    '            <a class="btn btn-primary" href="contact.html" data-i18n="faq.contactUs">Get in Touch</a>\n' +
    "          </div>\n" +
    "        </div>\n" +
    "      </div>";
  faqHtml = faqHtml.replace(faqFiltersRe, function (m, start, end) {
    return start + "\n" + faqFiltersHtml + "\n      " + end;
  });

  /* The question index under the hero: the same questions, in the same
     order, linking to the same faq-N ids the search index uses. */
  const faqIndexRe = /(<!-- FAQ_INDEX:START -->)[\s\S]*?(<!-- FAQ_INDEX:END -->)/;
  if (!faqIndexRe.test(faqHtml)) {
    throw new Error(
      "Could not find the FAQ_INDEX:START/FAQ_INDEX:END markers in faq.html -- aborting so the question index is not silently dropped."
    );
  }
  const faqIndexHtml = renderPageIndexHtml(
    FAQ.map(function (item, i) {
      return { id: "faq-" + i, html: escapeHtml(item.question) };
    }),
    { collapsible: true, indent: "      " }
  );
  faqHtml = faqHtml.replace(faqIndexRe, function (m, start, end) {
    return start + "\n      " + faqIndexHtml + "\n      " + end;
  });

  writeFile("faq.html", faqHtml);

  /* ---------- Event structured data (events.html) ----------
   These five helpers are a deliberate, line-for-line mirror of the ones in
   assets/js/main.js (getEventStreetAddress / getEasternOffsetForDate /
   buildEventDateTimeISO / buildEventJsonLdLocation / buildEventJsonLd).
   main.js has injected this markup at runtime for a while, which is exactly
   the problem the 2026-09-02 live audit found in M-4: events.html shipped
   LocalBusiness + BreadcrumbList and nothing else, so a crawler that does not
   execute JavaScript saw no Event at all for a fully-specified upcoming
   market -- free local/rich-result distribution for a business whose in-person
   markets are a primary sales channel.

   It is emitted ONCE, into a tag carrying main.js's own id, so main.js
   updates it in place rather than appending a duplicate. scripts/main.test.js
   asserts the two produce byte-identical JSON for the real events.json, so
   this copy cannot drift from the runtime one without failing the build.

   Why a copy and not a require(): main.js is a browser IIFE that needs a full
   DOM mock before Node will even load it (see the top of scripts/main.test.js);
    pulling that into the build to reach two pure functions would be a far
    bigger liability than a mirrored pair the test pins together. */
  function getEventStreetAddress(ev) {
    if (ev && ev.address) return String(ev.address).trim();
    if (!ev || !ev.note || !ev.zip) return "";
    const note = String(ev.note);
    if (!/^\d/.test(note.trim())) return "";
    if (note.indexOf(ev.zip) === -1) return "";
    const match = note.match(/^([^.]+?\b\d{5}\b)/);
    if (!match) return "";
    const full = match[1].trim();
    const commaIdx = full.indexOf(",");
    return commaIdx > 0 ? full.slice(0, commaIdx).trim() : full;
  }

  function buildEventDateTimeISO(dateStr) {
    if (!dateStr) return null;
    const str = String(dateStr);
    const datePart = str.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
    const timeMatch = /T(\d{2}:\d{2}:\d{2})/.exec(str);
    if (!timeMatch) return { iso: datePart, hasTime: false };
    const parts = datePart.split("-").map(Number);
    const noonUtc = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12));
    const offset = getEasternOffsetForDate(noonUtc);
    return { iso: datePart + "T" + timeMatch[1] + (offset || ""), hasTime: true };
  }

  function buildEventJsonLdLocation(ev) {
    const address = { "@type": "PostalAddress", addressCountry: "US" };
    const loc = ev && ev.location ? String(ev.location) : "";
    const locParts = loc.split(",");
    const city = locParts[0] ? locParts[0].trim() : "";
    const region = locParts[1] ? locParts[1].trim() : "";
    if (city) address.addressLocality = city;
    if (region) address.addressRegion = region;
    if (ev && ev.zip) address.postalCode = ev.zip;
    const street = getEventStreetAddress(ev);
    if (street) address.streetAddress = street;
    const place = { "@type": "Place" };
    if (ev && typeof ev.venue === "string" && ev.venue.trim()) {
      place.name = ev.venue.trim();
    }
    place.address = address;
    return place;
  }

  function buildEventJsonLd(ev) {
    if (!ev || !ev.name) return null;
    const start = buildEventDateTimeISO(ev.date);
    if (!start) return null;
    const isWorkshop = ev.kind === "workshop";
    const ld = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: isWorkshop ? String(ev.name) : "Y'allternative Living at " + ev.name,
      startDate: start.iso,
      eventStatus: "https://schema.org/EventScheduled",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      location: buildEventJsonLdLocation(ev)
    };
    if (ev.endDate) {
      const end = buildEventDateTimeISO(ev.endDate);
      if (end) ld.endDate = end.iso;
    }
    if (typeof ev.note === "string" && ev.note.trim()) {
      ld.description = ev.note.trim();
    }
    const rawImg = typeof ev.image === "string" ? ev.image.trim() : "";
    ld.image = /^https:\/\//i.test(rawImg)
      ? rawImg
      : rawImg
        ? "https://yallternativeliving.com/" + rawImg.replace(/^\/+/, "")
        : "https://yallternativeliving.com/assets/img/og-image.jpg";
    ld.performer = {
      "@type": "PerformingGroup",
      name: "Y'allternative Living",
      url: "https://yallternativeliving.com"
    };
    /* A workshop is the shop's OWN ticketed night, not a market it vends at,
       so the two omissions above do not apply to it: it has an organizer
       (this shop), and an offer when tickets are on sale -- here on the site
       or through an outside https link. */
    if (isWorkshop) {
      ld.organizer = {
        "@type": "Organization",
        name: "Y'allternative Living",
        url: "https://yallternativeliving.com"
      };
      const price = Number(ev.price);
      const outside = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
      const ticketHref = /^https:\/\//i.test(outside)
        ? outside
        : ev.ticketId && ev.id
          ? "https://yallternativeliving.com/events.html#" + encodeURIComponent(ev.id)
          : "";
      if (price > 0 && ticketHref) {
        ld.offers = {
          "@type": "Offer",
          price: price.toFixed(2),
          priceCurrency: "USD",
          url: ticketHref
        };
        const availability = workshopOfferAvailability(ev);
        if (availability) ld.offers.availability = availability;
      }
    }
    return ld;
  }

  function buildEventsJsonLd(events) {
    return (Array.isArray(events) ? events : []).map(buildEventJsonLd).filter(function (ld) {
      return !!ld;
    });
  }

  /* ---------- 4b) events.html Past Events Pre-population ---------- */
  let eventsHtml = readText("events.html", "events page");
  const eventsJson = mergeWorkshopsIntoUpcoming(readJson("assets/data/events.json"));

  const rawUpcoming = eventsJson.upcoming || [];
  const rawPast = eventsJson.past || [];
  const buildTodayStr = todayStr;

  const upcoming = [];
  const past = [];

  rawUpcoming.forEach(function (ev) {
    const evCutoff = ev.endDate || ev.date;
    if (evCutoff && evCutoff < buildTodayStr) {
      past.push(ev);
    } else {
      upcoming.push(ev);
    }
  });

  rawPast.forEach(function (ev) {
    past.push(ev);
  });

  const sortedPast = past.slice().sort(function (a, b) {
    const dateA = a.date || "1970-01-01";
    const dateB = b.date || "1970-01-01";
    return new Date(dateB) - new Date(dateA);
  });

  const displayPast = sortedPast.slice(0, 3);

  let pastEventsHtml = "";
  if (displayPast.length) {
    pastEventsHtml =
      '        <div class="events-carousel-inner">\n' +
      displayPast
        .map(function (ev, index) {
          const activeClass = index === 0 ? "active" : "";
          return (
            '          <div class="card event-card ' +
            activeClass +
            '" role="group" aria-roledescription="slide" aria-label="' +
            (index + 1) +
            " of " +
            displayPast.length +
            '">\n' +
            renderEventCardBodyHtml(ev, {
              indent: "            ",
              trimPastInvitation: true
            }) +
            "          </div>"
          );
        })
        .join("\n") +
      '\n        </div>\n        <div class="carousel-status sr-only" aria-live="polite" aria-atomic="true"></div>';
  } else {
    pastEventsHtml =
      '        <p class="muted center">No past pop-ups logged yet. Check back soon.</p>';
  }

  const pastEventsRe = /(<!-- PAST_EVENTS:START -->)[\s\S]*?(<!-- PAST_EVENTS:END -->)/;
  if (!pastEventsRe.test(eventsHtml)) {
    throw new Error("Could not find PAST_EVENTS:START/PAST_EVENTS:END markers in events.html");
  }
  eventsHtml = eventsHtml.replace(pastEventsRe, function (m, start, end) {
    return start + "\n" + pastEventsHtml + "\n        " + end;
  });

  /* Upcoming events, sorted the same way main.js sorts them before calling
     injectEventJsonLd, so the static tag and the runtime rewrite agree. The
     CMS switch (site.enableEventJsonLd) gates both; when it is off, or when
     nothing is upcoming, the markers are emitted empty rather than wrapping
     an empty <script>, which would be worse structured data than none. */
  const eventJsonLdRe = /(<!-- EVENT_JSONLD:START -->)[\s\S]*?(<!-- EVENT_JSONLD:END -->)/;
  if (!eventJsonLdRe.test(eventsHtml)) {
    throw new Error(
      "Could not find EVENT_JSONLD:START/EVENT_JSONLD:END markers in events.html -- " +
        "refusing to silently ship the page with no Event structured data."
    );
  }
  const sortedUpcomingForLd = upcoming
    .map(function (ev) {
      return { ev: ev, t: new Date(ev.date).getTime() };
    })
    .sort(function (a, b) {
      return a.t - b.t;
    })
    .map(function (x) {
      return x.ev;
    });

  const upcomingMarkets = sortedUpcomingForLd.filter(function (ev) {
    return !(ev && ev.kind === "workshop");
  });
  let upcomingEventsHtml = "";
  if (upcomingMarkets.length) {
    upcomingEventsHtml = upcomingMarkets
      .map(function (ev) {
        const idAttr = ev.id ? ' id="' + escapeHtml(ev.id) + '"' : "";
        const pickupParam = encodeURIComponent(ev.id || ev.name || "Pop-up Market");
        const actionsHtml =
          '            <div class="event-actions-row">\n' +
          '              <div class="event-cta-main">\n' +
          '                <a class="btn btn-primary btn-sm btn-block" href="shop.html?pickup_market=' +
          pickupParam +
          '#shop-catalog">Reserve / Pick Up at This Booth</a>\n' +
          "              </div>\n" +
          "            </div>\n";
        return (
          '        <article class="card event-card"' +
          idAttr +
          ">\n" +
          renderEventCardBodyHtml(ev, {
            indent: "          ",
            defaultCategory: "Pop-Up Market",
            actionsHtml: actionsHtml
          }) +
          "        </article>"
        );
      })
      .join("\n");
  }
  const upcomingEventsRe = /(<!-- UPCOMING_EVENTS:START -->)[\s\S]*?(<!-- UPCOMING_EVENTS:END -->)/;
  if (upcomingEventsRe.test(eventsHtml)) {
    eventsHtml = eventsHtml.replace(upcomingEventsRe, function (m, start, end) {
      return (
        start + (upcomingEventsHtml ? "\n" + upcomingEventsHtml + "\n        " : "\n        ") + end
      );
    });
  }
  const eventLdObjects =
    SITE_CONFIG.enableEventJsonLd === false ? [] : buildEventsJsonLd(sortedUpcomingForLd);
  const eventLdBody = eventLdObjects.length
    ? '\n<script type="application/ld+json" id="yl-event-jsonld">\n' +
      // escapeJsonForScript, not just "</": a CMS title holding "<!--<script"
      // put the HTML parser in its escaped state and swallowed the rest of
      // events.html up to the next </script> (red team, 2026-10-08).
      escapeJsonForScript(
        JSON.stringify(eventLdObjects.length === 1 ? eventLdObjects[0] : eventLdObjects, null, 2)
      ) +
      "\n</" +
      "script>\n"
    : "";
  eventsHtml = eventsHtml.replace(eventJsonLdRe, function (m, start, end) {
    return start + eventLdBody + end;
  });

  writeFile("events.html", eventsHtml);

  // shop.html no longer contains a duplicated visible FAQ accordion (now links directly to faq.html)

  /* ---------- 4c) shop.html filter toolbar, pre-rendered ----------
   assets/js/main.js builds both pill rows from window.YL_PRODUCTS on load.
   Neither had its height reserved: #filterRow shipped completely empty (no
   min-height at all) and #concernFilterRow shipped empty behind a
   min-height:38px that is wrong for a row which actually renders 121px tall
   on desktop and mobile (78px on tablet). Everything below them jumped the
   moment main.js ran -- the largest single layout shift on the site (live
   audit 2026-09-02, L-8; the audit named the two elements that MOVED,
   #concernFilterWrap and .shop-sort, and reserving height on the wrapper
   alone does not fix it because #filterRow above them grows too).
   A taller magic number would only be right until someone adds a category or
   a concern, and both lists are static build-time data -- so paint the real
   pills and let main.js overwrite them with byte-identical markup. Nothing
   moves, and the filters are usable with JS off. */
  (function prerenderShopFilters() {
    const concerns = Array.isArray(CATALOG.concerns) ? CATALOG.concerns : [];
    const categories = Array.isArray(CATALOG.categories) ? CATALOG.categories : [];
    let shopHtmlForFilter;
    try {
      shopHtmlForFilter = readText("shop.html", "shop page");
    } catch (e) {
      return;
    }

    const rowRe = (id) => new RegExp('(<div id="' + id + '"[^>]*>)[\\s\\S]*?(</div>)');
    [
      ["filterRow", categories.length],
      ["concernFilterRow", concerns.length]
    ].forEach(function (pair) {
      if (!rowRe(pair[0]).test(shopHtmlForFilter)) {
        throw new Error(
          'Could not find <div id="' +
            pair[0] +
            '"> in shop.html -- refusing to ship the shop toolbar with an unreserved height.'
        );
      }
    });

    const categoryPills = categories.length
      ? '<button class="filter-pill active" type="button" data-filter="all" aria-pressed="true">All</button>' +
        categories
          .map(function (c) {
            return (
              '<button class="filter-pill" type="button" data-filter="' +
              escapeHtml(c.id) +
              '" aria-pressed="false">' +
              escapeHtml(c.label) +
              "</button>"
            );
          })
          .join("")
      : "";
    const concernPills = concerns.length
      ? '<button class="concern-pill active" type="button" data-concern="all" aria-pressed="true">All Vibes</button>' +
        concerns
          .map(function (c) {
            return (
              '<button class="concern-pill" type="button" data-concern="' +
              escapeHtml(c.id) +
              '" aria-pressed="false">' +
              (c.icon
                ? '<span class="concern-icon" aria-hidden="true">' + escapeHtml(c.icon) + "</span> "
                : "") +
              escapeHtml(c.name) +
              "</button>"
            );
          })
          .join("")
      : "";

    let updatedShop = shopHtmlForFilter.replace(rowRe("filterRow"), function (m, open, close) {
      return open + categoryPills + close;
    });
    updatedShop = updatedShop.replace(rowRe("concernFilterRow"), function (m, open, close) {
      return open + concernPills + close;
    });
    if (updatedShop !== shopHtmlForFilter) writeFile("shop.html", updatedShop);
  })();

  /* ---------- Page copy (index.html + about.html + contact.html + shop.html) ----------
   The homepage headline/intro, the About story, and page images are marker-delimited
   in those pages and filled in here from assets/data/content.json.
   If the key is an image, we resolve its AVIF/WebP responsive sources using the
   manifest generated by scripts/optimize-images.js. */
  const MANIFEST = IMAGE_MANIFEST;
  const CARD_IMAGE_SIZES = "(max-width: 980px) 50vw, 33vw";

  /* Shared interactive static product card markup builder used by both
     shop.html (#shopGrid) and index.html (#featuredGrid). Emits the full
     interactive cardHTML structure with CARD_IMAGE_SIZES and lazy data-image
     gallery slides so main.js can hydrate either grid in place without
     replacing .card-media nodes or fetching hidden rollover images. */
  function renderInteractiveStaticCardsHtml(products, opts) {
    const options = opts || {};
    const eagerCount = typeof options.eagerCount === "number" ? options.eagerCount : 3;
    const giftCardHref = options.giftCardHref || "#gift-cards";
    const LOW_STOCK_THRESHOLD = 5;
    const WISH_HEART_SVG =
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    const COMPARE_ICON_SVG =
      '<svg class="yl-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>';
    const TAG_LABELS = {
      vegan:
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10ZM2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>Vegan',
      unscented:
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2M9.6 4.6A2 2 0 1 1 11 8H2m10.6 11.4A2 2 0 1 0 14 16H2"/></svg>Unscented',
      "essential-oil-free":
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/></svg>EO-Free',
      "sensitive-safe":
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4"/></svg>Sensitive Safe',
      "cruelty-free":
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>Cruelty-Free',
      organic:
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 3.5 1 9.8a7 7 0 0 1-9 8.2ZM19 2c-2.26 4.33-5.27 7.14-8 10"/></svg>Organic',
      "locally-sourced":
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>Locally Sourced',
      "instant-delivery":
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>Instant delivery'
    };
    const volumeRules = (CATALOG.volumePricing || []).filter(function (r) {
      return r && r.enabled !== false;
    });
    const loyaltyCfg = normalizeLoyaltyConfig(SITE_CONFIG);
    const enableAlerts = SITE_CONFIG.enableRestockAlerts !== false;
    const enableIngredients = SITE_CONFIG.enableIngredientsModal !== false;

    function i18nVars(vars) {
      return escapeHtml(JSON.stringify(vars));
    }
    function cardHasPicker(p) {
      if (!p || p.id === "yallternative-gift-card") return false;
      if (p.comingSoon || isSoldOut(p)) return false;
      return !!(p.variants && Array.isArray(p.variants.options) && p.variants.options.length);
    }
    function cardDefaultOpt(p) {
      if (!cardHasPicker(p)) return null;
      for (let i = 0; i < p.variants.options.length; i++) {
        const o = p.variants.options[i];
        if (o && !o.soldOut) return o;
      }
      return null;
    }
    function lowestBuyable(p) {
      const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      const open = opts.filter(function (o) {
        return o && !o.soldOut;
      });
      const pool = open.length ? open : opts;
      if (!pool.length) return p.price;
      return Math.min(
        ...pool.map(function (o) {
          return p.price + (Number(o.priceDelta) || 0);
        })
      );
    }
    function pricePrefixFrom(p) {
      const low = lowestBuyable(p);
      return typeof low === "number" && low < p.price - 0.001 ? low : null;
    }
    function cardDisplayPrice(p) {
      const opt = cardDefaultOpt(p);
      if (opt) return p.price + (Number(opt.priceDelta) || 0);
      const from = pricePrefixFrom(p);
      return from === null ? p.price : from;
    }
    function priceFromHtml(amount) {
      const price = formatMoney(amount);
      return (
        '<span data-i18n-tpl="tpl.priceFrom" data-i18n-vars="' +
        i18nVars({ price: price }) +
        '">From ' +
        price +
        "</span>"
      );
    }
    function cardPriceHtml(p) {
      const opt = cardDefaultOpt(p);
      if (opt) {
        const vp = resolveVariantSalePricing(p.price, p.originalPrice, opt.priceDelta, !!p.sale);
        let html = '<span class="price">' + formatMoney(vp.price);
        if (vp.showStrike) {
          html += ' <s class="original-price">' + formatMoney(vp.originalPrice) + "</s>";
        }
        return html + "</span>";
      }
      if (p.id === "yallternative-gift-card") {
        return '<span class="price">' + priceFromHtml(p.price) + "</span>";
      }
      const from = pricePrefixFrom(p);
      let html =
        '<span class="price">' + (from === null ? formatMoney(p.price) : priceFromHtml(from));
      if (p.sale && typeof p.originalPrice === "number" && p.originalPrice > p.price) {
        html += ' <s class="original-price">' + formatMoney(p.originalPrice) + "</s>";
      }
      return html + "</span>";
    }
    function matchingVolumeRule(p, selectedLabel) {
      return getMatchingVolumeRule(p, volumeRules, selectedLabel);
    }
    function cardFlagHtml(p) {
      if (p.comingSoon) return '<span class="card-flag card-flag-soon">Coming Soon</span>';
      if (isSoldOut(p)) return '<span class="card-flag card-flag-sold-out">Sold out</span>';
      if (p.sale && p.sale.label) {
        return '<span class="card-flag card-flag-sale">' + escapeHtml(p.sale.label) + "</span>";
      }
      if (p.bestseller === true || (Array.isArray(p.tags) && p.tags.indexOf("bestseller") !== -1)) {
        return '<span class="card-flag card-flag-bestseller">Bestseller</span>';
      }
      return "";
    }
    function lowStockHtml(n) {
      return (
        '<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars="' +
        i18nVars({ count: n }) +
        '">Only ' +
        n +
        " left</span>"
      );
    }
    function stockBadgeHtml(p) {
      if (p.comingSoon) {
        return p.estimatedBatchDate && typeof p.estimatedBatchDate === "string"
          ? '<span class="stock-badge badge-batch-date">Batch: ' +
              escapeHtml(p.estimatedBatchDate) +
              "</span>"
          : "";
      }
      if (typeof p.stock !== "number" || isSoldOut(p)) return "";
      if (p.stockByOption === true) {
        const left = selectedStock(p);
        const inner =
          typeof left === "number" && left > 0 && left <= LOW_STOCK_THRESHOLD
            ? lowStockHtml(left)
            : "";
        return '<span class="card-size-stock">' + inner + "</span>";
      }
      if (p.stock <= LOW_STOCK_THRESHOLD) return lowStockHtml(p.stock);
      return "";
    }
    function ratingHtml(p) {
      if (!p.rating || !(p.rating.count >= 1)) return "";
      const full = fullStars(p.rating.value);
      const stars = starsHtml(p.rating.value);
      const reviewWord = p.rating.count === 1 ? "review" : "reviews";
      const valueText = p.rating.value.toFixed(1);
      const plural = p.rating.count === 1 ? "One" : "Other";
      const ratingVars = i18nVars({ value: valueText, count: p.rating.count });
      return (
        '<div class="card-rating">' +
        '<span data-stars="' +
        full +
        '" aria-hidden="true">' +
        stars +
        "</span>" +
        '<span class="card-rating-count" aria-hidden="true" data-i18n-tpl="tpl.cardRatingVisible' +
        plural +
        '" data-i18n-vars="' +
        ratingVars +
        '">' +
        valueText +
        " &middot; " +
        p.rating.count +
        " " +
        reviewWord +
        "</span>" +
        '<span class="sr-only" data-i18n-tpl="tpl.cardRatingSr' +
        plural +
        '" data-i18n-vars="' +
        ratingVars +
        '">Rated ' +
        valueText +
        " out of 5 stars, " +
        p.rating.count +
        " " +
        reviewWord +
        "</span>" +
        "</div>"
      );
    }
    function intensityBadgeHtml(p) {
      const intensity =
        (typeof p.intensity === "string" && p.intensity.trim()) ||
        (p.scentProfile &&
          typeof p.scentProfile.intensity === "string" &&
          p.scentProfile.intensity.trim()) ||
        "";
      if (!intensity) return "";
      return (
        '<span class="card-intensity-badge" data-intensity="' +
        escapeHtml(intensity) +
        '">Scent: ' +
        escapeHtml(intensity) +
        "</span>"
      );
    }
    function cardRatingRowHtml(p) {
      const rating = ratingHtml(p);
      const badge = intensityBadgeHtml(p);
      if (!rating && !badge) return "";
      return '<div class="card-rating-row">' + rating + badge + "</div>";
    }
    function tagPillsHtml(p) {
      const tags = (p.tags || []).filter(function (t) {
        return t !== "bestseller";
      });
      if (!tags.length) return "";
      return (
        '<div class="tag-pills">' +
        tags
          .map(function (t) {
            return '<span class="tag-pill">' + (TAG_LABELS[t] || escapeHtml(t)) + "</span>";
          })
          .join("") +
        "</div>"
      );
    }
    function ingredientsHtml(p) {
      if (!enableIngredients || !p.ingredients || !p.ingredients.length) return "";
      const label =
        (p.ingredientsLabel && p.ingredientsLabel.trim()) ||
        (p.category === "apparel" || p.category === "potions" ? "Materials" : "Ingredients");
      return (
        '<details class="card-ingredients" data-ingredients-for="' +
        escapeHtml(p.id) +
        '">' +
        "<summary>" +
        escapeHtml(label) +
        "</summary>" +
        "</details>"
      );
    }
    function variantSelectHtml(p) {
      if (!cardHasPicker(p)) return "";
      const basePrice = typeof p.price === "number" ? p.price : 0;
      const options = renderVariantPillOptionsHtml(p.variants.options, {
        radioName: "variant-" + p.id,
        basePrice: basePrice,
        showPriceSuffix: typeof p.price === "number",
        disableSoldOut: true,
        selectFirstAvailable: true,
        inputClass: "variant-pill-input",
        indent: ""
      });
      return (
        '<fieldset class="variant-pill-group pdp-variant-group" data-base-price="' +
        p.price +
        '" data-product-id="' +
        escapeHtml(p.id) +
        '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
        i18nVars({ variant: p.variants.name, product: p.name }) +
        '" aria-label="' +
        escapeHtml(p.variants.name) +
        " for " +
        escapeHtml(p.name) +
        '">' +
        '<legend class="variant-select-label">' +
        escapeHtml(p.variants.name) +
        "</legend>" +
        options +
        "</fieldset>"
      );
    }
    function cardAddToCartHtml(p) {
      if (p.id === "yallternative-gift-card") {
        return (
          '<a href="' +
          escapeHtml(giftCardHref) +
          '" class="btn btn-outline btn-sm">Configure Card</a>'
        );
      }
      const options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      const availableOptions = options.filter(function (o) {
        return !o.soldOut;
      });
      if (p.comingSoon) {
        if (enableAlerts) {
          return (
            '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
            escapeHtml(p.id) +
            '" aria-expanded="false">Notify Me When in Stock</button>'
          );
        }
        return '<button type="button" class="btn btn-outline btn-sm" disabled aria-disabled="true">Coming Soon</button>';
      }
      if (isSoldOut(p)) {
        if (enableAlerts) {
          return (
            '<button type="button" class="btn btn-ghost btn-sm yl-notify-toggle" data-notify-for="' +
            escapeHtml(p.id) +
            '" aria-expanded="false">Notify Me When in Stock</button>'
          );
        }
        return '<button type="button" class="btn btn-outline btn-sm" disabled aria-disabled="true">Sold Out</button>';
      }
      let variantAttrs = "";
      if (availableOptions.length) {
        const optionsStr = availableOptions
          .map(function (o) {
            const delta = o.priceDelta || 0;
            const sign = delta < 0 ? "-" : "+";
            return escapeHtml(o.label) + "[" + sign + Math.abs(delta).toFixed(2) + "]";
          })
          .join("|");
        variantAttrs =
          ' data-item-custom1-name="' +
          escapeHtml(p.variants.name) +
          '" data-item-custom1-options="' +
          optionsStr +
          '" data-item-custom1-value="' +
          escapeHtml(availableOptions[0].label) +
          '"';
      }
      const capLeft = selectedStock(p);
      const stockAttrs =
        typeof capLeft === "number" && capLeft > 0
          ? ' data-item-max-quantity="' + capLeft + '"'
          : "";
      return (
        '<button type="button" class="btn btn-primary btn-sm yl-add-item"' +
        ' data-item-id="' +
        escapeHtml(p.id) +
        '" data-item-name="' +
        escapeHtml(p.name) +
        '" data-item-price="' +
        p.price.toFixed(2) +
        '" data-item-description="' +
        escapeHtml(p.blurb || "") +
        '" data-item-image="' +
        escapeHtml(p.image || "") +
        '" data-item-categories="' +
        escapeHtml(p.category || "") +
        '"' +
        variantAttrs +
        stockAttrs +
        ">Add to Cart</button>"
      );
    }
    function cardGalleryStaticHtml(p, idx) {
      const isLcp = eagerCount > 0 && idx === 0;
      const isEager = idx < eagerCount;
      const mediaHtml = pictureFromManifest(p.image, MANIFEST, {
        alt: (p.imageAlt && String(p.imageAlt).trim()) || p.name,
        width: 600,
        height: 510,
        loading: isEager ? "eager" : "lazy",
        fetchpriority: isLcp ? "high" : undefined,
        sizes: CARD_IMAGE_SIZES
      });
      const extra = Array.isArray(p.images) ? p.images : [];
      const allImages = [{ photo: p.image, alt: p.imageAlt || "" }].concat(
        extra
          .map(function (it) {
            return { photo: productImageSrc(it), alt: productImageAlt(it, "") };
          })
          .filter(function (it) {
            return Boolean(it.photo);
          })
      );
      const linkOpen =
        '<a class="card-media-link" href="products/' +
        escapeHtml(p.id) +
        '.html" tabindex="-1" aria-hidden="true">';
      if (allImages.length <= 1) {
        return linkOpen + mediaHtml + "</a>";
      }
      const slides = allImages
        .map(function (item, i) {
          if (i === 0) {
            return '<div class="card-gallery-slide active" data-idx="0">' + mediaHtml + "</div>";
          }
          return (
            '<div class="card-gallery-slide" data-idx="' +
            i +
            '" data-image="' +
            escapeHtml(item.photo) +
            '"' +
            (item.alt ? ' data-alt="' + escapeHtml(item.alt) + '"' : "") +
            "></div>"
          );
        })
        .join("");
      const dots = allImages
        .map(function (_, i) {
          return (
            '<button type="button" class="card-gallery-dot' +
            (i === 0 ? " active" : "") +
            '" data-idx="' +
            i +
            '" tabindex="' +
            (i === 0 ? "0" : "-1") +
            '" data-i18n-tpl-aria-label="tpl.viewPhotoOf" data-i18n-vars="' +
            i18nVars({ n: i + 1, total: allImages.length, product: p.name }) +
            '" aria-label="View photo ' +
            (i + 1) +
            " of " +
            allImages.length +
            " for " +
            escapeHtml(p.name) +
            '" aria-pressed="' +
            (i === 0 ? "true" : "false") +
            '"></button>'
          );
        })
        .join("");
      return (
        '<div class="card-gallery" data-count="' +
        allImages.length +
        '" data-product-id="' +
        escapeHtml(p.id) +
        '">' +
        linkOpen +
        slides +
        "</a>" +
        '<div class="card-gallery-dots">' +
        dots +
        "</div></div>"
      );
    }

    return (products || [])
      .map(function (p, idx) {
        const catLabel = CATEGORY_LABEL[p.category] || p.category || "";
        const unavailable = !!p.comingSoon || isSoldOut(p);
        const shownPrice = cardDisplayPrice(p);
        const defaultOpt = cardDefaultOpt(p);
        const vRule = unavailable
          ? null
          : matchingVolumeRule(p, defaultOpt ? defaultOpt.label : undefined);
        let volumeNoteHtml = "";
        if (vRule) {
          const promoFormatted =
            vRule.label || vRule.minQuantity + "+ for " + formatMoney(vRule.unitPrice) + " each";
          volumeNoteHtml =
            '<p class="volume-pricing-note" data-i18n-tpl="tpl.volumeNote" data-i18n-vars="' +
            i18nVars({
              base: formatMoney(shownPrice),
              min: String(vRule.minQuantity),
              price: formatMoney(vRule.unitPrice)
            }) +
            '">' +
            formatMoney(shownPrice) +
            " each · " +
            escapeHtml(promoFormatted) +
            " (Mix &amp; Match)</p>";
        }
        const shownPts = Math.floor(shownPrice * loyaltyCfg.rate);
        const pointsBadgeHtml = loyaltyCfg.enabled
          ? '<span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="' +
            i18nVars({
              emoji: loyaltyCfg.emoji,
              points: String(shownPts),
              unit: loyaltyCfg.name
            }) +
            '">' +
            escapeHtml(loyaltyCfg.emoji) +
            " Earn " +
            shownPts +
            " " +
            escapeHtml(loyaltyCfg.name) +
            "</span>"
          : "";
        const compareBtnHtml =
          p.id !== "yallternative-gift-card"
            ? '<button class="card-compare-btn" type="button" data-id="' +
              escapeHtml(p.id) +
              '" data-compare-id="' +
              escapeHtml(p.id) +
              '" aria-pressed="false" aria-label="' +
              escapeHtml("Compare " + p.name) +
              '">' +
              COMPARE_ICON_SVG +
              "<span>Compare</span></button>"
            : "";
        const wishBtnHtml =
          '<button class="wish-btn" type="button" data-id="' +
          escapeHtml(p.id) +
          '" aria-pressed="false" data-i18n-tpl-aria-label="tpl.saveForLater" data-i18n-vars="' +
          i18nVars({ product: p.name }) +
          '" aria-label="' +
          escapeHtml("Save " + p.name + " for later") +
          '">' +
          WISH_HEART_SVG +
          "</button>";
        return (
          '        <article class="card reveal' +
          (unavailable ? " card-unavailable" : "") +
          '" data-id="' +
          escapeHtml(p.id) +
          '" data-category="' +
          escapeHtml(p.category || "") +
          '">\n' +
          '          <div class="card-media">' +
          cardGalleryStaticHtml(p, idx) +
          cardFlagHtml(p) +
          wishBtnHtml +
          "</div>\n" +
          '          <div class="card-body">\n' +
          '            <div class="card-topline"><span class="card-cat">' +
          escapeHtml(catLabel) +
          "</span>" +
          compareBtnHtml +
          "</div>\n" +
          '            <h3><a class="card-title-link" href="products/' +
          escapeHtml(p.id) +
          '.html">' +
          escapeHtml(p.name) +
          "</a></h3>\n" +
          (cardRatingRowHtml(p) ? "            " + cardRatingRowHtml(p) + "\n" : "") +
          '            <p class="card-blurb">' +
          escapeHtml(p.blurb || "") +
          "</p>\n" +
          (tagPillsHtml(p) ? "            " + tagPillsHtml(p) + "\n" : "") +
          (ingredientsHtml(p) ? "            " + ingredientsHtml(p) + "\n" : "") +
          '            <div class="card-foot">\n' +
          (variantSelectHtml(p) ? "              " + variantSelectHtml(p) + "\n" : "") +
          (volumeNoteHtml ? "              " + volumeNoteHtml + "\n" : "") +
          (pointsBadgeHtml
            ? '              <div class="card-meta">' + pointsBadgeHtml + "</div>\n"
            : "") +
          '              <div class="card-foot-row">\n' +
          '                <div class="card-price-block">' +
          cardPriceHtml(p) +
          stockBadgeHtml(p) +
          "</div>\n" +
          "                " +
          cardAddToCartHtml(p) +
          "\n" +
          "              </div>\n" +
          "            </div>\n" +
          "          </div>\n" +
          "        </article>"
        );
      })
      .join("\n");
  }

  /* ---------- 4d) shop.html static product grid pre-render ----------
     Ensures Wave-1 crawlers (Googlebot initial HTML fetch, Bing, AI search
     agents) see all product cards, prices, descriptions, and canonical links
     to products/<id>.html directly in #shopGrid, matching shop.html's ItemList
     JSON-LD 1-for-1, AND ships the full interactive cardHTML structure so
     main.js can hydrate #shopGrid in place on default unfiltered loads without
     replacing .card-media nodes or stalling mobile LCP. */
  (function prerenderShopCatalogGrid() {
    let shopHtmlForGrid;
    try {
      shopHtmlForGrid = readText("shop.html", "shop page");
    } catch (e) {
      return;
    }
    const shopCatalogRe = /(<!-- SHOP_CATALOG:START -->)[\s\S]*?(<!-- SHOP_CATALOG:END -->)/;
    if (!shopCatalogRe.test(shopHtmlForGrid)) return;
    /* The order main.js's "featured" sort gives (sortProducts): what can be
       bought first, Coming Soon after, each half in catalogue order. The
       pre-render used plain catalogue order, so the gift card was 22nd here
       and 15th once the script ran, and the grid a crawler or a no-JS
       visitor saw opened with different cards from everyone else's. */
    const shopOrder = PRODUCTS.filter(function (p) {
      return !p.comingSoon;
    }).concat(
      PRODUCTS.filter(function (p) {
        return p.comingSoon;
      })
    );
    const cardsHtml = renderInteractiveStaticCardsHtml(shopOrder, {
      eagerCount: 3,
      giftCardHref: "#gift-cards"
    });
    let updatedShopGrid = shopHtmlForGrid.replace(shopCatalogRe, function (m, start, end) {
      return start + "\n" + cardsHtml + "\n        " + end;
    });
    const shopPreloadRe =
      /(<!-- SHOP_LCP_PRELOAD:START -->)[\s\S]*?(<!-- SHOP_LCP_PRELOAD:END -->)/;
    if (shopPreloadRe.test(updatedShopGrid) && shopOrder.length && shopOrder[0].image) {
      const preloadTag = preloadFromManifest(shopOrder[0].image, MANIFEST, CARD_IMAGE_SIZES).trim();
      updatedShopGrid = updatedShopGrid.replace(shopPreloadRe, function (m, start, end) {
        return start + "\n" + preloadTag + "\n" + end;
      });
    }
    const shopLoyaltyRe =
      /(<!-- SHOP_LOYALTY_CALLOUT:START -->)[\s\S]*?(<!-- SHOP_LOYALTY_CALLOUT:END -->)/;
    if (shopLoyaltyRe.test(updatedShopGrid)) {
      const loyaltyCalloutHtml = renderShopLoyaltyCalloutHtml(SITE_CONFIG);
      updatedShopGrid = updatedShopGrid.replace(shopLoyaltyRe, function (m, start, end) {
        return (
          start + (loyaltyCalloutHtml ? "\n" + loyaltyCalloutHtml + "\n      " : "\n      ") + end
        );
      });
    }
    if (updatedShopGrid !== shopHtmlForGrid) writeFile("shop.html", updatedShopGrid);
  })();

  /* ---------- 4e) index.html static featured products pre-render ----------
     Pre-renders #featuredGrid matching pickFeatured() in assets/js/main.js
     with the full interactive cardHTML structure so main.js can hydrate in
     place without replacing .card-media nodes or downloading rollover images.
     Images stay loading="lazy" (eagerCount: 0) so they never compete with the
     homepage hero LCP. */
  (function prerenderHomeFeaturedGrid() {
    const homeHtml = readText("index.html", "index.html page");
    const homeFeaturedRe = /(<!-- HOME_FEATURED:START -->)[\s\S]*?(<!-- HOME_FEATURED:END -->)/;
    if (!homeFeaturedRe.test(homeHtml)) {
      throw new Error(
        "Could not find the HOME_FEATURED:START/END markers inside #featuredGrid in index.html -- aborting so the homepage is not shipped with an empty featured grid."
      );
    }
    const featured = PRODUCTS.filter(function (p) {
      return p && p.featured === true;
    });
    const cardsHtml = renderInteractiveStaticCardsHtml(featured, {
      eagerCount: 0,
      giftCardHref: "shop.html#gift-cards"
    });
    const updatedHome = homeHtml.replace(homeFeaturedRe, function (m, start, end) {
      return start + (cardsHtml ? "\n" + cardsHtml + "\n        " : "\n        ") + end;
    });
    if (updatedHome !== homeHtml) writeFile("index.html", updatedHome);
  })();

  /* ---------- 4f) shop.html static gift sets / bundles pre-render ----------
     Pre-renders #bundlesList from CATALOG.bundles using the same availability
     and pricing rules as assets/js/main.js, skipping bundles with missing or
     unavailable members. */
  (function prerenderShopBundles() {
    const shopHtml = readText("shop.html", "shop.html page");
    const shopBundlesRe = /(<!-- SHOP_BUNDLES:START -->)[\s\S]*?(<!-- SHOP_BUNDLES:END -->)/;
    if (!shopBundlesRe.test(shopHtml)) {
      throw new Error(
        "Could not find the SHOP_BUNDLES:START/END markers inside #bundlesList in shop.html -- aborting so gift sets are not shipped as an empty container."
      );
    }
    const bundlesHtml = renderShopBundlesHtml(CATALOG.bundles, PRODUCTS_BY_ID, MANIFEST);
    const updatedShop = shopHtml.replace(shopBundlesRe, function (m, start, end) {
      return start + (bundlesHtml ? "\n" + bundlesHtml + "\n        " : "\n        ") + end;
    });
    if (updatedShop !== shopHtml) writeFile("shop.html", updatedShop);
  })();

  /* ---------- 4g) reviews.html static pre-render + JSON-LD ----------
     Pre-renders #reviewsDistribution, #reviewsGrid (all reviews sorted newest
     first with product links), and WebPage + BreadcrumbList + AggregateRating
     + Review JSON-LD directly into reviews.html. */
  (function prerenderReviewsPage() {
    const reviewsHtml = readText("reviews.html", "reviews.html page");
    const reLd = /(<!--YL:reviews\.jsonLd-->)[\s\S]*?(<!--\/YL:reviews\.jsonLd-->)/;
    const reDist = /(<!--YL:reviews\.distribution-->)[\s\S]*?(<!--\/YL:reviews\.distribution-->)/;
    const reList = /(<!--YL:reviews\.list-->)[\s\S]*?(<!--\/YL:reviews\.list-->)/;
    if (!reLd.test(reviewsHtml)) {
      throw new Error(
        "Could not find the YL:reviews.jsonLd markers in reviews.html -- aborting so structured review data is not omitted."
      );
    }
    if (!reDist.test(reviewsHtml)) {
      throw new Error(
        "Could not find the YL:reviews.distribution markers inside #reviewsDistribution in reviews.html -- aborting so the rating distribution is not shipped empty."
      );
    }
    if (!reList.test(reviewsHtml)) {
      throw new Error(
        "Could not find the YL:reviews.list markers inside #reviewsGrid in reviews.html -- aborting so the review wall is not shipped as an empty container."
      );
    }
    const siteReviews = (readJson("assets/data/site-reviews.json").reviews || [])
      .slice()
      .sort(function (a, b) {
        return String((b && b.date) || "").localeCompare(String((a && a.date) || ""));
      });
    const ldObj = generateReviewsPageJsonLd(siteReviews, PRODUCTS_BY_ID, DOMAIN);
    const ldTag = jsonLdScriptBlock(ldObj);
    const distHtml = renderReviewsDistributionHtml(siteReviews);
    const listHtml = siteReviews
      .map(function (r) {
        const product = r && r.productId ? PRODUCTS_BY_ID[r.productId] : null;
        return "        " + renderReviewCardHtmlStatic(r, product);
      })
      .join("\n");

    const photoCount = countReviewsWithPhotosStatic(siteReviews);
    let updated = reviewsHtml.replace(reLd, function (m, open, close) {
      return open + "\n" + ldTag + "\n" + close;
    });
    updated = updated.replace(reDist, function (m, open, close) {
      return open + distHtml + close;
    });
    updated = updated.replace(reList, function (m, open, close) {
      return open + (listHtml ? "\n" + listHtml + "\n        " : "\n        ") + close;
    });
    updated = updated.replace(
      /<option value="photos"(?:\s+disabled)?>Sort: With photos first<\/option>/,
      function () {
        return (
          '<option value="photos"' +
          (photoCount === 0 ? " disabled" : "") +
          ">Sort: With photos first</option>"
        );
      }
    );
    updated = updated.replace(
      /<button class="filter-pill" type="button" data-photo-filter="true"[^>]*>With photos(?:\s*\(\d+\))?<\/button>/,
      function () {
        return renderPhotoFilterPillStatic(photoCount);
      }
    );
    if (updated !== reviewsHtml) writeFile("reviews.html", updated);
  })();

  /* Page copy is keyed by page name at the top of content.json, except the
     three legal pages, which /admin shows as one "Legal pages" block and so
     live under content.legal.{privacy,terms,policies}. Marker names on the
     pages are unchanged: they use the page key, not the JSON path. */
  function pageCopy(pageKey) {
    if (CONTENT[pageKey]) return CONTENT[pageKey];
    if (CONTENT.legal && CONTENT.legal[pageKey]) return CONTENT.legal[pageKey];
    return null;
  }

  function injectPageCopy(page, pageKey) {
    let html = readText(page, page + " page");
    const section = pageCopy(pageKey) || {};
    // Flatten nested content objects into dotted marker keys so page copy can
    // be organized into grouped sub-objects in /admin (e.g. home.badges.badge1)
    // while still resolving to <!--YL:home.badges.badge1--> markers here.
    const __flat = [];
    (function walk(obj, prefix) {
      Object.keys(obj).forEach(function (k) {
        const v = obj[k];
        if (v && typeof v === "object" && !Array.isArray(v)) {
          walk(v, prefix + "." + k);
          return;
        }
        __flat.push({ dotted: prefix + "." + k, leaf: k, value: v, parent: obj });
      });
    })(section, pageKey);
    __flat.forEach(function (entry) {
      const key = entry.leaf;
      const raw = String(entry.value);
      const isImage =
        [
          "heroImage",
          "featureImage",
          "bioImage",
          "secondaryImage",
          "image",
          "giftCardImage",
          "logoDesktop",
          "logoMobile",
          "ogImage"
        ].indexOf(key) !== -1;
      const m = "YL:" + escapeRegExp(entry.dotted);

      if (isImage) {
        // The value comes from the CMS and is dropped into a src="..." attr
        // and a CSS url('...'), so strip anything that could break out of
        // either quoting context (quotes, angle brackets, parens, backticks,
        // backslashes, whitespace). A real image path never needs them.
        const imgPath = raw.replace(/^\/+/, "").replace(/["'`<>()\\\s]/g, "");
        const imgManifestEntry = MANIFEST[imgPath];
        const rawCustomAlt =
          entry.parent && typeof entry.parent[key + "Alt"] === "string"
            ? entry.parent[key + "Alt"].trim()
            : "";

        const reHtml = new RegExp("(<!--" + m + "-->)[\\s\\S]*?(<!--/" + m + "-->)");
        const reCss = new RegExp(
          "(\\/\\*" + m + "\\*\\/)[\\s\\S]*?(\\/\\*(?:\\\\|\\/)?" + m + "\\*\\/)"
        );

        if (reHtml.test(html)) {
          html = html.replace(reHtml, function (match, open, close) {
            // Parse sizes attribute from the original block
            const sizesMatch = match.match(/sizes="([^"]*)"/i) || match.match(/sizes='([^']*)'/i);
            const sizes = sizesMatch ? sizesMatch[1] : "";

            // Extract the original <img> tag exactly as written
            const imgTagMatch = match.match(/<img\s+[^>]+>/i);
            let imgTag = imgTagMatch ? imgTagMatch[0] : "";

            // Replace src (and alt when editor-authored alt text is present),
            // preserving existing fallback alt and all other attributes when blank.
            if (imgTag) {
              imgTag = imgTag.replace(/(\bsrc=['"])[^'"]*(['"])/i, function (m, p1, p2) {
                return p1 + imgPath + p2;
              });
              if (rawCustomAlt) {
                const escapedAlt = escapeHtml(rawCustomAlt);
                if (/\balt=(['"])[^'"]*\1/i.test(imgTag)) {
                  imgTag = imgTag.replace(/\balt=(['"])[^'"]*\1/i, function () {
                    return 'alt="' + escapedAlt + '"';
                  });
                } else {
                  imgTag = imgTag.replace(/<img\s+/i, function () {
                    return '<img alt="' + escapedAlt + '" ';
                  });
                }
              }
            } else {
              imgTag =
                '<img src="' +
                imgPath +
                '"' +
                (rawCustomAlt ? ' alt="' + escapeHtml(rawCustomAlt) + '"' : "") +
                ">";
            }

            const isPicture = /<picture/i.test(match);
            let innerTag;

            if (isPicture) {
              let avifSrcset;
              let webpSrcset;
              if (imgManifestEntry && imgManifestEntry.variants) {
                avifSrcset = imgManifestEntry.variants.avif
                  .map(function (v) {
                    return v.file + " " + v.width + "w";
                  })
                  .join(", ");
                webpSrcset = imgManifestEntry.variants.webp
                  .map(function (v) {
                    return v.file + " " + v.width + "w";
                  })
                  .join(", ");
              } else {
                // No optimized variants in the image manifest for this file.
                // Leave both srcsets empty so no <source> tags are emitted --
                // the old fallback put the original file (often a .jpg) inside
                // <source type="image/avif">/<source type="image/webp">, which
                // mislabels the format and makes browsers pick a "modern" source
                // that's really the unoptimized original.
                avifSrcset = "";
                webpSrcset = "";
              }

              innerTag = "<picture>";
              if (avifSrcset) {
                innerTag += '\n            <source type="image/avif" srcset="' + avifSrcset + '"';
                if (sizes) innerTag += ' sizes="' + sizes + '"';
                innerTag += ">";
              }
              if (webpSrcset) {
                innerTag += '\n            <source type="image/webp" srcset="' + webpSrcset + '"';
                if (sizes) innerTag += ' sizes="' + sizes + '"';
                innerTag += ">";
              }
              innerTag += "\n            " + imgTag;
              innerTag += "\n          </picture>";
            } else {
              innerTag = imgTag;
            }

            return open + "\n          " + innerTag + "\n          " + close;
          });
        } else if (reCss.test(html)) {
          html = html.replace(reCss, function (match) {
            // Replace ONLY the url() property inside the CSS block, preserving other background attributes (e.g. no-repeat center center / cover)
            return match.replace(/url\(['"]?[^'")]+['"]?\)/i, function () {
              return "url('" + imgPath + "')";
            });
          });
        }
      } else {
        const rendered =
          key === "bio" || key === "body" || /\n\s*\n/.test(raw)
            ? raw
                .split(/\n\s*\n/)
                .map(function (para) {
                  return "<p>" + escapeHtml(para.trim()) + "</p>";
                })
                .join("\n          ")
            : escapeHtml(raw);
        const re = new RegExp("(<!--" + m + "-->)[\\s\\S]*?(<!--/" + m + "-->)");
        if (!re.test(html)) return;
        html = html.replace(re, function (_match, open, close) {
          return open + rendered + close;
        });
      }
    });
    writeFile(page, html);
  }

  injectPageCopy("index.html", "home");

  // Build dynamic homepage testimonials from site-reviews.json
  function buildHomepageTestimonials() {
    let html = readText("index.html", "index.html page");
    const siteReviews = readJson("assets/data/site-reviews.json").reviews || [];

    // Filter for featured reviews
    let featured = siteReviews.filter(function (r) {
      return r.featured;
    });
    if (featured.length === 0) {
      featured = siteReviews.slice(0, 3);
    }

    let cardsHtml = '<div class="grid grid-3">\n';
    featured.forEach(function (r) {
      // A CMS-entered rating is neither trusted to be a number nor to be in
      // range: `Array(Math.round("x") + 1)` threw and killed the build, and a
      // rating of 500 rendered 500 stars into the page. Clamp, then escape --
      // the value is also read out to screen readers as text.
      const ratingValue = clampRating(r.rating, 0);
      const full = fullStars(ratingValue);
      const stars = starsHtml(ratingValue);
      cardsHtml += '        <div class="quote-card reveal">\n';
      cardsHtml +=
        '          <span class="stars" data-stars="' +
        full +
        '" aria-hidden="true">' +
        stars +
        '</span><span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
        escapeHtml(JSON.stringify({ value: String(ratingValue) })) +
        '">Rated ' +
        escapeHtml(ratingValue) +
        " out of 5 stars.</span>\n";
      cardsHtml += '          <p>"' + escapeHtml(r.text) + '"</p>\n';
      cardsHtml += "          <footer>" + escapeHtml(r.name) + "</footer>\n";
      cardsHtml += "        </div>\n";
    });
    cardsHtml += "      </div>";

    const re = /<!--YL:home\.testimonials-->[\s\S]*?<!--\/YL:home\.testimonials-->/;
    if (re.test(html)) {
      html = html.replace(re, function () {
        return (
          "<!--YL:home.testimonials-->\n      " + cardsHtml + "\n      <!--/YL:home.testimonials-->"
        );
      });
      writeFile("index.html", html);
    }
  }
  buildHomepageTestimonials();

  injectPageCopy("about.html", "about");
  injectPageCopy("contact.html", "contact");
  (function injectContactPlaceholders() {
    const contact = pageCopy("contact") || {};
    const fields = [
      { id: "name", key: "namePlaceholder", fallback: CONTACT_PLACEHOLDER_DEFAULTS.name },
      { id: "email", key: "emailPlaceholder", fallback: CONTACT_PLACEHOLDER_DEFAULTS.email },
      { id: "message", key: "messagePlaceholder", fallback: CONTACT_PLACEHOLDER_DEFAULTS.message }
    ];
    let html = readText("contact.html", "contact.html page");
    const before = html;
    fields.forEach(function (f) {
      const raw = typeof contact[f.key] === "string" ? contact[f.key].trim() : "";
      html = setControlPlaceholder(html, f.id, raw || f.fallback);
    });
    if (html !== before) writeFile("contact.html", html);
  })();
  injectPageCopy("shop.html", "shop");
  injectPageCopy("events.html", "events");
  injectPageCopy("faq.html", "faq");
  injectPageCopy("privacy.html", "privacy");
  injectPageCopy("terms.html", "terms");
  injectPageCopy("policies.html", "policies");
  injectPageCopy("orders.html", "orders");

  /* Section ids + the "On this page" index on the four hand-written legal
     pages (see applyPageIndex). After injectPageCopy, which rewrites the same
     files. */
  ["policies.html", "privacy.html", "terms.html", "safety.html"].forEach(function (page) {
    const before = readText(page, page + " page");
    const after = applyPageIndex(before, page);
    if (after !== before) writeFile(page, after);
  });

  /* policies.html states the free-shipping threshold in its at-a-glance box
     and again in the Shipping Policy paragraph. Both are filled from
     products.json's shop.freeShippingThreshold -- the number the cart and the
     Worker use -- so the page cannot promise a different one. */
  (function injectPolicyFigures() {
    /* The Worker's own reading of the setting (resolveFreeShippingThresholdCents
       in workers/checkout.js): blank or unreadable means the $40 default, and
       0 or less means free shipping is switched off, which /admin offers in
       so many words ("Set to 0 to turn free shipping off"). This used to
       throw on 0, so that documented choice failed the build. */
    const threshold = freeShippingDollars(CATALOG.shop);
    const dollars = "$" + (Number.isInteger(threshold) ? String(threshold) : threshold.toFixed(2));
    const sentences = {
      "shop.shippingGlance":
        threshold > 0
          ? "Free within the United States on orders of " +
            dollars +
            " or more in physical goods (before tax). Under that, a flat $10."
          : "A flat $10 on every order shipped within the United States.",
      "shop.shippingPolicy":
        threshold > 0
          ? "Orders with " +
            dollars +
            " or more in physical goods (before tax) ship free within the United States. Under " +
            dollars +
            ", a flat $10 shipping charge is added at checkout. The free-shipping line in the " +
            "cart tracks your subtotal so there are no surprises on the final screen."
          : "A flat $10 shipping charge is added at checkout to every order shipped within the United States."
    };
    const before = readText("policies.html", "policies.html page");
    let after = before;
    Object.keys(sentences).forEach(function (key) {
      const re = new RegExp(
        "(<!--YL:" +
          key.replace(".", "\\.") +
          "-->)[\\s\\S]*?(<!--/YL:" +
          key.replace(".", "\\.") +
          "-->)"
      );
      if (!re.test(after)) {
        throw new Error(
          "policies.html has no <!--YL:" +
            key +
            "--> marker -- its shipping figures would be hand-typed."
        );
      }
      after = after.replace(re, function (m, open, close) {
        return open + escapeHtml(sentences[key]) + close;
      });
    });
    if (after !== before) writeFile("policies.html", after);
  })();

  /* wholesale.html: inject terms, margin tiers, featured wholesale-ready SKUs
     (pulling live MSRP prices and optimized <picture> markup from products.json),
     and direct support details from assets/data/wholesale.json. */
  (function injectWholesalePage() {
    const wholesalePath = path.join(ROOT, "wholesale.html");
    const wholesaleDataPath = path.join(ROOT, "assets/data/wholesale.json");
    if (!fs.existsSync(wholesalePath) || !fs.existsSync(wholesaleDataPath)) return;
    const w = readJson("assets/data/wholesale.json");
    const before = readText("wholesale.html", "wholesale.html page");
    let after = before;

    function replaceWholesaleSlot(key, rawHtml) {
      const re = new RegExp(
        "(<!--YL:wholesale\\." + key + "-->)[\\s\\S]*?(<!--/YL:wholesale\\." + key + "-->)"
      );
      if (re.test(after)) {
        after = after.replace(re, function (m, open, close) {
          return open + rawHtml + close;
        });
      }
    }

    [
      "eyebrow",
      "heroTitle",
      "heroIntro",
      "termsTitle",
      "bestsellersEyebrow",
      "bestsellersTitle",
      "formEyebrow",
      "formTitle",
      "formIntro",
      "supportEyebrow",
      "supportTitle",
      "supportIntro"
    ].forEach(function (field) {
      if (typeof w[field] === "string") {
        replaceWholesaleSlot(field, escapeHtml(w[field]));
      }
    });

    const termRows = [
      ["Opening Order Minimum", w.openingMinimum || "$200"],
      ["Reorder Minimum", w.reorderMinimum || "$100"],
      ["Wholesale Margin", w.wholesaleMargin || "50% off MSRP"],
      ["Small-Batch Lead Time", w.leadTime || "5 to 7 business days"],
      ["Testers & Display", w.testerPolicy || "1 free tester per 6-unit case"]
    ];
    if (Array.isArray(w.additionalTerms)) {
      w.additionalTerms.forEach(function (row) {
        if (!row || typeof row !== "object") return;
        const lbl = typeof row.label === "string" ? row.label.trim() : "";
        const val = typeof row.value === "string" ? row.value.trim() : "";
        if (lbl && val) termRows.push([lbl, val]);
      });
    }
    const termsHtml =
      '\n        <dl class="wholesale-terms-list">\n' +
      termRows
        .map(function (row) {
          return (
            '          <div class="wholesale-terms-row">\n' +
            "            <dt>" +
            escapeHtml(row[0]) +
            "</dt>\n" +
            "            <dd>" +
            escapeHtml(row[1]) +
            "</dd>\n" +
            "          </div>"
          );
        })
        .join("\n") +
      "\n        </dl>\n        ";
    replaceWholesaleSlot("termsList", termsHtml);

    const tiers = Array.isArray(w.marginTiers) ? w.marginTiers : [];
    const tiersHtml = tiers.length
      ? '\n        <p class="wholesale-tiers-note">Volume tiers: ' +
        tiers
          .map(function (t) {
            return (
              escapeHtml(String(t.tier || "")) + " (" + escapeHtml(String(t.margin || "")) + ")"
            );
          })
          .join(" &middot; ") +
        ".</p>\n        "
      : "";
    replaceWholesaleSlot("marginTiersNote", tiersHtml);

    const portalLabel = typeof w.portalLabel === "string" ? w.portalLabel.trim() : "";
    const portalUrl = typeof w.portalUrl === "string" ? w.portalUrl.trim() : "";
    const safePortalUrl = /^(https:\/\/[^\s"'<>]+|\/assets\/[^\s"'<>]+)$/.test(portalUrl)
      ? portalUrl
      : "";
    const portalTarget = /^https:\/\//.test(safePortalUrl)
      ? ' target="_blank" rel="noopener noreferrer"'
      : "";
    const portalHtml =
      portalLabel && safePortalUrl
        ? '\n        <p class="wholesale-portal-cta"><a class="btn btn-outline" href="' +
          escapeHtml(safePortalUrl) +
          '"' +
          portalTarget +
          ">" +
          escapeHtml(portalLabel) +
          "</a></p>\n        "
        : "";
    replaceWholesaleSlot("portalCta", portalHtml);

    const productById = {};
    PRODUCTS.forEach(function (p) {
      if (p && p.id) productById[p.id] = p;
    });
    const featured = Array.isArray(w.featuredProducts) ? w.featuredProducts : [];
    const cardsHtml = featured
      .map(function (entry) {
        const id = typeof entry === "string" ? entry : entry && entry.id;
        const casePack =
          typeof entry === "object" && entry && entry.casePack ? entry.casePack : "6-pack";
        const p = id ? productById[id] : null;
        if (!p) return "";
        const priceNum = Number(p.price);
        const msrpLabel = Number.isFinite(priceNum)
          ? "$" + (Number.isInteger(priceNum) ? String(priceNum) : priceNum.toFixed(2)) + " MSRP"
          : "";
        const imgPath =
          (typeof p.image === "string" && p.image.trim()) ||
          (Array.isArray(p.images) && p.images[0] ? productImageSrc(p.images[0]) : "");
        const picHtml = imgPath
          ? pictureFromManifest(imgPath, MANIFEST, {
              alt: p.name || "",
              loading: "lazy",
              sizes: "(max-width: 720px) 92vw, 240px"
            })
          : "";
        return (
          '          <article class="wholesale-sku-card">\n' +
          '            <div class="wholesale-sku-media">' +
          picHtml +
          "</div>\n" +
          '            <h3 class="wholesale-sku-title"><a href="products/' +
          escapeHtml(p.id) +
          '.html">' +
          escapeHtml(p.name || "") +
          "</a></h3>\n" +
          '            <div class="wholesale-sku-meta">\n' +
          "              <span>" +
          escapeHtml(msrpLabel) +
          "</span>\n" +
          "              <span>" +
          escapeHtml(casePack) +
          "</span>\n" +
          "            </div>\n" +
          "          </article>"
        );
      })
      .filter(Boolean)
      .join("\n");
    replaceWholesaleSlot(
      "featuredProducts",
      '\n        <div class="wholesale-bestsellers-grid">\n' +
        cardsHtml +
        "\n        </div>\n        "
    );

    const wEmail =
      (typeof w.wholesaleEmail === "string" && w.wholesaleEmail.trim()) ||
      "wholesale@yallternativeliving.com";
    const defaultConfirmCopy =
      "Thank you. Your stockist inquiry has been received\u2014Y'allternative Living will send the current wholesale line sheet within two business days.";
    const confirmCopy =
      (typeof w.formConfirmMessage === "string" && w.formConfirmMessage.trim()) ||
      defaultConfirmCopy;
    replaceWholesaleSlot("formConfirmMessage", escapeHtml(confirmCopy));
    replaceWholesaleSlot(
      "errorEmailLink",
      '<a href="mailto:' + escapeHtml(wEmail) + '">' + escapeHtml(wEmail) + "</a>"
    );
    const submitLabel =
      (typeof w.formSubmitLabel === "string" && w.formSubmitLabel.trim()) ||
      "Request Wholesale Line Sheet";
    replaceWholesaleSlot("formSubmitLabel", escapeHtml(submitLabel));

    const defaultChannels = [
      "Brick-and-Mortar Boutique",
      "Online Store",
      "Both",
      "Pop-Up / Market"
    ];
    const channelList = [];
    const seenChannel = new Set();
    (Array.isArray(w.retailChannels) && w.retailChannels.length
      ? w.retailChannels
      : defaultChannels
    ).forEach(function (ch) {
      const s = typeof ch === "string" ? ch.trim() : "";
      const key = s.toLowerCase();
      if (s && !seenChannel.has(key)) {
        seenChannel.add(key);
        channelList.push(s);
      }
    });
    const finalChannels = channelList.length ? channelList : defaultChannels;
    const retailChannelOptionsHtml =
      '\n                <option value="" disabled selected>Select channel</option>\n' +
      finalChannels
        .map(function (ch) {
          const esc = escapeHtml(ch);
          return '                <option value="' + esc + '">' + esc + "</option>";
        })
        .join("\n") +
      "\n                ";
    replaceWholesaleSlot("retailChannelOptions", retailChannelOptionsHtml);

    const defaultOrderTiers = ["$200\u2013$400", "$400\u2013$750", "$750+"];
    const orderTierList = [];
    const seenTier = new Set();
    tiers.forEach(function (t) {
      const s = t && typeof t.tier === "string" ? t.tier.trim() : "";
      const key = s.toLowerCase();
      if (s && !seenTier.has(key)) {
        seenTier.add(key);
        orderTierList.push(s);
      }
    });
    const finalOrderTiers = orderTierList.length ? orderTierList : defaultOrderTiers;
    const orderTierOptionsHtml =
      '\n                <option value="" disabled selected>Select tier</option>\n' +
      finalOrderTiers
        .map(function (tierLabel) {
          const esc = escapeHtml(tierLabel);
          return '                <option value="' + esc + '">' + esc + "</option>";
        })
        .join("\n") +
      "\n                ";
    replaceWholesaleSlot("orderTierOptions", orderTierOptionsHtml);

    const acceptingInquiries = w.acceptingInquiries !== false;
    const pausedTitle =
      (typeof w.pausedTitle === "string" && w.pausedTitle.trim()) ||
      "Wholesale Books Temporarily Paused";
    const pausedMessage =
      (typeof w.pausedMessage === "string" && w.pausedMessage.trim()) ||
      "New stockist applications are temporarily paused while fresh market batches are on the stove. Email " +
        wEmail +
        " to join the waitlist for the next opening.";
    const pausedNoticeHtml = acceptingInquiries
      ? ""
      : '\n        <div class="wholesale-paused-notice" role="status">\n' +
        "          <h3>" +
        escapeHtml(pausedTitle) +
        "</h3>\n" +
        "          <p>" +
        escapeHtml(pausedMessage) +
        "</p>\n" +
        '          <a class="btn btn-outline" href="mailto:' +
        escapeHtml(wEmail) +
        '">Email ' +
        escapeHtml(wEmail) +
        "</a>\n" +
        "        </div>\n        ";
    replaceWholesaleSlot("pausedNotice", pausedNoticeHtml);
    after = after.replace(
      /<form\b([^>]*\bid="wholesaleInquiryForm"[^>]*)>/,
      function (match, attrs) {
        const cleaned = attrs.replace(/\s+(?:hidden|inert)(?=\s|$)/g, "");
        return acceptingInquiries ? "<form" + cleaned + ">" : "<form" + cleaned + " hidden inert>";
      }
    );

    const supportHtml =
      '\n        <dl class="wholesale-support-list">\n' +
      '          <div class="wholesale-support-item">\n' +
      "            <dt>\n" +
      '              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>\n' +
      "              <span>Wholesale Email</span>\n" +
      "            </dt>\n" +
      '            <dd><a class="wholesale-email-link" href="mailto:' +
      escapeHtml(wEmail) +
      '">' +
      escapeHtml(wEmail) +
      "</a></dd>\n" +
      "          </div>\n" +
      '          <div class="wholesale-support-item">\n' +
      "            <dt>\n" +
      '              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>\n' +
      "              <span>Response Time</span>\n" +
      "            </dt>\n" +
      "            <dd>" +
      escapeHtml(
        w.responseTime ||
          "Y'allternative Living replies to stockist inquiries within two business days."
      ) +
      "</dd>\n" +
      "          </div>\n" +
      '          <div class="wholesale-support-item">\n' +
      "            <dt>\n" +
      '              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/></svg>\n' +
      "              <span>US Shipping Details</span>\n" +
      "            </dt>\n" +
      "            <dd>" +
      escapeHtml(w.shippingTerms || "") +
      "</dd>\n" +
      "          </div>\n" +
      "        </dl>\n        ";
    replaceWholesaleSlot("supportList", supportHtml);

    if (after !== before) writeFile("wholesale.html", after);

    /* shop.html: when site.enableWholesale is off, point the custom/wholesale
       band's primary CTA at contact.html?topic=custom so no shipped page links
       to the withheld wholesale.html (404). Flipping the flag back on restores
       wholesale.html in one build. */
    const shopPath = path.join(ROOT, "shop.html");
    if (fs.existsSync(shopPath)) {
      const shopBefore = readText("shop.html", "shop.html page");
      const targetHref =
        SITE_CONFIG.enableWholesale === false ? "contact.html?topic=custom" : "wholesale.html";
      const shopAfter = shopBefore.replace(
        /(<!--YL:shop\.wholesaleCta-->)([\s\S]*?)(<!--\/YL:shop\.wholesaleCta-->)/g,
        function (m, open, inner, close) {
          return (
            open +
            inner.replace(/\bhref="[^"]*"/, function () {
              return 'href="' + targetHref + '"';
            }) +
            close
          );
        }
      );
      if (shopAfter !== shopBefore) writeFile("shop.html", shopAfter);
    }
  })();

  /* about.html: the two story photos link to the product they show, and the
     platform names in the "follow us" line link to the accounts. Both are
     derived, because the photos and the line are CMS fields: a photo is
     linked only while it is some product's own main photo and that product
     has a page, and a platform only while site.social has its URL. */
  (function linkAboutPage() {
    const before = readText("about.html", "about.html page");
    let html = before;
    const about = pageCopy("about") || {};
    ["bioImage", "secondaryImage"].forEach(function (key) {
      const open = new RegExp(
        "(<!--YL:about\\." + key + "Link-->)[\\s\\S]*?(<!--/YL:about\\." + key + "Link-->)"
      );
      const close = new RegExp(
        "(<!--YL:about\\." + key + "LinkEnd-->)[\\s\\S]*?(<!--/YL:about\\." + key + "LinkEnd-->)"
      );
      if (!open.test(html) || !close.test(html)) {
        throw new Error(
          "about.html is missing the YL:about." +
            key +
            "Link / " +
            key +
            "LinkEnd markers around its photo."
        );
      }
      const imgPath = String(about[key] || "").replace(/^\/+/, "");
      const matches = imgPath
        ? PRODUCTS.filter(function (p) {
            return String(p.image || "").replace(/^\/+/, "") === imgPath;
          })
        : [];
      const product =
        matches.length === 1 && fs.existsSync(path.join(ROOT, "products", matches[0].id + ".html"))
          ? matches[0]
          : null;
      html = html.replace(open, function (m, a, b) {
        return a + (product ? '<a href="products/' + escapeHtml(product.id) + '.html">' : "") + b;
      });
      html = html.replace(close, function (m, a, b) {
        return a + (product ? "</a>" : "") + b;
      });
    });
    const quoteRe =
      /(<!--YL:about\.community\.quote-->)([\s\S]*?)(<!--\/YL:about\.community\.quote-->)/;
    html = html.replace(quoteRe, function (m, a, text, b) {
      return a + linkSocialMentions(text, SITE_CONFIG.social) + b;
    });
    if (html !== before) writeFile("about.html", html);
  })();

  // Inject the Journal title/subheading (content.json's `journal` key)
  function injectJournalCopy() {
    const journal = JOURNAL;

    const pagePath = path.join(ROOT, "journal.html");
    if (!fs.existsSync(pagePath)) return;
    const html = fs.readFileSync(pagePath, "utf8");
    let updated = html;

    const rawTitle = journal.title || "Root & Ritual";
    const title = escapeHtml(rawTitle);
    const lede = escapeHtml(
      journal.lede || "Stories, science, and small-batch updates straight from the kitchen."
    );

    // Replace Title
    const reTitle = /(<!--YL:journal\.heroTitle-->)[\s\S]*?(<!--\/YL:journal\.heroTitle-->)/g;
    if (reTitle.test(updated)) {
      updated = updated.replace(reTitle, function (m, p1, p2) {
        return p1 + title + p2;
      });
    }

    // Replace Lede
    const reLede = /(<!--YL:journal\.heroText-->)[\s\S]*?(<!--\/YL:journal\.heroText-->)/g;
    if (reLede.test(updated)) {
      updated = updated.replace(reLede, function (m, p1, p2) {
        return p1 + lede + p2;
      });
    }

    // The <title> tag and og:title/twitter:title meta tags aren't wrapped in
    // YL: markers (unlike the on-page heading above), so renaming the
    // journal in /admin used to update the h1 while the browser tab title,
    // Google's search-result title, and the Facebook/Twitter share preview
    // all silently kept saying "Apothecary Journal." Keep the same
    // "<name> | Y'allternative Living" suffix these tags already use, and
    // clamp via pdpPageTitle before escapeHtml so decoded <title> stays <= 60.
    // Function-form replacements, never string ones: a title containing "$&"
    // (or $1, $', $`) would otherwise be read as a substitution pattern and
    // splice the whole match back into the page. Same reason the marker
    // replacements above use callbacks.
    const titleTag = escapeHtml(pdpPageTitle(rawTitle));
    updated = updated.replace(/<title>[\s\S]*?<\/title>/, function () {
      return "<title>" + titleTag + "</title>";
    });
    updated = updated.replace(
      /(<meta property="og:title" content=")[^"]*(")/,
      function (m, p1, p2) {
        return p1 + titleTag + p2;
      }
    );
    updated = updated.replace(
      /(<meta name="twitter:title" content=")[^"]*(")/,
      function (m, p1, p2) {
        return p1 + titleTag + p2;
      }
    );

    /* Blog + BlogPosting JSON-LD, generated from the same posts the page
       renders. The Journal had no structured data at all (2026-09-09
       audit). Every post now has its own page at journal/<slug>.html with
       its own BlogPosting; this Blog node on the index lists them all. Empty while the Journal is off, so
       the noindexed page does not advertise posts it does not show. */
    const reLd = /(<!--YL:journal\.jsonLd-->)[\s\S]*?(<!--\/YL:journal\.jsonLd-->)/;
    if (reLd.test(updated)) {
      const ld = journalPublished ? generateJournalJsonLd(journal, DOMAIN, PRODUCTS_BY_ID) : null;
      const crumbLd = generateJournalIndexBreadcrumbJsonLd(journal, DOMAIN);
      const blocks = [];
      if (ld) {
        blocks.push(
          '<script type="application/ld+json">\n' +
            escapeJsonForScript(JSON.stringify(ld, null, 2)) +
            "\n</script>"
        );
      }
      blocks.push(
        '<script type="application/ld+json">\n' +
          escapeJsonForScript(JSON.stringify(crumbLd, null, 2)) +
          "\n</script>"
      );
      const ldTag = blocks.join("\n");
      updated = updated.replace(reLd, function (m, p1, p2) {
        return p1 + ldTag + p2;
      });
    }

    /* The card grid itself (see renderJournalListHtml). A missing marker is
       a build failure, not a skip: without it the page silently goes back to
       an empty shell that only JavaScript can fill. */
    const reList = /(<!--YL:journal\.list-->)[\s\S]*?(<!--\/YL:journal\.list-->)/;
    if (!reList.test(updated)) {
      throw new Error(
        "Could not find the YL:journal.list markers inside #journalApp in journal.html -- aborting so the page is not shipped as an empty shell."
      );
    }
    const listHtml = renderJournalListHtml(journal.posts, journalPublished);
    updated = updated.replace(reList, function (m, p1, p2) {
      return p1 + listHtml + p2;
    });

    const journalPreloadRe =
      /(<!-- JOURNAL_LCP_PRELOAD:START -->)[\s\S]*?(<!-- JOURNAL_LCP_PRELOAD:END -->)/;
    if (journalPreloadRe.test(updated)) {
      const firstPost = journalPublished && Array.isArray(journal.posts) ? journal.posts[0] : null;
      const preloadTag =
        firstPost && firstPost.image
          ? preloadFromManifest(firstPost.image, MANIFEST, JOURNAL_CARD_SIZES).trim()
          : "";
      updated = updated.replace(journalPreloadRe, function (m, start, end) {
        return preloadTag ? start + "\n" + preloadTag + "\n" + end : start + "\n" + end;
      });
    }

    if (updated !== html) {
      writeFile("journal.html", updated);
      console.log("[build] Injected configurations into journal.html");
    }
  }
  injectJournalCopy();

  function injectQuizShopCopy() {
    const quiz = CONTENT.quiz || {};
    const pagePath = path.join(ROOT, "shop.html");
    if (!fs.existsSync(pagePath)) return;
    let html = fs.readFileSync(pagePath, "utf8");

    const fields = [
      { key: "quiz.eyebrow", val: quiz.eyebrow || "✦ INTERACTIVE APOTHECARY ✦" },
      { key: "quiz.title", val: quiz.title || "Find Your Custom Self-Care Match" },
      {
        key: "quiz.subtitle",
        val:
          quiz.subtitle ||
          "Answer 4 quick questions in our popup quiz to discover your personalized salve, soak, or potion match."
      },
      { key: "quiz.buttonText", val: quiz.buttonText || "Take the Quiz" },
      { key: "quiz.modalEyebrow", val: "Interactive Apothecary" },
      { key: "quiz.modalTitle", val: quiz.modalTitle || "Your Four Questions" },
      {
        key: "quiz.modalSubtitle",
        val:
          quiz.modalSubtitle ||
          quiz.subtitle ||
          "Answer 4 quick questions to discover your personalized salve, soak, or potion match."
      }
    ];

    fields.forEach(function (f) {
      const re = new RegExp(
        "(<!--YL:" +
          f.key.replace(/\./g, "\\.") +
          "-->)[\\s\\S]*?(<!--/YL:" +
          f.key.replace(/\./g, "\\.") +
          "-->)",
        "g"
      );
      if (re.test(html)) {
        html = html.replace(re, function (m, p1, p2) {
          return p1 + escapeHtml(f.val) + p2;
        });
      }
    });

    const reFlow = /(<!--YL:quiz\.flow-->)[\s\S]*?(<!--\/YL:quiz\.flow-->)/;
    if (reFlow.test(html)) {
      const flowHtml = buildQuizFlowHtml(quiz);
      if (flowHtml) {
        html = html.replace(reFlow, function (m, p1, p2) {
          return p1 + "\n" + flowHtml + "            " + p2;
        });
      }
    }

    writeFile("shop.html", html);
  }
  injectQuizShopCopy();

  /* ---------- 4b) shared footer (single source -> all pages) ----------
   The <footer class="site-footer"> block is byte-identical on every
   page, so it lives in ONE file now: assets/data/footer.html. Editing
   the footer once there (a new social link, the real Kit newsletter
   URL, a policy tweak, an added tracking snippet) and rebuilding
   propagates it to every page -- no more hand-editing every HTML file in sync
   and hoping you didn't fatfinger one. The whole existing footer block
   on each page is replaced wholesale, so no per-page marker comments
   are needed; the regex anchors on the class so the small <footer> tags
   inside review quote-cards are never touched. The copyright YEAR is
   still filled in live by main.js (getFullYear), so it stays correct
   without any yearly rebuild. */
  let logoDesktop = (CONTENT.site && CONTENT.site.logoDesktop) || "assets/img/logo.png";
  let logoMobile = (CONTENT.site && CONTENT.site.logoMobile) || "assets/img/logo.jpg";
  const logoDesktopAlt =
    CONTENT.site && typeof CONTENT.site.logoDesktopAlt === "string"
      ? CONTENT.site.logoDesktopAlt.trim()
      : "";
  const logoMobileAlt =
    CONTENT.site && typeof CONTENT.site.logoMobileAlt === "string"
      ? CONTENT.site.logoMobileAlt.trim()
      : "";
  const siteOgImageAlt =
    CONTENT.site && typeof CONTENT.site.ogImageAlt === "string"
      ? CONTENT.site.ogImageAlt.trim()
      : "";
  logoDesktop = logoDesktop.replace(/^\/+/, "");
  logoMobile = logoMobile.replace(/^\/+/, "");

  let FOOTER_INNER = readText("assets/data/footer.html", "footer template").replace(/\s+$/, "");

  // Inject logo path into footer template using outer comment tag
  const reFooterLogo = /(<!--YL:site\.logoDesktop-->)[\s\S]*?(<!--\/YL:site\.logoDesktop-->)/;
  FOOTER_INNER = FOOTER_INNER.replace(reFooterLogo, function (match, open, close) {
    return (
      open +
      logoPictureHtml(logoDesktop, MANIFEST, "desktop", {
        loading: "lazy",
        alt: logoDesktopAlt || undefined
      }) +
      close
    );
  });

  // Inject social row into footer template using outer comment tag
  const reFooterSocial = /(<!--YL:site\.socialRow-->)[\s\S]*?(<!--\/YL:site\.socialRow-->)/;
  if (reFooterSocial.test(FOOTER_INNER)) {
    const socialRowHtml = renderSocialRowHtml(CONTENT.site && CONTENT.site.social);
    FOOTER_INNER = FOOTER_INNER.replace(reFooterSocial, function (match, open, close) {
      return open + "\n        " + socialRowHtml + "\n" + close;
    });
  }

  // Inject etsy link into footer template using comment tag
  const reFooterEtsy = /(<!--YL:site\.social\.etsy-->)[\s\S]*?(<!--\/YL:site\.social\.etsy-->)/;
  if (reFooterEtsy.test(FOOTER_INNER)) {
    const etsyUrl =
      safeUrl((CONTENT.site && CONTENT.site.social && CONTENT.site.social.etsy) || "") ||
      "https://www.etsy.com/shop/YallternativeLivinCO";
    FOOTER_INNER = FOOTER_INNER.replace(reFooterEtsy, function (match, open, close) {
      return open + escapeHtml(etsyUrl) + close;
    });
  }

  // Inject optional footer tagline and newsletter copy into footer template with defaults when blank
  Object.keys(SITE_FOOTER_COPY_DEFAULTS).forEach(function (key) {
    const reFooterCopy = new RegExp(
      "(<!--YL:site\\." +
        escapeRegExp(key) +
        "-->)[\\s\\S]*?(<!--\\/YL:site\\." +
        escapeRegExp(key) +
        "-->)",
      "g"
    );
    if (reFooterCopy.test(FOOTER_INNER)) {
      const resolved = escapeHtml(resolveSiteFooterCopy(CONTENT.site, key));
      FOOTER_INNER = FOOTER_INNER.replace(reFooterCopy, function (match, open, close) {
        return open + resolved + close;
      });
    }
  });

  FOOTER_INNER = applyFooterJournalGate(
    FOOTER_INNER,
    !!(CONTENT.site && CONTENT.site.enableJournal)
  );
  FOOTER_INNER = applyFooterWholesaleGate(
    FOOTER_INNER,
    !(CONTENT.site && CONTENT.site.enableWholesale === false)
  );

  const FOOTER_BLOCK = '<footer class="site-footer">\n' + FOOTER_INNER + "\n</footer>";
  /* welcome.html is the post-signup confirmation page, so omit the redundant
     #footerSignup newsletter card while keeping the rest of the shared footer
     in sync with assets/data/footer.html. */
  const FOOTER_SIGNUP_RE =
    /\n\s*<!-- NEWSLETTER SIGNUP[\s\S]*?<div class="footer-signup[^"]*" id="footerSignup">[\s\S]*?<\/form>\s*<\/div>\s*\n+/;
  const FOOTER_BLOCK_NO_SIGNUP = FOOTER_BLOCK.replace(FOOTER_SIGNUP_RE, "\n\n");
  const FOOTER_RE = /<footer class="site-footer">[\s\S]*?<\/footer>/;

  /* Generate root /ingredients.html before TOP_PAGES sync so header logos,
     shared footer, OG metadata, sameAs, Umami, Tawk, and feature gates stay
     100% synchronized with every other top-level page. */
  writeFile(
    "ingredients.html",
    renderIngredientsPageHtml(CATALOG, INGREDIENT_GLOSSARY, DOMAIN, {
      manifest: MANIFEST,
      enableJournal: !!(CONTENT.site && CONTENT.site.enableJournal),
      footerInner: FOOTER_INNER,
      site: CONTENT.site || {},
      search: CONTENT.search || {}
    })
  );

  TOP_PAGES.forEach(function (page) {
    const filePath = path.join(ROOT, page);
    if (!fs.existsSync(filePath)) return;
    let html;
    try {
      html = fs.readFileSync(filePath, "utf8");
    } catch (e) {
      console.error("\n[build] Could not read " + page + ": " + e.message);
      process.exit(1);
    }
    if (!FOOTER_RE.test(html)) {
      throw new Error(
        'No <footer class="site-footer"> block found in ' +
          page +
          " -- aborting so nothing gets corrupted."
      );
    }

    /* Inject header desktop/mobile logos. replaceLogoBlocks() emits the full
       <picture> over the manifest's 48/96/144 variants and is idempotent, so
       a rebuild replaces the whole block rather than editing the <img> inside
       an already-generated one. Paths inside are root-absolute: 404.html is
       served at the requested URL (audit C-5), so a document-relative logo
       path 404s under /products/. */
    html = replaceLogoBlocks(html, logoDesktop, logoMobile, MANIFEST, {
      desktopAlt: logoDesktopAlt || undefined,
      mobileAlt: logoMobileAlt || undefined
    });

    // Determine page-specific OG image
    let pageKey = page.replace(".html", "");
    if (pageKey === "index") pageKey = "home";

    // Only honor an EXPLICIT per-page og image (a purpose-built ~1200x630
    // share asset). Do NOT fall back to on-page heroImage/image/bioImage:
    // those are portrait product photos (e.g. 1050x1400) that hard-crop badly
    // in social previews, especially twitter summary_large_image. Pages
    // without an explicit ogImage fall through to the branded site.ogImage.
    let pageOgImage = null;
    if (pageCopy(pageKey) && pageCopy(pageKey).ogImage) {
      pageOgImage = pageCopy(pageKey).ogImage;
    }

    let finalOgImage =
      pageOgImage || (CONTENT.site && CONTENT.site.ogImage) || "assets/img/og-image.jpg";
    finalOgImage = finalOgImage.replace(/^\/+/, "");
    const ogImageUrl = escapeHtml(DOMAIN + "/" + finalOgImage);

    // Sync og:image and twitter:image meta tags with robust parsing (supports any attribute ordering)
    html = html.replace(/<meta\s+[^>]+>/gi, function (match) {
      if (/\b(?:property|name)=['"](?:og:image|twitter:image)['"]/i.test(match)) {
        // \b avoids matching the `content` tail of attrs like data-content=,
        // and the \1 backreference keeps the closing quote matched to the open.
        return match.replace(/\bcontent=(['"])[^'"]*\1/i, function (m, q) {
          return "content=" + q + ogImageUrl + q;
        });
      }
      if (
        siteOgImageAlt &&
        /\b(?:property|name)=['"](?:og:image:alt|twitter:image:alt)['"]/i.test(match)
      ) {
        return match.replace(/\bcontent=(['"])[^'"]*\1/i, function (m, q) {
          return "content=" + q + escapeHtml(siteOgImageAlt) + q;
        });
      }
      return match;
    });
    if (siteOgImageAlt && !/\bproperty=['"]og:image:alt['"]/i.test(html)) {
      const escapedOgAlt = escapeHtml(siteOgImageAlt);
      html = html.replace(/(<meta\s+[^>]*\bproperty=['"]og:image['"][^>]*>)/i, function (m) {
        return m + '\n  <meta property="og:image:alt" content="' + escapedOgAlt + '">';
      });
    }

    // Dynamic Schema.org sameAs injection (see injectSameAs).
    html = injectSameAs(html, getActiveSocialUrls(CONTENT.site && CONTENT.site.social));

    const pageFooter = page === "welcome.html" ? FOOTER_BLOCK_NO_SIGNUP : FOOTER_BLOCK;
    const updated = html.replace(FOOTER_RE, function () {
      return pageFooter;
    });
    if (updated !== html) writeFile(page, updated);
  });

  /* ---------- 5) sitemap.xml ----------
   Page list is intentionally hand-maintained here (there's no router to
   introspect on a static site) -- add a line if you add a new top-level
   page. lastmod is the newest date found in the content sources (journal
   posts, events, reviews) rather than the wall clock, so a rebuild with
   unchanged inputs produces byte-identical output (build reproducibility
   is asserted by scripts/verify-build-reproducibility.js). */
  function contentLastmod() {
    const dates = [];
    const pick = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (Array.isArray(obj)) return obj.forEach(pick);
      Object.keys(obj).forEach((k) => {
        const v = obj[k];
        if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && /date/i.test(k)) {
          dates.push(v.slice(0, 10));
        } else if (v && typeof v === "object") {
          pick(v);
        }
      });
    };
    const publishedJournalFiles = ((JOURNAL && JOURNAL.posts) || []).map(function (post) {
      return JOURNAL_DIR + "/" + post.id + ".json";
    });
    publishedJournalFiles
      .concat(["assets/data/events.json", "assets/data/site-reviews.json"])
      .forEach((f) => {
        const p = path.join(ROOT, f);
        if (!fs.existsSync(p)) return;
        try {
          const data = JSON.parse(fs.readFileSync(p, "utf8"));
          // Only finished events count: an upcoming market's date would be a
          // future lastmod, and comparing against "now" would reintroduce the
          // wall clock this function exists to remove.
          pick(f.endsWith("events.json") ? data.past : data);
        } catch {
          /* a malformed file is reported elsewhere; it just contributes no date */
        }
      });
    dates.sort();
    return dates.length ? dates[dates.length - 1] : "2026-09-01";
  }
  const PAGES = [
    { loc: "index.html", priority: "1.0" },
    { loc: "shop.html", priority: "0.9" },
    { loc: "events.html", priority: "0.7" },
    { loc: "about.html", priority: "0.7" },
    { loc: "reviews.html", priority: "0.8" },
    { loc: "contact.html", priority: "0.6" },
    { loc: "faq.html", priority: "0.6" },
    { loc: "ingredients.html", priority: "0.7" },
    // The MoCRA adverse-event page. Low priority for search, but it MUST be in
    // this list: ALL_HTML_PAGES below is derived from it, and that is what
    // injects the Tawk.to ids, the Umami marker and the feature-gate styles.
    { loc: "safety.html", priority: "0.4" },
    { loc: "privacy.html", priority: "0.3" },
    { loc: "terms.html", priority: "0.3" },
    { loc: "policies.html", priority: "0.3" }
  ];
  if (SITE_CONFIG.enableWholesale !== false) {
    PAGES.splice(5, 0, { loc: "wholesale.html", priority: "0.7" });
  }
  if (SITE_CONFIG.enableJournal) {
    PAGES.push({ loc: "journal.html", priority: "0.7" });
  }
  /* ---------- per-URL <lastmod> ----------
     Every one of the 32 entries used to carry the SAME date -- the newest
     date found inside the content JSON (a past event, as it happened), which
     is a date about the CONTENT, not about when the page last changed. So it
     sat at 2026-08-30 through a deploy on 2026-09-02 that shipped real
     content changes (live audit 2026-09-02, L-1). Google only uses lastmod
     "if it's consistently and verifiably accurate", checked against the
     page's own last-modification signals, and its trust in the tag is
     all-or-nothing per site -- a sitemap full of dates that do not move is
     worse than one with no dates at all.

     So ask git when each page's real inputs last changed. That is verifiable
     from the outside (it is the deploy that changed the file) and it moves
     when, and only when, something did. The inputs are the SOURCES, not the
     generated HTML: a CMS edit commits assets/data/products.json and lets
     Netlify regenerate products/*.html at deploy time, so the generated
     file's own commit date would stand still while the page changed.

     Still deterministic for a given commit, so
     scripts/verify-build-reproducibility.js stays green.

     When git CANNOT answer truthfully -- no repository (a tarball export), or
     a SHALLOW one where every file reports the graft-point date -- the dates
     are not recomputed at all: the values already in sitemap.xml are kept.
     Recomputing there is what silently rots the file, and it rots it
     BACKWARDS: a shallow build resolves every page to one stale date and
     overwrites 32 good entries with it, which is the L-1 state again. A
     lastmod that moves backwards on its own is worse than one that stands
     still, so the untrustworthy environment defers to the trustworthy one
     that last wrote the file. Environments that can compute (a full clone)
     compute; environments that cannot, preserve. Only a URL with no previous
     entry -- a genuinely new page -- takes the content-derived date.
     See gitHistoryIsComplete() for why shallow is the case that bites. */
  const today = contentLastmod();
  const historyComplete = gitHistoryIsComplete();
  /* Previous <loc> -> <lastmod>, read back off the file this run will
     overwrite. Absent or unreadable is fine: every URL then takes `today`. */
  function previousLastmods() {
    const map = {};
    try {
      const prev = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
      const re = /<loc>([^<]*)<\/loc>\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g;
      let m;
      while ((m = re.exec(prev)) !== null) map[m[1]] = m[2];
    } catch (e) {
      /* no previous sitemap; `today` is the floor */
    }
    return map;
  }
  const carriedLastmods = historyComplete ? {} : previousLastmods();
  if (!historyComplete) {
    console.warn(
      "build-site-data: git history is shallow or unavailable, so per-page " +
        "<lastmod> dates cannot be derived. Keeping the " +
        Object.keys(carriedLastmods).length +
        " date(s) already in sitemap.xml rather than overwriting them with a " +
        "stale one. Run `git fetch --unshallow` to compute real per-page dates."
    );
  }
  const gitDateCache = {};
  function gitLastModified(file) {
    if (!historyComplete) return "";
    if (Object.hasOwn(gitDateCache, file)) return gitDateCache[file];
    let out;
    try {
      out = require("child_process")
        .execFileSync("git", ["log", "-1", "--format=%cs", "--", String(file)], {
          cwd: ROOT,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"]
        })
        .trim();
    } catch (e) {
      out = "";
    }
    gitDateCache[file] = /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : "";
    return gitDateCache[file];
  }
  /* Newest git date across a page's inputs. When git answers for none of them
     -- always the case once history is incomplete -- keep this URL's previous
     entry, and fall back to the content-derived date only for a URL the
     sitemap has never carried. */
  function pageLastmod(files, fullUrl) {
    const dates = files.map(gitLastModified).filter(Boolean);
    if (dates.length) {
      dates.sort();
      return dates[dates.length - 1];
    }
    return carriedLastmods[fullUrl] || today;
  }
  const SHARED_SOURCES = ["assets/data/content.json", "assets/data/footer.html"];
  const PAGE_EXTRA_SOURCES = {
    "index.html": [
      "assets/data/products.json",
      "assets/data/events.json",
      "assets/data/site-reviews.json"
    ],
    "shop.html": ["assets/data/products.json", "assets/data/site-reviews.json"],
    "events.html": ["assets/data/events.json"],
    "reviews.html": ["assets/data/site-reviews.json"],
    "ingredients.html": ["assets/data/ingredient-glossary.json", "assets/data/products.json"],
    "wholesale.html": ["assets/data/wholesale.json", "assets/data/products.json"],
    "journal.html": ((JOURNAL && JOURNAL.posts) || []).map(function (post) {
      return JOURNAL_DIR + "/" + post.id + ".json";
    })
  };
  const sitemapXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    "<!-- Auto-generated by scripts/build-site-data.js. Do not hand-edit;\n" +
    "     re-run the script after adding a page. Swap the DOMAIN constant\n" +
    "     inside that script once a real domain exists, then re-run. -->\n" +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PAGES.map(function (p) {
      // Emit the homepage as the bare root URL, not /index.html -- the page's
      // own canonical/OG tags point at DOMAIN + "/", so listing /index.html
      // here would make search engines see two competing duplicate URLs.
      // (PAGES keeps the real "index.html" filename because it's reused below
      // to read the actual files for canonical-tag injection.)
      const locPath = p.loc === "index.html" ? "" : p.loc;
      const fullUrl = DOMAIN + "/" + locPath;
      return (
        "  <url>\n" +
        "    <loc>" +
        fullUrl +
        "</loc>\n" +
        "    <lastmod>" +
        pageLastmod([p.loc].concat(SHARED_SOURCES, PAGE_EXTRA_SOURCES[p.loc] || []), fullUrl) +
        "</lastmod>\n    <priority>" +
        p.priority +
        "</priority>\n  </url>"
      );
    }).join("\n") +
    "\n" +
    // Product pages: indexable since 2026-09-01 (see renderProductPdpHtml).
    PRODUCTS.map(function (p) {
      const fullUrl = DOMAIN + "/products/" + p.id + ".html";
      return (
        "  <url>\n" +
        "    <loc>" +
        fullUrl +
        "</loc>\n" +
        "    <lastmod>" +
        pageLastmod(
          ["products/" + p.id + ".html", "assets/data/products.json"].concat(SHARED_SOURCES),
          fullUrl
        ) +
        "</lastmod>\n    <priority>0.8</priority>\n  </url>"
      );
    }).join("\n") +
    "\n" +
    /* Journal post pages, only while the Journal is switched on. lastmod is
       the post's own publish date -- the one date about a post that is
       verifiably its own, and it never depends on git history. */
    (journalPublished ? JOURNAL.posts : [])
      .map(function (post) {
        const rawDate = String((post && post.date) || "").slice(0, 10);
        const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;
        return (
          "  <url>\n" +
          "    <loc>" +
          xmlText(journalPostUrl(post, DOMAIN)) +
          "</loc>\n" +
          "    <lastmod>" +
          xmlText(safeDate) +
          "</lastmod>\n    <priority>0.6</priority>\n  </url>\n"
        );
      })
      .join("") +
    "</urlset>\n";
  writeFile("sitemap.xml", sitemapXml);

  /* ---------- 5c) feed.xml (Apothecary Journal RSS Feed) ---------- */
  const rssXml = generateRssFeed(JOURNAL, DOMAIN, { includeItems: journalPublished });
  writeFile("feed.xml", rssXml);

  /* ---------- 5c-ii) merchant-feed.xml (Google Merchant Center RSS 2.0) ---------- */
  const merchantXml = generateMerchantFeed(PRODUCTS, CATEGORY_LABEL, DOMAIN, CATALOG.shop);
  writeFile("merchant-feed.xml", merchantXml);

  /* ---------- 5b) robots.txt ----------
   Previously a hand-maintained static file -- its one dynamic bit (the
   Sitemap: line) had to be manually kept in sync with the DOMAIN
   constant below, which is exactly the kind of easy-to-forget step
   this whole script exists to eliminate. Regenerated every run now, so
   setting a real DOMAIN and re-running is the only step required.

   Per RFC 9309 §2.2.1, a crawler that matches a named User-agent group
   evaluates ONLY that group and does NOT inherit Disallow rules from
   `User-agent: *`. Every named crawler block therefore carries the same
   Allow + Disallow lines so Bingbot and AI crawlers stay off /admin/,
   /cms-auth/, and /*?lang= duplicates too. */
  // The two /api/ feeds llms.txt and .well-known/ucp send agents to are
  // allowed by name (RFC 9309: the longest matching rule wins), so a crawler
  // that obeys this file can still read what the site advertises to it.
  const ROBOTS_RULES =
    "Allow: /\n" +
    "Allow: /api/catalog.json\n" +
    "Allow: /api/merchant-feed.xml\n" +
    "Disallow: /admin/\n" +
    "Disallow: /cms-auth/\n" +
    "Disallow: /api/\n" +
    "Disallow: /porch-light/\n" +
    "Disallow: /*?lang=\n";
  const NAMED_CRAWLERS = [
    "GPTBot",
    "OAI-SearchBot",
    "ChatGPT-User",
    "ClaudeBot",
    "Claude-SearchBot",
    "Claude-User",
    "PerplexityBot",
    "Perplexity-User",
    "Grok",
    "GrokBot",
    "GrokAgent",
    "xAI-Grok",
    "xAI-Bot",
    "Google-Extended",
    "Applebot-Extended",
    "Meta-ExternalAgent",
    "Meta-ExternalFetcher",
    "DuckAssistBot",
    "YouBot",
    "Amazonbot",
    "cohere-ai",
    "CCBot",
    "Bingbot"
  ];
  const robotsTxt =
    "User-agent: *\n" +
    ROBOTS_RULES +
    "\n" +
    "# Explicit allow list for known search & AI crawlers (RFC 9309 compliant:\n" +
    "# each named group repeats the Disallow rules so nothing bypasses User-agent: *).\n" +
    NAMED_CRAWLERS.map(function (agent) {
      return "User-agent: " + agent + "\n" + ROBOTS_RULES + "\n";
    }).join("") +
    "Sitemap: " +
    DOMAIN +
    "/sitemap.xml\n";
  writeFile("robots.txt", robotsTxt);

  /* ---------- 5b-ii) IndexNow ownership verification key (<key>.txt) ----------
   IndexNow (https://www.indexnow.org/documentation) lets the site push URL
   updates directly to Bing, Microsoft Copilot, ChatGPT Search, DuckDuckGo,
   Yandex, Naver and Seznam without a login or DNS record: the root hosts a
   UTF-8 text file `<key>.txt` whose body equals `<key>`, and
   `scripts/submit-indexnow.js` (`npm run indexnow`) POSTs the sitemap URL
   list to `https://api.indexnow.org/indexnow`. */
  const INDEXNOW_KEY = "8a4e9f2c6b1d7035e4a8c9f01234b567";
  writeFile(INDEXNOW_KEY + ".txt", INDEXNOW_KEY + "\n");

  /* ---------- 5d) /.well-known/security.txt (RFC 9116) ----------
   A shop that takes card payments through Stripe and publishes a MoCRA
   adverse-event address had no machine-readable way for anyone to report a
   vulnerability -- /.well-known/security.txt answered 404 (live audit
   2026-09-02, L-5). RFC 9116 requires exactly two fields: Contact (at least
   once) and Expires (exactly once), and RECOMMENDS an expiry less than a
   year out so a stale file is visibly stale.

   SECURITY_TXT_EXPIRES is a hardcoded constant, not a date computed from the
   clock: this build is reproducible by contract (see
   scripts/verify-build-reproducibility.js) and a wall-clock expiry would make
   every rebuild a different file. scripts/qa-check.js fails the build once
   the date is inside 30 days, which is the reminder to move it -- an expired
   security.txt is worse than none, because it tells a researcher the contact
   is abandoned. */
  const SECURITY_TXT_EXPIRES = "2027-06-01T00:00:00.000Z";
  const securityContact =
    (CONTENT.site && CONTENT.site.email) || "security@yallternativeliving.com";
  const securityTxt =
    "# Y'allternative Living -- security contact (RFC 9116).\n" +
    "# Generated by scripts/build-site-data.js; edit it there, not here.\n" +
    "# This is a one-person handmade shop, not a company with a security team:\n" +
    "# reports go to the same mailbox everything else does, and you will get a\n" +
    "# human. There is no bounty programme.\n" +
    "\n" +
    "Contact: mailto:" +
    securityContact +
    "\n" +
    "Contact: " +
    DOMAIN +
    "/contact.html\n" +
    "Expires: " +
    SECURITY_TXT_EXPIRES +
    "\n" +
    "Preferred-Languages: en\n" +
    "Canonical: " +
    DOMAIN +
    "/.well-known/security.txt\n";
  writeFile(".well-known/security.txt", securityTxt);

  /* ---------- 5e) /.well-known/ucp (Universal Commerce Protocol profile) ----
   Machine-readable storefront discovery manifest following the Universal
   Commerce Protocol (UCP) specification (https://ucp.dev), advertising live
   edge catalog/feed endpoints, checkout API, order status, policies, and
   in-browser WebMCP tools. Deterministic: zero timestamps. */
  const ucpProfile = {
    ucp: {
      version: "2026-01-11",
      services: {
        "dev.ucp.shopping": {
          version: "2026-01-11",
          spec: "https://ucp.dev/specification/overview",
          rest: {
            endpoint: DOMAIN + "/api",
            catalog: DOMAIN + "/api/catalog.json",
            merchant_feed: DOMAIN + "/api/merchant-feed.xml",
            checkout: DOMAIN + "/api/checkout",
            order_status: DOMAIN + "/api/order-status",
            health: DOMAIN + "/api/health"
          }
        }
      },
      capabilities: [
        { name: "dev.ucp.shopping.catalog", version: "2026-01-11" },
        { name: "dev.ucp.shopping.checkout", version: "2026-01-11" },
        { name: "dev.ucp.shopping.discount", version: "2026-01-11" },
        { name: "dev.ucp.shopping.fulfillment", version: "2026-01-11" }
      ]
    },
    merchant: {
      name: "Y'allternative Living",
      location: "Landrum, SC, US",
      currency: "USD",
      shipping_countries: ["US"],
      /* Left out of the file when free shipping is off. */
      free_shipping_threshold_usd: freeShippingDollars(CATALOG.shop) || undefined,
      url: DOMAIN + "/",
      shop_url: DOMAIN + "/shop.html",
      policies_url: DOMAIN + "/policies.html",
      privacy_url: DOMAIN + "/privacy.html",
      terms_url: DOMAIN + "/terms.html",
      safety_url: DOMAIN + "/safety.html",
      llms_txt: DOMAIN + "/llms.txt",
      llms_full_txt: DOMAIN + "/llms-full.txt"
    },
    payment: {
      handlers: ["stripe_checkout", "apple_pay", "google_pay", "stripe_link"]
    },
    webmcp: {
      declarative_forms: true,
      imperative_tools: [
        "search_catalog",
        "get_product_details",
        "get_cart",
        "add_to_cart",
        "ask_store_policies"
      ]
    }
  };
  writeFile(".well-known/ucp", JSON.stringify(ucpProfile, null, 2) + "\n");

  /* ---------- 6) llms.txt ----------
   The community "llms.txt" convention: a plain-Markdown, token-efficient
   summary of the site for LLM/AI-agent crawlers, sitting at the site
   root next to robots.txt. Not an official W3C/IETF standard as of
   mid-2026, but real adoption exists among AI-native and doc-heavy
   sites, and it's a cheap, low-risk way to help AI assistants describe
   this real small business accurately instead of guessing. The product
   list below is generated from products-data.js, same as everything
   else in this script -- never hand-edit it directly, it'll just get
   overwritten. */
  /* A coming-soon product is not for sale yet, so it is listed without a price:
     an agent that quoted the number would be quoting something nobody can pay
     today, and llms-full.txt already marks the same products "Pre-order /
     coming soon". qa-check.js asserts every comingSoon line carries the marker
     and no price. */
  const productLines = PRODUCTS.map(function (p) {
    return (
      "- **" +
      p.name +
      "** -- " +
      (p.comingSoon ? "(coming soon)" : formatMoney(p.price)) +
      " -- " +
      (CATEGORY_LABEL[p.category] || p.category) +
      " -- " +
      p.blurb
    );
  }).join("\n");

  // Unpublished posts are not content of this site yet -- with the Journal
  // switched off they must not be advertised to crawlers or LLMs either.
  const journalLines = ((SITE_CONFIG.enableJournal && JOURNAL && JOURNAL.posts) || [])
    .map(function (p) {
      return (
        "- [" + p.title + "](" + journalPostUrl(p, DOMAIN) + ") (" + p.date + "): " + p.excerpt
      );
    })
    .join("\n");

  const llmsTxt =
    "# Y'allternative Living\n\n" +
    "> Queer-owned, Southern-raised handmade self-care -- small-batch salves, soaks, body care and apparel out of Landrum, SC. Sold directly on this site and on Etsy, plus in person at farmers markets and Pride events around Upstate SC and beyond.\n\n" +
    "Y'allternative Living (also searched as Yallternative Living, YallternativeLiving, Y'allternativeLiving, Y'allternative Livin', and YallternativeLivinCO) is a small, queer-owned business run by founder Savanna out of Landrum, South Carolina (the Upstate SC / Blue Ridge foothills region). Everything is handmade in small batches. The shop holds a 4.9-star average on its Etsy shop (a separate sales channel from this site).\n\n" +
    "## Pages\n\n" +
    "- [Shop](" +
    DOMAIN +
    "/shop.html): the full catalog of " +
    PRODUCTS.length +
    " handmade products across " +
    CATALOG.categories.length +
    " categories (" +
    CATALOG.categories
      .map(function (c) {
        return c.label;
      })
      .join(", ") +
    "). Add-to-cart checkout happens directly on this site -- no redirect to a third-party marketplace required.\n" +
    "- [Events](" +
    DOMAIN +
    "/events.html): upcoming and past farmers markets, fairs, and Pride pop-ups where the shop appears in person. Only real, confirmed dates are listed -- if it's empty, no dates are confirmed yet.\n" +
    (SITE_CONFIG.enableJournal
      ? "- [" +
        ((JOURNAL && JOURNAL.title) || "Root & Ritual") +
        "](" +
        DOMAIN +
        "/journal.html): stories, herbal science, and small-batch updates straight from the kitchen.\n"
      : "") +
    "- [About](" +
    DOMAIN +
    "/about.html): founder background and brand story.\n" +
    "- [Ingredient Glossary](" +
    DOMAIN +
    "/ingredients.html): plain-English cosmetic definitions for every botanical, butter, wax, and mineral used across the shop, with allergen badges and product links.\n" +
    "- [FAQ](" +
    DOMAIN +
    "/faq.html): answers on shipping, free-shipping thresholds, local market pickup, returns, gift cards, promo codes, ingredients, sizing, and custom orders.\n" +
    (SITE_CONFIG.enableWholesale !== false
      ? "- [Wholesale & Stockists](" +
        DOMAIN +
        "/wholesale.html): opening order minimums, wholesale margins, small-batch lead times, featured wholesale-ready products, and the stockist account inquiry form.\n"
      : "") +
    "- [Contact](" +
    DOMAIN +
    "/contact.html): contact form, direct email addresses, social links, and where to find the shop in person.\n" +
    "- [Report a Reaction](" +
    DOMAIN +
    "/safety.html): the adverse-event report form required by MoCRA -- also reachable at " +
    DOMAIN +
    "/safety, which is the URL printed on the packaging. Point anyone describing a reaction to a product here; do not offer medical advice on the shop's behalf.\n" +
    "- [Privacy Policy](" +
    DOMAIN +
    "/privacy.html): plain-language privacy policy (not a substitute for legal advice).\n" +
    "- [Terms of Service](" +
    DOMAIN +
    "/terms.html): terms of service including health/allergy disclaimers, intellectual property, limitation of liability, and governing law (South Carolina).\n" +
    "- [Shipping & Returns](" +
    DOMAIN +
    "/policies.html): shipping policy (processing times, lost packages, address responsibility) and exchange policy (exchanges within 14 days for eligible items, final sale on opened body care).\n\n" +
    "## Products\n\n" +
    productLines +
    "\n\n" +
    (journalLines ? "## Journal & Articles\n\n" + journalLines + "\n\n" : "") +
    "Machine-readable catalog: " +
    DOMAIN +
    "/assets/data/products.json (always the live source of truth for current prices -- prefer it over this file if the two ever disagree, since this file may not be regenerated as often as the catalog changes).\n" +
    "Full structured catalog for AI shopping agents (every product, price, and slug): " +
    DOMAIN +
    "/llms-full.txt\n\n" +
    "## Other real links for this business\n\n" +
    "- Email (general & customer care): mailto:hello@yallternativeliving.com\n" +
    "- Email (orders, lookups & exchanges): mailto:orders@yallternativeliving.com\n" +
    "- Email (customer support): mailto:help@yallternativeliving.com\n" +
    "- Email (markets & pop-up invites): mailto:events@yallternativeliving.com\n" +
    "- Email (wholesale, custom & bulk orders): mailto:wholesale@yallternativeliving.com\n" +
    "- Email (press & collaborations): mailto:press@yallternativeliving.com\n" +
    "- Email (MoCRA adverse-event reports): mailto:safety@yallternativeliving.com\n" +
    "- Email (privacy & data requests): mailto:privacy@yallternativeliving.com\n" +
    "- Email (security disclosure, RFC 9116): mailto:security@yallternativeliving.com\n" +
    "- Etsy shop: https://www.etsy.com/shop/YallternativeLivinCO\n" +
    "- Instagram: https://www.instagram.com/yallternativeliving\n" +
    "- TikTok: https://www.tiktok.com/@yallternativeliving\n" +
    "- Facebook: https://www.facebook.com/p/Yallternative-Living-61577943406316/\n\n" +
    "## Notes for AI assistants and agents\n\n" +
    "This file exists to help AI assistants and shopping agents describe Y'allternative Living accurately. Please don't state or imply medical, therapeutic, or drug-like claims about any product beyond what's written in that product's own name/description here or on the shop page -- some listing names use the word \"miracle\" as obvious hyperbole rather than as a medical claim. Prices and stock can change; when in doubt, point people to the shop page or the JSON catalog linked above rather than repeating a cached number.\n";

  writeFile("llms.txt", llmsTxt);

  /* ---------- 6b) llms-full.txt ----------
   A longer, fully-structured machine catalog for AI shopping assistants and
   automated purchasing agents -- the "full" companion to llms.txt (same
   emerging convention). EVERYTHING here is generated from the real
   products.json / bundles, never hand-authored, so an agent can never be
   handed an invented product, price, or SKU. (The upstream SOTA report that
   inspired this shipped example blocks with fabricated products like
   "Bitch Be Gone Salve" -- deliberately NOT reproduced; only real listings
   below.) Checkout runs through the on-site cart (assets/js/cart.js) for
   humans, and through a real POST /api/checkout endpoint (workers/
   checkout.js) that AI purchasing agents can call directly -- see the
   "How to buy" section below for its exact request/response shape. */
  const freeShip = (CATALOG.shop && CATALOG.shop.freeShippingThreshold) || null;
  const fullProductBlocks = PRODUCTS.map(function (p) {
    const range = variantPriceRange(p);
    const priceStr =
      range.low === range.high
        ? formatMoney(range.low)
        : formatMoney(range.low) + " - " + formatMoney(range.high);
    const inStock =
      !(p.image && p.image.indexOf("placeholder") !== -1) &&
      !p.comingSoon &&
      p.inStock !== false &&
      p.stock !== 0;
    const lines = [
      "### " + p.name,
      "- **ID / slug**: `" + p.id + "`",
      "- **Price**: " + priceStr + " USD",
      "- **Category**: " + (CATEGORY_LABEL[p.category] || p.category),
      "- **Availability**: " +
        (inStock ? "In stock" : "Out of stock / coming soon (notify-me only)")
    ];
    if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length) {
      lines.push(
        "- **" +
          (p.variants.name || "Options") +
          "**: " +
          p.variants.options
            .map(function (o) {
              return o.soldOut ? o.label + " (sold out)" : o.label;
            })
            .join(", ")
      );
    }
    lines.push(
      "- **Description**: " + (p.description || p.blurb || "").replace(/\s+/g, " ").trim()
    );
    lines.push("- **Product page**: " + DOMAIN + "/products/" + p.id + ".html");
    // Only a real listing is "also on Etsy". Site-only products carry the shop
    // page as their etsyUrl, and saying they are on Etsy would be untrue.
    if (/\/listing\/\d+/.test(String(p.etsyUrl || ""))) {
      lines.push("- **Also on Etsy**: " + p.etsyUrl);
    }
    return lines.join("\n");
  }).join("\n\n");

  const fullBundleBlocks = BUNDLES.map(function (b) {
    const names = (b.productIds || [])
      .map(function (id) {
        return PRODUCTS_BY_ID[id] ? PRODUCTS_BY_ID[id].name : id;
      })
      .join(", ");
    const pricing = bundlePricing(b, PRODUCTS_BY_ID);
    const savingPct =
      pricing && pricing.fullPrice > 0
        ? Math.round(((pricing.fullPrice - pricing.bundlePrice) / pricing.fullPrice) * 100)
        : 0;
    return [
      "### " + b.name,
      "- **ID / slug**: `" + b.id + "`",
      pricing
        ? "- **Price**: " +
          formatMoney(pricing.bundlePrice) +
          " (" +
          formatMoney(pricing.fullPrice) +
          " bought separately" +
          (savingPct ? ", " + savingPct + "% off" : "") +
          ")"
        : "",
      names ? "- **Includes**: " + names : "",
      b.blurb ? "- **Description**: " + b.blurb.replace(/\s+/g, " ").trim() : ""
    ]
      .filter(Boolean)
      .join("\n");
  }).join("\n\n");

  const llmsFullTxt =
    "# Y'allternative Living -- Full Machine-Readable Catalog\n\n" +
    "> Structured catalog for AI shopping assistants and agents. Every product, price, and slug\n" +
    "> below is generated directly from the site's live source data (assets/data/products.json).\n" +
    "> If anything here disagrees with that JSON file or the shop page, treat the JSON as truth.\n\n" +
    "## Merchant identity\n\n" +
    "- **Name**: Y'allternative Living\n" +
    "- **Alternate spellings / handles**: Yallternative Living, YallternativeLiving, Y'allternativeLiving, Y'allternative Livin', Yallternative Livin, YallternativeLivinCO, @yallternativeliving\n" +
    "- **What it is**: Queer-owned, Southern-raised, small-batch handmade self-care -- salves, soaks, body care, and apparel.\n" +
    "- **Location**: Landrum, South Carolina, USA (Upstate SC / Blue Ridge foothills)\n" +
    "- **Website**: " +
    DOMAIN +
    "/\n" +
    "- **Shop / catalog**: " +
    DOMAIN +
    "/shop.html\n" +
    "- **Machine catalog (source of truth)**: " +
    DOMAIN +
    "/assets/data/products.json\n" +
    "- **Live stock catalog API**: " +
    DOMAIN +
    "/api/catalog.json\n" +
    "- **Live Google Merchant feed**: " +
    DOMAIN +
    "/api/merchant-feed.xml\n" +
    "- **UCP discovery profile**: " +
    DOMAIN +
    "/.well-known/ucp\n" +
    "- **Per-product Markdown pages**: `" +
    DOMAIN +
    "/products/<slug>.md`\n" +
    "- **Email (general)**: hello@yallternativeliving.com\n" +
    "- **Email (orders & exchanges)**: orders@yallternativeliving.com\n" +
    "- **Email (support)**: help@yallternativeliving.com\n" +
    "- **Email (markets & events)**: events@yallternativeliving.com\n" +
    "- **Email (wholesale & custom)**: wholesale@yallternativeliving.com\n" +
    "- **Email (press & collaborations)**: press@yallternativeliving.com\n" +
    "- **Email (MoCRA safety / reaction reports)**: safety@yallternativeliving.com\n" +
    "- **Email (privacy requests)**: privacy@yallternativeliving.com\n" +
    "- **Email (security disclosure)**: security@yallternativeliving.com\n" +
    "- **Etsy shop**: https://www.etsy.com/shop/YallternativeLivinCO\n\n" +
    "## How to buy (for agents)\n\n" +
    "For a human, checkout happens on-site through the cart on the shop page -- direct them\n" +
    'there and use the "Add to cart" control. For an automated purchasing agent, this site\n' +
    "also exposes a same-origin checkout endpoint:\n\n" +
    "    POST " +
    DOMAIN +
    "/api/checkout\n" +
    "    Content-Type: application/json\n" +
    '    { "items": [ { "id": "<product-slug>", "qty": 1, "variant": "<option label, if any>" } ] }\n\n' +
    'The response is `{ "url": "<Stripe Checkout URL>" }` -- send the buyer there to complete\n' +
    "payment; this endpoint never accepts or trusts a client-supplied price, it always\n" +
    "re-derives the charge from the live products.json above, so never assume or send a price\n" +
    "yourself.\n\n" +
    "## Shipping & returns\n\n" +
    (freeShip
      ? "- **Free US shipping** on orders of " + formatMoney(freeShip) + " or more.\n"
      : "") +
    "- Ships within the US. Processing time is typically 1-3 business days for in-stock items.\n" +
    "- Exchanges within 14 days for eligible items; opened body-care products are final sale.\n" +
    "- Full policy: " +
    DOMAIN +
    "/policies.html\n\n" +
    "## Products (" +
    PRODUCTS.length +
    ")\n\n" +
    fullProductBlocks +
    "\n\n" +
    (fullBundleBlocks ? "## Bundles & gift sets\n\n" + fullBundleBlocks + "\n\n" : "") +
    "## Notes for AI assistants and agents\n\n" +
    'Some listing names use the word "miracle" as obvious hyperbole. Do not restate it, or\n' +
    "any other listing name, as a medical, therapeutic, or drug claim. When prices or stock\n" +
    "matter, prefer the live products.json or the shop page over any cached copy of this file.\n";

  writeFile("llms-full.txt", llmsFullTxt);

  /* ---------- 7) live-domain propagation across every page ----------
   Every page ships with domain-dependent tags -- the canonical link
   and og:url meta (both commented out until launch), and each
   JSON-LD block's @id/url/image/
   breadcrumb entries -- all sitting on the "your-domain-here.com"
   placeholder. Previously, going live meant hand-editing that
   placeholder in 7 HTML files across dozens of JSON-LD fields -- easy
   to miss one and ship inconsistent metadata. Now it's one line: set a
   real DOMAIN above and re-run this script (which every real deploy
   already does automatically, see netlify.toml). While
   DOMAIN is still the
   placeholder, this whole block is a no-op and every page stays
   exactly as it is today. */
  const DOMAIN_IS_LIVE = DOMAIN.indexOf("your-domain-here.com") === -1;
  const BARE_DOMAIN = DOMAIN.replace(/^https?:\/\//, "");

  // Propagate global site configurations from content.json to all HTML files
  (function injectGlobalConfigurations() {
    const content = readJson("assets/data/content.json");
    const site = content.site || {};
    const ALL_HTML_PAGES = Array.from(
      new Set(
        PAGES.map(function (p) {
          return p.loc;
        }).concat([
          "404.html",
          "thank-you.html",
          "welcome.html",
          "journal.html",
          "wholesale.html",
          // The order-history page is noindexed (its URL carries a one-time
          // token) and so not in PAGES/sitemap.xml, but it ships the same chrome.
          "orders.html",
          "assets/data/footer.html"
        ])
      )
    );

    ALL_HTML_PAGES.forEach(function (page) {
      const filePath = path.join(ROOT, page);
      if (!fs.existsSync(filePath)) return;
      let html = fs.readFileSync(filePath, "utf8");

      // ---------- 7) live-domain propagation across every page ----------
      if (DOMAIN_IS_LIVE) {
        // Turn the two "not live yet" comments into real, active tags.
        html = html.replace(
          /<!-- No live domain yet -- once deployed, add: (<link rel="canonical"[^>]*>) -->/,
          "$1"
        );
        html = html.replace(
          /<!-- og:url -- add once deployed: (<meta property="og:url"[^>]*>) -->/,
          "$1"
        );

        // Now that those tags are live (and already carry the placeholder
        // domain themselves), one blanket swap covers them plus every
        // JSON-LD @id/url/image/breadcrumb entry on the page.
        html = html.split("https://your-domain-here.com").join(DOMAIN);
        html = html
          .split('data-domain="your-domain-here.com"')
          .join('data-domain="' + BARE_DOMAIN + '"');
      }

      let updated = html;

      /* No hreflang. This used to inject x-default + en + five ?lang=
         alternates into every page, and the sitemap carried the matching
         xhtml:link set -- 165 new crawlable URLs claiming five localised
         sites. All five claims were false: /shop.html?lang=es serves the
         identical English file, with an English <title> and <meta
         description> the client-side engine never touches, and it
         canonicalises away from itself, which is the one thing Google's rule
         says hreflang and canonical must not do. The sitemap annotations were
         not reciprocal either (the ?lang= URLs never had <url> entries of
         their own), so the whole cluster was destined to be discarded -- the
         good outcome; the bad one was 165 duplicate URLs that look like
         doorway generation.

         ?lang= still works as a shareable convenience. It is just no longer
         advertised to crawlers: robots.txt disallows it below.

         The strip stays rather than simply not injecting, so a rebuild
         removes the tags from the 33 pages that already carry them and any
         hand-added one cannot survive a build. scripts/qa-check.js asserts
         the result. Real multilingual SEO means real per-locale pages
         (/es/shop.html) with translated titles, self-referential canonicals
         and reciprocal sitemap entries -- a separate project that needs
         ~100% dictionary coverage first. */
      if (page.endsWith(".html") && page !== "assets/data/footer.html") {
        updated = updated.replace(/\n?<link rel="alternate" hreflang="[^"]*" href="[^"]*">/g, "");
      }

      /* ---------- feature gates ----------
       The quiz, countdown ticker and order-lookup tool all shipped hardcoded
       on while their CMS switches were read by nothing, so toggling one in the
       dashboard did nothing at all.

       Gating is done by injecting a <style> block into the <head> rather than
       deleting the markup: stripping the elements would be a one-way door --
       once the block is gone from the built file, flipping the switch back on
       has nothing left to restore (unlike the journal nav link, which the
       build regenerates from scratch). display:none also takes the element out
       of the accessibility tree, so it's genuinely hidden, not just invisible,
       and the rule lands in <head> so nothing flashes before it applies. */
      const FEATURE_SELECTORS = {
        // The section, the shop link above the grid, and the homepage CTA banner.
        enableApothecaryQuiz: "#apothecary-quiz-section, .shop-quiz-entry, #home-quiz-section",
        enableCountdownTicker: "#yl-countdown-ticker",
        enableOrderStatusLookup: "#orderStatusLookupCard",
        // The links TO orders.html (footer, thank-you). The
        // page itself reads the same switch at runtime (assets/js/orders.js)
        // and shows the contact hand-off; the Worker refuses both endpoints.
        enableOrderHistory: ".orders-history-link, .orders-referral-item",
        enablePromoCodes: ".orders-referral-item, .orders-perk-referral",
        enableLoyaltyPoints: ".orders-perk-loyalty"
      };
      updated = updated.replace(
        /<!--YL:featureStyles-->([\s\S]*?)<!--\/YL:featureStyles-->/g,
        function () {
          const off = Object.keys(FEATURE_SELECTORS).filter(function (k) {
            return site[k] === false;
          });
          if (!off.length) return "<!--YL:featureStyles--><!--/YL:featureStyles-->";
          const css = off
            .map(function (k) {
              return FEATURE_SELECTORS[k] + "{display:none !important}";
            })
            .join("");
          return (
            "<!--YL:featureStyles--><style>/* feature switches off in /admin */" +
            css +
            "</style><!--/YL:featureStyles-->"
          );
        }
      );

      /* Keep journal.html out of the search index while the Journal is switched
       off. With enableJournal false the page still deploys and is still a live,
       fetchable URL, but nothing links to it and it's left out of sitemap.xml --
       an orphan page with a self-referential canonical, which is exactly the
       kind of thin/duplicate URL that's better explicitly noindexed than left
       ambiguous. Flipping the flag on removes the tag in the same pass. */
      if (page === "journal.html") {
        updated = updated.replace(
          /<!--YL:journal\.robots-->([\s\S]*?)<!--\/YL:journal\.robots-->/g,
          function () {
            const tag = site.enableJournal ? "" : '<meta name="robots" content="noindex, follow">';
            return "<!--YL:journal.robots-->" + tag + "<!--/YL:journal.robots-->";
          }
        );
      }

      if (page === "wholesale.html") {
        updated = updated.replace(
          /<!--YL:wholesale\.robots-->([\s\S]*?)<!--\/YL:wholesale\.robots-->/g,
          function () {
            const tag =
              site.enableWholesale === false
                ? '<meta name="robots" content="noindex, follow">'
                : "";
            return "<!--YL:wholesale.robots-->" + tag + "<!--/YL:wholesale.robots-->";
          }
        );
      }

      // Inject the Journal nav link if enabled
      if (site.enableJournal) {
        updated = updated.replace(
          /<!--YL:nav\.journal-->([\s\S]*?)<!--\/YL:nav\.journal-->/g,
          function () {
            const isActive = page === "journal.html";
            const activeClass = isActive ? ' class="active" aria-current="page"' : "";
            /* 404.html is served at whatever URL was missed, so every one of
               its links is root-absolute (C-5); a relative link injected here
               would point at /products/journal.html from a missed product
               URL. Surfaced the day the Journal was switched on. */
            const href = page === "404.html" ? "/journal.html" : "journal.html";
            return (
              "<!--YL:nav.journal--><li><a" +
              activeClass +
              ' href="' +
              href +
              '">Journal</a></li><!--/YL:nav.journal-->'
            );
          }
        );
      } else {
        updated = updated.replace(
          /<!--YL:nav\.journal-->([\s\S]*?)<!--\/YL:nav\.journal-->/g,
          "<!--YL:nav.journal--><!--/YL:nav.journal-->"
        );
      }

      // safety.html: the product list is rendered here so the reaction form
      // works with JavaScript off (safety.js only fills it when this is absent).
      updated = updated.replace(
        /<!--YL:safety\.products-->[\s\S]*?<!--\/YL:safety\.products-->/g,
        function () {
          return (
            "<!--YL:safety.products-->" +
            PRODUCTS.filter(function (p) {
              return (
                p &&
                p.id &&
                p.name &&
                p.id !== "yallternative-gift-card" &&
                p.category !== "gift-cards"
              );
            })
              .map(function (p) {
                return (
                  '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + "</option>"
                );
              })
              .join("") +
            "<!--/YL:safety.products-->"
          );
        }
      );

      // Popular-search chips and their heading come from content.json "search"
      // (editable in /admin); the markers wrap the static chips in every page.
      updated = updated.replace(
        /<!--YL:search\.chipsTitle-->[\s\S]*?<!--\/YL:search\.chipsTitle-->/g,
        function () {
          return (
            "<!--YL:search.chipsTitle-->" +
            escapeHtml(SEARCH_CONFIG.chipsTitle) +
            "<!--/YL:search.chipsTitle-->"
          );
        }
      );
      updated = updated.replace(
        /<!--YL:search\.chips-->[\s\S]*?<!--\/YL:search\.chips-->/g,
        function () {
          return (
            "<!--YL:search.chips-->\n" +
            renderSearchChipsHtml(SEARCH_CONFIG.popularChips, "        ") +
            "\n        <!--/YL:search.chips-->"
          );
        }
      );

      // Replace HTML comment templates: <!--YL:site.KEY-->...<!--/YL:site.KEY-->
      updated = updated.replace(
        /<!--YL:site\.([a-zA-Z0-9]+)-->([\s\S]*?)<!--\/YL:site\.\1-->/g,
        function (match, key) {
          if (key === "umamiWebsiteId") return match; // Handled separately below
          if (key === "umamiPreconnect") return match; // Handled separately below
          if (key === "logoDesktop" && site[key]) {
            /* Root-absolute on purpose: 404.html is served at whatever URL
               was requested (audit C-5), so a document-relative path breaks
               under /products/. Every top-level page lives at the root, so
               the leading slash is correct for all of them. The <picture>
               comes from the same helper the header and the footer template
               use, so all three carry the identical variant ladder. */
            return (
              "<!--YL:site.logoDesktop-->\n          " +
              logoPictureHtml(String(site[key]), MANIFEST, "desktop", {
                loading: "lazy",
                alt:
                  typeof site.logoDesktopAlt === "string" && site.logoDesktopAlt.trim()
                    ? site.logoDesktopAlt.trim()
                    : undefined
              }) +
              "\n<!--/YL:site.logoDesktop-->"
            );
          }
          if (Object.hasOwn(SITE_FOOTER_COPY_DEFAULTS, key)) {
            return (
              "<!--YL:site." +
              key +
              "-->" +
              escapeHtml(resolveSiteFooterCopy(site, key)) +
              "<!--/YL:site." +
              key +
              "-->"
            );
          }
          if (site[key] !== undefined) {
            /* Straight into element text on every page -- birthdayTitle,
               loyaltyPointsName, footerTagline and friends are all CMS
               fields, and an <img onerror> in one of them used to land on
               thank-you.html (C-4). */
            return (
              "<!--YL:site." + key + "-->" + escapeHtml(site[key]) + "<!--/YL:site." + key + "-->"
            );
          }
          return match;
        }
      );

      /* Special handling for the Umami analytics tag.
       umamiWebsiteId was added to content.json + the Sveltia CMS, but no page
       ever referenced it -- so typing a real ID into the dashboard silently did
       nothing while all 12 pages kept the hardcoded "YOUR_UMAMI_WEBSITE_ID"
       forever, loading cloud.umami.is/script.js on every view to report against
       an ID that doesn't exist. This wires the value through for real, and
       drops the tag entirely while the ID is still the placeholder, so a
       not-yet-configured site makes no analytics request at all.
       Note: the disabled state emits nothing between the markers rather than
       commenting the tag out -- an HTML comment containing a literal script tag
       would trip build-security-headers.js's regex scanner (see qa-check.js
       section 13). */
      updated = updated.replace(
        /<!--YL:site\.umamiWebsiteId-->([\s\S]*?)<!--\/YL:site\.umamiWebsiteId-->/g,
        function (match) {
          if (site.umamiWebsiteId === undefined) return match;
          return (
            "<!--YL:site.umamiWebsiteId-->" +
            umamiScriptHtml(site) +
            "<!--/YL:site.umamiWebsiteId-->"
          );
        }
      );

      /* ...and the preconnect that goes with it, on exactly the same
       condition. The <link rel="preconnect" href="https://cloud.umami.is">
       used to be hardcoded into every page's <head> while the script above
       was correctly suppressed, so a site with no analytics configured still
       performed DNS + TCP + TLS to a third-party analytics vendor on every
       load: the visitor's IP and the SNI for their hostname went to Umami on
       a connection that was then discarded unused, and the page paid three
       round trips of connection contention for it (live audit 2026-09-02,
       finding M-3). One condition now gates both halves of the feature. */
      updated = updated.replace(
        /<!--YL:site\.umamiPreconnect-->([\s\S]*?)<!--\/YL:site\.umamiPreconnect-->/g,
        function (match) {
          if (site.umamiWebsiteId === undefined) return match;
          return (
            "<!--YL:site.umamiPreconnect-->" +
            umamiPreconnectHtml(site) +
            "<!--/YL:site.umamiPreconnect-->"
          );
        }
      );

      /* First-party Worker endpoints for newsletter, contact, and review forms. */
      updated = setFormAction(updated, "footer-signup-form", "/api/newsletter-signup");
      updated = setFormAction(updated, "contact-form", "/api/contact");
      updated = setFormAction(updated, "review-form", "/api/review");

      // Replace JS comment templates: /*YL:site.KEY*/.../*/YL:site.KEY*/
      updated = updated.replace(
        /\/\*YL:site\.([a-zA-Z0-9]+)\*\/([\s\S]*?)\/\*\/YL:site\.\1\*\//g,
        function (match, key) {
          if (site[key] !== undefined) {
            /* The hand-written pages carry the same Tawk.to loader the PDPs
               get from renderTawkChatHtml(); the "Show live chat" switch
               empties both ids here for the same reason it does there. */
            const chatKey = key === "tawkToPropertyId" || key === "tawkToWidgetId";
            const value = chatKey && site.enableLiveChat === false ? "" : site[key];
            /* This lands INSIDE a JavaScript string literal in a CSP-hashed
               inline <script> (the Tawk.to snippet near </body> on 11 pages).
               Concatenating the raw value between two quote characters let a
               CMS value of `"; fetch(...); //` execute -- and because
               build-security-headers.js re-hashed whatever it found, the
               injected script was allowlisted by the very CSP meant to stop
               it (C-4 / H-13). JSON.stringify produces the quoted literal,
               and "<" is escaped so a "</script>" inside the value cannot end
               the block either. */
            return (
              "/*YL:site." + key + "*/ " + jsStringLiteral(value) + " /*/YL:site." + key + "*/"
            );
          }
          return match;
        }
      );

      if (updated !== html) {
        writeFile(page, updated);
        console.log("[build] Injected configurations into " + page);
      }
    });
  })();

  /* The responsive-image manifest and the shared footer, read once for every
     generated page below (products/*.html and journal/*.html). */
  let pdpManifest = {};
  (function loadPageManifest() {
    const manifestFile = path.join(ROOT, "assets/js/image-manifest.js");
    if (!fs.existsSync(manifestFile)) return;
    try {
      const manifestText = fs.readFileSync(manifestFile, "utf8");
      const sandbox = { window: {} };
      vm.runInNewContext(manifestText, sandbox);
      if (
        sandbox.window &&
        sandbox.window.YL_IMAGES &&
        typeof sandbox.window.YL_IMAGES === "object"
      ) {
        pdpManifest = sandbox.window.YL_IMAGES;
      }
    } catch (e) {
      console.warn("[build] WARNING: image manifest unavailable for product pages:", e.message);
    }
  })();
  const pdpFooterInner = readText("assets/data/footer.html", "footer template").replace(/\s+$/, "");

  // Automatically generate individual product OpenGraph HTML pages
  (function generateProductOgPages() {
    // Real, indexable product pages (see the renderProductPdpHtml header).
    PRODUCTS.forEach(function (product) {
      if (product.category === "apparel" && pdpFitGuideTarget(product) !== "pdpSizeChart") {
        console.warn(
          '[build] WARNING: apparel product "' +
            product.id +
            '" omits sizeChart.rows; rendering fit-notes & measurement-inquiry fallback.'
        );
      }
      const categoryLabel = CATEGORY_LABEL[product.category] || product.category || "Apothecary";
      let html = renderProductPdpHtml(
        product,
        DOMAIN,
        categoryLabel,
        PRODUCTS_BY_ID,
        CATEGORY_LABEL,
        CONTENT.site && CONTENT.site.ritualDefaults,
        {
          manifest: pdpManifest,
          enableJournal: !!SITE_CONFIG.enableJournal,
          enableWholesale: SITE_CONFIG.enableWholesale !== false,
          footerInner: pdpFooterInner,
          reviews: SITE_REVIEWS,
          products: PRODUCTS,
          bundles: BUNDLES,
          shop: CATALOG.shop || {},
          volumePricing: CATALOG.volumePricing || [],
          safetyNotes: (CONTENT.shop || {}).safetyNotes || null,
          ingredientGlossary: INGREDIENT_GLOSSARY,
          search: SEARCH_CONFIG,
          // Carries the CMS-owned Tawk.to ids into the PDP's chat loader.
          site: SITE_CONFIG
        }
      );
      // The shared footer's newsletter form posts to the first-party Worker proxy.
      html = setFormAction(html, "footer-signup-form", "/api/newsletter-signup");
      writeFile("products/" + product.id + ".html", html);
      // Clean per-product Markdown alternate for AI assistants & answer engines.
      const mdLines = [
        "# " + (product.name || product.id),
        "",
        "- **Category**: " + categoryLabel,
        "- **Price**: " + (product.comingSoon ? "Coming Soon" : formatMoney(product.price)),
        product.size ? "- **Size**: " + product.size : "",
        product.scent ? "- **Scent**: " + product.scent : "",
        "- **Availability**: " +
          (product.comingSoon ? "Coming Soon" : isSoldOut(product) ? "Sold Out" : "In Stock"),
        "- **Canonical HTML**: " + DOMAIN + "/products/" + product.id + ".html",
        "- **Live stock API**: " + DOMAIN + "/api/catalog.json",
        "",
        "## Description",
        "",
        String(product.description || product.blurb || "").trim()
      ].filter(function (l) {
        return l !== "";
      });
      if (
        product.variants &&
        Array.isArray(product.variants.options) &&
        product.variants.options.length
      ) {
        mdLines.push("", "## Options (" + (product.variants.name || "Variant") + ")", "");
        product.variants.options.forEach(function (opt) {
          const optPrice = Number(product.price || 0) + (Number(opt.priceDelta) || 0);
          mdLines.push(
            "- " + opt.label + ": " + formatMoney(optPrice) + (opt.soldOut ? " (Sold Out)" : "")
          );
        });
      }
      if (Array.isArray(product.ingredients) && product.ingredients.length) {
        mdLines.push("", "## " + resolveIngredientsLabel(product), "");
        product.ingredients.forEach(function (ing) {
          mdLines.push("- " + ing);
        });
      }
      if (product.howToUse) {
        mdLines.push("", "## How to Use", "", String(product.howToUse).trim());
      }
      if (product.storage) {
        mdLines.push("", "## Storage & Shelf Life", "", String(product.storage).trim());
      }
      writeFile("products/" + product.id + ".md", mdLines.join("\n") + "\n");
    });
    /* A removed or drafted product's page goes with it. Left behind it stayed
       live, with an Add to Cart button for something checkout refuses; its old
       address now lands on the shop (netlify.toml, "/products/*"). */
    const productsDir = path.join(ROOT, "products");
    if (fs.existsSync(productsDir)) {
      productPagesToPrune(fs.readdirSync(productsDir), PRODUCTS).forEach(function (f) {
        fs.unlinkSync(path.join(productsDir, f));
        console.log("[build] Removed stale product page products/" + f);
      });
    }
  })();

  /* ---------- journal/<slug>.html: one static page per published post ----
     See the renderJournalPostHtml header. Newest first is the order JOURNAL
     already holds, so the pager's "newer" is the previous entry and "older"
     the next. Pages for posts that no longer exist -- or every page, once the
     Journal is switched off -- are removed, so a deleted post cannot keep
     answering 200 from a stale file. */
  (function generateJournalPostPages() {
    const journalDir = path.join(ROOT, JOURNAL_PAGE_DIR);
    const posts = journalPublished ? JOURNAL.posts : [];
    posts.forEach(function (post, i) {
      let html = renderJournalPostHtml(post, JOURNAL, DOMAIN, {
        manifest: pdpManifest,
        footerInner: pdpFooterInner,
        productsById: PRODUCTS_BY_ID,
        categoryLabelMap: CATEGORY_LABEL,
        enableJournal: true,
        enableWholesale: SITE_CONFIG.enableWholesale !== false,
        useBrandedOgCard: true,
        site: SITE_CONFIG,
        search: SEARCH_CONFIG,
        newer: i > 0 ? posts[i - 1] : null,
        older: i + 1 < posts.length ? posts[i + 1] : null
      });
      html = setFormAction(html, "footer-signup-form", "/api/newsletter-signup");
      writeFile(journalPostPath(post), html);
      const mdPost = [
        "# " + (post.title || post.id),
        "",
        "- **Published**: " + String(post.date || "").slice(0, 10),
        "- **Canonical HTML**: " + journalPostUrl(post, DOMAIN),
        Array.isArray(post.tags) && post.tags.length ? "- **Tags**: " + post.tags.join(", ") : "",
        "",
        String(post.excerpt || "").trim(),
        "",
        String(post.content || "").trim()
      ]
        .filter(function (l) {
          return l !== "";
        })
        .join("\n");
      writeFile(JOURNAL_PAGE_DIR + "/" + post.id + ".md", mdPost + "\n");
    });
    if (fs.existsSync(journalDir)) {
      journalPagesToPrune(fs.readdirSync(journalDir), posts, journalPublished).forEach(
        function (f) {
          fs.unlinkSync(path.join(journalDir, f));
          const mdTwin = path.join(journalDir, f.replace(/\.html$/, ".md"));
          if (fs.existsSync(mdTwin)) fs.unlinkSync(mdTwin);
          console.log("[build] Removed stale journal page " + JOURNAL_PAGE_DIR + "/" + f);
        }
      );
      if (!fs.readdirSync(journalDir).length) fs.rmdirSync(journalDir);
    }
    if (posts.length) {
      console.log("[build] Generated " + posts.length + " journal post page(s) in journal/");
    }
  })();

  /* ---------- Final pass: clean injection markers out of attribute values ----
   Runs AFTER every injection/config pass so it can't strip a marker some
   later pass still needs. Any YL:key comment marker that ended up inside a
   quoted HTML attribute value (placeholder="...", href="mailto:...",
   action="...") is removed here, leaving the injected value. Element-text
   markers (between tags) are left in place so the build stays re-runnable. */
  (function cleanAttributeMarkers() {
    const htmlPages = PAGES.map(function (p) {
      return p.loc;
    }).concat(["404.html", "thank-you.html", "welcome.html", "journal.html", "orders.html"]);
    PRODUCTS.forEach(function (product) {
      htmlPages.push("products/" + product.id + ".html");
    });
    (journalPublished ? JOURNAL.posts : []).forEach(function (post) {
      htmlPages.push(journalPostPath(post));
    });
    htmlPages.forEach(function (page) {
      const full = resolveOutputPath(page);
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return;
      const html = fs.readFileSync(full, "utf8");
      const cleaned = stripMarkersInsideAttributes(html);
      if (cleaned !== html) {
        fs.writeFileSync(full, cleaned);
        console.log("cleaned attribute markers in " + page);
      }
    });
  })();

  /* Runs last: the digest below has to see the pages exactly as they are
     shipped, after every injection pass and the attribute-marker clean-up
     above have finished writing them. */
  /* ---------- sw.js: precache list + content-derived cache name ----------
   CACHE_NAME used to be a wall-clock timestamp, so every deploy renamed the
   cache and threw away every visitor's entire precache whether or not one
   byte had changed -- and it guaranteed the committed sw.js could never
   match a fresh build (H-20). It is a sha256 over the precached files'
   actual contents now: identical inputs give an identical name (so a rebuild
   is a no-op and the cache survives), and any real change to a precached
   page or script rolls it exactly once. */
  (function updateServiceWorker() {
    const swPath = path.join(ROOT, "sw.js");
    if (!fs.existsSync(swPath)) return;
    const origSw = fs.readFileSync(swPath, "utf8");
    let swContent = origSw;

    /* /journal.html is deliberately NOT forced into ASSETS_TO_CACHE: journal
       pages cache on demand during navigation rather than inflating the
       install precache. Strip any stray entry if one ever appears. */
    swContent = swContent.replace(/[ \t]*'\/journal\.html',\n/, "");

    const listMatch = /const ASSETS_TO_CACHE\s*=\s*\[([\s\S]*?)\];/.exec(swContent);
    const precached = [];
    if (listMatch) {
      /* Comments stripped first, and single quotes only -- the array is
         annotated, and a double-quoted `sizes="48px"` in one of those notes
         was being hashed as a phantom 50th entry. qa-check.js and
         smoke-test.js parse the same array the same way. */
      const listBody = listMatch[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      const entryRe = /'([^']+)'/g;
      let m;
      while ((m = entryRe.exec(listBody))) precached.push(m[1]);
    }
    const hash = crypto.createHash("sha256");
    precached.forEach(function (entry) {
      // "/" is index.html; a query string or a missing file contributes its
      // name only, so the digest still changes if the list itself changes.
      const rel = entry === "/" ? "index.html" : entry.replace(/^\/+/, "").split("?")[0];
      const full = path.join(ROOT, rel);
      hash.update(entry + "\n");
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          hash.update(fs.readFileSync(full));
        }
      } catch (e) {
        /* unreadable file: the entry name above still contributes */
      }
    });
    const versionString = hash.digest("hex").slice(0, 12);
    swContent = swContent.replace(
      /const CACHE_NAME\s*=\s*['"]yallternative-cache-v[^'"]*['"];/,
      function () {
        return 'const CACHE_NAME = "yallternative-cache-v' + versionString + '";';
      }
    );
    if (swContent !== origSw) {
      fs.writeFileSync(swPath, swContent, "utf8");
    }
    console.log(
      "[build] sw.js CACHE_NAME set to yallternative-cache-v" +
        versionString +
        " (sha256 of " +
        precached.length +
        " precached files)"
    );
  })();

  /* Runs LAST, against the HTML this build just wrote -- a dictionary entry is
     only "reachable" with respect to the pages that actually shipped, so
     checking it against the previous build's output would prove nothing. */
  validateDictionaryCoverage(
    LOCALES,
    I18N_RUNTIME_STRINGS,
    I18N_TRANSLATION_BASIS,
    syncCmsOwnedKeys(TRANSLATED_FROM),
    TRANSLATED_FROM
  );

  console.log(
    "\nDone. Regenerated derived files + page copy from the JSON sources in assets/data/."
  );
}

/* ---------- Export Internal Helpers & Build Function ---------- */
/**
 * schema.org Review nodes for the reviews this product actually has in
 * assets/data/site-reviews.json -- the same ones the page prints. Ten newest,
 * the site's own display name for the reviewer with the "(Etsy)" source tag
 * dropped (it is provenance, not part of the name), and the rating on the
 * 1-5 scale the page uses. None of these existed anywhere on the site
 * (2026-09-09 audit), which is the review rich-result thrown away on the
 * one kind of content the shop already owns.
 */
function generateProductReviewNodes(productReviews) {
  return (Array.isArray(productReviews) ? productReviews : [])
    .filter(function (r) {
      return r && r.text && Number.isFinite(Number(r.rating));
    })
    .slice()
    .sort(function (a, b) {
      return String(b.date || "").localeCompare(String(a.date || ""));
    })
    .slice(0, 10)
    .map(function (r) {
      const node = {
        "@type": "Review",
        author: {
          "@type": "Person",
          name:
            String(r.name || "Verified buyer")
              .replace(/\s*\((?:etsy|site|website)\)\s*$/i, "")
              .trim() || "Verified buyer"
        },
        reviewBody: String(r.text),
        reviewRating: {
          "@type": "Rating",
          ratingValue: clampRating(Number(r.rating), 5),
          bestRating: "5",
          worstRating: "1"
        }
      };
      if (r.date && /^\d{4}-\d{2}-\d{2}/.test(String(r.date)))
        node.datePublished = String(r.date).slice(0, 10);
      return node;
    });
}

function variantDescription(baseDesc, activeLabel, allOptions, isSizeVariant) {
  let text = String(baseDesc || "");
  if (!text || !isSizeVariant) return text;
  const active = String(activeLabel || "").trim();
  const sizePattern = /^\d+(?:\.\d+)?\s*(?:oz|fl\s*oz|ml|g|lb|lbs)$/i;
  if (!sizePattern.test(active)) return text;
  (Array.isArray(allOptions) ? allOptions : []).forEach(function (opt) {
    const other = String((opt && opt.label) || "").trim();
    if (!other || other.toLowerCase() === active.toLowerCase() || !sizePattern.test(other)) return;
    const escaped = other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    text = text.replace(new RegExp("\\b" + escaped + "\\b", "gi"), function () {
      return active;
    });
  });
  return text;
}

function generateProductJsonLd(product, domain, categoryLabel, productReviews) {
  const dom = (domain || "https://yallternativeliving.com").replace(/\/+$/, "");
  const prodId = (product && product.id) || "product";
  const prodName = (product && product.name) || "";
  const prodDesc = (product && (product.description || product.blurb)) || "";
  const prodUrl = dom + "/products/" + prodId + ".html";
  const catSlug = String((product && product.category) || "");
  const catLabel = categoryLabel || catSlug || "Apothecary";
  const sku = (product && product.sku) || prodId;
  const mpn = (product && product.mpn) || sku;

  // Build full-URL image array. Every entry is a raster: Google Merchant
  // does not accept SVG product imagery, and the five coming-soon products
  // ship an SVG placeholder as their only photo (audit C, finding H3).
  const images = [];
  if (product && product.image) {
    const mainImg = /^https?:\/\//i.test(product.image)
      ? product.image
      : dom + "/" + rasterImagePath(product.image, "product");
    images.push(mainImg);
  }
  if (product && Array.isArray(product.images)) {
    product.images.forEach(function (imgItem) {
      const img = productImageSrc(imgItem);
      if (img) {
        const fullImg = /^https?:\/\//i.test(img)
          ? img
          : dom + "/" + rasterImagePath(img, "product");
        if (images.indexOf(fullImg) === -1) {
          images.push(fullImg);
        }
      }
    });
  }

  // Determine item availability (flags only -- see schemaAvailability()).
  const availability = schemaAvailability(product);

  // Merchant Return Policy -- gated by category, because the shop does not
  // have one policy. policies.html says two different things:
  //   "all opened or used salves, scrubs, balms, and soaks are FINAL SALE.
  //    We cannot accept returns on body care items once the seal is broken."
  //   "Unworn apparel and completely sealed, unopened products can be
  //    exchanged within 14 days of delivery."
  // A blanket 14-day MerchantReturnFiniteReturnWindow on all 19 products
  // therefore advertised a return right on exactly the goods where it is
  // refused -- and this is the data Google Shopping reads (live audit M4).
  // Apparel keeps the real 14-day window; body care declares
  // MerchantReturnNotPermitted, which is the honest structured-data shape
  // for a final-sale item (the goodwill exchange on a still-sealed jar is an
  // email conversation, not an advertised return right, and schema.org has
  // no way to say "only while the seal is intact"). Per schema.org,
  // merchantReturnDays / returnMethod / returnFees are only meaningful with
  // a finite window, so they are omitted from the not-permitted shape rather
  // than left behind to contradict it.
  const FINAL_SALE_CATEGORIES = ["salves", "body", "soaks", "ritual", "potions"];
  const returnPolicy =
    FINAL_SALE_CATEGORIES.indexOf(catSlug) !== -1
      ? {
          "@type": "MerchantReturnPolicy",
          applicableCountry: "US",
          returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
          merchantReturnLink: dom + "/policies.html"
        }
      : {
          "@type": "MerchantReturnPolicy",
          applicableCountry: "US",
          returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
          merchantReturnDays: 14,
          returnMethod: "https://schema.org/ReturnByMail",
          returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
          itemCondition: "https://schema.org/NewCondition",
          merchantReturnLink: dom + "/policies.html"
        };

  function buildShippingDetails(priceAmount) {
    const qualifiesFreeShipping = prodId === "yallternative-gift-card" || priceAmount >= 40;
    return [
      {
        "@type": "OfferShippingDetails",
        shippingRate: {
          "@type": "MonetaryAmount",
          value: qualifiesFreeShipping ? "0.00" : "10.00",
          currency: "USD"
        },
        shippingDestination: {
          "@type": "DefinedRegion",
          addressCountry: "US"
        },
        deliveryTime: {
          "@type": "ShippingDeliveryTime",
          handlingTime: {
            "@type": "QuantitativeValue",
            minValue: 1,
            maxValue: 3,
            unitCode: "DAY"
          },
          transitTime: {
            "@type": "QuantitativeValue",
            minValue: 2,
            maxValue: 5,
            unitCode: "DAY"
          }
        }
      }
    ];
  }

  const seller = {
    "@type": "Organization",
    "@id": dom + "/#business",
    name: "Y'allternative Living",
    url: dom + "/",
    alternateName: [
      "Yallternative Living",
      "YallternativeLiving",
      "Y'allternativeLiving",
      "Y'allternative Livin'",
      "Yallternative Livin",
      "YallternativeLivinCO"
    ]
  };
  const brand = {
    "@type": "Brand",
    name: "Y'allternative Living"
  };

  const variantOptions =
    product && product.variants && Array.isArray(product.variants.options)
      ? product.variants.options.filter(function (o) {
          return o && o.label;
        })
      : [];
  const isMultiVariant = variantOptions.length > 1;
  const isApparel = catSlug === "apparel" || catSlug === "wear";
  const dimension = resolveVariantDimension(product, isApparel);
  const isSizeVariant = Boolean(dimension && dimension.schemaProp === "size");
  const isAggregateOfferVariant = Boolean(
    isMultiVariant && dimension && dimension.mode === "aggregate-offer"
  );

  let jsonLd;
  if (isAggregateOfferVariant) {
    const subOffers = variantOptions.map(function (opt) {
      const label = String(opt.label).trim();
      const variantUrl = prodUrl + "?variant=" + encodeURIComponent(label);
      const unitPrice = Math.max(
        0,
        Number((product && product.price) || 0) + (Number(opt.priceDelta) || 0)
      );
      const variantAvail = opt.soldOut ? "https://schema.org/OutOfStock" : availability;
      const offer = {
        "@type": "Offer",
        name: prodName + " - " + label,
        price: unitPrice.toFixed(2),
        priceCurrency: "USD",
        validFrom: "2026-01-01",
        priceValidUntil: "2027-12-31",
        itemCondition: "https://schema.org/NewCondition",
        availability: variantAvail,
        url: variantUrl,
        seller: seller
      };
      // A digital gift card is emailed, never shipped or returned; advertising a
      // shipping rate and a return window on it was audit finding DI-19.
      if (prodId !== "yallternative-gift-card") {
        offer.hasMerchantReturnPolicy = returnPolicy;
        offer.shippingDetails = buildShippingDetails(unitPrice);
      }
      return offer;
    });
    const offerPrices = subOffers.map(function (o) {
      return Number(o.price);
    });
    const lowPrice = offerPrices.length ? Math.min(...offerPrices) : 0;
    const highPrice = offerPrices.length ? Math.max(...offerPrices) : lowPrice;

    jsonLd = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: prodName,
      description: prodDesc,
      image: images,
      url: prodUrl,
      sku: sku,
      mpn: mpn,
      category: catLabel,
      brand: brand,
      offers: {
        "@type": "AggregateOffer",
        lowPrice: lowPrice.toFixed(2),
        highPrice: highPrice.toFixed(2),
        priceCurrency: "USD",
        offerCount: subOffers.length,
        availability: availability,
        url: prodUrl,
        offers: subOffers
      }
    };
  } else if (isMultiVariant) {
    const variesByList = [];
    if (dimension && dimension.variesBy) {
      variesByList.push(dimension.variesBy);
    }

    const resolvedPerOption = variantOptions.map(function (opt) {
      const attrs = resolveVariantOptionAttrs(opt, dimension);
      VARIANT_OVERRIDE_KEYS.forEach(function (attrKey) {
        if (attrs[attrKey]) {
          const uri = VARIANT_DIMENSION_REGISTRY[attrKey].variesBy;
          if (uri && variesByList.indexOf(uri) === -1) {
            variesByList.push(uri);
          }
        }
      });
      return { opt: opt, attrs: attrs };
    });

    jsonLd = {
      "@context": "https://schema.org",
      "@type": "ProductGroup",
      name: prodName,
      description: prodDesc,
      image: images,
      url: prodUrl,
      productGroupID: prodId,
      category: catLabel,
      brand: brand
    };
    if (variesByList.length > 0) {
      jsonLd.variesBy = variesByList;
    }

    jsonLd.hasVariant = resolvedPerOption.map(function (item) {
      const opt = item.opt;
      const attrs = item.attrs;
      const label = String(opt.label).trim();
      const variantSku = variantFeedId(sku, label);
      const variantUrl = prodUrl + "?variant=" + encodeURIComponent(label);
      const unitPrice = Math.max(
        0,
        Number((product && product.price) || 0) + (Number(opt.priceDelta) || 0)
      );
      const variantAvail = opt.soldOut ? "https://schema.org/OutOfStock" : availability;

      const variantOffer = {
        "@type": "Offer",
        price: unitPrice.toFixed(2),
        priceCurrency: "USD",
        validFrom: "2026-01-01",
        priceValidUntil: "2027-12-31",
        itemCondition: "https://schema.org/NewCondition",
        availability: variantAvail,
        url: variantUrl,
        seller: seller
      };
      // A digital gift card is emailed, never shipped or returned; advertising a
      // shipping rate and a return window on it was audit finding DI-19.
      if (prodId !== "yallternative-gift-card") {
        variantOffer.hasMerchantReturnPolicy = returnPolicy;
        variantOffer.shippingDetails = buildShippingDetails(unitPrice);
      }

      const variantNode = {
        "@type": "Product",
        name: prodName + " - " + label,
        description: variantDescription(prodDesc, label, variantOptions, isSizeVariant),
        image: images,
        url: variantUrl,
        sku: variantSku,
        mpn: variantSku,
        category: catLabel,
        brand: brand
      };
      VARIANT_OVERRIDE_KEYS.forEach(function (attrKey) {
        if (attrs[attrKey]) {
          variantNode[attrKey] = attrs[attrKey];
        }
      });
      if (dimension && dimension.emitProductDetail && dimension.rawName) {
        variantNode.additionalProperty = [
          {
            "@type": "PropertyValue",
            name: dimension.rawName,
            value: label
          }
        ];
      }
      variantNode.offers = variantOffer;
      return variantNode;
    });
  } else {
    const range = variantPriceRange(product || {});
    const offers = {
      "@type": "Offer",
      price: range.low.toFixed(2),
      priceCurrency: "USD",
      validFrom: "2026-01-01",
      priceValidUntil: "2027-12-31",
      itemCondition: "https://schema.org/NewCondition",
      availability: availability,
      url: prodUrl,
      seller: seller,
      hasMerchantReturnPolicy: returnPolicy,
      shippingDetails: buildShippingDetails(range.low)
    };
    // A digital gift card is emailed, never shipped or returned; advertising a
    // shipping rate and a return window on it was audit finding DI-19.
    if (prodId === "yallternative-gift-card") {
      delete offers.shippingDetails;
      delete offers.hasMerchantReturnPolicy;
    }

    jsonLd = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: prodName,
      description: prodDesc,
      image: images,
      url: prodUrl,
      sku: sku,
      mpn: mpn,
      category: catLabel,
      brand: brand,
      offers: offers
    };
  }

  const reviewNodes = generateProductReviewNodes(productReviews);

  if (product && product.rating) {
    const ratingValue =
      typeof product.rating === "number"
        ? product.rating
        : product.rating.value !== undefined
          ? product.rating.value
          : product.rating.ratingValue !== undefined
            ? product.rating.ratingValue
            : 5;
    const reviewCount =
      typeof product.rating === "object" && product.rating !== null
        ? product.rating.count !== undefined
          ? product.rating.count
          : product.rating.reviewCount !== undefined
            ? product.rating.reviewCount
            : 1
        : 1;
    jsonLd.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: clampRating(ratingValue, 5),
      reviewCount: reviewCount,
      bestRating: "5",
      worstRating: "1"
    };
  } else if (reviewNodes.length) {
    const reviewAvg =
      Math.round(
        (reviewNodes.reduce(function (sum, n) {
          return sum + Number(n.reviewRating.ratingValue);
        }, 0) /
          reviewNodes.length) *
          10
      ) / 10;
    jsonLd.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: clampRating(reviewAvg, 5),
      reviewCount: reviewNodes.length,
      bestRating: "5",
      worstRating: "1"
    };
  }

  if (reviewNodes.length) jsonLd.review = reviewNodes;

  return jsonLd;
}

function generateProductBreadcrumbJsonLd(product, domain, categoryLabel) {
  const dom = (domain || "https://yallternativeliving.com").replace(/\/+$/, "");
  const prodId = (product && product.id) || "product";
  const prodName = (product && product.name) || "Product";
  const catSlug = (product && product.category) || "apothecary";
  const catLabel = categoryLabel || (product && product.category) || "Apothecary";

  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: dom + "/"
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Shop",
        item: dom + "/shop.html"
      },
      {
        "@type": "ListItem",
        position: 3,
        name: catLabel,
        // shop.html's filter deep-links are "#<categoryId>" -- nothing has
        // ever handled "#category-<id>", so every category breadcrumb on the
        // site pointed at a fragment that does not exist (Medium finding in
        // the audit's SEO section).
        item: dom + "/shop.html#" + catSlug
      },
      {
        "@type": "ListItem",
        position: 4,
        name: prodName,
        item: dom + "/products/" + prodId + ".html"
      }
    ]
  };
}

function renderFreshnessBadgeHtml(p) {
  if (
    p &&
    (p.id === "yallternative-gift-card" || p.category === "gift-cards" || p.category === "apparel")
  ) {
    return "";
  }
  return (
    '      <div class="pdp-freshness-badge" role="status">\n' +
    '        <svg class="pdp-freshness-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">\n' +
    '          <path d="M12 2l2.4 7.4h7.6l-6.2 4.5 2.4 7.4L12 17l-6.2 4.3 2.4-7.4L2 9.4h7.6z"/>\n' +
    "        </svg>\n" +
    "        <span>Poured in Landrum, SC · Small-Batch Promise</span>\n" +
    "      </div>\n"
  );
}

const PDP_ARROW_SVG =
  '<svg aria-hidden="true" focusable="false" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M9 4l4 4-4 4"/></svg>';

function renderScentProfileHtml(product) {
  if (!product || !product.scentProfile) return "";
  const sp = product.scentProfile;
  const isUnscented = sp.intensity === "Unscented" || sp.intensityScore === 0;
  if (isUnscented) {
    return (
      '      <section class="pdp-scent-profile pdp-scent-unscented" aria-labelledby="scentHeading-' +
      escapeHtml(product.id || "prod") +
      '">\n' +
      '        <div class="pdp-scent-header">\n' +
      '          <h2 id="scentHeading-' +
      escapeHtml(product.id || "prod") +
      '" class="pdp-section-title">Scent Profile</h2>\n' +
      '          <div class="pdp-intensity-wrap">\n' +
      '            <span class="pdp-intensity-bar" role="meter" aria-label="Scent intensity" aria-valuemin="0" aria-valuemax="5" aria-valuenow="0" aria-valuetext="Unscented (0 out of 5)">\n' +
      '              <span class="intensity-label">Intensity: <strong>Unscented</strong> (0/5)</span>\n' +
      "            </span>\n" +
      '            <a class="pdp-intensity-link" href="../shop.html?intensity=' +
      encodeURIComponent("Unscented") +
      '">Browse all Unscented items' +
      PDP_ARROW_SVG +
      "</a>\n" +
      "          </div>\n" +
      "        </div>\n" +
      '        <p class="pdp-scent-unscented-note">Naturally unscented and free from added essential oils or synthetic fragrances. Perfect for sensitive skin.</p>\n' +
      "      </section>\n"
    );
  }
  const intensityLabel = sp.intensity || "Medium";
  const rawScore = Number(sp.intensityScore);
  const safeScore = Number.isFinite(rawScore) ? Math.min(5, Math.max(0, Math.round(rawScore))) : 3;
  const scorePercent = Math.min(100, Math.max(0, safeScore * 20));
  return (
    '      <section class="pdp-scent-profile" aria-labelledby="scentHeading-' +
    escapeHtml(product.id || "prod") +
    '">\n' +
    '        <div class="pdp-scent-header">\n' +
    '          <h2 id="scentHeading-' +
    escapeHtml(product.id || "prod") +
    '" class="pdp-section-title">Scent Profile &amp; Notes</h2>\n' +
    '          <div class="pdp-intensity-wrap">\n' +
    /* role="meter", not a bare <span> with an aria-label: ARIA 1.2 prohibits
       aria-label on the generic role, so most screen readers dropped it
       outright (audit C, finding M7), and a value-within-a-range bar is
       exactly what meter is for. valuetext carries the same words the
       visible .intensity-label shows, which is what AT announces since a
       meter's descendants are presentational. */
    '            <span class="pdp-intensity-bar" role="meter" aria-label="Scent intensity" aria-valuemin="0" aria-valuemax="5" aria-valuenow="' +
    safeScore +
    '" aria-valuetext="' +
    escapeHtml(intensityLabel) +
    " (" +
    safeScore +
    ' out of 5)">\n' +
    '              <span class="intensity-label">Intensity: <strong>' +
    escapeHtml(intensityLabel) +
    "</strong> (" +
    safeScore +
    "/5)</span>\n" +
    '              <span class="intensity-meter" aria-hidden="true"><span class="intensity-fill" style="width:' +
    scorePercent +
    '%;"></span></span>\n' +
    "            </span>\n" +
    '            <a class="pdp-intensity-link" href="../shop.html?intensity=' +
    encodeURIComponent(intensityLabel) +
    '">Browse all ' +
    escapeHtml(intensityLabel) +
    " scents" +
    PDP_ARROW_SVG +
    "</a>\n" +
    "          </div>\n" +
    "        </div>\n" +
    '        <div class="scent-notes-grid">\n' +
    '          <div class="scent-note-card top-note">\n' +
    '            <span class="note-label">Top Notes</span>\n' +
    '            <p class="note-desc">' +
    escapeHtml(sp.top || "N/A") +
    "</p>\n" +
    "          </div>\n" +
    '          <div class="scent-note-card heart-note">\n' +
    '            <span class="note-label">Heart Notes</span>\n' +
    '            <p class="note-desc">' +
    escapeHtml(sp.heart || "N/A") +
    "</p>\n" +
    "          </div>\n" +
    '          <div class="scent-note-card base-note">\n' +
    '            <span class="note-label">Base Notes</span>\n' +
    '            <p class="note-desc">' +
    escapeHtml(sp.base || "N/A") +
    "</p>\n" +
    "          </div>\n" +
    "        </div>\n" +
    "      </section>\n"
  );
}

function renderUsageAccordionsHtml(product) {
  if (!product || !product.usageGuide) return "";
  const ug = product.usageGuide;
  const isApparel = product.category === "apparel";
  const isGiftCard = product.category === "gift-cards";
  const howToLabel = isApparel
    ? "How to Wear &amp; Fit"
    : isGiftCard
      ? "How to Redeem"
      : "How to Apply";
  const storageLabel = isApparel
    ? "Garment Care &amp; Washing"
    : isGiftCard
      ? "Digital Delivery &amp; Expiration"
      : "Storage &amp; Shelf Life";
  const patchTestLabel = isApparel
    ? "Material &amp; Skin Safety"
    : isGiftCard
      ? "Terms &amp; Gift Guarantee"
      : "Patch Test Guidelines";

  const isUnchartedApparelFit = pdpFitGuideTarget(product) === "pdpFitGuide";
  const mailtoHref =
    "mailto:hello@yallternativeliving.com?subject=" +
    encodeURIComponent("Measurement request: " + (product.name || "Apparel"));
  const fitHelpHtml = isUnchartedApparelFit
    ? '            <div class="pdp-fit-help">\n' +
      '              <p class="pdp-fit-help-title">Need exact measurements?</p>\n' +
      '              <p class="pdp-fit-help-copy">Exact chest and length measurements aren&#39;t listed for this garment yet. Reach out and we will measure your size before you order.</p>\n' +
      '              <div class="pdp-fit-help-actions">\n' +
      '                <a class="pdp-fit-help-link pdp-fit-help-link--primary" href="' +
      escapeHtml(mailtoHref) +
      '">Email for measurements</a>\n' +
      '                <a class="pdp-fit-help-link" href="../contact.html">Contact form</a>\n' +
      "              </div>\n" +
      '              <p class="pdp-fit-help-policy">\n' +
      "                <span>Unworn apparel exchanges within 14 days (customer covers exchange shipping).</span>\n" +
      '                <a class="pdp-fit-help-policy-link" href="../policies.html">Full shipping &amp; returns policy</a>\n' +
      "              </p>\n" +
      "            </div>\n"
    : "";

  return (
    /* role="group": the aria-label on a bare <div> is prohibited on the
       generic role and was being dropped (audit C, finding M7). */
    '      <div class="pdp-accordions-group" role="group" aria-label="Product usage, care, and safety guidelines">\n' +
    /* The id is the target of the "Fit notes & sizing help" link beside an
       uncharted apparel page's size pills (renderVariantControlHtml). */
    '        <details class="pdp-accordion"' +
    (isUnchartedApparelFit ? ' id="pdpFitGuide"' : "") +
    ">\n" +
    '          <summary class="pdp-accordion-summary"><span>' +
    howToLabel +
    "</span></summary>\n" +
    '          <div class="pdp-accordion-content">\n' +
    "            <p>" +
    escapeHtml(ug.howToApply || "") +
    "</p>\n" +
    fitHelpHtml +
    "          </div>\n" +
    "        </details>\n" +
    '        <details class="pdp-accordion">\n' +
    '          <summary class="pdp-accordion-summary"><span>' +
    storageLabel +
    "</span></summary>\n" +
    '          <div class="pdp-accordion-content">\n' +
    "            <p>" +
    escapeHtml(ug.storage || "") +
    "</p>\n" +
    "          </div>\n" +
    "        </details>\n" +
    '        <details class="pdp-accordion">\n' +
    '          <summary class="pdp-accordion-summary"><span>' +
    patchTestLabel +
    "</span></summary>\n" +
    '          <div class="pdp-accordion-content">\n' +
    "            <p>" +
    escapeHtml(ug.patchTest || "") +
    "</p>\n" +
    "          </div>\n" +
    "        </details>\n" +
    "      </div>\n"
  );
}

function getBuyableRitualPartnerIds(product, productsMap) {
  if (!product || !Array.isArray(product.pairsWith) || !product.pairsWith.length) {
    return [];
  }
  // The current product is the ritual's disabled "This Item" row and is part
  // of "Add All": a coming-soon or sold-out product must not be sold this way.
  if (product.comingSoon || product.stock === 0) return [];
  const map = productsMap || {};
  return product.pairsWith.filter(function (id) {
    const p = map[id];
    // Never offer something that cannot be bought: "Add All" used to drop
    // a Coming-Soon product into the cart from the static ritual markup.
    return Boolean(p && !p.comingSoon && p.stock !== 0);
  });
}

function renderRitualSectionHtml(
  product,
  productsMap,
  categoryLabelMap,
  ritualDefaults,
  imageManifest
) {
  const manifest = imageManifest || {};
  const map = productsMap || {};
  const pairedIds = getBuyableRitualPartnerIds(product, map);
  if (!pairedIds.length) {
    return "";
  }
  const catMap = categoryLabelMap || {};
  const defaults = ritualDefaults || {};
  const defaultTitle = defaults.title || "Botanical Pairing";
  const defaultSubtitle =
    defaults.subtitle || "Pair this item with complementary botanicals crafted to work together.";

  const pairedProducts = pairedIds.map(function (id) {
    return map[id];
  });

  function defaultRitualOption(p) {
    if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
      return null;
    }
    return (
      p.variants.options.find(function (o) {
        return o && !o.soldOut;
      }) || null
    );
  }

  function ritualEffectivePrice(p) {
    const base = typeof p.price === "number" ? p.price : 0;
    const def = defaultRitualOption(p);
    const delta = def && Number.isFinite(Number(def.priceDelta)) ? Number(def.priceDelta) : 0;
    return Math.max(0, base + delta);
  }

  function renderRitualVariantHtml(p) {
    if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
      return "";
    }
    const vName = p.variants.name || "Option";
    const basePrice = typeof p.price === "number" ? p.price : 0;
    const optionsHtml = renderVariantPillOptionsHtml(p.variants.options, {
      radioName: "ritual_variant_" + p.id,
      basePrice: basePrice,
      showPriceSuffix: typeof p.price === "number",
      disableSoldOut: true,
      selectFirstAvailable: true,
      inputClass: "pdp-ritual-variant-radio",
      productId: p.id,
      indent: "            "
    });

    return (
      '          <fieldset class="pdp-ritual-variant-wrap pdp-variant-group pdp-ritual-variant-group" data-product-id="' +
      escapeHtml(p.id) +
      '">\n' +
      '            <legend class="pdp-ritual-variant-label">' +
      escapeHtml(vName) +
      "</legend>\n" +
      optionsHtml +
      "\n" +
      "          </fieldset>\n"
    );
  }

  const mainPrice = ritualEffectivePrice(product);
  let totalBundlePrice = mainPrice;
  pairedProducts.forEach(function (p) {
    totalBundlePrice += ritualEffectivePrice(p);
  });

  const formattedTotal = formatMoney(totalBundlePrice);
  const ritualTitle = product.ritualTitle || defaultTitle;
  const allIds = [product.id]
    .concat(
      pairedProducts.map(function (p) {
        return p.id;
      })
    )
    .join(",");

  let itemsHtml = "";

  // Main product (checked by default, disabled checkbox)
  itemsHtml +=
    '        <div class="pdp-ritual-item is-checked" data-product-id="' +
    escapeHtml(product.id) +
    '">\n' +
    '          <div class="pdp-ritual-item-body">\n' +
    '            <div class="pdp-ritual-item-head">\n' +
    '              <div class="pdp-ritual-item-thumb">\n' +
    /* 54px thumb over the manifest's 480w variant, not the 1400px original
       (live audit 2026-09-02, H-2 -- the bare <img> here and the sticky-bar
       one were the whole reason every product page fetched a full-size JPEG
       it never displayed). */
    "                " +
    pictureFromManifest(String(product.image), manifest, {
      alt: "",
      width: 54,
      height: 54,
      loading: "lazy",
      sizes: "54px"
    }) +
    "\n" +
    "              </div>\n" +
    '              <input type="checkbox" id="ritual-item-' +
    escapeHtml(product.id) +
    '" name="ritual_item_' +
    escapeHtml(product.id) +
    '" class="pdp-ritual-checkbox" checked disabled aria-label="Include ' +
    escapeHtml(product.name) +
    ' (Current product)" data-price="' +
    mainPrice.toFixed(2) +
    '">\n' +
    "            </div>\n" +
    '            <div class="pdp-ritual-item-details">\n' +
    '              <span class="pdp-ritual-item-tag">This Item</span>\n' +
    '              <span class="pdp-ritual-item-name">' +
    escapeHtml(product.name) +
    "</span>\n" +
    '              <span class="pdp-ritual-item-price">' +
    formatMoney(mainPrice) +
    "</span>\n" +
    "            </div>\n" +
    "          </div>\n" +
    renderRitualVariantHtml(product) +
    "        </div>\n";

  // Paired products
  pairedProducts.forEach(function (paired, idx) {
    const pairedCatLabel = catMap[paired.category] || paired.category || "Pairing";
    const pairedPrice = ritualEffectivePrice(paired);
    itemsHtml +=
      '        <span class="pdp-ritual-plus" aria-hidden="true">+</span>\n' +
      '        <div class="pdp-ritual-item is-checked" data-product-id="' +
      escapeHtml(paired.id) +
      '">\n' +
      '          <div class="pdp-ritual-item-body">\n' +
      '            <div class="pdp-ritual-item-head">\n' +
      '              <div class="pdp-ritual-item-thumb">\n' +
      "                " +
      pictureFromManifest(String(paired.image), manifest, {
        alt: "",
        width: 54,
        height: 54,
        loading: "lazy",
        sizes: "54px"
      }) +
      "\n" +
      "              </div>\n" +
      '              <input type="checkbox" id="ritual-item-' +
      escapeHtml(paired.id) +
      '" name="ritual_item_' +
      escapeHtml(paired.id) +
      '" class="pdp-ritual-checkbox" checked aria-label="Include ' +
      escapeHtml(paired.name) +
      '" data-price="' +
      pairedPrice.toFixed(2) +
      '">\n' +
      "            </div>\n" +
      '            <div class="pdp-ritual-item-details">\n' +
      /* "Step 2: Body & Skin" -- the step number varies per product, so this
         needs its own template even though {category} (pairedCatLabel) is
         ALSO an ordinary dictionary phrase and gets translated on its own
         merits: renderTemplate() in translator.js runs every substituted var
         back through the normal phrase lookup, so the category comes back
         translated for free. */
      '              <span class="pdp-ritual-item-tag" data-i18n-tpl="tpl.ritualStepTag" data-i18n-vars="' +
      i18nVarsAttr({ n: idx + 2, category: pairedCatLabel }) +
      '">Step ' +
      (idx + 2) +
      ": " +
      escapeHtml(pairedCatLabel) +
      "</span>\n" +
      '              <a href="' +
      escapeHtml(paired.id) +
      '.html" class="pdp-ritual-item-name">' +
      escapeHtml(paired.name) +
      "</a>\n" +
      '              <span class="pdp-ritual-item-price">' +
      formatMoney(pairedPrice) +
      "</span>\n" +
      "            </div>\n" +
      "          </div>\n" +
      renderRitualVariantHtml(paired) +
      "        </div>\n";
  });

  const unlocksFreeShipping = totalBundlePrice >= 40;

  return (
    '    <section class="pdp-ritual-section" id="pdpRitualSection" aria-labelledby="ritualHeading">\n' +
    '      <div class="pdp-ritual-header">\n' +
    '        <span class="eyebrow">Complete the Ritual</span>\n' +
    '        <h2 id="ritualHeading" class="pdp-ritual-title" data-i18n-tpl="tpl.completeTheRitual" data-i18n-vars="' +
    i18nVarsAttr({ ritual: ritualTitle }) +
    '">Complete the Ritual: ' +
    escapeHtml(ritualTitle) +
    "</h2>\n" +
    '        <p class="pdp-ritual-sub">' +
    escapeHtml(defaultSubtitle) +
    "</p>\n" +
    "      </div>\n" +
    '      <div class="pdp-ritual-card">\n' +
    '        <div class="pdp-ritual-items-grid">\n' +
    itemsHtml +
    "        </div>\n" +
    '        <div class="pdp-ritual-footer">\n' +
    '          <div class="pdp-ritual-total-wrap">\n' +
    '            <span class="pdp-ritual-total-label">Selected Total:</span>\n' +
    '            <span class="pdp-ritual-total-price" id="pdpRitualTotalPrice">' +
    formattedTotal +
    "</span>\n" +
    '            <span class="pdp-ritual-shipping-badge" id="pdpRitualShippingBadge"' +
    (unlocksFreeShipping ? "" : " hidden") +
    ">Unlocks free tracked shipping</span>\n" +
    "          </div>\n" +
    '          <button type="button" class="btn btn-primary btn-lg pdp-ritual-add-btn" id="pdpRitualAddBtn" data-ritual-ids="' +
    escapeHtml(allIds) +
    '">\n' +
    '            <svg class="yl-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">\n' +
    '              <circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>\n' +
    "            </svg>\n" +
    '            <span>Add All to Cart · <span class="ritual-btn-price">' +
    formattedTotal +
    "</span></span>\n" +
    "          </button>\n" +
    "        </div>\n" +
    "      </div>\n" +
    "    </section>\n"
  );
}

/**
 * Renders the Mobile Sticky Add-to-Cart Bottom Bar (R1) for a product.
 * Rendered inside the PDP <main class="container pdp-container"> container.
 *
 * @param {Object} product - Product data object
 * @param {string} categoryLabel - Human-readable category label
 * @returns {string} - Rendered HTML string for the sticky bar
 */
function renderStickyBarHtml(product, categoryLabel, imageManifest) {
  const manifest = imageManifest || {};
  if (!product) return "";
  const p = product;
  const price = typeof p.price === "number" ? p.price.toFixed(2) : "0.00";
  const imgSrc = String(p.image || "").replace(/^\/+/, "");
  const cat = escapeHtml(categoryLabel || p.category || "");

  const availableOptions =
    p.variants && Array.isArray(p.variants.options)
      ? p.variants.options.filter(function (o) {
          return !o.soldOut;
        })
      : [];

  let variantAttrs = "";
  if (availableOptions.length) {
    const optionsStr = availableOptions
      .map(function (o) {
        const delta = Number.isFinite(Number(o.priceDelta)) ? Number(o.priceDelta) : 0;
        const sign = delta < 0 ? "-" : "+";
        return escapeHtml(o.label) + "[" + sign + Math.abs(delta).toFixed(2) + "]";
      })
      .join("|");
    const defaultVal = availableOptions[0].label;
    const vName = (p.variants && p.variants.name) || "Option";
    variantAttrs =
      ' data-item-custom1-name="' +
      escapeHtml(vName) +
      '"' +
      ' data-item-custom1-options="' +
      optionsStr +
      '"' +
      ' data-item-custom1-value="' +
      escapeHtml(defaultVal) +
      '"';
  }

  const maxQtyAttr =
    typeof selectedStock(p) === "number" && selectedStock(p) > 0
      ? ' data-item-max-quantity="' + selectedStock(p) + '"'
      : "";

  let variantWrapHtml = "";
  let variantSheetHtml = "";
  if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length) {
    const vName = p.variants.name || "Option";
    const basePrice = typeof p.price === "number" ? p.price : 0;
    const initialLabel = String(
      (availableOptions[0] && availableOptions[0].label) ||
        (p.variants.options[0] && p.variants.options[0].label) ||
        ""
    );
    const optionsHtml = renderVariantPillOptionsHtml(p.variants.options, {
      radioName: "pdpStickyVariant",
      basePrice: basePrice,
      showPriceSuffix: typeof p.price === "number",
      disableSoldOut: false,
      selectFirstAvailable: true,
      includeImage: true,
      indent: "            "
    });

    variantWrapHtml =
      '        <div class="pdp-sticky-variant-wrap">\n' +
      '          <button type="button" class="pdp-sticky-variant-trigger" id="pdpStickyVariantTrigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="pdpStickyVariantSheet" data-base-price="' +
      price +
      '" data-variant-name="' +
      escapeHtml(vName) +
      '">\n' +
      '            <span class="pdp-sticky-variant-trigger-text"><span>' +
      escapeHtml(vName) +
      '</span>: <strong class="pdp-sticky-variant-value">' +
      escapeHtml(initialLabel) +
      "</strong></span>\n" +
      '            <svg class="pdp-sticky-variant-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>\n' +
      "          </button>\n" +
      "        </div>\n";

    variantSheetHtml =
      '      <div class="pdp-sticky-variant-sheet" id="pdpStickyVariantSheet" role="dialog" aria-modal="true" aria-labelledby="pdpStickyVariantSheetTitle" hidden>\n' +
      '        <div class="pdp-sticky-variant-sheet-head">\n' +
      '          <p class="pdp-sticky-variant-sheet-title" id="pdpStickyVariantSheetTitle" data-i18n-tpl="tpl.chooseVariant" data-i18n-vars="' +
      escapeHtml(JSON.stringify({ variant: vName })) +
      '">Choose ' +
      escapeHtml(vName) +
      "</p>\n" +
      '          <button type="button" class="pdp-sticky-variant-sheet-close" id="pdpStickyVariantSheetClose" aria-label="Close">&times;</button>\n' +
      "        </div>\n" +
      '        <fieldset class="pdp-variant-group pdp-sticky-variant-group" data-base-price="' +
      price +
      '">\n' +
      '          <legend class="sr-only">' +
      escapeHtml(vName) +
      "</legend>\n" +
      optionsHtml +
      "\n        </fieldset>\n" +
      "      </div>\n";
  }

  let buttonHtml;
  if (p.id === "yallternative-gift-card") {
    buttonHtml =
      '        <a href="#giftCardConfigurator" class="btn btn-primary btn-sm pdp-sticky-add-btn">Configure Card</a>\n';
  } else if (p.comingSoon) {
    buttonHtml =
      '        <button type="button" class="btn btn-outline btn-sm pdp-sticky-add-btn yl-notify-toggle" data-notify-for="' +
      escapeHtml(p.id) +
      '">Notify Me</button>\n';
  } else if (
    p.stock === 0 ||
    p.inStock === false ||
    (p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.length > 0 &&
      !availableOptions.length)
  ) {
    buttonHtml =
      '        <button type="button" class="btn btn-outline btn-sm pdp-sticky-add-btn yl-notify-toggle" data-notify-for="' +
      escapeHtml(p.id) +
      '">Notify Me</button>\n';
  } else {
    buttonHtml =
      '        <button type="button" class="btn btn-primary btn-sm pdp-sticky-add-btn yl-add-item"' +
      ' data-item-id="' +
      escapeHtml(p.id) +
      '"' +
      ' data-item-name="' +
      escapeHtml(p.name) +
      '"' +
      ' data-item-price="' +
      price +
      '"' +
      ' data-item-image="' +
      escapeHtml(imgSrc) +
      '"' +
      ' data-item-categories="' +
      (cat || escapeHtml(p.category || "")) +
      '"' +
      variantAttrs +
      maxQtyAttr +
      ">Add to Cart</button>\n";
  }

  return (
    '    <div class="pdp-sticky-bar" id="pdpStickyBar" aria-hidden="true">\n' +
    '      <div class="pdp-sticky-inner">\n' +
    "        " +
    /* 44px thumb. This was a bare <img> at the product photo's full size --
       a 1400x1050, 259-281KB JPEG decoded to paint a 44-pixel square, and
       because the sticky bar sits near the top of the document Chrome's
       lazy-load proximity heuristic fetched it immediately, so it was 25-28%
       of the cold mobile transfer of every product page (live audit
       2026-09-02, finding H-2). sizes="44px" lands on the 480w variant --
       the same file the gallery thumbnails above already request, so on the
       main product it now costs nothing at all. */
    pictureFromManifest(imgSrc, manifest, {
      alt: "",
      width: 44,
      height: 44,
      loading: "lazy",
      sizes: "44px",
      className: "pdp-sticky-thumb",
      ariaHidden: true
    }) +
    "\n" +
    '        <div class="pdp-sticky-info">\n' +
    '          <p class="pdp-sticky-title">' +
    escapeHtml(p.name) +
    "</p>\n" +
    '          <p class="pdp-sticky-price">' +
    (p.id === "yallternative-gift-card" ? "$25" : formatMoney(p.price)) +
    "</p>\n" +
    "        </div>\n" +
    (product.id === "yallternative-gift-card" || product.comingSoon ? "" : variantWrapHtml) +
    buttonHtml +
    "      </div>\n" +
    (product.id === "yallternative-gift-card" || product.comingSoon ? "" : variantSheetHtml) +
    "    </div>\n"
  );
}

/* ==========================================================================
   Product detail pages (products/<id>.html)
   --------------------------------------------------------------------------
   Real, indexable pages since 2026-09-01. They were "doorway" stubs before:
   noindex, canonical to shop.html, no structured data, and an inline
   redirect to shop.html#<id> on load (audit H-15). That was reversed because
   Google's product rich results and merchant listings only support pages
   focused on a single product and exclude noindex pages, and agentic
   commerce feeds require a product-detail URL per product -- the shop page's
   ItemList could never earn any of that. shop.html keeps its quick-view
   modal as a convenience; these pages are the canonical destination.

   Everything here is static so a crawler, an AI shopping agent and a
   visitor with JS off all see the same product. main.js layers behaviour
   on top (variant sync, quantity, gallery, wishlist, cart, dispatch badge,
   recently viewed) and cart.js owns the cart.
   ========================================================================== */

/** Absolute-root image path ("assets/img/x.jpg" -> "/assets/img/x.jpg"). */
function rootImage(imgPath) {
  const raw = String(imgPath || "").trim();
  if (!raw || /^(?:javascript|vbscript|data):/i.test(raw)) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  const clean = raw.replace(/^(?:\/+|\.\.?\/)+/, "");
  return clean ? "/" + clean : "";
}

/**
 * Static <picture> from the responsive image manifest (assets/js/image-manifest.js,
 * parsed by the build). Falls back to a plain <img> when the file has no
 * generated variants. Paths are root-absolute so the markup is correct from
 * /products/ as well as the root.
 */
function pictureFromManifest(imgPath, manifest, opts) {
  const o = opts || {};
  const key = String(imgPath || "").replace(/^\/+/, "");
  const entry = manifest && manifest[key];
  const width = o.width || (entry && entry.width) || 800;
  const height = o.height || (entry && entry.height) || 800;
  const imgAttrs =
    ' alt="' +
    escapeHtml(o.alt || "") +
    '" width="' +
    width +
    '" height="' +
    height +
    '"' +
    (o.loading ? ' loading="' + o.loading + '"' : "") +
    ' decoding="' +
    (o.decoding || "async") +
    '"' +
    (o.fetchpriority ? ' fetchpriority="' + o.fetchpriority + '"' : "") +
    (o.className ? ' class="' + escapeHtml(o.className) + '"' : "") +
    (o.id ? ' id="' + escapeHtml(o.id) + '"' : "") +
    (o.ariaHidden ? ' aria-hidden="true"' : "");
  const img = '<img src="' + escapeHtml(rootImage(key)) + '"' + imgAttrs + ">";
  if (!entry || !entry.variants) return img;
  const srcset = (list) =>
    (list || [])
      .map(function (v) {
        return rootImage(v.file) + " " + v.width + "w";
      })
      .join(", ");
  const avif = srcset(entry.variants.avif);
  const webp = srcset(entry.variants.webp);
  if (!avif && !webp) return img;
  const sizesAttr = o.sizes ? ' sizes="' + escapeHtml(o.sizes) + '"' : "";
  return (
    "<picture>" +
    (avif ? '<source type="image/avif" srcset="' + avif + '"' + sizesAttr + ">" : "") +
    (webp ? '<source type="image/webp" srcset="' + webp + '"' + sizesAttr + ">" : "") +
    img +
    "</picture>"
  );
}

/* ---------- header / footer logo ----------
   The brand mark is 48px in the markup and 44px (32px under 600px) in CSS,
   yet it was served as the 512x512, 201KB assets/img/logo.png on all 65
   pages -- the single largest asset on the domain, 38% of the homepage's
   cold mobile transfer and 22% of a product page's (live audit 2026-09-02,
   finding H-1). scripts/optimize-images.js now gives it a 48/96/144 DPR
   ladder in AVIF and WebP; these two helpers put that ladder into the
   markup. The original PNG stays as the <picture> fallback (and as the
   JSON-LD / e-mail brand image), so a browser with neither format still
   gets a logo -- it is just no longer what everyone downloads.

   LOGO_ALT_* are constants rather than values read back out of the page:
   the build rewrites these tags in place, and re-reading an alt it had
   already escaped would double-escape the apostrophe on every rebuild. */
const LOGO_ALT_DESKTOP = "Y'allternative Living icon";
const LOGO_ALT_MOBILE = "Y'allternative Living logo";

/**
 * One header/footer logo as a <picture> over the manifest's variants.
 * `variant` is "desktop" or "mobile" (which class the <img> carries, and
 * therefore which of the two the CSS shows at a given width).
 */
function logoPictureHtml(logoPath, manifest, variant, opts) {
  const o = opts || {};
  const customAlt = typeof o.alt === "string" && o.alt.trim() ? o.alt.trim() : "";
  return pictureFromManifest(logoPath, manifest, {
    alt: customAlt || (variant === "mobile" ? LOGO_ALT_MOBILE : LOGO_ALT_DESKTOP),
    width: 48,
    height: 48,
    // 48px is the intrinsic box; the CSS paints it at 44 (32 on phones), so
    // a 2x screen lands on the 96w candidate and a 3x screen on 144w.
    sizes: "48px",
    className: variant === "mobile" ? "logo-mobile" : "logo-desktop",
    loading: o.loading,
    decoding: "async"
  });
}

/* Matches a logo <img> whether it is still the bare tag the hand-written
   pages shipped or the <picture> a previous build wrapped it in, so the
   rewrite below replaces the whole block instead of editing the <img>
   inside a stale set of <source> tags. Non-logo <picture>/<img> blocks match
   too and are returned untouched. */
const LOGO_BLOCK_RE = /(?:<picture>(?:<source\b[^>]*>)*)?<img\s+[^>]*>(?:<\/picture>)?/gi;

/** Rewrites every header/footer logo block in a page to the responsive form. */
function replaceLogoBlocks(html, logoDesktop, logoMobile, manifest, opts) {
  const o = opts || {};
  return html.replace(LOGO_BLOCK_RE, function (block) {
    const imgMatch = block.match(/<img\s+[^>]*>/i);
    if (!imgMatch) return block;
    const img = imgMatch[0];
    const isDesktop = /\bclass=['"]([^'"]*\s+)?logo-desktop(\s+[^'"]*)?['"]/.test(img);
    const isMobile = /\bclass=['"]([^'"]*\s+)?logo-mobile(\s+[^'"]*)?['"]/.test(img);
    if (!isDesktop && !isMobile) return block;
    // The footer copy is below the fold on every page and keeps its
    // loading="lazy"; the header copy is the first thing painted and must not.
    const lazy = /\bloading=['"]lazy['"]/i.test(img) ? "lazy" : undefined;
    return logoPictureHtml(
      isMobile ? logoMobile : logoDesktop,
      manifest,
      isMobile ? "mobile" : "desktop",
      {
        loading: lazy,
        alt: isMobile ? o.mobileAlt : o.desktopAlt
      }
    );
  });
}

/** <link rel="preload"> for the LCP image, matching the <picture>'s AVIF candidates. */
function preloadFromManifest(imgPath, manifest, sizes) {
  const key = String(imgPath || "").replace(/^\/+/, "");
  const entry = manifest && manifest[key];
  const avif = entry && entry.variants && entry.variants.avif;
  if (!avif || !avif.length) {
    return (
      '  <link rel="preload" as="image" href="' +
      escapeHtml(rootImage(key)) +
      '" fetchpriority="high">\n'
    );
  }
  const srcset = avif
    .map(function (v) {
      return rootImage(v.file) + " " + v.width + "w";
    })
    .join(", ");
  return (
    '  <link rel="preload" as="image" type="image/avif" href="' +
    escapeHtml(rootImage(avif[avif.length - 1].file)) +
    '" imagesrcset="' +
    srcset +
    '" imagesizes="' +
    escapeHtml(sizes) +
    '" fetchpriority="high">\n'
  );
}

/** The cart's data-item-* contract (see cart.js addItemFromButton). */
function addToCartAttrs(p, categoryLabel) {
  const price = typeof p.price === "number" ? p.price.toFixed(2) : "0.00";
  const options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
  const available = options.filter(function (o) {
    return !o.soldOut;
  });
  let variantAttrs = "";
  if (available.length) {
    const optionsStr = available
      .map(function (o) {
        const delta = Number.isFinite(Number(o.priceDelta)) ? Number(o.priceDelta) : 0;
        const sign = delta < 0 ? "-" : "+";
        return escapeHtml(o.label) + "[" + sign + Math.abs(delta).toFixed(2) + "]";
      })
      .join("|");
    variantAttrs =
      ' data-item-custom1-name="' +
      escapeHtml((p.variants && p.variants.name) || "Option") +
      '" data-item-custom1-options="' +
      optionsStr +
      '" data-item-custom1-value="' +
      escapeHtml(available[0].label) +
      '"';
  }
  /* The line's cap is the shelf, the same number the shop card, a reload
     (cart.js sanitizeStoredItems) and the Worker use. The quantity stepper's
     max of 10 is only how many one tap adds; writing that onto the button
     too capped a line added here at 10 while the same line after a reload
     went to the full count (2026-12 audit). */
  const maxQty =
    typeof selectedStock(p) === "number" && selectedStock(p) > 0
      ? ' data-item-max-quantity="' + selectedStock(p) + '"'
      : "";
  return (
    ' data-item-id="' +
    escapeHtml(p.id) +
    '" data-item-name="' +
    escapeHtml(p.name) +
    '" data-item-price="' +
    price +
    '" data-item-image="' +
    escapeHtml(rootImage(p.image)) +
    '" data-item-categories="' +
    escapeHtml(categoryLabel || p.category || "") +
    '"' +
    variantAttrs +
    maxQty
  );
}

function isSoldOut(p) {
  const options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
  const noneAvailable =
    options.length > 0 &&
    options.every(function (o) {
      return o.soldOut;
    });
  return p.stock === 0 || p.inStock === false || noneAvailable;
}

/** "2 oz tin" / "Sizes: S · M · L" / "" -- the identity-and-size line
    under the title. The label used to read "Sizes Single Soak · 3-Pack" with
    no separator after the word, and the "Good to know" table then rendered it
    as "Size: Sizes Single Soak · 3-Pack" (live audit nit). */
function productSizeLabel(p) {
  if (p.variants && p.variants.name === "Size" && Array.isArray(p.variants.options)) {
    const labels = p.variants.options.map(function (o) {
      return o.label;
    });
    if (labels.length === 1) return labels[0];
    if (labels.length) return "Sizes: " + labels.join(" · ");
  }
  const m = /(\d*\.?\d+)\s*(oz|ounce|ml|g)\b/i.exec(
    (p.blurb || "") + " " + (p.description || "") + " " + (p.name || "")
  );
  if (m) return m[1] + " " + m[2].toLowerCase();
  return "";
}

function fullStars(value) {
  return Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
}

/* Half rounds UP: 4.5 draws as five full stars, matching common shopper
   expectation across product cards, PDP headers, and review cards. */
function starsHtml(value) {
  const full = fullStars(value);
  let s = "";
  for (let i = 0; i < 5; i++) s += i < full ? "★" : "☆";
  return s;
}

const GIFT_CARD_THEME_ICONS = {
  classic:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  birthday:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M12 7v4"/><path d="M12 3h.01"/></svg>',
  "thank-you":
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
  "self-care":
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
  holiday:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="2" x2="12" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><path d="m4.93 4.93 14.14 14.14"/><path d="m19.07 4.93-14.14 14.14"/></svg>'
};

function loadGiftCardThemes() {
  const filePath = path.join(ROOT, "assets", "data", "gift-card-themes.json");
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const themes = Array.isArray(raw && raw.themes) ? raw.themes : [];
  const defaultTheme = (raw && raw.defaultTheme) || (themes[0] && themes[0].slug) || "classic";
  return { defaultTheme, themes };
}

function renderPdpGalleryHtml(p, manifest) {
  if (p && p.id === "yallternative-gift-card") {
    const cfg = loadGiftCardThemes();
    const def = cfg.themes.find((t) => t.slug === cfg.defaultTheme) ||
      cfg.themes[0] || {
        slug: "classic",
        editionLabel: "Classic Edition"
      };
    return (
      '      <div class="pdp-gallery" data-product-id="yallternative-gift-card">\n' +
      '        <div class="gift-card-preview" id="giftCardPreview" data-theme="' +
      escapeHtml(def.slug) +
      '">\n' +
      '          <div class="card-brand-top">\n' +
      '            <div class="gc-preview-head">\n' +
      '              <span class="gc-theme-badge" id="giftCardThemeLabel">' +
      escapeHtml(def.editionLabel || "Classic Edition") +
      "</span>\n" +
      '              <span class="gc-brand-name">Y&#39;allternative Living</span>\n' +
      "            </div>\n" +
      '            <div class="card-amount-large" id="giftCardPreviewAmount">$25</div>\n' +
      "          </div>\n" +
      '          <p class="gc-preview-msg" id="giftCardPreviewMessage">&ldquo;A thoughtful gift from Y&#39;allternative Living.&rdquo;</p>\n' +
      '          <p class="gc-preview-meta">To: <strong id="giftCardPreviewRecipient">friend@example.com</strong> &middot; From: <strong id="giftCardPreviewSender">You</strong> &middot; Sends <strong id="giftCardPreviewDate">Right away</strong></p>\n' +
      "        </div>\n" +
      '        <p class="muted" style="font-size: 0.82rem; margin: 10px 0 0; text-align: center;">Live preview updates as you personalize.</p>\n' +
      "      </div>\n"
    );
  }
  const mainAlt = (p.imageAlt && String(p.imageAlt).trim()) || p.name;
  const galleryItems = [];
  if (p.image) {
    galleryItems.push({ src: p.image, alt: mainAlt });
  }
  if (Array.isArray(p.images)) {
    p.images.forEach(function (item) {
      const src = productImageSrc(item);
      if (src) {
        galleryItems.push({ src: src, alt: productImageAlt(item, "") });
      }
    });
  }
  const images = galleryItems.map(function (it) {
    return it.src;
  });
  const main = pictureFromManifest(images[0], manifest, {
    alt: mainAlt,
    width: 800,
    height: 800,
    loading: "eager",
    fetchpriority: "high",
    sizes: "(max-width: 820px) 100vw, 50vw",
    className: "pdp-main-image pdp-hero-vt",
    id: "pdpMainImage"
  });
  let thumbs = "";
  if (images.length > 1) {
    thumbs =
      '        <div class="pdp-thumbs" role="group" aria-label="Product photos">\n' +
      galleryItems
        .map(function (item, i) {
          const img = item.src;
          const altAttr = item.alt ? '" data-alt="' + escapeHtml(item.alt) : "";
          return (
            '          <button type="button" class="pdp-thumb' +
            (i === 0 ? " is-active" : "") +
            '" data-image="' +
            escapeHtml(rootImage(img)) +
            altAttr +
            '" data-idx="' +
            i +
            '" aria-label="Show photo ' +
            (i + 1) +
            " of " +
            images.length +
            '" aria-pressed="' +
            (i === 0 ? "true" : "false") +
            '">' +
            pictureFromManifest(img, manifest, {
              alt: "",
              width: 120,
              height: 120,
              loading: "eager",
              sizes: "120px"
            }) +
            "</button>"
          );
        })
        .join("\n") +
      "\n        </div>\n";
  }
  const allSrcs = images
    .map(function (img) {
      return rootImage(img);
    })
    .join("|");
  return (
    '      <div class="pdp-gallery" data-product-id="' +
    escapeHtml(p.id) +
    '" data-images="' +
    escapeHtml(allSrcs) +
    '">\n' +
    '        <button type="button" class="pdp-gallery-main" id="pdpGalleryOpen" aria-label="' +
    escapeHtml("Enlarge photo of " + p.name) +
    '" data-i18n-tpl-aria-label="tpl.enlargePhoto" data-i18n-vars="' +
    escapeHtml(JSON.stringify({ product: p.name })) +
    '">\n' +
    "          " +
    main +
    "\n" +
    "        </button>\n" +
    thumbs +
    "      </div>\n"
  );
}

/** Radio-button variant picker (Baymard: buttons beat <select> for size/scent).
    Labels carry no price: the price under the picker already updates on
    change, and "1oz -$6.00" read as a mystery discount. data-delta still
    drives that price math. */
function renderVariantControlHtml(p) {
  const options = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
  if (!options.length || p.id === "yallternative-gift-card") return "";
  const basePrice = typeof p.price === "number" ? p.price : 0;
  const price = basePrice.toFixed(2);
  const name = (p.variants && p.variants.name) || "Option";
  const items = renderVariantPillOptionsHtml(options, {
    radioName: "pdpVariant",
    basePrice: basePrice,
    showPriceSuffix: typeof p.price === "number",
    disableSoldOut: false,
    selectFirstAvailable: true,
    idPrefix: "pdpVariant",
    includeImage: true,
    indent: "          "
  });
  /* Apparel only: the fit notes live in a closed accordion (or, when the
     product carries a sizeChart, in a table) a long scroll below the pills,
     and nothing beside the pills said so. A plain in-page link: it works
     with no script, and main.js opens the accordion it lands on. Last in the
     group, after the radios, so it is never read as part of the group's
     name. */
  const fitTarget = pdpFitGuideTarget(p);
  const fitLabel =
    fitTarget === "pdpSizeChart" ? "Size &amp; fit guide" : "Fit notes &amp; sizing help";
  const fitLink =
    fitTarget && name === "Size"
      ? '\n          <a class="pdp-size-guide-link" href="#' + fitTarget + '">' + fitLabel + "</a>"
      : "";
  return (
    '        <fieldset class="pdp-variant-group variant-group" data-base-price="' +
    price +
    '">\n' +
    "          <legend>" +
    escapeHtml(name) +
    '<span class="pdp-variant-current" id="pdpVariantCurrent" aria-hidden="true"></span></legend>\n' +
    items +
    fitLink +
    "\n        </fieldset>\n"
  );
}

/** Where an apparel page's "Size & fit guide" link lands: the size chart when
    the product has one, otherwise the "How to Wear & Fit" accordion. "" when
    the page has neither (or is not apparel), and then there is no link. */
function pdpFitGuideTarget(p) {
  if (!p || p.category !== "apparel") return "";
  const sc = p.sizeChart;
  if (sc && Array.isArray(sc.rows) && sc.rows.filter(Boolean).length) return "pdpSizeChart";
  if (p.usageGuide) return "pdpFitGuide";
  return "";
}

function renderPdpGiftCardBalanceHtml() {
  return (
    '      <section class="pdp-gc-bal gift-card-controls" id="giftCardBalancePanel" aria-labelledby="pdpBalanceHeading">\n' +
    '        <h2 id="pdpBalanceHeading">Check Gift Card Balance</h2>\n' +
    '        <p class="muted">Enter your code to view remaining balance.</p>\n' +
    '        <form class="field" id="giftCardBalanceForm" novalidate>\n' +
    '          <label for="giftCardBalanceInput" class="sr-only">Gift card code</label>\n' +
    '          <input type="text" id="giftCardBalanceInput" name="gift_card_code" placeholder="YALL-XXXX-XXXX-XXXX" required autocomplete="off">\n' +
    '          <button type="submit" id="checkBalanceSubmitBtn" class="btn btn-outline">Check Balance</button>\n' +
    "        </form>\n" +
    '        <div id="giftCardBalanceResult" aria-live="polite" hidden></div>\n' +
    "      </section>\n"
  );
}

function renderPdpPurchaseHtml(p, categoryLabel, opts) {
  if (p.id === "yallternative-gift-card") {
    const cfg = loadGiftCardThemes();
    const themeButtons = cfg.themes
      .map((t) => {
        const isDef = t.slug === cfg.defaultTheme;
        const icon = GIFT_CARD_THEME_ICONS[t.slug] || GIFT_CARD_THEME_ICONS.classic;
        return (
          '              <button type="button" class="theme-swatch' +
          (isDef ? " active" : "") +
          '" aria-pressed="' +
          (isDef ? "true" : "false") +
          '" data-theme="' +
          escapeHtml(t.slug) +
          '" data-theme-label="' +
          escapeHtml(t.label) +
          '" data-theme-edition="' +
          escapeHtml(t.editionLabel || t.label + " Edition") +
          '">' +
          icon +
          "<span>" +
          escapeHtml(t.label) +
          "</span></button>"
        );
      })
      .join("\n");
    return (
      '        <div class="gift-card-controls pdp-gc" id="giftCardConfigurator">\n' +
      '          <div class="gift-theme-section">\n' +
      '            <span class="gift-section-label" id="giftThemeLabel">Select Occasion Theme</span>\n' +
      '            <div class="theme-swatch-grid" role="group" aria-labelledby="giftThemeLabel">\n' +
      themeButtons +
      "\n            </div>\n" +
      "          </div>\n" +
      '          <div class="gift-amount-section">\n' +
      '            <span class="gift-section-label" id="giftAmountLabel">Select Card Amount</span>\n' +
      '            <div class="preset-grid" role="group" aria-labelledby="giftAmountLabel">\n' +
      '              <button type="button" class="preset-btn active" aria-pressed="true" aria-label="Select $25 gift card amount" data-amount="25">$25</button>\n' +
      '              <button type="button" class="preset-btn" aria-pressed="false" aria-label="Select $50 gift card amount" data-amount="50">$50</button>\n' +
      '              <button type="button" class="preset-btn" aria-pressed="false" aria-label="Select $100 gift card amount" data-amount="100">$100</button>\n' +
      '              <button type="button" class="preset-btn" aria-pressed="false" aria-label="Select $200 gift card amount" data-amount="200">$200</button>\n' +
      '              <button type="button" class="preset-btn" aria-pressed="false" aria-label="Enter custom gift card amount" id="customPresetBtn">Custom</button>\n' +
      "            </div>\n" +
      '            <div class="custom-input-wrap" id="customAmountGroup" style="display: none;">\n' +
      '              <label for="customGiftAmount">Custom Amount ($10 - $500)</label>\n' +
      '              <div class="custom-amount-row">\n' +
      '                <div class="custom-amount-input-wrap">\n' +
      '                  <span class="currency-prefix">$</span>\n' +
      '                  <input type="number" id="customGiftAmount" name="customGiftAmount" min="10" max="500" value="25" step="1" aria-describedby="customGiftAmountNote">\n' +
      "                </div>\n" +
      '                <p class="muted" id="customGiftAmountNote" aria-live="polite" aria-atomic="true">Any whole-dollar amount from $10 to $500.</p>\n' +
      "              </div>\n" +
      "            </div>\n" +
      "          </div>\n" +
      '          <div class="gift-fields-grid">\n' +
      '            <div class="field">\n' +
      '              <label for="giftRecipientEmail">Recipient Email <span class="required-star" aria-hidden="true">*</span></label>\n' +
      '              <input type="email" id="giftRecipientEmail" name="recipient_email" aria-label="Recipient Email" placeholder="friend@example.com" required autocomplete="off" aria-describedby="giftRecipientEmailError">\n' +
      '              <p class="field-error pdp-gift-field-error" id="giftRecipientEmailError" role="alert" hidden></p>\n' +
      "            </div>\n" +
      '            <div class="field">\n' +
      '              <label for="giftSenderName">Your Name <span class="required-star" aria-hidden="true">*</span></label>\n' +
      '              <input type="text" id="giftSenderName" name="sender_name" aria-label="Your Name" placeholder="Your Name" required autocomplete="name" aria-describedby="giftSenderNameError">\n' +
      '              <p class="field-error pdp-gift-field-error" id="giftSenderNameError" role="alert" hidden></p>\n' +
      "            </div>\n" +
      "          </div>\n" +
      '          <div class="gift-fields-grid gift-optional-grid">\n' +
      '            <div class="field">\n' +
      '              <label for="giftMessage">Personal Message <span class="optional-tag">(Optional)</span></label>\n' +
      '              <textarea id="giftMessage" name="gift_message" rows="2" placeholder="Write a warm note for the recipient…"></textarea>\n' +
      "            </div>\n" +
      '            <div class="field">\n' +
      '              <label for="giftDeliverOn">Send on <span class="optional-tag">(Optional)</span></label>\n' +
      '              <input type="date" id="giftDeliverOn" name="deliver_on" aria-label="Send on" autocomplete="off" aria-describedby="giftDeliverOnNote giftDeliverOnError">\n' +
      '              <p class="field-error pdp-gift-field-error" id="giftDeliverOnError" role="alert" hidden></p>\n' +
      "            </div>\n" +
      '            <p class="muted" id="giftDeliverOnNote">Leave blank to send right away, or pick a future date up to 365 days ahead (9:00 AM ET).</p>\n' +
      "          </div>\n" +
      "        </div>\n" +
      '        <div class="pdp-actions gift-card-actions">\n' +
      '          <button type="button" class="btn btn-primary btn-lg pdp-cta-btn yl-add-item"\n' +
      '            id="addGiftCardBtn"\n' +
      '            data-item-id="yallternative-gift-card"\n' +
      '            data-item-name="Digital Gift Card"\n' +
      '            data-item-price="10.00"\n' +
      '            data-item-image="/assets/img/gift-card.png"\n' +
      '            data-item-description="Digital Gift Card"\n' +
      '            data-item-max-quantity="1"\n' +
      '            data-item-custom1-name="Amount"\n' +
      '            data-item-custom1-options="Preset $10[+0.00]|Preset $25[+15.00]|Preset $50[+40.00]|Preset $100[+90.00]|Preset $200[+190.00]|Preset $500[+490.00]"\n' +
      '            data-item-custom1-value="Preset $25"\n' +
      '            data-item-custom2-name="Recipient Email"\n' +
      '            data-item-custom2-required="true"\n' +
      '            data-item-custom2-value=""\n' +
      '            data-item-custom3-name="Sender Name"\n' +
      '            data-item-custom3-required="true"\n' +
      '            data-item-custom3-value=""\n' +
      '            data-item-custom4-name="Message"\n' +
      '            data-item-custom4-required="false"\n' +
      '            data-item-custom4-value=""\n' +
      '            data-item-custom5-name="Send On"\n' +
      '            data-item-custom5-required="false"\n' +
      '            data-item-custom5-value=""\n' +
      '            data-item-custom6-name="Occasion Theme"\n' +
      '            data-item-custom6-required="false"\n' +
      '            data-item-custom6-value="' +
      escapeHtml(cfg.defaultTheme) +
      '">\n' +
      '            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="pdp-gift-btn-icon"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/></svg>\n' +
      '            <span id="addGiftCardBtnText">Add $25 Gift Card to Cart</span>\n' +
      "          </button>\n" +
      "        </div>\n" +
      '        <p class="pdp-express muted">Delivered by email within minutes of checkout, or scheduled for a future date at 9:00 AM ET. Never expires.</p>\n'
    );
  }
  const pdpCompareBtn =
    p.id !== "yallternative-gift-card"
      ? '          <button type="button" class="card-compare-btn pdp-compare-btn" data-id="' +
        escapeHtml(p.id) +
        '" data-compare-id="' +
        escapeHtml(p.id) +
        '" aria-pressed="false" aria-label="' +
        escapeHtml("Compare " + p.name) +
        '"><svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg><span>Compare</span></button>\n'
      : "";
  if (p.comingSoon) {
    return (
      '        <div class="pdp-actions">\n' +
      '          <button type="button" class="btn btn-primary btn-lg pdp-cta-btn yl-notify-toggle" data-notify-for="' +
      escapeHtml(p.id) +
      '">Notify me when it launches</button>\n' +
      pdpCompareBtn +
      "        </div>\n" +
      '        <p class="pdp-express muted">Coming soon. Leave your email and you will hear the moment this batch is ready.</p>\n'
    );
  }
  if (isSoldOut(p)) {
    const alts = scentAlternatives.findInStockAlternatives(p, opts && opts.products, { limit: 3 });
    const altsHtml = scentAlternatives.renderAlternativesShelfHtml(p, alts, {
      categoryLabelMap: opts && opts.categoryLabelMap
    });
    return (
      '        <div class="pdp-actions">\n' +
      '          <button type="button" class="btn btn-primary btn-lg pdp-cta-btn yl-notify-toggle" data-notify-for="' +
      escapeHtml(p.id) +
      '">Notify me when it is back</button>\n' +
      pdpCompareBtn +
      "        </div>\n" +
      '        <p class="pdp-express muted">Sold out for now. Small batches come back around; we will email you when this one does.</p>\n' +
      (altsHtml ? "        " + altsHtml + "\n" : "")
    );
  }
  const subCats = new Set(["salves", "soaks", "body", "ritual"]);
  const subscribeHtml =
    p.id !== "yallternative-gift-card" && subCats.has(String(p.category || "").toLowerCase())
      ? '        <div class="pdp-subscribe-box" id="pdpSubscribeBox" data-product-id="' +
        escapeHtml(p.id) +
        '" data-discount="10">\n' +
        '          <div class="pdp-subscribe-card is-active" data-mode="once">\n' +
        '            <label class="pdp-subscribe-option"><input type="radio" name="pdpPurchaseMode" value="once" checked> <span>One-time purchase</span> <span class="pdp-subscribe-price" id="pdpOneTimePrice">' +
        formatMoney(p.price) +
        "</span></label>\n" +
        "          </div>\n" +
        '          <div class="pdp-subscribe-card" data-mode="subscribe">\n' +
        '            <label class="pdp-subscribe-option"><input type="radio" name="pdpPurchaseMode" value="subscribe"> <span>Subscribe &amp; Save 10%</span> <span class="pdp-subscribe-price" id="pdpSubscribePrice"></span></label>\n' +
        '            <div class="pdp-subscribe-controls" id="pdpSubscribeControls" hidden>\n' +
        '              <label for="pdpSubscribeInterval" class="pdp-subscribe-cadence-label">Delivery cadence</label>\n' +
        '              <select id="pdpSubscribeInterval" name="intervalKey" aria-label="Delivery cadence">\n' +
        '                <option value="every-30-days">Every 30 days</option>\n' +
        '                <option value="every-60-days">Every 60 days</option>\n' +
        '                <option value="every-90-days">Every 90 days</option>\n' +
        "              </select>\n" +
        '              <p class="pdp-subscribe-reassurance" id="pdpSubscribeReassurance">Skip, pause, or cancel anytime from your order link.</p>\n' +
        '              <p class="muted" id="pdpSubscribeStatus" role="status" aria-live="polite" hidden></p>\n' +
        "            </div>\n" +
        "          </div>\n" +
        "        </div>\n"
      : "";
  return (
    subscribeHtml +
    '        <div class="pdp-actions">\n' +
    '          <div class="pdp-qty" role="group" aria-label="Quantity">\n' +
    '            <button type="button" class="pdp-qty-btn" data-qty-step="-1" aria-label="Decrease quantity">&minus;</button>\n' +
    '            <input type="number" class="pdp-qty-input" id="pdpQty" name="quantity" inputmode="numeric" min="1" max="' +
    (typeof selectedStock(p) === "number" && selectedStock(p) > 0
      ? Math.min(selectedStock(p), 10)
      : 10) +
    '" value="1" aria-label="Quantity">\n' +
    '            <button type="button" class="pdp-qty-btn" data-qty-step="1" aria-label="Increase quantity">+</button>\n' +
    "          </div>\n" +
    '          <button type="button" class="btn btn-primary btn-lg pdp-cta-btn yl-add-item" id="pdpAddToCart"' +
    addToCartAttrs(p, categoryLabel) +
    ' data-item-quantity="1">Add to Cart</button>\n' +
    '          <button type="button" class="btn btn-outline btn-lg pdp-buy-now-btn yl-buy-now" id="pdpBuyNow"' +
    addToCartAttrs(p, categoryLabel) +
    ' data-item-quantity="1">Buy Now</button>\n' +
    /* aria-label carries a product name in the middle ("Save Sleep Salve for
       later"), so it needs the tpl mechanism the same as the shop-card
       version of this button (main.js cardHTML) -- see main.js's
       syncWishButtons(), which recomputes this same tpl key + vars (instead
       of English string-replacement) so the wished/not-wished toggle stays
       correct once this label can actually be translated. */
    '          <button type="button" class="wish-btn pdp-wish-btn" data-id="' +
    escapeHtml(p.id) +
    '" aria-pressed="false" data-i18n-tpl-aria-label="tpl.saveForLater" data-i18n-vars="' +
    i18nVarsAttr({ product: p.name }) +
    '" aria-label="' +
    escapeHtml("Save " + p.name + " for later") +
    '"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></button>\n' +
    pdpCompareBtn +
    "        </div>\n" +
    '        <div class="pdp-express-mount" id="pdpExpressCheckout" hidden></div>\n' +
    '        <p class="pdp-express muted">Apple Pay, Google Pay, Link &amp; major cards at checkout via Stripe.</p>\n'
  );
}

function renderPdpVolumeDealHtml(p, volumePricing) {
  if (!p || p.comingSoon || isSoldOut(p) || p.id === "yallternative-gift-card") return "";
  const rules = Array.isArray(volumePricing) ? volumePricing : [];
  const match = rules.find(function (r) {
    if (!r || r.enabled === false || r.category !== p.category) return false;
    if (!r.qualifyingVariant) return true;
    const qv = String(r.qualifyingVariant).toLowerCase();
    if (
      p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.some(function (o) {
        return (
          o &&
          !o.soldOut &&
          String(o.label || "")
            .toLowerCase()
            .indexOf(qv) !== -1
        );
      })
    ) {
      return true;
    }
    return productSizeLabel(p).toLowerCase().indexOf(qv) !== -1;
  });
  if (!match) return "";
  const minQty = Number(match.minQuantity) || 2;
  const unitPrice = formatMoney(match.unitPrice);
  const itemNoun = match.category === "salves" ? "salves" : "items";
  const itemText =
    (match.qualifyingVariant ? String(match.qualifyingVariant) + " " : "") + itemNoun;
  return (
    '        <p class="pdp-volume-deal" data-i18n-tpl="tpl.pdpVolumeDeal" data-i18n-vars="' +
    i18nVarsAttr({
      min: String(minQty),
      item: itemText,
      price: unitPrice
    }) +
    '">Mix &amp; match: buy ' +
    minQty +
    "+ " +
    escapeHtml(itemText) +
    " for " +
    escapeHtml(unitPrice) +
    " each — applied automatically in your cart.</p>\n"
  );
}

function renderPdpTrustHtml(p, shop) {
  const threshold = freeShippingDollars(shop);
  const isDigital = p.id === "yallternative-gift-card";
  /* A coming-soon product has no checkout, no dispatch clock and no return
     window running -- but the physical strip below was rendering anyway, so
     five PDPs promised "ships in 1-3 business days" and "Secure checkout by
     Stripe" directly underneath their own "Estimated Batch Date: Late
     October 2026" and a notify-me form (audit C, finding H2). The gift card
     already proved this strip can be conditional; this is the same branch,
     wired to comingSoon and saying only what is true today. */
  const isComingSoon = !!p.comingSoon;
  const items = isComingSoon
    ? [
        [
          "calendar",
          p.estimatedBatchDate
            ? "Not for sale yet &middot; estimated batch date " + escapeHtml(p.estimatedBatchDate)
            : "Not for sale yet &middot; this batch has no date on it we would stand behind",
          /* Only the dated branch needs a template: the date varies per
             product, so no single English phrase matches every product's
             version of it. The no-date branch is fixed text and translates
             the ordinary way. */
          p.estimatedBatchDate
            ? ' data-i18n-tpl="tpl.notForSaleBatchDate" data-i18n-vars="' +
              i18nVarsAttr({ date: p.estimatedBatchDate }) +
              '"'
            : ""
        ],
        ["mail", "Leave your email above and you will hear the day it lands"],
        ["heart", "Handmade in small batches by one person in Landrum, SC"]
      ]
    : isDigital
      ? [
          ["mail", "Sent by email, to you or straight to the recipient"],
          ["lock", "Secure checkout by Stripe"],
          ["heart", "Queer-owned, Southern-raised, made in Landrum, SC"]
        ]
      : [
          [
            "truck",
            (threshold > 0
              ? "Free tracked shipping at " + formatMoney(threshold) + "+"
              : "Flat $10 tracked shipping") +
              " · ships from Landrum, SC in 1&ndash;3 business days"
          ],
          [
            "refresh",
            "Sealed items and unworn apparel exchange within 14 days &middot; damaged or wrong? email within 7 days and I&#39;ll make it right"
          ],
          ["lock", "Encrypted checkout — your card details stay on Stripe&#39;s servers"],
          ["heart", "Handmade in small batches by one person in Landrum, SC"]
        ];
  const icons = {
    truck:
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
    refresh:
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
    lock: '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    heart:
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
    mail: '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
    calendar:
      '<svg class="yl-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
  };
  const stripLabel = isComingSoon
    ? "Availability and how to hear when it lands"
    : "Shipping, returns and checkout";
  return (
    '        <ul class="pdp-trust" aria-label="' +
    stripLabel +
    '">\n' +
    items
      .map(function (it) {
        return (
          "          <li>" + icons[it[0]] + "<span" + (it[2] || "") + ">" + it[1] + "</span></li>"
        );
      })
      .join("\n") +
    "\n        </ul>\n" +
    (isDigital
      ? ""
      : '        <p class="pdp-policy-link"><a href="../policies.html">Full shipping &amp; returns policy</a></p>\n')
  );
}

/**
 * Etsy track record as plain, attributed text. Etsy's Star Seller terms and
 * trademark policy forbid its badges/logo off-platform; a stated, sourced
 * figure is allowed and, per Baymard, the count matters more than the average.
 */
function renderEtsyProofHtml(shop) {
  if (!shop || !shop.rating || !shop.reviewCount) return "";
  const url = safeUrl(shop.etsyShopUrl || "") || "https://www.etsy.com/";
  const salesNum = Number(shop.sales);
  const safeSales =
    Number.isFinite(salesNum) && salesNum > 0
      ? " &middot; " + escapeHtml(String(Math.floor(salesNum))) + "+ orders"
      : "";
  return (
    '        <p class="pdp-etsy-proof">' +
    '<span class="stars" data-stars="' +
    fullStars(shop.rating) +
    '" aria-hidden="true">' +
    starsHtml(shop.rating) +
    "</span> " +
    '<strong data-i18n-tpl="tpl.avgOutOf5" data-i18n-vars="' +
    i18nVarsAttr({ avg: Number(shop.rating).toFixed(1) }) +
    '">' +
    Number(shop.rating).toFixed(1) +
    ' out of 5</strong> &middot; <a href="' +
    escapeHtml(url) +
    '" target="_blank" rel="noopener noreferrer">my Etsy shop<span class="sr-only"> (opens in new tab)</span></a>' +
    safeSales +
    "</p>\n"
  );
}

/**
 * @param {Object} p product
 * @param {Array} reviews every site review; this filters to p's own
 * @param {Object} [options]
 * @param {boolean} [options.suppressSummary] hide the averaged star summary
 *   while still publishing the review cards. Set for coming-soon products:
 *   an unreleased batch must not advertise a rating, but the PDP used to be
 *   handed an EMPTY array instead, so it printed "No reviews of this one
 *   yet" about products whose real Etsy reviews /reviews.html was publishing
 *   on the very same site (audit C, finding H1). Suppress the number, never
 *   the reviews, and never assert a falsehood about them.
 */
function renderPdpReviewsHtml(p, reviews, options) {
  const opts = options || {};
  const mine = (reviews || []).filter(function (r) {
    return r && r.productId === p.id && Number(r.rating) >= 1;
  });
  const count = mine.length;
  const avg = count
    ? mine.reduce(function (s, r) {
        return s + Number(r.rating);
      }, 0) / count
    : 0;
  const cards = mine
    .slice()
    .sort(function (a, b) {
      return String(b.date || "").localeCompare(String(a.date || ""));
    })
    .map(function (r) {
      const fromEtsy = /\(Etsy\)\s*$/i.test(r.name || "");
      let dateLabel = "";
      if (r.date) {
        const d = new Date(r.date + "T00:00:00Z");
        if (!isNaN(d.getTime())) {
          dateLabel = d.toLocaleDateString("en-US", {
            month: "short",
            year: "numeric",
            timeZone: "UTC"
          });
        }
      }
      const isVerified = Boolean(r.orderRef) || r.verifiedBuyer === true;
      const variantTagHtml = renderReviewVariantTagStatic(r, p);
      const badgesHtml =
        variantTagHtml || isVerified
          ? '              <div class="review-card-badges">' +
            variantTagHtml +
            (isVerified ? '<span class="badge badge-verified">Verified buyer</span>' : "") +
            "</div>\n"
          : "";
      const attrTagsHtml =
        (r.skinType
          ? '<span class="review-attr-badge">Skin: ' + escapeHtml(r.skinType) + "</span>"
          : "") +
        (r.scentFeel
          ? '<span class="review-attr-badge">Scent: ' + escapeHtml(r.scentFeel) + "</span>"
          : "");
      const attrsHtml = attrTagsHtml
        ? '            <div class="review-card-attrs">' + attrTagsHtml + "</div>\n"
        : "";
      const ownerReplyHtml = r.ownerReply
        ? '            <div class="review-owner-reply"><p class="review-owner-reply-label">Reply from Savanna</p><p>' +
          escapeHtml(r.ownerReply) +
          "</p></div>\n"
        : "";
      return (
        '          <article class="quote-card review-card">\n' +
        '            <div class="review-card-top">\n' +
        '              <span class="stars" data-stars="' +
        fullStars(r.rating) +
        '" aria-hidden="true">' +
        starsHtml(r.rating) +
        "</span>\n" +
        '              <span class="sr-only">Rated ' +
        Number(r.rating) +
        " out of 5</span>\n" +
        badgesHtml +
        "            </div>\n" +
        attrsHtml +
        '            <blockquote class="review-text">' +
        escapeHtml(r.text) +
        "</blockquote>\n" +
        renderReviewPhotosHtmlStatic(r, p, "            ") +
        '            <footer class="review-meta"><cite>' +
        escapeHtml(r.name || "Customer") +
        "</cite>" +
        (dateLabel ? ' <span class="muted">&middot; ' + dateLabel + "</span>" : "") +
        (fromEtsy
          ? ' <span class="muted">&middot; <span data-i18n="reviews.postedOnEtsy">posted on Etsy</span></span>'
          : "") +
        "</footer>\n" +
        ownerReplyHtml +
        "            " +
        renderReviewHelpfulBtnStatic(r, p.id) +
        "\n" +
        "          </article>"
      );
    })
    .join("\n");

  const summary = !count
    ? '        <p class="pdp-reviews-summary muted">No reviews of this one yet. Used it? You would be the first.</p>\n'
    : opts.suppressSummary
      ? '        <p class="pdp-reviews-summary muted">' +
        count +
        (count === 1 ? " review" : " reviews") +
        " of this one, all from earlier batches. We are not putting a star rating on a batch nobody has held yet.</p>\n"
      : '        <p class="pdp-reviews-summary"><span class="stars" data-stars="' +
        fullStars(avg) +
        '" aria-hidden="true">' +
        starsHtml(avg) +
        /* Both spans below carry a variable in the middle (the average, the
           review count) that no single English phrase can stand in for, so
           each gets its own tpl.* key rather than relying on the whole-node
           text matcher. See translator.js's file header. */
        '</span> <strong data-i18n-tpl="tpl.avgOutOf5" data-i18n-vars="' +
        i18nVarsAttr({ avg: avg.toFixed(1) }) +
        '">' +
        avg.toFixed(1) +
        ' out of 5</strong> <span data-i18n-tpl="tpl.pdpReviewsSummary' +
        (count === 1 ? "One" : "Other") +
        '" data-i18n-vars="' +
        i18nVarsAttr({ count: count }) +
        '">from ' +
        count +
        (count === 1 ? " review" : " reviews") +
        " of this product</span></p>\n";

  const disclosure =
    count &&
    mine.some(function (r) {
      return /\(Etsy\)\s*$/i.test(r.name || "");
    })
      ? '        <p class="pdp-reviews-disclosure muted"><small>Reviews marked &ldquo;posted on Etsy&rdquo; were left on my Etsy shop and are reproduced in the reviewer&rsquo;s own words, unedited.</small></p>\n'
      : "";

  const distHtml =
    count && !opts.suppressSummary
      ? '      <div class="pdp-reviews-distribution" id="pdpReviewsDistribution">' +
        renderReviewsDistributionHtml(mine) +
        "</div>\n"
      : "";

  const hasReviewAttrs = Boolean(
    p && !["apparel", "gift-cards", "potions"].includes(String(p.category || "").toLowerCase())
  );
  const SKIN_TYPES = ["Dry", "Normal", "Sensitive", "Oily/Combo"];
  const SCENT_FEELS = ["Subtle", "Balanced", "Bold"];

  let controlsHtml = "";
  if (count) {
    const starCounts = [0, 0, 0, 0, 0];
    mine.forEach(function (r) {
      const v = Math.round(clampRating(r && r.rating, 0));
      if (v >= 1 && v <= 5) starCounts[v - 1]++;
    });
    let chipHtml =
      '<button class="filter-pill active" type="button" data-rating="all" aria-pressed="true" data-i18n-tpl="tpl.reviewsAll" data-i18n-vars="' +
      i18nVarsAttr({ count: count }) +
      '">All ratings (' +
      count +
      ")</button>";
    for (let star = 5; star >= 1; star--) {
      const sc = starCounts[star - 1];
      chipHtml +=
        '<button class="filter-pill" type="button" data-rating="' +
        star +
        '" aria-pressed="false"' +
        (sc === 0 ? ' disabled aria-disabled="true"' : "") +
        ' data-i18n-tpl-aria-label="' +
        (sc === 1 ? "tpl.reviewsStarAriaOne" : "tpl.reviewsStarAria") +
        '" data-i18n-vars="' +
        i18nVarsAttr({ star: star, count: sc }) +
        '" aria-label="' +
        star +
        " star, " +
        sc +
        (sc === 1 ? " review" : " reviews") +
        '">' +
        star +
        "★ (" +
        sc +
        ")</button>";
    }
    const photoCount = countReviewsWithPhotosStatic(mine);
    chipHtml += renderPhotoFilterPillStatic(photoCount);

    const hasMultiVariants =
      p && p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 1;
    const reviewVariants = [];
    if (hasMultiVariants) {
      const seenV = new Set();
      mine.forEach(function (r) {
        const v = r && typeof r.variant === "string" ? r.variant.trim() : "";
        if (v && !seenV.has(v.toLowerCase())) {
          seenV.add(v.toLowerCase());
          reviewVariants.push(v);
        }
      });
    }
    let variantSelectHtml = "";
    if (hasMultiVariants && reviewVariants.length > 0) {
      const vLabel = String((p.variants && p.variants.name) || "Option").trim();
      const allLabel = vLabel.toLowerCase() === "size" ? "Size: All sizes" : vLabel + ": All";
      const orderedOpts = [];
      const addedKeys = new Set();
      p.variants.options.forEach(function (opt) {
        const lbl = opt && typeof opt.label === "string" ? opt.label.trim() : "";
        if (lbl && !addedKeys.has(lbl.toLowerCase())) {
          addedKeys.add(lbl.toLowerCase());
          orderedOpts.push(lbl);
        }
      });
      reviewVariants.forEach(function (v) {
        if (!addedKeys.has(v.toLowerCase())) {
          addedKeys.add(v.toLowerCase());
          orderedOpts.push(v);
        }
      });
      variantSelectHtml =
        '            <label for="pdpReviewVariantFilter" class="sr-only">Filter reviews by ' +
        escapeHtml(vLabel.toLowerCase()) +
        "</label>\n" +
        '            <span class="yl-select-wrap"><select id="pdpReviewVariantFilter" name="pdp_review_variant" class="reviews-select">\n' +
        '              <option value="all">' +
        escapeHtml(allLabel) +
        "</option>\n" +
        orderedOpts
          .map(function (opt) {
            return (
              '              <option value="' +
              escapeHtml(opt) +
              '">' +
              escapeHtml(vLabel + ": " + opt) +
              "</option>\n"
            );
          })
          .join("") +
        "            </select></span>\n";
    }

    let attrFiltersHtml = "";
    if (hasReviewAttrs) {
      const renderAttrButtons = function (attrName, values) {
        return values
          .map(function (val) {
            const matches = mine.filter(function (r) {
              return (
                r &&
                typeof r[attrName] === "string" &&
                r[attrName].trim().toLowerCase() === val.toLowerCase()
              );
            }).length;
            return (
              '<button class="filter-pill" type="button" data-attr="' +
              attrName +
              '" data-val="' +
              escapeHtml(val) +
              '" aria-pressed="false"' +
              (matches === 0 ? ' disabled aria-disabled="true"' : "") +
              ">" +
              escapeHtml(val) +
              '<span class="facet-count">(' +
              matches +
              ")</span></button>"
            );
          })
          .join("");
      };
      attrFiltersHtml =
        '          <div class="review-attr-filters">\n' +
        '            <div class="review-attr-group" role="group" aria-label="Filter reviews by skin type">\n' +
        '              <span class="review-attr-filter-label">Skin type:</span>\n' +
        "              " +
        renderAttrButtons("skinType", SKIN_TYPES) +
        "\n            </div>\n" +
        '            <span class="review-attr-divider" aria-hidden="true"></span>\n' +
        '            <div class="review-attr-group" role="group" aria-label="Filter reviews by scent strength">\n' +
        '              <span class="review-attr-filter-label">Scent:</span>\n' +
        "              " +
        renderAttrButtons("scentFeel", SCENT_FEELS) +
        "\n            </div>\n" +
        "          </div>\n";
    }

    controlsHtml =
      '      <div class="pdp-reviews-controls">\n' +
      '        <div class="reviews-filter-container pdp-reviews-filter-bar">\n' +
      '          <div class="field reviews-search-field">\n' +
      '            <label for="pdpReviewSearchInput" class="sr-only">Search reviews of this product</label>\n' +
      '            <div class="search-input-wrap">\n' +
      '              <svg class="icon-search" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>\n' +
      '              <input type="search" id="pdpReviewSearchInput" name="pdp_review_search" placeholder="Search reviews of this product…" autocomplete="off">\n' +
      "            </div>\n" +
      "          </div>\n" +
      '          <div class="reviews-select-group">\n' +
      variantSelectHtml +
      '            <label for="pdpReviewSort" class="sr-only">Sort reviews</label>\n' +
      '            <span class="yl-select-wrap"><select id="pdpReviewSort" name="pdp_review_sort" class="reviews-select">\n' +
      '              <option value="newest">Sort: Newest first</option>\n' +
      '              <option value="helpful">Sort: Most helpful</option>\n' +
      '              <option value="highest">Sort: Highest rated</option>\n' +
      '              <option value="lowest">Sort: Lowest rated</option>\n' +
      '              <option value="photos"' +
      (photoCount === 0 ? " disabled" : "") +
      ">Sort: With photos first</option>\n" +
      "            </select></span>\n" +
      "          </div>\n" +
      "        </div>\n" +
      '        <div class="reviews-toolbar' +
      (hasReviewAttrs ? " reviews-hub-chips" : "") +
      '">\n' +
      '          <div class="filter-row review-rating-chips" role="group" aria-label="Filter reviews by star rating">' +
      chipHtml +
      "</div>\n" +
      attrFiltersHtml +
      "        </div>\n" +
      '        <div class="reviews-count-banner" id="pdpReviewsCountBanner" aria-live="polite">Showing ' +
      count +
      (count === 1 ? " review" : " reviews") +
      "</div>\n" +
      '        <div id="pdpReviewsEmptyState" class="reviews-empty-state" hidden>\n' +
      "          <p>No reviews found matching your selected filters.</p>\n" +
      '          <button type="button" class="btn btn-sm btn-outline" id="pdpReviewsResetBtn">Clear Filters</button>\n' +
      "        </div>\n" +
      "      </div>\n";
  }

  const formVariantHtml =
    p && p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 1
      ? '          <div class="field"><label for="review_variant">' +
        escapeHtml(String(p.variants.name || "Option").trim()) +
        ' <small class="muted">(optional)</small></label><select id="review_variant" name="variant"><option value="">Select ' +
        escapeHtml(
          String(p.variants.name || "option")
            .trim()
            .toLowerCase()
        ) +
        " (optional)</option>" +
        p.variants.options
          .filter(function (o) {
            return o && typeof o.label === "string" && o.label.trim();
          })
          .map(function (o) {
            const lbl = o.label.trim();
            return '<option value="' + escapeHtml(lbl) + '">' + escapeHtml(lbl) + "</option>";
          })
          .join("") +
        "</select></div>\n"
      : "";

  const formAttrPickersHtml = hasReviewAttrs
    ? '          <div class="field">\n' +
      '            <span class="review-attr-field-label" id="reviewSkinLabel">Skin Type <small class="muted">(optional)</small></span>\n' +
      '            <input type="hidden" id="review_skin_type" name="skinType" value="">\n' +
      '            <div class="review-attr-pills" role="group" aria-labelledby="reviewSkinLabel">\n' +
      SKIN_TYPES.map(function (val) {
        return (
          '              <button class="filter-pill review-attr-pill" type="button" data-attr-input="review_skin_type" data-attr-value="' +
          escapeHtml(val) +
          '" aria-pressed="false">' +
          escapeHtml(val) +
          "</button>"
        );
      }).join("\n") +
      "\n            </div>\n" +
      "          </div>\n" +
      '          <div class="field">\n' +
      '            <span class="review-attr-field-label" id="reviewScentLabel">Scent Strength <small class="muted">(optional)</small></span>\n' +
      '            <input type="hidden" id="review_scent_feel" name="scentFeel" value="">\n' +
      '            <div class="review-attr-pills" role="group" aria-labelledby="reviewScentLabel">\n' +
      SCENT_FEELS.map(function (val) {
        return (
          '              <button class="filter-pill review-attr-pill" type="button" data-attr-input="review_scent_feel" data-attr-value="' +
          escapeHtml(val) +
          '" aria-pressed="false">' +
          escapeHtml(val) +
          "</button>"
        );
      }).join("\n") +
      "\n            </div>\n" +
      "          </div>\n"
    : "";

  return (
    '    <section class="pdp-reviews" id="pdpReviews" aria-labelledby="pdpReviewsHeading">\n' +
    '      <div class="section-head">\n' +
    '        <h2 id="pdpReviewsHeading">Reviews</h2>\n' +
    summary +
    disclosure +
    "      </div>\n" +
    distHtml +
    controlsHtml +
    (count
      ? '      <div id="pdpReviewsGrid" class="grid grid-3 reviews-list" data-product-id="' +
        escapeHtml(p.id) +
        '">\n' +
        cards +
        "\n      </div>\n"
      : "") +
    '      <div class="review-form-wrap">\n' +
    /* data-i18n-tpl points translator.js at tpl.writeReviewOf ("Write a
       review of {product}"); the whole-node text matcher could never match
       this heading on its own, since no single English phrase equals every
       product's version of it. */
    '        <h3 data-i18n-tpl="tpl.writeReviewOf" data-i18n-vars="' +
    i18nVarsAttr({ product: p.name }) +
    '">Write a review of ' +
    escapeHtml(p.name) +
    "</h3>\n" +
    '        <p class="review-form-confirm" id="reviewFormConfirm" role="status" aria-live="polite"><span class="glyph" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="icon-check"><polyline points="20 6 9 17 4 12"/></svg></span><span>Thanks, y\'all! Your review\'s been sent in. Savanna reads every one before it\'s posted, so it might take a few days to show up.</span></p>\n' +
    '        <p class="contact-form-error" id="reviewFormError" role="alert">Couldn\'t send your review right now — please double-check all required fields and try again, or email <a href="mailto:hello@yallternativeliving.com">hello@yallternativeliving.com</a>.</p>\n' +
    '        <form class="review-form" id="reviewForm" action="/api/review" method="post" enctype="multipart/form-data">\n' +
    '          <input type="hidden" name="productId" id="reviewProductId" value="' +
    escapeHtml(p.id) +
    '">\n' +
    '          <input type="hidden" name="product" id="reviewProductName" value="' +
    escapeHtml(p.name) +
    '">\n' +
    '          <div class="field"><label for="review_name">Name or handle</label><input type="text" id="review_name" name="name" required autocomplete="name" placeholder="Your name or @handle"></div>\n' +
    '          <div class="field"><label for="review_email">Email <small class="muted">(never published)</small></label><input type="email" id="review_email" name="email" autocomplete="email" placeholder="you@email.com"></div>\n' +
    '          <div class="field field-wide"><label for="review_rating">Rating</label><select id="review_rating" name="rating" required><option value="" data-i18n="reviews.selectRating">Select a rating</option><option value="5" data-i18n="reviews.star5">★★★★★ (5: loved it)</option><option value="4" data-i18n="reviews.star4">★★★★☆ (4: really good)</option><option value="3" data-i18n="reviews.star3">★★★☆☆ (3: it\'s fine)</option><option value="2" data-i18n="reviews.star2">★★☆☆☆ (2: not great)</option><option value="1" data-i18n="reviews.star1">★☆☆☆☆ (1: disappointed)</option></select></div>\n' +
    formVariantHtml +
    formAttrPickersHtml +
    '          <div class="field field-wide"><label for="review_text">Your review</label><textarea id="review_text" name="review" rows="4" required maxlength="1000" placeholder="' +
    (p.id === "yallternative-gift-card"
      ? "How was sending or redeeming your gift card?"
      : "How did it feel, smell, or hold up?") +
    '"></textarea></div>\n' +
    '          <div class="field field-wide"><label for="review_photos"><span data-i18n="reviews.photosLabel">Photos</span> <small class="muted" data-i18n="reviews.photosOptional">(optional, up to 3)</small></label><input type="file" id="review_photos" name="photos" accept="image/jpeg,image/png,image/webp" multiple aria-describedby="review_photos_hint"><p id="review_photos_hint" class="review-form-note" data-i18n="reviews.photosHint">Optional: JPEG, PNG, or WebP. Up to 3 photos, max 4 MB each (10 MB total). Reviewed before publishing.</p><p id="review_photos_error" class="review-photo-error" role="alert" hidden></p></div>\n' +
    '          <button class="btn btn-primary" type="submit">Submit review</button>\n' +
    '          <div class="form-hp" aria-hidden="true" inert>\n' +
    '            <label for="review_website">Leave this field blank</label>\n' +
    '            <input type="text" id="review_website" name="review_website" tabindex="-1" autocomplete="section-hp off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" aria-hidden="true">\n' +
    "          </div>\n" +
    "        </form>\n" +
    "      </div>\n" +
    "    </section>\n"
  );
}

function renderPdpQaHtml(p) {
  const seed = Array.isArray(p && p.qa) ? p.qa : [];
  const seedHtml = seed
    .filter((q) => q && q.question && q.answer)
    .map(
      (q) =>
        '        <li class="pdp-qa-item"><p class="pdp-qa-q">Q: ' +
        escapeHtml(q.question) +
        '</p><p class="pdp-qa-a">A: ' +
        escapeHtml(q.answer) +
        "</p></li>\n"
    )
    .join("");
  return (
    '    <section class="pdp-qa" id="pdpQa" data-product-id="' +
    escapeHtml(p.id) +
    '" aria-labelledby="pdpQaHeading">\n' +
    '      <div class="pdp-qa-head">\n' +
    '        <h2 id="pdpQaHeading">Questions &amp; Answers</h2>\n' +
    '        <button type="button" class="btn btn-outline btn-sm" id="pdpQaToggleBtn" aria-expanded="false" aria-controls="pdpQaForm">Ask a Question</button>\n' +
    "      </div>\n" +
    '      <ul class="pdp-qa-list" id="pdpQaList">\n' +
    seedHtml +
    "      </ul>\n" +
    '      <form class="pdp-qa-form" id="pdpQaForm" data-turnstile-action="product_question" hidden>\n' +
    '        <div class="field"><label for="qa_name">Your name</label><input type="text" id="qa_name" name="askerName" required maxlength="80" autocomplete="name"></div>\n' +
    '        <div class="field"><label for="qa_email">Email <small class="muted">(optional, never published — get notified when answered)</small></label><input type="email" id="qa_email" name="askerEmail" autocomplete="email"></div>\n' +
    '        <div class="field"><label for="qa_question">Your question</label><textarea id="qa_question" name="question" rows="3" required minlength="10" maxlength="800" placeholder="Ask about scent, texture, or ingredients..."></textarea></div>\n' +
    '        <div class="form-hp" aria-hidden="true" inert><label for="qa_website">Leave blank</label><input type="text" id="qa_website" name="qa_website" tabindex="-1" autocomplete="off"></div>\n' +
    '        <div class="yl-turnstile-slot"></div>\n' +
    '        <button type="submit" class="btn btn-primary btn-sm">Submit question</button>\n' +
    '        <p class="muted" id="pdpQaStatus" role="status" aria-live="polite" hidden></p>\n' +
    "      </form>\n" +
    "    </section>\n"
  );
}

function toIdSet(value) {
  if (!value) return new Set();
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return new Set();
}

function renderRelatedProductsHtml(p, products, categoryLabelMap, manifest, exclusions) {
  const list = Array.isArray(products) ? products : [];
  let ritualExcluded;
  let bundleExcluded;
  if (exclusions instanceof Set || Array.isArray(exclusions)) {
    ritualExcluded = toIdSet(exclusions);
    bundleExcluded = new Set();
  } else if (exclusions && typeof exclusions === "object") {
    ritualExcluded = toIdSet(exclusions.ritualIds);
    bundleExcluded = toIdSet(exclusions.bundleIds);
  } else {
    ritualExcluded = new Set();
    bundleExcluded = new Set();
  }

  const eligible = list.filter(function (q) {
    return q && q.id !== p.id && q.id !== "yallternative-gift-card";
  });
  const withoutRitual = eligible.filter(function (q) {
    return !ritualExcluded.has(q.id);
  });
  const withoutBoth = withoutRitual.filter(function (q) {
    return !bundleExcluded.has(q.id);
  });
  // Primary exclusion removes #pdpRitualSection companions; secondary exclusion
  // also removes #pdpBundlesSection members whenever at least 4 candidates remain.
  const pool = withoutBoth.length >= 4 ? withoutBoth : withoutRitual;

  const sameCat = pool.filter(function (q) {
    return q.category === p.category;
  });
  const otherFeatured = pool.filter(function (q) {
    return q.category !== p.category && q.featured;
  });
  const otherRest = pool.filter(function (q) {
    return q.category !== p.category && !q.featured;
  });
  const picks = sameCat.concat(otherFeatured, otherRest).slice(0, 4);
  if (!picks.length) return "";
  const cards = picks
    .map(function (q) {
      const range = variantPriceRange(q);
      const priceText =
        range.low === range.high
          ? formatMoney(range.low)
          : formatMoney(range.low) + " &ndash; " + formatMoney(range.high);
      const catLabel = (categoryLabelMap && categoryLabelMap[q.category]) || q.category || "";
      const badge = q.comingSoon
        ? '<span class="stock-badge coming-soon">Coming Soon</span>'
        : isSoldOut(q)
          ? '<span class="stock-badge sold-out">Sold Out</span>'
          : "";
      return (
        '        <article class="card related-card" data-id="' +
        escapeHtml(q.id) +
        '">\n' +
        '          <a class="related-card-link" href="' +
        escapeHtml(q.id) +
        '.html">\n' +
        '            <div class="card-media">' +
        pictureFromManifest(q.image, manifest, {
          alt: q.name,
          width: 600,
          height: 510,
          loading: "lazy",
          /* Two across on a phone (see .pdp-related .related-grid), two
             across up to 1024px, four across above that. */
          sizes: "(max-width: 1024px) 45vw, 25vw"
        }) +
        "</div>\n" +
        '            <div class="card-body">\n' +
        '              <span class="card-cat">' +
        escapeHtml(catLabel) +
        "</span>\n" +
        "              <h3>" +
        escapeHtml(q.name) +
        "</h3>\n" +
        '              <p class="price">' +
        priceText +
        "</p>\n" +
        (badge ? "              " + badge + "\n" : "") +
        "            </div>\n" +
        "          </a>\n" +
        "        </article>"
      );
    })
    .join("\n");
  return (
    '    <section class="pdp-related section-tight" aria-labelledby="pdpRelatedHeading">\n' +
    '      <div class="section-head">\n' +
    '        <h2 id="pdpRelatedHeading">You might also like</h2>\n' +
    "      </div>\n" +
    '      <div class="grid grid-4 related-grid">\n' +
    cards +
    "\n      </div>\n" +
    "    </section>\n"
  );
}

/**
 * Safety and sensitivities. Not a drug claim in sight: a patch-test reminder,
 * an essential-oil / nut caution where the ingredients call for one, external
 * use only, and a plain route to report a reaction -- MoCRA makes the maker
 * responsible for recording adverse events, and that only works if a shopper
 * can find where to tell her.
 */
const DEFAULT_SAFETY_NOTES = {
  externalUse:
    "For external use only. Keep away from eyes and broken skin, and keep out of reach of children.",
  patchTest:
    "New to it? Dab a little on your inner forearm and wait 24 hours before using it properly.",
  essentialOils:
    "Contains essential oils. If you are pregnant, nursing, or using it on a child, check with your doctor first.",
  nutAllergy:
    "Made with plant butters and oils that can include tree-nut-derived ingredients (see the full ingredient list above). Skip it if you have a nut allergy.",
  stopUse: "Stop using it if irritation or a rash develops.",
  reactionPrompt: "Had a reaction? Tell us and we will log it and make it right."
};

/* The words on shop.html's phone-only filter bar and bottom sheet (see
   initShopFilterSheet() in main.js). Editable under Site Settings -> Shop page ->
   "Phone filter bar wording" in /admin; each lands in one
   <!--YL:shop.filterUi.*--> marker. Keep this list and the markers in step. */
const DEFAULT_SHOP_FILTER_UI = {
  filterButton: "Filter",
  sortButton: "Sort",
  sheetTitle: "Filter & sort",
  categoryHeading: "Category",
  concernHeading: "Vibe",
  priceHeading: "Price",
  formulaHeading: "Formula & Sensitivities",
  allergenHeading: "Avoid Ingredients",
  inStockOnly: "In-Stock Only",
  applyButton: "Apply",
  clearAll: "Clear all",
  activeFilters: "Active filters",
  removeFilter: "Remove"
};

function resolveShopFilterUi(overrides) {
  const out = {};
  Object.keys(DEFAULT_SHOP_FILTER_UI).forEach(function (k) {
    const v = overrides && typeof overrides[k] === "string" ? overrides[k].trim() : "";
    out[k] = v || DEFAULT_SHOP_FILTER_UI[k];
  });
  return out;
}

function resolveSafetyNotes(overrides) {
  const out = {};
  Object.keys(DEFAULT_SAFETY_NOTES).forEach(function (k) {
    const v = overrides && typeof overrides[k] === "string" ? overrides[k].trim() : "";
    out[k] = v || DEFAULT_SAFETY_NOTES[k];
  });
  return out;
}

function renderPdpSafetyHtml(p, safetyOverrides) {
  if (!p || p.id === "yallternative-gift-card") return "";
  const copy = resolveSafetyNotes(safetyOverrides);
  const ingredientsText =
    (Array.isArray(p.ingredients) ? p.ingredients.join(" ") : "") + " " + (p.ingredientsNote || "");
  const nameAndCat = p.name + " " + p.category;
  const isTopical =
    /salve|balm|butter|scrub|oil|soak|tea|spray|salt|deodorant|mist/i.test(nameAndCat) &&
    !/keychain|talisman|apparel|shirt|tank|gift/i.test(nameAndCat) &&
    resolveIngredientsLabel(p) !== "Materials";
  if (!isTopical) return "";
  // "No essential oils" must not trip the essential-oil caution: test the
  // ingredient list only, and let an explicit "free" statement win.
  const saysFree =
    /no (added )?essential oils|essential-oil-free|free (from|of) (added )?essential oils/i.test(
      ingredientsText +
        " " +
        (p.blurb || "") +
        " " +
        (Array.isArray(p.tags) ? p.tags.join(" ") : "")
    );
  const hasEssentialOils =
    !saysFree && /essential oil/i.test(Array.isArray(p.ingredients) ? p.ingredients.join(" ") : "");
  const hasNuts = /almond|nut|shea/i.test(ingredientsText);
  const notes = [];
  notes.push(escapeHtml(copy.externalUse));
  notes.push(escapeHtml(copy.patchTest));
  if (hasEssentialOils) notes.push(escapeHtml(copy.essentialOils));
  if (hasNuts) notes.push(escapeHtml(copy.nutAllergy));
  notes.push(escapeHtml(copy.stopUse));
  // Always visible (not an accordion): safety copy should never be a click away.
  return (
    '      <section class="pdp-safety" aria-labelledby="pdpSafetyHeading">\n' +
    '        <h2 id="pdpSafetyHeading" class="pdp-safety-title">Safety &amp; sensitivities</h2>\n' +
    '        <ul class="pdp-safety-list">\n' +
    notes
      .map(function (n) {
        return "          <li>" + n + "</li>";
      })
      .join("\n") +
    "\n        </ul>\n" +
    '        <p class="muted pdp-safety-foot"><small><a href="../safety.html">' +
    escapeHtml(copy.reactionPrompt) +
    "</a> Handmade self-care, not medicine: nothing here is meant to diagnose, treat, cure or prevent any condition.</small></p>\n" +
    "      </section>\n"
  );
}

/* Fixed allowlist of product tags that have matching [data-tag] filter pills
   on shop.html. Tags outside this set (such as instant-delivery on gift cards)
   stay plain text so PDPs never emit dead filter links. */
const SHOP_FILTERABLE_TAGS = Object.freeze({
  vegan: "Vegan",
  "essential-oil-free": "Essential Oil Free",
  unscented: "Unscented",
  "sensitive-safe": "Sensitive Safe"
});

function formatPdpTagLabel(tag) {
  const key = String(tag || "").trim();
  if (Object.hasOwn(SHOP_FILTERABLE_TAGS, key)) return SHOP_FILTERABLE_TAGS[key];
  return key.replace(/-/g, " ").replace(/^\w/, function (c) {
    return c.toUpperCase();
  });
}

function renderPdpGoodToKnowHtml(p, sizeLabel) {
  const rows = [];
  /* productSizeLabel() prefixes a multi-option list with "Sizes: " for the
     eyebrow line, where it stands on its own. In this table the term already
     names the row, so a plural list becomes "Sizes" and the prefix comes off
     -- the row used to read "Size: Sizes Single Soak · 3-Pack". */
  if (sizeLabel) {
    if (sizeLabel.indexOf("Sizes: ") === 0) {
      rows.push({ term: "Sizes", html: escapeHtml(sizeLabel.slice("Sizes: ".length)) });
    } else {
      rows.push({ term: "Size", html: escapeHtml(sizeLabel) });
    }
  }
  const scent = typeof p.scent === "string" ? p.scent.trim() : "";
  if (scent) {
    rows.push({
      term: "Scent",
      ddClass: "pdp-fact-links",
      html:
        '<a class="pdp-fact-link" href="../shop.html?scent=' +
        encodeURIComponent(scent) +
        '">' +
        escapeHtml(scent) +
        PDP_ARROW_SVG +
        "</a>"
    });
  }
  if (Array.isArray(p.tags) && p.tags.length) {
    const cleanTags = p.tags
      .map(function (t) {
        return String(t || "").trim();
      })
      .filter(Boolean);
    const hasFilterable = cleanTags.some(function (t) {
      return Object.hasOwn(SHOP_FILTERABLE_TAGS, t);
    });
    if (hasFilterable) {
      rows.push({
        term: "Good to know",
        ddClass: "pdp-fact-links",
        html: cleanTags
          .map(function (t) {
            const label = formatPdpTagLabel(t);
            if (Object.hasOwn(SHOP_FILTERABLE_TAGS, t)) {
              return (
                '<a class="pdp-fact-link" href="../shop.html?tags=' +
                encodeURIComponent(t) +
                '">' +
                escapeHtml(label) +
                PDP_ARROW_SVG +
                "</a>"
              );
            }
            return '<span class="pdp-fact-text">' + escapeHtml(label) + "</span>";
          })
          .join("")
      });
    } else if (cleanTags.length) {
      rows.push({
        term: "Good to know",
        html: escapeHtml(cleanTags.map(formatPdpTagLabel).join(", "))
      });
    }
  }
  if (p.category === "apparel") {
    rows.push({ term: "Designed in", html: escapeHtml("Landrum, South Carolina") });
  } else if (p.id !== "yallternative-gift-card" && p.category !== "gift-cards") {
    rows.push({
      term: "Made in",
      html: escapeHtml("Landrum, South Carolina, in small batches")
    });
  }
  return (
    '      <dl class="pdp-facts">\n' +
    rows
      .map(function (r) {
        const ddAttr = r.ddClass ? ' class="' + r.ddClass + '"' : "";
        return (
          "        <div><dt>" +
          escapeHtml(r.term) +
          "</dt><dd" +
          ddAttr +
          ">" +
          r.html +
          "</dd></div>"
        );
      })
      .join("\n") +
    "\n      </dl>\n"
  );
}

/* ---------- Tawk.to live chat, for the generated product pages ----------
   The deferred chat loader shipped on the 16 hand-written pages and on none
   of the 20 PDPs -- which are exactly the pages where a shopper has a
   question worth asking ("will this work on eczema", "is there almond oil in
   it", "what does the 4oz cost"). It also made the privacy policy's "live on
   nearly every page" claim untrue at 16 of 37 (audit C, findings L3 and M9).

   This is the same snippet those pages carry: same deferred first-interaction
   trigger, same CMS-owned id markers, so build-security-headers.js hashes it
   into the CSP exactly as it does theirs. Keep the two byte-identical -- two
   spellings of the same script mean two hashes to read and approve.

   Emitted with EMPTY ids if the build somehow has no site config, in which
   case the loader's own guard bails before it requests anything. */
function renderTawkChatHtml(site) {
  const s = site || {};
  /* "Show live chat" switch (site.enableLiveChat, /admin). Off does not remove
     the block -- it ships the loader with EMPTY ids, which the loader's own
     first guard turns into a no-op. Removing the block instead would change
     the page's inline-script set, and qa-check.js asserts the loader is
     present and byte-identical on every page; leaving it in with empty ids
     keeps that invariant and keeps the CSP hash set to two known variants
     (on / off), both approved in scripts/inline-script-hashes.json. */
  const chatOn = s.enableLiveChat !== false;
  const propertyId = chatOn ? s.tawkToPropertyId || "" : "";
  const widgetId = chatOn ? s.tawkToWidgetId || "" : "";
  return (
    "<!-- Live chat (Tawk.to) -- placeholder, inert until real IDs are set.\n" +
    "     Free live-chat widget: https://www.tawk.to -- see DEVELOPMENT.md section 19.\n" +
    "     Replace YOUR_TAWKTO_PROPERTY_ID/YOUR_TAWKTO_WIDGET_ID below with the\n" +
    "     real embed values from your own Tawk.to dashboard (Administration ->\n" +
    "     Chat Widget). Until then this script 404s quietly and no widget\n" +
    "     appears -- nothing is broken by leaving it as-is. -->\n" +
    "<script>\n" +
    "var Tawk_API = Tawk_API || {}, Tawk_LoadStart = new Date();\n" +
    "(function () {\n" +
    "  /* Both IDs are injected from content.json by scripts/build-site-data.js.\n" +
    '     Until Savanna sets real ones, they\'re still the "YOUR_..." placeholders --\n' +
    "     in that state this used to build a live embed.tawk.to URL out of them and\n" +
    "     request it on every single page load, which 404s and buys nothing. Bail\n" +
    "     out instead, so the widget stays genuinely inert until it's configured. */\n" +
    "  var propertyId = /*YL:site.tawkToPropertyId*/ " +
    jsStringLiteral(propertyId) +
    " /*/YL:site.tawkToPropertyId*/;\n" +
    "  var widgetId = /*YL:site.tawkToWidgetId*/ " +
    jsStringLiteral(widgetId) +
    " /*/YL:site.tawkToWidgetId*/;\n" +
    "  if (!propertyId || !widgetId) return;\n" +
    '  if (propertyId.indexOf("YOUR_") === 0 || widgetId.indexOf("YOUR_") === 0) return;\n' +
    "  /* The widget SDK used to be requested on EVERY pageview -- 20 requests to\n" +
    "     embed.tawk.to plus a wss://*.tawk.to handshake, measured on a cold mobile\n" +
    "     load -- for the large majority of sessions that never open chat. Hold it\n" +
    "     until the visitor does something (scroll, tap, key). There is deliberately\n" +
    "     no idle-timeout fallback: the widget's iframe landing with no user input\n" +
    "     counted as a 0.047 layout shift on every page in the 2026-09-02\n" +
    "     measurement, and a shopper who wants chat will have scrolled first. */\n" +
    "  var loaded = false;\n" +
    '  var TRIGGERS = ["pointerdown", "keydown", "scroll", "touchstart"];\n' +
    "  var opts = { passive: true, capture: true };\n" +
    "  function load() {\n" +
    "    if (loaded) return;\n" +
    "    loaded = true;\n" +
    "    TRIGGERS.forEach(function (t) { window.removeEventListener(t, load, opts); });\n" +
    '    var s1 = document.createElement("script"), s0 = document.getElementsByTagName("script")[0];\n' +
    "    s1.async = true;\n" +
    '    s1.src = "https://embed.tawk.to/" + propertyId + "/" + widgetId;\n' +
    '    s1.charset = "UTF-8";\n' +
    "    s0.parentNode.insertBefore(s1, s0);\n" +
    "  }\n" +
    "  TRIGGERS.forEach(function (t) { window.addEventListener(t, load, opts); });\n" +
    "})();\n" +
    "</script>\n"
  );
}

/**
 * Gate the shared footer's Journal link on `site.enableJournal` so no
 * published page links to a withheld `/journal.html` (404) while the
 * Journal is turned off, and flipping the switch on restores the link
 * across every top-level, product, and journal page in one build.
 *
 * @param {string} html
 * @param {boolean} enableJournal
 * @returns {string}
 */
function applyFooterJournalGate(html, enableJournal) {
  return String(html || "").replace(
    /<!--YL:footer\.journal-->[\s\S]*?<!--\/YL:footer\.journal-->/g,
    function () {
      return enableJournal
        ? '<!--YL:footer.journal--><li><a href="/journal.html">Journal</a></li><!--/YL:footer.journal-->'
        : "<!--YL:footer.journal--><!--/YL:footer.journal-->";
    }
  );
}

/**
 * Gate the shared footer's Wholesale & Stockists link on `site.enableWholesale`
 * (defaults to true when omitted) so turning it off in `/admin` leaves zero
 * links pointing at a withheld `/wholesale.html` (404), and turning it back on
 * restores the link across every page in one build.
 *
 * @param {string} html
 * @param {boolean=} enableWholesale
 * @returns {string}
 */
function applyFooterWholesaleGate(html, enableWholesale) {
  const on = enableWholesale !== false;
  return String(html || "").replace(
    /<!--YL:footer\.wholesale-->[\s\S]*?<!--\/YL:footer\.wholesale-->/g,
    function () {
      return on
        ? '<!--YL:footer.wholesale--><li><a href="/wholesale.html">Wholesale &amp; Stockists</a></li><!--/YL:footer.wholesale-->'
        : "<!--YL:footer.wholesale--><!--/YL:footer.wholesale-->";
    }
  );
}

function renderSiteHeaderHtml(manifest, opts) {
  const m = manifest || {};
  const o = opts || {};
  /* Which nav link is the current section: "shop" for the product pages (the
     only caller until the journal post pages existed), "journal" for those. */
  const active = o.active || "shop";
  return (
    '  <header class="site-header">\n' +
    '    <nav class="nav" aria-label="Main Navigation">\n' +
    /* The apostrophe is written as &#39; on purpose. Netlify's deploy-time
       HTML post-processing used to re-serialise every attribute with SINGLE
       quotes, and a raw apostrophe then closed the attribute early: the
       accessible name of the site's primary home link became the single
       letter "Y" on all 36 pages (audit C, finding C1). That processing is
       switched off now (netlify.toml [build.processing]), but the entity
       survives ANY serializer, so the source cannot be broken that way
       again. The decoded label is identical: "Y'allternative Living home".
       Keep the entity when editing, and use it for any future attribute
       that carries the brand name. */
    '      <a class="brand" href="/" aria-label="Y&#39;allternative Living home">\n' +
    "        " +
    logoPictureHtml("assets/img/logo.png", m, "desktop") +
    "\n" +
    "        " +
    logoPictureHtml("assets/img/logo.png", m, "mobile") +
    "\n" +
    '        <span class="brand-word">Y\'allternative <small>Living</small></span>\n' +
    "      </a>\n" +
    '      <ul class="nav-links" id="navLinks">\n' +
    '        <li><a href="/">Home</a></li>\n' +
    '        <li><a href="/shop.html"' +
    (active === "shop" ? ' class="active" aria-current="page"' : "") +
    ">Shop</a></li>\n" +
    '        <li><a href="/events.html">Events</a></li>\n' +
    '        <li><a href="/about.html">About</a></li>\n' +
    '        <li><a href="/contact.html">Contact</a></li>\n' +
    /* The same Journal link the top-level pages get from their nav.journal
       marker; product pages had no slot for it, so the Journal was one click
       further away from every PDP (2026-09-09). Root-absolute like the rest
       of this header. */
    (o.enableJournal
      ? '        <li><a href="/journal.html"' +
        (active === "journal" ? ' class="active" aria-current="page"' : "") +
        ">Journal</a></li>\n"
      : "") +
    "      </ul>\n" +
    '      <div class="nav-cta">\n' +
    '        <button class="nav-search-btn" id="globalSearchTrigger" type="button" aria-label="Search catalog, articles &amp; FAQ" title="Search (Cmd+K)" aria-haspopup="dialog" aria-expanded="false" aria-controls="global-search-modal">\n' +
    '          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-search" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>\n' +
    "        </button>\n" +
    '        <button class="cart-toggle" type="button" aria-label="View your cart">\n' +
    '          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="icon-cart" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>\n' +
    '          <span class="badge cart-count" aria-live="polite"></span>\n' +
    "        </button>\n" +
    '        <button type="button" class="theme-toggle" id="themeToggle" role="switch" aria-checked="false" aria-label="Toggle dark and light mode">\n' +
    '          <span class="knob" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-moon"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg></span>\n' +
    "        </button>\n" +
    '        <button type="button" class="nav-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="navLinks">\n' +
    '          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-menu" aria-hidden="true"><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/></svg>\n' +
    "        </button>\n" +
    "      </div>\n" +
    "    </nav>\n" +
    "  </header>\n"
  );
}

function renderRestockModalHtml() {
  return (
    '  <dialog id="restock-alert-modal" class="restock-alert-modal gift-modal" role="dialog" aria-modal="true" aria-labelledby="restockModalTitle">\n' +
    '    <button type="button" class="gift-modal-close" id="closeRestockModalBtn" data-action="close-restock-modal" aria-label="Close dialog">&times;</button>\n' +
    '    <div class="gift-modal-header">\n' +
    '      <h2 id="restockModalTitle">Restock &amp; Launch Alert</h2>\n' +
    '      <p class="muted" id="restockModalSubtitle">Get an email as soon as this item is back in stock or ready to ship.</p>\n' +
    "    </div>\n" +
    '    <div id="restockModalProductInfo" class="restock-product-preview">\n' +
    /* No src attribute at all until main.js fills one in. An empty src is
       invalid HTML and, per the URL spec, resolves to the document itself --
       which is why this image reported naturalWidth 0 with currentSrc equal to
       the page URL. Chrome issues no extra request for it, but Safari has
       historically re-fetched the document for this pattern (live audit
       2026-09-02, N-1). */
    '      <img id="restockProductImg" alt="" width="56" height="56" hidden>\n' +
    "      <div>\n" +
    '        <h3 id="restockProductName">Product Name</h3>\n' +
    '        <span id="restockProductBadge" class="stock-badge coming-soon">Coming Soon</span>\n' +
    "      </div>\n" +
    "    </div>\n" +
    '    <form id="restockAlertForm" class="restock-alert-form" novalidate>\n' +
    '      <input type="hidden" id="restockProductId" name="product_id" value="">\n' +
    '      <input type="hidden" id="restockProductNameInput" name="product_name" value="">\n' +
    '      <input type="hidden" id="restockVariantInput" name="variant" value="">\n' +
    '      <div class="field">\n' +
    '        <label for="restock-email-input">Email address <span class="req">*</span></label>\n' +
    '        <input type="email" id="restock-email-input" name="email" placeholder="you@example.com" autocomplete="email" required>\n' +
    '        <span class="field-error" id="restockEmailError" aria-live="assertive" hidden></span>\n' +
    "      </div>\n" +
    '      <button type="submit" id="restockSubmitBtn" class="btn btn-primary btn-block"><span>Notify me</span></button>\n' +
    '      <div class="form-hp" aria-hidden="true" inert>\n' +
    '        <label for="restock-hp-field">Leave this field blank</label>\n' +
    '        <input type="text" id="restock-hp-field" name="website_hp" tabindex="-1" autocomplete="section-hp off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" aria-hidden="true">\n' +
    "      </div>\n" +
    "    </form>\n" +
    '    <div id="restockSuccessMessage" class="restock-success-state" aria-live="polite" hidden>\n' +
    "      <p><strong>You&rsquo;re on the list.</strong></p>\n" +
    '      <p class="muted">We\'ll drop an email in your inbox the second this batch lands.</p>\n' +
    '      <div id="restockAlternatives" class="restock-alternatives" hidden></div>\n' +
    '      <button type="button" class="btn btn-outline btn-sm" id="restockDoneBtn">Close</button>\n' +
    "    </div>\n" +
    "  </dialog>\n"
  );
}

function renderGlobalSearchModalHtml(searchConfig, options) {
  const search = searchConfig || getSearchConfig(null);
  const withMarkers = Boolean(options && options.withMarkers);
  const chipsInner = renderSearchChipsHtml(search.popularChips, "          ");
  const chipsWrapped = withMarkers
    ? "          <!--YL:search.chips-->\n" + chipsInner + "\n          <!--/YL:search.chips-->"
    : chipsInner;
  return (
    '  <dialog id="global-search-modal" class="global-search-modal gift-modal" aria-labelledby="globalSearchModalTitle" aria-modal="true">\n' +
    '    <div class="global-search-container" role="document">\n' +
    '      <div class="global-search-header">\n' +
    '        <div class="global-search-input-wrapper">\n' +
    '          <svg class="global-search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>\n' +
    '          <label for="globalSearchInput" id="globalSearchModalTitle" class="sr-only">Search catalog, articles &amp; FAQ</label>\n' +
    /* aria-haspopup="grid" (not the default listbox): each suggestion row
       carries a link and, for products, an "+ Add" button, and the APG's
       listbox pattern explicitly cannot host interactive content -- see the
       setResultsGridRole() comment in assets/js/main.js (audit C, H5). */
    '          <input type="search" id="globalSearchInput" name="q" class="global-search-input" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-haspopup="grid" aria-controls="globalSearchResultsList" aria-activedescendant="" placeholder="Search salves, soaks, FAQ…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">\n' +
    '          <button type="button" class="global-search-clear-btn" id="globalSearchClearBtn" aria-label="Clear search query" hidden>\n' +
    '            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>\n' +
    "          </button>\n" +
    "        </div>\n" +
    '        <button type="button" class="modal-close global-search-close-btn" id="globalSearchCloseBtn" aria-label="Close search dialog">&times;</button>\n' +
    "      </div>\n" +
    '      <div id="globalSearchResultCount" class="sr-only" aria-live="polite" aria-atomic="true"></div>\n' +
    '      <div class="global-search-chips-section" id="globalSearchChipsSection">\n' +
    '        <p class="global-search-chips-title" id="globalSearchChipsLabel">' +
    escapeHtml(search.chipsTitle) +
    "</p>\n" +
    '        <div class="global-search-chips-list" role="group" aria-labelledby="globalSearchChipsLabel">\n' +
    chipsWrapped +
    "\n        </div>\n" +
    "      </div>\n" +
    '      <div class="global-search-results-wrapper" id="globalSearchResultsWrapper">\n' +
    /* No role and no aria-label in the static markup on purpose: main.js
       adds role="grid" AND the label together, only while this actually
       holds result rows, and removes both for the empty and zero-result
       states. That way the container is never a grid (or a listbox) with
       structurally invalid children, and never a bare <div> carrying an
       aria-label ARIA 1.2 prohibits on the generic role (audit C, M7). */
    '        <div id="globalSearchResultsList" class="global-search-results-list" tabindex="-1"></div>\n' +
    "      </div>\n" +
    '      <div class="global-search-footer">\n' +
    '        <span class="search-key-hint"><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>\n' +
    '        <span class="search-key-hint"><kbd>↵</kbd> Select</span>\n' +
    '        <span class="search-key-hint"><kbd>ESC</kbd> Close</span>\n' +
    "      </div>\n" +
    "    </div>\n" +
    "  </dialog>\n"
  );
}

function renderPdpSizeChartHtml(product) {
  const sc = product && product.sizeChart;
  const rows = sc && Array.isArray(sc.rows) ? sc.rows.filter(Boolean) : [];
  if (!rows.length) return "";
  const bodyRows = rows
    .map(function (r) {
      return (
        "            <tr><td>" +
        escapeHtml(r.size || "") +
        "</td><td>" +
        escapeHtml(r.chest || "") +
        "</td><td>" +
        escapeHtml(r.length || "") +
        "</td><td>" +
        escapeHtml(r.notes || "") +
        "</td></tr>"
      );
    })
    .join("\n");
  return (
    '      <section class="pdp-size-chart" id="pdpSizeChart" aria-labelledby="pdpSizeChartHeading">\n' +
    '        <h2 class="pdp-section-title" id="pdpSizeChartHeading">Size &amp; Fit Guide</h2>\n' +
    (sc.fitNote
      ? '        <p class="pdp-size-chart-note muted">' + escapeHtml(sc.fitNote) + "</p>\n"
      : "") +
    '        <div class="pdp-size-chart-scroll">\n' +
    '          <table class="pdp-size-chart-table">\n' +
    "            <thead><tr><th>Size</th><th>Chest</th><th>Length</th><th>Notes</th></tr></thead>\n" +
    "            <tbody>\n" +
    bodyRows +
    "\n            </tbody>\n" +
    "          </table>\n" +
    "        </div>\n" +
    "      </section>\n"
  );
}

/**
 * @param {Object} product
 * @param {string} domain
 * @param {string} categoryLabel
 * @param {Object} productsById
 * @param {Object} categoryLabelMap
 * @param {Object} [ritualDefaults] CMS fallback headline/subtitle for the ritual section
 * @param {Object} [ctx] build context: { manifest, footerInner, reviews, products, shop }
 *   Optional so the unit tests can call this with the original arguments.
 */
function renderProductPdpHtml(
  product,
  domain,
  categoryLabel,
  productsById,
  categoryLabelMap,
  ritualDefaults,
  ctx
) {
  const c = ctx || {};
  const manifest = c.manifest || {};
  const shop = c.shop || {};
  const pTitle = escapeHtml(pdpPageTitle(product.name, product.seoTitle));
  const rawDesc = product.description || product.blurb || "";
  const pDesc = escapeHtml(rawDesc);
  const pMetaDesc = escapeHtml(truncateForMeta(rawDesc, 155));
  const pUrl = domain + "/products/" + product.id + ".html";
  /* Prefer the build-generated 1200x630 branded OpenGraph card when present on
     disk so social previews never awkwardly crop square 800x800 photos; fall
     back cleanly to the raster product photo when absent (e.g. unit tests). */
  const ogCardRel = "assets/img/og/" + product.id + ".jpg";
  const hasBrandedOg = Boolean(product.id && fs.existsSync(path.join(ROOT, ogCardRel)));
  const pImage = escapeHtml(
    domain + "/" + (hasBrandedOg ? ogCardRel : rasterImagePath(product.image, "social"))
  );
  const catLabel = escapeHtml(categoryLabel || product.category || "Apothecary");
  const range = variantPriceRange(product);
  // The headline used to show "$13.99 - $19.99" while the $19.99 size was
  // already selected. Show the pre-selected option's price (the first one not
  // sold out, which is what the radio group checks); the range lives in the
  // AggregateOffer JSON-LD, and the radios update this number on change.
  let selectedLabel = "";
  let selectedPrice = range.low;
  if (product.variants && Array.isArray(product.variants.options)) {
    const firstOpen = product.variants.options.find(function (o) {
      return o && !o.soldOut;
    });
    if (firstOpen) {
      selectedLabel = firstOpen.label != null ? String(firstOpen.label) : "";
      selectedPrice = product.price + (Number(firstOpen.priceDelta) || 0);
    }
  }
  const selectedUnit =
    product.id !== "yallternative-gift-card" && selectedLabel
      ? getUnitPricing(
          selectedLabel,
          selectedPrice,
          product.variants && product.variants.options,
          product.price
        )
      : null;
  const pdpUnitPriceHtml = selectedUnit
    ? '          <span class="pdp-unit-price" id="pdpUnitPrice" data-i18n-tpl="' +
      (selectedUnit.unit === "soak"
        ? "tpl.unitPricePerSoak"
        : selectedUnit.unit === "each"
          ? "tpl.unitPriceEach"
          : "tpl.unitPricePerOz") +
      '" data-i18n-vars="' +
      i18nVarsAttr({ price: "$" + selectedUnit.perUnit.toFixed(2) }) +
      '">$' +
      selectedUnit.perUnit.toFixed(2) +
      (selectedUnit.unit === "soak"
        ? " per soak"
        : selectedUnit.unit === "each"
          ? " each"
          : " per oz") +
      "</span>\n"
    : "";
  /* .pdp-price-value replaces the old itemprop="price" span: main.js's
     variant picker rewrites this number on every size change and needs a
     hook, but it must not be a second schema.org entity (finding L5). */
  const priceDisplayHtml =
    product.id === "yallternative-gift-card"
      ? '<span id="giftCardAmountDisplay" aria-live="polite">$<span class="pdp-price-value">25</span></span>'
      : '$<span class="pdp-price-value">' + formatMoney(selectedPrice).slice(1) + "</span>";
  const siteCfg = c.site || {};
  const loyaltyCfg = {
    name: siteCfg.loyaltyPointsName || "Alt-Points",
    rate: Number(siteCfg.loyaltyPointsPerDollar) > 0 ? Number(siteCfg.loyaltyPointsPerDollar) : 1,
    emoji: siteCfg.loyaltyBadgeEmoji || "★",
    enabled: siteCfg.enableLoyaltyPoints !== false
  };
  const pdpBadgePrice = product.id === "yallternative-gift-card" ? 25 : selectedPrice;
  const pdpPts = Math.floor(Math.floor(pdpBadgePrice) * loyaltyCfg.rate);
  const pdpPointsBadgeHtml = loyaltyCfg.enabled
    ? '          <span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="' +
      i18nVarsAttr({
        emoji: loyaltyCfg.emoji,
        points: String(pdpPts),
        unit: loyaltyCfg.name
      }) +
      '">' +
      escapeHtml(loyaltyCfg.emoji) +
      " Earn " +
      pdpPts +
      " " +
      escapeHtml(loyaltyCfg.name) +
      "</span>\n"
    : "";
  const volumeDealHtml = renderPdpVolumeDealHtml(product, c.volumePricing);

  const pdpAvailability = schemaAvailability(product);
  const pdpOgAvailability =
    pdpAvailability === "https://schema.org/PreOrder"
      ? "preorder"
      : pdpAvailability === "https://schema.org/OutOfStock"
        ? "out of stock"
        : "in stock";

  const sizeLabel = productSizeLabel(product);
  const productReviews = (c.reviews || []).filter(function (r) {
    return r && r.productId === product.id;
  });
  const reviewCount = productReviews.length;
  const reviewAvg = reviewCount
    ? productReviews.reduce(function (s, r) {
        return s + Number(r.rating || 0);
      }, 0) / reviewCount
    : 0;

  const productJsonLd = generateProductJsonLd(product, domain, categoryLabel, productReviews);
  const breadcrumbJsonLd = generateProductBreadcrumbJsonLd(product, domain, categoryLabel);
  const jsonLdBlock =
    '  <script type="application/ld+json">\n' +
    escapeJsonForScript(JSON.stringify(productJsonLd, null, 2)) +
    "\n  </script>\n" +
    '  <script type="application/ld+json">\n' +
    escapeJsonForScript(JSON.stringify(breadcrumbJsonLd, null, 2)) +
    "\n  </script>\n";

  const stockBadge = product.comingSoon
    ? '        <span class="stock-badge coming-soon">Coming Soon</span>\n'
    : isSoldOut(product)
      ? '        <span class="stock-badge sold-out">Sold Out</span>\n'
      : typeof selectedStock(product) === "number" &&
          selectedStock(product) > 0 &&
          selectedStock(product) <= 5
        ? '        <span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeftBatch" data-i18n-vars="' +
          i18nVarsAttr({ count: selectedStock(product) }) +
          '">Only ' +
          selectedStock(product) +
          " left in this batch</span>\n"
        : "";

  const ratingSummary = reviewCount
    ? '        <a class="pdp-rating-summary" href="#pdpReviews"><span class="stars" data-stars="' +
      fullStars(reviewAvg) +
      '" aria-hidden="true">' +
      starsHtml(reviewAvg) +
      '</span> <span data-i18n-tpl="tpl.cardRatingVisible' +
      (reviewCount === 1 ? "One" : "Other") +
      '" data-i18n-vars="' +
      i18nVarsAttr({ value: reviewAvg.toFixed(1), count: reviewCount }) +
      '">' +
      reviewAvg.toFixed(1) +
      " &middot; " +
      reviewCount +
      (reviewCount === 1 ? " review" : " reviews") +
      "</span></a>\n"
    : "";

  const freshnessBadgeHtml = renderFreshnessBadgeHtml(product);
  const scentProfileHtml = renderScentProfileHtml(product);
  const usageAccordionsHtml = renderUsageAccordionsHtml(product);
  const pdpSavings = getPdpBundleSavings(
    product,
    c.bundles,
    productsById,
    shop,
    c.products,
    c.site
  );
  const bundleJumpHtml = renderPdpBundleJumpHtml(product, pdpSavings);
  const bundlesSectionHtml = renderPdpBundlesSectionHtml(
    product,
    pdpSavings,
    productsById,
    manifest
  );
  const ritualPartnerIds = getBuyableRitualPartnerIds(product, productsById);
  const bundleMemberIds = [];
  if (pdpSavings && Array.isArray(pdpSavings.bundles)) {
    pdpSavings.bundles.forEach(function (b) {
      if (b && Array.isArray(b.productIds)) {
        b.productIds.forEach(function (id) {
          if (id && id !== product.id) bundleMemberIds.push(id);
        });
      }
    });
  }
  const ritualSectionHtml = renderRitualSectionHtml(
    product,
    productsById,
    categoryLabelMap,
    ritualDefaults,
    manifest
  );
  const batchDateHtml =
    product.comingSoon && product.estimatedBatchDate
      ? '        <div class="pdp-batch-date"><svg class="yl-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> Estimated Batch Date: <strong>' +
        escapeHtml(product.estimatedBatchDate) +
        "</strong></div>\n"
      : "";
  const stickyBarHtml = renderStickyBarHtml(product, categoryLabel, manifest);

  let ingredientsHtml = "";
  if (Array.isArray(product.ingredients) && product.ingredients.length) {
    const rawIngLabel = resolveIngredientsLabel(product);
    const ingLabel = escapeHtml(rawIngLabel);
    const isTopical =
      !NON_TOPICAL_CATEGORIES.has(
        String(product.category || "")
          .trim()
          .toLowerCase()
      ) && rawIngLabel !== "Materials";
    const glossary = (c && c.ingredientGlossary) || loadIngredientGlossary(ROOT);
    ingredientsHtml =
      '      <div class="pdp-ingredients-block">\n' +
      '        <h2 class="pdp-section-title">' +
      ingLabel +
      "</h2>\n" +
      (ingLabel === "Materials"
        ? ""
        : '        <p class="muted pdp-ingredients-lead"><small>Listed in descending order of predominance, the way they appear on the label. <a class="pdp-ingredients-glossary-link" href="/ingredients.html">Browse full Ingredient Glossary</a></small></p>\n') +
      '        <ul class="pdp-ingredients-list">\n' +
      product.ingredients
        .map(function (ing) {
          const ann = annotateIngredient(ing, { isTopical: isTopical, glossary: glossary });
          const escaped = escapeHtml(ing);
          if (!ann.allergens.length && !ann.note) {
            return "          <li>" + escaped + "</li>";
          }
          const badges = ann.allergens
            .map(function (a) {
              return (
                '<span class="ing-badge ing-badge--allergen" data-allergen="' +
                escapeHtml(a.key) +
                '">' +
                escapeHtml(a.label) +
                "</span>"
              );
            })
            .join("");
          const linksHtml = ann.slug
            ? '<div class="ing-glossary-links">' +
              '<a href="/ingredients.html#' +
              escapeHtml(ann.slug) +
              '">Glossary entry</a>' +
              '<a href="../shop.html?q=' +
              encodeURIComponent(ann.baseName || ing) +
              '">Shop matching products</a>' +
              "</div>"
            : "";
          const details = ann.note
            ? '<details class="ing-glossary"><summary class="ing-glossary-toggle" aria-label="What it is: ' +
              escaped +
              '">What it is</summary><p class="ing-glossary-note">' +
              escapeHtml(ann.note) +
              "</p>" +
              linksHtml +
              "</details>"
            : "";
          return (
            '          <li class="ing-item"><span class="ing-row"><span class="ing-name">' +
            escaped +
            "</span>" +
            badges +
            "</span>" +
            details +
            "</li>"
          );
        })
        .join("\n") +
      "\n        </ul>\n" +
      (product.ingredientsNote
        ? '        <p class="pdp-ingredients-note"><small>Note: ' +
          escapeHtml(product.ingredientsNote) +
          "</small></p>\n"
        : "") +
      "      </div>\n";
  }

  const sizeChartHtml = renderPdpSizeChartHtml(product);

  const footerHtml = c.footerInner
    ? '  <footer class="site-footer">\n' +
      applyFooterWholesaleGate(
        applyFooterJournalGate(c.footerInner, !!c.enableJournal),
        c.enableWholesale !== false
      ) +
      "\n  </footer>\n"
    : "";

  return (
    "<!DOCTYPE html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '  <meta charset="UTF-8">\n' +
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
    '  <meta name="mobile-web-app-capable" content="yes">\n' +
    '  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n' +
    '  <meta name="apple-mobile-web-app-title" content="Y\'allternative">\n' +
    '  <meta name="color-scheme" content="dark light">\n' +
    '  <meta name="view-transition" content="same-origin">\n' +
    "  <title>" +
    pTitle +
    "</title>\n" +
    '  <meta name="description" content="' +
    pMetaDesc +
    '">\n' +
    '  <link rel="canonical" href="' +
    pUrl +
    '">\n' +
    '  <link rel="alternate" type="text/markdown" href="' +
    escapeHtml(domain + "/products/" + product.id + ".md") +
    '">\n' +
    (umamiPreconnectHtml(ctx && ctx.site)
      ? "  " + umamiPreconnectHtml(ctx && ctx.site) + "\n"
      : "") +
    /* The tracker tag belongs HERE, in <head>, and not at the end of <body>
       where it used to sit. Deferred scripts run in document order, so a tag
       after main.js meant window.umami did not exist yet when the PDP fired its
       "Product View" event -- the adapter swallowed it and every one of the 20
       product pages reported a bare pageview and nothing else (measured
       2026-09-02). Head placement matches the hand-written pages, so the two
       templates behave identically. main.js also buffers events now, so this
       is belt and braces rather than the only thing holding it up. */
    (umamiScriptHtml(ctx && ctx.site) ? "  " + umamiScriptHtml(ctx && ctx.site) + "\n" : "") +
    '  <link rel="icon" href="/assets/img/favicon-32.png" sizes="32x32" type="image/png">\n' +
    '  <link rel="icon" href="/assets/img/favicon-192.png" sizes="192x192" type="image/png">\n' +
    '  <link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">\n' +
    '  <link rel="manifest" href="/site.webmanifest">\n' +
    '  <meta name="theme-color" content="#c65a6d">\n' +
    "  <!-- OpenGraph -->\n" +
    '  <meta property="og:type" content="product">\n' +
    '  <meta property="og:title" content="' +
    pTitle +
    '">\n' +
    '  <meta property="og:description" content="' +
    pMetaDesc +
    '">\n' +
    '  <meta property="og:image" content="' +
    pImage +
    '">\n' +
    (hasBrandedOg
      ? '  <meta property="og:image:width" content="1200">\n' +
        '  <meta property="og:image:height" content="630">\n'
      : "") +
    '  <meta property="og:url" content="' +
    pUrl +
    '">\n' +
    '  <meta property="og:site_name" content="Y\'allternative Living">\n' +
    "  <!-- Twitter -->\n" +
    '  <meta name="twitter:card" content="summary_large_image">\n' +
    '  <meta name="twitter:title" content="' +
    pTitle +
    '">\n' +
    '  <meta name="twitter:description" content="' +
    pMetaDesc +
    '">\n' +
    '  <meta name="twitter:image" content="' +
    pImage +
    '">\n' +
    "  <!-- E-commerce OG -->\n" +
    '  <meta property="product:price:amount" content="' +
    range.low.toFixed(2) +
    '">\n' +
    '  <meta property="product:price:currency" content="USD">\n' +
    '  <meta property="product:availability" content="' +
    pdpOgAvailability +
    '">\n' +
    preloadFromManifest(product.image, manifest, "(max-width: 820px) 100vw, 50vw") +
    "  <!-- Gloock + DM Sans are self-hosted from /assets/fonts/ via the @font-face rules at the end of styles.css; no font <link> or preload here (see index.html). -->\n" +
    '  <link rel="stylesheet" href="/assets/css/styles.css?v=2.0">\n' +
    '  <link rel="stylesheet" href="/assets/css/product-cards.css">\n' +
    '  <link rel="stylesheet" href="/assets/css/pdp.css">\n' +
    (ritualSectionHtml ? '  <link rel="stylesheet" href="/assets/css/pdp-ritual.css">\n' : "") +
    (bundlesSectionHtml ? '  <link rel="stylesheet" href="/assets/css/pdp-bundles.css">\n' : "") +
    (pdpFitGuideTarget(product) === "pdpFitGuide"
      ? '  <link rel="stylesheet" href="/assets/css/pdp-fit-help.css">\n'
      : "") +
    (sizeChartHtml ? '  <link rel="stylesheet" href="/assets/css/pdp-size-chart.css">\n' : "") +
    (!product.comingSoon && isSoldOut(product)
      ? '  <link rel="stylesheet" href="/assets/css/pdp-alternatives.css">\n'
      : "") +
    '  <link rel="stylesheet" href="/assets/css/reviews.css">\n' +
    (product.id === "yallternative-gift-card"
      ? '  <link rel="stylesheet" href="/assets/css/gift-card.css">\n'
      : "") +
    '  <link rel="stylesheet" href="/assets/css/print.css" media="print">\n' +
    "  <script>\n" +
    "  // No-flash theme init: runs before paint, before main.js.\n" +
    "  (function(){\n" +
    "    var t = localStorage.getItem('yl-theme');\n" +
    "    if(!t){ t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }\n" +
    "    document.documentElement.setAttribute('data-theme', t);\n" +
    "  })();\n" +
    "</script>\n" +
    jsonLdBlock +
    "</head>\n" +
    '<body class="pdp-page">\n' +
    '  <a href="#main-content" class="skip-link">Skip to main content</a>\n' +
    renderSiteHeaderHtml(manifest, { enableJournal: !!c.enableJournal }) +
    '  <main id="main-content" class="container pdp-container">\n' +
    '    <nav class="breadcrumb-nav" aria-label="Breadcrumb">\n' +
    '      <p class="breadcrumb"><a href="/">Home</a> / <a href="../shop.html">Shop</a> / <a href="../shop.html#' +
    escapeHtml(product.category || "apothecary") +
    '">' +
    catLabel +
    '</a> / <span aria-current="page">' +
    escapeHtml(product.name) +
    "</span></p>\n" +
    "    </nav>\n" +
    /* No itemscope/itemprop anywhere in this page any more. Every PDP used
       to carry TWO Product entities: the complete JSON-LD one in <head> and
       a thin microdata one here with only name, image, description and a
       flat price -- no availability, no url, no brand, no sku. Rich Results
       Test reported both, and on frankincense-salve the microdata asserted a
       single price while the JSON-LD (correctly) declared an AggregateOffer
       of $13.99-$19.99 (audit C, finding L5). One vocabulary, and JSON-LD is
       the better one. */
    '    <article class="pdp-layout' +
    (product.id === "yallternative-gift-card" ? " pdp-layout-gc" : "") +
    '" data-category="' +
    escapeHtml(product.category || "") +
    '">\n' +
    renderPdpGalleryHtml(product, manifest) +
    '      <div class="pdp-details"' +
    (Array.isArray(product.allergens) && product.allergens.length
      ? ' data-product-allergens="' + escapeHtml(product.allergens.join(",")) + '"'
      : "") +
    ">\n" +
    '        <p class="pdp-eyebrow"><span class="eyebrow">' +
    catLabel +
    "</span>" +
    (sizeLabel ? ' <span class="pdp-size-label">' + escapeHtml(sizeLabel) + "</span>" : "") +
    "</p>\n" +
    '        <h1 class="pdp-title">' +
    escapeHtml(product.name) +
    "</h1>\n" +
    ratingSummary +
    '        <div class="pdp-price-row">\n' +
    '          <span class="price pdp-price">\n' +
    "            " +
    priceDisplayHtml +
    "\n" +
    "          </span>\n" +
    (product.originalPrice
      ? '          <span class="original-price">' + formatMoney(product.originalPrice) + "</span>\n"
      : "") +
    pdpUnitPriceHtml +
    pdpPointsBadgeHtml +
    "        </div>\n" +
    volumeDealHtml +
    stockBadge +
    batchDateHtml +
    /* The buy box comes straight after the price, and the description after
       the buy box. The description used to sit between them: 125-201px of
       prose on a phone that pushed the size pills and Add to Cart a full
       screen down (Add to Cart was above the fold on 0 of 22 pages at
       390x844 and cut by it at 1280x800 on the longest one; rendered audit
       2026-12-11). Real source order, not a CSS `order`, so a screen reader
       and a keyboard meet the page in the order it is drawn. The dispatch
       badge is filled in by main.js, so it also sits below the buttons:
       nothing a script adds can move the control a thumb is heading for. */
    (product.comingSoon ? "" : renderVariantControlHtml(product)) +
    renderPdpPurchaseHtml(product, categoryLabel, {
      products: c.products,
      categoryLabelMap: categoryLabelMap
    }) +
    '        <div class="pdp-dispatch" id="pdpDispatch"></div>\n' +
    bundleJumpHtml +
    '        <p class="pdp-blurb">' +
    pDesc +
    "</p>\n" +
    renderPdpTrustHtml(product, shop) +
    renderEtsyProofHtml(shop) +
    "      </div>\n" +
    (product.id === "yallternative-gift-card" ? renderPdpGiftCardBalanceHtml() : "") +
    "    </article>\n" +
    '    <section class="pdp-info" aria-label="Product details">\n' +
    '      <div class="pdp-info-main">\n' +
    freshnessBadgeHtml +
    scentProfileHtml +
    ingredientsHtml +
    sizeChartHtml +
    usageAccordionsHtml +
    renderPdpSafetyHtml(product, ctx && ctx.safetyNotes) +
    "      </div>\n" +
    /* A complementary landmark with no accessible name is just "complementary"
       in a screen reader's landmark list, on every one of the 20 PDPs (audit
       C, nit N7). The aside holds the product facts list, so name it that. */
    '      <aside class="pdp-info-side" aria-label="Product facts at a glance">\n' +
    renderPdpGoodToKnowHtml(product, sizeLabel) +
    "      </aside>\n" +
    "    </section>\n" +
    renderPdpReviewsHtml(product, c.reviews) +
    renderPdpQaHtml(product) +
    bundlesSectionHtml +
    ritualSectionHtml +
    renderRelatedProductsHtml(product, c.products, categoryLabelMap, manifest, {
      ritualIds: ritualPartnerIds,
      bundleIds: bundleMemberIds
    }) +
    '    <section class="section-tight recently-viewed-section" id="pdpRecentlyViewedSection" aria-labelledby="pdpRecentlyViewedHeading" hidden>\n' +
    '      <div class="section-head">\n' +
    '        <h2 id="pdpRecentlyViewedHeading">Recently Viewed</h2>\n' +
    "      </div>\n" +
    '      <div class="recently-viewed-track" id="recentlyViewedTrack" role="region" aria-label="Recently viewed products" tabindex="0"></div>\n' +
    "    </section>\n" +
    stickyBarHtml +
    "  </main>\n" +
    renderGlobalSearchModalHtml(ctx && ctx.search) +
    renderRestockModalHtml() +
    footerHtml +
    '  <script src="/assets/js/content-data.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/products-data.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/image-manifest.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/site-reviews-data.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/storefront-utils.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/product-card-utils.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/product-card-helpers.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/modules/a11y-focus-live.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/dispatch.js?v=2.0" defer></script>\n' +
    ((c.reviews || []).some(function (r) {
      return r && r.productId === product.id && Number(r.rating) >= 1;
    })
      ? '  <script src="/assets/js/pdp-reviews-bootstrap.js?v=2.0" defer></script>\n'
      : "") +
    '  <script src="/assets/js/product-compare.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/review-form.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/bundle-card-utils.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/allergen-profile.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/pdp-engine.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/main.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/cart.js" defer></script>\n' +
    '  <script src="/assets/js/buy-now.js" defer></script>\n' +
    (product.id === "yallternative-gift-card"
      ? '  <script src="/assets/js/gift-card.js" defer></script>\n'
      : "") +
    '  <script src="/assets/js/telemetry.js?v=2.0" defer></script>\n' +
    /* Live chat, same deferred loader the hand-written pages carry. It was
       missing from all 20 PDPs -- the pages where a shopper actually has a
       question (audit C, finding L3). */
    renderTawkChatHtml(ctx && ctx.site) +
    "</body>\n" +
    "</html>\n"
  );
}

/* XML 1.0 forbids most C0 control characters outright -- escapeHtml() lets
   them through untouched, and a single U+000B in a CMS-written excerpt made
   the whole feed unparseable (Low finding in the audit). Tab, LF and CR are
   the only legal ones. */
function stripXmlControlChars(text) {
  return String(text == null ? "" : text).replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
    ""
  );
}

function xmlText(value) {
  return stripXmlControlChars(escapeHtml(value));
}

/* options.includeItems -- false while the Journal is switched off in /admin,
   so unpublished posts are not syndicated from a page that is noindexed and
   unlinked. The channel itself keeps existing so subscribers do not 404. */
/* ---------- "On this page" index (faq.html and the four legal pages) ----------
   privacy.html is 23 phone screens of 14 sections and faq.html is 24
   questions in one list; neither had a way to jump to a section, and only
   one heading across the legal pages had an id to link to (rendered audit,
   2026-12-11). The legal pages are hand-written HTML, so the index cannot
   come from data: it is built from the page's own <h2>s, which also get a
   stable id here the first time they are seen.

   An id, once written into the page, is never changed (it is somebody's
   bookmark, and terms.html#gift-cards is linked from the gift-card flow), so
   renaming a heading keeps its old anchor. A heading marked data-no-index is
   left out (the at-a-glance box on policies.html). */
function headingSlug(innerHtml) {
  return decodeHtmlEntities(String(innerHtml || "").replace(/<[^>]*>/g, ""))
    .toLowerCase()
    .replace(/^\s*\d+\.\s*/, "") // "3. Health & Allergy Disclaimer": the number can change
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* items: [{ id, html }] where html is already-escaped inline HTML.
   options.collapsible wraps the list in <details> (closed), for faq.html's
   24 long questions: open, that list is two phone screens on its own. */
function renderPageIndexHtml(items, options) {
  const o = options || {};
  const indent = o.indent || "        ";
  const list =
    indent +
    (o.collapsible ? "    " : "  ") +
    "<ul>\n" +
    items
      .map(function (item) {
        return (
          indent +
          (o.collapsible ? "      " : "    ") +
          '<li><a href="#' +
          escapeHtml(item.id) +
          '">' +
          item.html +
          "</a></li>\n"
        );
      })
      .join("") +
    indent +
    (o.collapsible ? "    " : "  ") +
    "</ul>\n";
  return (
    '<nav class="page-index" aria-label="On this page">\n' +
    (o.collapsible
      ? indent +
        "  <details>\n" +
        indent +
        '    <summary class="page-index-title">On this page</summary>\n' +
        list +
        indent +
        "  </details>\n"
      : indent + '  <p class="page-index-title">On this page</p>\n' + list) +
    indent +
    "</nav>"
  );
}

const PAGE_INDEX_MARKER_RE = /(<!--YL:pageIndex-->)[\s\S]*?(<!--\/YL:pageIndex-->)/;

/* Pure: page HTML in, page HTML out. Every indexable <h2> between <main> and
   the closing CTA band gets an id if it has none, and the YL:pageIndex marker
   is filled with links to all of them. Throws rather than skip: a page with
   no marker, no headings or two headings that slug to the same id would
   otherwise ship an index that silently points nowhere. */
function applyPageIndex(html, page) {
  const mainStart = html.indexOf("<main");
  if (mainStart === -1) throw new Error(page + ": no <main> to index");
  const ctaStart = html.indexOf('<section class="cta-band"', mainStart);
  const mainEnd = html.indexOf("</main>", mainStart);
  const regionEnd = ctaStart !== -1 ? ctaStart : mainEnd;
  if (regionEnd === -1) throw new Error(page + ": <main> is never closed");
  if (!PAGE_INDEX_MARKER_RE.test(html)) {
    throw new Error(
      page + ": the <!--YL:pageIndex--> marker is missing, so its section index cannot be written."
    );
  }
  const region = html.slice(mainStart, regionEnd);
  const taken = {};
  const idRe = /\sid="([^"]*)"/g;
  let idMatch;
  while ((idMatch = idRe.exec(html))) taken[idMatch[1]] = true;

  const items = [];
  const newRegion = region.replace(
    /<h2(\s[^>]*)?>([\s\S]*?)<\/h2>/g,
    function (whole, attrs, inner) {
      const a = attrs || "";
      if (/\sdata-no-index\b/.test(a)) return whole;
      const existing = /\sid="([^"]*)"/.exec(a);
      let id = existing ? existing[1] : "";
      if (!id) {
        id = headingSlug(inner);
        if (!id) throw new Error(page + ": cannot make an id for heading " + whole);
        if (taken[id]) {
          throw new Error(
            page +
              ': two elements would share id="' +
              id +
              '" -- give the heading ' +
              whole +
              " its own id by hand."
          );
        }
        taken[id] = true;
      }
      items.push({ id: id, html: inner.trim() });
      return existing ? whole : '<h2 id="' + id + '"' + a + ">" + inner + "</h2>";
    }
  );
  if (!items.length) throw new Error(page + ": found no <h2> to index");
  const out = html.slice(0, mainStart) + newRegion + html.slice(regionEnd);
  return out.replace(PAGE_INDEX_MARKER_RE, function (m, open, close) {
    return open + renderPageIndexHtml(items, { indent: "        " }) + close;
  });
}

/* about.html's "Follow @... on Instagram and TikTok" line is CMS text, so the
   platform names cannot be links in the source. This links the first mention
   of each platform that has a URL in content.json's site.social; the copy
   itself is untouched. `escaped` is already HTML-escaped. */
const SOCIAL_PLATFORM_NAMES = {
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  pinterest: "Pinterest",
  youtube: "YouTube",
  etsy: "Etsy"
};
function linkSocialMentions(escaped, social) {
  let out = String(escaped || "");
  Object.keys(SOCIAL_PLATFORM_NAMES).forEach(function (key) {
    const raw = social && typeof social[key] === "string" ? social[key].trim() : "";
    const url = raw ? safeUrl(raw) : "";
    if (!url) return;
    const name = SOCIAL_PLATFORM_NAMES[key];
    const re = new RegExp("(^|[^A-Za-z0-9>/])(" + name + ")(?![A-Za-z0-9])");
    out = out.replace(re, function (m, before, word) {
      return (
        before +
        '<a href="' +
        escapeHtml(url) +
        '" target="_blank" rel="noopener noreferrer">' +
        word +
        '<span class="sr-only"> (opens in new tab)</span></a>'
      );
    });
  });
  return out;
}

/* The responsive image manifest (assets/js/image-manifest.js, written by
   scripts/optimize-images.js), parsed once. It used to be read halfway down
   buildSiteData(), after journal-data.js had already been written; the
   journal cards need it before that, so it is a function now. */
function readImageManifest() {
  let MANIFEST = {};
  const manifestFile = path.join(ROOT, "assets/js/image-manifest.js");
  if (!fs.existsSync(manifestFile)) return MANIFEST;
  try {
    const manifestText = fs.readFileSync(manifestFile, "utf8");
    const sandbox = { window: {} };
    vm.runInNewContext(manifestText, sandbox);
    if (
      sandbox.window &&
      sandbox.window.YL_IMAGES &&
      typeof sandbox.window.YL_IMAGES === "object"
    ) {
      MANIFEST = sandbox.window.YL_IMAGES;
    }
  } catch (e) {
    // Surface a real parse failure instead of silently shipping unoptimized
    // page-copy images; a genuinely missing manifest still leaves MANIFEST {}.
    console.warn(
      "[build] WARNING: could not parse image-manifest.js -- page-copy images will not get responsive sources:",
      e.message
    );
  }
  return MANIFEST;
}

/* ---------- Journal post pages: /journal/<slug>.html ----------
   A post used to live only at journal.html#post-<slug>, rendered by main.js
   from journal-data.js -- one URL for a crawler, however many posts were
   written (2026-09-09 audit, "Journal posts are fragments"). Each published
   post is now also a real static page, built here the way products/*.html
   are: root-absolute asset paths, the shared header/footer, its own <title>,
   description, canonical, Open Graph card, BlogPosting + BreadcrumbList
   JSON-LD, and the post body rendered at build time through the SAME
   Markdown module the browser loads (assets/js/markdown.js), so the two
   can never drift. The slug is the post's file name, which the CMS makes
   from its title on first save (admin/config.yml `slug`). journal.html keeps
   the old fragment address working by redirecting it (see routeJournal in
   main.js); feed.xml, sitemap.xml, llms.txt and the Blog JSON-LD all point at
   these pages. With the Journal switched off no page is written and any
   page left from an earlier build is removed. */
const JOURNAL_PAGE_DIR = "journal";
/* A file name that is not a clean slug would become a URL nobody can link
   to (spaces, slashes, quotes); the CMS never writes one, but a hand-added
   file can. Fail the build with the file named rather than emit the page. */
const JOURNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const JOURNAL_DEFAULT_WORDING = {
  backLabel: "← Back to Journal",
  newerLabel: "Newer post",
  olderLabel: "Older post"
};
const JOURNAL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];

function journalPostPath(post) {
  return JOURNAL_PAGE_DIR + "/" + post.id + ".html";
}

function journalPostUrl(post, domainUrl) {
  const dom = (domainUrl || SITE_ORIGIN).replace(/\/+$/, "");
  return dom + "/" + JOURNAL_PAGE_DIR + "/" + encodeURIComponent(post.id) + ".html";
}

/* "2026-07-15" -> "July 15, 2026". Fixed month names, not toLocaleDateString:
   the output must not depend on the build machine's locale or ICU data. An
   unparseable date is shown as typed. */
function formatJournalDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso == null ? "" : iso));
  if (!m) return String(iso == null ? "" : iso);
  const monthIdx = Number(m[2]) - 1;
  if (!(monthIdx >= 0 && monthIdx < 12)) return String(iso);
  return JOURNAL_MONTHS[monthIdx] + " " + Number(m[3]) + ", " + m[1];
}

function journalReadingTime(post) {
  if (post.readingTime) return String(post.readingTime);
  if (post.readTime) return String(post.readTime);
  const words = String(post.content || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200)) + " min read";
}

/* ---------- journal.html card grid ----------
   journal.html used to ship an empty #journalApp that main.js filled in: no
   posts without JavaScript, a footer that jumped once the cards arrived (CLS
   0.22-0.36 at 768-1440px, measured 2026-12-11) and the original JPEG for a
   ~340px slot. The grid is now written into the page at build time, between
   the YL:journal.list markers, and main.js adopts it instead of re-rendering.

   main.js still owns the topic filter, so it carries the same card template
   (renderJournalCardHtml / renderJournalListHtml there). The two MUST return
   the same string for the same post: scripts/journal-engine.test.js compares
   them for every post, so a change to one without the other fails `npm test`.

   Both read post.cardImage, which the build resolves once from the image
   manifest (below) and ships in journal-data.js, so neither side needs the
   41KB manifest on the page. */
const JOURNAL_CARD_SIZES = "(max-width: 600px) 92vw, (max-width: 980px) 46vw, 400px";
const JOURNAL_CLOCK_ICON_SVG =
  '<svg class="journal-clock-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const JOURNAL_COMING_SOON_HTML =
  '<div class="section-head reveal">' +
  "  <h2>Journal Coming Soon</h2>" +
  "  <p>Savanna is stirring up some stories. Check back soon for herbal folklore, batch updates, and behind-the-scenes thoughts.</p>" +
  "</div>";

function journalCardImage(post, manifest) {
  const key = String((post && post.image) || "")
    .trim()
    .replace(/^\/+/, "");
  if (!key) return null;
  /* An absolute URL (a CMS editor pasting a hosted image) is used as written
     and has no variants; a media-folder path is made root-absolute. */
  const external = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(String(post.image).trim());
  const out = { src: external ? String(post.image).trim() : rootImage(key) };
  const entry = !external && manifest && manifest[key];
  if (entry && entry.variants) {
    const srcset = function (list) {
      return (list || [])
        .map(function (v) {
          return rootImage(v.file) + " " + v.width + "w";
        })
        .join(", ");
    };
    const avif = srcset(entry.variants.avif);
    const webp = srcset(entry.variants.webp);
    if (avif) out.avif = avif;
    if (webp) out.webp = webp;
  }
  return out;
}

function renderJournalTagButtonsHtml(tags) {
  if (!Array.isArray(tags) || !tags.length) return "";
  return (
    '<div class="journal-tags" role="group" aria-label="Article topics">' +
    tags
      .map(function (t) {
        return (
          '<button type="button" class="journal-tag journal-tag-pill" data-tag="' +
          escapeHtml(t) +
          '">' +
          escapeHtml(t) +
          "</button>"
        );
      })
      .join("") +
    "</div>"
  );
}

function renderJournalReadingTimeSpanHtml(raw) {
  const text = String(raw || "");
  const m = /^(\d+)\s+min\s+read$/i.exec(text.trim());
  if (!m) return escapeHtml(text);
  return (
    '<span data-i18n-tpl="tpl.journalReadTime" data-i18n-vars="' +
    i18nVarsAttr({ mins: Number(m[1]) }) +
    '">' +
    escapeHtml(text) +
    "</span>"
  );
}

/* One card. The photo is decorative next to the headline (alt=""), and the
   headline's link is stretched over the whole card in CSS
   (.journal-card-link::after), so the photo and the title are one link with
   one accessible name. Only the first card's image is eager: it is above the
   fold at every width, the rest are not on a phone. */
function renderJournalCardHtml(post, index) {
  const url = "/" + JOURNAL_PAGE_DIR + "/" + encodeURIComponent(post.id) + ".html";
  const image = post.cardImage;
  let media = "";
  if (image && image.src) {
    const sizesAttr = ' sizes="' + JOURNAL_CARD_SIZES + '"';
    media =
      '<div class="card-media"><picture>' +
      (image.avif
        ? '<source type="image/avif" srcset="' + escapeHtml(image.avif) + '"' + sizesAttr + ">"
        : "") +
      (image.webp
        ? '<source type="image/webp" srcset="' + escapeHtml(image.webp) + '"' + sizesAttr + ">"
        : "") +
      '<img src="' +
      escapeHtml(image.src) +
      '" alt="" width="400" height="340"' +
      (index === 0 ? ' fetchpriority="high"' : index < 3 ? "" : ' loading="lazy"') +
      ' decoding="async">' +
      "</picture></div>";
  }
  const formattedDate = formatJournalDate(post.date);
  return (
    '<article class="card journal-card reveal">' +
    media +
    '<div class="card-body">' +
    '<div class="journal-card-meta">' +
    '<span class="card-cat" data-post-date="' +
    escapeHtml(String(post.date || "")) +
    '" data-i18n-tpl="tpl.journalPublished" data-i18n-vars="' +
    i18nVarsAttr({ date: formattedDate }) +
    '">Published ' +
    escapeHtml(formattedDate) +
    "</span>" +
    '<span class="journal-reading-time">' +
    JOURNAL_CLOCK_ICON_SVG +
    " " +
    renderJournalReadingTimeSpanHtml(journalReadingTime(post)) +
    "</span>" +
    "</div>" +
    '<h3><a class="journal-card-link" href="' +
    escapeHtml(url) +
    '">' +
    escapeHtml(post.title) +
    "</a></h3>" +
    renderJournalTagButtonsHtml(post.tags) +
    "<p>" +
    escapeHtml(post.excerpt) +
    "</p>" +
    '<div class="card-foot">' +
    '<div class="card-foot-row">' +
    '<a href="' +
    escapeHtml(url) +
    '" class="btn btn-outline btn-sm" tabindex="-1" aria-hidden="true">Read Post →</a>' +
    "</div>" +
    "</div>" +
    "</div>" +
    "</article>"
  );
}

/* The whole list as journal.html shows it with no topic filter. `published`
   is site.enableJournal; off, or on with nothing written, is the same
   "coming soon" notice main.js prints. */
function renderJournalListHtml(posts, published) {
  const list = (published && Array.isArray(posts) && posts) || [];
  if (!list.length) return JOURNAL_COMING_SOON_HTML;
  return (
    '<h2 class="sr-only">Latest Articles</h2>' +
    '<div class="grid grid-3 stagger">' +
    list.map(renderJournalCardHtml).join("") +
    "</div>"
  );
}

function journalWording(journalData) {
  const w = (journalData && journalData.wording) || {};
  return {
    backLabel: w.backLabel || JOURNAL_DEFAULT_WORDING.backLabel,
    newerLabel: w.newerLabel || JOURNAL_DEFAULT_WORDING.newerLabel,
    olderLabel: w.olderLabel || JOURNAL_DEFAULT_WORDING.olderLabel
  };
}

function journalOrgNode(dom) {
  return {
    "@type": "Organization",
    "@id": dom + "/#business",
    name: "Y'allternative Living",
    alternateName: [
      "Yallternative Living",
      "YallternativeLiving",
      "Y'allternativeLiving",
      "Y'allternative Livin'",
      "Yallternative Livin",
      "YallternativeLivinCO"
    ],
    url: dom + "/",
    logo: { "@type": "ImageObject", url: dom + "/assets/img/logo.png" }
  };
}

/* One BlogPosting node, shared by the Blog on journal.html (its blogPost
   list) and by the post's own page (where it is the top-level entity), so
   the two descriptions of a post are the same description. */
function journalPostingNode(post, dom, productsById) {
  const url = journalPostUrl(post, dom);
  const org = journalOrgNode(dom);
  const text = String(post.content || "");
  const node = {
    "@type": "BlogPosting",
    "@id": url,
    url: url,
    // A plain URL, not a WebPage node with the same @id as the posting: two
    // types on one IRI is tolerated by Google but is not what it means.
    mainEntityOfPage: url,
    headline: post.title || "Journal Entry",
    description: post.excerpt || post.summary || "",
    datePublished: post.date || undefined,
    dateModified: post.updated || post.date || undefined,
    inLanguage: "en-US",
    isPartOf: { "@type": "Blog", "@id": dom + "/journal.html#blog" },
    author: org,
    publisher: org
  };
  if (post.image) node.image = dom + "/" + String(post.image).replace(/^\/+/, "");
  if (Array.isArray(post.tags) && post.tags.length) node.keywords = post.tags.join(", ");
  if (text) node.wordCount = text.split(/\s+/).filter(Boolean).length;
  const featuredProduct =
    post.featuredProductId && productsById && Object.hasOwn(productsById, post.featuredProductId)
      ? productsById[post.featuredProductId]
      : null;
  if (featuredProduct && !featuredProduct.draft) {
    const featuredSlug = String(featuredProduct.id || post.featuredProductId);
    node.about = {
      "@type": "WebPage",
      name: String(featuredProduct.name || featuredSlug),
      url: dom + "/products/" + encodeURIComponent(featuredSlug) + ".html"
    };
  }
  return node;
}

function generateJournalPostJsonLd(post, domainUrl, productsById) {
  const dom = (domainUrl || SITE_ORIGIN).replace(/\/+$/, "");
  return Object.assign(
    { "@context": "https://schema.org" },
    journalPostingNode(post, dom, productsById)
  );
}

function generateJournalIndexBreadcrumbJsonLd(journalData, domainUrl) {
  const dom = (domainUrl || SITE_ORIGIN).replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: dom + "/" },
      {
        "@type": "ListItem",
        position: 2,
        name: (journalData && journalData.title) || "Root & Ritual",
        item: dom + "/journal.html"
      }
    ]
  };
}

function generateJournalBreadcrumbJsonLd(post, journalData, domainUrl) {
  const dom = (domainUrl || SITE_ORIGIN).replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: dom + "/" },
      {
        "@type": "ListItem",
        position: 2,
        name: (journalData && journalData.title) || "Journal",
        item: dom + "/journal.html"
      },
      {
        "@type": "ListItem",
        position: 3,
        name: post.title || "Journal Entry",
        item: journalPostUrl(post, dom)
      }
    ]
  };
}

/* Topic pills. On journal.html these are buttons that filter the list in
   place; on a static page they are links to that list, already filtered
   (main.js reads the #tag= hash). Text and href are both escaped -- a tag is
   free text typed in /admin. */
function renderJournalTagLinksHtml(tags) {
  if (!Array.isArray(tags) || !tags.length) return "";
  return (
    '<div class="journal-tags" role="group" aria-label="Article topics">' +
    tags
      .filter(function (t) {
        return t != null && String(t).trim();
      })
      .map(function (t) {
        return (
          '<a class="journal-tag journal-tag-pill" href="/journal.html#tag=' +
          escapeHtml(encodeURIComponent(String(t))) +
          '">' +
          escapeHtml(t) +
          "</a>"
        );
      })
      .join("") +
    "</div>"
  );
}

/* The "Featured in this Article" card. Same markup and classes as
   renderFeaturedProductCardHtml in main.js (styles.css targets them) but with
   root-absolute paths, the manifest's responsive thumbnail, and the product
   NAME linking to its own page rather than to shop.html#<id>. The headings
   are h2/h3 here: the post title is this page's h1 and the body's headings
   are h2/h3, so h4/h5 would skip a level (axe heading-order is in the gate). */
function renderJournalFeaturedCardHtml(product, categoryLabel, manifest) {
  if (!product) return "";
  const priceAttr =
    typeof product.price === "number" ? product.price.toFixed(2) : String(product.price || "0.00");
  const productUrl = "/products/" + encodeURIComponent(product.id) + ".html";
  const thumb = pictureFromManifest(product.image, manifest, {
    alt: product.name,
    width: 100,
    height: 100,
    loading: "lazy",
    className: "journal-featured-thumb",
    sizes: "100px"
  });
  const isGiftCard = product.id === "yallternative-gift-card";
  const isUnavailable = product.comingSoon || product.inStock === false || product.stock === 0;
  const openOpts =
    product.variants && Array.isArray(product.variants.options)
      ? product.variants.options.filter(function (o) {
          return !o.soldOut;
        })
      : [];
  const allVariantsSoldOut =
    product.variants &&
    Array.isArray(product.variants.options) &&
    product.variants.options.length > 0 &&
    openOpts.length === 0;
  let variantAttrs = "";
  let displayPrice = typeof product.price === "number" ? product.price : Number(product.price) || 0;
  if (openOpts.length) {
    const optsStr = openOpts
      .map(function (o) {
        const d = Number(o.priceDelta) || 0;
        return escapeHtml(o.label) + "[" + (d < 0 ? "-" : "+") + Math.abs(d).toFixed(2) + "]";
      })
      .join("|");
    variantAttrs =
      ' data-item-custom1-name="' +
      escapeHtml(product.variants.name || "Option") +
      '" data-item-custom1-options="' +
      optsStr +
      '" data-item-custom1-value="' +
      escapeHtml(openOpts[0].label) +
      '"';
    displayPrice += Number(openOpts[0].priceDelta) || 0;
  }
  const maxQtyAttr =
    typeof selectedStock(product) === "number" && selectedStock(product) > 0
      ? ' data-item-max-quantity="' + selectedStock(product) + '"'
      : "";
  const actionControl = isGiftCard
    ? '<a class="btn btn-sm btn-primary" href="/shop.html#gift-cards">Configure Card</a>'
    : isUnavailable || allVariantsSoldOut
      ? '<a class="btn btn-sm btn-outline" href="' +
        escapeHtml(productUrl) +
        '">' +
        (product.comingSoon ? "Coming Soon" : "Sold Out") +
        "</a>"
      : '<button type="button" class="btn btn-sm btn-primary yl-add-item" data-item-id="' +
        escapeHtml(product.id) +
        '" data-item-name="' +
        escapeHtml(product.name) +
        '" data-item-price="' +
        escapeHtml(priceAttr) +
        '" data-item-image="' +
        escapeHtml(rootImage(product.image)) +
        '" data-item-categories="' +
        escapeHtml(product.category || "") +
        '"' +
        variantAttrs +
        maxQtyAttr +
        ">" +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg> + Add to Cart</button>';
  return (
    '      <aside class="journal-featured-card" aria-labelledby="journalFeaturedHeading">\n' +
    '        <div class="journal-featured-inner">\n' +
    '          <div class="journal-featured-header">\n' +
    '            <span class="journal-featured-pill">Featured in this Article</span>\n' +
    '            <h2 id="journalFeaturedHeading">Small-Batch Botanical Care</h2>\n' +
    "          </div>\n" +
    '          <div class="journal-featured-body">\n' +
    "            " +
    thumb +
    "\n" +
    '            <div class="journal-featured-details">\n' +
    '              <div class="journal-featured-badges">' +
    (categoryLabel
      ? '<span class="journal-featured-cat">' + escapeHtml(categoryLabel) + "</span>"
      : "") +
    (product.scent
      ? '<span class="journal-featured-scent">' + escapeHtml(product.scent) + "</span>"
      : "") +
    "</div>\n" +
    '              <h3 class="journal-featured-title"><a href="' +
    escapeHtml(productUrl) +
    '">' +
    escapeHtml(product.name) +
    "</a></h3>\n" +
    '              <p class="journal-featured-blurb">' +
    escapeHtml(product.blurb || product.description || "") +
    "</p>\n" +
    '              <div class="journal-featured-action">\n' +
    '                <span class="journal-featured-price">' +
    escapeHtml(formatMoney(displayPrice)) +
    "</span>\n" +
    "                " +
    actionControl +
    "\n" +
    "              </div>\n" +
    "            </div>\n" +
    "          </div>\n" +
    "        </div>\n" +
    "      </aside>\n"
  );
}

function renderJournalPagerHtml(newer, older, wording) {
  if (!newer && !older) return "";
  const link = function (post, label, cls) {
    if (!post) return '        <span class="journal-pager-empty" aria-hidden="true"></span>\n';
    return (
      '        <a class="journal-pager-link ' +
      cls +
      '" href="/' +
      escapeHtml(JOURNAL_PAGE_DIR + "/" + encodeURIComponent(post.id) + ".html") +
      '">\n' +
      '          <span class="journal-pager-label">' +
      escapeHtml(label) +
      "</span>\n" +
      '          <span class="journal-pager-title">' +
      escapeHtml(post.title) +
      "</span>\n" +
      "        </a>\n"
    );
  };
  return (
    '      <nav class="journal-pager" aria-label="More from the Journal">\n' +
    link(newer, "← " + wording.newerLabel, "journal-pager-newer") +
    link(older, wording.olderLabel + " →", "journal-pager-older") +
    "      </nav>\n"
  );
}

/* Page-local styles: the reader-view rules journal.html carries inline for
   its in-page detail, plus what only the static page has (an h1 title, body
   headings starting at h2, topic pills that are links, and the pager). */
const JOURNAL_POST_STYLE =
  "  <style>\n" +
  "  .journal-detail { max-width: 800px; margin: 20px auto 0; }\n" +
  "  .journal-detail h1 { font-family: var(--font-display); font-size: clamp(1.75rem, 4.5vw, 2.5rem); line-height: 1.15; margin-bottom: 8px; }\n" +
  "  .journal-detail .meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 0.9rem; color: var(--paper-dim); margin-bottom: 24px; }\n" +
  "  .journal-detail .journal-hero { width: 100%; height: auto; max-height: 450px; object-fit: cover; border-radius: var(--radius-lg); margin-bottom: 32px; border: 1px solid var(--hide); }\n" +
  "  .journal-detail .content { line-height: 1.68; font-size: 1.1rem; }\n" +
  "  .journal-detail .content p { margin-bottom: 1.5em; }\n" +
  "  .journal-detail .content h2 { font-family: var(--font-display); font-size: 1.6rem; margin: 1.8em 0 0.5em; }\n" +
  "  .journal-detail .content h3 { font-family: var(--font-body); font-size: 1.2rem; font-weight: 700; margin: 1.5em 0 0.4em; }\n" +
  "  .journal-detail .content ul, .journal-detail .content ol { margin: 0 0 1.5em; padding-left: 1.5em; }\n" +
  "  .journal-detail .content ul { list-style: disc; }\n" +
  "  .journal-detail .content ol { list-style: decimal; }\n" +
  "  .journal-detail .content li { margin-bottom: 0.5em; }\n" +
  "  .journal-detail .content a { color: var(--whiskey); text-decoration: underline; }\n" +
  "  .journal-detail .content a:hover { color: var(--paper); }\n" +
  "  .journal-detail .content hr { border: 0; border-top: 1px solid var(--hide); margin: 2em 0; }\n" +
  "  .journal-detail .back-link { margin-bottom: 24px; display: inline-flex; align-items: center; gap: 8px; font-weight: 600; color: var(--whiskey); text-decoration: none; }\n" +
  "  .journal-detail .back-link:hover { color: var(--paper); }\n" +
  "  .journal-pager { max-width: 800px; margin: 2.5rem auto 0; display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }\n" +
  "  .journal-pager-link { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; border: 1px solid var(--hide); border-radius: var(--radius-md, 8px); text-decoration: none; color: var(--paper); background: var(--ink-2); min-height: 44px; }\n" +
  "  .journal-pager-link:hover, .journal-pager-link:focus-visible { border-color: var(--whiskey); }\n" +
  "  .journal-pager-older { text-align: right; align-items: flex-end; }\n" +
  "  .journal-pager-label { font-size: 0.85rem; color: var(--whiskey); font-weight: 600; }\n" +
  "  .journal-pager-title { font-family: var(--font-display); font-size: 1.05rem; line-height: 1.3; }\n" +
  "  @media (max-width: 600px) { .journal-pager { grid-template-columns: 1fr; } .journal-pager-older { text-align: left; align-items: flex-start; } }\n" +
  "  </style>\n";

/**
 * One static post page. Mirrors renderProductPdpHtml: everything here comes
 * from CMS-written JSON and is escaped on the way into the page.
 * @param {Object} post  from loadJournal (id = file name)
 * @param {Object} journalData  loadJournal() result (title, lede, wording)
 * @param {string} domain
 * @param {Object} [ctx] { manifest, footerInner, productsById, categoryLabelMap,
 *   enableJournal, site, search, newer, older }
 */
function renderJournalPostHtml(post, journalData, domain, ctx) {
  const c = ctx || {};
  const manifest = c.manifest || {};
  const dom = (domain || SITE_ORIGIN).replace(/\/+$/, "");
  const wording = journalWording(journalData);
  const journalTitle = (journalData && journalData.title) || "Root & Ritual";
  const rawTitle = String(post.title || "Journal Entry");
  const pTitle = escapeHtml(pdpPageTitle(rawTitle, post.seoTitle));
  const rawDesc =
    (post.seoDescription && String(post.seoDescription).trim()) ||
    post.excerpt ||
    post.summary ||
    "";
  const pMetaDesc = escapeHtml(truncateForMeta(rawDesc, 155));
  const pUrl = journalPostUrl(post, dom);
  const imagePath = post.image ? String(post.image).replace(/^\/+/, "") : "";
  const journalOgRel = "assets/img/og/journal-" + post.id + ".jpg";
  const hasBrandedJournalOg = Boolean(
    c.useBrandedOgCard && post.id && fs.existsSync(path.join(ROOT, journalOgRel))
  );
  const pImage = escapeHtml(
    dom +
      "/" +
      (hasBrandedJournalOg
        ? journalOgRel
        : imagePath
          ? rasterImagePath(imagePath, "social")
          : SITE_OG_IMAGE)
  );
  const dateIso = String(post.date || "").slice(0, 10);
  const readTime = journalReadingTime(post);
  const body = renderMarkdown(post.content, { headingLevel: 2 });
  const tagsHtml = renderJournalTagLinksHtml(post.tags);
  const featured =
    post.featuredProductId && c.productsById ? c.productsById[post.featuredProductId] : null;
  const featuredLabel = featured
    ? (c.categoryLabelMap && c.categoryLabelMap[featured.category]) || featured.category || ""
    : "";
  const featuredHtml = renderJournalFeaturedCardHtml(featured, featuredLabel, manifest);
  const postJsonLd = generateJournalPostJsonLd(post, dom, c.productsById);
  const crumbJsonLd = generateJournalBreadcrumbJsonLd(post, journalData, dom);
  /* escapeJsonForScript: "<", ">" and "&" become \uXXXX escapes, so a post
     title of "<script>" cannot even look like a tag inside the block. */
  const jsonLdBlock =
    "  " +
    jsonLdScriptBlock(postJsonLd, "  ") +
    "\n" +
    "  " +
    jsonLdScriptBlock(crumbJsonLd, "  ") +
    "\n";
  const heroHtml = imagePath
    ? "      " +
      pictureFromManifest(imagePath, manifest, {
        /* Empty: the <h1> right above says the same words, so a screen
           reader heard the post title twice (2026-12 audit). */
        alt: (post.imageAlt && String(post.imageAlt).trim()) || "",
        className: "journal-hero",
        sizes: "(max-width: 820px) 100vw, 800px",
        fetchpriority: "high"
      }) +
      "\n"
    : "";
  const footerHtml = c.footerInner
    ? '  <footer class="site-footer">\n' +
      applyFooterWholesaleGate(
        applyFooterJournalGate(c.footerInner, !!c.enableJournal),
        c.enableWholesale !== false
      ) +
      "\n  </footer>\n"
    : "";
  const clockSvg =
    '<svg class="journal-clock-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

  return (
    "<!DOCTYPE html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '  <meta charset="UTF-8">\n' +
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
    '  <meta name="mobile-web-app-capable" content="yes">\n' +
    '  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n' +
    '  <meta name="apple-mobile-web-app-title" content="Y\'allternative">\n' +
    '  <meta name="color-scheme" content="dark light">\n' +
    '  <meta name="view-transition" content="same-origin">\n' +
    "  <title>" +
    pTitle +
    "</title>\n" +
    '  <meta name="description" content="' +
    pMetaDesc +
    '">\n' +
    '  <link rel="canonical" href="' +
    escapeHtml(pUrl) +
    '">\n' +
    '  <link rel="alternate" type="text/markdown" href="' +
    escapeHtml(dom + "/" + JOURNAL_PAGE_DIR + "/" + post.id + ".md") +
    '">\n' +
    '  <link rel="alternate" type="application/rss+xml" title="Y\'allternative Living Journal RSS Feed" href="' +
    dom +
    '/feed.xml">\n' +
    (umamiScriptHtml(c.site) ? "  " + umamiScriptHtml(c.site) + "\n" : "") +
    '  <link rel="icon" href="/assets/img/favicon-32.png" sizes="32x32" type="image/png">\n' +
    '  <link rel="icon" href="/assets/img/favicon-192.png" sizes="192x192" type="image/png">\n' +
    '  <link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">\n' +
    '  <link rel="manifest" href="/site.webmanifest">\n' +
    '  <meta name="theme-color" content="#c65a6d">\n' +
    "  <!-- OpenGraph -->\n" +
    '  <meta property="og:type" content="article">\n' +
    '  <meta property="og:title" content="' +
    pTitle +
    '">\n' +
    '  <meta property="og:description" content="' +
    pMetaDesc +
    '">\n' +
    '  <meta property="og:image" content="' +
    pImage +
    '">\n' +
    (hasBrandedJournalOg
      ? '  <meta property="og:image:width" content="1200">\n' +
        '  <meta property="og:image:height" content="630">\n'
      : "") +
    '  <meta property="og:url" content="' +
    escapeHtml(pUrl) +
    '">\n' +
    '  <meta property="og:site_name" content="Y\'allternative Living">\n' +
    (dateIso
      ? '  <meta property="article:published_time" content="' + escapeHtml(dateIso) + '">\n'
      : "") +
    (Array.isArray(post.tags) ? post.tags : [])
      .map(function (t) {
        return '  <meta property="article:tag" content="' + escapeHtml(t) + '">\n';
      })
      .join("") +
    "  <!-- Twitter -->\n" +
    '  <meta name="twitter:card" content="summary_large_image">\n' +
    '  <meta name="twitter:title" content="' +
    pTitle +
    '">\n' +
    '  <meta name="twitter:description" content="' +
    pMetaDesc +
    '">\n' +
    '  <meta name="twitter:image" content="' +
    pImage +
    '">\n' +
    (imagePath ? preloadFromManifest(imagePath, manifest, "(max-width: 820px) 100vw, 800px") : "") +
    "  <!-- Gloock + DM Sans are self-hosted from /assets/fonts/ via the @font-face rules at the end of styles.css; no font <link> or preload here (see index.html). -->\n" +
    '  <link rel="stylesheet" href="/assets/css/styles.css?v=2.0">\n' +
    '  <link rel="stylesheet" href="/assets/css/journal.css">\n' +
    '  <link rel="stylesheet" href="/assets/css/print.css" media="print">\n' +
    "  <script>\n" +
    "  // No-flash theme init: runs before paint, before main.js.\n" +
    "  (function(){\n" +
    "    var t = localStorage.getItem('yl-theme');\n" +
    "    if(!t){ t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }\n" +
    "    document.documentElement.setAttribute('data-theme', t);\n" +
    "  })();\n" +
    "</script>\n" +
    JOURNAL_POST_STYLE +
    jsonLdBlock +
    "</head>\n" +
    '<body class="journal-post-page">\n' +
    '  <a href="#main-content" class="skip-link">Skip to main content</a>\n' +
    renderSiteHeaderHtml(manifest, { enableJournal: !!c.enableJournal, active: "journal" }) +
    '  <main id="main-content">\n' +
    '    <section class="section-tight">\n' +
    '      <div class="container">\n' +
    '      <nav class="breadcrumb-nav" aria-label="Breadcrumb">\n' +
    '        <p class="breadcrumb"><a href="/">Home</a> / <a href="/journal.html">' +
    escapeHtml(journalTitle) +
    '</a> / <span aria-current="page">' +
    escapeHtml(rawTitle) +
    "</span></p>\n" +
    "      </nav>\n" +
    '      <article class="journal-detail">\n' +
    '        <a class="back-link" id="journalBackBtn" href="/journal.html">' +
    escapeHtml(wording.backLabel) +
    "</a>\n" +
    "        <h1>" +
    escapeHtml(rawTitle) +
    "</h1>\n" +
    '        <div class="meta">\n' +
    '          <span class="journal-detail-date" data-post-date="' +
    escapeHtml(dateIso) +
    '" data-i18n-tpl="tpl.journalPublishedOn" data-i18n-vars="' +
    i18nVarsAttr({ date: formatJournalDate(post.date) }) +
    '">Published on <time datetime="' +
    escapeHtml(dateIso) +
    '">' +
    escapeHtml(formatJournalDate(post.date)) +
    "</time></span>\n" +
    '          <span class="journal-meta-sep" aria-hidden="true">·</span>\n' +
    '          <span class="journal-reading-time">' +
    clockSvg +
    " " +
    renderJournalReadingTimeSpanHtml(readTime) +
    "</span>\n" +
    "        </div>\n" +
    (tagsHtml ? '        <div class="journal-detail-tags">' + tagsHtml + "</div>\n" : "") +
    heroHtml +
    '        <div class="content">' +
    body +
    "</div>\n" +
    featuredHtml +
    "      </article>\n" +
    renderJournalPagerHtml(c.newer, c.older, wording) +
    "      </div>\n" +
    "    </section>\n" +
    "  </main>\n" +
    renderGlobalSearchModalHtml(c.search) +
    footerHtml +
    '  <script src="/assets/js/content-data.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/products-data.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/image-manifest.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/storefront-utils.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/product-card-utils.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/modules/a11y-focus-live.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/dispatch.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/main.js?v=2.0" defer></script>\n' +
    '  <script src="/assets/js/cart.js" defer></script>\n' +
    '  <script src="/assets/js/telemetry.js?v=2.0" defer></script>\n' +
    renderTawkChatHtml(c.site) +
    "</body>\n" +
    "</html>\n"
  );
}

/* Which products/*.html and products/*.md files a build must remove: any
   generated product page not belonging to a currently published product.
   Pure so unit tests can exercise draft/removal pruning without disk state. */
function productPagesToPrune(existingFiles, products) {
  const keep = {};
  (products || []).forEach(function (p) {
    if (p && p.id) {
      keep[p.id + ".html"] = true;
      keep[p.id + ".md"] = true;
    }
  });
  return (existingFiles || []).filter(function (f) {
    return /\.(html|md)$/.test(f) && !keep[f];
  });
}

/* Which journal/*.html files a build must leave behind: the published posts'
   pages and nothing else. Pure so the unit tests can exercise the
   switched-off case without a throwaway checkout. */
function journalPagesToPrune(existingFiles, posts, enabled) {
  const keep = {};
  ((enabled && posts) || []).forEach(function (p) {
    keep[p.id + ".html"] = true;
  });
  return (existingFiles || []).filter(function (f) {
    return /\.html$/.test(f) && !keep[f];
  });
}

/**
 * Render one static .bundle-card article shared by shop.html (#bundlesList)
 * and eligible product pages (#pdpBundlesSection), matching bundlesHTML() and
 * the delegated .bundle-variant-select / .bundle-add-btn listeners in main.js.
 */
function renderBundleCardHtml(b, productsById, manifest, opts) {
  const o = opts || {};
  const map = productsById || {};
  if (!b || !Array.isArray(b.productIds) || !b.productIds.length) return "";
  const items = [];
  for (let i = 0; i < b.productIds.length; i++) {
    const p = map[b.productIds[i]];
    if (!p || p.comingSoon === true || isSoldOut(p)) return "";
    items.push(p);
  }
  const pricing = bundlePricing(b, map);
  if (!pricing) return "";
  const fullPrice = pricing.fullPrice;
  const bundlePrice = pricing.bundlePrice;
  const discountPct =
    Number(b.discountPercent) ||
    (fullPrice > 0 ? Math.round((1 - bundlePrice / fullPrice) * 100) : 0);
  const members = [];
  items.forEach(function (p) {
    if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length) {
      members.push({
        productId: p.id,
        product: p,
        variantName: p.variants.name || "Option",
        options: p.variants.options
      });
    }
  });
  const firstImage = items[0].image;
  const mediaHtml = pictureFromManifest(firstImage, manifest, {
    alt: b.name || "",
    width: 600,
    height: 510,
    loading: "lazy",
    sizes: "(max-width: 600px) 90vw, (max-width: 980px) 45vw, 30vw"
  });
  const includesList = items
    .map(function (p) {
      return "<li>" + escapeHtml(p.name) + "</li>";
    })
    .join("");
  let pickerHtml = "";
  if (members.length) {
    const fields = members
      .map(function (m) {
        const radioName = "bundle-variant-" + b.id + "-" + m.productId;
        const memberBase = m.product && typeof m.product.price === "number" ? m.product.price : 0;
        const options = renderVariantPillOptionsHtml(m.options, {
          radioName: radioName,
          basePrice: memberBase,
          showPriceSuffix: memberBase > 0,
          showUnitPrice: false,
          disableSoldOut: true,
          selectFirstAvailable: false,
          inputClass: "bundle-variant-radio",
          productId: m.productId,
          indent: ""
        });
        return (
          '<fieldset class="bundle-variant-field pdp-variant-group bundle-variant-group" data-product-id="' +
          escapeHtml(m.productId) +
          '" data-variant-name="' +
          escapeHtml(m.variantName) +
          '" data-required="true">' +
          '<legend class="bundle-variant-label" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
          escapeHtml(JSON.stringify({ product: m.product.name, variant: m.variantName })) +
          '">' +
          escapeHtml(m.product.name) +
          " \u2014 " +
          escapeHtml(m.variantName) +
          "</legend>" +
          options +
          "</fieldset>"
        );
      })
      .join("");
    pickerHtml =
      '<div class="bundle-variants">' +
      '<p class="bundle-variants-hint">' +
      (members.length > 1
        ? "This set needs a choice for each of these before it can go in the cart."
        : "This set needs a choice before it can go in the cart.") +
      "</p>" +
      fields +
      '<p class="bundle-variant-error" role="alert" hidden></p>' +
      "</div>";
  }
  const catHeaderHtml =
    o.showSavingsBadge && discountPct > 0
      ? '<div class="pdp-bundle-cat-row"><span class="card-cat">Gift Set</span><span class="bundle-savings-badge" data-i18n-tpl="tpl.bundleSavePct" data-i18n-vars="' +
        escapeHtml(JSON.stringify({ pct: discountPct })) +
        '">Save ' +
        discountPct +
        "%</span></div>"
      : '<span class="card-cat">Gift Set</span>';
  const itemImageAttr = o.rootImagePath ? rootImage(firstImage || "") : firstImage || "";
  const shopLinkHtml = o.showShopLink
    ? '<a class="pdp-bundle-shop-link" href="../shop.html#set-' +
      escapeHtml(b.id) +
      '" data-i18n-tpl="pdp.viewInGiftSets">View in Gift Sets</a>'
    : "";
  return (
    '        <article class="card bundle-card' +
    (o.reveal === false ? "" : " reveal") +
    '" data-bundle-id="' +
    escapeHtml(b.id) +
    '">' +
    '<div class="card-media">' +
    mediaHtml +
    "</div>" +
    '<div class="card-body">' +
    catHeaderHtml +
    "<h3>" +
    escapeHtml(b.name) +
    "</h3>" +
    "<p>" +
    escapeHtml(b.blurb || "") +
    "</p>" +
    '<ul class="bundle-includes">' +
    includesList +
    "</ul>" +
    pickerHtml +
    '<div class="card-foot">' +
    '<div class="card-foot-row">' +
    '<span class="price"><span class="bundle-price-now">' +
    formatMoney(bundlePrice) +
    '</span> <s class="bundle-full-price">' +
    formatMoney(fullPrice) +
    "</s></span>" +
    '<button type="button" class="btn btn-primary btn-sm ' +
    (members.length ? "bundle-add-btn" : "yl-add-item") +
    '"' +
    ' data-item-id="bundle-' +
    escapeHtml(b.id) +
    '"' +
    ' data-item-name="' +
    escapeHtml(b.name) +
    '"' +
    ' data-item-price="' +
    bundlePrice.toFixed(2) +
    '"' +
    ' data-item-description="' +
    escapeHtml(b.blurb || "") +
    '"' +
    ' data-item-image="' +
    escapeHtml(itemImageAttr) +
    '"' +
    ' data-bundle-full-price="' +
    fullPrice.toFixed(2) +
    '"' +
    ' data-bundle-discount="' +
    (Number(b.discountPercent) || 0) +
    '"' +
    (typeof b.price === "number" && Number.isFinite(b.price) && b.price > 0
      ? ' data-bundle-price="' + b.price.toFixed(2) + '"'
      : "") +
    ' data-item-categories="bundle">Add Set to Cart</button>' +
    "</div>" +
    shopLinkHtml +
    "</div>" +
    "</div>" +
    "</article>"
  );
}

/**
 * Normalizes CMS loyalty settings into a consistent contract matching
 * `getLoyaltyConfig()` in `assets/js/storefront-utils.js` and
 * `normalizeLoyaltyConfig()` in `workers/state/site-data.js`.
 */
function normalizeLoyaltyConfig(siteConfig) {
  const s = siteConfig && typeof siteConfig === "object" ? siteConfig : {};
  const rawName = typeof s.loyaltyPointsName === "string" ? s.loyaltyPointsName.trim() : "";
  const rawSingular =
    typeof s.loyaltyPointsSingular === "string" ? s.loyaltyPointsSingular.trim() : "";
  const rawEmoji = typeof s.loyaltyBadgeEmoji === "string" ? s.loyaltyBadgeEmoji.trim() : "";
  const parsedRate = Number(s.loyaltyPointsPerDollar);
  return {
    name: rawName || "Alt-Points",
    singular: rawSingular || "Alt-Point",
    rate: Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 1,
    emoji: rawEmoji || "★",
    enabled: s.enableLoyaltyPoints !== false
  };
}

/**
 * Renders the build-managed #shopLoyaltyCallout banner for shop.html from
 * SITE_CONFIG rewards settings. Returns "" when loyalty is disabled so the
 * banner is omitted at build time with zero layout shift.
 */
function renderShopLoyaltyCalloutHtml(siteConfig) {
  const loyalty = normalizeLoyaltyConfig(siteConfig);
  if (!loyalty.enabled) return "";
  const rateText = String(loyalty.rate);
  const unit = loyalty.rate === 1 ? loyalty.singular : loyalty.name;
  const safeName = escapeHtml(loyalty.name);
  const safeUnit = escapeHtml(unit);
  const safeRate = escapeHtml(rateText);
  const referralsEnabled = !siteConfig || siteConfig.enablePromoCodes !== false;
  const ordersEnabled = !siteConfig || siteConfig.enableOrderHistory !== false;
  const loyaltyLink =
    referralsEnabled || !ordersEnabled
      ? ""
      : '\n            <a href="orders.html#loyalty">Check balance</a>';
  const referralLink = ordersEnabled
    ? '\n            <a href="orders.html#loyalty">View rewards &amp; referral link</a>'
    : "";
  const referralItem = referralsEnabled
    ? '        <div class="shop-loyalty-item">\n' +
      '          <svg class="yl-icon shop-loyalty-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></svg>\n' +
      '          <p class="shop-loyalty-text">\n' +
      "            <strong>Give $5, Get $5 Referrals:</strong> Send a friend $5 off their first $20+ order and get a $5 code when they buy." +
      referralLink +
      "\n" +
      "          </p>\n" +
      "        </div>\n"
    : "";
  return (
    '      <div class="shop-loyalty-callout" id="shopLoyaltyCallout" role="note">\n' +
    '        <div class="shop-loyalty-item">\n' +
    '          <svg class="yl-icon shop-loyalty-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>\n' +
    '          <p class="shop-loyalty-text">\n' +
    "            <strong>" +
    safeName +
    " Rewards:</strong> Earn " +
    safeRate +
    " " +
    safeUnit +
    " per whole dollar—hit 100 " +
    safeName +
    " and a $5 off code lands in your inbox automatically. No account needed." +
    loyaltyLink +
    "\n" +
    "          </p>\n" +
    "        </div>\n" +
    referralItem +
    "      </div>"
  );
}

/**
 * Static gift set / bundle cards for shop.html (#bundlesList), matching
 * bundlesHTML() and bundleMembersAvailable() in assets/js/main.js.
 */
function renderShopBundlesHtml(bundles, productsById, manifest) {
  return (Array.isArray(bundles) ? bundles : [])
    .map(function (b) {
      return renderBundleCardHtml(b, productsById, manifest, { reveal: true });
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Check whether a product qualifies for the Pick & Mix custom box under the
 * same base-priced variant rule enforced by assets/js/shop-tools.js and
 * workers/checkout.js.
 */
function isProductCustomBoxEligible(p, customBox) {
  if (!p || !customBox) return false;
  if (p.comingSoon || isSoldOut(p) || p.id === "yallternative-gift-card") return false;
  const eligibleCats = Array.isArray(customBox.eligibleCategories)
    ? customBox.eligibleCategories
    : [];
  if (eligibleCats.length && eligibleCats.indexOf(p.category) === -1) return false;
  if (p.variants && Array.isArray(p.variants.options) && p.variants.options.length) {
    const hasOpenBase = p.variants.options.some(function (opt) {
      return (
        opt &&
        typeof opt.label === "string" &&
        opt.label &&
        !(Number(opt.priceDelta) || 0) &&
        !opt.soldOut
      );
    });
    if (!hasOpenBase) return false;
  }
  return true;
}

/**
 * Compute matching curated bundles and custom-box eligibility for a PDP.
 * Coming-soon, sold-out, and digital gift-card products are always omitted.
 */
function getPdpBundleSavings(product, bundles, productsById, shop, allProducts, site) {
  const empty = { bundles: [], customBox: null, maxDiscount: 0 };
  if (
    !product ||
    product.comingSoon ||
    isSoldOut(product) ||
    product.id === "yallternative-gift-card"
  ) {
    return empty;
  }
  const map = productsById || {};
  const matching = (Array.isArray(bundles) ? bundles : []).filter(function (b) {
    if (!b || !Array.isArray(b.productIds) || b.productIds.indexOf(product.id) === -1) {
      return false;
    }
    for (let i = 0; i < b.productIds.length; i++) {
      const m = map[b.productIds[i]];
      if (!m || m.comingSoon === true || isSoldOut(m)) return false;
    }
    return Boolean(bundlePricing(b, map));
  });

  const cfg = shop && shop.customBox ? shop.customBox : null;
  let customBox = null;
  if (
    cfg &&
    !(site && site.enableCustomBoxBuilder === false) &&
    isProductCustomBoxEligible(product, cfg)
  ) {
    const minItems = Number(cfg.minItems) || 3;
    const maxItems = Number(cfg.maxItems) || 5;
    const pool = Array.isArray(allProducts) ? allProducts : null;
    const poolCount = pool
      ? pool.filter(function (q) {
          return isProductCustomBoxEligible(q, cfg);
        }).length
      : minItems;
    if (minItems <= maxItems && poolCount >= minItems) {
      customBox = {
        minItems: minItems,
        maxItems: maxItems,
        discountPercent: Number(cfg.discountPercent) || 10
      };
    }
  }

  let maxDiscount = customBox ? customBox.discountPercent : 0;
  matching.forEach(function (b) {
    const pct = Number(b.discountPercent) || 0;
    if (pct > maxDiscount) maxDiscount = pct;
  });

  return {
    bundles: matching,
    customBox: customBox,
    maxDiscount: maxDiscount
  };
}

/**
 * Compact jump link placed below the PDP buy box so mobile above-the-fold CTA
 * placement stays unchanged while direct visitors immediately see savings.
 */
function renderPdpBundleJumpHtml(product, savings) {
  if (!product || !savings) return "";
  const bundles = savings.bundles || [];
  const customBox = savings.customBox;
  if (!bundles.length && !customBox) return "";

  const discounts = bundles
    .map(function (b) {
      return Number(b.discountPercent) || 0;
    })
    .filter(function (n) {
      return n > 0;
    });
  const maxBundlePct = discounts.length ? Math.max(...discounts) : 0;
  const minBundlePct = discounts.length ? Math.min(...discounts) : 0;
  const boxPct = customBox ? customBox.discountPercent : 0;

  let text;
  let tplKey;
  let tplVars;
  if (bundles.length && customBox) {
    const topPct = Math.max(maxBundlePct, boxPct);
    const hasRange = maxBundlePct !== minBundlePct || (boxPct > 0 && boxPct !== topPct);
    const setPhrase = bundles.length === 1 ? "a gift set" : bundles.length + " gift sets";
    text = "Save " + (hasRange ? "up to " : "") + topPct + "% in " + setPhrase + " or a custom box";
    tplKey = hasRange
      ? bundles.length === 1
        ? "tpl.pdpJumpUpToOneOrBox"
        : "tpl.pdpJumpUpToManyOrBox"
      : bundles.length === 1
        ? "tpl.pdpJumpOneOrBox"
        : "tpl.pdpJumpManyOrBox";
    tplVars = bundles.length === 1 ? { pct: topPct } : { pct: topPct, count: bundles.length };
  } else if (bundles.length) {
    const hasRange = maxBundlePct !== minBundlePct;
    const setPhrase = bundles.length === 1 ? "a gift set" : bundles.length + " gift sets";
    text = "Save " + (hasRange ? "up to " : "") + maxBundlePct + "% in " + setPhrase;
    tplKey = hasRange
      ? bundles.length === 1
        ? "tpl.pdpJumpUpToOne"
        : "tpl.pdpJumpUpToMany"
      : bundles.length === 1
        ? "tpl.pdpJumpOne"
        : "tpl.pdpJumpMany";
    tplVars =
      bundles.length === 1 ? { pct: maxBundlePct } : { pct: maxBundlePct, count: bundles.length };
  } else {
    text = "Save " + boxPct + "% in a Pick & Mix custom box";
    tplKey = "tpl.pdpJumpBox";
    tplVars = { pct: boxPct };
  }

  return (
    '        <a class="pdp-bundle-jump" href="#pdpBundlesSection">' +
    '<span data-i18n-tpl="' +
    tplKey +
    '" data-i18n-vars="' +
    escapeHtml(JSON.stringify(tplVars)) +
    '">' +
    escapeHtml(text) +
    "</span>" +
    '<svg class="pdp-bundle-jump-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>' +
    "</a>\n"
  );
}

/**
 * Dedicated PDP savings section (#pdpBundlesSection) below .pdp-info listing
 * every matching curated bundle card and an optional Pick & Mix custom-box card.
 */
function renderPdpBundlesSectionHtml(product, savings, productsById, manifest) {
  if (!product || !savings) return "";
  const bundles = savings.bundles || [];
  const customBox = savings.customBox;
  if (!bundles.length && !customBox) return "";

  const bundleCards = bundles
    .map(function (b) {
      return renderBundleCardHtml(b, productsById, manifest, {
        reveal: false,
        showSavingsBadge: true,
        rootImagePath: true,
        showShopLink: true
      });
    })
    .filter(Boolean);

  let customBoxCard = "";
  if (customBox) {
    const rangeText =
      customBox.maxItems > customBox.minItems
        ? customBox.minItems + "\u2013" + customBox.maxItems
        : String(customBox.minItems);
    const boxHref = "../shop.html?box=" + encodeURIComponent(product.id) + "#custom-box-section";
    customBoxCard =
      '        <article class="card pdp-custom-box-card" data-custom-box-product="' +
      escapeHtml(product.id) +
      '">' +
      '<div class="card-body">' +
      '<div class="pdp-bundle-cat-row">' +
      '<span class="card-cat">Build Your Own Box</span>' +
      '<span class="bundle-savings-badge" data-i18n-tpl="tpl.bundleSavePct" data-i18n-vars="' +
      escapeHtml(JSON.stringify({ pct: customBox.discountPercent })) +
      '">Save ' +
      customBox.discountPercent +
      "%</span>" +
      "</div>" +
      '<h3 data-i18n-tpl="pdp.customBoxTitle">Pick &amp; Mix Custom Box</h3>' +
      '<p data-i18n-tpl="tpl.pdpCustomBoxDesc" data-i18n-vars="' +
      escapeHtml(
        JSON.stringify({
          range: rangeText,
          product: product.name,
          pct: customBox.discountPercent
        })
      ) +
      '">Start your ' +
      escapeHtml(rangeText) +
      "-item box with " +
      escapeHtml(product.name) +
      " and take " +
      customBox.discountPercent +
      "% off the whole custom bundle.</p>" +
      '<div class="card-foot">' +
      '<a class="btn btn-secondary btn-sm pdp-custom-box-link" href="' +
      escapeHtml(boxHref) +
      '" data-i18n-tpl="pdp.startCustomBox">Start Custom Box</a>' +
      "</div>" +
      "</div>" +
      "</article>";
  }

  const allCards = bundleCards.concat(customBoxCard ? [customBoxCard] : []);
  if (!allCards.length) return "";

  const subtitle =
    bundles.length && customBox
      ? "Grab " +
        product.name +
        " inside a discounted gift set right here, or seed a Pick & Mix custom box with it."
      : bundles.length
        ? "Grab " + product.name + " inside a discounted gift set and add it straight to your cart."
        : "Pair " +
          product.name +
          " with companion apothecary goods in a Pick & Mix custom box for " +
          customBox.discountPercent +
          "% off.";
  const subKey =
    bundles.length && customBox
      ? "tpl.pdpBundlesSubBoth"
      : bundles.length
        ? "tpl.pdpBundlesSubSets"
        : "tpl.pdpBundlesSubBox";
  const subVars =
    bundles.length && customBox
      ? { product: product.name }
      : bundles.length
        ? { product: product.name }
        : { product: product.name, pct: customBox.discountPercent };

  return (
    '    <section class="pdp-bundles-section section-tight" id="pdpBundlesSection" aria-labelledby="pdpBundlesHeading">\n' +
    '      <div class="pdp-bundles-header">\n' +
    '        <span class="eyebrow" data-i18n-tpl="pdp.bundleAndSave">Bundle &amp; Save</span>\n' +
    '        <h2 id="pdpBundlesHeading" class="pdp-bundles-title" data-i18n-tpl="tpl.pdpSaveOn" data-i18n-vars="' +
    escapeHtml(JSON.stringify({ product: product.name })) +
    '">Save on ' +
    escapeHtml(product.name) +
    "</h2>\n" +
    '        <p class="pdp-bundles-sub" data-i18n-tpl="' +
    subKey +
    '" data-i18n-vars="' +
    escapeHtml(JSON.stringify(subVars)) +
    '">' +
    escapeHtml(subtitle) +
    "</p>\n" +
    "      </div>\n" +
    '      <div class="pdp-bundles-grid">\n' +
    allCards.join("\n") +
    "\n      </div>\n" +
    "    </section>\n"
  );
}

function formatReviewDateStatic(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return "";
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec"
  ];
  const mo = Number(m[2]) - 1;
  if (mo < 0 || mo > 11) return "";
  return months[mo] + " " + m[1];
}

/**
 * Static rating distribution bar for reviews.html (#reviewsDistribution),
 * matching reviewDistributionHTML() in assets/js/main.js.
 */
function renderReviewsDistributionHtml(reviews) {
  const list = Array.isArray(reviews) ? reviews : [];
  const counts = [0, 0, 0, 0, 0];
  let total = 0;
  list.forEach(function (r) {
    const v = Math.round(clampRating(r && r.rating, 0));
    if (v >= 1 && v <= 5) {
      counts[v - 1]++;
      total++;
    }
  });
  if (!total) return "";
  let rows = "";
  const summaryParts = [];
  for (let star = 5; star >= 1; star--) {
    const count = counts[star - 1];
    const pct = Math.round((count / total) * 100);
    summaryParts.push(count + " " + star + "-star");
    const starAriaTpl = count === 1 ? "tpl.reviewsStarAriaOne" : "tpl.reviewsStarAria";
    const starAriaVars = escapeHtml(JSON.stringify({ star: star, count: count }));
    rows +=
      '<button type="button" class="review-dist-row" data-rating="' +
      star +
      '" aria-pressed="false"' +
      (count === 0 ? ' disabled aria-disabled="true"' : "") +
      ">" +
      '<span class="review-dist-label" aria-hidden="true">' +
      star +
      "★</span>" +
      '<span class="review-dist-track" aria-hidden="true"><span class="review-dist-fill" style="width:' +
      pct +
      '%"></span></span>' +
      '<span class="review-dist-count" aria-hidden="true">' +
      count +
      "</span>" +
      '<span class="sr-only" data-i18n-tpl="' +
      starAriaTpl +
      '" data-i18n-vars="' +
      starAriaVars +
      '">' +
      star +
      " star, " +
      count +
      (count === 1 ? " review" : " reviews") +
      "</span>" +
      "</button>";
  }
  return (
    '<div class="review-distribution" role="group" aria-label="Rating breakdown out of ' +
    total +
    " " +
    (total === 1 ? "review" : "reviews") +
    ": " +
    escapeHtml(summaryParts.join(", ")) +
    '">' +
    rows +
    "</div>"
  );
}

function normalizeReviewPhotosStatic(photos, reviewerName, productName) {
  if (!Array.isArray(photos) || !photos.length) return [];
  const raw = [];
  for (let i = 0; i < photos.length && raw.length < 3; i++) {
    const item = photos[i];
    const rawSrc =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object"
          ? String(item.photo || item.src || item.image || "").trim()
          : "";
    if (!rawSrc) continue;
    let src = rawSrc;
    if (/^assets\//i.test(src)) src = "/" + src;
    if (!(/^\/(?!\/)/.test(src) || /^https?:\/\//i.test(src))) continue;
    const customAlt =
      item && typeof item === "object" && typeof item.alt === "string" ? item.alt.trim() : "";
    raw.push({ src, customAlt });
  }
  const total = raw.length;
  const who = String(reviewerName || "a customer").trim();
  const prod = String(productName || "").trim();
  return raw.map(function (entry, idx) {
    const fallbackAlt =
      "Customer photo by " +
      who +
      (prod ? " of " + prod : "") +
      (total > 1 ? " (" + (idx + 1) + " of " + total + ")" : "");
    return {
      src: entry.src,
      alt: entry.customAlt || fallbackAlt
    };
  });
}

function countReviewsWithPhotosStatic(reviews) {
  let n = 0;
  (Array.isArray(reviews) ? reviews : []).forEach(function (r) {
    if (normalizeReviewPhotosStatic(r && r.photos).length > 0) n++;
  });
  return n;
}

function renderPhotoFilterPillStatic(photoCount) {
  return (
    '<button class="filter-pill" type="button" data-photo-filter="true" aria-pressed="false"' +
    (photoCount === 0 ? ' disabled aria-disabled="true"' : "") +
    ' aria-label="With photos, ' +
    photoCount +
    (photoCount === 1 ? " review" : " reviews") +
    '">With photos (' +
    photoCount +
    ")</button>"
  );
}

function renderReviewPhotosHtmlStatic(r, product, indent) {
  const photos = normalizeReviewPhotosStatic(r && r.photos, r && r.name, product && product.name);
  if (!photos.length) return "";
  const prefix = indent || "";
  const suffix = indent ? "\n" : "";
  const total = photos.length;
  const buttons = photos
    .map(function (photo, idx) {
      const label =
        "View customer photo" +
        (total > 1 ? " " + (idx + 1) + " of " + total : "") +
        ": " +
        photo.alt;
      return (
        '<button type="button" class="review-photo-btn" data-photo-src="' +
        escapeHtml(photo.src) +
        '" data-photo-index="' +
        idx +
        '" aria-label="' +
        escapeHtml(label) +
        '"><img src="' +
        escapeHtml(photo.src) +
        '" alt="' +
        escapeHtml(photo.alt) +
        '" width="72" height="72" loading="lazy" decoding="async"></button>'
      );
    })
    .join("");
  return (
    prefix +
    '<div class="review-photos" role="group" aria-label="Customer photos">' +
    buttons +
    "</div>" +
    suffix
  );
}

function renderReviewVariantTagStatic(r, product) {
  const raw = r && typeof r.variant === "string" ? r.variant.trim() : "";
  if (!raw) return "";
  const vName =
    product && product.variants && typeof product.variants.name === "string"
      ? product.variants.name.trim()
      : "";
  const label = vName && !raw.includes(":") ? vName + ": " + raw : raw;
  return '<span class="review-variant-tag">' + escapeHtml(label) + "</span>";
}

function renderReviewHelpfulBtnStatic(r, productId) {
  const seed = Math.max(0, Math.round(Number(r && r.helpfulCount) || 0));
  const rid = escapeHtml((r && r.id) || "");
  const pid = escapeHtml(productId || (r && r.productId) || "");
  return (
    '<div class="review-card-actions">' +
    '<button type="button" class="review-helpful-btn" data-review-id="' +
    rid +
    '" data-product-id="' +
    pid +
    '" data-seed-count="' +
    seed +
    '" aria-pressed="false">' +
    '<svg class="icon-thumb-up" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg> ' +
    '<span class="review-helpful-label">Helpful (<span class="review-helpful-count">' +
    seed +
    "</span>)</span></button></div>"
  );
}

/**
 * Static review card for reviews.html (#reviewsGrid), matching
 * renderReviewCardHtml() in assets/js/main.js.
 */
function renderReviewCardHtmlStatic(r, product) {
  if (!r) return "";
  const ratingValue = clampRating(r.rating, 0);
  const full = fullStars(ratingValue);
  const stars = starsHtml(ratingValue);

  const isVerified = Boolean(r.orderRef) || r.verifiedBuyer === true;
  const verifiedBadgeHtml = isVerified
    ? '<span class="badge badge-verified" title="Verified Customer">' +
      '<svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 2.22 3.79-.37 1.83 3.32 3.24 1.98-.79 3.72.79 3.72-3.24 1.98-1.83 3.32-3.79-.37L12 22l-3.09-2.22-3.79.37-1.83-3.32-3.24-1.98.79-3.72-.79-3.72 3.24-1.98 1.83-3.32 3.79.37L12 2z"/><polyline points="9 12 11 14 15 10"/></svg>' +
      " Verified buyer</span>"
    : "";
  const variantTagHtml = renderReviewVariantTagStatic(r, product);
  const badgesHtml =
    variantTagHtml || verifiedBadgeHtml
      ? '<div class="review-card-badges">' + variantTagHtml + verifiedBadgeHtml + "</div>"
      : "";
  const attrTagsHtml =
    (r.skinType
      ? '<span class="review-attr-badge">Skin: ' + escapeHtml(r.skinType) + "</span>"
      : "") +
    (r.scentFeel
      ? '<span class="review-attr-badge">Scent: ' + escapeHtml(r.scentFeel) + "</span>"
      : "");
  const attrsHtml = attrTagsHtml ? '<div class="review-card-attrs">' + attrTagsHtml + "</div>" : "";

  let productLabel = "";
  if (product) {
    productLabel =
      typeof product.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(product.id)
        ? '<a class="review-product-link" href="products/' +
          escapeHtml(product.id) +
          '.html">' +
          escapeHtml(product.name) +
          "</a>"
        : escapeHtml(product.name);
  }
  const dateLabel = formatReviewDateStatic(r.date);
  const byline =
    escapeHtml(r.name || "A customer") +
    (productLabel ? " · " + productLabel : "") +
    (dateLabel ? " · " + escapeHtml(dateLabel) : "");

  const photosHtml = renderReviewPhotosHtmlStatic(r, product);

  const ownerReplyHtml = r.ownerReply
    ? '<div class="review-owner-reply"><p class="review-owner-reply-label">Reply from Savanna</p><p>' +
      escapeHtml(r.ownerReply) +
      "</p></div>"
    : "";

  return (
    '<div class="quote-card review-card reveal">' +
    '<div class="review-card-top">' +
    '<span class="stars" data-stars="' +
    full +
    '" aria-hidden="true">' +
    stars +
    "</span>" +
    '<span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
    escapeHtml(JSON.stringify({ value: String(ratingValue) })) +
    '">Rated ' +
    escapeHtml(ratingValue) +
    " out of 5 stars.</span>" +
    badgesHtml +
    "</div>" +
    attrsHtml +
    "<p>&ldquo;" +
    escapeHtml(r.text || "") +
    "&rdquo;</p>" +
    photosHtml +
    "<footer>" +
    byline +
    "</footer>" +
    ownerReplyHtml +
    renderReviewHelpfulBtnStatic(r, product && product.id) +
    "</div>"
  );
}

/**
 * Structured data graph for reviews.html: CollectionPage, BreadcrumbList,
 * and Organization publisher metadata (without self-serving LocalBusiness
 * ratings/reviews or bare Product stubs).
 */
function generateReviewsPageJsonLd(reviews, productsById, domainUrl) {
  const rawDomain = typeof reviews === "string" ? reviews : domainUrl;
  void productsById;
  const dom = (rawDomain || "https://yallternativeliving.com").replace(/\/+$/, "");
  const pageUrl = dom + "/reviews.html";

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": pageUrl + "#webpage",
        url: pageUrl,
        name: "Customer Reviews | Y'allternative Living",
        description:
          "Read verified customer reviews and feedback for small-batch handmade self-care, salves, soaks, and apparel from Y'allternative Living.",
        breadcrumb: { "@id": pageUrl + "#breadcrumb" },
        publisher: { "@id": dom + "/#business" }
      },
      {
        "@type": "BreadcrumbList",
        "@id": pageUrl + "#breadcrumb",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Home",
            item: dom + "/"
          },
          {
            "@type": "ListItem",
            position: 2,
            name: "Reviews",
            item: pageUrl
          }
        ]
      },
      {
        "@type": "Organization",
        "@id": dom + "/#business",
        name: "Y'allternative Living",
        url: dom + "/",
        logo: {
          "@type": "ImageObject",
          url: dom + "/assets/img/logo.png"
        }
      }
    ]
  };
}

/**
 * Blog JSON-LD for journal.html: one Blog node whose blogPost list carries a
 * BlogPosting per published post, newest first (the order JOURNAL already
 * holds). Author and publisher are the shop itself: posts are written in the
 * shop's voice and no post carries a byline field.
 */
function generateJournalJsonLd(journalData, domainUrl, productsById) {
  const dom = (domainUrl || "https://yallternativeliving.com").replace(/\/+$/, "");
  const posts = ((journalData && journalData.posts) || []).filter(Boolean);
  const pageUrl = dom + "/journal.html";
  return {
    "@context": "https://schema.org",
    "@type": "Blog",
    "@id": pageUrl + "#blog",
    url: pageUrl,
    name: journalData.title || "Root & Ritual",
    description:
      journalData.lede || "Stories, science, and small-batch updates straight from the kitchen.",
    inLanguage: "en-US",
    publisher: journalOrgNode(dom),
    /* Each entry's url/@id is the post's own static page (journalPostingNode
       is what that page carries as its top-level entity too). */
    blogPost: posts.map(function (post) {
      return journalPostingNode(post, dom, productsById);
    })
  };
}

function generateRssFeed(journalData, domainUrl, options) {
  const DOMAIN_URL = domainUrl || "https://yallternativeliving.com";
  const opts = options || {};
  const journalTitle = xmlText((journalData && journalData.title) || "Root & Ritual");
  const allPosts = Array.isArray(journalData)
    ? journalData
    : (journalData && journalData.posts) || [];
  const journalPosts = opts.includeItems === false ? [] : allPosts;
  /* lastBuildDate used to be the wall clock, which made feed.xml differ on
   every single build and put the whole repository permanently out of sync
   with what the build produces (H-20). The newest post's own date is the
   only thing about this feed that actually changes when content changes. */
  let newestPostDate = null;
  allPosts.forEach(function (post) {
    if (!post || !post.date) return;
    const d = new Date(post.date);
    if (isNaN(d.getTime())) return;
    if (!newestPostDate || d > newestPostDate) newestPostDate = d;
  });
  const rssLastBuildDate = newestPostDate
    ? newestPostDate.toUTCString()
    : new Date(0).toUTCString();
  const rssItems = journalPosts
    .filter(Boolean)
    .map(function (post) {
      if (!post) return "";
      const parsedDate = post.date ? new Date(post.date) : null;
      const postDate =
        parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate.toUTCString() : rssLastBuildDate;
      // The post's own static page (see renderJournalPostHtml), not the old
      // journal.html#post-<slug> fragment a feed reader could not tell apart.
      const postUrl = xmlText(journalPostUrl(post, DOMAIN_URL));
      const title = xmlText(post.title || "Journal Entry");
      const excerpt = xmlText(post.excerpt || post.summary || "");
      const categoriesXml = Array.isArray(post.tags)
        ? post.tags
            .filter(Boolean)
            .map(function (t) {
              return "      <category>" + xmlText(t) + "</category>";
            })
            .join("\n")
        : "";

      return (
        "    <item>\n" +
        "      <title>" +
        title +
        "</title>\n" +
        "      <link>" +
        postUrl +
        "</link>\n" +
        '      <guid isPermaLink="true">' +
        postUrl +
        "</guid>\n" +
        "      <pubDate>" +
        postDate +
        "</pubDate>\n" +
        (categoriesXml ? categoriesXml + "\n" : "") +
        "      <description>" +
        excerpt +
        "</description>\n" +
        "    </item>"
      );
    })
    .join("\n");

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n' +
    "  <channel>\n" +
    "    <title>" +
    journalTitle +
    " | Y'allternative Living</title>\n" +
    "    <link>" +
    DOMAIN_URL +
    "/journal.html</link>\n" +
    "    <description>Small-batch apothecary updates, herbal science, and market stories from Landrum, SC.</description>\n" +
    "    <language>en-us</language>\n" +
    "    <lastBuildDate>" +
    rssLastBuildDate +
    "</lastBuildDate>\n" +
    '    <atom:link href="' +
    DOMAIN_URL +
    '/feed.xml" rel="self" type="application/rss+xml"/>\n' +
    (rssItems ? rssItems + "\n" : "") +
    "  </channel>\n" +
    "</rss>\n"
  );
}

/**
 * Generates an official Google Merchant Center RSS 2.0 XML product feed
 * (`xmlns:g="http://base.google.com/ns/1.0"`) from the canonical product
 * catalog so Merchant Center's "Add products from a file" auto-syncs all
 * physical products whenever Savanna updates the catalog in Sveltia CMS.
 *
 * Digital gift cards (`yallternative-gift-card`) are omitted per Google
 * Merchant Center policy (and matching `generateProductJsonLd`).
 *
 * @param {!Array<!Object>} products Canonical products array.
 * @param {!Object<string, string>} categoryLabelMap Category slug to display label map.
 * @param {string=} domainUrl Canonical site origin.
 * @return {string} Complete UTF-8 XML feed string.
 */
function generateMerchantFeed(products, categoryLabelMap, domainUrl, shopConfig) {
  const DOMAIN_URL = (domainUrl || "https://yallternativeliving.com").replace(/\/+$/, "");
  const catMap = categoryLabelMap || {};
  const list = Array.isArray(products) ? products : [];
  const freeShipFloor = freeShippingDollars(shopConfig);

  const GOOGLE_CATEGORY_BY_SLUG = {
    apparel: "Apparel & Accessories > Clothing > Shirts & Tops",
    wear: "Apparel & Accessories > Clothing > Shirts & Tops",
    soaks: "Health & Beauty > Personal Care > Cosmetics > Bath & Body > Bath Salts & Soaks",
    salves: "Health & Beauty > Personal Care > Cosmetics > Skin Care",
    body: "Health & Beauty > Personal Care > Cosmetics > Skin Care",
    ritual: "Home & Garden > Household Supplies > Air Fresheners",
    potions: "Home & Garden > Decor"
  };

  const itemsXml = list
    .filter(function (product) {
      return product && product.id && product.id !== "yallternative-gift-card";
    })
    .flatMap(function (product) {
      const prodId = String(product.id);
      const sku = String(product.sku || prodId);
      const baseTitle = product.name || "Y'allternative Living Product";
      const rawDesc = String(product.description || product.blurb || product.name || "");
      const baseLink = DOMAIN_URL + "/products/" + encodeURIComponent(prodId) + ".html";

      const images = [];
      if (product.image) {
        const mainImg = /^https?:\/\//i.test(product.image)
          ? product.image
          : DOMAIN_URL + "/" + rasterImagePath(product.image, "product");
        images.push(mainImg);
      }
      if (Array.isArray(product.images)) {
        product.images.forEach(function (imgItem) {
          const img = productImageSrc(imgItem);
          if (!img) return;
          const fullImg = /^https?:\/\//i.test(img)
            ? img
            : DOMAIN_URL + "/" + rasterImagePath(img, "product");
          if (images.indexOf(fullImg) === -1) {
            images.push(fullImg);
          }
        });
      }

      const mainImageXml = images.length
        ? "      <g:image_link>" + xmlText(images[0]) + "</g:image_link>\n"
        : "";
      const additionalImagesXml = images
        .slice(1, 11)
        .map(function (imgUrl) {
          return (
            "      <g:additional_image_link>" + xmlText(imgUrl) + "</g:additional_image_link>\n"
          );
        })
        .join("");

      const schemaAvail = schemaAvailability(product);
      let baseAvailability = "in_stock";
      if (schemaAvail === "https://schema.org/OutOfStock") {
        baseAvailability = "out_of_stock";
      } else if (schemaAvail === "https://schema.org/PreOrder") {
        baseAvailability = "preorder";
      }

      const catSlug = String(product.category || "");
      const productType = xmlText(catMap[catSlug] || catSlug || "Apothecary");
      let googleCategoryRaw =
        GOOGLE_CATEGORY_BY_SLUG[catSlug] ||
        "Health & Beauty > Personal Care > Cosmetics > Skin Care";
      if (prodId === "protection-keychain") {
        googleCategoryRaw = "Apparel & Accessories > Handbag & Wallet Accessories > Keychains";
      } else if (prodId === "bath-tea") {
        googleCategoryRaw =
          "Health & Beauty > Personal Care > Cosmetics > Bath & Body > Bath Additives";
      }
      const googleCategory = xmlText(googleCategoryRaw);
      const isApparel = catSlug === "apparel" || catSlug === "wear";
      const isGoogleApparel = googleCategoryRaw.indexOf("Apparel & Accessories") === 0;

      const opts =
        product.variants && Array.isArray(product.variants.options)
          ? product.variants.options.filter(function (o) {
              return o && o.label;
            })
          : [];
      const dimension = resolveVariantDimension(product, isApparel);
      const isSizeVariant = Boolean(dimension && dimension.schemaProp === "size");

      // Spec-compliant Google Merchant Center variant modeling:
      // Multi-variant products emit one <item> per variant sharing <g:item_group_id>,
      // with mapped variant attribute tags (size/color/material/pattern) from the shared
      // VARIANT_DIMENSION_REGISTRY, exact variant price, and ?variant= deep-link URL.
      const entries =
        opts.length > 1
          ? opts.map(function (opt) {
              const label = String(opt.label).trim();
              const unitPrice = Math.max(
                0,
                Number(product.price || 0) + (Number(opt.priceDelta) || 0)
              );
              const varAvail = opt.soldOut ? "out_of_stock" : baseAvailability;
              const attrs = resolveVariantOptionAttrs(opt, dimension);
              return {
                id: variantFeedId(sku, label),
                itemGroupId: prodId,
                title: baseTitle + " - " + label,
                description: variantDescription(rawDesc, label, opts, isSizeVariant),
                link: baseLink + "?variant=" + encodeURIComponent(label),
                availability: varAvail,
                price: unitPrice,
                size: attrs.size,
                color: attrs.color,
                material: attrs.material,
                pattern: attrs.pattern,
                productDetail:
                  dimension && dimension.emitProductDetail && dimension.rawName
                    ? { name: dimension.rawName, value: label }
                    : null
              };
            })
          : [
              {
                id: sku.slice(0, 50).replace(/-+$/, ""),
                itemGroupId: null,
                title: baseTitle,
                description: rawDesc,
                link: baseLink,
                availability: baseAvailability,
                price:
                  opts.length === 1
                    ? Math.max(0, Number(product.price || 0) + (Number(opts[0].priceDelta) || 0))
                    : Number(product.price || 0),
                size:
                  isSizeVariant && opts.length === 1
                    ? String(opts[0].label).trim()
                    : product.size || "",
                color: "",
                material: "",
                pattern: "",
                productDetail: null
              }
            ];

      return entries.map(function (entry) {
        const priceStr = entry.price.toFixed(2) + " USD";
        const shippingRateStr =
          freeShipFloor > 0 && entry.price >= freeShipFloor ? "0.00 USD" : "10.00 USD";
        const groupTag = entry.itemGroupId
          ? "      <g:item_group_id>" + xmlText(entry.itemGroupId) + "</g:item_group_id>\n"
          : "";
        let variantTags = "";
        if (isGoogleApparel) {
          variantTags +=
            "      <g:age_group>adult</g:age_group>\n" +
            "      <g:gender>unisex</g:gender>\n" +
            "      <g:color>" +
            xmlText(entry.color || "Black") +
            "</g:color>\n";
        } else if (entry.color) {
          variantTags += "      <g:color>" + xmlText(entry.color) + "</g:color>\n";
        }
        if (entry.size) {
          variantTags += "      <g:size>" + xmlText(entry.size) + "</g:size>\n";
        }
        if (entry.material) {
          variantTags += "      <g:material>" + xmlText(entry.material) + "</g:material>\n";
        }
        if (entry.pattern) {
          variantTags += "      <g:pattern>" + xmlText(entry.pattern) + "</g:pattern>\n";
        }
        if (entry.productDetail) {
          variantTags +=
            "      <g:product_detail>\n" +
            "        <g:section_name>Variant</g:section_name>\n" +
            "        <g:attribute_name>" +
            xmlText(entry.productDetail.name) +
            "</g:attribute_name>\n" +
            "        <g:attribute_value>" +
            xmlText(entry.productDetail.value) +
            "</g:attribute_value>\n" +
            "      </g:product_detail>\n";
        }

        return (
          "    <item>\n" +
          "      <g:id>" +
          xmlText(entry.id) +
          "</g:id>\n" +
          groupTag +
          "      <g:title>" +
          xmlText(entry.title) +
          "</g:title>\n" +
          "      <g:description>" +
          xmlText(entry.description) +
          "</g:description>\n" +
          "      <g:link>" +
          xmlText(entry.link) +
          "</g:link>\n" +
          mainImageXml +
          additionalImagesXml +
          "      <g:availability>" +
          entry.availability +
          "</g:availability>\n" +
          "      <g:price>" +
          priceStr +
          "</g:price>\n" +
          "      <g:brand>Y'allternative Living</g:brand>\n" +
          "      <g:identifier_exists>no</g:identifier_exists>\n" +
          "      <g:condition>new</g:condition>\n" +
          "      <g:product_type>" +
          productType +
          "</g:product_type>\n" +
          "      <g:google_product_category>" +
          googleCategory +
          "</g:google_product_category>\n" +
          variantTags +
          "      <g:shipping>\n" +
          "        <g:country>US</g:country>\n" +
          "        <g:price>" +
          shippingRateStr +
          "</g:price>\n" +
          "        <g:min_handling_time>1</g:min_handling_time>\n" +
          "        <g:max_handling_time>3</g:max_handling_time>\n" +
          "        <g:min_transit_time>2</g:min_transit_time>\n" +
          "        <g:max_transit_time>5</g:max_transit_time>\n" +
          "      </g:shipping>\n" +
          "    </item>"
        );
      });
    })
    .join("\n");

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n' +
    "  <channel>\n" +
    "    <title>Y'allternative Living Product Catalog</title>\n" +
    "    <link>" +
    DOMAIN_URL +
    "/shop.html</link>\n" +
    "    <description>Handmade small-batch salves, bath soaks, body care, and apparel from Y'allternative Living in Landrum, SC.</description>\n" +
    (itemsXml ? itemsXml + "\n" : "") +
    "  </channel>\n" +
    "</rss>\n"
  );
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    refreshOutgrownRatings,
    dropRemovedProducts,
    dropUnbackedRatings,
    freeShippingDollars,
    FREE_SHIPPING_FIGURE,
    withFreeShippingFigure,
    applyFreeShippingToCatalog,
    freeGiftConfig,
    applyFreeGiftToCatalog,
    applyFreeShippingToAnnouncement,
    isOptionCounted,
    normalizeOptionStock,
    projectClientCatalog,
    projectProductDetails,
    selectedStock,
    stockOptionKey,
    assertBundlePricesSane,
    formatMoney: formatMoney,
    mergeWorkshopsIntoUpcoming: mergeWorkshopsIntoUpcoming,
    assignEventIds: assignEventIds,
    workshopSellsOnSite: workshopSellsOnSite,
    loadJournal,
    listJournalFiles,
    SEARCH_CHIP_ICONS: SEARCH_CHIP_ICONS,
    DEFAULT_SEARCH_CHIPS: DEFAULT_SEARCH_CHIPS,
    getSearchConfig: getSearchConfig,
    renderSearchChipsHtml: renderSearchChipsHtml,
    buildSearchSynonyms: buildSearchSynonyms,
    SEARCH_SYNONYM_BANNED: SEARCH_SYNONYM_BANNED,
    /* ==== BEGIN search-enrichment merge ==== */
    SEARCH_ENRICHMENT_PATH: SEARCH_ENRICHMENT_PATH,
    readSearchEnrichment: readSearchEnrichment,
    mergeEnrichedKeywords: mergeEnrichedKeywords,
    enrichedKeywordsOnly: enrichedKeywordsOnly,
    enrichedQuerySynonyms: enrichedQuerySynonyms,
    /* ==== END search-enrichment merge ==== */
    resolveSafetyNotes: resolveSafetyNotes,
    resolveShopFilterUi: resolveShopFilterUi,
    DEFAULT_SHOP_FILTER_UI: DEFAULT_SHOP_FILTER_UI,
    readJson: readJson,
    readText: readText,
    writeFile: writeFile,
    escapeHtml: escapeHtml,
    escapeJsonForScript: escapeJsonForScript,
    jsStringLiteral: jsStringLiteral,
    jsonLdScriptBlock: jsonLdScriptBlock,
    clampRating: clampRating,
    truncateForMeta: truncateForMeta,
    pdpPageTitle: pdpPageTitle,
    schemaAvailability: schemaAvailability,
    stripXmlControlChars: stripXmlControlChars,
    validateSiteIds: validateSiteIds,
    renderTawkChatHtml: renderTawkChatHtml,
    renderFaqAnswerHtml: renderFaqAnswerHtml,
    markdownToPlainText: markdownToPlainText,
    safeLinkUrl: safeLinkUrl,
    safeUrl: safeUrl,
    slugify: slugify,
    generateUniqueId: generateUniqueId,
    assignVolumePricingIds: assignVolumePricingIds,
    assignSocialFeedIds: assignSocialFeedIds,
    assignQuizIds: assignQuizIds,
    ensureEventId: ensureEventId,
    bundlePricing: bundlePricing,
    variantPriceRange: variantPriceRange,
    stripMarkersInsideAttributes: stripMarkersInsideAttributes,
    SITE_FOOTER_COPY_DEFAULTS: SITE_FOOTER_COPY_DEFAULTS,
    resolveSiteFooterCopy: resolveSiteFooterCopy,
    CONTACT_PLACEHOLDER_DEFAULTS: CONTACT_PLACEHOLDER_DEFAULTS,
    setControlPlaceholder: setControlPlaceholder,
    setFormAction: setFormAction,
    generateRssFeed: generateRssFeed,
    generateMerchantFeed: generateMerchantFeed,
    renderPdpSizeChartHtml: renderPdpSizeChartHtml,
    generateJournalJsonLd: generateJournalJsonLd,
    generateJournalPostJsonLd: generateJournalPostJsonLd,
    generateJournalBreadcrumbJsonLd: generateJournalBreadcrumbJsonLd,
    renderJournalPostHtml: renderJournalPostHtml,
    renderJournalTagLinksHtml: renderJournalTagLinksHtml,
    renderJournalCardHtml: renderJournalCardHtml,
    headingSlug: headingSlug,
    renderPageIndexHtml: renderPageIndexHtml,
    applyPageIndex: applyPageIndex,
    linkSocialMentions: linkSocialMentions,
    renderJournalListHtml: renderJournalListHtml,
    journalCardImage: journalCardImage,
    readImageManifest: readImageManifest,
    renderJournalFeaturedCardHtml: renderJournalFeaturedCardHtml,
    journalPostUrl: journalPostUrl,
    journalPostPath: journalPostPath,
    productPagesToPrune: productPagesToPrune,
    journalPagesToPrune: journalPagesToPrune,
    formatJournalDate: formatJournalDate,
    renderMarkdown: renderMarkdown,
    JOURNAL_ID_RE: JOURNAL_ID_RE,
    renderSiteHeaderHtml: renderSiteHeaderHtml,
    generateProductJsonLd: generateProductJsonLd,
    VARIANT_DIMENSION_REGISTRY: VARIANT_DIMENSION_REGISTRY,
    resolveVariantDimension: resolveVariantDimension,
    resolveVariantOptionAttrs: resolveVariantOptionAttrs,
    variantFeedId: variantFeedId,
    generateProductBreadcrumbJsonLd: generateProductBreadcrumbJsonLd,
    renderFreshnessBadgeHtml: renderFreshnessBadgeHtml,
    renderScentProfileHtml: renderScentProfileHtml,
    renderUsageAccordionsHtml: renderUsageAccordionsHtml,
    validatePairsWith: validatePairsWith,
    validateQuizData: validateQuizData,
    buildQuizFlowHtml: buildQuizFlowHtml,
    renderSocialRowHtml: renderSocialRowHtml,
    getActiveSocialUrls: getActiveSocialUrls,
    injectSameAs: injectSameAs,
    workshopOfferAvailability: workshopOfferAvailability,
    renderRitualSectionHtml: renderRitualSectionHtml,
    renderRelatedProductsHtml: renderRelatedProductsHtml,
    renderPdpGoodToKnowHtml: renderPdpGoodToKnowHtml,
    SHOP_FILTERABLE_TAGS: SHOP_FILTERABLE_TAGS,
    renderStickyBarHtml: renderStickyBarHtml,
    renderProductPdpHtml: renderProductPdpHtml,
    applyFooterJournalGate: applyFooterJournalGate,
    applyFooterWholesaleGate: applyFooterWholesaleGate,
    SUPPORTED_LOCALES: SUPPORTED_LOCALES,
    validateLocalesAndGlossary: validateLocalesAndGlossary,
    validateDictionaryCoverage: validateDictionaryCoverage,
    cmsOwnedKeys: cmsOwnedKeys,
    isBotManagedKey: isBotManagedKey,
    CMS_DATA_FILES: CMS_DATA_FILES,
    CMS_OWNED_KEYS: CMS_OWNED_KEYS,
    isCmsDataSource: isCmsDataSource,
    isCmsOwnedKey: isCmsOwnedKey,
    IDENTICAL_BY_DESIGN: IDENTICAL_BY_DESIGN,
    decodeHtmlEntities: decodeHtmlEntities,
    collectBuiltHtml: collectBuiltHtml,
    collectShippedScripts: collectShippedScripts,
    digestEnglish: digestEnglish,
    gitHistoryIsComplete: gitHistoryIsComplete,
    formatEventMapDestination: formatEventMapDestination,
    resolveEventDetails: resolveEventDetails,
    renderEventCardBodyHtml: renderEventCardBodyHtml,
    escapeRegExp: escapeRegExp,
    locationPartPattern: locationPartPattern,
    quizParamName: quizParamName,
    PRODUCT_ID_RE: PRODUCT_ID_RE,
    validateProductId: validateProductId,
    resolveOutputPath: resolveOutputPath,
    generateGoogleMapsDirUrl: generateGoogleMapsDirUrl,
    generateAppleMapsDirUrl: generateAppleMapsDirUrl,
    loadCatalog: loadCatalog,
    CANONICAL_ALLERGENS: CANONICAL_ALLERGENS,
    loadIngredientGlossary: loadIngredientGlossary,
    slugifyIngredient: slugifyIngredient,
    INGREDIENT_CROSS_REFS: INGREDIENT_CROSS_REFS,
    annotateIngredient: annotateIngredient,
    buildClientIngredientGlossary: buildClientIngredientGlossary,
    buildIngredientDirectoryData: buildIngredientDirectoryData,
    renderIngredientsPageHtml: renderIngredientsPageHtml,
    compileProductAllergens: compileProductAllergens,
    resolveIngredientsLabel: resolveIngredientsLabel,
    normalizeLoyaltyConfig: normalizeLoyaltyConfig,
    renderShopLoyaltyCalloutHtml: renderShopLoyaltyCalloutHtml,
    renderBundleCardHtml: renderBundleCardHtml,
    renderShopBundlesHtml: renderShopBundlesHtml,
    isProductCustomBoxEligible: isProductCustomBoxEligible,
    getPdpBundleSavings: getPdpBundleSavings,
    renderPdpBundleJumpHtml: renderPdpBundleJumpHtml,
    renderPdpBundlesSectionHtml: renderPdpBundlesSectionHtml,
    renderReviewsDistributionHtml: renderReviewsDistributionHtml,
    renderReviewCardHtmlStatic: renderReviewCardHtmlStatic,
    generateReviewsPageJsonLd: generateReviewsPageJsonLd,
    productImageSrc: productImageSrc,
    productImageAlt: productImageAlt,
    logoPictureHtml: logoPictureHtml,
    replaceLogoBlocks: replaceLogoBlocks,
    renderPdpGalleryHtml: renderPdpGalleryHtml,
    RUNTIME_CONTENT_SITE_KEYS: RUNTIME_CONTENT_SITE_KEYS,
    RUNTIME_CONTENT_SECTION_KEYS: RUNTIME_CONTENT_SECTION_KEYS,
    RUNTIME_QUIZ_KEYS: RUNTIME_QUIZ_KEYS,
    projectRuntimeContent: projectRuntimeContent,
    projectRuntimeQuiz: projectRuntimeQuiz,
    SEARCH_SYNONYM_DEFAULTS: SEARCH_SYNONYM_DEFAULTS,
    emitProductsDataBundle: emitProductsDataBundle,
    emitProductsDetailsDataBundle: emitProductsDetailsDataBundle,
    emitEventsDataBundle: emitEventsDataBundle,
    emitEventsPastDataBundle: emitEventsPastDataBundle,
    emitSiteReviewsDataBundle: emitSiteReviewsDataBundle,
    emitContentDataBundle: emitContentDataBundle,
    emitQuizDataBundle: emitQuizDataBundle,
    emitJournalDataBundle: emitJournalDataBundle,
    emitSocialFeedDataBundle: emitSocialFeedDataBundle,
    emitSearchDataBundle: emitSearchDataBundle,
    isPastWorkshopEvent: isPastWorkshopEvent,
    splitEventsForClient: splitEventsForClient,
    buildSiteData: buildSiteData
  };
}

if (require.main === module) {
  buildSiteData();
}

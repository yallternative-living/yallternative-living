/**
 * @fileoverview On-site shopping cart engine and slide-out drawer backed by Stripe Checkout.
 *
 * Provides a self-contained, vanilla JavaScript cart implementation with zero runtime
 * dependencies. Handles local persistence in localStorage, cross-tab synchronization,
 * promotional code previews, volume discount pricing, gift card balances, and checkout
 * session handoff to the Cloudflare Worker at `workers/checkout.js`.
 *
 * Backward Compatibility:
 * Reads existing `data-item-*` button attributes (the legacy Snipcart attribute schema;
 * see `docs/STRIPE-MIGRATION.md`), so static HTML markup requires no modifications.
 */
/* global module, require */
(function (root) {
  "use strict";

  var utils =
    root.YL_UTILS ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var bundlePriceDollars = utils.bundlePriceFor;
  var rootRelativeImage = utils.rootAbsImage;
  var DEFAULT_VOLUME_PRICING = utils.DEFAULT_VOLUME_PRICING;
  var getVolumePricingRules = utils.getVolumePricingRules;
  var normalizeGiftCardCode = utils.normalizeGiftCardCode;
  var readJsonSafely = utils.readJsonSafely;
  var money = utils.money;
  var todayInEasternCart = utils.todayInEastern;
  var bundleMembersAvailable = utils.bundleMembersAvailable;
  var getLoyaltyConfig = utils.getLoyaltyConfig;
  var getCartProductMap = utils.getProductMap;
  var escapeHtml = utils.escapeHtml;
  var escapeAttr = utils.escapeHtml;

  var STORAGE_KEY = "yl-cart-v1";
  var CHECKOUT_URL = "/api/checkout"; // Cloudflare Worker route (workers/checkout.js)
  /* Same Worker, same-origin through the Netlify proxy. The legacy Netlify
     function path this replaced is deleted (404), so nothing on the site may
     name it any more. */
  var GIFT_CARD_BALANCE_URL = "/api/gift-card-balance";
  var GIFT_CARD_THROTTLED = "Too many attempts, try again in a minute.";
  /* The balance service is down or unreachable. Never a verdict on the card:
     a 503 used to read "Gift card code not found or exhausted." and a dropped
     connection printed the browser's own "Failed to fetch" (2026-12 audit),
     which tells someone holding a perfectly good card that it is worthless. */
  var GIFT_CARD_UNAVAILABLE =
    "Gift cards can't be checked right now. Your card is fine; try again in a moment.";
  /* The Worker's own words when a concurrent spend beat this session to the
     card. Only a fallback: it sends this text with the 409. */
  var GIFT_CARD_CONFLICT = "That gift card balance changed; please re-apply it.";
  /* Promo codes (Stripe promotion codes). The drawer asks the Worker whether
     a code works and for how much BEFORE checkout (workers/routes/promo-
     preview.js), so the total it shows is the total Stripe's page opens at.
     The same Worker attaches the code to the session; the drawer never
     decides a discount, it only previews one. */
  var PROMO_PREVIEW_URL = "/api/promo-preview";
  /* The Worker's own limit is 5 lookups a minute per client, so a cart
     edited line by line waits this long after the last change before it
     re-checks the code -- and the discount shown in between is recomputed
     locally from the code's own terms (see promoDiscountFor). */
  var PROMO_REVALIDATE_MS = 900;
  var PROMO_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
  var DEFAULT_FREE_SHIP = 40; // products.json shop.freeShippingThreshold
  var MAX_QTY = 99;
  var GIFT_CARD_ID = "yallternative-gift-card";
  /* Workshop tickets: cart lines "ticket-<workshop id>", offered by the Buy
     Tickets button on an events-page workshop card and priced by the Worker
     from the same CMS entry (workers/state/tickets.js). */
  var TICKET_ID_PREFIX = "ticket-";
  /* Marks a known-id table built without the calendar: every ticket id
     passes it (see knownItemIds). Not a string any real id can be. */
  var ANY_TICKET = "\u0000any-ticket";

  /* A line that ships nothing: the gift card (emailed) and workshop tickets.
     Neither counts toward shipping, the free-shipping or free-salve
     milestones, the dispatch countdown or the pickup toggle -- the same split
     workers/checkout.js makes with physicalSubtotalCents. */
  function shipsNothing(it) {
    if (!it) return false;
    var id = String(it.id);
    return id === GIFT_CARD_ID || id.indexOf(TICKET_ID_PREFIX) === 0;
  }
  /* Flat shipping rate below the free-shipping threshold. Mirrors
     flatShippingRateCents in workers/checkout.js -- a business constant, not
     a CMS field -- so the drawer quotes the same number Stripe charges. */
  var FLAT_SHIPPING = 10;
  /* Bumping this means the stored cart shape changed; load() migrates
     anything older (see parseStoredCart). */
  var STORAGE_VERSION = 1;

  /* ---------------- Pure cart math (unit-testable in Node) ---------------- */

  /**
   * Computes a unique compound key identifying a cart line item.
   *
   * A line's identity equals product ID plus chosen variant label (e.g. "Tank Top / M").
   * Gift cards use unique `lineId` to preserve distinct recipient emails and messages.
   * Custom boxes key on constituent product IDs (`boxProductIds`).
   *
   * @param {!Object} item The cart line item.
   * @return {string} Composite line identifier.
   */
  function lineKey(item) {
    if (item.id === GIFT_CARD_ID) {
      return item.id + "|" + (item.lineId || item.variantLabel || "");
    }
    /* Two custom boxes with different contents are different lines, so key on
       the contents. Same shape of problem as gift cards, where two cards for
       different recipients mustn't merge into a quantity of 2. */
    if (item.id === "custom-box") {
      /* ...and on the scent/blend picked for each of them: a box of Shimmer
         Oil in Seduction is not the same box in Y'all Means All. */
      var boxKey = bundleVariantKey(item.bundleVariants);
      return item.id + "|" + (item.boxProductIds || []).join(",") + (boxKey ? "|" + boxKey : "");
    }
    /* A gift set whose members carry a size/scent/blend is identified by the
       choices too: "Pride Set / tee M" and "Pride Set / tee L" are two
       different things to pick, pack and ship, so they must not merge into
       one qty-2 line (live audit C1). */
    var bundleKey = bundleVariantKey(item.bundleVariants);
    if (bundleKey) return item.id + "|" + bundleKey;
    return item.id + "|" + (item.variantLabel || "");
  }

  /* The per-member choices a gift set was added with, as a stable string.
     Key order is sorted so two carts that recorded the same choices in a
     different order still collapse onto one line. */
  function bundleVariantKey(bundleVariants) {
    var clean = normalizeBundleVariants(bundleVariants);
    if (!clean) return "";
    return Object.keys(clean)
      .sort()
      .map(function (pid) {
        return pid + "=" + clean[pid];
      })
      .join(";");
  }

  /* Only ever a flat {productId: optionLabel} map of non-empty strings.
     localStorage and the ?cart= link are both shopper-writable, so anything
     else (nested objects, numbers, prototype junk) is discarded rather than
     carried into the checkout payload. */
  function normalizeBundleVariants(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    var out = Object.create(null);
    var found = false;
    Object.keys(raw).forEach(function (pid) {
      var label = raw[pid];
      if (typeof pid !== "string" || !pid.trim()) return;
      if (typeof label !== "string" || !label.trim()) return;
      out[pid] = label;
      found = true;
    });
    if (!found) return null;
    // A plain object, not the null-prototype accumulator: this gets
    // JSON.stringify'd into the checkout body and stored in localStorage.
    var plain = {};
    Object.keys(out)
      .sort()
      .forEach(function (pid) {
        plain[pid] = out[pid];
      });
    return plain;
  }

  /* Which members of a gift set still need a choice, straight from the
     catalog. The bundle records only list productIds, so a product that
     grows an option starts being asked about here with no data migration --
     and workers/checkout.js derives the same list server-side. */
  function bundleVariantMembersFor(bundle, catalog) {
    if (!bundle || !Array.isArray(bundle.productIds)) return [];
    var cat = catalog || getCatalog() || {};
    var products = Array.isArray(cat.products) ? cat.products : [];
    var byId = new Map();
    products.forEach(function (p) {
      if (p && p.id) byId.set(p.id, p);
    });
    var members = [];
    bundle.productIds.forEach(function (id) {
      var p = byId.get(id);
      if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
        return;
      }
      members.push({ productId: id, product: p, options: p.variants.options });
    });
    return members;
  }

  /* BUILD-YOUR-OWN BOX CHOICES. A box member sold in scents, blends or sizes
     needs one picked, exactly as a gift-set member does, or fulfilment has to
     guess which Shimmer Oil goes in (2026-12 rendered audit). Only the options
     that cost the same as the member's base price are offered: the Worker
     prices a box from each member's base `price` (resolveCustomBoxCents in
     workers/checkout.js) and adds no option delta, so offering the 8 oz shea
     would hand out a $5 upgrade free, and the 1 oz frankincense would bill
     the 2 oz price. A member left with ONE such option on sale has nothing
     to choose and takes it; one with none on sale cannot go in a box. */
  function boxChoiceMembers(productIds, catalog) {
    var ids = Array.isArray(productIds) ? productIds : [];
    var cat = catalog || getCatalog() || {};
    var products = Array.isArray(cat.products) ? cat.products : [];
    var byId = new Map();
    products.forEach(function (p) {
      if (p && p.id) byId.set(p.id, p);
    });
    var seen = {};
    var members = [];
    ids.forEach(function (rawId) {
      var id = String(rawId);
      if (seen[id]) return;
      seen[id] = true;
      var p = byId.get(id);
      if (!p || !p.variants || !Array.isArray(p.variants.options) || !p.variants.options.length) {
        return;
      }
      var boxable = p.variants.options.filter(function (o) {
        return o && typeof o.label === "string" && o.label && !(Number(o.priceDelta) || 0);
      });
      members.push({
        productId: id,
        product: p,
        variantName: p.variants.name || "Option",
        options: boxable,
        open: boxable.filter(function (o) {
          return !o.soldOut;
        })
      });
    });
    return members;
  }

  /* The choices a box goes in with: each picked label checked against the
     member's boxable options still on sale, and a member with a single such
     option filled in. `missing` lists the members still needing a choice (or
     whose pick is unknown, sold out or priced differently) -- a box with any
     is refused, never sent with a guess. */
  function resolveBoxChoices(productIds, picked, catalog) {
    var clean = normalizeBundleVariants(picked) || {};
    var members = boxChoiceMembers(productIds, catalog);
    var out = {};
    var missing = [];
    members.forEach(function (m) {
      var label = clean[m.productId];
      var opt = label
        ? m.open.find(function (o) {
            return o.label === label;
          })
        : m.open.length === 1
          ? m.open[0]
          : null;
      if (!opt) {
        missing.push(m.productId);
        return;
      }
      out[m.productId] = opt.label;
    });
    return { choices: normalizeBundleVariants(out), missing: missing, members: members };
  }

  /* The bundle behind a cart line id ("bundle-pride-set" or "pride-set"). */
  function catalogBundle(id) {
    var cat = getCatalog() || {};
    var bundles = Array.isArray(cat.bundles) ? cat.bundles : [];
    var bare = String(id || "").indexOf("bundle-") === 0 ? String(id).slice(7) : String(id || "");
    for (var i = 0; i < bundles.length; i++) {
      if (bundles[i] && bundles[i].id === bare) return bundles[i];
    }
    return null;
  }

  /* A gift set is its members at a discount, so a member upgrade (e.g., the
     24 oz soak) moves the set's price. Same arithmetic as bundlesHTML() in
     main.js and resolveBundlePriceDollars() in workers/checkout.js -- the
     Worker is the one that actually charges. */
  function bundleLinePrice(bundle, bundleVariants, catalog) {
    if (!bundle || !Array.isArray(bundle.productIds)) return 0;
    var cat = catalog || getCatalog() || {};
    var products = Array.isArray(cat.products) ? cat.products : [];
    var byId = new Map();
    products.forEach(function (p) {
      if (p && p.id) byId.set(p.id, p);
    });
    var chosen = normalizeBundleVariants(bundleVariants) || {};
    var baseSum = 0;
    var deltaSum = 0;
    for (var i = 0; i < bundle.productIds.length; i++) {
      var p = byId.get(bundle.productIds[i]);
      if (!p) return 0;
      baseSum += p.originalPrice || p.price || 0;
      var label = chosen[bundle.productIds[i]];
      if (label && p.variants && Array.isArray(p.variants.options)) {
        var opt = p.variants.options.find(function (o) {
          return o && o.label === label;
        });
        if (opt && typeof opt.priceDelta === "number") deltaSum += opt.priceDelta;
      }
    }
    return bundlePriceDollars(bundle, baseSum, deltaSum);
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
   the customer is not billed. */
  /* Gift-card amount bounds, the same numbers gift-card.js clamps to and
     workers/checkout.js enforces (GIFT_CARD_MIN / GIFT_CARD_MAX). */
  var GIFT_CARD_MIN_DOLLARS = 10;
  var GIFT_CARD_MAX_DOLLARS = 500;

  // Parse Snipcart-style custom-field options ("M[+0.00]|L[+2.00]") and return
  // the price delta for a chosen label. Keeps the cart reading the exact same
  // attribute the buttons already emit.
  function deltaForLabel(optionsStr, label) {
    if (!optionsStr || !label) return 0;
    var parts = optionsStr.split("|");
    for (var i = 0; i < parts.length; i++) {
      var m = parts[i].match(/^(.*)\[([+-])([0-9.]+)\]$/);
      if (m && m[1] === label) {
        var val = parseFloat(m[3]) || 0;
        return m[2] === "-" ? -val : val;
      }
    }
    return 0;
  }

  // cap: an optional per-product ceiling (from data-item-max-quantity, a
  // real stock count -- see main.js's addToCartHTML()), always additionally
  // bounded by the cart's own hard MAX_QTY.
  function clampQty(n, cap) {
    var q = parseInt(n, 10);
    if (isNaN(q) || q < 1) return 1;
    var ceiling = cap && cap > 0 ? Math.min(cap, MAX_QTY) : MAX_QTY;
    if (q > ceiling) return ceiling;
    return q;
  }

  /* Product pages carry a quantity stepper that writes data-item-quantity on
     the Add to Cart button; everywhere else the attribute is absent and the
     button adds one. This only decides the STARTING quantity for a brand
     new line (a tampered/huge value is still capped at MAX_QTY here) --
     addToList()/clampQty() re-clamp again, against the product's own
     maxQty, when the line is actually merged into the cart, so a tampered
     attribute can never exceed either ceiling. Kept a plain function
     (not routed through clampQty) because the two have different floors:
     an absent or 1-or-less attribute means "just one," not "clamp to 1." */
  function startQtyFromAttr(rawQty) {
    var parsedQty = parseInt(rawQty, 10);
    return !isNaN(parsedQty) && parsedQty > 1 ? Math.min(parsedQty, MAX_QTY) : 1;
  }

  function getCatalog() {
    if (typeof root !== "undefined" && root && root.YL_PRODUCTS) return root.YL_PRODUCTS;
    if (typeof window !== "undefined" && window && window.YL_PRODUCTS) return window.YL_PRODUCTS;
    var g = typeof globalThis !== "undefined" ? globalThis : null;
    if (g && g.window && g.window.YL_PRODUCTS) return g.window.YL_PRODUCTS;
    if (g && g.YL_PRODUCTS) return g.YL_PRODUCTS;
    return null;
  }

  function getItemCategory(item) {
    if (!item || !item.id) return "";
    var cat = "";
    var catalog = getCatalog();
    if (catalog && Array.isArray(catalog.products)) {
      var found = catalog.products.find(function (p) {
        return p && p.id === item.id;
      });
      if (found && found.category) cat = found.category;
    }
    if (!cat && item.category) {
      cat = item.category;
    }
    if (!cat && (item.id === "frankincense-salve" || item.id === "sleep-salve")) {
      cat = "salves";
    }
    return cat;
  }

  function itemMatchesRule(item, rule) {
    if (!item || !item.id || !rule || rule.enabled === false) return false;
    var cat = getItemCategory(item);
    if (cat !== rule.category) return false;

    if (rule.qualifyingVariant) {
      var normQ = String(rule.qualifyingVariant).trim().toLowerCase().replace(/\s+/g, "");
      var v = item.variantLabel || item.variant;
      if (v) {
        var normV = String(v).trim().toLowerCase().replace(/\s+/g, "");
        return normV === normQ;
      }
      var id = String(item.id);
      if (id === "miracle-balm") return false;
      if (id === "sleep-salve") return true;

      var catalog = getCatalog();
      var entry = null;
      if (catalog && Array.isArray(catalog.products)) {
        entry = catalog.products.find(function (p) {
          return p && p.id === item.id;
        });
      }
      if (entry) {
        if (
          entry.variants &&
          Array.isArray(entry.variants.options) &&
          entry.variants.options.length > 0
        ) {
          return false;
        }
        var text = (
          String(entry.name || "") +
          " " +
          String(entry.blurb || "") +
          " " +
          String(entry.description || "")
        )
          .toLowerCase()
          .replace(/\s+/g, "");
        return text.indexOf(normQ) !== -1;
      }
      return false;
    }
    return true;
  }

  function ruleQualifyingCount(rule, items) {
    if (!Array.isArray(items) || !rule) return 0;
    return items.reduce(function (sum, it) {
      return sum + (itemMatchesRule(it, rule) ? Number(it.qty) || 1 : 0);
    }, 0);
  }

  function isQualifying2ozSalve(item) {
    var rules = getVolumePricingRules();
    var salveRule =
      rules.find(function (r) {
        return r.category === "salves";
      }) || DEFAULT_VOLUME_PRICING[0];
    return itemMatchesRule(item, salveRule);
  }

  function qualifying2ozSalveCount(items) {
    var rules = getVolumePricingRules();
    var salveRule =
      rules.find(function (r) {
        return r.category === "salves";
      }) || DEFAULT_VOLUME_PRICING[0];
    return ruleQualifyingCount(salveRule, items);
  }

  function getActiveRuleForItem(item, items) {
    var rules = getVolumePricingRules();
    var matchedRule = null;
    var lowestPrice = null;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (itemMatchesRule(item, r)) {
        var count = Array.isArray(items)
          ? ruleQualifyingCount(r, items)
          : item && item.qty
            ? item.qty
            : 1;
        var minQ = typeof r.minQuantity === "number" ? r.minQuantity : 2;
        if (count >= minQ) {
          var price = Number(r.unitPrice);
          if (lowestPrice === null || price < lowestPrice) {
            lowestPrice = price;
            matchedRule = r;
          }
        }
      }
    }
    return matchedRule;
  }

  /**
   * Calculates the effective unit price for an item, factoring in variant deltas
   * and any active volume pricing tiers.
   *
   * @param {!Object} item The item to evaluate.
   * @param {!Array<!Object>} items The full array of items currently in the cart.
   * @return {number} Unit price in dollars rounded to two decimal places.
   */
  function unitPrice(item, items) {
    var base =
      Math.round(Math.max(0, (Number(item.price) || 0) + (Number(item.variantDelta) || 0)) * 100) /
      100;
    var activeRule = getActiveRuleForItem(item, items);
    if (activeRule && typeof activeRule.unitPrice === "number") {
      return Math.min(base, activeRule.unitPrice);
    }
    return base;
  }

  /**
   * Calculates the subtotal in dollars across all cart items.
   *
   * @param {!Array<!Object>} items Array of cart line items.
   * @return {number} Subtotal in dollars rounded to two decimal places.
   */
  function subtotal(items) {
    var raw = (items || []).reduce(function (sum, it) {
      return sum + unitPrice(it, items) * it.qty;
    }, 0);
    return Math.round(raw * 100) / 100;
  }

  /**
   * Returns the aggregate count of all physical items in the cart.
   *
   * @param {!Array<!Object>} items Array of cart line items.
   * @return {number} Total unit count across all lines.
   */
  function totalCount(items) {
    return (items || []).reduce(function (n, it) {
      return n + it.qty;
    }, 0);
  }

  /* Stock is counted per PRODUCT; a line is a product AND a size or scent.
     Capping each line on its own let a shopper put 4 of the 4 oz and 4 of
     the 8 oz in the cart for a butter with 4 on the shelf: the drawer quoted
     8, the Worker (which allocates per product across the whole cart) sold
     4, and the total at Stripe was not the one in the drawer (2026-12 audit).
     `roomFor` is what THIS line may hold once the product's other lines are
     counted: null for no cap, and 0 means the shelf is already spoken for.
     A gift card's cap of 1 is per recipient, not per shelf, and a custom
     box is keyed on its contents, so neither is shared across lines. */
  function sharesStockAcrossLines(item) {
    return !!item && item.id !== GIFT_CARD_ID && item.id !== "custom-box";
  }

  /* SIZES COUNTED SEPARATELY. When every option of a product carries its own
     `stock`, each size is its own shelf: the tee's L and 1X no longer share
     one number. The rule is workers/state/stock-units.js's (read its header)
     and scripts/stock-units.test.js holds this copy to it. Such a line gets
     a `stockKey` naming its size and takes the size's count as its cap, so
     two sizes of one tee stop sharing a cap while two lines of the SAME size
     (there are none today, but a key is cheaper than a promise) still do. A
     line with no stockKey shares by product id, exactly as before. */
  function stockOptionKey(label) {
    return String(label === null || label === undefined ? "" : label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function optionCounted(product) {
    var options = product && product.variants && product.variants.options;
    if (!Array.isArray(options) || !options.length) return false;
    var seen = {};
    for (var i = 0; i < options.length; i++) {
      var o = options[i];
      if (!o || typeof o.label !== "string") return false;
      var key = stockOptionKey(o.label);
      if (!key || seen[key]) return false;
      seen[key] = true;
      if (typeof o.stock !== "number" || !isFinite(o.stock)) return false;
    }
    return true;
  }

  function catalogEntry(id) {
    var data = getCatalog();
    var list = data && Array.isArray(data.products) ? data.products : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  /* Points a line at the size it draws from: sets `stockKey` and replaces
     `maxQty` with that size's own count. Leaves every other line (a product
     counted as a whole, a gift set, a gift card, a box) exactly as it came. */
  function applyOptionStock(item, product) {
    if (!sharesStockAcrossLines(item)) return item;
    var p = product || catalogEntry(item.id);
    if (!optionCounted(p)) {
      if (item.stockKey) delete item.stockKey;
      return item;
    }
    var wanted = stockOptionKey(item.variantLabel);
    var opt = null;
    for (var i = 0; i < p.variants.options.length; i++) {
      if (stockOptionKey(p.variants.options[i].label) === wanted) opt = p.variants.options[i];
    }
    if (!opt) {
      if (item.stockKey) delete item.stockKey;
      return item;
    }
    item.stockKey = item.id + "::" + wanted;
    /* 0 is a count, not "untracked": a size whose shelf is empty takes no
       more (roomFor reads a stockKey'd 0 as no room), the same refusal a
       sold-out size gets. It used to become null -- no cap at all. */
    item.maxQty = opt.stock > 0 ? Math.floor(opt.stock) : 0;
    return item;
  }

  function stockKeyOf(item) {
    return (item && item.stockKey) || (item && item.id);
  }

  /* GIFT SETS AND BOXES draw on their members' shelves: one unit of each
     member per set, from the size the set names or, failing that, the size
     the member's own page pre-selects -- workers/checkout.js allocateStock
     and stock-units.js unitFor, mirrored. They used to carry no cap at all,
     so the drawer quoted 13 sets of a kit whose shea butter had 4 on the
     shelf while the Worker quietly sold 4 (2026-12 audit). Returns
     [{key, stock, per}] for a set or box line, null for any other line. */
  function compositeMembers(item) {
    if (!item || item.id === GIFT_CARD_ID) return null;
    var ids = null;
    if (item.id === "custom-box") {
      ids = Array.isArray(item.boxProductIds) ? item.boxProductIds : [];
    } else if (!catalogEntry(item.id)) {
      var bundle = catalogBundle(item.id);
      if (bundle && Array.isArray(bundle.productIds)) ids = bundle.productIds;
    }
    if (!ids) return null;
    var picked =
      item.bundleVariants && typeof item.bundleVariants === "object" ? item.bundleVariants : {};
    var byKey = {};
    var out = [];
    ids.forEach(function (rawId) {
      var p = catalogEntry(String(rawId));
      if (!p) return;
      var key = null;
      var stock = null;
      if (optionCounted(p)) {
        var opts = p.variants.options;
        var want = stockOptionKey(picked[p.id]);
        var opt = null;
        for (var i = 0; i < opts.length; i++) {
          if (want && stockOptionKey(opts[i].label) === want) opt = opts[i];
        }
        if (!opt) {
          var open = opts.filter(function (o) {
            return !o.soldOut;
          });
          var flat = function (o) {
            return !o.priceDelta;
          };
          opt = open.filter(flat)[0] || open[0] || opts.filter(flat)[0] || opts[0];
        }
        key = p.id + "::" + stockOptionKey(opt.label);
        stock = Math.max(0, Math.floor(opt.stock));
      } else if (typeof p.stock === "number" && isFinite(p.stock)) {
        key = p.id;
        stock = Math.max(0, Math.floor(p.stock));
      }
      if (key === null) return;
      if (byKey[key]) {
        byKey[key].per += 1;
      } else {
        byKey[key] = { key: key, stock: stock, per: 1 };
        out.push(byKey[key]);
      }
    });
    return out;
  }

  /* Units of shelf `shelf` the lines of `list` hold, leaving out line `skip`. */
  function unitsOnShelf(list, shelf, skip) {
    var units = 0;
    for (var i = 0; i < list.length; i++) {
      var line = list[i];
      if (!line || lineKey(line) === skip) continue;
      var qty = parseInt(line.qty, 10) || 0;
      var members = compositeMembers(line);
      if (members) {
        for (var m = 0; m < members.length; m++) {
          if (members[m].key === shelf) units += qty * members[m].per;
        }
      } else if (sharesStockAcrossLines(line) && stockKeyOf(line) === shelf) {
        units += qty;
      }
    }
    return units;
  }

  function roomFor(list, item, cap) {
    var key = lineKey(item);
    var members = compositeMembers(item);
    if (members) {
      var room = null;
      for (var m = 0; m < members.length; m++) {
        var left = members[m].stock - unitsOnShelf(list, members[m].key, key);
        var sets = Math.max(0, Math.floor(left / members[m].per));
        room = room === null ? sets : Math.min(room, sets);
      }
      return room;
    }
    // A size counted on its own whose count is 0 has no room at all.
    if (item && item.stockKey && cap === 0) return 0;
    if (!(cap > 0)) return null;
    if (!sharesStockAcrossLines(item)) return cap;
    return Math.max(0, cap - unitsOnShelf(list, stockKeyOf(item), key));
  }

  /**
   * Merges a new item into an items array, combining quantities if the line key matches.
   *
   * @param {!Array<!Object>} items Current cart items list.
   * @param {!Object} item The item to add.
   * @return {!Array<!Object>} New items array containing the merged item.
   */
  function addToList(items, item) {
    var list = items.slice();
    applyOptionStock(item);
    var key = lineKey(item);
    var found = null;
    for (var i = 0; i < list.length; i++) {
      if (lineKey(list[i]) === key) {
        found = list[i];
        break;
      }
    }
    var room = roomFor(
      list,
      item,
      item.maxQty || item.maxQty === 0 ? item.maxQty : found && found.maxQty
    );
    if (found) {
      // room 0: the product's other lines already hold every unit, so this
      // line keeps what it has rather than growing.
      if (room !== 0) found.qty = clampQty(found.qty + item.qty, room);
      // A later add can supply a fresher maxQty (e.g. stock was updated
      // between page loads); keep whichever is present.
      if (item.maxQty || item.maxQty === 0) found.maxQty = item.maxQty;
      if (item.stockKey) found.stockKey = item.stockKey;
    } else if (room !== 0) {
      item.qty = clampQty(item.qty, room);
      list.push(item);
    }
    return list;
  }

  // The exact payload shape workers/checkout.js validates. Gift-card lines
  // additionally carry recipient/sender/message so the Worker can attach
  // them to the Stripe session as metadata -- never as anything that
  // affects price (price for gift cards is derived server-side from the
  // The exact payload shape workers/checkout.js validates. Gift-card lines
  // additionally carry recipient/sender/message so the Worker can attach
  // them to the Stripe session as metadata -- never as anything that
  // affects price (price for gift cards is derived server-side from the
  // "Preset $NN" variant label alone, see workers/checkout.js).
  /* The nine codes assets/js/translator.js ships. Kept as a literal list
     rather than read off the translator: cart.js has to work on a page where
     translator.js failed to load, and an unvalidated string here would end up
     in an outbound Stripe parameter. These are SITE codes, not Stripe's own
     spelling of them -- workers/checkout.js maps es to es-419 and pt to
     pt-BR on the way out, because a cached copy of this file can outlive any
     mapping written here. */
  var CHECKOUT_LOCALES = ["en", "es"];

  /* Render a dictionary key through the translator, with the English as the
     fallback when the engine is not on the page (the Node harness, or a page
     where translator.js failed to load). Same shape as the milestone copy
     used already; extracted because the audit found seven more strings that
     were concatenated in English and unreachable by both the matcher and
     t(). A key the engine cannot resolve comes back as the key itself, which
     is refused here -- the English is always better than "tpl.something". */
  function tr(key, vars, fallbackEn) {
    var t = typeof window !== "undefined" ? window.YL_T : null;
    if (typeof t !== "function") return fallbackEn;
    var out;
    try {
      out = t(key, vars || {});
    } catch (e) {
      return fallbackEn;
    }
    return typeof out === "string" && out && out !== key ? out : fallbackEn;
  }

  /* What language the shopper is reading the shop in, so Stripe Checkout does
     not drop them back into English halfway through the funnel. Prefers the
     translator's live value (which honours a ?lang= link for the current page)
     and falls back to the same localStorage key translator.js writes. Anything
     unrecognised, or storage that throws, yields "en". */
  function checkoutLocale() {
    var raw = null;
    try {
      if (root.YL_TRANSLATOR && typeof root.YL_TRANSLATOR.getCurrentLanguage === "function") {
        raw = root.YL_TRANSLATOR.getCurrentLanguage();
      }
    } catch (e) {
      raw = null;
    }
    if (!raw) {
      try {
        raw = root.localStorage ? root.localStorage.getItem("yl-lang") : null;
      } catch (e) {
        raw = null;
      }
    }
    if (typeof raw !== "string") return "en";
    var code = raw.trim().toLowerCase();
    return CHECKOUT_LOCALES.indexOf(code) !== -1 ? code : "en";
  }

  var MAX_GIFT_CARDS = 5;

  function toCheckoutPayload(
    items,
    pickupMarket,
    giftCardCodes,
    isGiftOrder,
    giftMessage,
    discountCode
  ) {
    var payload = {
      items: (items || []).map(function (it) {
        var o = { id: it.id, qty: it.qty };
        if (it.variantLabel) o.variant = it.variantLabel;
        if (it.id === "custom-box" && Array.isArray(it.boxProductIds)) {
          o.boxProductIds = it.boxProductIds.slice();
        }
        var bundleChoices = normalizeBundleVariants(it.bundleVariants);
        if (bundleChoices) o.bundleVariants = bundleChoices;
        if (it.id === GIFT_CARD_ID) {
          if (it.giftRecipientEmail) o.giftRecipientEmail = it.giftRecipientEmail;
          if (it.giftSenderName) o.giftSenderName = it.giftSenderName;
          if (it.giftMessage) o.giftMessage = it.giftMessage;
        }
        return o;
      }),
      locale: checkoutLocale()
    };
    if (pickupMarket) {
      payload.pickupMarket = pickupMarket;
      payload.pickup_market = pickupMarket;
    }
    var rawCards = Array.isArray(giftCardCodes)
      ? giftCardCodes
      : giftCardCodes && typeof giftCardCodes === "string"
        ? [giftCardCodes]
        : [];
    var cleanCards = [];
    for (var ci = 0; ci < rawCards.length && cleanCards.length < MAX_GIFT_CARDS; ci++) {
      var rawC = rawCards[ci];
      if (typeof rawC !== "string") continue;
      var cleanC = rawC.trim().toUpperCase();
      if (cleanC && cleanCards.indexOf(cleanC) === -1) cleanCards.push(cleanC);
    }
    if (cleanCards.length) {
      payload.giftCardCodes = cleanCards;
      payload.gift_card_codes = cleanCards;
      payload.giftCardCode = cleanCards[0];
      payload.gift_card_code = cleanCards[0];
    }
    var cleanPromo = normalizePromoCode(discountCode);
    var cartHoldsGiftCard = payload.items.some(function (o) {
      return o && o.id === GIFT_CARD_ID;
    });
    if (cleanPromo && !cartHoldsGiftCard) {
      payload.discountCode = cleanPromo;
      payload.discount_code = cleanPromo;
    }
    if (isGiftOrder) {
      payload.isGiftOrder = true;
      payload.is_gift_order = true;
      if (giftMessage) {
        var cleanMsg = String(giftMessage).slice(0, 500);
        payload.giftMessage = cleanMsg;
        payload.gift_message = cleanMsg;
      }
    }
    return payload;
  }

  /* The Stripe sessions this browser was sent to in the last half hour. A
     gift card's money is held by the session it was applied to until that
     session is paid or expires, so a shopper who presses Back from Stripe
     and checks out again needs the Worker to let the first one go. It only
     does that for a caller who can name the session, which is what this
     list is for: knowing the card's code is not enough. */
  var CHECKOUT_SESSIONS_KEY = "yl-checkout-sessions";
  var CHECKOUT_SESSION_TTL_MS = 35 * 60 * 1000;
  function recentCheckoutSessions(now) {
    var at = typeof now === "number" ? now : Date.now();
    try {
      var list = JSON.parse(root.localStorage.getItem(CHECKOUT_SESSIONS_KEY) || "[]");
      if (!Array.isArray(list)) return [];
      return list
        .filter(function (e) {
          return (
            e &&
            typeof e.id === "string" &&
            /^(cs|pi)_[A-Za-z0-9_]{6,255}$/.test(e.id) &&
            typeof e.at === "number" &&
            at - e.at < CHECKOUT_SESSION_TTL_MS
          );
        })
        .slice(-3);
    } catch {
      return [];
    }
  }
  function rememberCheckoutSession(data) {
    /* The embedded answer carries the id; the hosted one is { url } and the
       id is in Stripe's URL (.../c/pay/cs_live_...). Express Checkout returns
       { paymentIntentId }. */
    var id = data && (data.sessionId || data.paymentIntentId || data.id);
    if (typeof id !== "string") {
      var m = /(cs_(?:test|live)_[A-Za-z0-9]+)/.exec((data && data.url) || "");
      id = m ? m[1] : "";
    }
    if (!/^(cs|pi)_[A-Za-z0-9_]{6,255}$/.test(id)) return;
    try {
      var list = recentCheckoutSessions().filter(function (e) {
        return e.id !== id;
      });
      list.push({ id: id, at: Date.now() });
      root.localStorage.setItem(CHECKOUT_SESSIONS_KEY, JSON.stringify(list.slice(-3)));
    } catch {
      /* private mode: the second checkout is refused, as it always was */
    }
  }

  /* assets/js/dispatch.js, shared with the product cards. */
  var dispatch =
    root.YL_DISPATCH ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./dispatch.js")
      : {});
  var calculateDispatchStatus = dispatch.status;

  /* Gift cards are issued as YALL-XXXX-XXXX-XXXX: twelve characters over an
     A-Z2-9 alphabet with the ambiguous letters removed. Shoppers type them in
     lowercase, paste them with the dashes stripped by their mail client, or
     copy them out of a PDF with a stray space in the middle -- every one of
     those is the same card, and sending them through unnormalised turns a
     valid card into a 404 the shopper cannot explain.

     Fold to one canonical form before the lookup, and display that form so
     the code on screen matches the code on the card. A code of any other
     length keeps its single dash rather than being regrouped into fours: the
     legacy 8-character cards (YALL-XXXXXXXX) are still live and still spend,
     so inventing dash positions for them would break a real code. */
  /* Query live remaining balance of a stored-value gift card.

     POSTed, not GETed: a code in the query string ends up in browser history,
     the Referer header, any CDN/proxy access log and the service worker's
     cache key. The Worker takes {code} as a JSON body and answers
     Cache-Control: no-store; sw.js additionally refuses to touch /api/ at all
     (see its fetch handler). */
  /* Shared fetch-with-timeout + safe JSON helper (assets/js/storefront-utils.js). */
  var fetchJsonHelper =
    root.YL_FETCH_JSON ||
    (utils && utils.YL_FETCH_JSON) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js").YL_FETCH_JSON
      : null);

  /* Structured Worker error-code lookup (same fallback rule as promoCopy).
     Maps known errorCode -> cart.err_<code> / tpl.err_<code>; unknown codes
     fall back to the server's English `error` string. */
  function serverErrorCopy(code, params, fallback) {
    if (!code || !/^[a-z0-9_]+$/.test(code)) return fallback;
    return tr((params ? "tpl.err_" : "cart.err_") + code, params || null, fallback);
  }

  function checkGiftCardBalance(code) {
    var clean = normalizeGiftCardCode(code);
    if (!clean) {
      return Promise.reject(
        new Error(tr("cart.giftCardEnterCode", null, "Please enter a gift card code."))
      );
    }
    var req =
      fetchJsonHelper && typeof fetchJsonHelper.fetchWithTimeoutJson === "function"
        ? fetchJsonHelper.fetchWithTimeoutJson(GIFT_CARD_BALANCE_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ code: clean })
          })
        : fetch(GIFT_CARD_BALANCE_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ code: clean })
          }).then(function (res) {
            return readJsonSafely(res).then(function (data) {
              return {
                res: res,
                ok: !!res.ok,
                status: res.status,
                data: data,
                isJson: data !== null
              };
            });
          });
    return req.then(
      function (result) {
        var res = result.res;
        var data = result.data;
        if (!result.ok) {
          /* 429 is the endpoint's rate limiter, not a verdict on the code.
             Repeating "not found" here would send the shopper hunting for a
             second card they do not have, and hammering a throttle that only
             clears with silence. */
          if (result.status === 429) {
            throw new Error(tr("cart.giftCardThrottled", null, GIFT_CARD_THROTTLED));
          }
          /* Only a 4xx is the service's verdict on the code. */
          if (result.status >= 500 || !res) {
            throw new Error(tr("cart.giftCardDown", null, GIFT_CARD_UNAVAILABLE));
          }
          throw new Error(
            serverErrorCopy(
              data && data.errorCode,
              data && data.errorParams,
              (data && data.error) ||
                tr("cart.giftCardNotFoundShort", null, "Gift card code not found or exhausted.")
            )
          );
        }
        /* A 2xx that is not the balance JSON is a proxy or error page
           standing in for the service, not an answer about the card. */
        if (!result.isJson || !data || typeof data !== "object") {
          throw new Error(tr("cart.giftCardDown", null, GIFT_CARD_UNAVAILABLE));
        }
        /* Display the canonical form even if the endpoint echoes a bare one. */
        data.code = normalizeGiftCardCode(data.code) || clean;
        return data;
      },
      function () {
        /* fetch itself rejected: offline, DNS, a dropped connection, or timeout. */
        throw new Error(tr("cart.giftCardDown", null, GIFT_CARD_UNAVAILABLE));
      }
    );
  }

  /* Alt-Points redemption is switched off end to end. The old redeem-points
     endpoint is gone (it is deleted and mints nothing), so there is no
     voucher to hand back and nothing left to call: the whole helper went with
     it. All that survives is the redeemLoyaltyPoints stub on the public
     surface, so a cached page or an old inline handler gets a clean rejection
     instead of a TypeError. The wallet helpers below stay for the same
     reason. */
  var REDEEM_UNAVAILABLE = "Alt-Points redemption is not available yet.";

  /* Generate a shareable link that encodes the current cart state. */
  function generateShareCartUrl(items) {
    if (!items || !items.length) return "";
    var compact = items
      .map(function (it) {
        var parts = [it.id, it.qty];
        /* Gift-set choices ride in the third field behind a "~" marker, as
           "~productId=Label|productId=Label". Each half is percent-encoded so
           a label containing a separator (or the marker itself) survives the
           round trip -- parseSharedCartParam decodes and then re-validates
           every pair against the catalog. */
        var bundleChoices = normalizeBundleVariants(it.bundleVariants);
        // A box names everything in it, picked scent or not.
        if (bundleChoices || it.boxProductIds) {
          parts.push(
            "~" +
              (it.boxProductIds || Object.keys(bundleChoices))
                .map(function (pid) {
                  var label = (bundleChoices && bundleChoices[pid]) || "";
                  return encodeURIComponent(pid) + "=" + encodeURIComponent(label);
                })
                .join("|")
          );
        } else if (it.variantLabel) {
          parts.push(it.variantLabel);
        }
        return parts.join(":");
      })
      .join(",");
    var origin = typeof window !== "undefined" && window.location ? window.location.origin : "";
    return (origin ? origin : "") + "/shop.html?cart=" + encodeURIComponent(compact);
  }

  /* The ?cart= parser is in assets/js/shop-tools.js: a share link always
     opens /shop.html (generateShareCartUrl), the one page that loads it.
     Null on any other page. */
  function parseSharedCartParam(cartStr, catalog) {
    var make = root.YL_SHARED_CART;
    if (!make && typeof module !== "undefined" && module.exports && typeof require === "function") {
      make = require("./shop-tools.js").sharedCart;
    }
    if (typeof make !== "function") return null;
    return make({
      GIFT_CARD_ID: GIFT_CARD_ID,
      normalizeBundleVariants: normalizeBundleVariants,
      bundleVariantMembersFor: bundleVariantMembersFor,
      bundleLinePrice: bundleLinePrice,
      clampQty: clampQty,
      isUnavailableProduct: isUnavailableProduct,
      resolveBoxChoices: resolveBoxChoices
    })(cartStr, catalog || getCatalog() || {});
  }

  var LOYALTY_STORAGE_KEY = "yl_loyalty_points";

  /* Reading the global throws where storage is blocked; both callers catch. */
  function pointsStorage() {
    if (typeof localStorage !== "undefined") return localStorage;
    return (root && root.localStorage) || null;
  }

  function getWalletPoints() {
    try {
      var storage = pointsStorage();
      if (!storage) return 0;
      var raw = storage.getItem(LOYALTY_STORAGE_KEY);
      if (raw === null || raw === undefined) return 0;
      var pts = parseInt(raw, 10);
      return isNaN(pts) || pts < 0 ? 0 : pts;
    } catch {
      return 0;
    }
  }

  function setWalletPoints(pts) {
    var n = parseInt(pts, 10);
    var clean = isNaN(n) || n < 0 ? 0 : n;
    try {
      var storage = pointsStorage();
      if (storage) {
        storage.setItem(LOYALTY_STORAGE_KEY, String(clean));
      }
    } catch {
      /* storage unavailable */
    }
    return clean;
  }

  /* products.json's `shop` block. `root` is the window in a browser; the
     second look is for the Node tests, whose window arrives later. */
  function shopConfig() {
    return (
      (root.YL_PRODUCTS && root.YL_PRODUCTS.shop) ||
      (typeof window !== "undefined" && window.YL_PRODUCTS && window.YL_PRODUCTS.shop) ||
      {}
    );
  }

  /* Free-shipping threshold in dollars, from products.json
     shop.freeShippingThreshold. Returns 0 when the owner has switched the
     promise off in the CMS ("Set to 0 to disable", admin/config.yml) -- the
     announcement bar in main.js and the Worker's shipping line
     (workers/checkout.js resolveFreeShippingThresholdCents) read that same 0
     the same way, so a disabled promise disappears everywhere instead of only
     from the banner. Only a missing/non-numeric value falls back to the
     default. */
  function freeShipThreshold() {
    var shop = shopConfig();
    var raw = shop.freeShippingThreshold;
    if (raw === null || raw === undefined || raw === "") return DEFAULT_FREE_SHIP;
    var dollars = Number(raw);
    if (!isFinite(dollars)) return DEFAULT_FREE_SHIP;
    return dollars > 0 ? dollars : 0;
  }

  /* Multi-tier shipping and reward milestones from products.json
     shop.shippingMilestones. Fall back to single-tier free shipping threshold
     if missing or invalid. */
  function getShippingMilestones() {
    var shop = shopConfig();
    var raw = shop.shippingMilestones;
    if (Array.isArray(raw) && raw.length > 0) {
      var valid = [];
      for (var i = 0; i < raw.length; i++) {
        var item = raw[i];
        if (item && typeof item === "object") {
          var t = Number(item.threshold);
          if (isFinite(t) && t > 0) {
            valid.push({
              threshold: t,
              reward: String(item.reward || "Reward").trim(),
              icon: String(item.icon || "truck").trim()
            });
          }
        }
      }
      if (valid.length > 0) {
        valid.sort(function (a, b) {
          return a.threshold - b.threshold;
        });
        return valid;
      }
    }
    var defThreshold = freeShipThreshold();
    return [{ threshold: defThreshold, reward: "Free Tracked Shipping", icon: "truck" }];
  }

  /* The free pocket salve. workers/checkout.js adds it to the order as a $0
     line once the PHYSICAL subtotal reaches the gift milestone
     (resolveFreeGiftThresholdCents: the first milestone, in CMS order, whose
     icon is "gift" or whose reward names a salve or a gift; $60 when there
     is none) -- on pick-up orders too. The drawer only ever mentioned it in
     the meter's sentence, so the one free thing in the order was the one
     thing missing from its list of lines. Same rule here, in cents like the
     Worker, so the line can be shown the moment it is earned. Returns
     {name, threshold} or null. */
  var DEFAULT_FREE_GIFT_THRESHOLD = 60;
  var DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";
  function freeGiftFor(physSub) {
    var shop = shopConfig();
    var raw = Array.isArray(shop.shippingMilestones) ? shop.shippingMilestones : [];
    var threshold = DEFAULT_FREE_GIFT_THRESHOLD;
    var name = DEFAULT_FREE_GIFT_NAME;
    for (var i = 0; i < raw.length; i++) {
      var m = raw[i];
      if (!m) continue;
      var reward = String(m.reward || "").trim();
      var dollars = Number(m.threshold);
      if ((m.icon === "gift" || /salve|gift/i.test(reward)) && isFinite(dollars) && dollars > 0) {
        threshold = dollars;
        if (reward) name = reward.toLowerCase().indexOf("free ") === 0 ? reward : "Free " + reward;
        break;
      }
    }
    var subCents = Math.round((Number(physSub) || 0) * 100);
    return subCents >= Math.round(threshold * 100) ? { name: name, threshold: threshold } : null;
  }

  function calculateMilestoneStatus(physSub, milestones, isPickup) {
    var list =
      Array.isArray(milestones) && milestones.length > 0 ? milestones : getShippingMilestones();
    var maxThreshold = list.length > 0 ? list[list.length - 1].threshold : 0;

    if (isPickup) {
      return {
        message: tr("cart.pickupSelected", null, "Local Market Pick-up Selected ($0 Shipping)"),
        progressPercent: 100,
        nextMilestone: null,
        remaining: 0,
        isAllUnlocked: true,
        milestones: list,
        maxThreshold: maxThreshold
      };
    }

    if (maxThreshold <= 0) {
      return {
        message: "",
        progressPercent: 0,
        nextMilestone: null,
        remaining: 0,
        isAllUnlocked: false,
        milestones: list,
        maxThreshold: 0
      };
    }

    var currentSub = Math.max(0, Number(physSub) || 0);
    var nextMilestone = null;
    var nextIndex = -1;

    for (var i = 0; i < list.length; i++) {
      if (currentSub < list[i].threshold) {
        nextMilestone = list[i];
        nextIndex = i;
        break;
      }
    }

    var pct = Math.min(100, Math.round((currentSub / maxThreshold) * 100));

    if (!nextMilestone) {
      /* The reward names come from products.json shop.shippingMilestones (the
         same list the pins and the countdown copy read, and the same list the
         Worker adds the $0 gift line item from). Hardcoding the top reward
         here meant renaming it in the CMS changed every string in the drawer
         except this one, so the celebration promised a gift the order no
         longer came with. */
      var bonusRewards = list.slice(1).map(function (m) {
        var label = String(m.reward || "").trim();
        if (!label) return "";
        return label.toLowerCase().indexOf("free ") === 0 ? label : "Free " + label;
      });
      /* Through t() like the two countdown branches below it, because this
         is the line a shopper reads at the HIGHEST-value cart in the shop,
         and it was the one line in the drawer that flipped back to English
         the moment an order crossed $60 (audit 2026-09-04). Reward names are
         CMS copy, substituted verbatim like a product name. */
      var tAll = typeof window !== "undefined" ? window.YL_T : null;
      var extras = bonusRewards.filter(Boolean).join(" + ");
      var singleReward =
        list[0].reward.toLowerCase().indexOf("free") === 0
          ? list[0].reward.toLowerCase()
          : list[0].reward;
      var allMsg;
      if (list.length > 1 && extras) {
        allMsg =
          typeof tAll === "function"
            ? tAll("tpl.milestoneAllUnlocked", { rewards: extras })
            : "🎉 All perks unlocked! Free Shipping + " + extras + "!";
      } else if (list.length > 1) {
        allMsg =
          typeof tAll === "function"
            ? tAll("cart.milestoneAllUnlockedShipping")
            : "🎉 All perks unlocked! Free Shipping!";
      } else {
        allMsg =
          typeof tAll === "function"
            ? tAll("tpl.milestoneSingleUnlocked", { reward: singleReward })
            : "🎉 You've unlocked " + singleReward + "!";
      }
      return {
        message: allMsg,
        progressPercent: 100,
        nextMilestone: null,
        remaining: 0,
        isAllUnlocked: true,
        milestones: list,
        maxThreshold: maxThreshold
      };
    }

    /* Both branches below carry a dollar amount AND a CMS-authored reward
       name (products.json shop.shippingMilestones) in the middle, so no
       single English phrase matches every amount/reward combination --
       tpl.milestoneFirst / tpl.milestoneNext fill them in (see
       translator.js's file header). The reward name itself is substituted
       verbatim, the same as a product name: it is CMS copy, not a
       dictionary phrase, so there is nothing for renderTemplate() to
       translate it against. window.YL_T is undefined in this file's own
       Node test harness (no DOM/window at all there), so the fallback
       concatenation below is what those tests actually exercise. */
    var t = typeof window !== "undefined" ? window.YL_T : null;
    var remaining = Math.round((nextMilestone.threshold - currentSub) * 100) / 100;
    var msg;
    if (nextIndex === 0) {
      msg =
        typeof t === "function"
          ? t("tpl.milestoneFirst", { amount: money(remaining), reward: nextMilestone.reward })
          : "Add " + money(remaining) + " for " + nextMilestone.reward + "!";
    } else {
      var rewardLabel = nextMilestone.reward;
      if (rewardLabel.toLowerCase().indexOf("free ") !== 0) {
        rewardLabel = "Free " + rewardLabel;
      }
      msg =
        typeof t === "function"
          ? t("tpl.milestoneNext", { amount: money(remaining), reward: rewardLabel })
          : "Add " + money(remaining) + " more to unlock a " + rewardLabel + "!";
    }

    return {
      message: msg,
      progressPercent: pct,
      nextMilestone: nextMilestone,
      remaining: remaining,
      isAllUnlocked: false,
      milestones: list,
      maxThreshold: maxThreshold
    };
  }

  /* ---------------- Promo codes (pure, unit-testable in Node) ---------------- */

  /* Upper-case a typed code and drop the spacing a paste can carry. "" for
     anything that could not be a code -- the Worker applies the same rule
     (normalizePromoCode in workers/routes/promo-preview.js), so nothing that
     fails here is worth a request. */
  function normalizePromoCode(raw) {
    if (typeof raw !== "string") return "";
    var code = raw.replace(/\s+/g, "").toUpperCase();
    return PROMO_CODE_RE.test(code) ? code : "";
  }

  /* The stored shape of an applied code: the Worker's verdict, kept so the
     discount can be re-estimated locally as the cart changes without a
     request per keystroke. Anything malformed (an older build, a hand edit
     of localStorage) is dropped rather than rendered. */
  function normalizeAppliedPromo(raw) {
    if (!raw || typeof raw !== "object" || raw.valid === false) return null;
    var code = normalizePromoCode(raw.code);
    if (!code) return null;
    var kind = raw.kind === "percent" || raw.kind === "amount" ? raw.kind : null;
    var percentOff = Number(raw.percentOff);
    var amountOffCents = Number(raw.amountOffCents);
    if (kind === "percent" && !(percentOff > 0)) return null;
    if (kind === "amount" && !(amountOffCents > 0)) return null;
    if (!kind) return null;
    var minimum = Number(raw.minimumAmountCents);
    var estimated = Number(raw.estimatedDiscountCents);
    var checkedAt = Number(raw.checkedAt);
    return {
      /* When the Worker last confirmed this code, so a page load does not
         re-ask Stripe for a code confirmed a minute ago. */
      checkedAt: checkedAt > 0 ? checkedAt : Date.now(),
      code: code,
      kind: kind,
      percentOff: kind === "percent" ? Math.min(percentOff, 100) : null,
      amountOffCents: kind === "amount" ? Math.round(amountOffCents) : null,
      minimumAmountCents: minimum > 0 ? Math.round(minimum) : 0,
      firstTimeOnly: Boolean(
        raw.firstTimeOnly || (raw.restrictions && raw.restrictions.firstTimeOnly)
      ),
      estimatedDiscountCents: estimated > 0 ? Math.round(estimated) : 0
    };
  }

  /* What a stored code takes off a goods subtotal (dollars), by the same
     arithmetic the Worker's estimate uses: a percentage of the goods, or a
     fixed amount capped at the goods, and nothing at all under the code's
     minimum. Shipping is never discounted -- Stripe applies a promotion
     code to line items only. */
  function promoDiscountFor(promo, subtotalDollars) {
    var p = normalizeAppliedPromo(promo);
    var subCents = Math.round((Number(subtotalDollars) || 0) * 100);
    if (!p || subCents <= 0) return 0;
    if (p.minimumAmountCents > 0 && subCents < p.minimumAmountCents) return 0;
    var cents =
      p.kind === "percent"
        ? Math.round((subCents * p.percentOff) / 100)
        : Math.min(subCents, p.amountOffCents);
    return Math.max(0, Math.min(subCents, cents)) / 100;
  }

  /* The Worker's reasons are a closed set; anything else (a newer Worker, a
     mangled body) is reported as "other". This is what reaches analytics --
     never the code, never the server's sentence. */
  var PROMO_REASONS = [
    "unknown",
    "expired",
    "minimum_not_met",
    "not_applicable",
    "malformed",
    "gift_card",
    "gift_card_purchase",
    "disabled",
    "rate_limited",
    "unavailable",
    "cart_invalid",
    "rejected",
    "network"
  ];
  function promoReasonClass(reason) {
    return PROMO_REASONS.indexOf(reason) !== -1 ? reason : "other";
  }

  /* Reasons after which the code is worthless and has to go: keeping it would
     re-send the same dead code on every retry and fail the same way forever.
     The others are the Worker or the network being unavailable -- the code
     may well be fine, so it stays and the local estimate stands. */
  var PROMO_FATAL_REASONS = [
    "unknown",
    "expired",
    "minimum_not_met",
    "not_applicable",
    "malformed",
    "gift_card",
    "gift_card_purchase",
    "disabled",
    "rejected"
  ];
  function isFatalPromoReason(reason) {
    return PROMO_FATAL_REASONS.indexOf(reason) !== -1;
  }

  /* Ask the Worker whether a code works for THIS cart. Resolves with the
     verdict either way ({valid: true, ...} or {valid: false, reason, error});
     rejects only when there is no verdict (network, throttle, non-JSON), with
     `reason` set so the caller can still say something true. POSTed, like the
     gift-card lookup: a code in a query string ends up in logs. */
  var PROMO_CHECK_TIMEOUT_MS = 15000;
  function checkPromoCode(code, items) {
    var clean = normalizePromoCode(code);
    if (!clean) {
      return Promise.resolve({ valid: false, reason: "malformed" });
    }
    var payload = { code: clean, items: toCheckoutPayload(items).items };
    /* Without a deadline a hung Worker left Apply reading "Checking…" and
       disabled for good. */
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var deadline = setTimeout(function () {
      if (controller) controller.abort();
    }, PROMO_CHECK_TIMEOUT_MS);
    var request = {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    };
    if (controller) request.signal = controller.signal;
    return fetch(PROMO_PREVIEW_URL, request).then(
      function (res) {
        clearTimeout(deadline);
        return readJsonSafely(res).then(function (data) {
          if (res && res.status === 429) {
            var throttled = new Error(GIFT_CARD_THROTTLED);
            throttled.reason = "rate_limited";
            throw throttled;
          }
          if (!res || !res.ok || !data || typeof data !== "object") {
            var down = new Error("Codes can't be checked right now.");
            down.reason = "unavailable";
            throw down;
          }
          return data;
        });
      },
      function (err) {
        clearTimeout(deadline);
        var gone = new Error("Codes can't be checked right now.");
        gone.reason = err && err.name === "AbortError" ? "unavailable" : "network";
        throw gone;
      }
    );
  }

  function getStripePublishableKey() {
    var content =
      root.YL_CONTENT ||
      (typeof globalThis !== "undefined" &&
        (globalThis.YL_CONTENT || (globalThis.window && globalThis.window.YL_CONTENT))) ||
      null;
    var key =
      content && content.site && typeof content.site.stripePublishableKey === "string"
        ? content.site.stripePublishableKey.trim()
        : "";
    return key.indexOf("pk_") === 0 && key.length >= 10 ? key : "";
  }

  /**
   * Builds a single-item Buy Now /api/checkout payload without mutating cart state.
   * @param {!Object} item Single product line { id, name?, variant?|variantLabel?, qty? }.
   * @param {Object=} opts Optional { uiMode }.
   * @return {?Object}
   */
  function buildBuyNowPayload(item, opts) {
    if (!item || !item.id) return null;
    var qty = clampQty(item.qty || 1, item.maxQty);
    var line = { id: String(item.id), qty: qty };
    var variant = item.variantLabel || item.variant || "";
    if (variant) line.variant = String(variant);
    if (item.id === "custom-box" && Array.isArray(item.boxProductIds)) {
      line.boxProductIds = item.boxProductIds.slice();
    }
    var bundleChoices = normalizeBundleVariants(item.bundleVariants);
    if (bundleChoices) line.bundleVariants = bundleChoices;
    var payload = {
      items: [line],
      locale: checkoutLocale()
    };
    var uiMode =
      opts && typeof opts.uiMode === "string"
        ? opts.uiMode
        : getStripePublishableKey()
          ? "embedded"
          : "";
    if (uiMode === "embedded") {
      payload.uiMode = "embedded";
    }
    return payload;
  }

  // Expose the pure helpers to Node for testing without touching the DOM layer.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      sanitizeStoredItems: sanitizeStoredItems,
      lineKey: lineKey,
      bundleVariantKey: bundleVariantKey,
      normalizeBundleVariants: normalizeBundleVariants,
      bundleVariantMembersFor: bundleVariantMembersFor,
      boxChoiceMembers: boxChoiceMembers,
      resolveBoxChoices: resolveBoxChoices,
      bundleLinePrice: bundleLinePrice,
      deltaForLabel: deltaForLabel,
      clampQty: clampQty,
      startQtyFromAttr: startQtyFromAttr,
      isQualifying2ozSalve: isQualifying2ozSalve,
      qualifying2ozSalveCount: qualifying2ozSalveCount,
      unitPrice: unitPrice,
      effectiveUnitPrice: unitPrice,
      subtotal: subtotal,
      physicalSubtotal: physicalSubtotal,
      totalCount: totalCount,
      addToList: addToList,
      optionCounted: optionCounted,
      stockOptionKey: stockOptionKey,
      applyOptionStock: applyOptionStock,
      toCheckoutPayload: toCheckoutPayload,
      getStripePublishableKey: getStripePublishableKey,
      buildBuyNowPayload: buildBuyNowPayload,
      checkoutLocale: checkoutLocale,
      CHECKOUT_LOCALES: CHECKOUT_LOCALES,
      checkGiftCardBalance: checkGiftCardBalance,
      normalizeGiftCardCode: normalizeGiftCardCode,
      normalizePromoCode: normalizePromoCode,
      normalizeAppliedPromo: normalizeAppliedPromo,
      promoDiscountFor: promoDiscountFor,
      promoReasonClass: promoReasonClass,
      isFatalPromoReason: isFatalPromoReason,
      checkPromoCode: checkPromoCode,
      generateShareCartUrl: generateShareCartUrl,
      parseSharedCartParam: parseSharedCartParam,
      getWalletPoints: getWalletPoints,
      setWalletPoints: setWalletPoints,
      redeemLoyaltyPoints: redeemLoyaltyPoints,
      freeShipThreshold: freeShipThreshold,
      getShippingMilestones: getShippingMilestones,
      calculateMilestoneStatus: calculateMilestoneStatus,
      freeGiftFor: freeGiftFor,
      pickupLabelFor: pickupLabelFor,
      pickupOptionText: pickupOptionText,
      pickupDetailFor: pickupDetailFor,
      money: money,
      getVolumePricingRules: getVolumePricingRules,
      itemMatchesRule: itemMatchesRule,
      ruleQualifyingCount: ruleQualifyingCount,
      getActiveRuleForItem: getActiveRuleForItem,
      DEFAULT_VOLUME_PRICING: DEFAULT_VOLUME_PRICING,
      calculateDispatchStatus: calculateDispatchStatus,
      getPostalHolidays: dispatch.getPostalHolidays,
      isDispatchBusinessDay: dispatch.isBusinessDay
    };
  }

  // Everything below needs a browser; bail cleanly under Node (tests).
  /* Defined above the no-DOM return so sanitizeStoredItems() (exported for
     its test) can run without a page. Ids the catalog will never list: a build-your-own box is priced by the
     Worker from its contents, and the gift card is a fixed SKU. */
  var PSEUDO_ITEM_IDS = ["custom-box", GIFT_CARD_ID];

  if (typeof document === "undefined") return;

  /* ---------------- State + persistence ---------------- */

  var state = {
    items: [],
    appliedGiftCards: [],
    giftCardOpen: false,
    giftCardError: "",
    giftCardLoading: false,
    appliedPromo: null,
    promoOpen: false,
    promoError: "",
    promoLoading: false,
    /* What is typed in the code box. render() rebuilds the footer's HTML, so
       without this a refused code vanished from the box the moment its
       error appeared, and the shopper had to retype it to fix a typo. */
    promoDraft: "",
    /* The same for the gift card box, which had no such memory: a refused
       card code was wiped from the field along with the focus (2026-12
       rendered audit). */
    giftCardDraft: "",
    /* While an upsell card says "Added" the row is frozen on the cards it
       was showing: {ids: [...], added: {id: true}}. See addUpsell(). */
    upsellHold: null,
    isGiftOrder: false,
    giftMessage: "",
    isPickup: false,
    pickupMarket: "",
    optionsOpen: null,
    storageNotice: "",
    shareCartNotice: ""
  };

  /* The gift card box's own controls (see the note where they are bound). */
  var GC_WRAP = ".yl-cart-giftcard-wrap:not(.yl-cart-promo-wrap)";
  var GC_TOGGLE = ".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)";
  var GC_INPUT = "#yl-cart-giftcard-input";
  var GC_APPLY = ".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)";
  var GC_REMOVE = ".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)";

  var GC_STORAGE_KEY = "yl_applied_gift_card";
  var PROMO_STORAGE_KEY = "yl_applied_promo";
  /* A stored code confirmed within this long is trusted on page load. */
  var PROMO_RECHECK_MS = 15 * 60 * 1000;
  var GIFT_ORDER_KEY = "yl_is_gift_order";
  var GIFT_MESSAGE_KEY = "yl_gift_message";
  var PICKUP_KEY = "yl_cart_is_pickup";
  var PICKUP_MARKET_KEY = "yl_cart_pickup_market";

  /* Every key load() reads. A `storage` event on any of them means another
     tab changed something this drawer renders. */
  var SYNCED_KEYS = [
    STORAGE_KEY,
    GC_STORAGE_KEY,
    PROMO_STORAGE_KEY,
    GIFT_ORDER_KEY,
    GIFT_MESSAGE_KEY,
    PICKUP_KEY,
    PICKUP_MARKET_KEY
  ];

  /* Shown when there are no upcoming markets to choose from (see render()). */
  var FALLBACK_PICKUP_LABEL = "Landrum SC Farmers Market (Saturdays 9am-12pm)";

  function pickupLabelFor(evt) {
    if (!evt) return "";
    return (
      (evt.name || "Pop-up Market") +
      " — " +
      (evt.dateLabel || "") +
      " (" +
      (evt.location || "Landrum, SC") +
      ")"
    );
  }

  /* What the pick-up <select> SHOWS for a market. The option's value stays
     the canonical label above -- it is what state, the deep link in main.js
     and the Worker's findPickupEvent all match on -- but as the option's
     text that label was cut off at "Merry Little Market — December 13, 2026
     · S" on a phone, hiding the day, the hours and the town (2026-12
     rendered audit). The option names the market and its date; the rest is
     spelled out under the select by pickupDetailFor(). */
  function pickupOptionText(evt) {
    if (!evt) return "";
    var name = evt.name || "Pop-up Market";
    var day = "";
    var iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(evt.date || ""));
    if (iso) {
      try {
        day = new Intl.DateTimeFormat(checkoutLocale(), {
          month: "short",
          day: "numeric",
          timeZone: "UTC"
        }).format(new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))));
      } catch {
        day = "";
      }
    }
    return day ? name + ", " + day : name;
  }

  /* The two facts the short option leaves out: when (the CMS's own date
     line, which carries the weekday and the hours) and where. */
  function pickupDetailFor(evt) {
    if (!evt) return { when: "", where: "" };
    var place = [];
    if (evt.venue) place.push(String(evt.venue));
    place.push(String(evt.location || "Landrum, SC"));
    return { when: String(evt.dateLabel || ""), where: place.join(", ") };
  }

  function upcomingPickupEvents() {
    var list =
      root.YL_EVENTS && Array.isArray(root.YL_EVENTS.upcoming) ? root.YL_EVENTS.upcoming : [];
    if (!list.length) return [];
    var today = todayInEasternCart();
    return list.filter(function (evt) {
      if (!evt) return false;
      // Over once its own hours say so, not at midnight (main.js reads them).
      if (typeof root.YL_EVENT_OVER === "function" && root.YL_EVENT_OVER(evt)) return false;
      var lastDay = String(evt.endDate || evt.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return true;
      return lastDay >= today;
    });
  }

  /* Map a deep-link value (event id, event name, or the full label) to the
     canonical pickup label of an UPCOMING market, or null. */
  function resolvePickupMarket(value) {
    var wanted = String(value || "")
      .trim()
      .toLowerCase();
    if (!wanted) return null;
    try {
      wanted = decodeURIComponent(wanted);
    } catch {
      /* keep the raw value */
    }
    var upcoming = upcomingPickupEvents();
    for (var i = 0; i < upcoming.length; i++) {
      var evt = upcoming[i];
      var label = pickupLabelFor(evt);
      if (
        (evt.id && String(evt.id).toLowerCase() === wanted) ||
        (evt.name && String(evt.name).toLowerCase() === wanted) ||
        label.toLowerCase() === wanted
      ) {
        return label;
      }
    }
    return null;
  }

  /* Cart storage was a bare JSON array, which left no room to say anything
     about the payload -- including which version wrote it. It is now
     {version, items}; a bare array is still read (and rewritten on the next
     save) so a returning shopper never loses the cart they left. */
  function parseStoredCart(raw) {
    if (!raw) return [];
    var parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.items)) return parsed.items;
    return [];
  }

  /* localStorage is shopper-writable and outlives the catalog: a discontinued
     product, a hand-edited entry, or a line written by a much older build can
     all still be sitting there. Anything that isn't a real, priceable line
     the Worker would accept is dropped here rather than rendered as NaN,
     crashed on, or POSTed to checkout only to be rejected. */
  function knownItemIds() {
    var catalog = getCatalog();
    var products = catalog && Array.isArray(catalog.products) ? catalog.products : null;
    /* No catalog on this page (or not loaded yet) is not evidence that an
       item is gone -- validate ids only when there is something to validate
       against. */
    if (!products || !products.length) return null;
    var bundles = catalog && Array.isArray(catalog.bundles) ? catalog.bundles : [];
    var ids = Object.create(null);
    products.forEach(function (prod) {
      if (prod && prod.id) ids[prod.id] = true;
    });
    bundles.forEach(function (b) {
      if (b && b.id) {
        ids[b.id] = true;
        ids["bundle-" + b.id] = true;
      }
    });
    PSEUDO_ITEM_IDS.forEach(function (id) {
      ids[id] = true;
    });
    /* Workshop tickets are not catalog products: they are known from the
       calendar (events-data.js), where the build gives each workshop selling
       tickets here its cart id. A page without the calendar keeps a ticket
       line rather than guessing it is gone -- the Worker refuses one whose
       workshop is over or off sale, and the drawer drops it then. */
    var upcoming = calendarUpcoming();
    if (upcoming) {
      upcoming.forEach(function (ev) {
        if (ev && typeof ev.ticketId === "string" && ev.ticketId) ids[ev.ticketId] = true;
      });
    } else {
      ids[ANY_TICKET] = true;
    }
    return ids;
  }

  function isKnownId(known, id) {
    if (!known) return true;
    if (known[id]) return true;
    return !!known[ANY_TICKET] && String(id).indexOf(TICKET_ID_PREFIX) === 0;
  }

  /* The calendar's upcoming list, or null on a page that has no calendar. */
  function calendarUpcoming() {
    var events = root.YL_EVENTS || (typeof window !== "undefined" && window.YL_EVENTS) || null;
    return events && Array.isArray(events.upcoming) ? events.upcoming : null;
  }

  /* The upcoming workshop selling this ticket id on the site, or null. */
  function calendarTicket(id) {
    var upcoming = calendarUpcoming() || [];
    for (var i = 0; i < upcoming.length; i++) {
      var ev = upcoming[i];
      if (ev && ev.ticketId === id && Number(ev.price) > 0) return ev;
    }
    return null;
  }

  function catalogProduct(id) {
    var data = window.YL_PRODUCTS;
    var list = data && Array.isArray(data.products) ? data.products : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  /* The three catalog fields that take a product off sale -- the same three
     the Worker's unavailableReasonOf() reads, so the drawer and the charge
     agree on what can be bought. */
  function isUnavailableProduct(p) {
    return !!p && (p.comingSoon === true || p.stock === 0 || p.inStock === false);
  }

  function sanitizeStoredItems(rawItems) {
    var known = knownItemIds();
    var kept = [];
    var dropped = 0;
    (Array.isArray(rawItems) ? rawItems : []).forEach(function (it) {
      if (!it || typeof it !== "object" || Array.isArray(it)) {
        dropped++;
        return;
      }
      if (typeof it.id !== "string" || !it.id.trim()) {
        dropped++;
        return;
      }
      var price = Number(it.price);
      if (!isFinite(price) || price < 0) {
        dropped++;
        return;
      }
      if (!isKnownId(known, it.id)) {
        dropped++;
        return;
      }
      /* A share link or an old cart can carry a product that is not on sale:
         coming soon, or a variant that has since sold out (verify-B H-3). */
      var live = catalogProduct(it.id);
      if (isUnavailableProduct(live)) {
        dropped++;
        return;
      }
      if (it.id === GIFT_CARD_ID) {
        // Support both the 6 preset amounts and custom whole-dollar amounts
        // ("Preset $37") within [$10, $500] so custom cards survive reload.
        var gcMatch = it.variantLabel
          ? /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(String(it.variantLabel).trim())
          : null;
        if (it.variantLabel && !gcMatch) {
          dropped++;
          return;
        }
        if (gcMatch) {
          var gcAmount = parseFloat(gcMatch[1]);
          if (
            !isFinite(gcAmount) ||
            gcAmount < GIFT_CARD_MIN_DOLLARS ||
            gcAmount > GIFT_CARD_MAX_DOLLARS
          ) {
            dropped++;
            return;
          }
          price = gcAmount;
          it.variantDelta = 0;
          it.maxQty = 1;
        }
      } else if (live && live.variants && Array.isArray(live.variants.options)) {
        var opt = it.variantLabel
          ? live.variants.options.find(function (o) {
              return o && o.label === it.variantLabel;
            })
          : null;
        if (!opt || opt.soldOut) {
          dropped++;
          return;
        }
      }
      if (it.id === "custom-box" && Array.isArray(it.boxProductIds) && it.boxProductIds.length) {
        var boxOk = true;
        var boxSum = 0;
        it.boxProductIds.forEach(function (bid) {
          var bp = catalogProduct(bid);
          if (!bp || isUnavailableProduct(bp)) {
            boxOk = false;
            return;
          }
          boxSum += Number(bp.price) || 0;
        });
        if (!boxOk) {
          dropped++;
          return;
        }
        /* The scent/blend picked for each member, re-checked like a gift
           set's: a box saved before the builder asked, or whose pick has
           since sold out, is dropped rather than packed with a guess. */
        var boxChoices = resolveBoxChoices(it.boxProductIds, it.bundleVariants);
        if (boxChoices.missing.length) {
          dropped++;
          return;
        }
        if (boxChoices.choices) it.bundleVariants = boxChoices.choices;
        else delete it.bundleVariants;
        var boxFirst = catalogProduct(it.boxProductIds[0]);
        if (boxFirst && boxFirst.image) it.image = boxFirst.image;
        var boxCfg =
          typeof window !== "undefined" &&
          window.YL_PRODUCTS &&
          window.YL_PRODUCTS.shop &&
          window.YL_PRODUCTS.shop.customBox;
        var boxPct = boxCfg && Number(boxCfg.discountPercent) ? Number(boxCfg.discountPercent) : 0;
        if (boxSum > 0) {
          price = Math.round(boxSum * (1 - boxPct / 100) * 100) / 100;
        }
      }
      /* Same rule for a gift set: a saved Pride Set whose tee size has since
         sold out -- or one saved before the set asked for a size at all --
         is dropped rather than sent to a checkout that would reject it, or
         (worse) shipped with fulfilment guessing the size. */
      var liveBundle = catalogBundle(it.id);
      if (liveBundle) {
        /* A set whose member has sold out (or is not yet released) is not on
           sale either: the Worker refuses it, so the shop stops offering it
           (main.js bundleMembersAvailable) and a saved one is dropped here. */
        if (!bundleMembersAvailable(liveBundle)) {
          dropped++;
          return;
        }
        var members = bundleVariantMembersFor(liveBundle);
        var picked = normalizeBundleVariants(it.bundleVariants) || {};
        var bundleOk = true;
        members.forEach(function (m) {
          var label = picked[m.productId];
          var chosenOpt = label
            ? m.options.find(function (o) {
                return o && o.label === label;
              })
            : null;
          if (!chosenOpt || chosenOpt.soldOut) bundleOk = false;
        });
        if (!bundleOk) {
          dropped++;
          return;
        }
        it.bundleVariants = members.length ? picked : null;
        if (!it.bundleVariants) delete it.bundleVariants;
      }
      /* Re-price from the live catalog. A saved cart carries the price that
         was current when the line was added; the Worker charges today's.
         Before this, a cart saved before a price change showed the old
         number in the drawer and was billed the new one at Stripe (red-team
         finding 1, 2026-09-03). The stored price only survives for a line
         the catalog cannot vouch for, which `known` has already dropped. */
      var liveTicket = String(it.id).indexOf(TICKET_ID_PREFIX) === 0 ? calendarTicket(it.id) : null;
      if (liveBundle) {
        price = bundleLinePrice(liveBundle, it.bundleVariants, null) || price;
        /* Name and picture too, as the set looks today (bundlesHTML shows
           its first member's photo). */
        if (typeof liveBundle.name === "string" && liveBundle.name) it.name = liveBundle.name;
        var setFirst = Array.isArray(liveBundle.productIds)
          ? catalogProduct(liveBundle.productIds[0])
          : null;
        if (setFirst && setFirst.image) it.image = setFirst.image;
      } else if (liveTicket) {
        // A ticket is priced from its workshop on the calendar, as the Worker
        // prices it (workers/state/tickets.js).
        price = Number(liveTicket.price);
      } else if (live && it.id !== GIFT_CARD_ID && typeof live.price === "number") {
        price = live.price;
        /* The name and photo the line was saved with were left as they
           were, so a product renamed or re-photographed in the CMS showed
           its old self in the drawer until the line was re-added. */
        if (typeof live.name === "string" && live.name) it.name = live.name;
        if (typeof live.image === "string" && live.image) it.image = live.image;
        if (live.variants && Array.isArray(live.variants.options) && it.variantLabel) {
          var liveOpt = live.variants.options.find(function (o) {
            return o && o.label === it.variantLabel;
          });
          it.variantDelta =
            liveOpt && typeof liveOpt.priceDelta === "number" ? liveOpt.priceDelta : 0;
        }
        it.maxQty = typeof live.stock === "number" && live.stock > 0 ? live.stock : null;
        // ...or the chosen size's own count, where sizes are counted apart.
        applyOptionStock(it, live);
      }
      it.price = price;
      it.qty = clampQty(it.qty, it.maxQty);
      /* ...and across the product's other lines already kept: a stored cart
         holding more sizes than the shelf has is trimmed in cart order, the
         same order the Worker allocates in. */
      var room = roomFor(kept, it, it.maxQty);
      if (room === 0) {
        dropped += 1;
        return;
      }
      if (room !== null && it.qty > room) it.qty = room;
      kept.push(it);
    });
    return { items: kept, dropped: dropped };
  }

  /* Re-checks lines against today's catalog and says, by name, what that took
     out or lowered. A shopper used to find a line gone, or 20 turned into 8,
     with nothing on screen saying so (live audit 2026-12-11). */
  function recheckLines(raw) {
    var list = Array.isArray(raw) ? raw : [];
    var asked = list.map(function (it) {
      return it ? Number(it.qty) : 0;
    });
    var out = sanitizeStoredItems(list);
    var gone = [];
    var fewer = [];
    list.forEach(function (it, i) {
      if (!it || !it.name) return;
      var what = it.name + (it.variantLabel ? " (" + it.variantLabel + ")" : "");
      if (out.items.indexOf(it) === -1) gone.push(what);
      else if (it.qty < asked[i]) fewer.push(it.qty + " × " + what);
    });
    out.notice = [
      gone.length &&
        tr(
          "tpl.cartGone",
          { items: gone.join(", ") },
          "No longer available, so it left your cart: " + gone.join(", ") + "."
        ),
      fewer.length &&
        tr(
          "tpl.cartFewer",
          { items: fewer.join(", ") },
          "That's all there is, so your cart now has: " + fewer.join(", ") + "."
        )
    ]
      .filter(Boolean)
      .join(" ");
    return out;
  }

  /* main.js calls this when a live count moved. */
  function refreshStock() {
    if (checkoutInFlight) return;
    var out = recheckLines(state.items);
    state.items = out.items;
    if (out.notice) {
      save();
      state.storageNotice = out.notice;
      announce(out.notice);
    }
    if (drawerIsOpen) render();
  }

  function load() {
    var dropped = 0;
    state.loadNotice = "";
    try {
      var cleaned = recheckLines(parseStoredCart(localStorage.getItem(STORAGE_KEY)));
      state.items = cleaned.items;
      dropped = cleaned.dropped;
      state.loadNotice = cleaned.notice;
    } catch {
      state.items = [];
    }
    try {
      var rawGC = localStorage.getItem(GC_STORAGE_KEY);
      state.appliedGiftCards = normalizeGiftCards(rawGC ? JSON.parse(rawGC) : null);
    } catch {
      state.appliedGiftCards = [];
    }
    try {
      var rawPromo = localStorage.getItem(PROMO_STORAGE_KEY);
      state.appliedPromo = normalizeAppliedPromo(rawPromo ? JSON.parse(rawPromo) : null);
    } catch {
      state.appliedPromo = null;
    }
    try {
      state.isGiftOrder = localStorage.getItem(GIFT_ORDER_KEY) === "true";
      state.giftMessage = localStorage.getItem(GIFT_MESSAGE_KEY) || "";
    } catch {
      state.isGiftOrder = false;
      state.giftMessage = "";
    }
    /* Pick-up used to live only in memory, so choosing "collect at the market"
       and then reloading (or coming back from a product page) silently put the
       order back on shipping. It persists now -- and the stored market label is
       re-checked against the events the site is currently advertising, because
       the Worker validates that label too and a saved date that has since
       passed would fail checkout with nothing on screen explaining why. */
    try {
      state.isPickup = localStorage.getItem(PICKUP_KEY) === "true";
      state.pickupMarket = localStorage.getItem(PICKUP_MARKET_KEY) || "";
    } catch {
      state.isPickup = false;
      state.pickupMarket = "";
    }
    var upcoming = upcomingPickupEvents();
    var hasLoadedEvents = !!(root.YL_EVENTS && Array.isArray(root.YL_EVENTS.upcoming));
    if (hasLoadedEvents && !upcoming.length) {
      /* No live markets on the calendar: clear stale pickup so checkout never
         silently flips from $0 pickup to $10 shipping on Stripe's page. */
      state.isPickup = false;
      state.pickupMarket = "";
    } else if (state.pickupMarket && upcoming.length) {
      var validLabels = upcoming.map(pickupLabelFor);
      if (validLabels.indexOf(state.pickupMarket) === -1) {
        state.pickupMarket = "";
      }
    }

    if (dropped > 0 || state.loadNotice) save();
  }

  function isQuotaError(err) {
    if (!err) return false;
    return (
      err.name === "QuotaExceededError" ||
      err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      err.code === 22 ||
      err.code === 1014
    );
  }

  function save() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: STORAGE_VERSION, items: state.items })
      );
      state.storageNotice = "";
    } catch (err) {
      /* Storage full or blocked -- the cart still works for this page view,
         it just won't survive a reload. Say so once, quietly, rather than
         letting the shopper discover it after closing the tab. */
      if (isQuotaError(err)) {
        state.storageNotice = "Cart saved for this visit only — this device's storage is full.";
      }
    }
    try {
      if (state.appliedGiftCards.length) {
        localStorage.setItem(GC_STORAGE_KEY, JSON.stringify(state.appliedGiftCards));
      } else {
        localStorage.removeItem(GC_STORAGE_KEY);
      }
    } catch {
      /* storage full / blocked */
    }
    try {
      if (state.appliedPromo) {
        localStorage.setItem(PROMO_STORAGE_KEY, JSON.stringify(state.appliedPromo));
      } else {
        localStorage.removeItem(PROMO_STORAGE_KEY);
      }
    } catch {
      /* storage full / blocked */
    }
    try {
      if (state.isGiftOrder) {
        localStorage.setItem(GIFT_ORDER_KEY, "true");
      } else {
        localStorage.removeItem(GIFT_ORDER_KEY);
      }
      if (state.giftMessage) {
        localStorage.setItem(GIFT_MESSAGE_KEY, state.giftMessage);
      } else {
        localStorage.removeItem(GIFT_MESSAGE_KEY);
      }
      if (state.isPickup) {
        localStorage.setItem(PICKUP_KEY, "true");
      } else {
        localStorage.removeItem(PICKUP_KEY);
      }
      if (state.isPickup && state.pickupMarket) {
        localStorage.setItem(PICKUP_MARKET_KEY, state.pickupMarket);
      } else {
        localStorage.removeItem(PICKUP_MARKET_KEY);
      }
    } catch {
      /* storage full / blocked */
    }
  }

  /* Only ever store what the drawer and the Worker actually use. The balance
     endpoint also returns formattedBalance, initialAmount and friends; none of
     that belongs in localStorage, where it would go stale the moment the card
     is spent anywhere else. */
  function normalizeGiftCard(gc) {
    if (!gc || typeof gc !== "object") return null;
    if (gc.valid === false) return null;
    var code = typeof gc.code === "string" ? normalizeGiftCardCode(gc.code) : "";
    var balance = Number(gc.balance);
    if (!code || !isFinite(balance) || balance <= 0) return null;
    return { code: code, balance: Math.round(balance * 100) / 100, valid: true };
  }

  function normalizeGiftCards(raw) {
    var list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    var out = [];
    for (var i = 0; i < list.length && out.length < MAX_GIFT_CARDS; i++) {
      var card = normalizeGiftCard(list[i]);
      if (
        card &&
        !out.some(function (x) {
          return x.code === card.code;
        })
      ) {
        out.push(card);
      }
    }
    return out;
  }

  // Unique-enough id for a single gift-card line (see lineKey() above) --
  // must be cryptographically secure to prevent ID guessing or collisions.
  function newLineId() {
    if (root.crypto && typeof root.crypto.randomUUID === "function") {
      try {
        return root.crypto.randomUUID();
      } catch {
        /* fallback below */
      }
    }
    if (root.crypto && typeof root.crypto.getRandomValues === "function") {
      try {
        var array = new Uint32Array(4);
        root.crypto.getRandomValues(array);
        var hex = "";
        for (var i = 0; i < array.length; i++) {
          hex += ("00000000" + array[i].toString(16)).slice(-8);
        }
        return hex;
      } catch {
        /* fallback below */
      }
    }
    // Math.random() is not cryptographically secure and could lead to ID guessing.
    // If Web Crypto is unavailable, fail securely rather than generating a weak ID.
    throw new Error("Secure random number generation is not supported by this browser.");
  }

  /* ---------------- Drawer UI ---------------- */

  var drawer, itemsEl, footEl, liveEl, dispatchEl, dispatchLiveEl, seasonalNoticeEl, milestonesEl;
  var lastDispatchMessage = null;
  /* Whatever had focus when the drawer opened -- the cart button, an Add to
     Cart button -- so close can hand it back instead of dumping the shopper
     at the top of the document. */
  var drawerOpener = null;
  /* Mirrors the panel's open state for THIS module. `popover="auto"` closes
     on a backdrop click and on the browser's own Escape without ever calling
     closeDrawer(), so the open/close side effects (inert, focus) hang off the
     popover `toggle` event as well as off these two functions, and both
     entry points are idempotent. Without that, one light-dismiss left the
     whole page inert and the site unusable. */
  var drawerIsOpen = false;

  function ensureDrawer() {
    if (drawer) return;
    drawer = document.createElement("div");
    drawer.id = "yl-cart-drawer";
    drawer.className = "yl-cart-drawer";
    drawer.setAttribute("popover", "auto");
    drawer.setAttribute("role", "dialog");
    /* popover="auto" is modal to pointer/Escape but doesn't set modal
       semantics for assistive tech the way <dialog>.showModal() does, so state
       it explicitly -- otherwise a screen reader keeps offering the page
       behind the drawer as if it were still available. */
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-label", "Your cart");
    drawer.innerHTML =
      '<div class="yl-cart-head">' +
      "<h2>Your Cart</h2>" +
      '<button type="button" class="yl-cart-close" aria-label="Close cart">&times;</button>' +
      "</div>" +
      '<div class="yl-cart-seasonal-notice" id="yl-cart-seasonal-notice" role="region" aria-label="Seasonal announcement" style="display:none;"></div>' +
      '<div class="yl-cart-dispatch-banner" id="yl-cart-dispatch-banner"></div>' +
      '<div class="yl-cart-milestones-slot" id="yl-cart-milestones-slot" style="display:none;"></div>' +
      '<div class="yl-cart-items" id="yl-cart-items"></div>' +
      '<div class="yl-cart-foot" id="yl-cart-foot"></div>';
    document.body.appendChild(drawer);
    seasonalNoticeEl = drawer.querySelector("#yl-cart-seasonal-notice");
    dispatchEl = drawer.querySelector("#yl-cart-dispatch-banner");
    milestonesEl = drawer.querySelector("#yl-cart-milestones-slot");
    itemsEl = drawer.querySelector("#yl-cart-items");
    footEl = drawer.querySelector("#yl-cart-foot");

    drawer.querySelector(".yl-cart-close").addEventListener("click", closeDrawer);

    /* The source of truth for "the drawer just opened / just closed". These
       fire for every path the browser owns as well as for showPopover() and
       hidePopover(), which is what makes the inert bookkeeping safe.

       Closing is handled on `beforetoggle`, which the browser fires
       SYNCHRONOUSLY as the panel starts to hide; `toggle` is only queued for
       later. Something can need the page back in between: showModal() on a
       <dialog> -- the Cmd+K / "/" search -- first closes every open auto
       popover and then, in the same call, focuses inside the dialog. That
       dialog is a <body> child this module made inert, so while the release
       waited for `toggle` the focus silently failed and the shopper's first
       keystrokes went nowhere until the search modal's 50ms focus fallback
       in main.js caught up. `toggle` stays wired as the fallback
       (handleDrawerClosed() is idempotent), and it is still how an open is
       noticed. */
    if (typeof drawer.addEventListener === "function") {
      drawer.addEventListener("beforetoggle", function (e) {
        if (e && e.newState === "closed") handleDrawerClosed();
      });
      drawer.addEventListener("toggle", function (e) {
        var next = e && e.newState;
        if (next === "open") handleDrawerOpened();
        else if (next === "closed") handleDrawerClosed();
      });
    }

    drawer.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        closeDrawer();
        return;
      }
      if (e.key === "Tab") {
        /* A disabled Apply button or a collapsed gift-note textarea still
           matches the selector but cannot take focus, so trapping against
           them dumped focus out of the drawer at exactly the wrong moment.
           Keep only controls that can actually receive it. */
        var focusables = Array.prototype.filter.call(
          drawer.querySelectorAll(
            'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
          ),
          isFocusable
        );
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    });

    /* Delegated from the DRAWER, not from .yl-cart-items. The undo button
       lives in the footer (`.yl-cart-foot`), so an items-only listener never
       saw it: removing a line and clicking Undo did nothing, the notice
       stayed on screen, and the shopper had no signal it had failed (live
       audit H1). The drawer root contains both regions. */
    drawer.addEventListener("click", function (e) {
      /* Upsell cards are handled here rather than by a listener on the row,
         because the row is replaced on its own when an "Added" card gives
         way to the next suggestion (see releaseUpsellHold). */
      var upsellBtn = e.target.closest("[data-upsell-add]");
      if (upsellBtn) {
        addUpsell(upsellBtn.getAttribute("data-upsell-add"));
        return;
      }
      var btn = e.target.closest("[data-cart-action]");
      if (!btn) return;
      var key = btn.getAttribute("data-key");
      var action = btn.getAttribute("data-cart-action");
      if (action === "inc") {
        if (btn.getAttribute("aria-disabled") === "true") {
          announce(tr("cart.maxReached", null, "That's all we have of this one."));
          return;
        }
        changeQty(key, 1);
      } else if (action === "dec") changeQty(key, -1);
      else if (action === "remove") removeLine(key);
      else if (action === "undo") undoRemove();
      else if (action === "close") closeDrawer();
    });

    /* A finger on the Undo notice is someone about to use it: start its
       clock again rather than pull it out from under them. */
    drawer.addEventListener("pointerdown", function (e) {
      var onTarget = e.target && typeof e.target.closest === "function";
      /* A second tap on a card that already says "Added" is the double tap
         that card absorbs, not the shopper moving on. */
      if (!onTarget || !e.target.closest(".yl-cart-upsell-item.is-added")) {
        drawerTouchedAt = Date.now();
      }
      if (!state.undoItem || !onTarget) return;
      if (e.target.closest(".yl-cart-undo-notice")) armUndoTimer(UNDO_MS);
    });
    ["keydown", "wheel", "touchmove"].forEach(function (type) {
      drawer.addEventListener(
        type,
        function () {
          drawerTouchedAt = Date.now();
        },
        { passive: true }
      );
    });

    // aria-live region for screen-reader cart announcements.
    liveEl = document.createElement("div");
    liveEl.className = "sr-only";
    liveEl.setAttribute("aria-live", "polite");
    document.body.appendChild(liveEl);

    /* The dispatch countdown re-renders on every drawer render, and it used to
       carry aria-live itself: replacing the node re-announced "Order in next
       3h 04m..." after every quantity change. The visible badge is now inert
       and this separate region -- which render() never rebuilds -- is written
       to only when the message actually changes. */
    dispatchLiveEl = document.createElement("div");
    dispatchLiveEl.className = "sr-only";
    dispatchLiveEl.setAttribute("aria-live", "polite");
    document.body.appendChild(dispatchLiveEl);
  }

  function isFocusable(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.hidden) return false;
    if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
      return false;
    }
    /* Anything display:none (the collapsed gift-card form, the hidden market
       picker) has no layout boxes. Environments without layout -- unit tests,
       jsdom -- don't implement getClientRects, so absence of the method is
       treated as "visible" rather than "hidden". */
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
    return true;
  }

  /* Re-render replaces every node in the footer, which drops focus to
     <body> -- a keyboard user toggling pick-up lost their place and a screen
     reader went silent. Put focus back on the control that was just used. */
  function restoreFooterFocus(selector) {
    if (!footEl) return;
    focusQuietly(footEl.querySelector(selector));
  }

  /* focus() without the browser scrolling the control to wherever it likes:
     every caller is handing focus BACK to something the shopper was already
     looking at, or to a control in the always-visible dock. */
  function focusQuietly(el) {
    if (!el || typeof el.focus !== "function") return false;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    return true;
  }

  /* The line list is rebuilt with innerHTML too, and nothing put focus back:
     pressing "+" on a line dropped a keyboard user to <body> after every
     single step, so raising a quantity from 1 to 4 meant tabbing back into
     the drawer three times (2026-12 rendered audit). A line's controls are
     found by its key and action rather than by a selector built from the
     key, which can hold anything a variant label can. */
  function lineControl(key, action) {
    if (!itemsEl || typeof itemsEl.querySelectorAll !== "function") return null;
    var nodes = itemsEl.querySelectorAll("[data-cart-action]");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (
        node &&
        typeof node.getAttribute === "function" &&
        node.getAttribute("data-key") === key &&
        node.getAttribute("data-cart-action") === action
      ) {
        return node;
      }
    }
    return null;
  }

  /* Back on the control that was used; when that one cannot take focus any
     more ("+" disables itself at the stock cap) the nearest one on the same
     line, so focus never leaves the line the shopper is editing. */
  function restoreLineFocus(key, action) {
    var order =
      action === "inc"
        ? ["inc", "dec", "remove"]
        : action === "dec"
          ? ["dec", "inc", "remove"]
          : ["remove", "inc", "dec"];
    for (var i = 0; i < order.length; i++) {
      var el = lineControl(key, order[i]);
      if (el && isFocusable(el)) return focusQuietly(el);
    }
    return false;
  }

  /* The .yl-cart-line a key belongs to. */
  function lineElement(key) {
    var control = lineControl(key, "remove");
    return control && typeof control.closest === "function"
      ? control.closest(".yl-cart-line")
      : null;
  }

  /* True when keyboard focus is inside `selector` (or is nowhere at all,
     which is where a re-render leaves it). Used by the async code-check
     paths, which must not pull focus back from wherever the shopper has
     moved on to while the request was out. */
  function focusIsIn(selector) {
    var active = typeof document !== "undefined" ? document.activeElement : null;
    if (!active || active === document.body) return true;
    return typeof active.closest === "function" && !!active.closest(selector);
  }

  function prefersReducedMotion() {
    try {
      return !!(
        typeof root.matchMedia === "function" &&
        root.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
    } catch {
      return false;
    }
  }

  /* Bring a control into view inside whichever box scrolls it, honouring
     prefers-reduced-motion (a smooth scroll is motion). */
  function revealInDrawer(el) {
    if (!el || typeof el.scrollIntoView !== "function") return;
    try {
      el.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    } catch {
      el.scrollIntoView();
    }
  }

  /* On a phone the whole drawer is ONE scroller and the dock is pinned over
     its bottom edge (cart.css). The dock's height is not a constant -- a
     discount row, the Undo notice or a checkout error each add to it -- so
     the scroller's bottom scroll-padding is measured after every render
     instead of guessed. Without it, focus and scrollIntoView() park a
     control underneath the dock. */
  /* The dock's height also changes without a render: the translator swaps
     its words after the fact, and Spanish runs longer (193px measured, 217px
     real, so focused controls sat 11px under it). Watch the footer and
     re-measure whenever its box changes. */
  var DOCK_MAX_SHARE = 0.6;
  var dockObserver = null;
  function watchDockHeight() {
    if (dockObserver || !footEl || typeof ResizeObserver !== "function") return;
    dockObserver = new ResizeObserver(function () {
      syncDockHeight();
    });
    dockObserver.observe(footEl);
  }

  function syncDockHeight() {
    watchDockHeight();
    if (!drawer || !footEl || !drawer.style) return;
    if (typeof drawer.style.setProperty !== "function") return;
    var dock = footEl.querySelector(".yl-cart-foot-dock");
    var h = dock && typeof dock.offsetHeight === "number" ? dock.offsetHeight : 0;
    if (h > 0) drawer.style.setProperty("--yl-cart-dock-h", h + "px");
    else drawer.style.removeProperty("--yl-cart-dock-h");
    /* A dock that has grown past most of the drawer (a long refusal plus the
       Undo notice on a landscape phone: 239 of 375px; text at 200% on a
       small one: taller than the screen) is no longer a dock, it is a wall.
       cart.css stops pinning it and it scrolls with everything else. */
    var room = typeof drawer.clientHeight === "number" ? drawer.clientHeight : 0;
    var tall = h > 0 && room > 0 && h > room * DOCK_MAX_SHARE;
    if (typeof drawer.toggleAttribute === "function") {
      drawer.toggleAttribute("data-yl-dock-tall", tall);
    }
  }

  /* render() rebuilds the footer with innerHTML, and the element that
     scrolls -- `.yl-cart-foot-scroll` -- is one of the nodes it replaces, so
     every re-render started the new one at scrollTop 0. Ticking "pick up at
     a market" or "this is a gift" re-renders, so the checkbox the shopper had
     just scrolled to jumped out of view along with the market picker or gift
     note it had revealed (red team, 2026-10-09: scroll to 120, tick pick-up,
     scrollTop 0). Read the offsets before the rebuild and put them back
     after. The footer box and the drawer itself are included: on a short
     screen cart.css makes the whole drawer the one scroller. */
  function scrollTopOf(el) {
    return el && typeof el.scrollTop === "number" ? el.scrollTop : 0;
  }
  function captureFootScroll() {
    if (!footEl) return null;
    var region =
      typeof footEl.querySelector === "function"
        ? footEl.querySelector(".yl-cart-foot-scroll")
        : null;
    return {
      region: scrollTopOf(region),
      foot: scrollTopOf(footEl),
      drawer: scrollTopOf(drawer)
    };
  }
  function restoreFootScroll(saved) {
    if (!saved || !footEl) return;
    var region =
      typeof footEl.querySelector === "function"
        ? footEl.querySelector(".yl-cart-foot-scroll")
        : null;
    if (region && saved.region) region.scrollTop = saved.region;
    if (saved.foot) footEl.scrollTop = saved.foot;
    if (drawer && saved.drawer) drawer.scrollTop = saved.drawer;
  }

  function nextFrame(fn) {
    if (typeof root.requestAnimationFrame === "function") {
      root.requestAnimationFrame(fn);
    } else if (typeof setTimeout === "function") {
      setTimeout(fn, 16);
    }
  }

  /* popover="auto" shows the drawer but leaves focus on whatever opened it
     (unlike <dialog>.showModal(), which moves focus in for you). Without
     this, a keyboard user hits Enter on the cart button, the drawer appears,
     and their focus is still out on the header -- the next Tab continues
     through the page behind the drawer instead of into it, and a screen
     reader never announces that anything opened. Move focus to the close
     button, which is both the first control and the escape hatch.

     The retry is not paranoia, it is the bug this function shipped with for
     months. cart.css held the closed panel at `visibility: hidden` and
     transitioned `visibility` over the 0.32s slide; a transition starts at
     progress 0, which for visibility is still `hidden`, so at the instant
     showPopover() returned the close button sat in a hidden subtree and
     Chromium refused to focus it. The call did nothing, silently, and
     `document.activeElement` stayed on `.cart-toggle`. cart.css now leaves
     `visibility` out of the OPEN direction's transition list so the first
     attempt succeeds; this re-attempts on the next frame anyway, because a
     focus() whose result is never checked is exactly how that shipped. */
  function focusDrawer(attemptsLeft) {
    if (!drawerIsOpen || !drawer) return;
    var closeBtn =
      typeof drawer.querySelector === "function" ? drawer.querySelector(".yl-cart-close") : null;
    if (!closeBtn || typeof closeBtn.focus !== "function") return;
    if (document.activeElement === closeBtn) return;
    try {
      closeBtn.focus({ preventScroll: true });
    } catch {
      closeBtn.focus();
    }
    if (document.activeElement === closeBtn) return;
    var left = typeof attemptsLeft === "number" ? attemptsLeft : 2;
    if (left <= 0) return;
    nextFrame(function () {
      focusDrawer(left - 1);
    });
  }

  /* Everything on the page except the drawer's own machinery goes inert
     while the drawer is open. `aria-modal="true"` promises a screen reader
     that the page behind is unavailable; without inert that promise was a
     lie in both directions -- a forward Tab from the cart button walked
     ~200 background controls before reaching a drawer that sits at the end
     of <body> (160 presses were not enough to get there), so Checkout was
     effectively unreachable going forwards. Only what this code made inert
     is released again, so an element inert for its own reasons stays that
     way -- the same contract as syncNavInert() in main.js. */
  function setBackgroundInert(on) {
    var body = document.body;
    var kids = body && body.children ? body.children : null;
    if (!kids || typeof kids.length !== "number") return;
    Array.prototype.forEach.call(kids, function (el) {
      if (!el || typeof el.setAttribute !== "function") return;
      // The panel itself and the two aria-live regions live in <body> too.
      if (el === drawer || el === liveEl || el === dispatchLiveEl) return;
      var tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "TEMPLATE") return;
      if (on) {
        if (!el.hasAttribute("inert")) {
          el.setAttribute("inert", "");
          el.setAttribute("data-yl-cart-inert", "1");
        }
      } else if (el.getAttribute("data-yl-cart-inert") === "1") {
        el.removeAttribute("inert");
        el.removeAttribute("data-yl-cart-inert");
      }
    });
  }

  function rememberOpener(opener) {
    var candidate = opener && typeof opener.focus === "function" ? opener : null;
    if (!candidate) {
      var active = document.activeElement;
      if (
        active &&
        typeof active.focus === "function" &&
        active !== document.body &&
        !(drawer && typeof drawer.contains === "function" && drawer.contains(active))
      ) {
        candidate = active;
      }
    }
    if (candidate) drawerOpener = candidate;
  }

  function restoreOpenerFocus() {
    var opener = drawerOpener;
    drawerOpener = null;
    if (!opener || typeof opener.focus !== "function") return;
    // A line removed from the drawer can take its own Add button with it.
    if (typeof document.contains === "function" && !document.contains(opener)) return;
    try {
      opener.focus({ preventScroll: true });
    } catch {
      opener.focus();
    }
  }

  /* An open modal <dialog> is already its own modal context: showModal() makes
     the rest of the document inert at the browser level, so the page behind is
     not reachable whatever this module does. It is also a place a shopper is
     deliberately left standing -- the global search modal stays open after its
     inline "+ Add" precisely so several things can be added in a row
     (puppeteer_tests.js 9.7). Taking focus out of that list into the drawer,
     and marking the dialog inert on the way past, would lose the shopper's
     place in it and kill the modal's keyboard navigation outright. While one
     is open the drawer stays a passive surface: it renders, it is on top, and
     it leaves focus and the background exactly where they are. */
  function modalDialogOpen() {
    if (!document || typeof document.querySelector !== "function") return false;
    var dlg;
    try {
      dlg = document.querySelector("dialog[open]");
    } catch {
      return false;
    }
    return !!dlg && dlg !== drawer;
  }

  /* Whether THIS open took focus and the background, so close undoes exactly
     what open did. */
  var drawerClaimedPage = false;

  function handleDrawerOpened() {
    if (drawerIsOpen) return;
    drawerIsOpen = true;
    if (modalDialogOpen()) {
      drawerClaimedPage = false;
      return;
    }
    drawerClaimedPage = true;
    setBackgroundInert(true);
    focusDrawer();
    syncCartExpressCheckout();
  }

  function handleDrawerClosed() {
    if (!drawerIsOpen) return;
    drawerIsOpen = false;
    if (!drawerClaimedPage) {
      drawerOpener = null;
      return;
    }
    drawerClaimedPage = false;
    // Inert first: focus() on an element still inside an inert subtree is a
    // no-op, which is the same class of silent failure as the bug above.
    setBackgroundInert(false);
    restoreOpenerFocus();
  }

  /* `opener` is optional -- the element to hand focus back to on close. Left
     out, the element that currently has focus is used, which is right for
     every real path (the cart button, an Add to Cart button). YLCart.open is
     exported as this function, so an accidental Event argument is rejected by
     the typeof-focus test rather than stored. */
  /* cart.css locks page scroll while the drawer is open by hiding <html>'s
     overflow. Where the page has a classic scrollbar -- one that takes up
     width -- hiding it widens the page and everything jumps sideways, so the
     gutter is kept (scrollbar-gutter: stable) for as long as the lock holds.
     Only CSS can keep it, but only a measurement can say whether there was
     a scrollbar to keep: reserving a gutter on a phone, or on a page too
     short to scroll, would be a jump of its own. Measured before the lock
     goes on, never during (the scrollbar is already gone by then). */
  function markScrollGutter() {
    if (drawerIsOpen || typeof document === "undefined") return;
    var html = document.documentElement;
    if (!html || typeof html.setAttribute !== "function") return;
    var viewportWidth = typeof root.innerWidth === "number" ? root.innerWidth : 0;
    var contentWidth = typeof html.clientWidth === "number" ? html.clientWidth : 0;
    if (viewportWidth > 0 && contentWidth > 0 && viewportWidth - contentWidth > 0) {
      html.setAttribute("data-yl-scroll-gutter", "");
    } else if (typeof html.removeAttribute === "function") {
      html.removeAttribute("data-yl-scroll-gutter");
    }
  }

  function openDrawer(opener) {
    ensureDrawer();
    render();
    if (state.items.length && typeof root.YL_REFRESH_STOCK === "function") root.YL_REFRESH_STOCK();
    /* A modal <dialog> makes everything outside it inert, a popover shown
       over it included. Opened there the drawer looked ready and was dead:
       on a phone, where search is a full-screen sheet, a tap on Checkout
       went through to the search result underneath and navigated away. The
       add has happened and the badge says so; the drawer waits for the
       shopper to close the dialog and reach for it. */
    if (modalDialogOpen()) return;
    rememberOpener(opener);
    markScrollGutter();
    if (typeof drawer.showPopover === "function") {
      try {
        drawer.showPopover();
      } catch {
        drawer.setAttribute("data-open", "true");
      }
    } else {
      drawer.setAttribute("data-open", "true");
    }
    /* The popover `toggle` event fires asynchronously, so do the open work
       now and let that listener find it already done. */
    handleDrawerOpened();
  }

  /* Netlify's redirect rule forces /shop onto /shop.html, so the pathname is
     the whole test. The Node harness mocks window without a location. */
  function onShopPage() {
    var loc = typeof window !== "undefined" && window.location;
    var pathname = loc && typeof loc.pathname === "string" ? loc.pathname : "";
    return /\/shop\.html$/.test(pathname);
  }

  function closeDrawer() {
    if (!drawer) return;
    if (typeof drawer.hidePopover === "function") {
      try {
        drawer.hidePopover();
      } catch {
        drawer.removeAttribute("data-open");
      }
    } else {
      drawer.removeAttribute("data-open");
    }
    handleDrawerClosed();
  }

  function physicalSubtotal(items) {
    var raw = (items || []).reduce(function (sum, it) {
      if (shipsNothing(it)) return sum;
      return sum + unitPrice(it, items) * it.qty;
    }, 0);
    return Math.round(raw * 100) / 100;
  }

  /* The drawer's arithmetic, in one place. It lived inside render(), so
     nothing else could say what the total was -- and a quantity change has
     to announce the new total to someone who cannot see it. */
  function cartTotals() {
    var sub = subtotal(state.items);
    var physSub = physicalSubtotal(state.items);
    /* The drawer quoted a subtotal and nothing else, so a $28 order read as
       $28 right up until Stripe added $10 of shipping on the next screen.
       Same rule as workers/checkout.js: free at or above the threshold, free
       on pick-up, free when there is nothing physical to ship (gift cards are
       emailed), $10 otherwise. A threshold of 0 means the promise is switched
       off, so nothing qualifies. */
    var shipThreshold = freeShipThreshold();
    var shippingCost =
      physSub > 0 && !state.isPickup && !(shipThreshold > 0 && physSub >= shipThreshold)
        ? FLAT_SHIPPING
        : 0;

    var buyingGC = buyingGiftCard();
    var siteCfg = (root.YL_CONTENT && root.YL_CONTENT.site) || {};
    var promoEnabled = siteCfg.enablePromoCodes !== false;
    var promoActive = promoEnabled && !!state.appliedPromo && !buyingGC;
    var promoDiscount = promoActive ? promoDiscountFor(state.appliedPromo, sub) : 0;

    var remGoodsCents = Math.max(0, Math.round(sub * 100) - Math.round(promoDiscount * 100));
    var shipCents = Math.round(shippingCost * 100);
    var maxCoverableCents = remGoodsCents + shipCents;
    var gcDiscountCents = 0;
    var gcShares = [];
    if (state.appliedGiftCards.length && !buyingGC) {
      var totalAvailCents = 0;
      for (var gi = 0; gi < state.appliedGiftCards.length; gi++) {
        totalAvailCents += Math.max(
          0,
          Math.round((Number(state.appliedGiftCards[gi].balance) || 0) * 100)
        );
      }
      gcDiscountCents = Math.min(maxCoverableCents, totalAvailCents);
      var dueAfterCardCents = maxCoverableCents - gcDiscountCents;
      if (dueAfterCardCents > 0 && dueAfterCardCents < 50) {
        gcDiscountCents = Math.max(0, maxCoverableCents - 50);
      }
      var leftToAlloc = gcDiscountCents;
      for (var si = 0; si < state.appliedGiftCards.length; si++) {
        var card = state.appliedGiftCards[si];
        var avail = Math.max(0, Math.round((Number(card.balance) || 0) * 100));
        var take = Math.min(avail, leftToAlloc);
        leftToAlloc -= take;
        gcShares.push({ code: card.code, balance: card.balance, applied: take / 100 });
      }
    }
    var gcDiscount = gcDiscountCents / 100;
    return {
      subtotal: sub,
      physicalSubtotal: physSub,
      shippingCost: shippingCost,
      gcDiscount: gcDiscount,
      gcShares: gcShares,
      buyingGiftCard: buyingGC,
      promoEnabled: promoEnabled,
      promoActive: promoActive,
      promoDiscount: promoDiscount,
      estimatedTotal: Math.max(0, (maxCoverableCents - gcDiscountCents) / 100)
    };
  }

  /* A re-render rebuilds the drawer's markup. One that lands while a shopper
     is typing (a promo re-check, the share notice timing out, a live count)
     must leave the field, its text and the caret where they were: the rest
     of a gift note went nowhere (live audit 2026-12-11). */
  function render() {
    var el = typeof document !== "undefined" ? document.activeElement : null;
    var typing =
      el && el.id && footEl && footEl.contains(el) && /^(text|textarea|email)$/.test(el.type);
    var value = typing && el.value;
    var from = typing && el.selectionStart;
    var to = typing && el.selectionEnd;
    renderDrawer();
    if (!typing) return;
    var again = document.getElementById(el.id);
    if (!again || again === el) return;
    again.value = value;
    focusQuietly(again);
    if (from !== null && again.setSelectionRange) again.setSelectionRange(from, to);
  }

  function appliedGiftCardBannerHTML(card, opts) {
    var buyingGC = !!(opts && opts.buyingGC);
    var showCheckoutNote = !!(opts && opts.showCheckoutNote);
    var share = opts && Number(opts.share) > 0 ? Number(opts.share) : 0;
    var balText = buyingGC
      ? tr(
          "cart.giftCardPaused",
          null,
          "Paused — gift cards cannot be used to buy another gift card."
        )
      : share > 0
        ? money(share) +
          " applied · " +
          tr(
            "tpl.cartCardLeft",
            { amount: money(card.balance) },
            money(card.balance) + " available"
          )
        : tr(
            "tpl.cartCardLeft",
            { amount: money(card.balance) },
            money(card.balance) + " available"
          );
    return (
      '<div class="yl-cart-giftcard-applied">' +
      '  <div class="yl-cart-giftcard-applied-info">' +
      '    <span class="yl-cart-giftcard-applied-code"><svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"></polyline><rect x="2" y="7" width="20" height="5"></rect><line x1="12" y1="22" x2="12" y2="7"></line><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"></path><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"></path></svg> ' +
      escapeHtml(card.code) +
      "</span>" +
      '    <span class="yl-cart-giftcard-applied-bal">' +
      balText +
      "</span>" +
      (showCheckoutNote
        ? '    <span class="yl-cart-giftcard-applied-note">Credit applies automatically at checkout</span>'
        : "") +
      "  </div>" +
      '  <button type="button" class="yl-cart-giftcard-remove" data-gc-code="' +
      escapeHtml(card.code) +
      '" aria-label="Remove gift card ' +
      escapeHtml(card.code) +
      '">Remove</button>' +
      "</div>"
    );
  }

  function renderDrawer() {
    ensureDrawer();
    if (seasonalNoticeEl) {
      var seasonalCfg =
        root.YL_CONTENT && root.YL_CONTENT.site && root.YL_CONTENT.site.seasonalNotice;
      if (seasonalCfg && seasonalCfg.enabled && seasonalCfg.showInCart && seasonalCfg.text) {
        var noticeText = escapeHtml(seasonalCfg.text);
        var noticeInner = seasonalCfg.link
          ? '<a href="' +
            escapeHtml(seasonalCfg.link) +
            '" class="yl-cart-seasonal-link">' +
            noticeText +
            "</a>"
          : noticeText;
        seasonalNoticeEl.innerHTML =
          '<div class="yl-cart-seasonal-content">' +
          '<svg class="yl-cart-icon yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg> ' +
          "<span>" +
          noticeInner +
          "</span>" +
          "</div>";
        seasonalNoticeEl.style.display = "block";
      } else {
        seasonalNoticeEl.innerHTML = "";
        seasonalNoticeEl.style.display = "none";
      }
    }
    if (dispatchEl) {
      var dispatchEnabled =
        !root.YL_CONTENT ||
        !root.YL_CONTENT.site ||
        root.YL_CONTENT.site.enableDispatchCountdown !== false;
      var dispatchHasPhysical = state.items.some(function (it) {
        return !shipsNothing(it);
      });
      if (dispatchEnabled && dispatchHasPhysical && calculateDispatchStatus) {
        var status = calculateDispatchStatus();
        dispatchEl.innerHTML =
          '<div class="yl-cart-dispatch-badge">' +
          '<svg class="yl-cart-icon yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg> ' +
          "<span>" +
          escapeHtml(status.message) +
          "</span>" +
          "</div>";
        dispatchEl.style.display = "block";
        if (dispatchLiveEl && status.message !== lastDispatchMessage) {
          lastDispatchMessage = status.message;
          dispatchLiveEl.textContent = status.message;
        }
      } else {
        dispatchEl.innerHTML = "";
        dispatchEl.style.display = "none";
        if (dispatchLiveEl && lastDispatchMessage !== "") {
          lastDispatchMessage = "";
          dispatchLiveEl.textContent = "";
        }
      }
    }
    if (!state.items.length) {
      if (milestonesEl) {
        milestonesEl.innerHTML = "";
        milestonesEl.style.display = "none";
      }
      /* An empty drawer used to be a dead end: the sentence and nothing to
         tap (2026-09-04 rendered audit, every viewport). On shop.html the
         shopper is already looking at the catalogue, so the way out is to
         close the drawer -- a link to /shop.html there would reload the page
         and throw away their filter and scroll position. Everywhere else
         (home, product pages, journal) it is a link to the shop. Same label
         both ways so the dictionary carries one key. */
      var emptyCta = onShopPage()
        ? '<button type="button" class="btn btn-outline btn-sm yl-cart-empty-cta" data-cart-action="close">Keep browsing</button>'
        : '<a class="btn btn-outline btn-sm yl-cart-empty-cta" href="/shop.html">Keep browsing</a>';
      var hasGC = state.appliedGiftCards.length > 0;
      var emptyActionsHTML = hasGC
        ? '<div class="yl-cart-empty-actions">' +
          '<a class="btn btn-primary btn-sm yl-cart-empty-cta yl-cart-empty-bestsellers" href="/shop.html?sort=bestsellers">Browse Bestsellers</a>' +
          emptyCta +
          "</div>"
        : emptyCta;
      var emptyGcHTML = hasGC
        ? state.appliedGiftCards
            .map(function (c) {
              return appliedGiftCardBannerHTML(c, { showCheckoutNote: true });
            })
            .join("")
        : "";
      itemsEl.innerHTML =
        '<div class="yl-cart-empty-state' +
        (hasGC ? " yl-cart-empty-state--with-gc" : "") +
        '">' +
        emptyGcHTML +
        (state.storageNotice
          ? '<p class="yl-cart-storage-notice">' + escapeHtml(state.storageNotice) + "</p>"
          : "") +
        '<p class="yl-cart-empty">Your cart is empty.</p>' +
        emptyActionsHTML +
        "</div>";
      if (hasGC) {
        Array.prototype.forEach.call(itemsEl.querySelectorAll(GC_REMOVE), function (btn) {
          btn.addEventListener("click", function () {
            var targetCode = btn.getAttribute("data-gc-code");
            state.appliedGiftCards = targetCode
              ? state.appliedGiftCards.filter(function (c) {
                  return c && c.code !== targetCode;
                })
              : [];
            save();
            render();
            if (itemsEl) focusQuietly(itemsEl.querySelector(".yl-cart-empty-cta"));
            announce("Gift card removed");
          });
        });
      }
      /* Keep the Undo offer when the removed line was the LAST one. Clearing
         the footer here used to drop the "Removed ... Undo" notice exactly
         when a shopper had just lost their whole cart with one tap (verified
         live 2026-09-02 after the H1 fix shipped: two-line carts could undo,
         one-line carts could not). */
      footEl.innerHTML = state.undoItem
        ? '<div class="yl-cart-foot-scroll">' + undoNoticeHTML() + "</div>"
        : "";
      syncDockHeight();
      updateBadges();
      return;
    }

    var linesHTML = state.items
      .map(function (it) {
        var key = lineKey(it);
        var uPrice = unitPrice(it, state.items);
        var line = uPrice * it.qty;
        var variantText = it.variantLabel ? escapeHtml(it.variantLabel) : "";
        /* A gift card's "variant" is the Worker's price token ("Preset $42",
           see addItemFromButton), and the line printed it raw: "Variant:
           Preset $42". Say what it is. */
        var isGiftCardAmount =
          String(it.id) === GIFT_CARD_ID &&
          /^Preset \$\d+(?:\.\d{1,2})?$/.test(String(it.variantLabel || "").trim());
        /* What is actually IN this line. A gift set lists the size/scent
           picked for each member (live audit C1) and a build-your-own box
           lists its contents (live audit M9) -- the box used to read only
           "Build-Your-Own Box (3 items)", with the picker already reset, so
           there was no way to check what you had chosen. */
        var lineContents = "";
        var lineBundleChoices = normalizeBundleVariants(it.bundleVariants);
        if (it.id === "custom-box" && Array.isArray(it.boxProductIds)) {
          // Each product in the box, with the scent/size picked for it.
          lineContents = it.boxProductIds
            .map(function (pid) {
              var boxed = catalogProduct(pid);
              var picked = lineBundleChoices ? lineBundleChoices[pid] : "";
              return (boxed ? boxed.name : pid) + (picked ? " (" + picked + ")" : "");
            })
            .join(" · ");
        } else if (lineBundleChoices) {
          lineContents = Object.keys(lineBundleChoices)
            .map(function (pid) {
              var member = catalogProduct(pid);
              return (member ? member.name : pid) + ": " + lineBundleChoices[pid];
            })
            .join(" · ");
        }
        var activeRule = getActiveRuleForItem(it, state.items);
        var isDiscounted = !!activeRule;
        var baseUnitPrice =
          Math.round(Math.max(0, (Number(it.price) || 0) + (Number(it.variantDelta) || 0)) * 100) /
          100;

        var badgeLabel = "";
        if (isDiscounted) {
          var rawLabel =
            activeRule.label ||
            activeRule.minQuantity + "+ for " + money(activeRule.unitPrice) + " applied";
          badgeLabel = tr(
            "tpl.cartTier",
            { min: activeRule.minQuantity, price: money(activeRule.unitPrice) },
            rawLabel.indexOf("applied") !== -1
              ? rawLabel
              : rawLabel.replace(/\s*(each|ea)$/i, "") + " applied"
          );
        }

        /* --hide is a border/divider token; as text colour it rendered these
           two lines at roughly 2:1 against the drawer. --paper-dim is the
           site's muted *text* token and clears AA. */
        var recipientText = it.giftRecipientEmail
          ? '<span class="yl-cart-recipient" style="display:block; font-size:0.75rem; color:var(--paper-dim);">' +
            escapeHtml(
              tr(
                "tpl.cartRecipient",
                { email: it.giftRecipientEmail },
                "For: " + it.giftRecipientEmail
              )
            ) +
            "</span>"
          : "";

        var productHref = "";
        if (it.id && String(it.id).indexOf(TICKET_ID_PREFIX) === 0) {
          productHref = "/events.html";
        } else if (
          it.id &&
          it.id !== "custom-box" &&
          String(it.id).indexOf("bundle-") !== 0 &&
          catalogProduct(it.id)
        ) {
          productHref = "/products/" + encodeURIComponent(it.id) + ".html";
        }
        var titleHtml = productHref
          ? '<a class="yl-cart-name yl-cart-name-link" href="' +
            escapeAttr(productHref) +
            '">' +
            escapeHtml(it.name) +
            "</a>"
          : '<span class="yl-cart-name">' + escapeHtml(it.name) + "</span>";

        return (
          '<div class="yl-cart-line yl-cart-item">' +
          '<img class="yl-cart-thumb" src="' +
          escapeAttr(rootRelativeImage(it.image)) +
          '" alt="" width="60" height="60" loading="lazy">' +
          '<div class="yl-cart-details">' +
          '<div class="yl-cart-title-row">' +
          titleHtml +
          '<button type="button" class="yl-cart-remove" data-cart-action="remove" data-key="' +
          escapeAttr(key) +
          '" aria-label="Remove item">' +
          '<svg class="yl-cart-icon yl-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>' +
          "</button>" +
          "</div>" +
          (variantText
            ? '<span class="yl-cart-variant">' +
              (isGiftCardAmount
                ? escapeHtml(
                    tr(
                      "tpl.cartGiftCardAmount",
                      { amount: money(uPrice) },
                      "Amount: " + money(uPrice)
                    )
                  )
                : tr("tpl.cartVariant", { variant: variantText }, "Variant: " + variantText)) +
              "</span>"
            : "") +
          (lineContents
            ? '<span class="yl-cart-variant yl-cart-line-contents">' +
              escapeHtml(lineContents) +
              "</span>"
            : "") +
          (recipientText || "") +
          (isDiscounted
            ? '<span class="yl-cart-badge" style="display:inline-block; font-size:0.72rem; color:var(--whiskey); font-weight:600; margin-top:2px;">' +
              escapeHtml(badgeLabel) +
              "</span>"
            : "") +
          '<div class="yl-cart-actions-row">' +
          '<div class="yl-cart-qty-pill">' +
          '<button type="button" data-cart-action="dec" data-key="' +
          escapeAttr(key) +
          '" aria-label="Decrease quantity">-</button>' +
          '<span class="yl-cart-qty-val">' +
          escapeHtml(it.qty) +
          "</span>" +
          '<button type="button" data-cart-action="inc" data-key="' +
          escapeAttr(key) +
          '" aria-label="Increase quantity"' +
          /* aria-disabled, not disabled: a disabled button cannot hold the
             focus it was just pressed with, which sent a keyboard user's
             next Enter to "-" and walked the quantity back down. */
          (atLineCap(it) ? ' aria-disabled="true"' : "") +
          ">+</button>" +
          "</div>" +
          '<div class="yl-cart-price-block">' +
          (isDiscounted
            ? '<div style="display:flex; align-items:baseline; gap:4px; justify-content:flex-end;"><s style="color:var(--paper-dim); font-size:0.85em;">' +
              money(baseUnitPrice * it.qty) +
              '</s><span class="yl-cart-line-total">' +
              money(line) +
              "</span></div>"
            : '<span class="yl-cart-line-total">' + money(line) + "</span>") +
          (it.qty > 1 || isDiscounted
            ? '<span class="yl-cart-unit-price">' +
              tr("tpl.cartEach", { price: money(uPrice) }, money(uPrice) + " ea") +
              "</span>"
            : "") +
          "</div>" +
          "</div>" +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    var sub = subtotal(state.items);
    var physSub = physicalSubtotal(state.items);
    /* A gift-card-only cart has nothing to ship: no milestone bar, no
       pickup toggle, no dispatch countdown (verify-B H-5). */
    var hasPhysical = state.items.some(function (it) {
      return !shipsNothing(it);
    });
    /* The free pocket salve the Worker adds at checkout, as the last line of
       the order it belongs to. Deliberately NOT a .yl-cart-line: it has no
       quantity, no remove button and no key, and nothing that counts or
       walks the shopper's own lines should ever see it. */
    var freeGift = hasPhysical ? freeGiftFor(physSub) : null;
    var freeGiftHTML = "";
    if (freeGift) {
      freeGiftHTML =
        '<div class="yl-cart-gift-line">' +
        '<span class="yl-cart-thumb yl-cart-gift-thumb" aria-hidden="true">' +
        '<svg class="yl-cart-icon" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"></rect><path d="M12 8v13"></path><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"></path><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 4.8 0 0 1 12 8a4.8 4.8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5Z"></path></svg>' +
        "</span>" +
        '<div class="yl-cart-details">' +
        '<span class="yl-cart-name">' +
        escapeHtml(freeGift.name) +
        "</span>" +
        '<span class="yl-cart-variant">' +
        escapeHtml(tr("cart.freeGiftNote", null, "Added to your order at checkout.")) +
        "</span>" +
        "</div>" +
        '<span class="yl-cart-line-total yl-cart-gift-price">' +
        escapeHtml(tr("cart.shippingFree", null, "Free")) +
        "</span>" +
        "</div>";
    }
    itemsEl.innerHTML = linesHTML + freeGiftHTML;
    var milestoneStatus = calculateMilestoneStatus(
      physSub,
      getShippingMilestones(),
      state.isPickup
    );
    var shipHTML = "";
    if (milestoneStatus.message && hasPhysical) {
      var pinsHTML = "";
      if (milestoneStatus.milestones && milestoneStatus.maxThreshold > 0) {
        pinsHTML = milestoneStatus.milestones
          .map(function (m) {
            var pinPos = Math.min(
              100,
              Math.max(0, (m.threshold / milestoneStatus.maxThreshold) * 100)
            );
            var isShippingMilestone =
              m.icon === "truck" || /shipping/i.test(String(m.reward || ""));
            var isReached = (state.isPickup && isShippingMilestone) || physSub >= m.threshold;
            var pinIcon =
              m.icon === "gift"
                ? '<svg class="yl-cart-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"></rect><path d="M12 8v13"></path><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"></path><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 4.8 0 0 1 12 8a4.8 4.8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5Z"></path></svg>'
                : m.icon === "sparkle"
                  ? '<svg class="yl-cart-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"></path></svg>'
                  : m.icon === "heart"
                    ? '<svg class="yl-cart-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"></path></svg>'
                    : '<svg class="yl-cart-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"></path><circle cx="7" cy="18" r="2"></circle><circle cx="17" cy="18" r="2"></circle><path d="M15 18H9"></path><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14v10Z"></path></svg>';
            var shortLabel = String(m.reward || "")
              .replace(/^Free\s+Tracked\s+Shipping$/i, "Free shipping")
              .replace(/^Free\s+Handcrafted\s+/i, "Free ");
            return (
              '<div class="yl-cart-milestone-pin' +
              (isReached ? " is-reached" : "") +
              '" style="left:' +
              pinPos.toFixed(2) +
              '%" title="' +
              escapeHtml(m.reward) +
              '">' +
              pinIcon +
              "<span>$" +
              m.threshold +
              "</span>" +
              (shortLabel
                ? '<span class="yl-cart-milestone-label">' + escapeHtml(shortLabel) + "</span>"
                : "") +
              "</div>"
            );
          })
          .join("");
      }

      var headerIcon = state.isPickup
        ? '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>'
        : milestoneStatus.isAllUnlocked
          ? '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>'
          : milestoneStatus.nextMilestone && milestoneStatus.nextMilestone.icon === "gift"
            ? '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"></rect><path d="M12 8v13"></path><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"></path><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 4.8 0 0 1 12 8a4.8 4.8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5Z"></path></svg>'
            : '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"></path><circle cx="7" cy="18" r="2"></circle><circle cx="17" cy="18" r="2"></circle><path d="M15 18H9"></path><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14v10Z"></path></svg>';

      shipHTML =
        '<div class="yl-cart-milestones yl-cart-ship" role="progressbar" aria-valuenow="' +
        physSub +
        '" aria-valuemin="0" aria-valuemax="' +
        milestoneStatus.maxThreshold +
        '" aria-label="Shipping and reward milestones">' +
        '<div class="yl-cart-milestones-msg yl-cart-ship-msg">' +
        headerIcon +
        " " +
        escapeHtml(milestoneStatus.message) +
        "</div>" +
        '<div class="yl-cart-milestones-track yl-cart-ship-bar">' +
        '<div class="yl-cart-milestones-fill" style="width:' +
        milestoneStatus.progressPercent +
        '%"></div>' +
        pinsHTML +
        "</div>" +
        "</div>";
    }
    if (milestonesEl) {
      milestonesEl.innerHTML = shipHTML;
      milestonesEl.style.display = shipHTML ? "block" : "none";
    }

    var siteCfg = (root.YL_CONTENT && root.YL_CONTENT.site) || {};
    var enableGiftOrders = siteCfg.enableGiftOrders !== false;
    var enableShareCart = siteCfg.enableShareCart !== false;

    /* Nothing credits Alt-Points and nothing redeems them: the earn promise
       ("You'll earn 36 Alt-Points with this order!") was never kept, and the
       redeem buttons called an endpoint that has been deleted. Both are gone.
       The wallet balance stays visible so anyone holding points can still see
       them, and the helpers stay exported. */
    var loyalty = getLoyaltyConfig();
    var loyaltyHTML = "";
    if (loyalty.enabled) {
      var walletBalance = getWalletPoints();
      loyaltyHTML =
        '<div class="yl-cart-loyalty-card">' +
        '  <div class="yl-cart-wallet-block">' +
        '    <div class="yl-cart-wallet-header">' +
        '      <span class="yl-cart-wallet-title">' +
        escapeHtml(loyalty.name) +
        " Wallet:</span>" +
        '      <span class="yl-cart-wallet-balance" id="yl-loyalty-wallet-balance"><strong>' +
        walletBalance +
        "</strong> " +
        escapeHtml(loyalty.name) +
        "</span>" +
        "    </div>" +
        "  </div>" +
        "</div>";
    }

    var pickupHTML = "";
    if (
      !root.YL_CONTENT ||
      !root.YL_CONTENT.site ||
      root.YL_CONTENT.site.enableLocalPickup !== false
    ) {
      var eventsLoaded = !!(root.YL_EVENTS && Array.isArray(root.YL_EVENTS.upcoming));
      var upcomingEvts = upcomingPickupEvents();

      if (eventsLoaded && !upcomingEvts.length) {
        state.isPickup = false;
        state.pickupMarket = "";
      } else {
        /* Resolve the selected market first: the option list marks its selection
           from state.pickupMarket, so defaulting afterwards rendered a list with
           nothing selected while state claimed a market. */
        if (!state.pickupMarket) {
          /* Default to the first open market, not a ticketed workshop: a
             private, ticket-only evening was the pre-selected pickup spot
             for anyone who just ticked the box (2026-12 audit). A workshop
             is still on the list for a ticket holder to pick. */
          var openMarket =
            upcomingEvts.filter(function (evt) {
              return evt && !evt.ticketUrl && typeof evt.price !== "number";
            })[0] || upcomingEvts[0];
          state.pickupMarket = openMarket ? pickupLabelFor(openMarket) : FALLBACK_PICKUP_LABEL;
        }

        /* Value: the canonical label. Text: the market and its date (see
           pickupOptionText). The day, hours and town of whichever market is
           selected go in the detail line under the select. */
        var selectedPickupEvt = null;
        var optionsHTML = upcomingEvts
          .map(function (evt) {
            var label = pickupLabelFor(evt);
            if (state.pickupMarket === label) selectedPickupEvt = evt;
            return (
              '<option value="' +
              escapeAttr(label) +
              '"' +
              (state.pickupMarket === label ? " selected" : "") +
              ">" +
              escapeHtml(pickupOptionText(evt)) +
              "</option>"
            );
          })
          .join("");
        /* With nothing chosen yet the browser shows the first option, so
           that is the market the detail line describes. */
        var pickupDetail = pickupDetailFor(selectedPickupEvt || upcomingEvts[0] || null);

        if (!optionsHTML) {
          optionsHTML =
            '<option value="' +
            escapeAttr(FALLBACK_PICKUP_LABEL) +
            '" selected>' +
            escapeHtml(FALLBACK_PICKUP_LABEL) +
            "</option>";
        }

        pickupHTML =
          '<div class="yl-cart-pickup-wrap' +
          (state.isPickup ? " is-active" : "") +
          '">' +
          '  <label class="yl-cart-pickup-label" for="yl-cart-pickup-checkbox">' +
          '    <input type="checkbox" name="pickup" id="yl-cart-pickup-checkbox"' +
          (state.isPickup ? " checked" : "") +
          "    >" +
          '    <span class="yl-cart-pickup-custom-check" aria-hidden="true"></span>' +
          '    <div class="yl-cart-pickup-text">' +
          '      <span class="yl-cart-pickup-title">Local Market Pick-up (Free)</span>' +
          '      <span class="yl-cart-pickup-sub">Skip shipping &amp; collect at our next market booth</span>' +
          "    </div>" +
          "  </label>" +
          '  <div id="yl-cart-pickup-select-container" class="yl-cart-pickup-select-container"' +
          (state.isPickup ? ' style="display: block;"' : ' style="display: none;"') +
          "  >" +
          '    <label for="yl-cart-pickup-select" class="yl-cart-pickup-select-label">Choose Upcoming Market Location:</label>' +
          '    <div class="yl-cart-select-wrap">' +
          '      <select id="yl-cart-pickup-select" name="pickup_location" class="yl-cart-pickup-select" aria-describedby="yl-cart-pickup-detail">' +
          optionsHTML +
          "      </select>" +
          "    </div>" +
          '    <p class="yl-cart-pickup-detail" id="yl-cart-pickup-detail">' +
          '<span class="yl-cart-pickup-when">' +
          escapeHtml(pickupDetail.when) +
          "</span> " +
          '<span class="yl-cart-pickup-where">' +
          escapeHtml(pickupDetail.where) +
          "</span>" +
          "</p>" +
          "  </div>" +
          "</div>";
      }
    }

    var volumeNudgesHTML;
    var allRules = getVolumePricingRules();
    var nudgeMessages = [];
    for (var rIdx = 0; rIdx < allRules.length; rIdx++) {
      var rule = allRules[rIdx];
      var count = ruleQualifyingCount(rule, state.items);
      var minQ = typeof rule.minQuantity === "number" ? rule.minQuantity : 2;
      /* Both of these come from products.json shop.volumePricing, which is
         CMS-editable, so they are untrusted text like any other content
         field -- not markup. */
      var catNoun =
        rule.category === "salves"
          ? tr("cart.catSalve", null, "salve")
          : rule.category === "soaks"
            ? tr("cart.catSoak", null, "soak")
            : escapeHtml(rule.category);
      var variantPart = rule.qualifyingVariant ? escapeHtml(rule.qualifyingVariant) + " " : "";
      var priceFormatted = money(rule.unitPrice);

      if (count > 0 && count < minQ) {
        var needed = minQ - count;
        var pluralUnit =
          minQ === 2
            ? tr("cart.both", null, "both")
            : tr("tpl.allN", { n: String(minQ) }, "all " + minQ);
        nudgeMessages.push(
          '<div class="yl-cart-salve-nudge"><svg class="yl-cart-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"></path><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"></path></svg> <strong>' +
            escapeHtml(tr("cart.mixMatchLabel", null, "Mix & Match:")) +
            "</strong> " +
            escapeHtml(
              tr(
                "tpl.mixMatchNeed",
                {
                  needed: String(needed),
                  item: variantPart + catNoun,
                  all: pluralUnit,
                  price: priceFormatted
                },
                "Add " +
                  needed +
                  " more " +
                  variantPart +
                  catNoun +
                  " to get " +
                  pluralUnit +
                  " for " +
                  priceFormatted +
                  " each!"
              )
            ) +
            "</div>"
        );
      } else if (count >= minQ) {
        /* Name the NEXT perk, whatever it is: once the $40 tier is reached
           this line kept saying "for FREE SHIPPING!" while the meter beside
           it was already counting toward the free pocket salve. */
        var nextPerk =
          milestoneStatus.nextMilestone && milestoneStatus.nextMilestone.reward
            ? milestoneStatus.nextMilestone.reward
            : tr("cart.freeShippingLower", null, "free shipping");
        var shipExtra =
          milestoneStatus.remaining > 0 && !state.isPickup && milestoneStatus.maxThreshold > 0
            ? " · " +
              tr(
                "tpl.mixMatchNext",
                { amount: money(milestoneStatus.remaining), perk: nextPerk },
                "Add " + money(milestoneStatus.remaining) + " for " + nextPerk + "!"
              )
            : "";
        nudgeMessages.push(
          '<div class="yl-cart-salve-nudge yl-cart-salve-nudge-active"><svg class="yl-cart-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg> <strong>' +
            escapeHtml(tr("cart.mixMatchLabel", null, "Mix & Match:")) +
            "</strong> " +
            escapeHtml(
              tr(
                "tpl.mixMatchApplied",
                { price: priceFormatted, item: variantPart + catNoun },
                priceFormatted + "/ea " + variantPart + catNoun + " volume tier applied!"
              ) + shipExtra
            ) +
            "</div>"
        );
      }
    }
    volumeNudgesHTML = nudgeMessages.join("");

    /* The note is "for the packing slip", and a cart of gift cards or
       workshop tickets has no parcel to put one in. (A gift card carries its
       own message to its recipient.) The tick itself is kept in state, so
       adding something that ships brings it back as the shopper left it. */
    var giftOrderHTML = "";
    if (enableGiftOrders && hasPhysical) {
      giftOrderHTML =
        '<div class="yl-cart-giftorder-wrap">' +
        '  <label class="yl-cart-giftorder-label" for="yl-cart-giftorder-checkbox">' +
        '    <input type="checkbox" id="yl-cart-giftorder-checkbox" name="gift_order"' +
        (state.isGiftOrder ? " checked" : "") +
        "    >" +
        '    <span class="yl-cart-giftorder-custom-check" aria-hidden="true"></span>' +
        '    <span class="yl-cart-giftorder-title"><svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"></polyline><rect x="2" y="7" width="20" height="5"></rect><line x1="12" y1="22" x2="12" y2="7"></line><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"></path><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"></path></svg> This order is a gift</span>' +
        "  </label>" +
        '  <div class="yl-cart-giftmessage-container"' +
        (state.isGiftOrder ? ' style="display: block;"' : ' style="display: none;"') +
        "  >" +
        '    <textarea id="yl-cart-giftmessage-input" name="gift_message" class="yl-cart-giftmessage-input" placeholder="Add a free gift note for the packing slip (Max 500 characters)..." maxlength="500" rows="2" aria-label="Gift note message">' +
        escapeHtml(state.giftMessage || "") +
        "</textarea>" +
        "  </div>" +
        "</div>";
    }

    var totals = cartTotals();
    var shippingCost = totals.shippingCost;
    var gcShares = totals.gcShares || [];
    var buyingGC = totals.buyingGiftCard;
    var enablePromoCodes = totals.promoEnabled;
    var promoDiscount = totals.promoDiscount;
    var estimatedTotal = totals.estimatedTotal;
    if (totals.promoActive) schedulePromoRevalidate();

    var gcIcon =
      '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"></polyline><rect x="2" y="7" width="20" height="5"></rect><line x1="12" y1="22" x2="12" y2="7"></line><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"></path><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"></path></svg>';
    var gcRowsHTML = state.appliedGiftCards
      .map(function (card, idx) {
        return appliedGiftCardBannerHTML(card, {
          buyingGC: buyingGC,
          share: gcShares[idx] ? gcShares[idx].applied : 0
        });
      })
      .join("");
    var gcFormHTML =
      state.appliedGiftCards.length < MAX_GIFT_CARDS
        ? '<button type="button" class="yl-cart-giftcard-toggle" aria-expanded="' +
          (state.giftCardOpen ? "true" : "false") +
          '">' +
          gcIcon +
          (state.appliedGiftCards.length ? " Add another gift card" : " Add gift card") +
          "</button>" +
          (!state.appliedGiftCards.length || state.giftCardOpen
            ? '<div class="yl-cart-giftcard-form"' +
              (state.giftCardOpen ? ' style="display: flex;"' : ' style="display: none;"') +
              ">" +
              '  <div class="yl-cart-giftcard-input-row">' +
              '    <input type="text" id="yl-cart-giftcard-input" name="gift_card_code" class="yl-cart-giftcard-input" placeholder="YALL-XXXX-XXXX-XXXX" maxlength="24" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Gift card code" value="' +
              escapeHtml(state.giftCardDraft || "") +
              '"' +
              (state.giftCardError
                ? ' aria-invalid="true" aria-describedby="yl-cart-giftcard-msg"'
                : "") +
              ">" +
              '    <button type="button" class="yl-cart-giftcard-btn"' +
              (state.giftCardLoading ? " disabled" : "") +
              ">" +
              (state.giftCardLoading ? "Checking…" : "Apply") +
              "</button>" +
              "  </div>" +
              (state.giftCardError
                ? '  <div class="yl-cart-giftcard-msg" id="yl-cart-giftcard-msg" role="alert">' +
                  escapeHtml(state.giftCardError) +
                  "</div>"
                : "") +
              "</div>"
            : "")
        : "";
    var giftCardHTML = '<div class="yl-cart-giftcard-wrap">' + gcRowsHTML + gcFormHTML + "</div>";

    var promoHTML = enablePromoCodes ? promoSectionHTML(siteCfg, promoDiscount) : "";
    var codesHTML = '<div class="yl-cart-codes">' + giftCardHTML + promoHTML + "</div>";

    var gcDiscountLinesHTML = gcShares
      .filter(function (s) {
        return s.applied > 0;
      })
      .map(function (s) {
        return (
          '<div class="yl-cart-discount-line"><span>' +
          tr("cart.giftCardDiscount", null, "Gift Card Discount") +
          " (" +
          escapeHtml(s.code) +
          ")</span><strong>-" +
          money(s.applied) +
          "</strong></div>"
        );
      })
      .join("");
    var breakdownHTML =
      '<div class="yl-cart-breakdown">' +
      '<div class="yl-cart-subtotal"><span>Subtotal</span><strong>' +
      money(sub) +
      "</strong></div>" +
      '<div class="yl-cart-subtotal yl-cart-total-shipping"><span>Shipping</span><strong>' +
      (shippingCost > 0 ? money(shippingCost) : escapeHtml(tr("cart.shippingFree", null, "Free"))) +
      "</strong></div>" +
      (promoDiscount > 0
        ? '<div class="yl-cart-discount-line yl-cart-promo-line"><span>' +
          escapeHtml(
            tr(
              "tpl.promoDiscountLine",
              { code: state.appliedPromo.code },
              "Promo code (" + state.appliedPromo.code + ")"
            )
          ) +
          "</span><strong>-" +
          money(promoDiscount) +
          "</strong></div>"
        : "") +
      gcDiscountLinesHTML +
      "</div>";
    /* "Total Due" promised a final number this page cannot know: sales tax
       is calculated by Stripe against the address collected at checkout. */
    var estimatedTotalHTML =
      '<div class="yl-cart-subtotal yl-cart-total-due"><span>Estimated total (before tax)</span><strong>' +
      money(estimatedTotal) +
      "</strong></div>";

    var shareCartHTML = "";
    if (enableShareCart) {
      shareCartHTML =
        '<div class="yl-cart-share-wrap">' +
        /* No aria-label: "Share cart link" hid the visible "Share Cart with
           Friend" (and the "copied" notice that replaces it) from anyone
           using voice control, which addresses a button by what it shows
           (WCAG 2.5.3; axe label-content-name-mismatch, surfaced once the
           footer had room to show this button). */
        '  <button type="button" class="yl-cart-share-btn">' +
        '    <svg class="yl-cart-icon yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" y1="2" x2="12" y2="15"></line></svg> ' +
        (state.shareCartNotice || "Share Cart with Friend") +
        "  </button>" +
        "</div>";
    }

    var storageNoticeHTML = state.storageNotice
      ? '<p class="yl-cart-storage-notice">' + escapeHtml(state.storageNotice) + "</p>"
      : state.undoItem
        ? undoNoticeHTML()
        : "";

    /* Two regions. `.yl-cart-foot-scroll` holds everything a shopper scrolls
       to, in the order a shopper decides things: what changes the price
       (codes, pick-up), then the gift note, then what is on offer (the
       shipping meter, upsells, rewards), then Share Cart and the fine print.
       `.yl-cart-foot-dock` holds only what must never scroll away: the money
       (Subtotal, Shipping, discounts, the estimated total) and Checkout, plus
       a transient storage/undo notice and a checkout error. The dock once
       carried Share Cart and the note too -- ~289px pinned inside a footer
       capped at 62dvh -- which left the scroll area 12px tall on a landscape
       phone and 49px on an iPhone SE, so pick-up, the gift note and both code
       fields were effectively unreachable (red team, 2026-10-09). Nothing
       interactive belongs in it except Checkout and Undo. cart.css gives the
       scroll area a floor on a desktop-sized drawer; on a phone it drops the
       split entirely for one drawer-wide scroller with the dock pinned. */
    var trustBadgesHTML =
      '<div class="yl-cart-trust-badges" role="group" aria-label="Accepted payment methods">' +
      '<span class="yl-pay-badge">Apple Pay</span>' +
      '<span class="yl-pay-badge">Google Pay</span>' +
      '<span class="yl-pay-badge">Link</span>' +
      '<span class="yl-pay-badge">Cards</span>' +
      '<span class="yl-pay-trust-copy">Secure checkout via Stripe</span>' +
      "</div>";

    var activeOpts = [];
    if (state.appliedGiftCards.length) {
      activeOpts.push(
        state.appliedGiftCards.length > 1
          ? "Gift cards (" + state.appliedGiftCards.length + ")"
          : "Gift card"
      );
    }
    if (state.appliedPromo) activeOpts.push("Promo");
    if (state.isGiftOrder || (state.giftMessage && state.giftMessage.trim())) {
      activeOpts.push("Gift");
    }
    if (hasPhysical && state.isPickup) activeOpts.push("Pickup");
    var hasActiveOption =
      activeOpts.length > 0 || state.giftCardOpen || state.promoOpen || !!state.shareCartNotice;
    var optionsExpanded = state.optionsOpen === null ? hasActiveOption : !!state.optionsOpen;
    var orderOptionsHTML =
      '<div class="yl-cart-options-wrap' +
      (optionsExpanded ? " is-open" : "") +
      '">' +
      '<button type="button" class="yl-cart-options-toggle" aria-expanded="' +
      (optionsExpanded ? "true" : "false") +
      '" aria-controls="yl-cart-options-panel">' +
      '<span class="yl-cart-options-head">' +
      '<span class="yl-cart-options-title">Order options &amp; codes</span>' +
      '<span class="yl-cart-options-sub">Gift card, promo, gift note, pickup, share</span>' +
      "</span>" +
      (activeOpts.length
        ? '<span class="yl-cart-options-badge">' + escapeHtml(activeOpts.join(" · ")) + "</span>"
        : "") +
      '<svg class="yl-cart-icon yl-cart-options-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>' +
      "</button>" +
      '<div class="yl-cart-options-panel" id="yl-cart-options-panel"' +
      (optionsExpanded ? "" : " hidden") +
      ">" +
      codesHTML +
      (hasPhysical ? pickupHTML : "") +
      giftOrderHTML +
      shareCartHTML +
      "</div>" +
      "</div>";

    var savedFootScroll = captureFootScroll();
    footEl.innerHTML =
      '<div class="yl-cart-foot-scroll">' +
      orderOptionsHTML +
      volumeNudgesHTML +
      upsellHTML() +
      loyaltyHTML +
      '<p class="yl-cart-note">Shipping &amp; sales tax finalized at checkout.</p>' +
      "</div>" +
      '<div class="yl-cart-foot-dock">' +
      storageNoticeHTML +
      breakdownHTML +
      estimatedTotalHTML +
      /* A checkout error goes HERE, above the button. It used to be appended
         after it, which grew the dock upward and moved Checkout 69px out
         from under the finger that had just pressed it. */
      '<div class="yl-cart-error-slot"></div>' +
      '<button type="button" class="btn btn-primary btn-block yl-cart-checkout"' +
      (checkoutInFlight || checkoutPhase === "redirecting" ? " disabled" : "") +
      ">" +
      escapeHtml(checkoutButtonLabel()) +
      "</button>" +
      '<div class="yl-cart-express-slot" hidden></div>' +
      trustBadgesHTML +
      "</div>";
    restoreFootScroll(savedFootScroll);
    syncDockHeight();
    lastExpressCtx = { footEl: footEl, hasPhysical: hasPhysical, totalDue: estimatedTotal };
    syncCartExpressCheckout();

    var optionsToggleBtn = footEl.querySelector(".yl-cart-options-toggle");
    if (optionsToggleBtn) {
      optionsToggleBtn.addEventListener("click", function () {
        state.optionsOpen = !optionsExpanded;
        render();
        restoreFooterFocus(".yl-cart-options-toggle");
      });
    }

    var checkoutBtn = footEl.querySelector(".yl-cart-checkout");
    if (checkoutBtn) {
      /* A render triggered while the checkout request is still in flight (a
         cross-tab storage event, a quantity change) used to hand back a fresh,
         enabled Checkout button -- a second click then opened a second Stripe
         session for the same cart. The disabled state belongs to the request,
         so re-apply it on every render, not just at click time. */
      syncCheckoutButton();
      checkoutBtn.addEventListener("click", checkout);
    }

    /* The promo box borrows the gift card box's classes for its looks, so
       ".yl-cart-giftcard-btn" alone matches BOTH Apply buttons -- and once a
       gift card was applied (its own form gone) it matched only the promo
       one, which then ran a gift-card lookup on the promo code as well. The
       GC_* selectors name the gift card's own controls and nothing else. */
    var gcToggleBtn = footEl.querySelector(GC_TOGGLE);
    if (gcToggleBtn) {
      gcToggleBtn.addEventListener("click", function () {
        state.giftCardOpen = !state.giftCardOpen;
        state.giftCardError = "";
        render();
        /* Open: into the box. Closed: back on the toggle that was pressed,
           which the render replaced. */
        restoreFooterFocus(state.giftCardOpen ? GC_INPUT : GC_TOGGLE);
      });
    }

    var gcApplyBtn = footEl.querySelector(GC_APPLY);
    var gcInput = footEl.querySelector(GC_INPUT);
    /* Every path through here re-renders, and every render replaces the
       field. A refused or mistyped code therefore came back as an EMPTY box
       with focus on <body>: retype all nineteen characters, after finding
       the field again. The draft keeps what was typed and focus goes back to
       the box on each error (and stays in the form while the card is being
       checked, when Apply is disabled and cannot hold it). */
    function doApplyGC() {
      if (!gcInput) return;
      state.giftCardDraft = String(gcInput.value || "");
      var code = state.giftCardDraft.trim().toUpperCase();
      if (!code) {
        state.giftCardError = tr("cart.giftCardEnterCode", null, "Please enter a gift card code.");
        render();
        restoreFooterFocus(GC_INPUT);
        return;
      }
      var alreadyApplied = state.appliedGiftCards.some(function (c) {
        return c.code === code;
      });
      if (!alreadyApplied && state.appliedGiftCards.length >= MAX_GIFT_CARDS) {
        state.giftCardError = "You can apply up to " + MAX_GIFT_CARDS + " gift cards per order.";
        render();
        restoreFooterFocus(GC_INPUT);
        return;
      }
      state.giftCardLoading = true;
      state.giftCardError = "";
      render();
      restoreFooterFocus(GC_INPUT);
      checkGiftCardBalance(code)
        .then(function (data) {
          state.giftCardLoading = false;
          var hadFocus = focusIsIn(GC_WRAP);
          if (applyGiftCard(data)) {
            state.giftCardDraft = "";
            if (hadFocus) restoreFooterFocus(GC_REMOVE);
          } else {
            state.giftCardError = serverErrorCopy(
              data && data.errorCode,
              data && data.errorParams,
              (data && data.error) ||
                tr("cart.giftCardNotFoundShort", null, "Gift card code not found or exhausted.")
            );
            render();
            if (hadFocus) restoreFooterFocus(GC_INPUT);
          }
        })
        .catch(function (err) {
          state.giftCardLoading = false;
          var hadFocus = focusIsIn(GC_WRAP);
          state.giftCardError =
            (err && err.message) ||
            tr("cart.giftCardCheckFailed", null, "Could not check gift card balance.");
          render();
          if (hadFocus) restoreFooterFocus(GC_INPUT);
        });
    }

    if (gcApplyBtn) {
      gcApplyBtn.addEventListener("click", doApplyGC);
    }
    if (gcInput) {
      gcInput.addEventListener("input", function () {
        state.giftCardDraft = gcInput.value || "";
      });
      gcInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          doApplyGC();
        }
      });
    }

    var gcRemoveBtns = footEl.querySelectorAll(GC_REMOVE);
    for (var ri = 0; ri < gcRemoveBtns.length; ri++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var codeToRemove = btn.getAttribute("data-gc-code");
          if (codeToRemove) {
            state.appliedGiftCards = state.appliedGiftCards.filter(function (c) {
              return c.code !== codeToRemove;
            });
          } else {
            state.appliedGiftCards = [];
          }
          save();
          render();
          restoreFooterFocus(GC_TOGGLE);
          announce("Gift card removed");
        });
      })(gcRemoveBtns[ri]);
    }

    bindPromoControls();

    var giftOrderCb = footEl.querySelector("#yl-cart-giftorder-checkbox");
    var giftMsgInput = footEl.querySelector("#yl-cart-giftmessage-input");
    if (giftOrderCb) {
      giftOrderCb.addEventListener("change", function () {
        state.isGiftOrder = giftOrderCb.checked;
        state.optionsOpen = true;
        save();
        render();
        restoreFooterFocus("#yl-cart-giftorder-checkbox");
        announce(
          state.isGiftOrder ? "Gift order on. A gift note can be added below." : "Gift order off."
        );
      });
    }
    if (giftMsgInput) {
      giftMsgInput.addEventListener("input", function () {
        state.giftMessage = giftMsgInput.value.slice(0, 500);
        save();
      });
    }

    var shareBtn = footEl.querySelector(".yl-cart-share-btn");
    if (shareBtn) {
      shareBtn.addEventListener("click", function () {
        var url = generateShareCartUrl(state.items);
        /* Fired here, on the click, rather than in the clipboard .then below:
           the link is produced either way -- when navigator.clipboard is
           missing (any insecure context, some webviews) the fallback prompt()
           shows the shopper the same URL to copy by hand. Hooking only the
           clipboard branch would have counted the good browsers and silently
           ignored the rest. The item count only; the share URL encodes the
           cart contents and is not reported. */
        track("Cart Shared", { itemCount: totalCount(state.items) });
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard
            .writeText(url)
            .catch(function () {
              prompt("Copy your cart share link:", url);
            })
            .then(function () {
              state.shareCartNotice = "Link Copied to Clipboard!";
              render();
              announce("Cart share link copied to clipboard");
              setTimeout(function () {
                state.shareCartNotice = "";
                render();
              }, 3000);
            });
        } else {
          prompt("Copy your cart share link:", url);
        }
      });
    }

    var pickupCb = footEl.querySelector("#yl-cart-pickup-checkbox");
    var pickupSelect = footEl.querySelector("#yl-cart-pickup-select");
    var pickupContainer = footEl.querySelector("#yl-cart-pickup-select-container");

    if (pickupCb) {
      pickupCb.addEventListener("change", function () {
        state.isPickup = pickupCb.checked;
        state.optionsOpen = true;
        if (pickupContainer) {
          pickupContainer.style.display = state.isPickup ? "block" : "none";
        }
        if (pickupSelect && pickupSelect.value) {
          state.pickupMarket = pickupSelect.value;
        }
        save();
        render();
        restoreFooterFocus("#yl-cart-pickup-checkbox");
        announce(
          state.isPickup
            ? tr("cart.pickupOn", null, "Local market pick-up selected. Shipping is free.") +
                (state.pickupMarket ? " " + state.pickupMarket : "")
            : tr("cart.pickupOff", null, "Local market pick-up deselected. Shipping applies.")
        );
      });
    }

    if (pickupSelect) {
      pickupSelect.addEventListener("change", function () {
        state.pickupMarket = pickupSelect.value;
        save();
        /* The detail line follows the selection without a re-render, which
           would close the picker's own focus ring on a keyboard user. */
        var chosen = null;
        upcomingPickupEvents().forEach(function (evt) {
          if (pickupLabelFor(evt) === state.pickupMarket) chosen = evt;
        });
        var detail = pickupDetailFor(chosen);
        var whenEl = footEl.querySelector(".yl-cart-pickup-when");
        var whereEl = footEl.querySelector(".yl-cart-pickup-where");
        if (whenEl) whenEl.textContent = detail.when;
        if (whereEl) whereEl.textContent = detail.where;
        announce("Pick-up market set to " + state.pickupMarket + ".");
      });
    }

    updateBadges();
  }

  /* ---------------- Upsell suggestions ----------------
     Best-practice cart-drawer lever: 2-3 relevant, one-click, variant-free
     suggestions typically add 5-10% to AOV. We only ever suggest real,
     in-stock products (from window.YL_PRODUCTS) that have no variant to
     pick (so "add" is truly one click) and aren't already in the cart. */
  var UPSELL_SLOTS = 3;
  /* How long a tapped card says "Added" before the next suggestion takes its
     place. Long enough to read, and longer than any double tap. */
  var UPSELL_HOLD_MS = 1800;
  /* Longer than a double tap, shorter than a thought. */
  var UPSELL_REVEAL_MS = 600;
  /* When the shopper last pressed, typed or scrolled in the drawer. */
  var drawerTouchedAt = 0;

  /* Everything a line already brings with it: its own product, and for a
     Build-a-Box or a gift set the products inside. The drawer used to offer
     "You Might Also Like: Miracle Balm" to someone whose box already held
     one (2026-12 rendered audit). */
  function productIdsInCart() {
    var held = {};
    state.items.forEach(function (it) {
      if (!it) return;
      held[it.id] = true;
      var members = null;
      if (it.id === "custom-box") {
        members = it.boxProductIds;
      } else {
        var bundle = catalogBundle(it.id);
        if (bundle) members = bundle.productIds;
      }
      if (Array.isArray(members)) {
        members.forEach(function (id) {
          held[String(id)] = true;
        });
      }
    });
    return held;
  }

  /* Every product that could be suggested, in catalog order. */
  function upsellCandidates() {
    var catalog =
      root.YL_PRODUCTS && Array.isArray(root.YL_PRODUCTS.products) ? root.YL_PRODUCTS.products : [];
    var inCart = productIdsInCart();
    return catalog.filter(function (p) {
      var hasVariant = p.variants && p.variants.options && p.variants.options.length;
      var soldOut = p.stock === 0 || p.comingSoon;
      return !hasVariant && !soldOut && !inCart[p.id] && p.id !== "yallternative-gift-card";
    });
  }

  /* The (up to three) cards on show, as [{product, added}]. A card keeps its
     PLACE for as long as it is on offer: the row was recomputed from scratch
     on every render, so adding the first suggestion slid the second one
     under the same finger, and a double tap bought both. Now a card that was
     just added stays put saying "Added" (state.upsellHold) and only its own
     slot is refilled afterwards; the others never move. */
  function upsellSlots() {
    var candidates = upsellCandidates();
    var byId = {};
    candidates.forEach(function (p) {
      byId[p.id] = p;
    });
    var hold = state.upsellHold || {};
    var used = {};
    var slots = (state.upsellSlots || []).map(function (id) {
      if (!byId[id] && !hold[id]) return null;
      used[id] = true;
      return id;
    });
    var pool = candidates.filter(function (p) {
      return !used[p.id];
    });
    for (var i = 0; i < UPSELL_SLOTS; i++) {
      if (i >= slots.length) slots.push(null);
      if (slots[i] === null && pool.length) slots[i] = pool.shift().id;
    }
    slots = slots
      .filter(function (id) {
        return id !== null;
      })
      .slice(0, UPSELL_SLOTS);
    state.upsellSlots = slots;
    var pMap = getCartProductMap();
    return slots
      .map(function (id) {
        return { product: byId[id] || pMap.get(id), added: !!hold[id] };
      })
      .filter(function (slot) {
        return !!slot.product;
      });
  }

  function upsellHTML() {
    var picks = upsellSlots();
    if (!picks.length) return "";
    var cards = picks
      .map(function (slot) {
        var p = slot.product;
        return (
          '<button type="button" class="yl-cart-upsell-item' +
          (slot.added ? " is-added" : "") +
          '" data-upsell-add="' +
          escapeAttr(p.id) +
          '"' +
          /* aria-disabled, not disabled: a disabled button cannot keep the
             focus it was given, and this one was just pressed. addUpsell()
             ignores it while it reads "Added". */
          (slot.added ? ' aria-disabled="true"' : "") +
          ">" +
          '<img src="' +
          escapeAttr(rootRelativeImage(p.image || "")) +
          '" alt="" width="40" height="40" loading="lazy">' +
          '<div class="yl-cart-upsell-info">' +
          '<span class="yl-cart-upsell-name">' +
          escapeHtml(p.name) +
          "</span>" +
          '<span class="yl-cart-upsell-add">' +
          (slot.added
            ? '<svg class="yl-cart-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg> ' +
              escapeHtml(tr("cart.upsellAdded", null, "Added"))
            : escapeHtml(
                tr(
                  "tpl.upsellAdd",
                  { price: money(Number(p.price) || 0) },
                  "+ Add " + money(Number(p.price) || 0)
                )
              )) +
          "</span>" +
          "</div>" +
          "</button>"
        );
      })
      .join("");
    return (
      '<div class="yl-cart-upsell">' +
      '<p class="yl-cart-upsell-title"><svg class="yl-cart-icon yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg> You Might Also Like</p>' +
      '<div class="yl-cart-upsell-list">' +
      cards +
      "</div>" +
      "</div>"
    );
  }

  function upsellCard(id) {
    if (!footEl || typeof footEl.querySelectorAll !== "function") return null;
    var cards = footEl.querySelectorAll("[data-upsell-add]");
    for (var i = 0; i < cards.length; i++) {
      if (
        cards[i] &&
        typeof cards[i].getAttribute === "function" &&
        cards[i].getAttribute("data-upsell-add") === id
      ) {
        return cards[i];
      }
    }
    return null;
  }

  /* The "Added" cards give way to the next suggestions. Only the upsell row
     is replaced -- a full render() here, two seconds after the tap, would
     wipe whatever the shopper had started typing in a code box or the gift
     note in the meantime. */
  function releaseUpsellHold() {
    var held = state.upsellHold || {};
    state.upsellHold = null;
    if (state.upsellHoldTimer) clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = null;
    if (!footEl || !state.items.length) return;
    var row = footEl.querySelector(".yl-cart-upsell");
    if (!row || !row.parentNode || typeof document.createElement !== "function") return;
    /* If focus is still on a card that is about to be replaced, it moves to
       whatever takes that card's place, or failing that to the line the tap
       created -- never to <body>. */
    var active = document.activeElement;
    var focusedId =
      active && typeof active.getAttribute === "function"
        ? active.getAttribute("data-upsell-add")
        : null;
    var focusedSlot =
      focusedId && held[focusedId] ? (state.upsellSlots || []).indexOf(focusedId) : -1;
    var html = upsellHTML();
    if (html) {
      var holder = document.createElement("div");
      holder.innerHTML = html;
      var fresh = holder.firstChild;
      if (fresh && typeof row.parentNode.replaceChild === "function") {
        row.parentNode.replaceChild(fresh, row);
      }
    } else if (typeof row.parentNode.removeChild === "function") {
      row.parentNode.removeChild(row);
    }
    state.upsellSwapAt = Date.now();
    if (focusedSlot !== -1) {
      var nextId = (state.upsellSlots || [])[focusedSlot];
      if (!focusQuietly(nextId ? upsellCard(nextId) : null)) {
        restoreLineFocus(lineKey({ id: focusedId, variantLabel: "" }), "inc");
      }
    }
  }

  function addUpsell(id) {
    /* Taps on a card that already says "Added" do nothing, and neither does
       a tap in the instant after a card has been swapped for a different
       product: that finger was aimed at what used to be there. */
    if (state.upsellHold && state.upsellHold[id]) return;
    if (state.upsellSwapAt && Date.now() - state.upsellSwapAt < 400) return;
    var pMap = getCartProductMap();
    var p = pMap.get(id);
    if (!p) {
      var catalog =
        root.YL_PRODUCTS && Array.isArray(root.YL_PRODUCTS.products)
          ? root.YL_PRODUCTS.products
          : [];
      p = catalog.find(function (x) {
        return x.id === id;
      });
    }
    if (!p) return;
    var beforeCard = upsellCard(p.id);
    var beforeTop =
      beforeCard && typeof beforeCard.getBoundingClientRect === "function"
        ? beforeCard.getBoundingClientRect().top
        : null;
    state.items = addToList(state.items, {
      id: p.id,
      name: p.name,
      price: Number(p.price) || 0,
      image: p.image || "",
      category: p.category || "",
      variantName: "",
      variantLabel: "",
      variantDelta: 0,
      maxQty: typeof p.stock === "number" && p.stock > 0 ? p.stock : null,
      qty: 1
    });
    state.upsellHold = state.upsellHold || {};
    state.upsellHold[p.id] = true;
    if (state.upsellHoldTimer) clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = setTimeout(releaseUpsellHold, UPSELL_HOLD_MS);
    save();
    render();
    var afterCard = upsellCard(p.id);
    if (
      beforeTop !== null &&
      afterCard &&
      drawer &&
      typeof afterCard.getBoundingClientRect === "function"
    ) {
      var shift = afterCard.getBoundingClientRect().top - beforeTop;
      if (Math.abs(shift) > 1) drawer.scrollTop += shift;
    }
    /* Focus stays on the card that was pressed (now reading "Added"), and
       the line it created is brought into view: on a phone the list is above
       the suggestions, so the add used to happen off screen. Not at once,
       though. Scrolling in the same instant would put some OTHER control
       under a finger that is already coming down for a second tap, which is
       the very thing the held card exists to prevent; so the view moves a
       beat later, and not at all if the shopper has touched the drawer
       again in the meantime. */
    var newKey = lineKey({ id: p.id, variantLabel: "" });
    focusQuietly(upsellCard(p.id));
    var tappedAt = Date.now();
    drawerTouchedAt = 0;
    setTimeout(function () {
      if (drawerTouchedAt > tappedAt) return;
      revealInDrawer(lineElement(newKey));
    }, UPSELL_REVEAL_MS);
    announceAdded(p.name);
  }

  /* ---------------- Cart operations ---------------- */

  function addItemFromButton(btn) {
    var d = btn.dataset;
    var variantLabel = d.itemCustom1Value || "";
    var variantName = d.itemCustom1Name || "";
    var variantDelta = deltaForLabel(d.itemCustom1Options, variantLabel);
    var parsedMax = parseInt(d.itemMaxQuantity, 10);
    var startQty = startQtyFromAttr(d.itemQuantity);
    var item = {
      id: d.itemId,
      name: d.itemName,
      price: parseFloat(d.itemPrice) || 0,
      image: rootRelativeImage(d.itemImage),
      category: d.itemCategories || "",
      variantName: variantName,
      variantLabel: variantLabel,
      variantDelta: variantDelta,
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
      qty: startQty
    };
    if (d.itemId === GIFT_CARD_ID) {
      /* The amount IS the label. workers/checkout.js prices a gift card by
         parsing "Preset $NN" (resolveGiftCardAmountCents) and clamping it to
         the allowed range, so the cart must do the same: a custom $37 card
         used to sit in the drawer at the $10 base price -- its label was not
         one of the six preset options, so the option-delta lookup found
         nothing -- and then Stripe charged the real $37. */
      var presetAmount = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(variantLabel.trim());
      if (presetAmount) {
        item.price = Math.min(
          GIFT_CARD_MAX_DOLLARS,
          Math.max(GIFT_CARD_MIN_DOLLARS, parseFloat(presetAmount[1]))
        );
        item.variantDelta = 0;
      }
      // Every gift-card add is its own line (see lineKey()); capture the
      // recipient/sender/message fields gift-card.js keeps in sync on the
      // button so they travel through to Stripe as metadata at checkout.
      item.lineId = newLineId();
      item.giftRecipientEmail = d.itemCustom2Value || "";
      item.giftSenderName = d.itemCustom3Value || "";
      item.giftMessage = d.itemCustom4Value || "";
      item.maxQty = 1; // 1 card per line item ensures recipient isolation
    }
    applyOptionStock(item);
    var before = lineQty(item);
    state.items = addToList(state.items, item);
    save();
    render();
    openDrawer();
    if (!noteStockCap(item, startQty, before)) announceAdded(item.name);
  }

  /* True when "+" can add nothing: the product's stock, counted across all
     of its lines, is in the cart. */
  function atLineCap(it) {
    var room = roomFor(state.items, it, it.maxQty);
    return room !== null && it.qty >= room;
  }

  function changeQty(key, delta) {
    var changed = null;
    for (var i = 0; i < state.items.length; i++) {
      if (lineKey(state.items[i]) === key) {
        var next = state.items[i].qty + delta;
        if (next < 1) {
          removeLine(key);
          return;
        }
        var room = roomFor(state.items, state.items[i], state.items[i].maxQty);
        // room 0 with a line already in the cart (stock dropped since it was
        // added): the line may shrink but never grow.
        state.items[i].qty = room === 0 ? Math.min(state.items[i].qty, next) : clampQty(next, room);
        changed = state.items[i];
        break;
      }
    }
    save();
    render();
    if (!changed) return;
    /* The list was just rebuilt: put focus back on the button that was
       pressed and say what it did. Before this, "+" answered a screen reader
       with silence and a keyboard with focus on <body>. */
    restoreLineFocus(key, delta > 0 ? "inc" : "dec");
    var total = money(cartTotals().estimatedTotal);
    announce(
      tr(
        "tpl.cartQtyAnnounce",
        { qty: changed.qty, total: total },
        "Quantity " + changed.qty + ", estimated total " + total
      )
    );
  }

  /* How long a removed line can be brought back. The notice's clock is
     restarted, not run out, while someone is on it (see armUndoTimer). */
  var UNDO_MS = 8000;
  var UNDO_RECHECK_MS = 3000;

  function undoNoticeHTML() {
    var name = (state.undoItem && state.undoItem.item && state.undoItem.item.name) || "item";
    /* role="status": the notice is a message, and without a role it was a
       bare paragraph assistive tech had no reason to mention. The button is
       a real 44px control (cart.css); it was the browser's default grey
       48x21 chip. */
    return (
      '<p class="yl-cart-storage-notice yl-cart-undo-notice" role="status">' +
      '<span class="yl-cart-undo-text">' +
      escapeHtml(tr("tpl.cartRemoved", { item: name }, "Removed " + name + ".")) +
      "</span> " +
      '<button type="button" class="yl-cart-undo-btn" data-cart-action="undo">' +
      escapeHtml(tr("cart.undo", null, "Undo")) +
      "</button></p>"
    );
  }

  /* The Undo notice used to vanish eight seconds after the removal no matter
     what: a keyboard user who had tabbed to Undo, or a thumb hovering over
     it, watched it disappear mid-reach. It now leaves only when nobody is on
     it -- not focused, not hovered -- and checks again shortly if someone is. */
  function armUndoTimer(ms) {
    if (state.undoTimer) clearTimeout(state.undoTimer);
    state.undoTimer = setTimeout(function () {
      var notice = footEl ? footEl.querySelector(".yl-cart-undo-notice") : null;
      var active = typeof document !== "undefined" ? document.activeElement : null;
      var inUse = false;
      if (notice) {
        try {
          inUse =
            (!!active && typeof notice.contains === "function" && notice.contains(active)) ||
            (typeof notice.matches === "function" && notice.matches(":hover"));
        } catch {
          inUse = false;
        }
      }
      if (inUse) {
        armUndoTimer(UNDO_RECHECK_MS);
        return;
      }
      state.undoItem = null;
      state.undoTimer = null;
      // Remove only the undo banner instead of re-rendering footEl so
      // in-progress gift note / promo / gift-card typing is never wiped.
      if (notice && notice.parentNode) notice.parentNode.removeChild(notice);
      syncDockHeight();
    }, ms);
  }

  function removeLine(key) {
    var idx = -1;
    state.items.forEach(function (it, i) {
      if (idx === -1 && lineKey(it) === key) idx = i;
    });
    var removed = idx !== -1 ? state.items[idx] : null;
    if (removed) {
      /* Removal used to be instant and final; keep the line for one Undo. */
      state.undoItem = { item: removed, index: idx };
      armUndoTimer(UNDO_MS);
    }
    state.items = state.items.filter(function (it) {
      return lineKey(it) !== key;
    });
    save();
    render();
    if (!removed) return;
    /* The button that was pressed no longer exists. Undo is the one control
       that is about the thing just done, so focus goes there (it is in the
       dock, always on screen) and the removal is spoken. */
    restoreFooterFocus(".yl-cart-undo-btn");
    var name = removed.name || "Item";
    announce(tr("tpl.cartRemovedAnnounce", { item: name }, "Removed " + name + ". Undo available"));
  }

  function undoRemove() {
    if (!state.undoItem) return;
    var entry = state.undoItem;
    state.undoItem = null;
    if (state.undoTimer) clearTimeout(state.undoTimer);
    state.undoTimer = null;
    var entryKey = lineKey(entry.item);
    var exists = state.items.some(function (it) {
      return lineKey(it) === entryKey;
    });
    /* Another size added since may hold the units this line had. */
    var asked = entry.item.qty;
    var before = lineQty(entry.item);
    var room = roomFor(state.items, entry.item, entry.item.maxQty);
    if (exists) {
      state.items = addToList(state.items, entry.item);
    } else if (room !== 0) {
      entry.item.qty = clampQty(asked, room);
      state.items.splice(Math.min(entry.index, state.items.length), 0, entry.item);
    }
    save();
    render();
    if (noteStockCap(entry.item, asked, before)) return;
    /* Undo has gone with its notice; focus lands on the line it restored. */
    restoreLineFocus(entryKey, "remove");
    revealInDrawer(lineElement(entryKey));
    announce(entry.item.name + " put back in your cart");
  }

  /* One checkout request at a time, ever. The old guard was the button's own
     disabled attribute, which every re-render threw away: a storage event or
     a quantity change mid-request handed back an enabled button, and a second
     click created a second Stripe session (two holds on the same card, two
     order emails). The flag lives out here instead, where nothing can
     re-render it away, and render() reads it back. */
  var checkoutInFlight = false;
  /* What the Checkout button is waiting on. "starting": the Worker has been
     asked for a session and has not answered -- the button said
     "Redirecting…" for all of that, including the twenty seconds a hung
     Worker takes to time out, when nothing was being redirected anywhere.
     "redirecting": a Stripe URL exists and the browser has been sent to it. */
  var checkoutPhase = "";
  var redirectGuardTimer = null;
  var activeBuyNowRestore = null;
  /* If the page is somehow still here this long after being sent to Stripe
     (the navigation was stopped, or blocked), give the button back. */
  var REDIRECT_GUARD_MS = 10000;
  var CHECKOUT_TIMEOUT_MS = 20000;
  var GENERIC_CHECKOUT_ERROR_EN =
    "Sorry, checkout isn't available right now. Please try again in a moment.";
  var OFFLINE_CHECKOUT_ERROR_EN =
    "Looks like you're offline. Check your connection, then try Checkout again.";
  /* Read at the moment of failure, not at load: the shopper may have switched
     language since cart.js ran, and this is the last thing they see when
     payment does not go through -- in a role="alert" (audit 2026-09-04). */
  function genericCheckoutError() {
    return tr("cart.checkoutUnavailable", null, GENERIC_CHECKOUT_ERROR_EN);
  }

  /* "Try again in a moment" is the wrong advice for a phone with no signal:
     the moment will not help, the connection will. navigator.onLine is only
     trustworthy when it says false, and only that case is used -- for a
     request that never got an answer, never for a refusal the Worker made. */
  function networkCheckoutError(err) {
    var unanswered = !err || typeof err.checkoutStatus !== "number" || err.checkoutStatus === 0;
    var offline = typeof navigator !== "undefined" && navigator && navigator.onLine === false;
    return unanswered && offline
      ? tr("cart.checkoutOffline", null, OFFLINE_CHECKOUT_ERROR_EN)
      : genericCheckoutError();
  }

  function checkoutButtonLabel() {
    if (checkoutPhase === "redirecting") return tr("cart.redirecting", null, "Redirecting…");
    if (checkoutInFlight) return tr("cart.startingCheckout", null, "Starting checkout…");
    return "Checkout";
  }

  /* The button's state belongs to the request, not to whichever render last
     drew it; this is the one place that writes it. */
  function syncCheckoutButton() {
    var btn = footEl ? footEl.querySelector(".yl-cart-checkout") : null;
    if (!btn) return;
    btn.disabled = checkoutInFlight || checkoutPhase === "redirecting";
    btn.textContent = checkoutButtonLabel();
  }

  function clearRedirectGuard() {
    if (redirectGuardTimer) clearTimeout(redirectGuardTimer);
    redirectGuardTimer = null;
  }

  /* The browser has been pointed at Stripe. The button stays disabled and
     says so until the page is gone -- or comes back: see resetCheckoutUi(). */
  function markRedirecting(onReset) {
    checkoutPhase = "redirecting";
    activeBuyNowRestore = typeof onReset === "function" ? onReset : null;
    syncCheckoutButton();
    clearRedirectGuard();
    redirectGuardTimer = setTimeout(resetCheckoutUi, REDIRECT_GUARD_MS);
    /* Not a reason to keep a Node test process alive. */
    if (redirectGuardTimer && typeof redirectGuardTimer.unref === "function") {
      redirectGuardTimer.unref();
    }
  }

  /* Back from Stripe. A page restored from the back/forward cache is the
     SAME document, frozen as it was left: Checkout disabled, reading
     "Redirecting…", with no request left to ever re-enable it. A shopper who
     pressed Back to change one thing had a cart they could not check out
     (P0, 2026-12 rendered audit). */
  function resetCheckoutUi() {
    clearRedirectGuard();
    checkoutPhase = "";
    var restore = activeBuyNowRestore;
    activeBuyNowRestore = null;
    if (restore) restore();
    syncCheckoutButton();
  }

  /* Stripe's embedded form (assets/js/embedded-checkout.js) is fetched only
     when a publishable key is set; see that file. */
  function loadEmbeddedCheckout() {
    if (root.YL_EMBEDDED_CHECKOUT) return Promise.resolve(root.YL_EMBEDDED_CHECKOUT);
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return Promise.resolve(require("./embedded-checkout.js"));
    }
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "/assets/js/embedded-checkout.js";
      script.onload = function () {
        if (root.YL_EMBEDDED_CHECKOUT) resolve(root.YL_EMBEDDED_CHECKOUT);
        else reject(new Error("Checkout unavailable"));
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  var lastExpressCtx = null;

  function loadExpressCheckout() {
    if (root.YL_EXPRESS_CHECKOUT) return Promise.resolve(root.YL_EXPRESS_CHECKOUT);
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return Promise.resolve(require("./express-checkout.js"));
    }
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "/assets/js/express-checkout.js";
      s.onload = function () {
        if (root.YL_EXPRESS_CHECKOUT) resolve(root.YL_EXPRESS_CHECKOUT);
        else reject(new Error("Express checkout unavailable"));
      };
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function syncCartExpressCheckout() {
    var ctx = lastExpressCtx;
    if (!ctx) return;
    var pk = getStripePublishableKey();
    var mountEl = ctx.footEl && ctx.footEl.querySelector(".yl-cart-express-slot");
    var badgesEl = ctx.footEl && ctx.footEl.querySelector(".yl-cart-trust-badges");
    var amountCents = Math.round((Number(ctx.totalDue) || 0) * 100);
    if (
      !pk ||
      !drawerIsOpen ||
      !mountEl ||
      !state.items.length ||
      (state.isPickup && ctx.hasPhysical) ||
      amountCents < 50
    ) {
      if (root.YL_EXPRESS_CHECKOUT) root.YL_EXPRESS_CHECKOUT.unmount("cart");
      if (mountEl) mountEl.hidden = true;
      if (badgesEl) badgesEl.hidden = false;
      return;
    }
    loadExpressCheckout()
      .then(function (ex) {
        return ex.mount({
          surface: "cart",
          pk: pk,
          mountEl: mountEl,
          fallbackEl: badgesEl,
          amountCents: amountCents,
          subtotalCents: Math.round(physicalSubtotal(state.items) * 100),
          freeShippingThresholdCents: Math.round(freeShipThreshold() * 100),
          hasPhysicalItems: ctx.hasPhysical,
          getPayload: function () {
            var ships = state.items.some(function (it) {
              return !shipsNothing(it);
            });
            var payload = toCheckoutPayload(
              state.items,
              null,
              state.appliedGiftCards.length && !buyingGiftCard()
                ? state.appliedGiftCards.map(function (c) {
                    return c.code;
                  })
                : null,
              state.isGiftOrder && ships,
              state.giftMessage,
              promoCodeToSend()
            );
            if (payload.giftCardCode || (payload.giftCardCodes && payload.giftCardCodes.length)) {
              var earlier = recentCheckoutSessions().map(function (e) {
                return e.id;
              });
              if (earlier.length) payload.priorSessions = earlier;
            }
            return payload;
          },
          onError: showCheckoutError,
          onReady: syncDockHeight
        });
      })
      .catch(function () {});
  }

  function initPdpExpressCheckout() {
    var pk = getStripePublishableKey();
    if (!pk || typeof document === "undefined" || typeof document.getElementById !== "function") {
      return;
    }
    var mountEl = document.getElementById("pdpExpressCheckout");
    var buyBtn = document.getElementById("pdpBuyNow");
    if (!mountEl || !buyBtn) return;
    loadExpressCheckout()
      .then(function (ex) {
        ex.watchPdp({
          pk: pk,
          mountEl: mountEl,
          buyNowBtn: buyBtn,
          freeShippingThresholdCents: Math.round(freeShipThreshold() * 100),
          readBuyNowItem: readBuyNowItemFromButton,
          buildBuyNowPayload: function (item) {
            return buildBuyNowPayload(item, { uiMode: "" });
          },
          onError: function (msg) {
            showBuyNowError(document.getElementById("pdpBuyNow") || buyBtn, msg);
          }
        });
      })
      .catch(function () {});
  }

  function openEmbeddedCheckout(clientSecret, fallbackUrl) {
    var pk = getStripePublishableKey();
    if (!pk || !clientSecret) {
      if (fallbackUrl) {
        window.location = fallbackUrl;
        return Promise.resolve({ mode: "hosted" });
      }
      return Promise.reject(new Error("Checkout unavailable"));
    }
    return loadEmbeddedCheckout()
      .then(function (embedded) {
        return embedded.open({ pk: pk, clientSecret: clientSecret, onReady: closeDrawer });
      })
      .catch(function (err) {
        if (fallbackUrl) {
          window.location = fallbackUrl;
          return { mode: "hosted-fallback" };
        }
        throw err;
      });
  }

  /* The one request both Checkout and Buy Now make. With a deadline: a hung
     Worker left the button waiting forever with no way back. */
  function postCheckout(body) {
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
    }, CHECKOUT_TIMEOUT_MS);
    var opts = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    };
    if (controller) opts.signal = controller.signal;
    return fetch(CHECKOUT_URL, opts)
      .then(function (res) {
        return readJsonSafely(res).then(function (data) {
          clearTimeout(timer);
          return { res: res, data: data };
        });
      })
      .catch(function (err) {
        clearTimeout(timer);
        throw err;
      });
  }

  /* What a refused checkout throws. `shopperMessage` is the Worker's own
     text, taken only from the statuses that carry curated, shopper-safe
     words. `checkoutStatus` lets the .catch tell an infrastructure failure
     from a refusal the shopper caused; the server's message is never
     reported, because it can quote what the shopper typed (a gift card code,
     a promo code) and none of that belongs in a dashboard. */
  function checkoutRefusal(res, data) {
    var status = res ? res.status : 0;
    var err = new Error("Checkout unavailable");
    if (status === 400 || status === 409 || status === 429) {
      var raw = data && typeof data.error === "string" ? data.error.trim() : "";
      if (data && data.errorCode) {
        err.shopperMessage = serverErrorCopy(data.errorCode, data.errorParams, raw);
      } else if (raw) {
        err.shopperMessage = raw;
      }
    }
    err.checkoutStatus = status;
    return err;
  }

  function checkout() {
    if (!state.items.length) return;
    if (checkoutInFlight || checkoutPhase === "redirecting") return;
    checkoutInFlight = true;
    checkoutPhase = "starting";
    clearRedirectGuard();
    syncCheckoutButton();
    /* The last attempt's refusal is about the last attempt. Left in place it
       sat above a button saying "Starting checkout…", reading as the answer
       to a request that had not been answered yet. */
    clearCheckoutError();

    var stripePk = getStripePublishableKey();
    /* The gift note is printed on a packing slip, and a cart of gift cards
       has no parcel to put one in: the drawer does not offer the tick box
       there (render), so a tick left over from an earlier cart must not
       ride along to the Worker either. */
    var shipsSomething = state.items.some(function (it) {
      return !shipsNothing(it);
    });
    var checkoutBody = toCheckoutPayload(
      state.items,
      /* Same reasoning for a pick-up ticked on an earlier cart: a gift card
         is delivered by email, and sending the market along had the
         confirmation page telling its buyer to collect it at a table. */
      state.isPickup && shipsSomething ? state.pickupMarket : null,
      /* The drawer shows the card as paused while a gift card is in the
         cart; sending it anyway got a 400 from the Worker on every tap. */
      state.appliedGiftCards.length && !buyingGiftCard()
        ? state.appliedGiftCards.map(function (c) {
            return c.code;
          })
        : null,
      state.isGiftOrder && shipsSomething,
      state.giftMessage,
      promoCodeToSend()
    );
    if (stripePk) {
      checkoutBody.uiMode = "embedded";
    }
    /* Only with a gift card: that is the one thing an earlier session of
       this browser's can be holding. */
    if (checkoutBody.giftCardCode) {
      var earlier = recentCheckoutSessions().map(function (e) {
        return e.id;
      });
      if (earlier.length) checkoutBody.priorSessions = earlier;
    }

    /* Checkout Start: fired at the moment the checkout POST actually goes
       out (not on an earlier click that got swallowed by the in-flight
       guard above), so a real dashboard can build the Add to Cart ->
       Checkout Start -> Purchase funnel this shop didn't have visibility
       into before -- see docs/research-2026-09-01/research-L-analytics.md
       §3. window.plausible is the Umami adapter main.js defines at the top
       of the page; guarded the same way every other call site in this
       codebase is (absent under file://, or with an ad/tracker blocker),
       so a missing adapter can never throw or block checkout itself. */
    track("Checkout Start", {
      itemCount: totalCount(state.items),
      subtotalCents: Math.round(subtotal(state.items) * 100),
      isPickup: !!state.isPickup
    });

    function settle() {
      checkoutInFlight = false;
      checkoutPhase = "";
    }

    postCheckout(checkoutBody)
      .then(function (out) {
        var res = out.res;
        var data = out.data;
        /* A 200 whose `promo.applied` is false would land the shopper on a
           full-price Stripe page after the drawer showed money coming off.
           The Worker refuses such carts with a 400 now; this keeps an older
           Worker from redirecting past the discount either way. */
        var promoSkipped =
          state.appliedPromo &&
          data &&
          data.promo &&
          data.promo.applied === false &&
          data.promo.reason;
        var clientSecret = data && (data.clientSecret || data.client_secret);
        if (res && res.ok) rememberCheckoutSession(data);
        if (res && res.ok && stripePk && clientSecret && !promoSkipped) {
          return openEmbeddedCheckout(clientSecret, data.url || "").then(function (result) {
            settle();
            if (result && (result.mode === "hosted" || result.mode === "hosted-fallback")) {
              markRedirecting();
              return result;
            }
            render();
            return result;
          });
        }
        if (res && res.ok && data && data.url && !promoSkipped) {
          settle();
          markRedirecting();
          window.location = data.url;
          return;
        }
        /* The Worker answers 400 with curated, shopper-safe text ("That gift
           card has already been used", "Pick-up market is no longer
           available"). Showing the house "try again in a moment" for those
           told the shopper to retry something that will never succeed.

           409 is the gift-card ledger refusing a stale balance: between the
           lookup that applied this card and this click, another tab or
           another holder of the same code spent it. It reads like a 400 to
           the shopper -- their own words, Checkout usable again -- but the
           card in state is worthless now and has to go with it, or every
           retry re-sends the same dead code and fails the same way forever.

           Any other status is an infrastructure problem whose message is not
           ours to show. */
        var err = checkoutRefusal(res, data);
        var status = err.checkoutStatus;
        if (status === 409) {
          err.clearGiftCard = true;
          err.clearGiftCardCode =
            data && typeof data.giftCardCode === "string" ? data.giftCardCode : "";
          if (!err.shopperMessage) {
            err.shopperMessage = tr("cart.giftCardConflict", null, GIFT_CARD_CONFLICT);
          }
        }
        /* The Worker looked the promo code up again and refused it, saying
           why (workers/checkout.js `promo`). A dead code leaves state in the
           .catch below; a Worker that could not ask Stripe (503) keeps it,
           because the code may be fine and the next click can succeed. */
        if (data && data.promo && data.promo.applied === false && data.promo.reason) {
          err.promoReason = promoReasonClass(data.promo.reason);
          err.clearPromo = isFatalPromoReason(data.promo.reason);
          err.shopperMessage = promoCopy(data.promo.reason, data.promo);
        }
        /* An availability refusal also says WHICH line, structurally
           (workers/checkout.js unavailableDetails). The .catch below removes
           that line rather than leaving the shopper to work out, from the
           message alone, what to take out before Checkout can succeed. */
        if (status === 400 && data && Array.isArray(data.unavailable) && data.unavailable.length) {
          err.unavailable = data.unavailable;
        }
        throw err;
      })
      .catch(function (err) {
        settle();
        if (err && err.clearGiftCard) {
          if (err.clearGiftCardCode) {
            state.appliedGiftCards = state.appliedGiftCards.filter(function (c) {
              return c.code !== err.clearGiftCardCode;
            });
          } else {
            state.appliedGiftCards = [];
          }
          state.giftCardOpen = false;
          state.giftCardError = "";
          save();
        }
        if (err && err.promoReason) {
          track("Promo Code Rejected", { reason: err.promoReason });
          if (err.clearPromo) {
            /* The code is worthless now; the drawer keeps the sentence next
               to the (reopened) code box so the shopper sees what happened. */
            state.appliedPromo = null;
            state.promoOpen = true;
            state.promoError = err.shopperMessage || promoCopy("rejected");
            save();
          }
        }
        /* A line the Worker named as unsellable is removed here, persisted,
           and reported by name; the shopper then clicks Checkout again
           themselves. Never auto-retried: a checkout that ends on Stripe's
           page must be the click the shopper made, not one the drawer made
           for them after changing what is in the cart. */
        var removedNotice = err && err.unavailable ? dropUnavailableLines(err.unavailable) : "";
        /* render() re-enables the button from checkoutInFlight, so the drawer
           recovers even if this render replaced the node the click came
           from. */
        render();
        var msg = removedNotice || (err && err.shopperMessage) || networkCheckoutError(err);
        announce(tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg));
        showCheckoutError(msg);
        /* Checkout was disabled while it waited, which drops keyboard focus. */
        if (drawerIsOpen && document.activeElement === document.body) {
          restoreFooterFocus(".yl-cart-checkout");
        }
        /* Checkout Failed closes the funnel's worst blind spot: Checkout Start
           fires, Purchase never does, and until now nothing said whether the
           shopper changed their mind or the Worker turned them away. The reason
           is a CLASS, not a message -- a closed set of strings this file
           chooses, so no server text and nothing the shopper typed can ride
           along. */
        track("Checkout Failed", { reason: checkoutFailureReason(err) });
      });
  }

  /* Same cart line, whichever spelling of a gift-set id was used
     ("bundle-pride-set" on the line, "pride-set" in the catalog, or the other
     way round). */
  function sameLineId(a, b) {
    var x = String(a || "");
    var y = String(b || "");
    return x === y || "bundle-" + x === y || x === "bundle-" + y;
  }

  /* What the drawer says about a line it removed on the Worker's word. Plain
     text only: it is written with textContent, never innerHTML. */
  function removalNotice(item, refusal) {
    var name = item.name || item.id;
    if (item.variantLabel) name += " (" + item.variantLabel + ")";
    if (refusal.reason === "coming_soon") {
      return tr(
        "tpl.cartRemovedComingSoon",
        { item: name },
        "Not available yet: " + name + " was removed from your cart."
      );
    }
    if (refusal.reason === "member_unavailable") {
      var member = typeof refusal.member === "string" ? catalogProduct(refusal.member) : null;
      var memberName =
        (member && member.name) ||
        refusal.member ||
        tr("cart.oneOfItsItems", null, "one of its items");
      return tr(
        "tpl.cartRemovedMemberUnavailable",
        { item: name, member: memberName },
        name + " was removed from your cart: " + memberName + " is unavailable."
      );
    }
    return tr(
      "tpl.cartRemovedSoldOut",
      { item: name },
      "Sold out: " + name + " was removed from your cart."
    );
  }

  /**
   * Remove the lines an availability refusal names (see unavailableDetails in
   * workers/checkout.js), persist, and return the notice to show -- or "" when
   * nothing in the cart matched, in which case the caller falls back to the
   * Worker's own message. Each entry matches by line id; a `variant` narrows it
   * to the line holding that option (a sold-out 4oz does not remove the 2oz),
   * and for a build-your-own box a `member` narrows it to the boxes holding
   * that product. There is no Undo for these: the line cannot be bought.
   */
  function dropUnavailableLines(list) {
    var removedKeys = {};
    var notices = [];
    (Array.isArray(list) ? list : []).forEach(function (refusal) {
      if (!refusal || typeof refusal !== "object" || typeof refusal.id !== "string") return;
      var wantVariant =
        typeof refusal.variant === "string" ? refusal.variant.trim().toLowerCase() : "";
      var member = typeof refusal.member === "string" ? refusal.member : "";
      state.items.forEach(function (it) {
        if (!it || !sameLineId(it.id, refusal.id)) return;
        if (wantVariant) {
          var lineVar = String(it.variantLabel || "")
            .trim()
            .toLowerCase();
          var bundleVarMatch = false;
          if (it.bundleVariants && typeof it.bundleVariants === "object") {
            if (member && it.bundleVariants[member]) {
              bundleVarMatch =
                String(it.bundleVariants[member]).trim().toLowerCase() === wantVariant;
            } else {
              bundleVarMatch = Object.keys(it.bundleVariants).some(function (k) {
                return (
                  String(it.bundleVariants[k] || "")
                    .trim()
                    .toLowerCase() === wantVariant
                );
              });
            }
          }
          if (lineVar !== wantVariant && !bundleVarMatch) {
            return;
          }
        }
        if (
          it.id === "custom-box" &&
          member &&
          Array.isArray(it.boxProductIds) &&
          it.boxProductIds.indexOf(member) === -1
        ) {
          return;
        }
        var key = lineKey(it);
        if (removedKeys[key]) return;
        removedKeys[key] = true;
        notices.push(removalNotice(it, refusal));
      });
    });
    if (!notices.length) return "";
    state.items = state.items.filter(function (it) {
      return !removedKeys[lineKey(it)];
    });
    state.undoItem = null;
    if (state.undoTimer) clearTimeout(state.undoTimer);
    save();
    return notices.join(" ");
  }

  /** Maps a checkout rejection onto a small, fixed set of reason labels. */
  function checkoutFailureReason(err) {
    if (!err) return "unknown";
    if (err.name === "AbortError") return "timeout";
    if (err.clearGiftCard) return "gift-card";
    if (err.promoReason) return "promo-code";
    if (err.unavailable) return "unavailable";
    var status = err.checkoutStatus;
    if (typeof status !== "number" || status === 0) return "network";
    if (status === 200) return "no-session-url";
    if (status === 400) return "rejected";
    if (status === 429) return "rate-limited";
    if (status >= 500) return "server-error";
    return "http-" + status;
  }

  /* One guarded door for every analytics call in this file. window.plausible is
     the Umami adapter main.js installs; it is absent under file://, absent for
     anyone running a tracker blocker, and absent if main.js itself failed to
     load. None of those may throw, and none of them may delay the money path --
     every call site below is fire-and-forget. */
  function track(name, props) {
    try {
      if (typeof window !== "undefined" && typeof window.plausible === "function") {
        window.plausible(name, props ? { props: props } : undefined);
      }
    } catch {
      /* analytics is best-effort */
    }
  }

  function clear() {
    state.items = [];
    /* Pick-up belonged to that order: left on, it quietly sent the next one
       to a market the shopper never chose (live audit 2026-12-11). */
    state.isPickup = false;
    state.pickupMarket = "";
    state.isGiftOrder = false;
    state.giftMessage = "";
    /* An emptied cart used to keep its applied gift card, so the next order
       opened with someone else's (or an already-spent) code attached and a
       discount line against a $0 subtotal. save() drops the key with it. */
    state.appliedGiftCards = [];
    state.giftCardOpen = false;
    state.giftCardError = "";
    state.appliedPromo = null;
    state.promoOpen = false;
    state.promoError = "";
    state.optionsOpen = null;
    state.storageNotice = "";
    save();
    render();
  }

  /* ---------------- Badges + helpers ---------------- */

  function updateBadges() {
    var count = totalCount(state.items);
    var badges = document.querySelectorAll(".cart-toggle .badge, [data-cart-count]");
    badges.forEach(function (b) {
      b.textContent = count > 0 ? String(count) : "";
    });
    var toggles = document.querySelectorAll(".cart-toggle");
    toggles.forEach(function (t) {
      var base =
        t.getAttribute("data-base-aria-label") || t.getAttribute("aria-label") || "View your cart";
      if (!t.getAttribute("data-base-aria-label")) {
        t.setAttribute("data-base-aria-label", base);
      }
      t.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    });
  }

  function announce(msg) {
    if (liveEl) liveEl.textContent = msg;
  }

  /* "{item} added to cart" -- the item name in the middle means no single
     English phrase matches every product's version of this announcement, so
     it needs the template mechanism (tpl.itemAddedToCart; see
     translator.js's file header) rather than a plain dictionary entry.
     window.YL_T fills it in for whatever language is active right now, and
     falls back to plain English concatenation when translator.js has not
     loaded (this file's own unit tests run without a DOM at all). */
  /* Says so when an add was cut short by the shelf (see roomFor): without
     it the drawer opens on an unchanged quantity and a screen reader hears
     "added to cart". Returns true when it spoke. */
  function noteStockCap(line, asked, before) {
    var text = stockCapText(line, asked, before);
    if (text) showNotice(text);
    return !!text;
  }

  /* On screen and to a screen reader, until the cart next changes. */
  function showNotice(text) {
    state.storageNotice = text;
    render();
    announce(text);
  }

  /* How many of exactly this line the cart holds. */
  function lineQty(line) {
    var key = lineKey(line);
    var found = state.items.filter(function (it) {
      return lineKey(it) === key;
    })[0];
    return found ? found.qty : 0;
  }

  /* Why `line` went up by less than `asked` from `before`, or "" if it did
     not. Stock can be held by the line itself, by the product's other sizes,
     or inside a gift set or box. */
  function stockCapText(line, asked, before) {
    if (line.id === GIFT_CARD_ID) return "";
    var now = lineQty(line);
    if (now - before >= asked) return "";
    var room = roomFor(state.items, line, line.maxQty);
    if (room === null || now < room) return "";
    var what = line.name || "this";
    if (line.stockKey && line.variantLabel) what += " (" + line.variantLabel + ")";
    if (line.stockKey && line.maxQty === 0) {
      return tr(
        "tpl.cartSoldOut",
        { item: what },
        what + " is sold out, so it couldn't go in your cart."
      );
    }
    if (line.maxQty > 0 && unitsOf(state.items, line) >= line.maxQty) {
      return tr(
        "tpl.cartAllInCart",
        { count: line.maxQty, item: what },
        "Only " + line.maxQty + " of " + what + " left, and they're in your cart."
      );
    }
    return tr(
      "tpl.cartNoRoom",
      { item: what },
      "There isn't enough left to add more of " + what + " to this cart."
    );
  }

  /* Units in the cart drawing on the same shelf as `item`: the product's, or
     the one size's where sizes are counted apart (stockKeyOf). */
  function unitsOf(list, item) {
    var shelf = stockKeyOf(item);
    return list.reduce(function (sum, it) {
      return it && stockKeyOf(it) === shelf ? sum + (parseInt(it.qty, 10) || 0) : sum;
    }, 0);
  }

  function announceAdded(name) {
    var label = name || "Item";
    announce(tr("tpl.itemAddedToCart", { item: label }, label + " added to cart"));
  }

  function showCheckoutError(msg) {
    if (!footEl) return;
    var existing = footEl.querySelector(".yl-cart-error");
    if (!existing) {
      existing = document.createElement("p");
      existing.className = "yl-cart-error";
      existing.setAttribute("role", "alert");
      /* In the dock, directly ABOVE Checkout: the refusal belongs where the
         click was, and the dock is the one part of the footer always on
         screen. Above, not below -- the dock is anchored to the bottom of
         the drawer, so anything added under the button pushed the button up
         and out from under the finger; a slot above it grows into the
         scrolling area instead and Checkout stays exactly where it was. */
      var slot = footEl.querySelector(".yl-cart-error-slot");
      var dock = footEl.querySelector(".yl-cart-foot-dock");
      if (slot && typeof slot.appendChild === "function") slot.appendChild(existing);
      else if (dock && typeof dock.appendChild === "function") dock.appendChild(existing);
      else footEl.appendChild(existing);
    }
    existing.textContent = msg;
    syncDockHeight();
    /* Unpinned (see syncDockHeight), the dock can be below the fold: bring
       the refusal to the shopper rather than leave the tap unanswered. */
    if (
      drawer &&
      typeof drawer.hasAttribute === "function" &&
      drawer.hasAttribute("data-yl-dock-tall") &&
      typeof existing.scrollIntoView === "function"
    ) {
      existing.scrollIntoView({ block: "nearest" });
    }
  }

  function clearCheckoutError() {
    if (!footEl) return;
    var existing = footEl.querySelector(".yl-cart-error");
    if (!existing) return;
    existing.textContent = "";
    if (existing.parentNode && typeof existing.parentNode.removeChild === "function") {
      existing.parentNode.removeChild(existing);
    }
    syncDockHeight();
  }

  /* ---------------- Public add methods ---------------- */

  function addItem(item) {
    if (!item || !item.id) return;
    ensureDrawer();
    var line = {
      id: item.id,
      name: item.name || item.id,
      price: Number(item.price) || 0,
      image: item.image || "",
      category: item.category || "",
      variantName: item.variantName || "",
      variantLabel: item.variantLabel || item.variant || "",
      variantDelta: Number(item.variantDelta) || 0,
      maxQty: item.maxQty || null,
      qty: Number(item.qty) > 0 ? Number(item.qty) : 1
    };
    var addBundleChoices = normalizeBundleVariants(item.bundleVariants);
    if (addBundleChoices) line.bundleVariants = addBundleChoices;
    var askedQty = line.qty;
    applyOptionStock(line);
    var before = lineQty(line);
    state.items = addToList(state.items, line);
    save();
    render();
    openDrawer();
    if (!noteStockCap(line, askedQty, before)) announceAdded(item.name);
  }

  function addItems(itemsArray) {
    if (!Array.isArray(itemsArray) || !itemsArray.length) return;
    ensureDrawer();
    var capped = [];
    itemsArray.forEach(function (item) {
      if (!item || !item.id) return;
      var line = {
        id: item.id,
        name: item.name || item.id,
        price: Number(item.price) || 0,
        image: item.image || "",
        category: item.category || "",
        variantName: item.variantName || "",
        variantLabel: item.variantLabel || item.variant || "",
        variantDelta: Number(item.variantDelta) || 0,
        maxQty: item.maxQty || null,
        qty: Number(item.qty) > 0 ? Number(item.qty) : 1
      };
      var asked = line.qty;
      var before = lineQty(line);
      state.items = addToList(state.items, line);
      var short = stockCapText(line, asked, before);
      if (short) capped.push(short);
    });
    save();
    render();
    openDrawer();
    if (capped.length) showNotice(capped.join(" "));
    else announce(itemsArray.length + " items added to cart");
  }

  /* ---------------- Promo codes (drawer) ---------------- */

  var PROMO_UNAVAILABLE = "Codes can't be checked right now. Try again in a moment.";

  /* The sentence for a Worker reason, in the shopper's language. The Worker
     sends its own English in `error`; the dictionary entry for the reason is
     preferred so the sentence translates, and the Worker's text is the
     fallback for a reason this build does not know. */
  function promoCopy(reason, verdict) {
    var fallback = verdict && typeof verdict.error === "string" ? verdict.error : "";
    switch (reason) {
      case "unknown":
        return tr("cart.promoUnknown", null, fallback || "That code isn't valid.");
      case "expired":
        return tr(
          "cart.promoExpired",
          null,
          fallback || "That code has expired or has already been used."
        );
      case "minimum_not_met": {
        var minCents = verdict && Number(verdict.minimumAmountCents);
        var amount = minCents > 0 ? money(minCents / 100) : "";
        return tr(
          "tpl.promoMinimum",
          { amount: amount },
          fallback || "This code needs a subtotal of at least " + amount + "."
        );
      }
      case "not_applicable":
        return tr(
          "cart.promoNotApplicable",
          null,
          fallback || "That code doesn't apply to anything in this cart."
        );
      case "malformed":
        return tr(
          "cart.promoMalformed",
          null,
          fallback || "Codes are letters and numbers only, up to 40 characters."
        );
      case "gift_card":
        return tr(
          "cart.promoLooksLikeGiftCard",
          null,
          fallback || "That looks like a gift card. Enter it in the gift card box instead."
        );
      case "gift_card_purchase":
        return promoGiftCardPurchaseNotice();
      case "disabled":
        return tr(
          "cart.promoDisabled",
          null,
          fallback || "Promo codes aren't available right now."
        );
      case "rate_limited":
        return tr("cart.promoThrottled", null, GIFT_CARD_THROTTLED);
      case "cart_invalid":
        return fallback || tr("cart.promoUnavailable", null, PROMO_UNAVAILABLE);
      case "rejected":
        return tr(
          "cart.promoRejected",
          null,
          fallback || "That code couldn't be applied to this order."
        );
      default:
        return tr("cart.promoUnavailable", null, fallback || PROMO_UNAVAILABLE);
    }
  }
  /* Codes never discount the shop's own gift cards (workers/routes/promo-
     preview.js explains the arbitrage). Not CMS-editable: it states a rule
     the Worker enforces, not a preference. */
  function promoGiftCardPurchaseNotice() {
    return tr(
      "cart.promoGiftCardPurchase",
      null,
      "Codes can't be used to buy gift cards. Take the gift card out of the cart to use one."
    );
  }
  /* True while the cart holds the gift-card product: a code stays idle
     exactly as it does behind an applied card. */
  function buyingGiftCard() {
    return state.items.some(function (it) {
      return it && String(it.id) === GIFT_CARD_ID;
    });
  }

  function promoCodeToSend() {
    var siteCfg = (root.YL_CONTENT && root.YL_CONTENT.site) || {};
    if (siteCfg.enablePromoCodes === false) return null;
    if (!state.appliedPromo) return null;
    return state.appliedPromo.code;
  }

  function promoSectionHTML(siteCfg, promoDiscount) {
    var prompt =
      typeof siteCfg.promoCodePrompt === "string" && siteCfg.promoCodePrompt.trim()
        ? siteCfg.promoCodePrompt.trim()
        : "Add promo code";
    var tagIcon =
      '<svg class="yl-cart-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>';
    var promo = state.appliedPromo;
    var buyingCard = buyingGiftCard();
    var html = '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap">';
    if (promo && buyingCard) {
      html +=
        '<div class="yl-cart-giftcard-applied yl-cart-promo-applied yl-cart-promo-idle">' +
        '  <div class="yl-cart-giftcard-applied-info">' +
        '    <span class="yl-cart-giftcard-applied-code">' +
        tagIcon +
        " " +
        escapeHtml(promo.code) +
        "</span>" +
        '    <span class="yl-cart-giftcard-applied-bal yl-cart-promo-notice">' +
        escapeHtml(promoGiftCardPurchaseNotice()) +
        "</span>" +
        "  </div>" +
        '  <button type="button" class="yl-cart-giftcard-remove yl-cart-promo-remove" aria-label="' +
        escapeHtml(tr("cart.promoRemove", null, "Remove promo code")) +
        '">' +
        escapeHtml(tr("cart.remove", null, "Remove")) +
        "</button>" +
        "</div>";
    } else if (promo) {
      var terms =
        promo.kind === "percent"
          ? tr("tpl.promoPercentOff", { percent: promo.percentOff }, promo.percentOff + "% off")
          : tr(
              "tpl.promoAmountOff",
              { amount: money(promo.amountOffCents / 100) },
              money(promo.amountOffCents / 100) + " off"
            );
      var detail = terms;
      if (promo.minimumAmountCents > 0 && !(promoDiscount > 0)) {
        detail = tr(
          "tpl.promoMinimum",
          { amount: money(promo.minimumAmountCents / 100) },
          "This code needs a subtotal of at least " + money(promo.minimumAmountCents / 100) + "."
        );
      } else if (promo.firstTimeOnly) {
        detail += " · " + tr("cart.promoFirstOrder", null, "first order only");
      }
      html +=
        '<div class="yl-cart-giftcard-applied yl-cart-promo-applied">' +
        '  <div class="yl-cart-giftcard-applied-info">' +
        '    <span class="yl-cart-giftcard-applied-code">' +
        tagIcon +
        " " +
        escapeHtml(promo.code) +
        "</span>" +
        '    <span class="yl-cart-giftcard-applied-bal yl-cart-promo-terms">' +
        escapeHtml(detail) +
        "</span>" +
        "  </div>" +
        '  <button type="button" class="yl-cart-giftcard-remove yl-cart-promo-remove" aria-label="' +
        escapeHtml(tr("cart.promoRemove", null, "Remove promo code")) +
        '">' +
        escapeHtml(tr("cart.remove", null, "Remove")) +
        "</button>" +
        "</div>";
    } else {
      html +=
        '<button type="button" class="yl-cart-giftcard-toggle yl-cart-promo-toggle" aria-expanded="' +
        (state.promoOpen ? "true" : "false") +
        '">' +
        tagIcon +
        " " +
        escapeHtml(prompt) +
        "</button>" +
        '<div class="yl-cart-giftcard-form yl-cart-promo-form"' +
        (state.promoOpen ? ' style="display: flex;"' : ' style="display: none;"') +
        ">" +
        '  <div class="yl-cart-giftcard-input-row">' +
        '    <input type="text" id="yl-cart-promo-input" name="promo_code" class="yl-cart-giftcard-input yl-cart-promo-input" placeholder="' +
        escapeHtml(tr("cart.promoPlaceholder", null, "Promo code")) +
        '" maxlength="48" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="' +
        escapeHtml(tr("cart.promoPlaceholder", null, "Promo code")) +
        '" value="' +
        escapeHtml(state.promoDraft || "") +
        '"' +
        (state.promoError ? ' aria-invalid="true" aria-describedby="yl-cart-promo-msg"' : "") +
        ">" +
        '    <button type="button" class="yl-cart-giftcard-btn yl-cart-promo-btn"' +
        (state.promoLoading ? " disabled" : "") +
        ">" +
        (state.promoLoading
          ? tr("cart.checking", null, "Checking…")
          : tr("cart.apply", null, "Apply")) +
        "</button>" +
        "  </div>" +
        (buyingCard
          ? '  <div class="yl-cart-promo-hint">' +
            escapeHtml(promoGiftCardPurchaseNotice()) +
            "</div>"
          : "") +
        (state.promoError
          ? '  <div class="yl-cart-giftcard-msg yl-cart-promo-msg" id="yl-cart-promo-msg" role="alert">' +
            escapeHtml(state.promoError) +
            "</div>"
          : "") +
        "</div>";
    }
    return html + "</div>";
  }

  function bindPromoControls() {
    if (!footEl) return;
    var toggle = footEl.querySelector(".yl-cart-promo-toggle");
    if (toggle) {
      toggle.addEventListener("click", function () {
        state.promoOpen = !state.promoOpen;
        state.promoError = "";
        render();
        restoreFooterFocus(state.promoOpen ? ".yl-cart-promo-input" : ".yl-cart-promo-toggle");
      });
    }
    var applyBtn = footEl.querySelector(".yl-cart-promo-btn");
    var input = footEl.querySelector(".yl-cart-promo-input");
    function doApplyPromo() {
      if (!input) return;
      var raw = input.value;
      /* Whatever was typed stays in the box, and focus stays on the box, on
         EVERY way this can fail. The empty and malformed paths re-rendered
         and left focus on <body>; only the Worker's refusals put it back. */
      state.promoDraft = String(raw || "");
      if (!String(raw || "").trim()) {
        state.promoError = tr("cart.promoEnterCode", null, "Please enter a promo code.");
        render();
        restorePromoFocus();
        return;
      }
      var code = normalizePromoCode(raw);
      if (!code) {
        state.promoError = promoCopy("malformed");
        track("Promo Code Rejected", { reason: "malformed" });
        render();
        restorePromoFocus();
        return;
      }
      state.promoLoading = true;
      state.promoError = "";
      render();
      /* Apply is disabled while the code is checked and cannot hold focus;
         the box can. */
      restorePromoFocus();
      checkPromoCode(code, state.items)
        .then(function (data) {
          state.promoLoading = false;
          var hadFocus = focusIsIn(".yl-cart-promo-wrap");
          if (applyPromoCode(data)) {
            if (hadFocus) restoreFooterFocus(".yl-cart-promo-remove");
          } else {
            var reason = promoReasonClass(data && data.reason);
            state.promoError = promoCopy(reason, data);
            track("Promo Code Rejected", { reason: reason });
            var elsewhere = hadFocus ? "" : focusedFooterId();
            render();
            if (hadFocus) restorePromoFocus();
            else if (elsewhere) restoreFooterFocus("#" + elsewhere);
          }
        })
        .catch(function (err) {
          state.promoLoading = false;
          var hadFocus = focusIsIn(".yl-cart-promo-wrap");
          var reason = promoReasonClass(err && err.reason ? err.reason : "network");
          state.promoError = promoCopy(reason);
          track("Promo Code Rejected", { reason: reason });
          var elsewhere = hadFocus ? "" : focusedFooterId();
          render();
          if (hadFocus) restorePromoFocus();
          else if (elsewhere) restoreFooterFocus("#" + elsewhere);
        });
    }
    if (applyBtn) applyBtn.addEventListener("click", doApplyPromo);
    if (input) {
      input.addEventListener("input", function () {
        state.promoDraft = input.value || "";
      });
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          doApplyPromo();
        }
      });
    }
    var removeBtn = footEl.querySelector(".yl-cart-promo-remove");
    if (removeBtn) {
      removeBtn.addEventListener("click", function () {
        state.appliedPromo = null;
        state.promoOpen = false;
        state.promoError = "";
        state.promoDraft = "";
        promoCartSig = null;
        save();
        render();
        restoreFooterFocus(".yl-cart-promo-toggle");
        announce(tr("cart.promoRemoved", null, "Promo code removed"));
      });
    }
  }

  function restorePromoFocus() {
    restoreFooterFocus(".yl-cart-promo-input");
  }

  /* The id of the footer control that has focus, when it has one. A late
     answer re-renders the footer; the shopper may be typing in another box
     by then, and the re-render must hand that box its focus back. */
  function focusedFooterId() {
    var active = typeof document !== "undefined" ? document.activeElement : null;
    if (!active || !footEl || typeof footEl.contains !== "function") return "";
    return footEl.contains(active) && /^[A-Za-z][\w-]*$/.test(active.id || "") ? active.id : "";
  }

  /* Attach a Worker verdict to the cart. False (nothing changes) unless the
     verdict is a valid one; the caller says why. Public on YLCart so a
     welcome or birthday page can hand its freshly minted code straight to
     the drawer. */
  function applyPromoCode(verdict) {
    var normalized = normalizeAppliedPromo(verdict);
    if (!normalized) return false;
    state.appliedPromo = normalized;
    state.promoOpen = false;
    state.promoError = "";
    state.promoDraft = "";
    promoCartSig = cartSignature(state.items);
    save();
    render();
    var off = money(promoDiscountFor(normalized, subtotal(state.items)));
    announce(
      tr(
        "tpl.promoApplied",
        { code: normalized.code, amount: off },
        "Promo code " + normalized.code + " applied (" + off + " off)"
      )
    );
    /* No properties: the code itself is the owner's marketing, and which one
       was used is Stripe's report to make. That a code was applied is the
       thing worth counting. */
    track("Promo Code Applied");
    return true;
  }

  /* Re-check the code with the Worker once the cart has stopped changing.
     The estimate shown in the meantime is promoDiscountFor's, from the
     code's own terms, so the number is right before the request and the
     request only confirms (or, past a minimum or an expiry, withdraws) it. */
  var promoCartSig = null;
  var promoRevalidateTimer = null;
  function cartSignature(items) {
    return (items || [])
      .map(function (it) {
        return [it.id, it.variantLabel || "", it.qty, (it.boxProductIds || []).join("+")].join(":");
      })
      .join("|");
  }
  function schedulePromoRevalidate() {
    var sig = cartSignature(state.items);
    if (promoCartSig === null) {
      promoCartSig = sig;
      return;
    }
    if (sig === promoCartSig) return;
    promoCartSig = sig;
    if (promoRevalidateTimer) clearTimeout(promoRevalidateTimer);
    promoRevalidateTimer = setTimeout(revalidatePromo, PROMO_REVALIDATE_MS);
  }
  function revalidatePromo() {
    promoRevalidateTimer = null;
    var promo = state.appliedPromo;
    if (!promo || buyingGiftCard() || !state.items.length) return;
    checkPromoCode(promo.code, state.items)
      .then(function (data) {
        if (!state.appliedPromo || state.appliedPromo.code !== promo.code) return;
        if (data && data.valid) {
          state.appliedPromo = normalizeAppliedPromo(data) || state.appliedPromo;
          save();
          render();
          return;
        }
        var reason = promoReasonClass(data && data.reason);
        track("Promo Code Rejected", { reason: reason });
        if (reason === "minimum_not_met") {
          /* Still a live code, just not for this cart: it stays applied, the
             discount line drops to nothing and the terms say what is needed
             (promoSectionHTML). Adding the missing amount brings it back
             without retyping. */
          state.appliedPromo.minimumAmountCents = Number(data.minimumAmountCents) || 0;
          save();
          render();
          return;
        }
        if (!isFatalPromoReason(reason)) return;
        state.appliedPromo = null;
        state.promoOpen = true;
        state.promoError = promoCopy(reason, data);
        promoCartSig = null;
        save();
        render();
        announce(state.promoError);
      })
      .catch(function () {
        /* Throttled or offline: the local estimate stands and the Worker has
           the final word at checkout. */
      });
  }

  /* The one supported way to attach a gift card to the cart. gift-card.js
     used to write yl_applied_gift_card straight into localStorage and hope
     the drawer picked it up: it stored the whole balance response, it wrote
     an unvalidated shape, and in the same tab nothing re-read storage, so the
     card only appeared after a reload. */
  function applyGiftCard(gc) {
    var normalized = normalizeGiftCard(gc);
    if (!normalized) return false;
    var idx = -1;
    for (var i = 0; i < state.appliedGiftCards.length; i++) {
      if (state.appliedGiftCards[i].code === normalized.code) {
        idx = i;
        break;
      }
    }
    if (idx !== -1) {
      state.appliedGiftCards[idx] = normalized;
    } else {
      if (state.appliedGiftCards.length >= MAX_GIFT_CARDS) return false;
      state.appliedGiftCards.push(normalized);
    }
    state.giftCardOpen = false;
    state.giftCardError = "";
    save();
    render();
    announce(
      "Gift card " + normalized.code + " applied (" + money(normalized.balance) + " available)"
    );
    track("Gift Card Applied");
    return true;
  }

  /* Kept on the public surface so an old inline handler or a cached page
     gets a rejected promise rather than a TypeError. It never touches the
     network: redeem-points is deleted and mints nothing, and deducting the
     wallet balance for a voucher that will never exist is worse than doing
     nothing at all. */
  function redeemLoyaltyPoints() {
    return Promise.reject(new Error(REDEEM_UNAVAILABLE));
  }

  function restoreCartFromUrl(searchStr) {
    var search =
      searchStr !== undefined
        ? searchStr
        : typeof window !== "undefined" && window.location
          ? window.location.search
          : "";
    if (!search) return false;

    var params = new URLSearchParams(search);
    var isRecovery = params.get("recovery") === "1";
    var siteCfg = (root.YL_CONTENT && root.YL_CONTENT.site) || {};
    if (!isRecovery && siteCfg.enableShareCart === false) return false;

    var cartParam = params.get("cart");
    if (!cartParam) return false;

    var catalog = getCatalog();
    var parsedItems = parseSharedCartParam(cartParam, catalog);
    if (!parsedItems) {
      window.location.replace("/shop.html" + search);
      return false;
    }
    var stripParams = function () {
      if (typeof window !== "undefined" && window.history && window.history.replaceState) {
        try {
          params.delete("cart");
          if (isRecovery) params.delete("recovery");
          var newSearch = params.toString();
          var newUrl =
            window.location.pathname + (newSearch ? "?" + newSearch : "") + window.location.hash;
          window.history.replaceState(null, "", newUrl);
        } catch {
          /* ignore */
        }
      }
    };
    /* The other half of "Cart Shared": that event says a basket was sent, this
       one says somebody opened it. Without the pair, a shared cart looks like
       a dead end in the funnel even when it is the shop's best channel.
       Reported BEFORE the early return below, so a link whose products have
       since been retired still shows up -- itemCount 0 is the signal that a
       share link went stale, and it is the only thing sent. The basket itself
       never leaves the browser: ?cart= is not on ANALYTICS_ALLOWED_PARAMS, so
       the URL scrubber in main.js drops it from the page view too. */
    track("Shared Cart Opened", { itemCount: parsedItems.length });
    var lost = parsedItems.lost
      ? tr(
          "tpl.cartShareLost",
          { count: parsedItems.lost },
          "Items in this link we couldn't add (sold out, or a gift card): " + parsedItems.lost + "."
        )
      : "";
    if (!parsedItems.length) {
      if (isRecovery) stripParams();
      if (lost) {
        openDrawer();
        showNotice(lost);
      }
      return false;
    }

    if (isRecovery && state.items.length) {
      var incomingKeys = Object.create(null);
      parsedItems.forEach(function (item) {
        incomingKeys[lineKey(item)] = true;
      });
      state.items = state.items.filter(function (existing) {
        return !incomingKeys[lineKey(existing)];
      });
    }
    parsedItems.forEach(function (item) {
      state.items = addToList(state.items, item);
    });
    save();
    render();
    updateBadges();
    stripParams();
    openDrawer();
    if (lost) showNotice(lost);
    announce(
      "Shared cart loaded with " +
        parsedItems.length +
        " item" +
        (parsedItems.length === 1 ? "" : "s") +
        "! " +
        lost
    );
    return true;
  }

  function readBuyNowItemFromButton(btn) {
    if (!btn) return null;
    var srcBtn = btn;
    var d = (srcBtn && srcBtn.dataset) || {};
    var id = d.itemId || (srcBtn.getAttribute && srcBtn.getAttribute("data-item-id")) || "";
    if (!id && typeof btn.closest === "function") {
      var scope = btn.closest(".pdp-details, .pdp-actions, .card") || document;
      var addPeer =
        scope && typeof scope.querySelector === "function"
          ? scope.querySelector("#pdpAddToCart, .yl-add-item")
          : null;
      if (addPeer) {
        srcBtn = addPeer;
        d = addPeer.dataset || {};
        id = d.itemId || (addPeer.getAttribute && addPeer.getAttribute("data-item-id")) || "";
      }
    }
    if (!id) return null;
    var getAttr = function (dataKey, attrName) {
      if (d && d[dataKey] !== undefined && d[dataKey] !== "") return d[dataKey];
      return srcBtn.getAttribute ? srcBtn.getAttribute(attrName) || "" : "";
    };
    var parsedMax = parseInt(getAttr("itemMaxQuantity", "data-item-max-quantity"), 10);
    return {
      id: id,
      name: getAttr("itemName", "data-item-name") || id,
      variantLabel: getAttr("itemCustom1Value", "data-item-custom1-value") || "",
      qty: startQtyFromAttr(getAttr("itemQuantity", "data-item-quantity")),
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null
    };
  }

  function showBuyNowError(btn, msg) {
    announce(tr("tpl.checkoutErrorAnnounce", { message: msg }, "Checkout error: " + msg));
    var parent = (btn && btn.parentNode) || null;
    if (parent && typeof parent.querySelector === "function") {
      var errEl = parent.querySelector(".yl-buy-now-error");
      if (!errEl) {
        errEl = document.createElement("p");
        errEl.className = "yl-buy-now-error yl-cart-error";
        errEl.setAttribute("role", "alert");
        parent.appendChild(errEl);
      }
      errEl.textContent = msg;
      return;
    }
    showCheckoutError(msg);
  }

  function buyNow(itemOrBtn, btnEl) {
    if (checkoutInFlight || checkoutPhase === "redirecting") return Promise.resolve(false);
    /* An element, whatever attributes it has. This used to add "and has no
       id", to tell a button from an item object -- and every product page's
       Buy Now button has one (id="pdpBuyNow"), so the button itself was sent
       as the item and the Worker answered "Product not found: pdpBuyNow". */
    var isDomBtn =
      !!itemOrBtn &&
      typeof itemOrBtn === "object" &&
      (itemOrBtn.nodeType === 1 ||
        !!itemOrBtn.tagName ||
        typeof itemOrBtn.getAttribute === "function");
    var btn = btnEl || (isDomBtn ? itemOrBtn : null);
    var item = isDomBtn ? readBuyNowItemFromButton(itemOrBtn) : itemOrBtn;
    var payload = buildBuyNowPayload(item);
    if (!payload) return Promise.resolve(false);

    checkoutInFlight = true;
    clearRedirectGuard();
    var origLabel = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      /* Nothing is being redirected until the Worker answers with a URL. */
      btn.textContent = tr("cart.startingCheckout", null, "Starting checkout…");
      var oldErr =
        btn.parentNode && typeof btn.parentNode.querySelector === "function"
          ? btn.parentNode.querySelector(".yl-buy-now-error")
          : null;
      if (oldErr && oldErr.parentNode) oldErr.parentNode.removeChild(oldErr);
    }

    track("Checkout Start", {
      itemCount: payload.items[0].qty,
      isBuyNow: true
    });

    function restoreBtn() {
      if (activeBuyNowRestore === restoreBtn) activeBuyNowRestore = null;
      checkoutInFlight = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = origLabel || "Buy Now";
      }
    }

    function startBuyNowRedirect() {
      if (btn) {
        btn.disabled = true;
        btn.textContent = tr("cart.redirecting", null, "Redirecting…");
      }
      markRedirecting(restoreBtn);
    }

    var stripePk = getStripePublishableKey();

    return postCheckout(payload)
      .then(function (out) {
        var res = out.res;
        var data = out.data;
        var clientSecret = data && (data.clientSecret || data.client_secret);
        if (res && res.ok && stripePk && clientSecret) {
          return openEmbeddedCheckout(clientSecret, data.url || "").then(function (result) {
            if (result && (result.mode === "hosted" || result.mode === "hosted-fallback")) {
              startBuyNowRedirect();
            } else {
              restoreBtn();
            }
            return result;
          });
        }
        if (res && res.ok && data && data.url) {
          startBuyNowRedirect();
          window.location = data.url;
          return { mode: "hosted", url: data.url };
        }
        throw checkoutRefusal(res, data);
      })
      .catch(function (err) {
        restoreBtn();
        var msg = (err && err.shopperMessage) || networkCheckoutError(err);
        showBuyNowError(btn, msg);
        track("Checkout Failed", { reason: checkoutFailureReason(err) });
        return false;
      });
  }

  /* ---------------- Init / wiring ---------------- */

  var initialized = false;
  function init(opts) {
    opts = opts || {};
    if (initialized && !opts.force) return;
    initialized = true;
    load();
    ensureDrawer();
    updateBadges();
    /* A code restored from storage is re-checked once when its last check
       is older than PROMO_RECHECK_MS: it may have expired or been used up
       overnight, and until the cart changes nothing else would ask. Not on
       every page load -- each check is a Stripe lookup and a slot of the
       5-a-minute limiter. The Worker has the final word at checkout. */
    if (
      state.appliedPromo &&
      state.items.length &&
      Date.now() - Number(state.appliedPromo.checkedAt || 0) > PROMO_RECHECK_MS
    ) {
      promoCartSig = cartSignature(state.items);
      setTimeout(revalidatePromo, 0);
    }
    if (state.loadNotice) {
      announce(state.loadNotice);
      /* Say it on screen too, not only to the live region (verify-B M-12). */
      state.storageNotice = state.loadNotice;
      state.loadNotice = "";
    }

    var siteCfg = (root.YL_CONTENT && root.YL_CONTENT.site) || {};
    if (siteCfg.enableShareCart !== false) {
      restoreCartFromUrl();
    }

    if (typeof window !== "undefined" && window.location && window.location.search) {
      var params = new URLSearchParams(window.location.search);
      var market = params.get("pickup_market") || params.get("pickup");
      /* Only a market that is actually on the calendar switches pickup on,
         and it is stored under the same label the pickup <select> and the
         Worker (findPickupEvent) match on. Any slug used to flip isPickup
         with the raw text as the "market": a past event's card, or a typed
         URL, showed $0 shipping in the drawer and then the Worker -- which
         only honours upcoming markets -- charged shipping at Stripe. */
      var matchedPickup =
        market && siteCfg.enableLocalPickup !== false ? resolvePickupMarket(market) : null;
      if (matchedPickup) {
        state.isPickup = true;
        state.pickupMarket = matchedPickup;
        save();
        render();
      }
    }

    // Add to Cart (buttons keep their existing classes/attributes --
    // .yl-add-item is a holdover name for "the add-to-cart button class,"
    // not a reference to any particular cart backend).
    document.addEventListener("click", function (e) {
      var buyNowBtn = e.target.closest(".yl-buy-now");
      if (buyNowBtn) {
        e.preventDefault();
        buyNow(buyNowBtn, buyNowBtn);
        return;
      }
      var addBtn = e.target.closest(".yl-add-item, [data-yl-add]");
      if (addBtn) {
        e.preventDefault();
        addItemFromButton(addBtn);
        return;
      }
      // Cart icon in the nav opens our drawer.
      var toggle = e.target.closest(".cart-toggle, [data-yl-cart-open]");
      if (toggle) {
        e.preventDefault();
        /* Deliberately NOT inside openDrawer(): five of that function's six
           callers are auto-opens straight after an add, so hooking it there
           would have counted every Add to Cart twice over. This is the branch
           where the shopper actually reached for the cart. */
        track("Cart Opened", { itemCount: totalCount(state.items) });
        openDrawer();
      }
    });

    // Cross-tab sync: when the cart changes in another tab, this tab's
    // localStorage fires a `storage` event -- reload state and re-render so
    // the badge/drawer never show stale counts across tabs.
    /* Only the items key was watched, so applying a gift card or ticking
       "this is a gift" in one tab left every other tab showing the old
       totals -- and a null key (localStorage.clear()) went unnoticed
       entirely. Re-read on anything load() reads. */
    window.addEventListener("storage", function (e) {
      if (!e || e.key === null || e.key === undefined || SYNCED_KEYS.indexOf(e.key) !== -1) {
        load();
        render();
        updateBadges();
      }
    });

    /* Back from Stripe (or from anywhere) through the back/forward cache:
       the document is revived exactly as it was frozen. Give Checkout back
       (resetCheckoutUi), and re-read the cart -- no `storage` event reaches
       a frozen page, so it may be stale by a whole purchase. */
    window.addEventListener("pageshow", function (e) {
      if (!e || !e.persisted) return;
      resetCheckoutUi();
      load();
      render();
      updateBadges();
      /* The page came back with the drawer still open, and the re-render
         above replaced whatever had focus: the keyboard was left on <body>
         behind a modal drawer. */
      if (drawerIsOpen && drawerClaimedPage) focusDrawer();
    });
    initPdpExpressCheckout();
  }

  /* Add a build-your-own box built by main.js's initCustomBox(). The price
     passed in is for display in the drawer only -- workers/checkout.js
     recomputes it from boxProductIds before charging anything, so a tampered
     value here can't change what the customer actually pays. */
  function addCustomBox(box) {
    if (!box || !Array.isArray(box.productIds) || !box.productIds.length) return false;
    /* The scent/blend/size for each member that has one (initCustomBox asks;
       resolveBoxChoices fills in a member with only one boxable option). A
       box still missing one is refused here too -- a caller that skipped
       the picker must not get a box fulfilment has to guess at. */
    var boxChoices = resolveBoxChoices(box.productIds, box.choices);
    if (boxChoices.missing.length) return false;
    ensureDrawer();
    var boxLine = {
      id: "custom-box",
      name: "Build-Your-Own Box (" + box.productIds.length + " items)",
      price: box.price,
      image: (function () {
        var first = box.productIds.length ? catalogProduct(box.productIds[0]) : null;
        return first && first.image ? first.image : "assets/img/gift-card.png";
      })(),
      variantLabel: "",
      variantDelta: 0,
      boxProductIds: box.productIds.slice(),
      qty: 1
    };
    // Where compositeMembers() looks, so the box draws on the chosen size's
    // shelf, and where toCheckoutPayload() sends it from.
    if (boxChoices.choices) boxLine.bundleVariants = boxChoices.choices;
    var before = lineQty(boxLine);
    state.items = addToList(state.items, boxLine);
    save();
    render();
    openDrawer();
    if (noteStockCap(boxLine, 1, before)) return false;
    announce("Custom box added to cart.");
    return true;
  }

  function checkAndApplyPromoCode(rawCode) {
    var code = normalizePromoCode(rawCode);
    if (!code) return Promise.resolve(false);
    return checkPromoCode(code, state.items)
      .then(function (data) {
        return applyPromoCode(data);
      })
      .catch(function () {
        return false;
      });
  }

  root.YLCart = {
    init: init,
    open: openDrawer,
    close: closeDrawer,
    render: render,
    clear: clear,
    add: addItem,
    addItem: addItem,
    addItems: addItems,
    addCustomBox: addCustomBox,
    refreshStock: refreshStock,
    buyNow: buyNow,
    buildBuyNowPayload: buildBuyNowPayload,
    openEmbeddedCheckout: openEmbeddedCheckout,
    getStripePublishableKey: getStripePublishableKey,
    applyGiftCard: applyGiftCard,
    applyPromoCode: applyPromoCode,
    checkAndApplyPromoCode: checkAndApplyPromoCode,
    normalizeGiftCardCode: normalizeGiftCardCode,
    getWalletPoints: getWalletPoints,
    setWalletPoints: setWalletPoints,
    redeemLoyaltyPoints: redeemLoyaltyPoints,
    restoreCartFromUrl: restoreCartFromUrl,
    parseSharedCartParam: parseSharedCartParam,
    getShippingMilestones: getShippingMilestones,
    calculateMilestoneStatus: calculateMilestoneStatus,
    count: function () {
      return totalCount(state.items);
    },
    items: function () {
      return state.items.slice();
    }
  };

  // Self-initialize: including this script on a page is the only setup
  // required. Runs after DOM parsing (this script is loaded with `defer`,
  // so DOMContentLoaded may already have fired by the time we get here).
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      init();
      consumePendingWelcomePromo();
    });
  } else {
    init();
    consumePendingWelcomePromo();
  }
  function consumePendingWelcomePromo() {
    try {
      var pending = sessionStorage.getItem("yl_pending_welcome_promo");
      if (pending) {
        sessionStorage.removeItem("yl_pending_welcome_promo");
        checkAndApplyPromoCode(pending);
      }
    } catch {
      /* storage unavailable */
    }
  }
})(typeof window !== "undefined" ? window : this);

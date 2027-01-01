/**
 * @fileoverview Lazy-loaded inline Subscribe & Save helpers and cart-drawer UI.
 * Loaded on demand by assets/js/cart.js alongside cart-drawer.js so cart.js and
 * cart-drawer.js stay within their gzipped performance budgets.
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};

  var ELIGIBLE_CATEGORIES = ["salves", "soaks", "body", "ritual"];
  var DISCOUNT_PERCENT = 10;
  var DEFAULT_INTERVAL = "every-30-days";
  var INTERVALS = [
    { key: "every-30-days", label: "Every 30 days" },
    { key: "every-60-days", label: "Every 60 days" },
    { key: "every-90-days", label: "Every 90 days" }
  ];
  var INTERVAL_MAP = {
    "every-30-days": "Every 30 days",
    "every-60-days": "Every 60 days",
    "every-90-days": "Every 90 days"
  };

  var SUB_CSS_HREF = "/assets/css/cart-subscribe.css";
  var ensureCss = () => {
    if (typeof document === "undefined") return;
    if (isFn(env().YL_ENSURE_CSS)) {
      env().YL_ENSURE_CSS(SUB_CSS_HREF);
      return;
    }
    var head = document.head || document.documentElement;
    if (!head || document.querySelector?.('link[href*="cart-subscribe.css"]')) return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = SUB_CSS_HREF;
    head.appendChild(link);
  };

  var normalizeInterval = (raw) => {
    var k = isStr(raw) ? raw.trim() : "";
    return INTERVAL_MAP[k] ? k : DEFAULT_INTERVAL;
  };

  var intervalLabel = (key) => INTERVAL_MAP[normalizeInterval(key)] || "Every 30 days";

  var computeUnitCents = (basePrice, variantDelta, discountPct) => {
    var baseCents = Math.max(
      0,
      Math.round(((Number(basePrice) || 0) + (Number(variantDelta) || 0)) * 100)
    );
    var pct = Math.max(
      0,
      Math.min(50, discountPct === undefined ? DISCOUNT_PERCENT : Number(discountPct) || 0)
    );
    return Math.max(50, Math.round(baseCents * (1 - pct / 100)));
  };

  var computeUnitDollars = (basePrice, variantDelta, discountPct) =>
    computeUnitCents(basePrice, variantDelta, discountPct) / 100;

  var isSubscribableItem = (item, catalog) => {
    if (!item || !item.id) return false;
    var u = getUtils();
    var id = String(item.id);
    if (
      id === (u.GIFT_CARD_ID || "yallternative-gift-card") ||
      id === "custom-box" ||
      id.startsWith("bundle-") ||
      id.startsWith(u.TICKET_ID_PREFIX || "ticket-") ||
      isArr(item.boxProductIds) ||
      (item.bundleVariants && Object.keys(item.bundleVariants).length > 0)
    ) {
      return false;
    }
    var list = isArr(catalog?.products) ? catalog.products : null;
    var prod = list ? list.find((p) => p && p.id === id) || null : null;
    if (list && !prod) return false;
    var target = prod || item;
    if (
      item.isGiftCard === true ||
      target.isGiftCard === true ||
      target.soldOut === true ||
      target.comingSoon === true ||
      target.inStock === false ||
      target.stock === 0
    ) {
      return false;
    }
    var cat = String(target.category || "").toLowerCase();
    return ELIGIBLE_CATEGORIES.includes(cat);
  };

  var hasSubscribedItems = (items) =>
    isArr(items) && items.some((it) => !!(it && it.subscribe === true));

  var hasGiftCardLine = (items) => {
    var gcId = getUtils().GIFT_CARD_ID || "yallternative-gift-card";
    return (
      isArr(items) && items.some((it) => it && (String(it.id) === gcId || it.isGiftCard === true))
    );
  };

  var subscriptionConflict = (state) => {
    var hasGC = hasGiftCardLine(state?.items);
    var hasPickup = !!state?.isPickup;
    if (!hasGC && !hasPickup) {
      return { blocked: false, hasGiftCard: false, hasPickup: false, reason: "" };
    }
    var tr = getUtils().tr || ((_k, v, fb) => (fb !== undefined ? fb : v));
    var reason =
      hasGC && hasPickup
        ? tr(
            "cart.subConflictBoth",
            "Subscriptions ship directly and do not combine with local market pickup or gift cards."
          )
        : hasGC
          ? tr(
              "cart.subConflictGiftCard",
              "Subscriptions ship directly and do not combine with gift card lines."
            )
          : tr(
              "cart.subConflictPickup",
              "Subscriptions ship directly and do not combine with local market pickup."
            );
    return { blocked: true, hasGiftCard: hasGC, hasPickup: hasPickup, reason: reason };
  };

  var subscriptionSavings = (items) => {
    if (!isArr(items)) return 0;
    var cents = 0;
    for (var it of items) {
      if (!it || it.subscribe !== true) continue;
      var qty = Math.max(1, Number(it.qty) || 1);
      var baseCents = Math.max(
        0,
        Math.round(((Number(it.price) || 0) + (Number(it.variantDelta) || 0)) * 100)
      );
      var subCents = computeUnitCents(it.price, it.variantDelta, DISCOUNT_PERCENT);
      cents += Math.max(0, baseCents - subCents) * qty;
    }
    return Math.round(cents) / 100;
  };

  var renderPriceHTML = (it, baseUnitPrice, subUnitPrice, money, escapeHtml, tr) => {
    var qty = Math.max(1, Number(it.qty) || 1);
    var badge = tr("cart.subSaveBadge", "Save 10%");
    return (
      '<div class="yl-cart-price-discount-row">' +
      '<s class="yl-cart-price-strike">' +
      money(baseUnitPrice * qty) +
      "</s>" +
      '<span class="yl-cart-line-total">' +
      money(subUnitPrice * qty) +
      "</span>" +
      '<span class="yl-cart-sub-save-pill">' +
      escapeHtml(badge) +
      "</span></div>" +
      (qty > 1
        ? '<span class="yl-cart-unit-price">' +
          tr("tpl.cartEach", { price: money(subUnitPrice) }, money(subUnitPrice) + " ea") +
          "</span>"
        : "")
    );
  };

  var renderLineControl = (it, key, state, ctx, escapeHtml, tr, money) => {
    ensureCss();
    var catalog = ctx.getCatalog?.();
    if (!isSubscribableItem(it, catalog)) return "";
    var active = it.subscribe === true;
    var conflict = subscriptionConflict(state);
    var keyEsc = escapeHtml(key);
    var nameEsc = escapeHtml(it.name || it.id);

    if (active && !conflict.hasGiftCard) {
      var curInterval = normalizeInterval(state.subscribeInterval);
      var intervalLabels = {
        "every-30-days": tr("sub.every30", "Every 30 days"),
        "every-60-days": tr("sub.every60", "Every 60 days"),
        "every-90-days": tr("sub.every90", "Every 90 days")
      };
      var opts = INTERVALS.map(
        (o) =>
          '<option value="' +
          o.key +
          '"' +
          (o.key === curInterval ? " selected" : "") +
          ">" +
          escapeHtml(intervalLabels[o.key] || o.label) +
          "</option>"
      ).join("");
      var switchLbl = tr("sub.saveLabel", "Subscribe & Save 10%");
      var selAria = tr(
        "tpl.subIntervalAria",
        { item: it.name || it.id },
        "Delivery schedule for " + (it.name || it.id)
      );
      return (
        '<div class="yl-cart-sub-slot">' +
        '<div class="yl-cart-sub-panel">' +
        '<button type="button" role="switch" aria-checked="true" class="yl-cart-sub-switch-wrap yl-cart-sub-switch" data-cart-action="toggle-subscribe" data-key="' +
        keyEsc +
        '" aria-label="' +
        escapeHtml(switchLbl + " for " + (it.name || it.id)) +
        '">' +
        '<span class="yl-cart-sub-track" aria-hidden="true"><span class="yl-cart-sub-thumb"></span></span>' +
        "<span>" +
        escapeHtml(switchLbl) +
        "</span></button>" +
        '<span class="yl-select-wrap"><select class="yl-cart-sub-interval" name="subscribe-interval" data-cart-action="subscribe-interval" data-key="' +
        keyEsc +
        '" aria-label="' +
        escapeHtml(selAria) +
        '">' +
        opts +
        "</select></span>" +
        "</div></div>"
      );
    }

    var subUnit = computeUnitDollars(it.price, it.variantDelta, DISCOUNT_PERCENT);
    var qty = Math.max(1, Number(it.qty) || 1);
    var upgradePrice = money(subUnit * qty);
    var btnLabel = tr(
      "tpl.subUpgradeBtn",
      { price: upgradePrice },
      "Upgrade to Subscribe & Save 10% (" + upgradePrice + ")"
    );
    var helperId = conflict.blocked ? "yl-sub-help-" + keyEsc.replace(/[^a-zA-Z0-9_-]/g, "_") : "";
    return (
      '<div class="yl-cart-sub-slot">' +
      '<button type="button" class="yl-cart-sub-upgrade" data-cart-action="toggle-subscribe" data-key="' +
      keyEsc +
      '" aria-pressed="false" aria-label="' +
      escapeHtml(btnLabel + " for " + nameEsc) +
      '"' +
      (conflict.blocked ? ' disabled aria-describedby="' + helperId + '"' : "") +
      ">" +
      escapeHtml(btnLabel) +
      "</button>" +
      (conflict.blocked
        ? '<p class="yl-cart-sub-helper" id="' +
          helperId +
          '">' +
          escapeHtml(conflict.reason) +
          "</p>"
        : "") +
      "</div>"
    );
  };

  var renderScheduleNote = (state, escapeHtml, tr) => {
    if (!hasSubscribedItems(state?.items)) return "";
    return (
      '<p class="yl-cart-sub-schedule-note">' +
      escapeHtml(tr("cart.subScheduleNote", "Subscribed items share one delivery schedule.")) +
      "</p>"
    );
  };

  var renderSavingsRow = (savings, escapeHtml, tr, money) => {
    if (!(Number(savings) > 0)) return "";
    return (
      '<div class="yl-cart-discount-line yl-cart-sub-savings-line"><span>' +
      escapeHtml(tr("cart.subSavingsRow", "Subscribe & Save (10% included)")) +
      "</span><strong>-" +
      money(savings) +
      "</strong></div>"
    );
  };

  var subscriptionRecurringTotal = (items) => {
    if (!isArr(items)) return 0;
    var cents = 0;
    for (var it of items) {
      if (!it || it.subscribe !== true) continue;
      var qty = Math.max(1, Number(it.qty) || 1);
      cents += computeUnitCents(it.price, it.variantDelta, DISCOUNT_PERCENT) * qty;
    }
    return Math.round(cents) / 100;
  };

  var renderFirstDeliveryDisclosure = (state, escapeHtml, tr, money) => {
    if (!hasSubscribedItems(state?.items)) return "";
    var renewTotal = subscriptionRecurringTotal(state.items);
    var cadence = intervalLabel(state.subscribeInterval).toLowerCase();
    var priceStr = money(renewTotal);
    var text = tr(
      "tpl.subFirstDeliveryNote",
      { price: priceStr, cadence: cadence },
      "Promo codes, rewards, gift cards, and free gifts apply to your first delivery only. Future deliveries renew at " +
        priceStr +
        " " +
        cadence +
        "."
    );
    return '<p class="yl-cart-sub-disclosure">' + escapeHtml(text) + "</p>";
  };

  var renderPickupHelper = (state, escapeHtml, tr) => {
    if (!hasSubscribedItems(state?.items)) return "";
    return (
      '<p class="yl-cart-sub-helper" id="yl-cart-pickup-sub-note">' +
      escapeHtml(
        tr(
          "cart.subPickupBlocked",
          "Subscriptions ship directly and do not combine with local market pickup."
        )
      ) +
      "</p>"
    );
  };

  var api = {
    ELIGIBLE_CATEGORIES,
    DISCOUNT_PERCENT,
    DEFAULT_INTERVAL,
    INTERVALS,
    ensureCss,
    normalizeInterval,
    intervalLabel,
    computeUnitCents,
    computeUnitDollars,
    isSubscribableItem,
    hasSubscribedItems,
    hasGiftCardLine,
    subscriptionConflict,
    subscriptionSavings,
    subscriptionRecurringTotal,
    renderPriceHTML,
    renderLineControl,
    renderScheduleNote,
    renderSavingsRow,
    renderFirstDeliveryDisclosure,
    renderPickupHelper
  };

  root.YL_CART_SUBSCRIBE = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);

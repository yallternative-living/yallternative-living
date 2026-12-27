/* global module, require */
/**
 * @fileoverview Client-side order lookup and history display for orders.html.
 *
 * Loaded `defer`, after main.js and cart.js (both also deferred, so
 * window.YLCart and window.YL_PRODUCTS exist by the time this runs).
 *
 * No accounts, no passwords. Two states on one page:
 *   1. No token in the URL: an email form. It POSTs the address to
 *      /api/orders/request-link and shows the SAME confirmation whatever
 *      the Worker knew about that address -- the page never says "we have
 *      orders for you" or "we don't", because that would make the form a
 *      way to test whether an address has shopped here.
 *   2. ?token= in the URL (from the emailed link): the token is read, then
 *      scrubbed from the address bar before anything else happens, and
 *      GET /api/orders?token= paints the list -- date, items with
 *      quantities and unit prices, total, status, a tracking link when
 *      the parcel has one, a Reorder button, and the points balance when
 *      the loyalty switch is on. The token works once; a refresh shows
 *      the form again with a note saying why (OPENED_FLAG below).
 *      While the list loads, and when the link turns out to be spent, the
 *      answer sits ABOVE the email card with the card hidden or under it:
 *      it used to render below the card, off the bottom of every phone.
 *
 * NOTHING HERE MAY USE innerHTML WITH A SERVER STRING. Line names come
 * from Stripe by way of the catalog and tracking links from metadata a
 * human typed, so every value is set with textContent and the one href
 * goes through safeLinkUrl (http(s) only). The page sends NO analytics
 * event of its own; the pageview the tracker records drops the query
 * string (data-exclude-search), and the token is gone from the URL
 * before the page settles anyway.
 */
(function () {
  "use strict";

  var utils =
    (typeof window !== "undefined" && window.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var fulfillment =
    (typeof window !== "undefined" && window.YL_ORDER_FULFILLMENT) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./order-fulfillment.js")
      : {});

  var LINK_ENDPOINT = "/api/orders/request-link";
  var LIST_ENDPOINT = "/api/orders";
  var EMAIL_PREFS_ENDPOINT = "/api/orders/email-preferences";
  var CLAIMS_ENDPOINT = "/api/orders/claims";
  var CHANGE_REQUEST_ENDPOINT = "/api/orders/change-request";
  var GIFT_CARD_RESEND_ENDPOINT = "/api/orders/gift-card-resend";
  var GIFT_CARD_UPDATE_ENDPOINT = "/api/orders/gift-card-update";
  var GIFT_RECEIPT_ENDPOINT = "/api/gift-receipt";
  var LOYALTY_REDEEM_ENDPOINT = "/api/loyalty/redeem";
  var US_STATES = [
    ["AL", "Alabama"],
    ["AK", "Alaska"],
    ["AZ", "Arizona"],
    ["AR", "Arkansas"],
    ["CA", "California"],
    ["CO", "Colorado"],
    ["CT", "Connecticut"],
    ["DE", "Delaware"],
    ["DC", "District of Columbia"],
    ["FL", "Florida"],
    ["GA", "Georgia"],
    ["HI", "Hawaii"],
    ["ID", "Idaho"],
    ["IL", "Illinois"],
    ["IN", "Indiana"],
    ["IA", "Iowa"],
    ["KS", "Kansas"],
    ["KY", "Kentucky"],
    ["LA", "Louisiana"],
    ["ME", "Maine"],
    ["MD", "Maryland"],
    ["MA", "Massachusetts"],
    ["MI", "Michigan"],
    ["MN", "Minnesota"],
    ["MS", "Mississippi"],
    ["MO", "Missouri"],
    ["MT", "Montana"],
    ["NE", "Nebraska"],
    ["NV", "Nevada"],
    ["NH", "New Hampshire"],
    ["NJ", "New Jersey"],
    ["NM", "New Mexico"],
    ["NY", "New York"],
    ["NC", "North Carolina"],
    ["ND", "North Dakota"],
    ["OH", "Ohio"],
    ["OK", "Oklahoma"],
    ["OR", "Oregon"],
    ["PA", "Pennsylvania"],
    ["PR", "Puerto Rico"],
    ["RI", "Rhode Island"],
    ["SC", "South Carolina"],
    ["SD", "South Dakota"],
    ["TN", "Tennessee"],
    ["TX", "Texas"],
    ["UT", "Utah"],
    ["VT", "Vermont"],
    ["VA", "Virginia"],
    ["WA", "Washington"],
    ["WV", "West Virginia"],
    ["WI", "Wisconsin"],
    ["WY", "Wyoming"]
  ];
  var CONTACT_EMAIL = "orders@yallternativeliving.com";
  var MAX_CLAIM_PHOTOS = 3;
  var MAX_PHOTO_BYTES = 4 * 1024 * 1024;
  var MAX_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
  var ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
  /* sessionStorage, this tab only: holds the short-lived read-only
     sessionToken minted when the one-time emailed link is burned (plus
     OPENED_FLAG as a fallback if no sessionToken was issued). Never an
     email address, never in the URL. */
  var OPENED_FLAG = "yl_orders_link_opened";
  var SESSION_TOKEN_KEY = "yl_orders_session_token";
  /* Short-lived order_claim token returned by GET /api/orders or POST /api/order-status.
     Kept strictly in closure memory — never written to the URL, localStorage, or sessionStorage. */
  var claimSessionToken = "";

  function setClaimToken(token) {
    claimSessionToken = typeof token === "string" ? token : "";
  }

  /**
   * Translates a dictionary key with variable substitution or fallback.
   *
   * Renders a dictionary key through the translator (window.YL_T) with
   * English as the fallback -- the same helper cart.js uses.
   *
   * @param {string} key Dictionary key to translate.
   * @param {?Object<string, *>=} vars Interpolation variables for the translation.
   * @param {string=} fallbackEn Default English string if key is untranslated.
   * @return {string} Translated string or fallback text.
   */
  function tr(key, vars, fallbackEn) {
    if (vars) templates[fallbackEn] = { key: key, vars: vars };
    var t = typeof window !== "undefined" ? window.YL_T : null;
    /* English is written here, with its plurals; the dictionary's English
       ("Your orders (1)") is only what a translation is made from. */
    if (typeof t !== "function" || !inSpanish()) return fallbackEn;
    var out;
    try {
      out = t(key, vars || {});
    } catch (e) {
      return fallbackEn;
    }
    if (typeof out !== "string" || !out || out === key) return fallbackEn;
    /* Until the Spanish has loaded, t() answers with the dictionary's English. */
    if (vars) templates[out] = { key: key, vars: vars };
    return out;
  }

  /* English line -> the template that says it in another language. The page
     is often drawn before the dictionary has loaded, and the translator can
     only match whole phrases, so a line with a date or a total in it needs
     its template on the element (see el()) to be translated later. */
  var templates = Object.create(null);

  /** @return {boolean} Whether the shopper reads the site in Spanish. */
  function inSpanish() {
    try {
      if (
        typeof window !== "undefined" &&
        window.YL_TRANSLATOR &&
        typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
      ) {
        var live = window.YL_TRANSLATOR.getCurrentLanguage();
        if (typeof live === "string" && live.toLowerCase() === "es") return true;
      }
    } catch (e) {
      void e;
    }
    var stored = null;
    try {
      stored = localStorage.getItem("yl-lang");
      if (stored === "es") return true;
    } catch (e) {
      void e;
    }
    try {
      if (
        stored !== "en" &&
        typeof window !== "undefined" &&
        window.location &&
        window.location.search
      ) {
        var fromUrl = new URLSearchParams(window.location.search).get("lang");
        if (fromUrl && fromUrl.toLowerCase() === "es") return true;
      }
    } catch (e) {
      void e;
    }
    return false;
  }

  var siteFlagEnabled = utils.siteFlagEnabled;

  var money =
    typeof fulfillment.formatOrderAmount === "function"
      ? fulfillment.formatOrderAmount
      : function () {
          return "";
        };

  function placedOn(seconds) {
    return typeof fulfillment.formatOrderPlacedAt === "function"
      ? fulfillment.formatOrderPlacedAt(seconds, inSpanish() ? "es" : undefined)
      : "";
  }

  /**
   * Maps an order fulfillment or payment status to a localized display label.
   *
   * The same words order-status.html uses for the same metadata, so an order
   * never reads "Shipped" on one page and something else on the other.
   *
   * @param {?string} status Raw order status string from backend metadata.
   * @return {string} Localized status label.
   */
  function statusWords(status, delivery) {
    var s = String(status || "")
      .trim()
      .toLowerCase();
    var d = String(delivery || "")
      .trim()
      .toLowerCase();
    if (s === "shipped" || s === "fulfilled") {
      if (d === "pickup") return tr("orders.pickedUp", null, "Picked up");
      if (d === "workshop") return tr("orders.attended", null, "Attended");
      if (d === "digital") return tr("orders.sent", null, "Sent");
      return tr("orders.shipped", null, "Shipped");
    }
    if (s === "delivered") {
      if (d === "workshop") return tr("orders.attended", null, "Attended");
      return tr("orders.delivered", null, "Delivered");
    }
    if (s === "refunded") return tr("orders.refunded", null, "Refunded");
    if (s === "cancelled" || s === "canceled") return tr("orders.cancelled", null, "Cancelled");
    /* A disputed order fell through to "Paid, being packed". */
    if (s === "disputed") return tr("orders.disputed", null, "Under review");
    /* The webhook writes this once the card issuer sides with the buyer:
       the money went back, and "Paid, being packed" was untrue twice over. */
    if (s === "disputed_lost") return tr("orders.refunded", null, "Refunded");
    if (d === "pickup") return tr("orders.pickupProcessing", null, "Paid, market pick-up");
    if (d === "workshop") return tr("orders.workshopReserved", null, "Seat reserved");
    if (d === "digital") return tr("orders.digitalProcessing", null, "Paid, delivered by email");
    return tr("orders.processing", null, "Paid, being packed");
  }

  var safeLinkUrl =
    typeof fulfillment.safeHttpUrl === "function"
      ? fulfillment.safeHttpUrl
      : function () {
          return "";
        };

  /**
   * Creates an HTML element with optional class name and text content.
   *
   * @param {string} tag HTML tag name to create.
   * @param {?string=} className Optional CSS class name string.
   * @param {?string=} text Optional text content to assign via textContent.
   * @return {!HTMLElement} The newly created DOM element.
   */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    var tpl = typeof text === "string" ? templates[text] : null;
    if (tpl && tpl.key && typeof node.setAttribute === "function") {
      node.setAttribute("data-i18n-tpl", tpl.key);
      node.setAttribute("data-i18n-vars", JSON.stringify(tpl.vars));
    }
    return node;
  }

  /** An aria-label, with the template that translates it when it has one. */
  function label(node, text) {
    node.setAttribute("aria-label", text);
    var tpl = typeof text === "string" ? templates[text] : null;
    if (!tpl || !tpl.key) return;
    node.setAttribute("data-i18n-tpl-aria-label", tpl.key);
    node.setAttribute("data-i18n-vars", JSON.stringify(tpl.vars));
  }

  /**
   * Generates a pre-filled mailto URI for manual customer support requests.
   *
   * @return {string} Encoded mailto URL string.
   */
  function mailtoHref() {
    return (
      "mailto:" +
      CONTACT_EMAIL +
      "?subject=" +
      encodeURIComponent("My orders") +
      "&body=" +
      encodeURIComponent("Hi! I'd like to see my past orders. The email I ordered with is: ")
    );
  }

  /* ---------------------------------------------------------- the catalog */

  function catalogProduct(id) {
    var cat = window.YL_PRODUCTS || {};
    var list = Array.isArray(cat.products) ? cat.products : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  function catalogBundle(id) {
    var bare = String(id || "").replace(/^bundle-/, "");
    if (!bare) return null;
    var cat = window.YL_PRODUCTS || {};
    var list = Array.isArray(cat.bundles) ? cat.bundles : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === bare) return list[i];
    }
    return null;
  }

  function isUnavailableEntry(entry) {
    return (
      !entry ||
      entry.inStock === false ||
      entry.comingSoon === true ||
      (typeof entry.stock === "number" && entry.stock <= 0)
    );
  }

  function isOptionUnavailable(opt) {
    return (
      !opt ||
      opt.inStock === false ||
      opt.soldOut === true ||
      (typeof opt.stock === "number" && opt.stock <= 0)
    );
  }

  function matchVariantOption(options, wanted) {
    var clean = String(wanted || "").trim();
    if (!clean) return null;
    for (var k = 0; k < options.length; k++) {
      var o = options[k] || {};
      if (o.label === clean || o.name === clean || o.id === clean) return o;
    }
    return null;
  }

  function isKitLine(line) {
    var kind = String((line && line.kind) || "");
    var pid = String((line && line.productId) || "");
    return (
      kind === "gift-set" ||
      kind === "bundle" ||
      kind === "custom-box" ||
      pid === "custom-box" ||
      Boolean(pid && catalogBundle(pid))
    );
  }

  function liveBundlePrice(bundle, baseSum, deltaSum) {
    var utils = window.YL_UTILS;
    if (utils && typeof utils.bundlePriceFor === "function") {
      return utils.bundlePriceFor(bundle, baseSum, deltaSum);
    }
    var explicit = Number(bundle.price);
    if (explicit > 0) return Math.round((explicit + deltaSum) * 100) / 100;
    var pct = Number(bundle.discountPercent) || 0;
    return Math.round((baseSum + deltaSum) * (1 - pct / 100) * 100) / 100;
  }

  function rebuildBundleCartLine(line, bundle) {
    if (
      isUnavailableEntry(bundle) ||
      !Array.isArray(bundle.productIds) ||
      !bundle.productIds.length
    ) {
      return null;
    }
    var saved =
      line.bundleVariants &&
      typeof line.bundleVariants === "object" &&
      !Array.isArray(line.bundleVariants)
        ? line.bundleVariants
        : {};
    var picked = {};
    var hasPicked = false;
    var baseSum = 0;
    var deltaSum = 0;
    var firstMember = null;
    for (var m = 0; m < bundle.productIds.length; m++) {
      var pid = String(bundle.productIds[m] || "");
      var member = catalogProduct(pid);
      if (isUnavailableEntry(member)) return null;
      if (!firstMember) firstMember = member;
      baseSum += Number(member.originalPrice) || Number(member.price) || 0;
      var opts =
        member.variants && Array.isArray(member.variants.options) ? member.variants.options : null;
      if (opts && opts.length) {
        var opt = matchVariantOption(opts, saved[pid]);
        if (isOptionUnavailable(opt)) return null;
        picked[pid] = opt.label || String(saved[pid]).trim();
        hasPicked = true;
        if (typeof opt.priceDelta === "number") deltaSum += opt.priceDelta;
      }
    }
    var cartLine = {
      id: "bundle-" + bundle.id,
      name: bundle.name || line.name || bundle.id,
      price: liveBundlePrice(bundle, baseSum, deltaSum),
      image: bundle.image || (firstMember && firstMember.image) || "",
      category: bundle.category || "",
      qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
    };
    if (hasPicked) cartLine.bundleVariants = picked;
    return cartLine;
  }

  function rebuildCustomBoxCartLine(line) {
    var ids = Array.isArray(line.boxProductIds)
      ? line.boxProductIds
          .map(function (id) {
            return String(id || "").trim();
          })
          .filter(Boolean)
      : [];
    if (!ids.length) return null;
    var cat = window.YL_PRODUCTS || {};
    var cfg = cat.shop && cat.shop.customBox;
    if (!cfg || !siteFlagEnabled("enableCustomBoxBuilder")) return null;
    var minItems = Number(cfg.minItems) || 3;
    var maxItems = Number(cfg.maxItems) || 5;
    if (ids.length < minItems || ids.length > maxItems) return null;
    var seen = Object.create(null);
    for (var s = 0; s < ids.length; s++) {
      if (seen[ids[s]]) return null;
      seen[ids[s]] = true;
    }
    var eligible = Array.isArray(cfg.eligibleCategories) ? cfg.eligibleCategories : [];
    var saved =
      line.bundleVariants &&
      typeof line.bundleVariants === "object" &&
      !Array.isArray(line.bundleVariants)
        ? line.bundleVariants
        : {};
    var picked = {};
    var hasPicked = false;
    var sum = 0;
    var firstMember = null;
    for (var m = 0; m < ids.length; m++) {
      var pid = ids[m];
      if (pid === "yallternative-gift-card" || pid === "gift-card") return null;
      var member = catalogProduct(pid);
      if (isUnavailableEntry(member)) return null;
      if (eligible.length && eligible.indexOf(member.category) === -1) return null;
      if (!firstMember) firstMember = member;
      var delta = 0;
      var opts =
        member.variants && Array.isArray(member.variants.options) ? member.variants.options : null;
      if (opts && opts.length) {
        var opt = matchVariantOption(opts, saved[pid]);
        if (!opt && !saved[pid]) {
          var openOpts = opts.filter(function (o) {
            return !isOptionUnavailable(o);
          });
          if (openOpts.length === 1) opt = openOpts[0];
        }
        if (isOptionUnavailable(opt)) return null;
        picked[pid] = opt.label || String(saved[pid]).trim();
        hasPicked = true;
        if (typeof opt.priceDelta === "number") delta = opt.priceDelta;
      }
      sum += Math.max(0, (Number(member.price) || 0) + delta);
    }
    var pct = Number(cfg.discountPercent) || 0;
    var boxLine = {
      id: "custom-box",
      name: "Build-Your-Own Box (" + ids.length + " items)",
      price: Math.round(sum * (1 - pct / 100) * 100) / 100,
      image: (firstMember && firstMember.image) || "assets/img/gift-card.png",
      category: "",
      variantLabel: "",
      variantDelta: 0,
      boxProductIds: ids.slice(),
      qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
    };
    if (hasPicked) boxLine.bundleVariants = picked;
    return boxLine;
  }

  /**
   * Converts past order line items into cart item structures for reordering.
   *
   * Maps lines into live catalog entries (name, price, image, category), matching
   * purchased options and saved kit choices against current catalog options.
   * Lines marked non-reorderable or with sold-out/removed members are skipped
   * and tallied.
   *
   * @param {!Object} order Order record containing items list and metadata.
   * @return {{items: !Array<!Object>, skipped: number, skippedKits: number}} Reorder plan with items and skipped counts.
   */
  function cartLinesFor(order) {
    var items = [];
    var skipped = 0;
    var skippedKits = 0;
    var lines = (order && order.items) || [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i] || {};
      var kit = isKitLine(line);
      if (!line.reorderable || !line.productId) {
        skipped++;
        if (kit) skippedKits++;
        continue;
      }
      if (line.kind === "custom-box" || line.productId === "custom-box") {
        var boxLine = rebuildCustomBoxCartLine(line);
        if (!boxLine) {
          skipped++;
          skippedKits++;
          continue;
        }
        items.push(boxLine);
        continue;
      }
      var bundle = catalogBundle(line.productId);
      if (bundle) {
        var bundleLine = rebuildBundleCartLine(line, bundle);
        if (!bundleLine) {
          skipped++;
          skippedKits++;
          continue;
        }
        items.push(bundleLine);
        continue;
      }
      var entry = catalogProduct(line.productId);
      if (isUnavailableEntry(entry)) {
        skipped++;
        if (kit) skippedKits++;
        continue;
      }
      var cartLine = {
        id: entry.id,
        name: entry.name || line.name || entry.id,
        price: Number(entry.price) || 0,
        image: entry.image || "",
        category: entry.category || "",
        qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
      };
      if (typeof entry.stock === "number" && entry.stock > 0) cartLine.maxQty = entry.stock;
      var options =
        entry.variants && Array.isArray(entry.variants.options) ? entry.variants.options : null;
      if (options && options.length) {
        var wanted = String(line.variant || "").trim();
        var opt = matchVariantOption(options, wanted);
        if (isOptionUnavailable(opt)) {
          skipped++;
          continue;
        }
        cartLine.variantName = entry.variants.name || entry.variants.label || "Option";
        cartLine.variantLabel = opt.label || wanted;
        cartLine.variantDelta = Number(opt.priceDelta) || 0;
      }
      items.push(cartLine);
    }
    return { items: items, skipped: skipped, skippedKits: skippedKits };
  }

  function appendRebuildShopLink(statusEl) {
    if (!statusEl) return;
    statusEl.appendChild(document.createTextNode(" "));
    var link = el(
      "a",
      "orders-rebuild-link",
      tr("orders.rebuildInShop", null, "Rebuild in the shop")
    );
    link.setAttribute("href", "shop.html");
    statusEl.appendChild(link);
  }

  /**
   * Adds eligible items from a past order into the active shopping cart.
   *
   * @param {!Object} order Order data structure containing line items.
   * @param {?HTMLElement=} statusEl Optional DOM element for displaying status feedback.
   * @return {{items: !Array<!Object>, skipped: number, skippedKits: number}} Resulting reorder plan.
   */
  function reorder(order, statusEl) {
    var plan = cartLinesFor(order);
    if (!plan.items.length) {
      if (statusEl) {
        statusEl.textContent = tr(
          "orders.nothingToReorder",
          null,
          "Nothing from this order can go straight back in the cart. Gift cards, boxes, and gift sets are picked fresh from the shop."
        );
        if (plan.skippedKits > 0) appendRebuildShopLink(statusEl);
      }
      return plan;
    }
    if (window.YLCart && typeof window.YLCart.addItems === "function") {
      window.YLCart.addItems(plan.items);
    }
    if (statusEl) {
      statusEl.textContent = plan.skipped
        ? tr(
            "orders.reorderedSome",
            { count: plan.items.length, skipped: plan.skipped },
            plan.items.length +
              (plan.items.length === 1 ? " item" : " items") +
              " added to your cart. " +
              plan.skipped +
              " could not be re-added (sold out, changed, or picked fresh from the shop)."
          )
        : tr(
            "orders.reorderedAll",
            { count: plan.items.length },
            "Added to your cart. Same order, same good stuff."
          );
      if (plan.skippedKits > 0) appendRebuildShopLink(statusEl);
    }
    return plan;
  }

  /* ---------------------------------------------------------- rendering */

  /**
   * The short order number: the last 8 letters and digits of the Stripe
   * Checkout Session ID, upper-cased.
   *
   * This is the SAME number the confirmation email leads with
   * (workers/routes/stripe-webhook.js shortOrderRef, which prints it as
   * "#A1B2C3D4") and the one thank-you.html shows. It used to be a
   * 12-character mixed-case tail here, so one order carried three different
   * "order numbers" depending on where the shopper looked (rendered-page
   * audit, 2026-12-11). Keep the three in step.
   *
   * @param {?string} sessionId Stripe Checkout Session ID (e.g. cs_live_...).
   * @return {string} Short order number without the "#", or "" if unavailable.
   */
  function shortOrderRef(sessionId) {
    var clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
    if (!clean) return "";
    return clean.slice(-8).toUpperCase();
  }

  /**
   * Marks the selected order card as active for printing, invokes window.print(),
   * and clears the marker on afterprint (plus a timeout fallback).
   * When `opts.hidePrices` is true, also sets `data-print-gift="true"` so
   * `@media print` omits unit prices, totals, and payment details.
   *
   * @param {!HTMLElement} card Order card element to mark active for printing.
   * @param {{hidePrices?: boolean}=} opts
   * @return {void}
   */
  function printOrderCard(card, opts) {
    if (!card) return;
    var hidePrices = Boolean(opts && opts.hidePrices);
    var active = document.querySelectorAll(
      ".orders-card[data-print-active], .order-status-result[data-print-active]"
    );
    for (var i = 0; i < active.length; i++) {
      active[i].removeAttribute("data-print-active");
      active[i].removeAttribute("data-print-gift");
    }
    card.setAttribute("data-print-active", "true");
    if (hidePrices) card.setAttribute("data-print-gift", "true");
    var cleaned = false;
    var fallbackTimer = null;

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      card.removeAttribute("data-print-active");
      card.removeAttribute("data-print-gift");
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("afterprint", cleanup);
      }
    }

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("afterprint", cleanup);
    }
    fallbackTimer = setTimeout(cleanup, 1500);
    if (typeof window !== "undefined" && typeof window.print === "function") {
      try {
        window.print();
      } catch (e) {
        void e;
        cleanup();
      }
    } else {
      cleanup();
    }
  }

  function copyGiftReceiptLink(url, btn) {
    var link = safeLinkUrl(url);
    if (!link) return;
    var original = btn ? btn.textContent : "";
    function showStatus(text) {
      if (!btn) return;
      btn.textContent = text;
      setTimeout(function () {
        btn.textContent = original || "Copy Gift Receipt Link";
      }, 2000);
    }
    function showCopied() {
      showStatus("Link copied");
    }
    function showFailed() {
      showStatus("Couldn't copy link");
    }
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      navigator.clipboard.writeText(link).then(showCopied, showFailed);
      return;
    }
    var copied = false;
    var ta = null;
    try {
      if (
        typeof document !== "undefined" &&
        typeof document.createElement === "function" &&
        document.body &&
        typeof document.execCommand === "function"
      ) {
        ta = document.createElement("textarea");
        ta.value = link;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = Boolean(document.execCommand("copy"));
      }
    } catch (e) {
      void e;
      copied = false;
    } finally {
      if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    }
    if (copied) showCopied();
    else showFailed();
  }

  /**
   * Adds the Gift Order badge, Print Gift Receipt, and Copy Gift Receipt Link
   * controls to buyer order cards (shared by orders.js and order-status.js).
   */
  function enhanceGiftOrderCard(card, actions, order) {
    if (!card || !actions || !order || (!order.isGiftOrder && !order.hidePrices)) return;
    var head = card.querySelector(".orders-card-head, .order-status-result-head");
    if (head && !head.querySelector(".orders-gift-badge")) {
      var badge = el("span", "orders-gift-badge");
      badge.appendChild(el("span", "gift-status-dot", ""));
      badge.appendChild(document.createTextNode("Gift Order"));
      head.appendChild(badge);
    }

    var ref = shortOrderRef(order.sessionId);
    var printGiftBtn = el(
      "button",
      "btn btn-outline btn-sm orders-print-gift-btn",
      "Print Gift Receipt"
    );
    printGiftBtn.type = "button";
    label(printGiftBtn, ref ? "Print Gift Receipt for order " + ref : "Print Gift Receipt");
    printGiftBtn.addEventListener("click", function () {
      printOrderCard(card, { hidePrices: true });
    });
    actions.appendChild(printGiftBtn);

    var giftUrl = safeLinkUrl(order.giftReceiptUrl);
    if (giftUrl) {
      var copyBtn = el(
        "button",
        "btn btn-outline btn-sm orders-copy-gift-btn",
        "Copy Gift Receipt Link"
      );
      copyBtn.type = "button";
      label(copyBtn, ref ? "Copy Gift Receipt Link for order " + ref : "Copy Gift Receipt Link");
      copyBtn.addEventListener("click", function () {
        copyGiftReceiptLink(giftUrl, copyBtn);
      });
      actions.appendChild(copyBtn);
    }
  }

  function matchOrderWorkshops(order) {
    var data = typeof window !== "undefined" ? window.YL_EVENTS : null;
    if (!data) return [];
    var pool = (Array.isArray(data.workshops) ? data.workshops : []).concat(
      Array.isArray(data.upcoming) ? data.upcoming : [],
      Array.isArray(data.past) ? data.past : []
    );
    if (!pool.length) return [];
    var o = order || {};
    var ids = [];
    if (Array.isArray(o.workshopIds)) {
      for (var i = 0; i < o.workshopIds.length; i++) {
        var id = String(o.workshopIds[i] || "").trim();
        if (id && ids.indexOf(id) === -1) ids.push(id);
      }
    }
    var items = Array.isArray(o.items) ? o.items : [];
    for (var j = 0; j < items.length; j++) {
      var pid = items[j] && typeof items[j].productId === "string" ? items[j].productId.trim() : "";
      if (pid.indexOf("ticket-") === 0) {
        var wid = pid.slice(7).trim();
        if (wid && ids.indexOf(wid) === -1) ids.push(wid);
      }
    }
    var matched = [];
    var seen = Object.create(null);
    var add = function (ev) {
      var key = ev.id || ev.name;
      if (key && !seen[key]) {
        seen[key] = true;
        matched.push(ev);
      }
    };
    for (var k = 0; k < ids.length; k++) {
      for (var p = 0; p < pool.length; p++) {
        if (pool[p] && pool[p].id === ids[k]) {
          add(pool[p]);
          break;
        }
      }
    }
    if (!matched.length && items.length) {
      var workshopOnlyPool = (Array.isArray(data.workshops) ? data.workshops : []).concat(
        (Array.isArray(data.past) ? data.past : []).filter(function (ev) {
          return ev && ev.kind === "workshop";
        })
      );
      var orderIsWorkshop =
        String(o.delivery || "")
          .trim()
          .toLowerCase() === "workshop";
      for (var m = 0; m < items.length; m++) {
        var it = items[m];
        if (!orderIsWorkshop && (!it || it.kind !== "ticket")) continue;
        var name = String((it && it.name) || "").toLowerCase();
        if (!name) continue;
        for (var q = 0; q < workshopOnlyPool.length; q++) {
          var wn = String((workshopOnlyPool[q] && workshopOnlyPool[q].name) || "").toLowerCase();
          if (wn && name.indexOf(wn) !== -1) add(workshopOnlyPool[q]);
        }
      }
    }
    return matched;
  }

  function renderWorkshopCard(container, order, safeUrlFn) {
    if (!container || !order) return null;
    var workshops = matchOrderWorkshops(order);
    var isWorkshop =
      String(order.delivery || "")
        .trim()
        .toLowerCase() === "workshop";
    if (!workshops.length && !isWorkshop) return null;
    var doc = container.ownerDocument || document;
    var safeUrl = typeof safeUrlFn === "function" ? safeUrlFn : safeLinkUrl;
    var wCard = doc.createElement("div");
    wCard.className = "yl-workshop-card";
    if (workshops.length) {
      for (var wi = 0; wi < workshops.length; wi++) {
        var ev = workshops[wi];
        var wItem = doc.createElement("div");
        wItem.className = "yl-workshop-item";
        var wName = doc.createElement("strong");
        wName.className = "yl-workshop-name";
        wName.textContent = ev.name || "Workshop";
        wItem.appendChild(wName);
        if (ev.dateLabel) {
          var wDate = doc.createElement("p");
          wDate.className = "yl-workshop-meta";
          wDate.textContent = String(ev.dateLabel);
          wItem.appendChild(wDate);
        }
        var locParts = [ev.venue, ev.address, ev.location].filter(Boolean).join(", ");
        var loc = ev.zip && locParts.indexOf(ev.zip) === -1 ? locParts + " " + ev.zip : locParts;
        if (loc) {
          var wLoc = doc.createElement("p");
          wLoc.className = "yl-workshop-meta";
          wLoc.textContent = loc;
          wItem.appendChild(wLoc);
          var gUrl = safeUrl(
            "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(loc)
          );
          var aUrl = safeUrl("https://maps.apple.com/?daddr=" + encodeURIComponent(loc));
          if (gUrl || aUrl) {
            var links = doc.createElement("p");
            links.className = "yl-workshop-links";
            if (gUrl) {
              var gl = doc.createElement("a");
              gl.setAttribute("href", gUrl);
              gl.setAttribute("target", "_blank");
              gl.setAttribute("rel", "noopener noreferrer");
              gl.textContent = "Google Maps";
              links.appendChild(gl);
            }
            if (gUrl && aUrl) links.appendChild(doc.createTextNode(" \u00b7 "));
            if (aUrl) {
              var al = doc.createElement("a");
              al.setAttribute("href", aUrl);
              al.setAttribute("target", "_blank");
              al.setAttribute("rel", "noopener noreferrer");
              al.textContent = "Apple Maps";
              links.appendChild(al);
            }
            wItem.appendChild(links);
          }
        }
        wCard.appendChild(wItem);
      }
    } else {
      var fb = doc.createElement("p");
      fb.className = "yl-workshop-meta";
      fb.appendChild(doc.createTextNode("View workshop venue & schedule on our "));
      var evLink = doc.createElement("a");
      evLink.setAttribute("href", "events.html");
      evLink.textContent = "Events page";
      fb.appendChild(evLink);
      fb.appendChild(doc.createTextNode("."));
      wCard.appendChild(fb);
    }
    container.appendChild(wCard);
    return wCard;
  }

  /**
   * Renders an order summary card into an article DOM element.
   *
   * @param {!Object} order Individual order record to render.
   * @return {!HTMLElement} The constructed order card DOM node.
   */
  function renderOrder(order) {
    var card = el("article", "orders-card");
    var head = el("div", "orders-card-head");
    var when = placedOn(order.placedAt);
    var ref = shortOrderRef(order.sessionId);
    head.appendChild(
      el(
        "h3",
        "orders-card-title",
        when ? tr("orders.placedOn", { date: when }, "Placed " + when) : "Order"
      )
    );
    head.appendChild(el("span", "orders-status", statusWords(order.status, order.delivery)));
    card.appendChild(head);
    /* The number the confirmation email calls this order, so a shopper with
       three cards and one email can tell which is which. */
    if (ref) {
      card.appendChild(
        el("p", "orders-card-ref", tr("orders.orderNumber", { ref: ref }, "Order #" + ref))
      );
    }

    var fulfillmentMod =
      (typeof window !== "undefined" && window.YL_ORDER_FULFILLMENT) ||
      (typeof require === "function" ? require("./order-fulfillment.js") : null);
    var renderedCarrierCard = false;
    if (fulfillmentMod && typeof fulfillmentMod.renderFulfillment === "function") {
      card.appendChild(
        fulfillmentMod.renderFulfillment(document, order, {
          safeLinkUrl: safeLinkUrl,
          tr: tr,
          isSpanish: inSpanish()
        })
      );
      renderedCarrierCard = Boolean(safeLinkUrl(order.trackingUrl));
    }
    renderWorkshopCard(card, order, safeLinkUrl);

    var badgesWrap = el("div", "orders-claim-badges");
    badgesWrap.hidden = true;
    card.appendChild(badgesWrap);
    paintClaimBadges(badgesWrap, order.claims, order.changeRequests);

    var items = Array.isArray(order.items) ? order.items : [];
    if (items.length) {
      var list = el("ul", "orders-items");
      for (var i = 0; i < items.length; i++) {
        var line = items[i] || {};
        var qty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
        var li = el("li", "orders-item");
        li.appendChild(
          el("span", "orders-item-name", String(line.name == null ? "Item" : line.name))
        );
        var unit = money(line.unitCents, order.currency);
        var qtySpan = el("span", "orders-item-qty");
        qtySpan.appendChild(el("span", "orders-item-qty-count", "× " + qty));
        if (unit) {
          qtySpan.appendChild(el("span", "orders-item-unit-price", " · " + unit + " each"));
        }
        li.appendChild(qtySpan);
        list.appendChild(li);
      }
      card.appendChild(list);
    } else {
      card.appendChild(
        el(
          "p",
          "muted",
          tr("orders.noLines", null, "The line items for this order are on its status page.")
        )
      );
    }

    var total = money(order.amountTotalCents, order.currency);
    if (total)
      card.appendChild(
        el("p", "orders-total", tr("orders.total", { total: total }, "Total: " + total))
      );

    if (Array.isArray(order.giftCardDeliveries) && order.giftCardDeliveries.length > 0) {
      card.appendChild(renderGiftCardDeliveries(order));
    }

    var actions = el("div", "orders-actions");
    var track = renderedCarrierCard ? "" : safeLinkUrl(order.trackingUrl);
    if (track) {
      var a = el("a", "btn btn-primary btn-sm", tr("orders.track", null, "Track this shipment"));
      a.setAttribute("href", track);
      a.setAttribute("rel", "noopener noreferrer");
      a.setAttribute("target", "_blank");
      actions.appendChild(a);
    }
    var reorderBtn = el(
      "button",
      "btn btn-outline btn-sm orders-reorder-btn",
      tr("orders.reorder", null, "Reorder")
    );
    reorderBtn.type = "button";
    reorderBtn.setAttribute("data-session-id", String(order.sessionId || ""));
    actions.appendChild(reorderBtn);

    var printBtn = el(
      "button",
      "btn btn-outline btn-sm orders-print-btn",
      tr("orders.printReceipt", null, "Print Receipt")
    );
    printBtn.type = "button";
    label(
      printBtn,
      ref
        ? tr("orders.printReceiptAria", { ref: ref }, "Print Receipt for order " + ref)
        : when
          ? tr(
              "orders.printReceiptDateAria",
              { date: when },
              "Print Receipt for order placed " + when
            )
          : tr("orders.printReceipt", null, "Print Receipt")
    );
    printBtn.addEventListener("click", function () {
      printOrderCard(card);
    });
    actions.appendChild(printBtn);
    enhanceGiftOrderCard(card, actions, order);

    var activeChange = findActiveChangeRequest(order);
    var changeMeta = getChangeActionMeta(order, ref);
    if (changeMeta.eligible || (activeChange && isProcessingWithoutTracking(order))) {
      var changeBtn = el("button", "btn btn-outline btn-sm orders-change-btn", changeMeta.label);
      changeBtn.type = "button";
      changeBtn.setAttribute("data-session-id", String(order.sessionId));
      if (activeChange) {
        markChangeBtnActiveHold(changeBtn, activeChange.id, ref);
      } else {
        label(changeBtn, changeMeta.ariaLabel);
        changeBtn.addEventListener("click", function () {
          openChangeRequestDrawer(order, badgesWrap, changeBtn, card);
        });
      }
      actions.appendChild(changeBtn);
    }

    if (order.sessionId) {
      var claimBtn = el(
        "button",
        "btn btn-outline btn-sm orders-claim-btn",
        tr("orders.requestClaim", null, "Request exchange or report damage")
      );
      claimBtn.type = "button";
      claimBtn.setAttribute("data-session-id", String(order.sessionId));
      label(
        claimBtn,
        ref
          ? tr(
              "orders.requestClaimAria",
              { ref: ref },
              "Request exchange or report damage for order " + ref
            )
          : tr("orders.requestClaim", null, "Request exchange or report damage")
      );
      claimBtn.addEventListener("click", function () {
        openClaimDrawer(order, badgesWrap, claimBtn);
      });
      actions.appendChild(claimBtn);

      var status = el("a", "orders-status-link", tr("orders.statusLink", null, "Order status"));
      status.setAttribute("href", "orders.html?session_id=" + encodeURIComponent(order.sessionId));
      actions.appendChild(status);
    }

    var helpLink = el("a", "orders-help-link", tr("orders.needHelp", null, "Need help?"));
    helpLink.setAttribute(
      "href",
      ref ? "/contact.html?order=" + encodeURIComponent(ref) : "/contact.html"
    );
    label(
      helpLink,
      ref
        ? tr("orders.needHelpAria", { ref: ref }, "Need help? Contact us about order " + ref)
        : when
          ? tr(
              "orders.needHelpDateAria",
              { date: when },
              "Need help? Contact us about order placed " + when
            )
          : tr("orders.needHelpGenericAria", null, "Need help? Contact us about this order")
    );
    actions.appendChild(helpLink);

    card.appendChild(actions);

    var note = el("p", "orders-reorder-note", "");
    note.setAttribute("role", "status");
    note.hidden = true;
    card.appendChild(note);
    reorderBtn.addEventListener("click", function () {
      note.hidden = false;
      reorder(order, note);
    });
    return card;
  }

  /**
   * Resolves the configured loyalty points plural name from storefront-utils.
   *
   * @return {string} Normalized points name, falling back to "Alt-Points".
   */
  function getLoyaltyPointsName() {
    var utils =
      typeof window !== "undefined" && window.YL_UTILS
        ? window.YL_UTILS
        : typeof require === "function"
          ? require("./storefront-utils.js")
          : null;
    var cfg =
      utils && typeof utils.getLoyaltyConfig === "function" ? utils.getLoyaltyConfig() : null;
    var name = cfg && typeof cfg.name === "string" ? cfg.name.trim() : "";
    return name || "Alt-Points";
  }

  var inMemorySessionToken = "";

  function readSavedSessionToken() {
    try {
      var stored =
        (window.sessionStorage && window.sessionStorage.getItem(SESSION_TOKEN_KEY)) || "";
      if (stored) return stored;
    } catch (e) {
      void e;
    }
    return inMemorySessionToken || "";
  }

  function formatShortDate(ms) {
    var n = Number(ms);
    if (!isFinite(n) || n <= 0) return "";
    var d = new Date(n);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString(inSpanish() ? "es" : undefined, {
        month: "short",
        day: "numeric"
      });
    } catch (e) {
      void e;
      return d.toISOString().slice(5, 10);
    }
  }

  function formatRewardExpiry(expiresAtSec) {
    var exp = Number(expiresAtSec);
    if (!isFinite(exp) || exp <= 0) return "";
    var days = Math.ceil((exp * 1000 - Date.now()) / 86400000);
    if (days <= 0) return tr("orders.rewardExpiresToday", null, "Expires today");
    if (days === 1) return tr("orders.rewardExpiresOneDay", null, "Expires in 1 day");
    return tr("orders.rewardExpiresDays", { days: days }, "Expires in " + days + " days");
  }

  function formatLoyaltyActivity(entry) {
    var reason = String((entry && entry.reason) || "").toLowerCase();
    var oid = entry && typeof entry.orderId === "string" ? entry.orderId.trim() : "";
    if (reason === "order" && oid) {
      var shortId = oid
        .replace(/^cs_(?:test|live)_/, "")
        .slice(-8)
        .toUpperCase();
      return tr("orders.loyaltyActivityOrder", { id: shortId }, "Order #" + shortId);
    }
    if (reason === "redemption") {
      return tr("orders.loyaltyActivityClaimed", null, "Reward claimed");
    }
    if (reason === "payout_restored" || reason === "redemption_failed") {
      return tr("orders.loyaltyActivityRestored", null, "Points restored");
    }
    if (reason === "order_refunded" || reason === "refund") {
      return tr("orders.loyaltyActivityRefunded", null, "Order refunded");
    }
    if (reason === "order_disputed") {
      return tr("orders.loyaltyActivityDisputed", null, "Order disputed");
    }
    if (reason === "birthday") {
      return tr("orders.loyaltyActivityBirthday", null, "Birthday bonus");
    }
    return Number(entry && entry.points) >= 0
      ? tr("orders.loyaltyActivityEarned", null, "Points earned")
      : tr("orders.loyaltyActivityUsed", null, "Points used");
  }

  function formatDollarsFull(cents) {
    var n = Number(cents);
    if (!isFinite(n) || n <= 0) return "";
    return "$" + (Math.round(n) / 100).toFixed(2);
  }

  /**
   * Renders the loyalty points balance card, active reward codes vault, manual
   * redemption button, and points history table for the order history view.
   *
   * @param {!Object} loyalty Loyalty account snapshot from GET /api/orders.
   * @return {!HTMLElement} The rendered loyalty balance container DOM node.
   */
  function renderLoyalty(loyalty) {
    var box = el("section", "orders-loyalty");
    box.setAttribute("aria-labelledby", "orders-loyalty-heading");
    var points = Math.max(0, Number(loyalty.balance) || 0);
    var threshold = Number(loyalty.threshold) || 100;
    var rewardCents = Number(loyalty.rewardCents) || 500;
    var name = getLoyaltyPointsName();
    var reward = money(rewardCents, "usd") || "$5";
    var toGo = Number(loyalty.pointsToReward);
    var canRedeem =
      loyalty.canRedeem === true || (loyalty.canRedeem !== false && points >= threshold);
    var rewards = Array.isArray(loyalty.rewards) ? loyalty.rewards : [];
    var entries = Array.isArray(loyalty.entries) ? loyalty.entries : [];

    var balText = tr("orders.points", { name: name, points: points }, name + " balance: " + points);
    var balP = el("p", "orders-loyalty-balance", balText);
    balP.id = "orders-loyalty-heading";
    box.appendChild(balP);

    var head = el("div", "orders-loyalty-head");
    var summary = el("div", "orders-loyalty-summary");

    if (canRedeem) {
      var remaining = Math.max(0, points - threshold);
      summary.appendChild(
        el(
          "p",
          "muted orders-loyalty-sub",
          remaining > 0
            ? tr(
                "orders.pointsRemainAfterRedeem",
                { remaining: remaining, reward: reward },
                remaining + " points remain after redeeming one " + reward + " reward."
              )
            : tr(
                "orders.pointsReadyToRedeem",
                { reward: reward },
                "Ready to redeem for one " + reward + " reward."
              )
        )
      );
    } else if (isFinite(toGo) && toGo > 0 && reward) {
      summary.appendChild(
        el(
          "p",
          "muted orders-loyalty-sub",
          tr(
            "orders.pointsToGo",
            { points: toGo, reward: reward },
            toGo + " more points until your next " + reward + " reward."
          )
        )
      );
    } else if (reward) {
      summary.appendChild(
        el(
          "p",
          "muted orders-loyalty-sub",
          tr(
            "orders.pointsReady",
            null,
            "Your next reward code is on its way, or already in your inbox."
          )
        )
      );
    }
    head.appendChild(summary);

    var statusEl = el("p", "orders-loyalty-status");
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    if (canRedeem) {
      var redeemBtn = el(
        "button",
        "btn btn-primary orders-loyalty-redeem-btn",
        tr(
          "orders.redeemPointsBtn",
          { threshold: threshold, reward: reward },
          "Redeem " + threshold + " points for " + reward
        )
      );
      redeemBtn.type = "button";
      redeemBtn.addEventListener("click", function () {
        var sessionToken = readSavedSessionToken();
        if (!sessionToken) {
          statusEl.textContent = tr(
            "orders.redeemSessionExpired",
            null,
            "Your orders session expired. Request a fresh link to redeem points."
          );
          statusEl.classList.add("is-error");
          return;
        }
        redeemBtn.disabled = true;
        statusEl.classList.remove("is-error");
        statusEl.textContent = tr("orders.redeemingPoints", null, "Issuing your reward code…");
        var idemKey =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "ord-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
        fetch(LOYALTY_REDEEM_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + sessionToken
          },
          body: JSON.stringify({ idempotencyKey: idemKey })
        })
          .then(function (r) {
            return r
              .json()
              .catch(function () {
                return null;
              })
              .then(function (j) {
                return { ok: r.ok, data: j };
              });
          })
          .then(function (res) {
            if (!res.ok || !res.data || !res.data.ok) {
              throw new Error(
                (res.data && res.data.error) ||
                  tr("orders.redeemFailed", null, "Could not redeem points right now.")
              );
            }
            var nextLoyalty = res.data.loyalty || loyalty;
            if (lastRenderedOrdersData) lastRenderedOrdersData.loyalty = nextLoyalty;
            if (
              typeof window !== "undefined" &&
              window.YL_LOYALTY_DRAWER &&
              typeof window.YL_LOYALTY_DRAWER.setSnapshot === "function"
            ) {
              window.YL_LOYALTY_DRAWER.setSnapshot(nextLoyalty);
            }
            var nextBox = renderLoyalty(nextLoyalty);
            var nextStatus = nextBox.querySelector(".orders-loyalty-status");
            if (nextStatus && res.data.reward && res.data.reward.code) {
              nextStatus.textContent = tr(
                "orders.redeemSuccess",
                { code: res.data.reward.code },
                "Reward code " + res.data.reward.code + " is ready below."
              );
            }
            if (box.parentNode) box.parentNode.replaceChild(nextBox, box);
          })
          .catch(function (err) {
            redeemBtn.disabled = false;
            statusEl.classList.add("is-error");
            statusEl.textContent =
              (err && err.message) ||
              tr("orders.redeemFailed", null, "Could not redeem points right now.");
          });
      });
      head.appendChild(redeemBtn);
    }

    box.appendChild(head);
    box.appendChild(statusEl);

    if (rewards.length > 0) {
      var vaultWrap = el("div", "orders-loyalty-rewards");
      vaultWrap.appendChild(
        el(
          "h3",
          "orders-loyalty-section-title",
          tr("orders.activeRewardsHeading", null, "Active reward codes")
        )
      );
      for (var i = 0; i < rewards.length; i++) {
        (function (rw) {
          if (!rw || !rw.code) return;
          var row = el("div", "orders-loyalty-reward-row");
          var info = el("div", "orders-loyalty-reward-info");
          info.appendChild(el("code", "orders-loyalty-code", String(rw.code)));
          var offText = formatDollarsFull(rw.amountCents || rewardCents);
          if (offText) {
            info.appendChild(
              el(
                "span",
                "orders-loyalty-reward-amount",
                tr("orders.rewardAmountOff", { amount: offText }, offText + " off")
              )
            );
          }
          var expText = formatRewardExpiry(rw.expiresAt);
          if (expText) {
            info.appendChild(el("span", "orders-loyalty-reward-expiry muted", expText));
          }
          row.appendChild(info);

          var actions = el("div", "orders-loyalty-reward-actions");
          var copyLabel = tr("orders.copyCodeBtn", null, "Copy code");
          var copyBtn = el("button", "btn orders-loyalty-copy-btn", copyLabel);
          copyBtn.type = "button";
          copyBtn.addEventListener("click", function () {
            var codeStr = String(rw.code);
            var done = function () {
              copyBtn.textContent = tr("orders.copiedCodeBtn", null, "Copied");
              statusEl.classList.remove("is-error");
              statusEl.textContent = tr(
                "orders.copiedCodeNotice",
                { code: codeStr },
                "Copied " + codeStr + " to clipboard."
              );
              setTimeout(function () {
                copyBtn.textContent = copyLabel;
              }, 1800);
            };
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              navigator.clipboard.writeText(codeStr).then(done, done);
            } else {
              done();
            }
          });
          actions.appendChild(copyBtn);

          var applyBtn = el(
            "button",
            "btn btn-primary orders-loyalty-apply-btn",
            tr("orders.applyToCartBtn", null, "Apply to cart")
          );
          applyBtn.type = "button";
          applyBtn.addEventListener("click", function () {
            if (window.YLCart && typeof window.YLCart.applyPromoCode === "function") {
              var applied = window.YLCart.applyPromoCode({
                valid: true,
                code: String(rw.code),
                kind: "amount",
                amountOffCents: Number(rw.amountCents) || rewardCents,
                minimumAmountCents: 0,
                firstTimeOnly: false
              });
              if (applied) {
                statusEl.classList.remove("is-error");
                statusEl.textContent = tr(
                  "orders.rewardAppliedNotice",
                  { code: String(rw.code) },
                  "Applied " + String(rw.code) + " to your cart."
                );
                if (typeof window.YLCart.open === "function") window.YLCart.open();
              }
            }
          });
          actions.appendChild(applyBtn);
          row.appendChild(actions);
          vaultWrap.appendChild(row);
        })(rewards[i]);
      }
      box.appendChild(vaultWrap);
    }

    if (entries.length > 0) {
      var histWrap = el("div", "orders-loyalty-history");
      histWrap.appendChild(
        el(
          "h3",
          "orders-loyalty-section-title",
          tr("orders.pointsHistoryHeading", null, "Points history")
        )
      );
      var tableWrap = el("div", "orders-loyalty-table-wrap");
      var table = el("table", "orders-loyalty-table");
      var thead = document.createElement("thead");
      var headRow = document.createElement("tr");
      headRow.appendChild(el("th", "", tr("orders.historyColDate", null, "Date")));
      headRow.appendChild(el("th", "", tr("orders.historyColActivity", null, "Activity")));
      headRow.appendChild(
        el("th", "orders-loyalty-pts-col", tr("orders.historyColPoints", null, "Points"))
      );
      thead.appendChild(headRow);
      table.appendChild(thead);

      var tbody = document.createElement("tbody");
      var shown = Math.min(entries.length, 15);
      for (var j = 0; j < shown; j++) {
        var entry = entries[j] || {};
        var trEl = document.createElement("tr");
        trEl.appendChild(el("td", "orders-loyalty-date-cell", formatShortDate(entry.createdAt)));
        trEl.appendChild(el("td", "orders-loyalty-activity-cell", formatLoyaltyActivity(entry)));
        var ptsVal = Number(entry.points) || 0;
        var ptsCell = el(
          "td",
          "orders-loyalty-pts-cell " + (ptsVal >= 0 ? "is-credit" : "is-debit"),
          (ptsVal > 0 ? "+" : "") + ptsVal
        );
        trEl.appendChild(ptsCell);
        tbody.appendChild(trEl);
      }
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      histWrap.appendChild(tableWrap);
      box.appendChild(histWrap);
    }

    return box;
  }

  /**
   * Renders the Refer a Friend card alongside Alt-Points in the order portal.
   *
   * @param {!Object} referral Referral link and counts returned from /api/orders.
   * @return {!HTMLElement}
   */
  function renderReferral(referral) {
    var box = el("section", "orders-referral");
    box.setAttribute("aria-label", tr("orders.referralAria", null, "Refer a Friend"));

    var head = el("div", "orders-referral-head");
    var titleWrap = el("div", "orders-referral-copy");
    titleWrap.appendChild(
      el("span", "orders-referral-eyebrow", tr("orders.referralEyebrow", null, "Refer a Friend"))
    );
    titleWrap.appendChild(
      el("p", "orders-referral-title", tr("orders.referralTitle", null, "Give $5, Get $5"))
    );
    titleWrap.appendChild(
      el(
        "p",
        "muted",
        tr(
          "orders.referralDesc",
          null,
          "Send a friend $5 off their first $20+ order. Once they check out, your $5 off code appears here, in your cart, and by email."
        )
      )
    );
    head.appendChild(titleWrap);

    var completed = Math.max(0, Math.round(Number(referral.completedReferrals) || 0));
    var earned = Math.max(0, Math.round(Number(referral.earnedRewards) || 0));
    var stats = el("div", "orders-referral-stats");
    var statCompleted = el("div", "orders-referral-stat");
    statCompleted.appendChild(el("span", "orders-referral-stat-val", String(completed)));
    statCompleted.appendChild(
      el(
        "span",
        "orders-referral-stat-label",
        tr("orders.referralCompletedLabel", null, completed === 1 ? "Referral" : "Referrals")
      )
    );
    var statEarned = el("div", "orders-referral-stat");
    statEarned.appendChild(el("span", "orders-referral-stat-val", String(earned)));
    statEarned.appendChild(
      el(
        "span",
        "orders-referral-stat-label",
        tr("orders.referralRewardsLabel", null, earned === 1 ? "$5 reward" : "$5 rewards")
      )
    );
    stats.appendChild(statCompleted);
    stats.appendChild(statEarned);
    head.appendChild(stats);
    box.appendChild(head);

    var shareUrl = String(referral.shareUrl || "").trim();
    var code = String(referral.code || "").trim();
    if (shareUrl) {
      var row = el("div", "orders-referral-input-row");
      var input = document.createElement("input");
      input.type = "text";
      input.readOnly = true;
      input.className = "orders-referral-input";
      input.value = shareUrl;
      input.setAttribute("aria-label", tr("orders.referralLinkAria", null, "Your referral link"));
      row.appendChild(input);

      var statusNote = el("span", "sr-only", "");
      statusNote.setAttribute("role", "status");
      statusNote.setAttribute("aria-live", "polite");

      var copyBtn = el(
        "button",
        "btn btn-primary btn-sm orders-referral-copy-btn",
        tr("orders.referralCopy", null, "Copy Link")
      );
      copyBtn.type = "button";
      var doCopy = function () {
        var finish = function () {
          copyBtn.textContent = tr("orders.referralCopied", null, "Copied!");
          statusNote.textContent = tr("orders.referralCopiedStatus", null, "Referral link copied.");
          if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
            window.setTimeout(function () {
              copyBtn.textContent = tr("orders.referralCopy", null, "Copy Link");
            }, 1800);
          }
        };
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === "function"
        ) {
          navigator.clipboard.writeText(shareUrl).then(finish, finish);
        } else {
          if (typeof input.select === "function") input.select();
          finish();
        }
      };
      copyBtn.addEventListener("click", doCopy);
      row.appendChild(copyBtn);

      var shareBtn = el(
        "button",
        "btn btn-outline btn-sm orders-referral-share-btn",
        tr("orders.referralShare", null, "Share")
      );
      shareBtn.type = "button";
      shareBtn.addEventListener("click", function () {
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
          navigator
            .share({
              title: "Give $5, Get $5 at Y'allternative Living",
              text:
                "Get $5 off your first $20+ order of handmade self-care from Y'allternative Living" +
                (code ? " with code " + code : "") +
                ":",
              url: shareUrl
            })
            .catch(function () {});
        } else {
          doCopy();
        }
      });
      row.appendChild(shareBtn);
      box.appendChild(row);
      box.appendChild(statusNote);
    }

    if (code) {
      var codeLine = el("p", "muted orders-referral-code-line", "");
      codeLine.appendChild(
        document.createTextNode(tr("orders.referralCodePrefix", null, "Or share code "))
      );
      codeLine.appendChild(el("code", "orders-referral-code", code));
      box.appendChild(codeLine);
    }

    var activeRewards = Array.isArray(referral.activeRewards) ? referral.activeRewards : [];
    var discountCents = Number(referral.discountCents) || 500;
    if (activeRewards.length > 0) {
      var rewardsWrap = el("div", "orders-referral-rewards orders-loyalty-rewards");
      rewardsWrap.appendChild(
        el(
          "h3",
          "orders-loyalty-section-title",
          tr("orders.activeReferralRewardsHeading", null, "Active referral rewards")
        )
      );
      var rewardStatusEl = el("p", "orders-loyalty-status orders-referral-reward-status");
      rewardStatusEl.setAttribute("role", "status");
      rewardStatusEl.setAttribute("aria-live", "polite");
      rewardsWrap.appendChild(rewardStatusEl);

      for (var ri = 0; ri < activeRewards.length; ri++) {
        (function (rw) {
          if (!rw || !rw.code) return;
          var rwRow = el("div", "orders-loyalty-reward-row orders-referral-reward-row");
          var rwInfo = el("div", "orders-loyalty-reward-info");
          rwInfo.appendChild(el("code", "orders-loyalty-code", String(rw.code)));
          var offText = formatDollarsFull(rw.amountCents || discountCents);
          if (offText) {
            rwInfo.appendChild(
              el(
                "span",
                "orders-loyalty-reward-amount",
                tr("orders.rewardAmountOff", { amount: offText }, offText + " off")
              )
            );
          }
          var expText = formatRewardExpiry(rw.expiresAt);
          if (expText) {
            rwInfo.appendChild(el("span", "orders-loyalty-reward-expiry muted", expText));
          }
          rwRow.appendChild(rwInfo);

          var rwActions = el("div", "orders-loyalty-reward-actions");
          var rwCopyLabel = tr("orders.copyCodeBtn", null, "Copy code");
          var rwCopyBtn = el(
            "button",
            "btn orders-loyalty-copy-btn orders-referral-reward-copy-btn",
            rwCopyLabel
          );
          rwCopyBtn.type = "button";
          rwCopyBtn.addEventListener("click", function () {
            var codeStr = String(rw.code);
            var done = function () {
              rwCopyBtn.textContent = tr("orders.copiedCodeBtn", null, "Copied");
              rewardStatusEl.classList.remove("is-error");
              rewardStatusEl.textContent = tr(
                "orders.copiedCodeNotice",
                { code: codeStr },
                "Copied " + codeStr + " to clipboard."
              );
              if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
                window.setTimeout(function () {
                  rwCopyBtn.textContent = rwCopyLabel;
                }, 1800);
              }
            };
            if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
              navigator.clipboard.writeText(codeStr).then(done, done);
            } else {
              done();
            }
          });
          rwActions.appendChild(rwCopyBtn);

          var rwApplyBtn = el(
            "button",
            "btn btn-primary orders-loyalty-apply-btn orders-referral-reward-apply-btn",
            tr("orders.applyToCartBtn", null, "Apply to cart")
          );
          rwApplyBtn.type = "button";
          rwApplyBtn.addEventListener("click", function () {
            if (window.YLCart && typeof window.YLCart.applyPromoCode === "function") {
              var applied = window.YLCart.applyPromoCode({
                valid: true,
                code: String(rw.code),
                kind: "amount",
                amountOffCents: Number(rw.amountCents) || discountCents,
                minimumAmountCents: 0,
                firstTimeOnly: false
              });
              if (applied) {
                rewardStatusEl.classList.remove("is-error");
                rewardStatusEl.textContent = tr(
                  "orders.rewardAppliedNotice",
                  { code: String(rw.code) },
                  "Applied " + String(rw.code) + " to your cart."
                );
                if (typeof window.YLCart.open === "function") window.YLCart.open();
              }
            }
          });
          rwActions.appendChild(rwApplyBtn);
          rwRow.appendChild(rwActions);
          rewardsWrap.appendChild(rwRow);
        })(activeRewards[ri]);
      }
      box.appendChild(rewardsWrap);
    }

    return box;
  }

  /**
   * Renders the inline Email preferences card inside #ordersList so signed-in
   * buyers can view, update, or re-enable automated email topics without
   * leaving /orders.html. Hard-bounced and manually suppressed addresses stay
   * read-only with a support contact notice.
   *
   * @param {!Object} emailPreferences State returned from /api/orders.
   * @return {!HTMLElement}
   */
  function renderEmailPreferences(emailPreferences) {
    var box = el("section", "orders-email-prefs");
    box.setAttribute("aria-label", tr("orders.emailPrefsAria", null, "Email preferences"));

    var isBounced = Boolean(emailPreferences && emailPreferences.bounced);
    var isManual = Boolean(emailPreferences && emailPreferences.manualSuppressed);
    var isReadOnly = isBounced || isManual;
    var topicsState =
      emailPreferences && emailPreferences.topics && typeof emailPreferences.topics === "object"
        ? emailPreferences.topics
        : {};

    box.appendChild(
      el(
        "span",
        "orders-email-prefs-eyebrow",
        tr("orders.emailPrefsEyebrow", null, "Email preferences")
      )
    );
    box.appendChild(
      el(
        "h3",
        "orders-email-prefs-title",
        tr("orders.emailPrefsHeading", null, "Manage your automated emails")
      )
    );
    box.appendChild(
      el(
        "p",
        "orders-email-prefs-intro",
        tr(
          "orders.emailPrefsIntro",
          null,
          "Choose which automated emails you want from Y'allternative Living. Order receipts and shipping notices always go through."
        )
      )
    );

    if (isReadOnly) {
      var notice = el("div", "orders-email-prefs-notice");
      notice.setAttribute("role", "status");
      notice.appendChild(
        el(
          "strong",
          "orders-email-prefs-notice-title",
          tr("orders.emailPrefsPausedHeading", null, "Email delivery is paused")
        )
      );
      notice.appendChild(
        el(
          "p",
          "",
          isBounced
            ? tr(
                "orders.emailPrefsBouncedBody",
                null,
                "A previous email to this address bounced, so automated emails are paused and topic settings cannot be changed here."
              )
            : tr(
                "orders.emailPrefsManualBody",
                null,
                "Automated emails to this address are currently paused and topic settings cannot be changed here."
              )
        )
      );
      var supportLine = el("p", "", "");
      supportLine.appendChild(
        document.createTextNode(
          tr("orders.emailPrefsSupportPrefix", null, "To restore delivery, email us at ")
        )
      );
      var mailLink = el("a", "orders-email-prefs-support-link", CONTACT_EMAIL);
      mailLink.href = "mailto:" + CONTACT_EMAIL;
      supportLine.appendChild(mailLink);
      supportLine.appendChild(
        document.createTextNode(
          tr("orders.emailPrefsSupportSuffix", null, " and we'll get you sorted out.")
        )
      );
      notice.appendChild(supportLine);
      box.appendChild(notice);
    }

    var topicDefs = [
      {
        id: "lifecycle",
        label: tr("orders.emailPrefsLifecycleLabel", null, "Order follow-ups & loyalty"),
        desc: tr(
          "orders.emailPrefsLifecycleDesc",
          null,
          "Usage guides, review requests, replenishment reminders, loyalty rewards, and welcome codes."
        )
      },
      {
        id: "restock",
        label: tr("orders.emailPrefsRestockLabel", null, "Back-in-stock alerts"),
        desc: tr(
          "orders.emailPrefsRestockDesc",
          null,
          "One-time notifications when a sold-out item you asked about returns."
        )
      },
      {
        id: "market",
        label: tr("orders.emailPrefsMarketLabel", null, "Local market reminders"),
        desc: tr(
          "orders.emailPrefsMarketDesc",
          null,
          "A day-before heads-up when we'll have a table at an upcoming market."
        )
      },
      {
        id: "birthday",
        label: tr("orders.emailPrefsBirthdayLabel", null, "Birthday club rewards"),
        desc: tr(
          "orders.emailPrefsBirthdayDesc",
          null,
          "Your annual birthday treat and birthday date confirmations."
        )
      }
    ];

    var fieldset = document.createElement("fieldset");
    fieldset.className = "orders-email-prefs-fieldset";
    if (isReadOnly) fieldset.disabled = true;
    var legend = el("legend", "sr-only", tr("orders.emailPrefsLegend", null, "Email topics"));
    fieldset.appendChild(legend);

    var list = el("div", "orders-email-prefs-list" + (isReadOnly ? " is-readonly" : ""));
    var checkboxes = {};
    for (var ti = 0; ti < topicDefs.length; ti++) {
      var def = topicDefs[ti];
      var rowLabel = el("label", "orders-email-prefs-row");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "orders-email-prefs-check";
      cb.name = "email_topic_" + def.id;
      cb.setAttribute("data-topic", def.id);
      cb.checked = !isReadOnly && Boolean(topicsState[def.id]);
      if (isReadOnly) cb.disabled = true;
      checkboxes[def.id] = cb;
      rowLabel.appendChild(cb);

      var textWrap = el("span", "orders-email-prefs-text");
      textWrap.appendChild(el("span", "orders-email-prefs-label", def.label));
      textWrap.appendChild(el("span", "orders-email-prefs-desc", def.desc));
      rowLabel.appendChild(textWrap);
      list.appendChild(rowLabel);
    }
    fieldset.appendChild(list);
    box.appendChild(fieldset);

    if (isReadOnly) return box;

    var footer = el("div", "orders-email-prefs-footer");
    var actions = el("div", "orders-email-prefs-actions");
    var saveBtn = el(
      "button",
      "btn btn-primary btn-sm orders-email-prefs-save",
      tr("orders.emailPrefsSaveBtn", null, "Save preferences")
    );
    saveBtn.type = "button";
    var unsubBtn = el(
      "button",
      "btn btn-outline btn-sm orders-email-prefs-unsub",
      tr("orders.emailPrefsUnsubBtn", null, "Unsubscribe from all emails")
    );
    unsubBtn.type = "button";
    actions.appendChild(saveBtn);
    actions.appendChild(unsubBtn);
    footer.appendChild(actions);

    var statusEl = el("p", "orders-email-prefs-status", "");
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");
    footer.appendChild(statusEl);
    box.appendChild(footer);

    function submitPrefs(payload) {
      var sessionToken = readSavedSessionToken();
      if (!sessionToken) {
        statusEl.classList.remove("is-saved");
        statusEl.classList.add("is-error");
        statusEl.textContent = tr(
          "orders.emailPrefsSessionExpired",
          null,
          "Your orders session expired. Request a fresh link to update email preferences."
        );
        return;
      }
      saveBtn.disabled = true;
      unsubBtn.disabled = true;
      statusEl.classList.remove("is-error");
      statusEl.classList.remove("is-saved");
      statusEl.textContent = tr("orders.emailPrefsSaving", null, "Saving preferences…");

      request(EMAIL_PREFS_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: "Bearer " + sessionToken
        },
        cache: "no-store",
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          if (!res || res.status !== 200 || !res.data || !res.data.emailPreferences) {
            throw new Error(
              (res && res.data && res.data.error) ||
                tr(
                  "orders.emailPrefsSaveError",
                  null,
                  "Could not update email preferences right now."
                )
            );
          }
          var nextPrefs = res.data.emailPreferences;
          if (lastRenderedOrdersData) lastRenderedOrdersData.emailPreferences = nextPrefs;
          if (nextPrefs.bounced || nextPrefs.manualSuppressed) {
            var readOnlyCard = renderEmailPreferences(nextPrefs);
            if (box.parentNode) box.parentNode.replaceChild(readOnlyCard, box);
            var noticeEl = readOnlyCard.querySelector(".orders-email-prefs-notice");
            if (noticeEl) {
              noticeEl.setAttribute("tabindex", "-1");
              if (typeof noticeEl.focus === "function") noticeEl.focus();
            }
            return;
          }
          if (res.data.ok !== true) {
            throw new Error(
              (res.data && res.data.error) ||
                tr(
                  "orders.emailPrefsSaveError",
                  null,
                  "Could not update email preferences right now."
                )
            );
          }
          var nextTopics = nextPrefs.topics || {};
          var anyOn = false;
          for (var k = 0; k < topicDefs.length; k++) {
            var id = topicDefs[k].id;
            var on = Boolean(nextTopics[id]);
            if (checkboxes[id]) checkboxes[id].checked = on;
            if (on) anyOn = true;
          }
          saveBtn.disabled = false;
          unsubBtn.disabled = false;
          statusEl.classList.remove("is-error");
          statusEl.classList.add("is-saved");
          statusEl.textContent = anyOn
            ? tr("orders.emailPrefsSaved", null, "Preferences saved")
            : tr("orders.emailPrefsUnsubSaved", null, "Unsubscribed from automated emails");
        })
        .catch(function (err) {
          saveBtn.disabled = false;
          unsubBtn.disabled = false;
          statusEl.classList.remove("is-saved");
          statusEl.classList.add("is-error");
          statusEl.textContent =
            (err && err.message) ||
            tr("orders.emailPrefsSaveError", null, "Could not update email preferences right now.");
        });
    }

    saveBtn.addEventListener("click", function () {
      submitPrefs({
        topics: {
          lifecycle: Boolean(checkboxes.lifecycle && checkboxes.lifecycle.checked),
          restock: Boolean(checkboxes.restock && checkboxes.restock.checked),
          market: Boolean(checkboxes.market && checkboxes.market.checked),
          birthday: Boolean(checkboxes.birthday && checkboxes.birthday.checked)
        }
      });
    });

    unsubBtn.addEventListener("click", function () {
      submitPrefs({
        unsubscribeAll: true,
        topics: { lifecycle: false, restock: false, market: false, birthday: false }
      });
    });

    return box;
  }

  /**
   * Renders the complete order list and loyalty details into the target container.
   *
   * @param {!HTMLElement} container Destination element to mount orders.
   * @param {?Object} data Orders payload returned from the backend.
   * @return {void}
   */
  var lastRenderedOrdersContainer = null;
  var lastRenderedOrdersData = null;

  function renderOrders(container, data) {
    lastRenderedOrdersContainer = container;
    lastRenderedOrdersData = data;
    while (container.firstChild) container.removeChild(container.firstChild);
    var orders = data && Array.isArray(data.orders) ? data.orders : [];
    var heading = el(
      "h2",
      "orders-list-heading",
      orders.length
        ? tr(
            "orders.heading",
            { count: orders.length },
            orders.length === 1 ? "Your order" : "Your " + orders.length + " orders"
          )
        : tr("orders.none", null, "No orders yet")
    );
    container.appendChild(heading);
    if (data && data.loyalty) container.appendChild(renderLoyalty(data.loyalty));
    var site =
      typeof window !== "undefined" && window.YL_CONTENT && window.YL_CONTENT.site
        ? window.YL_CONTENT.site
        : null;
    if (data && data.referral && data.referral.code && (!site || site.enablePromoCodes !== false)) {
      container.appendChild(renderReferral(data.referral));
    }
    if (data && data.emailPreferences && typeof data.emailPreferences === "object") {
      container.appendChild(renderEmailPreferences(data.emailPreferences));
    }
    if (!orders.length) {
      container.appendChild(
        el(
          "p",
          "muted",
          tr("orders.noneText", null, "Nothing has been placed with this address on the site yet.")
        )
      );
      return;
    }
    var list = el("div", "orders-list");
    var topClaims = data && Array.isArray(data.claims) ? data.claims : [];
    var topChanges = data && Array.isArray(data.changeRequests) ? data.changeRequests : [];
    for (var i = 0; i < orders.length; i++) {
      var ord = orders[i] || {};
      if (!Array.isArray(ord.claims) && topClaims.length && ord.sessionId) {
        ord.claims = topClaims.filter(function (c) {
          return c && c.sessionId === ord.sessionId;
        });
      }
      if (!Array.isArray(ord.changeRequests) && topChanges.length && ord.sessionId) {
        ord.changeRequests = topChanges.filter(function (r) {
          return r && r.sessionId === ord.sessionId;
        });
      }
      list.appendChild(renderOrder(ord));
    }
    container.appendChild(list);
  }

  /* ---------------------------------------------------------- order claims */

  function claimTypeLabel(type) {
    if (type === "damaged") return tr("orders.claimTypeDamaged", null, "Damaged item");
    if (type === "wrong_item") return tr("orders.claimTypeWrong", null, "Wrong item");
    if (type === "exchange") return tr("orders.claimTypeExchange", null, "Exchange");
    return String(type || "Claim");
  }

  function claimStatusLabel(status) {
    var s = String(status || "submitted")
      .trim()
      .toLowerCase();
    if (s === "under_review") return tr("orders.claimStatusReview", null, "Under review");
    if (s === "approved") return tr("orders.claimStatusApproved", null, "Approved");
    if (s === "resolved" || s === "closed")
      return tr("orders.claimStatusResolved", null, "Resolved");
    return tr("orders.claimStatusSubmitted", null, "Submitted");
  }

  var CLOSED_CHANGE_REQUEST_STATUSES = {
    resolved: true,
    closed: true,
    rejected: true,
    completed: true
  };

  function findActiveChangeRequest(order) {
    if (!order || !Array.isArray(order.changeRequests)) return null;
    for (var i = 0; i < order.changeRequests.length; i++) {
      var req = order.changeRequests[i];
      if (!req || typeof req !== "object") continue;
      var s = String(req.status || "pending")
        .trim()
        .toLowerCase();
      if (!CLOSED_CHANGE_REQUEST_STATUSES[s]) return req;
    }
    return null;
  }

  function hasSentGiftCardDelivery(order) {
    if (!order || !Array.isArray(order.giftCardDeliveries)) return false;
    for (var i = 0; i < order.giftCardDeliveries.length; i++) {
      var card = order.giftCardDeliveries[i];
      if (
        card &&
        typeof card === "object" &&
        String(card.status || "")
          .trim()
          .toLowerCase() === "sent"
      ) {
        return true;
      }
    }
    return false;
  }

  function isProcessingWithoutTracking(order) {
    if (!order || !order.sessionId) return false;
    var track = String(
      order.trackingUrl || (order.fulfillment && order.fulfillment.trackingUrl) || ""
    ).trim();
    if (track) return false;
    var delivery = String(order.delivery || "")
      .trim()
      .toLowerCase();
    if (delivery === "digital" && hasSentGiftCardDelivery(order)) return false;
    if (Array.isArray(order.allowedChangeActions)) {
      if (order.allowedChangeActions.length > 0) return true;
      if (!findActiveChangeRequest(order)) return false;
    } else if (typeof order.changeRequestEligible === "boolean") {
      if (order.changeRequestEligible) return true;
      if (!findActiveChangeRequest(order)) return false;
    }
    var rawStatus =
      order.fulfillment && typeof order.fulfillment.status === "string" && order.fulfillment.status
        ? order.fulfillment.status
        : order.status || "processing";
    var s = String(rawStatus).trim().toLowerCase();
    return s === "processing";
  }

  function getAllowedChangeActions(order) {
    if (!order || !order.sessionId) return [];
    var track = String(
      order.trackingUrl || (order.fulfillment && order.fulfillment.trackingUrl) || ""
    ).trim();
    if (track) return [];
    if (findActiveChangeRequest(order)) return [];
    var delivery = String(order.delivery || "")
      .trim()
      .toLowerCase();
    var sentGc = hasSentGiftCardDelivery(order);

    if (Array.isArray(order.allowedChangeActions)) {
      var filtered = [];
      for (var i = 0; i < order.allowedChangeActions.length; i++) {
        var act = order.allowedChangeActions[i];
        if (act === "cancel_order" && sentGc) continue;
        if (
          (act === "cancel_order" || act === "edit_address" || act === "transfer_seat") &&
          filtered.indexOf(act) === -1
        ) {
          filtered.push(act);
        }
      }
      return filtered;
    }

    if (!isProcessingWithoutTracking(order)) return [];
    if (delivery === "workshop") {
      return sentGc ? ["transfer_seat"] : ["transfer_seat", "cancel_order"];
    }
    if (delivery === "pickup" || delivery === "digital") {
      return sentGc ? [] : ["cancel_order"];
    }
    return sentGc ? ["edit_address"] : ["cancel_order", "edit_address"];
  }

  function isEligibleForChangeRequest(order) {
    return getAllowedChangeActions(order).length > 0;
  }

  function getChangeActionMeta(order, orderRef) {
    var actions = getAllowedChangeActions(order);
    var eligible = actions.length > 0;
    var ref = orderRef != null ? String(orderRef).trim() : shortOrderRef(order && order.sessionId);
    var delivery = String((order && order.delivery) || "")
      .trim()
      .toLowerCase();
    var hasTransfer = actions.indexOf("transfer_seat") !== -1;
    var isWorkshop = delivery === "workshop" || hasTransfer;
    var transferOnly =
      eligible &&
      hasTransfer &&
      actions.indexOf("cancel_order") === -1 &&
      actions.indexOf("edit_address") === -1;
    var editAddressOnly =
      eligible &&
      actions.indexOf("edit_address") !== -1 &&
      actions.indexOf("cancel_order") === -1 &&
      !hasTransfer;
    var cancelOnly = eligible
      ? actions.length === 1 && actions[0] === "cancel_order"
      : delivery === "pickup" || delivery === "digital";

    var btnLabel = isWorkshop
      ? transferOnly
        ? tr("orders.changeOptTransfer", null, "Transfer seat to another person")
        : tr("orders.changeBtnWorkshop", null, "Manage seat or cancel")
      : editAddressOnly
        ? tr("orders.changeOptAddress", null, "Update shipping address")
        : cancelOnly
          ? tr("orders.changeCancelBtn", null, "Cancel order")
          : tr("orders.changeBtn", null, "Cancel or edit address");
    var ariaLabel = isWorkshop
      ? transferOnly
        ? btnLabel + (ref ? " (" + ref + ")" : "")
        : ref
          ? tr(
              "orders.changeBtnWorkshopAria",
              { ref: ref },
              "Manage seat or cancel for order " + ref
            )
          : btnLabel
      : editAddressOnly
        ? btnLabel + (ref ? " (" + ref + ")" : "")
        : cancelOnly
          ? ref
            ? tr("orders.changeCancelBtnAria", { ref: ref }, "Cancel order " + ref)
            : btnLabel
          : ref
            ? tr("orders.changeBtnAria", { ref: ref }, "Cancel or edit address for order " + ref)
            : btnLabel;
    var dialogTitle = isWorkshop
      ? tr("orders.changeDialogTitleWorkshop", null, "Manage workshop seat")
      : editAddressOnly
        ? tr("orders.changeOptAddress", null, "Update shipping address")
        : cancelOnly
          ? tr("orders.changeCancelDialogTitle", null, "Cancel order")
          : tr("orders.changeDialogTitle", null, "Cancel order or update shipping address");

    return {
      actions: actions,
      eligible: eligible,
      isWorkshop: isWorkshop,
      hasTransfer: hasTransfer,
      transferOnly: transferOnly,
      cancelOnly: cancelOnly,
      editAddressOnly: editAddressOnly,
      label: btnLabel,
      ariaLabel: ariaLabel,
      dialogTitle: dialogTitle
    };
  }

  function markChangeBtnActiveHold(btn, reference, orderRef) {
    if (!btn) return;
    var refText = String(reference || "").trim();
    btn.disabled = true;
    btn.textContent = refText
      ? tr("orders.changeHoldActive", { ref: refText }, "Hold active (" + refText + ")")
      : tr("orders.changeHoldActiveGeneric", null, "Hold active");
    label(
      btn,
      refText && orderRef
        ? tr(
            "orders.changeHoldActiveAria",
            { ref: refText, order: orderRef },
            "Hold active (" + refText + ") for order " + orderRef
          )
        : btn.textContent
    );
  }

  function changeRequestBadgeLabel(requestType) {
    if (requestType === "cancel_order") {
      return tr("orders.changeBadgeCancel", null, "Pending cancellation");
    }
    if (requestType === "edit_address") {
      return tr("orders.changeBadgeAddress", null, "Address update pending");
    }
    if (requestType === "transfer_seat") {
      return tr("orders.changeBadgeTransfer", null, "Seat transfer pending");
    }
    return tr("orders.changeBadgeGeneric", null, "Change request pending");
  }

  function paintClaimBadges(container, claims, changeRequests) {
    if (!container) return;
    while (container.firstChild) container.removeChild(container.firstChild);
    var changes = Array.isArray(changeRequests) ? changeRequests : [];
    var list = Array.isArray(claims) ? claims : [];
    if (!changes.length && !list.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    for (var j = 0; j < changes.length; j++) {
      var req = changes[j] || {};
      if (!req.id) continue;
      var changeBadge = el("span", "orders-claim-badge orders-change-badge");
      changeBadge.setAttribute("data-change-type", String(req.requestType || ""));
      changeBadge.appendChild(el("span", "orders-claim-badge-ref", String(req.id)));
      changeBadge.appendChild(
        document.createTextNode(" · " + changeRequestBadgeLabel(req.requestType))
      );
      container.appendChild(changeBadge);
    }
    for (var i = 0; i < list.length; i++) {
      var c = list[i] || {};
      if (!c.id) continue;
      var badge = el("span", "orders-claim-badge");
      badge.appendChild(el("span", "orders-claim-badge-ref", String(c.id)));
      badge.appendChild(
        document.createTextNode(
          " · " + claimTypeLabel(c.claimType) + " · " + claimStatusLabel(c.status)
        )
      );
      container.appendChild(badge);
    }
  }

  function formatFileSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }

  function validateClaimPhotos(files, claimType) {
    var list = Array.isArray(files) ? files : [];
    if ((claimType === "damaged" || claimType === "wrong_item") && list.length === 0) {
      return tr(
        "orders.claimPhotoRequired",
        null,
        "Please attach at least one photo of the item and packaging for damaged or wrong-item claims."
      );
    }
    if (list.length > MAX_CLAIM_PHOTOS) {
      return tr(
        "orders.claimPhotoMaxCount",
        { max: MAX_CLAIM_PHOTOS },
        "You can attach up to " + MAX_CLAIM_PHOTOS + " photos per claim."
      );
    }
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var mime = String((f && f.type) || "")
        .trim()
        .toLowerCase();
      if (ALLOWED_PHOTO_TYPES.indexOf(mime) === -1) {
        return tr("orders.claimPhotoBadType", null, "Photos must be JPEG, PNG, or WebP images.");
      }
      var size = Number(f && f.size) || 0;
      if (size <= 0) {
        return tr("orders.claimPhotoEmpty", null, "One of the selected photos is empty.");
      }
      if (size > MAX_PHOTO_BYTES) {
        return tr("orders.claimPhotoTooLarge", null, "Each photo must be 4 MB or smaller.");
      }
      total += size;
      if (total > MAX_TOTAL_PHOTO_BYTES) {
        return tr(
          "orders.claimPhotoTotalTooLarge",
          null,
          "Total photo size must be 10 MB or smaller."
        );
      }
    }
    return "";
  }

  function formatDeliverOnDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
    if (!m) return String(iso || "");
    try {
      var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
      return d.toLocaleDateString(inSpanish() ? "es" : undefined, {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric"
      });
    } catch {
      return String(iso || "");
    }
  }

  function submitGiftCardResend(sessionId, unitKey, opts) {
    var headers = { Accept: "application/json", "Content-Type": "application/json" };
    if (claimSessionToken) headers.Authorization = "Bearer " + claimSessionToken;
    var payload = { session_id: sessionId, unit_key: unitKey };
    if (opts && opts.confirmEarlySend) payload.confirm_early_send = true;
    return request(GIFT_CARD_RESEND_ENDPOINT, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload)
    });
  }

  function submitGiftCardUpdate(sessionId, unitKey, fields) {
    var headers = { Accept: "application/json", "Content-Type": "application/json" };
    if (claimSessionToken) headers.Authorization = "Bearer " + claimSessionToken;
    var payload = {
      session_id: sessionId,
      unit_key: unitKey,
      recipient_email: fields.recipientEmail,
      deliver_on: fields.deliverOn,
      personal_message: fields.personalMessage
    };
    return request(GIFT_CARD_UPDATE_ENDPOINT, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload)
    });
  }

  function giftCardDateBounds() {
    var min =
      typeof utils.todayInEastern === "function"
        ? utils.todayInEastern()
        : new Date().toISOString().slice(0, 10);
    var disp = typeof window !== "undefined" ? window.YL_DISPATCH : null;
    if (disp && typeof disp.giftDeliverBounds === "function") {
      return disp.giftDeliverBounds(min);
    }
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(min);
    var max = min;
    if (m) {
      var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 365));
      max = d.toISOString().slice(0, 10);
    }
    return { min: min, max: max };
  }

  function validateGiftCardEditFields(recipientEmail, deliverOn, personalMessage, bounds) {
    var email = String(recipientEmail || "").trim();
    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(email)
    ) {
      return {
        field: "email",
        error: tr(
          "orders.giftEditBadEmail",
          null,
          "Please enter a valid email address for your gift card recipient."
        )
      };
    }
    var date = String(deliverOn || "").trim();
    if (date) {
      var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
      var parsedCal = dm
        ? new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])))
        : null;
      if (
        !dm ||
        !parsedCal ||
        parsedCal.getUTCFullYear() !== Number(dm[1]) ||
        parsedCal.getUTCMonth() + 1 !== Number(dm[2]) ||
        parsedCal.getUTCDate() !== Number(dm[3])
      ) {
        return {
          field: "date",
          error: tr("orders.giftEditBadDate", null, "Please enter a valid send date (YYYY-MM-DD).")
        };
      }
      if (bounds && bounds.min && date < bounds.min) {
        return {
          field: "date",
          error: tr("orders.giftEditPastDate", null, "Send date cannot be in the past.")
        };
      }
      if (bounds && bounds.max && date > bounds.max) {
        return {
          field: "date",
          error: tr(
            "orders.giftEditMaxDate",
            null,
            "Gift cards can be scheduled up to 365 days in advance."
          )
        };
      }
    }
    var msg = String(personalMessage || "").trim();
    if (msg.length > 500) {
      return {
        field: "message",
        error: tr(
          "orders.giftEditLongMsg",
          null,
          "Personal message must be 500 characters or fewer."
        )
      };
    }
    return null;
  }

  function hasPendingCancelChangeRequest(order) {
    var list = order && Array.isArray(order.changeRequests) ? order.changeRequests : [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r) continue;
      if (
        String(r.requestType || r.request_type || "").toLowerCase() === "cancel_order" &&
        String(r.status || "").toLowerCase() === "pending"
      ) {
        return true;
      }
    }
    return false;
  }

  function resolveGiftCardEligibility(order, state) {
    var s = state || {};
    var status = String(s.status || "scheduled").toLowerCase();
    var orderStatus = String((order && order.status) || "").toLowerCase();
    var resendCount = Number(s.resendCount) || 0;
    var maxResends = Number(s.maxResends) || 5;

    if (status === "cancelled" || orderStatus === "cancelled" || orderStatus === "canceled") {
      return { canAct: false, blockedReason: "cancelled", requiresConfirmation: false };
    }
    if (orderStatus === "refunded") {
      return { canAct: false, blockedReason: "order_refunded", requiresConfirmation: false };
    }
    if (orderStatus === "disputed" || orderStatus === "disputed_lost") {
      return { canAct: false, blockedReason: "order_disputed", requiresConfirmation: false };
    }
    if (hasPendingCancelChangeRequest(order)) {
      return { canAct: false, blockedReason: "pending_cancel", requiresConfirmation: false };
    }
    if (s.canAct === false) {
      return {
        canAct: false,
        blockedReason: String(s.blockedReason || "blocked"),
        requiresConfirmation: false
      };
    }
    if (status === "sent" && resendCount >= maxResends) {
      return { canAct: false, blockedReason: "resend_limit_reached", requiresConfirmation: false };
    }
    if (s.requiresConfirmation === true || status === "scheduled") {
      return { canAct: true, blockedReason: null, requiresConfirmation: true };
    }
    return { canAct: true, blockedReason: null, requiresConfirmation: false };
  }

  function giftCardBlockExplanation(blockedReason) {
    if (blockedReason === "cancelled") {
      return tr(
        "orders.giftCancelledNote",
        null,
        "This gift card delivery was cancelled and cannot be resent."
      );
    }
    if (blockedReason === "order_refunded") {
      return tr(
        "orders.giftBlockedRefunded",
        null,
        "Gift cards on a refunded order cannot be sent or resent."
      );
    }
    if (blockedReason === "order_disputed") {
      return tr(
        "orders.giftBlockedDisputed",
        null,
        "Gift cards on an order under review cannot be sent or resent."
      );
    }
    if (blockedReason === "pending_cancel") {
      return tr(
        "orders.giftBlockedPendingCancel",
        null,
        "Sending is paused while your cancellation request is pending."
      );
    }
    return "";
  }

  function refreshGiftCardDeliveriesInCard(cardEl, order) {
    if (!cardEl || !cardEl.querySelector) return;
    var wrap = cardEl.querySelector(".orders-gift-cards");
    if (wrap && typeof wrap._refreshGiftCards === "function") {
      wrap._refreshGiftCards(order);
    }
  }

  function renderGiftCardDeliveries(order) {
    var wrap = el("div", "orders-gift-cards");
    wrap.appendChild(
      el(
        "h3",
        "orders-gift-cards-heading",
        tr("orders.giftCardsHeading", null, "Gift card delivery")
      )
    );

    var rowRefreshers = [];

    for (var i = 0; i < order.giftCardDeliveries.length; i++) {
      (function (initialCard, cardIndex) {
        var cardData = initialCard || {};
        var confirmOpen = false;
        var editOpen = false;
        var editSaving = false;
        var row = el("div", "orders-gift-card-row");
        row.setAttribute("data-unit-key", String(cardData.unitKey || ""));

        var info = el("div", "orders-gift-card-info");
        var amt = money(cardData.amountCents, order.currency);
        var titleEl = el("p", "orders-gift-card-title", "");
        info.appendChild(titleEl);

        var statusRow = el("div", "orders-gift-card-meta");
        var badge = el("span", "orders-gift-status", "");
        var resendMeta = el("span", "orders-gift-resend-meta", "");
        statusRow.appendChild(badge);
        statusRow.appendChild(resendMeta);
        info.appendChild(statusRow);

        var blockNote = el("p", "orders-gift-block-note", "");
        blockNote.hidden = true;
        info.appendChild(blockNote);

        var feedback = el("p", "orders-gift-feedback", "");
        feedback.setAttribute("role", "status");
        feedback.setAttribute("tabindex", "-1");
        feedback.hidden = true;
        info.appendChild(feedback);

        var actionsWrap = el("div", "orders-gift-card-actions");
        var editBtn = el(
          "button",
          "btn btn-outline btn-sm orders-gift-edit-btn",
          tr("orders.giftEditDetails", null, "Edit details")
        );
        editBtn.type = "button";
        editBtn.setAttribute("data-session-id", String(order.sessionId || ""));
        editBtn.setAttribute("data-unit-key", String(cardData.unitKey || ""));
        editBtn.setAttribute("aria-expanded", "false");

        var actionBtn = el("button", "btn btn-outline btn-sm orders-gift-resend-btn", "");
        actionBtn.type = "button";
        actionBtn.setAttribute("data-session-id", String(order.sessionId || ""));
        actionBtn.setAttribute("data-unit-key", String(cardData.unitKey || ""));
        actionsWrap.appendChild(editBtn);
        actionsWrap.appendChild(actionBtn);

        var fieldPrefix =
          "gc-edit-" +
          String(order.sessionId || "o").replace(/[^A-Za-z0-9_-]/g, "") +
          "-" +
          String(cardData.unitKey || cardIndex).replace(/[^A-Za-z0-9_-]/g, "");

        var editForm = el("form", "orders-gift-edit-form");
        editForm.setAttribute("novalidate", "");
        editForm.hidden = true;

        var editGrid = el("div", "orders-gift-edit-grid");

        var emailField = el("div", "orders-gift-edit-field");
        var emailLabel = el(
          "label",
          "orders-gift-edit-label",
          tr("orders.giftEditEmailLabel", null, "Recipient email")
        );
        emailLabel.setAttribute("for", fieldPrefix + "-email");
        var emailInput = el("input", "orders-gift-edit-input");
        emailInput.type = "email";
        emailInput.id = fieldPrefix + "-email";
        emailInput.name = "recipient_email";
        emailInput.required = true;
        emailInput.autocomplete = "email";
        emailField.appendChild(emailLabel);
        emailField.appendChild(emailInput);

        var dateField = el("div", "orders-gift-edit-field");
        var dateLabel = el(
          "label",
          "orders-gift-edit-label",
          tr("orders.giftEditDateLabel", null, "Delivery date")
        );
        dateLabel.setAttribute("for", fieldPrefix + "-date");
        var dateInput = el("input", "orders-gift-edit-input");
        dateInput.type = "date";
        dateInput.id = fieldPrefix + "-date";
        dateInput.name = "deliver_on";
        dateField.appendChild(dateLabel);
        dateField.appendChild(dateInput);

        editGrid.appendChild(emailField);
        editGrid.appendChild(dateField);

        var msgField = el("div", "orders-gift-edit-field");
        var msgLabel = el(
          "label",
          "orders-gift-edit-label",
          tr("orders.giftEditMessageLabel", null, "Personal message")
        );
        msgLabel.setAttribute("for", fieldPrefix + "-msg");
        var msgInput = el("textarea", "orders-gift-edit-textarea");
        msgInput.id = fieldPrefix + "-msg";
        msgInput.name = "personal_message";
        msgInput.rows = 2;
        msgInput.maxLength = 500;
        msgField.appendChild(msgLabel);
        msgField.appendChild(msgInput);

        var editError = el("p", "orders-gift-edit-error", "");
        editError.setAttribute("role", "alert");
        editError.hidden = true;

        var editActions = el("div", "orders-gift-edit-actions");
        var saveEditBtn = el(
          "button",
          "btn btn-primary btn-sm orders-gift-edit-save",
          tr("orders.giftEditSave", null, "Save changes")
        );
        saveEditBtn.type = "submit";
        var cancelEditBtn = el(
          "button",
          "btn btn-outline btn-sm orders-gift-edit-cancel",
          tr("orders.giftEditCancel", null, "Cancel")
        );
        cancelEditBtn.type = "button";
        editActions.appendChild(saveEditBtn);
        editActions.appendChild(cancelEditBtn);

        editForm.appendChild(editGrid);
        editForm.appendChild(msgField);
        editForm.appendChild(editError);
        editForm.appendChild(editActions);

        var confirmStrip = el("div", "orders-gift-confirm");
        confirmStrip.setAttribute("role", "region");
        label(
          confirmStrip,
          tr("orders.giftConfirmRegionAria", null, "Confirm early gift card delivery")
        );
        confirmStrip.hidden = true;

        var confirmText = el("p", "orders-gift-confirm-text", "");
        var confirmActions = el("div", "orders-gift-confirm-actions");
        var confirmSendBtn = el(
          "button",
          "btn btn-primary btn-sm orders-gift-confirm-send",
          tr("orders.giftConfirmSendNow", null, "Confirm send now")
        );
        confirmSendBtn.type = "button";
        var keepScheduledBtn = el(
          "button",
          "btn btn-outline btn-sm orders-gift-confirm-keep",
          tr("orders.giftKeepScheduled", null, "Keep scheduled")
        );
        keepScheduledBtn.type = "button";
        confirmActions.appendChild(confirmSendBtn);
        confirmActions.appendChild(keepScheduledBtn);
        confirmStrip.appendChild(confirmText);
        confirmStrip.appendChild(confirmActions);

        function clearEditInvalid() {
          emailInput.removeAttribute("aria-invalid");
          dateInput.removeAttribute("aria-invalid");
          msgInput.removeAttribute("aria-invalid");
        }

        function closeEdit(restoreFocus) {
          editOpen = false;
          editSaving = false;
          editForm.hidden = true;
          editError.hidden = true;
          editError.textContent = "";
          clearEditInvalid();
          editBtn.classList.remove("is-active");
          editBtn.setAttribute("aria-expanded", "false");
          saveEditBtn.disabled = false;
          cancelEditBtn.disabled = false;
          saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
          if (restoreFocus && !editBtn.hidden && !editBtn.disabled) {
            focusControl(editBtn);
          }
        }

        function openEdit(state) {
          if (confirmOpen) closeConfirm(false);
          var bounds = giftCardDateBounds();
          emailInput.value = String(state.recipientEmail || "");
          dateInput.min = bounds.min;
          dateInput.max = bounds.max;
          var prefillDate = String(state.deliverOn || "").trim();
          dateInput.value = prefillDate && prefillDate >= bounds.min ? prefillDate : "";
          msgInput.value = String(state.personalMessage || "");
          editError.hidden = true;
          editError.textContent = "";
          feedback.hidden = true;
          feedback.className = "orders-gift-feedback";
          editOpen = true;
          editBtn.classList.add("is-active");
          editBtn.setAttribute("aria-expanded", "true");
          saveEditBtn.disabled = false;
          cancelEditBtn.disabled = false;
          saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
          editForm.hidden = false;
          focusControl(emailInput);
        }

        function closeConfirm(restoreFocus) {
          confirmOpen = false;
          confirmStrip.hidden = true;
          confirmSendBtn.disabled = false;
          keepScheduledBtn.disabled = false;
          confirmSendBtn.textContent = tr("orders.giftConfirmSendNow", null, "Confirm send now");
          actionBtn.removeAttribute("aria-expanded");
          if (!actionBtn.disabled) {
            actionBtn.hidden = false;
          }
          if (restoreFocus && !actionBtn.hidden && !actionBtn.disabled) {
            focusControl(actionBtn);
          }
        }

        function openConfirm(state) {
          if (editOpen) closeEdit(false);
          var email = String(state.recipientEmail || "");
          var schedLabel = state.deliverOn
            ? formatDeliverOnDate(state.deliverOn)
            : placedOn(state.deliverAt);
          confirmText.textContent = schedLabel
            ? tr(
                "orders.giftConfirmEarlyPromptDate",
                { email: email, date: schedLabel },
                "Send now to " + email + " instead of " + schedLabel + "?"
              )
            : tr(
                "orders.giftConfirmEarlyPrompt",
                { email: email },
                "Send this scheduled gift card now to " + email + "?"
              );
          confirmOpen = true;
          feedback.hidden = true;
          feedback.className = "orders-gift-feedback";
          actionBtn.hidden = true;
          actionBtn.setAttribute("aria-expanded", "true");
          confirmSendBtn.disabled = false;
          keepScheduledBtn.disabled = false;
          confirmSendBtn.textContent = tr("orders.giftConfirmSendNow", null, "Confirm send now");
          confirmStrip.hidden = false;
          focusControl(keepScheduledBtn);
        }

        function paintState(state) {
          var status = String(state.status || "scheduled").toLowerCase();
          var maxResends = Number(state.maxResends) || 5;
          var resendCount = Number(state.resendCount) || 0;
          var eligibility = resolveGiftCardEligibility(order, state);
          var canEdit = eligibility.canAct && (status === "scheduled" || status === "failed");
          var isOrderBlock =
            eligibility.blockedReason === "order_refunded" ||
            eligibility.blockedReason === "order_disputed" ||
            eligibility.blockedReason === "pending_cancel";

          titleEl.textContent = amt
            ? tr(
                "orders.giftCardRecipient",
                { amount: amt, email: state.recipientEmail || "" },
                amt + " gift card · " + (state.recipientEmail || "")
              )
            : String(state.recipientEmail || "");

          if (!canEdit) {
            if (editOpen) closeEdit(false);
            editBtn.hidden = true;
            editBtn.disabled = true;
          } else {
            editBtn.hidden = false;
            editBtn.disabled = false;
            label(
              editBtn,
              tr(
                "orders.giftEditDetailsAria",
                { email: state.recipientEmail || "" },
                "Edit details for gift card to " + (state.recipientEmail || "")
              )
            );
          }

          if (status === "cancelled") {
            badge.className = "orders-gift-status is-cancelled";
            badge.textContent = tr("orders.giftCancelled", null, "Cancelled");
          } else if (isOrderBlock) {
            badge.className = "orders-gift-status is-paused";
            badge.textContent = tr("orders.giftPaused", null, "Delivery paused");
          } else if (status === "scheduled") {
            badge.className = "orders-gift-status is-scheduled";
            var schedLabel = state.deliverOn
              ? formatDeliverOnDate(state.deliverOn)
              : placedOn(state.deliverAt);
            badge.textContent = schedLabel
              ? tr("orders.giftScheduledFor", { date: schedLabel }, "Scheduled for " + schedLabel)
              : tr("orders.giftScheduled", null, "Scheduled");
          } else if (status === "failed") {
            badge.className = "orders-gift-status is-failed";
            badge.textContent = tr("orders.giftFailed", null, "Delivery issue");
          } else {
            badge.className = "orders-gift-status is-sent";
            var sentLabel = state.sentAt ? placedOn(state.sentAt) : "";
            badge.textContent = sentLabel
              ? tr("orders.giftSentOn", { date: sentLabel }, "Sent " + sentLabel)
              : tr("orders.giftSent", null, "Sent");
          }

          var explanation = giftCardBlockExplanation(eligibility.blockedReason);
          if (explanation) {
            blockNote.textContent = explanation;
            blockNote.hidden = false;
          } else {
            blockNote.textContent = "";
            blockNote.hidden = true;
          }

          if (!eligibility.canAct) {
            if (confirmOpen) closeConfirm(false);
            if (eligibility.blockedReason === "resend_limit_reached") {
              actionBtn.hidden = false;
              actionBtn.disabled = true;
              actionBtn.textContent = tr("orders.giftResendLimit", null, "Resend limit reached");
              label(
                actionBtn,
                tr(
                  "orders.giftResendLimitAria",
                  { email: state.recipientEmail || "" },
                  "Resend limit reached for " + (state.recipientEmail || "")
                )
              );
            } else {
              actionBtn.hidden = true;
              actionBtn.disabled = true;
            }
          } else if (status === "scheduled") {
            actionBtn.disabled = false;
            actionBtn.hidden = confirmOpen;
            actionBtn.textContent = tr("orders.giftSendNow", null, "Send now");
            label(
              actionBtn,
              tr(
                "orders.giftSendNowAria",
                { email: state.recipientEmail || "" },
                "Send now: gift card to " + (state.recipientEmail || "")
              )
            );
          } else {
            if (confirmOpen) closeConfirm(false);
            actionBtn.hidden = false;
            actionBtn.disabled = false;
            actionBtn.textContent = tr("orders.giftResend", null, "Resend gift card");
            label(
              actionBtn,
              tr(
                "orders.giftResendAria",
                { email: state.recipientEmail || "" },
                "Resend gift card to " + (state.recipientEmail || "")
              )
            );
          }

          if (resendCount > 0) {
            var lastLabel = state.lastResentAt ? placedOn(state.lastResentAt) : "";
            resendMeta.textContent = lastLabel
              ? tr(
                  "orders.giftResentCountDate",
                  { count: resendCount, max: maxResends, date: lastLabel },
                  "Resent " + resendCount + "/" + maxResends + " · last " + lastLabel
                )
              : tr(
                  "orders.giftResentCount",
                  { count: resendCount, max: maxResends },
                  "Resent " + resendCount + "/" + maxResends
                );
            resendMeta.hidden = false;
          } else {
            resendMeta.textContent = "";
            resendMeta.hidden = true;
          }
        }

        function focusAfterSend() {
          var candidates =
            !actionBtn.hidden && !actionBtn.disabled ? [actionBtn, feedback] : [feedback];
          var a11y = getA11y();
          if (a11y && typeof a11y.focusFallback === "function") {
            return a11y.focusFallback(candidates, { allowProgrammatic: true });
          }
          if (!actionBtn.hidden && !actionBtn.disabled) {
            return focusControl(actionBtn);
          }
          if (!feedback.hidden) {
            return focusControl(feedback);
          }
          return false;
        }

        function performSend(confirmEarlySend) {
          actionBtn.disabled = true;
          if (confirmEarlySend) {
            confirmSendBtn.disabled = true;
            keepScheduledBtn.disabled = true;
            confirmSendBtn.textContent = tr("orders.giftSending", null, "Sending...");
          } else {
            actionBtn.textContent = tr("orders.giftSending", null, "Sending...");
          }
          feedback.hidden = true;
          feedback.className = "orders-gift-feedback";

          submitGiftCardResend(order.sessionId, cardData.unitKey, {
            confirmEarlySend: Boolean(confirmEarlySend)
          })
            .then(function (res) {
              var okStatus = res && res.status >= 200 && res.status < 300;
              if (okStatus && res.data && res.data.ok) {
                if (res.data.delivery) {
                  cardData = res.data.delivery;
                  order.giftCardDeliveries[cardIndex] = cardData;
                }
                closeConfirm(false);
                paintState(cardData);
                feedback.textContent =
                  res.data.action === "sent_now"
                    ? tr(
                        "orders.giftSentNowConfirm",
                        { email: cardData.recipientEmail || "" },
                        "Gift card sent to " + (cardData.recipientEmail || "") + "."
                      )
                    : tr(
                        "orders.giftResentConfirm",
                        { email: cardData.recipientEmail || "" },
                        "Gift card resent to " + (cardData.recipientEmail || "") + "."
                      );
                feedback.className = "orders-gift-feedback is-ok";
                feedback.hidden = false;
                focusAfterSend();
                return;
              }
              if (res && res.data && res.data.delivery) {
                cardData = res.data.delivery;
                order.giftCardDeliveries[cardIndex] = cardData;
              }
              closeConfirm(false);
              paintState(cardData);
              var errMsg =
                (res && res.data && res.data.error) ||
                tr(
                  "orders.giftResendFailed",
                  null,
                  "We couldn't resend that gift card right now. Please try again in a moment."
                );
              feedback.textContent = errMsg;
              feedback.className = "orders-gift-feedback is-error";
              feedback.hidden = false;
              focusAfterSend();
            })
            .catch(function () {
              closeConfirm(false);
              paintState(cardData);
              feedback.textContent = tr(
                "orders.giftResendFailed",
                null,
                "We couldn't resend that gift card right now. Please try again in a moment."
              );
              feedback.className = "orders-gift-feedback is-error";
              feedback.hidden = false;
              focusAfterSend();
            });
        }

        paintState(cardData);

        editBtn.addEventListener("click", function () {
          if (editBtn.disabled) return;
          if (editOpen) {
            closeEdit(true);
          } else {
            openEdit(cardData);
          }
        });

        cancelEditBtn.addEventListener("click", function () {
          if (editSaving) return;
          closeEdit(true);
        });

        editForm.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape" && !editSaving) {
            ev.preventDefault();
            closeEdit(true);
          }
        });

        editForm.addEventListener("submit", function (ev) {
          ev.preventDefault();
          if (editSaving) return;
          var nextEmail = String(emailInput.value || "").trim();
          var nextDate = String(dateInput.value || "").trim();
          var nextMsg = String(msgInput.value || "").trim();
          var bounds = giftCardDateBounds();
          clearEditInvalid();
          var validation = validateGiftCardEditFields(nextEmail, nextDate, nextMsg, bounds);
          if (validation) {
            editError.textContent = validation.error;
            editError.hidden = false;
            var badField =
              validation.field === "email"
                ? emailInput
                : validation.field === "date"
                  ? dateInput
                  : msgInput;
            badField.setAttribute("aria-invalid", "true");
            focusControl(badField);
            return;
          }

          editSaving = true;
          editError.hidden = true;
          editError.textContent = "";
          saveEditBtn.disabled = true;
          cancelEditBtn.disabled = true;
          saveEditBtn.textContent = tr("orders.giftEditSaving", null, "Saving...");

          submitGiftCardUpdate(order.sessionId, cardData.unitKey, {
            recipientEmail: nextEmail,
            deliverOn: nextDate,
            personalMessage: nextMsg
          })
            .then(function (res) {
              editSaving = false;
              var okStatus = res && res.status >= 200 && res.status < 300;
              if (okStatus && res.data && res.data.ok) {
                if (res.data.delivery) {
                  cardData = res.data.delivery;
                  order.giftCardDeliveries[cardIndex] = cardData;
                }
                closeEdit(false);
                paintState(cardData);
                feedback.textContent = tr(
                  "orders.giftEditSaved",
                  { email: cardData.recipientEmail || nextEmail },
                  "Gift card details updated for " + (cardData.recipientEmail || nextEmail) + "."
                );
                feedback.className = "orders-gift-feedback is-ok";
                feedback.hidden = false;
                focusControl(!editBtn.hidden && !editBtn.disabled ? editBtn : feedback);
                return;
              }
              if (res && res.data && res.data.delivery) {
                cardData = res.data.delivery;
                order.giftCardDeliveries[cardIndex] = cardData;
              }
              saveEditBtn.disabled = false;
              cancelEditBtn.disabled = false;
              saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
              var errMsg =
                (res && res.data && res.data.error) ||
                tr(
                  "orders.giftEditFailed",
                  null,
                  "We couldn't save those gift card changes right now. Please try again."
                );
              if (res && res.status === 409) {
                closeEdit(false);
                paintState(cardData);
                feedback.textContent = errMsg;
                feedback.className = "orders-gift-feedback is-error";
                feedback.hidden = false;
                focusControl(feedback);
              } else {
                editError.textContent = errMsg;
                editError.hidden = false;
                focusControl(emailInput);
              }
            })
            .catch(function () {
              editSaving = false;
              saveEditBtn.disabled = false;
              cancelEditBtn.disabled = false;
              saveEditBtn.textContent = tr("orders.giftEditSave", null, "Save changes");
              editError.textContent = tr(
                "orders.giftEditFailed",
                null,
                "We couldn't save those gift card changes right now. Please try again."
              );
              editError.hidden = false;
              focusControl(saveEditBtn);
            });
        });

        actionBtn.addEventListener("click", function () {
          if (actionBtn.disabled) return;
          var eligibility = resolveGiftCardEligibility(order, cardData);
          if (!eligibility.canAct) {
            paintState(cardData);
            return;
          }
          if (eligibility.requiresConfirmation) {
            openConfirm(cardData);
            return;
          }
          performSend(false);
        });

        keepScheduledBtn.addEventListener("click", function () {
          closeConfirm(true);
        });

        confirmSendBtn.addEventListener("click", function () {
          if (confirmSendBtn.disabled) return;
          performSend(true);
        });

        confirmStrip.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape") {
            ev.preventDefault();
            closeConfirm(true);
          }
        });

        rowRefreshers.push(function () {
          if (hasPendingCancelChangeRequest(order) && cardData.status !== "cancelled") {
            cardData = Object.assign({}, cardData, {
              canAct: false,
              blockedReason: "pending_cancel",
              requiresConfirmation: false
            });
            order.giftCardDeliveries[cardIndex] = cardData;
          }
          paintState(cardData);
        });

        row.appendChild(info);
        row.appendChild(actionsWrap);
        row.appendChild(editForm);
        row.appendChild(confirmStrip);
        wrap.appendChild(row);
      })(order.giftCardDeliveries[i], i);
    }

    wrap._refreshGiftCards = function () {
      for (var r = 0; r < rowRefreshers.length; r++) {
        rowRefreshers[r]();
      }
    };

    return wrap;
  }

  function submitClaimRequest(formData) {
    var headers = { Accept: "application/json" };
    if (claimSessionToken) headers.Authorization = "Bearer " + claimSessionToken;
    return request(CLAIMS_ENDPOINT, {
      method: "POST",
      headers: headers,
      body: formData
    });
  }

  var claimDialog = null;
  var activeClaimState = null;

  function getA11y() {
    if (typeof window !== "undefined" && window.YL_A11y) return window.YL_A11y;
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return require("./modules/a11y-focus-live.js");
    }
    return null;
  }

  function focusControl(el) {
    if (!el || typeof el.focus !== "function") return false;
    var a11y = getA11y();
    if (a11y && typeof a11y.focusQuietly === "function") {
      return a11y.focusQuietly(el);
    }
    try {
      el.focus();
      return true;
    } catch {
      return false;
    }
  }

  function setFieldErrorState(target, errorId, options) {
    var a11y = getA11y();
    if (a11y && typeof a11y.setFieldError === "function") {
      return a11y.setFieldError(target, errorId, options);
    }
    return false;
  }

  function clearFieldErrorState(target, errorId) {
    var a11y = getA11y();
    if (a11y && typeof a11y.clearFieldError === "function") {
      return a11y.clearFieldError(target, errorId);
    }
    return false;
  }

  function ensureClaimPhotoStatusRegion(parentEl) {
    var existing = document.getElementById("ordersClaimPhotoStatus");
    if (existing) return existing;
    var parent =
      parentEl ||
      (document.getElementById("ordersClaimPhotos") &&
        document.getElementById("ordersClaimPhotos").parentNode) ||
      claimDialog ||
      document.body;
    var a11y = getA11y();
    if (a11y && typeof a11y.ensureLiveRegion === "function") {
      return a11y.ensureLiveRegion({
        id: "ordersClaimPhotoStatus",
        className: "sr-only",
        role: "status",
        live: "polite",
        atomic: true,
        parent: parent
      });
    }
    var region = document.createElement("span");
    region.id = "ordersClaimPhotoStatus";
    region.className = "sr-only";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "true");
    if (parent && typeof parent.appendChild === "function") {
      parent.appendChild(region);
    }
    return region;
  }

  function clearClaimFieldErrors(itemsList, photoInput) {
    if (itemsList && typeof itemsList.querySelectorAll === "function") {
      clearFieldErrorState(
        itemsList.querySelectorAll('input[type="checkbox"]'),
        "ordersClaimError"
      );
    }
    if (photoInput) {
      clearFieldErrorState(photoInput, "ordersClaimError");
    }
  }

  function ensureClaimDialog() {
    if (claimDialog) return claimDialog;
    var dlg = document.createElement("dialog");
    dlg.id = "ordersClaimDialog";
    dlg.className = "orders-claim-dialog";
    dlg.setAttribute("aria-labelledby", "ordersClaimTitle");
    dlg.setAttribute("aria-modal", "true");

    var header = el("div", "orders-claim-header");
    var titleWrap = el("div", "");
    var title = el(
      "h2",
      "",
      tr("orders.claimDialogTitle", null, "Request exchange or report damage")
    );
    title.id = "ordersClaimTitle";
    var subtitle = el("p", "orders-claim-subtitle", "");
    subtitle.id = "ordersClaimSubtitle";
    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);

    var closeBtn = el("button", "orders-claim-close", "×");
    closeBtn.type = "button";
    closeBtn.id = "ordersClaimCloseBtn";
    closeBtn.setAttribute("aria-label", tr("orders.claimClose", null, "Close claim dialog"));
    closeBtn.addEventListener("click", function () {
      closeClaimDrawer();
    });
    header.appendChild(titleWrap);
    header.appendChild(closeBtn);
    dlg.appendChild(header);

    var body = el("div", "orders-claim-body");
    var form = el("form", "orders-claim-form");
    form.id = "ordersClaimForm";
    form.setAttribute("novalidate", "");

    /* Claim type */
    var typeField = el("div", "orders-claim-field");
    var typeLabel = el("label", "", tr("orders.claimTypeLabel", null, "What happened?"));
    typeLabel.setAttribute("for", "ordersClaimType");
    var typeSelect = el("select", "");
    typeSelect.id = "ordersClaimType";
    typeSelect.name = "claim_type";
    [
      [
        "damaged",
        tr("orders.claimOptDamaged", null, "Item arrived broken or damaged (7-day guarantee)")
      ],
      ["wrong_item", tr("orders.claimOptWrong", null, "Wrong item received (7-day guarantee)")],
      [
        "exchange",
        tr("orders.claimOptExchange", null, "Exchange unworn apparel or sealed item (14 days)")
      ]
    ].forEach(function (pair) {
      var opt = el("option", "", pair[1]);
      opt.value = pair[0];
      typeSelect.appendChild(opt);
    });
    typeField.appendChild(typeLabel);
    typeField.appendChild(typeSelect);
    form.appendChild(typeField);

    /* Dynamic policy notice */
    var policyBox = el("div", "orders-claim-policy");
    policyBox.id = "ordersClaimPolicyNote";
    policyBox.setAttribute("role", "note");
    form.appendChild(policyBox);

    /* Line-item picker */
    var itemsFieldset = el("fieldset", "orders-claim-fieldset");
    var itemsLegend = el(
      "legend",
      "",
      tr("orders.claimItemsLabel", null, "Select items from this order")
    );
    var itemsList = el("div", "");
    itemsList.id = "ordersClaimItems";
    itemsFieldset.appendChild(itemsLegend);
    itemsFieldset.appendChild(itemsList);
    form.appendChild(itemsFieldset);

    /* Preferred resolution */
    var resField = el("div", "orders-claim-field");
    var resLabel = el("label", "", tr("orders.claimResolutionLabel", null, "Preferred resolution"));
    resLabel.setAttribute("for", "ordersClaimResolution");
    var resSelect = el("select", "");
    resSelect.id = "ordersClaimResolution";
    resSelect.name = "resolution";
    [
      ["replacement", tr("orders.claimResReplacement", null, "Replacement")],
      ["refund", tr("orders.claimResRefund", null, "Refund")],
      ["exchange", tr("orders.claimResExchange", null, "Exchange")]
    ].forEach(function (pair) {
      var opt = el("option", "", pair[1]);
      opt.value = pair[0];
      resSelect.appendChild(opt);
    });
    resField.appendChild(resLabel);
    resField.appendChild(resSelect);
    form.appendChild(resField);

    /* Photos */
    var photoField = el("div", "orders-claim-field");
    var photoLabel = el("label", "", tr("orders.claimPhotosLabel", null, "Photos (up to 3)"));
    photoLabel.id = "ordersClaimPhotosLabel";
    photoLabel.setAttribute("for", "ordersClaimPhotos");
    var photoInput = el("input", "");
    photoInput.type = "file";
    photoInput.id = "ordersClaimPhotos";
    photoInput.name = "photos";
    photoInput.setAttribute("accept", "image/jpeg,image/png,image/webp");
    photoInput.multiple = true;
    photoInput.setAttribute("aria-describedby", "ordersClaimPhotosHint");
    var photoHint = el(
      "p",
      "orders-claim-hint",
      tr(
        "orders.claimPhotosHint",
        null,
        "JPEG, PNG, or WebP. Up to 3 photos, max 4 MB each (10 MB total). Required for broken or wrong items."
      )
    );
    photoHint.id = "ordersClaimPhotosHint";
    var photoList = el("ul", "orders-claim-photo-list");
    photoList.id = "ordersClaimPhotoList";
    photoList.hidden = true;
    photoField.appendChild(photoLabel);
    photoField.appendChild(photoInput);
    photoField.appendChild(photoHint);
    photoField.appendChild(photoList);
    ensureClaimPhotoStatusRegion(photoField);
    form.appendChild(photoField);

    /* Notes */
    var notesField = el("div", "orders-claim-field");
    var notesLabel = el("label", "", tr("orders.claimNotesLabel", null, "Details (optional)"));
    notesLabel.setAttribute("for", "ordersClaimNotes");
    var notesInput = el("textarea", "");
    notesInput.id = "ordersClaimNotes";
    notesInput.name = "notes";
    notesInput.maxLength = 2000;
    notesInput.placeholder = tr(
      "orders.claimNotesPlaceholder",
      null,
      "Tell us what arrived damaged, which size you need for an exchange, or anything else helpful."
    );
    notesField.appendChild(notesLabel);
    notesField.appendChild(notesInput);
    form.appendChild(notesField);

    /* Inline error */
    var errorBox = el("div", "field-error", "");
    errorBox.id = "ordersClaimError";
    errorBox.setAttribute("role", "alert");
    errorBox.hidden = true;
    form.appendChild(errorBox);

    /* Actions */
    var formActions = el("div", "orders-claim-actions");
    var submitBtn = el("button", "btn btn-primary", tr("orders.claimSubmit", null, "Submit claim"));
    submitBtn.type = "submit";
    submitBtn.id = "ordersClaimSubmitBtn";
    var cancelBtn = el("button", "btn btn-outline", tr("orders.claimCancel", null, "Cancel"));
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", function () {
      closeClaimDrawer();
    });
    formActions.appendChild(submitBtn);
    formActions.appendChild(cancelBtn);
    form.appendChild(formActions);
    body.appendChild(form);

    /* Success confirmation panel */
    var successBox = el("div", "orders-claim-success");
    successBox.id = "ordersClaimSuccess";
    successBox.setAttribute("role", "status");
    successBox.hidden = true;
    body.appendChild(successBox);

    dlg.appendChild(body);
    document.body.appendChild(dlg);

    dlg.addEventListener("cancel", function () {
      if (activeClaimState && activeClaimState.triggerBtn) {
        activeClaimState.triggerBtn.focus();
      }
    });

    typeSelect.addEventListener("change", function () {
      if (!activeClaimState) return;
      if (typeSelect.value === "exchange") {
        resSelect.value = "exchange";
      } else if (resSelect.value === "exchange") {
        resSelect.value = "replacement";
      }
      renderClaimPolicyNote(policyBox, activeClaimState.order, typeSelect.value);
      updatePhotoLabel(photoLabel, typeSelect.value);
      clearClaimError(errorBox);
      clearClaimFieldErrors(itemsList, photoInput);
    });

    itemsList.addEventListener("change", function (ev) {
      if (!ev || !ev.target || ev.target.type !== "checkbox") return;
      var checkboxes = itemsList.querySelectorAll('input[type="checkbox"]');
      var hadItemError = Array.from(checkboxes).some(function (cb) {
        return cb.getAttribute("aria-invalid") === "true";
      });
      clearFieldErrorState(checkboxes, "ordersClaimError");
      if (hadItemError) {
        clearClaimError(errorBox);
      }
    });

    photoInput.addEventListener("change", function () {
      if (!activeClaimState) return;
      clearClaimError(errorBox, photoInput);
      var incoming = photoInput.files ? Array.from(photoInput.files) : [];
      var combined = activeClaimState.files.concat(incoming);
      var checkErr = validateClaimPhotos(combined, "exchange");
      if (checkErr) {
        showClaimError(errorBox, checkErr, { invalidTargets: photoInput });
        photoInput.value = "";
        return;
      }
      activeClaimState.files = combined;
      photoInput.value = "";
      renderSelectedPhotos(photoList, activeClaimState);
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!activeClaimState) return;
      clearClaimError(errorBox);
      clearClaimFieldErrors(itemsList, photoInput);

      var order = activeClaimState.order;
      var claimType = typeSelect.value;
      var resolution = resSelect.value;
      var selectedItems = collectSelectedClaimItems(itemsList);
      if (!selectedItems.length) {
        showClaimError(
          errorBox,
          tr("orders.claimSelectItem", null, "Please select at least one item from this order."),
          { invalidTargets: itemsList.querySelectorAll('input[type="checkbox"]') }
        );
        return;
      }

      var photoErr = validateClaimPhotos(activeClaimState.files, claimType);
      if (photoErr) {
        showClaimError(errorBox, photoErr, { invalidTargets: photoInput });
        return;
      }

      if (!claimSessionToken) {
        showClaimError(
          errorBox,
          tr(
            "orders.claimNoSession",
            null,
            "Your order session has expired. Request a fresh link on this page or email orders@yallternativeliving.com."
          )
        );
        return;
      }

      var fd = new FormData();
      fd.append("session_id", String(order.sessionId || ""));
      fd.append("claim_type", claimType);
      fd.append("resolution", resolution);
      fd.append("items", JSON.stringify(selectedItems));
      fd.append("notes", String(notesInput.value || "").trim());
      for (var i = 0; i < activeClaimState.files.length; i++) {
        fd.append("photos", activeClaimState.files[i]);
      }

      submitBtn.disabled = true;
      submitBtn.textContent = tr("orders.claimSubmitting", null, "Submitting claim…");

      submitClaimRequest(fd).then(
        function (res) {
          submitBtn.disabled = false;
          submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
          if (res.status === 200 && res.data && res.data.ok && res.data.reference) {
            var newClaim = res.data.claim || {
              id: res.data.reference,
              sessionId: order.sessionId,
              claimType: claimType,
              resolution: resolution,
              items: selectedItems,
              photoCount: activeClaimState.files.length,
              status: "submitted"
            };
            if (!Array.isArray(order.claims)) order.claims = [];
            order.claims.unshift(newClaim);
            paintClaimBadges(activeClaimState.badgesWrap, order.claims, order.changeRequests);
            renderClaimSuccess(successBox, form, res.data.reference, Boolean(res.data.emailed));
            return;
          }
          var msg =
            (res.data && res.data.error) ||
            tr(
              "orders.claimFailed",
              null,
              "We couldn't submit your claim right now. Please try again or email orders@yallternativeliving.com."
            );
          showClaimError(errorBox, String(msg));
        },
        function () {
          submitBtn.disabled = false;
          submitBtn.textContent = tr("orders.claimSubmit", null, "Submit claim");
          showClaimError(
            errorBox,
            tr(
              "orders.claimFailed",
              null,
              "We couldn't submit your claim right now. Please try again or email orders@yallternativeliving.com."
            )
          );
        }
      );
    });

    claimDialog = dlg;
    return dlg;
  }

  function showClaimError(errorBox, text, options) {
    if (!errorBox) return;
    var opts = options && typeof options === "object" ? options : {};
    errorBox.textContent = text;
    errorBox.hidden = false;
    var marked = false;
    if (opts.invalidTargets) {
      marked = setFieldErrorState(opts.invalidTargets, errorBox.id, {
        focus: opts.focusTarget !== false
      });
    }
    if (!marked || opts.focusTarget === false) {
      errorBox.setAttribute("tabindex", "-1");
      focusControl(errorBox);
    }
  }

  function clearClaimError(errorBox, targets) {
    if (!errorBox) return;
    errorBox.textContent = "";
    errorBox.hidden = true;
    if (targets) {
      clearFieldErrorState(targets, errorBox.id);
    }
  }

  function updatePhotoLabel(labelEl, claimType) {
    if (!labelEl) return;
    if (claimType === "damaged" || claimType === "wrong_item") {
      labelEl.textContent = tr(
        "orders.claimPhotosRequiredLabel",
        null,
        "Photos of the item & packaging (required, up to 3)"
      );
    } else {
      labelEl.textContent = tr(
        "orders.claimPhotosOptionalLabel",
        null,
        "Photos (optional, up to 3)"
      );
    }
  }

  function renderClaimPolicyNote(box, order, claimType) {
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var ref = shortOrderRef(order && order.sessionId);
    var helpHref = ref ? "/contact.html?order=" + encodeURIComponent(ref) : "/contact.html";
    var ageDays =
      order && order.placedAt
        ? Math.floor((Date.now() / 1000 - Number(order.placedAt)) / 86400)
        : null;

    if (claimType === "exchange") {
      box.appendChild(
        el(
          "p",
          "",
          tr(
            "orders.claimExchangeRule",
            null,
            "Unworn apparel and sealed, unopened products can be exchanged within 14 days of delivery. Unless we made a mistake with your order, exchange return shipping is paid by the customer."
          )
        )
      );
      var hygiene = el(
        "p",
        "",
        tr(
          "orders.claimHygieneRule",
          null,
          "Opened or used salves, scrubs, balms, and soaks are final sale for hygiene reasons and cannot be returned. Special question? "
        )
      );
      var helpA = el("a", "", tr("orders.needHelp", null, "Need help?"));
      helpA.setAttribute("href", helpHref);
      hygiene.appendChild(helpA);
      box.appendChild(hygiene);
      if (ageDays !== null && ageDays > 14) {
        box.appendChild(
          el(
            "p",
            "muted",
            tr(
              "orders.claimOver14Days",
              { days: ageDays },
              "Heads up: this order was placed " +
                ageDays +
                " days ago, which may be past the 14-day delivery window."
            )
          )
        );
      }
    } else {
      box.appendChild(
        el(
          "p",
          "",
          tr(
            "orders.claimDamageRule",
            null,
            "Broken, damaged, or wrong items are on us within 7 days of delivery. Attach 1–3 clear photos of the item and packaging and we'll make it right with a replacement or refund."
          )
        )
      );
      if (ageDays !== null && ageDays > 7) {
        box.appendChild(
          el(
            "p",
            "muted",
            tr(
              "orders.claimOver7Days",
              { days: ageDays },
              "Heads up: this order was placed " +
                ageDays +
                " days ago. If it arrived more than 7 days ago, include delivery details in your notes or use Need help?."
            )
          )
        );
      }
    }
  }

  function renderSelectedPhotos(listEl, state) {
    if (!listEl) return;
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    if (!state.files.length) {
      listEl.hidden = true;
      return;
    }
    listEl.hidden = false;
    var removeLabelText = tr("orders.claimRemovePhoto", null, "Remove");
    for (var i = 0; i < state.files.length; i++) {
      (function (idx) {
        var f = state.files[idx];
        var fileName = f.name || "Photo " + (idx + 1);
        var li = el("li", "orders-claim-photo-item");
        li.appendChild(el("span", "", fileName + " (" + formatFileSize(f.size) + ")"));
        var removeBtn = el("button", "orders-claim-photo-remove", removeLabelText);
        removeBtn.type = "button";
        removeBtn.setAttribute("aria-label", removeLabelText + " " + fileName);
        removeBtn.addEventListener("click", function () {
          state.files.splice(idx, 1);
          renderSelectedPhotos(listEl, state);
          var photoInput = document.getElementById("ordersClaimPhotos");
          var statusRegion = ensureClaimPhotoStatusRegion();
          var announcement = "Removed " + fileName;
          var a11y = getA11y();
          if (a11y && typeof a11y.handleListRemoval === "function") {
            a11y.handleListRemoval({
              listRoot: listEl,
              itemSelector: ".orders-claim-photo-remove",
              removedIndex: idx,
              fallback: photoInput,
              liveRegion: statusRegion,
              message: announcement
            });
          } else {
            var remaining = listEl.querySelectorAll(".orders-claim-photo-remove");
            var nextFocus = remaining[idx] || remaining[idx - 1] || photoInput;
            focusControl(nextFocus);
            if (statusRegion) statusRegion.textContent = announcement;
          }
        });
        li.appendChild(removeBtn);
        listEl.appendChild(li);
      })(i);
    }
  }

  function collectSelectedClaimItems(itemsList) {
    var out = [];
    if (!itemsList) return out;
    var rows = itemsList.querySelectorAll(".orders-claim-item-row");
    for (var i = 0; i < rows.length; i++) {
      var cb = rows[i].querySelector('input[type="checkbox"]');
      var qtySel = rows[i].querySelector("select");
      if (!cb || !cb.checked) continue;
      out.push({
        index: Number(rows[i].getAttribute("data-item-index")),
        productId: rows[i].getAttribute("data-product-id") || "",
        variant: rows[i].getAttribute("data-variant") || "",
        name: rows[i].getAttribute("data-item-name") || "",
        quantity: qtySel ? Number(qtySel.value) || 1 : 1
      });
    }
    return out;
  }

  function renderClaimSuccess(successBox, form, reference, emailed) {
    form.hidden = true;
    while (successBox.firstChild) successBox.removeChild(successBox.firstChild);
    successBox.appendChild(
      el("p", "", tr("orders.claimSavedLead", null, "Your claim is on file."))
    );
    successBox.appendChild(el("p", "orders-claim-success-ref", String(reference)));
    successBox.appendChild(
      el(
        "p",
        "muted",
        emailed
          ? tr(
              "orders.claimSavedEmailed",
              null,
              "We've emailed this reference to the address on your order. A real person will review it and follow up within 1–2 business days."
            )
          : tr(
              "orders.claimSavedNoEmail",
              null,
              "Keep this reference handy. A real person will review your claim and follow up within 1–2 business days."
            )
      )
    );
    var actions = el("div", "orders-claim-actions");
    var doneBtn = el("button", "btn btn-primary", tr("orders.claimDone", null, "Done"));
    doneBtn.type = "button";
    doneBtn.addEventListener("click", function () {
      closeClaimDrawer();
    });
    actions.appendChild(doneBtn);
    successBox.appendChild(actions);
    successBox.hidden = false;
    successBox.setAttribute("tabindex", "-1");
    if (typeof successBox.focus === "function") successBox.focus();
  }

  function openClaimDrawer(order, badgesWrap, triggerBtn) {
    var dlg = ensureClaimDialog();
    activeClaimState = {
      order: order,
      badgesWrap: badgesWrap,
      triggerBtn: triggerBtn,
      files: []
    };

    var ref = shortOrderRef(order.sessionId);
    var when = placedOn(order.placedAt);
    var subtitle = document.getElementById("ordersClaimSubtitle");
    if (subtitle) {
      var orderPart = ref ? tr("orders.orderNumber", { ref: ref }, "Order #" + ref) : "Order";
      var datePart = when ? " · " + tr("orders.placedOn", { date: when }, "Placed " + when) : "";
      subtitle.textContent = orderPart + datePart;
    }

    var form = document.getElementById("ordersClaimForm");
    var successBox = document.getElementById("ordersClaimSuccess");
    var typeSelect = document.getElementById("ordersClaimType");
    var resSelect = document.getElementById("ordersClaimResolution");
    var policyBox = document.getElementById("ordersClaimPolicyNote");
    var photoLabel = document.getElementById("ordersClaimPhotosLabel");
    var photoInput = document.getElementById("ordersClaimPhotos");
    var photoList = document.getElementById("ordersClaimPhotoList");
    var notesInput = document.getElementById("ordersClaimNotes");
    var errorBox = document.getElementById("ordersClaimError");
    var itemsList = document.getElementById("ordersClaimItems");
    var submitBtn = document.getElementById("ordersClaimSubmitBtn");

    form.hidden = false;
    successBox.hidden = true;
    typeSelect.value = "damaged";
    resSelect.value = "replacement";
    notesInput.value = "";
    photoInput.value = "";
    clearClaimError(errorBox);
    clearClaimFieldErrors(itemsList, photoInput);
    var photoStatus = ensureClaimPhotoStatusRegion();
    var a11y = getA11y();
    if (a11y && typeof a11y.updateLiveRegion === "function") {
      a11y.updateLiveRegion(photoStatus, "");
    } else if (photoStatus) {
      photoStatus.textContent = "";
    }
    renderSelectedPhotos(photoList, activeClaimState);
    renderClaimPolicyNote(policyBox, order, typeSelect.value);
    updatePhotoLabel(photoLabel, typeSelect.value);

    while (itemsList.firstChild) itemsList.removeChild(itemsList.firstChild);
    var lines = Array.isArray(order.items) ? order.items : [];
    if (!lines.length) {
      var noItems = el(
        "p",
        "muted",
        tr(
          "orders.claimNoItems",
          null,
          "Line items aren't available for this order. Please email orders@yallternativeliving.com with your order number."
        )
      );
      itemsList.appendChild(noItems);
      if (submitBtn) submitBtn.disabled = true;
    } else {
      if (submitBtn) submitBtn.disabled = false;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i] || {};
        var maxQty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
        var row = el("div", "orders-claim-item-row");
        row.setAttribute("data-item-index", String(i));
        row.setAttribute("data-product-id", String(line.productId || ""));
        row.setAttribute("data-variant", String(line.variant || ""));
        row.setAttribute("data-item-name", String(line.name || "Item"));

        var checkLabel = el("label", "orders-claim-item-check");
        var cb = el("input", "");
        cb.type = "checkbox";
        cb.checked = lines.length === 1;
        checkLabel.appendChild(cb);
        checkLabel.appendChild(el("span", "", String(line.name == null ? "Item" : line.name)));
        row.appendChild(checkLabel);

        var qtyWrap = el("label", "orders-claim-item-qty");
        qtyWrap.appendChild(document.createTextNode(tr("orders.claimQty", null, "Qty:")));
        var qtySelect = el("select", "");
        qtySelect.setAttribute(
          "aria-label",
          tr(
            "orders.claimQtyAria",
            { name: String(line.name || "Item") },
            "Quantity for " + String(line.name || "Item")
          )
        );
        for (var q = 1; q <= maxQty; q++) {
          var qOpt = el("option", "", String(q));
          qOpt.value = String(q);
          qtySelect.appendChild(qOpt);
        }
        qtySelect.value = String(maxQty);
        qtyWrap.appendChild(qtySelect);
        row.appendChild(qtyWrap);

        itemsList.appendChild(row);
      }
    }

    if (typeof dlg.showModal === "function") {
      dlg.showModal();
    } else {
      dlg.setAttribute("open", "");
    }
    typeSelect.focus();
  }

  function closeClaimDrawer() {
    if (!claimDialog) return;
    if (typeof claimDialog.close === "function" && claimDialog.open) {
      claimDialog.close();
    } else {
      claimDialog.removeAttribute("open");
    }
    if (
      activeClaimState &&
      activeClaimState.triggerBtn &&
      typeof activeClaimState.triggerBtn.focus === "function"
    ) {
      activeClaimState.triggerBtn.focus();
    }
  }

  /* -------------------------------------------- pre-fulfillment change requests */

  var CHANGE_ADDRESS_FIELD_IDS = {
    line1: "ordersChangeAddrLine1",
    city: "ordersChangeAddrCity",
    state: "ordersChangeAddrState",
    postal_code: "ordersChangeAddrZip"
  };

  var CHANGE_TRANSFER_FIELD_IDS = {
    attendee_name: "ordersChangeAttendeeName",
    attendee_email: "ordersChangeAttendeeEmail"
  };

  function clearChangeFieldInvalid(input) {
    clearFieldErrorState(input, "ordersChangeError");
  }

  function clearAllChangeAddressInvalid() {
    var inputs = Object.keys(CHANGE_ADDRESS_FIELD_IDS)
      .map(function (key) {
        return document.getElementById(CHANGE_ADDRESS_FIELD_IDS[key]);
      })
      .concat(
        Object.keys(CHANGE_TRANSFER_FIELD_IDS).map(function (key) {
          return document.getElementById(CHANGE_TRANSFER_FIELD_IDS[key]);
        })
      )
      .filter(Boolean);
    clearFieldErrorState(inputs, "ordersChangeError");
  }

  function validateTransferAttendeeDetailed(attendee) {
    var a = attendee && typeof attendee === "object" ? attendee : {};
    var name = String(a.attendee_name || "").trim();
    var email = String(a.attendee_email || "").trim();
    if (!name) {
      return {
        field: "attendee_name",
        message: tr("orders.changeErrAttendeeName", null, "Please enter the new attendee's name.")
      };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return {
        field: "attendee_email",
        message: tr(
          "orders.changeErrAttendeeEmail",
          null,
          "Please enter a valid email address for the new attendee."
        )
      };
    }
    return null;
  }

  function validateUsShippingAddressDetailed(addr) {
    var a = addr && typeof addr === "object" ? addr : {};
    var line1 = String(a.line1 || "").trim();
    var city = String(a.city || "").trim();
    var state = String(a.state || "")
      .trim()
      .toUpperCase();
    var postalCode = String(a.postal_code || a.postalCode || "").trim();
    if (!line1) {
      return {
        field: "line1",
        message: tr(
          "orders.changeErrStreet",
          null,
          "Please enter a street address for your updated shipping address."
        )
      };
    }
    if (!city) {
      return {
        field: "city",
        message: tr(
          "orders.changeErrCity",
          null,
          "Please enter a city for your updated shipping address."
        )
      };
    }
    if (!/^[A-Z]{2}$/.test(state)) {
      return {
        field: "state",
        message: tr("orders.changeErrState", null, "Please select a US state.")
      };
    }
    if (!/^\d{5}(-\d{4})?$/.test(postalCode)) {
      return {
        field: "postal_code",
        message: tr(
          "orders.changeErrZip",
          null,
          "Please enter a valid 5-digit US ZIP code (or ZIP+4)."
        )
      };
    }
    return null;
  }

  function validateUsShippingAddress(addr) {
    var err = validateUsShippingAddressDetailed(addr);
    return err ? err.message : "";
  }

  function submitChangeRequest(payload) {
    var headers = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (claimSessionToken) headers.Authorization = "Bearer " + claimSessionToken;
    return request(CHANGE_REQUEST_ENDPOINT, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload)
    });
  }

  var changeDialog = null;
  var activeChangeState = null;

  function ensureChangeDialog() {
    if (changeDialog) return changeDialog;
    var dlg = document.createElement("dialog");
    dlg.id = "ordersChangeDialog";
    dlg.className = "orders-claim-dialog";
    dlg.setAttribute("aria-labelledby", "ordersChangeTitle");
    dlg.setAttribute("aria-modal", "true");

    var header = el("div", "orders-claim-header");
    var titleWrap = el("div", "");
    var title = el(
      "h2",
      "",
      tr("orders.changeDialogTitle", null, "Cancel order or update shipping address")
    );
    title.id = "ordersChangeTitle";
    var subtitle = el("p", "orders-claim-subtitle", "");
    subtitle.id = "ordersChangeSubtitle";
    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);

    var closeBtn = el("button", "orders-claim-close", "×");
    closeBtn.type = "button";
    closeBtn.id = "ordersChangeCloseBtn";
    closeBtn.setAttribute(
      "aria-label",
      tr("orders.changeClose", null, "Close pre-fulfillment request dialog")
    );
    closeBtn.addEventListener("click", function () {
      closeChangeRequestDrawer();
    });
    header.appendChild(titleWrap);
    header.appendChild(closeBtn);
    dlg.appendChild(header);

    var body = el("div", "orders-claim-body");
    var form = el("form", "orders-claim-form");
    form.id = "ordersChangeForm";
    form.setAttribute("novalidate", "");

    /* Request type */
    var typeField = el("div", "orders-claim-field");
    typeField.id = "ordersChangeTypeField";
    var typeLabel = el(
      "label",
      "",
      tr("orders.changeTypeLabel", null, "What do you need before your order ships?")
    );
    typeLabel.id = "ordersChangeTypeLabel";
    typeLabel.setAttribute("for", "ordersChangeType");
    var typeSelect = el("select", "");
    typeSelect.id = "ordersChangeType";
    typeSelect.name = "request_type";
    [
      ["transfer_seat", tr("orders.changeOptTransfer", null, "Transfer seat to someone else")],
      ["cancel_order", tr("orders.changeOptCancel", null, "Cancel order")],
      ["edit_address", tr("orders.changeOptAddress", null, "Update shipping address")]
    ].forEach(function (pair) {
      var opt = el("option", "", pair[1]);
      opt.value = pair[0];
      typeSelect.appendChild(opt);
    });
    typeField.appendChild(typeLabel);
    typeField.appendChild(typeSelect);
    form.appendChild(typeField);

    /* Policy note */
    var policyBox = el("div", "orders-claim-policy");
    policyBox.id = "ordersChangePolicyNote";
    policyBox.setAttribute("role", "note");
    policyBox.appendChild(
      el(
        "p",
        "",
        tr(
          "orders.changePolicyNote",
          null,
          "Submitting this request places a hold flag on your unshipped order and alerts our packing desk right away. A real person handles refunds, gift-card balance restoration, and label updates before anything leaves Landrum."
        )
      )
    );
    form.appendChild(policyBox);

    /* New attendee details (only for workshop transfer_seat) */
    var transferFieldset = el("fieldset", "orders-claim-fieldset orders-change-transfer-fields");
    transferFieldset.id = "ordersChangeTransferFields";
    transferFieldset.hidden = true;
    transferFieldset.appendChild(
      el("legend", "", tr("orders.changeTransferLegend", null, "New attendee details"))
    );

    function makeTextField(id, name, labelText, opts) {
      var wrap = el("div", "orders-claim-field");
      var lbl = el("label", "", labelText);
      lbl.setAttribute("for", id);
      var input = el("input", "");
      input.type = (opts && opts.type) || "text";
      input.id = id;
      input.name = name;
      if (opts && opts.autocomplete) input.setAttribute("autocomplete", opts.autocomplete);
      if (opts && opts.maxLength) input.maxLength = opts.maxLength;
      if (opts && opts.placeholder) input.placeholder = opts.placeholder;
      if (opts && opts.required) input.required = true;
      wrap.appendChild(lbl);
      wrap.appendChild(input);
      return { wrap: wrap, input: input };
    }

    var attendeeNameF = makeTextField(
      "ordersChangeAttendeeName",
      "attendee_name",
      tr("orders.changeAttendeeName", null, "New attendee name"),
      { autocomplete: "name", maxLength: 160, placeholder: "Jordan Avery", required: true }
    );
    var attendeeEmailF = makeTextField(
      "ordersChangeAttendeeEmail",
      "attendee_email",
      tr("orders.changeAttendeeEmail", null, "New attendee email"),
      {
        type: "email",
        autocomplete: "email",
        maxLength: 160,
        placeholder: "jordan@example.com",
        required: true
      }
    );
    transferFieldset.appendChild(attendeeNameF.wrap);
    transferFieldset.appendChild(attendeeEmailF.wrap);
    form.appendChild(transferFieldset);

    /* US shipping address fields (only for edit_address) */
    var addrFieldset = el("fieldset", "orders-claim-fieldset orders-change-address-fields");
    addrFieldset.id = "ordersChangeAddressFields";
    addrFieldset.hidden = true;
    addrFieldset.appendChild(
      el("legend", "", tr("orders.changeAddressLegend", null, "Replacement US shipping address"))
    );

    var nameF = makeTextField(
      "ordersChangeAddrName",
      "recipient_name",
      tr("orders.changeAddrName", null, "Recipient name (optional)"),
      { autocomplete: "name", maxLength: 160 }
    );
    var line1F = makeTextField(
      "ordersChangeAddrLine1",
      "line1",
      tr("orders.changeAddrLine1", null, "Street address (required)"),
      { autocomplete: "address-line1", maxLength: 160, required: true }
    );
    var line2F = makeTextField(
      "ordersChangeAddrLine2",
      "line2",
      tr("orders.changeAddrLine2", null, "Apt, suite, or unit (optional)"),
      { autocomplete: "address-line2", maxLength: 160 }
    );
    var cityF = makeTextField(
      "ordersChangeAddrCity",
      "city",
      tr("orders.changeAddrCity", null, "City (required)"),
      { autocomplete: "address-level2", maxLength: 100, required: true }
    );

    var stateWrap = el("div", "orders-claim-field");
    var stateLabel = el("label", "", tr("orders.changeAddrState", null, "State (required)"));
    stateLabel.setAttribute("for", "ordersChangeAddrState");
    var stateSelect = el("select", "");
    stateSelect.id = "ordersChangeAddrState";
    stateSelect.name = "state";
    stateSelect.setAttribute("autocomplete", "address-level1");
    stateSelect.required = true;
    var emptyStateOpt = el("option", "", tr("orders.changeAddrStateSelect", null, "Select state"));
    emptyStateOpt.value = "";
    stateSelect.appendChild(emptyStateOpt);
    US_STATES.forEach(function (pair) {
      var opt = el("option", "", pair[0] + " — " + pair[1]);
      opt.value = pair[0];
      stateSelect.appendChild(opt);
    });
    stateWrap.appendChild(stateLabel);
    stateWrap.appendChild(stateSelect);

    var zipF = makeTextField(
      "ordersChangeAddrZip",
      "postal_code",
      tr("orders.changeAddrZip", null, "ZIP code (required)"),
      { autocomplete: "postal-code", maxLength: 10, placeholder: "29356", required: true }
    );

    addrFieldset.appendChild(nameF.wrap);
    addrFieldset.appendChild(line1F.wrap);
    addrFieldset.appendChild(line2F.wrap);
    var rowGrid = el("div", "orders-change-address-grid");
    rowGrid.appendChild(cityF.wrap);
    rowGrid.appendChild(stateWrap);
    rowGrid.appendChild(zipF.wrap);
    addrFieldset.appendChild(rowGrid);
    form.appendChild(addrFieldset);

    /* Optional notes */
    var notesField = el("div", "orders-claim-field");
    var notesLabel = el("label", "", tr("orders.changeNotesLabel", null, "Notes (optional)"));
    notesLabel.setAttribute("for", "ordersChangeNotes");
    var notesInput = el("textarea", "");
    notesInput.id = "ordersChangeNotes";
    notesInput.name = "notes";
    notesInput.maxLength = 1000;
    notesInput.placeholder = tr(
      "orders.changeNotesPlaceholder",
      null,
      "Anything helpful for our packing desk (for example, wrong scent or missing apartment number)."
    );
    notesField.appendChild(notesLabel);
    notesField.appendChild(notesInput);
    var workshopHelper = el(
      "p",
      "orders-change-workshop-helper",
      tr(
        "orders.changeWorkshopHelper",
        null,
        "Our team will update the workshop roster and email your confirmation reference."
      )
    );
    workshopHelper.id = "ordersChangeWorkshopHelper";
    workshopHelper.hidden = true;
    notesField.appendChild(workshopHelper);
    form.appendChild(notesField);

    /* Quiet inline 24h workshop reminder notice */
    var workshopReminderNote = el("div", "orders-change-workshop-note");
    workshopReminderNote.id = "ordersChangeWorkshopReminderNote";
    workshopReminderNote.hidden = true;
    var svgNs = "http://www.w3.org/2000/svg";
    if (typeof document.createElementNS === "function") {
      var clockSvg = document.createElementNS(svgNs, "svg");
      clockSvg.setAttribute("class", "orders-change-workshop-note-icon");
      clockSvg.setAttribute("viewBox", "0 0 24 24");
      clockSvg.setAttribute("width", "18");
      clockSvg.setAttribute("height", "18");
      clockSvg.setAttribute("fill", "none");
      clockSvg.setAttribute("stroke", "currentColor");
      clockSvg.setAttribute("stroke-width", "1.8");
      clockSvg.setAttribute("stroke-linecap", "round");
      clockSvg.setAttribute("stroke-linejoin", "round");
      clockSvg.setAttribute("aria-hidden", "true");
      var circle = document.createElementNS(svgNs, "circle");
      circle.setAttribute("cx", "12");
      circle.setAttribute("cy", "12");
      circle.setAttribute("r", "9");
      var hands = document.createElementNS(svgNs, "polyline");
      hands.setAttribute("points", "12 7 12 12 15.5 14");
      clockSvg.appendChild(circle);
      clockSvg.appendChild(hands);
      workshopReminderNote.appendChild(clockSvg);
    }
    workshopReminderNote.appendChild(
      el(
        "p",
        "",
        tr(
          "orders.changeWorkshopReminderNote",
          null,
          "A 24-hour reminder email with venue directions is scheduled automatically."
        )
      )
    );
    form.appendChild(workshopReminderNote);

    /* Inline error */
    var errorBox = el("div", "field-error", "");
    errorBox.id = "ordersChangeError";
    errorBox.setAttribute("role", "alert");
    errorBox.hidden = true;
    form.appendChild(errorBox);

    /* Actions */
    var formActions = el("div", "orders-claim-actions");
    var submitBtn = el(
      "button",
      "btn btn-primary",
      tr("orders.changeSubmit", null, "Submit request")
    );
    submitBtn.type = "submit";
    submitBtn.id = "ordersChangeSubmitBtn";
    var cancelBtn = el("button", "btn btn-outline", tr("orders.claimCancel", null, "Cancel"));
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", function () {
      closeChangeRequestDrawer();
    });
    formActions.appendChild(submitBtn);
    formActions.appendChild(cancelBtn);
    form.appendChild(formActions);
    body.appendChild(form);

    /* Success confirmation panel */
    var successBox = el("div", "orders-claim-success");
    successBox.id = "ordersChangeSuccess";
    successBox.setAttribute("role", "status");
    successBox.hidden = true;
    body.appendChild(successBox);

    dlg.appendChild(body);
    document.body.appendChild(dlg);

    dlg.addEventListener("cancel", function () {
      restoreChangeDrawerFocus();
    });

    var addressInputs = {
      line1: line1F.input,
      city: cityF.input,
      state: stateSelect,
      postal_code: zipF.input
    };
    var transferInputs = {
      attendee_name: attendeeNameF.input,
      attendee_email: attendeeEmailF.input
    };

    [line1F.input, cityF.input, zipF.input, attendeeNameF.input, attendeeEmailF.input].forEach(
      function (inp) {
        inp.addEventListener("input", function () {
          clearChangeFieldInvalid(inp);
        });
      }
    );
    stateSelect.addEventListener("change", function () {
      clearChangeFieldInvalid(stateSelect);
    });

    function syncAddressVisibility() {
      addrFieldset.hidden = typeSelect.value !== "edit_address";
      transferFieldset.hidden = typeSelect.value !== "transfer_seat";
      clearClaimError(errorBox);
      clearAllChangeAddressInvalid();
    }

    typeSelect.addEventListener("change", syncAddressVisibility);

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!activeChangeState) return;
      clearClaimError(errorBox);
      clearAllChangeAddressInvalid();

      var order = activeChangeState.order;
      var requestType = typeSelect.value;

      if (!claimSessionToken) {
        showClaimError(
          errorBox,
          tr(
            "orders.changeNoSession",
            null,
            "Your order session has expired. Request a fresh link on this page or email orders@yallternativeliving.com."
          )
        );
        return;
      }

      var payload = {
        session_id: String(order.sessionId || ""),
        request_type: requestType,
        notes: String(notesInput.value || "").trim()
      };

      if (requestType === "edit_address") {
        var addr = {
          name: String(nameF.input.value || "").trim(),
          line1: String(line1F.input.value || "").trim(),
          line2: String(line2F.input.value || "").trim(),
          city: String(cityF.input.value || "").trim(),
          state: String(stateSelect.value || "").trim(),
          postal_code: String(zipF.input.value || "").trim()
        };
        var addrErr = validateUsShippingAddressDetailed(addr);
        if (addrErr) {
          var invalidInput = addressInputs[addrErr.field];
          showClaimError(errorBox, addrErr.message, { invalidTargets: invalidInput });
          return;
        }
        payload.shipping_address = addr;
      } else if (requestType === "transfer_seat") {
        var transfer = {
          attendee_name: String(attendeeNameF.input.value || "").trim(),
          attendee_email: String(attendeeEmailF.input.value || "").trim()
        };
        var transferErr = validateTransferAttendeeDetailed(transfer);
        if (transferErr) {
          var invalidTransferInput = transferInputs[transferErr.field];
          showClaimError(errorBox, transferErr.message, {
            invalidTargets: invalidTransferInput
          });
          return;
        }
        payload.attendee_name = transfer.attendee_name;
        payload.attendee_email = transfer.attendee_email;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = tr("orders.changeSubmitting", null, "Submitting request…");

      submitChangeRequest(payload).then(
        function (res) {
          submitBtn.disabled = false;
          submitBtn.textContent = tr("orders.changeSubmit", null, "Submit request");
          if (res.status === 201 && res.data && res.data.ok && res.data.reference) {
            var newReq = res.data.changeRequest || {
              id: res.data.reference,
              sessionId: order.sessionId,
              requestType: requestType,
              status: "pending"
            };
            if (!Array.isArray(order.changeRequests)) order.changeRequests = [];
            order.changeRequests.unshift(newReq);
            paintClaimBadges(activeChangeState.badgesWrap, order.claims, order.changeRequests);
            refreshGiftCardDeliveriesInCard(activeChangeState.card, order);
            markChangeBtnActiveHold(
              activeChangeState.triggerBtn,
              res.data.reference,
              shortOrderRef(order.sessionId)
            );
            renderChangeSuccess(
              successBox,
              form,
              res.data.reference,
              requestType,
              Boolean(res.data.emailed)
            );
            return;
          }
          if (res.status === 409 && res.data && res.data.reference) {
            if (!Array.isArray(order.changeRequests)) order.changeRequests = [];
            var existingRef = String(res.data.reference);
            var alreadyListed = order.changeRequests.some(function (r) {
              return r && String(r.id) === existingRef;
            });
            if (!alreadyListed) {
              order.changeRequests.unshift({
                id: existingRef,
                sessionId: order.sessionId,
                requestType: requestType,
                status: "pending"
              });
            }
            paintClaimBadges(activeChangeState.badgesWrap, order.claims, order.changeRequests);
            refreshGiftCardDeliveriesInCard(activeChangeState.card, order);
            markChangeBtnActiveHold(
              activeChangeState.triggerBtn,
              existingRef,
              shortOrderRef(order.sessionId)
            );
          }
          var msg =
            (res.data && res.data.error) ||
            tr(
              "orders.changeFailed",
              null,
              "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
            );
          showClaimError(errorBox, String(msg));
        },
        function () {
          submitBtn.disabled = false;
          submitBtn.textContent = tr("orders.changeSubmit", null, "Submit request");
          showClaimError(
            errorBox,
            tr(
              "orders.changeFailed",
              null,
              "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
            )
          );
        }
      );
    });

    changeDialog = dlg;
    return dlg;
  }

  function renderChangeSuccess(successBox, form, reference, requestType, emailed) {
    form.hidden = true;
    while (successBox.firstChild) successBox.removeChild(successBox.firstChild);
    var savedHeadline =
      requestType === "cancel_order"
        ? tr("orders.changeSavedCancel", null, "Your cancellation request is on file.")
        : requestType === "transfer_seat"
          ? tr("orders.changeSavedTransfer", null, "Your seat transfer request is on file.")
          : tr("orders.changeSavedAddress", null, "Your address update request is on file.");
    successBox.appendChild(el("p", "", savedHeadline));
    successBox.appendChild(el("p", "orders-claim-success-ref", String(reference)));
    var savedDetail =
      requestType === "transfer_seat"
        ? emailed
          ? tr(
              "orders.changeSavedTransferEmailed",
              null,
              "Our team will update the workshop roster and we emailed this reference to the address on your order."
            )
          : tr(
              "orders.changeSavedTransferNoEmail",
              null,
              "Our team will update the workshop roster. Keep this reference handy while we confirm your transfer."
            )
        : emailed
          ? tr(
              "orders.changeSavedEmailed",
              null,
              "We've placed a hold flag on your order and emailed this reference to the address on your order."
            )
          : tr(
              "orders.changeSavedNoEmail",
              null,
              "We've placed a hold flag on your order. Keep this reference handy while our packing desk reviews it."
            );
    successBox.appendChild(el("p", "muted", savedDetail));
    var actions = el("div", "orders-claim-actions");
    var doneBtn = el("button", "btn btn-primary", tr("orders.claimDone", null, "Done"));
    doneBtn.type = "button";
    doneBtn.addEventListener("click", function () {
      closeChangeRequestDrawer();
    });
    actions.appendChild(doneBtn);
    successBox.appendChild(actions);
    successBox.hidden = false;
    successBox.setAttribute("tabindex", "-1");
    if (typeof successBox.focus === "function") successBox.focus();
  }

  function openChangeRequestDrawer(order, badgesWrap, triggerBtn, card) {
    var dlg = ensureChangeDialog();
    activeChangeState = {
      order: order,
      badgesWrap: badgesWrap,
      triggerBtn: triggerBtn,
      card:
        card ||
        (triggerBtn && triggerBtn.closest
          ? triggerBtn.closest(".orders-card, .order-status-result")
          : null)
    };

    var ref = shortOrderRef(order.sessionId);
    var when = placedOn(order.placedAt);
    var subtitle = document.getElementById("ordersChangeSubtitle");
    if (subtitle) {
      var changeOrderPart = ref ? tr("orders.orderNumber", { ref: ref }, "Order #" + ref) : "Order";
      var changeDatePart = when
        ? " · " + tr("orders.placedOn", { date: when }, "Placed " + when)
        : "";
      subtitle.textContent = changeOrderPart + changeDatePart;
    }

    var titleEl = document.getElementById("ordersChangeTitle");
    var form = document.getElementById("ordersChangeForm");
    var successBox = document.getElementById("ordersChangeSuccess");
    var typeField = document.getElementById("ordersChangeTypeField");
    var typeLabelEl = document.getElementById("ordersChangeTypeLabel");
    var typeSelect = document.getElementById("ordersChangeType");
    var policyBox = document.getElementById("ordersChangePolicyNote");
    var transferFieldset = document.getElementById("ordersChangeTransferFields");
    var attendeeNameInput = document.getElementById("ordersChangeAttendeeName");
    var attendeeEmailInput = document.getElementById("ordersChangeAttendeeEmail");
    var addrFieldset = document.getElementById("ordersChangeAddressFields");
    var nameInput = document.getElementById("ordersChangeAddrName");
    var line1Input = document.getElementById("ordersChangeAddrLine1");
    var line2Input = document.getElementById("ordersChangeAddrLine2");
    var cityInput = document.getElementById("ordersChangeAddrCity");
    var stateSelect = document.getElementById("ordersChangeAddrState");
    var zipInput = document.getElementById("ordersChangeAddrZip");
    var notesInput = document.getElementById("ordersChangeNotes");
    var workshopHelper = document.getElementById("ordersChangeWorkshopHelper");
    var workshopReminderNote = document.getElementById("ordersChangeWorkshopReminderNote");
    var errorBox = document.getElementById("ordersChangeError");

    var changeMeta = getChangeActionMeta(order, ref);
    var isWorkshop = !!changeMeta.isWorkshop;
    var hasTransfer = !!changeMeta.hasTransfer;
    var transferOnly = !!changeMeta.transferOnly;
    var cancelOnly = !!changeMeta.cancelOnly;
    var editAddressOnly = !!changeMeta.editAddressOnly;
    if (titleEl) titleEl.textContent = changeMeta.dialogTitle;
    if (typeLabelEl) {
      typeLabelEl.textContent = isWorkshop
        ? tr("orders.changeTypeLabelWorkshop", null, "What would you like to do?")
        : tr("orders.changeTypeLabel", null, "What do you need before your order ships?");
    }
    if (typeField) typeField.hidden = cancelOnly || editAddressOnly || transferOnly;

    form.hidden = false;
    successBox.hidden = true;
    var transferOpt = typeSelect.querySelector('option[value="transfer_seat"]');
    var cancelOpt = typeSelect.querySelector('option[value="cancel_order"]');
    var editAddrOpt = typeSelect.querySelector('option[value="edit_address"]');
    var allowCancel = changeMeta.actions.indexOf("cancel_order") !== -1;
    var allowEditAddr = changeMeta.actions.indexOf("edit_address") !== -1;
    if (transferOpt) {
      transferOpt.hidden = !hasTransfer;
      transferOpt.disabled = !hasTransfer;
    }
    if (cancelOpt) {
      cancelOpt.hidden = !allowCancel;
      cancelOpt.disabled = !allowCancel;
    }
    if (editAddrOpt) {
      editAddrOpt.hidden = !allowEditAddr;
      editAddrOpt.disabled = !allowEditAddr;
    }
    if (policyBox) policyBox.hidden = isWorkshop;
    if (workshopHelper) workshopHelper.hidden = !isWorkshop;
    if (workshopReminderNote) workshopReminderNote.hidden = !isWorkshop;

    typeSelect.value = hasTransfer
      ? "transfer_seat"
      : editAddressOnly
        ? "edit_address"
        : "cancel_order";
    if (transferFieldset) transferFieldset.hidden = !hasTransfer;
    addrFieldset.hidden = !editAddressOnly;
    if (attendeeNameInput) attendeeNameInput.value = "";
    if (attendeeEmailInput) attendeeEmailInput.value = "";
    nameInput.value = "";
    line1Input.value = "";
    line2Input.value = "";
    cityInput.value = "";
    stateSelect.value = "";
    zipInput.value = "";
    notesInput.value = "";
    notesInput.placeholder = isWorkshop
      ? ""
      : tr(
          "orders.changeNotesPlaceholder",
          null,
          "Anything helpful for our packing desk (for example, wrong scent or missing apartment number)."
        );
    clearClaimError(errorBox);
    clearAllChangeAddressInvalid();

    if (typeof dlg.showModal === "function") {
      dlg.showModal();
    } else {
      dlg.setAttribute("open", "");
    }
    if (transferOnly && attendeeNameInput) {
      attendeeNameInput.focus();
    } else if (cancelOnly) {
      notesInput.focus();
    } else if (editAddressOnly) {
      nameInput.focus();
    } else {
      typeSelect.focus();
    }
  }

  function restoreChangeDrawerFocus() {
    if (!activeChangeState) return;
    var trigger = activeChangeState.triggerBtn;
    if (trigger && !trigger.disabled && typeof trigger.focus === "function") {
      trigger.focus();
      return;
    }
    var fallback = activeChangeState.badgesWrap;
    if (!fallback || fallback.hidden) {
      fallback =
        activeChangeState.card ||
        (trigger && trigger.closest ? trigger.closest(".orders-card, .order-status-result") : null);
    }
    if (fallback && typeof fallback.focus === "function") {
      if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
      fallback.focus();
    }
  }

  function closeChangeRequestDrawer() {
    if (!changeDialog) return;
    if (typeof changeDialog.close === "function" && changeDialog.open) {
      changeDialog.close();
    } else {
      changeDialog.removeAttribute("open");
    }
    restoreChangeDrawerFocus();
  }

  /**
   * Renders an informational or error notice inside the specified container.
   *
   * @param {!HTMLElement} container Destination DOM element.
   * @param {string} text Message text to display.
   * @param {boolean} withMail Whether to append a customer support email link.
   * @return {void}
   */
  function renderNotice(container, text, withMail) {
    while (container.firstChild) container.removeChild(container.firstChild);
    var p = el("p", "orders-notice", text);
    if (withMail) {
      p.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUs", null, "Email us"));
      a.setAttribute("href", mailtoHref());
      p.appendChild(a);
      p.appendChild(
        document.createTextNode(tr("orders.emailUsTail", null, " and we'll look it up by hand."))
      );
    }
    container.appendChild(p);
  }

  /* ---------------------------------------------------------- the network */

  /**
   * Sends an HTTP fetch request and parses JSON response data safely.
   *
   * @param {string} url Destination endpoint URL.
   * @param {?Object=} options Fetch request init options.
   * @return {!Promise<{status: number, data: ?Object}>} Promise resolving to status and parsed data.
   */
  function request(url, options) {
    var helper =
      (typeof window !== "undefined" && window.YL_FETCH_JSON) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js").YL_FETCH_JSON
        : null);
    if (helper && typeof helper.fetchWithTimeoutJson === "function") {
      return helper.fetchWithTimeoutJson(url, options).then(function (result) {
        return {
          status: result.status,
          data: result.isJson ? result.data : null
        };
      });
    }
    var doFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
    if (!doFetch) return Promise.reject(new Error("fetch unavailable"));
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
    }, 15000);
    var opts = Object.assign({}, options);
    if (controller) opts.signal = controller.signal;
    return doFetch(url, opts)
      .then(function (res) {
        var status = res && typeof res.status === "number" ? res.status : 0;
        if (!res || typeof res.json !== "function") {
          clearTimeout(timer);
          return { status: status, data: null };
        }
        return res.json().then(
          function (data) {
            clearTimeout(timer);
            return { status: status, data: data };
          },
          function () {
            clearTimeout(timer);
            return { status: status, data: null };
          }
        );
      })
      .catch(function (err) {
        clearTimeout(timer);
        throw err;
      });
  }

  /**
   * Requests an order lookup magic link email for the given address.
   *
   * @param {string} email Customer email address to send magic link to.
   * @param {string=} turnstileToken Optional Cloudflare Turnstile response token.
   * @return {!Promise<{status: number, data: ?Object}>} Network response promise.
   */
  function requestLink(email, turnstileToken) {
    var payload = { email: email };
    if (typeof turnstileToken === "string" && turnstileToken.trim()) {
      payload["cf-turnstile-response"] = turnstileToken.trim();
    }
    return request(LINK_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Fetches order history records associated with either a one-time magic-link
   * token (query parameter) or a tab-scoped read-only session token (Bearer header).
   *
   * @param {string} token One-time magic-link token or read-only session token.
   * @param {boolean=} asSession True to send as Authorization Bearer header.
   * @return {!Promise<{status: number, data: ?Object}>} Network response promise.
   */
  function loadOrders(token, asSession) {
    if (asSession) {
      return request(LIST_ENDPOINT, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: "Bearer " + token },
        cache: "no-store"
      });
    }
    return request(LIST_ENDPOINT + "?token=" + encodeURIComponent(token), {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
  }

  function getGiftReceiptTokenFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      return String(params.get("gift_receipt") || "").trim();
    } catch (e) {
      void e;
      return "";
    }
  }

  function loadGiftReceipt(token) {
    return request(GIFT_RECEIPT_ENDPOINT + "?token=" + encodeURIComponent(token), {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
  }

  function submitGiftClaimRequest(formData, giftToken) {
    return request(CLAIMS_ENDPOINT, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + giftToken
      },
      cache: "no-store",
      body: formData
    });
  }

  function renderGiftReceiptView(container, order, giftToken, shareUrl) {
    while (container.firstChild) container.removeChild(container.firstChild);
    var ref = order.orderNumber || shortOrderRef(order.sessionId);
    var when = placedOn(order.placedAt);
    var statusText = statusWords(order.status, order.delivery);

    var layout = el("div", "gift-receipt-layout");

    /* Left column: price-free gift receipt card */
    var receiptCard = el("section", "orders-card gift-receipt-card");
    receiptCard.setAttribute("aria-labelledby", "giftReceiptHeading");

    var head = el("div", "orders-card-head");
    var heading = el("h2", "orders-card-title", when ? "Placed " + when : "Gift Order");
    heading.id = "giftReceiptHeading";
    head.appendChild(heading);

    var statusPill = el("span", "orders-status");
    statusPill.appendChild(el("span", "gift-status-dot", ""));
    statusPill.appendChild(document.createTextNode(statusText + " · Gift Order"));
    head.appendChild(statusPill);
    receiptCard.appendChild(head);

    receiptCard.appendChild(
      el("p", "orders-card-ref", (ref ? "Order #" + ref + " · " : "") + "Prices hidden")
    );

    var trackUrl = safeLinkUrl(order.trackingUrl);
    if (trackUrl || order.status === "shipped" || order.status === "delivered") {
      var trackStrip = el("div", "gift-receipt-track-strip");
      trackStrip.appendChild(el("span", "", statusText));
      if (trackUrl) {
        var trackA = el("a", "", "Track shipment ↗");
        trackA.setAttribute("href", trackUrl);
        trackA.setAttribute("target", "_blank");
        trackA.setAttribute("rel", "noopener noreferrer");
        trackStrip.appendChild(trackA);
      }
      receiptCard.appendChild(trackStrip);
    }

    var badgesWrap = el("div", "orders-claim-badges");
    badgesWrap.hidden = true;
    receiptCard.appendChild(badgesWrap);
    paintClaimBadges(badgesWrap, order.claims, []);

    receiptCard.appendChild(el("h3", "gift-receipt-section-label", "What's in it"));
    var items = Array.isArray(order.items) ? order.items : [];
    if (items.length) {
      var list = el("ul", "orders-items gift-receipt-items");
      for (var i = 0; i < items.length; i++) {
        var line = items[i] || {};
        var qty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
        var itemName = String(line.name == null ? "Item" : line.name);
        if (line.variant && itemName.indexOf(line.variant) === -1) {
          itemName += " (" + line.variant + ")";
        }
        var li = el("li", "orders-item");
        li.appendChild(el("span", "orders-item-name", itemName));
        li.appendChild(el("span", "orders-item-qty", "× " + qty));
        list.appendChild(li);
      }
      receiptCard.appendChild(list);
    } else {
      receiptCard.appendChild(
        el(
          "p",
          "muted",
          "Item details are unavailable. Email orders@yallternativeliving.com for help."
        )
      );
    }

    var actions = el("div", "orders-actions no-print");
    var printBtn = el(
      "button",
      "btn btn-outline btn-sm orders-print-gift-btn",
      "Print Gift Receipt"
    );
    printBtn.type = "button";
    printBtn.addEventListener("click", function () {
      printOrderCard(receiptCard, { hidePrices: true });
    });
    actions.appendChild(printBtn);

    var copyLinkBtn = el(
      "button",
      "btn btn-outline btn-sm orders-copy-gift-btn",
      "Copy Gift Receipt Link"
    );
    copyLinkBtn.type = "button";
    copyLinkBtn.addEventListener("click", function () {
      copyGiftReceiptLink(shareUrl || window.location.href, copyLinkBtn);
    });
    actions.appendChild(copyLinkBtn);

    var orderStatusNorm = String(order.status || "").toLowerCase();
    var claimClosedForStatus =
      orderStatusNorm === "refunded" ||
      orderStatusNorm === "disputed" ||
      orderStatusNorm === "disputed_lost" ||
      orderStatusNorm === "cancelled" ||
      orderStatusNorm === "canceled";

    if (!claimClosedForStatus) {
      var jumpBtn = el(
        "button",
        "btn btn-outline btn-sm orders-claim-btn",
        "Request exchange or report damage"
      );
      jumpBtn.type = "button";
      jumpBtn.addEventListener("click", function () {
        var typeEl = document.getElementById("giftClaimType");
        if (typeEl && typeof typeEl.focus === "function") typeEl.focus();
        var panel = document.getElementById("giftClaimPanel");
        if (panel && typeof panel.scrollIntoView === "function") {
          panel.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      actions.appendChild(jumpBtn);
    }
    receiptCard.appendChild(actions);
    layout.appendChild(receiptCard);

    /* Right column: recipient exchange & damage claim panel */
    var claimPanel = el("section", "orders-card gift-receipt-claim-panel no-print");
    claimPanel.id = "giftClaimPanel";
    claimPanel.setAttribute("aria-labelledby", "giftClaimHeading");

    var claimHeading = el("h2", "gift-claim-heading", "Need an exchange or replacement?");
    claimHeading.id = "giftClaimHeading";
    claimPanel.appendChild(claimHeading);

    if (claimClosedForStatus) {
      claimPanel.appendChild(
        el(
          "p",
          "gift-claim-subtitle",
          "Online exchanges and damage claims are closed because this order is marked " +
            statusText.toLowerCase() +
            ". Please email orders@yallternativeliving.com with your order number if you need help."
        )
      );
      layout.appendChild(claimPanel);
      container.appendChild(layout);
      return;
    }

    claimPanel.appendChild(
      el(
        "p",
        "gift-claim-subtitle",
        "Your gift giver will not be notified, and prices stay hidden."
      )
    );

    var form = el("form", "gift-claim-form");
    form.id = "giftClaimForm";
    form.setAttribute("novalidate", "");

    /* What happened? */
    var typeField = el("div", "orders-claim-field");
    var typeLabel = el("label", "", "What happened?");
    typeLabel.setAttribute("for", "giftClaimType");
    var typeSelect = el("select", "");
    typeSelect.id = "giftClaimType";
    typeSelect.name = "claim_type";
    [
      ["exchange", "Exchange request"],
      ["damaged", "Item arrived damaged"],
      ["wrong_item", "Wrong item received"]
    ].forEach(function (pair) {
      var opt = el("option", "", pair[1]);
      opt.value = pair[0];
      typeSelect.appendChild(opt);
    });
    typeField.appendChild(typeLabel);
    typeField.appendChild(typeSelect);
    form.appendChild(typeField);

    /* Preferred resolution (exchange or replacement ONLY — never refund) */
    var resFieldset = el("fieldset", "gift-resolution-fieldset");
    resFieldset.appendChild(el("legend", "", "Preferred resolution"));
    var resGrid = el("div", "gift-resolution-grid");
    [
      ["exchange", "Exchange for another scent/size", true],
      ["replacement", "Send a replacement", false]
    ].forEach(function (opt) {
      var cardLbl = el("label", "gift-resolution-card");
      var radio = el("input", "");
      radio.type = "radio";
      radio.name = "resolution";
      radio.value = opt[0];
      radio.checked = opt[2];
      cardLbl.appendChild(radio);
      cardLbl.appendChild(el("span", "", opt[1]));
      resGrid.appendChild(cardLbl);
    });
    resFieldset.appendChild(resGrid);
    form.appendChild(resFieldset);

    /* Select items */
    var itemsFieldset = el("fieldset", "orders-claim-fieldset");
    itemsFieldset.appendChild(el("legend", "", "Select items"));
    var itemsBox = el("div", "");
    itemsBox.id = "giftClaimItems";
    for (var j = 0; j < items.length; j++) {
      var it = items[j] || {};
      var maxQ = Number(it.quantity) > 0 ? Math.round(Number(it.quantity)) : 1;
      var row = el("div", "orders-claim-item-row");
      row.setAttribute("data-item-index", String(j));
      row.setAttribute("data-product-id", String(it.productId || ""));
      row.setAttribute("data-variant", String(it.variant || ""));
      row.setAttribute("data-item-name", String(it.name || "Item"));

      var cbLbl = el("label", "orders-claim-item-check");
      var cb = el("input", "");
      cb.type = "checkbox";
      cb.name = "items";
      cb.checked = j === 0;
      cbLbl.appendChild(cb);
      cbLbl.appendChild(el("span", "", String(it.name || "Item")));
      row.appendChild(cbLbl);

      var qtyLbl = el("label", "orders-claim-item-qty");
      qtyLbl.appendChild(document.createTextNode("Qty:"));
      var qSel = el("select", "");
      qSel.name = "qty_" + j;
      qSel.setAttribute("aria-label", "Quantity for " + String(it.name || "Item"));
      for (var q = 1; q <= maxQ; q++) {
        var qOpt = el("option", "", String(q));
        qOpt.value = String(q);
        qSel.appendChild(qOpt);
      }
      qSel.value = String(maxQ);
      qtyLbl.appendChild(qSel);
      row.appendChild(qtyLbl);
      itemsBox.appendChild(row);
    }
    itemsFieldset.appendChild(itemsBox);
    form.appendChild(itemsFieldset);

    /* Photo upload (required for damaged/wrong_item, optional for exchange) */
    var photoField = el("div", "orders-claim-field");
    var photoLabel = el("label", "", "Photos (optional, up to 3)");
    photoLabel.setAttribute("for", "giftClaimPhotos");
    var photoInput = el("input", "");
    photoInput.id = "giftClaimPhotos";
    photoInput.name = "photos";
    photoInput.type = "file";
    photoInput.accept = "image/jpeg,image/png,image/webp";
    photoInput.multiple = true;
    var photoHint = el(
      "p",
      "orders-claim-hint",
      "JPEG, PNG, or WebP. Required for damaged or wrong-item claims (up to 3 photos)."
    );
    var photoList = el("ul", "orders-claim-photo-list");
    photoList.hidden = true;
    photoField.appendChild(photoLabel);
    photoField.appendChild(photoInput);
    photoField.appendChild(photoHint);
    photoField.appendChild(photoList);
    form.appendChild(photoField);

    /* Notes */
    var notesField = el("div", "orders-claim-field");
    var notesLabel = el("label", "", "Details (optional)");
    notesLabel.setAttribute("for", "giftClaimNotes");
    var notesInput = el("textarea", "");
    notesInput.id = "giftClaimNotes";
    notesInput.name = "notes";
    notesInput.maxLength = 2000;
    notesInput.placeholder = "Tell us which scent/size you'd like or what arrived damaged.";
    notesField.appendChild(notesLabel);
    notesField.appendChild(notesInput);
    form.appendChild(notesField);

    /* Recipient email */
    var emailField = el("div", "orders-claim-field");
    var emailLabel = el("label", "", "Your email for updates");
    emailLabel.setAttribute("for", "giftRecipientEmail");
    var emailInput = el("input", "");
    emailInput.id = "giftRecipientEmail";
    emailInput.name = "recipient_email";
    emailInput.type = "email";
    emailInput.autocomplete = "email";
    emailInput.required = true;
    emailInput.placeholder = "recipient@example.com";
    emailField.appendChild(emailLabel);
    emailField.appendChild(emailInput);
    form.appendChild(emailField);

    var errorBox = el("div", "field-error", "");
    errorBox.id = "giftClaimError";
    errorBox.setAttribute("role", "alert");
    errorBox.hidden = true;
    form.appendChild(errorBox);

    var submitBtn = el("button", "btn btn-primary gift-claim-submit-btn", "Submit gift request");
    submitBtn.type = "submit";
    submitBtn.id = "giftClaimSubmitBtn";
    form.appendChild(submitBtn);

    var confirmBox = el("div", "gift-claim-confirmation");
    confirmBox.id = "giftClaimConfirmation";
    confirmBox.setAttribute("role", "status");
    confirmBox.hidden = true;

    var giftFilesState = { files: [] };
    var claimSubmitted = false;

    typeSelect.addEventListener("change", function () {
      updatePhotoLabel(photoLabel, typeSelect.value);
      var targetRes = typeSelect.value === "exchange" ? "exchange" : "replacement";
      var radioMatch = form.querySelector('input[name="resolution"][value="' + targetRes + '"]');
      if (radioMatch) radioMatch.checked = true;
      clearClaimError(errorBox);
    });

    photoInput.addEventListener("change", function () {
      clearClaimError(errorBox, photoInput);
      var incoming = photoInput.files ? Array.from(photoInput.files) : [];
      var combined = giftFilesState.files.concat(incoming);
      var checkErr = validateClaimPhotos(combined, "exchange");
      if (checkErr) {
        showClaimError(errorBox, checkErr, { invalidTargets: photoInput });
        photoInput.value = "";
        return;
      }
      giftFilesState.files = combined;
      photoInput.value = "";
      renderSelectedPhotos(photoList, giftFilesState);
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (claimSubmitted || submitBtn.disabled) return;
      clearClaimError(errorBox);
      clearClaimFieldErrors(itemsBox, photoInput);
      clearFieldErrorState(emailInput, "giftClaimError");

      var claimType = typeSelect.value;
      var checkedRes = form.querySelector('input[name="resolution"]:checked');
      var resolution = checkedRes ? checkedRes.value : "exchange";
      var selectedItems = collectSelectedClaimItems(itemsBox);
      if (!selectedItems.length) {
        showClaimError(errorBox, "Please select at least one item from this order.", {
          invalidTargets: itemsBox.querySelectorAll('input[type="checkbox"]')
        });
        return;
      }

      var photoErr = validateClaimPhotos(giftFilesState.files, claimType);
      if (photoErr) {
        showClaimError(errorBox, photoErr, { invalidTargets: photoInput });
        return;
      }

      var recipientEmail = String(emailInput.value || "").trim();
      if (
        !recipientEmail ||
        recipientEmail.indexOf("@") === -1 ||
        !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(recipientEmail)
      ) {
        showClaimError(
          errorBox,
          "Please enter a valid email address so we can send your claim updates.",
          { invalidTargets: emailInput }
        );
        return;
      }

      var fd = new FormData();
      fd.append("gift_receipt_token", giftToken);
      fd.append("claim_type", claimType);
      fd.append("resolution", resolution);
      fd.append("items", JSON.stringify(selectedItems));
      fd.append("notes", String(notesInput.value || "").trim());
      fd.append("recipient_email", recipientEmail);
      for (var fIdx = 0; fIdx < giftFilesState.files.length; fIdx++) {
        fd.append("photos", giftFilesState.files[fIdx]);
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Submitting request…";

      submitGiftClaimRequest(fd, giftToken).then(
        function (res) {
          if (res.status === 200 && res.data && res.data.ok && res.data.reference) {
            claimSubmitted = true;
            submitBtn.disabled = true;
            submitBtn.textContent = "Submit gift request";
            var newClaim = res.data.claim || {
              id: res.data.reference,
              claimType: claimType,
              resolution: resolution,
              items: selectedItems,
              photoCount: giftFilesState.files.length,
              status: "submitted"
            };
            if (!Array.isArray(order.claims)) order.claims = [];
            order.claims.unshift(newClaim);
            paintClaimBadges(badgesWrap, order.claims, []);
            giftFilesState.files = [];
            renderSelectedPhotos(photoList, giftFilesState);
            if (typeof form.reset === "function") form.reset();
            form.hidden = true;
            var emailed = Boolean(res.data.emailed);
            while (confirmBox.firstChild) confirmBox.removeChild(confirmBox.firstChild);
            confirmBox.appendChild(
              el(
                "p",
                "",
                "Request received" +
                  (ref ? " for Order #" + ref : "") +
                  " (" +
                  res.data.reference +
                  ")"
              )
            );
            confirmBox.appendChild(
              el(
                "p",
                "muted",
                emailed
                  ? "We've sent a private confirmation to your email. Your gift giver will not be notified."
                  : "Keep this reference handy. A real person will review your request and follow up within 1–2 business days. Your gift giver will not be notified."
              )
            );
            confirmBox.hidden = false;
            confirmBox.setAttribute("tabindex", "-1");
            if (typeof confirmBox.focus === "function") confirmBox.focus();
            return;
          }
          submitBtn.disabled = false;
          submitBtn.textContent = "Submit gift request";
          showClaimError(
            errorBox,
            String(
              (res.data && res.data.error) ||
                "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
            )
          );
        },
        function () {
          submitBtn.disabled = false;
          submitBtn.textContent = "Submit gift request";
          showClaimError(
            errorBox,
            "We couldn't submit your request right now. Please try again or email orders@yallternativeliving.com."
          );
        }
      );
    });

    claimPanel.appendChild(form);
    claimPanel.appendChild(confirmBox);
    layout.appendChild(claimPanel);
    container.appendChild(layout);
  }

  /**
   * Extracts the one-time token from query parameters and removes it from the browser URL.
   *
   * Scrubs the token before the page settles so it lands in no screenshot, no shared link,
   * and no history entry.
   *
   * @return {string} Extracted token string, or empty string if absent.
   */
  function takeTokenFromUrl() {
    var token = "";
    try {
      var params = new URLSearchParams(window.location.search);
      token = params.get("token") || "";
      if (token && window.history && typeof window.history.replaceState === "function") {
        params.delete("token");
        var remaining = params.toString();
        var nextUrl =
          window.location.pathname +
          (remaining ? "?" + remaining : "") +
          (window.location.hash || "");
        window.history.replaceState(null, "", nextUrl);
      }
    } catch (e) {
      void e;
    }
    return token;
  }

  /* ---------------------------------------------------------- the page */

  /**
   * Initializes the orders page forms, event listeners, and token loading flow.
   *
   * @return {void}
   */
  function init() {
    var form = document.getElementById("ordersRequestForm");
    var emailInput = document.getElementById("ordersEmailInput");
    var submitBtn = document.getElementById("ordersRequestBtn");
    var errorEl = document.getElementById("ordersRequestError");
    var confirmEl = document.getElementById("ordersRequestConfirm");
    var card = document.getElementById("ordersRequestCard");
    var resultSection = document.getElementById("ordersResultSection");
    var listEl = document.getElementById("ordersList");
    if (!form || !listEl) return;

    /**
     * Unhides the result section containing orders and notices.
     *
     * @return {void}
     */
    function showList() {
      if (resultSection) resultSection.hidden = false;
    }

    if (!siteFlagEnabled("enableOrderHistory")) {
      if (card) card.hidden = true;
      showList();
      renderNotice(
        listEl,
        tr("orders.off", null, "Order history is switched off right now."),
        true
      );
      return;
    }

    /* Shipped disabled: with JavaScript off the form would GET itself and put
       the shopper's email in the URL. */
    if (submitBtn) submitBtn.disabled = false;

    /* The message alone was not tied to the field: no aria-invalid, no
       aria-describedby, so a screen reader heard the alert once and then
       found an ordinary email box. `aboutField` is false for a failure that
       is not the address's fault (the Worker is down, too many requests). */
    function showRequestError(text, aboutField) {
      if (errorEl) {
        errorEl.textContent = text;
        errorEl.hidden = false;
      }
      if (emailInput && aboutField) {
        emailInput.setAttribute("aria-invalid", "true");
        emailInput.setAttribute("aria-describedby", "ordersRequestError ordersEmailHint");
      }
    }
    /* The button was disabled while it sent, which dropped keyboard focus to
       <body>: leave it on the answer. */
    function focusError() {
      if (!errorEl || typeof errorEl.focus !== "function") return;
      errorEl.setAttribute("tabindex", "-1");
      errorEl.focus();
    }
    function clearRequestError() {
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      }
      if (emailInput) {
        emailInput.removeAttribute("aria-invalid");
        emailInput.setAttribute("aria-describedby", "ordersEmailHint");
      }
    }
    /* "Try again in a minute" on its own was a dead end when a minute did
       not fix it: the failure now carries the address a person answers. */
    function showSendFailure() {
      showRequestError(
        tr(
          "orders.sendFailed",
          null,
          "We couldn't send a link just now. Try again in a minute, or"
        ),
        false
      );
      if (!errorEl) return;
      errorEl.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUsLower", null, "email us"));
      a.setAttribute("href", mailtoHref());
      errorEl.appendChild(a);
      errorEl.appendChild(
        document.createTextNode(
          tr("orders.sendFailedTail", null, " from the address you ordered with.")
        )
      );
    }

    /* The bot check can take several seconds before the request even
       leaves; a disabled button with its label unchanged read as a dead
       page. The label lives in a <span> beside the icon. */
    var btnLabelEl =
      submitBtn && typeof submitBtn.querySelector === "function"
        ? submitBtn.querySelector("span")
        : null;
    var btnLabelText = btnLabelEl ? btnLabelEl.textContent : "";
    function setSending(on) {
      if (submitBtn) submitBtn.disabled = on;
      if (btnLabelEl) {
        btnLabelEl.textContent = on
          ? tr("orders.sending", null, "Sending your link…")
          : btnLabelText;
      }
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var email = emailInput ? String(emailInput.value || "").trim() : "";
      clearRequestError();
      if (!email || email.indexOf("@") === -1 || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email)) {
        showRequestError(
          tr("orders.badEmail", null, "Please enter the email address you ordered with."),
          true
        );
        if (emailInput) emailInput.focus();
        return;
      }
      setSending(true);
      /* Wait for the Turnstile token rather than reading whatever exists at
         this instant: the widget only loads on the first focus in the form,
         so a quick or autofilled submit went out with none and the Worker
         answered 403 (2026-12 audit). */
      var telemetry = window.YL_TELEMETRY;
      var tokenReady =
        telemetry && typeof telemetry.waitForTurnstileToken === "function"
          ? telemetry.waitForTurnstileToken(form)
          : Promise.resolve(
              telemetry && typeof telemetry.getTurnstileToken === "function"
                ? telemetry.getTurnstileToken(form)
                : ""
            );
      var resetTs = function () {
        if (window.YL_TELEMETRY && typeof window.YL_TELEMETRY.resetTurnstile === "function") {
          window.YL_TELEMETRY.resetTurnstile(form);
        }
      };
      tokenReady
        .then(function (tsToken) {
          if (!tsToken && typeof form.querySelector === "function") {
            var tsField = form.querySelector('input[name="cf-turnstile-response"]');
            if (tsField && typeof tsField.value === "string") tsToken = tsField.value.trim();
          }
          return requestLink(email, tsToken);
        })
        .then(
          function (res) {
            resetTs();
            setSending(false);
            /* The Worker's own { ok: true }, not just a 200 (which any proxy
               page can produce): see the same rule in main.js. */
            if (res.status === 200 && res.data && res.data.ok === true) {
              /* One confirmation for every address: the copy comes from the
               page (and so from /admin), not from the Worker. */
              form.hidden = true;
              /* "Ask for a fresh one below" has just been done: left in
                 place it sat above "a link is on its way". */
              var spent =
                listEl && listEl.querySelector ? listEl.querySelector(".orders-notice") : null;
              if (spent && resultSection) {
                while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
                resultSection.hidden = true;
              }
              if (confirmEl) {
                confirmEl.hidden = false;
                // Move focus to the confirmation so a screen reader announces it.
                confirmEl.setAttribute("tabindex", "-1");
                if (typeof confirmEl.focus === "function") confirmEl.focus();
              }
              var tryWrap = document.getElementById("ordersTryAnotherWrap");
              if (tryWrap) tryWrap.hidden = false;
              return;
            }
            if (res.status === 400 && res.data && res.data.error) {
              showRequestError(
                tr("orders.badEmail", null, "Please enter the email address you ordered with."),
                true
              );
              if (emailInput) emailInput.focus();
              return;
            }
            if (res.status === 429) {
              showRequestError(
                tr(
                  "orders.rateLimited",
                  null,
                  "Too many requests. Please try again in ten minutes."
                ),
                false
              );
            } else if (res.status === 404) {
              showRequestError(
                tr("orders.off", null, "Order history is switched off right now."),
                false
              );
            } else if (res.status === 403 && res.data && res.data.error) {
              showRequestError(String(res.data.error), false);
            } else {
              showSendFailure();
            }
            focusError();
          },
          function () {
            resetTs();
            setSending(false);
            showSendFailure();
            focusError();
          }
        );
    });

    var tryAnotherBtn = document.getElementById("ordersTryAnotherBtn");
    if (tryAnotherBtn) {
      tryAnotherBtn.addEventListener("click", function () {
        if (confirmEl) confirmEl.hidden = true;
        var tryWrap = document.getElementById("ordersTryAnotherWrap");
        if (tryWrap) tryWrap.hidden = true;
        if (errorEl) {
          errorEl.textContent = "";
          errorEl.hidden = true;
        }
        form.hidden = false;
        if (emailInput) {
          emailInput.value = "";
          emailInput.focus();
        }
      });
    }

    /* Everything the emailed link produces goes ABOVE the email card. It
       used to render under it: at 375x667 the loading line, the "link
       already used" notice and the failure notice all sat at y=728, below
       the fold, so the shopper who had just tapped the link in their inbox
       saw only a form asking for their email again (rendered-page audit,
       2026-12-11). */
    function resultFirst() {
      if (
        resultSection &&
        card &&
        card.parentNode &&
        resultSection.parentNode === card.parentNode
      ) {
        card.parentNode.insertBefore(resultSection, card);
        if (resultSection.classList) resultSection.classList.add("is-first");
      }
      showList();
    }
    /* A notice the shopper has to act on (ask for a fresh link, write to
       us) takes focus, so the keyboard and the reading position are both on
       it and the form is the next stop. */
    function focusNotice() {
      var p = typeof listEl.querySelector === "function" ? listEl.querySelector("p") : null;
      if (!p || typeof p.focus !== "function") return;
      p.setAttribute("tabindex", "-1");
      p.focus();
    }
    function storeFlag(op) {
      try {
        var store = window.sessionStorage;
        if (!store) return "";
        if (op === "set") store.setItem(OPENED_FLAG, "1");
        if (op === "clear") store.removeItem(OPENED_FLAG);
        return store.getItem(OPENED_FLAG) || "";
      } catch (e) {
        void e;
        return "";
      }
    }
    function storeSession(op, value) {
      if (op === "set" && typeof value === "string" && value) {
        inMemorySessionToken = value;
      } else if (op === "clear") {
        inMemorySessionToken = "";
      }
      try {
        var store = window.sessionStorage;
        if (!store) return inMemorySessionToken || "";
        if (op === "set" && typeof value === "string" && value) {
          store.setItem(SESSION_TOKEN_KEY, value);
          try {
            if (typeof BroadcastChannel === "function") {
              var ch = new BroadcastChannel("yl_orders_session");
              ch.postMessage({ type: "session", token: value });
              ch.close();
            }
          } catch (bcErr) {
            void bcErr;
          }
        } else if (op === "clear") {
          store.removeItem(SESSION_TOKEN_KEY);
          try {
            if (typeof BroadcastChannel === "function") {
              var clearCh = new BroadcastChannel("yl_orders_session");
              clearCh.postMessage({ type: "clear" });
              clearCh.close();
            }
          } catch (bcClearErr) {
            void bcClearErr;
          }
        }
        return store.getItem(SESSION_TOKEN_KEY) || inMemorySessionToken || "";
      } catch (e) {
        void e;
        return inMemorySessionToken || "";
      }
    }

    var giftToken = getGiftReceiptTokenFromUrl();
    if (giftToken) {
      if (card) card.hidden = true;
      var statusSection = document.getElementById("orderStatusResultSection");
      if (statusSection) statusSection.hidden = true;
      var headerH1 = document.querySelector(".order-status-header h1");
      var headerLede = document.querySelector(".order-status-header .lede");
      var containerSm = document.querySelector(".hero-order-status .container-sm");
      if (headerH1) headerH1.textContent = "Gift Receipt";
      if (headerLede) {
        headerLede.hidden = false;
        headerLede.textContent = "Opening your price-free gift receipt…";
      }
      if (containerSm && containerSm.classList) containerSm.classList.add("container-gift-receipt");
      resultFirst();
      renderNotice(listEl, "Opening your gift receipt…", false);
      loadGiftReceipt(giftToken).then(
        function (res) {
          if (res.status === 200 && res.data && res.data.ok && res.data.order) {
            var gOrder = res.data.order;
            var gRef = gOrder.orderNumber || shortOrderRef(gOrder.sessionId);
            if (headerLede) {
              headerLede.textContent =
                "Price-free gift summary" +
                (gRef ? " for Order #" + gRef : "") +
                ". Start an exchange or report damage without needing the buyer's email.";
            }
            renderGiftReceiptView(listEl, gOrder, giftToken, window.location.href);
            return;
          }
          if (headerLede) {
            headerLede.textContent = "We couldn't open this gift receipt.";
          }
          var errMsg =
            (res.data && res.data.error) ||
            "This gift receipt link is invalid or has expired. Ask the gift giver for a fresh link or email orders@yallternativeliving.com.";
          renderNotice(listEl, String(errMsg), true);
          focusNotice();
        },
        function () {
          if (headerLede) headerLede.textContent = "We couldn't open this gift receipt.";
          renderNotice(
            listEl,
            "We couldn't load this gift receipt right now. Please try again in a minute or email orders@yallternativeliving.com.",
            true
          );
          focusNotice();
        }
      );
      return;
    }

    var token = takeTokenFromUrl();
    var usingSession = false;
    if (!token) {
      var savedSession = storeSession("get");
      if (savedSession) {
        token = savedSession;
        usingSession = true;
      } else {
        /* A refresh (or Back) when no session token was stored: the token is
           gone from the URL and spent on the server, so the page is the bare
           form again. Say why, rather than look like the orders vanished. */
        if (storeFlag("get") === "1") {
          resultFirst();
          renderNotice(
            listEl,
            tr(
              "orders.linkSpent",
              null,
              "Your link opened your orders once, and that was its one use. Ask for a fresh one below to see them again."
            ),
            false
          );
        }
        return;
      }
    }

    /* The card comes back only if the link or session turns out not to work. */
    if (card) card.hidden = true;
    resultFirst();
    renderNotice(listEl, tr("orders.loading", null, "Opening your orders…"), false);
    loadOrders(token, usingSession).then(function (res) {
      if (res.status === 200 && res.data && Array.isArray(res.data.orders)) {
        storeFlag("set");
        claimSessionToken = typeof res.data.claimToken === "string" ? res.data.claimToken : "";
        if (typeof res.data.sessionToken === "string" && res.data.sessionToken) {
          storeSession("set", res.data.sessionToken);
        }
        /* "Type the email you ordered with..." above "Your 4 orders" was
             an instruction for a step already done. */
        var lede = document.querySelector(".order-status-header .lede");
        if (lede) lede.hidden = true;
        renderOrders(listEl, res.data);
        var h = listEl.querySelector("h2");
        if (h) {
          h.setAttribute("tabindex", "-1");
          h.focus();
        }
        return;
      }
      if (res.status === 403) {
        storeSession("clear");
        if (usingSession) storeFlag("clear");
        if (card) card.hidden = false;
        renderNotice(
          listEl,
          tr(
            "orders.linkUsed",
            null,
            "That link has expired or was already used. Ask for a fresh one below; each link opens once."
          ),
          false
        );
        focusNotice();
        return;
      }
      if (res.status === 404) {
        if (card) card.hidden = true;
        renderNotice(
          listEl,
          tr("orders.off", null, "Order history is switched off right now."),
          true
        );
        return;
      }
      openFailed();
    }, openFailed);

    /* The Worker did not answer, or answered something unreadable. The link
       may or may not have been spent, so both ways forward are offered:
       the mail link in the notice and the form underneath it. */
    function openFailed() {
      if (card) card.hidden = false;
      renderNotice(
        listEl,
        tr(
          "orders.openFailed",
          null,
          "We couldn't open your orders just now. Try the link from your email again in a minute, or ask for a fresh one below."
        ),
        true
      );
      focusNotice();
    }
  }

  /* Exposed for single-order lookup (assets/js/order-status.js) and test harnesses. */
  window.YL_ORDERS_PAGE = {
    cartLinesFor: cartLinesFor,
    renderLoyalty: renderLoyalty,
    renderOrder: renderOrder,
    renderOrders: renderOrders,
    shortOrderRef: shortOrderRef,
    statusWords: statusWords,
    renderWorkshopCard: renderWorkshopCard,
    money: money,
    safeLinkUrl: safeLinkUrl,
    validateClaimPhotos: validateClaimPhotos,
    setClaimToken: setClaimToken,
    openClaimDrawer: openClaimDrawer,
    openChangeRequestDrawer: openChangeRequestDrawer,
    paintClaimBadges: paintClaimBadges,
    reorder: reorder,
    printOrderCard: printOrderCard,
    enhanceGiftOrderCard: enhanceGiftOrderCard,
    renderGiftReceiptView: renderGiftReceiptView,
    isEligibleForChangeRequest: isEligibleForChangeRequest,
    getAllowedChangeActions: getAllowedChangeActions,
    getChangeActionMeta: getChangeActionMeta,
    validateUsShippingAddress: validateUsShippingAddress
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("yl-language-changed", function () {
      if (lastRenderedOrdersContainer && lastRenderedOrdersData) {
        renderOrders(lastRenderedOrdersContainer, lastRenderedOrdersData);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

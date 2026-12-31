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
(() => {
  "use strict";

  var isFn = (x) => typeof x === "function";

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
  var LOYALTY_REDEEM_ENDPOINT = "/api/loyalty/redeem";
  var CONTACT_EMAIL = "orders@yallternativeliving.com";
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
    if (typeof vars === "string") {
      fallbackEn = vars;
      vars = null;
    }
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
        isFn(window.YL_TRANSLATOR.getCurrentLanguage)
      ) {
        var live = window.YL_TRANSLATOR.getCurrentLanguage();
        if (typeof live === "string" && live.toLowerCase() === "es") return true;
      }
    } catch {
      /* ignore */
    }
    var stored = null;
    try {
      stored = localStorage.getItem("yl-lang");
      if (stored === "es") return true;
    } catch {
      /* ignore */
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
    } catch {
      /* ignore */
    }
    return false;
  }

  var siteFlagEnabled = utils.siteFlagEnabled;

  var money = isFn(fulfillment.formatOrderAmount)
    ? fulfillment.formatOrderAmount
    : () => {
        return "";
      };

  function placedOn(seconds) {
    return isFn(fulfillment.formatOrderPlacedAt)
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
      if (d === "pickup") return tr("orders.pickedUp", "Picked up");
      if (d === "workshop") return tr("orders.attended", "Attended");
      if (d === "digital") return tr("orders.sent", "Sent");
      return tr("orders.shipped", "Shipped");
    }
    if (s === "delivered") {
      if (d === "workshop") return tr("orders.attended", "Attended");
      return tr("orders.delivered", "Delivered");
    }
    if (s === "refunded") return tr("orders.refunded", "Refunded");
    if (s === "cancelled" || s === "canceled") return tr("orders.cancelled", "Cancelled");
    /* A disputed order fell through to "Paid, being packed". */
    if (s === "disputed") return tr("orders.disputed", "Under review");
    /* The webhook writes this once the card issuer sides with the buyer:
       the money went back, and "Paid, being packed" was untrue twice over. */
    if (s === "disputed_lost") return tr("orders.refunded", "Refunded");
    if (d === "pickup") return tr("orders.pickupProcessing", "Paid, market pick-up");
    if (d === "workshop") return tr("orders.workshopReserved", "Seat reserved");
    if (d === "digital") return tr("orders.digitalProcessing", "Paid, delivered by email");
    return tr("orders.processing", "Paid, being packed");
  }

  var safeLinkUrl = isFn(fulfillment.safeHttpUrl)
    ? fulfillment.safeHttpUrl
    : () => {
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
    if (tpl && tpl.key && isFn(node.setAttribute)) {
      node.setAttribute("data-i18n-tpl", tpl.key);
      node.setAttribute("data-i18n-vars", JSON.stringify(tpl.vars));
    }
    return node;
  }

  /** An aria-label, with the template that translates it when it has one. */
  function mkBtn(cls, text, onClick, type) {
    var b = el("button", cls, text);
    b.type = type || "button";
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }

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
    if (utils && isFn(utils.bundlePriceFor)) {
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
          .map((id) => {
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
    for (var pid of ids) {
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
          var openOpts = opts.filter((o) => {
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
    var link = el("a", "orders-rebuild-link", tr("orders.rebuildInShop", "Rebuild in the shop"));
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
          "Nothing from this order can go straight back in the cart. Gift cards, boxes, and gift sets are picked fresh from the shop."
        );
        if (plan.skippedKits > 0) appendRebuildShopLink(statusEl);
      }
      return plan;
    }
    if (window.YLCart && isFn(window.YLCart.addItems)) {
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
  var shortOrderRef = isFn(fulfillment.shortOrderRef)
    ? fulfillment.shortOrderRef
    : (sessionId) => {
        var clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
        return clean ? clean.slice(-8).toUpperCase() : "";
      };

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
      if (typeof window !== "undefined" && isFn(window.removeEventListener)) {
        window.removeEventListener("afterprint", cleanup);
      }
    }

    if (typeof window !== "undefined" && isFn(window.addEventListener)) {
      window.addEventListener("afterprint", cleanup);
    }
    fallbackTimer = setTimeout(cleanup, 1500);
    if (typeof window !== "undefined" && isFn(window.print)) {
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
      setTimeout(() => {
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
      isFn(navigator.clipboard.writeText)
    ) {
      navigator.clipboard.writeText(link).then(showCopied, showFailed);
      return;
    }
    showFailed();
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
    var printGiftBtn = mkBtn("btn btn-outline btn-sm orders-print-gift-btn", "Print Gift Receipt");
    label(printGiftBtn, ref ? "Print Gift Receipt for order " + ref : "Print Gift Receipt");
    printGiftBtn.addEventListener("click", () => {
      printOrderCard(card, { hidePrices: true });
    });
    actions.appendChild(printGiftBtn);

    var giftUrl = safeLinkUrl(order.giftReceiptUrl);
    if (giftUrl) {
      var copyBtn = mkBtn("btn btn-outline btn-sm orders-copy-gift-btn", "Copy Gift Receipt Link");
      label(copyBtn, ref ? "Copy Gift Receipt Link for order " + ref : "Copy Gift Receipt Link");
      copyBtn.addEventListener("click", () => {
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
    var add = (ev) => {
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
        (Array.isArray(data.past) ? data.past : []).filter((ev) => {
          return ev && ev.kind === "workshop";
        })
      );
      var orderIsWorkshop =
        String(o.delivery || "")
          .trim()
          .toLowerCase() === "workshop";
      for (var it of items) {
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
    if (fulfillmentMod && isFn(fulfillmentMod.renderFulfillment)) {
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
          tr("orders.noLines", "The line items for this order are on its status page.")
        )
      );
    }

    var total = money(order.amountTotalCents, order.currency);
    if (total)
      card.appendChild(
        el("p", "orders-total", tr("orders.total", { total: total }, "Total: " + total))
      );

    if (Array.isArray(order.giftCardDeliveries) && order.giftCardDeliveries.length > 0) {
      card.appendChild(mountGiftCardDeliveries(order));
    }

    var actions = el("div", "orders-actions");
    var track = renderedCarrierCard ? "" : safeLinkUrl(order.trackingUrl);
    if (track) {
      var a = el("a", "btn btn-primary btn-sm", tr("orders.track", "Track this shipment"));
      a.setAttribute("href", track);
      a.setAttribute("rel", "noopener noreferrer");
      a.setAttribute("target", "_blank");
      actions.appendChild(a);
    }
    var reorderBtn = mkBtn(
      "btn btn-outline btn-sm orders-reorder-btn",
      tr("orders.reorder", "Reorder")
    );
    reorderBtn.setAttribute("data-session-id", String(order.sessionId || ""));
    actions.appendChild(reorderBtn);

    var printBtn = mkBtn(
      "btn btn-outline btn-sm orders-print-btn",
      tr("orders.printReceipt", "Print Receipt")
    );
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
          : tr("orders.printReceipt", "Print Receipt")
    );
    printBtn.addEventListener("click", () => {
      printOrderCard(card);
    });
    actions.appendChild(printBtn);
    enhanceGiftOrderCard(card, actions, order);

    var activeChange = findActiveChangeRequest(order);
    var changeMeta = getChangeActionMeta(order, ref);
    if (changeMeta.eligible || (activeChange && isProcessingWithoutTracking(order))) {
      var changeBtn = mkBtn("btn btn-outline btn-sm orders-change-btn", changeMeta.label);
      changeBtn.setAttribute("data-session-id", String(order.sessionId));
      if (activeChange) {
        markChangeBtnActiveHold(changeBtn, activeChange.id, ref);
      } else {
        label(changeBtn, changeMeta.ariaLabel);
        changeBtn.addEventListener("click", () => {
          openChangeRequestDrawer(order, badgesWrap, changeBtn, card);
        });
      }
      actions.appendChild(changeBtn);
    }

    if (order.sessionId) {
      var claimBtn = mkBtn(
        "btn btn-outline btn-sm orders-claim-btn",
        tr("orders.requestClaim", "Request exchange or report damage")
      );
      claimBtn.setAttribute("data-session-id", String(order.sessionId));
      label(
        claimBtn,
        ref
          ? tr(
              "orders.requestClaimAria",
              { ref: ref },
              "Request exchange or report damage for order " + ref
            )
          : tr("orders.requestClaim", "Request exchange or report damage")
      );
      claimBtn.addEventListener("click", () => {
        openClaimDrawer(order, badgesWrap, claimBtn);
      });
      actions.appendChild(claimBtn);

      var status = el("a", "orders-status-link", tr("orders.statusLink", "Order status"));
      status.setAttribute("href", "orders.html?session_id=" + encodeURIComponent(order.sessionId));
      actions.appendChild(status);
    }

    var helpLink = el("a", "orders-help-link", tr("orders.needHelp", "Need help?"));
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
          : tr("orders.needHelpGenericAria", "Need help? Contact us about this order")
    );
    actions.appendChild(helpLink);

    card.appendChild(actions);

    var note = el("p", "orders-reorder-note", "");
    note.setAttribute("role", "status");
    note.hidden = true;
    card.appendChild(note);
    reorderBtn.addEventListener("click", () => {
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
    var cfg = utils && isFn(utils.getLoyaltyConfig) ? utils.getLoyaltyConfig() : null;
    var name = cfg && typeof cfg.name === "string" ? cfg.name.trim() : "";
    return name || "Alt-Points";
  }

  var inMemorySessionToken = "";

  function readSavedSessionToken() {
    try {
      var stored =
        (window.sessionStorage && window.sessionStorage.getItem(SESSION_TOKEN_KEY)) || "";
      if (stored) return stored;
    } catch {
      /* ignore */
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
    if (days <= 0) return tr("orders.rewardExpiresToday", "Expires today");
    if (days === 1) return tr("orders.rewardExpiresOneDay", "Expires in 1 day");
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
      return tr("orders.loyaltyActivityClaimed", "Reward claimed");
    }
    if (reason === "payout_restored" || reason === "redemption_failed") {
      return tr("orders.loyaltyActivityRestored", "Points restored");
    }
    if (reason === "order_refunded" || reason === "refund") {
      return tr("orders.loyaltyActivityRefunded", "Order refunded");
    }
    if (reason === "order_disputed") {
      return tr("orders.loyaltyActivityDisputed", "Order disputed");
    }
    if (reason === "birthday") {
      return tr("orders.loyaltyActivityBirthday", "Birthday bonus");
    }
    return Number(entry && entry.points) >= 0
      ? tr("orders.loyaltyActivityEarned", "Points earned")
      : tr("orders.loyaltyActivityUsed", "Points used");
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
          tr("orders.pointsReady", "Your next reward code is on its way, or already in your inbox.")
        )
      );
    }
    head.appendChild(summary);

    var statusEl = el("p", "orders-loyalty-status");
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    if (canRedeem) {
      var redeemBtn = mkBtn(
        "btn btn-primary orders-loyalty-redeem-btn",
        tr(
          "orders.redeemPointsBtn",
          { threshold: threshold, reward: reward },
          "Redeem " + threshold + " points for " + reward
        )
      );
      redeemBtn.addEventListener("click", () => {
        var sessionToken = readSavedSessionToken();
        if (!sessionToken) {
          statusEl.textContent = tr(
            "orders.redeemSessionExpired",
            "Your orders session expired. Request a fresh link to redeem points."
          );
          statusEl.classList.add("is-error");
          return;
        }
        redeemBtn.disabled = true;
        statusEl.classList.remove("is-error");
        statusEl.textContent = tr("orders.redeemingPoints", "Issuing your reward code…");
        var idemKey =
          typeof crypto !== "undefined" && isFn(crypto.randomUUID)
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
          .then((r) => {
            return r
              .json()
              .catch(() => {
                return null;
              })
              .then((j) => {
                return { ok: r.ok, data: j };
              });
          })
          .then((res) => {
            if (!res.ok || !res.data || !res.data.ok) {
              throw new Error(
                (res.data && res.data.error) ||
                  tr("orders.redeemFailed", "Could not redeem points right now.")
              );
            }
            var nextLoyalty = res.data.loyalty || loyalty;
            if (lastRenderedOrdersData) lastRenderedOrdersData.loyalty = nextLoyalty;
            if (
              typeof window !== "undefined" &&
              window.YL_LOYALTY_DRAWER &&
              isFn(window.YL_LOYALTY_DRAWER.setSnapshot)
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
          .catch((err) => {
            redeemBtn.disabled = false;
            statusEl.classList.add("is-error");
            statusEl.textContent =
              (err && err.message) ||
              tr("orders.redeemFailed", "Could not redeem points right now.");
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
          tr("orders.activeRewardsHeading", "Active reward codes")
        )
      );
      for (var i = 0; i < rewards.length; i++) {
        var rewardRow = renderRewardRow(rewards[i], rewardCents, statusEl);
        if (rewardRow) vaultWrap.appendChild(rewardRow);
      }
      box.appendChild(vaultWrap);
    }

    if (entries.length > 0) {
      var histWrap = el("div", "orders-loyalty-history");
      histWrap.appendChild(
        el(
          "h3",
          "orders-loyalty-section-title",
          tr("orders.pointsHistoryHeading", "Points history")
        )
      );
      var tableWrap = el("div", "orders-loyalty-table-wrap");
      var table = el("table", "orders-loyalty-table");
      var thead = el("thead");
      var headRow = el("tr");
      headRow.appendChild(el("th", "", tr("orders.historyColDate", "Date")));
      headRow.appendChild(el("th", "", tr("orders.historyColActivity", "Activity")));
      headRow.appendChild(
        el("th", "orders-loyalty-pts-col", tr("orders.historyColPoints", "Points"))
      );
      thead.appendChild(headRow);
      table.appendChild(thead);

      var tbody = el("tbody");
      var shown = Math.min(entries.length, 15);
      for (var j = 0; j < shown; j++) {
        var entry = entries[j] || {};
        var trEl = el("tr");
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
    box.setAttribute("aria-label", tr("orders.referralAria", "Refer a Friend"));

    var head = el("div", "orders-referral-head");
    var titleWrap = el("div", "orders-referral-copy");
    titleWrap.appendChild(
      el("span", "orders-referral-eyebrow", tr("orders.referralEyebrow", "Refer a Friend"))
    );
    titleWrap.appendChild(
      el("p", "orders-referral-title", tr("orders.referralTitle", "Give $5, Get $5"))
    );
    titleWrap.appendChild(
      el(
        "p",
        "muted",
        tr(
          "orders.referralDesc",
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
        tr("orders.referralCompletedLabel", completed === 1 ? "Referral" : "Referrals")
      )
    );
    var statEarned = el("div", "orders-referral-stat");
    statEarned.appendChild(el("span", "orders-referral-stat-val", String(earned)));
    statEarned.appendChild(
      el(
        "span",
        "orders-referral-stat-label",
        tr("orders.referralRewardsLabel", earned === 1 ? "$5 reward" : "$5 rewards")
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
      var input = el("input");
      input.type = "text";
      input.readOnly = true;
      input.className = "orders-referral-input";
      input.value = shareUrl;
      input.setAttribute("aria-label", tr("orders.referralLinkAria", "Your referral link"));
      row.appendChild(input);

      var statusNote = el("span", "sr-only", "");
      statusNote.setAttribute("role", "status");
      statusNote.setAttribute("aria-live", "polite");

      var copyBtn = mkBtn(
        "btn btn-primary btn-sm orders-referral-copy-btn",
        tr("orders.referralCopy", "Copy Link")
      );
      var doCopy = () => {
        var finish = () => {
          copyBtn.textContent = tr("orders.referralCopied", "Copied!");
          statusNote.textContent = tr("orders.referralCopiedStatus", "Referral link copied.");
          if (typeof window !== "undefined" && isFn(window.setTimeout)) {
            window.setTimeout(() => {
              copyBtn.textContent = tr("orders.referralCopy", "Copy Link");
            }, 1800);
          }
        };
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard &&
          isFn(navigator.clipboard.writeText)
        ) {
          navigator.clipboard.writeText(shareUrl).then(finish, finish);
        } else {
          if (isFn(input.select)) input.select();
          finish();
        }
      };
      copyBtn.addEventListener("click", doCopy);
      row.appendChild(copyBtn);

      var shareBtn = mkBtn(
        "btn btn-outline btn-sm orders-referral-share-btn",
        tr("orders.referralShare", "Share")
      );
      shareBtn.addEventListener("click", () => {
        if (typeof navigator !== "undefined" && isFn(navigator.share)) {
          navigator
            .share({
              title: "Give $5, Get $5 at Y'allternative Living",
              text:
                "Get $5 off your first $20+ order of handmade self-care from Y'allternative Living" +
                (code ? " with code " + code : "") +
                ":",
              url: shareUrl
            })
            .catch(() => {});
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
        document.createTextNode(tr("orders.referralCodePrefix", "Or share code "))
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
          tr("orders.activeReferralRewardsHeading", "Active referral rewards")
        )
      );
      var rewardStatusEl = el("p", "orders-loyalty-status orders-referral-reward-status");
      rewardStatusEl.setAttribute("role", "status");
      rewardStatusEl.setAttribute("aria-live", "polite");
      rewardsWrap.appendChild(rewardStatusEl);

      for (var ri = 0; ri < activeRewards.length; ri++) {
        var rwRow = renderRewardRow(activeRewards[ri], discountCents, rewardStatusEl, {
          row: "orders-referral-reward-row",
          copyBtn: "orders-referral-reward-copy-btn",
          applyBtn: "orders-referral-reward-apply-btn"
        });
        if (rwRow) rewardsWrap.appendChild(rwRow);
      }
      box.appendChild(rewardsWrap);
    }

    return box;
  }

  function renderRewardRow(rw, fallbackCents, statusEl, extraClasses) {
    if (!rw || !rw.code) return null;
    var extra = extraClasses || {};
    var codeStr = String(rw.code);
    var row = el("div", "orders-loyalty-reward-row" + (extra.row ? " " + extra.row : ""));
    var info = el("div", "orders-loyalty-reward-info");
    info.appendChild(el("code", "orders-loyalty-code", codeStr));
    var offText = formatDollarsFull(rw.amountCents || fallbackCents);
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
    var copyLabel = tr("orders.copyCodeBtn", "Copy code");
    var copyBtn = mkBtn(
      "btn orders-loyalty-copy-btn" + (extra.copyBtn ? " " + extra.copyBtn : ""),
      copyLabel
    );
    copyBtn.addEventListener("click", () => {
      var done = () => {
        copyBtn.textContent = tr("orders.copiedCodeBtn", "Copied");
        statusEl.classList.remove("is-error");
        statusEl.textContent = tr(
          "orders.copiedCodeNotice",
          { code: codeStr },
          "Copied " + codeStr + " to clipboard."
        );
        if (typeof window !== "undefined" && isFn(window.setTimeout)) {
          window.setTimeout(() => {
            copyBtn.textContent = copyLabel;
          }, 1800);
        }
      };
      if (navigator.clipboard && isFn(navigator.clipboard.writeText)) {
        navigator.clipboard.writeText(codeStr).then(done, done);
      } else {
        done();
      }
    });
    actions.appendChild(copyBtn);

    var applyBtn = mkBtn(
      "btn btn-primary orders-loyalty-apply-btn" + (extra.applyBtn ? " " + extra.applyBtn : ""),
      tr("orders.applyToCartBtn", "Apply to cart")
    );
    applyBtn.addEventListener("click", () => {
      if (window.YLCart && isFn(window.YLCart.applyPromoCode)) {
        var applied = window.YLCart.applyPromoCode({
          valid: true,
          code: codeStr,
          kind: "amount",
          amountOffCents: Number(rw.amountCents) || fallbackCents,
          minimumAmountCents: 0,
          firstTimeOnly: false
        });
        if (applied) {
          statusEl.classList.remove("is-error");
          statusEl.textContent = tr(
            "orders.rewardAppliedNotice",
            { code: codeStr },
            "Applied " + codeStr + " to your cart."
          );
          if (isFn(window.YLCart.open)) window.YLCart.open();
        }
      }
    });
    actions.appendChild(applyBtn);
    row.appendChild(actions);
    return row;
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
    box.setAttribute("aria-label", tr("orders.emailPrefsAria", "Email preferences"));

    var isBounced = Boolean(emailPreferences && emailPreferences.bounced);
    var isManual = Boolean(emailPreferences && emailPreferences.manualSuppressed);
    var isReadOnly = isBounced || isManual;
    var topicsState =
      emailPreferences && emailPreferences.topics && typeof emailPreferences.topics === "object"
        ? emailPreferences.topics
        : {};

    box.appendChild(
      el("span", "orders-email-prefs-eyebrow", tr("orders.emailPrefsEyebrow", "Email preferences"))
    );
    box.appendChild(
      el(
        "h3",
        "orders-email-prefs-title",
        tr("orders.emailPrefsHeading", "Manage your automated emails")
      )
    );
    box.appendChild(
      el(
        "p",
        "orders-email-prefs-intro",
        tr(
          "orders.emailPrefsIntro",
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
          tr("orders.emailPrefsPausedHeading", "Email delivery is paused")
        )
      );
      notice.appendChild(
        el(
          "p",
          "",
          isBounced
            ? tr(
                "orders.emailPrefsBouncedBody",
                "A previous email to this address bounced, so automated emails are paused and topic settings cannot be changed here."
              )
            : tr(
                "orders.emailPrefsManualBody",
                "Automated emails to this address are currently paused and topic settings cannot be changed here."
              )
        )
      );
      var supportLine = el("p", "", "");
      supportLine.appendChild(
        document.createTextNode(
          tr("orders.emailPrefsSupportPrefix", "To restore delivery, email us at ")
        )
      );
      var mailLink = el("a", "orders-email-prefs-support-link", CONTACT_EMAIL);
      mailLink.href = "mailto:" + CONTACT_EMAIL;
      supportLine.appendChild(mailLink);
      supportLine.appendChild(
        document.createTextNode(
          tr("orders.emailPrefsSupportSuffix", " and we'll get you sorted out.")
        )
      );
      notice.appendChild(supportLine);
      box.appendChild(notice);
    }

    var topicDefs = [
      {
        id: "lifecycle",
        label: tr("orders.emailPrefsLifecycleLabel", "Order follow-ups & loyalty"),
        desc: tr(
          "orders.emailPrefsLifecycleDesc",
          "Usage guides, review requests, replenishment reminders, loyalty rewards, and welcome codes."
        )
      },
      {
        id: "restock",
        label: tr("orders.emailPrefsRestockLabel", "Back-in-stock alerts"),
        desc: tr(
          "orders.emailPrefsRestockDesc",
          "One-time notifications when a sold-out item you asked about returns."
        )
      },
      {
        id: "market",
        label: tr("orders.emailPrefsMarketLabel", "Local market reminders"),
        desc: tr(
          "orders.emailPrefsMarketDesc",
          "A day-before heads-up when we'll have a table at an upcoming market."
        )
      },
      {
        id: "birthday",
        label: tr("orders.emailPrefsBirthdayLabel", "Birthday club rewards"),
        desc: tr(
          "orders.emailPrefsBirthdayDesc",
          "Your annual birthday treat and birthday date confirmations."
        )
      }
    ];

    var fieldset = el("fieldset");
    fieldset.className = "orders-email-prefs-fieldset";
    if (isReadOnly) fieldset.disabled = true;
    var legend = el("legend", "sr-only", tr("orders.emailPrefsLegend", "Email topics"));
    fieldset.appendChild(legend);

    var list = el("div", "orders-email-prefs-list" + (isReadOnly ? " is-readonly" : ""));
    var checkboxes = {};
    for (var ti = 0; ti < topicDefs.length; ti++) {
      var def = topicDefs[ti];
      var rowLabel = el("label", "orders-email-prefs-row");
      var cb = el("input");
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
    var saveBtn = mkBtn(
      "btn btn-primary btn-sm orders-email-prefs-save",
      tr("orders.emailPrefsSaveBtn", "Save preferences")
    );
    var unsubBtn = mkBtn(
      "btn btn-outline btn-sm orders-email-prefs-unsub",
      tr("orders.emailPrefsUnsubBtn", "Unsubscribe from all emails")
    );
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
          "Your orders session expired. Request a fresh link to update email preferences."
        );
        return;
      }
      saveBtn.disabled = true;
      unsubBtn.disabled = true;
      statusEl.classList.remove("is-error");
      statusEl.classList.remove("is-saved");
      statusEl.textContent = tr("orders.emailPrefsSaving", "Saving preferences…");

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
        .then((res) => {
          if (!res || res.status !== 200 || !res.data || !res.data.emailPreferences) {
            throw new Error(
              (res && res.data && res.data.error) ||
                tr("orders.emailPrefsSaveError", "Could not update email preferences right now.")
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
              if (isFn(noticeEl.focus)) noticeEl.focus();
            }
            return;
          }
          if (res.data.ok !== true) {
            throw new Error(
              (res.data && res.data.error) ||
                tr("orders.emailPrefsSaveError", "Could not update email preferences right now.")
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
            ? tr("orders.emailPrefsSaved", "Preferences saved")
            : tr("orders.emailPrefsUnsubSaved", "Unsubscribed from automated emails");
        })
        .catch((err) => {
          saveBtn.disabled = false;
          unsubBtn.disabled = false;
          statusEl.classList.remove("is-saved");
          statusEl.classList.add("is-error");
          statusEl.textContent =
            (err && err.message) ||
            tr("orders.emailPrefsSaveError", "Could not update email preferences right now.");
        });
    }

    saveBtn.addEventListener("click", () => {
      submitPrefs({
        topics: {
          lifecycle: Boolean(checkboxes.lifecycle && checkboxes.lifecycle.checked),
          restock: Boolean(checkboxes.restock && checkboxes.restock.checked),
          market: Boolean(checkboxes.market && checkboxes.market.checked),
          birthday: Boolean(checkboxes.birthday && checkboxes.birthday.checked)
        }
      });
    });

    unsubBtn.addEventListener("click", () => {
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
    container.textContent = "";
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
        : tr("orders.none", "No orders yet")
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
          tr("orders.noneText", "Nothing has been placed with this address on the site yet.")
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
        ord.claims = topClaims.filter((c) => {
          return c && c.sessionId === ord.sessionId;
        });
      }
      if (!Array.isArray(ord.changeRequests) && topChanges.length && ord.sessionId) {
        ord.changeRequests = topChanges.filter((r) => {
          return r && r.sessionId === ord.sessionId;
        });
      }
      list.appendChild(renderOrder(ord));
    }
    container.appendChild(list);
  }

  /* ---------------------------------------------------------- order claims */

  function claimTypeLabel(type) {
    if (type === "damaged") return tr("orders.claimTypeDamaged", "Damaged item");
    if (type === "wrong_item") return tr("orders.claimTypeWrong", "Wrong item");
    if (type === "exchange") return tr("orders.claimTypeExchange", "Exchange");
    return String(type || "Claim");
  }

  function claimStatusLabel(status) {
    var s = String(status || "submitted")
      .trim()
      .toLowerCase();
    if (s === "under_review") return tr("orders.claimStatusReview", "Under review");
    if (s === "approved") return tr("orders.claimStatusApproved", "Approved");
    if (s === "resolved" || s === "closed") return tr("orders.claimStatusResolved", "Resolved");
    return tr("orders.claimStatusSubmitted", "Submitted");
  }

  var CLOSED_CHANGE_REQUEST_STATUSES = {
    resolved: true,
    closed: true,
    rejected: true,
    completed: true
  };

  function findActiveChangeRequest(order) {
    if (!order || !Array.isArray(order.changeRequests)) return null;
    for (var req of order.changeRequests) {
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
    for (var card of order.giftCardDeliveries) {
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
      for (var act of order.allowedChangeActions) {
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
        ? tr("orders.changeOptTransfer", "Transfer seat to another person")
        : tr("orders.changeBtnWorkshop", "Manage seat or cancel")
      : editAddressOnly
        ? tr("orders.changeOptAddress", "Update shipping address")
        : cancelOnly
          ? tr("orders.changeCancelBtn", "Cancel order")
          : tr("orders.changeBtn", "Cancel or edit address");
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
      ? tr("orders.changeDialogTitleWorkshop", "Manage workshop seat")
      : editAddressOnly
        ? tr("orders.changeOptAddress", "Update shipping address")
        : cancelOnly
          ? tr("orders.changeCancelDialogTitle", "Cancel order")
          : tr("orders.changeDialogTitle", "Cancel order or update shipping address");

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
      : tr("orders.changeHoldActiveGeneric", "Hold active");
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
      return tr("orders.changeBadgeCancel", "Pending cancellation");
    }
    if (requestType === "edit_address") {
      return tr("orders.changeBadgeAddress", "Address update pending");
    }
    if (requestType === "transfer_seat") {
      return tr("orders.changeBadgeTransfer", "Seat transfer pending");
    }
    return tr("orders.changeBadgeGeneric", "Change request pending");
  }

  function paintClaimBadges(container, claims, changeRequests) {
    if (!container) return;
    container.textContent = "";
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

  function refreshGiftCardDeliveriesInCard(cardEl, order) {
    if (!cardEl || !cardEl.querySelector) return;
    var wrap = cardEl.querySelector(".orders-gift-cards");
    if (wrap && isFn(wrap._refreshGiftCards)) {
      wrap._refreshGiftCards(order);
    }
  }

  function getA11y() {
    return (
      (typeof window !== "undefined" && window.YL_A11y) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./modules/a11y-focus-live.js")
        : null)
    );
  }

  function getA11yForms() {
    return (
      (typeof window !== "undefined" && window.YL_A11yForms) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./modules/a11y-forms.js")
        : null)
    );
  }

  function focusControl(node) {
    if (!node || !node.focus) return false;
    var a11y = getA11y();
    if (a11y && a11y.focusQuietly) return a11y.focusQuietly(node);
    try {
      node.focus();
      return true;
    } catch {
      return false;
    }
  }

  function setFieldErrorState(target, errorId, options) {
    var forms = getA11yForms();
    return !!(forms && forms.setFieldError && forms.setFieldError(target, errorId, options));
  }

  function clearFieldErrorState(target, errorId) {
    var forms = getA11yForms();
    return !!(forms && forms.clearFieldError && forms.clearFieldError(target, errorId));
  }

  function showClaimError(errorBox, text, options) {
    if (!errorBox) return;
    var opts = options || {};
    errorBox.textContent = text;
    errorBox.hidden = false;
    var marked =
      opts.invalidTargets &&
      setFieldErrorState(opts.invalidTargets, errorBox.id, { focus: opts.focusTarget !== false });
    if (!marked || opts.focusTarget === false) {
      errorBox.setAttribute("tabindex", "-1");
      focusControl(errorBox);
    }
  }

  function clearClaimError(errorBox, targets) {
    if (!errorBox) return;
    errorBox.textContent = "";
    errorBox.hidden = true;
    if (targets) clearFieldErrorState(targets, errorBox.id);
  }

  /* -------------------------------------------- on-demand sub-flow loader */

  var modLoads = {};
  var modInst = {};
  var modCtx = null;

  function createOrderDrawerHelpers() {
    var isOpen = (d) => !!(d && (d.open || d.hasAttribute?.("open")));
    return {
      isOpen: isOpen,
      open: (d) => {
        if (d && !d.open) {
          if (isFn(d.showModal)) d.showModal();
          else d.setAttribute("open", "");
        }
      },
      close: (d) => {
        if (d) {
          if (isFn(d.close) && d.open) d.close();
          else d.removeAttribute("open");
        }
      },
      restoreFocus: (s) => {
        if (!s) return;
        var t = s.triggerBtn;
        if (t && !t.disabled && isFn(t.focus)) {
          t.focus();
          return;
        }
        var f = s.badgesWrap;
        if (!f || f.hidden) f = s.card || t?.closest?.(".orders-card, .order-status-result");
        if (f && isFn(f.focus)) {
          if (!f.hasAttribute("tabindex")) f.setAttribute("tabindex", "-1");
          f.focus();
        }
      },
      subtitle: (o) => {
        var r = shortOrderRef(o?.sessionId);
        var w = placedOn(o?.placedAt);
        return (
          (r ? tr("orders.orderNumber", { ref: r }, "Order #" + r) : "Order") +
          (w ? " · " + tr("orders.placedOn", { date: w }, "Placed " + w) : "")
        );
      },
      shell: (p, t, cl, sl, oc, ox) => {
        var d = el("dialog", "orders-claim-dialog");
        var hd = el("div", "orders-claim-header");
        var tw = el("div", "");
        var h2 = el("h2", "", t);
        var sb = el("p", "orders-claim-subtitle", "");
        var cb = mkBtn("orders-claim-close", "×", oc);
        var bd = el("div", "orders-claim-body");
        var fm = el("form", "orders-claim-form");
        var er = el("div", "field-error", "");
        var ac = el("div", "orders-claim-actions");
        var su = mkBtn("btn btn-primary", sl, null, "submit");
        var cn = mkBtn("btn btn-outline", tr("orders.claimCancel", "Cancel"), oc);
        var ok = el("div", "orders-claim-success");
        d.id = p + "Dialog";
        d.setAttribute("aria-labelledby", p + "Title");
        d.setAttribute("aria-modal", "true");
        h2.id = p + "Title";
        sb.id = p + "Subtitle";
        tw.append(h2, sb);
        cb.id = p + "CloseBtn";
        cb.setAttribute("aria-label", cl);
        hd.append(tw, cb);
        d.append(hd);
        fm.id = p + "Form";
        fm.setAttribute("novalidate", "");
        er.id = p + "Error";
        er.setAttribute("role", "alert");
        er.hidden = true;
        su.id = p + "SubmitBtn";
        ac.append(su, cn);
        ok.id = p + "Success";
        ok.setAttribute("role", "status");
        ok.hidden = true;
        return {
          dlg: d,
          form: fm,
          errorBox: er,
          submitBtn: su,
          successBox: ok,
          mount: () => {
            fm.append(er, ac);
            bd.append(fm, ok);
            d.append(bd);
            document.body.append(d);
            if (ox) d.addEventListener("cancel", ox);
            return d;
          }
        };
      },
      renderSuccess: (b, f, h, r, d, o) => {
        f.hidden = true;
        b.textContent = "";
        var a = el("div", "orders-claim-actions");
        a.append(mkBtn("btn btn-primary", tr("orders.claimDone", "Done"), o));
        b.append(
          el("p", "", h),
          el("p", "orders-claim-success-ref", String(r)),
          el("p", "muted", d),
          a
        );
        b.hidden = false;
        b.setAttribute("tabindex", "-1");
        if (isFn(b.focus)) b.focus();
      },
      post: (u, b, j) => {
        var h = { Accept: "application/json" };
        if (j) h["Content-Type"] = "application/json";
        if (claimSessionToken) h.Authorization = "Bearer " + claimSessionToken;
        return request(u, { method: "POST", headers: h, body: j ? JSON.stringify(b) : b });
      },
      flight: () => {
        var m = Object.create(null);
        return {
          pending: (i) => !!(i && m[i]),
          start: (i) => {
            if (i) m[i] = true;
          },
          finish: (k, d, a, e) => {
            if (k) delete m[k];
            return isOpen(d) && !!a && (a === e || (!!k && String(a.order?.sessionId || "") === k));
          }
        };
      }
    };
  }

  function orderModCtx() {
    return (
      modCtx ||
      (modCtx = {
        el: el,
        label: label,
        tr: tr,
        inSpanish: inSpanish,
        request: request,
        utils: utils,
        placedOn: placedOn,
        token: () => {
          return claimSessionToken;
        },
        refreshGC: refreshGiftCardDeliveriesInCard,
        markHold: markChangeBtnActiveHold,
        copyGiftLink: copyGiftReceiptLink,
        getClaimMod: () => {
          return getMod("orders-claim-drawer", "YL_ORDERS_CLAIM_DRAWER");
        },
        showErr: showClaimError,
        clearErr: clearClaimError,
        clearFieldErr: clearFieldErrorState,
        a11y: getA11y,
        a11yForms: getA11yForms,
        focus: focusControl,
        drawer: createOrderDrawerHelpers(),
        api: window.YL_ORDERS_PAGE
      })
    );
  }

  function getMod(name, globalName) {
    if (modInst[name]) return modInst[name];
    var root = typeof window !== "undefined" ? window : globalThis;
    var mod = root && root[globalName];
    if (!mod && typeof module !== "undefined" && module.exports && typeof require === "function") {
      try {
        mod = require("./" + name + ".js");
      } catch {
        /* ignore */
      }
    }
    return mod && mod.create ? (modInst[name] = mod.create(orderModCtx())) : null;
  }

  function loadOrderModule(name, globalName) {
    var cached = getMod(name, globalName);
    if (cached) return Promise.resolve(cached);
    return (modLoads[name] =
      modLoads[name] ||
      utils.loadModule(name, globalName).then(
        () => {
          var inst = getMod(name, globalName);
          if (inst) return inst;
          modLoads[name] = null;
          throw new Error("Unavailable");
        },
        (e) => {
          modLoads[name] = null;
          throw e || new Error("Unavailable");
        }
      ));
  }

  function showModuleLoadNotice(host, onRetry) {
    if (!host) return;
    var prev = host.querySelector && host.querySelector(".orders-module-error");
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    var box = el("div", "orders-notice orders-module-error");
    box.setAttribute("role", "alert");
    box.appendChild(
      el(
        "span",
        "",
        inSpanish()
          ? "No pudimos cargar esta sección en este momento."
          : "We couldn\u2019t load this section right now."
      )
    );
    box.appendChild(document.createTextNode(" "));
    var btn = mkBtn("btn btn-outline btn-sm", inSpanish() ? "Intentar de nuevo" : "Try again");
    btn.addEventListener("click", () => {
      if (box.parentNode) box.parentNode.removeChild(box);
      onRetry();
    });
    box.appendChild(btn);
    host.appendChild(box);
  }

  var pendingGiftCards = [];
  function flushPendingGiftCards(inst) {
    var items = pendingGiftCards.splice(0, pendingGiftCards.length);
    for (var entry of items) {
      if (entry.placeholder && entry.placeholder.parentNode) {
        entry.placeholder.parentNode.replaceChild(
          inst.renderGiftCardDeliveries(entry.order),
          entry.placeholder
        );
      }
    }
  }

  function loadGiftCardsInto(placeholder, order) {
    placeholder.textContent = "";
    if (
      !pendingGiftCards.some((item) => {
        return item.placeholder === placeholder;
      })
    ) {
      pendingGiftCards.push({ placeholder: placeholder, order: order });
    }
    return loadOrderModule("orders-gift-cards", "YL_ORDERS_GIFT_CARDS").then(
      (inst) => {
        var rendered = inst.renderGiftCardDeliveries(order);
        if (placeholder.parentNode) placeholder.parentNode.replaceChild(rendered, placeholder);
        flushPendingGiftCards(inst);
        return rendered;
      },
      () => {
        showModuleLoadNotice(placeholder, () => {
          loadGiftCardsInto(placeholder, order);
        });
      }
    );
  }

  function mountGiftCardDeliveries(order) {
    var inst = getMod("orders-gift-cards", "YL_ORDERS_GIFT_CARDS");
    if (inst) return inst.renderGiftCardDeliveries(order);
    var placeholder = el("div", "orders-gift-cards orders-gift-cards-loading");
    loadGiftCardsInto(placeholder, order);
    return placeholder;
  }

  var pendingDrawerSeq = 0;
  function openLazyDrawer(name, globalName, method, args, triggerBtn, card) {
    var inst = getMod(name, globalName);
    if (inst) {
      pendingDrawerSeq++;
      inst[method].apply(null, args);
      return Promise.resolve();
    }
    if (triggerBtn && triggerBtn.getAttribute("aria-busy") === "true") {
      return modLoads[name] || Promise.resolve();
    }
    if (triggerBtn) triggerBtn.setAttribute("aria-busy", "true");
    var seq = ++pendingDrawerSeq;
    var host =
      card ||
      (triggerBtn &&
        triggerBtn.closest &&
        triggerBtn.closest(".orders-card, .order-status-result")) ||
      lastRenderedOrdersContainer ||
      (typeof document !== "undefined" && document.getElementById("ordersList")) ||
      null;
    var prev = host && host.querySelector && host.querySelector(".orders-module-error");
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    return loadOrderModule(name, globalName).then(
      (loaded) => {
        if (triggerBtn) triggerBtn.removeAttribute("aria-busy");
        if (seq !== pendingDrawerSeq) return;
        loaded[method].apply(null, args);
      },
      () => {
        if (triggerBtn) triggerBtn.removeAttribute("aria-busy");
        if (seq !== pendingDrawerSeq) return;
        showModuleLoadNotice(host, () => {
          openLazyDrawer(name, globalName, method, args, triggerBtn, card);
        });
      }
    );
  }

  function openClaimDrawer(order, badgesWrap, triggerBtn) {
    return openLazyDrawer(
      "orders-claim-drawer",
      "YL_ORDERS_CLAIM_DRAWER",
      "openClaimDrawer",
      [order, badgesWrap, triggerBtn],
      triggerBtn,
      null
    );
  }

  function openChangeRequestDrawer(order, badgesWrap, triggerBtn, card) {
    return openLazyDrawer(
      "orders-change-request",
      "YL_ORDERS_CHANGE_REQUEST",
      "openChangeRequestDrawer",
      [order, badgesWrap, triggerBtn, card],
      triggerBtn,
      card
    );
  }

  function validateClaimPhotos(files, claimType) {
    var inst = getMod("orders-claim-drawer", "YL_ORDERS_CLAIM_DRAWER");
    return inst ? inst.validateClaimPhotos(files, claimType) : "";
  }

  function validateUsShippingAddress(addr) {
    var inst = getMod("orders-change-request", "YL_ORDERS_CHANGE_REQUEST");
    return inst ? inst.validateUsShippingAddress(addr) : "";
  }

  function renderGiftReceiptView(container, order, giftToken, shareUrl) {
    var inst = getMod("orders-gift-receipt", "YL_ORDERS_GIFT_RECEIPT");
    if (inst && getMod("orders-claim-drawer", "YL_ORDERS_CLAIM_DRAWER")) {
      return inst.renderGiftReceiptView(container, order, giftToken, shareUrl);
    }
    return Promise.all([
      loadOrderModule("orders-gift-receipt", "YL_ORDERS_GIFT_RECEIPT"),
      loadOrderModule("orders-claim-drawer", "YL_ORDERS_CLAIM_DRAWER")
    ]).then((mods) => {
      return mods[0].renderGiftReceiptView(container, order, giftToken, shareUrl);
    });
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
    container.textContent = "";
    var p = el("p", "orders-notice", text);
    if (withMail) {
      p.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUs", "Email us"));
      a.setAttribute("href", mailtoHref());
      p.appendChild(a);
      p.appendChild(
        document.createTextNode(tr("orders.emailUsTail", " and we'll look it up by hand."))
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
    var helper = (typeof window !== "undefined" && window.YL_FETCH_JSON) || utils.YL_FETCH_JSON;
    return helper.fetchWithTimeoutJson(url, options).then((result) => {
      return {
        status: result.status,
        data: result.isJson ? result.data : null
      };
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
    var h = { Accept: "application/json" };
    if (asSession) h.Authorization = "Bearer " + token;
    return request(
      asSession ? LIST_ENDPOINT : LIST_ENDPOINT + "?token=" + encodeURIComponent(token),
      { method: "GET", headers: h, cache: "no-store" }
    );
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
      if (token && window.history && isFn(window.history.replaceState)) {
        params.delete("token");
        var remaining = params.toString();
        var nextUrl =
          window.location.pathname +
          (remaining ? "?" + remaining : "") +
          (window.location.hash || "");
        window.history.replaceState(null, "", nextUrl);
      }
    } catch {
      /* ignore */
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
      renderNotice(listEl, tr("orders.off", "Order history is switched off right now."), true);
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
        tr("orders.sendFailed", "We couldn't send a link just now. Try again in a minute, or"),
        false
      );
      if (!errorEl) return;
      errorEl.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUsLower", "email us"));
      a.setAttribute("href", mailtoHref());
      errorEl.appendChild(a);
      errorEl.appendChild(
        document.createTextNode(tr("orders.sendFailedTail", " from the address you ordered with."))
      );
    }

    /* The bot check can take several seconds before the request even
       leaves; a disabled button with its label unchanged read as a dead
       page. The label lives in a <span> beside the icon. */
    var btnLabelEl =
      submitBtn && isFn(submitBtn.querySelector) ? submitBtn.querySelector("span") : null;
    var btnLabelText = btnLabelEl ? btnLabelEl.textContent : "";
    function setSending(on) {
      if (submitBtn) submitBtn.disabled = on;
      if (btnLabelEl) {
        btnLabelEl.textContent = on ? tr("orders.sending", "Sending your link…") : btnLabelText;
      }
    }

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      var email = emailInput ? String(emailInput.value || "").trim() : "";
      clearRequestError();
      if (!email || email.indexOf("@") === -1 || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email)) {
        showRequestError(
          tr("orders.badEmail", "Please enter the email address you ordered with."),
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
        telemetry && isFn(telemetry.waitForTurnstileToken)
          ? telemetry.waitForTurnstileToken(form)
          : Promise.resolve(
              telemetry && isFn(telemetry.getTurnstileToken)
                ? telemetry.getTurnstileToken(form)
                : ""
            );
      var resetTs = () => {
        if (window.YL_TELEMETRY && isFn(window.YL_TELEMETRY.resetTurnstile)) {
          window.YL_TELEMETRY.resetTurnstile(form);
        }
      };
      tokenReady
        .then((tsToken) => {
          if (!tsToken && isFn(form.querySelector)) {
            var tsField = form.querySelector('input[name="cf-turnstile-response"]');
            if (tsField && typeof tsField.value === "string") tsToken = tsField.value.trim();
          }
          return requestLink(email, tsToken);
        })
        .then(
          (res) => {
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
                listEl.textContent = "";
                resultSection.hidden = true;
              }
              if (confirmEl) {
                confirmEl.hidden = false;
                // Move focus to the confirmation so a screen reader announces it.
                confirmEl.setAttribute("tabindex", "-1");
                if (isFn(confirmEl.focus)) confirmEl.focus();
              }
              var tryWrap = document.getElementById("ordersTryAnotherWrap");
              if (tryWrap) tryWrap.hidden = false;
              return;
            }
            if (res.status === 400 && res.data && res.data.error) {
              showRequestError(
                tr("orders.badEmail", "Please enter the email address you ordered with."),
                true
              );
              if (emailInput) emailInput.focus();
              return;
            }
            if (res.status === 429) {
              showRequestError(
                tr("orders.rateLimited", "Too many requests. Please try again in ten minutes."),
                false
              );
            } else if (res.status === 404) {
              showRequestError(tr("orders.off", "Order history is switched off right now."), false);
            } else if (res.status === 403 && res.data && res.data.error) {
              showRequestError(String(res.data.error), false);
            } else {
              showSendFailure();
            }
            focusError();
          },
          () => {
            resetTs();
            setSending(false);
            showSendFailure();
            focusError();
          }
        );
    });

    var tryAnotherBtn = document.getElementById("ordersTryAnotherBtn");
    if (tryAnotherBtn) {
      tryAnotherBtn.addEventListener("click", () => {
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
      var p = isFn(listEl.querySelector) ? listEl.querySelector("p") : null;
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
        var msg = null;
        if (op === "set" && typeof value === "string" && value) {
          store.setItem(SESSION_TOKEN_KEY, value);
          msg = { type: "session", token: value };
        } else if (op === "clear") {
          store.removeItem(SESSION_TOKEN_KEY);
          msg = { type: "clear" };
        }
        if (msg && typeof BroadcastChannel === "function") {
          try {
            var ch = new BroadcastChannel("yl_orders_session");
            ch.postMessage(msg);
            ch.close();
          } catch {
            /* ignore */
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
      var openGiftReceiptFlow = () => {
        renderNotice(listEl, "Opening your gift receipt…", false);
        Promise.all([
          loadOrderModule("orders-gift-receipt", "YL_ORDERS_GIFT_RECEIPT"),
          loadOrderModule("orders-claim-drawer", "YL_ORDERS_CLAIM_DRAWER")
        ]).then(
          (mods) => {
            var giftMod = mods[0];
            giftMod.loadGiftReceipt(giftToken).then(
              (res) => {
                if (res.status === 200 && res.data && res.data.ok && res.data.order) {
                  var gOrder = res.data.order;
                  var gRef = gOrder.orderNumber || shortOrderRef(gOrder.sessionId);
                  if (headerLede) {
                    headerLede.textContent =
                      "Price-free gift summary" +
                      (gRef ? " for Order #" + gRef : "") +
                      ". Start an exchange or report damage without needing the buyer's email.";
                  }
                  giftMod.renderGiftReceiptView(listEl, gOrder, giftToken, window.location.href);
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
              () => {
                if (headerLede) headerLede.textContent = "We couldn't open this gift receipt.";
                renderNotice(
                  listEl,
                  "We couldn't load this gift receipt right now. Please try again in a minute or email orders@yallternativeliving.com.",
                  true
                );
                focusNotice();
              }
            );
          },
          () => {
            if (headerLede) headerLede.textContent = "We couldn't open this gift receipt.";
            listEl.textContent = "";
            showModuleLoadNotice(listEl, openGiftReceiptFlow);
            focusNotice();
          }
        );
      };
      openGiftReceiptFlow();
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
    renderNotice(listEl, tr("orders.loading", "Opening your orders…"), false);
    loadOrders(token, usingSession).then((res) => {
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
            "That link has expired or was already used. Ask for a fresh one below; each link opens once."
          ),
          false
        );
        focusNotice();
        return;
      }
      if (res.status === 404) {
        if (card) card.hidden = true;
        renderNotice(listEl, tr("orders.off", "Order history is switched off right now."), true);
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

  if (typeof document !== "undefined" && isFn(document.addEventListener)) {
    document.addEventListener("yl-language-changed", () => {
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

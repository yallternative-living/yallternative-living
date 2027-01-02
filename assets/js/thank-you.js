/* ==========================================================
   Y'ALLTERNATIVE LIVING | thank-you.html page logic
   Loaded `defer`, after main.js and cart.js (both also deferred, so
   document-order defer execution guarantees window.plausible (Umami adapter)
   and window.YLCart already exist by the time this runs).

   This page is the Stripe Checkout success_url target (see
   workers/checkout.js). Two things happen here:
     1. Fire a best-effort "Purchase" analytics event -- the last step of the
        conversion funnel, with NO properties. The money is not booked here:
        workers/routes/stripe-webhook.js sends the revenue from the server,
        off the amount Stripe actually captured, so orders from shoppers who
        block the tracker or never come back still count and no order is
        counted twice. See docs/ANALYTICS.md.
     2. Clear the local cart, since the order that was in it just went
        through.
   Both are once per order, keyed off the redirect's session_id (see
   claimSession below), and both are best-effort: neither ever blocks
   rendering the "thanks!" page if something above fails or these globals
   aren't ready yet.
   ========================================================== */
/* global module, require */
(function () {
  "use strict";

  var utils =
    (typeof window !== "undefined" && window.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var money = utils.money;
  var pickupLabelFor = (evt) => {
    var cart =
      (typeof window !== "undefined" && window.YLCart) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./cart.js")
        : null);
    return cart && typeof cart.pickupLabelFor === "function" ? cart.pickupLabelFor(evt) : "";
  };
  var safeLinkUrl = utils.safeLinkUrl;
  var tr = utils.tr;

  /* Both of those are once-per-order actions, but nothing stopped this page
     from running them again on every load of the same URL. Refreshing the
     thank-you page (or hitting Back to it after shopping on) re-fired the
     Purchase event, double-counting that order's revenue in Umami, and
     re-ran YLCart.clear(), silently emptying a cart the shopper had already
     started refilling. The Worker always appends session_id to success_url
     (see workers/checkout.js), so that id is the honest "this is a fresh
     post-checkout redirect" signal: remember the last one handled and skip
     both actions for a repeat. No session_id at all means this isn't a
     checkout redirect, so neither action belongs. */
  var SEEN_KEY = "yl-thankyou-session";
  var CART_STORAGE_KEY = "yl-cart-v1";
  var PICKUP_MARKET_STORAGE_KEY = "yl_cart_pickup_market";
  var PICKUP_SNAPSHOT_PREFIX = "yl-thankyou-pickup:";
  var WORKSHOP_SNAPSHOT_PREFIX = "yl-thankyou-workshops:";
  var PURCHASED_SNAPSHOT_PREFIX = "yl-thankyou-purchased:";
  var GIFT_CARD_ID = "yallternative-gift-card";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var productDetailsLoadPromise = null;

  function safeIcsUri(value) {
    return typeof value === "string" && /^data:text\/calendar;/i.test(value) ? value : "";
  }

  function slugifyWorkshop(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function workshopIdOf(ev) {
    if (!ev || typeof ev !== "object") return "";
    if (typeof ev.id === "string" && ev.id.trim()) return ev.id.trim();
    return slugifyWorkshop([ev.name, ev.date].filter(Boolean).join(" "));
  }

  function extractWorkshopIdsFromCartItems(items) {
    var list = Array.isArray(items) ? items : [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var rawId = list[i] && typeof list[i].id === "string" ? list[i].id.trim() : "";
      if (rawId.indexOf("ticket-") !== 0) continue;
      var wid = rawId.slice("ticket-".length).trim();
      if (wid && !seen[wid]) {
        seen[wid] = true;
        out.push(wid);
      }
    }
    return out;
  }

  function snapshotWorkshopIds(id) {
    var items = [];
    try {
      if (window.YLCart && typeof window.YLCart.items === "function") {
        items = window.YLCart.items();
      }
    } catch {
      items = [];
    }
    if (!Array.isArray(items) || !items.length) {
      try {
        var raw = window.localStorage.getItem(CART_STORAGE_KEY);
        items = raw ? JSON.parse(raw) : [];
      } catch {
        items = [];
      }
    }
    var ids = extractWorkshopIdsFromCartItems(items);
    if (ids.length && id) {
      try {
        window.sessionStorage.setItem(WORKSHOP_SNAPSHOT_PREFIX + id, JSON.stringify(ids));
      } catch {
        /* sessionStorage blocked: caller still receives `ids` for this load */
      }
    }
    return ids;
  }

  function readWorkshopIds(id) {
    if (id) {
      try {
        var saved = window.sessionStorage.getItem(WORKSHOP_SNAPSHOT_PREFIX + id);
        if (saved) {
          var parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length) return parsed;
        }
      } catch {
        /* sessionStorage blocked or malformed: fall back to cart snapshot */
      }
    }
    return snapshotWorkshopIds(id);
  }

  function extractPurchasedIdsFromCartItems(items) {
    var list = Array.isArray(items) ? items : [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var rawId = list[i] && typeof list[i].id === "string" ? list[i].id.trim() : "";
      if (
        !rawId ||
        rawId.indexOf("ticket-") === 0 ||
        rawId === GIFT_CARD_ID ||
        rawId === "gift-card"
      ) {
        continue;
      }
      if (!seen[rawId]) {
        seen[rawId] = true;
        out.push(rawId);
      }
    }
    return out;
  }

  function readStoredCartItems() {
    var items = [];
    try {
      if (window.YLCart && typeof window.YLCart.items === "function") {
        items = window.YLCart.items();
      }
    } catch {
      items = [];
    }
    if (!Array.isArray(items) || !items.length) {
      try {
        var raw = window.localStorage.getItem(CART_STORAGE_KEY);
        var parsed = raw ? JSON.parse(raw) : null;
        items = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed.items)
            ? parsed.items
            : [];
      } catch {
        items = [];
      }
    }
    return items;
  }

  function snapshotPurchasedIds(id) {
    var ids = extractPurchasedIdsFromCartItems(readStoredCartItems());
    if (ids.length && id) {
      try {
        window.sessionStorage.setItem(PURCHASED_SNAPSHOT_PREFIX + id, JSON.stringify(ids));
      } catch {
        /* sessionStorage blocked: caller still receives `ids` for this load */
      }
    }
    return ids;
  }

  function readPurchasedIds(id) {
    if (id) {
      try {
        var saved = window.sessionStorage.getItem(PURCHASED_SNAPSHOT_PREFIX + id);
        if (saved) {
          var parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length) return parsed;
        }
      } catch {
        /* sessionStorage blocked or malformed: fall back to cart snapshot */
      }
    }
    return snapshotPurchasedIds(id);
  }

  function ensureProductDetailsLoaded() {
    if (typeof window !== "undefined" && window.YL_PRODUCT_DETAILS) {
      return Promise.resolve(window.YL_PRODUCT_DETAILS);
    }
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve(null);
    }
    if (productDetailsLoadPromise) return productDetailsLoadPromise;
    productDetailsLoadPromise = new Promise(function (resolve) {
      var existing =
        typeof document.querySelector === "function"
          ? document.querySelector('script[src*="products-details-data.js"]')
          : null;
      var finish = function () {
        resolve((typeof window !== "undefined" && window.YL_PRODUCT_DETAILS) || null);
      };
      if (existing && typeof existing.addEventListener === "function") {
        existing.addEventListener("load", finish, { once: true });
        existing.addEventListener("error", finish, { once: true });
        return;
      }
      var parent = document.head || document.body || document.documentElement;
      if (!parent || typeof parent.appendChild !== "function") {
        productDetailsLoadPromise = null;
        return resolve(null);
      }
      var s = document.createElement("script");
      s.src = "/assets/js/products-details-data.js?v=2.0";
      s.async = true;
      var onError = function () {
        if (s.parentNode && typeof s.parentNode.removeChild === "function") {
          s.parentNode.removeChild(s);
        }
        productDetailsLoadPromise = null;
        resolve(null);
      };
      if (typeof s.addEventListener === "function") {
        s.addEventListener("load", finish, { once: true });
        s.addEventListener("error", onError, { once: true });
      } else {
        s.onload = finish;
        s.onerror = onError;
      }
      parent.appendChild(s);
    });
    return productDetailsLoadPromise;
  }

  function getCrossSellCandidates(purchasedIds) {
    var catalog =
      typeof window !== "undefined" &&
      window.YL_PRODUCTS &&
      Array.isArray(window.YL_PRODUCTS.products)
        ? window.YL_PRODUCTS.products
        : [];
    if (!catalog.length) return [];
    var cardUtils = typeof window !== "undefined" ? window.YL_CARD_UTILS : null;
    var isSoldOut = function (p) {
      if (cardUtils && typeof cardUtils.isSoldOutProduct === "function") {
        return cardUtils.isSoldOutProduct(p);
      }
      return !!(p && (p.inStock === false || (typeof p.stock === "number" && p.stock <= 0)));
    };
    var purchasedMap = Object.create(null);
    var list = Array.isArray(purchasedIds) ? purchasedIds : [];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] === "string" && list[i]) purchasedMap[list[i]] = true;
    }
    var byId = Object.create(null);
    for (var c = 0; c < catalog.length; c++) {
      if (catalog[c] && catalog[c].id) byId[catalog[c].id] = catalog[c];
    }
    var details = (typeof window !== "undefined" && window.YL_PRODUCT_DETAILS) || null;
    var pairs = Object.create(null);
    for (var j = 0; j < list.length; j++) {
      var pid = list[j];
      var linked =
        (details && details[pid] && Array.isArray(details[pid].pairsWith)
          ? details[pid].pairsWith
          : null) ||
        (byId[pid] && Array.isArray(byId[pid].pairsWith) ? byId[pid].pairsWith : null) ||
        [];
      for (var k = 0; k < linked.length; k++) {
        var target = linked[k];
        if (typeof target === "string" && target) {
          pairs[target] = (pairs[target] || 0) + 1;
        }
      }
    }
    var ranked = [];
    for (var idx = 0; idx < catalog.length; idx++) {
      var p = catalog[idx];
      if (
        !p ||
        !p.id ||
        purchasedMap[p.id] ||
        p.comingSoon ||
        p.id === GIFT_CARD_ID ||
        p.id === "gift-card" ||
        isSoldOut(p)
      ) {
        continue;
      }
      var hasVariants = !!(
        p.variants &&
        Array.isArray(p.variants.options) &&
        p.variants.options.length
      );
      if (
        hasVariants &&
        cardUtils &&
        typeof cardUtils.cardDefaultOption === "function" &&
        !cardUtils.cardDefaultOption(p)
      ) {
        continue;
      }
      ranked.push({
        product: p,
        pairScore: pairs[p.id] || 0,
        featured: p.featured ? 1 : 0,
        idx: idx
      });
    }
    ranked.sort(function (a, b) {
      return b.pairScore - a.pairScore || b.featured - a.featured || a.idx - b.idx;
    });
    var out = [];
    for (var r = 0; r < ranked.length && out.length < 3; r++) {
      out.push(ranked[r].product);
    }
    return out;
  }

  function renderCrossSellRail(purchasedIds, kind, isBuyNow, savedWorkshopIds) {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var section = document.getElementById("thankYouCrossSell");
    var grid = document.getElementById("thankYouCrossSellGrid");
    if (!section || !grid || typeof document.createElement !== "function") return;
    var hasPurchased = Array.isArray(purchasedIds) && purchasedIds.length > 0;
    var hasWorkshops = Array.isArray(savedWorkshopIds) && savedWorkshopIds.length > 0;
    if (isBuyNow || kind === "workshop" || (!hasPurchased && hasWorkshops)) {
      section.hidden = true;
      return;
    }
    var picks = getCrossSellCandidates(purchasedIds);
    if (!picks.length) {
      section.hidden = true;
      return;
    }
    var eyebrowEl = document.getElementById("thankYouCrossSellEyebrow");
    var titleEl = document.getElementById("thankYouCrossSellTitle");
    var ledeEl = document.getElementById("thankYouCrossSellLede");
    var statusEl = document.getElementById("thankYouCrossSellStatus");
    if (eyebrowEl) {
      eyebrowEl.textContent = tr("thankYou.crossSellEyebrow", "Pairs Well With Your Order");
    }
    if (titleEl) {
      titleEl.textContent = tr("thankYou.crossSellTitle", "Round Out Your Apothecary");
    }
    if (ledeEl) {
      ledeEl.textContent = tr(
        "thankYou.crossSellLede",
        "Small-batch pairings picked to go with what you ordered. Add any item straight to your cart."
      );
    }
    var cardUtils = typeof window !== "undefined" ? window.YL_CARD_UTILS : null;
    grid.textContent = "";
    for (var i = 0; i < picks.length; i++) {
      (function (p) {
        var opt =
          cardUtils && typeof cardUtils.cardDefaultOption === "function"
            ? cardUtils.cardDefaultOption(p)
            : null;
        var basePrice = Number(p.price) || 0;
        var delta = opt && isFinite(Number(opt.priceDelta)) ? Number(opt.priceDelta) : 0;
        var displayPrice = basePrice + delta;
        var priceText =
          typeof money === "function" ? money(displayPrice) : "$" + displayPrice.toFixed(2);
        var href = "products/" + encodeURIComponent(p.id) + ".html";
        var card = document.createElement("article");
        card.setAttribute("data-product-id", p.id);

        if (p.image) {
          var mediaLink = document.createElement("a");
          mediaLink.setAttribute("href", href);
          mediaLink.setAttribute("aria-hidden", "true");
          mediaLink.setAttribute("tabindex", "-1");
          var img = document.createElement("img");
          img.setAttribute(
            "src",
            p.image.charAt(0) === "/" || /^https?:\/\//i.test(p.image) ? p.image : "/" + p.image
          );
          img.setAttribute("alt", "");
          img.setAttribute("width", "240");
          img.setAttribute("height", "180");
          img.setAttribute("loading", "lazy");
          img.setAttribute("decoding", "async");
          mediaLink.appendChild(img);
          card.appendChild(mediaLink);
        }

        var nameLink = document.createElement("a");
        nameLink.setAttribute("href", href);
        nameLink.textContent = p.name || p.id;
        card.appendChild(nameLink);

        var meta = document.createElement("p");
        meta.textContent = opt && opt.label ? priceText + " \u00b7 " + opt.label : priceText;
        card.appendChild(meta);

        var addBtn = document.createElement("button");
        addBtn.setAttribute("type", "button");
        addBtn.className = "btn btn-outline btn-sm";
        addBtn.setAttribute("data-cross-sell-add", p.id);
        var addLabel = tr("tpl.upsellAdd", { price: priceText }, "+ Add " + priceText);
        addBtn.textContent = addLabel;
        addBtn.setAttribute("aria-label", (p.name || p.id) + " — " + addLabel);
        var resetTimer = null;
        if (typeof addBtn.addEventListener === "function") {
          addBtn.addEventListener("click", function () {
            if (
              typeof window !== "undefined" &&
              window.YLCart &&
              typeof window.YLCart.add === "function"
            ) {
              window.YLCart.add({
                id: p.id,
                name: p.name || p.id,
                price: basePrice,
                image: p.image || "",
                category: p.category || "",
                variantName: opt && p.variants && p.variants.name ? p.variants.name : "",
                variantLabel: opt && opt.label ? opt.label : "",
                variantDelta: delta,
                maxQty: typeof p.stock === "number" && p.stock > 0 ? p.stock : null,
                qty: 1
              });
            }
            addBtn.textContent = tr("cart.upsellAdded", "Added");
            if (statusEl) {
              statusEl.textContent = tr("thankYou.crossSellAddedStatus", "Added to cart.");
            }
            clearTimeout(resetTimer);
            resetTimer = setTimeout(function () {
              addBtn.textContent = addLabel;
            }, 2000);
          });
        }
        card.appendChild(addBtn);
        grid.appendChild(card);
      })(picks[i]);
    }
    section.hidden = false;
  }

  function loadCrossSellRail(purchasedIds, kind, isBuyNow, savedWorkshopIds) {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var section = document.getElementById("thankYouCrossSell");
    if (!section) return;
    var hasPurchased = Array.isArray(purchasedIds) && purchasedIds.length > 0;
    var hasWorkshops = Array.isArray(savedWorkshopIds) && savedWorkshopIds.length > 0;
    if (isBuyNow || kind === "workshop" || (!hasPurchased && hasWorkshops)) {
      section.hidden = true;
      return;
    }
    if (hasPurchased && !(typeof window !== "undefined" && window.YL_PRODUCT_DETAILS)) {
      ensureProductDetailsLoaded().then(function () {
        renderCrossSellRail(purchasedIds, kind, isBuyNow, savedWorkshopIds);
      });
    } else {
      renderCrossSellRail(purchasedIds, kind, isBuyNow, savedWorkshopIds);
    }
  }

  function findWorkshopEvent(workshopId) {
    if (!workshopId) return null;
    var data = typeof window !== "undefined" && window.YL_EVENTS;
    if (!data) return null;
    var pools = [data.workshops, data.upcoming, data.past];
    for (var p = 0; p < pools.length; p++) {
      var list = Array.isArray(pools[p]) ? pools[p] : [];
      for (var i = 0; i < list.length; i++) {
        var ev = list[i];
        if (!ev) continue;
        var tid = typeof ev.ticketId === "string" ? ev.ticketId.replace(/^ticket-/, "").trim() : "";
        if (workshopIdOf(ev) === workshopId || (tid && tid === workshopId)) return ev;
      }
    }
    return null;
  }

  function snapshotPickupMarket(id) {
    var raw;
    try {
      raw = String(window.localStorage.getItem(PICKUP_MARKET_STORAGE_KEY) || "").trim();
    } catch {
      raw = "";
    }
    if (raw && id) {
      try {
        window.sessionStorage.setItem(PICKUP_SNAPSHOT_PREFIX + id, raw);
      } catch {
        /* sessionStorage blocked: caller still receives `raw` for this load */
      }
    }
    return raw;
  }

  function readPickupMarket(id) {
    if (id) {
      try {
        var saved = String(window.sessionStorage.getItem(PICKUP_SNAPSHOT_PREFIX + id) || "").trim();
        if (saved) return saved;
      } catch {
        /* sessionStorage blocked: fall back to localStorage */
      }
    }
    return snapshotPickupMarket(id);
  }

  function findUpcomingPickupEvent(label) {
    if (!label) return null;
    var data = typeof window !== "undefined" && window.YL_EVENTS;
    if (!data || !Array.isArray(data.upcoming)) return null;
    for (var i = 0; i < data.upcoming.length; i++) {
      if (pickupLabelFor(data.upcoming[i]) === label) return data.upcoming[i];
    }
    return null;
  }

  /* ...and "a session_id is present" was too weak a signal on its own. The
     Worker's success_url always carries a real Stripe Checkout Session id
     (cs_live_… / cs_test_…, see workers/checkout.js). Anything else in that
     parameter is a hand-typed or shared URL rather than a completed order,
     and must not book revenue in analytics or empty a shopper's cart. */
  var SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9]+$/;
  var PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;

  function claimSession(sessionId) {
    if (!sessionId) return false;
    try {
      if (window.sessionStorage.getItem(SEEN_KEY) === sessionId) return false;
      window.sessionStorage.setItem(SEEN_KEY, sessionId);
    } catch {
      /* Storage blocked (private mode, locked-down webview): fall through and
         handle it, matching the pre-existing behaviour rather than dropping a
         real order's cart-clear on the floor. */
    }
    return true;
  }

  try {
    var rawSearch = window.location.search || "";
    var params = new URLSearchParams(rawSearch);
    var hadUrlToken = params.has("session_id") || params.has("payment_intent");
    if (
      !hadUrlToken &&
      window.history &&
      window.history.state &&
      typeof window.history.state.ylThankYouSearch === "string"
    ) {
      params = new URLSearchParams(window.history.state.ylThankYouSearch);
    }
    var sessionId = (params.get("session_id") || "").trim();
    var paymentIntentId = (params.get("payment_intent") || "").trim();
    if (!sessionId && PAYMENT_INTENT_ID_RE.test(paymentIntentId)) {
      sessionId = paymentIntentId;
    }
    if (hadUrlToken && window.history && typeof window.history.replaceState === "function") {
      try {
        var cleanParams = new URLSearchParams(rawSearch);
        cleanParams.delete("session_id");
        cleanParams.delete("payment_intent");
        var rem = cleanParams.toString();
        var nextState = Object.assign(
          {},
          window.history.state && typeof window.history.state === "object"
            ? window.history.state
            : null,
          { ylThankYouSearch: rawSearch }
        );
        window.history.replaceState(
          nextState,
          "",
          (window.location.pathname || "") + (rem ? "?" + rem : "") + (window.location.hash || "")
        );
      } catch {
        /* ignore */
      }
    }
    var isValidSession = SESSION_ID_RE.test(sessionId) || PAYMENT_INTENT_ID_RE.test(sessionId);

    /* ?amount= and ?currency= are still on the redirect URL (the Worker puts
       them there when it creates the session) and are deliberately NOT read
       any more. They were only ever an analytics hint, and analytics no longer
       takes its figure from the browser at all -- the Stripe webhook books the
       captured amount server-side. Everything on screen comes from
       /api/order-summary. Reading them again would be re-opening the hole
       verify-D H-1 closed, where a hand-typed ?amount=9999 painted a receipt. */

    /* Nothing below books revenue, empties the cart or says "paid" on the
       strength of the URL alone: a session id and an amount are hints, and
       a hand-typed ?session_id=cs_live_x&amount=9999 used to paint a full
       "Payment Received" receipt (verify-D H-1). The Worker's
       /api/order-summary is the only proof; confirmOrder() runs once it has
       answered paid + complete, and the page says so honestly until then. */
    function confirmOrder(checkoutSource) {
      if (checkoutSource !== "buy_now") {
        snapshotPickupMarket(sessionId);
        snapshotWorkshopIds(sessionId);
        snapshotPurchasedIds(sessionId);
      }
      if (!claimSession(sessionId)) return;
      if (typeof window.plausible === "function") {
        /* NO `revenue` AND NO `currency` HERE ANY MORE, on purpose.

         Revenue is booked once, server-side, by the Stripe webhook
         (workers/routes/stripe-webhook.js sends "Order Paid" with the amount
         Stripe actually captured). That is the only figure that is complete:
         this page never runs for a shopper who blocks the tracker, closes the
         tab on the Stripe redirect, or pays and never comes back -- and every
         one of those is a real order with real money in it.

         Keeping `revenue` here as well would double-count every order that
         DOES land on this page, because Umami's Revenue report sums the
         property wherever it finds it and has no idea the two events describe
         one payment. So the split is: the server owns the money, the browser
         owns the funnel. `Purchase` stays exactly where it was as the last
         step of the Product View -> ... -> Purchase funnel, and it now carries
         no properties at all. */
        window.plausible("Purchase");
      }
      if (
        checkoutSource !== "buy_now" &&
        window.YLCart &&
        typeof window.YLCart.clear === "function"
      ) {
        window.YLCart.clear();
      }
    }

    /* No invented total. The receipt block stays hidden unless the redirect
       actually carried a usable amount -- the old hardcoded placeholder total
       was printed for every order whose amount was missing, which read as a
       real charge the shopper never made. */
    var amountGroup = document.getElementById("thankYouAmountGroup");
    var amountDisplay = document.getElementById("thankYouAmountDisplay");
    /* ...and only for a real checkout redirect: a hand-typed
       ?session_id=hello&amount=5 used to print "$5.00" under "Verified
       Stripe Payment". */
    if (amountDisplay) amountDisplay.textContent = "";
    if (amountGroup) amountGroup.hidden = true;

    var eyebrowEl = document.getElementById("thankYouEyebrow");
    var titleEl = document.getElementById("thankYouTitle");
    var ledeEl = document.getElementById("thankYouLede");
    var cardEl = document.getElementById("thankYouCard");
    var badgeWrapEl = document.getElementById("thankYouBadgeWrap");
    /* The badge's FIRST span is the 8px pulse dot (aria-hidden), not the
       label. Selecting "span" landed "Payment Received" inside the dot, where
       it wrapped at 8px wide and overlapped the real label beside it -- a
       doubled, staggered "Payment Received" on every confirmed order. */
    var badgeText = cardEl
      ? cardEl.querySelector(".receipt-status-badge span:not(.status-pulse)")
      : null;

    /* The two receipt-card pieces that flatly assert "paid" no matter what:
       the "Paid securely through Stripe" pill and the timeline's first step
       ("Order Placed \u2014 Payment confirmed", rendered with a completed
       checkmark). Both ship `hidden` in the HTML and are only earned once
       the Worker actually confirms payment below -- showUnconfirmed() must
       never let them stand next to "Not confirmed yet" / "couldn't confirm
       this order". */
    var securePillEl = document.getElementById("thankYouSecurePill");
    var subCardEl = document.getElementById("thankYouSubscriptionCard");
    var subTitleEl = document.getElementById("thankYouSubTitle");
    var subManageLinkEl = document.getElementById("thankYouSubManageLink");
    var subCadenceLabelEl = document.getElementById("thankYouSubCadenceLabel");
    var subCadenceValEl = document.getElementById("thankYouSubCadenceVal");
    var subRenewalLabelEl = document.getElementById("thankYouSubRenewalLabel");
    var subRenewalValEl = document.getElementById("thankYouSubRenewalVal");
    var subSavingsLabelEl = document.getElementById("thankYouSubSavingsLabel");
    var subSavingsValEl = document.getElementById("thankYouSubSavingsVal");
    var subNoteEl = document.getElementById("thankYouSubNote");
    var loyaltyRowEl = document.getElementById("thankYouLoyaltyRow");
    var loyaltyEarnedEl = document.getElementById("thankYouLoyaltyEarned");
    var timelineEl = document.getElementById("thankYouTimeline");
    var timelineStep1SubEl = document.getElementById("thankYouTimelineStep1Sub");
    var timelineLine1El = document.getElementById("thankYouTimelineLine1");
    var timelineStep2El = document.getElementById("thankYouTimelineStep2");
    var timelineStep3TitleEl = document.getElementById("thankYouTimelineStep3Title");
    var timelineStep3SubEl = document.getElementById("thankYouTimelineStep3Sub");
    var pickupDetailsEl = document.getElementById("thankYouPickupDetails");
    var pickupNameEl = document.getElementById("thankYouPickupName");
    var pickupDateEl = document.getElementById("thankYouPickupDate");
    var pickupVenueEl = document.getElementById("thankYouPickupVenue");
    var pickupDirectionsEl = document.getElementById("thankYouPickupDirections");
    var pickupGoogleMapsEl = document.getElementById("thankYouPickupGoogleMaps");
    var pickupAppleMapsEl = document.getElementById("thankYouPickupAppleMaps");
    var pickupCalendarEl = document.getElementById("thankYouPickupCalendar");
    var pickupGoogleCalEl = document.getElementById("thankYouPickupGoogleCal");
    var pickupIcsEl = document.getElementById("thankYouPickupIcs");
    var pickupFallbackEl = document.getElementById("thankYouPickupFallback");
    var workshopDetailsEl = document.getElementById("thankYouWorkshopDetails");
    var workshopFallbackEl = document.getElementById("thankYouWorkshopFallback");
    var referralCardEl = document.getElementById("thankYouReferralCard");
    var referralLinkInputEl = document.getElementById("thankYouReferralLink");
    var referralCodeEl = document.getElementById("thankYouReferralCode");
    var referralCopyBtnEl = document.getElementById("copyReferralLinkBtn");
    var referralShareBtnEl = document.getElementById("shareReferralBtn");
    var referralCopyStatusEl = document.getElementById("referralCopyStatus");
    var referralShareUrl = "";
    var referralCodeValue = "";
    var referralLoadedForSession = "";

    function promoCodesEnabled() {
      var site =
        typeof window !== "undefined" && window.YL_CONTENT && window.YL_CONTENT.site
          ? window.YL_CONTENT.site
          : null;
      return !site || site.enablePromoCodes !== false;
    }

    function hideReferralCard() {
      if (referralCardEl) referralCardEl.hidden = true;
    }

    var referralCopyResetTimer = null;

    function copyReferralText(text, btn, defaultLabel) {
      if (!text) return;
      var labelSpan = btn ? btn.querySelector(".copy-text") || btn.querySelector("span") : null;
      var showResult = function (label, announcement) {
        if (labelSpan) {
          labelSpan.textContent = label;
          if (referralCopyResetTimer !== null) {
            if (typeof window.clearTimeout === "function") {
              window.clearTimeout(referralCopyResetTimer);
            } else if (typeof clearTimeout === "function") {
              clearTimeout(referralCopyResetTimer);
            }
            referralCopyResetTimer = null;
          }
          if (typeof window.setTimeout === "function") {
            referralCopyResetTimer = window.setTimeout(function () {
              referralCopyResetTimer = null;
              labelSpan.textContent = defaultLabel;
            }, 2500);
          }
        }
        if (referralCopyStatusEl) referralCopyStatusEl.textContent = announcement;
      };
      var selectFallback = function () {
        if (referralLinkInputEl) {
          try {
            if (typeof referralLinkInputEl.focus === "function") referralLinkInputEl.focus();
            if (typeof referralLinkInputEl.select === "function") referralLinkInputEl.select();
            if (typeof referralLinkInputEl.setSelectionRange === "function") {
              referralLinkInputEl.setSelectionRange(0, referralLinkInputEl.value.length);
            }
          } catch {
            /* selection API unavailable: the link is still visible in the input */
          }
        }
        showResult(
          "Select & copy",
          "Copying is not available here. Your referral link is selected; copy it by hand."
        );
      };
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        navigator.clipboard
          .writeText(text)
          .then(function () {
            showResult("Copied!", "Referral link copied.");
          })
          .catch(selectFallback);
      } else {
        selectFallback();
      }
    }

    if (referralCopyBtnEl) {
      referralCopyBtnEl.addEventListener("click", function () {
        copyReferralText(referralShareUrl, referralCopyBtnEl, "Copy Link");
      });
    }
    if (referralShareBtnEl) {
      referralShareBtnEl.addEventListener("click", function () {
        if (!referralShareUrl) return;
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
          navigator
            .share({
              title: "Give $5, Get $5 at Y'allternative Living",
              text:
                "Get $5 off your first $20+ order of handmade self-care from Y'allternative Living with code " +
                referralCodeValue +
                ":",
              url: referralShareUrl
            })
            .catch(function () {});
        } else {
          copyReferralText(referralShareUrl, referralCopyBtnEl, "Copy Link");
        }
      });
    }

    function loadReferralCard(confirmedSessionId) {
      if (!referralCardEl || !confirmedSessionId || !promoCodesEnabled()) {
        hideReferralCard();
        return;
      }
      if (referralLoadedForSession === confirmedSessionId && referralShareUrl) {
        referralCardEl.hidden = false;
        return;
      }
      referralLoadedForSession = confirmedSessionId;
      fetch("/api/referral", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: confirmedSessionId })
      })
        .then(function (res) {
          return res && res.ok ? res.json() : null;
        })
        .then(function (data) {
          if (!data || data.configured !== true || !data.shareUrl || !data.code) {
            hideReferralCard();
            return;
          }
          referralShareUrl = String(data.shareUrl);
          referralCodeValue = String(data.code);
          if (referralLinkInputEl) referralLinkInputEl.value = referralShareUrl;
          if (referralCodeEl) referralCodeEl.textContent = referralCodeValue;
          referralCardEl.hidden = false;
        })
        .catch(function () {
          hideReferralCard();
        });
    }

    var confirmedState = null;
    var orderConfirmed = false;
    var summaryPending = false;

    function hideSubscriptionCard() {
      if (subCardEl) subCardEl.hidden = true;
    }

    function cadenceTextFor(sub) {
      if (!sub) return "";
      if (sub.intervalKey === "every-60-days") {
        return tr("thankYou.subCadence60", null, "Every 60 days");
      }
      if (sub.intervalKey === "every-90-days") {
        return tr("thankYou.subCadence90", null, "Every 90 days");
      }
      if (sub.intervalKey === "every-30-days") {
        return tr("thankYou.subCadence30", null, "Every 30 days");
      }
      return String(sub.cadenceLabel || "");
    }

    function renderSubscriptionCard(sub) {
      if (!subCardEl || !sub || sub.isSubscription !== true) {
        hideSubscriptionCard();
        return;
      }
      if (subTitleEl) {
        subTitleEl.textContent = tr("thankYou.subActiveTitle", null, "Subscribe & Save Active");
      }
      if (subManageLinkEl) {
        subManageLinkEl.textContent = tr(
          "thankYou.subManageLink",
          null,
          "Manage subscription \u2192"
        );
        var href =
          typeof sub.managePath === "string" && sub.managePath === "/orders.html"
            ? "orders.html"
            : "orders.html";
        subManageLinkEl.setAttribute("href", href);
      }
      if (subCadenceLabelEl) {
        subCadenceLabelEl.textContent = tr("thankYou.subCadenceLabel", null, "Cadence");
      }
      if (subCadenceValEl) {
        subCadenceValEl.textContent = cadenceTextFor(sub);
      }
      if (subRenewalLabelEl) {
        subRenewalLabelEl.textContent = tr("thankYou.subNextRenewalLabel", null, "Next renewal");
      }
      if (subRenewalValEl) {
        var renewalDate = sub.nextRenewalAt ? new Date(sub.nextRenewalAt) : null;
        subRenewalValEl.textContent =
          renewalDate && !isNaN(renewalDate.getTime()) ? dayOf(renewalDate, true) : "\u2014";
      }
      if (subSavingsLabelEl) {
        subSavingsLabelEl.textContent = tr("thankYou.subSavingsLabel", null, "Savings");
      }
      if (subSavingsValEl) {
        var pct = Number(sub.discountPercent);
        subSavingsValEl.textContent =
          isFinite(pct) && pct > 0
            ? tr(
                "tpl.thankYouSubSavings",
                { percent: String(Math.round(pct)) },
                Math.round(pct) + "% off"
              )
            : "\u2014";
      }
      if (subNoteEl) {
        subNoteEl.textContent = tr(
          "thankYou.subAutoRenewNote",
          null,
          "Renews automatically unless skipped, paused, or canceled anytime on Your Orders."
        );
      }
      subCardEl.hidden = false;
    }

    function renderLoyaltyEarned(loyaltyCfg, earnedPts) {
      if (!loyaltyRowEl) return;
      if (earnedPts > 0 && loyaltyEarnedEl) {
        var ptsUnit = earnedPts === 1 ? loyaltyCfg.singular : loyaltyCfg.name;
        loyaltyEarnedEl.textContent = tr(
          "tpl.thankYouEarnedPoints",
          { emoji: loyaltyCfg.emoji, points: String(earnedPts), unit: ptsUnit },
          loyaltyCfg.emoji + " You earned " + earnedPts + " " + ptsUnit + " on this order"
        );
        loyaltyRowEl.hidden = false;
      } else {
        loyaltyRowEl.hidden = true;
      }
    }

    function hidePickupCard() {
      if (pickupDetailsEl) pickupDetailsEl.hidden = true;
      if (pickupFallbackEl) pickupFallbackEl.hidden = true;
      if (workshopDetailsEl) workshopDetailsEl.hidden = true;
      if (workshopFallbackEl) workshopFallbackEl.hidden = true;
    }

    function makeWorkshopIcon(name) {
      var makeNode = function (tag, attrs) {
        var el =
          typeof document.createElementNS === "function"
            ? document.createElementNS(SVG_NS, tag)
            : document.createElement(tag);
        for (var k in attrs) {
          if (Object.prototype.hasOwnProperty.call(attrs, k)) {
            el.setAttribute(k, String(attrs[k]));
          }
        }
        return el;
      };
      var svg = makeNode("svg", {
        class: "yl-icon workshop-meta-icon",
        width: "15",
        height: "15",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true"
      });
      if (name === "calendar") {
        svg.appendChild(
          makeNode("rect", { x: "3", y: "4", width: "18", height: "18", rx: "2", ry: "2" })
        );
        svg.appendChild(makeNode("line", { x1: "16", y1: "2", x2: "16", y2: "6" }));
        svg.appendChild(makeNode("line", { x1: "8", y1: "2", x2: "8", y2: "6" }));
        svg.appendChild(makeNode("line", { x1: "3", y1: "10", x2: "21", y2: "10" }));
      } else if (name === "pin") {
        svg.appendChild(makeNode("path", { d: "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" }));
        svg.appendChild(makeNode("circle", { cx: "12", cy: "10", r: "3" }));
      } else if (name === "download") {
        svg.appendChild(makeNode("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }));
        svg.appendChild(makeNode("polyline", { points: "7 10 12 15 17 10" }));
        svg.appendChild(makeNode("line", { x1: "12", y1: "15", x2: "12", y2: "3" }));
      }
      return svg;
    }

    function renderWorkshopDetails(kind, workshopIds) {
      var ids = Array.isArray(workshopIds) ? workshopIds : [];
      var matched = [];
      for (var i = 0; i < ids.length; i++) {
        var found = findWorkshopEvent(ids[i]);
        if (found) matched.push(found);
      }
      if (!matched.length) {
        if (workshopDetailsEl) {
          workshopDetailsEl.hidden = true;
          workshopDetailsEl.textContent = "";
        }
        if (workshopFallbackEl) workshopFallbackEl.hidden = kind !== "workshop";
        return false;
      }
      if (!workshopDetailsEl || typeof document.createElement !== "function") {
        if (workshopFallbackEl) workshopFallbackEl.hidden = kind !== "workshop";
        return false;
      }
      var helpers = (typeof window !== "undefined" && window.YL_EVENT_HELPERS) || {};
      workshopDetailsEl.textContent = "";
      for (var j = 0; j < matched.length; j++) {
        var ev = matched[j];
        var evName = ev.name || "Workshop";
        var itemWrap = document.createElement("div");
        itemWrap.className = "thank-you-workshop-item";

        var eyebrow = document.createElement("span");
        eyebrow.className = "pickup-card-label";
        eyebrow.textContent = tr("thankYou.workshopSeatReserved", null, "Workshop Seat Reserved");
        itemWrap.appendChild(eyebrow);

        var nameP = document.createElement("p");
        nameP.className = "pickup-card-name workshop-card-name";
        nameP.textContent = evName;
        itemWrap.appendChild(nameP);

        var dateText = typeof ev.dateLabel === "string" ? ev.dateLabel.trim() : "";
        if (dateText) {
          var dateP = document.createElement("p");
          dateP.className = "pickup-card-meta workshop-meta-row";
          dateP.appendChild(makeWorkshopIcon("calendar"));
          var dateSpan = document.createElement("span");
          dateSpan.textContent = dateText;
          dateP.appendChild(dateSpan);
          itemWrap.appendChild(dateP);
        }

        var locText =
          typeof helpers.calendarLocation === "function"
            ? helpers.calendarLocation(ev)
            : [ev.venue, ev.address, ev.location].filter(Boolean).join(", ");
        if (locText) {
          var venueP = document.createElement("p");
          venueP.className = "pickup-card-venue workshop-meta-row";
          venueP.appendChild(makeWorkshopIcon("pin"));
          var venueSpan = document.createElement("span");
          venueSpan.textContent = locText;
          venueP.appendChild(venueSpan);
          itemWrap.appendChild(venueP);
        }

        var actions = document.createElement("div");
        actions.className = "pickup-card-actions";

        var gMaps = safeLinkUrl(
          typeof helpers.generateGoogleMapsDirUrl === "function"
            ? helpers.generateGoogleMapsDirUrl(ev)
            : ""
        );
        var aMaps = safeLinkUrl(
          typeof helpers.generateAppleMapsDirUrl === "function"
            ? helpers.generateAppleMapsDirUrl(ev)
            : ""
        );
        if (gMaps && aMaps) {
          var dirP = document.createElement("p");
          dirP.className = "event-directions-links pickup-directions-links";
          var dirVars = JSON.stringify({ event: evName });
          var gFallback = "Get directions to " + evName + " on Google Maps";
          var aFallback = "Get directions to " + evName + " on Apple Maps";

          var gLink = document.createElement("a");
          gLink.className = "event-map-link";
          gLink.setAttribute("href", gMaps);
          gLink.setAttribute("target", "_blank");
          gLink.setAttribute("rel", "noopener noreferrer");
          gLink.setAttribute("data-i18n-tpl-aria-label", "tpl.directionsGoogle");
          gLink.setAttribute("data-i18n-vars", dirVars);
          gLink.setAttribute(
            "aria-label",
            tr("tpl.directionsGoogle", { event: evName }, gFallback)
          );
          gLink.textContent = "Google Maps";

          var dot = document.createElement("span");
          dot.setAttribute("aria-hidden", "true");
          dot.textContent = " \u00b7 ";

          var aLink = document.createElement("a");
          aLink.className = "event-map-link";
          aLink.setAttribute("href", aMaps);
          aLink.setAttribute("target", "_blank");
          aLink.setAttribute("rel", "noopener noreferrer");
          aLink.setAttribute("data-i18n-tpl-aria-label", "tpl.directionsApple");
          aLink.setAttribute("data-i18n-vars", dirVars);
          aLink.setAttribute("aria-label", tr("tpl.directionsApple", { event: evName }, aFallback));
          aLink.textContent = "Apple Maps";

          dirP.appendChild(gLink);
          dirP.appendChild(dot);
          dirP.appendChild(aLink);
          actions.appendChild(dirP);
        }

        var gCal = safeLinkUrl(
          typeof helpers.generateGoogleCalendarUrl === "function"
            ? helpers.generateGoogleCalendarUrl(ev)
            : ""
        );
        var icsUri = safeIcsUri(
          typeof helpers.generateIcsDataUri === "function" ? helpers.generateIcsDataUri(ev) : ""
        );
        var icsFile =
          typeof helpers.getEventIcsFilename === "function"
            ? helpers.getEventIcsFilename(ev)
            : "workshop.ics";
        if (gCal || icsUri) {
          var calWrap = document.createElement("div");
          calWrap.className = "pickup-calendar-pills workshop-calendar-pills";
          if (gCal) {
            var gCalLink = document.createElement("a");
            gCalLink.className = "event-cal-btn";
            gCalLink.setAttribute("href", gCal);
            gCalLink.setAttribute("target", "_blank");
            gCalLink.setAttribute("rel", "noopener noreferrer");
            gCalLink.appendChild(makeWorkshopIcon("calendar"));
            var gCalText = document.createElement("span");
            gCalText.textContent = "Google Calendar";
            gCalLink.appendChild(gCalText);
            calWrap.appendChild(gCalLink);
          }
          if (icsUri) {
            var icsLink = document.createElement("a");
            icsLink.className = "event-cal-btn";
            icsLink.setAttribute("href", icsUri);
            icsLink.setAttribute("download", icsFile);
            icsLink.appendChild(makeWorkshopIcon("download"));
            var icsText = document.createElement("span");
            icsText.textContent = "Apple / iCal (.ics)";
            icsLink.appendChild(icsText);
            calWrap.appendChild(icsLink);
          }
          actions.appendChild(calWrap);
        }

        if (actions.childNodes.length) itemWrap.appendChild(actions);
        workshopDetailsEl.appendChild(itemWrap);
      }
      workshopDetailsEl.hidden = false;
      if (workshopFallbackEl) workshopFallbackEl.hidden = true;
      return true;
    }

    function renderPickupDetails(kind, marketLabel) {
      if (kind !== "pickup") {
        hidePickupCard();
        return false;
      }
      var ev = findUpcomingPickupEvent(marketLabel);
      if (!ev || !pickupDetailsEl) {
        if (pickupDetailsEl) pickupDetailsEl.hidden = true;
        if (pickupFallbackEl) pickupFallbackEl.hidden = false;
        return false;
      }
      var helpers = (typeof window !== "undefined" && window.YL_EVENT_HELPERS) || {};
      var evName = ev.name || "Pop-up Market";
      if (pickupNameEl) pickupNameEl.textContent = evName;
      if (pickupDateEl) {
        var dateText = typeof ev.dateLabel === "string" ? ev.dateLabel.trim() : "";
        pickupDateEl.textContent = dateText;
        pickupDateEl.hidden = !dateText;
      }
      if (pickupVenueEl) {
        var locText =
          typeof helpers.calendarLocation === "function"
            ? helpers.calendarLocation(ev)
            : [ev.venue, ev.address, ev.location].filter(Boolean).join(", ");
        pickupVenueEl.textContent = locText;
        pickupVenueEl.hidden = !locText;
      }
      if (pickupDirectionsEl) {
        var gMaps =
          typeof helpers.generateGoogleMapsDirUrl === "function"
            ? helpers.generateGoogleMapsDirUrl(ev)
            : "";
        var aMaps =
          typeof helpers.generateAppleMapsDirUrl === "function"
            ? helpers.generateAppleMapsDirUrl(ev)
            : "";
        if (gMaps && aMaps && pickupGoogleMapsEl && pickupAppleMapsEl) {
          var dirVars = JSON.stringify({ event: evName });
          var gFallback = "Get directions to " + evName + " on Google Maps";
          var aFallback = "Get directions to " + evName + " on Apple Maps";
          pickupGoogleMapsEl.setAttribute("href", gMaps);
          pickupGoogleMapsEl.setAttribute("data-i18n-tpl-aria-label", "tpl.directionsGoogle");
          pickupGoogleMapsEl.setAttribute("data-i18n-vars", dirVars);
          pickupGoogleMapsEl.__ylOriginalAriaLabel = gFallback;
          pickupGoogleMapsEl.setAttribute(
            "aria-label",
            tr("tpl.directionsGoogle", { event: evName }, gFallback)
          );
          pickupAppleMapsEl.setAttribute("href", aMaps);
          pickupAppleMapsEl.setAttribute("data-i18n-tpl-aria-label", "tpl.directionsApple");
          pickupAppleMapsEl.setAttribute("data-i18n-vars", dirVars);
          pickupAppleMapsEl.__ylOriginalAriaLabel = aFallback;
          pickupAppleMapsEl.setAttribute(
            "aria-label",
            tr("tpl.directionsApple", { event: evName }, aFallback)
          );
          pickupDirectionsEl.hidden = false;
        } else {
          pickupDirectionsEl.hidden = true;
        }
      }
      if (pickupCalendarEl) {
        var gCal =
          typeof helpers.generateGoogleCalendarUrl === "function"
            ? helpers.generateGoogleCalendarUrl(ev)
            : "";
        var icsUri =
          typeof helpers.generateIcsDataUri === "function" ? helpers.generateIcsDataUri(ev) : "";
        var icsFile =
          typeof helpers.getEventIcsFilename === "function"
            ? helpers.getEventIcsFilename(ev)
            : "market-pickup.ics";
        if (gCal && icsUri && pickupGoogleCalEl && pickupIcsEl) {
          pickupGoogleCalEl.setAttribute("href", gCal);
          pickupIcsEl.setAttribute("href", icsUri);
          pickupIcsEl.setAttribute("download", icsFile);
          pickupCalendarEl.hidden = false;
        } else {
          pickupCalendarEl.hidden = true;
        }
      }
      pickupDetailsEl.hidden = false;
      if (pickupFallbackEl) pickupFallbackEl.hidden = true;
      return true;
    }

    /* What happens next depends on how the order reaches its buyer, and the
       page used to tell every one of them the same thing: "headed for the
       workbench ... we'll follow up once it ships", over a timeline ending
       "On Its Way - Tracking sent" -- to someone collecting at a market on
       Saturday, and to someone who had just bought an emailed gift card.
       The Worker's /api/order-summary now says which of three it is (one
       word, see its header), and these are the words for each. The ship
       sentence carries the same "1-3 business days" the FAQ, the shipping
       policy and the confirmation email state. `covered` is a $0 order a
       gift card paid for in full: Stripe sends no receipt for that, so the
       sentence must not promise one. */
    function nextStepsLede(kind, covered, hasPickupDetails, hasWorkshopDetails) {
      var receipt = covered
        ? "Nothing was charged, so Stripe won't send a receipt: your confirmation email comes from us at Y'allternative Living"
        : "Your receipt is on its way by email from Stripe";
      var key;
      var fallback;
      if (kind === "pickup") {
        if (hasPickupDetails) {
          key = covered
            ? "thankYou.ledePickupWithDetailsCovered"
            : "thankYou.ledePickupWithDetails";
          fallback =
            "Your order is in. We'll have it packed and waiting at our table\u2014your pick-up " +
            "details, directions, and calendar links are below. " +
            receipt +
            (covered
              ? " and includes the market details too."
              : ", and we've included the market details in your confirmation from us too.");
        } else {
          key = covered ? "thankYou.ledePickupCovered" : "thankYou.ledePickup";
          fallback =
            "Your order is in. We'll have it packed and waiting at our table at the market you " +
            "picked, no shipping needed. " +
            receipt +
            (covered
              ? " with the market, date, and hours."
              : ", and the market, date, and hours are in your confirmation from us.");
        }
      } else if (kind === "workshop") {
        if (hasWorkshopDetails) {
          key = covered
            ? "thankYou.ledeWorkshopWithDetailsCovered"
            : "thankYou.ledeWorkshopWithDetails";
          fallback = covered
            ? "Your workshop seat is reserved. Your venue address, directions, and calendar " +
              "invite links are below. " +
              receipt +
              "."
            : "Your workshop seat is reserved. Your venue address, directions, and calendar " +
              "invite links are below, and we've emailed a copy to your inbox.";
        } else {
          key = covered ? "thankYou.ledeWorkshopCovered" : "thankYou.ledeWorkshop";
          fallback = covered
            ? "Your workshop seat is reserved. " +
              receipt +
              " with your venue address, directions, and calendar links."
            : "Your workshop seat is reserved. " +
              receipt +
              ", and we've emailed your venue address, directions, and calendar links too.";
        }
      } else if (kind === "digital") {
        key = covered ? "thankYou.ledeDigitalCovered" : "thankYou.ledeDigital";
        fallback =
          "Your order is in, and there's nothing to ship: it's delivered by email. " +
          receipt +
          ".";
      } else {
        key = covered ? "thankYou.freeOrderLede" : "thankYou.ledeShip";
        fallback =
          "Your order is in and headed for the workbench in Landrum, SC. Most orders ship in " +
          "1\u20133 business days. " +
          receipt +
          ", and we'll send tracking the moment it ships.";
      }
      return tr(key, null, fallback);
    }
    function showTimelineFor(kind) {
      var digital = kind === "digital";
      var workshop = kind === "workshop";
      var twoStep = digital || workshop;
      if (timelineStep2El) timelineStep2El.hidden = twoStep;
      if (timelineLine1El) timelineLine1El.hidden = twoStep;
      if (timelineStep3TitleEl) {
        timelineStep3TitleEl.textContent =
          kind === "pickup"
            ? tr("thankYou.marketPickUp", null, "Market Pick-Up")
            : workshop
              ? tr("thankYou.workshopSeatReserved", null, "Workshop Seat Reserved")
              : digital
                ? tr("thankYou.deliveredByEmail", null, "Delivered By Email")
                : tr("thankYou.onItsWay", null, "On Its Way");
      }
      if (timelineStep3SubEl) {
        timelineStep3SubEl.textContent =
          kind === "pickup"
            ? tr("thankYou.packedWaiting", null, "Packed and waiting at our table")
            : workshop
              ? tr("thankYou.seeYouAtWorkshop", null, "See you at the workshop")
              : digital
                ? tr("thankYou.checkInbox", null, "Check the inbox")
                : tr("thankYou.shipsIn", null, "Ships in 1\u20133 business days");
      }
    }

    /* Reached when the Worker cannot vouch for the session: no total, no
       "paid" wording, and a pointer at the two records that do exist. */
    function showUnconfirmed(unreachable) {
      if (orderConfirmed || confirmedState) return;
      summaryPending = false;
      if (eyebrowEl) eyebrowEl.textContent = "Order Confirmation";
      if (badgeWrapEl) badgeWrapEl.hidden = true;
      if (cardEl) {
        cardEl.classList.remove("is-pending");
        /* The badge is styled for "Payment Received": without this, "Not
           confirmed yet" was shown in success green. */
        cardEl.classList.add("is-unconfirmed");
      }
      if (badgeText) badgeText.textContent = "Not confirmed yet";
      if (securePillEl) securePillEl.hidden = true;
      if (loyaltyRowEl) loyaltyRowEl.hidden = true;
      if (timelineEl) timelineEl.hidden = true;
      hideSubscriptionCard();
      hidePickupCard();
      hideReferralCard();
      if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Awaiting confirmation";
      /* Two different facts, and they used to share one sentence. The
         Worker never answering says nothing about the payment; the Worker
         answering "no paid order under this reference" does (an abandoned
         or expired checkout reads the same as a wrong id, by design). The
         cart is only emptied on a confirmed order, so in both cases it is
         still there. */
      if (ledeEl) {
        ledeEl.textContent = unreachable
          ? "We couldn't reach our order system to confirm this one just now. That says " +
            "nothing about your payment: if Stripe emailed you a receipt, your order is in."
          : "We couldn't find a finished payment for this checkout. If Stripe emailed you a " +
            "receipt, your order is in and this page is just behind; if not, nothing was " +
            "charged and your cart is still saved.";
      }
      showRetry();
    }

    /* "Not confirmed yet" used to be the end of the road: no way to ask
       again, and the one suggestion (the lookup) talks to the same Worker
       that had just failed. Now there is a button that asks again and a
       person's address, right under the sentence. Built once, with DOM
       calls only. */
    var retryWrap = null;
    function setRetryBusy(isBusy) {
      if (!retryWrap) return;
      var btn = retryWrap.querySelector ? retryWrap.querySelector("button") : null;
      if (!btn) return;
      if (isBusy) {
        if (typeof btn.setAttribute === "function") {
          btn.setAttribute("aria-busy", "true");
          btn.setAttribute("aria-disabled", "true");
        }
      } else {
        if (typeof btn.removeAttribute === "function") {
          btn.removeAttribute("aria-busy");
          btn.removeAttribute("aria-disabled");
        }
        btn.disabled = false;
      }
    }
    function showRetry() {
      if (!ledeEl || !ledeEl.parentNode || typeof document.createElement !== "function") return;
      if (!retryWrap) {
        retryWrap = document.createElement("p");
        retryWrap.className = "thank-you-retry";
        var again = document.createElement("button");
        again.type = "button";
        again.className = "btn btn-outline btn-sm";
        again.id = "thankYouCheckAgain";
        again.textContent = "Check again";
        again.addEventListener("click", function () {
          if (
            (typeof again.getAttribute === "function" &&
              again.getAttribute("aria-disabled") === "true") ||
            summaryPending ||
            orderConfirmed ||
            confirmedState
          ) {
            return;
          }
          if (typeof retryOrderSummary === "function") retryOrderSummary();
        });
        var mail = document.createElement("a");
        mail.href =
          "mailto:orders@yallternativeliving.com?subject=" +
          encodeURIComponent("Order check: " + sessionId);
        mail.textContent = "Email orders@yallternativeliving.com";
        /* Each piece is a whole text node on purpose: the translator matches
           whole nodes, and "Check again or email..." came out half Spanish. */
        var stuck = document.createElement("span");
        stuck.className = "thank-you-retry-note";
        stuck.appendChild(document.createTextNode("Still not showing? "));
        stuck.appendChild(mail);
        stuck.appendChild(document.createTextNode(" and a person will look."));
        retryWrap.appendChild(again);
        retryWrap.appendChild(stuck);
        ledeEl.parentNode.insertBefore(retryWrap, ledeEl.nextSibling);
      }
      retryWrap.hidden = false;
      setRetryBusy(false);
    }
    var retryOrderSummary = null;
    /* While the Worker has not answered, the page must not say "your order
       is in" above a card that says "Confirming payment...". */
    function showPending() {
      if (eyebrowEl) eyebrowEl.textContent = "Order Received";
      if (badgeText) badgeText.textContent = "Confirming payment\u2026";
      if (cardEl) {
        cardEl.classList.remove("is-unconfirmed");
        cardEl.classList.add("is-pending");
        cardEl.hidden = false;
      }
      if (badgeWrapEl) badgeWrapEl.hidden = false;
      if (securePillEl) securePillEl.hidden = true;
      if (loyaltyRowEl) loyaltyRowEl.hidden = true;
      if (timelineEl) timelineEl.hidden = true;
      hideSubscriptionCard();
      hidePickupCard();
      hideReferralCard();
      /* Hidden only when focus is elsewhere: hiding or natively disabling the
         button someone just pressed drops keyboard focus to <body>. Keep focus
         intact and mark the button busy/aria-disabled instead. */
      if (retryWrap) {
        setRetryBusy(true);
        var pressed = retryWrap.querySelector ? retryWrap.querySelector("button") : null;
        if (!pressed || document.activeElement !== pressed) retryWrap.hidden = true;
      }
      if (ledeEl) {
        ledeEl.textContent =
          "One moment while we confirm your payment with Stripe. This usually takes a " +
          "second or two; your order details will appear right here.";
      }
    }

    /* No valid session id means this is not a checkout redirect -- a
       bookmark, a shared link, a typed URL, or a Stripe redirect that lost
       its query string. The page used to greet all of those with "Order
       Confirmed · Receipt Issued", a "Payment Received" pill, today's date
       and an empty Order Reference row with a Copy button, i.e. a receipt
       for an order that does not exist. Say what is actually true instead
       and leave the lookup and shop links, which are the useful part. */
    if (!isValidSession) {
      if (eyebrowEl) eyebrowEl.textContent = "Order Confirmation";
      if (titleEl) titleEl.textContent = "No order to show here";
      if (ledeEl) {
        ledeEl.textContent =
          "This page fills in right after a checkout finishes. If you just placed an order, " +
          "look it up below with the reference from our order confirmation email.";
      }
      /* .is-gone collapses the space the hidden card reserves (see the
         thank-you CSS): this path is the rare one, so it takes the shift. */
      if (cardEl) {
        cardEl.classList.add("is-gone");
        cardEl.hidden = true;
      }
      if (badgeWrapEl) {
        badgeWrapEl.classList.add("is-gone");
        badgeWrapEl.hidden = true;
      }
      /* Collapsing the reserved card box pulls below-fold .reveal elements up
         into the viewport; promote any armed ones now above the fold in the
         same task so they never flash at opacity 0 before IntersectionObserver. */
      var fold =
        (typeof window !== "undefined" && window.innerHeight) ||
        (document.documentElement && document.documentElement.clientHeight) ||
        0;
      if (fold > 0 && typeof document.querySelectorAll === "function") {
        document.querySelectorAll(".reveal-armed").forEach(function (el) {
          if (
            typeof el.getBoundingClientRect === "function" &&
            el.getBoundingClientRect().top < fold
          ) {
            el.classList.remove("reveal-armed");
            el.classList.add("in");
          }
        });
      }
    } else {
      /* A real-looking redirect: show the card with the reference, but call
         it what it is until the Worker answers. Still unconfirmed at this
         point -- the fetch below hasn't answered yet -- so the "paid" pill
         and timeline stay hidden until the confirmed branch earns them. */
      showPending();
    }

    var sessionRow = document.getElementById("thankYouSessionRow");
    var sessionCode = document.getElementById("thankYouSessionCode");
    if (isValidSession && sessionRow && sessionCode) {
      sessionCode.textContent = sessionId;
      sessionRow.hidden = false;
      var ordersLink = document.getElementById("thankYouOrdersLink");
      if (ordersLink && typeof ordersLink.setAttribute === "function") {
        ordersLink.setAttribute("href", "orders.html?session_id=" + encodeURIComponent(sessionId));
      }

      /* The `amount` in the URL was computed when the Worker CREATED the
         session -- before Stripe applied any promotion code typed on the
         Stripe page -- so it can be higher than what was actually charged.
         Ask the Worker for the settled figures and, if they arrive, replace
         the hint. Best-effort: on any failure the hint stays as it was. The
         route only answers for a paid, complete session, and this side
         checks the same thing again so a partial or unexpected payload can
         never put a "verified" total on screen for money that was not
         taken. */
      /* One failed request used to be the verdict: a 500, a 429 or a
           dropped connection right after the redirect told someone who had
           just paid "Not confirmed yet" and left their cart full, one tap
           from buying it all again. The service being busy or unreachable is
           retried; an answer about the session (any other 4xx, or a body
           that says it is not paid) is not. */
      var RETRY_DELAYS_MS = [1500, 4000, 8000];
      var summaryGeneration = 0;
      var activeSummaryController = null;
      var retryTimer = null;

      var clearRetryTimer = function () {
        if (retryTimer !== null && retryTimer !== undefined) {
          if (typeof window.clearTimeout === "function") {
            window.clearTimeout(retryTimer);
          } else if (typeof clearTimeout === "function") {
            clearTimeout(retryTimer);
          }
          retryTimer = null;
        }
      };

      var cancelPendingSummary = function () {
        clearRetryTimer();
        if (activeSummaryController) {
          var toAbort = activeSummaryController;
          activeSummaryController = null;
          try {
            toAbort.abort();
          } catch {
            /* AbortController already aborted or unavailable */
          }
        }
      };

      var askAgain = function (attempt, token) {
        if (
          token !== summaryGeneration ||
          orderConfirmed ||
          confirmedState ||
          attempt >= RETRY_DELAYS_MS.length ||
          typeof window.setTimeout !== "function"
        ) {
          return false;
        }
        clearRetryTimer();
        retryTimer = window.setTimeout(function () {
          retryTimer = null;
          if (token !== summaryGeneration || orderConfirmed || confirmedState) return;
          askForSummary(attempt + 1, token);
        }, RETRY_DELAYS_MS[attempt]);
        return true;
      };
      var askForSummary = function (attempt, token) {
        if (token !== summaryGeneration || orderConfirmed || confirmedState) return;
        cancelPendingSummary();
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        activeSummaryController = controller;
        /* An answer that never comes is a failure too: without this the
             page said "One moment" for as long as it was open. */
        var limit =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(10000)
            : undefined;
        var signal;
        if (controller && limit) {
          if (typeof AbortSignal.any === "function") {
            signal = AbortSignal.any([controller.signal, limit]);
          } else {
            limit.addEventListener(
              "abort",
              function () {
                controller.abort(limit.reason);
              },
              { once: true }
            );
            signal = controller.signal;
          }
        } else if (controller) {
          signal = controller.signal;
        } else {
          signal = limit;
        }
        fetch("/api/order-summary", {
          method: "POST",
          signal: signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sessionId })
        })
          .then(function (res) {
            if (token !== summaryGeneration || orderConfirmed || confirmedState) return undefined;
            if (res.ok) return res.json();
            if (res.status === 429 || res.status >= 500) {
              var busy = new Error("order-summary busy");
              busy.retryable = true;
              throw busy;
            }
            return null;
          })
          .then(function (summary) {
            if (token !== summaryGeneration || orderConfirmed || confirmedState) return;
            if (activeSummaryController === controller) activeSummaryController = null;
            if (!summary || summary.found !== true) return showUnconfirmed();
            var paid =
              summary.paymentStatus === "paid" || summary.paymentStatus === "no_payment_required";
            if (!paid || summary.status !== "complete") return showUnconfirmed();
            if (typeof summary.amountTotalCents !== "number") return showUnconfirmed();
            if (!isFinite(summary.amountTotalCents) || summary.amountTotalCents < 0) {
              return showUnconfirmed();
            }

            orderConfirmed = true;
            summaryPending = false;
            cancelPendingSummary();

            var subscription =
              summary.isSubscription === true
                ? {
                    isSubscription: true,
                    intervalKey: String(summary.intervalKey || ""),
                    cadenceLabel: String(summary.cadenceLabel || ""),
                    discountPercent: Number(summary.discountPercent) || 0,
                    nextRenewalAt: summary.nextRenewalAt || null,
                    managePath:
                      typeof summary.managePath === "string" ? summary.managePath : "/orders.html"
                  }
                : null;
            if (eyebrowEl) {
              eyebrowEl.textContent = subscription
                ? tr(
                    "thankYou.eyebrowSubscription",
                    null,
                    "Order Confirmed \u00b7 Subscribe & Save Active"
                  )
                : "Order Confirmed \u00b7 Receipt Issued";
            }
            renderSubscriptionCard(subscription);
            if (badgeText) badgeText.textContent = "Payment Received";
            if (cardEl) cardEl.classList.remove("is-pending");
            if (securePillEl) securePillEl.hidden = false;
            if (timelineEl) timelineEl.hidden = false;
            if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Payment confirmed";
            if (retryWrap) {
              /* Confirmed after "Check again": the button goes, and the
                   focus it held goes to the heading rather than to <body>. */
              var heldFocus =
                typeof retryWrap.contains === "function" &&
                retryWrap.contains(document.activeElement);
              retryWrap.hidden = true;
              var heading = document.getElementById("thankYouTitle");
              if (heldFocus && heading && typeof heading.focus === "function") {
                heading.setAttribute("tabindex", "-1");
                heading.focus();
              }
            }
            /* An older Worker sends no `fulfillment`; that reads as a
                 parcel, which is what the page always assumed. */
            var kind =
              summary.fulfillment === "pickup" ||
              summary.fulfillment === "digital" ||
              summary.fulfillment === "workshop"
                ? summary.fulfillment
                : "ship";
            var covered = summary.amountTotalCents === 0;
            showTimelineFor(kind);
            var reviewPrompt = document.getElementById("post-purchase-review");
            if (reviewPrompt && kind !== "ship") {
              // "Once Your Box Arrives": none of these have a box.
              if (kind === "digital") reviewPrompt.hidden = true;
              else if (typeof reviewPrompt.querySelector === "function") {
                var promptTitle = reviewPrompt.querySelector("h2");
                if (promptTitle) {
                  promptTitle.textContent =
                    kind === "workshop" ? "After The Workshop" : "Once You Get It Home";
                }
              }
            }
            if (dateEl && Number(summary.createdAt) > 0) {
              dateEl.textContent = dayOf(new Date(summary.createdAt * 1000));
            }
            var isBuyNow = summary.checkoutSource === "buy_now";
            var savedPickupMarket =
              !isBuyNow && kind === "pickup" ? readPickupMarket(sessionId) : "";
            var savedWorkshopIds = !isBuyNow ? readWorkshopIds(sessionId) : [];
            var savedPurchasedIds = !isBuyNow ? readPurchasedIds(sessionId) : [];
            confirmOrder(summary.checkoutSource);
            var renderEventCards = function () {
              var hasPickupDetails = renderPickupDetails(kind, savedPickupMarket);
              var hasWorkshopDetails = renderWorkshopDetails(kind, savedWorkshopIds);
              if (ledeEl) {
                ledeEl.textContent = nextStepsLede(
                  kind,
                  covered,
                  hasPickupDetails,
                  hasWorkshopDetails
                );
              }
            };
            var needsEventHelpers =
              (kind === "pickup" && Boolean(savedPickupMarket)) || savedWorkshopIds.length > 0;
            if (
              needsEventHelpers &&
              typeof window !== "undefined" &&
              !window.YL_EVENT_HELPERS &&
              typeof document !== "undefined" &&
              typeof document.createElement === "function" &&
              (document.head || document.body)
            ) {
              var evScript = document.createElement("script");
              evScript.src = "/assets/js/event-helpers.js?v=2.0";
              evScript.async = true;
              evScript.onload = renderEventCards;
              evScript.onerror = renderEventCards;
              (document.head || document.body).appendChild(evScript);
            } else {
              renderEventCards();
            }
            if (amountDisplay) {
              amountDisplay.textContent = money(summary.amountTotalCents / 100);
            }
            if (amountGroup) amountGroup.hidden = false;

            /* Earned Alt-Points match workers/routes/stripe-webhook.js and
               workers/routes/retention-emails.js: net goods (subtotal minus
               discount, excluding shipping and tax), whole dollars * rate,
               shown only after /api/order-summary confirms a paid order. */
            var loyaltyCfg =
              typeof utils.getLoyaltyConfig === "function"
                ? utils.getLoyaltyConfig()
                : {
                    enabled: false,
                    rate: 1,
                    name: "Alt-Points",
                    singular: "Alt-Point",
                    emoji: "★"
                  };
            var hasSubtotal =
              summary.amountSubtotalCents !== undefined && summary.amountSubtotalCents !== null;
            var netGoodsCents = hasSubtotal
              ? Math.max(
                  0,
                  (Number(summary.amountSubtotalCents) || 0) -
                    Math.max(0, Number(summary.amountDiscountCents) || 0)
                )
              : Number(summary.amountTotalCents) || 0;
            var earnedPts =
              typeof utils.loyaltyPointsForCents === "function"
                ? utils.loyaltyPointsForCents(netGoodsCents, loyaltyCfg)
                : loyaltyCfg.enabled
                  ? Math.floor(Math.floor(Math.max(0, netGoodsCents) / 100) * loyaltyCfg.rate)
                  : 0;
            renderLoyaltyEarned(loyaltyCfg, earnedPts);
            loadReferralCard(sessionId);
            loadCrossSellRail(savedPurchasedIds, kind, isBuyNow, savedWorkshopIds);
            confirmedState = {
              kind: kind,
              covered: covered,
              isBuyNow: isBuyNow,
              subscription: subscription,
              savedPickupMarket: savedPickupMarket,
              savedWorkshopIds: savedWorkshopIds,
              savedPurchasedIds: savedPurchasedIds,
              loyaltyCfg: loyaltyCfg,
              earnedPts: earnedPts,
              createdAt: Number(summary.createdAt) || 0
            };

            /* Nothing charged (a gift card covered it all): Stripe sends no
                 receipt for $0, and there was no payment to secure. The order
                 reference comes in our own email (stripe-webhook.js). It used
                 to promise a Stripe receipt that never came (2026-12 audit). */
            if (summary.amountTotalCents === 0) {
              if (badgeText) badgeText.textContent = "Order Confirmed";
              if (securePillEl) securePillEl.hidden = true;
              if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Covered in full";
              if (eyebrowEl) eyebrowEl.textContent = "Order Confirmed";
            }

            /* Stripe folds a redeemed gift card into the same discount
                 figure as a promo code (the Worker applies gift cards as a
                 single-use coupon), so split the two and name each honestly:
                 a shopper who paid with a gift card did not use a "coupon". */
            var discountCents = Number(summary.amountDiscountCents) || 0;
            var giftCents = Number(summary.giftCardAppliedCents) || 0;
            if (giftCents > discountCents) giftCents = discountCents;
            var promoCents = discountCents - giftCents;

            /* Words and amount are two text nodes: the translator matches
                 whole nodes, and no phrase holds every amount. */
            function note(id, words, amount) {
              if (!amountGroup) return;
              var el = document.getElementById(id);
              if (!el) {
                el = document.createElement("span");
                el.id = id;
                el.className = "receipt-discount-note";
                amountGroup.appendChild(el);
              }
              el.textContent = words;
              if (typeof document.createTextNode === "function" && el.appendChild) {
                el.appendChild(document.createTextNode(amount));
              } else el.textContent = words + amount;
              el.hidden = false;
            }
            if (giftCents > 0) {
              note("thankYouGiftCardNote", "Gift card applied: -", money(giftCents / 100));
            }
            if (promoCents > 0) {
              note("thankYouDiscountNote", "Promo code applied: -", money(promoCents / 100));
            }
          })
          .catch(function () {
            if (token !== summaryGeneration || orderConfirmed || confirmedState) return;
            if (activeSummaryController === controller) activeSummaryController = null;
            var timedOut = !!limit && limit.aborted;
            if (controller && controller.signal.aborted && !timedOut) return;
            /* A rejected fetch (offline, dropped connection) or a busy
                 service. The card stays on "Confirming payment..." while
                 another attempt is scheduled. One that timed out has used up
                 its patience: it gets one more try, not three. */
            if (!askAgain(timedOut ? attempt + 2 : attempt, token)) showUnconfirmed(true);
          });
      };
      retryOrderSummary = function () {
        if (summaryPending || orderConfirmed || confirmedState) return;
        cancelPendingSummary();
        summaryGeneration += 1;
        var token = summaryGeneration;
        summaryPending = true;
        showPending();
        askForSummary(0, token);
      };
      try {
        summaryGeneration += 1;
        var initialToken = summaryGeneration;
        summaryPending = true;
        askForSummary(0, initialToken);
      } catch {
        summaryPending = false;
        /* Fallback remains the initial URL amount hint */
      }

      // Copy reference button
      var copyBtn = document.getElementById("copyRefBtn");
      if (copyBtn) {
        var copyStatus = document.getElementById("copyRefStatus");
        var copyText = copyBtn.querySelector(".copy-text");
        var copyResetTimer = null;
        function showCopyResult(label, announcement) {
          if (copyText) {
            copyText.textContent = label;
            clearTimeout(copyResetTimer);
            copyResetTimer = setTimeout(function () {
              copyText.textContent = "Copy";
            }, 2500);
          }
          /* The visible label is inside a button whose aria-label never
             changes, so a screen reader hears nothing from it; announce the
             result through a live region instead. */
          if (copyStatus) copyStatus.textContent = announcement;
        }
        function selectReferenceText() {
          /* No clipboard API (plain http, an old webview, a denied
             permission): select the reference so one long-press or Ctrl+C
             copies it, and say so. Silence here used to look like a dead
             button. */
          try {
            var range = document.createRange();
            range.selectNodeContents(sessionCode);
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch {
            /* selection API unavailable: the text is still on screen */
          }
          showCopyResult(
            "Select & copy",
            "Copying is not available here. Your confirmation code is selected; copy it by hand."
          );
        }
        copyBtn.addEventListener("click", function () {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard
              .writeText(sessionId)
              .then(function () {
                showCopyResult("Copied!", "Confirmation code copied to the clipboard.");
              })
              .catch(selectReferenceText);
          } else {
            selectReferenceText();
          }
        });
      }
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("yl-language-changed", function () {
        if (!confirmedState) return;
        var hasPickup = renderPickupDetails(confirmedState.kind, confirmedState.savedPickupMarket);
        var hasWorkshop = renderWorkshopDetails(
          confirmedState.kind,
          confirmedState.savedWorkshopIds
        );
        showTimelineFor(confirmedState.kind);
        if (ledeEl) {
          ledeEl.textContent = nextStepsLede(
            confirmedState.kind,
            confirmedState.covered,
            hasPickup,
            hasWorkshop
          );
        }
        renderSubscriptionCard(confirmedState.subscription);
        if (eyebrowEl && confirmedState.subscription) {
          eyebrowEl.textContent = tr(
            "thankYou.eyebrowSubscription",
            null,
            "Order Confirmed \u00b7 Subscribe & Save Active"
          );
        }
        renderLoyaltyEarned(confirmedState.loyaltyCfg, confirmedState.earnedPts);
        renderCrossSellRail(
          confirmedState.savedPurchasedIds,
          confirmedState.kind,
          confirmedState.isBuyNow,
          confirmedState.savedWorkshopIds
        );
        if (dateEl && confirmedState.createdAt > 0) {
          dateEl.textContent = dayOf(new Date(confirmedState.createdAt * 1000));
        }
      });
    }

    /* Today until the order itself says when it was placed. */
    var dateEl = document.getElementById("thankYouDate");
    if (dateEl) dateEl.textContent = dayOf(new Date());
    function dayOf(d, utc) {
      var spanish = false;
      try {
        var lang =
          typeof window !== "undefined" &&
          window.YL_TRANSLATOR &&
          typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
            ? window.YL_TRANSLATOR.getCurrentLanguage()
            : localStorage.getItem("yl-lang");
        spanish = lang === "es";
      } catch {
        /* Storage refused: English, like the rest of the page. */
      }
      var opts = {
        month: "short",
        day: "numeric",
        year: "numeric"
      };
      if (utc) opts.timeZone = "UTC";
      return d.toLocaleDateString(spanish ? "es" : "en-US", opts);
    }

    /* The digital gift-certificate renderer that used to live here read a
       gift code, recipient, sender and note straight out of the query string
       and printed them onto a certificate. workers/checkout.js never emits
       any of those parameters -- the only success_url params are session_id,
       amount and currency -- so the whole path was unreachable for real
       orders and reachable by anyone who could hand a shopper a link: a
       code plus a recipient in the query string rendered an official-looking
       certificate for a gift card that does not exist. Gift cards are
       delivered by the fulfilment email instead (see
       workers/routes/stripe-webhook.js), so
       the parser and its markup are gone rather than merely hidden. */
  } catch {
    /* Never let a query-param hiccup break this page's "thanks!" message. */
  }
})();

/* ==========================================================
   Birthday Club -- POST /api/birthday-club

   The form's `action` already points at the Worker, so this page works with
   JavaScript off (the Worker answers a form post with a 303 back to
   ?birthday=saved). This block upgrades it to a fetch so nobody loses their
   place on the page, and reads that query parameter on load so the no-JS path
   still gets told what happened.

   MM/DD only. No year is collected here, stored, or accepted by the route.
   ========================================================== */
(function () {
  "use strict";

  var form = document.getElementById("birthdayClubForm");
  var status = document.getElementById("birthdayClubStatus");
  if (!status) return;

  function say(message, isError) {
    status.textContent = message;
    status.hidden = false;
    /* A failure has to be announced as one, not just coloured differently:
       role="status" is polite and does not imply severity. */
    status.setAttribute("role", isError ? "alert" : "status");
  }
  /* The button that was pressed was disabled while it worked, which drops
     keyboard focus to <body>: leave it on the answer. */
  function sayAndFocus(message, isError) {
    say(message, isError);
    status.setAttribute("tabindex", "-1");
    if (typeof status.focus === "function") status.focus();
  }

  /* The no-JS round trip lands back here with its result in the URL. */
  try {
    var landed = new URLSearchParams(window.location.search).get("birthday");
    if (landed === "saved") {
      say("You're in. We'll send something your way on the day.", false);
    } else if (landed === "error") {
      say("That didn't save. Check the email and the MM/DD date and try again.", true);
    }
  } catch {
    /* A URL we cannot parse is not worth breaking the page over. */
  }

  if (!form) return;

  /* From here the form is handled in script, so its messages are ours. With
     native validation left on, typing "0614" got the browser's own bubble
     ("Please match the requested format.") and this file's clearer message
     never ran. The attribute is set here and not in the markup so the no-JS
     round trip keeps the browser's checks. */
  form.noValidate = true;

  var DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  /**
   * "0614", "6/14", "06-14" and "06/14" all mean June 14, and so does "614".
   * Exactly one separator, or none: "06//1" used to be read as June 1, which
   * is how a birthday typed with its slash was saved on the wrong day.
   * Three bare digits are taken only when one reading is a real date
   * ("614"); "115" could be January 15 or November 5, so it is asked for
   * again instead of guessed.
   * @param {string} raw What was typed.
   * @return {string} "MM/DD", or "" when it is not one real month and day.
   */
  function normalizeBirthday(raw) {
    var text = String(raw || "").trim();
    function real(month, day) {
      var m = Number(month);
      var d = Number(day);
      if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= DAYS_IN_MONTH[m - 1])) return "";
      return (m < 10 ? "0" : "") + m + "/" + (d < 10 ? "0" : "") + d;
    }
    var split = /^([0-9]{1,2})[/.\- ]([0-9]{1,2})$/.exec(text);
    if (split) return real(split[1], split[2]);
    if (/^[0-9]{4}$/.test(text)) return real(text.slice(0, 2), text.slice(2));
    if (/^[0-9]{3}$/.test(text)) {
      var oneDigitMonth = real(text.slice(0, 1), text.slice(1));
      var twoDigitMonth = real(text.slice(0, 2), text.slice(2));
      if (oneDigitMonth && twoDigitMonth) return "";
      return oneDigitMonth || twoDigitMonth;
    }
    return "";
  }

  /**
   * What the birthday field should hold after a keystroke that made it
   * longer. Puts the slash in as the digits arrive, so a numeric keypad
   * (which has no "/") is all a phone needs, and swallows a slash typed
   * straight after the one it added: "06" becomes "06/", and the "/" a
   * desktop typist then presses must not make "06//".
   * @param {string} value The field's value after the keystroke.
   * @return {string} The value to show.
   */
  function birthdayAsTyped(value) {
    var text = String(value || "");
    var typedSeparator = /^([0-9]{1,2})[^0-9]+$/.exec(text);
    if (typedSeparator) {
      var monthTyped = Number(typedSeparator[1]);
      if (monthTyped >= 1 && monthTyped <= 12) {
        return (monthTyped < 10 ? "0" : "") + monthTyped + "/";
      }
      return text;
    }
    if (/^[0-9]{1,2}[^0-9]{2,}[0-9]{0,2}$/.test(text)) {
      return text.replace(/[^0-9]+/, "/");
    }
    if (/^[0-9]{1,2}$/.test(text)) {
      if (text.length === 2 && Number(text) >= 1 && Number(text) <= 12) return text + "/";
      if (text.length === 1 && Number(text) > 1) return "0" + text + "/";
      /* "13".."19": the 1 was January, the second digit starts the day */
      if (text.length === 2 && text.charAt(0) === "1") return "01/" + text.charAt(1);
    }
    return text;
  }

  /* Only while typing forward: deleting is never fought. */
  var birthdayField = document.getElementById("bday_date");
  if (birthdayField && typeof birthdayField.addEventListener === "function") {
    var lastLength = String(birthdayField.value || "").length;
    birthdayField.addEventListener("input", function () {
      var value = String(birthdayField.value || "");
      if (value.length > lastLength) {
        var shown = birthdayAsTyped(value);
        if (shown !== value) birthdayField.value = shown;
      }
      lastLength = String(birthdayField.value || "").length;
      birthdayField.removeAttribute("aria-invalid");
    });
  }

  function flag(input, message) {
    say(message, true);
    if (input) {
      input.setAttribute("aria-invalid", "true");
      if (status.id) input.setAttribute("aria-describedby", status.id);
      if (typeof input.focus === "function") input.focus();
    }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var emailInput = document.getElementById("bday_email");
    var dateInput = document.getElementById("bday_date");
    var honeypot = form.querySelector('input[name="website_hp"]');
    if (honeypot && honeypot.value) return; /* silent, same as the restock form */

    [emailInput, dateInput].forEach(function (input) {
      if (!input) return;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    });
    var email = emailInput ? emailInput.value.trim() : "";
    if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email)) {
      flag(emailInput, "Enter the email address to send your birthday treat to.");
      return;
    }
    var birthday = normalizeBirthday(dateInput ? dateInput.value : "");
    if (!birthday) {
      flag(dateInput, "Enter your birthday as month and day, like 06/14.");
      return;
    }
    if (dateInput) dateInput.value = birthday;

    var button = form.querySelector('button[type="submit"]');
    var label = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    function restore() {
      if (!button) return;
      button.disabled = false;
      button.textContent = label;
    }

    fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: email, birthday: birthday })
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { ok: res.ok, body: body || {} };
        });
      })
      .then(function (result) {
        restore();
        /* Never claim success on a response that did not say so. The footer
           newsletter form used to show its confirmation for every outcome,
           including refusals, which is how someone ends up believing they
           signed up for something they did not. */
        if (result.ok && result.body.success) {
          sayAndFocus(result.body.message || "You're in. We'll send something on the day.", false);
          form.reset();
        } else {
          sayAndFocus(result.body.error || "That didn't save. Please try again in a moment.", true);
        }
      })
      .catch(function () {
        restore();
        sayAndFocus("We couldn't reach the server. Please try again in a moment.", true);
      });
  });
})();

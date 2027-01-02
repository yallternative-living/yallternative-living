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
  var isStr = (x) => typeof x === "string";
  var isArr = Array.isArray;
  var byId = (id) => document.getElementById(id);
  var txt = (s) => document.createTextNode(s);
  var low = (s) =>
    String(s || "")
      .trim()
      .toLowerCase();
  var win = () => (typeof window !== "undefined" ? window : null);
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;

  var utils = win()?.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var fulfillment = win()?.YL_ORDER_FULFILLMENT || cjsReq("./order-fulfillment.js") || {};

  var LINK_ENDPOINT = "/api/orders/request-link";
  var LIST_ENDPOINT = "/api/orders";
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
    claimSessionToken = isStr(token) ? token : "";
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
    if (isStr(vars)) {
      fallbackEn = vars;
      vars = null;
    }
    if (vars) templates[fallbackEn] = { key: key, vars: vars };
    var t = win()?.YL_T;
    /* English is written here, with its plurals; the dictionary's English
       ("Your orders (1)") is only what a translation is made from. */
    if (!isFn(t) || !inSpanish()) return fallbackEn;
    var out;
    try {
      out = t(key, vars || {});
    } catch {
      return fallbackEn;
    }
    if (!isStr(out) || !out || out === key) return fallbackEn;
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
      var live = win()?.YL_TRANSLATOR?.getCurrentLanguage?.();
      if (isStr(live) && live.toLowerCase() === "es") return true;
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
      var search = win()?.location?.search;
      if (stored !== "en" && search) {
        var fromUrl = new URLSearchParams(search).get("lang");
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
    var s = low(status);
    var d = low(delivery);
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
    var tpl = isStr(text) ? templates[text] : null;
    if (tpl?.key && isFn(node.setAttribute)) {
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
    var tpl = isStr(text) ? templates[text] : null;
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

  /* ---------------------------------------------------------- lazy reorder */

  function cartLinesFor(order, rowsOut) {
    var rm = getMod("orders-reorder", "YL_ORDERS_REORDER");
    return rm
      ? rm.cartLinesFor(order, rowsOut)
      : { items: [], skipped: 0, skippedKits: 0, skippedDetails: [] };
  }

  var pendingReorderHydrations = [];

  function hydratePendingOrderItems(rm) {
    if (!rm || !pendingReorderHydrations.length) return;
    var queue = pendingReorderHydrations.splice(0, pendingReorderHydrations.length);
    for (var i = 0; i < queue.length; i++) {
      var entry = queue[i];
      if (!entry) continue;
      if (entry.noticeHost) {
        var prev =
          entry.noticeHost.querySelector && entry.noticeHost.querySelector(".orders-module-error");
        if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
      }
      if (entry.itemsNode && entry.itemsNode.parentNode) {
        var nextItems = fm()?.renderOrderItems?.(entry.order, entry.itemHelpers(rm));
        if (nextItems) {
          entry.itemsNode.parentNode.replaceChild(nextItems, entry.itemsNode);
          entry.itemsNode = nextItems;
        }
      }
    }
  }

  function reorder(order, statusEl) {
    var rm = getMod("orders-reorder", "YL_ORDERS_REORDER");
    if (rm) return rm.reorder(order, statusEl);
    var load = () =>
      loadOrderModule("orders-reorder", "YL_ORDERS_REORDER", true).then(
        (loaded) => {
          hydratePendingOrderItems(loaded);
          loaded.reorder(order, statusEl);
        },
        () => {
          if (statusEl) {
            statusEl.textContent = "";
            showModuleLoadNotice(statusEl, load);
          }
        }
      );
    return load();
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
      win()?.removeEventListener?.("afterprint", cleanup);
    }

    win()?.addEventListener?.("afterprint", cleanup);
    fallbackTimer = setTimeout(cleanup, 1500);
    if (isFn(win()?.print)) {
      try {
        win().print();
      } catch {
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
      badge.appendChild(txt("Gift Order"));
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
    var data = win()?.YL_EVENTS;
    if (!data) return [];
    var ws = isArr(data.workshops) ? data.workshops : [];
    var past = isArr(data.past) ? data.past : [];
    var pool = ws.concat(isArr(data.upcoming) ? data.upcoming : [], past);
    if (!pool.length) return [];
    var o = order || {};
    var ids = [];
    var addId = (v) => {
      var id = String(v || "").trim();
      if (id && !ids.includes(id)) ids.push(id);
    };
    if (isArr(o.workshopIds)) o.workshopIds.forEach(addId);
    var items = isArr(o.items) ? o.items : [];
    for (var item of items) {
      var pid = isStr(item?.productId) ? item.productId.trim() : "";
      if (pid.startsWith("ticket-")) addId(pid.slice(7));
    }
    var matched = [];
    var seen = Object.create(null);
    var pushEv = (ev) => {
      var key = ev && (ev.id || ev.name);
      if (key && !seen[key]) {
        seen[key] = true;
        matched.push(ev);
      }
    };
    for (var id of ids) {
      var hit = pool.find((ev) => ev && ev.id === id);
      if (hit) pushEv(hit);
    }
    if (!matched.length && items.length) {
      var workshopPool = ws.concat(past.filter((ev) => ev && ev.kind === "workshop"));
      var orderIsWorkshop = low(o.delivery) === "workshop";
      for (var it of items) {
        if (!orderIsWorkshop && it?.kind !== "ticket") continue;
        var name = String(it?.name || "").toLowerCase();
        if (!name) continue;
        for (var ev of workshopPool) {
          var wn = String(ev?.name || "").toLowerCase();
          if (wn && name.includes(wn)) pushEv(ev);
        }
      }
    }
    return matched;
  }

  function renderWorkshopCard(container, order, safeUrlFn) {
    if (!container || !order) return null;
    var workshops = matchOrderWorkshops(order);
    if (!workshops.length && low(order.delivery) !== "workshop") return null;
    var doc = container.ownerDocument || document;
    var safeUrl = isFn(safeUrlFn) ? safeUrlFn : safeLinkUrl;
    var mk = (tag, cls, text) => {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    var mapLink = (href, text) => {
      var a = mk("a", "", text);
      a.setAttribute("href", href);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      return a;
    };
    var wCard = mk("div", "yl-workshop-card");
    if (workshops.length) {
      for (var ev of workshops) {
        var wItem = mk("div", "yl-workshop-item");
        wItem.appendChild(mk("strong", "yl-workshop-name", ev.name || "Workshop"));
        if (ev.dateLabel) wItem.appendChild(mk("p", "yl-workshop-meta", String(ev.dateLabel)));
        var locParts = [ev.venue, ev.address, ev.location].filter(Boolean).join(", ");
        var loc = ev.zip && !locParts.includes(ev.zip) ? locParts + " " + ev.zip : locParts;
        if (loc) {
          wItem.appendChild(mk("p", "yl-workshop-meta", loc));
          var q = encodeURIComponent(loc);
          var gUrl = safeUrl("https://www.google.com/maps/dir/?api=1&destination=" + q);
          var aUrl = safeUrl("https://maps.apple.com/?daddr=" + q);
          if (gUrl || aUrl) {
            var links = mk("p", "yl-workshop-links");
            if (gUrl) links.appendChild(mapLink(gUrl, "Google Maps"));
            if (gUrl && aUrl) links.appendChild(doc.createTextNode(" \u00b7 "));
            if (aUrl) links.appendChild(mapLink(aUrl, "Apple Maps"));
            wItem.appendChild(links);
          }
        }
        wCard.appendChild(wItem);
      }
    } else {
      var fb = mk("p", "yl-workshop-meta");
      fb.appendChild(doc.createTextNode("View workshop venue & schedule on our "));
      var evLink = mk("a", "", "Events page");
      evLink.setAttribute("href", "events.html");
      fb.appendChild(evLink);
      fb.appendChild(doc.createTextNode("."));
      wCard.appendChild(fb);
    }
    container.appendChild(wCard);
    return wCard;
  }

  function renderPickupCard(container, order, safeUrlFn) {
    if (!container || !order || low(order.delivery) !== "pickup") return null;
    var doc = container.ownerDocument || document;
    var safeUrl = isFn(safeUrlFn) ? safeUrlFn : safeLinkUrl;
    var mk = (tag, cls, text) => {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    var market = isStr(order.pickupMarket) ? order.pickupMarket.trim() : "";
    var activeReq = findActiveChangeRequest(order);
    var activeType = activeReq ? low(activeReq.requestType) : "";
    var rawStatus = low(order.fulfillment?.status || order.status || "processing");
    var refundState = low(order.refund);
    var isClosed =
      rawStatus === "shipped" ||
      rawStatus === "fulfilled" ||
      rawStatus === "delivered" ||
      rawStatus === "refunded" ||
      rawStatus === "disputed_lost" ||
      rawStatus === "cancelled" ||
      rawStatus === "canceled" ||
      rawStatus === "expired" ||
      refundState === "full" ||
      activeType === "cancel_order" ||
      activeType === "convert_to_shipping";
    var reminderScheduled = (rawStatus === "processing" || rawStatus === "paid") && !isClosed;
    if (!market && !reminderScheduled) return null;

    var helpers = win()?.YL_EVENT_HELPERS || cjsReq("./event-helpers.js");
    var ev =
      market && helpers && isFn(helpers.resolveMarketEvent)
        ? helpers.resolveMarketEvent(market, win()?.YL_EVENTS)
        : null;

    var pCard = mk("div", "yl-pickup-card");
    if (market) {
      var mRow = mk("p", "yl-pickup-market");
      mRow.appendChild(
        mk("span", "yl-pickup-label", tr("orders.scheduledMarketLabel", "Scheduled Market: "))
      );
      mRow.appendChild(mk("strong", "yl-pickup-value", market));
      pCard.appendChild(mRow);
    }

    if (ev) {
      var evName = isStr(ev.name) && ev.name.trim() ? ev.name.trim() : market;
      var dateText = isStr(ev.dateLabel) ? ev.dateLabel.trim() : "";
      if (dateText) pCard.appendChild(mk("p", "yl-pickup-meta yl-pickup-date", dateText));
      var locText = isFn(helpers.calendarLocation) ? helpers.calendarLocation(ev) : "";
      if (locText) pCard.appendChild(mk("p", "yl-pickup-meta yl-pickup-venue", locText));

      var extLink = (href, text, ariaLabel) => {
        var a = mk("a", "yl-pickup-action-link", text);
        a.setAttribute("href", href);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        if (ariaLabel) a.setAttribute("aria-label", ariaLabel);
        return a;
      };

      var actionsWrap = mk("div", "yl-pickup-actions");
      var gMaps = isFn(helpers.generateGoogleMapsDirUrl)
        ? safeUrl(helpers.generateGoogleMapsDirUrl(ev))
        : "";
      var aMaps = isFn(helpers.generateAppleMapsDirUrl)
        ? safeUrl(helpers.generateAppleMapsDirUrl(ev))
        : "";
      if (gMaps || aMaps) {
        var mapsRow = mk("div", "yl-pickup-action-row yl-pickup-maps-row");
        if (gMaps) {
          mapsRow.appendChild(
            extLink(
              gMaps,
              "Google Maps",
              tr(
                "tpl.directionsGoogle",
                { event: evName },
                "Get directions to " + evName + " on Google Maps"
              )
            )
          );
        }
        if (aMaps) {
          mapsRow.appendChild(
            extLink(
              aMaps,
              "Apple Maps",
              tr(
                "tpl.directionsApple",
                { event: evName },
                "Get directions to " + evName + " on Apple Maps"
              )
            )
          );
        }
        actionsWrap.appendChild(mapsRow);
      }

      if (!isClosed) {
        var gCal = isFn(helpers.generateGoogleCalendarUrl)
          ? safeUrl(helpers.generateGoogleCalendarUrl(ev))
          : "";
        var icsUri = isFn(helpers.generateIcsDataUri) ? helpers.generateIcsDataUri(ev) : "";
        var safeIcs = isStr(icsUri) && icsUri.startsWith("data:text/calendar") ? icsUri : "";
        var icsFile = isFn(helpers.getEventIcsFilename)
          ? helpers.getEventIcsFilename(ev)
          : "market-pickup.ics";
        if (gCal || safeIcs) {
          var calRow = mk("div", "yl-pickup-action-row yl-pickup-calendar-row");
          if (gCal) {
            calRow.appendChild(
              extLink(gCal, "Google Calendar", "Add " + evName + " to Google Calendar")
            );
          }
          if (safeIcs) {
            var icsLink = mk("a", "yl-pickup-action-link", "Download .ics");
            icsLink.setAttribute("href", safeIcs);
            icsLink.setAttribute("download", icsFile);
            icsLink.setAttribute("aria-label", "Download calendar file for " + evName);
            calRow.appendChild(icsLink);
          }
          actionsWrap.appendChild(calRow);
        }
      }

      if (actionsWrap.childNodes && actionsWrap.childNodes.length > 0) {
        pCard.appendChild(actionsWrap);
      }
    } else if (market) {
      var fb = mk("p", "yl-pickup-fallback");
      fb.appendChild(doc.createTextNode("View market details on the "));
      var evLink = mk("a", "yl-pickup-fallback-link", tr("thankYou.eventsPage", "Events page"));
      evLink.setAttribute("href", "events.html");
      fb.appendChild(evLink);
      fb.appendChild(doc.createTextNode("."));
      pCard.appendChild(fb);
    }

    if (reminderScheduled) {
      var rem = mk("p", "yl-pickup-reminder");
      var svgNs = "http://www.w3.org/2000/svg";
      if (isFn(doc.createElementNS)) {
        var svg = doc.createElementNS(svgNs, "svg");
        svg.setAttribute("class", "yl-pickup-reminder-icon");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "15");
        svg.setAttribute("height", "15");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.8");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");
        var c = doc.createElementNS(svgNs, "circle");
        c.setAttribute("cx", "12");
        c.setAttribute("cy", "12");
        c.setAttribute("r", "9");
        var p = doc.createElementNS(svgNs, "polyline");
        p.setAttribute("points", "12 7 12 12 15.5 14");
        svg.appendChild(c);
        svg.appendChild(p);
        rem.appendChild(svg);
      }
      rem.appendChild(
        mk("span", "", tr("orders.pickupReminderScheduled", "24h reminder email scheduled"))
      );
      pCard.appendChild(rem);
    }
    container.appendChild(pCard);
    return pCard;
  }

  /**
   * Renders an order summary card into an article DOM element.
   *
   * @param {!Object} order Individual order record to render.
   * @return {!HTMLElement} The constructed order card DOM node.
   */
  var fm = () => win()?.YL_ORDERS_FILTERS || cjsReq("./orders-filters.js");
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

    var fulfillmentMod = win()?.YL_ORDER_FULFILLMENT || cjsReq("./order-fulfillment.js");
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
    renderPickupCard(card, order, safeLinkUrl);

    var badgesWrap = el("div", "orders-claim-badges");
    badgesWrap.hidden = true;
    card.appendChild(badgesWrap);
    paintClaimBadges(badgesWrap, order.claims, order.changeRequests);

    var itemHelpers = (rm) => ({
      el,
      money,
      tr,
      shortOrderRef,
      cartLinesFor: rm ? rm.cartLinesFor : null,
      safeProductHref: rm ? rm.safeProductHref : null,
      mkBtn,
      label,
      makeNotifyBtn: rm ? rm.makeNotifyBtn : null,
      hasReviewSession: () => Boolean(readSavedSessionToken()),
      onReviewItem: (ord, target, triggerEl) => {
        openReviewDrawer(ord, target && target.id, triggerEl, card);
      }
    });
    var reorderMod = getMod("orders-reorder", "YL_ORDERS_REORDER");
    var itemsNode = fm()?.renderOrderItems?.(order, itemHelpers(reorderMod));
    if (itemsNode) {
      card.appendChild(itemsNode);
      if (!reorderMod && isArr(order.items) && order.items.length && isFn(utils.loadModule)) {
        var itemsNotice = el("div", "orders-items-notice");
        card.appendChild(itemsNotice);
        var hydrationEntry = { order, itemsNode, noticeHost: itemsNotice, itemHelpers };
        pendingReorderHydrations.push(hydrationEntry);
        var loadItemsReorder = () =>
          loadOrderModule("orders-reorder", "YL_ORDERS_REORDER", true).then(
            (rm) => {
              hydratePendingOrderItems(rm);
            },
            () => {
              if (hydrationEntry.itemsNode && hydrationEntry.itemsNode.parentNode) {
                showModuleLoadNotice(itemsNotice, loadItemsReorder);
              }
            }
          );
        loadItemsReorder();
      }
    }

    var totalsCtl = isFn(win()?.YL_ORDER_TOTALS?.mountOrderTotals)
      ? win().YL_ORDER_TOTALS.mountOrderTotals(document, card, order, {
          tr: tr,
          request: request,
          getSessionToken: readSavedSessionToken
        })
      : null;
    if (!totalsCtl) {
      var total = money(order.amountTotalCents, order.currency);
      if (total)
        card.appendChild(
          el("p", "orders-total", tr("orders.total", { total: total }, "Total: " + total))
        );
    }

    if (isArr(order.giftCardDeliveries) && order.giftCardDeliveries.length > 0) {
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
    var reviewTargets = fm()?.reviewTargetsForOrder?.(order, itemHelpers(reorderMod)) || [];
    if (reviewTargets.length > 0 && readSavedSessionToken()) {
      var reviewBtn = mkBtn(
        "btn btn-outline btn-sm orders-review-btn",
        tr("orders.reviewItems", "Review items")
      );
      if (order.sessionId) reviewBtn.setAttribute("data-session-id", String(order.sessionId));
      label(
        reviewBtn,
        ref
          ? tr("orders.reviewItemsAria", { ref: ref }, "Review items from order " + ref)
          : tr("orders.reviewItems", "Review items")
      );
      reviewBtn.addEventListener("click", () => {
        openReviewDrawer(order, "", reviewBtn, card);
      });
      actions.appendChild(reviewBtn);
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
      if (totalsCtl) totalsCtl.ensureBeforePrint(printBtn, () => printOrderCard(card));
      else printOrderCard(card);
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
        tr("orders.requestClaim", "Report an issue or exchange")
      );
      claimBtn.setAttribute("data-session-id", String(order.sessionId));
      label(
        claimBtn,
        ref
          ? tr(
              "orders.requestClaimAria",
              { ref: ref },
              "Report an issue or exchange for order " + ref
            )
          : tr("orders.requestClaim", "Report an issue or exchange")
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

    var note = el("div", "orders-reorder-note", "");
    note.setAttribute("role", "status");
    note.hidden = true;
    card.appendChild(note);
    reorderBtn.addEventListener("click", () => {
      note.hidden = false;
      reorder(order, note);
    });
    return card;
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

  function scrollToLoyaltyAnchor(root) {
    var w = win();
    if (!w || !w.location || w.location.hash !== "#loyalty") return false;
    var target =
      (root && isFn(root.querySelector) && root.querySelector("#loyalty")) || byId("loyalty");
    if (!target) return false;
    var reduced = Boolean(
      isFn(w.matchMedia) && w.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    if (isFn(target.focus)) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    if (isFn(target.scrollIntoView)) {
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
    return true;
  }

  function mountLazyPanel(name, globalName, cls, renderFn, skipCss, tag, onMounted) {
    var m = getMod(name, globalName);
    if (m) return renderFn(m);
    var host = el(tag || "section", cls + " " + cls + "-loading");
    var load = () => {
      host.textContent = "";
      loadOrderModule(name, globalName, skipCss).then(
        (i) => {
          var next = renderFn(i);
          host.parentNode?.replaceChild(next, host);
          if (isFn(onMounted)) onMounted(next);
        },
        () => showModuleLoadNotice(host, load)
      );
    };
    load();
    return host;
  }

  function renderLoyalty(loyalty, onMounted) {
    return mountLazyPanel(
      "orders-loyalty",
      "YL_ORDERS_LOYALTY",
      "orders-loyalty",
      (m) => m.renderLoyalty(loyalty),
      true,
      null,
      onMounted
    );
  }

  function renderReferral(referral, onMounted) {
    return mountLazyPanel(
      "orders-loyalty",
      "YL_ORDERS_LOYALTY",
      "orders-referral",
      (m) => m.renderReferral(referral),
      true,
      null,
      onMounted
    );
  }

  function mountEmailPreferences(data) {
    return mountLazyPanel(
      "orders-email-prefs",
      "YL_ORDERS_EMAIL_PREFS",
      "orders-email-prefs",
      (m) => m.renderEmailPreferences(data.emailPreferences, data),
      true
    );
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
    pendingReorderHydrations.length = 0;
    lastRenderedOrdersContainer = container;
    lastRenderedOrdersData = data;
    var existingSubSec =
      container.querySelector && container.querySelector("#ordersSubscriptionsSection");
    container.textContent = "";
    if (existingSubSec) container.appendChild(existingSubSec);
    var add = (n) => container.appendChild(n);
    var orders = isArr(data?.orders) ? data.orders : [];
    var totalAll = data?.totalAllCount ?? data?.totalCount ?? orders.length;
    if (isArr(data?.receivedGiftCards) && data.receivedGiftCards.length > 0) {
      add(renderReceivedGiftCards(data.receivedGiftCards));
    }
    add(
      el(
        "h2",
        "orders-list-heading",
        totalAll
          ? tr(
              "orders.heading",
              { count: totalAll },
              totalAll === 1 ? "Your order" : "Your " + totalAll + " orders"
            )
          : tr("orders.none", "No orders yet")
      )
    );
    var hasLoyalty = Boolean(data?.loyalty);
    var hasReferral = Boolean(
      data?.referral?.code && win()?.YL_CONTENT?.site?.enablePromoCodes !== false
    );
    if (hasLoyalty || hasReferral) {
      var loyaltyWrap = el("div", "orders-loyalty-anchor");
      loyaltyWrap.id = "loyalty";
      loyaltyWrap.setAttribute("tabindex", "-1");
      var onLoyaltyMounted = () => scrollToLoyaltyAnchor(container);
      if (hasLoyalty) loyaltyWrap.appendChild(renderLoyalty(data.loyalty, onLoyaltyMounted));
      if (hasReferral) loyaltyWrap.appendChild(renderReferral(data.referral, onLoyaltyMounted));
      add(loyaltyWrap);
    }
    if (data?.emailPreferences && typeof data.emailPreferences === "object") {
      add(mountEmailPreferences(data));
    }
    if (data?.restockSignups?.length) add(mountRestockWaitlists(data));
    if (!totalAll && !orders.length) {
      return add(
        el(
          "p",
          "muted",
          tr("orders.noneText", "Nothing has been placed with this address on the site yet.")
        )
      );
    }
    var f = fm();
    if (f?.mountOrderBrowser) {
      return f.mountOrderBrowser(container, data, {
        el,
        tr,
        renderOrder,
        fetchPage: (q) => {
          var t = readSavedSessionToken();
          return t ? loadOrders(t, true, q) : Promise.resolve({ status: 403, data: null });
        }
      });
    }
    var list = el("div", "orders-list");
    orders.forEach((o) => list.appendChild(renderOrder(o || {})));
    add(list);
  }

  /* ---------------------------------------------------------- order claims */

  function claimTypeLabel(type) {
    if (type === "damaged") return tr("orders.claimTypeDamaged", "Damaged item");
    if (type === "wrong_item") return tr("orders.claimTypeWrong", "Wrong item");
    if (type === "missing_item") return tr("orders.claimTypeMissing", "Missing item");
    if (type === "lost_in_transit") return tr("orders.claimTypeLost", "Lost in transit");
    if (type === "exchange") return tr("orders.claimTypeExchange", "Exchange");
    return String(type || "Claim");
  }

  function claimPolicyCopy(type) {
    if (type === "missing_item") {
      return {
        opt: tr("orders.claimOptMissing", "Missing item from package (7-day guarantee)"),
        rule: tr(
          "orders.claimMissingRule",
          "Missing an item from your parcel? Select what was left out below and Y'allternative Living will send a replacement or issue a refund. Photos of the packing slip are optional."
        ),
        placeholder: tr(
          "orders.claimNotesMissing",
          "Share any helpful notes about your parcel or packing slip..."
        )
      };
    }
    if (type === "lost_in_transit") {
      return {
        opt: tr("orders.claimOptLost", "Package lost in transit"),
        rule: tr(
          "orders.claimLostRule",
          "If your parcel stalled before the carrier marked it delivered, Y'allternative Living will work with USPS or UPS to trace it or make it right. Once the carrier confirms delivery, porch theft is not covered, though the shop will gladly share carrier claim details."
        ),
        placeholder: tr(
          "orders.claimNotesLost",
          "Share your last tracking scan date or any carrier details..."
        )
      };
    }
    if (type === "exchange") {
      return {
        rule: tr(
          "orders.claimExchangeRule",
          "Unworn apparel and sealed, unopened products can be exchanged within 14 days of delivery. Unless we made a mistake with your order, exchange return shipping is paid by the customer."
        ),
        hygiene: tr(
          "orders.claimHygieneRule",
          "Opened or used salves, scrubs, balms, and soaks are final sale for hygiene reasons and cannot be returned. Special question? "
        ),
        placeholder: "Add extra notes (replacement selected above)."
      };
    }
    if (type === "damaged" || type === "wrong_item") {
      return {
        rule: tr(
          "orders.claimDamageRule",
          "Broken, damaged, or wrong items are on us within 7 days of delivery. Attach 1–3 clear photos of the item and packaging and we'll make it right with a replacement or refund."
        )
      };
    }
    if (type === "store_credit") {
      return {
        opt: tr("orders.claimResStoreCredit", "Store credit (digital gift card)"),
        note: tr(
          "orders.claimStoreCreditNote",
          "Y'allternative Living emails a digital gift card once the shop approves your claim. Your live balance appears on Your Orders."
        )
      };
    }
    return null;
  }

  function claimStatusLabel(status) {
    var s = low(status || "submitted");
    if (s === "under_review") return tr("orders.claimStatusReview", "Under review");
    if (s === "approved") return tr("orders.claimStatusApproved", "Approved");
    if (s === "resolved" || s === "closed") return tr("orders.claimStatusResolved", "Resolved");
    if (s === "rejected") return tr("orders.claimStatusRejected", "Declined");
    return tr("orders.claimStatusSubmitted", "Submitted");
  }

  var CLOSED_CHANGE_REQUEST_STATUSES = {
    resolved: true,
    closed: true,
    rejected: true,
    completed: true
  };

  function findActiveChangeRequest(order) {
    return (
      (isArr(order?.changeRequests) &&
        order.changeRequests.find(
          (r) =>
            r &&
            typeof r === "object" &&
            !CLOSED_CHANGE_REQUEST_STATUSES[low(r.status || "pending")]
        )) ||
      null
    );
  }

  function hasSentGiftCardDelivery(order) {
    return Boolean(
      isArr(order?.giftCardDeliveries) &&
      order.giftCardDeliveries.some((c) => c && typeof c === "object" && low(c.status) === "sent")
    );
  }

  function orderTracking(order) {
    return String(order.trackingUrl || order.fulfillment?.trackingUrl || "").trim();
  }

  function isProcessingWithoutTracking(order) {
    if (!order?.sessionId || orderTracking(order)) return false;
    if (low(order.delivery) === "digital" && hasSentGiftCardDelivery(order)) return false;
    if (isArr(order.allowedChangeActions)) {
      if (order.allowedChangeActions.length > 0) return true;
      if (!findActiveChangeRequest(order)) return false;
    } else if (typeof order.changeRequestEligible === "boolean") {
      if (order.changeRequestEligible) return true;
      if (!findActiveChangeRequest(order)) return false;
    }
    var rawStatus =
      (isStr(order.fulfillment?.status) && order.fulfillment.status) ||
      order.status ||
      "processing";
    return low(rawStatus) === "processing";
  }

  function getAllowedChangeActions(order) {
    if (!order?.sessionId || orderTracking(order) || findActiveChangeRequest(order)) return [];
    var delivery = low(order.delivery);
    var sentGc = hasSentGiftCardDelivery(order);

    if (isArr(order.allowedChangeActions)) {
      var filtered = [];
      for (var act of order.allowedChangeActions) {
        if (act === "cancel_order" && sentGc) continue;
        if (
          (act === "cancel_order" ||
            act === "edit_address" ||
            act === "transfer_seat" ||
            act === "reschedule_pickup" ||
            act === "convert_to_shipping") &&
          !filtered.includes(act)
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
    if (delivery === "pickup") {
      return sentGc
        ? ["reschedule_pickup", "convert_to_shipping"]
        : ["reschedule_pickup", "convert_to_shipping", "cancel_order"];
    }
    if (delivery === "digital") {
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
    var ref = orderRef != null ? String(orderRef).trim() : shortOrderRef(order?.sessionId);
    var delivery = low(order?.delivery);
    var hasTransfer = actions.includes("transfer_seat");
    var hasReschedule = actions.includes("reschedule_pickup");
    var hasConvert = actions.includes("convert_to_shipping");
    var hasCancel = actions.includes("cancel_order");
    var hasAddr = actions.includes("edit_address");
    var isWorkshop = delivery === "workshop" || hasTransfer;
    var isPickup = hasReschedule || hasConvert || (!eligible && delivery === "pickup");
    var transferOnly = eligible && hasTransfer && !hasCancel && !hasAddr;
    var editAddressOnly = eligible && hasAddr && !hasCancel && !hasTransfer;
    var cancelOnly = eligible ? actions.length === 1 && hasCancel : delivery === "digital";

    var btnLabel = isWorkshop
      ? transferOnly
        ? tr("orders.changeOptTransfer", "Transfer seat to another person")
        : tr("orders.changeBtnWorkshop", "Manage seat or cancel")
      : isPickup
        ? hasCancel
          ? tr("orders.changeBtnPickup", "Manage pickup or cancel")
          : tr("orders.changeBtnPickupNoCancel", "Manage pickup")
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
      : isPickup
        ? ref
          ? tr("orders.changeBtnPickupAria", { ref: ref }, btnLabel + " for order " + ref)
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
      : isPickup
        ? hasCancel
          ? tr("orders.changeDialogTitlePickup", "Manage pickup or cancel")
          : tr("orders.changeDialogTitlePickupNoCancel", "Manage pickup")
        : editAddressOnly
          ? tr("orders.changeOptAddress", "Update shipping address")
          : cancelOnly
            ? tr("orders.changeCancelDialogTitle", "Cancel order")
            : tr("orders.changeDialogTitle", "Cancel order or update shipping address");

    return {
      actions: actions,
      eligible: eligible,
      isWorkshop: isWorkshop,
      isPickup: isPickup,
      hasTransfer: hasTransfer,
      hasReschedule: hasReschedule,
      hasConvert: hasConvert,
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
      return tr("orders.changeBadgeCancel", "Cancel order");
    }
    if (requestType === "edit_address") {
      return tr("orders.changeBadgeAddress", "Address update");
    }
    if (requestType === "transfer_seat") {
      return tr("orders.changeBadgeTransfer", "Seat transfer");
    }
    if (requestType === "reschedule_pickup") {
      return tr("orders.changeBadgeReschedule", "Move pickup");
    }
    if (requestType === "convert_to_shipping") {
      return tr("orders.changeBadgeShipping", "Switch to shipping");
    }
    return tr("orders.changeBadgeGeneric", "Change request");
  }

  function changeRequestStatusLabel(status) {
    var s = String(status || "pending")
      .trim()
      .toLowerCase();
    if (s === "resolved" || s === "closed" || s === "completed") {
      return tr("orders.claimStatusResolved", "Resolved");
    }
    if (s === "rejected") {
      return tr("orders.claimStatusRejected", "Declined");
    }
    return tr("orders.changeStatusPending", "Pending");
  }

  function paintClaimBadges(container, claims, changeRequests) {
    if (!container) return;
    container.textContent = "";
    var changes = isArr(changeRequests) ? changeRequests : [];
    var list = isArr(claims) ? claims : [];
    if (!changes.length && !list.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;
    for (var j = 0; j < changes.length; j++) {
      var req = changes[j] || {};
      if (!req.id) continue;
      var reqStatus = String(req.status || "pending")
        .trim()
        .toLowerCase();
      var changeBadge = el("div", "orders-claim-badge orders-change-badge");
      changeBadge.setAttribute("data-change-type", String(req.requestType || ""));
      changeBadge.setAttribute("data-change-status", reqStatus);
      var changeRow = el("div", "orders-claim-badge-row");
      var changeHead = el("span", "orders-claim-badge-head");
      changeHead.appendChild(el("span", "orders-claim-badge-ref", String(req.id)));
      changeHead.appendChild(txt(" · " + changeRequestBadgeLabel(req.requestType)));
      changeRow.appendChild(changeHead);
      changeRow.appendChild(txt(" "));
      var changeUpd = placedOn(req.updatedAt);
      changeRow.appendChild(
        el(
          "span",
          "orders-claim-status-pill",
          changeRequestStatusLabel(reqStatus) +
            (changeUpd
              ? " · " + tr("orders.claimUpdatedOn", { date: changeUpd }, "Updated " + changeUpd)
              : "")
        )
      );
      changeBadge.appendChild(changeRow);
      var changeNote = isStr(req.resolutionNote) ? req.resolutionNote.trim() : "";
      if (changeNote) changeBadge.appendChild(el("p", "orders-claim-note", changeNote));
      container.appendChild(changeBadge);
    }
    for (var c of list) {
      if (!c?.id) continue;
      var st = low(c.status || "submitted");
      var badge = el("div", "orders-claim-badge");
      badge.setAttribute("data-claim-status", st);
      var row = el("div", "orders-claim-badge-row");
      var head = el("span", "orders-claim-badge-head");
      head.appendChild(el("span", "orders-claim-badge-ref", String(c.id)));
      head.appendChild(txt(" · " + claimTypeLabel(c.claimType)));
      var upd = placedOn(c.updatedAt);
      row.appendChild(head);
      row.appendChild(
        el(
          "span",
          "orders-claim-status-pill",
          claimStatusLabel(st) +
            (upd ? " · " + tr("orders.claimUpdatedOn", { date: upd }, "Updated " + upd) : "")
        )
      );
      badge.appendChild(row);
      var note = isStr(c.resolutionNote) ? c.resolutionNote.trim() : "";
      if (note) badge.appendChild(el("p", "orders-claim-note", note));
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
    return win()?.YL_A11y || cjsReq("./modules/a11y-focus-live.js");
  }

  function getA11yForms() {
    return win()?.YL_A11yForms || cjsReq("./modules/a11y-forms.js");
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
    return !!getA11yForms()?.setFieldError?.(target, errorId, options);
  }

  function clearFieldErrorState(target, errorId) {
    return !!getA11yForms()?.clearFieldError?.(target, errorId);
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
        var head = r ? tr("orders.orderNumber", { ref: r }, "Order #" + r) : "Order";
        if (low(o?.delivery) === "pickup" && isStr(o?.pickupMarket) && o.pickupMarket.trim()) {
          return head + " · " + o.pickupMarket.trim();
        }
        var w = placedOn(o?.placedAt);
        return head + (w ? " · " + tr("orders.placedOn", { date: w }, "Placed " + w) : "");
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
        mkBtn: mkBtn,
        label: label,
        tr: tr,
        inSpanish: inSpanish,
        money: money,
        siteFlagEnabled: siteFlagEnabled,
        request: request,
        utils: utils,
        placedOn: placedOn,
        readSession: readSavedSessionToken,
        onLoyaltyUpdate: (nextLoyalty) => {
          if (lastRenderedOrdersData) lastRenderedOrdersData.loyalty = nextLoyalty;
        },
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
        photoStatus: (parentEl) => {
          var id = "ordersClaimPhotoStatus";
          var existing = byId(id);
          if (existing) return existing;
          var parent =
            parentEl ||
            byId("ordersClaimPhotos")?.parentNode ||
            byId("ordersClaimDialog") ||
            document.body;
          var a11y = getA11y();
          if (a11y?.ensureLiveRegion) {
            return a11y.ensureLiveRegion({
              id: id,
              className: "sr-only",
              role: "status",
              live: "polite",
              atomic: true,
              parent: parent
            });
          }
          var r = el("span", "sr-only");
          r.id = id;
          r.setAttribute("role", "status");
          r.setAttribute("aria-live", "polite");
          r.setAttribute("aria-atomic", "true");
          parent?.appendChild?.(r);
          return r;
        },
        gcUi: createGiftCardUiHelpers(),
        drawer: createOrderDrawerHelpers(),
        api: window.YL_ORDERS_PAGE
      })
    );
  }

  function getMod(name, globalName) {
    if (modInst[name]) return modInst[name];
    var mod = (win() || globalThis)?.[globalName];
    if (!mod) {
      try {
        mod = cjsReq("./" + name + ".js");
      } catch {
        /* ignore */
      }
    }
    return mod?.create ? (modInst[name] = mod.create(orderModCtx())) : null;
  }

  function loadOrderModule(name, globalName, skipPanelsCss) {
    var cssFn = !skipPanelsCss ? win()?.YL_LOAD_LAZY_STYLESHEET : null;
    var cssP = isFn(cssFn) ? cssFn("/assets/css/orders-panels.css") : null;
    var cached = getMod(name, globalName);
    if (cached) return cssP ? cssP.then(() => cached) : Promise.resolve(cached);
    return (modLoads[name] =
      modLoads[name] ||
      Promise.all([utils.loadModule(name, globalName), cssP]).then(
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
    box.appendChild(txt(" "));
    var btn = mkBtn("btn btn-outline btn-sm", inSpanish() ? "Intentar de nuevo" : "Try again");
    btn.addEventListener("click", () => {
      if (box.parentNode) box.parentNode.removeChild(box);
      onRetry();
    });
    box.appendChild(btn);
    host.appendChild(box);
  }

  function shortGcMoney(cents, currency) {
    var n = Number(cents);
    if (!Number.isFinite(n)) return "";
    var formatted = money(Math.abs(n), currency || "usd");
    return formatted ? formatted.replace(/\.00$/, "") : "";
  }

  function gcStateLabel(status) {
    if (status === "used") return tr("orders.giftStateUsed", "Used");
    if (status === "scheduled") return tr("orders.giftStateScheduled", "Scheduled");
    return tr("orders.giftStateActive", "Active");
  }

  function gcHistLabel(ev, isRecipient) {
    var k = String(ev?.kind || "");
    if (k === "issue") return tr("orders.giftHistIssued", "Gift card issued");
    if (k === "restore") return tr("orders.giftHistRestored", "Refund restored");
    if (k === "void") return tr("orders.giftHistVoided", "Balance voided");
    if (isRecipient && ev?.orderRef) {
      return tr(
        "orders.giftHistRedeemedOrder",
        { ref: ev.orderRef },
        "Redeemed on order #" + ev.orderRef
      );
    }
    return tr("orders.giftHistRedeemed", "Redeemed by recipient");
  }

  function buildGiftCardHistory(history, listId, currency, isRecipient) {
    var list = el("div", "orders-gift-history");
    list.id = listId;
    list.hidden = true;
    for (var i = 0; i < history.length; i++) {
      var ev = history[i];
      if (!ev) continue;
      var item = el("div", "orders-gift-history-row");
      var dt = ev.at ? placedOn(ev.at) : "";
      item.appendChild(
        el("div", "orders-gift-history-desc", (dt ? dt + " · " : "") + gcHistLabel(ev, isRecipient))
      );
      var right = el("div", "orders-gift-history-amounts");
      var d = Number(ev.deltaCents) || 0;
      var sign = d > 0 ? "+" : d < 0 ? "-" : "";
      right.appendChild(
        el(
          "span",
          d > 0 ? "orders-gift-history-delta is-credit" : "orders-gift-history-delta",
          sign + money(Math.abs(d), currency || "usd")
        )
      );
      var bal = money(ev.balanceAfterCents, currency || "usd");
      right.appendChild(
        el(
          "span",
          "orders-gift-history-bal",
          tr("orders.giftHistBalance", { amount: bal }, "Balance " + bal)
        )
      );
      item.appendChild(right);
      list.appendChild(item);
    }
    var btn = mkBtn(
      "btn btn-outline btn-sm orders-gift-history-btn",
      tr("orders.giftViewHistory", "View history")
    );
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", listId);
    btn.addEventListener("click", () => {
      var open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!open));
      list.hidden = open;
      btn.textContent = open
        ? tr("orders.giftViewHistory", "View history")
        : tr("orders.giftHideHistory", "Hide history");
    });
    return { btn: btn, list: list };
  }

  function renderReceivedGiftCards(cards) {
    var list = isArr(cards) ? cards : [];
    var sec = el("section", "orders-received-gc");
    sec.setAttribute("aria-labelledby", "ordersReceivedGcHeading");
    var h2 = el(
      "h2",
      "orders-received-gc-heading",
      tr("orders.receivedGiftCardsHeading", "Gift cards received")
    );
    h2.id = "ordersReceivedGcHeading";
    sec.appendChild(h2);
    for (var i = 0; i < list.length; i++) {
      var c = list[i] || {};
      var row = el("div", "orders-received-gc-row");
      var info = el("div", "orders-gift-card-info");
      var balRow = el("div", "orders-gift-balance-row");
      var balVal = typeof c.balanceCents === "number" ? c.balanceCents : c.amountCents;
      var cState =
        c.cardStatus ||
        (c.status === "scheduled"
          ? "scheduled"
          : balVal > 0 || c.pendingCents > 0
            ? "active"
            : "used");
      var remStr = shortGcMoney(balVal, "usd");
      balRow.appendChild(
        el(
          "span",
          "orders-received-gc-balance",
          tr("orders.giftRemaining", { amount: remStr }, remStr + " remaining")
        )
      );
      balRow.appendChild(el("span", "orders-gift-state is-" + cState, gcStateLabel(cState)));
      info.appendChild(balRow);
      var origStr = shortGcMoney(c.amountCents, "usd");
      var subText = tr("orders.giftOriginal", { amount: origStr }, origStr + " original");
      if (c.senderName) {
        subText += " · " + tr("orders.giftFrom", { name: c.senderName }, "From " + c.senderName);
      }
      info.appendChild(el("p", "orders-received-gc-sub", subText));
      if (Number(c.pendingCents) > 0) {
        var pendStr = shortGcMoney(c.pendingCents, "usd");
        info.appendChild(
          el(
            "p",
            "orders-gift-pending",
            tr("orders.giftPendingHold", { amount: pendStr }, pendStr + " pending at checkout")
          )
        );
      }
      row.appendChild(info);
      if (isArr(c.history) && c.history.length > 0) {
        var disc = buildGiftCardHistory(c.history, "gc-recv-hist-" + i, "usd", true);
        var act = el("div", "orders-gift-card-actions");
        act.appendChild(disc.btn);
        row.appendChild(act);
        row.appendChild(disc.list);
      }
      sec.appendChild(row);
    }
    return sec;
  }

  function createGiftCardUiHelpers() {
    return {
      shortMoney: shortGcMoney,
      stateLabel: gcStateLabel,
      buildHistory: buildGiftCardHistory,
      initRow: (info, actionsWrap, order, cardData, cardIndex) => {
        var balanceRow = el("div", "orders-gift-balance-row");
        balanceRow.hidden = true;
        var balanceText = el("span", "orders-gift-balance", "");
        var statePill = el("span", "orders-gift-state", "");
        balanceRow.append(balanceText, statePill);
        var pendingNote = el("p", "orders-gift-pending", "");
        pendingNote.hidden = true;
        info.append(balanceRow, pendingNote);
        var histList = null;
        if (isArr(cardData.history) && cardData.history.length > 0) {
          var histId =
            "gc-hist-" +
            String(order.sessionId || "o").replace(/[^A-Za-z0-9_-]/g, "") +
            "-" +
            String(cardData.unitKey || cardIndex).replace(/[^A-Za-z0-9_-]/g, "");
          var disc = buildGiftCardHistory(cardData.history, histId, order.currency, false);
          actionsWrap.appendChild(disc.btn);
          histList = disc.list;
        }
        return {
          histList: histList,
          paint: (state, status) => {
            if (
              typeof state.balanceCents === "number" &&
              (status === "sent" || status === "scheduled")
            ) {
              var remStr = shortGcMoney(state.balanceCents, order.currency);
              var origStr = shortGcMoney(state.amountCents, order.currency);
              var cState =
                state.cardStatus ||
                (status === "scheduled"
                  ? "scheduled"
                  : state.balanceCents > 0 || state.pendingCents > 0
                    ? "active"
                    : "used");
              balanceText.textContent = tr(
                "orders.giftRemainingOf",
                { remaining: remStr, original: origStr },
                remStr + " remaining of " + origStr
              );
              statePill.className = "orders-gift-state is-" + cState;
              statePill.textContent = gcStateLabel(cState);
              balanceRow.hidden = false;
            } else {
              balanceRow.hidden = true;
            }
            if (Number(state.pendingCents) > 0) {
              var pendStr = shortGcMoney(state.pendingCents, order.currency);
              pendingNote.textContent = tr(
                "orders.giftPendingHold",
                { amount: pendStr },
                pendStr + " pending at checkout"
              );
              pendingNote.hidden = false;
            } else {
              pendingNote.hidden = true;
            }
          }
        };
      }
    };
  }

  function mountGiftCardDeliveries(order) {
    return mountLazyPanel(
      "orders-gift-cards",
      "YL_ORDERS_GIFT_CARDS",
      "orders-gift-cards",
      (m) => m.renderGiftCardDeliveries(order),
      false,
      "div"
    );
  }

  function mountRestockWaitlists(data) {
    return mountLazyPanel("orders-waitlists", "YL_ORDERS_WAITLISTS", "orders-waitlists", (m) =>
      m.renderRestockWaitlists(data.restockSignups, data)
    );
  }

  var pendingDrawerSeq = 0;
  function openLazyDrawer(name, globalName, method, args, triggerBtn, card) {
    var inst = getMod(name, globalName);
    if (inst) {
      pendingDrawerSeq++;
      inst[method](...args);
      return Promise.resolve();
    }
    if (triggerBtn?.getAttribute("aria-busy") === "true") {
      return modLoads[name] || Promise.resolve();
    }
    triggerBtn?.setAttribute("aria-busy", "true");
    var seq = ++pendingDrawerSeq;
    var host =
      card ||
      triggerBtn?.closest?.(".orders-card, .order-status-result") ||
      lastRenderedOrdersContainer ||
      (typeof document !== "undefined" && byId("ordersList")) ||
      null;
    var prev = host?.querySelector?.(".orders-module-error");
    prev?.parentNode?.removeChild(prev);
    return loadOrderModule(name, globalName).then(
      (loaded) => {
        triggerBtn?.removeAttribute("aria-busy");
        if (seq !== pendingDrawerSeq) return;
        loaded[method](...args);
      },
      () => {
        triggerBtn?.removeAttribute("aria-busy");
        if (seq !== pendingDrawerSeq) return;
        showModuleLoadNotice(host, () =>
          openLazyDrawer(name, globalName, method, args, triggerBtn, card)
        );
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

  function openReviewDrawer(order, initialProductId, triggerBtn, card) {
    return openLazyDrawer(
      "orders-review-drawer",
      "YL_ORDERS_REVIEW_DRAWER",
      "openReviewDrawer",
      [order, initialProductId, triggerBtn, card],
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
      p.appendChild(txt(" "));
      var a = el("a", "", tr("orders.emailUs", "Email us"));
      a.setAttribute("href", mailtoHref());
      p.appendChild(a);
      p.appendChild(txt(tr("orders.emailUsTail", " and we'll look it up by hand.")));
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
    var helper = win()?.YL_FETCH_JSON || utils.YL_FETCH_JSON;
    return helper.fetchWithTimeoutJson(url, options).then((result) => ({
      status: result.status,
      data: result.isJson ? result.data : null
    }));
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
    if (isStr(turnstileToken) && turnstileToken.trim()) {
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
  function loadOrders(token, asSession, query) {
    var h = asSession
      ? { Accept: "application/json", Authorization: "Bearer " + token }
      : { Accept: "application/json" };
    var extra = fm()?.buildQueryString?.(query);
    return request(
      LIST_ENDPOINT +
        (asSession
          ? extra
            ? "?" + extra
            : ""
          : "?token=" + encodeURIComponent(token) + (extra ? "&" + extra : "")),
      { method: "GET", headers: h, cache: "no-store" }
    );
  }

  function getGiftReceiptTokenFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      var tok = String(params.get("gift_receipt") || "").trim();
      if (tok) {
        if (window.history && isFn(window.history.replaceState)) {
          try {
            params.delete("gift_receipt");
            var remaining = params.toString();
            var nextUrl =
              window.location.pathname +
              (remaining ? "?" + remaining : "") +
              (window.location.hash || "");
            var nextState = Object.assign(
              {},
              window.history.state && typeof window.history.state === "object"
                ? window.history.state
                : null,
              { ylGiftReceipt: tok }
            );
            window.history.replaceState(nextState, "", nextUrl);
          } catch {
            /* ignore */
          }
        }
        return tok;
      }
      return window.history &&
        window.history.state &&
        typeof window.history.state.ylGiftReceipt === "string"
        ? window.history.state.ylGiftReceipt.trim()
        : "";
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
    var form = byId("ordersRequestForm");
    var emailInput = byId("ordersEmailInput");
    var submitBtn = byId("ordersRequestBtn");
    var errorEl = byId("ordersRequestError");
    var confirmEl = byId("ordersRequestConfirm");
    var card = byId("ordersRequestCard");
    var perksStrip = byId("ordersPerksStrip");
    var resultSection = byId("ordersResultSection");
    var listEl = byId("ordersList");
    if (!form || !listEl) return;

    function syncPerksStripVisibility(show) {
      if (!perksStrip) return;
      var refOn = siteFlagEnabled("enablePromoCodes");
      var loyOn = siteFlagEnabled("enableLoyaltyPoints");
      var refEl = perksStrip.querySelector?.(".orders-perk-referral");
      var loyEl = perksStrip.querySelector?.(".orders-perk-loyalty");
      if (refEl) refEl.hidden = !refOn;
      if (loyEl) loyEl.hidden = !loyOn;
      perksStrip.hidden = !show || (!refOn && !loyOn);
    }

    function setRequestCardVisible(show) {
      if (card) card.hidden = !show;
      syncPerksStripVisibility(show);
    }

    syncPerksStripVisibility(!card || !card.hidden);

    /**
     * Unhides the result section containing orders and notices.
     *
     * @return {void}
     */
    function showList() {
      if (resultSection) resultSection.hidden = false;
    }

    if (!siteFlagEnabled("enableOrderHistory")) {
      setRequestCardVisible(false);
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
      errorEl.appendChild(txt(" "));
      var a = el("a", "", tr("orders.emailUsLower", "email us"));
      a.setAttribute("href", mailtoHref());
      errorEl.appendChild(a);
      errorEl.appendChild(txt(tr("orders.sendFailedTail", " from the address you ordered with.")));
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
            if (isStr(tsField?.value)) tsToken = tsField.value.trim();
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
              var tryWrap = byId("ordersTryAnotherWrap");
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

    var tryAnotherBtn = byId("ordersTryAnotherBtn");
    if (tryAnotherBtn) {
      tryAnotherBtn.addEventListener("click", () => {
        if (confirmEl) confirmEl.hidden = true;
        var tryWrap = byId("ordersTryAnotherWrap");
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
      if (op === "set" && isStr(value) && value) {
        inMemorySessionToken = value;
      } else if (op === "clear") {
        inMemorySessionToken = "";
      }
      try {
        var store = window.sessionStorage;
        if (!store) return inMemorySessionToken || "";
        var msg = null;
        if (op === "set" && isStr(value) && value) {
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
      setRequestCardVisible(false);
      var statusSection = byId("orderStatusResultSection");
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
                  var giftShareUrl =
                    (window.location.origin || "") +
                    window.location.pathname +
                    "?gift_receipt=" +
                    encodeURIComponent(giftToken);
                  giftMod.renderGiftReceiptView(listEl, gOrder, giftToken, giftShareUrl);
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
    setRequestCardVisible(false);
    resultFirst();
    renderNotice(listEl, tr("orders.loading", "Opening your orders…"), false);
    loadOrders(token, usingSession).then((res) => {
      if (res.status === 200 && res.data && isArr(res.data.orders)) {
        storeFlag("set");
        claimSessionToken = isStr(res.data.claimToken) ? res.data.claimToken : "";
        var sessTok = isStr(res.data.sessionToken) ? res.data.sessionToken : "";
        if (sessTok) storeSession("set", sessTok);
        /* "Type the email you ordered with..." above "Your 4 orders" was
             an instruction for a step already done. */
        var lede = document.querySelector(".order-status-header .lede");
        if (lede) lede.hidden = true;
        renderOrders(listEl, res.data);
        var subTok = sessTok || (usingSession ? token : "");
        if (subTok && utils?.loadModule) {
          Promise.all([
            utils.loadModule("orders-subscriptions", "YL_ORDERS_SUBSCRIPTIONS"),
            utils.loadModule("orders-subscriptions-swap", "YL_ORDERS_SUB_SWAP").catch(() => null)
          ])
            .then(([m]) => m?.mount?.(listEl, subTok))
            .catch(() => {});
        }
        if (!scrollToLoyaltyAnchor(listEl)) {
          var h = listEl.querySelector("h2");
          if (h) {
            h.setAttribute("tabindex", "-1");
            h.focus();
          }
        }
        return;
      }
      if (res.status === 403) {
        storeSession("clear");
        if (usingSession) storeFlag("clear");
        setRequestCardVisible(true);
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
        setRequestCardVisible(false);
        renderNotice(listEl, tr("orders.off", "Order history is switched off right now."), true);
        return;
      }
      openFailed();
    }, openFailed);

    /* The Worker did not answer, or answered something unreadable. The link
       may or may not have been spent, so both ways forward are offered:
       the mail link in the notice and the form underneath it. */
    function openFailed() {
      setRequestCardVisible(true);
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
    renderPickupCard: renderPickupCard,
    money: money,
    safeLinkUrl: safeLinkUrl,
    validateClaimPhotos: validateClaimPhotos,
    setClaimToken: setClaimToken,
    openClaimDrawer: openClaimDrawer,
    openChangeRequestDrawer: openChangeRequestDrawer,
    paintClaimBadges: paintClaimBadges,
    claimPolicyCopy: claimPolicyCopy,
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

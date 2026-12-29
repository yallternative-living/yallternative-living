/* global module */
/**
 * @fileoverview Shared visual fulfillment stepper and carrier tracking card
 * renderer for orders.html (both single-order lookup in order-status.js and
 * magic-link order history in orders.js).
 *
 * SECURITY INVARIANT: This module NEVER touches HTML string assignment. Every
 * server-originated string is written with textContent, SVG icons are built
 * with createElementNS/createElement, and tracking hrefs are validated to
 * http(s) only.
 */
(function (root) {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";

  function safeHttpUrl(value, base) {
    if (typeof value !== "string" || !value) return "";
    try {
      var originBase =
        base ||
        (typeof window !== "undefined" && window.location && window.location.href
          ? window.location.href
          : "https://yallternativeliving.com/orders.html");
      var url = new URL(value, originBase);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch (e) {
      void e;
      return "";
    }
  }

  function formatOrderAmount(cents, currency) {
    var value = Number(cents);
    if (!isFinite(value)) return "";
    var code = String(currency || "usd").toUpperCase();
    if (code === "USD") {
      var whole = Math.round(value);
      return whole % 100 === 0 ? "$" + whole / 100 : "$" + (whole / 100).toFixed(2);
    }
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(
        value / 100
      );
    } catch (e) {
      void e;
      return code + " " + (value / 100).toFixed(2);
    }
  }

  function shortOrderRef(sessionId) {
    var clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
    return clean ? clean.slice(-8).toUpperCase() : "";
  }

  function formatOrderPlacedAt(seconds, locale) {
    var n = Number(seconds);
    if (!isFinite(n) || n <= 0) return "";
    var date = new Date(n * 1000);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(locale || undefined, {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    } catch (e) {
      void e;
      return date.toISOString().slice(0, 10);
    }
  }

  function cleanTrackingNumber(raw) {
    if (typeof raw !== "string") return "";
    var first = raw.split(",")[0].trim().replace(/\s+/g, "");
    if (!first || first.length < 6 || first.length > 40) return "";
    return /^[A-Za-z0-9][A-Za-z0-9-]{4,38}[A-Za-z0-9]$/.test(first) ? first : "";
  }

  function firstParam(params, names) {
    for (var i = 0; i < names.length; i++) {
      var val = params.get(names[i]);
      var clean = cleanTrackingNumber(val || "");
      if (clean) return clean;
    }
    return "";
  }

  /**
   * Parses standard carrier URLs (USPS, UPS, FedEx, DHL) safely from a raw
   * tracking URL. Returns null if the URL is missing or unsafe (non-http(s)).
   * Non-standard/custom URLs degrade cleanly with empty carrier & number.
   *
   * @param {?string} rawUrl
   * @param {function(string): string=} safeLinkUrlFn
   * @returns {?{url: string, carrier: string, trackingNumber: string}}
   */
  function parseTrackingInfo(rawUrl, safeLinkUrlFn) {
    var safe = (typeof safeLinkUrlFn === "function" ? safeLinkUrlFn : safeHttpUrl)(
      String(rawUrl || "")
    );
    if (!safe) return null;

    var carrier = "";
    var trackingNumber = "";
    try {
      var u = new URL(safe);
      var host = String(u.hostname || "").toLowerCase();
      var params = u.searchParams;
      var path = String(u.pathname || "");

      if (/(^|\.)usps\.com$/i.test(host)) {
        carrier = "USPS";
        trackingNumber = firstParam(params, ["tLabels", "qtc_tLabels1", "origTrackNum"]);
        if (!trackingNumber) {
          var uspsPath = /\/track(?:ing)?\/([A-Za-z0-9-]{6,40})/i.exec(path);
          if (uspsPath) trackingNumber = cleanTrackingNumber(uspsPath[1]);
        }
      } else if (/(^|\.)ups\.com$/i.test(host)) {
        carrier = "UPS";
        trackingNumber = firstParam(params, [
          "tracknum",
          "TrackingNumber",
          "trackNums",
          "InquiryNumber1"
        ]);
        if (!trackingNumber) {
          var upsPath = /(1Z[A-Za-z0-9]{16})/i.exec(path + " " + u.search);
          if (upsPath) trackingNumber = cleanTrackingNumber(upsPath[1].toUpperCase());
        }
      } else if (/(^|\.)fedex\.com$/i.test(host)) {
        carrier = "FedEx";
        trackingNumber = firstParam(params, [
          "trknbr",
          "tracknumbers",
          "trackingnumber",
          "trackingNumber"
        ]);
        if (!trackingNumber) {
          var fxPath = /\/tracking\/([A-Za-z0-9-]{8,40})/i.exec(path);
          if (fxPath) trackingNumber = cleanTrackingNumber(fxPath[1]);
        }
      } else if (/(^|\.)dhl\.(com|de|co\.uk)$/i.test(host)) {
        carrier = "DHL";
        trackingNumber = firstParam(params, [
          "tracking-id",
          "AWB",
          "awb",
          "piececode",
          "trackingNumber"
        ]);
        if (!trackingNumber) {
          var dhlPath = /\/tracking\/([A-Za-z0-9-]{6,40})/i.exec(path);
          if (dhlPath) trackingNumber = cleanTrackingNumber(dhlPath[1]);
        }
      }
    } catch (e) {
      void e;
    }

    return {
      url: safe,
      carrier: carrier,
      trackingNumber: trackingNumber
    };
  }

  /**
   * Parses a YYYY-MM-DD string, ISO string, or Unix epoch seconds into a Date.
   * Date-only YYYY-MM-DD strings are constructed in local time so US timezones
   * never shift the calendar date backward by one day.
   */
  function parseDateValue(value) {
    if (value == null || value === "") return null;
    if (typeof value === "number" || /^\d+$/.test(String(value).trim())) {
      var n = Number(value);
      if (!isFinite(n) || n <= 0) return null;
      var ms = n < 1e12 ? n * 1000 : n;
      var dNum = new Date(ms);
      return isNaN(dNum.getTime()) ? null : dNum;
    }
    var str = String(value).trim();
    var ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (ymd) {
      var dLocal = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
      return isNaN(dLocal.getTime()) ? null : dLocal;
    }
    var dIso = new Date(str);
    return isNaN(dIso.getTime()) ? null : dIso;
  }

  function formatDate(value, style, isEs) {
    var date = parseDateValue(value);
    if (!date) return "";
    var opts =
      style === "short"
        ? { month: "short", day: "numeric" }
        : { year: "numeric", month: "short", day: "numeric" };
    try {
      return date.toLocaleDateString(isEs ? "es" : undefined, opts);
    } catch (e) {
      void e;
      return date.toISOString().slice(0, 10);
    }
  }

  function normalizeDeliveryMode(raw) {
    var s = String(raw || "")
      .trim()
      .toLowerCase();
    if (s === "pickup" || s === "digital" || s === "ship" || s === "workshop") return s;
    return "ship";
  }

  /**
   * Normalises either a POST /api/order-status payload or a GET /api/orders
   * item into a mode-aware stepper or exception banner model.
   *
   * @param {?Object} order
   * @param {boolean=} isEs
   * @returns {!Object}
   */
  function buildFulfillmentModel(order, isEs) {
    var o = order || {};
    var hasFulfillmentObj = o.fulfillment && typeof o.fulfillment === "object";
    var sessionStatus = hasFulfillmentObj ? String(o.status || "").toLowerCase() : "";
    var paymentStatus = hasFulfillmentObj ? String(o.paymentStatus || "").toLowerCase() : "";
    var fulfillmentStatus = String(hasFulfillmentObj ? o.fulfillment.status || "" : o.status || "")
      .trim()
      .toLowerCase();
    var trackingUrl = hasFulfillmentObj ? o.fulfillment.trackingUrl || "" : o.trackingUrl || "";
    var shippedAt = hasFulfillmentObj ? o.fulfillment.shippedAt || "" : o.shippedAt || "";
    var delivery = normalizeDeliveryMode(o.delivery);
    var refund = String(o.refund || "")
      .trim()
      .toLowerCase();
    var disputed = o.disputed === true || fulfillmentStatus === "disputed";
    var pickupMarket = typeof o.pickupMarket === "string" ? o.pickupMarket.trim() : "";

    var isShippedOrDone =
      fulfillmentStatus === "shipped" ||
      fulfillmentStatus === "fulfilled" ||
      fulfillmentStatus === "delivered" ||
      fulfillmentStatus === "picked_up";

    if (sessionStatus === "expired") {
      return {
        kind: "banner",
        code: "expired",
        titleKey: "orders.banner.expiredTitle",
        titleEn: "Expired / not completed",
        detailKey: "orders.banner.expiredDetail",
        detailEn: "This checkout session expired before payment completed.",
        trackingUrl: "",
        shippedAt: ""
      };
    }

    if (
      hasFulfillmentObj &&
      paymentStatus &&
      paymentStatus !== "paid" &&
      paymentStatus !== "no_payment_required"
    ) {
      return {
        kind: "banner",
        code: "unpaid",
        titleKey: "orders.banner.unpaidTitle",
        titleEn: "Payment pending",
        detailKey: "orders.banner.unpaidDetail",
        detailEn: "We'll start preparing this order as soon as payment clears.",
        trackingUrl: "",
        shippedAt: ""
      };
    }

    if (
      refund === "full" ||
      fulfillmentStatus === "refunded" ||
      fulfillmentStatus === "disputed_lost"
    ) {
      return {
        kind: "banner",
        code: "refunded",
        titleKey: "orders.banner.refundedTitle",
        titleEn: "Refunded",
        detailKey: "orders.banner.refundedDetail",
        detailEn:
          "This order was refunded. Refunds usually land back on your original payment method within 5\u201310 business days.",
        trackingUrl: "",
        shippedAt: ""
      };
    }

    if (fulfillmentStatus === "cancelled" || fulfillmentStatus === "canceled") {
      return {
        kind: "banner",
        code: "cancelled",
        titleKey: "orders.banner.cancelledTitle",
        titleEn: "Cancelled",
        detailKey: "orders.banner.cancelledDetail",
        detailEn: "This order was cancelled and will not ship.",
        trackingUrl: "",
        shippedAt: ""
      };
    }

    if (disputed && !isShippedOrDone) {
      return {
        kind: "banner",
        code: "disputed",
        titleKey: "orders.banner.disputedTitle",
        titleEn: "On hold",
        detailKey: "orders.banner.disputedDetail",
        detailEn:
          "This payment is under review with the card issuer, so fulfillment is paused. Email orders@yallternativeliving.com and a person will help.",
        trackingUrl: "",
        shippedAt: ""
      };
    }

    var placedShort = formatDate(o.placedAt, "short", isEs);
    var shippedShort = formatDate(shippedAt, "short", isEs);
    var steps;
    var activeIdx;

    if (delivery === "workshop") {
      var attended = isShippedOrDone;
      activeIdx = 1;
      steps = [
        {
          id: "placed",
          state: "complete",
          icon: "check",
          labelKey: "orders.step.placed",
          labelEn: "Order Placed",
          subKey: placedShort ? null : "orders.step.placedSub",
          subEn: placedShort || "Payment confirmed"
        },
        {
          id: "workshop",
          state: attended ? "complete" : "current",
          icon: attended ? "check" : "pickup",
          labelKey: attended ? "orders.step.attended" : "orders.step.seatReserved",
          labelEn: attended ? "Attended" : "Seat Reserved",
          subKey: attended ? "orders.step.complete" : "orders.step.seeYouWorkshop",
          subEn: attended ? "Complete" : "See you at the workshop"
        }
      ];
    } else if (delivery === "digital") {
      var digitalDone = isShippedOrDone;
      activeIdx = digitalDone ? 1 : 1;
      steps = [
        {
          id: "placed",
          state: "complete",
          icon: "check",
          labelKey: "orders.step.placed",
          labelEn: "Order Placed",
          subKey: placedShort ? null : "orders.step.placedSub",
          subEn: placedShort || "Payment confirmed"
        },
        {
          id: "digital",
          state: digitalDone ? "complete" : "current",
          icon: digitalDone ? "check" : "mail",
          labelKey: "orders.step.deliveredEmail",
          labelEn: "Delivered by Email",
          subKey: digitalDone ? "orders.step.sentInbox" : "orders.step.checkInbox",
          subEn: digitalDone ? "Sent to your inbox" : "Check your inbox"
        }
      ];
    } else if (delivery === "pickup") {
      var pickedUp = isShippedOrDone;
      var readyForPickup =
        fulfillmentStatus === "ready" || fulfillmentStatus === "ready_for_pickup";
      activeIdx = pickedUp ? 2 : readyForPickup ? 2 : 1;
      steps = [
        {
          id: "placed",
          state: "complete",
          icon: "check",
          labelKey: "orders.step.placed",
          labelEn: "Order Placed",
          subKey: placedShort ? null : "orders.step.placedSub",
          subEn: placedShort || "Payment confirmed"
        },
        {
          id: "workbench",
          state: pickedUp || readyForPickup ? "complete" : "current",
          icon: pickedUp || readyForPickup ? "check" : "workbench",
          labelKey: "orders.step.workbench",
          labelEn: "At Workbench",
          subKey: "orders.step.workbenchSub",
          subEn: "Handmade prep"
        },
        {
          id: "pickup",
          state: pickedUp ? "complete" : readyForPickup ? "current" : "next",
          icon: pickedUp ? "check" : "pickup",
          labelKey: pickedUp ? "orders.step.pickedUp" : "orders.step.marketPickup",
          labelEn: pickedUp ? "Picked Up" : "Market Pick-Up",
          subKey: pickupMarket
            ? null
            : pickedUp
              ? "orders.step.complete"
              : "orders.step.pickupWaiting",
          subEn: pickupMarket || (pickedUp ? "Complete" : "Waiting at our table")
        }
      ];
    } else {
      var delivered = fulfillmentStatus === "delivered";
      var shipped =
        delivered || fulfillmentStatus === "shipped" || fulfillmentStatus === "fulfilled";
      activeIdx = delivered ? 3 : shipped ? 2 : 1;
      steps = [
        {
          id: "placed",
          state: "complete",
          icon: "check",
          labelKey: "orders.step.placed",
          labelEn: "Order Placed",
          subKey: placedShort ? null : "orders.step.placedSub",
          subEn: placedShort || "Payment confirmed"
        },
        {
          id: "workbench",
          state: shipped ? "complete" : "current",
          icon: shipped ? "check" : "workbench",
          labelKey: "orders.step.workbench",
          labelEn: "At Workbench",
          subKey: "orders.step.workbenchSub",
          subEn: "Handmade prep"
        },
        {
          id: "shipped",
          state: delivered ? "complete" : shipped ? "current" : "next",
          icon: delivered ? "check" : "truck",
          labelKey: "orders.step.shipped",
          labelEn: "Shipped",
          subKey: shippedShort ? null : shipped ? "orders.step.inTransit" : "orders.step.shipsIn",
          subEn: shippedShort || (shipped ? "On its way" : "1\u20133 business days")
        },
        {
          id: "delivered",
          state: delivered ? "complete" : "next",
          icon: delivered ? "check" : "box",
          labelKey: "orders.step.delivered",
          labelEn: "Delivered",
          subKey: delivered ? "orders.step.complete" : "orders.step.pending",
          subEn: delivered ? "Complete" : "Pending"
        }
      ];
    }

    var progressPct = steps.length > 1 ? Math.round((activeIdx / (steps.length - 1)) * 100) : 100;

    return {
      kind: "stepper",
      delivery: delivery,
      steps: steps,
      progressPct: progressPct,
      trackingUrl: trackingUrl,
      shippedAt: shippedAt
    };
  }

  function svgEl(doc, tag, attrs) {
    var node =
      typeof doc.createElementNS === "function"
        ? doc.createElementNS(SVG_NS, tag)
        : doc.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          node.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return node;
  }

  function makeStepIcon(doc, name) {
    var svg = svgEl(doc, "svg", {
      class: "yl-icon",
      width: "15",
      height: "15",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": name === "check" ? "2.6" : "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    });
    if (name === "check") {
      svg.appendChild(svgEl(doc, "polyline", { points: "20 6 9 17 4 12" }));
    } else if (name === "workbench") {
      svg.appendChild(
        svgEl(doc, "path", {
          d: "M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"
        })
      );
      svg.appendChild(
        svgEl(doc, "path", { d: "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" })
      );
    } else if (name === "truck") {
      svg.appendChild(svgEl(doc, "rect", { x: "1", y: "3", width: "15", height: "13" }));
      svg.appendChild(svgEl(doc, "polygon", { points: "16 8 20 8 23 11 23 16 16 16 16 8" }));
      svg.appendChild(svgEl(doc, "circle", { cx: "5.5", cy: "18.5", r: "2.5" }));
      svg.appendChild(svgEl(doc, "circle", { cx: "18.5", cy: "18.5", r: "2.5" }));
    } else if (name === "box") {
      svg.appendChild(
        svgEl(doc, "path", {
          d: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"
        })
      );
      svg.appendChild(svgEl(doc, "polyline", { points: "3.27 6.96 12 12.01 20.73 6.96" }));
      svg.appendChild(svgEl(doc, "line", { x1: "12", y1: "22.08", x2: "12", y2: "12" }));
    } else if (name === "pickup") {
      svg.appendChild(svgEl(doc, "path", { d: "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" }));
      svg.appendChild(svgEl(doc, "circle", { cx: "12", cy: "10", r: "3" }));
    } else if (name === "mail") {
      svg.appendChild(
        svgEl(doc, "path", {
          d: "M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"
        })
      );
      svg.appendChild(svgEl(doc, "polyline", { points: "22,6 12,13 2,6" }));
    } else {
      svg.appendChild(svgEl(doc, "circle", { cx: "12", cy: "12", r: "10" }));
      svg.appendChild(svgEl(doc, "line", { x1: "12", y1: "8", x2: "12", y2: "12" }));
      svg.appendChild(svgEl(doc, "line", { x1: "12", y1: "16", x2: "12.01", y2: "16" }));
    }
    return svg;
  }

  function detectSpanish(opts) {
    if (opts && typeof opts.isSpanish === "boolean") return opts.isSpanish;
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem("yl-lang") === "es";
    } catch (e) {
      void e;
      return false;
    }
  }

  function applyText(node, key, vars, fallbackEn, opts) {
    if (opts && typeof opts.setTpl === "function" && key && vars) {
      opts.setTpl(node, fallbackEn, key, vars);
      return;
    }
    var text = fallbackEn;
    if (opts && typeof opts.tr === "function" && key) {
      text = opts.tr(key, vars || null, fallbackEn);
    } else if (
      key &&
      typeof window !== "undefined" &&
      typeof window.YL_T === "function" &&
      detectSpanish(opts)
    ) {
      try {
        var translated = window.YL_T(key, vars || {});
        if (typeof translated === "string" && translated && translated !== key) text = translated;
      } catch (e) {
        void e;
      }
    }
    node.textContent = text;
    if (key && vars && typeof node.setAttribute === "function") {
      node.setAttribute("data-i18n-tpl", key);
      node.setAttribute("data-i18n-vars", JSON.stringify(vars));
    }
  }

  function copyTextWithFallback(doc, codeEl, text, onDone) {
    var nav = typeof navigator !== "undefined" ? navigator : null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
      try {
        var p = nav.clipboard.writeText(text);
        if (p && typeof p.then === "function") {
          p.then(
            function () {
              onDone("copied");
            },
            function () {
              selectForManualCopy(doc, codeEl, onDone);
            }
          );
          return;
        }
      } catch (e) {
        void e;
      }
    }
    selectForManualCopy(doc, codeEl, onDone);
  }

  function selectForManualCopy(doc, codeEl, onDone) {
    try {
      if (
        codeEl &&
        typeof doc.createRange === "function" &&
        typeof window !== "undefined" &&
        typeof window.getSelection === "function"
      ) {
        var range = doc.createRange();
        range.selectNodeContents(codeEl);
        var sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    } catch (e) {
      void e;
    }
    onDone("selected");
  }

  /**
   * Renders the shared fulfillment stepper (or exception banner) and carrier
   * tracking card into a detached `.yl-fulfillment` container element.
   *
   * @param {!Document} doc
   * @param {?Object} order
   * @param {?Object=} opts { safeLinkUrl, tr, setTpl, isSpanish }
   * @returns {!HTMLElement}
   */
  function renderFulfillment(doc, order, opts) {
    var options = opts || {};
    var isEs = detectSpanish(options);
    var model = buildFulfillmentModel(order, isEs);
    var wrap = doc.createElement("div");
    wrap.className = "yl-fulfillment";

    if (model.kind === "banner") {
      var banner = doc.createElement("div");
      banner.className = "yl-fulfillment-banner yl-banner-" + model.code;
      banner.setAttribute("role", "status");

      var iconWrap = doc.createElement("span");
      iconWrap.className = "yl-banner-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.appendChild(makeStepIcon(doc, "alert"));
      banner.appendChild(iconWrap);

      var textWrap = doc.createElement("div");
      textWrap.className = "yl-banner-body";

      var title = doc.createElement("strong");
      title.className = "yl-banner-title";
      applyText(title, model.titleKey, null, model.titleEn, options);
      textWrap.appendChild(title);

      var detail = doc.createElement("p");
      detail.className = "yl-banner-detail";
      applyText(detail, model.detailKey, null, model.detailEn, options);
      textWrap.appendChild(detail);

      banner.appendChild(textWrap);
      wrap.appendChild(banner);
    } else {
      var stepperWrap = doc.createElement("div");
      stepperWrap.className = "yl-stepper-wrap yl-steps-" + model.steps.length;

      var track = doc.createElement("div");
      track.className = "yl-stepper-track";
      track.setAttribute("aria-hidden", "true");
      var fill = doc.createElement("div");
      fill.className = "yl-stepper-fill";
      fill.style.width = model.progressPct + "%";
      track.appendChild(fill);
      stepperWrap.appendChild(track);

      var ol = doc.createElement("ol");
      ol.className = "yl-fulfillment-stepper thank-you-timeline";
      var progressLabel =
        options && typeof options.tr === "function"
          ? options.tr("orders.stepperAria", null, "Order fulfillment progress")
          : "Order fulfillment progress";
      ol.setAttribute("aria-label", progressLabel);

      for (var i = 0; i < model.steps.length; i++) {
        var step = model.steps[i];
        var li = doc.createElement("li");
        li.className = "timeline-step step-" + step.state;
        if (step.state === "current") li.setAttribute("aria-current", "step");

        var marker = doc.createElement("span");
        marker.className = "timeline-marker";
        marker.setAttribute("aria-hidden", "true");
        marker.appendChild(makeStepIcon(doc, step.icon));
        li.appendChild(marker);

        var textCol = doc.createElement("span");
        textCol.className = "timeline-text";

        var stepTitle = doc.createElement("span");
        stepTitle.className = "timeline-title";
        applyText(stepTitle, step.labelKey, null, step.labelEn, options);
        textCol.appendChild(stepTitle);

        if (step.subEn) {
          var stepSub = doc.createElement("span");
          stepSub.className = "timeline-sub";
          applyText(stepSub, step.subKey, null, step.subEn, options);
          textCol.appendChild(stepSub);
        }

        li.appendChild(textCol);
        ol.appendChild(li);
      }

      stepperWrap.appendChild(ol);
      wrap.appendChild(stepperWrap);
    }

    var trackInfo = parseTrackingInfo(model.trackingUrl, options.safeLinkUrl);
    if (trackInfo) {
      var carrierCard = doc.createElement("div");
      carrierCard.className = "yl-carrier-card";

      var meta = doc.createElement("div");
      meta.className = "yl-carrier-meta";

      var topRow = doc.createElement("div");
      topRow.className = "yl-carrier-head";

      if (trackInfo.carrier) {
        var badge = doc.createElement("span");
        badge.className = "yl-carrier-badge";
        badge.textContent = trackInfo.carrier;
        topRow.appendChild(badge);
      }

      var shippedFormatted = formatDate(model.shippedAt, "medium", isEs);
      if (shippedFormatted) {
        var shippedEl = doc.createElement("span");
        shippedEl.className = "yl-carrier-shipped";
        applyText(
          shippedEl,
          "orders.shippedOn",
          { date: shippedFormatted },
          "Shipped " + shippedFormatted,
          options
        );
        topRow.appendChild(shippedEl);
      }

      if (topRow.children.length > 0) {
        meta.appendChild(topRow);
      }

      if (trackInfo.trackingNumber) {
        var codeRow = doc.createElement("div");
        codeRow.className = "yl-tracking-row";

        var codeEl = doc.createElement("code");
        codeEl.className = "yl-tracking-code";
        codeEl.textContent = trackInfo.trackingNumber;
        codeRow.appendChild(codeEl);

        var copyBtn = doc.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "yl-copy-btn";
        applyText(copyBtn, "orders.copyTracking", null, "Copy", options);
        var copyAria =
          options && typeof options.tr === "function"
            ? options.tr("orders.copyTrackingAria", null, "Copy tracking number")
            : "Copy tracking number";
        copyBtn.setAttribute("aria-label", copyAria);

        var liveEl = doc.createElement("span");
        liveEl.className = "sr-only yl-copy-live";
        liveEl.setAttribute("aria-live", "polite");
        liveEl.setAttribute("aria-atomic", "true");

        var resetTimer = null;
        copyBtn.addEventListener("click", function () {
          copyTextWithFallback(doc, codeEl, trackInfo.trackingNumber, function (outcome) {
            if (resetTimer !== null) clearTimeout(resetTimer);
            var copiedLabel =
              options && typeof options.tr === "function"
                ? options.tr("orders.copiedTracking", null, "Copied")
                : "Copied";
            var liveMsg =
              outcome === "selected"
                ? options && typeof options.tr === "function"
                  ? options.tr("orders.trackingSelected", null, "Tracking number selected")
                  : "Tracking number selected"
                : options && typeof options.tr === "function"
                  ? options.tr("orders.trackingCopied", null, "Tracking number copied")
                  : "Tracking number copied";
            copyBtn.textContent = copiedLabel;
            liveEl.textContent = liveMsg;
            resetTimer = setTimeout(function () {
              applyText(copyBtn, "orders.copyTracking", null, "Copy", options);
              resetTimer = null;
            }, 2000);
          });
        });

        codeRow.appendChild(copyBtn);
        codeRow.appendChild(liveEl);
        meta.appendChild(codeRow);
      }

      if (meta.children.length > 0) {
        carrierCard.appendChild(meta);
      }

      var trackLink = doc.createElement("a");
      trackLink.className = "btn btn-primary btn-sm yl-track-btn";
      trackLink.setAttribute("href", trackInfo.url);
      trackLink.setAttribute("rel", "noopener noreferrer");
      trackLink.setAttribute("target", "_blank");
      applyText(trackLink, "orders.track", null, "Track this shipment", options);
      carrierCard.appendChild(trackLink);

      wrap.appendChild(carrierCard);
    }

    return wrap;
  }

  var api = {
    safeHttpUrl: safeHttpUrl,
    formatOrderAmount: formatOrderAmount,
    shortOrderRef: shortOrderRef,
    formatOrderPlacedAt: formatOrderPlacedAt,
    parseTrackingInfo: parseTrackingInfo,
    formatDate: formatDate,
    buildFulfillmentModel: buildFulfillmentModel,
    renderFulfillment: renderFulfillment
  };

  if (root) root.YL_ORDER_FULFILLMENT = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);

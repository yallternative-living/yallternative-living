/* global module, require */
/**
 * @fileoverview Shared workshop ticketing classification helpers for
 * Y'allternative Living.
 *
 * Shared across `events.html` / `index.html` (`main.js`), CMS live preview
 * (`admin/preview-templates.js`), and the static build (`scripts/build-site-data.js`).
 * Loaded with `defer` on workshop-rendering pages (publishing `window.YL_WORKSHOP_UTILS`)
 * and `require()`d in Node with zero DOM side effects on load.
 */
(function (root) {
  "use strict";

  var utils =
    (root && root.YL_UTILS) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("./storefront-utils.js");
          } catch {
            return {};
          }
        })()
      : {});

  var money = utils.money;
  var safeLinkUrl = utils.safeLinkUrl;

  function workshopSpotsGiven(v) {
    return typeof v === "number" || (typeof v === "string" && v.trim() !== "");
  }

  function workshopSellsOnSite(w) {
    if (!w || typeof w !== "object" || (typeof w.ticketUrl === "string" && w.ticketUrl.trim())) {
      return false;
    }
    var p = +w.price;
    var s = +w.spots;
    return workshopSpotsGiven(w.spots) && isFinite(p) && p > 0 && Number.isInteger(s) && s >= 0;
  }

  function classifyWorkshopTicket(ev, opts) {
    var e = ev || {};
    var o = opts || {};
    var p = +e.price;
    var ok = isFinite(p) && p > 0;
    var onSite = o.requireId
      ? Boolean(e.ticketId && ok && workshopSpotsGiven(e.spots))
      : workshopSellsOnSite(e);
    var s = +e.spots;
    var intS = Number.isInteger(s) ? s : null;
    var left = onSite
      ? typeof e.liveSpots === "number"
        ? e.liveSpots
        : s === 0
          ? 0
          : o.useCms
            ? intS
            : null
      : null;
    var url = !onSite && e.ticketUrl ? (o.safeUrl || safeLinkUrl)(e.ticketUrl) : "";
    return {
      state: onSite
        ? left === 0
          ? "sold-out"
          : left !== null && left <= (o.lowStock > 0 ? o.lowStock : 5)
            ? "low-stock"
            : "available"
        : url
          ? "external"
          : "coming-soon",
      price: p,
      priceText: ok ? money(p) : "",
      left: left,
      maxQty: onSite ? (left !== null ? left : intS) : null,
      ticketUrl: url || ""
    };
  }

  var api = {
    workshopSpotsGiven: workshopSpotsGiven,
    workshopSellsOnSite: workshopSellsOnSite,
    classifyWorkshopTicket: classifyWorkshopTicket
  };

  if (root) root.YL_WORKSHOP_UTILS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);

/* global module */
/**
 * @fileoverview Shared scent-matched in-stock alternatives matcher and compact
 * shelf/modal renderer for sold-out PDPs and the restock confirmation dialog.
 *
 * Used at build time by scripts/build-site-data.js (via CommonJS require) and
 * at runtime by assets/js/pdp-engine.js and assets/js/restock-modal.js (via
 * window.YL_SCENT_ALTS or CommonJS require in tests).
 */
(function (root) {
  "use strict";

  var DEFAULT_CATEGORY_LABELS = {
    salves: "Salves",
    soaks: "Soaks",
    body: "Body & Skin",
    ritual: "Ritual & Alt",
    apparel: "Apparel"
  };

  var IGNORE_NOTES = { none: true, unscented: true, "n/a": true };

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function normStr(s) {
    return String(s == null ? "" : s)
      .trim()
      .toLowerCase();
  }

  function isOptionSoldOut(o) {
    return !!(
      o &&
      typeof o === "object" &&
      (o.soldOut === true ||
        (typeof o.stock === "number" && Number.isFinite(o.stock) && o.stock <= 0))
    );
  }

  function isBuyableProduct(p) {
    if (!p || typeof p !== "object" || !p.id || p.id === "yallternative-gift-card") return false;
    if (p.comingSoon === true || p.inStock === false) return false;
    if (typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0) return false;
    var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : null;
    if (opts && opts.length > 0 && opts.every(isOptionSoldOut)) return false;
    return true;
  }

  function extractScentNotes(p, detailsMap) {
    var notes = [];
    if (!p || typeof p !== "object") return notes;
    var sp = p.scentProfile || (detailsMap && detailsMap[p.id] && detailsMap[p.id].scentProfile);
    if (!sp || typeof sp !== "object") return notes;
    var seen = Object.create(null);
    ["top", "heart", "base"].forEach(function (tier) {
      var raw = sp[tier];
      if (typeof raw !== "string" || !raw.trim()) return;
      raw.split(/[,;/+&]+/).forEach(function (part) {
        var token = part.trim().toLowerCase();
        if (!token || IGNORE_NOTES[token] || seen[token]) return;
        seen[token] = true;
        notes.push(token);
      });
    });
    return notes;
  }

  function toProductArray(products) {
    if (!products) return [];
    if (Array.isArray(products)) return products;
    if (typeof products.values === "function") return Array.from(products.values());
    return [];
  }

  /**
   * Ranks up to `limit` (default 3) buyable alternatives by:
   *   1. Exact `scent` match (+100)
   *   2. Shared `category` (+20)
   *   3. Overlapping `scentProfile` notes (+10 per shared note)
   * Excludes current product, gift card, coming-soon, sold-out, and zero-score items.
   */
  function findInStockAlternatives(current, products, opts) {
    if (!current || typeof current !== "object") return [];
    var cfg = opts || {};
    var limit = typeof cfg.limit === "number" && cfg.limit > 0 ? cfg.limit : 3;
    var detailsMap = cfg.detailsMap || null;
    var curId = current.id || "";
    var curScent = normStr(current.scent);
    var curCat = normStr(current.category);
    var curNotes = extractScentNotes(current, detailsMap);
    var curNoteSet = Object.create(null);
    curNotes.forEach(function (n) {
      curNoteSet[n] = true;
    });

    if (!curScent && !curNotes.length && !curCat) return [];

    var list = toProductArray(products);
    var excluded =
      typeof root !== "undefined" &&
      root.YL_ALLERGEN_PROFILE &&
      typeof root.YL_ALLERGEN_PROFILE.get === "function"
        ? root.YL_ALLERGEN_PROFILE.get()
        : [];
    var scored = [];
    for (var i = 0; i < list.length; i++) {
      var cand = list[i];
      if (!isBuyableProduct(cand) || cand.id === curId) continue;
      if (
        excluded.length &&
        Array.isArray(cand.allergens) &&
        cand.allergens.some(function (a) {
          return excluded.indexOf(a) !== -1;
        })
      )
        continue;

      var score = 0;
      var candScent = normStr(cand.scent);
      var exactScent = !!(curScent && candScent && candScent === curScent);
      if (exactScent) score += 100;

      var candCat = normStr(cand.category);
      if (curCat && candCat && candCat === curCat) score += 20;

      var overlap = 0;
      if (curNotes.length) {
        var candNotes = extractScentNotes(cand, detailsMap);
        for (var j = 0; j < candNotes.length; j++) {
          if (curNoteSet[candNotes[j]]) overlap++;
        }
        score += overlap * 10;
      }

      if (score <= 0) continue;
      scored.push({
        product: cand,
        score: score,
        exactScent: exactScent,
        overlap: overlap,
        bestseller: cand.bestseller === true ? 1 : 0,
        featured: cand.featured === true ? 1 : 0,
        idx: i
      });
    }

    scored.sort(function (a, b) {
      return (
        b.score - a.score ||
        b.overlap - a.overlap ||
        b.bestseller - a.bestseller ||
        b.featured - a.featured ||
        a.idx - b.idx
      );
    });

    return scored.slice(0, limit).map(function (entry) {
      return entry.product;
    });
  }

  function formatMoneyShort(n) {
    var cents = Number.isFinite(+n) ? Math.round(+n * 100) : 0;
    return "$" + (cents % 100 ? (cents / 100).toFixed(2) : cents / 100);
  }

  function formatPriceRange(p) {
    var base = Number(p && p.price) || 0;
    var opts = p && p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    var prices = [];
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      if (!o || isOptionSoldOut(o)) continue;
      var delta = Number.isFinite(Number(o.priceDelta)) ? Number(o.priceDelta) : 0;
      prices.push(base + delta);
    }
    if (!prices.length) return formatMoneyShort(base);
    var low = Math.min(...prices);
    var high = Math.max(...prices);
    return low === high
      ? formatMoneyShort(low)
      : formatMoneyShort(low) + "\u2013" + formatMoneyShort(high);
  }

  function categoryDisplay(cat, map) {
    var key = normStr(cat);
    if (!key) return "";
    if (map && Object.hasOwn(map, key)) return map[key];
    if (Object.hasOwn(DEFAULT_CATEGORY_LABELS, key)) return DEFAULT_CATEGORY_LABELS[key];
    return String(cat);
  }

  function defaultAbsImage(src) {
    if (!src) return "";
    if (/^(?:https?:)?\//.test(src)) return src;
    return "/" + src;
  }

  function buildHeading(current, alts) {
    var curScent = current && typeof current.scent === "string" ? current.scent.trim() : "";
    if (
      curScent &&
      alts.length &&
      alts.some(function (a) {
        return normStr(a.scent) === normStr(curScent);
      })
    ) {
      return "In-stock alternatives in " + curScent;
    }
    return "In-stock alternatives";
  }

  function renderAltRowHtml(p, opts) {
    var cfg = opts || {};
    var absImg = typeof cfg.rootAbsImage === "function" ? cfg.rootAbsImage : defaultAbsImage;
    var catLabel = categoryDisplay(p.category, cfg.categoryLabelMap);
    var scentLabel = typeof p.scent === "string" ? p.scent.trim() : "";
    var metaParts = [];
    if (catLabel) metaParts.push(catLabel);
    if (scentLabel) metaParts.push(scentLabel);
    var meta = metaParts.join(" \u00b7 ");
    var imgSrc = p.image ? absImg(p.image) : "";
    var thumbHtml = imgSrc
      ? '<img class="pdp-alt-thumb" src="' +
        escHtml(imgSrc) +
        '" alt="" width="48" height="48" loading="lazy" decoding="async">'
      : "";
    var chevron =
      '<svg class="pdp-alt-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

    return (
      '<a class="pdp-alt-row" href="/products/' +
      encodeURIComponent(p.id) +
      '.html" data-alt-id="' +
      escHtml(p.id) +
      '">' +
      '<span class="pdp-alt-left">' +
      thumbHtml +
      '<span class="pdp-alt-info">' +
      '<span class="pdp-alt-name">' +
      escHtml(p.name) +
      "</span>" +
      (meta ? '<span class="pdp-alt-meta">' + escHtml(meta) + "</span>" : "") +
      "</span>" +
      "</span>" +
      '<span class="pdp-alt-right">' +
      '<span class="pdp-alt-price">' +
      escHtml(formatPriceRange(p)) +
      "</span>" +
      '<span class="pdp-alt-stock">In stock</span>' +
      chevron +
      "</span>" +
      "</a>"
    );
  }

  function renderSiblingsHtml(siblings, includeLabel) {
    if (!Array.isArray(siblings) || !siblings.length) return "";
    var btns = siblings
      .map(function (label) {
        return (
          '<button type="button" class="pdp-alt-sibling-btn" data-select-variant="' +
          escHtml(label) +
          '">' +
          escHtml(label) +
          "</button>"
        );
      })
      .join("");
    return (
      '<div class="pdp-alt-siblings">' +
      (includeLabel ? '<p class="pdp-alt-siblings-label">In stock in other sizes</p>' : "") +
      '<div class="pdp-alt-siblings-list">' +
      btns +
      "</div>" +
      "</div>"
    );
  }

  function renderAlternativesShelfHtml(current, alts, opts) {
    var cfg = opts || {};
    var siblings = Array.isArray(cfg.siblingVariants) ? cfg.siblingVariants : [];
    var items = Array.isArray(alts) ? alts : [];
    if (!items.length && !siblings.length) return "";

    var headingId = cfg.headingId || "pdpAltsHeading";
    var headingTag = cfg.headingTag || "h2";
    var headingText = items.length ? buildHeading(current, items) : "In stock in other sizes";
    var listHtml = items.length
      ? '<div class="pdp-alts-list">' +
        items
          .map(function (p) {
            return renderAltRowHtml(p, cfg);
          })
          .join("") +
        "</div>"
      : "";

    if (cfg.modal) {
      if (!items.length) return "";
      return (
        "<" +
        headingTag +
        ' class="pdp-alts-heading" id="' +
        escHtml(headingId) +
        '">' +
        escHtml(headingText) +
        "</" +
        headingTag +
        ">" +
        listHtml
      );
    }

    return (
      '<section class="pdp-alts" id="pdpAlternativesShelf" aria-labelledby="' +
      escHtml(headingId) +
      '">' +
      "<" +
      headingTag +
      ' class="pdp-alts-heading" id="' +
      escHtml(headingId) +
      '">' +
      escHtml(headingText) +
      "</" +
      headingTag +
      ">" +
      renderSiblingsHtml(siblings, items.length > 0) +
      listHtml +
      "</section>"
    );
  }

  function ensureCss(doc) {
    var d = doc || (typeof document !== "undefined" ? document : null);
    if (!d || !d.querySelector || !d.createElement) return;
    if (d.querySelector('link[href*="pdp-alternatives.css"]')) return;
    var link = d.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/css/pdp-alternatives.css";
    (d.head || d.documentElement).appendChild(link);
  }

  function mountPdpAlternatives(current, products, opts) {
    var cfg = opts || {};
    var d = cfg.document || (typeof document !== "undefined" ? document : null);
    if (!d) return null;
    var existing = d.getElementById("pdpAlternativesShelf");
    var siblings = Array.isArray(cfg.siblingVariants) ? cfg.siblingVariants : [];
    var alts = findInStockAlternatives(current, products, {
      limit: cfg.limit || 3,
      detailsMap:
        cfg.detailsMap || (typeof window !== "undefined" ? window.YL_PRODUCT_DETAILS : null)
    });
    if (!alts.length && !siblings.length) {
      if (existing) existing.remove();
      return null;
    }
    ensureCss(d);
    var html = renderAlternativesShelfHtml(current, alts, {
      rootAbsImage: cfg.rootAbsImage,
      categoryLabelMap: cfg.categoryLabelMap,
      siblingVariants: siblings
    });
    var actions = d.querySelector(".pdp-actions");
    if (!actions || !actions.parentNode) return null;
    if (existing) existing.remove();
    var anchor = actions.nextElementSibling;
    if (anchor && anchor.classList && anchor.classList.contains("pdp-express")) {
      anchor = anchor.nextSibling;
    } else {
      anchor = actions.nextSibling;
    }
    var wrap = d.createElement("div");
    wrap.innerHTML = html;
    var shelf = wrap.firstElementChild;
    if (!shelf) return null;
    actions.parentNode.insertBefore(shelf, anchor);

    if (siblings.length && typeof cfg.onSelectVariant === "function") {
      shelf.querySelectorAll(".pdp-alt-sibling-btn[data-select-variant]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          cfg.onSelectVariant(btn.getAttribute("data-select-variant") || "");
        });
      });
    }
    return shelf;
  }

  function renderModalAlternatives(target, current, products, opts) {
    if (!target) return [];
    var doc = target.ownerDocument || (typeof document !== "undefined" ? document : null);
    var container = target;
    if (target.id !== "restockAlternatives" && doc) {
      container = target.querySelector("#restockAlternatives");
      if (!container) {
        container = doc.createElement("div");
        container.id = "restockAlternatives";
        container.className = "restock-alternatives";
        container.hidden = true;
        target.insertBefore(container, target.querySelector("#restockDoneBtn") || null);
      }
    }
    var cfg = opts || {};
    var alts = findInStockAlternatives(current, products, {
      limit: cfg.limit || 3,
      detailsMap:
        cfg.detailsMap || (typeof window !== "undefined" ? window.YL_PRODUCT_DETAILS : null)
    });
    if (!alts.length) {
      container.innerHTML = "";
      container.hidden = true;
      return [];
    }
    ensureCss(doc);
    container.innerHTML = renderAlternativesShelfHtml(current, alts, {
      modal: true,
      headingTag: "h3",
      headingId: "restockAltsHeading",
      rootAbsImage: cfg.rootAbsImage,
      categoryLabelMap: cfg.categoryLabelMap
    });
    container.hidden = false;
    return alts;
  }

  var api = {
    isBuyableProduct: isBuyableProduct,
    extractScentNotes: extractScentNotes,
    findInStockAlternatives: findInStockAlternatives,
    formatPriceRange: formatPriceRange,
    renderAlternativesShelfHtml: renderAlternativesShelfHtml,
    mountPdpAlternatives: mountPdpAlternatives,
    renderModalAlternatives: renderModalAlternatives,
    ensureCss: ensureCss
  };

  if (root) root.YL_SCENT_ALTS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

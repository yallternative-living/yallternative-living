/* global module */
/**
 * @fileoverview Product comparison tray and side-by-side comparison modal.
 * Only shop.html, index.html, and product pages host comparison controls, so
 * this lives outside main.js to stay within the core bundle budget
 * (scripts/perf-budget-check.js), matching reviews-engine.js and shop-tools.js.
 *
 * Loaded as a plain deferred <script> BEFORE main.js. Publishes
 * window.YL_PRODUCT_COMPARE (called once by main.js). In Node (the unit tests)
 * main.js imports it with require("./product-compare.js").
 */
(function (root) {
  "use strict";

  var COMPARE_STORAGE_KEY = "yl-compare";
  var COMPARE_MAX = 3;
  var SLUG_OVERRIDES = { "tree-nuts": "Almond Oil / Tree Nuts", sls: "SLS" };

  function slugLabel(slug) {
    var k = String(slug || "")
      .trim()
      .toLowerCase();
    return (
      SLUG_OVERRIDES[k] ||
      k.replace(/(^|-)([a-z])/g, function (_, s, c) {
        return (s ? " " : "") + c.toUpperCase();
      })
    );
  }

  function variantOpts(p) {
    return (p && p.variants && p.variants.options) || [];
  }

  function availOpts(p) {
    return variantOpts(p).filter(function (o) {
      return o && !o.soldOut;
    });
  }

  function isBuyable(p) {
    return !!(
      p &&
      p.id !== "yallternative-gift-card" &&
      !p.comingSoon &&
      p.inStock !== false &&
      p.stock !== 0 &&
      (!variantOpts(p).length || availOpts(p).length)
    );
  }

  function makeProductCompare(shared) {
    var qsa = shared.qsa;
    var attrEsc = shared.attrEsc;
    var rootAbsLink = shared.rootAbsLink;
    var rootAbsImage = shared.rootAbsImage;
    var getProductMap = shared.getProductMap;
    var priceHTML = shared.priceHTML;
    var cardPriceHTML = shared.cardPriceHTML || priceHTML;
    var a11y = shared.a11y;
    var focusElementFallback = shared.focusElementFallback;

    function getCompareIds() {
      try {
        var raw =
          typeof sessionStorage !== "undefined"
            ? sessionStorage.getItem(COMPARE_STORAGE_KEY)
            : null;
        if (!raw) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        var unique = [];
        parsed.forEach(function (id) {
          if (typeof id === "string" && id.trim() && unique.indexOf(id.trim()) === -1) {
            unique.push(id.trim());
          }
        });
        return unique.slice(0, COMPARE_MAX);
      } catch {
        return [];
      }
    }

    function saveCompareIds(ids) {
      var clean = Array.isArray(ids) ? ids.slice(0, COMPARE_MAX) : [];
      try {
        if (typeof sessionStorage !== "undefined") {
          if (clean.length) sessionStorage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(clean));
          else sessionStorage.removeItem(COMPARE_STORAGE_KEY);
        }
      } catch {
        /* sessionStorage unavailable */
      }
      return clean;
    }

    function isInCompare(id) {
      return getCompareIds().indexOf(id) !== -1;
    }

    function toggleCompareId(id) {
      var cleanId = String(id || "").trim();
      if (!cleanId) return { ids: getCompareIds(), added: false, full: false };
      var ids = getCompareIds();
      var idx = ids.indexOf(cleanId);
      if (idx !== -1) {
        ids.splice(idx, 1);
        saveCompareIds(ids);
        return { ids: ids, added: false, full: false };
      }
      if (ids.length >= COMPARE_MAX) {
        return { ids: ids, added: false, full: true };
      }
      ids.push(cleanId);
      saveCompareIds(ids);
      return { ids: ids, added: true, full: false };
    }

    function clearCompareIds() {
      saveCompareIds([]);
    }

    function renderCompareTableHtml(products) {
      var list = (Array.isArray(products) ? products : []).filter(Boolean).slice(0, COMPARE_MAX);
      if (!list.length) return "<p>Select at least 2 products to compare.</p>";

      function row(label, cellFn) {
        return (
          '<tr><th scope="row">' +
          attrEsc(label) +
          "</th>" +
          list
            .map(function (p) {
              return "<td>" + cellFn(p) + "</td>";
            })
            .join("") +
          "</tr>"
        );
      }

      var headerCols = list
        .map(function (p) {
          var href = rootAbsLink("products/" + p.id + ".html");
          return (
            '<th scope="col">' +
            '  <div class="yl-compare-col-head">' +
            '    <a href="' +
            attrEsc(href) +
            '"><img src="' +
            attrEsc(rootAbsImage(p.image || "")) +
            '" alt="' +
            attrEsc(p.name) +
            '" width="80" height="80" loading="lazy"></a>' +
            '    <a class="yl-compare-prod-name" href="' +
            attrEsc(href) +
            '">' +
            attrEsc(p.name) +
            "</a>" +
            '    <button type="button" class="btn btn-outline btn-sm yl-compare-remove-btn" data-compare-remove="' +
            attrEsc(p.id) +
            '" aria-label="Remove ' +
            attrEsc(p.name) +
            ' from comparison">Remove</button>' +
            "  </div>" +
            "</th>"
          );
        })
        .join("");

      function badgeList(arr, wrapCls, itemCls, empty) {
        var items = Array.isArray(arr) ? arr.filter(Boolean) : [];
        if (!items.length) return '<span class="yl-compare-none">' + empty + "</span>";
        return (
          '<div class="' +
          wrapCls +
          '">' +
          items
            .map(function (x) {
              return '<span class="' + itemCls + '">' + attrEsc(slugLabel(x)) + "</span>";
            })
            .join("") +
          "</div>"
        );
      }

      var bodyRows =
        row("Price", function (p) {
          var av = isBuyable(p) ? availOpts(p) : [];
          return (
            '<span class="yl-compare-price" data-compare-price-for="' +
            attrEsc(p.id) +
            '">' +
            (av.length ? cardPriceHTML(p, av[0].label) : priceHTML(p)) +
            "</span>"
          );
        }) +
        row("Size / Variants", function (p) {
          var opts = variantOpts(p);
          if (!opts.length) return "Standard";
          if (!isBuyable(p)) {
            return attrEsc(
              opts
                .map(function (o) {
                  return o.label + (o.soldOut ? " (Sold out)" : "");
                })
                .join(", ")
            );
          }
          var picked = false;
          var vName = (p.variants && p.variants.name) || "Option";
          return (
            '<select class="yl-compare-variant-select" data-compare-variant-for="' +
            attrEsc(p.id) +
            '" aria-label="' +
            attrEsc("Select " + vName + " for " + p.name) +
            '">' +
            opts
              .map(function (o) {
                var sel = !o.soldOut && !picked;
                if (sel) picked = true;
                return (
                  '<option value="' +
                  attrEsc(o.label) +
                  '"' +
                  (o.soldOut ? " disabled" : "") +
                  (sel ? " selected" : "") +
                  ">" +
                  attrEsc(o.label + (o.soldOut ? " (Sold out)" : "")) +
                  "</option>"
                );
              })
              .join("") +
            "</select>"
          );
        }) +
        row("Scent Profile", function (p) {
          if (
            p.scentProfile &&
            p.scentProfile.intensity &&
            p.scentProfile.intensity !== "Unscented"
          ) {
            var notes = [p.scentProfile.top, p.scentProfile.heart, p.scentProfile.base]
              .filter(function (n) {
                return n && n !== "None";
              })
              .join(" · ");
            return (
              "<strong>" +
              attrEsc(p.scent || p.scentProfile.intensity) +
              "</strong>" +
              (notes ? '<div class="yl-compare-notes">' + attrEsc(notes) + "</div>" : "")
            );
          }
          return attrEsc(p.scent || "Unscented / N/A");
        }) +
        row("Allergens & Sensitivities", function (p) {
          return badgeList(
            p.allergens,
            "yl-compare-badges",
            "yl-compare-allergen-badge",
            "None declared"
          );
        }) +
        row("Formula", function (p) {
          return badgeList(p.tags, "yl-compare-pills", "yl-compare-tag-pill", "N/A");
        }) +
        row("Key Botanicals & Ingredients", function (p) {
          if (Array.isArray(p.ingredients) && p.ingredients.length) {
            return attrEsc(p.ingredients.join(", "));
          }
          return "See product page";
        }) +
        row("Rating", function (p) {
          if (p.rating && p.rating.count > 0) {
            return (
              '<span class="stars" aria-hidden="true">★</span> ' +
              Number(p.rating.value).toFixed(1) +
              " (" +
              p.rating.count +
              " " +
              (p.rating.count === 1 ? "review" : "reviews") +
              ")"
            );
          }
          return "—";
        }) +
        row("Action", function (p) {
          var href = rootAbsLink("products/" + p.id + ".html");
          if (isBuyable(p)) {
            var av = availOpts(p);
            var vAttrs = av.length
              ? ' data-item-custom1-name="' +
                attrEsc((p.variants && p.variants.name) || "Option") +
                '" data-item-custom1-options="' +
                av
                  .map(function (o) {
                    var d = Number(o.priceDelta) || 0;
                    return (
                      attrEsc(o.label) + "[" + (d < 0 ? "-" : "+") + Math.abs(d).toFixed(2) + "]"
                    );
                  })
                  .join("|") +
                '" data-item-custom1-value="' +
                attrEsc(av[0].label) +
                '"'
              : "";
            return (
              '<div class="yl-compare-actions">' +
              '<button type="button" class="btn btn-primary btn-sm yl-add-item" data-item-id="' +
              attrEsc(p.id) +
              '" data-item-name="' +
              attrEsc(p.name) +
              '" data-item-price="' +
              (Number(p.price) || 0).toFixed(2) +
              '" data-item-image="' +
              attrEsc(rootAbsImage(p.image || "")) +
              '" data-item-categories="' +
              attrEsc(p.category || "") +
              '"' +
              vAttrs +
              ">Add to Cart</button>" +
              '<a class="btn btn-outline btn-sm" href="' +
              attrEsc(href) +
              '">View</a></div>'
            );
          }
          return '<a class="btn btn-outline btn-sm" href="' + attrEsc(href) + '">View Product</a>';
        });

      return (
        '<div class="yl-compare-table-wrap">' +
        '<table class="yl-compare-table">' +
        '<thead><tr><th scope="col"><span class="sr-only">Feature</span></th>' +
        headerCols +
        "</tr></thead>" +
        "<tbody>" +
        bodyRows +
        "</tbody>" +
        "</table>" +
        "</div>"
      );
    }

    function initProductCompare() {
      if (typeof document === "undefined" || !document.body) return;
      var compareBar = null;
      var compareSummaryEl = null;
      var compareOpenBtnEl = null;
      var compareModal = null;
      var compareModalOpener = null;

      function resolveCompareProducts() {
        var pMap = getProductMap();
        return getCompareIds()
          .map(function (id) {
            return pMap ? pMap.get(id) : null;
          })
          .filter(Boolean);
      }

      function syncCompareButtons() {
        var ids = getCompareIds();
        var pMap = getProductMap();
        qsa(".card-compare-btn").forEach(function (btn) {
          var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
          var active = ids.indexOf(id) !== -1;
          var labelPrefix = active ? "Comparing" : "Compare";
          var prod = pMap && id ? pMap.get(id) : null;
          btn.classList.toggle("is-comparing", active);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
          if (prod && prod.name) {
            btn.setAttribute("aria-label", labelPrefix + " " + prod.name);
          } else {
            var existingLabel = btn.getAttribute("aria-label");
            if (existingLabel) {
              var stripped = existingLabel.replace(/^(?:Comparing|Compare)\s+/i, "");
              btn.setAttribute(
                "aria-label",
                stripped && stripped !== existingLabel ? labelPrefix + " " + stripped : labelPrefix
              );
            }
          }
          var span = btn.querySelector("span");
          if (span) span.textContent = labelPrefix;

        });
      }

      function updateCompareLiveText(text) {
        if (!compareSummaryEl) return;
        if (a11y && a11y.updateLiveRegion) a11y.updateLiveRegion(compareSummaryEl, text);
        else if (compareSummaryEl.textContent !== text) compareSummaryEl.textContent = text;
      }

      function ensureCompareBar() {
        if (compareBar) return compareBar;
        compareBar = document.createElement("div");
        compareBar.className = "yl-compare-bar";
        compareBar.id = "ylCompareBar";
        compareBar.setAttribute("role", "region");
        compareBar.setAttribute("aria-label", "Product comparison tray");
        compareBar.hidden = true;
        compareBar.innerHTML =
          '<span class="yl-compare-bar-summary" role="status" aria-live="polite" aria-atomic="true"></span>' +
          '<div class="yl-compare-bar-actions">' +
          '  <button type="button" class="btn btn-primary btn-sm yl-compare-open-btn"></button>' +
          '  <button type="button" class="btn btn-outline btn-sm yl-compare-clear-btn">Clear</button>' +
          "</div>";
        compareSummaryEl = compareBar.querySelector(".yl-compare-bar-summary");
        compareOpenBtnEl = compareBar.querySelector(".yl-compare-open-btn");
        document.body.appendChild(compareBar);

        compareBar.addEventListener("click", function (e) {
          if (e.target.closest(".yl-compare-open-btn")) {
            openCompareModal();
            return;
          }
          if (e.target.closest(".yl-compare-clear-btn")) {
            var wasInBar = !!(
              document.activeElement && compareBar.contains(document.activeElement)
            );
            clearCompareIds();
            syncCompareUI();
            if (wasInBar) focusElementFallback(".card-compare-btn");
          }
        });
        return compareBar;
      }

      function restoreCompareModalFocus() {
        var opener = compareModalOpener;
        compareModalOpener = null;
        if (a11y && a11y.restoreFocus) {
          a11y.restoreFocus(opener, { fallback: [".yl-compare-open-btn", ".card-compare-btn"] });
        } else {
          focusElementFallback([opener, ".yl-compare-open-btn", ".card-compare-btn"]);
        }
      }

      function closeCompareModal() {
        if (!compareModal) return;
        if (typeof compareModal.close === "function") {
          if (compareModal.open || compareModal.hasAttribute("open")) compareModal.close();
        } else {
          compareModal.removeAttribute("open");
        }
        restoreCompareModalFocus();
      }

      function ensureCompareModal() {
        if (compareModal) return compareModal;
        compareModal = document.createElement("dialog");
        compareModal.className = "yl-compare-modal";
        compareModal.id = "ylCompareModal";
        compareModal.setAttribute("aria-labelledby", "ylCompareModalTitle");
        compareModal.setAttribute("closedby", "any");
        compareModal.innerHTML =
          '<div class="yl-compare-modal-inner">' +
          '  <div class="yl-compare-modal-head">' +
          '    <h2 id="ylCompareModalTitle">Compare Products</h2>' +
          '    <button type="button" class="yl-compare-modal-close yl-compare-close-btn" aria-label="Close comparison">&times;</button>' +
          "  </div>" +
          '  <div class="yl-compare-modal-body" id="ylCompareModalBody"></div>' +
          "</div>";
        document.body.appendChild(compareModal);

        compareModal.addEventListener("close", function () {
          restoreCompareModalFocus();
        });

        compareModal.addEventListener("change", function (e) {
          var sel = e.target && e.target.closest(".yl-compare-variant-select");
          if (!sel) return;
          var pid = sel.getAttribute("data-compare-variant-for");
          var val = sel.value;
          var pMap = getProductMap();
          var p = pMap && pid ? pMap.get(pid) : null;
          if (p) {
            qsa("[data-compare-price-for]", compareModal).forEach(function (el) {
              if (el.getAttribute("data-compare-price-for") === pid)
                el.innerHTML = cardPriceHTML(p, val);
            });
          }
          qsa(".yl-add-item[data-item-id]", compareModal).forEach(function (btn) {
            if (btn.getAttribute("data-item-id") === pid)
              btn.setAttribute("data-item-custom1-value", val);
          });
        });

        compareModal.addEventListener("click", function (e) {
          if (e.target === compareModal || e.target.closest(".yl-compare-close-btn")) {
            closeCompareModal();
            return;
          }
          var removeBtn = e.target.closest("[data-compare-remove]");
          if (removeBtn) {
            var currentRemoveBtns = Array.from(
              compareModal.querySelectorAll("[data-compare-remove]")
            );
            var removedIdx = currentRemoveBtns.indexOf(removeBtn);
            toggleCompareId(removeBtn.getAttribute("data-compare-remove"));
            syncCompareUI();
            var remaining = resolveCompareProducts();
            if (remaining.length < 2) {
              closeCompareModal();
            } else {
              var body = compareModal.querySelector("#ylCompareModalBody");
              if (body) body.innerHTML = renderCompareTableHtml(remaining);
              var nextRemoveBtns = compareModal.querySelectorAll("[data-compare-remove]");
              var nextTarget =
                nextRemoveBtns.length > 0
                  ? nextRemoveBtns[
                      Math.min(removedIdx >= 0 ? removedIdx : 0, nextRemoveBtns.length - 1)
                    ]
                  : null;
              focusElementFallback([
                nextTarget,
                compareModal.querySelector(".yl-compare-close-btn")
              ]);
            }
          }
        });
        return compareModal;
      }

      function openCompareModal() {
        var products = resolveCompareProducts();
        if (products.length < 2) return;
        compareModalOpener =
          document.activeElement &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement
            ? document.activeElement
            : null;
        var modal = ensureCompareModal();
        var body = modal.querySelector("#ylCompareModalBody");
        if (body) body.innerHTML = renderCompareTableHtml(products);
        if (typeof modal.showModal === "function") modal.showModal();
        else modal.setAttribute("open", "");
      }

      function syncCompareUI(full) {
        syncCompareButtons();
        var ids = getCompareIds();
        if (ids.length < 2) {
          if (compareBar) {
            var wasInBar = !!(
              document.activeElement && compareBar.contains(document.activeElement)
            );
            compareBar.hidden = true;
            updateCompareLiveText("");
            if (wasInBar) {
              focusElementFallback(".card-compare-btn");
            }
          }
          return;
        }
        var bar = ensureCompareBar();
        bar.hidden = false;
        if (compareOpenBtnEl) {
          compareOpenBtnEl.textContent = "Compare (" + ids.length + "/" + COMPARE_MAX + ")";
        }
        updateCompareLiveText(
          full ? "3 is the most you can compare. Take one out first." : ids.length + " picked"
        );
      }

      document.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest ? e.target.closest(".card-compare-btn") : null;
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        var id = btn.getAttribute("data-compare-id") || btn.getAttribute("data-id");
        if (!id) return;
        syncCompareUI(toggleCompareId(id).full);
      });

      syncCompareUI();
    }

    return {
      getCompareIds: getCompareIds,
      saveCompareIds: saveCompareIds,
      isInCompare: isInCompare,
      toggleCompareId: toggleCompareId,
      clearCompareIds: clearCompareIds,
      renderCompareTableHtml: renderCompareTableHtml,
      initProductCompare: initProductCompare
    };
  }

  if (root) root.YL_PRODUCT_COMPARE = makeProductCompare;
  if (typeof module !== "undefined" && module.exports) module.exports = makeProductCompare;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);

/* global module, require */
/** @fileoverview Product comparison tray and modal (window.YL_PRODUCT_COMPARE). */
(function (root) {
  "use strict";

  var KEY = "yl-compare",
    MAX = 3,
    isArr = Array.isArray,
    slugLabel = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/(^|-)([a-z])/g, (_, d, c) => (d ? " " : "") + c.toUpperCase()),
    vOpts = (p) => p?.variants?.options || [],
    avOpts = (p) => vOpts(p).filter((o) => o && !o.soldOut),
    canBuy = (p) =>
      !!(
        p &&
        p.id !== "yallternative-gift-card" &&
        !p.comingSoon &&
        p.inStock !== false &&
        p.stock !== 0 &&
        (!vOpts(p).length || avOpts(p).length)
      ),
    getModalExt = () => {
      if (root?.YL_PRODUCT_COMPARE_MODAL) return root.YL_PRODUCT_COMPARE_MODAL;
      try {
        return typeof require == "function" ? require("./product-compare-modal.js") : 0;
      } catch {
        return 0;
      }
    },
    ga = (el, k) => el.getAttribute(k),
    sa = (el, k, v) => (v == null ? el.removeAttribute(k) : el.setAttribute(k, v));

  function makeProductCompare(sh) {
    var {
        qsa,
        attrEsc: esc,
        rootAbsLink,
        rootAbsImage,
        getProductMap,
        priceHTML,
        a11y,
        focusElementFallback: focusFb,
        ensureCss: loadCssFn,
        ensureProductDetailsLoaded: ensureDetails
      } = sh,
      cardPrice = sh.cardPriceHTML || priceHTML,
      none = (t) => '<span class="yl-compare-none">' + t + "</span>",
      unitPrice = (p, lbl) => sh.unitPrice?.(p, lbl) || none("N/A"),
      cid = (b) => ga(b, "data-compare-id") || ga(b, "data-id"),
      stockCap = (p, lbl) => (sh.sizeStockLeft ? sh.sizeStockLeft(p, lbl) : p?.stock),
      tpl = sh.i18nTplAttr || (() => ""),
      tr = sh.i18nTr || ((k, v, fb) => fb),
      ss = (() => {
        try {
          return root?.sessionStorage;
        } catch {
          return null;
        }
      })(),
      hrefOf = (p) => esc(rootAbsLink("products/" + p.id + ".html")),
      imgOf = (p) => esc(rootAbsImage(p.image || ""));

    function getCompareIds() {
      try {
        var a = JSON.parse(ss?.getItem(KEY) || "[]");
        return isArr(a)
          ? [
              ...new Set(a.map((x) => (typeof x == "string" ? x.trim() : "")).filter(Boolean))
            ].slice(0, MAX)
          : [];
      } catch {
        return [];
      }
    }

    function saveCompareIds(ids) {
      var c = isArr(ids) ? ids.slice(0, MAX) : [];
      try {
        c.length ? ss?.setItem(KEY, JSON.stringify(c)) : ss?.removeItem(KEY);
      } catch {
        /* sessionStorage unavailable */
      }
      return c;
    }

    function pruneCompareIds() {
      var ids = getCompareIds(),
        m = getProductMap?.();
      if (!m?.size) return ids;
      var live = ids.filter((id) => m.has(id));
      return live.length !== ids.length ? saveCompareIds(live) : ids;
    }

    var isInCompare = (id) => getCompareIds().includes(id),
      clearCompareIds = () => saveCompareIds([]);

    function toggleCompareId(id) {
      var s = String(id || "").trim(),
        ids = pruneCompareIds(),
        i = ids.indexOf(s),
        added = false,
        full = false;
      if (s) {
        if (i !== -1) ids.splice(i, 1);
        else if (ids.length >= MAX) full = true;
        else ((added = true), ids.push(s));
        if (!full) ids = saveCompareIds(ids);
      }
      return { ids, added, full };
    }

    function renderCompareTableHtml(products, pickedVariants, opts) {
      var list = isArr(products) ? products.filter(Boolean).slice(0, MAX) : [];
      if (!list.length) return "<p>Select at least 2 products to compare.</p>";
      var ext = getModalExt(),
        diffOnly = !!opts?.diffOnly,
        chosenOf = (p) => {
          var av = canBuy(p) ? avOpts(p) : [],
            saved = pickedVariants?.[p.id];
          return (av.some((o) => o.label === saved) ? saved : av[0]?.label) || "";
        };

      var row = (lbl, fn, key) => {
          var cells = list.map((p) => {
              var ch = chosenOf(p);
              return { h: fn(p, ch), ch };
            }),
            same = ext?.isRowSame?.(cells, key);
          return (
            "<tr" +
            (key === "action" ? ' data-compare-row="action"' : "") +
            (same ? ' data-compare-same="1"' + (diffOnly ? " hidden" : "") : "") +
            '><th scope="row">' +
            esc(lbl) +
            "</th>" +
            cells.map((c) => "<td>" + c.h + "</td>").join("") +
            "</tr>"
          );
        },
        cSpan = (k, p, h) =>
          '<span class="yl-compare-' +
          k +
          '" data-compare-' +
          k +
          '-for="' +
          esc(p.id) +
          '">' +
          h +
          "</span>",
        badges = (arr, w, c, empty) => {
          var xs = isArr(arr) ? arr.filter(Boolean) : 0;
          return xs.length
            ? '<div class="yl-compare-' +
                w +
                '">' +
                xs
                  .map((x) => '<span class="yl-compare-' + c + '">' + esc(slugLabel(x)) + "</span>")
                  .join("") +
                "</div>"
            : none(empty);
        };

      return (
        '<div class="yl-compare-table-wrap"><table class="yl-compare-table"><thead><tr><th scope="col"><span class="sr-only">Feature</span></th>' +
        list
          .map((p) => {
            var h = hrefOf(p),
              n = esc(p.name);
            return (
              '<th scope="col"><div class="yl-compare-col-head"><a href="' +
              h +
              '"><img src="' +
              imgOf(p) +
              '" alt="' +
              n +
              '" width="80" height="80" loading="lazy"></a><a class="yl-compare-prod-name" href="' +
              h +
              '">' +
              n +
              '</a><button type="button" class="btn btn-outline btn-sm yl-compare-remove-btn" data-compare-remove="' +
              esc(p.id) +
              '"' +
              tpl("tpl.cmpRm", { product: p.name }, 1) +
              ' aria-label="Remove ' +
              n +
              ' from comparison">Remove</button></div></th>'
            );
          })
          .join("") +
        "</tr></thead><tbody>" +
        row("Price", (p, chosen) =>
          cSpan("price", p, chosen ? cardPrice(p, chosen) : priceHTML(p))
        ) +
        row("Unit Price", (p, chosen) => cSpan("unit-price", p, unitPrice(p, chosen))) +
        row(
          "Size / Variants",
          (p, chosen) => {
            var optsList = vOpts(p),
              vn = p.variants?.name || "Option",
              txt = (o) => esc(o.label + (o.soldOut ? " (Sold out)" : "")),
              so = (o) => tpl("tpl.cmpSold", { option: o.label });
            if (!optsList.length) return "Standard";
            if (!canBuy(p))
              return optsList
                .map((o) => (o.soldOut ? "<span" + so(o) + ">" + txt(o) + "</span>" : txt(o)))
                .join(", ");
            return (
              '<span class="yl-select-wrap yl-select-wrap-block"><select class="yl-compare-variant-select" name="compare-variant-' +
              esc(p.id) +
              '" data-compare-variant-for="' +
              esc(p.id) +
              '"' +
              tpl("tpl.cmpVar", { variant: vn, product: p.name }, 1) +
              ' aria-label="' +
              esc("Select " + vn + " for " + p.name) +
              '">' +
              optsList
                .map((o) => {
                  var sel = !o.soldOut && o.label === chosen;
                  return (
                    '<option value="' +
                    esc(o.label) +
                    '"' +
                    (o.soldOut ? " disabled" + so(o) : sel ? " selected" : "") +
                    ">" +
                    txt(o) +
                    "</option>"
                  );
                })
                .join("") +
              "</select></span>"
            );
          },
          "variants"
        ) +
        row("Scent Profile", (p) => {
          var sp = p.scentProfile || root?.YL_PRODUCT_DETAILS?.[p.id]?.scentProfile;
          return ext?.renderScent
            ? ext.renderScent(p, sp, esc, tr)
            : esc(p.scent || "Unscented / N/A");
        }) +
        row("Allergens & Sensitivities", (p) =>
          ext?.renderAllergens
            ? ext.renderAllergens(p, esc, tr, none, opts?.allergens)
            : badges(p.allergens, "badges", "allergen-badge", "None declared")
        ) +
        row("Formula", (p) => badges(p.tags, "pills", "tag-pill", "N/A")) +
        row("Key Botanicals & Ingredients", (p) =>
          p.ingredients?.length ? esc(p.ingredients.join(", ")) : "See product page"
        ) +
        row("Rating", (p) => {
          var c = p.rating?.count;
          return c > 0
            ? '<span class="stars" data-stars="1" aria-hidden="true">★</span> ' +
                (+p.rating.value).toFixed(1) +
                " <span" +
                tpl(c === 1 ? "tpl.cmpRev1" : "tpl.cmpRevN", { count: c }) +
                ">(" +
                c +
                " review" +
                (c === 1 ? ")" : "s)") +
                "</span>"
            : "—";
        }) +
        row(
          "Action",
          (p, chosen) => {
            var h = hrefOf(p);
            if (!canBuy(p))
              return '<a class="btn btn-outline btn-sm" href="' + h + '">View Product</a>';
            var va = sh.variantAttrs?.(p) || "",
              capQty = stockCap(p, chosen || null),
              sa = capQty > 0 ? ' data-item-max-quantity="' + capQty + '"' : "";
            if (chosen && va) {
              va = va.replace(
                /data-item-custom1-value="[^"]*"/,
                'data-item-custom1-value="' + esc(chosen) + '"'
              );
            }
            return (
              '<div class="yl-compare-actions"><button type="button" class="btn btn-primary btn-sm yl-add-item" data-item-id="' +
              esc(p.id) +
              '" data-item-name="' +
              esc(p.name) +
              '" data-item-price="' +
              (+p.price || 0).toFixed(2) +
              '" data-item-image="' +
              imgOf(p) +
              '" data-item-categories="' +
              esc(p.category || "") +
              '"' +
              va +
              sa +
              '>Add to Cart</button><a class="btn btn-outline btn-sm" href="' +
              h +
              '">View</a></div>'
            );
          },
          "action"
        ) +
        "</tbody></table></div>"
      );
    }

    function initProductCompare() {
      var doc = root?.document;
      if (!doc?.body) return;
      var bar,
        sumEl,
        openEl,
        modal,
        toolbar,
        hintEl,
        bodyEl,
        opener,
        lastFull,
        pickedVariants = Object.create(null);
      var syncScrollHint = () => {
        if (!modal || !bodyEl || !hintEl) return;
        var over = bodyEl.scrollWidth > bodyEl.clientWidth + 4;
        var moreRight = over && bodyEl.scrollLeft + bodyEl.clientWidth < bodyEl.scrollWidth - 4;
        modal.classList.toggle("has-scroll-right", moreRight);
        hintEl.hidden = !over;
        if (over) {
          hintEl.textContent = tr(
            "compare.swipeHint",
            0,
            "Swipe sideways to compare all products ↔"
          );
        }
      };
      var prods = () =>
        pruneCompareIds()
          .map((id) => getProductMap()?.get(id))
          .filter(Boolean);
      var renderTable = (items) => {
        if (!bodyEl) return;
        bodyEl.innerHTML = renderCompareTableHtml(items, pickedVariants, {
          diffOnly: toolbar?.isDiffOnly?.()
        });
        toolbar?.syncDiff?.();
        syncScrollHint();
      };
      var refreshOpen = () => {
        if (!modal?.open) return;
        var cur = prods();
        cur.length >= 2 && renderTable(cur);
      };
      var setLive = (t) =>
        sumEl &&
        (a11y?.updateLiveRegion ? a11y.updateLiveRegion(sumEl, t) : (sumEl.textContent = t));
      var restore = () => {
        var op = opener;
        opener = 0;
        if (modal) modal._ylOpener = 0;
        if (modal?._ylCartHandoff) return void (modal._ylCartHandoff = 0);
        var fb = [".yl-compare-open-btn", ".card-compare-btn"];
        a11y?.restoreFocus ? a11y.restoreFocus(op, { fallback: fb }) : focusFb([op, ...fb]);
      };
      var close = () => {
        if (!modal) return;
        modal.close ? modal.open && modal.close() : sa(modal, "open", null);
        restore();
      };
      var loadCss = (f, id, cb) =>
        loadCssFn ? loadCssFn(rootAbsLink("assets/css/" + f), { id }, cb) : cb?.();
      var ensureCss = (cb) => loadCss("compare.css", "ylCompareStyles", cb);
      var syncUI = (full) => {
        lastFull = !!full;
        var ids = pruneCompareIds(),
          cnt = ids.length,
          m = getProductMap();
        qsa(".card-compare-btn").forEach((b) => {
          var id = cid(b),
            on = ids.includes(id),
            pre = tr(on ? "compare.comparing" : "compare.compare", 0, on ? "Comparing" : "Compare"),
            nm = id && m?.get(id)?.name,
            cur = !nm && ga(b, "aria-label"),
            sp = b.querySelector("span");
          b.classList.toggle("is-comparing", on);
          sa(b, "aria-pressed", on);
          sa(
            b,
            "aria-label",
            nm
              ? tr(on ? "tpl.cmpBtnOn" : "tpl.cmpBtn", { product: nm }, pre + " " + nm)
              : cur
                ? cur.replace(/^\S+/, pre)
                : pre
          );
          sp && (sp.textContent = pre);
        });
        if (!cnt) {
          if (bar) {
            var had = bar.contains(doc.activeElement);
            bar.hidden = true;
            setLive("");
            had && focusFb(".card-compare-btn");
          }
          return;
        }
        if (!bar) {
          bar = Object.assign(doc.createElement("div"), {
            className: "yl-compare-bar",
            id: "ylCompareBar",
            hidden: true,
            innerHTML:
              '<span class="yl-compare-bar-summary" role="status" aria-live="polite" aria-atomic="true"></span><div class="yl-compare-bar-actions"><button type="button" class="btn btn-primary btn-sm yl-compare-open-btn"></button><button type="button" class="btn btn-outline btn-sm yl-compare-clear-btn">Clear</button></div>'
          });
          sa(bar, "role", "region");
          sa(bar, "aria-label", "Product comparison tray");
          sumEl = bar.querySelector(".yl-compare-bar-summary");
          openEl = bar.querySelector(".yl-compare-open-btn");
          doc.body.appendChild(bar);
          bar.addEventListener("click", (e) => {
            if (e.target.closest(".yl-compare-open-btn")) return open();
            if (e.target.closest(".yl-compare-clear-btn")) {
              pickedVariants = Object.create(null);
              clearCompareIds();
              syncUI();
            }
          });
        }
        if (openEl) {
          openEl.disabled = cnt < 2;
          openEl.textContent = tr(
            "tpl.cmpCnt",
            { count: cnt, max: MAX },
            "Compare (" + cnt + "/" + MAX + ")"
          );
        }
        setLive(
          full
            ? tr("compare.full", 0, "3 is the most you can compare. Take one out first.")
            : cnt === 1
              ? tr("compare.pickOneMore", 0, "1 picked — pick 1 more to compare")
              : tr("tpl.cmpPick", { count: cnt }, cnt + " picked")
        );
        bar.hidden = true;
        ensureCss(() => {
          if (pruneCompareIds().length) bar.hidden = false;
        });
      };
      var open = () => {
        if (prods().length < 2) return void syncUI();
        var ae = doc.activeElement;
        opener = ae && ae !== doc.body && ae !== doc.documentElement ? ae : 0;
        var show = () => {
          var latest = prods();
          if (latest.length < 2) return void syncUI();
          if (!modal) {
            modal = Object.assign(doc.createElement("dialog"), {
              className: "yl-compare-modal",
              id: "ylCompareModal",
              innerHTML:
                '<div class="yl-compare-modal-head"><h2 id="ylCompareModalTitle">Compare Products</h2><button type="button" class="yl-compare-modal-close yl-compare-close-btn" aria-label="Close comparison">&times;</button></div><div class="yl-compare-scroll-hint" id="ylCompareScrollHint" hidden></div><div class="yl-compare-modal-body" id="ylCompareModalBody"></div>'
            });
            sa(modal, "aria-labelledby", "ylCompareModalTitle");
            sa(modal, "closedby", "any");
            hintEl = modal.querySelector("#ylCompareScrollHint");
            bodyEl = modal.querySelector("#ylCompareModalBody");
            bodyEl.addEventListener("scroll", syncScrollHint, { passive: true });
            root?.addEventListener?.("resize", () => modal?.open && syncScrollHint(), {
              passive: true
            });
            doc.body.appendChild(modal);
            modal.addEventListener("close", restore);
            modal.addEventListener("change", (e) => {
              var sel = e.target?.closest(".yl-compare-variant-select");
              if (!sel) return;
              var pid = ga(sel, "data-compare-variant-for"),
                val = sel.value,
                p = pid && getProductMap()?.get(pid);
              if (pid) pickedVariants[pid] = val;
              if (p) {
                [
                  ["price", cardPrice],
                  ["unit-price", unitPrice]
                ].forEach(([k, fn]) => {
                  var a = "data-compare-" + k + "-for";
                  qsa("[" + a + "]", modal).forEach(
                    (el) => ga(el, a) === pid && (el.innerHTML = fn(p, val))
                  );
                });
              }
              qsa(".yl-add-item[data-item-id]", modal).forEach((b) => {
                if (ga(b, "data-item-id") !== pid) return;
                sa(b, "data-item-custom1-value", val);
                if (p) {
                  var capQty = stockCap(p, val);
                  sa(b, "data-item-max-quantity", capQty > 0 ? capQty : null);
                }
              });
              toolbar?.syncDiff?.();
            });
            modal.addEventListener("click", (e) => {
              if (e.target === modal || e.target.closest(".yl-compare-close-btn")) return close();
              var rm = e.target.closest("[data-compare-remove]");
              if (!rm) return;
              var idx = [...qsa("[data-compare-remove]", modal)].indexOf(rm),
                rmId = ga(rm, "data-compare-remove");
              if (rmId) delete pickedVariants[rmId];
              toggleCompareId(rmId);
              syncUI();
              var rem = prods();
              if (rem.length < 2) return close();
              renderTable(rem);
              var bs = qsa("[data-compare-remove]", modal);
              focusFb([
                bs[idx] || bs[bs.length - 1] || 0,
                modal.querySelector(".yl-compare-close-btn")
              ]);
            });
          }
          if (!toolbar) {
            toolbar = getModalExt()?.mountToolbar?.(modal, {
              tr,
              esc,
              qsa,
              loadCss,
              onRefresh: refreshOpen
            });
          }
          modal._ylOpener = opener;
          modal._ylCartHandoff = 0;
          renderTable(latest);
          modal.showModal ? modal.showModal() : sa(modal, "open", "");
          root?.requestAnimationFrame
            ? root.requestAnimationFrame(syncScrollHint)
            : syncScrollHint();
        };
        var go = () => ensureCss(() => loadCss("compare-modal.css", "ylCompareModalStyles", show));
        var waits = [];
        if (ensureDetails && !root?.YL_PRODUCT_DETAILS) waits.push(ensureDetails());
        if (ensureDetails && !getModalExt() && root?.YL_UTILS?.loadModule) {
          waits.push(
            root.YL_UTILS.loadModule("product-compare-modal", "YL_PRODUCT_COMPARE_MODAL", {
              v: "2.0"
            })
          );
        }
        waits.length ? (ensureCss(), Promise.allSettled(waits).then(go, go)) : go();
      };

      doc.addEventListener("click", (e) => {
        var b = e.target?.closest?.(".card-compare-btn");
        if (!b) return;
        e.preventDefault();
        e.stopPropagation();
        var id = cid(b);
        if (id) syncUI(toggleCompareId(id).full);
      });
      sh.onLang?.(() => {
        syncUI(lastFull);
        refreshOpen();
      });
      syncUI();
    }

    return {
      getCompareIds,
      saveCompareIds,
      isInCompare,
      toggleCompareId,
      clearCompareIds,
      renderCompareTableHtml,
      initProductCompare
    };
  }

  if (root) root.YL_PRODUCT_COMPARE = makeProductCompare;
  if (typeof module != "undefined") module.exports = makeProductCompare;
})(globalThis.window || globalThis);

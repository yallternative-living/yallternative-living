/* global module */
/** @fileoverview Product comparison tray and modal (window.YL_PRODUCT_COMPARE). */
(function (root) {
  "use strict";

  var KEY = "yl-compare",
    MAX = 3,
    OV = { "tree-nuts": "Almond Oil / Tree Nuts", sls: "SLS" },
    isArr = Array.isArray,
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
      );

  function makeProductCompare(sh) {
    var {
        qsa,
        attrEsc: esc,
        rootAbsLink,
        rootAbsImage,
        getProductMap,
        priceHTML,
        a11y,
        focusElementFallback: focusFb
      } = sh,
      cardPrice = sh.cardPriceHTML || priceHTML,
      tr = sh.i18nTr || ((k, v, fb) => fb),
      ct = (k, fb) => tr(k.includes(".") ? k : "compare." + (fb ? k : k.toLowerCase()), 0, fb || k),
      ce = (k, fb) => esc(ct(k, fb)),
      ga = (e, a) => e.getAttribute(a),
      sa = (e, a, v) => e.setAttribute(a, v),
      pm = (id) => id && getProductMap()?.get(id),
      hrefOf = (p) => esc(rootAbsLink("products/" + p.id + ".html")),
      imgOf = (p) => esc(rootAbsImage(p.image || ""));

    function getCompareIds() {
      try {
        var a = JSON.parse(sessionStorage.getItem(KEY));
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
        c.length ? sessionStorage.setItem(KEY, JSON.stringify(c)) : sessionStorage.removeItem(KEY);
      } catch {
        /* sessionStorage unavailable */
      }
      return c;
    }

    var isInCompare = (id) => getCompareIds().includes(id),
      clearCompareIds = () => saveCompareIds([]);

    function toggleCompareId(id) {
      var s = String(id || "").trim(),
        ids = getCompareIds(),
        i = ids.indexOf(s);
      if (!s || (i < 0 && ids.length >= MAX)) return { ids, added: false, full: !!s };
      i < 0 ? ids.push(s) : ids.splice(i, 1);
      return { ids: saveCompareIds(ids), added: i < 0, full: false };
    }

    function renderCompareTableHtml(products) {
      var list = (isArr(products) ? products : []).filter(Boolean).slice(0, MAX);
      if (!list.length)
        return "<p>" + ce("empty", "Select at least 2 products to compare.") + "</p>";

      var row = (k, fb, fn) =>
          '<tr><th scope="row">' +
          ce(k, fn ? fb : 0) +
          "</th>" +
          list.map((p) => "<td>" + (fn || fb)(p) + "</td>").join("") +
          "</tr>",
        badges = (arr, tag, k, fb) => {
          var xs = isArr(arr) ? arr.filter(Boolean) : [];
          return xs.length
            ? '<div class="yl-compare-' +
                (tag ? "pills" : "badges") +
                '">' +
                xs
                  .map((x) => {
                    var s = String(x).trim().toLowerCase(),
                      cc = s.replace(/(^|-)\w/g, (m) => (m[1] ? " " + m[1] : m).toUpperCase());
                    return (
                      '<span class="yl-compare-' +
                      (tag ? "tag-pill" : "allergen-badge") +
                      '">' +
                      esc(ct((tag ? "tag" : "allergen") + cc.replace(/\W+/g, ""), OV[s] || cc)) +
                      "</span>"
                    );
                  })
                  .join("") +
                "</div>"
            : '<span class="yl-compare-none">' + ce(k, fb) + "</span>";
        };

      return (
        '<div class="yl-compare-table-wrap"><table class="yl-compare-table"><thead><tr><th scope="col"><span class="sr-only">' +
        ce("Feature") +
        "</span></th>" +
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
              '" aria-label="' +
              esc(tr("tpl.cmpRm", { product: p.name }, "Remove " + p.name + " from comparison")) +
              '">' +
              ce("Remove") +
              "</button></div></th>"
            );
          })
          .join("") +
        "</tr></thead><tbody>" +
        row("Price", (p) => {
          var av = canBuy(p) && avOpts(p)[0];
          return (
            '<span class="yl-compare-price" data-compare-price-for="' +
            esc(p.id) +
            '">' +
            (av ? cardPrice(p, av.label) : priceHTML(p)) +
            "</span>"
          );
        }) +
        row("sizes", "Size / Variants", (p) => {
          var opts = vOpts(p),
            first = avOpts(p)[0],
            vn = p.variants?.name || ct("Option"),
            txt = (o) =>
              esc(
                o.soldOut
                  ? tr("tpl.cmpSold", { option: o.label }, o.label + " (Sold out)")
                  : o.label
              );
          if (!opts.length) return ce("Standard");
          if (!canBuy(p)) return opts.map(txt).join(", ");
          return (
            '<select class="yl-compare-variant-select" data-compare-variant-for="' +
            esc(p.id) +
            '" aria-label="' +
            esc(
              tr("tpl.cmpVar", { variant: vn, product: p.name }, "Select " + vn + " for " + p.name)
            ) +
            '">' +
            opts
              .map(
                (o) =>
                  '<option value="' +
                  esc(o.label) +
                  '"' +
                  (o.soldOut ? " disabled" : o === first ? " selected" : "") +
                  ">" +
                  txt(o) +
                  "</option>"
              )
              .join("") +
            "</select>"
          );
        }) +
        row("scentProfile", "Scent Profile", (p) => {
          var sp = p.scentProfile;
          if (!sp?.intensity || sp.intensity === "Unscented")
            return esc(p.scent || ct("unscentedNa", "Unscented / N/A"));
          var notes = [sp.top, sp.heart, sp.base].filter((n) => n && n !== "None").join(" · ");
          return (
            "<strong>" +
            esc(p.scent || sp.intensity) +
            "</strong>" +
            (notes ? '<div class="yl-compare-notes">' + esc(notes) + "</div>" : "")
          );
        }) +
        row("allergens", "Allergens & Sensitivities", (p) =>
          badges(p.allergens, 0, "noneDeclared", "None declared")
        ) +
        row("Formula", (p) => badges(p.tags, 1, "na", "N/A")) +
        row("ingredients", "Key Botanicals & Ingredients", (p) =>
          isArr(p.ingredients) && p.ingredients.length
            ? esc(p.ingredients.join(", "))
            : ce("seePage", "See product page")
        ) +
        row("Rating", (p) => {
          var c = p.rating?.count;
          return c > 0
            ? '<span class="stars" aria-hidden="true">★</span> ' +
                (+p.rating.value).toFixed(1) +
                " <span>" +
                esc(
                  tr(
                    c === 1 ? "tpl.cmpRev1" : "tpl.cmpRevN",
                    { count: c },
                    "(" + c + (c === 1 ? " review)" : " reviews)")
                  )
                ) +
                "</span>"
            : "—";
        }) +
        row("Action", (p) => {
          var h = hrefOf(p),
            v = (k, fb) =>
              '<a class="btn btn-outline btn-sm" href="' + h + '">' + ce(k, fb) + "</a>";
          return !canBuy(p)
            ? v("view", "View Product")
            : '<div class="yl-compare-actions"><button type="button" class="btn btn-primary btn-sm yl-add-item" data-item-id="' +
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
                (sh.variantAttrs?.(p) || "") +
                ">" +
                ce("shop.addToCart", "Add to Cart") +
                "</button>" +
                v("shop.view", "View") +
                "</div>";
        }) +
        "</tbody></table></div>"
      );
    }

    function initProductCompare() {
      var doc = typeof document < "u" && document;
      if (!doc?.body) return;
      var bar,
        sumEl,
        openEl,
        modal,
        bodyEl,
        opener,
        lastFull,
        picked = {},
        qs = (s, c) => (c || doc).querySelector(s),
        cl = (e, s) => e.target?.closest?.(s),
        on = (el, ev, fn) => el.addEventListener(ev, fn),
        mk = (t, c, id, h) =>
          doc.body.appendChild(
            Object.assign(doc.createElement(t), { className: c, id, innerHTML: h })
          ),
        isOpen = () => !!(modal?.open || modal?.hasAttribute("open")),
        prods = () => getCompareIds().map(pm).filter(Boolean),
        setLive = (t) =>
          sumEl &&
          (a11y?.updateLiveRegion
            ? a11y.updateLiveRegion(sumEl, t)
            : sumEl.textContent !== t && (sumEl.textContent = t)),
        restore = () => {
          var op = opener;
          opener = 0;
          if (modal) {
            modal._ylOpener = 0;
            if (modal._ylCartHandoff) return (modal._ylCartHandoff = false);
          }
          var fb = [".yl-compare-open-btn", ".card-compare-btn"];
          a11y?.restoreFocus ? a11y.restoreFocus(op, { fallback: fb }) : focusFb([op, ...fb]);
        },
        close = () => {
          if (!modal) return;
          modal.close ? isOpen() && modal.close() : modal.removeAttribute("open");
          restore();
        },
        applyVariant = (pid, val) => {
          var p = pm(pid),
            pe = p && qs('[data-compare-price-for="' + pid + '"]', modal),
            ab = qs('.yl-add-item[data-item-id="' + pid + '"]', modal);
          pe && (pe.innerHTML = cardPrice(p, val));
          ab && sa(ab, "data-item-custom1-value", val);
        },
        renderModal = (ps) => {
          qs("h2", modal).textContent = ct("title", "Compare Products");
          sa(qs(".yl-compare-close-btn", modal), "aria-label", ct("close", "Close comparison"));
          bodyEl.innerHTML = renderCompareTableHtml(ps);
          qsa(".yl-compare-variant-select", modal).forEach((s) => {
            var id = ga(s, "data-compare-variant-for"),
              v = picked[id];
            if (v && (s.value = v) === v) applyVariant(id, v);
          });
        },
        syncUI = (full) => {
          lastFull = !!full;
          var ids = getCompareIds(),
            cnt = ids.length;
          qsa(".card-compare-btn").forEach((b) => {
            var id = ga(b, "data-compare-id") || ga(b, "data-id"),
              sel = ids.includes(id),
              pre = sel ? ct("compare.comparing", "Comparing") : ct("compare.compare", "Compare"),
              nm = pm(id)?.name,
              sp = qs("span", b);
            b.classList.toggle("is-comparing", sel);
            sa(b, "aria-pressed", "" + sel);
            sa(
              b,
              "aria-label",
              nm
                ? tr(sel ? "tpl.cmpBtnOn" : "tpl.cmpBtn", { product: nm }, pre + " " + nm)
                : (ga(b, "aria-label") || pre).replace(/^\S+/, pre)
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
            bar = mk(
              "div",
              "yl-compare-bar",
              "ylCompareBar",
              '<span class="yl-compare-bar-summary" role="status" aria-live="polite" aria-atomic="true"></span><div class="yl-compare-bar-actions"><button type="button" class="btn btn-primary btn-sm yl-compare-open-btn"></button><button type="button" class="btn btn-outline btn-sm yl-compare-clear-btn"></button></div>'
            );
            sa(bar, "role", "region");
            sumEl = qs(".yl-compare-bar-summary", bar);
            openEl = qs(".yl-compare-open-btn", bar);
            on(bar, "click", (e) => {
              cl(e, ".yl-compare-open-btn")
                ? open()
                : cl(e, ".yl-compare-clear-btn") && ((picked = {}), clearCompareIds(), syncUI());
            });
          }
          bar.hidden = false;
          sa(bar, "aria-label", ct("tray", "Product comparison tray"));
          qs(".yl-compare-clear-btn", bar).textContent = ct("Clear");
          openEl.disabled = cnt < 2;
          openEl.textContent = tr(
            "tpl.cmpCnt",
            { count: cnt, max: MAX },
            "Compare (" + cnt + "/" + MAX + ")"
          );
          setLive(
            full
              ? ct("compare.full", "3 is the most you can compare. Take one out first.")
              : cnt === 1
                ? ct("pickOneMore", "1 picked — choose 1 more to compare")
                : tr("tpl.cmpPick", { count: cnt }, cnt + " picked")
          );
        },
        open = () => {
          var ps = prods();
          if (ps.length < 2) return;
          var ae = doc.activeElement;
          opener = ae && ae !== doc.body && ae !== doc.documentElement ? ae : 0;
          if (!modal) {
            modal = mk(
              "dialog",
              "yl-compare-modal",
              "ylCompareModal",
              '<div class="yl-compare-modal-inner"><div class="yl-compare-modal-head"><h2 id="ylCompareModalTitle"></h2><button type="button" class="yl-compare-modal-close yl-compare-close-btn">&times;</button></div><div class="yl-compare-modal-body"></div></div>'
            );
            sa(modal, "aria-labelledby", "ylCompareModalTitle");
            sa(modal, "closedby", "any");
            bodyEl = qs(".yl-compare-modal-body", modal);
            on(modal, "close", restore);
            on(modal, "change", (e) => {
              var sel = cl(e, ".yl-compare-variant-select"),
                id = sel && ga(sel, "data-compare-variant-for");
              id && ((picked[id] = sel.value), applyVariant(id, sel.value));
            });
            on(modal, "click", (e) => {
              if (e.target === modal || cl(e, ".yl-compare-close-btn")) return close();
              var rm = cl(e, "[data-compare-remove]");
              if (!rm) return;
              var idx = [...qsa("[data-compare-remove]", modal)].indexOf(rm),
                id = ga(rm, "data-compare-remove");
              delete picked[id];
              toggleCompareId(id);
              syncUI();
              var rem = prods();
              if (rem.length < 2) return close();
              renderModal(rem);
              var bs = qsa("[data-compare-remove]", modal);
              focusFb([bs[Math.min(idx, bs.length - 1)], qs(".yl-compare-close-btn", modal)]);
            });
          }
          modal._ylOpener = opener;
          modal._ylCartHandoff = false;
          renderModal(ps);
          modal.showModal ? modal.showModal() : sa(modal, "open", "");
        };

      on(doc, "click", (e) => {
        var b = cl(e, ".card-compare-btn");
        if (!b) return;
        e.preventDefault();
        e.stopPropagation();
        var id = ga(b, "data-compare-id") || ga(b, "data-id");
        id && syncUI(toggleCompareId(id).full);
      });
      sh.onLang?.(() => (syncUI(lastFull), isOpen() && prods().length > 1 && renderModal(prods())));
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
  if (typeof module < "u" && module.exports) module.exports = makeProductCompare;
})(typeof window < "u" ? window : globalThis);

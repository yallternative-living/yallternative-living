/* global module */
/** @fileoverview Product comparison tray and modal (window.YL_PRODUCT_COMPARE). */
(function (root) {
  "use strict";

  var KEY = "yl-compare",
    MAX = 3,
    OVERRIDES = { "tree-nuts": "Almond Oil / Tree Nuts", sls: "Sodium Lauryl Sulfate (SLS)" },
    ALLERGEN_KEYS = {
      "tree-nuts": "compare.allergenTreeNuts",
      beeswax: "compare.allergenBeeswax",
      "baking-soda": "compare.allergenBakingSoda",
      "essential-oils": "compare.allergenEssentialOils",
      lanolin: "compare.allergenLanolin",
      soy: "compare.allergenSoy",
      fragrance: "compare.allergenFragrance",
      sls: "compare.allergenSls"
    },
    isArr = Array.isArray,
    slugLabel = (s) => {
      var k = String(s || "")
        .trim()
        .toLowerCase();
      return (
        OVERRIDES[k] || k.replace(/(^|-)([a-z])/g, (_, d, c) => (d ? " " : "") + c.toUpperCase())
      );
    },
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
      tpl = sh.i18nTplAttr || (() => ""),
      tr = sh.i18nTr || ((k, v, fb) => fb),
      ss = () => (typeof sessionStorage != "undefined" ? sessionStorage : 0),
      hrefOf = (p) => esc(rootAbsLink("products/" + p.id + ".html")),
      imgOf = (p) => esc(rootAbsImage(p.image || ""));

    function getCompareIds() {
      try {
        var a = JSON.parse(ss()?.getItem(KEY) || "[]");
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
        c.length ? ss()?.setItem(KEY, JSON.stringify(c)) : ss()?.removeItem(KEY);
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
      if (!s) return { ids, added: false, full: false };
      if (i !== -1)
        return (ids.splice(i, 1), { ids: saveCompareIds(ids), added: false, full: false });
      return ids.length >= MAX
        ? { ids, added: false, full: true }
        : { ids: saveCompareIds(ids.concat(s)), added: true, full: false };
    }

    function renderCompareTableHtml(products, pickedVariants) {
      var list = (isArr(products) ? products : []).filter(Boolean).slice(0, MAX);
      if (!list.length) return "<p>Select at least 2 products to compare.</p>";
      var chosenOf = (p) => {
        var av = canBuy(p) ? avOpts(p) : [];
        var saved = pickedVariants && pickedVariants[p.id];
        if (saved && av.some((o) => o.label === saved)) return saved;
        return av.length ? av[0].label : "";
      };

      var row = (lbl, fn) =>
          '<tr><th scope="row">' +
          esc(lbl) +
          "</th>" +
          list.map((p) => "<td>" + fn(p) + "</td>").join("") +
          "</tr>",
        badges = (arr, w, c, empty, keyMap) => {
          var xs = isArr(arr) ? arr.filter(Boolean) : [];
          return xs.length
            ? '<div class="yl-compare-' +
                w +
                '">' +
                xs
                  .map((x) => {
                    var k =
                      keyMap &&
                      keyMap[
                        String(x || "")
                          .trim()
                          .toLowerCase()
                      ];
                    var lbl = slugLabel(x);
                    return (
                      '<span class="yl-compare-' +
                      c +
                      '"' +
                      (k ? ' data-i18n="' + k + '"' : "") +
                      ">" +
                      esc(k ? tr(k, null, lbl) : lbl) +
                      "</span>"
                    );
                  })
                  .join("") +
                "</div>"
            : '<span class="yl-compare-none">' + empty + "</span>";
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
        row("Price", (p) => {
          var chosen = chosenOf(p);
          return (
            '<span class="yl-compare-price" data-compare-price-for="' +
            esc(p.id) +
            '">' +
            (chosen ? cardPrice(p, chosen) : priceHTML(p)) +
            "</span>"
          );
        }) +
        row("Size / Variants", (p) => {
          var opts = vOpts(p),
            chosen = chosenOf(p),
            vn = p.variants?.name || "Option",
            txt = (o) => esc(o.label + (o.soldOut ? " (Sold out)" : "")),
            so = (o) => tpl("tpl.cmpSold", { option: o.label });
          if (!opts.length) return "Standard";
          if (!canBuy(p))
            return opts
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
            opts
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
        }) +
        row("Scent Profile", (p) => {
          var sp = p.scentProfile;
          if (!sp?.intensity || sp.intensity === "Unscented")
            return esc(p.scent || "Unscented / N/A");
          var notes = [sp.top, sp.heart, sp.base].filter((n) => n && n !== "None").join(" · ");
          return (
            "<strong>" +
            esc(p.scent || sp.intensity) +
            "</strong>" +
            (notes ? '<div class="yl-compare-notes">' + esc(notes) + "</div>" : "")
          );
        }) +
        row("Allergens & Sensitivities", (p) =>
          badges(p.allergens, "badges", "allergen-badge", "None declared", ALLERGEN_KEYS)
        ) +
        row("Formula", (p) => badges(p.tags, "pills", "tag-pill", "N/A")) +
        row("Key Botanicals & Ingredients", (p) =>
          isArr(p.ingredients) && p.ingredients.length
            ? esc(p.ingredients.join(", "))
            : "See product page"
        ) +
        row("Rating", (p) => {
          var c = p.rating?.count;
          return c > 0
            ? '<span class="stars" data-stars="1" aria-hidden="true">★</span> ' +
                Number(p.rating.value).toFixed(1) +
                " <span" +
                tpl(c === 1 ? "tpl.cmpRev1" : "tpl.cmpRevN", { count: c }) +
                ">(" +
                c +
                (c === 1 ? " review)" : " reviews)") +
                "</span>"
            : "—";
        }) +
        row("Action", (p) => {
          var h = hrefOf(p);
          if (!canBuy(p))
            return '<a class="btn btn-outline btn-sm" href="' + h + '">View Product</a>';
          var chosen = chosenOf(p),
            va = sh.variantAttrs?.(p) || "";
          if (chosen && va && va.includes("data-item-custom1-value=")) {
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
            '>Add to Cart</button><a class="btn btn-outline btn-sm" href="' +
            h +
            '">View</a></div>'
          );
        }) +
        "</tbody></table></div>"
      );
    }

    function initProductCompare() {
      var doc = typeof document != "undefined" && document;
      if (!doc?.body) return;
      var bar,
        sumEl,
        openEl,
        modal,
        bodyEl,
        opener,
        lastFull,
        pickedVariants = Object.create(null);
      var prods = () => {
        var m = getProductMap();
        return getCompareIds()
          .map((id) => m?.get(id))
          .filter(Boolean);
      };
      var setLive = (t) =>
        sumEl &&
        (a11y?.updateLiveRegion
          ? a11y.updateLiveRegion(sumEl, t)
          : sumEl.textContent !== t && (sumEl.textContent = t));
      var restore = () => {
        var op = opener;
        opener = 0;
        if (modal) modal._ylOpener = 0;
        if (modal?._ylCartHandoff) {
          modal._ylCartHandoff = false;
          return;
        }
        var fb = [".yl-compare-open-btn", ".card-compare-btn"];
        a11y?.restoreFocus ? a11y.restoreFocus(op, { fallback: fb }) : focusFb([op, ...fb]);
      };
      var close = () => {
        if (!modal) return;
        modal.close
          ? (modal.open || modal.hasAttribute("open")) && modal.close()
          : modal.removeAttribute("open");
        restore();
      };
      var cssSt = 0,
        cssCbs = [];
      var ensureCss = (cb) => {
        var head = doc.head || doc.getElementsByTagName?.("head")?.[0],
          el = doc.getElementById?.("ylCompareStyles");
        if (!head) return cb?.();
        if (el && (cssSt === 2 || el.sheet || el.dataset?.ylLoaded)) return ((cssSt = 2), cb?.());
        cb && cssCbs.push(cb);
        if (cssSt === 1 && el) return;
        cssSt = 1;
        var isNew = !el;
        if (isNew) {
          el = Object.assign(doc.createElement("link"), {
            id: "ylCompareStyles",
            rel: "stylesheet",
            href: rootAbsLink ? rootAbsLink("assets/css/compare.css") : "/assets/css/compare.css"
          });
        }
        var done = (ok) => {
          cssSt = ok ? 2 : 0;
          ok ? el.dataset && (el.dataset.ylLoaded = "1") : el.parentNode?.removeChild(el);
          cssCbs.splice(0).forEach((f) => f());
        };
        el.onload = () => done(1);
        el.onerror = () => done(0);
        if (isNew) head.appendChild(el);
      };
      var syncUI = (full) => {
        lastFull = !!full;
        var ids = getCompareIds(),
          cnt = ids.length,
          m = getProductMap();
        qsa(".card-compare-btn").forEach((b) => {
          var id = b.getAttribute("data-compare-id") || b.getAttribute("data-id"),
            on = ids.includes(id),
            pre = tr(on ? "compare.comparing" : "compare.compare", 0, on ? "Comparing" : "Compare"),
            nm = id && m?.get(id)?.name,
            cur = !nm && b.getAttribute("aria-label"),
            sp = b.querySelector("span");
          b.classList.toggle("is-comparing", on);
          b.setAttribute("aria-pressed", String(on));
          b.setAttribute(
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
          bar.setAttribute("role", "region");
          bar.setAttribute("aria-label", "Product comparison tray");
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
        if (cssSt === 2) {
          bar.hidden = false;
        } else {
          bar.hidden = true;
          ensureCss(() => {
            if (bar && getCompareIds().length > 0) bar.hidden = false;
          });
        }
      };
      var open = () => {
        var ps = prods();
        if (ps.length < 2) return;
        var ae = doc.activeElement;
        opener = ae && ae !== doc.body && ae !== doc.documentElement ? ae : 0;
        var show = () => {
          var latest = prods();
          if (latest.length < 2) return;
          if (!modal) {
            modal = Object.assign(doc.createElement("dialog"), {
              className: "yl-compare-modal",
              id: "ylCompareModal",
              innerHTML:
                '<div class="yl-compare-modal-head"><h2 id="ylCompareModalTitle">Compare Products</h2><button type="button" class="yl-compare-modal-close yl-compare-close-btn" aria-label="Close comparison">&times;</button></div><div class="yl-compare-modal-body" id="ylCompareModalBody"></div>'
            });
            modal.setAttribute("aria-labelledby", "ylCompareModalTitle");
            modal.setAttribute("closedby", "any");
            bodyEl = modal.querySelector("#ylCompareModalBody");
            doc.body.appendChild(modal);
            modal.addEventListener("close", restore);
            modal.addEventListener("change", (e) => {
              var sel = e.target?.closest(".yl-compare-variant-select");
              if (!sel) return;
              var pid = sel.getAttribute("data-compare-variant-for"),
                val = sel.value,
                p = pid && getProductMap()?.get(pid);
              if (pid) pickedVariants[pid] = val;
              if (p)
                qsa("[data-compare-price-for]", modal).forEach(
                  (el) =>
                    el.getAttribute("data-compare-price-for") === pid &&
                    (el.innerHTML = cardPrice(p, val))
                );
              qsa(".yl-add-item[data-item-id]", modal).forEach(
                (b) =>
                  b.getAttribute("data-item-id") === pid &&
                  b.setAttribute("data-item-custom1-value", val)
              );
            });
            modal.addEventListener("click", (e) => {
              if (e.target === modal || e.target.closest(".yl-compare-close-btn")) return close();
              var rm = e.target.closest("[data-compare-remove]");
              if (!rm) return;
              var idx = [...qsa("[data-compare-remove]", modal)].indexOf(rm);
              var rmId = rm.getAttribute("data-compare-remove");
              if (rmId) delete pickedVariants[rmId];
              toggleCompareId(rmId);
              syncUI();
              var rem = prods();
              if (rem.length < 2) return close();
              bodyEl.innerHTML = renderCompareTableHtml(rem, pickedVariants);
              var bs = qsa("[data-compare-remove]", modal);
              focusFb([
                bs.length ? bs[Math.min(idx < 0 ? 0 : idx, bs.length - 1)] : 0,
                modal.querySelector(".yl-compare-close-btn")
              ]);
            });
          }
          modal._ylOpener = opener;
          modal._ylCartHandoff = false;
          bodyEl.innerHTML = renderCompareTableHtml(latest, pickedVariants);
          modal.showModal ? modal.showModal() : modal.setAttribute("open", "");
        };
        if (cssSt === 2) show();
        else ensureCss(show);
      };

      doc.addEventListener("click", (e) => {
        var b = e.target?.closest?.(".card-compare-btn");
        if (!b) return;
        e.preventDefault();
        e.stopPropagation();
        var id = b.getAttribute("data-compare-id") || b.getAttribute("data-id");
        if (id) syncUI(toggleCompareId(id).full);
      });
      sh.onLang?.(() => syncUI(lastFull));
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
  if (typeof module != "undefined" && module.exports) module.exports = makeProductCompare;
})(typeof window != "undefined" ? window : globalThis);

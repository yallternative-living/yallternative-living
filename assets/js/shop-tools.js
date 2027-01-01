/* global module, require */
/** @fileoverview Shop-only tools: custom box builder (quiz is lazy-loaded in apothecary-quiz.js). */
((root) => {
  "use strict";

  var isArr = Array.isArray,
    byId = (id) => document.getElementById(id),
    qs = (el, sel) => el.querySelector(sel),
    qsa = (el, sel) => el.querySelectorAll(sel),
    CHECK_SVG =
      '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    cardUtils = () =>
      (typeof root?.YL_CARD_UTILS?.optionDelta == "function" && root.YL_CARD_UTILS) ||
      (typeof root?.YL_UTILS?.optionDelta == "function" && root.YL_UTILS) ||
      (typeof require == "function" ? require("./product-card-utils.js") : {}),
    prodImg = (p) => cardUtils().prodImg(p),
    discPrice = (sum, pct) => cardUtils().discPrice(sum, pct),
    optionDelta = (p, label) => cardUtils().optionDelta(p, label);

  var shopTools = (deps) => {
    var {
      attrEsc,
      cssAttrEsc,
      i18nTplAttr,
      i18nTr,
      onLang,
      formatMoney,
      pictureHTML,
      onStockChange
    } = deps;
    var tpl = i18nTplAttr || (() => ""),
      tr = i18nTr || ((k, v, fb) => fb);
    var initCustomBox = () => {
      var section = byId("custom-box-section");
      var card = byId("customBoxCard");
      if (!section || !card) return;

      var site = window.YL_CONTENT?.site || {},
        data = window.YL_PRODUCTS || {},
        cfg = data.shop?.customBox;
      if (site.enableCustomBoxBuilder === false || !cfg) {
        section.hidden = true;
        return;
      }

      var minItems = cfg.minItems || 3;
      var maxItems = cfg.maxItems || 5;
      var pct = cfg.discountPercent || 0;
      var eligibleCats = cfg.eligibleCategories || [];
      /* A product sold in scents, blends or sizes goes in a box with one of
         them picked (2026-12 rendered audit: the box used to take Shimmer Oil
         with no scent, so fulfilment had to guess). Every catalog option is
         eligible; its priceDelta is folded into the box subtotal before the
         box discount, matching cart.js and workers/checkout.js. */
      var allProds = data.products || [],
        BOX_HASH = "#custom-box-section",
        boxOptions = (p) =>
          (p?.variants?.options || []).filter((o) => o?.label && typeof o.label == "string"),
        boxOpenOptions = (p) => boxOptions(p).filter((o) => !o.soldOut),
        hasVariants = (p) => !!(isArr(p?.variants?.options) && p.variants.options.length),
        eligibleNow = () =>
          allProds.filter(
            (p) =>
              !p.comingSoon &&
              p.inStock !== false &&
              p.stock !== 0 &&
              p.id !== "yallternative-gift-card" &&
              (!hasVariants(p) || boxOpenOptions(p).length) &&
              (!eligibleCats.length || eligibleCats.includes(p.category))
          ),
        eligible = eligibleNow();
      if (eligible.length < minItems) {
        section.hidden = true;
        return;
      }
      section.hidden = false;

      var chosen = [];
      // productId -> the option label picked for it (scent, blend or size).
      var choices = {};
      var editingKey = null;
      var editNotice = "";
      var EDIT_BOX_KEY = "yl-edit-box-key";
      var eligibleMap = new Map(eligible.map((x) => [x.id, x]));

      var loc = window.location || {},
        urlParams = loc.search ? new URLSearchParams(loc.search) : null,
        sid = urlParams?.get("box"),
        editFlag = Boolean(urlParams?.get("editBox")),
        sidSoldOutName = "",
        sidSoldOutMsg = (name) =>
          name +
          " is currently sold out and couldn\u2019t be preselected. Pick from the in-stock items below.",
        updateSidNotice = () => {
          sidSoldOutName =
            sid && !eligibleMap.has(sid) ? allProds.find((p) => p?.id === sid)?.name || "" : "";
        };
      if (sid && eligibleMap.has(sid)) chosen.push(sid);
      updateSidNotice();

      var formatDelta = (d) => {
        var n = +d || 0;
        return n
          ? " (" + (n > 0 ? "+" : "-") + formatMoney(Math.abs(n)).replace(/\.00$/, "") + ")"
          : "";
      };
      var itemPrice = (p) => {
          var open = boxOpenOptions(p);
          return Math.max(
            0,
            (+p.price || 0) + optionDelta(p, open.length === 1 ? open[0].label : choices[p.id])
          );
        },
        fullPrice = () =>
          chosen.reduce((sum, id) => {
            var p = eligibleMap.get(id);
            return p ? sum + itemPrice(p) : sum;
          }, 0),
        boxPrice = () => discPrice(fullPrice(), pct);

      /* One field per chosen product that comes in more than one open option: a
         <select> with "Choose size…" first and any non-zero priceDelta shown
         next to the option label. A product with a single open option displays
         that option directly so the shopper knows what goes in the box. */
      var choicesHTML = () => {
        var fields = chosen
          .map((id) => {
            var p = eligibleMap.get(id);
            if (!hasVariants(p)) return "";
            var variantName = p.variants.name || "Option";
            var open = boxOpenOptions(p);
            var vLbl =
              tpl("tpl.bundleVariantLabel", { product: p.name, variant: variantName }) +
              ">" +
              attrEsc(p.name) +
              " \u2014 " +
              attrEsc(variantName);
            if (open.length === 1) {
              return (
                '<p class="custom-box-choice-fixed"><span' +
                vLbl +
                "</span>: <strong>" +
                attrEsc(open[0].label + formatDelta(open[0].priceDelta)) +
                "</strong></p>"
              );
            }
            var radioName = "custom-box-choice-" + attrEsc(p.id);
            var options = boxOptions(p)
              .map(
                (o) =>
                  '<label class="pdp-variant-option' +
                  (o.soldOut ? " is-sold-out" : "") +
                  '">' +
                  '<input type="radio" class="custom-box-choice-radio" name="' +
                  radioName +
                  '" value="' +
                  attrEsc(o.label) +
                  '" data-product-id="' +
                  attrEsc(p.id) +
                  '"' +
                  (o.soldOut ? ' disabled aria-disabled="true" data-sold-out="true"' : "") +
                  (!o.soldOut && choices[p.id] === o.label ? " checked" : "") +
                  "><span>" +
                  attrEsc(o.label + formatDelta(o.priceDelta)) +
                  (o.soldOut ? " <small>sold out</small>" : "") +
                  "</span></label>"
              )
              .join("");
            return (
              '<fieldset class="bundle-variant-field pdp-variant-group custom-box-choice-group" data-product-id="' +
              attrEsc(p.id) +
              '" data-required="true">' +
              '<legend class="bundle-variant-label"' +
              vLbl +
              "</legend>" +
              options +
              "</fieldset>"
            );
          })
          .join("");
        if (!fields) return "";
        return (
          '<div class="bundle-variants custom-box-choices">' +
          fields +
          '<p class="bundle-variant-error custom-box-choice-error" role="alert" hidden></p>' +
          "</div>"
        );
      };

      var missingChoice = () =>
          chosen
            .map((id) => eligibleMap.get(id))
            .find((p) => {
              var open = hasVariants(p) ? boxOpenOptions(p) : [];
              return open.length > 1 && !open.some((o) => o.label === choices[p.id]);
            }) || null,
        boxChoices = () => {
          var out = {};
          chosen.forEach((id) => {
            var p = eligibleMap.get(id);
            if (!hasVariants(p)) return;
            var open = boxOpenOptions(p);
            if (open.length === 1) out[id] = open[0].label;
            else if (choices[id]) out[id] = choices[id];
          });
          return out;
        };

      var summaryHTML = () => {
        var count = chosen.length,
          full = fullPrice(),
          discounted = boxPrice(),
          saving = Math.round((full - discounted) * 100) / 100,
          sv = formatMoney(saving),
          rem = minItems - count;
        if (!count) {
          return (
            '<span class="custom-box-empty-msg"' +
            tpl("tpl.boxEmpty", { min: minItems }) +
            ">Nothing picked yet. Select at least " +
            minItems +
            " items to unlock discount.</span>"
          );
        }
        return (
          '<span class="custom-box-count-pill"' +
          tpl("tpl.boxCnt", { count, max: maxItems }) +
          ">" +
          count +
          " of " +
          maxItems +
          ' chosen</span> <span class="custom-box-price-tag">' +
          (count >= minItems
            ? '<s class="custom-box-full-price">' +
              formatMoney(full) +
              "</s> <strong>" +
              formatMoney(discounted) +
              "</strong></span>" +
              (saving > 0
                ? ' <span class="custom-box-saving"' +
                  tpl("tpl.boxSave", { amount: sv, pct }) +
                  ">Save " +
                  sv +
                  " (" +
                  pct +
                  "% off)</span>"
                : "")
            : "<strong>" +
              formatMoney(full) +
              '</strong></span> <span class="custom-box-saving"' +
              tpl("tpl.boxMore", { count: rem, pct }) +
              ">Pick " +
              rem +
              " more to unlock " +
              pct +
              "% off</span>")
        );
      };

      var render = () => {
        var count = chosen.length,
          ready = count >= minItems && count <= maxItems,
          chosenSet = new Set(chosen),
          pic = (p, w, path) =>
            pictureHTML(p, { single: true, alt: "", width: w, height: w, imagePath: path });

        var trackerHtml = "";
        for (var s = 0; s < maxItems; s++) {
          if (s < count) {
            var chosenProd = eligibleMap.get(chosen[s]),
              itemThumb = prodImg(chosenProd);
            trackerHtml +=
              '<span class="custom-box-slot is-filled">' +
              (itemThumb ? pic(chosenProd, 20, itemThumb) + " " : CHECK_SVG + " ") +
              attrEsc(chosenProd ? chosenProd.name.split(" ")[0] : "Item") +
              "</span>";
          } else {
            trackerHtml +=
              s < minItems
                ? '<span class="custom-box-slot is-required"' +
                  tpl("tpl.boxSlot", { n: s + 1 }) +
                  ">+ Item " +
                  (s + 1) +
                  "</span>"
                : '<span class="custom-box-slot is-optional">+ Optional</span>';
          }
        }

        var rangeStr = minItems + (maxItems > minItems ? "\u2013" + maxItems : "");
        section.removeAttribute?.("aria-label");
        section.setAttribute?.("aria-labelledby", "customBoxHeading");
        card.innerHTML =
          '<div class="custom-box-head">' +
          '<span class="eyebrow custom-box-badge">Build Your Own Box</span>' +
          '<h2 id="customBoxHeading">Pick &amp; Mix Your Box</h2>' +
          '<p class="muted"' +
          tpl("tpl.boxSub", { range: rangeStr, pct }) +
          ">Choose any " +
          rangeStr +
          " handcrafted goods and unlock " +
          pct +
          "% off your entire custom bundle." +
          "</p>" +
          /* role="group", not a bare <div>: ARIA 1.2 prohibits aria-label on
             the generic role, so "Box progress" was announced to nobody
             (audit C, finding M7). Deliberately NOT role="status": this
             whole card re-renders on every pick, and a live region here
             would re-read the entire slot list on each click. */
          '<div class="custom-box-tracker" role="group" aria-label="Box progress">' +
          trackerHtml +
          "</div>" +
          (editNotice || sidSoldOutName
            ? '<p class="bundle-variant-error custom-box-notice" role="alert"' +
              (editNotice ? "" : tpl("tpl.boxSoldOut", { product: sidSoldOutName })) +
              ">" +
              attrEsc(editNotice || sidSoldOutMsg(sidSoldOutName)) +
              "</p>"
            : "") +
          "</div>" +
          '<ul class="custom-box-options" aria-labelledby="customBoxHeading">' +
          eligible
            .map((p) => {
              var isOn = chosenSet.has(p.id);
              var atLimit = !isOn && count >= maxItems;
              var imgUrl = prodImg(p);
              var catLabel = p.category ? p.category.toUpperCase() : "";
              var boxItemId = "custom-box-item-" + attrEsc(p.id);
              return (
                '<li><label class="custom-box-option' +
                (isOn ? " is-chosen" : "") +
                (atLimit ? " is-disabled" : "") +
                '" for="' +
                boxItemId +
                '">' +
                '<div class="custom-box-option-img-wrap">' +
                (imgUrl
                  ? pic(p, 48, imgUrl)
                  : '<div class="custom-box-option-img-placeholder" aria-hidden="true"></div>') +
                "</div>" +
                '<div class="custom-box-option-body">' +
                '<span class="custom-box-option-name">' +
                attrEsc(p.name) +
                "</span>" +
                (catLabel
                  ? '<span class="custom-box-option-cat">' + attrEsc(catLabel) + "</span>"
                  : "") +
                "</div>" +
                '<div class="custom-box-option-meta">' +
                '<span class="custom-box-option-price" data-product-id="' +
                attrEsc(p.id) +
                '">' +
                formatMoney(itemPrice(p)) +
                "</span>" +
                '<div class="custom-box-checkbox-wrap">' +
                '<input type="checkbox" id="' +
                boxItemId +
                '" name="custom_box_items" value="' +
                attrEsc(p.id) +
                '"' +
                tpl("tpl.boxInc", { product: p.name }, 1) +
                ' aria-label="Include ' +
                attrEsc(p.name) +
                '"' +
                (isOn ? " checked" : "") +
                (atLimit ? " disabled" : "") +
                ">" +
                '<span class="custom-box-check-badge" aria-hidden="true">' +
                CHECK_SVG +
                "</span>" +
                "</div>" +
                "</div>" +
                "</label></li>"
              );
            })
            .join("") +
          "</ul>" +
          choicesHTML() +
          '<div class="custom-box-foot">' +
          '<div class="custom-box-summary-block">' +
          '<p class="custom-box-summary" role="status">' +
          summaryHTML() +
          "</p>" +
          "</div>" +
          '<div class="custom-box-foot-actions">' +
          (editingKey
            ? '<button type="button" class="btn btn-outline custom-box-cancel-btn" id="customBoxCancel">Cancel edit</button>'
            : "") +
          '<button type="button" class="btn btn-primary custom-box-btn' +
          (ready ? " is-ready" : "") +
          '" id="customBoxAdd"' +
          (ready ? "" : ' disabled aria-disabled="true"') +
          '><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> ' +
          (editingKey ? "Update box in cart" : "Add Box to Cart") +
          "</button>" +
          "</div>" +
          "</div>";
        var tx = root && root.YL_TRANSLATOR;
        var activeLang = tx?.getCurrentLanguage?.();
        if (activeLang && activeLang !== "en") tx.translateTree?.(card, activeLang);
      };

      card.addEventListener("change", (e) => {
        var pick = e.target.closest(".custom-box-choice-radio");
        if (pick && pick.checked) {
          // Update row and summary prices in place without re-rendering the card so
          // keyboard focus stays on the radio pill and role="status" announces it.
          var pid = pick.getAttribute("data-product-id");
          choices[pid] = pick.value;
          var prod = eligibleMap.get(pid);
          var badge =
            prod && qs(card, '.custom-box-option-price[data-product-id="' + cssAttrEsc(pid) + '"]');
          badge && (badge.textContent = formatMoney(itemPrice(prod)));
          var grp = pick.closest(".custom-box-choice-group");
          grp?.classList.remove("is-missing");
          var summary = qs(card, ".custom-box-summary");
          summary && (summary.innerHTML = summaryHTML());
          var pickErr = qs(card, ".custom-box-choice-error");
          pickErr && !missingChoice() && ((pickErr.textContent = ""), (pickErr.hidden = true));
          return;
        }
        var cb = e.target.closest('input[type="checkbox"]');
        if (!cb) return;
        var id = cb.value;
        var i = chosen.indexOf(id);
        if (cb.checked && i === -1) chosen.push(id);
        else if (!cb.checked && i !== -1) chosen.splice(i, 1);
        if (!cb.checked) delete choices[id];
        render();
        // Re-rendering blows away focus; put it back on the control just used.
        var again = qs(card, 'input[value="' + cssAttrEsc(id) + '"]');
        focusNoScroll(again);
      });

      var focusNoScroll = (el) => el?.focus?.({ preventScroll: true });
      var scrollBox = () => section.scrollIntoView?.({ behavior: "instant" });

      var setMissingErr = (w) => {
        var err = qs(card, ".custom-box-choice-error");
        if (!err) return;
        var vn = w.variants.name || "an option";
        err.textContent = tr(
          "tpl.boxMiss",
          { product: w.name, variant: vn },
          "Choose " + w.name + " \u2014 " + vn + " before adding this box."
        );
        err.hidden = false;
      };

      var resetBox = () => {
        editingKey = null;
        editNotice = "";
        chosen = [];
        choices = {};
        render();
      };

      card.addEventListener("click", (e) => {
        if (e.target.closest("#customBoxCancel")) {
          resetBox();
          return focusNoScroll(qs(card, 'input[type="checkbox"]'));
        }
        if (!e.target.closest("#customBoxAdd")) return;
        if (chosen.length < minItems || chosen.length > maxItems) return;
        var cart = window.YLCart;
        if (!cart?.[editingKey ? "replaceCustomBox" : "addCustomBox"]) return;
        var waiting = missingChoice();
        if (waiting) {
          /* Refuse and say which pick is outstanding, as Add Set does. */
          var err = qs(card, ".custom-box-choice-error");
          var grp = qs(
            card,
            '.custom-box-choice-group[data-product-id="' + cssAttrEsc(waiting.id) + '"]'
          );
          qsa(card, ".custom-box-choice-group").forEach((g) => {
            g.classList.toggle("is-missing", !choices[g.getAttribute("data-product-id")]);
          });
          setMissingErr(waiting);
          (err || grp)?.scrollIntoView?.({ block: "end" });
          grp && focusNoScroll(qs(grp, 'input[type="radio"]:not(:disabled)'));
          return;
        }
        var payload = {
          productIds: chosen.slice(),
          price: boxPrice(),
          count: chosen.length,
          choices: boxChoices()
        };
        if (
          (editingKey ? cart.replaceCustomBox(editingKey, payload) : cart.addCustomBox(payload)) !==
          false
        ) {
          resetBox();
        } else if (editingKey) {
          editNotice = "Couldn\u2019t update that box. Check your picks and try again.";
          render();
        }
      });

      onLang?.(() => {
        var err = qs(card, ".custom-box-choice-error"),
          w = err && !err.hidden && missingChoice();
        if (w) setMissingErr(w);
        var notice = !editNotice && sidSoldOutName && qs(card, ".custom-box-notice");
        if (notice) {
          notice.textContent = tr(
            "tpl.boxSoldOut",
            { product: sidSoldOutName },
            sidSoldOutMsg(sidSoldOutName)
          );
        }
      });

      var rendered = false;
      var hydrateBox = () => {
        if (rendered) return;
        rendered = true;
        render();
      };

      /* The live count lands after the list is drawn. A product that has just
         sold out used to stay tickable, and a box holding it vanished on its
         way to the cart (live audit 2026-12-11). */
      var unavailMsg = (arr) =>
        arr.length ? arr.join(", ") + " is currently unavailable. Pick a replacement below." : "";
      var prodName = (id) => allProds.find((x) => x?.id === id)?.name || id;
      var hasOpenOpt = (p, lbl) => boxOpenOptions(p).some((o) => o.label === lbl);

      onStockChange(() => {
        eligible = eligibleNow();
        section.hidden = eligible.length < minItems;
        eligibleMap = new Map(eligible.map((x) => [x.id, x]));
        var dropped = [];
        chosen = chosen.filter((id) => {
          var ok = eligibleMap.has(id);
          if (!ok) {
            delete choices[id];
            if (editingKey) dropped.push(prodName(id));
          }
          return ok;
        });
        Object.keys(choices).forEach((pid) => {
          var p = eligibleMap.get(pid),
            inBox = p && chosen.includes(pid);
          if (!inBox || !hasOpenOpt(p, choices[pid])) {
            if (inBox && editingKey) dropped.push(p.name + " (" + choices[pid] + ")");
            delete choices[pid];
          }
        });
        if (editingKey) editNotice = unavailMsg(dropped);
        updateSidNotice();
        if (!rendered) return;
        var focused = card.contains(document.activeElement) ? document.activeElement.id : "";
        render();
        var again = focused && byId(focused);
        focusNoScroll(again);
      });

      var clearEditKey = () => {
        try {
          sessionStorage.removeItem(EDIT_BOX_KEY);
        } catch {
          /* ignore */
        }
      };

      var enterEditMode = (rawKey) => {
        var cart = window.YLCart;
        if (!cart) return false;
        var target =
          rawKey &&
          cart.items?.().find((it) => it?.id === "custom-box" && cart.lineKey?.(it) === rawKey);
        if (!target || !isArr(target.boxProductIds)) {
          if (rawKey) clearEditKey();
          return false;
        }
        editingKey = rawKey;
        chosen = [];
        choices = {};
        var unavailable = [],
          bv = target.bundleVariants || {};
        target.boxProductIds.forEach((rawId) => {
          var pid = String(rawId),
            p = eligibleMap.get(pid);
          if (!p) {
            unavailable.push(prodName(pid));
            return;
          }
          if (chosen.includes(pid) || chosen.length >= maxItems) return;
          chosen.push(pid);
          if (hasVariants(p) && bv[pid]) {
            if (hasOpenOpt(p, bv[pid])) choices[pid] = bv[pid];
            else unavailable.push(p.name + " (" + bv[pid] + ")");
          }
        });
        editNotice = unavailMsg(unavailable);
        clearEditKey();
        try {
          if (editFlag) history?.replaceState?.(null, "", loc.pathname + loc.hash);
        } catch {
          /* ignore */
        }
        rendered = true;
        render();
        cart.whenDrawerReady?.();
        scrollBox();
        focusNoScroll(qs(card, 'input[type="checkbox"]:checked'));
        return true;
      };

      var pendingEditKey = "";
      try {
        pendingEditKey = sessionStorage.getItem(EDIT_BOX_KEY) || "";
      } catch {
        /* ignore */
      }
      var tryEdit = () => (editFlag || loc.hash === BOX_HASH) && enterEditMode(pendingEditKey);
      var editedOnLoad = tryEdit();
      if (!editedOnLoad && pendingEditKey && !window.YLCart) {
        document.addEventListener?.("DOMContentLoaded", tryEdit, { once: true });
      }

      window.addEventListener?.("yl-edit-custom-box", (e) => {
        if (e?.detail?.key) enterEditMode(e.detail.key);
      });

      var isDeepLink = loc.hash === BOX_HASH || Boolean(sid) || editFlag;
      if (isDeepLink && !editedOnLoad) {
        hydrateBox();
        if (loc.hash === BOX_HASH && section.scrollIntoView) {
          scrollBox();
          requestAnimationFrame?.(scrollBox);
        }
      } else if (!editedOnLoad) {
        var boxObserver = root?.YL_UTILS?.observeNear
          ? root.YL_UTILS.observeNear(section, hydrateBox)
          : (hydrateBox(), null);
        if (boxObserver) {
          window.addEventListener?.("hashchange", () => {
            if (window.location?.hash === BOX_HASH) {
              boxObserver.disconnect();
              hydrateBox();
            }
          });
        }
      }
    };

    var out = { initCustomBox };
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      var quiz = require("./apothecary-quiz.js")(deps);
      out.rankQuizItems = quiz.rankQuizItems;
      out.initApothecaryQuiz = quiz.initApothecaryQuiz;
    }
    return out;
  };

  /* Reads a shared cart link (?cart=) lives in assets/js/shared-cart.js. */
  shopTools.CHECK_SVG = CHECK_SVG;
  root.YL_SHOP_TOOLS = shopTools;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = shopTools;
    module.exports.sharedCart = require("./shared-cart.js");
  }
})(typeof window !== "undefined" ? window : this);

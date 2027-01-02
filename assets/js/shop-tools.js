/* global module, require */
/** @fileoverview Shop-only tools: custom box builder (quiz is lazy-loaded in apothecary-quiz.js). */
((root) => {
  "use strict";

  var isArr = Array.isArray,
    CHECK_SVG =
      '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  var shopTools = (deps) => {
    var {
      attrEsc,
      cssAttrEsc,
      i18nTplAttr: tpl = () => "",
      i18nTr: tr = (k, v, fb) => fb,
      onLang,
      formatMoney,
      pictureHTML,
      onStockChange
    } = deps;
    var initCustomBox = () => {
      var doc = document,
        W = window,
        byId = (id) => doc.getElementById(id),
        section = byId("custom-box-section"),
        card = byId("customBoxCard");
      if (!section || !card) return;

      var qs = (sel, el) => (el || card).querySelector(sel),
        on = (el, ev, fn, o) => el?.addEventListener?.(ev, fn, o),
        data = W.YL_PRODUCTS || {},
        cfg = data.shop?.customBox;
      if (W.YL_CONTENT?.site?.enableCustomBoxBuilder === false || !cfg)
        return void (section.hidden = true);

      var minItems = cfg.minItems || 3,
        maxItems = cfg.maxItems || 5,
        pct = cfg.discountPercent || 0,
        eligibleCats = cfg.eligibleCategories || [],
        allProds = data.products || [],
        BOX_HASH = "#custom-box-section",
        boxOptions = (p) =>
          (isArr(p?.variants?.options) ? p.variants.options : []).filter(
            (o) => o?.label && typeof o.label == "string"
          ),
        boxOpenOptions = (p) => boxOptions(p).filter((o) => !o.soldOut),
        hasVariants = (p) => !!(isArr(p?.variants?.options) && p.variants.options.length),
        eligible,
        eligibleMap,
        refreshEligible = () => {
          var ex = W.YL_ALLERGEN_PROFILE?.get?.() || [];
          eligible = allProds.filter(
            (p) =>
              !p.comingSoon &&
              p.inStock !== false &&
              p.stock !== 0 &&
              p.id !== "yallternative-gift-card" &&
              (!hasVariants(p) || boxOpenOptions(p).length) &&
              (!eligibleCats.length || eligibleCats.includes(p.category)) &&
              !(p.allergens || []).some((a) => ex.includes(a))
          );
          eligibleMap = new Map(eligible.map((x) => [x.id, x]));
        };
      refreshEligible();
      if (eligible.length < minItems) return void (section.hidden = true);
      section.hidden = false;

      var chosen = [],
        choices = {},
        editingKey = "",
        editNotice = "",
        editDropped = "",
        draftRestored = false,
        cu =
          (W.YL_CARD_UTILS?.optionDelta && W.YL_CARD_UTILS) ||
          (W.YL_UTILS?.optionDelta && W.YL_UTILS) ||
          (typeof module !== "undefined" && typeof require === "function"
            ? require("./product-card-utils.js")
            : {}),
        bu =
          W.YL_BUNDLE_UTILS ||
          (typeof module !== "undefined" && typeof require === "function"
            ? require("./bundle-card-utils.js")
            : {}),
        bh =
          W.YL_SHOP_BUNDLES?.boxHelpers ||
          (typeof module !== "undefined" && typeof require === "function"
            ? require("./shop-bundles.js").boxHelpers
            : {});

      var hasOpenOpt = (p, lbl) => boxOpenOptions(p).some((o) => o.label === lbl),
        singleOpt = (p) => {
          var o = boxOpenOptions(p);
          return o.length === 1 ? o[0].label : choices[p.id];
        },
        qtyOf = (id) => bh.qtyOf(chosen, id),
        persist = () => bh.saveDraft(editingKey, chosen, choices),
        capOf = (p) => bh.stockCap(p, maxItems, hasVariants, boxOpenOptions, choices),
        canAdd = (p) => chosen.length < maxItems && qtyOf(p.id) < capOf(p),
        setUnavail = (arr) => {
          editDropped = arr.join(", ");
          editNotice = arr.length
            ? editDropped + " is currently unavailable. Pick a replacement below."
            : "";
        },
        applyEntries = (entries) =>
          bh.applyEntries(entries, {
            eligibleMap,
            chosen,
            choices,
            maxItems,
            hasVariants,
            hasOpenOpt,
            capOf,
            prodName: (id) => allProds.find((x) => x?.id === id)?.name || id
          }),
        setEntries = (entries) => ((chosen = []), (choices = {}), applyEntries(entries));

      var loc = W.location || {},
        urlParams = loc.search ? new URLSearchParams(loc.search) : null,
        sid = urlParams?.get("box") || "",
        isSingleSid = !!sid && !/[,:]/.test(sid),
        editFlag = !!urlParams?.get("editBox"),
        sidSoldOutName = "",
        sidSoldOutMsg = () =>
          sidSoldOutName +
          " is currently sold out and couldn\u2019t be preselected. Pick from the in-stock items below.",
        updateSidNotice = () => {
          sidSoldOutName =
            isSingleSid && !eligibleMap.has(sid)
              ? allProds.find((x) => x?.id === sid)?.name || ""
              : "";
        };
      if (isSingleSid) eligibleMap.has(sid) && chosen.push(sid);
      else if (sid) setUnavail(applyEntries(bh.parseBoxParam(sid)));
      updateSidNotice();

      var formatDelta = (d) => {
          var n = +d || 0;
          return n
            ? " (" + (n > 0 ? "+" : "-") + formatMoney(n > 0 ? n : -n).replace(/\.00$/, "") + ")"
            : "";
        },
        itemPrice = (p) => Math.max(0, (+p.price || 0) + cu.optionDelta(p, singleOpt(p))),
        fullPrice = () =>
          chosen.reduce((s, id) => {
            var p = eligibleMap.get(id);
            return p ? s + itemPrice(p) : s;
          }, 0),
        boxPrice = () => cu.discPrice(fullPrice(), pct);

      var missingChoice = () =>
        bh
          .uniqueChosen(chosen)
          .map((id) => eligibleMap.get(id))
          .find(
            (p) => hasVariants(p) && boxOpenOptions(p).length > 1 && !hasOpenOpt(p, choices[p.id])
          );

      var summaryHTML = () => {
        var count = chosen.length;
        if (!count)
          return (
            '<span class="custom-box-empty-msg"' +
            tpl("tpl.boxEmpty", { min: minItems }) +
            ">Nothing picked yet. Select at least " +
            minItems +
            " items to unlock discount.</span>"
          );
        var full = fullPrice(),
          disc = boxPrice(),
          ok = count >= minItems,
          saving = ok ? Math.round((full - disc) * 100) / 100 : 0,
          sv = saving > 0 ? formatMoney(saving) : "",
          rem = minItems - count;
        return (
          '<span class="custom-box-count-pill"' +
          tpl("tpl.boxCnt", { count, max: maxItems }) +
          ">" +
          count +
          " of " +
          maxItems +
          ' chosen</span> <span class="custom-box-price-tag">' +
          (ok ? '<s class="custom-box-full-price">' + formatMoney(full) + "</s> " : "") +
          "<strong>" +
          formatMoney(ok ? disc : full) +
          "</strong></span>" +
          (!ok || saving > 0
            ? ' <span class="custom-box-saving"' +
              (ok
                ? tpl("tpl.boxSave", { amount: sv, pct }) + ">Save " + sv + " (" + pct + "% off)"
                : tpl("tpl.boxMore", { count: rem, pct }) +
                  ">Pick " +
                  rem +
                  " more to unlock " +
                  pct +
                  "% off") +
              "</span>"
            : "")
        );
      };

      var pic = (p, w, path) =>
          pictureHTML(p, { single: true, alt: "", width: w, height: w, imagePath: path }),
        render = () => {
          var count = chosen.length,
            ready = count >= minItems && count <= maxItems,
            trackerHtml = bh
              .groupChosen(chosen, choices)
              .map((g) => {
                var p = eligibleMap.get(g.id),
                  thumb = cu.prodImg(p);
                return (
                  '<span class="custom-box-slot is-filled">' +
                  (thumb ? pic(p, 20, thumb) + " " : CHECK_SVG + " ") +
                  attrEsc(p ? p.name.split(" ")[0] : "Item") +
                  (g.qty > 1 ? " \u00d7" + g.qty : "") +
                  "</span>"
                );
              })
              .join("");
          for (var s = count; s < maxItems; s++)
            trackerHtml +=
              '<span class="custom-box-slot is-' +
              (s < minItems
                ? 'required"' + tpl("tpl.boxSlot", { n: s + 1 }) + ">+ Item " + (s + 1)
                : 'optional">+ Optional') +
              "</span>";

          var fields = bh
            .uniqueChosen(chosen)
            .map((id) => {
              var p = eligibleMap.get(id);
              if (!hasVariants(p)) return "";
              var vn = p.variants.name || "Option",
                open = boxOpenOptions(p),
                vLbl =
                  tpl("tpl.bundleVariantLabel", { product: p.name, variant: vn }) +
                  ">" +
                  attrEsc(p.name) +
                  " \u2014 " +
                  attrEsc(vn);
              if (open.length === 1)
                return (
                  '<p class="custom-box-choice-fixed"><span' +
                  vLbl +
                  "</span>: <strong>" +
                  attrEsc(open[0].label + formatDelta(open[0].priceDelta)) +
                  "</strong></p>"
                );
              var pidEsc = attrEsc(p.id);
              return (
                '<fieldset class="bundle-variant-field pdp-variant-group custom-box-choice-group" data-product-id="' +
                pidEsc +
                '" data-required="true"><legend class="bundle-variant-label"' +
                vLbl +
                "</legend>" +
                boxOptions(p)
                  .map((o) => {
                    var so = o.soldOut;
                    return (
                      '<label class="pdp-variant-option' +
                      (so ? " is-sold-out" : "") +
                      '"><input type="radio" class="custom-box-choice-radio" name="custom-box-choice-' +
                      pidEsc +
                      '" value="' +
                      attrEsc(o.label) +
                      '" data-product-id="' +
                      pidEsc +
                      '"' +
                      (so ? ' disabled data-sold-out="true"' : "") +
                      (!so && choices[p.id] === o.label ? " checked" : "") +
                      "><span>" +
                      attrEsc(o.label + formatDelta(o.priceDelta)) +
                      (so ? " <small>sold out</small>" : "") +
                      "</span></label>"
                    );
                  })
                  .join("") +
                "</fieldset>"
              );
            })
            .join("");

          var rangeStr = minItems + (maxItems > minItems ? "\u2013" + maxItems : "");
          section.removeAttribute?.("aria-label");
          section.setAttribute?.("aria-labelledby", "customBoxHeading");
          card.innerHTML =
            '<div class="custom-box-head"><span class="eyebrow custom-box-badge">Build Your Own Box</span><h2 id="customBoxHeading">Pick &amp; Mix Your Box</h2><p class="muted"' +
            tpl("tpl.boxSub", { range: rangeStr, pct }) +
            ">Choose any " +
            rangeStr +
            " handcrafted goods and unlock " +
            pct +
            '% off your entire custom bundle.</p><div class="custom-box-tracker" role="group" aria-label="Box progress">' +
            trackerHtml +
            "</div>" +
            (draftRestored && !editingKey && count
              ? '<div class="custom-box-draft-cue"><span>Draft restored</span><span aria-hidden="true">\u00b7</span><button type="button" class="custom-box-clear-btn" id="customBoxClear">Clear box</button></div>'
              : "") +
            (editNotice || sidSoldOutName
              ? '<p class="bundle-variant-error custom-box-notice" role="alert"' +
                (editNotice
                  ? editDropped
                    ? tpl("tpl.boxUnavail", { items: editDropped })
                    : ""
                  : tpl("tpl.boxSoldOut", { product: sidSoldOutName })) +
                ">" +
                attrEsc(editNotice || sidSoldOutMsg()) +
                "</p>"
              : "") +
            '</div><ul class="custom-box-options" aria-labelledby="customBoxHeading">' +
            eligible
              .map((p) => {
                var v = { product: p.name };
                return bu.renderBoxOption(
                  p,
                  { qty: qtyOf(p.id), canInc: canAdd(p) },
                  {
                    attrEsc,
                    formatMoney,
                    pic,
                    price: itemPrice(p),
                    imgUrl: cu.prodImg(p),
                    incAttr: tpl("tpl.boxInc", v, 1),
                    qtyAttr: tpl("tpl.boxQtyGroup", v, 1),
                    decAttr: tpl("tpl.boxDec", v, 1)
                  }
                );
              })
              .join("") +
            "</ul>" +
            (fields
              ? '<div class="bundle-variants custom-box-choices">' +
                fields +
                '<p class="bundle-variant-error custom-box-choice-error" role="alert" hidden></p></div>'
              : "") +
            '<div class="custom-box-foot"><div class="custom-box-summary-block"><p class="custom-box-summary" role="status">' +
            summaryHTML() +
            '</p><p class="custom-box-share-status" role="status" hidden></p></div><div class="custom-box-foot-actions"><button type="button" class="btn btn-outline custom-box-' +
            (editingKey
              ? 'cancel-btn" id="customBoxCancel">Cancel edit'
              : 'share-btn" id="customBoxShare"' + (count ? "" : " disabled") + ">Share this box") +
            '</button><button type="button" class="btn btn-primary custom-box-btn' +
            (ready ? " is-ready" : "") +
            '" id="customBoxAdd"' +
            (ready ? "" : " disabled") +
            ">" +
            (editingKey ? "Update box in cart" : "Add Box to Cart") +
            "</button></div></div>";
          var tx = W.YL_TRANSLATOR,
            lang = tx?.getCurrentLanguage?.();
          if (lang && lang !== "en") tx.translateTree?.(card, lang);
        };

      var focusNoScroll = (el) => el?.focus?.({ preventScroll: true }),
        scrollBox = () => section.scrollIntoView?.({ behavior: "instant" }),
        byPid = (sel, id, extra) =>
          qs(sel + '[data-product-id="' + cssAttrEsc(id) + '"]' + (extra || "")),
        stepBtn = (act, id) =>
          byPid('.custom-box-step-btn[data-action="' + act + '"]', id, ":not(:disabled)");

      on(card, "change", (e) => {
        var pick = e.target.closest(".custom-box-choice-radio");
        if (!pick?.checked) return;
        var pid = pick.dataset.productId,
          prod = eligibleMap.get(pid);
        choices[pid] = pick.value;
        var trimmed = bh.clampToStock(chosen, pid, capOf(prod));
        if (trimmed && !qtyOf(pid)) delete choices[pid];
        if (!chosen.length) draftRestored = false;
        persist();
        if (trimmed) {
          render();
          return focusNoScroll(
            byPid(".custom-box-choice-radio", pid, '[value="' + cssAttrEsc(pick.value) + '"]') ||
              stepBtn("inc", pid)
          );
        }
        if (prod) {
          var inc = byPid(".custom-box-inc", pid),
            badge = byPid(".custom-box-option-price", pid);
          if (inc) inc.disabled = !canAdd(prod);
          if (badge) badge.textContent = formatMoney(itemPrice(prod));
        }
        pick.closest(".custom-box-choice-group")?.classList.remove("is-missing");
        var summary = qs(".custom-box-summary"),
          pickErr = qs(".custom-box-choice-error");
        if (summary) summary.innerHTML = summaryHTML();
        if (pickErr && !missingChoice()) ((pickErr.textContent = ""), (pickErr.hidden = true));
      });

      var setMissingErr = (w) => {
        var err = qs(".custom-box-choice-error");
        if (!err) return;
        var vn = w.variants.name || "an option";
        err.textContent = tr(
          "tpl.boxMiss",
          { product: w.name, variant: vn },
          "Choose " + w.name + " \u2014 " + vn + " before adding this box."
        );
        err.hidden = false;
      };

      var resetBox = (dropDraft) => {
        editingKey = editNotice = editDropped = "";
        draftRestored = false;
        chosen = [];
        choices = {};
        if (dropDraft) bh.clearDraft();
        render();
      };

      on(card, "click", (e) => {
        var t = e.target,
          step = t.closest(".custom-box-step-btn");
        if (step) {
          var id = step.dataset.productId,
            act = step.dataset.action,
            p = eligibleMap.get(id);
          if (!p) return;
          if (act === "inc") {
            if (!canAdd(p)) return;
            chosen.push(id);
          } else {
            var idx = chosen.lastIndexOf(id);
            if (idx === -1) return;
            chosen.splice(idx, 1);
            if (!qtyOf(id)) delete choices[id];
            if (!chosen.length) draftRestored = false;
          }
          persist();
          render();
          return focusNoScroll(stepBtn(act, id) || stepBtn(act === "inc" ? "dec" : "inc", id));
        }
        var clr = t.closest("#customBoxClear");
        if (clr || t.closest("#customBoxCancel"))
          return (resetBox(clr), focusNoScroll(qs(".custom-box-inc:not(:disabled)")));
        if (t.closest("#customBoxShare")) {
          if (chosen.length)
            bh.shareBox(
              bh.serializeBoxUrl(loc, BOX_HASH, chosen, choices),
              qs(".custom-box-share-status"),
              tr
            );
          return;
        }
        if (!t.closest("#customBoxAdd") || chosen.length < minItems || chosen.length > maxItems)
          return;
        var cart = W.YLCart,
          actFn = cart?.[editingKey ? "replaceCustomBox" : "addCustomBox"];
        if (!actFn) return;
        var waiting = missingChoice();
        if (waiting) {
          var err = qs(".custom-box-choice-error"),
            grp = byPid(".custom-box-choice-group", waiting.id);
          card.querySelectorAll(".custom-box-choice-group").forEach((g) => {
            g.classList.toggle("is-missing", !choices[g.dataset.productId]);
          });
          setMissingErr(waiting);
          (err || grp)?.scrollIntoView?.({ block: "end" });
          return grp && focusNoScroll(qs('input[type="radio"]:not(:disabled)', grp));
        }
        var boxOut = {};
        bh.uniqueChosen(chosen).forEach((cid) => {
          var cp = eligibleMap.get(cid),
            v = hasVariants(cp) && singleOpt(cp);
          if (v) boxOut[cid] = v;
        });
        var payload = {
          productIds: chosen.slice(),
          price: boxPrice(),
          count: chosen.length,
          choices: boxOut
        };
        if (actFn.apply(cart, editingKey ? [editingKey, payload] : [payload]) !== false)
          resetBox(1);
        else if (editingKey) {
          editDropped = "";
          editNotice = "Couldn\u2019t update that box. Check your picks and try again.";
          render();
        }
      });

      onLang?.(() => {
        var err = qs(".custom-box-choice-error"),
          w = err && !err.hidden && missingChoice(),
          notice = qs(".custom-box-notice");
        if (w) setMissingErr(w);
        if (notice) {
          if (editDropped)
            notice.textContent = tr("tpl.boxUnavail", { items: editDropped }, editNotice);
          else if (!editNotice && sidSoldOutName)
            notice.textContent = tr("tpl.boxSoldOut", { product: sidSoldOutName }, sidSoldOutMsg());
        }
      });

      var rendered = false,
        hydrateBox = () => {
          if (!rendered) ((rendered = true), render());
        };

      var syncEligible = () => {
        refreshEligible();
        section.hidden = eligible.length < minItems;
        var dropped = setEntries(bh.groupChosen(chosen, choices));
        if (!chosen.length) draftRestored = false;
        if (dropped.length) setUnavail(dropped);
        else if (editingKey) setUnavail([]);
        persist();
        updateSidNotice();
        if (!rendered) return;
        var a = card.contains(doc.activeElement) ? doc.activeElement : null,
          ad = a?.dataset;
        render();
        focusNoScroll(
          (ad?.productId && ad?.action && stepBtn(ad.action, ad.productId)) || (a?.id && byId(a.id))
        );
      };
      onStockChange(syncEligible);
      W.YL_ALLERGEN_PROFILE?.subscribe?.(syncEligible);

      var editKeyStore = (del) => {
        try {
          return sessionStorage[del ? "removeItem" : "getItem"]("yl-edit-box-key") || "";
        } catch {
          return "";
        }
      };

      var enterEditMode = (rawKey) => {
        var cart = W.YLCart;
        if (!cart) return false;
        var target =
          rawKey &&
          cart.items?.().find((it) => it?.id === "custom-box" && cart.lineKey?.(it) === rawKey);
        if (!target || !isArr(target.boxProductIds)) {
          if (rawKey) editKeyStore(1);
          return false;
        }
        editingKey = rawKey;
        draftRestored = false;
        setUnavail(
          setEntries(bh.groupChosen(target.boxProductIds.map(String), target.bundleVariants))
        );
        editKeyStore(1);
        if (editFlag) {
          editFlag = false;
          try {
            urlParams.delete("editBox");
            history?.replaceState?.(
              history.state,
              "",
              loc.pathname + ("" + urlParams ? "?" + urlParams : "") + loc.hash
            );
          } catch {
            /* ignore */
          }
        }
        rendered = true;
        render();
        cart.whenDrawerReady?.()?.catch?.(() => {});
        scrollBox();
        focusNoScroll(qs(".custom-box-dec:not(:disabled), .custom-box-inc:not(:disabled)"));
        return true;
      };

      var pendingEditKey = editKeyStore(),
        tryEdit = () => (editFlag || loc.hash === BOX_HASH) && enterEditMode(pendingEditKey);
      on(W, "yl-edit-custom-box", (e) => {
        if (e?.detail?.key) enterEditMode(e.detail.key);
      });
      if (!tryEdit()) {
        if (pendingEditKey && !W.YLCart) on(doc, "DOMContentLoaded", tryEdit, { once: true });
        var draftItems = !sid && bh.readDraft();
        if (draftItems) {
          var draftDropped = applyEntries(draftItems);
          if (chosen.length) draftRestored = true;
          if (draftDropped.length) {
            setUnavail(draftDropped);
            chosen.length ? persist() : bh.clearDraft();
          }
        }
        if (loc.hash === BOX_HASH || sid || editFlag) {
          hydrateBox();
          if (loc.hash === BOX_HASH) {
            scrollBox();
            requestAnimationFrame?.(scrollBox);
          }
        } else {
          var obs = W.YL_UTILS?.observeNear
            ? W.YL_UTILS.observeNear(section, hydrateBox)
            : hydrateBox();
          obs &&
            on(W, "hashchange", () => {
              if (W.location?.hash === BOX_HASH) (obs.disconnect(), hydrateBox());
            });
        }
      }
    };

    var out = { initCustomBox };
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      const quiz = require("./apothecary-quiz.js")(deps);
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

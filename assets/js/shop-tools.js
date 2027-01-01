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
    boxHelpers = () =>
      root?.YL_SHOP_BUNDLES?.boxHelpers ||
      (typeof require == "function" ? require("./shop-bundles.js").boxHelpers : {}),
    bundleUtils = () =>
      root?.YL_BUNDLE_UTILS ||
      (typeof require == "function" ? require("./bundle-card-utils.js") : {});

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

      var chosen = [],
        choices = {},
        editingKey = null,
        editNotice = "",
        editDropped = "",
        draftRestored = false,
        EDIT_BOX_KEY = "yl-edit-box-key",
        eligibleMap = new Map(eligible.map((x) => [x.id, x])),
        cu = cardUtils(),
        bu = bundleUtils(),
        bh = boxHelpers();

      var prodName = (id) => allProds.find((x) => x?.id === id)?.name || id,
        hasOpenOpt = (p, lbl) => boxOpenOptions(p).some((o) => o.label === lbl),
        setUnavail = (arr) => {
          editDropped = arr.join(", ");
          editNotice = arr.length
            ? editDropped + " is currently unavailable. Pick a replacement below."
            : "";
        },
        capOf = (p) => bh.stockCap(p, maxItems, hasVariants, boxOpenOptions, choices),
        applyEntries = (entries) =>
          bh.applyEntries(entries, {
            eligibleMap,
            chosen,
            choices,
            maxItems,
            hasVariants,
            hasOpenOpt,
            capOf,
            prodName
          });

      var loc = window.location || {},
        urlParams = loc.search ? new URLSearchParams(loc.search) : null,
        sid = urlParams?.get("box") || "",
        isSingleSid = Boolean(sid) && !/[,:]/.test(sid),
        editFlag = Boolean(urlParams?.get("editBox")),
        sidSoldOutName = "",
        sidSoldOutMsg = (name) =>
          name +
          " is currently sold out and couldn\u2019t be preselected. Pick from the in-stock items below.",
        updateSidNotice = () => {
          sidSoldOutName =
            isSingleSid && !eligibleMap.has(sid)
              ? allProds.find((p) => p?.id === sid)?.name || ""
              : "";
        };
      if (isSingleSid) eligibleMap.has(sid) && chosen.push(sid);
      else if (sid) setUnavail(applyEntries(bh.parseBoxParam(sid)));
      updateSidNotice();

      var formatDelta = (d) => {
          var n = +d || 0;
          return n
            ? " (" + (n > 0 ? "+" : "-") + formatMoney(Math.abs(n)).replace(/\.00$/, "") + ")"
            : "";
        },
        itemPrice = (p) => {
          var open = boxOpenOptions(p);
          return Math.max(
            0,
            (+p.price || 0) + cu.optionDelta(p, open.length === 1 ? open[0].label : choices[p.id])
          );
        },
        fullPrice = () =>
          chosen.reduce((sum, id) => {
            var p = eligibleMap.get(id);
            return p ? sum + itemPrice(p) : sum;
          }, 0),
        boxPrice = () => cu.discPrice(fullPrice(), pct);

      var choicesHTML = () => {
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
                .map(
                  (o) =>
                    '<label class="pdp-variant-option' +
                    (o.soldOut ? " is-sold-out" : "") +
                    '"><input type="radio" class="custom-box-choice-radio" name="custom-box-choice-' +
                    pidEsc +
                    '" value="' +
                    attrEsc(o.label) +
                    '" data-product-id="' +
                    pidEsc +
                    '"' +
                    (o.soldOut ? ' disabled data-sold-out="true"' : "") +
                    (!o.soldOut && choices[p.id] === o.label ? " checked" : "") +
                    "><span>" +
                    attrEsc(o.label + formatDelta(o.priceDelta)) +
                    (o.soldOut ? " <small>sold out</small>" : "") +
                    "</span></label>"
                )
                .join("") +
              "</fieldset>"
            );
          })
          .join("");
        return fields
          ? '<div class="bundle-variants custom-box-choices">' +
              fields +
              '<p class="bundle-variant-error custom-box-choice-error" role="alert" hidden></p></div>'
          : "";
      };

      var missingChoice = () =>
          bh
            .uniqueChosen(chosen)
            .map((id) => eligibleMap.get(id))
            .find((p) => {
              var open = hasVariants(p) ? boxOpenOptions(p) : [];
              return open.length > 1 && !open.some((o) => o.label === choices[p.id]);
            }) || null,
        boxChoices = () => {
          var out = {};
          bh.uniqueChosen(chosen).forEach((id) => {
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
          disc = boxPrice(),
          saving = Math.round((full - disc) * 100) / 100,
          sv = formatMoney(saving),
          rem = minItems - count;
        if (!count)
          return (
            '<span class="custom-box-empty-msg"' +
            tpl("tpl.boxEmpty", { min: minItems }) +
            ">Nothing picked yet. Select at least " +
            minItems +
            " items to unlock discount.</span>"
          );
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
              formatMoney(disc) +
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
          pic = (p, w, path) =>
            pictureHTML(p, { single: true, alt: "", width: w, height: w, imagePath: path }),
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
            s < minItems
              ? '<span class="custom-box-slot is-required"' +
                tpl("tpl.boxSlot", { n: s + 1 }) +
                ">+ Item " +
                (s + 1) +
                "</span>"
              : '<span class="custom-box-slot is-optional">+ Optional</span>';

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
              attrEsc(editNotice || sidSoldOutMsg(sidSoldOutName)) +
              "</p>"
            : "") +
          '</div><ul class="custom-box-options" aria-labelledby="customBoxHeading">' +
          eligible
            .map((p) => {
              var qty = bh.qtyOf(chosen, p.id);
              return bu.renderBoxOption(
                p,
                { qty, canInc: count < maxItems && qty < capOf(p) },
                {
                  attrEsc,
                  formatMoney,
                  pic,
                  price: itemPrice(p),
                  imgUrl: cu.prodImg(p),
                  incAttr: tpl("tpl.boxInc", { product: p.name }, 1),
                  qtyAttr: tpl("tpl.boxQtyGroup", { product: p.name }, 1),
                  decAttr: tpl("tpl.boxDec", { product: p.name }, 1)
                }
              );
            })
            .join("") +
          "</ul>" +
          choicesHTML() +
          '<div class="custom-box-foot"><div class="custom-box-summary-block"><p class="custom-box-summary" role="status">' +
          summaryHTML() +
          '</p><p class="custom-box-share-status" role="status" hidden></p></div><div class="custom-box-foot-actions">' +
          (editingKey
            ? '<button type="button" class="btn btn-outline custom-box-cancel-btn" id="customBoxCancel">Cancel edit</button>'
            : '<button type="button" class="btn btn-outline custom-box-share-btn" id="customBoxShare"' +
              (count ? "" : " disabled") +
              ">Share this box</button>") +
          '<button type="button" class="btn btn-primary custom-box-btn' +
          (ready ? " is-ready" : "") +
          '" id="customBoxAdd"' +
          (ready ? "" : " disabled") +
          ">" +
          (editingKey ? "Update box in cart" : "Add Box to Cart") +
          "</button></div></div>";
        var tx = root?.YL_TRANSLATOR,
          lang = tx?.getCurrentLanguage?.();
        if (lang && lang !== "en") tx.translateTree?.(card, lang);
      };

      var focusNoScroll = (el) => el?.focus?.({ preventScroll: true }),
        focusFirst = () => focusNoScroll(qs(card, ".custom-box-inc:not(:disabled)")),
        scrollBox = () => section.scrollIntoView?.({ behavior: "instant" }),
        byPid = (sel, id, extra) =>
          qs(card, sel + '[data-product-id="' + cssAttrEsc(id) + '"]' + (extra || "")),
        stepBtn = (act, id) =>
          byPid('.custom-box-step-btn[data-action="' + act + '"]', id, ":not(:disabled)");

      card.addEventListener("change", (e) => {
        var pick = e.target.closest(".custom-box-choice-radio");
        if (!pick?.checked) return;
        var pid = pick.dataset.productId,
          prod = eligibleMap.get(pid);
        choices[pid] = pick.value;
        var trimmed = bh.clampToStock(chosen, pid, capOf(prod));
        if (trimmed && !bh.qtyOf(chosen, pid)) delete choices[pid];
        bh.saveDraft(editingKey, chosen, choices);
        if (trimmed) {
          render();
          return focusNoScroll(
            byPid(".custom-box-choice-radio", pid, '[value="' + cssAttrEsc(pick.value) + '"]') ||
              stepBtn("inc", pid)
          );
        }
        var inc = prod && byPid(".custom-box-inc", pid),
          badge = prod && byPid(".custom-box-option-price", pid);
        inc && (inc.disabled = chosen.length >= maxItems || bh.qtyOf(chosen, pid) >= capOf(prod));
        badge && (badge.textContent = formatMoney(itemPrice(prod)));
        pick.closest(".custom-box-choice-group")?.classList.remove("is-missing");
        var summary = qs(card, ".custom-box-summary"),
          pickErr = qs(card, ".custom-box-choice-error");
        summary && (summary.innerHTML = summaryHTML());
        pickErr && !missingChoice() && ((pickErr.textContent = ""), (pickErr.hidden = true));
      });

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

      var resetBox = (dropDraft) => {
        editingKey = null;
        editNotice = "";
        editDropped = "";
        draftRestored = false;
        chosen = [];
        choices = {};
        if (dropDraft) bh.clearDraft();
        render();
      };

      card.addEventListener("click", (e) => {
        var step = e.target.closest(".custom-box-step-btn");
        if (step) {
          var id = step.dataset.productId,
            act = step.dataset.action,
            p = eligibleMap.get(id);
          if (!p) return;
          if (act === "inc") {
            if (chosen.length >= maxItems || bh.qtyOf(chosen, id) >= capOf(p)) return;
            chosen.push(id);
          } else {
            var idx = chosen.lastIndexOf(id);
            if (idx === -1) return;
            chosen.splice(idx, 1);
            if (!bh.qtyOf(chosen, id)) delete choices[id];
            if (!chosen.length) draftRestored = false;
          }
          bh.saveDraft(editingKey, chosen, choices);
          render();
          return focusNoScroll(stepBtn(act, id) || stepBtn(act === "inc" ? "dec" : "inc", id));
        }
        if (e.target.closest("#customBoxClear")) return (resetBox(true), focusFirst());
        if (e.target.closest("#customBoxCancel")) return (resetBox(false), focusFirst());
        if (e.target.closest("#customBoxShare")) {
          if (chosen.length)
            bh.shareBox(
              bh.serializeBoxUrl(loc, BOX_HASH, chosen, choices),
              qs(card, ".custom-box-share-status"),
              tr
            );
          return;
        }
        if (!e.target.closest("#customBoxAdd")) return;
        if (chosen.length < minItems || chosen.length > maxItems) return;
        var cart = window.YLCart;
        if (!cart?.[editingKey ? "replaceCustomBox" : "addCustomBox"]) return;
        var waiting = missingChoice();
        if (waiting) {
          var err = qs(card, ".custom-box-choice-error"),
            grp = byPid(".custom-box-choice-group", waiting.id);
          qsa(card, ".custom-box-choice-group").forEach((g) => {
            g.classList.toggle("is-missing", !choices[g.dataset.productId]);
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
        )
          resetBox(true);
        else if (editingKey) {
          editDropped = "";
          editNotice = "Couldn\u2019t update that box. Check your picks and try again.";
          render();
        }
      });

      onLang?.(() => {
        var err = qs(card, ".custom-box-choice-error"),
          w = err && !err.hidden && missingChoice();
        if (w) setMissingErr(w);
        var notice = qs(card, ".custom-box-notice");
        if (notice && editDropped)
          notice.textContent = tr("tpl.boxUnavail", { items: editDropped }, editNotice);
        else if (notice && !editNotice && sidSoldOutName)
          notice.textContent = tr(
            "tpl.boxSoldOut",
            { product: sidSoldOutName },
            sidSoldOutMsg(sidSoldOutName)
          );
      });

      var rendered = false,
        hydrateBox = () => {
          if (!rendered) ((rendered = true), render());
        };

      onStockChange(() => {
        eligible = eligibleNow();
        section.hidden = eligible.length < minItems;
        eligibleMap = new Map(eligible.map((x) => [x.id, x]));
        var prev = bh.groupChosen(chosen, choices);
        chosen = [];
        choices = {};
        var dropped = applyEntries(prev);
        if (!chosen.length) draftRestored = false;
        if (dropped.length) setUnavail(dropped);
        else if (editingKey) setUnavail([]);
        bh.saveDraft(editingKey, chosen, choices);
        updateSidNotice();
        if (!rendered) return;
        var a = card.contains(document.activeElement) ? document.activeElement : null,
          pid = a?.dataset?.productId,
          act = a?.dataset?.action,
          fid = a?.id || "";
        render();
        focusNoScroll((pid && act && stepBtn(act, pid)) || (fid && byId(fid)));
      });

      var editKeyStore = (del) => {
        try {
          return del
            ? sessionStorage.removeItem(EDIT_BOX_KEY)
            : sessionStorage.getItem(EDIT_BOX_KEY) || "";
        } catch {
          return "";
        }
      };

      var enterEditMode = (rawKey) => {
        var cart = window.YLCart;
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
        chosen = [];
        choices = {};
        setUnavail(
          applyEntries(bh.groupChosen(target.boxProductIds.map(String), target.bundleVariants))
        );
        editKeyStore(1);
        try {
          if (editFlag) history?.replaceState?.(null, "", loc.pathname + loc.hash);
        } catch {
          /* ignore */
        }
        rendered = true;
        render();
        cart.whenDrawerReady?.();
        scrollBox();
        focusNoScroll(qs(card, ".custom-box-dec:not(:disabled), .custom-box-inc:not(:disabled)"));
        return true;
      };

      var pendingEditKey = editKeyStore(),
        tryEdit = () => (editFlag || loc.hash === BOX_HASH) && enterEditMode(pendingEditKey),
        editedOnLoad = tryEdit();
      if (!editedOnLoad && pendingEditKey && !window.YLCart) {
        document.addEventListener?.("DOMContentLoaded", tryEdit, { once: true });
      }
      if (!editedOnLoad && !sid) {
        var draftItems = bh.readDraft();
        if (draftItems) {
          var draftDropped = applyEntries(draftItems);
          if (chosen.length) draftRestored = true;
          if (draftDropped.length) {
            setUnavail(draftDropped);
            chosen.length ? bh.saveDraft(editingKey, chosen, choices) : bh.clearDraft();
          }
        }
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

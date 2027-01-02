/* global module, require */
/** @fileoverview On-demand Apothecary Quiz scorer and modal controller (lazy-loaded on shop.html). */
((root) => {
  "use strict";

  var isArr = Array.isArray,
    byId = (id) => document.getElementById(id),
    qs = (el, sel) => el.querySelector(sel),
    qsa = (el, sel) => el.querySelectorAll(sel),
    isOff = (p) =>
      !!(
        p?.comingSoon ||
        p?.inStock === false ||
        p?.stock === 0 ||
        (isArr(p?.variants?.options) &&
          p.variants.options.length > 0 &&
          !p.variants.options.some((o) => o && !o.soldOut && o.stock !== 0))
      ),
    cardUtils = () =>
      (typeof root?.YL_CARD_UTILS?.optionDelta == "function" && root.YL_CARD_UTILS) ||
      (typeof root?.YL_UTILS?.optionDelta == "function" && root.YL_UTILS) ||
      (typeof require == "function" ? require("./product-card-utils.js") : {}),
    prodImg = (p) => cardUtils().prodImg(p),
    optionDelta = (p, label) => cardUtils().optionDelta(p, label),
    CHECK_SVG =
      '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    getCheckSvg = () =>
      root?.YL_SHOP_TOOLS?.CHECK_SVG ||
      (typeof require == "function" ? require("./shop-tools.js").CHECK_SVG : CHECK_SVG),
    getQH = () =>
      root.YL_QUIZ_HELPERS || (typeof require === "function" ? require("./quiz-helpers.js") : {});

  var apothecaryQuiz = ({
    attrEsc,
    cssAttrEsc,
    i18nVarsAttr,
    i18nTplAttr,
    i18nTr,
    variantAttrs,
    onLang,
    formatMoney,
    pictureHTML,
    wireReveal,
    rootAbsLink,
    pricePrefixFrom,
    priceFromHTML,
    getProductMap,
    bundlePriceFor,
    getLoyaltyConfig,
    loyaltyPointsForPrice,
    quizParamName
  }) => {
    var tpl = i18nTplAttr || (() => ""),
      tr = i18nTr || ((k, v, fb) => fb),
      calcPts = (p, q, c) =>
        (loyaltyPointsForPrice || root?.YL_UTILS?.loyaltyPointsForPrice)?.(p, q, c) ?? 0;

    /**
     * Scores and ranks catalog items for a quiz answer set.
     *
     * Exported so scripts/quiz-outcomes.test.js drives the exact scorer the shop
     * runs.
     *
     * An answer fits an item or it does not, and scores its weight ONCE. Each
     * rule used to add the weight again, so an item named by two rules of one
     * answer counted double: Shimmer Oil is both in "Treat Myself"'s list and
     * featured (+6, beating the Sleep Salve a "Southern Gothic Calm" shopper
     * picked). 2026-12 rendered audit.
     *
     * @param {Array<Object>} questions quiz.questions.
     * @param {Array<?string>} answers The chosen answer key per question; a
     *     missing one falls back to that question's first answer.
     * @param {Array<Object>} items Products, then bundles marked `isBundle`.
     * @return {Array<{item: Object, score: number, fitsPurpose: number,
     *     available: number}>}
     */
    var rankQuizItems = (questions, answers, items, excludedAllergens) => {
      var excl = isArr(excludedAllergens) ? excludedAllergens.filter((k) => k && k !== "none") : [];
      var pMap = null;
      if (excl.length) {
        pMap = new Map();
        items.forEach((it) => {
          if (it && !it.isBundle) pMap.set(it.id, it);
        });
      }
      var hasExcl = (arr) => isArr(arr) && excl.some((k) => arr.includes(k));
      var itemSafe = (item) => {
        if (!excl.length) return true;
        if (item.isBundle) {
          if (!isArr(item.productIds) || !item.productIds.length) return false;
          return item.productIds.every((id) => {
            var m = pMap.get(id);
            return Boolean(m) && !hasExcl(m.allergens);
          });
        }
        return !hasExcl(item.allergens);
      };
      var chosen = [];
      questions.forEach((q, i) => {
        if (!q || q.type === "multi") return;
        var v = answers?.[i] ?? q.options?.[0]?.value ?? null;
        chosen.push(q.options?.find((o) => o.value === v) || null);
      });
      return items
        .filter(itemSafe)
        .map((item) => {
          var score = 0,
            fitsPurpose = 0;
          chosen.forEach((opt, i) => {
            if (!opt) return;
            var hw = typeof opt.scoreWeight == "number",
              w = hw ? opt.scoreWeight : 5,
              fit =
                (isArr(opt.recommendedProductIds) && opt.recommendedProductIds.includes(item.id)) ||
                (isArr(opt.recommendedBundleIds) && opt.recommendedBundleIds.includes(item.id)) ||
                (isArr(opt.categories) && opt.categories.includes(item.category))
                  ? w
                  : 0;
            if (opt.matchBundles && item.isBundle) fit = Math.max(fit, hw ? w : 6);
            if (opt.matchFeatured && item.featured && item.category !== "gift-cards")
              fit = Math.max(fit, hw ? w : 3);
            score += fit;
            if (fit > 0 && i === chosen.length - 1) fitsPurpose = 1;
          });
          return { item, score, fitsPurpose, available: isOff(item) ? 0 : 1 };
        })
        .sort(
          (x, y) => y.available - x.available || y.score - x.score || y.fitsPurpose - x.fitsPurpose
        );
    };

    var initApothecaryQuiz = () => {
      var quizSection = byId("apothecary-quiz-section");
      if (!quizSection) return;

      var modal = byId("apothecary-quiz-modal");
      var openBtn = byId("open-apothecary-quiz-btn");
      var closeBtn = null;
      var results = null;
      var resetBtn = null;
      var quizBodyWired = false;
      var wireQuizBody = () => {};

      var resetModalScroll = () => {
        var content = modal && qs(modal, ".quiz-modal-content");
        if (content) content.scrollTop = 0;
      };

      var openQuizModal = (opener) => {
          root?.YL_UTILS?.hydrateDialog?.(modal);
          wireQuizBody();
          if (modal?.open) return;
          var ae = document.activeElement;
          if (modal) {
            modal._ylOpener =
              opener && opener.nodeType === 1
                ? opener
                : ae &&
                    ae !== document.body &&
                    ae !== document.documentElement &&
                    !modal.contains(ae)
                  ? ae
                  : openBtn || null;
            modal._ylCartHandoff = false;
          }
          var out = modal.showModal ? modal.showModal() : modal.setAttribute("open", "true");
          if (!results || results.style.display !== "block") prefillSavedAllergens();
          resetModalScroll();
          return out;
        },
        closeQuizModal = () =>
          modal && (modal.close ? modal.close() : modal.removeAttribute("open"));
      if (openBtn && modal) openBtn.addEventListener("click", () => openQuizModal());
      var entryLink = byId("shop-quiz-entry-link");
      if (entryLink && modal) {
        entryLink.addEventListener("click", (e) => {
          e?.preventDefault?.();
          var fs = byId("shopFilterSheet");
          var opener = (fs && fs._ylOpener) || byId("shopFilterOpenBtn");
          openQuizModal(opener);
          if (fs?.open) fs.close?.();
        });
      }
      if (modal) {
        modal.addEventListener("click", (e) => e.target === modal && closeQuizModal());
        modal.addEventListener("close", () => {
          if (!modal._ylCartHandoff) {
            window.YL_A11y?.restoreFocus?.(modal._ylOpener, {
              fallback: ["#shopFilterOpenBtn", "#open-apothecary-quiz-btn", "#shopSearch"]
            });
          }
          modal._ylCartHandoff = false;
        });
      }

      var quizCfg = window.YL_CONTENT?.quiz,
        quizQuestions = quizCfg?.questions || quizCfg?.steps;

      var quizNeedsChoice = (p) =>
        !p?.isBundle &&
        isArr(p?.variants?.options) &&
        p.variants.options.filter((o) => o && !o.soldOut && o.stock !== 0).length > 1;

      var quizVariantAttrs = variantAttrs || (() => "");

      var quizGroupNames =
        isArr(quizQuestions) && quizQuestions.length
          ? quizQuestions.map(quizParamName)
          : ["quiz-vibe", "quiz-need", "quiz-intent"];

      var quizStepEls = () => [...qsa(quizSection, ".quiz-step")];

      var isMultiStep = (idx, el) =>
        !!(
          (el || quizStepEls()[idx])?.dataset?.stepType === "multi" ||
          quizQuestions?.[idx]?.type === "multi"
        );

      var isOptionalStep = (idx, el) =>
        !!(
          (el || quizStepEls()[idx])?.dataset?.optional === "true" ||
          quizQuestions?.[idx]?.optional ||
          isMultiStep(idx, el)
        );

      var allergenStepIdx = () => {
        var steps = quizStepEls();
        for (var i = 0; i < Math.max(steps.length, quizGroupNames.length); i++) {
          if (isMultiStep(i, steps[i])) return i;
        }
        return -1;
      };

      var prefillSavedAllergens = () => {
        var idx = allergenStepIdx();
        if (idx !== -1) root.YL_ALLERGEN_PROFILE?.applyToQuizStep?.(quizStepEls()[idx]);
      };

      var quizAnswer = (idx) => {
        var name = quizGroupNames[idx];
        if (!name) return null;
        if (isMultiStep(idx)) {
          return [...qsa(quizSection, 'input[name="' + cssAttrEsc(name) + '"]:checked')]
            .map((c) => c.value)
            .filter((v) => v && v !== "none");
        }
        var checked = qs(quizSection, 'input[name="' + cssAttrEsc(name) + '"]:checked');
        return checked ? checked.value : null;
      };

      var quizExcludedAllergens = () => {
        var idx = allergenStepIdx();
        return idx === -1 ? [] : quizAnswer(idx);
      };

      var allergenLabels = (keys) => {
        var idx = allergenStepIdx();
        var opts = (idx !== -1 && quizQuestions?.[idx]?.options) || [];
        return keys.map((k) => opts.find((o) => o.value === k)?.label || k);
      };

      var qh = getQH();
      var encodeQuizParam = () => {
        var singleVals = [];
        for (var i = 0; i < quizGroupNames.length; i++) {
          if (isMultiStep(i)) continue;
          var a = quizAnswer(i);
          if (a === null) return null;
          singleVals.push(a);
        }
        return qh.encodeQuizState?.(singleVals, quizExcludedAllergens()) || null;
      };

      var syncQuizControls = () => {
        var anyAnswer = false;
        quizStepEls().forEach((stepEl, idx) => {
          var multi = isMultiStep(idx, stepEl);
          var ans = quizAnswer(idx);
          var hasChecked = multi ? qsa(stepEl, "input:checked").length > 0 : ans !== null;
          if (hasChecked) anyAnswer = true;
          var forward = qs(stepEl, ".quiz-forward");
          if (forward) forward.hidden = !isOptionalStep(idx, stepEl) && ans === null;
        });
        if (resetBtn) resetBtn.hidden = !anyAnswer || results?.style.display === "block";
      };

      var quizScreenShownAt = 0;
      quizSection.addEventListener(
        "click",
        (e) => {
          if (
            !(e.detail > 0) ||
            Date.now() - quizScreenShownAt >= 350 ||
            !e.target?.closest?.(".quiz-option-card, #quiz-results-container")
          )
            return;
          e.preventDefault?.();
          e.stopPropagation?.();
        },
        true
      );

      var focusEl = (el) => {
        if (!el) return;
        if (el.tagName !== "INPUT") el.setAttribute("tabindex", "-1");
        try {
          el.focus();
        } catch {
          /* focus fallback */
        }
      };

      var showQuizStep = (stepEl) => {
        if (!stepEl) return;
        quizScreenShownAt = Date.now();
        if (results) results.style.display = "none";
        quizStepEls().forEach((el) => {
          el.style.display = el === stepEl ? "block" : "none";
        });
        focusEl(qs(stepEl, "h3, legend, input[type='radio'], input[type='checkbox']"));
        resetModalScroll();
        syncQuizControls();
      };

      var advanceQuizFrom = (stepEl) => {
        var steps = quizStepEls();
        var idx = steps.indexOf(stepEl);
        if (idx === -1) return;
        if (!isOptionalStep(idx, stepEl) && quizAnswer(idx) === null) return;
        if (idx >= steps.length - 1) showQuizResults();
        else showQuizStep(steps[idx + 1]);
      };

      var activeRoutineUpdater = null;

      var resetQuiz = () => {
        clearTimeout(quizAdvanceTimer);
        qsa(
          quizSection,
          ".quiz-step input[type='radio'], .quiz-step input[type='checkbox']"
        ).forEach((inp) => {
          inp.checked = false;
        });
        qh.syncQuizUrl?.(null);
        if (results) {
          results.style.display = "none";
          results.innerHTML = "";
        }
        var steps = quizStepEls();
        steps.length ? showQuizStep(steps[0]) : syncQuizControls();
      };

      wireQuizBody = () => {
        if (quizBodyWired) return;
        closeBtn = byId("close-apothecary-quiz-modal");
        results = byId("quiz-results-container");
        resetBtn = byId("start-apothecary-quiz-btn");
        if (!closeBtn && !results && !resetBtn) return;
        quizBodyWired = true;
        if (closeBtn && modal) closeBtn.addEventListener("click", closeQuizModal);
        if (resetBtn) resetBtn.addEventListener("click", resetQuiz);
        if (results) {
          results.addEventListener("click", (e) => {
            /* Links out of the result close the quiz modal immediately; Add to
               Cart clicks (.yl-add-item) use cart.js's shared modal-to-cart
               handoff contract. */
            if (e.target.closest(".yl-add-item")) return;
            if (e.target.closest("a[href]")) {
              closeQuizModal();
              return;
            }
            /* Add to Cart before a size / scent / blend is chosen. The button is
               not a `.yl-add-item` yet (see quizVariantPickerHTML), so cart.js has
               ignored this click; say what is missing and go to it. */
            var pendingAdd = e.target.closest(".quiz-rec-add");
            if (pendingAdd) {
              var hint = qs(results, ".quiz-rec-hint");
              var group = qs(results, ".quiz-rec-variants");
              if (hint) hint.textContent = "Pick one above to add it to your cart.";
              if (group) {
                group.classList.add("is-missing");
                var firstOpen = qs(group, "input[type='radio']:not(:disabled)");
                if (firstOpen) firstOpen.focus();
              }
            }
          });

          /* A size / scent / blend picked on the result. From here the button is
             the same `.yl-add-item` a product page's Add to Cart is: base price on
             the button, the chosen label beside it, and cart.js adds that option's
             price difference itself (writing base+delta here would apply it
             twice). */
          results.addEventListener("change", (e) => {
            var radio = e.target;
            if (!radio?.matches?.(".quiz-rec-variants input[type='radio']")) return;
            var addBtn = qs(results, ".quiz-rec-add");
            if (!addBtn) return;
            addBtn.setAttribute("data-item-custom1-value", radio.value);
            addBtn.classList.add("yl-add-item");
            var price =
                (parseFloat(addBtn.getAttribute("data-item-price")) || 0) +
                (parseFloat(radio.getAttribute("data-delta")) || 0),
              priceEl = qs(results, ".quiz-rec-price"),
              pointsEl = qs(results, ".pts-val"),
              hint = qs(results, ".quiz-rec-hint"),
              group = qs(results, ".quiz-rec-variants");
            if (priceEl) priceEl.textContent = formatMoney(price);
            if (pointsEl) pointsEl.textContent = String(calcPts(price, 1, getLoyaltyConfig()));
            if (hint) hint.textContent = "";
            if (group) group.classList.remove("is-missing");
            if (activeRoutineUpdater) activeRoutineUpdater();
          });
        }
      };
      wireQuizBody();

      var QUIZ_ADVANCE_MS = 220;
      var quizAdvanceTimer = null;
      quizSection.addEventListener("click", (e) => {
        if (!(e.detail > 0) || Date.now() - quizScreenShownAt < 350) return;
        var card = e.target.closest(".quiz-option-card");
        if (!card) return;
        var stepEl = card.closest(".quiz-step");
        if (!stepEl || stepEl.dataset.stepType === "multi") return;
        clearTimeout(quizAdvanceTimer);
        quizAdvanceTimer = setTimeout(() => {
          advanceQuizFrom(stepEl);
        }, QUIZ_ADVANCE_MS);
      });

      quizSection.addEventListener("change", (e) => {
        var t = e.target;
        if (t?.matches?.(".quiz-option-checkbox")) {
          var stepEl = t.closest(".quiz-step");
          if (t.checked && stepEl) {
            var isExcl = t.dataset.exclusive === "true" || t.value === "none";
            qsa(stepEl, ".quiz-option-checkbox").forEach((cb) => {
              if (cb === t) return;
              var cbExcl = cb.dataset.exclusive === "true" || cb.value === "none";
              if (isExcl || cbExcl) cb.checked = false;
            });
          }
          syncQuizControls();
        } else if (t?.matches?.(".quiz-option-radio")) {
          syncQuizControls();
        }
      });

      quizSection.addEventListener("keydown", (e) => {
        var radio =
          e.key === "Enter" && e.target?.matches?.(".quiz-option-radio") ? e.target : null;
        if (!radio) return;
        e.preventDefault();
        radio.checked = true;
        syncQuizControls();
        advanceQuizFrom(radio.closest(".quiz-step"));
      });

      // Dynamic Step Navigation (works for any number of steps)
      quizSection.addEventListener("click", (e) => {
        var nextBtn = e.target.closest(".quiz-next-step");
        if (nextBtn) {
          var fromStep = nextBtn.closest(".quiz-step");
          var fromIdx = quizStepEls().indexOf(fromStep);
          if (fromIdx !== -1 && !isOptionalStep(fromIdx, fromStep) && quizAnswer(fromIdx) === null)
            return;
          return showQuizStep(byId("quiz-step-" + nextBtn.getAttribute("data-next")));
        }
        var prevBtn = e.target.closest(".quiz-prev-step");
        if (prevBtn) showQuizStep(byId("quiz-step-" + prevBtn.getAttribute("data-prev")));
        else if (e.target.closest("#quiz-submit-btn")) showQuizResults();
      });

      var quizVariantPickerHTML = (p) => qh.quizVariantPickerHTML?.(p, attrEsc, formatMoney) || "";

      // Quiz Submission & Recommendation Calculation
      var showQuizResults = (fromUrl) => {
        quizScreenShownAt = Date.now();
        for (var u = 0; u < quizGroupNames.length; u++) {
          if (!isOptionalStep(u) && quizAnswer(u) === null) {
            showQuizStep(quizStepEls()[u]);
            return;
          }
        }

        var catalog = window.YL_PRODUCTS?.products || [],
          bundles = window.YL_PRODUCTS?.bundles || [];
        var pMap = getProductMap();
        var allItems = catalog.concat(
          bundles.map((b) => {
            var short = (b.productIds || []).some((id) => isOff(pMap.get(id)));
            return Object.assign({}, b, short ? { isBundle: true, stock: 0 } : { isBundle: true });
          })
        );
        if (!allItems.length) return;

        var excl = quizExcludedAllergens();
        if (!fromUrl) root.YL_ALLERGEN_PROFILE?.set?.(excl);
        var scored =
          isArr(quizQuestions) && quizQuestions.length
            ? rankQuizItems(
                quizQuestions,
                quizQuestions.map((_, i) => quizAnswer(i)),
                allItems,
                excl
              )
            : qh.legacyScoreQuizItems?.(allItems, quizSection, isOff) || [];

        var quizParam = encodeQuizParam();
        if (quizParam) qh.syncQuizUrl?.(quizParam);

        var exclLabelList = allergenLabels(excl);
        var quizI18n = { i18nTr: tr, i18nTplAttr, i18nVarsAttr };
        var safetyBarHtml =
          qh.buildSafetyBarHtml?.(exclLabelList, getCheckSvg(), attrEsc, quizI18n) || "";

        var goToAllergenStep = () => {
          var aIdx = allergenStepIdx();
          var steps = quizStepEls();
          if (aIdx !== -1 && steps[aIdx]) showQuizStep(steps[aIdx]);
        };

        var availableScored = scored.filter((r) => r.available);
        var noMatches =
          !availableScored.length || (excl.length > 0 && !availableScored.some((r) => r.score > 0));

        quizStepEls().forEach((el) => {
          el.style.display = "none";
        });

        if (results && noMatches) {
          activeRoutineUpdater = null;
          results.innerHTML =
            qh.buildEmptyStateHtml?.(safetyBarHtml, exclLabelList, attrEsc, quizI18n) || "";
          results.style.display = "block";
          var emptyLang = root.YL_TRANSLATOR?.getCurrentLanguage?.();
          if (emptyLang && emptyLang !== "en")
            root.YL_TRANSLATOR.translateTree?.(results, emptyLang);
          syncQuizControls();
          wireReveal(results);
          focusEl(qs(results, "h3"));
          resetModalScroll();
          byId("quizEditAllergensBtn")?.addEventListener("click", goToAllergenStep);
          byId("quizEditAllergensCta")?.addEventListener("click", goToAllergenStep);
          byId("quizClearAllergensBtn")?.addEventListener("click", () => {
            var aIdx = allergenStepIdx();
            var step = aIdx !== -1 ? quizStepEls()[aIdx] : null;
            if (step) {
              qsa(step, ".quiz-option-checkbox").forEach((cb) => {
                cb.checked = false;
              });
            }
            showQuizResults();
          });
          byId("quizRetakeBtn")?.addEventListener("click", resetQuiz);
          return;
        }

        var match = scored[0] ? scored[0].item : allItems[0];

        var selectedLabels = isArr(quizQuestions)
          ? quizQuestions
              .map((q, i) =>
                q.type === "multi"
                  ? null
                  : q.options?.find((o) => o.value === (quizAnswer(i) ?? q.options?.[0]?.value))
                      ?.label
              )
              .filter(Boolean)
          : [];
        var picks = selectedLabels.join(" / ");
        var rationale =
          selectedLabels.length > 0
            ? "Picked for your answers: " + picks + "."
            : "Picked based on your answers.";

        var quizItemImage = (item) =>
          prodImg(item) ||
          prodImg(item.isBundle && isArr(item.productIds) && pMap.get(item.productIds[0])) ||
          "assets/img/logo.png";
        var itemImage = quizItemImage(match);
        var quizItemHref = (item) =>
          rootAbsLink(item.isBundle ? "shop.html#set-" + item.id : "products/" + item.id + ".html");

        var getRecPrice = (it) => qh.getRecPrice?.(it, pMap, bundlePriceFor) || 0;

        var recPrice = Number(getRecPrice(match)) || 0;
        var loyalty = getLoyaltyConfig();
        var quizPointsBadgeHTML = loyalty.enabled
          ? '<div class="quiz-rec-points"><span class="alt-points-badge"><span aria-hidden="true">' +
            attrEsc(loyalty.emoji) +
            '</span> Earn <span class="pts-val">' +
            calcPts(recPrice, 1, loyalty) +
            "</span> " +
            attrEsc(loyalty.name) +
            "</span></div>"
          : "";

        if (results) {
          var isCardItem = (it) => it.id === "yallternative-gift-card";
          var bundleHasVariantMembers = (it) =>
            it.isBundle &&
            isArr(it.productIds) &&
            it.productIds.some((pid) => pMap.get(pid)?.variants?.options?.length > 0);
          var isDirectAddReady = (it) =>
            !isOff(it) && !isCardItem(it) && !quizNeedsChoice(it) && !bundleHasVariantMembers(it);
          var itemPriceHtml = (it, priceVal) => {
            var isCard = isCardItem(it),
              fl = it.isBundle || isCard ? null : pricePrefixFrom(it);
            return isCard || fl !== null
              ? priceFromHTML(fl !== null ? fl : priceVal)
              : formatMoney(priceVal);
          };
          var itemAddAttrs = (it, priceVal) =>
            qh.itemAddAttrs?.(it, priceVal, { attrEsc, quizItemImage }) || "";

          var isGiftCardMatch = isCardItem(match);
          var matchBundleVariants = bundleHasVariantMembers(match);
          var needsChoice = !isGiftCardMatch && quizNeedsChoice(match);
          var addAttrs = itemAddAttrs(match, recPrice);
          var recCtaHtml = isGiftCardMatch
            ? '<a class="btn btn-primary btn-block" href="' +
              attrEsc(rootAbsLink("shop.html#gift-cards")) +
              '" data-i18n="quiz.chooseGiftCardAmount">' +
              attrEsc(tr("quiz.chooseGiftCardAmount", null, "Choose Gift Card Amount")) +
              "</a>"
            : matchBundleVariants
              ? '<a class="btn btn-primary btn-block" href="' +
                attrEsc(quizItemHref(match)) +
                '"' +
                tpl("tpl.chooseOptionsAdd", { price: formatMoney(recPrice) }) +
                ">Choose Options &amp; Add (" +
                formatMoney(recPrice) +
                ")</a>"
              : '<button type="button" class="btn btn-primary btn-block quiz-rec-add' +
                (needsChoice
                  ? '"' +
                    addAttrs +
                    quizVariantAttrs(match, 1) +
                    ' aria-describedby="quizRecHint" data-i18n="shop.addToCart">' +
                    attrEsc(tr("shop.addToCart", null, "Add to Cart")) +
                    '</button><p class="quiz-rec-hint" id="quizRecHint" role="status"></p>'
                  : ' yl-add-item"' +
                    addAttrs +
                    quizVariantAttrs(match) +
                    ' data-i18n="shop.addToCart">' +
                    attrEsc(tr("shop.addToCart", null, "Add to Cart")) +
                    "</button>");
          var recPriceHtml = itemPriceHtml(match, recPrice);

          var runnerItems = scored
            .filter((r) => r.item !== match && r.score > 0 && !isOff(r.item))
            .slice(0, 2)
            .map((r) => r.item);

          var helperCtx = {
            getRecPrice,
            isDirectAddReady,
            itemAddAttrs,
            quizVariantAttrs,
            attrEsc,
            isCardItem,
            rootAbsLink,
            quizItemHref,
            pictureHTML,
            quizItemImage,
            itemPriceHtml,
            optionDelta,
            isOff,
            isGiftCardMatch,
            matchBundleVariants,
            needsChoice,
            results
          };
          var runnersHtml = qh.buildRunnersHtml?.(runnerItems, helperCtx) || "";
          var getReadyRoutine = () => qh.getReadyRoutine?.(match, runnerItems, helperCtx) || [];

          results.innerHTML =
            '<div class="card quiz-recommended-card reveal"><span class="card-cat" data-i18n="quiz.resultsTitle">' +
            attrEsc(tr("quiz.resultsTitle", null, "Your Apothecary Match")) +
            "</span>" +
            safetyBarHtml +
            '<div class="quiz-rec-main"><div class="quiz-rec-media">' +
            pictureHTML(
              { name: match.name, image: itemImage },
              { single: true, alt: "", width: 160, height: 160, loading: "eager" }
            ) +
            '</div><div class="quiz-rec-info"><h3 class="quiz-rec-name">' +
            (match.isBundle
              ? attrEsc(match.name)
              : '<a href="' + attrEsc(quizItemHref(match)) + '">' + attrEsc(match.name) + "</a>") +
            '</h3><p class="quiz-rec-price">' +
            recPriceHtml +
            '</p></div></div><p class="quiz-rec-blurb">' +
            attrEsc(match.blurb || "") +
            '</p><p class="quiz-rec-rationale"' +
            (selectedLabels.length
              ? ' data-i18n-tpl="tpl.quizPicked" data-i18n-vars="' +
                i18nVarsAttr({ picks: selectedLabels }) +
                '"'
              : ' data-i18n="quiz.pickedFallback"') +
            ">" +
            attrEsc(rationale) +
            "</p>" +
            (needsChoice ? quizVariantPickerHTML(match) : "") +
            quizPointsBadgeHTML +
            recCtaHtml +
            '<a class="quiz-rec-details" href="' +
            attrEsc(quizItemHref(match)) +
            '" data-i18n="quiz.seeFullDetails">' +
            attrEsc(tr("quiz.seeFullDetails", null, "See full details")) +
            "</a>" +
            (runnersHtml
              ? '<div class="quiz-runners"><h4 class="quiz-runners-title" data-i18n="quiz.alsoGoodFit">' +
                attrEsc(tr("quiz.alsoGoodFit", null, "Also a good fit")) +
                '</h4><ul class="quiz-runners-list">' +
                runnersHtml +
                "</ul></div>"
              : "") +
            (qh.buildResultFooterHtml?.(tr("quiz.retake", null, "Take Quiz Again"), attrEsc) || "");

          activeRoutineUpdater =
            qh.wireResultActions?.({
              byId,
              getReadyRoutine,
              formatMoney,
              modal,
              closeQuizModal,
              goToAllergenStep
            }) || null;

          var quizFooter = results && qs(results, ".quiz-result-footer");
          if (
            quizFooter &&
            typeof document !== "undefined" &&
            typeof document.createElement === "function" &&
            typeof quizFooter.insertAdjacentElement === "function"
          ) {
            var quizEmailHost = document.createElement("div");
            quizEmailHost.className = "quiz-email-host";
            var quizEmailBtn = document.createElement("button");
            quizEmailBtn.type = "button";
            quizEmailBtn.id = "quizEmailRoutineBtn";
            quizEmailBtn.className = "btn btn-outline btn-sm";
            quizEmailBtn.setAttribute("data-i18n", "quiz.emailMyRoutine");
            quizEmailBtn.textContent = tr("quiz.emailMyRoutine", null, "Email My Routine");
            quizEmailHost.appendChild(quizEmailBtn);
            quizFooter.insertAdjacentElement("afterend", quizEmailHost);
            quizEmailBtn.addEventListener("click", () => {
              var u = root.YL_UTILS;
              if (!u?.loadModule) return;
              u.loadModule("quiz-email", "YL_QUIZ_EMAIL")
                .then((m) =>
                  m?.toggle?.(quizEmailHost, () => ({
                    productIds: [match.id].concat(runnerItems.map((r) => r.id)).slice(0, 6),
                    excludedAllergens: exclLabelList,
                    routinePath: quizParam ? "/shop.html?quiz=" + quizParam : "/shop.html"
                  }))
                )
                .catch(() => {});
            });
          }

          results.style.display = "block";
          var resLang = root.YL_TRANSLATOR?.getCurrentLanguage?.();
          if (resLang && resLang !== "en") root.YL_TRANSLATOR.translateTree?.(results, resLang);
          syncQuizControls();
          wireReveal(results);
          focusEl(qs(results, "h3") || qs(results, ".card-cat"));
          resetModalScroll();
          if (window.plausible) {
            window.plausible("Quiz Completed", {
              props: { result: match?.id || "unknown" }
            });
          }

          var retakeBtn = byId("quizRetakeBtn");
          retakeBtn && retakeBtn.addEventListener("click", resetQuiz);
        }
      };

      var restoreFromQuizUrl = () => {
        var parsed = qh.parseQuizState?.(window.location?.search, quizQuestions);
        if (!parsed) return;
        if (modal) openQuizModal();
        qh.restoreQuizInputs?.(quizSection, quizGroupNames, parsed, cssAttrEsc);
        showQuizResults(true);
      };

      onLang?.((e) => {
        if (!results || results.style.display !== "block") return;
        var lang = e?.detail?.lang || root.YL_TRANSLATOR?.getCurrentLanguage?.();
        if (lang && root.YL_TRANSLATOR?.translateTree) {
          root.YL_TRANSLATOR.translateTree(results, lang);
          return;
        }
        qsa(results, "[data-i18n]").forEach((el) => {
          var key = el.getAttribute("data-i18n");
          if (key) el.textContent = tr(key, null, el.textContent);
        });
        qsa(results, "[data-i18n-tpl]").forEach((el) => {
          var tplKey = el.getAttribute("data-i18n-tpl");
          if (!tplKey) return;
          var vars = null;
          var rawVars = el.getAttribute("data-i18n-vars");
          if (rawVars) {
            try {
              vars = JSON.parse(rawVars);
            } catch {
              vars = null;
            }
          }
          el.textContent = tr(tplKey, vars, el.textContent);
        });
      });

      /* A reload can bring a checked radio back with it (form restoration);
         start the buttons from what is actually checked. */
      syncQuizControls();
      prefillSavedAllergens();
      restoreFromQuizUrl();

      return { openQuizModal };
    };

    return {
      rankQuizItems,
      initApothecaryQuiz
    };
  };

  root.YL_APOTHECARY_QUIZ = apothecaryQuiz;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = apothecaryQuiz;
  }
})(typeof window !== "undefined" ? window : this);

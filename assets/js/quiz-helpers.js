/* global module */
/** @fileoverview Shop-only Apothecary Quiz helpers: URL state, safety bar, empty state, runner-up rows, and routine cart batch builder. */
((root) => {
  "use strict";

  var isArr = Array.isArray,
    isNum = (v) => typeof v == "number",
    posStock = (it) => isNum(it.stock) && it.stock > 0,
    isOpenOpt = (o) => Boolean(o && !o.soldOut && o.stock !== 0);

  var encodeQuizState = (singleVals, excl) => {
    if (!isArr(singleVals) || !singleVals.length) return null;
    var sorted = isArr(excl) ? excl.filter((k) => k && k !== "none").sort() : [];
    return singleVals.join(".") + (sorted.length ? "~" + sorted.join(",") : "");
  };

  var parseQuizState = (search, quizQuestions) => {
    var raw = search && new URLSearchParams(search).get("quiz");
    if (!raw || !isArr(quizQuestions) || !quizQuestions.length) return null;
    var parts = raw.split("~");
    if (parts.length > 2 || (parts.length === 2 && !parts[1])) return null;
    var singleVals = parts[0] ? parts[0].split(".") : [];
    var allergenVals = parts.length === 2 ? parts[1].split(",") : [];
    if (allergenVals.some((k) => !k) || new Set(allergenVals).size !== allergenVals.length) {
      return null;
    }
    var singleQs = [];
    var multiQ = null;
    quizQuestions.forEach((q, idx) => {
      if (q && q.type === "multi") multiQ = { q, idx };
      else singleQs.push({ q, idx });
    });
    if (
      singleVals.length !== singleQs.length ||
      singleQs.some((s, i) => !s.q?.options?.some((o) => o.value === singleVals[i]))
    )
      return null;
    if (
      allergenVals.length &&
      (!multiQ ||
        !allergenVals.every((k) =>
          (multiQ.q.options || []).some((o) => o.value === k && !o.exclusive && o.value !== "none")
        ))
    )
      return null;
    return { singleQs, singleVals, multiQ, allergenVals };
  };

  var syncQuizUrl = (val) => {
    if (!root.history?.replaceState || !root.location) return;
    try {
      var u = new URL(root.location.href);
      val ? u.searchParams.set("quiz", val) : u.searchParams.delete("quiz");
      root.history.replaceState(null, "", u.pathname + u.search + u.hash);
    } catch {
      /* ignore invalid URL in test stubs */
    }
  };

  var i18nKey = (esc, i, k, fb) =>
      ' data-i18n="quiz.' + k + '">' + esc(i?.i18nTr?.("quiz." + k, null, fb) || fb),
    i18nTpl = (esc, i, k, a) => {
      var v = { allergens: a };
      return (
        i?.i18nTplAttr?.(k, v) ||
        ' data-i18n-tpl="' +
          k +
          '" data-i18n-vars="' +
          (i?.i18nVarsAttr?.(v) || esc(JSON.stringify(v))) +
          '"'
      );
    },
    i18nBtn = (esc, i, cls, id, k, fb) =>
      '<button type="button" class="' +
      cls +
      '" id="' +
      id +
      '"' +
      i18nKey(esc, i, k, fb) +
      "</button>";

  var buildSafetyBarHtml = (exclLabels, checkSvg, attrEsc, i18n) =>
    exclLabels.length
      ? '<div class="quiz-safety-bar" role="status"><span class="quiz-safety-text">' +
        checkSvg +
        "<span" +
        i18nTpl(attrEsc, i18n, "tpl.quizSafe", exclLabels.join(", ")) +
        ">Allergen-Safe Results &middot; Excluding " +
        attrEsc(exclLabels.join(", ")) +
        "</span></span>" +
        i18nBtn(
          attrEsc,
          i18n,
          "quiz-edit-allergens",
          "quizEditAllergensBtn",
          "editAllergens",
          "Edit sensitivities"
        ) +
        "</div>"
      : "";

  var buildEmptyStateHtml = (safetyBarHtml, exclLabels, attrEsc, i18n) => {
    var labels = isArr(exclLabels) ? exclLabels.filter(Boolean) : [],
      joined = labels.join(", ");
    return (
      '<div class="card quiz-recommended-card quiz-empty-state reveal"><span class="card-cat"' +
      i18nKey(attrEsc, i18n, "resultsTitle", "Your Apothecary Match") +
      "</span>" +
      safetyBarHtml +
      '<h3 class="quiz-rec-name" tabindex="-1"' +
      i18nKey(attrEsc, i18n, "emptyTitle", "No matches with those exclusions") +
      '</h3><p class="quiz-empty-copy"><span' +
      (labels.length
        ? i18nTpl(attrEsc, i18n, "tpl.quizEmpty", joined) +
          ">Excluding " +
          attrEsc(joined) +
          " filtered out all matching in-stock items for your answers."
        : i18nKey(
            attrEsc,
            i18n,
            "emptyCopy",
            "No matching in-stock items were found for your answers."
          )) +
      '</span></p><div class="quiz-empty-actions">' +
      i18nBtn(
        attrEsc,
        i18n,
        "btn btn-primary",
        "quizEditAllergensCta",
        "editAllergensCta",
        "Edit Sensitivities"
      ) +
      i18nBtn(
        attrEsc,
        i18n,
        "btn btn-outline",
        "quizClearAllergensBtn",
        "clearAllergens",
        "Clear Filters & View Safe Picks"
      ) +
      "</div>" +
      i18nBtn(
        attrEsc,
        i18n,
        "btn btn-link btn-sm quiz-retake-btn",
        "quizRetakeBtn",
        "retake",
        "Take Quiz Again"
      ) +
      "</div>"
    );
  };

  var getRecPrice = (it, pMap, bundlePriceFor) =>
    isNum(it.price)
      ? it.price
      : isNum(it.bundlePrice)
        ? it.bundlePrice
        : isNum(it.regularPrice)
          ? it.regularPrice
          : isArr(it.productIds)
            ? bundlePriceFor(
                it,
                it.productIds.reduce((s, id) => {
                  var p = pMap.get(id);
                  return s + (p ? p.originalPrice || p.price || 0 : 0);
                }, 0),
                0
              )
            : 0;

  var itemAddAttrs = (it, priceVal, ctx) =>
    ' data-item-id="' +
    ctx.attrEsc(it.isBundle ? "bundle-" + it.id : it.id) +
    '" data-item-name="' +
    ctx.attrEsc(it.name) +
    '" data-item-price="' +
    (Number(priceVal) || 0).toFixed(2) +
    '" data-item-image="' +
    ctx.attrEsc(ctx.quizItemImage(it)) +
    '" data-item-description="' +
    ctx.attrEsc(it.blurb || "") +
    '"' +
    (posStock(it) ? ' data-item-max-quantity="' + it.stock + '"' : "");

  var buildRunnersHtml = (runnerItems, ctx) =>
    runnerItems
      .map((it) => {
        var pVal = Number(ctx.getRecPrice(it)) || 0,
          esc = ctx.attrEsc,
          href = ctx.quizItemHref(it),
          actionHtml = ctx.isDirectAddReady(it)
            ? '<button type="button" class="quiz-runner-add yl-add-item"' +
              itemAddAttrs(it, pVal, ctx) +
              ctx.quizVariantAttrs(it) +
              ">Add to Cart</button>"
            : '<a class="quiz-runner-choose" href="' +
              esc(ctx.isCardItem(it) ? ctx.rootAbsLink("shop.html#gift-cards") : href) +
              '">Choose Options</a>';
        return (
          '<li class="quiz-runner-row"><a class="quiz-runner" href="' +
          esc(href) +
          '">' +
          ctx.pictureHTML(
            { name: it.name, image: ctx.quizItemImage(it) },
            { single: true, alt: "", width: 56, height: 56 }
          ) +
          '<span class="quiz-runner-name">' +
          esc(it.name) +
          '</span><span class="quiz-runner-price">' +
          ctx.itemPriceHtml(it, pVal) +
          "</span></a>" +
          actionHtml +
          "</li>"
        );
      })
      .join("");

  var buildResultFooterHtml = (retakeLabel, attrEsc) =>
    '<button type="button" class="btn btn-outline btn-block quiz-routine-add" id="quizAddRoutineBtn" hidden></button>' +
    '<div class="quiz-result-footer">' +
    '<button type="button" class="btn btn-link btn-sm quiz-share-btn" id="quizShareBtn">Share Result Link</button>' +
    '<span class="quiz-footer-sep" aria-hidden="true">|</span>' +
    '<button type="button" class="btn btn-link btn-sm quiz-retake-btn" id="quizRetakeBtn" data-i18n="quiz.retake">' +
    attrEsc(retakeLabel) +
    "</button></div>" +
    '<p class="quiz-share-status" id="quizShareStatus" role="status" aria-live="polite"></p></div>';

  var wireResultActions = (opts) => {
    var byId = opts.byId,
      routineBtn = byId("quizAddRoutineBtn"),
      updateRoutineBtn = () => {
        if (!routineBtn) return;
        var ready = opts.getReadyRoutine();
        routineBtn.hidden = ready.length < 2;
        if (!routineBtn.hidden) {
          routineBtn.textContent =
            "Add Full Routine (" +
            ready.length +
            " items \u00b7 " +
            opts.formatMoney(ready.reduce((s, x) => s + x.price + (x.variantDelta || 0), 0)) +
            ")";
        }
      };
    updateRoutineBtn();
    routineBtn?.addEventListener("click", () => {
      var ready = opts.getReadyRoutine();
      if (ready.length < 2) return;
      if (opts.modal) opts.modal._ylCartHandoff = true;
      opts.closeQuizModal();
      root.YLCart?.addItems?.(ready);
    });
    byId("quizEditAllergensBtn")?.addEventListener("click", opts.goToAllergenStep);
    byId("quizShareBtn")?.addEventListener("click", () => copyShareLink(byId("quizShareStatus")));
    return updateRoutineBtn;
  };

  var restoreQuizInputs = (quizSection, quizGroupNames, parsed, cssAttrEsc) => {
    var nameSel = (idx) => 'input[name="' + cssAttrEsc(quizGroupNames[idx]) + '"]';
    parsed.singleQs.forEach((entry, i) => {
      var inp = quizSection.querySelector(
        nameSel(entry.idx) + '[value="' + cssAttrEsc(parsed.singleVals[i]) + '"]'
      );
      if (inp) inp.checked = true;
    });
    if (parsed.multiQ) {
      quizSection.querySelectorAll(nameSel(parsed.multiQ.idx)).forEach((cb) => {
        cb.checked = parsed.allergenVals.length
          ? parsed.allergenVals.includes(cb.value)
          : cb.dataset.exclusive === "true" || cb.value === "none";
      });
    }
  };

  var buildCartLine = (it, chosenLabel, ctx) => {
    var openOpts =
        !it.isBundle && isArr(it.variants?.options) ? it.variants.options.filter(isOpenOpt) : [],
      vLabel = chosenLabel || (openOpts.length === 1 ? openOpts[0].label : "");
    return {
      id: it.isBundle ? "bundle-" + it.id : it.id,
      name: it.name,
      price: Number(ctx.getRecPrice(it)) || 0,
      image: ctx.quizItemImage(it),
      category: it.isBundle ? "bundles" : it.category || "",
      variantName: vLabel && it.variants?.name ? it.variants.name : "",
      variantLabel: vLabel,
      variantDelta: vLabel ? ctx.optionDelta(it, vLabel) : 0,
      maxQty: posStock(it) ? it.stock : null,
      qty: 1
    };
  };

  var getReadyRoutine = (match, runnerItems, ctx) => {
    var list = [],
      seen = new Set(),
      pushItem = (it, chosenLabel) => {
        var line = buildCartLine(it, chosenLabel, ctx);
        if (!seen.has(line.id)) {
          seen.add(line.id);
          list.push(line);
        }
      };
    if (!ctx.isOff(match) && !ctx.isGiftCardMatch && !ctx.matchBundleVariants) {
      var pick = ctx.needsChoice
        ? ctx.results.querySelector(".quiz-rec-variants input[type='radio']:checked")
        : null;
      if (!ctx.needsChoice || pick) pushItem(match, pick ? pick.value : "");
    }
    runnerItems.forEach((it) => ctx.isDirectAddReady(it) && pushItem(it, ""));
    return list;
  };

  var copyShareLink = (statusEl) => {
    var url = root.location?.href || "",
      set = (m) => statusEl && (statusEl.textContent = m);
    if (root.navigator?.clipboard?.writeText) {
      root.navigator.clipboard.writeText(url).then(
        () => set("Result link copied!"),
        () => set(url)
      );
    } else set(url);
  };

  var quizVariantPickerHTML = (p, attrEsc, formatMoney) => {
    var v = p.variants,
      hasPriceSpread = v.options.some((o) => +o?.priceDelta);
    return (
      '<fieldset class="pdp-variant-group quiz-rec-variants"><legend>' +
      attrEsc(v.name || "Option") +
      "</legend>" +
      v.options
        .map((o, i) => {
          var delta = +o.priceDelta || 0,
            out = !isOpenOpt(o),
            id = "quizRecVariant" + i,
            lbl = attrEsc(o.label);
          return (
            '<label class="pdp-variant-option' +
            (out ? " is-sold-out" : "") +
            '" for="' +
            id +
            '"><input type="radio" name="quizRecVariant" id="' +
            id +
            '" value="' +
            lbl +
            '" data-delta="' +
            delta +
            '"' +
            (out ? " disabled" : "") +
            "><span>" +
            lbl +
            (out
              ? " <small>sold out</small>"
              : hasPriceSpread
                ? ' <small class="pdp-variant-price">&middot; ' +
                  formatMoney(p.price + delta) +
                  "</small>"
                : "") +
            "</span></label>"
          );
        })
        .join("") +
      "</fieldset>"
    );
  };

  var legacyScoreQuizItems = (allItems, quizSection, isOff) => {
    var qv = (n, d) =>
        quizSection.querySelector('input[name="quiz-' + n + '"]:checked')?.value || d,
      v = qv("vibe", "gothic-calm"),
      n = qv("need", "hydration"),
      t = qv("intent", "treat-myself");
    return allItems
      .map((it) => {
        var id = it.id,
          c = it.category,
          off = isOff(it),
          hit = (m, k, s) => m === k && s.split(" ").some((x) => x === id || x === c),
          score =
            (hit(v, "gothic-calm", "sleep-salve lavender-soak bath-tea night-ritual-set") ||
            hit(v, "ritual-rest", "shea-butter bath-tea cleansing-spray night-ritual-set") ||
            hit(
              v,
              "hexing-energy",
              "protection-keychain shimmer-oil porch-sweep-spray pride-set"
            ) ||
            hit(v, "daily-soothe", "frankincense-salve miracle-balm hand-scrub bug-spray")
              ? 5
              : 0) +
            (hit(n, "hydration", "salves body") ||
            hit(n, "muscle-soak", "soaks sleep-salve") ||
            hit(n, "herbal-salve", "salves bug-spray") ||
            hit(n, "apparel-lifestyle", "apparel potions ritual")
              ? 4
              : 0) +
            (t === "gift-bestie" &&
            (it.isBundle || id === "yallternative-gift-card" || id === "protection-keychain")
              ? 6
              : 0) +
            (hit(t, "ritual-bath", "soaks bath-tea cleansing-spray") ? 5 : 0) +
            (t === "treat-myself" && (id === "shimmer-oil" || it.featured) ? 3 : 0) -
            (off ? 20 : 0);
        return { item: it, score, fitsPurpose: 0, available: off ? 0 : 1 };
      })
      .sort((x, y) => y.score - x.score);
  };

  var api = {
    encodeQuizState,
    parseQuizState,
    syncQuizUrl,
    buildSafetyBarHtml,
    buildEmptyStateHtml,
    getRecPrice,
    itemAddAttrs,
    buildRunnersHtml,
    buildResultFooterHtml,
    wireResultActions,
    restoreQuizInputs,
    buildCartLine,
    getReadyRoutine,
    copyShareLink,
    quizVariantPickerHTML,
    legacyScoreQuizItems
  };

  root.YL_QUIZ_HELPERS = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : this);

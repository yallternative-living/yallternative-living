/* global module */
/** @fileoverview Shop-only Apothecary Quiz helpers: URL state, safety bar, empty state, runner-up rows, and routine cart batch builder. */
((root) => {
  "use strict";

  var isArr = Array.isArray;

  var encodeQuizState = (singleVals, excl) => {
    if (!isArr(singleVals) || !singleVals.length) return null;
    var sorted = isArr(excl)
      ? excl
          .filter((k) => k && k !== "none")
          .slice()
          .sort()
      : [];
    return singleVals.join(".") + (sorted.length ? "~" + sorted.join(",") : "");
  };

  var parseQuizState = (search, quizQuestions) => {
    var raw = search && new URLSearchParams(search).get("quiz");
    if (!raw || !isArr(quizQuestions) || !quizQuestions.length) return null;
    var parts = raw.split("~");
    if (parts.length > 2) return null;
    var singleVals = parts[0] ? parts[0].split(".") : [];
    var allergenVals = parts[1] ? parts[1].split(",").filter(Boolean) : [];
    var singleQs = [];
    var multiQ = null;
    quizQuestions.forEach((q, idx) => {
      if (q && q.type === "multi") multiQ = { q, idx };
      else singleQs.push({ q, idx });
    });
    if (singleVals.length !== singleQs.length) return null;
    for (var i = 0; i < singleQs.length; i++) {
      if (!singleQs[i].q?.options?.some((o) => o.value === singleVals[i])) return null;
    }
    if (allergenVals.length) {
      if (!multiQ) return null;
      var validExcl = new Set(
        (multiQ.q.options || [])
          .filter((o) => !o.exclusive && o.value !== "none")
          .map((o) => o.value)
      );
      if (!allergenVals.every((k) => validExcl.has(k))) return null;
    }
    return { singleQs, singleVals, multiQ, allergenVals };
  };

  var syncQuizUrl = (val) => {
    if (!root.history?.replaceState || !root.location) return;
    try {
      var u = new URL(root.location.href);
      if (val) u.searchParams.set("quiz", val);
      else u.searchParams.delete("quiz");
      root.history.replaceState(null, "", u.pathname + u.search + u.hash);
    } catch {
      /* ignore invalid URL in test stubs */
    }
  };

  var buildSafetyBarHtml = (exclLabels, checkSvg, attrEsc) =>
    exclLabels.length
      ? '<div class="quiz-safety-bar" role="status"><span class="quiz-safety-text">' +
        checkSvg +
        " Allergen-Safe Results &middot; Excluding " +
        attrEsc(exclLabels.join(", ")) +
        '</span><button type="button" class="quiz-edit-allergens" id="quizEditAllergensBtn">Edit sensitivities</button></div>'
      : "";

  var buildEmptyStateHtml = (safetyBarHtml, exclLabels, attrEsc) =>
    '<div class="card quiz-recommended-card quiz-empty-state reveal"><span class="card-cat">Your Apothecary Match</span>' +
    safetyBarHtml +
    '<h3 class="quiz-rec-name" tabindex="-1">No matches with those exclusions</h3>' +
    '<p class="quiz-empty-copy">Excluding ' +
    attrEsc(exclLabels.join(", ")) +
    " filtered out all matching in-stock items for your answers.</p>" +
    '<div class="quiz-empty-actions">' +
    '<button type="button" class="btn btn-primary" id="quizEditAllergensCta">Edit Sensitivities</button>' +
    '<button type="button" class="btn btn-outline" id="quizClearAllergensBtn">Clear Filters &amp; View Safe Picks</button>' +
    "</div>" +
    '<button type="button" class="btn btn-link btn-sm quiz-retake-btn" id="quizRetakeBtn">Take Quiz Again</button></div>';

  var buildRunnersHtml = (runnerItems, ctx) =>
    runnerItems
      .map((it) => {
        var pVal = Number(ctx.getRecPrice(it)) || 0;
        var ready = ctx.isDirectAddReady(it);
        var actionHtml = ready
          ? '<button type="button" class="quiz-runner-add yl-add-item"' +
            ctx.itemAddAttrs(it, pVal) +
            ctx.quizVariantAttrs(it) +
            ">Add to Cart</button>"
          : '<a class="quiz-runner-choose" href="' +
            ctx.attrEsc(
              ctx.isCardItem(it) ? ctx.rootAbsLink("shop.html#gift-cards") : ctx.quizItemHref(it)
            ) +
            '">Choose Options</a>';
        return (
          '<li class="quiz-runner-row"><a class="quiz-runner" href="' +
          ctx.attrEsc(ctx.quizItemHref(it)) +
          '">' +
          ctx.pictureHTML(
            { name: it.name, image: ctx.quizItemImage(it) },
            { single: true, alt: "", width: 56, height: 56 }
          ) +
          '<span class="quiz-runner-name">' +
          ctx.attrEsc(it.name) +
          '</span><span class="quiz-runner-price">' +
          ctx.itemPriceHtml(it, pVal) +
          "</span></a>" +
          actionHtml +
          "</li>"
        );
      })
      .join("");

  var buildCartLine = (it, chosenLabel, ctx) => {
    var basePrice = Number(ctx.getRecPrice(it)) || 0;
    var openOpts =
      !it.isBundle && isArr(it.variants?.options)
        ? it.variants.options.filter((o) => o && !o.soldOut)
        : [];
    var vLabel = chosenLabel || (openOpts.length === 1 ? openOpts[0].label : "");
    var vDelta = vLabel ? ctx.optionDelta(it, vLabel) : 0;
    return {
      id: it.isBundle ? "bundle-" + it.id : it.id,
      name: it.name,
      price: basePrice,
      image: ctx.quizItemImage(it),
      category: it.isBundle ? "bundles" : it.category || "",
      variantName: vLabel && it.variants?.name ? it.variants.name : "",
      variantLabel: vLabel,
      variantDelta: vDelta,
      maxQty: typeof it.stock == "number" && it.stock > 0 ? it.stock : null,
      qty: 1
    };
  };

  var getReadyRoutine = (match, runnerItems, ctx) => {
    var list = [];
    var seen = new Set();
    var pushItem = (it, chosenLabel) => {
      var line = buildCartLine(it, chosenLabel, ctx);
      if (!seen.has(line.id)) {
        seen.add(line.id);
        list.push(line);
      }
    };
    if (!ctx.isOff(match) && !ctx.isGiftCardMatch && !ctx.matchBundleVariants) {
      var pickedRadio = ctx.needsChoice
        ? ctx.results.querySelector(".quiz-rec-variants input[type='radio']:checked")
        : null;
      if (!ctx.needsChoice || pickedRadio) {
        pushItem(match, pickedRadio ? pickedRadio.value : "");
      }
    }
    runnerItems.forEach((it) => {
      if (ctx.isDirectAddReady(it)) pushItem(it, "");
    });
    return list;
  };

  var copyShareLink = (statusEl) => {
    var url = root.location?.href || "";
    var done = () => {
      if (statusEl) statusEl.textContent = "Result link copied!";
    };
    if (root.navigator?.clipboard?.writeText) {
      root.navigator.clipboard.writeText(url).then(done, () => {
        if (statusEl) statusEl.textContent = url;
      });
    } else if (statusEl) {
      statusEl.textContent = url;
    }
  };

  var quizVariantPickerHTML = (p, attrEsc, formatMoney) => {
    var v = p.variants;
    var hasPriceSpread = v.options.some((o) => (Number(o?.priceDelta) || 0) !== 0);
    var pills = v.options
      .map((o, i) => {
        var delta = +o.priceDelta || 0;
        var id = "quizRecVariant" + i;
        return (
          '<label class="pdp-variant-option' +
          (o.soldOut ? " is-sold-out" : "") +
          '" for="' +
          id +
          '"><input type="radio" name="quizRecVariant" id="' +
          id +
          '" value="' +
          attrEsc(o.label) +
          '" data-delta="' +
          delta +
          '"' +
          (o.soldOut ? " disabled" : "") +
          "><span>" +
          attrEsc(o.label) +
          (o.soldOut
            ? " <small>sold out</small>"
            : hasPriceSpread
              ? ' <small class="pdp-variant-price">&middot; ' +
                formatMoney(p.price + delta) +
                "</small>"
              : "") +
          "</span></label>"
        );
      })
      .join("");
    return (
      '<fieldset class="pdp-variant-group quiz-rec-variants"><legend>' +
      attrEsc(v.name || "Option") +
      "</legend>" +
      pills +
      "</fieldset>"
    );
  };

  var legacyScoreQuizItems = (allItems, quizSection, isOff) => {
    var qv = (n, d) =>
      quizSection.querySelector('input[name="quiz-' + n + '"]:checked')?.value || d;
    var v = qv("vibe", "gothic-calm"),
      n = qv("need", "hydration"),
      t = qv("intent", "treat-myself");
    return allItems
      .map((it) => {
        var id = it.id,
          c = it.category,
          hit = (m, k, s) => {
            var xs = s.split(" ");
            return m === k && (xs.includes(id) || xs.includes(c));
          },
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
            (isOff(it) ? 20 : 0);
        return { item: it, score, fitsPurpose: 0, available: isOff(it) ? 0 : 1 };
      })
      .sort((x, y) => y.score - x.score);
  };

  var api = {
    encodeQuizState,
    parseQuizState,
    syncQuizUrl,
    buildSafetyBarHtml,
    buildEmptyStateHtml,
    buildRunnersHtml,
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

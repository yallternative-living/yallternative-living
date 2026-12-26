/* global module */
/**
 * @fileoverview The tools only the shop page has: the build-your-own box, the
 * quiz, and the reader for shared cart links. They lived in main.js and cart.js,
 * which every page downloads, until those files outgrew their budgets
 * (scripts/perf-budget-check.js); no other page has the markup they need.
 *
 * shop.html loads this as a plain deferred <script> BEFORE main.js. It
 * publishes window.YL_SHOP_TOOLS (called once by main.js to initialise the
 * custom box and quiz) and window.YL_SHARED_CART (used by cart.js to read
 * shared cart links). In Node (the unit tests) both are imported from this
 * module (`require()` / `.sharedCart`), the same arrangement as markdown.js.
 */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var byId = (id) => document.getElementById(id);
  var qs = (el, sel) => el.querySelector(sel);
  var on = (el, ev, fn) => el.addEventListener(ev, fn);

  var imgItemSrc = (item) => {
    if (typeof item === "string") return item.trim();
    if (typeof item?.photo === "string") return item.photo.trim();
    return "";
  };

  var optionDelta = (p, label) => {
    var opts = label && p?.variants?.options;
    var opt = isArr(opts) ? opts.find((o) => o && !o.soldOut && o.label === label) : null;
    return typeof opt?.priceDelta === "number" ? opt.priceDelta : 0;
  };

  function shopTools({
    attrEsc,
    cssAttrEsc,
    i18nVarsAttr,
    formatMoney,
    pictureHTML,
    wireReveal,
    rootAbsLink,
    pricePrefixFrom,
    priceFromHTML,
    getProductMap,
    bundlePriceFor,
    getLoyaltyConfig,
    quizParamName,
    onStockChange
  }) {
    var initCustomBox = () => {
      var section = byId("custom-box-section");
      var card = byId("customBoxCard");
      if (!section || !card) return;

      var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      var data = window.YL_PRODUCTS || {};
      var cfg = (data.shop && data.shop.customBox) || null;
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
      var boxOptions = (p) => {
        var opts = isArr(p?.variants?.options) ? p.variants.options : [];
        return opts.filter((o) => typeof o?.label === "string" && o.label);
      };
      var boxOpenOptions = (p) => {
        return boxOptions(p).filter((o) => !o.soldOut);
      };
      var hasVariants = (p) => {
        return !!(isArr(p?.variants?.options) && p.variants.options.length);
      };
      var eligibleNow = () => {
        return (data.products || []).filter((p) => {
          if (p.comingSoon || p.inStock === false || p.stock === 0) return false;
          if (p.id === "yallternative-gift-card") return false;
          if (hasVariants(p) && !boxOpenOptions(p).length) return false;
          return !eligibleCats.length || eligibleCats.includes(p.category);
        });
      };
      var eligible = eligibleNow();
      if (eligible.length < minItems) {
        section.hidden = true;
        return;
      }
      section.hidden = false;

      var chosen = [];
      // productId -> the option label picked for it (scent, blend or size).
      var choices = {};
      var eligibleMap = new Map(eligible.map((x) => [x.id, x]));

      var loc = window.location || {};
      var sid = loc.search && new URLSearchParams(loc.search).get("box");
      if (sid && eligibleMap.has(sid)) chosen.push(sid);

      var formatDelta = (d) => {
        var n = Number(d) || 0;
        return n
          ? " (" + (n > 0 ? "+" : "-") + formatMoney(Math.abs(n)).replace(/\.00$/, "") + ")"
          : "";
      };
      var fullPrice = () => {
        return chosen.reduce((sum, id) => {
          var p = eligibleMap.get(id);
          if (!p) return sum;
          var open = boxOpenOptions(p);
          return (
            sum +
            Math.max(
              0,
              (Number(p.price) || 0) +
                optionDelta(p, open.length === 1 ? open[0].label : choices[id])
            )
          );
        }, 0);
      };
      var boxPrice = () => {
        return Math.round(fullPrice() * (1 - pct / 100) * 100) / 100;
      };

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
            if (open.length === 1) {
              return (
                '<p class="custom-box-choice-fixed">' +
                attrEsc(p.name) +
                " \u2014 " +
                attrEsc(variantName) +
                ": <strong>" +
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
              '<legend class="bundle-variant-label" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
              i18nVarsAttr({ product: p.name, variant: variantName }) +
              '">' +
              attrEsc(p.name) +
              " \u2014 " +
              attrEsc(variantName) +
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

      /* The first chosen product still waiting on a pick, or null. */
      var missingChoice = () => {
        for (var i = 0; i < chosen.length; i++) {
          var p = eligibleMap.get(chosen[i]);
          if (!hasVariants(p) || boxOpenOptions(p).length === 1) continue;
          var picked = choices[p.id];
          var ok = boxOpenOptions(p).some((o) => o.label === picked);
          if (!ok) return p;
        }
        return null;
      };

      /* Every pick that goes on the cart line, single-option members included. */
      var boxChoices = () => {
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
        var count = chosen.length;
        var full = fullPrice();
        var discounted = boxPrice();
        var saving = Math.round((full - discounted) * 100) / 100;
        if (!count) {
          return (
            '<span class="custom-box-empty-msg">Nothing picked yet. Select at least ' +
            minItems +
            " items to unlock discount.</span>"
          );
        }
        return (
          '<span class="custom-box-count-pill">' +
          count +
          " of " +
          maxItems +
          " chosen</span> " +
          (count >= minItems
            ? '<span class="custom-box-price-tag"><s class="custom-box-full-price">' +
              formatMoney(full) +
              "</s> <strong>" +
              formatMoney(discounted) +
              "</strong></span>" +
              (saving > 0
                ? ' <span class="custom-box-saving">Save ' +
                  formatMoney(saving) +
                  " (" +
                  pct +
                  "% off)</span>"
                : "")
            : '<span class="custom-box-price-tag"><strong>' +
              formatMoney(full) +
              "</strong></span>" +
              ' <span class="custom-box-saving">Pick ' +
              (minItems - count) +
              " more to unlock " +
              pct +
              "% off</span>")
        );
      };

      var render = () => {
        var count = chosen.length;
        var ready = count >= minItems && count <= maxItems;
        var chosenSet = new Set(chosen);

        // Build slot visualizer items
        var trackerHtml = "";
        for (var s = 0; s < maxItems; s++) {
          var isFilled = s < count;
          var isRequired = s < minItems;
          if (isFilled) {
            var chosenId = chosen[s];
            var chosenProd = eligibleMap.get(chosenId);
            var itemThumb =
              (chosenProd &&
                (chosenProd.image || (chosenProd.images && imgItemSrc(chosenProd.images[0])))) ||
              "";
            trackerHtml +=
              '<span class="custom-box-slot is-filled">' +
              (itemThumb
                ? pictureHTML(chosenProd || { image: itemThumb }, {
                    imagePath: itemThumb,
                    alt: "",
                    single: true,
                    width: 20,
                    height: 20
                  }) + " "
                : '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg> ') +
              attrEsc(chosenProd ? chosenProd.name.split(" ")[0] : "Item") +
              "</span>";
          } else {
            trackerHtml +=
              '<span class="custom-box-slot' +
              (isRequired ? " is-required" : " is-optional") +
              '">' +
              (isRequired ? "+ Item " + (s + 1) : "+ Optional") +
              "</span>";
          }
        }

        card.innerHTML =
          '<div class="custom-box-head">' +
          '<span class="eyebrow custom-box-badge">Build Your Own Box</span>' +
          '<h2 id="customBoxHeading">Pick &amp; Mix Your Box</h2>' +
          '<p class="muted">Choose any ' +
          minItems +
          (maxItems > minItems ? "&ndash;" + maxItems : "") +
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
          "</div>" +
          '<ul class="custom-box-options" aria-labelledby="customBoxHeading">' +
          eligible
            .map((p) => {
              var isOn = chosenSet.has(p.id);
              var atLimit = !isOn && count >= maxItems;
              var imgUrl = p.image || (p.images && imgItemSrc(p.images[0])) || "";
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
                /* These render at 46-48 CSS px. A bare <img src="*.jpg">
                   pulled the 1000-1450px original for every one of the
                   twelve options (live audit H5); pictureHTML's `single`
                   mode serves the smallest AVIF/WebP variant in the
                   manifest instead -- tens of KB rather than hundreds. */
                (imgUrl
                  ? pictureHTML(p, {
                      imagePath: imgUrl,
                      alt: "",
                      single: true,
                      width: 48,
                      height: 48
                    })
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
                '<span class="custom-box-option-price">' +
                formatMoney(p.price) +
                "</span>" +
                '<div class="custom-box-checkbox-wrap">' +
                '<input type="checkbox" id="' +
                boxItemId +
                '" name="custom_box_items" value="' +
                attrEsc(p.id) +
                '" aria-label="Include ' +
                attrEsc(p.name) +
                '"' +
                (isOn ? " checked" : "") +
                (atLimit ? " disabled" : "") +
                ">" +
                '<span class="custom-box-check-badge" aria-hidden="true">' +
                '<svg class="yl-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>' +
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
          '<button type="button" class="btn btn-primary custom-box-btn' +
          (ready ? " is-ready" : "") +
          '" id="customBoxAdd"' +
          (ready ? "" : ' disabled aria-disabled="true"') +
          '><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg> Add Box to Cart</button>' +
          "</div>";
      };

      on(card, "change", (e) => {
        var pick = e.target.closest(".custom-box-choice-radio");
        if (pick && pick.checked) {
          // Update summary prices in place without re-rendering the card so
          // keyboard focus stays on the radio pill and role="status" announces it.
          var pid = pick.getAttribute("data-product-id");
          choices[pid] = pick.value;
          var grp = pick.closest(".custom-box-choice-group");
          if (grp) grp.classList.remove("is-missing");
          var summary = qs(card, ".custom-box-summary");
          if (summary) summary.innerHTML = summaryHTML();
          var pickErr = qs(card, ".custom-box-choice-error");
          if (pickErr && !missingChoice()) {
            pickErr.textContent = "";
            pickErr.hidden = true;
          }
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
        if (again) again.focus();
      });

      on(card, "click", (e) => {
        if (!e.target.closest("#customBoxAdd")) return;
        if (chosen.length < minItems || chosen.length > maxItems) return;
        if (!window.YLCart || typeof window.YLCart.addCustomBox !== "function") return;
        var waiting = missingChoice();
        if (waiting) {
          /* Refuse and say which pick is outstanding, as Add Set does. */
          var err = qs(card, ".custom-box-choice-error");
          var grp = qs(
            card,
            '.custom-box-choice-group[data-product-id="' + cssAttrEsc(waiting.id) + '"]'
          );
          card.querySelectorAll(".custom-box-choice-group").forEach(function (g) {
            var id = g.getAttribute("data-product-id");
            g.classList.toggle("is-missing", !choices[id]);
          });
          if (err) {
            err.textContent =
              "Choose " +
              waiting.name +
              " \u2014 " +
              (waiting.variants.name || "an option") +
              " before adding this box.";
            err.hidden = false;
          }
          var firstRadio = grp && grp.querySelector('input[type="radio"]:not(:disabled)');
          if (firstRadio) firstRadio.focus();
          return;
        }
        var added = window.YLCart.addCustomBox({
          productIds: chosen.slice(),
          price: boxPrice(),
          count: chosen.length,
          choices: boxChoices()
        });
        if (added === false) return;
        chosen = [];
        choices = {};
        render();
      });

      /* The live count lands after the list is drawn. A product that has just
         sold out used to stay tickable, and a box holding it vanished on its
         way to the cart (live audit 2026-12-11). */
      onStockChange(() => {
        eligible = eligibleNow();
        section.hidden = eligible.length < minItems;
        eligibleMap = new Map(eligible.map((x) => [x.id, x]));
        chosen = chosen.filter((id) => eligibleMap.has(id));
        var focused = card.contains(document.activeElement) ? document.activeElement.id : "";
        render();
        var again = focused && byId(focused);
        if (again) again.focus({ preventScroll: true });
      });

      render();
      if (loc.hash === "#custom-box-section" && section.scrollIntoView) {
        section.scrollIntoView();
      }
    };

    /**
     * Scores every catalogue item against the shopper's quiz answers and sorts
     * them best first. Pure: no DOM, so scripts/quiz-outcomes.test.js can walk
     * every answer combination of the shipped quiz through the code the shop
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
    var rankQuizItems = (questions, answers, items) => {
      var chosen = questions.map((q, qIdx) => {
        var given = answers ? answers[qIdx] : null;
        var val =
          given !== null && given !== undefined
            ? given
            : q.options && q.options[0]
              ? q.options[0].value
              : null;
        return (q.options && q.options.find((o) => o.value === val)) || null;
      });
      var scored = items.map((item) => {
        var score = 0;
        var fitsPurpose = 0;
        chosen.forEach((opt, qIdx) => {
          if (!opt) return;
          var hasWeight = typeof opt.scoreWeight === "number";
          var weight = hasWeight ? opt.scoreWeight : 5;
          var fit = 0;
          /* Products and gift sets an answer names. They are two lists because
             the CMS picks them from two places (the product catalogue, and the
             gift bundles under Shop & Catalog Settings); a set id in the
             products list still counts, as it always has. */
          if (
            (isArr(opt.recommendedProductIds) && opt.recommendedProductIds.includes(item.id)) ||
            (isArr(opt.recommendedBundleIds) && opt.recommendedBundleIds.includes(item.id))
          ) {
            fit = Math.max(fit, weight);
          }
          if (isArr(opt.categories) && opt.categories.includes(item.category)) {
            fit = Math.max(fit, weight);
          }
          /* "Also suggest gift bundles" (admin/config.yml) means the gift
             SETS. The gift card and the keychain used to be hard-wired in
             here too; an answer that wants them lists them by id. */
          if (opt.matchBundles && item.isBundle) fit = Math.max(fit, hasWeight ? weight : 6);
          /* `item.featured` alone, never a hardcoded id: the CMS owns which
             product is featured. A gift card is the one exception. It is
             featured for the homepage, not as a self-care pick, so "also
             suggest featured products" never suggests one: nobody treats
             themself to a gift card. An answer that wants it lists it by id. */
          if (opt.matchFeatured && item.featured && item.category !== "gift-cards") {
            fit = Math.max(fit, hasWeight ? weight : 3);
          }
          score += fit;
          // The last question is the shopper's purpose; it breaks a tie.
          if (fit > 0 && qIdx === chosen.length - 1) fitsPurpose = 1;
        });
        return {
          item: item,
          score: score,
          fitsPurpose: fitsPurpose,
          available: item.comingSoon || item.stock === 0 ? 0 : 1
        };
      });
      /* What cannot be bought today sorts after everything that can, whatever
         the weights. It used to lose 20 points instead, which only held while
         no three answers could add up to more than that; the CMS sets the
         weights. Then equal scores go to the item that fits the purpose
         answered last; the sort is stable, so what is still tied keeps
         catalogue order (products before sets). */
      scored.sort(
        (x, y) => y.available - x.available || y.score - x.score || y.fitsPurpose - x.fitsPurpose
      );
      return scored;
    };

    var initApothecaryQuiz = () => {
      var quizSection = byId("apothecary-quiz-section");
      if (!quizSection) return;

      var modal = byId("apothecary-quiz-modal");
      var openBtn = byId("open-apothecary-quiz-btn");
      var closeBtn = byId("close-apothecary-quiz-modal");

      var openQuizModal = () => {
        if (typeof modal.showModal === "function") {
          modal.showModal();
        } else {
          modal.setAttribute("open", "true");
        }
      };
      var closeQuizModal = () => {
        if (!modal) return;
        if (typeof modal.close === "function") modal.close();
        else modal.removeAttribute("open");
      };
      if (openBtn && modal) {
        on(openBtn, "click", openQuizModal);
      }
      /* The link above the product grid. It is a real link to the quiz banner
         (30 phone screens down), which is what it stays without this script;
         with it, the quiz opens where the shopper already is. */
      var entryLink = byId("shop-quiz-entry-link");
      if (entryLink && modal) {
        on(entryLink, "click", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          var filterSheet = byId("shopFilterSheet");
          if (filterSheet?.open && typeof filterSheet.close === "function") {
            filterSheet.close();
          }
          openQuizModal();
        });
      }
      if (closeBtn && modal) {
        on(closeBtn, "click", closeQuizModal);
      }
      if (modal) {
        on(modal, "click", (e) => {
          if (e.target === modal) {
            if (typeof modal.close === "function") modal.close();
            else modal.removeAttribute("open");
          }
        });
      }

      var quizCfg = (window.YL_CONTENT && window.YL_CONTENT.quiz) || null;
      var quizQuestions = (quizCfg && (quizCfg.questions || quizCfg.steps)) || null;

      /* A recommendation that is only sold as a size/scent/blend must carry a
         variant or the Worker refuses the whole checkout (verify-B C-1): give
         the add button the product's first available option, the same default
         its own page pre-selects, in the attribute shape cart.js reads. */
      /* True when a single product has more than one option still on sale:
         the shopper has to choose, and does so on the result itself (see
         quizVariantPickerHTML). */
      var quizNeedsChoice = (p) => {
        if (!p || p.isBundle) return false;
        var opts = p.variants && isArr(p.variants.options) ? p.variants.options : [];
        return opts.filter((o) => o && !o.soldOut).length > 1;
      };

      var quizVariantAttrs = (p) => {
        var v = p?.variants;
        if (!v || !isArr(v.options) || !v.options.length) return "";
        var open = v.options.filter((o) => o && !o.soldOut);
        if (!open.length) return "";
        var optionsStr = open
          .map((o) => {
            var d = Number(o.priceDelta) || 0;
            return o.label + "[" + (d >= 0 ? "+" : "-") + Math.abs(d).toFixed(2) + "]";
          })
          .join("|");
        return (
          ' data-item-custom1-name="' +
          attrEsc(v.name || "Option") +
          '" data-item-custom1-options="' +
          attrEsc(optionsStr) +
          '" data-item-custom1-value="' +
          attrEsc(open[0].label) +
          '"'
        );
      };
      var results = byId("quiz-results-container");
      var resetBtn = byId("start-apothecary-quiz-btn");

      /* One radio-group name per question, in screen order: screen N holds
         question N. With no questions in the CMS the three shipped names stand
         in, the same fallback the scorer below has. */
      var quizGroupNames =
        isArr(quizQuestions) && quizQuestions.length
          ? quizQuestions.map(quizParamName)
          : ["quiz-vibe", "quiz-need", "quiz-intent"];

      var quizStepEls = () => {
        return Array.from(quizSection.querySelectorAll(".quiz-step"));
      };

      /* The answer given to question `idx`, or null. No answer ships checked,
         so null really does mean "not answered yet". */
      var quizAnswer = (idx) => {
        var name = quizGroupNames[idx];
        if (!name) return null;
        var checked = qs(quizSection, 'input[name="' + cssAttrEsc(name) + '"]:checked');
        return checked ? checked.value : null;
      };

      var quizResultsShown = () => {
        return !!(results?.style.display === "block");
      };

      /* Next / Find My Match appear once their question has an answer: they are
         the keyboard path, and the way forward for someone who came Back. Reset
         appears once there is an answer to throw away, and steps aside on the
         result, where "Take Quiz Again" is the same button. */
      var syncQuizControls = () => {
        var anyAnswer = false;
        quizStepEls().forEach((stepEl, idx) => {
          var answered = quizAnswer(idx) !== null;
          if (answered) anyAnswer = true;
          var forward = qs(stepEl, ".quiz-forward");
          if (forward) forward.hidden = !answered;
        });
        if (resetBtn) resetBtn.hidden = !anyAnswer || quizResultsShown();
      };

      /* Shows one question and moves focus to its heading, which is what tells
         a screen reader "Step 2 of 3: ..." (the options below are a radiogroup
         named by that same heading). */
      /* A tap on an answer moves the quiz on 220ms later, and the next screen
         arrives under the same finger: a double tap answered a question the
         shopper had never seen, and on the last question it landed on the
         result's "24 oz · $18" size and chose it for them. For a moment after
         a screen changes, pointer taps on an answer or on the result do
         nothing. Back, Next, Reset and Close are never held back, and neither
         is the keyboard (detail 0). */
      var QUIZ_SETTLE_MS = 350;
      var quizScreenShownAt = 0;
      var quizSettling = () => {
        return Date.now() - quizScreenShownAt < QUIZ_SETTLE_MS;
      };
      /* Capture phase: stops the tap before the size pill is checked and
         before the cart's own document listener sees an Add to Cart. */
      on(
        quizSection,
        "click",
        (e) => {
          if (!(e.detail > 0) || !quizSettling()) return;
          var hit = e.target && typeof e.target.closest === "function" ? e.target : null;
          if (!hit || !hit.closest(".quiz-option-card, #quiz-results-container")) return;
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
        },
        true
      );

      var showQuizStep = (stepEl) => {
        if (!stepEl) return;
        quizScreenShownAt = Date.now();
        quizStepEls().forEach((el) => {
          el.style.display = el === stepEl ? "block" : "none";
        });
        var targetFocus = qs(stepEl, "h3, legend, input[type='radio']");
        if (targetFocus) {
          if (targetFocus.tagName !== "INPUT") targetFocus.setAttribute("tabindex", "-1");
          try {
            targetFocus.focus();
          } catch {
            /* focus fallback */
          }
        }
        syncQuizControls();
      };

      /* On from an answered question: the next one, or the result after the
         last. Does nothing for a question with no answer. */
      var advanceQuizFrom = (stepEl) => {
        var steps = quizStepEls();
        var idx = steps.indexOf(stepEl);
        if (idx === -1 || quizAnswer(idx) === null) return;
        if (idx >= steps.length - 1) showQuizResults();
        else showQuizStep(steps[idx + 1]);
      };

      if (results) {
        on(results, "click", (e) => {
          /* Added to the cart, or a link out of the result (the full page, a
             runner-up, a gift set further down this same page): the dialog must
             not stay sitting on top of where that leads. Closed here and now,
             before cart.js's document-level listener opens the drawer: a closing
             dialog hands focus back to whatever opened it, and when this waited
             50ms that happened AFTER the drawer had taken focus, leaving a
             keyboard user behind the open cart. */
          if (e.target.closest(".yl-add-item") || e.target.closest("a[href]")) {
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
        on(results, "change", (e) => {
          var radio = e.target;
          if (
            !radio ||
            !radio.matches ||
            !radio.matches(".quiz-rec-variants input[type='radio']")
          ) {
            return;
          }
          var addBtn = qs(results, ".quiz-rec-add");
          if (!addBtn) return;
          addBtn.setAttribute("data-item-custom1-value", radio.value);
          addBtn.classList.add("yl-add-item");
          var price =
            (parseFloat(addBtn.getAttribute("data-item-price")) || 0) +
            (parseFloat(radio.getAttribute("data-delta")) || 0);
          var priceEl = qs(results, ".quiz-rec-price");
          if (priceEl) priceEl.textContent = formatMoney(price);
          var pointsEl = qs(results, ".pts-val");
          if (pointsEl) pointsEl.textContent = String(Math.floor(price * getLoyaltyConfig().rate));
          var hint = qs(results, ".quiz-rec-hint");
          if (hint) hint.textContent = "";
          var group = qs(results, ".quiz-rec-variants");
          if (group) group.classList.remove("is-missing");
        });
      }

      var resetQuiz = () => {
        clearTimeout(quizAdvanceTimer);
        /* Start over means the answers go too. They used to survive a reset,
           because "no answer" did not exist: the first option was always
           checked. */
        var radios = quizSection.querySelectorAll(".quiz-step input[type='radio']");
        for (var r = 0; r < radios.length; r++) radios[r].checked = false;
        if (results) {
          results.style.display = "none";
          results.innerHTML = "";
        }
        var steps = quizStepEls();
        if (steps.length) showQuizStep(steps[0]);
        else syncQuizControls();
      };

      if (resetBtn) {
        on(resetBtn, "click", resetQuiz);
      }

      /* Tap an answer to move on. Only a real tap or mouse click does it
         (`detail` counts the presses, so it is 1 or more): the arrow keys and
         Space also fire `click` on a radio, as does the click a <label> passes
         on to its input, all with detail 0. Those choose an answer; moving
         through the options with the arrow keys must not throw a keyboard user
         onto the next question. The short wait lets the chosen card show its
         selected state before the screen changes. */
      var QUIZ_ADVANCE_MS = 220;
      var quizAdvanceTimer = null;
      on(quizSection, "click", (e) => {
        if (!(e.detail > 0) || quizSettling()) return;
        var card = e.target.closest(".quiz-option-card");
        if (!card) return;
        var stepEl = card.closest(".quiz-step");
        clearTimeout(quizAdvanceTimer);
        quizAdvanceTimer = setTimeout(() => {
          advanceQuizFrom(stepEl);
        }, QUIZ_ADVANCE_MS);
      });

      /* Keyboard: arrows and Space choose (native radio behaviour) and reveal
         the Next button; Enter on an option chooses it and moves on. */
      on(quizSection, "change", (e) => {
        if (e.target && e.target.matches && e.target.matches(".quiz-option-radio")) {
          syncQuizControls();
        }
      });
      on(quizSection, "keydown", (e) => {
        if (e.key !== "Enter") return;
        var radio = e.target;
        if (!radio || !radio.matches || !radio.matches(".quiz-option-radio")) return;
        e.preventDefault();
        radio.checked = true;
        syncQuizControls();
        advanceQuizFrom(radio.closest(".quiz-step"));
      });

      // Dynamic Step Navigation (works for any number of steps)
      on(quizSection, "click", (e) => {
        var nextBtn = e.target.closest(".quiz-next-step");
        if (nextBtn) {
          /* Not past a question nobody answered: the button is hidden until
             then, and this holds for a scripted click on it too. */
          var fromStep = nextBtn.closest(".quiz-step");
          var fromIdx = fromStep ? quizStepEls().indexOf(fromStep) : -1;
          if (fromIdx !== -1 && quizAnswer(fromIdx) === null) return;
          showQuizStep(byId("quiz-step-" + nextBtn.getAttribute("data-next")));
          return;
        }

        var prevBtn = e.target.closest(".quiz-prev-step");
        if (prevBtn) {
          // Back keeps every answer: the radios are the only state there is.
          showQuizStep(byId("quiz-step-" + prevBtn.getAttribute("data-prev")));
          return;
        }
      });

      /* The inline size / scent / blend picker of a result that has a choice to
         make: the product page's own radio pills, so it looks and behaves like
         the one the shopper will meet there. Sold-out options are shown and
         disabled, and NOTHING is pre-picked -- a size nobody chose used to go
         into the cart as the first one in the list (2026-12 audit) -- so the
         button beside it only becomes an add button once one is. */
      var quizVariantPickerHTML = (p) => {
        var v = p.variants;
        var hasPriceSpread = v.options.some((o) => (Number(o?.priceDelta) || 0) !== 0);
        var pills = v.options
          .map((o, i) => {
            var delta = Number(o.priceDelta) || 0;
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

      // Quiz Submission & Recommendation Calculation
      var showQuizResults = () => {
        quizScreenShownAt = Date.now();
        /* Every question answered, or back to the first one that is not. The
           scorer's "missing answer means the first option" fallback is for
           callers without a form; the shopper is never matched on an answer
           they did not give. */
        for (var u = 0; u < quizGroupNames.length; u++) {
          if (quizAnswer(u) === null) {
            showQuizStep(quizStepEls()[u]);
            return;
          }
        }

        var catalog = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
        var bundles = (window.YL_PRODUCTS && window.YL_PRODUCTS.bundles) || [];
        var allItems = catalog.concat(
          bundles.map((b) => {
            /* A set is on sale while everything in it is (the Worker refuses
               it otherwise), so it ranks like any sold-out product. */
            var short = (b.productIds || []).some((id) => {
              var p = getProductMap().get(id);
              return p && (p.comingSoon || p.stock === 0);
            });
            return Object.assign({}, b, { isBundle: true, stock: short ? 0 : undefined });
          })
        );

        if (!allItems.length) return;

        var scored;
        if (isArr(quizQuestions) && quizQuestions.length > 0) {
          var answers = quizQuestions.map((q, qIdx) => {
            var checked = qs(
              quizSection,
              'input[name="' + cssAttrEsc(quizParamName(q, qIdx)) + '"]:checked'
            );
            return checked ? checked.value : null;
          });
          scored = rankQuizItems(quizQuestions, answers, allItems);
        } else {
          scored = allItems.map((item) => {
            var score = 0;
            // Backward Compatibility Fallback Sets
            var vibe =
              (qs(quizSection, 'input[name="quiz-vibe"]:checked') || {}).value || "gothic-calm";
            var need =
              (qs(quizSection, 'input[name="quiz-need"]:checked') || {}).value || "hydration";
            var intent =
              (qs(quizSection, 'input[name="quiz-intent"]:checked') || {}).value || "treat-myself";

            var gothicCalmSet = new Set([
              "sleep-salve",
              "lavender-soak",
              "bath-tea",
              "night-ritual-set"
            ]);
            var ritualRestSet = new Set([
              "shea-butter",
              "bath-tea",
              "cleansing-spray",
              "night-ritual-set"
            ]);
            var hexingEnergySet = new Set([
              "protection-keychain",
              "shimmer-oil",
              "porch-sweep-spray",
              "pride-set"
            ]);
            var dailySootheSet = new Set([
              "frankincense-salve",
              "miracle-balm",
              "hand-scrub",
              "bug-spray"
            ]);

            if (vibe === "gothic-calm" && gothicCalmSet.has(item.id)) score += 5;
            if (vibe === "ritual-rest" && ritualRestSet.has(item.id)) score += 5;
            if (vibe === "hexing-energy" && hexingEnergySet.has(item.id)) score += 5;
            if (vibe === "daily-soothe" && dailySootheSet.has(item.id)) score += 5;

            if (need === "hydration" && (item.category === "salves" || item.category === "body"))
              score += 4;
            if (need === "muscle-soak" && (item.category === "soaks" || item.id === "sleep-salve"))
              score += 4;
            if (need === "herbal-salve" && (item.category === "salves" || item.id === "bug-spray"))
              score += 4;
            if (
              need === "apparel-lifestyle" &&
              (item.category === "apparel" ||
                item.category === "potions" ||
                item.category === "ritual")
            )
              score += 4;

            if (
              intent === "gift-bestie" &&
              (item.isBundle ||
                item.id === "yallternative-gift-card" ||
                item.id === "protection-keychain")
            )
              score += 6;
            if (
              intent === "ritual-bath" &&
              (item.category === "soaks" || item.id === "bath-tea" || item.id === "cleansing-spray")
            )
              score += 5;
            if (intent === "treat-myself" && (item.id === "shimmer-oil" || item.featured))
              score += 3;

            if (item.comingSoon || item.stock === 0) score -= 20;
            return { item: item, score: score, fitsPurpose: 0 };
          });
          // Stable, so equal scores keep catalogue order.
          scored.sort((x, y) => y.score - x.score);
        }
        var match = scored[0] ? scored[0].item : allItems[0];

        // Build human-readable rationale from actual option labels (never raw slugs).
        var selectedLabels = [];
        if (isArr(quizQuestions) && quizQuestions.length > 0) {
          quizQuestions.forEach((q, qIdx) => {
            var param = quizParamName(q, qIdx);
            var checked = qs(quizSection, 'input[name="' + cssAttrEsc(param) + '"]:checked');
            var val = checked
              ? checked.value
              : q.options && q.options[0]
                ? q.options[0].value
                : null;
            var opt = q.options && q.options.find((o) => o.value === val);
            if (opt?.label) {
              selectedLabels.push(opt.label);
            }
          });
        }
        var picks = selectedLabels.join(" / ");
        var rationale =
          selectedLabels.length > 0
            ? "Picked for your answers: " + picks + "."
            : "Picked based on your answers.";

        var pMap = getProductMap();
        var quizItemImage = (item) => {
          var firstBundleProduct =
            item.isBundle && isArr(item.productIds) && pMap.get(item.productIds[0]);
          return (
            item.image ||
            (item.images && imgItemSrc(item.images[0])) ||
            (firstBundleProduct &&
              (firstBundleProduct.image ||
                (firstBundleProduct.images && imgItemSrc(firstBundleProduct.images[0])))) ||
            "assets/img/logo.png"
          );
        };
        var itemImage = quizItemImage(match);
        /* A product has a page; a gift set lives in the sets section of this
           one. */
        var quizItemHref = (item) => {
          return rootAbsLink(
            item.isBundle ? "shop.html#set-" + item.id : "products/" + item.id + ".html"
          );
        };

        var getRecPrice = (item) => {
          if (typeof item.price === "number") return item.price;
          if (typeof item.bundlePrice === "number") return item.bundlePrice;
          if (typeof item.regularPrice === "number") return item.regularPrice;
          if (isArr(item.productIds)) {
            var fullPrice = item.productIds.reduce((sum, id) => {
              var p = pMap.get(id);
              return sum + (p ? p.originalPrice || p.price || 0 : 0);
            }, 0);
            return bundlePriceFor(item, fullPrice, 0);
          }
          return 0;
        };

        var recPrice = getRecPrice(match);
        if (typeof recPrice !== "number" || isNaN(recPrice)) {
          recPrice = 0;
        }

        var loyalty = getLoyaltyConfig();
        var quizPointsBadgeHTML = loyalty.enabled
          ? '  <div class="quiz-rec-points"><span class="alt-points-badge">' +
            attrEsc(loyalty.emoji) +
            ' Earn <span class="pts-val">' +
            Math.floor(recPrice * loyalty.rate) +
            "</span> " +
            attrEsc(loyalty.name) +
            "</span></div>"
          : "";

        quizStepEls().forEach((el) => {
          el.style.display = "none";
        });

        if (results) {
          var isGiftCardMatch = match.id === "yallternative-gift-card";
          var bundleVariantMembers =
            match.isBundle && isArr(match.productIds)
              ? match.productIds.filter((pid) => {
                  var mp = pMap.get(pid);
                  return (
                    mp &&
                    mp.variants &&
                    isArr(mp.variants.options) &&
                    mp.variants.options.length > 1
                  );
                })
              : [];
          /* A product with more than one option still on sale: the shopper
             picks it here, on the result, instead of being sent away to the
             product page to do it. */
          var needsChoice = !isGiftCardMatch && quizNeedsChoice(match);
          var addAttrs =
            ' data-item-id="' +
            attrEsc(match.isBundle ? "bundle-" + match.id : match.id) +
            '" data-item-name="' +
            attrEsc(match.name) +
            '" data-item-price="' +
            recPrice.toFixed(2) +
            '" data-item-image="' +
            attrEsc(itemImage) +
            '" data-item-description="' +
            attrEsc(match.blurb || "") +
            '"' +
            (typeof match.stock === "number" && match.stock > 0
              ? ' data-item-max-quantity="' + match.stock + '"'
              : "");
          var recCtaHtml = isGiftCardMatch
            ? '  <a class="btn btn-primary btn-block" href="' +
              attrEsc(rootAbsLink("shop.html#gift-cards")) +
              '">Choose Gift Card Amount</a>'
            : bundleVariantMembers.length
              ? '  <a class="btn btn-primary btn-block" href="' +
                attrEsc(quizItemHref(match)) +
                '" data-i18n-tpl="tpl.chooseOptionsAdd" data-i18n-vars="' +
                i18nVarsAttr({ price: formatMoney(recPrice) }) +
                '">Choose Options &amp; Add (' +
                formatMoney(recPrice) +
                ")</a>"
              : needsChoice
                ? /* Not a `.yl-add-item` until an option is picked: the name and
                     the option list are on it, the chosen value is not. The
                     `change` listener on the results container completes it. */
                  '  <button type="button" class="btn btn-primary btn-block quiz-rec-add"' +
                  addAttrs +
                  ' data-item-custom1-name="' +
                  attrEsc(match.variants.name || "Option") +
                  '" data-item-custom1-options="' +
                  attrEsc(
                    match.variants.options
                      .filter((o) => o && !o.soldOut)
                      .map((o) => {
                        var d = Number(o.priceDelta) || 0;
                        return o.label + "[" + (d >= 0 ? "+" : "-") + Math.abs(d).toFixed(2) + "]";
                      })
                      .join("|")
                  ) +
                  '" aria-describedby="quizRecHint">Add to Cart</button>' +
                  '  <p class="quiz-rec-hint" id="quizRecHint" role="status"></p>'
                : '  <button type="button" class="btn btn-primary btn-block quiz-rec-add yl-add-item"' +
                  addAttrs +
                  quizVariantAttrs(match) +
                  ">Add to Cart</button>";

          /* What the price line says before an option is picked: "From $14"
             when a cheaper size exists, the plain price otherwise. Picking one
             replaces it with that option's price. */
          var recFloor = match.isBundle || isGiftCardMatch ? null : pricePrefixFrom(match);
          var recPriceHtml =
            isGiftCardMatch || recFloor !== null
              ? priceFromHTML(recFloor !== null ? recFloor : recPrice)
              : formatMoney(recPrice);

          /* Two more that fit the same answers, for the shopper the first pick
             is not right for. Same ranking, next two down; never something that
             cannot be bought today, and never something no answer pointed at. */
          var runnersHtml = scored
            .filter((row) => {
              return (
                row.item !== match && row.score > 0 && !row.item.comingSoon && row.item.stock !== 0
              );
            })
            .slice(0, 2)
            .map((row) => {
              var it = row.item;
              var isCard = it.id === "yallternative-gift-card";
              var floor = it.isBundle || isCard ? null : pricePrefixFrom(it);
              return (
                '<li><a class="quiz-runner" href="' +
                attrEsc(quizItemHref(it)) +
                '">' +
                pictureHTML(
                  { name: it.name, image: quizItemImage(it) },
                  { single: true, alt: "", width: 56, height: 56 }
                ) +
                '<span class="quiz-runner-name">' +
                attrEsc(it.name) +
                '</span><span class="quiz-runner-price">' +
                (isCard || floor !== null
                  ? priceFromHTML(floor !== null ? floor : getRecPrice(it))
                  : formatMoney(getRecPrice(it))) +
                "</span></a></li>"
              );
            })
            .join("");

          results.innerHTML =
            '<div class="card quiz-recommended-card reveal">' +
            '  <span class="card-cat">Your Apothecary Match</span>' +
            '  <div class="quiz-rec-main">' +
            '    <div class="quiz-rec-media">' +
            pictureHTML(
              { name: match.name, image: itemImage },
              { single: true, alt: "", width: 160, height: 160, loading: "eager" }
            ) +
            "</div>" +
            '    <div class="quiz-rec-info">' +
            '      <h3 class="quiz-rec-name">' +
            (match.isBundle
              ? attrEsc(match.name)
              : '<a href="' + attrEsc(quizItemHref(match)) + '">' + attrEsc(match.name) + "</a>") +
            "</h3>" +
            '      <p class="quiz-rec-price">' +
            recPriceHtml +
            "</p>" +
            "    </div>" +
            "  </div>" +
            '  <p class="quiz-rec-blurb">' +
            attrEsc(match.blurb || "") +
            "</p>" +
            '  <p class="quiz-rec-rationale" data-i18n-tpl="tpl.quizPicked" data-i18n-vars="{}">' +
            attrEsc(rationale) +
            "</p>" +
            (needsChoice ? quizVariantPickerHTML(match) : "") +
            quizPointsBadgeHTML +
            recCtaHtml +
            '  <a class="quiz-rec-details" href="' +
            attrEsc(quizItemHref(match)) +
            '">' +
            "See full details" +
            "</a>" +
            (runnersHtml
              ? '  <div class="quiz-runners"><h4 class="quiz-runners-title">' +
                "Also a good fit" +
                '</h4><ul class="quiz-runners-list">' +
                runnersHtml +
                "</ul></div>"
              : "") +
            '  <button type="button" class="btn btn-link btn-sm quiz-retake-btn" id="quizRetakeBtn">Take Quiz Again</button>' +
            "</div>";

          results.style.display = "block";
          syncQuizControls();
          wireReveal(results);
          /* The match's name, not the "Your Apothecary Match" label above it
             (which "h3, .card-cat" found first, being first in the document). */
          var resHeading = qs(results, "h3") || qs(results, ".card-cat");
          if (resHeading) {
            resHeading.setAttribute("tabindex", "-1");
            try {
              resHeading.focus();
            } catch {
              /* focus fallback */
            }
          }
          /* Fires where the recommendation is actually painted, not where it is
             scored, so an abandoned quiz never counts. The catalogue id of what
             it recommended is the whole point -- it says which answers the quiz
             is really steering people toward. The answers themselves are not
             reported. */
          if (typeof window.plausible === "function") {
            window.plausible("Quiz Completed", {
              props: { result: match?.id || "unknown" }
            });
          }

          var retakeBtn = byId("quizRetakeBtn");
          if (retakeBtn) on(retakeBtn, "click", resetQuiz);
        }
      };

      on(quizSection, "click", (e) => {
        if (e.target.closest("#quiz-submit-btn")) showQuizResults();
      });

      /* A reload can bring a checked radio back with it (form restoration);
         start the buttons from what is actually checked. */
      syncQuizControls();
    };

    return {
      initCustomBox: initCustomBox,
      rankQuizItems: rankQuizItems,
      initApothecaryQuiz: initApothecaryQuiz
    };
  }

  /* Reads a shared cart link (?cart=) for cart.js, which owns the helpers. */
  function sharedCart({
    GIFT_CARD_ID,
    normalizeBundleVariants,
    bundleVariantMembersFor,
    bundleLinePrice,
    clampQty,
    isUnavailableProduct,
    resolveBoxChoices
  }) {
    /* Parse a compact shared cart query parameter string and validate against catalog. */
    function parseSharedCartParam(cartStr, catalog) {
      if (!cartStr || typeof cartStr !== "string") return [];
      var cat = catalog;
      var products = isArr(cat.products) ? cat.products : [];
      var bundles = isArr(cat.bundles) ? cat.bundles : [];
      var pMap = new Map();
      products.forEach((p) => {
        if (p?.id) pMap.set(p.id, p);
      });
      bundles.forEach((b) => {
        if (b?.id) {
          pMap.set(b.id, b);
          pMap.set("bundle-" + b.id, b);
        }
      });

      var tokens = cartStr.split(",");
      var items = [];
      tokens.forEach((t) => {
        var token = t.trim();
        if (!token) return;
        var parts = token.split(":");
        var id = parts[0];
        if (!id) return;
        var rawQty = parseInt(parts[1], 10);
        var variantLabel = parts.slice(2).join(":") || "";
        if (id === "custom-box") {
          var box = sharedBox(variantLabel, rawQty, cat);
          if (box) items.push(box);
          return;
        }
        var product = pMap.get(id);
        if (!product) return;

        /* Gift set: the third field is "~pid=Label|pid=Label" (see
           generateShareCartUrl). Every pair is re-checked against the real
           catalog options here -- an unknown or sold-out label drops the whole
           line rather than rebuilding a set nobody can pack. A set that needs
           choices and arrives without them is dropped for the same reason. */
        var sharedBundle = isArr(product.productIds) && !product.variants ? product : null;
        if (sharedBundle) {
          var members = bundleVariantMembersFor(sharedBundle, cat);
          var picked = {};
          if (variantLabel.charAt(0) === "~") {
            variantLabel
              .slice(1)
              .split("|")
              .forEach((pair) => {
                var eq = pair.indexOf("=");
                if (eq === -1) return;
                var pid, label;
                try {
                  pid = decodeURIComponent(pair.slice(0, eq));
                  label = decodeURIComponent(pair.slice(eq + 1));
                } catch {
                  return;
                }
                if (pid && label) picked[pid] = label;
              });
          }
          var ok = true;
          members.forEach((m) => {
            var chosen = picked[m.productId];
            var opt = chosen ? m.options.find((o) => o?.label === chosen) : null;
            if (!opt || opt.soldOut) ok = false;
          });
          if (!ok) return;
          var bundleChoices = members.length ? normalizeBundleVariants(picked) : null;
          var bundleFirst = pMap.get(sharedBundle.productIds[0]);
          items.push({
            id: "bundle-" + sharedBundle.id,
            name: sharedBundle.name,
            price: bundleLinePrice(sharedBundle, bundleChoices, cat),
            image: bundleFirst?.image || sharedBundle.image || "",
            category: "bundle",
            variantName: "",
            variantLabel: "",
            variantDelta: 0,
            bundleVariants: bundleChoices,
            maxQty: null,
            qty: clampQty(isNaN(rawQty) ? 1 : rawQty, null)
          });
          return;
        }

        if (isUnavailableProduct(product)) {
          return;
        }
        // Gift cards require a recipient email collected via #giftCardModal and
        // cannot be safely reconstructed from a ?cart= share link.
        if (product.id === GIFT_CARD_ID) {
          return;
        }
        var maxQty = product.stock && product.stock > 0 ? product.stock : null;
        var qty = clampQty(isNaN(rawQty) ? 1 : rawQty, maxQty);
        var basePrice = Number(product.price) || 0;
        var variantDelta = 0;
        if (product.variants && isArr(product.variants.options)) {
          var opt = variantLabel
            ? product.variants.options.find((o) => {
                return (
                  o?.name === variantLabel || o?.label === variantLabel || o?.id === variantLabel
                );
              })
            : product.variants.options.find((o) => o && !o.soldOut);
          if (!opt || opt.soldOut) {
            return;
          }
          variantLabel = opt.label || opt.name || "";
          if (typeof opt.priceDelta === "number") {
            variantDelta = opt.priceDelta;
          }
        } else {
          // Ignore arbitrary spoofed variant strings for single-variant items.
          variantLabel = "";
        }

        items.push({
          id: product.id,
          name: product.name,
          price: basePrice,
          image: product.image || "",
          category: product.category || "",
          variantName: variantLabel ? (product.variants && product.variants.name) || "Option" : "",
          variantLabel: variantLabel,
          variantDelta: variantDelta,
          maxQty: maxQty,
          qty: qty
        });
      });
      items.lost = tokens.filter((t) => t.trim()).length - items.length;
      return items;
    }

    /* A build-your-own box: "~id=Scent|id=" in the order it was packed, held
       to the rules the builder and the Worker keep. Null if it cannot be
       rebuilt exactly. */
    function sharedBox(field, rawQty, cat) {
      var cfg = cat.shop && cat.shop.customBox;
      if (!cfg || field.charAt(0) !== "~") return null;
      var ids = [];
      var picked = {};
      try {
        field
          .slice(1)
          .split("|")
          .forEach((pair) => {
            var halves = pair.split("=").map(decodeURIComponent);
            ids.push(halves[0]);
            if (halves[1]) picked[halves[0]] = halves[1];
          });
      } catch {
        return null;
      }
      if (new Set(ids).size !== ids.length) return null;
      if (ids.length < (cfg.minItems || 3) || ids.length > (cfg.maxItems || 5)) return null;
      var choices = resolveBoxChoices(ids, picked, cat);
      if (choices.missing.length) return null;
      var pickedChoices = choices.choices || {};
      var sum = 0;
      var cats = cfg.eligibleCategories || [];
      var members = ids.map((id) => {
        var p = cat.products.find((x) => x?.id === id);
        if (!p || id === GIFT_CARD_ID || isUnavailableProduct(p)) return null;
        if (cats.length && !cats.includes(p.category)) return null;
        sum += Math.max(0, (Number(p.price) || 0) + optionDelta(p, pickedChoices[String(id)]));
        return p;
      });
      if (members.includes(null)) return null;
      var line = {
        id: "custom-box",
        name: "Build-Your-Own Box (" + ids.length + " items)",
        price: Math.round(sum * (1 - (Number(cfg.discountPercent) || 0) / 100) * 100) / 100,
        image: members[0].image || "",
        variantLabel: "",
        variantDelta: 0,
        boxProductIds: ids,
        qty: clampQty(isNaN(rawQty) ? 1 : rawQty, null)
      };
      if (choices.choices) line.bundleVariants = choices.choices;
      return line;
    }
    return parseSharedCartParam;
  }

  root.YL_SHOP_TOOLS = shopTools;
  root.YL_SHARED_CART = sharedCart;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = shopTools;
    module.exports.sharedCart = sharedCart;
  }
})(typeof window !== "undefined" ? window : this);

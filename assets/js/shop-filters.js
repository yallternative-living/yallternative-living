/* global module, require */
/**
 * @fileoverview Shop catalog filter, sort, mobile filter sheet, URL sync,
 * and market pickup deep-link engine. Loaded only by shop.html as a plain
 * deferred <script> BEFORE main.js.
 */
((root) => {
  "use strict";

  var getBundleUtils = () =>
    (root && root.YL_BUNDLE_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./bundle-card-utils.js")
      : null);

  var makeShopFilters = (S) => {
    S = S || {};
    var {
      EAGER_CARD_COUNT,
      SPANISH_SEARCH_ALIASES,
      _S,
      a11y,
      attrEsc,
      bundleBasePrice,
      bundlesHTML,
      byId,
      canHydrateStaticCards,
      cardHTML,
      compareAscii,
      cssAttrEsc,
      damerauLevenshtein,
      directStaticCards,
      ensureSearchIndexLoaded,
      ensureGlobalSearchLoaded,
      ensureShopSearchUiLoaded,
      getShopSearchUi,
      hasGlobalSearch,
      ensureMedicalQueryRouterLoaded,
      hasMedicalQueryRouter,
      filterBundlesList,
      getActiveVariantForWishBtn,
      getCompareIds,
      getHdrBottom,
      getProductMap,
      getWishlist,
      hydrateStaticCards,
      isWished,
      matchList,
      medicalQueryRoute,
      normalizeSearchDiacritics,
      productMatchesPrice,
      qs,
      qsa,
      quizVibeShopConcern,
      renderBundles,
      renderCards,
      renderMedicalNote,
      replaceSpanishSearchPhrases,
      scheduleHeaderBottom,
      setMedicalNoindex,
      setTpl,
      sortProducts,
      syncWishButtons,
      watchHeaderBottom,
      wireReveal
    } = S;
    var bundleUtils = getBundleUtils();
    var isProductBuyable =
      typeof S.isProductBuyable === "function"
        ? S.isProductBuyable
        : (p) => bundleUtils.isProductBuyable(p);
    var escAttr =
      typeof cssAttrEsc === "function"
        ? cssAttrEsc
        : function (value) {
            return String(value == null ? "" : value)
              .replace(/["\\]/g, "\\$&")
              .replace(/\n/g, "\\a ")
              .replace(/\r/g, "\\d ")
              .replace(/\f/g, "\\c ")
              .replace(/\0/g, "\\fffd ");
          };
    function findAttrEl(container, attr, val) {
      if (!container) return null;
      try {
        var hit = container.querySelector("[" + attr + '="' + escAttr(val) + '"]');
        if (hit) return hit;
      } catch {
        /* fall through to attribute scan */
      }
      return (
        [...container.querySelectorAll("[" + attr + "]")].find((el) => {
          return el.getAttribute(attr) === val;
        }) || null
      );
    }
    function parsePickupMarketParam(param, events) {
      if (!param) return null;
      var decoded = String(param);
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        /* URLSearchParams.get() already decoded once; keep raw value on bare % */
      }
      decoded = decoded.trim();
      if (!decoded) return null;
      var list = (events && events.upcoming) || [];
      var decodedLower = decoded.toLowerCase();
      for (var i = 0; i < list.length; i++) {
        var ev = list[i];
        if (!ev) continue;
        var label =
          (ev.name || "Pop-up Market") +
          " — " +
          (ev.dateLabel || "") +
          " (" +
          (ev.location || "Landrum, SC") +
          ")";
        if (
          (ev.id && ev.id.toLowerCase() === decodedLower) ||
          (ev.name && ev.name.toLowerCase() === decodedLower) ||
          label.toLowerCase() === decodedLower ||
          (decodedLower.length >= 4 &&
            ev.location &&
            ev.location.toLowerCase().includes(decodedLower))
        ) {
          return {
            event: ev,
            matchedLabel: label,
            marketName: ev.name || "Pop-up Market"
          };
        }
      }
      /* No upcoming market matched. This used to fall through with the raw
       slug as the "market", so a link from a PAST event card (or any
       hand-typed ?pickup_market=whatever) ticked the pickup box and told the
       shopper "Free Local Pickup pre-selected" for a booth that no longer
       exists -- the Worker (findPickupEvent) only honours upcoming markets,
       so that order would have been charged shipping at Stripe after the
       page promised it was free. Unknown means unknown: do nothing. */
      return null;
    }

    function handlePickupMarketDeepLink() {
      if (typeof window === "undefined" || !window.location || !window.location.search) return;
      var params = new URLSearchParams(window.location.search);
      var pickupParam = params.get("pickup_market") || params.get("pickup");
      if (!pickupParam) return;

      var events = window.YL_EVENTS || { upcoming: [], past: [] };
      var result = parsePickupMarketParam(pickupParam, events);
      if (!result) return;

      var pickupSelect = byId("yl-cart-pickup-select");
      var pickupCheckbox = byId("yl-cart-pickup-checkbox");
      var pickupContainer = byId("yl-cart-pickup-select-container");

      if (pickupCheckbox) {
        pickupCheckbox.checked = true;
        pickupCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (pickupSelect && result.matchedLabel) {
        for (var i = 0; i < pickupSelect.options.length; i++) {
          if (
            pickupSelect.options[i].value === result.matchedLabel ||
            pickupSelect.options[i].text.toLowerCase().indexOf(result.marketName.toLowerCase()) !==
              -1
          ) {
            pickupSelect.selectedIndex = i;
            pickupSelect.dispatchEvent(new Event("change", { bubbles: true }));
            break;
          }
        }
      }
      if (pickupContainer) {
        pickupContainer.style.display = "block";
      }

      // Catalog scroll & announcement on shop page
      var catalogEl = byId("shop-catalog") || byId("shopGrid");
      if (catalogEl) {
        var bannerId = "pickupMarketBanner";
        if (!byId(bannerId)) {
          var notice = document.createElement("div");
          notice.id = bannerId;
          notice.className = "pickup-market-notice reveal";
          notice.setAttribute("role", "status");
          notice.setAttribute("aria-live", "polite");
          notice.innerHTML =
            '<div class="container">' +
            '<div class="pickup-notice-inner">' +
            '<span><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            ' style="vertical-align:-2px; margin-right:6px;">' +
            _S.pin +
            "</svg><strong>Pre-order booth pickup activated:</strong> " +
            attrEsc(result.marketName) +
            " (Free Local Pickup pre-selected)</span>" +
            '<button type="button" class="btn btn-outline btn-sm" id="dismissPickupNotice" aria-label="Dismiss pickup notice">✕</button>' +
            "</div>" +
            "</div>";
          /* Inside the catalog section as its first child, not as the sibling
           before it. #shop-catalog is the deep link's fragment target, and
           the browser keeps re-aligning a fragment target on every layout
           until the page has loaded -- over any scroll we start -- so
           nothing placed above the section can be on screen at load. Above
           it, the notice sat just out of view: off the top before, under
           the sticky header now (measured 2026-09-04 at 1200px: notice at
           y 36-102 behind a header spanning 38-111, and a tap on its dismiss
           button landed on .nav-cta). #shopGrid, the fallback target, is the
           grid itself, so the notice goes inside only when the target is
           the section. */
          var host = catalogEl.id === "shop-catalog" ? catalogEl : null;
          if (host) {
            host.insertBefore(notice, host.firstChild);
          } else if (catalogEl.parentNode) {
            catalogEl.parentNode.insertBefore(notice, catalogEl);
          }
          if (notice.parentNode) {
            var dismissBtn = notice.querySelector("#dismissPickupNotice");
            if (dismissBtn) {
              dismissBtn.addEventListener("click", () => {
                notice.remove();
              });
            }
            wireReveal(notice);
          }
        }

        /* Land on the catalog the moment the page has loaded, and land
         INSTANTLY. The notice is inside the target, so the catalog's top edge
         is the notice, and scroll-padding-top (styles.css) keeps that edge
         clear of the sticky chrome. Not smooth, and not before load: the
         page's own `scroll-behavior: smooth` turns the browser's #shop-catalog
         fragment scroll into a ~350ms animation that starts at load, and a tap
         during it lands its mousedown and mouseup on different elements as the
         notice slides under the finger, so no click reaches the dismiss button
         (challenger-m2-verification's Playwright pass caught exactly that on
         CI run 33928717814); on a link with no fragment it is the only scroll
         there is.

         `behavior: "instant"` alone did NOT settle it, and the previous note
         here -- that it "cancels that animation and puts the notice where it
         will stay" -- was wrong. It governs only this call. The fragment
         animation is already running when load fires, and it survives: it
         keeps stepping afterwards and finishes wherever it had got to. That
         resting place is FINAL, not transient -- measured by sampling four
         seconds past the miss with the CPU brake released, the page never
         corrects itself.

         Measured at 20x CPU throttle, 2 runs in 8 landed at scrollY 646 and
         674 instead of 380, putting the notice and its dismiss button
         entirely above the viewport -- so the shopper cannot see, let alone
         dismiss, the banner the link was for. The document position of the
         catalog was identical (498) in all 32 runs across four throttle
         levels, which is what rules out a layout shift and pins this on the
         scroll alone.

         So: take smooth off the root for the landing rather than trying to
         out-run it, then hold the position until it stops moving, because
         an animation already in flight can outlive the style change. Any
         real scroll input ends the hold immediately -- a shopper who starts
         scrolling must never be dragged back. Bounded by frame count so it
         can never become a scroll jail. */
        var landOnCatalog = function () {
          var root = document.documentElement;
          var priorBehavior = root.style.scrollBehavior;
          var USER_SCROLL = ["wheel", "touchstart", "keydown", "pointerdown"];
          var live = true;
          var frames = 0;
          var stable = 0;
          var release = function () {
            if (!live) return;
            live = false;
            USER_SCROLL.forEach((evt) => {
              window.removeEventListener(evt, release);
            });
            root.style.scrollBehavior = priorBehavior;
          };
          var place = function () {
            try {
              catalogEl.scrollIntoView({ behavior: "instant", block: "start" });
              return true;
            } catch (err) {
              // fallback if scrollIntoView options are unsupported
              try {
                catalogEl.scrollIntoView(true);
              } catch (err2) {
                return false;
              }
              return true;
            }
          };
          root.style.scrollBehavior = "auto";
          USER_SCROLL.forEach((evt) => {
            window.addEventListener(evt, release, { passive: true });
          });
          if (!place() || typeof window.requestAnimationFrame !== "function") {
            release();
            return;
          }
          (function hold() {
            if (!live) return;
            var before = window.scrollY;
            place();
            stable = window.scrollY === before ? stable + 1 : 0;
            // Three identical frames means the animation is over. The 40-frame
            // ceiling (~650ms) outlasts the ~350ms fragment scroll either way.
            if (stable >= 3 || ++frames > 40) {
              release();
              return;
            }
            window.requestAnimationFrame(hold);
          })();
        };
        if (document.readyState === "complete" || typeof window.addEventListener !== "function") {
          landOnCatalog();
        } else {
          window.addEventListener("load", landOnCatalog, { once: true });
        }
      }
    }

    function buildFilters(row, categories, grid, allProducts, sortSelect, countEl, searchInput) {
      var concerns = (window.YL_PRODUCTS && window.YL_PRODUCTS.concerns) || [];
      var concernRow = byId("concernFilterRow");

      var pills = [
        '<button class="filter-pill active" type="button" data-filter="all" aria-pressed="true">All</button>'
      ].concat(
        categories.map((c) => {
          return (
            '<button class="filter-pill" type="button" data-filter="' +
            attrEsc(c.id) +
            '" aria-pressed="false">' +
            attrEsc(c.label) +
            "</button>"
          );
        })
      );
      row.innerHTML = pills.join("");

      if (concernRow && concerns.length) {
        var concernPills = [
          '<button class="concern-pill active" type="button" data-concern="all" aria-pressed="true">All Vibes</button>'
        ].concat(
          concerns.map((c) => {
            return (
              '<button class="concern-pill" type="button" data-concern="' +
              attrEsc(c.id) +
              '" aria-pressed="false">' +
              (c.icon
                ? '<span class="concern-icon" aria-hidden="true">' + attrEsc(c.icon) + "</span> "
                : "") +
              attrEsc(c.name) +
              "</button>"
            );
          })
        );
        concernRow.innerHTML = concernPills.join("");
      }

      var catLabel = {};
      categories.forEach((c) => {
        catLabel[c.id] = c.label;
      });
      var concernLabel = {};
      concerns.forEach((c) => {
        concernLabel[c.id] = c.name;
      });

      var state = {
        filter: "all",
        concern: "all",
        price: "all",
        sort: sortSelect ? sortSelect.value : "featured",
        query: "",
        scent: "all",
        tags: [],
        excl: [],
        inStock: false,
        lastResultCount: 0
      };

      var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      var priceRow = byId("priceFilterRow");
      var attrWrap = byId("attributeFiltersWrap");
      var tagRow = byId("tagFilterRow");
      var allergenRow = byId("allergenFilterRow");
      var inStockBtn = byId("inStockToggleBtn");
      if (attrWrap && siteCfg.enableAllergenFilters === false) attrWrap.hidden = true;
      function syncBtns(root, attr, list) {
        if (!root) return;
        root.querySelectorAll("[" + attr + "]").forEach((b) => {
          var on = list.indexOf(b.getAttribute(attr)) !== -1;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        });
      }
      function syncAttrButtons() {
        syncBtns(tagRow, "data-tag", state.tags);
        syncBtns(allergenRow, "data-exclude-allergen", state.excl);
        if (inStockBtn) {
          inStockBtn.classList.toggle("active", state.inStock);
          inStockBtn.setAttribute("aria-pressed", state.inStock ? "true" : "false");
        }
      }

      /* ---------- Scent filter ----------
       Driven entirely by the optional `scent` field on each product (editable
       per product in the CMS). Nothing is hardcoded: the options are the set
       of scents actually in use. Hidden unless the shop owner has switched it
       on AND at least two distinct scents exist -- a filter offering a single
       choice, or none, is just noise.
       Rendered as a compact <select> next to Sort rather than its own row of
       pills -- with search, category pills, and sort already stacked above
       the grid, a whole extra pill row for one secondary facet read as
       clutter. A select keeps the same functionality in a single control. */
      var scentWrap = byId("scentFieldWrap");
      var scentSelect = byId("scentSelect");
      if (scentWrap && scentSelect) {
        // Collect distinct scents with a Set (O(1) membership) instead of
        // Array.indexOf on every product (which made this O(n^2)).
        var seenScents = new Set();
        allProducts.forEach((p) => {
          var s = (p.scent || "").trim();
          if (s) seenScents.add(s);
        });
        var scents = [...seenScents];
        scents.sort(function (a, b) {
          // "Unscented" is a fallback rather than a scent -- keep it last.
          if (a === b) return 0;
          if (a === "Unscented") return 1;
          if (b === "Unscented") return -1;
          return compareAscii(a, b);
        });

        if (siteCfg.enableScentFilter === false || scents.length < 2) {
          scentWrap.hidden = true;
          scentSelect.innerHTML = '<option value="all">Any</option>';
        } else {
          scentWrap.hidden = false;
          scentSelect.innerHTML =
            '<option value="all">Any</option>' +
            scents
              .map((s) => {
                return '<option value="' + attrEsc(s) + '">' + attrEsc(s) + "</option>";
              })
              .join("");

          scentSelect.addEventListener("change", () => {
            if (scentSelect.value === state.scent) return;
            state.scent = scentSelect.value;
            renderFromUser();
          });
        }
      }
      // Only the very first render of this grid can plausibly be showing
      // cards that are actually above the fold on initial page load -- every
      // render after that was triggered by a deliberate filter/sort click,
      // well after LCP, so it should always load lazily.
      var isFirstRender = true;
      var cardCache = new Map();
      var noResultsEl = null;

      function getNoResultsEl() {
        var ui = typeof getShopSearchUi === "function" ? getShopSearchUi() : null;
        if (!noResultsEl) {
          if (typeof document === "undefined" || typeof document.createElement !== "function") {
            return null;
          }
          noResultsEl = document.createElement("div");
          noResultsEl.className = "yl-no-results";
          noResultsEl.setAttribute("data-shop-search-scope", "");
          noResultsEl.innerHTML =
            '<h3 class="yl-no-results-title">No Apothecary Items Found</h3>' +
            '<div class="yl-no-results-actions"><button type="button" class="btn btn-outline btn-sm" id="resetFiltersBtn">Reset Filters &amp; Search</button></div>';
        }
        if (ui) ui.syncNoResults(noResultsEl);
        else if (!shopSearchWarmSettled) warmShopSearch();
        return noResultsEl;
      }

      function canReconcileGrid(container) {
        return (
          !!container &&
          typeof container.insertBefore === "function" &&
          typeof container.removeChild === "function" &&
          typeof document !== "undefined" &&
          typeof document.createDocumentFragment === "function" &&
          typeof document.createElement === "function"
        );
      }

      function seedCardCacheFromStatic(container, products) {
        if (!canReconcileGrid(container) || !canHydrateStaticCards(container, products)) {
          return false;
        }
        hydrateStaticCards(container, products);
        directStaticCards(container).forEach((card) => {
          var id = card.getAttribute("data-id");
          if (id) cardCache.set(id, card);
        });
        return true;
      }

      function getOrCreateCardNode(p, eager) {
        var cached = cardCache.get(p.id);
        if (cached) return cached;
        var tpl = document.createElement("div");
        tpl.innerHTML = cardHTML(p, { eager: eager });
        var node = tpl.firstElementChild;
        if (node) cardCache.set(p.id, node);
        return node;
      }

      function clearGridChildren(container) {
        while (container.firstChild) {
          container.removeChild(container.firstChild);
        }
      }

      function showNoResultsInGrid(container) {
        if (!canReconcileGrid(container)) {
          renderCards(container, []);
          return;
        }
        var panel = getNoResultsEl();
        if (!panel) {
          renderCards(container, []);
          return;
        }
        if (
          container.children &&
          container.children.length === 1 &&
          container.firstElementChild === panel
        ) {
          return;
        }
        clearGridChildren(container);
        container.appendChild(panel);
      }

      function syncReattachedCardState(cards, pMap) {
        if (!cards.length) return;
        var compareIds = getCompareIds();
        var wishList = getWishlist();
        var wishIds = new Set();
        for (var w = 0; w < wishList.length; w++) {
          var entry = wishList[w];
          if (typeof entry === "string") wishIds.add(entry.split("::")[0]);
          else if (entry && entry.id) wishIds.add(entry.id);
        }
        var needWishSync = false;
        for (var i = 0; i < cards.length; i++) {
          var card = cards[i];
          var id = card.getAttribute("data-id");
          var p = pMap && id ? pMap.get(id) : null;
          if (p) {
            var cBtn = card.querySelector(".card-compare-btn");
            if (cBtn) {
              var cmp = compareIds.includes(p.id);
              var wasCmp = cBtn.classList.contains("is-comparing");
              if (cmp !== wasCmp) {
                cBtn.classList.toggle("is-comparing", cmp);
                cBtn.setAttribute("aria-pressed", cmp ? "true" : "false");
                cBtn.setAttribute("aria-label", cmp ? "Comparing " + p.name : "Compare " + p.name);
                var cSpan = cBtn.querySelector("span");
                if (cSpan) cSpan.textContent = cmp ? "Comparing" : "Compare";
              }
            }
          }
          var wBtn = card.querySelector(".wish-btn[data-id]");
          if (wBtn) {
            var hasWish = wishIds.has(id);
            if (hasWish || wBtn.classList.contains("active")) {
              var active = isWished(id, getActiveVariantForWishBtn(wBtn));
              if (active !== wBtn.classList.contains("active")) {
                needWishSync = true;
              }
            }
          }
        }
        if (needWishSync) syncWishButtons();
      }

      function reconcileShopGrid(container, products, opts) {
        opts = opts || {};
        if (!canReconcileGrid(container)) {
          if (opts.medicalOnly) {
            container.innerHTML = "";
          } else {
            renderCards(container, products, { eagerFirst: opts.eagerFirst });
          }
          return;
        }
        if (opts.medicalOnly) {
          clearGridChildren(container);
          return;
        }
        if (!products || !products.length) {
          showNoResultsInGrid(container);
          return;
        }
        var eagerFirst = opts.eagerFirst === true;
        var desired = [];
        var desiredSet = new Set();
        for (var i = 0; i < products.length; i++) {
          var node = getOrCreateCardNode(products[i], eagerFirst && i < EAGER_CARD_COUNT);
          if (node) {
            desired.push(node);
            desiredSet.add(node);
          }
        }
        // Remove any non-matching cards, bundle tiles, or empty-state nodes without
        // destroying cached product card elements held in cardCache.
        var child = container.firstChild;
        while (child) {
          var next = child.nextSibling;
          if (!desiredSet.has(child)) {
            container.removeChild(child);
          }
          child = next;
        }
        var reattached = [];
        var children = container.children;
        for (var idx = 0; idx < desired.length; idx++) {
          var want = desired[idx];
          var current = children[idx];
          if (current === want) continue;
          if (!current) {
            var tailFrag = document.createDocumentFragment();
            for (var j = idx; j < desired.length; j++) {
              var tailNode = desired[j];
              if (tailNode.parentNode !== container) reattached.push(tailNode);
              tailFrag.appendChild(tailNode);
            }
            container.appendChild(tailFrag);
            break;
          }
          if (want.parentNode !== container) {
            var batchFrag = document.createDocumentFragment();
            while (
              idx < desired.length &&
              desired[idx] !== current &&
              desired[idx].parentNode !== container
            ) {
              reattached.push(desired[idx]);
              batchFrag.appendChild(desired[idx]);
              idx++;
            }
            container.insertBefore(batchFrag, current);
            idx--;
            continue;
          }
          container.insertBefore(want, current);
        }
        if (reattached.length) {
          syncReattachedCardState(reattached, opts.pMap);
          var needsReveal = false;
          for (var r = 0; r < reattached.length; r++) {
            if (
              reattached[r].classList.contains("reveal") &&
              !reattached[r].classList.contains("in")
            ) {
              needsReveal = true;
              break;
            }
          }
          if (needsReveal) wireReveal(container, false);
        }
      }

      // 2-Tier FLIR-Style Semantic & Intent Search Ontology
      var STOPWORDS = new Set([
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "has",
        "he",
        "in",
        "is",
        "it",
        "its",
        "of",
        "on",
        "that",
        "the",
        "to",
        "was",
        "were",
        "will",
        "with",
        "i",
        "me",
        "my",
        "we",
        "our",
        "you",
        "your",
        "them",
        "some",
        "any",
        "can",
        "do",
        "does",
        "give",
        "help",
        "need",
        "looking",
        "want",
        "find",
        "good",
        "best",
        "something"
      ]);

      /* SYNONYM_GROUPS holds single-word clusters only (botanical/INCI names,
       misspellings, plurals, one-word concern terms). expandQuery() below
       tokenizes the query on whitespace before ever consulting SYNONYM_MAP,
       so a multi-word member here (e.g. "facial hair") can only ever be
       *reached* as an expansion sibling of some other single-word member in
       its own group (typing "beard" pulls in "facial" and "hair" as bonus
       tokens) -- it can never itself be the trigger a shopper typed, because
       the tokenized query never contains a space. Phrase-level triggers
       ("sore muscles", "gift for him") belong in CATEGORY_TERMS instead,
       which matches against the raw, unsplit query string.
       Every group is query-side vocabulary only: it widens what a shopper's
       words match against, it never appears in product copy. A LAY symptom or
       sensory word may sit in a group so that a shopper's own wording finds a
       real cosmetic product -- "itchy", "cracked", "restless", "sore", "tired
       legs" -- and the product's own name/blurb/keywords still claim nothing.

       A NAMED DISEASE MAY NOT, and stopped on 2026-09-04. "insomnia",
       "anxiety", "arthritis", "pain" and "eczema" left these two tables that
       day, together with the CATEGORY_TERMS keys of the same names and
       "stress relief" (the "relief" in it is a 21 CFR 347/358 monograph verb).
       CATEGORY_TERMS is the sharper half of the problem: it maps a typed
       phrase straight onto PRODUCT IDS, so `eczema: ["shea-butter", ...]` was
       a literal disease-to-product mapping in a shipped file -- brief section
       7(b), and Case C-657/11 para 58, which holds that it is "irrelevant"
       that such a mapping is invisible to the user. Those words are surface 4
       now: the router above recognises them, strips them out of the query, and
       answers with the note. Recognising a condition is lawful; wiring it to a
       jar is the thing that is not.

       scripts/global-search.test.js pins both tables against
       MEDICAL_QUERY_TERMS, read from scripts/lib/search-enrichment-rules.js
       rather than re-typed, so the two lists cannot drift back together. */
      var SYNONYM_GROUPS = [
        // ---- Tier 1: botanicals, INCI names, misspellings & plurals ----
        ["lavender", "lavandula", "lavendula", "lavendar", "lavenders"],
        ["frankincense", "boswellia", "olibanum", "frankinsense", "frankencense"],
        ["arnica", "arnika"],
        ["calendula", "marigold", "calendual"],
        ["shea", "karite", "butyrospermum", "sheas"],
        ["cedarwood", "cedar"],
        ["eucalyptus", "eucalypt", "eucalyptis"],
        ["peppermint", "mentha", "mint", "pepermint", "peppermints"],
        ["chamomile", "camomile", "matricaria"],
        ["magnesium", "mag", "epsom", "magnesium sulfate"],
        ["beeswax", "cera", "wax"],
        ["witchhazel", "hamamelis"],
        ["patchouli", "patchouly"],
        ["palo", "santo"],
        // ---- Tier 2: sleep, calm & wind-down intent ----
        [
          "sleep",
          "insomniac",
          "bedtime",
          "nighttime",
          "slumber",
          "restless",
          "unwind",
          "relax",
          "relaxing",
          "relaxation",
          "calm",
          "calming",
          "wind-down",
          "anxious",
          "stressed",
          "stress",
          "sleepy",
          "drowsy"
        ],
        // ---- Tier 2: soreness, tension & recovery intent ----
        [
          "sore",
          "sores",
          "ache",
          "aches",
          "aching",
          "muscles",
          "muscle",
          "joint",
          "joints",
          "stiff",
          "stiffness",
          "sprain",
          "bruise",
          "bruises",
          "tension",
          "tight",
          "tightness",
          "cramp",
          "cramps",
          "knots",
          "workout",
          "recovery"
        ],
        // ---- Tier 2: dry / rough / irritated skin intent ----
        [
          "dry",
          "chapped",
          "cracked",
          "flaky",
          "flaking",
          "ashy",
          "rough",
          "hydration",
          "hydrating",
          "hydrate",
          "moisturizer",
          "moisturizing",
          "moisturize",
          "itchy",
          "itch",
          "windburn",
          "cuticles",
          "peeling",
          "dehydrated"
        ],
        /* ---- Tier 2: bug / outdoor-defense intent ----
         No pest and no bite. FIFRA is not the FD&C Act: 7 USC 136(u) makes an
         article a pesticide when it is intended for "repelling ... any pest",
         and 40 CFR 152.15 reaches the claim "(by labeling or otherwise)", so
         naming the pest IS the claim and there is no lay register that escapes
         it. "mosquito"/"mosquitoes"/"mosquitos"/"tick"/"ticks"/"bites"/"bite"
         went to the router on 2026-09-04, where "repellent" already was; brief
         7(g), the bug-spray paragraph. "bug" and "insect" stay: they name no
         pest and no effect, and "bug spray" is the shop's own product form. */
        [
          "bug",
          "bugs",
          "chiggers",
          "chigger",
          "gnat",
          "gnats",
          "insects",
          "insect",
          "camping",
          "hiking",
          "outdoors",
          "trail"
        ],
        // ---- Tier 2: witchy / cleansing / protection intent ----
        [
          "smudge",
          "cleansing",
          "cleanse",
          "energy",
          "smoke-free",
          "aura",
          "protection",
          "banishing",
          "banish",
          "witchy",
          "witch",
          "spell",
          "spells",
          "ritual",
          "amulet",
          "amulets",
          "talisman",
          "talismans",
          "warding"
        ],
        // ---- Tier 2: shimmer / glow intent ----
        [
          "shimmer",
          "glow",
          "glitter",
          "sparkle",
          "radiance",
          "highlight",
          "highlighter",
          "bronzer",
          "illuminator"
        ],
        // ---- Tier 2: beard / facial-hair grooming intent ----
        ["beard", "mustache", "stubble", "grooming", "beards"],
        // ---- Tier 2: bath / soak intent ----
        ["bath", "soak", "soaking", "tub", "epsom", "salts", "soaks"],
        // ---- Tier 2: exfoliation intent ----
        ["scrub", "scrubs", "exfoliant", "exfoliate", "exfoliating", "polish"],
        // ---- Tier 2: fragrance-free / sensitive-skin intent ----
        // No "hypoallergenic"/"baby-safe": substantiation claims (brief 7(g)),
        // refused in the build's table for the same reason.
        ["unscented", "fragrance-free", "sensitive", "gentle", "allergy"],
        // ---- Tier 2: gifting intent ----
        [
          "gift",
          "gifts",
          "voucher",
          "vouchers",
          "present",
          "presents",
          "certificate",
          "birthday",
          "gifting"
        ],
        // ---- Tier 2: pride / queer / Southern-goth brand vocabulary ----
        ["pride", "queer", "lgbtq", "rainbow", "stag"],
        // ---- Tier 2: scent-family vocabulary (matches the p.scent field) ----
        ["bourbon", "vanilla"],
        ["citrus", "bright", "citrusy"],
        ["woodsy", "herbal", "woods"],
        ["fresh", "crisp"]
      ];

      /* CATEGORY_TERMS maps a query phrase (checked against the *raw* query
       string, so multi-word phrases work here even though they can't as
       SYNONYM_GROUPS members) straight to product ids, adding a flat
       hypernym bonus in matchesQuery() regardless of what text happens to be
       in that product's blurb/keywords. Every id below is validated against
       assets/data/products.json by scripts/semantic-search.test.js -- a
       stale id here is a silent no-op in the browser (matchesQuery only
       ever bonuses ids present in the current product list), so the test
       exists to catch that before a shopper does. */
      var CATEGORY_TERMS = {
        // ---- deodorant ----
        deodorant: ["cream-deodorant"],
        "aluminum free": ["cream-deodorant"],
        underarm: ["cream-deodorant"],
        // ---- sleep / wind-down ----
        sleep: ["sleep-salve", "lavender-soak", "bath-tea"],
        bedtime: ["sleep-salve", "lavender-soak", "bath-tea"],
        relax: ["sleep-salve", "lavender-soak", "bath-tea"],
        relaxation: ["sleep-salve", "lavender-soak", "bath-tea"],
        calm: ["sleep-salve", "lavender-soak", "bath-tea"],
        // ---- sore muscles / joints / recovery ----
        "sore muscles": ["miracle-balm", "backroad-soak", "frankincense-salve"],
        muscle: ["miracle-balm", "backroad-soak", "frankincense-salve"],
        joint: ["miracle-balm", "backroad-soak", "frankincense-salve"],
        workout: ["backroad-soak", "miracle-balm", "frankincense-salve"],
        "post workout": ["backroad-soak", "miracle-balm", "frankincense-salve"],
        gym: ["backroad-soak", "miracle-balm", "frankincense-salve"],
        // ---- dry / rough / chapped skin ----
        "dry skin": [
          "shea-butter",
          "whipped-body-butter",
          "hand-scrub",
          "sugar-scrub",
          "frankincense-salve"
        ],
        chapped: [
          "shea-butter",
          "whipped-body-butter",
          "hand-scrub",
          "sugar-scrub",
          "frankincense-salve"
        ],
        moisturizer: [
          "shea-butter",
          "whipped-body-butter",
          "hand-scrub",
          "sugar-scrub",
          "frankincense-salve"
        ],
        hydration: [
          "shea-butter",
          "whipped-body-butter",
          "hand-scrub",
          "sugar-scrub",
          "frankincense-salve"
        ],
        "hand cream": ["hand-scrub", "miracle-balm", "shea-butter"],
        "hand lotion": ["miracle-balm", "shea-butter"],
        cuticles: ["frankincense-salve", "miracle-balm"],
        windburn: ["frankincense-salve"],
        // ---- exfoliation ----
        exfoliate: ["sugar-scrub", "hand-scrub"],
        exfoliant: ["sugar-scrub", "hand-scrub"],
        scrub: ["sugar-scrub", "hand-scrub"],
        // ---- bug / outdoor defense ----
        bug: ["bug-spray", "miracle-balm"],
        insect: ["bug-spray", "miracle-balm"],
        camping: ["bug-spray"],
        hiking: ["bug-spray"],
        outdoor: ["bug-spray"],
        // ---- witchy / cleansing / protection ----
        smudge: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
        energy: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
        clearing: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
        witchy: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
        ritual: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
        spell: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
        // ---- beard / grooming ----
        beard: ["beard-salve"],
        grooming: ["beard-salve"],
        mustache: ["beard-salve"],
        "beard oil": ["beard-salve"],
        "beard balm": ["beard-salve"],
        // ---- shimmer / glow (single-word "glow" stays shimmer-only on
        //      purpose -- "daily glow" below is the broader concern-based
        //      phrase so it doesn't dilute that directional precision) ----
        shimmer: ["shimmer-oil"],
        glow: ["shimmer-oil"],
        glitter: ["shimmer-oil"],
        highlighter: ["shimmer-oil"],
        "daily glow": [
          "miracle-balm",
          "beard-salve",
          "shimmer-oil",
          "sugar-scrub",
          "whipped-body-butter"
        ],
        // ---- fragrance-free / sensitive skin ----
        unscented: ["miracle-balm"],
        "fragrance free": ["miracle-balm"],
        "sensitive skin": ["miracle-balm"],
        hypoallergenic: ["miracle-balm"],
        // ---- vegan / plant-based (tag-based, not a haystack field, so this
        //      hypernym bonus is the only way these queries reach every
        //      vegan-tagged product) ----
        vegan: [
          "shimmer-oil",
          "hand-scrub",
          "lavender-soak",
          "backroad-soak",
          "bug-spray",
          "sugar-scrub",
          "whipped-body-butter",
          "cleansing-spray",
          "bath-tea",
          "porch-sweep-spray"
        ],
        woodsy: ["frankincense-salve", "beard-salve"],
        // ---- gifting ----
        gift: ["yallternative-gift-card"],
        voucher: ["yallternative-gift-card"],
        "gift for him": ["beard-salve", "hand-scrub", "yallternative-gift-card"],
        "gift for her": [
          "shea-butter",
          "shimmer-oil",
          "sugar-scrub",
          "whipped-body-butter",
          "yallternative-gift-card"
        ],
        "stocking stuffer": [
          "miracle-balm",
          "beard-salve",
          "protection-keychain",
          "yallternative-gift-card"
        ],
        "self care gift": [
          "sleep-salve",
          "lavender-soak",
          "shea-butter",
          "yallternative-gift-card"
        ],
        "bridesmaid gift": ["shimmer-oil", "sugar-scrub", "shea-butter"],
        "hostess gift": ["cleansing-spray", "porch-sweep-spray", "bath-tea"],
        // ---- pride / queer apparel ----
        pride: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
        queer: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
        lgbtq: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
        // ---- apparel ----
        shirt: ["unisex-tshirt", "tank-top"],
        tshirt: ["unisex-tshirt", "tank-top"],
        tank: ["tank-top"]
      };

      var SYNONYM_MAP = new Map();
      SYNONYM_GROUPS.forEach(function (group) {
        group.forEach(function (term) {
          var termNorm = term.toLowerCase().trim();
          if (!SYNONYM_MAP.has(termNorm)) {
            SYNONYM_MAP.set(termNorm, new Set());
          }
          group.forEach((sibling) => {
            if (sibling !== term) {
              SYNONYM_MAP.get(termNorm).add(sibling.toLowerCase().trim());
            }
          });
        });
      });

      /* Bilingual Spanish -> English apothecary aliases (accent-stripped).
       Kept inside the STOPWORDS..matchesQuery slice so the standalone unit
       harness in scripts/challenger-search-scoring.test.js executes the exact
       same closure without extra globals. Runs strictly AFTER medicalQueryRoute. */
      /**
       * Tokenise and widen a query -- and route it first.
       *
       * THE ROUTER LIVES HERE NOW, not in render(). It ran in the UI layer until
       * 2026-09-05, which meant the shop grid and the modal each stripped the
       * medical tokens themselves before calling in, and a caller who used the
       * engine directly got a disease word matched against the catalogue. Nothing
       * a shopper could reach did that, but "nothing reaches it" is a claim about
       * today's call sites, and the whole point of surface 4 is that a disease
       * word maps to no product -- which is a property of the engine or it is not
       * a property at all.
       *
       * The detection result rides along on the context rather than being
       * re-derived: `medical` is what renderMedicalNote() needs, and
       * `medicalOnly` is the case where the shopper typed nothing BUT medical
       * words. That second flag is load-bearing -- an empty query means "match
       * everything" to matchesQuery(), so without it one disease word would show
       * the entire catalogue -- and it is enforced inside matchesQuery() for the
       * same reason the stripping moved here.
       *
       * @param {string} rawQuery what the shopper typed, untouched.
       * @return {{exact: string, tokens: !Array<string>, expandedTokens: !Set,
       *           hypernymTargets: !Set, medical: ?Object, medicalOnly: boolean}}
       */
      function expandQuery(rawQuery) {
        var medical = medicalQueryRoute(rawQuery);
        var routed = medical ? medical.strippedQuery : rawQuery;
        var q = normalizeSearchDiacritics(typeof routed === "string" ? routed : "")
          .toLowerCase()
          .trim();
        if (!q)
          return {
            exact: "",
            tokens: [],
            expandedTokens: new Set(),
            hypernymTargets: new Set(),
            medical: medical,
            medicalOnly: !!medical
          };

        var rawTokens = q
          .replace(/[^\w\s-]/g, " ")
          .split(/\s+/)
          .filter(Boolean);
        var phraseReplaced = replaceSpanishSearchPhrases(rawTokens);
        var effectiveQ = phraseReplaced.changed ? phraseReplaced.tokens.join(" ") : q;
        var tokens = phraseReplaced.tokens.filter((w) => {
          return w.length > 1 && !STOPWORDS.has(w);
        });
        var expandedTokens = new Set(tokens);
        var hypernymTargets = new Set();

        var directAndSpanishTokens = tokens.slice();
        var aliases = SPANISH_SEARCH_ALIASES || {};
        tokens.forEach(function (t) {
          if (Object.prototype.hasOwnProperty.call(aliases, t)) {
            aliases[t].split(" ").forEach((enTok) => {
              expandedTokens.add(enTok);
              if (!directAndSpanishTokens.includes(enTok)) directAndSpanishTokens.push(enTok);
            });
          }
        });

        directAndSpanishTokens.forEach(function (t) {
          if (SYNONYM_MAP.has(t)) {
            SYNONYM_MAP.get(t).forEach(function (syn) {
              syn.split(/\s+/).forEach((st) => {
                expandedTokens.add(st);
              });
            });
          }
        });

        Object.keys(CATEGORY_TERMS).forEach(function (cat) {
          if (effectiveQ.includes(cat) || directAndSpanishTokens.includes(cat)) {
            CATEGORY_TERMS[cat].forEach((targetId) => {
              hypernymTargets.add(targetId);
            });
          }
        });

        return {
          exact: effectiveQ,
          tokens: tokens,
          expandedTokens: expandedTokens,
          hypernymTargets: hypernymTargets,
          medical: medical,
          medicalOnly: false
        };
      }

      var searchIndexProdCache = null;
      var searchIndexProdMap = null;
      function getSearchIndexProduct(id) {
        var idx = typeof window !== "undefined" ? window.YL_SEARCH_INDEX : null;
        if (!idx || !id) return null;
        if (idx.productOverlays && Object.prototype.hasOwnProperty.call(idx.productOverlays, id)) {
          return idx.productOverlays[id];
        }
        if (Array.isArray(idx.products)) {
          if (searchIndexProdCache !== idx) {
            searchIndexProdCache = idx;
            searchIndexProdMap = new Map();
            idx.products.forEach((ip) => {
              if (ip && ip.id) searchIndexProdMap.set(ip.id, ip);
            });
          }
          return searchIndexProdMap.get(id) || null;
        }
        return null;
      }

      function matchesQuery(p, qContext) {
        /* A query that was ONLY router words matches nothing -- not "everything",
         which is what an empty `exact` means one line below. The note above the
         grid is the answer; a product is not. */
        if (qContext && qContext.medicalOnly) return { matched: false, score: 0 };
        if (!qContext || !qContext.exact) return { matched: true, score: 1.0 };
        var q = qContext.exact;
        var concernNames = Array.isArray(p.concerns)
          ? p.concerns
              .map((cid) => {
                return concernLabel[cid] || cid;
              })
              .join(" ")
          : "";
        /* Boolean substring filter, not a ranking, so the bot's keywords widen
         what the shop box finds without being able to reorder anything. */
        var overlay = getSearchIndexProduct(p.id);
        var ownerKeywords = Array.isArray(overlay?.keywords)
          ? overlay.keywords
          : Array.isArray(p.keywords)
            ? p.keywords
            : [];
        var keywordList = ownerKeywords
          .concat(Array.isArray(p.autoKeywords) ? p.autoKeywords : [])
          .join(" ");
        var ingredientList = Array.isArray(p.ingredients) ? p.ingredients.join(" ") : "";
        var haystack = (
          p.name +
          " " +
          p.blurb +
          " " +
          (catLabel[p.category] || p.category) +
          " " +
          (p.scent || "") +
          " " +
          concernNames +
          " " +
          keywordList +
          " " +
          ingredientList
        ).toLowerCase();

        var score = 0;
        var isExact = false;
        var onSale = !(p.comingSoon || p.stock === 0);

        // 1. Exact Substring Match Guarantee (Floored >= 2.0, Ranked Top)
        if (haystack.includes(q)) {
          isExact = true;
          score += 2.0;
          /* More than any pile of synonyms can add: typing a product's own
           name put another product first (live audit 2026-12-11). One word
           of it only does that for something on sale today, so "spell" still
           leads with the one that can be bought. */
          if (p.name && p.name.toLowerCase().includes(q)) {
            score += onSale || q.includes(" ") ? 20 : 3;
          }
        }

        // 2. Tier 2 Hypernym Target
        if (qContext.hypernymTargets.has(p.id)) {
          score += 1.8;
        }

        // 3. Token & Synonym Coverage
        var matchedTokens = 0;
        qContext.expandedTokens.forEach((tok) => {
          if (haystack.includes(tok)) {
            matchedTokens++;
            score += 0.5;
            if (p.name && p.name.toLowerCase().includes(tok)) score += 1.0;
            if (keywordList.includes(tok)) score += 0.8;
          }
        });

        /* A single expanded token found only in an ingredient list used to
         qualify a product ("eczema" returned the keychain and both room
         mists). A match now needs an exact hit, a hypernym target, or at
         least one token that landed in the name, the keywords, or two
         places -- i.e. a score of 1.0 or more. */
        var passed =
          isExact || qContext.hypernymTargets.has(p.id) || (matchedTokens > 0 && score >= 1.0);

        // 4. Bounded typo-tolerant fallback (strictly after exact/synonym + medical routing)
        if (!passed && Array.isArray(qContext.tokens) && qContext.tokens.length) {
          var ownerFields = (
            (p.name || "") +
            " " +
            (p.scent || "") +
            " " +
            (catLabel[p.category] || p.category || "") +
            " " +
            ownerKeywords.join(" ")
          )
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .split(/\s+/)
            .filter((w) => {
              return w.length >= 4 && w.length <= 24;
            });
          var fuzzyTokens = qContext.tokens.slice(0, 6);
          var bestFuzzy = 0;
          for (var fi = 0; fi < fuzzyTokens.length; fi++) {
            var qTok = fuzzyTokens[fi];
            if (qTok.length < 4 || qTok.length > 24) continue;
            var maxDist = qTok.length <= 6 ? 1 : 2;
            for (var ci = 0; ci < ownerFields.length; ci++) {
              var dist = damerauLevenshtein(qTok, ownerFields[ci], maxDist);
              if (dist <= maxDist) {
                bestFuzzy = Math.max(bestFuzzy, dist === 1 ? 0.45 : 0.25);
                break;
              }
            }
          }
          if (bestFuzzy > 0) {
            return { matched: true, score: bestFuzzy, isExact: false };
          }
        }

        return {
          matched: passed && score > 0,
          score: score,
          isExact: isExact
        };
      }

      function render() {
        syncShopUrl();
        var pMap = getProductMap();
        var bundlesSection = qs(".bundles-section");
        if (
          state.query.trim() &&
          !shopSearchWarmSettled &&
          (!window.YL_SEARCH_INDEX ||
            (typeof hasMedicalQueryRouter === "function" && !hasMedicalQueryRouter()))
        ) {
          if (isFirstRender) {
            seedCardCacheFromStatic(grid, sortProducts(allProducts, "featured"));
            isFirstRender = false;
          }
          warmShopSearch();
          if (grid) {
            grid.innerHTML = "";
            if (grid.classList) grid.classList.remove("yl-grid-answered");
          }
          if (bundlesSection) bundlesSection.style.display = "none";
          return;
        }
        /* expandQuery() routes the query itself and hands back what it found, so
         this reads the answer rather than working it out a second time. "wound
         salve" is matched as "salve", "cure for itchy skin" as "itchy skin",
         and `medicalOnly` is the case where nothing ordinary was typed at all
         -- which matchesQuery() enforces, and which the bundle branch below
         still has to honour on its own because bundles never go through it. */
        var qCtx = expandQuery(state.query);
        var medical = qCtx.medical;
        var medicalOnly = qCtx.medicalOnly;
        var q = qCtx.exact;
        renderMedicalNote(grid, medical, "shopMedicalNote");
        setMedicalNoindex("shop", !!medical);
        /* An empty grid normally means "still loading" and draws the skeleton
         shimmer (see #shopGrid:empty in styles.css). A medical-only query
         leaves it empty on purpose, and a shimmer there would promise a
         catalogue that is never coming. */
        if (grid && grid.classList) grid.classList.toggle("yl-grid-answered", medicalOnly);

        if (isFirstRender) {
          seedCardCacheFromStatic(grid, sortProducts(allProducts, "featured"));
        }

        if (state.filter === "gift-sets") {
          var filteredBundles = filterBundlesList(
            window.YL_PRODUCTS.bundles,
            pMap,
            q,
            state.concern,
            state.scent,
            state.tags,
            state.excl,
            qCtx.expandedTokens,
            state.price,
            state.inStock
          );

          if (typeof sortProducts === "function" && state.sort && state.sort !== "featured") {
            filteredBundles = sortProducts(
              filteredBundles.map(function (b) {
                return Object.assign({}, b, { price: bundleBasePrice(b, pMap) });
              }),
              state.sort
            );
          }
          /* Same guard as the product grid below: a query that was only medical
           words has nothing ordinary left to match on, and an empty query here
           would mean "every set". */
          if (medicalOnly) filteredBundles = [];

          if (filteredBundles.length || medicalOnly) {
            grid.innerHTML = bundlesHTML(filteredBundles, pMap);
            wireReveal(grid);
          } else {
            /* Nothing was drawn here, so the empty grid went on shimmering
             like a page still loading (live audit 2026-12-11). */
            showNoResultsInGrid(grid);
          }
          isFirstRender = false;
          state.lastResultCount = filteredBundles.length;

          if (bundlesSection) bundlesSection.style.display = "none";

          if (countEl) {
            if (!filteredBundles.length) {
              sayNoMatch(countEl, "No gift sets match", q && !medical);
            } else {
              setTpl(
                countEl,
                "Showing " +
                  filteredBundles.length +
                  " of " +
                  window.YL_PRODUCTS.bundles.length +
                  " gift sets",
                "tpl.shopSetCount",
                { shown: filteredBundles.length, total: window.YL_PRODUCTS.bundles.length }
              );
            }
          }
        } else {
          var filtered =
            state.filter === "all"
              ? allProducts
              : allProducts.filter((p) => {
                  return p.category === state.filter;
                });

          if (state.concern && state.concern !== "all") {
            filtered = filtered.filter((p) => {
              return Array.isArray(p.concerns) && p.concerns.includes(state.concern);
            });
          }

          if (state.price && state.price !== "all") {
            filtered = filtered.filter((p) => {
              return productMatchesPrice(p, state.price);
            });
          }

          if (state.scent && state.scent !== "all") {
            filtered = filtered.filter((p) => {
              return (p.scent || "") === state.scent;
            });
          }

          if (state.tags.length || state.excl.length || state.inStock) {
            filtered = filtered.filter((p) => {
              return (
                (!state.inStock || isProductBuyable(p)) &&
                matchList(p.tags, state.tags) &&
                matchList(p.allergens, state.excl, 1)
              );
            });
          }

          var scoredList = [];
          filtered.forEach((p) => {
            var res = matchesQuery(p, qCtx);
            if (res.matched) {
              scoredList.push({ product: p, score: res.score });
            }
          });

          var sortedProducts;
          if (q && (!state.sort || state.sort === "featured" || state.sort === "default")) {
            scoredList.sort(function (a, b) {
              return b.score - a.score;
            });
            sortedProducts = scoredList.map((item) => {
              return item.product;
            });
          } else {
            var matchedProds = scoredList.map((item) => {
              return item.product;
            });
            sortedProducts = sortProducts(matchedProds, state.sort);
          }

          reconcileShopGrid(grid, sortedProducts, {
            eagerFirst: isFirstRender,
            medicalOnly: medicalOnly,
            pMap: pMap
          });
          isFirstRender = false;
          state.lastResultCount = sortedProducts.length;

          if (!medicalOnly && state.filter === "all") {
            renderBundles(
              window.YL_PRODUCTS,
              q,
              state.concern,
              state.scent,
              state.tags,
              state.excl,
              state.price,
              state.inStock
            );
          } else {
            if (bundlesSection) bundlesSection.style.display = "none";
          }

          if (countEl) {
            if (medicalOnly) {
              /* Deliberately empty. Every other branch here quotes the shopper's
               own words back at her, and the one thing this page must never
               render is the disease word she typed -- a rendered label is what
               FDA and the CJEU actually cite. The note above the grid is a
               live region of its own, so nothing is lost to a screen reader. */
              setTpl(countEl, "");
            } else if (!sortedProducts.length) {
              /* "that criteria" is one criterion, "--" is not a dash the rest
               of the site uses, and the copy told the shopper to reset with
               no control in the filter bar to reset with. The control does
               exist -- #resetFiltersBtn, rendered by renderCards() in the
               empty grid immediately below this line -- so say where it is
               (live audit L3). The query is quoted back only when the router
               did not recognise a medical word in it. */
              sayNoMatch(countEl, "No goods match", q && !medical);
            } else {
              var label = state.filter === "all" ? "goods" : catLabel[state.filter] || "goods";
              var concernNote =
                state.concern !== "all"
                  ? " for " + (concernLabel[state.concern] || state.concern).toLowerCase()
                  : "";
              /* Denominator is the size of the thing being counted, not the
               whole catalog: "Showing 3 of 20 salves & balms" counted salves
               against every product on the site, while the gift-set branch
               above correctly counted sets against sets, and the mismatch
               read as a bug (live audit nit). */
              var categoryTotal =
                state.filter === "all"
                  ? allProducts.length
                  : allProducts.filter((p) => {
                      return p && p.category === state.filter;
                    }).length;
              setTpl(
                countEl,
                "Showing " +
                  sortedProducts.length +
                  " of " +
                  categoryTotal +
                  " " +
                  label.toLowerCase() +
                  concernNote,
                "tpl.shopCount",
                { shown: sortedProducts.length, total: categoryTotal }
              );
            }
          }
        }
        var eyebrowProductCount = byId("eyebrowProductCount");
        if (eyebrowProductCount) {
          var activeHandmade = allProducts.filter((p) => {
            return !p.comingSoon && p.id !== "yallternative-gift-card";
          }).length;
          eyebrowProductCount.textContent = activeHandmade;
        }
        renderActiveFilters(medical);
        syncSheetApplyCount();
      }

      /* ---------- Re-anchor after a filter the SHOPPER applied ----------
       The phone's search / Filter / Sort row is sticky, so it can be used
       from anywhere in the grid. Typing "deodorant" at scrollY 9000 left the
       count reading "Showing 1 of 22 goods" with the one result 8,000px above
       the screen and the reviews section on it (2026-12 shop audit). After a
       render the shopper asked for, when the top of the grid is above the
       sticky stack, jump (instantly: a smooth scroll across 8,000px is its
       own bug, and reduced-motion shoppers must not get one) so the result
       count sits just under that stack.
       NOT called for the first render, for a hashchange (applyHashFilter
       scrolls on its own) or on a Back / bfcache restore, none of which come
       through these handlers: the browser's own scroll restoration there is
       exact and must stay that way. And a no-op whenever the grid's top is
       already on screen, which is every desktop case, where the toolbar is
       not sticky and sits right above the grid. */
      function stickyStackBottom() {
        var bottom = 0;
        var header = qs(".site-header");
        if (header) {
          var hRect = header.getBoundingClientRect();
          if (hRect.bottom > 0) bottom = hRect.bottom;
        }
        var controls = byId("shopControls");
        if (controls && window.getComputedStyle(controls).position === "sticky") {
          bottom += controls.getBoundingClientRect().height;
        }
        return Math.round(bottom);
      }

      function anchorResults() {
        if (!grid || typeof grid.getBoundingClientRect !== "function") return;
        if (typeof window !== "undefined" && window.scrollY <= 0) return;
        var stack = stickyStackBottom();
        if (grid.getBoundingClientRect().top >= stack) return;
        var chips = byId("shopActiveFilters");
        var anchor =
          chips && !chips.hidden && chips.offsetParent !== null ? chips : countEl || grid;
        var y = window.scrollY + anchor.getBoundingClientRect().top - stack - 8;
        try {
          window.scrollTo({ top: Math.max(0, y), left: 0, behavior: "instant" });
        } catch {
          window.scrollTo(0, Math.max(0, y));
        }
      }

      /* While the phone's filter sheet is open the page behind it is not
       where the shopper is looking, and body.shop-sheet-open un-sticks the
       header and the toolbar (measured: the sticky stack read 62px instead
       of 172px and the results landed under the header). The jump waits for
       the sheet to close, however it is closed. */
      var anchorWhenSheetCloses = false;
      /* What the grid holds, in order. Tapping Soaks and then All in the sheet
       ends where it began; the page jumped 2,100px anyway because any render
       armed the anchor. The jump is for a result that changed. */
      function gridSignature() {
        if (!grid || typeof grid.querySelectorAll !== "function") return "";
        return Array.from(grid.querySelectorAll("article.card[data-id]"), function (card) {
          return card.getAttribute("data-id");
        }).join("|");
      }
      var gridWhenSheetOpened = null;
      function noteSheetOpened() {
        gridWhenSheetOpened = gridSignature();
        anchorWhenSheetCloses = false;
      }
      function renderFromUser() {
        render();
        if (document.body.classList.contains("shop-sheet-open")) {
          anchorWhenSheetCloses = gridSignature() !== gridWhenSheetOpened;
          return;
        }
        anchorResults();
      }

      /* The sheet's primary button says what closing it will show: filters
       apply live, so a bare "Apply" promised a step that does not exist. The
       CMS word stays (shop.filterUi.applyButton) and the count follows it:
       "Apply (5 results)". */
      function sayNoMatch(el, lead, quoteIt) {
        var tail = " \u2014 try resetting your filters with the button below.";
        var typed = state.query.trim();
        if (quoteIt)
          setTpl(el, lead + ' "' + typed + '"' + tail, "tpl.shopNoMatch", { query: typed });
        else setTpl(el, lead + " those filters" + tail, "tpl.shopNoMatchFilters", {});
      }

      var sheetApplyCount = byId("shopSheetApplyCount");
      function syncSheetApplyCount() {
        if (!sheetApplyCount) return;
        var n = Number(state.lastResultCount) || 0;
        setTpl(
          sheetApplyCount,
          "(" + n + (n === 1 ? " result)" : " results)"),
          n === 1 ? "tpl.sheetResultsOne" : "tpl.sheetResultsOther",
          { count: n }
        );
        var filterSheet = byId("shopFilterSheet");
        var sheetOpen = !!(filterSheet && (filterSheet.open || filterSheet.hasAttribute("open")));
        if (sheetOpen && a11y && typeof a11y.announce === "function") {
          var announcement = (sheetApplyCount.textContent || "")
            .trim()
            .replace(/^\((.*)\)$/, "$1")
            .trim();
          if (announcement) {
            a11y.announce(announcement, { container: filterSheet });
          }
        }
      }

      /* ---------- Active-filter chips + phone Filter badge ----------
       One chip per non-default control (category, concern, scent, search),
       each removable on its own, plus "Clear all". Rendered on every
       render() so the chips, the badge on the phone Filter button and the
       URL (syncShopUrl) can never disagree about what is applied. Removing
       a chip goes through the control it mirrors -- a click on the "All"
       pill, a change on the select -- so the pills' own aria-pressed state
       and every listener attached to them stay the single source of truth.
       The markup is static in shop.html (hidden on desktop, where the full
       toolbar is always visible), so this is a no-op off the shop page. */
      var activeFiltersWrap = byId("shopActiveFilters");
      var activeFiltersList = byId("shopActiveFiltersList");
      var filterCountBadge = byId("shopFilterCount");
      var filterOpenBtn = byId("shopFilterOpenBtn");

      function btnLabel(container, attr, val) {
        var el = findAttrEl(container, attr, val);
        return el ? el.textContent.trim() : val;
      }

      function renderActiveFilters(medical) {
        var chips = [];
        if (state.filter !== "all") {
          chips.push({ kind: "category", label: catLabel[state.filter] || state.filter });
        }
        if (state.concern !== "all") {
          chips.push({ kind: "concern", label: concernLabel[state.concern] || state.concern });
        }
        if (state.price !== "all") {
          chips.push({ kind: "price", label: btnLabel(priceRow, "data-price", state.price) });
        }
        if (state.scent !== "all") chips.push({ kind: "scent", label: state.scent });
        state.tags.forEach((t) => {
          chips.push({ kind: "tag", value: t, label: btnLabel(tagRow, "data-tag", t) });
        });
        state.excl.forEach((a) => {
          chips.push({
            kind: "allergen",
            value: a,
            label: btnLabel(allergenRow, "data-exclude-allergen", a)
          });
        });
        if (state.inStock) {
          chips.push({
            kind: "instock",
            label: inStockBtn ? inStockBtn.textContent.trim() : "In-Stock Only"
          });
        }
        var q = String((medical ? medical.strippedQuery : state.query) || "").trim();
        if (q) chips.push({ kind: "q", label: "“" + q + "”" });
        /* The badge counts filters, not the search: the search box is always
         on screen next to the button, so its own text is its indicator. */
        var filterCount = chips.filter((c) => {
          return c.kind !== "q";
        }).length;
        if (filterCountBadge) {
          filterCountBadge.textContent = String(filterCount);
          filterCountBadge.hidden = filterCount === 0;
        }
        if (filterOpenBtn) {
          if (filterCount > 0) {
            filterOpenBtn.setAttribute(
              "aria-describedby",
              "shopActiveFiltersLabel shopFilterCount"
            );
          } else {
            filterOpenBtn.removeAttribute("aria-describedby");
          }
        }
        if (!activeFiltersWrap || !activeFiltersList) return;
        activeFiltersWrap.hidden = chips.length === 0;
        activeFiltersList.innerHTML = chips
          .map((c) => {
            var safeIdVal = c.value
              ? "-" +
                String(c.value).replace(/[^A-Za-z0-9_-]/g, function (ch) {
                  return "_" + ch.charCodeAt(0).toString(16) + "_";
                })
              : "";
            var id = "shopChipLabel-" + c.kind + safeIdVal;
            /* aria-labelledby: the hidden shared "Remove" span first, then the
             chip's own label -- "Remove Salves & Balms" -- with no string
             assembled in JS, so both halves stay translatable text nodes. */
            return (
              '<button type="button" class="shop-chip" data-chip="' +
              c.kind +
              '"' +
              (c.value ? ' data-chip-value="' + attrEsc(c.value) + '"' : "") +
              ' aria-labelledby="shopChipRemoveLabel ' +
              id +
              '"><span id="' +
              id +
              '">' +
              attrEsc(c.label) +
              '</span><span class="shop-chip-x" aria-hidden="true">×</span></button>'
            );
          })
          .join("");
      }

      function clearOneFilter(kind, value) {
        var allPill;
        if (kind === "category") {
          allPill = row.querySelector('.filter-pill[data-filter="all"]');
          if (allPill) allPill.click();
        } else if (kind === "concern" && concernRow) {
          allPill = concernRow.querySelector('.concern-pill[data-concern="all"]');
          if (allPill) allPill.click();
        } else if (kind === "price" && priceRow) {
          allPill = priceRow.querySelector('.concern-pill[data-price="all"]');
          if (allPill) allPill.click();
        } else if (kind === "scent" && scentSelect) {
          scentSelect.value = "all";
          scentSelect.dispatchEvent(new Event("change"));
        } else if (kind === "tag" || kind === "allergen" || kind === "instock") {
          if (kind === "tag") toggleListValue(state.tags, value);
          else if (kind === "allergen") toggleListValue(state.excl, value);
          else state.inStock = false;
          syncAttrButtons();
          renderFromUser();
        } else if (kind === "q") {
          if (searchInput) searchInput.value = "";
          state.query = "";
          renderFromUser();
        }
      }

      if (activeFiltersList) {
        activeFiltersList.addEventListener("click", (e) => {
          var chip = e.target.closest(".shop-chip[data-chip]");
          if (!chip) return;
          clearOneFilter(chip.getAttribute("data-chip"), chip.getAttribute("data-chip-value"));
          /* The chip just clicked is gone; keep the keyboard somewhere useful. */
          var next = activeFiltersList.querySelector(".shop-chip");
          (next || filterOpenBtn || searchInput || row).focus();
        });
      }

      row.addEventListener("click", (e) => {
        var btn = e.target.closest(".filter-pill");
        if (!btn) return;
        var nextFilter = btn.getAttribute("data-filter");
        if (nextFilter === state.filter) return;
        state.filter = nextFilter;
        syncBtns(row, "data-filter", [state.filter]);
        renderFromUser();
      });

      if (concernRow) {
        concernRow.addEventListener("click", (e) => {
          var btn = e.target.closest(".concern-pill");
          if (!btn) return;
          var nextConcern = btn.getAttribute("data-concern");
          if (nextConcern === state.concern) return;
          state.concern = nextConcern;
          syncBtns(concernRow, "data-concern", [state.concern]);
          renderFromUser();
        });
      }

      if (priceRow) {
        priceRow.addEventListener("click", (e) => {
          var btn = e.target.closest(".concern-pill[data-price]");
          if (!btn) return;
          var nextPrice = btn.getAttribute("data-price");
          if (nextPrice === state.price) return;
          state.price = nextPrice;
          syncBtns(priceRow, "data-price", [state.price]);
          renderFromUser();
        });
      }

      function toggleListValue(list, val) {
        var idx = list.indexOf(val);
        if (idx === -1) list.push(val);
        else list.splice(idx, 1);
      }
      if (tagRow) {
        tagRow.addEventListener("click", (e) => {
          var b = e.target.closest("[data-tag],#inStockToggleBtn");
          if (!b) return;
          if (b === inStockBtn) state.inStock = !state.inStock;
          else toggleListValue(state.tags, b.getAttribute("data-tag"));
          syncAttrButtons();
          renderFromUser();
        });
      }
      if (allergenRow) {
        allergenRow.addEventListener("click", (e) => {
          var b = e.target.closest("[data-exclude-allergen]");
          if (!b) return;
          toggleListValue(state.excl, b.getAttribute("data-exclude-allergen"));
          syncAttrButtons();
          renderFromUser();
        });
      }

      function selectHasOption(select, value) {
        return [...(select.options || [])].some((o) => {
          return o.value === value;
        });
      }

      /* Mirror the toolbar into the address bar (replaceState: no history
       spam) so "Soaks + Dry Skin + Price: Low to High" can be shared, saved
       and returned to with Back -- until 2026-09-09 every click here left
       the URL at plain /shop.html. Only this toolbar's own keys are touched;
       anything else on the query string (?lang=, ?market-alerts=) is kept.
       A category hash (#soaks) is dropped once a category is chosen here,
       because the hash would win over ?category= on the next load. */
      var urlSyncReady = false;
      function syncShopUrl() {
        if (!urlSyncReady || typeof history === "undefined" || !history.replaceState) return;
        try {
          var params = new URLSearchParams(window.location.search);
          params.delete("filter");
          params.delete("vibe");
          var setOrDrop = function (key, value, isDefault) {
            if (value && !isDefault) params.set(key, value);
            else params.delete(key);
          };
          setOrDrop("category", state.filter, state.filter === "all");
          setOrDrop("concern", state.concern, state.concern === "all");
          setOrDrop("price", state.price, state.price === "all");
          setOrDrop("scent", state.scent, state.scent === "all");
          setOrDrop("tags", state.tags.join(","), !state.tags.length);
          setOrDrop("exclude", state.excl.join(","), !state.excl.length);
          setOrDrop("inStock", "1", !state.inStock);
          setOrDrop("sort", state.sort, !sortSelect || state.sort === sortSelect.options[0].value);
          setOrDrop("q", String(state.query || "").trim(), !String(state.query || "").trim());
          var hash = window.location.hash.replace("#", "");
          var hashIsCategory = categories.some((c) => {
            return c.id === hash;
          });
          var hashIsConcern = concerns.some((c) => {
            return c.id === hash;
          });
          var query = params.toString();
          var next =
            window.location.pathname +
            (query ? "?" + query : "") +
            (hash && !hashIsCategory && !hashIsConcern ? "#" + hash : "");
          var current = window.location.pathname + window.location.search + window.location.hash;
          if (next !== current) history.replaceState(history.state, "", next);
        } catch {
          /* a URL that cannot be written is not worth breaking the shop for */
        }
      }

      function handleResetFilters() {
        clearFilters();
        renderFromUser();
      }

      function clearFilters() {
        state.filter = "all";
        state.concern = "all";
        state.price = "all";
        state.scent = "all";
        state.tags = [];
        state.excl = [];
        state.inStock = false;
        state.query = "";
        var shopSearchEl = searchInput || document.getElementById("shopSearch");
        if (shopSearchEl) shopSearchEl.value = "";
        var scentSelectEl = scentSelect || byId("scentSelect");
        if (scentSelectEl) scentSelectEl.value = "all";
        syncBtns(row, "data-filter", ["all"]);
        syncBtns(concernRow, "data-concern", ["all"]);
        syncBtns(priceRow, "data-price", ["all"]);
        syncAttrButtons();
      }

      if (grid) {
        grid.addEventListener("click", (e) => {
          var btn = e.target.closest("#resetFiltersBtn");
          if (btn) {
            handleResetFilters();
            return;
          }
          var chip = e.target.closest(".yl-no-results .search-chip");
          if (chip) {
            e.preventDefault();
            applyShopChipQuery(chip.getAttribute("data-search-query") || chip.textContent.trim(), {
              resetFirst: true
            });
            return;
          }
          var quizLink = e.target.closest("[data-shop-quiz-open]");
          if (quizLink) {
            var ui = typeof getShopSearchUi === "function" ? getShopSearchUi() : null;
            if (ui) ui.openQuizFromNoResults(e);
          }
        });
      }

      var resetBtn = byId("resetFiltersBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", handleResetFilters);
      }

      if (sortSelect) {
        sortSelect.addEventListener("change", () => {
          if (sortSelect.value === state.sort) return;
          state.sort = sortSelect.value;
          renderFromUser();
        });
      }

      var shopSearchWarmPromise = null;
      var shopSearchWarmSettled = false;
      var shopPopoverApi = null;
      var pendingRecordQuery = "";

      function recordShopSearch(rawQuery) {
        var clean = String(rawQuery || "").trim();
        if (!clean || state.lastResultCount <= 0) return;
        var ui = typeof getShopSearchUi === "function" ? getShopSearchUi() : null;
        if (ui) {
          ui.recordSearch(clean, state.lastResultCount, medicalQueryRoute);
          pendingRecordQuery = "";
        } else {
          pendingRecordQuery = clean;
          warmShopSearch();
        }
      }

      function applyShopChipQuery(query, opts) {
        var clean = String(query || "").trim();
        if (!clean) return;
        if (opts && opts.resetFirst) clearFilters();
        if (searchInput) searchInput.value = clean;
        state.query = clean;
        if (shopPopoverApi) shopPopoverApi.close();
        renderFromUser();
        recordShopSearch(clean);
      }

      function syncShopPopover(openIfEmpty) {
        var ui = typeof getShopSearchUi === "function" ? getShopSearchUi() : null;
        if (!shopPopoverApi && ui && searchInput) {
          shopPopoverApi = ui.initPopover({
            form: byId("shopSearchForm") || searchInput.form,
            input: searchInput,
            popover: byId("shopSearchPopover"),
            onSelectQuery: applyShopChipQuery
          });
        }
        if (!shopPopoverApi || !searchInput) return;
        if (searchInput.value.trim()) shopPopoverApi.close();
        else if (openIfEmpty) shopPopoverApi.open();
      }

      function warmShopSearch() {
        var needIdx = !window.YL_SEARCH_INDEX;
        var needMedical = typeof hasMedicalQueryRouter === "function" && !hasMedicalQueryRouter();
        var needUi =
          typeof ensureShopSearchUiLoaded === "function" &&
          !(typeof getShopSearchUi === "function" && getShopSearchUi());
        var needMod = !needUi && typeof hasGlobalSearch === "function" && !hasGlobalSearch();
        if (!needIdx && !needMedical && !needMod && !needUi) {
          shopSearchWarmSettled = true;
          syncShopPopover(false);
          return;
        }
        if (shopSearchWarmPromise) return;
        shopSearchWarmSettled = false;
        var jobs = [];
        if (needIdx && typeof ensureSearchIndexLoaded === "function") {
          jobs.push(Promise.resolve(ensureSearchIndexLoaded()).catch(() => null));
        }
        if (needMedical && typeof ensureMedicalQueryRouterLoaded === "function") {
          jobs.push(Promise.resolve(ensureMedicalQueryRouterLoaded()).catch(() => null));
        }
        if (needUi) {
          jobs.push(Promise.resolve(ensureShopSearchUiLoaded()).catch(() => null));
        } else if (needMod && typeof ensureGlobalSearchLoaded === "function") {
          jobs.push(Promise.resolve(ensureGlobalSearchLoaded()).catch(() => null));
        }
        shopSearchWarmPromise = Promise.all(jobs).then(() => {
          shopSearchWarmPromise = null;
          shopSearchWarmSettled = true;
          if (state.query.trim() && typeof window !== "undefined" && window.YL_PRODUCTS) render();
          if (pendingRecordQuery && state.query.trim() === pendingRecordQuery) {
            recordShopSearch(pendingRecordQuery);
          }
          var ui = typeof getShopSearchUi === "function" ? getShopSearchUi() : null;
          if (ui && noResultsEl && noResultsEl.parentNode) ui.syncNoResults(noResultsEl);
          syncShopPopover(
            typeof document !== "undefined" && document.activeElement === searchInput
          );
        });
      }

      if (searchInput) {
        // Light debounce -- purely a courtesy against re-rendering on every
        // keystroke of a fast typist; even with ~20 products it's imperceptible
        // either way, but it's free and it's the right habit.
        var debounceTimer;
        var analyticsTimer;
        var lastTrackedQuery = "";
        searchInput.addEventListener("focus", function () {
          warmShopSearch();
          syncShopPopover(true);
        });
        searchInput.addEventListener("input", function () {
          warmShopSearch();
          pendingRecordQuery = "";
          clearTimeout(debounceTimer);
          clearTimeout(analyticsTimer);
          var value = searchInput.value;
          syncShopPopover(
            typeof document !== "undefined" && document.activeElement === searchInput
          );

          // Fast debounce for UI updates
          debounceTimer = setTimeout(function () {
            state.query = value;
            renderFromUser();
          }, 150);

          // Slow debounce for analytics (wait until they finish typing)
          analyticsTimer = setTimeout(function () {
            if (
              value.trim().length > 2 &&
              value !== lastTrackedQuery &&
              typeof window.plausible === "function"
            ) {
              /* The raw query used to be sent as an event property. Shop
               search is where people type "eczema on my toddler", their own
               name, or an order number -- none of which belongs in an
               analytics dashboard. The two things worth measuring are how
               much they typed and whether the catalogue had an answer. */
              window.plausible("Site Search", {
                props: {
                  length: value.trim().length,
                  hasResults: state.lastResultCount > 0
                }
              });
              lastTrackedQuery = value;
            }
          }, 1500);
        });
        searchInput.addEventListener("search", () => {
          warmShopSearch();
          clearTimeout(debounceTimer);
          state.query = searchInput.value;
          syncShopPopover(
            typeof document !== "undefined" && document.activeElement === searchInput
          );
          renderFromUser();
        });
        /* The FORM, not the input. This used to look up "shopSearch" -- the
         <input> -- and listen for `submit` on it; inputs never receive
         submit, so preventDefault() never ran and Enter reloaded shop.html
         as ?q=..., throwing away every other filter (and the WebMCP
         agentInvoked branch below was dead). Red team, 2026-10-09. */
        var searchForm = byId("shopSearchForm") || searchInput.form;
        if (searchForm) {
          searchForm.addEventListener("submit", function (e) {
            e.preventDefault();
            warmShopSearch();
            // Enter filters now rather than waiting out the input debounce.
            clearTimeout(debounceTimer);
            state.query = searchInput.value;
            if (shopPopoverApi) shopPopoverApi.close();
            renderFromUser();
            recordShopSearch(state.query);
            // For WebMCP agents: respond immediately with the filtered state
            if (e.agentInvoked && typeof e.respondWith === "function") {
              e.respondWith(
                Promise.resolve(
                  "Search complete. The shop catalog is now filtered to show matching products."
                )
              );
            }
          });
        }
      }

      // Deep-linking: URL search params (?vibe=... / ?concern=... / ?category=...) and hash #apparel / #sore-muscles
      function readUrlFilters() {
        try {
          var searchParams = new URLSearchParams(window.location.search);
          /* `vibe` means two different things. The shop's own filter uses the
         catalog's concern ids (sleep-relaxation, dry-skin, ...), but the
         apothecary quiz's FIRST QUESTION is also called `vibe`, with its own
         vocabulary (gothic-calm, ritual-rest, ...). A link built from a quiz
         answer therefore matched nothing and silently showed the whole
         catalog (live audit, 2026-09-16).
         Each first-question answer now carries `shopConcern` in quiz.json
         naming the shelf it opens (quizVibeShopConcern), so `?vibe=` honours
         both vocabularies. It is CMS data, not a table in here, so the shop
         owner can retarget a vibe without a developer. Only `?vibe=` is
         remapped -- `?concern=` is always a shelf id -- and an unknown or
         misspelled value simply falls through to the old no-op rather than
         filtering to the wrong shelf. */
          var urlVibe = searchParams.get("vibe");
          var urlConcern =
            quizVibeShopConcern(urlVibe, window.YL_CONTENT && window.YL_CONTENT.quiz) ||
            urlVibe ||
            searchParams.get("concern");
          if (
            urlConcern &&
            concerns.some((c) => {
              return c.id === urlConcern;
            })
          ) {
            state.concern = urlConcern;
            syncBtns(concernRow, "data-concern", [urlConcern]);
          }

          var urlCat = searchParams.get("category") || searchParams.get("filter");
          if (
            urlCat &&
            categories.some((c) => {
              return c.id === urlCat;
            })
          ) {
            state.filter = urlCat;
            syncBtns(row, "data-filter", [urlCat]);
          }
          /* The rest of the toolbar state, so a filtered view survives a share,
         a bookmark and the back button (syncShopUrl below writes these).
         Each value is validated against the control's own options. */
          var urlSort = searchParams.get("sort");
          if (urlSort && sortSelect && selectHasOption(sortSelect, urlSort)) {
            sortSelect.value = urlSort;
            state.sort = urlSort;
          }
          var urlScent = searchParams.get("scent");
          if (urlScent && scentSelect && selectHasOption(scentSelect, urlScent)) {
            scentSelect.value = urlScent;
            state.scent = urlScent;
          }
          var urlPrice = searchParams.get("price");
          if (
            urlPrice &&
            priceRow &&
            [...priceRow.querySelectorAll("[data-price]")].some((b) => {
              return b.getAttribute("data-price") === urlPrice;
            })
          ) {
            state.price = urlPrice;
            syncBtns(priceRow, "data-price", [urlPrice]);
          }
          var readListParam = function (key, root, attr, dest) {
            var raw = searchParams.get(key);
            if (!raw || !root) return;
            raw.split(",").forEach((v) => {
              v = v.trim();
              if (v && findAttrEl(root, attr, v) && !dest.includes(v)) dest.push(v);
            });
          };
          readListParam("tags", tagRow, "data-tag", state.tags);
          readListParam("exclude", allergenRow, "data-exclude-allergen", state.excl);
          if (searchParams.get("inStock") === "1") state.inStock = true;
          syncAttrButtons();
          /* ?q= is also the SearchAction target index.html's WebSite JSON-LD
         advertises to search engines. */
          var urlQuery = searchParams.get("q");
          if (urlQuery && searchInput) {
            searchInput.value = String(urlQuery).slice(0, 120);
            state.query = searchInput.value;
            if (state.query.trim()) warmShopSearch();
          }
        } catch {
          /* Ignore search param parsing failure */
        }
      }
      readUrlFilters();

      /* Reads #salves / #sleep-and-calm style hashes into the filters. Run on
       load and again on hashchange: the footer's category links on shop.html
       itself only change the hash, and with no listener they changed the URL
       and nothing else (2026-12 audit). */
      function applyHashFilter() {
        var hash = window.location.hash.replace("#", "");
        var hashIsCategory =
          hash &&
          categories.some((c) => {
            return c.id === hash;
          });
        var hashIsConcern =
          hash &&
          concerns.some((c) => {
            return c.id === hash;
          });

        if (hashIsCategory) {
          state.filter = hash;
          syncBtns(row, "data-filter", [hash]);
        } else if (hashIsConcern) {
          state.concern = hash;
          syncBtns(concernRow, "data-concern", [hash]);
        }

        if (hashIsCategory || hashIsConcern) {
          /* No element carries the category or vibe id, so the browser cannot scroll to
           it; bring the filtered grid into view ourselves. */
          var catalogAnchor = byId("shop-catalog") || row;
          window.requestAnimationFrame(function () {
            try {
              catalogAnchor.scrollIntoView({ block: "start" });
            } catch {
              /* older engines: leave the page where it is */
            }
          });
        }
        return !!(hashIsCategory || hashIsConcern);
      }
      applyHashFilter();
      window.addEventListener("hashchange", () => {
        if (applyHashFilter()) render();
        showSetFromHash();
      });
      /* Back and Forward change the query, not the hash (syncShopUrl turns
       #soaks into ?category=soaks), so the URL went back and the products
       stayed where they were (live audit 2026-12-11). */
      window.addEventListener("popstate", () => {
        clearFilters();
        if (sortSelect) {
          sortSelect.selectedIndex = 0;
          state.sort = sortSelect.value;
        }
        readUrlFilters();
        applyHashFilter();
        render();
      });

      /* #set-<id> or #bundle-<id>: one gift set, from a quiz match, PDP link, or
       search result. The link used to open the whole list of sets and leave
       the shopper to find theirs. */
      function showSetFromHash() {
        var wanted = /^#(?:set|bundle)-([a-z0-9-]+)$/.exec(window.location.hash);
        if (!wanted) return;
        var find = function () {
          return Array.from(qsa('[data-bundle-id="' + wanted[1] + '"]')).filter((el) => {
            return el.offsetParent !== null;
          })[0];
        };
        var card = find();
        if (!card) {
          clearFilters();
          state.filter = "gift-sets";
          render();
          card = find();
        }
        if (!card) return;
        card.setAttribute("tabindex", "-1");
        card.focus({ preventScroll: true });
        card.scrollIntoView({ behavior: "instant", block: "center" });
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(function () {
            card.scrollIntoView({ behavior: "instant", block: "center" });
            window.requestAnimationFrame(function () {
              card.scrollIntoView({ behavior: "instant", block: "center" });
            });
          });
        }
      }
      if (document.readyState === "complete") showSetFromHash();
      else window.addEventListener("load", showSetFromHash);

      /* ---------- Phone bottom sheet (<=767px) ----------
       The toolbar above the grid was a 520px wall of pills at 375px wide,
       with the first product 1535px down the page. On phones the SAME
       nodes -- #filterRow, #concernFilterWrap, .shop-sort (scent + sort) and
       the Track Order button -- are moved into #shopFilterSheet and a slot
       below the policy note, and moved back to their original places when
       the viewport grows. Moving rather than cloning keeps every id, class,
       data-attribute and listener (the delegated click handlers above are
       on `row` and `concernRow` themselves), so a script or a test that
       calls .click() on a hidden pill still filters the grid exactly as
       before; only what a shopper SEES changes. */
      function initShopFilterSheet() {
        var sheet = byId("shopFilterSheet");
        var controls = byId("shopControls");
        var sortOpenBtn = byId("shopSortOpenBtn");
        var sheetTitle = byId("shopFilterSheetTitle");
        var closeBtn = byId("shopFilterSheetClose");
        var applyBtn = byId("shopSheetApplyBtn");
        var sheetClearBtn = byId("shopSheetClearBtn");
        var chipsClearBtn = byId("shopClearFiltersBtn");
        if (!sheet || !controls || !filterOpenBtn) return;

        function readOriginalText(el) {
          if (!el) return "";
          if (el.childNodes && el.childNodes.length) {
            for (var i = 0; i < el.childNodes.length; i++) {
              var child = el.childNodes[i];
              if (child && child.nodeType === 3 && child.__ylOriginalText !== undefined) {
                var orig = String(child.__ylOriginalText).trim();
                if (orig) return orig;
              }
            }
          }
          return (el.textContent || "").trim();
        }
        var filterOpenLabel =
          typeof filterOpenBtn.querySelector === "function"
            ? filterOpenBtn.querySelector("span:not(.shop-filter-count)")
            : null;
        var phoneSheetTitle = readOriginalText(sheetTitle);
        var desktopSheetTitle = readOriginalText(filterOpenLabel) || phoneSheetTitle;

        /* Both Clear buttons say the same CMS word; the chips-row one carries
         the marker (build-data fills a marker once per page). */
        if (sheetClearBtn && chipsClearBtn && chipsClearBtn.textContent.trim()) {
          sheetClearBtn.textContent = chipsClearBtn.textContent.trim();
        }
        if (chipsClearBtn) chipsClearBtn.addEventListener("click", handleResetFilters);
        if (sheetClearBtn) sheetClearBtn.addEventListener("click", handleResetFilters);

        var moves = [
          { node: byId("filterRow"), slot: "shopSheetCategorySlot" },
          { node: qs("#shopControls .shop-sort"), slot: "shopSheetSortSlot" },
          { node: byId("shopCount"), slot: "shopMobileCountSlot" }
        ].filter((m) => {
          return m.node && byId(m.slot);
        });
        moves.forEach((m) => {
          m.home = m.node.parentNode;
          m.next = m.node.nextSibling;
        });
        var phoneMQ = window.matchMedia("(max-width: 767px)");
        var onPhone = false;

        function syncSheetTitle() {
          if (!sheetTitle) return;
          var baseTitle = phoneMQ.matches ? phoneSheetTitle : desktopSheetTitle;
          if (!baseTitle) return;
          var translator = window.YL_TRANSLATOR;
          var lang =
            translator && typeof translator.getCurrentLanguage === "function"
              ? translator.getCurrentLanguage()
              : "en";
          if (lang && lang !== "en" && typeof translator.translateTree === "function") {
            sheetTitle.textContent = baseTitle;
            translator.translateTree(sheetTitle, lang);
          } else if (sheetTitle.textContent.trim() !== baseTitle) {
            sheetTitle.textContent = baseTitle;
          }
        }

        function moveIn() {
          if (onPhone) return;
          onPhone = true;
          moves.forEach((m) => {
            byId(m.slot).appendChild(m.node);
          });
        }
        function moveOut() {
          if (!onPhone) return;
          onPhone = false;
          if (sheet.open) closeSheet();
          moves.forEach((m) => {
            if (m.next && m.next.parentNode === m.home) m.home.insertBefore(m.node, m.next);
            else m.home.appendChild(m.node);
          });
        }

        var lastShopBarTop = -1;
        function applyBarTop(bottom) {
          if (!phoneMQ.matches) return;
          if (bottom > 0 && bottom < 200 && bottom !== lastShopBarTop) {
            lastShopBarTop = bottom;
            controls.style.setProperty("--shop-bar-top", bottom + "px");
          }
        }

        function applyViewport() {
          if (phoneMQ.matches) {
            moveIn();
            if (getHdrBottom() >= 0) {
              applyBarTop(getHdrBottom());
              scheduleHeaderBottom();
            }
          } else {
            moveOut();
          }
          syncSheetTitle();
        }

        var lastTrigger = null;
        var isOpen = false;
        var savedSheetY = 0;

        function setExpanded(open) {
          [filterOpenBtn, sortOpenBtn].forEach((b) => {
            if (b) b.setAttribute("aria-expanded", open ? "true" : "false");
          });
        }

        function openSheet(trigger, focusTarget) {
          lastTrigger = trigger || document.activeElement;
          sheet._ylOpener = lastTrigger;
          if (typeof sheet.showModal === "function") {
            if (!sheet.open) sheet.showModal();
          } else {
            sheet.setAttribute("open", "");
          }
          if (a11y && typeof a11y.announce === "function") {
            a11y.announce("", { container: sheet });
          }
          isOpen = true;
          savedSheetY = window.scrollY;
          noteSheetOpened();
          document.body.classList.add("shop-sheet-open");
          setExpanded(true);
          var target = focusTarget && !focusTarget.hidden ? focusTarget : closeBtn;
          if (target && typeof target.focus === "function") {
            try {
              target.focus({ preventScroll: true });
            } catch {
              target.focus();
            }
            /* The sheet body scrolls; a control below the fold (Sort sits under
             the category and concern groups) would be focused but unseen. */
            if (target !== closeBtn && typeof target.scrollIntoView === "function") {
              try {
                target.scrollIntoView({ block: "center" });
              } catch {
                /* older engines: the focus alone is still correct */
              }
            }
          }
        }

        function afterClose() {
          if (!isOpen) return;
          isOpen = false;
          document.body.classList.remove("shop-sheet-open");
          setExpanded(false);
          var back = lastTrigger;
          lastTrigger = null;
          var handedOff =
            a11y &&
            typeof a11y.hasOtherModalDialog === "function" &&
            a11y.hasOtherModalDialog(sheet);
          if (!handedOff) {
            /* The phone triggers are display:none at desktop widths, so after a
             rotate-with-sheet-open the trigger cannot take focus; the search
             box (always visible) is the nearest sensible landing. */
            if (back && back?.focus && document.contains(back) && back.offsetParent !== null) {
              /* preventScroll: handing focus back to the sticky Filter button
               walked the page 6px (scroll-padding) every time the sheet
               closed, changed or not. */
              try {
                back.focus({ preventScroll: true });
              } catch {
                back.focus();
              }
            } else {
              var landing = byId("shopSearch");
              if (landing && typeof landing.focus === "function")
                landing.focus({ preventScroll: true });
            }
          }
          if (anchorWhenSheetCloses) {
            anchorWhenSheetCloses = false;
            anchorResults();
          } else if (window.scrollY !== savedSheetY) {
            window.scrollTo({ top: savedSheetY, behavior: "instant" });
          }
        }

        function closeSheet() {
          if (typeof sheet.close === "function" && sheet.open) {
            sheet.close();
          } else {
            sheet.removeAttribute("open");
            afterClose();
          }
        }

        /* Escape fires `cancel` then `close`; close() fires `close`; either
         way the one `close` handler restores scroll and focus. */
        sheet.addEventListener("close", afterClose);
        sheet.addEventListener("click", (e) => {
          /* A click on the dialog element itself is a click on the backdrop:
           every real control is inside the header/body/footer wrappers. */
          if (e.target === sheet) closeSheet();
        });
        if (closeBtn) closeBtn.addEventListener("click", closeSheet);
        if (applyBtn) applyBtn.addEventListener("click", closeSheet);

        filterOpenBtn.addEventListener("click", () => {
          if (sheet.open) {
            closeSheet();
            return;
          }
          openSheet(filterOpenBtn, closeBtn);
        });
        if (sortOpenBtn) {
          sortOpenBtn.addEventListener("click", () => {
            if (sheet.open) {
              closeSheet();
              return;
            }
            openSheet(sortOpenBtn, sortSelect);
          });
        }

        watchHeaderBottom(applyBarTop);
        applyViewport();
        phoneMQ.addEventListener("change", applyViewport);
        document.addEventListener("yl-language-changed", syncSheetTitle);
      }
      initShopFilterSheet();

      /* On a phone the hero intro is clamped to two lines (styles.css) so the
       first products make the first screen; this is the way to the rest of
       it. One-way: once open it stays open, and focus moves to the text so
       the button's disappearance does not drop the keyboard on <body>. The
       full text is in the DOM either way, so a screen reader and a crawler
       always get all of it. */
      var ledeMoreBtn = byId("shopLedeMoreBtn");
      var ledeEl = byId("shopLede");
      if (ledeMoreBtn && ledeEl) {
        ledeMoreBtn.addEventListener("click", () => {
          ledeEl.classList.add("is-expanded");
          ledeMoreBtn.hidden = true;
          ledeEl.setAttribute("tabindex", "-1");
          try {
            ledeEl.focus({ preventScroll: true });
          } catch {
            ledeEl.focus();
          }
        });
      }

      render();
      /* Armed only now: the first render must not rewrite the URL the shopper
       arrived on (a #category link, a shared ?concern= link) -- from here on
       every toolbar change is mirrored. */
      urlSyncReady = true;
    }

    return {
      buildFilters: buildFilters,
      parsePickupMarketParam: parsePickupMarketParam,
      handlePickupMarketDeepLink: handlePickupMarketDeepLink
    };
  };

  root.YL_SHOP_FILTERS = makeShopFilters;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeShopFilters;
  }
})(typeof window !== "undefined" ? window : globalThis);

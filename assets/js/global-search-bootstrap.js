/* global module */
/**
 * @fileoverview Lazy-loaded Global Search bootstrap and index loader.
 *
 * Loaded on demand by main.js on first search trigger click, focus, Cmd+K /
 * Ctrl+K / `/` shortcut, or when shop-filters.js / WebMCP requests search
 * helpers. Keeps the search index loader, modal bootstrap, and shop search UI
 * loader out of the eager main.js bundle downloaded on every page.
 *
 * Publishes window.YL_GLOBAL_SEARCH_BOOTSTRAP (called once by main.js). In
 * Node (unit tests) main.js imports it with require("./global-search-bootstrap.js").
 */
(function (root) {
  "use strict";

  function makeGlobalSearchBootstrap(S) {
    S = S || {};
    var W = typeof window !== "undefined" ? window : null;
    var P = Promise;
    var isFn = function (f) {
      return typeof f === "function";
    };
    var isArr = Array.isArray;
    var noop = function () {};
    var loadScriptMod = function (n, g) {
      return S.loadLazyModule(n, g, { script: 1 }).catch(noop);
    };

    var searchIndexLoadPromise = null;
    var globalSearch = null;
    var globalSearchModalReady = false;
    var shopSearchUi = null;
    var pendingSearchAction = null;

    function ensureSearchIndexLoaded() {
      var D = typeof document !== "undefined" ? document : null;
      var w = W || {};
      var hasIdx = !!w.YL_SEARCH_INDEX;
      var hasP = !!w.YL_PRODUCTS;
      var hasE = !!w.YL_EVENTS;
      var hasPE = !!w.YL_EVENTS_PAST;
      var hasAll = hasP && hasE && hasPE;
      if (hasIdx && hasAll && S.hasMedicalQueryRouter()) {
        if (globalSearch) globalSearch.onIndexLoaded(w.YL_SEARCH_INDEX);
        return P.resolve(w.YL_SEARCH_INDEX);
      }
      if (!D || !isFn(D.createElement)) {
        return P.resolve(getSearchIndex());
      }
      if (searchIndexLoadPromise) return searchIndexLoadPromise;
      var loadSearchDataScript = function (replaceExisting) {
        return new P(function (resolve) {
          var existing = isFn(D.querySelector) ? S.qs('script[src*="search-data.js"]') : null;
          if (replaceExisting && existing && existing.parentNode) {
            existing.parentNode.removeChild(existing);
            existing = null;
          }
          var finish = function () {
            resolve(w.YL_SEARCH_INDEX || getSearchIndex());
          };
          var el = existing || D.createElement("script");
          el.addEventListener("load", finish, { once: true });
          el.addEventListener("error", finish, { once: true });
          if (!existing) {
            el.src = "/assets/js/search-data.js?v=2.0";
            el.async = true;
            (D.head || D.body || D.documentElement).appendChild(el);
          }
        });
      };
      var idxPromise = hasAll
        ? hasIdx
          ? P.resolve(w.YL_SEARCH_INDEX)
          : loadSearchDataScript(false)
        : P.all([
            hasP || (S.ensureProductsDataLoaded && S.ensureProductsDataLoaded().catch(noop)),
            P.resolve(hasE || loadScriptMod("events-data", "YL_EVENTS")).then(function () {
              return w.YL_EVENTS && !w.YL_EVENTS_PAST
                ? loadScriptMod("events-past-data", "YL_EVENTS_PAST")
                : 0;
            })
          ]).then(function () {
            var reload =
              hasIdx &&
              ((!hasP && w.YL_PRODUCTS) || (!hasE && w.YL_EVENTS) || (!hasPE && w.YL_EVENTS_PAST));
            return hasIdx && !reload ? w.YL_SEARCH_INDEX : loadSearchDataScript(reload);
          });
      searchIndexLoadPromise = P.all([
        idxPromise,
        S.ensureMedicalQueryRouterLoaded().catch(noop)
      ]).then(function (res) {
        searchIndexLoadPromise = null;
        if (w.YL_SEARCH_INDEX && globalSearch) {
          globalSearch.onIndexLoaded(w.YL_SEARCH_INDEX);
        }
        return res[0];
      });
      return searchIndexLoadPromise;
    }

    function makeAllergenAdapter() {
      var KEY = "yl_allergen_profile_v1";
      var MAP = {
        "tree-nuts": "Tree Nuts",
        beeswax: "Beeswax",
        "baking-soda": "Baking Soda",
        "essential-oils": "Essential Oils",
        lanolin: "Lanolin",
        soy: "Soy",
        fragrance: "Fragrance",
        sls: "Sodium Lauryl Sulfate (SLS)"
      };
      var norm = function (v) {
        return String(v || "")
          .trim()
          .toLowerCase();
      };
      var prof = function () {
        return W && W.YL_ALLERGEN_PROFILE;
      };
      var map = function () {
        return (W && W.YL_CARD_UTILS && W.YL_CARD_UTILS.ALLERGEN_MAP) || MAP;
      };
      function get() {
        try {
          var p = prof();
          var raw = p && isFn(p.get) ? p.get() : JSON.parse(localStorage.getItem(KEY) || "null");
          var list = isArr(raw) ? raw : raw && raw.exclude;
          if (!isArr(list)) return [];
          var m = map();
          var out = [];
          list.forEach(function (v) {
            var k = norm(v);
            if (k && Object.hasOwn(m, k) && out.indexOf(k) === -1) out.push(k);
          });
          return out;
        } catch {
          return [];
        }
      }
      function labels(keys) {
        var m = map();
        return keys
          .map(function (k) {
            return m[k] || k;
          })
          .join(", ");
      }
      function conflicts(prod, saved, pMap, bundleRec) {
        if (!prod || !saved || !saved.length) return [];
        var pm = pMap || S.getProductMap();
        var live = pm && pm.get ? pm.get(prod.id) : null;
        var b = (live && isArr(live.productIds) && live) || bundleRec;
        var has = {};
        function add(arr) {
          if (isArr(arr)) {
            arr.forEach(function (v) {
              var k = norm(v);
              if (k) has[k] = true;
            });
          }
        }
        add(live && live.allergens);
        add(prod.allergens);
        if (b && isArr(b.productIds)) {
          b.productIds.forEach(function (id) {
            var mem = pm && pm.get ? pm.get(id) : null;
            add(mem && mem.allergens);
          });
        }
        return saved.filter(function (k) {
          return !!has[k];
        });
      }
      function clear() {
        try {
          var p = prof();
          if (p && isFn(p.clear)) p.clear();
          else localStorage.removeItem(KEY);
        } catch {
          /* unavailable */
        }
      }
      var syncFlags = 0;
      function sync(onChange) {
        if (!W) return;
        var p = prof();
        if (!(syncFlags & 1) && p && isFn(p.subscribe)) {
          syncFlags |= 1;
          p.subscribe(onChange);
        }
        if (!(syncFlags & 2) && isFn(W.addEventListener)) {
          syncFlags |= 2;
          W.addEventListener("storage", function (e) {
            if (!e || e.key === null || e.key === KEY) onChange();
          });
        }
      }
      function barHtml(saved, hideFlagged, warnSvg) {
        return (
          '<div class="search-allergen-info">' +
          warnSvg +
          "<span>Avoiding: " +
          S.attrEsc(labels(saved)) +
          '</span></div><div class="search-allergen-actions"><button type="button" class="search-allergen-toggle" data-allergen-action="hide" aria-pressed="' +
          hideFlagged +
          '">Hide flagged</button><button type="button" class="search-allergen-clear" data-allergen-action="clear">Clear</button></div>'
        );
      }
      return {
        get: get,
        labels: labels,
        conflicts: conflicts,
        clear: clear,
        sync: sync,
        barHtml: barHtml
      };
    }

    function ensureGlobalSearchInstance(fn) {
      if (!globalSearch && isFn(fn)) {
        globalSearch = fn(
          Object.assign({}, S, {
            ensureSearchIndexLoaded: ensureSearchIndexLoaded,
            isSearchIndexLoading: function () {
              return !!searchIndexLoadPromise;
            },
            allergen: makeAllergenAdapter()
          })
        );
        if (globalSearch && globalSearch.SPANISH_SEARCH_ALIASES && S.SPANISH_SEARCH_ALIASES) {
          Object.assign(S.SPANISH_SEARCH_ALIASES, globalSearch.SPANISH_SEARCH_ALIASES);
        }
      }
      return globalSearch;
    }

    if (W && W.YL_GLOBAL_SEARCH) {
      ensureGlobalSearchInstance(W.YL_GLOBAL_SEARCH);
    } else if (S.cjsReq) {
      ensureGlobalSearchInstance(S.cjsReq("./global-search.js"));
    }

    function ensureGlobalSearchLoaded() {
      if (globalSearch) return P.resolve(globalSearch);
      return P.all([
        S.loadLazyModule("global-search", "YL_GLOBAL_SEARCH"),
        S.loadLazyModule("modules/a11y-modal", "YL_A11yModal").catch(function () {
          return null;
        }),
        S.loadLazyStylesheet("global-search")
      ]).then(function (res) {
        return ensureGlobalSearchInstance(res[0]);
      });
    }

    function ensureShopSearchUiLoaded() {
      if (shopSearchUi) return P.resolve(shopSearchUi);
      return P.all([
        ensureGlobalSearchLoaded(),
        S.loadLazyModule("shop-search-ui", "YL_SHOP_SEARCH_UI")
      ]).then(function (res) {
        if (!shopSearchUi && isFn(res[1])) {
          shopSearchUi = res[1]({ gs: res[0], _S: S._S, byId: S.byId, attrEsc: S.attrEsc });
        }
        return shopSearchUi;
      });
    }

    function replaceSpanishSearchPhrases(tokens) {
      if (globalSearch) return globalSearch.replaceSpanishSearchPhrases(tokens);
      return { tokens: isArr(tokens) ? tokens.slice() : [], changed: false };
    }

    function damerauLevenshtein(a, b, maxDist) {
      return globalSearch ? globalSearch.damerauLevenshtein(a, b, maxDist) : (maxDist || 0) + 1;
    }

    function getSearchIndex() {
      if (globalSearch) return globalSearch.getSearchIndex();
      return {
        version: "fallback",
        products: (W && W.PRODUCTS) || [],
        journal: [],
        events: [],
        faq: [],
        synonyms: {}
      };
    }

    function initGlobalSearchModal() {
      if (!globalSearch) return;
      globalSearchModalReady = true;
      globalSearch.initGlobalSearchModal();
    }

    function triggerLazySearch(action) {
      pendingSearchAction = action;
      if (action && action.open) {
        var m = S.byId("global-search-modal");
        if (m && W && W.YL_UTILS && isFn(W.YL_UTILS.hydrateDialog)) {
          W.YL_UTILS.hydrateDialog(m);
        }
      }
      ensureSearchIndexLoaded();
      if (S.ensureCardHelpers) S.ensureCardHelpers().catch(noop);
      ensureGlobalSearchLoaded()
        .then(function (mod) {
          if (!mod) return;
          if (!globalSearchModalReady) {
            globalSearchModalReady = true;
            mod.initGlobalSearchModal();
          }
          var act = pendingSearchAction;
          pendingSearchAction = null;
          if (act && act.open) {
            mod.openModal(act.query, act.focusEl, act.recordChip);
          }
        })
        .catch(function () {
          pendingSearchAction = null;
          S.lazyLoadFail("load search");
        });
    }

    return {
      ensureSearchIndexLoaded: ensureSearchIndexLoaded,
      ensureGlobalSearchLoaded: ensureGlobalSearchLoaded,
      ensureShopSearchUiLoaded: ensureShopSearchUiLoaded,
      replaceSpanishSearchPhrases: replaceSpanishSearchPhrases,
      damerauLevenshtein: damerauLevenshtein,
      getSearchIndex: getSearchIndex,
      initGlobalSearchModal: initGlobalSearchModal,
      triggerLazySearch: triggerLazySearch,
      getGlobalSearch: function () {
        return globalSearch;
      },
      getShopSearchUi: function () {
        return shopSearchUi;
      },
      isModalReady: function () {
        return globalSearchModalReady;
      },
      getPending: function () {
        return pendingSearchAction;
      },
      cancelPending: function () {
        pendingSearchAction = null;
      },
      _reset: function () {
        if (globalSearch && globalSearch._reset) globalSearch._reset();
      }
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeGlobalSearchBootstrap;
  }
  if (root) {
    root.YL_GLOBAL_SEARCH_BOOTSTRAP = makeGlobalSearchBootstrap;
  }
})(typeof window !== "undefined" ? window : null);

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
    var SPANISH_SEARCH_ALIASES = S.SPANISH_SEARCH_ALIASES;
    var _S = S._S;
    var attrEsc = S.attrEsc;
    var byId = S.byId;
    var cjsReq = S.cjsReq;
    var ensureMedicalQueryRouterLoaded = S.ensureMedicalQueryRouterLoaded;
    var getProductMap = S.getProductMap;
    var hasMedicalQueryRouter = S.hasMedicalQueryRouter;
    var lazyLoadFail = S.lazyLoadFail;
    var loadLazyModule = S.loadLazyModule;
    var loadLazyStylesheet = S.loadLazyStylesheet;
    var qs = S.qs;

    var searchIndexLoadPromise = null;
    var globalSearch = null;
    var globalSearchModalReady = false;
    var shopSearchUi = null;
    var pendingSearchAction = null;

    function ensureSearchIndexLoaded() {
      var hasIdx = typeof window !== "undefined" && !!window.YL_SEARCH_INDEX;
      var hasEvents = typeof window !== "undefined" && !!window.YL_EVENTS;
      var hasPastEvents = typeof window !== "undefined" && !!window.YL_EVENTS_PAST;
      if (hasIdx && hasEvents && hasPastEvents && hasMedicalQueryRouter()) {
        if (globalSearch) globalSearch.onIndexLoaded(window.YL_SEARCH_INDEX);
        return Promise.resolve(window.YL_SEARCH_INDEX);
      }
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        return Promise.resolve(getSearchIndex());
      }
      if (searchIndexLoadPromise) return searchIndexLoadPromise;
      var loadSearchDataScript = function (replaceExisting) {
        return new Promise(function (resolve) {
          var existing =
            typeof document.querySelector === "function"
              ? qs('script[src*="search-data.js"]')
              : null;
          if (replaceExisting && existing && existing.parentNode) {
            existing.parentNode.removeChild(existing);
            existing = null;
          }
          var finish = function () {
            resolve(
              typeof window !== "undefined" && window.YL_SEARCH_INDEX
                ? window.YL_SEARCH_INDEX
                : getSearchIndex()
            );
          };
          if (existing) {
            existing.addEventListener("load", finish, { once: true });
            existing.addEventListener("error", finish, { once: true });
            return;
          }
          var s = document.createElement("script");
          s.src = "/assets/js/search-data.js?v=2.0";
          s.async = true;
          s.addEventListener("load", finish, { once: true });
          s.addEventListener(
            "error",
            function () {
              resolve(getSearchIndex());
            },
            { once: true }
          );
          (document.head || document.body || document.documentElement).appendChild(s);
        });
      };
      var idxPromise =
        hasIdx && hasEvents && hasPastEvents
          ? Promise.resolve(window.YL_SEARCH_INDEX)
          : hasEvents && hasPastEvents
            ? loadSearchDataScript(false)
            : (hasEvents
                ? Promise.resolve(window.YL_EVENTS)
                : loadLazyModule("events-data", "YL_EVENTS", { script: 1 }).catch(function () {
                    return null;
                  })
              )
                .then(function () {
                  if (typeof window === "undefined" || !window.YL_EVENTS || window.YL_EVENTS_PAST) {
                    return null;
                  }
                  return loadLazyModule("events-past-data", "YL_EVENTS_PAST", { script: 1 }).catch(
                    function () {
                      return null;
                    }
                  );
                })
                .then(function () {
                  var gotNewEvents =
                    typeof window !== "undefined" &&
                    ((!hasEvents && !!window.YL_EVENTS) ||
                      (!hasPastEvents && !!window.YL_EVENTS_PAST));
                  var reload = hasIdx && gotNewEvents;
                  return hasIdx && !reload ? window.YL_SEARCH_INDEX : loadSearchDataScript(reload);
                });
      var medPromise = ensureMedicalQueryRouterLoaded().catch(function () {
        return null;
      });
      searchIndexLoadPromise = Promise.all([idxPromise, medPromise]).then(function (res) {
        searchIndexLoadPromise = null;
        if (typeof window !== "undefined" && window.YL_SEARCH_INDEX && globalSearch) {
          globalSearch.onIndexLoaded(window.YL_SEARCH_INDEX);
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
      function map() {
        return (
          (typeof window !== "undefined" &&
            window.YL_CARD_UTILS &&
            window.YL_CARD_UTILS.ALLERGEN_MAP) ||
          MAP
        );
      }
      function get() {
        try {
          var p = typeof window !== "undefined" && window.YL_ALLERGEN_PROFILE;
          var raw =
            p && typeof p.get === "function"
              ? p.get()
              : JSON.parse(localStorage.getItem(KEY) || "null");
          var list = Array.isArray(raw) ? raw : raw && raw.exclude;
          if (!Array.isArray(list)) return [];
          var m = map();
          var out = [];
          list.forEach(function (v) {
            var k = String(v || "")
              .trim()
              .toLowerCase();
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
        var pm = pMap || getProductMap();
        var live = pm && pm.get ? pm.get(prod.id) : null;
        var b = (live && Array.isArray(live.productIds) && live) || bundleRec;
        var has = {};
        function add(arr) {
          if (Array.isArray(arr)) {
            arr.forEach(function (v) {
              var k = String(v || "")
                .trim()
                .toLowerCase();
              if (k) has[k] = true;
            });
          }
        }
        add(live && live.allergens);
        add(prod.allergens);
        if (b && Array.isArray(b.productIds)) {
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
          var p = typeof window !== "undefined" && window.YL_ALLERGEN_PROFILE;
          if (p && typeof p.clear === "function") p.clear();
          else localStorage.removeItem(KEY);
        } catch {
          /* unavailable */
        }
      }
      var syncFlags = 0;
      function sync(onChange) {
        if (typeof window === "undefined") return;
        var p = window.YL_ALLERGEN_PROFILE;
        if (!(syncFlags & 1) && p && typeof p.subscribe === "function") {
          syncFlags |= 1;
          p.subscribe(onChange);
        }
        if (!(syncFlags & 2) && typeof window.addEventListener === "function") {
          syncFlags |= 2;
          window.addEventListener("storage", function (e) {
            if (!e || e.key === null || e.key === KEY) onChange();
          });
        }
      }
      function barHtml(saved, hideFlagged, warnSvg) {
        return (
          '<div class="search-allergen-info">' +
          warnSvg +
          "<span>Avoiding: " +
          attrEsc(labels(saved)) +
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
      if (!globalSearch && typeof fn === "function") {
        globalSearch = fn(
          Object.assign({}, S, {
            ensureSearchIndexLoaded: ensureSearchIndexLoaded,
            isSearchIndexLoading: function () {
              return !!searchIndexLoadPromise;
            },
            allergen: makeAllergenAdapter()
          })
        );
        if (globalSearch && globalSearch.SPANISH_SEARCH_ALIASES) {
          Object.assign(SPANISH_SEARCH_ALIASES, globalSearch.SPANISH_SEARCH_ALIASES);
        }
      }
      return globalSearch;
    }

    if (typeof window !== "undefined" && window.YL_GLOBAL_SEARCH) {
      ensureGlobalSearchInstance(window.YL_GLOBAL_SEARCH);
    } else if (cjsReq) {
      ensureGlobalSearchInstance(cjsReq("./global-search.js"));
    }

    function ensureGlobalSearchLoaded() {
      if (globalSearch) return Promise.resolve(globalSearch);
      return Promise.all([
        loadLazyModule("global-search", "YL_GLOBAL_SEARCH"),
        loadLazyStylesheet("global-search")
      ]).then(function (res) {
        return ensureGlobalSearchInstance(res[0]);
      });
    }

    function ensureShopSearchUiLoaded() {
      if (shopSearchUi) return Promise.resolve(shopSearchUi);
      return Promise.all([
        ensureGlobalSearchLoaded(),
        loadLazyModule("shop-search-ui", "YL_SHOP_SEARCH_UI")
      ]).then(function (res) {
        if (!shopSearchUi && typeof res[1] === "function") {
          shopSearchUi = res[1]({ gs: res[0], _S: _S, byId: byId, attrEsc: attrEsc });
        }
        return shopSearchUi;
      });
    }

    function replaceSpanishSearchPhrases(tokens) {
      if (globalSearch) return globalSearch.replaceSpanishSearchPhrases(tokens);
      return { tokens: Array.isArray(tokens) ? tokens.slice() : [], changed: false };
    }

    function damerauLevenshtein(a, b, maxDist) {
      return globalSearch ? globalSearch.damerauLevenshtein(a, b, maxDist) : (maxDist || 0) + 1;
    }

    function getSearchIndex() {
      if (globalSearch) return globalSearch.getSearchIndex();
      return {
        version: "fallback",
        products: (typeof window !== "undefined" && window.PRODUCTS) || [],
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
        var m = byId("global-search-modal");
        if (m && window.YL_UTILS && typeof window.YL_UTILS.hydrateDialog === "function") {
          window.YL_UTILS.hydrateDialog(m);
        }
      }
      ensureSearchIndexLoaded();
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
          lazyLoadFail("load search");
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

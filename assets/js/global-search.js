/* global module */
/**
 * @fileoverview On-demand Global Search engine, Spanish alias expander, and modal UI.
 * Extracted from assets/js/main.js so initial page loads skip downloading the search
 * engine and modal controller until a shopper opens search or filters on shop.html.
 */
(function (root) {
  "use strict";

  /* Bilingual Spanish -> English apothecary search aliases (normalized via NFD
     diacritic stripping in tokenizeQuery). Runs strictly AFTER medicalQueryRoute
     strips any regulated disease/pest terms. */
  var SPANISH_SEARCH_ALIASES = {
    dormir: "sleep",
    pomada: "salve balm",
    unguento: "salve balm",
    balsamo: "salve balm",
    bano: "bath soak",
    sales: "bath soak",
    lavanda: "lavender",
    desodorante: "deodorant",
    exfoliante: "scrub",
    manteca: "butter",
    crema: "butter",
    insectos: "bug spray",
    repelente: "bug",
    barba: "beard",
    camiseta: "tshirt shirt",
    playera: "tshirt shirt",
    regalo: "gift card",
    tarjeta: "gift card",
    eventos: "events",
    mercado: "events",
    envio: "shipping",
    devolucion: "returns",
    devoluciones: "returns",
    incienso: "frankincense",
    proteccion: "protection",
    botella: "spell bottle",
    hechizo: "spell bottle",
    aceite: "shimmer oil",
    brillo: "shimmer oil",
    te: "tea",
    spray: "spray",
    rocio: "spray",
    piel: "skin",
    seca: "dry",
    sueno: "sleep",
    pies: "feet salve",
    labios: "lips balm",
    manos: "hand",
    hidratacion: "moisturizer",
    hidratante: "moisturizer",
    jabon: "scrub",
    vegano: "vegan",
    vegana: "vegan",
    llavero: "keychain",
    llaveros: "keychain"
  };

  /* Multi-word Spanish -> English phrases replaced before token scoring so
     negated or compound phrases like "sin aroma" become "unscented" without
     letting "aroma" match scented items. Runs strictly AFTER medicalQueryRoute. */
  var SPANISH_SEARCH_PHRASES = {
    "sin aroma": "unscented",
    "dolor muscular": "sore muscles"
  };

  var SPANISH_SEARCH_PHRASE_ENTRIES = Object.keys(SPANISH_SEARCH_PHRASES)
    .map(function (phrase) {
      return {
        source: phrase.split(/\s+/).filter(Boolean),
        target: SPANISH_SEARCH_PHRASES[phrase].split(/\s+/).filter(Boolean)
      };
    })
    .sort(function (a, b) {
      return b.source.length - a.source.length;
    });

  function replaceSpanishSearchPhrases(tokens) {
    if (!Array.isArray(tokens) || !tokens.length) return { tokens: [], changed: false };
    var out = [];
    var changed = false;
    var i = 0;
    while (i < tokens.length) {
      var matched = null;
      for (var p = 0; p < SPANISH_SEARCH_PHRASE_ENTRIES.length; p++) {
        var entry = SPANISH_SEARCH_PHRASE_ENTRIES[p];
        var len = entry.source.length;
        if (i + len > tokens.length) continue;
        var hit = true;
        for (var j = 0; j < len; j++) {
          if (tokens[i + j] !== entry.source[j]) {
            hit = false;
            break;
          }
        }
        if (hit) {
          matched = entry;
          break;
        }
      }
      if (matched) {
        for (var k = 0; k < matched.target.length; k++) {
          out.push(matched.target[k]);
        }
        i += matched.source.length;
        changed = true;
      } else {
        out.push(tokens[i]);
        i += 1;
      }
    }
    return { tokens: out, changed: changed };
  }

  /* Popular-search chips come from content.json "search" (editable in /admin)
     via window.YL_CONTENT; the static markup in each page is rendered from the
     same list by scripts/build-site-data.js. The icon set is duplicated there
     on purpose (the build cannot load this browser file) and a test keeps the
     two identical. */
  var SEARCH_CHIP_ICONS = {
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    waves:
      '<path d="M2 6c2 0 3-1.5 5-1.5S10 6 12 6s3-1.5 5-1.5S20 6 22 6"/><path d="M2 12c2 0 3-1.5 5-1.5S10 12 12 12s3-1.5 5-1.5S20 12 22 12"/><path d="M2 18c2 0 3-1.5 5-1.5S10 18 12 18s3-1.5 5-1.5S20 18 22 18"/>',
    droplet: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    calendar:
      '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>'
  };

  var DEFAULT_SEARCH_CHIPS = [
    { label: "Bedtime & Wind-Down", query: "sleep", icon: "moon" },
    { label: "Bath Soaks", query: "soak", icon: "waves" },
    { label: "Dry, Rough Skin", query: "dry skin", icon: "droplet" },
    { label: "Bug Defense", query: "bug spray", icon: "shield" },
    { label: "Pop-Up Markets", query: "events", icon: "calendar" },
    { label: "Gift Cards", query: "gift card", icon: "gift" }
  ];

  var RECENT_SEARCHES_KEY = "yl-recent-searches";
  var MAX_RECENT_SEARCHES = 5;

  function makeGlobalSearch(deps) {
    var byId = deps.byId;
    var qs = deps.qs;
    var qsa = deps.qsa;
    var attrEsc = deps.attrEsc;
    var i18nVarsAttr =
      deps.i18nVarsAttr ||
      function (vars) {
        return attrEsc(JSON.stringify(vars));
      };
    var escapeSearchHtml = deps.attrEsc;
    var formatMoney = deps.formatMoney;
    var tr = deps.tr;
    var safeLinkUrl = deps.safeLinkUrl;
    var rootAbsImage = deps.rootAbsImage;
    var rootAbsLink = deps.rootAbsLink;
    var todayInEastern = deps.todayInEastern;
    var _S = deps._S;
    var normalizeSearchDiacritics = deps.normalizeSearchDiacritics;
    var ensureSearchIndexLoaded = deps.ensureSearchIndexLoaded;
    var isSearchIndexLoading = deps.isSearchIndexLoading;
    var getProductMap = deps.getProductMap;
    var bundlePriceFor = deps.bundlePriceFor;
    var bundleMembersAvailable = deps.bundleMembersAvailable;
    var bundleVariantMembers = deps.bundleVariantMembers;
    var pricePrefixFrom = deps.pricePrefixFrom;
    var priceFromHTML = deps.priceFromHTML;
    var medicalQueryTerms = deps.medicalQueryTerms;
    var medicalQueryRoute = deps.medicalQueryRoute;
    var renderMedicalNote = deps.renderMedicalNote;
    var setMedicalNoindex = deps.setMedicalNoindex;
    var hasMedicalQueryRouter = deps.hasMedicalQueryRouter;
    var stockListeners = deps.stockListeners;
    var closeWishDrawer = deps.closeWishDrawer;
    var trapDialogTabFocus = deps.trapDialogTabFocus;

    var searchIndexCache = null;
    var tokenQueryCache = new Map();
    var expandCache = new Map();
    var searchResultCache = new Map();

    /**
     * Bounded Optimal String Alignment / Damerau-Levenshtein distance.
     * Returns a value > maxDist as soon as the edit distance cannot be <= maxDist.
     */
    function damerauLevenshtein(a, b, maxDist) {
      var limit = typeof maxDist === "number" && maxDist >= 0 ? maxDist : 2;
      var s1 = String(a || "");
      var s2 = String(b || "");
      if (s1 === s2) return 0;
      var len1 = s1.length;
      var len2 = s2.length;
      if (Math.abs(len1 - len2) > limit) return limit + 1;
      if (!len1) return len2 <= limit ? len2 : limit + 1;
      if (!len2) return len1 <= limit ? len1 : limit + 1;

      var prev2 = null;
      var prev = new Array(len2 + 1);
      var curr = new Array(len2 + 1);
      for (var j = 0; j <= len2; j++) prev[j] = j;

      for (var i = 1; i <= len1; i++) {
        curr[0] = i;
        var rowMin = i;
        var c1 = s1.charCodeAt(i - 1);
        for (var k = 1; k <= len2; k++) {
          var c2 = s2.charCodeAt(k - 1);
          var cost = c1 === c2 ? 0 : 1;
          var val = Math.min(prev[k] + 1, curr[k - 1] + 1, prev[k - 1] + cost);
          if (
            prev2 &&
            i > 1 &&
            k > 1 &&
            c1 === s2.charCodeAt(k - 2) &&
            s1.charCodeAt(i - 2) === c2
          ) {
            val = Math.min(val, prev2[k - 2] + 1);
          }
          curr[k] = val;
          if (val < rowMin) rowMin = val;
        }
        if (rowMin > limit) return limit + 1;
        prev2 = prev;
        prev = curr;
        curr = new Array(len2 + 1);
      }
      return prev[len2];
    }

    function getSearchIndex() {
      if (searchIndexCache) return searchIndexCache;
      if (typeof window !== "undefined" && window.YL_SEARCH_INDEX) {
        searchIndexCache = window.YL_SEARCH_INDEX;
        return searchIndexCache;
      }
      var prods = (typeof window !== "undefined" && window.PRODUCTS) || [];
      var jrnl =
        typeof window !== "undefined" && window.JOURNAL
          ? window.JOURNAL.articles || window.JOURNAL
          : [];
      var evts =
        typeof window !== "undefined" && window.EVENTS
          ? (window.EVENTS.upcoming || []).concat(window.EVENTS.past || [])
          : [];
      var fqs = (typeof window !== "undefined" && window.FAQ) || [];
      return {
        version: "fallback",
        products: prods,
        journal: jrnl,
        events: evts,
        faq: fqs,
        synonyms: {}
      };
    }

    function onIndexLoaded(idx) {
      if (idx) searchIndexCache = idx;
      if (searchResultCache) searchResultCache.clear();
    }

    function tokenizeQuery(rawQuery) {
      if (!rawQuery || typeof rawQuery !== "string") return [];
      var hit = tokenQueryCache.get(rawQuery);
      if (hit !== undefined) return hit;
      var cleaned = normalizeSearchDiacritics(rawQuery)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .trim();
      if (!cleaned) {
        if (tokenQueryCache.size < 2000) tokenQueryCache.set(rawQuery, []);
        return [];
      }
      var rawTokens = cleaned.split(/\s+/).filter(Boolean);
      var seen = new Set();
      var result = [];
      for (var i = 0; i < rawTokens.length; i++) {
        if (!seen.has(rawTokens[i])) {
          seen.add(rawTokens[i]);
          result.push(rawTokens[i]);
        }
      }
      if (tokenQueryCache.size < 2000) {
        tokenQueryCache.set(rawQuery, result);
      }
      return result;
    }

    function expandTokensWithSynonyms(tokens, synonymsMap, autoSynonymsMap) {
      if (!tokens || !tokens.length) return [];
      var idx = !synonymsMap ? getSearchIndex() : null;
      var synMap = synonymsMap || (idx && idx.synonyms) || {};
      var autoMap = autoSynonymsMap || (idx && idx.autoSynonyms) || null;
      var canCache = !synonymsMap && !autoSynonymsMap;
      var cacheKey = canCache ? tokens.join("\0") : null;
      if (canCache) {
        var hit = expandCache.get(cacheKey);
        if (hit !== undefined) return hit;
      }
      var expanded = new Set();
      var seedTokens = [];

      var normalizedTokens = replaceSpanishSearchPhrases(
        tokens
          .map(function (token) {
            return normalizeSearchDiacritics(token).toLowerCase();
          })
          .filter(Boolean)
      ).tokens;

      normalizedTokens.forEach(function (norm) {
        if (!norm) return;
        expanded.add(norm);
        if (!seedTokens.includes(norm)) seedTokens.push(norm);
        if (Object.hasOwn(SPANISH_SEARCH_ALIASES, norm)) {
          tokenizeQuery(SPANISH_SEARCH_ALIASES[norm]).forEach(function (enTok) {
            expanded.add(enTok);
            if (!seedTokens.includes(enTok)) seedTokens.push(enTok);
          });
        }
      });

      function matchReverse(map, token) {
        if (!map) return;
        Object.keys(map).forEach(function (key) {
          if (!Array.isArray(map[key])) return;
          var keyTokens = tokenizeQuery(key.replace(/_/g, " "));
          map[key].forEach(function (variant) {
            var varTokens = tokenizeQuery(variant);
            var isMatch =
              varTokens.length === 1
                ? variant === token || varTokens[0] === token
                : varTokens.length > 1 &&
                  varTokens.every(function (vt) {
                    return seedTokens.includes(vt);
                  });
            if (isMatch) {
              keyTokens.forEach(function (t) {
                expanded.add(t);
              });
              varTokens.forEach(function (t) {
                expanded.add(t);
              });
              if (Array.isArray(synMap[key])) {
                synMap[key].forEach(function (sibling) {
                  tokenizeQuery(sibling).forEach(function (st) {
                    expanded.add(st);
                  });
                });
              }
            }
          });
        });
      }

      seedTokens.forEach(function (token) {
        if (synMap[token] && Array.isArray(synMap[token])) {
          tokenizeQuery(token.replace(/_/g, " ")).forEach(function (t) {
            expanded.add(t);
          });
          synMap[token].forEach(function (syn) {
            tokenizeQuery(syn).forEach(function (t) {
              expanded.add(t);
            });
          });
        }

        matchReverse(synMap, token);
        matchReverse(autoMap, token);
      });

      var result = [...expanded];
      if (canCache && expandCache.size < 2000) {
        expandCache.set(cacheKey, result);
      }
      return result;
    }

    function searchEventIsPast(ev) {
      var last = String((ev && (ev.endDate || ev.date)) || "");
      return /^\d{4}-\d{2}-\d{2}$/.test(last) && last < todayInEastern();
    }

    var EVENT_MONTHS = [
      "JAN",
      "FEB",
      "MAR",
      "APR",
      "MAY",
      "JUN",
      "JUL",
      "AUG",
      "SEP",
      "OCT",
      "NOV",
      "DEC"
    ];

    function formatEventBadge(ev) {
      var m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((ev && ev.date) || ""));
      if (!m1) return { month: "", day: "TBD" };
      var mo1 = +m1[2];
      var d1 = +m1[3];
      if (mo1 < 1 || mo1 > 12 || d1 < 1 || d1 > 31) return { month: "", day: "TBD" };
      var day = String(d1);
      var m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((ev && ev.endDate) || ""));
      if (m2 && +m2[1] === +m1[1] && +m2[2] === mo1) {
        var d2 = +m2[3];
        if (d2 > d1 && d2 <= 31) day = d1 + "\u2013" + d2;
      }
      return { month: EVENT_MONTHS[mo1 - 1], day: day };
    }

    function scoreTextMatch(targetText, queryTokens, expandedTokens, weights) {
      if (!targetText || typeof targetText !== "string") return 0;
      var lower = targetText.toLowerCase();
      var targetTokens = tokenizeQuery(targetText);
      var score = 0;
      var directWeight = weights && weights.direct ? weights.direct : 10;
      var synWeight = weights && weights.synonym ? weights.synonym : 4;

      queryTokens.forEach(function (tok) {
        if (!tok) return;
        if (lower === tok) {
          score += directWeight * 3;
        } else if (targetTokens.includes(tok)) {
          score += directWeight * 2;
        } else if (tok.length > 2 && lower.includes(tok)) {
          score += directWeight;
        }
      });

      expandedTokens.forEach(function (tok) {
        if (!tok || queryTokens.includes(tok)) return;
        if (lower === tok) {
          score += synWeight * 3;
        } else if (targetTokens.includes(tok)) {
          score += synWeight * 2;
        } else if (tok.length > 2 && lower.includes(tok)) {
          score += synWeight;
        }
      });

      return score;
    }

    function searchGlobal(rawQuery) {
      function emptyResult(medical) {
        return {
          query: "",
          totalCount: 0,
          products: [],
          journal: [],
          events: [],
          faq: [],
          medical: medical || null
        };
      }
      if (!rawQuery || typeof rawQuery !== "string") return emptyResult(null);
      if (searchResultCache.has(rawQuery)) {
        var cached = searchResultCache.get(rawQuery);
        return {
          query: cached.query,
          totalCount: cached.totalCount,
          products: cached.products.slice(),
          journal: cached.journal.slice(),
          events: cached.events.slice(),
          faq: cached.faq.slice(),
          medical: cached.medical
        };
      }
      var medical = medicalQueryRoute(rawQuery);
      var query = (medical ? medical.strippedQuery : rawQuery).trim();
      if (!query) return emptyResult(medical);

      var index = getSearchIndex();
      var queryTokens = replaceSpanishSearchPhrases(tokenizeQuery(query)).tokens;
      var expandedTokens = expandTokensWithSynonyms(
        queryTokens,
        index.synonyms,
        index.autoSynonyms
      );

      // 1. Search Products
      var productEntries = (index.products || []).map(function (prod) {
        var score = 0;
        score += scoreTextMatch(prod.name, queryTokens, expandedTokens, {
          direct: 30,
          synonym: 12
        });
        if (Array.isArray(prod.keywords)) {
          score += scoreTextMatch(prod.keywords.join(" "), queryTokens, expandedTokens, {
            direct: 20,
            synonym: 10
          });
        }
        if (Array.isArray(prod.concerns)) {
          score += scoreTextMatch(prod.concerns.join(" "), queryTokens, expandedTokens, {
            direct: 18,
            synonym: 9
          });
        }
        if (Array.isArray(prod.tags)) {
          score += scoreTextMatch(prod.tags.join(" "), queryTokens, expandedTokens, {
            direct: 15,
            synonym: 8
          });
        }
        if (prod.scent) {
          score += scoreTextMatch(prod.scent, queryTokens, expandedTokens, {
            direct: 14,
            synonym: 7
          });
        }
        if (Array.isArray(prod.ingredients)) {
          score += scoreTextMatch(prod.ingredients.join(" "), queryTokens, expandedTokens, {
            direct: 12,
            synonym: 6
          });
        }
        score += scoreTextMatch(prod.blurb || prod.description || "", queryTokens, expandedTokens, {
          direct: 8,
          synonym: 4
        });
        score += scoreTextMatch(prod.category || "", queryTokens, expandedTokens, {
          direct: 6,
          synonym: 3
        });
        if (prod.categoryLabel) {
          score += scoreTextMatch(prod.categoryLabel, queryTokens, expandedTokens, {
            direct: 6,
            synonym: 3
          });
        }

        if (score === 0 && Array.isArray(prod.autoKeywords)) {
          score += scoreTextMatch(prod.autoKeywords.join(" "), queryTokens, expandedTokens, {
            direct: 2,
            synonym: 1
          });
        }

        if (prod.comingSoon && expandedTokens.includes("soon")) {
          score += 20;
        }

        if (prod.outOfStock || prod.inStock === false || prod.stock === 0) {
          score = score * 0.7;
        }

        return { item: prod, score: score };
      });

      var hasExactProductHit = productEntries.some(function (entry) {
        return entry.score > 0;
      });
      if (!hasExactProductHit && queryTokens.length) {
        var medicalSet = new Set(
          medicalQueryTerms().map(function (t) {
            return String(t || "").toLowerCase();
          })
        );
        var fuzzyQueryTokens = queryTokens
          .filter(function (tok) {
            return tok.length >= 4 && tok.length <= 24;
          })
          .slice(0, 8);
        if (fuzzyQueryTokens.length) {
          productEntries.forEach(function (entry) {
            var prod = entry.item;
            var candidateFields = [
              { text: prod.name || "", weight: 1.8 },
              { text: Array.isArray(prod.keywords) ? prod.keywords.join(" ") : "", weight: 1.4 },
              { text: prod.scent || "", weight: 1.2 },
              { text: (prod.category || "") + " " + (prod.categoryLabel || ""), weight: 1.0 }
            ];
            var fScore = 0;
            for (var fi = 0; fi < fuzzyQueryTokens.length; fi++) {
              var qTok = fuzzyQueryTokens[fi];
              var maxDist = qTok.length <= 6 ? 1 : 2;
              for (var cf = 0; cf < candidateFields.length; cf++) {
                var candTokens = tokenizeQuery(candidateFields[cf].text);
                var matchedField = false;
                for (var ct = 0; ct < candTokens.length; ct++) {
                  var cTok = candTokens[ct];
                  if (cTok.length < 4 || cTok.length > 24 || medicalSet.has(cTok)) continue;
                  var dist = damerauLevenshtein(qTok, cTok, maxDist);
                  if (dist <= maxDist) {
                    fScore += candidateFields[cf].weight / dist;
                    matchedField = true;
                    break;
                  }
                }
                if (matchedField) break;
              }
            }
            if (fScore > 0) {
              if (prod.outOfStock || prod.inStock === false || prod.stock === 0) {
                fScore = fScore * 0.7;
              }
              entry.score = fScore;
            }
          });
        }
      }

      var scoredProducts = productEntries
        .filter(function (res) {
          return res.score > 0;
        })
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .slice(0, 6)
        .map(function (res) {
          return res.item;
        });

      // 2. Search Journal
      var scoredJournal = (index.journal || [])
        .map(function (art) {
          var score = 0;
          score += scoreTextMatch(art.title, queryTokens, expandedTokens, {
            direct: 25,
            synonym: 10
          });
          if (Array.isArray(art.tags)) {
            score += scoreTextMatch(art.tags.join(" "), queryTokens, expandedTokens, {
              direct: 18,
              synonym: 8
            });
          }
          score += scoreTextMatch(art.excerpt || "", queryTokens, expandedTokens, {
            direct: 10,
            synonym: 5
          });
          score += scoreTextMatch(art.content || "", queryTokens, expandedTokens, {
            direct: 4,
            synonym: 2
          });
          return { item: art, score: score };
        })
        .filter(function (res) {
          return res.score > 0;
        })
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .slice(0, 4)
        .map(function (res) {
          return res.item;
        });

      // 3. Search Events
      var scoredEvents = (index.events || [])
        .map(function (ev) {
          var score = 0;
          score += scoreTextMatch(ev.name || ev.title, queryTokens, expandedTokens, {
            direct: 25,
            synonym: 10
          });
          score += scoreTextMatch(ev.location || "", queryTokens, expandedTokens, {
            direct: 20,
            synonym: 8
          });
          score += scoreTextMatch(ev.type || "", queryTokens, expandedTokens, {
            direct: 15,
            synonym: 6
          });
          score += scoreTextMatch(ev.note || ev.description || "", queryTokens, expandedTokens, {
            direct: 10,
            synonym: 4
          });

          var eventKeywords =
            "market booth pop-up festival in-person calendar craft show fair pride";
          var keywordHit = queryTokens.some(function (tok) {
            return eventKeywords.split(" ").includes(tok);
          });
          if (keywordHit) score += 16;
          var ownWords = [ev.name || ev.title, ev.location, ev.type, ev.note || ev.description]
            .filter(Boolean)
            .join(" ");
          if (
            !keywordHit &&
            !scoreTextMatch(ownWords, queryTokens, [], { direct: 1, synonym: 1 })
          ) {
            score = 0;
          }

          if (ev.isUpcoming && !searchEventIsPast(ev)) {
            score = score * 1.25;
          }
          return { item: ev, score: score };
        })
        .filter(function (res) {
          return res.score > 0;
        })
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .slice(0, 4)
        .map(function (res) {
          return res.item;
        });

      // 4. Search FAQ
      var scoredFaq = (index.faq || [])
        .map(function (f) {
          var score = 0;
          score += scoreTextMatch(f.question, queryTokens, expandedTokens, {
            direct: 25,
            synonym: 10
          });
          if (Array.isArray(f.keywords)) {
            score += scoreTextMatch(f.keywords.join(" "), queryTokens, expandedTokens, {
              direct: 18,
              synonym: 8
            });
          }
          score += scoreTextMatch(f.answer, queryTokens, expandedTokens, {
            direct: 10,
            synonym: 4
          });
          score += scoreTextMatch(f.category || "", queryTokens, expandedTokens, {
            direct: 8,
            synonym: 3
          });
          return { item: f, score: score };
        })
        .filter(function (res) {
          return res.score > 0;
        })
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .slice(0, 4)
        .map(function (res) {
          return res.item;
        });

      var totalCount =
        scoredProducts.length + scoredJournal.length + scoredEvents.length + scoredFaq.length;

      var result = {
        query: query,
        totalCount: totalCount,
        products: scoredProducts,
        journal: scoredJournal,
        events: scoredEvents,
        faq: scoredFaq,
        medical: medical
      };
      if (searchResultCache.size < 500) {
        searchResultCache.set(rawQuery, result);
      }
      return result;
    }

    function formatVariantChipLabel(prod, opt) {
      if (!prod || !opt) return "";
      var delta = Number(opt.priceDelta) || 0;
      var finalPrice = prod.price + delta;

      if (opt.label && /\$\s*\d/.test(opt.label)) {
        return opt.label;
      }

      var hasDeltas =
        prod.variants &&
        Array.isArray(prod.variants.options) &&
        prod.variants.options.some(function (o) {
          return (Number(o.priceDelta) || 0) !== 0;
        });

      if (hasDeltas || delta !== 0) {
        return opt.label + " - " + formatMoney(finalPrice);
      }

      return opt.label;
    }

    function renderVariantChipsHtml(prod) {
      if (
        !prod ||
        !prod.variants ||
        !Array.isArray(prod.variants.options) ||
        prod.variants.options.length <= 1
      ) {
        return "";
      }

      var variantName = prod.variants.name || "Option";
      var pickerId = "search-variant-picker-" + attrEsc(prod.id);
      var html =
        '    <div class="search-variant-picker" id="' +
        pickerId +
        '" role="radiogroup" aria-label="' +
        attrEsc(variantName) +
        " for " +
        attrEsc(prod.name || "") +
        '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
        i18nVarsAttr({ variant: variantName, product: prod.name || "" }) +
        '" hidden>';
      html += '      <div class="search-variant-chips">';

      prod.variants.options.forEach(function (opt) {
        var delta = Number(opt.priceDelta) || 0;
        var finalPrice = prod.price + delta;
        var isSold = !!opt.soldOut;
        var chipText = formatVariantChipLabel(prod, opt);
        var chipAriaLabel =
          opt.label +
          (delta !== 0 ? " (" + formatMoney(finalPrice) + ")" : "") +
          (isSold ? " (Sold Out)" : "");

        html +=
          '        <button type="button" class="search-variant-chip' +
          (isSold ? " is-sold-out" : "") +
          '" role="radio" aria-checked="false"' +
          ' data-item-id="' +
          attrEsc(prod.id) +
          '" data-variant-name="' +
          attrEsc(variantName) +
          '" data-variant-label="' +
          attrEsc(opt.label) +
          '" data-variant-delta="' +
          delta +
          '" data-price="' +
          finalPrice.toFixed(2) +
          '"' +
          (isSold ? ' disabled aria-disabled="true"' : ' tabindex="-1"') +
          ' aria-label="' +
          attrEsc(chipAriaLabel) +
          '">' +
          escapeSearchHtml(chipText + (isSold ? " (Sold Out)" : "")) +
          "</button>";
      });

      html += "      </div>";
      html += "    </div>";
      return html;
    }

    function searchBundleRecord(prod) {
      if (!prod || typeof prod.id !== "string" || prod.id.indexOf("bundle-") !== 0) return null;
      var bundles = (window.YL_PRODUCTS && window.YL_PRODUCTS.bundles) || [];
      var bare = prod.id.slice("bundle-".length);
      for (var i = 0; i < bundles.length; i++) {
        if (bundles[i] && bundles[i].id === bare) return bundles[i];
      }
      return null;
    }

    function searchBundleMembers(prod) {
      var bundle = searchBundleRecord(prod);
      return bundle ? bundleVariantMembers(bundle) : [];
    }

    function renderBundleVariantChipsHtml(prod, members) {
      if (!members.length) return "";
      var pickerId = "search-variant-picker-" + attrEsc(prod.id);
      var html =
        '    <div class="search-variant-picker search-bundle-picker" id="' +
        pickerId +
        '" data-bundle-item-id="' +
        attrEsc(prod.id) +
        '" hidden>';
      members.forEach(function (m) {
        html +=
          '      <div class="search-variant-group" role="radiogroup" data-product-id="' +
          attrEsc(m.productId) +
          '" aria-label="' +
          attrEsc(m.variantName + " for " + (m.product.name || "")) +
          '" data-i18n-tpl-aria-label="tpl.variantFor" data-i18n-vars="' +
          i18nVarsAttr({ variant: m.variantName, product: m.product.name || "" }) +
          '">';
        html +=
          '        <span class="search-variant-group-label" aria-hidden="true">' +
          escapeSearchHtml(m.product.name) +
          "</span>";
        html += '        <div class="search-variant-chips">';
        m.options.forEach(function (opt) {
          var isSold = !!opt.soldOut;
          html +=
            '<button type="button" class="search-variant-chip' +
            (isSold ? " is-sold-out" : "") +
            '" role="radio" aria-checked="false"' +
            ' data-item-id="' +
            attrEsc(prod.id) +
            '" data-bundle-product-id="' +
            attrEsc(m.productId) +
            '" data-variant-name="' +
            attrEsc(m.variantName) +
            '" data-variant-label="' +
            attrEsc(opt.label) +
            '" data-variant-delta="' +
            (Number(opt.priceDelta) || 0) +
            '"' +
            (isSold ? ' disabled aria-disabled="true"' : ' tabindex="-1"') +
            ' aria-label="' +
            attrEsc(
              m.product.name + " " + m.variantName + " " + opt.label + (isSold ? " (Sold Out)" : "")
            ) +
            '">' +
            escapeSearchHtml(opt.label + (isSold ? " (Sold Out)" : "")) +
            "</button>";
        });
        html += "        </div>";
        html += "      </div>";
      });
      html += '      <p class="search-bundle-hint" role="status"></p>';
      html += "    </div>";
      return html;
    }

    function getSearchChips() {
      var raw = window.YL_CONTENT && window.YL_CONTENT.search;
      var list = raw && Array.isArray(raw.popularChips) ? raw.popularChips : [];
      var chips = [];
      list.forEach(function (c) {
        if (!c || typeof c.label !== "string" || typeof c.query !== "string") return;
        var label = c.label.trim().slice(0, 40);
        var query = c.query.trim().slice(0, 60);
        if (!label || !query) return;
        chips.push({
          label: label,
          query: query,
          icon: SEARCH_CHIP_ICONS[c.icon] ? c.icon : "sparkle"
        });
      });
      return chips.length ? chips.slice(0, 8) : DEFAULT_SEARCH_CHIPS.slice();
    }

    function renderSearchChipsHtml(chips) {
      return chips
        .map(function (c) {
          return (
            '<button type="button" class="search-chip" data-search-query="' +
            escapeSearchHtml(c.query) +
            '"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            ">" +
            SEARCH_CHIP_ICONS[c.icon] +
            "</svg><span>" +
            escapeSearchHtml(c.label) +
            "</span></button>"
          );
        })
        .join("");
    }

    function renderNoResultsHtml(query) {
      return (
        '<div class="search-empty-state">' +
        '  <svg class="yl-icon search-empty-icon" width="36" height="36" ' +
        _S.b +
        '><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
        '  <h3 class="search-empty-title">No potion found for &ldquo;' +
        escapeSearchHtml(query) +
        "&rdquo;</h3>" +
        '  <p class="search-empty-text">Looking for bedtime rituals, bath soaks, bug defense, or upcoming pop-up markets? Try one of these popular searches:</p>' +
        '  <div class="search-empty-suggestions">' +
        renderSearchChipsHtml(getSearchChips()) +
        "  </div>" +
        '  <div class="search-empty-links">' +
        '    <a class="search-empty-link" href="/shop.html">Browse the full shop &rarr;</a>' +
        '    <a class="search-empty-link" href="/contact.html">Can&rsquo;t find it? Ask us directly &rarr;</a>' +
        "  </div>" +
        "</div>"
      );
    }

    function getRecentSearches() {
      try {
        var raw = localStorage.getItem(RECENT_SEARCHES_KEY);
        if (!raw) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter(function (q) {
            return typeof q === "string" && q.trim().length > 0;
          })
          .slice(0, MAX_RECENT_SEARCHES);
      } catch {
        return [];
      }
    }

    function recordRecentSearch(rawQuery, results) {
      var clean = String(rawQuery || "")
        .trim()
        .slice(0, 60);
      if (!clean) return getRecentSearches();
      if (results && (results.medical || results.totalCount <= 0)) return getRecentSearches();
      if (!results && medicalQueryRoute(clean)) return getRecentSearches();
      var existing = getRecentSearches();
      var lower = clean.toLowerCase();
      var next = [clean].concat(
        existing.filter(function (q) {
          return q.toLowerCase() !== lower;
        })
      );
      next = next.slice(0, MAX_RECENT_SEARCHES);
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    }

    function clearRecentSearches() {
      try {
        localStorage.removeItem(RECENT_SEARCHES_KEY);
      } catch {
        /* storage unavailable */
      }
    }

    function renderRecentSearchesInto(chipsSection) {
      if (!chipsSection) return;
      var existingGroup =
        typeof chipsSection.querySelector === "function"
          ? chipsSection.querySelector(".search-recent-group")
          : null;
      var recent = getRecentSearches();
      if (!recent.length) {
        if (existingGroup && existingGroup.parentNode) {
          existingGroup.parentNode.removeChild(existingGroup);
        }
        return;
      }
      if (!existingGroup) {
        existingGroup = document.createElement("div");
        existingGroup.className = "search-recent-group";
        if (typeof chipsSection.insertBefore === "function" && chipsSection.firstChild) {
          chipsSection.insertBefore(existingGroup, chipsSection.firstChild);
        } else if (typeof chipsSection.appendChild === "function") {
          chipsSection.appendChild(existingGroup);
        }
      }
      existingGroup.innerHTML =
        '<div class="search-recent-header">' +
        '  <span class="search-recent-title">Recent Searches</span>' +
        '  <button type="button" class="search-recent-clear" aria-label="Clear recent searches">Clear</button>' +
        "</div>" +
        '<div class="search-recent-chips" role="group" aria-label="Recent searches">' +
        recent
          .map(function (q) {
            return (
              '<button type="button" class="search-chip search-recent-chip" data-search-query="' +
              escapeSearchHtml(q) +
              '">' +
              escapeSearchHtml(q) +
              "</button>"
            );
          })
          .join("") +
        "</div>";
    }

    if (typeof window !== "undefined") {
      window.YL_SEARCH = {
        searchGlobal: searchGlobal,
        medicalQueryRoute: medicalQueryRoute,
        damerauLevenshtein: damerauLevenshtein,
        ensureSearchIndexLoaded: ensureSearchIndexLoaded,
        getRecentSearches: getRecentSearches,
        recordRecentSearch: recordRecentSearch,
        clearRecentSearches: clearRecentSearches
      };
    }

    var activeModalApi = null;

    function initGlobalSearchModal() {
      var modal = byId("global-search-modal");
      if (!modal) return null;
      modal.setAttribute("data-yl-keep-open-on-cart", "1");

      var input = null;
      var clearBtn = null;
      var closeBtn = null;
      var chipsSection = null;
      var resultsList = null;
      var resultCount = null;
      var bodyBound = false;
      var bindSearchModalBody = function () {};

      var lastFocusedElement = null;
      var debounceTimer = null;
      var selectedIndex = -1;
      var currentItems = [];
      var lastSuccessfulSearch = null;

      stockListeners.push(function (ids) {
        if (!Array.isArray(ids) || !ids.length) return;
        if (modal.hasAttribute("open") && input && input.value.trim() && selectedIndex === -1) {
          if (modal.querySelector(".search-item-action.is-expanded")) return;
          var cards = modal.querySelectorAll(".search-item-action[data-product-id]");
          var affectsVisible = false;
          for (var i = 0; i < cards.length; i++) {
            if (ids.indexOf(cards[i].getAttribute("data-product-id")) !== -1) {
              affectsVisible = true;
              break;
            }
          }
          if (affectsVisible) triggerSearch(input.value);
        }
      });

      function openModal(initialQuery, fallbackFocusEl) {
        window.YL_UTILS?.hydrateDialog?.(modal);
        bindSearchModalBody();
        if (window.YLCart && typeof window.YLCart.close === "function") window.YLCart.close();
        if (typeof closeWishDrawer === "function") closeWishDrawer();
        var openNav = qs(".nav-links.open");
        if (openNav) {
          var navToggleBtn = qs(".nav-toggle");
          if (navToggleBtn && typeof navToggleBtn.click === "function") navToggleBtn.click();
        }
        modal.removeAttribute("inert");
        modal._ylCartHandoff = false;
        lastFocusedElement = fallbackFocusEl || document.activeElement;
        window.YL_REFRESH_STOCK();
        if (typeof modal.showModal === "function") {
          modal.showModal();
        } else {
          modal.setAttribute("open", "");
        }

        var triggers = qsa("#globalSearchTrigger, [data-action='open-global-search']");
        triggers.forEach(function (btn) {
          btn.setAttribute("aria-expanded", "true");
        });

        var indexMissingAtOpen =
          !(typeof window !== "undefined" && window.YL_SEARCH_INDEX) ||
          (typeof hasMedicalQueryRouter === "function" && !hasMedicalQueryRouter());
        ensureSearchIndexLoaded().then(function () {
          if (indexMissingAtOpen && modal.hasAttribute("open") && input && input.value.trim()) {
            triggerSearch(input.value);
          }
        });

        if (input) {
          if (typeof initialQuery === "string") {
            input.value = initialQuery;
            triggerSearch(initialQuery);
          } else if (!input.value) {
            renderRecentSearchesInto(chipsSection);
            if (chipsSection) chipsSection.hidden = false;
            if (resultsList) resultsList.innerHTML = "";
            setResultsGridRole(false);
            if (clearBtn) clearBtn.hidden = true;
            if (resultCount) resultCount.textContent = "";
            input.setAttribute("aria-expanded", "false");
          } else {
            triggerSearch(input.value);
          }

          /* First-keystroke protection: only select if input still holds valueAtOpen. */
          var valueAtOpen = input.value;
          setTimeout(function () {
            if (document.activeElement !== input) input.focus();
            if (input.value && input.value === valueAtOpen && document.activeElement === input) {
              input.select();
            }
          }, 50);
        }
      }

      function onSearchModalClosed() {
        var triggers = qsa("#globalSearchTrigger, [data-action='open-global-search']");
        triggers.forEach(function (btn) {
          btn.setAttribute("aria-expanded", "false");
        });

        var openPickers = modal.querySelectorAll(".search-item-action.is-expanded");
        openPickers.forEach(function (wrap) {
          wrap.classList.remove("is-expanded");
          var trg = wrap.querySelector(".search-variant-trigger");
          if (trg) trg.setAttribute("aria-expanded", "false");
          var pck = wrap.querySelector(".search-variant-picker");
          if (pck) pck.hidden = true;
        });

        selectedIndex = -1;
        if (input) {
          input.removeAttribute("aria-activedescendant");
          input.setAttribute("aria-expanded", "false");
        }

        if (
          !modal._ylCartHandoff &&
          lastFocusedElement &&
          typeof lastFocusedElement.focus === "function"
        ) {
          lastFocusedElement.focus();
        }
        lastFocusedElement = null;
        modal._ylCartHandoff = false;
      }

      function closeModal() {
        if (typeof modal.close === "function") {
          modal.close();
        } else {
          modal.removeAttribute("open");
        }
        onSearchModalClosed();
      }

      modal.addEventListener("close", onSearchModalClosed);

      function triggerSearch(query) {
        var trimmed = (query || "").trim();
        if (!trimmed) {
          lastSuccessfulSearch = null;
          renderMedicalNote(resultsList, null, "globalSearchMedicalNote");
          setMedicalNoindex("search", false);
          renderRecentSearchesInto(chipsSection);
          if (chipsSection) chipsSection.hidden = false;
          if (resultsList) resultsList.innerHTML = "";
          setResultsGridRole(false);
          if (clearBtn) clearBtn.hidden = true;
          if (resultCount) resultCount.textContent = "";
          if (input) {
            input.setAttribute("aria-expanded", "false");
            input.removeAttribute("aria-activedescendant");
          }
          currentItems = [];
          selectedIndex = -1;
          return;
        }

        if (chipsSection) chipsSection.hidden = true;
        if (clearBtn) clearBtn.hidden = false;

        if (
          (!window.YL_SEARCH_INDEX ||
            (typeof hasMedicalQueryRouter === "function" && !hasMedicalQueryRouter())) &&
          !isSearchIndexLoading()
        ) {
          ensureSearchIndexLoaded().then(function () {
            if (
              window.YL_SEARCH_INDEX &&
              modal.hasAttribute("open") &&
              input &&
              input.value.trim()
            ) {
              triggerSearch(input.value);
            }
          });
        }

        var results = searchGlobal(trimmed);
        var medical = results.medical;
        renderMedicalNote(resultsList, medical, "globalSearchMedicalNote");
        setMedicalNoindex("search", !!medical);
        lastSuccessfulSearch =
          !medical && results.totalCount > 0 ? { query: trimmed, results: results } : null;

        if (medical && !results.query) {
          if (resultsList) resultsList.innerHTML = "";
          setResultsGridRole(false);
          if (resultCount) resultCount.textContent = "";
          currentItems = [];
          selectedIndex = -1;
          if (input) {
            input.setAttribute("aria-expanded", "false");
            input.removeAttribute("aria-activedescendant");
          }
          return;
        }

        renderResults(results);
      }

      function setResultsGridRole(hasRows) {
        if (!resultsList) return;
        if (hasRows) {
          resultsList.setAttribute("role", "grid");
          resultsList.setAttribute("aria-label", "Search results");
        } else {
          resultsList.removeAttribute("role");
          resultsList.removeAttribute("aria-label");
        }
      }

      function renderResults(results) {
        if (!resultsList) return;
        currentItems = [];
        selectedIndex = -1;

        if (results.totalCount === 0) {
          resultsList.innerHTML = renderNoResultsHtml(results.query);
          setResultsGridRole(false);

          if (resultCount) {
            resultCount.textContent =
              typeof window !== "undefined" && typeof window.YL_T === "function"
                ? window.YL_T("tpl.searchNoResults", { query: results.query })
                : "No results found for " + results.query;
          }
          if (input) {
            input.setAttribute("aria-expanded", "false");
            input.removeAttribute("aria-activedescendant");
          }
          return;
        }

        var html = "";
        var globalIdx = 0;

        // 1. Products Section
        if (results.products.length > 0) {
          html += '<div class="search-results-section" role="rowgroup">';
          html +=
            '  <div class="search-section-header" role="row" id="search-section-products-title">';
          html +=
            '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            ">" +
            _S.bag +
            "</svg> Products</span>";
          html +=
            '    <span class="search-section-count" role="gridcell">' +
            results.products.length +
            "</span>";
          html += "  </div>";
          results.products.forEach(function (prod) {
            var itemOptId = "search-opt-" + globalIdx;
            currentItems.push({ id: itemOptId, url: prod.url, type: "product", item: prod });

            var searchFrom = pricePrefixFrom(prod);
            var priceStr =
              searchFrom === null ? formatMoney(prod.price) : priceFromHTML(searchFrom);
            var liveSearchProd = getProductMap().get(prod.id) || null;
            var soldOut =
              prod.outOfStock === true ||
              prod.inStock === false ||
              prod.stock === 0 ||
              (!!liveSearchProd &&
                (liveSearchProd.inStock === false ||
                  liveSearchProd.stock === 0 ||
                  (Array.isArray(liveSearchProd.productIds) &&
                    !bundleMembersAvailable(liveSearchProd, getProductMap()))));
            var comingSoon = !!prod.comingSoon;
            var stockBadge = comingSoon
              ? '<span class="stock-badge coming-soon">Coming Soon</span>'
              : soldOut
                ? '<span class="stock-badge out-of-stock">Sold Out</span>'
                : '<span class="stock-badge in-stock">In Stock</span>';

            var hasVariants =
              !soldOut &&
              !comingSoon &&
              prod.variants &&
              Array.isArray(prod.variants.options) &&
              prod.variants.options.length > 1;

            html +=
              '<div class="search-result-item" id="' +
              itemOptId +
              '" role="row" aria-selected="false" data-item-index="' +
              globalIdx +
              '" data-url="' +
              attrEsc(rootAbsLink(prod.url)) +
              '">';
            html += '  <div class="search-item-cell" role="gridcell">';
            html +=
              '    <a href="' + attrEsc(rootAbsLink(prod.url)) + '" class="search-item-main">';
            html +=
              '    <img src="' +
              attrEsc(rootAbsImage(prod.image)) +
              '" alt="' +
              attrEsc(prod.name) +
              '" class="search-item-thumb" width="52" height="52" loading="lazy">';
            html += '    <div class="search-item-info">';
            html += '      <h4 class="search-item-title">' + escapeSearchHtml(prod.name) + "</h4>";
            html += '      <div class="search-item-meta">';
            html += '        <span class="search-item-price">' + priceStr + "</span>";
            html += "        " + stockBadge;
            html += "      </div>";
            if (prod.blurb) {
              html += '      <p class="search-item-blurb">' + escapeSearchHtml(prod.blurb) + "</p>";
            }
            html += "    </div>";
            html += "    </a>";
            html += "  </div>";
            html +=
              '  <div class="search-item-action" role="gridcell" data-product-id="' +
              attrEsc(prod.id) +
              '">';
            var liveStockCap =
              liveSearchProd && typeof liveSearchProd.stock === "number" && liveSearchProd.stock > 0
                ? liveSearchProd.stock
                : typeof prod.stock === "number" && prod.stock > 0
                  ? prod.stock
                  : null;
            if (comingSoon || (soldOut && !(liveSearchProd && liveSearchProd.productIds))) {
              html +=
                '    <a class="btn btn-outline btn-sm search-add-btn search-notify-link" href="' +
                attrEsc(rootAbsLink(prod.url)) +
                '">Notify me</a>';
            } else if (prod.id === "yallternative-gift-card") {
              html +=
                '    <a class="btn btn-outline btn-sm search-notify-link" href="/shop.html#gift-cards">Configure Card</a>';
            } else if (!soldOut) {
              var bundleMembers = searchBundleMembers(prod);
              var prodNameSafe = typeof prod.name === "string" ? prod.name : "";
              if (bundleMembers.length) {
                var bundlePickerId = "search-variant-picker-" + attrEsc(prod.id);
                var bundleAriaLabel = "Add " + prodNameSafe + ": choose options";
                html +=
                  '    <button type="button" class="btn btn-primary btn-sm search-add-btn search-variant-trigger"' +
                  ' data-item-id="' +
                  attrEsc(prod.id) +
                  '" data-has-variants="true" aria-expanded="false" aria-controls="' +
                  bundlePickerId +
                  '" aria-label="' +
                  attrEsc(bundleAriaLabel) +
                  '" data-i18n-tpl-aria-label="tpl.searchAddVariantOptions" data-i18n-vars="' +
                  i18nVarsAttr({ product: prodNameSafe }) +
                  '">' +
                  "+ Add</button>";
                html += renderBundleVariantChipsHtml(prod, bundleMembers);
              } else if (hasVariants) {
                var pickerId = "search-variant-picker-" + attrEsc(prod.id);
                var variantName =
                  (typeof prod.variants.name === "string" && prod.variants.name.trim()) || "Option";
                var variantAriaLabel = "Add " + prodNameSafe + ": choose " + variantName;
                html +=
                  '    <button type="button" class="btn btn-primary btn-sm search-add-btn search-variant-trigger"' +
                  ' data-item-id="' +
                  attrEsc(prod.id) +
                  '" data-has-variants="true" aria-expanded="false" aria-controls="' +
                  pickerId +
                  '" aria-label="' +
                  attrEsc(variantAriaLabel) +
                  '" data-i18n-tpl-aria-label="tpl.searchAddVariant" data-i18n-vars="' +
                  i18nVarsAttr({ product: prodNameSafe, variant: variantName }) +
                  '">' +
                  "+ Add</button>";
                html += renderVariantChipsHtml(prod);
              } else {
                var maxStockAttr = liveStockCap
                  ? ' data-item-max-quantity="' + liveStockCap + '"'
                  : "";
                html +=
                  '    <button type="button" class="btn btn-primary btn-sm yl-add-item search-add-btn"' +
                  ' data-item-id="' +
                  attrEsc(prod.id) +
                  '"' +
                  ' data-item-name="' +
                  attrEsc(prod.name) +
                  '"' +
                  ' data-item-price="' +
                  prod.price.toFixed(2) +
                  '"' +
                  ' data-item-image="' +
                  attrEsc(rootAbsImage(prod.image)) +
                  '"' +
                  ' data-item-description="' +
                  attrEsc(prod.blurb || "") +
                  '"' +
                  ' data-item-url="' +
                  attrEsc(prod.url || "") +
                  '"' +
                  maxStockAttr +
                  ">" +
                  "+ Add</button>";
              }
            }
            html += "  </div>";
            html += "</div>";
            globalIdx++;
          });
          html += "</div>";
        }

        // 2. Journal Section
        if (results.journal.length > 0) {
          html += '<div class="search-results-section" role="rowgroup">';
          var jTitle =
            (window.YL_CONTENT && window.YL_CONTENT.journal && window.YL_CONTENT.journal.title) ||
            "Root & Ritual";
          html +=
            '  <div class="search-section-header" role="row" id="search-section-journal-title">';
          html +=
            '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            ">" +
            _S.book +
            "</svg> " +
            escapeSearchHtml(jTitle) +
            "</span>";
          html +=
            '    <span class="search-section-count" role="gridcell">' +
            results.journal.length +
            "</span>";
          html += "  </div>";
          results.journal.forEach(function (art) {
            var itemOptId = "search-opt-" + globalIdx;
            currentItems.push({ id: itemOptId, url: art.url, type: "journal", item: art });

            html +=
              '<div class="search-result-item" id="' +
              itemOptId +
              '" role="row" aria-selected="false" data-item-index="' +
              globalIdx +
              '" data-url="' +
              attrEsc(rootAbsLink(art.url)) +
              '">';
            html += '  <div class="search-item-cell" role="gridcell">';
            html += '    <a href="' + attrEsc(rootAbsLink(art.url)) + '" class="search-item-main">';
            html +=
              '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" ' +
              _S.a +
              ">" +
              _S.book +
              "</svg></div>";
            html += '    <div class="search-item-info">';
            html += '      <h4 class="search-item-title">' + escapeSearchHtml(art.title) + "</h4>";
            html += '      <div class="search-item-meta">';
            if (art.readTime) {
              html +=
                '        <span class="search-tag-pill">' +
                escapeSearchHtml(art.readTime) +
                "</span>";
            }
            if (art.date) {
              html +=
                '        <span class="search-tag-pill">' + escapeSearchHtml(art.date) + "</span>";
            }
            html += "      </div>";
            if (art.excerpt) {
              html +=
                '      <p class="search-item-blurb">' + escapeSearchHtml(art.excerpt) + "</p>";
            }
            html += "    </div>";
            html += "    </a>";
            html += "  </div>";
            html += "</div>";
            globalIdx++;
          });
          html += "</div>";
        }

        // 3. Markets & Events Section
        if (results.events.length > 0) {
          html += '<div class="search-results-section" role="rowgroup">';
          html +=
            '  <div class="search-section-header" role="row" id="search-section-events-title">';
          html +=
            '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            '><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> Markets &amp; Events</span>';
          html +=
            '    <span class="search-section-count" role="gridcell">' +
            results.events.length +
            "</span>";
          html += "  </div>";
          results.events.forEach(function (ev) {
            var itemOptId = "search-opt-" + globalIdx;
            currentItems.push({ id: itemOptId, url: ev.url, type: "event", item: ev });

            html +=
              '<div class="search-result-item" id="' +
              itemOptId +
              '" role="row" aria-selected="false" data-item-index="' +
              globalIdx +
              '" data-url="' +
              attrEsc(rootAbsLink(ev.url)) +
              '">';
            html += '  <div class="search-item-cell" role="gridcell">';
            html += '    <a href="' + attrEsc(rootAbsLink(ev.url)) + '" class="search-item-main">';
            var evBadge = formatEventBadge(ev);
            var evDateText = ev.dateLabel || ev.date || "";
            html += '    <div class="search-event-badge" aria-hidden="true">';
            if (evBadge.month) {
              html += '<span class="event-badge-month">' + evBadge.month + "</span>";
            }
            html +=
              '<span class="event-badge-day">' + escapeSearchHtml(evBadge.day) + "</span></div>";
            html += '    <div class="search-item-info">';
            html +=
              '      <h4 class="search-item-title">' +
              escapeSearchHtml(ev.name || ev.title) +
              "</h4>";
            html += '      <div class="search-item-meta">';
            if (evDateText) {
              html +=
                '        <span class="search-event-date">' +
                escapeSearchHtml(evDateText) +
                "</span>";
            }
            if (ev.location) {
              html += "        <span>" + escapeSearchHtml(ev.location) + "</span>";
            }
            if (ev.type) {
              html +=
                '        <span class="search-tag-pill">' + escapeSearchHtml(ev.type) + "</span>";
            }
            if (searchEventIsPast(ev)) {
              html += '        <span class="search-tag-pill">Past event</span>';
            }
            html += "      </div>";
            if (ev.note || ev.description) {
              html +=
                '      <p class="search-item-blurb">' +
                escapeSearchHtml(ev.note || ev.description) +
                "</p>";
            }
            html += "    </div>";
            html += "    </a>";
            html += "  </div>";
            html += "</div>";
            globalIdx++;
          });
          html += "</div>";
        }

        // 4. FAQ Section
        if (results.faq.length > 0) {
          html += '<div class="search-results-section" role="rowgroup">';
          html += '  <div class="search-section-header" role="row" id="search-section-faq-title">';
          html +=
            '    <span role="gridcell"><svg class="yl-icon" width="16" height="16" ' +
            _S.a +
            ">" +
            _S.help +
            "</svg> FAQ &amp; Help</span>";
          html +=
            '    <span class="search-section-count" role="gridcell">' +
            results.faq.length +
            "</span>";
          html += "  </div>";
          results.faq.forEach(function (f) {
            var itemOptId = "search-opt-" + globalIdx;
            currentItems.push({ id: itemOptId, url: f.url, type: "faq", item: f });

            html +=
              '<div class="search-result-item" id="' +
              itemOptId +
              '" role="row" aria-selected="false" data-item-index="' +
              globalIdx +
              '" data-url="' +
              attrEsc(rootAbsLink(f.url)) +
              '">';
            html += '  <div class="search-item-cell" role="gridcell">';
            html += '    <a href="' + attrEsc(rootAbsLink(f.url)) + '" class="search-item-main">';
            html +=
              '    <div class="search-faq-icon" aria-hidden="true"><svg class="yl-icon" width="18" height="18" ' +
              _S.a +
              ">" +
              _S.help +
              "</svg></div>";
            html += '    <div class="search-item-info">';
            html += '      <h4 class="search-item-title">' + escapeSearchHtml(f.question) + "</h4>";
            if (f.category) {
              html +=
                '      <div class="search-item-meta"><span class="search-tag-pill">' +
                escapeSearchHtml(f.category) +
                "</span></div>";
            }
            if (f.answer) {
              html += '      <p class="search-item-blurb">' + escapeSearchHtml(f.answer) + "</p>";
            }
            html += "    </div>";
            html += "    </a>";
            html += "  </div>";
            html += "</div>";
            globalIdx++;
          });
          html += "</div>";
        }

        resultsList.innerHTML = html;
        setResultsGridRole(currentItems.length > 0);

        // Screen reader announcement
        if (resultCount) {
          var hasJournal = (getSearchIndex().journal || []).length > 0;
          var t = typeof window !== "undefined" ? window.YL_T : null;
          var pluralUnit = function (n, oneKey, manyKey, oneFb, manyFb) {
            return n + " " + tr(n === 1 ? oneKey : manyKey, null, n === 1 ? oneFb : manyFb);
          };
          var prodTxt = pluralUnit(
            results.products.length,
            "search.productOne",
            "search.productOther",
            "product",
            "products"
          );
          var jrnlTxt = pluralUnit(
            results.journal.length,
            "search.articleOne",
            "search.articleOther",
            "article",
            "articles"
          );
          var evtTxt = pluralUnit(
            results.events.length,
            "search.eventOne",
            "search.eventOther",
            "event",
            "events"
          );
          var faqTxt = pluralUnit(
            results.faq.length,
            "search.faqOne",
            "search.faqOther",
            "FAQ",
            "FAQs"
          );
          var summaryVars = {
            products: prodTxt,
            journal: hasJournal ? jrnlTxt : "",
            events: evtTxt,
            faqs: faqTxt,
            query: results.query
          };
          var summary =
            typeof t === "function"
              ? t(
                  hasJournal ? "tpl.searchResultsFoundWithJournal" : "tpl.searchResultsFound",
                  summaryVars
                )
              : "Found " +
                prodTxt +
                ", " +
                (hasJournal ? jrnlTxt + ", " : "") +
                evtTxt +
                ", and " +
                faqTxt +
                " for " +
                results.query;
          resultCount.textContent = summary;
        }

        if (input) {
          input.setAttribute("aria-expanded", "true");
        }
      }

      function selectOption(index, scrollIntoView) {
        if (!currentItems.length) {
          selectedIndex = -1;
          if (input) input.removeAttribute("aria-activedescendant");
          return;
        }

        if (index < 0) index = currentItems.length - 1;
        if (index >= currentItems.length) index = 0;

        selectedIndex = index;
        var activeItemMeta = currentItems[selectedIndex];

        var items = resultsList ? resultsList.querySelectorAll(".search-result-item") : [];
        items.forEach(function (el, idx) {
          if (idx === selectedIndex) {
            el.classList.add("is-selected");
            el.setAttribute("aria-selected", "true");
            if (scrollIntoView && typeof el.scrollIntoView === "function") {
              el.scrollIntoView({ block: "nearest", behavior: "smooth" });
            }
          } else {
            el.classList.remove("is-selected");
            el.setAttribute("aria-selected", "false");
          }
        });

        if (input && activeItemMeta) {
          input.setAttribute("aria-activedescendant", activeItemMeta.id);
        }
      }

      function executeOption(index) {
        if (index < 0 || index >= currentItems.length) return;
        var activeItemMeta = currentItems[index];
        var target = activeItemMeta ? safeLinkUrl(rootAbsLink(activeItemMeta.url)) : "";
        if (target) {
          if (lastSuccessfulSearch) {
            recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
          }
          closeModal();
          window.location.href = target;
        }
      }

      // Event Listeners
      document.addEventListener("click", function (e) {
        var trigger = e.target.closest("#globalSearchTrigger, [data-action='open-global-search']");
        if (trigger) {
          e.preventDefault();
          openModal();
          return;
        }

        var clearRecent = e.target.closest(".search-recent-clear");
        if (clearRecent && !clearRecent.closest("[data-shop-search-scope]")) {
          e.preventDefault();
          clearRecentSearches();
          renderRecentSearchesInto(chipsSection);
          return;
        }

        // Quick chip clicks (inside modal, empty state, or inline recovery chips)
        var chip = e.target.closest(".search-chip");
        if (chip && !chip.closest("[data-shop-search-scope]")) {
          e.preventDefault();
          var query = chip.getAttribute("data-search-query") || chip.textContent.trim();
          if (!modal.hasAttribute("open")) {
            openModal(query);
            if (lastSuccessfulSearch) {
              recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
            }
            return;
          }
          if (input) {
            input.value = query;
            triggerSearch(query);
            if (lastSuccessfulSearch) {
              recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
            }
            input.focus();
          }
        }
      });

      modal.addEventListener("click", function (e) {
        if (e.target === modal) {
          closeModal();
        }
      });

      // Focus trapping and modal keydown handler
      modal.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeModal();
          return;
        }

        if (e.key === "Tab") {
          trapDialogTabFocus(e, modal);
        }
      });

      // Global keyboard shortcut: Cmd+K / Ctrl+K
      document.addEventListener("keydown", function (e) {
        var isMac =
          typeof navigator !== "undefined" && /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
        var isCmdK = (isMac ? e.metaKey : e.ctrlKey) && (e.key === "k" || e.key === "K");

        if (isCmdK) {
          e.preventDefault();
          if (modal.hasAttribute("open")) {
            closeModal();
          } else {
            openModal();
          }
        }
      });

      function handleBundleChipClick(chip) {
        var picker = chip.closest(".search-bundle-picker");
        if (!picker) return;
        var group = chip.closest(".search-variant-group");
        if (group) {
          group.querySelectorAll(".search-variant-chip").forEach(function (c) {
            c.setAttribute("aria-checked", c === chip ? "true" : "false");
            c.classList.toggle("is-selected", c === chip);
          });
        }

        var groups = Array.from(picker.querySelectorAll(".search-variant-group"));
        var chosen = {};
        var pending = null;
        groups.forEach(function (g) {
          var picked = g.querySelector('.search-variant-chip[aria-checked="true"]');
          if (picked) {
            chosen[g.getAttribute("data-product-id")] = picked.getAttribute("data-variant-label");
          } else if (!pending) {
            pending = g;
          }
        });

        var hint = picker.querySelector(".search-bundle-hint");
        if (pending) {
          var pendingLabel = pending.querySelector(".search-variant-group-label");
          if (hint) {
            hint.textContent =
              "Now pick a " +
              (pending.getAttribute("aria-label") || "option").split(" for ")[0].toLowerCase() +
              " for " +
              (pendingLabel ? pendingLabel.textContent : "the other item") +
              ".";
          }
          var nextChip = pending.querySelector(".search-variant-chip:not([disabled])");
          if (nextChip) {
            nextChip.setAttribute("tabindex", "0");
            nextChip.focus();
          }
          return;
        }
        if (hint) hint.textContent = "";

        var itemId = picker.getAttribute("data-bundle-item-id");
        var index = getSearchIndex();
        var prod = (index.products || []).find(function (p) {
          return p.id === itemId;
        });
        if (!prod) return;
        var bundle = searchBundleRecord(prod);
        var pMap = getProductMap();
        var price = prod.price;
        if (bundle && Array.isArray(bundle.productIds)) {
          var baseSum = 0;
          var deltaSum = 0;
          bundle.productIds.forEach(function (pid) {
            var member = pMap.get(pid);
            if (!member) return;
            baseSum += member.originalPrice || member.price || 0;
            var label = chosen[pid];
            if (label && member.variants && Array.isArray(member.variants.options)) {
              var opt = member.variants.options.find(function (o) {
                return o && o.label === label;
              });
              if (opt && typeof opt.priceDelta === "number") deltaSum += opt.priceDelta;
            }
          });
          if (baseSum > 0) price = bundlePriceFor(bundle, baseSum, deltaSum);
        }

        if (window.YLCart && typeof window.YLCart.addItem === "function") {
          window.YLCart.addItem({
            id: prod.id,
            name: prod.name,
            price: price,
            image: prod.image,
            category: "bundle",
            bundleVariants: chosen,
            qty: 1
          });
        }
        chip.classList.add("is-added");
        var addedText = chip.textContent;
        var bundleAddedLabel = tr("cart.upsellAdded", null, "Added");
        chip.textContent = "\u2713 " + bundleAddedLabel;
        setTimeout(function () {
          chip.classList.remove("is-added");
          chip.textContent = addedText;
        }, 1000);
      }

      bindSearchModalBody = function () {
        if (bodyBound) return;
        input = byId("globalSearchInput");
        clearBtn = byId("globalSearchClearBtn");
        closeBtn = byId("globalSearchCloseBtn");
        chipsSection = byId("globalSearchChipsSection");
        resultsList = byId("globalSearchResultsList");
        resultCount = byId("globalSearchResultCount");
        if (!input && !resultsList) return;
        bodyBound = true;

        if (closeBtn) {
          closeBtn.addEventListener("click", function (e) {
            e.preventDefault();
            closeModal();
          });
        }

        if (clearBtn) {
          clearBtn.addEventListener("click", function (e) {
            e.preventDefault();
            if (input) {
              input.value = "";
              triggerSearch("");
              input.focus();
            }
          });
        }

        if (input) {
          input.addEventListener("input", function () {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(function () {
              triggerSearch(input.value);
            }, 150);
          });

          input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              selectOption(selectedIndex + 1, true);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              selectOption(selectedIndex <= 0 ? currentItems.length - 1 : selectedIndex - 1, true);
            } else if (e.key === "Enter") {
              if (selectedIndex >= 0) {
                e.preventDefault();
                executeOption(selectedIndex);
              } else if (currentItems.length > 0) {
                e.preventDefault();
                executeOption(0);
              }
            }
          });
        }

        if (resultsList) {
          resultsList.addEventListener("click", function (e) {
            if (
              lastSuccessfulSearch &&
              e.target.closest(".search-item-main, .search-add-btn, .search-variant-chip")
            ) {
              recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
            }
            // 1. Variant Trigger Button click
            var variantTrigger = e.target.closest(".search-variant-trigger");
            if (variantTrigger) {
              e.preventDefault();
              e.stopPropagation();
              var actionWrap = variantTrigger.closest(".search-item-action");
              if (actionWrap) {
                var picker = actionWrap.querySelector(".search-variant-picker");
                if (picker) {
                  var allOpenActions = resultsList.querySelectorAll(
                    ".search-item-action.is-expanded"
                  );
                  allOpenActions.forEach(function (openAction) {
                    if (openAction !== actionWrap) {
                      openAction.classList.remove("is-expanded");
                      var otherTrigger = openAction.querySelector(".search-variant-trigger");
                      if (otherTrigger) otherTrigger.setAttribute("aria-expanded", "false");
                      var otherPicker = openAction.querySelector(".search-variant-picker");
                      if (otherPicker) otherPicker.hidden = true;
                    }
                  });

                  actionWrap.classList.add("is-expanded");
                  variantTrigger.setAttribute("aria-expanded", "true");
                  picker.hidden = false;

                  var chips = Array.from(
                    picker.querySelectorAll(".search-variant-chip:not([disabled])")
                  );
                  if (chips.length > 0) {
                    chips.forEach(function (c, idx) {
                      c.setAttribute("tabindex", idx === 0 ? "0" : "-1");
                    });
                    setTimeout(function () {
                      chips[0].focus();
                    }, 30);
                  }
                }
              }
              return;
            }

            // 2. Variant Chip click
            var chip = e.target.closest(".search-variant-chip");
            if (chip) {
              e.preventDefault();
              e.stopPropagation();
              if (chip.disabled || chip.classList.contains("is-sold-out")) {
                return;
              }

              var itemId = chip.getAttribute("data-item-id");
              var variantName = chip.getAttribute("data-variant-name") || "";
              var variantLabel = chip.getAttribute("data-variant-label") || "";
              var variantDelta = Number(chip.getAttribute("data-variant-delta")) || 0;

              if (chip.hasAttribute("data-bundle-product-id")) {
                handleBundleChipClick(chip);
                return;
              }

              var index = getSearchIndex();
              var prod = (index.products || []).find(function (p) {
                return p.id === itemId;
              });

              var liveMap = getProductMap();
              var liveProd = liveMap ? liveMap.get(itemId) : null;
              var resolvedMaxQty =
                liveProd && typeof liveProd.stock === "number" && liveProd.stock > 0
                  ? liveProd.stock
                  : prod && typeof prod.stock === "number" && prod.stock > 0
                    ? prod.stock
                    : null;
              if (prod) {
                if (
                  typeof window !== "undefined" &&
                  window.YLCart &&
                  typeof window.YLCart.addItem === "function"
                ) {
                  window.YLCart.addItem({
                    id: prod.id,
                    name: prod.name,
                    price: prod.price,
                    image: prod.image,
                    category: prod.category,
                    variantName: variantName || (prod.variants ? prod.variants.name : ""),
                    variantLabel: variantLabel,
                    variantDelta: variantDelta,
                    maxQty: resolvedMaxQty,
                    qty: 1
                  });
                }

                var chipPicker = chip.closest(".search-variant-picker");
                if (chipPicker) {
                  var allChips = chipPicker.querySelectorAll(".search-variant-chip");
                  allChips.forEach(function (c) {
                    c.setAttribute("aria-checked", c === chip ? "true" : "false");
                  });
                }
                chip.classList.add("is-added");
                var originalText = chip.textContent;
                var addedLabel = tr("cart.upsellAdded", null, "Added");
                chip.textContent = "\u2713 " + addedLabel;
                setTimeout(function () {
                  chip.classList.remove("is-added");
                  chip.textContent = originalText;
                }, 1000);
              }
              return;
            }

            // 3. Regular Add Button click (single items; exclude links like Notify me)
            var addBtn = e.target.closest(
              ".search-add-btn:not(.search-variant-trigger):not(.search-notify-link)"
            );
            if (addBtn) {
              addBtn.classList.add("is-added");
              var orig = addBtn.textContent;
              var btnAddedLabel = tr("cart.upsellAdded", null, "Added");
              addBtn.textContent = "\u2713 " + btnAddedLabel;
              setTimeout(function () {
                addBtn.classList.remove("is-added");
                addBtn.textContent = orig;
              }, 1200);
            }
          });

          resultsList.addEventListener("keydown", function (e) {
            var chip = e.target.closest(".search-variant-chip");
            if (chip) {
              var picker = chip.closest(".search-variant-picker");
              if (!picker) return;
              var actionWrap = picker.closest(".search-item-action");
              var chips = Array.from(
                picker.querySelectorAll(".search-variant-chip:not([disabled])")
              );
              var currentIdx = chips.indexOf(chip);

              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                if (chips.length > 0) {
                  var nextIdx = (currentIdx + 1) % chips.length;
                  chips.forEach(function (c, idx) {
                    c.setAttribute("tabindex", idx === nextIdx ? "0" : "-1");
                  });
                  chips[nextIdx].focus();
                }
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                if (chips.length > 0) {
                  var prevIdx = (currentIdx - 1 + chips.length) % chips.length;
                  chips.forEach(function (c, idx) {
                    c.setAttribute("tabindex", idx === prevIdx ? "0" : "-1");
                  });
                  chips[prevIdx].focus();
                }
              } else if (e.key === " " || e.key === "Enter" || e.key === "Spacebar") {
                e.preventDefault();
                chip.click();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (actionWrap) {
                  actionWrap.classList.remove("is-expanded");
                  picker.hidden = true;
                  var trigger = actionWrap.querySelector(".search-variant-trigger");
                  if (trigger) {
                    trigger.setAttribute("aria-expanded", "false");
                    trigger.focus();
                  }
                }
              }
            }
          });
        }
      };
      bindSearchModalBody();

      activeModalApi = {
        openModal: function (initialQuery, fallbackFocusEl, recordChip) {
          openModal(initialQuery, fallbackFocusEl);
          if (recordChip && lastSuccessfulSearch) {
            recordRecentSearch(lastSuccessfulSearch.query, lastSuccessfulSearch.results);
          }
        },
        closeModal: closeModal
      };
      return activeModalApi;
    }

    return {
      SPANISH_SEARCH_ALIASES: SPANISH_SEARCH_ALIASES,
      SPANISH_SEARCH_PHRASES: SPANISH_SEARCH_PHRASES,
      replaceSpanishSearchPhrases: replaceSpanishSearchPhrases,
      damerauLevenshtein: damerauLevenshtein,
      getSearchIndex: getSearchIndex,
      onIndexLoaded: onIndexLoaded,
      tokenizeQuery: tokenizeQuery,
      expandTokensWithSynonyms: expandTokensWithSynonyms,
      searchGlobal: searchGlobal,
      formatEventBadge: formatEventBadge,
      formatVariantChipLabel: formatVariantChipLabel,
      renderVariantChipsHtml: renderVariantChipsHtml,
      renderNoResultsHtml: renderNoResultsHtml,
      getSearchChips: getSearchChips,
      renderSearchChipsHtml: renderSearchChipsHtml,
      SEARCH_CHIP_ICONS: SEARCH_CHIP_ICONS,
      DEFAULT_SEARCH_CHIPS: DEFAULT_SEARCH_CHIPS,
      getRecentSearches: getRecentSearches,
      recordRecentSearch: recordRecentSearch,
      clearRecentSearches: clearRecentSearches,
      initGlobalSearchModal: initGlobalSearchModal,
      openModal: function (initialQuery, fallbackFocusEl, recordChip) {
        if (!activeModalApi) initGlobalSearchModal();
        if (activeModalApi) activeModalApi.openModal(initialQuery, fallbackFocusEl, recordChip);
      },
      _reset: function () {
        searchIndexCache = null;
        tokenQueryCache.clear();
        expandCache.clear();
        searchResultCache.clear();
      }
    };
  }

  if (root) root.YL_GLOBAL_SEARCH = makeGlobalSearch;
  if (typeof module !== "undefined" && module.exports) module.exports = makeGlobalSearch;
})(typeof window !== "undefined" ? window : null);

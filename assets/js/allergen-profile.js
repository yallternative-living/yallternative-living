/* global module, require */
/**
 * @fileoverview Client-side allergen exclusion profile persisted in localStorage.
 * Shared across shop.html, the Apothecary Quiz, and generated product pages.
 * Keeps zero PII, makes zero network requests, and falls back to in-memory
 * state if browser storage is unavailable.
 */
((root) => {
  "use strict";

  var KEY = "yl_allergen_profile_v1";
  var FALLBACK_MAP = {
    "tree-nuts": "Tree Nuts",
    beeswax: "Beeswax",
    "baking-soda": "Baking Soda",
    "essential-oils": "Essential Oils",
    lanolin: "Lanolin",
    soy: "Soy",
    fragrance: "Fragrance",
    sls: "Sodium Lauryl Sulfate (SLS)"
  };
  var BANNER_LABELS = {
    "tree-nuts": "Tree Nuts (Almond Oil)"
  };
  var WARN_SVG =
    '<svg class="pdp-allergen-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>' +
    '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  var ARROW_SVG =
    '<svg class="pdp-allergen-arrow" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

  var mem = [];
  var listeners = [];
  var storageBound = false;

  var getMap = () => {
    var cu =
      (root && root.YL_CARD_UTILS) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./product-card-utils.js")
        : null);
    return (cu && cu.ALLERGEN_MAP) || FALLBACK_MAP;
  };

  var normalize = (list) => {
    if (!Array.isArray(list)) return [];
    var map = getMap();
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var k = String(list[i] == null ? "" : list[i])
        .trim()
        .toLowerCase();
      if (k && Object.prototype.hasOwnProperty.call(map, k) && out.indexOf(k) === -1) {
        out.push(k);
      }
    }
    return out;
  };

  var getStorage = () => {
    try {
      return root && root.localStorage ? root.localStorage : null;
    } catch {
      return null;
    }
  };

  var parseStored = (raw) => {
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return normalize(parsed);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.exclude)) {
        return normalize(parsed.exclude);
      }
    } catch {
      /* ignore malformed storage value */
    }
    return [];
  };

  var get = () => {
    var s = getStorage();
    if (!s) return mem.slice();
    try {
      var raw = s.getItem(KEY);
      mem = raw ? parseStored(raw) : [];
    } catch {
      /* fall back to in-memory cache */
    }
    return mem.slice();
  };

  var notify = (list, source) => {
    var copy = list.slice();
    listeners.slice().forEach((fn) => {
      try {
        fn(copy.slice(), source);
      } catch {
        /* isolate subscriber failures */
      }
    });
  };

  var set = (list) => {
    var next = normalize(list);
    mem = next.slice();
    var s = getStorage();
    if (s) {
      try {
        if (next.length) s.setItem(KEY, JSON.stringify({ v: 1, exclude: next }));
        else s.removeItem(KEY);
      } catch {
        /* retain in-memory fallback when storage writes fail */
      }
    }
    notify(next, "local");
    return next.slice();
  };

  var clear = () => set([]);

  var labelFor = (key) => {
    var map = getMap();
    return BANNER_LABELS[key] || map[key] || String(key || "");
  };

  var bindStorage = () => {
    if (storageBound || !root || typeof root.addEventListener !== "function") return;
    storageBound = true;
    root.addEventListener("storage", (e) => {
      if (e && e.key !== null && e.key !== KEY) return;
      var next = e && e.key === KEY ? parseStored(e.newValue) : get();
      mem = next.slice();
      notify(next, "storage");
    });
  };

  var subscribe = (fn) => {
    if (typeof fn !== "function") return () => {};
    bindStorage();
    listeners.push(fn);
    return () => {
      var idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    };
  };

  var applyToQuizStep = (stepEl, keys) => {
    if (!stepEl || typeof stepEl.querySelectorAll !== "function") return;
    var list = normalize(Array.isArray(keys) ? keys : get());
    if (!list.length) return;
    stepEl.querySelectorAll(".quiz-option-checkbox").forEach((cb) => {
      var isExcl = cb.dataset?.exclusive === "true" || cb.value === "none";
      cb.checked = isExcl ? false : list.indexOf(cb.value) !== -1;
    });
  };

  var syncShopClearBtn = (allergenRow, onClear) => {
    if (!allergenRow) return;
    var group = allergenRow.closest?.(".attr-filter-group") || allergenRow.parentNode;
    if (!group || typeof group.querySelector !== "function") return;
    var btn = group.querySelector("#shopClearSavedAllergensBtn");
    var hasSaved = get().length > 0;
    if (!btn) {
      var doc = allergenRow.ownerDocument;
      if (!doc || !hasSaved) return;
      btn = doc.createElement("button");
      btn.type = "button";
      btn.id = "shopClearSavedAllergensBtn";
      btn.className = "allergen-clear-saved";
      btn.textContent = "Clear saved preferences";
      btn.addEventListener("click", () => {
        clear();
        if (typeof onClear === "function") onClear();
      });
      group.appendChild(btn);
    }
    btn.hidden = !hasSaved;
  };

  var bindShop = (row, state, sync, render, renderFromUser) => {
    if (!row || !state) return null;
    var filterKnown = (list) =>
      normalize(list).filter((v) => row.querySelector('[data-exclude-allergen="' + v + '"]'));
    return {
      hydrate: () => {
        var list = filterKnown(get());
        if (list.length) state.excl = list;
      },
      save: () => set(state.excl),
      syncClear: () =>
        syncShopClearBtn(row, () => {
          state.excl = [];
          sync();
          renderFromUser();
        }),
      watch: () =>
        subscribe((list, src) => {
          var next = filterKnown(list);
          if (src === "local" && next.join(",") === state.excl.join(",")) return;
          state.excl = next;
          sync();
          render();
        })
    };
  };

  var appendFormattedList = (doc, parent, keys) => {
    var labels = keys.map(labelFor);
    labels.forEach((lbl, idx) => {
      if (idx > 0) {
        var sep = labels.length === 2 ? " and " : idx === labels.length - 1 ? ", and " : ", ";
        parent.appendChild(doc.createTextNode(sep));
      }
      var strong = doc.createElement("strong");
      strong.textContent = lbl;
      parent.appendChild(strong);
    });
  };

  var syncPdpConflicts = (doc) => {
    if (!doc || typeof doc.querySelector !== "function") return [];
    var saved = get();
    var badges = [...doc.querySelectorAll(".pdp-ingredients-block [data-allergen]")];
    var matched = [];
    badges.forEach((el) => {
      var key = String(el.getAttribute("data-allergen") || "")
        .trim()
        .toLowerCase();
      var hit = key && saved.indexOf(key) !== -1;
      el.classList.toggle("ing-badge--matched", !!hit);
      if (hit) {
        el.setAttribute("data-allergen-conflict", "true");
        if (matched.indexOf(key) === -1) matched.push(key);
      } else {
        el.removeAttribute("data-allergen-conflict");
      }
    });
    var details = doc.querySelector(".pdp-details");
    var rawProdAllergens = details?.getAttribute?.("data-product-allergens") || "";
    if (rawProdAllergens && saved.length) {
      rawProdAllergens.split(",").forEach((raw) => {
        var k = raw.trim().toLowerCase();
        if (k && saved.indexOf(k) !== -1 && matched.indexOf(k) === -1) matched.push(k);
      });
    }
    var prods = root?.YL_PRODUCTS?.products;
    if (Array.isArray(prods)) {
      doc.querySelectorAll("#pdpRitualSection .pdp-ritual-item[data-product-id]").forEach((row) => {
        var pid = row.getAttribute("data-product-id");
        var prod = prods.find((p) => p && p.id === pid);
        var conflict =
          saved.length > 0 &&
          Array.isArray(prod?.allergens) &&
          prod.allergens.some((a) => saved.indexOf(a) !== -1);
        if (conflict) {
          row.setAttribute("data-allergen-conflict", "true");
          var cb = row.querySelector('input[type="checkbox"]:not(:disabled)');
          if (cb && cb.checked) {
            cb.checked = false;
            try {
              cb.dispatchEvent(new Event("change", { bubbles: true }));
            } catch {
              /* ignore */
            }
          }
        } else {
          row.removeAttribute("data-allergen-conflict");
        }
      });
    }

    var existing = doc.getElementById("pdpAllergenBanner");
    if (!matched.length) {
      if (existing) existing.remove();
      return [];
    }

    if (!details) return matched;
    var anchor =
      details.querySelector(".pdp-variant-group") ||
      details.querySelector(".pdp-actions") ||
      details.querySelector(".pdp-price-row");

    var banner = existing || doc.createElement("div");
    banner.id = "pdpAllergenBanner";
    banner.className = "pdp-allergen-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-labelledby", "pdpAllergenBannerTitle");
    banner.innerHTML = "";

    var iconWrap = doc.createElement("span");
    iconWrap.className = "pdp-allergen-icon-wrap";
    iconWrap.innerHTML = WARN_SVG;

    var body = doc.createElement("div");
    body.className = "pdp-allergen-body";

    var title = doc.createElement("h2");
    title.id = "pdpAllergenBannerTitle";
    title.className = "pdp-allergen-title";
    title.textContent = "Matches your saved sensitivities";

    var copy = doc.createElement("p");
    copy.className = "pdp-allergen-copy";
    copy.appendChild(doc.createTextNode("This formula includes "));
    appendFormattedList(doc, copy, matched);
    copy.appendChild(
      doc.createTextNode(
        (matched.length === 1 ? ", which is " : ", which are ") +
          "in your saved Avoid Ingredients list."
      )
    );

    var actions = doc.createElement("div");
    actions.className = "pdp-allergen-actions";

    var altLink = doc.createElement("a");
    altLink.className = "pdp-allergen-alt-link";
    altLink.href = "/shop.html?exclude=" + encodeURIComponent(saved.join(",")).replace(/%2C/g, ",");
    altLink.appendChild(doc.createTextNode("Browse alternatives without these"));
    var arrowWrap = doc.createElement("span");
    arrowWrap.className = "pdp-allergen-arrow-wrap";
    arrowWrap.innerHTML = ARROW_SVG;
    altLink.appendChild(arrowWrap);

    var clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "pdp-allergen-clear-btn";
    clearBtn.textContent = "Clear saved preferences";
    clearBtn.addEventListener("click", () => {
      clear();
      syncPdpConflicts(doc);
    });

    actions.appendChild(altLink);
    actions.appendChild(clearBtn);
    body.appendChild(title);
    body.appendChild(copy);
    body.appendChild(actions);
    banner.appendChild(iconWrap);
    banner.appendChild(body);

    if (!existing) {
      if (anchor && anchor.parentNode === details) {
        if (anchor.classList.contains("pdp-price-row")) {
          anchor.insertAdjacentElement("afterend", banner);
        } else {
          details.insertBefore(banner, anchor);
        }
      } else {
        details.appendChild(banner);
      }
    }
    return matched;
  };

  var initPdp = (doc) => {
    var d = doc || (typeof document !== "undefined" ? document : null);
    if (!d) return () => {};
    if (typeof d._ylAllergenUnsub === "function") {
      d._ylAllergenUnsub();
    }
    syncPdpConflicts(d);
    var unsub = subscribe(() => syncPdpConflicts(d));
    d._ylAllergenUnsub = unsub;
    return unsub;
  };

  var api = {
    KEY,
    normalize,
    get,
    set,
    clear,
    labelFor,
    subscribe,
    applyToQuizStep,
    syncShopClearBtn,
    bindShop,
    syncPdpConflicts,
    initPdp
  };

  root.YL_ALLERGEN_PROFILE = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);

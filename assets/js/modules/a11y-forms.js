/* global module, require */
/**
 * @fileoverview Form validation and list-removal accessibility helpers for
 * `orders.html` (`assets/js/orders.js` and `assets/js/orders-claim-drawer.js`).
 *
 * Loaded with `defer` on `orders.html` before `orders.js` (exposing
 * `window.YL_A11yForms`) and `require()`d in Node unit tests with zero DOM
 * side effects on load.
 */
(function (root) {
  "use strict";

  function core() {
    if (root && root.YL_A11y) return root.YL_A11y;
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return require("./a11y-focus-live.js");
    }
    return null;
  }

  function normalizeElementList(target) {
    if (!target) return [];
    if (typeof target.getAttribute === "function" && typeof target.setAttribute === "function") {
      return [target];
    }
    if (Array.isArray(target)) return target;
    if (typeof target.length === "number" && typeof target !== "string") {
      return Array.from(target);
    }
    return [];
  }

  function resolveIdToken(errorId) {
    if (typeof errorId === "string") return errorId.trim();
    if (errorId && typeof errorId === "object" && typeof errorId.id === "string") {
      return errorId.id.trim();
    }
    return "";
  }

  function setFieldError(target, errorId, options) {
    var opts = options && typeof options === "object" ? options : {};
    var elements = normalizeElementList(target);
    var idToken = resolveIdToken(errorId);
    var updated = false;

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (!el || typeof el.setAttribute !== "function") continue;
      el.setAttribute("aria-invalid", "true");
      if (idToken) {
        var existing =
          typeof el.getAttribute === "function" ? el.getAttribute("aria-describedby") || "" : "";
        var tokens = existing
          .trim()
          .split(/\s+/)
          .filter(function (token) {
            return token && token !== idToken;
          });
        tokens.unshift(idToken);
        el.setAttribute("aria-describedby", tokens.join(" "));
      }
      updated = true;
    }

    if (opts.focus && elements.length) {
      var c = core();
      if (c && typeof c.focusFallback === "function") {
        c.focusFallback(elements, {
          root: opts.root,
          allowProgrammatic: !!opts.allowProgrammatic
        });
      }
    }
    return updated;
  }

  function clearFieldError(target, errorId) {
    var elements = normalizeElementList(target);
    var idToken = resolveIdToken(errorId);
    var updated = false;

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (!el || typeof el.removeAttribute !== "function") continue;
      el.removeAttribute("aria-invalid");
      if (idToken && typeof el.getAttribute === "function") {
        var existing = el.getAttribute("aria-describedby") || "";
        if (existing.trim()) {
          var remaining = existing
            .trim()
            .split(/\s+/)
            .filter(function (token) {
              return token && token !== idToken;
            });
          if (remaining.length) {
            if (typeof el.setAttribute === "function") {
              el.setAttribute("aria-describedby", remaining.join(" "));
            }
          } else {
            el.removeAttribute("aria-describedby");
          }
        }
      }
      updated = true;
    }

    return updated;
  }

  function handleListRemoval(options) {
    var opts = options && typeof options === "object" ? options : {};
    var listRoot =
      opts.listRoot || opts.root || (typeof document !== "undefined" ? document : null);
    var items = [];
    if (Array.isArray(opts.items)) {
      items = opts.items;
    } else if (
      opts.items &&
      typeof opts.items.length === "number" &&
      typeof opts.items !== "string"
    ) {
      items = Array.from(opts.items);
    } else if (opts.itemSelector && listRoot && typeof listRoot.querySelectorAll === "function") {
      items = Array.from(listRoot.querySelectorAll(opts.itemSelector));
    }

    var removedIndex = typeof opts.removedIndex === "number" ? opts.removedIndex : 0;
    var candidates = [];
    if (items.length > 0) {
      if (removedIndex >= 0 && removedIndex < items.length) {
        candidates.push(items[removedIndex]);
      }
      if (removedIndex - 1 >= 0 && removedIndex - 1 < items.length) {
        candidates.push(items[removedIndex - 1]);
      }
      var lastItem = items[items.length - 1];
      if (lastItem && candidates.indexOf(lastItem) === -1) {
        candidates.push(lastItem);
      }
      if (items[0] && candidates.indexOf(items[0]) === -1) {
        candidates.push(items[0]);
      }
    }

    if (opts.fallback) {
      if (Array.isArray(opts.fallback)) {
        candidates = candidates.concat(opts.fallback);
      } else {
        candidates.push(opts.fallback);
      }
    }

    var c = core();
    var focused =
      c && typeof c.focusFallback === "function"
        ? c.focusFallback(candidates, {
            root: opts.root || listRoot || (typeof document !== "undefined" ? document : null),
            allowProgrammatic: !!opts.allowProgrammatic
          })
        : false;

    var region = opts.liveRegion || null;
    if (!region && opts.liveRegionOptions && c && typeof c.ensureLiveRegion === "function") {
      region = c.ensureLiveRegion(opts.liveRegionOptions);
    }
    var announced = false;
    if (
      region &&
      opts.message != null &&
      String(opts.message).trim() !== "" &&
      c &&
      typeof c.updateLiveRegion === "function"
    ) {
      announced = c.updateLiveRegion(region, String(opts.message));
    }

    return {
      focused: focused,
      announced: announced,
      liveRegion: region
    };
  }

  var api = {
    setFieldError: setFieldError,
    clearFieldError: clearFieldError,
    handleListRemoval: handleListRemoval
  };

  if (root) {
    root.YL_A11yForms = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

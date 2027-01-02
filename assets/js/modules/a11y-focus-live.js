/* global module, require */
/**
 * @fileoverview Shared focus restoration and persistent live-region helper
 * for Y'allternative Living storefront scripts.
 *
 * Loaded with `defer` before `main.js` and `cart.js` (exposing `window.YL_A11y`)
 * and `require()`d in Node unit tests with zero DOM side effects on load.
 */
(function (root) {
  "use strict";

  function focusQuietly(el) {
    if (!el || typeof el.focus !== "function") return false;
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        return false;
      }
    }
    return true;
  }

  function isProgrammaticOnlyTag(el) {
    if (!el || typeof el.tagName !== "string") return false;
    if (typeof el.hasAttribute === "function" && el.hasAttribute("tabindex")) return false;
    if (typeof el.tabIndex === "number" && el.tabIndex >= 0) return false;
    if (el.isContentEditable) return false;
    if (typeof el.getAttribute === "function") {
      var ce = el.getAttribute("contenteditable");
      if (ce === "" || ce === "true" || ce === "plaintext-only") return false;
    }
    var tag = el.tagName.toUpperCase();
    if (
      tag === "BUTTON" ||
      tag === "SELECT" ||
      tag === "TEXTAREA" ||
      tag === "SUMMARY" ||
      tag === "IFRAME"
    ) {
      return false;
    }
    if (tag === "INPUT") return String(el.type || "").toLowerCase() === "hidden";
    if (tag === "A" || tag === "AREA") {
      return !(el.href || (typeof el.hasAttribute === "function" && el.hasAttribute("href")));
    }
    return true;
  }

  function isFocusable(el) {
    if (!el || typeof el.focus !== "function") return false;
    if (el.isConnected === false) return false;
    if (el.disabled || isElementInertOrHidden(el)) return false;
    if (isProgrammaticOnlyTag(el)) return false;
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        var style = window.getComputedStyle(el);
        if (style && (style.display === "none" || style.visibility === "hidden")) {
          return false;
        }
      } catch {
        /* ignore computed style errors in synthetic DOMs */
      }
    }
    return true;
  }

  function resolveCandidate(candidate, queryRoot) {
    if (!candidate) return null;
    if (typeof candidate === "string") {
      if (!queryRoot || typeof queryRoot.querySelector !== "function") return null;
      try {
        return queryRoot.querySelector(candidate);
      } catch {
        return null;
      }
    }
    if (typeof candidate === "object" && typeof candidate.focus === "function") {
      return candidate;
    }
    return null;
  }

  function focusFallback(candidates, options) {
    var opts = options && typeof options === "object" ? options : {};
    var queryRoot = opts.root || (typeof document !== "undefined" ? document : null);
    var allowProgrammatic = !!opts.allowProgrammatic;
    var list = Array.isArray(candidates) ? candidates : [candidates];

    for (var i = 0; i < list.length; i++) {
      var el = resolveCandidate(list[i], queryRoot);
      if (!el) continue;
      if (isFocusable(el)) {
        if (focusQuietly(el)) return true;
      } else if (
        allowProgrammatic &&
        el.isConnected !== false &&
        !isElementInertOrHidden(el) &&
        typeof el.setAttribute === "function" &&
        typeof el.focus === "function"
      ) {
        el.setAttribute("tabindex", "-1");
        if (focusQuietly(el)) return true;
      }
    }
    return false;
  }

  function restoreFocus(target, options) {
    var opts = options && typeof options === "object" ? options : {};
    var queryRoot = opts.root || (typeof document !== "undefined" ? document : null);
    var el = null;

    if (target && typeof target === "object" && typeof target.focus !== "function") {
      if (
        target.id &&
        typeof document !== "undefined" &&
        typeof document.getElementById === "function"
      ) {
        var byIdEl = document.getElementById(target.id);
        if (
          byIdEl &&
          (!opts.root || (typeof opts.root.contains === "function" && opts.root.contains(byIdEl)))
        ) {
          el = byIdEl;
        }
      }
      if (!el && target.selector) {
        el = resolveCandidate(target.selector, queryRoot);
      }
      if (!el && target.element && target.element.isConnected !== false) {
        el = target.element;
      }
      if (el && isFocusable(el)) {
        if (target.isTextInput && el !== target.element && typeof target.value === "string") {
          el.value = target.value;
        }
        var focused = focusQuietly(el);
        if (
          focused &&
          target.isTextInput &&
          target.selectionStart !== null &&
          typeof el.setSelectionRange === "function"
        ) {
          try {
            el.setSelectionRange(target.selectionStart, target.selectionEnd);
          } catch {
            /* ignore inputs that disallow selection ranges */
          }
        }
        if (focused) return true;
      }
    } else if (target) {
      el = resolveCandidate(target, queryRoot);
      if (el && isFocusable(el)) {
        if (focusQuietly(el)) return true;
      }
    }

    if (opts.fallback) {
      return focusFallback(opts.fallback, opts);
    }
    return false;
  }

  function isElementInertOrHidden(el) {
    if (!el) return true;
    if (el.isConnected === false) return true;
    if (el.hidden) return true;
    if (typeof el.hasAttribute === "function") {
      if (el.hasAttribute("inert") || el.hasAttribute("hidden")) return true;
    }
    if (typeof el.getAttribute === "function") {
      if (el.getAttribute("aria-hidden") === "true") return true;
    }
    if (typeof el.closest === "function") {
      if (el.closest("[hidden], [inert], [aria-hidden='true']")) return true;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        var style = window.getComputedStyle(el);
        if (style && (style.display === "none" || style.visibility === "hidden")) {
          return true;
        }
      } catch {
        /* ignore computed style errors in synthetic DOMs */
      }
    }
    return false;
  }

  function queryTopmostVisible(selector) {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
      return null;
    }
    var matches;
    try {
      matches = document.querySelectorAll(selector);
    } catch {
      return null;
    }
    if (!matches || !matches.length) return null;
    for (var i = matches.length - 1; i >= 0; i--) {
      if (!isElementInertOrHidden(matches[i])) return matches[i];
    }
    return null;
  }

  function resolveAnnouncementContainer(explicitContainer) {
    if (explicitContainer && explicitContainer.isConnected !== false) {
      return explicitContainer;
    }
    if (typeof document === "undefined") return null;
    var modalDialog = queryTopmostVisible("dialog:modal") || queryTopmostVisible("dialog[open]");
    if (modalDialog) return modalDialog;
    var ariaModal = queryTopmostVisible('[role="dialog"][aria-modal="true"]');
    if (ariaModal) return ariaModal;
    return document.body || null;
  }

  function findDirectAnnouncer(parent, key) {
    if (!parent || !key) return null;
    var kids = parent.children || parent.childNodes;
    if (!kids || typeof kids.length !== "number") return null;
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (
        child &&
        typeof child.getAttribute === "function" &&
        child.getAttribute("data-yl-live-announcer") === key
      ) {
        return child;
      }
    }
    return null;
  }

  function ensureLiveRegion(options) {
    if (typeof document === "undefined") return null;
    var opts = options && typeof options === "object" ? options : {};
    if (opts.id && typeof document.getElementById === "function") {
      var existing = document.getElementById(opts.id);
      if (existing) return existing;
    }
    var parent = opts.parent || opts.container || document.body;
    if (opts.announcerKey && parent) {
      var scoped = findDirectAnnouncer(parent, opts.announcerKey);
      if (scoped) return scoped;
    }
    var tag = opts.tagName || "span";
    var el = document.createElement(tag);
    if (opts.id) el.id = opts.id;
    if (opts.className) el.className = opts.className;
    if (opts.announcerKey) el.setAttribute("data-yl-live-announcer", opts.announcerKey);
    el.setAttribute("role", opts.role || "status");
    el.setAttribute("aria-live", opts.live || "polite");
    el.setAttribute("aria-atomic", opts.atomic === false ? "false" : "true");
    if (parent && typeof parent.appendChild === "function") {
      parent.appendChild(el);
    }
    return el;
  }

  function updateLiveRegion(regionEl, text) {
    if (!regionEl) return false;
    var next = text == null ? "" : String(text);
    if (regionEl.textContent !== next) {
      regionEl.textContent = next;
    }
    return true;
  }

  function scheduleRepeatWrite(fn) {
    if (typeof requestAnimationFrame === "function") {
      var rafId = requestAnimationFrame(fn);
      return function () {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      };
    }
    var timerId = setTimeout(fn, 16);
    return function () {
      clearTimeout(timerId);
    };
  }

  function announce(text, options) {
    if (typeof document === "undefined") return null;
    var opts = options && typeof options === "object" ? options : {};
    var container = resolveAnnouncementContainer(opts.container);
    if (!container) return null;
    var politeness = opts.live === "assertive" ? "assertive" : "polite";
    var region = ensureLiveRegion({
      parent: container,
      tagName: opts.tagName || "span",
      className: opts.className || "sr-only",
      role: opts.role || (politeness === "assertive" ? "alert" : "status"),
      live: politeness,
      atomic: opts.atomic !== false,
      announcerKey: politeness
    });
    if (!region) return null;

    var hadPending = typeof region.__ylCancelAnnounce === "function";
    if (hadPending) {
      region.__ylCancelAnnounce();
      region.__ylCancelAnnounce = null;
    }

    var next = text == null ? "" : String(text);
    if (!next) {
      return region;
    }

    var isRepeat = region.textContent === next || (hadPending && region.__ylLastAnnounced === next);
    region.__ylLastAnnounced = next;
    if (isRepeat) {
      region.textContent = "";
      region.__ylCancelAnnounce = scheduleRepeatWrite(function () {
        region.__ylCancelAnnounce = null;
        region.textContent = next;
      });
    } else {
      region.textContent = next;
    }
    return region;
  }

  function prefersReducedMotion() {
    try {
      return !!(
        typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
    } catch {
      return false;
    }
  }

  function scrollIntoViewRespectingMotion(el) {
    if (!el || typeof el.scrollIntoView !== "function") return;
    try {
      el.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    } catch {
      el.scrollIntoView();
    }
  }

  function modalMod() {
    if (root && root.YL_A11yModal) return root.YL_A11yModal;
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return require("./a11y-modal.js");
    }
    return null;
  }

  var api = {
    focusQuietly: focusQuietly,
    isFocusable: isFocusable,
    prefersReducedMotion: prefersReducedMotion,
    scrollIntoViewRespectingMotion: scrollIntoViewRespectingMotion,
    restoreFocus: restoreFocus,
    focusFallback: focusFallback,
    ensureLiveRegion: ensureLiveRegion,
    updateLiveRegion: updateLiveRegion,
    announce: announce
  };

  [
    "setSiblingsInert",
    "pickOpener",
    "restoreOpener",
    "hasOtherModalDialog",
    "handoffModalDialog",
    "flashInlineConfirm",
    "focusIsIn",
    "createResizeWatcher",
    "trapDialogTabFocus"
  ].forEach(function (name) {
    api[name] = function (...args) {
      var m = modalMod();
      if (m && typeof m[name] === "function") return m[name](...args);
      if (name === "createResizeWatcher") return function () {};
      if (name === "handoffModalDialog") return { blocked: false, opener: null, dialog: null };
      if (name === "focusIsIn") return true;
      if (name === "pickOpener") {
        return args[0] && typeof args[0].focus === "function" ? args[0] : null;
      }
      if (
        name === "hasOtherModalDialog" ||
        name === "restoreOpener" ||
        name === "flashInlineConfirm"
      ) {
        return false;
      }
    };
  });

  if (root) {
    root.YL_A11y = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

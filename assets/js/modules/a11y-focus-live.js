/* global module */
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

  function hasManagedInertAttr(el) {
    var attrs = el && el.attributes;
    if (!attrs) return false;
    for (var i = 0; i < attrs.length; i++) {
      var n = attrs[i] && attrs[i].name;
      if (n && /^data-.*-inert$/.test(n) && attrs[i].value === "1") return true;
    }
    return false;
  }

  function releaseManagedInert(el, attr) {
    if (!el || !el.getAttribute || el.getAttribute(attr) !== "1") return;
    el.removeAttribute(attr);
    if (!hasManagedInertAttr(el)) el.removeAttribute("inert");
  }

  function applyManagedInert(el, attr) {
    if (!el?.setAttribute) return;
    var tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "TEMPLATE") return;
    if (el.hasAttribute("inert") && !hasManagedInertAttr(el)) return;
    el.setAttribute("inert", "");
    el.setAttribute(attr, "1");
  }

  function collectInertAncestors(exempt) {
    var ancestors = [];
    exempt.forEach(function (el) {
      var chain = [];
      var cur = el && el.parentNode;
      while (cur && cur !== document.body) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      if (cur === document.body) {
        chain.forEach(function (anc) {
          if (exempt.indexOf(anc) === -1 && ancestors.indexOf(anc) === -1) {
            ancestors.push(anc);
          }
        });
      }
    });
    return ancestors;
  }

  function setSiblingsInert(on, exemptEls, markerAttr, opts) {
    if (typeof document === "undefined") return;
    var body = document.body;
    var kids = body?.children;
    if (!kids || typeof kids.length !== "number") return;
    var attr = markerAttr || "data-yl-inert";
    var exempt = Array.isArray(exemptEls) ? exemptEls.filter(Boolean) : [];
    var ancestorAware = !!(opts && opts.ancestorAware);

    if (!ancestorAware) {
      Array.from(kids).forEach(function (el) {
        if (!el?.setAttribute || exempt.indexOf(el) !== -1) return;
        if (on) applyManagedInert(el, attr);
        else releaseManagedInert(el, attr);
      });
      return;
    }

    var ancestors = collectInertAncestors(exempt);
    var containers = [body].concat(ancestors);

    if (!on) {
      if (typeof document.querySelectorAll === "function") {
        Array.from(document.querySelectorAll("[" + attr + '="1"]')).forEach(function (el) {
          releaseManagedInert(el, attr);
        });
      }
      containers.forEach(function (container) {
        var cKids = container && container.children;
        if (!cKids || typeof cKids.length !== "number") return;
        Array.from(cKids).forEach(function (el) {
          releaseManagedInert(el, attr);
        });
      });
      return;
    }

    containers.forEach(function (container) {
      var cKids = container && container.children;
      if (!cKids || typeof cKids.length !== "number") return;
      Array.from(cKids).forEach(function (el) {
        if (!el?.setAttribute) return;
        if (exempt.indexOf(el) !== -1 || ancestors.indexOf(el) !== -1) return;
        applyManagedInert(el, attr);
      });
    });
  }

  function pickOpener(opener, container) {
    if (opener && typeof opener.focus === "function") return opener;
    if (typeof document === "undefined") return null;
    var active = document.activeElement;
    if (
      active &&
      typeof active.focus === "function" &&
      active !== document.body &&
      !(container && typeof container.contains === "function" && container.contains(active))
    ) {
      return active;
    }
    return null;
  }

  function restoreOpener(opener) {
    if (!opener || typeof opener.focus !== "function") return false;
    if (typeof document !== "undefined" && document.contains && !document.contains(opener)) {
      return false;
    }
    return focusQuietly(opener);
  }

  function hasOtherModalDialog(container) {
    try {
      var dlg =
        typeof document !== "undefined" && typeof document.querySelector === "function"
          ? document.querySelector("dialog[open]")
          : null;
      return !!dlg && dlg !== container;
    } catch {
      return false;
    }
  }

  function handoffModalDialog(container, keepOpenAttr) {
    try {
      var attr = keepOpenAttr || "data-yl-keep-open-on-cart";
      var dlg =
        typeof document !== "undefined" && typeof document.querySelector === "function"
          ? document.querySelector("dialog[open]")
          : null;
      if (!dlg || dlg === container) return { blocked: false, opener: null, dialog: null };
      if (dlg.hasAttribute && dlg.hasAttribute(attr)) {
        return { blocked: true, opener: null, dialog: dlg };
      }
      var saved = dlg._ylOpener;
      var opener =
        saved &&
        typeof saved.focus === "function" &&
        saved !== document.body &&
        !(dlg.contains && dlg.contains(saved)) &&
        !(container && container.contains && container.contains(saved))
          ? saved
          : null;
      dlg._ylCartHandoff = true;
      try {
        if (typeof dlg.close === "function") dlg.close();
        else if (dlg.removeAttribute) dlg.removeAttribute("open");
      } catch {
        if (dlg.removeAttribute) dlg.removeAttribute("open");
      }
      if (
        dlg.open ||
        (dlg.hasAttribute && dlg.hasAttribute("open")) ||
        hasOtherModalDialog(container)
      ) {
        dlg._ylCartHandoff = false;
        return { blocked: true, opener: null, dialog: dlg };
      }
      return { blocked: false, opener: opener, dialog: dlg };
    } catch {
      return { blocked: false, opener: null, dialog: null };
    }
  }

  function flashInlineConfirm(btn, keepOpenAttr) {
    var attr = keepOpenAttr || "data-yl-keep-open-on-cart";
    var t = btn || (typeof document !== "undefined" ? document.activeElement : null);
    if (
      !t ||
      (t.tagName !== "BUTTON" && t.getAttribute?.("role") !== "button") ||
      t.classList?.contains("is-added") ||
      t.closest?.("[" + attr + "]")
    ) {
      return false;
    }
    var orig = t.textContent;
    t.classList?.add("is-added");
    t.textContent = "✓ Added";
    setTimeout(function () {
      t.classList?.remove("is-added");
      if (t.textContent === "✓ Added") t.textContent = orig;
    }, 1200);
    return true;
  }

  function focusIsIn(selector) {
    var active = typeof document !== "undefined" ? document.activeElement : null;
    if (!active || active === document.body) return true;
    return !!(active.closest && active.closest(selector));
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

  function createResizeWatcher(cb) {
    var obs = null;
    var tracked = [];
    return function (els) {
      if (typeof ResizeObserver !== "function") return;
      obs = obs || new ResizeObserver(cb);
      els.forEach(function (next, i) {
        if (tracked[i] === next) return;
        if (tracked[i]) obs.unobserve(tracked[i]);
        if (next) obs.observe(next);
        tracked[i] = next || null;
      });
    };
  }

  function isDialogTabStop(el) {
    if (!el || el.disabled || el.hasAttribute?.("disabled")) return false;
    if (el.hasAttribute?.("inert") || (typeof el.closest === "function" && el.closest("[inert]"))) {
      return false;
    }
    if (
      el.tagName === "INPUT" &&
      (el.type === "hidden" || el.getAttribute?.("type") === "hidden")
    ) {
      return false;
    }
    if (el.hidden || el.hasAttribute?.("hidden") || el.getAttribute?.("aria-hidden") === "true") {
      return false;
    }
    if (
      (typeof el.tabIndex === "number" && el.tabIndex < 0) ||
      el.getAttribute?.("tabindex") === "-1"
    ) {
      return false;
    }
    if (
      typeof el.closest === "function" &&
      el.closest("[hidden], [style*='display: none'], .is-hidden")
    ) {
      return false;
    }
    return true;
  }

  function trapDialogTabFocus(e, container, selector, opts) {
    if (!e || e.key !== "Tab" || !container || typeof container.querySelectorAll !== "function") {
      return;
    }
    var all = Array.from(container.querySelectorAll(selector));
    var containerFocusables = all.filter(isDialogTabStop);
    var radioWinners = Object.create(null);
    containerFocusables.forEach(function (el) {
      if (
        String(el.tagName || "").toUpperCase() !== "INPUT" ||
        (el.type !== "radio" && el.getAttribute?.("type") !== "radio")
      ) {
        return;
      }
      var name = el.name || el.getAttribute?.("name") || "";
      if (!name) return;
      if (!radioWinners[name] || (el.checked && !radioWinners[name].checked)) {
        radioWinners[name] = el;
      }
    });
    containerFocusables = containerFocusables.filter(function (el) {
      if (
        String(el.tagName || "").toUpperCase() !== "INPUT" ||
        (el.type !== "radio" && el.getAttribute?.("type") !== "radio")
      ) {
        return true;
      }
      var name = el.name || el.getAttribute?.("name") || "";
      if (!name) return true;
      return radioWinners[name] === el;
    });
    var extraRaw = opts && Array.isArray(opts.extraStops) ? opts.extraStops : [];
    var extraFocusables = extraRaw.filter(function (el) {
      return isDialogTabStop(el) && containerFocusables.indexOf(el) === -1;
    });
    var focusables = containerFocusables.concat(extraFocusables);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (focusables.length === 1) {
      e.preventDefault();
      first.focus();
      return;
    }
    var active = typeof document !== "undefined" ? document.activeElement : null;
    var idx = focusables.indexOf(active);
    if (e.shiftKey) {
      if (active === first || idx === -1) {
        e.preventDefault();
        last.focus();
      } else if (
        extraFocusables.length &&
        (containerFocusables.indexOf(active) === -1 ||
          containerFocusables.indexOf(focusables[idx - 1]) === -1)
      ) {
        e.preventDefault();
        focusables[idx - 1].focus();
      }
    } else if (active === last || idx === -1) {
      e.preventDefault();
      first.focus();
    } else if (
      extraFocusables.length &&
      (containerFocusables.indexOf(active) === -1 ||
        containerFocusables.indexOf(focusables[idx + 1]) === -1)
    ) {
      e.preventDefault();
      focusables[idx + 1].focus();
    }
  }

  var api = {
    focusQuietly: focusQuietly,
    isFocusable: isFocusable,
    setSiblingsInert: setSiblingsInert,
    pickOpener: pickOpener,
    restoreOpener: restoreOpener,
    hasOtherModalDialog: hasOtherModalDialog,
    handoffModalDialog: handoffModalDialog,
    flashInlineConfirm: flashInlineConfirm,
    focusIsIn: focusIsIn,
    prefersReducedMotion: prefersReducedMotion,
    scrollIntoViewRespectingMotion: scrollIntoViewRespectingMotion,
    createResizeWatcher: createResizeWatcher,
    trapDialogTabFocus: trapDialogTabFocus,
    restoreFocus: restoreFocus,
    focusFallback: focusFallback,
    ensureLiveRegion: ensureLiveRegion,
    updateLiveRegion: updateLiveRegion,
    announce: announce
  };

  if (root) {
    root.YL_A11y = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

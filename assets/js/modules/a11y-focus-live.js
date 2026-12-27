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

  function escapeSelectorValue(value) {
    var str = String(value == null ? "" : value);
    if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") {
      return CSS.escape(str);
    }
    return str.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~\s])/g, "\\$1");
  }

  function escapeAttrValue(value) {
    return String(value == null ? "" : value)
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + escapeSelectorValue(el.id);

    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (typeof el.getAttribute === "function") {
      var cartAction = el.getAttribute("data-cart-action");
      var cartKey = el.getAttribute("data-key");
      if (cartAction && cartKey) {
        return (
          '[data-cart-action="' +
          escapeAttrValue(cartAction) +
          '"][data-key="' +
          escapeAttrValue(cartKey) +
          '"]'
        );
      }
      var gcCode = el.getAttribute("data-gc-code");
      if (gcCode) {
        return '[data-gc-code="' + escapeAttrValue(gcCode) + '"]';
      }
      var compareRemove = el.getAttribute("data-compare-remove");
      if (compareRemove) {
        return '[data-compare-remove="' + escapeAttrValue(compareRemove) + '"]';
      }
      var name = el.getAttribute("name");
      if (name && tag) {
        return tag + '[name="' + escapeAttrValue(name) + '"]';
      }
    }

    if (typeof el.className === "string" && el.className.trim()) {
      var classes = el.className
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(function (c) {
          return "." + escapeSelectorValue(c);
        })
        .join("");
      if (classes) return (tag || "") + classes;
    }

    return tag;
  }

  function captureFocus(container) {
    if (typeof document === "undefined") return null;
    var active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      return null;
    }
    if (container && typeof container.contains === "function" && !container.contains(active)) {
      return null;
    }
    var tagName = active.tagName ? active.tagName.toLowerCase() : "";
    var type = typeof active.type === "string" ? active.type.toLowerCase() : "";
    var isTextInput =
      tagName === "textarea" ||
      (tagName === "input" && /^(text|email|search|tel|url|password)$/.test(type));

    var selectionStart = null;
    var selectionEnd = null;
    if (isTextInput) {
      try {
        selectionStart = typeof active.selectionStart === "number" ? active.selectionStart : null;
        selectionEnd = typeof active.selectionEnd === "number" ? active.selectionEnd : null;
      } catch {
        selectionStart = null;
        selectionEnd = null;
      }
    }

    return {
      element: active,
      id: active.id || "",
      selector: buildSelector(active),
      tagName: tagName,
      type: type,
      isTextInput: isTextInput,
      value: isTextInput ? active.value : undefined,
      selectionStart: selectionStart,
      selectionEnd: selectionEnd
    };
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
      focusFallback(elements, {
        root: opts.root,
        allowProgrammatic: !!opts.allowProgrammatic
      });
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

    var focused = focusFallback(candidates, {
      root: opts.root || listRoot || (typeof document !== "undefined" ? document : null),
      allowProgrammatic: !!opts.allowProgrammatic
    });

    var region = opts.liveRegion || null;
    if (!region && opts.liveRegionOptions) {
      region = ensureLiveRegion(opts.liveRegionOptions);
    }
    var announced = false;
    if (region && opts.message != null && String(opts.message).trim() !== "") {
      announced = updateLiveRegion(region, String(opts.message));
    }

    return {
      focused: focused,
      announced: announced,
      liveRegion: region
    };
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

  function trapTabFocus(e, container) {
    if (!e || e.key !== "Tab" || !container || typeof container.querySelectorAll !== "function") {
      return false;
    }
    var focusables = Array.from(
      container.querySelectorAll(
        'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )
    ).filter(isFocusable);
    if (!focusables.length) return false;
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus();
        return true;
      }
    } else if (document.activeElement === last) {
      e.preventDefault();
      first.focus();
      return true;
    }
    return false;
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

  function focusWithRetry(target, isOpen, attemptsLeft, schedule) {
    if (!isOpen() || !target || typeof target.focus !== "function") return;
    if (typeof document !== "undefined" && document.activeElement === target) return;
    focusQuietly(target);
    if (typeof document !== "undefined" && document.activeElement === target) return;
    var left = typeof attemptsLeft === "number" ? attemptsLeft : 2;
    if (left > 0 && typeof schedule === "function") {
      schedule(function () {
        focusWithRetry(target, isOpen, left - 1, schedule);
      });
    }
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

  function captureScroll(els) {
    return els.map(function (el) {
      return typeof el?.scrollTop === "number" ? el.scrollTop : 0;
    });
  }

  function restoreScroll(els, saved) {
    if (!saved) return;
    els.forEach(function (el, i) {
      if (el && saved[i]) el.scrollTop = saved[i];
    });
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

  function markScrollGutter(win, isLocked) {
    if (typeof document === "undefined") return;
    var html = !isLocked ? document.documentElement : null;
    if (!html || !html.setAttribute) return;
    var w = win || (typeof window !== "undefined" ? window : null);
    var innerW = w ? w.innerWidth : 0;
    var clientW = html.clientWidth;
    var gutter = innerW > 0 && clientW > 0 ? innerW - clientW : 0;
    var hasAttr =
      typeof html.hasAttribute === "function" ? html.hasAttribute("data-yl-scroll-gutter") : true;
    if (gutter > 0) {
      var val = gutter + "px";
      if (!hasAttr) html.setAttribute("data-yl-scroll-gutter", "");
      if (
        typeof html.style?.getPropertyValue !== "function" ||
        html.style.getPropertyValue("--yl-scroll-gutter") !== val
      ) {
        html.style?.setProperty?.("--yl-scroll-gutter", val);
      }
    } else if (hasAttr) {
      html.removeAttribute?.("data-yl-scroll-gutter");
      html.style?.removeProperty?.("--yl-scroll-gutter");
    }
  }

  function showPopoverOrAttr(el) {
    if (!el) return;
    try {
      if (el.showPopover) el.showPopover();
      else el.setAttribute("data-open", "true");
    } catch {
      el.setAttribute("data-open", "true");
    }
  }

  function hidePopoverOrAttr(el) {
    if (!el) return;
    try {
      if (el.hidePopover) el.hidePopover();
      else el.removeAttribute("data-open");
    } catch {
      el.removeAttribute("data-open");
    }
  }

  function bindPopoverDrawer(drawer, onOpen, onClose) {
    if (!drawer || typeof drawer.addEventListener !== "function") return;
    drawer.addEventListener("beforetoggle", function (e) {
      if (e && e.newState === "closed" && onClose) onClose();
    });
    drawer.addEventListener("toggle", function (e) {
      var next = e && e.newState;
      if (next === "open" && onOpen) onOpen();
      else if (next === "closed" && onClose) onClose();
    });
    drawer.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && onClose) onClose();
      else if (e.key === "Tab") trapTabFocus(e, drawer);
    });
  }

  function findActionControl(container, key, action) {
    var nodes = container?.querySelectorAll?.("[data-cart-action]") || [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n?.getAttribute?.("data-key") === key && n.getAttribute("data-cart-action") === action) {
        return n;
      }
    }
    return null;
  }

  function restoreActionFocus(container, key, action, orders) {
    var list = (orders && orders[action]) || ["remove", "inc", "dec"];
    for (var i = 0; i < list.length; i++) {
      var el = findActionControl(container, key, list[i]);
      if (isFocusable(el)) return focusQuietly(el);
    }
    return false;
  }

  function createDockHeightSync(maxShare) {
    var share = typeof maxShare === "number" ? maxShare : 0.6;
    var activeDrawer = null;
    var activeDock = null;
    var lastDrawer = null;
    var lastH = null;
    var lastTall = null;
    var watch = createResizeWatcher(function () {
      sync(activeDrawer, activeDock);
    });
    function sync(drawer, dock) {
      activeDrawer = drawer;
      activeDock = dock;
      if (!drawer?.style?.setProperty || !dock) return;
      watch([drawer, dock]);
      var h = dock.offsetHeight || 0;
      var drawerH = drawer.clientHeight || 0;
      var tall = h > 0 && drawerH > 0 && h > drawerH * share;
      if (drawer !== lastDrawer) {
        lastDrawer = drawer;
        lastH = null;
        lastTall = null;
      }
      if (h !== lastH) {
        if (h > 0) {
          drawer.style.setProperty("--yl-cart-dock-h", h + "px");
        } else if (
          lastH !== null ||
          typeof drawer.style.getPropertyValue !== "function" ||
          drawer.style.getPropertyValue("--yl-cart-dock-h")
        ) {
          drawer.style.removeProperty("--yl-cart-dock-h");
        }
        lastH = h;
      }
      if (tall !== lastTall) {
        if (
          tall ||
          lastTall !== null ||
          typeof drawer.hasAttribute !== "function" ||
          drawer.hasAttribute("data-yl-dock-tall")
        ) {
          drawer.toggleAttribute?.("data-yl-dock-tall", tall);
        }
        lastTall = tall;
      }
    }
    return sync;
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
    trapTabFocus: trapTabFocus,
    setSiblingsInert: setSiblingsInert,
    pickOpener: pickOpener,
    restoreOpener: restoreOpener,
    hasOtherModalDialog: hasOtherModalDialog,
    handoffModalDialog: handoffModalDialog,
    flashInlineConfirm: flashInlineConfirm,
    focusWithRetry: focusWithRetry,
    focusIsIn: focusIsIn,
    prefersReducedMotion: prefersReducedMotion,
    scrollIntoViewRespectingMotion: scrollIntoViewRespectingMotion,
    captureScroll: captureScroll,
    restoreScroll: restoreScroll,
    createResizeWatcher: createResizeWatcher,
    markScrollGutter: markScrollGutter,
    showPopoverOrAttr: showPopoverOrAttr,
    hidePopoverOrAttr: hidePopoverOrAttr,
    bindPopoverDrawer: bindPopoverDrawer,
    findActionControl: findActionControl,
    restoreActionFocus: restoreActionFocus,
    createDockHeightSync: createDockHeightSync,
    trapDialogTabFocus: trapDialogTabFocus,
    buildSelector: buildSelector,
    captureFocus: captureFocus,
    restoreFocus: restoreFocus,
    focusFallback: focusFallback,
    ensureLiveRegion: ensureLiveRegion,
    updateLiveRegion: updateLiveRegion,
    setFieldError: setFieldError,
    clearFieldError: clearFieldError,
    handleListRemoval: handleListRemoval,
    announce: announce
  };

  if (root) {
    root.YL_A11y = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(
  typeof window !== "undefined"
    ? window
    : typeof self !== "undefined"
      ? self
      : typeof globalThis !== "undefined"
        ? globalThis
        : this
);

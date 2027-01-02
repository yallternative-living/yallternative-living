/* global module, require */
/**
 * @fileoverview On-demand accessibility helpers for lazy-loaded modals,
 * drawers, and interactive overlays (sibling inerting, opener handoff,
 * ResizeObserver watcher, and dialog Tab-focus trapping).
 *
 * Loaded on demand via `loadModule("modules/a11y-modal", "YL_A11yModal")` or
 * `loadLazyModule("modules/a11y-modal", "YL_A11yModal")` alongside overlay
 * scripts (exposing `window.YL_A11yModal`) and `require()`d in Node unit tests
 * with zero DOM side effects on load.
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
    var c = core();
    if (c && typeof c.focusQuietly === "function") return c.focusQuietly(opener);
    try {
      opener.focus({ preventScroll: true });
    } catch {
      try {
        opener.focus();
      } catch {
        return false;
      }
    }
    return true;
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
    setSiblingsInert: setSiblingsInert,
    pickOpener: pickOpener,
    restoreOpener: restoreOpener,
    hasOtherModalDialog: hasOtherModalDialog,
    handoffModalDialog: handoffModalDialog,
    flashInlineConfirm: flashInlineConfirm,
    focusIsIn: focusIsIn,
    createResizeWatcher: createResizeWatcher,
    trapDialogTabFocus: trapDialogTabFocus
  };

  if (root) {
    root.YL_A11yModal = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

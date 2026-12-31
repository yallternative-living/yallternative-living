/* global module, require */
/**
 * @fileoverview On-demand accessibility helpers for modals, drawers, and mobile
 * navigation (`cart-drawer.js`, `wishlist-drawer.js`, `global-search.js`,
 * `restock-modal.js`, and mobile nav in `main.js`).
 *
 * Loaded on demand via `loadModule("modules/a11y-drawer", "YL_A11yDrawer")`
 * (exposing `window.YL_A11yDrawer` and attaching modal helpers onto
 * `window.YL_A11y`) and `require()`d in Node unit tests with zero DOM side
 * effects on load.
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

  function trapTabFocus(e, container) {
    if (!e || e.key !== "Tab" || !container || typeof container.querySelectorAll !== "function") {
      return false;
    }
    var c = core();
    var isFocusable = c && typeof c.isFocusable === "function" ? c.isFocusable : Boolean;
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

  function focusWithRetry(target, isOpen, attemptsLeft, schedule) {
    if (!isOpen() || !target || typeof target.focus !== "function") return;
    if (typeof document !== "undefined" && document.activeElement === target) return;
    var c = core();
    if (c && typeof c.focusQuietly === "function") {
      c.focusQuietly(target);
    } else {
      try {
        target.focus({ preventScroll: true });
      } catch {
        try {
          target.focus();
        } catch {
          /* ignore focus failures */
        }
      }
    }
    if (typeof document !== "undefined" && document.activeElement === target) return;
    var left = typeof attemptsLeft === "number" ? attemptsLeft : 2;
    if (left > 0 && typeof schedule === "function") {
      schedule(function () {
        focusWithRetry(target, isOpen, left - 1, schedule);
      });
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

  function findActionControl(container, key, action, memberId) {
    var nodes = container?.querySelectorAll?.("[data-cart-action]") || [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (
        n?.getAttribute?.("data-key") === key &&
        n.getAttribute("data-cart-action") === action &&
        (!memberId || n.getAttribute("data-member-id") === memberId)
      ) {
        return n;
      }
    }
    return null;
  }

  function restoreActionFocus(container, key, action, orders, memberId) {
    var list = (orders && orders[action]) || ["remove", "inc", "dec"];
    var c = core();
    for (var i = 0; i < list.length; i++) {
      var el = findActionControl(container, key, list[i], i === 0 ? memberId : "");
      if (c && typeof c.isFocusable === "function" && c.isFocusable(el)) {
        return typeof c.focusQuietly === "function" ? c.focusQuietly(el) : false;
      }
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
    var c = core();
    var watch =
      c && typeof c.createResizeWatcher === "function"
        ? c.createResizeWatcher(function () {
            sync(activeDrawer, activeDock);
          })
        : function () {};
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
    hasOtherModalDialog: hasOtherModalDialog,
    handoffModalDialog: handoffModalDialog,
    trapDialogTabFocus: trapDialogTabFocus,
    trapTabFocus: trapTabFocus,
    focusWithRetry: focusWithRetry,
    captureScroll: captureScroll,
    restoreScroll: restoreScroll,
    markScrollGutter: markScrollGutter,
    showPopoverOrAttr: showPopoverOrAttr,
    hidePopoverOrAttr: hidePopoverOrAttr,
    bindPopoverDrawer: bindPopoverDrawer,
    findActionControl: findActionControl,
    restoreActionFocus: restoreActionFocus,
    createDockHeightSync: createDockHeightSync,
    buildSelector: buildSelector,
    captureFocus: captureFocus
  };

  if (root) {
    root.YL_A11yDrawer = api;
    if (root.YL_A11y) {
      root.YL_A11y.setSiblingsInert = setSiblingsInert;
      root.YL_A11y.hasOtherModalDialog = hasOtherModalDialog;
      root.YL_A11y.handoffModalDialog = handoffModalDialog;
      root.YL_A11y.trapDialogTabFocus = trapDialogTabFocus;
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

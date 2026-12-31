/* global module, require */
/**
 * @fileoverview On-demand accessibility helpers for the lazy-loaded cart drawer
 * (`assets/js/cart-drawer.js`).
 *
 * Loaded on demand via `loadModule("modules/a11y-drawer", "YL_A11yDrawer")`
 * alongside `assets/js/cart-drawer.js` (exposing `window.YL_A11yDrawer`) and
 * `require()`d in Node unit tests with zero DOM side effects on load.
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

  var api = {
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
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);

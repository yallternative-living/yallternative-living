/**
 * @fileoverview Shared configurable mock DOM & Web Storage helpers for Node
 * storefront test suites.
 *
 * Replaces duplicated local `createMockElement` and `mockLocalStorage`
 * harnesses across `scripts/*.test.js` and `scripts/*.browser.test.js`.
 *
 * Default behavior covers core DOM primitives with zero external dependencies.
 * Suite-specific behaviors are opt-in via the `options` parameter so defaults
 * remain predictable and lightweight.
 */

"use strict";

/**
 * Create a Map-backed Web Storage mock (`localStorage` / `sessionStorage`).
 *
 * @returns {Storage}
 */
function createMockStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, val) {
      store.set(key, String(val));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key(index) {
      const keys = Array.from(store.keys());
      return index >= 0 && index < keys.length ? keys[index] : null;
    }
  };
}

/**
 * Create a configurable mock DOM element for Node-based storefront tests.
 *
 * @param {string} [tagName="div"]
 * @param {object} [options]
 * @param {boolean} [options.styleCustomProperties=false]
 *   Equip `style` with `setProperty`, `removeProperty`, and `getPropertyValue`
 *   backed by a Map while still allowing plain `el.style.prop = val` writes.
 * @param {boolean|object} [options.autoCreateQuerySelector=false]
 *   Enable cached auto-creation of child stubs on `querySelector(sel)`.
 *   - `true`: caches stubs in `_mockQs[sel]` (setting `.id` for `#...`) and
 *     returns `[this.querySelector(sel)]` from `querySelectorAll(sel)`.
 *   - Object `{ matchChildren, cacheKey, querySelectorAllFromQsa }`:
 *     checks `this._qs`, optionally scans direct `children` for `#id`/`.class`,
 *     then caches auto-created stubs in `this[cacheKey || "_mockQs"]`; when
 *     `querySelectorAllFromQsa` is true, `querySelectorAll(sel)` returns
 *     `this._qsa[sel] || []` instead of auto-creating.
 * @param {boolean|"elements"} [options.computedInnerHTML=false]
 *   When truthy, `innerHTML` getter serializes `children` when non-empty
 *   (`<a>` tags; plus `<span>`/`<div>` wrappers when `"elements"`).
 * @param {boolean} [options.dialogMethods=false]
 *   Add `showModal()` and `close()` methods that manage `open` and dispatch
 *   a `"close"` event.
 * @param {boolean} [options.reflectAttributes=false]
 *   Mirror `setAttribute` / `getAttribute` / `removeAttribute` / `hasAttribute`
 *   onto own element properties.
 * @param {object} [options.overrides]
 *   Custom methods, properties, or getters/setters merged onto the element via
 *   `Object.defineProperties` (preserving accessor descriptors).
 * @returns {object}
 */
function createMockElement(tagName = "div", options = {}) {
  const opts = options || {};
  const attrs = new Map();
  const children = [];
  const classSet = new Set();
  let _hidden = false;

  const styleObj = opts.styleCustomProperties
    ? (function () {
        const custom = new Map();
        return {
          setProperty: (name, val) => custom.set(name, String(val)),
          removeProperty: (name) => custom.delete(name),
          getPropertyValue: (name) => custom.get(name) || ""
        };
      })()
    : {};

  const el = {
    tagName: (tagName || "div").toUpperCase(),
    attributes: attrs,
    dataset: {},
    style: styleObj,
    parentNode: null,
    get id() {
      return attrs.get("id") || "";
    },
    set id(val) {
      attrs.set("id", String(val));
    },
    get href() {
      return attrs.get("href") || "";
    },
    set href(val) {
      attrs.set("href", String(val));
    },
    get hidden() {
      return _hidden || attrs.has("hidden");
    },
    set hidden(val) {
      _hidden = !!val;
      if (val) attrs.set("hidden", "");
      else attrs.delete("hidden");
    },
    setAttribute(name, val) {
      const str = String(val);
      attrs.set(name, str);
      if (name === "hidden") _hidden = true;
      if (opts.reflectAttributes) {
        this[name] = str;
      }
    },
    getAttribute(name) {
      if (attrs.has(name)) return attrs.get(name);
      if (opts.reflectAttributes && this[name] !== undefined) {
        return String(this[name]);
      }
      return null;
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (name === "hidden") _hidden = false;
      if (opts.reflectAttributes) {
        delete this[name];
      }
    },
    hasAttribute(name) {
      if (attrs.has(name)) return true;
      if (opts.reflectAttributes && this[name] !== undefined) return true;
      return false;
    },
    classList: {
      _list: classSet,
      add(...names) {
        names.forEach((n) => this._list.add(n));
      },
      remove(...names) {
        names.forEach((n) => this._list.delete(n));
      },
      contains(name) {
        return this._list.has(name);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (this._list.has(name)) {
            this._list.delete(name);
            return false;
          }
          this._list.add(name);
          return true;
        }
        if (force) {
          this._list.add(name);
          return true;
        }
        this._list.delete(name);
        return false;
      }
    },
    get className() {
      return Array.from(this.classList._list).join(" ");
    },
    set className(val) {
      this.classList._list.clear();
      String(val || "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((n) => this.classList._list.add(n));
    },
    _innerHTML: "",
    get innerHTML() {
      if (opts.computedInnerHTML && children.length > 0) {
        const wrapElements = opts.computedInnerHTML === "elements";
        return children
          .map((c) => {
            if (c.tagName === "A") {
              const href = c.getAttribute("href") || c.href || "";
              const cls = wrapElements && c.className ? ` class="${c.className}"` : "";
              return `<a href="${href}"${cls}>${c.textContent || c.innerHTML}</a>`;
            }
            if (wrapElements && (c.tagName === "SPAN" || c.tagName === "DIV")) {
              const cls = c.className ? ` class="${c.className}"` : "";
              const tag = c.tagName.toLowerCase();
              return `<${tag}${cls}>${c.textContent || c.innerHTML}</${tag}>`;
            }
            return c.innerHTML || c.textContent || "";
          })
          .join("");
      }
      return this._innerHTML;
    },
    set innerHTML(val) {
      this._innerHTML = val === undefined || val === null ? "" : String(val);
    },
    textContent: "",
    _listeners: {},
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      const list = this._listeners[type];
      if (list) this._listeners[type] = list.filter((f) => f !== fn);
    },
    dispatchEvent(evt) {
      const type = typeof evt === "string" ? evt : evt.type;
      const fns = (this._listeners[type] || []).slice();
      fns.forEach((fn) => fn(evt));
      if (this.parentNode && evt && typeof evt === "object" && evt.bubbles) {
        this.parentNode.dispatchEvent(evt);
      }
      return true;
    },
    get children() {
      return children;
    },
    get childNodes() {
      return children;
    },
    get firstChild() {
      return children[0] || null;
    },
    appendChild(child) {
      if (child && typeof child === "object") child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore(newNode, refNode) {
      if (newNode && typeof newNode === "object") newNode.parentNode = el;
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx === -1) children.unshift(newNode);
      else children.splice(idx, 0, newNode);
      return newNode;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
      if (child && typeof child === "object") child.parentNode = null;
      return child;
    },
    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === "function") {
        this.parentNode.removeChild(this);
      }
    },
    closest() {
      return null;
    },
    focus() {},
    querySelector() {
      return createMockElement("div", opts);
    },
    querySelectorAll() {
      return [];
    }
  };

  if (opts.autoCreateQuerySelector) {
    const qsOpts =
      typeof opts.autoCreateQuerySelector === "object" ? opts.autoCreateQuerySelector : {};
    const cacheKey = qsOpts.cacheKey || "_mockQs";
    const matchChildren = !!qsOpts.matchChildren;
    const querySelectorAllFromQsa = !!qsOpts.querySelectorAllFromQsa;

    el.querySelector = function (sel) {
      if (this._qs && Object.prototype.hasOwnProperty.call(this._qs, sel)) {
        return this._qs[sel];
      }
      if (matchChildren) {
        for (const c of children) {
          if (sel.startsWith("#") && c.id === sel.slice(1)) return c;
          if (sel.startsWith(".") && c.classList.contains(sel.slice(1))) return c;
        }
      }
      if (!this[cacheKey]) this[cacheKey] = {};
      if (!this[cacheKey][sel]) {
        const autoEl = createMockElement("div", opts);
        if (sel.startsWith("#")) autoEl.id = sel.slice(1);
        this[cacheKey][sel] = autoEl;
      }
      return this[cacheKey][sel];
    };

    if (querySelectorAllFromQsa) {
      el.querySelectorAll = function (sel) {
        if (this._qsa && this._qsa[sel]) return this._qsa[sel];
        return [];
      };
    } else {
      el.querySelectorAll = function (sel) {
        return [this.querySelector(sel)];
      };
    }
  }

  if (opts.dialogMethods) {
    el.showModal = function () {
      this.setAttribute("open", "");
      this.open = true;
    };
    el.close = function () {
      this.removeAttribute("open");
      this.open = false;
      this.dispatchEvent({ type: "close" });
    };
  }

  if (opts.overrides && typeof opts.overrides === "object") {
    Object.defineProperties(el, Object.getOwnPropertyDescriptors(opts.overrides));
  }

  return el;
}

module.exports = {
  createMockElement,
  createMockStorage
};

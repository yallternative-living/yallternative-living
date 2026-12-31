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
 * Create a lightweight mock DOM text node (`nodeType === 3`).
 *
 * @param {string} [text=""]
 * @returns {{ nodeType: number, textContent: string, parentNode: object|null, childNodes: Array }}
 */
function createMockTextNode(text) {
  return {
    nodeType: 3,
    textContent: String(text == null ? "" : text),
    parentNode: null,
    childNodes: []
  };
}

/**
 * Split a selector string on a separator character ("," or whitespace) while
 * ignoring separators inside attribute brackets `[...]`.
 *
 * @param {string} str
 * @param {boolean} onWhitespace
 * @returns {string[]}
 */
function splitSelectorOutsideBrackets(str, onWhitespace) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "[") depth++;
    else if (ch === "]" && depth > 0) depth--;
    const isSep = depth === 0 && (onWhitespace ? /\s/.test(ch) : ch === ",");
    if (isSep) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Match a mock DOM element against a CSS selector supporting comma lists,
 * descendant combinators, tags, `#id`, `.class`, `[attr]`, `[attr="val"]`,
 * `[attr^="val"]`, and `:checked`.
 *
 * @param {object} node
 * @param {string} selector
 * @returns {boolean}
 */
function matchesTreeSelector(node, selector) {
  if (!node || node.nodeType !== 1) return false;
  const sel = String(selector || "").trim();
  if (!sel) return false;

  const commaParts = splitSelectorOutsideBrackets(sel, false);
  if (commaParts.length > 1) {
    return commaParts.some((part) => matchesTreeSelector(node, part));
  }

  const descParts = splitSelectorOutsideBrackets(sel, true);
  if (descParts.length > 1) {
    const last = descParts[descParts.length - 1];
    if (!matchesTreeSelector(node, last)) return false;
    let cur = node.parentNode;
    for (let i = descParts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur) {
        if (matchesTreeSelector(cur, descParts[i])) {
          matched = true;
          cur = cur.parentNode;
          break;
        }
        cur = cur.parentNode;
      }
      if (!matched) return false;
    }
    return true;
  }

  let rest = sel;
  let checkedPseudo = false;
  if (rest.endsWith(":checked")) {
    checkedPseudo = true;
    rest = rest.slice(0, -":checked".length);
  }

  const attrMatches = [];
  rest = rest.replace(/\[([^\]=^]+)(?:(\^?=)(?:"([^"]*)"|'([^']*)'))?\]/g, (_, k, op, v1, v2) => {
    attrMatches.push([k, op || "", v1 !== undefined ? v1 : v2]);
    return "";
  });

  const tagMatch = /^([a-zA-Z0-9-]+)/.exec(rest);
  if (tagMatch) {
    if (String(node.tagName || "").toUpperCase() !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rest);
  if (idMatch && node.id !== idMatch[1]) return false;

  const classMatches = rest.match(/\.([a-zA-Z0-9_-]+)/g) || [];
  for (const cls of classMatches) {
    const name = cls.slice(1);
    if (node.classList && typeof node.classList.contains === "function") {
      if (!node.classList.contains(name)) return false;
    } else {
      const classes = String(node.className || "")
        .split(/\s+/)
        .filter(Boolean);
      if (!classes.includes(name)) return false;
    }
  }

  for (const [attr, op, expectedVal] of attrMatches) {
    let actualVal;
    if (
      (attr === "type" || attr === "name" || attr === "value") &&
      node[attr] !== undefined &&
      node[attr] !== ""
    ) {
      actualVal = node[attr];
    } else {
      actualVal = typeof node.getAttribute === "function" ? node.getAttribute(attr) : null;
    }
    if (expectedVal === undefined) {
      if (actualVal === null || actualVal === undefined) return false;
    } else if (op === "^=") {
      if (!String(actualVal || "").startsWith(expectedVal)) return false;
    } else if (String(actualVal) !== expectedVal) {
      return false;
    }
  }

  if (checkedPseudo && !node.checked) return false;
  return true;
}

/**
 * Recursively collect descendant element nodes matching `selector` in
 * depth-first pre-order.
 *
 * @param {object} root
 * @param {string} selector
 * @param {Array} [out=[]]
 * @returns {Array}
 */
function collectTreeMatches(root, selector, out = []) {
  const list = root.childNodes || root.children || [];
  for (const child of list) {
    if (child && child.nodeType === 1) {
      if (matchesTreeSelector(child, selector)) out.push(child);
      collectTreeMatches(child, selector, out);
    }
  }
  return out;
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
 * @param {boolean} [options.textNodes=false]
 *   Track `childNodes` separately from `children` (`nodeType === 1`), back
 *   `textContent` with child text nodes, detach moved nodes from their prior
 *   `parentNode` on `appendChild` / `insertBefore`, and append on
 *   `insertBefore(node, null)`.
 * @param {boolean} [options.treeSelectors=false]
 *   Enable recursive DOM tree selector matching for `matches`, `querySelector`,
 *   `querySelectorAll`, and `closest` across `#id`, `.class`, `[attr]`,
 *   `[attr="val"]`, `[attr^="val"]`, `:checked`, tag, comma, and descendant
 *   selectors.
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
    nodeType: 1,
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
      if (name === "class") this.className = str;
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
      if (name === "class") this.className = "";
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
      if (this._qs && Object.hasOwn(this._qs, sel)) {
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

  if (opts.textNodes) {
    Object.defineProperties(el, {
      children: {
        configurable: true,
        enumerable: true,
        get() {
          return children.filter((n) => n && n.nodeType === 1);
        }
      },
      textContent: {
        configurable: true,
        enumerable: true,
        get() {
          return children.map((n) => (n && n.textContent ? n.textContent : "")).join("");
        },
        set(val) {
          children.length = 0;
          const s = String(val == null ? "" : val);
          if (s) {
            const textNode = createMockTextNode(s);
            textNode.parentNode = el;
            children.push(textNode);
          }
        }
      }
    });

    el.appendChild = function (child) {
      if (child && typeof child === "object") {
        if (child.parentNode && typeof child.parentNode.removeChild === "function") {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
      }
      children.push(child);
      return child;
    };

    el.insertBefore = function (newNode, refNode) {
      if (newNode && typeof newNode === "object") {
        if (newNode.parentNode && typeof newNode.parentNode.removeChild === "function") {
          newNode.parentNode.removeChild(newNode);
        }
        newNode.parentNode = el;
      }
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx === -1) children.push(newNode);
      else children.splice(idx, 0, newNode);
      return newNode;
    };
  }

  if (opts.treeSelectors) {
    el.matches = function (sel) {
      return matchesTreeSelector(this, sel);
    };
    el.querySelector = function (sel) {
      return collectTreeMatches(this, sel)[0] || null;
    };
    el.querySelectorAll = function (sel) {
      return collectTreeMatches(this, sel);
    };
    el.closest = function (sel) {
      let cur = this;
      while (cur) {
        const hit =
          typeof cur.matches === "function" ? cur.matches(sel) : matchesTreeSelector(cur, sel);
        if (hit) return cur;
        cur = cur.parentNode;
      }
      return null;
    };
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

const DEFAULT_ORIGIN = "https://yallternativeliving.com";
const DEFAULT_HOSTNAME = "yallternativeliving.com";
const MANAGED_GLOBALS = ["window", "document", "localStorage", "navigator"];

/**
 * Build fresh mock browser globals (`window`, `document`, `localStorage`,
 * `navigator`), install them onto `global`, and return mutable references
 * alongside a `restore()` cleanup function.
 *
 * @param {object} [options]
 * @param {string} [options.pathname="/"] - Initial `window.location.pathname`.
 * @param {object} [options.location] - Overrides merged onto `window.location`.
 * @param {object} [options.navigator] - Overrides merged onto `global.navigator`.
 * @param {object} [options.localStorage] - Custom `localStorage` mock (defaults to `createMockStorage()`).
 * @param {object} [options.document] - Overrides merged onto `mockDocument`.
 * @param {object} [options.window] - Overrides merged onto `mockWindow`.
 * @returns {{ window: object, document: object, localStorage: object, navigator: object, restore: Function }}
 */
function installMockDomGlobals(options) {
  const opts = options && typeof options === "object" ? options : {};
  const locationOverrides = opts.location && typeof opts.location === "object" ? opts.location : {};
  const origin = locationOverrides.origin !== undefined ? locationOverrides.origin : DEFAULT_ORIGIN;
  const hostname =
    locationOverrides.hostname !== undefined ? locationOverrides.hostname : DEFAULT_HOSTNAME;
  const pathname =
    opts.pathname !== undefined
      ? opts.pathname
      : locationOverrides.pathname !== undefined
        ? locationOverrides.pathname
        : "/";
  const defaultHref = pathname === "/" ? origin : `${origin}${pathname}`;

  const mockLocation = Object.assign(
    {
      href: defaultHref,
      hash: "",
      search: "",
      pathname,
      hostname,
      origin
    },
    locationOverrides
  );

  const mockLocalStorage = opts.localStorage || createMockStorage();

  const mockDocument = Object.assign(
    {
      documentElement: createMockElement("html"),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(tag),
      body: createMockElement("body"),
      addEventListener: () => {}
    },
    opts.document
  );

  const mockWindow = Object.assign(
    {
      document: mockDocument,
      localStorage: mockLocalStorage,
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {}
      }),
      location: mockLocation,
      addEventListener: () => {}
    },
    opts.window
  );

  const mockNavigator = Object.assign({ userAgent: "node" }, opts.navigator);

  const installedValues = {
    window: mockWindow,
    document: mockDocument,
    localStorage: mockWindow.localStorage,
    navigator: mockNavigator
  };

  const previousDescriptors = {};
  for (const key of MANAGED_GLOBALS) {
    previousDescriptors[key] = Object.getOwnPropertyDescriptor(global, key);
    Object.defineProperty(global, key, {
      value: installedValues[key],
      writable: true,
      configurable: true,
      enumerable: true
    });
  }

  let restored = false;
  function restore() {
    if (restored) return;
    restored = true;
    for (const key of MANAGED_GLOBALS) {
      const desc = previousDescriptors[key];
      if (desc !== undefined) {
        Object.defineProperty(global, key, desc);
      } else {
        delete global[key];
      }
    }
  }

  return {
    window: mockWindow,
    document: mockDocument,
    localStorage: mockWindow.localStorage,
    navigator: mockNavigator,
    restore
  };
}

module.exports = {
  createMockElement,
  createMockStorage,
  createMockTextNode,
  installMockDomGlobals
};

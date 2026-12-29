/**
 * @fileoverview Shared same-origin session recovery helper for /admin/.
 *
 * Centralizes reading and clearing Sveltia CMS's GitHub session token in
 * localStorage["sveltia-cms.user"], reloading cleanly to /admin/, and
 * broadcasting same-tab 401 expiration events between Publish Now
 * (admin/cms-labels.js) and Orders & Fulfillment (admin/fulfillment.js).
 *
 * Loaded with `defer` before cms-labels.js and fulfillment.js in
 * admin/index.html (CSP script-src 'self').
 */
(function () {
  "use strict";

  var USER_STORAGE_KEY = "sveltia-cms.user";
  var SESSION_EXPIRED_EVENT = "yl:admin-session-expired";
  var ADMIN_SIGN_IN_PATH = "/admin/";

  function resolveStorage(storage) {
    if (storage) return storage;
    try {
      return typeof window !== "undefined" ? window.localStorage : null;
    } catch (e) {
      return null;
    }
  }

  function resolveWindow(win) {
    if (win) return win;
    return typeof window !== "undefined" ? window : null;
  }

  /**
   * Reads the GitHub token stored by Sveltia CMS under localStorage["sveltia-cms.user"].
   * Returns null whenever storage is unavailable, empty, invalid JSON, or missing a string token.
   */
  function readSveltiaToken(storage) {
    var store = resolveStorage(storage);
    if (!store || typeof store.getItem !== "function") return null;
    var raw;
    try {
      raw = store.getItem(USER_STORAGE_KEY);
    } catch (e) {
      return null;
    }
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed.token === "string" && parsed.token.trim()
        ? parsed.token.trim()
        : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Safely removes localStorage["sveltia-cms.user"] so Sveltia CMS boots to its
   * GitHub sign-in screen instead of reusing an expired or unauthorized token.
   */
  function clearStaleSveltiaSession(storage) {
    var store = resolveStorage(storage);
    if (!store || typeof store.removeItem !== "function") return false;
    try {
      store.removeItem(USER_STORAGE_KEY);
      return true;
    } catch (e) {
      /* Storage unavailable (e.g. privacy-restricted browser) */
      return false;
    }
  }

  /**
   * Reloads cleanly to /admin/ so Sveltia CMS initializes from a fresh sign-in state.
   */
  function reloadToAdminSignIn(win) {
    var target = resolveWindow(win);
    if (!target || !target.location) return false;
    if (typeof target.location.assign === "function") {
      target.location.assign(ADMIN_SIGN_IN_PATH);
      return true;
    }
    if (typeof target.location.reload === "function") {
      target.location.reload();
      return true;
    }
    target.location.href = ADMIN_SIGN_IN_PATH;
    return true;
  }

  /**
   * Runs any pre-reload cleanup (e.g. aborting fetches and wiping rendered PII),
   * clears localStorage["sveltia-cms.user"], and navigates to /admin/.
   */
  function resetSessionAndReload(options) {
    var opts = options || {};
    if (typeof opts.beforeReload === "function") {
      try {
        opts.beforeReload();
      } catch (e) {
        /* Never let a cleanup error block clearing the stale token and reloading */
      }
    }
    var cleared = clearStaleSveltiaSession(opts.storage);
    var reloaded = reloadToAdminSignIn(opts.window);
    return { cleared: cleared, reloaded: reloaded };
  }

  /**
   * Broadcasts a same-tab 401 expired-session event so Publish Now and Orders &
   * Fulfillment update their UI state immediately without waiting for polling.
   */
  function notifySessionExpired(detail, target) {
    var win = resolveWindow(target);
    if (!win || typeof win.dispatchEvent !== "function") return false;
    var payload = {
      source: detail && detail.source ? String(detail.source) : "",
      status: detail && Number(detail.status) ? Number(detail.status) : 401,
      token: detail && typeof detail.token === "string" ? detail.token : ""
    };
    var eventObj;
    if (typeof CustomEvent === "function") {
      eventObj = new CustomEvent(SESSION_EXPIRED_EVENT, { detail: payload });
    } else if (win.CustomEvent && typeof win.CustomEvent === "function") {
      eventObj = new win.CustomEvent(SESSION_EXPIRED_EVENT, { detail: payload });
    } else {
      eventObj = { type: SESSION_EXPIRED_EVENT, detail: payload };
    }
    try {
      win.dispatchEvent(eventObj);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Subscribes to same-tab expired-session events. Returns an unsubscribe function.
   * When ignoreSource is provided, events whose detail.source matches it are skipped.
   */
  function onSessionExpired(handler, target, ignoreSource) {
    if (typeof handler !== "function") return function () {};
    var win = resolveWindow(target);
    if (!win || typeof win.addEventListener !== "function") return function () {};
    var listener = ignoreSource
      ? function (ev) {
          var detail = ev && ev.detail ? ev.detail : {};
          if (detail.source === ignoreSource) return;
          handler(ev);
        }
      : handler;
    win.addEventListener(SESSION_EXPIRED_EVENT, listener);
    return function () {
      if (typeof win.removeEventListener === "function") {
        win.removeEventListener(SESSION_EXPIRED_EVENT, listener);
      }
    };
  }

  var api = {
    USER_STORAGE_KEY: USER_STORAGE_KEY,
    SESSION_EXPIRED_EVENT: SESSION_EXPIRED_EVENT,
    ADMIN_SIGN_IN_PATH: ADMIN_SIGN_IN_PATH,
    readSveltiaToken: readSveltiaToken,
    clearStaleSveltiaSession: clearStaleSveltiaSession,
    reloadToAdminSignIn: reloadToAdminSignIn,
    resetSessionAndReload: resetSessionAndReload,
    notifySessionExpired: notifySessionExpired,
    onSessionExpired: onSessionExpired
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (typeof window !== "undefined") {
    window.YL_ADMIN_SESSION = api;
  }
})();

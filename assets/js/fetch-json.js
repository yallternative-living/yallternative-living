/* global module */
/**
 * @fileoverview Shared fetch helper with an AbortController timeout and strict,
 * non-throwing JSON response parsing for storefront forms and lookup tools.
 *
 * Loaded with `defer` before gift-card.js, main.js, cart.js, and orders.js on
 * storefront pages; in Node unit tests callers require() it directly.
 */
(function (root) {
  "use strict";

  var DEFAULT_TIMEOUT_MS = 15000;

  /**
   * Safely parses a Fetch Response body as JSON without throwing.
   *
   * Reports whether the body was actually valid JSON (`isJson: true`) so
   * callers can reject HTTP 200 HTML proxy/captive-portal responses instead of
   * treating them as confirmed submissions.
   *
   * @param {?Response} res Fetch response object.
   * @return {!Promise<{isJson: boolean, data: *}>}
   */
  function readJsonSafely(res) {
    if (!res) return Promise.resolve({ isJson: false, data: null });
    if (typeof res.json === "function") {
      var parsed;
      try {
        parsed = res.json();
      } catch {
        return Promise.resolve({ isJson: false, data: null });
      }
      return Promise.resolve(parsed).then(
        function (data) {
          return { isJson: true, data: data };
        },
        function () {
          return { isJson: false, data: null };
        }
      );
    }
    if (typeof res.text === "function") {
      var textPromise;
      try {
        textPromise = res.text();
      } catch {
        return Promise.resolve({ isJson: false, data: null });
      }
      return Promise.resolve(textPromise).then(
        function (raw) {
          if (typeof raw !== "string" || !raw.trim()) {
            return { isJson: false, data: null };
          }
          try {
            return { isJson: true, data: JSON.parse(raw) };
          } catch {
            return { isJson: false, data: null };
          }
        },
        function () {
          return { isJson: false, data: null };
        }
      );
    }
    return Promise.resolve({ isJson: false, data: null });
  }

  /**
   * Resolves a fetch implementation dynamically so test stubs override globals cleanly.
   *
   * @param {?Object} opts Optional call options that may carry a custom `fetch`.
   * @return {?Function}
   */
  function resolveFetch(opts) {
    if (opts && typeof opts.fetch === "function") return opts.fetch;
    if (root && typeof root.fetch === "function") return root.fetch.bind(root);
    if (typeof fetch === "function") return fetch;
    return null;
  }

  /**
   * Resolves AbortController dynamically at call time.
   *
   * @return {?Function}
   */
  function resolveAbortController() {
    if (root && typeof root.AbortController === "function") return root.AbortController;
    if (typeof AbortController === "function") return AbortController;
    return null;
  }

  /**
   * Performs a fetch request with an AbortController timeout (default 15,000 ms),
   * clears the timer in all branches, parses JSON safely, and reports whether
   * the response body was valid JSON.
   *
   * @param {string} url Request URL.
   * @param {?Object=} options Standard fetch init plus optional `timeoutMs` / `fetch`.
   * @param {number=} timeoutMs Optional timeout override in milliseconds.
   * @return {!Promise<{res: Response, ok: boolean, status: number, data: *, isJson: boolean}>}
   */
  function fetchWithTimeoutJson(url, options, timeoutMs) {
    var srcOpts = options && typeof options === "object" ? options : {};
    var fetchFn = resolveFetch(srcOpts);
    if (!fetchFn) {
      return Promise.reject(new Error("fetch unavailable"));
    }

    var ms =
      typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : typeof srcOpts.timeoutMs === "number" &&
            isFinite(srcOpts.timeoutMs) &&
            srcOpts.timeoutMs > 0
          ? srcOpts.timeoutMs
          : DEFAULT_TIMEOUT_MS;

    var init = {};
    var keys = Object.keys(srcOpts);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k !== "timeoutMs" && k !== "fetch") {
        init[k] = srcOpts[k];
      }
    }

    var AbortCtrl = resolveAbortController();
    var controller = AbortCtrl ? new AbortCtrl() : null;
    var externalSignal = init.signal;
    var onExternalAbort = null;

    if (controller) {
      init.signal = controller.signal;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else if (typeof externalSignal.addEventListener === "function") {
          onExternalAbort = function () {
            controller.abort();
          };
          externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }
    }

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = null;

      function cleanup() {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (
          externalSignal &&
          onExternalAbort &&
          typeof externalSignal.removeEventListener === "function"
        ) {
          externalSignal.removeEventListener("abort", onExternalAbort);
          onExternalAbort = null;
        }
      }

      function finishResolve(val) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      }

      function finishReject(err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }

      timer = setTimeout(function () {
        if (controller) {
          try {
            controller.abort();
          } catch {
            // ignore abort errors from custom controllers
          }
        }
        var timeoutErr = new Error("Request timed out after " + ms + "ms");
        timeoutErr.name = "AbortError";
        timeoutErr.isTimeout = true;
        finishReject(timeoutErr);
      }, ms);

      var req;
      try {
        req = fetchFn(url, init);
      } catch (syncErr) {
        finishReject(syncErr);
        return;
      }

      Promise.resolve(req).then(
        function (res) {
          return readJsonSafely(res).then(function (parsed) {
            finishResolve({
              res: res,
              ok: !!(res && res.ok),
              status: res && typeof res.status === "number" ? res.status : 0,
              data: parsed.data,
              isJson: parsed.isJson
            });
          });
        },
        function (err) {
          finishReject(err);
        }
      );
    });
  }

  root.YL_FETCH_JSON = {
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
    fetchWithTimeoutJson: fetchWithTimeoutJson,
    readJsonSafely: readJsonSafely
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_FETCH_JSON;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);

/* eslint-env browser, es6 */
/**
 * @fileoverview Integrated Orders & Fulfillment workspace inside /admin/
 * (admin/index.html), plus compatibility redirect for the legacy
 * /admin/fulfillment.html bookmark.
 *
 * Lists unfulfilled orders waiting to ship and pushes a tracking link +
 * fulfillment status to Stripe through the Worker (workers/routes/fulfillment.js).
 *
 * This lives in its own file, not an inline <script>, because the /admin/*
 * Content-Security-Policy (_headers, netlify.toml) allows `script-src 'self'`
 * with no hash or 'unsafe-inline': an inline script is blocked outright in
 * production, and so is any inline on-click attribute. Every handler here is
 * attached with addEventListener for the same reason.
 *
 * AUTH IS THE CMS SIGN-IN -- THERE IS NO DASHBOARD PASSWORD ANY MORE. The
 * shared password was deleted outright on 2026-09-16 (no fallback: a fallback
 * password would keep exactly the weakness being removed). Instead this
 * workspace reuses the GitHub token Sveltia CMS already stored when the owner
 * signed in at /admin/, and the Worker verifies that token with GitHub and
 * requires push access to the shop repository before it answers. See
 * readGitHubToken() for where the token comes from. Nothing in this file ever
 * WRITES to storage; that one read is the only storage access here.
 *
 * Every request goes to same-origin /api/* only, so the /admin/* CSP needs no
 * connect-src change.
 *
 * Everything the Worker returns is rendered through escapeHtml() before it
 * is put into innerHTML -- order emails, product names and variants are all
 * customer-typed strings.
 */
(function () {
  "use strict";

  // Legacy /admin/fulfillment.html bookmark shim: bounce straight into the
  // unified /admin/ dashboard with Orders & Fulfillment already open.
  if (document.body && document.body.getAttribute("data-fulfillment-redirect") === "true") {
    window.location.replace("/admin/?panel=fulfillment");
    return;
  }

  var container = document.getElementById("app");
  if (!container) return;

  var workspace = document.getElementById("fulfillment-workspace");
  var toggleBtn = document.getElementById("fulfillment-toggle");
  var badgeEl = document.getElementById("fulfillment-badge");
  var summaryEl = document.getElementById("fulfillment-workspace-summary");
  var refreshBtn = document.getElementById("fulfillment-refresh");
  var closeBtn = document.getElementById("fulfillment-close");
  var liveEl = document.getElementById("fulfillment-status-live");
  var filterBar = document.getElementById("fulfillment-filter-bar");
  var filterInput = document.getElementById("fulfillment-filter");
  var filterCountEl = document.getElementById("fulfillment-filter-count");

  /** Where Sveltia CMS keeps the signed-in user. See readGitHubToken(). */
  var USER_STORAGE_KEY = "sveltia-cms.user";

  var SIGN_IN_LINK =
    '<a href="/admin/" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-close>Go to CMS Sign-In</a>';

  var LOADING_STATE = '<div class="empty-state">Loading unfulfilled orders...</div>';

  var EMPTY_STATE =
    '<div class="empty-state"><h3>All caught up!</h3>' +
    "<p>There are no orders waiting to be fulfilled.</p></div>";

  // Plain-English copy: a shop owner reads this page, not a developer. The
  // Worker's own {error} text is developer-facing, so these replace it for the
  // statuses we understand (401 / 403 / 429).
  var SIGNED_OUT_HEADING = "Sign in to view orders";
  var SIGNED_OUT_TEXT =
    "Orders & Fulfillment uses the same GitHub sign-in as the CMS. " +
    "Sign in at /admin/, then open this panel or click Check again.";

  var EXPIRED_HEADING = "Your sign-in has expired";
  var EXPIRED_TEXT =
    "Your GitHub sign-in has expired or you have been signed out. " +
    "Sign in to the CMS again, then come back to this panel.";

  var NO_ACCESS_HEADING = "This account cannot manage orders";
  var NO_ACCESS_TEXT =
    "This GitHub account does not have permission to manage this shop's orders. " +
    "Sign in with the GitHub account that owns the shop, then try again.";

  var BUSY_TEXT = "That was a lot of requests at once. Wait about a minute, then try again.";

  var GENERIC_TEXT = "Something went wrong. Please try again.";

  var TRACKING_HINT_ERROR =
    "Paste the full tracking link starting with https:// (not just a bare tracking number), or leave it blank.";

  var STATUS_LABELS = {
    shipped: "Mark Shipped",
    delivered: "Mark Delivered",
    fulfilled: "Mark Fulfilled"
  };

  var FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  var isOpen = false;
  var pendingCount = null;
  var lastObservedToken = null;
  var isLoading = false;
  var lastLoadedAt = null;
  // Monotonic generation counter + AbortController so stale in-flight fetches
  // or pending card-removal timers can never overwrite a newer Refresh or
  // re-paint customer PII after sign-out.
  var fetchSeq = 0;
  var activeController = null;
  var previousFocusEl = null;
  var inertNodes = [];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  /**
   * Formats an order timestamp from D1. `orders.created` is stored in epoch
   * milliseconds (e.g. 1764200000000), while legacy or stubbed rows may carry
   * epoch seconds (e.g. 1764200000). Normalize both safely instead of blindly
   * multiplying milliseconds by 1000 into year 57,876.
   */
  function formatOrderDate(raw) {
    var n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "";
    var ms = n > 1e12 ? n : n * 1000;
    var d = new Date(ms);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
  }

  function formatOrderAmount(amountCents, currency) {
    var cents = Number(amountCents);
    if (!Number.isFinite(cents)) return "$?";
    var code = typeof currency === "string" && /^[a-zA-Z]{3}$/.test(currency.trim())
      ? currency.trim().toUpperCase()
      : "USD";
    try {
      if (typeof Intl !== "undefined" && Intl.NumberFormat) {
        return new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: code
        }).format(cents / 100);
      }
    } catch (e) {
      /* fall back to USD prefix below */
    }
    return "$" + (cents / 100).toFixed(2);
  }

  /**
   * The GitHub token Sveltia CMS stored when the owner signed in at /admin/.
   *
   * Sveltia keeps the signed-in user in localStorage under the key
   * "sveltia-cms.user", as JSON: {backendName, id, name, login, email,
   * avatarURL, profileURL, bot, token}. The GitHub token is a bare string at
   * the top level (`.token`, a gho_... value).
   *
   * The quirk that shapes the check below: signing OUT does not remove the key,
   * it overwrites it with the literal `{}`. That parses perfectly well and
   * yields an object with NO `token`, so "did it parse?" is the wrong question
   * -- the token itself has to be a non-empty string. Never signed in at all
   * and getItem returns null; in private mode or with site data blocked the
   * read itself throws, hence the try/catch.
   *
   * @returns {string|null} the token, or null whenever there is not a usable one
   */
  function readGitHubToken() {
    var raw;
    try {
      raw = window.localStorage.getItem(USER_STORAGE_KEY);
    } catch (e) {
      return null;
    }
    if (!raw) return null;

    var user;
    try {
      user = JSON.parse(raw);
    } catch (e) {
      return null;
    }
    if (!user || typeof user.token !== "string" || !user.token) return null;
    return user.token;
  }

  /**
   * Builds the request headers. The token is read at CALL time, not once at
   * load time, so signing in from another tab or Sveltia's login screen is
   * picked up immediately without reloading.
   */
  function getAuthHeaders(extra) {
    var token = readGitHubToken();
    var headers = { Authorization: "Bearer " + (token || "") };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        headers[key] = extra[key];
      });
    }
    return headers;
  }

  function abortActiveFetch() {
    fetchSeq += 1;
    if (activeController) {
      try {
        activeController.abort();
      } catch (e) {
        /* ignore abort errors */
      }
      activeController = null;
    }
    isLoading = false;
    if (refreshBtn) refreshBtn.disabled = false;
  }

  function updateCountUI(count, truncated) {
    pendingCount = typeof count === "number" && count >= 0 ? count : null;
    if (badgeEl) {
      if (pendingCount && pendingCount > 0) {
        badgeEl.textContent = truncated ? pendingCount + "+" : String(pendingCount);
        badgeEl.hidden = false;
      } else {
        badgeEl.textContent = "0";
        badgeEl.hidden = true;
      }
    }
    if (filterBar) {
      filterBar.hidden = !(pendingCount && pendingCount >= 2);
      if (filterBar.hidden && filterInput && filterInput.value) {
        filterInput.value = "";
      }
      if (filterBar.hidden && filterCountEl) {
        filterCountEl.textContent = "";
      }
    }
    if (summaryEl) {
      var updatedSuffix = "";
      if (lastLoadedAt) {
        try {
          updatedSuffix =
            " · Updated " +
            lastLoadedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        } catch (e) {
          updatedSuffix = "";
        }
      }
      if (pendingCount === null) {
        summaryEl.textContent = "";
      } else if (pendingCount === 0) {
        summaryEl.textContent = "All caught up — 0 orders waiting to ship" + updatedSuffix;
      } else if (truncated) {
        summaryEl.textContent =
          "Showing oldest " +
          pendingCount +
          " orders — refresh after fulfilling to load more" +
          updatedSuffix;
      } else if (pendingCount === 1) {
        summaryEl.textContent = "1 order waiting to ship" + updatedSuffix;
      } else {
        summaryEl.textContent = pendingCount + " orders waiting to ship" + updatedSuffix;
      }
    }
  }

  function applyOrderFilter() {
    if (!container || !filterInput) return;
    var q = filterInput.value.trim().toLowerCase();
    var cards = container.querySelectorAll(".card");
    var visible = 0;
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var hay = (card.getAttribute("data-search") || "").toLowerCase();
      var match = !q || hay.indexOf(q) !== -1;
      card.hidden = !match;
      if (match) visible += 1;
    }
    var emptyFilterEl = container.querySelector(".fulfillment-filter-empty");
    if (q && cards.length > 0 && visible === 0) {
      if (!emptyFilterEl) {
        emptyFilterEl = document.createElement("div");
        emptyFilterEl.className = "empty-state fulfillment-filter-empty";
        emptyFilterEl.innerHTML =
          "<h3>No matching orders</h3><p>Try a different email, product name, or order ref.</p>";
        container.appendChild(emptyFilterEl);
      }
    } else if (emptyFilterEl) {
      emptyFilterEl.remove();
    }
    if (filterCountEl) {
      filterCountEl.textContent = q ? "Showing " + visible + " of " + cards.length : "";
    }
  }

  function setLiveMessage(message) {
    if (!liveEl) return;
    if (!message) {
      liveEl.textContent = "";
      liveEl.hidden = true;
      return;
    }
    liveEl.textContent = message;
    liveEl.hidden = false;
  }

  function syncUrlParam(open) {
    if (typeof history === "undefined" || !history.replaceState) return;
    try {
      var url = new URL(window.location.href);
      if (open) {
        url.searchParams.set("panel", "fulfillment");
        if (url.hash === "#fulfillment") url.hash = "";
      } else {
        url.searchParams.delete("panel");
      }
      // Preserve Sveltia's #/collections/... hash route untouched (see cms-labels.js).
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch (e) {
      /* ignore URL errors in non-standard environments */
    }
  }

  function setBackgroundInert(makeInert) {
    if (!workspace || !document.body) return;
    if (makeInert) {
      inertNodes = [];
      var children = document.body.children;
      for (var i = 0; i < children.length; i++) {
        var el = children[i];
        if (el === workspace || el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
        inertNodes.push({
          el: el,
          hadInert: Boolean(el.inert),
          prevAriaHidden: el.getAttribute("aria-hidden")
        });
        el.inert = true;
        el.setAttribute("aria-hidden", "true");
      }
    } else {
      for (var j = 0; j < inertNodes.length; j++) {
        var item = inertNodes[j];
        item.el.inert = item.hadInert;
        if (item.prevAriaHidden === null) {
          item.el.removeAttribute("aria-hidden");
        } else {
          item.el.setAttribute("aria-hidden", item.prevAriaHidden);
        }
      }
      inertNodes = [];
    }
  }

  function isElementVisible(el) {
    if (!el || typeof el.focus !== "function") return false;
    if (el.hidden || el.inert) return false;
    try {
      var style = window.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    } catch (e) {
      /* ignore */
    }
    return el.getClientRects().length > 0;
  }

  function getWorkspaceFocusables() {
    if (!workspace) return [];
    var all = workspace.querySelectorAll(FOCUSABLE_SELECTOR);
    var visible = [];
    for (var i = 0; i < all.length; i++) {
      if (isElementVisible(all[i])) visible.push(all[i]);
    }
    return visible;
  }

  function openWorkspace() {
    if (!workspace) return;
    previousFocusEl = document.activeElement;
    isOpen = true;
    workspace.hidden = false;
    setBackgroundInert(true);
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "true");
    syncUrlParam(true);
    setLiveMessage("");
    start();
    if (closeBtn) closeBtn.focus();
  }

  function closeWorkspace() {
    if (!workspace || !isOpen) return;
    isOpen = false;
    workspace.hidden = true;
    setBackgroundInert(false);
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
    syncUrlParam(false);
    if (toggleBtn && isElementVisible(toggleBtn)) {
      toggleBtn.focus();
    } else if (previousFocusEl && isElementVisible(previousFocusEl)) {
      previousFocusEl.focus();
    }
    previousFocusEl = null;
  }

  function wireRetry(handler) {
    var retry = document.getElementById("retry-btn");
    if (retry) retry.addEventListener("click", handler);
  }

  function wireCloseLinks(root) {
    if (!root || !workspace) return;
    var closers = root.querySelectorAll("[data-fulfillment-close]");
    for (var i = 0; i < closers.length; i++) {
      closers[i].addEventListener("click", function (event) {
        event.preventDefault();
        closeWorkspace();
      });
    }
  }

  /**
   * The signed-out / wrong-account state: an explanation, a way back to the
   * CMS sign-in right underneath, and a button that re-runs the load once
   * signed in.
   */
  function showSignInNeeded(heading, message) {
    updateCountUI(null, false);
    container.innerHTML =
      '<div class="empty-state"><h3>' +
      escapeHtml(heading) +
      "</h3><p>" +
      escapeHtml(message) +
      '</p><div class="empty-state__actions">' +
      SIGN_IN_LINK +
      '<button type="button" id="retry-btn" class="btn-retry">Check again</button>' +
      "</div></div>";
    wireRetry(start);
    wireCloseLinks(container);
  }

  function showError(message) {
    container.innerHTML =
      '<div class="error-msg"><span>Error: ' +
      escapeHtml(message) +
      '</span><button type="button" id="retry-btn" class="btn-retry">Retry</button></div>';
    wireRetry(start);
  }

  /** Reads the Worker's `{error}` body, keeping the status for the copy below. */
  function errorFrom(res) {
    return res
      .json()
      .catch(function () {
        return {};
      })
      .then(function (data) {
        var message =
          data && data.error ? String(data.error) : "Request failed (" + res.status + ")";
        var err = new Error(message);
        err.status = res.status;
        return err;
      });
  }

  /**
   * Renders whatever went wrong. 401 (no/expired/rejected token) and 403 (valid
   * token, but no push access to the shop repo) get the sign-in state; 429 and
   * everything else (503 included) get the error box with Retry.
   */
  function showFailure(err) {
    var status = err && err.status;
    if (status === 401) {
      showSignInNeeded(EXPIRED_HEADING, EXPIRED_TEXT);
    } else if (status === 403) {
      showSignInNeeded(NO_ACCESS_HEADING, NO_ACCESS_TEXT);
    } else if (status === 429) {
      showError(BUSY_TEXT);
    } else {
      showError(err && err.message ? err.message : GENERIC_TEXT);
    }
  }

  /** The same mapping, worded for inline per-card feedback on "Mark Shipped". */
  function failureMessage(err) {
    var status = err && err.status;
    if (status === 401) return EXPIRED_TEXT;
    if (status === 403) return NO_ACCESS_TEXT;
    if (status === 429) return BUSY_TEXT;
    return err && err.message ? err.message : GENERIC_TEXT;
  }

  function itemsHtml(order) {
    var items;
    try {
      items = JSON.parse(order.line_items_json || "[]");
    } catch (e) {
      return "<li><em>Could not parse items</em></li>";
    }
    if (!Array.isArray(items)) return "<li><em>Could not parse items</em></li>";
    return items
      .map(function (item) {
        var name = escapeHtml(item && item.name != null ? item.name : "");
        var variant = item && item.variant ? " (" + escapeHtml(item.variant) + ")" : "";
        var qty = Number(item && item.quantity);
        var qtyText = Number.isFinite(qty) ? escapeHtml(String(qty)) : "?";
        return (
          "<li>" +
          '<span class="item-name">' +
          name +
          variant +
          "</span>" +
          '<span class="item-qty">Qty: ' +
          qtyText +
          "</span>" +
          "</li>"
        );
      })
      .join("");
  }

  function orderSearchText(order, emailText, shortId, sessionId) {
    var parts = [emailText, shortId, sessionId];
    try {
      var items = JSON.parse(order.line_items_json || "[]");
      if (Array.isArray(items)) {
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (item && item.name) parts.push(String(item.name));
          if (item && item.variant) parts.push(String(item.variant));
        }
      }
    } catch (e) {
      /* ignore malformed item JSON */
    }
    return parts.join(" ");
  }

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return false;
        }
      );
    }
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var copied = Boolean(document.execCommand && document.execCommand("copy"));
      ta.remove();
      return Promise.resolve(copied);
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  function renderOrder(order) {
    var date = formatOrderDate(order.created);
    var amountFormatted = formatOrderAmount(order.amount_total, order.currency);
    var sessionId = String(order.session_id || "");
    var shortId = sessionId.split("_").pop();
    var emailText = String(order.email || "(unknown)");
    var canCopyEmail = Boolean(order.email && order.email.indexOf("@") !== -1);

    var card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-search", orderSearchText(order, emailText, shortId, sessionId));
    card.innerHTML =
      '<div class="card-header">' +
      '<div class="order-customer"><strong>' +
      escapeHtml(emailText) +
      "</strong>" +
      (canCopyEmail
        ? '<button type="button" class="btn-copy-email" aria-label="Copy customer email">Copy</button>'
        : "") +
      "<span>&bull; " +
      escapeHtml(amountFormatted) +
      "</span></div>" +
      '<div class="order-date">' +
      escapeHtml(date) +
      (date && shortId ? " &bull; " : "") +
      escapeHtml(shortId) +
      "</div>" +
      "</div>" +
      '<div class="card-body">' +
      '<ul class="items-list">' +
      itemsHtml(order) +
      "</ul>" +
      '<form class="fulfillment-form" novalidate>' +
      '<input type="text" inputmode="url" autocomplete="off" name="tracking" maxlength="500" aria-label="Tracking link (https://..., optional)" placeholder="Tracking link (https://..., optional)" />' +
      '<select name="status" aria-label="Fulfillment status">' +
      '<option value="shipped" selected>Shipped</option>' +
      '<option value="delivered">Delivered</option>' +
      '<option value="fulfilled">Fulfilled</option>' +
      "</select>" +
      '<button type="submit" class="fulfillment-btn fulfillment-btn--primary">Mark Shipped</button>' +
      "</form>" +
      '<div class="card-error" role="alert" hidden></div>' +
      "</div>";

    var copyBtn = card.querySelector(".btn-copy-email");
    if (copyBtn && canCopyEmail) {
      var copyResetTimer = null;
      copyBtn.addEventListener("click", function () {
        if (copyResetTimer) clearTimeout(copyResetTimer);
        copyTextToClipboard(emailText).then(function (ok) {
          copyBtn.textContent = ok ? "Copied!" : "Copy failed";
          copyResetTimer = setTimeout(function () {
            copyResetTimer = null;
            copyBtn.textContent = "Copy";
          }, 2000);
        });
      });
    }

    var form = card.querySelector("form");
    var select = card.querySelector('select[name="status"]');
    var submitBtn = card.querySelector('button[type="submit"]');
    var cardError = card.querySelector(".card-error");

    if (select && submitBtn) {
      select.addEventListener("change", function () {
        submitBtn.textContent = STATUS_LABELS[select.value] || "Mark Shipped";
      });
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      if (cardError) {
        cardError.textContent = "";
        cardError.hidden = true;
      }
      submitOrder(
        form,
        order.payment_intent ? String(order.payment_intent) : "",
        sessionId,
        cardError
      );
    });
    return card;
  }

  function submitOrder(form, paymentIntent, sessionId, cardError) {
    var button = form.querySelector('button[type="submit"]');
    var input = form.querySelector('input[name="tracking"]');
    var select = form.querySelector('select[name="status"]');
    var tracking = input ? input.value.trim() : "";
    var chosenStatus = select && STATUS_LABELS[select.value] ? select.value : "shipped";

    if (tracking && !/^https?:\/\//i.test(tracking)) {
      if (cardError) {
        cardError.textContent = TRACKING_HINT_ERROR;
        cardError.hidden = false;
      }
      if (input) input.focus();
      return;
    }

    var payload = {
      tracking_url: tracking,
      status: chosenStatus
    };
    if (paymentIntent) {
      payload.payment_intent = paymentIntent;
    } else if (sessionId) {
      payload.session_id = sessionId;
    }

    var renderSeq = fetchSeq;
    button.disabled = true;
    button.textContent = "Saving...";

    fetch("/api/fulfill-order", {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        if (!res.ok) {
          return errorFrom(res).then(function (err) {
            throw err;
          });
        }
        // Ignore DOM updates if user refreshed or signed out while saving.
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        var card = form.closest(".card");
        if (card) card.style.opacity = "0.45";
        setLiveMessage(
          paymentIntent
            ? "Order marked " +
                chosenStatus +
                " — customer shipping email goes out on the next hourly sweep."
            : "Order marked " + chosenStatus + "."
        );
        setTimeout(function () {
          if (renderSeq !== fetchSeq || !readGitHubToken()) return;
          if (card) card.remove();
          var remaining = container.querySelectorAll(".card").length;
          updateCountUI(remaining, false);
          if (remaining === 0) container.innerHTML = EMPTY_STATE;
          else applyOrderFilter();
        }, 250);
      })
      .catch(function (err) {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        if (cardError) {
          cardError.textContent = failureMessage(err);
          cardError.hidden = false;
        }
        button.disabled = false;
        button.textContent = STATUS_LABELS[chosenStatus] || "Mark Shipped";
      });
  }

  function fetchOrders(options) {
    var silent = options && options.silent;
    if (isLoading && silent) return;
    abortActiveFetch();
    var seq = fetchSeq;
    isLoading = true;
    if (refreshBtn) refreshBtn.disabled = true;

    var fetchOpts = { headers: getAuthHeaders() };
    if (typeof AbortController === "function") {
      activeController = new AbortController();
      fetchOpts.signal = activeController.signal;
    }

    fetch("/api/unfulfilled-orders", fetchOpts)
      .then(function (res) {
        if (seq !== fetchSeq || !readGitHubToken()) return null;
        if (!res.ok) {
          return errorFrom(res).then(function (err) {
            throw err;
          });
        }
        return res.json();
      })
      .then(function (data) {
        if (!data || seq !== fetchSeq || !readGitHubToken()) return;
        var orders = Array.isArray(data.orders) ? data.orders : [];
        var truncated = Boolean(data.truncated);
        lastLoadedAt = new Date();
        updateCountUI(orders.length, truncated);
        if (!isOpen && silent) return;
        if (orders.length === 0) {
          container.innerHTML = EMPTY_STATE;
          return;
        }
        container.innerHTML = "";
        orders.forEach(function (order) {
          container.appendChild(renderOrder(order));
        });
        applyOrderFilter();
      })
      .catch(function (err) {
        if (seq !== fetchSeq || (err && err.name === "AbortError")) return;
        if (!readGitHubToken()) {
          updateCountUI(null, false);
          if (isOpen) showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
          return;
        }
        if (silent && !isOpen) {
          updateCountUI(null, false);
          return;
        }
        showFailure(err);
      })
      .finally(function () {
        if (seq === fetchSeq) {
          isLoading = false;
          activeController = null;
          if (refreshBtn) refreshBtn.disabled = false;
        }
      });
  }

  /**
   * Entry point, and what "Check again" / "Refresh" re-run. No token means no
   * request at all -- just the sign-in state, so a signed-out visit never sits
   * on the loading line.
   */
  function start() {
    var token = readGitHubToken();
    lastObservedToken = token;
    if (!token) {
      abortActiveFetch();
      showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
      return;
    }
    container.innerHTML = LOADING_STATE;
    fetchOrders({ silent: false });
  }

  /**
   * Detect same-tab Sveltia sign-in and sign-out transitions without ever
   * writing to storage: when a token appears, refresh the badge count once;
   * when a token disappears, abort any in-flight request and immediately wipe
   * rendered customer orders so order PII never stays on screen after sign-out.
   */
  function syncAuthState() {
    var currentToken = readGitHubToken();
    if (currentToken === lastObservedToken) return;
    lastObservedToken = currentToken;
    if (!currentToken) {
      abortActiveFetch();
      lastLoadedAt = null;
      updateCountUI(null, false);
      setLiveMessage("");
      if (isOpen) {
        showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
      } else {
        container.innerHTML = "";
      }
      return;
    }
    if (isOpen) {
      start();
    } else {
      fetchOrders({ silent: true });
    }
  }

  if (toggleBtn && workspace) {
    toggleBtn.addEventListener("click", function () {
      if (isOpen) {
        closeWorkspace();
      } else {
        openWorkspace();
      }
    });

    wireCloseLinks(workspace);

    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        setLiveMessage("");
        start();
      });
    }

    if (filterInput) {
      filterInput.addEventListener("input", applyOrderFilter);
    }

    document.addEventListener("keydown", function (event) {
      if (!isOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeWorkspace();
        return;
      }
      if (event.key === "Tab") {
        var focusables = getWorkspaceFocusables();
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first || !workspace.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !workspace.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    // React to sign-in/sign-out across tabs immediately via `storage`, and
    // catch same-tab Sveltia transitions via window focus / visibilitychange
    // plus a lightly debounced observer (500ms) so typing in the CMS editor
    // never runs synchronous localStorage.getItem + JSON.parse per keystroke.
    window.addEventListener("storage", function (event) {
      if (!event || !event.key || event.key === USER_STORAGE_KEY) {
        syncAuthState();
      }
    });
    window.addEventListener("focus", syncAuthState);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) syncAuthState();
    });

    var authCheckTimer = null;
    var observer = new MutationObserver(function () {
      if (authCheckTimer !== null) return;
      authCheckTimer = setTimeout(function () {
        authCheckTimer = null;
        syncAuthState();
      }, 500);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Open automatically if arriving via ?panel=fulfillment (e.g. redirected
    // from /admin/fulfillment.html) or #fulfillment.
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (e) {
      params = null;
    }
    var shouldAutoOpen =
      (params && params.get("panel") === "fulfillment") || window.location.hash === "#fulfillment";

    lastObservedToken = readGitHubToken();
    if (shouldAutoOpen) {
      openWorkspace();
    } else if (lastObservedToken) {
      fetchOrders({ silent: true });
    }
  } else {
    start();
  }
})();

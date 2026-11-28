/* eslint-env browser */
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

  var STATUS_LABELS = {
    shipped: "Mark Shipped",
    delivered: "Mark Delivered",
    fulfilled: "Mark Fulfilled"
  };

  var isOpen = false;
  var pendingCount = null;
  var lastObservedToken = null;
  var isLoading = false;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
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

  function updateCountUI(count) {
    pendingCount = typeof count === "number" && count >= 0 ? count : null;
    if (badgeEl) {
      if (pendingCount && pendingCount > 0) {
        badgeEl.textContent = String(pendingCount);
        badgeEl.hidden = false;
      } else {
        badgeEl.textContent = "0";
        badgeEl.hidden = true;
      }
    }
    if (summaryEl) {
      if (pendingCount === null) {
        summaryEl.textContent = "";
      } else if (pendingCount === 0) {
        summaryEl.textContent = "All caught up — 0 orders waiting to ship";
      } else if (pendingCount === 1) {
        summaryEl.textContent = "1 order waiting to ship";
      } else {
        summaryEl.textContent = pendingCount + " orders waiting to ship";
      }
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
      } else {
        url.searchParams.delete("panel");
      }
      // Preserve Sveltia's hash route untouched (see cms-labels.js).
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch (e) {
      /* ignore URL errors in non-standard environments */
    }
  }

  function openWorkspace() {
    if (!workspace) return;
    isOpen = true;
    workspace.hidden = false;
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
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", "false");
      toggleBtn.focus();
    }
    syncUrlParam(false);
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
    updateCountUI(null);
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

  function renderOrder(order) {
    var created = Number(order.created);
    var date = Number.isFinite(created) ? new Date(created * 1000).toLocaleDateString() : "";
    var amountCents = Number(order.amount_total);
    var amount = Number.isFinite(amountCents) ? (amountCents / 100).toFixed(2) : "?";
    var sessionId = String(order.session_id || "");
    var shortId = sessionId.split("_").pop();

    var card = document.createElement("div");
    card.className = "card";
    card.innerHTML =
      '<div class="card-header">' +
      "<div><strong>" +
      escapeHtml(order.email) +
      "</strong> &bull; $" +
      escapeHtml(amount) +
      "</div>" +
      '<div class="order-date">' +
      escapeHtml(date) +
      " &bull; " +
      escapeHtml(shortId) +
      "</div>" +
      "</div>" +
      '<div class="card-body">' +
      '<ul class="items-list">' +
      itemsHtml(order) +
      "</ul>" +
      '<form class="fulfillment-form">' +
      '<input type="url" name="tracking" maxlength="500" aria-label="Tracking URL (optional)" placeholder="Tracking URL (optional)" />' +
      '<select name="status" aria-label="Fulfillment status">' +
      '<option value="shipped" selected>Shipped</option>' +
      '<option value="delivered">Delivered</option>' +
      '<option value="fulfilled">Fulfilled</option>' +
      "</select>" +
      '<button type="submit" class="fulfillment-btn fulfillment-btn--primary">Mark Shipped</button>' +
      "</form>" +
      '<div class="card-error" role="alert" hidden></div>' +
      "</div>";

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
      submitOrder(form, String(order.payment_intent || ""), cardError);
    });
    return card;
  }

  function submitOrder(form, paymentIntent, cardError) {
    var button = form.querySelector('button[type="submit"]');
    var input = form.querySelector('input[name="tracking"]');
    var select = form.querySelector('select[name="status"]');
    var tracking = input ? input.value.trim() : "";
    var chosenStatus = select && STATUS_LABELS[select.value] ? select.value : "shipped";

    button.disabled = true;
    button.textContent = "Saving...";

    fetch("/api/fulfill-order", {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        payment_intent: paymentIntent,
        tracking_url: tracking,
        status: chosenStatus
      })
    })
      .then(function (res) {
        if (!res.ok) {
          return errorFrom(res).then(function (err) {
            throw err;
          });
        }
        var card = form.closest(".card");
        if (card) card.style.opacity = "0.45";
        setLiveMessage("Order marked " + chosenStatus + ".");
        setTimeout(function () {
          if (card) card.remove();
          var remaining = container.querySelectorAll(".card").length;
          updateCountUI(remaining);
          if (remaining === 0) container.innerHTML = EMPTY_STATE;
        }, 250);
      })
      .catch(function (err) {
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
    isLoading = true;
    if (refreshBtn) refreshBtn.disabled = true;

    fetch("/api/unfulfilled-orders", { headers: getAuthHeaders() })
      .then(function (res) {
        if (!res.ok) {
          return errorFrom(res).then(function (err) {
            throw err;
          });
        }
        return res.json();
      })
      .then(function (data) {
        var orders = data && Array.isArray(data.orders) ? data.orders : [];
        updateCountUI(orders.length);
        if (!isOpen && silent) return;
        if (orders.length === 0) {
          container.innerHTML = EMPTY_STATE;
          return;
        }
        container.innerHTML = "";
        orders.forEach(function (order) {
          container.appendChild(renderOrder(order));
        });
      })
      .catch(function (err) {
        if (silent && !isOpen) {
          updateCountUI(null);
          return;
        }
        showFailure(err);
      })
      .finally(function () {
        isLoading = false;
        if (refreshBtn) refreshBtn.disabled = false;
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
      showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
      return;
    }
    container.innerHTML = LOADING_STATE;
    fetchOrders({ silent: false });
  }

  /**
   * Detect same-tab Sveltia sign-in and sign-out transitions without ever
   * writing to storage: when a token appears, refresh the badge count once;
   * when a token disappears, immediately wipe rendered customer orders so
   * order PII never stays on screen after sign-out.
   */
  function syncAuthState() {
    var currentToken = readGitHubToken();
    if (currentToken === lastObservedToken) return;
    lastObservedToken = currentToken;
    if (!currentToken) {
      updateCountUI(null);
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

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        closeWorkspace();
      }
    });

    // React to sign-in/sign-out across tabs or inside Sveltia's same-tab shell.
    window.addEventListener("storage", function (event) {
      if (!event || !event.key || event.key === USER_STORAGE_KEY) {
        syncAuthState();
      }
    });

    var authCheckQueued = false;
    var observer = new MutationObserver(function () {
      if (authCheckQueued) return;
      authCheckQueued = true;
      requestAnimationFrame(function () {
        authCheckQueued = false;
        syncAuthState();
      });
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

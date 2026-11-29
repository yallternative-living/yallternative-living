/* eslint-env browser, es6, node */
/**
 * @fileoverview Integrated Orders, Fulfillment & Live Inventory workspace
 * inside /admin/ (admin/index.html), plus compatibility redirect for the
 * legacy /admin/fulfillment.html bookmark.
 *
 * Tabs:
 *   1. To Ship (unfulfilled): unfulfilled orders + ship/tracking form + packing slips
 *   2. All Orders (all): full order history + status chips + search + CSV export + packing slips
 *   3. Live Inventory (inventory): live D1 onHand / reserved / available counts with inline edit
 *
 * This lives in its own file, not an inline <script>, because the /admin/*
 * Content-Security-Policy (_headers, netlify.toml) allows `script-src 'self'`
 * with no hash or 'unsafe-inline': an inline script is blocked outright in
 * production, and so is any inline on-click attribute. Every handler here is
 * attached with addEventListener for the same reason.
 *
 * AUTH IS THE CMS SIGN-IN -- THERE IS NO DASHBOARD PASSWORD ANY MORE. Instead
 * this workspace reuses the GitHub token Sveltia CMS already stored when the
 * owner signed in at /admin/, and the Worker verifies that token with GitHub
 * and requires push access to the shop repository before it answers. Nothing
 * in this file ever WRITES to web storage; that one read is the only storage
 * access here.
 *
 * Every request goes to same-origin /api/* only, so the /admin/* CSP needs no
 * connect-src change.
 *
 * Everything the Worker returns is rendered through escapeHtml() before it is
 * put into innerHTML -- order emails, names, gift notes, product names, and
 * variants are all customer- or database-supplied strings.
 */
(function () {
  "use strict";

  var CSV_HEADERS = [
    "Date",
    "Order ID",
    "Status",
    "Customer",
    "Items",
    "Total USD",
    "Tracking URL"
  ];

  var STATUS_LABELS = {
    shipped: "Mark Shipped",
    delivered: "Mark Delivered",
    fulfilled: "Mark Fulfilled"
  };

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function safeHttpUrl(value) {
    if (typeof value !== "string") return "";
    var trimmed = value.trim();
    if (!trimmed) return "";
    if (!/^https?:\/\//i.test(trimmed)) return "";
    try {
      var parsed = new URL(trimmed);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
    } catch (e) {
      return "";
    }
  }

  function timestampToDate(raw) {
    var n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    var ms = n > 1e12 ? n : n * 1000;
    var d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  /**
   * Formats an order timestamp from D1. `orders.created` is stored in epoch
   * milliseconds (e.g. 1764200000000), while legacy or stubbed rows may carry
   * epoch seconds (e.g. 1764200000). Normalize both safely instead of blindly
   * multiplying milliseconds by 1000 into year 57,876.
   */
  function formatOrderDate(raw) {
    var d = timestampToDate(raw);
    return d ? d.toLocaleDateString() : "";
  }

  function formatOrderIsoDate(raw) {
    var d = timestampToDate(raw);
    if (!d) return "";
    return d.toISOString().slice(0, 10);
  }

  function formatOrderAmount(amountCents, currency) {
    var cents = Number(amountCents);
    if (!Number.isFinite(cents)) return "$?";
    var code =
      typeof currency === "string" && /^[a-zA-Z]{3}$/.test(currency.trim())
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

  function formatUsdPlain(amountCents) {
    var cents = Number(amountCents);
    if (!Number.isFinite(cents)) return "";
    return (cents / 100).toFixed(2);
  }

  function shortOrderRef(sessionId) {
    var raw = String(sessionId || "").trim();
    if (!raw) return "";
    var tail = raw.split("_").pop() || raw;
    return tail.length > 12 ? tail.slice(-12) : tail;
  }

  function orderEmail(order) {
    if (!order || typeof order !== "object") return "";
    if (typeof order.customer_email === "string" && order.customer_email.trim()) {
      return order.customer_email.trim();
    }
    if (typeof order.email === "string" && order.email.trim()) {
      return order.email.trim();
    }
    return "";
  }

  function orderCustomerName(order) {
    if (!order || typeof order !== "object") return "";
    return typeof order.customer_name === "string" ? order.customer_name.trim() : "";
  }

  function orderTrackingUrl(order) {
    if (!order || typeof order !== "object") return "";
    return safeHttpUrl(order.tracking_url || order.trackingUrl || "");
  }

  function normalizeOrderStatus(status) {
    var s = String(status || "processing")
      .trim()
      .toLowerCase();
    return s || "processing";
  }

  function statusDisplayLabel(status) {
    var s = normalizeOrderStatus(status);
    if (s === "shipped") return "Shipped";
    if (s === "delivered") return "Delivered";
    if (s === "fulfilled") return "Fulfilled";
    if (s === "refunded") return "Refunded";
    if (s === "partially_refunded") return "Partially Refunded";
    if (s === "disputed" || s === "chargeback") return "Disputed";
    return "Processing";
  }

  function statusTone(status) {
    var s = normalizeOrderStatus(status);
    if (s === "shipped" || s === "delivered" || s === "fulfilled") return "shipped";
    if (s === "refunded" || s === "partially_refunded") return "refunded";
    if (s === "disputed" || s === "chargeback") return "disputed";
    return "processing";
  }

  function matchesStatusFilter(status, filter) {
    var f = String(filter || "all")
      .trim()
      .toLowerCase();
    if (!f || f === "all") return true;
    var tone = statusTone(status);
    return tone === f;
  }

  /**
   * Parses line items from either the newer `/api/fulfillment/orders` shape
   * (`order.items` array) or the legacy `/api/unfulfilled-orders` shape
   * (`order.line_items_json` JSON string).
   *
   * @param {?Object} order
   * @return {{ ok: boolean, items: Array<!Object> }}
   */
  function parseOrderItems(order) {
    if (!order || typeof order !== "object") return { ok: true, items: [] };
    if (Array.isArray(order.items)) {
      return { ok: true, items: order.items };
    }
    if (order.line_items_json == null || order.line_items_json === "") {
      return { ok: true, items: [] };
    }
    try {
      var parsed = JSON.parse(order.line_items_json);
      if (!Array.isArray(parsed)) return { ok: false, items: [] };
      return { ok: true, items: parsed };
    } catch (e) {
      return { ok: false, items: [] };
    }
  }

  function formatShippingAddress(addr) {
    if (!addr) return "";
    if (typeof addr === "string") return addr.trim();
    if (typeof addr !== "object") return "";
    var lines = [];
    if (addr.line1) lines.push(String(addr.line1).trim());
    if (addr.line2) lines.push(String(addr.line2).trim());
    var cityState = [];
    if (addr.city) cityState.push(String(addr.city).trim());
    if (addr.state) cityState.push(String(addr.state).trim());
    var locality = cityState.join(", ");
    if (addr.postal_code) {
      locality = locality
        ? locality + " " + String(addr.postal_code).trim()
        : String(addr.postal_code).trim();
    }
    if (locality) lines.push(locality);
    if (addr.country && String(addr.country).trim().toUpperCase() !== "US") {
      lines.push(String(addr.country).trim());
    }
    return lines.filter(Boolean).join("\n");
  }

  /**
   * Escapes a single CSV field per RFC 4180 and neutralizes spreadsheet formula
   * injection (OWASP CSV Injection) by prefixing leading `=`, `+`, `-`, `@`,
   * `\t`, or `\r` (and leading spaces before formula triggers) with a single
   * quote `'`.
   */
  function sanitizeCsvCell(value) {
    var str = value == null ? "" : String(value);
    if (/^[\t\r=+\-@]/.test(str) || /^[ ]+[=+\-@]/.test(str)) {
      str = "'" + str;
    }
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function formatItemsForCsv(order) {
    var parsed = parseOrderItems(order);
    if (!parsed.ok || !parsed.items.length) return "";
    return parsed.items
      .map(function (item) {
        var qty = Number(item && item.quantity);
        var qtyStr = Number.isFinite(qty) && qty > 0 ? String(Math.round(qty)) + "x " : "";
        var name = item && item.name != null ? String(item.name).trim() : "Item";
        var variant =
          item && item.variant && String(item.variant).trim()
            ? " (" + String(item.variant).trim() + ")"
            : "";
        return qtyStr + name + variant;
      })
      .join("; ");
  }

  /**
   * Serializes an array of order objects into an RFC 4180 CSV string with
   * spreadsheet formula-injection neutralization on every cell.
   *
   * Columns: Date, Order ID, Status, Customer, Items, Total USD, Tracking URL
   */
  function ordersToCsv(orders) {
    var list = Array.isArray(orders) ? orders : [];
    var rows = [CSV_HEADERS.map(sanitizeCsvCell).join(",")];
    for (var i = 0; i < list.length; i++) {
      var order = list[i] || {};
      var email = orderEmail(order);
      var name = orderCustomerName(order);
      var customer = name && email ? name + " <" + email + ">" : name || email || "";
      var row = [
        formatOrderIsoDate(order.created),
        String(order.session_id || order.payment_intent || ""),
        statusDisplayLabel(order.status),
        customer,
        formatItemsForCsv(order),
        formatUsdPlain(order.amount_total),
        orderTrackingUrl(order)
      ];
      rows.push(row.map(sanitizeCsvCell).join(","));
    }
    return rows.join("\r\n");
  }

  /**
   * Builds the escaped HTML for the print-only `#packing-slip-sheet` container.
   */
  function buildPackingSlipHtml(order) {
    var safeOrder = order && typeof order === "object" ? order : {};
    var sessionId = String(safeOrder.session_id || "").trim();
    var shortId = shortOrderRef(sessionId) || String(safeOrder.payment_intent || "Order");
    var date = formatOrderDate(safeOrder.created) || "—";
    var email = orderEmail(safeOrder);
    var customerName = orderCustomerName(safeOrder);
    var pickupMarket =
      typeof safeOrder.pickup_market === "string" ? safeOrder.pickup_market.trim() : "";
    var shippingAddress = formatShippingAddress(safeOrder.shipping_address);
    var giftNote = typeof safeOrder.gift_note === "string" ? safeOrder.gift_note.trim() : "";
    var parsed = parseOrderItems(safeOrder);
    var items = parsed.ok ? parsed.items : [];
    var totalUnits = 0;

    var rowsHtml = items.length
      ? items
          .map(function (item) {
            var name = escapeHtml(item && item.name != null ? item.name : "Item");
            var variant =
              item && item.variant && String(item.variant).trim()
                ? escapeHtml(String(item.variant).trim())
                : "—";
            var qty = Number(item && item.quantity);
            var qtyNum = Number.isFinite(qty) && qty > 0 ? Math.round(qty) : 1;
            totalUnits += qtyNum;
            return (
              "<tr>" +
              "<td>" +
              name +
              "</td>" +
              "<td>" +
              variant +
              "</td>" +
              "<td>" +
              escapeHtml(String(qtyNum)) +
              "</td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="3">No line items recorded on this order.</td></tr>';

    var badgeText = pickupMarket ? "Local Pickup · " + pickupMarket : "Ship to Customer";
    var destinationHtml = "";
    if (pickupMarket) {
      destinationHtml = "<p><strong>Pickup market:</strong> " + escapeHtml(pickupMarket) + "</p>";
    } else if (shippingAddress) {
      destinationHtml = "<p>" + escapeHtml(shippingAddress).replace(/\n/g, "<br />") + "</p>";
    } else {
      destinationHtml = "<p>See Stripe order details for shipping address.</p>";
    }

    var giftHtml = giftNote
      ? '<div class="slip-gift-note">' +
        "<h2>Gift Note</h2>" +
        "<p>" +
        escapeHtml(giftNote) +
        "</p>" +
        "</div>"
      : "";

    return (
      '<header class="slip-header">' +
      "<div>" +
      '<h1 class="slip-brand">Y&#039;allternative Living &middot; Landrum, SC</h1>' +
      '<p class="slip-subtitle">Small-Batch Handmade Apothecary &middot; Packing Slip</p>' +
      "</div>" +
      '<span class="slip-badge">' +
      escapeHtml(badgeText) +
      "</span>" +
      "</header>" +
      '<div class="slip-meta">' +
      '<div class="slip-meta-block">' +
      "<h2>Order Details</h2>" +
      "<p><strong>Order ID:</strong> " +
      escapeHtml(shortId) +
      "</p>" +
      (sessionId && sessionId !== shortId
        ? "<p><strong>Ref:</strong> " + escapeHtml(sessionId) + "</p>"
        : "") +
      "<p><strong>Date:</strong> " +
      escapeHtml(date) +
      "</p>" +
      "<p><strong>Items:</strong> " +
      escapeHtml(String(totalUnits)) +
      "</p>" +
      "</div>" +
      '<div class="slip-meta-block">' +
      "<h2>" +
      (pickupMarket ? "Customer &amp; Pickup" : "Ship To") +
      "</h2>" +
      (customerName ? "<p><strong>" + escapeHtml(customerName) + "</strong></p>" : "") +
      (email ? "<p>" + escapeHtml(email) + "</p>" : "") +
      destinationHtml +
      "</div>" +
      "</div>" +
      '<table class="slip-table">' +
      "<thead><tr><th>Item</th><th>Variant</th><th>Qty</th></tr></thead>" +
      "<tbody>" +
      rowsHtml +
      "</tbody>" +
      "</table>" +
      giftHtml +
      '<footer class="slip-footer">' +
      "<p><strong>Thank y&#039;all for supporting handmade, queer-owned small-batch self-care!</strong></p>" +
      "<p>Questions about your box? Email hello@yallternativeliving.com &middot; yallternativeliving.com</p>" +
      "</footer>"
    );
  }

  var exportedHelpers = {
    CSV_HEADERS: CSV_HEADERS,
    escapeHtml: escapeHtml,
    safeHttpUrl: safeHttpUrl,
    formatOrderDate: formatOrderDate,
    formatOrderIsoDate: formatOrderIsoDate,
    formatOrderAmount: formatOrderAmount,
    formatUsdPlain: formatUsdPlain,
    shortOrderRef: shortOrderRef,
    orderEmail: orderEmail,
    normalizeOrderStatus: normalizeOrderStatus,
    statusDisplayLabel: statusDisplayLabel,
    statusTone: statusTone,
    matchesStatusFilter: matchesStatusFilter,
    parseOrderItems: parseOrderItems,
    formatShippingAddress: formatShippingAddress,
    sanitizeCsvCell: sanitizeCsvCell,
    ordersToCsv: ordersToCsv,
    buildPackingSlipHtml: buildPackingSlipHtml
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportedHelpers;
  }

  if (typeof window !== "undefined") {
    window.YL_ADMIN_FULFILLMENT = exportedHelpers;
  }

  if (typeof document === "undefined" || typeof window === "undefined") {
    return;
  }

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
  var statusChipsWrap = document.getElementById("fulfillment-status-chips");
  var exportCsvBtn = document.getElementById("fulfillment-export-csv");
  var packingSlipEl = document.getElementById("packing-slip-sheet");
  var tabButtons = workspace
    ? Array.prototype.slice.call(workspace.querySelectorAll('[role="tab"]'))
    : [];
  var chipButtons = statusChipsWrap
    ? Array.prototype.slice.call(statusChipsWrap.querySelectorAll("[data-status-filter]"))
    : [];

  /** Where Sveltia CMS keeps the signed-in user. See readGitHubToken(). */
  var USER_STORAGE_KEY = "sveltia-cms.user";

  var SIGN_IN_LINK =
    '<a href="/admin/" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-close>Go to CMS Sign-In</a>';

  var EMPTY_UNFULFILLED_STATE =
    '<div class="empty-state"><h3>All caught up!</h3>' +
    "<p>There are no orders waiting to be fulfilled.</p></div>";

  var EMPTY_ALL_ORDERS_STATE =
    '<div class="empty-state"><h3>No orders yet</h3>' +
    "<p>Completed storefront orders will appear here once they arrive.</p></div>";

  var EMPTY_INVENTORY_STATE =
    '<div class="empty-state"><h3>No tracked inventory items</h3>' +
    "<p>Products with stock counts configured will appear here.</p></div>";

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

  var FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  var isOpen = false;
  var activeTab = "unfulfilled";
  var activeStatusFilter = "all";
  var pendingCount = null;
  var pendingTruncated = false;
  var lastObservedToken = null;
  var isLoading = false;
  var lastLoadedAt = null;
  var cachedOrders = { unfulfilled: [], all: [] };
  // Monotonic generation counter + AbortController so stale in-flight fetches
  // or pending card-removal timers can never overwrite a newer Refresh or
  // re-paint customer PII after sign-out.
  var fetchSeq = 0;
  var activeController = null;
  var previousFocusEl = null;
  var inertNodes = [];

  /**
   * The GitHub token Sveltia CMS stored when the owner signed in at /admin/.
   *
   * Sveltia keeps the signed-in user in localStorage under the key
   * "sveltia-cms.user", as JSON: {backendName, id, name, login, email,
   * avatarURL, profileURL, bot, token}. Signing out overwrites it with `{}`.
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

  function updatedSuffixText() {
    if (!lastLoadedAt) return "";
    try {
      return (
        " · Updated " + lastLoadedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      );
    } catch (e) {
      return "";
    }
  }

  function updateBadgeUI(count, truncated) {
    pendingCount = typeof count === "number" && count >= 0 ? count : null;
    pendingTruncated = Boolean(truncated);
    if (badgeEl) {
      if (pendingCount && pendingCount > 0) {
        badgeEl.textContent = pendingTruncated ? pendingCount + "+" : String(pendingCount);
        badgeEl.hidden = false;
      } else {
        badgeEl.textContent = "0";
        badgeEl.hidden = true;
      }
    }
  }

  function updateToolbarAndSummary(tab, count, truncated) {
    var suffix = updatedSuffixText();
    var validCount = typeof count === "number" && count >= 0 ? count : null;

    if (tab === "unfulfilled") {
      updateBadgeUI(validCount, truncated);
    }

    if (statusChipsWrap) {
      statusChipsWrap.hidden = tab !== "all" || validCount === null;
    }
    if (exportCsvBtn) {
      exportCsvBtn.hidden = tab !== "all" || validCount === null;
    }
    if (filterInput) {
      if (tab === "inventory") {
        filterInput.placeholder = "Filter inventory by product name or ID...";
        filterInput.setAttribute("aria-label", "Filter inventory by product name or ID");
      } else {
        filterInput.placeholder = "Filter by customer email, item, or order ref...";
        filterInput.setAttribute("aria-label", "Filter orders by email, item, or order ID");
      }
    }

    if (filterBar) {
      var showBar = false;
      if (validCount !== null) {
        if (tab === "all") {
          showBar = validCount >= 1;
        } else {
          showBar = validCount >= 2;
        }
      }
      filterBar.hidden = !showBar;
      if (!showBar && filterInput && filterInput.value) {
        filterInput.value = "";
      }
      if (!showBar && filterCountEl) {
        filterCountEl.textContent = "";
      }
    }

    if (summaryEl) {
      if (validCount === null) {
        summaryEl.textContent = "";
      } else if (tab === "unfulfilled") {
        if (validCount === 0) {
          summaryEl.textContent = "All caught up — 0 orders waiting to ship" + suffix;
        } else if (truncated) {
          summaryEl.textContent =
            "Showing oldest " +
            validCount +
            " orders — refresh after fulfilling to load more" +
            suffix;
        } else if (validCount === 1) {
          summaryEl.textContent = "1 order waiting to ship" + suffix;
        } else {
          summaryEl.textContent = validCount + " orders waiting to ship" + suffix;
        }
      } else if (tab === "all") {
        if (validCount === 0) {
          summaryEl.textContent = "No orders recorded yet" + suffix;
        } else if (truncated) {
          summaryEl.textContent = "Showing latest " + validCount + " orders" + suffix;
        } else if (validCount === 1) {
          summaryEl.textContent = "1 total order" + suffix;
        } else {
          summaryEl.textContent = validCount + " total orders" + suffix;
        }
      } else if (tab === "inventory") {
        if (validCount === 0) {
          summaryEl.textContent = "No tracked inventory items" + suffix;
        } else if (validCount === 1) {
          summaryEl.textContent = "1 tracked product" + suffix;
        } else {
          summaryEl.textContent = validCount + " tracked products" + suffix;
        }
      }
    }
  }

  function orderSearchText(order, emailText, shortId, sessionId) {
    var parts = [
      emailText,
      orderCustomerName(order),
      shortId,
      sessionId,
      statusDisplayLabel(order && order.status)
    ];
    if (order && order.pickup_market) parts.push(String(order.pickup_market));
    var parsed = parseOrderItems(order);
    if (parsed.ok) {
      for (var i = 0; i < parsed.items.length; i++) {
        var item = parsed.items[i];
        if (item && item.name) parts.push(String(item.name));
        if (item && item.variant) parts.push(String(item.variant));
      }
    }
    return parts.filter(Boolean).join(" ");
  }

  function getFilteredAllOrders() {
    var list = cachedOrders.all || [];
    var q = filterInput ? filterInput.value.trim().toLowerCase() : "";
    return list.filter(function (order) {
      if (!matchesStatusFilter(order && order.status, activeStatusFilter)) return false;
      if (!q) return true;
      var sessionId = String((order && order.session_id) || "");
      var shortId = shortOrderRef(sessionId);
      var emailText = orderEmail(order) || "(unknown)";
      return orderSearchText(order, emailText, shortId, sessionId).toLowerCase().indexOf(q) !== -1;
    });
  }

  function applyActiveFilter() {
    if (!container) return;
    var q = filterInput ? filterInput.value.trim().toLowerCase() : "";

    if (activeTab === "inventory") {
      var rows = container.querySelectorAll(".inventory-row");
      var visibleRows = 0;
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var rowHay = (row.getAttribute("data-search") || "").toLowerCase();
        var rowMatch = !q || rowHay.indexOf(q) !== -1;
        row.hidden = !rowMatch;
        if (rowMatch) visibleRows += 1;
      }
      var emptyInvEl = container.querySelector(".fulfillment-filter-empty");
      if (q && rows.length > 0 && visibleRows === 0) {
        if (!emptyInvEl) {
          emptyInvEl = document.createElement("div");
          emptyInvEl.className = "empty-state fulfillment-filter-empty";
          emptyInvEl.innerHTML =
            "<h3>No matching products</h3><p>Try a different product name or ID.</p>";
          container.appendChild(emptyInvEl);
        }
      } else if (emptyInvEl) {
        emptyInvEl.remove();
      }
      if (filterCountEl) {
        filterCountEl.textContent = q ? "Showing " + visibleRows + " of " + rows.length : "";
      }
      return;
    }

    var cards = container.querySelectorAll(".card");
    var visible = 0;
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var hay = (card.getAttribute("data-search") || "").toLowerCase();
      var cardStatus = card.getAttribute("data-status") || "processing";
      var statusOk = activeTab !== "all" || matchesStatusFilter(cardStatus, activeStatusFilter);
      var textOk = !q || hay.indexOf(q) !== -1;
      var match = statusOk && textOk;
      card.hidden = !match;
      if (match) visible += 1;
    }

    var emptyFilterEl = container.querySelector(".fulfillment-filter-empty");
    var filterActive = Boolean(q || (activeTab === "all" && activeStatusFilter !== "all"));
    if (filterActive && cards.length > 0 && visible === 0) {
      if (!emptyFilterEl) {
        emptyFilterEl = document.createElement("div");
        emptyFilterEl.className = "empty-state fulfillment-filter-empty";
        emptyFilterEl.innerHTML =
          "<h3>No matching orders</h3><p>Try a different status filter, email, product name, or order ref.</p>";
        container.appendChild(emptyFilterEl);
      }
    } else if (emptyFilterEl) {
      emptyFilterEl.remove();
    }

    if (filterCountEl) {
      filterCountEl.textContent = filterActive ? "Showing " + visible + " of " + cards.length : "";
    }
    if (exportCsvBtn && activeTab === "all") {
      exportCsvBtn.disabled = visible === 0;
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
        if (
          el === workspace ||
          el === packingSlipEl ||
          el.tagName === "SCRIPT" ||
          el.tagName === "STYLE"
        ) {
          continue;
        }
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

  function syncTabUI() {
    for (var i = 0; i < tabButtons.length; i++) {
      var btn = tabButtons[i];
      var selected = btn.getAttribute("data-tab") === activeTab;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.setAttribute("tabindex", selected ? "0" : "-1");
      if (selected && container && btn.id) {
        container.setAttribute("aria-labelledby", btn.id);
      }
    }
  }

  function syncStatusChipUI() {
    for (var i = 0; i < chipButtons.length; i++) {
      var chip = chipButtons[i];
      var isCurrent = chip.getAttribute("data-status-filter") === activeStatusFilter;
      chip.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }
  }

  function switchTab(nextTab, shouldFocus) {
    if (nextTab !== "unfulfilled" && nextTab !== "all" && nextTab !== "inventory") {
      return;
    }
    if (nextTab === activeTab && !shouldFocus) return;
    activeTab = nextTab;
    if (filterInput) filterInput.value = "";
    if (filterCountEl) filterCountEl.textContent = "";
    setLiveMessage("");
    syncTabUI();
    if (shouldFocus) {
      for (var i = 0; i < tabButtons.length; i++) {
        if (tabButtons[i].getAttribute("data-tab") === activeTab) {
          tabButtons[i].focus();
          break;
        }
      }
    }
    start();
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
    syncTabUI();
    syncStatusChipUI();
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
    updateBadgeUI(null, false);
    updateToolbarAndSummary(activeTab, null, false);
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

  /** The same mapping, worded for inline per-card feedback. */
  function failureMessage(err) {
    var status = err && err.status;
    if (status === 401) return EXPIRED_TEXT;
    if (status === 403) return NO_ACCESS_TEXT;
    if (status === 429) return BUSY_TEXT;
    return err && err.message ? err.message : GENERIC_TEXT;
  }

  function itemsHtml(order) {
    var parsed = parseOrderItems(order);
    if (!parsed.ok) return "<li><em>Could not parse items</em></li>";
    if (!parsed.items.length) return "<li><em>No line items recorded</em></li>";
    return parsed.items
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

  function printPackingSlip(order) {
    if (!packingSlipEl) return;
    packingSlipEl.innerHTML = buildPackingSlipHtml(order);
    packingSlipEl.hidden = false;

    var cleaned = false;
    var timer = null;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      packingSlipEl.hidden = true;
      packingSlipEl.innerHTML = "";
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener("afterprint", cleanup);
    }

    window.addEventListener("afterprint", cleanup);
    timer = setTimeout(cleanup, 1500);
    if (typeof window.print === "function") {
      try {
        window.print();
      } catch (e) {
        cleanup();
      }
    } else {
      cleanup();
    }
  }

  function triggerCsvDownload() {
    var rows = getFilteredAllOrders();
    if (!rows.length) return;
    var csv = ordersToCsv(rows);
    var today = new Date().toISOString().slice(0, 10);
    var filename = "yallternative-orders-" + today + ".csv";
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    setLiveMessage(
      "Exported " +
        rows.length +
        (rows.length === 1 ? " order" : " orders") +
        " to " +
        filename +
        "."
    );
  }

  function renderOrder(order, options) {
    var showStatusBadge = Boolean(options && options.showStatusBadge);
    var date = formatOrderDate(order.created);
    var amountFormatted = formatOrderAmount(order.amount_total, order.currency);
    var sessionId = String(order.session_id || "");
    var shortId = shortOrderRef(sessionId);
    var rawEmail = orderEmail(order);
    var emailText = rawEmail || "(unknown)";
    var customerName = orderCustomerName(order);
    var canCopyEmail = Boolean(rawEmail && rawEmail.indexOf("@") !== -1);
    var status = normalizeOrderStatus(order.status);
    var tone = statusTone(status);
    var trackingUrl = orderTrackingUrl(order);
    var pickupMarket = typeof order.pickup_market === "string" ? order.pickup_market.trim() : "";
    var giftNote = typeof order.gift_note === "string" ? order.gift_note.trim() : "";
    var canFulfill = tone === "processing";

    var card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-search", orderSearchText(order, emailText, shortId, sessionId));
    card.setAttribute("data-status", status);

    var contextBits = [];
    if (customerName) {
      contextBits.push("<span>" + escapeHtml(customerName) + "</span>");
    }
    if (pickupMarket) {
      contextBits.push(
        '<span class="order-delivery-pill">Pickup: ' + escapeHtml(pickupMarket) + "</span>"
      );
    } else if (order.shipping_address) {
      contextBits.push('<span class="order-delivery-pill">Ship to Customer</span>');
    }

    var contextHtml = contextBits.length
      ? '<div class="order-context-row">' + contextBits.join("") + "</div>"
      : "";

    var giftHtml = giftNote
      ? '<div class="order-gift-note"><strong>Gift note:</strong> ' +
        escapeHtml(giftNote) +
        "</div>"
      : "";

    var fulfillmentAreaHtml = "";
    if (canFulfill) {
      fulfillmentAreaHtml =
        '<form class="fulfillment-form" novalidate>' +
        '<input type="text" inputmode="url" autocomplete="off" name="tracking" maxlength="500" aria-label="Tracking link (https://..., optional)" placeholder="Tracking link (https://..., optional)" />' +
        '<select name="status" aria-label="Fulfillment status">' +
        '<option value="shipped" selected>Shipped</option>' +
        '<option value="delivered">Delivered</option>' +
        '<option value="fulfilled">Fulfilled</option>' +
        "</select>" +
        '<button type="submit" class="fulfillment-btn fulfillment-btn--primary">Mark Shipped</button>' +
        "</form>";
    } else if (trackingUrl) {
      fulfillmentAreaHtml =
        '<div class="order-tracking-row">' +
        "<span>Tracking:</span>" +
        '<a href="' +
        escapeHtml(trackingUrl) +
        '" target="_blank" rel="noopener noreferrer">' +
        escapeHtml(trackingUrl) +
        "</a></div>";
    }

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
      '<div class="card-header-meta">' +
      (showStatusBadge
        ? '<span class="order-status-badge order-status-badge--' +
          escapeHtml(tone) +
          '">' +
          escapeHtml(statusDisplayLabel(status)) +
          "</span>"
        : "") +
      '<div class="order-date">' +
      escapeHtml(date) +
      (date && shortId ? " &bull; " : "") +
      escapeHtml(shortId) +
      "</div>" +
      '<button type="button" class="btn-print-slip" aria-label="Print Packing Slip for order ' +
      escapeHtml(shortId || date || "item") +
      '">Print Packing Slip</button>' +
      "</div>" +
      "</div>" +
      '<div class="card-body">' +
      contextHtml +
      '<ul class="items-list">' +
      itemsHtml(order) +
      "</ul>" +
      giftHtml +
      fulfillmentAreaHtml +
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

    var printSlipBtn = card.querySelector(".btn-print-slip");
    if (printSlipBtn) {
      printSlipBtn.addEventListener("click", function () {
        printPackingSlip(order);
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

    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (cardError) {
          cardError.textContent = "";
          cardError.hidden = true;
        }
        submitOrder(
          form,
          order,
          order.payment_intent ? String(order.payment_intent) : "",
          sessionId,
          cardError
        );
      });
    }
    return card;
  }

  function submitOrder(form, order, paymentIntent, sessionId, cardError) {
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
    var submittedTab = activeTab;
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
        // Ignore DOM updates if user refreshed, switched tabs, or signed out while saving.
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        var card = form.closest(".card");
        order.status = chosenStatus;
        if (tracking) order.tracking_url = tracking;

        setLiveMessage(
          paymentIntent
            ? "Order marked " +
                chosenStatus +
                " — customer shipping email goes out on the next hourly sweep."
            : "Order marked " + chosenStatus + "."
        );

        if (submittedTab === "all") {
          if (pendingCount && pendingCount > 0) {
            updateBadgeUI(pendingCount - 1, pendingTruncated);
          }
          if (card) {
            var replacement = renderOrder(order, { showStatusBadge: true });
            card.replaceWith(replacement);
          }
          applyActiveFilter();
          return;
        }

        if (card) card.style.opacity = "0.45";
        setTimeout(function () {
          if (renderSeq !== fetchSeq || !readGitHubToken()) return;
          if (card) card.remove();
          cachedOrders.unfulfilled = cachedOrders.unfulfilled.filter(function (o) {
            return o !== order;
          });
          var remaining = container.querySelectorAll(".card").length;
          updateToolbarAndSummary("unfulfilled", remaining, false);
          if (remaining === 0) container.innerHTML = EMPTY_UNFULFILLED_STATE;
          else applyActiveFilter();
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

  function inventoryBadgeClass(available) {
    var n = Number(available);
    if (!Number.isFinite(n) || n <= 0) return "inventory-count--out";
    if (n <= 5) return "inventory-count--low";
    return "inventory-count--ok";
  }

  function renderInventoryTable(items) {
    if (!items.length) {
      container.innerHTML = EMPTY_INVENTORY_STATE;
      return;
    }

    var wrap = document.createElement("div");
    wrap.className = "inventory-table-wrap";

    var table = document.createElement("table");
    table.className = "inventory-table";
    table.innerHTML =
      "<thead><tr>" +
      "<th>Product</th>" +
      "<th>On Hand</th>" +
      "<th>Reserved</th>" +
      "<th>Available</th>" +
      "<th>Updated</th>" +
      "</tr></thead>" +
      "<tbody></tbody>";

    var tbody = table.querySelector("tbody");

    items.forEach(function (item) {
      var productId = String((item && item.productId) || "");
      var name = String((item && item.name) || productId || "Product");
      var onHand = Number.isFinite(Number(item && item.onHand))
        ? Math.max(0, Math.round(Number(item.onHand)))
        : 0;
      var reserved = Number.isFinite(Number(item && item.reserved))
        ? Math.max(0, Math.round(Number(item.reserved)))
        : 0;
      var available = Number.isFinite(Number(item && item.available))
        ? Math.max(0, Math.round(Number(item.available)))
        : Math.max(0, onHand - reserved);
      var updated = item && item.updatedAt ? formatOrderDate(item.updatedAt) : "—";

      var tr = document.createElement("tr");
      tr.className = "inventory-row";
      tr.setAttribute("data-search", name + " " + productId);
      tr.innerHTML =
        "<td>" +
        '<span class="inventory-product-name">' +
        escapeHtml(name) +
        "</span>" +
        '<span class="inventory-product-id">' +
        escapeHtml(productId) +
        "</span>" +
        "</td>" +
        "<td>" +
        '<form class="inventory-edit-form" novalidate>' +
        '<input type="number" name="onHand" class="inventory-input" min="0" max="10000" step="1" inputmode="numeric" value="' +
        escapeHtml(String(onHand)) +
        '" aria-label="On-hand stock for ' +
        escapeHtml(name) +
        '" />' +
        '<button type="submit" class="fulfillment-btn fulfillment-btn--primary inventory-save-btn">Save</button>' +
        "</form>" +
        '<span class="inventory-row-feedback" role="status" aria-live="polite" hidden></span>' +
        "</td>" +
        '<td><span class="inventory-count inventory-count--reserved">' +
        escapeHtml(String(reserved)) +
        "</span></td>" +
        '<td><span class="inventory-count inventory-available-badge ' +
        inventoryBadgeClass(available) +
        '">' +
        escapeHtml(String(available)) +
        "</span></td>" +
        '<td class="inventory-updated">' +
        escapeHtml(updated) +
        "</td>";

      var form = tr.querySelector("form");
      var input = tr.querySelector('input[name="onHand"]');
      var saveBtn = tr.querySelector(".inventory-save-btn");
      var feedbackEl = tr.querySelector(".inventory-row-feedback");
      var availableBadge = tr.querySelector(".inventory-available-badge");
      var updatedCell = tr.querySelector(".inventory-updated");

      form.addEventListener("submit", function (event) {
        event.preventDefault();
        saveInventoryRow(
          item,
          name,
          productId,
          input,
          saveBtn,
          feedbackEl,
          availableBadge,
          updatedCell
        );
      });

      tbody.appendChild(tr);
    });

    wrap.appendChild(table);
    container.innerHTML = "";
    container.appendChild(wrap);
  }

  function saveInventoryRow(
    item,
    name,
    productId,
    input,
    saveBtn,
    feedbackEl,
    availableBadge,
    updatedCell
  ) {
    var raw = input ? String(input.value).trim() : "";
    if (!/^\d+$/.test(raw)) {
      if (feedbackEl) {
        feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
        feedbackEl.textContent = "Enter a whole number from 0 to 10,000.";
        feedbackEl.hidden = false;
      }
      if (input) input.focus();
      return;
    }
    var nextOnHand = Number(raw);
    if (!Number.isInteger(nextOnHand) || nextOnHand < 0 || nextOnHand > 10000) {
      if (feedbackEl) {
        feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
        feedbackEl.textContent = "Stock must be between 0 and 10,000.";
        feedbackEl.hidden = false;
      }
      if (input) input.focus();
      return;
    }

    var renderSeq = fetchSeq;
    saveBtn.disabled = true;
    input.disabled = true;
    saveBtn.textContent = "Saving...";
    if (feedbackEl) {
      feedbackEl.textContent = "";
      feedbackEl.hidden = true;
    }

    fetch("/api/fulfillment/inventory", {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ productId: productId, onHand: nextOnHand })
    })
      .then(function (res) {
        if (!res.ok) {
          return errorFrom(res).then(function (err) {
            throw err;
          });
        }
        return res.json();
      })
      .then(function (data) {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        var savedOnHand =
          data && Number.isFinite(Number(data.onHand)) ? Number(data.onHand) : nextOnHand;
        var reserved = Number.isFinite(Number(item && item.reserved)) ? Number(item.reserved) : 0;
        var savedAvailable =
          data && Number.isFinite(Number(data.available))
            ? Number(data.available)
            : Math.max(0, savedOnHand - reserved);

        item.onHand = savedOnHand;
        item.available = savedAvailable;
        input.value = String(savedOnHand);

        if (availableBadge) {
          availableBadge.textContent = String(savedAvailable);
          availableBadge.className =
            "inventory-count inventory-available-badge " + inventoryBadgeClass(savedAvailable);
        }
        if (updatedCell) {
          updatedCell.textContent = new Date().toLocaleDateString();
        }
        if (feedbackEl) {
          feedbackEl.className = "inventory-row-feedback inventory-row-feedback--ok";
          feedbackEl.textContent = "Saved";
          feedbackEl.hidden = false;
        }
        setLiveMessage(
          "Updated " + name + " to " + savedOnHand + " on hand (" + savedAvailable + " available)."
        );
      })
      .catch(function (err) {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        if (feedbackEl) {
          feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
          feedbackEl.textContent = failureMessage(err);
          feedbackEl.hidden = false;
        }
      })
      .finally(function () {
        if (renderSeq === fetchSeq) {
          saveBtn.disabled = false;
          input.disabled = false;
          saveBtn.textContent = "Save";
        }
      });
  }

  function fetchOrdersForScope(scope, options) {
    var silent = Boolean(options && options.silent);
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

    var primaryUrl =
      scope === "unfulfilled"
        ? "/api/unfulfilled-orders"
        : "/api/fulfillment/orders?scope=" + encodeURIComponent(scope);
    fetch(primaryUrl, fetchOpts)
      .then(function (res) {
        if (!res || seq !== fetchSeq || !readGitHubToken()) return null;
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
        if (scope === "all") {
          cachedOrders.all = orders;
        } else {
          cachedOrders.unfulfilled = orders;
        }
        updateToolbarAndSummary(scope, orders.length, truncated);
        if (!isOpen && silent) return;
        if (orders.length === 0) {
          container.innerHTML = scope === "all" ? EMPTY_ALL_ORDERS_STATE : EMPTY_UNFULFILLED_STATE;
          return;
        }
        container.innerHTML = "";
        orders.forEach(function (order) {
          container.appendChild(renderOrder(order, { showStatusBadge: scope === "all" }));
        });
        applyActiveFilter();
      })
      .catch(function (err) {
        if (seq !== fetchSeq || (err && err.name === "AbortError")) return;
        if (!readGitHubToken()) {
          updateBadgeUI(null, false);
          updateToolbarAndSummary(scope, null, false);
          if (isOpen) showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
          return;
        }
        if (silent && !isOpen) {
          updateBadgeUI(null, false);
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

  function fetchInventory() {
    abortActiveFetch();
    var seq = fetchSeq;
    isLoading = true;
    if (refreshBtn) refreshBtn.disabled = true;

    var fetchOpts = { headers: getAuthHeaders() };
    if (typeof AbortController === "function") {
      activeController = new AbortController();
      fetchOpts.signal = activeController.signal;
    }

    fetch("/api/fulfillment/inventory", fetchOpts)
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
        var items = Array.isArray(data.items) ? data.items : [];
        lastLoadedAt = new Date();
        updateToolbarAndSummary("inventory", items.length, false);
        renderInventoryTable(items);
        applyActiveFilter();
      })
      .catch(function (err) {
        if (seq !== fetchSeq || (err && err.name === "AbortError")) return;
        if (!readGitHubToken()) {
          updateBadgeUI(null, false);
          updateToolbarAndSummary("inventory", null, false);
          if (isOpen) showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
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
   * Entry point, and what "Check again" / "Refresh" / tab switches re-run.
   * No token means no request at all -- just the sign-in state.
   */
  function start() {
    var token = readGitHubToken();
    lastObservedToken = token;
    if (!token) {
      abortActiveFetch();
      showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
      return;
    }
    if (activeTab === "inventory") {
      container.innerHTML = '<div class="empty-state">Loading live inventory...</div>';
      fetchInventory();
    } else if (activeTab === "all") {
      container.innerHTML = '<div class="empty-state">Loading orders...</div>';
      fetchOrdersForScope("all", { silent: false });
    } else {
      container.innerHTML = '<div class="empty-state">Loading unfulfilled orders...</div>';
      fetchOrdersForScope("unfulfilled", { silent: false });
    }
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
      cachedOrders = { unfulfilled: [], all: [] };
      if (packingSlipEl) {
        packingSlipEl.hidden = true;
        packingSlipEl.innerHTML = "";
      }
      updateBadgeUI(null, false);
      updateToolbarAndSummary(activeTab, null, false);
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
      fetchOrdersForScope("unfulfilled", { silent: true });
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
      filterInput.addEventListener("input", applyActiveFilter);
    }

    if (exportCsvBtn) {
      exportCsvBtn.addEventListener("click", triggerCsvDownload);
    }

    for (var t = 0; t < tabButtons.length; t++) {
      (function (btn, index) {
        btn.addEventListener("click", function () {
          var next = btn.getAttribute("data-tab");
          if (next && next !== activeTab) {
            switchTab(next, false);
          }
        });
        btn.addEventListener("keydown", function (event) {
          if (!tabButtons.length) return;
          var targetIndex = -1;
          if (event.key === "ArrowRight") {
            targetIndex = (index + 1) % tabButtons.length;
          } else if (event.key === "ArrowLeft") {
            targetIndex = (index - 1 + tabButtons.length) % tabButtons.length;
          } else if (event.key === "Home") {
            targetIndex = 0;
          } else if (event.key === "End") {
            targetIndex = tabButtons.length - 1;
          }
          if (targetIndex !== -1) {
            event.preventDefault();
            var targetTab = tabButtons[targetIndex].getAttribute("data-tab");
            switchTab(targetTab, true);
          }
        });
      })(tabButtons[t], t);
    }

    for (var c = 0; c < chipButtons.length; c++) {
      (function (chip) {
        chip.addEventListener("click", function () {
          var nextFilter = chip.getAttribute("data-status-filter") || "all";
          activeStatusFilter = nextFilter;
          syncStatusChipUI();
          applyActiveFilter();
        });
      })(chipButtons[c]);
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
      fetchOrdersForScope("unfulfilled", { silent: true });
    }
  } else {
    start();
  }
})();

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
 * Content-Security-Policy (_headers) allows `script-src 'self'`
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

  const sharedFulfillment =
    (typeof window !== "undefined" && window.YL_ORDER_FULFILLMENT) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("../assets/js/order-fulfillment.js")
      : {});

  const CSV_HEADERS = [
    "Date",
    "Order ID",
    "Status",
    "Customer",
    "Items",
    "Total USD",
    "Tracking URL"
  ];

  const STATUS_LABELS = {
    shipped: "Mark Shipped",
    delivered: "Mark Delivered",
    fulfilled: "Mark Fulfilled"
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function safeHttpUrl(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!/^https?:\/\//i.test(trimmed)) return "";
    return typeof sharedFulfillment.safeHttpUrl === "function"
      ? sharedFulfillment.safeHttpUrl(trimmed)
      : "";
  }

  function timestampToDate(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  /**
   * Formats an order timestamp from D1. `orders.created` is stored in epoch
   * milliseconds (e.g. 1764200000000), while legacy or stubbed rows may carry
   * epoch seconds (e.g. 1764200000). Normalize both safely instead of blindly
   * multiplying milliseconds by 1000 into year 57,876.
   */
  function formatOrderDate(raw) {
    const d = timestampToDate(raw);
    return d ? d.toLocaleDateString() : "";
  }

  function formatOrderIsoDate(raw) {
    const d = timestampToDate(raw);
    if (!d) return "";
    return d.toISOString().slice(0, 10);
  }

  function formatOrderAmount(amountCents, currency) {
    const cents = Number(amountCents);
    if (!Number.isFinite(cents)) return "$?";
    const code =
      typeof currency === "string" && /^[a-zA-Z]{3}$/.test(currency.trim())
        ? currency.trim().toUpperCase()
        : "USD";
    return typeof sharedFulfillment.formatOrderAmount === "function"
      ? sharedFulfillment.formatOrderAmount(cents, code) || "$?"
      : "$" + (cents / 100).toFixed(2);
  }

  function formatUsdPlain(amountCents) {
    const cents = Number(amountCents);
    if (!Number.isFinite(cents)) return "";
    return (cents / 100).toFixed(2);
  }

  function shortOrderRef(sessionId) {
    return typeof sharedFulfillment.shortOrderRef === "function"
      ? sharedFulfillment.shortOrderRef(sessionId)
      : "";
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
    const s = String(status || "processing")
      .trim()
      .toLowerCase();
    return s || "processing";
  }

  function statusDisplayLabel(status) {
    const s = normalizeOrderStatus(status);
    if (s === "shipped") return "Shipped";
    if (s === "delivered") return "Delivered";
    if (s === "fulfilled") return "Fulfilled";
    if (s === "refunded") return "Refunded";
    if (s === "partially_refunded") return "Partially Refunded";
    if (s === "disputed" || s === "chargeback") return "Disputed";
    return "Processing";
  }

  function statusTone(status) {
    const s = normalizeOrderStatus(status);
    if (s === "shipped" || s === "delivered" || s === "fulfilled") return "shipped";
    if (s === "refunded" || s === "partially_refunded") return "refunded";
    if (s === "disputed" || s === "chargeback") return "disputed";
    return "processing";
  }

  function matchesStatusFilter(status, filter) {
    const f = String(filter || "all")
      .trim()
      .toLowerCase();
    if (!f || f === "all") return true;
    const tone = statusTone(status);
    return tone === f;
  }

  /**
   * Parses line items from an order returned by `/api/fulfillment/orders` or
   * `/api/unfulfilled-orders` (both route to `handleUnfulfilledOrders` and
   * return `order.line_items_json`). Also accepts a pre-parsed `order.items`
   * array when supplied by callers or test fixtures.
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
      const parsed = JSON.parse(order.line_items_json);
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
    const lines = [];
    if (addr.line1) lines.push(String(addr.line1).trim());
    if (addr.line2) lines.push(String(addr.line2).trim());
    const cityState = [];
    if (addr.city) cityState.push(String(addr.city).trim());
    if (addr.state) cityState.push(String(addr.state).trim());
    let locality = cityState.join(", ");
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
    let str = value == null ? "" : String(value);
    if (/^[\t\r=+\-@]/.test(str) || /^[ ]+[=+\-@]/.test(str)) {
      str = "'" + str;
    }
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function formatItemsForCsv(order) {
    const parsed = parseOrderItems(order);
    if (!parsed.ok || !parsed.items.length) return "";
    return parsed.items
      .map((item) => {
        const qty = Number(item && item.quantity);
        const qtyStr = Number.isFinite(qty) && qty > 0 ? String(Math.round(qty)) + "x " : "";
        const name = item && item.name != null ? String(item.name).trim() : "Item";
        const variant =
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
    const list = Array.isArray(orders) ? orders : [];
    const rows = [CSV_HEADERS.map(sanitizeCsvCell).join(",")];
    for (let i = 0; i < list.length; i++) {
      const order = list[i] || {};
      const email = orderEmail(order);
      const name = orderCustomerName(order);
      const customer = name && email ? name + " <" + email + ">" : name || email || "";
      const row = [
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
    const safeOrder = order && typeof order === "object" ? order : {};
    const sessionId = String(safeOrder.session_id || "").trim();
    const shortId = shortOrderRef(sessionId) || String(safeOrder.payment_intent || "Order");
    const date = formatOrderDate(safeOrder.created) || "—";
    const email = orderEmail(safeOrder);
    const customerName = orderCustomerName(safeOrder);
    const pickupMarket =
      typeof safeOrder.pickup_market === "string" ? safeOrder.pickup_market.trim() : "";
    const shippingAddress = formatShippingAddress(safeOrder.shipping_address);
    const giftNote = typeof safeOrder.gift_note === "string" ? safeOrder.gift_note.trim() : "";
    const parsed = parseOrderItems(safeOrder);
    const items = parsed.ok ? parsed.items : [];
    let totalUnits = 0;

    const rowsHtml = items.length
      ? items
          .map((item) => {
            const name = escapeHtml(item && item.name != null ? item.name : "Item");
            const variant =
              item && item.variant && String(item.variant).trim()
                ? escapeHtml(String(item.variant).trim())
                : "—";
            const qty = Number(item && item.quantity);
            const qtyNum = Number.isFinite(qty) && qty > 0 ? Math.round(qty) : 1;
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

    const badgeText = pickupMarket ? "Local Pickup · " + pickupMarket : "Ship to Customer";
    let destinationHtml;
    if (pickupMarket) {
      destinationHtml = "<p><strong>Pickup market:</strong> " + escapeHtml(pickupMarket) + "</p>";
    } else if (shippingAddress) {
      destinationHtml = "<p>" + escapeHtml(shippingAddress).replace(/\n/g, "<br />") + "</p>";
    } else {
      destinationHtml = "<p>See Stripe order details for shipping address.</p>";
    }

    const giftHtml = giftNote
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

  function extractInventoryPayload(data) {
    let items = [];
    if (data && Array.isArray(data.inventory)) {
      items = data.inventory;
    } else if (data && Array.isArray(data.items)) {
      items = data.items;
    }
    const restockSummary = data && Array.isArray(data.restockSummary) ? data.restockSummary : [];
    return { items, restockSummary };
  }

  function matchesInventoryFilter(item, filter) {
    const f = String(filter || "all").toLowerCase();
    if (f === "all") return true;
    const available = Number.isFinite(Number(item && item.available))
      ? Math.max(0, Math.round(Number(item.available)))
      : 0;
    const waiting = Number.isFinite(Number(item && item.restockWaiting))
      ? Math.max(0, Math.round(Number(item.restockWaiting)))
      : 0;
    if (f === "out") return available <= 0;
    if (f === "low") return available <= 5;
    if (f === "waitlist") return waiting > 0;
    return true;
  }

  function sortInventoryItems(items, lowStockFirst) {
    const copy = Array.isArray(items) ? items.slice() : [];
    copy.sort((a, b) => {
      if (lowStockFirst) {
        const availA = Number.isFinite(Number(a && a.available)) ? Number(a.available) : 0;
        const availB = Number.isFinite(Number(b && b.available)) ? Number(b.available) : 0;
        if (availA !== availB) return availA - availB;
        const waitA = Number.isFinite(Number(a && a.restockWaiting)) ? Number(a.restockWaiting) : 0;
        const waitB = Number.isFinite(Number(b && b.restockWaiting)) ? Number(b.restockWaiting) : 0;
        if (waitA !== waitB) return waitB - waitA;
      }
      const nameA = String((a && (a.name || a.productId)) || "").toLowerCase();
      const nameB = String((b && (b.name || b.productId)) || "").toLowerCase();
      return nameA.localeCompare(nameB);
    });
    return copy;
  }

  function clampStockDelta(currentValue, delta) {
    const parsed = Number(currentValue);
    const base = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
    const step = Number.isFinite(Number(delta)) ? Math.round(Number(delta)) : 0;
    return Math.min(10000, Math.max(0, base + step));
  }

  function buildMarketPrepSheetHtml(items, options) {
    const opts = options || {};
    const sorted = sortInventoryItems(items, true);
    const printedDate =
      typeof opts.dateLabel === "string" && opts.dateLabel
        ? opts.dateLabel
        : new Date().toLocaleDateString();
    let lowCount = 0;
    let waitlistTotal = 0;
    for (let i = 0; i < sorted.length; i++) {
      const av = Number.isFinite(Number(sorted[i] && sorted[i].available))
        ? Math.max(0, Math.round(Number(sorted[i].available)))
        : 0;
      const wt = Number.isFinite(Number(sorted[i] && sorted[i].restockWaiting))
        ? Math.max(0, Math.round(Number(sorted[i].restockWaiting)))
        : 0;
      if (av <= 5) lowCount += 1;
      waitlistTotal += wt;
    }

    const rowsHtml = sorted
      .map((item) => {
        const name = String((item && (item.name || item.productId)) || "Product");
        const available = Number.isFinite(Number(item && item.available))
          ? Math.max(0, Math.round(Number(item.available)))
          : 0;
        const waiting = Number.isFinite(Number(item && item.restockWaiting))
          ? Math.max(0, Math.round(Number(item.restockWaiting)))
          : 0;
        const statusTag = available === 0 ? "SOLD OUT" : available <= 5 ? "LOW" : "OK";
        return (
          "<tr>" +
          "<td><strong>" +
          escapeHtml(name) +
          "</strong></td>" +
          "<td>" +
          escapeHtml(String(available) + " (" + statusTag + ")") +
          "</td>" +
          "<td>" +
          escapeHtml(waiting > 0 ? waiting + " waiting" : "—") +
          "</td>" +
          "<td></td>" +
          "<td></td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<header class="slip-header">' +
      "<div>" +
      '<h1 class="slip-brand">Y&#039;allternative Living</h1>' +
      '<p class="slip-subtitle">Market-Day Prep &amp; Restock Checklist</p>' +
      "</div>" +
      '<div class="slip-badge">' +
      escapeHtml(printedDate) +
      "</div>" +
      "</header>" +
      '<div class="slip-meta">' +
      '<div class="slip-meta-block">' +
      "<h2>Summary</h2>" +
      "<p><strong>Tracked Products:</strong> " +
      escapeHtml(String(sorted.length)) +
      "</p>" +
      "<p><strong>Low / Sold Out (&le;5):</strong> " +
      escapeHtml(String(lowCount)) +
      "</p>" +
      "<p><strong>Waitlisted Shoppers:</strong> " +
      escapeHtml(String(waitlistTotal)) +
      "</p>" +
      "</div>" +
      "</div>" +
      '<table class="slip-table slip-table--prep">' +
      "<thead><tr><th>Product</th><th>Available</th><th>Waitlist</th><th>Pack Qty</th><th>Notes</th></tr></thead>" +
      "<tbody>" +
      rowsHtml +
      "</tbody>" +
      "</table>" +
      '<footer class="slip-footer">' +
      "<p>Sorted lowest stock first &middot; Update counts after market in yallternativeliving.com/admin</p>" +
      "</footer>"
    );
  }

  function stripControlChars(value) {
    const str = String(value ?? "");
    // eslint-disable-next-line no-control-regex
    return str.replace(/[\x00-\x1F\x7F]+/g, " ").trim();
  }

  function easternTodayIso(nowMs) {
    const d = typeof nowMs === "number" && Number.isFinite(nowMs) ? new Date(nowMs) : new Date();
    try {
      const formatted = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(d);
      if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
    } catch (e) {
      /* Fallback to UTC ISO date when Intl timeZone data is unavailable */
    }
    return d.toISOString().slice(0, 10);
  }

  function buildMarketSocialPost(eventsData, todayIso) {
    const today =
      typeof todayIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(todayIso)
        ? todayIso
        : easternTodayIso();
    const rawUpcoming = eventsData && Array.isArray(eventsData.upcoming) ? eventsData.upcoming : [];
    const rawWorkshops =
      eventsData && Array.isArray(eventsData.workshops) ? eventsData.workshops : [];

    const seen = {};
    const combined = [];
    rawUpcoming.concat(rawWorkshops).forEach((ev) => {
      if (!ev || typeof ev !== "object") return;
      const dateStr = String(ev.date || "").slice(0, 10);
      const endStr = String(ev.endDate || ev.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || endStr < today) return;
      const key = String(ev.id || ev.name + "|" + dateStr);
      if (seen[key]) return;
      seen[key] = true;
      combined.push(ev);
    });

    combined.sort((a, b) => {
      return String(a.date || "").localeCompare(String(b.date || ""));
    });

    if (!combined.length) {
      return { count: 0, text: "" };
    }

    const lines = [
      "Come see Y'allternative Living in person! Here's where you can find our handmade small-batch self-care, salves, soaks & gifts:",
      ""
    ];

    combined.forEach((ev) => {
      const emoji = stripControlChars(ev.emoji || "✨");
      const name = stripControlChars(ev.name || "Pop-Up Market");
      const when = stripControlChars(ev.dateLabel || ev.date || "");
      const whereParts = [ev.venue, ev.address, ev.location].map(stripControlChars).filter(Boolean);
      lines.push(emoji + " " + name);
      if (when) lines.push("📅 " + when);
      if (whereParts.length) lines.push("📍 " + whereParts.join(" · "));
      const ticketLink = safeHttpUrl(ev.ticketUrl || ev.url || "");
      if (ticketLink) {
        lines.push((ev.ticketUrl ? "🎟️ Tickets: " : "🔗 Info: ") + ticketLink);
      }
      lines.push("");
    });

    lines.push("Full calendar & details: https://yallternativeliving.com/events.html");
    lines.push("#YallternativeLiving #ShopSmall #SmallBatch #UpstateSC #HandmadeWithLove");

    return { count: combined.length, text: lines.join("\n") };
  }

  function inventoryStatusLabel(available) {
    const n = Number(available);
    if (!Number.isFinite(n) || n <= 0) return "Sold out";
    if (n <= 5) return "Low";
    return "In stock";
  }

  function formatInventoryAvailableBadge(available) {
    const n = Number.isFinite(Number(available)) ? Math.max(0, Math.round(Number(available))) : 0;
    return String(n) + " · " + inventoryStatusLabel(n);
  }

  const exportedHelpers = {
    CSV_HEADERS,
    escapeHtml,
    safeHttpUrl,
    formatOrderDate,
    formatOrderIsoDate,
    formatOrderAmount,
    formatUsdPlain,
    shortOrderRef,
    orderEmail,
    normalizeOrderStatus,
    statusDisplayLabel,
    statusTone,
    matchesStatusFilter,
    parseOrderItems,
    formatShippingAddress,
    sanitizeCsvCell,
    ordersToCsv,
    buildPackingSlipHtml,
    extractInventoryPayload,
    matchesInventoryFilter,
    sortInventoryItems,
    clampStockDelta,
    inventoryStatusLabel,
    formatInventoryAvailableBadge,
    buildMarketPrepSheetHtml,
    easternTodayIso,
    buildMarketSocialPost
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

  const container = document.getElementById("app");
  if (!container) return;

  const workspace = document.getElementById("fulfillment-workspace");
  const toggleBtn = document.getElementById("fulfillment-toggle");
  const badgeEl = document.getElementById("fulfillment-badge");
  const summaryEl = document.getElementById("fulfillment-workspace-summary");
  const refreshBtn = document.getElementById("fulfillment-refresh");
  const closeBtn = document.getElementById("fulfillment-close");
  const liveEl = document.getElementById("fulfillment-status-live");
  const filterBar = document.getElementById("fulfillment-filter-bar");
  const filterInput = document.getElementById("fulfillment-filter");
  const filterCountEl = document.getElementById("fulfillment-filter-count");
  const statusChipsWrap = document.getElementById("fulfillment-status-chips");
  const inventoryChipsWrap = document.getElementById("inventory-filter-chips");
  const inventorySortLowBtn = document.getElementById("inventory-sort-low");
  const inventoryPrintPrepBtn = document.getElementById("inventory-print-prep");
  const copyMarketsBtn = document.getElementById("fulfillment-copy-markets");
  const actionsMenuEl = document.getElementById("fulfillment-actions-menu");
  const moreMenuBtn = document.getElementById("fulfillment-more-btn");
  const secondaryActionsEl = document.getElementById("fulfillment-secondary-actions");
  const exportCsvBtn = document.getElementById("fulfillment-export-csv");
  const packingSlipEl = document.getElementById("packing-slip-sheet");
  const tabButtons = workspace ? Array.from(workspace.querySelectorAll('[role="tab"]')) : [];
  const chipButtons = statusChipsWrap
    ? Array.from(statusChipsWrap.querySelectorAll("[data-status-filter]"))
    : [];
  const inventoryChipButtons = inventoryChipsWrap
    ? Array.from(inventoryChipsWrap.querySelectorAll("[data-inventory-filter]"))
    : [];

  const adminSession = window.YL_ADMIN_SESSION || null;

  const SIGN_IN_LINK =
    '<a href="/admin/" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-close>Go to CMS Sign-In</a>';

  const SIGN_IN_AGAIN_BUTTON =
    '<button type="button" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-reset-session="expired">Sign In Again</button>';

  const SWITCH_ACCOUNT_BUTTON =
    '<button type="button" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-reset-session="forbidden">Switch Account / Sign In</button>';

  const EMPTY_UNFULFILLED_STATE =
    '<div class="empty-state" tabindex="-1"><h2>All caught up!</h2>' +
    "<p>There are no orders waiting to be fulfilled.</p></div>";

  const EMPTY_ALL_ORDERS_STATE =
    '<div class="empty-state" tabindex="-1"><h2>No orders yet</h2>' +
    "<p>Completed storefront orders will appear here once they arrive.</p></div>";

  const EMPTY_INVENTORY_STATE =
    '<div class="empty-state" tabindex="-1"><h2>No tracked inventory items</h2>' +
    "<p>Products with stock counts configured will appear here.</p></div>";

  // Plain-English copy: a shop owner reads this page, not a developer. The
  // Worker's own {error} text is developer-facing, so these replace it for the
  // statuses we understand (401 / 403 / 429).
  const SIGNED_OUT_HEADING = "Sign in to view orders";
  const SIGNED_OUT_TEXT =
    "Orders & Fulfillment uses the same GitHub sign-in as the CMS. " +
    "Sign in at /admin/, then open this panel or click Check again.";

  const EXPIRED_HEADING = "Your sign-in has expired";
  const EXPIRED_TEXT =
    "Your GitHub sign-in has expired or you have been signed out. " +
    "Sign in to the CMS again, then come back to this panel.";

  const NO_ACCESS_HEADING = "This account cannot manage orders";
  const NO_ACCESS_TEXT =
    "This GitHub account does not have permission to manage this shop's orders. " +
    "Sign in with the GitHub account that owns the shop, then try again.";

  const BUSY_TEXT = "That was a lot of requests at once. Wait about a minute, then try again.";

  const GENERIC_TEXT = "Something went wrong. Please try again.";

  const TRACKING_HINT_ERROR =
    "Paste the full tracking link starting with https:// (not just a bare tracking number), or leave it blank.";

  const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  let isOpen = false;
  let activeTab = "unfulfilled";
  let activeStatusFilter = "all";
  let cardErrorSeq = 0;
  let inventoryFeedbackSeq = 0;
  let activeInventoryFilter = "all";
  let sortInventoryLowFirst = false;
  let pendingCount = null;
  let pendingTruncated = false;
  let lastObservedToken = null;
  let isLoading = false;
  let lastLoadedAt = null;
  let cachedOrders = { unfulfilled: [], all: [] };
  let cachedInventory = { items: [], restockSummary: [] };
  // Monotonic generation counter + AbortController so stale in-flight fetches
  // or pending card-removal timers can never overwrite a newer Refresh or
  // re-paint customer PII after sign-out.
  let fetchSeq = 0;
  let activeController = null;
  let activePrintCleanup = null;
  let previousFocusEl = null;
  let inertNodes = [];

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
    return adminSession ? adminSession.readSveltiaToken() : null;
  }

  function notifyAdminSessionExpired(status, token) {
    if (status !== 401 || !adminSession) return;
    adminSession.notifySessionExpired({
      source: "fulfillment",
      status: 401,
      token: token || ""
    });
  }

  function wipeWorkspacePii() {
    abortActiveFetch();
    lastLoadedAt = null;
    cachedOrders = { unfulfilled: [], all: [] };
    cachedInventory = { items: [], restockSummary: [] };
    if (typeof activePrintCleanup === "function") {
      activePrintCleanup();
    }
    if (packingSlipEl) {
      packingSlipEl.hidden = true;
      packingSlipEl.innerHTML = "";
    }
    updateBadgeUI(null, false);
    updateToolbarAndSummary(activeTab, null, false);
    setLiveMessage("");
    container.innerHTML = "";
  }

  function handleSessionReset() {
    if (adminSession) {
      adminSession.resetSessionAndReload({ beforeReload: wipeWorkspacePii });
      return;
    }
    wipeWorkspacePii();
  }

  /**
   * Builds the request headers. The token is read at CALL time, not once at
   * load time, so signing in from another tab or Sveltia's login screen is
   * picked up immediately without reloading.
   */
  function getAuthHeaders(extra) {
    const token = readGitHubToken();
    const headers = { Authorization: "Bearer " + (token || "") };
    if (extra) {
      Object.keys(extra).forEach((key) => {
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
    const suffix = updatedSuffixText();
    const validCount = typeof count === "number" && count >= 0 ? count : null;

    if (tab === "unfulfilled") {
      updateBadgeUI(validCount, truncated);
    }

    if (statusChipsWrap) {
      statusChipsWrap.hidden = tab !== "all" || validCount === null;
    }
    if (inventoryChipsWrap) {
      inventoryChipsWrap.hidden = tab !== "inventory" || validCount === null;
    }
    if (inventoryPrintPrepBtn) {
      inventoryPrintPrepBtn.hidden = tab !== "inventory" || validCount === null || validCount === 0;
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
      let showBar = false;
      if (validCount !== null) {
        if (tab === "all" || tab === "inventory") {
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
    const parts = [
      emailText,
      orderCustomerName(order),
      shortId,
      sessionId,
      statusDisplayLabel(order && order.status)
    ];
    if (order && order.pickup_market) parts.push(String(order.pickup_market));
    const parsed = parseOrderItems(order);
    if (parsed.ok) {
      for (let i = 0; i < parsed.items.length; i++) {
        const item = parsed.items[i];
        if (item && item.name) parts.push(String(item.name));
        if (item && item.variant) parts.push(String(item.variant));
      }
    }
    return parts.filter(Boolean).join(" ");
  }

  function getFilteredAllOrders() {
    const list = cachedOrders.all || [];
    const q = filterInput ? filterInput.value.trim().toLowerCase() : "";
    return list.filter((order) => {
      if (!matchesStatusFilter(order && order.status, activeStatusFilter)) return false;
      if (!q) return true;
      const sessionId = String((order && order.session_id) || "");
      const shortId = shortOrderRef(sessionId);
      const emailText = orderEmail(order) || "(unknown)";
      return orderSearchText(order, emailText, shortId, sessionId).toLowerCase().includes(q);
    });
  }

  function applyActiveFilter() {
    if (!container) return;
    const q = filterInput ? filterInput.value.trim().toLowerCase() : "";

    if (activeTab === "inventory") {
      const rows = container.querySelectorAll(".inventory-row");
      let visibleRows = 0;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const rowHay = (row.getAttribute("data-search") || "").toLowerCase();
        const rowAvail = Number(row.getAttribute("data-available") || "0");
        const rowWait = Number(row.getAttribute("data-waitlist") || "0");
        const filterOk = matchesInventoryFilter(
          { available: rowAvail, restockWaiting: rowWait },
          activeInventoryFilter
        );
        const textOkInv = !q || rowHay.includes(q);
        const rowMatch = filterOk && textOkInv;
        row.hidden = !rowMatch;
        if (rowMatch) visibleRows += 1;
      }
      let emptyInvEl = container.querySelector(".fulfillment-filter-empty");
      const invFilterActive = Boolean(q || activeInventoryFilter !== "all");
      if (invFilterActive && rows.length > 0 && visibleRows === 0) {
        if (!emptyInvEl) {
          emptyInvEl = document.createElement("div");
          emptyInvEl.className = "empty-state fulfillment-filter-empty";
          emptyInvEl.setAttribute("tabindex", "-1");
          emptyInvEl.innerHTML =
            "<h2>No matching products</h2><p>Try clearing the filter or searching another name.</p>";
          container.appendChild(emptyInvEl);
        }
      } else if (emptyInvEl) {
        emptyInvEl.remove();
      }
      if (filterCountEl) {
        filterCountEl.textContent = invFilterActive
          ? "Showing " + visibleRows + " of " + rows.length
          : "";
      }
      return;
    }

    const cards = container.querySelectorAll(".card");
    let visible = 0;
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const hay = (card.getAttribute("data-search") || "").toLowerCase();
      const cardStatus = card.getAttribute("data-status") || "processing";
      const statusOk = activeTab !== "all" || matchesStatusFilter(cardStatus, activeStatusFilter);
      const textOk = !q || hay.includes(q);
      const match = statusOk && textOk;
      card.hidden = !match;
      if (match) visible += 1;
    }

    let emptyFilterEl = container.querySelector(".fulfillment-filter-empty");
    const filterActive = Boolean(q || (activeTab === "all" && activeStatusFilter !== "all"));
    if (filterActive && cards.length > 0 && visible === 0) {
      if (!emptyFilterEl) {
        emptyFilterEl = document.createElement("div");
        emptyFilterEl.className = "empty-state fulfillment-filter-empty";
        emptyFilterEl.setAttribute("tabindex", "-1");
        emptyFilterEl.innerHTML =
          "<h2>No matching orders</h2><p>Try a different status filter, email, product name, or order ref.</p>";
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
      const url = new URL(window.location.href);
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

  function syncInertBackgroundChildren() {
    if (!isOpen || !workspace || !document.body) return;
    const children = document.body.children;
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (
        el === workspace ||
        el === packingSlipEl ||
        el.tagName === "SCRIPT" ||
        el.tagName === "STYLE"
      ) {
        continue;
      }
      let alreadyTracked = false;
      for (let k = 0; k < inertNodes.length; k++) {
        if (inertNodes[k].el === el) {
          alreadyTracked = true;
          break;
        }
      }
      if (alreadyTracked) continue;
      inertNodes.push({
        el,
        hadInert: Boolean(el.inert),
        prevAriaHidden: el.getAttribute("aria-hidden")
      });
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
    }
  }

  function setBackgroundInert(makeInert) {
    if (!workspace || !document.body) return;
    if (makeInert) {
      inertNodes = [];
      syncInertBackgroundChildren();
    } else {
      for (let j = 0; j < inertNodes.length; j++) {
        const item = inertNodes[j];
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
      const style = window.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    } catch (e) {
      /* ignore */
    }
    return el.getClientRects().length > 0;
  }

  function getWorkspaceFocusables() {
    if (!workspace) return [];
    const all = workspace.querySelectorAll(FOCUSABLE_SELECTOR);
    const visible = [];
    for (let i = 0; i < all.length; i++) {
      if (isElementVisible(all[i])) visible.push(all[i]);
    }
    return visible;
  }

  function syncTabUI() {
    for (let i = 0; i < tabButtons.length; i++) {
      const btn = tabButtons[i];
      const selected = btn.getAttribute("data-tab") === activeTab;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.setAttribute("tabindex", selected ? "0" : "-1");
      if (selected && container && btn.id) {
        container.setAttribute("aria-labelledby", btn.id);
      }
    }
  }

  function syncStatusChipUI() {
    for (let i = 0; i < chipButtons.length; i++) {
      const chip = chipButtons[i];
      const isCurrent = chip.getAttribute("data-status-filter") === activeStatusFilter;
      chip.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }
  }

  function isHeaderMenuOpen() {
    return Boolean(actionsMenuEl && actionsMenuEl.classList.contains("is-open"));
  }

  function setHeaderMenuOpen(open, restoreFocus) {
    if (!actionsMenuEl || !moreMenuBtn) return;
    const next = Boolean(open);
    actionsMenuEl.classList.toggle("is-open", next);
    moreMenuBtn.setAttribute("aria-expanded", next ? "true" : "false");
    if (!next && restoreFocus && isElementVisible(moreMenuBtn)) {
      moreMenuBtn.focus();
    }
  }

  function switchTab(nextTab, shouldFocus) {
    if (nextTab !== "unfulfilled" && nextTab !== "all" && nextTab !== "inventory") {
      return;
    }
    if (nextTab === activeTab && !shouldFocus) return;
    setHeaderMenuOpen(false, false);
    activeTab = nextTab;
    if (filterInput) filterInput.value = "";
    if (filterCountEl) filterCountEl.textContent = "";
    setLiveMessage("");
    syncTabUI();
    if (shouldFocus) {
      for (let i = 0; i < tabButtons.length; i++) {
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
    setHeaderMenuOpen(false, false);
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
    const retry = document.getElementById("retry-btn");
    if (retry) retry.addEventListener("click", handler);
  }

  function wireCloseLinks(root) {
    if (!root || !workspace) return;
    const closers = root.querySelectorAll("[data-fulfillment-close]");
    for (let i = 0; i < closers.length; i++) {
      closers[i].addEventListener("click", (event) => {
        event.preventDefault();
        closeWorkspace();
      });
    }
  }

  function wireSessionResetButtons(root) {
    if (!root) return;
    const buttons = root.querySelectorAll("[data-fulfillment-reset-session]");
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", (event) => {
        event.preventDefault();
        handleSessionReset();
      });
    }
  }

  /**
   * Renders the signed-out, expired (401), or wrong-account (403) state.
   * Signed-out simply closes the modal to reveal Sveltia's login screen underneath;
   * expired (401) and forbidden (403) wipe PII, clear the stale token, and reload /admin/.
   */
  function showSignInNeeded(heading, message, options) {
    const mode = (options && options.mode) || "signed-out";
    let primaryAction = SIGN_IN_LINK;
    if (mode === "expired") {
      primaryAction = SIGN_IN_AGAIN_BUTTON;
    } else if (mode === "forbidden") {
      primaryAction = SWITCH_ACCOUNT_BUTTON;
    }
    updateBadgeUI(null, false);
    updateToolbarAndSummary(activeTab, null, false);
    container.innerHTML =
      '<div class="empty-state" tabindex="-1"><h2>' +
      escapeHtml(heading) +
      "</h2><p>" +
      escapeHtml(message) +
      '</p><div class="empty-state__actions">' +
      primaryAction +
      '<button type="button" id="retry-btn" class="btn-retry">Check again</button>' +
      "</div></div>";
    wireRetry(start);
    if (mode === "signed-out") {
      wireCloseLinks(container);
    } else {
      wireSessionResetButtons(container);
    }
  }

  function showError(message) {
    container.innerHTML =
      '<div class="error-msg" role="alert"><span>Error: ' +
      escapeHtml(message) +
      '</span><button type="button" id="retry-btn" class="btn-retry">Retry</button></div>';
    wireRetry(start);
  }

  /** Reads the Worker's `{error}` body, keeping the status and parsed payload for callers. */
  function errorFrom(res) {
    return res
      .json()
      .catch(() => {
        return {};
      })
      .then((data) => {
        const message =
          data && data.error ? String(data.error) : "Request failed (" + res.status + ")";
        const err = new Error(message);
        err.status = res.status;
        err.data = data && typeof data === "object" ? data : {};
        return err;
      });
  }

  /**
   * Renders whatever went wrong. 401 (no/expired/rejected token) and 403 (valid
   * token, but no push access to the shop repo) get the sign-in state; 429 and
   * everything else (503 included) get the error box with Retry.
   */
  function showFailure(err) {
    const status = err && err.status;
    if (status === 401) {
      notifyAdminSessionExpired(401, readGitHubToken());
      showSignInNeeded(EXPIRED_HEADING, EXPIRED_TEXT, { mode: "expired" });
    } else if (status === 403) {
      showSignInNeeded(NO_ACCESS_HEADING, NO_ACCESS_TEXT, { mode: "forbidden" });
    } else if (status === 429) {
      showError(BUSY_TEXT);
    } else {
      showError(err && err.message ? err.message : GENERIC_TEXT);
    }
  }

  /** The same mapping, worded for inline per-card feedback. */
  function failureMessage(err) {
    const status = err && err.status;
    if (status === 401) return EXPIRED_TEXT;
    if (status === 403) return NO_ACCESS_TEXT;
    if (status === 429) return BUSY_TEXT;
    return err && err.message ? err.message : GENERIC_TEXT;
  }

  /**
   * Renders an inline mutation error (order status update or live inventory save).
   * For 401/403 responses, includes an actionable session recovery button that
   * clears the stale token and reloads /admin/, and notifies Publish Now on 401.
   */
  function renderInlineFailure(targetEl, err) {
    if (!targetEl) return;
    const status = err && err.status;
    targetEl.textContent = "";
    const msgSpan = document.createElement("span");
    msgSpan.className = "fulfillment-inline-error-text";
    msgSpan.textContent = failureMessage(err);
    targetEl.appendChild(msgSpan);
    if (status === 401 || status === 403) {
      if (status === 401) {
        notifyAdminSessionExpired(401, readGitHubToken());
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fulfillment-btn fulfillment-btn--primary fulfillment-inline-recovery-btn";
      btn.setAttribute("data-fulfillment-reset-session", status === 403 ? "forbidden" : "expired");
      btn.textContent = status === 403 ? "Switch Account / Sign In" : "Sign In Again";
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        handleSessionReset();
      });
      targetEl.appendChild(btn);
    }
    targetEl.hidden = false;
  }

  function itemsHtml(order) {
    const parsed = parseOrderItems(order);
    if (!parsed.ok) return "<li><em>Could not parse items</em></li>";
    if (!parsed.items.length) return "<li><em>No line items recorded</em></li>";
    return parsed.items
      .map((item) => {
        const name = escapeHtml(item && item.name != null ? item.name : "");
        const variant = item && item.variant ? " (" + escapeHtml(item.variant) + ")" : "";
        const qty = Number(item && item.quantity);
        const qtyText = Number.isFinite(qty) ? escapeHtml(String(qty)) : "?";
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
        () => {
          return true;
        },
        () => {
          return false;
        }
      );
    }
    return Promise.resolve(false);
  }

  function printSheetHtml(html) {
    if (!packingSlipEl || !html) return;
    if (typeof activePrintCleanup === "function") {
      activePrintCleanup();
    }
    packingSlipEl.innerHTML = html;
    packingSlipEl.hidden = false;

    let cleaned = false;
    let printMediaQuery = null;
    let mediaListenerAttached = false;

    function onPrintMediaChange(event) {
      if (event && !event.matches) {
        cleanup();
      }
    }

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (activePrintCleanup === cleanup) {
        activePrintCleanup = null;
      }
      packingSlipEl.hidden = true;
      packingSlipEl.innerHTML = "";
      window.removeEventListener("afterprint", cleanup);
      window.removeEventListener("pagehide", cleanup);
      if (printMediaQuery && mediaListenerAttached) {
        mediaListenerAttached = false;
        if (typeof printMediaQuery.removeEventListener === "function") {
          printMediaQuery.removeEventListener("change", onPrintMediaChange);
        }
      }
    }

    activePrintCleanup = cleanup;
    window.addEventListener("afterprint", cleanup);
    window.addEventListener("pagehide", cleanup);
    if (typeof window.matchMedia === "function") {
      try {
        printMediaQuery = window.matchMedia("print");
        if (typeof printMediaQuery?.addEventListener === "function") {
          printMediaQuery.addEventListener("change", onPrintMediaChange);
          mediaListenerAttached = true;
        }
      } catch (e) {
        printMediaQuery = null;
      }
    }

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

  function printPackingSlip(order) {
    printSheetHtml(buildPackingSlipHtml(order));
  }

  function triggerCsvDownload() {
    const rows = getFilteredAllOrders();
    if (!rows.length) return;
    const csv = ordersToCsv(rows);
    const today = new Date().toISOString().slice(0, 10);
    const filename = "yallternative-orders-" + today + ".csv";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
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

  function holdRequestLabel(changeRequest) {
    const cr = changeRequest && typeof changeRequest === "object" ? changeRequest : {};
    if (cr.request_type === "cancel_order") return "Cancellation requested";
    if (cr.request_type === "edit_address") return "Address update requested";
    if (cr.request_type === "transfer_seat") return "Seat transfer requested";
    return "Change requested";
  }

  function syncCachedOrderHold(sessionId, held, changeRequest) {
    if (!sessionId) return;
    ["unfulfilled", "all"].forEach((bucket) => {
      const list = cachedOrders[bucket];
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].session_id || "") === sessionId) {
          list[i].fulfillment_hold = Boolean(held);
          list[i].change_request = held ? changeRequest || null : null;
        }
      }
    });
  }

  function setFormHoldLocked(form, locked) {
    if (!form) return;
    const isLocked = Boolean(locked);
    const trackingInput = form.querySelector('input[name="tracking"]');
    const select = form.querySelector('select[name="status"]');
    const submitBtn = form.querySelector('button[type="submit"]');
    if (trackingInput) trackingInput.disabled = isLocked;
    if (select) select.disabled = isLocked;
    if (submitBtn) submitBtn.disabled = isLocked;
    if (form.classList) {
      form.classList.toggle("fulfillment-form--held", isLocked);
    }
    if (isLocked) {
      form.setAttribute("aria-disabled", "true");
    } else {
      form.removeAttribute("aria-disabled");
    }
  }

  function buildHoldBannerElement(order, sessionId, card, form, cardError) {
    const cr =
      order && order.change_request && typeof order.change_request === "object"
        ? order.change_request
        : {};
    const crId = cr.id ? String(cr.id) : "";
    const crLabel = holdRequestLabel(cr);
    const crRef = crId ? " (" + escapeHtml(crId) + ")" : "";

    const banner = document.createElement("div");
    banner.className = "order-gift-note order-fulfillment-hold";
    banner.setAttribute("role", "status");

    const actionsHtml = crId
      ? '<div class="order-hold-actions">' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--primary order-hold-btn" data-hold-action="resolved">Mark Resolved</button>' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--ghost order-hold-btn" data-hold-action="rejected">Decline Request</button>' +
        "</div>" +
        '<div class="order-hold-confirm" hidden>' +
        '<span class="order-hold-confirm-text"></span>' +
        '<div class="order-hold-confirm-buttons">' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--primary order-hold-confirm-btn">Confirm</button>' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--ghost order-hold-cancel-btn">Cancel</button>' +
        "</div>" +
        "</div>"
      : "";

    const isSeatTransfer = cr.request_type === "transfer_seat";
    banner.innerHTML =
      '<div class="order-hold-message">' +
      (isSeatTransfer
        ? "<strong>WORKSHOP SEAT TRANSFER:</strong> " +
          escapeHtml(crLabel) +
          crRef +
          " &mdash; check your inbox to update the attendee roster before marking fulfilled."
        : "<strong>HOLD SHIPMENT:</strong> " +
          escapeHtml(crLabel) +
          crRef +
          " &mdash; check your inbox before packing or printing a label.") +
      "</div>" +
      actionsHtml;

    if (!crId) return banner;

    const actionsWrap = banner.querySelector(".order-hold-actions");
    const confirmWrap = banner.querySelector(".order-hold-confirm");
    const confirmText = banner.querySelector(".order-hold-confirm-text");
    const confirmBtn = banner.querySelector(".order-hold-confirm-btn");
    const cancelBtn = banner.querySelector(".order-hold-cancel-btn");
    const actionBtns = banner.querySelectorAll(".order-hold-btn");
    let pendingAction = "";
    let lastTriggerBtn = null;

    function unlockCardAfterResolution(statusWord, alreadyClosed) {
      order.fulfillment_hold = false;
      order.change_request = null;
      syncCachedOrderHold(sessionId, false, null);
      if (banner.parentNode) banner.remove();
      setFormHoldLocked(form, false);
      if (cardError) {
        cardError.textContent = "";
        cardError.hidden = true;
      }
      setLiveMessage(
        alreadyClosed
          ? "Change request " + crId + " was already closed. Shipping unlocked."
          : "Change request " +
              crId +
              " marked " +
              (statusWord === "rejected" ? "declined" : "resolved") +
              ". Shipping unlocked."
      );
      if (form) {
        const nextFocus =
          form.querySelector('input[name="tracking"]') ||
          form.querySelector('button[type="submit"]');
        if (typeof nextFocus?.focus === "function") {
          nextFocus.focus();
        }
      }
    }

    Array.from(actionBtns).forEach((btn) => {
      btn.addEventListener("click", () => {
        pendingAction = btn.getAttribute("data-hold-action") || "";
        lastTriggerBtn = btn;
        if (!pendingAction) return;
        if (confirmText) {
          confirmText.textContent =
            pendingAction === "rejected"
              ? "Decline " + crId + " and unlock shipping?"
              : "Mark " + crId + " as resolved and unlock shipping?";
        }
        if (actionsWrap) actionsWrap.hidden = true;
        if (confirmWrap) confirmWrap.hidden = false;
        if (typeof confirmBtn?.focus === "function") {
          confirmBtn.focus();
        }
      });
    });

    if (cancelBtn) {
      cancelBtn.addEventListener("click", () => {
        pendingAction = "";
        if (confirmWrap) confirmWrap.hidden = true;
        if (actionsWrap) actionsWrap.hidden = false;
        if (typeof lastTriggerBtn?.focus === "function") {
          lastTriggerBtn.focus();
        }
      });
    }

    if (confirmBtn) {
      confirmBtn.addEventListener("click", () => {
        if (!pendingAction) return;
        const chosenAction = pendingAction;
        const renderSeq = fetchSeq;
        if (cardError) {
          cardError.textContent = "";
          cardError.hidden = true;
        }
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Saving...";
        if (cancelBtn) cancelBtn.disabled = true;

        const payload = { id: crId, status: chosenAction };
        if (sessionId) payload.session_id = sessionId;

        fetch("/api/fulfillment/change-request", {
          method: "POST",
          headers: getAuthHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload)
        })
          .then((res) => {
            if (!res.ok) {
              return errorFrom(res).then((err) => {
                throw err;
              });
            }
            return res.json().catch(() => {
              return {};
            });
          })
          .then(() => {
            if (renderSeq !== fetchSeq || !readGitHubToken()) return;
            unlockCardAfterResolution(chosenAction, false);
          })
          .catch((err) => {
            if (renderSeq !== fetchSeq || !readGitHubToken()) return;
            if (err && err.status === 409 && err.data && err.data.code === "already_closed") {
              unlockCardAfterResolution(chosenAction, true);
              return;
            }
            if (cardError) {
              renderInlineFailure(cardError, err);
            }
            confirmBtn.disabled = false;
            confirmBtn.textContent = "Confirm";
            if (cancelBtn) cancelBtn.disabled = false;
          });
      });
    }

    return banner;
  }

  function applyCardHoldState(card, form, order, sessionId, cardError, changeRequest) {
    const cr =
      changeRequest && typeof changeRequest === "object"
        ? changeRequest
        : order && order.change_request && typeof order.change_request === "object"
          ? order.change_request
          : {};
    order.fulfillment_hold = true;
    order.change_request = cr;
    syncCachedOrderHold(sessionId, true, cr);
    setFormHoldLocked(form, true);
    if (!card) return;
    const cardBody = card.querySelector(".card-body");
    if (!cardBody) return;
    const existingBanner = cardBody.querySelector(".order-fulfillment-hold");
    const newBanner = buildHoldBannerElement(order, sessionId, card, form, cardError);
    if (existingBanner) {
      existingBanner.replaceWith(newBanner);
    } else {
      cardBody.insertBefore(newBanner, cardBody.firstChild);
    }
  }

  function renderOrder(order, options) {
    const showStatusBadge = Boolean(options && options.showStatusBadge);
    const date = formatOrderDate(order.created);
    const amountFormatted = formatOrderAmount(order.amount_total, order.currency);
    const sessionId = String(order.session_id || "");
    const shortId = shortOrderRef(sessionId);
    const rawEmail = orderEmail(order);
    const emailText = rawEmail || "(unknown)";
    const customerName = orderCustomerName(order);
    const canCopyEmail = Boolean(rawEmail && rawEmail.includes("@"));
    const status = normalizeOrderStatus(order.status);
    const tone = statusTone(status);
    const trackingUrl = orderTrackingUrl(order);
    const pickupMarket = typeof order.pickup_market === "string" ? order.pickup_market.trim() : "";
    const giftNote = typeof order.gift_note === "string" ? order.gift_note.trim() : "";
    const canFulfill = tone === "processing";
    const isHeld = Boolean(order.fulfillment_hold);

    const card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-search", orderSearchText(order, emailText, shortId, sessionId));
    card.setAttribute("data-status", status);

    const contextBits = [];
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

    const contextHtml = contextBits.length
      ? '<div class="order-context-row">' + contextBits.join("") + "</div>"
      : "";

    const giftHtml = giftNote
      ? '<div class="order-gift-note"><strong>Gift note:</strong> ' +
        escapeHtml(giftNote) +
        "</div>"
      : "";

    let fulfillmentAreaHtml = "";
    if (canFulfill) {
      const disabledAttr = isHeld ? " disabled" : "";
      const formClass = isHeld ? "fulfillment-form fulfillment-form--held" : "fulfillment-form";
      const formAria = isHeld ? ' aria-disabled="true"' : "";
      fulfillmentAreaHtml =
        '<form class="' +
        formClass +
        '"' +
        formAria +
        " novalidate>" +
        '<input type="text" inputmode="url" autocomplete="off" name="tracking" maxlength="500" aria-label="Tracking link (https://..., optional)" placeholder="Tracking link (https://..., optional)"' +
        disabledAttr +
        " />" +
        '<select name="status" aria-label="Fulfillment status"' +
        disabledAttr +
        ">" +
        '<option value="shipped" selected>Shipped</option>' +
        '<option value="delivered">Delivered</option>' +
        '<option value="fulfilled">Fulfilled</option>' +
        "</select>" +
        '<button type="submit" class="fulfillment-btn fulfillment-btn--primary"' +
        disabledAttr +
        ">Mark Shipped</button>" +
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

    const cardErrorId = "card-error-" + String(++cardErrorSeq);

    card.innerHTML =
      '<div class="card-header">' +
      '<div class="order-customer"><strong>' +
      escapeHtml(emailText) +
      "</strong>" +
      (canCopyEmail ? '<button type="button" class="btn-copy-email">Copy</button>' : "") +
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
      '<div id="' +
      escapeHtml(cardErrorId) +
      '" class="card-error" role="alert" hidden></div>' +
      "</div>";

    const copyBtn = card.querySelector(".btn-copy-email");
    if (copyBtn && canCopyEmail) {
      let copyResetTimer = null;
      copyBtn.addEventListener("click", () => {
        if (copyResetTimer) clearTimeout(copyResetTimer);
        copyTextToClipboard(emailText).then((ok) => {
          copyBtn.textContent = ok ? "Copied!" : "Copy failed";
          setLiveMessage(
            ok
              ? "Copied customer email " + emailText + " to clipboard."
              : "Could not copy customer email to clipboard."
          );
          copyResetTimer = setTimeout(() => {
            copyResetTimer = null;
            copyBtn.textContent = "Copy";
          }, 2000);
        });
      });
    }

    const form = card.querySelector("form");
    const trackingInput = card.querySelector('input[name="tracking"]');
    const select = card.querySelector('select[name="status"]');
    const submitBtn = card.querySelector('button[type="submit"]');
    const cardError = card.querySelector(".card-error");

    if (isHeld) {
      const cardBody = card.querySelector(".card-body");
      if (cardBody) {
        cardBody.insertBefore(
          buildHoldBannerElement(order, sessionId, card, form, cardError),
          cardBody.firstChild
        );
      }
    }

    const printSlipBtn = card.querySelector(".btn-print-slip");
    if (printSlipBtn) {
      printSlipBtn.addEventListener("click", () => {
        if (order.fulfillment_hold) {
          const cr =
            order.change_request && typeof order.change_request === "object"
              ? order.change_request
              : {};
          const crRef = cr.id ? " (" + String(cr.id) + ")" : "";
          const holdWarn =
            "HOLD ACTIVE: " +
            holdRequestLabel(cr) +
            crRef +
            " — resolve or decline the change request before printing a packing slip.";
          if (cardError) {
            cardError.textContent = holdWarn;
            cardError.hidden = false;
          }
          setLiveMessage(holdWarn);
          const holdBtn = card.querySelector(".order-hold-btn");
          if (typeof holdBtn?.focus === "function") {
            holdBtn.focus();
          }
          return;
        }
        printPackingSlip(order);
      });
    }

    if (trackingInput) {
      trackingInput.addEventListener("input", () => {
        const val = trackingInput.value ? trackingInput.value.trim() : "";
        if (!val || /^https?:\/\//i.test(val)) {
          trackingInput.removeAttribute("aria-invalid");
          trackingInput.removeAttribute("aria-describedby");
          if (cardError && !cardError.hidden) {
            cardError.textContent = "";
            cardError.hidden = true;
          }
        }
      });
    }

    if (select && submitBtn) {
      select.addEventListener("change", () => {
        submitBtn.textContent = STATUS_LABELS[select.value] || "Mark Shipped";
      });
    }

    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (trackingInput) {
          trackingInput.removeAttribute("aria-invalid");
          trackingInput.removeAttribute("aria-describedby");
        }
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

  function findCardPrimaryControl(cardEl) {
    if (!cardEl || typeof cardEl.querySelectorAll !== "function") return null;
    const candidates = cardEl.querySelectorAll(FOCUSABLE_SELECTOR);
    for (let i = 0; i < candidates.length; i++) {
      if (isElementVisible(candidates[i])) return candidates[i];
    }
    return (
      cardEl.querySelector(".btn-print-slip") ||
      cardEl.querySelector('input[name="tracking"]') ||
      cardEl.querySelector('button[type="submit"]') ||
      null
    );
  }

  function resolveNextCardFocusTarget(removedCard) {
    if (!container || !removedCard) return null;
    const cards = Array.from(container.querySelectorAll(".card"));
    const idx = cards.indexOf(removedCard);
    if (idx === -1) return null;
    for (let i = idx + 1; i < cards.length; i++) {
      if (!cards[i].hidden) {
        const nextCtrl = findCardPrimaryControl(cards[i]);
        if (nextCtrl) return nextCtrl;
      }
    }
    for (let j = idx - 1; j >= 0; j--) {
      if (!cards[j].hidden) {
        const prevCtrl = findCardPrimaryControl(cards[j]);
        if (prevCtrl) return prevCtrl;
      }
    }
    return null;
  }

  function focusEmptyStateFallback() {
    if (!container) return;
    const emptyEl = container.querySelector(".empty-state");
    if (typeof emptyEl?.focus === "function") {
      if (!emptyEl.hasAttribute("tabindex")) {
        emptyEl.setAttribute("tabindex", "-1");
      }
      emptyEl.focus();
      return;
    }
    if (typeof container.focus === "function") {
      container.focus();
    }
  }

  function submitOrder(form, order, paymentIntent, sessionId, cardError) {
    const button = form.querySelector('button[type="submit"]');
    const input = form.querySelector('input[name="tracking"]');
    const select = form.querySelector('select[name="status"]');
    const tracking = input ? input.value.trim() : "";
    const chosenStatus = select && STATUS_LABELS[select.value] ? select.value : "shipped";

    if (order && order.fulfillment_hold) {
      const heldCr =
        order.change_request && typeof order.change_request === "object"
          ? order.change_request
          : {};
      const heldRef = heldCr.id ? " (" + String(heldCr.id) + ")" : "";
      const heldMsg =
        "Order is on hold: " +
        holdRequestLabel(heldCr) +
        heldRef +
        ". Resolve or decline the change request before marking shipped.";
      setFormHoldLocked(form, true);
      if (cardError) {
        cardError.textContent = heldMsg;
        cardError.hidden = false;
      }
      setLiveMessage(heldMsg);
      return;
    }

    if (tracking && !/^https?:\/\//i.test(tracking)) {
      if (cardError) {
        cardError.textContent = TRACKING_HINT_ERROR;
        cardError.hidden = false;
      }
      if (input) {
        input.setAttribute("aria-invalid", "true");
        if (cardError && cardError.id) {
          input.setAttribute("aria-describedby", cardError.id);
        }
        input.focus();
      }
      return;
    }

    if (input) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }

    const payload = {
      tracking_url: tracking,
      status: chosenStatus
    };
    if (paymentIntent) {
      payload.payment_intent = paymentIntent;
    } else if (sessionId) {
      payload.session_id = sessionId;
    }

    const renderSeq = fetchSeq;
    const submittedTab = activeTab;
    button.disabled = true;
    button.textContent = "Saving...";

    fetch("/api/fulfill-order", {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload)
    })
      .then((res) => {
        if (!res.ok) {
          return errorFrom(res).then((err) => {
            throw err;
          });
        }
        // Ignore DOM updates if user refreshed, switched tabs, or signed out while saving.
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        const card = form.closest(".card");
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
          const allNextTarget = resolveNextCardFocusTarget(card);
          let replacement = null;
          if (card) {
            replacement = renderOrder(order, { showStatusBadge: true });
            card.replaceWith(replacement);
          }
          applyActiveFilter();
          if (replacement && !replacement.hidden) {
            const repCtrl = findCardPrimaryControl(replacement);
            if (typeof repCtrl?.focus === "function") {
              repCtrl.focus();
              return;
            }
          }
          if (typeof allNextTarget?.focus === "function") {
            allNextTarget.focus();
          } else {
            focusEmptyStateFallback();
          }
          return;
        }

        if (card) card.style.opacity = "0.45";
        setTimeout(() => {
          if (renderSeq !== fetchSeq || !readGitHubToken()) return;
          const nextFocusTarget = resolveNextCardFocusTarget(card);
          if (card) card.remove();
          cachedOrders.unfulfilled = cachedOrders.unfulfilled.filter((o) => {
            return o !== order;
          });
          const remaining = container.querySelectorAll(".card").length;
          updateToolbarAndSummary("unfulfilled", remaining, false);
          if (remaining === 0) {
            container.innerHTML = EMPTY_UNFULFILLED_STATE;
            focusEmptyStateFallback();
          } else {
            applyActiveFilter();
            if (typeof nextFocusTarget?.focus === "function") {
              nextFocusTarget.focus();
            } else {
              focusEmptyStateFallback();
            }
          }
        }, 250);
      })
      .catch((err) => {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        if (
          err &&
          err.status === 409 &&
          err.data &&
          (err.data.change_request || err.data.code === "fulfillment_hold")
        ) {
          const heldCard = form.closest(".card");
          const crData =
            err.data.change_request && typeof err.data.change_request === "object"
              ? err.data.change_request
              : {};
          applyCardHoldState(heldCard, form, order, sessionId, cardError, crData);
          button.textContent = STATUS_LABELS[chosenStatus] || "Mark Shipped";
          if (crData.id && (!err.message || !err.message.includes(String(crData.id)))) {
            err.message =
              (err.message || "Order is on hold.") + " (Ref: " + String(crData.id) + ")";
          }
          if (cardError) {
            renderInlineFailure(cardError, err);
          }
          setLiveMessage(failureMessage(err));
          return;
        }
        if (cardError) {
          renderInlineFailure(cardError, err);
        }
        button.disabled = false;
        button.textContent = STATUS_LABELS[chosenStatus] || "Mark Shipped";
      });
  }

  function inventoryBadgeClass(available) {
    const n = Number(available);
    if (!Number.isFinite(n) || n <= 0) return "inventory-count--out";
    if (n <= 5) return "inventory-count--low";
    return "inventory-count--ok";
  }

  function renderInventoryTable(items, restockSummary) {
    const summaryList = Array.isArray(restockSummary) ? restockSummary : [];
    const untrackedWaiters = summaryList.filter((s) => {
      return s && !s.tracked && Number(s.waiting) > 0;
    });

    if (!items.length && !untrackedWaiters.length) {
      container.innerHTML = EMPTY_INVENTORY_STATE;
      return;
    }

    const sortedItems = sortInventoryItems(items, sortInventoryLowFirst);

    const fragment = document.createDocumentFragment();
    if (untrackedWaiters.length) {
      const banner = document.createElement("div");
      banner.className = "inventory-waitlist-banner";
      const labelList = untrackedWaiters
        .map((s) => {
          return String(s.name || s.productId) + " (" + Number(s.waiting) + " waiting)";
        })
        .join(", ");
      banner.textContent = "Restock waitlist on untracked items: " + labelList;
      fragment.appendChild(banner);
    }

    if (!sortedItems.length) {
      const emptyDiv = document.createElement("div");
      emptyDiv.innerHTML = EMPTY_INVENTORY_STATE;
      fragment.appendChild(emptyDiv);
      container.innerHTML = "";
      container.appendChild(fragment);
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "inventory-table-wrap";

    const table = document.createElement("table");
    table.className = "inventory-table";
    table.setAttribute("role", "table");
    table.innerHTML =
      "<caption>Live inventory stock counts</caption>" +
      '<thead role="rowgroup"><tr role="row">' +
      '<th scope="col" role="columnheader">Product</th>' +
      '<th scope="col" role="columnheader">On Hand</th>' +
      '<th scope="col" role="columnheader">Reserved</th>' +
      '<th scope="col" role="columnheader">Available</th>' +
      '<th scope="col" role="columnheader">Waitlist</th>' +
      '<th scope="col" role="columnheader">Updated</th>' +
      "</tr></thead>" +
      '<tbody role="rowgroup"></tbody>';

    const tbody = table.querySelector("tbody");

    sortedItems.forEach((item) => {
      const productId = String((item && item.productId) || "");
      const name = String((item && item.name) || productId || "Product");
      const onHand = Number.isFinite(Number(item && item.onHand))
        ? Math.max(0, Math.round(Number(item.onHand)))
        : 0;
      const reserved = Number.isFinite(Number(item && item.reserved))
        ? Math.max(0, Math.round(Number(item.reserved)))
        : 0;
      const available = Number.isFinite(Number(item && item.available))
        ? Math.max(0, Math.round(Number(item.available)))
        : Math.max(0, onHand - reserved);
      const restockWaiting = Number.isFinite(Number(item && item.restockWaiting))
        ? Math.max(0, Math.round(Number(item.restockWaiting)))
        : 0;
      const updated = item && item.updatedAt ? formatOrderDate(item.updatedAt) : "—";
      const feedbackId = "inventory-feedback-" + String(++inventoryFeedbackSeq);

      const tr = document.createElement("tr");
      tr.className = "inventory-row";
      tr.setAttribute("role", "row");
      tr.setAttribute("data-search", name + " " + productId);
      tr.setAttribute("data-available", String(available));
      tr.setAttribute("data-waitlist", String(restockWaiting));
      tr.innerHTML =
        '<th scope="row" role="rowheader" class="inventory-cell inventory-cell--product">' +
        '<span class="inventory-product-name">' +
        escapeHtml(name) +
        "</span>" +
        '<span class="inventory-product-id">' +
        escapeHtml(productId) +
        "</span>" +
        "</th>" +
        '<td role="cell" class="inventory-cell inventory-cell--onhand" data-label="On Hand">' +
        '<form class="inventory-edit-form" novalidate>' +
        '<input type="number" name="onHand" class="inventory-input" min="0" max="10000" step="1" inputmode="numeric" value="' +
        escapeHtml(String(onHand)) +
        '" aria-label="On-hand stock for ' +
        escapeHtml(name) +
        '" />' +
        '<button type="button" class="inventory-step-btn" data-step="5" aria-label="Add 5 to ' +
        escapeHtml(name) +
        '">+5</button>' +
        '<button type="button" class="inventory-step-btn" data-step="10" aria-label="Add 10 to ' +
        escapeHtml(name) +
        '">+10</button>' +
        '<button type="submit" class="fulfillment-btn fulfillment-btn--primary inventory-save-btn" aria-label="Save on-hand stock for ' +
        escapeHtml(name) +
        '">Save</button>' +
        "</form>" +
        '<span id="' +
        escapeHtml(feedbackId) +
        '" class="inventory-row-feedback" role="status" aria-live="polite" hidden></span>' +
        "</td>" +
        '<td role="cell" class="inventory-cell inventory-cell--reserved" data-label="Reserved"><span class="inventory-count inventory-count--reserved">' +
        escapeHtml(String(reserved)) +
        "</span></td>" +
        '<td role="cell" class="inventory-cell inventory-cell--available" data-label="Available"><span class="inventory-count inventory-available-badge ' +
        inventoryBadgeClass(available) +
        '">' +
        escapeHtml(formatInventoryAvailableBadge(available)) +
        "</span></td>" +
        '<td role="cell" class="inventory-cell inventory-cell--waitlist" data-label="Waitlist">' +
        (restockWaiting > 0
          ? '<span class="inventory-waitlist-badge">' +
            escapeHtml(String(restockWaiting)) +
            " waiting</span>"
          : '<span class="inventory-waitlist-none">—</span>') +
        "</td>" +
        '<td role="cell" class="inventory-cell inventory-cell--updated inventory-updated" data-label="Updated">' +
        escapeHtml(updated) +
        "</td>";

      const form = tr.querySelector("form");
      const input = tr.querySelector('input[name="onHand"]');
      const saveBtn = tr.querySelector(".inventory-save-btn");
      const stepBtns = Array.from(tr.querySelectorAll(".inventory-step-btn"));
      const feedbackEl = tr.querySelector(".inventory-row-feedback");
      const availableBadge = tr.querySelector(".inventory-available-badge");
      const updatedCell = tr.querySelector(".inventory-updated");

      if (input) {
        input.addEventListener("input", () => {
          if (input.getAttribute("aria-invalid") !== "true") return;
          const val = String(input.value).trim();
          const parsed = Number(val);
          if (/^\d+$/.test(val) && Number.isInteger(parsed) && parsed >= 0 && parsed <= 10000) {
            input.removeAttribute("aria-invalid");
            input.removeAttribute("aria-describedby");
            if (feedbackEl) {
              feedbackEl.setAttribute("role", "status");
              feedbackEl.setAttribute("aria-live", "polite");
              feedbackEl.textContent = "";
              feedbackEl.hidden = true;
            }
          }
        });
      }

      stepBtns.forEach((stepBtn) => {
        stepBtn.addEventListener("click", () => {
          const delta = Number(stepBtn.getAttribute("data-step") || "0");
          const prevVal = String(input.value);
          const baseVal = /^\d+$/.test(prevVal.trim())
            ? Number(prevVal)
            : Number(item && item.onHand) || 0;
          input.value = String(clampStockDelta(baseVal, delta));
          saveInventoryRow(
            item,
            name,
            productId,
            input,
            saveBtn,
            stepBtns,
            feedbackEl,
            availableBadge,
            updatedCell,
            tr,
            prevVal
          );
        });
      });

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        saveInventoryRow(
          item,
          name,
          productId,
          input,
          saveBtn,
          stepBtns,
          feedbackEl,
          availableBadge,
          updatedCell,
          tr
        );
      });

      tbody.appendChild(tr);
    });

    wrap.appendChild(table);
    fragment.appendChild(wrap);
    container.innerHTML = "";
    container.appendChild(fragment);
  }

  function saveInventoryRow(
    item,
    name,
    productId,
    input,
    saveBtn,
    stepBtns,
    feedbackEl,
    availableBadge,
    updatedCell,
    rowEl,
    rollbackValue
  ) {
    const raw = input ? String(input.value).trim() : "";
    if (!/^\d+$/.test(raw)) {
      if (feedbackEl) {
        feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
        feedbackEl.setAttribute("role", "alert");
        feedbackEl.removeAttribute("aria-live");
        feedbackEl.textContent = "Enter a whole number from 0 to 10,000.";
        feedbackEl.hidden = false;
      }
      if (input) {
        input.setAttribute("aria-invalid", "true");
        if (feedbackEl && feedbackEl.id) {
          input.setAttribute("aria-describedby", feedbackEl.id);
        }
        input.focus();
      }
      return;
    }
    const nextOnHand = Number(raw);
    if (!Number.isInteger(nextOnHand) || nextOnHand < 0 || nextOnHand > 10000) {
      if (feedbackEl) {
        feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
        feedbackEl.setAttribute("role", "alert");
        feedbackEl.removeAttribute("aria-live");
        feedbackEl.textContent = "Stock must be between 0 and 10,000.";
        feedbackEl.hidden = false;
      }
      if (input) {
        input.setAttribute("aria-invalid", "true");
        if (feedbackEl && feedbackEl.id) {
          input.setAttribute("aria-describedby", feedbackEl.id);
        }
        input.focus();
      }
      return;
    }

    if (input) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }

    const previousAvailable = Number.isFinite(Number(item && item.available))
      ? Number(item.available)
      : 0;
    const restockWaiting = Number.isFinite(Number(item && item.restockWaiting))
      ? Math.max(0, Math.round(Number(item.restockWaiting)))
      : 0;

    const renderSeq = fetchSeq;
    saveBtn.disabled = true;
    input.disabled = true;
    if (Array.isArray(stepBtns)) {
      stepBtns.forEach((b) => {
        b.disabled = true;
      });
    }
    saveBtn.textContent = "Saving...";
    if (feedbackEl) {
      feedbackEl.setAttribute("role", "status");
      feedbackEl.setAttribute("aria-live", "polite");
      feedbackEl.textContent = "";
      feedbackEl.hidden = true;
    }

    fetch("/api/fulfillment/inventory", {
      method: "POST",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ productId, onHand: nextOnHand })
    })
      .then((res) => {
        if (!res.ok) {
          return errorFrom(res).then((err) => {
            throw err;
          });
        }
        return res.json();
      })
      .then((data) => {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        const savedOnHand =
          data && Number.isFinite(Number(data.onHand)) ? Number(data.onHand) : nextOnHand;
        const reserved = Number.isFinite(Number(item && item.reserved)) ? Number(item.reserved) : 0;
        const savedAvailable =
          data && Number.isFinite(Number(data.available))
            ? Number(data.available)
            : Math.max(0, savedOnHand - reserved);

        item.onHand = savedOnHand;
        item.available = savedAvailable;
        input.value = String(savedOnHand);
        if (rowEl) rowEl.setAttribute("data-available", String(savedAvailable));

        if (availableBadge) {
          availableBadge.textContent = formatInventoryAvailableBadge(savedAvailable);
          availableBadge.className =
            "inventory-count inventory-available-badge " + inventoryBadgeClass(savedAvailable);
        }
        if (updatedCell) {
          updatedCell.textContent = new Date().toLocaleDateString();
        }
        if (feedbackEl) {
          feedbackEl.className = "inventory-row-feedback inventory-row-feedback--ok";
          feedbackEl.setAttribute("role", "status");
          feedbackEl.setAttribute("aria-live", "polite");
          feedbackEl.textContent =
            previousAvailable <= 0 && savedAvailable > 0 && restockWaiting > 0
              ? "Saved — " + restockWaiting + " waitlisted will be emailed automatically"
              : "Saved";
          feedbackEl.hidden = false;
        }
        setLiveMessage(
          "Updated " + name + " to " + savedOnHand + " on hand (" + savedAvailable + " available)."
        );
      })
      .catch((err) => {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        if (typeof rollbackValue === "string" && input) {
          input.value = rollbackValue;
        }
        if (feedbackEl) {
          feedbackEl.className = "inventory-row-feedback inventory-row-feedback--error";
          feedbackEl.setAttribute("role", "alert");
          feedbackEl.removeAttribute("aria-live");
          renderInlineFailure(feedbackEl, err);
        }
      })
      .finally(() => {
        if (renderSeq === fetchSeq) {
          saveBtn.disabled = false;
          input.disabled = false;
          if (Array.isArray(stepBtns)) {
            stepBtns.forEach((b) => {
              b.disabled = false;
            });
          }
          saveBtn.textContent = "Save";
        }
      });
  }

  function runScopedFetch(url, scope, onData, options) {
    const silent = Boolean(options && options.silent);
    if (isLoading && silent) return;
    abortActiveFetch();
    const seq = fetchSeq;
    isLoading = true;
    if (refreshBtn) refreshBtn.disabled = true;

    activeController = new AbortController();
    fetch(url, { headers: getAuthHeaders(), signal: activeController.signal })
      .then((res) => {
        if (!res || seq !== fetchSeq || !readGitHubToken()) return null;
        if (!res.ok) {
          return errorFrom(res).then((err) => {
            throw err;
          });
        }
        return res.json();
      })
      .then((data) => {
        if (!data || seq !== fetchSeq || !readGitHubToken()) return;
        lastLoadedAt = new Date();
        onData(data, silent);
      })
      .catch((err) => {
        if (seq !== fetchSeq || (err && err.name === "AbortError")) return;
        if (!readGitHubToken()) {
          updateBadgeUI(null, false);
          updateToolbarAndSummary(scope, null, false);
          if (isOpen) showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT);
          return;
        }
        if (silent && !isOpen) {
          if (err && err.status === 401) {
            notifyAdminSessionExpired(401, readGitHubToken());
          }
          updateBadgeUI(null, false);
          return;
        }
        showFailure(err);
      })
      .finally(() => {
        if (seq === fetchSeq) {
          isLoading = false;
          activeController = null;
          if (refreshBtn) refreshBtn.disabled = false;
        }
      });
  }

  function fetchOrdersForScope(scope, options) {
    runScopedFetch(
      scope === "unfulfilled"
        ? "/api/unfulfilled-orders"
        : "/api/fulfillment/orders?scope=" + encodeURIComponent(scope),
      scope,
      (data, silent) => {
        const orders = Array.isArray(data.orders) ? data.orders : [];
        cachedOrders[scope === "all" ? "all" : "unfulfilled"] = orders;
        updateToolbarAndSummary(scope, orders.length, Boolean(data.truncated));
        if (!isOpen && silent) return;
        if (orders.length === 0) {
          container.innerHTML = scope === "all" ? EMPTY_ALL_ORDERS_STATE : EMPTY_UNFULFILLED_STATE;
          return;
        }
        container.innerHTML = "";
        orders.forEach((order) => {
          container.appendChild(renderOrder(order, { showStatusBadge: scope === "all" }));
        });
        applyActiveFilter();
      },
      options
    );
  }

  function fetchInventory() {
    runScopedFetch("/api/fulfillment/inventory", "inventory", (data) => {
      const payload = extractInventoryPayload(data);
      cachedInventory = payload;
      updateToolbarAndSummary("inventory", payload.items.length, false);
      renderInventoryTable(payload.items, payload.restockSummary);
      applyActiveFilter();
    });
  }

  function syncToggleVisibility(hasToken) {
    if (!toggleBtn) return;
    toggleBtn.hidden = !hasToken;
  }

  /**
   * Entry point, and what "Check again" / "Refresh" / tab switches re-run.
   * No token means no request at all -- just the sign-in state.
   */
  function start() {
    const token = readGitHubToken();
    lastObservedToken = token;
    syncToggleVisibility(Boolean(token));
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
    const currentToken = readGitHubToken();
    syncToggleVisibility(Boolean(currentToken));
    if (currentToken === lastObservedToken) return;
    lastObservedToken = currentToken;
    if (!currentToken) {
      wipeWorkspacePii();
      if (isOpen) {
        showSignInNeeded(SIGNED_OUT_HEADING, SIGNED_OUT_TEXT, { mode: "signed-out" });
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
    toggleBtn.addEventListener("click", () => {
      if (isOpen) {
        closeWorkspace();
      } else {
        openWorkspace();
      }
    });

    wireCloseLinks(workspace);

    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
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

    for (let t = 0; t < tabButtons.length; t++) {
      ((btn, index) => {
        btn.addEventListener("click", () => {
          const next = btn.getAttribute("data-tab");
          if (next && next !== activeTab) {
            switchTab(next, false);
          }
        });
        btn.addEventListener("keydown", (event) => {
          if (!tabButtons.length) return;
          let targetIndex = -1;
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
            const targetTab = tabButtons[targetIndex].getAttribute("data-tab");
            switchTab(targetTab, true);
          }
        });
      })(tabButtons[t], t);
    }

    for (let c = 0; c < chipButtons.length; c++) {
      ((chip) => {
        chip.addEventListener("click", () => {
          const nextFilter = chip.getAttribute("data-status-filter") || "all";
          activeStatusFilter = nextFilter;
          syncStatusChipUI();
          applyActiveFilter();
        });
      })(chipButtons[c]);
    }

    for (let ic = 0; ic < inventoryChipButtons.length; ic++) {
      ((chip) => {
        chip.addEventListener("click", () => {
          activeInventoryFilter = chip.getAttribute("data-inventory-filter") || "all";
          for (let k = 0; k < inventoryChipButtons.length; k++) {
            const btn = inventoryChipButtons[k];
            const active =
              (btn.getAttribute("data-inventory-filter") || "all") === activeInventoryFilter;
            btn.setAttribute("aria-pressed", active ? "true" : "false");
          }
          applyActiveFilter();
        });
      })(inventoryChipButtons[ic]);
    }

    if (inventorySortLowBtn) {
      inventorySortLowBtn.addEventListener("click", () => {
        sortInventoryLowFirst = !sortInventoryLowFirst;
        inventorySortLowBtn.setAttribute("aria-pressed", sortInventoryLowFirst ? "true" : "false");
        if (activeTab === "inventory" && cachedInventory.items.length) {
          renderInventoryTable(cachedInventory.items, cachedInventory.restockSummary);
          applyActiveFilter();
        }
      });
    }

    if (inventoryPrintPrepBtn) {
      inventoryPrintPrepBtn.addEventListener("click", () => {
        if (!packingSlipEl || !cachedInventory.items.length) return;
        printSheetHtml(buildMarketPrepSheetHtml(cachedInventory.items));
      });
    }

    if (copyMarketsBtn) {
      copyMarketsBtn.addEventListener("click", () => {
        copyMarketsBtn.disabled = true;
        fetch("/assets/data/events.json", { cache: "no-store" })
          .then((res) => {
            if (!res.ok) throw new Error("Could not load events.");
            return res.json();
          })
          .then((data) => {
            const built = buildMarketSocialPost(data);
            if (!built.count || !built.text) {
              setLiveMessage(
                "No upcoming markets on the calendar yet — add one under Markets & Pop-Ups first."
              );
              return;
            }
            const successMsg =
              "Copied upcoming market schedule (" +
              built.count +
              (built.count === 1 ? " event" : " events") +
              ") to clipboard.";
            return copyTextToClipboard(built.text).then((copied) => {
              if (copied) {
                setLiveMessage(successMsg);
              } else {
                setLiveMessage(
                  "Browser blocked automatic clipboard access — tap Copy Market Post again or copy from yallternativeliving.com/events.html."
                );
              }
            });
          })
          .catch(() => {
            setLiveMessage("Couldn't copy market schedule right now — try again.");
          })
          .finally(() => {
            copyMarketsBtn.disabled = false;
          });
      });
    }

    if (moreMenuBtn && actionsMenuEl) {
      moreMenuBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        setHeaderMenuOpen(!isHeaderMenuOpen(), false);
      });
    }

    if (secondaryActionsEl) {
      secondaryActionsEl.addEventListener("click", (event) => {
        if (!event || !event.target || !event.target.closest("button, a")) return;
        if (isHeaderMenuOpen()) {
          setHeaderMenuOpen(false, true);
        }
      });
    }

    document.addEventListener("click", (event) => {
      if (!isHeaderMenuOpen()) return;
      if (actionsMenuEl && !actionsMenuEl.contains(event.target)) {
        setHeaderMenuOpen(false, false);
      }
    });

    document.addEventListener("keydown", (event) => {
      if (!isOpen) return;
      if (event.key === "Escape") {
        if (isHeaderMenuOpen()) {
          event.preventDefault();
          setHeaderMenuOpen(false, true);
          return;
        }
        event.preventDefault();
        closeWorkspace();
        return;
      }
      if (event.key === "Tab") {
        const focusables = getWorkspaceFocusables();
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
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
    window.addEventListener("storage", (event) => {
      const userStorageKey = adminSession && adminSession.USER_STORAGE_KEY;
      if (!event || !event.key || (userStorageKey && event.key === userStorageKey)) {
        syncAuthState();
      }
    });
    if (adminSession) {
      adminSession.onSessionExpired(
        () => {
          wipeWorkspacePii();
          syncToggleVisibility(Boolean(readGitHubToken()));
          if (isOpen) {
            showSignInNeeded(EXPIRED_HEADING, EXPIRED_TEXT, { mode: "expired" });
          }
        },
        null,
        "fulfillment"
      );
    }
    window.addEventListener("focus", syncAuthState);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncAuthState();
    });

    let authCheckTimer = null;
    const observer = new MutationObserver(() => {
      if (isOpen) syncInertBackgroundChildren();
      if (authCheckTimer !== null) return;
      authCheckTimer = setTimeout(() => {
        authCheckTimer = null;
        syncAuthState();
      }, 500);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Open automatically if arriving via ?panel=fulfillment (e.g. redirected
    // from /admin/fulfillment.html) or #fulfillment.
    let params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (e) {
      params = null;
    }
    const shouldAutoOpen =
      (params && params.get("panel") === "fulfillment") || window.location.hash === "#fulfillment";

    lastObservedToken = readGitHubToken();
    syncToggleVisibility(Boolean(lastObservedToken));
    if (shouldAutoOpen) {
      openWorkspace();
    } else if (lastObservedToken) {
      fetchOrdersForScope("unfulfilled", { silent: true });
    }
  } else {
    start();
  }
})();

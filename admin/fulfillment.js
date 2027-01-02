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

  var sharedFulfillment =
    (typeof window !== "undefined" && window.YL_ORDER_FULFILLMENT) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("../assets/js/order-fulfillment.js")
      : {});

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
    ready_for_pickup: "Mark Ready for Pickup",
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
    if (!/^https?:\/\//i.test(trimmed)) return "";
    return typeof sharedFulfillment.safeHttpUrl === "function"
      ? sharedFulfillment.safeHttpUrl(trimmed)
      : "";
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
    return typeof sharedFulfillment.formatOrderAmount === "function"
      ? sharedFulfillment.formatOrderAmount(cents, code) || "$?"
      : "$" + (cents / 100).toFixed(2);
  }

  function formatUsdPlain(amountCents) {
    var cents = Number(amountCents);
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
    var s = String(status || "processing")
      .trim()
      .toLowerCase();
    return s || "processing";
  }

  function statusDisplayLabel(status) {
    var s = normalizeOrderStatus(status);
    if (s === "ready_for_pickup") return "Ready for Pickup";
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
    if (s === "ready_for_pickup") return "ready";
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
    if (f === "processing" && tone === "ready") return true;
    return tone === f;
  }

  function holdRequestLabel(changeRequest) {
    var cr = changeRequest && typeof changeRequest === "object" ? changeRequest : {};
    if (cr.request_type === "cancel_order") return "Cancellation requested";
    if (cr.request_type === "edit_address") return "Address update requested";
    if (cr.request_type === "transfer_seat") return "Seat transfer requested";
    if (cr.request_type === "reschedule_pickup") return "Pickup reschedule requested";
    if (cr.request_type === "convert_to_shipping") return "Switch to shipping requested";
    return "Change requested";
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

  function formatItemDetailSuffix(item) {
    var parts = [];
    if (item && item.variant && String(item.variant).trim()) {
      parts.push(String(item.variant).trim());
    }
    if (item && Array.isArray(item.boxProductIds) && item.boxProductIds.length) {
      var counts = Object.create(null);
      var order = [];
      for (var i = 0; i < item.boxProductIds.length; i++) {
        var bid = String(item.boxProductIds[i] || "").trim();
        if (!bid) continue;
        if (!counts[bid]) order.push(bid);
        counts[bid] = (counts[bid] || 0) + 1;
      }
      var bv =
        item.bundleVariants && typeof item.bundleVariants === "object" ? item.bundleVariants : null;
      var boxDesc = order
        .map(function (bid) {
          var v = bv && bv[bid] ? " (" + String(bv[bid]).trim() + ")" : "";
          return bid + v + (counts[bid] > 1 ? " x" + counts[bid] : "");
        })
        .join(", ");
      if (boxDesc) parts.push("Box: " + boxDesc);
    } else if (item && item.bundleVariants && typeof item.bundleVariants === "object") {
      var entries = Object.keys(item.bundleVariants)
        .filter(function (k) {
          return item.bundleVariants[k];
        })
        .map(function (k) {
          return k + ": " + String(item.bundleVariants[k]).trim();
        });
      if (entries.length) parts.push(entries.join(", "));
    }
    return parts.join(" · ");
  }

  function formatItemsForCsv(order) {
    var parsed = parseOrderItems(order);
    if (!parsed.ok || !parsed.items.length) return "";
    return parsed.items
      .map(function (item) {
        var qty = Number(item && item.quantity);
        var qtyStr = Number.isFinite(qty) && qty > 0 ? String(Math.round(qty)) + "x " : "";
        var name = item && item.name != null ? String(item.name).trim() : "Item";
        var detail = formatItemDetailSuffix(item);
        return qtyStr + name + (detail ? " (" + detail + ")" : "");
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
    var isPickup = Boolean(pickupMarket || safeOrder.delivery === "pickup");
    var shippingAddress = formatShippingAddress(safeOrder.shipping_address);
    var giftNote = typeof safeOrder.gift_note === "string" ? safeOrder.gift_note.trim() : "";
    var orderNote = typeof safeOrder.order_note === "string" ? safeOrder.order_note.trim() : "";
    var parsed = parseOrderItems(safeOrder);
    var items = parsed.ok ? parsed.items : [];
    var totalUnits = 0;

    var rowsHtml = items.length
      ? items
          .map(function (item) {
            var name = escapeHtml(item && item.name != null ? item.name : "Item");
            var detail = formatItemDetailSuffix(item);
            var variant = detail ? escapeHtml(detail) : "—";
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

    var badgeText = pickupMarket
      ? "Local Pickup · " + pickupMarket
      : isPickup
        ? "Local Pickup"
        : "Ship to Customer";
    var destinationHtml;
    if (pickupMarket) {
      destinationHtml = "<p><strong>Pickup market:</strong> " + escapeHtml(pickupMarket) + "</p>";
    } else if (isPickup) {
      destinationHtml = "<p><strong>Local pickup</strong></p>";
    } else if (shippingAddress) {
      destinationHtml = "<p>" + escapeHtml(shippingAddress).replace(/\n/g, "<br />") + "</p>";
    } else {
      destinationHtml = "<p>See Stripe order details for shipping address.</p>";
    }

    var slipFlags = [];
    if (safeOrder.is_gift_order) slipFlags.push("Gift Order");
    if (safeOrder.hide_prices) slipFlags.push("Hide Prices");
    var slipFlagsHtml = slipFlags.length
      ? '<p class="slip-flags"><strong>' + escapeHtml(slipFlags.join(" · ")) + "</strong></p>"
      : "";

    var giftHtml =
      slipFlagsHtml +
      (giftNote
        ? '<div class="slip-gift-note">' +
          "<h2>Gift Note</h2>" +
          "<p>" +
          escapeHtml(giftNote) +
          "</p>" +
          "</div>"
        : "");

    var orderNoteHtml = orderNote
      ? '<div class="slip-order-note">' +
        "<h2>Order Note</h2>" +
        "<p>" +
        escapeHtml(orderNote) +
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
      orderNoteHtml +
      '<footer class="slip-footer">' +
      "<p><strong>Thank y&#039;all for supporting handmade, queer-owned small-batch self-care!</strong></p>" +
      "<p>Questions about your box? Email hello@yallternativeliving.com &middot; yallternativeliving.com</p>" +
      "</footer>"
    );
  }

  function extractInventoryPayload(data) {
    var items = [];
    if (data && Array.isArray(data.inventory)) {
      items = data.inventory;
    } else if (data && Array.isArray(data.items)) {
      items = data.items;
    }
    var restockSummary = data && Array.isArray(data.restockSummary) ? data.restockSummary : [];
    return { items: items, restockSummary: restockSummary };
  }

  function matchesInventoryFilter(item, filter) {
    var f = String(filter || "all").toLowerCase();
    if (f === "all") return true;
    var available = Number.isFinite(Number(item && item.available))
      ? Math.max(0, Math.round(Number(item.available)))
      : 0;
    var waiting = Number.isFinite(Number(item && item.restockWaiting))
      ? Math.max(0, Math.round(Number(item.restockWaiting)))
      : 0;
    if (f === "out") return available <= 0;
    if (f === "low") return available <= 5;
    if (f === "waitlist") return waiting > 0;
    return true;
  }

  function sortInventoryItems(items, lowStockFirst) {
    var copy = Array.isArray(items) ? items.slice() : [];
    copy.sort(function (a, b) {
      if (lowStockFirst) {
        var availA = Number.isFinite(Number(a && a.available)) ? Number(a.available) : 0;
        var availB = Number.isFinite(Number(b && b.available)) ? Number(b.available) : 0;
        if (availA !== availB) return availA - availB;
        var waitA = Number.isFinite(Number(a && a.restockWaiting)) ? Number(a.restockWaiting) : 0;
        var waitB = Number.isFinite(Number(b && b.restockWaiting)) ? Number(b.restockWaiting) : 0;
        if (waitA !== waitB) return waitB - waitA;
      }
      var nameA = String((a && (a.name || a.productId)) || "").toLowerCase();
      var nameB = String((b && (b.name || b.productId)) || "").toLowerCase();
      return nameA.localeCompare(nameB);
    });
    return copy;
  }

  function clampStockDelta(currentValue, delta) {
    var parsed = Number(currentValue);
    var base = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
    var step = Number.isFinite(Number(delta)) ? Math.round(Number(delta)) : 0;
    return Math.min(10000, Math.max(0, base + step));
  }

  function buildMarketPrepSheetHtml(items, options) {
    var opts = options || {};
    var sorted = sortInventoryItems(items, true);
    var printedDate =
      typeof opts.dateLabel === "string" && opts.dateLabel
        ? opts.dateLabel
        : new Date().toLocaleDateString();
    var lowCount = 0;
    var waitlistTotal = 0;
    for (var i = 0; i < sorted.length; i++) {
      var av = Number.isFinite(Number(sorted[i] && sorted[i].available))
        ? Math.max(0, Math.round(Number(sorted[i].available)))
        : 0;
      var wt = Number.isFinite(Number(sorted[i] && sorted[i].restockWaiting))
        ? Math.max(0, Math.round(Number(sorted[i].restockWaiting)))
        : 0;
      if (av <= 5) lowCount += 1;
      waitlistTotal += wt;
    }

    var rowsHtml = sorted
      .map(function (item) {
        var name = String((item && (item.name || item.productId)) || "Product");
        var available = Number.isFinite(Number(item && item.available))
          ? Math.max(0, Math.round(Number(item.available)))
          : 0;
        var waiting = Number.isFinite(Number(item && item.restockWaiting))
          ? Math.max(0, Math.round(Number(item.restockWaiting)))
          : 0;
        var statusTag = available === 0 ? "SOLD OUT" : available <= 5 ? "LOW" : "OK";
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
    var str = String(value == null ? "" : value);
    // eslint-disable-next-line no-control-regex
    return str.replace(/[\x00-\x1F\x7F]+/g, " ").trim();
  }

  function easternTodayIso(nowMs) {
    var d = typeof nowMs === "number" && Number.isFinite(nowMs) ? new Date(nowMs) : new Date();
    try {
      var formatted = new Intl.DateTimeFormat("en-CA", {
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
    var today =
      typeof todayIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(todayIso)
        ? todayIso
        : easternTodayIso();
    var rawUpcoming = eventsData && Array.isArray(eventsData.upcoming) ? eventsData.upcoming : [];
    var rawWorkshops =
      eventsData && Array.isArray(eventsData.workshops) ? eventsData.workshops : [];

    var seen = {};
    var combined = [];
    rawUpcoming.concat(rawWorkshops).forEach(function (ev) {
      if (!ev || typeof ev !== "object") return;
      var dateStr = String(ev.date || "").slice(0, 10);
      var endStr = String(ev.endDate || ev.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || endStr < today) return;
      var key = String(ev.id || ev.name + "|" + dateStr);
      if (seen[key]) return;
      seen[key] = true;
      combined.push(ev);
    });

    combined.sort(function (a, b) {
      return String(a.date || "").localeCompare(String(b.date || ""));
    });

    if (!combined.length) {
      return { count: 0, text: "" };
    }

    var lines = [
      "Come see Y'allternative Living in person! Here's where you can find our handmade small-batch self-care, salves, soaks & gifts:",
      ""
    ];

    combined.forEach(function (ev) {
      var emoji = stripControlChars(ev.emoji || "✨");
      var name = stripControlChars(ev.name || "Pop-Up Market");
      var when = stripControlChars(ev.dateLabel || ev.date || "");
      var whereParts = [ev.venue, ev.address, ev.location].map(stripControlChars).filter(Boolean);
      lines.push(emoji + " " + name);
      if (when) lines.push("📅 " + when);
      if (whereParts.length) lines.push("📍 " + whereParts.join(" · "));
      var ticketLink = safeHttpUrl(ev.ticketUrl || ev.url || "");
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
    var n = Number(available);
    if (!Number.isFinite(n) || n <= 0) return "Sold out";
    if (n <= 5) return "Low";
    return "In stock";
  }

  function formatInventoryAvailableBadge(available) {
    var n = Number.isFinite(Number(available)) ? Math.max(0, Math.round(Number(available))) : 0;
    return String(n) + " · " + inventoryStatusLabel(n);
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
    holdRequestLabel: holdRequestLabel,
    parseOrderItems: parseOrderItems,
    formatShippingAddress: formatShippingAddress,
    sanitizeCsvCell: sanitizeCsvCell,
    ordersToCsv: ordersToCsv,
    buildPackingSlipHtml: buildPackingSlipHtml,
    extractInventoryPayload: extractInventoryPayload,
    matchesInventoryFilter: matchesInventoryFilter,
    sortInventoryItems: sortInventoryItems,
    clampStockDelta: clampStockDelta,
    inventoryStatusLabel: inventoryStatusLabel,
    formatInventoryAvailableBadge: formatInventoryAvailableBadge,
    buildMarketPrepSheetHtml: buildMarketPrepSheetHtml,
    easternTodayIso: easternTodayIso,
    buildMarketSocialPost: buildMarketSocialPost
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportedHelpers;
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
  var inventoryChipsWrap = document.getElementById("inventory-filter-chips");
  var inventorySortLowBtn = document.getElementById("inventory-sort-low");
  var inventoryPrintPrepBtn = document.getElementById("inventory-print-prep");
  var copyMarketsBtn = document.getElementById("fulfillment-copy-markets");
  var actionsMenuEl = document.getElementById("fulfillment-actions-menu");
  var moreMenuBtn = document.getElementById("fulfillment-more-btn");
  var secondaryActionsEl = document.getElementById("fulfillment-secondary-actions");
  var exportCsvBtn = document.getElementById("fulfillment-export-csv");
  var packingSlipEl = document.getElementById("packing-slip-sheet");
  var tabButtons = workspace ? Array.from(workspace.querySelectorAll('[role="tab"]')) : [];
  var chipButtons = statusChipsWrap
    ? Array.from(statusChipsWrap.querySelectorAll("[data-status-filter]"))
    : [];
  var inventoryChipButtons = inventoryChipsWrap
    ? Array.from(inventoryChipsWrap.querySelectorAll("[data-inventory-filter]"))
    : [];

  var adminSession = window.YL_ADMIN_SESSION || null;

  var SIGN_IN_LINK =
    '<a href="/admin/" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-close>Go to CMS Sign-In</a>';

  var SIGN_IN_AGAIN_BUTTON =
    '<button type="button" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-reset-session="expired">Sign In Again</button>';

  var SWITCH_ACCOUNT_BUTTON =
    '<button type="button" class="fulfillment-btn fulfillment-btn--primary" data-fulfillment-reset-session="forbidden">Switch Account / Sign In</button>';

  var EMPTY_UNFULFILLED_STATE =
    '<div class="empty-state" tabindex="-1"><h2>All caught up!</h2>' +
    "<p>There are no orders waiting to be fulfilled.</p></div>";

  var EMPTY_ALL_ORDERS_STATE =
    '<div class="empty-state" tabindex="-1"><h2>No orders yet</h2>' +
    "<p>Completed storefront orders will appear here once they arrive.</p></div>";

  var EMPTY_INVENTORY_STATE =
    '<div class="empty-state" tabindex="-1"><h2>No tracked inventory items</h2>' +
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
  var cardErrorSeq = 0;
  var inventoryFeedbackSeq = 0;
  var activeInventoryFilter = "all";
  var sortInventoryLowFirst = false;
  var pendingCount = null;
  var pendingTruncated = false;
  var lastObservedToken = null;
  var isLoading = false;
  var lastLoadedAt = null;
  var cachedOrders = { unfulfilled: [], all: [] };
  var cachedInventory = { items: [], restockSummary: [] };
  // Monotonic generation counter + AbortController so stale in-flight fetches
  // or pending card-removal timers can never overwrite a newer Refresh or
  // re-paint customer PII after sign-out.
  var fetchSeq = 0;
  var activeController = null;
  var activePrintCleanup = null;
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
      var showBar = false;
      if (validCount !== null) {
        if (tab === "questions") {
          showBar = false;
        } else if (tab === "all" || tab === "inventory") {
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
      } else if (tab === "questions") {
        if (validCount === 0) {
          summaryEl.textContent = "No product questions yet" + suffix;
        } else if (validCount === 1) {
          summaryEl.textContent = "1 product question" + suffix;
        } else {
          summaryEl.textContent = validCount + " product questions" + suffix;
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
        var rowAvail = Number(row.getAttribute("data-available") || "0");
        var rowWait = Number(row.getAttribute("data-waitlist") || "0");
        var filterOk = matchesInventoryFilter(
          { available: rowAvail, restockWaiting: rowWait },
          activeInventoryFilter
        );
        var textOkInv = !q || rowHay.indexOf(q) !== -1;
        var rowMatch = filterOk && textOkInv;
        row.hidden = !rowMatch;
        if (rowMatch) visibleRows += 1;
      }
      var emptyInvEl = container.querySelector(".fulfillment-filter-empty");
      var invFilterActive = Boolean(q || activeInventoryFilter !== "all");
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

  function syncInertBackgroundChildren() {
    if (!isOpen || !workspace || !document.body) return;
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
      var alreadyTracked = false;
      for (var k = 0; k < inertNodes.length; k++) {
        if (inertNodes[k].el === el) {
          alreadyTracked = true;
          break;
        }
      }
      if (alreadyTracked) continue;
      inertNodes.push({
        el: el,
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

  function isHeaderMenuOpen() {
    return Boolean(actionsMenuEl && actionsMenuEl.classList.contains("is-open"));
  }

  function setHeaderMenuOpen(open, restoreFocus) {
    if (!actionsMenuEl || !moreMenuBtn) return;
    var next = Boolean(open);
    actionsMenuEl.classList.toggle("is-open", next);
    moreMenuBtn.setAttribute("aria-expanded", next ? "true" : "false");
    if (!next && restoreFocus && isElementVisible(moreMenuBtn)) {
      moreMenuBtn.focus();
    }
  }

  function switchTab(nextTab, shouldFocus) {
    if (
      nextTab !== "unfulfilled" &&
      nextTab !== "all" &&
      nextTab !== "inventory" &&
      nextTab !== "questions"
    ) {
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

  function wireSessionResetButtons(root) {
    if (!root) return;
    var buttons = root.querySelectorAll("[data-fulfillment-reset-session]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function (event) {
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
    var mode = (options && options.mode) || "signed-out";
    var primaryAction = SIGN_IN_LINK;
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
      .catch(function () {
        return {};
      })
      .then(function (data) {
        var message =
          data && data.error ? String(data.error) : "Request failed (" + res.status + ")";
        var err = new Error(message);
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
    var status = err && err.status;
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
    var status = err && err.status;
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
    var status = err && err.status;
    targetEl.textContent = "";
    var msgSpan = document.createElement("span");
    msgSpan.className = "fulfillment-inline-error-text";
    msgSpan.textContent = failureMessage(err);
    targetEl.appendChild(msgSpan);
    if (status === 401 || status === 403) {
      if (status === 401) {
        notifyAdminSessionExpired(401, readGitHubToken());
      }
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fulfillment-btn fulfillment-btn--primary fulfillment-inline-recovery-btn";
      btn.setAttribute("data-fulfillment-reset-session", status === 403 ? "forbidden" : "expired");
      btn.textContent = status === 403 ? "Switch Account / Sign In" : "Sign In Again";
      btn.addEventListener("click", function (event) {
        event.preventDefault();
        handleSessionReset();
      });
      targetEl.appendChild(btn);
    }
    targetEl.hidden = false;
  }

  function itemsHtml(order) {
    var parsed = parseOrderItems(order);
    if (!parsed.ok) return "<li><em>Could not parse items</em></li>";
    if (!parsed.items.length) return "<li><em>No line items recorded</em></li>";
    return parsed.items
      .map(function (item) {
        var name = escapeHtml(item && item.name != null ? item.name : "");
        var detail = formatItemDetailSuffix(item);
        var variant = detail ? " (" + escapeHtml(detail) + ")" : "";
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
    return Promise.resolve(false);
  }

  function printSheetHtml(html) {
    if (!packingSlipEl || !html) return;
    if (typeof activePrintCleanup === "function") {
      activePrintCleanup();
    }
    packingSlipEl.innerHTML = html;
    packingSlipEl.hidden = false;

    var cleaned = false;
    var printMediaQuery = null;
    var mediaListenerAttached = false;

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
        if (printMediaQuery && typeof printMediaQuery.addEventListener === "function") {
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

  function syncCachedOrderHold(sessionId, held, changeRequest, deliveryPatch) {
    if (!sessionId) return;
    ["unfulfilled", "all"].forEach(function (bucket) {
      var list = cachedOrders[bucket];
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].session_id || "") === sessionId) {
          list[i].fulfillment_hold = Boolean(held);
          list[i].change_request = held ? changeRequest || null : null;
          if (deliveryPatch && typeof deliveryPatch === "object") {
            if (Object.prototype.hasOwnProperty.call(deliveryPatch, "delivery")) {
              list[i].delivery = deliveryPatch.delivery;
            }
            if (Object.prototype.hasOwnProperty.call(deliveryPatch, "pickup_market")) {
              list[i].pickup_market = deliveryPatch.pickup_market;
            }
          }
        }
      }
    });
  }

  var CLOSED_CLAIM_STATUSES_MAP = { resolved: true, closed: true, rejected: true };
  var CLAIM_TYPE_LABELS_MAP = {
    damaged: "Damaged item",
    wrong_item: "Wrong item",
    missing_item: "Missing item",
    lost_in_transit: "Lost in transit",
    exchange: "Exchange"
  };
  var CLAIM_RES_LABELS_MAP = {
    replacement: "Replacement",
    refund: "Refund",
    exchange: "Exchange",
    store_credit: "Store credit (digital gift card)"
  };
  var CLAIM_STATUS_LABELS_MAP = {
    submitted: "Submitted",
    under_review: "Under review",
    approved: "Approved",
    resolved: "Resolved",
    closed: "Closed",
    rejected: "Declined"
  };
  var CLAIM_ACTION_BUTTONS = [
    { status: "under_review", label: "Under Review", cls: "fulfillment-btn--ghost" },
    { status: "approved", label: "Approve", cls: "fulfillment-btn--ghost" },
    { status: "resolved", label: "Resolve", cls: "fulfillment-btn--primary" },
    { status: "rejected", label: "Decline", cls: "fulfillment-btn--ghost" }
  ];

  function syncCachedOrderClaim(sessionId, updatedClaim) {
    if (!sessionId || !updatedClaim || !updatedClaim.id) return;
    ["unfulfilled", "all"].forEach(function (bucket) {
      var list = cachedOrders[bucket];
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || String(row.session_id || "") !== sessionId || !Array.isArray(row.claims)) {
          continue;
        }
        for (var j = 0; j < row.claims.length; j++) {
          if (row.claims[j] && row.claims[j].id === updatedClaim.id) {
            row.claims[j] = updatedClaim;
          }
        }
      }
    });
  }

  function buildClaimItemsListElement(claim) {
    if (!claim || !Array.isArray(claim.items) || !claim.items.length) return null;
    var isExchange =
      String(claim.claim_type || "")
        .trim()
        .toLowerCase() === "exchange";
    var list = document.createElement("ul");
    list.className = "order-claim-items-list";
    var count = 0;

    for (var i = 0; i < claim.items.length; i++) {
      var entry = claim.items[i];
      if (!entry || typeof entry !== "object") continue;
      var itemName = entry.name ? String(entry.name).trim() : "";
      if (!itemName) itemName = "Item";
      var variant = entry.variant ? String(entry.variant).trim() : "";
      var qty = Number(entry.quantity);
      var labelText = itemName;
      if (variant) labelText += " (" + variant + ")";
      if (qty > 0) labelText += " \u00d7 " + qty;

      var li = document.createElement("li");
      li.className = "order-claim-items-entry";
      var labelSpan = document.createElement("span");
      labelSpan.className = "order-claim-item-label";
      labelSpan.textContent = labelText;
      li.appendChild(labelSpan);

      var requestedVariant = entry.requestedVariant ? String(entry.requestedVariant).trim() : "";
      if (isExchange && requestedVariant) {
        var exchangeSpan = document.createElement("span");
        exchangeSpan.className = "order-claim-item-exchange";
        exchangeSpan.textContent = "-> Requested: " + requestedVariant;
        li.appendChild(exchangeSpan);
      }

      list.appendChild(li);
      count += 1;
    }

    return count > 0 ? list : null;
  }

  function buildClaimRowElement(order, claim, sessionId, cardError) {
    var claimId = String(claim && claim.id ? claim.id : "");
    var currentStatus = String((claim && claim.status) || "submitted")
      .trim()
      .toLowerCase();
    var isClosed = Boolean(CLOSED_CLAIM_STATUSES_MAP[currentStatus]);
    var typeLabel = CLAIM_TYPE_LABELS_MAP[claim.claim_type] || String(claim.claim_type || "Claim");
    var resLabel = CLAIM_RES_LABELS_MAP[claim.resolution] || String(claim.resolution || "");
    var statusLabel = CLAIM_STATUS_LABELS_MAP[currentStatus] || currentStatus;
    var isGiftRecipient = Boolean(claim.is_gift_recipient);
    var isStoreCredit =
      String(claim.resolution || "")
        .trim()
        .toLowerCase() === "store_credit";
    var issuedCreditCents =
      claim.credit_cents != null && Number(claim.credit_cents) > 0
        ? Math.round(Number(claim.credit_cents))
        : 0;
    var hasIssuedCredit = Boolean(claim.credit_issued_at && issuedCreditCents > 0);
    var orderTotalCents =
      order && Number(order.amount_total) > 0 ? Math.round(Number(order.amount_total)) : 0;
    var suggestedCreditCents = 0;
    if (isStoreCredit && !hasIssuedCredit) {
      var itemSum = 0;
      if (Array.isArray(claim.items)) {
        for (var ci = 0; ci < claim.items.length; ci++) {
          var ce = claim.items[ci];
          if (!ce) continue;
          var unitCents = Number(ce.unitAmountCents || ce.unit_amount_cents || 0);
          var qty = Math.max(1, Number(ce.quantity) || 1);
          if (unitCents > 0) itemSum += Math.round(unitCents * qty);
        }
      }
      suggestedCreditCents = itemSum > 0 ? itemSum : orderTotalCents;
      if (orderTotalCents > 0 && suggestedCreditCents > orderTotalCents) {
        suggestedCreditCents = orderTotalCents;
      }
    }
    var buyerEmailOnFile =
      order && typeof order.customer_email === "string" ? order.customer_email.trim() : "";
    var customerNote = claim.notes ? String(claim.notes).trim() : "";
    var photoCount = Number(claim.photo_count) || 0;
    var resNote = claim.resolution_note ? String(claim.resolution_note).trim() : "";
    var idSuffix = claimId.replace(/[^A-Za-z0-9_-]/g, "") + "-" + Math.floor(Math.random() * 1e5);
    var noteInputId = "claim-note-" + idSuffix;
    var creditAmtId = "claim-credit-amt-" + idSuffix;
    var creditEmailId = "claim-credit-email-" + idSuffix;

    var item = document.createElement("div");
    item.className = "order-claim-item";
    item.setAttribute("data-claim-id", claimId);
    item.setAttribute("data-claim-status", currentStatus);

    var metaParts = [escapeHtml(typeLabel)];
    if (resLabel) metaParts.push("Requested: " + escapeHtml(resLabel));
    if (hasIssuedCredit) {
      metaParts.push("Store credit issued: $" + (issuedCreditCents / 100).toFixed(2));
    }
    if (photoCount > 0) {
      metaParts.push(photoCount + (photoCount === 1 ? " photo" : " photos"));
    }
    if (isGiftRecipient) {
      metaParts.push("Gift recipient (no buyer email)");
    }

    var actionsHtml = "";
    if (!isClosed && claimId) {
      var btnsHtml = CLAIM_ACTION_BUTTONS.map(function (btn) {
        var disabledAttr = btn.status === currentStatus ? " disabled" : "";
        return (
          '<button type="button" class="fulfillment-btn ' +
          btn.cls +
          ' order-claim-btn" data-claim-action="' +
          btn.status +
          '"' +
          disabledAttr +
          ">" +
          escapeHtml(btn.label) +
          "</button>"
        );
      }).join("");
      var creditFieldsHtml = "";
      if (isStoreCredit && !hasIssuedCredit) {
        var maxDollarsAttr =
          orderTotalCents > 0 ? ' max="' + (orderTotalCents / 100).toFixed(2) + '"' : "";
        var suggestedDollars =
          suggestedCreditCents > 0 ? (suggestedCreditCents / 100).toFixed(2) : "";
        var maxHint =
          orderTotalCents > 0 ? " (max $" + (orderTotalCents / 100).toFixed(2) + ")" : "";
        var recipientFieldHtml = isGiftRecipient
          ? '<div class="order-claim-note-field">' +
            '<label class="order-claim-note-label" for="' +
            escapeHtml(creditEmailId) +
            '">Gift recipient email (required to issue store credit)</label>' +
            '<input type="email" id="' +
            escapeHtml(creditEmailId) +
            '" class="order-claim-note-input order-claim-credit-email" autocomplete="off" placeholder="recipient@example.com" required>' +
            "</div>"
          : '<p class="order-claim-credit-recipient"><strong>Recipient:</strong> ' +
            escapeHtml(buyerEmailOnFile || "Buyer email on file") +
            "</p>";
        creditFieldsHtml =
          '<div class="order-claim-credit-fields" hidden>' +
          '<div class="order-claim-note-field">' +
          '<label class="order-claim-note-label" for="' +
          escapeHtml(creditAmtId) +
          '">Store credit amount in USD' +
          escapeHtml(maxHint) +
          "</label>" +
          '<input type="number" id="' +
          escapeHtml(creditAmtId) +
          '" class="order-claim-note-input order-claim-credit-amount" step="0.01" min="0.01"' +
          maxDollarsAttr +
          ' value="' +
          escapeHtml(suggestedDollars) +
          '" placeholder="0.00">' +
          "</div>" +
          recipientFieldHtml +
          "</div>";
      }
      actionsHtml =
        '<div class="order-claim-note-field">' +
        '<label class="order-claim-note-label" for="' +
        escapeHtml(noteInputId) +
        '">Resolution note (optional, max 500 chars)</label>' +
        '<input type="text" id="' +
        escapeHtml(noteInputId) +
        '" class="order-claim-note-input" maxlength="500" value="' +
        escapeHtml(resNote) +
        '" placeholder="Short note shown to shopper (e.g. replacement shipped)">' +
        "</div>" +
        '<div class="order-claim-actions">' +
        btnsHtml +
        "</div>" +
        '<div class="order-claim-confirm" hidden>' +
        '<span class="order-claim-confirm-text"></span>' +
        creditFieldsHtml +
        '<div class="order-claim-confirm-buttons">' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--primary order-claim-confirm-btn">Confirm</button>' +
        '<button type="button" class="fulfillment-btn fulfillment-btn--ghost order-claim-cancel-btn">Cancel</button>' +
        "</div>" +
        "</div>";
    }

    item.innerHTML =
      '<div class="order-claim-head">' +
      '<div class="order-claim-title">' +
      '<strong class="order-claim-ref">' +
      escapeHtml(claimId) +
      "</strong>" +
      '<span class="order-claim-meta">' +
      metaParts.join(" &bull; ") +
      "</span>" +
      "</div>" +
      '<span class="order-claim-status-pill" data-claim-status="' +
      escapeHtml(currentStatus) +
      '">' +
      escapeHtml(statusLabel) +
      "</span>" +
      "</div>" +
      (customerNote
        ? '<p class="order-claim-customer-note"><strong>Shopper note:</strong> ' +
          escapeHtml(customerNote) +
          "</p>"
        : "") +
      (isClosed && resNote
        ? '<p class="order-claim-resolution-note"><strong>Resolution note:</strong> ' +
          escapeHtml(resNote) +
          "</p>"
        : "") +
      actionsHtml;

    var claimItemsList = buildClaimItemsListElement(claim);
    if (claimItemsList) {
      var headEl = item.querySelector(".order-claim-head");
      var afterHead =
        headEl && headEl.nextSibling
          ? headEl.nextSibling
          : item.children && item.children.length > 1
            ? item.children[1]
            : null;
      item.insertBefore(claimItemsList, afterHead);
    }

    if (isClosed || !claimId) return item;

    var noteInput = item.querySelector(".order-claim-note-input");
    var creditFieldsWrap = item.querySelector(".order-claim-credit-fields");
    var creditAmtInput = item.querySelector(".order-claim-credit-amount");
    var creditEmailInput = item.querySelector(".order-claim-credit-email");
    var actionsWrap = item.querySelector(".order-claim-actions");
    var confirmWrap = item.querySelector(".order-claim-confirm");
    var confirmText = item.querySelector(".order-claim-confirm-text");
    var confirmBtn = item.querySelector(".order-claim-confirm-btn");
    var cancelBtn = item.querySelector(".order-claim-cancel-btn");
    var actionBtns = item.querySelectorAll(".order-claim-btn");
    var pendingStatus = "";
    var lastTriggerBtn = null;

    function replaceWithUpdatedClaim(nextClaim, alreadyClosed) {
      if (Array.isArray(order.claims)) {
        for (var k = 0; k < order.claims.length; k++) {
          if (order.claims[k] && order.claims[k].id === nextClaim.id) {
            order.claims[k] = nextClaim;
          }
        }
      }
      syncCachedOrderClaim(sessionId, nextClaim);
      if (cardError) {
        cardError.textContent = "";
        cardError.hidden = true;
      }
      var activeEl = document.activeElement;
      var shouldRestoreFocus =
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        (typeof item.contains === "function" && item.contains(activeEl));
      var nextEl = buildClaimRowElement(order, nextClaim, sessionId, cardError);
      if (item.parentNode) {
        item.parentNode.replaceChild(nextEl, item);
        if (shouldRestoreFocus) {
          var nextFocusTarget = nextEl.querySelector(".order-claim-btn:not([disabled])");
          if (!nextFocusTarget) {
            nextFocusTarget =
              nextEl.querySelector(".order-claim-status-pill") ||
              nextEl.querySelector(".order-claim-ref");
            if (nextFocusTarget && !nextFocusTarget.hasAttribute("tabindex")) {
              nextFocusTarget.setAttribute("tabindex", "-1");
            }
          }
          if (nextFocusTarget && typeof nextFocusTarget.focus === "function") {
            nextFocusTarget.focus();
          }
        }
      }
      var nextLabel = CLAIM_STATUS_LABELS_MAP[nextClaim.status] || nextClaim.status;
      setLiveMessage(
        alreadyClosed
          ? "Claim " + claimId + " was already " + nextLabel.toLowerCase() + "."
          : "Claim " + claimId + " updated to " + nextLabel + "."
      );
    }

    Array.from(actionBtns).forEach(function (btn) {
      btn.addEventListener("click", function () {
        pendingStatus = btn.getAttribute("data-claim-action") || "";
        lastTriggerBtn = btn;
        if (!pendingStatus) return;
        var nextLabel = CLAIM_STATUS_LABELS_MAP[pendingStatus] || pendingStatus;
        var needsCreditInputs =
          isStoreCredit &&
          !hasIssuedCredit &&
          (pendingStatus === "approved" || pendingStatus === "resolved");
        if (creditFieldsWrap) creditFieldsWrap.hidden = !needsCreditInputs;
        if (confirmText) {
          if (needsCreditInputs) {
            confirmText.textContent = isGiftRecipient
              ? "Mark " +
                claimId +
                " as " +
                nextLabel +
                " and issue digital store credit to the gift recipient? (No email sent to the gift buyer.)"
              : "Mark " +
                claimId +
                " as " +
                nextLabel +
                " and email a digital store-credit gift card to the shopper?";
          } else {
            confirmText.textContent = isGiftRecipient
              ? "Mark " +
                claimId +
                " as " +
                nextLabel +
                "? (Gift recipient claim — no buyer email will be sent.)"
              : "Mark " + claimId + " as " + nextLabel + " and email the shopper?";
          }
        }
        if (actionsWrap) actionsWrap.hidden = true;
        if (confirmWrap) confirmWrap.hidden = false;
        if (needsCreditInputs && creditAmtInput && typeof creditAmtInput.focus === "function") {
          creditAmtInput.focus();
        } else if (confirmBtn && typeof confirmBtn.focus === "function") {
          confirmBtn.focus();
        }
      });
    });

    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        pendingStatus = "";
        if (creditFieldsWrap) creditFieldsWrap.hidden = true;
        if (confirmWrap) confirmWrap.hidden = true;
        if (actionsWrap) actionsWrap.hidden = false;
        if (lastTriggerBtn && typeof lastTriggerBtn.focus === "function") {
          lastTriggerBtn.focus();
        }
      });
    }

    if (confirmBtn) {
      confirmBtn.addEventListener("click", function () {
        if (!pendingStatus) return;
        var chosenStatus = pendingStatus;
        var renderSeq = fetchSeq;
        if (cardError) {
          cardError.textContent = "";
          cardError.hidden = true;
        }

        var payload = {
          id: claimId,
          status: chosenStatus,
          resolution_note: noteInput ? noteInput.value.trim() : ""
        };
        if (sessionId) payload.session_id = sessionId;

        var needsCreditInputs =
          isStoreCredit &&
          !hasIssuedCredit &&
          (chosenStatus === "approved" || chosenStatus === "resolved");
        if (needsCreditInputs) {
          var rawDollars = creditAmtInput ? Number(creditAmtInput.value) : NaN;
          var creditCents = Number.isFinite(rawDollars) ? Math.round(rawDollars * 100) : 0;
          if (!Number.isInteger(creditCents) || creditCents <= 0) {
            if (cardError) {
              cardError.textContent = "Enter a store credit amount greater than $0.00.";
              cardError.hidden = false;
            }
            if (creditAmtInput && typeof creditAmtInput.focus === "function") {
              creditAmtInput.focus();
            }
            return;
          }
          if (orderTotalCents > 0 && creditCents > orderTotalCents) {
            if (cardError) {
              cardError.textContent =
                "Store credit cannot exceed the order total ($" +
                (orderTotalCents / 100).toFixed(2) +
                ").";
              cardError.hidden = false;
            }
            if (creditAmtInput && typeof creditAmtInput.focus === "function") {
              creditAmtInput.focus();
            }
            return;
          }
          payload.credit_cents = creditCents;
          if (isGiftRecipient) {
            var recipEmail = creditEmailInput ? creditEmailInput.value.trim() : "";
            if (!recipEmail || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(recipEmail)) {
              if (cardError) {
                cardError.textContent =
                  "Enter a valid gift recipient email address to issue store credit.";
                cardError.hidden = false;
              }
              if (creditEmailInput && typeof creditEmailInput.focus === "function") {
                creditEmailInput.focus();
              }
              return;
            }
            payload.recipient_email = recipEmail;
          }
        }

        confirmBtn.disabled = true;
        confirmBtn.textContent = "Saving...";
        if (cancelBtn) cancelBtn.disabled = true;
        if (noteInput) noteInput.disabled = true;
        if (creditAmtInput) creditAmtInput.disabled = true;
        if (creditEmailInput) creditEmailInput.disabled = true;

        fetch("/api/fulfillment/claim", {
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
            return res.json().catch(function () {
              return {};
            });
          })
          .then(function (data) {
            if (renderSeq !== fetchSeq || !readGitHubToken()) return;
            var updatedClaim =
              data && data.claim && typeof data.claim === "object"
                ? data.claim
                : Object.assign({}, claim, {
                    status: chosenStatus,
                    resolution_note: payload.resolution_note
                  });
            replaceWithUpdatedClaim(updatedClaim, false);
          })
          .catch(function (err) {
            if (renderSeq !== fetchSeq || !readGitHubToken()) return;
            var conflictPayload = (err && (err.data || err.payload)) || null;
            if (err && err.status === 409 && conflictPayload && conflictPayload.claim) {
              replaceWithUpdatedClaim(conflictPayload.claim, true);
              return;
            }
            if (creditFieldsWrap) creditFieldsWrap.hidden = true;
            if (confirmWrap) confirmWrap.hidden = true;
            if (actionsWrap) actionsWrap.hidden = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = "Confirm";
            if (cancelBtn) cancelBtn.disabled = false;
            if (noteInput) noteInput.disabled = false;
            if (creditAmtInput) creditAmtInput.disabled = false;
            if (creditEmailInput) creditEmailInput.disabled = false;
            pendingStatus = "";
            if (cardError) {
              cardError.textContent = (err && err.message) || "Failed to update claim.";
              cardError.hidden = false;
            }
          });
      });
    }

    return item;
  }

  function buildClaimsSectionElement(order, sessionId, cardError) {
    var claims = Array.isArray(order && order.claims) ? order.claims : [];
    if (!claims.length) return null;
    var section = document.createElement("div");
    section.className = "order-claims-section";
    section.setAttribute("aria-label", "Order claims");
    var heading = document.createElement("div");
    heading.className = "order-claims-heading";
    heading.textContent =
      claims.length === 1 ? "Order Claim" : "Order Claims (" + claims.length + ")";
    section.appendChild(heading);
    for (var i = 0; i < claims.length; i++) {
      section.appendChild(buildClaimRowElement(order, claims[i], sessionId, cardError));
    }
    return section;
  }

  function setFormHoldLocked(form, locked) {
    if (!form) return;
    var isLocked = Boolean(locked);
    var trackingInput = form.querySelector('input[name="tracking"]');
    var select = form.querySelector('select[name="status"]');
    var submitBtn = form.querySelector('button[type="submit"]');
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

  var HOLD_EMAIL_SKIPPED_LABELS = {
    resend_unconfigured: "email service not configured",
    no_email: "no buyer email on file",
    suppressed: "recipient address suppressed",
    resend_refused: "email service refused delivery",
    resend_error: "email delivery error"
  };

  function formatHoldEmailFeedback(emailInfo) {
    if (!emailInfo || typeof emailInfo !== "object") return "";
    if (emailInfo.emailSent === true) {
      return " Buyer email sent.";
    }
    var rawReason = emailInfo.emailSkippedReason ? String(emailInfo.emailSkippedReason).trim() : "";
    if (rawReason) {
      var reasonText = HOLD_EMAIL_SKIPPED_LABELS[rawReason] || rawReason;
      return " Buyer email not sent (" + reasonText + ").";
    }
    if (emailInfo.emailSent === false) {
      return " Buyer email not sent.";
    }
    return "";
  }

  function buildHoldBannerElement(order, sessionId, card, form, cardError) {
    var cr =
      order && order.change_request && typeof order.change_request === "object"
        ? order.change_request
        : {};
    var crId = cr.id ? String(cr.id) : "";
    var crLabel = holdRequestLabel(cr);
    var crRef = crId ? " (" + escapeHtml(crId) + ")" : "";
    var crResNote = cr.resolution_note ? String(cr.resolution_note).trim() : "";
    var isReschedulePickup = cr.request_type === "reschedule_pickup";
    var isConvertToShipping = cr.request_type === "convert_to_shipping";
    var idSuffix = crId.replace(/[^A-Za-z0-9_-]/g, "") + "-" + Math.floor(Math.random() * 1e5);
    var holdNoteInputId = "hold-note-" + idSuffix;
    var holdMarketInputId = "hold-market-" + idSuffix;

    var banner = document.createElement("div");
    banner.className = "order-gift-note order-fulfillment-hold";
    banner.setAttribute("role", "status");

    var marketFieldHtml = isReschedulePickup
      ? '<div class="order-hold-note-field">' +
        '<label class="order-hold-note-label" for="' +
        escapeHtml(holdMarketInputId) +
        '">New pickup market (optional, max 160 chars)</label>' +
        '<input type="text" id="' +
        escapeHtml(holdMarketInputId) +
        '" class="order-hold-market-input" maxlength="160" placeholder="Leave blank to keep current market">' +
        "</div>"
      : "";

    var actionsHtml = crId
      ? marketFieldHtml +
        '<div class="order-hold-note-field">' +
        '<label class="order-hold-note-label" for="' +
        escapeHtml(holdNoteInputId) +
        '">Resolution note (optional, max 500 chars)</label>' +
        '<input type="text" id="' +
        escapeHtml(holdNoteInputId) +
        '" class="order-hold-note-input" maxlength="500" value="' +
        escapeHtml(crResNote) +
        '" placeholder="Short note included in buyer email (e.g. address updated)">' +
        "</div>" +
        '<div class="order-hold-actions">' +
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

    var isSeatTransfer = cr.request_type === "transfer_seat";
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

    var marketInput = banner.querySelector(".order-hold-market-input");
    var noteInput = banner.querySelector(".order-hold-note-input");
    var actionsWrap = banner.querySelector(".order-hold-actions");
    var confirmWrap = banner.querySelector(".order-hold-confirm");
    var confirmText = banner.querySelector(".order-hold-confirm-text");
    var confirmBtn = banner.querySelector(".order-hold-confirm-btn");
    var cancelBtn = banner.querySelector(".order-hold-cancel-btn");
    var actionBtns = banner.querySelectorAll(".order-hold-btn");
    var pendingAction = "";
    var lastTriggerBtn = null;

    function unlockCardAfterResolution(statusWord, alreadyClosed, emailInfo, nextMarket) {
      var deliveryPatch = null;
      if (!alreadyClosed && statusWord === "resolved") {
        if (isConvertToShipping) {
          deliveryPatch = { delivery: "ship", pickup_market: null };
        } else if (isReschedulePickup && nextMarket) {
          deliveryPatch = { pickup_market: nextMarket };
        }
      }
      order.fulfillment_hold = false;
      order.change_request = null;
      if (deliveryPatch) {
        if (Object.prototype.hasOwnProperty.call(deliveryPatch, "delivery")) {
          order.delivery = deliveryPatch.delivery;
        }
        if (Object.prototype.hasOwnProperty.call(deliveryPatch, "pickup_market")) {
          order.pickup_market = deliveryPatch.pickup_market;
        }
      }
      syncCachedOrderHold(sessionId, false, null, deliveryPatch);
      var replacement = null;
      var targetForm = form;
      if (deliveryPatch && card && typeof card.replaceWith === "function") {
        replacement = renderOrder(order, { showStatusBadge: activeTab === "all" });
        card.replaceWith(replacement);
        applyActiveFilter();
        targetForm = replacement.querySelector("form");
      } else {
        if (banner.parentNode) banner.remove();
        setFormHoldLocked(form, false);
        if (cardError) {
          cardError.textContent = "";
          cardError.hidden = true;
        }
      }
      setLiveMessage(
        alreadyClosed
          ? "Change request " + crId + " was already closed. Shipping unlocked."
          : "Change request " +
              crId +
              " marked " +
              (statusWord === "rejected" ? "declined" : "resolved") +
              ". Shipping unlocked." +
              formatHoldEmailFeedback(emailInfo)
      );
      if (targetForm && (!replacement || !replacement.hidden)) {
        var nextFocus =
          targetForm.querySelector('input[name="tracking"]') ||
          targetForm.querySelector('button[type="submit"]');
        if (nextFocus && typeof nextFocus.focus === "function") {
          nextFocus.focus();
        }
      }
    }

    Array.from(actionBtns).forEach(function (btn) {
      btn.addEventListener("click", function () {
        pendingAction = btn.getAttribute("data-hold-action") || "";
        lastTriggerBtn = btn;
        if (!pendingAction) return;
        if (confirmText) {
          confirmText.textContent =
            pendingAction === "rejected"
              ? "Decline " + crId + ", email the buyer, and unlock shipping?"
              : "Mark " + crId + " as resolved, email the buyer, and unlock shipping?";
        }
        if (actionsWrap) actionsWrap.hidden = true;
        if (confirmWrap) confirmWrap.hidden = false;
        if (confirmBtn && typeof confirmBtn.focus === "function") {
          confirmBtn.focus();
        }
      });
    });

    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        pendingAction = "";
        if (confirmWrap) confirmWrap.hidden = true;
        if (actionsWrap) actionsWrap.hidden = false;
        if (lastTriggerBtn && typeof lastTriggerBtn.focus === "function") {
          lastTriggerBtn.focus();
        }
      });
    }

    if (confirmBtn) {
      confirmBtn.addEventListener("click", function () {
        if (!pendingAction) return;
        var chosenAction = pendingAction;
        var renderSeq = fetchSeq;
        if (cardError) {
          cardError.textContent = "";
          cardError.hidden = true;
        }
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Saving...";
        if (cancelBtn) cancelBtn.disabled = true;
        if (noteInput) noteInput.disabled = true;
        if (marketInput) marketInput.disabled = true;

        var nextPickupMarket = marketInput ? marketInput.value.trim().slice(0, 160) : "";
        var payload = {
          id: crId,
          status: chosenAction,
          resolution_note: noteInput ? noteInput.value.trim() : ""
        };
        if (sessionId) payload.session_id = sessionId;
        if (chosenAction === "resolved" && nextPickupMarket) {
          payload.pickup_market = nextPickupMarket;
        }

        fetch("/api/fulfillment/change-request", {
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
            return res.json().catch(function () {
              return {};
            });
          })
          .then(function (data) {
            if (renderSeq !== fetchSeq || !readGitHubToken()) return;
            unlockCardAfterResolution(
              chosenAction,
              false,
              {
                emailSent:
                  data && typeof data.email_sent === "boolean" ? data.email_sent : undefined,
                emailSkippedReason:
                  data && data.email_skipped_reason ? data.email_skipped_reason : ""
              },
              nextPickupMarket
            );
          })
          .catch(function (err) {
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
            if (noteInput) noteInput.disabled = false;
            if (marketInput) marketInput.disabled = false;
          });
      });
    }

    return banner;
  }

  function applyCardHoldState(card, form, order, sessionId, cardError, changeRequest) {
    var cr =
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
    var cardBody = card.querySelector(".card-body");
    if (!cardBody) return;
    var existingBanner = cardBody.querySelector(".order-fulfillment-hold");
    var newBanner = buildHoldBannerElement(order, sessionId, card, form, cardError);
    if (existingBanner) {
      existingBanner.replaceWith(newBanner);
    } else {
      cardBody.insertBefore(newBanner, cardBody.firstChild);
    }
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
    var orderNote = typeof order.order_note === "string" ? order.order_note.trim() : "";
    var isPickupOrder = Boolean(pickupMarket) || order.delivery === "pickup";
    var canFulfill = tone === "processing" || tone === "ready";
    var defaultStatus =
      status === "ready_for_pickup" && isPickupOrder
        ? "fulfilled"
        : isPickupOrder
          ? "ready_for_pickup"
          : "shipped";
    var renderStatusBadge = showStatusBadge || status === "ready_for_pickup";
    var isHeld = Boolean(order.fulfillment_hold);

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
    } else if (order.delivery === "pickup") {
      contextBits.push('<span class="order-delivery-pill">Local Pickup</span>');
    } else if (order.shipping_address) {
      contextBits.push('<span class="order-delivery-pill">Ship to Customer</span>');
    }
    if (order.is_gift_order) {
      contextBits.push('<span class="order-delivery-pill">Gift Order</span>');
    }
    if (order.hide_prices) {
      contextBits.push('<span class="order-delivery-pill">Hide Prices</span>');
    }

    var contextHtml = contextBits.length
      ? '<div class="order-context-row">' + contextBits.join("") + "</div>"
      : "";

    var giftHtml = giftNote
      ? '<div class="order-gift-note"><strong>Gift note:</strong> ' +
        escapeHtml(giftNote) +
        "</div>"
      : "";

    var orderNoteHtml = orderNote
      ? '<div class="order-note"><strong>Order note:</strong> ' + escapeHtml(orderNote) + "</div>"
      : "";

    var fulfillmentAreaHtml = "";
    if (canFulfill) {
      var disabledAttr = isHeld ? " disabled" : "";
      var formClass = isHeld ? "fulfillment-form fulfillment-form--held" : "fulfillment-form";
      var formAria = isHeld ? ' aria-disabled="true"' : "";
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
        '<option value="ready_for_pickup"' +
        (defaultStatus === "ready_for_pickup" ? " selected" : "") +
        ">Ready for Pickup</option>" +
        '<option value="shipped"' +
        (defaultStatus === "shipped" ? " selected" : "") +
        ">Shipped</option>" +
        '<option value="delivered"' +
        (defaultStatus === "delivered" ? " selected" : "") +
        ">Delivered</option>" +
        '<option value="fulfilled"' +
        (defaultStatus === "fulfilled" ? " selected" : "") +
        ">Fulfilled</option>" +
        "</select>" +
        '<button type="submit" class="fulfillment-btn fulfillment-btn--primary"' +
        disabledAttr +
        ">" +
        escapeHtml(STATUS_LABELS[defaultStatus] || "Mark Shipped") +
        "</button>" +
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

    var cardErrorId = "card-error-" + String(++cardErrorSeq);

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
      (renderStatusBadge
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
      orderNoteHtml +
      fulfillmentAreaHtml +
      '<div id="' +
      escapeHtml(cardErrorId) +
      '" class="card-error" role="alert" hidden></div>' +
      "</div>";

    var copyBtn = card.querySelector(".btn-copy-email");
    if (copyBtn && canCopyEmail) {
      var copyResetTimer = null;
      copyBtn.addEventListener("click", function () {
        if (copyResetTimer) clearTimeout(copyResetTimer);
        copyTextToClipboard(emailText).then(function (ok) {
          copyBtn.textContent = ok ? "Copied!" : "Copy failed";
          setLiveMessage(
            ok
              ? "Copied customer email " + emailText + " to clipboard."
              : "Could not copy customer email to clipboard."
          );
          copyResetTimer = setTimeout(function () {
            copyResetTimer = null;
            copyBtn.textContent = "Copy";
          }, 2000);
        });
      });
    }

    var form = card.querySelector("form");
    var trackingInput = card.querySelector('input[name="tracking"]');
    var select = card.querySelector('select[name="status"]');
    var submitBtn = card.querySelector('button[type="submit"]');
    var cardError = card.querySelector(".card-error");

    var cardBody = card.querySelector(".card-body");
    if (isHeld && cardBody) {
      cardBody.insertBefore(
        buildHoldBannerElement(order, sessionId, card, form, cardError),
        cardBody.firstChild
      );
    }

    if (cardBody && Array.isArray(order.claims) && order.claims.length > 0) {
      var claimsSection = buildClaimsSectionElement(order, sessionId, cardError);
      if (claimsSection) {
        cardBody.insertBefore(claimsSection, cardError || null);
      }
    }

    var printSlipBtn = card.querySelector(".btn-print-slip");
    if (printSlipBtn) {
      printSlipBtn.addEventListener("click", function () {
        if (order.fulfillment_hold) {
          var cr =
            order.change_request && typeof order.change_request === "object"
              ? order.change_request
              : {};
          var crRef = cr.id ? " (" + String(cr.id) + ")" : "";
          var holdWarn =
            "HOLD ACTIVE: " +
            holdRequestLabel(cr) +
            crRef +
            " — resolve or decline the change request before printing a packing slip.";
          if (cardError) {
            cardError.textContent = holdWarn;
            cardError.hidden = false;
          }
          setLiveMessage(holdWarn);
          var holdBtn = card.querySelector(".order-hold-btn");
          if (holdBtn && typeof holdBtn.focus === "function") {
            holdBtn.focus();
          }
          return;
        }
        printPackingSlip(order);
      });
    }

    if (trackingInput) {
      trackingInput.addEventListener("input", function () {
        var val = trackingInput.value ? trackingInput.value.trim() : "";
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

    if (select) {
      select.value = defaultStatus;
    }

    if (select && submitBtn) {
      select.addEventListener("change", function () {
        submitBtn.textContent = STATUS_LABELS[select.value] || "Mark Shipped";
      });
    }

    if (form) {
      form.addEventListener("submit", function (event) {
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
    var candidates = cardEl.querySelectorAll(FOCUSABLE_SELECTOR);
    for (var i = 0; i < candidates.length; i++) {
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
    var cards = Array.from(container.querySelectorAll(".card"));
    var idx = cards.indexOf(removedCard);
    if (idx === -1) return null;
    for (var i = idx + 1; i < cards.length; i++) {
      if (!cards[i].hidden) {
        var nextCtrl = findCardPrimaryControl(cards[i]);
        if (nextCtrl) return nextCtrl;
      }
    }
    for (var j = idx - 1; j >= 0; j--) {
      if (!cards[j].hidden) {
        var prevCtrl = findCardPrimaryControl(cards[j]);
        if (prevCtrl) return prevCtrl;
      }
    }
    return null;
  }

  function focusEmptyStateFallback() {
    if (!container) return;
    var emptyEl = container.querySelector(".empty-state");
    if (emptyEl && typeof emptyEl.focus === "function") {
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
    var button = form.querySelector('button[type="submit"]');
    var input = form.querySelector('input[name="tracking"]');
    var select = form.querySelector('select[name="status"]');
    var tracking = input ? input.value.trim() : "";
    var chosenStatus = select && STATUS_LABELS[select.value] ? select.value : "shipped";

    if (order && order.fulfillment_hold) {
      var heldCr =
        order.change_request && typeof order.change_request === "object"
          ? order.change_request
          : {};
      var heldRef = heldCr.id ? " (" + String(heldCr.id) + ")" : "";
      var heldMsg =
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
          "Order marked " +
            statusDisplayLabel(chosenStatus) +
            " — customer email notification sent."
        );

        if (submittedTab === "all") {
          if (chosenStatus !== "ready_for_pickup" && pendingCount && pendingCount > 0) {
            updateBadgeUI(pendingCount - 1, pendingTruncated);
          }
          var allNextTarget = resolveNextCardFocusTarget(card);
          var replacement = null;
          if (card) {
            replacement = renderOrder(order, { showStatusBadge: true });
            card.replaceWith(replacement);
          }
          applyActiveFilter();
          if (replacement && !replacement.hidden) {
            var repCtrl = findCardPrimaryControl(replacement);
            if (repCtrl && typeof repCtrl.focus === "function") {
              repCtrl.focus();
              return;
            }
          }
          if (allNextTarget && typeof allNextTarget.focus === "function") {
            allNextTarget.focus();
          } else {
            focusEmptyStateFallback();
          }
          return;
        }

        if (chosenStatus === "ready_for_pickup") {
          var pickupNextTarget = resolveNextCardFocusTarget(card);
          var pickupReplacement = null;
          if (card) {
            pickupReplacement = renderOrder(order, { showStatusBadge: false });
            card.replaceWith(pickupReplacement);
          }
          applyActiveFilter();
          if (pickupReplacement && !pickupReplacement.hidden) {
            var pickupCtrl = findCardPrimaryControl(pickupReplacement);
            if (pickupCtrl && typeof pickupCtrl.focus === "function") {
              pickupCtrl.focus();
              return;
            }
          }
          if (pickupNextTarget && typeof pickupNextTarget.focus === "function") {
            pickupNextTarget.focus();
          } else {
            focusEmptyStateFallback();
          }
          return;
        }

        if (card) card.style.opacity = "0.45";
        setTimeout(function () {
          if (renderSeq !== fetchSeq || !readGitHubToken()) return;
          var nextFocusTarget = resolveNextCardFocusTarget(card);
          if (card) card.remove();
          cachedOrders.unfulfilled = cachedOrders.unfulfilled.filter(function (o) {
            return o !== order;
          });
          var remaining = container.querySelectorAll(".card").length;
          updateToolbarAndSummary("unfulfilled", remaining, false);
          if (remaining === 0) {
            container.innerHTML = EMPTY_UNFULFILLED_STATE;
            focusEmptyStateFallback();
          } else {
            applyActiveFilter();
            if (nextFocusTarget && typeof nextFocusTarget.focus === "function") {
              nextFocusTarget.focus();
            } else {
              focusEmptyStateFallback();
            }
          }
        }, 250);
      })
      .catch(function (err) {
        if (renderSeq !== fetchSeq || !readGitHubToken()) return;
        if (
          err &&
          err.status === 409 &&
          err.data &&
          (err.data.change_request || err.data.code === "fulfillment_hold")
        ) {
          var heldCard = form.closest(".card");
          var crData =
            err.data.change_request && typeof err.data.change_request === "object"
              ? err.data.change_request
              : {};
          applyCardHoldState(heldCard, form, order, sessionId, cardError, crData);
          button.textContent = STATUS_LABELS[chosenStatus] || "Mark Shipped";
          if (crData.id && (!err.message || err.message.indexOf(String(crData.id)) === -1)) {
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
    var n = Number(available);
    if (!Number.isFinite(n) || n <= 0) return "inventory-count--out";
    if (n <= 5) return "inventory-count--low";
    return "inventory-count--ok";
  }

  function renderInventoryTable(items, restockSummary) {
    var summaryList = Array.isArray(restockSummary) ? restockSummary : [];
    var untrackedWaiters = summaryList.filter(function (s) {
      return s && !s.tracked && Number(s.waiting) > 0;
    });

    if (!items.length && !untrackedWaiters.length) {
      container.innerHTML = EMPTY_INVENTORY_STATE;
      return;
    }

    var sortedItems = sortInventoryItems(items, sortInventoryLowFirst);

    var fragment = document.createDocumentFragment();
    if (untrackedWaiters.length) {
      var banner = document.createElement("div");
      banner.className = "inventory-waitlist-banner";
      var labelList = untrackedWaiters
        .map(function (s) {
          return String(s.name || s.productId) + " (" + Number(s.waiting) + " waiting)";
        })
        .join(", ");
      banner.textContent = "Restock waitlist on untracked items: " + labelList;
      fragment.appendChild(banner);
    }

    if (!sortedItems.length) {
      var emptyDiv = document.createElement("div");
      emptyDiv.innerHTML = EMPTY_INVENTORY_STATE;
      fragment.appendChild(emptyDiv);
      container.innerHTML = "";
      container.appendChild(fragment);
      return;
    }

    var wrap = document.createElement("div");
    wrap.className = "inventory-table-wrap";

    var table = document.createElement("table");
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

    var tbody = table.querySelector("tbody");

    sortedItems.forEach(function (item) {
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
      var restockWaiting = Number.isFinite(Number(item && item.restockWaiting))
        ? Math.max(0, Math.round(Number(item.restockWaiting)))
        : 0;
      var updated = item && item.updatedAt ? formatOrderDate(item.updatedAt) : "—";
      var feedbackId = "inventory-feedback-" + String(++inventoryFeedbackSeq);

      var tr = document.createElement("tr");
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

      var form = tr.querySelector("form");
      var input = tr.querySelector('input[name="onHand"]');
      var saveBtn = tr.querySelector(".inventory-save-btn");
      var stepBtns = Array.from(tr.querySelectorAll(".inventory-step-btn"));
      var feedbackEl = tr.querySelector(".inventory-row-feedback");
      var availableBadge = tr.querySelector(".inventory-available-badge");
      var updatedCell = tr.querySelector(".inventory-updated");

      if (input) {
        input.addEventListener("input", function () {
          if (input.getAttribute("aria-invalid") !== "true") return;
          var val = String(input.value).trim();
          var parsed = Number(val);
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

      stepBtns.forEach(function (stepBtn) {
        stepBtn.addEventListener("click", function () {
          var delta = Number(stepBtn.getAttribute("data-step") || "0");
          var prevVal = String(input.value);
          var baseVal = /^\d+$/.test(prevVal.trim())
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

      form.addEventListener("submit", function (event) {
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
    var raw = input ? String(input.value).trim() : "";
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
    var nextOnHand = Number(raw);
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

    var previousAvailable = Number.isFinite(Number(item && item.available))
      ? Number(item.available)
      : 0;
    var restockWaiting = Number.isFinite(Number(item && item.restockWaiting))
      ? Math.max(0, Math.round(Number(item.restockWaiting)))
      : 0;

    var renderSeq = fetchSeq;
    saveBtn.disabled = true;
    input.disabled = true;
    if (Array.isArray(stepBtns)) {
      stepBtns.forEach(function (b) {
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
      .catch(function (err) {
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
      .finally(function () {
        if (renderSeq === fetchSeq) {
          saveBtn.disabled = false;
          input.disabled = false;
          if (Array.isArray(stepBtns)) {
            stepBtns.forEach(function (b) {
              b.disabled = false;
            });
          }
          saveBtn.textContent = "Save";
        }
      });
  }

  function runScopedFetch(url, scope, onData, options) {
    var silent = Boolean(options && options.silent);
    if (isLoading && silent) return;
    abortActiveFetch();
    var seq = fetchSeq;
    isLoading = true;
    if (refreshBtn) refreshBtn.disabled = true;

    activeController = new AbortController();
    fetch(url, { headers: getAuthHeaders(), signal: activeController.signal })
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
        lastLoadedAt = new Date();
        onData(data, silent);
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
          if (err && err.status === 401) {
            notifyAdminSessionExpired(401, readGitHubToken());
          }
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

  function fetchOrdersForScope(scope, options) {
    runScopedFetch(
      scope === "unfulfilled"
        ? "/api/unfulfilled-orders"
        : "/api/fulfillment/orders?scope=" + encodeURIComponent(scope),
      scope,
      function (data, silent) {
        var orders = Array.isArray(data.orders) ? data.orders : [];
        cachedOrders[scope === "all" ? "all" : "unfulfilled"] = orders;
        updateToolbarAndSummary(scope, orders.length, Boolean(data.truncated));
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
      },
      options
    );
  }

  function fetchInventory() {
    runScopedFetch("/api/fulfillment/inventory", "inventory", function (data) {
      var payload = extractInventoryPayload(data);
      cachedInventory = payload;
      updateToolbarAndSummary("inventory", payload.items.length, false);
      renderInventoryTable(payload.items, payload.restockSummary);
      applyActiveFilter();
    });
  }

  function renderQuestions(questions) {
    if (!container) return;
    if (!questions || !questions.length) {
      container.innerHTML = '<div class="empty-state">No product questions yet.</div>';
      return;
    }
    var html = questions
      .map(function (q, idx) {
        var qId = String(q && q.id ? q.id : "");
        var safeId = qId.replace(/[^A-Za-z0-9_-]/g, "") || String(idx);
        var answerId = "qa-answer-" + safeId + "-" + idx;
        var statusRaw = String((q && q.status) || "pending")
          .trim()
          .toLowerCase();
        var badgeMod =
          statusRaw === "published"
            ? " order-status-badge--shipped"
            : statusRaw === "rejected"
              ? " order-status-badge--refunded"
              : "";
        var askerName = q && q.askerName ? String(q.askerName) : "Customer";
        return (
          '<article class="card fulfillment-qa-card" data-qa-id="' +
          escapeHtml(qId) +
          '">' +
          '<header class="card-header">' +
          '<div class="card-header-meta">' +
          '<strong class="item-name">' +
          escapeHtml(q && q.productId ? q.productId : "") +
          "</strong>" +
          '<span class="order-date">' +
          escapeHtml(askerName) +
          "</span>" +
          "</div>" +
          '<span class="order-status-badge' +
          badgeMod +
          '">' +
          escapeHtml(statusRaw) +
          "</span>" +
          "</header>" +
          '<div class="card-body">' +
          '<p class="fulfillment-qa-question">' +
          escapeHtml(q && q.question ? q.question : "") +
          "</p>" +
          '<label class="fulfillment-qa-label" for="' +
          escapeHtml(answerId) +
          '">Answer for ' +
          escapeHtml(askerName) +
          "</label>" +
          '<textarea id="' +
          escapeHtml(answerId) +
          '" rows="2" class="fulfillment-qa-answer" data-qa-answer="' +
          escapeHtml(qId) +
          '" placeholder="Write answer to publish...">' +
          escapeHtml((q && q.answer) || "") +
          "</textarea>" +
          '<div class="fulfillment-card-actions">' +
          '<button type="button" class="fulfillment-btn fulfillment-btn--primary" data-qa-moderate="published" data-qa-target="' +
          escapeHtml(qId) +
          '">Publish</button>' +
          '<button type="button" class="fulfillment-btn fulfillment-btn--ghost" data-qa-moderate="rejected" data-qa-target="' +
          escapeHtml(qId) +
          '">Reject</button>' +
          "</div></div></article>"
        );
      })
      .join("");
    container.innerHTML = html;
    container.querySelectorAll("[data-qa-moderate]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-qa-target");
        var status = btn.getAttribute("data-qa-moderate");
        var card = btn.closest ? btn.closest(".card") : null;
        var ansEl = card
          ? card.querySelector(".fulfillment-qa-answer")
          : container.querySelector('[data-qa-answer="' + id + '"]');
        var answer = ansEl ? ansEl.value.trim() : "";
        var tok = readGitHubToken();
        if (!tok) return;
        btn.disabled = true;
        fetch("/api/fulfillment/questions/moderate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + tok
          },
          body: JSON.stringify({ id: id, status: status, answer: answer })
        })
          .then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            setLiveMessage("Question updated (" + status + ").");
            fetchQuestions();
          })
          .catch(function () {
            setLiveMessage("Could not update question.");
            btn.disabled = false;
          });
      });
    });
  }

  function fetchQuestions() {
    runScopedFetch("/api/fulfillment/questions", "questions", function (data) {
      var questions = Array.isArray(data && data.questions) ? data.questions : [];
      updateToolbarAndSummary("questions", questions.length, false);
      renderQuestions(questions);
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
    var token = readGitHubToken();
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
    } else if (activeTab === "questions") {
      container.innerHTML = '<div class="empty-state">Loading product questions...</div>';
      fetchQuestions();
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

    for (var ic = 0; ic < inventoryChipButtons.length; ic++) {
      (function (chip) {
        chip.addEventListener("click", function () {
          activeInventoryFilter = chip.getAttribute("data-inventory-filter") || "all";
          for (var k = 0; k < inventoryChipButtons.length; k++) {
            var btn = inventoryChipButtons[k];
            var active =
              (btn.getAttribute("data-inventory-filter") || "all") === activeInventoryFilter;
            btn.setAttribute("aria-pressed", active ? "true" : "false");
          }
          applyActiveFilter();
        });
      })(inventoryChipButtons[ic]);
    }

    if (inventorySortLowBtn) {
      inventorySortLowBtn.addEventListener("click", function () {
        sortInventoryLowFirst = !sortInventoryLowFirst;
        inventorySortLowBtn.setAttribute("aria-pressed", sortInventoryLowFirst ? "true" : "false");
        if (activeTab === "inventory" && cachedInventory.items.length) {
          renderInventoryTable(cachedInventory.items, cachedInventory.restockSummary);
          applyActiveFilter();
        }
      });
    }

    if (inventoryPrintPrepBtn) {
      inventoryPrintPrepBtn.addEventListener("click", function () {
        if (!packingSlipEl || !cachedInventory.items.length) return;
        printSheetHtml(buildMarketPrepSheetHtml(cachedInventory.items));
      });
    }

    if (copyMarketsBtn) {
      copyMarketsBtn.addEventListener("click", function () {
        copyMarketsBtn.disabled = true;
        fetch("/assets/data/events.json", { cache: "no-store" })
          .then(function (res) {
            if (!res.ok) throw new Error("Could not load events.");
            return res.json();
          })
          .then(function (data) {
            var built = buildMarketSocialPost(data);
            if (!built.count || !built.text) {
              setLiveMessage(
                "No upcoming markets on the calendar yet — add one under Markets & Pop-Ups first."
              );
              return;
            }
            var successMsg =
              "Copied upcoming market schedule (" +
              built.count +
              (built.count === 1 ? " event" : " events") +
              ") to clipboard.";
            return copyTextToClipboard(built.text).then(function (copied) {
              if (copied) {
                setLiveMessage(successMsg);
              } else {
                setLiveMessage(
                  "Browser blocked automatic clipboard access — tap Copy Market Post again or copy from yallternativeliving.com/events.html."
                );
              }
            });
          })
          .catch(function () {
            setLiveMessage("Couldn't copy market schedule right now — try again.");
          })
          .finally(function () {
            copyMarketsBtn.disabled = false;
          });
      });
    }

    if (moreMenuBtn && actionsMenuEl) {
      moreMenuBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        setHeaderMenuOpen(!isHeaderMenuOpen(), false);
      });
    }

    if (secondaryActionsEl) {
      secondaryActionsEl.addEventListener("click", function (event) {
        if (!event || !event.target || !event.target.closest("button, a")) return;
        if (isHeaderMenuOpen()) {
          setHeaderMenuOpen(false, true);
        }
      });
    }

    document.addEventListener("click", function (event) {
      if (!isHeaderMenuOpen()) return;
      if (actionsMenuEl && !actionsMenuEl.contains(event.target)) {
        setHeaderMenuOpen(false, false);
      }
    });

    document.addEventListener("keydown", function (event) {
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
      var userStorageKey = adminSession && adminSession.USER_STORAGE_KEY;
      if (!event || !event.key || (userStorageKey && event.key === userStorageKey)) {
        syncAuthState();
      }
    });
    if (adminSession) {
      adminSession.onSessionExpired(
        function () {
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
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) syncAuthState();
    });

    var authCheckTimer = null;
    var observer = new MutationObserver(function () {
      if (isOpen) syncInertBackgroundChildren();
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

/**
 * @fileoverview Client-side order lookup and history display for orders.html.
 *
 * Loaded `defer`, after main.js and cart.js (both also deferred, so
 * window.YLCart and window.YL_PRODUCTS exist by the time this runs).
 *
 * No accounts, no passwords. Two states on one page:
 *   1. No token in the URL: an email form. It POSTs the address to
 *      /api/orders/request-link and shows the SAME confirmation whatever
 *      the Worker knew about that address -- the page never says "we have
 *      orders for you" or "we don't", because that would make the form a
 *      way to test whether an address has shopped here.
 *   2. ?token= in the URL (from the emailed link): the token is read, then
 *      scrubbed from the address bar before anything else happens, and
 *      GET /api/orders?token= paints the list -- date, items with
 *      quantities and unit prices, total, status, a tracking link when
 *      the parcel has one, a Reorder button, and the points balance when
 *      the loyalty switch is on. The token works once; a refresh shows
 *      the form again with a note saying why (OPENED_FLAG below).
 *      While the list loads, and when the link turns out to be spent, the
 *      answer sits ABOVE the email card with the card hidden or under it:
 *      it used to render below the card, off the bottom of every phone.
 *
 * NOTHING HERE MAY USE innerHTML WITH A SERVER STRING. Line names come
 * from Stripe by way of the catalog and tracking links from metadata a
 * human typed, so every value is set with textContent and the one href
 * goes through safeLinkUrl (http(s) only). The page sends NO analytics
 * event of its own; the pageview the tracker records drops the query
 * string (data-exclude-search), and the token is gone from the URL
 * before the page settles anyway.
 */
(function () {
  "use strict";

  var LINK_ENDPOINT = "/api/orders/request-link";
  var LIST_ENDPOINT = "/api/orders";
  var CONTACT_EMAIL = "orders@yallternativeliving.com";
  /* sessionStorage, this tab only: holds the short-lived read-only
     sessionToken minted when the one-time emailed link is burned (plus
     OPENED_FLAG as a fallback if no sessionToken was issued). Never an
     email address, never in the URL. */
  var OPENED_FLAG = "yl_orders_link_opened";
  var SESSION_TOKEN_KEY = "yl_orders_session_token";

  /**
   * Translates a dictionary key with variable substitution or fallback.
   *
   * Renders a dictionary key through the translator (window.YL_T) with
   * English as the fallback -- the same helper cart.js uses.
   *
   * @param {string} key Dictionary key to translate.
   * @param {?Object<string, *>=} vars Interpolation variables for the translation.
   * @param {string=} fallbackEn Default English string if key is untranslated.
   * @return {string} Translated string or fallback text.
   */
  function tr(key, vars, fallbackEn) {
    if (vars) templates[fallbackEn] = { key: key, vars: vars };
    var t = typeof window !== "undefined" ? window.YL_T : null;
    /* English is written here, with its plurals; the dictionary's English
       ("Your orders (1)") is only what a translation is made from. */
    if (typeof t !== "function" || !inSpanish()) return fallbackEn;
    var out;
    try {
      out = t(key, vars || {});
    } catch (e) {
      return fallbackEn;
    }
    if (typeof out !== "string" || !out || out === key) return fallbackEn;
    /* Until the Spanish has loaded, t() answers with the dictionary's English. */
    if (vars) templates[out] = { key: key, vars: vars };
    return out;
  }

  /* English line -> the template that says it in another language. The page
     is often drawn before the dictionary has loaded, and the translator can
     only match whole phrases, so a line with a date or a total in it needs
     its template on the element (see el()) to be translated later. */
  var templates = {};

  /** @return {boolean} Whether the shopper reads the site in Spanish. */
  function inSpanish() {
    try {
      return localStorage.getItem("yl-lang") === "es";
    } catch (e) {
      void e;
      return false;
    }
  }

  /**
   * Checks whether a site configuration feature flag is enabled.
   *
   * @param {string} name Name of the feature flag property on window.YL_CONTENT.site.
   * @return {boolean} True if the feature flag is not explicitly disabled.
   */
  function siteFlagEnabled(name) {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    return site[name] !== false;
  }

  /**
   * Formats a monetary amount in cents into a currency display string.
   *
   * Returns "$25" for whole dollars and "$12.34" when there are cents -- the rule
   * every price on the site follows; uses Intl.NumberFormat for any other currency.
   *
   * @param {number|string} cents Price in smallest currency unit (e.g. cents).
   * @param {?string=} currency Currency code, defaults to 'usd'.
   * @return {string} Formatted monetary string, or empty string if invalid.
   */
  function money(cents, currency) {
    var value = Number(cents);
    if (!isFinite(value)) return "";
    var code = String(currency || "usd").toUpperCase();
    if (code === "USD") {
      var whole = Math.round(value);
      return whole % 100 === 0 ? "$" + whole / 100 : "$" + (whole / 100).toFixed(2);
    }
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(
        value / 100
      );
    } catch (e) {
      void e;
      return code + " " + (value / 100).toFixed(2);
    }
  }

  /**
   * Formats a Unix timestamp in seconds into a human-readable localized date.
   *
   * @param {number|string} seconds Epoch timestamp in seconds.
   * @return {string} Localized long date string, or empty string on failure.
   */
  function placedOn(seconds) {
    var n = Number(seconds);
    if (!isFinite(n) || n <= 0) return "";
    var date = new Date(n * 1000);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(inSpanish() ? "es" : undefined, {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    } catch (e) {
      void e;
      return date.toISOString().slice(0, 10);
    }
  }

  /**
   * Maps an order fulfillment or payment status to a localized display label.
   *
   * The same words order-status.html uses for the same metadata, so an order
   * never reads "Shipped" on one page and something else on the other.
   *
   * @param {?string} status Raw order status string from backend metadata.
   * @return {string} Localized status label.
   */
  function statusWords(status) {
    var s = String(status || "")
      .trim()
      .toLowerCase();
    if (s === "shipped" || s === "fulfilled") return tr("orders.shipped", null, "Shipped");
    if (s === "delivered") return tr("orders.delivered", null, "Delivered");
    if (s === "refunded") return tr("orders.refunded", null, "Refunded");
    if (s === "cancelled" || s === "canceled") return tr("orders.cancelled", null, "Cancelled");
    /* A disputed order fell through to "Paid, being packed". */
    if (s === "disputed") return tr("orders.disputed", null, "Under review");
    /* The webhook writes this once the card issuer sides with the buyer:
       the money went back, and "Paid, being packed" was untrue twice over. */
    if (s === "disputed_lost") return tr("orders.refunded", null, "Refunded");
    return tr("orders.processing", null, "Paid, being packed");
  }

  /**
   * Sanitizes an external URL to ensure it only uses http or https protocols.
   *
   * A `javascript:` tracking link typed into Stripe metadata must never become
   * a clickable href on the page.
   *
   * @param {?string} value Potential URL string to sanitize.
   * @return {string} Sanitized absolute HTTP/HTTPS URL, or empty string if invalid.
   */
  function safeLinkUrl(value) {
    if (typeof value !== "string" || !value) return "";
    try {
      var url = new URL(value, window.location.href);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch (e) {
      void e;
      return "";
    }
  }

  /**
   * Creates an HTML element with optional class name and text content.
   *
   * @param {string} tag HTML tag name to create.
   * @param {?string=} className Optional CSS class name string.
   * @param {?string=} text Optional text content to assign via textContent.
   * @return {!HTMLElement} The newly created DOM element.
   */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    var tpl = templates[text];
    if (tpl && typeof node.setAttribute === "function") {
      node.setAttribute("data-i18n-tpl", tpl.key);
      node.setAttribute("data-i18n-vars", JSON.stringify(tpl.vars));
    }
    return node;
  }

  /** An aria-label, with the template that translates it when it has one. */
  function label(node, text) {
    node.setAttribute("aria-label", text);
    var tpl = templates[text];
    if (!tpl) return;
    node.setAttribute("data-i18n-tpl-aria-label", tpl.key);
    node.setAttribute("data-i18n-vars", JSON.stringify(tpl.vars));
  }

  /**
   * Generates a pre-filled mailto URI for manual customer support requests.
   *
   * @return {string} Encoded mailto URL string.
   */
  function mailtoHref() {
    return (
      "mailto:" +
      CONTACT_EMAIL +
      "?subject=" +
      encodeURIComponent("My orders") +
      "&body=" +
      encodeURIComponent("Hi! I'd like to see my past orders. The email I ordered with is: ")
    );
  }

  /* ---------------------------------------------------------- the catalog */

  /**
   * Resolves a product or bundle ID against the in-memory catalog data.
   *
   * @param {string} id Product or bundle identifier.
   * @return {?Object} Matching catalog entry item or null if not found.
   */
  function catalogEntry(id) {
    var cat = window.YL_PRODUCTS || {};
    var lists = [cat.products, cat.bundles];
    for (var i = 0; i < lists.length; i++) {
      var list = Array.isArray(lists[i]) ? lists[i] : [];
      for (var j = 0; j < list.length; j++) {
        if (list[j] && list[j].id === id) return list[j];
      }
    }
    return null;
  }

  /**
   * Converts past order line items into cart item structures for reordering.
   *
   * Maps lines into live catalog entries (name, price, image, category), matching
   * purchased options by label against current catalog options. Lines marked
   * non-reorderable (gift cards, boxes, customized sets) or out of stock are
   * skipped and tallied.
   *
   * @param {!Object} order Order record containing items list and metadata.
   * @return {{items: !Array<!Object>, skipped: number}} Reorder plan with items and count of skipped lines.
   */
  function cartLinesFor(order) {
    var items = [];
    var skipped = 0;
    var lines = (order && order.items) || [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i] || {};
      var entry = line.reorderable && line.productId ? catalogEntry(line.productId) : null;
      if (!entry || entry.inStock === false || entry.comingSoon === true) {
        skipped++;
        continue;
      }
      var cartLine = {
        id: entry.id,
        name: entry.name || line.name || entry.id,
        price: Number(entry.price) || 0,
        image: entry.image || "",
        category: entry.category || "",
        qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
      };
      if (typeof entry.stock === "number" && entry.stock > 0) cartLine.maxQty = entry.stock;
      var options =
        entry.variants && Array.isArray(entry.variants.options) ? entry.variants.options : null;
      if (options && options.length) {
        var wanted = String(line.variant || "").trim();
        var opt = null;
        for (var k = 0; k < options.length; k++) {
          var o = options[k] || {};
          if (o.label === wanted || o.name === wanted || o.id === wanted) {
            opt = o;
            break;
          }
        }
        if (!opt || opt.inStock === false || opt.soldOut === true) {
          skipped++;
          continue;
        }
        cartLine.variantName = entry.variants.name || entry.variants.label || "Option";
        cartLine.variantLabel = opt.label || wanted;
        cartLine.variantDelta = Number(opt.priceDelta) || 0;
      }
      items.push(cartLine);
    }
    return { items: items, skipped: skipped };
  }

  /**
   * Adds eligible items from a past order into the active shopping cart.
   *
   * @param {!Object} order Order data structure containing line items.
   * @param {?HTMLElement=} statusEl Optional DOM element for displaying status feedback.
   * @return {{items: !Array<!Object>, skipped: number}} Resulting reorder plan.
   */
  function reorder(order, statusEl) {
    var plan = cartLinesFor(order);
    if (!plan.items.length) {
      if (statusEl) {
        statusEl.textContent = tr(
          "orders.nothingToReorder",
          null,
          "Nothing from this order can go straight back in the cart. Gift cards, boxes, and gift sets are picked fresh from the shop."
        );
      }
      return plan;
    }
    if (window.YLCart && typeof window.YLCart.addItems === "function") {
      window.YLCart.addItems(plan.items);
    }
    if (statusEl) {
      statusEl.textContent = plan.skipped
        ? tr(
            "orders.reorderedSome",
            { count: plan.items.length, skipped: plan.skipped },
            plan.items.length +
              (plan.items.length === 1 ? " item" : " items") +
              " added to your cart. " +
              plan.skipped +
              " could not be re-added (sold out, changed, or picked fresh from the shop)."
          )
        : tr(
            "orders.reorderedAll",
            { count: plan.items.length },
            "Added to your cart. Same order, same good stuff."
          );
    }
    return plan;
  }

  /* ---------------------------------------------------------- rendering */

  /**
   * The short order number: the last 8 letters and digits of the Stripe
   * Checkout Session ID, upper-cased.
   *
   * This is the SAME number the confirmation email leads with
   * (workers/routes/stripe-webhook.js shortOrderRef, which prints it as
   * "#A1B2C3D4") and the one thank-you.html shows. It used to be a
   * 12-character mixed-case tail here, so one order carried three different
   * "order numbers" depending on where the shopper looked (rendered-page
   * audit, 2026-12-11). Keep the three in step.
   *
   * @param {?string} sessionId Stripe Checkout Session ID (e.g. cs_live_...).
   * @return {string} Short order number without the "#", or "" if unavailable.
   */
  function shortOrderRef(sessionId) {
    var clean = String(sessionId || "").replace(/[^A-Za-z0-9]/g, "");
    if (!clean) return "";
    return clean.slice(-8).toUpperCase();
  }

  /**
   * Marks the selected order card as active for printing, invokes window.print(),
   * and clears the marker on afterprint (plus a timeout fallback).
   *
   * @param {!HTMLElement} card Order card element to mark active for printing.
   * @return {void}
   */
  function printOrderCard(card) {
    if (!card) return;
    var active = document.querySelectorAll(".orders-card[data-print-active]");
    for (var i = 0; i < active.length; i++) {
      active[i].removeAttribute("data-print-active");
    }
    card.setAttribute("data-print-active", "true");
    var cleaned = false;
    var fallbackTimer = null;

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      card.removeAttribute("data-print-active");
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("afterprint", cleanup);
      }
    }

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("afterprint", cleanup);
    }
    fallbackTimer = setTimeout(cleanup, 1500);
    if (typeof window !== "undefined" && typeof window.print === "function") {
      try {
        window.print();
      } catch (e) {
        void e;
        cleanup();
      }
    } else {
      cleanup();
    }
  }

  /**
   * Renders an order summary card into an article DOM element.
   *
   * @param {!Object} order Individual order record to render.
   * @return {!HTMLElement} The constructed order card DOM node.
   */
  function renderOrder(order) {
    var card = el("article", "orders-card");
    var head = el("div", "orders-card-head");
    var when = placedOn(order.placedAt);
    var ref = shortOrderRef(order.sessionId);
    head.appendChild(
      el(
        "h3",
        "orders-card-title",
        when ? tr("orders.placedOn", { date: when }, "Placed " + when) : "Order"
      )
    );
    head.appendChild(el("span", "orders-status", statusWords(order.status)));
    card.appendChild(head);
    /* The number the confirmation email calls this order, so a shopper with
       three cards and one email can tell which is which. */
    if (ref) {
      card.appendChild(
        el("p", "orders-card-ref", tr("orders.orderNumber", { ref: ref }, "Order #" + ref))
      );
    }

    var items = Array.isArray(order.items) ? order.items : [];
    if (items.length) {
      var list = el("ul", "orders-items");
      for (var i = 0; i < items.length; i++) {
        var line = items[i] || {};
        var qty = Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1;
        var li = el("li", "orders-item");
        li.appendChild(
          el("span", "orders-item-name", String(line.name == null ? "Item" : line.name))
        );
        var unit = money(line.unitCents, order.currency);
        li.appendChild(
          el("span", "orders-item-qty", unit ? "× " + qty + " · " + unit + " each" : "× " + qty)
        );
        list.appendChild(li);
      }
      card.appendChild(list);
    } else {
      card.appendChild(
        el(
          "p",
          "muted",
          tr("orders.noLines", null, "The line items for this order are on its status page.")
        )
      );
    }

    var total = money(order.amountTotalCents, order.currency);
    if (total)
      card.appendChild(
        el("p", "orders-total", tr("orders.total", { total: total }, "Total: " + total))
      );

    var actions = el("div", "orders-actions");
    var track = safeLinkUrl(order.trackingUrl);
    if (track) {
      var a = el("a", "btn btn-primary btn-sm", tr("orders.track", null, "Track this shipment"));
      a.setAttribute("href", track);
      a.setAttribute("rel", "noopener noreferrer");
      a.setAttribute("target", "_blank");
      actions.appendChild(a);
    }
    var reorderBtn = el(
      "button",
      "btn btn-outline btn-sm orders-reorder-btn",
      tr("orders.reorder", null, "Reorder")
    );
    reorderBtn.type = "button";
    reorderBtn.setAttribute("data-session-id", String(order.sessionId || ""));
    actions.appendChild(reorderBtn);

    var printBtn = el(
      "button",
      "btn btn-outline btn-sm orders-print-btn",
      tr("orders.printReceipt", null, "Print Receipt")
    );
    printBtn.type = "button";
    label(
      printBtn,
      ref
        ? tr("orders.printReceiptAria", { ref: ref }, "Print Receipt for order " + ref)
        : when
          ? tr(
              "orders.printReceiptDateAria",
              { date: when },
              "Print Receipt for order placed " + when
            )
          : tr("orders.printReceipt", null, "Print Receipt")
    );
    printBtn.addEventListener("click", function () {
      printOrderCard(card);
    });
    actions.appendChild(printBtn);

    if (order.sessionId) {
      var status = el("a", "orders-status-link", tr("orders.statusLink", null, "Order status"));
      status.setAttribute(
        "href",
        "order-status.html?session_id=" + encodeURIComponent(order.sessionId)
      );
      actions.appendChild(status);
    }

    var helpLink = el("a", "orders-help-link", tr("orders.needHelp", null, "Need help?"));
    helpLink.setAttribute(
      "href",
      ref ? "/contact.html?order=" + encodeURIComponent(ref) : "/contact.html"
    );
    label(
      helpLink,
      ref
        ? tr("orders.needHelpAria", { ref: ref }, "Need help? Contact us about order " + ref)
        : when
          ? tr(
              "orders.needHelpDateAria",
              { date: when },
              "Need help? Contact us about order placed " + when
            )
          : tr("orders.needHelpGenericAria", null, "Need help? Contact us about this order")
    );
    actions.appendChild(helpLink);

    card.appendChild(actions);

    var note = el("p", "orders-reorder-note", "");
    note.setAttribute("role", "status");
    note.hidden = true;
    card.appendChild(note);
    reorderBtn.addEventListener("click", function () {
      note.hidden = false;
      reorder(order, note);
    });
    return card;
  }

  /**
   * Renders the loyalty points balance card for the order history view.
   *
   * @param {!Object} loyalty Loyalty account data containing balance and reward thresholds.
   * @return {!HTMLElement} The rendered loyalty balance container DOM node.
   */
  function renderLoyalty(loyalty) {
    var box = el("div", "orders-loyalty");
    var points = Number(loyalty.balance) || 0;
    box.appendChild(
      el(
        "p",
        "orders-loyalty-balance",
        tr("orders.points", { points: points }, "Alt-Points balance: " + points)
      )
    );
    var toGo = Number(loyalty.pointsToReward);
    var reward = money(loyalty.rewardCents, "usd");
    if (isFinite(toGo) && toGo > 0 && reward) {
      box.appendChild(
        el(
          "p",
          "muted",
          tr(
            "orders.pointsToGo",
            { points: toGo, reward: reward },
            toGo + " more and a " + reward + " code lands in your inbox on its own."
          )
        )
      );
    } else if (reward) {
      box.appendChild(
        el(
          "p",
          "muted",
          tr(
            "orders.pointsReady",
            null,
            "Your next reward code is on its way, or already in your inbox."
          )
        )
      );
    }
    return box;
  }

  /**
   * Renders the complete order list and loyalty details into the target container.
   *
   * @param {!HTMLElement} container Destination element to mount orders.
   * @param {?Object} data Orders payload returned from the backend.
   * @return {void}
   */
  function renderOrders(container, data) {
    while (container.firstChild) container.removeChild(container.firstChild);
    var orders = data && Array.isArray(data.orders) ? data.orders : [];
    var heading = el(
      "h2",
      "orders-list-heading",
      orders.length
        ? tr(
            "orders.heading",
            { count: orders.length },
            orders.length === 1 ? "Your order" : "Your " + orders.length + " orders"
          )
        : tr("orders.none", null, "No orders yet")
    );
    container.appendChild(heading);
    if (data && data.loyalty) container.appendChild(renderLoyalty(data.loyalty));
    if (!orders.length) {
      container.appendChild(
        el(
          "p",
          "muted",
          tr("orders.noneText", null, "Nothing has been placed with this address on the site yet.")
        )
      );
      return;
    }
    var list = el("div", "orders-list");
    for (var i = 0; i < orders.length; i++) list.appendChild(renderOrder(orders[i] || {}));
    container.appendChild(list);
  }

  /**
   * Renders an informational or error notice inside the specified container.
   *
   * @param {!HTMLElement} container Destination DOM element.
   * @param {string} text Message text to display.
   * @param {boolean} withMail Whether to append a customer support email link.
   * @return {void}
   */
  function renderNotice(container, text, withMail) {
    while (container.firstChild) container.removeChild(container.firstChild);
    var p = el("p", "orders-notice", text);
    if (withMail) {
      p.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUs", null, "Email us"));
      a.setAttribute("href", mailtoHref());
      p.appendChild(a);
      p.appendChild(
        document.createTextNode(tr("orders.emailUsTail", null, " and we'll look it up by hand."))
      );
    }
    container.appendChild(p);
  }

  /* ---------------------------------------------------------- the network */

  /**
   * Sends an HTTP fetch request and parses JSON response data safely.
   *
   * @param {string} url Destination endpoint URL.
   * @param {?Object=} options Fetch request init options.
   * @return {!Promise<{status: number, data: ?Object}>} Promise resolving to status and parsed data.
   */
  function request(url, options) {
    var doFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
    if (!doFetch) return Promise.reject(new Error("fetch unavailable"));
    return doFetch(url, options).then(function (res) {
      var status = res && typeof res.status === "number" ? res.status : 0;
      if (!res || typeof res.json !== "function") return { status: status, data: null };
      return res.json().then(
        function (data) {
          return { status: status, data: data };
        },
        function () {
          return { status: status, data: null };
        }
      );
    });
  }

  /**
   * Requests an order lookup magic link email for the given address.
   *
   * @param {string} email Customer email address to send magic link to.
   * @param {string=} turnstileToken Optional Cloudflare Turnstile response token.
   * @return {!Promise<{status: number, data: ?Object}>} Network response promise.
   */
  function requestLink(email, turnstileToken) {
    var payload = { email: email };
    if (typeof turnstileToken === "string" && turnstileToken.trim()) {
      payload["cf-turnstile-response"] = turnstileToken.trim();
    }
    return request(LINK_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Fetches order history records associated with either a one-time magic-link
   * token (query parameter) or a tab-scoped read-only session token (Bearer header).
   *
   * @param {string} token One-time magic-link token or read-only session token.
   * @param {boolean=} asSession True to send as Authorization Bearer header.
   * @return {!Promise<{status: number, data: ?Object}>} Network response promise.
   */
  function loadOrders(token, asSession) {
    if (asSession) {
      return request(LIST_ENDPOINT, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: "Bearer " + token },
        cache: "no-store"
      });
    }
    return request(LIST_ENDPOINT + "?token=" + encodeURIComponent(token), {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
  }

  /**
   * Extracts the one-time token from query parameters and removes it from the browser URL.
   *
   * Scrubs the token before the page settles so it lands in no screenshot, no shared link,
   * and no history entry.
   *
   * @return {string} Extracted token string, or empty string if absent.
   */
  function takeTokenFromUrl() {
    var token = "";
    try {
      var params = new URLSearchParams(window.location.search);
      token = params.get("token") || "";
      if (token && window.history && typeof window.history.replaceState === "function") {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch (e) {
      void e;
    }
    return token;
  }

  /* ---------------------------------------------------------- the page */

  /**
   * Initializes the orders page forms, event listeners, and token loading flow.
   *
   * @return {void}
   */
  function init() {
    var form = document.getElementById("ordersRequestForm");
    var emailInput = document.getElementById("ordersEmailInput");
    var submitBtn = document.getElementById("ordersRequestBtn");
    var errorEl = document.getElementById("ordersRequestError");
    var confirmEl = document.getElementById("ordersRequestConfirm");
    var card = document.getElementById("ordersRequestCard");
    var resultSection = document.getElementById("ordersResultSection");
    var listEl = document.getElementById("ordersList");
    if (!form || !listEl) return;

    /**
     * Unhides the result section containing orders and notices.
     *
     * @return {void}
     */
    function showList() {
      if (resultSection) resultSection.hidden = false;
    }

    if (!siteFlagEnabled("enableOrderHistory")) {
      if (card) card.hidden = true;
      showList();
      renderNotice(
        listEl,
        tr("orders.off", null, "Order history is switched off right now."),
        true
      );
      return;
    }

    /* Shipped disabled: with JavaScript off the form would GET itself and put
       the shopper's email in the URL. */
    if (submitBtn) submitBtn.disabled = false;

    /* The message alone was not tied to the field: no aria-invalid, no
       aria-describedby, so a screen reader heard the alert once and then
       found an ordinary email box. `aboutField` is false for a failure that
       is not the address's fault (the Worker is down, too many requests). */
    function showRequestError(text, aboutField) {
      if (errorEl) {
        errorEl.textContent = text;
        errorEl.hidden = false;
      }
      if (emailInput && aboutField) {
        emailInput.setAttribute("aria-invalid", "true");
        emailInput.setAttribute("aria-describedby", "ordersRequestError ordersEmailHint");
      }
    }
    /* The button was disabled while it sent, which dropped keyboard focus to
       <body>: leave it on the answer. */
    function focusError() {
      if (!errorEl || typeof errorEl.focus !== "function") return;
      errorEl.setAttribute("tabindex", "-1");
      errorEl.focus();
    }
    function clearRequestError() {
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      }
      if (emailInput) {
        emailInput.removeAttribute("aria-invalid");
        emailInput.setAttribute("aria-describedby", "ordersEmailHint");
      }
    }
    /* "Try again in a minute" on its own was a dead end when a minute did
       not fix it: the failure now carries the address a person answers. */
    function showSendFailure() {
      showRequestError(
        tr(
          "orders.sendFailed",
          null,
          "We couldn't send a link just now. Try again in a minute, or"
        ),
        false
      );
      if (!errorEl) return;
      errorEl.appendChild(document.createTextNode(" "));
      var a = el("a", "", tr("orders.emailUsLower", null, "email us"));
      a.setAttribute("href", mailtoHref());
      errorEl.appendChild(a);
      errorEl.appendChild(
        document.createTextNode(
          tr("orders.sendFailedTail", null, " from the address you ordered with.")
        )
      );
    }

    /* The bot check can take several seconds before the request even
       leaves; a disabled button with its label unchanged read as a dead
       page. The label lives in a <span> beside the icon. */
    var btnLabelEl =
      submitBtn && typeof submitBtn.querySelector === "function"
        ? submitBtn.querySelector("span")
        : null;
    var btnLabelText = btnLabelEl ? btnLabelEl.textContent : "";
    function setSending(on) {
      if (submitBtn) submitBtn.disabled = on;
      if (btnLabelEl) {
        btnLabelEl.textContent = on
          ? tr("orders.sending", null, "Sending your link…")
          : btnLabelText;
      }
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var email = emailInput ? String(emailInput.value || "").trim() : "";
      clearRequestError();
      if (!email || email.indexOf("@") === -1 || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email)) {
        showRequestError(
          tr("orders.badEmail", null, "Please enter the email address you ordered with."),
          true
        );
        if (emailInput) emailInput.focus();
        return;
      }
      setSending(true);
      /* Wait for the Turnstile token rather than reading whatever exists at
         this instant: the widget only loads on the first focus in the form,
         so a quick or autofilled submit went out with none and the Worker
         answered 403 (2026-12 audit). */
      var telemetry = window.YL_TELEMETRY;
      var tokenReady =
        telemetry && typeof telemetry.waitForTurnstileToken === "function"
          ? telemetry.waitForTurnstileToken(form)
          : Promise.resolve(
              telemetry && typeof telemetry.getTurnstileToken === "function"
                ? telemetry.getTurnstileToken(form)
                : ""
            );
      var resetTs = function () {
        if (window.YL_TELEMETRY && typeof window.YL_TELEMETRY.resetTurnstile === "function") {
          window.YL_TELEMETRY.resetTurnstile(form);
        }
      };
      tokenReady
        .then(function (tsToken) {
          if (!tsToken && typeof form.querySelector === "function") {
            var tsField = form.querySelector('input[name="cf-turnstile-response"]');
            if (tsField && typeof tsField.value === "string") tsToken = tsField.value.trim();
          }
          return requestLink(email, tsToken);
        })
        .then(
          function (res) {
            resetTs();
            setSending(false);
            /* The Worker's own { ok: true }, not just a 200 (which any proxy
               page can produce): see the same rule in main.js. */
            if (res.status === 200 && res.data && res.data.ok === true) {
              /* One confirmation for every address: the copy comes from the
               page (and so from /admin), not from the Worker. */
              form.hidden = true;
              /* "Ask for a fresh one below" has just been done: left in
                 place it sat above "a link is on its way". */
              var spent =
                listEl && listEl.querySelector ? listEl.querySelector(".orders-notice") : null;
              if (spent && resultSection) {
                while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
                resultSection.hidden = true;
              }
              if (confirmEl) {
                confirmEl.hidden = false;
                // Move focus to the confirmation so a screen reader announces it.
                confirmEl.setAttribute("tabindex", "-1");
                if (typeof confirmEl.focus === "function") confirmEl.focus();
              }
              var tryWrap = document.getElementById("ordersTryAnotherWrap");
              if (tryWrap) tryWrap.hidden = false;
              return;
            }
            if (res.status === 400 && res.data && res.data.error) {
              showRequestError(
                tr("orders.badEmail", null, "Please enter the email address you ordered with."),
                true
              );
              if (emailInput) emailInput.focus();
              return;
            }
            if (res.status === 429) {
              showRequestError(
                tr(
                  "orders.rateLimited",
                  null,
                  "Too many requests. Please try again in ten minutes."
                ),
                false
              );
            } else if (res.status === 404) {
              showRequestError(
                tr("orders.off", null, "Order history is switched off right now."),
                false
              );
            } else if (res.status === 403 && res.data && res.data.error) {
              showRequestError(String(res.data.error), false);
            } else {
              showSendFailure();
            }
            focusError();
          },
          function () {
            resetTs();
            setSending(false);
            showSendFailure();
            focusError();
          }
        );
    });

    var tryAnotherBtn = document.getElementById("ordersTryAnotherBtn");
    if (tryAnotherBtn) {
      tryAnotherBtn.addEventListener("click", function () {
        if (confirmEl) confirmEl.hidden = true;
        var tryWrap = document.getElementById("ordersTryAnotherWrap");
        if (tryWrap) tryWrap.hidden = true;
        if (errorEl) {
          errorEl.textContent = "";
          errorEl.hidden = true;
        }
        form.hidden = false;
        if (emailInput) {
          emailInput.value = "";
          emailInput.focus();
        }
      });
    }

    /* Everything the emailed link produces goes ABOVE the email card. It
       used to render under it: at 375x667 the loading line, the "link
       already used" notice and the failure notice all sat at y=728, below
       the fold, so the shopper who had just tapped the link in their inbox
       saw only a form asking for their email again (rendered-page audit,
       2026-12-11). */
    function resultFirst() {
      if (
        resultSection &&
        card &&
        card.parentNode &&
        resultSection.parentNode === card.parentNode
      ) {
        card.parentNode.insertBefore(resultSection, card);
        if (resultSection.classList) resultSection.classList.add("is-first");
      }
      showList();
    }
    /* A notice the shopper has to act on (ask for a fresh link, write to
       us) takes focus, so the keyboard and the reading position are both on
       it and the form is the next stop. */
    function focusNotice() {
      var p = typeof listEl.querySelector === "function" ? listEl.querySelector("p") : null;
      if (!p || typeof p.focus !== "function") return;
      p.setAttribute("tabindex", "-1");
      p.focus();
    }
    function storeFlag(op) {
      try {
        var store = window.sessionStorage;
        if (!store) return "";
        if (op === "set") store.setItem(OPENED_FLAG, "1");
        if (op === "clear") store.removeItem(OPENED_FLAG);
        return store.getItem(OPENED_FLAG) || "";
      } catch (e) {
        void e;
        return "";
      }
    }
    function storeSession(op, value) {
      try {
        var store = window.sessionStorage;
        if (!store) return "";
        if (op === "set" && typeof value === "string" && value) {
          store.setItem(SESSION_TOKEN_KEY, value);
        } else if (op === "clear") {
          store.removeItem(SESSION_TOKEN_KEY);
        }
        return store.getItem(SESSION_TOKEN_KEY) || "";
      } catch (e) {
        void e;
        return "";
      }
    }

    var token = takeTokenFromUrl();
    var usingSession = false;
    if (!token) {
      var savedSession = storeSession("get");
      if (savedSession) {
        token = savedSession;
        usingSession = true;
      } else {
        /* A refresh (or Back) when no session token was stored: the token is
           gone from the URL and spent on the server, so the page is the bare
           form again. Say why, rather than look like the orders vanished. */
        if (storeFlag("get") === "1") {
          resultFirst();
          renderNotice(
            listEl,
            tr(
              "orders.linkSpent",
              null,
              "Your link opened your orders once, and that was its one use. Ask for a fresh one below to see them again."
            ),
            false
          );
        }
        return;
      }
    }

    /* The card comes back only if the link or session turns out not to work. */
    if (card) card.hidden = true;
    resultFirst();
    renderNotice(listEl, tr("orders.loading", null, "Opening your orders…"), false);
    loadOrders(token, usingSession).then(function (res) {
      if (res.status === 200 && res.data && Array.isArray(res.data.orders)) {
        storeFlag("set");
        if (typeof res.data.sessionToken === "string" && res.data.sessionToken) {
          storeSession("set", res.data.sessionToken);
        }
        /* "Type the email you ordered with..." above "Your 4 orders" was
             an instruction for a step already done. */
        var lede = document.querySelector(".order-status-header .lede");
        if (lede) lede.hidden = true;
        renderOrders(listEl, res.data);
        var h = listEl.querySelector("h2");
        if (h) {
          h.setAttribute("tabindex", "-1");
          h.focus();
        }
        return;
      }
      if (res.status === 403) {
        storeSession("clear");
        if (usingSession) storeFlag("clear");
        if (card) card.hidden = false;
        renderNotice(
          listEl,
          tr(
            "orders.linkUsed",
            null,
            "That link has expired or was already used. Ask for a fresh one below; each link opens once."
          ),
          false
        );
        focusNotice();
        return;
      }
      if (res.status === 404) {
        if (card) card.hidden = true;
        renderNotice(
          listEl,
          tr("orders.off", null, "Order history is switched off right now."),
          true
        );
        return;
      }
      openFailed();
    }, openFailed);

    /* The Worker did not answer, or answered something unreadable. The link
       may or may not have been spent, so both ways forward are offered:
       the mail link in the notice and the form underneath it. */
    function openFailed() {
      if (card) card.hidden = false;
      renderNotice(
        listEl,
        tr(
          "orders.openFailed",
          null,
          "We couldn't open your orders just now. Try the link from your email again in a minute, or ask for a fresh one below."
        ),
        true
      );
      focusNotice();
    }
  }

  /* Exposed for the test harnesses (scripts/orders-page.browser.test.js and
     any Node run of this file); nothing on the site reads it. */
  window.YL_ORDERS_PAGE = {
    cartLinesFor: cartLinesFor,
    renderOrder: renderOrder,
    renderOrders: renderOrders,
    shortOrderRef: shortOrderRef,
    statusWords: statusWords,
    money: money,
    safeLinkUrl: safeLinkUrl
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

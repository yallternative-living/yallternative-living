/* global module */
/**
 * @fileoverview Dedicated receipt-code order-status lookup controller.
 * Only orders.html carries the receipt lookup form (the duplicate modal was
 * retired sitewide), so this lives outside main.js to stay within the core
 * bundle budget (scripts/perf-budget-check.js), matching shop-tools.js.
 *
 * orders.html loads this as a plain deferred <script> BEFORE main.js. It
 * publishes window.YL_ORDER_STATUS (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./order-status.js").
 */
(function (root) {
  "use strict";

  function makeOrderStatus(shared) {
    var byId = shared.byId;
    var attrEsc = shared.attrEsc;
    var safeLinkUrl = shared.safeLinkUrl;
    var formatMoney = shared.formatMoney;
    var setTpl = shared.setTpl;
    var siteFlagEnabled = shared.siteFlagEnabled;
    var trapDialogTabFocus = shared.trapDialogTabFocus;
    /* ---------- Milestone 6: Dedicated Order Status Page Controller ---------- */
    function maskEmail(email) {
      var parts = String(email).split("@");
      if (parts.length !== 2) return email;
      var user = parts[0];
      var domain = parts[1];
      var maskedUser = user.length > 2 ? user[0] + "***" + user.slice(-1) : user + "*";
      var dParts = domain.split(".");
      var dName = dParts[0];
      var dExt = dParts.slice(1).join(".");
      var maskedDomain =
        (dName.length > 2 ? dName[0] + "***" + dName.slice(-1) : dName) + (dExt ? "." + dExt : "");
      return maskedUser + "@" + maskedDomain;
    }

    function parseOrderStatusQuery(val) {
      var str = String(val || "").trim();
      if (!str) return null;
      var isSessionId = /^cs_[a-zA-Z0-9_]+/i.test(str);
      var isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
      var isOrderRef = /^(YL-|ORD-)[a-zA-Z0-9_-]+/i.test(str);
      if (!isSessionId && !isEmail && !isOrderRef) return null;
      return {
        query: str,
        isSessionId: isSessionId,
        isEmail: isEmail,
        isOrderRef: isOrderRef,
        displayId: isEmail ? maskEmail(str) : str.length > 28 ? str.substring(0, 28) + "..." : str
      };
    }

    /* ---------- Order status: the real lookup ----------
       History. The page used to answer any syntactically plausible string with
       "Order Confirmed, payment processed securely via Stripe", a four-step
       fulfilment timeline, a hardcoded two-item order and a printable packing
       slip -- none of it fetched from anywhere, all of it fabricated for
       whatever the visitor typed (audit H-6). That was replaced by an honest
       "we look this one up by hand" contact route, which is still the answer
       whenever the lookup cannot speak.

       What exists now. workers/routes/order-status.js is a real endpoint:
       POST /api/order-status {sessionId, email} against the Stripe Checkout
       Session, same-origin through the Netlify /api/* proxy, answered
       no-store. So the page asks it, and reports exactly what comes back.

       AUTHORISATION IS THE WORKER'S JOB. The email is not "verified" here and
       never was -- this side only checks that the two fields are the right
       SHAPE before spending a request. The Worker compares the email against
       `customer_details.email` on the session and answers a byte-identical
       404 for a wrong email and for a session that does not exist, so nothing
       on this page can be used to test whether a `cs_...` is real.

       RENDERING. Everything the Worker sends is written with textContent (or
       an attribute set through safeLinkUrl), never innerHTML -- a line item
       name comes from Stripe, which takes it from the catalog, and the
       tracking URL comes from merchant-typed PaymentIntent metadata. See
       renderOrderStatusResult below; scripts/order-status-engine.test.js
       greps its source to keep it that way. */
    var ORDER_STATUS_ENDPOINT = "/api/order-status";

    /* The reference printed on the thank-you page. Stripe's own shape, pinned
       tighter than the Worker's `cs_[A-Za-z0-9_]{8,255}` so a half-pasted id
       is caught before it costs a request. */
    function isStripeSessionId(value) {
      return /^cs_(live|test)_[A-Za-z0-9]+$/.test(String(value == null ? "" : value).trim());
    }

    /* Deliberately a shape check, not a validity check: the only authority on
       whether this address belongs to the order is Stripe, and it is asked. */
    function isLookupEmail(value) {
      var str = String(value == null ? "" : value).trim();
      return str.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
    }

    function isShortOrderNumber(value) {
      return /^#?[A-Za-z0-9]{8}$/.test(String(value == null ? "" : value).trim());
    }

    /**
     * Client-side gate on the two fields. Returns the request body on success,
     * or the field to focus and the message to show on failure.
     */
    function validateOrderLookup(reference, email) {
      var ref = String(reference == null ? "" : reference).trim();
      var mail = String(email == null ? "" : email).trim();
      if (!ref && !mail) {
        return {
          ok: false,
          field: "reference",
          message:
            "Enter the 8-character order number or receipt code from your confirmation email and the email you ordered with."
        };
      }
      if (!ref) {
        return {
          ok: false,
          field: "reference",
          message:
            "Enter your 8-character order number (like #A1B2C3D4) or full receipt code from your confirmation email."
        };
      }
      if (!isStripeSessionId(ref) && !isShortOrderNumber(ref)) {
        return {
          ok: false,
          field: "reference",
          message:
            "That doesn't look like an order number or receipt code. Enter the 8-character #XXXXXXXX order number or full code from your confirmation page or email."
        };
      }
      if (!mail) {
        return { ok: false, field: "email", message: "Enter the email you used at checkout." };
      }
      if (!isLookupEmail(mail)) {
        return {
          ok: false,
          field: "email",
          message: "Enter the email address you used at checkout."
        };
      }
      return { ok: true, sessionId: ref, email: mail };
    }

    /**
     * Stripe's `status`/`payment_status` and the merchant's fulfilment key, in
     * plain words. Deliberately coarse: four sentences a customer can act on,
     * rather than repeating an API enum at them.
     */
    function orderStatusPlainWords(order) {
      var o = order || {};
      var session = String(o.status || "").toLowerCase();
      var payment = String(o.paymentStatus || "").toLowerCase();
      var fulfilment = String((o.fulfillment || {}).status || "").toLowerCase();
      var delivery = String(o.delivery || "").toLowerCase();
      if (session === "expired") return "Expired / not completed";
      if (payment !== "paid" && payment !== "no_payment_required") return "Payment pending";
      /* The money going back outranks where the parcel is. */
      if (String(o.refund || "").toLowerCase() === "full") return "Refunded";
      /* A payment the card issuer is reviewing is not "being packed", and
         promising it a ship date was wrong. Once it has shipped, where the
         parcel is remains the useful answer. */
      if (
        o.disputed === true &&
        fulfilment !== "delivered" &&
        fulfilment !== "shipped" &&
        fulfilment !== "fulfilled"
      ) {
        return "On hold";
      }
      /* orders.html says "Delivered" for this status; this page said "Shipped"
         for the same order. */
      if (fulfilment === "delivered") return "Delivered";
      if (fulfilment === "shipped" || fulfilment === "fulfilled") {
        return delivery === "pickup" ? "Picked up" : delivery === "digital" ? "Sent" : "Shipped";
      }
      if (delivery === "pickup") return "Paid, market pick-up";
      if (delivery === "digital") return "Paid, delivered by email";
      return "Paid, being packed";
    }

    /**
     * The sentence under the status heading: what happens next, in the terms
     * the rest of the site already promises (the FAQ and shipping policy's
     * "1-3 business days", the refund policy's "5-10 business days"). "" when
     * there is nothing true to add. The heading alone ("Paid, being packed")
     * left a shopper to guess whether that meant today or next week.
     */
    function orderStatusNextStep(order) {
      var o = order || {};
      var words = orderStatusPlainWords(o);
      var market = typeof o.pickupMarket === "string" ? o.pickupMarket.trim() : "";
      if (words === "Refunded") {
        return "This order was refunded. Refunds usually land back on the way you paid within 5\u201310 business days.";
      }
      if (words === "On hold") {
        return "This payment is under review with the card issuer, so the order is on hold. Email orders@yallternativeliving.com and a person will sort it out.";
      }
      var next = "";
      if (words === "Paid, market pick-up") {
        next =
          (market ? "Pick-up at " + market + ". " : "") +
          "We'll have it packed and waiting at our table, no shipping needed.";
      } else if (words === "Paid, delivered by email") {
        next =
          "Nothing to ship: this order is delivered by email. Check the inbox, and the spam folder if it is hiding.";
      } else if (words === "Paid, being packed") {
        next =
          "Most orders ship in 1\u20133 business days. We'll email tracking the moment it leaves Landrum.";
      }
      /* Said in every state, not only when nothing else is: a part refund on
         an order still being packed went unmentioned. */
      if (String(o.refund || "").toLowerCase() === "partial") {
        next = (next ? next + " " : "") + "Part of this order was refunded.";
      }
      return next;
    }

    /** Cents + ISO currency -> "$42" / "$42.50" for USD (formatMoney, like every other
        price on the site); Intl for other currencies, with a plain fallback when Intl
        has no data for the code. */
    function formatOrderAmount(cents, currency) {
      var value = Number(cents);
      if (!isFinite(value)) return "";
      var code = String(currency || "usd").toUpperCase();
      if (code === "USD") return formatMoney(value / 100);
      try {
        return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(
          value / 100
        );
      } catch (e) {
        void e;
        return code + " " + (value / 100).toFixed(2);
      }
    }

    /** Stripe sends `created` as Unix seconds. Rendered in the visitor's zone. */
    function formatOrderPlacedAt(placedAt) {
      var seconds = Number(placedAt);
      if (!isFinite(seconds) || seconds <= 0) return "";
      var date = new Date(seconds * 1000);
      if (isNaN(date.getTime())) return "";
      try {
        return date.toLocaleDateString(
          localStorage.getItem("yl-lang") === "es" ? "es" : undefined,
          {
            year: "numeric",
            month: "long",
            day: "numeric"
          }
        );
      } catch (e) {
        void e;
        return date.toISOString().slice(0, 10);
      }
    }

    /**
     * Writes the Worker's answer into `container`.
     *
     * NOTHING HERE MAY USE innerHTML. Every string below originates on the
     * other side of a network boundary -- line item names come from Stripe,
     * which takes them from the catalog, and `trackingUrl` from PaymentIntent
     * metadata a human types -- so each one is set with textContent and the
     * single href goes through safeLinkUrl, which drops `javascript:` (and its
     * whitespace-obfuscated cousins) to "". scripts/order-status-engine.test.js
     * asserts on the source of this function that the string does not appear.
     */
    function renderOrderStatusResult(container, order) {
      if (!container) return null;
      var doc = container.ownerDocument || document;
      container.textContent = "";

      var card = doc.createElement("div");
      card.className = "order-status-result";
      card.setAttribute("role", "status");

      var heading = doc.createElement("h2");
      heading.className = "order-status-result-heading";
      heading.textContent = orderStatusPlainWords(order);
      card.appendChild(heading);

      var nextStep = orderStatusNextStep(order);
      if (nextStep) {
        var nextP = doc.createElement("p");
        nextP.className = "order-status-next";
        var market = /^Pick-up at (.+)\. We'll have it/.exec(nextStep);
        if (market) setTpl(nextP, nextStep, "tpl.statusPickup", { market: market[1] });
        else nextP.textContent = nextStep;
        card.appendChild(nextP);
      }

      var rawTracking = (order && order.fulfillment && order.fulfillment.trackingUrl) || "";
      var trackingUrl = safeLinkUrl(rawTracking);
      if (trackingUrl) {
        var trackP = doc.createElement("p");
        var trackA = doc.createElement("a");
        trackA.className = "btn btn-primary";
        trackA.setAttribute("href", trackingUrl);
        trackA.setAttribute("rel", "noopener noreferrer");
        trackA.setAttribute("target", "_blank");
        trackA.textContent = "Track this shipment";
        trackP.appendChild(trackA);
        card.appendChild(trackP);
      }

      var placed = formatOrderPlacedAt(order && order.placedAt);
      if (placed) {
        var placedP = doc.createElement("p");
        placedP.className = "order-status-placed";
        setTpl(placedP, "Placed " + placed, "orders.placedOn", { date: placed });
        card.appendChild(placedP);
      }

      var items = (order && order.items) || [];
      if (items.length) {
        var itemsHeading = doc.createElement("h3");
        itemsHeading.textContent = "What's in it";
        card.appendChild(itemsHeading);
        var list = doc.createElement("ul");
        list.className = "order-status-items";
        for (var i = 0; i < items.length; i++) {
          var item = items[i] || {};
          var qty = Number(item.quantity);
          var li = doc.createElement("li");
          li.textContent =
            String(item.name == null ? "Item" : item.name) +
            " × " +
            (isFinite(qty) && qty > 0 ? qty : 1);
          list.appendChild(li);
        }
        card.appendChild(list);
      }

      var total = formatOrderAmount(
        order && (order.amountTotalCents != null ? order.amountTotalCents : order.amountTotal),
        order && order.currency
      );
      if (total) {
        var totalP = doc.createElement("p");
        totalP.className = "order-status-total";
        setTpl(totalP, "Order total: " + total, "tpl.orderTotal", { total: total });
        card.appendChild(totalP);
      }

      /* City and state only. The Worker never sends the street or the phone,
         and this must not start implying that it does. */
      var shipping = (order && order.shipping) || null;
      if (shipping && (shipping.city || shipping.state)) {
        var where = [shipping.city, shipping.state]
          .filter(function (part) {
            return !!part;
          })
          .join(", ");
        var shipP = doc.createElement("p");
        shipP.className = "order-status-shipping";
        setTpl(shipP, "Shipping to " + where, "tpl.shippingTo", { place: where });
        card.appendChild(shipP);
      }

      container.appendChild(card);
      return card;
    }

    /** The request itself, shared by the dedicated page and the modal. */
    function orderStatusLookupRequest(sessionId, email, fetchImpl) {
      var doFetch =
        fetchImpl ||
        (typeof window !== "undefined" && typeof window.fetch === "function"
          ? function () {
              return window.fetch.apply(window, arguments);
            }
          : null);
      if (!doFetch) return Promise.reject(new Error("fetch unavailable"));
      /* POSTed, never GETed: a reference in the query string is kept in
         history, sent on in Referer and logged by every proxy in the path. */
      return doFetch(ORDER_STATUS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sessionId: sessionId, email: email })
      }).then(function (res) {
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
     * Drives one lookup end to end for whichever controller owns the fields.
     *
     * @param {object} ctx referenceInput, emailInput, errorEl, resultContainer,
     *   resultSection, submitBtn, submitLabel, fetchImpl.
     * @returns {Promise<string>} the branch taken -- "invalid", "found",
     *   "not_found", "rate_limited" or "unavailable" -- so callers and tests
     *   can assert on it without reading the DOM back.
     */
    function runOrderStatusLookup(ctx) {
      var opts = ctx || {};
      var referenceInput = opts.referenceInput || null;
      var emailInput = opts.emailInput || null;
      var errorEl = opts.errorEl || null;
      var container = opts.resultContainer || null;
      var section = opts.resultSection || null;
      var btn = opts.submitBtn || null;
      var btnLabel = opts.submitLabel || (btn && btn.textContent) || "";
      // The button carries an icon; restoring only its text wiped the SVG
      // after the first lookup (2026-12 audit).
      /* The page's own caller passes submitLabel, which used to switch this
         off and so wiped the icon anyway; the label is now only the fallback
         for a button with no markup to keep (or one caught mid-lookup). */
      var btnMarkup =
        btn && !btn.disabled && typeof btn.innerHTML === "string" ? btn.innerHTML : "";

      /* `field` is the input the message is about, when it is about one: it
         gets aria-invalid so the red border and the screen reader agree with
         the words. A Worker's 400 names no field, so none is marked. */
      function showError(message, field) {
        if (errorEl) {
          errorEl.textContent = message;
          errorEl.hidden = false;
        }
        if (field && typeof field.setAttribute === "function") {
          field.setAttribute("aria-invalid", "true");
          /* ...and the message becomes part of the field's description, so it
             is read with the field and not only once as an alert. */
          if (errorEl && errorEl.id && typeof field.getAttribute === "function") {
            var described = String(field.getAttribute("aria-describedby") || "");
            if ((" " + described + " ").indexOf(" " + errorEl.id + " ") === -1) {
              field.setAttribute("aria-describedby", (described + " " + errorEl.id).trim());
            }
          }
        }
      }
      function clearInvalid() {
        [referenceInput, emailInput].forEach(function (input) {
          if (input && typeof input.removeAttribute === "function") {
            input.removeAttribute("aria-invalid");
            if (errorEl && errorEl.id && typeof input.getAttribute === "function") {
              var kept = String(input.getAttribute("aria-describedby") || "")
                .split(/\s+/)
                .filter(function (id) {
                  return id && id !== errorEl.id;
                })
                .join(" ");
              if (kept) input.setAttribute("aria-describedby", kept);
              else input.removeAttribute("aria-describedby");
            }
          }
        });
      }

      function reveal() {
        if (section) section.hidden = false;
        if (container) container.hidden = false;
      }

      function clearResult() {
        if (section) section.hidden = true;
        if (container) {
          container.hidden = true;
          container.textContent = "";
        }
      }

      /* The result sits under the form AND a paragraph, so on a 1280x800
         screen and on every phone it rendered entirely below the fold:
         pressing "Look up this order" appeared to do nothing. The first fix
         scrolled the section into view with block:"nearest" BEFORE anything
         was rendered into it, which brought an empty box's top edge to the
         bottom of the screen -- one pixel of the answer (rendered-page audit,
         2026-12-11). So: render first, then bring the answer's TOP to the top
         (html's scroll-padding keeps it clear of the sticky header) and put
         focus on its first line, which is also what gets it read out. */
      function land() {
        var shown = section || container;
        if (!shown) return;
        if (typeof shown.scrollIntoView === "function") shown.scrollIntoView({ block: "start" });
        var first =
          container && typeof container.querySelector === "function"
            ? container.querySelector("h2, p")
            : null;
        if (first && typeof first.focus === "function") {
          if (typeof first.setAttribute === "function") first.setAttribute("tabindex", "-1");
          try {
            first.focus({ preventScroll: true });
          } catch (_e) {
            /* focus is a courtesy here; the answer is on screen either way */
          }
        }
      }

      function containerDoc() {
        return (container && container.ownerDocument) || document;
      }

      /* Everything the visitor typed stays theirs: the reference is echoed
         into the mail subject exactly as entered, and the email they gave is
         never written back to the screen at all. */
      function handOff(reference) {
        reveal();
        if (container) container.innerHTML = orderStatusFallbackHTML(reference || "");
        land();
      }

      var typedReference = referenceInput ? String(referenceInput.value || "").trim() : "";

      var check = validateOrderLookup(
        referenceInput ? referenceInput.value : "",
        emailInput ? emailInput.value : ""
      );
      clearInvalid();
      if (!check.ok) {
        clearResult();
        var focusTarget = check.field === "email" ? emailInput : referenceInput;
        showError(check.message, focusTarget);
        if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
        return Promise.resolve("invalid");
      }
      if (errorEl) errorEl.hidden = true;

      if (btn) {
        btn.disabled = true;
        btn.textContent = "Looking up…";
      }
      function restoreButton() {
        if (btn) {
          btn.disabled = false;
          if (btnMarkup) btn.innerHTML = btnMarkup;
          else btn.textContent = btnLabel;
        }
      }

      return orderStatusLookupRequest(check.sessionId, check.email, opts.fetchImpl).then(
        function (out) {
          restoreButton();
          var status = out ? out.status : 0;
          var data = (out && out.data) || null;

          if (status === 200 && data && data.found === true) {
            reveal();
            renderOrderStatusResult(container, data);
            land();
            return "found";
          }
          if (status === 404) {
            reveal();
            if (container) {
              var doc = containerDoc();
              container.textContent = "";
              var miss = doc.createElement("p");
              miss.className = "order-status-not-found";
              miss.textContent = "We couldn't find an order with that reference and email.";
              container.appendChild(miss);
              var wrap = doc.createElement("div");
              container.appendChild(wrap);
              wrap.innerHTML = orderStatusNotFoundHelpHTML(typedReference);
            }
            land();
            return "not_found";
          }
          if (status === 429) {
            reveal();
            if (container) {
              var rateDoc = containerDoc();
              container.textContent = "";
              var rateP = rateDoc.createElement("p");
              rateP.className = "order-status-rate-limited";
              rateP.setAttribute("role", "status");
              rateP.textContent = "Too many lookups; try again in a minute.";
              container.appendChild(rateP);
            }
            land();
            return "rate_limited";
          }
          /* A 400 is the Worker refusing what was typed, and it says why:
             show that instead of claiming the order system is unreachable. */
          if (status === 400 && data && typeof data.error === "string" && data.error.trim()) {
            clearResult();
            showError(data.error.trim());
            return "invalid";
          }
          /* 500, 503, a proxy that answered HTML, a body that was not JSON:
             the site cannot say anything true about the order, so it says so
             and hands over to a person. */
          handOff(typedReference);
          return "unavailable";
        },
        function () {
          restoreButton();
          handOff(typedReference);
          return "unavailable";
        }
      );
    }

    /* ---------- Order status: the contact hand-off ----------
       Shown whenever the lookup cannot speak -- the switch is off, the Worker
       is unreachable, or it answered something this page cannot read. The
       reference is pre-filled into the mail subject so the customer does not
       have to retype it, and the reply window is stated up front. */
    function orderStatusMailtoHref(reference) {
      var subject = reference ? "Order status: " + reference : "Order status request";
      return (
        "mailto:orders@yallternativeliving.com?subject=" + attrEsc(encodeURIComponent(subject))
      );
    }

    /* A 404 is an answer, not an outage: the Worker looked and nothing
       matched that reference AND that email. The most likely cause is the
       email (a different address from the one typed at checkout comes back
       as not found on purpose), so say that -- the "we couldn't reach the
       order system" hand-off below used to render here too and told the
       shopper the lookup was down when it had just worked. */
    function orderStatusNotFoundHelpHTML(reference) {
      var safeRef = attrEsc(reference || "");
      return (
        '<div class="order-lookup-help" role="status">' +
        "<h2>Double-check and try again</h2>" +
        "<p>Use either the 8-character order number (like <code>#A1B2C3D4</code>) from your " +
        "confirmation email or the full receipt code from your confirmation page " +
        "(if you just checked out moments ago, try the full receipt code). " +
        "The email address has to be the one typed at checkout &mdash; a different " +
        "address, even your own, comes back as not found.</p>" +
        "<p>Still stuck? " +
        (safeRef ? "Send us <strong>" + safeRef + "</strong> " : "Send us your receipt code ") +
        "and the email you paid with, and a real person will check where it stands " +
        "<strong>within two business days</strong>.</p>" +
        '<p><a class="btn btn-primary" href="' +
        orderStatusMailtoHref(reference) +
        '">Email us about this order</a></p>' +
        "</div>"
      );
    }

    function orderStatusFallbackHTML(reference) {
      var safeRef = attrEsc(reference || "");
      return (
        '<div class="order-lookup-unavailable" role="status">' +
        "<h2>We look this one up by hand</h2>" +
        "<p>We couldn&rsquo;t reach the order system just now &mdash; every batch is made and boxed " +
        "by one person, and that same person can check on it directly. " +
        (safeRef ? "Send us <strong>" + safeRef + "</strong> " : "Send us your order reference ") +
        "and we&rsquo;ll check where it stands and write back " +
        "<strong>within two business days</strong>.</p>" +
        '<p><a class="btn btn-primary" href="' +
        orderStatusMailtoHref(reference) +
        '">Email us about this order</a></p>' +
        '<p class="muted">Prefer to write it yourself? We\'re at ' +
        '<a href="mailto:orders@yallternativeliving.com">orders@yallternativeliving.com</a>.</p>' +
        "</div>"
      );
    }

    function initOrderStatusPage() {
      var form = byId("orderStatusPageForm");
      var input = byId("orderQueryInput");
      var emailInput = byId("orderEmailInput");
      var errorDiv = byId("orderStatusError");
      var resultSection = byId("orderStatusResultSection");
      var lookupCard = byId("orderStatusLookupCard");
      var timelineContainer = byId("orderTimelineContainer");

      if (!form && !timelineContainer) return;

      /* content.json's switch used to be read by nothing at all, so turning the
         tool off in /admin left it fully working. Off now means: no form, and
         the contact route shown in its place rather than a dead page. */
      if (!siteFlagEnabled("enableOrderStatusLookup")) {
        if (lookupCard) {
          lookupCard.hidden = true;
          lookupCard.setAttribute("hidden", "");
        }
        if (resultSection) resultSection.hidden = false;
        if (timelineContainer) timelineContainer.innerHTML = orderStatusFallbackHTML("");
        return;
      }

      if (form) {
        /* Shipped disabled: with JavaScript off the form would GET itself and
           put the shopper's email in the URL (verify-D M-1). */
        var pageSubmitBtn = byId("orderLookupSubmitBtn");
        if (pageSubmitBtn) pageSubmitBtn.disabled = false;
        form.addEventListener("submit", function (e) {
          e.preventDefault();
          runOrderStatusLookup({
            referenceInput: input,
            emailInput: emailInput,
            errorEl: errorDiv,
            resultContainer: timelineContainer,
            resultSection: resultSection,
            submitBtn: byId("orderLookupSubmitBtn"),
            submitLabel: "Look up this order"
          });
        });
      }

      /* Only the Stripe session id may pre-fill, and it never submits -- the
         email is the other half of the credential and has to be typed by
         whoever has it. `?email=` and `?q=` used to be reflected into the
         field and looked up on load, which put a customer's address on screen
         (and into any screenshot or shared link) without them typing it. */
      try {
        if (typeof window !== "undefined" && window.location && window.location.search) {
          var urlParams = new URLSearchParams(window.location.search);
          var sessionParam = urlParams.get("session_id");
          if (sessionParam && input && /^cs_[a-zA-Z0-9_]+$/.test(sessionParam)) {
            input.value = sessionParam;
            var receiptDetails = document.getElementById("ordersReceiptLookup");
            if (receiptDetails) {
              receiptDetails.open = true;
              if (typeof receiptDetails.setAttribute === "function") {
                receiptDetails.setAttribute("open", "");
              }
            }
          }
        }
      } catch (e) {
        void e;
      }
    }

    /* ---------- R2: Order Status Lookup Modal Controller ---------- */
    function initOrderStatusModal() {
      var modal = byId("order-status-modal");
      if (!modal) return;

      var lastFocusedElement = null;

      function openModal() {
        lastFocusedElement = document.activeElement;
        if (typeof modal.showModal === "function") {
          modal.showModal();
        } else {
          modal.setAttribute("open", "");
        }
        setTimeout(function () {
          var input = byId("order-id-input");
          if (input) input.focus();
        }, 50);
      }

      function closeModal() {
        if (typeof modal.close === "function") {
          modal.close();
        } else {
          modal.removeAttribute("open");
        }
        if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
          lastFocusedElement.focus();
        }
      }

      document.addEventListener("click", function (e) {
        var trigger = e.target.closest(
          '[data-action="open-order-status"], #openOrderStatusBtn, a[href="#order-status"]'
        );
        if (trigger) {
          e.preventDefault();
          /* The build hides the trigger with CSS when the switch is off, but a
             page built before the switch flipped still ships the button. Refuse
             to open rather than trust the stylesheet. */
          if (siteFlagEnabled("enableOrderStatusLookup")) openModal();
        }
        var closeBtn = e.target.closest(
          '[data-action="close-order-status"], #closeOrderStatusModalBtn'
        );
        if (closeBtn) {
          e.preventDefault();
          closeModal();
        }
      });

      modal.addEventListener("click", function (e) {
        if (e.target === modal) {
          closeModal();
        }
      });

      modal.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeModal();
          return;
        }
        if (e.key === "Tab") {
          trapDialogTabFocus(e, modal);
        }
      });

      var form = byId("orderStatusForm");
      var resultsContainer = byId("order-timeline-container");
      var errorSpan = byId("orderLookupError");

      if (form) {
        form.addEventListener("submit", function (e) {
          e.preventDefault();
          /* One lookup function, two mounts. The modal and the dedicated page
             differ only in which elements they hand over -- validation, the
             request, the four response branches and the escaping rules are all
             runOrderStatusLookup's, so the two can never drift into saying
             different things about the same order. */
          runOrderStatusLookup({
            referenceInput: byId("order-id-input"),
            emailInput: byId("order-email-input"),
            errorEl: errorSpan,
            resultContainer: resultsContainer,
            submitBtn: byId("order-lookup-btn"),
            submitLabel: "Look Up Order"
          });
        });
      }
    }

    return {
      parseOrderStatusQuery: parseOrderStatusQuery,
      maskEmail: maskEmail,
      initOrderStatusPage: initOrderStatusPage,
      initOrderStatusModal: initOrderStatusModal,
      orderStatusFallbackHTML: orderStatusFallbackHTML,
      ORDER_STATUS_ENDPOINT: ORDER_STATUS_ENDPOINT,
      isStripeSessionId: isStripeSessionId,
      isLookupEmail: isLookupEmail,
      validateOrderLookup: validateOrderLookup,
      orderStatusPlainWords: orderStatusPlainWords,
      orderStatusNextStep: orderStatusNextStep,
      formatOrderAmount: formatOrderAmount,
      formatOrderPlacedAt: formatOrderPlacedAt,
      renderOrderStatusResult: renderOrderStatusResult,
      orderStatusLookupRequest: orderStatusLookupRequest,
      runOrderStatusLookup: runOrderStatusLookup
    };
  }

  root.YL_ORDER_STATUS = makeOrderStatus;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeOrderStatus;
  }
})(typeof window !== "undefined" ? window : this);

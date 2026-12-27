/* global module, require */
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
    var { byId, attrEsc, safeLinkUrl, formatMoney, setTpl, siteFlagEnabled } = shared;
    var isFn = (v) => typeof v === "function";
    var trim = (v) => String(v == null ? "" : v).trim();

    function maskEmail(email) {
      var parts = String(email).split("@");
      if (parts.length !== 2) return email;
      var [user, domain] = parts;
      var [dName, ...dRest] = domain.split(".");
      return (
        (user.length > 2 ? user[0] + "***" + user.slice(-1) : user + "*") +
        "@" +
        (dName.length > 2 ? dName[0] + "***" + dName.slice(-1) : dName) +
        (dRest.length ? "." + dRest.join(".") : "")
      );
    }

    function parseOrderStatusQuery(val) {
      var str = trim(val);
      if (!str) return null;
      var isSessionId = /^(cs|pi)_[a-zA-Z0-9_]+/i.test(str);
      var isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
      var isOrderRef = /^(YL-|ORD-)[a-zA-Z0-9_-]+/i.test(str);
      if (!isSessionId && !isEmail && !isOrderRef) return null;
      return {
        query: str,
        isSessionId,
        isEmail,
        isOrderRef,
        displayId: isEmail ? maskEmail(str) : str.length > 28 ? str.slice(0, 28) + "..." : str
      };
    }

    var ORDER_STATUS_ENDPOINT = "/api/order-status";

    var isStripeSessionId = (v) => /^cs_(live|test)_[A-Za-z0-9]+$/.test(trim(v));
    var isStripePaymentIntentId = (v) => /^pi_[A-Za-z0-9_]{8,255}$/.test(trim(v));
    var isOrderReceiptId = (v) => isStripeSessionId(v) || isStripePaymentIntentId(v);

    function isLookupEmail(v) {
      var s = trim(v);
      return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
    }

    var isShortOrderNumber = (v) => /^#?[A-Za-z0-9]{8}$/.test(trim(v));

    function validateOrderLookup(reference, email) {
      var ref = trim(reference);
      var mail = trim(email);
      var fail = (field, message) => ({ ok: false, field, message });
      if (!ref && !mail) {
        return fail(
          "reference",
          "Enter the 8-character order number or receipt code from your confirmation email and the email you ordered with."
        );
      }
      if (!ref) {
        return fail(
          "reference",
          "Enter your 8-character order number (like #A1B2C3D4) or full receipt code from your confirmation email."
        );
      }
      if (!isOrderReceiptId(ref) && !isShortOrderNumber(ref)) {
        return fail(
          "reference",
          "That doesn't look like an order number or receipt code. Enter the 8-character #XXXXXXXX order number or full code from your confirmation page or email."
        );
      }
      if (!mail) return fail("email", "Enter the email you used at checkout.");
      if (!isLookupEmail(mail))
        return fail("email", "Enter the email address you used at checkout.");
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
    var PARTIAL_REFUND_NOTE = "Part of this order was refunded.";
    var isPartialRefund = (o) => String(o?.refund || "").toLowerCase() === "partial";

    function orderStatusNextStep(order, noPartial) {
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
      if (!noPartial && isPartialRefund(o)) {
        next = (next ? next + " " : "") + PARTIAL_REFUND_NOTE;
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

      function el(tag, cls, text) {
        var n = doc.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
      }

      var words = orderStatusPlainWords(order);
      var card = el("div", "order-status-result");
      card.setAttribute("role", "status");
      card.appendChild(el("h2", "order-status-result-heading", words));

      var nextStep = orderStatusNextStep(order, true);
      if (nextStep) {
        var nextP = el("p", "order-status-next");
        var market = /^Pick-up at (.+)\. We'll have it/.exec(nextStep);
        if (market) setTpl(nextP, nextStep, "tpl.statusPickup", { market: market[1] });
        else nextP.textContent = nextStep;
        card.appendChild(nextP);
      }
      if (words !== "Refunded" && words !== "On hold" && isPartialRefund(order)) {
        var partP = el("p", "order-status-next", PARTIAL_REFUND_NOTE);
        partP.setAttribute("data-i18n", "status.partialRefund");
        card.appendChild(partP);
      }

      var fulfillmentMod =
        (typeof window !== "undefined" && window.YL_ORDER_FULFILLMENT) ||
        (typeof require === "function" ? require("./order-fulfillment.js") : null);
      if (fulfillmentMod && typeof fulfillmentMod.renderFulfillment === "function") {
        card.appendChild(
          fulfillmentMod.renderFulfillment(doc, order, {
            safeLinkUrl: safeLinkUrl,
            setTpl: setTpl
          })
        );
      }

      var placed = formatOrderPlacedAt(order?.placedAt);
      if (placed) {
        var placedP = el("p", "order-status-placed");
        setTpl(placedP, "Placed " + placed, "orders.placedOn", { date: placed });
        card.appendChild(placedP);
      }

      var items = order?.items || [];
      if (items.length) {
        card.appendChild(el("h3", "", "What's in it"));
        var list = el("ul", "order-status-items");
        for (var item of items) {
          var qty = Number(item?.quantity);
          list.appendChild(
            el(
              "li",
              "",
              String(item?.name ?? "Item") + " × " + (isFinite(qty) && qty > 0 ? qty : 1)
            )
          );
        }
        card.appendChild(list);
      }

      var total = formatOrderAmount(order?.amountTotalCents ?? order?.amountTotal, order?.currency);
      if (total) {
        var totalP = el("p", "order-status-total");
        setTpl(totalP, "Order total: " + total, "tpl.orderTotal", { total });
        card.appendChild(totalP);
      }

      /* City and state only. The Worker never sends the street or the phone,
         and this must not start implying that it does. */
      var shipping = order?.shipping;
      if (shipping && (shipping.city || shipping.state)) {
        var where = [shipping.city, shipping.state].filter(Boolean).join(", ");
        var shipP = el("p", "order-status-shipping");
        setTpl(shipP, "Shipping to " + where, "tpl.shippingTo", { place: where });
        card.appendChild(shipP);
      }

      var ordersApi = typeof window !== "undefined" ? window.YL_ORDERS_PAGE : null;
      if (order?.claimToken) ordersApi?.setClaimToken?.(order.claimToken);

      var badgesWrap = el("div", "orders-claim-badges");
      badgesWrap.hidden = true;
      card.appendChild(badgesWrap);
      ordersApi?.paintClaimBadges?.(badgesWrap, order?.claims, order?.changeRequests);

      var actions = el("div", "orders-actions");
      var note = null;
      var sid = order?.sessionId ? String(order.sessionId) : "";
      var orderRef = sid && ordersApi?.shortOrderRef ? ordersApi.shortOrderRef(sid) : "";

      function mkActionBtn(slug, label, onClick, withRefAria) {
        var b = el("button", "btn btn-outline btn-sm orders-" + slug + "-btn", label);
        b.type = "button";
        if (sid) b.setAttribute("data-session-id", sid);
        if (withRefAria && orderRef) b.setAttribute("aria-label", label + " for order " + orderRef);
        b.addEventListener("click", onClick);
        return b;
      }

      if (isFn(ordersApi?.reorder)) {
        note = el("p", "orders-reorder-note");
        note.setAttribute("role", "status");
        note.hidden = true;
        actions.appendChild(
          mkActionBtn("reorder", "Reorder", () => {
            note.hidden = false;
            ordersApi.reorder(order, note);
          })
        );
      }

      actions.appendChild(
        mkActionBtn(
          "print",
          "Print Receipt",
          () => {
            if (isFn(ordersApi?.printOrderCard)) ordersApi.printOrderCard(card);
            else window?.print?.();
          },
          1
        )
      );

      if (sid && order.claimToken && ordersApi) {
        var addDrawerBtn = (slug, label, fn) => {
          if (!isFn(fn)) return;
          var btn = mkActionBtn(slug, label, () => fn(order, badgesWrap, btn), 1);
          actions.appendChild(btn);
        };
        if (ordersApi.isEligibleForChangeRequest?.(order)) {
          addDrawerBtn("change", "Cancel or edit address", ordersApi.openChangeRequestDrawer);
        }
        addDrawerBtn("claim", "Request exchange or report damage", ordersApi.openClaimDrawer);
      }

      card.appendChild(actions);
      if (note) card.appendChild(note);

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
      var {
        referenceInput = null,
        emailInput = null,
        errorEl = null,
        resultContainer: container = null,
        resultSection: section = null,
        submitBtn: btn = null,
        fetchImpl
      } = ctx || {};
      var btnLabel = (ctx && ctx.submitLabel) || (btn && btn.textContent) || "";
      var btnMarkup =
        btn && !btn.disabled && typeof btn.innerHTML === "string" ? btn.innerHTML : "";

      function showError(message, field) {
        if (errorEl) {
          errorEl.textContent = message;
          errorEl.hidden = false;
        }
        if (field && isFn(field.setAttribute)) {
          field.setAttribute("aria-invalid", "true");
          if (errorEl?.id && isFn(field.getAttribute)) {
            var described = String(field.getAttribute("aria-describedby") || "");
            if ((" " + described + " ").indexOf(" " + errorEl.id + " ") === -1) {
              field.setAttribute("aria-describedby", (described + " " + errorEl.id).trim());
            }
          }
        }
      }
      function clearInvalid() {
        [referenceInput, emailInput].forEach((input) => {
          if (!input || !isFn(input.removeAttribute)) return;
          input.removeAttribute("aria-invalid");
          if (errorEl?.id && isFn(input.getAttribute)) {
            var kept = String(input.getAttribute("aria-describedby") || "")
              .split(/\s+/)
              .filter((id) => id && id !== errorEl.id)
              .join(" ");
            if (kept) input.setAttribute("aria-describedby", kept);
            else input.removeAttribute("aria-describedby");
          }
        });
      }

      var reveal = () => {
        if (section) section.hidden = false;
        if (container) container.hidden = false;
      };

      var clearResult = () => {
        if (section) section.hidden = true;
        if (container) {
          container.hidden = true;
          container.textContent = "";
        }
      };

      var land = () => {
        var shown = section || container;
        if (!shown) return;
        shown.scrollIntoView?.({ block: "start" });
        var first = container?.querySelector?.("h2, p");
        if (first && isFn(first.focus)) {
          first.setAttribute?.("tabindex", "-1");
          try {
            first.focus({ preventScroll: true });
          } catch {
            /* ignore */
          }
        }
      };

      var handOff = (reference) => {
        reveal();
        if (container) container.innerHTML = orderStatusFallbackHTML(reference || "");
        land();
      };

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
        focusTarget?.focus?.();
        return Promise.resolve("invalid");
      }
      if (errorEl) errorEl.hidden = true;

      if (btn) {
        btn.disabled = true;
        btn.textContent = "Looking up…";
      }
      var restoreButton = () => {
        if (!btn) return;
        btn.disabled = false;
        if (btnMarkup) btn.innerHTML = btnMarkup;
        else btn.textContent = btnLabel;
      };

      return orderStatusLookupRequest(check.sessionId, check.email, fetchImpl).then(
        (out) => {
          restoreButton();
          var status = out ? out.status : 0;
          var data = (out && out.data) || null;
          var showMsg = (cls, text, role, extraHtml) => {
            reveal();
            if (container) {
              var doc = container.ownerDocument || document;
              container.textContent = "";
              var p = doc.createElement("p");
              p.className = cls;
              if (role) p.setAttribute("role", role);
              p.textContent = text;
              container.appendChild(p);
              if (extraHtml) {
                var wrap = doc.createElement("div");
                container.appendChild(wrap);
                wrap.innerHTML = extraHtml;
              }
            }
            land();
          };

          if (status === 200 && data && data.found === true) {
            reveal();
            renderOrderStatusResult(container, data);
            land();
            return "found";
          }
          if (status === 404) {
            showMsg(
              "order-status-not-found",
              "We couldn't find an order with that reference and email.",
              "",
              orderStatusNotFoundHelpHTML(typedReference)
            );
            return "not_found";
          }
          if (status === 429) {
            showMsg(
              "order-status-rate-limited",
              "Too many lookups; try again in a minute.",
              "status"
            );
            return "rate_limited";
          }
          if (status === 400 && data && typeof data.error === "string" && data.error.trim()) {
            clearResult();
            showError(data.error.trim());
            return "invalid";
          }
          handOff(typedReference);
          return "unavailable";
        },
        () => {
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
            submitBtn: pageSubmitBtn,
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
          var sessionParam = new URLSearchParams(window.location.search).get("session_id");
          if (sessionParam && input && /^(cs|pi)_[a-zA-Z0-9_]+$/.test(sessionParam)) {
            input.value = sessionParam;
            var receiptDetails = byId("ordersReceiptLookup");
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

    /* ---------- R2: Order Status Lookup Modal Controller ----------
       The duplicate #order-status-modal was retired sitewide in favour of
       orders.html; keep the export as a no-op for caller compatibility. */
    function initOrderStatusModal() {}

    return {
      parseOrderStatusQuery,
      maskEmail,
      initOrderStatusPage,
      initOrderStatusModal,
      orderStatusFallbackHTML,
      ORDER_STATUS_ENDPOINT,
      isStripeSessionId,
      isOrderReceiptId,
      isLookupEmail,
      validateOrderLookup,
      orderStatusPlainWords,
      orderStatusNextStep,
      formatOrderAmount,
      formatOrderPlacedAt,
      renderOrderStatusResult,
      orderStatusLookupRequest,
      runOrderStatusLookup
    };
  }

  root.YL_ORDER_STATUS = makeOrderStatus;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeOrderStatus;
  }
})(typeof window !== "undefined" ? window : this);

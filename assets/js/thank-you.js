/* ==========================================================
   Y'ALLTERNATIVE LIVING | thank-you.html page logic
   Loaded `defer`, after main.js and cart.js (both also deferred, so
   document-order defer execution guarantees window.plausible (Umami adapter)
   and window.YLCart already exist by the time this runs).

   This page is the Stripe Checkout success_url target (see
   workers/checkout.js). Two things happen here:
     1. Fire a best-effort "Purchase" analytics event -- the last step of the
        conversion funnel, with NO properties. The money is not booked here:
        workers/routes/stripe-webhook.js sends the revenue from the server,
        off the amount Stripe actually captured, so orders from shoppers who
        block the tracker or never come back still count and no order is
        counted twice. See docs/ANALYTICS.md.
     2. Clear the local cart, since the order that was in it just went
        through.
   Both are once per order, keyed off the redirect's session_id (see
   claimSession below), and both are best-effort: neither ever blocks
   rendering the "thanks!" page if something above fails or these globals
   aren't ready yet.
   ========================================================== */
(function () {
  "use strict";

  /* "$25" for whole dollars, "$12.34" only when there are cents -- the same
     rule as YLCart.money() and main.js formatMoney(). Kept local because
     the unit harness runs this file without the cart. */
  function money(n) {
    var cents = Math.round((Number(n) || 0) * 100);
    return cents % 100 === 0 ? "$" + cents / 100 : "$" + (cents / 100).toFixed(2);
  }

  /* Both of those are once-per-order actions, but nothing stopped this page
     from running them again on every load of the same URL. Refreshing the
     thank-you page (or hitting Back to it after shopping on) re-fired the
     Purchase event, double-counting that order's revenue in Umami, and
     re-ran YLCart.clear(), silently emptying a cart the shopper had already
     started refilling. The Worker always appends session_id to success_url
     (see workers/checkout.js), so that id is the honest "this is a fresh
     post-checkout redirect" signal: remember the last one handled and skip
     both actions for a repeat. No session_id at all means this isn't a
     checkout redirect, so neither action belongs. */
  var SEEN_KEY = "yl-thankyou-session";

  /* ...and "a session_id is present" was too weak a signal on its own. The
     Worker's success_url always carries a real Stripe Checkout Session id
     (cs_live_… / cs_test_…, see workers/checkout.js). Anything else in that
     parameter is a hand-typed or shared URL rather than a completed order,
     and must not book revenue in analytics or empty a shopper's cart. */
  var SESSION_ID_RE = /^cs_(live|test)_[A-Za-z0-9]+$/;
  var PAYMENT_INTENT_ID_RE = /^pi_[A-Za-z0-9_]{8,255}$/;

  function claimSession(sessionId) {
    if (!sessionId) return false;
    try {
      if (window.localStorage.getItem(SEEN_KEY) === sessionId) return false;
      window.localStorage.setItem(SEEN_KEY, sessionId);
    } catch {
      /* Storage blocked (private mode, locked-down webview): fall through and
         handle it, matching the pre-existing behaviour rather than dropping a
         real order's cart-clear on the floor. */
    }
    return true;
  }

  try {
    var params = new URLSearchParams(window.location.search);
    var sessionId = (params.get("session_id") || "").trim();
    var paymentIntentId = (params.get("payment_intent") || "").trim();
    if (!sessionId && PAYMENT_INTENT_ID_RE.test(paymentIntentId)) {
      sessionId = paymentIntentId;
    }
    var isValidSession = SESSION_ID_RE.test(sessionId) || PAYMENT_INTENT_ID_RE.test(sessionId);

    /* ?amount= and ?currency= are still on the redirect URL (the Worker puts
       them there when it creates the session) and are deliberately NOT read
       any more. They were only ever an analytics hint, and analytics no longer
       takes its figure from the browser at all -- the Stripe webhook books the
       captured amount server-side. Everything on screen comes from
       /api/order-summary. Reading them again would be re-opening the hole
       verify-D H-1 closed, where a hand-typed ?amount=9999 painted a receipt. */

    /* Nothing below books revenue, empties the cart or says "paid" on the
       strength of the URL alone: a session id and an amount are hints, and
       a hand-typed ?session_id=cs_live_x&amount=9999 used to paint a full
       "Payment Received" receipt (verify-D H-1). The Worker's
       /api/order-summary is the only proof; confirmOrder() runs once it has
       answered paid + complete, and the page says so honestly until then. */
    function confirmOrder() {
      if (!claimSession(sessionId)) return;
      if (typeof window.plausible === "function") {
        /* NO `revenue` AND NO `currency` HERE ANY MORE, on purpose.

         Revenue is booked once, server-side, by the Stripe webhook
         (workers/routes/stripe-webhook.js sends "Order Paid" with the amount
         Stripe actually captured). That is the only figure that is complete:
         this page never runs for a shopper who blocks the tracker, closes the
         tab on the Stripe redirect, or pays and never comes back -- and every
         one of those is a real order with real money in it.

         Keeping `revenue` here as well would double-count every order that
         DOES land on this page, because Umami's Revenue report sums the
         property wherever it finds it and has no idea the two events describe
         one payment. So the split is: the server owns the money, the browser
         owns the funnel. `Purchase` stays exactly where it was as the last
         step of the Product View -> ... -> Purchase funnel, and it now carries
         no properties at all. */
        window.plausible("Purchase");
      }
      if (window.YLCart && typeof window.YLCart.clear === "function") {
        window.YLCart.clear();
      }
    }

    /* No invented total. The receipt block stays hidden unless the redirect
       actually carried a usable amount -- the old hardcoded placeholder total
       was printed for every order whose amount was missing, which read as a
       real charge the shopper never made. */
    var amountGroup = document.getElementById("thankYouAmountGroup");
    var amountDisplay = document.getElementById("thankYouAmountDisplay");
    /* ...and only for a real checkout redirect: a hand-typed
       ?session_id=hello&amount=5 used to print "$5.00" under "Verified
       Stripe Payment". */
    if (amountDisplay) amountDisplay.textContent = "";
    if (amountGroup) amountGroup.hidden = true;

    var eyebrowEl = document.getElementById("thankYouEyebrow");
    var titleEl = document.getElementById("thankYouTitle");
    var ledeEl = document.getElementById("thankYouLede");
    var cardEl = document.getElementById("thankYouCard");
    var badgeWrapEl = document.getElementById("thankYouBadgeWrap");
    /* The badge's FIRST span is the 8px pulse dot (aria-hidden), not the
       label. Selecting "span" landed "Payment Received" inside the dot, where
       it wrapped at 8px wide and overlapped the real label beside it -- a
       doubled, staggered "Payment Received" on every confirmed order. */
    var badgeText = cardEl
      ? cardEl.querySelector(".receipt-status-badge span:not(.status-pulse)")
      : null;

    /* The two receipt-card pieces that flatly assert "paid" no matter what:
       the "Paid securely through Stripe" pill and the timeline's first step
       ("Order Placed \u2014 Payment confirmed", rendered with a completed
       checkmark). Both ship `hidden` in the HTML and are only earned once
       the Worker actually confirms payment below -- showUnconfirmed() must
       never let them stand next to "Not confirmed yet" / "couldn't confirm
       this order". */
    var securePillEl = document.getElementById("thankYouSecurePill");
    var timelineEl = document.getElementById("thankYouTimeline");
    var timelineStep1SubEl = document.getElementById("thankYouTimelineStep1Sub");
    var timelineLine1El = document.getElementById("thankYouTimelineLine1");
    var timelineStep2El = document.getElementById("thankYouTimelineStep2");
    var timelineStep3TitleEl = document.getElementById("thankYouTimelineStep3Title");
    var timelineStep3SubEl = document.getElementById("thankYouTimelineStep3Sub");

    /* What happens next depends on how the order reaches its buyer, and the
       page used to tell every one of them the same thing: "headed for the
       workbench ... we'll follow up once it ships", over a timeline ending
       "On Its Way - Tracking sent" -- to someone collecting at a market on
       Saturday, and to someone who had just bought an emailed gift card.
       The Worker's /api/order-summary now says which of three it is (one
       word, see its header), and these are the words for each. The ship
       sentence carries the same "1-3 business days" the FAQ, the shipping
       policy and the confirmation email state. `covered` is a $0 order a
       gift card paid for in full: Stripe sends no receipt for that, so the
       sentence must not promise one. */
    function nextStepsLede(kind, covered) {
      var receipt = covered
        ? "Nothing was charged, so Stripe won't send a receipt: your confirmation comes by " +
          "email from us at Y'allternative Living"
        : "Your receipt is on its way by email from Stripe";
      if (kind === "pickup") {
        return (
          "Your order is in. We'll have it packed and waiting at our table at the market you " +
          "picked, no shipping needed. " +
          receipt +
          ", and the market, date and hours are in your confirmation from us."
        );
      }
      if (kind === "digital") {
        return (
          "Your order is in, and there's nothing to ship: it's delivered by email. " + receipt + "."
        );
      }
      return (
        "Your order is in and headed for the workbench in Landrum, SC. Most orders ship in " +
        "1\u20133 business days. " +
        receipt +
        ", and we'll send tracking the moment it ships."
      );
    }
    function showTimelineFor(kind) {
      var digital = kind === "digital";
      if (timelineStep2El) timelineStep2El.hidden = digital;
      if (timelineLine1El) timelineLine1El.hidden = digital;
      if (timelineStep3TitleEl) {
        timelineStep3TitleEl.textContent =
          kind === "pickup" ? "Market Pick-Up" : digital ? "Delivered By Email" : "On Its Way";
      }
      if (timelineStep3SubEl) {
        timelineStep3SubEl.textContent =
          kind === "pickup"
            ? "Packed and waiting at our table"
            : digital
              ? "Check the inbox"
              : "Ships in 1\u20133 business days";
      }
    }

    /* Reached when the Worker cannot vouch for the session: no total, no
       "paid" wording, and a pointer at the two records that do exist. */
    function showUnconfirmed(unreachable) {
      if (eyebrowEl) eyebrowEl.textContent = "Order Confirmation";
      if (badgeWrapEl) badgeWrapEl.hidden = true;
      if (cardEl) {
        cardEl.classList.remove("is-pending");
        /* The badge is styled for "Payment Received": without this, "Not
           confirmed yet" was shown in success green. */
        cardEl.classList.add("is-unconfirmed");
      }
      if (badgeText) badgeText.textContent = "Not confirmed yet";
      if (securePillEl) securePillEl.hidden = true;
      if (timelineEl) timelineEl.hidden = true;
      if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Awaiting confirmation";
      /* Two different facts, and they used to share one sentence. The
         Worker never answering says nothing about the payment; the Worker
         answering "no paid order under this reference" does (an abandoned
         or expired checkout reads the same as a wrong id, by design). The
         cart is only emptied on a confirmed order, so in both cases it is
         still there. */
      if (ledeEl) {
        ledeEl.textContent = unreachable
          ? "We couldn't reach our order system to confirm this one just now. That says " +
            "nothing about your payment: if Stripe emailed you a receipt, your order is in."
          : "We couldn't find a finished payment for this checkout. If Stripe emailed you a " +
            "receipt, your order is in and this page is just behind; if not, nothing was " +
            "charged and your cart is still saved.";
      }
      showRetry();
    }

    /* "Not confirmed yet" used to be the end of the road: no way to ask
       again, and the one suggestion (the lookup) talks to the same Worker
       that had just failed. Now there is a button that asks again and a
       person's address, right under the sentence. Built once, with DOM
       calls only. */
    var retryWrap = null;
    function showRetry() {
      if (!ledeEl || !ledeEl.parentNode || typeof document.createElement !== "function") return;
      if (!retryWrap) {
        retryWrap = document.createElement("p");
        retryWrap.className = "thank-you-retry";
        var again = document.createElement("button");
        again.type = "button";
        again.className = "btn btn-outline btn-sm";
        again.id = "thankYouCheckAgain";
        again.textContent = "Check again";
        again.addEventListener("click", function () {
          if (typeof retryOrderSummary === "function") retryOrderSummary();
        });
        var mail = document.createElement("a");
        mail.href =
          "mailto:orders@yallternativeliving.com?subject=" +
          encodeURIComponent("Order check: " + sessionId);
        mail.textContent = "Email orders@yallternativeliving.com";
        /* Each piece is a whole text node on purpose: the translator matches
           whole nodes, and "Check again or email..." came out half Spanish. */
        var stuck = document.createElement("span");
        stuck.className = "thank-you-retry-note";
        stuck.appendChild(document.createTextNode("Still not showing? "));
        stuck.appendChild(mail);
        stuck.appendChild(document.createTextNode(" and a person will look."));
        retryWrap.appendChild(again);
        retryWrap.appendChild(stuck);
        ledeEl.parentNode.insertBefore(retryWrap, ledeEl.nextSibling);
      }
      retryWrap.hidden = false;
    }
    var retryOrderSummary = null;
    /* While the Worker has not answered, the page must not say "your order
       is in" above a card that says "Confirming payment...". */
    function showPending() {
      if (eyebrowEl) eyebrowEl.textContent = "Order Received";
      if (badgeText) badgeText.textContent = "Confirming payment\u2026";
      if (cardEl) {
        cardEl.classList.remove("is-unconfirmed");
        cardEl.classList.add("is-pending");
        cardEl.hidden = false;
      }
      if (badgeWrapEl) badgeWrapEl.hidden = false;
      if (securePillEl) securePillEl.hidden = true;
      if (timelineEl) timelineEl.hidden = true;
      /* Hidden only when focus is elsewhere: hiding the button someone just
         pressed dropped keyboard focus to <body>. */
      if (retryWrap) {
        var pressed = retryWrap.querySelector ? retryWrap.querySelector("button") : null;
        if (!pressed || document.activeElement !== pressed) retryWrap.hidden = true;
      }
      if (ledeEl) {
        ledeEl.textContent =
          "One moment while we confirm your payment with Stripe. This usually takes a " +
          "second or two; your order details will appear right here.";
      }
    }

    /* No valid session id means this is not a checkout redirect -- a
       bookmark, a shared link, a typed URL, or a Stripe redirect that lost
       its query string. The page used to greet all of those with "Order
       Confirmed · Receipt Issued", a "Payment Received" pill, today's date
       and an empty Order Reference row with a Copy button, i.e. a receipt
       for an order that does not exist. Say what is actually true instead
       and leave the lookup and shop links, which are the useful part. */
    if (!isValidSession) {
      if (eyebrowEl) eyebrowEl.textContent = "Order Confirmation";
      if (titleEl) titleEl.textContent = "No order to show here";
      if (ledeEl) {
        ledeEl.textContent =
          "This page fills in right after a checkout finishes. If you just placed an order, " +
          "look it up below with the reference from our order confirmation email.";
      }
      /* .is-gone collapses the space the hidden card reserves (see the
         thank-you CSS): this path is the rare one, so it takes the shift. */
      if (cardEl) {
        cardEl.classList.add("is-gone");
        cardEl.hidden = true;
      }
      if (badgeWrapEl) {
        badgeWrapEl.classList.add("is-gone");
        badgeWrapEl.hidden = true;
      }
    } else {
      /* A real-looking redirect: show the card with the reference, but call
         it what it is until the Worker answers. Still unconfirmed at this
         point -- the fetch below hasn't answered yet -- so the "paid" pill
         and timeline stay hidden until the confirmed branch earns them. */
      showPending();
    }

    var sessionRow = document.getElementById("thankYouSessionRow");
    var sessionCode = document.getElementById("thankYouSessionCode");
    if (isValidSession && sessionRow && sessionCode) {
      sessionCode.textContent = sessionId;
      /* The short number, derived exactly as the confirmation email derives
         it (workers/routes/stripe-webhook.js shortOrderRef) and as
         orders.html shows it: the last 8 letters and digits, upper-cased. */
      var orderNumberEl = document.getElementById("thankYouOrderNumber");
      if (orderNumberEl) {
        orderNumberEl.textContent =
          "#" +
          sessionId
            .replace(/[^A-Za-z0-9]/g, "")
            .slice(-8)
            .toUpperCase();
      }
      sessionRow.hidden = false;

      /* The `amount` in the URL was computed when the Worker CREATED the
         session -- before Stripe applied any promotion code typed on the
         Stripe page -- so it can be higher than what was actually charged.
         Ask the Worker for the settled figures and, if they arrive, replace
         the hint. Best-effort: on any failure the hint stays as it was. The
         route only answers for a paid, complete session, and this side
         checks the same thing again so a partial or unexpected payload can
         never put a "verified" total on screen for money that was not
         taken. */
      if (typeof fetch !== "function") {
        showUnconfirmed(true);
      } else {
        /* One failed request used to be the verdict: a 500, a 429 or a
           dropped connection right after the redirect told someone who had
           just paid "Not confirmed yet" and left their cart full, one tap
           from buying it all again. The service being busy or unreachable is
           retried; an answer about the session (any other 4xx, or a body
           that says it is not paid) is not. */
        var RETRY_DELAYS_MS = [1500, 4000, 8000];
        var askAgain = function (attempt) {
          if (attempt >= RETRY_DELAYS_MS.length || typeof window.setTimeout !== "function") {
            return false;
          }
          window.setTimeout(function () {
            askForSummary(attempt + 1);
          }, RETRY_DELAYS_MS[attempt]);
          return true;
        };
        var askForSummary = function (attempt) {
          /* An answer that never comes is a failure too: without this the
             page said "One moment" for as long as it was open. */
          var limit =
            typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
              ? AbortSignal.timeout(10000)
              : undefined;
          fetch("/api/order-summary", {
            method: "POST",
            signal: limit,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: sessionId })
          })
            .then(function (res) {
              if (res.ok) return res.json();
              if (res.status === 429 || res.status >= 500) {
                var busy = new Error("order-summary busy");
                busy.retryable = true;
                throw busy;
              }
              return null;
            })
            .then(function (summary) {
              if (!summary || summary.found !== true) return showUnconfirmed();
              var paid =
                summary.paymentStatus === "paid" || summary.paymentStatus === "no_payment_required";
              if (!paid || summary.status !== "complete") return showUnconfirmed();
              if (typeof summary.amountTotalCents !== "number") return showUnconfirmed();
              if (!isFinite(summary.amountTotalCents) || summary.amountTotalCents < 0) {
                return showUnconfirmed();
              }

              if (eyebrowEl) eyebrowEl.textContent = "Order Confirmed \u00b7 Receipt Issued";
              if (badgeText) badgeText.textContent = "Payment Received";
              if (cardEl) cardEl.classList.remove("is-pending");
              if (securePillEl) securePillEl.hidden = false;
              if (timelineEl) timelineEl.hidden = false;
              if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Payment confirmed";
              if (retryWrap) {
                /* Confirmed after "Check again": the button goes, and the
                   focus it held goes to the heading rather than to <body>. */
                var heldFocus =
                  typeof retryWrap.contains === "function" &&
                  retryWrap.contains(document.activeElement);
                retryWrap.hidden = true;
                var heading = document.getElementById("thankYouTitle");
                if (heldFocus && heading && typeof heading.focus === "function") {
                  heading.setAttribute("tabindex", "-1");
                  heading.focus();
                }
              }
              /* An older Worker sends no `fulfillment`; that reads as a
                 parcel, which is what the page always assumed. */
              var kind =
                summary.fulfillment === "pickup" || summary.fulfillment === "digital"
                  ? summary.fulfillment
                  : "ship";
              var covered = summary.amountTotalCents === 0;
              showTimelineFor(kind);
              var reviewPrompt = document.getElementById("post-purchase-review");
              if (reviewPrompt && kind !== "ship") {
                // "Once Your Box Arrives": neither of these has a box.
                if (kind === "digital") reviewPrompt.hidden = true;
                else if (typeof reviewPrompt.querySelector === "function") {
                  var promptTitle = reviewPrompt.querySelector("h2");
                  if (promptTitle) promptTitle.textContent = "Once You Get It Home";
                }
              }
              if (dateEl && Number(summary.createdAt) > 0) {
                dateEl.textContent = dayOf(new Date(summary.createdAt * 1000));
              }
              if (ledeEl) ledeEl.textContent = nextStepsLede(kind, covered);
              confirmOrder();
              if (amountDisplay) {
                amountDisplay.textContent = money(summary.amountTotalCents / 100);
              }
              if (amountGroup) amountGroup.hidden = false;

              /* Nothing charged (a gift card covered it all): Stripe sends no
                 receipt for $0, and there was no payment to secure. The order
                 reference comes in our own email (stripe-webhook.js). It used
                 to promise a Stripe receipt that never came (2026-12 audit). */
              if (summary.amountTotalCents === 0) {
                if (badgeText) badgeText.textContent = "Order Confirmed";
                if (securePillEl) securePillEl.hidden = true;
                if (timelineStep1SubEl) timelineStep1SubEl.textContent = "Covered in full";
                if (eyebrowEl) eyebrowEl.textContent = "Order Confirmed";
              }

              /* Stripe folds a redeemed gift card into the same discount
                 figure as a promo code (the Worker applies gift cards as a
                 single-use coupon), so split the two and name each honestly:
                 a shopper who paid with a gift card did not use a "coupon". */
              var discountCents = Number(summary.amountDiscountCents) || 0;
              var giftCents = Number(summary.giftCardAppliedCents) || 0;
              if (giftCents > discountCents) giftCents = discountCents;
              var promoCents = discountCents - giftCents;

              /* Words and amount are two text nodes: the translator matches
                 whole nodes, and no phrase holds every amount. */
              function note(id, words, amount) {
                if (!amountGroup) return;
                var el = document.getElementById(id);
                if (!el) {
                  el = document.createElement("span");
                  el.id = id;
                  el.className = "receipt-discount-note";
                  amountGroup.appendChild(el);
                }
                el.textContent = words;
                if (typeof document.createTextNode === "function" && el.appendChild) {
                  el.appendChild(document.createTextNode(amount));
                } else el.textContent = words + amount;
                el.hidden = false;
              }
              if (giftCents > 0) {
                note("thankYouGiftCardNote", "Gift card applied: -", money(giftCents / 100));
              }
              if (promoCents > 0) {
                note("thankYouDiscountNote", "Promo code applied: -", money(promoCents / 100));
              }
            })
            .catch(function () {
              /* A rejected fetch (offline, dropped connection) or a busy
                 service. The card stays on "Confirming payment..." while
                 another attempt is scheduled. One that timed out has used up
                 its patience: it gets one more try, not three. */
              var timedOut = !!limit && limit.aborted;
              if (!askAgain(timedOut ? attempt + 2 : attempt)) showUnconfirmed(true);
            });
        };
        retryOrderSummary = function () {
          showPending();
          askForSummary(0);
        };
        try {
          askForSummary(0);
        } catch {
          /* Fallback remains the initial URL amount hint */
        }
      }

      // Copy reference button
      var copyBtn = document.getElementById("copyRefBtn");
      if (copyBtn) {
        var copyStatus = document.getElementById("copyRefStatus");
        var copyText = copyBtn.querySelector(".copy-text");
        var copyResetTimer = null;
        function showCopyResult(label, announcement) {
          if (copyText) {
            copyText.textContent = label;
            clearTimeout(copyResetTimer);
            copyResetTimer = setTimeout(function () {
              copyText.textContent = "Copy";
            }, 2500);
          }
          /* The visible label is inside a button whose aria-label never
             changes, so a screen reader hears nothing from it; announce the
             result through a live region instead. */
          if (copyStatus) copyStatus.textContent = announcement;
        }
        function selectReferenceText() {
          /* No clipboard API (plain http, an old webview, a denied
             permission): select the reference so one long-press or Ctrl+C
             copies it, and say so. Silence here used to look like a dead
             button. */
          try {
            var range = document.createRange();
            range.selectNodeContents(sessionCode);
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          } catch {
            /* selection API unavailable: the text is still on screen */
          }
          showCopyResult(
            "Select & copy",
            "Copying is not available here. The order reference is selected; copy it by hand."
          );
        }
        copyBtn.addEventListener("click", function () {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard
              .writeText(sessionId)
              .then(function () {
                showCopyResult("Copied!", "Order reference copied to the clipboard.");
              })
              .catch(selectReferenceText);
          } else {
            selectReferenceText();
          }
        });
      }

      /* Pre-fill the reference when the lookup opens, and put the cursor
         in the email field. It used to auto-submit here too, but the lookup
         needs the checkout email as well and that is never known on this
         page, so every click on the primary button opened straight into a
         red "Enter the email you used at checkout." The shopper types one
         thing and presses one button; that is the whole flow. */
      var trackBtn = document.getElementById("openOrderStatusBtn");
      if (trackBtn) {
        trackBtn.addEventListener("click", function () {
          setTimeout(function () {
            var orderInput = document.getElementById("order-id-input");
            var emailInput = document.getElementById("order-email-input");
            if (orderInput && sessionId) orderInput.value = sessionId;
            if (emailInput) emailInput.focus();
          }, 100);
        });
      }
    }

    /* Today until the order itself says when it was placed. */
    var dateEl = document.getElementById("thankYouDate");
    if (dateEl) dateEl.textContent = dayOf(new Date());
    function dayOf(d) {
      var spanish = false;
      try {
        spanish = localStorage.getItem("yl-lang") === "es";
      } catch {
        /* Storage refused: English, like the rest of the page. */
      }
      return d.toLocaleDateString(spanish ? "es" : "en-US", {
        month: "short",
        day: "numeric",
        year: "numeric"
      });
    }

    /* The digital gift-certificate renderer that used to live here read a
       gift code, recipient, sender and note straight out of the query string
       and printed them onto a certificate. workers/checkout.js never emits
       any of those parameters -- the only success_url params are session_id,
       amount and currency -- so the whole path was unreachable for real
       orders and reachable by anyone who could hand a shopper a link: a
       code plus a recipient in the query string rendered an official-looking
       certificate for a gift card that does not exist. Gift cards are
       delivered by the fulfilment email instead (see
       workers/routes/stripe-webhook.js), so
       the parser and its markup are gone rather than merely hidden. */
  } catch {
    /* Never let a query-param hiccup break this page's "thanks!" message. */
  }
})();

/* ==========================================================
   Birthday Club -- POST /api/birthday-club

   The form's `action` already points at the Worker, so this page works with
   JavaScript off (the Worker answers a form post with a 303 back to
   ?birthday=saved). This block upgrades it to a fetch so nobody loses their
   place on the page, and reads that query parameter on load so the no-JS path
   still gets told what happened.

   MM/DD only. No year is collected here, stored, or accepted by the route.
   ========================================================== */
(function () {
  "use strict";

  var form = document.getElementById("birthdayClubForm");
  var status = document.getElementById("birthdayClubStatus");
  if (!status) return;

  function say(message, isError) {
    status.textContent = message;
    status.hidden = false;
    /* A failure has to be announced as one, not just coloured differently:
       role="status" is polite and does not imply severity. */
    status.setAttribute("role", isError ? "alert" : "status");
  }
  /* The button that was pressed was disabled while it worked, which drops
     keyboard focus to <body>: leave it on the answer. */
  function sayAndFocus(message, isError) {
    say(message, isError);
    status.setAttribute("tabindex", "-1");
    if (typeof status.focus === "function") status.focus();
  }

  /* The no-JS round trip lands back here with its result in the URL. */
  try {
    var landed = new URLSearchParams(window.location.search).get("birthday");
    if (landed === "saved") {
      say("You're in. We'll send something your way on the day.", false);
    } else if (landed === "error") {
      say("That didn't save. Check the email and the MM/DD date and try again.", true);
    }
  } catch {
    /* A URL we cannot parse is not worth breaking the page over. */
  }

  if (!form || typeof fetch !== "function") return;

  /* From here the form is handled in script, so its messages are ours. With
     native validation left on, typing "0614" got the browser's own bubble
     ("Please match the requested format.") and this file's clearer message
     never ran. The attribute is set here and not in the markup so the no-JS
     round trip keeps the browser's checks. */
  form.noValidate = true;

  var DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  /**
   * "0614", "6/14", "06-14" and "06/14" all mean June 14, and so does "614".
   * Exactly one separator, or none: "06//1" used to be read as June 1, which
   * is how a birthday typed with its slash was saved on the wrong day.
   * Three bare digits are taken only when one reading is a real date
   * ("614"); "115" could be January 15 or November 5, so it is asked for
   * again instead of guessed.
   * @param {string} raw What was typed.
   * @return {string} "MM/DD", or "" when it is not one real month and day.
   */
  function normalizeBirthday(raw) {
    var text = String(raw || "").trim();
    function real(month, day) {
      var m = Number(month);
      var d = Number(day);
      if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= DAYS_IN_MONTH[m - 1])) return "";
      return (m < 10 ? "0" : "") + m + "/" + (d < 10 ? "0" : "") + d;
    }
    var split = /^([0-9]{1,2})[/.\- ]([0-9]{1,2})$/.exec(text);
    if (split) return real(split[1], split[2]);
    if (/^[0-9]{4}$/.test(text)) return real(text.slice(0, 2), text.slice(2));
    if (/^[0-9]{3}$/.test(text)) {
      var oneDigitMonth = real(text.slice(0, 1), text.slice(1));
      var twoDigitMonth = real(text.slice(0, 2), text.slice(2));
      if (oneDigitMonth && twoDigitMonth) return "";
      return oneDigitMonth || twoDigitMonth;
    }
    return "";
  }

  /**
   * What the birthday field should hold after a keystroke that made it
   * longer. Puts the slash in as the digits arrive, so a numeric keypad
   * (which has no "/") is all a phone needs, and swallows a slash typed
   * straight after the one it added: "06" becomes "06/", and the "/" a
   * desktop typist then presses must not make "06//".
   * @param {string} value The field's value after the keystroke.
   * @return {string} The value to show.
   */
  function birthdayAsTyped(value) {
    var text = String(value || "");
    var typedSeparator = /^([0-9]{1,2})[^0-9]+$/.exec(text);
    if (typedSeparator) {
      var monthTyped = Number(typedSeparator[1]);
      if (monthTyped >= 1 && monthTyped <= 12) {
        return (monthTyped < 10 ? "0" : "") + monthTyped + "/";
      }
      return text;
    }
    if (/^[0-9]{1,2}[^0-9]{2,}[0-9]{0,2}$/.test(text)) {
      return text.replace(/[^0-9]+/, "/");
    }
    if (/^[0-9]{1,2}$/.test(text)) {
      if (text.length === 2 && Number(text) >= 1 && Number(text) <= 12) return text + "/";
      if (text.length === 1 && Number(text) > 1) return "0" + text + "/";
      /* "13".."19": the 1 was January, the second digit starts the day */
      if (text.length === 2 && text.charAt(0) === "1") return "01/" + text.charAt(1);
    }
    return text;
  }

  /* Only while typing forward: deleting is never fought. */
  var birthdayField = document.getElementById("bday_date");
  if (birthdayField && typeof birthdayField.addEventListener === "function") {
    var lastLength = String(birthdayField.value || "").length;
    birthdayField.addEventListener("input", function () {
      var value = String(birthdayField.value || "");
      if (value.length > lastLength) {
        var shown = birthdayAsTyped(value);
        if (shown !== value) birthdayField.value = shown;
      }
      lastLength = String(birthdayField.value || "").length;
      birthdayField.removeAttribute("aria-invalid");
    });
  }

  function flag(input, message) {
    say(message, true);
    if (input) {
      input.setAttribute("aria-invalid", "true");
      if (status.id) input.setAttribute("aria-describedby", status.id);
      if (typeof input.focus === "function") input.focus();
    }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var emailInput = document.getElementById("bday_email");
    var dateInput = document.getElementById("bday_date");
    var honeypot = form.querySelector('input[name="website_hp"]');
    if (honeypot && honeypot.value) return; /* silent, same as the restock form */

    [emailInput, dateInput].forEach(function (input) {
      if (!input) return;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    });
    var email = emailInput ? emailInput.value.trim() : "";
    if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(email)) {
      flag(emailInput, "Enter the email address to send your birthday treat to.");
      return;
    }
    var birthday = normalizeBirthday(dateInput ? dateInput.value : "");
    if (!birthday) {
      flag(dateInput, "Enter your birthday as month and day, like 06/14.");
      return;
    }
    if (dateInput) dateInput.value = birthday;

    var button = form.querySelector('button[type="submit"]');
    var label = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    function restore() {
      if (!button) return;
      button.disabled = false;
      button.textContent = label;
    }

    fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: email, birthday: birthday })
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { ok: res.ok, body: body || {} };
        });
      })
      .then(function (result) {
        restore();
        /* Never claim success on a response that did not say so. The footer
           newsletter form used to show its confirmation for every outcome,
           including refusals, which is how someone ends up believing they
           signed up for something they did not. */
        if (result.ok && result.body.success) {
          sayAndFocus(result.body.message || "You're in. We'll send something on the day.", false);
          form.reset();
        } else {
          sayAndFocus(result.body.error || "That didn't save. Please try again in a moment.", true);
        }
      })
      .catch(function () {
        restore();
        sayAndFocus("We couldn't reach the server. Please try again in a moment.", true);
      });
  });
})();

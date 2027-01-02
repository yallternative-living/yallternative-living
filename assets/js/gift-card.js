/* global module, require */
/**
 * @fileoverview Digital gift card purchase and live balance lookup widget.
 *
 * Handles preset and custom gift card amount selection, recipient/sender details,
 * translation synchronization for button labels, and live balance inquiries against
 * the Cloudflare Worker endpoint (/api/gift-card-balance). Allows immediate application
 * of checked balances directly into the active cart drawer.
 */
(function () {
  "use strict";

  /* Same-origin direct Cloudflare Worker Route (`yallternativeliving.com/api/*`).
     The legacy Netlify function that used to serve this is deleted (404). */
  var BALANCE_URL = "/api/gift-card-balance";

  var utils =
    (typeof window !== "undefined" && window.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var money = utils.money;
  var normalizeGiftCardCode = (code) => {
    var r = String(code ?? "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, ""),
      b = r.slice(4);
    return r.startsWith("YALL") && b
      ? "YALL-" + (b.length === 12 ? b.replace(/.{4}(?=.)/g, "$&-") : b)
      : r;
  };
  var escapeHtml = utils.escapeHtml;
  var todayInEastern = utils.todayInEastern;

  function say(key, vars, english) {
    var out =
      typeof window !== "undefined" && typeof window.YL_T === "function"
        ? window.YL_T(key, vars || {})
        : "";
    return out && out !== key ? out : english;
  }

  var giftCardInitialized = false;

  function initGiftCardWidget() {
    if (giftCardInitialized) return;
    if (
      !document.getElementById("addGiftCardBtn") &&
      !document.getElementById("giftCardBalanceForm") &&
      !document.getElementById("tabPurchaseGiftCard")
    ) {
      return;
    }
    giftCardInitialized = true;

    var presetBtns = document.querySelectorAll(".preset-btn");
    var themeSwatches = document.querySelectorAll(".theme-swatch");
    var customAmountGroup = document.getElementById("customAmountGroup");
    var customGiftAmount = document.getElementById("customGiftAmount");
    var giftCardAmountDisplay = document.getElementById("giftCardAmountDisplay");
    var giftCardPreview = document.getElementById("giftCardPreview");
    var giftCardThemeLabel = document.getElementById("giftCardThemeLabel");
    var giftCardPreviewAmount = document.getElementById("giftCardPreviewAmount");
    var giftCardPreviewMessage = document.getElementById("giftCardPreviewMessage");
    var giftCardPreviewRecipient = document.getElementById("giftCardPreviewRecipient");
    var giftCardPreviewSender = document.getElementById("giftCardPreviewSender");
    var giftCardPreviewDate = document.getElementById("giftCardPreviewDate");
    var addGiftCardBtn = document.getElementById("addGiftCardBtn");
    var giftRecipientEmail = document.getElementById("giftRecipientEmail");
    var giftSenderName = document.getElementById("giftSenderName");
    var giftMessage = document.getElementById("giftMessage");
    var giftDeliverOn = document.getElementById("giftDeliverOn");

    // Tab switcher elements
    var tabPurchase = document.getElementById("tabPurchaseGiftCard");
    var tabCheckBalance = document.getElementById("tabCheckGiftCardBalance");
    var purchasePanel =
      document.getElementById("giftCardPurchasePanel") ||
      document.querySelector(".gift-card-widget");
    var balancePanel = document.getElementById("giftCardBalancePanel");

    // Balance checker form & elements
    var balanceForm = document.getElementById("giftCardBalanceForm");
    var balanceInput = document.getElementById("giftCardBalanceInput");
    var balanceResult = document.getElementById("giftCardBalanceResult");
    var checkBalanceBtn = document.getElementById("checkBalanceSubmitBtn");

    // --- Tab Switcher Logic ---
    if (tabPurchase && tabCheckBalance && purchasePanel && balancePanel) {
      function setAttr(el, name, value) {
        if (el && typeof el.setAttribute === "function") el.setAttribute(name, value);
      }

      function activateTab(mode, options) {
        var opts = options || {};
        var isBalance = mode === "balance";
        var activeTab = isBalance ? tabCheckBalance : tabPurchase;
        var inactiveTab = isBalance ? tabPurchase : tabCheckBalance;

        activeTab.classList.add("btn-primary", "active");
        activeTab.classList.remove("btn-outline");
        setAttr(activeTab, "aria-selected", "true");
        setAttr(activeTab, "tabindex", "0");

        inactiveTab.classList.remove("btn-primary", "active");
        inactiveTab.classList.add("btn-outline");
        setAttr(inactiveTab, "aria-selected", "false");
        setAttr(inactiveTab, "tabindex", "-1");

        purchasePanel.hidden = isBalance;
        purchasePanel.style.display = isBalance ? "none" : "";
        balancePanel.hidden = !isBalance;
        balancePanel.style.display = isBalance ? "block" : "none";

        if (opts.focusTab && typeof activeTab.focus === "function") {
          activeTab.focus();
        } else if (
          isBalance &&
          opts.focusInput &&
          balanceInput &&
          typeof balanceInput.focus === "function"
        ) {
          balanceInput.focus();
        }
      }

      tabPurchase.addEventListener("click", function () {
        activateTab("purchase");
      });

      tabCheckBalance.addEventListener("click", function () {
        activateTab("balance", { focusInput: true });
      });

      function onTabKeydown(currentMode, e) {
        var key = e && e.key;
        if (key === "ArrowRight" || key === "ArrowLeft") {
          if (typeof e.preventDefault === "function") e.preventDefault();
          activateTab(currentMode === "purchase" ? "balance" : "purchase", { focusTab: true });
        } else if (key === "Home") {
          if (typeof e.preventDefault === "function") e.preventDefault();
          activateTab("purchase", { focusTab: true });
        } else if (key === "End") {
          if (typeof e.preventDefault === "function") e.preventDefault();
          activateTab("balance", { focusTab: true });
        }
      }

      tabPurchase.addEventListener("keydown", function (e) {
        onTabKeydown("purchase", e);
      });
      tabCheckBalance.addEventListener("keydown", function (e) {
        onTabKeydown("balance", e);
      });
    }

    // --- Live Balance Lookup Logic ---
    if (balanceForm && balanceInput && balanceResult) {
      var balanceLookupInFlight = false;
      var lastBalanceState = null;

      function syncBalanceBtnLabel() {
        if (!checkBalanceBtn) return;
        checkBalanceBtn.textContent = balanceLookupInFlight
          ? say("gift.checking", null, "Checking...")
          : say("gift.checkBalance", null, "Check Balance");
      }

      function renderBalanceState() {
        syncBalanceBtnLabel();
        if (!lastBalanceState) return;
        balanceResult.hidden = false;
        var st = lastBalanceState;
        if (st.kind === "loading") {
          balanceResult.innerHTML =
            '<p class="muted" style="font-size: 0.9rem;">' +
            escapeHtml(say("gift.lookingUp", null, "Looking up gift card balance...")) +
            "</p>";
          return;
        }
        if (st.kind === "error") {
          balanceResult.innerHTML = errorBox(say(st.key, null, st.fallback));
          return;
        }
        if (st.kind === "redeemed") {
          balanceResult.innerHTML =
            '<div style="background: var(--ink-2); border: 1px solid var(--hide); border-radius: var(--radius); padding: 14px; margin-top: 12px; text-align: center;">' +
            '  <p style="margin: 0; color: var(--rose-text); font-weight: 600;">' +
            escapeHtml(say("gift.fullyRedeemed", null, "Card Fully Redeemed")) +
            "</p>" +
            '  <p class="muted" style="font-size: 0.82rem; margin: 4px 0 0 0;">' +
            escapeHtml(
              say("gift.remainingZero", null, "This gift code has a remaining balance of $0.")
            ) +
            "</p>" +
            "</div>";
          return;
        }
        if (st.kind === "balance") {
          var data = st.data;
          var rawCode = st.rawCode;
          var formatted = escapeHtml(data.formattedBalance || money(data.balance));
          var initial = data.initialAmount
            ? " " +
              escapeHtml(
                say(
                  "tpl.giftInitialAmount",
                  { amount: money(data.initialAmount) },
                  "(of " + money(data.initialAmount) + " initial)"
                )
              )
            : "";
          /* Money a checkout in progress is holding is already out of the
           balance; say so, or the card looks short (verify-D M-5). */
          var pendingCents = Number(data.pendingCents) || 0;
          var pendingNote =
            pendingCents > 0
              ? '<p class="muted" style="font-size: 0.82rem; margin: 0 0 12px 0;">' +
                escapeHtml(
                  say(
                    "tpl.giftPendingHold",
                    { amount: money(pendingCents / 100) },
                    money(pendingCents / 100) +
                      " is held by a checkout that is still in progress; it comes back to the card if that checkout is abandoned."
                  )
                ) +
                "</p>"
              : "";

          balanceResult.innerHTML =
            '<div style="background: var(--ink-2); border: 1px solid var(--whiskey); border-radius: var(--radius); padding: 16px; margin-top: 12px; text-align: center;">' +
            '  <span style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em; color: var(--whiskey); font-weight: 700; display: block; margin-bottom: 4px;">' +
            escapeHtml(say("gift.availableBalance", null, "Available Balance")) +
            "</span>" +
            '  <div style="font-size: 2rem; font-weight: 700; color: var(--paper); margin-bottom: 4px;">' +
            formatted +
            "</div>" +
            '  <p class="muted" style="font-size: 0.82rem; margin: 0 0 12px 0;">' +
            escapeHtml(say("gift.codePrefix", null, "Code:")) +
            " <strong>" +
            escapeHtml(normalizeGiftCardCode(data.code) || rawCode) +
            "</strong>" +
            initial +
            " · " +
            escapeHtml(say("gift.neverExpires", null, "Never Expires")) +
            "</p>" +
            pendingNote +
            '  <button type="button" class="btn btn-sm btn-primary" id="applyCheckedGiftCardBtn" style="border-radius: 20px;">' +
            escapeHtml(say("gift.applyToCartNow", null, "Apply to Cart Now")) +
            "</button>" +
            '  <p class="muted" id="giftCardApplyStatus" role="status" style="font-size: 0.8rem; margin: 8px 0 0 0;"' +
            (st.applyFailed ? "" : " hidden") +
            ">" +
            (st.applyFailed
              ? escapeHtml(
                  say(
                    "gift.applyFailed",
                    null,
                    "We couldn't apply this card automatically. Enter the code in the cart at checkout."
                  )
                )
              : "") +
            "</p>" +
            "</div>";

          var applyBtn = document.getElementById("applyCheckedGiftCardBtn");
          if (applyBtn) {
            applyBtn.addEventListener("click", function () {
              /* This used to write yl_applied_gift_card into localStorage
               directly, inside a try/catch that swallowed every failure:
               in private mode the click did nothing at all, and even when
               it worked the open drawer went on showing the old total
               because nothing told the cart to re-read storage. The cart
               owns its own state -- hand the card to it. */
              var applied =
                window.YLCart &&
                typeof window.YLCart.applyGiftCard === "function" &&
                window.YLCart.applyGiftCard({
                  code: normalizeGiftCardCode(data.code) || rawCode,
                  balance: data.balance,
                  valid: true
                });

              if (!applied) {
                st.applyFailed = true;
                var status = document.getElementById("giftCardApplyStatus");
                if (status) {
                  status.hidden = false;
                  status.textContent = say(
                    "gift.applyFailed",
                    null,
                    "We couldn't apply this card automatically. Enter the code in the cart at checkout."
                  );
                }
                return;
              }

              var modal = document.getElementById("giftCardModal");
              if (modal && modal.open && typeof modal.close === "function") modal.close();

              // Open cart drawer if available
              var cartToggle =
                document.getElementById("cartToggle") || document.querySelector(".cart-toggle");
              if (cartToggle) cartToggle.click();
            });
          }
        }
      }

      function setBalanceInputInvalid(key, fallback) {
        lastBalanceState = { kind: "error", key: key, fallback: fallback };
        renderBalanceState();
        if (typeof balanceInput.setAttribute === "function") {
          balanceInput.setAttribute("aria-invalid", "true");
          balanceInput.setAttribute("aria-describedby", "giftCardBalanceResult");
        }
      }

      function clearBalanceInputInvalid() {
        if (typeof balanceInput.removeAttribute === "function") {
          balanceInput.removeAttribute("aria-invalid");
          balanceInput.removeAttribute("aria-describedby");
        }
      }

      function finishBalanceLookup() {
        balanceLookupInFlight = false;
        if (checkBalanceBtn) {
          if (typeof checkBalanceBtn.removeAttribute === "function") {
            checkBalanceBtn.removeAttribute("aria-disabled");
          }
          syncBalanceBtnLabel();
        }
      }

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("yl-language-changed", renderBalanceState);
      }

      if (typeof balanceInput.addEventListener === "function") {
        balanceInput.addEventListener("input", clearBalanceInputInvalid);
      }

      if (checkBalanceBtn && typeof checkBalanceBtn.addEventListener === "function") {
        checkBalanceBtn.addEventListener("click", function (e) {
          if (balanceLookupInFlight && e && typeof e.preventDefault === "function") {
            e.preventDefault();
          }
        });
      }

      balanceForm.addEventListener("submit", function (e) {
        e.preventDefault();
        if (balanceLookupInFlight) return;

        var rawCode = normalizeGiftCardCode(balanceInput.value);
        if (!rawCode) {
          setBalanceInputInvalid(
            "gift.enterCode",
            "Please enter a gift card code (for example, YALL-XXXX-XXXX-XXXX)."
          );
          if (typeof balanceInput.focus === "function") balanceInput.focus();
          return;
        }

        clearBalanceInputInvalid();
        balanceLookupInFlight = true;

        if (checkBalanceBtn) {
          if (typeof checkBalanceBtn.setAttribute === "function") {
            checkBalanceBtn.setAttribute("aria-disabled", "true");
          }
        }

        lastBalanceState = { kind: "loading" };
        renderBalanceState();

        // POSTed, not GETed: a code in the query string is logged by every
        // proxy in the path, kept in browser history and sent on in Referer.
        // The Worker takes {code} as a JSON body and answers no-store.
        fetchBalanceWithTimeout(BALANCE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ code: rawCode })
        })
          .then(function (out) {
            var data = out.isJson ? out.data : null;
            finishBalanceLookup();

            if (out.status === 429) {
              // Rate-limited, not rejected. "Not found" here would send the
              // shopper hunting for a card that is sitting in their hand.
              lastBalanceState = {
                kind: "error",
                key: "cart.promoThrottled",
                fallback: "Too many attempts, try again in a minute."
              };
              renderBalanceState();
            } else if (!data || out.status >= 500) {
              // Our failure, not a missing card.
              lastBalanceState = {
                kind: "error",
                key: "gift.checkError",
                fallback:
                  "We couldn't check the balance just now. Your card is fine; please try again in a moment."
              };
              renderBalanceState();
            } else if (data && data.valid && data.balance > 0) {
              clearBalanceInputInvalid();
              lastBalanceState = {
                kind: "balance",
                data: data,
                rawCode: rawCode,
                applyFailed: false
              };
              renderBalanceState();
            } else if (data && data.valid && data.balance === 0) {
              clearBalanceInputInvalid();
              lastBalanceState = { kind: "redeemed" };
              renderBalanceState();
            } else {
              if (data && typeof data.error === "string" && /format/i.test(data.error)) {
                setBalanceInputInvalid(
                  "gift.badFormat",
                  "That code doesn't look right. It should read YALL-XXXX-XXXX-XXXX (dashes optional)."
                );
              } else {
                setBalanceInputInvalid(
                  "gift.notFound",
                  "We couldn't find a gift card with that code. Check the code in your gift email and try again."
                );
              }
            }
          })
          .catch(function () {
            finishBalanceLookup();
            lastBalanceState = {
              kind: "error",
              key: "gift.networkError",
              fallback: "Network error checking balance. Please try again."
            };
            renderBalanceState();
          });
      });
    }

    /**
     * Delegates balance lookup requests to the shared fetchWithTimeoutJson helper.
     */
    function fetchBalanceWithTimeout(url, options) {
      return window.YL_FETCH_JSON.fetchWithTimeoutJson(url, options);
    }

    /**
     * Constructs an HTML markup string for an error alert box.
     *
     * Every message that reaches this box is server-supplied or shopper-typed:
     * escape it on the way in, once, here.
     *
     * @param {string} msg Raw error message text to escape and display.
     * @return {string} HTML markup string representing the error box.
     */
    function errorBox(msg) {
      return (
        '<div style="background: oklch(from var(--error) l c h / 0.12); border: 1px solid var(--error); border-radius: var(--radius); padding: 14px; margin-top: 12px; text-align: center;">' +
        '  <p style="margin: 0; color: var(--paper); font-size: 0.88rem;">' +
        escapeHtml(msg) +
        "</p>" +
        "</div>"
      );
    }

    /**
     * Whether the Worker will accept this as a gift card recipient's address.
     *
     * The same rule as validateGiftRecipientEmail() in workers/checkout.js,
     * character for character: control bytes removed and outer whitespace
     * trimmed, at most 254 characters, and a domain with at least one dot. The
     * form used to ask the browser instead (checkValidity on type="email"), and a
     * browser calls "mama@gmail" a valid address -- so the card went into the
     * cart, and the shopper was only told at Checkout, by the Worker, about a
     * field on a form that had already closed (2026-12 rendered audit).
     * scripts/cart-engine.test.js runs both against the same addresses.
     *
     * @param {?string} raw The address as typed.
     * @return {boolean} True when checkout will take it.
     */
    function recipientEmailOk(raw) {
      var clean = String(raw === null || raw === undefined ? "" : raw)
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
        .trim();
      return (
        !!clean &&
        clean.length <= 254 &&
        /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(clean)
      );
    }

    // --- Purchase Flow Logic ---
    if (!presetBtns.length || !addGiftCardBtn) return;

    /* The button's label is composed with the amount in the middle ("Add $25
     Gift Card to Cart"), so the whole-text-node matcher in translator.js can
     never match it -- no single English phrase equals every amount's version
     of it (live audit LOW-1). tpl.addGiftCard is the template dictionary key
     ("Add {amount} Gift Card to Cart"); window.YL_T fills it in for whatever
     language is active right now, and falls back to plain English
     concatenation when translator.js has not loaded (e.g. this file's own
     unit tests, which run without it). lastGiftAmount is remembered so the
     "yl-language-changed" listener below can re-render the button in the
     newly selected language without needing the amount passed back in. */
    var lastGiftAmount = 25;

    /**
     * Computes localized label text for the gift card add-to-cart button.
     *
     * @param {number} amount Dollar amount selected for the gift card.
     * @return {string} Localized button label text.
     */
    function giftButtonText(amount) {
      if (typeof window !== "undefined" && typeof window.YL_T === "function") {
        return window.YL_T("tpl.addGiftCard", { amount: "$" + amount });
      }
      return "Add $" + amount + " Gift Card to Cart";
    }

    /**
     * Updates the button label text for the add-to-cart gift card button.
     *
     * @param {number} amount Dollar amount selected for the gift card.
     * @return {void}
     */
    function renderGiftButtonText(amount) {
      lastGiftAmount = amount;
      var btnTextEl = document.getElementById("addGiftCardBtnText");
      if (btnTextEl) {
        btnTextEl.textContent = giftButtonText(amount);
      }
    }

    function renderGiftPointsBadge(amount) {
      var badge = document.querySelector(".pdp-price-row .alt-points-badge");
      if (
        !badge ||
        !window.YL_UTILS ||
        typeof window.YL_UTILS.loyaltyPointsForPrice !== "function"
      ) {
        return;
      }
      var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      var emoji = site.loyaltyBadgeEmoji || "★";
      var unit = site.loyaltyPointsName || "Alt-Points";
      var pts = String(window.YL_UTILS.loyaltyPointsForPrice(amount, 1));
      var vars = { emoji: emoji, points: pts, unit: unit };
      var english = emoji + " Earn " + pts + " " + unit;
      badge.setAttribute("data-i18n-tpl", "tpl.earnPoints");
      badge.setAttribute("data-i18n-vars", JSON.stringify(vars));
      badge.__ylOriginalText = english;
      badge.textContent = say("tpl.earnPoints", vars, english);
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("yl-language-changed", function () {
        renderGiftButtonText(lastGiftAmount);
        renderGiftPointsBadge(lastGiftAmount);
      });
    }

    /* Render once at load, in whatever language is already active, instead of
     waiting for the first amount change or the next "yl-language-changed"
     event. Loading the page with ?lang=es (or a saved preference) runs
     translator.js's init() -- and its language switch, and the event this
     listens for -- before this script tag has necessarily executed, so
     without this the button shipped in English until the shopper touched a
     preset (verified live: shop.html?lang=es showed "Add $25 Gift Card to
     Cart" at load). The build always marks one preset .active (25 by
     default); read it instead of assuming, so a custom-picked amount
     mid-session survives a reload of this script correctly too. */
    function parseGiftAmount(raw) {
      var trimmed = String(raw === null || raw === undefined ? "" : raw).trim();
      if (!trimmed) return NaN;
      var num = Number(trimmed);
      if (!Number.isFinite(num)) return NaN;
      return Math.round(num);
    }

    (function renderInitialGiftButtonText() {
      var activePreset = null;
      for (var i = 0; i < presetBtns.length; i++) {
        if (presetBtns[i].classList.contains("active")) {
          activePreset = presetBtns[i];
          break;
        }
      }
      var initialAmount =
        activePreset && activePreset.getAttribute("data-amount")
          ? parseGiftAmount(activePreset.getAttribute("data-amount"))
          : customGiftAmount && customGiftAmount.value
            ? parseGiftAmount(customGiftAmount.value)
            : 25;
      var resolvedAmount = isNaN(initialAmount) ? 25 : initialAmount;
      if (resolvedAmount < 10) resolvedAmount = 10;
      if (resolvedAmount > 500) resolvedAmount = 500;
      var initialStickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");
      if (initialStickyPrice) {
        initialStickyPrice.textContent = "$" + resolvedAmount;
      }
      renderGiftButtonText(resolvedAmount);
    })();

    var selectedGiftTheme = "classic";
    var GIFT_THEME_EDITIONS = {
      classic: "Classic Edition",
      birthday: "Birthday Edition",
      "thank-you": "Thank You Edition",
      "self-care": "Self-Care Edition",
      holiday: "Holiday Edition"
    };

    function formatPreviewDate(raw) {
      var val = String(raw || "").trim();
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
      if (!m) return "Right away";
      var dt = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
      try {
        return dt.toLocaleDateString("en-US", {
          timeZone: "UTC",
          month: "short",
          day: "numeric",
          year: "numeric"
        });
      } catch (err) {
        return val;
      }
    }

    function applyGiftTheme(slug, editionLabel) {
      var nextSlug = String(slug || "classic")
        .trim()
        .toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(GIFT_THEME_EDITIONS, nextSlug)) {
        nextSlug = "classic";
      }
      selectedGiftTheme = nextSlug;
      if (giftCardPreview && typeof giftCardPreview.setAttribute === "function") {
        giftCardPreview.setAttribute("data-theme", nextSlug);
      }
      if (giftCardThemeLabel) {
        giftCardThemeLabel.textContent =
          editionLabel || GIFT_THEME_EDITIONS[nextSlug] || "Classic Edition";
      }
      addGiftCardBtn.setAttribute("data-item-custom6-name", "Occasion Theme");
      addGiftCardBtn.setAttribute("data-item-custom6-value", nextSlug);
    }

    function syncGiftCardPreview() {
      if (giftCardPreviewRecipient) {
        var recipientVal = giftRecipientEmail ? giftRecipientEmail.value.trim() : "";
        giftCardPreviewRecipient.textContent = recipientVal || "friend@example.com";
      }
      if (giftCardPreviewSender) {
        var senderVal = giftSenderName ? giftSenderName.value.trim() : "";
        giftCardPreviewSender.textContent = senderVal || "You";
      }
      if (giftCardPreviewMessage) {
        var msgVal = giftMessage ? giftMessage.value.trim() : "";
        giftCardPreviewMessage.textContent = msgVal
          ? "\u201c" + msgVal + "\u201d"
          : "\u201cA thoughtful gift from Y'allternative Living.\u201d";
      }
      if (giftCardPreviewDate) {
        var dateVal = giftDeliverOn ? giftDeliverOn.value.trim() : "";
        giftCardPreviewDate.textContent = formatPreviewDate(dateVal);
      }
    }

    if (themeSwatches && themeSwatches.length) {
      var initialSwatch = null;
      for (var tIdx = 0; tIdx < themeSwatches.length; tIdx++) {
        if (themeSwatches[tIdx].classList.contains("active")) {
          initialSwatch = themeSwatches[tIdx];
          break;
        }
      }
      if (initialSwatch) {
        applyGiftTheme(
          initialSwatch.getAttribute("data-theme"),
          initialSwatch.getAttribute("data-theme-edition")
        );
      } else {
        applyGiftTheme("classic");
      }
      themeSwatches.forEach(function (swatch) {
        swatch.addEventListener("click", function () {
          themeSwatches.forEach(function (s) {
            s.classList.remove("active");
            s.setAttribute("aria-pressed", "false");
          });
          swatch.classList.add("active");
          swatch.setAttribute("aria-pressed", "true");
          applyGiftTheme(
            swatch.getAttribute("data-theme"),
            swatch.getAttribute("data-theme-edition")
          );
        });
      });
    } else {
      applyGiftTheme(addGiftCardBtn.getAttribute("data-item-custom6-value") || "classic");
    }
    syncGiftCardPreview();

    function applyGiftAmountUi(finalAmount) {
      if (giftCardAmountDisplay) {
        giftCardAmountDisplay.textContent = "$" + finalAmount;
      }
      if (giftCardPreviewAmount) {
        giftCardPreviewAmount.textContent = "$" + finalAmount;
      }
      renderGiftPointsBadge(finalAmount);
      var stickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");
      if (stickyPrice) {
        stickyPrice.textContent = "$" + finalAmount;
      }
      addGiftCardBtn.setAttribute("data-item-custom1-value", "Preset $" + finalAmount);
      renderGiftButtonText(finalAmount);
    }

    /**
     * Clamps and updates the selected gift card denomination across UI elements.
     *
     * Constrains the amount between $10 and $500, updates display elements,
     * sets the custom cart attribute, and updates button text.
     *
     * @param {number} amount Requested gift card dollar amount.
     * @return {void}
     */
    function updateGiftCardAmount(amount) {
      var finalAmount = amount;
      if (finalAmount < 10) finalAmount = 10;
      if (finalAmount > 500) finalAmount = 500;

      applyGiftAmountUi(finalAmount);
      if (customGiftAmount) {
        customGiftAmount.value = finalAmount;
      }
    }

    presetBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        presetBtns.forEach(function (b) {
          b.classList.remove("active");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("active");
        btn.setAttribute("aria-pressed", "true");

        if (btn.id === "customPresetBtn") {
          if (customAmountGroup) customAmountGroup.style.display = "block";
          var parsedCustom = parseGiftAmount(customGiftAmount ? customGiftAmount.value : "");
          updateGiftCardAmount(isNaN(parsedCustom) ? 25 : parsedCustom);
        } else {
          if (customAmountGroup) customAmountGroup.style.display = "none";
          updateGiftCardAmount(parseGiftAmount(btn.getAttribute("data-amount")));
        }
      });
    });

    if (customGiftAmount) {
      var amountNote = document.getElementById("customGiftAmountNote");

      /**
       * Updates helper text describing custom gift card denomination constraints.
       *
       * @param {string} raw Raw value typed into input.
       * @param {number} clamped Value clamped to allowed limits ($10 to $500).
       * @return {void}
       */
      function noteAmount(raw, clamped) {
        if (!amountNote) return;
        var trimmed = String(raw === null || raw === undefined ? "" : raw).trim();
        var typed = Number(trimmed);
        if (trimmed === "" || !Number.isFinite(typed))
          amountNote.textContent = say(
            "gift.wholeDollar",
            null,
            "Any whole-dollar amount from $10 to $500."
          );
        else if (typed < 10)
          amountNote.textContent = say(
            "gift.amountMin",
            null,
            "The minimum is $10, so we've set it to $10."
          );
        else if (typed > 500)
          amountNote.textContent = say(
            "gift.amountMax",
            null,
            "The maximum is $500, so we've set it to $500."
          );
        else if (typed !== clamped)
          amountNote.textContent = say(
            "tpl.gcRounded",
            { amount: "$" + clamped },
            "Whole dollars only: rounded to $" + clamped + "."
          );
        else
          amountNote.textContent = say(
            "gift.wholeDollar",
            null,
            "Any whole-dollar amount from $10 to $500."
          );
      }
      customGiftAmount.addEventListener("input", function () {
        var raw = customGiftAmount.value;
        var val = parseGiftAmount(raw);
        var clamped = isNaN(val) ? 25 : val;
        if (clamped < 10) clamped = 10;
        if (clamped > 500) clamped = 500;
        noteAmount(raw, clamped);
        applyGiftAmountUi(clamped);
      });

      customGiftAmount.addEventListener("change", function () {
        var raw = customGiftAmount.value;
        var parsed = parseGiftAmount(raw);
        var val = isNaN(parsed) ? 25 : parsed;
        if (val < 10) val = 10;
        if (val > 500) val = 500;
        noteAmount(raw, val);
        updateGiftCardAmount(val);
      });
    }

    if (giftRecipientEmail) {
      giftRecipientEmail.addEventListener("input", function () {
        var err = document.getElementById("giftRecipientEmailError");
        if (err) err.hidden = true;
        giftRecipientEmail.removeAttribute("aria-invalid");
        addGiftCardBtn.setAttribute("data-item-custom2-value", giftRecipientEmail.value.trim());
        syncGiftCardPreview();
      });
    }
    if (giftSenderName) {
      giftSenderName.addEventListener("input", function () {
        var err = document.getElementById("giftSenderNameError");
        if (err) err.hidden = true;
        giftSenderName.removeAttribute("aria-invalid");
        addGiftCardBtn.setAttribute("data-item-custom3-value", giftSenderName.value.trim());
        syncGiftCardPreview();
      });
    }
    if (giftMessage) {
      giftMessage.addEventListener("input", function () {
        addGiftCardBtn.setAttribute("data-item-custom4-value", giftMessage.value.trim());
        syncGiftCardPreview();
      });
    }

    function deliverOnBounds(now) {
      var min = todayInEastern(now);
      var p = min.split("-");
      var max = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + 365)).toISOString().slice(0, 10);
      return { min: min, max: max };
    }

    function validateDeliverOnInput(raw, now) {
      var val = String(raw || "").trim();
      if (!val) return "";
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
      if (!m) {
        return say("gift.invalidDeliverOn", null, "Please pick a valid send date.");
      }
      var y = parseInt(m[1], 10);
      var mo = parseInt(m[2], 10);
      var da = parseInt(m[3], 10);
      var probe = new Date(Date.UTC(y, mo - 1, da));
      if (
        probe.getUTCFullYear() !== y ||
        probe.getUTCMonth() + 1 !== mo ||
        probe.getUTCDate() !== da
      ) {
        return say("gift.invalidDeliverOn", null, "Please pick a valid send date.");
      }
      var bounds = deliverOnBounds(now);
      if (val < bounds.min) {
        return say("gift.pastDeliverOn", null, "Send date cannot be in the past.");
      }
      if (val > bounds.max) {
        return say(
          "gift.maxDeliverOn",
          null,
          "Gift cards can be scheduled up to 365 days in advance."
        );
      }
      return "";
    }

    function refreshDeliverOnBounds() {
      var bounds = deliverOnBounds();
      if (giftDeliverOn) {
        giftDeliverOn.setAttribute("min", bounds.min);
        giftDeliverOn.setAttribute("max", bounds.max);
      }
      return bounds;
    }

    if (giftDeliverOn) {
      refreshDeliverOnBounds();
      var syncDeliverOn = function () {
        refreshDeliverOnBounds();
        var err = document.getElementById("giftDeliverOnError");
        if (err) err.hidden = true;
        giftDeliverOn.removeAttribute("aria-invalid");
        addGiftCardBtn.setAttribute("data-item-custom5-value", giftDeliverOn.value.trim());
        syncGiftCardPreview();
      };
      giftDeliverOn.addEventListener("input", syncDeliverOn);
      giftDeliverOn.addEventListener("change", syncDeliverOn);
    }

    addGiftCardBtn.addEventListener("click", function (e) {
      if (giftDeliverOn) refreshDeliverOnBounds();
      if (giftRecipientEmail) {
        addGiftCardBtn.setAttribute("data-item-custom2-value", giftRecipientEmail.value.trim());
      }
      if (giftSenderName) {
        addGiftCardBtn.setAttribute("data-item-custom3-value", giftSenderName.value.trim());
      }
      if (giftMessage) {
        addGiftCardBtn.setAttribute("data-item-custom4-value", giftMessage.value.trim());
      }
      if (giftDeliverOn) {
        addGiftCardBtn.setAttribute("data-item-custom5-value", giftDeliverOn.value.trim());
      }
      addGiftCardBtn.setAttribute("data-item-custom6-name", "Occasion Theme");
      addGiftCardBtn.setAttribute("data-item-custom6-value", selectedGiftTheme);

      var emailError = document.getElementById("giftRecipientEmailError");
      if (giftRecipientEmail && !recipientEmailOk(giftRecipientEmail.value)) {
        if (emailError) {
          emailError.textContent = giftRecipientEmail.value.trim()
            ? say("gift.invalidEmail", null, "That doesn't look like an email address.")
            : say(
                "gift.missingEmail",
                null,
                "Add the recipient's email so we know where to send the card."
              );
          emailError.hidden = false;
        }
        giftRecipientEmail.setAttribute("aria-invalid", "true");
        giftRecipientEmail.focus();
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      var senderError = document.getElementById("giftSenderNameError");
      if (
        giftSenderName &&
        (!giftSenderName.value.trim() ||
          (typeof giftSenderName.checkValidity === "function" && !giftSenderName.checkValidity()))
      ) {
        if (senderError) {
          senderError.textContent = say(
            "gift.missingSenderName",
            null,
            "Add your name so they know who the gift card is from."
          );
          senderError.hidden = false;
        }
        giftSenderName.setAttribute("aria-invalid", "true");
        giftSenderName.focus();
        e.stopPropagation();
        e.preventDefault();
        return;
      }

      var deliverError = document.getElementById("giftDeliverOnError");
      var deliverMsg = giftDeliverOn ? validateDeliverOnInput(giftDeliverOn.value) : "";
      if (giftDeliverOn && deliverMsg) {
        if (deliverError) {
          deliverError.textContent = deliverMsg;
          deliverError.hidden = false;
        }
        giftDeliverOn.setAttribute("aria-invalid", "true");
        giftDeliverOn.focus();
        e.stopPropagation();
        e.preventDefault();
        return;
      }

      /* Leave #giftCardModal open for cart.js's delegated click handler so
       handoffModalDialog transfers opener focus cleanly and avoids dropping
       focus to document.body. */
      return;
    });
  }

  function loadGiftCardCssFallback(href) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return Promise.resolve();
    }
    if (
      typeof document.querySelector === "function" &&
      (document.querySelector('link[rel="stylesheet"][href="' + href + '"]') ||
        document.querySelector('link[rel="stylesheet"][href*="' + href.slice(1) + '"]'))
    ) {
      return Promise.resolve();
    }
    var parent = document.head || document.body || document.documentElement;
    if (!parent) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = function () {
        resolve();
      };
      link.onerror = function (e) {
        if (link.parentNode) link.parentNode.removeChild(link);
        reject(e || new Error("Stylesheet load failed"));
      };
      parent.appendChild(link);
    });
  }

  function focusGiftModal(modal) {
    setTimeout(function () {
      if (!modal || !modal.open) return;
      var first =
        (typeof modal.querySelector === "function" && modal.querySelector("[data-amount]")) ||
        (typeof document !== "undefined" && document.getElementById("closeGiftModalBtn"));
      if (first && typeof first.focus === "function") {
        try {
          first.focus({ preventScroll: true });
        } catch {
          first.focus();
        }
      }
      modal.scrollTop = 0;
      var scroller =
        typeof modal.querySelector === "function"
          ? modal.querySelector(".gift-modal-content, .gift-modal-body")
          : null;
      if (scroller) scroller.scrollTop = 0;
    }, 50);
  }

  function openGiftModal(opener, targetModal, loadCssFn) {
    var modal =
      targetModal ||
      (typeof document !== "undefined" ? document.getElementById("giftCardModal") : null);
    if (!modal) return Promise.resolve();
    var cssLoader =
      typeof loadCssFn === "function"
        ? loadCssFn
        : typeof window !== "undefined" && typeof window.YL_LOAD_LAZY_STYLESHEET === "function"
          ? window.YL_LOAD_LAZY_STYLESHEET
          : loadGiftCardCssFallback;
    var modalA11y =
      typeof window !== "undefined" &&
      window.YL_UTILS &&
      typeof window.YL_UTILS.loadModule === "function"
        ? window.YL_UTILS.loadModule("modules/a11y-modal", "YL_A11yModal").catch(function () {})
        : Promise.resolve();
    return Promise.all([
      Promise.resolve(cssLoader("/assets/css/gift-card.css")).catch(function () {
        /* Fall back to opening the functional dialog if CSS fails to load. */
      }),
      modalA11y
    ]).then(function () {
      if (typeof window !== "undefined" && window.YL_UTILS && window.YL_UTILS.hydrateDialog) {
        window.YL_UTILS.hydrateDialog(modal);
      }
      if (typeof window !== "undefined" && typeof window.YL_INIT_GIFT_CARD === "function") {
        window.YL_INIT_GIFT_CARD();
      } else {
        initGiftCardWidget();
      }
      modal._ylOpener = opener;
      modal._ylCartHandoff = false;
      if (!modal.open && typeof modal.showModal === "function") {
        modal.showModal();
      }
      focusGiftModal(modal);
    });
  }

  function initGiftCardModal() {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    var giftModal = document.getElementById("giftCardModal");
    if (!giftModal || typeof giftModal.addEventListener !== "function") return;

    if (typeof document.addEventListener === "function") {
      document.addEventListener("click", function (e) {
        if (!e || !e.target || typeof e.target.closest !== "function") return;
        var target = e.target.closest('a[href="#gift-cards"]');
        if (!target) {
          var card = e.target.closest('.card[data-id="yallternative-gift-card"]');
          if (card && !e.target.closest(".wish-btn") && !e.target.closest(".card-gallery-dot")) {
            target = card;
          }
        }
        if (target) {
          e.preventDefault();
          openGiftModal(
            document.activeElement &&
              document.activeElement !== document.body &&
              document.activeElement !== document.documentElement
              ? document.activeElement
              : target
          );
        }
      });
    }

    giftModal.addEventListener("click", function (e) {
      if (
        e &&
        e.target &&
        typeof e.target.closest === "function" &&
        e.target.closest("#closeGiftModalBtn")
      ) {
        giftModal.close();
      }
    });

    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      giftModal.addEventListener("click", function (event) {
        if (event.target !== giftModal) return;
        var rect = giftModal.getBoundingClientRect();
        var isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isDialogContent) {
          giftModal.close();
        }
      });
    }

    giftModal.addEventListener("close", function () {
      var a11y = typeof window !== "undefined" ? window.YL_A11y : null;
      if (!giftModal._ylCartHandoff && a11y && typeof a11y.restoreFocus === "function") {
        a11y.restoreFocus(giftModal._ylOpener, {
          fallback: ['a[href="#gift-cards"]', ".cart-toggle"]
        });
      }
      giftModal._ylCartHandoff = false;
    });

    if (
      typeof window !== "undefined" &&
      window.location &&
      window.location.hash === "#gift-cards"
    ) {
      openGiftModal(null, giftModal);
    }
  }

  if (typeof window !== "undefined") {
    if (!window.YL_INIT_GIFT_CARD) window.YL_INIT_GIFT_CARD = initGiftCardWidget;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { openGiftModal: openGiftModal };
  }
  if (typeof document !== "undefined") {
    initGiftCardWidget();
    initGiftCardModal();
  }
})();

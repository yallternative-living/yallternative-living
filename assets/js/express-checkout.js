/* global module, require */
/**
 * @fileoverview Stripe Express Checkout Element (Apple Pay, Google Pay, Link)
 * mounted on demand inside the cart drawer dock and product detail pages.
 *
 * Lazy-loaded by cart.js ONLY when site.stripePublishableKey is configured and
 * either the cart drawer is open with an eligible cart or a PDP buy box is
 * visible. Pages with an empty cart and no PDP buy box never request this file
 * or https://js.stripe.com/v3/.
 */
(function (root) {
  "use strict";
  if (root && root.YL_EXPRESS_CHECKOUT && typeof module === "undefined") return;

  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  var deltaForLabel = utils.deltaForLabel;
  var EXPRESS_URL = "/api/express-checkout";
  var STRIPE_MIN_CHARGE_CENTS = 50;
  var controllers = {};
  var mountSeq = {};
  var pdpObserver = null;
  var lastPdpOpts = null;
  var pdpConfirmedKey = null;
  var lastPdpKey = null;
  var themeObserver = null;
  var themeObservedEl = null;
  var lastTheme = null;

  function hasAnyWallet(methods) {
    if (!methods || typeof methods !== "object") return false;
    return Object.keys(methods).some(function (key) {
      return Boolean(methods[key]);
    });
  }

  function buildAppearance() {
    var theme = "night";
    if (typeof document !== "undefined" && document.documentElement) {
      var attr = document.documentElement.getAttribute("data-theme");
      if (attr === "light") theme = "stripe";
    }
    return { theme: theme };
  }

  function syncTheme() {
    var appearance = buildAppearance();
    if (lastTheme === appearance.theme) return;
    lastTheme = appearance.theme;
    Object.keys(controllers).forEach(function (key) {
      var ctrl = controllers[key];
      if (ctrl && ctrl.elements && typeof ctrl.elements.update === "function") {
        try {
          ctrl.elements.update({ appearance: appearance });
        } catch {
          /* ignore transient update error */
        }
      }
    });
  }

  function watchTheme() {
    if (
      typeof MutationObserver !== "function" ||
      typeof document === "undefined" ||
      !document.documentElement
    ) {
      return;
    }
    if (themeObserver && themeObservedEl === document.documentElement) return;
    if (themeObserver) {
      try {
        themeObserver.disconnect();
      } catch {
        /* ignore */
      }
      themeObserver = null;
      themeObservedEl = null;
    }
    lastTheme = buildAppearance().theme;
    themeObservedEl = document.documentElement;
    themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(themeObservedEl, {
      attributes: true,
      attributeFilter: ["data-theme"]
    });
  }

  function postExpress(body) {
    return fetch(EXPRESS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          return { res: res, data: data };
        });
    });
  }

  function setLoadingState(mountEl, fallbackEl) {
    if (mountEl) {
      mountEl.hidden = false;
      mountEl.inert = true;
      if (typeof mountEl.setAttribute === "function") {
        mountEl.setAttribute("data-express-loading", "true");
        mountEl.setAttribute("aria-hidden", "true");
      }
    }
    if (fallbackEl) fallbackEl.hidden = false;
  }

  function setFallbackState(mountEl, fallbackEl, showExpress) {
    if (mountEl) {
      mountEl.inert = false;
      if (typeof mountEl.removeAttribute === "function") {
        mountEl.removeAttribute("data-express-loading");
        mountEl.removeAttribute("aria-hidden");
      }
      mountEl.hidden = !showExpress;
    }
    if (fallbackEl) fallbackEl.hidden = Boolean(showExpress);
  }

  function unmount(surface) {
    var key = surface || "cart";
    if (key === "pdp") {
      pdpConfirmedKey = null;
    }
    mountSeq[key] = (mountSeq[key] || 0) + 1;
    var ctrl = controllers[key];
    if (!ctrl) return;
    if (ctrl.element) {
      try {
        if (typeof ctrl.element.unmount === "function") ctrl.element.unmount();
        if (typeof ctrl.element.destroy === "function") ctrl.element.destroy();
      } catch {
        /* ignore cleanup errors */
      }
    }
    setFallbackState(ctrl.mountEl, ctrl.fallbackEl, false);
    delete controllers[key];
  }

  function buildReturnUrl(paymentIntentId) {
    var origin =
      typeof window !== "undefined" && window.location && window.location.origin
        ? window.location.origin
        : "";
    return origin + "/thank-you.html?payment_intent=" + encodeURIComponent(paymentIntentId || "");
  }

  function defaultShippingRatesFor(hasPhysical, subtotalCents, freeThresholdCents) {
    if (!hasPhysical) return [];
    var free = freeThresholdCents > 0 && subtotalCents >= freeThresholdCents;
    return [
      {
        id: free ? "free-shipping" : "standard-shipping",
        displayName: free ? "Free shipping" : "Standard shipping",
        amount: free ? 0 : 1000
      }
    ];
  }

  function formatWorkerError(ctx, res, data) {
    if (data && data.promo && data.promo.applied === false && data.promo.reason) {
      if (ctx && typeof ctx.promoCopy === "function") {
        return ctx.promoCopy(data.promo.reason, data.promo);
      }
    }
    var raw = data && typeof data.error === "string" ? data.error.trim() : "";
    if (data && data.errorCode && ctx && typeof ctx.serverErrorCopy === "function") {
      return ctx.serverErrorCopy(data.errorCode, data.errorParams, raw);
    }
    return raw;
  }

  function tr(opts, key, fallback) {
    var fn = opts && typeof opts.tr === "function" ? opts.tr : null;
    if (fn) return fn(key, null, fallback);
    var t = root && typeof root.YL_T === "function" ? root.YL_T : null;
    var r = t ? t(key) : "";
    return r && r !== key ? r : fallback;
  }

  function quoteErrorMessage(current, res, data) {
    if (current && typeof current.formatError === "function") {
      var formatted = current.formatError(res, data);
      if (formatted) return formatted;
    }
    if (data && typeof data.error === "string" && data.error.trim()) {
      return data.error.trim();
    }
    return tr(
      current,
      "cart.err_express_shipping_failed",
      "Unable to update shipping. Please check your address and try again."
    );
  }

  /**
   * Mounts or updates Stripe Express Checkout Element in deferred-intent payment
   * mode for a given surface ("cart" or "pdp").
   *
   * @param {!Object} opts
   * @return {!Promise<{mounted: boolean, available?: boolean}>}
   */
  function resolvePayload(current, forConfirm) {
    return Promise.resolve(
      typeof current.getPayload === "function" ? current.getPayload(forConfirm) : null
    );
  }

  function refreshPickupQuote(c) {
    if (!c || !c.opts || !c.opts.isPickup) return;
    var qSeq = (c.pickupQuoteSeq = (c.pickupQuoteSeq || 0) + 1);
    resolvePayload(c.opts, false)
      .then(function (payload) {
        if (
          c.pickupQuoteSeq !== qSeq ||
          controllers[c.surface] !== c ||
          !payload ||
          payload.__promoGate ||
          !Array.isArray(payload.items) ||
          !payload.items.length ||
          !payload.pickupMarket
        ) {
          return null;
        }
        return postExpress(Object.assign({}, payload, { action: "quote" }));
      })
      .then(function (out) {
        if (c.pickupQuoteSeq !== qSeq || controllers[c.surface] !== c || !out) return;
        var res = out.res;
        var data = out.data;
        if (!res || !res.ok || !data || !data.ok) return;
        if (typeof data.amountCents === "number" && data.amountCents >= STRIPE_MIN_CHARGE_CENTS) {
          c.pickupQuote = {
            amountCents: data.amountCents,
            lineItems: Array.isArray(data.lineItems) ? data.lineItems : null
          };
          if (
            c.amountCents !== data.amountCents &&
            c.elements &&
            typeof c.elements.update === "function"
          ) {
            c.amountCents = data.amountCents;
            try {
              c.elements.update({ amount: data.amountCents });
            } catch {
              /* ignore transient update error */
            }
          }
        }
      })
      .catch(function () {});
  }

  function mount(opts) {
    opts = opts || {};
    var surface = opts.surface || "cart";
    var pk = typeof opts.pk === "string" ? opts.pk.trim() : "";
    var mountEl = opts.mountEl || null;
    var fallbackEl = opts.fallbackEl || null;
    var amountCents = Math.round(Number(opts.amountCents) || 0);

    if (!pk || !mountEl || amountCents < STRIPE_MIN_CHARGE_CENTS) {
      unmount(surface);
      setFallbackState(mountEl, fallbackEl, false);
      return Promise.resolve({ mounted: false });
    }

    var existing = controllers[surface];
    if (existing && existing.mountEl === mountEl && existing.pk === pk && existing.elements) {
      existing.opts = opts;
      if (opts.isPickup) {
        existing.lastShippingAddress = null;
      } else {
        existing.pickupQuote = null;
        existing.pickupQuoteSeq = (existing.pickupQuoteSeq || 0) + 1;
      }
      if (typeof existing.elements.update === "function" && existing.amountCents !== amountCents) {
        existing.amountCents = amountCents;
        try {
          existing.elements.update({ amount: amountCents });
        } catch {
          /* ignore transient update error */
        }
      }
      if (opts.isPickup) refreshPickupQuote(existing);
      if (existing.ready) {
        setFallbackState(mountEl, fallbackEl, existing.available);
      } else {
        setLoadingState(mountEl, fallbackEl);
      }
      return Promise.resolve({ mounted: true, available: existing.available });
    }

    unmount(surface);
    var seq = (mountSeq[surface] = (mountSeq[surface] || 0) + 1);
    setLoadingState(mountEl, fallbackEl);

    return utils
      .loadStripeJs()
      .then(function (StripeCtor) {
        if (mountSeq[surface] !== seq) return { mounted: false };
        var stripe = StripeCtor(pk);
        if (!stripe || typeof stripe.elements !== "function") {
          throw new Error("Stripe Elements unavailable");
        }
        var appearance = buildAppearance();
        lastTheme = appearance.theme;
        var elements = stripe.elements({
          mode: "payment",
          amount: amountCents,
          currency: "usd",
          appearance: appearance
        });
        var element = elements.create("expressCheckout", {
          buttonType: { applePay: "buy", googlePay: "buy" },
          buttonHeight: 44,
          layout: { maxColumns: 2, maxRows: 1, overflow: "auto" }
        });

        var ctrl = {
          surface: surface,
          pk: pk,
          mountEl: mountEl,
          fallbackEl: fallbackEl,
          stripe: stripe,
          elements: elements,
          element: element,
          amountCents: amountCents,
          available: false,
          ready: false,
          lastShippingAddress: null,
          pickupQuote: null,
          pickupQuoteSeq: 0,
          opts: opts
        };
        controllers[surface] = ctrl;
        watchTheme();
        if (opts.isPickup) refreshPickupQuote(ctrl);

        element.on("ready", function (ev) {
          var available = hasAnyWallet(ev && ev.availablePaymentMethods);
          ctrl.ready = true;
          ctrl.available = available;
          setFallbackState(ctrl.mountEl, ctrl.opts.fallbackEl, available);
          if (typeof ctrl.opts.onReady === "function") {
            ctrl.opts.onReady(available, (ev && ev.availablePaymentMethods) || null);
          }
        });

        element.on("loaderror", function () {
          ctrl.ready = true;
          ctrl.available = false;
          setFallbackState(ctrl.mountEl, ctrl.opts.fallbackEl, false);
          if (typeof ctrl.opts.onReady === "function") {
            ctrl.opts.onReady(false, null);
          }
        });

        element.on("click", function (ev) {
          var current = ctrl.opts;
          var hasPhysical = Boolean(
            typeof current.hasPhysicalItems === "function"
              ? current.hasPhysicalItems()
              : current.hasPhysicalItems !== false
          );
          var isPickup = Boolean(
            typeof current.isPickup === "function" ? current.isPickup() : current.isPickup
          );
          var needsShipping = hasPhysical && !isPickup;
          var subCents = Math.round(Number(current.subtotalCents || ctrl.amountCents) || 0);
          var thresholdCents = Math.round(Number(current.freeShippingThresholdCents || 4000) || 0);
          var resolveOpts = {
            emailRequired: true,
            billingAddressRequired: !needsShipping,
            shippingAddressRequired: needsShipping
          };
          if (needsShipping) {
            resolveOpts.allowedShippingCountries = ["US"];
            resolveOpts.shippingRates = defaultShippingRatesFor(true, subCents, thresholdCents);
          } else if (
            isPickup &&
            ctrl.pickupQuote &&
            Array.isArray(ctrl.pickupQuote.lineItems) &&
            ctrl.pickupQuote.lineItems.length
          ) {
            resolveOpts.lineItems = ctrl.pickupQuote.lineItems;
          }
          if (ev && typeof ev.resolve === "function") {
            ev.resolve(resolveOpts);
          }
        });

        element.on("shippingaddresschange", function (ev) {
          var current = ctrl.opts;
          ctrl.lastShippingAddress = (ev && ev.address) || null;
          resolvePayload(current)
            .then(function (payload) {
              if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
                if (ev && typeof ev.reject === "function") ev.reject();
                return null;
              }
              var quoteBody = Object.assign({}, payload, {
                action: "quote",
                shippingAddress: ctrl.lastShippingAddress
              });
              return postExpress(quoteBody);
            })
            .then(function (out) {
              if (!out) return;
              var res = out.res;
              var data = out.data;
              if (!res || !res.ok || !data || !data.ok) {
                if (typeof current.onError === "function") {
                  current.onError(quoteErrorMessage(current, res, data));
                }
                if (ev && typeof ev.reject === "function") ev.reject();
                return;
              }
              if (
                typeof data.amountCents === "number" &&
                data.amountCents >= STRIPE_MIN_CHARGE_CENTS &&
                typeof ctrl.elements.update === "function"
              ) {
                ctrl.amountCents = data.amountCents;
                ctrl.elements.update({ amount: data.amountCents });
              }
              if (ev && typeof ev.resolve === "function") {
                ev.resolve({
                  shippingRates: Array.isArray(data.shippingRates) ? data.shippingRates : [],
                  lineItems: Array.isArray(data.lineItems) ? data.lineItems : undefined
                });
              }
            })
            .catch(function () {
              if (typeof current.onError === "function") {
                current.onError(quoteErrorMessage(current, null, null));
              }
              if (ev && typeof ev.reject === "function") ev.reject();
            });
        });

        element.on("shippingratechange", function (ev) {
          var current = ctrl.opts;
          resolvePayload(current)
            .then(function (payload) {
              if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
                if (ev && typeof ev.reject === "function") ev.reject();
                return null;
              }
              var quoteBody = Object.assign({}, payload, {
                action: "quote",
                shippingAddress: ctrl.lastShippingAddress,
                shippingRate: (ev && ev.shippingRate) || null
              });
              return postExpress(quoteBody);
            })
            .then(function (out) {
              if (!out) return;
              var res = out.res;
              var data = out.data;
              if (!res || !res.ok || !data || !data.ok) {
                if (typeof current.onError === "function") {
                  current.onError(quoteErrorMessage(current, res, data));
                }
                if (ev && typeof ev.reject === "function") ev.reject();
                return;
              }
              if (
                typeof data.amountCents === "number" &&
                data.amountCents >= STRIPE_MIN_CHARGE_CENTS &&
                typeof ctrl.elements.update === "function"
              ) {
                ctrl.amountCents = data.amountCents;
                ctrl.elements.update({ amount: data.amountCents });
              }
              if (ev && typeof ev.resolve === "function") {
                ev.resolve({
                  lineItems: Array.isArray(data.lineItems) ? data.lineItems : undefined
                });
              }
            })
            .catch(function () {
              if (typeof current.onError === "function") {
                current.onError(quoteErrorMessage(current, null, null));
              }
              if (ev && typeof ev.reject === "function") ev.reject();
            });
        });

        element.on("confirm", function (ev) {
          var current = ctrl.opts;
          var paymentFailedSent = false;
          var rejectPaymentSheet = function () {
            if (paymentFailedSent) return;
            paymentFailedSent = true;
            if (ev && typeof ev.paymentFailed === "function") {
              ev.paymentFailed({ reason: "fail" });
            }
          };
          var fail = function (msg) {
            rejectPaymentSheet();
            if (typeof current.onError === "function") {
              current.onError(msg || "Express checkout failed. Please try again.");
            }
          };

          var lastCreateBody = null;
          resolvePayload(current, true)
            .then(function (payload) {
              if (payload && payload.__promoGate) {
                rejectPaymentSheet();
                if (typeof current.onPromoConfirmation === "function") {
                  current.onPromoConfirmation(payload, function (amt) {
                    if (
                      typeof amt === "number" &&
                      amt >= STRIPE_MIN_CHARGE_CENTS &&
                      ctrl.elements &&
                      typeof ctrl.elements.update === "function"
                    ) {
                      ctrl.amountCents = amt;
                      try {
                        ctrl.elements.update({ amount: amt });
                      } catch {
                        /* ignore transient update error */
                      }
                    }
                  });
                }
                return null;
              }
              if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
                fail("Your cart is empty.");
                return null;
              }
              if (typeof current.onConfirmStart === "function") {
                current.onConfirmStart(payload);
              }
              var submitPromise =
                typeof ctrl.elements.submit === "function"
                  ? ctrl.elements.submit()
                  : Promise.resolve({});
              return submitPromise.then(function (submitRes) {
                if (submitRes && submitRes.error) {
                  fail(submitRes.error.message);
                  return null;
                }
                var isPickup = Boolean(
                  typeof current.isPickup === "function" ? current.isPickup() : current.isPickup
                );
                var shippingAddress = isPickup
                  ? null
                  : (ev && ev.shippingAddress && ev.shippingAddress.address) ||
                    ctrl.lastShippingAddress ||
                    null;
                var billingDetails = (ev && ev.billingDetails) || {};
                var createBody = Object.assign({}, payload, {
                  action: "create",
                  checkoutSource: ctrl.surface === "pdp" ? "buy_now" : "cart",
                  shippingAddress: shippingAddress,
                  shippingName:
                    (ev && ev.shippingAddress && ev.shippingAddress.name) ||
                    billingDetails.name ||
                    "",
                  billingAddress: billingDetails.address || null,
                  email: billingDetails.email || ""
                });
                var earlierEntries = utils.readCheckoutSessions(
                  24 * 60 * 60 * 1000,
                  undefined,
                  root && root.localStorage
                );
                var earlier = earlierEntries.map(function (e) {
                  return e.id;
                });
                if (
                  (!Array.isArray(createBody.priorSessions) || !createBody.priorSessions.length) &&
                  earlier.length
                ) {
                  createBody.priorSessions = earlier;
                  var earlierTokens =
                    typeof utils.readCheckoutSessionTokens === "function"
                      ? utils.readCheckoutSessionTokens(
                          24 * 60 * 60 * 1000,
                          undefined,
                          root && root.localStorage
                        )
                      : null;
                  if (earlierTokens) createBody.priorSessionTokens = earlierTokens;
                }
                lastCreateBody = createBody;
                return postExpress(createBody);
              });
            })
            .then(function (out) {
              if (!out) return null;
              var res = out.res;
              var data = out.data;
              var genericFailMsg = tr(
                current,
                "cart.err_express_checkout_failed",
                "Express checkout failed. Please try again."
              );
              var clientSecret = data && (data.clientSecret || data.client_secret);
              if (!res || !res.ok || !clientSecret) {
                rejectPaymentSheet();
                if (typeof current.onRefusal === "function") {
                  return Promise.resolve(current.onRefusal(res, data, lastCreateBody)).then(
                    function (msg) {
                      fail(
                        (typeof msg === "string" && msg) ||
                          (data && typeof data.error === "string" && data.error) ||
                          genericFailMsg
                      );
                      return null;
                    }
                  );
                }
                var formatted =
                  typeof current.formatError === "function" ? current.formatError(res, data) : "";
                fail(
                  formatted ||
                    (data && typeof data.error === "string" && data.error) ||
                    genericFailMsg
                );
                return null;
              }
              if (data.paymentIntentId) {
                utils.rememberCheckoutSession(
                  data.paymentIntentId,
                  root && root.localStorage,
                  undefined,
                  data.reclaimToken
                );
              }
              var amountChanged =
                typeof data.amountCents === "number" && data.amountCents !== ctrl.amountCents;
              var taxFallbackMsg = tr(
                current,
                "cart.err_express_tax_updated",
                "Sales tax updated your order total. Please complete your order using standard Checkout."
              );
              if (amountChanged) {
                ctrl.amountCents = data.amountCents;
                if (
                  data.amountCents >= STRIPE_MIN_CHARGE_CENTS &&
                  typeof ctrl.elements.update === "function"
                ) {
                  try {
                    ctrl.elements.update({ amount: data.amountCents });
                  } catch {
                    fail(taxFallbackMsg);
                    return null;
                  }
                }
              }
              var returnUrl = buildReturnUrl(data.paymentIntentId || "");
              return ctrl.stripe
                .confirmPayment({
                  elements: ctrl.elements,
                  clientSecret: clientSecret,
                  confirmParams: { return_url: returnUrl },
                  redirect: "if_required"
                })
                .then(function (confirmRes) {
                  if (confirmRes && confirmRes.error) {
                    fail(
                      amountChanged
                        ? taxFallbackMsg
                        : confirmRes.error.message ||
                            tr(
                              current,
                              "cart.err_express_payment_unconfirmed",
                              "Payment could not be confirmed."
                            )
                    );
                    return;
                  }
                  if (typeof window !== "undefined" && window.location) {
                    window.location = returnUrl;
                  }
                });
            })
            .catch(function (err) {
              fail(
                err && err.message
                  ? err.message
                  : tr(
                      current,
                      "cart.err_express_checkout_failed",
                      "Express checkout failed. Please try again."
                    )
              );
            });
        });

        setLoadingState(mountEl, fallbackEl);
        element.mount(mountEl);
        return { mounted: true, available: ctrl.available };
      })
      .catch(function () {
        unmount(surface);
        setFallbackState(mountEl, fallbackEl, false);
        return { mounted: false };
      });
  }

  /**
   * Synchronizes the PDP Express Checkout mount (#pdpExpressCheckout) with
   * #pdpBuyNow's variant, price, quantity, and stock state.
   */
  function syncPdp(opts) {
    if (!opts) {
      if (!lastPdpOpts) return Promise.resolve({ mounted: false });
      opts = lastPdpOpts;
    }
    var mountEl =
      opts.mountEl ||
      (typeof document !== "undefined" && document.getElementById("pdpExpressCheckout"));
    var buyBtn =
      opts.buyNowBtn || (typeof document !== "undefined" && document.getElementById("pdpBuyNow"));
    var fallbackEl =
      opts.fallbackEl ||
      (mountEl && mountEl.parentNode && typeof mountEl.parentNode.querySelector === "function"
        ? mountEl.parentNode.querySelector(".pdp-express")
        : null);

    var isUnpurchasable =
      !mountEl ||
      !buyBtn ||
      buyBtn.disabled ||
      buyBtn.hidden ||
      (typeof buyBtn.getAttribute === "function" && buyBtn.getAttribute("aria-hidden") === "true");
    if (isUnpurchasable) {
      unmount("pdp");
      setFallbackState(mountEl, fallbackEl, false);
      return Promise.resolve({ mounted: false });
    }

    var item = typeof opts.readBuyNowItem === "function" ? opts.readBuyNowItem(buyBtn) : null;
    if (!item || !item.id) {
      unmount("pdp");
      setFallbackState(mountEl, fallbackEl, false);
      return Promise.resolve({ mounted: false });
    }

    var basePrice = parseFloat(
      (buyBtn.dataset && buyBtn.dataset.itemPrice) ||
        (buyBtn.getAttribute && buyBtn.getAttribute("data-item-price")) ||
        "0"
    );
    var optionsStr =
      (buyBtn.dataset && buyBtn.dataset.itemCustom1Options) ||
      (buyBtn.getAttribute && buyBtn.getAttribute("data-item-custom1-options")) ||
      "";
    var variantLabel =
      item.variantLabel ||
      (buyBtn.dataset && buyBtn.dataset.itemCustom1Value) ||
      (buyBtn.getAttribute && buyBtn.getAttribute("data-item-custom1-value")) ||
      "";
    var delta = deltaForLabel(optionsStr, variantLabel);
    var effectiveUnitPrice = Math.max(0, (isFinite(basePrice) ? basePrice : 0) + delta);
    var qty = Math.max(1, Number(item.qty) || 1);
    var subtotalCents =
      typeof opts.computeSubtotalCents === "function"
        ? Math.round(Number(opts.computeSubtotalCents(item)) || 0)
        : Math.round(effectiveUnitPrice * 100) * qty;
    var isDigital =
      item.id === "yallternative-gift-card" ||
      String(item.id).indexOf("workshop-") === 0 ||
      String(item.id).indexOf("ticket-") === 0;
    var isPickup =
      typeof opts.isPickup === "function" ? Boolean(opts.isPickup()) : Boolean(opts.isPickup);
    var thresholdCents = Math.round(Number(opts.freeShippingThresholdCents || 4000) || 0);
    var shippingCents =
      subtotalCents > 0 &&
      !isDigital &&
      !isPickup &&
      !(thresholdCents > 0 && subtotalCents >= thresholdCents)
        ? 1000
        : 0;
    var fullPriceCents =
      typeof opts.computeNetAmountCents === "function"
        ? Math.round(
            Number(opts.computeNetAmountCents(item, subtotalCents, shippingCents, true)) || 0
          )
        : subtotalCents + shippingCents;
    var promoKey = typeof opts.getPromoKey === "function" ? opts.getPromoKey() : "";
    var curKey =
      String(item.id) + "|" + String(variantLabel || "") + "|" + qty + "|" + String(promoKey || "");
    if (lastPdpKey !== null && lastPdpKey !== curKey) {
      pdpConfirmedKey = null;
      if (
        root &&
        root.YL_PROMO_BANNER &&
        typeof root.YL_PROMO_BANNER.clearPdpConfirm === "function"
      ) {
        root.YL_PROMO_BANNER.clearPdpConfirm(false);
      }
      if (typeof opts.onClearNotice === "function") opts.onClearNotice();
    }
    lastPdpKey = curKey;

    var amountCents =
      pdpConfirmedKey && pdpConfirmedKey === curKey
        ? fullPriceCents
        : typeof opts.computeNetAmountCents === "function"
          ? Math.round(Number(opts.computeNetAmountCents(item, subtotalCents, shippingCents)) || 0)
          : subtotalCents + shippingCents;
    if (amountCents < STRIPE_MIN_CHARGE_CENTS) {
      unmount("pdp");
      setFallbackState(mountEl, fallbackEl, false);
      return Promise.resolve({ mounted: false });
    }

    return mount({
      surface: "pdp",
      pk: opts.pk,
      mountEl: mountEl,
      fallbackEl: fallbackEl,
      amountCents: amountCents,
      subtotalCents: subtotalCents,
      freeShippingThresholdCents: thresholdCents,
      hasPhysicalItems: !isDigital,
      isPickup: isPickup,
      getPayload: function (forConfirm) {
        var latestBtn =
          (typeof document !== "undefined" && document.getElementById("pdpBuyNow")) || buyBtn;
        var latestItem =
          typeof opts.readBuyNowItem === "function" ? opts.readBuyNowItem(latestBtn) : item;
        var latestPromoKey = typeof opts.getPromoKey === "function" ? opts.getPromoKey() : "";
        var latestKey =
          String(latestItem.id) +
          "|" +
          String(latestItem.variantLabel || latestItem.variant || "") +
          "|" +
          Math.max(1, Number(latestItem.qty) || 1) +
          "|" +
          String(latestPromoKey || "");
        if (pdpConfirmedKey && pdpConfirmedKey !== latestKey) {
          pdpConfirmedKey = null;
        }
        var build = function (extra) {
          return typeof opts.buildBuyNowPayload === "function"
            ? opts.buildBuyNowPayload(latestItem, extra)
            : { items: [{ id: latestItem.id, qty: latestItem.qty || 1 }] };
        };
        if (pdpConfirmedKey && pdpConfirmedKey === latestKey) {
          return build({ discountCode: null });
        }
        if (typeof opts.resolvePdpPromo !== "function") return build();
        return opts.resolvePdpPromo(latestItem).then(function (promoRes) {
          if (promoRes && promoRes.requiresConfirmation) {
            if (forConfirm) {
              return {
                __promoGate: true,
                promoRes: promoRes,
                confirmKey: latestKey,
                item: latestItem,
                btn: latestBtn
              };
            }
            if (promoRes.notice && typeof opts.onNotice === "function") {
              opts.onNotice(promoRes.notice);
            }
            return build({ discountCode: null });
          }
          if (promoRes && promoRes.notice && typeof opts.onNotice === "function") {
            opts.onNotice(promoRes.notice);
          }
          return build(promoRes ? { discountCode: promoRes.discountCode } : undefined);
        });
      },
      onPromoConfirmation: function (gate, updateAmount) {
        updateAmount(fullPriceCents);
        var confirmFullPrice = function () {
          pdpConfirmedKey = gate.confirmKey;
          updateAmount(fullPriceCents);
        };
        var invalidate = function () {
          pdpConfirmedKey = null;
        };
        if (typeof opts.onPromoConfirmation === "function") {
          opts.onPromoConfirmation(gate, confirmFullPrice, invalidate);
          return;
        }
        var pb = root && root.YL_PROMO_BANNER;
        if (pb && typeof pb.showPdpConfirm === "function") {
          pb.showPdpConfirm(gate.btn, gate.promoRes, {
            ctx: opts.promoUiCtx,
            keepAfterConfirm: true,
            onConfirm: function (wrap, msgEl, confirmBtn) {
              confirmFullPrice();
              var readyMsg =
                opts.promoUiCtx && typeof opts.promoUiCtx.tr === "function"
                  ? opts.promoUiCtx.tr(
                      "cart.expressFullPriceReady",
                      null,
                      "Full price confirmed — tap Express Checkout again to complete payment."
                    )
                  : "Full price confirmed — tap Express Checkout again to complete payment.";
              if (msgEl) msgEl.textContent = readyMsg;
              var a11y =
                (root && root.YL_A11y) || (typeof window !== "undefined" && window.YL_A11y) || null;
              var movedFocus =
                a11y && typeof a11y.focusFallback === "function"
                  ? a11y.focusFallback([msgEl, wrap, gate.btn], { allowProgrammatic: true })
                  : false;
              if (!movedFocus && msgEl && typeof msgEl.focus === "function") {
                if (typeof msgEl.setAttribute === "function") {
                  msgEl.setAttribute("tabindex", "-1");
                }
                msgEl.focus();
              }
              if (confirmBtn && confirmBtn.parentNode) {
                confirmBtn.parentNode.removeChild(confirmBtn);
              }
              if (opts.promoUiCtx && typeof opts.promoUiCtx.announce === "function") {
                opts.promoUiCtx.announce(readyMsg);
              }
            },
            onAddToCart: function () {
              invalidate();
              if (opts.promoUiCtx && typeof opts.promoUiCtx.addItem === "function") {
                opts.promoUiCtx.addItem(gate.item);
              }
            },
            onInvalidate: invalidate
          });
          return;
        }
        if (typeof opts.onNotice === "function") {
          opts.onNotice(gate.promoRes.notice, confirmFullPrice);
        }
      },
      formatError: opts.formatError,
      tr: opts.tr || (opts.promoUiCtx && opts.promoUiCtx.tr),
      onRefusal: opts.onRefusal,
      onError: opts.onError,
      onConfirmStart: opts.onConfirmStart,
      onReady: opts.onReady
    });
  }

  function watchPdp(opts) {
    lastPdpOpts = opts;
    syncPdp(opts);
    if (pdpObserver) {
      try {
        pdpObserver.disconnect();
      } catch {
        /* ignore */
      }
      pdpObserver = null;
    }
    if (typeof MutationObserver !== "function" || typeof document === "undefined") return;
    var actions = document.querySelector(".pdp-actions");
    var buyBtn = document.getElementById("pdpBuyNow");
    if (!actions && !buyBtn) return;
    var resync = function () {
      syncPdp(opts);
    };
    pdpObserver = new MutationObserver(resync);
    if (actions) {
      pdpObserver.observe(actions, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-item-id",
          "data-item-price",
          "data-item-quantity",
          "data-item-custom1-options",
          "data-item-custom1-value",
          "data-item-max-quantity",
          "disabled",
          "hidden",
          "aria-hidden"
        ]
      });
    } else if (buyBtn) {
      pdpObserver.observe(buyBtn, { attributes: true });
    }
    var qtyInput = document.getElementById("pdpQty");
    if (qtyInput && typeof qtyInput.addEventListener === "function") {
      qtyInput.addEventListener("change", resync);
      qtyInput.addEventListener("input", resync);
    }
  }

  function syncCart(
    ctx,
    pk,
    open,
    state,
    physicalSubtotalFn,
    freeShipThresholdFn,
    buildBodyFn,
    onError,
    onReady,
    getCheckoutCtx
  ) {
    var cartCtx = typeof getCheckoutCtx === "function" ? getCheckoutCtx() : null;
    var cfg =
      arguments.length === 1 && ctx && typeof ctx === "object"
        ? ctx
        : {
            pk: pk,
            open: open,
            footEl: ctx && ctx.footEl,
            hasItems: Boolean(state && state.items && state.items.length > 0),
            isPickup: Boolean(
              state &&
              state.isPickup &&
              ctx &&
              ctx.hasPhysical &&
              state.pickupMarket &&
              state.pickupMarket !== "Local Market Pick-up (Selected at Market)"
            ),
            totalDue: ctx && ctx.totalDue,
            subtotalCents: Math.round(physicalSubtotalFn((state && state.items) || []) * 100),
            freeShippingThresholdCents: Math.round(freeShipThresholdFn() * 100),
            hasPhysicalItems: Boolean(ctx && ctx.hasPhysical),
            getPayload: function () {
              return buildBodyFn(true);
            },
            formatError: cartCtx
              ? function (res, data) {
                  return formatWorkerError(cartCtx, res, data);
                }
              : null,
            onRefusal:
              typeof getCheckoutCtx === "function"
                ? function (res, data, payload) {
                    var c = getCheckoutCtx(payload && payload.items);
                    if (c && typeof c.loadModule === "function") {
                      return c
                        .loadModule("buy-now", "YL_BUY_NOW")
                        .then(function (bn) {
                          return bn.handleCheckoutRefusal(res, data, c).message;
                        })
                        .catch(function () {
                          return (
                            formatWorkerError(c, res, data) ||
                            (typeof c.genericCheckoutError === "function"
                              ? c.genericCheckoutError()
                              : "")
                          );
                        });
                    }
                    return formatWorkerError(c, res, data);
                  }
                : null,
            onError: onError,
            onReady: onReady,
            tr: cartCtx && cartCtx.tr
          };
    var mountEl = cfg.footEl && cfg.footEl.querySelector(".yl-cart-express-slot");
    var badgesEl = cfg.footEl && cfg.footEl.querySelector(".yl-cart-trust-badges");
    var amountCents = Math.round((Number(cfg.totalDue) || 0) * 100);
    if (!cfg.pk || !cfg.open || !mountEl || !cfg.hasItems || amountCents < 50) {
      unmount("cart");
      setFallbackState(mountEl, badgesEl, false);
      return Promise.resolve({ mounted: false });
    }
    return mount({
      surface: "cart",
      pk: cfg.pk,
      mountEl: mountEl,
      fallbackEl: badgesEl,
      amountCents: amountCents,
      subtotalCents: cfg.subtotalCents,
      freeShippingThresholdCents: cfg.freeShippingThresholdCents,
      hasPhysicalItems: cfg.hasPhysicalItems,
      isPickup: Boolean(cfg.isPickup),
      getPayload: cfg.getPayload,
      formatError: cfg.formatError,
      tr: cfg.tr,
      onRefusal: cfg.onRefusal,
      onError: cfg.onError,
      onReady: cfg.onReady
    });
  }

  function initPdp(pkOrCfg, freeShippingThresholdCents, buyNowMod, buyNowCtx) {
    var cfg =
      arguments.length === 1 && pkOrCfg && typeof pkOrCfg === "object"
        ? pkOrCfg
        : {
            pk: pkOrCfg,
            freeShippingThresholdCents: freeShippingThresholdCents,
            isPickup: buyNowCtx && buyNowCtx.isPickup,
            computeSubtotalCents: buyNowCtx && buyNowCtx.computeSubtotalCents,
            computeNetAmountCents: buyNowCtx && buyNowCtx.computeNetAmountCents,
            formatError:
              buyNowCtx &&
              (typeof buyNowCtx.serverErrorCopy === "function" ||
                typeof buyNowCtx.promoCopy === "function")
                ? function (res, data) {
                    return formatWorkerError(buyNowCtx, res, data);
                  }
                : buyNowCtx && buyNowCtx.formatError,
            onRefusal:
              buyNowMod && typeof buyNowMod.handleCheckoutRefusal === "function" && buyNowCtx
                ? function (res, data, payload) {
                    var c = Object.assign({}, buyNowCtx, {
                      checkoutItems: payload && payload.items,
                      isBuyNow: true
                    });
                    return buyNowMod.handleCheckoutRefusal(res, data, c).message;
                  }
                : null,
            readBuyNowItem: function (btn) {
              return buyNowMod.readItem(btn, buyNowCtx.startQtyFromAttr);
            },
            buildBuyNowPayload: function (item, extra) {
              return (
                buyNowMod &&
                buyNowCtx.buildBuyNowPayload(item, Object.assign({ uiMode: "" }, extra || {}))
              );
            },
            resolvePdpPromo: buyNowCtx && buyNowCtx.resolvePdpPromo,
            getPromoKey: buyNowCtx && buyNowCtx.getPromoKey,
            promoUiCtx: buyNowCtx,
            onError: function (btn, msg) {
              buyNowMod.showError(btn, msg, buyNowCtx);
            },
            onNotice: function (btn, msg) {
              buyNowMod.showError(btn, msg, buyNowCtx, true);
            }
          };
    if (
      !cfg.pk ||
      typeof document === "undefined" ||
      typeof document.getElementById !== "function"
    ) {
      return;
    }
    var mountEl = document.getElementById("pdpExpressCheckout");
    var buyBtn = document.getElementById("pdpBuyNow");
    if (!mountEl || !buyBtn) return;
    watchPdp({
      pk: cfg.pk,
      mountEl: mountEl,
      buyNowBtn: buyBtn,
      freeShippingThresholdCents: cfg.freeShippingThresholdCents,
      isPickup: cfg.isPickup,
      computeSubtotalCents: cfg.computeSubtotalCents,
      computeNetAmountCents: cfg.computeNetAmountCents,
      formatError: cfg.formatError,
      tr: cfg.tr || (cfg.promoUiCtx && cfg.promoUiCtx.tr),
      onRefusal: cfg.onRefusal,
      readBuyNowItem: cfg.readBuyNowItem,
      buildBuyNowPayload: cfg.buildBuyNowPayload,
      resolvePdpPromo: cfg.resolvePdpPromo,
      getPromoKey: cfg.getPromoKey,
      promoUiCtx: cfg.promoUiCtx,
      onNotice: function (msg) {
        if (typeof cfg.onNotice === "function") {
          cfg.onNotice(document.getElementById("pdpBuyNow") || buyBtn, msg);
        }
      },
      onError: function (msg) {
        if (typeof cfg.onError === "function") {
          cfg.onError(document.getElementById("pdpBuyNow") || buyBtn, msg);
        }
      }
    });
  }

  var api = {
    mount: mount,
    unmount: unmount,
    syncCart: syncCart,
    initPdp: initPdp,
    syncPdp: syncPdp,
    watchPdp: watchPdp,
    loadStripeJs: utils.loadStripeJs
  };

  root.YL_EXPRESS_CHECKOUT = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);

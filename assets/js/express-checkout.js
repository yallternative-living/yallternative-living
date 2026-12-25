/* global module */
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

  var EXPRESS_URL = "/api/express-checkout";
  var STRIPE_MIN_CHARGE_CENTS = 50;
  var CHECKOUT_SESSIONS_KEY = "yl-checkout-sessions";
  var CHECKOUT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
  var PRIOR_ID_RE = /^(cs|pi)_[A-Za-z0-9_]{6,255}$/;
  var stripeJsPromise = null;
  var controllers = {};
  var mountSeq = {};
  var pdpObserver = null;
  var themeObserver = null;
  var themeObservedEl = null;
  var lastTheme = null;

  function readPriorSessions() {
    var now = Date.now();
    try {
      if (typeof root.localStorage === "undefined" || !root.localStorage) return [];
      var list = JSON.parse(root.localStorage.getItem(CHECKOUT_SESSIONS_KEY) || "[]");
      if (!Array.isArray(list)) return [];
      return list
        .filter(function (e) {
          return (
            e &&
            typeof e.id === "string" &&
            PRIOR_ID_RE.test(e.id) &&
            typeof e.at === "number" &&
            now - e.at < CHECKOUT_SESSION_TTL_MS
          );
        })
        .slice(-3);
    } catch {
      return [];
    }
  }

  function rememberPaymentIntent(id) {
    if (typeof id !== "string" || !PRIOR_ID_RE.test(id)) return;
    try {
      if (typeof root.localStorage === "undefined" || !root.localStorage) return;
      var list = readPriorSessions().filter(function (e) {
        return e.id !== id;
      });
      list.push({ id: id, at: Date.now() });
      root.localStorage.setItem(CHECKOUT_SESSIONS_KEY, JSON.stringify(list.slice(-3)));
    } catch {
      /* ignore private-mode storage failures */
    }
  }

  function loadStripeJs() {
    if (root && typeof root.Stripe === "function") {
      return Promise.resolve(root.Stripe);
    }
    if (typeof window !== "undefined" && typeof window.Stripe === "function") {
      return Promise.resolve(window.Stripe);
    }
    if (stripeJsPromise) return stripeJsPromise;
    stripeJsPromise = new Promise(function (resolve, reject) {
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        stripeJsPromise = null;
        reject(new Error("Stripe.js requires a browser document"));
        return;
      }
      var existing =
        typeof document.querySelector === "function"
          ? document.querySelector('script[src="https://js.stripe.com/v3/"]')
          : null;
      var onLoaded = function () {
        var ctor = (root && root.Stripe) || (typeof window !== "undefined" && window.Stripe);
        if (typeof ctor === "function") {
          resolve(ctor);
        } else {
          stripeJsPromise = null;
          reject(new Error("Stripe.js loaded without Stripe global"));
        }
      };
      var onFailed = function () {
        stripeJsPromise = null;
        reject(new Error("Failed to load Stripe.js"));
      };
      if (existing) {
        existing.addEventListener("load", onLoaded, { once: true });
        existing.addEventListener("error", onFailed, { once: true });
        return;
      }
      var script = document.createElement("script");
      script.src = "https://js.stripe.com/v3/";
      script.async = true;
      script.addEventListener("load", onLoaded, { once: true });
      script.addEventListener("error", onFailed, { once: true });
      (document.head || document.body || document.documentElement).appendChild(script);
    });
    return stripeJsPromise;
  }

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
      if (typeof mountEl.setAttribute === "function") {
        mountEl.setAttribute("data-express-loading", "true");
      }
    }
    if (fallbackEl) fallbackEl.hidden = false;
  }

  function setFallbackState(mountEl, fallbackEl, showExpress) {
    if (mountEl) {
      if (typeof mountEl.removeAttribute === "function") {
        mountEl.removeAttribute("data-express-loading");
      }
      mountEl.hidden = !showExpress;
    }
    if (fallbackEl) fallbackEl.hidden = Boolean(showExpress);
  }

  function unmount(surface) {
    var key = surface || "cart";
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

  function deltaForLabel(optionsStr, label) {
    if (!optionsStr || !label) return 0;
    var parts = String(optionsStr).split("|");
    for (var i = 0; i < parts.length; i++) {
      var m = parts[i].match(/^(.*)\[([+-])([0-9.]+)\]$/);
      if (m && m[1] === label) {
        var val = parseFloat(m[3]) || 0;
        return m[2] === "-" ? -val : val;
      }
    }
    return 0;
  }

  /**
   * Mounts or updates Stripe Express Checkout Element in deferred-intent payment
   * mode for a given surface ("cart" or "pdp").
   *
   * @param {!Object} opts
   * @return {!Promise<{mounted: boolean, available?: boolean}>}
   */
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
      if (typeof existing.elements.update === "function" && existing.amountCents !== amountCents) {
        existing.amountCents = amountCents;
        try {
          existing.elements.update({ amount: amountCents });
        } catch {
          /* ignore transient update error */
        }
      }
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

    return loadStripeJs()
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
          opts: opts
        };
        controllers[surface] = ctrl;
        watchTheme();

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
          var subCents = Math.round(Number(current.subtotalCents || ctrl.amountCents) || 0);
          var thresholdCents = Math.round(Number(current.freeShippingThresholdCents || 4000) || 0);
          var resolveOpts = {
            emailRequired: true,
            shippingAddressRequired: hasPhysical
          };
          if (hasPhysical) {
            resolveOpts.allowedShippingCountries = ["US"];
            resolveOpts.shippingRates = defaultShippingRatesFor(true, subCents, thresholdCents);
          }
          if (ev && typeof ev.resolve === "function") {
            ev.resolve(resolveOpts);
          }
        });

        element.on("shippingaddresschange", function (ev) {
          var current = ctrl.opts;
          var payload = typeof current.getPayload === "function" ? current.getPayload() : null;
          if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
            if (ev && typeof ev.reject === "function") ev.reject();
            return;
          }
          ctrl.lastShippingAddress = (ev && ev.address) || null;
          var quoteBody = Object.assign({}, payload, {
            action: "quote",
            shippingAddress: ctrl.lastShippingAddress
          });
          postExpress(quoteBody)
            .then(function (out) {
              var res = out.res;
              var data = out.data;
              if (!res || !res.ok || !data || !data.ok) {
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
              if (ev && typeof ev.reject === "function") ev.reject();
            });
        });

        element.on("shippingratechange", function (ev) {
          var current = ctrl.opts;
          var payload = typeof current.getPayload === "function" ? current.getPayload() : null;
          if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
            if (ev && typeof ev.reject === "function") ev.reject();
            return;
          }
          var quoteBody = Object.assign({}, payload, {
            action: "quote",
            shippingAddress: ctrl.lastShippingAddress,
            shippingRate: (ev && ev.shippingRate) || null
          });
          postExpress(quoteBody)
            .then(function (out) {
              var res = out.res;
              var data = out.data;
              if (!res || !res.ok || !data || !data.ok) {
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
              if (ev && typeof ev.reject === "function") ev.reject();
            });
        });

        element.on("confirm", function (ev) {
          var current = ctrl.opts;
          var fail = function (msg) {
            if (ev && typeof ev.paymentFailed === "function") {
              ev.paymentFailed({ reason: "fail" });
            }
            if (typeof current.onError === "function") {
              current.onError(msg || "Express checkout failed. Please try again.");
            }
          };

          var payload = typeof current.getPayload === "function" ? current.getPayload() : null;
          if (!payload || !Array.isArray(payload.items) || !payload.items.length) {
            fail("Your cart is empty.");
            return;
          }
          if (typeof current.onConfirmStart === "function") {
            current.onConfirmStart(payload);
          }

          var submitPromise =
            typeof ctrl.elements.submit === "function"
              ? ctrl.elements.submit()
              : Promise.resolve({});

          submitPromise
            .then(function (submitRes) {
              if (submitRes && submitRes.error) {
                fail(submitRes.error.message);
                return null;
              }
              var shippingAddress =
                (ev && ev.shippingAddress && ev.shippingAddress.address) ||
                ctrl.lastShippingAddress ||
                null;
              var billingDetails = (ev && ev.billingDetails) || {};
              var createBody = Object.assign({}, payload, {
                action: "create",
                shippingAddress: shippingAddress,
                shippingName:
                  (ev && ev.shippingAddress && ev.shippingAddress.name) ||
                  billingDetails.name ||
                  "",
                billingAddress: billingDetails.address || null,
                email: billingDetails.email || ""
              });
              if (
                (!Array.isArray(createBody.priorSessions) || !createBody.priorSessions.length) &&
                (createBody.giftCardCode ||
                  (Array.isArray(createBody.giftCardCodes) && createBody.giftCardCodes.length))
              ) {
                var earlier = readPriorSessions().map(function (e) {
                  return e.id;
                });
                if (earlier.length) createBody.priorSessions = earlier;
              }
              return postExpress(createBody);
            })
            .then(function (out) {
              if (!out) return null;
              var res = out.res;
              var data = out.data;
              var clientSecret = data && (data.clientSecret || data.client_secret);
              if (!res || !res.ok || !clientSecret) {
                fail(
                  (data && typeof data.error === "string" && data.error) ||
                    "Express checkout failed. Please try again."
                );
                return null;
              }
              if (data.paymentIntentId) rememberPaymentIntent(data.paymentIntentId);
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
                    if (typeof current.onError === "function") {
                      current.onError(
                        confirmRes.error.message || "Payment could not be confirmed."
                      );
                    }
                    return;
                  }
                  if (typeof window !== "undefined" && window.location) {
                    window.location = returnUrl;
                  }
                });
            })
            .catch(function (err) {
              fail(err && err.message ? err.message : "Express checkout failed. Please try again.");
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
    opts = opts || {};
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
    var subtotalCents = Math.round(effectiveUnitPrice * 100) * qty;
    var isDigital =
      item.id === "yallternative-gift-card" || String(item.id).indexOf("workshop-") === 0;
    var thresholdCents = Math.round(Number(opts.freeShippingThresholdCents || 4000) || 0);
    var shippingCents =
      subtotalCents > 0 && !isDigital && !(thresholdCents > 0 && subtotalCents >= thresholdCents)
        ? 1000
        : 0;
    var amountCents = subtotalCents + shippingCents;

    return mount({
      surface: "pdp",
      pk: opts.pk,
      mountEl: mountEl,
      fallbackEl: fallbackEl,
      amountCents: amountCents,
      subtotalCents: subtotalCents,
      freeShippingThresholdCents: thresholdCents,
      hasPhysicalItems: !isDigital,
      getPayload: function () {
        var latestBtn =
          (typeof document !== "undefined" && document.getElementById("pdpBuyNow")) || buyBtn;
        var latestItem =
          typeof opts.readBuyNowItem === "function" ? opts.readBuyNowItem(latestBtn) : item;
        return typeof opts.buildBuyNowPayload === "function"
          ? opts.buildBuyNowPayload(latestItem)
          : { items: [{ id: latestItem.id, qty: latestItem.qty || 1 }] };
      },
      onError: opts.onError,
      onConfirmStart: opts.onConfirmStart,
      onReady: opts.onReady
    });
  }

  function watchPdp(opts) {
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
    onReady
  ) {
    var cfg =
      arguments.length === 1 && ctx && typeof ctx === "object"
        ? ctx
        : {
            pk: pk,
            open: open,
            footEl: ctx && ctx.footEl,
            hasItems: Boolean(state && state.items && state.items.length > 0),
            isPickup: Boolean(state && state.isPickup && ctx && ctx.hasPhysical),
            totalDue: ctx && ctx.totalDue,
            subtotalCents: Math.round(physicalSubtotalFn((state && state.items) || []) * 100),
            freeShippingThresholdCents: Math.round(freeShipThresholdFn() * 100),
            hasPhysicalItems: Boolean(ctx && ctx.hasPhysical),
            getPayload: function () {
              return buildBodyFn(false);
            },
            onError: onError,
            onReady: onReady
          };
    var mountEl = cfg.footEl && cfg.footEl.querySelector(".yl-cart-express-slot");
    var badgesEl = cfg.footEl && cfg.footEl.querySelector(".yl-cart-trust-badges");
    var amountCents = Math.round((Number(cfg.totalDue) || 0) * 100);
    if (!cfg.pk || !cfg.open || !mountEl || !cfg.hasItems || cfg.isPickup || amountCents < 50) {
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
      getPayload: cfg.getPayload,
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
            readBuyNowItem: function (btn) {
              return buyNowMod.readItem(btn, buyNowCtx.startQtyFromAttr);
            },
            buildBuyNowPayload: function (item) {
              return buyNowMod && buyNowCtx.buildBuyNowPayload(item, { uiMode: "" });
            },
            onError: function (btn, msg) {
              buyNowMod.showError(btn, msg, buyNowCtx);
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
      readBuyNowItem: cfg.readBuyNowItem,
      buildBuyNowPayload: cfg.buildBuyNowPayload,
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
    loadStripeJs: loadStripeJs
  };

  root.YL_EXPRESS_CHECKOUT = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);

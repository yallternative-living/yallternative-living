/**
 * @fileoverview Shared Worker checkout test harness for stress and adversarial suites.
 *
 * Centralizes Worker environment construction (including in-memory GiftCardLedger
 * Durable Object seeding via scripts/lib/d1-emulator.js) and global.fetch mocking
 * for catalog, events, and Stripe API endpoints.
 */

const checkoutModule = require("../../workers/checkout.js");
const checkoutWorker = checkoutModule.default || checkoutModule;
const { makeNamespace } = require("./d1-emulator.js");

const DEFAULT_SITE_ORIGIN = "https://yallternativeliving.com";

const DEFAULT_EVENTS = {
  upcoming: [
    {
      id: "landrum-market",
      name: "Landrum Farmers Market",
      address: "221 W Rutherford St, Landrum, SC 29356",
      zip: "29356"
    }
  ],
  past: []
};

/**
 * Builds a Worker env with Stripe config and an in-memory GiftCardLedger
 * Durable Object namespace, optionally seeding initial card balances.
 */
async function createCheckoutEnv(options = {}) {
  const {
    cards = {},
    stripeSecretKey = "sk_test_checkout_harness_dummy_key",
    siteOrigin = DEFAULT_SITE_ORIGIN,
    stripeTaxEnabled = "false",
    envOverrides = {}
  } = options;

  const { GiftCardLedger, giftCardLedger } =
    await import("../../workers/state/gift-card-ledger.js");
  const env = {
    STRIPE_SECRET_KEY: stripeSecretKey,
    SITE_ORIGIN: siteOrigin,
    STRIPE_TAX_ENABLED: stripeTaxEnabled,
    GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
    ...envOverrides
  };
  for (const [code, cents] of Object.entries(cards || {})) {
    await giftCardLedger(env, code).issue({ initialCents: cents, source: "test" });
  }
  return env;
}

/**
 * Creates a configured POST /api/checkout executor for workers/checkout.js.
 *
 * Always restores global.fetch in a finally block and returns the canonical
 * response contract:
 * { status, body, sessionParams, couponParams, customerParams, promoCodeRequests, expireRequests }
 */
function createCheckoutHarness(config = {}) {
  const {
    catalog,
    events = DEFAULT_EVENTS,
    env: defaultEnv,
    createEnv,
    origin = DEFAULT_SITE_ORIGIN,
    taxSettings = { status: "inactive" },
    promoCodePolicy = "count",
    customerId = "cus_mock_pickup_123",
    couponId = "coup_test_ephemeral_123",
    sessionId: defaultSessionId = "cs_test_session_123",
    sessionUrl: defaultSessionUrl = "https://checkout.stripe.com/c/test_session",
    fallbackStatus = 200
  } = config;

  return async function executeWorkerCheckout(payload, callOpts = {}) {
    const options = callOpts || {};
    let sessionParams = null;
    let couponParams = null;
    let customerParams = null;
    let promoCodeRequests = 0;
    const expireRequests = [];

    let env = options.env;
    if (!env) {
      if (typeof createEnv === "function") {
        env = await createEnv(options.cards);
      } else if (defaultEnv) {
        env = defaultEnv;
      } else {
        env = await createCheckoutEnv({ cards: options.cards });
      }
    }

    const originalFetch = global.fetch;
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("products.json")) {
        return {
          ok: true,
          clone: () => ({ body: null }),
          json: async () => catalog
        };
      }
      if (u.includes("events.json")) {
        return {
          ok: true,
          clone: () => ({ body: null }),
          json: async () => events
        };
      }
      if (taxSettings && u.includes("/v1/tax/settings")) {
        return { ok: true, json: async () => taxSettings };
      }
      if (u.includes("/v1/customers")) {
        customerParams = new URLSearchParams(opts.body);
        return {
          ok: true,
          json: async () => ({ id: customerId })
        };
      }
      if (u.includes("/v1/promotion_codes")) {
        promoCodeRequests++;
        if (typeof promoCodePolicy === "function") {
          return promoCodePolicy(url, opts, options);
        }
        if (promoCodePolicy === "throw") {
          throw new Error("workers/checkout.js asked Stripe for a promotion code");
        }
        if (promoCodePolicy === "mock") {
          if (options.promoCode) {
            return {
              ok: true,
              json: async () => options.promoCode
            };
          }
          return { ok: false, status: 404, json: async () => ({ error: "Promo code not found" }) };
        }
        return { ok: true, json: async () => ({ data: [] }) };
      }
      if (u.includes("/v1/coupons")) {
        couponParams = new URLSearchParams(opts.body);
        return {
          ok: true,
          json: async () => ({
            id: couponId,
            amount_off: couponParams.get("amount_off")
          })
        };
      }
      const expireMatch = /\/v1\/checkout\/sessions\/([^/?]+)\/expire/.exec(u);
      if (expireMatch) {
        expireRequests.push(decodeURIComponent(expireMatch[1]));
        const ok = options.expireOk !== false;
        return { ok, status: ok ? 200 : 400, json: async () => ({}) };
      }
      if (u.includes("/v1/checkout/sessions")) {
        sessionParams = new URLSearchParams(opts.body);
        if (options.sessionError) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: { message: options.sessionError } })
          };
        }
        return {
          ok: true,
          json: async () => ({
            id: options.sessionId || defaultSessionId,
            url: defaultSessionUrl
          })
        };
      }
      return {
        ok: fallbackStatus >= 200 && fallbackStatus < 300,
        status: fallbackStatus,
        json: async () => ({})
      };
    };

    try {
      const req = new Request(`${origin}/api/checkout`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json"
        },
        body: typeof payload === "string" ? payload : JSON.stringify(payload)
      });

      const res = await checkoutWorker.fetch(req, env, { waitUntil: () => {} });
      const resJson = await res.json();
      return {
        status: res.status,
        body: resJson,
        sessionParams,
        couponParams,
        customerParams,
        promoCodeRequests,
        expireRequests
      };
    } finally {
      global.fetch = originalFetch;
    }
  };
}

module.exports = {
  DEFAULT_SITE_ORIGIN,
  DEFAULT_EVENTS,
  createCheckoutEnv,
  createCheckoutHarness
};

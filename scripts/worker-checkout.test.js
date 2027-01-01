/**
 * @fileoverview Comprehensive unit tests for workers/checkout.js covering
 * Milestone 1 (Gifting, Alt-Points loyalty voucher checkout, and Pickup integration).
 *
 * Run: node scripts/worker-checkout.test.js
 */

const workerModule = require("../workers/checkout.js");
const checkoutInternals = require("../workers/checkout-internals.js");
const worker = workerModule.default || workerModule;
const { makeNamespace } = require("./lib/d1-emulator.js");

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

const mockCatalog = {
  products: [
    {
      id: "lavender-soak",
      name: "Lavender Soak",
      price: 18.0,
      category: "soaks"
    },
    {
      id: "frankincense-salve",
      name: "Frankincense Salve",
      price: 19.99,
      category: "salves",
      stock: 8,
      variants: {
        name: "Size",
        options: [
          { label: "2oz", priceDelta: 0 },
          { label: "1oz", priceDelta: -6.0 },
          { label: "4oz", priceDelta: 15.0, soldOut: true }
        ]
      }
    },
    {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      price: 25.0,
      variants: {
        name: "Amount",
        options: [{ label: "Preset $25", priceDelta: 0 }]
      }
    },
    {
      id: "coming-soon-oil",
      name: "Coming Soon Botanical Oil",
      price: 22.0,
      category: "body",
      comingSoon: true
    },
    {
      id: "sold-out-soak",
      name: "Sold Out Soak",
      price: 12.0,
      category: "soaks",
      inStock: false
    },
    {
      id: "last-three-balm",
      name: "Last Three Balm",
      price: 9.0,
      category: "salves",
      stock: 3
    },
    /* Tracked stock that has run out entirely -- the third way a product can
       be unsellable after comingSoon and inStock === false. */
    {
      id: "stock-zero-salve",
      name: "Stock Zero Salve",
      price: 14.0,
      category: "salves",
      stock: 0
    },
    /* A 2oz salve with ONE unit on hand and no size to pick, so it qualifies
       for the 2+ multi-buy tier on its name alone (itemMatchesVolumeRule's
       no-variant text match). qty 2 of it is exactly the over-ask the volume
       tier must not count. */
    {
      id: "last-one-salve",
      name: "Last One 2oz Salve",
      price: 19.0,
      category: "salves",
      stock: 1
    }
  ],
  /* Gift sets. `variant-set` deliberately mixes a member that IS sold in
     sizes (frankincense-salve, including a sold-out 4oz) with one that is
     not (lavender-soak), which is the exact shape the live Pride Set has and
     the shape that used to check out with no size anywhere on the order. */
  bundles: [
    {
      id: "variant-set",
      name: "Variant Duo Set",
      productIds: ["frankincense-salve", "lavender-soak"],
      discountPercent: 10
    },
    {
      id: "plain-set",
      name: "Plain Duo Set",
      productIds: ["lavender-soak", "last-three-balm"],
      discountPercent: 10
    },
    /* Sets whose members are themselves unsellable (audit 2026-09-08 §4):
       a bundle's own inStock was the only availability flag checked, so a
       member that is sold out on its own line could still ship inside one. */
    {
      id: "sold-out-member-set",
      name: "Sold Out Member Set",
      productIds: ["lavender-soak", "sold-out-soak"],
      discountPercent: 10
    },
    {
      id: "zero-stock-member-set",
      name: "Zero Stock Member Set",
      productIds: ["lavender-soak", "stock-zero-salve"],
      discountPercent: 10
    },
    {
      id: "coming-soon-member-set",
      name: "Coming Soon Member Set",
      productIds: ["lavender-soak", "coming-soon-oil"],
      discountPercent: 10
    }
  ],
  shop: {
    customBox: {
      minItems: 3,
      maxItems: 5,
      discountPercent: 10,
      eligibleCategories: ["salves", "soaks", "body"]
    },
    freeShippingThreshold: 40,
    freeGift: {
      threshold: 60,
      name: "Free Handcrafted Pocket Salve"
    },
    shippingMilestones: [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
    ]
  }
};

/* The Worker validates a pickup label against the real market calendar on
   every checkout now, so these tests need one. PICKUP_LABEL is byte-identical
   to what cart.js's pickup <select> renders for this event -- see
   pickupLabelFor() in workers/checkout.js. */
const mockEvents = {
  upcoming: [
    {
      id: "landrum-market",
      name: "Landrum Farmers Market",
      dateLabel: "Saturdays 9am-12pm",
      location: "Landrum, SC",
      zip: "29356"
    }
  ],
  past: [],
  /* Workshops & classes (workers/state/tickets.js): one selling tickets on
     the site, one sold elsewhere (outside ticket link), one already over and
     one full. Dated far ahead so the suite does not expire. */
  workshops: [
    {
      name: "Potions Night",
      date: "2099-11-06",
      dateLabel: "November 6, 2099 · Friday, 6:30pm",
      location: "Landrum, SC",
      zip: "29356",
      venue: "Landrum Depot",
      price: 60,
      spots: 12
    },
    {
      name: "Square Night",
      date: "2099-12-01",
      dateLabel: "December 1, 2099",
      location: "Landrum, SC",
      price: 45,
      spots: 10,
      ticketUrl: "https://square.link/u/example"
    },
    { name: "Old Class", date: "2020-01-01", location: "Landrum, SC", price: 30, spots: 5 },
    { name: "Full Class", date: "2099-10-01", location: "Landrum, SC", price: 40, spots: 0 }
  ]
};
const POTIONS_TICKET = "ticket-potions-night-2099-11-06";
const PICKUP_LABEL = "Landrum Farmers Market — Saturdays 9am-12pm (Landrum, SC)";

const mockEnv = {
  STRIPE_SECRET_KEY: "sk_test_mock_12345",
  SITE_ORIGIN: "https://yallternativeliving.com"
};

const mockCtx = {
  waitUntil: () => {}
};

/* The gift-card ledger the Worker talks to. `makeNamespace` builds REAL
   GiftCardLedger instances over an in-memory SQLite Durable Object, so these
   tests exercise the shipped reserve/commit/release logic rather than a stub of
   it -- see scripts/lib/d1-emulator.js. */
async function makeLedgerEnv(cards) {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const ns = makeNamespace(GiftCardLedger);
  const env = { ...mockEnv, GIFT_CARD_LEDGER: ns };
  for (const [code, cents] of Object.entries(cards || {})) {
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    await giftCardLedger(env, code).issue({ initialCents: cents, source: "test" });
  }
  return env;
}

/**
 * A Stripe-shaped promotion code with its coupon expanded, the way the
 * Worker's lookup returns one. `percent` OR `amountCents`; `restrictions`
 * and `active`/`expiresAt` are passed through.
 */
function mockPromo(code, opts = {}) {
  const coupon = {
    id: `coupon_${code}`,
    object: "coupon",
    valid: opts.couponValid !== false,
    duration: "once",
    currency: opts.amountCents ? opts.currency || "usd" : null,
    percent_off: opts.percent || null,
    amount_off: opts.amountCents || null
  };
  return {
    id: `promo_${code}`,
    object: "promotion_code",
    code,
    active: opts.active !== false,
    expires_at: opts.expiresAt || null,
    max_redemptions: opts.maxRedemptions || null,
    times_redeemed: opts.timesRedeemed || 0,
    restrictions: {
      first_time_transaction: Boolean(opts.firstTimeOnly),
      minimum_amount: opts.minimumCents || null,
      minimum_amount_currency: opts.minimumCents ? "usd" : null
    },
    metadata: opts.metadata || {},
    coupon
  };
}

/**
 * Drive one checkout through the real Worker.
 *
 * @param {object} body    the JSON the cart would POST
 * @param {object} options
 *   `cards`            {code: initialCents} to pre-issue on a fresh ledger
 *   `env`              extra bindings/vars merged over the defaults
 *   `beforeReserve`    async hook run after Stripe returns the session and
 *                      before the Worker reserves -- how a concurrent second
 *                      spender is simulated
 *   `sessionError`     make Stripe refuse the session
 *   `promoCodes`       {CODE: promotion code object} Stripe answers the
 *                      promo lookup with (see mockPromo); anything else is
 *                      an empty list
 *   `promoLookupDown`  the promo lookup itself fails (Stripe unreachable)
 *   `promoRefused`     Stripe refuses the session, naming the promotion code
 */
async function executeCheckout(body, options = {}) {
  let capturedSessionParams = null;
  const sessionAttempts = [];
  let capturedCouponParams = null;
  let couponMints = 0;
  const deletedCoupons = [];
  const expiredSessions = [];
  /* `expireResults`: what Stripe answers to each successive /expire call --
     true (expired), false (refused), or "throw" (the request itself dies).
     Anything past the end of the list, and the default, is true. */
  const expireResults = Array.isArray(options.expireResults) ? options.expireResults.slice() : [];
  const promoLookups = [];
  const taxSettingsProbes = [];

  const env = options.env
    ? { ...(await makeLedgerEnv(options.cards)), ...options.env }
    : await makeLedgerEnv(options.cards);

  /* `priorHolds`: {code: [{sessionId, cents}]} -- holds already open against a
     card when this checkout arrives (an earlier, unfinished attempt). */
  for (const [code, holds] of Object.entries(options.priorHolds || {})) {
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    for (const hold of holds) await giftCardLedger(env, code).reserve(hold);
  }

  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    const u = String(url);
    const method = (opts && opts.method) || "GET";
    if (u.includes("products.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.catalog || mockCatalog
      };
    }
    if (u.includes("events.json")) {
      return { ok: true, clone: () => ({ body: null }), json: async () => mockEvents };
    }
    if (u.includes("content.json")) {
      /* `options.site`: the site settings content.json serves (the promo
         switch and friends). Absent, a 404 -- the Worker degrades to its
         defaults, exactly as it does when Netlify is unreachable. */
      if (!options.site) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => ({ site: options.site })
      };
    }
    if (u.includes("api.stripe.com/v1/tax/settings")) {
      taxSettingsProbes.push(u);
      return { ok: true, status: 200, json: async () => ({ status: "active" }) };
    }
    if (u.includes("api.stripe.com/v1/promotion_codes")) {
      /* Recorded, and answered ONLY from `options.promoCodes` -- the promo
         codes Stripe "has" for this run, keyed by their customer-facing
         string. A gift card is a ledger balance now; a Worker that asked
         Stripe for one would be reading a number nothing maintains, and the
         gift-card assertions below check this list stays empty for them. */
      promoLookups.push(u);
      if (options.promoLookupDown) {
        return { ok: false, status: 500, json: async () => ({ error: { message: "down" } }) };
      }
      const wanted = new URL(u).searchParams.get("code");
      const known = options.promoCodes || {};
      const match = Object.keys(known).find((c) => c.toUpperCase() === String(wanted || ""));
      return {
        ok: true,
        status: 200,
        json: async () => ({ object: "list", data: match ? [known[match]] : [] })
      };
    }
    if (u.includes("api.stripe.com/v1/coupons")) {
      if (method === "DELETE") {
        deletedCoupons.push(u.split("/").pop());
        return { ok: true, status: 200, json: async () => ({ deleted: true }) };
      }
      capturedCouponParams = new URLSearchParams(opts.body);
      couponMints += 1;
      return { ok: true, json: async () => ({ id: "ephemeral_coupon_123" }) };
    }
    if (u.includes("/expire")) {
      expiredSessions.push(u);
      const scripted = expireResults.length ? expireResults.shift() : true;
      if (scripted === "throw") throw new Error("socket hang up");
      if (scripted === false) {
        return { ok: false, status: 500, json: async () => ({ error: { message: "nope" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: "expired" }) };
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions")) {
      sessionAttempts.push(new URLSearchParams(opts.body));
      capturedSessionParams = new URLSearchParams(opts.body);
      if (options.consentRefusedOnce && sessionAttempts.length === 1) {
        // What Stripe answers until the account agrees to Checkout terms.
        return {
          ok: false,
          json: async () => ({
            error: {
              type: "invalid_request_error",
              message:
                "To set `consent_collection.promotions`, please visit " +
                "https://dashboard.stripe.com/settings/checkout to agree to the Terms of Service."
            }
          })
        };
      }
      if (options.sessionError) {
        return { ok: false, json: async () => ({ error: { message: "nope" } }) };
      }
      if (options.promoRefused) {
        // What Stripe answers when a restriction on the promotion code fails
        // at session creation (first-time-customer, currency, etc.).
        return {
          ok: false,
          json: async () => ({
            error: {
              type: "invalid_request_error",
              param: "discounts[0][promotion_code]",
              message:
                "This promotion code cannot be redeemed because the customer is not eligible."
            }
          })
        };
      }
      if (options.beforeReserve) await options.beforeReserve(env);
      return {
        ok: true,
        json: async () => ({
          id: "cs_test_mock_session",
          url: "https://checkout.stripe.com/pay/cs_test_mock_session"
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    const req = new Request("https://yallternativeliving.com/api/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://yallternativeliving.com",
        ...(options.headers || {})
      },
      body: JSON.stringify(body)
    });

    const res = await worker.fetch(req, env, mockCtx);
    const data = await res.json();
    return {
      status: res.status,
      data: data,
      sessionParams: capturedSessionParams,
      sessionAttempts,
      couponParams: capturedCouponParams,
      appliedDiscount:
        capturedCouponParams && capturedCouponParams.has("amount_off")
          ? Number(capturedCouponParams.get("amount_off"))
          : 0,
      deletedCoupons,
      couponMints,
      expiredSessions,
      promoLookups,
      taxSettingsProbes,
      env
    };
  } finally {
    global.fetch = originalFetch;
  }
}

async function runWorkerCheckoutTests() {
  {
    /* 2026-09-02: Stripe refused every live session because the account had
       not agreed to Checkout terms for consent_collection. A checkout without
       the marketing opt-in is still a sale, so the Worker retries once
       without the consent fields and says why. */
    const result = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }] },
      { consentRefusedOnce: true }
    );
    eq(result.status, 200, "consent refusal: checkout still returns HTTP 200");
    assert(
      typeof result.data.url === "string" && result.data.url.includes("checkout.stripe.com"),
      "consent refusal: a Stripe session URL is returned"
    );
    eq(result.sessionAttempts.length, 2, "consent refusal: Stripe was asked twice");
    eq(
      result.sessionAttempts[0].get("consent_collection[promotions]"),
      "auto",
      "consent refusal: the first attempt asked for the marketing opt-in"
    );
    eq(
      result.sessionAttempts[1].get("consent_collection[promotions]"),
      null,
      "consent refusal: the retry dropped consent_collection.promotions"
    );
    eq(
      result.sessionAttempts[1].get("consent_collection[terms_of_service]"),
      null,
      "consent refusal: the retry dropped the terms checkbox too"
    );
    eq(
      result.sessionAttempts[1].get("custom_text[terms_of_service_acceptance][message]"),
      null,
      "consent refusal: the retry dropped the terms text"
    );
    eq(
      result.sessionAttempts[1].get("line_items[0][quantity]"),
      result.sessionAttempts[0].get("line_items[0][quantity]"),
      "consent refusal: everything else on the session is unchanged"
    );
    const other = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }] },
      { sessionError: true }
    );
    eq(other.status, 400, "an unrelated Stripe refusal is still a 400, not retried");
    eq(other.sessionAttempts.length, 1, "an unrelated Stripe refusal is not retried");
  }

  console.log("Running workers/checkout.js unit tests...\n");

  // Test 1: Basic Gift Order with Message in Stripe Session Metadata
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      is_gift_order: true,
      gift_message: "Happy Birthday! Enjoy the relaxing bath soak."
    });

    eq(result.status, 200, "Gift checkout returns HTTP 200");
    assert(result.sessionParams != null, "Stripe session was created");
    eq(
      result.sessionParams.get("metadata[is_gift_order]"),
      "true",
      "Metadata contains is_gift_order='true'"
    );
    eq(
      result.sessionParams.get("metadata[gift_message]"),
      "Happy Birthday! Enjoy the relaxing bath soak.",
      "Metadata contains sanitized gift_message"
    );
  }

  // Test 2: Gift Order using camelCase properties (backward-compatibility)
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      isGiftOrder: true,
      giftMessage: "Hope this salve brings comfort!"
    });

    eq(
      result.sessionParams.get("metadata[is_gift_order]"),
      "true",
      "camelCase isGiftOrder correctly mapped to session metadata"
    );
    eq(
      result.sessionParams.get("metadata[gift_message]"),
      "Hope this salve brings comfort!",
      "camelCase giftMessage correctly mapped to session metadata"
    );
  }

  // Test 3: Gift Message Sanitization & 500 Character Truncation
  {
    const longMsg = "Special Note ".repeat(50); // > 500 chars
    const maliciousChars = "Hello \x00\x08World\x1F\x7F!";
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      is_gift_order: true,
      gift_message: longMsg + maliciousChars
    });

    const msg = result.sessionParams.get("metadata[gift_message]");
    assert(msg.length <= 500, "Gift message truncated to max 500 characters");
    assert(!msg.includes("\x00"), "Control characters stripped from gift message");
    assert(!msg.includes("\x1F"), "Unprintable characters stripped from gift message");
  }

  // Test 4: Non-gift order (metadata does not include is_gift_order)
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      is_gift_order: false
    });

    eq(
      result.sessionParams.get("metadata[is_gift_order]"),
      null,
      "Non-gift order omits is_gift_order metadata"
    );
  }

  // Test 4b: Non-gift order_note & orderNote sanitization, clamping, digital-only omission, and metadata limit
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      order_note: "  Leave by the side gate\nRing bell once\x00\x1F  "
    });
    eq(result.status, 200, "Non-gift order with order_note succeeds");
    eq(
      result.sessionParams.get("metadata[order_note]"),
      "Leave by the side gate\nRing bell once",
      "order_note sanitized (control chars stripped, newline preserved, trimmed)"
    );
    eq(
      result.sessionParams.get("metadata[is_gift_order]"),
      null,
      "order_note does not enable is_gift_order"
    );
    eq(
      result.sessionParams.get("metadata[hide_prices]"),
      null,
      "order_note does not set hide_prices"
    );

    const camelResult = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      orderNote: "D".repeat(600)
    });
    const clamped = camelResult.sessionParams.get("metadata[order_note]");
    eq(clamped && clamped.length, 500, "camelCase orderNote clamped to 500 characters");

    const blankResult = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      order_note: "  \x00\x07  "
    });
    eq(
      blankResult.sessionParams.get("metadata[order_note]"),
      null,
      "Whitespace/control-only order_note is omitted from metadata"
    );

    const digitalResult = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          variant: "Preset $25",
          qty: 1,
          giftRecipientEmail: "friend@example.com"
        }
      ],
      order_note: "Should not attach to digital-only order"
    });
    eq(
      digitalResult.sessionParams.get("metadata[order_note]"),
      null,
      "Digital-only order omits metadata[order_note]"
    );

    const bothResult = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      is_gift_order: true,
      gift_message: "Happy birthday!",
      order_note: "Leave under porch bench"
    });
    eq(
      bothResult.sessionParams.get("metadata[gift_message]"),
      "Happy birthday!",
      "Coexisting gift_message preserved"
    );
    eq(
      bothResult.sessionParams.get("metadata[order_note]"),
      "Leave under porch bench",
      "Coexisting order_note preserved"
    );

    // 8 gift cards * 4 keys + 2 gift cards * 3 keys = 38 keys + 7 order metadata keys
    // = 45 keys (exact MAX_METADATA_KEYS)
    const manyGiftCards = Array.from({ length: 10 }, (_, idx) => ({
      id: "yallternative-gift-card",
      variant: "Preset $25",
      qty: 1,
      giftRecipientEmail: `rcpt${idx + 1}@example.com`,
      ...(idx < 8 ? { giftSenderName: `Sender ${idx + 1}` } : {}),
      giftMessage: `Enjoy card ${idx + 1}`
    }));
    const warnings = [];
    const origWarn = console.warn;
    let fullMetaResult;
    try {
      console.warn = (...args) => warnings.push(args.join(" "));
      fullMetaResult = await executeCheckout({
        items: [{ id: "lavender-soak", qty: 1 }, ...manyGiftCards],
        is_gift_order: true,
        gift_message: "Happy holidays!",
        order_note: "Drop gracefully when metadata is full"
      });
    } finally {
      console.warn = origWarn;
    }
    eq(
      fullMetaResult.status,
      200,
      "Multi-gift-card order at MAX_METADATA_KEYS still succeeds when order_note is provided"
    );
    eq(
      fullMetaResult.sessionParams.get("metadata[order_note]"),
      null,
      "order_note is omitted gracefully rather than overflowing MAX_METADATA_KEYS"
    );
    eq(
      warnings.some((w) => w.includes("order_note") && w.includes("MAX_METADATA_KEYS")),
      true,
      "console.warn logged when order_note is dropped at MAX_METADATA_KEYS"
    );
  }

  // Test 5: Pickup Market validated against events.json (supports
  // pickup_market & pickupMarket). Tax is OFF in this harness, which is
  // exactly the case that used to skip validation entirely.
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      pickup_market: PICKUP_LABEL
    });

    eq(
      result.sessionParams.get("metadata[pickup_market]"),
      PICKUP_LABEL,
      "pickup_market captured in Stripe session metadata"
    );
    eq(
      result.sessionParams.get("metadata[pickup_market_rejected]"),
      null,
      "A calendar-matched pickup label is not flagged as rejected"
    );
    // A pickup isn't shipped anywhere: no shipping line, no address form.
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      null,
      "Honoured pickup adds no shipping option at all"
    );
    eq(
      result.sessionParams.get("shipping_address_collection[allowed_countries][0]"),
      null,
      "Honoured pickup collects no shipping address"
    );
  }

  // Test 5b: An invented pickup label returns HTTP 409 pickup_market_unavailable
  // instead of silently adding $10 shipping.
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      pickup_market: "Totally Made Up Market — Someday (Nowhere, SC)"
    });

    eq(result.status, 409, "Unknown pickup label returns HTTP 409");
    eq(
      result.data && result.data.errorCode,
      "pickup_market_unavailable",
      "Unknown pickup label returns errorCode=pickup_market_unavailable"
    );
    eq(
      result.data && result.data.reason,
      "unknown_market",
      "Unknown pickup label returns reason=unknown_market"
    );
    eq(result.sessionParams, null, "Unknown pickup label does not create a Stripe session");
  }

  // Test 5b: a pick-up needs something to hand over. A market ticked on an
  // earlier cart used to ride along with a gift card, and the confirmation
  // page then told its buyer to collect an emailed code at a market table.
  {
    const result = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          qty: 1,
          variant: "Preset $25",
          giftRecipientEmail: "friend@example.com"
        }
      ],
      pickup_market: PICKUP_LABEL
    });
    eq(result.status, 200, "A gift card with a leftover pick-up market still checks out");
    eq(
      result.sessionParams.get("metadata[pickup_market]"),
      null,
      "A cart with nothing to hand over records no pick-up market"
    );
  }

  // Test 6 (C-2): a card applied from the drawer is capped at its LEDGER
  // balance and the amount is actually held against the card.
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }], // $18.00 item
        gift_card_code: "YALL-AAAA-BBBB-CCCC"
      },
      { cards: { "YALL-AAAA-BBBB-CCCC": 500 } } // $5.00 on the card
    );

    eq(result.status, 200, "A gift-card checkout succeeds");
    eq(
      result.promoLookups.length,
      0,
      "The Worker never asks Stripe for a promotion code -- the balance is the ledger's"
    );
    eq(
      result.sessionParams.get("discounts[0][coupon]"),
      "ephemeral_coupon_123",
      "Stripe session receives the ephemeral coupon as its discount"
    );
    eq(result.couponParams.get("amount_off"), "500", "Coupon is minted for the $5.00 balance");
    eq(result.couponParams.get("duration"), "once", "Coupon is single-order (duration once)");
    eq(
      result.sessionParams.get("metadata[gift_card_redeemed_code]"),
      "YALL-AAAA-BBBB-CCCC",
      "Session metadata records the redeemed code"
    );
    eq(
      result.sessionParams.get("metadata[gift_card_amount_applied_cents]"),
      "500",
      "Session metadata records the applied cents"
    );
    eq(
      result.sessionParams.get("allow_promotion_codes"),
      null,
      "Stripe's promo box is off when a gift card is already discounting the session"
    );

    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-AAAA-BBBB-CCCC").getBalance();
    eq(after.balanceCents, 0, "The applied amount left the spendable balance");
    eq(after.pendingCents, 500, "...and is held pending payment, not spent");
  }

  // Test 7: a card worth more than the order covers goods AND shipping, and
  // only that combined amount is held -- the rest stays spendable.
  {
    // Lavender Soak $18.00 + $10.00 shipping = 2800 cents. Gift card has 5000 cents.
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-BIGB-IGBI-GBIG"
      },
      { cards: { "YALL-BIGB-IGBI-GBIG": 5000 } }
    );

    eq(
      result.couponParams.get("amount_off"),
      "1800",
      "Coupon amount_off covers the line-item subtotal"
    );
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "0",
      "Shipping rate is reduced to $0 by the gift card shipping share"
    );
    eq(result.appliedDiscount, 1800, "Applied coupon discount matches line-item subtotal");
    eq(
      result.sessionParams.get("metadata[gift_card_amount_applied_cents]"),
      "2800",
      "Session metadata reflects the combined goods + shipping gift card total"
    );
    eq(
      result.sessionParams.get("metadata[gift_card_original_balance_cents]"),
      "5000",
      "Session metadata preserves the balance the card had when it was applied"
    );

    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-BIGB-IGBI-GBIG").getBalance();
    eq(after.balanceCents, 2200, "The unspent remainder is still spendable");
    eq(after.pendingCents, 2800, "The combined goods + shipping amount is held");
  }

  // Test 7a: when free shipping applies, the hold is also Math.min(totalCents, availableCents).
  {
    // 3x Lavender Soak = $54.00 (qualifies for free shipping over $40 threshold).
    // Gift card has $50.00 (5000 cents) -> hold is Math.min(5400, 5000) = 5000 cents.
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 3 }],
        gift_card_code: "YALL-FREE-SHIP-CARD"
      },
      { cards: { "YALL-FREE-SHIP-CARD": 5000 } }
    );

    eq(
      result.couponParams.get("amount_off"),
      "5000",
      "Free shipping order discount is capped at available card balance"
    );
    eq(
      result.appliedDiscount,
      5000,
      "Applied discount matches card balance when subtotal exceeds balance"
    );
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "0",
      "Free shipping rate is $0"
    );

    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-FREE-SHIP-CARD").getBalance();
    eq(after.balanceCents, 0, "Card is completely held when subtotal exceeds card balance");
    eq(after.pendingCents, 5000, "Full card balance is held");
  }

  // Test 7d: a card that would leave 1-49 cents due. Stripe refuses a session
  // for that amount, so the coupon is trimmed to leave exactly the 50-cent
  // minimum and the difference stays on the card.
  {
    // 3x Lavender Soak = $54.00, free shipping. Card holds $53.80.
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 3 }],
        gift_card_code: "YALL-NEAR-LYAL-LOFI"
      },
      { cards: { "YALL-NEAR-LYAL-LOFI": 5380 } }
    );
    eq(result.status, 200, "A card leaving 20 cents due still checks out");
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "0",
      "...on a free-shipping order (the only way the remainder can be under 50 cents)"
    );
    eq(
      result.couponParams.get("amount_off"),
      "5350",
      "The coupon leaves exactly Stripe's 50-cent minimum to pay, not 20 cents"
    );
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-NEAR-LYAL-LOFI").getBalance();
    eq(after.pendingCents, 5350, "Only the trimmed amount is held");
    eq(after.balanceCents, 30, "...and the 30 cents not used stays on the card");

    // Exactly covered is still exactly covered: a zero total is allowed.
    const exact = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 3 }],
        gift_card_code: "YALL-EXAC-TEXA-CTEX"
      },
      { cards: { "YALL-EXAC-TEXA-CTEX": 5400 } }
    );
    eq(exact.couponParams.get("amount_off"), "5400", "A card that covers it all is not trimmed");

    // 50 cents or more due was never a problem and is left alone.
    const fifty = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 3 }],
        gift_card_code: "YALL-FIFT-YFIF-TYFI"
      },
      { cards: { "YALL-FIFT-YFIF-TYFI": 5350 } }
    );
    eq(
      fifty.couponParams.get("amount_off"),
      "5350",
      "A remainder of exactly 50 cents is untouched"
    );
  }

  // Test 7c: a card SMALLER than the goods is applied in full -- the cap only
  // ever bites on the goods figure, so a $10 card on $18 of goods holds $10.
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-SMAL-SMAL-SMAL"
      },
      { cards: { "YALL-SMAL-SMAL-SMAL": 1000 } }
    );
    eq(result.couponParams.get("amount_off"), "1000", "A small card is applied in full");
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-SMAL-SMAL-SMAL").getBalance();
    eq(after.balanceCents, 0, "and the whole card is held");
    eq(after.pendingCents, 1000, "exactly the card's balance");
  }

  // Test 7b (C-2, the actual double-spend): a second checkout that lands
  // between the balance read and the reserve gets a 409 and leaves nothing
  // behind -- no coupon, no payable session.
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-RACE-RACE-RACE"
      },
      {
        cards: { "YALL-RACE-RACE-RACE": 500 },
        // The other tab pays while this session is being created.
        beforeReserve: async (env) => {
          const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
          await giftCardLedger(env, "YALL-RACE-RACE-RACE").reserve({
            sessionId: "cs_other_tab",
            cents: 500
          });
        }
      }
    );

    eq(result.status, 409, "The losing checkout is refused with a 409, not a silent discount");
    eq(
      result.data.error,
      "That gift card balance changed; please re-apply it.",
      "...and with a message that tells the shopper what to do"
    );
    eq(result.deletedCoupons, ["ephemeral_coupon_123"], "The ephemeral coupon is deleted");
    eq(result.expiredSessions.length, 1, "The unpayable session is expired");

    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(result.env, "YALL-RACE-RACE-RACE").getBalance();
    eq(after.pendingCents, 500, "Only the winning session holds the money");
    eq(after.balanceCents, 0, "The card was not debited twice");
  }

  // Test 7b-2: Back from Stripe, then Checkout again. The first session still
  // holds the whole card; it is unpaid, so it is expired at Stripe and its
  // hold released, and the second checkout gets the card.
  {
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const again = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-BACK-BACK-BACK",
        priorSessions: ["cs_first_attempt"]
      },
      {
        cards: { "YALL-BACK-BACK-BACK": 500 },
        priorHolds: { "YALL-BACK-BACK-BACK": [{ sessionId: "cs_first_attempt", cents: 500 }] }
      }
    );
    eq(again.status, 200, "a second checkout after Back from Stripe is not refused");
    assert(
      again.expiredSessions.length === 1 &&
        again.expiredSessions[0].includes("cs_first_attempt/expire"),
      "...the first, unpaid session is expired at Stripe so it can never be paid"
    );
    eq(
      again.couponParams && again.couponParams.get("amount_off"),
      "500",
      "...and the card's money goes to the new session"
    );
    const after = await giftCardLedger(again.env, "YALL-BACK-BACK-BACK").getBalance();
    eq(after.pendingCents, 500, "...held once, by the new session");
    eq(after.balanceCents, 0, "...with nothing counted twice");
    const audit = await giftCardLedger(again.env, "YALL-BACK-BACK-BACK").audit();
    eq(audit.ok, true, "...and the ledger still balances");
    eq(
      (await giftCardLedger(again.env, "YALL-BACK-BACK-BACK").activeHolds()).map(
        (h) => h.sessionId
      ),
      ["cs_test_mock_session"],
      "...the only open hold is the new session's"
    );

    /* The earlier session was PAID (Stripe refuses to expire it): its hold
       stands and the money is not handed out twice. */
    const paid = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-PAID-PAID-PAID",
        priorSessions: ["cs_already_paid"]
      },
      {
        cards: { "YALL-PAID-PAID-PAID": 500 },
        priorHolds: { "YALL-PAID-PAID-PAID": [{ sessionId: "cs_already_paid", cents: 500 }] },
        expireResults: [false]
      }
    );
    eq(paid.status, 400, "a card held by a session Stripe will not expire is still refused");
    eq(paid.data.error, "That gift card has no balance left.", "...in the same words as before");
    eq(paid.couponParams, null, "...with no coupon minted");
    const paidAfter = await giftCardLedger(paid.env, "YALL-PAID-PAID-PAID").getBalance();
    eq(paidAfter.pendingCents, 500, "...and the earlier hold untouched");

    /* Stripe unreachable: same answer, nothing released on a guess. */
    const down = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-DOWN-DOWN-DOWN",
        priorSessions: ["cs_unknown_state"]
      },
      {
        cards: { "YALL-DOWN-DOWN-DOWN": 500 },
        priorHolds: { "YALL-DOWN-DOWN-DOWN": [{ sessionId: "cs_unknown_state", cents: 500 }] },
        expireResults: ["throw"]
      }
    );
    eq(down.status, 400, "an expiry that never reached Stripe releases nothing");
    eq(
      (await giftCardLedger(down.env, "YALL-DOWN-DOWN-DOWN").getBalance()).pendingCents,
      500,
      "...the earlier hold stands"
    );

    /* Someone ELSE with the code: they cannot name the session that holds
       the money (or they name a wrong one, or send junk), so nobody's
       checkout is ended and they are refused, exactly as before the reclaim
       existed. The code alone must never be enough to do this. */
    for (const [why, prior] of [
      ["no session id at all", undefined],
      ["a session id that is not the holder's", ["cs_somebody_elses"]],
      ["junk in place of ids", ["../expire", 7, null, "cs_"]],
      ["a string where the list belongs", "cs_another_shopper"]
    ]) {
      const stranger = await executeCheckout(
        {
          items: [{ id: "lavender-soak", qty: 1 }],
          gift_card_code: "YALL-THEM-THEM-THEM",
          ...(prior === undefined ? {} : { priorSessions: prior })
        },
        {
          cards: { "YALL-THEM-THEM-THEM": 500 },
          priorHolds: { "YALL-THEM-THEM-THEM": [{ sessionId: "cs_another_shopper", cents: 500 }] }
        }
      );
      eq(stranger.status, 400, `the code with ${why} is refused`);
      eq(stranger.expiredSessions.length, 0, `...and with ${why} no session is expired`);
      eq(
        (await giftCardLedger(stranger.env, "YALL-THEM-THEM-THEM").activeHolds()).map(
          (h) => h.sessionId
        ),
        ["cs_another_shopper"],
        `...and with ${why} the other shopper keeps their hold`
      );
    }

    /* A card with enough left for this cart leaves other sessions alone. */
    const roomy = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_code: "YALL-ROOM-ROOM-ROOM",
        priorSessions: ["cs_other_cart"]
      },
      {
        cards: { "YALL-ROOM-ROOM-ROOM": 10000 },
        priorHolds: { "YALL-ROOM-ROOM-ROOM": [{ sessionId: "cs_other_cart", cents: 500 }] }
      }
    );
    eq(roomy.status, 200, "a card that still covers the cart checks out");
    eq(roomy.expiredSessions.length, 0, "...without expiring anybody else's session");
  }

  // Test 7c: a card with nothing on it, and a card that does not exist, are
  // both refused before any Stripe object is created.
  {
    const empty = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }], gift_card_code: "YALL-DEAD-DEAD-DEAD" },
      { cards: {} }
    );
    eq(empty.status, 400, "An unknown gift card is refused");
    eq(empty.couponParams, null, "No coupon is minted for an unknown card");

    const malformed = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      gift_card_code: "NOT-A-CODE"
    });
    eq(malformed.status, 400, "A malformed code is refused");
  }

  // Test 7d: with no GIFT_CARD_LEDGER binding, a card cannot be applied -- and
  // the shopper is TOLD, rather than silently charged full price. Checkout
  // itself must still work for everyone else.
  {
    const unbound = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }], gift_card_code: "YALL-AAAA-BBBB-CCCC" },
      { env: { ...mockEnv, GIFT_CARD_LEDGER: undefined } }
    );
    eq(unbound.status, 400, "Applying a card without the ledger binding fails closed");
    eq(
      unbound.data.error,
      "Gift cards are temporarily unavailable. Please try again shortly.",
      "...with a message the shopper can act on"
    );

    const plain = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }] },
      { env: { ...mockEnv, GIFT_CARD_LEDGER: undefined } }
    );
    eq(plain.status, 200, "An ordinary checkout still works with no state bindings at all");
  }

  // Test 8: Combined Gifting + Pickup + gift card
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        pickup_market: PICKUP_LABEL,
        gift_card_code: "YALL-COMB-OCOM-BOCO",
        is_gift_order: true,
        gift_message: "Enjoy this gift at the booth!"
      },
      { cards: { "YALL-COMB-OCOM-BOCO": 500 } }
    );

    eq(result.status, 200, "Combined feature checkout returns 200 OK");
    eq(result.sessionParams.get("metadata[is_gift_order]"), "true", "Combo: is_gift_order='true'");
    eq(
      result.sessionParams.get("metadata[gift_message]"),
      "Enjoy this gift at the booth!",
      "Combo: gift_message captured"
    );
    eq(
      result.sessionParams.get("metadata[pickup_market]"),
      PICKUP_LABEL,
      "Combo: pickup_market captured"
    );
    eq(
      result.sessionParams.get("metadata[gift_card_redeemed_code]"),
      "YALL-COMB-OCOM-BOCO",
      "Combo: gift-card code captured"
    );
  }

  // Test 9: Payment methods come from the Stripe Dashboard, not from code.
  // Sending an explicit payment_method_types list pinned every session to
  // exactly card/link/cashapp, so enabling (or urgently disabling) a method
  // in the Dashboard had no effect on the live checkout.
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }]
    });

    eq(result.status, 200, "Standard checkout returns HTTP 200");
    eq(
      result.sessionParams.get("payment_method_types[0]"),
      null,
      "No payment_method_types sent: the account's enabled methods apply"
    );
    eq(
      result.sessionParams.get("payment_method_types[1]"),
      null,
      "No second payment_method_types entry either"
    );
    eq(
      result.sessionParams.get("payment_method_options[card][request_three_d_secure]"),
      "automatic",
      "payment_method_options[card][request_three_d_secure] is still 'automatic'"
    );
  }

  // Test 10: Discount Code Parsing & Session Metadata (snake_case discount_code)
  // A code Stripe knows is looked up server-side and attached to the session
  // itself (routes/promo-preview.js); the full contract is in
  // scripts/worker-promo-preview.test.js.
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discount_code: "WELCOME10"
      },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );

    eq(result.status, 200, "Discount code checkout returns HTTP 200");
    eq(
      result.sessionParams.get("metadata[discount_code]"),
      "WELCOME10",
      "metadata.discount_code captures snake_case discount_code"
    );
    eq(
      result.sessionParams.get("discounts[0][promotion_code]"),
      "promo_WELCOME10",
      "the validated code is attached to the session as its one discount"
    );
    eq(
      result.sessionParams.get("allow_promotion_codes"),
      null,
      "...and Stripe's own code box is off (Stripe forbids both)"
    );
    eq(result.data.promo, { code: "WELCOME10", applied: true, estimatedDiscountCents: 180 });
  }

  // Test 11: Discount Code Parsing & Case Normalization (camelCase discountCode)
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discountCode: "gothspring20"
      },
      { promoCodes: { GOTHSPRING20: mockPromo("GOTHSPRING20", { percent: 20 }) } }
    );

    eq(
      result.sessionParams.get("metadata[discount_code]"),
      "GOTHSPRING20",
      "metadata.discount_code normalizes camelCase discountCode to uppercase"
    );
  }

  // Test 12: Discount Code Sanitization & 100 Character Clamping. A code
  // this shape is nothing Stripe could hold, so the checkout is refused with
  // the reason named -- and what is echoed back is the sanitized code.
  {
    const longCode = "SAVE_" + "Z".repeat(150);
    const unprintable = "CODE\x00\x08TEST\x1F";
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      discount_code: longCode + unprintable
    });

    eq(result.status, 400, "An unknown discount code refuses the checkout");
    eq(result.data.promo && result.data.promo.reason, "unknown", "...naming the reason");
    eq(result.sessionParams, null, "...before any Stripe session is created");
    const code = result.data.promo && result.data.promo.code;
    assert(code != null, "Discount code is echoed in the structured refusal");
    assert(code.length <= 100, "Discount code clamped to maximum 100 characters");
    assert(!code.includes("\x00"), "Null bytes stripped from discount_code");
    assert(!code.includes("\x1F"), "Control characters stripped from discount_code");
  }

  // Test 13: Non-discount order omits metadata[discount_code]
  {
    const result = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }]
    });

    eq(
      result.sessionParams.get("metadata[discount_code]"),
      null,
      "Non-discount order omits metadata[discount_code]"
    );
  }

  // Test 14: Comprehensive End-to-End Parameter & Metadata Integrity
  {
    const result = await executeCheckout(
      {
        items: [
          { id: "lavender-soak", qty: 2 },
          { id: "frankincense-salve", qty: 1, variant: "2oz" }
        ],
        is_gift_order: true,
        gift_message: "Happy Holidays from the South!",
        pickup_market: PICKUP_LABEL,
        discount_code: "HOLIDAY25"
      },
      { promoCodes: { HOLIDAY25: mockPromo("HOLIDAY25", { percent: 25 }) } }
    );

    eq(result.status, 200, "Comprehensive checkout returns HTTP 200");
    eq(
      result.sessionParams.get("payment_method_types[0]"),
      null,
      "Comprehensive: no payment_method_types pinned"
    );
    eq(
      result.sessionParams.get("payment_method_options[card][request_three_d_secure]"),
      "automatic",
      "Comprehensive: 3DS options configured"
    );
    eq(
      result.sessionParams.get("metadata[is_gift_order]"),
      "true",
      "Comprehensive: is_gift_order captured"
    );
    eq(
      result.sessionParams.get("metadata[gift_message]"),
      "Happy Holidays from the South!",
      "Comprehensive: gift_message captured"
    );
    eq(
      result.sessionParams.get("metadata[pickup_market]"),
      PICKUP_LABEL,
      "Comprehensive: pickup_market captured"
    );
    eq(
      result.sessionParams.get("line_items[1][price_data][product_data][name]"),
      "Frankincense Salve (2oz)",
      "Comprehensive: line name carries the catalog's own variant label"
    );
    eq(
      result.sessionParams.get("metadata[discount_code]"),
      "HOLIDAY25",
      "Comprehensive: discount_code captured"
    );
  }

  // Test 14: Multi-Tier Free Gift Metadata Tagging (R3)
  {
    // Case A: Subtotal < $60 ($18.00) -> free_gift NOT set
    const resultBelow = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }] // $18.00 = 1800 cents
    });
    eq(resultBelow.status, 200, "Sub-$60 checkout returns HTTP 200");
    eq(
      resultBelow.sessionParams.get("metadata[free_gift]"),
      null,
      "Metadata does NOT contain free_gift when physicalSubtotalCents < 6000 ($18.00)"
    );

    // Case B: Subtotal >= $60 (4 x $18 = $72.00 = 7200 cents) -> free_gift: "true"
    const resultAbove = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 4 }] // $72.00
    });
    eq(resultAbove.status, 200, "Qualifying >=$60 checkout returns HTTP 200");
    eq(
      resultAbove.sessionParams.get("metadata[free_gift]"),
      "true",
      "Metadata contains free_gift='true' when physicalSubtotalCents >= 6000 ($72.00)"
    );

    // Case C: Digital gift cards do not count toward free gift threshold
    // $50 in gift cards + $18 in physical soak = $68 total, but physical = $18 (< $60)
    const resultMixed = await executeCheckout({
      items: [
        { id: "yallternative-gift-card", qty: 2, variant: "Preset $25" },
        { id: "lavender-soak", qty: 1 }
      ]
    });
    eq(resultMixed.status, 200, "Mixed gift card checkout returns HTTP 200");
    eq(
      resultMixed.sessionParams.get("metadata[free_gift]"),
      null,
      "Gift cards are excluded from physical subtotal for free_gift qualification"
    );
  }

  /* ==========================================================
     Test 15 (H-2): the promised free gift is a real $0 line on the order,
     not just a metadata flag nobody downstream ever sees. The threshold
     comes from shop.shippingMilestones, so moving it in the CMS moves both
     the promise and the order.
     ========================================================== */
  {
    const below = await executeCheckout({ items: [{ id: "lavender-soak", qty: 1 }] }); // $18
    eq(
      below.sessionParams.get("line_items[1][price_data][product_data][name]"),
      null,
      "Sub-milestone order has no free gift line item"
    );

    const above = await executeCheckout({ items: [{ id: "lavender-soak", qty: 4 }] }); // $72
    eq(above.status, 200, "Qualifying order returns HTTP 200");
    eq(
      above.sessionParams.get("line_items[1][price_data][product_data][name]"),
      "Free Handcrafted Pocket Salve (gift)",
      "Qualifying order carries the free gift as a real line item"
    );
    eq(
      above.sessionParams.get("line_items[1][price_data][unit_amount]"),
      "0",
      "Free gift line is charged $0"
    );
    eq(above.sessionParams.get("line_items[1][quantity]"), "1", "Free gift line is quantity 1");
    eq(
      above.sessionParams.get("line_items[1][price_data][product_data][tax_code]"),
      null,
      "Free gift line carries no tax code (tax is off in this harness anyway)"
    );

    // Dedicated shop.freeGift drives threshold and Stripe line item name,
    // ignoring unrelated/custom milestones even if they use icon: "gift".
    const originalFreeGift = mockCatalog.shop.freeGift;
    const originalMilestones = mockCatalog.shop.shippingMilestones;
    mockCatalog.shop.freeGift = { threshold: 50, name: "Free Lavender Lip Balm" };
    mockCatalog.shop.shippingMilestones = [
      { threshold: 30, reward: "Surprise Gift Badge", icon: "gift" }
    ];
    const cmsDriven = await executeCheckout({ items: [{ id: "lavender-soak", qty: 3 }] }); // $54
    eq(
      cmsDriven.sessionParams.get("line_items[1][price_data][product_data][name]"),
      "Free Lavender Lip Balm (gift)",
      "Free gift line item name and threshold follow shop.freeGift (ignoring custom milestones)"
    );
    eq(
      cmsDriven.sessionParams.get("metadata[free_gift]"),
      "true",
      "Free gift metadata is set when shop.freeGift threshold is met"
    );

    // Pick-up orders still receive the active free gift when physical subtotal meets threshold.
    const pickupGift = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 3 }],
      pickup: true,
      pickupMarket: PICKUP_LABEL
    });
    eq(
      pickupGift.sessionParams.get("line_items[1][price_data][product_data][name]"),
      "Free Lavender Lip Balm (gift)",
      "Pick-up orders still receive the active free gift"
    );

    // Disabled freeGift (threshold: 0): omits $0 line item and metadata.free_gift
    // even when physical subtotal is well above $60 and a gift-icon milestone exists.
    mockCatalog.shop.freeGift = { threshold: 0, name: "Free Lavender Lip Balm" };
    const giftDisabled = await executeCheckout({ items: [{ id: "lavender-soak", qty: 4 }] }); // $72
    eq(giftDisabled.status, 200, "Disabled free gift checkout returns HTTP 200");
    eq(
      giftDisabled.sessionParams.get("metadata[free_gift]"),
      null,
      "Disabled free gift omits metadata[free_gift]"
    );
    eq(
      giftDisabled.sessionParams.get("line_items[1][price_data][product_data][name]"),
      null,
      "Disabled free gift omits $0 gift line item (no $60 fallback)"
    );

    // Legacy fallback: when shop.freeGift is completely absent, falls back to shippingMilestones.
    delete mockCatalog.shop.freeGift;
    mockCatalog.shop.shippingMilestones = [
      { threshold: 50, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
    ];
    const legacyFallback = await executeCheckout({ items: [{ id: "lavender-soak", qty: 3 }] }); // $54
    eq(
      legacyFallback.sessionParams.get("line_items[1][price_data][product_data][name]"),
      "Free Handcrafted Pocket Salve (gift)",
      "Legacy products.json without shop.freeGift retains shippingMilestones fallback"
    );

    // Express checkout (/api/express-checkout) respects disabled and renamed shop.freeGift.
    const runExpressCreate = async () => {
      let capturedPiParams = null;
      const origFetch = global.fetch;
      global.fetch = async (url, opts) => {
        const s = String(url);
        if (s.includes("/assets/data/products.json")) {
          return new Response(JSON.stringify(mockCatalog), { status: 200 });
        }
        if (s.includes("/assets/data/content.json")) {
          return new Response(JSON.stringify({ site: {} }), { status: 200 });
        }
        if (s.includes("/assets/data/events.json")) {
          return new Response(JSON.stringify(mockEvents), { status: 200 });
        }
        if (s.includes("api.stripe.com/v1/payment_intents")) {
          capturedPiParams = new URLSearchParams(opts.body);
          return new Response(JSON.stringify({ id: "pi_test_gift", client_secret: "pi_secret" }), {
            status: 200
          });
        }
        throw new Error("Unexpected express fetch: " + s);
      };
      try {
        const req = new Request(`${mockEnv.SITE_ORIGIN}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: mockEnv.SITE_ORIGIN },
          body: JSON.stringify({
            action: "create",
            items: [{ id: "lavender-soak", qty: 4 }],
            shippingAddress: { country: "US", state: "SC", postal_code: "29356" }
          })
        });
        const res = await worker.fetch(
          req,
          { ...mockEnv, STRIPE_TAX_ENABLED: "false" },
          { waitUntil() {} }
        );
        return { status: res.status, piParams: capturedPiParams };
      } finally {
        global.fetch = origFetch;
      }
    };

    mockCatalog.shop.freeGift = { threshold: 70, name: "Free Lavender Lip Balm" };
    const expressRenamed = await runExpressCreate();
    eq(expressRenamed.status, 200, "Express checkout with renamed freeGift returns HTTP 200");
    eq(
      expressRenamed.piParams.get("metadata[free_gift]"),
      "true",
      "Express checkout sets metadata[free_gift] when active freeGift threshold is met"
    );
    assert(
      String(expressRenamed.piParams.get("metadata[yl_items]") || "").includes(
        "Free Lavender Lip Balm (gift)"
      ),
      "Express checkout serializes renamed free gift line item name"
    );

    mockCatalog.shop.freeGift = { threshold: 0, name: "Free Lavender Lip Balm" };
    const expressDisabled = await runExpressCreate();
    eq(expressDisabled.status, 200, "Express checkout with disabled freeGift returns HTTP 200");
    eq(
      expressDisabled.piParams.get("metadata[free_gift]"),
      null,
      "Express checkout omits metadata[free_gift] when freeGift threshold is 0"
    );
    assert(
      !String(expressDisabled.piParams.get("metadata[yl_items]") || "").includes("(gift)"),
      "Express checkout omits $0 gift line item when freeGift threshold is 0"
    );

    mockCatalog.shop.freeGift = originalFreeGift;
    mockCatalog.shop.shippingMilestones = originalMilestones;
  }

  /* ==========================================================
     Test 16 (H-1): variants are resolved against the catalog's own option
     list. An unknown label used to be ignored and charged at base price.
     ========================================================== */
  {
    const good = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "1oz" }]
    });
    eq(good.status, 200, "Known variant checks out");
    eq(
      good.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "1399",
      "Known variant applies its priceDelta ($19.99 - $6.00)"
    );

    const spaced = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "  2OZ " }]
    });
    eq(
      spaced.sessionParams.get("line_items[0][price_data][product_data][name]"),
      "Frankincense Salve (2oz)",
      "Case/whitespace differences still resolve to the catalog label"
    );

    // A cart saved before the catalog's size labels were tidied ("2oz" vs
    // "2 oz") is the same size, not an unknown one: the space is not a
    // different product, and a shopper must not be refused over it.
    const staleSpacing = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "2 oz" }]
    });
    eq(staleSpacing.status, 200, "A label differing only by an inner space still checks out");
    eq(
      staleSpacing.sessionParams.get("line_items[0][price_data][product_data][name]"),
      "Frankincense Salve (2oz)",
      "...and is charged and named as the catalog's own option"
    );

    const unknown = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "24 oz " }]
    });
    eq(unknown.status, 400, "Unknown variant '24 oz ' is rejected, not charged at base price");
    eq(
      unknown.data.error,
      "Product not purchasable: frankincense-salve",
      "Unknown variant returns the curated not-purchasable message"
    );

    const soldOut = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "4oz" }]
    });
    eq(soldOut.status, 400, "Sold-out variant is rejected");

    const noVariant = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1 }]
    });
    eq(noVariant.status, 400, "A product with options cannot be bought without choosing one");
  }

  /* ==========================================================
     Test 17 (H-4): coming-soon, sold-out and stock-limited products.
     ========================================================== */
  {
    const soon = await executeCheckout({ items: [{ id: "coming-soon-oil", qty: 1 }] });
    eq(soon.status, 400, "comingSoon product is rejected");
    eq(
      soon.data.error,
      "Not available yet: Coming Soon Botanical Oil",
      "comingSoon rejection is a curated shopper-facing message"
    );

    const gone = await executeCheckout({ items: [{ id: "sold-out-soak", qty: 1 }] });
    eq(gone.status, 400, "inStock === false product is rejected");
    eq(gone.data.error, "Sold out: Sold Out Soak", "Sold-out rejection names the product");

    const capped = await executeCheckout({ items: [{ id: "last-three-balm", qty: 25 }] });
    eq(capped.status, 200, "An over-ask on a stocked product still checks out");
    eq(
      capped.sessionParams.get("line_items[0][quantity]"),
      "3",
      "Quantity is clamped to the stock actually on hand"
    );
  }

  /* ==========================================================
     Test 18 (H-8): one metadata group per gift-card LINE, carrying qty.
     ========================================================== */
  {
    const single = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          qty: 1,
          variant: "Preset $25",
          giftRecipientEmail: "friend@example.com"
        }
      ]
    });
    eq(
      single.sessionParams.get("metadata[gift_card_1_amount_cents]"),
      "2500",
      "A single card writes exactly the keys it always did"
    );
    eq(
      single.sessionParams.get("metadata[gift_card_1_qty]"),
      null,
      "qty is omitted for a single card (unchanged output)"
    );

    const many = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          qty: 6,
          variant: "Preset $25",
          giftRecipientEmail: "friend@example.com",
          giftSenderName: "Sam",
          giftMessage: "Enjoy!"
        }
      ]
    });
    eq(
      many.sessionParams.get("metadata[gift_card_1_qty]"),
      "6",
      "A 6-card line records its quantity in one metadata group"
    );
    eq(
      many.sessionParams.get("metadata[gift_card_2_amount_cents]"),
      null,
      "No per-unit metadata expansion (that is what blew the 50-key cap)"
    );
    eq(many.sessionParams.get("line_items[0][quantity]"), "6", "All 6 cards are still charged");

    // The recipient address is validated, not just truncated.
    const badEmail = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          qty: 1,
          variant: "Preset $25",
          giftRecipientEmail: "not-an-email"
        }
      ]
    });
    eq(badEmail.status, 400, "An unmailable gift recipient address is rejected at checkout");
    eq(
      badEmail.data.error,
      "Please enter a valid email address for your gift card recipient.",
      "Gift recipient rejection is a curated shopper-facing message"
    );

    const injected = await executeCheckout({
      items: [
        {
          id: "yallternative-gift-card",
          qty: 1,
          variant: "Preset $25",
          giftRecipientEmail: "friend@example.com\r\nBcc: attacker@evil.test"
        }
      ]
    });
    eq(injected.status, 400, "A header-injection attempt in the recipient address is rejected");
  }

  /* ==========================================================
     Test 19 (C-2a): the ephemeral gift-card coupon is single-use and its id
     is recorded so an abandoned session can be cleaned up. A cart that
     contains a gift card falls through to Stripe's own promo box instead.
     ========================================================== */
  {
    const applied = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }], gift_card_code: "YALL-CARD-CARD-CARD" },
      { cards: { "YALL-CARD-CARD-CARD": 5000 } }
    );
    eq(
      applied.couponParams.get("max_redemptions"),
      "1",
      "Ephemeral gift-card coupon is capped at a single redemption"
    );
    eq(
      applied.sessionParams.get("metadata[gift_card_ephemeral_coupon_id]"),
      "ephemeral_coupon_123",
      "Ephemeral coupon id is recorded so the webhook can clean it up"
    );

    const buyingACard = await executeCheckout(
      {
        items: [
          { id: "yallternative-gift-card", qty: 1, variant: "Preset $25" },
          { id: "lavender-soak", qty: 1 }
        ],
        gift_card_code: "YALL-CARD-CARD-CARD"
      },
      { cards: { "YALL-CARD-CARD-CARD": 5000 } }
    );
    eq(
      buyingACard.status,
      400,
      "Buying a card while redeeming another gift card is refused with 400 (not silently charged full price)"
    );
    eq(buyingACard.sessionParams, null, "No Stripe session is created for the refused combination");
    eq(
      buyingACard.couponParams,
      null,
      "No ephemeral coupon is minted when the cart itself contains a gift card"
    );

    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const untouched = await giftCardLedger(buyingACard.env, "YALL-CARD-CARD-CARD").getBalance();
    eq(untouched.balanceCents, 5000, "The refused pre-application held none of the card");

    /* Red team 2026-09-09: a promotion code on a cart holding the shop's
       own gift card is refused outright. Stripe applies a session discount
       to every line and the card is minted at face value, so a reusable
       10% code would buy $25 of stored value for $22.50, over and over. */
    const cardWithCode = await executeCheckout(
      {
        items: [{ id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }],
        discount_code: "WELCOME10"
      },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(cardWithCode.status, 400, "A promo code on a gift-card purchase is refused");
    eq(cardWithCode.sessionParams, null, "...before any session is created");
    eq(
      cardWithCode.data.promo,
      { code: "WELCOME10", applied: false, reason: "gift_card_purchase" },
      "...with a structured reason the drawer maps to its own sentence"
    );
    eq(cardWithCode.promoLookups.length, 0, "...and Stripe is never asked for the code");
  }

  /* ==========================================================
     Test 20 (H-8 guard): a metadata payload that would blow Stripe's 50-key
     cap is refused with a message the shopper can act on.
     ========================================================== */
  {
    const items = [];
    for (let i = 0; i < 12; i++) {
      items.push({
        id: "yallternative-gift-card",
        qty: 1,
        variant: "Preset $25",
        giftRecipientEmail: `friend${i}@example.com`,
        giftSenderName: "Sam",
        giftMessage: "Enjoy!"
      });
    }
    const res = await executeCheckout({ items });
    eq(res.status, 400, "An order whose metadata would exceed the cap is refused");
    eq(
      res.data.error,
      "Please split orders of more than 12 gift cards into separate checkouts.",
      "Metadata cap returns a curated shopper-facing message"
    );
  }

  /* ==========================================================
     Test 21: POST /api/order-summary -- settled totals for thank-you.html
     ========================================================== */
  {
    const worker = (await import("../workers/orders.js")).default;
    const SENSITIVE = {
      customer_details: { email: "shopper@example.com", name: "Pat Shopper" },
      customer_email: "shopper@example.com",
      shipping_details: { address: { line1: "1 Main St", postal_code: "29356" } },
      line_items: { data: [{ description: "Sleep Salve" }] },
      payment_intent: "pi_secret_123"
    };
    const sessions = {
      // Promo code typed on the Stripe page: $62 -> $55.80.
      cs_test_promo00001: {
        id: "cs_test_promo00001",
        created: 1767632400,
        amount_total: 5580,
        amount_subtotal: 6200,
        total_details: { amount_discount: 620 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: {},
        ...SENSITIVE
      },
      // Gift card covering the whole order: Stripe reports it as a discount,
      // the Worker recorded the gift-card portion in metadata.
      cs_test_giftcd00001: {
        id: "cs_test_giftcd00001",
        amount_total: 0,
        amount_subtotal: 6200,
        total_details: { amount_discount: 6200 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: {
          gift_card_redeemed_code: "YL-SECRET-CODE",
          gift_card_amount_applied_cents: "6200"
        },
        ...SENSITIVE
      },
      // Market pick-up: the Worker recorded the market, nothing ships.
      cs_test_pickup00001: {
        id: "cs_test_pickup00001",
        amount_total: 2800,
        amount_subtotal: 2800,
        total_details: { amount_discount: 0, amount_shipping: 0 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: { pickup_market: "Merry Little Market (Taylors, SC)" },
        customer_details: { email: "shopper@example.com", name: "Pat Shopper" }
      },
      // A gift card on its own: no address collected, no shipping charged.
      cs_test_digital0001: {
        id: "cs_test_digital0001",
        amount_total: 2500,
        amount_subtotal: 2500,
        total_details: { amount_discount: 0, amount_shipping: 0 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: {},
        customer_details: { email: "shopper@example.com", name: "Pat Shopper" }
      },
      // Abandoned on the Stripe page: exists, but no money was taken.
      cs_test_unpaid00001: {
        id: "cs_test_unpaid00001",
        amount_total: 6200,
        amount_subtotal: 6200,
        total_details: { amount_discount: 0 },
        currency: "usd",
        payment_status: "unpaid",
        status: "open",
        ...SENSITIVE
      },
      // Product-page Buy Now order carrying metadata.yl_checkout_source = "buy_now".
      cs_test_buynow00001: {
        id: "cs_test_buynow00001",
        amount_total: 2200,
        amount_subtotal: 1200,
        total_details: { amount_discount: 0 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: { yl_checkout_source: "buy_now" },
        ...SENSITIVE
      },
      // Session with unexpected yl_checkout_source value coerces to "cart".
      cs_test_badsrc00001: {
        id: "cs_test_badsrc00001",
        amount_total: 2200,
        amount_subtotal: 1200,
        total_details: { amount_discount: 0 },
        currency: "usd",
        payment_status: "paid",
        status: "complete",
        metadata: { yl_checkout_source: "tampered" },
        ...SENSITIVE
      }
    };
    const calls = [];
    const makeEnv = async (overrides) => {
      const env = await makeLedgerEnv();
      env.STRIPE_SECRET_KEY = "sk_test_mock";
      env.fetchImpl = async (url, init) => {
        calls.push({ url, init });
        if (url.includes("/checkout/sessions/cs_test_stripedown")) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: { message: "Stripe exploded: internal detail" } })
          };
        }
        const id = url.split("/checkout/sessions/")[1];
        const session = sessions[id];
        if (!session) {
          return {
            ok: false,
            status: 404,
            json: async () => ({ error: { message: "No such checkout.session" } })
          };
        }
        return { ok: true, status: 200, json: async () => session };
      };
      return Object.assign(env, overrides || {});
    };
    const post = (body, headers) =>
      new Request("https://yallternativeliving.com/api/order-summary", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com",
          ...(headers || {})
        },
        body: JSON.stringify(body)
      });

    // How the order reaches its buyer: one word, and never the market's name.
    {
      const env = await makeEnv();
      const pickup = await worker.fetch(post({ sessionId: "cs_test_pickup00001" }), env, {
        waitUntil: () => {}
      });
      eq(pickup.status, 200, "order-summary: pick-up session answers 200");
      const pickupData = await pickup.json();
      eq(pickupData.fulfillment, "pickup", "order-summary: a pick-up order says pickup");
      eq(
        JSON.stringify(pickupData).includes("Merry Little Market"),
        false,
        "order-summary: the market's name stays out of the payload"
      );
      const digital = await worker.fetch(post({ sessionId: "cs_test_digital0001" }), env, {
        waitUntil: () => {}
      });
      eq(digital.status, 200, "order-summary: digital session answers 200");
      eq(
        (await digital.json()).fulfillment,
        "digital",
        "order-summary: no address and no shipping charge is a digital order"
      );
      const buyNowSummary = await worker.fetch(post({ sessionId: "cs_test_buynow00001" }), env, {
        waitUntil: () => {}
      });
      eq(buyNowSummary.status, 200, "order-summary: buy_now session answers 200");
      eq(
        (await buyNowSummary.json()).checkoutSource,
        "buy_now",
        "order-summary: buy_now session returns checkoutSource buy_now"
      );
      const badSrcSummary = await worker.fetch(post({ sessionId: "cs_test_badsrc00001" }), env, {
        waitUntil: () => {}
      });
      eq(
        badSrcSummary.status,
        200,
        "order-summary: unknown yl_checkout_source session answers 200"
      );
      eq(
        (await badSrcSummary.json()).checkoutSource,
        "cart",
        "order-summary: unknown yl_checkout_source coerces to cart"
      );
    }

    // Happy path: promo code.
    {
      const env = await makeEnv();
      const res = await worker.fetch(post({ sessionId: "cs_test_promo00001" }), env, {
        waitUntil: () => {}
      });
      eq(res.status, 200, "order-summary: paid session answers 200");
      eq(res.headers.get("Cache-Control"), "no-store", "order-summary: response is no-store");
      const data = await res.json();
      eq(data.found, true, "order-summary: found: true");
      eq(data.amountTotalCents, 5580, "order-summary: settled total reflects the promo code");
      eq(data.createdAt, 1767632400, "order-summary: says when the order was placed");
      eq(data.amountDiscountCents, 620, "order-summary: discount amount reported");
      eq(data.giftCardAppliedCents, 0, "order-summary: no gift-card portion on a promo order");
      eq(data.paymentStatus, "paid", "order-summary: paymentStatus passed through, not defaulted");
      eq(data.status, "complete", "order-summary: status passed through, not defaulted");
      eq(data.fulfillment, "ship", "order-summary: an order with a shipping address ships");
      eq(
        data.checkoutSource,
        "cart",
        "order-summary: legacy session without yl_checkout_source defaults to cart"
      );
      const text = JSON.stringify(data);
      for (const needle of [
        "shopper@example.com",
        "Pat Shopper",
        "1 Main St",
        "Sleep Salve",
        "pi_secret",
        "29356"
      ]) {
        eq(text.includes(needle), false, `order-summary: never leaks "${needle}"`);
      }
      // The route must actually talk to Stripe the way stripe.js pins it.
      const call = calls[calls.length - 1];
      eq(call.init.method, "GET", "order-summary: reads the session with GET");
      eq(
        call.init.headers.Authorization,
        "Bearer sk_test_mock",
        "order-summary: sends the secret key"
      );
      eq(
        typeof call.init.headers["Stripe-Version"],
        "string",
        "order-summary: pins a Stripe-Version"
      );
      eq(
        call.url.includes("expand"),
        false,
        "order-summary: does not expand line items or payment intent"
      );
    }

    // Gift card: the amount is labelled, the code is not exposed.
    {
      const env = await makeEnv();
      const res = await worker.fetch(post({ sessionId: "cs_test_giftcd00001" }), env, {
        waitUntil: () => {}
      });
      const data = await res.json();
      eq(res.status, 200, "order-summary: gift-card session answers 200");
      eq(data.amountTotalCents, 0, "order-summary: $0.00 charged when the gift card covers it all");
      eq(
        data.amountDiscountCents,
        6200,
        "order-summary: Stripe's discount figure includes the gift card"
      );
      eq(data.giftCardAppliedCents, 6200, "order-summary: gift-card portion reported separately");
      eq(
        JSON.stringify(data).includes("YL-SECRET-CODE"),
        false,
        "order-summary: gift-card code never leaves the Worker"
      );
    }

    // Unpaid / abandoned session: indistinguishable from an unknown id.
    {
      const env = await makeEnv();
      const res = await worker.fetch(post({ sessionId: "cs_test_unpaid00001" }), env, {
        waitUntil: () => {}
      });
      const data = await res.json();
      eq(res.status, 404, "order-summary: unpaid session is not_found");
      eq(data.found, false, "order-summary: unpaid session found: false");
      eq(data.error, "not_found", "order-summary: unpaid uses the same error as unknown");
      eq(data.amountTotalCents, undefined, "order-summary: unpaid session exposes no totals");
    }

    // Unknown id at Stripe.
    {
      const env = await makeEnv();
      const res = await worker.fetch(post({ sessionId: "cs_test_nope00000001" }), env, {
        waitUntil: () => {}
      });
      eq(res.status, 404, "order-summary: unknown session answers 404");
      eq((await res.json()).error, "not_found", "order-summary: unknown session is not_found");
    }

    // Malformed id never reaches Stripe.
    {
      const env = await makeEnv();
      const before = calls.length;
      const res = await worker.fetch(post({ sessionId: "hello" }), env, { waitUntil: () => {} });
      eq(res.status, 400, "order-summary: malformed id answers 400");
      eq(
        (await res.json()).error,
        "invalid_session_id",
        "order-summary: malformed id is invalid_session_id"
      );
      eq(calls.length, before, "order-summary: malformed id costs no Stripe request");
    }

    // Stripe failure is internal: generic 500, no Stripe string.
    {
      const env = await makeEnv();
      const silent = console.error;
      console.error = () => {};
      let res;
      try {
        res = await worker.fetch(post({ sessionId: "cs_test_stripedown001" }), env, {
          waitUntil: () => {}
        });
      } finally {
        console.error = silent;
      }
      eq(res.status, 500, "order-summary: Stripe 5xx surfaces as 500, not not_found");
      const body = await res.text();
      eq(
        body.includes("Stripe exploded"),
        false,
        "order-summary: raw Stripe error never reaches the shopper"
      );
    }

    // Missing key is an internal failure too.
    {
      const env = await makeEnv({ STRIPE_SECRET_KEY: "" });
      const silent = console.error;
      console.error = () => {};
      let res;
      try {
        res = await worker.fetch(post({ sessionId: "cs_test_promo00001" }), env, {
          waitUntil: () => {}
        });
      } finally {
        console.error = silent;
      }
      eq(res.status, 500, "order-summary: missing STRIPE_SECRET_KEY answers 500");
    }

    // GET is not a thing on this Worker, order-summary included.
    {
      const env = await makeEnv();
      const res = await worker.fetch(
        new Request(
          "https://yallternativeliving.com/api/order-summary?sessionId=cs_test_promo00001",
          {
            method: "GET",
            headers: { Origin: "https://yallternativeliving.com" }
          }
        ),
        env,
        { waitUntil: () => {} }
      );
      eq(res.status, 405, "order-summary: GET answers 405 like every other route");
    }

    // Same-origin fetch sends no Origin header; that must still work.
    {
      const env = await makeEnv();
      const req = new Request("https://yallternativeliving.com/api/order-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "cs_test_promo00001" })
      });
      const res = await worker.fetch(req, env, { waitUntil: () => {} });
      eq(res.status, 200, "order-summary: request without an Origin header is served");
    }

    // Cross-site origin is refused before any Stripe call.
    {
      const env = await makeEnv();
      const before = calls.length;
      const res = await worker.fetch(
        post({ sessionId: "cs_test_promo00001" }, { Origin: "https://evil.example" }),
        env,
        { waitUntil: () => {} }
      );
      eq(res.status, 403, "order-summary: foreign origin is forbidden");
      eq(calls.length, before, "order-summary: foreign origin costs no Stripe request");
    }
  }

  /* ---- Gift sets that contain a variant product (live audit C1) --------
     A set is one Stripe line item, so if its members' sizes/scents are not
     validated and recorded here they exist nowhere on the order at all. */
  {
    // Missing choice -> refused, with a message the drawer can show.
    const missing = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1 }]
    });
    eq(missing.status, 400, "gift set with no member choice is refused");
    assert(
      /choose a size/i.test(missing.data.error || ""),
      "gift set refusal names the choice that is missing"
    );
    eq(missing.sessionParams, null, "refused gift set never reaches Stripe");

    // Unknown label -> refused (no silent fallback to the base option).
    const unknown = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "3oz" } }]
    });
    eq(unknown.status, 400, "gift set with an unknown member size is refused");

    // Sold-out label -> refused, exactly as a standalone product would be.
    const soldOut = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "4oz" } }]
    });
    eq(soldOut.status, 400, "gift set with a sold-out member size is refused");
    assert(
      /sold out/i.test(soldOut.data.error || ""),
      "sold-out gift-set refusal says the option is sold out"
    );

    // A choice naming a product that is not in the set at all.
    const foreign = await executeCheckout({
      items: [
        {
          id: "bundle-variant-set",
          qty: 1,
          bundleVariants: { "frankincense-salve": "2oz", "last-three-balm": "2oz" }
        }
      ]
    });
    eq(foreign.status, 400, "gift set rejects a choice for a product it does not contain");

    // Happy path: priced from the members, choice on the line and in metadata.
    const ok = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "2oz" } }]
    });
    eq(ok.status, 200, "gift set with every choice made checks out");
    eq(
      ok.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "3419",
      "gift set is priced from its members at the bundle discount ($37.99 - 10%)"
    );
    eq(
      ok.sessionParams.get("line_items[0][price_data][product_data][name]"),
      "Variant Duo Set",
      "gift set line keeps the set name"
    );
    eq(
      ok.sessionParams.get("line_items[0][price_data][product_data][description]"),
      "Frankincense Salve — Size: 2oz",
      "gift set line description carries the chosen member option"
    );
    eq(
      ok.sessionParams.get("metadata[gift_set_1]"),
      "Variant Duo Set: Frankincense Salve — Size: 2oz",
      "gift set choices are recorded in session metadata for fulfilment"
    );

    // The catalog's spelling wins over the client's: "  2OZ " is the 2oz option.
    const sloppy = await executeCheckout({
      items: [
        { id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "  2OZ " } }
      ]
    });
    eq(sloppy.status, 200, "gift set tolerates case/whitespace on a member label");
    eq(
      sloppy.sessionParams.get("line_items[0][price_data][product_data][description]"),
      "Frankincense Salve — Size: 2oz",
      "gift set line description uses the catalog's label, not the client's"
    );

    // A cheaper member option moves the set price by the same proportion.
    const smaller = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "1oz" } }]
    });
    eq(smaller.status, 200, "gift set accepts a cheaper member option");
    eq(
      smaller.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "2879",
      "member priceDelta moves the gift-set price before the discount"
    );

    // A set whose members have no options at all still needs no choices.
    const plain = await executeCheckout({ items: [{ id: "bundle-plain-set", qty: 1 }] });
    eq(plain.status, 200, "gift set with no variant members still checks out bare");
    eq(
      plain.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "2430",
      "gift set with no variant members is priced from its members"
    );
    eq(
      plain.sessionParams.get("line_items[0][price_data][product_data][description]"),
      null,
      "gift set with nothing to choose gets no line description"
    );
  }

  /* Stripe Checkout locale.
     The shop can be read in nine languages, but Checkout used to render from
     Accept-Language, so a shopper browsing in Japanese could be handed an
     English payment page at the one step where confusion costs the order.
     cart.js now sends the language it is displaying and the Worker forwards it
     as Stripe's `locale`. Two things have to stay true: a real code reaches
     Stripe, and anything else is DROPPED rather than passed through -- `locale`
     is an enum, and Stripe rejects the entire session for an unknown value. */
  {
    /* Site code -> what Stripe must be sent. Two of the nine differ: es.json
       is Latin American Spanish written for readers in the US and pt.json is
       Brazilian, so bare `es` (peninsular) and `pt` (European) would hand the
       shopper a payment page in the wrong variety of their own language. */
    const supported = {
      en: "en",
      es: "es-419",
      de: "de",
      fr: "fr",
      ja: "ja",
      zh: "zh",
      vi: "vi",
      ko: "ko",
      pt: "pt-BR"
    };
    for (const [code, sent] of Object.entries(supported)) {
      const result = await executeCheckout({
        items: [{ id: "lavender-soak", qty: 1 }],
        locale: code
      });
      eq(result.status, 200, `locale ${code}: checkout returns HTTP 200`);
      eq(result.sessionParams.get("locale"), sent, `locale ${code}: sent to Stripe as ${sent}`);
    }

    /* Every value the map can emit has to be one Stripe actually accepts --
       the enum is checked server-side and an unknown value fails the whole
       session, which is the one error this shop cannot afford to discover in
       production. List transcribed from the Checkout Session API reference. */
    const STRIPE_LOCALE_ENUM = new Set([
      "auto",
      "bg",
      "cs",
      "da",
      "de",
      "el",
      "en",
      "en-GB",
      "es",
      "es-419",
      "et",
      "fi",
      "fil",
      "fr",
      "fr-CA",
      "hr",
      "hu",
      "id",
      "it",
      "ja",
      "ko",
      "lt",
      "lv",
      "ms",
      "mt",
      "nb",
      "nl",
      "pl",
      "pt",
      "pt-BR",
      "ro",
      "ru",
      "sk",
      "sl",
      "sv",
      "th",
      "tr",
      "vi",
      "zh",
      "zh-HK",
      "zh-TW"
    ]);
    for (const sent of Object.values(supported)) {
      assert(STRIPE_LOCALE_ENUM.has(sent), `${sent} is a value Stripe Checkout accepts for locale`);
    }

    const upper = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      locale: "JA"
    });
    eq(upper.sessionParams.get("locale"), "ja", "locale JA: normalised to lower case");

    const padded = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      locale: "  fr  "
    });
    eq(padded.sessionParams.get("locale"), "fr", "locale with surrounding space is trimmed");

    /* Stripe's own spellings are NOT accepted as input: the allow-list is the
       site's codes, and the es-419/pt-BR mapping happens on the way out. A
       client sending "pt-BR" is not one of ours. */
    const rejected = ["es-MX", "pt-BR", "klingon", "", "../../etc/passwd", "en;drop"];
    for (const bad of rejected) {
      const result = await executeCheckout({
        items: [{ id: "lavender-soak", qty: 1 }],
        locale: bad
      });
      eq(result.status, 200, `locale ${JSON.stringify(bad)}: checkout still succeeds`);
      eq(
        result.sessionParams.get("locale"),
        null,
        `locale ${JSON.stringify(bad)}: not forwarded to Stripe`
      );
    }

    for (const bad of [42, true, null, { code: "es" }, ["es"]]) {
      const result = await executeCheckout({
        items: [{ id: "lavender-soak", qty: 1 }],
        locale: bad
      });
      eq(
        result.sessionParams.get("locale"),
        null,
        `non-string locale ${JSON.stringify(bad)}: not forwarded to Stripe`
      );
    }

    const absent = await executeCheckout({ items: [{ id: "lavender-soak", qty: 1 }] });
    eq(
      absent.sessionParams.get("locale"),
      null,
      "no locale sent: Stripe is left on its own browser-locale default"
    );

    /* The Worker's own JSON errors are consumed and displayed by cart.js, so
       they stay English no matter what locale the session is rendered in --
       translating them here would put shop copy in two places at once. */
    const emptyCart = await executeCheckout({ items: [], locale: "ja" });
    eq(emptyCart.status, 400, "empty cart under a ja locale is still a 400");
    eq(
      emptyCart.data.error,
      "Cart is empty or invalid.",
      "Worker error strings stay English regardless of the checkout locale"
    );
  }

  /* ==========================================================================
     Audit 2026-09-08 §4, money path (lower severity)
     ========================================================================== */

  /* ---- 1. A set or box is only as available as its members ---------------
     Only the bundle's OWN inStock used to be checked; a member that was sold
     out, out of tracked stock, or not yet released could still be sold inside
     a set or a build-your-own box. Each is now refused the way the member
     would be on its own line, naming the member. */
  {
    const soldOut = await executeCheckout({
      items: [{ id: "bundle-sold-out-member-set", qty: 1 }]
    });
    eq(soldOut.status, 400, "a set with an inStock === false member is refused");
    eq(
      soldOut.data.error,
      "Sold out: Sold Out Soak, so the Sold Out Member Set can't be made up right now.",
      "...naming the sold-out member and the set"
    );
    eq(soldOut.sessionParams, null, "the refused set never reaches Stripe");

    const zero = await executeCheckout({ items: [{ id: "bundle-zero-stock-member-set", qty: 1 }] });
    eq(zero.status, 400, "a set with a member whose tracked stock is 0 is refused");
    eq(
      zero.data.error,
      "Sold out: Stock Zero Salve, so the Zero Stock Member Set can't be made up right now.",
      "...naming the member that is out of stock"
    );

    const soon = await executeCheckout({
      items: [{ id: "bundle-coming-soon-member-set", qty: 1 }]
    });
    eq(soon.status, 400, "a set with a comingSoon member is refused");
    eq(
      soon.data.error,
      "Not available yet: Coming Soon Botanical Oil, so the Coming Soon Member Set can't be made up right now.",
      "...naming the unreleased member"
    );

    // Control: a set whose members are all on sale still checks out at the
    // member-derived price, so the guard is not refusing everything.
    const fine = await executeCheckout({ items: [{ id: "bundle-plain-set", qty: 1 }] });
    eq(fine.status, 200, "a set whose members are all available still checks out");
    eq(
      fine.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "2430",
      "...at the member-derived bundle price ($18 + $9, less 10%)"
    );

    // The same three fields guard a build-your-own box.
    const box = (ids) =>
      executeCheckout({ items: [{ id: "custom-box", qty: 1, boxProductIds: ids }] });

    const boxSoldOut = await box(["lavender-soak", "frankincense-salve", "sold-out-soak"]);
    eq(boxSoldOut.status, 400, "a box holding an inStock === false product is refused");
    eq(boxSoldOut.data.error, "Sold out: Sold Out Soak", "...naming the sold-out product");
    eq(boxSoldOut.sessionParams, null, "the refused box never reaches Stripe");

    const boxZero = await box(["lavender-soak", "frankincense-salve", "stock-zero-salve"]);
    eq(boxZero.status, 400, "a box holding a product with tracked stock 0 is refused");
    eq(boxZero.data.error, "Sold out: Stock Zero Salve", "...naming the out-of-stock product");

    const boxSoon = await box(["lavender-soak", "frankincense-salve", "coming-soon-oil"]);
    eq(boxSoon.status, 400, "a box holding a comingSoon product is still refused");
    eq(
      boxSoon.data.error,
      "Not available yet: Coming Soon Botanical Oil",
      "...naming the unreleased product"
    );

    const boxFine = await executeCheckout({
      items: [
        {
          id: "custom-box",
          qty: 1,
          boxProductIds: ["lavender-soak", "frankincense-salve", "last-three-balm"],
          bundleVariants: { "frankincense-salve": "2oz" }
        }
      ]
    });
    eq(boxFine.status, 200, "a box of available products still checks out");
    eq(
      boxFine.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "4229",
      "...priced from the real product prices less the box discount ($46.99 - 10%)"
    );

    /* A box member sold in sizes records the size on the order and folds its
       catalog priceDelta into the box subtotal before the box discount. */
    assert(
      !/[(—]/.test(String(boxFine.sessionParams.get("metadata[custom_box_1]"))) &&
        String(boxFine.sessionParams.get("metadata[custom_box_1]")).split(", ").length === 3,
      "the box contents stay a plain list of three names, which order-digest.js splits on commas"
    );
    eq(
      boxFine.sessionParams.get("metadata[custom_box_1_choices]"),
      "Frankincense Salve — Size: 2oz",
      "...and the size each sized member ships in is recorded beside it"
    );
    assert(
      String(
        boxFine.sessionParams.get("line_items[0][price_data][product_data][description]")
      ).includes("Frankincense Salve — Size: 2oz"),
      "...and on the Stripe line, so it is on the receipt"
    );
    const boxPicked = (bundleVariants) =>
      executeCheckout({
        items: [
          {
            id: "custom-box",
            qty: 1,
            boxProductIds: ["lavender-soak", "frankincense-salve", "last-three-balm"],
            bundleVariants
          }
        ]
      });
    const boxMissing = await boxPicked(undefined);
    eq(boxMissing.status, 400, "a box missing a required size choice is refused");
    const boxSmaller = await boxPicked({ "frankincense-salve": "1oz" });
    eq(boxSmaller.status, 200, "a box naming the 1oz (-$6) size checks out");
    eq(
      boxSmaller.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "3689",
      "...applying the 10% box discount to the -$6 adjusted subtotal ($40.99 - 10%)"
    );
    eq(
      boxSmaller.sessionParams.get("metadata[custom_box_1_choices]"),
      "Frankincense Salve — Size: 1oz",
      "...and records the 1oz size in metadata"
    );
    const boxSoldOutVariant = await boxPicked({ "frankincense-salve": "4oz" });
    eq(boxSoldOutVariant.status, 400, "a box naming a sold-out size is refused");
    eq(boxSoldOutVariant.sessionParams, null, "...before Stripe is called");
    const boxUnknown = await boxPicked({ "frankincense-salve": "8oz" });
    eq(boxUnknown.status, 400, "a box naming an unknown size is refused");
    eq(
      boxUnknown.data.error,
      "That size of the Frankincense Salve can't go in a box.",
      "...saying which member"
    );
    eq(boxUnknown.sessionParams, null, "...before Stripe is called");
    const boxStray = await boxPicked({ "lavender-soak": "Large" });
    eq(boxStray.status, 400, "a pick for a member with no options is a tampered payload");
  }

  /* ---- 1a. Never a smaller order than the cart showed (2026-12-11) ---- */
  {
    const items = [
      { id: "lavender-soak", qty: 1 },
      { id: "last-three-balm", qty: 5 }
    ];
    const told = await executeCheckout({ items, exactQuantities: true });
    eq(told.status, 400, "asking for 5 of the last 3 is refused, not quietly cut to 3");
    eq(told.sessionParams, null, "...before Stripe is called");
    eq(
      told.data.shortened,
      [{ line: 1, id: "last-three-balm", qty: 3 }],
      "...naming the line in the cart and what is left"
    );
    assert(/^Only 3 left of /.test(told.data.error), "...and saying so in words");
    const split = await executeCheckout({
      items: [
        { id: "last-three-balm", qty: 2 },
        { id: "last-three-balm", qty: 2 }
      ],
      exactQuantities: true
    });
    eq(
      split.data.shortened,
      [{ line: 1, id: "last-three-balm", qty: 1 }],
      "two lines of one product share what is left; only the short one is named"
    );
    const fits = await executeCheckout({
      items: [{ id: "last-three-balm", qty: 3 }],
      exactQuantities: true
    });
    eq(fits.status, 200, "exactly what is left still sells");
    const older = await executeCheckout({ items });
    eq(older.status, 200, "a drawer cached before the flag still checks out");
    eq(older.sessionParams.get("line_items[1][quantity]"), "3", "...with the 3 there are");
    const gone = await executeCheckout({
      items: [{ id: "stock-zero-salve", qty: 2 }],
      exactQuantities: true
    });
    eq(gone.data.shortened, undefined, "a sold-out line is not 'shortened'");
    eq(gone.data.unavailable[0].reason, "sold_out", "...it is still named for removal");
  }

  /* ---- 1b. Every availability refusal also says WHICH line, structurally ---
     The human `error` stays exactly as it was; `unavailable` rides beside it
     so the cart drawer can remove the line it names and let the shopper
     click Checkout again (assets/js/cart.js dropUnavailableLines). */
  {
    const soon = await executeCheckout({ items: [{ id: "coming-soon-oil", qty: 1 }] });
    eq(
      soon.data.unavailable,
      [{ id: "coming-soon-oil", reason: "coming_soon" }],
      "a comingSoon product names itself with reason coming_soon"
    );
    eq(
      soon.data.error,
      "Not available yet: Coming Soon Botanical Oil",
      "...and the human message is unchanged beside it"
    );

    const gone = await executeCheckout({ items: [{ id: "sold-out-soak", qty: 1 }] });
    eq(
      gone.data.unavailable,
      [{ id: "sold-out-soak", reason: "sold_out" }],
      "an inStock === false product names itself with reason sold_out"
    );
    eq(gone.data.error, "Sold out: Sold Out Soak", "...message unchanged");

    const zero = await executeCheckout({ items: [{ id: "stock-zero-salve", qty: 1 }] });
    eq(
      zero.data.unavailable,
      [{ id: "stock-zero-salve", reason: "sold_out" }],
      "a product whose tracked stock is 0 names itself with reason sold_out"
    );

    const variant = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: " 4OZ " }]
    });
    eq(variant.status, 400, "a sold-out option is still refused");
    eq(
      variant.data.unavailable,
      [{ id: "frankincense-salve", variant: "4oz", reason: "sold_out" }],
      "a sold-out option names the line AND the option, in the catalog's spelling"
    );
    eq(
      variant.data.error,
      "Product not purchasable: frankincense-salve",
      "...while the human message stays the one the challenger suite pins"
    );

    const unknownVariant = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 1, variant: "24 oz " }]
    });
    eq(unknownVariant.status, 400, "an unknown option is still refused");
    eq(
      unknownVariant.data.unavailable,
      undefined,
      "...but an unknown option is not an availability refusal: no line is named for removal"
    );

    const setChoice = await executeCheckout({
      items: [{ id: "bundle-variant-set", qty: 1, bundleVariants: { "frankincense-salve": "4oz" } }]
    });
    eq(
      setChoice.data.unavailable,
      [
        {
          id: "bundle-variant-set",
          variant: "4oz",
          reason: "sold_out",
          member: "frankincense-salve"
        }
      ],
      "a sold-out member option names the set line as sent, the option, and the member"
    );

    const setMember = await executeCheckout({
      items: [{ id: "bundle-sold-out-member-set", qty: 1 }]
    });
    eq(
      setMember.data.unavailable,
      [{ id: "bundle-sold-out-member-set", reason: "member_unavailable", member: "sold-out-soak" }],
      "an unavailable member names the set line as sent and the member"
    );
    eq(
      setMember.data.error,
      "Sold out: Sold Out Soak, so the Sold Out Member Set can't be made up right now.",
      "...message unchanged"
    );

    const setSoon = await executeCheckout({
      items: [{ id: "bundle-coming-soon-member-set", qty: 1 }]
    });
    eq(
      setSoon.data.unavailable,
      [
        {
          id: "bundle-coming-soon-member-set",
          reason: "member_unavailable",
          member: "coming-soon-oil"
        }
      ],
      "a coming-soon member is member_unavailable too"
    );

    const box = await executeCheckout({
      items: [
        {
          id: "custom-box",
          qty: 1,
          boxProductIds: ["lavender-soak", "frankincense-salve", "stock-zero-salve"]
        }
      ]
    });
    eq(
      box.data.unavailable,
      [{ id: "custom-box", reason: "member_unavailable", member: "stock-zero-salve" }],
      "a box names the box line and the member that cannot go in it"
    );

    const missingChoice = await executeCheckout({ items: [{ id: "bundle-variant-set", qty: 1 }] });
    eq(
      missingChoice.data.unavailable,
      undefined,
      "a set refused for a MISSING choice names nothing: the shopper picks, not removes"
    );
    const unknownProduct = await executeCheckout({ items: [{ id: "no-such-thing", qty: 1 }] });
    eq(
      unknownProduct.data.unavailable,
      undefined,
      "an unknown product id is not an availability refusal either"
    );
    eq(
      Object.keys(gone.data).sort(),
      ["error", "errorCode", "errorParams", "unavailable"],
      "the refusal body is exactly error + errorCode + errorParams + unavailable, nothing else leaks"
    );
  }

  /* ---- 3. Volume tiers count what will ship, not what was asked for -------
     The multi-buy count used the client qty; the line's qty was capped to
     tracked stock afterwards. qty 2 of a stock-1 salve therefore unlocked the
     "2+ for $15" price on the single unit that shipped. */
  {
    const overAsk = await executeCheckout({ items: [{ id: "last-one-salve", qty: 2 }] });
    eq(overAsk.status, 200, "qty 2 of a stock-1 salve still checks out");
    eq(
      overAsk.sessionParams.get("line_items[0][quantity]"),
      "1",
      "...clamped to the one unit on hand"
    );
    eq(
      overAsk.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "1900",
      "...at the single-unit price: one unit does not unlock the 2+ tier"
    );

    // Two units that WILL ship, across two lines, still earn the tier: the
    // cap counts stock, it does not exclude tracked products from the rule.
    const pair = await executeCheckout({
      items: [
        { id: "last-one-salve", qty: 2 },
        { id: "frankincense-salve", qty: 1, variant: "2oz" }
      ]
    });
    eq(pair.status, 200, "a stock-1 salve plus another 2oz salve checks out");
    eq(
      pair.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "1500",
      "two units that actually ship unlock the multi-buy price on the capped line"
    );
    eq(
      pair.sessionParams.get("line_items[1][price_data][unit_amount]"),
      "1500",
      "...and on the other line"
    );
    eq(pair.sessionParams.get("line_items[0][quantity]"), "1", "the capped line still ships 1");

    // Untracked stock: nothing changes, the tier counts the full qty.
    const plain = await executeCheckout({
      items: [{ id: "frankincense-salve", qty: 2, variant: "2oz" }]
    });
    eq(
      plain.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "1500",
      "qty 2 of a salve with stock to spare still gets the multi-buy price"
    );
    eq(plain.sessionParams.get("line_items[0][quantity]"), "2", "...on both units");
  }

  /* ---- 4. The unwind after a ledger refusal survives a failed expire -----
     deleteCoupon then expireSession; if the expire fails the session stayed
     payable with a live coupon and nothing said so. Now: expire is retried
     once, the coupon is never re-minted, and a session that still will not
     expire is logged at error level with both ids. */
  {
    const race = (expireResults) =>
      executeCheckout(
        {
          items: [{ id: "lavender-soak", qty: 1 }],
          gift_card_code: "YALL-RACE-RACE-RACE"
        },
        {
          cards: { "YALL-RACE-RACE-RACE": 500 },
          expireResults,
          beforeReserve: async (env) => {
            const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
            await giftCardLedger(env, "YALL-RACE-RACE-RACE").reserve({
              sessionId: "cs_other_tab",
              cents: 500
            });
          }
        }
      );

    const captureErrors = async (fn) => {
      const errors = [];
      const original = console.error;
      console.error = (...args) => errors.push(args.map(String).join(" "));
      try {
        return { result: await fn(), errors };
      } finally {
        console.error = original;
      }
    };

    // First expire refused, retry succeeds.
    const retried = await captureErrors(() => race([false, true]));
    eq(retried.result.status, 409, "expire refused once: the shopper still gets the 409");
    eq(retried.result.expiredSessions.length, 2, "...expireSession was tried a second time");
    eq(
      retried.result.deletedCoupons,
      ["ephemeral_coupon_123"],
      "...the coupon was deleted before the expiry attempts"
    );
    eq(retried.result.couponMints, 1, "...and never minted again");
    eq(
      retried.errors.filter((e) => /unwind incomplete/.test(e)).length,
      0,
      "a retry that succeeds is not logged as an incomplete unwind"
    );

    // The request itself dies, then the retry succeeds.
    const threw = await captureErrors(() => race(["throw", true]));
    eq(threw.result.status, 409, "expire request that throws: still a 409, not a 500");
    eq(threw.result.expiredSessions.length, 2, "...and the expiry was retried after the throw");
    eq(threw.result.deletedCoupons, ["ephemeral_coupon_123"], "...with the coupon still deleted");

    // Both attempts fail: findable in the logs, with both ids.
    const stuck = await captureErrors(() => race([false, false]));
    eq(stuck.result.status, 409, "expire refused twice: the shopper still gets the 409");
    eq(stuck.result.expiredSessions.length, 2, "...exactly two attempts, no infinite retry");
    eq(stuck.result.deletedCoupons, ["ephemeral_coupon_123"], "...the coupon delete stands");
    eq(stuck.result.couponMints, 1, "...and the coupon was not re-minted");
    const incomplete = stuck.errors.find((e) => /unwind incomplete/.test(e));
    assert(incomplete, "a session that will not expire is logged at error level");
    assert(
      incomplete && incomplete.includes("cs_test_mock_session"),
      "...with the session id, so it can be expired by hand"
    );
    assert(
      incomplete && incomplete.includes("ephemeral_coupon_123"),
      "...and the coupon id, so it can be checked too"
    );
    assert(
      incomplete && /NOT expired after 2 attempts/.test(incomplete),
      "...saying the session is the part that is still live"
    );
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const after = await giftCardLedger(stuck.result.env, "YALL-RACE-RACE-RACE").getBalance();
    eq(after.pendingCents, 500, "only the winning session holds the money");
    eq(after.balanceCents, 0, "the card was not debited twice");
  }

  /* ==========================================================================
     2026-09-09 audit: tracked stock is per PRODUCT, lines are per option and a
     box holds several products, so a per-line cap oversold. One allocation
     across the whole cart, in cart order.
     ========================================================================== */
  {
    // frankincense-salve has stock 8. Two size lines asking 6 each used to
    // ship 12; the second line now gets what is left.
    const twoSizes = await executeCheckout({
      items: [
        { id: "frankincense-salve", qty: 6, variant: "2oz" },
        { id: "frankincense-salve", qty: 6, variant: "1oz" }
      ]
    });
    eq(twoSizes.status, 200, "two option lines of one stocked product check out");
    eq(twoSizes.sessionParams.get("line_items[0][quantity]"), "6", "first line takes 6 of 8");
    eq(twoSizes.sessionParams.get("line_items[1][quantity]"), "2", "second line gets the 2 left");

    // A second line that finds nothing left is refused BY NAME, structurally,
    // so the drawer drops that line rather than the whole cart.
    const nothingLeft = await executeCheckout({
      items: [
        { id: "last-three-balm", qty: 3 },
        { id: "lavender-soak", qty: 1 },
        { id: "last-three-balm", qty: 1 }
      ]
    });
    eq(nothingLeft.status, 400, "a duplicate line with no stock left is refused");
    eq(nothingLeft.data.error, "Sold out: Last Three Balm", "...naming the product");
    eq(
      nothingLeft.data.unavailable,
      [{ id: "last-three-balm", reason: "sold_out" }],
      "...and identifying the line structurally"
    );
    eq(nothingLeft.sessionParams, null, "...before anything reaches Stripe");

    // The volume tier counts the ALLOCATED units, same as the lines.
    const tier = await executeCheckout({
      items: [
        { id: "last-one-salve", qty: 1 },
        { id: "last-one-salve", qty: 1 }
      ]
    });
    eq(tier.status, 400, "the second unit of a stock-1 salve is refused");
    eq(tier.data.unavailable, [{ id: "last-one-salve", reason: "sold_out" }], "...by name");

    // Boxes: capped by the scarcest tracked content, and they consume it.
    const fiveBoxes = await executeCheckout({
      items: [
        {
          id: "custom-box",
          qty: 5,
          boxProductIds: ["lavender-soak", "frankincense-salve", "last-one-salve"],
          bundleVariants: { "frankincense-salve": "2oz" }
        }
      ]
    });
    eq(fiveBoxes.status, 200, "five boxes holding a stock-1 product still check out");
    eq(fiveBoxes.sessionParams.get("line_items[0][quantity]"), "1", "...as ONE box");

    const boxAfterLine = await executeCheckout({
      items: [
        { id: "last-three-balm", qty: 2 },
        {
          id: "custom-box",
          qty: 3,
          boxProductIds: ["lavender-soak", "frankincense-salve", "last-three-balm"],
          bundleVariants: { "frankincense-salve": "2oz" }
        }
      ]
    });
    eq(boxAfterLine.status, 200, "a box after a line of the same product checks out");
    eq(boxAfterLine.sessionParams.get("line_items[0][quantity]"), "2", "the line keeps its 2");
    eq(boxAfterLine.sessionParams.get("line_items[1][quantity]"), "1", "the box gets the 1 left");

    const boxNothingLeft = await executeCheckout({
      items: [
        { id: "last-one-salve", qty: 1 },
        {
          id: "custom-box",
          qty: 1,
          boxProductIds: ["lavender-soak", "frankincense-salve", "last-one-salve"],
          bundleVariants: { "frankincense-salve": "2oz" }
        }
      ]
    });
    eq(boxNothingLeft.status, 400, "a box whose content was taken by an earlier line is refused");
    eq(boxNothingLeft.data.error, "Sold out: Last One 2oz Salve", "...naming the content");
    eq(
      boxNothingLeft.data.unavailable,
      [{ id: "custom-box", reason: "member_unavailable", member: "last-one-salve" }],
      "...and the box line, structurally"
    );

    // Twice in one box = two units per box.
    const doubled = await executeCheckout({
      items: [
        {
          id: "custom-box",
          qty: 4,
          boxProductIds: ["lavender-soak", "last-three-balm", "last-three-balm"]
        }
      ]
    });
    eq(doubled.status, 200, "a box listing a product twice checks out");
    eq(
      doubled.sessionParams.get("line_items[0][quantity]"),
      "1",
      "...capped at floor(3 / 2) boxes"
    );

    // Untracked stock is unchanged: no cap at all.
    const untracked = await executeCheckout({
      items: [
        { id: "lavender-soak", qty: 40 },
        { id: "lavender-soak", qty: 40 }
      ]
    });
    eq(untracked.status, 200, "untracked products are not capped");
    eq(untracked.sessionParams.get("line_items[1][quantity]"), "40", "...on any line");
  }

  /* ==========================================================================
     2026-09-09 audit: a gift card amount is parsed, never clamped.
     ========================================================================== */
  {
    const okCard = await executeCheckout({
      items: [{ id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }]
    });
    eq(okCard.status, 200, "a well-formed preset inside the range sells");
    eq(
      okCard.sessionParams.get("line_items[0][price_data][unit_amount]"),
      "2500",
      "...at its amount"
    );

    for (const label of ["Preset $999", "Preset $5", "Preset $abc", "", "25", "Preset $25.001"]) {
      const bad = await executeCheckout({
        items: [{ id: "yallternative-gift-card", qty: 1, variant: label }]
      });
      eq(bad.status, 400, `gift card label ${JSON.stringify(label)} is refused, not clamped`);
      eq(
        bad.data.error,
        "Product not purchasable: yallternative-gift-card",
        "...as not purchasable"
      );
      eq(bad.sessionParams, null, "...before Stripe");
    }
  }

  /* ==========================================================================
     2026-09-09 audit: /checkout is rate limited per client like every other
     public route, and fails open without a limiter backend.
     ========================================================================== */
  {
    const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
    const limiterEnv = { RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter) };
    const ip = "203.0.113.77";
    const cart = { items: [{ id: "lavender-soak", qty: 1 }] };
    let lastStatus = null;
    for (let i = 0; i < checkoutInternals.CHECKOUT_RATE_LIMIT.limit; i++) {
      const r = await executeCheckout(cart, {
        env: limiterEnv,
        headers: { "X-Forwarded-For": ip }
      });
      lastStatus = r.status;
    }
    eq(lastStatus, 200, "checkouts up to the limit succeed");
    const over = await executeCheckout(cart, {
      env: limiterEnv,
      headers: { "X-Forwarded-For": ip }
    });
    eq(over.status, 429, "one more in the same minute is rate limited");
    eq(
      over.data.error,
      "Too many checkout attempts. Please wait a minute and try again.",
      "...with shopper-safe copy"
    );
    eq(over.sessionParams, null, "...and never reaches Stripe");
    const other = await executeCheckout(cart, {
      env: limiterEnv,
      headers: { "X-Forwarded-For": "198.51.100.9" }
    });
    eq(other.status, 200, "another client is not affected");
    // Spoof attempt: CF-Connecting-IP takes precedence over spoofed X-Forwarded-For.
    const spoof = await executeCheckout(cart, {
      env: limiterEnv,
      headers: {
        "CF-Connecting-IP": ip,
        "X-Forwarded-For": `10.0.0.${Math.floor(Math.random() * 250)}, 198.51.100.250`
      }
    });
    eq(spoof.status, 429, "spoofed X-Forwarded-For cannot escape CF-Connecting-IP bucket");
    const open = await executeCheckout(cart, { headers: { "X-Forwarded-For": ip } });
    eq(open.status, 200, "with no limiter backend, checkout fails open");
  }

  /* ---- The inventory ledger sits between the catalog and the cart ---------
     With STATE_DB bound, the tracked `stock` in products.json is only the
     SEED: what the ledger has left after earlier sessions' holds is what
     caps this cart, and the session that goes through holds its units. The
     full state machine is scripts/worker-inventory.test.js; this is the
     seam in the checkout flow. Every test above ran WITHOUT STATE_DB and
     is the fail-open behaviour the ledger must leave intact. */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { holdRows, resetInventoryMemo } = await import("../workers/state/inventory.js");
    resetSchemaMemo();
    resetInventoryMemo();
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);
    const first = await executeCheckout(
      { items: [{ id: "last-three-balm", qty: 2 }] },
      {
        env: { STATE_DB: db }
      }
    );
    eq(first.status, 200, "ledger bound: a cart within the count checks out");
    eq(
      (await holdRows(db, "cs_test_mock_session")).map((r) => [r.product_id, r.qty, r.state]),
      [["last-three-balm", 2, "active"]],
      "...and the session holds the 2 units it will sell"
    );
    // The same mock session id is what Stripe answers every time here, so
    // release it as the expiry webhook would before the next cart.
    const { releaseInventory } = await import("../workers/state/inventory.js");
    await releaseInventory(db, "cs_test_mock_session");
    await db.prepare("DELETE FROM inventory_holds").run();
    await db
      .prepare(
        "UPDATE inventory SET on_hand = 1, reserved = 0 WHERE product_id = 'last-three-balm'"
      )
      .run();
    const capped = await executeCheckout(
      { items: [{ id: "last-three-balm", qty: 3 }] },
      {
        env: { STATE_DB: db }
      }
    );
    eq(
      capped.status,
      200,
      "with 1 left on the ledger (3 in products.json) the cart still goes through"
    );
    eq(
      capped.sessionParams.get("line_items[0][quantity]"),
      "1",
      "...for the 1 unit the ledger has, not the 3 the static catalog claims"
    );
    await db.prepare("DELETE FROM inventory_holds").run();
    await db
      .prepare(
        "UPDATE inventory SET on_hand = 0, reserved = 0 WHERE product_id = 'last-three-balm'"
      )
      .run();
    const gone = await executeCheckout(
      { items: [{ id: "last-three-balm", qty: 1 }] },
      {
        env: { STATE_DB: db }
      }
    );
    eq(gone.status, 400, "sold out on the ledger while products.json still says 3: refused");
    eq(
      gone.data.unavailable,
      [{ id: "last-three-balm", reason: "sold_out" }],
      "...with the line named so the drawer drops it"
    );
    eq(gone.sessionParams, null, "...before any Stripe session is created");

    /* The other way round: the CMS says 0 and /admin's Live Inventory has
       since put some back. The shop offered it and checkout refused it. */
    await db
      .prepare("UPDATE inventory SET on_hand = 5 WHERE product_id = 'stock-zero-salve'")
      .run();
    const back = await executeCheckout(
      { items: [{ id: "stock-zero-salve", qty: 2 }], exactQuantities: true },
      { env: { STATE_DB: db } }
    );
    eq(back.status, 200, "restocked on the ledger while products.json still says 0: it sells");
    eq(back.sessionParams.get("line_items[0][quantity]"), "2", "...both of them");
  }

  /* ======================================================================
     Red team, 2026-09-09: sessions expire in 31 minutes; a limiter that
     throws fails open; the gift-card unwind releases the inventory hold.
     ====================================================================== */
  {
    const plain = await executeCheckout({ items: [{ id: "lavender-soak", qty: 1 }] });
    const exp = Number(plain.sessionParams.get("expires_at"));
    const ahead = exp - Math.floor(Date.now() / 1000);
    assert(
      ahead >= checkoutInternals.SESSION_EXPIRES_SECONDS - 5 &&
        ahead <= checkoutInternals.SESSION_EXPIRES_SECONDS + 5,
      `the session expires ${checkoutInternals.SESSION_EXPIRES_SECONDS}s out (got ${ahead}s)`
    );
    assert(ahead >= 30 * 60, "...never under Stripe's 30-minute floor");

    const throwing = makeNamespace(
      class {
        async fetch() {
          throw new Error("Durable Object reset");
        }
      }
    );
    const survived = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }] },
      { env: { RATE_LIMIT_COUNTER: throwing } }
    );
    eq(survived.status, 200, "a rate-limit backend that throws fails OPEN; checkout still works");

    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { holdRows, resetInventoryMemo } = await import("../workers/state/inventory.js");
    resetSchemaMemo();
    resetInventoryMemo();
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);
    const raced = await executeCheckout(
      {
        items: [{ id: "last-three-balm", qty: 2 }],
        gift_card_code: "YALL-HOLD-HOLD-HOLD"
      },
      {
        cards: { "YALL-HOLD-HOLD-HOLD": 500 },
        env: { STATE_DB: db },
        beforeReserve: async (env) => {
          const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
          await giftCardLedger(env, "YALL-HOLD-HOLD-HOLD").reserve({
            sessionId: "cs_other_tab",
            cents: 500
          });
        }
      }
    );
    eq(raced.status, 409, "the gift-card race still answers 409");
    eq(
      (await holdRows(db, "cs_test_mock_session")).map((r) => [r.product_id, r.qty, r.state]),
      [["last-three-balm", 2, "released"]],
      "...and the inventory hold taken for that session is released at once, not in 31 minutes"
    );
  }

  /* ======================================================================
     Test 22: Cache read error fall-through
     If hit.json() throws, it should fall through and query Stripe.
     ====================================================================== */
  {
    const originalCaches = global.caches;
    global.caches = {
      default: {
        match: async (req) => {
          if (req.url && req.url.includes("tax-status")) {
            return {
              json: async () => {
                throw new Error("cache unreadable");
              }
            };
          }
          return null; // For loadCatalog / loadEvents, let it fetch normally
        },
        put: async () => {} // the Worker caches the result of the new probe
      }
    };
    try {
      const result = await executeCheckout(
        { items: [{ id: "lavender-soak", qty: 1 }] },
        { env: { STRIPE_TAX_ENABLED: "auto" } }
      );
      eq(result.status, 200, "checkout succeeds even if cache.match result throws on .json()");
      eq(result.taxSettingsProbes.length, 1, "cache read error falls through to probe Stripe");
    } finally {
      global.caches = originalCaches;
    }
  }

  /* ---- Workshop tickets (workers/state/tickets.js) ------------------------
     A workshop in events.json's "workshops" list with a price and spots and
     no outside link sells tickets here: priced from the calendar, never from
     the client, counted by the ledger, and shipped nowhere. A ticket is only
     ever sold against a live ledger count (routes/inventory.js
     uncountedTickets), so each of these runs with a fresh STATE_DB bound --
     the production configuration; what happens without one is pinned below. */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { holdRows, resetInventoryMemo } = await import("../workers/state/inventory.js");
    const ledgerDb = async () => {
      resetSchemaMemo();
      resetInventoryMemo();
      const fresh = makeD1(new DatabaseSync(":memory:"));
      await applyMigrations(fresh);
      return fresh;
    };
    const withLedger = async (env = {}) => ({ env: { STATE_DB: await ledgerDb(), ...env } });

    const only = await executeCheckout(
      { items: [{ id: POTIONS_TICKET, qty: 2 }] },
      await withLedger()
    );
    eq(only.status, 200, "ticket: a ticket-only cart checks out");
    const p = only.sessionParams;
    eq(
      p.get("line_items[0][price_data][unit_amount]"),
      "6000",
      "ticket: priced at the workshop's $60 from events.json"
    );
    eq(p.get("line_items[0][quantity]"), "2", "ticket: quantity 2");
    eq(
      p.get("line_items[0][price_data][product_data][name]"),
      "Ticket: Potions Night (November 6, 2099 · Friday, 6:30pm · Landrum Depot, Landrum, SC)",
      "ticket: the receipt line names the workshop, when and where"
    );
    eq(
      p.get("line_items[0][price_data][product_data][metadata][yl_kind]"),
      "ticket",
      "ticket: the line is recorded as kind 'ticket' (not reorderable)"
    );
    eq(
      p.get("shipping_address_collection[allowed_countries][0]"),
      null,
      "ticket: no shipping address is asked for"
    );
    eq(p.get("shipping_options[0][shipping_rate_data][display_name]"), null, "ticket: no shipping");
    eq(
      p.get("metadata[free_gift]"),
      null,
      "ticket: $120 of tickets does not earn the free salve (nothing ships)"
    );
    eq(p.get("metadata[retention_product_ids]"), null, "ticket: no retention signals");

    const mixed = await executeCheckout(
      {
        items: [
          { id: POTIONS_TICKET, qty: 1 },
          { id: "lavender-soak", qty: 1 }
        ]
      },
      await withLedger()
    );
    eq(mixed.status, 200, "ticket + product: checks out");
    assert(
      mixed.sessionParams.get("shipping_address_collection[allowed_countries][0]") !== null,
      "ticket + product: the product still ships, so the address is asked for"
    );
    eq(
      mixed.sessionParams.get("metadata[free_gift]"),
      null,
      "ticket + product: the ticket does not lift an $18 order over the free-salve line"
    );

    for (const [id, why] of [
      ["ticket-square-night-2099-12-01", "sold elsewhere (outside ticket link)"],
      ["ticket-old-class-2020-01-01", "already over"],
      ["ticket-no-such-class", "not on the calendar"]
    ]) {
      const refused = await executeCheckout({ items: [{ id, qty: 1 }] }, await withLedger());
      eq(refused.status, 400, `ticket ${why}: refused`);
    }
    const full = await executeCheckout(
      { items: [{ id: "ticket-full-class-2099-10-01", qty: 1 }] },
      await withLedger()
    );
    eq(full.status, 400, "ticket for a full workshop (0 spots): refused");
    assert(/Sold out/.test(String(full.data && full.data.error)), "...as sold out");

    const capped = await executeCheckout(
      { items: [{ id: POTIONS_TICKET, qty: 20 }] },
      await withLedger()
    );
    eq(capped.status, 200, "ticket: asking for 20 of 12 spots still checks out...");
    eq(
      capped.sessionParams.get("line_items[0][quantity]"),
      "12",
      "...capped at the 12 spots there are"
    );

    // Tickets are sold tax-free: with Stripe Tax on, the ticket line carries
    // Stripe's explicit Nontaxable code (a line with no code would fall back
    // to the account's taxable preset), while a product beside it is taxed.
    const taxed = await executeCheckout(
      {
        items: [
          { id: POTIONS_TICKET, qty: 1 },
          { id: "lavender-soak", qty: 1 }
        ]
      },
      await withLedger({ STRIPE_TAX_ENABLED: "true" })
    );
    eq(taxed.status, 200, "ticket, tax on: checks out");
    eq(
      taxed.sessionParams.get("line_items[0][price_data][product_data][tax_code]"),
      "txcd_00000000",
      "ticket, tax on: the ticket line is marked Nontaxable"
    );
    eq(
      taxed.sessionParams.get("line_items[1][price_data][product_data][tax_code]"),
      "txcd_99999999",
      "ticket, tax on: the product beside it keeps its taxable goods code"
    );

    // The ledger holds ticket spots like product units.
    const db = await ledgerDb();
    const held = await executeCheckout(
      { items: [{ id: POTIONS_TICKET, qty: 3 }] },
      { env: { STATE_DB: db } }
    );
    eq(held.status, 200, "ticket, ledger bound: checks out");
    eq(
      (await holdRows(db, "cs_test_mock_session")).map((r) => [r.product_id, r.qty, r.state]),
      [[POTIONS_TICKET, 3, "active"]],
      "ticket, ledger bound: the session holds 3 spots"
    );

    /* A pickup is only ever at something still on the calendar AND before its
       Eastern-time pre-market cutoff. Closed/past pickup labels return HTTP 409
       with errorCode="pickup_market_unavailable" and reason="cutoff_passed". */
    {
      const { findPickupEvent, lookupPickupEvent, pickupCutoffMs, pickupLabelFor } =
        checkoutInternals;
      const oldLabel = pickupLabelFor(mockEvents.workshops.find((w) => w.name === "Old Class"));
      const potionsLabel = pickupLabelFor(mockEvents.workshops[0]);
      const pastPickup = await executeCheckout(
        { items: [{ id: "lavender-soak", qty: 1 }], pickup_market: oldLabel },
        await withLedger()
      );
      eq(pastPickup.status, 409, "pickup at a 2020 workshop returns HTTP 409");
      eq(
        pastPickup.data && pastPickup.data.errorCode,
        "pickup_market_unavailable",
        "past workshop pickup returns errorCode=pickup_market_unavailable"
      );
      eq(
        pastPickup.data && pastPickup.data.reason,
        "cutoff_passed",
        "past workshop pickup returns reason=cutoff_passed"
      );
      eq(pastPickup.sessionParams, null, "past workshop pickup does not create a Stripe session");
      const livePickup = await executeCheckout(
        { items: [{ id: "lavender-soak", qty: 1 }], pickup_market: potionsLabel },
        await withLedger()
      );
      eq(
        livePickup.sessionParams.get("metadata[pickup_market]"),
        potionsLabel,
        "pickup at an upcoming workshop is still accepted"
      );

      const calendar = {
        upcoming: [
          { name: "Gone Market", date: "2026-10-01", dateLabel: "Oct 1", location: "Landrum, SC" },
          {
            name: "Weekend Fair",
            date: "2026-10-08",
            endDate: "2026-10-10",
            dateLabel: "Oct 8-10",
            location: "Landrum, SC"
          },
          { name: "Today Market", date: "2026-10-09", dateLabel: "Oct 9", location: "Landrum, SC" },
          {
            name: "Tomorrow Market",
            date: "2026-10-10",
            dateLabel: "Oct 10, 11am-3pm",
            location: "Landrum, SC"
          },
          {
            name: "Early Cutoff Market",
            date: "2026-10-10",
            dateLabel: "Oct 10, 11am-3pm",
            pickupCutoffHours: 24,
            location: "Landrum, SC"
          },
          { name: "Standing Market", dateLabel: "Saturdays", location: "Landrum, SC" }
        ],
        workshops: [
          {
            name: "Yesterday Class",
            date: "2026-10-08",
            dateLabel: "Oct 8",
            location: "Landrum, SC"
          }
        ]
      };
      const today = "2026-10-09"; // noon ET on Oct 9
      const found = (evt) =>
        findPickupEvent(calendar, pickupLabelFor(evt), today) ? evt.name : null;
      eq(
        [...calendar.upcoming, ...calendar.workshops].map(found),
        [null, null, null, "Tomorrow Market", null, "Standing Market", null],
        "findPickupEvent: enforces default evening-before Eastern cutoff, anchors multi-day to first day, honors pickupCutoffHours, and keeps dateless standing markets open"
      );

      // Exact Eastern timestamp boundary around 6:00 PM EDT on Oct 9 for Tomorrow Market (Oct 10)
      const tomorrowEvt = calendar.upcoming.find((e) => e.name === "Tomorrow Market");
      const tomorrowLabel = pickupLabelFor(tomorrowEvt);
      eq(
        pickupCutoffMs(tomorrowEvt),
        Date.parse("2026-10-09T18:00:00-04:00"),
        "default pickupCutoffMs is 6:00 PM Eastern the evening before evt.date"
      );
      eq(
        lookupPickupEvent(calendar, tomorrowLabel, Date.parse("2026-10-09T17:59:59-04:00")).ok,
        true,
        "pickup is open 1 second before the 6 PM ET cutoff"
      );
      eq(
        lookupPickupEvent(calendar, tomorrowLabel, Date.parse("2026-10-09T18:00:00-04:00")),
        { ok: false, reason: "cutoff_passed", event: tomorrowEvt },
        "pickup closes at exactly 6 PM ET with reason=cutoff_passed"
      );
      // Custom pickupCutoffHours: 24h before 11am EDT Oct 10 = 11am EDT Oct 9
      const earlyEvt = calendar.upcoming.find((e) => e.name === "Early Cutoff Market");
      eq(
        pickupCutoffMs(earlyEvt),
        Date.parse("2026-10-09T11:00:00-04:00"),
        "pickupCutoffHours counts back from event start time in Eastern time"
      );
      eq(
        lookupPickupEvent(
          calendar,
          pickupLabelFor(earlyEvt),
          Date.parse("2026-10-09T10:59:59-04:00")
        ).ok,
        true,
        "custom pickupCutoffHours is open before deadline"
      );
      eq(
        lookupPickupEvent(calendar, "No Such Market — Ever (Nowhere, SC)", today),
        { ok: false, reason: "unknown_market", event: null },
        "unrecognized label returns reason=unknown_market"
      );
    }

    /* FAIL CLOSED for a ticket (red team, 2026-10-09). A product falls back
       to its static `stock` when the ledger cannot answer; a ticket must
       not -- with every seat held, a D1 error sold the workshop again. */
    const { TICKETS_UNCOUNTED_MESSAGE } = await import("../workers/routes/inventory.js");
    assert(
      typeof TICKETS_UNCOUNTED_MESSAGE === "string" && TICKETS_UNCOUNTED_MESSAGE.length > 20,
      "fail closed: the shopper-facing message exists"
    );
    const fullDb = await ledgerDb();
    const allSeats = await executeCheckout(
      { items: [{ id: POTIONS_TICKET, qty: 12 }] },
      { env: { STATE_DB: fullDb } }
    );
    eq(allSeats.status, 200, "fail closed: a first buyer takes all 12 spots");
    eq(
      (await holdRows(fullDb, "cs_test_mock_session")).map((r) => [r.product_id, r.qty]),
      [[POTIONS_TICKET, 12]],
      "...and holds all 12"
    );
    const deadDb = {
      prepare() {
        throw new Error("D1_ERROR: storage unavailable");
      },
      batch() {
        throw new Error("D1_ERROR: storage unavailable");
      }
    };
    const quiet = console.error;
    console.error = () => {};
    let duringOutage;
    let mixedOutage;
    let noLedger;
    let reserveDies;
    let productOnly;
    try {
      duringOutage = await executeCheckout(
        { items: [{ id: POTIONS_TICKET, qty: 12 }] },
        { env: { STATE_DB: deadDb } }
      );
      mixedOutage = await executeCheckout(
        {
          items: [
            { id: "lavender-soak", qty: 1 },
            { id: POTIONS_TICKET, qty: 1 }
          ]
        },
        { env: { STATE_DB: deadDb } }
      );
      productOnly = await executeCheckout(
        { items: [{ id: "lavender-soak", qty: 1 }] },
        { env: { STATE_DB: deadDb } }
      );
      noLedger = await executeCheckout({ items: [{ id: POTIONS_TICKET, qty: 1 }] });
      // The read works; the hold's own write dies after Stripe made the session.
      reserveDies = await executeCheckout(
        { items: [{ id: POTIONS_TICKET, qty: 2 }] },
        {
          env: { STATE_DB: await ledgerDb() },
          beforeReserve: async (e) => {
            e.STATE_DB.batch = async () => {
              throw new Error("D1_ERROR: batch failed");
            };
          }
        }
      );
    } finally {
      console.error = quiet;
    }
    eq(duringOutage.status, 503, "fail closed: D1 down, a ticket is refused (503), not sold");
    eq(duringOutage.data.error, TICKETS_UNCOUNTED_MESSAGE, "...with the try-again message");
    eq(duringOutage.sessionAttempts.length, 0, "...and no Stripe session is ever created");
    assert(
      !("unavailable" in duringOutage.data),
      "...nor an `unavailable` list: the drawer keeps the line for the retry"
    );
    eq(mixedOutage.status, 503, "fail closed: a product beside the ticket waits with it");
    eq(mixedOutage.sessionAttempts.length, 0, "...no session for the mixed cart either");
    eq(productOnly.status, 200, "...while a cart of products alone still fails OPEN");
    eq(noLedger.status, 503, "fail closed: no STATE_DB bound, a ticket is refused (503)");
    eq(noLedger.sessionAttempts.length, 0, "...before any session exists");
    eq(reserveDies.status, 503, "fail closed: the hold cannot be written -> 503");
    eq(reserveDies.data.error, TICKETS_UNCOUNTED_MESSAGE, "...with the same message");
    eq(
      reserveDies.expiredSessions.length > 0 &&
        reserveDies.expiredSessions.every((u) => u.includes("cs_test_mock_session/expire")),
      true,
      "...and the session Stripe already made is expired so it cannot be paid"
    );
  }

  // =========================================================================
  // Stacking: promo code + multiple gift cards + shipping coverage
  // =========================================================================

  // AC1: Promo (10% off) + gift card + shipping -> $0 due, single ephemeral coupon,
  // shipping_options[0] = 0 with gift-card label, after_expiration.recovery disabled.
  {
    // 1x Lavender Soak ($18.00) + $10.00 shipping.
    // YALL10 (10%) -> $1.80 promo on goods; remaining goods = $16.20; shipping = $10.00.
    // Gift card ($50.00) covers $16.20 goods + $10.00 shipping = $26.20 total -> $0 due.
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discount_code: "YALL10",
        gift_card_codes: ["YALL-STCK-0001-AAAA"]
      },
      {
        promoCodes: { YALL10: mockPromo("YALL10", { percent: 10 }) },
        cards: { "YALL-STCK-0001-AAAA": 5000 }
      }
    );
    eq(result.status, 200, "AC1: promo + gift card + shipping succeeds");
    eq(
      result.sessionParams.get("discounts[0][coupon]"),
      "ephemeral_coupon_123",
      "AC1: attaches one combined ephemeral coupon"
    );
    eq(
      result.sessionParams.get("discounts[0][promotion_code]"),
      null,
      "AC1: does not attach promotion_code alongside ephemeral coupon"
    );
    eq(
      result.couponParams.get("amount_off"),
      "1800",
      "AC1: coupon covers promo ($1.80) + gift card goods ($16.20) = $18.00"
    );
    assert(
      (result.couponParams.get("name") || "").length <= 40,
      "AC1: combined coupon name respects Stripe 40-char limit"
    );
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "0",
      "AC1: shipping reduced to $0 by gift card shipping share"
    );
    assert(
      (result.sessionParams.get("shipping_options[0][shipping_rate_data][display_name]") || "")
        .toLowerCase()
        .includes("gift card"),
      "AC1: shipping label reflects gift card coverage"
    );
    eq(
      result.sessionParams.get("after_expiration[recovery][enabled]"),
      null,
      "AC1: after_expiration.recovery stays disabled when gift card is applied"
    );
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const bal = await giftCardLedger(result.env, "YALL-STCK-0001-AAAA").getBalance();
    eq(bal.pendingCents, 2620, "AC1: ledger holds exact $16.20 goods + $10.00 shipping = 2620c");
    eq(bal.balanceCents, 2380, "AC1: remaining balance on card is $23.80");
  }

  // AC2: Two gift cards ($15 + $25) on $36 goods + $10 shipping -> $6 due.
  // Card 1 ($15) -> $15 goods, $0 shipping.
  // Card 2 ($25) -> $21 goods, $4 shipping -> shipping reduced from $10 to $6.
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 2 }], // $36.00 goods, under $40 threshold -> $10 shipping
        gift_card_codes: ["YALL-CARD-0001-AAAA", "YALL-CARD-0002-BBBB"]
      },
      {
        cards: {
          "YALL-CARD-0001-AAAA": 1500,
          "YALL-CARD-0002-BBBB": 2500
        }
      }
    );
    eq(result.status, 200, "AC2: two gift cards succeed");
    eq(result.couponParams.get("amount_off"), "3600", "AC2: coupon covers full $36 goods");
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "600",
      "AC2: $4 shipping covered by card 2 leaves $6 shipping due"
    );
    const redemptions = JSON.parse(
      result.sessionParams.get("metadata[gift_card_redemptions]") || "[]"
    );
    eq(redemptions.length, 2, "AC2: compact metadata lists both cards");
    eq(redemptions[0], { c: "YALL-CARD-0001-AAAA", a: 1500, g: 1500, s: 0 }, "AC2: card 1 split");
    eq(redemptions[1], { c: "YALL-CARD-0002-BBBB", a: 2500, g: 2100, s: 400 }, "AC2: card 2 split");
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    eq(
      (await giftCardLedger(result.env, "YALL-CARD-0001-AAAA").getBalance()).pendingCents,
      1500,
      "AC2: card 1 holds 1500c"
    );
    eq(
      (await giftCardLedger(result.env, "YALL-CARD-0002-BBBB").getBalance()).pendingCents,
      2500,
      "AC2: card 2 holds 2500c"
    );
  }

  // >5 gift cards rejected with 400
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_codes: [
          "YALL-1111-1111-1111",
          "YALL-2222-2222-2222",
          "YALL-3333-3333-3333",
          "YALL-4444-4444-4444",
          "YALL-5555-5555-5555",
          "YALL-6666-6666-6666"
        ]
      },
      {}
    );
    eq(result.status, 400, "More than 5 gift cards are refused with 400");
  }

  // STRIPE_MIN_CHARGE_CENTS (50c) floor across combined post-promo goods + shipping:
  // $18 goods + $10 shipping = $28 total. Gift card has $27.75 (2775c) -> would leave 25c (<50c).
  // Trimmed by 25c to 2750c so remaining charge is 50c!
  {
    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        gift_card_codes: ["YALL-MINC-0001-AAAA"]
      },
      { cards: { "YALL-MINC-0001-AAAA": 2775 } }
    );
    eq(result.status, 200, "50c floor: checkout succeeds with trimmed gift card allocation");
    eq(result.couponParams.get("amount_off"), "1800", "50c floor: goods fully covered ($18)");
    eq(
      result.sessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
      "50",
      "50c floor: shipping remainder is exactly 50c (not 25c)"
    );
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const bal = await giftCardLedger(result.env, "YALL-MINC-0001-AAAA").getBalance();
    eq(bal.pendingCents, 2750, "50c floor: card holds 2750c leaving 25c spendable");
    eq(bal.balanceCents, 25, "50c floor: unspent 25c stays on card");
  }

  // AC3: Multi-card reservation failure on 2nd card unwinds 1st card hold, D1 promo hold,
  // coupon, and session, returning HTTP 409 naming the changed card.
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    resetSchemaMemo();
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);

    const result = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 2 }], // $36 goods + $10 shipping = $46
        discount_code: "ONEUSE10",
        gift_card_codes: ["YALL-ZZZZ-0002-RACE", "YALL-AAAA-0001-GOOD"]
      },
      {
        env: { STATE_DB: db },
        promoCodes: { ONEUSE10: mockPromo("ONEUSE10", { percent: 10, maxRedemptions: 1 }) },
        cards: {
          "YALL-AAAA-0001-GOOD": 1500,
          "YALL-ZZZZ-0002-RACE": 2000
        },
        beforeReserve: async (e) => {
          // Drain the second card (sorted alphabetically: AAAA reserves first, ZZZZ fails!)
          const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
          await giftCardLedger(e, "YALL-ZZZZ-0002-RACE").reserve({
            cents: 1500,
            sessionId: "cs_other_buyer"
          });
        }
      }
    );
    eq(result.status, 409, "AC3: 2nd card race returns HTTP 409");
    eq(
      result.data.giftCardCode,
      "YALL-ZZZZ-0002-RACE",
      "AC3: 409 response names the specific card whose balance changed"
    );
    const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const card1 = await giftCardLedger(result.env, "YALL-AAAA-0001-GOOD").getBalance();
    eq(card1.pendingCents, 0, "AC3: 1st card hold was released on unwind");
    eq(card1.balanceCents, 1500, "AC3: 1st card full balance restored");
    assert(
      result.deletedCoupons.some((u) => u.includes("ephemeral_coupon_123")),
      "AC3: ephemeral coupon deleted on unwind"
    );
    assert(
      result.expiredSessions.some((u) => u.includes("cs_test_mock_session/expire")),
      "AC3: Stripe session expired on unwind"
    );
    const { countPromoRedemptions } = await import("../workers/state/promo-redemptions.js");
    const counts = await countPromoRedemptions(db, "promo_ONEUSE10");
    eq(counts.promoCount, 0, "AC3: D1 promo redemption hold was released on unwind");
  }

  // AC5: Single-use promo stacked with gift card cannot be reused on a 2nd order (D1 cap).
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    resetSchemaMemo();
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);

    const singleUse = { WELCOME1: mockPromo("WELCOME1", { percent: 10, maxRedemptions: 1 }) };
    const first = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discount_code: "WELCOME1",
        gift_card_codes: ["YALL-CAP1-0001-AAAA"]
      },
      {
        env: { STATE_DB: db },
        promoCodes: singleUse,
        cards: { "YALL-CAP1-0001-AAAA": 500, "YALL-CAP2-0002-BBBB": 500 }
      }
    );
    eq(first.status, 200, "AC5: first order with single-use promo + gift card succeeds");
    const { countPromoRedemptions } = await import("../workers/state/promo-redemptions.js");
    eq(
      (await countPromoRedemptions(db, "promo_WELCOME1")).promoCount,
      1,
      "AC5: D1 records the pending promo redemption"
    );

    // Second order reusing the same STATE_DB must be rejected as exhausted even though
    // Stripe's mock promotion_code.times_redeemed is still 0.
    const second = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discount_code: "WELCOME1",
        gift_card_codes: ["YALL-CAP2-0002-BBBB"]
      },
      {
        env: first.env,
        promoCodes: singleUse
      }
    );
    eq(second.status, 400, "AC5: second order reusing single-use promo is refused with 400");
    eq(
      second.data.promo && second.data.promo.reason,
      "expired",
      "AC5: refused with expired/exhausted reason from D1 promo_redemptions"
    );

    // Fail closed: if D1 throws while reserving a capped promo, unwind the Stripe
    // session + ephemeral coupon and return 503 unavailable instead of succeeding.
    const failingDb = {
      prepare(sql) {
        if (/INSERT INTO promo_redemptions/i.test(sql)) {
          return {
            bind() {
              return {
                async run() {
                  throw new Error("D1_ERROR: database is locked");
                }
              };
            }
          };
        }
        return db.prepare(sql);
      },
      batch(stmts) {
        return db.batch(stmts);
      }
    };
    const d1ErrRes = await executeCheckout(
      {
        items: [{ id: "lavender-soak", qty: 1 }],
        discount_code: "FAILCLOSED1",
        gift_card_codes: ["YALL-FAIL-0001-AAAA"]
      },
      {
        env: { STATE_DB: failingDb },
        promoCodes: {
          FAILCLOSED1: mockPromo("FAILCLOSED1", { percent: 10, maxRedemptions: 1 })
        },
        cards: { "YALL-FAIL-0001-AAAA": 500 }
      }
    );
    eq(d1ErrRes.status, 503, "capped promo fails closed with 503 when D1 reserve throws");
    eq(
      d1ErrRes.data.promo && d1ErrRes.data.promo.reason,
      "unavailable",
      "capped promo reports unavailable reason when D1 reserve throws"
    );
    assert(
      d1ErrRes.expiredSessions.some((u) => u.includes("cs_test_mock_session/expire")),
      "Stripe session expired on D1 promo reserve failure"
    );
    assert(
      d1ErrRes.deletedCoupons.some((u) => u.includes("ephemeral_coupon_123")),
      "ephemeral coupon deleted on D1 promo reserve failure"
    );
  }

  /* ==========================================================================
     Structured errorCode + errorParams on shopper-visible refusals while
     preserving the existing `error` field for backward compatibility.
     ========================================================================== */
  {
    const empty = await executeCheckout({ items: [] });
    eq(empty.status, 400, "empty cart returns 400");
    eq(empty.data.errorCode, "cart_empty", "empty cart carries errorCode cart_empty");
    assert(
      typeof empty.data.error === "string" && empty.data.error.length > 0,
      "empty cart preserves legacy error text"
    );

    const soldOut = await executeCheckout({ items: [{ id: "stock-zero-salve", qty: 1 }] });
    eq(soldOut.status, 400, "sold-out item returns 400");
    eq(soldOut.data.errorCode, "item_sold_out", "sold-out item carries errorCode item_sold_out");
    eq(
      soldOut.data.errorParams,
      { item: "Stock Zero Salve" },
      "sold-out item carries errorParams.item"
    );
    eq(soldOut.data.error, "Sold out: Stock Zero Salve", "sold-out item preserves legacy error");

    const badBox = await executeCheckout({
      items: [
        {
          id: "custom-box",
          qty: 1,
          boxProductIds: ["frankincense-salve"]
        }
      ]
    });
    eq(badBox.status, 400, "custom box with wrong count returns 400");
    eq(
      badBox.data.errorCode,
      "custom_box_count",
      "custom box wrong count carries errorCode custom_box_count"
    );
    eq(
      badBox.data.errorParams,
      { min: "3", max: "5" },
      "custom box wrong count carries errorParams.min and errorParams.max"
    );
  }

  /* ==========================================================================
     checkoutSource allow-list validation and metadata.yl_checkout_source
     ========================================================================== */
  {
    const hostedBuyNow = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      checkoutSource: "buy_now"
    });
    eq(hostedBuyNow.status, 200, "hosted buy_now checkout succeeds");
    eq(
      hostedBuyNow.sessionParams.get("metadata[yl_checkout_source]"),
      "buy_now",
      "hosted buy_now sets metadata.yl_checkout_source = buy_now"
    );

    const embeddedBuyNow = await executeCheckout({
      items: [{ id: "lavender-soak", qty: 1 }],
      uiMode: "embedded",
      checkoutSource: "buy_now"
    });
    eq(embeddedBuyNow.status, 200, "embedded buy_now checkout succeeds");
    eq(
      embeddedBuyNow.sessionParams.get("metadata[yl_checkout_source]"),
      "buy_now",
      "embedded buy_now sets metadata.yl_checkout_source = buy_now"
    );

    for (const [label, source] of [
      ["explicit cart", "cart"],
      ["omitted", undefined],
      ["uppercase BUY_NOW", "BUY_NOW"],
      ["tampered string", "admin"],
      ["empty string", ""],
      ["non-string", 42]
    ]) {
      const body = { items: [{ id: "lavender-soak", qty: 1 }] };
      if (source !== undefined) body.checkoutSource = source;
      const res = await executeCheckout(body);
      eq(res.status, 200, `checkout with ${label} checkoutSource succeeds`);
      eq(
        res.sessionParams.get("metadata[yl_checkout_source]"),
        "cart",
        `checkout with ${label} checkoutSource stores metadata.yl_checkout_source = cart`
      );
    }
  }

  /* ==========================================================================
     Fixture-backed adversarial free-salve checkout tests:
     - All configured options sold out (stock: 0, inStock: false, comingSoon: true)
     - Conflicting freeGiftOptOut: true with freeGiftId
     - Non-allowlisted freeGiftId values
     - Availability overrides setting stock to zero (partial fallback & total sold-out)
     - Legacy fallback preserved when shop.freeGift.options is absent or empty
     ========================================================================== */
  {
    const fixtureProductsJson = require("./fixtures/catalog/products.json");
    const cloneFixtureCatalog = (freeGiftOverride) => {
      const clone = structuredClone(fixtureProductsJson);
      clone.shop = {
        ...(clone.shop || {}),
        freeGift:
          freeGiftOverride !== undefined
            ? freeGiftOverride
            : {
                threshold: 60,
                name: "Free Handcrafted Pocket Salve",
                options: ["frankincense-salve", "sleep-salve", "beard-salve"]
              }
      };
      return clone;
    };

    const runFixtureCheckout = async (catalog, body, envOverrides = {}) => {
      let capturedSessionParams = null;
      const origFetch = global.fetch;
      global.fetch = async (url, opts) => {
        const s = String(url);
        if (s.includes("/assets/data/products.json")) {
          return new Response(JSON.stringify(catalog), { status: 200 });
        }
        if (s.includes("/assets/data/content.json")) {
          return new Response(JSON.stringify({ site: {} }), { status: 200 });
        }
        if (s.includes("/assets/data/events.json")) {
          return new Response(JSON.stringify(mockEvents), { status: 200 });
        }
        if (s.includes("api.stripe.com/v1/checkout/sessions")) {
          capturedSessionParams = new URLSearchParams(opts.body);
          return new Response(
            JSON.stringify({ id: "cs_test_fixture_gift", url: "https://checkout.stripe.com/test" }),
            { status: 200 }
          );
        }
        throw new Error("Unexpected fixture checkout fetch: " + s);
      };
      try {
        const req = new Request(`${mockEnv.SITE_ORIGIN}/api/checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: mockEnv.SITE_ORIGIN },
          body: JSON.stringify(body)
        });
        const res = await worker.fetch(
          req,
          { ...mockEnv, STRIPE_TAX_ENABLED: "false", ...envOverrides },
          mockCtx
        );
        return { status: res.status, sessionParams: capturedSessionParams };
      } finally {
        global.fetch = origFetch;
      }
    };

    // 1) All configured options sold out (stock: 0, inStock: false, comingSoon: true)
    const soldOutCatalog = cloneFixtureCatalog();
    soldOutCatalog.products.forEach((p) => {
      if (p.id === "frankincense-salve") p.stock = 0;
      if (p.id === "sleep-salve") p.inStock = false;
      if (p.id === "beard-salve") p.comingSoon = true;
    });
    const soldOutCheckout = await runFixtureCheckout(soldOutCatalog, {
      items: [{ id: "bug-spray", qty: 6 }],
      freeGiftId: "frankincense-salve"
    });
    eq(soldOutCheckout.status, 200, "fixture all-options-sold-out checkout returns HTTP 200");
    eq(
      soldOutCheckout.sessionParams.get("metadata[free_gift]"),
      null,
      "fixture all-options-sold-out omits metadata[free_gift]"
    );
    eq(
      soldOutCheckout.sessionParams.get("metadata[free_gift_id]"),
      null,
      "fixture all-options-sold-out omits metadata[free_gift_id]"
    );
    eq(
      soldOutCheckout.sessionParams.get("line_items[1][price_data][product_data][name]"),
      null,
      "fixture all-options-sold-out does not push generic $0 free salve line item"
    );

    // 2) Conflicting freeGiftOptOut: true with freeGiftId -> opt-out wins
    const activeCatalog = cloneFixtureCatalog();
    const conflictCheckout = await runFixtureCheckout(activeCatalog, {
      items: [{ id: "bug-spray", qty: 6 }],
      freeGiftOptOut: true,
      free_gift_opt_out: true,
      freeGiftId: "sleep-salve",
      free_gift_id: "sleep-salve"
    });
    eq(conflictCheckout.status, 200, "conflicting opt-out + freeGiftId checkout returns HTTP 200");
    eq(
      conflictCheckout.sessionParams.get("metadata[free_gift]"),
      "declined",
      "conflicting opt-out + freeGiftId records metadata[free_gift]='declined'"
    );
    eq(
      conflictCheckout.sessionParams.get("metadata[free_gift_id]"),
      null,
      "conflicting opt-out + freeGiftId omits metadata[free_gift_id]"
    );
    eq(
      conflictCheckout.sessionParams.get("line_items[1][price_data][product_data][name]"),
      null,
      "conflicting opt-out + freeGiftId attaches no $0 free salve line item"
    );

    // 3) Non-allowlisted freeGiftId falls back to first valid allowlisted option
    for (const badId of ["lavender-soak", "not-a-real-product", "tank-top"]) {
      const badIdCheckout = await runFixtureCheckout(activeCatalog, {
        items: [{ id: "bug-spray", qty: 6 }],
        freeGiftId: badId
      });
      eq(badIdCheckout.status, 200, `non-allowlisted freeGiftId (${badId}) returns HTTP 200`);
      eq(
        badIdCheckout.sessionParams.get("metadata[free_gift]"),
        "true",
        `non-allowlisted freeGiftId (${badId}) still attaches allowlisted free gift`
      );
      eq(
        badIdCheckout.sessionParams.get("metadata[free_gift_id]"),
        "frankincense-salve",
        `non-allowlisted freeGiftId (${badId}) falls back to first allowlisted salve`
      );
      assert(
        String(
          badIdCheckout.sessionParams.get("line_items[1][price_data][product_data][name]") || ""
        ).includes("Frankincense Salve"),
        `non-allowlisted freeGiftId (${badId}) names fallback salve on $0 line item`
      );
    }

    // 4) Availability override setting requested option stock to 0 falls back to next in-stock option;
    //    setting ALL configured options' stock to 0 suppresses free gift completely.
    {
      const metaPartial = {};
      const linesPartial = [];
      const partialAvail = new Map([["sleep-salve", 0]]);
      checkoutInternals.applyFreeGift(
        { freeGiftId: "sleep-salve" },
        activeCatalog,
        7200,
        metaPartial,
        linesPartial,
        partialAvail
      );
      eq(
        metaPartial.free_gift,
        "true",
        "availability override zeroing requested option still grants next in-stock salve"
      );
      eq(
        metaPartial.free_gift_id,
        "frankincense-salve",
        "availability override zeroing requested option falls back to frankincense-salve"
      );
      eq(linesPartial.length, 1, "availability override partial fallback pushes 1 gift line");

      const metaAllZero = {};
      const linesAllZero = [];
      const allZeroAvail = new Map([
        ["frankincense-salve", 0],
        ["sleep-salve", 0],
        ["beard-salve", 0]
      ]);
      checkoutInternals.applyFreeGift(
        { freeGiftId: "frankincense-salve" },
        activeCatalog,
        7200,
        metaAllZero,
        linesAllZero,
        allZeroAvail
      );
      eq(
        metaAllZero.free_gift,
        undefined,
        "availability override zeroing all options omits metadata.free_gift"
      );
      eq(
        metaAllZero.free_gift_id,
        undefined,
        "availability override zeroing all options omits metadata.free_gift_id"
      );
      eq(
        linesAllZero.length,
        0,
        "availability override zeroing all options pushes zero $0 line items"
      );
    }

    // 5) Legacy fallback preserved when shop.freeGift.options is absent or empty
    for (const [label, optsVal] of [
      ["absent", undefined],
      ["empty array", []]
    ]) {
      const legacyCfg = { threshold: 60, name: "Free Handcrafted Pocket Salve" };
      if (optsVal !== undefined) legacyCfg.options = optsVal;
      const legacyCatalog = cloneFixtureCatalog(legacyCfg);
      const legacyMeta = {};
      const legacyLines = [];
      checkoutInternals.applyFreeGift({}, legacyCatalog, 7200, legacyMeta, legacyLines, null);
      eq(
        legacyMeta.free_gift,
        "true",
        `fixture legacy fallback (${label}) sets metadata.free_gift='true'`
      );
      eq(
        legacyLines.length === 1 && legacyLines[0].name,
        "Free Handcrafted Pocket Salve (gift)",
        `fixture legacy fallback (${label}) preserves generic $0 line item`
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* Reward status enforcement: loyalty_rewards + referral_attributions */
  /* across POST /api/checkout, POST /api/express-checkout, cold D1,    */
  /* and D1 error fail-open.                                            */
  /* ------------------------------------------------------------------ */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { recordReward } = await import("../workers/state/loyalty.js");
    const { saveReferralAttribution } = await import("../workers/state/referrals.js");

    const CART_ONE = [{ id: "lavender-soak", qty: 1 }];
    const FUTURE_EXP = Math.floor(Date.now() / 1000) + 86400 * 30;
    const PAST_EXP = Math.floor(Date.now() / 1000) - 3600;

    const freshRewardDb = async () => {
      resetSchemaMemo();
      const db = makeD1(new DatabaseSync(":memory:"));
      await applyMigrations(db);
      return db;
    };

    const makePreV20RevokedReferralDb = async (promoId, code) => {
      resetSchemaMemo();
      const db = makeD1(new DatabaseSync(":memory:"));
      // Pre-v20 DB: referral_attributions exists with a revoked row, but
      // loyalty_rewards and schema_version do not exist yet.
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS referral_attributions (
             referred_session_id TEXT PRIMARY KEY,
             referrer_canonical TEXT NOT NULL,
             referrer_email_hash TEXT NOT NULL,
             referred_canonical_hash TEXT NOT NULL,
             friend_code TEXT NOT NULL,
             friend_promo_id TEXT NOT NULL,
             reward_promo_id TEXT,
             reward_code TEXT,
             reward_email_id TEXT,
             reward_expires_at INTEGER,
             status TEXT NOT NULL,
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
           )`
        )
        .run();
      await saveReferralAttribution(db, {
        referredSessionId: "cs_cold_revoked_ref",
        referrerCanonical: "referrer@example.com",
        referrerEmailHash: "a".repeat(64),
        referredCanonicalHash: "b".repeat(64),
        friendCode: "FRIEND5",
        friendPromoId: "promo_FRIEND5",
        rewardPromoId: promoId,
        rewardCode: code,
        rewardExpiresAt: FUTURE_EXP,
        status: "revoked"
      });
      return db;
    };

    const makeStubStatusDb = ({ vaultRow = null, refRow = null } = {}) => {
      resetSchemaMemo();
      return {
        prepare(sql) {
          const stmt = {
            bind() {
              return stmt;
            },
            async first() {
              if (sql.includes("schema_version")) return { version: 999 };
              if (sql.includes("FROM loyalty_rewards")) return vaultRow;
              if (sql.includes("FROM referral_attributions")) return refRow;
              return null;
            },
            async all() {
              return { results: [] };
            },
            async run() {
              return { success: true, meta: { changes: 0 } };
            }
          };
          return stmt;
        }
      };
    };

    const makeFailingD1 = () => {
      resetSchemaMemo();
      return {
        prepare() {
          const stmt = {
            bind() {
              return stmt;
            },
            async first() {
              throw new Error("D1_ERROR: transient outage");
            },
            async all() {
              throw new Error("D1_ERROR: transient outage");
            },
            async run() {
              throw new Error("D1_ERROR: transient outage");
            }
          };
          return stmt;
        }
      };
    };

    const executeExpressCheckout = async (body, options = {}) => {
      let capturedPiParams = null;
      const promoLookups = [];
      const origFetch = global.fetch;
      global.fetch = async (url, opts) => {
        const s = String(url);
        if (s.includes("products.json")) {
          return new Response(JSON.stringify(mockCatalog), { status: 200 });
        }
        if (s.includes("content.json")) {
          return new Response(JSON.stringify({ site: options.site || {} }), { status: 200 });
        }
        if (s.includes("events.json")) {
          return new Response(JSON.stringify(mockEvents), { status: 200 });
        }
        if (s.includes("api.stripe.com/v1/promotion_codes")) {
          promoLookups.push(s);
          const wanted = new URL(s).searchParams.get("code");
          const known = options.promoCodes || {};
          const match = Object.keys(known).find((c) => c.toUpperCase() === String(wanted || ""));
          return new Response(
            JSON.stringify({ object: "list", data: match ? [known[match]] : [] }),
            { status: 200 }
          );
        }
        if (s.includes("api.stripe.com/v1/payment_intents")) {
          capturedPiParams = new URLSearchParams(opts.body);
          return new Response(
            JSON.stringify({ id: "pi_test_reward", client_secret: "pi_secret_reward" }),
            { status: 200 }
          );
        }
        throw new Error("Unexpected express fetch: " + s);
      };
      try {
        const req = new Request(`${mockEnv.SITE_ORIGIN}/api/express-checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: mockEnv.SITE_ORIGIN },
          body: JSON.stringify({
            action: "create",
            items: CART_ONE,
            shippingAddress: {
              country: "US",
              state: "SC",
              postal_code: "29356",
              city: "Landrum",
              line1: "100 Main St"
            },
            ...body
          })
        });
        const res = await worker.fetch(
          req,
          { ...mockEnv, STRIPE_TAX_ENABLED: "false", ...(options.env || {}) },
          mockCtx
        );
        return {
          status: res.status,
          data: await res.json(),
          piParams: capturedPiParams,
          promoLookups
        };
      } finally {
        global.fetch = origFetch;
      }
    };

    const seedLoyaltyRow = async (db, { id, code, status, expiresAt = FUTURE_EXP }) => {
      await recordReward(db, {
        id,
        email: "buyer@example.com",
        code,
        promoId: `promo_${code}`,
        amountCents: 500,
        pointsSpent: 100,
        expiresAt
      });
      if (status !== "active") {
        await db
          .prepare("UPDATE loyalty_rewards SET status = ? WHERE id = ?")
          .bind(status, id)
          .run();
      }
    };

    const seedReferralRow = async (db, { sessionId, code, status }) => {
      await saveReferralAttribution(db, {
        referredSessionId: sessionId,
        referrerCanonical: "referrer@example.com",
        referrerEmailHash: "c".repeat(64),
        referredCanonicalHash: `${sessionId.padEnd(64, "0").slice(0, 64)}`,
        friendCode: "FRIEND5",
        friendPromoId: "promo_FRIEND5",
        rewardPromoId: `promo_${code}`,
        rewardCode: code,
        rewardExpiresAt: FUTURE_EXP,
        status
      });
    };

    // 1) loyalty_rewards: revoked, redeemed, expired, active across checkout & express-checkout
    {
      const db = await freshRewardDb();
      await seedLoyaltyRow(db, { id: "rw_revoked", code: "LOYALREV", status: "revoked" });
      await seedLoyaltyRow(db, { id: "rw_redeemed", code: "LOYALRED", status: "redeemed" });
      await seedLoyaltyRow(db, {
        id: "rw_expired_ts",
        code: "LOYALEXP",
        status: "active",
        expiresAt: PAST_EXP
      });
      await seedLoyaltyRow(db, { id: "rw_active", code: "LOYALACT", status: "active" });

      const promoCodes = {
        LOYALREV: mockPromo("LOYALREV", { amountCents: 500 }),
        LOYALRED: mockPromo("LOYALRED", { amountCents: 500 }),
        LOYALEXP: mockPromo("LOYALEXP", { amountCents: 500, expiresAt: PAST_EXP }),
        LOYALACT: mockPromo("LOYALACT", { amountCents: 500 })
      };

      for (const [label, code] of [
        ["revoked loyalty_rewards", "LOYALREV"],
        ["redeemed loyalty_rewards", "LOYALRED"],
        ["expired loyalty_rewards (past expiresAt)", "LOYALEXP"]
      ]) {
        const std = await executeCheckout(
          { items: CART_ONE, discount_code: code },
          { promoCodes, env: { STATE_DB: db } }
        );
        eq(std.status, 400, `checkout refuses ${label} with HTTP 400`);
        eq(
          std.data.promo,
          { code, applied: false, reason: "expired" },
          `checkout reports promo.applied=false reason=expired for ${label}`
        );
        eq(std.sessionParams, null, `checkout creates no Stripe session for ${label}`);

        const exp = await executeExpressCheckout(
          { discount_code: code },
          { promoCodes, env: { STATE_DB: db } }
        );
        eq(exp.status, 400, `express-checkout refuses ${label} with HTTP 400`);
        eq(
          exp.data.promo,
          { code, applied: false, reason: "expired" },
          `express-checkout reports promo.applied=false reason=expired for ${label}`
        );
        eq(exp.piParams, null, `express-checkout creates no PaymentIntent for ${label}`);
      }

      // Non-active status "expired" in loyalty_rewards row (stub D1)
      const expiredRowDb = makeStubStatusDb({
        vaultRow: {
          id: "rw_exp_status",
          email: "buyer@example.com",
          code: "LOYALEXPST",
          promo_id: "promo_LOYALEXPST",
          amount_cents: 500,
          points_spent: 100,
          order_id: null,
          status: "expired",
          expires_at: FUTURE_EXP,
          created_at: Date.now(),
          updated_at: Date.now()
        }
      });
      const expStatusCodes = { LOYALEXPST: mockPromo("LOYALEXPST", { amountCents: 500 }) };
      const stdExpSt = await executeCheckout(
        { items: CART_ONE, discount_code: "LOYALEXPST" },
        { promoCodes: expStatusCodes, env: { STATE_DB: expiredRowDb } }
      );
      eq(stdExpSt.status, 400, "checkout refuses loyalty_rewards status='expired' with HTTP 400");
      eq(
        stdExpSt.data.promo,
        { code: "LOYALEXPST", applied: false, reason: "expired" },
        "checkout reports reason=expired for loyalty_rewards status='expired'"
      );
      eq(stdExpSt.sessionParams, null, "checkout creates no session for status='expired'");

      const expExpSt = await executeExpressCheckout(
        { discount_code: "LOYALEXPST" },
        { promoCodes: expStatusCodes, env: { STATE_DB: expiredRowDb } }
      );
      eq(expExpSt.status, 400, "express-checkout refuses loyalty_rewards status='expired'");
      eq(
        expExpSt.data.promo,
        { code: "LOYALEXPST", applied: false, reason: "expired" },
        "express-checkout reports reason=expired for loyalty_rewards status='expired'"
      );
      eq(expExpSt.piParams, null, "express-checkout creates no PaymentIntent for status='expired'");

      // Active loyalty reward still applies normally on both routes
      const stdAct = await executeCheckout(
        { items: CART_ONE, discount_code: "LOYALACT" },
        { promoCodes, env: { STATE_DB: db } }
      );
      eq(stdAct.status, 200, "checkout accepts active loyalty_rewards");
      eq(stdAct.data.promo.applied, true, "checkout applies active loyalty_rewards");
      eq(
        stdAct.sessionParams.get("discounts[0][promotion_code]"),
        "promo_LOYALACT",
        "checkout attaches active loyalty_rewards promo id"
      );

      const expAct = await executeExpressCheckout(
        { discount_code: "LOYALACT" },
        { promoCodes, env: { STATE_DB: db } }
      );
      eq(expAct.status, 200, "express-checkout accepts active loyalty_rewards");
      eq(expAct.data.promo.applied, true, "express-checkout applies active loyalty_rewards");
      assert(expAct.piParams !== null, "express-checkout creates PaymentIntent for active reward");
    }

    // 2) referral_attributions: revoked, redeemed, pending, rewarded across checkout & express-checkout
    {
      const db = await freshRewardDb();
      await seedReferralRow(db, { sessionId: "cs_ref_rev", code: "REFREV", status: "revoked" });
      await seedReferralRow(db, { sessionId: "cs_ref_red", code: "REFRED", status: "redeemed" });
      await seedReferralRow(db, { sessionId: "cs_ref_rwd", code: "REFRWD", status: "rewarded" });

      const promoCodes = {
        REFREV: mockPromo("REFREV", { amountCents: 500 }),
        REFRED: mockPromo("REFRED", { amountCents: 500 }),
        REFRWD: mockPromo("REFRWD", { amountCents: 500 })
      };

      for (const [label, code] of [
        ["revoked referral_attributions", "REFREV"],
        ["redeemed referral_attributions", "REFRED"]
      ]) {
        const std = await executeCheckout(
          { items: CART_ONE, discount_code: code },
          { promoCodes, env: { STATE_DB: db } }
        );
        eq(std.status, 400, `checkout refuses ${label} with HTTP 400`);
        eq(
          std.data.promo,
          { code, applied: false, reason: "expired" },
          `checkout reports promo.applied=false reason=expired for ${label}`
        );
        eq(std.sessionParams, null, `checkout creates no Stripe session for ${label}`);

        const exp = await executeExpressCheckout(
          { discount_code: code },
          { promoCodes, env: { STATE_DB: db } }
        );
        eq(exp.status, 400, `express-checkout refuses ${label} with HTTP 400`);
        eq(
          exp.data.promo,
          { code, applied: false, reason: "expired" },
          `express-checkout reports promo.applied=false reason=expired for ${label}`
        );
        eq(exp.piParams, null, `express-checkout creates no PaymentIntent for ${label}`);
      }

      // Non-rewarded status "pending" in referral_attributions row (stub D1)
      const pendingRefDb = makeStubStatusDb({
        refRow: {
          referred_session_id: "cs_ref_pending",
          status: "pending",
          reward_expires_at: FUTURE_EXP
        }
      });
      const pendingCodes = { REFPEND: mockPromo("REFPEND", { amountCents: 500 }) };
      const stdPend = await executeCheckout(
        { items: CART_ONE, discount_code: "REFPEND" },
        { promoCodes: pendingCodes, env: { STATE_DB: pendingRefDb } }
      );
      eq(stdPend.status, 400, "checkout refuses referral_attributions status='pending'");
      eq(
        stdPend.data.promo,
        { code: "REFPEND", applied: false, reason: "expired" },
        "checkout reports reason=expired for referral_attributions status='pending'"
      );
      eq(stdPend.sessionParams, null, "checkout creates no session for pending referral reward");

      const expPend = await executeExpressCheckout(
        { discount_code: "REFPEND" },
        { promoCodes: pendingCodes, env: { STATE_DB: pendingRefDb } }
      );
      eq(expPend.status, 400, "express-checkout refuses referral_attributions status='pending'");
      eq(
        expPend.data.promo,
        { code: "REFPEND", applied: false, reason: "expired" },
        "express-checkout reports reason=expired for referral_attributions status='pending'"
      );
      eq(expPend.piParams, null, "express-checkout creates no PI for pending referral reward");

      // Rewarded referral attribution still applies normally on both routes
      const stdRwd = await executeCheckout(
        { items: CART_ONE, discount_code: "REFRWD" },
        { promoCodes, env: { STATE_DB: db } }
      );
      eq(stdRwd.status, 200, "checkout accepts rewarded referral_attributions");
      eq(stdRwd.data.promo.applied, true, "checkout applies rewarded referral_attributions");
      eq(
        stdRwd.sessionParams.get("discounts[0][promotion_code]"),
        "promo_REFRWD",
        "checkout attaches rewarded referral promo id"
      );

      const expRwd = await executeExpressCheckout(
        { discount_code: "REFRWD" },
        { promoCodes, env: { STATE_DB: db } }
      );
      eq(expRwd.status, 200, "express-checkout accepts rewarded referral_attributions");
      eq(
        expRwd.data.promo.applied,
        true,
        "express-checkout applies rewarded referral_attributions"
      );
      assert(expRwd.piParams !== null, "express-checkout creates PI for rewarded referral");
    }

    // 3) Cold unmigrated D1: runtime guard fails closed in ensureSchema (zero
    //    runtime DDL), isRewardPromoRevoked fails closed on D1_SCHEMA_BEHIND
    //    while logging a migration warning; pre-v20 DB migrated via
    //    applyMigrations refuses the revoked referral.
    {
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      try {
        resetSchemaMemo();
        const emptyColdDb = makeD1(new DatabaseSync(":memory:"));
        const coldCodes = { COLD10: mockPromo("COLD10", { percent: 10 }) };
        const stdCold = await executeCheckout(
          { items: CART_ONE, discount_code: "COLD10" },
          { promoCodes: coldCodes, env: { STATE_DB: emptyColdDb } }
        );
        eq(stdCold.status, 400, "cold unmigrated empty D1: checkout fails closed on reward check");
        eq(
          stdCold.data.promo,
          { code: "COLD10", applied: false, reason: "expired" },
          "cold unmigrated empty D1: checkout reports reason=expired"
        );
        eq(stdCold.sessionParams, null, "cold unmigrated empty D1: checkout creates no session");
        const lrTable = await emptyColdDb
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'loyalty_rewards'"
          )
          .first();
        eq(
          Boolean(lrTable),
          false,
          "cold unmigrated empty D1: runtime ensureSchema does not execute DDL"
        );
        assert(
          warnings.some(
            (w) => w.includes("wrangler d1 execute") && w.includes("workers/migrations/")
          ),
          "cold unmigrated empty D1: logs actionable migration warning"
        );
      } finally {
        console.warn = origWarn;
      }

      const preV20DbStd = await makePreV20RevokedReferralDb("promo_COLDREF", "COLDREF");
      await applyMigrations(preV20DbStd);
      const coldRefCodes = { COLDREF: mockPromo("COLDREF", { amountCents: 500 }) };
      const stdColdRev = await executeCheckout(
        { items: CART_ONE, discount_code: "COLDREF" },
        { promoCodes: coldRefCodes, env: { STATE_DB: preV20DbStd } }
      );
      eq(stdColdRev.status, 400, "migrated pre-v20 D1: checkout refuses revoked referral reward");
      eq(
        stdColdRev.data.promo,
        { code: "COLDREF", applied: false, reason: "expired" },
        "migrated pre-v20 D1: checkout reports reason=expired"
      );
      eq(stdColdRev.sessionParams, null, "migrated pre-v20 D1: checkout creates no session");

      const preV20DbExp = await makePreV20RevokedReferralDb("promo_COLDREF", "COLDREF");
      await applyMigrations(preV20DbExp);
      const expColdRev = await executeExpressCheckout(
        { discount_code: "COLDREF" },
        { promoCodes: coldRefCodes, env: { STATE_DB: preV20DbExp } }
      );
      eq(
        expColdRev.status,
        400,
        "migrated pre-v20 D1: express-checkout refuses revoked referral reward"
      );
      eq(
        expColdRev.data.promo,
        { code: "COLDREF", applied: false, reason: "expired" },
        "migrated pre-v20 D1: express-checkout reports reason=expired"
      );
      eq(expColdRev.piParams, null, "migrated pre-v20 D1: express-checkout creates no PI");
    }

    // 4) Simulated D1 outage: logs warning and fails open on checkout & express-checkout
    {
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      try {
        const failCodes = { FAILOPEN10: mockPromo("FAILOPEN10", { percent: 10 }) };
        const stdFail = await executeCheckout(
          { items: CART_ONE, discount_code: "FAILOPEN10" },
          { promoCodes: failCodes, env: { STATE_DB: makeFailingD1() } }
        );
        eq(stdFail.status, 200, "D1 error fail-open: checkout still returns HTTP 200");
        eq(stdFail.data.promo.applied, true, "D1 error fail-open: checkout applies valid code");
        assert(
          warnings.some((w) => w.includes("transient outage")),
          "D1 error fail-open: checkout logs a warning"
        );

        warnings.length = 0;
        const expFail = await executeExpressCheckout(
          { discount_code: "FAILOPEN10" },
          { promoCodes: failCodes, env: { STATE_DB: makeFailingD1() } }
        );
        eq(expFail.status, 200, "D1 error fail-open: express-checkout still returns HTTP 200");
        eq(
          expFail.data.promo.applied,
          true,
          "D1 error fail-open: express-checkout applies valid code"
        );
        assert(
          warnings.some((w) => w.includes("transient outage")),
          "D1 error fail-open: express-checkout logs a warning"
        );
      } finally {
        console.warn = origWarn;
      }
    }
  }

  /* ==========================================================================
     Batch 50: Stackable loyalty rewards + #834 red-team hardening
     ========================================================================== */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    resetSchemaMemo();

    const stackedCatalog = {
      shop: { freeShippingThreshold: 40, shippingCost: 6, enablePromoCodes: true },
      products: [
        { id: "soap-bar", name: "Goat Milk Soap Bar", price: 16, stock: 20 },
        { id: "tallow-balm", name: "Whipped Tallow Balm", price: 20, stock: 20 },
        { id: "tiny-balm", name: "Tiny Balm", price: 10.25, stock: 20 }
      ]
    };

    const promoCodes = {
      WELCOME15: mockPromo("WELCOME15", { percent: 15 }),
      FREEALL: mockPromo("FREEALL", { percent: 100 }),
      "ALT-1": mockPromo("ALT-1", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-2": mockPromo("ALT-2", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-3": mockPromo("ALT-3", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-4": mockPromo("ALT-4", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-5": mockPromo("ALT-5", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-6": mockPromo("ALT-6", {
        amountCents: 500,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-MIN20": mockPromo("ALT-MIN20", {
        amountCents: 500,
        minimumCents: 2000,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      "ALT-PCT50": mockPromo("ALT-PCT50", {
        percent: 50,
        maxRedemptions: 1,
        metadata: { purpose: "loyalty" }
      }),
      HALF50: mockPromo("HALF50", { percent: 50 }),
      MARKETING10: mockPromo("MARKETING10", {
        amountCents: 1000,
        metadata: { purpose: "campaign" }
      })
    };

    // 1) WELCOME15 (15% of $52 = $7.80) + 2 $5 loyalty rewards -> single ephemeral coupon ($17.80) + 3 D1 holds
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);
    const stacked = await executeCheckout(
      {
        items: [
          { id: "soap-bar", qty: 2 },
          { id: "tallow-balm", qty: 1 }
        ],
        discount_code: "WELCOME15",
        loyalty_reward_codes: ["ALT-1", "ALT-2"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db } }
    );
    eq(stacked.status, 200, "stacked promo + 2 loyalty rewards checkout succeeds");
    eq(stacked.couponMints, 1, "stacked checkout mints one ephemeral Stripe coupon");
    eq(stacked.couponParams.get("amount_off"), "1780", "ephemeral coupon folds 15% + 2x$5 = 1780c");
    eq(
      stacked.sessionParams.get("allow_promotion_codes"),
      null,
      "stacked checkout disables hosted allow_promotion_codes"
    );
    eq(
      stacked.sessionParams.get("metadata[promo_redemption_ids]"),
      "promo_WELCOME15,promo_ALT-1,promo_ALT-2",
      "session metadata records all stacked promo IDs"
    );
    const heldRows = await db
      .prepare(
        "SELECT promo_id, state FROM promo_redemptions WHERE session_id = ? ORDER BY promo_id"
      )
      .bind("cs_test_mock_session")
      .all();
    eq(
      (heldRows.results || []).map((r) => [r.promo_id, r.state]),
      [
        ["promo_ALT-1", "active"],
        ["promo_ALT-2", "active"],
        ["promo_WELCOME15", "active"]
      ],
      "D1 reserves all 3 stacked promo IDs"
    );

    // 2) Red-team #1: 100%-off marketing promo + loyalty reward refused cleanly (no zero-value burn!)
    const db100 = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db100);
    const hundredPlusReward = await executeCheckout(
      {
        items: [{ id: "soap-bar", qty: 1 }],
        discount_code: "FREEALL",
        loyalty_reward_codes: ["ALT-1"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(hundredPlusReward.status, 400, "100%-off promo + loyalty reward is rejected cleanly");
    eq(
      hundredPlusReward.data && hundredPlusReward.data.promo && hundredPlusReward.data.promo.code,
      "ALT-1",
      "refusal identifies the wasted loyalty reward code"
    );
    const zeroBurnRows = await db100.prepare("SELECT COUNT(*) AS n FROM promo_redemptions").first();
    eq(Number(zeroBurnRows.n), 0, "no promo hold created when reward would be burned for $0");

    // 3) Red-team #1: over-stacked rewards exceeding cart subtotal refused cleanly
    const overStack = await executeCheckout(
      {
        items: [{ id: "tiny-balm", qty: 1 }],
        loyalty_reward_codes: ["ALT-1", "ALT-2", "ALT-3", "ALT-4"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(overStack.status, 400, "over-stacked rewards exceeding subtotal are rejected");
    eq(
      overStack.data && overStack.data.promo && overStack.data.promo.code,
      "ALT-4",
      "refusal identifies the excess 4th reward that would apply for $0"
    );

    // 4) Red-team #3: 1 reward in discount_code + 5 in loyalty_reward_codes capped at 5
    const sixBypass = await executeCheckout(
      {
        items: [{ id: "tallow-balm", qty: 3 }],
        discount_code: "ALT-1",
        loyalty_reward_codes: ["ALT-2", "ALT-3", "ALT-4", "ALT-5", "ALT-6"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(sixBypass.status, 400, "1 reward in discount_code + 5 in loyalty_reward_codes rejected");
    eq(
      sixBypass.data && sixBypass.data.promo && sixBypass.data.promo.code,
      "ALT-6",
      "6th reward code is named in rejection"
    );

    // 5) Red-team #4: post-marketing minimum_amount & %-off evaluation
    // $32 goods - HALF50 ($16) = $16 remaining < $20 minimum on ALT-MIN20
    const postMktMin = await executeCheckout(
      {
        items: [{ id: "soap-bar", qty: 2 }],
        discount_code: "HALF50",
        loyalty_reward_codes: ["ALT-MIN20"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(
      postMktMin.status,
      400,
      "loyalty reward minimum_amount evaluated against post-marketing balance"
    );
    eq(
      postMktMin.data && postMktMin.data.promo && postMktMin.data.promo.reason,
      "minimum_not_met",
      "refusal reason is minimum_not_met after marketing promo lowers subtotal"
    );
    // $32 goods - HALF50 ($16) = $16 remaining; 50% loyalty reward = $8 (not $16!), total = $24 (2400c)
    const postMktPct = await executeCheckout(
      {
        items: [{ id: "soap-bar", qty: 2 }],
        discount_code: "HALF50",
        loyalty_reward_codes: ["ALT-PCT50"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(postMktPct.status, 200, "stacked % loyalty reward applies to post-marketing subtotal");
    eq(
      postMktPct.couponParams.get("amount_off"),
      "2400",
      "HALF50 ($16) + 50% of remaining $16 ($8) = 2400c"
    );

    // 6) Non-loyalty code refused in loyalty_reward_codes
    const badStack = await executeCheckout(
      {
        items: [{ id: "soap-bar", qty: 2 }],
        loyalty_reward_codes: ["MARKETING10"]
      },
      { catalog: stackedCatalog, promoCodes, env: { STATE_DB: db100 } }
    );
    eq(badStack.status, 400, "non-loyalty marketing code rejected in loyalty_reward_codes");

    // 7) Red-team #2: settleRedemption isolates per-promo failures and propagates commit error for retry
    const workerMod = await import("../workers/checkout.js");
    const whSecret = "whsec_batch50_test";
    const makeSignedEvent = async (eventObj) => {
      const payload = JSON.stringify(eventObj);
      const ts = Math.floor(Date.now() / 1000);
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(whSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${ts}.${payload}`)
      );
      const hex = Array.from(new Uint8Array(sig))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return new Request("https://yallternativeliving.com/api/stripe-webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "stripe-signature": `t=${ts},v1=${hex}`
        },
        body: payload
      });
    };
    const dbRetry = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(dbRetry);
    // Wrap dbRetry.prepare so committing promo_FAIL throws while promo_OK succeeds!
    const realPrepare = dbRetry.prepare.bind(dbRetry);
    let failPromoCommit = true;
    const partialFailDb = {
      ...dbRetry,
      prepare(sql) {
        const stmt = realPrepare(sql);
        const origBind = stmt.bind.bind(stmt);
        return {
          ...stmt,
          bind(...args) {
            const bound = origBind(...args);
            const origRun = bound.run.bind(bound);
            return {
              ...bound,
              async run() {
                if (
                  failPromoCommit &&
                  /INSERT INTO promo_redemptions/i.test(sql) &&
                  args.includes("promo_FAIL")
                ) {
                  throw new Error("simulated D1 commit failure");
                }
                return origRun();
              }
            };
          }
        };
      }
    };
    const origFetchWh = global.fetch;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/promotion_codes/")) {
        const id = decodeURIComponent(u.split("/promotion_codes/")[1].split("?")[0]);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id,
            code: id.replace("promo_", ""),
            active: true,
            max_redemptions: 1,
            times_redeemed: 0,
            coupon: { id: "cpn_" + id }
          })
        };
      }
      if (u.includes("/line_items")) {
        return { ok: true, status: 200, json: async () => ({ data: [], has_more: false }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
      const whRes = await workerMod.default.fetch(
        await makeSignedEvent({
          id: "evt_batch50_partial_1",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_batch50_partial",
              payment_status: "paid",
              amount_total: 1000,
              amount_subtotal: 2000,
              currency: "usd",
              customer_details: { email: "buyer@example.com" },
              metadata: {
                promo_id: "promo_FAIL",
                promo_redemption_ids: "promo_FAIL,promo_OK",
                promo_via: "ephemeral_coupon",
                discount_code: "FAIL"
              }
            }
          }
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_batch50",
          STRIPE_WEBHOOK_SECRET: whSecret,
          GIFT_CARD_LEDGER: {
            idFromName: (n) => n,
            get: () => ({ fetch: async () => new Response("{}") })
          },
          STATE_DB: partialFailDb
        },
        { waitUntil: () => {} }
      );
      eq(whRes.status, 500, "settleRedemption commit failure returns 500 so Stripe retries");
      const okCommitted = await dbRetry
        .prepare("SELECT state FROM promo_redemptions WHERE session_id = ? AND promo_id = ?")
        .bind("cs_batch50_partial", "promo_OK")
        .first();
      eq(
        okCommitted && okCommitted.state,
        "committed",
        "failure on promo_FAIL does not prevent promo_OK from committing"
      );
    } finally {
      global.fetch = origFetchWh;
    }
  }

  /* ----------------------------------------------------------------------
     Batch 51 Wave 1: C1, H2, H3, H5, L1 regression tests
     ---------------------------------------------------------------------- */
  console.log("\nBatch 51 Wave 1 regressions (C1, H2, H3, H5, L1)");

  // C1 + H3: no allow_promotion_codes on Checkout or recovery; no hosted recovery with promo
  {
    const c1Catalog = {
      products: [{ id: "lavender-soak", name: "Lavender Soak", price: 18.0, category: "soaks" }],
      bundles: [],
      shop: mockCatalog.shop
    };
    const noPromo = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }] },
      { catalog: c1Catalog }
    );
    eq(noPromo.status, 200, "C1: no-promo untracked checkout succeeds");
    eq(
      noPromo.sessionParams.get("allow_promotion_codes"),
      null,
      "C1: allow_promotion_codes is never sent on Checkout Session"
    );
    eq(
      noPromo.sessionParams.get("after_expiration[recovery][allow_promotion_codes]"),
      null,
      "C1: after_expiration[recovery][allow_promotion_codes] is never sent"
    );
    eq(
      noPromo.sessionParams.get("after_expiration[recovery][enabled]"),
      "true",
      "H3: clean untracked no-promo checkout may still enable hosted recovery"
    );

    const withPromo = await executeCheckout(
      { items: [{ id: "lavender-soak", qty: 1 }], discount_code: "WAVE1" },
      {
        catalog: c1Catalog,
        promoCodes: { WAVE1: mockPromo("WAVE1", { percent: 10 }) }
      }
    );
    eq(withPromo.status, 200, "H3: promo checkout succeeds");
    eq(
      withPromo.sessionParams.get("after_expiration[recovery][enabled]"),
      null,
      "H3: hosted recovery is disabled when promo code is applied"
    );
  }

  // C1: deactivatePromotionCode returning false triggers webhook retry (500)
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const workerMod = await import("../workers/checkout.js");
    const whSecret = "whsec_batch51_deact";
    const makeSignedEvent = async (eventObj) => {
      const payload = JSON.stringify(eventObj);
      const ts = Math.floor(Date.now() / 1000);
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(whSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${ts}.${payload}`)
      );
      const hex = Array.from(new Uint8Array(sig))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return new Request("https://yallternativeliving.com/api/stripe-webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "stripe-signature": `t=${ts},v1=${hex}`
        },
        body: payload
      });
    };
    const dbC1 = makeD1(new DatabaseSync(":memory:"));
    const { applyMigrations: applyMigC1 } = await import("../workers/migrations-runner.js");
    const { reservePromoRedemption: resPromoC1 } =
      await import("../workers/state/promo-redemptions.js");
    await applyMigC1(dbC1);
    await resPromoC1(dbC1, {
      sessionId: "cs_c1_deact_false",
      promoId: "promo_SINGLE",
      couponId: "coup_SINGLE",
      code: "SINGLE1"
    });
    const origFetch = global.fetch;
    global.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("/promotion_codes/promo_SINGLE") && (!opts || opts.method !== "POST")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "promo_SINGLE",
            code: "SINGLE1",
            active: true,
            max_redemptions: 1,
            times_redeemed: 0,
            coupon: { id: "coup_SINGLE", max_redemptions: 1, times_redeemed: 0 }
          })
        };
      }
      if (u.includes("/promotion_codes/promo_SINGLE") && opts && opts.method === "POST") {
        // Simulate transient refusal returning active: true -> deactivatePromotionCode returns false
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "promo_SINGLE", active: true })
        };
      }
      if (u.includes("/line_items")) {
        return { ok: true, status: 200, json: async () => ({ data: [], has_more: false }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
      const res = await workerMod.default.fetch(
        await makeSignedEvent({
          id: "evt_c1_deact_false_1",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_c1_deact_false",
              payment_status: "paid",
              amount_total: 1000,
              amount_subtotal: 2000,
              currency: "usd",
              customer_details: { email: "buyer@example.com" },
              metadata: {
                promo_id: "promo_SINGLE",
                promo_via: "ephemeral_coupon",
                discount_code: "SINGLE1"
              }
            }
          }
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_c1",
          STRIPE_WEBHOOK_SECRET: whSecret,
          GIFT_CARD_LEDGER: {
            idFromName: (n) => n,
            get: () => ({ fetch: async () => new Response("{}") })
          },
          STATE_DB: dbC1
        },
        { waitUntil: () => {} }
      );
      eq(
        res.status,
        500,
        "C1: deactivatePromotionCode returning false triggers 500 for Stripe retry"
      );
    } finally {
      global.fetch = origFetch;
    }
  }

  // H2: calculateExpressTax shrinking-denominator discount pro-rating [$30, $30, $5] - $50 = $15
  {
    const workerMod = await import("../workers/checkout.js");
    const taxCatalog = {
      products: [
        { id: "item-a", name: "Item A", price: 30.0, category: "salves" },
        { id: "item-b", name: "Item B", price: 30.0, category: "salves" },
        { id: "item-c", name: "Item C", price: 5.0, category: "salves" },
        { id: "yallternative-gift-card", name: "Gift Card", price: 10.0, category: "gift-cards" }
      ],
      bundles: [],
      shop: { ...mockCatalog.shop, freeShippingThreshold: 0 }
    };
    const origFetch = global.fetch;
    let capturedTaxBody = null;
    global.fetch = async (url, opts) => {
      const u = String(url);
      if (u.endsWith("/assets/data/products.json")) {
        return { ok: true, status: 200, json: async () => taxCatalog };
      }
      if (u.endsWith("/assets/data/content.json")) {
        return { ok: true, status: 200, json: async () => ({ site: { enablePromoCodes: true } }) };
      }
      if (u.includes("/promotion_codes?code=FIFTYOFF")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [mockPromo("FIFTYOFF", { amountCents: 5000 })] })
        };
      }
      if (u.includes("/tax/calculations")) {
        capturedTaxBody = opts && opts.body ? new URLSearchParams(opts.body.toString()) : null;
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "taxcalc_h2", tax_amount_exclusive: 105 })
        };
      }
      if (u.includes("/payment_intents")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "pi_h2_tax", client_secret: "pi_h2_tax_secret" })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
      const res = await workerMod.default.fetch(
        new Request("https://yallternativeliving.com/api/express-checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [
              { id: "item-a", qty: 1 },
              { id: "item-b", qty: 1 },
              { id: "item-c", qty: 1 }
            ],
            discount_code: "FIFTYOFF",
            shippingAddress: {
              country: "US",
              state: "SC",
              postal_code: "29356",
              city: "Landrum",
              line1: "100 Main St"
            }
          })
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_h2",
          STRIPE_TAX_ENABLED: "true"
        },
        { waitUntil: () => {} }
      );
      eq(res.status, 200, "H2: express checkout with tax + $50 discount succeeds");
      assert(capturedTaxBody, "H2: captured /tax/calculations payload");
      if (capturedTaxBody) {
        const lineAmounts = [0, 1, 2].map((i) =>
          Number(capturedTaxBody.get(`line_items[${i}][amount]`))
        );
        eq(
          lineAmounts.reduce((a, b) => a + b, 0),
          1500,
          "H2: sum(netAmount) equals exact $15.00 (6500 - 5000)"
        );
        assert(
          lineAmounts.every((n) => n >= 0),
          "H2: no negative taxable line amount"
        );
      }
    } finally {
      global.fetch = origFetch;
    }
  }

  // H3: recovered full-price session webhook ignores cloned promo/gift-card metadata
  {
    const { extractSessionPromoIds } = await import("../workers/routes/stripe.js");
    const recoveredSession = {
      id: "cs_recovered_full_price",
      recovered_from: "cs_original_expired",
      payment_status: "paid",
      amount_total: 2000,
      amount_subtotal: 2000,
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
      customer_details: { email: "recovered@example.com" },
      metadata: {
        promo_id: "promo_CLONED",
        discount_code: "CLONED10",
        promo_discount_cents: "500",
        gift_card_amount_applied_cents: "1000",
        gift_card_redemptions: JSON.stringify([
          { c: "YALL-AAAA-BBBB-CCCC", a: 1000, g: 1000, s: 0 }
        ])
      }
    };
    eq(
      extractSessionPromoIds(recoveredSession),
      [],
      "H3: extractSessionPromoIds ignores cloned metadata.promo_id on recovered session"
    );
  }

  // H5: Express attendee save + duplicate workshop seat aggregation & 20-seat cap + save-failure unwind
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const workerMod = await import("../workers/checkout.js");
    const dbH5 = makeD1(new DatabaseSync(":memory:"));
    const { applyMigrations: applyMigH5 } = await import("../workers/migrations-runner.js");
    const { getAttendeesForSession } = await import("../workers/state/workshop-attendees.js");
    await applyMigH5(dbH5);
    const wsCatalog = {
      products: [],
      bundles: [],
      shop: mockCatalog.shop
    };
    const wsEvents = {
      upcoming: [],
      workshops: [
        {
          id: "ws-herbal",
          name: "Herbal Class",
          date: "2027-08-15",
          price: 40,
          spots: 25
        }
      ]
    };
    const origFetch = global.fetch;
    global.fetch = async (url, opts) => {
      const u = String(url);
      if (u.endsWith("/assets/data/products.json")) {
        return { ok: true, status: 200, json: async () => wsCatalog };
      }
      if (u.endsWith("/assets/data/events.json")) {
        return { ok: true, status: 200, json: async () => wsEvents };
      }
      if (u.endsWith("/assets/data/content.json")) {
        return { ok: true, status: 200, json: async () => ({ site: { enablePromoCodes: true } }) };
      }
      if (
        u.includes("/payment_intents") &&
        opts &&
        opts.method === "POST" &&
        !u.includes("/cancel")
      ) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "pi_h5_ws", client_secret: "pi_h5_ws_secret" })
        };
      }
      return { ok: true, status: 200, json: async () => ({ status: "canceled" }) };
    };
    try {
      // Duplicate lines summing to 2 seats -> continuous seatIndex 0, 1
      const okRes = await workerMod.default.fetch(
        new Request("https://yallternativeliving.com/api/express-checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [
              {
                id: "ticket-ws-herbal",
                qty: 1,
                attendees: [{ useBuyer: true, allergies: "Mint" }]
              },
              {
                id: "ticket-ws-herbal",
                qty: 1,
                attendees: [{ useBuyer: false, name: "Alex Guest", allergies: "Lavender" }]
              }
            ]
          })
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_h5",
          STATE_DB: dbH5
        },
        { waitUntil: () => {} }
      );
      eq(okRes.status, 200, "H5: express workshop checkout succeeds");
      const savedRows = await getAttendeesForSession(dbH5, "pi_h5_ws", { includePending: true });
      eq(savedRows.length, 2, "H5: express checkout saves both pending attendee rows");
      if (savedRows.length >= 2) {
        eq(savedRows[0].seat_index, 0, "H5: first line seat_index is 0");
        eq(savedRows[1].seat_index, 1, "H5: duplicate workshop line continues at seat_index 1");
        eq(savedRows[1].allergy_notes, "Lavender", "H5: second line allergy note preserved");
      }

      // Duplicate lines summing to 21 seats (> 20 cap) -> rejected 400 too_many_attendees
      const overCapRes = await workerMod.default.fetch(
        new Request("https://yallternativeliving.com/api/express-checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [
              { id: "ticket-ws-herbal", qty: 15 },
              { id: "ticket-ws-herbal", qty: 6 }
            ]
          })
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_h5",
          STATE_DB: dbH5
        },
        { waitUntil: () => {} }
      );
      eq(overCapRes.status, 400, "H5: duplicate workshop lines > 20 seats rejected with 400");
      const overCapData = await overCapRes.json();
      eq(
        overCapData.errorCode,
        "too_many_attendees",
        "H5: duplicate workshop lines > 20 seats returns too_many_attendees"
      );

      // Save-failure unwind on handleCheckout expires Stripe session
      let expiredUrl = "";
      global.fetch = async (url, opts) => {
        const u = String(url);
        if (u.endsWith("/assets/data/products.json")) {
          return { ok: true, status: 200, json: async () => wsCatalog };
        }
        if (u.endsWith("/assets/data/events.json")) {
          return { ok: true, status: 200, json: async () => wsEvents };
        }
        if (u.endsWith("/assets/data/content.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ site: { enablePromoCodes: true } })
          };
        }
        if (u.includes("/checkout/sessions") && u.includes("/expire")) {
          expiredUrl = u;
          return { ok: true, status: 200, json: async () => ({ status: "expired" }) };
        }
        if (u.includes("/checkout/sessions") && opts && opts.method === "POST") {
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: "cs_h5_unwind", url: "https://checkout.stripe.com/test" })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };
      let sawAttInsert = false;
      const failingBatchDb = {
        prepare(sql) {
          if (
            typeof sql === "string" &&
            sql.includes("INSERT OR REPLACE INTO workshop_attendees")
          ) {
            sawAttInsert = true;
          }
          return dbH5.prepare(sql);
        },
        async batch(stmts) {
          if (sawAttInsert) {
            sawAttInsert = false;
            throw new Error("simulated attendee batch failure");
          }
          return dbH5.batch(stmts);
        }
      };
      const unwindRes = await workerMod.default.fetch(
        new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "ticket-ws-herbal", qty: 1, attendees: [{ useBuyer: true }] }]
          })
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_h5",
          STATE_DB: failingBatchDb
        },
        { waitUntil: () => {} }
      );
      eq(unwindRes.status, 400, "H5: savePendingAttendees failure returns 400 checkout_failed");
      assert(
        expiredUrl.includes("cs_h5_unwind/expire"),
        "H5: savePendingAttendees failure unwinds/expires the created Stripe session"
      );
    } finally {
      global.fetch = origFetch;
    }
  }

  // Batch 57: loadCatalog fetches products.json and events.json concurrently, and
  // pickup checkout reuses catalog.events without a second events.json fetch.
  {
    const internals = await import("../workers/checkout-internals.js");
    const started = [];
    let releaseProducts;
    let releaseEvents;
    const productsGate = new Promise((r) => {
      releaseProducts = r;
    });
    const eventsGate = new Promise((r) => {
      releaseEvents = r;
    });
    const origFetch = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        started.push("products");
        if (started.includes("events")) {
          releaseProducts();
          releaseEvents();
        }
        await productsGate;
        return new Response(JSON.stringify(mockCatalog), {
          status: 200,
          headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
        });
      }
      if (s.includes("/assets/data/events.json")) {
        started.push("events");
        if (started.includes("products")) {
          releaseProducts();
          releaseEvents();
        }
        await eventsGate;
        return new Response(
          JSON.stringify({
            upcoming: [
              {
                id: "mkt-1",
                name: "Test Market",
                date: "2030-05-10",
                dateLabel: "May 10, 2030",
                location: "Landrum, SC",
                zip: "29356"
              }
            ],
            workshops: []
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
          }
        );
      }
      return new Response("{}", { status: 404 });
    };
    try {
      const cat = await Promise.race([
        internals.loadCatalog({ SITE_ORIGIN: "https://example.test" }, null),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("loadCatalog awaited sequentially")), 1000)
        )
      ]);
      eq(
        Object.prototype.propertyIsEnumerable.call(cat, "events"),
        false,
        "loadCatalog attaches events as non-enumerable"
      );
      eq(
        Array.isArray(cat.events && cat.events.upcoming),
        true,
        "loadCatalog exposes preloaded events.upcoming"
      );
    } finally {
      global.fetch = origFetch;
    }

    let eventsFetches = 0;
    let taxChecks = 0;
    let catalogDone = false;
    let taxStartedWhileCatalogPending = false;
    const origFetch2 = global.fetch;
    global.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        await new Promise((r) => setTimeout(r, 25));
        catalogDone = true;
        return new Response(JSON.stringify(mockCatalog), {
          status: 200,
          headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
        });
      }
      if (s.includes("/assets/data/events.json")) {
        eventsFetches++;
        return new Response(
          JSON.stringify({
            upcoming: [
              {
                id: "mkt-1",
                name: "Test Market",
                date: "2030-05-10",
                dateLabel: "May 10, 2030",
                location: "Landrum, SC",
                zip: "29356"
              }
            ],
            workshops: []
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
          }
        );
      }
      if (s.includes("/v1/tax/settings")) {
        taxChecks++;
        if (!catalogDone) taxStartedWhileCatalogPending = true;
        return new Response(JSON.stringify({ status: "pending" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/v1/checkout/sessions") && init && init.method === "POST") {
        return new Response(
          JSON.stringify({ id: "cs_parallel_1", url: "https://checkout.stripe.com/c/pay/cs_p1" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch2(url, init);
    };
    try {
      const pickupRes = await worker.fetch(
        new Request("https://yallternativeliving.com/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://yallternativeliving.com"
          },
          body: JSON.stringify({
            items: [{ id: "lavender-soak", qty: 1 }],
            pickupMarket: "Test Market — May 10, 2030 (Landrum, SC)"
          })
        }),
        {
          SITE_ORIGIN: "https://yallternativeliving.com",
          STRIPE_SECRET_KEY: "sk_test_parallel"
        },
        { waitUntil: () => {} }
      );
      eq(pickupRes.status, 200, "parallel pickup checkout succeeds");
      eq(eventsFetches, 1, "pickup checkout fetches events.json only once");
      assert(taxChecks >= 1, "pickup checkout probes Stripe tax settings");
      assert(
        taxStartedWhileCatalogPending,
        "handleCheckout starts isTaxEnabled concurrently with loadCatalog"
      );
    } finally {
      global.fetch = origFetch2;
    }
  }

  console.log(`\nworker-checkout.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) {
    process.exit(failed ? 1 : 0);
  }
  return { passed, failed };
}

if (require.main === module) {
  runWorkerCheckoutTests().catch((err) => {
    console.error("Worker checkout test suite error:", err);
    process.exit(1);
  });
}

module.exports = { runWorkerCheckoutTests, executeCheckout, mockPromo, mockCatalog };

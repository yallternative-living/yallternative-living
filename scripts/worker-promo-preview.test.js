/**
 * @fileoverview POST /api/promo-preview (workers/routes/promo-preview.js) and
 * the way checkout.js attaches a validated promo code to the session.
 *
 *   1. the preview: valid percent, valid amount, minimum not met, expired /
 *      inactive / exhausted, unknown, malformed, a gift-card string, the
 *      limiter, the CMS switch, Stripe unreachable
 *   2. evaluatePromotion on its own (the verdict table)
 *   3. checkout: `discounts[0][promotion_code]` only when appropriate -- never
 *      with a gift card (one-or-the-other, said structurally), never when the
 *      code is dead, never with `allow_promotion_codes` alongside it
 *
 * Stripe is a mocked fetch, as in scripts/worker-checkout.test.js; the
 * limiter is the real RateLimitCounter over the in-memory Durable Object.
 *
 * Run: node scripts/worker-promo-preview.test.js
 */

const workerModule = require("../workers/checkout.js");
const worker = workerModule.default || workerModule;
const promo = require("../workers/routes/promo-preview.js");
const { makeNamespace } = require("./lib/d1-emulator.js");
const { executeCheckout, mockPromo, mockCatalog } = require("./worker-checkout.test.js");

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function assert(condition, label) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

const ORIGIN = "https://yallternativeliving.com";
const CART = [{ id: "lavender-soak", qty: 1 }]; // $18.00 -> 1800 cents

/**
 * POST one preview through the real Worker router.
 *
 * @param {object} body
 * @param {object} options
 *   `promoCodes`   {CODE: promotion code object} Stripe knows (mockPromo)
 *   `bareCoupon`   answer the lookup with the coupon as a bare id, so the
 *                  Worker has to fetch /coupons/{id} itself
 *   `stripeDown`   every Stripe call fails
 *   `site`         the `site` object content.json serves (default: none)
 *   `env`          bindings merged over the defaults
 *   `headers`      extra request headers
 *   `rawBody`      send this string instead of JSON.stringify(body)
 */
async function executePreview(body, options = {}) {
  const calls = { promo: [], coupons: [] };
  const env = {
    STRIPE_SECRET_KEY: options.noKey ? undefined : "sk_test_mock_12345",
    SITE_ORIGIN: ORIGIN,
    ...(options.env || {})
  };
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("products.json")) {
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.catalog || mockCatalog
      };
    }
    if (u.includes("events.json")) {
      if (!options.events) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => options.events
      };
    }
    if (u.includes("content.json")) {
      if (!options.site) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        clone: () => ({ body: null }),
        json: async () => ({ site: options.site })
      };
    }
    if (u.includes("api.stripe.com/v1/promotion_codes")) {
      calls.promo.push(u);
      if (options.stripeDown) return { ok: false, status: 500, json: async () => ({}) };
      const wanted = new URL(u).searchParams.get("code");
      const known = options.promoCodes || {};
      const match = Object.keys(known).find((c) => c.toUpperCase() === String(wanted || ""));
      let rows = match ? [known[match]] : [];
      if (options.bareCoupon) {
        rows = rows.map((row) => {
          const { coupon, ...rest } = row;
          return { ...rest, promotion: { type: "coupon", coupon: coupon.id } };
        });
      }
      return { ok: true, status: 200, json: async () => ({ object: "list", data: rows }) };
    }
    if (u.includes("api.stripe.com/v1/coupons/")) {
      calls.coupons.push(u);
      const id = decodeURIComponent(u.split("/").pop());
      const known = options.promoCodes || {};
      const owner = Object.values(known).find((row) => (row.coupon || {}).id === id);
      const coupon = owner ? owner.coupon : (options.coupons || {})[id];
      if (!coupon) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => coupon };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const req = new Request(`${ORIGIN}/api/promo-preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        ...(options.headers || {})
      },
      body: options.rawBody !== undefined ? options.rawBody : JSON.stringify(body)
    });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    return { status: res.status, data: await res.json(), calls };
  } finally {
    global.fetch = originalFetch;
  }
}

async function run() {
  console.log("Running promo-preview tests...");

  /* ---------------------------------------------------- 1. the preview */
  {
    const r = await executePreview(
      { code: "welcome10", items: CART },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(r.status, 200, "valid percent code: HTTP 200");
    eq(
      r.data,
      {
        valid: true,
        code: "WELCOME10",
        kind: "percent",
        percentOff: 10,
        amountOffCents: null,
        minimumAmountCents: 0,
        restrictions: { firstTimeOnly: false },
        estimatedDiscountCents: 180,
        subtotalCents: 1800
      },
      "valid percent code: the full contract, estimated over checkout's own priced lines"
    );
    assert(
      !JSON.stringify(r.data).includes("promo_WELCOME10") &&
        !JSON.stringify(r.data).includes("coupon_WELCOME10"),
      "the promotion and coupon ids never reach the browser"
    );
    assert(
      r.calls.promo[0].includes("code=WELCOME10") && r.calls.promo[0].includes("active=true"),
      "Stripe is asked for the upper-cased code, active ones only"
    );
  }
  {
    const r = await executePreview(
      { code: "FIVEOFF", items: CART },
      {
        promoCodes: {
          FIVEOFF: mockPromo("FIVEOFF", { amountCents: 500, firstTimeOnly: true })
        }
      }
    );
    eq(r.data.valid, true, "valid amount code: valid");
    eq(r.data.kind, "amount", "valid amount code: kind");
    eq(r.data.amountOffCents, 500, "valid amount code: amountOffCents");
    eq(r.data.percentOff, null, "valid amount code: no percent");
    eq(r.data.estimatedDiscountCents, 500, "valid amount code: estimate");
    eq(
      r.data.restrictions,
      { firstTimeOnly: true },
      "valid amount code: the first-order restriction is reported, not enforced here"
    );
  }
  {
    // A $5-off code on a $3 line is worth $3, never a negative total.
    const r = await executePreview(
      { code: "FIVEOFF", items: [{ id: "frankincense-salve", qty: 1, variant: "1oz" }] },
      { promoCodes: { FIVEOFF: mockPromo("FIVEOFF", { amountCents: 5000 }) } }
    );
    eq(r.data.valid, true, "amount larger than the goods: still valid");
    eq(r.data.estimatedDiscountCents, 1399, "...capped at the goods subtotal");
  }
  {
    const r = await executePreview(
      { code: "BIG25", items: CART },
      { promoCodes: { BIG25: mockPromo("BIG25", { percent: 25, minimumCents: 5000 }) } }
    );
    eq(r.status, 200, "minimum not met: HTTP 200");
    eq(r.data.valid, false, "minimum not met: not valid");
    eq(r.data.reason, "minimum_not_met", "minimum not met: reason");
    eq(r.data.minimumAmountCents, 5000, "minimum not met: the minimum is reported");
    eq(
      r.data.error,
      "This code needs a subtotal of at least $50.",
      "minimum not met: curated copy"
    );
    const enough = await executePreview(
      { code: "BIG25", items: [{ id: "lavender-soak", qty: 3 }] },
      { promoCodes: { BIG25: mockPromo("BIG25", { percent: 25, minimumCents: 5000 }) } }
    );
    eq(enough.data.valid, true, "...and valid once the cart reaches it");
    eq(enough.data.estimatedDiscountCents, 1350, "...25% of $54");
    eq(enough.data.minimumAmountCents, 5000, "...with the minimum still reported");
  }
  {
    const r = await executePreview(
      { code: "OLD", items: CART },
      { promoCodes: { OLD: mockPromo("OLD", { percent: 10, active: false }) } }
    );
    eq(
      r.data,
      { valid: false, reason: "expired", error: promo.PROMO_COPY.expired },
      "inactive code"
    );
    const past = await executePreview(
      { code: "PAST", items: CART },
      { promoCodes: { PAST: mockPromo("PAST", { percent: 10, expiresAt: 1000 }) } }
    );
    eq(past.data.reason, "expired", "expired code");
    const used = await executePreview(
      { code: "USED", items: CART },
      {
        promoCodes: {
          USED: mockPromo("USED", { percent: 10, maxRedemptions: 1, timesRedeemed: 1 })
        }
      }
    );
    eq(used.data.reason, "expired", "a single-use code that was used");
    const dead = await executePreview(
      { code: "DEAD", items: CART },
      { promoCodes: { DEAD: mockPromo("DEAD", { percent: 10, couponValid: false }) } }
    );
    eq(dead.data.reason, "expired", "a code whose coupon is no longer valid");
  }
  {
    const r = await executePreview({ code: "NOPE", items: CART }, { promoCodes: {} });
    eq(r.status, 200, "unknown code: HTTP 200");
    eq(
      r.data,
      { valid: false, reason: "unknown", error: promo.PROMO_COPY.unknown },
      "unknown code"
    );
  }
  {
    for (const bad of ["", "   ", "A", "BAD CODE!", "x".repeat(41), 42, null, { code: 1 }]) {
      const r = await executePreview(
        { code: bad, items: CART },
        { promoCodes: { BADCODE: mockPromo("BADCODE", { percent: 10 }) } }
      );
      eq(r.status, 200, `malformed ${JSON.stringify(bad)}: HTTP 200`);
      eq(r.data.reason, "malformed", `malformed ${JSON.stringify(bad)}: reason`);
      eq(r.calls.promo.length, 0, `malformed ${JSON.stringify(bad)}: costs no Stripe lookup`);
    }
    const spaced = await executePreview(
      { code: " wel come10 ", items: CART },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(spaced.data.valid, true, "pasted spacing is stripped before the lookup");
    const gc = await executePreview({ code: "YALL-AAAA-BBBB-CCCC", items: CART });
    eq(gc.data.reason, "gift_card", "a gift-card string is pointed at the gift card box");
    eq(gc.calls.promo.length, 0, "...without a Stripe lookup");
    const noJson = await executePreview(null, { rawBody: "{not json" });
    eq(noJson.status, 400, "a body that is not JSON is a 400");
    eq(noJson.data.error, "Please enter a promo code.", "...with shopper-safe copy");
  }
  {
    // An unsellable cart is refused with checkout's own sentence.
    const r = await executePreview(
      { code: "WELCOME10", items: [{ id: "sold-out-soak", qty: 1 }] },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(r.data.reason, "cart_invalid", "a cart checkout would refuse: cart_invalid");
    eq(r.data.error, "Sold out: Sold Out Soak", "...with checkout's own sentence");
    const empty = await executePreview(
      { code: "WELCOME10", items: [] },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(empty.data.reason, "cart_invalid", "an empty cart has nothing to discount");
  }
  {
    // Coupon as a bare id (the nested `promotion.coupon` shape): fetched.
    const r = await executePreview(
      { code: "NESTED", items: CART },
      { promoCodes: { NESTED: mockPromo("NESTED", { percent: 15 }) }, bareCoupon: true }
    );
    eq(r.data.valid, true, "a promotion code carrying its coupon as an id is resolved");
    eq(r.data.estimatedDiscountCents, 270, "...to the right coupon");
    eq(r.calls.coupons.length, 1, "...with one coupon fetch");
  }
  {
    const r = await executePreview(
      { code: "WELCOME10", items: CART },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) }, stripeDown: true }
    );
    eq(r.status, 200, "Stripe unreachable: HTTP 200");
    eq(r.data.reason, "unavailable", "Stripe unreachable: unavailable, never 'not valid'");
    const noKey = await executePreview({ code: "WELCOME10", items: CART }, { noKey: true });
    eq(noKey.data.reason, "unavailable", "no STRIPE_SECRET_KEY: unavailable");
    eq(noKey.calls.promo.length, 0, "...without a lookup");
  }
  {
    // The CMS switch.
    const off = await executePreview(
      { code: "WELCOME10", items: CART },
      {
        promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) },
        site: { enablePromoCodes: false }
      }
    );
    eq(off.status, 200, "site.enablePromoCodes false: HTTP 200");
    eq(off.data.reason, "disabled", "site.enablePromoCodes false: disabled");
    eq(off.calls.promo.length, 0, "...and Stripe is not asked");
    const on = await executePreview(
      { code: "WELCOME10", items: CART },
      {
        promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) },
        site: { enablePromoCodes: true }
      }
    );
    eq(on.data.valid, true, "site.enablePromoCodes true: works");
    const unset = await executePreview(
      { code: "WELCOME10", items: CART },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) }, site: {} }
    );
    eq(unset.data.valid, true, "site.enablePromoCodes absent: on by default");
  }
  {
    // The limiter: 5 a minute per client, then 429, fail-open without a backend.
    const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
    const limiterEnv = { RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter) };
    const ip = "203.0.113.5";
    const opts = {
      promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) },
      env: limiterEnv,
      headers: { "X-Forwarded-For": ip }
    };
    let last = null;
    for (let i = 0; i < promo.PROMO_PREVIEW_RATE_LIMIT.limit; i++) {
      last = await executePreview({ code: "WELCOME10", items: CART }, opts);
    }
    eq(last.status, 200, "lookups up to the limit succeed");
    const over = await executePreview({ code: "WELCOME10", items: CART }, opts);
    eq(over.status, 429, "one more in the same minute is rate limited");
    eq(over.data.reason, "rate_limited", "...with the reason named");
    eq(over.data.error, promo.PROMO_COPY.rate_limited, "...and shopper-safe copy");
    eq(over.calls.promo.length, 0, "...and never reaches Stripe");
    const malformed = await executePreview({ code: "!", items: CART }, opts);
    eq(malformed.data.reason, "malformed", "a malformed guess is answered even when throttled");
    const other = await executePreview(
      { code: "WELCOME10", items: CART },
      { ...opts, headers: { "X-Forwarded-For": "198.51.100.7" } }
    );
    eq(other.status, 200, "another client is not affected");
    const open = await executePreview(
      { code: "WELCOME10", items: CART },
      { ...opts, env: {}, headers: { "X-Forwarded-For": ip } }
    );
    eq(open.status, 200, "with no limiter backend the preview fails open");
  }

  /* --------------------------------------- 2. evaluatePromotion itself */
  {
    const now = 1_800_000_000_000;
    const percent = mockPromo("P", { percent: 33 });
    eq(promo.evaluatePromotion(percent, 1001, now).estimatedDiscountCents, 330, "33% of $10.01");
    eq(promo.evaluatePromotion(percent, 0, now).estimatedDiscountCents, 0, "33% of nothing");
    eq(
      promo.evaluatePromotion(mockPromo("P", { percent: 150 }), 1000, now).estimatedDiscountCents,
      1000,
      "a percent over 100 is capped at the goods"
    );
    eq(
      promo.evaluatePromotion(mockPromo("E", { amountCents: 500, currency: "eur" }), 1000, now)
        .reason,
      "not_applicable",
      "an amount-off coupon in another currency"
    );
    const limited = mockPromo("L", { percent: 10 });
    limited.coupon.applies_to = { products: ["prod_123"] };
    eq(
      promo.evaluatePromotion(limited, 1000, now).reason,
      "not_applicable",
      "a coupon limited to specific Stripe products (line items here are ad-hoc prices)"
    );
    const nothing = mockPromo("N", {});
    eq(promo.evaluatePromotion(nothing, 1000, now).reason, "not_applicable", "no discount at all");
    eq(
      promo.evaluatePromotion(mockPromo("R", { percent: 10 }), 1000, now).valid,
      true,
      "plain 10% is valid"
    );
    const byDate = mockPromo("D", { percent: 10 });
    byDate.coupon.redeem_by = Math.floor(now / 1000) - 60;
    eq(promo.evaluatePromotion(byDate, 1000, now).reason, "expired", "coupon redeem_by passed");
    eq(promo.evaluatePromotion(null, 1000, now).reason, "expired", "nothing at all is expired");
    eq(promo.evaluatePromotion({ ...percent, coupon: null }, 1000, now).valid, false, "no coupon");
  }
  {
    eq(promo.normalizePromoCode(" yall-10 "), "YALL-10", "normalize: trims, upper-cases");
    eq(promo.normalizePromoCode("A"), "", "normalize: one character is not a code");
    eq(promo.normalizePromoCode("-AB"), "", "normalize: cannot start with a dash");
    eq(promo.normalizePromoCode("AB_C"), "", "normalize: underscores are refused");
    eq(promo.normalizePromoCode("A".repeat(40)), "A".repeat(40), "normalize: 40 is allowed");
    eq(promo.normalizePromoCode("A".repeat(41)), "", "normalize: 41 is not");
    eq(
      promo.copyFor("minimum_not_met", { amount: "$50" }),
      promo.PROMO_COPY.minimum_not_met.replace("{amount}", "$50"),
      "copyFor fills the amount"
    );
    eq(promo.copyFor("nonsense"), promo.PROMO_COPY.unknown, "copyFor falls back to 'unknown'");
  }

  /* ----------------------------------------------------- 3. checkout */
  const codes = { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) };
  {
    const r = await executeCheckout(
      { items: CART, discount_code: "welcome10" },
      { promoCodes: codes }
    );
    eq(r.status, 200, "checkout with a live code: HTTP 200");
    eq(
      r.sessionParams.get("discounts[0][promotion_code]"),
      "promo_WELCOME10",
      "...attaches the promotion code id as the session's one discount"
    );
    eq(r.sessionParams.get("discounts[0][coupon]"), null, "...and no coupon");
    eq(r.sessionParams.get("allow_promotion_codes"), null, "...and no code box on Stripe's page");
    eq(
      r.sessionParams.get("after_expiration[recovery][allow_promotion_codes]"),
      null,
      "...and recovery sessions never enable unguarded hosted promo codes"
    );
    eq(
      r.sessionParams.get("after_expiration[recovery][enabled]"),
      null,
      "...and hosted recovery is disabled when a promo is attached"
    );
    eq(r.sessionParams.get("metadata[discount_code]"), "WELCOME10", "...metadata keeps the code");
    eq(
      r.data.promo,
      { code: "WELCOME10", applied: true, estimatedDiscountCents: 180 },
      "...and the answer says so"
    );
    eq(r.promoLookups.length, 1, "...after exactly one server-side lookup");
  }
  {
    // Promo code + gift card now stack into one combined ephemeral coupon.
    const r = await executeCheckout(
      { items: CART, discount_code: "WELCOME10", gift_card_code: "YALL-AAAA-BBBB-CCCC" },
      { promoCodes: codes, cards: { "YALL-AAAA-BBBB-CCCC": 500 } }
    );
    eq(r.status, 200, "gift card + code: stacks and creates a session");
    eq(
      r.sessionParams.get("discounts[0][coupon]"),
      "ephemeral_coupon_123",
      "...attaching one combined ephemeral coupon"
    );
    eq(
      r.couponParams.get("amount_off"),
      "680",
      "...with promo ($1.80) + gift card ($5.00) combined"
    );
    eq(
      r.data.promo,
      { code: "WELCOME10", applied: true, estimatedDiscountCents: 180 },
      "...and reports the applied promo estimate"
    );
    eq(r.promoLookups.length, 1, "...after one server-side lookup");
  }
  {
    const r = await executeCheckout({ items: CART, discount_code: "NOPE" }, { promoCodes: codes });
    eq(r.status, 400, "a dead code refuses the checkout");
    eq(r.data.error, promo.PROMO_COPY.unknown, "...with curated copy");
    eq(r.data.promo, { code: "NOPE", applied: false, reason: "unknown" }, "...and the reason");
    eq(r.sessionParams, null, "...before any session exists");
    const min = await executeCheckout(
      { items: CART, discount_code: "BIG25" },
      { promoCodes: { BIG25: mockPromo("BIG25", { percent: 25, minimumCents: 5000 }) } }
    );
    eq(min.status, 400, "a code under its minimum refuses the checkout");
    eq(
      min.data.promo,
      { code: "BIG25", applied: false, reason: "minimum_not_met", minimumAmountCents: 5000 },
      "...naming the minimum"
    );
  }
  {
    // Stripe refuses the session for a reason of its own: the code is not
    // blamed, and the drawer keeps it.
    const r = await executeCheckout(
      { items: CART, discount_code: "WELCOME10" },
      { promoCodes: codes, sessionError: true }
    );
    eq(r.status, 400, "Stripe refusing the session for a generic reason is still a 400");
    eq(r.data.promo, undefined, "...that does not blame the code when Stripe did not");
  }
  {
    // Stripe refuses the code itself (a restriction only it can see).
    const r = await executeCheckout(
      { items: CART, discount_code: "WELCOME10" },
      { promoCodes: codes, promoRefused: true }
    );
    eq(r.status, 400, "Stripe refusing the promotion code refuses the checkout");
    eq(
      r.data.promo,
      { code: "WELCOME10", applied: false, reason: "rejected" },
      "...naming the code so the drawer drops it"
    );
    eq(r.data.error, promo.PROMO_COPY.rejected, "...with curated copy, never Stripe's");
  }
  {
    const r = await executeCheckout({ items: CART }, { promoCodes: codes });
    eq(r.sessionParams.get("discounts[0][promotion_code]"), null, "no code: no discount");
    eq(r.sessionParams.get("allow_promotion_codes"), null, "no code: Stripe's box stays off");
    eq(r.data.promo, undefined, "no code: nothing to report");
  }
  {
    // Stripe unreachable at checkout: refused (retryable), never full price.
    const r = await executeCheckout(
      { items: CART, discount_code: "WELCOME10" },
      { promoCodes: codes, promoLookupDown: true }
    );
    eq(r.status, 503, "Stripe unreachable for the lookup: 503");
    eq(r.data.promo, { code: "WELCOME10", applied: false, reason: "unavailable" }, "...retryable");
    eq(r.sessionParams, null, "...and no full-price session was created behind the shopper");
  }

  /* ------------------------------------- 4. never on a gift card (red team) */
  {
    // A percentage code on the shop's own gift card would sell stored value
    // below par: the card is minted at face value whatever was paid.
    const r = await executePreview(
      {
        code: "WELCOME10",
        items: [{ id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }, ...CART]
      },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(r.status, 200, "gift card in the cart: HTTP 200");
    eq(r.data.valid, false, "gift card in the cart: the code is refused");
    eq(r.data.reason, "gift_card_purchase", "...with its own reason");
    eq(r.calls.promo.length, 0, "...before Stripe is asked anything");
  }
  {
    // A code Stripe minted for ONE customer: Checkout refuses it for anyone
    // else, so the drawer must not show a discount first.
    const bound = mockPromo("MINE10", { percent: 10 });
    bound.customer = "cus_someone_else";
    const r = await executePreview(
      { code: "MINE10", items: CART },
      { promoCodes: { MINE10: bound } }
    );
    eq(r.data.valid, false, "a customer-bound code is refused at preview");
    eq(r.data.reason, "not_applicable", "...as not applicable");
  }
  {
    const r = await executeCheckout(
      {
        items: [{ id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }, ...CART],
        discount_code: "WELCOME10"
      },
      { promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) } }
    );
    eq(r.status, 400, "checkout: a code on a cart holding a gift card is refused");
    eq(r.sessionParams, null, "...and no session is created");
    eq(
      r.data.promo,
      { code: "WELCOME10", applied: false, reason: "gift_card_purchase" },
      "...saying why, structurally"
    );
    eq(r.promoLookups.length, 0, "...without asking Stripe for the code");
  }
  {
    const r = await executeCheckout(
      { items: [{ id: "yallternative-gift-card", qty: 1, variant: "Preset $25" }] },
      {}
    );
    eq(r.status, 200, "buying a gift card with no code: HTTP 200");
    eq(
      r.sessionParams.get("allow_promotion_codes"),
      null,
      "...and Stripe's own code box is off for that session too"
    );
    eq(
      r.sessionParams.get("after_expiration[recovery][enabled]"),
      null,
      "...and Stripe hosted recovery is disabled on gift-card sessions to prevent stale metadata/promo bypasses"
    );
  }
  {
    // The owner switched codes off after this tab loaded its drawer: a
    // refusal the drawer clears, never a 200 that lands on a full-price page.
    const r = await executeCheckout(
      { items: CART, discount_code: "WELCOME10" },
      {
        promoCodes: { WELCOME10: mockPromo("WELCOME10", { percent: 10 }) },
        site: { enablePromoCodes: false }
      }
    );
    eq(r.status, 400, "codes switched off + a code: refused");
    eq(r.sessionParams, null, "...no session");
    eq(
      r.data.promo,
      { code: "WELCOME10", applied: false, reason: "disabled" },
      "...with the reason the drawer maps to its own sentence"
    );
  }

  /* ------------------------------------------- 4. welcome codes: first order only
     Stripe's `first_time_transaction` restriction never fires for this shop:
     no session passes an existing Customer, and Stripe treats a session
     without one as a first-time transaction every time. So a subscriber who
     had already ordered could spend the welcome code on a later order. The
     Worker checks its own order records against the hashes the code was
     minted with, in the preview AND at checkout. */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { recordOrderRow } = await import("../workers/state/orders.js");
    const { hashEmail } = await import("../workers/state/retention.js");
    const freshDb = async () => {
      resetSchemaMemo();
      const db = makeD1(new DatabaseSync(":memory:"));
      await applyMigrations(db);
      return db;
    };
    const ownerHash = await hashEmail("returning@example.com");
    const welcome = (code) => ({
      ...mockPromo(code, { percent: 10, firstTimeOnly: true }),
      metadata: { purpose: "welcome", email_hash: ownerHash }
    });

    const orderedDb = await freshDb();
    await recordOrderRow(orderedDb, {
      sessionId: "cs_prior_order",
      email: "returning@example.com",
      amountTotal: 2400,
      items: []
    });
    const ordered = await orderedDb
      .prepare("SELECT COUNT(*) AS n FROM orders WHERE email_hash = ?")
      .bind(ownerHash)
      .first();
    eq(Number(ordered.n), 1, "welcome: the owner's earlier order is on file (the subject exists)");

    const refused = await executePreview(
      { code: "WELCOMEAB12", items: CART },
      { promoCodes: { WELCOMEAB12: welcome("WELCOMEAB12") }, env: { STATE_DB: orderedDb } }
    );
    eq(refused.status, 200, "welcome: preview of a code whose owner has ordered answers 200");
    eq(
      [refused.data.valid, refused.data.reason, refused.data.error],
      [false, "rejected", promo.PROMO_COPY.first_order_only],
      "welcome: ...and refuses it as first-order only, with a reason the drawer treats as final"
    );

    const firstTimer = await executePreview(
      { code: "WELCOMEAB12", items: CART },
      { promoCodes: { WELCOMEAB12: welcome("WELCOMEAB12") }, env: { STATE_DB: await freshDb() } }
    );
    eq(firstTimer.data.valid, true, "welcome: the same code for an owner with no order is valid");

    const plain = await executePreview(
      { code: "SPRING10", items: CART },
      {
        promoCodes: { SPRING10: mockPromo("SPRING10", { percent: 10 }) },
        env: { STATE_DB: orderedDb }
      }
    );
    eq(plain.data.valid, true, "welcome: a code that is not a welcome code is never checked");

    const atCheckout = await executeCheckout(
      { items: CART, discount_code: "WELCOMEAB12" },
      { promoCodes: { WELCOMEAB12: welcome("WELCOMEAB12") }, env: { STATE_DB: orderedDb } }
    );
    eq(atCheckout.status, 400, "welcome: checkout with a code whose owner has ordered is refused");
    eq(atCheckout.sessionParams, null, "welcome: ...and no session is created");
    eq(
      atCheckout.data.promo,
      { code: "WELCOMEAB12", applied: false, reason: "rejected" },
      "welcome: ...saying why, structurally"
    );

    const firstCheckout = await executeCheckout(
      { items: CART, discount_code: "WELCOMEAB12" },
      { promoCodes: { WELCOMEAB12: welcome("WELCOMEAB12") }, env: { STATE_DB: await freshDb() } }
    );
    eq(firstCheckout.status, 200, "welcome: a genuine first order with the code goes through");
    eq(
      firstCheckout.sessionParams &&
        firstCheckout.sessionParams.get("discounts[0][promotion_code]"),
      "promo_WELCOMEAB12",
      "welcome: ...with the code attached"
    );
  }

  /* ------------------------------------------- 5. revoked & redeemed rewards
     (migrated D1, cold unmigrated D1, and D1 error fail-open) */
  {
    const { DatabaseSync } = require("node:sqlite");
    const { makeD1 } = require("./lib/d1-emulator.js");
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    const { recordReward } = await import("../workers/state/loyalty.js");
    const { saveReferralAttribution } = await import("../workers/state/referrals.js");
    const FUTURE_EXP = Math.floor(Date.now() / 1000) + 86400 * 30;

    const freshDb = async () => {
      resetSchemaMemo();
      const db = makeD1(new DatabaseSync(":memory:"));
      await applyMigrations(db);
      return db;
    };

    const db = await freshDb();
    await recordReward(db, {
      id: "prev_loyal_rev",
      email: "buyer@example.com",
      code: "PREVLOYREV",
      promoId: "promo_PREVLOYREV",
      amountCents: 500,
      pointsSpent: 100,
      expiresAt: FUTURE_EXP
    });
    await db
      .prepare("UPDATE loyalty_rewards SET status = 'revoked' WHERE id = ?")
      .bind("prev_loyal_rev")
      .run();

    await recordReward(db, {
      id: "prev_loyal_red",
      email: "buyer@example.com",
      code: "PREVLOYRED",
      promoId: "promo_PREVLOYRED",
      amountCents: 500,
      pointsSpent: 100,
      expiresAt: FUTURE_EXP
    });
    await db
      .prepare("UPDATE loyalty_rewards SET status = 'redeemed' WHERE id = ?")
      .bind("prev_loyal_red")
      .run();

    await recordReward(db, {
      id: "prev_loyal_act",
      email: "buyer@example.com",
      code: "PREVLOYACT",
      promoId: "promo_PREVLOYACT",
      amountCents: 500,
      pointsSpent: 100,
      expiresAt: FUTURE_EXP
    });

    await saveReferralAttribution(db, {
      referredSessionId: "cs_prev_ref_rev",
      referrerCanonical: "ref@example.com",
      referrerEmailHash: "d".repeat(64),
      referredCanonicalHash: "e".repeat(64),
      friendCode: "FRIEND5",
      friendPromoId: "promo_FRIEND5",
      rewardPromoId: "promo_PREVREFREV",
      rewardCode: "PREVREFREV",
      rewardExpiresAt: FUTURE_EXP,
      status: "revoked"
    });
    await saveReferralAttribution(db, {
      referredSessionId: "cs_prev_ref_red",
      referrerCanonical: "ref@example.com",
      referrerEmailHash: "d".repeat(64),
      referredCanonicalHash: "f".repeat(64),
      friendCode: "FRIEND5",
      friendPromoId: "promo_FRIEND5",
      rewardPromoId: "promo_PREVREFRED",
      rewardCode: "PREVREFRED",
      rewardExpiresAt: FUTURE_EXP,
      status: "redeemed"
    });
    await saveReferralAttribution(db, {
      referredSessionId: "cs_prev_ref_rwd",
      referrerCanonical: "ref@example.com",
      referrerEmailHash: "d".repeat(64),
      referredCanonicalHash: "1".repeat(64),
      friendCode: "FRIEND5",
      friendPromoId: "promo_FRIEND5",
      rewardPromoId: "promo_PREVREFRWD",
      rewardCode: "PREVREFRWD",
      rewardExpiresAt: FUTURE_EXP,
      status: "rewarded"
    });

    const promoCodes = {
      PREVLOYREV: mockPromo("PREVLOYREV", { amountCents: 500 }),
      PREVLOYRED: mockPromo("PREVLOYRED", { amountCents: 500 }),
      PREVLOYACT: mockPromo("PREVLOYACT", { amountCents: 500 }),
      PREVREFREV: mockPromo("PREVREFREV", { amountCents: 500 }),
      PREVREFRED: mockPromo("PREVREFRED", { amountCents: 500 }),
      PREVREFRWD: mockPromo("PREVREFRWD", { amountCents: 500 })
    };

    for (const [label, code] of [
      ["revoked loyalty_rewards", "PREVLOYREV"],
      ["redeemed loyalty_rewards", "PREVLOYRED"],
      ["revoked referral_attributions", "PREVREFREV"],
      ["redeemed referral_attributions", "PREVREFRED"]
    ]) {
      const r = await executePreview({ code, items: CART }, { promoCodes, env: { STATE_DB: db } });
      eq(r.status, 200, `preview ${label}: HTTP 200`);
      eq(r.data.valid, false, `preview ${label}: valid is false`);
      eq(r.data.reason, "expired", `preview ${label}: reason is expired`);
    }

    const activeLoyalty = await executePreview(
      { code: "PREVLOYACT", items: CART },
      { promoCodes, env: { STATE_DB: db } }
    );
    eq(activeLoyalty.data.valid, true, "preview active loyalty_rewards: valid");

    const rewardedRef = await executePreview(
      { code: "PREVREFRWD", items: CART },
      { promoCodes, env: { STATE_DB: db } }
    );
    eq(rewardedRef.data.valid, true, "preview rewarded referral_attributions: valid");

    // Cold unmigrated empty D1: runtime guard fails closed in ensureSchema
    // (does not run DDL at runtime), and isRewardPromoRevoked fails closed on
    // D1_SCHEMA_BEHIND while logging a clear migration warning.
    const untrackedCatalog = {
      products: [{ id: "lavender-soak", name: "Lavender Soak", price: 18.0, category: "soaks" }],
      bundles: [],
      shop: mockCatalog.shop
    };
    {
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      try {
        resetSchemaMemo();
        const emptyColdDb = makeD1(new DatabaseSync(":memory:"));
        const r = await executePreview(
          { code: "COLDVALID", items: CART },
          {
            promoCodes: { COLDVALID: mockPromo("COLDVALID", { percent: 10 }) },
            catalog: untrackedCatalog,
            env: { STATE_DB: emptyColdDb }
          }
        );
        eq(r.data.valid, false, "preview on cold unmigrated empty D1: fails closed");
        eq(r.data.reason, "expired", "preview on cold unmigrated empty D1: reason is expired");
        const lrTable = await emptyColdDb
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'loyalty_rewards'"
          )
          .first();
        eq(
          Boolean(lrTable),
          false,
          "preview on cold unmigrated empty D1: runtime ensureSchema does not execute DDL"
        );
        assert(
          warnings.some(
            (w) => w.includes("wrangler d1 execute") && w.includes("workers/migrations/")
          ),
          "preview on cold unmigrated empty D1: logs actionable migration warning"
        );
      } finally {
        console.warn = origWarn;
      }
    }

    // Pre-v20 D1 migrated at deploy time via applyMigrations: runtime guard
    // verifies schema_version and refuses the revoked referral reward.
    {
      resetSchemaMemo();
      const preV20Db = makeD1(new DatabaseSync(":memory:"));
      await preV20Db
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
      await saveReferralAttribution(preV20Db, {
        referredSessionId: "cs_prev_cold_ref",
        referrerCanonical: "ref@example.com",
        referrerEmailHash: "a".repeat(64),
        referredCanonicalHash: "b".repeat(64),
        friendCode: "FRIEND5",
        friendPromoId: "promo_FRIEND5",
        rewardPromoId: "promo_COLDREFREV",
        rewardCode: "COLDREFREV",
        rewardExpiresAt: FUTURE_EXP,
        status: "revoked"
      });
      await applyMigrations(preV20Db);
      const r = await executePreview(
        { code: "COLDREFREV", items: CART },
        {
          promoCodes: { COLDREFREV: mockPromo("COLDREFREV", { amountCents: 500 }) },
          catalog: untrackedCatalog,
          env: { STATE_DB: preV20Db }
        }
      );
      eq(r.status, 200, "preview on migrated pre-v20 D1: HTTP 200");
      eq(r.data.valid, false, "preview on migrated pre-v20 D1: refuses revoked referral reward");
      eq(r.data.reason, "expired", "preview on migrated pre-v20 D1: reason is expired");
    }

    // D1 promo-level & coupon-level exhaustion + post-release recovery on preview
    {
      const { reservePromoRedemption, releasePromoRedemption } =
        await import("../workers/state/promo-redemptions.js");
      const capDb = makeD1(new DatabaseSync(":memory:"));
      await applyMigrations(capDb);

      const singleUsePromo = mockPromo("D1CAP1", { percent: 10, maxRedemptions: 1 });
      const sharedPromoA = mockPromo("SHAREDCAP1", { percent: 10 });
      sharedPromoA.coupon.id = "coupon_SHAREDCAP";
      sharedPromoA.coupon.max_redemptions = 1;
      sharedPromoA.coupon.times_redeemed = 0;
      const sharedPromoB = mockPromo("SHAREDCAP2", { percent: 10 });
      sharedPromoB.coupon.id = "coupon_SHAREDCAP";
      sharedPromoB.coupon.max_redemptions = 1;
      sharedPromoB.coupon.times_redeemed = 0;

      const capPromos = {
        D1CAP1: singleUsePromo,
        SHAREDCAP1: sharedPromoA,
        SHAREDCAP2: sharedPromoB
      };

      // Promo-level cap: valid before hold, expired while held, valid again after release
      const beforeHold = await executePreview(
        { code: "D1CAP1", items: CART },
        { promoCodes: capPromos, env: { STATE_DB: capDb } }
      );
      eq(beforeHold.status, 200, "preview D1 promo cap before hold: HTTP 200");
      eq(beforeHold.data.valid, true, "preview D1 promo cap before hold: valid");

      await reservePromoRedemption(capDb, {
        sessionId: "cs_prev_cap_1",
        promoId: singleUsePromo.id,
        couponId: singleUsePromo.coupon.id,
        code: "D1CAP1",
        maxPromoRedemptions: 1
      });
      const whileHeld = await executePreview(
        { code: "D1CAP1", items: CART },
        { promoCodes: capPromos, env: { STATE_DB: capDb } }
      );
      eq(whileHeld.status, 200, "preview D1 promo cap while held: HTTP 200");
      eq(whileHeld.data.valid, false, "preview D1 promo cap while held: valid is false");
      eq(whileHeld.data.reason, "expired", "preview D1 promo cap while held: reason is expired");

      await releasePromoRedemption(capDb, "cs_prev_cap_1");
      const afterRelease = await executePreview(
        { code: "D1CAP1", items: CART },
        { promoCodes: capPromos, env: { STATE_DB: capDb } }
      );
      eq(afterRelease.status, 200, "preview D1 promo cap after release: HTTP 200");
      eq(afterRelease.data.valid, true, "preview D1 promo cap after release: valid restored");

      // Coupon-level cap: holding promo A exhausts sibling promo B sharing the same coupon
      await reservePromoRedemption(capDb, {
        sessionId: "cs_prev_shared_1",
        promoId: sharedPromoA.id,
        couponId: "coupon_SHAREDCAP",
        code: "SHAREDCAP1",
        maxCouponRedemptions: 1
      });
      const couponExhausted = await executePreview(
        { code: "SHAREDCAP2", items: CART },
        { promoCodes: capPromos, env: { STATE_DB: capDb } }
      );
      eq(couponExhausted.status, 200, "preview D1 coupon cap while held: HTTP 200");
      eq(couponExhausted.data.valid, false, "preview D1 coupon cap while held: valid is false");
      eq(
        couponExhausted.data.reason,
        "expired",
        "preview D1 coupon cap while held: reason is expired"
      );

      await releasePromoRedemption(capDb, "cs_prev_shared_1");
      const couponRestored = await executePreview(
        { code: "SHAREDCAP2", items: CART },
        { promoCodes: capPromos, env: { STATE_DB: capDb } }
      );
      eq(couponRestored.status, 200, "preview D1 coupon cap after release: HTTP 200");
      eq(couponRestored.data.valid, true, "preview D1 coupon cap after release: valid restored");
    }

    // D1 error fail-open on preview (uncapped + capped promo hitting isPromoExhaustedInD1)
    {
      const warnings = [];
      const errors = [];
      const origWarn = console.warn;
      const origError = console.error;
      console.warn = (...args) => warnings.push(args.join(" "));
      console.error = (...args) => errors.push(args.join(" "));
      try {
        resetSchemaMemo();
        const brokenDb = {
          prepare() {
            const stmt = {
              bind() {
                return stmt;
              },
              async first() {
                throw new Error("D1_ERROR: preview outage");
              },
              async all() {
                throw new Error("D1_ERROR: preview outage");
              },
              async run() {
                throw new Error("D1_ERROR: preview outage");
              }
            };
            return stmt;
          }
        };
        const r = await executePreview(
          { code: "FAILOPEN10", items: CART },
          {
            promoCodes: { FAILOPEN10: mockPromo("FAILOPEN10", { percent: 10 }) },
            env: { STATE_DB: brokenDb }
          }
        );
        eq(r.data.valid, true, "preview D1 error: fails open for valid code");
        assert(
          warnings.some((w) => w.includes("preview outage")),
          "preview D1 error: logs warning"
        );

        const rCap = await executePreview(
          { code: "FAILOPENCAP", items: CART },
          {
            promoCodes: {
              FAILOPENCAP: mockPromo("FAILOPENCAP", { percent: 10, maxRedemptions: 1 })
            },
            env: { STATE_DB: brokenDb }
          }
        );
        eq(rCap.status, 200, "preview D1 error on capped promo: HTTP 200");
        eq(rCap.data.valid, true, "preview D1 error on capped promo: fails open for valid code");
        assert(
          errors.some(
            (e) =>
              e.includes("promo: could not read D1 promo_redemptions:") &&
              e.includes("preview outage")
          ),
          "preview D1 error on capped promo: logs isPromoExhaustedInD1 error via console.error"
        );
      } finally {
        console.warn = origWarn;
        console.error = origError;
      }
    }
  }

  /* ------------------------------------------- 6. gift wrap subtotal inclusion
     (physical vs digital-only carts, snake_case & camelCase flags) */
  {
    const giftWrapCatalog = structuredClone(mockCatalog);
    giftWrapCatalog.shop.giftWrap = { enabled: true, price: 4, label: "Gift wrap" };
    const ticketEvents = {
      upcoming: [],
      past: [],
      workshops: [
        {
          name: "Potions Night",
          date: "2099-11-06",
          dateLabel: "November 6, 2099",
          location: "Landrum, SC",
          zip: "29356",
          venue: "Landrum Depot",
          price: 60,
          spots: 12
        }
      ]
    };
    const promoCodes = {
      WRAP10: mockPromo("WRAP10", { percent: 10 }),
      MIN20: mockPromo("MIN20", { percent: 10, minimumCents: 2000 })
    };

    // Physical cart ($18) + gift wrap ($4) = $22 -> 10% off = $2.20
    const withWrap = await executePreview(
      { code: "WRAP10", items: CART, is_gift_order: true, gift_wrap: true },
      { promoCodes, catalog: giftWrapCatalog }
    );
    eq(withWrap.data.valid, true, "gift wrap physical cart: valid");
    eq(withWrap.data.subtotalCents, 2200, "gift wrap physical cart: subtotal includes $4 wrap");
    eq(
      withWrap.data.estimatedDiscountCents,
      220,
      "gift wrap physical cart: 10% discount computed over $22 subtotal"
    );

    // camelCase + string "true" flags
    const withCamelWrap = await executePreview(
      { code: "WRAP10", items: CART, isGiftOrder: "true", giftWrap: "true" },
      { promoCodes, catalog: giftWrapCatalog }
    );
    eq(
      withCamelWrap.data.subtotalCents,
      2200,
      "gift wrap camelCase string flags: subtotal includes $4 wrap"
    );
    eq(
      withCamelWrap.data.estimatedDiscountCents,
      220,
      "gift wrap camelCase string flags: 10% discount over $22"
    );

    // Minimum-amount threshold ($20): fails without wrap ($18), passes with wrap ($22)
    const minNoWrap = await executePreview(
      { code: "MIN20", items: CART, is_gift_order: true, gift_wrap: false },
      { promoCodes, catalog: giftWrapCatalog }
    );
    eq(minNoWrap.data.valid, false, "gift_wrap false: $20 minimum not met on $18 cart");
    eq(minNoWrap.data.reason, "minimum_not_met", "gift_wrap false: reason minimum_not_met");

    const minWithWrap = await executePreview(
      { code: "MIN20", items: CART, is_gift_order: true, gift_wrap: true },
      { promoCodes, catalog: giftWrapCatalog }
    );
    eq(minWithWrap.data.valid, true, "gift_wrap true: $20 minimum met on $18 + $4 wrap");
    eq(minWithWrap.data.subtotalCents, 2200, "gift_wrap true: subtotal is 2200 cents");

    // is_gift_order false + gift_wrap true -> wrap NOT included
    const notGiftOrder = await executePreview(
      { code: "WRAP10", items: CART, is_gift_order: false, gift_wrap: true },
      { promoCodes, catalog: giftWrapCatalog }
    );
    eq(
      notGiftOrder.data.subtotalCents,
      1800,
      "is_gift_order false with gift_wrap true: wrap fee excluded"
    );
    eq(
      notGiftOrder.data.estimatedDiscountCents,
      180,
      "is_gift_order false with gift_wrap true: discount stays $1.80"
    );

    // Digital-only cart (workshop ticket $60): gift wrap excluded even when both flags true
    const digitalOnly = await executePreview(
      {
        code: "WRAP10",
        items: [{ id: "ticket-potions-night-2099-11-06", qty: 1 }],
        is_gift_order: true,
        gift_wrap: true
      },
      { promoCodes, catalog: giftWrapCatalog, events: ticketEvents }
    );
    eq(digitalOnly.data.valid, true, "digital-only ticket cart with gift wrap flags: valid");
    eq(
      digitalOnly.data.subtotalCents,
      6000,
      "digital-only ticket cart: gift wrap fee excluded from subtotal"
    );
    eq(
      digitalOnly.data.estimatedDiscountCents,
      600,
      "digital-only ticket cart: 10% discount computed over $60 ticket only"
    );
  }

  // Batch 57: findPromotionCode requests expand[]=data.coupon (single Stripe call when expanded)
  {
    const seenUrls = [];
    const origFetch = global.fetch;
    global.fetch = async (url) => {
      const s = String(url);
      seenUrls.push(s);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "promo_exp",
              code: "EXP10",
              active: true,
              coupon: { id: "cpn_exp", percent_off: 10, valid: true }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };
    try {
      const found = await promo.findPromotionCode({ STRIPE_SECRET_KEY: "sk_test_exp" }, "EXP10");
      eq(seenUrls.length, 1, "findPromotionCode makes 1 Stripe call when coupon is expanded");
      assert(
        seenUrls[0].includes("expand[]=data.coupon") ||
          seenUrls[0].includes("expand%5B%5D=data.coupon"),
        "findPromotionCode requests expand[]=data.coupon"
      );
      eq(found && found.coupon && found.coupon.id, "cpn_exp", "expanded coupon returned cleanly");
    } finally {
      global.fetch = origFetch;
    }
  }

  // Batch 57: welcomeCodeOwnerHasOrdered issues both hash lookups concurrently
  {
    let inFlight = 0;
    let maxInFlight = 0;
    const origDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight--;
                return null;
              }
            };
          }
        };
      }
    };
    const h1 = "a".repeat(64);
    const h2 = "b".repeat(64);
    const mig = await import("../workers/state/migrations.js");
    const origDbWithVersion = {
      prepare(sql) {
        if (/schema_version/i.test(sql)) {
          return {
            async first() {
              return { version: mig.SCHEMA_VERSION };
            }
          };
        }
        return origDb.prepare(sql);
      }
    };
    mig.resetSchemaMemo();
    const ordered = await promo.welcomeCodeOwnerHasOrdered(
      { STATE_DB: origDbWithVersion },
      { metadata: { purpose: "welcome", email_hash: h1, order_email_hash: h2 } }
    );
    eq(ordered, false, "parallel welcomeCodeOwnerHasOrdered returns false when neither ordered");
    assert(
      maxInFlight >= 2,
      `welcomeCodeOwnerHasOrdered runs hash lookups in parallel (maxInFlight=${maxInFlight})`
    );
  }

  console.log(`\nworker-promo-preview.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error("Promo preview test suite error:", err);
  process.exit(1);
});

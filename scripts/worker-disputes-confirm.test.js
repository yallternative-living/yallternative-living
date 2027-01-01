/**
 * @fileoverview Unit tests for:
 *   1. First-party branded buyer order confirmation email
 *      (workers/routes/stripe-webhook.js `buyerOrderConfirmationEmail`,
 *       `emailBuyerOrderConfirmation`, wired into `checkout.session.completed`
 *       and `checkout.session.async_payment_succeeded`)
 *   2. Stripe dispute/chargeback webhook handlers (`charge.dispute.created`,
 *      `charge.dispute.closed`) and `payment_intent.payment_failed`
 *   3. D1 order status & retention-queue cancellation helpers
 *      (workers/state/orders.js `findOrderByPaymentIntent`,
 *       `markOrderStatusByPaymentIntent`, `cancelPendingOrderEmails`)
 *
 * Run: node scripts/worker-disputes-confirm.test.js
 */

const {
  collectingCtx,
  createStripeWebhookRequest,
  createWorkerEnvFactory
} = require("./lib/worker-test-env.js");

const SITE = "https://yallternativeliving.com";
const WEBHOOK_SECRET = "whsec_disputes_confirm_suite";

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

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

const webhookReq = createStripeWebhookRequest({ site: SITE, secret: WEBHOOK_SECRET });

const makeEnv = createWorkerEnvFactory({
  resets: ["alert"],
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_disputes",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_disputes",
    ORDER_NOTIFY_EMAIL: "orders@example.com"
  }
});

/* ==========================================================================
   1. Branded Buyer Order Confirmation Email
   ========================================================================== */
async function testBuyerOrderConfirmation() {
  console.log("\n1. First-party branded buyer order confirmation email");
  const worker = (await import("../workers/checkout.js")).default;
  const { buyerOrderConfirmationEmail, emailBuyerOrderConfirmation } =
    await import("../workers/routes/stripe-webhook.js");

  // 1a. Pure builder: shipping order + gift note + loyalty points + XSS escaping
  const shipSession = {
    id: "cs_test_buyerconfirm001",
    payment_status: "paid",
    amount_subtotal: 3800,
    amount_total: 4800,
    currency: "usd",
    customer_details: {
      name: 'Jo <script>alert("x")</script>',
      email: "jo@example.com"
    },
    total_details: { amount_discount: 0, amount_shipping: 1000, amount_tax: 0 },
    collected_information: {
      shipping_details: {
        name: "Jo",
        address: { line1: "100 Main St", city: "Landrum", state: "SC", postal_code: "29356" }
      }
    },
    metadata: {
      is_gift_order: "true",
      gift_message: 'Happy <b onclick="x">birthday</b> & stay feral!'
    }
  };
  const items = [
    {
      description: "Y'all Heal Now Salve (2 oz)",
      quantity: 2,
      amount_subtotal: 3800,
      price: { unit_amount: 1900 }
    }
  ];
  const built = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 38
  });
  assert(built.subject.includes("#NFIRM001"), "subject carries short order reference");
  assert(built.html.includes("yl-sheet"), "uses shared renderEmailShell stationery");
  assert(built.html.includes("prefers-color-scheme:dark"), "includes dark-mode stationery styles");
  assert(
    built.html.includes("Landrum, SC") && built.text.includes("Landrum, SC"),
    "includes small-batch Landrum, SC dispatch note"
  );
  assert(
    built.html.includes("2× Y&#39;all Heal Now Salve (2 oz)") && built.html.includes("$38"),
    "includes escaped itemized line and price"
  );
  assert(built.html.includes("$48") && built.text.includes("$48"), "includes total paid");
  assert(
    built.html.includes("+38 Alt-Points") && built.text.includes("+38 Alt-Points"),
    "includes loyalty points earned summary with default plural points name"
  );
  assert(
    built.html.includes("Gift note confirmed") &&
      built.html.includes(
        "Happy &lt;b onclick=&quot;x&quot;&gt;birthday&lt;/b&gt; &amp; stay feral!"
      ),
    "includes escaped gift note confirmation"
  );
  assert(
    !built.html.includes("<script>") && !built.html.includes('<b onclick="x">'),
    "escapes all user-supplied HTML strings"
  );
  assert(
    built.html.includes(`${SITE}/order-status.html?session_id=cs_test_buyerconfirm001`) &&
      built.html.includes(`${SITE}/orders.html`),
    "links to order-status.html?session_id=... and orders.html"
  );

  // 1a-ii. Shared loyalty config in buyerOrderConfirmationEmail: singular, custom names, XSS escaping, disabled
  const singularDefaultMail = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 1
  });
  assert(
    singularDefaultMail.html.includes("<strong>Alt-Points earned:</strong>") &&
      singularDefaultMail.html.includes("+1 Alt-Point") &&
      singularDefaultMail.text.includes("Alt-Points earned: +1 Alt-Point credited to your email."),
    "uses default singular Alt-Point when loyaltyPoints is 1"
  );

  const customPluralMail = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 24,
    loyalty: {
      loyaltyPointsName: "Porch Points",
      loyaltyPointsSingular: "Porch Point"
    }
  });
  assert(
    customPluralMail.html.includes("<strong>Porch Points earned:</strong>") &&
      customPluralMail.html.includes("+24 Porch Points") &&
      customPluralMail.text.includes(
        "Porch Points earned: +24 Porch Points credited to your email."
      ) &&
      !customPluralMail.html.includes("Alt-Points") &&
      !customPluralMail.text.includes("Alt-Points"),
    "uses custom plural points name in HTML and plain text"
  );

  const customSingularMail = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 1,
    loyalty: {
      loyaltyPointsName: "Porch Points",
      loyaltyPointsSingular: "Porch Point"
    }
  });
  assert(
    customSingularMail.html.includes("<strong>Porch Points earned:</strong>") &&
      customSingularMail.html.includes("+1 Porch Point") &&
      customSingularMail.text.includes(
        "Porch Points earned: +1 Porch Point credited to your email."
      ),
    "uses custom singular points name when loyaltyPoints is 1"
  );

  const xssLoyaltyMail = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 5,
    loyalty: {
      loyaltyPointsName: "<script>evil()</script> & Stars",
      loyaltyPointsSingular: "<b>Star</b>"
    }
  });
  assert(
    !xssLoyaltyMail.html.includes("<script>evil()</script>") &&
      xssLoyaltyMail.html.includes("&lt;script&gt;evil()&lt;/script&gt; &amp; Stars"),
    "escapes custom loyalty points name in confirmation email HTML"
  );

  const disabledLoyaltyMail = buyerOrderConfirmationEmail(shipSession, items, {
    siteOrigin: SITE,
    loyaltyPoints: 38,
    loyalty: { enableLoyaltyPoints: false, loyaltyPointsName: "Porch Points" }
  });
  assert(
    !disabledLoyaltyMail.html.includes("earned:") &&
      !disabledLoyaltyMail.text.includes("earned:") &&
      !disabledLoyaltyMail.html.includes("Porch Points"),
    "omits loyalty copy when enableLoyaltyPoints is false"
  );

  // 1b. Local market pickup branch + metadata fallback when line_items is null
  const pickupSession = {
    id: "cs_test_pickup9999",
    payment_status: "paid",
    amount_total: 2000,
    customer_email: "market@example.com",
    metadata: {
      pickup_market: "Landrum Farmers Market — Sat Oct 3 (Landrum, SC)",
      retention_product_ids: "frankincense-salve"
    }
  };
  const pickupMail = buyerOrderConfirmationEmail(pickupSession, null, { siteOrigin: SITE });
  assert(
    pickupMail.html.includes("Local market pick-up") &&
      pickupMail.html.includes("Landrum Farmers Market") &&
      pickupMail.html.includes(`${SITE}/events.html`),
    "pickup order shows market name and directions link"
  );
  assert(
    pickupMail.text.includes("Frankincense Salve"),
    "falls back to metadata product list when Stripe line items are unavailable"
  );

  // 1b-ii. Local market pickup with matched pickupEvent: venue, hours, directions, calendar + XSS escaping
  const matchedPickupEvent = {
    id: "trailblazer-market-2026-12-19",
    name: 'Holiday <script>alert("x")</script> Market',
    date: "2026-12-19",
    dateLabel: "December 19, 2026 · Saturday, 11am–3pm <b>rain or shine</b>",
    venue: 'Trailblazer & "Park"',
    address: "235 Trailblazer Dr",
    location: "Travelers Rest, SC",
    zip: "29690"
  };
  const enrichedPickupMail = buyerOrderConfirmationEmail(pickupSession, null, {
    siteOrigin: SITE,
    pickupEvent: matchedPickupEvent
  });
  assert(
    enrichedPickupMail.html.includes(
      "Trailblazer &amp; &quot;Park&quot;, 235 Trailblazer Dr, Travelers Rest, SC 29690"
    ) &&
      enrichedPickupMail.text.includes(
        'Trailblazer & "Park", 235 Trailblazer Dr, Travelers Rest, SC 29690'
      ),
    "pickup email with pickupEvent includes escaped venue and street address"
  );
  assert(
    enrichedPickupMail.html.includes(
      "December 19, 2026 · Saturday, 11am–3pm &lt;b&gt;rain or shine&lt;/b&gt;"
    ) &&
      enrichedPickupMail.text.includes(
        "When: December 19, 2026 · Saturday, 11am–3pm <b>rain or shine</b>"
      ),
    "pickup email with pickupEvent includes escaped dateLabel"
  );
  assert(
    enrichedPickupMail.html.includes("https://www.google.com/maps/dir/?api=1&amp;destination=") &&
      enrichedPickupMail.text.includes(
        "Directions: https://www.google.com/maps/dir/?api=1&destination="
      ),
    "pickup email with pickupEvent includes Google Maps directions link"
  );
  assert(
    enrichedPickupMail.html.includes(
      "https://calendar.google.com/calendar/render?action=TEMPLATE"
    ) &&
      enrichedPickupMail.html.includes("20261219%2F20261220") &&
      enrichedPickupMail.text.includes(
        "Add to Google Calendar: https://calendar.google.com/calendar/render?action=TEMPLATE"
      ),
    "pickup email with pickupEvent includes Google Calendar link"
  );
  assert(
    !enrichedPickupMail.html.includes("<script>") &&
      !enrichedPickupMail.html.includes("<b>rain or shine</b>"),
    "pickup email escapes all pickupEvent fields in HTML"
  );

  // 1b-ii-b. pickup calendar URL date-parsing and fallback edge cases
  {
    const extractCalendarUrl = (text) => {
      const m = /Add to Google Calendar:\s*(\S+)/.exec(text);
      return m ? m[1] : "";
    };

    const isoPickupMail = buyerOrderConfirmationEmail(pickupSession, null, {
      siteOrigin: SITE,
      pickupEvent: {
        ...matchedPickupEvent,
        date: "2026-12-19T11:00:00-05:00"
      }
    });
    assert(
      !isoPickupMail.html.includes("calendar.google.com/calendar/render") &&
        !isoPickupMail.text.includes("Add to Google Calendar:"),
      "pickup email rejects ISO timestamp date and omits Google Calendar link"
    );

    const multiDayPickupMail = buyerOrderConfirmationEmail(pickupSession, null, {
      siteOrigin: SITE,
      pickupEvent: {
        name: "Weekend Makers Market",
        date: "2026-12-19",
        endDate: "2026-12-20",
        dateLabel: "December 19–20, 2026",
        location: "Travelers Rest, SC"
      }
    });
    const multiDayCal = new URL(extractCalendarUrl(multiDayPickupMail.text));
    assert(
      multiDayCal.searchParams.get("dates") === "20261219/20261221",
      "pickup email preserves multi-day endDate range (exclusive next-day stamp)"
    );
    assert(
      multiDayCal.searchParams.get("text") === "Y'allternative Living at Weekend Makers Market",
      "pickup email prefixes non-branded pickup title"
    );
    assert(
      multiDayCal.searchParams.get("details") ===
        "When: December 19–20, 2026\n\nLocal market pick-up for your Y'allternative Living order.",
      "pickup email includes When: prefix and default pickup note when note is missing"
    );

    const minimalPickupMail = buyerOrderConfirmationEmail(pickupSession, null, {
      siteOrigin: SITE,
      pickupEvent: {
        date: "2026-12-19",
        endDate: "2026-12-20T17:00:00Z"
      }
    });
    const minimalCal = new URL(extractCalendarUrl(minimalPickupMail.text));
    assert(
      minimalCal.searchParams.get("dates") === "20261219/20261220",
      "pickup email ignores non-YYYY-MM-DD endDate and falls back to single-day range"
    );
    assert(
      minimalCal.searchParams.get("text") === "Y'allternative Living at Pop-Up Market",
      "pickup email uses default Pop-Up Market title when name is missing"
    );
    assert(
      minimalCal.searchParams.get("details") ===
        "Local market pick-up for your Y'allternative Living order.",
      "pickup email omits When: prefix when dateLabel is missing"
    );
    assert(
      minimalCal.searchParams.get("location") === "Landrum, SC",
      "pickup email falls back to Landrum, SC when location fields are missing"
    );
  }

  // 1b-iii. emailBuyerOrderConfirmation loads events.json for pickup orders and falls back on fetch error
  {
    const savedFetch = global.fetch;
    const sentEmails = [];
    let eventsStatus = 200;
    const sampleEvent = {
      id: "aurora-market-2026-12-26",
      name: "Merry Little Market",
      date: "2026-12-26",
      dateLabel: "December 26, 2026 · Saturday, 11am–3pm",
      venue: "Aurora Farms",
      address: "1045 Milford Church Rd",
      location: "Taylors, SC",
      zip: "29687"
    };
    const samplePickupSession = {
      id: "cs_test_pickup_webhook_1",
      payment_status: "paid",
      amount_total: 2400,
      customer_email: "pickup-buyer@example.com",
      metadata: {
        pickup_market: "Merry Little Market — December 26, 2026 · Saturday, 11am–3pm (Taylors, SC)"
      }
    };
    global.fetch = async (url, fetchOpts) => {
      const u = String(url);
      if (u.includes("content.json")) {
        return {
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => ({ site: { enableOrderEmails: true } })
        };
      }
      if (u.includes("events.json")) {
        if (eventsStatus !== 200) {
          return { ok: false, status: eventsStatus, json: async () => ({ error: "unavailable" }) };
        }
        return {
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => ({ upcoming: [sampleEvent], workshops: [], past: [] })
        };
      }
      if (/checkout\/sessions\/[^/]+\/line_items/.test(u)) {
        return { ok: true, status: 200, json: async () => ({ data: items, has_more: false }) };
      }
      if (u.includes("api.resend.com")) {
        sentEmails.push(JSON.parse(fetchOpts.body));
        return { ok: true, status: 200, json: async () => ({ id: "email_pickup_ok" }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    try {
      const env = await makeEnv();
      const res1 = await emailBuyerOrderConfirmation(samplePickupSession, env, null);
      assert(
        res1.ok === true && sentEmails.length === 1,
        "pickup webhook sends confirmation email"
      );
      assert(
        sentEmails[0].html.includes("Aurora Farms, 1045 Milford Church Rd, Taylors, SC 29687") &&
          sentEmails[0].html.includes(
            "https://calendar.google.com/calendar/render?action=TEMPLATE"
          ) &&
          sentEmails[0].html.includes("https://www.google.com/maps/dir/?api=1"),
        "pickup webhook loads events.json and renders venue, directions, and calendar link"
      );

      eventsStatus = 500;
      const res2 = await emailBuyerOrderConfirmation(
        { ...samplePickupSession, id: "cs_test_pickup_webhook_fallback" },
        env,
        null
      );
      assert(
        res2.ok === true && sentEmails.length === 2,
        "pickup webhook still delivers email when events.json fails"
      );
      assert(
        sentEmails[1].html.includes("Merry Little Market") &&
          sentEmails[1].html.includes(`${SITE}/events.html`),
        "pickup webhook falls back to pickupMarket label and events.html when events.json fails"
      );
    } finally {
      global.fetch = savedFetch;
    }
  }

  // 1c. End-to-end webhook: checkout.session.completed + async_payment_succeeded + dedupe + switches
  const origFetch = global.fetch;
  let resendCalls = [];
  let stripeLineCalls = 0;
  let siteConfig = {
    enableOrderEmails: true,
    enableLoyaltyPoints: true,
    loyaltyPointsPerDollar: 1
  };
  let failBuyerResend = false;

  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("content.json")) {
      return {
        ok: true,
        status: 200,
        clone: () => ({ body: null }),
        json: async () => ({ site: siteConfig })
      };
    }
    if (u.includes("products.json")) {
      return {
        ok: true,
        status: 200,
        clone: () => ({ body: null }),
        json: async () => ({ products: [], bundles: [], sales: [] })
      };
    }
    if (/checkout\/sessions\/[^/]+\/line_items/.test(u)) {
      stripeLineCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: items, has_more: false })
      };
    }
    if (u.includes("api.resend.com")) {
      const headers = (opts && opts.headers) || {};
      const body = JSON.parse(opts.body);
      resendCalls.push({ headers, body });
      if (
        failBuyerResend &&
        String(headers["Idempotency-Key"] || "").startsWith("buyer-order-confirm-")
      ) {
        return { ok: false, status: 500, json: async () => ({ error: "resend down" }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "email_ok" }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    const env = await makeEnv();
    const ctx = collectingCtx();
    const res = await worker.fetch(
      webhookReq({
        id: "evt_buyer_confirm_1",
        type: "checkout.session.completed",
        data: { object: shipSession }
      }),
      env,
      ctx
    );
    await ctx.settle();
    eq(res.status, 200, "checkout.session.completed returns 200");
    const buyerMails = resendCalls.filter(
      (c) => c.headers["Idempotency-Key"] === `buyer-order-confirm-${shipSession.id}`
    );
    eq(
      buyerMails.length,
      1,
      "sends exactly one buyer confirmation email with expected idempotency key"
    );
    eq(buyerMails[0].body.to, "jo@example.com", "delivers confirmation to buyer email");
    eq(
      stripeLineCalls,
      1,
      "owner notice and buyer confirmation share ONE memoized Stripe line_items fetch"
    );

    // async_payment_succeeded also sends confirmation
    resendCalls = [];
    const ctxAsync = collectingCtx();
    const asyncRes = await worker.fetch(
      webhookReq({
        id: "evt_buyer_confirm_async",
        type: "checkout.session.async_payment_succeeded",
        data: { object: { ...shipSession, id: "cs_test_async_buyer_2" } }
      }),
      env,
      ctxAsync
    );
    await ctxAsync.settle();
    eq(asyncRes.status, 200, "async_payment_succeeded returns 200");
    eq(
      resendCalls.filter(
        (c) => c.headers["Idempotency-Key"] === "buyer-order-confirm-cs_test_async_buyer_2"
      ).length,
      1,
      "async_payment_succeeded sends buyer confirmation email"
    );

    // Resend 500 on buyer confirmation is non-fatal (webhook still returns 200)
    resendCalls = [];
    failBuyerResend = true;
    const ctxFail = collectingCtx();
    const failRes = await worker.fetch(
      webhookReq({
        id: "evt_buyer_confirm_resend500",
        type: "checkout.session.completed",
        data: { object: { ...shipSession, id: "cs_test_resend500_3" } }
      }),
      env,
      ctxFail
    );
    await ctxFail.settle();
    eq(failRes.status, 200, "Resend 500 on buyer confirmation stays non-fatal (200)");
    failBuyerResend = false;

    // site.enableOrderEmails = false skips confirmation
    resendCalls = [];
    siteConfig = { enableOrderEmails: false };
    const disabledOut = await emailBuyerOrderConfirmation(
      { ...shipSession, id: "cs_test_disabled_4" },
      env,
      null
    );
    eq(disabledOut, { skipped: "disabled" }, "skips when site.enableOrderEmails === false");
    eq(resendCalls.length, 0, "no Resend call when enableOrderEmails is false");
    siteConfig = { enableOrderEmails: true };

    // Missing RESEND_API_KEY skips cleanly
    const noKeyOut = await emailBuyerOrderConfirmation(
      shipSession,
      { ...env, RESEND_API_KEY: "" },
      null
    );
    eq(noKeyOut, { skipped: "no-resend-key" }, "skips cleanly without RESEND_API_KEY");

    // Missing buyer email skips cleanly
    const noEmailOut = await emailBuyerOrderConfirmation(
      { id: "cs_test_noemail", payment_status: "paid", customer_details: {} },
      env,
      null
    );
    eq(noEmailOut, { skipped: "no-buyer-email" }, "skips cleanly without buyer email");

    // Unpaid session skips cleanly
    const unpaidOut = await emailBuyerOrderConfirmation(
      { ...shipSession, payment_status: "unpaid" },
      env,
      null
    );
    eq(unpaidOut, { skipped: "payment-status-unpaid" }, "skips unpaid session");
  } finally {
    global.fetch = origFetch;
  }
}

/* ==========================================================================
   2. Stripe Dispute / Chargeback Webhook Handlers
   ========================================================================== */
async function testDisputeWebhooks() {
  console.log("\n2. charge.dispute.created & charge.dispute.closed");
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow, mergeShipment } = await import("../workers/state/orders.js");
  const { enqueueEmail, markEmailSent } = await import("../workers/state/retention.js");

  const env = await makeEnv();
  const now = Date.now();

  // Seed two orders: one shipped with tracking URL, one processing without tracking URL
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_disp_shipped_1",
    email: "disputer@example.com",
    paymentIntent: "pi_disp_1",
    created: now - 50000,
    amountTotal: 4200,
    status: "shipped",
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123456",
    items: []
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_disp_paid_2",
    email: "disputer2@example.com",
    paymentIntent: "pi_disp_2",
    created: now - 40000,
    amountTotal: 2500,
    status: "processing",
    items: []
  });

  // Queue retention emails for cs_disp_shipped_1: two pending + one already sent
  await enqueueEmail(env.STATE_DB, {
    id: "usage-guide:cs_disp_shipped_1",
    kind: "usage-guide",
    email: "disputer@example.com",
    payload: { orderId: "cs_disp_shipped_1" },
    sendAfter: now + 86400000
  });
  await enqueueEmail(env.STATE_DB, {
    id: "review-request:cs_disp_shipped_1",
    kind: "review-request",
    email: "disputer@example.com",
    payload: { orderId: "cs_disp_shipped_1" },
    sendAfter: now + 7 * 86400000
  });
  // Also test a custom kind/id carrying orderId in payload (e.g. review_ask / replenishment)
  await env.STATE_DB.prepare(
    `INSERT INTO email_queue (id, kind, email, payload, send_after, status, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`
  )
    .bind(
      "replenishment:cs_disp_shipped_1",
      "replenishment",
      "disputer@example.com",
      JSON.stringify({ orderId: "cs_disp_shipped_1" }),
      now + 30 * 86400000,
      now
    )
    .run();
  // An already-sent email must stay 'sent'
  await enqueueEmail(env.STATE_DB, {
    id: "usage-guide:cs_other_order",
    kind: "usage-guide",
    email: "other@example.com",
    payload: { orderId: "cs_other_order" },
    sendAfter: now + 86400000
  });
  await markEmailSent(env.STATE_DB, "usage-guide:cs_disp_shipped_1", now - 1000);

  const origFetch = global.fetch;
  const resendCalls = [];
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("api.resend.com")) {
      resendCalls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ id: "email_alert" }) };
    }
    if (u.includes("content.json")) {
      return { ok: true, status: 200, json: async () => ({ site: {} }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 2a. charge.dispute.created for pi_disp_1
    const dueBySec = Math.floor((now + 7 * 86400000) / 1000);
    const ctx1 = collectingCtx();
    const createdRes = await worker.fetch(
      webhookReq({
        id: "evt_disp_created_1",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_test_001",
            reason: "product_not_received",
            amount: 4200,
            currency: "usd",
            charge: "ch_test_001",
            payment_intent: "pi_disp_1",
            evidence_details: { due_by: dueBySec }
          }
        }
      }),
      env,
      ctx1
    );
    await ctx1.settle();
    eq(createdRes.status, 200, "charge.dispute.created returns 200");

    const row1 = await env.STATE_DB.prepare("SELECT status FROM orders WHERE payment_intent = ?")
      .bind("pi_disp_1")
      .first();
    eq(row1.status, "disputed", "order status updated to 'disputed' in D1");

    // Verify pending retention emails for cs_disp_shipped_1 were cancelled, sent & other orders untouched
    const qRows = (
      await env.STATE_DB.prepare("SELECT id, status FROM email_queue ORDER BY id").all()
    ).results;
    const byId = Object.fromEntries(qRows.map((r) => [r.id, r.status]));
    eq(byId["review-request:cs_disp_shipped_1"], "skipped", "pending review-request cancelled");
    eq(byId["replenishment:cs_disp_shipped_1"], "skipped", "pending replenishment cancelled");
    eq(byId["usage-guide:cs_disp_shipped_1"], "sent", "already-sent email remains 'sent'");
    eq(byId["usage-guide:cs_other_order"], "pending", "unrelated order's pending email untouched");

    // mergeShipment must NOT overwrite a disputed order
    const overwritten = await mergeShipment(env.STATE_DB, {
      paymentIntent: "pi_disp_1",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123456"
    });
    eq(overwritten, false, "mergeShipment refuses to clobber a disputed order");

    // Owner alert contains dispute details, tracking URL, session id, due date
    eq(resendCalls.length, 1, "charge.dispute.created alerts owner immediately");
    assert(
      resendCalls[0].text.includes("dispute:created:dp_test_001") &&
        resendCalls[0].text.includes("product_not_received") &&
        resendCalls[0].text.includes("cs_disp_shipped_1") &&
        resendCalls[0].text.includes("9400123456") &&
        resendCalls[0].text.includes(new Date(dueBySec * 1000).toISOString()),
      "dispute.created alert carries key, reason, session ID, tracking URL, and evidence due date"
    );

    // 2b. charge.dispute.closed -> won (with tracking_url -> restores 'shipped')
    const ctx2 = collectingCtx();
    const wonRes = await worker.fetch(
      webhookReq({
        id: "evt_disp_closed_won",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_test_001",
            status: "won",
            reason: "product_not_received",
            amount: 4200,
            currency: "usd",
            charge: "ch_test_001",
            payment_intent: "pi_disp_1"
          }
        }
      }),
      env,
      ctx2
    );
    await ctx2.settle();
    eq(wonRes.status, 200, "charge.dispute.closed (won) returns 200");
    const row1AfterWon = await env.STATE_DB.prepare(
      "SELECT status FROM orders WHERE payment_intent = ?"
    )
      .bind("pi_disp_1")
      .first();
    eq(row1AfterWon.status, "shipped", "dispute won restores 'shipped' when tracking_url exists");
    eq(resendCalls.length, 2, "dispute.closed alerts owner with final outcome");
    assert(resendCalls[1].text.includes("dispute:closed:dp_test_001"), "closed alert key matches");

    // 2c. charge.dispute.closed -> won (without tracking_url -> restores 'paid')
    const ctx3 = collectingCtx();
    await worker.fetch(
      webhookReq({
        id: "evt_disp_created_2",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_test_002",
            reason: "fraudulent",
            amount: 2500,
            currency: "usd",
            charge: "ch_test_002",
            payment_intent: "pi_disp_2"
          }
        }
      }),
      env,
      ctx3
    );
    await ctx3.settle();
    const ctx4 = collectingCtx();
    await worker.fetch(
      webhookReq({
        id: "evt_disp_closed_won_2",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_test_002",
            status: "won",
            reason: "fraudulent",
            amount: 2500,
            currency: "usd",
            charge: "ch_test_002",
            payment_intent: "pi_disp_2"
          }
        }
      }),
      env,
      ctx4
    );
    await ctx4.settle();
    const row2AfterWon = await env.STATE_DB.prepare(
      "SELECT status FROM orders WHERE payment_intent = ?"
    )
      .bind("pi_disp_2")
      .first();
    eq(row2AfterWon.status, "paid", "dispute won restores 'paid' when no tracking_url is on file");

    // 2d. charge.dispute.closed -> lost marks 'disputed_lost'
    const ctx5 = collectingCtx();
    const lostRes = await worker.fetch(
      webhookReq({
        id: "evt_disp_closed_lost",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_test_003",
            status: "lost",
            reason: "general",
            amount: 2500,
            currency: "usd",
            charge: "ch_test_002",
            payment_intent: "pi_disp_2"
          }
        }
      }),
      env,
      ctx5
    );
    await ctx5.settle();
    eq(lostRes.status, 200, "charge.dispute.closed (lost) returns 200");
    const row2AfterLost = await env.STATE_DB.prepare(
      "SELECT status FROM orders WHERE payment_intent = ?"
    )
      .bind("pi_disp_2")
      .first();
    eq(row2AfterLost.status, "disputed_lost", "dispute lost marks order 'disputed_lost'");
  } finally {
    global.fetch = origFetch;
  }
}

/* ==========================================================================
   3. payment_intent.payment_failed
   ========================================================================== */
async function testPaymentIntentFailed() {
  console.log("\n3. payment_intent.payment_failed");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeEnv();

  const logs = [];
  const resendCalls = [];
  const origLog = console.log;
  const origFetch = global.fetch;

  console.log = (...args) => logs.push(args.join(" "));
  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("api.resend.com")) {
      resendCalls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ id: "email_pf" }) };
    }
    if (u.includes("content.json")) {
      return { ok: true, status: 200, json: async () => ({ site: {} }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 3a. Routine card_declined / insufficient_funds -> structured log, NO PII, NO owner alert
    for (const [id, code, declineCode] of [
      ["evt_pf_routine_1", "card_declined", "insufficient_funds"],
      ["evt_pf_routine_2", "expired_card", "expired_card"]
    ]) {
      const ctx = collectingCtx();
      const res = await worker.fetch(
        webhookReq({
          id,
          type: "payment_intent.payment_failed",
          data: {
            object: {
              id: `pi_${id}`,
              amount: 3200,
              currency: "usd",
              receipt_email: "private-buyer@example.com",
              shipping: { name: "Private Name" },
              last_payment_error: {
                type: "card_error",
                code,
                decline_code: declineCode,
                message: "Your card has insufficient funds."
              }
            }
          }
        }),
        env,
        ctx
      );
      await ctx.settle();
      eq(res.status, 200, `${code}: webhook returns 200`);
    }
    eq(resendCalls.length, 0, "ordinary card_declined / expired_card do NOT alert owner");
    eq(logs.length, 2, "emits one structured JSON log per payment failure");
    const parsedRoutine = JSON.parse(logs[0]);
    eq(parsedRoutine.event, "payment_intent_failed", "structured event field");
    eq(parsedRoutine.payment_intent, "pi_evt_pf_routine_1", "logs payment_intent id");
    eq(parsedRoutine.code, "card_declined", "logs failure code");
    eq(parsedRoutine.decline_code, "insufficient_funds", "logs decline_code");
    eq(parsedRoutine.amount, 3200, "logs amount");
    assert(
      !logs.join("\n").includes("private-buyer@example.com") &&
        !logs.join("\n").includes("Private Name"),
      "payment_intent.payment_failed log contains ZERO PII"
    );

    // 3b. Systemic / non-routine failures -> alertOwner IS called
    for (const [idx, [errType, code]] of [
      ["invalid_request_error", "invalid_request_error"],
      ["api_error", "api_error"],
      ["card_error", "processing_error"],
      ["card_error", "authentication_required"]
    ].entries()) {
      const before = resendCalls.length;
      const ctx = collectingCtx();
      const res = await worker.fetch(
        webhookReq({
          id: `evt_pf_sys_${idx}`,
          type: "payment_intent.payment_failed",
          data: {
            object: {
              id: `pi_sys_${idx}`,
              amount: 5000,
              currency: "usd",
              last_payment_error: {
                type: errType,
                code
              }
            }
          }
        }),
        env,
        ctx
      );
      await ctx.settle();
      eq(res.status, 200, `systemic ${code}: webhook returns 200`);
      eq(resendCalls.length, before + 1, `systemic ${code} triggers alertOwner`);
    }
  } finally {
    console.log = origLog;
    global.fetch = origFetch;
  }
}

async function testCmsEmailCopyOverrides() {
  console.log("\n=== 4. CMS Automated Email Message Overrides & Safe Fallbacks ===");
  const { buyerOrderConfirmationEmail } = await import("../workers/routes/stripe-webhook.js");
  const { shipNoticeEmail, DEFAULT_SHIP_NOTICE_INTRO } =
    await import("../workers/routes/ship-notice.js");
  const {
    usageGuideEmail,
    reviewRequestEmail,
    recoveryEmail,
    birthdayEmail,
    DEFAULT_USAGE_GUIDE_INTRO,
    DEFAULT_RECOVERY_INTRO
  } = await import("../workers/routes/retention-emails.js");
  const { recipientEmailBody } = await import("../workers/routes/gift-cards.js");
  const { orderLinkEmail, DEFAULT_ORDER_LINK_INTRO } = await import("../workers/routes/orders.js");

  const xssIntro = "Custom <script>alert(1)</script> & warm Landrum greeting!";
  const escapedSnippet =
    "Custom &lt;script&gt;alert(1)&lt;/script&gt; &amp; warm Landrum greeting!";

  // Buyer order confirmation override + fallback
  const confirmCustom = buyerOrderConfirmationEmail(
    { id: "cs_test_cms01", amount_total: 2000, metadata: {} },
    null,
    { siteOrigin: SITE, intro: xssIntro }
  );
  assert(
    confirmCustom.html.includes(escapedSnippet) &&
      !confirmCustom.html.includes("<script>") &&
      confirmCustom.text.includes(xssIntro),
    "buyerOrderConfirmationEmail honors custom CMS intro and escapes HTML"
  );
  const confirmBlank = buyerOrderConfirmationEmail(
    { id: "cs_test_cms02", amount_total: 2000, metadata: {} },
    null,
    { siteOrigin: SITE, intro: "   " }
  );
  assert(
    confirmBlank.text.includes("officially on the bench"),
    "buyerOrderConfirmationEmail falls back cleanly when CMS intro is blank"
  );

  // Ship notice override + fallback
  const shipCustom = shipNoticeEmail("cs_test_ship1", "https://usps.com/t/1", SITE, xssIntro);
  assert(
    shipCustom.html.includes(escapedSnippet) && shipCustom.text.includes(xssIntro),
    "shipNoticeEmail honors custom CMS intro and escapes HTML"
  );
  const shipBlank = shipNoticeEmail("cs_test_ship2", null, SITE, "");
  assert(
    shipBlank.text.includes(DEFAULT_SHIP_NOTICE_INTRO),
    "shipNoticeEmail falls back to default copy when blank"
  );

  // Usage guide override + fallback
  const usageProd = [
    { id: "sleep-salve", name: "Sleep Salve", usageGuide: { howToApply: "Rub a pea-sized dab." } }
  ];
  const usageCustom = usageGuideEmail(usageProd, SITE, null, xssIntro);
  assert(
    usageCustom.html.includes(escapedSnippet) && usageCustom.text.includes(xssIntro),
    "usageGuideEmail honors custom CMS intro and escapes HTML"
  );
  const usageBlank = usageGuideEmail(usageProd, SITE, null, "");
  assert(
    usageBlank.html.includes("actually use the thing"),
    "usageGuideEmail falls back to default intro when blank"
  );
  assert(DEFAULT_USAGE_GUIDE_INTRO.length > 10, "DEFAULT_USAGE_GUIDE_INTRO exported");

  // Review request override + fallback
  const reviewCustom = reviewRequestEmail(
    { id: "sleep-salve", name: "Sleep Salve" },
    SITE,
    xssIntro
  );
  assert(
    reviewCustom.html.includes(escapedSnippet) && reviewCustom.text.includes(xssIntro),
    "reviewRequestEmail honors custom CMS intro and escapes HTML"
  );
  const reviewBlank = reviewRequestEmail({ id: "sleep-salve", name: "Sleep Salve" }, SITE, "  ");
  assert(
    reviewBlank.text.includes("Tell us the truth"),
    "reviewRequestEmail falls back cleanly when blank"
  );

  // Recovery email override + fallback
  const recCustom = recoveryEmail("https://checkout.stripe.com/c/pay/123", xssIntro);
  assert(
    recCustom.html.includes(escapedSnippet) && recCustom.text.includes(xssIntro),
    "recoveryEmail honors custom CMS intro and escapes HTML"
  );
  const recBlank = recoveryEmail("https://checkout.stripe.com/c/pay/123", "");
  assert(
    recBlank.text.includes(DEFAULT_RECOVERY_INTRO),
    "recoveryEmail falls back to default intro when blank"
  );

  // Birthday email override + preserves dollar amount & code
  const bdayCustom = birthdayEmail("BDAY5", 500, SITE, xssIntro);
  assert(
    bdayCustom.html.includes(escapedSnippet) &&
      bdayCustom.html.includes("$5.00 off") &&
      bdayCustom.html.includes("BDAY5") &&
      bdayCustom.text.includes(xssIntro) &&
      bdayCustom.text.includes("$5.00 off: BDAY5"),
    "birthdayEmail honors custom CMS intro while preserving dollar amount and code"
  );

  // Gift card recipient optional shop note
  const gcCustom = recipientEmailBody("YALL-ABCD1234", 5000, "Alex", "", xssIntro);
  assert(
    gcCustom.html.includes(escapedSnippet) &&
      gcCustom.html.includes("YALL-ABCD1234") &&
      gcCustom.text.includes(xssIntro),
    "recipientEmailBody includes optional escaped CMS shop note"
  );
  const gcBlank = recipientEmailBody("YALL-ABCD1234", 5000, "Alex", "", "");
  assert(
    !gcBlank.text.includes(xssIntro) && gcBlank.html.includes("YALL-ABCD1234"),
    "recipientEmailBody omits extra paragraph when CMS shop note is blank"
  );

  // Order history magic-link email override + fallback
  const linkCustom = orderLinkEmail(`${SITE}/orders.html?token=abc`, xssIntro);
  assert(
    linkCustom.html.includes(escapedSnippet) && linkCustom.text.includes(xssIntro),
    "orderLinkEmail honors custom CMS intro and escapes HTML"
  );
  const linkBlank = orderLinkEmail(`${SITE}/orders.html?token=abc`, "");
  assert(
    linkBlank.text.includes(DEFAULT_ORDER_LINK_INTRO),
    "orderLinkEmail falls back to default intro when blank"
  );
}

async function testGiftCardThemeEmails() {
  console.log("\n5. Gift card occasion themes: recipientEmailBody & giftCardUnitsFrom");
  const {
    recipientEmailBody,
    giftCardUnitsFrom,
    GIFT_CARD_THEMES,
    normalizeGiftCardTheme,
    validateGiftCardTheme
  } = await import("../workers/routes/gift-cards.js");

  for (const [slug, meta] of Object.entries(GIFT_CARD_THEMES)) {
    const email = recipientEmailBody(
      "YALL-THEME-1234",
      5000,
      "Alex <script>",
      "Enjoy <b>this</b>!",
      "",
      slug
    );
    const expectedSubject = meta.emailSubject.replace("{amount}", "$50.00");
    assert(
      email.subject === expectedSubject,
      `theme '${slug}' sets expected email subject (${expectedSubject})`
    );
    const escapedHeading = meta.emailHeading.replace(/'/g, "&#39;");
    assert(
      email.html.includes(escapedHeading) && email.html.includes(meta.editionLabel),
      `theme '${slug}' renders occasion heading and edition label in HTML`
    );
    assert(
      email.html.includes(meta.emailAccent),
      `theme '${slug}' applies occasion accent color (${meta.emailAccent})`
    );
    assert(
      !email.html.includes("<script>") &&
        email.html.includes("&lt;script&gt;") &&
        !email.html.includes("<b>this</b>") &&
        email.html.includes("&lt;b&gt;this&lt;/b&gt;"),
      `theme '${slug}' escapes HTML in sender and personal message`
    );
  }

  // Fallback for unknown / missing theme
  const fallback = recipientEmailBody("YALL-FALLBACK", 2500, "Sam", "", "", "not-a-theme");
  eq(
    fallback.subject,
    GIFT_CARD_THEMES.classic.emailSubject.replace("{amount}", "$25.00"),
    "unknown theme slug falls back to classic subject"
  );
  eq(normalizeGiftCardTheme("unknown"), "classic", "normalizeGiftCardTheme defaults to classic");
  eq(validateGiftCardTheme("birthday"), { valid: true, theme: "birthday" }, "valid theme passes");
  eq(validateGiftCardTheme("neon").valid, false, "unknown theme fails validateGiftCardTheme");

  // giftCardUnitsFrom parses theme and defaults omitted/invalid to classic
  const units = giftCardUnitsFrom({
    gift_card_1_amount_cents: "5000",
    gift_card_1_recipient: "bday@example.com",
    gift_card_1_theme: "birthday",
    gift_card_2_amount_cents: "2500",
    gift_card_2_recipient: "classic@example.com",
    gift_card_3_amount_cents: "7500",
    gift_card_3_recipient: "bad@example.com",
    gift_card_3_theme: "bogus"
  });
  eq(units[0].theme, "birthday", "giftCardUnitsFrom preserves valid theme slug");
  eq(units[1].theme, "classic", "giftCardUnitsFrom defaults omitted theme to classic");
  eq(units[2].theme, "classic", "giftCardUnitsFrom normalizes unknown theme to classic");
}

async function run() {
  await testBuyerOrderConfirmation();
  await testDisputeWebhooks();
  await testPaymentIntentFailed();
  await testCmsEmailCopyOverrides();
  await testGiftCardThemeEmails();

  assert(passed > 0, "suite ran non-zero assertions");
  console.log(`\nworker-disputes-confirm.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  return { passed, failed };
}

if (require.main === module) {
  run().catch((err) => {
    console.error("worker-disputes-confirm.test.js error:", err);
    process.exit(1);
  });
}

module.exports = { run };

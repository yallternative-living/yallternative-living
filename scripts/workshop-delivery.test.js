#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { makeD1 } = require("./lib/d1-emulator.js");

const ROOT = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(ROOT, "scripts/fixtures/catalog");
const eventsData = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "events.json"), "utf8"));
const sampleWorkshop = (eventsData.workshops || [])[0];
assert(
  sampleWorkshop && sampleWorkshop.id,
  "fixture events.json must contain at least one workshop"
);

const productsData = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "products.json"), "utf8"));
const contentData = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "content.json"), "utf8"));
const plainProduct = productsData.products.find(
  (p) =>
    p.inStock !== false &&
    !p.comingSoon &&
    p.id !== "gift-card" &&
    typeof p.price === "number" &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
);
assert(
  plainProduct && plainProduct.id,
  "fixture products.json must contain at least one plain product"
);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (err) {
    failed++;
    console.error("  ✗ " + name + ": " + (err && err.message ? err.message : err));
  }
}

(async () => {
  const { deliveryKindOf, deliveryKindOfPaymentIntent, parseWorkshopIds } =
    await import("../workers/state/stripe-orders.js");
  const { normalizeDelivery } = await import("../workers/state/orders.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  const { buyerOrderConfirmationEmail, workshopGoogleCalendarUrl } =
    await import("../workers/routes/stripe-webhook.js");
  const { workshopReminderEmail } = await import("../workers/routes/workshop-reminders.js");
  const { handleOrderSummary } = await import("../workers/routes/order-summary.js");
  const workerMod = await import("../workers/checkout.js");
  const worker = workerMod.default;

  const makeOrderStatus = require("../assets/js/order-status.js");
  const orderFulfillment = require("../assets/js/order-fulfillment.js");

  console.log("\n=== 1. Delivery kind classification (stripe-orders & orders) ===");

  await test("parseWorkshopIds parses, trims, and deduplicates comma-separated metadata.workshop_ids", () => {
    assert.deepStrictEqual(
      parseWorkshopIds({ workshop_ids: " a , b,a , " }),
      ["a", "b"],
      "should deduplicate and trim"
    );
    assert.deepStrictEqual(parseWorkshopIds({ workshop_ids: "" }), []);
    assert.deepStrictEqual(parseWorkshopIds(null), []);
  });

  await test("deliveryKindOf classifies workshop-only session via metadata.workshop_ids as 'workshop'", () => {
    const kind = deliveryKindOf({
      metadata: { workshop_ids: sampleWorkshop.id }
    });
    assert.strictEqual(kind, "workshop");
  });

  await test("deliveryKindOf classifies workshop-only session via ticket-* line_items as 'workshop'", () => {
    const kind = deliveryKindOf({
      metadata: {},
      line_items: {
        data: [
          {
            quantity: 1,
            price: { product: { metadata: { yl_product_id: "ticket-" + sampleWorkshop.id } } }
          }
        ]
      }
    });
    assert.strictEqual(kind, "workshop");
  });

  await test("deliveryKindOf classifies mixed physical + workshop session as 'ship'", () => {
    const kind = deliveryKindOf({
      metadata: { workshop_ids: sampleWorkshop.id },
      shipping_details: { address: { line1: "100 Main St", city: "Landrum", state: "SC" } }
    });
    assert.strictEqual(kind, "ship");
  });

  await test("deliveryKindOf classifies pickup + workshop session as 'pickup'", () => {
    const kind = deliveryKindOf({
      metadata: { workshop_ids: sampleWorkshop.id, pickup_market: "Landrum Farmers Market" }
    });
    assert.strictEqual(kind, "pickup");
  });

  await test("deliveryKindOf keeps gift-card-only session strictly on 'digital'", () => {
    const kind = deliveryKindOf({
      metadata: {}
    });
    assert.strictEqual(kind, "digital");
  });

  await test("deliveryKindOfPaymentIntent classifies workshop-only PI as 'workshop'", () => {
    assert.strictEqual(
      deliveryKindOfPaymentIntent({ metadata: { workshop_ids: sampleWorkshop.id } }),
      "workshop"
    );
    assert.strictEqual(
      deliveryKindOfPaymentIntent({
        metadata: {
          yl_items: JSON.stringify([{ id: "ticket-" + sampleWorkshop.id, k: "ticket", q: 1 }])
        }
      }),
      "workshop"
    );
  });

  await test("deliveryKindOfPaymentIntent classifies mixed physical + workshop PI as 'ship'", () => {
    assert.strictEqual(
      deliveryKindOfPaymentIntent({
        metadata: { workshop_ids: sampleWorkshop.id },
        shipping: { address: { line1: "100 Main St", city: "Landrum", state: "SC" } }
      }),
      "ship"
    );
  });

  await test("deliveryKindOfPaymentIntent keeps gift-card-only PI strictly on 'digital'", () => {
    assert.strictEqual(deliveryKindOfPaymentIntent({ metadata: {} }), "digital");
  });

  await test("normalizeDelivery preserves 'workshop' and returns null for unknown values", () => {
    assert.strictEqual(normalizeDelivery("workshop"), "workshop");
    assert.strictEqual(normalizeDelivery("digital"), "digital");
    assert.strictEqual(normalizeDelivery("pickup"), "pickup");
    assert.strictEqual(normalizeDelivery("unknown"), null);
  });

  console.log("\n=== 2. Checkout session & PaymentIntent workshop_ids metadata ===");

  resetSchemaMemo();
  const sharedDb = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(sharedDb);

  async function makeCheckoutTestEnv(capturedBodies) {
    const db = sharedDb;
    const origFetch = global.fetch;
    global.fetch = async (url, init) => {
      const u = typeof url === "string" ? url : url && url.url ? url.url : String(url);
      const bodyStr = init && init.body != null ? String(init.body) : "";
      if (u.endsWith("/assets/data/products.json")) {
        return new Response(JSON.stringify(productsData), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.endsWith("/assets/data/content.json")) {
        return new Response(JSON.stringify(contentData), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.endsWith("/assets/data/events.json")) {
        const futureEvents = {
          ...eventsData,
          workshops: (eventsData.workshops || []).map((w) => ({
            ...w,
            date: "2027-06-15",
            endDate: "2027-06-15",
            ticketUrl: "",
            spots: 10,
            soldOut: false
          }))
        };
        return new Response(JSON.stringify(futureEvents), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("/v1/checkout/sessions")) {
        capturedBodies.push({
          endpoint: "checkout/sessions",
          params: new URLSearchParams(bodyStr)
        });
        return new Response(
          JSON.stringify({ id: "cs_test_workshop123", url: "https://checkout.stripe.com/test" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("/v1/payment_intents")) {
        capturedBodies.push({ endpoint: "payment_intents", params: new URLSearchParams(bodyStr) });
        return new Response(
          JSON.stringify({ id: "pi_test_workshop123", client_secret: "pi_test_secret" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("/v1/tax/settings")) {
        return new Response(JSON.stringify({ status: "inactive" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: { message: "unexpected " + u } }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    };
    return {
      env: {
        SITE_ORIGIN: "https://yallternativeliving.com",
        STRIPE_SECRET_KEY: "sk_test_dummy_workshop",
        ALLOWED_ORIGINS: "https://yallternativeliving.com",
        STATE_DB: db
      },
      restore: () => {
        global.fetch = origFetch;
      }
    };
  }

  await test("POST /checkout records metadata[workshop_ids] for workshop tickets", async () => {
    const captured = [];
    const { env, restore } = await makeCheckoutTestEnv(captured);
    try {
      const req = new Request("https://checkout.yallternativeliving.com/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({
          items: [{ id: "ticket-" + sampleWorkshop.id, qty: 1 }]
        })
      });
      const res = await worker.fetch(req, env, {});
      assert.strictEqual(res.status, 200);
      const call = captured.find((c) => c.endpoint === "checkout/sessions");
      assert(call, "expected Stripe Checkout Session call");
      assert.strictEqual(call.params.get("metadata[workshop_ids]"), sampleWorkshop.id);
    } finally {
      restore();
    }
  });

  await test("POST /express-checkout records metadata[workshop_ids] for mixed physical + workshop cart", async () => {
    const captured = [];
    const { env, restore } = await makeCheckoutTestEnv(captured);
    try {
      const req = new Request("https://checkout.yallternativeliving.com/express-checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://yallternativeliving.com"
        },
        body: JSON.stringify({
          items: [
            { id: plainProduct.id, qty: 1 },
            { id: "ticket-" + sampleWorkshop.id, qty: 1 }
          ],
          shippingAddress: {
            line1: "100 Main St",
            city: "Landrum",
            state: "SC",
            postal_code: "29356",
            country: "US"
          }
        })
      });
      const res = await worker.fetch(req, env, {});
      const text = await res.text();
      assert.strictEqual(res.status, 200, text);
      const call = captured.find((c) => c.endpoint === "payment_intents");
      assert(call, "expected Stripe PaymentIntent call");
      assert.strictEqual(call.params.get("metadata[workshop_ids]"), sampleWorkshop.id);
    } finally {
      restore();
    }
  });

  console.log("\n=== 3. Order summary endpoint & disclosure boundary ===");

  await test("order-summary returns fulfillment: 'workshop' for workshop-only Checkout Session without widening disclosure", async () => {
    const origFetch = global.fetch;
    global.fetch = async () =>
      new Response(
        JSON.stringify({
          id: "cs_test_wssummary1234",
          status: "complete",
          payment_status: "paid",
          amount_subtotal: 6000,
          amount_total: 6000,
          currency: "usd",
          customer_details: { email: "buyer@example.com", name: "Secret Buyer" },
          metadata: { workshop_ids: sampleWorkshop.id }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    try {
      const res = await handleOrderSummary(
        new Request("https://checkout.yallternativeliving.com/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: "cs_test_wssummary1234" })
        }),
        { STRIPE_SECRET_KEY: "sk_test_dummy" },
        "https://yallternativeliving.com"
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.found, true);
      assert.strictEqual(body.fulfillment, "workshop");
      assert.strictEqual(body.amountTotalCents, 6000);
      // Disclosure boundary: no workshopIds, no email, no customer name, no line items
      assert.strictEqual("workshopIds" in body, false);
      assert.strictEqual("email" in body, false);
      assert.strictEqual("items" in body, false);
      assert.strictEqual("customer_details" in body, false);
    } finally {
      global.fetch = origFetch;
    }
  });

  await test("order-summary returns fulfillment: 'workshop' for workshop-only PaymentIntent", async () => {
    const origFetch = global.fetch;
    global.fetch = async () =>
      new Response(
        JSON.stringify({
          id: "pi_test_ws_summary_1234",
          status: "succeeded",
          amount: 6000,
          amount_received: 6000,
          currency: "usd",
          metadata: {
            yl_checkout_flow: "express",
            workshop_ids: sampleWorkshop.id,
            yl_has_physical: "false",
            yl_subtotal_cents: "6000"
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    try {
      const res = await handleOrderSummary(
        new Request("https://checkout.yallternativeliving.com/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: "pi_test_ws_summary_1234" })
        }),
        { STRIPE_SECRET_KEY: "sk_test_dummy" },
        "https://yallternativeliving.com"
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.found, true);
      assert.strictEqual(body.fulfillment, "workshop");
      assert.strictEqual("workshopIds" in body, false);
    } finally {
      global.fetch = origFetch;
    }
  });

  console.log("\n=== 4. Buyer confirmation email rendering ===");

  await test("buyerOrderConfirmationEmail renders workshop venue, address, Maps, and Google Calendar links for workshop-only orders", () => {
    const session = {
      id: "cs_test_ws_email_01",
      amount_total: 6000,
      currency: "usd",
      customer_details: { name: "Alex", email: "alex@example.com" },
      metadata: { workshop_ids: sampleWorkshop.id },
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 }
    };
    const items = [
      {
        description: sampleWorkshop.name + " (Ticket)",
        quantity: 1,
        amount_total: 6000,
        price: { product: { metadata: { yl_product_id: "ticket-" + sampleWorkshop.id } } }
      }
    ];
    const mail = buyerOrderConfirmationEmail(session, items, {
      workshopEvents: [sampleWorkshop]
    });
    assert(
      mail.html.includes("Workshop seat reserved:"),
      "HTML should include Workshop seat reserved:"
    );
    assert(mail.html.includes(sampleWorkshop.venue), "HTML should include venue name");
    assert(mail.html.includes(sampleWorkshop.address), "HTML should include street address");
    assert(
      mail.html.includes("https://www.google.com/maps/dir/?api=1&amp;destination="),
      "HTML should include Google Maps link"
    );
    assert(
      mail.html.includes("https://calendar.google.com/calendar/render?action=TEMPLATE"),
      "HTML should include Google Calendar link"
    );
    assert(!mail.html.includes("Digital delivery"), "HTML must not say Digital delivery");
    assert(!mail.html.includes(">Shipping<"), "HTML must omit Shipping row for workshop-only");

    assert(
      mail.text.includes("Workshop seat reserved:"),
      "Text should include Workshop seat reserved:"
    );
    assert(mail.text.includes(sampleWorkshop.venue), "Text should include venue");
    assert(mail.text.includes(sampleWorkshop.address), "Text should include address");
    assert(
      mail.text.includes("https://www.google.com/maps/dir/?api=1&destination="),
      "Text should include Google Maps link"
    );
    assert(
      mail.text.includes("https://calendar.google.com/calendar/render?action=TEMPLATE"),
      "Text should include Google Calendar link"
    );
    assert(!mail.text.includes("Digital delivery"), "Text must not say Digital delivery");
  });

  await test("buyerOrderConfirmationEmail renders both shipping and workshop venue block for mixed physical + workshop orders", () => {
    const session = {
      id: "cs_test_mixed_email_01",
      amount_total: 8399,
      currency: "usd",
      customer_details: { name: "Alex", email: "alex@example.com" },
      shipping_details: {
        address: { line1: "100 Main St", city: "Landrum", state: "SC", postal_code: "29356" }
      },
      metadata: { workshop_ids: sampleWorkshop.id },
      total_details: { amount_discount: 0, amount_shipping: 599, amount_tax: 0 }
    };
    const items = [
      { description: plainProduct.name, quantity: 1, amount_total: 1800 },
      {
        description: sampleWorkshop.name + " (Ticket)",
        quantity: 1,
        amount_total: 6000,
        price: { product: { metadata: { yl_product_id: "ticket-" + sampleWorkshop.id } } }
      }
    ];
    const mail = buyerOrderConfirmationEmail(session, items, {
      workshopEvents: [sampleWorkshop]
    });
    assert(mail.html.includes("1–3 business days"), "HTML should retain shipping timeline");
    assert(mail.html.includes("Workshop seat reserved:"), "HTML should include workshop card");
    assert(mail.html.includes(sampleWorkshop.venue), "HTML should include venue");
    assert(mail.text.includes("Workshop seat reserved:"), "Text should include workshop block");
  });

  await test("buyerOrderConfirmationEmail renders clean events.html fallback when workshop ID is missing from events.json", () => {
    const session = {
      id: "cs_test_missing_ws_01",
      amount_total: 4500,
      currency: "usd",
      metadata: { workshop_ids: "nonexistent-workshop-2099" },
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 }
    };
    const items = [{ description: "Mystery Workshop Ticket", quantity: 1, amount_total: 4500 }];
    const mail = buyerOrderConfirmationEmail(session, items);
    assert(mail.html.includes("https://yallternativeliving.com/events.html"));
    assert(mail.text.includes("https://yallternativeliving.com/events.html"));
    assert(!mail.html.includes("Digital delivery"));
  });

  await test("workshopGoogleCalendarUrl preserves prefix date parsing, fallbacks, and parity across confirmation and reminder emails", () => {
    assert.strictEqual(workshopGoogleCalendarUrl(null), "");
    assert.strictEqual(workshopGoogleCalendarUrl({ date: "not-a-date" }), "");

    const isoWorkshop = {
      id: "salve-iso-2026",
      name: "Herbal Salve Workshop",
      date: "2026-12-11T14:00:00-05:00",
      endDate: "2026-12-12T16:30:00-05:00",
      dateLabel: "Dec 11–12, 2026 · 2pm",
      note: "Bring an apron.",
      venue: "Half Rooted",
      address: "1419 Wade Hampton Blvd",
      location: "Greenville, SC",
      zip: "29609"
    };
    const isoUrl = workshopGoogleCalendarUrl(isoWorkshop);
    const parsedIso = new URL(isoUrl);
    assert.strictEqual(parsedIso.searchParams.get("action"), "TEMPLATE");
    assert.strictEqual(
      parsedIso.searchParams.get("text"),
      "Herbal Salve Workshop — Y'allternative Living"
    );
    assert.strictEqual(parsedIso.searchParams.get("dates"), "20261211/20261213");
    assert.strictEqual(
      parsedIso.searchParams.get("details"),
      "When: Dec 11–12, 2026 · 2pm\n\nBring an apron."
    );
    assert.strictEqual(
      parsedIso.searchParams.get("location"),
      "Half Rooted, 1419 Wade Hampton Blvd, Greenville, SC 29609"
    );

    const minimalWorkshop = {
      id: "minimal-ws-2026",
      date: "2026-12-15T18:00:00Z",
      endDate: "invalid-end"
    };
    const minimalUrl = workshopGoogleCalendarUrl(minimalWorkshop);
    const parsedMinimal = new URL(minimalUrl);
    assert.strictEqual(parsedMinimal.searchParams.get("text"), "Y'allternative Living Workshop");
    assert.strictEqual(parsedMinimal.searchParams.get("dates"), "20261215/20261216");
    assert.strictEqual(
      parsedMinimal.searchParams.get("details"),
      "Your reserved workshop seat with Y'allternative Living."
    );
    assert.strictEqual(parsedMinimal.searchParams.get("location"), "Landrum, SC");

    const confirmMail = buyerOrderConfirmationEmail(
      {
        id: "cs_test_ws_cal_01",
        amount_total: 6000,
        currency: "usd",
        metadata: { workshop_ids: isoWorkshop.id },
        total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 }
      },
      [
        {
          description: isoWorkshop.name + " (Ticket)",
          quantity: 1,
          amount_total: 6000,
          price: { product: { metadata: { yl_product_id: "ticket-" + isoWorkshop.id } } }
        }
      ],
      { workshopEvents: [isoWorkshop] }
    );
    assert(
      confirmMail.text.includes(`Add to Google Calendar: ${isoUrl}`),
      "confirmation email uses identical workshopGoogleCalendarUrl"
    );

    const reminderMail = workshopReminderEmail(isoWorkshop, "WS999999");
    assert(
      reminderMail.text.includes(isoUrl),
      "reminder email uses identical workshopGoogleCalendarUrl"
    );
  });

  await test("buyerOrderConfirmationEmail keeps gift-card-only orders on Digital delivery", () => {
    const session = {
      id: "cs_test_gc_only_01",
      amount_total: 2500,
      currency: "usd",
      metadata: {},
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 }
    };
    const items = [{ description: "Digital Gift Card", quantity: 1, amount_total: 2500 }];
    const mail = buyerOrderConfirmationEmail(session, items);
    assert(mail.html.includes("Digital delivery"));
    assert(mail.text.includes("Digital delivery"));
    assert(!mail.html.includes("Workshop Seat Reserved"));
  });

  console.log("\n=== 5. Order status & fulfillment UI logic ===");

  const statusMod = makeOrderStatus({
    byId: () => null,
    attrEsc: (s) => String(s || ""),
    safeLinkUrl: (u) => u,
    formatMoney: (n) => "$" + Number(n).toFixed(2),
    setTpl: () => {},
    siteFlagEnabled: () => true
  });

  await test("orderStatusPlainWords & orderStatusNextStep handle workshop orders", () => {
    const reservedOrder = {
      status: "complete",
      paymentStatus: "paid",
      delivery: "workshop",
      fulfillment: { status: "unfulfilled" }
    };
    assert.strictEqual(statusMod.orderStatusPlainWords(reservedOrder), "Seat reserved");
    assert.strictEqual(
      statusMod.orderStatusNextStep(reservedOrder),
      "Your workshop seat is reserved. Venue details and directions are below."
    );
    assert.strictEqual(
      statusMod.orderStatusPlainWords({
        ...reservedOrder,
        fulfillment: { status: "fulfilled" }
      }),
      "Attended"
    );
    assert.strictEqual(
      statusMod.orderStatusPlainWords({
        ...reservedOrder,
        fulfillment: { status: "delivered" }
      }),
      "Attended"
    );
  });

  await test("order-fulfillment.js builds 2-step stepper for workshop orders", () => {
    const reserved = orderFulfillment.buildFulfillmentModel({
      delivery: "workshop",
      fulfillment: { status: "unfulfilled" }
    });
    assert.strictEqual(reserved.delivery, "workshop");
    assert.strictEqual(reserved.steps.length, 2);
    assert.strictEqual(reserved.steps[0].labelEn, "Order Placed");
    assert.strictEqual(reserved.steps[1].labelEn, "Seat Reserved");
    assert.strictEqual(reserved.steps[1].state, "current");

    const attended = orderFulfillment.buildFulfillmentModel({
      delivery: "workshop",
      fulfillment: { status: "delivered" }
    });
    assert.strictEqual(attended.steps[1].labelEn, "Attended");
    assert.strictEqual(attended.steps[1].state, "complete");
  });

  console.log(`\nworkshop-delivery.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();

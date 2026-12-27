/**
 * @fileoverview Unit and integration tests for 24-hour workshop reminders:
 *   - workers/routes/workshop-reminders.js (runWorkshopReminders, workshopsStartingOn,
 *     orderMatchesWorkshop, workshopReminderEmail)
 *   - workers/checkout.js scheduled() cron wiring
 *
 * Run: node scripts/worker-workshop-reminders.test.js
 */

const { DatabaseSync } = require("node:sqlite");
const { makeD1, makeNamespace } = require("./lib/d1-emulator.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

const SITE = "https://yallternativeliving.com";
const SIGNING_SECRET = "workshop-reminders-signing-secret-0123456789";

const WORKSHOP_TOMORROW = {
  id: "yuletide-gathering-workshop-2026-12-11",
  name: "Sip, Sparkle & Create: A Yuletide Gathering",
  date: "2026-12-11",
  endDate: "2026-12-11",
  dateLabel: "December 11, 2026 · Friday, 6:30pm–8:30pm",
  location: "Greenville, SC",
  zip: "29609",
  venue: "Half Rooted Colombian Restaurant",
  address: "1419 Wade Hampton Blvd",
  price: 60,
  note: "Hands-on Yule witch ball ornament & mocktail magic."
};

const WORKSHOP_NEXT_WEEK = {
  id: "winter-salve-workshop-2026-12-18",
  name: "Winter Salve Blending",
  date: "2026-12-18",
  dateLabel: "December 18, 2026 · Friday, 6:00pm–8:00pm",
  location: "Landrum, SC",
  venue: "Landrum Depot",
  address: "211 N Trade Ave"
};

// 2026-12-10 10:00 AM America/New_York (EST = UTC-5 -> 15:00 UTC)
const DEC_10_10AM_NY = Date.UTC(2026, 11, 10, 15, 0, 0);
// 2026-12-10 08:00 AM America/New_York (before default hour 9)
const DEC_10_8AM_NY = Date.UTC(2026, 11, 10, 13, 0, 0);

async function makeEnv(overrides = {}) {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/state/migrations.js");
  resetSchemaMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);
  return {
    SITE_ORIGIN: SITE,
    RESEND_API_KEY: "re_test_workshop",
    MAGIC_LINK_SECRET: SIGNING_SECRET,
    ORDER_NOTIFY_EMAIL: "orders@yallternativeliving.com",
    STATE_DB: db,
    GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
    RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter),
    ...overrides
  };
}

async function seedWorkshopOrder(env, opts = {}) {
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordOrder } = await import("../workers/state/retention.js");
  const sessionId = opts.sessionId || "cs_test_ws_1";
  const email = opts.email || "attendee@example.com";
  const workshopId = opts.workshopId || WORKSHOP_TOMORROW.id;
  const items = opts.items || [
    {
      name: `Ticket: ${WORKSHOP_TOMORROW.name}`,
      quantity: opts.quantity || 1,
      unitCents: 6000,
      productId: `ticket-${workshopId}`,
      kind: "ticket"
    }
  ];
  await recordOrderRow(env.STATE_DB, {
    sessionId,
    email,
    paymentIntent: opts.paymentIntent || `pi_${sessionId}`,
    created: opts.created || DEC_10_10AM_NY - 5 * 86400000,
    amountTotal: 6000,
    currency: "usd",
    status: opts.status || "processing",
    delivery: opts.delivery !== undefined ? opts.delivery : "workshop",
    items
  });
  await recordOrder(
    env.STATE_DB,
    {
      orderId: sessionId,
      email,
      productIds: [`ticket-${workshopId}`],
      categories: ["workshops"]
    },
    DEC_10_10AM_NY - 5 * 86400000
  );
  return { sessionId, email };
}

async function withMocks(fn, options = {}) {
  const originalFetch = global.fetch;
  const calls = { resend: [] };
  const eventsData = options.events || {
    upcoming: [],
    workshops: [WORKSHOP_TOMORROW, WORKSHOP_NEXT_WEEK]
  };
  const contentData = options.content || {
    site: {
      enableWorkshopReminders: true,
      enableMarketReminders: false,
      automations: { marketReminderHour: 9 }
    }
  };
  global.fetch = async (url, opts) => {
    const u = String(url);
    const jsonRes = (data, status = 200) => ({
      ok: status < 400,
      status,
      headers: { get: () => null },
      clone: () => ({ body: null }),
      json: async () => data,
      text: async () => JSON.stringify(data)
    });
    if (u.includes("events.json")) return jsonRes(eventsData);
    if (u.includes("content.json")) return jsonRes(contentData);
    if (u.includes("api.resend.com")) {
      const msg = JSON.parse((opts && opts.body) || "{}");
      calls.resend.push({ message: msg, headers: (opts && opts.headers) || {} });
      if (typeof options.resendHandler === "function") {
        return options.resendHandler(msg, calls.resend.length);
      }
      return jsonRes({ id: `email_ws_${calls.resend.length}` });
    }
    return jsonRes({}, 404);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = originalFetch;
  }
}

async function main() {
  const mod = await import("../workers/routes/workshop-reminders.js");
  const { suppressEmail } = await import("../workers/state/retention.js");
  const { recordChangeRequest } = await import("../workers/state/change-requests.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { orderEmailSent, WORKSHOP_REMINDER, workshopReminderSendId } =
    await import("../workers/state/order-emails.js");

  console.log("1. Pure helpers: workshopsStartingOn, orderMatchesWorkshop, workshopReminderEmail");
  {
    const matched = mod.workshopsStartingOn(
      { workshops: [WORKSHOP_TOMORROW, WORKSHOP_NEXT_WEEK] },
      "2026-12-11"
    );
    eq(matched.length, 1, "matches only workshops starting on tomorrow's date");
    eq(matched[0].id, WORKSHOP_TOMORROW.id, "matches expected workshop id");

    assert(
      mod.orderMatchesWorkshop(
        {
          line_items_json: JSON.stringify([
            { productId: `ticket-${WORKSHOP_TOMORROW.id}`, kind: "ticket", quantity: 2 }
          ])
        },
        WORKSHOP_TOMORROW.id
      ),
      "orderMatchesWorkshop matches ticket-<workshopId>"
    );
    assert(
      !mod.orderMatchesWorkshop(
        {
          line_items_json: JSON.stringify([
            { productId: `ticket-${WORKSHOP_NEXT_WEEK.id}`, kind: "ticket", quantity: 1 }
          ])
        },
        WORKSHOP_TOMORROW.id
      ),
      "orderMatchesWorkshop ignores other workshops"
    );

    const email = mod.workshopReminderEmail(WORKSHOP_TOMORROW, "WS123456", SITE);
    assert(email.subject.includes(WORKSHOP_TOMORROW.name), "subject names the workshop");
    assert(
      email.html.includes("Half Rooted Colombian Restaurant") &&
        email.html.includes("1419 Wade Hampton Blvd"),
      "HTML includes venue and street address"
    );
    assert(
      email.html.includes("google.com/maps/dir/?api=1&amp;destination=") &&
        email.text.includes("https://www.google.com/maps/dir/?api=1&destination="),
      "includes Google Maps directions link in HTML and text"
    );
    assert(
      email.html.includes("calendar.google.com/calendar/render?action=TEMPLATE") &&
        email.text.includes("https://calendar.google.com/calendar/render?action=TEMPLATE"),
      "includes Google Calendar link in HTML and text"
    );
    assert(
      email.html.includes(`${SITE}/orders.html`) && email.text.includes(`${SITE}/orders.html`),
      "includes /orders.html link to manage seat"
    );
    assert(
      !/unsubscribe/i.test(email.html) && !/unsubscribe/i.test(email.text),
      "transactional reminder has no marketing unsubscribe footer"
    );
  }

  console.log("2. Gating: disabled flag, too-early hour, missing RESEND_API_KEY");
  {
    const env = await makeEnv();
    await seedWorkshopOrder(env);
    await withMocks(
      async (calls) => {
        const res = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY);
        eq(res.reason, "disabled", "enableWorkshopReminders: false disables job");
        eq(calls.resend.length, 0, "no email sent when disabled");
      },
      { content: { site: { enableWorkshopReminders: false } } }
    );

    await withMocks(async (calls) => {
      const res = await mod.runWorkshopReminders(env, null, DEC_10_8AM_NY);
      eq(res.reason, "too-early", "does not run before configured NY hour");
      eq(calls.resend.length, 0, "no email sent before NY hour");
    });

    const unconfiguredEnv = await makeEnv({ RESEND_API_KEY: "" });
    await seedWorkshopOrder(unconfiguredEnv);
    await withMocks(async () => {
      const res = await mod.runWorkshopReminders(unconfiguredEnv, null, DEC_10_10AM_NY);
      eq(res.reason, "unconfigured", "skips cleanly without RESEND_API_KEY");
    });
  }

  console.log("3. Eligibility, suppression, idempotency, and zero PII");
  {
    const env = await makeEnv();
    // Eligible normal buyer
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_active",
      email: "active@example.com",
      quantity: 2
    });
    // Marketing-unsubscribed buyer -> MUST STILL RECEIVE transactional workshop reminder
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_unsub",
      email: "unsub@example.com"
    });
    await suppressEmail(env.STATE_DB, "unsub@example.com", "unsubscribe");
    // Bounced buyer -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_bounced",
      email: "bounced@example.com"
    });
    await suppressEmail(env.STATE_DB, "bounced@example.com", "bounce");
    // Refunded workshop order -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_refunded",
      email: "refunded@example.com",
      status: "refunded"
    });
    // Cancelled workshop order via active cancel_order change request -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_cancel_hold",
      email: "cancelling@example.com"
    });
    await recordChangeRequest(env.STATE_DB, {
      id: "YL-CR-ABCD-1234",
      sessionId: "cs_ws_cancel_hold",
      emailHash: await hashEmail("cancelling@example.com"),
      requestType: "cancel_order",
      status: "pending"
    });
    // Cancelled workshop order via resolved cancel_order (e.g. before refund webhook) -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_cancel_resolved",
      email: "cancelled-resolved@example.com"
    });
    await recordChangeRequest(env.STATE_DB, {
      id: "YL-CR-ABCD-1235",
      sessionId: "cs_ws_cancel_resolved",
      emailHash: await hashEmail("cancelled-resolved@example.com"),
      requestType: "cancel_order",
      status: "resolved"
    });
    // Transferred workshop order (resolved transfer_seat) -> MUST BE SKIPPED for original buyer
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_transfer_resolved",
      email: "transferred-out@example.com"
    });
    await recordChangeRequest(env.STATE_DB, {
      id: "YL-CR-ABCD-1236",
      sessionId: "cs_ws_transfer_resolved",
      emailHash: await hashEmail("transferred-out@example.com"),
      requestType: "transfer_seat",
      status: "resolved"
    });
    // Mixed physical + workshop order (parcel shipped) -> MUST STILL RECEIVE workshop reminder
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_mixed_shipped",
      email: "mixed@example.com",
      delivery: "ship",
      status: "shipped",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          variant: "2 oz",
          kind: "product"
        },
        {
          name: `Ticket: ${WORKSHOP_TOMORROW.name}`,
          quantity: 1,
          unitCents: 4500,
          productId: `ticket-${WORKSHOP_TOMORROW.id}`,
          variant: "",
          kind: "ticket"
        }
      ]
    });
    // Non-workshop order (physical goods only) -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ship_order",
      email: "shipper@example.com",
      delivery: "ship",
      items: [
        {
          name: "Sleep Salve",
          quantity: 1,
          unitCents: 1800,
          productId: "sleep-salve",
          variant: "2 oz",
          kind: "product"
        }
      ]
    });
    // Order for next week's workshop -> MUST BE SKIPPED
    await seedWorkshopOrder(env, {
      sessionId: "cs_ws_nextweek",
      email: "nextweek@example.com",
      workshopId: WORKSHOP_NEXT_WEEK.id
    });

    const capturedLogs = [];
    const origLog = console.log;
    console.log = (...args) => capturedLogs.push(args.join(" "));
    try {
      await withMocks(async (calls) => {
        const first = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY);
        eq(first.reason, "ran", "first run completes");
        eq(
          first.sent,
          3,
          "sends to active, mixed physical+workshop, and marketing-unsubscribed buyers"
        );
        eq(first.skipped, 1, "skips bounced buyer");
        eq(first.failed, 0, "zero failures");
        eq(calls.resend.length, 3, "Resend called three times");

        const recipients = calls.resend.map((c) => c.message.to).sort();
        eq(
          recipients,
          ["active@example.com", "mixed@example.com", "unsub@example.com"],
          "exact recipient set includes active, mixed-order, and unsubscribed buyers only"
        );
        assert(
          calls.resend.every((c) => c.headers["Idempotency-Key"].startsWith("workshop-reminder-")),
          "Resend sends include workshop-reminder Idempotency-Key"
        );

        // Idempotency recorded in order_emails (zero PII)
        assert(
          await orderEmailSent(
            env.STATE_DB,
            WORKSHOP_REMINDER,
            workshopReminderSendId("cs_ws_active", WORKSHOP_TOMORROW.id)
          ),
          "order_emails records (session_id, workshop_id) idempotency key"
        );
        const rawEmailRows = await env.STATE_DB.prepare("SELECT send_key FROM order_emails").all();
        assert(
          rawEmailRows.results.every((r) => !r.send_key.includes("@")),
          "order_emails contains zero email PII"
        );

        // Running cron twice on same day sends ZERO duplicates
        const second = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY + 3600000);
        eq(second.reason, "already-ran", "second run on same day returns already-ran");
        eq(calls.resend.length, 3, "zero duplicate emails on second run");
      });
    } finally {
      console.log = origLog;
    }

    assert(
      capturedLogs.every(
        (line) =>
          !line.includes("@example.com") && !line.includes("active@") && !line.includes("unsub@")
      ),
      "Worker logs contain zero customer email PII"
    );
  }

  console.log("4. Batch truncation & resume without duplicates");
  {
    const env = await makeEnv();
    const total = mod.WORKSHOP_REMINDER_BATCH + 3; // 53 orders
    for (let i = 1; i <= total; i++) {
      await seedWorkshopOrder(env, {
        sessionId: `cs_ws_batch_${String(i).padStart(3, "0")}`,
        email: `buyer${i}@example.com`,
        created: DEC_10_10AM_NY - (total - i + 1) * 60000
      });
    }

    await withMocks(async (calls) => {
      const tick1 = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY);
      eq(tick1.sent, mod.WORKSHOP_REMINDER_BATCH, "tick 1 caps at WORKSHOP_REMINDER_BATCH");
      eq(tick1.truncated, true, "tick 1 marks truncated: true");

      // Next hourly tick resumes and sends only the remaining 3
      const tick2 = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY + 3600000);
      eq(tick2.sent, 3, "tick 2 sends remaining 3 orders");
      eq(tick2.truncated, false, "tick 2 completes without truncation");
      eq(calls.resend.length, total, "total emails across ticks equals exact attendee count");

      // Third tick does nothing
      const tick3 = await mod.runWorkshopReminders(env, null, DEC_10_10AM_NY + 7200000);
      eq(tick3.reason, "already-ran", "tick 3 sees day completed");
      eq(calls.resend.length, total, "zero duplicates after batch completes");
    });
  }

  console.log(`\nworker-workshop-reminders.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

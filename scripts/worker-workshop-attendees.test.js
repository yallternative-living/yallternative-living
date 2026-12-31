/**
 * @fileoverview Unit and integration tests for workshop attendee roster
 * validation, D1 persistence, Stripe webhook confirmation/emails/refunds,
 * 24-hour guest reminders, and pending/retention sweeps.
 *
 * Run: node scripts/worker-workshop-attendees.test.js
 */

"use strict";

const assert = require("assert");
const crypto = require("crypto");
const { createWorkerEnvFactory } = require("./lib/worker-test-env.js");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.stack || err.message}`);
  }
}

const SITE = "https://yallternativeliving.com";
const WEBHOOK_SECRET = "whsec_test_attendees_secret";
const WORKSHOP_ID = "summer-salve-workshop-2027-06-15";
const WORKSHOP = {
  id: WORKSHOP_ID,
  ticketId: `ticket-${WORKSHOP_ID}`,
  type: "workshop",
  name: "Summer Herbal Salve Blending",
  date: "2027-06-15",
  endDate: "2027-06-15",
  dateLabel: "June 15, 2027 · Tuesday, 6:30pm–8:30pm",
  location: "Greenville, SC",
  zip: "29609",
  venue: "Half Rooted Colombian Restaurant",
  address: "1419 Wade Hampton Blvd",
  price: 60,
  spots: 20,
  note: "Hands-on botanical salve workshop."
};

const makeEnv = createWorkerEnvFactory({
  defaults: {
    SITE_ORIGIN: SITE,
    SITE_URL: SITE,
    STRIPE_SECRET_KEY: "sk_test_attendees",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_attendees",
    MAGIC_LINK_SECRET: "magic-secret-attendees-0123456789",
    ORDER_NOTIFY_EMAIL: "orders@yallternativeliving.com"
  }
});

function signStripe(rawBody, secret = WEBHOOK_SECRET) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}

async function run() {
  console.log("Worker Workshop Attendees Tests\n");

  const attState = await import("../workers/state/workshop-attendees.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { recordOrder, suppressEmail } = await import("../workers/state/retention.js");
  const { runWorkshopReminders } = await import("../workers/routes/workshop-reminders.js");
  const workerMod = await import("../workers/checkout.js");
  const worker = workerMod.default;

  await test("validateWorkshopAttendees validates length caps, emails, and non-buyer names", async () => {
    const ok = attState.validateWorkshopAttendees(
      [
        { seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "Mint" },
        {
          seatIndex: 1,
          useBuyer: false,
          name: "Jordan Avery",
          email: "jordan@example.com",
          allergies: "Eucalyptus"
        }
      ],
      2,
      WORKSHOP_ID,
      WORKSHOP.date
    );
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.attendees.length, 2);

    const badEmail = attState.validateWorkshopAttendees(
      [
        { seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "" },
        { seatIndex: 1, useBuyer: false, name: "Jordan", email: "bad-email", allergies: "" }
      ],
      2,
      WORKSHOP_ID,
      WORKSHOP.date
    );
    assert.strictEqual(badEmail.ok, false);
    assert.ok(badEmail.error.includes("valid guest email"));

    const missingName = attState.validateWorkshopAttendees(
      [
        { seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "" },
        { seatIndex: 1, useBuyer: false, name: "  ", email: "", allergies: "" }
      ],
      2,
      WORKSHOP_ID,
      WORKSHOP.date
    );
    assert.strictEqual(missingName.ok, false);
    assert.ok(missingName.error.includes("attendee name"));

    const tooLongAllergy = attState.validateWorkshopAttendees(
      [{ seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "x".repeat(301) }],
      1,
      WORKSHOP_ID,
      WORKSHOP.date
    );
    assert.strictEqual(tooLongAllergy.ok, false);
    assert.ok(tooLongAllergy.error.includes("300"));

    const tooLongName = attState.validateWorkshopAttendees(
      [{ seatIndex: 0, useBuyer: false, name: "a".repeat(161), email: "", allergies: "" }],
      1,
      WORKSHOP_ID,
      WORKSHOP.date
    );
    assert.strictEqual(tooLongName.ok, false);
    assert.ok(tooLongName.error.includes("160"));
  });

  await test("POST /checkout saves pending attendees in D1, rejects bad payloads, and keeps Stripe metadata PII-free", async () => {
    const env = await makeEnv();
    const stripeBodies = [];
    const origFetch = global.fetch;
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
      if (u.includes("products.json")) return jsonRes({ products: [], bundles: [], shop: {} });
      if (u.includes("events.json"))
        return jsonRes({ upcoming: [WORKSHOP], workshops: [WORKSHOP] });
      if (u.includes("content.json")) return jsonRes({ site: {} });
      if (u.includes("api.stripe.com/v1/checkout/sessions")) {
        stripeBodies.push(String(opts?.body || ""));
        return jsonRes({
          id: "cs_test_att_1",
          url: "https://checkout.stripe.com/c/pay/cs_test_att_1"
        });
      }
      return jsonRes({}, 404);
    };

    try {
      const badReq = new Request("https://checkout.example/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: SITE },
        body: JSON.stringify({
          items: [
            {
              id: `ticket-${WORKSHOP_ID}`,
              qty: 2,
              attendees: [
                { seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "" },
                { seatIndex: 1, useBuyer: false, name: "Jordan", email: "not-valid", allergies: "" }
              ]
            }
          ]
        })
      });
      const badRes = await worker.fetch(badReq, env, { waitUntil: () => {} });
      assert.strictEqual(badRes.status, 400);

      const okReq = new Request("https://checkout.example/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: SITE },
        body: JSON.stringify({
          items: [
            {
              id: `ticket-${WORKSHOP_ID}`,
              qty: 2,
              attendees: [
                { seatIndex: 0, useBuyer: true, name: "", email: "", allergies: "Mint" },
                {
                  seatIndex: 1,
                  useBuyer: false,
                  name: "Jordan Avery",
                  email: "jordan@example.com",
                  allergies: "Sensitive to eucalyptus"
                }
              ]
            }
          ]
        })
      });
      const okRes = await worker.fetch(okReq, env, { waitUntil: () => {} });
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(stripeBodies.length, 1);
      assert.ok(
        !stripeBodies[0].includes("Jordan"),
        "attendee PII must not be placed in Stripe metadata"
      );
      assert.ok(
        !stripeBodies[0].includes("eucalyptus"),
        "allergy notes must not be placed in Stripe metadata"
      );

      const rows = await attState.getAttendeesForSession(env.STATE_DB, "cs_test_att_1", {
        includePending: true
      });
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(rows[0].status, "pending");
      assert.strictEqual(rows[0].use_buyer, 1);
      assert.strictEqual(rows[0].allergy_notes, "Mint");
      assert.strictEqual(rows[1].attendee_name, "Jordan Avery");
      assert.strictEqual(rows[1].attendee_email, "jordan@example.com");
      assert.strictEqual(rows[1].allergy_notes, "Sensitive to eucalyptus");
      assert.strictEqual(rows[1].workshop_date, "2027-06-15");
    } finally {
      global.fetch = origFetch;
    }
  });

  await test("checkout.session.completed commits attendees and includes escaped roster + allergies in owner & buyer emails", async () => {
    const env = await makeEnv();
    await attState.savePendingAttendees(env.STATE_DB, "cs_test_wh_1", [
      {
        workshopId: WORKSHOP_ID,
        seatIndex: 0,
        useBuyer: true,
        attendeeName: "",
        attendeeEmail: "",
        allergyNotes: "Mint & <sage>",
        workshopDate: WORKSHOP.date
      },
      {
        workshopId: WORKSHOP_ID,
        seatIndex: 1,
        useBuyer: false,
        attendeeName: "Jordan <script>alert(1)</script>",
        attendeeEmail: "jordan@example.com",
        allergyNotes: "Sensitive to eucalyptus",
        workshopDate: WORKSHOP.date
      }
    ]);

    const sentEmails = [];
    const origFetch = global.fetch;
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
      if (u.includes("products.json")) return jsonRes({ products: [], bundles: [], shop: {} });
      if (u.includes("events.json")) return jsonRes({ upcoming: [], workshops: [WORKSHOP] });
      if (u.includes("content.json")) return jsonRes({ site: {} });
      if (u.includes("api.stripe.com/v1/checkout/sessions/cs_test_wh_1/line_items")) {
        return jsonRes({
          data: [
            {
              description: `Ticket: ${WORKSHOP.name}`,
              quantity: 2,
              amount_total: 12000,
              price: {
                unit_amount: 6000,
                product: { metadata: { yl_product_id: `ticket-${WORKSHOP_ID}`, kind: "ticket" } }
              }
            }
          ]
        });
      }
      if (u.includes("api.resend.com")) {
        sentEmails.push(JSON.parse(opts.body));
        return jsonRes({ id: "re_msg_" + sentEmails.length });
      }
      return jsonRes({}, 200);
    };

    try {
      const event = {
        id: "evt_att_complete_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_wh_1",
            payment_status: "paid",
            payment_intent: "pi_test_wh_1",
            amount_total: 12000,
            currency: "usd",
            customer_details: { name: "Taylor Buyer", email: "buyer@example.com" },
            metadata: { site: "yallternativeliving.com", delivery: "workshop" }
          }
        }
      };
      const raw = JSON.stringify(event);
      const req = new Request("https://checkout.example/api/stripe-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Stripe-Signature": signStripe(raw) },
        body: raw
      });
      const pending = [];
      const res = await worker.fetch(req, env, { waitUntil: (p) => pending.push(p) });
      await Promise.all(pending);
      assert.strictEqual(res.status, 200);

      const rows = await attState.getAttendeesForSession(env.STATE_DB, "cs_test_wh_1");
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(rows[0].status, "confirmed");
      assert.strictEqual(rows[0].attendee_name, "Taylor Buyer");
      assert.strictEqual(rows[0].attendee_email, "buyer@example.com");
      assert.strictEqual(rows[1].status, "confirmed");

      const ownerEmail = sentEmails.find((m) => m.to === "orders@yallternativeliving.com");
      const buyerEmail = sentEmails.find((m) => m.to === "buyer@example.com");
      assert.ok(ownerEmail, "owner notification email sent");
      assert.ok(buyerEmail, "buyer confirmation email sent");

      for (const msg of [ownerEmail, buyerEmail]) {
        assert.ok(
          msg.html.includes("Workshop attendee roster") ||
            msg.html.includes("Registered attendees"),
          "email includes attendee roster heading"
        );
        assert.ok(msg.html.includes("Taylor Buyer"), "email includes buyer seat name");
        assert.ok(msg.html.includes("Mint &amp; &lt;sage&gt;"), "email escapes allergy HTML");
        assert.ok(!msg.html.includes("<script>"), "email escapes XSS in attendee name");
        assert.ok(
          msg.html.includes("Sensitive to eucalyptus"),
          "email includes guest allergy note"
        );
        assert.ok(msg.html.includes("jordan@example.com"), "email includes guest email");
      }
    } finally {
      global.fetch = origFetch;
    }
  });

  await test("releaseAttendeesForSession deletes pending rows and cancelAttendeesForSession scrubs PII", async () => {
    const env = await makeEnv();
    await attState.savePendingAttendees(env.STATE_DB, "cs_exp_1", [
      {
        workshopId: WORKSHOP_ID,
        seatIndex: 0,
        useBuyer: false,
        attendeeName: "Temp Guest",
        attendeeEmail: "t@e.com",
        allergyNotes: "Nuts",
        workshopDate: WORKSHOP.date
      }
    ]);
    await attState.releaseAttendeesForSession(env.STATE_DB, "cs_exp_1");
    assert.strictEqual(
      (await attState.getAttendeesForSession(env.STATE_DB, "cs_exp_1", { includePending: true }))
        .length,
      0
    );

    await attState.savePendingAttendees(env.STATE_DB, "cs_ref_1", [
      {
        workshopId: WORKSHOP_ID,
        seatIndex: 0,
        useBuyer: false,
        attendeeName: "Refunded Guest",
        attendeeEmail: "ref@example.com",
        allergyNotes: "Mint",
        workshopDate: WORKSHOP.date
      }
    ]);
    await attState.commitAttendeesForSession(env.STATE_DB, "cs_ref_1", {
      name: "Buyer",
      email: "buyer@example.com"
    });
    const cancelled = await attState.cancelAttendeesForSession(env.STATE_DB, "cs_ref_1");
    assert.strictEqual(cancelled.cancelled, 1);

    // Confirmed query returns 0 rows; raw DB row has status='cancelled' and scrubbed PII
    assert.strictEqual((await attState.getAttendeesForSession(env.STATE_DB, "cs_ref_1")).length, 0);
    const rawRow = await env.STATE_DB.prepare(
      "SELECT status, attendee_name, attendee_email, allergy_notes FROM workshop_attendees WHERE session_id = ?"
    )
      .bind("cs_ref_1")
      .first();
    assert.strictEqual(rawRow.status, "cancelled");
    assert.strictEqual(rawRow.attendee_name, "");
    assert.strictEqual(rawRow.attendee_email, "");
    assert.strictEqual(rawRow.allergy_notes, "");
  });

  await test("sweeps delete expired pending rows and purge PII 30 days after workshop_date", async () => {
    const env = await makeEnv();
    const now = Date.UTC(2027, 6, 20, 12, 0, 0); // 2027-07-20 (> 30 days after 2027-06-15)
    const staleAt = now - 3 * 60 * 60 * 1000;
    await attState.savePendingAttendees(
      env.STATE_DB,
      "cs_stale_pending",
      [
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 0,
          useBuyer: true,
          attendeeName: "",
          attendeeEmail: "",
          allergyNotes: "Mint",
          workshopDate: "2027-08-01"
        }
      ],
      staleAt
    );
    await attState.savePendingAttendees(
      env.STATE_DB,
      "cs_past_confirmed",
      [
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 0,
          useBuyer: false,
          attendeeName: "Past Guest",
          attendeeEmail: "past@example.com",
          allergyNotes: "Lavender",
          workshopDate: "2027-06-15"
        }
      ],
      now
    );
    await attState.commitAttendeesForSession(env.STATE_DB, "cs_past_confirmed", {}, now);
    await attState.savePendingAttendees(
      env.STATE_DB,
      "cs_recent_confirmed",
      [
        {
          workshopId: "upcoming-ws",
          seatIndex: 0,
          useBuyer: false,
          attendeeName: "Recent Guest",
          attendeeEmail: "recent@example.com",
          allergyNotes: "Sage",
          workshopDate: "2027-07-10"
        }
      ],
      now
    );
    await attState.commitAttendeesForSession(env.STATE_DB, "cs_recent_confirmed", {}, now);

    const swept = await attState.sweepExpiredPendingAttendees(
      env.STATE_DB,
      2 * 60 * 60 * 1000,
      now
    );
    assert.strictEqual(swept.swept, 1);
    assert.strictEqual(
      (
        await attState.getAttendeesForSession(env.STATE_DB, "cs_stale_pending", {
          includePending: true
        })
      ).length,
      0
    );

    const purged = await attState.purgePastWorkshopAttendeePii(env.STATE_DB, "2027-07-20", 30, now);
    assert.strictEqual(purged.purged, 1);
    assert.strictEqual(
      (await attState.getAttendeesForSession(env.STATE_DB, "cs_past_confirmed")).length,
      0
    );
    assert.strictEqual(
      (await attState.getAttendeesForSession(env.STATE_DB, "cs_recent_confirmed")).length,
      1
    );
  });

  await test("runWorkshopReminders sends 24-hour reminders to buyer AND unique non-bounced guests with per-recipient idempotency", async () => {
    const env = await makeEnv();
    // 2027-06-14 10:00 AM America/New_York (EDT = UTC-4 -> 14:00 UTC)
    const JUN_14_10AM_NY = Date.UTC(2027, 5, 14, 14, 0, 0);
    const sessionId = "cs_rem_multi_1";
    await recordOrderRow(env.STATE_DB, {
      sessionId,
      email: "buyer@example.com",
      paymentIntent: "pi_rem_multi_1",
      created: JUN_14_10AM_NY - 3 * 86400000,
      amountTotal: 24000,
      currency: "usd",
      status: "processing",
      delivery: "workshop",
      items: [
        {
          name: `Ticket: ${WORKSHOP.name}`,
          quantity: 4,
          unitCents: 6000,
          productId: `ticket-${WORKSHOP_ID}`,
          kind: "ticket"
        }
      ]
    });
    await recordOrder(
      env.STATE_DB,
      {
        orderId: sessionId,
        email: "buyer@example.com",
        productIds: [`ticket-${WORKSHOP_ID}`],
        categories: ["workshops"]
      },
      JUN_14_10AM_NY - 3 * 86400000
    );

    await attState.savePendingAttendees(
      env.STATE_DB,
      sessionId,
      [
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 0,
          useBuyer: true,
          attendeeName: "",
          attendeeEmail: "",
          allergyNotes: "",
          workshopDate: WORKSHOP.date
        },
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 1,
          useBuyer: false,
          attendeeName: "Jordan Avery",
          attendeeEmail: "jordan@example.com",
          allergyNotes: "Eucalyptus",
          workshopDate: WORKSHOP.date
        },
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 2,
          useBuyer: false,
          attendeeName: "Jordan Dup",
          attendeeEmail: "JORDAN@example.com",
          allergyNotes: "",
          workshopDate: WORKSHOP.date
        },
        {
          workshopId: WORKSHOP_ID,
          seatIndex: 3,
          useBuyer: false,
          attendeeName: "Bounced Guest",
          attendeeEmail: "bounced@example.com",
          allergyNotes: "",
          workshopDate: WORKSHOP.date
        }
      ],
      JUN_14_10AM_NY - 3 * 86400000
    );
    await attState.commitAttendeesForSession(
      env.STATE_DB,
      sessionId,
      { name: "Buyer", email: "buyer@example.com" },
      JUN_14_10AM_NY - 3 * 86400000
    );
    await suppressEmail(env.STATE_DB, "bounced@example.com", "bounce", JUN_14_10AM_NY - 86400000);

    const sent = [];
    const origFetch = global.fetch;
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
      if (u.includes("events.json")) return jsonRes({ upcoming: [], workshops: [WORKSHOP] });
      if (u.includes("content.json")) {
        return jsonRes({
          site: { enableWorkshopReminders: true, automations: { marketReminderHour: 9 } }
        });
      }
      if (u.includes("api.resend.com")) {
        sent.push({
          body: JSON.parse(opts.body),
          idempotencyKey: opts.headers?.["Idempotency-Key"] || ""
        });
        return jsonRes({ id: "re_rem_" + sent.length });
      }
      return jsonRes({}, 404);
    };

    try {
      const res1 = await runWorkshopReminders(env, null, JUN_14_10AM_NY);
      assert.strictEqual(res1.sent, 2, "sent to buyer and unique valid non-bounced guest");
      const recipients = sent.map((s) => s.body.to).sort();
      assert.deepStrictEqual(recipients, ["buyer@example.com", "jordan@example.com"]);
      assert.notStrictEqual(
        sent[0].idempotencyKey,
        sent[1].idempotencyKey,
        "distinct idempotency keys"
      );

      const res2 = await runWorkshopReminders(env, null, JUN_14_10AM_NY);
      assert.strictEqual(res2.sent || 0, 0, "rerun sends zero duplicate reminders");
      assert.strictEqual(sent.length, 2);
    } finally {
      global.fetch = origFetch;
    }
  });

  console.log(`\nworker-workshop-attendees.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * @fileoverview GET /api/gift-note -- the owner's printable gift note -- and
 * the two owner emails the Stripe webhook sends: the gift-note link and the
 * per-order fulfilment copy.
 * Run: node scripts/worker-gift-note.test.js
 *
 * Node-only, no network: Stripe is a stub passed through env.fetchImpl and
 * Resend through the webhook's sendEmail seam.
 */

const assert = require("assert");
const { collectingCtx } = require("./lib/worker-test-env.js");

let passed = 0;
let failed = 0;
const failures = [];
async function it(desc, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${desc}`);
  } catch (e) {
    failed++;
    failures.push(desc);
    console.log(`  ✗ ${desc}\n    ${e && e.message}`);
  }
}

const SECRET = "test-magic-link-secret-that-is-long-enough";
const SESSION_ID = "cs_test_a1B2c3D4e5F6g7H8";
const ORIGIN = "https://yallternativeliving.com";

function session(metadata, extra) {
  return Object.assign(
    {
      id: SESSION_ID,
      payment_status: "paid",
      status: "complete",
      customer_details: { name: "Savanna Buyer", email: "buyer@example.com" },
      metadata: metadata || {}
    },
    extra || {}
  );
}

function stripeStub(body, status) {
  return async () => ({
    ok: (status || 200) < 400,
    status: status || 200,
    json: async () => body
  });
}

(async () => {
  const mod = await import("../workers/routes/gift-note.js");
  const { giftNoteLink, giftNotesOf, handleGiftNote, renderGiftNoteHtml } = mod;

  console.log("\n--- giftNotesOf ---");
  await it("returns nothing for a non-gift order, and returns a price-free slip entry for blank-note gift orders", () => {
    assert.deepStrictEqual(giftNotesOf(session({})), []);
    assert.deepStrictEqual(giftNotesOf(null), []);
    assert.deepStrictEqual(giftNotesOf(session({ is_gift_order: "true", gift_message: "  " })), [
      { kind: "order", message: "", recipient: "", sender: "" }
    ]);
    assert.deepStrictEqual(giftNotesOf(session({ is_gift_order: "true" })), [
      { kind: "order", message: "", recipient: "", sender: "" }
    ]);
  });
  await it("collects the order-level note and every gift-card note", () => {
    const notes = giftNotesOf(
      session({
        is_gift_order: "true",
        gift_message: "Happy birthday, Jo!",
        gift_card_0_message: "Treat yourself",
        gift_card_0_recipient: "riley.h@example.com",
        gift_card_0_sender: "Sam",
        gift_card_1_message: "",
        gift_card_2_message: "Second card",
        gift_card_2_recipient: "",
        gift_card_2_sender: ""
      })
    );
    assert.strictEqual(notes.length, 3);
    assert.deepStrictEqual(notes[0], {
      kind: "order",
      message: "Happy birthday, Jo!",
      recipient: "",
      sender: ""
    });
    assert.deepStrictEqual(notes[1], {
      kind: "gift-card",
      message: "Treat yourself",
      recipient: "riley.h",
      sender: "Sam"
    });
    assert.strictEqual(notes[2].recipient, "");
  });

  console.log("\n--- giftNoteLink / token ---");
  let link;
  await it("mints a link bound to the session with an expiry and signature", async () => {
    link = await giftNoteLink(SECRET, SESSION_ID, ORIGIN + "/", { now: 1_800_000_000_000 });
    const u = new URL(link);
    assert.strictEqual(u.origin + u.pathname, ORIGIN + "/api/gift-note");
    assert.strictEqual(u.searchParams.get("session_id"), SESSION_ID);
    assert.ok(/^\d+\.[A-Za-z0-9_-]{20,}$/.test(u.searchParams.get("t")), "token shape");
    assert.strictEqual(Number(u.searchParams.get("t").split(".")[0]), 1_800_000_000 + 180 * 86400);
  });
  await it("refuses to mint without a secret or for a non-session id", async () => {
    await assert.rejects(() => giftNoteLink("", SESSION_ID, ORIGIN), /MAGIC_LINK_SECRET/);
    await assert.rejects(() => giftNoteLink(SECRET, "order-123", ORIGIN), /Checkout Session/);
  });
  await it("enforces the same 16-character floor as every other HMAC secret on the Worker", async () => {
    /* state/magic-link.js and state/retention.js refuse to sign with fewer
       than 16 characters; this route signs with the same MAGIC_LINK_SECRET
       and used to accept anything non-empty (audit 2026-09-08 §4). */
    const fifteen = "abcdefghijklmno";
    assert.strictEqual(fifteen.length, 15);
    await assert.rejects(
      () => giftNoteLink(fifteen, SESSION_ID, ORIGIN),
      /MAGIC_LINK_SECRET must be a string of at least 16 characters/
    );
    await assert.rejects(
      () => giftNoteLink(1234567890123456, SESSION_ID, ORIGIN),
      /at least 16 characters/
    );
    const sixteen = "abcdefghijklmnop";
    assert.strictEqual(sixteen.length, 16);
    const minted = await giftNoteLink(sixteen, SESSION_ID, ORIGIN);
    assert.ok(minted.includes("/api/gift-note?session_id="), "exactly 16 characters is enough");
  });

  console.log("\n--- handleGiftNote ---");
  const goodLink = await giftNoteLink(SECRET, SESSION_ID, ORIGIN);
  const env = (over) =>
    Object.assign(
      {
        MAGIC_LINK_SECRET: SECRET,
        STRIPE_SECRET_KEY: "sk_test_x",
        fetchImpl: stripeStub(
          session({
            is_gift_order: "true",
            gift_message: 'Love you <script>alert("x")</script> & more',
            gift_card_0_message: "For the porch nights",
            gift_card_0_recipient: "jo@example.com",
            gift_card_0_sender: "Riley"
          })
        )
      },
      over || {}
    );

  await it("answers 405 to anything but GET", async () => {
    const res = await handleGiftNote(new Request(goodLink, { method: "POST" }), env());
    assert.strictEqual(res.status, 405);
  });
  await it("answers 503 with a plain explanation when the secret is missing", async () => {
    const res = await handleGiftNote(new Request(goodLink), env({ MAGIC_LINK_SECRET: "" }));
    assert.strictEqual(res.status, 503);
    assert.ok(/not set up yet/i.test(await res.text()));
  });
  await it("answers the same 503, not a 500, when the secret is too short to sign with", async () => {
    const res = await handleGiftNote(
      new Request(goodLink),
      env({ MAGIC_LINK_SECRET: "short-secret-15" })
    );
    assert.strictEqual(res.status, 503);
    const text = await res.text();
    assert.ok(/not set up yet/i.test(text));
    assert.ok(/16 characters/.test(text), "the page says what the floor is");
  });
  await it("rejects a missing, malformed, wrong-session or expired token with 403", async () => {
    for (const url of [
      `${ORIGIN}/api/gift-note?session_id=${SESSION_ID}`,
      `${ORIGIN}/api/gift-note?session_id=${SESSION_ID}&t=abc`,
      goodLink.replace(SESSION_ID, "cs_test_someoneelse00"),
      goodLink.replace(/&t=\d+/, "&t=1000")
    ]) {
      const res = await handleGiftNote(new Request(url), env());
      assert.strictEqual(res.status, 403, url);
    }
    const tampered = goodLink.slice(0, -4) + (goodLink.endsWith("AAAA") ? "BBBB" : "AAAA");
    assert.strictEqual((await handleGiftNote(new Request(tampered), env())).status, 403);
  });
  await it("does not call Stripe unless the token checks out", async () => {
    let called = 0;
    const res = await handleGiftNote(
      new Request(`${ORIGIN}/api/gift-note?session_id=${SESSION_ID}&t=1.bad`),
      env({
        fetchImpl: async () => {
          called++;
          return { ok: true, status: 200, json: async () => session({}) };
        }
      })
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(called, 0);
  });
  await it("renders one card per note, HTML-escaped, with no prices or codes", async () => {
    const res = await handleGiftNote(new Request(goodLink), env());
    assert.strictEqual(res.status, 200);
    assert.ok(/text\/html/.test(res.headers.get("Content-Type")));
    assert.strictEqual(res.headers.get("Cache-Control"), "no-store");
    assert.ok(/noindex/.test(res.headers.get("X-Robots-Tag")));
    assert.ok(/default-src 'none'/.test(res.headers.get("Content-Security-Policy")));
    const html = await res.text();
    assert.strictEqual((html.match(/class="card"/g) || []).length, 2);
    assert.ok(html.indexOf("<script>alert") === -1, "script tag escaped");
    assert.strictEqual((html.match(/<script/g) || []).length, 1, "only one script block appears");
    assert.ok(html.indexOf("&lt;script&gt;") !== -1);
    assert.ok(html.indexOf("For jo") !== -1, "gift-card recipient greeted by the local part");
    assert.ok(html.indexOf("&mdash; Riley") !== -1, "gift-card sender");
    assert.ok(
      html.indexOf("&mdash; Savanna") !== -1,
      "order note signed with the buyer's first name"
    );
    assert.ok(html.indexOf("window.print()") !== -1, "print button");
    assert.ok(html.indexOf('onclick="') === -1, "no CSP-blocked inline onclick attribute");
    const csp = res.headers.get("Content-Security-Policy") || "";
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(scriptMatch, "external-style script block wired to print button");
    const crypto = require("crypto");
    const expectedHash =
      "sha256-" + crypto.createHash("sha256").update(scriptMatch[1], "utf8").digest("base64");
    assert.ok(
      csp.includes(`'${expectedHash}'`),
      `CSP script-src hash must match inline script (${expectedHash})`
    );
    assert.ok(html.indexOf("$") === -1, "no prices");
    assert.ok(!/YALL-/.test(html), "no gift codes");
  });
  await it("says so when the order carries no gift text", async () => {
    const res = await handleGiftNote(
      new Request(goodLink),
      env({ fetchImpl: stripeStub(session({})) })
    );
    assert.strictEqual(res.status, 200);
    assert.ok(/Nothing to print/.test(await res.text()));
  });
  await it("maps Stripe's 404 to a plain not-found page and throws on a 5xx", async () => {
    const res = await handleGiftNote(
      new Request(goodLink),
      env({ fetchImpl: stripeStub({}, 404) })
    );
    assert.strictEqual(res.status, 404);
    await assert.rejects(
      () => handleGiftNote(new Request(goodLink), env({ fetchImpl: stripeStub({}, 500) })),
      /Stripe returned 500/
    );
  });
  await it("refuses a session whose id does not match the link", async () => {
    const res = await handleGiftNote(
      new Request(goodLink),
      env({ fetchImpl: stripeStub(session({}, { id: "cs_test_other0000000" })) })
    );
    assert.strictEqual(res.status, 404);
  });
  await it("renderGiftNoteHtml greets an unnamed recipient generically", () => {
    const html = renderGiftNoteHtml(session({}), [
      { kind: "order", message: "Hi", recipient: "", sender: "" }
    ]);
    assert.ok(html.indexOf("A little something for you") !== -1);
  });

  console.log("\n--- webhook: owner email ---");
  const webhook = await import("../workers/routes/stripe-webhook.js");
  await it("emails the owner a print link for a gift order, once per session", async () => {
    /* sendEmail() talks to Resend through the global fetch. */
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, init) => {
      sent.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => ({ id: "email_1" }) };
    };
    const wenv = {
      MAGIC_LINK_SECRET: SECRET,
      SITE_ORIGIN: ORIGIN,
      ORDER_NOTIFY_EMAIL: "savanna@example.com",
      RESEND_API_KEY: "re_test"
    };
    let out;
    try {
      out = await webhook.emailGiftNoteLink(
        session({ is_gift_order: "true", gift_message: "Surprise!" }),
        wenv
      );
    } finally {
      global.fetch = realFetch;
    }
    assert.strictEqual(out && out.emailed, "savanna@example.com");
    const resend = sent.filter((s) => /resend\.com/.test(s.url));
    assert.strictEqual(resend.length, 1, "one Resend call");
    const body = JSON.parse(resend[0].init.body);
    assert.strictEqual(body.to, "savanna@example.com");
    assert.ok(/Gift note to print/.test(body.subject));
    assert.ok(body.text.indexOf(`${ORIGIN}/api/gift-note?session_id=${SESSION_ID}&t=`) !== -1);
    assert.strictEqual(resend[0].init.headers["Idempotency-Key"], `gift-note-email-${SESSION_ID}`);
  });
  await it("sends nothing for an order without gift text, and skips without a secret", async () => {
    let calls = 0;
    const realFetch2 = global.fetch;
    global.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
      const wenv = { MAGIC_LINK_SECRET: SECRET, RESEND_API_KEY: "re_test" };
      assert.strictEqual(await webhook.emailGiftNoteLink(session({}), wenv), null);
      const skipped = await webhook.emailGiftNoteLink(
        session({ is_gift_order: "true", gift_message: "x" }),
        Object.assign({}, wenv, { MAGIC_LINK_SECRET: "" })
      );
      assert.deepStrictEqual(skipped, { skipped: "no-secret" });
    } finally {
      global.fetch = realFetch2;
    }
    assert.strictEqual(calls, 0);
  });

  console.log("\n--- webhook: owner order email ---");
  /* One paid order, as the event hands it over: NO line_items. The Stripe
     stub below serves them on the list read the step makes. */
  const TANK_LINE = {
    id: "li_tank",
    description: "Y'allternative Living Tank Top (M)",
    quantity: 1,
    amount_subtotal: 3000,
    amount_total: 3000,
    price: { unit_amount: 3000 }
  };
  const SCRUB_X3 = {
    id: "li_scrub",
    description: "Hand Scrub",
    quantity: 3,
    amount_subtotal: 4200,
    amount_total: 4200,
    price: { unit_amount: 1400 }
  };
  const SHIP_TO = {
    name: "Savanna Buyer",
    address: {
      line1: "12 Peach Street",
      line2: "Apt 4",
      city: "Greenville",
      state: "SC",
      postal_code: "29601",
      country: "US"
    }
  };
  const order = (metadata, extra) =>
    session(metadata, {
      amount_subtotal: 3000,
      amount_total: 3000,
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
      payment_intent: "pi_test_owner123",
      created: 1_788_459_300, // Sep 3, 2026, 2:15 PM in New York
      collected_information: { shipping_details: SHIP_TO },
      ...(extra || {})
    });
  const completed = (s) => ({
    id: `evt_${s.id}`,
    type: "checkout.session.completed",
    data: { object: s }
  });
  /* STATE_DB is left off on purpose: retention, loyalty and revenue then
     no-op, so what is asserted is this step and the gift-note email only. */
  const ownerEnv = (extra) => ({
    MAGIC_LINK_SECRET: SECRET,
    SITE_ORIGIN: ORIGIN,
    ORDER_NOTIFY_EMAIL: "savanna@example.com",
    RESEND_API_KEY: "re_test",
    STRIPE_SECRET_KEY: "sk_test_owner",
    ...(extra || {})
  });
  /**
   * Swap global.fetch for a recorder. Stripe's line-item list answers with
   * `options.lines` (every page flagged `has_more` when `options.hasMore`; a
   * 500 when `options.stripeFails`; never, until aborted, when
   * `options.stripeHangs`). content.json answers `{site: options.site}` when
   * given and is otherwise unreachable, as is products.json, so the size
   * question stays quiet. Resend records every send and, for keys matching
   * `options.refuse`, answers as `options.refuseWith` (a response, a thrown
   * error, or `"hang"`).
   */
  async function withOwnerMocks(options, fn) {
    const original = global.fetch;
    const calls = { stripe: [], resend: [] };
    global.fetch = async (url, init) => {
      const u = String(url);
      if (/api\.stripe\.com\/v1\/checkout\/sessions\//.test(u)) {
        calls.stripe.push({ url: new URL(u), init });
        if (options.stripeThrows) {
          throw options.stripeThrows;
        }
        if (options.stripeHangs) {
          return new Promise((_, reject) => {
            const signal = init && init.signal;
            if (signal) {
              signal.addEventListener("abort", () =>
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
              );
            }
          });
        }
        if (options.stripeFails) return { ok: false, status: 500, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: options.lines || [TANK_LINE],
            has_more: options.hasMore === true
          })
        };
      }
      if (/content\.json/.test(u) && options.site) {
        return { ok: true, status: 200, json: async () => ({ site: options.site }) };
      }
      if (/api\.resend\.com/.test(u)) {
        const headers = (init && init.headers) || {};
        const call = { body: JSON.parse((init && init.body) || "{}"), headers };
        calls.resend.push(call);
        if (options.refuse && options.refuse.test(headers["Idempotency-Key"] || "")) {
          if (options.refuseWith === "hang") return new Promise(() => {});
          if (options.refuseWith instanceof Error) throw options.refuseWith;
          return options.refuseWith || { ok: false, status: 500, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({ id: "email_o" }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    try {
      return await fn(calls);
    } finally {
      global.fetch = original;
    }
  }
  const ownerMails = (calls) =>
    calls.resend.filter((c) => /^owner-order-email-/.test(c.headers["Idempotency-Key"] || ""));
  /** Drive the webhook and settle what it queued; returns [outcome, notice, calls]. */
  const run = (s, options, env) =>
    withOwnerMocks(options || {}, async (calls) => {
      const ctx = collectingCtx();
      const out = await webhook.processStripeEvent(completed(s), env || ownerEnv(), ctx);
      const [notice] = await ctx.settle();
      return [out, notice, calls];
    });

  await it("emails the owner one fulfilment copy of a paid order: lines, total, full address", async () => {
    const [out, notice, calls] = await run(order({ retention_product_ids: "tank-top" }));
    assert.strictEqual(calls.stripe.length, 1, "one Stripe read for the line items");
    assert.ok(
      calls.stripe[0].url.pathname.endsWith(`/checkout/sessions/${SESSION_ID}/line_items`),
      "from the list endpoint, not the ten-line expand"
    );
    assert.strictEqual(calls.stripe[0].url.searchParams.get("limit"), "100");
    const ownerSent = ownerMails(calls);
    assert.strictEqual(ownerSent.length, 1, "exactly one owner fulfillment email");
    const buyerSent = calls.resend.filter((r) =>
      String((r.headers && r.headers["Idempotency-Key"]) || "").startsWith("buyer-order-confirm-")
    );
    assert.strictEqual(buyerSent.length, 1, "and one branded buyer confirmation email");
    const { body } = ownerSent[0];
    assert.strictEqual(body.to, "savanna@example.com");
    assert.strictEqual(body.reply_to, "orders@yallternativeliving.com");
    assert.strictEqual(body.subject, "New order $30 -- 1× Y'allternative Living Tank Top (M)");
    assert.ok(
      body.text.includes("1× Y'allternative Living Tank Top (M) -- $30 each, $30"),
      "the line carries qty, variant, unit price and line total"
    );
    assert.ok(/Total:\s+\$30\n/.test(body.text), "the order total");
    assert.ok(/Shipping:\s+Free\n/.test(body.text), "free shipping is said, not hidden");
    assert.ok(
      body.text.includes("Buyer: Savanna Buyer <buyer@example.com>"),
      "buyer name and email"
    );
    for (const part of [
      "Savanna Buyer",
      "12 Peach Street",
      "Apt 4",
      "Greenville, SC 29601",
      "US"
    ]) {
      assert.ok(body.text.includes(part), `ship-to line: ${part}`);
    }
    assert.ok(
      body.text.includes("https://dashboard.stripe.com/payments/pi_test_owner123"),
      "the Dashboard link to the payment"
    );
    assert.ok(body.text.includes(`Session: ${SESSION_ID}`));
    assert.ok(body.text.includes("Sep 3, 2026, 2:15 PM ET"), "the order date, in the shop's zone");
    assert.ok(
      !/Gift note/.test(body.text) && !/Gift note/.test(body.html),
      "no gift block on a plain order"
    );
    assert.ok(body.html.includes("Y&#39;allternative Living Tank Top (M)"), "html is escaped");
    assert.ok(body.html.includes("12 Peach Street"), "html carries the address too");
    assert.deepStrictEqual(out.ownerNotice, { queued: true, emailed: "savanna@example.com" });
    assert.deepStrictEqual(notice, { emailed: "savanna@example.com", ok: true, lines: 1 });
  });

  await it("keys the owner email owner-order-email-<session id> at Resend", async () => {
    const [, notice, calls] = await run(order({}));
    const mail = ownerMails(calls)[0];
    assert.ok(mail, "the owner email went out");
    assert.strictEqual(mail.headers["Idempotency-Key"], `owner-order-email-${SESSION_ID}`);
    assert.strictEqual(mail.body.headers["X-Entity-Ref-ID"], `owner-order-email-${SESSION_ID}`);
    assert.strictEqual(notice.ok, true);
  });

  await it("runs behind ctx.waitUntil: a Resend that never answers does not hold the outcome", async () => {
    await withOwnerMocks({ refuse: /^owner-order-email-/, refuseWith: "hang" }, async (calls) => {
      const ctx = collectingCtx();
      /* Raced against a deadline so an implementation that awaits the send
         inline fails this test instead of hanging the suite. */
      let guardTimer;
      let out;
      try {
        out = await Promise.race([
          webhook.processStripeEvent(completed(order({})), ownerEnv(), ctx),
          new Promise((resolve) => {
            guardTimer = setTimeout(() => resolve("hung"), 500);
          })
        ]);
      } finally {
        clearTimeout(guardTimer);
      }
      assert.notStrictEqual(out, "hung", "the webhook waited on the owner email");
      assert.strictEqual(out.type, "checkout.session.completed", "the outcome came back");
      assert.deepStrictEqual(out.ownerNotice, { queued: true, emailed: "savanna@example.com" });
      /* The outcome came back BEFORE the deferred work reached Resend; give
         the queued chain a tick and the send shows up, still unanswered.
         ctx.settle() is deliberately NOT awaited: it never resolves. */
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.strictEqual(ownerMails(calls).length, 1, "the send was started, off the response");
    });
  });

  await it("a Stripe that never answers the line-item read is abandoned, and the email still goes", async () => {
    /* Verify the real default constant stays 5000ms and AbortSignal.timeout
       is called with 5000ms, while accelerating only that call to 80ms inside
       try/finally so the real AbortSignal.timeout() abort path runs quickly. */
    assert.strictEqual(webhook.OWNER_EMAIL_STRIPE_TIMEOUT_MS, 5000);
    const warnings = [];
    const origWarn = console.warn;
    const origTimeout = AbortSignal.timeout;
    const seenTimeoutMs = [];
    console.warn = (...args) => warnings.push(args.join(" "));
    AbortSignal.timeout = (ms) => {
      seenTimeoutMs.push(ms);
      return origTimeout.call(AbortSignal, 80);
    };
    let guardTimer;
    let result;
    try {
      result = await Promise.race([
        run(order({}), { stripeHangs: true }),
        new Promise((resolve) => {
          guardTimer = setTimeout(() => resolve("hung"), 2000);
        })
      ]);
    } finally {
      clearTimeout(guardTimer);
      AbortSignal.timeout = origTimeout;
      console.warn = origWarn;
    }
    assert.ok(
      seenTimeoutMs.includes(5000),
      `expected AbortSignal.timeout(5000), saw ${JSON.stringify(seenTimeoutMs)}`
    );
    assert.notStrictEqual(result, "hung", "the read was never abandoned");
    const [, notice, calls] = result;
    assert.strictEqual(calls.stripe.length, 1);
    assert.ok(
      warnings.some((w) => w.includes("(timed out)")),
      "logs (timed out) on AbortError"
    );
    const { body } = ownerMails(calls)[0];
    assert.strictEqual(body.subject, `New order $30 -- order ${SESSION_ID}`);
    assert.ok(body.text.includes("Line items could not be read from Stripe"));
    assert.deepStrictEqual(notice, { emailed: "savanna@example.com", ok: true, lines: null });

    /* AbortSignal.timeout() rejects with DOMException("...", "TimeoutError"). */
    const timeoutWarnings = [];
    console.warn = (...args) => timeoutWarnings.push(args.join(" "));
    let timeoutNotice;
    try {
      [, timeoutNotice] = await run(order({}), {
        stripeThrows: Object.assign(new Error("The operation timed out"), { name: "TimeoutError" })
      });
    } finally {
      console.warn = origWarn;
    }
    assert.ok(
      timeoutWarnings.some((w) => w.includes("(timed out)")),
      "logs (timed out) on TimeoutError"
    );
    assert.deepStrictEqual(timeoutNotice, {
      emailed: "savanna@example.com",
      ok: true,
      lines: null
    });
  });

  await it("a Resend failure on the owner copy never rejects the webhook", async () => {
    const gift = () => order({ is_gift_order: "true", gift_message: "Surprise!" });
    /* A refusal (non-2xx)... */
    {
      const [out, notice, calls] = await run(gift(), { refuse: /^owner-order-email-/ });
      assert.strictEqual(out.type, "checkout.session.completed", "the outcome is returned");
      assert.deepStrictEqual(out.ownerNotice, { queued: true, emailed: "savanna@example.com" });
      assert.deepStrictEqual(notice, { emailed: "savanna@example.com", ok: false, lines: 1 });
      assert.strictEqual(
        out.giftNote && out.giftNote.emailed,
        "savanna@example.com",
        "the gift-note email still went"
      );
      assert.strictEqual(ownerMails(calls).length, 1, "it was attempted once");
    }
    /* ...and a thrown network error. */
    {
      const [out, notice, calls] = await run(gift(), {
        refuse: /^owner-order-email-/,
        refuseWith: new Error("resend is down")
      });
      assert.deepStrictEqual(out.ownerNotice, { queued: true, emailed: "savanna@example.com" });
      assert.deepStrictEqual(notice, { emailed: "savanna@example.com", ok: false });
      assert.strictEqual(out.giftNote && out.giftNote.emailed, "savanna@example.com");
      const ownerAndGift = calls.resend.filter(
        (r) =>
          !String((r.headers && r.headers["Idempotency-Key"]) || "").startsWith(
            "buyer-order-confirm-"
          )
      );
      assert.strictEqual(ownerAndGift.length, 2, "both owner and gift-note sends were attempted");
    }
  });

  await it("a pick-up order says where, and prints no street address", async () => {
    const s = order(
      { pickup_market: "Sat, Oct 3 -- Landrum Farmers Market" },
      {
        collected_information: undefined,
        customer_details: {
          name: "Savanna Buyer",
          email: "buyer@example.com",
          address: SHIP_TO.address
        }
      }
    );
    const [, notice, calls] = await run(s);
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    assert.ok(body.text.includes("Local pick-up at Sat, Oct 3 -- Landrum Farmers Market"));
    assert.ok(body.html.includes("Local pick-up at"));
    assert.ok(
      !body.text.includes("12 Peach Street") && !body.html.includes("12 Peach Street"),
      "no street"
    );
    assert.ok(!body.text.includes("29601"), "no postcode");
    assert.ok(!/Shipping:/.test(body.text), "no shipping row on a pick-up");
    assert.ok(!/Digital delivery/.test(body.text), "and it is not called digital");
  });

  await it("a rejected pick-up request is called out, and the order ships", async () => {
    const [, notice, calls] = await run(order({ pickup_market_rejected: "true" }));
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    assert.ok(
      body.text.includes(
        "Buyer asked for a market pick-up that did not match the calendar -- this order ships."
      ),
      "the flag checkout.js wrote is surfaced"
    );
    assert.ok(body.html.includes("did not match the calendar"));
    assert.ok(
      body.text.includes("Ship to:") && body.text.includes("12 Peach Street"),
      "with the address"
    );
  });

  await it("an all-gift-card order is digital: no Ship to, no Shipping row, never the billing address", async () => {
    const s = order(
      { gift_card_1_recipient: "jo@example.com" },
      {
        collected_information: undefined,
        shipping_details: undefined,
        customer_details: {
          name: "Savanna Buyer",
          email: "buyer@example.com",
          address: SHIP_TO.address
        }
      }
    );
    const [, notice, calls] = await run(s, {
      lines: [
        {
          id: "li_gc",
          description: "Y'allternative Gift Card ($25.00)",
          quantity: 1,
          amount_subtotal: 2500,
          price: { unit_amount: 2500 }
        }
      ]
    });
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    assert.ok(body.text.includes("Digital delivery -- no shipping"), "says it is digital");
    assert.ok(body.html.includes("Digital delivery -- no shipping"));
    assert.ok(!/Ship to/.test(body.text) && !/Ship to/.test(body.html), "no Ship to block");
    assert.ok(!/Shipping:/.test(body.text), "no Shipping row");
    assert.ok(
      !body.text.includes("12 Peach Street") && !body.html.includes("12 Peach Street"),
      "the billing street never appears"
    );
    assert.ok(!body.text.includes("29601"), "nor the billing postcode");
    /* A physical order whose address is somehow missing is NOT called digital. */
    const odd = order(
      {},
      { collected_information: undefined, total_details: { amount_shipping: 600 } }
    );
    const [, , calls2] = await run(odd);
    const text2 = ownerMails(calls2)[0].body.text;
    assert.ok(text2.includes("Ship to: (no address on the session -- see Stripe)"));
    assert.ok(/Shipping:\s+\$6\n/.test(text2));
    assert.ok(!/Digital delivery/.test(text2));
  });

  await it("an unpaid or expired session gets the owner nothing", async () => {
    for (const [payment_status, status] of [
      ["unpaid", "open"],
      ["unpaid", "expired"],
      [undefined, "complete"]
    ]) {
      const [out, notice, calls] = await run(order({}, { payment_status, status }));
      assert.strictEqual(
        ownerMails(calls).length,
        0,
        `${payment_status}/${status}: no owner email`
      );
      assert.strictEqual(calls.stripe.length, 0, "and no Stripe read either");
      assert.strictEqual(out.ownerNotice.skipped, `payment-status-${payment_status || "unknown"}`);
      assert.strictEqual(notice, undefined, "nothing was queued");
    }
    /* A 100%-gift-card order captured nothing but still has to be packed. */
    const [, , calls] = await run(
      order({}, { payment_status: "no_payment_required", amount_total: 0 })
    );
    assert.strictEqual(ownerMails(calls).length, 1, "no_payment_required is still an order");
    assert.ok(
      ownerMails(calls)[0].body.subject.startsWith("New order (paid by gift card) -- 1× "),
      "and the subject says how it was paid instead of '$0'"
    );
  });

  await it("site.enableOrderEmails = false switches it off; absent or true sends", async () => {
    const [out, notice, calls] = await run(order({}), { site: { enableOrderEmails: false } });
    assert.deepStrictEqual(out.ownerNotice, { queued: true, emailed: "savanna@example.com" });
    assert.deepStrictEqual(notice, { skipped: "disabled" });
    assert.strictEqual(ownerMails(calls).length, 0, "no email");
    assert.strictEqual(calls.stripe.length, 0, "and no Stripe read for it");
    const [, on, calls2] = await run(order({}), { site: { enableOrderEmails: true } });
    assert.strictEqual(on.ok, true);
    assert.strictEqual(ownerMails(calls2).length, 1, "true sends");
    const [, dflt, calls3] = await run(order({}), { site: {} });
    assert.strictEqual(dflt.ok, true);
    assert.strictEqual(ownerMails(calls3).length, 1, "absent means on");
  });

  await it("carries the gift note itself -- recipient, sender and message, verbatim and escaped", async () => {
    const s = order({
      is_gift_order: "true",
      gift_message: "Happy birthday, Jo <3",
      // No `_amount_cents`: that key is what makes issuePurchasedCards mint a
      // card, and the ledger is not this suite's subject. The owner copy
      // reads the note fields alone.
      gift_card_1_recipient: "jo@example.com",
      gift_card_1_sender: "Riley",
      gift_card_1_message: "Treat yourself & rest",
      custom_box_1: "Frankincense Salve, Hand Scrub",
      gift_set_1: "Grit & Grace Starter Set: Frankincense Salve — Size: 2 oz"
    });
    const [, notice, calls] = await run(s);
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    const gift = body.text.indexOf("Gift note");
    const ship = body.text.indexOf("Ship to:");
    assert.ok(gift !== -1 && ship !== -1 && gift < ship, "the gift block comes before the address");
    assert.ok(body.text.includes("  > Happy birthday, Jo <3"), "the order-level note, verbatim");
    assert.ok(body.text.includes("To: jo@example.com"), "the card's recipient, in full");
    assert.ok(body.text.includes("From: Riley"), "the card's sender");
    assert.ok(body.text.includes("  > Treat yourself & rest"), "the card's message");
    assert.ok(body.html.includes("Happy birthday, Jo &lt;3"), "html-escaped");
    assert.ok(body.html.includes("Treat yourself &amp; rest"));
    assert.ok(body.text.includes("Box 1 contents: Frankincense Salve, Hand Scrub"), "box contents");
    assert.ok(body.text.includes("Set choices: Grit & Grace Starter Set"), "gift-set choices");
    assert.ok(
      body.text.includes('A printable copy is in the "Gift note to print" email.'),
      "points at the print email, which this order got"
    );
    const [, , calls2] = await run(order({}));
    const plain = ownerMails(calls2)[0].body;
    assert.ok(
      !plain.text.includes("Gift note") && !plain.html.includes("Gift note"),
      "no heading without gift fields"
    );
  });

  await it("points at the print email only when one was sent: note text AND a signing secret", async () => {
    const pointer = 'A printable copy is in the "Gift note to print" email.';
    /* A recipient and sender but no message: gift block, no print email, no pointer. */
    const [, , a] = await run(
      order({ gift_card_1_recipient: "jo@example.com", gift_card_1_sender: "Riley" })
    );
    const ta = ownerMails(a)[0].body.text;
    assert.ok(ta.includes("Gift note") && ta.includes("To: jo@example.com"), "the block is there");
    assert.ok(!ta.includes(pointer), "no pointer without a message");
    /* A message but no MAGIC_LINK_SECRET: the print email cannot be sent. */
    const [, , b] = await run(
      order({ is_gift_order: "true", gift_message: "Hi" }),
      {},
      ownerEnv({ MAGIC_LINK_SECRET: "" })
    );
    const tb = ownerMails(b)[0].body.text;
    assert.ok(tb.includes("  > Hi"), "the note itself is still here");
    assert.ok(!tb.includes(pointer), "no pointer when no print email went");
    assert.ok(!ownerMails(b)[0].body.html.includes("Gift note to print"));
  });

  await it("a multi-line gift message or buyer name cannot pose as the Ship-to block", async () => {
    const s = order(
      {
        is_gift_order: "true",
        gift_message: "Hi Jo\r\nShip to:\n  666 Evil Lane\n  Nowhere, TX 00000"
      },
      { customer_details: { name: "Riley\nShip to:\n1 Fake St", email: "buyer@example.com" } }
    );
    const [, , calls] = await run(s);
    const { body } = ownerMails(calls)[0];
    assert.strictEqual(body.text.split("\nShip to:\n").length, 2, "exactly one real Ship-to block");
    assert.ok(
      body.text.includes("  > Hi Jo\n  > Ship to:\n  >   666 Evil Lane\n  >   Nowhere, TX 00000"),
      "every line of the message is quoted"
    );
    assert.ok(
      body.text.includes("Buyer: Riley Ship to: 1 Fake St <buyer@example.com>"),
      "the name is one line"
    );
    assert.ok(
      body.text.includes("\nShip to:\n  Savanna Buyer\n  12 Peach Street"),
      "the real block is intact"
    );
    assert.ok(
      !/<\/p>\s*Ship to:/.test(body.html) && /Hi Jo\r?\nShip to:/.test(body.html),
      "html keeps it inside the escaped note"
    );
  });

  await it("renders non-gift order_note distinctly without triggering Gift note, [HIDE PRICES], or printable gift card", async () => {
    const s = order({
      order_note: "Leave on porch <script>x</script>\nShip to:\n  999 Spoof Rd"
    });
    assert.deepStrictEqual(
      giftNotesOf(s),
      [],
      "order_note alone does not trigger printable gift card"
    );
    const [out, notice, calls] = await run(s);
    assert.strictEqual(out.giftNote, null, "printable gift note email skipped");
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    assert.ok(body.text.includes("Order note"), "text email includes Order note heading");
    assert.ok(
      body.text.includes("  > Leave on porch <script>x</script>\n  > Ship to:\n  >   999 Spoof Rd"),
      "text email quotes every line of order_note"
    );
    assert.ok(!body.text.includes("Gift note"), "text email omits Gift note heading");
    assert.ok(!body.text.includes("[HIDE PRICES]"), "text email omits [HIDE PRICES]");
    assert.ok(body.html.includes("Order note"), "HTML email includes Order note heading");
    assert.ok(
      body.html.includes("Leave on porch &lt;script&gt;x&lt;/script&gt;"),
      "HTML email escapes order_note"
    );
    assert.ok(!body.html.includes("<script>x</script>"), "raw HTML not injected");
    assert.ok(!body.html.includes("Gift note"), "HTML email omits Gift note heading");
    assert.ok(!body.html.includes("Hide prices"), "HTML email omits Hide prices badge");
  });

  await it("renders both Gift note and Order note distinctly when both are present", async () => {
    const s = order({
      is_gift_order: "true",
      gift_message: "Happy solstice!",
      order_note: "Gate code 4242"
    });
    const [, notice, calls] = await run(s);
    assert.strictEqual(notice.ok, true);
    const { body } = ownerMails(calls)[0];
    assert.ok(body.text.includes("Gift note") && body.text.includes("  > Happy solstice!"));
    assert.ok(body.text.includes("Order note") && body.text.includes("  > Gate code 4242"));
    assert.ok(body.html.includes("Gift note") && body.html.includes("Happy solstice!"));
    assert.ok(body.html.includes("Order note") && body.html.includes("Gate code 4242"));
  });

  await it("money: a gift card is its own row, the discount is what is left, tax shows, qty 3 multiplies", async () => {
    const s = order(
      { gift_card_amount_applied_cents: "1000", discount_code: "WELCOME10" },
      {
        amount_subtotal: 4200,
        amount_total: 3502,
        total_details: { amount_discount: 1500, amount_shipping: 600, amount_tax: 202 }
      }
    );
    const [, notice, calls] = await run(s, { lines: [SCRUB_X3] });
    assert.strictEqual(notice.lines, 1);
    const { body } = ownerMails(calls)[0];
    assert.strictEqual(body.subject, "New order $35.02 -- 3× Hand Scrub");
    assert.ok(body.text.includes("  3× Hand Scrub -- $14 each, $42"), "unit price and line total");
    assert.ok(/Subtotal:\s+\$42\n/.test(body.text));
    assert.ok(
      /Discount:\s+-\$5 \(WELCOME10\)\n/.test(body.text),
      "amount_discount minus the gift card, with the code"
    );
    assert.ok(/Gift card:\s+-\$10 applied\n/.test(body.text), "the gift card row");
    assert.ok(/Shipping:\s+\$6\n/.test(body.text));
    assert.ok(/Tax:\s+\$2\.02\n/.test(body.text), "tax, to the cent");
    assert.ok(/Total:\s+\$35\.02\n/.test(body.text));
    assert.ok(
      body.html.includes('<td style="padding:2px 0;font-weight:bold;">$35.02</td>'),
      "html total"
    );
  });

  await it("more lines than were read: says so, and never claims a wrong +N", async () => {
    const [, notice, calls] = await run(order({}), { lines: [TANK_LINE, SCRUB_X3], hasMore: true });
    assert.strictEqual(calls.stripe.length, 2, "walks a second page");
    assert.ok(calls.stripe[0].init.signal instanceof AbortSignal, "passes an AbortSignal");
    assert.strictEqual(
      calls.stripe[0].init.signal,
      calls.stripe[1].init.signal,
      "shares one AbortSignal deadline across all pages"
    );
    assert.strictEqual(
      calls.stripe[1].url.searchParams.get("starting_after"),
      "li_scrub",
      "from the last id"
    );
    assert.strictEqual(notice.lines, 4, "both pages kept");
    const { body } = ownerMails(calls)[0];
    assert.strictEqual(
      body.subject,
      "New order $30 -- 1× Y'allternative Living Tank Top (M) +more"
    );
    assert.ok(!/\+\d+ more/.test(body.subject), "no number");
    assert.ok(body.text.includes("... and more lines -- see the Stripe Dashboard"));
    assert.ok(body.html.includes("and more lines -- see the Stripe Dashboard"));
    /* has_more on a session that arrived expanded is honoured the same way. */
    const pre = order({}, { line_items: { data: [TANK_LINE, SCRUB_X3], has_more: true } });
    const [, , calls2] = await run(pre);
    assert.strictEqual(calls2.stripe.length, 0, "no read when the lines came with the session");
    assert.ok(ownerMails(calls2)[0].body.subject.endsWith(" +more"));
    /* And the ordinary case still counts. */
    const [, , calls3] = await run(order({}), { lines: [TANK_LINE, SCRUB_X3] });
    assert.ok(ownerMails(calls3)[0].body.subject.endsWith(" +1 more"));
  });

  await it("box and set contents come out in line order, ten after nine", async () => {
    const metadata = {};
    for (const n of [10, 2, 1, 9]) metadata[`custom_box_${n}`] = `Box number ${n}`;
    metadata.gift_set_2 = "Set two";
    metadata.gift_set_10 = "Set ten";
    const [, , calls] = await run(order(metadata));
    const text = ownerMails(calls)[0].body.text;
    const order10 = [
      "Box 1 contents: Box number 1",
      "Box 2 contents: Box number 2",
      "Box 9 contents: Box number 9",
      "Box 10 contents: Box number 10",
      "Set choices: Set two",
      "Set choices: Set ten"
    ].map((s) => text.indexOf(s));
    assert.ok(
      order10.every((i) => i !== -1),
      "all present"
    );
    assert.deepStrictEqual(
      order10.slice().sort((a, b) => a - b),
      order10,
      "in numeric order"
    );
  });

  await it("still sends, and says so, when Stripe will not give up the line items", async () => {
    const s = order(
      { discount_code: "WELCOME10", gift_card_amount_applied_cents: "0" },
      { total_details: { amount_discount: 500, amount_shipping: 600 }, amount_total: 3100 }
    );
    const [, notice, calls] = await run(s, { stripeFails: true });
    const { body } = ownerMails(calls)[0];
    assert.strictEqual(body.subject, `New order $31 -- order ${SESSION_ID}`);
    assert.ok(body.text.includes("Line items could not be read from Stripe"));
    assert.ok(/Discount:\s+-\$5 \(WELCOME10\)/.test(body.text), "discount and code");
    assert.ok(/Shipping:\s+\$6\n/.test(body.text));
    assert.deepStrictEqual(notice, { emailed: "savanna@example.com", ok: true, lines: null });
  });

  console.log("\n--- Express Checkout PaymentIntent (pi_...) gift notes ---");
  const PI_ID = "pi_test_a1B2c3D4e5F6g7H8";
  const expressPi = (metadata, extra) =>
    Object.assign(
      {
        id: PI_ID,
        status: "succeeded",
        shipping: { name: "Jordan Express" },
        latest_charge: { billing_details: { name: "Billing Fallback" } },
        metadata: Object.assign({ yl_checkout_flow: "express" }, metadata || {})
      },
      extra || {}
    );

  await it("giftNoteLink mints valid HMAC links for pi_... and rejects malformed pi_ ids", async () => {
    const piLink = await giftNoteLink(SECRET, PI_ID, ORIGIN, { now: 1_800_000_000_000 });
    const u = new URL(piLink);
    assert.strictEqual(u.origin + u.pathname, ORIGIN + "/api/gift-note");
    assert.strictEqual(u.searchParams.get("session_id"), PI_ID);
    assert.ok(/^\d+\.[A-Za-z0-9_-]{20,}$/.test(u.searchParams.get("t")));
    await assert.rejects(() => giftNoteLink(SECRET, "pi_short", ORIGIN), TypeError);
  });

  await it("handleGiftNote fetches PaymentIntent with expand[]=latest_charge and renders 4x6 card", async () => {
    const piLink = await giftNoteLink(SECRET, PI_ID, ORIGIN);
    const fetchedUrls = [];
    const res = await handleGiftNote(
      new Request(piLink),
      env({
        fetchImpl: async (url) => {
          fetchedUrls.push(String(url));
          return {
            ok: true,
            status: 200,
            json: async () =>
              expressPi({
                is_gift_order: "true",
                gift_message: "Happy solstice, friend!"
              })
          };
        }
      })
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(fetchedUrls.length, 1);
    assert.ok(
      fetchedUrls[0].includes(`/payment_intents/${PI_ID}?expand[]=latest_charge`),
      "fetches /v1/payment_intents/{id}?expand[]=latest_charge"
    );
    const html = await res.text();
    assert.ok(html.includes("Happy solstice, friend!"), "renders gift message");
    assert.ok(html.includes("&mdash; Jordan"), "reads buyer first name from pi.shipping.name");
    assert.ok(html.includes(`order ${PI_ID}`), "shows pi_... order id in toolbar");
  });

  await it("handleGiftNote falls back to latest_charge.billing_details.name when shipping.name is absent", async () => {
    const piLink = await giftNoteLink(SECRET, PI_ID, ORIGIN);
    const res = await handleGiftNote(
      new Request(piLink),
      env({
        fetchImpl: stripeStub(
          expressPi(
            { is_gift_order: "true", gift_message: "For you" },
            { shipping: null, latest_charge: { billing_details: { name: "Alex Billing" } } }
          )
        )
      })
    );
    assert.strictEqual(res.status, 200);
    const html = await res.text();
    assert.ok(
      html.includes("&mdash; Alex"),
      "reads buyer first name from latest_charge.billing_details.name"
    );
  });

  await it("handleGiftNote rejects non-express PaymentIntents with 404 and tampered tokens with 403", async () => {
    const piLink = await giftNoteLink(SECRET, PI_ID, ORIGIN);
    const nonExpressRes = await handleGiftNote(
      new Request(piLink),
      env({
        fetchImpl: stripeStub({
          id: PI_ID,
          metadata: { is_gift_order: "true", gift_message: "Should not render" }
        })
      })
    );
    assert.strictEqual(nonExpressRes.status, 404, "non-express PaymentIntent is rejected with 404");

    let called = 0;
    const tampered = piLink.slice(0, -4) + (piLink.endsWith("AAAA") ? "BBBB" : "AAAA");
    const badTokenRes = await handleGiftNote(
      new Request(tampered),
      env({
        fetchImpl: async () => {
          called++;
          return { ok: true, status: 200, json: async () => expressPi({}) };
        }
      })
    );
    assert.strictEqual(badTokenRes.status, 403, "tampered pi_... token is rejected with 403");
    assert.strictEqual(called, 0, "never calls Stripe on invalid token");
  });

  await it("webhook emailGiftNoteLink emails a valid pi_... gift-note link without throwing TypeError", async () => {
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, init) => {
      sent.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => ({ id: "email_pi_gift" }) };
    };
    try {
      const out = await webhook.emailGiftNoteLink(
        {
          id: PI_ID,
          customer_details: { name: "Jordan Express", email: "jordan@example.com" },
          metadata: {
            yl_checkout_flow: "express",
            is_gift_order: "true",
            gift_message: "Enjoy!"
          }
        },
        {
          MAGIC_LINK_SECRET: SECRET,
          SITE_ORIGIN: ORIGIN,
          ORDER_NOTIFY_EMAIL: "savanna@example.com",
          RESEND_API_KEY: "re_test"
        }
      );
      assert.strictEqual(out && out.emailed, "savanna@example.com");
      const resend = sent.filter((s) => /resend\.com/.test(s.url));
      assert.strictEqual(resend.length, 1);
      const body = JSON.parse(resend[0].init.body);
      assert.ok(body.text.includes(`${ORIGIN}/api/gift-note?session_id=${PI_ID}&t=`));
    } finally {
      global.fetch = realFetch;
    }
  });

  await it("renders a clean 4x6 printable gift receipt card without an empty message paragraph for blank-note gift orders", () => {
    const s = session({ is_gift_order: "true", gift_message: "", hide_prices: "true" });
    const notes = giftNotesOf(s);
    assert.strictEqual(notes.length, 1);
    const html = renderGiftNoteHtml(s, notes);
    assert.ok(html.includes("A little something for you"), "includes greeting heading");
    assert.ok(!html.includes('<p class="msg">'), "omits empty message paragraph");
    assert.ok(html.includes("Gift receipt"), "renders price-free gift receipt note");
    assert.ok(html.includes("4&times;6 in"), "retains 4x6 card layout");
  });

  await it("emails printable gift slip link for blank-note gift orders and displays gift wrap + hide-prices badges in owner email", async () => {
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, init) => {
      sent.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => ({ id: "email_blank_gift" }) };
    };
    const giftSess = {
      id: SESSION_ID,
      amount_subtotal: 6800,
      amount_total: 6800,
      customer_details: { name: "Alex Buyer", email: "alex@example.com" },
      shipping_details: {
        name: "Alex Buyer",
        address: {
          line1: "10 Main St",
          city: "Landrum",
          state: "SC",
          postal_code: "29356",
          country: "US"
        }
      },
      metadata: {
        is_gift_order: "true",
        gift_message: "",
        gift_wrap: "true",
        hide_prices: "true"
      }
    };
    try {
      const out = await webhook.emailGiftNoteLink(giftSess, {
        MAGIC_LINK_SECRET: SECRET,
        SITE_ORIGIN: ORIGIN,
        ORDER_NOTIFY_EMAIL: "savanna@example.com",
        RESEND_API_KEY: "re_test"
      });
      assert.strictEqual(out && out.emailed, "savanna@example.com");
      assert.strictEqual(out && out.notes, 1);
      const body = JSON.parse(sent[0].init.body);
      assert.ok(body.text.includes("Gift wrap: YES"), "gift slip email text notes gift wrap");
      assert.ok(body.text.includes("HIDE PRICES"), "gift slip email text notes hide prices");
      assert.ok(body.html.includes("GIFT WRAP"), "gift slip email html shows GIFT WRAP badge");
      assert.ok(body.html.includes("HIDE PRICES"), "gift slip email html shows HIDE PRICES badge");
    } finally {
      global.fetch = realFetch;
    }

    const ownerMail = webhook.ownerOrderEmail(giftSess, [TANK_LINE], { giftNoteEmailed: true });
    assert.ok(ownerMail.text.includes("[GIFT WRAP]"), "owner text email shows gift wrap indicator");
    assert.ok(
      ownerMail.text.includes("[HIDE PRICES]"),
      "owner text email shows hide prices indicator"
    );
    assert.ok(ownerMail.html.includes("GIFT WRAP"), "owner html email shows GIFT WRAP badge");
    assert.ok(ownerMail.html.includes("HIDE PRICES"), "owner html email shows HIDE PRICES badge");
  });

  console.log(`\nworker-gift-note.test.js: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log("FAILED:\n  " + failures.join("\n  "));
    process.exit(1);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

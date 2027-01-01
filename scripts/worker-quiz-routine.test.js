#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { makeWorkerEnv, createIpGenerator } = require("./lib/worker-test-env.js");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}\n    ${err && err.stack ? err.stack : err}`);
  }
}

async function run() {
  console.log("\n=== worker-quiz-routine.test.js ===");
  const { default: worker } = await import("../workers/storefront-api/index.js");
  const { QUIZ_ROUTINE_IP_LIMIT, QUIZ_ROUTINE_EMAIL_LIMIT, handleQuizRoutineEmail } =
    await import("../workers/routes/quiz-routine.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { suppressEmail } = await import("../workers/state/retention.js");

  const nextIp = createIpGenerator("203.0.113", { start: 10 });
  const SITE_ORIGIN = "https://yallternativeliving.com";

  const catalog = {
    products: [
      { id: "frankincense-salve", name: "Frankincense Salve", price: 20, category: "salves" },
      { id: "sleep-salve", name: "Sleep Salve", price: 20, category: "salves" }
    ],
    bundles: [{ id: "night-shift-set", name: "Night Shift Set", price: 36, category: "gift-sets" }]
  };

  function makeFetch(sent, opts = {}) {
    return async (url, init) => {
      const s = String(url);
      if (s.includes("challenges.cloudflare.com/turnstile/v0/siteverify")) {
        return new Response(
          JSON.stringify(
            opts.turnstile || { success: false, "error-codes": ["invalid-input-response"] }
          ),
          { status: 200 }
        );
      }
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("api.resend.com/emails")) {
        if (opts.resendStatus && opts.resendStatus >= 400) {
          return new Response(JSON.stringify({ message: "Resend error" }), {
            status: opts.resendStatus
          });
        }
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "re_test_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
  }

  function postReq(body, headers = {}) {
    return new Request(`${SITE_ORIGIN}/api/quiz-routine-email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: SITE_ORIGIN,
        "CF-Connecting-IP": nextIp(),
        ...headers
      },
      body: JSON.stringify(body)
    });
  }

  await test("honeypot skips Resend and answers sent:false", async () => {
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    });
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      const res = await handleQuizRoutineEmail(
        postReq({
          email: "a@example.com",
          quiz_website: "http://spam",
          productIds: ["sleep-salve"]
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      const data = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(data.sent, false);
      assert.strictEqual(sent.length, 0);
    } finally {
      global.fetch = prev;
    }
  });

  await test("sends branded email with authoritative catalog items and safe routinePath", async () => {
    resetSchemaMemo();
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    });
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      const res = await handleQuizRoutineEmail(
        postReq({
          email: "buyer@example.com",
          productIds: ["frankincense-salve", "sleep-salve"],
          excludedAllergens: ["Tree Nuts"],
          routinePath: "/shop.html?quiz=abc123"
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(sent.length, 1);
      assert.ok(sent[0].html.includes("Frankincense Salve"));
      assert.ok(sent[0].html.includes("Tree Nuts"));
      assert.ok(sent[0].html.includes("https://yallternativeliving.com/shop.html?quiz=abc123"));
    } finally {
      global.fetch = prev;
    }
  });

  await test("rejects external routinePath and falls back to /shop.html", async () => {
    resetSchemaMemo();
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    });
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      const res = await handleQuizRoutineEmail(
        postReq({
          email: "buyer2@example.com",
          productIds: ["sleep-salve"],
          routinePath: "https://evil.example/phish"
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(res.status, 200);
      assert.strictEqual(sent.length, 1);
      assert.ok(!sent[0].html.includes("evil.example"));
      assert.ok(sent[0].html.includes("https://yallternativeliving.com/shop.html"));
    } finally {
      global.fetch = prev;
    }
  });

  await test("rejects unknown product IDs with 400", async () => {
    resetSchemaMemo();
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    });
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      await assert.rejects(
        () =>
          handleQuizRoutineEmail(
            postReq({ email: "buyer3@example.com", productIds: ["does-not-exist"] }),
            env,
            "https://yallternativeliving.com",
            null
          ),
        (err) => err.status === 400
      );
      assert.strictEqual(sent.length, 0);
    } finally {
      global.fetch = prev;
    }
  });

  await test("suppressed recipient returns neutral 200 without emailing", async () => {
    resetSchemaMemo();
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN: "https://yallternativeliving.com" }
    });
    await suppressEmail(env.STATE_DB, "optout@example.com", "unsubscribe");
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      const res = await handleQuizRoutineEmail(
        postReq({ email: "optout@example.com", productIds: ["sleep-salve"] }),
        env,
        "https://yallternativeliving.com",
        null
      );
      const data = await res.json();
      assert.strictEqual(res.status, 200);
      assert.strictEqual(data.sent, true);
      assert.strictEqual(sent.length, 0);
    } finally {
      global.fetch = prev;
    }
  });

  await test("router dispatch via worker.fetch() covers OPTIONS, /api/* normalization, 405, 403, ClientError mapping, and happy path", async () => {
    resetSchemaMemo();
    const sent = [];
    const env = await makeWorkerEnv({
      defaults: {
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN,
        ALLOWED_ORIGIN: SITE_ORIGIN
      }
    });
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      for (const path of ["/api/quiz-routine-email", "/quiz-routine-email"]) {
        const optRes = await worker.fetch(
          new Request(`${SITE_ORIGIN}${path}`, {
            method: "OPTIONS",
            headers: { Origin: SITE_ORIGIN }
          }),
          env,
          null
        );
        assert.strictEqual(optRes.status, 204, `OPTIONS ${path}`);
        assert.strictEqual(optRes.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
      }

      const get405 = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/quiz-routine-email`, {
          method: "GET",
          headers: { Origin: SITE_ORIGIN }
        }),
        env,
        null
      );
      assert.strictEqual(get405.status, 405, "GET /api/quiz-routine-email -> 405");

      const res403 = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/quiz-routine-email`, {
          method: "POST",
          headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
          body: "{}"
        }),
        env,
        null
      );
      assert.strictEqual(res403.status, 403, "disallowed Origin -> 403");

      const badRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/quiz-routine-email`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ email: "not-valid", productIds: ["sleep-salve"] })
        }),
        env,
        null
      );
      assert.strictEqual(badRes.status, 400);
      assert.ok(typeof (await badRes.json()).error === "string");

      const okRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/quiz-routine-email`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({ email: "router@example.com", productIds: ["sleep-salve"] })
        }),
        env,
        null
      );
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual((await okRes.json()).sent, true);
      assert.strictEqual(sent.length, 1);
    } finally {
      global.fetch = prev;
    }
  });

  await test("guards: Turnstile 400, invalid email 400, empty productIds 400, IP 429, per-email 429, bundle #set- link, and Resend 502", async () => {
    resetSchemaMemo();
    const prev = global.fetch;

    // Turnstile failure -> 400
    const tsEnv = await makeWorkerEnv({
      defaults: {
        RESEND_API_KEY: "re_test_123",
        SITE_ORIGIN,
        ALLOWED_ORIGIN: SITE_ORIGIN,
        TURNSTILE_SECRET_KEY: "ts_test_secret"
      }
    });
    global.fetch = makeFetch([], {
      turnstile: { success: false, "error-codes": ["invalid-input-response"] }
    });
    try {
      const tsRes = await worker.fetch(
        postReq({
          email: "ts@example.com",
          productIds: ["sleep-salve"],
          "cf-turnstile-response": "bad-token"
        }),
        tsEnv,
        null
      );
      assert.strictEqual(tsRes.status, 400, "failed Turnstile -> 400");
    } finally {
      global.fetch = prev;
    }

    const sent = [];
    const env = await makeWorkerEnv({
      defaults: { RESEND_API_KEY: "re_test_123", SITE_ORIGIN, ALLOWED_ORIGIN: SITE_ORIGIN }
    });
    global.fetch = makeFetch(sent);
    try {
      // Invalid email -> 400
      await assert.rejects(
        () =>
          handleQuizRoutineEmail(
            postReq({ email: "bad-email", productIds: ["sleep-salve"] }),
            env,
            SITE_ORIGIN,
            null
          ),
        (err) => err.status === 400,
        "invalid email -> 400"
      );

      // Empty productIds -> 400
      await assert.rejects(
        () =>
          handleQuizRoutineEmail(
            postReq({ email: "empty@example.com", productIds: [] }),
            env,
            SITE_ORIGIN,
            null
          ),
        (err) => err.status === 400,
        "empty productIds -> 400"
      );

      // Bundle catalog resolution -> /shop.html#set-<id>
      const bundleRes = await handleQuizRoutineEmail(
        postReq({ email: "bundle@example.com", productIds: ["night-shift-set"] }),
        env,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(bundleRes.status, 200);
      assert.ok(
        sent[sent.length - 1].html.includes(`${SITE_ORIGIN}/shop.html#set-night-shift-set`)
      );
      assert.ok(
        sent[sent.length - 1].text.includes(`${SITE_ORIGIN}/shop.html#set-night-shift-set`)
      );

      // IP rate limit -> 429 on request #limit+1
      const limitedIp = nextIp();
      for (let i = 0; i < QUIZ_ROUTINE_IP_LIMIT.limit; i++) {
        const res = await handleQuizRoutineEmail(
          postReq(
            { email: `ip${i}@example.com`, productIds: ["sleep-salve"] },
            { "CF-Connecting-IP": limitedIp }
          ),
          env,
          SITE_ORIGIN,
          null
        );
        assert.strictEqual(res.status, 200, `IP request ${i + 1} allowed`);
      }
      const ip429 = await handleQuizRoutineEmail(
        postReq(
          { email: "ipover@example.com", productIds: ["sleep-salve"] },
          { "CF-Connecting-IP": limitedIp }
        ),
        env,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(ip429.status, 429, "IP limit exceeded -> 429");

      // Per-email rate limit -> 429 across distinct IPs
      const repeatEmail = "repeat@example.com";
      for (let i = 0; i < QUIZ_ROUTINE_EMAIL_LIMIT.limit; i++) {
        const res = await handleQuizRoutineEmail(
          postReq({ email: repeatEmail, productIds: ["sleep-salve"] }),
          env,
          SITE_ORIGIN,
          null
        );
        assert.strictEqual(res.status, 200, `email request ${i + 1} allowed`);
      }
      const email429 = await handleQuizRoutineEmail(
        postReq({ email: repeatEmail, productIds: ["sleep-salve"] }),
        env,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(email429.status, 429, "per-email limit exceeded -> 429");

      // Resend failure -> 502
      global.fetch = makeFetch(sent, { resendStatus: 500 });
      const res502 = await handleQuizRoutineEmail(
        postReq({ email: "resend502@example.com", productIds: ["sleep-salve"] }),
        env,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(res502.status, 502, "Resend failure -> 502");
      assert.strictEqual((await res502.json()).ok, false);
    } finally {
      global.fetch = prev;
    }
  });

  console.log(`\nworker-quiz-routine.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

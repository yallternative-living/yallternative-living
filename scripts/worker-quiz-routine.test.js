#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { makeWorkerEnv } = require("./lib/worker-test-env.js");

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
  const { handleQuizRoutineEmail } = await import("../workers/routes/quiz-routine.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { suppressEmail } = await import("../workers/state/retention.js");

  const catalog = {
    products: [
      { id: "frankincense-salve", name: "Frankincense Salve", price: 20, category: "salves" },
      { id: "sleep-salve", name: "Sleep Salve", price: 20, category: "salves" }
    ],
    bundles: []
  };

  function makeFetch(sent) {
    return async (url, init) => {
      const s = String(url);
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
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "re_test_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
  }

  function postReq(body) {
    return new Request("https://yallternativeliving.com/api/quiz-routine-email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://yallternativeliving.com" },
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

  console.log(`\nworker-quiz-routine.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

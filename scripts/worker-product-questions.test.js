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
  console.log("\n=== worker-product-questions.test.js ===");
  const {
    handleProductQuestionsGet,
    handleProductQuestionPost,
    handleAdminQuestionsGet,
    handleAdminQuestionModerate
  } = await import("../workers/routes/product-questions.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { resetAuthMemo } = await import("../workers/routes/fulfillment.js");

  const catalog = {
    products: [{ id: "frankincense-salve", name: "Frankincense Salve", price: 20 }],
    bundles: []
  };

  function makeFetch(sent) {
    return async (url, init) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        return new Response(JSON.stringify(catalog), { status: 200 });
      }
      if (s.includes("/assets/data/events.json")) {
        return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
          status: 200
        });
      }
      if (s.includes("/git/refs")) {
        return new Response("{}", { status: 422 });
      }
      if (s.includes("api.github.com/repos/")) {
        return new Response(JSON.stringify({ permissions: { push: true } }), { status: 200 });
      }
      if (s.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "owner" }), {
          status: 200,
          headers: { "X-OAuth-Scopes": "repo" }
        });
      }
      if (s.includes("api.resend.com/emails")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "re_qa_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
  }

  await test("creates pending question, strips askerEmail from public GET, moderates & notifies", async () => {
    resetSchemaMemo();
    resetAuthMemo();
    const sent = [];
    const env = await makeWorkerEnv(
      {
        resets: ["auth"],
        defaults: {
          RESEND_API_KEY: "re_test_123",
          OWNER_EMAIL: "hello@yallternativeliving.com",
          SITE_ORIGIN: "https://yallternativeliving.com"
        }
      },
      {
        GITHUB_REPO: "yallternative-living/yallternative-living",
        ALLOWED_ORIGIN: "https://yallternativeliving.com"
      }
    );
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      const postRes = await handleProductQuestionPost(
        new Request("https://yallternativeliving.com/api/product-questions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Taylor",
            askerEmail: "taylor@example.com",
            question: "Does this salve feel greasy after rubbing in?"
          })
        }),
        env,
        "https://yallternativeliving.com",
        null
      );
      assert.strictEqual(postRes.status, 201);
      const created = await postRes.json();
      assert.strictEqual(created.status, "pending");

      // Pending question must NOT appear publicly
      const pub0 = await (
        await handleProductQuestionsGet(
          new Request(
            "https://yallternativeliving.com/api/product-questions?product=frankincense-salve"
          ),
          env,
          "https://yallternativeliving.com"
        )
      ).json();
      assert.strictEqual(pub0.questions.length, 0);

      // Admin sees it
      const tok = "ghp_" + "a".repeat(36);
      const adminList = await (
        await handleAdminQuestionsGet(
          new Request("https://yallternativeliving.com/api/fulfillment/questions", {
            headers: { Authorization: `Bearer ${tok}` }
          }),
          env,
          "https://yallternativeliving.com"
        )
      ).json();
      assert.strictEqual(adminList.questions.length, 1);
      assert.strictEqual(adminList.questions[0].hasEmail, true);
      assert.strictEqual(adminList.questions[0].askerEmail, undefined);

      // Moderate -> publish with answer -> notifies shopper
      const sentBefore = sent.length;
      const modRes = await handleAdminQuestionModerate(
        new Request("https://yallternativeliving.com/api/fulfillment/questions/moderate", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
          body: JSON.stringify({
            id: created.id,
            status: "published",
            answer: "It absorbs smoothly within a couple minutes."
          })
        }),
        env,
        "https://yallternativeliving.com"
      );
      const modData = await modRes.json();
      assert.strictEqual(modData.status, "published");
      assert.strictEqual(modData.notified, true);
      assert.ok(sent.length > sentBefore);
      assert.ok(sent[sent.length - 1].to.includes("taylor@example.com"));

      // Public GET now includes it WITHOUT askerEmail
      const pub1 = await (
        await handleProductQuestionsGet(
          new Request(
            "https://yallternativeliving.com/api/product-questions?product=frankincense-salve"
          ),
          env,
          "https://yallternativeliving.com"
        )
      ).json();
      assert.strictEqual(pub1.questions.length, 1);
      assert.strictEqual(pub1.questions[0].askerName, "Taylor");
      assert.strictEqual(pub1.questions[0].answer, "It absorbs smoothly within a couple minutes.");
      assert.strictEqual(pub1.questions[0].askerEmail, undefined);
    } finally {
      global.fetch = prev;
    }
  });

  await test("honeypot question returns sent:false without inserting into D1", async () => {
    resetSchemaMemo();
    const env = await makeWorkerEnv({ resets: ["auth"] });
    const res = await handleProductQuestionPost(
      new Request("https://yallternativeliving.com/api/product-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: "frankincense-salve",
          askerName: "Bot",
          question: "Buy cheap links at spam.example",
          qa_website: "spam"
        })
      }),
      env,
      "https://yallternativeliving.com",
      null
    );
    const data = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(data.sent, false);
  });

  console.log(`\nworker-product-questions.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

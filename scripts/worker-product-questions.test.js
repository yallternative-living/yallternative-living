#!/usr/bin/env node
"use strict";

const assert = require("assert");
const { makeWorkerEnv, createIpGenerator, collectingCtx } = require("./lib/worker-test-env.js");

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
  const { default: checkoutWorker } = await import("../workers/checkout.js");
  const { default: storefrontApiWorker } = await import("../workers/storefront-api/index.js");
  const worker = {
    fetch(request, env, ctx) {
      const p = new URL(request.url).pathname;
      const target =
        p === "/api/product-questions" || p === "/product-questions"
          ? storefrontApiWorker
          : checkoutWorker;
      return target.fetch(request, env, ctx);
    }
  };
  const {
    PRODUCT_QUESTION_IP_LIMIT,
    handleProductQuestionsGet,
    handleProductQuestionPost,
    handleAdminQuestionsGet,
    handleAdminQuestionModerate
  } = await import("../workers/routes/product-questions.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { resetAuthMemo } = await import("../workers/routes/fulfillment.js");
  const { suppressEmail } = await import("../workers/state/retention.js");

  const nextIp = createIpGenerator("198.51.100", { start: 10 });
  const SITE_ORIGIN = "https://yallternativeliving.com";
  const ADMIN_TOKEN = "ghp_" + "a".repeat(36);
  const READONLY_TOKEN = "ghp_" + "r".repeat(36);

  const catalog = {
    products: [{ id: "frankincense-salve", name: "Frankincense Salve", price: 20 }],
    bundles: []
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
        const auth = init && init.headers ? new Headers(init.headers).get("Authorization") : "";
        const canPush = opts.readonlyToken ? !String(auth).includes(opts.readonlyToken) : true;
        return new Response(JSON.stringify({ permissions: { push: canPush } }), { status: 200 });
      }
      if (s.includes("api.github.com/user")) {
        return new Response(JSON.stringify({ login: "owner" }), {
          status: 200,
          headers: { "X-OAuth-Scopes": "repo" }
        });
      }
      if (s.includes("api.resend.com/emails")) {
        if (opts.resendStatus && opts.resendStatus >= 400) {
          return new Response(JSON.stringify({ message: "Resend outage" }), {
            status: opts.resendStatus
          });
        }
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: "re_qa_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
  }

  async function makeEnv(overrides = {}) {
    return makeWorkerEnv(
      {
        resets: ["auth"],
        defaults: {
          RESEND_API_KEY: "re_test_123",
          OWNER_EMAIL: "hello@yallternativeliving.com",
          SITE_ORIGIN,
          GITHUB_REPO: "yallternative-living/yallternative-living",
          ALLOWED_ORIGIN: SITE_ORIGIN
        }
      },
      overrides
    );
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

  await test("router dispatch via worker.fetch() covers OPTIONS, /api/* normalization, 405, 403, ClientError mapping, and happy paths", async () => {
    resetSchemaMemo();
    resetAuthMemo();
    const sent = [];
    const env = await makeEnv();
    const evilOrigin = "https://evil.example";
    const prev = global.fetch;
    global.fetch = makeFetch(sent);
    try {
      for (const path of [
        "/api/product-questions",
        "/product-questions",
        "/api/fulfillment/questions",
        "/fulfillment/questions",
        "/api/fulfillment/questions/moderate",
        "/fulfillment/questions/moderate"
      ]) {
        const optRes = await worker.fetch(
          new Request(`${SITE_ORIGIN}${path}`, {
            method: "OPTIONS",
            headers: { Origin: SITE_ORIGIN }
          }),
          env,
          collectingCtx()
        );
        assert.strictEqual(optRes.status, 204, `OPTIONS ${path}`);
        assert.strictEqual(optRes.headers.get("Access-Control-Allow-Origin"), SITE_ORIGIN);
      }

      // 405 guards
      assert.strictEqual(
        (
          await worker.fetch(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions`, {
              method: "POST",
              headers: { Origin: SITE_ORIGIN }
            }),
            env,
            collectingCtx()
          )
        ).status,
        405,
        "POST /api/fulfillment/questions -> 405"
      );
      assert.strictEqual(
        (
          await worker.fetch(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
              method: "GET",
              headers: { Origin: SITE_ORIGIN }
            }),
            env,
            collectingCtx()
          )
        ).status,
        405,
        "GET /api/fulfillment/questions/moderate -> 405"
      );
      assert.strictEqual(
        (
          await worker.fetch(
            new Request(`${SITE_ORIGIN}/api/product-questions`, {
              method: "DELETE",
              headers: { Origin: SITE_ORIGIN }
            }),
            env,
            collectingCtx()
          )
        ).status,
        405,
        "DELETE /api/product-questions -> 405"
      );

      // 403 disallowed Origin guards
      assert.strictEqual(
        (
          await worker.fetch(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions`, {
              method: "GET",
              headers: { Origin: evilOrigin, Authorization: `Bearer ${ADMIN_TOKEN}` }
            }),
            env,
            collectingCtx()
          )
        ).status,
        403,
        "GET /api/fulfillment/questions disallowed Origin -> 403"
      );
      for (const path of ["/api/product-questions", "/api/fulfillment/questions/moderate"]) {
        assert.strictEqual(
          (
            await worker.fetch(
              new Request(`${SITE_ORIGIN}${path}`, {
                method: "POST",
                headers: { Origin: evilOrigin, "Content-Type": "application/json" },
                body: "{}"
              }),
              env,
              collectingCtx()
            )
          ).status,
          403,
          `POST ${path} disallowed Origin -> 403`
        );
      }

      // ClientError JSON mapping on GET and POST
      const badGet = await worker.fetch(
        new Request(`${SITE_ORIGIN}/product-questions?product=INVALID!`),
        env,
        collectingCtx()
      );
      assert.strictEqual(badGet.status, 400);
      assert.ok(typeof (await badGet.json()).error === "string");

      const badPost = await worker.fetch(
        new Request(`${SITE_ORIGIN}/product-questions`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Taylor",
            question: "short"
          })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(badPost.status, 400);
      assert.ok(typeof (await badPost.json()).error === "string");

      // Happy paths through worker.fetch() (including non-/api normalized paths)
      const createRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/product-questions`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Jordan",
            question: "Can I use this salve on dry hands every night?"
          })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(createRes.status, 201);
      const created = await createRes.json();

      const adminGet = await worker.fetch(
        new Request(`${SITE_ORIGIN}/fulfillment/questions`, {
          method: "GET",
          headers: { Origin: SITE_ORIGIN, Authorization: `Bearer ${ADMIN_TOKEN}` }
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(adminGet.status, 200);
      assert.strictEqual((await adminGet.json()).questions.length, 1);

      const modRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/fulfillment/questions/moderate`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            Authorization: `Bearer ${ADMIN_TOKEN}`
          },
          body: JSON.stringify({
            id: created.id,
            status: "published",
            answer: "Yes, a little goes a long way."
          })
        }),
        env,
        collectingCtx()
      );
      assert.strictEqual(modRes.status, 200);
      assert.strictEqual((await modRes.json()).status, "published");

      const pubGet = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/product-questions?product=frankincense-salve`),
        env,
        collectingCtx()
      );
      assert.strictEqual(pubGet.status, 200);
      assert.strictEqual((await pubGet.json()).questions.length, 1);
    } finally {
      global.fetch = prev;
    }
  });

  await test("POST guards: Turnstile 400, payload validation 400, IP 429, STATE_DB 503, unknown product 404", async () => {
    resetSchemaMemo();
    const prev = global.fetch;

    // Turnstile failure -> 400
    const tsEnv = await makeEnv({ TURNSTILE_SECRET_KEY: "ts_test_secret" });
    global.fetch = makeFetch([], {
      turnstile: { success: false, "error-codes": ["invalid-input-response"] }
    });
    try {
      const tsRes = await worker.fetch(
        new Request(`${SITE_ORIGIN}/api/product-questions`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            "CF-Connecting-IP": nextIp()
          },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Taylor",
            question: "Is this safe for sensitive dry skin?",
            "cf-turnstile-response": "bad-token"
          })
        }),
        tsEnv,
        collectingCtx()
      );
      assert.strictEqual(tsRes.status, 400, "failed Turnstile -> 400");
    } finally {
      global.fetch = prev;
    }

    // Payload validation branches -> 400
    const env = await makeEnv();
    global.fetch = makeFetch([]);
    try {
      const invalidCases = [
        {
          name: "invalid productId",
          body: { productId: "BAD ID!", askerName: "A", question: "Valid question here?" }
        },
        {
          name: "blank name",
          body: {
            productId: "frankincense-salve",
            askerName: "   ",
            question: "Valid question here?"
          }
        },
        {
          name: "invalid email",
          body: {
            productId: "frankincense-salve",
            askerName: "A",
            askerEmail: "not-an-email",
            question: "Valid question here?"
          }
        },
        {
          name: "short question",
          body: { productId: "frankincense-salve", askerName: "A", question: "Too short" }
        },
        {
          name: "long question",
          body: { productId: "frankincense-salve", askerName: "A", question: "x".repeat(801) }
        }
      ];
      for (const tc of invalidCases) {
        await assert.rejects(
          () =>
            handleProductQuestionPost(
              new Request(`${SITE_ORIGIN}/api/product-questions`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
                body: JSON.stringify(tc.body)
              }),
              env,
              SITE_ORIGIN,
              null
            ),
          (err) => err.status === 400,
          `${tc.name} -> 400`
        );
      }

      // IP rate-limit -> 429 on request #limit+1
      const limitedIp = nextIp();
      for (let i = 0; i < PRODUCT_QUESTION_IP_LIMIT.limit; i++) {
        const res = await handleProductQuestionPost(
          new Request(`${SITE_ORIGIN}/api/product-questions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "CF-Connecting-IP": limitedIp },
            body: JSON.stringify({
              productId: "frankincense-salve",
              askerName: "Rate Tester",
              question: `Checking rate limit number ${i + 1}?`
            })
          }),
          env,
          SITE_ORIGIN,
          null
        );
        assert.strictEqual(res.status, 201, `IP request ${i + 1} allowed`);
      }
      const res429 = await handleProductQuestionPost(
        new Request(`${SITE_ORIGIN}/api/product-questions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": limitedIp },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Rate Tester",
            question: "This request should be rate limited."
          })
        }),
        env,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(res429.status, 429, "IP limit exceeded -> 429");

      // Missing STATE_DB -> 503
      const noDbEnv = await makeEnv({ STATE_DB: undefined });
      const res503 = await handleProductQuestionPost(
        new Request(`${SITE_ORIGIN}/api/product-questions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
          body: JSON.stringify({
            productId: "frankincense-salve",
            askerName: "Taylor",
            question: "Will this work with no database?"
          })
        }),
        noDbEnv,
        SITE_ORIGIN,
        null
      );
      assert.strictEqual(res503.status, 503, "missing STATE_DB -> 503");

      // Unknown product -> 404
      await assert.rejects(
        () =>
          handleProductQuestionPost(
            new Request(`${SITE_ORIGIN}/api/product-questions`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
              body: JSON.stringify({
                productId: "no-such-salve",
                askerName: "Taylor",
                question: "Is this missing product available?"
              })
            }),
            env,
            SITE_ORIGIN,
            null
          ),
        (err) => err.status === 404,
        "unknown product -> 404"
      );
    } finally {
      global.fetch = prev;
    }
  });

  await test("admin auth 401/403, ?status= filtering, rejected moderation, suppressed email, and Resend fallback", async () => {
    resetSchemaMemo();
    resetAuthMemo();
    const sent = [];
    const env = await makeEnv();
    const prev = global.fetch;
    global.fetch = makeFetch(sent, { readonlyToken: READONLY_TOKEN });
    try {
      // Missing token -> 401 on GET and moderate
      assert.strictEqual(
        (
          await handleAdminQuestionsGet(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions`),
            env,
            SITE_ORIGIN
          )
        ).status,
        401
      );
      assert.strictEqual(
        (
          await handleAdminQuestionModerate(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: "qa_missing", status: "published" })
            }),
            env,
            SITE_ORIGIN
          )
        ).status,
        401
      );

      // Read-only GitHub token (push: false) -> 403
      resetAuthMemo();
      assert.strictEqual(
        (
          await handleAdminQuestionsGet(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions`, {
              headers: { Authorization: `Bearer ${READONLY_TOKEN}` }
            }),
            env,
            SITE_ORIGIN
          )
        ).status,
        403
      );
      resetAuthMemo();
      assert.strictEqual(
        (
          await handleAdminQuestionModerate(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${READONLY_TOKEN}`
              },
              body: JSON.stringify({ id: "qa_missing", status: "published" })
            }),
            env,
            SITE_ORIGIN
          )
        ).status,
        403
      );

      // Seed 3 questions: one to reject, one suppressed, one for Resend outage
      const createQ = async (askerEmail, question) => {
        const res = await handleProductQuestionPost(
          new Request(`${SITE_ORIGIN}/api/product-questions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
            body: JSON.stringify({
              productId: "frankincense-salve",
              askerName: "Shopper",
              askerEmail,
              question
            })
          }),
          env,
          SITE_ORIGIN,
          null
        );
        return (await res.json()).id;
      };
      const rejectId = await createQ("reject@example.com", "Should this rejected question show?");
      const suppressId = await createQ("optout@example.com", "Will suppressed email be skipped?");
      const outageId = await createQ("outage@example.com", "What happens when Resend is down?");

      await suppressEmail(env.STATE_DB, "optout@example.com", "unsubscribe");
      resetAuthMemo();

      // Reject moderation: no email, stays hidden publicly
      const sentBeforeReject = sent.length;
      const rejRes = await handleAdminQuestionModerate(
        new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_TOKEN}` },
          body: JSON.stringify({ id: rejectId, status: "rejected", answer: "" })
        }),
        env,
        SITE_ORIGIN
      );
      const rejData = await rejRes.json();
      assert.strictEqual(rejRes.status, 200);
      assert.strictEqual(rejData.status, "rejected");
      assert.strictEqual(rejData.notified, false);
      assert.strictEqual(sent.length, sentBeforeReject, "rejected moderation sends no email");

      // Suppressed recipient: publishes without sending email
      const sentBeforeSuppress = sent.length;
      const supRes = await handleAdminQuestionModerate(
        new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_TOKEN}` },
          body: JSON.stringify({
            id: suppressId,
            status: "published",
            answer: "Suppressed emails are skipped."
          })
        }),
        env,
        SITE_ORIGIN
      );
      const supData = await supRes.json();
      assert.strictEqual(supRes.status, 200);
      assert.strictEqual(supData.status, "published");
      assert.strictEqual(supData.notified, false);
      assert.strictEqual(sent.length, sentBeforeSuppress, "suppressed email must not be sent");

      // ?status= filtering
      for (const expectedStatus of ["pending", "published", "rejected"]) {
        const list = await (
          await handleAdminQuestionsGet(
            new Request(`${SITE_ORIGIN}/api/fulfillment/questions?status=${expectedStatus}`, {
              headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }
            }),
            env,
            SITE_ORIGIN
          )
        ).json();
        assert.strictEqual(list.questions.length, 1, `?status=${expectedStatus} returns 1 row`);
        assert.strictEqual(list.questions[0].status, expectedStatus);
      }

      // Public GET shows only published (not rejected or pending)
      const pub = await (
        await handleProductQuestionsGet(
          new Request(`${SITE_ORIGIN}/api/product-questions?product=frankincense-salve`),
          env,
          SITE_ORIGIN
        )
      ).json();
      assert.strictEqual(pub.questions.length, 1);
      assert.strictEqual(pub.questions[0].id, suppressId);

      // Resend failure -> returns 200 with notified: false
      global.fetch = makeFetch(sent, { resendStatus: 500 });
      const failRes = await handleAdminQuestionModerate(
        new Request(`${SITE_ORIGIN}/api/fulfillment/questions/moderate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ADMIN_TOKEN}` },
          body: JSON.stringify({
            id: outageId,
            status: "published",
            answer: "Still publishes even when email fails."
          })
        }),
        env,
        SITE_ORIGIN
      );
      const failData = await failRes.json();
      assert.strictEqual(failRes.status, 200);
      assert.strictEqual(failData.status, "published");
      assert.strictEqual(failData.notified, false);
    } finally {
      global.fetch = prev;
    }
  });

  console.log(`\nworker-product-questions.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

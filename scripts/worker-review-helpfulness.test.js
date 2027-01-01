/**
 * @fileoverview Unit tests for workers/routes/review-helpfulness.js mounted on
 * workers/checkout.js (GET/POST /api/reviews/helpfulness).
 */

const assert = require("assert");
const { makeMemoryD1 } = require("./lib/d1-emulator.js");

let passed = 0;
let failed = 0;

function ok(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  FAIL:", msg);
  }
}

function eq(actual, expected, msg) {
  try {
    assert.deepStrictEqual(actual, expected);
    passed++;
  } catch (_err) {
    failed++;
    console.error(
      `  FAIL: ${msg}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`
    );
  }
}

function makeRateLimiter(limitOverride) {
  const counts = new Map();
  return {
    idFromName(name) {
      return name;
    },
    get(id) {
      return {
        async fetch(_url, init) {
          const body = JSON.parse((init && init.body) || "{}");
          const max = limitOverride || body.limit;
          const next = (counts.get(id) || 0) + 1;
          counts.set(id, next);
          return new Response(JSON.stringify({ success: next <= max, count: next }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
      };
    }
  };
}

function makeReq(path, { method = "GET", body = null, ip = "198.51.100.21" } = {}) {
  const headers = {
    Origin: "https://yallternativeliving.com",
    Accept: "application/json",
    "CF-Connecting-IP": ip
  };
  if (body !== null) headers["Content-Type"] = "application/json";
  return new Request(`https://yallternativeliving.com${path}`, {
    method,
    headers,
    ...(body !== null ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  });
}

async function run() {
  const { default: worker } = await import("../workers/storefront-api/index.js");
  const { resetSchemaMemo } = await import("../workers/state/migrations.js");
  const { applyMigrations } = await import("../workers/migrations-runner.js");
  const { hashVoter } = await import("../workers/routes/review-helpfulness.js");
  const { sha256Hex } = await import("../workers/state/crypto.js");

  const reviewsFixture = {
    reviews: [
      { id: "rev-frankincense-cassie", productId: "frankincense-salve" },
      { id: "rev-tallow-balm-kate", productId: "whipped-tallow-balm" },
      { id: "rev-rate-test", productId: "frankincense-salve" }
    ]
  };
  let reviewsFetchMode = "ok";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.endsWith("/assets/data/site-reviews.json")) {
      if (reviewsFetchMode === "error") {
        return new Response("upstream down", { status: 502 });
      }
      return new Response(JSON.stringify(reviewsFixture), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    throw new Error(`Unexpected fetch in worker-review-helpfulness.test.js: ${url}`);
  };

  try {
    resetSchemaMemo();
    const db = makeMemoryD1();
    await applyMigrations(db);
    const env = {
      STATE_DB: db,
      SITE_ORIGIN: "https://yallternativeliving.com",
      MAGIC_LINK_SECRET: "test-magic-link-secret",
      RATE_LIMIT_COUNTER: makeRateLimiter()
    };

    // 1. Empty GET returns ok:true, empty counts and voted, private no-store cache
    {
      const res = await worker.fetch(
        makeReq("/api/reviews/helpfulness?productId=frankincense-salve"),
        env
      );
      eq(res.status, 200, "GET /api/reviews/helpfulness returns 200");
      eq(
        res.headers.get("Cache-Control"),
        "no-store",
        "GET /api/reviews/helpfulness sets Cache-Control: no-store"
      );
      const data = await res.json();
      eq(data, { ok: true, counts: {}, voted: [] }, "empty table returns empty counts and voted");
    }

    // 2. POST toggles vote on, then second POST from same IP toggles off
    {
      const resOn = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "frankincense-salve" },
          ip: "198.51.100.21"
        }),
        env
      );
      eq(resOn.status, 200, "POST toggle on returns 200");
      const dataOn = await resOn.json();
      eq(
        dataOn,
        { ok: true, reviewId: "rev-frankincense-cassie", voted: true, count: 1 },
        "first vote returns voted:true, count:1"
      );

      const resOff = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "frankincense-salve" },
          ip: "198.51.100.21"
        }),
        env
      );
      eq(resOff.status, 200, "POST toggle off returns 200");
      const dataOff = await resOff.json();
      eq(
        dataOff,
        { ok: true, reviewId: "rev-frankincense-cassie", voted: false, count: 0 },
        "second vote from same IP removes vote and returns count:0"
      );
    }

    // 3. Multiple voters aggregate counts; productId filtering and unfiltered GET work; no raw IP stored
    {
      await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "frankincense-salve" },
          ip: "203.0.113.5"
        }),
        env
      );
      await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "frankincense-salve" },
          ip: "203.0.113.6"
        }),
        env
      );
      await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-tallow-balm-kate", productId: "whipped-tallow-balm" },
          ip: "203.0.113.5"
        }),
        env
      );

      const filteredRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness?productId=frankincense-salve", { ip: "203.0.113.5" }),
        env
      );
      const filteredData = await filteredRes.json();
      eq(
        filteredData,
        {
          ok: true,
          counts: { "rev-frankincense-cassie": 2 },
          voted: ["rev-frankincense-cassie"]
        },
        "filtered GET returns only matching product counts and current voter's voted list"
      );

      const allRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", { ip: "203.0.113.6" }),
        env
      );
      const allData = await allRes.json();
      eq(
        allData,
        {
          ok: true,
          counts: { "rev-frankincense-cassie": 2, "rev-tallow-balm-kate": 1 },
          voted: ["rev-frankincense-cassie"]
        },
        "unfiltered GET aggregates across products and scopes voted[] to requesting voter"
      );

      const rows = await db.prepare("SELECT voter_hash FROM review_votes").all();
      ok(rows.results.length === 3, "three rows persisted in review_votes");
      ok(
        rows.results.every(
          (r) =>
            typeof r.voter_hash === "string" &&
            /^[a-f0-9]{32}$/.test(r.voter_hash) &&
            !r.voter_hash.includes("203.0.113")
        ),
        "voter_hash stores salted SHA-256 hex digests and never raw IP addresses"
      );
    }

    // 4. Input validation rejects malformed reviewId, productId, and invalid JSON
    {
      const badReview = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "../etc/passwd", productId: "frankincense-salve" }
        }),
        env
      );
      eq(badReview.status, 400, "malformed reviewId returns 400");

      const badProdPost = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "BAD PROD!" }
        }),
        env
      );
      eq(badProdPost.status, 400, "malformed productId on POST returns 400");

      const badProdGet = await worker.fetch(
        makeReq("/api/reviews/helpfulness?productId=../bad"),
        env
      );
      eq(badProdGet.status, 400, "malformed productId on GET returns 400");

      const badJson = await worker.fetch(
        makeReq("/api/reviews/helpfulness", { method: "POST", body: "{not-json" }),
        env
      );
      eq(badJson.status, 400, "invalid JSON body returns 400");
    }

    // 5. Rate limiter enforces 429 on POST
    {
      const limitedEnv = { ...env, RATE_LIMIT_COUNTER: makeRateLimiter(1) };
      const first = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-rate-test", productId: "frankincense-salve" },
          ip: "198.51.100.99"
        }),
        limitedEnv
      );
      eq(first.status, 200, "first vote within rate limit succeeds");
      const second = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-rate-test", productId: "frankincense-salve" },
          ip: "198.51.100.99"
        }),
        limitedEnv
      );
      eq(second.status, 429, "second vote over rate limit returns 429");
    }

    // 6. Missing STATE_DB returns 503 cleanly
    {
      const noDbEnv = { ...env, STATE_DB: undefined };
      const res = await worker.fetch(makeReq("/api/reviews/helpfulness"), noDbEnv);
      eq(res.status, 503, "GET without STATE_DB returns 503");
      const postRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie" }
        }),
        noDbEnv
      );
      eq(postRes.status, 503, "POST without STATE_DB returns 503");
    }

    // 7. Missing voter salt returns 503 (no hardcoded fallback)
    {
      const noSaltEnv = { ...env, MAGIC_LINK_SECRET: undefined, REVIEW_VOTE_SALT: undefined };
      const getRes = await worker.fetch(makeReq("/api/reviews/helpfulness"), noSaltEnv);
      eq(getRes.status, 503, "GET without REVIEW_VOTE_SALT or MAGIC_LINK_SECRET returns 503");
      const postRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie" }
        }),
        noSaltEnv
      );
      eq(postRes.status, 503, "POST without REVIEW_VOTE_SALT or MAGIC_LINK_SECRET returns 503");
      let threw = false;
      try {
        await hashVoter(noSaltEnv, "203.0.113.5");
      } catch (_err) {
        threw = true;
      }
      ok(threw, "hashVoter throws when no salt secret is configured");
    }

    // 8. Voter hash is domain-separated from MoCRA adverse_events.ip_hash
    {
      const sampleIp = "203.0.113.42";
      const adverseHash = (await sha256Hex(`${env.MAGIC_LINK_SECRET}:${sampleIp}`)).slice(0, 32);
      const voterHash = await hashVoter(env, sampleIp);
      ok(
        voterHash !== adverseHash,
        "hashVoter is domain-separated from adverse_events.ip_hash format"
      );
      eq(
        voterHash,
        (await sha256Hex(`review-vote:v1:${env.MAGIC_LINK_SECRET}:${sampleIp}`)).slice(0, 32),
        "hashVoter uses review-vote:v1 domain prefix"
      );
      const dedicatedEnv = { ...env, REVIEW_VOTE_SALT: "dedicated-review-vote-salt" };
      eq(
        await hashVoter(dedicatedEnv, sampleIp),
        (await sha256Hex(`review-vote:v1:dedicated-review-vote-salt:${sampleIp}`)).slice(0, 32),
        "hashVoter prefers REVIEW_VOTE_SALT over MAGIC_LINK_SECRET"
      );
    }

    // 9. Unknown reviewId rejected without inserting into D1; unreachable reviews JSON fails closed (503)
    {
      const before = await db.prepare("SELECT COUNT(*) AS c FROM review_votes").first();
      const missingRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "does-not-exist-anywhere", productId: "frankincense-salve" },
          ip: "203.0.113.77"
        }),
        env
      );
      eq(missingRes.status, 404, "unknown reviewId returns 404");
      const after = await db.prepare("SELECT COUNT(*) AS c FROM review_votes").first();
      eq(after.c, before.c, "unknown reviewId inserts no row into D1");

      reviewsFetchMode = "error";
      const downRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-frankincense-cassie", productId: "frankincense-salve" },
          ip: "203.0.113.78"
        }),
        env
      );
      eq(downRes.status, 503, "unreachable site-reviews.json returns 503");
      const afterDown = await db.prepare("SELECT COUNT(*) AS c FROM review_votes").first();
      eq(afterDown.c, before.c, "unreachable site-reviews.json inserts no row into D1");
      reviewsFetchMode = "ok";
    }

    // 10. Spoofed productId on POST is overridden by the server's site-reviews.json record
    {
      const spoofRes = await worker.fetch(
        makeReq("/api/reviews/helpfulness", {
          method: "POST",
          body: { reviewId: "rev-tallow-balm-kate", productId: "frankincense-salve" },
          ip: "203.0.113.88"
        }),
        env
      );
      eq(spoofRes.status, 200, "POST with mismatched body productId still toggles matched review");
      const stored = await db
        .prepare("SELECT product_id FROM review_votes WHERE review_id = ? AND voter_hash = ?")
        .bind("rev-tallow-balm-kate", await hashVoter(env, "203.0.113.88"))
        .first();
      eq(
        stored && stored.product_id,
        "whipped-tallow-balm",
        "server stores canonical product_id from site-reviews.json, ignoring spoofed body productId"
      );
    }

    // 11. M10: unfiltered GET groups before LIMIT so >500 raw vote rows are never truncated
    {
      const stmts = [];
      for (let i = 0; i < 510; i++) {
        stmts.push(
          db
            .prepare(
              "INSERT INTO review_votes (review_id, product_id, voter_hash, created_at) VALUES (?, ?, ?, ?)"
            )
            .bind("rev-bulk-m10", "frankincense-salve", `voter_${i}`, Date.now())
        );
      }
      await db.batch(stmts);
      const res = await worker.fetch(makeReq("/api/reviews/helpfulness"), env);
      eq(res.status, 200, "M10: unfiltered GET with >500 votes returns 200");
      const data = await res.json();
      eq(
        data.counts && data.counts["rev-bulk-m10"],
        510,
        "M10: GROUP BY runs before LIMIT so all 510 votes are counted"
      );
    }

    console.log(`\nworker-review-helpfulness.test.js: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

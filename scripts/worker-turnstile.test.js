/**
 * @fileoverview Unit tests for canonical Cloudflare Turnstile verification
 * (workers/routes/turnstile.js) and all 6 protected storefront endpoints:
 *   - POST /api/contact              (action: "contact")
 *   - POST /api/review               (action: "review")
 *   - POST /api/restock              (action: "restock_alert")
 *   - POST /api/market-alerts        (action: "market_alert")
 *   - POST /api/orders/request-link  (action: "order_link")
 *   - POST /api/orders/request-code  (action: "order_code")
 *
 * Run: node scripts/worker-turnstile.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { makeMemoryD1 } = require("./lib/d1-emulator.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function ok(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(actual)}`
    );
  }
}

async function run() {
  const tsMod = await import("../workers/routes/turnstile.js");
  const { handleContact, handleReview } = await import("../workers/routes/contact.js");
  const { handleRestock } = await import("../workers/routes/restock.js");
  const { handleMarketAlerts } = await import("../workers/routes/market-alerts.js");
  const { handleOrdersRequestCode, handleOrdersRequestLink } =
    await import("../workers/routes/orders.js");

  console.log("--- 1. Static configuration & CSP invariants ---");
  {
    const TURNSTILE_SITEKEY_RE = /^(?:0x4|[1-3]x)[A-Za-z0-9_-]{16,64}$/;
    const content = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    const liveSiteKey = content.site && content.site.turnstileSiteKey;
    ok(
      typeof liveSiteKey === "string" &&
        (liveSiteKey === "" || TURNSTILE_SITEKEY_RE.test(liveSiteKey)),
      "assets/data/content.json turnstileSiteKey is empty or a valid Cloudflare Turnstile sitekey"
    );

    const fixtureContent = JSON.parse(
      fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/content.json"), "utf8")
    );
    const fixtureSiteKey = fixtureContent.site && fixtureContent.site.turnstileSiteKey;
    ok(
      typeof fixtureSiteKey === "string" && TURNSTILE_SITEKEY_RE.test(fixtureSiteKey),
      "scripts/fixtures/catalog/content.json carries a valid non-empty Turnstile sitekey"
    );

    const wranglerToml = fs.readFileSync(path.join(ROOT, "workers/wrangler.toml"), "utf8");
    const prodMatch = wranglerToml.match(/^TURNSTILE_HOSTNAMES\s*=\s*"([^"]+)"/m);
    ok(Boolean(prodMatch), "workers/wrangler.toml sets production TURNSTILE_HOSTNAMES");
    if (prodMatch) {
      const hosts = prodMatch[1].split(",").map((s) => s.trim());
      ok(hosts.includes("yallternativeliving.com"), "production hostnames include apex domain");
      ok(hosts.includes("www.yallternativeliving.com"), "production hostnames include www domain");
      ok(
        !hosts.includes("localhost") && !hosts.includes("127.0.0.1"),
        "production TURNSTILE_HOSTNAMES never includes localhost or 127.0.0.1"
      );
    }
  }

  console.log("--- 2. Canonical verifyTurnstileToken checks ---");
  {
    const req = new Request("https://yallternativeliving.com/api/contact", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.42" }
    });

    // Unset secret skips cleanly
    const skipped = await tsMod.verifyTurnstileToken({
      request: req,
      env: { SITE_ORIGIN: "https://yallternativeliving.com" },
      token: "",
      expectedAction: "contact"
    });
    eq(skipped.ok, true, "skips cleanly when TURNSTILE_SECRET_KEY is unset");
    eq(skipped.skipped, true, "marks skipped: true when unset");

    const env = {
      TURNSTILE_SECRET_KEY: "test_secret_value",
      TURNSTILE_HOSTNAMES: "yallternativeliving.com,www.yallternativeliving.com"
    };

    // Missing & oversized tokens fail closed before hitting fetch
    const origFetch = global.fetch;
    let fetchCount = 0;
    let lastBody = "";
    let mockOutcome = {
      status: 200,
      json: { success: true, action: "contact", hostname: "yallternativeliving.com" }
    };
    global.fetch = async (url, opts) => {
      fetchCount++;
      lastBody = String((opts && opts.body) || "");
      if (mockOutcome.throwErr) throw new Error(mockOutcome.throwErr);
      return {
        ok: mockOutcome.status >= 200 && mockOutcome.status < 300,
        status: mockOutcome.status,
        json: async () => mockOutcome.json
      };
    };

    try {
      const missing = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "   ",
        expectedAction: "contact"
      });
      eq(missing.ok, false, "rejects blank token");
      eq(missing.reason, "missing_token", "reports missing_token");
      eq(fetchCount, 0, "does not call siteverify for blank token");

      const huge = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "x".repeat(2049),
        expectedAction: "contact"
      });
      eq(huge.ok, false, "rejects token > 2048 chars");
      eq(fetchCount, 0, "does not call siteverify for oversized token");

      // Valid token passes & forwards secret, response, remoteip
      const valid = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "fresh-valid-token",
        expectedAction: "contact"
      });
      eq(valid.ok, true, "accepts valid token with matching action & hostname");
      eq(valid.skipped, false, "marks skipped: false when verified");
      ok(lastBody.includes("secret=test_secret_value"), "sends secret in form-urlencoded body");
      ok(lastBody.includes("response=fresh-valid-token"), "sends token in form-urlencoded body");
      ok(lastBody.includes("remoteip=198.51.100.42"), "forwards remoteip");

      // Action mismatch rejected
      mockOutcome = {
        status: 200,
        json: { success: true, action: "review", hostname: "yallternativeliving.com" }
      };
      const badAction = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "wrong-action-token",
        expectedAction: "contact"
      });
      eq(badAction.ok, false, "rejects mismatched action");
      eq(badAction.reason, "action_mismatch", "reports action_mismatch");

      // Hostname mismatch rejected (including localhost in production!)
      mockOutcome = {
        status: 200,
        json: { success: true, action: "contact", hostname: "localhost" }
      };
      const badHost = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "localhost-token",
        expectedAction: "contact"
      });
      eq(badHost.ok, false, "rejects localhost hostname in production");
      eq(badHost.reason, "hostname_mismatch", "reports hostname_mismatch");

      // Replay token rejected (timeout-or-duplicate)
      mockOutcome = {
        status: 200,
        json: { success: false, "error-codes": ["timeout-or-duplicate"] }
      };
      const replay = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "replayed-token",
        expectedAction: "contact"
      });
      eq(replay.ok, false, "rejects replayed token");
      eq(replay.reason, "failed", "reports failed on replay");

      // Network failure fails closed with 503
      mockOutcome = { throwErr: "timeout" };
      const outage = await tsMod.verifyTurnstileToken({
        request: req,
        env,
        token: "some-token",
        expectedAction: "contact"
      });
      eq(outage.ok, false, "fails closed when siteverify throws");
      eq(outage.status, 503, "returns 503 on outage");
    } finally {
      global.fetch = origFetch;
    }
  }

  console.log("--- 3. End-to-end gating across all 6 protected Worker routes ---");
  {
    const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
    resetSchemaMemo();
    const db = makeMemoryD1();
    await applyMigrations(db);
    const env = {
      STATE_DB: db,
      RESEND_API_KEY: "re_test_key",
      MAGIC_LINK_SECRET: "a".repeat(64),
      SITE_ORIGIN: "https://yallternativeliving.com",
      TURNSTILE_SECRET_KEY: "ts_live_test_secret",
      TURNSTILE_HOSTNAMES: "yallternativeliving.com,www.yallternativeliving.com"
    };
    const origin = "https://yallternativeliving.com";

    const origFetch = global.fetch;
    const usedTokens = new Set();
    let resendSends = 0;
    let turnstileUnavailable = false;

    global.fetch = async (url, opts) => {
      const u = String(url);
      if (u === tsMod.TURNSTILE_SITEVERIFY_URL) {
        if (turnstileUnavailable) {
          throw new Error("siteverify outage");
        }
        const params = new URLSearchParams(String(opts && opts.body));
        const tok = params.get("response") || "";
        // Tokens formatted as "host:<hostname>:<action>:<id>" test hostname mismatches.
        const hostMatch = /^host:([a-z0-9.-]+):([a-z_]+):([a-z0-9]+)$/.exec(tok);
        if (hostMatch) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              action: hostMatch[2],
              hostname: hostMatch[1]
            })
          };
        }
        // Tokens formatted as "ok:<action>:<id>" succeed once and fail on replay.
        const m = /^ok:([a-z_]+):([a-z0-9]+)$/.exec(tok);
        if (!m) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: false, "error-codes": ["invalid-input-response"] })
          };
        }
        if (usedTokens.has(tok)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: false, "error-codes": ["timeout-or-duplicate"] })
          };
        }
        usedTokens.add(tok);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            action: m[1],
            hostname: "yallternativeliving.com"
          })
        };
      }
      if (u.includes("api.resend.com/emails")) {
        resendSends++;
        return { ok: true, status: 200, json: async () => ({ id: "email_ok" }) };
      }
      if (u.includes("content.json")) {
        return {
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => ({ site: { enableOrderHistory: true } })
        };
      }
      if (u.includes("products.json")) {
        return {
          ok: true,
          status: 200,
          clone: () => ({ body: null }),
          json: async () => ({
            products: [{ id: "sleep-salve", name: "Sleep Salve", stock: 0, inStock: false }],
            bundles: [],
            sales: []
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    try {
      // 1. Contact: valid once -> 200; replay -> 400; wrong action -> 400
      const contactReq = (tok) =>
        new Request(`${origin}/api/contact`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            name: "Alex",
            _replyto: "alex@example.com",
            message: "Hello from Landrum",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleContact(contactReq("ok:contact:1"), env, origin)).status,
        200,
        "/api/contact accepts valid token"
      );
      eq(
        (await handleContact(contactReq("ok:contact:1"), env, origin)).status,
        400,
        "/api/contact rejects replayed token"
      );
      eq(
        (await handleContact(contactReq("ok:review:2"), env, origin)).status,
        400,
        "/api/contact rejects review action token"
      );

      // 2. Review: valid once -> 200; wrong action -> 400
      const reviewReq = (tok) =>
        new Request(`${origin}/api/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            name: "Sam",
            product: "Sleep Salve",
            rating: "5",
            review: "Smells amazing",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleReview(reviewReq("ok:review:3"), env, origin)).status,
        200,
        "/api/review accepts valid review token"
      );
      eq(
        (await handleReview(reviewReq("ok:contact:4"), env, origin)).status,
        400,
        "/api/review rejects contact action token"
      );

      // 3. Restock alert: valid once -> 200; replay -> 403
      const restockReq = (tok) =>
        new Request(`${origin}/api/restock`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            email: "restock@example.com",
            product_id: "sleep-salve",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleRestock(restockReq("ok:restock_alert:5"), env, origin)).status,
        200,
        "/api/restock accepts valid restock_alert token"
      );
      eq(
        (await handleRestock(restockReq("ok:restock_alert:5"), env, origin)).status,
        403,
        "/api/restock rejects replayed token"
      );

      // 4. Market alerts: valid once -> 200; replay -> 403
      const marketReq = (tok) =>
        new Request(`${origin}/api/market-alerts`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            email: "market@example.com",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleMarketAlerts(marketReq("ok:market_alert:6"), env, origin)).status,
        200,
        "/api/market-alerts accepts valid market_alert token"
      );
      eq(
        (await handleMarketAlerts(marketReq("ok:market_alert:6"), env, origin)).status,
        403,
        "/api/market-alerts rejects replayed token"
      );

      // 5. Order history link: valid once -> 200; replay -> 403
      const ordersReq = (tok) =>
        new Request(`${origin}/api/orders/request-link`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            email: "buyer@example.com",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleOrdersRequestLink(ordersReq("ok:order_link:7"), env, origin, null)).status,
        200,
        "/api/orders/request-link accepts valid order_link token"
      );
      eq(
        (await handleOrdersRequestLink(ordersReq("ok:order_link:7"), env, origin, null)).status,
        403,
        "/api/orders/request-link rejects replayed token"
      );

      // 6. Order 6-digit sign-in code: missing, wrong action, wrong host, outage, valid, replay
      const ordersCodeReq = (tok, ip) =>
        new Request(`${origin}/api/orders/request-code`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "CF-Connecting-IP": ip
          },
          body: JSON.stringify({
            email: "buyer@example.com",
            "cf-turnstile-response": tok
          })
        });
      eq(
        (await handleOrdersRequestCode(ordersCodeReq("", "198.51.100.101"), env, origin, null))
          .status,
        403,
        "/api/orders/request-code rejects missing token"
      );
      eq(
        (
          await handleOrdersRequestCode(
            ordersCodeReq("ok:order_link:8", "198.51.100.102"),
            env,
            origin,
            null
          )
        ).status,
        403,
        "/api/orders/request-code rejects mismatched action token"
      );
      eq(
        (
          await handleOrdersRequestCode(
            ordersCodeReq("host:localhost:order_code:9", "198.51.100.103"),
            env,
            origin,
            null
          )
        ).status,
        403,
        "/api/orders/request-code rejects mismatched hostname"
      );
      turnstileUnavailable = true;
      eq(
        (
          await handleOrdersRequestCode(
            ordersCodeReq("ok:order_code:10", "198.51.100.104"),
            env,
            origin,
            null
          )
        ).status,
        503,
        "/api/orders/request-code returns 503 when Turnstile is unavailable"
      );
      turnstileUnavailable = false;
      eq(
        (
          await handleOrdersRequestCode(
            ordersCodeReq("ok:order_code:11", "198.51.100.105"),
            env,
            origin,
            null
          )
        ).status,
        200,
        "/api/orders/request-code accepts valid order_code token"
      );
      eq(
        (
          await handleOrdersRequestCode(
            ordersCodeReq("ok:order_code:11", "198.51.100.106"),
            env,
            origin,
            null
          )
        ).status,
        403,
        "/api/orders/request-code rejects replayed order_code token"
      );
      ok(resendSends > 0, "legitimate requests still deliver through existing handlers");
    } finally {
      global.fetch = origFetch;
    }
  }

  console.log(`\nworker-turnstile.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

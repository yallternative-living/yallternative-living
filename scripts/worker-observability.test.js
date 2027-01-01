/**
 * @fileoverview Unit tests for Cloudflare Worker observability, live edge feeds,
 * embedded checkout mode, and admin fulfillment/inventory expansion:
 *   - workers/wrangler.toml           ([observability], logs, traces, staging)
 *   - workers/routes/health.js        (GET /api/health, /health)
 *   - workers/routes/client-report.js (POST /api/client-report, PII scrub, guards)
 *   - workers/routes/live-feeds.js    (GET /api/catalog.json, /api/merchant-feed.xml)
 *   - workers/checkout.js             (uiMode=embedded, router wiring)
 *   - workers/routes/fulfillment.js   (GET /api/fulfillment/orders?scope=...,
 *                                      GET/POST /api/fulfillment/inventory)
 *
 * Driven through the REAL entrypoint (`workers/checkout.js`) with an in-memory
 * SQLite D1 emulator and Durable Object namespaces (no wrangler, no network).
 *
 * Run: node scripts/worker-observability.test.js
 */

const fs = require("fs");
const path = require("path");
const {
  collectingCtx,
  createIpGenerator,
  createWorkerEnvFactory
} = require("./lib/worker-test-env.js");

const ROOT = path.join(__dirname, "..");
const SITE = "https://yallternativeliving.com";

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

const freshIp = createIpGenerator("198.51.100");

const SAMPLE_CATALOG = {
  products: [
    {
      id: "frankincense-salve",
      name: "Y'all Heal Now & Miracle Salve",
      category: "salves",
      price: 20,
      stock: 10,
      inStock: true,
      image: "assets/img/frankincense-salve.jpg",
      images: ["assets/img/frankincense-salve-alt1.jpg"],
      blurb: "Small-batch beeswax & calendula salve.",
      ingredients: ["Beeswax", "Shea Butter", "Calendula"],
      scent: "Herbal & Woodsy",
      variants: {
        name: "Size",
        options: [
          { label: "2 oz", priceDelta: 0 },
          { label: "1 oz", priceDelta: -6 }
        ]
      }
    },
    {
      id: "tank-top",
      name: "Y'allternative Tank Top",
      category: "apparel",
      price: 30,
      stock: 5,
      inStock: true,
      image: "assets/img/tank-top.jpg",
      blurb: "Soft triblend racerback.",
      variants: {
        name: "Size",
        options: [
          { label: "S", priceDelta: 0, soldOut: true },
          { label: "L", priceDelta: 0 }
        ]
      }
    },
    {
      id: "coming-soon-mist",
      name: "Porch Light Mist",
      category: "ritual",
      price: 16,
      stock: 8,
      comingSoon: true,
      inStock: true,
      image: "assets/img/mist.jpg",
      blurb: "Brewing soon."
    },
    {
      id: "yallternative-gift-card",
      name: "Y'allternative Gift Card",
      category: "gift-cards",
      price: 10,
      inStock: true,
      image: "assets/img/gift-card.png",
      blurb: "Digital gift card.",
      variants: {
        name: "Amount",
        options: [{ label: "Preset $25", priceDelta: 15 }]
      }
    }
  ],
  bundles: [
    {
      id: "starter-set",
      name: "Starter Set",
      productIds: ["frankincense-salve", "tank-top"],
      price: 42,
      discountPercent: 10,
      blurb: "Salve plus tank."
    }
  ],
  categories: [
    { id: "salves", label: "Salves & Balms" },
    { id: "apparel", label: "Apparel" },
    { id: "ritual", label: "Ritual & Home" }
  ],
  sales: [],
  shop: {
    freeShippingThreshold: 40
  }
};

const makeEnv = createWorkerEnvFactory({
  resets: ["alert", "inventory", "auth"],
  defaults: {
    SITE_ORIGIN: SITE,
    STRIPE_SECRET_KEY: "sk_test_obs",
    STRIPE_WEBHOOK_SECRET: "whsec_obs_test_secret",
    RESEND_API_KEY: "re_test_obs",
    ORDER_NOTIFY_EMAIL: "orders@example.com",
    STRIPE_TAX_ENABLED: "false"
  }
});

/* ==========================================================================
   1. wrangler.toml observability configuration
   ========================================================================== */
function testWranglerObservability() {
  console.log("\n1. workers/wrangler.toml observability settings");
  const tomlPath = path.join(ROOT, "workers", "wrangler.toml");
  assert(fs.existsSync(tomlPath), "workers/wrangler.toml exists");
  const toml = fs.readFileSync(tomlPath, "utf8");

  eq(
    (toml.match(/^\[observability\]$/gm) || []).length,
    1,
    "exactly one top-level [observability] block"
  );
  assert(
    /\[observability\]\s*\nenabled = true\s*\nhead_sampling_rate = 1\b/.test(toml),
    "[observability] enables observability with head_sampling_rate = 1"
  );
  assert(
    /\[observability\.logs\]\s*\nenabled = true\s*\ninvocation_logs = true\b/.test(toml),
    "[observability.logs] enables logs and invocation_logs"
  );
  assert(
    /\[observability\.traces\]\s*\nenabled = true\s*\nhead_sampling_rate = 0\.2\b/.test(toml),
    "[observability.traces] enables traces at 0.2 sampling rate"
  );
  assert(
    /\[env\.staging\.observability\]\s*\nenabled = true\b/.test(toml),
    "[env.staging.observability] enables observability on staging"
  );
  assert(/GIFT_CARD_LEDGER/.test(toml) && /STATE_DB/.test(toml), "existing bindings intact");
}

/* ==========================================================================
   2. GET /api/health and /health
   ========================================================================== */
async function testHealthRoute() {
  console.log("\n2. GET /api/health and /health");
  const worker = (await import("../workers/storefront-api/index.js")).default;
  const ctx = collectingCtx();

  // Healthy D1 + DOs
  const env = await makeEnv();
  for (const pathname of ["/api/health", "/health"]) {
    const res = await worker.fetch(new Request(`${SITE}${pathname}`, { method: "GET" }), env, ctx);
    eq(res.status, 200, `GET ${pathname} answers 200 when D1 is healthy`);
    eq(
      res.headers.get("Cache-Control"),
      "no-store",
      `GET ${pathname} sets Cache-Control: no-store`
    );
    const body = await res.json();
    eq(body.ok, true, `GET ${pathname} ok: true`);
    eq(body.service, "yallternative-checkout", `GET ${pathname} service name`);
    eq(
      body.checks,
      {
        d1: "ok",
        d1Version: 32,
        requiredVersion: 32,
        durableObjects: true,
        botCheck: "off"
      },
      `GET ${pathname} checks (no Turnstile secret in this env: botCheck off)`
    );
    assert(
      typeof body.timestamp === "string" && !Number.isNaN(Date.parse(body.timestamp)),
      `GET ${pathname} returns valid ISO timestamp`
    );
  }

  // Unbound D1 and missing DOs
  const unboundEnv = await makeEnv({
    STATE_DB: null,
    GIFT_CARD_LEDGER: null,
    RATE_LIMIT_COUNTER: null
  });
  const unboundRes = await worker.fetch(
    new Request(`${SITE}/api/health`, { method: "GET" }),
    unboundEnv,
    ctx
  );
  eq(unboundRes.status, 200, "GET /api/health returns 200 when STATE_DB is unbound");
  const unboundBody = await unboundRes.json();
  eq(unboundBody.ok, true, "unbound STATE_DB still reports ok: true");
  eq(
    unboundBody.checks,
    { d1: "unbound", durableObjects: false, botCheck: "off" },
    "reports d1: unbound and durableObjects: false"
  );

  // The Turnstile secret is reported by presence only, never by value.
  const guardedEnv = await makeEnv({ TURNSTILE_SECRET_KEY: "0x4AAAA-not-a-real-secret" });
  const guardedRes = await worker.fetch(
    new Request(`${SITE}/api/health`, { method: "GET" }),
    guardedEnv,
    ctx
  );
  const guardedText = await guardedRes.text();
  eq(JSON.parse(guardedText).checks.botCheck, "on", "botCheck is on when the secret is set");
  assert(!guardedText.includes("0x4AAAA"), "...and the secret itself is not in the response");

  // Failing bound D1 -> 503
  const brokenDb = {
    prepare() {
      return {
        async first() {
          throw new Error("D1 connection lost");
        }
      };
    }
  };
  const brokenEnv = await makeEnv({ STATE_DB: brokenDb });
  const brokenRes = await worker.fetch(
    new Request(`${SITE}/api/health`, { method: "GET" }),
    brokenEnv,
    ctx
  );
  eq(brokenRes.status, 503, "GET /api/health returns 503 when bound STATE_DB errors");
  const brokenBody = await brokenRes.json();
  eq(brokenBody.ok, false, "failing D1 sets ok: false");
  eq(brokenBody.checks.d1, "error", "failing D1 reports checks.d1: error");

  // Schema behind D1 -> 503 + structured health_degraded log
  const behindDb = {
    prepare() {
      return {
        async first() {
          return { version: 27 };
        }
      };
    }
  };
  const loggedErrors = [];
  const origConsoleError = console.error;
  console.error = (...args) => loggedErrors.push(args.join(" "));
  try {
    const behindEnv = await makeEnv({ STATE_DB: behindDb });
    const behindRes = await worker.fetch(
      new Request(`${SITE}/api/health`, { method: "GET" }),
      behindEnv,
      ctx
    );
    eq(behindRes.status, 503, "GET /api/health returns 503 when D1 schema is behind");
    const behindBody = await behindRes.json();
    eq(behindBody.ok, false, "schema_behind sets ok: false");
    eq(behindBody.checks.d1, "schema_behind", "reports checks.d1: schema_behind");
    eq(behindBody.checks.d1Version, 27, "reports checks.d1Version");
    eq(behindBody.checks.requiredVersion, 32, "reports checks.requiredVersion");
    assert(
      loggedErrors.some((msg) => {
        try {
          const parsed = JSON.parse(msg);
          return parsed.event === "health_degraded" && parsed.d1 === "schema_behind";
        } catch {
          return false;
        }
      }),
      "schema_behind emits structured health_degraded JSON error log"
    );

    // Missing schema_version table -> 503 schema_behind (d1Version 0)
    const noTableDb = {
      prepare() {
        return {
          async first() {
            throw new Error("no such table: schema_version");
          }
        };
      }
    };
    const noTableRes = await worker.fetch(
      new Request(`${SITE}/api/health`, { method: "GET" }),
      await makeEnv({ STATE_DB: noTableDb }),
      ctx
    );
    eq(noTableRes.status, 503, "GET /api/health returns 503 when schema_version table missing");
    const noTableBody = await noTableRes.json();
    eq(noTableBody.checks.d1, "schema_behind", "missing table reports schema_behind");
    eq(noTableBody.checks.d1Version, 0, "missing table reports d1Version: 0");
  } finally {
    console.error = origConsoleError;
  }

  // HEAD supported for standard uptime probes with empty body and identical headers
  const headRes = await worker.fetch(
    new Request(`${SITE}/api/health`, { method: "HEAD" }),
    env,
    ctx
  );
  eq(headRes.status, 200, "HEAD /api/health returns 200");
  eq(headRes.headers.get("Cache-Control"), "no-store", "HEAD /api/health preserves no-store");
  eq(await headRes.text(), "", "HEAD /api/health returns an empty body");

  // POST rejected with 405
  const postRes = await worker.fetch(
    new Request(`${SITE}/api/health`, {
      method: "POST",
      headers: { Origin: SITE, "Content-Type": "application/json" },
      body: "{}"
    }),
    env,
    ctx
  );
  eq(postRes.status, 405, "POST /api/health returns 405 Method Not Allowed");
}

/* ==========================================================================
   3. POST /api/client-report
   ========================================================================== */
async function testClientReportRoute() {
  console.log("\n3. POST /api/client-report");
  const worker = (await import("../workers/storefront-api/index.js")).default;
  const env = await makeEnv();

  const logs = [];
  const origLog = console.log;
  const origFetch = global.fetch;
  const resendCalls = [];

  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("api.resend.com")) {
      resendCalls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ id: "alert_1" }) };
    }
    if (u.includes("content.json")) {
      return { ok: true, status: 200, json: async () => ({ site: {} }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  console.log = (...args) => {
    logs.push(args.join(" "));
  };

  try {
    // 3a. W3C Reporting API batch (no Origin header, application/reports+json)
    const w3cPayload = [
      {
        type: "csp-violation",
        age: 120,
        url: `${SITE}/order-status.html?session_id=cs_live_secret123#points=tok999`,
        body: {
          documentURL: `${SITE}/order-status.html?email=buyer@example.com`,
          blockedURL: "https://evil.cdn/inject.js?token=abc",
          effectiveDirective: "script-src",
          disposition: "enforce",
          statusCode: 200
        }
      },
      {
        type: "deprecation",
        url: `${SITE}/shop.html`,
        body: { id: "OldApi", message: "Deprecated for user@example.com" }
      }
    ];
    const ctx1 = collectingCtx();
    const w3cRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/reports+json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify(w3cPayload)
      }),
      env,
      ctx1
    );
    await ctx1.settle();
    eq(w3cRes.status, 204, "W3C application/reports+json batch returns 204");
    eq(logs.length, 2, "logs one structured JSON entry per W3C report");
    const firstLog = JSON.parse(logs[0]);
    eq(firstLog.event, "client_report", "structured event name is client_report");
    eq(firstLog.type, "csp-violation", "records W3C report type");
    eq(
      firstLog.url,
      `${SITE}/order-status.html`,
      "strips query string and fragment from document URL"
    );
    eq(firstLog.blockedURL, "https://evil.cdn/inject.js", "strips query string from blockedURL");
    assert(
      !logs.join("\n").includes("cs_live_secret123") &&
        !logs.join("\n").includes("buyer@example.com") &&
        !logs.join("\n").includes("user@example.com") &&
        !logs.join("\n").includes("tok999"),
      "scrubs session IDs, tokens, and emails from W3C reports"
    );
    eq(resendCalls.length, 0, "W3C reports do not trigger owner alert emails");

    // 3b. First-party web vital telemetry
    logs.length = 0;
    const ctx2 = collectingCtx();
    const vitalRes = await worker.fetch(
      new Request(`${SITE}/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          kind: "vital",
          name: "LCP",
          value: 1420,
          rating: "good",
          page: `${SITE}/shop.html?utm_source=ig`
        })
      }),
      env,
      ctx2
    );
    await ctx2.settle();
    eq(vitalRes.status, 204, "first-party vital report on /client-report returns 204");
    const vitalLog = JSON.parse(logs[0]);
    eq(vitalLog.kind, "vital", "logs kind: vital");
    eq(vitalLog.name, "LCP", "logs metric name");
    eq(vitalLog.page, `${SITE}/shop.html`, "strips query params from vital page");
    eq(resendCalls.length, 0, "vitals never trigger owner alerts");

    // 3c. Ordinary non-checkout JS error -> logged, no owner alert
    logs.length = 0;
    const ctx3 = collectingCtx();
    const nonCartErrRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          kind: "error",
          source: `${SITE}/assets/js/main.js?v=9`,
          message: "ResizeObserver loop limit exceeded for pat@example.com",
          page: `${SITE}/about.html`,
          line: 42,
          col: 7
        })
      }),
      env,
      ctx3
    );
    await ctx3.settle();
    eq(nonCartErrRes.status, 204, "non-checkout JS error returns 204");
    assert(
      logs[0].includes("[redacted-email]") && !logs[0].includes("pat@example.com"),
      "scrubs emails from JS error messages"
    );
    eq(resendCalls.length, 0, "non-checkout JS error does not alert owner");

    // 3d. Critical cart.js / checkout error -> alerts owner, deduped on repeat
    logs.length = 0;
    const ctx4 = collectingCtx();
    const cartErrPayload = {
      kind: "error",
      source: `${SITE}/assets/js/cart.js?v=12`,
      message:
        "Checkout session creation threw TypeError for customer@example.com YALL-ABCD-1234-EF56",
      page: `${SITE}/shop.html?session_id=cs_live_xyz987654321`,
      line: 512,
      col: 14
    };
    const cartErrRes1 = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify(cartErrPayload)
      }),
      env,
      ctx4
    );
    await ctx4.settle();
    eq(cartErrRes1.status, 204, "cart.js error returns 204");
    eq(resendCalls.length, 1, "cart.js error triggers owner alert");
    const cartErrLog1 = JSON.parse(logs[0]);
    assert(
      typeof cartErrLog1.fingerprint === "string" && cartErrLog1.fingerprint.length > 0,
      "structured client error log includes correlation fingerprint"
    );
    assert(
      resendCalls[0].text.includes("client-error:checkout") &&
        resendCalls[0].text.includes(`fingerprint: ${cartErrLog1.fingerprint}`) &&
        resendCalls[0].text.includes("Cloudflare Workers Observability") &&
        !resendCalls[0].text.includes("customer@example.com") &&
        !resendCalls[0].text.includes("YALL-ABCD-1234-EF56") &&
        !resendCalls[0].text.includes("cs_live_xyz987654321"),
      "owner alert uses fixed coarse client-error key, includes fingerprint and log note, and contains zero scrubbed PII/codes"
    );

    const ctx5 = collectingCtx();
    await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify(cartErrPayload)
      }),
      env,
      ctx5
    );
    await ctx5.settle();
    eq(resendCalls.length, 1, "repeat identical cart.js error is deduped by coarse key");

    // Distinct alphabetic messages must not bypass deduplication or grow job_state
    logs.length = 0;
    const probeMarkers = [
      "alpha",
      "beta",
      "gamma",
      "delta",
      "epsilon",
      "zeta",
      "eta",
      "theta",
      "iota",
      "kappa"
    ];
    for (const tag of probeMarkers) {
      const probeCtx = collectingCtx();
      const probeRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.42"
          },
          body: JSON.stringify({
            kind: "error",
            source: "cart.js",
            message: `checkout probe marker-${tag}`,
            page: "/shop.html"
          })
        }),
        env,
        probeCtx
      );
      await probeCtx.settle();
      eq(probeRes.status, 204, `checkout probe ${tag} returns 204`);
    }
    eq(
      resendCalls.length,
      1,
      "distinct alphabetic checkout messages stay deduped behind client-error:checkout"
    );
    eq(
      logs.length,
      probeMarkers.length,
      "all distinct checkout errors are still logged to structured observability output"
    );

    // Non-checkout cart.js errors use the second fixed coarse key (client-error:cart)
    for (const tag of ["lambda", "mu", "nu"]) {
      const cartCtx = collectingCtx();
      const cartRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            kind: "error",
            source: `${SITE}/assets/js/cart.js`,
            message: `cart drawer marker-${tag}`,
            page: `${SITE}/shop.html`
          })
        }),
        env,
        cartCtx
      );
      await cartCtx.settle();
      eq(cartRes.status, 204, `cart-only probe ${tag} returns 204`);
    }
    eq(resendCalls.length, 2, "cart-only errors send at most one alert for client-error:cart");
    assert(
      resendCalls[1].text.includes("client-error:cart"),
      "second alert uses fixed client-error:cart key"
    );

    // Split cart bundles share the same bounded keys on the main env
    for (const bundle of [
      "cart-drawer.js",
      "cart-milestones.js",
      "shared-cart.js",
      "cart-checkout.js"
    ]) {
      const splitCtx = collectingCtx();
      const splitRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            kind: "error",
            source: `${SITE}/assets/js/${bundle}`,
            message: `TypeError in ${bundle}`,
            page: `${SITE}/shop.html`
          })
        }),
        env,
        splitCtx
      );
      await splitCtx.settle();
      eq(splitRes.status, 204, `split bundle ${bundle} returns 204`);
    }
    eq(
      resendCalls.length,
      2,
      "split cart bundles stay deduped behind the two fixed client-error keys"
    );

    const jobStateRows = await env.STATE_DB.prepare(
      "SELECT job FROM job_state WHERE job LIKE 'alert:client-error:%' ORDER BY job"
    ).all();
    const clientErrorJobs = (jobStateRows.results || []).map((row) => row.job);
    eq(
      clientErrorJobs,
      ["alert:client-error:cart", "alert:client-error:checkout"],
      "job_state contains only the two bounded alert:client-error:* keys"
    );

    // 3d-ii. Verify each split cart bundle positively triggers its expected alert key
    // and unrelated drawer scripts never alert
    const splitBundleExpectations = [
      { bundle: "cart-drawer.js", expectedKey: "client-error:cart" },
      { bundle: "cart-milestones.js", expectedKey: "client-error:cart" },
      { bundle: "shared-cart.js", expectedKey: "client-error:cart" },
      { bundle: "cart-checkout.js", expectedKey: "client-error:checkout" },
      { bundle: "wishlist-drawer.js", expectedKey: null },
      { bundle: "loyalty-drawer.js", expectedKey: null }
    ];
    for (const { bundle, expectedKey } of splitBundleExpectations) {
      const freshEnv = await makeEnv();
      const beforeAlerts = resendCalls.length;
      logs.length = 0;
      const bundleCtx = collectingCtx();
      const bundleRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            kind: "error",
            source: `${SITE}/assets/js/${bundle}?v=2`,
            message: `Uncaught ReferenceError in ${bundle}`,
            page: `${SITE}/shop.html`,
            line: null,
            col: ""
          })
        }),
        freshEnv,
        bundleCtx
      );
      await bundleCtx.settle();
      eq(bundleRes.status, 204, `${bundle} report returns 204`);
      const logged = JSON.parse(logs[0]);
      eq(logged.line, null, `${bundle} preserves null for null line`);
      eq(logged.col, null, `${bundle} preserves null for empty-string col`);

      if (expectedKey) {
        eq(resendCalls.length, beforeAlerts + 1, `${bundle} triggers owner alert`);
        const alertText = resendCalls[resendCalls.length - 1].text;
        assert(alertText.includes(expectedKey), `${bundle} routes alert to ${expectedKey}`);
        assert(
          !alertText.includes("line: 0") && !alertText.includes("col: 0"),
          `${bundle} alert omits zero-coerced line/col when missing`
        );
      } else {
        eq(resendCalls.length, beforeAlerts, `${bundle} does not trigger owner alert`);
      }
    }

    // 3d-iii. Numeric sanitization: reject null/blank/boolean/array/object, preserve 0 and "0"
    logs.length = 0;
    const w3cNumericCtx = collectingCtx();
    const w3cNumericRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/reports+json",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify([
          {
            type: "csp-violation",
            age: null,
            url: `${SITE}/shop.html`,
            body: {
              statusCode: "",
              lineNumber: "   ",
              columnNumber: false
            }
          },
          {
            type: "csp-violation",
            age: 0,
            url: `${SITE}/shop.html`,
            body: {
              statusCode: "0",
              lineNumber: 0,
              columnNumber: " 0 "
            }
          }
        ])
      }),
      env,
      w3cNumericCtx
    );
    await w3cNumericCtx.settle();
    eq(w3cNumericRes.status, 204, "W3C numeric edge-case batch returns 204");
    const w3cBlankLog = JSON.parse(logs[0]);
    eq(w3cBlankLog.age, null, "W3C null age serializes as null");
    eq(w3cBlankLog.statusCode, null, "W3C empty-string statusCode serializes as null");
    eq(w3cBlankLog.lineNumber, null, "W3C whitespace lineNumber serializes as null");
    eq(w3cBlankLog.columnNumber, null, "W3C boolean false columnNumber serializes as null");
    const w3cZeroLog = JSON.parse(logs[1]);
    eq(w3cZeroLog.age, 0, "W3C numeric 0 age is preserved as 0");
    eq(w3cZeroLog.statusCode, 0, 'W3C string "0" statusCode is preserved as 0');
    eq(w3cZeroLog.lineNumber, 0, "W3C numeric 0 lineNumber is preserved as 0");
    eq(w3cZeroLog.columnNumber, 0, 'W3C trimmed string " 0 " columnNumber is preserved as 0');

    const invalidNumericValues = [null, "", "   ", false, true, [], {}, "NaN", "Infinity"];
    for (const badVal of invalidNumericValues) {
      logs.length = 0;
      const badVitalCtx = collectingCtx();
      const badVitalRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            kind: "vital",
            name: "CLS",
            value: badVal,
            page: `${SITE}/shop.html`
          })
        }),
        env,
        badVitalCtx
      );
      await badVitalCtx.settle();
      eq(badVitalRes.status, 204, `vital with ${JSON.stringify(badVal)} returns 204`);
      eq(
        JSON.parse(logs[0]).value,
        null,
        `vital value ${JSON.stringify(badVal)} serializes as null`
      );
    }

    for (const zeroVal of [0, "0"]) {
      logs.length = 0;
      const zeroVitalCtx = collectingCtx();
      const zeroVitalRes = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            kind: "vital",
            name: "CLS",
            value: zeroVal,
            page: `${SITE}/shop.html`
          })
        }),
        env,
        zeroVitalCtx
      );
      await zeroVitalCtx.settle();
      eq(zeroVitalRes.status, 204, `vital with ${JSON.stringify(zeroVal)} returns 204`);
      eq(JSON.parse(logs[0]).value, 0, `vital value ${JSON.stringify(zeroVal)} preserves 0`);
    }

    logs.length = 0;
    const zeroErrCtx = collectingCtx();
    const zeroErrRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          kind: "error",
          source: `${SITE}/assets/js/main.js`,
          message: "Zero line/col telemetry check",
          page: `${SITE}/shop.html`,
          line: 0,
          col: "0"
        })
      }),
      env,
      zeroErrCtx
    );
    await zeroErrCtx.settle();
    eq(zeroErrRes.status, 204, "telemetry error with 0/'0' line/col returns 204");
    const zeroErrLog = JSON.parse(logs[0]);
    eq(zeroErrLog.line, 0, "telemetry error preserves numeric 0 line");
    eq(zeroErrLog.col, 0, 'telemetry error preserves string "0" col');

    // 3e. Guards: payload > 8192 bytes -> 413, bad origin -> 403, bad JSON -> 400, GET -> 405
    const oversized = JSON.stringify({ kind: "error", message: "x".repeat(9000) });
    const bigRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: oversized
      }),
      env,
      collectingCtx()
    );
    eq(bigRes.status, 413, "rejects payload larger than 8192 bytes with 413");

    const evilOriginRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({ kind: "vital", name: "CLS", value: 0.02 })
      }),
      env,
      collectingCtx()
    );
    eq(evilOriginRes.status, 403, "rejects untrusted Origin with 403");

    const badKindRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({ kind: "arbitrary", data: 123 })
      }),
      env,
      collectingCtx()
    );
    eq(badKindRes.status, 400, "rejects unknown telemetry kind with 400");

    const badJsonRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: "{not-json"
      }),
      env,
      collectingCtx()
    );
    eq(badJsonRes.status, 400, "rejects malformed JSON with 400");

    const getReportRes = await worker.fetch(
      new Request(`${SITE}/api/client-report`, { method: "GET" }),
      env,
      collectingCtx()
    );
    eq(getReportRes.status, 405, "GET /api/client-report returns 405");

    // 3f. Rate limit (>30/min per IP -> 429)
    const spamIp = freshIp();
    let lastStatus = 204;
    for (let i = 0; i < 31; i++) {
      const r = await worker.fetch(
        new Request(`${SITE}/api/client-report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": spamIp
          },
          body: JSON.stringify({ kind: "vital", name: "INP", value: 80 })
        }),
        env,
        collectingCtx()
      );
      lastStatus = r.status;
    }
    eq(lastStatus, 429, "31st client-report from the same IP within 60s returns 429");
  } finally {
    console.log = origLog;
    global.fetch = origFetch;
  }
}

/* ==========================================================================
   4. Live Edge Feeds: GET /api/catalog.json & GET /api/merchant-feed.xml
   ========================================================================== */
async function testLiveFeeds() {
  console.log("\n4. GET /api/catalog.json and GET /api/merchant-feed.xml");
  const worker = (await import("../workers/storefront-api/index.js")).default;
  const { reserveInventory, resetInventoryMemo, syncInventory, trackedProductsOf } =
    await import("../workers/state/inventory.js");
  const env = await makeEnv();

  // Seed D1 inventory and deplete frankincense-salve to 0 available (on_hand=2, reserved=2)
  const now = Date.now();
  await syncInventory(env.STATE_DB, trackedProductsOf(SAMPLE_CATALOG.products), now, now);
  await env.STATE_DB.prepare(
    "UPDATE inventory SET on_hand = 2, reserved = 0, updated_at = ? WHERE product_id = ?"
  )
    .bind(now, "frankincense-salve")
    .run();
  await reserveInventory(
    env.STATE_DB,
    "cs_live_hold_feed",
    [{ productId: "frankincense-salve", qty: 2 }],
    now
  );

  const origFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("products.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ Date: new Date(now - 5000).toUTCString() }),
        clone: () => ({ body: null }),
        json: async () => structuredClone(SAMPLE_CATALOG)
      };
    }
    if (u.includes("events.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ Date: new Date(now - 5000).toUTCString() }),
        clone: () => ({ body: null }),
        json: async () => ({
          upcoming: [],
          workshops: [
            {
              id: "ws-candle-night",
              name: "Candle Night",
              date: "2099-05-01",
              ticketPrice: 45,
              ticketsAvailable: 12
            }
          ]
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 4a. GET /api/catalog.json
    const catRes = await worker.fetch(
      new Request(`${SITE}/api/catalog.json`, { method: "GET" }),
      env,
      collectingCtx()
    );
    eq(catRes.status, 200, "GET /api/catalog.json answers 200");
    eq(
      catRes.headers.get("Cache-Control"),
      "public, max-age=60, stale-while-revalidate=300",
      "catalog.json carries 60s public SWR Cache-Control"
    );
    const cat = await catRes.json();
    eq(cat.currency, "USD", "catalog.json currency is USD");
    eq(cat.freeShippingThreshold, 40, "catalog.json exposes freeShippingThreshold");
    assert(typeof cat.updatedAt === "string", "catalog.json has updatedAt");
    assert(
      !cat.products.some((p) => String(p.id).startsWith("ticket-")),
      "catalog.json excludes synthetic workshop ticket entries"
    );

    const salve = cat.products.find((p) => p.id === "frankincense-salve");
    assert(Boolean(salve), "catalog.json includes frankincense-salve");
    eq(salve.available, 0, "catalog.json overlays live D1 available count (0 after holds)");
    eq(salve.inStock, false, "salve with 0 live available stock reports inStock: false");
    eq(salve.scent, "Herbal & Woodsy", "includes scent");
    eq(salve.ingredients.length, 3, "includes ingredients array");
    eq(salve.url, `${SITE}/products/frankincense-salve.html`, "includes canonical product URL");
    eq(
      salve.variants.options.map((o) => [o.label, o.price]),
      [
        ["2 oz", 20],
        ["1 oz", 14]
      ],
      "computes exact per-variant prices"
    );

    const tank = cat.products.find((p) => p.id === "tank-top");
    eq(tank.available, 5, "tank-top keeps live D1 available count (5)");
    eq(tank.inStock, true, "tank-top is inStock: true");
    eq(tank.variants.options[0].inStock, false, "sold-out variant S reports inStock: false");
    eq(tank.variants.options[1].inStock, true, "open variant L reports inStock: true");

    const starterSet = cat.bundles.find((b) => b.id === "starter-set");
    assert(Boolean(starterSet), "catalog.json includes bundles");
    eq(starterSet.inStock, false, "bundle turns out-of-stock when a member hits 0 live D1 stock");

    // 4b. GET /api/merchant-feed.xml
    const xmlRes = await worker.fetch(
      new Request(`${SITE}/api/merchant-feed.xml`, { method: "GET" }),
      env,
      collectingCtx()
    );
    eq(xmlRes.status, 200, "GET /api/merchant-feed.xml answers 200");
    assert(
      String(xmlRes.headers.get("Content-Type")).includes("application/xml"),
      "merchant-feed.xml returns application/xml Content-Type"
    );
    eq(
      xmlRes.headers.get("Cache-Control"),
      "public, max-age=300, stale-while-revalidate=600",
      "merchant-feed.xml carries 300s public SWR Cache-Control"
    );
    const xml = await xmlRes.text();
    assert(
      xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>') &&
        xml.includes('<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">'),
      "valid Google Merchant Center RSS 2.0 root"
    );
    assert(
      !xml.includes("yallternative-gift-card"),
      "merchant-feed.xml excludes digital gift cards"
    );
    assert(!xml.includes("ticket-"), "merchant-feed.xml excludes workshop ticket entries");

    // Count items: frankincense-salve (2 variants) + tank-top (2 variants) + coming-soon-mist (1) = 5 items
    const itemBlocks = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    eq(itemBlocks.length, 5, "emits one <item> per variant plus single-variant products (5 total)");

    const salve2oz = itemBlocks.find((b) => b.includes("<g:id>frankincense-salve-2-oz</g:id>"));
    const salve1oz = itemBlocks.find((b) => b.includes("<g:id>frankincense-salve-1-oz</g:id>"));
    assert(
      Boolean(salve2oz && salve1oz),
      "both salve variants emitted as separate <item> elements"
    );
    assert(
      salve2oz.includes("<g:item_group_id>frankincense-salve</g:item_group_id>") &&
        salve1oz.includes("<g:item_group_id>frankincense-salve</g:item_group_id>"),
      "multi-variant items share <g:item_group_id>"
    );
    assert(
      salve2oz.includes("<g:price>20.00 USD</g:price>") &&
        salve1oz.includes("<g:price>14.00 USD</g:price>"),
      "each variant carries its exact priceDelta-adjusted price"
    );
    assert(
      salve2oz.includes("<g:size>2 oz</g:size>") && salve1oz.includes("<g:size>1 oz</g:size>"),
      "each variant carries a single <g:size>"
    );
    assert(
      salve2oz.includes("?variant=2%20oz</g:link>") &&
        salve1oz.includes("?variant=1%20oz</g:link>"),
      "variant links include ?variant=<encoded>"
    );
    assert(
      salve2oz.includes("<g:availability>out_of_stock</g:availability>") &&
        salve1oz.includes("<g:availability>out_of_stock</g:availability>"),
      "live D1 zero-stock flips salve items to out_of_stock"
    );
    assert(
      salve2oz.includes("Y&apos;all Heal Now &amp; Miracle Salve — 2 oz"),
      "XML-escapes ampersands and apostrophes in titles"
    );

    const tankS = itemBlocks.find((b) => b.includes("<g:id>tank-top-s</g:id>"));
    const tankL = itemBlocks.find((b) => b.includes("<g:id>tank-top-l</g:id>"));
    assert(
      tankS.includes("<g:availability>out_of_stock</g:availability>") &&
        tankL.includes("<g:availability>in_stock</g:availability>"),
      "per-variant soldOut flag maps accurately alongside live D1 stock"
    );

    const mist = itemBlocks.find((b) => b.includes("<g:id>coming-soon-mist</g:id>"));
    assert(
      mist && mist.includes("<g:availability>out_of_stock</g:availability>"),
      "a comingSoon product is out of stock, as its page says: it cannot be ordered yet"
    );

    // 4c. Pure buildMerchantFeedXml checks for apparel attributes on keychains & size-neutral variant descriptions
    const { buildMerchantFeedXml } = await import("../workers/routes/live-feeds.js");
    const liveFeedXml = buildMerchantFeedXml(
      {
        categories: [
          { id: "salves", label: "Salves" },
          { id: "potions", label: "Potions" }
        ],
        products: [
          {
            id: "frankincense-salve",
            name: "Frankincense Salve",
            category: "salves",
            price: 20,
            blurb: "Hand-mixed in a 2 oz tin in Landrum, SC.",
            image: "assets/img/frankincense-salve.jpg",
            inStock: true,
            variants: {
              name: "Size",
              options: [
                { label: "2 oz", priceDelta: 0 },
                { label: "1 oz", priceDelta: -6 }
              ]
            }
          },
          {
            id: "protection-keychain",
            name: "Protection Potion Keychain",
            category: "potions",
            price: 8,
            blurb: "Mini spell jar clipped to a keyring.",
            image: "assets/img/protection-keychain.jpg",
            inStock: true,
            variants: {
              name: "Blend",
              options: [
                { label: "Black Lava Salt & Rosemary", priceDelta: 0 },
                { label: "Black Lava Salt & Myrrh", priceDelta: 0 }
              ]
            }
          }
        ]
      },
      null,
      SITE
    );
    const liveItems = liveFeedXml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const live1oz = liveItems.find((b) => b.includes("<g:id>frankincense-salve-1-oz</g:id>"));
    assert(
      live1oz && live1oz.includes("in a 1 oz tin") && !live1oz.includes("2 oz"),
      "live feed substitutes active 1 oz size into frankincense-salve-1-oz description"
    );
    const liveKeychains = liveItems.filter((b) =>
      b.includes("<g:item_group_id>protection-keychain</g:item_group_id>")
    );
    assert(
      liveKeychains.length === 2 &&
        liveKeychains.every(
          (b) =>
            b.includes("<g:age_group>adult</g:age_group>") &&
            b.includes("<g:gender>unisex</g:gender>") &&
            b.includes("<g:color>Black</g:color>") &&
            !b.includes("<g:size>")
        ),
      "live feed emits apparel attributes on protection-keychain and omits blend text from g:size"
    );

    // POST rejected with 405
    for (const p of ["/api/catalog.json", "/api/merchant-feed.xml"]) {
      const postRes = await worker.fetch(
        new Request(`${SITE}${p}`, {
          method: "POST",
          headers: { Origin: SITE, "Content-Type": "application/json" },
          body: "{}"
        }),
        env,
        collectingCtx()
      );
      eq(postRes.status, 405, `POST ${p} returns 405`);
    }

    // D1 unbound fail-open check
    resetInventoryMemo();
    const noDbEnv = await makeEnv({ STATE_DB: null });
    const fallbackRes = await worker.fetch(
      new Request(`${SITE}/api/catalog.json`, { method: "GET" }),
      noDbEnv,
      collectingCtx()
    );
    eq(fallbackRes.status, 200, "catalog.json degrades cleanly without STATE_DB");
    const fallbackCat = await fallbackRes.json();
    eq(
      fallbackCat.products.find((p) => p.id === "frankincense-salve").available,
      10,
      "falls back to static catalog stock when STATE_DB is unbound"
    );
  } finally {
    global.fetch = origFetch;
  }
}

/* ==========================================================================
   5. Stripe Embedded Checkout Mode in POST /api/checkout
   ========================================================================== */
async function testEmbeddedCheckout() {
  console.log("\n5. Stripe Embedded Checkout Mode (uiMode=embedded)");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeEnv({ STATE_DB: null });
  const origFetch = global.fetch;
  const stripeBodies = [];

  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("products.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        clone: () => ({ body: null }),
        json: async () => structuredClone(SAMPLE_CATALOG)
      };
    }
    if (u.includes("events.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        clone: () => ({ body: null }),
        json: async () => ({ upcoming: [], workshops: [] })
      };
    }
    if (u.includes("api.stripe.com/v1/checkout/sessions")) {
      stripeBodies.push(new URLSearchParams(opts.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "cs_test_embedded_123",
          client_secret: "cs_test_embedded_123_secret_abc",
          url: "https://checkout.stripe.com/c/pay/cs_test_hosted"
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    // 5a. uiMode: "embedded"
    const embRes = await worker.fetch(
      new Request(`${SITE}/api/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          uiMode: "embedded",
          items: [{ id: "frankincense-salve", variant: "2 oz", qty: 1 }]
        })
      }),
      env,
      collectingCtx()
    );
    eq(embRes.status, 200, "uiMode=embedded returns 200");
    const embJson = await embRes.json();
    assert(
      typeof embJson.reclaimToken === "string" && /^[0-9a-f]{64}$/i.test(embJson.reclaimToken),
      "uiMode=embedded returns 64-hex HMAC reclaimToken"
    );
    eq(
      {
        clientSecret: embJson.clientSecret,
        sessionId: embJson.sessionId,
        id: embJson.id,
        uiMode: embJson.uiMode
      },
      {
        clientSecret: "cs_test_embedded_123_secret_abc",
        sessionId: "cs_test_embedded_123",
        id: "cs_test_embedded_123",
        uiMode: "embedded"
      },
      "uiMode=embedded returns clientSecret, sessionId, id, uiMode"
    );
    const embParams = stripeBodies[0];
    eq(embParams.get("ui_mode"), "embedded", "sends ui_mode=embedded to Stripe");
    eq(
      embParams.get("return_url"),
      `${SITE}/thank-you.html?session_id={CHECKOUT_SESSION_ID}`,
      "sends return_url for embedded checkout"
    );
    eq(embParams.get("success_url"), null, "omits success_url in embedded mode");
    eq(embParams.get("cancel_url"), null, "omits cancel_url in embedded mode");
    eq(
      embParams.get("after_expiration[recovery][enabled]"),
      null,
      "omits hosted-only recovery flag in embedded mode"
    );

    // 5b. Default hosted mode unchanged
    const hostedRes = await worker.fetch(
      new Request(`${SITE}/api/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: SITE,
          "X-Forwarded-For": freshIp()
        },
        body: JSON.stringify({
          items: [{ id: "frankincense-salve", variant: "2 oz", qty: 1 }]
        })
      }),
      env,
      collectingCtx()
    );
    eq(hostedRes.status, 200, "default hosted checkout returns 200");
    const hostedJson = await hostedRes.json();
    assert(
      typeof hostedJson.reclaimToken === "string" &&
        /^[0-9a-f]{64}$/i.test(hostedJson.reclaimToken),
      "default hosted checkout returns 64-hex HMAC reclaimToken"
    );
    eq(
      { url: hostedJson.url, sessionId: hostedJson.sessionId },
      {
        url: "https://checkout.stripe.com/c/pay/cs_test_hosted",
        sessionId: "cs_test_embedded_123"
      },
      "default hosted checkout returns { url, sessionId, reclaimToken }"
    );
    const hostedParams = stripeBodies[1];
    eq(hostedParams.get("ui_mode"), null, "hosted checkout omits ui_mode");
    assert(
      String(hostedParams.get("success_url")).includes("/thank-you.html?session_id="),
      "hosted checkout keeps success_url"
    );
    eq(hostedParams.get("cancel_url"), `${SITE}/shop.html`, "hosted checkout keeps cancel_url");

    // 5c. Unknown uiMode rejected with 400
    for (const badMode of ["popup", "redirect", 42]) {
      const badRes = await worker.fetch(
        new Request(`${SITE}/api/checkout`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: SITE,
            "X-Forwarded-For": freshIp()
          },
          body: JSON.stringify({
            uiMode: badMode,
            items: [{ id: "frankincense-salve", variant: "2 oz", qty: 1 }]
          })
        }),
        env,
        collectingCtx()
      );
      eq(badRes.status, 400, `rejects unsupported uiMode (${JSON.stringify(badMode)}) with 400`);
    }
  } finally {
    global.fetch = origFetch;
  }
}

/* ==========================================================================
   6. Admin Operations API: /api/fulfillment/orders?scope=... & /inventory
   ========================================================================== */
async function testAdminOpsExpansion() {
  console.log("\n6. Admin Operations API (/api/fulfillment/orders & /inventory)");
  const worker = (await import("../workers/checkout.js")).default;
  const { recordOrderRow } = await import("../workers/state/orders.js");
  const { reserveInventory, syncInventory, trackedProductsOf } =
    await import("../workers/state/inventory.js");
  const env = await makeEnv();

  // Seed orders across every status with distinct timestamps
  const baseTime = 1_780_000_000_000;
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_admin_proc_1",
    email: "a@example.com",
    paymentIntent: "pi_admin_1",
    created: baseTime + 1000,
    amountTotal: 2000,
    status: "processing",
    items: []
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_admin_proc_2",
    email: "b@example.com",
    paymentIntent: "pi_admin_2",
    created: baseTime + 5000,
    amountTotal: 3000,
    status: "processing",
    items: []
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_admin_ship_1",
    email: "c@example.com",
    paymentIntent: "pi_admin_3",
    created: baseTime + 4000,
    amountTotal: 2500,
    status: "shipped",
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=94001",
    items: []
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_admin_ref_1",
    email: "d@example.com",
    paymentIntent: "pi_admin_4",
    created: baseTime + 3000,
    amountTotal: 1500,
    status: "refunded",
    items: []
  });
  await recordOrderRow(env.STATE_DB, {
    sessionId: "cs_admin_disp_1",
    email: "e@example.com",
    paymentIntent: "pi_admin_5",
    created: baseTime + 2000,
    amountTotal: 4000,
    status: "disputed",
    items: []
  });

  // Seed inventory with an active hold on tank-top (on_hand=5, reserved=2)
  await syncInventory(env.STATE_DB, trackedProductsOf(SAMPLE_CATALOG.products), baseTime, baseTime);
  await reserveInventory(
    env.STATE_DB,
    "cs_hold_admin",
    [{ productId: "tank-top", qty: 2 }],
    baseTime
  );

  const OWNER_TOKEN = "gho_adminOpsOwnerTokenAAAAAAAAAAAAAAAAAA";
  const STRANGER_TOKEN = "gho_adminOpsStrangerTokenAAAAAAAAAAAAAAA";
  const origFetch = global.fetch;

  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("https://api.github.com/")) {
      const auth = String((opts && opts.headers && opts.headers.Authorization) || "");
      const token = auth.replace(/^Bearer /, "");
      if (token !== OWNER_TOKEN && token !== STRANGER_TOKEN) {
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      const isOwner = token === OWNER_TOKEN;
      if (u.endsWith("/user")) {
        return new Response(JSON.stringify({ login: isOwner ? "savanna" : "stranger" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-OAuth-Scopes": "public_repo"
          }
        });
      }
      if (u.endsWith("/git/refs")) {
        return new Response(JSON.stringify({ message: "Object does not exist" }), {
          status: isOwner ? 422 : 403,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ permissions: { push: isOwner } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (u.includes("products.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ Date: new Date(baseTime).toUTCString() }),
        clone: () => ({ body: null }),
        json: async () => structuredClone(SAMPLE_CATALOG)
      };
    }
    if (u.includes("events.json")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ Date: new Date(baseTime).toUTCString() }),
        clone: () => ({ body: null }),
        json: async () => ({ upcoming: [], workshops: [] })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    const authHeaders = { Origin: SITE, Authorization: `Bearer ${OWNER_TOKEN}` };

    // 6a. GET /api/fulfillment/orders default & scopes
    const defRes = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/orders`, { method: "GET", headers: authHeaders }),
      env,
      collectingCtx()
    );
    eq(defRes.status, 200, "GET /api/fulfillment/orders returns 200");
    const defJson = await defRes.json();
    eq(defJson.scope, "unfulfilled", "default scope is unfulfilled");
    eq(
      defJson.orders.map((o) => o.session_id),
      ["cs_admin_proc_2", "cs_admin_proc_1"],
      "unfulfilled returns processing orders sorted by created DESC"
    );

    const allRes = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/orders?scope=all`, {
        method: "GET",
        headers: authHeaders
      }),
      env,
      collectingCtx()
    );
    const allJson = await allRes.json();
    eq(allJson.orders.length, 5, "scope=all returns all 5 orders");
    eq(
      allJson.orders.map((o) => o.session_id),
      [
        "cs_admin_proc_2",
        "cs_admin_ship_1",
        "cs_admin_ref_1",
        "cs_admin_disp_1",
        "cs_admin_proc_1"
      ],
      "scope=all sorted by created DESC"
    );

    for (const [scope, expectedIds] of [
      ["shipped", ["cs_admin_ship_1"]],
      ["refunded", ["cs_admin_ref_1"]],
      ["disputed", ["cs_admin_disp_1"]]
    ]) {
      const r = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/orders?scope=${scope}`, {
          method: "GET",
          headers: authHeaders
        }),
        env,
        collectingCtx()
      );
      eq(r.status, 200, `scope=${scope} returns 200`);
      const body = await r.json();
      eq(
        body.orders.map((o) => o.session_id),
        expectedIds,
        `scope=${scope} returns matching orders`
      );
    }

    const badScopeRes = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/orders?scope=bogus`, {
        method: "GET",
        headers: authHeaders
      }),
      env,
      collectingCtx()
    );
    eq(badScopeRes.status, 400, "unknown scope returns 400");

    // 6b. Auth & origin enforcement on /fulfillment/inventory
    const unauthInv = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/inventory`, {
        method: "GET",
        headers: { Origin: SITE }
      }),
      env,
      collectingCtx()
    );
    eq(unauthInv.status, 401, "GET /api/fulfillment/inventory rejects unauthenticated call");

    const strangerInv = await worker.fetch(
      new Request(`${SITE}/fulfillment/inventory`, {
        method: "GET",
        headers: { Origin: SITE, Authorization: `Bearer ${STRANGER_TOKEN}` }
      }),
      env,
      collectingCtx()
    );
    eq(strangerInv.status, 403, "GET /fulfillment/inventory rejects stranger without push access");

    const evilInv = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/inventory`, {
        method: "GET",
        headers: { Origin: "https://evil.example", Authorization: `Bearer ${OWNER_TOKEN}` }
      }),
      env,
      collectingCtx()
    );
    eq(evilInv.status, 403, "GET /api/fulfillment/inventory rejects untrusted Origin");

    // 6c. GET /api/fulfillment/inventory returns live rows merged with catalog names
    const getInvRes = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/inventory`, { method: "GET", headers: authHeaders }),
      env,
      collectingCtx()
    );
    eq(getInvRes.status, 200, "GET /api/fulfillment/inventory returns 200 for owner");
    const getInv = await getInvRes.json();
    const tankRow = getInv.inventory.find((r) => r.productId === "tank-top");
    assert(Boolean(tankRow), "inventory listing includes tank-top");
    eq(tankRow.name, "Y'allternative Tank Top", "merges catalog product name");
    eq(tankRow.onHand, 5, "reports onHand");
    eq(tankRow.reserved, 2, "reports reserved");
    eq(tankRow.available, 3, "reports available = onHand - reserved");
    assert(typeof tankRow.updatedAt === "number", "reports updatedAt timestamp");

    // 6d. POST /api/fulfillment/inventory happy path & reserved floor
    const setRes = await worker.fetch(
      new Request(`${SITE}/fulfillment/inventory`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: "frankincense-salve", onHand: 42 })
      }),
      env,
      collectingCtx()
    );
    eq(setRes.status, 200, "POST /fulfillment/inventory updates live stock (200)");
    const setJson = await setRes.json();
    eq(setJson.ok, true, "POST inventory returns ok: true");
    eq(setJson.productId, "frankincense-salve", "returns productId");
    eq(setJson.onHand, 42, "returns updated onHand");
    eq(setJson.available, 42, "returns updated available");

    // Setting onHand below active reserved (2) clamps on_hand to reserved so CHECK holds and available=0
    const clampRes = await worker.fetch(
      new Request(`${SITE}/api/fulfillment/inventory`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ productId: "tank-top", onHand: 0 })
      }),
      env,
      collectingCtx()
    );
    eq(clampRes.status, 200, "POST inventory below reserved clamps safely without CHECK failure");
    const clampJson = await clampRes.json();
    eq(clampJson.onHand, 2, "clamped onHand matches active reserved count");
    eq(clampJson.available, 0, "available immediately becomes 0");

    // 6e. POST /api/fulfillment/inventory validation rejections
    for (const [label, payload] of [
      ["unknown product", { productId: "does-not-exist", onHand: 5 }],
      ["bundle id", { productId: "starter-set", onHand: 5 }],
      ["negative onHand", { productId: "frankincense-salve", onHand: -1 }],
      ["onHand > 10000", { productId: "frankincense-salve", onHand: 10001 }],
      ["float onHand", { productId: "frankincense-salve", onHand: 3.5 }],
      ["string onHand", { productId: "frankincense-salve", onHand: "5" }]
    ]) {
      const bad = await worker.fetch(
        new Request(`${SITE}/api/fulfillment/inventory`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        }),
        env,
        collectingCtx()
      );
      eq(bad.status, 400, `POST /api/fulfillment/inventory rejects ${label} with 400`);
    }
  } finally {
    global.fetch = origFetch;
  }
}

async function testStorefrontApiSplitIsolation() {
  console.log("\n7. Storefront API split isolation & wrangler.toml contract");
  const tomlPath = path.join(ROOT, "workers", "storefront-api", "wrangler.toml");
  const toml = fs.readFileSync(tomlPath, "utf8");

  assert(toml.includes('name = "yallternative-storefront-api"'), "storefront-api Worker name set");
  assert(/\bminify\s*=\s*true\b/.test(toml), "storefront-api sets minify = true");
  assert(/\bworkers_dev\s*=\s*false\b/.test(toml), "storefront-api sets workers_dev = false");
  assert(/\bpreview_urls\s*=\s*false\b/.test(toml), "storefront-api sets preview_urls = false");
  assert(
    /compatibility_flags\s*=\s*\[\s*"global_fetch_strictly_public"\s*\]/.test(toml),
    "storefront-api enables global_fetch_strictly_public"
  );
  assert(
    /class_name\s*=\s*"RateLimitCounter"/.test(toml) &&
      /script_name\s*=\s*"yallternative-checkout"/.test(toml),
    "storefront-api binds cross-worker RateLimitCounter on yallternative-checkout"
  );
  assert(/binding\s*=\s*"STATE_DB"/.test(toml), "storefront-api binds STATE_DB D1 database");
  assert(
    !/stripe|square|gift_card_ledger/i.test(toml),
    "storefront-api wrangler.toml has zero Stripe, Square, or GIFT_CARD_LEDGER references"
  );

  for (const route of [
    "yallternativeliving.com/api/contact",
    "yallternativeliving.com/api/review",
    "yallternativeliving.com/api/reviews/helpfulness",
    "yallternativeliving.com/api/safety-report",
    "yallternativeliving.com/api/product-questions",
    "yallternativeliving.com/api/restock",
    "yallternativeliving.com/api/market-alerts",
    "yallternativeliving.com/api/quiz-routine-email",
    "yallternativeliving.com/api/client-report",
    "yallternativeliving.com/api/inventory",
    "yallternativeliving.com/api/catalog.json",
    "yallternativeliving.com/api/merchant-feed.xml",
    "yallternativeliving.com/api/health"
  ]) {
    assert(toml.includes(`pattern = "${route}"`), `storefront-api wrangler.toml routes ${route}`);
  }

  const storefrontWorker = (await import("../workers/storefront-api/index.js")).default;
  const checkoutWorker = (await import("../workers/checkout.js")).default;

  // Health check on storefront-api passes without GIFT_CARD_LEDGER bound
  const env = await makeEnv();
  delete env.GIFT_CARD_LEDGER;
  const healthRes = await storefrontWorker.fetch(
    new Request(`${SITE}/api/health`, { method: "GET" }),
    env,
    collectingCtx()
  );
  eq(healthRes.status, 200, "storefront-api /api/health returns 200 without GIFT_CARD_LEDGER");
  const healthBody = await healthRes.json();
  eq(healthBody.ok, true, "storefront-api /api/health reports ok=true");
  eq(
    healthBody.checks.durableObjects,
    true,
    "storefront-api /api/health reports durableObjects=true with RATE_LIMIT_COUNTER alone"
  );

  // Cross-worker 404 isolation
  for (const movedPath of ["/api/contact", "/api/health", "/api/inventory"]) {
    const res = await checkoutWorker.fetch(
      new Request(`${SITE}${movedPath}`, { method: "GET" }),
      env,
      collectingCtx()
    );
    eq(res.status, 404, `checkout Worker returns 404 for moved route ${movedPath}`);
  }
  for (const checkoutPath of ["/api/checkout", "/api/fulfillment/orders", "/api/stripe-webhook"]) {
    const res = await storefrontWorker.fetch(
      new Request(`${SITE}${checkoutPath}`, { method: "POST", headers: { Origin: SITE } }),
      env,
      collectingCtx()
    );
    eq(res.status, 404, `storefront-api Worker returns 404 for checkout route ${checkoutPath}`);
  }
}

async function run() {
  testWranglerObservability();
  await testHealthRoute();
  await testClientReportRoute();
  await testLiveFeeds();
  await testEmbeddedCheckout();
  await testAdminOpsExpansion();
  await testStorefrontApiSplitIsolation();

  assert(passed > 0, "suite ran non-zero assertions");
  console.log(`\nworker-observability.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  return { passed, failed };
}

if (require.main === module) {
  run().catch((err) => {
    console.error("worker-observability.test.js error:", err);
    process.exit(1);
  });
}

module.exports = { run };

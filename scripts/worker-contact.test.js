/**
 * @fileoverview Unit tests for workers/routes/contact.js mounted on workers/checkout.js
 * (/api/contact and /api/review).
 *
 * Drives the real Worker fetch() router so routing, CORS, origin checks,
 * FormData / URL-encoded / JSON parsing, honest honeypot handling, Resend
 * delivery + confirmation order, rate limiting, and optional Turnstile are all
 * verified end-to-end.
 */

const assert = require("assert");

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

function makeFormRequest(path, fields, opts = {}) {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  const headers = {
    Origin: opts.origin !== undefined ? opts.origin : "https://yallternativeliving.com",
    Accept: opts.accept !== undefined ? opts.accept : "application/json",
    "CF-Connecting-IP": opts.ip || "198.51.100.10",
    ...(opts.headers || {})
  };
  if (opts.origin === null) delete headers.Origin;
  return new Request(`https://yallternativeliving.com${path}`, {
    method: opts.method || "POST",
    headers,
    body: fd
  });
}

async function run() {
  const { default: worker } = await import("../workers/checkout.js");
  const { CONFIRMATIONS, DEFAULT_CONTACT_EMAIL, DEFAULT_REVIEW_EMAIL, parseSubmission } =
    await import("../workers/routes/contact.js");
  const { ClientError } = await import("../workers/routes/http.js");

  const originalFetch = global.fetch;
  let resendCalls = [];
  let resendBehaviors = [];

  function mockResend(behaviors) {
    resendCalls = [];
    resendBehaviors = behaviors.slice();
    global.fetch = async (url, init) => {
      if (String(url) === "https://api.resend.com/emails") {
        const parsed = JSON.parse(init.body);
        resendCalls.push({ headers: init.headers, body: parsed });
        const next = resendBehaviors.shift() || { status: 200, body: { id: "re_ok" } };
        if (next.throwError) throw new Error(next.throwError);
        return new Response(JSON.stringify(next.body || {}), {
          status: next.status || 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (String(url) === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
        const next = resendBehaviors.shift() || { status: 200, body: { success: true } };
        return new Response(JSON.stringify(next.body || { success: true }), {
          status: next.status || 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };
  }

  const baseEnv = () => ({
    RESEND_API_KEY: "re_test_key",
    SITE_ORIGIN: "https://yallternativeliving.com",
    CONTACT_NOTIFY_EMAIL: "hello@yallternativeliving.com",
    REVIEW_NOTIFY_EMAIL: "shop@yallternativeliving.com",
    RATE_LIMIT_COUNTER: makeRateLimiter()
  });

  try {
    console.log("1. Contact form happy path (FormData + Formspree field names)");
    {
      mockResend([{ status: 200 }, { status: 200 }]);
      const res = await worker.fetch(
        makeFormRequest("/api/contact", {
          name: "Taylor <script>alert(1)</script>",
          _replyto: "taylor@example.com",
          message: "Need 30 salves\nfor a wedding!",
          _gotcha: ""
        }),
        baseEnv()
      );
      eq(res.status, 200, "contact returns 200");
      eq(await res.json(), { ok: true, sent: true }, "contact returns { ok: true, sent: true }");
      eq(resendCalls.length, 2, "sends notification to Savanna + confirmation to sender");
      eq(
        resendCalls[0].body.to,
        ["hello@yallternativeliving.com"],
        "notifies CONTACT_NOTIFY_EMAIL"
      );
      eq(resendCalls[0].body.reply_to, "taylor@example.com", "sets reply_to to customer");
      ok(
        resendCalls[0].body.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"),
        "HTML-escapes submitter input in notification body"
      );
      ok(!resendCalls[0].body.html.includes("<script>"), "no raw script tag in notification HTML");
      eq(resendCalls[1].body.to, ["taylor@example.com"], "sends confirmation to customer");
      eq(
        resendCalls[1].body.reply_to,
        "hello@yallternativeliving.com",
        "confirmation reply_to points to Savanna"
      );
      eq(resendCalls[1].body.text, CONFIRMATIONS.contact.text, "confirmation uses fixed copy");
      ok(
        typeof resendCalls[1].body.html === "string" &&
          resendCalls[1].body.html.includes('content="light dark"') &&
          resendCalls[1].body.html.includes("#faf5ea") &&
          resendCalls[1].body.html.includes("#7f4a13") &&
          resendCalls[1].body.html.includes("prefers-color-scheme:dark") &&
          resendCalls[1].body.html.includes("[data-ogsc]") &&
          resendCalls[1].body.html.includes("#17130f") &&
          resendCalls[1].body.html.includes("#d69b5c"),
        "confirmation sends dual light+dark branded HTML matching Y'allternative Living tokens"
      );
      ok(
        !resendCalls[1].body.text.includes("wedding") &&
          !resendCalls[1].body.html.includes("wedding"),
        "confirmation never echoes user input (cannot be abused as spam relay)"
      );
    }

    console.log("2. Review form routes to shop@ and allows blank email");
    {
      mockResend([{ status: 200 }]);
      const res = await worker.fetch(
        makeFormRequest("/api/review", {
          name: "Jordan",
          product: "Lavender Epsom Salt Soak",
          rating: "5",
          review: "Smells amazing and melts shoulder tension.",
          _gotcha: ""
        }),
        baseEnv()
      );
      eq(res.status, 200, "review without email returns 200");
      eq(await res.json(), { ok: true, sent: true }, "review reports sent: true");
      eq(resendCalls.length, 1, "only notifies shop when reviewer leaves email blank");
      eq(
        resendCalls[0].body.to,
        [DEFAULT_REVIEW_EMAIL],
        "review routes to shop@yallternativeliving.com"
      );
      ok(resendCalls[0].body.text.includes("Rating: ★★★★★ (5/5)"), "includes star rating");
      ok(
        resendCalls[0].body.text.includes("Product: Lavender Epsom Salt Soak"),
        "includes product"
      );
    }

    console.log("3. Honest honeypot: zero Resend sends and sent: false (no silent black hole)");
    {
      mockResend([]);
      const res = await worker.fetch(
        makeFormRequest("/api/contact", {
          name: "Autofill Victim",
          _replyto: "real@example.com",
          message: "Hey Savanna!",
          _gotcha: "autofilled-value"
        }),
        baseEnv()
      );
      eq(res.status, 200, "tripped honeypot returns 200");
      const body = await res.json();
      eq(
        body.sent,
        false,
        "tripped honeypot explicitly sets sent: false so UI warns instead of lying"
      );
      eq(resendCalls.length, 0, "tripped honeypot sends zero emails via Resend");
    }

    console.log("4. Resend notification failure returns 502 and sends NO confirmation");
    {
      mockResend([{ status: 500 }]);
      const res = await worker.fetch(
        makeFormRequest("/api/contact", {
          name: "Alex",
          _replyto: "alex@example.com",
          message: "Hello!"
        }),
        baseEnv()
      );
      eq(res.status, 502, "notification failure returns 502");
      const body = await res.json();
      eq(body.sent, false, "notification failure sets sent: false");
      eq(resendCalls.length, 1, "never sends confirmation email when shop notification failed");
    }

    console.log("5. Missing RESEND_API_KEY fails closed with 503");
    {
      mockResend([]);
      const env = baseEnv();
      delete env.RESEND_API_KEY;
      const res = await worker.fetch(
        makeFormRequest("/api/contact", {
          name: "Alex",
          _replyto: "alex@example.com",
          message: "Hello!"
        }),
        env
      );
      eq(res.status, 503, "missing RESEND_API_KEY returns 503");
      eq(resendCalls.length, 0, "makes no fetch when RESEND_API_KEY is absent");
    }

    console.log("6. Validation, origin allowlist, and rate limiting");
    {
      mockResend([]);
      const badOrigin = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          { name: "Evil", _replyto: "a@b.com", message: "hi" },
          { origin: "https://evil.example" }
        ),
        baseEnv()
      );
      eq(badOrigin.status, 403, "rejects cross-origin caller with 403");

      const badEmail = await worker.fetch(
        makeFormRequest("/api/contact", { name: "Alex", _replyto: "not-an-email", message: "hi" }),
        baseEnv()
      );
      eq(badEmail.status, 400, "rejects malformed email with 400");

      const badRating = await worker.fetch(
        makeFormRequest("/api/review", { name: "Alex", rating: "99", review: "great" }),
        baseEnv()
      );
      eq(badRating.status, 400, "rejects out-of-range rating with 400");

      const envTight = { ...baseEnv(), RATE_LIMIT_COUNTER: makeRateLimiter(1) };
      mockResend([{ status: 200 }, { status: 200 }]);
      const first = await worker.fetch(
        makeFormRequest("/api/contact", { name: "A", _replyto: "a@example.com", message: "one" }),
        envTight
      );
      eq(first.status, 200, "first request within limit succeeds");
      const second = await worker.fetch(
        makeFormRequest("/api/contact", { name: "A", _replyto: "b@example.com", message: "two" }),
        envTight
      );
      eq(second.status, 429, "second request over IP rate limit returns 429");
    }

    console.log("7. No-JS URL-encoded POST returns 303 redirect to confirmation anchor");
    {
      mockResend([{ status: 200 }, { status: 200 }]);
      const params = new URLSearchParams({
        name: "NoJS Visitor",
        _replyto: "nojs@example.com",
        message: "Sending without JavaScript."
      });
      const req = new Request("https://yallternativeliving.com/api/contact", {
        method: "POST",
        headers: {
          Origin: "https://yallternativeliving.com",
          Referer: "https://yallternativeliving.com/contact.html",
          Accept: "text/html,application/xhtml+xml",
          "Content-Type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": "198.51.100.22"
        },
        body: params.toString()
      });
      const res = await worker.fetch(req, baseEnv());
      eq(res.status, 303, "no-JS POST answers with 303 See Other");
      eq(
        res.headers.get("Location"),
        "https://yallternativeliving.com/contact.html?sent=1#contactFormConfirm",
        "redirects back to contact.html?sent=1#contactFormConfirm"
      );
    }

    console.log("8. Default fallback recipients and optional Turnstile");
    {
      eq(
        DEFAULT_CONTACT_EMAIL,
        "hello@yallternativeliving.com",
        "default contact recipient is hello@"
      );
      eq(DEFAULT_REVIEW_EMAIL, "shop@yallternativeliving.com", "default review recipient is shop@");

      mockResend([{ status: 200, body: { success: false } }]);
      const envTs = { ...baseEnv(), TURNSTILE_SECRET_KEY: "ts_secret" };
      const failedTs = await worker.fetch(
        makeFormRequest("/api/contact", {
          name: "Bot",
          _replyto: "bot@example.com",
          message: "hi",
          "cf-turnstile-response": "bad-token"
        }),
        envTs
      );
      eq(failedTs.status, 400, "when TURNSTILE_SECRET_KEY is set, failed verification returns 400");
      eq(resendCalls.length, 0, "failed Turnstile sends zero emails");
    }

    console.log("9. Malformed JSON and multipart submissions preserve cause without leaking it");
    {
      const badJsonInit = () => ({
        method: "POST",
        headers: {
          Origin: "https://yallternativeliving.com",
          Accept: "application/json",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.25"
        },
        body: "{bad-json"
      });
      let jsonErr = null;
      try {
        await parseSubmission(
          new Request("https://yallternativeliving.com/api/contact", badJsonInit())
        );
      } catch (err) {
        jsonErr = err;
      }
      ok(jsonErr instanceof ClientError, "malformed JSON throws ClientError");
      eq(jsonErr && jsonErr.status, 400, "malformed JSON ClientError has status 400");
      ok(
        jsonErr && jsonErr.cause instanceof Error,
        "malformed JSON ClientError attaches err.cause"
      );

      const badJsonRes = await worker.fetch(
        new Request("https://yallternativeliving.com/api/contact", badJsonInit()),
        baseEnv()
      );
      eq(badJsonRes.status, 400, "malformed JSON HTTP response stays 400");
      eq(
        await badJsonRes.json(),
        { ok: false, sent: false, error: "Invalid form payload." },
        "malformed JSON HTTP response stays unchanged and omits cause"
      );

      const badMultipartInit = () => ({
        method: "POST",
        headers: {
          Origin: "https://yallternativeliving.com",
          Accept: "application/json",
          "Content-Type": "multipart/form-data",
          "CF-Connecting-IP": "198.51.100.26"
        },
        body: "not a valid multipart payload"
      });
      let formErr = null;
      try {
        await parseSubmission(
          new Request("https://yallternativeliving.com/api/contact", badMultipartInit())
        );
      } catch (err) {
        formErr = err;
      }
      ok(formErr instanceof ClientError, "malformed multipart throws ClientError");
      eq(formErr && formErr.status, 400, "malformed multipart ClientError has status 400");
      ok(
        formErr && formErr.cause instanceof Error,
        "malformed multipart ClientError attaches err.cause"
      );

      const badFormRes = await worker.fetch(
        new Request("https://yallternativeliving.com/api/contact", badMultipartInit()),
        baseEnv()
      );
      eq(badFormRes.status, 400, "malformed multipart HTTP response stays 400");
      eq(
        await badFormRes.json(),
        { ok: false, sent: false, error: "Invalid form submission." },
        "malformed multipart HTTP response stays unchanged and omits cause"
      );
    }
  } finally {
    global.fetch = originalFetch;
  }

  console.log(`\nworker-contact.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

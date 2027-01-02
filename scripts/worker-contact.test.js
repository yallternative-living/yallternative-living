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
  const {
    CONFIRMATIONS,
    DEFAULT_CONTACT_EMAIL,
    DEFAULT_REVIEW_EMAIL,
    parseSubmission,
    verifyReviewAgainstD1Orders
  } = await import("../workers/routes/contact.js");
  const { ClientError } = await import("../workers/routes/http.js");
  const { recordOrderRow, shortOrderRef } = await import("../workers/state/orders.js");
  const { hashEmail } = await import("../workers/state/retention.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");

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

    // 10. Review photo uploads: valid JPEG/PNG/WebP attachments, magic-byte & size validation, /api/contact stays text-only
    {
      const JPEG_BYTES = new Uint8Array([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01
      ]);
      const PNG_BYTES = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52
      ]);
      const WEBP_BYTES = new Uint8Array([
        0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
        0x20
      ]);
      const FAKE_BYTES = new Uint8Array([
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00
      ]);

      function makePhotoRequest(path, fields, photos, opts = {}) {
        const fd = new FormData();
        Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
        (photos || []).forEach((p) => {
          fd.append(p.field || "photos", new File([p.bytes], p.name, { type: p.type }));
        });
        return new Request(`https://yallternativeliving.com${path}`, {
          method: "POST",
          headers: {
            Origin: "https://yallternativeliving.com",
            Accept: "application/json",
            "CF-Connecting-IP": opts.ip || "198.51.100.40",
            ...(opts.headers || {})
          },
          body: fd
        });
      }

      // 10a. 0 photos (empty unselected file input) still succeeds with no attachments
      mockResend([{ status: 200 }, { status: 200 }]);
      const zeroRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          {
            name: "Sam",
            email: "sam@example.com",
            product: "Sleep Salve",
            rating: "5",
            review: "Soothing!"
          },
          [{ bytes: new Uint8Array(0), name: "", type: "application/octet-stream" }],
          { ip: "198.51.100.41" }
        ),
        baseEnv()
      );
      eq(zeroRes.status, 200, "review with empty unselected file input returns 200");
      eq(resendCalls.length, 2, "review with 0 photos sends owner + confirmation emails");
      eq(resendCalls[0].body.attachments, undefined, "0-photo review omits Resend attachments");

      // 10b. 3 valid JPEG, PNG, and WebP photos forwarded as Resend attachments on owner email only
      mockResend([{ status: 200 }, { status: 200 }]);
      const validRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          {
            name: "Jess",
            email: "jess@example.com",
            product: "Sleep Salve",
            rating: "5",
            review: "Love the texture!"
          },
          [
            { bytes: JPEG_BYTES, name: "jar.jpg", type: "image/jpeg" },
            { bytes: PNG_BYTES, name: "swatches.png", type: "image/png" },
            { bytes: WEBP_BYTES, name: "shelf.webp", type: "image/webp" }
          ],
          { ip: "198.51.100.42" }
        ),
        baseEnv()
      );
      eq(validRes.status, 200, "review with 3 valid JPEG/PNG/WebP photos returns 200");
      eq(await validRes.json(), { ok: true, sent: true }, "valid photo review confirms sent: true");
      eq(resendCalls.length, 2, "valid photo review sends owner + confirmation emails");
      eq(
        resendCalls[0].body.attachments.map((a) => [a.filename, a.content_type]),
        [
          ["review-photo-1.jpg", "image/jpeg"],
          ["review-photo-2.png", "image/png"],
          ["review-photo-3.webp", "image/webp"]
        ],
        "owner email receives 3 base64 attachments with canonical filenames and MIME types"
      );
      ok(
        resendCalls[0].body.attachments.every(
          (a) => typeof a.content === "string" && a.content.length > 0
        ),
        "each Resend attachment has non-empty base64 content"
      );
      ok(
        resendCalls[0].body.text.includes("3 photos attached"),
        "owner notification mentions attached photo count"
      );
      eq(
        resendCalls[1].body.attachments,
        undefined,
        "customer confirmation email never includes attachments"
      );

      // 10c. Spoofed file extension (PDF bytes claiming image/jpeg) -> HTTP 400
      mockResend([]);
      const spoofRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          { name: "Bad", product: "Sleep Salve", rating: "5", review: "Nice" },
          [{ bytes: FAKE_BYTES, name: "fake.jpg", type: "image/jpeg" }],
          { ip: "198.51.100.43" }
        ),
        baseEnv()
      );
      eq(spoofRes.status, 400, "spoofed JPEG magic bytes rejected with HTTP 400");
      const spoofBody = await spoofRes.json();
      ok(
        spoofBody.error && spoofBody.error.includes("valid JPEG, PNG, or WebP"),
        "spoofed photo returns clear error message"
      );
      eq(resendCalls.length, 0, "spoofed photo sends zero Resend emails");

      // 10d. Unsupported MIME type -> HTTP 400
      mockResend([]);
      const gifRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          { name: "Bad", product: "Sleep Salve", rating: "5", review: "Nice" },
          [{ bytes: JPEG_BYTES, name: "anim.gif", type: "image/gif" }],
          { ip: "198.51.100.44" }
        ),
        baseEnv()
      );
      eq(gifRes.status, 400, "unsupported MIME type rejected with HTTP 400");

      // 10e. 4 photos -> HTTP 400
      mockResend([]);
      const fourRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          { name: "TooMany", product: "Sleep Salve", rating: "5", review: "Nice" },
          [
            { bytes: JPEG_BYTES, name: "1.jpg", type: "image/jpeg" },
            { bytes: JPEG_BYTES, name: "2.jpg", type: "image/jpeg" },
            { bytes: JPEG_BYTES, name: "3.jpg", type: "image/jpeg" },
            { bytes: JPEG_BYTES, name: "4.jpg", type: "image/jpeg" }
          ],
          { ip: "198.51.100.45" }
        ),
        baseEnv()
      );
      eq(fourRes.status, 400, "more than 3 review photos rejected with HTTP 400");
      eq(resendCalls.length, 0, "4-photo review sends zero Resend emails");

      // 10f. Single photo > 4 MB -> HTTP 413
      mockResend([]);
      const bigPhoto = new Uint8Array(4 * 1024 * 1024 + 16);
      bigPhoto.set(JPEG_BYTES, 0);
      const bigRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          { name: "Big", product: "Sleep Salve", rating: "5", review: "Nice" },
          [{ bytes: bigPhoto, name: "huge.jpg", type: "image/jpeg" }],
          { ip: "198.51.100.46" }
        ),
        baseEnv()
      );
      eq(bigRes.status, 413, "single photo > 4 MB rejected with HTTP 413");

      // 10g. 3 photos each 3.6 MB (total 10.8 MB > 10 MB) -> HTTP 413
      mockResend([]);
      const medPhoto = new Uint8Array(Math.floor(3.6 * 1024 * 1024));
      medPhoto.set(JPEG_BYTES, 0);
      const totalBigRes = await worker.fetch(
        makePhotoRequest(
          "/api/review",
          { name: "TotalBig", product: "Sleep Salve", rating: "5", review: "Nice" },
          [
            { bytes: medPhoto, name: "a.jpg", type: "image/jpeg" },
            { bytes: medPhoto, name: "b.jpg", type: "image/jpeg" },
            { bytes: medPhoto, name: "c.jpg", type: "image/jpeg" }
          ],
          { ip: "198.51.100.47" }
        ),
        baseEnv()
      );
      eq(totalBigRes.status, 413, "total photos > 10 MB rejected with HTTP 413");

      // 10h. Request Content-Length > 11 MB -> HTTP 413
      mockResend([]);
      const overCapRes = await worker.fetch(
        new Request("https://yallternativeliving.com/api/review", {
          method: "POST",
          headers: {
            Origin: "https://yallternativeliving.com",
            Accept: "application/json",
            "Content-Type": "multipart/form-data; boundary=---test",
            "Content-Length": String(11 * 1024 * 1024 + 1),
            "CF-Connecting-IP": "198.51.100.48"
          },
          body: ""
        }),
        baseEnv()
      );
      eq(overCapRes.status, 413, "Content-Length > 11 MB rejected with HTTP 413");

      // 10i. /api/contact stays text-only (ignores uploaded files, sends no attachments)
      mockResend([{ status: 200 }, { status: 200 }]);
      const contactWithFileRes = await worker.fetch(
        makePhotoRequest(
          "/api/contact",
          { name: "Alex", email: "alex@example.com", message: "Quick question!" },
          [{ bytes: JPEG_BYTES, name: "pic.jpg", type: "image/jpeg" }],
          { ip: "198.51.100.49" }
        ),
        baseEnv()
      );
      eq(contactWithFileRes.status, 200, "/api/contact succeeds and ignores file entries");
      eq(
        resendCalls[0].body.attachments,
        undefined,
        "/api/contact never attaches uploaded files to Resend"
      );
    }

    console.log(
      "11. Wholesale & custom bulk topic routing, structured fields, and WHOLESALE_NOTIFY_EMAIL fallback"
    );
    {
      // 11a. Wholesale inquiry with WHOLESALE_NOTIFY_EMAIL bound
      mockResend([{ status: 200 }, { status: 200 }]);
      const wholesaleEnv = {
        ...baseEnv(),
        WHOLESALE_NOTIFY_EMAIL: "wholesale@yallternativeliving.com"
      };
      const wholesaleRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            topic: "wholesale",
            name: "Morgan",
            _replyto: "buyer@blue-ridge-shop.example",
            organization: "Blue Ridge Goods <b>Co</b>",
            storefront_url: "https://blueridgegoods.example/<tag>",
            retail_channel: "Brick-and-Mortar Boutique",
            city_state: "Asheville, NC",
            resale_cert_status: "Active / On File",
            estimated_order_tier: "$400–$750",
            quantity: "48 jars",
            target_date: "October 2026",
            product_interest: "Sleep Salve, Lavender Soak",
            message: "Looking for opening stockist pricing and case packs."
          },
          { ip: "198.51.100.60" }
        ),
        wholesaleEnv
      );
      eq(wholesaleRes.status, 200, "wholesale contact returns 200");
      eq(await wholesaleRes.json(), { ok: true, sent: true }, "wholesale contact reports sent");
      eq(resendCalls.length, 2, "wholesale contact sends owner notification + fixed confirmation");
      eq(
        resendCalls[0].body.to,
        ["wholesale@yallternativeliving.com"],
        "wholesale inquiry routes to WHOLESALE_NOTIFY_EMAIL when bound"
      );
      eq(
        resendCalls[0].body.subject,
        "[Wholesale / Retail Stockist] New message from Morgan",
        "wholesale notification subject is prefixed with topic label"
      );
      ok(
        resendCalls[0].body.text.includes("Topic: Wholesale / Retail Stockist") &&
          resendCalls[0].body.text.includes("Business / Event: Blue Ridge Goods <b>Co</b>") &&
          resendCalls[0].body.text.includes(
            "Storefront URL: https://blueridgegoods.example/<tag>"
          ) &&
          resendCalls[0].body.text.includes("Retail Channel: Brick-and-Mortar Boutique") &&
          resendCalls[0].body.text.includes("City & State: Asheville, NC") &&
          resendCalls[0].body.text.includes("Resale Certificate: Active / On File") &&
          resendCalls[0].body.text.includes("Est. Order Tier: $400–$750") &&
          resendCalls[0].body.text.includes("Est. Quantity: 48 jars") &&
          resendCalls[0].body.text.includes("Target Date: October 2026") &&
          resendCalls[0].body.text.includes("Products of Interest: Sleep Salve, Lavender Soak"),
        "wholesale plain-text notification includes all labeled scope and B2B stockist rows"
      );
      ok(
        resendCalls[0].body.html.includes("Blue Ridge Goods &lt;b&gt;Co&lt;/b&gt;") &&
          resendCalls[0].body.html.includes("https://blueridgegoods.example/&lt;tag&gt;") &&
          resendCalls[0].body.html.includes("Brick-and-Mortar Boutique") &&
          resendCalls[0].body.html.includes("Asheville, NC") &&
          resendCalls[0].body.html.includes("Active / On File") &&
          resendCalls[0].body.html.includes("$400–$750") &&
          resendCalls[0].body.html.includes("48 jars") &&
          resendCalls[0].body.html.includes("October 2026") &&
          resendCalls[0].body.html.includes("Sleep Salve, Lavender Soak"),
        "wholesale HTML notification escapes and includes all structured fields"
      );
      eq(
        resendCalls[1].body.reply_to,
        "wholesale@yallternativeliving.com",
        "wholesale confirmation reply_to points to WHOLESALE_NOTIFY_EMAIL"
      );
      eq(
        resendCalls[1].body.text,
        CONFIRMATIONS.contact.text,
        "wholesale confirmation remains fixed-text without echoing user input"
      );
      ok(
        !resendCalls[1].body.html.includes("Blue Ridge") &&
          !resendCalls[1].body.html.includes("blueridgegoods") &&
          !resendCalls[1].body.html.includes("Asheville") &&
          !resendCalls[1].body.html.includes("48 jars"),
        "wholesale confirmation HTML never echoes organization, B2B fields, or quantity"
      );

      // 11b. Custom/event bulk inquiry falls back to CONTACT_NOTIFY_EMAIL when WHOLESALE_NOTIFY_EMAIL unset
      mockResend([{ status: 200 }, { status: 200 }]);
      const customRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            topic: "custom",
            name: "Jamie",
            _replyto: "jamie@example.com",
            organization: "Pride Market Table",
            quantity: "60 lip balms",
            target_date: "June 2026",
            product_interest: "Custom scent lip balms",
            message: "Can we do custom labels?"
          },
          { ip: "198.51.100.61" }
        ),
        baseEnv()
      );
      eq(customRes.status, 200, "custom bulk contact returns 200");
      eq(
        resendCalls[0].body.to,
        ["hello@yallternativeliving.com"],
        "custom bulk falls back to CONTACT_NOTIFY_EMAIL when WHOLESALE_NOTIFY_EMAIL is unset"
      );
      eq(
        resendCalls[0].body.subject,
        "[Custom Order / Event Bulk] New message from Jamie",
        "custom bulk subject is prefixed with Custom Order / Event Bulk"
      );
      ok(
        resendCalls[0].body.text.includes("Topic: Custom Order / Event Bulk") &&
          resendCalls[0].body.text.includes("Business / Event: Pride Market Table"),
        "custom bulk notification includes labeled rows"
      );

      // 11c. General inquiry stays routed to CONTACT_NOTIFY_EMAIL even when WHOLESALE_NOTIFY_EMAIL is bound
      mockResend([{ status: 200 }, { status: 200 }]);
      const generalRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            topic: "general",
            name: "Casey",
            _replyto: "casey@example.com",
            message: "Checking on order #YL-1042"
          },
          { ip: "198.51.100.62" }
        ),
        wholesaleEnv
      );
      eq(generalRes.status, 200, "general contact returns 200");
      eq(
        resendCalls[0].body.to,
        ["hello@yallternativeliving.com"],
        "general inquiry routes to CONTACT_NOTIFY_EMAIL even when WHOLESALE_NOTIFY_EMAIL is bound"
      );
      eq(
        resendCalls[0].body.subject,
        "[General / Order Support] New message from Casey",
        "general inquiry with topic=general prefixes subject with General / Order Support"
      );
      ok(
        !resendCalls[0].body.text.includes("Business / Event:") &&
          !resendCalls[0].body.text.includes("Est. Quantity:"),
        "general inquiry omits blank optional bulk rows"
      );

      // 12. POST /api/review parses optional variant and includes it in moderation email
      mockResend([{ status: 200 }, { status: 200 }]);
      const variantReviewRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Cassie",
            _replyto: "cassie@example.com",
            product: "Frankincense Salve",
            variant: "2 oz",
            rating: "5",
            review: "Cleared up my winter eczema quickly."
          },
          { ip: "198.51.100.63" }
        ),
        baseEnv()
      );
      eq(variantReviewRes.status, 200, "review with variant returns 200");
      ok(
        resendCalls[0].body.text.includes("Variant: 2 oz") &&
          resendCalls[0].body.html.includes("Variant") &&
          resendCalls[0].body.html.includes("2 oz"),
        "review moderation email includes optional Variant row in text and HTML"
      );

      // 13. POST /api/review sanitizes optional orderRef and drops invalid refs
      mockResend([{ status: 200 }, { status: 200 }]);
      const refReviewRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Sam",
            _replyto: "sam@example.com",
            product: "Sleep Salve",
            orderRef: "a1b2c3d4",
            rating: "5",
            review: "Really lovely salve texture."
          },
          { ip: "198.51.100.64" }
        ),
        baseEnv()
      );
      eq(refReviewRes.status, 200, "review with orderRef returns 200");
      ok(
        resendCalls[0].body.text.includes("Order Ref: #A1B2C3D4") &&
          resendCalls[0].body.html.includes("#A1B2C3D4"),
        "review moderation email includes sanitized #XXXXXXXX Order Ref row"
      );

      mockResend([{ status: 200 }, { status: 200 }]);
      await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Pat",
            _replyto: "pat@example.com",
            product: "Sleep Salve",
            orderRef: "<script>alert(1)</script>",
            rating: "4",
            review: "Nice subtle scent."
          },
          { ip: "198.51.100.65" }
        ),
        baseEnv()
      );
      ok(
        !resendCalls[0].body.text.includes("Order Ref:") &&
          !resendCalls[0].body.html.includes("<script>"),
        "invalid orderRef is dropped silently without HTML injection"
      );

      // 14. POST /api/contact order_ref forwarding, alias, escaping, length cap, and empty omission
      mockResend([{ status: 200 }, { status: 200 }]);
      const orderRefRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            topic: "general",
            name: "Devon",
            _replyto: "devon@example.com",
            order_ref: "YL-2026-889",
            message: "Can I update my shipping address?"
          },
          { ip: "198.51.100.66" }
        ),
        baseEnv()
      );
      eq(orderRefRes.status, 200, "contact with order_ref returns 200");
      eq(resendCalls.length, 2, "contact with order_ref sends notification + confirmation");
      ok(
        resendCalls[0].body.text.includes("Order Reference: YL-2026-889") &&
          resendCalls[0].body.html.includes("Order Reference") &&
          resendCalls[0].body.html.includes("YL-2026-889"),
        "contact notification includes Order Reference row in text and HTML"
      );
      ok(
        !resendCalls[1].body.text.includes("YL-2026-889") &&
          !resendCalls[1].body.html.includes("YL-2026-889"),
        "customer confirmation never echoes order_ref"
      );

      // 14b. Alias field name `order` is also accepted
      mockResend([{ status: 200 }, { status: 200 }]);
      const orderAliasRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            name: "Sloane",
            _replyto: "sloane@example.com",
            order: "YL-ALIAS-42",
            message: "Checking tracking status."
          },
          { ip: "198.51.100.67" }
        ),
        baseEnv()
      );
      eq(orderAliasRes.status, 200, "contact with order alias returns 200");
      ok(
        resendCalls[0].body.text.includes("Order Reference: YL-ALIAS-42") &&
          resendCalls[0].body.html.includes("YL-ALIAS-42"),
        "contact notification accepts `order` alias for Order Reference"
      );

      // 14c. Hostile order_ref is HTML-escaped, single-lined, and bounded in length
      mockResend([{ status: 200 }, { status: 200 }]);
      const hostileRef = `<img src=x onerror=alert(1)>\r\n${"X".repeat(100)}`;
      const escapedRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            name: "Quinn",
            _replyto: "quinn@example.com",
            order_ref: hostileRef,
            message: "Testing order ref escaping."
          },
          { ip: "198.51.100.68" }
        ),
        baseEnv()
      );
      eq(escapedRes.status, 200, "contact with hostile order_ref still succeeds safely");
      ok(
        resendCalls[0].body.html.includes("&lt;img src=x onerror=alert(1)&gt;") &&
          !resendCalls[0].body.html.includes("<img src=x"),
        "hostile order_ref is HTML-escaped in notification email"
      );
      const orderRefLine = resendCalls[0].body.text
        .split("\n")
        .find((line) => line.startsWith("Order Reference: "));
      ok(
        Boolean(orderRefLine) && orderRefLine.slice("Order Reference: ".length).length <= 64,
        "order_ref is collapsed to one line and bounded to MAX_ORDER_REF (64 chars)"
      );
      ok(
        !resendCalls[1].body.html.includes("onerror") &&
          !resendCalls[1].body.text.includes("onerror"),
        "hostile order_ref is never echoed in customer confirmation"
      );

      // 14d. Blank / whitespace-only order_ref omits the Order Reference row
      mockResend([{ status: 200 }, { status: 200 }]);
      const blankRefRes = await worker.fetch(
        makeFormRequest(
          "/api/contact",
          {
            name: "Avery",
            _replyto: "avery@example.com",
            order_ref: "   ",
            message: "Just saying hello!"
          },
          { ip: "198.51.100.69" }
        ),
        baseEnv()
      );
      eq(blankRefRes.status, 200, "contact with blank order_ref returns 200");
      ok(
        !resendCalls[0].body.text.includes("Order Reference") &&
          !resendCalls[0].body.html.includes("Order Reference"),
        "blank order_ref omits Order Reference row from notification text and HTML"
      );

      // 15. POST /api/review D1 order verification + cosmetic-safe shopper attributes
      console.log("15. Review D1 order verification and cosmetic-safe shopper attributes");
      resetSchemaMemo();
      const db = makeMemoryD1();
      await applyMigrations(db);
      const buyerEmail = "buyer.verified@example.com";
      const buyerHash = await hashEmail(buyerEmail);
      const paidSessionId = "cs_live_verified_review_order_1122aabb";
      const paidRef = shortOrderRef(paidSessionId);
      await recordOrderRow(db, {
        sessionId: paidSessionId,
        email: buyerEmail,
        emailHash: buyerHash,
        customerName: "Morgan",
        status: "delivered",
        amountTotal: 2400,
        currency: "usd",
        items: [{ productId: "sleep-salve", name: "Hush Y'all Magnesium Sleep Salve", quantity: 1 }]
      });
      const cancelledSessionId = "cs_live_cancelled_review_order_9988ccdd";
      await recordOrderRow(db, {
        sessionId: cancelledSessionId,
        email: "cancelled@example.com",
        emailHash: await hashEmail("cancelled@example.com"),
        customerName: "Jordan",
        status: "cancelled",
        amountTotal: 2400,
        currency: "usd",
        items: [{ productId: "sleep-salve", name: "Hush Y'all Magnesium Sleep Salve", quantity: 1 }]
      });
      const d1Env = () => ({ ...baseEnv(), STATE_DB: db });

      // 15a. Matched by email_hash + product without orderRef -> d1Verified: true + JSON snippet
      mockResend([{ status: 200 }, { status: 200 }]);
      const d1MatchRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Morgan",
            email: buyerEmail,
            product: "sleep-salve",
            rating: "5",
            skinType: "Dry",
            scentFeel: "Balanced",
            review: "Rich balm that melted right in before bed."
          },
          { ip: "198.51.100.70" }
        ),
        d1Env()
      );
      eq(d1MatchRes.status, 200, "D1 verified review returns 200");
      ok(
        resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${paidRef})`) &&
          resendCalls[0].body.text.includes(`Matched Order Ref: #${paidRef}`) &&
          resendCalls[0].body.text.includes("Skin Type: Dry") &&
          resendCalls[0].body.text.includes("Scent Strength: Balanced") &&
          resendCalls[0].body.html.includes("d1Verified: true"),
        "D1 verified moderation email includes verification badge, matched ref, and attributes"
      );
      const snippetMatch = resendCalls[0].body.text.match(
        /site-reviews\.json snippet:\n(\{[\s\S]*?\n\})/
      );
      ok(Boolean(snippetMatch), "moderation email includes formatted site-reviews.json JSON block");
      const parsedSnippet = snippetMatch ? JSON.parse(snippetMatch[1]) : {};
      eq(parsedSnippet.verifiedBuyer, true, "verified JSON snippet sets verifiedBuyer: true");
      eq(
        parsedSnippet.orderRef,
        `#${paidRef}`,
        "verified JSON snippet includes matched short orderRef"
      );
      eq(parsedSnippet.skinType, "Dry", "verified JSON snippet includes skinType");
      eq(parsedSnippet.scentFeel, "Balanced", "verified JSON snippet includes scentFeel");
      ok(
        Boolean(snippetMatch) && !snippetMatch[1].includes(buyerEmail),
        "site-reviews.json snippet never leaks raw customer email"
      );

      // 15b. Matched via explicit orderRef + email_hash path
      mockResend([{ status: 200 }, { status: 200 }]);
      const d1RefRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Morgan",
            email: buyerEmail,
            product: "Hush Y'all Magnesium Sleep Salve",
            orderRef: `#${paidRef.toLowerCase()}`,
            rating: "5",
            review: "Confirming with my 8-character order code."
          },
          { ip: "198.51.100.71" }
        ),
        d1Env()
      );
      eq(d1RefRes.status, 200, "D1 verified review with orderRef returns 200");
      ok(
        resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${paidRef})`) &&
          resendCalls[0].body.text.includes(`Matched Order Ref: #${paidRef}`),
        "D1 lookup by short orderRef + email_hash verifies matching order"
      );

      // 15c. Unmatched product for known email -> d1Verified: false, verifiedBuyer: false, no orderRef
      mockResend([{ status: 200 }, { status: 200 }]);
      const wrongProdRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Morgan",
            email: buyerEmail,
            product: "beard-salve",
            orderRef: paidRef,
            rating: "4",
            review: "Trying another product I haven't ordered yet."
          },
          { ip: "198.51.100.72" }
        ),
        d1Env()
      );
      eq(wrongProdRes.status, 200, "unmatched product review still submits with 200");
      ok(
        resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
        "wrong product for buyer email reports d1Verified: false"
      );
      const unverifiedMatch = resendCalls[0].body.text.match(
        /site-reviews\.json snippet:\n(\{[\s\S]*?\n\})/
      );
      const unverifiedSnippet = unverifiedMatch ? JSON.parse(unverifiedMatch[1]) : {};
      eq(
        unverifiedSnippet.verifiedBuyer,
        false,
        "unmatched JSON snippet defaults verifiedBuyer to false"
      );
      eq(
        "orderRef" in unverifiedSnippet,
        false,
        "unmatched JSON snippet omits orderRef even if user submitted one"
      );

      // 15d. Cancelled order is not verified
      mockResend([{ status: 200 }, { status: 200 }]);
      const cancelledRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Jordan",
            email: "cancelled@example.com",
            product: "sleep-salve",
            rating: "5",
            review: "Testing cancelled order exclusion."
          },
          { ip: "198.51.100.73" }
        ),
        d1Env()
      );
      eq(cancelledRes.status, 200, "cancelled order review submits with 200");
      ok(
        resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
        "cancelled order is never marked d1Verified: true"
      );

      // 15e. Strict allowlist validation rejects unknown skinType / scentFeel with HTTP 400
      mockResend([]);
      const badSkinRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Alex",
            product: "sleep-salve",
            rating: "5",
            skinType: "Eczema-prone",
            review: "Testing medical skinType rejection."
          },
          { ip: "198.51.100.74" }
        ),
        d1Env()
      );
      eq(badSkinRes.status, 400, "unknown skinType returns HTTP 400");
      const badSkinBody = await badSkinRes.json();
      ok(
        badSkinBody.ok === false && /skin type/i.test(badSkinBody.error || ""),
        "unknown skinType returns clear error message"
      );
      eq(resendCalls.length, 0, "unknown skinType does not send Resend email");

      mockResend([]);
      const badScentRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Alex",
            product: "sleep-salve",
            rating: "5",
            scentFeel: "Overpowering",
            review: "Testing unknown scentFeel rejection."
          },
          { ip: "198.51.100.75" }
        ),
        d1Env()
      );
      eq(badScentRes.status, 400, "unknown scentFeel returns HTTP 400");
      const badScentBody = await badScentRes.json();
      ok(
        badScentBody.ok === false && /scent/i.test(badScentBody.error || ""),
        "unknown scentFeel returns clear error message"
      );
      eq(resendCalls.length, 0, "unknown scentFeel does not send Resend email");

      function parseReviewSnippet(text) {
        const match = String(text || "").match(/site-reviews\.json snippet:\n(\{[\s\S]*?\n\})/);
        return match ? JSON.parse(match[1]) : null;
      }

      // 15f. Direct unit assertions: verifyReviewAgainstD1Orders fails closed on missing STATE_DB or empty emailHash
      const expectedUnverified = {
        d1Verified: false,
        matchedOrderRef: "",
        matchedProductId: ""
      };
      eq(
        await verifyReviewAgainstD1Orders({}, { emailHash: buyerHash, product: "sleep-salve" }),
        expectedUnverified,
        "verifyReviewAgainstD1Orders fails closed when STATE_DB is missing"
      );
      eq(
        await verifyReviewAgainstD1Orders(null, { emailHash: buyerHash, product: "sleep-salve" }),
        expectedUnverified,
        "verifyReviewAgainstD1Orders fails closed when env is null"
      );
      eq(
        await verifyReviewAgainstD1Orders(d1Env(), { emailHash: "", product: "sleep-salve" }),
        expectedUnverified,
        "verifyReviewAgainstD1Orders fails closed when emailHash is empty"
      );

      // 15g. Whole-shop review ("General / whole shop") matches any non-cancelled order with items
      const wholeShopEmail = "wholeshop.buyer@example.com";
      const wholeShopSessionId = "cs_live_wholeshop_review_order_2233eeff";
      const wholeShopRef = shortOrderRef(wholeShopSessionId);
      await recordOrderRow(db, {
        sessionId: wholeShopSessionId,
        email: wholeShopEmail,
        emailHash: await hashEmail(wholeShopEmail),
        customerName: "Taylor",
        status: "delivered",
        amountTotal: 1800,
        currency: "usd",
        items: [{ productId: "sleep-salve", name: "Hush Y'all Magnesium Sleep Salve", quantity: 1 }]
      });
      mockResend([{ status: 200 }, { status: 200 }]);
      const wholeShopRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Taylor",
            email: wholeShopEmail,
            product: "General / whole shop",
            rating: "5",
            review: "Love everything from this shop."
          },
          { ip: "198.51.100.76" }
        ),
        d1Env()
      );
      eq(wholeShopRes.status, 200, "whole-shop D1 review returns 200");
      ok(
        resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${wholeShopRef})`) &&
          resendCalls[0].body.text.includes(`Matched Order Ref: #${wholeShopRef}`),
        "whole-shop review verifies against buyer's non-cancelled D1 order"
      );
      const wholeShopSnippet = parseReviewSnippet(resendCalls[0].body.text);
      eq(
        wholeShopSnippet && wholeShopSnippet.verifiedBuyer,
        true,
        "whole-shop review snippet sets verifiedBuyer: true"
      );
      eq(
        wholeShopSnippet && wholeShopSnippet.orderRef,
        `#${wholeShopRef}`,
        "whole-shop review snippet includes matched short orderRef"
      );

      // 15h. Composite order matching: boxProductIds, bundleVariants, and variant-suffixed itemName prefixes
      const boxEmail = "box.buyer@example.com";
      const boxSessionId = "cs_live_box_review_order_3344aabb";
      const boxRef = shortOrderRef(boxSessionId);
      await recordOrderRow(db, {
        sessionId: boxSessionId,
        email: boxEmail,
        emailHash: await hashEmail(boxEmail),
        customerName: "Casey",
        status: "delivered",
        amountTotal: 4500,
        currency: "usd",
        items: [
          {
            productId: "custom-box",
            name: "Build-a-Box (3 items)",
            kind: "custom-box",
            quantity: 1,
            boxProductIds: ["sleep-salve", "beard-salve", "lip-balm"]
          }
        ]
      });
      mockResend([{ status: 200 }, { status: 200 }]);
      const boxRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Casey",
            email: boxEmail,
            product: "Beard Salve",
            productId: "beard-salve",
            rating: "5",
            review: "Picked this inside my custom box and loved it."
          },
          { ip: "198.51.100.77" }
        ),
        d1Env()
      );
      eq(boxRes.status, 200, "boxProductIds review returns 200");
      ok(
        resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${boxRef})`) &&
          resendCalls[0].body.text.includes(`Matched Order Ref: #${boxRef}`),
        "boxProductIds composite item verifies buyer review"
      );
      const boxSnippet = parseReviewSnippet(resendCalls[0].body.text);
      eq(
        boxSnippet && boxSnippet.verifiedBuyer,
        true,
        "boxProductIds review snippet sets verifiedBuyer: true"
      );
      eq(
        boxSnippet && boxSnippet.orderRef,
        `#${boxRef}`,
        "boxProductIds review snippet includes matched orderRef"
      );

      const bundleEmail = "bundle.buyer@example.com";
      const bundleSessionId = "cs_live_bundle_review_order_4455ccdd";
      const bundleRef = shortOrderRef(bundleSessionId);
      await recordOrderRow(db, {
        sessionId: bundleSessionId,
        email: bundleEmail,
        emailHash: await hashEmail(bundleEmail),
        customerName: "Riley",
        status: "delivered",
        amountTotal: 3800,
        currency: "usd",
        items: [
          {
            productId: "self-care-bundle",
            name: "Southern Goth Gift Set",
            kind: "gift-set",
            quantity: 1,
            bundleVariants: {
              "lip-balm": "Peppermint",
              "sugar-scrub": "Lavender"
            }
          }
        ]
      });
      mockResend([{ status: 200 }, { status: 200 }]);
      const bundleRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Riley",
            email: bundleEmail,
            product: "Sugar Scrub",
            productId: "sugar-scrub",
            rating: "5",
            review: "Got this in the gift set and it smells amazing."
          },
          { ip: "198.51.100.78" }
        ),
        d1Env()
      );
      eq(bundleRes.status, 200, "bundleVariants review returns 200");
      ok(
        resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${bundleRef})`) &&
          resendCalls[0].body.text.includes(`Matched Order Ref: #${bundleRef}`),
        "bundleVariants composite item verifies buyer review"
      );
      const bundleSnippet = parseReviewSnippet(resendCalls[0].body.text);
      eq(
        bundleSnippet && bundleSnippet.verifiedBuyer,
        true,
        "bundleVariants review snippet sets verifiedBuyer: true"
      );
      eq(
        bundleSnippet && bundleSnippet.orderRef,
        `#${bundleRef}`,
        "bundleVariants review snippet includes matched orderRef"
      );

      // Variant-suffixed item.name prefix matching: hyphen (" -"), parenthesis (" ("), em-dash (" \u2014")
      const variantCases = [
        {
          label: "hyphen",
          email: "variant.hyphen@example.com",
          sessionId: "cs_live_variant_hyphen_5566aabb",
          itemName: "Hush Y'all Magnesium Sleep Salve - 2 oz Tin",
          reviewedProduct: "Hush Y'all Magnesium Sleep Salve",
          ip: "198.51.100.79"
        },
        {
          label: "parenthesis",
          email: "variant.paren@example.com",
          sessionId: "cs_live_variant_paren_6677ccdd",
          itemName: "Y'all Glow Body Oil (4 oz Bottle)",
          reviewedProduct: "Y'all Glow Body Oil",
          ip: "198.51.100.80"
        },
        {
          label: "em-dash",
          email: "variant.emdash@example.com",
          sessionId: "cs_live_variant_emdash_7788eeff",
          itemName: "Southern Goth Bath Soak \u2014 Lavender",
          reviewedProduct: "Southern Goth Bath Soak",
          ip: "198.51.100.81"
        }
      ];
      for (const vc of variantCases) {
        const vcRef = shortOrderRef(vc.sessionId);
        await recordOrderRow(db, {
          sessionId: vc.sessionId,
          email: vc.email,
          emailHash: await hashEmail(vc.email),
          customerName: "Sam",
          status: "delivered",
          amountTotal: 2200,
          currency: "usd",
          items: [{ productId: "", name: vc.itemName, quantity: 1 }]
        });
        mockResend([{ status: 200 }, { status: 200 }]);
        const vcRes = await worker.fetch(
          makeFormRequest(
            "/api/review",
            {
              name: "Sam",
              email: vc.email,
              product: vc.reviewedProduct,
              rating: "5",
              review: `Testing ${vc.label} variant suffix match.`
            },
            { ip: vc.ip }
          ),
          d1Env()
        );
        eq(vcRes.status, 200, `variant-suffixed (${vc.label}) review returns 200`);
        ok(
          resendCalls[0].body.text.includes(`D1 Verification: d1Verified: true (#${vcRef})`) &&
            resendCalls[0].body.text.includes(`Matched Order Ref: #${vcRef}`),
          `variant-suffixed (${vc.label}) itemName prefix verifies buyer review`
        );
        const vcSnippet = parseReviewSnippet(resendCalls[0].body.text);
        eq(
          vcSnippet && vcSnippet.verifiedBuyer,
          true,
          `variant-suffixed (${vc.label}) snippet sets verifiedBuyer: true`
        );
        eq(
          vcSnippet && vcSnippet.orderRef,
          `#${vcRef}`,
          `variant-suffixed (${vc.label}) snippet includes matched orderRef`
        );
      }

      // 15i. Excluded order statuses: refunded and disputed_lost are never verified
      const excludedStatusCases = [
        {
          status: "refunded",
          email: "refunded.buyer@example.com",
          sessionId: "cs_live_refunded_review_order_8899aabb",
          ip: "198.51.100.82"
        },
        {
          status: "disputed_lost",
          email: "disputed.buyer@example.com",
          sessionId: "cs_live_disputed_review_order_9900ccdd",
          ip: "198.51.100.83"
        }
      ];
      for (const ec of excludedStatusCases) {
        await recordOrderRow(db, {
          sessionId: ec.sessionId,
          email: ec.email,
          emailHash: await hashEmail(ec.email),
          customerName: "Quinn",
          status: ec.status,
          amountTotal: 2400,
          currency: "usd",
          items: [
            { productId: "sleep-salve", name: "Hush Y'all Magnesium Sleep Salve", quantity: 1 }
          ]
        });
        mockResend([{ status: 200 }, { status: 200 }]);
        const ecRes = await worker.fetch(
          makeFormRequest(
            "/api/review",
            {
              name: "Quinn",
              email: ec.email,
              product: "sleep-salve",
              rating: "5",
              review: `Testing ${ec.status} order exclusion.`
            },
            { ip: ec.ip }
          ),
          d1Env()
        );
        eq(ecRes.status, 200, `${ec.status} order review submits with 200`);
        ok(
          resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
          `${ec.status} order reports d1Verified: false`
        );
        const ecSnippet = parseReviewSnippet(resendCalls[0].body.text);
        eq(
          ecSnippet && ecSnippet.verifiedBuyer,
          false,
          `${ec.status} order snippet sets verifiedBuyer: false`
        );
        eq(
          Boolean(ecSnippet && "orderRef" in ecSnippet),
          false,
          `${ec.status} order snippet omits orderRef`
        );
      }

      // 15j. Fail-closed D1 errors (both listOrders and orderRef paths), missing STATE_DB, and missing email
      const throwingDb = {
        prepare() {
          throw new Error("Simulated D1 outage");
        }
      };
      const throwingEnv = () => ({ ...baseEnv(), STATE_DB: throwingDb });
      const origConsoleError = console.error;
      const capturedD1Errors = [];
      console.error = (...args) => capturedD1Errors.push(args.join(" "));
      try {
        // Direct unit calls with throwing STATE_DB on both listOrders and orderRef lookup paths
        eq(
          await verifyReviewAgainstD1Orders(throwingEnv(), {
            emailHash: buyerHash,
            product: "sleep-salve"
          }),
          expectedUnverified,
          "verifyReviewAgainstD1Orders fails closed when D1 throws on listOrders path"
        );
        eq(
          await verifyReviewAgainstD1Orders(throwingEnv(), {
            emailHash: buyerHash,
            orderRef: `#${paidRef}`,
            product: "sleep-salve"
          }),
          expectedUnverified,
          "verifyReviewAgainstD1Orders fails closed when D1 throws on orderRef lookup path"
        );

        // End-to-end POST /api/review with throwing STATE_DB (listOrders path)
        mockResend([{ status: 200 }, { status: 200 }]);
        const d1ErrListRes = await worker.fetch(
          makeFormRequest(
            "/api/review",
            {
              name: "Devon",
              email: "d1err.list@example.com",
              product: "sleep-salve",
              rating: "5",
              review: "Review submitted during D1 listOrders outage."
            },
            { ip: "198.51.100.84" }
          ),
          throwingEnv()
        );
        eq(
          d1ErrListRes.status,
          200,
          "POST /api/review returns 200 (not 500) when D1 listOrders throws"
        );
        ok(
          resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
          "D1 listOrders error reports d1Verified: false in notification email"
        );
        const d1ErrListSnippet = parseReviewSnippet(resendCalls[0].body.text);
        eq(
          d1ErrListSnippet && d1ErrListSnippet.verifiedBuyer,
          false,
          "D1 listOrders error sets verifiedBuyer: false in snippet"
        );
        eq(
          Boolean(d1ErrListSnippet && "orderRef" in d1ErrListSnippet),
          false,
          "D1 listOrders error omits orderRef from snippet"
        );

        // End-to-end POST /api/review with throwing STATE_DB (orderRef lookup path)
        mockResend([{ status: 200 }, { status: 200 }]);
        const d1ErrRefRes = await worker.fetch(
          makeFormRequest(
            "/api/review",
            {
              name: "Devon",
              email: "d1err.ref@example.com",
              product: "sleep-salve",
              orderRef: `#${paidRef}`,
              rating: "5",
              review: "Review with orderRef submitted during D1 outage."
            },
            { ip: "198.51.100.85" }
          ),
          throwingEnv()
        );
        eq(
          d1ErrRefRes.status,
          200,
          "POST /api/review returns 200 (not 500) when D1 orderRef lookup throws"
        );
        ok(
          resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
          "D1 orderRef error reports d1Verified: false in notification email"
        );
        const d1ErrRefSnippet = parseReviewSnippet(resendCalls[0].body.text);
        eq(
          d1ErrRefSnippet && d1ErrRefSnippet.verifiedBuyer,
          false,
          "D1 orderRef error sets verifiedBuyer: false in snippet"
        );
        eq(
          Boolean(d1ErrRefSnippet && "orderRef" in d1ErrRefSnippet),
          false,
          "D1 orderRef error omits orderRef from snippet"
        );
      } finally {
        console.error = origConsoleError;
      }
      ok(
        capturedD1Errors.length >= 4 &&
          capturedD1Errors.every((msg) => msg.includes("D1 order verification unavailable")),
        "throwing D1 stub logs fail-closed warning for each caught D1 error"
      );

      // End-to-end POST /api/review with no STATE_DB binding
      mockResend([{ status: 200 }, { status: 200 }]);
      const noDbRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Avery",
            email: "nodb.buyer@example.com",
            product: "sleep-salve",
            rating: "5",
            review: "Review submitted when STATE_DB is not bound."
          },
          { ip: "198.51.100.86" }
        ),
        baseEnv()
      );
      eq(noDbRes.status, 200, "POST /api/review without STATE_DB binding returns 200");
      ok(
        resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
        "missing STATE_DB binding reports d1Verified: false"
      );
      const noDbSnippet = parseReviewSnippet(resendCalls[0].body.text);
      eq(
        noDbSnippet && noDbSnippet.verifiedBuyer,
        false,
        "missing STATE_DB binding sets verifiedBuyer: false in snippet"
      );
      eq(
        Boolean(noDbSnippet && "orderRef" in noDbSnippet),
        false,
        "missing STATE_DB binding omits orderRef from snippet"
      );

      // End-to-end POST /api/review with STATE_DB bound but no email provided
      mockResend([{ status: 200 }]);
      const noEmailRes = await worker.fetch(
        makeFormRequest(
          "/api/review",
          {
            name: "Rowan",
            product: "sleep-salve",
            rating: "5",
            review: "Anonymous review with no email address."
          },
          { ip: "198.51.100.87" }
        ),
        d1Env()
      );
      eq(noEmailRes.status, 200, "POST /api/review without email returns 200");
      ok(
        resendCalls[0].body.text.includes("D1 Verification: d1Verified: false"),
        "review without email skips D1 lookup and reports d1Verified: false"
      );
      const noEmailSnippet = parseReviewSnippet(resendCalls[0].body.text);
      eq(
        noEmailSnippet && noEmailSnippet.verifiedBuyer,
        false,
        "review without email sets verifiedBuyer: false in snippet"
      );
      eq(
        Boolean(noEmailSnippet && "orderRef" in noEmailSnippet),
        false,
        "review without email omits orderRef from snippet"
      );

      {
        console.log(
          "\n16. Authenticated orders-session review drawer flow (Turnstile bypass, 10/hr quota, 401 fail-closed, D1 order_signals markers)"
        );
        const { sealSubject, signToken } = await import("../workers/state/magic-link.js");
        const { ORDERS_SESSION_PURPOSE } = await import("../workers/routes/orders-session.js");
        const { recordOrder } = await import("../workers/state/retention.js");

        const authSecret = "test-orders-review-secret-key-0123456789abcdef";
        const boxEmail = "box.reviewer@example.com";
        const boxEmailHash = await hashEmail(boxEmail);
        const boxSessionId = "cs_test_box_review_55556666";
        const boxRef = shortOrderRef(boxSessionId);
        const boxProducts = [
          "sleep-salve",
          "backroad-soak",
          "tallow-balm",
          "rosemary-beard-oil",
          "cedarwood-scrub"
        ];
        await recordOrder(db, {
          orderId: boxSessionId,
          email: boxEmail,
          productIds: boxProducts
        });
        await recordOrderRow(db, {
          sessionId: boxSessionId,
          email: boxEmail,
          placedAt: 1735000000,
          currency: "usd",
          amountTotalCents: 6500,
          status: "delivered",
          items: [
            {
              productId: "pick-and-mix",
              name: "Pick & Mix 5-Item Box",
              quantity: 1,
              unitCents: 6500,
              boxProductIds: boxProducts
            }
          ]
        });

        const validSession = await signToken(authSecret, {
          subject: await sealSubject(authSecret, boxEmailHash),
          purpose: ORDERS_SESSION_PURPOSE,
          ttlSeconds: 1800
        });
        const expiredSession = await signToken(authSecret, {
          subject: await sealSubject(authSecret, boxEmailHash),
          purpose: ORDERS_SESSION_PURPOSE,
          ttlSeconds: 60,
          now: Date.now() - 120 * 1000
        });
        const wrongPurposeToken = await signToken(authSecret, {
          subject: await sealSubject(authSecret, boxEmailHash),
          purpose: "orders",
          ttlSeconds: 1800
        });

        const authEnv = (rlOverride) => ({
          ...d1Env(),
          MAGIC_LINK_SECRET: authSecret,
          TURNSTILE_SECRET_KEY: "test-turnstile-secret-should-be-skipped-for-orders-session",
          RATE_LIMIT_COUNTER: rlOverride || makeRateLimiter()
        });

        // Invalid, expired, malformed, and wrong-purpose Bearer tokens fail closed with 401
        for (const [label, authHeader] of [
          ["invalid token", "Bearer v1.bogus.token"],
          ["expired session token", `Bearer ${expiredSession.token}`],
          ["wrong-purpose token", `Bearer ${wrongPurposeToken.token}`],
          ["malformed header", "Basic dXNlcjpwYXNz"]
        ]) {
          mockResend([]);
          const badRes = await worker.fetch(
            makeFormRequest(
              "/api/review",
              {
                name: "Morgan R.",
                product: "Sleep Salve",
                productId: "sleep-salve",
                orderRef: boxRef,
                rating: "5",
                review: "Great balm."
              },
              { ip: "198.51.100.90", headers: { Authorization: authHeader } }
            ),
            authEnv()
          );
          eq(badRes.status, 401, `POST /api/review rejects ${label} with HTTP 401`);
          eq(resendCalls.length, 0, `POST /api/review sends zero emails on ${label}`);
        }

        // Submit all 5 items in one session with TURNSTILE_SECRET_KEY enabled and NO Turnstile token:
        // every item succeeds, resolves email server-side, marks d1Verified: true, and persists marker.
        const sharedLimiter = makeRateLimiter();
        const boxEnv = authEnv(sharedLimiter);
        for (let i = 0; i < boxProducts.length; i++) {
          const pid = boxProducts[i];
          mockResend([{ status: 200 }, { status: 200 }]);
          const r = await worker.fetch(
            makeFormRequest(
              "/api/review",
              {
                name: "Morgan R.",
                product: pid,
                productId: pid,
                orderRef: boxRef,
                rating: "5",
                scentFeel: "Subtle",
                review: `Honest review #${i + 1} for ${pid}.`
              },
              {
                ip: "198.51.100.91",
                headers: { Authorization: `Bearer ${validSession.token}` }
              }
            ),
            boxEnv
          );
          eq(r.status, 200, `authenticated box item ${i + 1}/5 returns 200 without Turnstile`);
          const body = await r.json();
          eq(body.ok, true, `box item ${i + 1}/5 ok: true`);
          eq(body.sent, true, `box item ${i + 1}/5 sent: true`);
          eq(body.d1Verified, true, `box item ${i + 1}/5 resolves d1Verified: true`);
          eq(body.reviewedProductId, pid, `box item ${i + 1}/5 returns reviewedProductId`);
          eq(resendCalls.length, 2, `box item ${i + 1}/5 sends shop copy + resolved buyer ack`);
          eq(
            resendCalls[1].body.to[0],
            boxEmail,
            `box item ${i + 1}/5 confirmation goes to server-resolved email`
          );
        }

        // Verify all 5 markers were written to order_signals under review:<emailHash>
        const markerRows = await db
          .prepare(
            "SELECT order_id, email, product_ids, categories, placed_at FROM order_signals WHERE email_hash = ?"
          )
          .bind(`review:${boxEmailHash}`)
          .all();
        eq(
          (markerRows.results || []).length,
          5,
          "all 5 submitted box items are recorded in order_signals"
        );
        ok(
          (markerRows.results || []).every((row) => row.email === "" && row.placed_at === 0),
          "review markers keep email empty and placed_at = 0 so order queries never collide"
        );

        // Authenticated quota allows up to 10/hour and throttles the 11th with 429
        for (let i = 5; i < 10; i++) {
          mockResend([{ status: 200 }, { status: 200 }]);
          const r = await worker.fetch(
            makeFormRequest(
              "/api/review",
              {
                name: "Morgan R.",
                product: "sleep-salve",
                productId: "sleep-salve",
                orderRef: boxRef,
                rating: "4",
                review: `Extra review #${i + 1}.`
              },
              {
                ip: "198.51.100.91",
                headers: { Authorization: `Bearer ${validSession.token}` }
              }
            ),
            boxEnv
          );
          eq(r.status, 200, `authenticated review ${i + 1}/10 allowed within 10/hr quota`);
        }
        mockResend([]);
        const eleventhRes = await worker.fetch(
          makeFormRequest(
            "/api/review",
            {
              name: "Morgan R.",
              product: "sleep-salve",
              productId: "sleep-salve",
              orderRef: boxRef,
              rating: "4",
              review: "11th review should hit authenticated 10/hr cap."
            },
            {
              ip: "198.51.100.91",
              headers: { Authorization: `Bearer ${validSession.token}` }
            }
          ),
          boxEnv
        );
        eq(eleventhRes.status, 429, "11th authenticated review in one hour hits 429 rate limit");
      }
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

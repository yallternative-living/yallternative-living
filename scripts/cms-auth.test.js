/**
 * @fileoverview Unit tests for the CMS sign-in Worker (cms-auth/sveltia-auth.js).
 *
 * The Worker mints a GitHub token with real write access to this repository,
 * and until now nothing exercised it at all. These tests cover the four
 * behaviours the 2026-09-01 audit called out (Medium: "OAuth worker requests
 * classic `repo` scope and honours an attacker-supplied `?scope=`"; Low:
 * "origin check compares hostname only; CSRF cookie regex anchored with \b;
 * the token is minted before the origin check and never revoked on failure"):
 *
 *   1. `?scope=` from the caller is ignored; the scope is fixed server-side.
 *   2. The popup only postMessages a token to a full https origin on the
 *      allowlist -- scheme and port included, not just the hostname.
 *   3. The CSRF cookie is matched on a real cookie boundary, and is cleared by
 *      the callback response.
 *   4. An untrusted opener causes the just-issued token to be revoked at
 *      GitHub rather than left live.
 *
 * The Worker is an ES module with a single default export, so the popup script
 * it returns is exercised by running it in a `vm` context with a fake window --
 * which is also the only way to test the origin check, since that check runs in
 * the browser.
 *
 * Run: node scripts/cms-auth.test.js
 */

const vm = require("vm");

const workerModule = require("../cms-auth/sveltia-auth.js");
const worker = workerModule.default || workerModule;

const ENV = {
  GITHUB_CLIENT_ID: "Iv1_test_client_id",
  GITHUB_CLIENT_SECRET: "test_client_secret",
  ALLOWED_DOMAINS: "yallternativeliving.com,*.yallternativeliving.com"
};

const CSRF = "0123456789abcdef0123456789abcdef";

let passed = 0;
let failed = 0;

function assert(condition, label, detail) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}${detail ? ` -- ${detail}` : ""}`);
  }
}

function eq(actual, expected, label) {
  assert(
    actual === expected,
    label,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
  );
}

function get(url, headers) {
  return worker.fetch(new Request(url, { method: "GET", headers: headers || {} }), ENV);
}

/**
 * Pull the popup handshake script out of a /callback response body.
 * @param {string} html
 * @return {string}
 */
function extractScript(html) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("callback response carried no inline script");
  return m[1];
}

/**
 * Run the popup script against a fake browser and deliver one "authorizing:"
 * message from `openerOrigin`.
 * @param {string} script
 * @param {string} openerOrigin
 * @return {{posted: !Array, beacons: !Array, fetches: !Array, closed: boolean}}
 */
function runPopup(script, openerOrigin) {
  const posted = [];
  const beacons = [];
  const fetches = [];
  const listeners = [];
  const state = { closed: false };

  const sandbox = {
    console,
    URL,
    JSON,
    RegExp,
    Promise,
    window: {
      opener: {
        postMessage: (message, targetOrigin) => posted.push({ message, targetOrigin })
      },
      addEventListener: (type, fn) => listeners.push({ type, fn }),
      close: () => {
        state.closed = true;
      }
    },
    navigator: {
      sendBeacon: (url, blob) => {
        beacons.push({ url, body: blob && blob.parts ? blob.parts.join("") : String(blob) });
        return true;
      }
    },
    Blob: class {
      constructor(parts, options) {
        this.parts = parts;
        this.type = options && options.type;
      }
    },
    fetch: (url, init) => {
      fetches.push({ url, init });
      return Promise.resolve({ ok: true });
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);

  const listener = listeners.find((l) => l.type === "message");
  if (!listener) throw new Error("popup script registered no message listener");
  listener.fn({ data: "authorizing:github", origin: openerOrigin, source: sandbox.window.opener });

  return { posted, beacons, fetches, closed: state.closed };
}

(async () => {
  console.log("Running cms-auth/sveltia-auth.js unit tests...\n");

  // =========================================================================
  console.log("--- 1. The GitHub scope is fixed server-side ---");
  // =========================================================================
  {
    const res = await get("https://cms-auth.example/auth");
    eq(res.status, 302, "/auth redirects to GitHub");
    const location = new URL(res.headers.get("Location"));
    eq(location.hostname, "github.com", "/auth redirects to github.com");
    eq(
      location.searchParams.get("scope"),
      "public_repo",
      "default scope is public_repo, not classic repo"
    );
  }
  {
    const res = await get("https://cms-auth.example/auth?scope=repo,admin:org,delete_repo");
    const location = new URL(res.headers.get("Location"));
    eq(
      location.searchParams.get("scope"),
      "public_repo",
      "an attacker-supplied ?scope= is ignored"
    );
    assert(
      /csrf-token=github_[0-9a-f]{32};/.test(res.headers.get("Set-Cookie") || ""),
      "/auth sets the HttpOnly CSRF cookie"
    );
    const cookie = res.headers.get("Set-Cookie") || "";
    assert(
      cookie.includes("HttpOnly") && cookie.includes("Secure") && cookie.includes("SameSite=Lax"),
      "CSRF cookie is HttpOnly + Secure + SameSite=Lax"
    );
  }

  // =========================================================================
  console.log("\n--- 2. CSRF cookie matching is anchored on a cookie boundary ---");
  // =========================================================================
  {
    // A cookie whose VALUE ends in "csrf-token=github_<32 hex>". The old \b
    // anchor matched inside it, so any page that could set a cookie on the
    // domain could choose the `state` the callback would accept.
    const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
      Cookie: `junk=xcsrf-token=github_${CSRF}`
    });
    const html = await res.text();
    assert(
      html.includes("CSRF_DETECTED") || html.includes("UNSUPPORTED_PROVIDER"),
      "a csrf-token substring inside another cookie's value is not accepted",
      html.slice(0, 200)
    );
    assert(!html.includes('"token"'), "no token is issued on the rejected path");
  }
  {
    const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}wrong`, {
      Cookie: `csrf-token=github_${CSRF}`
    });
    const html = await res.text();
    assert(html.includes("CSRF_DETECTED"), "a state that does not match the cookie is rejected");
  }
  {
    // A genuine second cookie in front of ours must still parse.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ json: async () => ({ access_token: "gho_test_token" }) });
    let res;
    try {
      res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
        Cookie: `theme=dark; csrf-token=github_${CSRF}; other=1`
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    const html = await res.text();
    assert(
      html.includes("gho_test_token"),
      "a valid CSRF cookie among other cookies is accepted",
      html.slice(0, 200)
    );
    assert(
      (res.headers.get("Set-Cookie") || "").includes("Max-Age=0"),
      "the callback response clears the single-use CSRF cookie"
    );
    eq(res.headers.get("Cache-Control"), "no-store", "the token page is never cached");
  }
  {
    const res = await get("https://cms-auth.example/callback");
    assert(
      (res.headers.get("Set-Cookie") || "").includes("Max-Age=0"),
      "the CSRF cookie is cleared on the failure path too"
    );
  }

  // =========================================================================
  console.log("\n--- 3. The popup compares full origins, https only ---");
  // =========================================================================
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ access_token: "gho_test_token" }) });
  let callbackHtml;
  try {
    const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
      Cookie: `csrf-token=github_${CSRF}`
    });
    callbackHtml = await res.text();
  } finally {
    globalThis.fetch = originalFetch;
  }
  const script = extractScript(callbackHtml);

  const trusted = ["https://yallternativeliving.com", "https://www.yallternativeliving.com"];
  trusted.forEach((origin) => {
    const run = runPopup(script, origin);
    const delivered = run.posted.filter((p) => p.targetOrigin === origin);
    assert(
      delivered.length === 1 && delivered[0].message.includes("gho_test_token"),
      `token IS delivered to the allowlisted origin ${origin}`,
      JSON.stringify(run.posted)
    );
    assert(run.closed, `popup closes after delivering to ${origin}`);
    eq(run.beacons.length, 0, `no revocation for the allowlisted origin ${origin}`);
  });

  const untrusted = [
    // Right host, wrong scheme -- trivially spoofable on a hostile network.
    "http://yallternativeliving.com",
    // Right host, explicit port: a different origin as far as postMessage cares.
    "https://yallternativeliving.com:8443",
    // Suffix and prefix lookalikes.
    "https://yallternativeliving.com.evil.example",
    "https://evil-yallternativeliving.com",
    "https://evil.example",
    "null"
  ];
  untrusted.forEach((origin) => {
    const run = runPopup(script, origin);
    const delivered = run.posted.filter((p) => p.message.includes("gho_test_token"));
    eq(delivered.length, 0, `token is NOT delivered to ${origin}`);
    assert(!run.closed, `popup does not report success to ${origin}`);
  });

  // =========================================================================
  console.log("\n--- 4. A token offered to an untrusted opener is revoked ---");
  // =========================================================================
  let revokeTicket;
  {
    const run = runPopup(script, "https://evil.example");
    const calls = run.beacons.concat(
      run.fetches.map((f) => ({ url: f.url, body: f.init && f.init.body }))
    );
    eq(calls.length, 1, "exactly one revocation request is made");
    eq(calls[0].url, "/revoke", "revocation is posted to the Worker's /revoke endpoint");
    const payload = JSON.parse(calls[0].body);
    eq(payload.token, "gho_test_token", "the revocation carries the token that was withheld");
    assert(
      typeof payload.ticket === "string" && payload.ticket.includes("."),
      "the revocation carries a signed single-use ticket"
    );
    revokeTicket = payload.ticket;
    assert(
      typeof payload.reason === "string" && payload.reason.includes("https://evil.example"),
      "the revocation names the untrusted origin"
    );
  }
  {
    // Without a valid signed ticket, /revoke refuses unauthenticated callers.
    const unauthRes = await worker.fetch(
      new Request("https://cms-auth.example/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "github",
          token: "gho_test_token",
          reason: "forged"
        })
      }),
      ENV
    );
    eq(unauthRes.status, 400, "/revoke rejects requests missing an HMAC ticket");
    const forgedRes = await worker.fetch(
      new Request("https://cms-auth.example/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "github",
          token: "gho_test_token",
          ticket: "9999999999999.deadbeef",
          reason: "forged"
        })
      }),
      ENV
    );
    eq(forgedRes.status, 403, "/revoke rejects requests with a forged HMAC ticket");
  }
  {
    // And with the valid signed ticket, the endpoint calls GitHub's token-deletion API.
    const seen = [];
    const originalGlobalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      seen.push({ url, init });
      return { status: 204 };
    };
    let res;
    try {
      res = await worker.fetch(
        new Request("https://cms-auth.example/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "github",
            token: "gho_test_token",
            ticket: revokeTicket,
            reason: "untrusted_origin:https://evil.example"
          })
        }),
        ENV
      );
    } finally {
      globalThis.fetch = originalGlobalFetch;
    }

    eq(res.status, 204, "POST /revoke succeeds");
    eq(seen.length, 1, "POST /revoke calls GitHub exactly once");
    eq(
      seen[0].url,
      `https://api.github.com/applications/${ENV.GITHUB_CLIENT_ID}/token`,
      "revocation targets DELETE /applications/{client_id}/token"
    );
    eq(seen[0].init.method, "DELETE", "revocation uses the DELETE verb");
    eq(
      seen[0].init.headers.Authorization,
      `Basic ${Buffer.from(`${ENV.GITHUB_CLIENT_ID}:${ENV.GITHUB_CLIENT_SECRET}`).toString("base64")}`,
      "revocation authenticates as the OAuth app (client_id:client_secret)"
    );
    eq(
      JSON.parse(seen[0].init.body).access_token,
      "gho_test_token",
      "revocation sends the token to delete"
    );
  }
  {
    const res = await worker.fetch(
      new Request("https://cms-auth.example/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "github" })
      }),
      ENV
    );
    eq(res.status, 400, "POST /revoke without a token is a 400");
  }
  {
    const res = await get("https://cms-auth.example/revoke");
    eq(res.status, 404, "GET /revoke is not routed");
  }

  // =========================================================================
  console.log("\n--- 5. Fail-closed when ALLOWED_DOMAINS is empty ---");
  // =========================================================================
  {
    const originalGlobalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ json: async () => ({ access_token: "gho_test_token" }) });
    let html;
    try {
      const res = await worker.fetch(
        new Request(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
          headers: { Cookie: `csrf-token=github_${CSRF}` }
        }),
        { ...ENV, ALLOWED_DOMAINS: "" }
      );
      html = await res.text();
    } finally {
      globalThis.fetch = originalGlobalFetch;
    }
    const run = runPopup(extractScript(html), "https://yallternativeliving.com");
    eq(
      run.posted.filter((p) => p.message.includes("gho_test_token")).length,
      0,
      "with no ALLOWED_DOMAINS configured, no origin is trusted"
    );
  }

  // =========================================================================
  console.log("\n--- 6. Plain-language callback errors and GitHub cancellation ---");
  // =========================================================================
  {
    // GitHub sends ?error=access_denied when the editor clicks Cancel.
    const res = await get(
      `https://cms-auth.example/callback?error=access_denied&error_description=The+user+has+denied+your+application+access.&state=${CSRF}`,
      { Cookie: `csrf-token=github_${CSRF}` }
    );
    const html = await res.text();
    assert(html.includes('"ACCESS_DENIED"'), "access_denied sets errorCode ACCESS_DENIED");
    assert(
      html.includes("Sign-in was canceled on GitHub."),
      "access_denied shows a plain-English cancellation message in the page body"
    );
    assert(
      !html.includes("AUTH_CODE_MISSING"),
      "access_denied is not misreported as AUTH_CODE_MISSING"
    );
    assert(!html.includes('"token"'), "access_denied issues no token");
    assert(
      (res.headers.get("Set-Cookie") || "").includes("Max-Age=0"),
      "access_denied clears the CSRF cookie"
    );
    const csp = res.headers.get("Content-Security-Policy") || "";
    assert(
      csp.startsWith("default-src 'none'; script-src 'sha256-") &&
        csp.includes(
          "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        ),
      "error page preserves the strict Content-Security-Policy header"
    );
  }
  {
    // Cancellation still gives a clear message even if the 10-minute cookie expired.
    const res = await get("https://cms-auth.example/callback?error=access_denied");
    const html = await res.text();
    assert(
      html.includes('"ACCESS_DENIED"') && html.includes("Sign-in was canceled on GitHub."),
      "access_denied works cleanly even after the CSRF cookie expires"
    );
  }
  {
    // Expired/missing CSRF cookie keeps UNSUPPORTED_PROVIDER with plain-English guidance.
    const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`);
    const html = await res.text();
    assert(
      html.includes('"UNSUPPORTED_PROVIDER"'),
      "expired cookie keeps UNSUPPORTED_PROVIDER errorCode"
    );
    assert(
      html.includes("Your sign-in session expired (sign-in links last 10 minutes)"),
      "expired cookie renders plain-English session-expired guidance"
    );
    assert(
      !html.includes("Invalid or missing provider."),
      "expired cookie no longer exposes technical provider jargon"
    );
  }
  {
    // Duplicate-tab state mismatch keeps CSRF_DETECTED with plain-English guidance.
    const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}other`, {
      Cookie: `csrf-token=github_${CSRF}`
    });
    const html = await res.text();
    assert(html.includes('"CSRF_DETECTED"'), "duplicate-tab mismatch keeps CSRF_DETECTED");
    assert(
      html.includes("another sign-in tab was opened"),
      "duplicate-tab mismatch explains the likely cause in plain English"
    );
    assert(
      !html.includes("Potential CSRF attack detected"),
      "duplicate-tab mismatch no longer shows developer jargon"
    );
  }
  {
    // Missing authorization code keeps AUTH_CODE_MISSING with plain-English guidance.
    const res = await get(`https://cms-auth.example/callback?state=${CSRF}`, {
      Cookie: `csrf-token=github_${CSRF}`
    });
    const html = await res.text();
    assert(html.includes('"AUTH_CODE_MISSING"'), "missing code keeps AUTH_CODE_MISSING");
    assert(
      html.includes("GitHub didn&#39;t complete the sign-in request."),
      "missing code renders escaped plain-English guidance in HTML"
    );
  }
  {
    // handleAuth errors also use plain English while keeping errorCode contracts.
    const badProviderRes = await get("https://cms-auth.example/auth?provider=bitbucket");
    const badProviderHtml = await badProviderRes.text();
    assert(
      badProviderHtml.includes('"UNSUPPORTED_PROVIDER"') &&
        badProviderHtml.includes("sign in with GitHub"),
      "/auth unsupported provider returns plain-English guidance with UNSUPPORTED_PROVIDER"
    );

    const noClientRes = await worker.fetch(new Request("https://cms-auth.example/auth"), {
      ...ENV,
      GITHUB_CLIENT_ID: ""
    });
    const noClientHtml = await noClientRes.text();
    assert(
      noClientHtml.includes('"MISCONFIGURED"') &&
        noClientHtml.includes("contact the site administrator"),
      "/auth missing client ID returns plain-English guidance with MISCONFIGURED"
    );
  }

  // =========================================================================
  console.log("\n--- 7. Token exchange errors are normalized and logged safely ---");
  // =========================================================================
  {
    const logged = [];
    const originalGlobalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    console.error = (...args) => logged.push(args.join(" "));
    globalThis.fetch = async () => ({
      status: 200,
      json: async () => ({
        error: "bad_verification_code",
        error_description: "The code passed is incorrect or expired."
      })
    });
    let html;
    try {
      const res = await get(`https://cms-auth.example/callback?code=stale_code&state=${CSRF}`, {
        Cookie: `csrf-token=github_${CSRF}`
      });
      html = await res.text();
    } finally {
      globalThis.fetch = originalGlobalFetch;
      console.error = originalConsoleError;
    }
    assert(
      html.includes('"TOKEN_REQUEST_FAILED"'),
      "bad_verification_code keeps TOKEN_REQUEST_FAILED"
    );
    assert(
      html.includes("Your GitHub sign-in code expired or was already used."),
      "bad_verification_code renders plain-English expired-code guidance"
    );
    assert(
      !html.includes("The code passed is incorrect or expired."),
      "raw GitHub error_description is not surfaced verbatim to editors"
    );
    assert(
      logged.some((line) => line.includes("bad_verification_code")),
      "raw GitHub error code is logged with console.error for debugging"
    );
    assert(
      logged.every(
        (line) => !line.includes(ENV.GITHUB_CLIENT_SECRET) && !line.includes("stale_code")
      ),
      "token exchange error logs never include client secrets or codes"
    );
  }
  {
    const logged = [];
    const originalGlobalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    console.error = (...args) => logged.push(args.join(" "));
    globalThis.fetch = async () => ({
      status: 401,
      json: async () => ({
        error: "incorrect_client_credentials",
        error_description: "The client_id and/or client_secret passed are incorrect."
      })
    });
    let html;
    try {
      const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
        Cookie: `csrf-token=github_${CSRF}`
      });
      html = await res.text();
    } finally {
      globalThis.fetch = originalGlobalFetch;
      console.error = originalConsoleError;
    }
    assert(
      html.includes('"TOKEN_REQUEST_FAILED"') &&
        html.includes("contact the site administrator") &&
        !html.includes("client_secret"),
      "incorrect_client_credentials maps to plain-English config guidance"
    );
    assert(
      logged.some((line) => line.includes("incorrect_client_credentials")),
      "incorrect_client_credentials logs raw GitHub error code"
    );
  }
  {
    const logged = [];
    const originalGlobalFetch = globalThis.fetch;
    const originalConsoleError = console.error;
    console.error = (...args) => logged.push(args.join(" "));
    globalThis.fetch = async () => {
      throw new TypeError("network down");
    };
    let html;
    try {
      const res = await get(`https://cms-auth.example/callback?code=abc&state=${CSRF}`, {
        Cookie: `csrf-token=github_${CSRF}`
      });
      html = await res.text();
    } finally {
      globalThis.fetch = originalGlobalFetch;
      console.error = originalConsoleError;
    }
    assert(
      html.includes('"TOKEN_REQUEST_FAILED"') &&
        html.includes("Couldn&#39;t reach GitHub to finish signing in."),
      "network failure maps to plain-English connectivity guidance with TOKEN_REQUEST_FAILED"
    );
    assert(logged.length === 1, "network failure logs once via console.error");
  }

  // =========================================================================
  console.log("\n--- 8. HTML escaping and /admin recovery link in outputHTML ---");
  // =========================================================================
  {
    const xssPayload = `<img src=x onerror="alert('xss')">&</script>`;
    const res = await workerModule.outputHTML({
      provider: "github",
      status: "error",
      content: { provider: "github", error: xssPayload, errorCode: "TEST" },
      allowedDomains: ENV.ALLOWED_DOMAINS
    });
    const html = await res.text();
    const beforeScript = html.split("<script>")[0];
    assert(
      !beforeScript.includes("<img") && !beforeScript.includes("</script>"),
      "content.error cannot inject raw HTML tags into the error body"
    );
    assert(
      beforeScript.includes(
        "&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;&lt;/script&gt;"
      ),
      "outputHTML escapes all HTML special characters (&, <, >, \", ') in content.error"
    );
    assert(
      beforeScript.includes('href="https://yallternativeliving.com/admin"'),
      "error page renders the https://<domain>/admin recovery link from ALLOWED_DOMAINS"
    );
  }
  {
    // Leading wildcard is skipped in favor of the first non-wildcard domain.
    const res = await workerModule.outputHTML({
      provider: "github",
      status: "error",
      content: { provider: "github", error: "Something went wrong.", errorCode: "TEST" },
      allowedDomains: "*.yallternativeliving.com, yallternativeliving.com"
    });
    const html = await res.text();
    assert(
      html.includes('href="https://yallternativeliving.com/admin"'),
      "recovery link skips leading wildcard entries and uses the first concrete domain"
    );
  }
  {
    // Fail-closed: empty or wildcard-only ALLOWED_DOMAINS omits the /admin link.
    const emptyRes = await workerModule.outputHTML({
      provider: "github",
      status: "error",
      content: { provider: "github", error: "Something went wrong.", errorCode: "TEST" },
      allowedDomains: ""
    });
    const emptyHtml = await emptyRes.text();
    assert(!emptyHtml.includes("<a href="), "empty ALLOWED_DOMAINS omits the /admin recovery link");

    const wildcardRes = await workerModule.outputHTML({
      provider: "github",
      status: "error",
      content: { provider: "github", error: "Something went wrong.", errorCode: "TEST" },
      allowedDomains: "*.yallternativeliving.com"
    });
    const wildcardHtml = await wildcardRes.text();
    assert(
      !wildcardHtml.includes("<a href="),
      "wildcard-only ALLOWED_DOMAINS omits the /admin recovery link"
    );
  }
  {
    // Success pages do not render an error heading or /admin recovery link.
    const successRes = await workerModule.outputHTML({
      provider: "github",
      status: "success",
      content: { provider: "github", token: "gho_test_token" },
      allowedDomains: ENV.ALLOWED_DOMAINS
    });
    const successHtml = await successRes.text();
    const beforeScript = successHtml.split("<script>")[0];
    assert(
      beforeScript.includes("Signed in. You can close this window.") &&
        !beforeScript.includes("<a href="),
      "success page keeps the concise signed-in message without a /admin link"
    );
  }

  console.log("\n==================================================");
  console.log(`cms-auth.test.js: ${passed} passed, ${failed} failed`);
  console.log("==================================================");
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("cms-auth test suite crashed:", err);
  process.exit(1);
});

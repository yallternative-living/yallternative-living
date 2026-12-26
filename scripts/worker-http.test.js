/**
 * @fileoverview Unit tests for workers/routes/http.js helpers.
 *
 * clientIp() picks the rate-limit bucket for every public Worker route. The
 * 2026-09-09 audit found it read the FIRST X-Forwarded-For entry -- the one a
 * caller writes -- so every per-IP limit was a limit per string the caller
 * chose. These pin the hop that is trusted now.
 *
 * Run: node scripts/worker-http.test.js
 */

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`
    );
  }
}

function req(headers) {
  return new Request("https://example.test/api/order-status", { method: "POST", headers });
}

async function runWorkerHttpTests() {
  const {
    clientIp,
    stripControlChars,
    cleanText,
    bearerToken,
    clientErrorBody,
    ClientError,
    readJson
  } = await import("../workers/routes/http.js");

  // clientErrorBody: the shopper-safe body -- the message, plus any details a
  // ClientError carried, and never a `details` key that overwrites the message.
  eq(
    clientErrorBody(new Error("Standard error")),
    { error: "Standard error" },
    "standard Error object yields only the message"
  );
  eq(
    clientErrorBody(new ClientError("No details")),
    { error: "No details" },
    "ClientError without details yields only the message"
  );
  eq(
    clientErrorBody(new ClientError("Sold out", 409, { unavailable: true })),
    { unavailable: true, error: "Sold out" },
    "ClientError details are included in the output"
  );
  eq(
    clientErrorBody(new ClientError("Not overwritten", 400, { error: "I tried" })),
    { error: "Not overwritten" },
    "ClientError details cannot overwrite the main error message"
  );
  eq(
    clientErrorBody({ message: "Fake error", details: null }),
    { error: "Fake error" },
    "handles null details correctly"
  );

  // ClientError cause forwarding: preserved on err.cause, never serialized to shoppers.
  const rootCause = new SyntaxError("Unexpected token } in JSON");
  const withCause = new ClientError("Bad payload", 400, { field: "email" }, { cause: rootCause });
  eq(withCause.cause === rootCause, true, "ClientError preserves options.cause on err.cause");
  eq(withCause.status, 400, "ClientError preserves status when options.cause is provided");
  eq(
    clientErrorBody(withCause),
    { field: "email", error: "Bad payload" },
    "clientErrorBody never leaks err.cause to shoppers"
  );

  let readJsonErr = null;
  try {
    await readJson(
      new Request("https://example.test/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-valid-json"
      }),
      "Invalid checkout payload."
    );
  } catch (err) {
    readJsonErr = err;
  }
  eq(readJsonErr instanceof ClientError, true, "readJson throws ClientError on malformed JSON");
  eq(readJsonErr && readJsonErr.status, 400, "readJson ClientError keeps status 400");
  eq(
    readJsonErr && readJsonErr.cause instanceof SyntaxError,
    true,
    "readJson attaches the JSON SyntaxError as err.cause"
  );
  eq(
    clientErrorBody(readJsonErr),
    { error: "Invalid checkout payload." },
    "readJson HTTP body stays shopper-safe and omits err.cause"
  );

  // stripControlChars
  eq(
    stripControlChars("hello world"),
    "hello world",
    "stripControlChars leaves normal string alone"
  );
  eq(stripControlChars("  hello world  "), "hello world", "stripControlChars trims whitespace");
  eq(stripControlChars(null), "", "stripControlChars handles null");
  eq(stripControlChars(undefined), "", "stripControlChars handles undefined");
  eq(stripControlChars(""), "", "stripControlChars handles empty string");
  eq(stripControlChars("hello\x00world"), "helloworld", "stripControlChars strips null byte (x00)");
  eq(stripControlChars("hello\x08world"), "helloworld", "stripControlChars strips backspace (x08)");
  eq(
    stripControlChars("hello\x0Bworld"),
    "helloworld",
    "stripControlChars strips vertical tab (x0B)"
  );
  eq(
    stripControlChars("hello\x1Fworld"),
    "helloworld",
    "stripControlChars strips unit separator (x1F)"
  );
  eq(stripControlChars("hello\x7Fworld"), "helloworld", "stripControlChars strips DEL (x7F)");
  eq(
    stripControlChars("a\rb\nc\td"),
    "a\rb\nc\td",
    "stripControlChars leaves CR, LF, and tab intact"
  );
  eq(
    stripControlChars("\r\n\t  a  \r\n\t"),
    "a",
    "stripControlChars trims leading/trailing whitespace including CR, LF, and tab"
  );

  // cleanText: replaces ASCII control chars with spaces, trims, and truncates to max
  eq(
    cleanText("  hello\x00world  ", 50),
    "hello world",
    "cleanText replaces control char with space"
  );
  eq(cleanText("abcdef", 4), "abcd", "cleanText truncates to max length");
  eq(cleanText(null, 20), "", "cleanText handles null");
  eq(cleanText(undefined, 20), "", "cleanText handles undefined");
  eq(cleanText("a\nb\tc", 20), "a\nb\tc", "cleanText preserves newline and tab");

  // bearerToken: strict /^Bearer\s+(\S+)$/i parsing
  eq(
    bearerToken(req({ Authorization: "Bearer tok_abc.123" })),
    "tok_abc.123",
    "bearerToken extracts standard Bearer token"
  );
  eq(
    bearerToken(req({ Authorization: "  bearer   tok_xyz  " })),
    "tok_xyz",
    "bearerToken is case-insensitive and trims outer whitespace"
  );
  eq(
    bearerToken(req({ Authorization: "Bearer tok with spaces" })),
    "",
    "bearerToken rejects tokens containing internal whitespace"
  );
  eq(
    bearerToken(req({ Authorization: "Basic dXNlcjpwYXNz" })),
    "",
    "bearerToken ignores non-Bearer schemes"
  );
  eq(bearerToken(req({})), "", "bearerToken returns empty string when header is absent");

  // Through Netlify: Netlify appends the shopper, Cloudflare appends Netlify.
  eq(
    clientIp(
      req({ "X-Forwarded-For": "203.0.113.5, 198.51.100.20", "CF-Connecting-IP": "198.51.100.20" })
    ),
    "203.0.113.5",
    "the entry before Cloudflare's own append is the client"
  );
  eq(
    clientIp(
      req({
        "X-Forwarded-For": "1.2.3.4, 203.0.113.5, 198.51.100.20",
        "CF-Connecting-IP": "198.51.100.20"
      })
    ),
    "203.0.113.5",
    "a caller-prepended entry is ignored in favour of the hop Netlify added"
  );
  eq(
    clientIp(
      req({
        "X-Forwarded-For": "   1.2.3.4 ,203.0.113.5 , 198.51.100.20 ",
        "CF-Connecting-IP": "198.51.100.20"
      })
    ),
    "203.0.113.5",
    "whitespace around entries does not matter"
  );

  // Direct to the Cloudflare route: nothing left after the strip, so the
  // address Cloudflare itself saw is the key.
  eq(
    clientIp(req({ "X-Forwarded-For": "203.0.113.5", "CF-Connecting-IP": "203.0.113.5" })),
    "203.0.113.5",
    "direct traffic keys on CF-Connecting-IP"
  );
  eq(clientIp(req({ "CF-Connecting-IP": "203.0.113.5" })), "203.0.113.5", "...with no XFF at all");

  // No Cloudflare header (unit tests, local dev): the last XFF entry.
  eq(clientIp(req({ "X-Forwarded-For": "203.0.113.5" })), "203.0.113.5", "single XFF entry");
  eq(
    clientIp(req({ "X-Forwarded-For": "1.2.3.4, 203.0.113.5" })),
    "203.0.113.5",
    "last XFF entry without a Cloudflare header"
  );
  eq(clientIp(req({})), "unknown", "nothing at all is 'unknown', never empty");

  // Oversized entries cannot be used as a key.
  const long = "x".repeat(60);
  eq(
    clientIp(
      req({ "X-Forwarded-For": `${long}, 203.0.113.5`, "CF-Connecting-IP": "198.51.100.20" })
    ),
    "203.0.113.5",
    "an over-long entry is skipped"
  );
  eq(
    clientIp(req({ "X-Forwarded-For": long, "CF-Connecting-IP": "198.51.100.20" })),
    "198.51.100.20",
    "...and only over-long entries fall back to CF-Connecting-IP"
  );

  console.log(`\nworker-http.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  return { passed, failed };
}

if (require.main === module) {
  runWorkerHttpTests().catch((err) => {
    console.error("Worker http test suite error:", err);
    process.exit(1);
  });
}

module.exports = { runWorkerHttpTests };

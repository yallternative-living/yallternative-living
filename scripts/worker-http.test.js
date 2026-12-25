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
  const { clientIp, stripControlChars, clientErrorBody, ClientError, readJson } =
    await import("../workers/routes/http.js");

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

  // Traffic reaches the Worker directly through Cloudflare (workers_dev = false,
  // no Netlify proxy hop). CF-Connecting-IP is always authoritative and
  // X-Forwarded-For is ignored unconditionally.
  eq(
    clientIp(
      req({ "X-Forwarded-For": "203.0.113.5, 198.51.100.20", "CF-Connecting-IP": "198.51.100.20" })
    ),
    "198.51.100.20",
    "CF-Connecting-IP wins even when X-Forwarded-For carries another IP"
  );
  eq(
    clientIp(
      req({
        "X-Forwarded-For": "1.2.3.4, 203.0.113.5, 198.51.100.20",
        "CF-Connecting-IP": "198.51.100.20"
      })
    ),
    "198.51.100.20",
    "arbitrary caller-supplied X-Forwarded-For chains are ignored"
  );
  eq(
    clientIp(
      req({
        "X-Forwarded-For": "   1.2.3.4 ,203.0.113.5 ",
        "CF-Connecting-IP": "  203.0.113.11  "
      })
    ),
    "203.0.113.11",
    "CF-Connecting-IP is trimmed and X-Forwarded-For is ignored"
  );
  eq(
    clientIp(req({ "X-Forwarded-For": "203.0.113.5", "CF-Connecting-IP": "203.0.113.5" })),
    "203.0.113.5",
    "direct traffic keys on CF-Connecting-IP"
  );
  eq(clientIp(req({ "CF-Connecting-IP": "203.0.113.5" })), "203.0.113.5", "...with no XFF at all");

  // Without CF-Connecting-IP, X-Forwarded-For is still never trusted.
  eq(
    clientIp(req({ "X-Forwarded-For": "203.0.113.5" })),
    "unknown",
    "X-Forwarded-For alone is ignored and returns 'unknown'"
  );
  eq(
    clientIp(req({ "X-Forwarded-For": "1.2.3.4, 203.0.113.5" })),
    "unknown",
    "multi-hop X-Forwarded-For without CF-Connecting-IP returns 'unknown'"
  );
  eq(clientIp(req({})), "unknown", "nothing at all is 'unknown', never empty");
  eq(
    clientIp(req({ "CF-Connecting-IP": "   " })),
    "unknown",
    "whitespace-only CF-Connecting-IP returns 'unknown'"
  );

  // Oversized CF-Connecting-IP is length-capped at 45 characters (max IPv6 length).
  const long = "x".repeat(60);
  eq(
    clientIp(req({ "CF-Connecting-IP": long, "X-Forwarded-For": "203.0.113.5" })),
    "x".repeat(45),
    "CF-Connecting-IP is length-capped at 45 characters"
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

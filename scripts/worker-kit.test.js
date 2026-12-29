/**
 * @fileoverview Direct unit tests for `workers/routes/kit.js`:
 *   - `kitSubscriberStatus(env, email)`
 *   - `kitSubscribe(env, email, options)`
 *
 * Uses only mocked `global.fetch` responses and static inputs -- zero live
 * network calls and zero reads from live `assets/data/*.json`.
 *
 * Run: node scripts/worker-kit.test.js
 */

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

async function withMockFetch(handler, fn) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, opts) => {
    const entry = { url: String(url), opts: opts || {} };
    calls.push(entry);
    return handler(entry, calls.length - 1);
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => data
  };
}

function badJsonResponse({ ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON");
    }
  };
}

async function testKitSubscriberStatus(kit) {
  console.log("\n1. kitSubscriberStatus");
  const { kitSubscriberStatus, KIT_API_BASE } = kit;

  // Missing / non-string / whitespace-only API key -> "unconfigured" with no fetch
  for (const [label, env] of [
    ["null env", null],
    ["undefined env", undefined],
    ["empty env", {}],
    ["non-string key", { KIT_API_KEY: 12345 }],
    ["whitespace-only key", { KIT_API_KEY: "   \t  " }]
  ]) {
    await withMockFetch(
      () => {
        throw new Error("fetch should not be called when unconfigured");
      },
      async (calls) => {
        eq(
          await kitSubscriberStatus(env, "reader@example.com"),
          "unconfigured",
          `${label} returns "unconfigured"`
        );
        eq(calls.length, 0, `${label} makes zero fetch calls`);
      }
    );
  }

  // Empty / whitespace-only / null email -> "not-subscribed" with no fetch
  for (const [label, email] of [
    ["empty string", ""],
    ["whitespace only", "   "],
    ["null email", null],
    ["undefined email", undefined]
  ]) {
    await withMockFetch(
      () => {
        throw new Error("fetch should not be called for empty email");
      },
      async (calls) => {
        eq(
          await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, email),
          "not-subscribed",
          `${label} returns "not-subscribed"`
        );
        eq(calls.length, 0, `${label} makes zero fetch calls`);
      }
    );
  }

  // Network error -> null
  await withMockFetch(
    async () => {
      throw new Error("ECONNRESET");
    },
    async (calls) => {
      eq(
        await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
        null,
        "network error fails closed with null"
      );
      eq(calls.length, 1, "attempted one fetch before network error");
    }
  );

  // Null response or non-2xx responses -> null
  for (const [label, response] of [
    ["null response", null],
    ["401 unauthorized", jsonResponse({ error: "unauthorized" }, { ok: false, status: 401 })],
    ["429 rate limited", jsonResponse({ error: "slow down" }, { ok: false, status: 429 })],
    ["500 server error", jsonResponse({ error: "boom" }, { ok: false, status: 500 })]
  ]) {
    await withMockFetch(
      async () => response,
      async () => {
        eq(
          await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
          null,
          `${label} fails closed with null`
        );
      }
    );
  }

  // Invalid JSON -> null
  await withMockFetch(
    async () => badJsonResponse({ ok: true, status: 200 }),
    async () => {
      eq(
        await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
        null,
        "invalid JSON body fails closed with null"
      );
    }
  );

  // Non-array subscribers payloads -> null
  for (const [label, payload] of [
    ["null JSON body", null],
    ["missing subscribers key", {}],
    ["subscribers is object", { subscribers: {} }],
    ["subscribers is string", { subscribers: "none" }],
    ["subscribers is null", { subscribers: null }]
  ]) {
    await withMockFetch(
      async () => jsonResponse(payload),
      async () => {
        eq(
          await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
          null,
          `${label} fails closed with null`
        );
      }
    );
  }

  // Case + whitespace normalization, URL encoding, headers, and active match
  await withMockFetch(
    async () =>
      jsonResponse({
        subscribers: [
          null,
          { email_address: 42, state: "active" },
          { email_address: "other@example.com", state: "active" },
          { email_address: "  Alice+Tag@Example.COM ", state: "active" }
        ]
      }),
    async (calls) => {
      eq(
        await kitSubscriberStatus({ KIT_API_KEY: "  kit_live_key  " }, "  ALICE+tag@example.com  "),
        "active",
        "matches active subscriber after case and whitespace normalization"
      );
      eq(calls.length, 1, "issues one GET request to Kit");
      eq(
        calls[0].url,
        `${KIT_API_BASE}/subscribers?email_address=alice%2Btag%40example.com&status=all`,
        "URL-encodes normalized email_address and passes status=all"
      );
      eq(
        calls[0].opts.headers,
        { Accept: "application/json", "X-Kit-Api-Key": "kit_live_key" },
        "sends Accept and trimmed X-Kit-Api-Key headers"
      );
    }
  );

  // Empty subscribers array or non-matching address -> "not-subscribed"
  await withMockFetch(
    async () => jsonResponse({ subscribers: [] }),
    async () => {
      eq(
        await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "nobody@example.com"),
        "not-subscribed",
        "empty subscribers array returns not-subscribed"
      );
    }
  );

  // Non-active states must all return "not-subscribed"
  for (const state of ["inactive", "cancelled", "bounced", "complained"]) {
    await withMockFetch(
      async () =>
        jsonResponse({
          subscribers: [{ id: 1, email_address: "reader@example.com", state }]
        }),
      async () => {
        eq(
          await kitSubscriberStatus({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
          "not-subscribed",
          `subscriber with state "${state}" returns "not-subscribed"`
        );
      }
    );
  }
}

async function testKitSubscribe(kit) {
  console.log("\n2. kitSubscribe");
  const { kitSubscribe, KIT_API_BASE, KIT_FORM_BASE } = kit;

  // Empty / whitespace / missing email -> error with no fetch
  for (const [label, email] of [
    ["empty string", ""],
    ["whitespace only", "  \n "],
    ["null email", null]
  ]) {
    await withMockFetch(
      () => {
        throw new Error("fetch should not be called for empty email");
      },
      async (calls) => {
        eq(
          await kitSubscribe({ KIT_API_KEY: "kit_key", KIT_FORM_ID: "9867317" }, email),
          { ok: false, state: "error" },
          `empty email (${label}) fails closed with error`
        );
        eq(calls.length, 0, `empty email (${label}) makes zero fetch calls`);
      }
    );
  }

  // Unconfigured (neither KIT_API_KEY nor KIT_FORM_ID / options.formId)
  for (const [label, env, opts] of [
    ["empty env", {}, undefined],
    ["whitespace key and formId", { KIT_API_KEY: "  ", KIT_FORM_ID: "  " }, { formId: " " }],
    ["null env and null options", null, null]
  ]) {
    await withMockFetch(
      () => {
        throw new Error("fetch should not be called when unconfigured");
      },
      async (calls) => {
        eq(
          await kitSubscribe(env, "reader@example.com", opts),
          { ok: false, state: "unconfigured" },
          `unconfigured (${label}) returns { ok: false, state: "unconfigured" }`
        );
        eq(calls.length, 0, `unconfigured (${label}) makes zero fetch calls`);
      }
    );
  }

  // --- Public form fallback (no KIT_API_KEY, KIT_FORM_ID or options.formId set) ---

  await withMockFetch(
    async () => jsonResponse({ status: "success" }),
    async (calls) => {
      eq(
        await kitSubscribe({ KIT_FORM_ID: "  9867317  " }, "  Reader+One@Example.COM "),
        { ok: true, state: "form-fallback" },
        "public form fallback succeeds on 2xx JSON success body"
      );
      eq(calls.length, 1, "public form fallback makes one POST request");
      eq(
        calls[0].url,
        `${KIT_FORM_BASE}/9867317/subscriptions`,
        "public form fallback posts to app.kit.com/forms/{id}/subscriptions"
      );
      eq(calls[0].opts.method, "POST", "public form fallback uses POST");
      eq(
        calls[0].opts.headers,
        { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        "public form fallback sends form-urlencoded headers"
      );
      eq(
        calls[0].opts.body,
        "email_address=reader%2Bone%40example.com",
        "public form fallback sends normalized form-encoded email_address"
      );
    }
  );

  // options.formId overrides env.KIT_FORM_ID in fallback mode and URL-encodes special chars
  await withMockFetch(
    async () => jsonResponse({ errors: [] }),
    async (calls) => {
      eq(
        await kitSubscribe({ KIT_FORM_ID: "111" }, "reader@example.com", { formId: "form/222" }),
        { ok: true, state: "form-fallback" },
        "public form fallback accepts empty errors array and honors options.formId"
      );
      eq(
        calls[0].url,
        `${KIT_FORM_BASE}/form%2F222/subscriptions`,
        "options.formId overrides env.KIT_FORM_ID and is URL-encoded"
      );
    }
  );

  // Public form fallback accepts non-JSON 2xx responses (e.g. HTML redirect/thank-you page)
  await withMockFetch(
    async () => badJsonResponse({ ok: true, status: 200 }),
    async () => {
      eq(
        await kitSubscribe({ KIT_FORM_ID: "9867317" }, "reader@example.com"),
        { ok: true, state: "form-fallback" },
        "public form fallback accepts non-JSON 2xx response"
      );
    }
  );

  // Public form fallback fails closed on network error, non-2xx, and JSON error payloads
  await withMockFetch(
    async () => {
      throw new Error("network down");
    },
    async () => {
      eq(
        await kitSubscribe({ KIT_FORM_ID: "9867317" }, "reader@example.com"),
        { ok: false, state: "error" },
        "public form fallback fails closed on network error"
      );
    }
  );

  await withMockFetch(
    async () => jsonResponse({ status: "error" }, { ok: false, status: 502 }),
    async () => {
      eq(
        await kitSubscribe({ KIT_FORM_ID: "9867317" }, "reader@example.com"),
        { ok: false, state: "error" },
        "public form fallback fails closed on non-2xx status"
      );
    }
  );

  for (const [label, payload] of [
    ["status === 'error'", { status: "error" }],
    ["error string", { error: "invalid address" }],
    ["non-empty errors array", { errors: ["Invalid email"] }],
    ["truthy non-array errors", { errors: "blocked" }]
  ]) {
    await withMockFetch(
      async () => jsonResponse(payload),
      async () => {
        eq(
          await kitSubscribe({ KIT_FORM_ID: "9867317" }, "reader@example.com"),
          { ok: false, state: "error" },
          `public form fallback fails closed on 2xx error body (${label})`
        );
      }
    );
  }

  // --- Kit v4 API mode (KIT_API_KEY configured) ---

  // POST /v4/subscribers network error and non-2xx
  await withMockFetch(
    async () => {
      throw new Error("socket hang up");
    },
    async () => {
      eq(
        await kitSubscribe({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
        { ok: false, state: "error" },
        "POST /v4/subscribers network error fails closed"
      );
    }
  );

  for (const [label, response] of [
    ["null response", null],
    ["422 unprocessable", jsonResponse({ errors: ["bad email"] }, { ok: false, status: 422 })],
    ["500 server error", jsonResponse({}, { ok: false, status: 500 })]
  ]) {
    await withMockFetch(
      async () => response,
      async () => {
        eq(
          await kitSubscribe({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
          { ok: false, state: "error" },
          `POST /v4/subscribers ${label} fails closed`
        );
      }
    );
  }

  // POST /v4/subscribers unreadable or invalid 2xx JSON fails closed (never defaults to active)
  for (const [label, response] of [
    ["unreadable JSON", badJsonResponse({ ok: true, status: 201 })],
    ["null JSON body", jsonResponse(null, { ok: true, status: 200 })],
    ["array JSON body", jsonResponse([], { ok: true, status: 200 })],
    ["primitive JSON body", jsonResponse("ok", { ok: true, status: 200 })],
    ["2xx error payload", jsonResponse({ errors: ["Rate limit"] }, { ok: true, status: 200 })]
  ]) {
    await withMockFetch(
      async () => response,
      async (calls) => {
        eq(
          await kitSubscribe(
            { KIT_API_KEY: "kit_key", KIT_FORM_ID: "9867317" },
            "reader@example.com"
          ),
          { ok: false, state: "error" },
          `POST /v4/subscribers ${label} fails closed without attaching to form`
        );
        eq(calls.length, 1, `POST /v4/subscribers ${label} does not issue follow-up form attach`);
      }
    );
  }

  // Every Kit subscriber state is preserved and normalized (no coercion of non-active to active)
  for (const [rawState, expectedState] of [
    ["active", "active"],
    ["inactive", "inactive"],
    ["bounced", "bounced"],
    ["complained", "complained"],
    ["cancelled", "cancelled"],
    ["  Bounced  ", "bounced"],
    ["  CANCELLED ", "cancelled"],
    ["Pending_Review", "pending_review"]
  ]) {
    const sub = { id: 101, email_address: "reader@example.com", state: rawState };
    await withMockFetch(
      async () => jsonResponse({ subscriber: sub }, { ok: true, status: 201 }),
      async (calls) => {
        const result = await kitSubscribe({ KIT_API_KEY: " kit_v4_key " }, " Reader@Example.COM ");
        eq(
          result,
          { ok: true, state: expectedState, subscriber: sub },
          `preserves normalized subscriber state "${rawState}" -> "${expectedState}"`
        );
        eq(calls.length, 1, `single POST /v4/subscribers call for state "${rawState}"`);
        eq(calls[0].url, `${KIT_API_BASE}/subscribers`, "calls /v4/subscribers");
        eq(calls[0].opts.method, "POST", "uses POST");
        eq(
          calls[0].opts.headers,
          {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Kit-Api-Key": "kit_v4_key"
          },
          "sends JSON and trimmed X-Kit-Api-Key headers"
        );
        eq(
          JSON.parse(calls[0].opts.body),
          { email_address: "reader@example.com" },
          "sends normalized email_address in JSON body"
        );
      }
    );
  }

  // Valid JSON object without explicit subscriber.state defaults to "active"
  await withMockFetch(
    async () => jsonResponse({ subscriber: { id: 7, email_address: "reader@example.com" } }),
    async () => {
      eq(
        await kitSubscribe({ KIT_API_KEY: "kit_key" }, "reader@example.com"),
        {
          ok: true,
          state: "active",
          subscriber: { id: 7, email_address: "reader@example.com" }
        },
        "valid JSON object omitting subscriber.state defaults to active"
      );
    }
  );

  // --- Kit v4 form attachment (POST /v4/forms/{id}/subscribers) ---

  // Adopts explicit subscriber state from form attachment response
  for (const formState of ["inactive", "bounced", "complained", "cancelled", "active"]) {
    const initialSub = { id: 50, email_address: "reader@example.com", state: "active" };
    const formSub = { id: 50, email_address: "reader@example.com", state: formState };
    await withMockFetch(
      async (_entry, idx) =>
        idx === 0
          ? jsonResponse({ subscriber: initialSub }, { ok: true, status: 201 })
          : jsonResponse({ subscriber: formSub }, { ok: true, status: 201 }),
      async (calls) => {
        const result = await kitSubscribe(
          { KIT_API_KEY: "kit_key", KIT_FORM_ID: "9867317" },
          "reader@example.com"
        );
        eq(
          result,
          { ok: true, state: formState, subscriber: formSub },
          `form attachment adopts explicit state "${formState}" from form response`
        );
        eq(calls.length, 2, `issues subscriber create + form attach for "${formState}"`);
        eq(
          calls[1].url,
          `${KIT_API_BASE}/forms/9867317/subscribers`,
          "attaches subscriber to /v4/forms/{id}/subscribers"
        );
        eq(
          JSON.parse(calls[1].opts.body),
          { email_address: "reader@example.com" },
          "passes normalized email_address to form attach endpoint"
        );
      }
    );
  }

  // Form attachment honors options.formId and preserves initial state when form response omits state
  await withMockFetch(
    async (_entry, idx) =>
      idx === 0
        ? jsonResponse({
            subscriber: { id: 51, email_address: "reader@example.com", state: "bounced" }
          })
        : jsonResponse({ subscriber: { id: 51, email_address: "reader@example.com" } }),
    async (calls) => {
      const result = await kitSubscribe(
        { KIT_API_KEY: "kit_key", KIT_FORM_ID: "env_form" },
        "reader@example.com",
        { formId: "opt/form" }
      );
      eq(
        result,
        {
          ok: true,
          state: "bounced",
          subscriber: { id: 51, email_address: "reader@example.com" }
        },
        "preserves subscriber state from /v4/subscribers when form response omits state"
      );
      eq(
        calls[1].url,
        `${KIT_API_BASE}/forms/opt%2Fform/subscribers`,
        "options.formId overrides env.KIT_FORM_ID and is URL-encoded"
      );
    }
  );

  // Form attachment fails closed on network error, non-2xx, unreadable JSON, invalid JSON, and error payloads
  await withMockFetch(
    async (_entry, idx) => {
      if (idx === 0) {
        return jsonResponse({
          subscriber: { id: 52, email_address: "reader@example.com", state: "active" }
        });
      }
      throw new Error("form attach timeout");
    },
    async () => {
      eq(
        await kitSubscribe(
          { KIT_API_KEY: "kit_key", KIT_FORM_ID: "9867317" },
          "reader@example.com"
        ),
        { ok: false, state: "error" },
        "form attachment network error fails closed"
      );
    }
  );

  for (const [label, formResp] of [
    ["null response", null],
    ["500 error", jsonResponse({ error: "upstream" }, { ok: false, status: 500 })],
    ["unreadable 2xx JSON", badJsonResponse({ ok: true, status: 200 })],
    ["null 2xx JSON", jsonResponse(null, { ok: true, status: 200 })],
    ["array 2xx JSON", jsonResponse([], { ok: true, status: 200 })],
    ["2xx status error payload", jsonResponse({ status: "error" }, { ok: true, status: 200 })],
    [
      "2xx error string payload",
      jsonResponse({ error: "Form archived" }, { ok: true, status: 200 })
    ],
    [
      "2xx errors array payload",
      jsonResponse({ errors: ["Form not found"] }, { ok: true, status: 200 })
    ]
  ]) {
    await withMockFetch(
      async (_entry, idx) =>
        idx === 0
          ? jsonResponse({
              subscriber: { id: 53, email_address: "reader@example.com", state: "active" }
            })
          : formResp,
      async () => {
        eq(
          await kitSubscribe(
            { KIT_API_KEY: "kit_key", KIT_FORM_ID: "9867317" },
            "reader@example.com"
          ),
          { ok: false, state: "error" },
          `form attachment ${label} fails closed`
        );
      }
    );
  }

  assert(passed > 0, "sanity check: test suite executed assertions");
}

(async () => {
  const kit = await import("../workers/routes/kit.js");
  await testKitSubscriberStatus(kit);
  await testKitSubscribe(kit);
  console.log(`\nworker-kit.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("worker-kit.test.js crashed:", err);
  process.exit(1);
});

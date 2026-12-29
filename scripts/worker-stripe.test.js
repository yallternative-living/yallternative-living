/**
 * @fileoverview Unit tests for workers/routes/stripe.js shared Stripe REST
 * helpers, error contracts, idempotency handling, and tax transaction
 * retryability branches.
 *
 * Run: node scripts/worker-stripe.test.js
 */

const reportError = console.error.bind(console);

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
  } else {
    failed++;
    reportError(
      `  ✗ ${label}\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`
    );
  }
}

function ok(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    reportError(`  ✗ ${label}\n      expected truthy value`);
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function rawResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain" }
  });
}

/**
 * Temporarily stub globalThis.fetch, console.error, and/or console.warn and
 * guarantee restoration in finally so parallel unit suites stay isolated.
 */
async function withMocks({ fetchImpl, captureError = false, captureWarn = false }, fn) {
  const origFetch = globalThis.fetch;
  const origError = console.error;
  const origWarn = console.warn;
  const errors = [];
  const warns = [];
  if (fetchImpl !== undefined) globalThis.fetch = fetchImpl;
  if (captureError) {
    console.error = (...args) => {
      errors.push(args.map((a) => String(a)).join(" "));
    };
  }
  if (captureWarn) {
    console.warn = (...args) => {
      warns.push(args.map((a) => String(a)).join(" "));
    };
  }
  try {
    return await fn({ errors, warns });
  } finally {
    globalThis.fetch = origFetch;
    console.error = origError;
    console.warn = origWarn;
  }
}

/**
 * Run an async helper that must NEVER throw, recording a test failure if it
 * rejects instead of returning its documented fallback value.
 */
async function settleNoThrow(fn, label) {
  try {
    return { threw: false, value: await fn() };
  } catch (err) {
    failed++;
    reportError(
      `  ✗ ${label}\n      expected resolved fallback value\n      threw    ${err && err.message ? err.message : err}`
    );
    return { threw: true, error: err };
  }
}

const TEST_ENV = { STRIPE_SECRET_KEY: "sk_test_unit_12345" };

async function runWorkerStripeTests() {
  const {
    STRIPE_API_VERSION,
    STRIPE_API_BASE,
    stripeFetch,
    stripeGet,
    stripePost,
    stripePostDetailed,
    deleteCoupon,
    deactivatePromotionCode,
    expireSession,
    cancelPaymentIntent,
    createTaxTransactionFromCalculation,
    findSessionByPaymentIntent,
    createPromotionCode,
    buyerEmailOf,
    extractSessionPromoIds,
    resolveSessionPromoIds
  } = await import("../workers/routes/stripe.js");

  // ---------------------------------------------------------------------------
  // 1. Exported constants
  // ---------------------------------------------------------------------------
  eq(STRIPE_API_VERSION, "2026-06-24.dahlia", "STRIPE_API_VERSION is pinned");
  eq(STRIPE_API_BASE, "https://api.stripe.com/v1", "STRIPE_API_BASE points to Stripe v1");

  // ---------------------------------------------------------------------------
  // 2. stripeFetch
  // ---------------------------------------------------------------------------
  {
    const calls = [];
    const customFetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ ok: true });
    };
    const controller = new AbortController();
    const res = await stripeFetch(TEST_ENV, "/payment_intents/pi_123?expand[]=charges", {
      method: "POST",
      headers: { "Idempotency-Key": "idem_1", "X-Custom": "abc" },
      body: "a=1",
      signal: controller.signal,
      fetchImpl: customFetch
    });
    eq(res.status, 200, "stripeFetch returns Response from options.fetchImpl");
    eq(calls.length, 1, "stripeFetch invokes options.fetchImpl once");
    eq(
      calls[0].url,
      `${STRIPE_API_BASE}/payment_intents/pi_123?expand[]=charges`,
      "stripeFetch prepends STRIPE_API_BASE to pathAndQuery"
    );
    eq(calls[0].init.method, "POST", "stripeFetch forwards method option");
    eq(calls[0].init.body, "a=1", "stripeFetch forwards body option");
    eq(calls[0].init.signal === controller.signal, true, "stripeFetch forwards signal option");
    eq(
      calls[0].init.headers,
      {
        Authorization: "Bearer sk_test_unit_12345",
        "Stripe-Version": STRIPE_API_VERSION,
        "Idempotency-Key": "idem_1",
        "X-Custom": "abc"
      },
      "stripeFetch injects Authorization and Stripe-Version and merges custom headers"
    );
    eq(
      Object.hasOwn(calls[0].init, "fetchImpl"),
      false,
      "stripeFetch does not forward fetchImpl into fetch init"
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/coupons/cpn_1`,
          "stripeFetch uses globalThis.fetch when fetchImpl is omitted"
        );
        eq(
          init.headers,
          {
            Authorization: "Bearer sk_test_unit_12345",
            "Stripe-Version": STRIPE_API_VERSION
          },
          "stripeFetch injects default auth headers with globalThis.fetch"
        );
        return jsonResponse({ id: "cpn_1" });
      }
    },
    async () => {
      const res = await stripeFetch(TEST_ENV, "/coupons/cpn_1");
      eq(res.status, 200, "stripeFetch resolves globalThis.fetch response");
    }
  );

  // ---------------------------------------------------------------------------
  // 3. stripeGet (happy path + adversarial failure paths)
  // ---------------------------------------------------------------------------
  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ id: "promo_1", active: true })
    },
    async () => {
      const data = await stripeGet(TEST_ENV, "/promotion_codes/promo_1");
      eq(data, { id: "promo_1", active: true }, "stripeGet returns parsed JSON on 200 OK");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Not found" } }, 404)
    },
    async () => {
      const data = await stripeGet(TEST_ENV, "/promotion_codes/missing");
      eq(data, null, "stripeGet returns null on non-OK HTTP status");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      const data = await stripeGet(TEST_ENV, "/promotion_codes/null_res");
      eq(data, null, "stripeGet returns null when fetch resolves to null");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("ECONNRESET");
      },
      captureError: true
    },
    async ({ errors }) => {
      const outcome = await settleNoThrow(
        () => stripeGet(TEST_ENV, "/promotion_codes?code=FALL10"),
        "stripeGet returns null instead of throwing on network error"
      );
      if (!outcome.threw) {
        eq(outcome.value, null, "stripeGet resolves to null on rejected fetch");
        ok(
          errors.some((line) => line.includes("ECONNRESET")),
          "stripeGet logs network error via console.error"
        );
      }
    }
  );

  await withMocks(
    {
      fetchImpl: async () => rawResponse("<html>Bad Gateway</html>", 200),
      captureError: true
    },
    async ({ errors }) => {
      const outcome = await settleNoThrow(
        () => stripeGet(TEST_ENV, "/promotion_codes/malformed"),
        "stripeGet returns null instead of throwing on malformed JSON"
      );
      if (!outcome.threw) {
        eq(outcome.value, null, "stripeGet resolves to null on malformed JSON body");
        ok(errors.length > 0, "stripeGet logs malformed JSON error via console.error");
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 4. stripePostDetailed & stripePost
  // ---------------------------------------------------------------------------
  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(url, `${STRIPE_API_BASE}/coupons`, "stripePostDetailed targets pathname");
        eq(init.method, "POST", "stripePostDetailed sends POST");
        eq(
          init.headers["Content-Type"],
          "application/x-www-form-urlencoded",
          "stripePostDetailed sets form-urlencoded Content-Type"
        );
        eq(
          init.headers["Idempotency-Key"],
          "idem_coupon_1",
          "stripePostDetailed forwards Idempotency-Key when provided"
        );
        eq(init.body, "amount_off=500&currency=usd", "stripePostDetailed encodes object params");
        return jsonResponse({ id: "cpn_new" }, 200);
      }
    },
    async () => {
      const res = await stripePostDetailed(
        TEST_ENV,
        "/coupons",
        { amount_off: "500", currency: "usd" },
        "idem_coupon_1"
      );
      eq(
        res,
        { ok: true, status: 200, data: { id: "cpn_new" }, errorCode: null },
        "stripePostDetailed returns structured success result"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async (_url, init) => {
        eq(
          Object.hasOwn(init.headers, "Idempotency-Key"),
          false,
          "stripePostDetailed omits Idempotency-Key when not provided"
        );
        eq(init.body, "a=1&b=two", "stripePostDetailed preserves URLSearchParams input");
        return jsonResponse({ id: "ok_usp" }, 200);
      }
    },
    async () => {
      const params = new URLSearchParams();
      params.append("a", "1");
      params.append("b", "two");
      const data = await stripePost(TEST_ENV, "/test_usp", params);
      eq(data, { id: "ok_usp" }, "stripePost returns parsed data on success");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("socket hang up");
      },
      captureError: true
    },
    async ({ errors }) => {
      const res = await stripePostDetailed(TEST_ENV, "/coupons", { amount_off: "100" });
      eq(
        res,
        { ok: false, status: 0, data: null, errorCode: "network_error" },
        "stripePostDetailed returns network_error on rejected fetch"
      );
      ok(
        errors.some((line) => line.includes("socket hang up")),
        "stripePostDetailed logs network failure"
      );
      const postRes = await stripePost(TEST_ENV, "/coupons", { amount_off: "100" });
      eq(postRes, null, "stripePost returns null on network error");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      const res = await stripePostDetailed(TEST_ENV, "/coupons", {});
      eq(
        res,
        { ok: false, status: 0, data: null, errorCode: "no_response" },
        "stripePostDetailed returns no_response when fetch resolves to null"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          {
            error: { code: "resource_missing", type: "invalid_request_error", message: "No such" }
          },
          400
        ),
      captureError: true
    },
    async ({ errors }) => {
      const res = await stripePostDetailed(TEST_ENV, "/promotion_codes", {});
      eq(
        res,
        {
          ok: false,
          status: 400,
          data: {
            error: {
              code: "resource_missing",
              type: "invalid_request_error",
              message: "No such"
            }
          },
          errorCode: "resource_missing"
        },
        "stripePostDetailed prefers error.code when present"
      );
      ok(
        errors.some((line) => line.includes("resource_missing")),
        "stripePostDetailed logs Stripe error payload"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse({ error: { type: "api_error", message: "Upstream error" } }, 500),
      captureError: true
    },
    async () => {
      const res = await stripePostDetailed(TEST_ENV, "/promotion_codes", {});
      eq(res.ok, false, "stripePostDetailed marks 500 as ok=false");
      eq(res.status, 500, "stripePostDetailed preserves HTTP 500 status");
      eq(
        res.errorCode,
        "api_error",
        "stripePostDetailed falls back to error.type when code absent"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => rawResponse("not-json", 502),
      captureError: true
    },
    async ({ errors }) => {
      const res = await stripePostDetailed(TEST_ENV, "/promotion_codes", {});
      eq(
        res,
        { ok: false, status: 502, data: null, errorCode: null },
        "stripePostDetailed handles non-JSON error body cleanly"
      );
      ok(
        errors.some((line) => line.includes("(no body)")),
        "stripePostDetailed logs (no body) when error body is not JSON"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { code: "weird_200_error" } }, 200),
      captureError: true
    },
    async () => {
      const res = await stripePostDetailed(TEST_ENV, "/promotion_codes", {});
      eq(res.ok, false, "stripePostDetailed rejects HTTP 200 response containing parsed.error");
      eq(res.errorCode, "weird_200_error", "stripePostDetailed extracts errorCode from 200 error");
      const simple = await stripePost(TEST_ENV, "/promotion_codes", {});
      eq(simple, null, "stripePost returns null when Stripe returns error object");
    }
  );

  // ---------------------------------------------------------------------------
  // 5. deleteCoupon (happy paths + adversarial network failure)
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(await deleteCoupon(TEST_ENV, ""), true, "deleteCoupon returns true for empty couponId");
        eq(await deleteCoupon(TEST_ENV, null), true, "deleteCoupon returns true for null couponId");
        eq(called, false, "deleteCoupon skips fetch when couponId is falsy");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(url, `${STRIPE_API_BASE}/coupons/cpn%2Fspecial`, "deleteCoupon URL-encodes couponId");
        eq(init.method, "DELETE", "deleteCoupon sends DELETE");
        return jsonResponse({ deleted: true }, 200);
      }
    },
    async () => {
      eq(await deleteCoupon(TEST_ENV, "cpn/special"), true, "deleteCoupon returns true on 200");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { code: "resource_missing" } }, 404)
    },
    async () => {
      eq(
        await deleteCoupon(TEST_ENV, "cpn_gone"),
        true,
        "deleteCoupon treats 404 as deleted (idempotent)"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Internal" } }, 500)
    },
    async () => {
      eq(await deleteCoupon(TEST_ENV, "cpn_500"), false, "deleteCoupon returns false on 500");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      eq(
        await deleteCoupon(TEST_ENV, "cpn_null"),
        false,
        "deleteCoupon returns false on null response"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("ETIMEDOUT");
      },
      captureError: true
    },
    async ({ errors }) => {
      const outcome = await settleNoThrow(
        () => deleteCoupon(TEST_ENV, "cpn_net_err"),
        "deleteCoupon returns false instead of throwing on network error"
      );
      if (!outcome.threw) {
        eq(outcome.value, false, "deleteCoupon resolves to false on rejected fetch");
        ok(
          errors.some((line) => line.includes("ETIMEDOUT")),
          "deleteCoupon logs network error via console.error"
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 6. deactivatePromotionCode
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await deactivatePromotionCode(TEST_ENV, ""),
          false,
          "deactivatePromotionCode returns false for empty promoId"
        );
        eq(called, false, "deactivatePromotionCode skips fetch when promoId is falsy");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/promotion_codes/promo%2F1`,
          "deactivatePromotionCode URL-encodes promoId"
        );
        eq(init.body, "active=false", "deactivatePromotionCode posts active=false");
        return jsonResponse({ id: "promo/1", active: false }, 200);
      }
    },
    async () => {
      eq(
        await deactivatePromotionCode(TEST_ENV, "promo/1"),
        true,
        "deactivatePromotionCode returns true when Stripe confirms active: false"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ id: "promo_1", active: true }, 200)
    },
    async () => {
      eq(
        await deactivatePromotionCode(TEST_ENV, "promo_1"),
        false,
        "deactivatePromotionCode returns false when active is still true"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { code: "resource_missing" } }, 404),
      captureError: true
    },
    async () => {
      eq(
        await deactivatePromotionCode(TEST_ENV, "promo_missing"),
        false,
        "deactivatePromotionCode returns false on Stripe refusal"
      );
    }
  );

  // ---------------------------------------------------------------------------
  // 7. expireSession (happy paths + adversarial network failure)
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await expireSession(TEST_ENV, ""),
          false,
          "expireSession returns false for empty sessionId"
        );
        eq(called, false, "expireSession skips fetch when sessionId is falsy");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/checkout/sessions/cs_test%2F1/expire`,
          "expireSession URL-encodes sessionId"
        );
        eq(init.method, "POST", "expireSession sends POST");
        return jsonResponse({ id: "cs_test/1", status: "expired" }, 200);
      }
    },
    async () => {
      eq(await expireSession(TEST_ENV, "cs_test/1"), true, "expireSession returns true on 200");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Already expired" } }, 400)
    },
    async () => {
      eq(await expireSession(TEST_ENV, "cs_400"), false, "expireSession returns false on non-OK");
    }
  );

  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      eq(
        await expireSession(TEST_ENV, "cs_null"),
        false,
        "expireSession returns false on null response"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("network down");
      },
      captureError: true
    },
    async ({ errors }) => {
      const outcome = await settleNoThrow(
        () => expireSession(TEST_ENV, "cs_net_err"),
        "expireSession returns false instead of throwing on network error"
      );
      if (!outcome.threw) {
        eq(outcome.value, false, "expireSession resolves to false on rejected fetch");
        ok(
          errors.some((line) => line.includes("network down")),
          "expireSession logs network error via console.error"
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 8. cancelPaymentIntent (happy, HTTP 400 idempotency, adversarial network)
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await cancelPaymentIntent(TEST_ENV, ""),
          false,
          "cancelPaymentIntent returns false for empty paymentIntentId"
        );
        eq(called, false, "cancelPaymentIntent skips fetch when paymentIntentId is falsy");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/payment_intents/pi_test%2F1/cancel`,
          "cancelPaymentIntent URL-encodes paymentIntentId"
        );
        eq(init.method, "POST", "cancelPaymentIntent sends POST");
        return jsonResponse({ id: "pi_test/1", status: "canceled" }, 200);
      }
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_test/1"),
        true,
        "cancelPaymentIntent returns true on 200"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: "payment_intent_unexpected_state",
              payment_intent: { status: "canceled" },
              message: "Cannot cancel"
            }
          },
          400
        )
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_already_status"),
        true,
        "cancelPaymentIntent treats HTTP 400 payment_intent_unexpected_state with status=canceled as idempotent true"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: "payment_intent_unexpected_state",
              message: "You cannot cancel this PaymentIntent because it has already been canceled."
            }
          },
          400
        )
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_already_msg"),
        true,
        "cancelPaymentIntent treats HTTP 400 payment_intent_unexpected_state with already-canceled message as idempotent true"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: "payment_intent_unexpected_state",
              payment_intent: { status: "succeeded" },
              message: "You cannot cancel this PaymentIntent because it has a status of succeeded."
            }
          },
          400
        )
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_succeeded"),
        false,
        "cancelPaymentIntent returns false on HTTP 400 unexpected state when status is succeeded"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse({ error: { code: "resource_missing", message: "No such intent" } }, 400)
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_400_other"),
        false,
        "cancelPaymentIntent returns false on HTTP 400 with different error code"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => rawResponse("broken-json", 400)
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_400_bad_json"),
        false,
        "cancelPaymentIntent returns false on HTTP 400 with malformed JSON"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Server error" } }, 500)
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_500"),
        false,
        "cancelPaymentIntent returns false on HTTP 500"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      eq(
        await cancelPaymentIntent(TEST_ENV, "pi_null"),
        false,
        "cancelPaymentIntent returns false on null response"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("DNS failure");
      },
      captureError: true
    },
    async ({ errors }) => {
      const outcome = await settleNoThrow(
        () => cancelPaymentIntent(TEST_ENV, "pi_net_err"),
        "cancelPaymentIntent returns false instead of throwing on network error"
      );
      if (!outcome.threw) {
        eq(outcome.value, false, "cancelPaymentIntent resolves to false on rejected fetch");
        ok(
          errors.some((line) => line.includes("DNS failure")),
          "cancelPaymentIntent logs network error via console.error"
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 9. createTaxTransactionFromCalculation (all 8 retryability branches)
  // ---------------------------------------------------------------------------
  // Branch 1: missing_calculation_id
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await createTaxTransactionFromCalculation(TEST_ENV, "", "ref_1", "idem_1"),
          { ok: false, retryable: false, reason: "missing_calculation_id" },
          "createTaxTransactionFromCalculation branch 1: missing_calculation_id"
        );
        eq(
          called,
          false,
          "createTaxTransactionFromCalculation skips fetch when calculationId missing"
        );
      }
    );
  }

  // Branch 2: network error (with message and without message)
  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("TLS handshake failed");
      }
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_1", "pi_1"),
        { ok: false, retryable: true, error: "TLS handshake failed" },
        "createTaxTransactionFromCalculation branch 2: network error is retryable"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw {};
      }
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_1", "pi_1"),
        { ok: false, retryable: true, error: "network_error" },
        "createTaxTransactionFromCalculation branch 2b: network error without message defaults to network_error"
      );
    }
  );

  // Branch 3: no_response
  await withMocks(
    {
      fetchImpl: async () => null
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_1", "pi_1"),
        { ok: false, retryable: true, error: "no_response" },
        "createTaxTransactionFromCalculation branch 3: no_response is retryable"
      );
    }
  );

  // Branch 4: HTTP 200 with id (also verifies request body & headers)
  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/tax/transactions/create_from_calculation`,
          "createTaxTransactionFromCalculation hits create_from_calculation endpoint"
        );
        eq(init.method, "POST", "createTaxTransactionFromCalculation uses POST");
        eq(
          init.headers["Content-Type"],
          "application/x-www-form-urlencoded",
          "createTaxTransactionFromCalculation sets form Content-Type"
        );
        eq(
          init.headers["Idempotency-Key"],
          "tax_idem_1",
          "createTaxTransactionFromCalculation sends Idempotency-Key"
        );
        eq(
          init.body,
          "calculation=taxcalc_123&reference=pi_order_9",
          "createTaxTransactionFromCalculation encodes calculation and reference"
        );
        return jsonResponse({ id: "tax_1abc" }, 200);
      }
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(
          TEST_ENV,
          "taxcalc_123",
          "pi_order_9",
          "tax_idem_1"
        ),
        { ok: true, transactionId: "tax_1abc" },
        "createTaxTransactionFromCalculation branch 4: HTTP 200 with id returns transactionId"
      );
    }
  );

  // Branch 4b: reference defaults to calculationId and Idempotency-Key omitted when absent
  await withMocks(
    {
      fetchImpl: async (_url, init) => {
        eq(
          init.body,
          "calculation=taxcalc_default&reference=taxcalc_default",
          "createTaxTransactionFromCalculation defaults reference to calculationId"
        );
        eq(
          Object.hasOwn(init.headers, "Idempotency-Key"),
          false,
          "createTaxTransactionFromCalculation omits Idempotency-Key when not passed"
        );
        return jsonResponse({ id: "tax_default" }, 200);
      }
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_default"),
        { ok: true, transactionId: "tax_default" },
        "createTaxTransactionFromCalculation works with default reference and no idempotencyKey"
      );
    }
  );

  // Branch 5: HTTP 200 without id -> falls through to retryable: true
  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ object: "tax.transaction" }, 200)
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_noid", "pi_1"),
        { ok: false, retryable: true, status: 200, error: "stripe_200" },
        "createTaxTransactionFromCalculation branch 5: HTTP 200 without id falls through to retryable=true"
      );
    }
  );

  // Branch 6: HTTP 400 already-used (both codes + message regex)
  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse({ error: { code: "tax_calculation_already_used", message: "Used" } }, 400)
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_used_1", "pi_1"),
        { ok: true, alreadyRecorded: true },
        "createTaxTransactionFromCalculation branch 6a: HTTP 400 tax_calculation_already_used"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          { error: { code: "tax_transaction_already_created", message: "Created" } },
          400
        )
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_used_2", "pi_1"),
        { ok: true, alreadyRecorded: true },
        "createTaxTransactionFromCalculation branch 6b: HTTP 400 tax_transaction_already_created"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: "invalid_request_error",
              message: "This calculation has already been recorded for a transaction."
            }
          },
          400
        )
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_used_3", "pi_1"),
        { ok: true, alreadyRecorded: true },
        "createTaxTransactionFromCalculation branch 6c: HTTP 400 message regex match"
      );
    }
  );

  // Branch 7: HTTP 429 rate limit -> retryable: true
  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse({ error: { code: "rate_limit", message: "Too many requests" } }, 429)
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_429", "pi_1"),
        { ok: false, retryable: true, status: 429, error: "Too many requests" },
        "createTaxTransactionFromCalculation branch 7: HTTP 429 is retryable"
      );
    }
  );

  // Branch 8: other 4xx (non-429, non-already-used) -> retryable: false + console.error
  await withMocks(
    {
      fetchImpl: async () =>
        jsonResponse(
          { error: { code: "tax_calculation_expired", message: "Calculation expired" } },
          400
        ),
      captureError: true
    },
    async ({ errors }) => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_exp", "pi_1"),
        { ok: false, retryable: false, status: 400, code: "tax_calculation_expired" },
        "createTaxTransactionFromCalculation branch 8a: non-retryable 400 returns retryable=false"
      );
      ok(
        errors.some((line) => line.includes("tax_calculation_expired")),
        "createTaxTransactionFromCalculation logs non-retryable 4xx error"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => rawResponse("Not found", 404),
      captureError: true
    },
    async ({ errors }) => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_404", "pi_1"),
        { ok: false, retryable: false, status: 404, code: null },
        "createTaxTransactionFromCalculation branch 8b: 404 with non-JSON body returns code=null"
      );
      ok(
        errors.some((line) => line.includes("(no body)")),
        "createTaxTransactionFromCalculation logs (no body) for non-JSON 4xx"
      );
    }
  );

  // Branch 9 (5xx): retryable: true
  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Stripe backend unavailable" } }, 503)
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_503", "pi_1"),
        { ok: false, retryable: true, status: 503, error: "Stripe backend unavailable" },
        "createTaxTransactionFromCalculation branch 9a: HTTP 503 is retryable with message"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => rawResponse("Bad Gateway", 502)
    },
    async () => {
      eq(
        await createTaxTransactionFromCalculation(TEST_ENV, "taxcalc_502", "pi_1"),
        { ok: false, retryable: true, status: 502, error: "stripe_502" },
        "createTaxTransactionFromCalculation branch 9b: HTTP 502 without JSON falls back to stripe_502"
      );
    }
  );

  // ---------------------------------------------------------------------------
  // 10. findSessionByPaymentIntent (must throw on lookup failure)
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await findSessionByPaymentIntent(TEST_ENV, ""),
          null,
          "findSessionByPaymentIntent returns null for empty paymentIntentId"
        );
        eq(called, false, "findSessionByPaymentIntent skips fetch when paymentIntentId is falsy");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url) => {
        eq(
          url,
          `${STRIPE_API_BASE}/checkout/sessions?payment_intent=pi_123%2Fabc&limit=1`,
          "findSessionByPaymentIntent URL-encodes payment_intent query param"
        );
        return jsonResponse({ data: [{ id: "cs_found_1" }] }, 200);
      }
    },
    async () => {
      eq(
        await findSessionByPaymentIntent(TEST_ENV, "pi_123/abc"),
        { id: "cs_found_1" },
        "findSessionByPaymentIntent returns first matching session"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ data: [] }, 200)
    },
    async () => {
      eq(
        await findSessionByPaymentIntent(TEST_ENV, "pi_none"),
        null,
        "findSessionByPaymentIntent returns null when Stripe returns empty data array"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Stripe down" } }, 500)
    },
    async () => {
      let caught = null;
      try {
        await findSessionByPaymentIntent(TEST_ENV, "pi_err_500");
      } catch (err) {
        caught = err;
      }
      ok(
        caught instanceof Error && caught.message.includes("pi_err_500"),
        "findSessionByPaymentIntent throws on non-OK HTTP status so webhooks retry"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("connection refused");
      }
    },
    async () => {
      let caught = null;
      try {
        await findSessionByPaymentIntent(TEST_ENV, "pi_err_net");
      } catch (err) {
        caught = err;
      }
      ok(
        caught instanceof Error && caught.message === "connection refused",
        "findSessionByPaymentIntent propagates network errors so webhooks retry"
      );
    }
  );

  // ---------------------------------------------------------------------------
  // 11. createPromotionCode
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await createPromotionCode(TEST_ENV, null),
          null,
          "createPromotionCode returns null for null options"
        );
        eq(
          await createPromotionCode(TEST_ENV, {}),
          null,
          "createPromotionCode returns null when couponId is missing"
        );
        eq(called, false, "createPromotionCode skips fetch when couponId is missing");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url, init) => {
        eq(
          url,
          `${STRIPE_API_BASE}/promotion_codes`,
          "createPromotionCode posts to /promotion_codes"
        );
        eq(
          init.headers["Idempotency-Key"],
          "promo_idem_1",
          "createPromotionCode passes Idempotency-Key"
        );
        const parsed = new URLSearchParams(init.body);
        eq(
          parsed.get("promotion[type]"),
          "coupon",
          "createPromotionCode sets promotion[type]=coupon"
        );
        eq(
          parsed.get("promotion[coupon]"),
          "cpn_welcome",
          "createPromotionCode sets promotion[coupon]"
        );
        eq(parsed.get("max_redemptions"), "2", "createPromotionCode sets max_redemptions");
        eq(parsed.get("expires_at"), "1800000000", "createPromotionCode rounds expires_at");
        eq(
          parsed.get("restrictions[first_time_transaction]"),
          "true",
          "createPromotionCode sets first_time_transaction restriction"
        );
        eq(
          parsed.get("restrictions[minimum_amount]"),
          "2500",
          "createPromotionCode sets minimum_amount restriction"
        );
        eq(
          parsed.get("restrictions[minimum_amount_currency]"),
          "usd",
          "createPromotionCode sets minimum_amount_currency=usd"
        );
        eq(
          parsed.get("metadata[long_val]").length,
          500,
          "createPromotionCode truncates metadata values to 500 chars"
        );
        return jsonResponse({ id: "promo_99", code: "YALL10", expires_at: 1800000000 }, 200);
      }
    },
    async () => {
      const minted = await createPromotionCode(
        TEST_ENV,
        {
          couponId: "cpn_welcome",
          maxRedemptions: 2,
          expiresAt: 1800000000.4,
          firstTimeTransaction: true,
          minimumAmountCents: 2500.2,
          metadata: { long_val: "x".repeat(600) }
        },
        "promo_idem_1"
      );
      eq(
        minted,
        { id: "promo_99", code: "YALL10", expiresAt: 1800000000 },
        "createPromotionCode returns normalized { id, code, expiresAt }"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async (_url, init) => {
        const parsed = new URLSearchParams(init.body);
        eq(
          parsed.has("max_redemptions"),
          false,
          "createPromotionCode omits max_redemptions when options.maxRedemptions === null"
        );
        eq(parsed.has("expires_at"), false, "createPromotionCode omits expires_at when absent");
        return jsonResponse({ id: "promo_unlim", code: "UNLIM" }, 200);
      }
    },
    async () => {
      const minted = await createPromotionCode(TEST_ENV, {
        couponId: "cpn_unlim",
        maxRedemptions: null
      });
      eq(
        minted,
        { id: "promo_unlim", code: "UNLIM", expiresAt: null },
        "createPromotionCode returns expiresAt=null when expires_at is absent"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ id: "promo_nocode" }, 200)
    },
    async () => {
      eq(
        await createPromotionCode(TEST_ENV, { couponId: "cpn_1" }),
        null,
        "createPromotionCode returns null when response lacks string code"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { code: "resource_missing" } }, 400),
      captureError: true
    },
    async () => {
      eq(
        await createPromotionCode(TEST_ENV, { couponId: "cpn_missing" }),
        null,
        "createPromotionCode returns null when Stripe refuses"
      );
    }
  );

  // ---------------------------------------------------------------------------
  // 12. buyerEmailOf
  // ---------------------------------------------------------------------------
  eq(
    buyerEmailOf({
      customer_details: { email: "  buyer@example.com  " },
      customer_email: "fallback@example.com"
    }),
    "buyer@example.com",
    "buyerEmailOf prefers trimmed customer_details.email"
  );
  eq(
    buyerEmailOf({ customer_details: { email: "" }, customer_email: "  legacy@example.com " }),
    "legacy@example.com",
    "buyerEmailOf falls back to trimmed customer_email"
  );
  eq(
    buyerEmailOf({ customer_email: "   " }),
    null,
    "buyerEmailOf returns null for whitespace-only"
  );
  eq(buyerEmailOf(null), null, "buyerEmailOf returns null for null session");
  eq(buyerEmailOf(undefined), null, "buyerEmailOf returns null for undefined session");

  // ---------------------------------------------------------------------------
  // 13. extractSessionPromoIds
  // ---------------------------------------------------------------------------
  eq(
    extractSessionPromoIds({
      metadata: { promo_id: "  promo_meta  " },
      discounts: [
        { promotion_code: "promo_str" },
        { promotion_code: { id: " promo_obj " } },
        { discount: { promotion_code: "promo_meta" } }
      ],
      total_details: {
        breakdown: {
          discounts: [
            { discount: { promotion_code: { id: "promo_bd" } } },
            { discount: { promotion_code: "promo_str" } }
          ]
        }
      }
    }),
    ["promo_meta", "promo_str", "promo_obj", "promo_bd"],
    "extractSessionPromoIds collects unique trimmed IDs in deterministic priority order"
  );
  eq(extractSessionPromoIds(null), [], "extractSessionPromoIds returns [] for null");
  eq(extractSessionPromoIds({}), [], "extractSessionPromoIds returns [] for empty object");

  // ---------------------------------------------------------------------------
  // 14. resolveSessionPromoIds
  // ---------------------------------------------------------------------------
  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await resolveSessionPromoIds(TEST_ENV, {
            id: "cs_direct",
            metadata: { promo_id: "promo_direct" },
            total_details: { amount_discount: 500 }
          }),
          ["promo_direct"],
          "resolveSessionPromoIds returns direct promo IDs without calling Stripe"
        );
        eq(called, false, "resolveSessionPromoIds does not fetch when direct IDs exist");
      }
    );
  }

  await withMocks(
    {
      fetchImpl: async (url) => {
        eq(
          url,
          `${STRIPE_API_BASE}/checkout/sessions/cs_expand_1?expand[]=discounts&expand[]=total_details.breakdown`,
          "resolveSessionPromoIds expands discounts and total_details.breakdown"
        );
        return jsonResponse(
          {
            id: "cs_expand_1",
            discounts: [{ promotion_code: "promo_manual_1" }]
          },
          200
        );
      }
    },
    async () => {
      eq(
        await resolveSessionPromoIds(TEST_ENV, {
          id: "cs_expand_1",
          total_details: { amount_discount: 700 }
        }),
        ["promo_manual_1"],
        "resolveSessionPromoIds returns expanded manual promo IDs"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => jsonResponse({ error: { message: "Not found" } }, 404),
      captureWarn: true
    },
    async ({ warns }) => {
      eq(
        await resolveSessionPromoIds(TEST_ENV, {
          id: "cs_expand_404",
          total_details: { amount_discount: 700 }
        }),
        [],
        "resolveSessionPromoIds returns [] when expansion returns null"
      );
      ok(
        warns.some((line) => line.includes("cs_expand_404")),
        "resolveSessionPromoIds logs warning when expansion returns null"
      );
    }
  );

  await withMocks(
    {
      fetchImpl: async () => {
        throw new Error("expand network boom");
      },
      captureError: true,
      captureWarn: true
    },
    async ({ warns }) => {
      eq(
        await resolveSessionPromoIds(TEST_ENV, {
          id: "cs_expand_net",
          total_details: { amount_discount: 700 }
        }),
        [],
        "resolveSessionPromoIds returns [] without throwing on network error"
      );
      ok(warns.length > 0, "resolveSessionPromoIds logs warning when expansion fails");
    }
  );

  {
    let called = false;
    await withMocks(
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        }
      },
      async () => {
        eq(
          await resolveSessionPromoIds(
            {},
            { id: "cs_no_key", total_details: { amount_discount: 500 } }
          ),
          [],
          "resolveSessionPromoIds skips fetch when STRIPE_SECRET_KEY is missing"
        );
        eq(
          await resolveSessionPromoIds(TEST_ENV, {
            id: "pi_not_cs",
            total_details: { amount_discount: 500 }
          }),
          [],
          "resolveSessionPromoIds skips fetch for non-cs_ IDs"
        );
        eq(
          await resolveSessionPromoIds(TEST_ENV, {
            id: "cs_zero_disc",
            total_details: { amount_discount: 0 }
          }),
          [],
          "resolveSessionPromoIds skips fetch when amount_discount is 0"
        );
        eq(called, false, "resolveSessionPromoIds made zero fetch calls for ineligible sessions");
      }
    );
  }

  console.log(`\nworker-stripe.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  return { passed, failed };
}

if (require.main === module) {
  runWorkerStripeTests().catch((err) => {
    console.error("Worker stripe test suite error:", err);
    process.exit(1);
  });
}

module.exports = { runWorkerStripeTests };

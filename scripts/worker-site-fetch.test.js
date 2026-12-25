/**
 * @fileoverview workers/state/site-fetch.js: the Worker's read of the site's
 * own JSON retries once on a blip and never turns a failure into a success.
 *
 * Run: node scripts/worker-site-fetch.test.js
 */

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

async function withFetch(script, fn) {
  const original = global.fetch;
  const originalWarn = console.warn;
  const calls = [];
  const warnings = [];
  console.warn = (...args) => warnings.push(args.map(String).join(" "));
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    if (step instanceof Error) throw step;
    return { ok: step >= 200 && step < 300, status: step };
  };
  try {
    return { result: await fn().catch((err) => ({ threw: err.message })), calls, warnings };
  } finally {
    global.fetch = original;
    console.warn = originalWarn;
  }
}

async function withCachedEnv(opts, fn) {
  const originalFetch = global.fetch;
  const originalCaches = global.caches;
  const originalRequest = global.Request;
  const originalWarn = console.warn;
  console.warn = () => {};
  if ("fetchImpl" in opts) global.fetch = opts.fetchImpl;
  if ("cache" in opts) global.caches = opts.cache;
  if ("requestCtor" in opts) global.Request = opts.requestCtor;
  try {
    return await fn();
  } finally {
    global.fetch = originalFetch;
    global.caches = originalCaches;
    global.Request = originalRequest;
    console.warn = originalWarn;
  }
}

async function run() {
  const { fetchSiteFile, fetchCachedSiteResponse, responseServedAt, SITE_FETCH_RETRY_DELAY_MS } =
    await import("../workers/state/site-fetch.js");
  const URL_ = "https://yallternativeliving.com/assets/data/products.json";
  const go = () => fetchSiteFile(URL_, { delayMs: 1 });

  eq(
    Number.isFinite(SITE_FETCH_RETRY_DELAY_MS) && SITE_FETCH_RETRY_DELAY_MS <= 1000,
    true,
    "the retry pause is short: a shopper is waiting on it"
  );

  const good = await withFetch([200], go);
  eq([good.result.status, good.calls.length], [200, 1], "a good answer is one fetch, no retry");
  eq(
    good.calls[0].init,
    { cf: { cacheTtl: 300, cacheEverything: true } },
    "...with the edge-cache options the loaders always sent"
  );

  const blip = await withFetch([503, 200], go);
  eq([blip.result.status, blip.calls.length], [200, 2], "a 5xx is retried once and recovers");
  eq(blip.warnings.length > 0, true, "...and the blip is logged");

  const thrown = await withFetch([new Error("connection reset"), 200], go);
  eq(
    [thrown.result.status, thrown.calls.length],
    [200, 2],
    "a thrown fetch is retried once and recovers"
  );

  const down = await withFetch([503, 503, 200], go);
  eq(
    [down.result.status, down.result.ok, down.calls.length],
    [503, false, 2],
    "two failures are returned as a failure after exactly two attempts"
  );

  const dead = await withFetch([new Error("first"), new Error("second")], go);
  eq(
    [dead.result.threw, dead.calls.length],
    ["second", 2],
    "two thrown fetches reject, so the caller's own failure handling still runs"
  );

  const gone = await withFetch([404, 200], go);
  eq([gone.result.status, gone.calls.length], [404, 1], "a 4xx is an answer and is not retried");

  // --- fetchCachedSiteResponse ---

  // Cache hit: returns cached response without calling fetch or cache.put.
  await (async () => {
    const cachedRes = new Response(JSON.stringify({ fromCache: true }), {
      status: 200,
      headers: { "Content-Type": "application/json", Date: "Thu, 24 Dec 2026 12:00:00 GMT" }
    });
    const matchedKeys = [];
    const puts = [];
    const waited = [];
    let fetchCalls = 0;
    const mockCaches = {
      default: {
        match: async (key) => {
          matchedKeys.push(key);
          return cachedRes;
        },
        put: async (key, val) => {
          puts.push({ key, val });
        }
      }
    };
    const ctx = { waitUntil: (p) => waited.push(p) };
    const res = await withCachedEnv(
      {
        cache: mockCaches,
        fetchImpl: async () => {
          fetchCalls++;
          return new Response("{}", { status: 200 });
        }
      },
      () => fetchCachedSiteResponse(URL_, ctx)
    );
    eq(res === cachedRes, true, "cache hit returns the cached Response directly");
    eq(fetchCalls, 0, "cache hit does not call fetch");
    eq(puts.length, 0, "cache hit does not write back to cache");
    eq(waited.length, 0, "cache hit does not schedule ctx.waitUntil");
    eq(
      matchedKeys[0] instanceof Request && matchedKeys[0].url === URL_,
      true,
      "cache key is a Request for the URL when Request is available"
    );
  })();

  // Cache miss with ok response: fetches, writes cloned response with max-age=300 via ctx.waitUntil.
  await (async () => {
    const puts = [];
    const waited = [];
    let fetchCalls = 0;
    const mockCaches = {
      default: {
        match: async () => null,
        put: async (key, val) => {
          puts.push({ key, val });
        }
      }
    };
    const ctx = { waitUntil: (p) => waited.push(p) };
    const res = await withCachedEnv(
      {
        cache: mockCaches,
        fetchImpl: async () => {
          fetchCalls++;
          return new Response(JSON.stringify({ products: [1, 2] }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              Date: "Thu, 24 Dec 2026 13:00:00 GMT"
            }
          });
        }
      },
      () => fetchCachedSiteResponse(URL_, ctx)
    );
    await Promise.all(waited);
    eq(fetchCalls, 1, "cache miss fetches once when origin answers 200");
    eq(waited.length, 1, "cache miss registers cache.put via ctx.waitUntil");
    eq(puts.length, 1, "cache miss writes one entry to caches.default");
    eq(
      puts[0].val.headers.get("Cache-Control"),
      "max-age=300",
      "cached copy carries Cache-Control: max-age=300"
    );
    eq(
      await res.json(),
      { products: [1, 2] },
      "caller can still read the returned response body after caching a clone"
    );
    eq(await puts[0].val.json(), { products: [1, 2] }, "cached copy preserves the response body");
  })();

  // Cache miss with non-ok response: does not cache 4xx or 5xx.
  await (async () => {
    const puts = [];
    const waited = [];
    const mockCaches = {
      default: {
        match: async () => null,
        put: async (key, val) => {
          puts.push({ key, val });
        }
      }
    };
    const ctx = { waitUntil: (p) => waited.push(p) };
    const res404 = await withCachedEnv(
      {
        cache: mockCaches,
        fetchImpl: async () => new Response("Not Found", { status: 404 })
      },
      () => fetchCachedSiteResponse(URL_, ctx, { delayMs: 1 })
    );
    eq([res404.ok, res404.status], [false, 404], "non-ok 404 response is returned to the caller");
    eq([puts.length, waited.length], [0, 0], "non-ok 404 response is not cached");

    const res503 = await withCachedEnv(
      {
        cache: mockCaches,
        fetchImpl: async () => new Response("Unavailable", { status: 503 })
      },
      () => fetchCachedSiteResponse(URL_, ctx, { delayMs: 1 })
    );
    eq([res503.ok, res503.status], [false, 503], "non-ok 503 response is returned after retry");
    eq([puts.length, waited.length], [0, 0], "non-ok 503 response is not cached");
  })();

  // Missing caches or missing ctx degrades cleanly to fetchSiteFile.
  await (async () => {
    let fetchCalls = 0;
    const resNoCaches = await withCachedEnv(
      {
        cache: undefined,
        fetchImpl: async () => {
          fetchCalls++;
          return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
        }
      },
      () => fetchCachedSiteResponse(URL_, { waitUntil: () => {} })
    );
    eq(
      [fetchCalls, await resNoCaches.json()],
      [1, { ok: 1 }],
      "missing global caches falls back cleanly to fetchSiteFile"
    );

    const puts = [];
    const resNoCtx = await withCachedEnv(
      {
        cache: {
          default: {
            match: async () => null,
            put: async (k, v) => puts.push({ k, v })
          }
        },
        fetchImpl: async () => new Response(JSON.stringify({ ok: 2 }), { status: 200 })
      },
      () => fetchCachedSiteResponse(URL_, null)
    );
    eq(
      [puts.length, await resNoCtx.json()],
      [0, { ok: 2 }],
      "missing ctx skips cache.put and still returns the fetched response"
    );
  })();

  // Missing Request constructor falls back to URL string as cache key.
  await (async () => {
    const matchedKeys = [];
    const res = await withCachedEnv(
      {
        requestCtor: undefined,
        cache: {
          default: {
            match: async (key) => {
              matchedKeys.push(key);
              return null;
            },
            put: async () => {}
          }
        },
        fetchImpl: async () => new Response(JSON.stringify({ ok: 3 }), { status: 200 })
      },
      () => fetchCachedSiteResponse(URL_, null)
    );
    eq(matchedKeys[0], URL_, "falls back to URL string cache key when Request is unavailable");
    eq(await res.json(), { ok: 3 }, "...and still returns the fetched response");
  })();

  // --- responseServedAt ---

  const validDate = "Thu, 24 Dec 2026 18:00:00 GMT";
  eq(
    responseServedAt(new Response("", { headers: { Date: validDate } })),
    Date.parse(validDate),
    "responseServedAt parses a valid HTTP Date header into a finite ms timestamp"
  );
  eq(
    responseServedAt(new Response("", { headers: {} })),
    null,
    "responseServedAt returns null when the Date header is missing"
  );
  eq(
    responseServedAt({ headers: { get: () => "not-a-valid-date" } }),
    null,
    "responseServedAt returns null when the Date header is invalid"
  );
  eq(responseServedAt(null), null, "responseServedAt returns null when response is null");
  eq(responseServedAt({}), null, "responseServedAt returns null when response has no headers.get");
}

run()
  .then(() => {
    console.log(`\nworker-site-fetch.test.js: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

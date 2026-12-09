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

async function run() {
  const { fetchSiteFile, SITE_FETCH_RETRY_DELAY_MS } =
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

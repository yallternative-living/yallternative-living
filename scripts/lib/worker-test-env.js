/**
 * @fileoverview Shared Worker test environment factory and harness helpers.
 *
 * Composes the low-level D1 and Durable Object emulators in
 * `scripts/lib/d1-emulator.js` with Worker migration/memo resets, default
 * namespace wiring, waitUntil context collection, Stripe webhook signing,
 * console log capture, D1 statement recording, clock freezing, and JSON
 * response construction so `scripts/worker-*.test.js` suites share one
 * canonical test harness while `d1-emulator.js` stays decoupled from
 * `workers/`.
 */

const nodeCrypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const { makeD1, makeNamespace } = require("./d1-emulator.js");

const MEMO_RESET_LOADERS = {
  alert: async () => {
    const { resetAlertMemo } = await import("../../workers/routes/alerts.js");
    resetAlertMemo();
  },
  inventory: async () => {
    const { resetInventoryMemo } = await import("../../workers/state/inventory.js");
    resetInventoryMemo();
  },
  auth: async () => {
    const { resetAuthMemo } = await import("../../workers/routes/fulfillment.js");
    resetAuthMemo();
  },
  siteSettings: async () => {
    const { resetSiteSettingsCache } = await import("../../workers/state/site-data.js");
    if (typeof resetSiteSettingsCache === "function") resetSiteSettingsCache();
  }
};

/**
 * Create a fresh in-memory D1 database, reset schema and any requested
 * per-suite module memos, optionally wrap the D1 handle (e.g. a statement
 * recorder), and apply all migrations.
 */
async function makeMigratedDb({ resets = [], wrapDb } = {}) {
  const { applyMigrations, resetSchemaMemo } = await import("../../workers/migrations-runner.js");
  resetSchemaMemo();
  for (const entry of resets) {
    if (typeof entry === "function") {
      await entry();
    } else if (Object.hasOwn(MEMO_RESET_LOADERS, entry)) {
      await MEMO_RESET_LOADERS[entry]();
    } else {
      throw new Error(`Unknown memo reset hook: ${String(entry)}`);
    }
  }
  const baseDb = makeD1(new DatabaseSync(":memory:"));
  const db = wrapDb ? wrapDb(baseDb) : baseDb;
  await applyMigrations(db);
  return db;
}

/**
 * Build a Worker `env` object backed by a freshly migrated D1 database and
 * opt-in Durable Object namespaces. Keys explicitly set to `undefined` in
 * `overrides` are deleted from the returned `env` to simulate unset bindings.
 */
async function makeWorkerEnv(
  { defaults = {}, resets = [], wrapDb, giftCardLedger = true, rateLimitCounter = true } = {},
  overrides = {}
) {
  const db = await makeMigratedDb({ resets, wrapDb });
  const env = {
    ...defaults,
    STATE_DB: db
  };
  if (giftCardLedger) {
    const { GiftCardLedger } = await import("../../workers/state/gift-card-ledger.js");
    env.GIFT_CARD_LEDGER = makeNamespace(GiftCardLedger);
  }
  if (rateLimitCounter) {
    const { RateLimitCounter } = await import("../../workers/state/rate-limit.js");
    env.RATE_LIMIT_COUNTER = makeNamespace(RateLimitCounter);
  }
  if (overrides) {
    Object.assign(env, overrides);
    for (const key of Object.keys(overrides)) {
      if (overrides[key] === undefined) delete env[key];
    }
  }
  return env;
}

/**
 * Return a reusable `makeEnv(overrides)` function preconfigured with a suite's
 * default bindings, memo resets, D1 wrapper, and Durable Object flags.
 */
function createWorkerEnvFactory(options = {}) {
  return async function makeEnv(overrides = {}) {
    return makeWorkerEnv(options, overrides);
  };
}

/**
 * Return a stateful `freshIp()` generator producing distinct synthetic client
 * IPs under `prefix` (e.g. `"198.51.100"` or `"203.0.113"`) for rate-limit
 * isolation across tests.
 */
function createIpGenerator(prefix = "198.51.100", { start = 0, mod = 240, offset = 1 } = {}) {
  let counter = start;
  return function freshIp() {
    counter += 1;
    return `${prefix}.${(counter % mod) + offset}`;
  };
}

/**
 * Create a Worker ExecutionContext stub that collects `waitUntil` promises so
 * tests can inspect `ctx.promises` and drain queued work via `await ctx.settle()`.
 * Pass `{ settled: true }` to drain with `Promise.allSettled` instead of
 * `Promise.all`.
 */
function collectingCtx({ settled = false } = {}) {
  const promises = [];
  return {
    promises,
    waitUntil(p) {
      promises.push(p);
    },
    async settle() {
      const results = [];
      while (promises.length) {
        const batch = promises.splice(0, promises.length);
        const batchResults = settled ? await Promise.allSettled(batch) : await Promise.all(batch);
        results.push(...batchResults);
      }
      return results;
    }
  };
}

/**
 * Compute a `Stripe-Signature` header (`t=<timestamp>,v1=<hex>`) using
 * HMAC-SHA256 over `${timestamp}.${rawBody}` as UTF-8.
 */
function signStripeWebhook(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = nodeCrypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/**
 * Return a reusable `webhookRequest(event, timestamp)` helper that signs and
 * constructs a POST `${site}/api/stripe-webhook` Request.
 */
function createStripeWebhookRequest({ site, secret }) {
  return function webhookRequest(event, timestamp) {
    const raw = JSON.stringify(event);
    return new Request(`${site}/api/stripe-webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Stripe-Signature": signStripeWebhook(raw, secret, timestamp)
      },
      body: raw
    });
  };
}

/**
 * Capture `console.log`, `console.error`, and `console.warn` during `await fn()`,
 * always restoring all three methods in `finally`.
 */
async function captureLogs(fn) {
  const lines = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  const record = (...args) => lines.push(args.map((a) => String(a)).join(" "));
  console.log = record;
  console.error = record;
  console.warn = record;
  try {
    const value = await fn();
    return { value, logs: lines.join("\n") };
  } finally {
    console.log = originals.log;
    console.error = originals.error;
    console.warn = originals.warn;
  }
}

/**
 * Wrap a D1 binding so every prepared statement and its bound parameters are
 * recorded on `db._statements`. Compatible with `createWorkerEnvFactory({ wrapDb: recordingD1 })`.
 */
function recordingD1(db) {
  const statements = [];
  const realPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const stmt = realPrepare(sql);
    const entry = { sql, params: [] };
    statements.push(entry);
    const realBind = stmt.bind.bind(stmt);
    stmt.bind = (...params) => {
      entry.params = params;
      return realBind(...params);
    };
    return stmt;
  };
  db._statements = statements;
  return db;
}

/**
 * Pin `Date.now()` to `ms` for the duration of `await fn()`, always restoring
 * the original `Date.now` in `finally`.
 */
async function withFrozenNow(ms, fn) {
  const original = Date.now;
  Date.now = () => ms;
  try {
    return await fn();
  } finally {
    Date.now = original;
  }
}

/**
 * Construct a `Response` carrying a JSON-serialized `body` and `status` code.
 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

module.exports = {
  makeMigratedDb,
  makeWorkerEnv,
  createWorkerEnvFactory,
  createIpGenerator,
  collectingCtx,
  signStripeWebhook,
  createStripeWebhookRequest,
  captureLogs,
  recordingD1,
  withFrozenNow,
  jsonResponse
};

/**
 * @fileoverview Shared Worker test environment factory and IP generator.
 *
 * Composes the low-level D1 and Durable Object emulators in
 * `scripts/lib/d1-emulator.js` with Worker migration/memo resets and default
 * namespace wiring so `scripts/worker-*.test.js` suites do not duplicate
 * bootstrap scaffolding while `d1-emulator.js` stays decoupled from `workers/`.
 */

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
  const { applyMigrations, resetSchemaMemo } = await import("../../workers/state/migrations.js");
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

module.exports = {
  makeMigratedDb,
  makeWorkerEnv,
  createWorkerEnvFactory,
  createIpGenerator
};

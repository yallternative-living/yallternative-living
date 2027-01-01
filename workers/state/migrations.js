/**
 * @fileoverview Lightweight runtime D1 schema version guard.
 *
 * Schema DDL (`SCHEMA_STATEMENTS`, `SCHEMA_ALTERS`, and `applyMigrations`)
 * lives in `workers/migrations-runner.js` and `workers/schema.sql`, applied at
 * deploy time (`npx wrangler d1 execute yallternative-state --remote
 * --file=workers/schema.sql` / `scripts/deploy-site.js --deploy-worker`) and
 * in unit tests — never bundled into the production Worker runtime.
 *
 * GUARD, IN TWO LAYERS
 * 1. `schema_version` -- a one-row table (CHECK (id = 1)) holding the applied
 *    version. Cold start executes a single read-only SELECT and fails closed
 *    with an actionable error if the database is uninitialized or behind
 *    `SCHEMA_VERSION`.
 * 2. The isolate-level memo in `ensureSchema` -- after the first request on a
 *    Worker isolate succeeds, later requests execute zero queries. Any failure
 *    clears the memo so the next request retries rather than staying wedged.
 */

/**
 * Bump when `workers/schema.sql` / `workers/migrations-runner.js` changes.
 * See `workers/schema.sql` and `workers/state/README.md` for version history.
 */
export const SCHEMA_VERSION = 29;

export function isNoSuchTable(err) {
  return /no such table/i.test(String((err && err.message) || err));
}

/** Per-isolate memo of the in-flight or completed schema verification. */
let pending = null;

async function verifySchema(db) {
  let row;
  try {
    row = await db.prepare("SELECT version FROM schema_version WHERE id = 1").first();
  } catch (err) {
    if (!isNoSuchTable(err)) throw err;
  }
  const version = row ? Number(row.version) : 0;
  if (version >= SCHEMA_VERSION) return { applied: false, version };
  const err = new Error(
    `D1 schema v${version} < v${SCHEMA_VERSION}; run the versioned upgrade SQL migration(s) under workers/migrations/ via npx wrangler d1 execute yallternative-state --remote (or npm run deploy:worker) and verify schema_version before deploying`
  );
  err.code = "D1_SCHEMA_BEHIND";
  throw err;
}

/**
 * The call sites' entry point: one read-only query on isolate cold start,
 * zero queries on subsequent requests. Put it at the top of any handler that
 * touches D1.
 *
 * @param {object} db D1 binding
 * @returns {Promise<{applied: boolean, version: number}>}
 */
export function ensureSchema(db) {
  if (!pending) {
    pending = verifySchema(db).catch((err) => {
      pending = null; // let the next request try again
      throw err;
    });
  }
  return pending;
}

/** Test seam: forgets the isolate memo. */
export function resetSchemaMemo() {
  pending = null;
}

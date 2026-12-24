/**
 * @fileoverview job_state -- "when did this scheduled job last run" markers,
 * plus the shared transient-D1 retry helpers used by scheduled jobs and owner
 * alerts.
 *
 * The Worker's cron fires hourly (wrangler.toml [triggers]). Jobs that must
 * run once a day (order digest, low-stock check, market reminders) or once a
 * month (reaction export) record the New York calendar day or month they last
 * ran here and skip when it has not changed. Deliberately not a lock: two
 * overlapping cron invocations are rare and every job is idempotent on its
 * own (email idempotency keys, notified_at flags).
 */

/** Default attempts (initial + 2 retries) for transient D1 errors. */
export const D1_RETRY_ATTEMPTS = 3;

/** Exponential backoff base delay between transient D1 retries (150ms, 300ms). */
export const D1_RETRY_BASE_DELAY_MS = 150;

/**
 * Cloudflare D1 errors that are documented as transient / retryable (error 7500,
 * storage resets, timeouts, transient node resolution, locks). SQL syntax,
 * constraint and missing-table errors intentionally do NOT match.
 */
const TRANSIENT_D1_RE =
  /D1_ERROR:\s*(?:internal error|[^\n]*(?:timed?\s*out|reset|overloaded|unavailable|connection lost))|internal error[^;\n]*;\s*reference\s*=|internal error in D1 DB storage|internal error while starting up D1 DB storage|D1 DB storage operation exceeded timeout|Cannot resolve D1 DB due to transient issue|Network connection lost|object to be reset|database is locked|SQLITE_BUSY|\boverloaded\b|\bcode[:\s=]*7500\b/i;

/** Message text including bounded `err.cause` chain when Cloudflare attaches one. */
export function d1ErrorMessage(err) {
  if (!err) return "";
  const parts = [];
  const seen = new Set();
  let cur = err;
  for (let depth = 0; cur && depth < 4 && !seen.has(cur); depth++) {
    seen.add(cur);
    const text = String(cur.message || cur);
    if (text && !parts.some((p) => p.includes(text))) parts.push(text);
    cur = cur.cause;
  }
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : `${parts[0]} (cause: ${parts.slice(1).join(" -> ")})`;
}

/**
 * Cloudflare D1 uses code 7500 for multiple SQL/auth errors as well as internal
 * errors (e.g. `not authorized: SQLITE_AUTH [code: 7500]`). Match deterministic
 * SQLite/auth failures FIRST so they never retry or debounce as transient.
 */
const NON_TRANSIENT_SQLITE_RE =
  /no such (?:table|column|index)|syntax error|SQLITE_CONSTRAINT|UNIQUE constraint|CHECK constraint|NOT NULL constraint|FOREIGN KEY constraint|SQLITE_AUTH|not authorized/i;

/** True when `err` (or a nested `cause`) looks like a transient Cloudflare D1 failure. */
export function isTransientD1Error(err) {
  if (!err) return false;
  const msg = d1ErrorMessage(err);
  if (NON_TRANSIENT_SQLITE_RE.test(msg)) return false;
  const seen = new Set();
  let cur = err;
  for (let depth = 0; cur && depth < 4 && !seen.has(cur); depth++) {
    seen.add(cur);
    if (Number(cur.code) === 7500) return true;
    cur = cur.cause;
  }
  return TRANSIENT_D1_RE.test(msg);
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs an idempotent D1 operation, retrying with exponential backoff only on
 * transient D1 errors. Non-transient errors are rethrown immediately.
 */
export async function withD1Retry(fn, options = {}) {
  const attempts = Math.max(1, Math.floor(Number(options.attempts) || D1_RETRY_ATTEMPTS));
  const baseDelayMs = Math.max(
    0,
    Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : D1_RETRY_BASE_DELAY_MS
  );
  const label = options.label || "d1";
  const onRetry = typeof options.onRetry === "function" ? options.onRetry : null;
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt >= attempts || !isTransientD1Error(err)) throw err;
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      if (onRetry) {
        onRetry(err, attempt, delayMs);
      } else {
        console.warn(
          `${label}: transient D1 error on attempt ${attempt}/${attempts}, retrying in ${delayMs}ms:`,
          d1ErrorMessage(err)
        );
      }
      if (delayMs > 0) await pause(delayMs);
    }
  }
  throw lastErr;
}

export async function getJobState(db, job, retryOptions) {
  if (!db) return null;
  const row = await withD1Retry(
    () => db.prepare("SELECT value FROM job_state WHERE job = ?").bind(job).first(),
    { label: `job-state:get(${job})`, ...retryOptions }
  );
  return row ? String(row.value) : null;
}

export async function setJobState(db, job, value, now = Date.now(), retryOptions) {
  if (!db) return;
  await withD1Retry(
    () =>
      db
        .prepare(
          "INSERT INTO job_state (job, value, updated_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(job) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        )
        .bind(job, String(value), now)
        .run(),
    { label: `job-state:set(${job})`, ...retryOptions }
  );
}

/** Calendar day in America/New_York as YYYY-MM-DD, plus the local hour. */
export function nyClock(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit"
  }).formatToParts(new Date(now));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const hour = Number(get("hour")) % 24;
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    month: `${get("year")}-${get("month")}`,
    hour
  };
}

/**
 * True (and records the run) when `job` has not yet run on the current NY
 * day and the local hour has reached `hour`. Call it at the top of a daily
 * job; do the work only when it returns true.
 */
export async function claimDaily(db, job, hour, now = Date.now()) {
  const clock = nyClock(now);
  if (clock.hour < (Number(hour) || 0)) return false;
  const last = await getJobState(db, job);
  if (last === clock.day) return false;
  await setJobState(db, job, clock.day, now);
  return true;
}

/** Monthly variant: runs once per NY calendar month, on or after `dayOfMonth`. */
export async function claimMonthly(db, job, dayOfMonth, now = Date.now()) {
  const clock = nyClock(now);
  const day = Number(clock.day.slice(-2));
  if (day < (Number(dayOfMonth) || 1)) return false;
  const last = await getJobState(db, job);
  if (last === clock.month) return false;
  await setJobState(db, job, clock.month, now);
  return true;
}

/**
 * @fileoverview Owner alerts -- "something in the Worker broke, and a person
 * needs to know".
 *
 * Until this existed every failure in workers/ was a console.error into
 * Cloudflare's tail log, which is ephemeral and which nobody reads. A gift-card
 * unwind that could not expire its session, the sales-tax probe failing open to
 * no tax, a webhook handler throwing after it took the exactly-once claim, a
 * cron step dying every hour, a retention email given up on -- all of them
 * left a shopper or the shop's books wrong with no signal to the shop.
 *
 * `alertOwner` emails the shop through the same Resend helper every other
 * owner-facing email uses, and it is built to be safe to call from anywhere:
 *
 *   NEVER THROWS. Every await is inside a try/catch that degrades to a
 *     console.error carrying the same marker, so a broken alert can never be
 *     the reason a checkout or a webhook fails.
 *   NEVER BLOCKS. The work is handed to ctx.waitUntil (or simply detached when
 *     there is no ctx); the caller carries on and the money path does not wait
 *     on Resend.
 *   STORM-PROOF. One email per `key` per ALERT_WINDOW_MS (six hours). The
 *     claim is a single atomic upsert on the existing `job_state` table
 *     (job = "alert:<key>") whose WHERE clause only lets the row be taken when
 *     the previous send is older than the window, so two isolates racing on
 *     the same failure cannot both win. An in-memory memo in front of it saves
 *     the D1 query for the repeats within one isolate. Without D1 the memo is
 *     the only guard -- per isolate rather than global, which is still a cap.
 *   MASKED. Gift-card codes are stored value; the body only ever carries their
 *     last four characters.
 *
 * The recipient is `site.alertEmail` from content.json when the shop has set
 * one in the CMS (admin/config.yml, "Emails to me · Where shop alerts go"),
 * otherwise `ALERT_NOTIFY_EMAIL` (optional private Worker secret so a personal
 * technical-contact address stays out of the public repo), otherwise the same
 * ladder the order digest walks: ORDER_NOTIFY_EMAIL -> RESTOCK_NOTIFY_EMAIL ->
 * the contact address.
 */

import { fromAddress, sendEmail } from "./gift-cards.js";
import { CANONICAL_HELLO_EMAIL } from "./email-shell.js";
import { loadSiteSettings } from "../state/site-data.js";
import { ensureSchema } from "../state/migrations.js";
import { d1ErrorMessage, withD1Retry } from "../state/job-state.js";

/** One email per key per this long. Six hours: long enough that an hourly cron
 *  failing all night is one email, short enough that a problem still on fire
 *  the next working day is mentioned again. */
export const ALERT_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Longer dedupe window for daily/monthly scheduled jobs so an ongoing issue
 *  pages at most once per day instead of four times a day. */
export const DAILY_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Consecutive transient-error ticks required before a daily/monthly cron
 *  job sends an alert email. Single blips are still logged. */
export const TRANSIENT_ALERT_MIN_FAILURES = 2;

/** Minimum gap between two failures to count as distinct ticks (absorbs
 *  Cloudflare's at-least-once duplicate deliveries of the same cron tick). */
export const TRANSIENT_STREAK_MIN_GAP_MS = 15 * 60 * 1000;

/** Maximum gap between two ticks to count as a consecutive streak. */
export const TRANSIENT_STREAK_GAP_MS = 2.5 * 60 * 60 * 1000;

/** The string to search for in the Worker's log; every alert logs with it
 *  whether or not the email went out. */
export const LOG_MARKER = "owner-alert";

const DEFAULT_RECIPIENT = CANONICAL_HELLO_EMAIL;
const SUBJECT_PREFIX = "[Shop alert] ";
const JOB_PREFIX = "alert:";
const FALLBACK_CACHE_ORIGIN = "https://yallternative-checkout.internal";

function normalizeAlertKey(key) {
  return String(key || "unknown").replace(/\s+/g, "-");
}

/** Same shapes routes/gift-cards.js accepts (grouped, flat, and the minted
 *  YALL-/YALL-PTS- promotion codes), matched anywhere in free text. */
const CODE_RE = /\bYALL-(?:PTS-)?(?:[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}|[0-9A-Z]{6,16})\b/g;

/** Per-isolate "last sent" memo: key -> ms. */
let lastSent = new Map();
/** Per-isolate transient failure streaks: key -> { count, lastAt }. */
let failureStreaks = new Map();

/** Test seam: forgets the isolate memos. */
export function resetAlertMemo() {
  lastSent = new Map();
  failureStreaks = new Map();
}

/**
 * `YALL-AB12-CD34-EF56` -> `YALL-****-****-EF56`, and the same idea for the
 * flat and promotion-code shapes. Anything that is not a code comes back as is.
 */
export function maskGiftCardCode(value) {
  const text = String(value == null ? "" : value);
  return text.replace(CODE_RE, (code) => {
    const tail = code.slice(-4);
    return code.startsWith("YALL-PTS-") ? `YALL-PTS-****${tail}` : `YALL-****-****-${tail}`;
  });
}

function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** The env-only ladder, for callers that must not fetch anything. */
export function envAlertRecipient(env) {
  const dedicated = env && env.ALERT_NOTIFY_EMAIL;
  if (isEmail(dedicated)) return dedicated.trim();
  return (env && (env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL)) || DEFAULT_RECIPIENT;
}

/**
 * Where alerts go: the CMS field first, then the env ladder. Degrades to the
 * env ladder when content.json is unreachable -- an alert about the site being
 * down must not depend on the site being up.
 */
export async function alertRecipient(env, ctx) {
  let site = {};
  try {
    site = await loadSiteSettings(env, ctx);
  } catch {
    site = {};
  }
  const fromCms = site && site.alertEmail;
  return isEmail(fromCms) ? fromCms.trim() : envAlertRecipient(env);
}

function defaultCache() {
  if (
    typeof caches === "undefined" ||
    !caches ||
    !caches.default ||
    typeof Request !== "function" ||
    typeof Response !== "function"
  ) {
    return null;
  }
  return caches.default;
}

function fallbackDedupeKey(key) {
  return new Request(`${FALLBACK_CACHE_ORIGIN}/sent/${encodeURIComponent(key)}`);
}

function streakCacheKey(key) {
  return new Request(`${FALLBACK_CACHE_ORIGIN}/streak/${encodeURIComponent(key)}`);
}

function newClaimValue(now) {
  const nonce =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 12);
  return `${now}:${nonce}`;
}

/**
 * Global Durable Object fallback used only when D1 dedupe fails, so alerts
 * remain capped across ALL Cloudflare locations even during a total D1 outage
 * (caches.default alone is colo-local and unreliable on *.workers.dev).
 *
 * @returns {Promise<{checked: boolean, deduped: boolean}>}
 */
async function checkGlobalFallbackCounter(env, key, now, windowMs) {
  const ns = env && env.RATE_LIMIT_COUNTER;
  if (!ns || typeof ns.idFromName !== "function" || typeof ns.get !== "function") {
    return { checked: false, deduped: false };
  }
  const period = Math.max(1, Math.ceil(windowMs / 1000));
  try {
    const stub = ns.get(ns.idFromName(`alert-dedupe:${period}:${key}`));
    const res = await stub.fetch("https://rate-limit/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit: 1, period, now })
    });
    if (!res || !res.ok) {
      throw new Error(`DO answered HTTP ${res ? res.status : "unknown"}`);
    }
    const body = await res.json();
    if (!body || typeof body.success !== "boolean") {
      throw new Error("DO returned an invalid response payload");
    }
    return { checked: true, deduped: body.success === false };
  } catch (err) {
    console.error(`${LOG_MARKER}: global fallback dedupe failed:`, d1ErrorMessage(err));
    return { checked: false, deduped: false };
  }
}

/**
 * Colo-local Cache API guard used when both D1 and the Durable Object fallback
 * are unavailable. Returns the recorded `sentAt` timestamp when deduped so the
 * isolate memo never slides forward past the real send time.
 *
 * @returns {Promise<{deduped: boolean, sentAt?: number}>}
 */
async function checkAndMarkFallbackCache(key, now, windowMs) {
  const cache = defaultCache();
  if (!cache) return { deduped: false };
  try {
    const cacheKey = fallbackDedupeKey(key);
    const hit = await cache.match(cacheKey);
    if (hit) {
      let sentAt;
      try {
        const parsed = await hit.json();
        const candidate = Number(parsed && parsed.sentAt);
        if (Number.isFinite(candidate) && candidate > 0) sentAt = candidate;
      } catch {
        // Legacy or plain entry: still deduped, just do not slide `lastSent`.
      }
      return { deduped: true, sentAt };
    }
    const maxAge = Math.max(1, Math.ceil(windowMs / 1000));
    await cache.put(
      cacheKey,
      new Response(JSON.stringify({ sentAt: now }), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${maxAge}`
        }
      })
    );
    return { deduped: false };
  } catch (err) {
    console.error(`${LOG_MARKER}: fallback dedupe cache failed:`, d1ErrorMessage(err));
    return { deduped: false };
  }
}

/**
 * Records a transient failure for `key` and returns true once the streak has
 * reached `minFailures` distinct ticks within `maxGapMs`. Uses the colo Cache
 * API plus an isolate memo so it never adds load to an unhealthy D1.
 */
export async function recordTransientFailure(
  key,
  {
    now = Date.now(),
    minFailures = TRANSIENT_ALERT_MIN_FAILURES,
    minGapMs = TRANSIENT_STREAK_MIN_GAP_MS,
    maxGapMs = TRANSIENT_STREAK_GAP_MS
  } = {}
) {
  const cleanKey = normalizeAlertKey(key);
  let prev = failureStreaks.get(cleanKey) || null;
  const cache = defaultCache();
  if (cache) {
    try {
      const hit = await cache.match(streakCacheKey(cleanKey));
      if (hit) {
        const parsed = await hit.json();
        if (
          parsed &&
          Number.isFinite(Number(parsed.count)) &&
          Number.isFinite(Number(parsed.lastAt)) &&
          (!prev || Number(parsed.lastAt) >= prev.lastAt)
        ) {
          prev = { count: Number(parsed.count), lastAt: Number(parsed.lastAt) };
        }
      }
    } catch {
      // Cache read failure falls back to the isolate memo above.
    }
  }

  // Duplicate cron delivery (same tick delivered twice within minGapMs): keep
  // the existing count so one blip cannot look like two consecutive hours.
  if (prev && now >= prev.lastAt && now - prev.lastAt < minGapMs) {
    failureStreaks.set(cleanKey, prev);
    return { count: prev.count, shouldAlert: prev.count >= minFailures };
  }

  const inStreak = prev && now >= prev.lastAt && now - prev.lastAt <= maxGapMs;
  const next = { count: inStreak ? prev.count + 1 : 1, lastAt: now };
  failureStreaks.set(cleanKey, next);

  if (cache) {
    try {
      const maxAge = Math.max(1, Math.ceil(maxGapMs / 1000));
      await cache.put(
        streakCacheKey(cleanKey),
        new Response(JSON.stringify(next), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${maxAge}`
          }
        })
      );
    } catch {
      // Cache write failure leaves the isolate memo holding the streak.
    }
  }
  return { count: next.count, shouldAlert: next.count >= minFailures };
}

/** Clears any transient-failure streak for `key` after a successful run. */
export async function clearTransientFailure(key) {
  const cleanKey = normalizeAlertKey(key);
  failureStreaks.delete(cleanKey);
  const cache = defaultCache();
  if (!cache) return;
  try {
    await cache.delete(streakCacheKey(cleanKey));
  } catch {
    // Best-effort cleanup; the streak also expires on max-age.
  }
}

/**
 * Takes the once-per-window slot for `key`. True when this call should send.
 *
 * Memo first (free), then the atomic D1 upsert (retried on transient D1
 * errors, checking `claimValue` on retry so an ambiguous commit is never lost,
 * and caching `existing.updated_at` on rejection so warm isolates never slide
 * the window forward). When D1 is still unavailable, falls back to the global
 * `RATE_LIMIT_COUNTER` Durable Object (when `env` is supplied), then the colo
 * Cache API, then the isolate memo.
 */
export async function claimAlertSlot(db, key, now = Date.now(), windowMs = ALERT_WINDOW_MS, env) {
  const cleanKey = normalizeAlertKey(key);
  const previous = lastSent.get(cleanKey);
  if (previous !== undefined && now - previous < windowMs) return false;

  if (db) {
    try {
      await ensureSchema(db);
      const claimValue = newClaimValue(now);
      const outcome = await withD1Retry(
        async (attempt) => {
          const result = await db
            .prepare(
              "INSERT INTO job_state (job, value, updated_at) VALUES (?, ?, ?) " +
                "ON CONFLICT(job) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at " +
                "WHERE job_state.updated_at <= ?"
            )
            .bind(JOB_PREFIX + cleanKey, claimValue, now, now - windowMs)
            .run();
          const changed = result && result.meta ? Number(result.meta.changes) : 1;
          if (changed >= 1) return { won: true };
          const existing = await db
            .prepare("SELECT value, updated_at FROM job_state WHERE job = ?")
            .bind(JOB_PREFIX + cleanKey)
            .first();
          if (attempt > 1 && existing && String(existing.value) === claimValue) {
            return { won: true };
          }
          const updatedAt = Number(existing && existing.updated_at);
          return {
            won: false,
            lastAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : undefined
          };
        },
        { label: `${LOG_MARKER}:dedupe(${cleanKey})` }
      );
      if (!outcome.won) {
        if (outcome.lastAt !== undefined) lastSent.set(cleanKey, outcome.lastAt);
        return false;
      }
    } catch (err) {
      console.error(
        `${LOG_MARKER}: dedupe store unavailable, falling back to DO/cache/memo:`,
        d1ErrorMessage(err)
      );
      const global = await checkGlobalFallbackCounter(env, cleanKey, now, windowMs);
      if (global.checked) {
        if (global.deduped) return false;
      } else {
        const cached = await checkAndMarkFallbackCache(cleanKey, now, windowMs);
        if (cached.deduped) {
          if (cached.sentAt !== undefined) lastSent.set(cleanKey, cached.sentAt);
          return false;
        }
      }
    }
  }
  lastSent.set(cleanKey, now);
  return true;
}

function detailLines(details) {
  if (details == null) return [];
  if (typeof details === "string") return details.split("\n");
  if (typeof details !== "object") return [String(details)];
  return Object.keys(details)
    .filter((name) => details[name] !== undefined && details[name] !== null && details[name] !== "")
    .map((name) => `${name}: ${String(details[name])}`);
}

function windowDescription(windowMs) {
  if (windowMs === ALERT_WINDOW_MS) return "six hours";
  const hours = windowMs / (60 * 60 * 1000);
  if (hours >= 1 && Math.abs(hours - Math.round(hours)) < 0.01) {
    const rounded = Math.round(hours);
    return rounded === 1 ? "hour" : `${rounded} hours`;
  }
  const minutes = Math.max(1, Math.round(windowMs / 60000));
  return minutes === 1 ? "minute" : `${minutes} minutes`;
}

/**
 * The plain-text body. Exported so the test can pin the shape: what failed,
 * the ids, the time, the log marker to search for.
 */
export function formatAlertBody({
  key,
  subject,
  details,
  now = Date.now(),
  workerName,
  windowMs = ALERT_WINDOW_MS,
  dedicatedRecipient = false
}) {
  const worker = workerName || "yallternative-checkout";
  const effectiveWindowMs = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : ALERT_WINDOW_MS;
  const lines = [
    "Something in the shop's checkout Worker needs a look.",
    "",
    `What failed: ${subject}`,
    `When: ${new Date(now).toISOString()} (UTC)`,
    `Alert key: ${key}`,
    ""
  ];
  const detail = detailLines(details);
  if (detail.length) {
    lines.push("Details:");
    for (const line of detail) lines.push(`  ${line}`);
    lines.push("");
  }
  lines.push(
    `Where to look: Cloudflare -> Workers & Pages -> ${worker} -> Logs, ` +
      `and search for "${LOG_MARKER} ${key}".`,
    "",
    `This alert goes out at most once every ${windowDescription(effectiveWindowMs)} per problem, so the same ` +
      "failure may have happened more than once since." +
      (dedicatedRecipient ? "" : " If you are not sure what to do, forward this email to Steven.")
  );
  return maskGiftCardCode(lines.join("\n"));
}

async function deliver(env, ctx, { key, subject, details, now, windowMs }) {
  const effectiveWindowMs = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : ALERT_WINDOW_MS;
  const shouldSend = await claimAlertSlot(env && env.STATE_DB, key, now, effectiveWindowMs, env);
  if (!shouldSend) return { sent: false, reason: "deduped" };

  if (!env || !env.RESEND_API_KEY) {
    console.error(`${LOG_MARKER} ${key}: RESEND_API_KEY is not set; alert logged only`);
    return { sent: false, reason: "no-resend" };
  }

  const to = await alertRecipient(env, ctx);
  const dedicated = env && isEmail(env.ALERT_NOTIFY_EMAIL) ? env.ALERT_NOTIFY_EMAIL.trim() : "";
  const text = formatAlertBody({
    key,
    subject,
    details,
    now,
    workerName: undefined,
    windowMs: effectiveWindowMs,
    dedicatedRecipient: Boolean(dedicated && to === dedicated)
  });
  const result = await sendEmail(env, {
    from: fromAddress(env),
    to,
    subject: SUBJECT_PREFIX + maskGiftCardCode(subject),
    text
  });
  if (!result.ok) {
    console.error(`${LOG_MARKER} ${key}: Resend refused the alert (${result.status})`);
    return { sent: false, reason: `resend-${result.status}` };
  }
  return { sent: true, to };
}

/**
 * Tell the shop something broke. Fire-and-forget: returns the settled promise
 * (for tests and callers that want the outcome) but never rejects, and the
 * work runs behind ctx.waitUntil when a ctx is given.
 *
 * @param {object} env the Worker env
 * @param {{waitUntil?: Function}|null} ctx the execution context, or null
 * @param {{key: string, subject: string, details?: object|string, now?: number, windowMs?: number}} alert
 *   `key` identifies the PROBLEM (not the occurrence) -- it is the dedupe unit
 *   and the thing to search the log for. `details` is a flat object of ids, or
 *   a string; gift-card codes in either are masked.
 * @returns {Promise<{sent: boolean, reason?: string, to?: string}>}
 */
export function alertOwner(env, ctx, alert) {
  const key = normalizeAlertKey(alert && alert.key);
  const subject = String((alert && alert.subject) || "Something in the Worker failed");
  const details = alert ? alert.details : undefined;
  const now = alert && Number.isFinite(alert.now) ? alert.now : Date.now();
  const windowMs = alert ? alert.windowMs : undefined;

  // The log line is unconditional: it is the thing the email tells the
  // reader to search for, and the only record when email is unavailable.
  console.error(
    `${LOG_MARKER} ${key}: ${maskGiftCardCode(subject)}`,
    maskGiftCardCode(detailLines(details).join(" | "))
  );

  const work = deliver(env, ctx, { key, subject, details, now, windowMs }).catch((err) => {
    console.error(`${LOG_MARKER} ${key}: could not email the alert:`, d1ErrorMessage(err));
    return { sent: false, reason: "threw" };
  });
  try {
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
  } catch {
    // A ctx that refuses the promise still gets the detached work above.
  }
  return work;
}

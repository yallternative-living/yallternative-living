/**
 * @fileoverview D1 access for the retention layer: order signals, the delayed
 * email queue, the suppression list, the birthday club and minted welcome
 * codes.
 *
 * WHY THIS SHAPE
 * Everything here follows the two rules the rest of `workers/state/` follows:
 * a write is idempotent by primary key (INSERT OR IGNORE, never a
 * read-then-write pair), and a read is served by an index that exists in
 * `workers/schema.sql`. Nothing grows without a sweeper -- `sweepEmailQueue`
 * is called from the cron handler alongside the webhook sweep.
 *
 * SCHEDULING: A D1 QUEUE, NOT ONE DURABLE OBJECT ALARM PER ORDER.
 * Both work. The queue wins here because the sends are day-scale, so minute
 * precision is worthless; because a DO-per-order is one object plus one alarm
 * per order whose state cannot be listed, audited or replayed by hand; and
 * because a dropped alarm is silent while an undrained row is visible to
 * `wrangler d1 execute "SELECT * FROM email_queue WHERE status = 'pending'"`.
 * The `scheduled` handler in workers/checkout.js already existed for the
 * webhook sweep, so this adds a query, not a subsystem.
 *
 * PII
 * `order_signals` stores both `email` and `email_hash`. The address is there
 * because an email cannot be sent to a hash; the hash is what every log line,
 * idempotency key and Stripe metadata field uses, so an operational trace never
 * carries the address. The unsubscribe link carries `unsub_id` -- an HMAC of
 * the address, one-way and unguessable -- so no URL anywhere holds an email.
 */

import { normalizeEmail } from "./loyalty.js";
import {
  MIN_SECRET_LENGTH,
  bytesToHex,
  hmacSha256,
  sha256Hex,
  timingSafeEqualStrings
} from "./crypto.js";

export { normalizeEmail };

/** Queue kinds. A row with any other `kind` is skipped by the drain, loudly. */
export const EMAIL_KINDS = [
  "usage-guide",
  "review-request",
  "replenishment",
  "recovery",
  "recovery-followup",
  "birthday",
  "loyalty-reward",
  "referral-reward",
  "welcome-code",
  "winback",
  "reward-expiry-reminder"
];

/**
 * The four automated marketing email topics a shopper can manage individually.
 * Hard bounces in `email_suppression` always outrank all four.
 */
export const EMAIL_TOPICS = ["lifecycle", "restock", "market", "birthday"];

/** Maps each `email_queue.kind` to its corresponding email topic. */
export const EMAIL_KIND_TOPICS = Object.freeze({
  "usage-guide": "lifecycle",
  "review-request": "lifecycle",
  replenishment: "lifecycle",
  recovery: "lifecycle",
  "recovery-followup": "lifecycle",
  "loyalty-reward": "lifecycle",
  "referral-reward": "lifecycle",
  "welcome-code": "lifecycle",
  winback: "lifecycle",
  "reward-expiry-reminder": "lifecycle",
  birthday: "birthday"
});

export function isValidEmailTopic(topic) {
  return typeof topic === "string" && EMAIL_TOPICS.includes(topic);
}

export function topicForEmailKind(kind) {
  return EMAIL_KIND_TOPICS[kind] || null;
}

/** A queued send is abandoned after this many failed attempts. */
export const MAX_SEND_ATTEMPTS = 5;

const RETENTION_SECRET_ERROR = `retention: signing secret must be at least ${MIN_SECRET_LENGTH} characters.`;

/** SHA-256, lowercase hex. Used for `email_hash` and idempotency keys. */
export async function hashEmail(email) {
  return sha256Hex(normalizeEmail(email));
}

/**
 * The opaque id an unsubscribe link carries in place of the address.
 *
 * Deterministic (the same address always yields the same id, so the row is
 * written once), one-way (SHA-256 HMAC under the signing secret) and
 * unguessable without that secret.
 */
export async function unsubscribeId(secret, email) {
  return bytesToHex(
    await hmacSha256(secret, `unsub-id:${normalizeEmail(email)}`, RETENTION_SECRET_ERROR)
  ).slice(0, 32);
}

/**
 * `<unsub_id>.<signature>`. The signature lets the route reject a random or
 * tampered token with zero database reads, which is what keeps the endpoint
 * from being a free enumeration oracle over `email_contacts`.
 */
export async function unsubscribeToken(secret, email) {
  const id = await unsubscribeId(secret, email);
  const sig = bytesToHex(await hmacSha256(secret, `unsub:${id}`, RETENTION_SECRET_ERROR)).slice(
    0,
    32
  );
  return `${id}.${sig}`;
}

/** @returns {Promise<{valid: boolean, unsubId?: string}>} */
export async function verifyUnsubscribeToken(secret, token) {
  if (typeof token !== "string" || token.length > 128) return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[a-f0-9]{32}$/.test(parts[0])) return { valid: false };
  const expected = bytesToHex(
    await hmacSha256(secret, `unsub:${parts[0]}`, RETENTION_SECRET_ERROR)
  ).slice(0, 32);
  return timingSafeEqualStrings(expected, parts[1])
    ? { valid: true, unsubId: parts[0] }
    : { valid: false };
}

/* ------------------------------------------------------------ order signals */

function joinList(values, cap = 400) {
  const list = (Array.isArray(values) ? values : [])
    .map((v) => String(v === null || v === undefined ? "" : v).trim())
    .filter(Boolean);
  return Array.from(new Set(list)).join(",").slice(0, cap);
}

/**
 * One row per paid order. Idempotent on the Stripe session id, so a redelivered
 * `checkout.session.completed` writes nothing and reports `recorded: false`.
 *
 * @param {object} db D1 binding
 * @param {{orderId: string, email: string, productIds?: string[], categories?: string[]}} args
 * @returns {Promise<{recorded: boolean, emailHash: string}>}
 */
export async function recordOrder(db, args, now = Date.now()) {
  const params = args || {};
  const orderId = String(params.orderId || "").trim();
  if (!orderId) throw new TypeError("retention: orderId is required.");
  const email = normalizeEmail(params.email);
  const emailHash = await hashEmail(email);
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO order_signals (order_id, email, email_hash, product_ids, categories, " +
        "placed_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(orderId, email, emailHash, joinList(params.productIds), joinList(params.categories), now)
    .run();
  return { recorded: (res && res.meta && res.meta.changes) === 1, emailHash };
}

/** @returns {Promise<object|null>} the signal row, or null. */
export async function getOrderSignal(db, orderId) {
  return db
    .prepare("SELECT * FROM order_signals WHERE order_id = ?")
    .bind(String(orderId || ""))
    .first();
}

/**
 * True if this address placed any completed order in `order_signals` at or
 * after `sinceMs`. Served by `order_signals_email (email, placed_at)`.
 *
 * Used by abandoned-cart recovery sends so a shopper who already completed an
 * order never receives a stale 45-minute or 24-hour reminder.
 *
 * @param {object} db D1 binding
 * @param {string} email shopper email
 * @param {number} sinceMs session expiry timestamp (epoch ms)
 * @returns {Promise<boolean>}
 */
export async function hasOrderAfter(db, email, sinceMs) {
  if (!db) return false;
  let key;
  try {
    key = normalizeEmail(email);
  } catch {
    return false;
  }
  const since = Number.isFinite(Number(sinceMs)) ? Math.round(Number(sinceMs)) : 0;
  const row = await db
    .prepare("SELECT 1 AS found FROM order_signals WHERE email = ? AND placed_at >= ? LIMIT 1")
    .bind(key, since)
    .first();
  return Boolean(row);
}

/**
 * Product ids this buyer ordered in any OTHER order placed at or after
 * `placedAt`. Served by `order_signals_email (email, placed_at)`.
 *
 * Used by the replenishment drain so an early repeat buyer is never nagged to
 * restock a jar they already reordered.
 *
 * @param {object} db D1 binding
 * @param {string} email buyer email
 * @param {string} orderId original order id to exclude
 * @param {number} placedAt original order timestamp (epoch ms)
 * @returns {Promise<Set<string>>}
 */
export async function reorderedProductIdsAfter(db, email, orderId, placedAt) {
  const reordered = new Set();
  if (!db) return reordered;
  let key;
  try {
    key = normalizeEmail(email);
  } catch {
    return reordered;
  }
  const since = Number.isFinite(Number(placedAt)) ? Math.round(Number(placedAt)) : 0;
  const res = await db
    .prepare(
      "SELECT product_ids FROM order_signals WHERE email = ? AND order_id != ? AND placed_at >= ?"
    )
    .bind(key, String(orderId || ""), since)
    .all();
  for (const row of (res && res.results) || []) {
    for (const id of String((row && row.product_ids) || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)) {
      reordered.add(id);
    }
  }
  return reordered;
}

/* -------------------------------------------------------------- email queue */

/**
 * Schedules one send. `id` is the idempotency key and carries the (kind,
 * subject) pair -- e.g. `usage-guide:cs_test_123` -- so a redelivered webhook
 * or a re-run cron enqueues nothing.
 *
 * @param {object} db D1 binding
 * @param {{id: string, kind: string, email: string, payload?: object, sendAfter: number}} args
 * @returns {Promise<{queued: boolean}>} false when the row already existed
 */
export async function enqueueEmail(db, args, now = Date.now()) {
  const params = args || {};
  const id = String(params.id || "").trim();
  if (!id || id.length > 200) throw new TypeError("retention: queue id is required.");
  if (!EMAIL_KINDS.includes(params.kind)) {
    throw new TypeError(`retention: unknown email kind "${params.kind}".`);
  }
  const email = normalizeEmail(params.email);
  const sendAfter = Number(params.sendAfter);
  if (!Number.isFinite(sendAfter)) throw new TypeError("retention: sendAfter must be a number.");
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO email_queue (id, kind, email, payload, send_after, status, attempts, " +
        "created_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)"
    )
    .bind(id, params.kind, email, JSON.stringify(params.payload || {}), Math.round(sendAfter), now)
    .run();
  return { queued: (res && res.meta && res.meta.changes) === 1 };
}

/**
 * Moves one queued send to a new due time.
 *
 * PENDING ROWS ONLY, and that clause is the whole safety story: a row already
 * `sent` must not be resurrected by a later reschedule, and a row the drain has
 * marked `failed` after five refusals is evidence of a configuration problem,
 * not work to retry on a new date. `attempts` is deliberately untouched -- the
 * send is the same send, just later.
 *
 * @param {object} db D1 binding
 * @param {string} id the queue row's id, e.g. `usage-guide:cs_test_123`
 * @param {number} sendAfter epoch ms
 * @returns {Promise<{moved: boolean}>} false when there was no pending row
 */
export async function rescheduleQueuedEmail(db, id, sendAfter) {
  const when = Number(sendAfter);
  if (!Number.isFinite(when)) throw new TypeError("retention: sendAfter must be a number.");
  const res = await db
    .prepare("UPDATE email_queue SET send_after = ? WHERE id = ? AND status = 'pending'")
    .bind(Math.round(when), String(id))
    .run();
  return { moved: (res && res.meta && res.meta.changes) > 0 };
}

/**
 * Pending rows whose time has come, oldest first. Served entirely by
 * `email_queue_due (status, send_after)`.
 *
 * @returns {Promise<object[]>}
 */
export async function dueEmails(db, now = Date.now(), limit = 25) {
  const cap = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const res = await db
    .prepare(
      "SELECT id, kind, email, payload, send_after, attempts FROM email_queue WHERE status = " +
        "'pending' AND send_after <= ? ORDER BY send_after ASC LIMIT ?"
    )
    .bind(Math.round(now), cap)
    .all();
  return (res && res.results) || [];
}

/** Marks a row delivered. */
export async function markEmailSent(db, id, now = Date.now()) {
  await db
    .prepare(
      "UPDATE email_queue SET status = 'sent', sent_at = ?, attempts = attempts + 1 WHERE id = ?"
    )
    .bind(now, String(id))
    .run();
}

/**
 * Marks a row skipped -- the recipient is suppressed, or the payload no longer
 * makes sense. A skip is terminal and is NOT a failure: retrying it would send
 * mail to someone who asked not to receive any.
 */
export async function markEmailSkipped(db, id, now = Date.now()) {
  await db
    .prepare("UPDATE email_queue SET status = 'skipped', sent_at = ? WHERE id = ?")
    .bind(now, String(id))
    .run();
}

/**
 * Records a failed attempt. The row stays `pending` (so the next cron tick
 * retries it) until MAX_SEND_ATTEMPTS, then becomes `failed` and stops -- a
 * send that has been refused five times is a configuration problem, and
 * hammering Resend forever hides it.
 *
 * @returns {Promise<{attempts: number, exhausted: boolean}>}
 */
export async function markEmailFailed(db, id, now = Date.now()) {
  await db
    .prepare(
      "UPDATE email_queue SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= ? THEN " +
        "'failed' ELSE 'pending' END, sent_at = ? WHERE id = ?"
    )
    .bind(MAX_SEND_ATTEMPTS, now, String(id))
    .run();
  const row = await db
    .prepare("SELECT attempts, status FROM email_queue WHERE id = ?")
    .bind(String(id))
    .first();
  const attempts = (row && Number(row.attempts)) || 0;
  return { attempts, exhausted: Boolean(row && row.status === "failed") };
}

/** Settled winback rows stay 180 days so the per-buyer cooldown holds without a new table. */
export const WINBACK_QUEUE_RETENTION_DAYS = 180;

/**
 * Cron housekeeping: settled rows older than `days` are dropped (180 days for
 * `winback` rows so the 180-day cooldown holds). Pending and failed rows are
 * never swept -- a pending row is work still owed, and a failed one is evidence.
 *
 * @returns {Promise<number>} rows deleted
 */
export async function sweepEmailQueue(db, days = 90, now = Date.now()) {
  const regularDays = Math.max(1, Number(days) || 90);
  const winbackDays = Math.max(regularDays, WINBACK_QUEUE_RETENTION_DAYS);
  const cutoff = now - regularDays * 86400000;
  const winbackCutoff = now - winbackDays * 86400000;
  const res = await db
    .prepare(
      "DELETE FROM email_queue WHERE status IN ('sent', 'skipped') AND " +
        "((kind != 'winback' AND send_after < ?) OR (kind = 'winback' AND send_after < ?))"
    )
    .bind(cutoff, winbackCutoff)
    .run();
  return (res && res.meta && res.meta.changes) || 0;
}

/* --------------------------------------------------------------- suppression */

/**
 * Opts an address out of every marketing send (all four topics). Idempotent.
 *
 * Also clears any per-topic re-opt-in rows in `email_topic_preferences` so a
 * global opt-out or hard bounce immediately blocks every topic.
 *
 * @returns {Promise<{suppressed: boolean, alreadySuppressed: boolean}>}
 */
const NON_OVERRIDABLE_REASONS = new Set(["bounce", "manual"]);

function emailLookupKeys(norm) {
  const canon = canonicalEmailForDedupe(norm);
  return canon && canon !== norm ? [norm, canon] : [norm];
}

export async function suppressEmail(db, email, reason = "unsubscribe", now = Date.now()) {
  const key = normalizeEmail(email);
  const keys = emailLookupKeys(key);
  const why = String(reason || "unsubscribe").slice(0, 64);
  // A bounce outranks an unsubscribe: the first says nobody is there, which
  // also stops the transactional sends an unsubscribe leaves alone
  // (routes/orders.js), so a later bounce upgrades the row in place.
  // Write both normalized and canonical Gmail/+tag forms so Birthday Club
  // dedupe keys can never bypass a global opt-out.
  let changed = false;
  for (const k of keys) {
    const res = await db
      .prepare(
        "INSERT INTO email_suppression (email, reason, created_at) VALUES (?, ?, ?) ON " +
          "CONFLICT(email) DO UPDATE SET reason = 'bounce' WHERE excluded.reason = 'bounce' AND " +
          "email_suppression.reason IS NOT 'bounce'"
      )
      .bind(k, why, now)
      .run();
    const cleared = await db
      .prepare("DELETE FROM email_topic_preferences WHERE email = ?")
      .bind(k)
      .run();
    if (
      (res && res.meta && res.meta.changes) === 1 ||
      (cleared && cleared.meta && cleared.meta.changes) > 0
    ) {
      changed = true;
    }
  }
  return { suppressed: true, alreadySuppressed: !changed };
}

/**
 * Why an address is on the suppression list, or null when it is not. A
 * transactional message the person just asked for (the order-history link)
 * still goes to someone who unsubscribed from marketing, but never to an
 * address that bounced -- there is nobody there to read it.
 *
 * @returns {Promise<string|null>} 'unsubscribe' | 'bounce' | 'manual' | null
 */
export async function suppressionReason(db, email) {
  let key;
  try {
    key = normalizeEmail(email);
  } catch {
    return "invalid";
  }
  const keys = emailLookupKeys(key);
  const res =
    keys.length === 2
      ? await db
          .prepare("SELECT reason FROM email_suppression WHERE email IN (?, ?)")
          .bind(keys[0], keys[1])
          .all()
      : await db
          .prepare("SELECT reason FROM email_suppression WHERE email = ?")
          .bind(keys[0])
          .all();
  const rows = (res && res.results) || [];
  if (!rows.length) return null;
  const reasons = rows.map((row) =>
    typeof row.reason === "string" && row.reason ? row.reason : "manual"
  );
  if (reasons.includes("bounce")) return "bounce";
  if (reasons.includes("manual")) return "manual";
  return reasons[0];
}

function allTopicsMap(value) {
  const out = {};
  for (const topic of EMAIL_TOPICS) out[topic] = Boolean(value);
  return out;
}

/**
 * Effective subscription state for all four topics.
 *
 * Resolution order:
 *   1. Hard bounce (`email_suppression.reason = 'bounce'`) -> all false, `bounced: true`.
 *   2. Explicit row in `email_topic_preferences` -> `subscribed === 1`.
 *   3. Fallback -> `false` if present in `email_suppression`, else `true`.
 *
 * @returns {Promise<{bounced: boolean, manualSuppressed: boolean, topics: Record<string, boolean>}>}
 */
export async function getEmailPreferences(db, email) {
  let key;
  try {
    key = normalizeEmail(email);
  } catch {
    return { bounced: false, manualSuppressed: false, topics: allTopicsMap(false) };
  }
  const reason = await suppressionReason(db, key);
  if (reason === "bounce") {
    return { bounced: true, manualSuppressed: false, topics: allTopicsMap(false) };
  }
  if (reason === "manual") {
    return { bounced: false, manualSuppressed: true, topics: allTopicsMap(false) };
  }
  const keys = emailLookupKeys(key);
  const topics = allTopicsMap(!reason);
  const res =
    keys.length === 2
      ? await db
          .prepare(
            "SELECT email, topic, subscribed FROM email_topic_preferences WHERE email IN (?, ?)"
          )
          .bind(keys[0], keys[1])
          .all()
      : await db
          .prepare("SELECT email, topic, subscribed FROM email_topic_preferences WHERE email = ?")
          .bind(keys[0])
          .all();
  const seen = new Set();
  for (const row of (res && res.results) || []) {
    if (row && isValidEmailTopic(row.topic)) {
      const sub = Number(row.subscribed) === 1;
      // If either the dotted/tagged or canonical row opted out, treat topic as opted out.
      if (!seen.has(row.topic)) {
        topics[row.topic] = sub;
        seen.add(row.topic);
      } else {
        topics[row.topic] = topics[row.topic] && sub;
      }
    }
  }
  return { bounced: false, manualSuppressed: false, topics };
}

/**
 * Persists all four topic preferences for a non-bounced address.
 *
 * Hard-bounced rows are never modified or downgraded. When all four topics are
 * turned off, delegates to `suppressEmail(db, email, "unsubscribe", now)`.
 *
 * @param {object} db D1 binding
 * @param {string} email
 * @param {Record<string, boolean>} preferences
 * @returns {Promise<{updated: boolean, bounced: boolean, manualSuppressed: boolean, topics: Record<string, boolean>}>}
 */
export async function setEmailPreferences(db, email, preferences, now = Date.now()) {
  const key = normalizeEmail(email);
  const keys = emailLookupKeys(key);
  const reason = await suppressionReason(db, key);
  if (reason !== null && reason !== "unsubscribe") {
    return {
      updated: false,
      bounced: reason === "bounce",
      manualSuppressed: reason !== "bounce",
      topics: allTopicsMap(false)
    };
  }
  const input = preferences && typeof preferences === "object" ? preferences : {};
  const topics = {};
  let anyEnabled = false;
  for (const topic of EMAIL_TOPICS) {
    const enabled = Boolean(input[topic]);
    topics[topic] = enabled;
    if (enabled) anyEnabled = true;
  }
  if (!anyEnabled) {
    await suppressEmail(db, key, "unsubscribe", now);
    return { updated: true, bounced: false, manualSuppressed: false, topics };
  }
  // At least one topic is enabled: remove only self-service 'unsubscribe'
  // suppression rows and persist explicit per-topic rows for all four topics.
  for (const k of keys) {
    await db
      .prepare("DELETE FROM email_suppression WHERE email = ? AND reason = 'unsubscribe'")
      .bind(k)
      .run();
    for (const topic of EMAIL_TOPICS) {
      await db
        .prepare(
          "INSERT INTO email_topic_preferences (email, topic, subscribed, updated_at) VALUES (?, ?, " +
            "?, ?) ON CONFLICT(email, topic) DO UPDATE SET subscribed = excluded.subscribed, updated_at " +
            "= excluded.updated_at"
        )
        .bind(k, topic, topics[topic] ? 1 : 0, Math.round(now))
        .run();
    }
  }
  return { updated: true, bounced: false, manualSuppressed: false, topics };
}

/**
 * Enables a single topic without affecting any other topic's opt-out state.
 *
 * Refuses hard-bounced, manually suppressed, and already-suppressed addresses
 * (global unsubscribe or per-topic opt-out) by default so public unauthenticated
 * signup forms cannot silently override a user's unsubscribe. Authenticated
 * flows with verified ownership may pass `{ allowSuppressedOverride: true }`
 * to re-enable a non-bounced, non-manually-suppressed address.
 *
 * @param {object} db D1 binding
 * @param {string} email
 * @param {string} topic
 * @param {number} [now=Date.now()]
 * @param {{ allowSuppressedOverride?: boolean }} [options]
 * @returns {Promise<{enabled: boolean, bounced: boolean}>}
 */
export async function enableEmailTopic(db, email, topic, now = Date.now(), options = {}) {
  if (!isValidEmailTopic(topic)) {
    throw new TypeError(`retention: unknown email topic "${topic}".`);
  }
  const key = normalizeEmail(email);
  const reason = await suppressionReason(db, key);
  if (NON_OVERRIDABLE_REASONS.has(reason)) {
    return { enabled: false, bounced: reason === "bounce" };
  }
  const allowOverride = Boolean(options && options.allowSuppressedOverride);
  if (!allowOverride && (await isSuppressed(db, key, topic))) {
    return { enabled: false, bounced: reason === "bounce" };
  }
  for (const k of emailLookupKeys(key)) {
    await db
      .prepare(
        "INSERT INTO email_topic_preferences (email, topic, subscribed, updated_at) VALUES (?, ?, " +
          "1, ?) ON CONFLICT(email, topic) DO UPDATE SET subscribed = 1, updated_at = " +
          "excluded.updated_at"
      )
      .bind(k, topic, Math.round(now))
      .run();
  }
  return { enabled: true, bounced: false };
}

/**
 * The check every marketing send makes, immediately before the Resend call --
 * never at enqueue time, because someone who unsubscribes on day 3 must not get
 * the review request that was queued on day 0.
 *
 * When `topic` is given, checks hard-bounce status AND that specific topic.
 * When `topic` is omitted, returns true when the address is hard-bounced or
 * opted out of all four topics.
 */
export async function isSuppressed(db, email, topic) {
  if (topic !== undefined && !isValidEmailTopic(topic)) {
    throw new TypeError(`retention: unknown email topic "${topic}".`);
  }
  let key;
  try {
    key = normalizeEmail(email);
  } catch {
    return true; // an address this module will not normalise is never mailed
  }
  const prefs = await getEmailPreferences(db, key);
  if (prefs.bounced) return true;
  if (topic !== undefined) return !prefs.topics[topic];
  return EMAIL_TOPICS.every((t) => !prefs.topics[t]);
}

const BATCH_LOOKUP_CHUNK = 80;

/**
 * Batched lookup of existing `email_queue.id` rows matching `ids`, chunked at
 * 80 parameters to stay well under SQLite's bind-parameter limit.
 *
 * @returns {Promise<Set<string>>}
 */
export async function existingQueuedEmailIds(db, ids) {
  const unique = Array.from(
    new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || "")).filter(Boolean))
  );
  const found = new Set();
  for (let i = 0; i < unique.length; i += BATCH_LOOKUP_CHUNK) {
    const chunk = unique.slice(i, i + BATCH_LOOKUP_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const res = await db
      .prepare(`SELECT id FROM email_queue WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all();
    for (const row of (res && res.results) || []) {
      if (row && typeof row.id === "string") found.add(row.id);
    }
  }
  return found;
}

/**
 * Batched equivalent of `isSuppressed(db, email, topic)` for cron loops.
 * Preserves exact `getEmailPreferences` + `isSuppressed` semantics (canonical
 * Gmail dot/tag lookup keys, `bounce` / `manual` / `unsubscribe` precedence,
 * AND-ing per-topic preference rows across lookup keys, and treating
 * unnormalizable emails as suppressed).
 *
 * @returns {Promise<Set<string>>} suppressed normalized emails (plus raw invalid strings)
 */
export async function suppressedEmails(db, emails, topic) {
  if (topic !== undefined && !isValidEmailTopic(topic)) {
    throw new TypeError(`retention: unknown email topic "${topic}".`);
  }
  const suppressed = new Set();
  const normalizedKeys = new Set();
  const lookupKeysByEmail = new Map();
  const allLookupKeys = new Set();

  for (const raw of Array.isArray(emails) ? emails : []) {
    let key;
    try {
      key = normalizeEmail(raw);
    } catch {
      suppressed.add(String(raw ?? ""));
      continue;
    }
    if (normalizedKeys.has(key)) continue;
    normalizedKeys.add(key);
    const keys = emailLookupKeys(key);
    lookupKeysByEmail.set(key, keys);
    for (const k of keys) allLookupKeys.add(k);
  }

  if (!normalizedKeys.size) return suppressed;

  const lookupList = Array.from(allLookupKeys);
  const reasonsByKey = new Map();
  const prefsByKey = new Map();

  for (let i = 0; i < lookupList.length; i += BATCH_LOOKUP_CHUNK) {
    const chunk = lookupList.slice(i, i + BATCH_LOOKUP_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const [suppRes, prefRes] = await Promise.all([
      db
        .prepare(`SELECT email, reason FROM email_suppression WHERE email IN (${placeholders})`)
        .bind(...chunk)
        .all(),
      db
        .prepare(
          `SELECT email, topic, subscribed FROM email_topic_preferences WHERE email IN (${placeholders})`
        )
        .bind(...chunk)
        .all()
    ]);
    for (const row of (suppRes && suppRes.results) || []) {
      if (row && typeof row.email === "string") {
        reasonsByKey.set(row.email, row.reason || "unsubscribe");
      }
    }
    for (const row of (prefRes && prefRes.results) || []) {
      if (row && typeof row.email === "string" && isValidEmailTopic(row.topic)) {
        let arr = prefsByKey.get(row.email);
        if (!arr) {
          arr = [];
          prefsByKey.set(row.email, arr);
        }
        arr.push({ topic: row.topic, subscribed: Number(row.subscribed) === 1 });
      }
    }
  }

  for (const [key, keys] of lookupKeysByEmail.entries()) {
    let reason = null;
    const reasons = keys.map((k) => reasonsByKey.get(k) || null).filter(Boolean);
    if (reasons.includes("bounce")) reason = "bounce";
    else if (reasons.includes("manual")) reason = "manual";
    else if (reasons.length) reason = reasons[0];

    if (reason === "bounce" || reason === "manual") {
      suppressed.add(key);
      continue;
    }

    const topics = allTopicsMap(!reason);
    const seen = new Set();
    for (const k of keys) {
      for (const row of prefsByKey.get(k) || []) {
        if (!seen.has(row.topic)) {
          topics[row.topic] = row.subscribed;
          seen.add(row.topic);
        } else {
          topics[row.topic] = topics[row.topic] && row.subscribed;
        }
      }
    }

    const blocked = topic !== undefined ? !topics[topic] : EMAIL_TOPICS.every((t) => !topics[t]);
    if (blocked) suppressed.add(key);
  }

  return suppressed;
}

/* ------------------------------------------------------------- unsub contacts */

/** Remembers the address behind an unsubscribe id. Idempotent. */
export async function rememberContact(db, unsubId, email, now = Date.now()) {
  await db
    .prepare("INSERT OR IGNORE INTO email_contacts (unsub_id, email, created_at) VALUES (?, ?, ?)")
    .bind(String(unsubId), normalizeEmail(email), now)
    .run();
}

/** @returns {Promise<string|null>} the address, or null for an unknown id. */
export async function contactForUnsubId(db, unsubId) {
  if (typeof unsubId !== "string" || !/^[a-f0-9]{32}$/.test(unsubId)) return null;
  const row = await db
    .prepare("SELECT email FROM email_contacts WHERE unsub_id = ?")
    .bind(unsubId)
    .first();
  return (row && row.email) || null;
}

/* ----------------------------------------------------------- birthday club */

/** MM/DD or MM-DD in, `MM-DD` out. Rejects a year, and rejects 02/30. */
export function normalizeMonthDay(value) {
  const match = /^(\d{2})[/-](\d{2})$/.exec(String(value === undefined ? "" : value).trim());
  if (!match) throw new TypeError("retention: birthday must be MM/DD.");
  const month = Number(match[1]);
  const day = Number(match[2]);
  const lengths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > lengths[month - 1]) {
    throw new TypeError("retention: birthday must be a real month and day.");
  }
  return `${match[1]}-${match[2]}`;
}

/**
 * Canonical address key for anti-farming deduplication: strips `+tag`
 * subaddresses and Gmail/Googlemail local-part dots while keeping valid
 * addresses distinct across domains.
 */
export function canonicalEmailForDedupe(raw) {
  const clean = normalizeEmail(raw);
  const at = clean.indexOf("@");
  if (at <= 0) return clean;
  let local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
    return `${local}@gmail.com`;
  }
  return `${local}@${domain}`;
}

/**
 * Stores a birthday-club membership. MM-DD only -- there is no column for a
 * year and nothing here accepts one.
 *
 * Idempotent per email: a second submission for the same address does NOT
 * overwrite the stored date; it returns
 * `{ saved: true, updated: false, alreadyRegistered: true, monthDay, requestedMonthDay }`.
 *
 * @returns {Promise<{saved: boolean, updated: boolean, monthDay: string, alreadyRegistered?: boolean, requestedMonthDay?: string}>}
 */
export async function saveBirthday(db, args, now = Date.now()) {
  const params = args || {};
  const email = canonicalEmailForDedupe(params.email);
  const monthDay = normalizeMonthDay(params.monthDay);
  const existing = await db
    .prepare("SELECT month_day FROM birthday_club WHERE email = ?")
    .bind(email)
    .first();
  if (existing) {
    // Do not let an unauthenticated caller overwrite another shopper's saved
    // birthday (e.g. changing it to 02-29 to block rewards). A different date
    // is reported back as `requestedMonthDay` so the route can email the
    // address a link that applies it (updateBirthday) -- the change happens,
    // but only for someone who can read that inbox.
    return {
      saved: true,
      updated: false,
      alreadyRegistered: true,
      monthDay: existing.month_day,
      requestedMonthDay: monthDay
    };
  }
  await db
    .prepare(
      `INSERT OR IGNORE INTO birthday_club (email, month_day, consent_at, source) VALUES (?, ?, ?, ?)`
    )
    .bind(email, monthDay, now, String(params.source || "thank-you").slice(0, 32))
    .run();
  return { saved: true, updated: false, monthDay };
}

/**
 * Applies a birthday change the member confirmed from their inbox (the
 * signed link POST /api/birthday-club emails when an address already in the
 * club sends a different date). Upserts, so a confirmation that arrives after
 * the row was removed by hand re-joins rather than failing.
 *
 * @returns {Promise<{saved: boolean, updated: boolean, monthDay: string}>}
 */
export async function updateBirthday(db, args, now = Date.now()) {
  const params = args || {};
  const email = canonicalEmailForDedupe(params.email);
  const monthDay = normalizeMonthDay(params.monthDay);
  await db
    .prepare(
      "INSERT INTO birthday_club (email, month_day, consent_at, source) VALUES (?, ?, ?, ?) ON " +
        "CONFLICT(email) DO UPDATE SET month_day = excluded.month_day, consent_at = " +
        "excluded.consent_at"
    )
    .bind(email, monthDay, now, String(params.source || "confirmed-change").slice(0, 32))
    .run();
  return { saved: true, updated: true, monthDay };
}

/** Members whose birthday is `MM-DD`. Served by `birthday_club_month_day`. */
export async function birthdaysOn(db, monthDay, limit = 500, now = Date.now()) {
  const key = normalizeMonthDay(monthDay);
  const cap = Math.min(Math.max(Number(limit) || 500, 1), 500);
  const res = await db
    .prepare(
      "SELECT b.email, b.month_day FROM birthday_club b WHERE b.month_day = ? AND NOT EXISTS ( " +
        "SELECT 1 FROM email_queue q WHERE q.kind = 'birthday' AND q.email = b.email AND " +
        "q.created_at >= ? ) LIMIT ?"
    )
    .bind(key, now - 300 * 86400 * 1000, cap)
    .all();
  return (res && res.results) || [];
}

/* ------------------------------------------------------------ welcome codes */

/**
 * Records the promotion code minted for a subscriber. INSERT OR IGNORE, so the
 * first code minted for an address is the only one that is ever kept: this row
 * is both the idempotency key and the per-address rate limit.
 *
 * @returns {Promise<{stored: boolean}>}
 */
export async function saveWelcomeCode(db, args, now = Date.now()) {
  const params = args || {};
  const email = normalizeEmail(params.email);
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO welcome_codes (email, code, promo_id, expires_at, created_at) VALUES " +
        "(?, ?, ?, ?, ?)"
    )
    .bind(
      email,
      String(params.code || "").slice(0, 64),
      params.promoId ? String(params.promoId).slice(0, 64) : null,
      Math.round(Number(params.expiresAt) || 0),
      now
    )
    .run();
  return { stored: (res && res.meta && res.meta.changes) === 1 };
}

/**
 * The code already minted for this address, if it has not expired.
 *
 * @returns {Promise<{code: string, expiresAt: number}|null>}
 */
export async function getWelcomeCode(db, email, now = Date.now()) {
  const row = await db
    .prepare("SELECT code, promo_id, expires_at FROM welcome_codes WHERE email = ?")
    .bind(normalizeEmail(email))
    .first();
  if (!row) return null;
  const expiresAt = Number(row.expires_at) || 0;
  if (expiresAt > 0 && expiresAt * 1000 <= now) return null;
  return {
    code: String(row.code),
    promoId: row.promo_id ? String(row.promo_id) : null,
    expiresAt
  };
}

/** One queued row by id. Used to decide whether a reward still needs minting. */
export async function getQueuedEmail(db, id) {
  return db
    .prepare("SELECT id, kind, status, attempts, payload FROM email_queue WHERE id = ?")
    .bind(String(id || ""))
    .first();
}

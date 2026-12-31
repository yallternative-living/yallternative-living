/**
 * @fileoverview Per-seat workshop attendee roster and allergy notes (`workshop_attendees`).
 *
 * Stored in D1 keyed by `(session_id, workshop_id, seat_index)` so multi-seat
 * workshop orders never overflow Stripe Checkout's 500-character metadata limit.
 *
 * Lifecycle:
 *   1. `savePendingAttendees` inserts `'pending'` rows when a Checkout Session is created.
 *   2. `commitAttendeesForSession` marks them `'confirmed'` on `checkout.session.completed`
 *      (and populates Seat 1's name from Stripe buyer details when `use_buyer = 1`).
 *   3. `releaseAttendeesForSession` deletes `'pending'` rows on session expiry / failure.
 *   4. `cancelAttendeesForSession` marks rows `'cancelled'` and scrubs PII on full refund.
 *   5. `sweepExpiredPendingAttendees` deletes stale `'pending'` rows on the hourly hold sweep.
 *   6. `purgePastWorkshopAttendeePii` deletes rows 30 days after `workshop_date` passes.
 */

import { ensureSchema } from "./migrations.js";

export const MAX_ATTENDEE_NAME_LEN = 160;
export const MAX_ATTENDEE_EMAIL_LEN = 160;
export const MAX_ATTENDEE_ALLERGY_LEN = 300;
export const MAX_WORKSHOP_SEATS_PER_ORDER = 20;
export const PENDING_ATTENDEE_TTL_MS = 35 * 60 * 1000;
export const ATTENDEE_PII_RETENTION_DAYS = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function stripControlChars(str, keepWhitespace = true) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 32 && c !== 127) out += str[i];
    else if (keepWhitespace && (c === 9 || c === 10 || c === 13)) out += " ";
  }
  return out;
}

function cleanText(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw, true).replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Validates and normalizes per-seat attendee inputs for a single workshop ticket line.
 *
 * @param {unknown} rawAttendees
 * @param {number} qty
 * @param {string} workshopId
 * @param {string} [workshopDate]
 * @returns {{ ok: true, attendees: Array<object> } | { ok: false, error: string, errorCode: string, seatIndex?: number }}
 */
export function validateWorkshopAttendees(rawAttendees, qty, workshopId, workshopDate = "") {
  const count = Math.max(0, Math.floor(Number(qty) || 0));
  const wid = String(workshopId || "").trim();
  const wDate = /^\d{4}-\d{2}-\d{2}$/.test(String(workshopDate || "").trim())
    ? String(workshopDate).trim()
    : "";

  if (!count || !wid) return { ok: true, attendees: [] };

  if (count > MAX_WORKSHOP_SEATS_PER_ORDER) {
    return {
      ok: false,
      error: `Workshop orders are limited to ${MAX_WORKSHOP_SEATS_PER_ORDER} seats per order.`,
      errorCode: "too_many_attendees"
    };
  }

  // Legacy/quick clients that omit `attendees` default Seat 1 to buyer details.
  if (rawAttendees === undefined || rawAttendees === null) {
    const fallback = [];
    for (let i = 0; i < count; i++) {
      fallback.push({
        workshopId: wid,
        seatIndex: i,
        useBuyer: i === 0,
        attendeeName: "",
        attendeeEmail: "",
        allergyNotes: "",
        workshopDate: wDate
      });
    }
    return { ok: true, attendees: fallback };
  }

  if (!Array.isArray(rawAttendees)) {
    return {
      ok: false,
      error: "Attendee roster must be a list of seats.",
      errorCode: "invalid_attendees"
    };
  }

  const out = [];
  for (let i = 0; i < count; i++) {
    const raw = rawAttendees[i];
    if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
      return {
        ok: false,
        error: `Seat ${i + 1} attendee details are invalid.`,
        errorCode: "invalid_attendees",
        seatIndex: i
      };
    }
    const entry = raw || {};
    const useBuyer = i === 0 && entry.useBuyer === true;

    const rawName = entry.name !== undefined ? entry.name : entry.attendeeName;
    const rawEmail = entry.email !== undefined ? entry.email : entry.attendeeEmail;
    const rawAllergies = entry.allergies !== undefined ? entry.allergies : entry.allergyNotes;

    if (
      (rawName !== undefined && rawName !== null && typeof rawName !== "string") ||
      (rawEmail !== undefined && rawEmail !== null && typeof rawEmail !== "string") ||
      (rawAllergies !== undefined && rawAllergies !== null && typeof rawAllergies !== "string")
    ) {
      return {
        ok: false,
        error: `Seat ${i + 1} attendee details are invalid.`,
        errorCode: "invalid_attendees",
        seatIndex: i
      };
    }

    const nameStr = stripControlChars(rawName || "", true)
      .replace(/\s+/g, " ")
      .trim();
    const emailStr = stripControlChars(rawEmail || "", false)
      .trim()
      .toLowerCase();
    const allergyStr = stripControlChars(rawAllergies || "", true)
      .replace(/\s+/g, " ")
      .trim();

    if (nameStr.length > MAX_ATTENDEE_NAME_LEN) {
      return {
        ok: false,
        error: `Seat ${i + 1} attendee name must be ${MAX_ATTENDEE_NAME_LEN} characters or fewer.`,
        errorCode: "attendee_name_too_long",
        seatIndex: i
      };
    }
    if (emailStr.length > MAX_ATTENDEE_EMAIL_LEN) {
      return {
        ok: false,
        error: `Seat ${i + 1} guest email must be ${MAX_ATTENDEE_EMAIL_LEN} characters or fewer.`,
        errorCode: "invalid_attendee_email",
        seatIndex: i
      };
    }
    if (allergyStr.length > MAX_ATTENDEE_ALLERGY_LEN) {
      return {
        ok: false,
        error: `Seat ${i + 1} allergy note must be ${MAX_ATTENDEE_ALLERGY_LEN} characters or fewer.`,
        errorCode: "attendee_allergies_too_long",
        seatIndex: i
      };
    }

    if (!useBuyer && !nameStr) {
      return {
        ok: false,
        error: `Please enter an attendee name for Seat ${i + 1}.`,
        errorCode: "missing_attendee_name",
        seatIndex: i
      };
    }

    if (emailStr && !EMAIL_RE.test(emailStr)) {
      return {
        ok: false,
        error: `Please enter a valid guest email for Seat ${i + 1}.`,
        errorCode: "invalid_attendee_email",
        seatIndex: i
      };
    }

    out.push({
      workshopId: wid,
      seatIndex: i,
      useBuyer,
      attendeeName: useBuyer ? "" : nameStr,
      attendeeEmail: useBuyer ? "" : emailStr,
      allergyNotes: allergyStr,
      workshopDate: wDate
    });
  }

  return { ok: true, attendees: out };
}

/**
 * Persists pending per-seat attendee rows for a newly created Checkout Session.
 */
export async function savePendingAttendees(db, sessionId, attendees, now = Date.now()) {
  if (!db || !sessionId || !Array.isArray(attendees) || !attendees.length) {
    return { saved: 0 };
  }
  await ensureSchema(db);
  const stmts = [];
  for (const row of attendees) {
    if (!row || !row.workshopId) continue;
    const seatIndex = Math.max(0, Math.floor(Number(row.seatIndex) || 0));
    const useBuyer = row.useBuyer ? 1 : 0;
    const attendeeName = cleanText(row.attendeeName, MAX_ATTENDEE_NAME_LEN);
    const attendeeEmail = cleanText(row.attendeeEmail, MAX_ATTENDEE_EMAIL_LEN).toLowerCase();
    const allergyNotes = cleanText(row.allergyNotes, MAX_ATTENDEE_ALLERGY_LEN);
    const workshopDate = /^\d{4}-\d{2}-\d{2}$/.test(String(row.workshopDate || "").trim())
      ? String(row.workshopDate).trim()
      : "";
    stmts.push(
      db
        .prepare(
          "INSERT OR REPLACE INTO workshop_attendees " +
            "(session_id, workshop_id, seat_index, use_buyer, attendee_name, attendee_email, " +
            "allergy_notes, workshop_date, status, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)"
        )
        .bind(
          String(sessionId),
          String(row.workshopId),
          seatIndex,
          useBuyer,
          attendeeName,
          attendeeEmail,
          allergyNotes,
          workshopDate,
          now,
          now
        )
    );
  }
  if (!stmts.length) return { saved: 0 };
  await db.batch(stmts);
  return { saved: stmts.length };
}

/**
 * Commits pending attendee rows when payment completes. Backfills buyer name
 * on `use_buyer = 1` seats when empty so rosters always carry a check-in name.
 */
export async function commitAttendeesForSession(db, sessionId, buyer = {}, now = Date.now()) {
  if (!db || !sessionId) return { committed: 0 };
  await ensureSchema(db);
  const buyerName = cleanText(buyer && buyer.name, MAX_ATTENDEE_NAME_LEN);
  const buyerEmail = cleanText(buyer && buyer.email, MAX_ATTENDEE_EMAIL_LEN).toLowerCase();

  const res = await db
    .prepare(
      "UPDATE workshop_attendees SET status = 'confirmed', " +
        "attendee_name = CASE WHEN use_buyer = 1 AND attendee_name = '' THEN ? ELSE attendee_name END, " +
        "attendee_email = CASE WHEN use_buyer = 1 AND attendee_email = '' THEN ? ELSE attendee_email END, " +
        "updated_at = ? " +
        "WHERE session_id = ? AND status = 'pending'"
    )
    .bind(buyerName, buyerEmail, now, String(sessionId))
    .run();
  return { committed: (res && res.meta && res.meta.changes) || 0 };
}

/**
 * Extends pending attendee TTL for delayed/async payment sessions (e.g. ACH).
 */
export async function extendPendingAttendees(
  db,
  sessionId,
  ttlMs = PENDING_ATTENDEE_TTL_MS,
  now = Date.now()
) {
  if (!db || !sessionId) return { extended: 0 };
  await ensureSchema(db);
  const futureUpdatedAt = now + Math.max(0, (Number(ttlMs) || 0) - PENDING_ATTENDEE_TTL_MS);
  const res = await db
    .prepare(
      "UPDATE workshop_attendees SET updated_at = ? " +
        "WHERE session_id = ? AND status = 'pending' AND updated_at <= ?"
    )
    .bind(futureUpdatedAt, String(sessionId), now)
    .run();
  return { extended: (res && res.meta && res.meta.changes) || 0 };
}

/**
 * Deletes unpaid pending attendee rows when a Checkout Session expires or fails.
 */
export async function releaseAttendeesForSession(db, sessionId) {
  if (!db || !sessionId) return { released: 0 };
  await ensureSchema(db);
  const res = await db
    .prepare("DELETE FROM workshop_attendees WHERE session_id = ? AND status = 'pending'")
    .bind(String(sessionId))
    .run();
  return { released: (res && res.meta && res.meta.changes) || 0 };
}

/**
 * Cancels attendee rows and scrubs PII when a workshop order is fully refunded.
 */
export async function cancelAttendeesForSession(db, sessionId, now = Date.now()) {
  if (!db || !sessionId) return { cancelled: 0 };
  await ensureSchema(db);
  const res = await db
    .prepare(
      "UPDATE workshop_attendees SET status = 'cancelled', " +
        "attendee_name = '', attendee_email = '', allergy_notes = '', updated_at = ? " +
        "WHERE session_id = ? AND status IN ('pending', 'confirmed')"
    )
    .bind(now, String(sessionId))
    .run();
  return { cancelled: (res && res.meta && res.meta.changes) || 0 };
}

/**
 * Returns attendee rows for a session (confirmed by default), ordered by
 * workshop_id and seat_index.
 */
export async function getAttendeesForSession(db, sessionId, opts = {}) {
  if (!db || !sessionId) return [];
  await ensureSchema(db);
  const includePending = opts && opts.includePending === true;
  const sql = includePending
    ? "SELECT session_id, workshop_id, seat_index, use_buyer, attendee_name, attendee_email, " +
      "allergy_notes, workshop_date, status FROM workshop_attendees " +
      "WHERE session_id = ? AND status IN ('pending', 'confirmed') " +
      "ORDER BY workshop_id ASC, seat_index ASC"
    : "SELECT session_id, workshop_id, seat_index, use_buyer, attendee_name, attendee_email, " +
      "allergy_notes, workshop_date, status FROM workshop_attendees " +
      "WHERE session_id = ? AND status = 'confirmed' " +
      "ORDER BY workshop_id ASC, seat_index ASC";
  const res = await db.prepare(sql).bind(String(sessionId)).all();
  return (res && res.results) || [];
}

/**
 * Returns confirmed attendee rows for a specific `(session_id, workshop_id)` pair.
 */
export async function getConfirmedAttendeesForWorkshop(db, sessionId, workshopId) {
  if (!db || !sessionId || !workshopId) return [];
  await ensureSchema(db);
  const res = await db
    .prepare(
      "SELECT session_id, workshop_id, seat_index, use_buyer, attendee_name, attendee_email, " +
        "allergy_notes, workshop_date, status FROM workshop_attendees " +
        "WHERE session_id = ? AND workshop_id = ? AND status = 'confirmed' " +
        "ORDER BY seat_index ASC"
    )
    .bind(String(sessionId), String(workshopId))
    .all();
  return (res && res.results) || [];
}

/**
 * Hourly cron sweep: deletes unpaid pending attendee rows older than `ttlMs`.
 */
export async function sweepExpiredPendingAttendees(
  db,
  ttlMs = PENDING_ATTENDEE_TTL_MS,
  now = Date.now()
) {
  if (!db) return { swept: 0 };
  await ensureSchema(db);
  const cutoff = now - Math.max(60 * 1000, Number(ttlMs) || PENDING_ATTENDEE_TTL_MS);
  const res = await db
    .prepare("DELETE FROM workshop_attendees WHERE status = 'pending' AND updated_at < ?")
    .bind(cutoff)
    .run();
  return { swept: (res && res.meta && res.meta.changes) || 0 };
}

function subtractDaysYmd(ymd, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - days));
  return d.toISOString().slice(0, 10);
}

/**
 * Daily retention sweep: deletes attendee rows whose `workshop_date` is more
 * than `retentionDays` (default 30) in the past, plus cancelled/released rows
 * older than `retentionDays`, so D1 retains no stale guest PII or allergy notes.
 */
export async function purgePastWorkshopAttendeePii(
  db,
  todayNy,
  retentionDays = ATTENDEE_PII_RETENTION_DAYS,
  now = Date.now()
) {
  if (!db) return { purged: 0 };
  await ensureSchema(db);
  const days = Math.max(1, Math.floor(Number(retentionDays) || ATTENDEE_PII_RETENTION_DAYS));
  const cutoffDate = subtractDaysYmd(todayNy, days);
  const cutoffMs = now - days * 24 * 60 * 60 * 1000;
  let purged = 0;

  if (cutoffDate) {
    const pastRes = await db
      .prepare("DELETE FROM workshop_attendees WHERE workshop_date != '' AND workshop_date < ?")
      .bind(cutoffDate)
      .run();
    purged += (pastRes && pastRes.meta && pastRes.meta.changes) || 0;
  }

  const undatedRes = await db
    .prepare("DELETE FROM workshop_attendees WHERE workshop_date = '' AND updated_at < ?")
    .bind(cutoffMs)
    .run();
  purged += (undatedRes && undatedRes.meta && undatedRes.meta.changes) || 0;

  const inactiveRes = await db
    .prepare(
      "DELETE FROM workshop_attendees WHERE status IN ('released', 'cancelled') AND updated_at < ?"
    )
    .bind(cutoffMs)
    .run();
  purged += (inactiveRes && inactiveRes.meta && inactiveRes.meta.changes) || 0;

  return { purged };
}

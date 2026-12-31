/**
 * @fileoverview GiftCardLedger -- the authoritative, server-side balance ledger
 * for one gift-card code, stored in a SQLite-backed Durable Object.
 *
 * WHY THIS EXISTS
 * Audit finding C-2: the cart-drawer gift-card path mints an ephemeral Stripe
 * coupon for min(total, balance) and never debits the source promotion code, so
 * two tabs (or two orders) spend the same card twice and the balance checker
 * keeps reporting the full amount. Stripe has no "reserve then settle" primitive
 * for stored-value promotion codes, so the reservation has to live somewhere we
 * control. A Durable Object gives us the one thing KV cannot: strong consistency
 * and single-threaded serialisation of every mutation for a given code.
 *
 * ONE OBJECT PER CODE
 * Callers address the object with `idFromName(normalizeCode(code))`. All
 * requests for a code therefore land on the same object, in one location, and
 * run one at a time. That -- not the SQL -- is what makes double-spend
 * impossible; the SQL below is the durable record of it.
 *
 * TRANSACTIONS: which primitive and why
 * Every mutation runs its SQL inside `ctx.storage.transactionSync(fn)`.
 * Two separate properties are at play and it is worth being precise:
 *   - ISOLATION is free. A Durable Object processes one event-loop turn at a
 *     time and none of the private `#...Sync` helpers below contain an `await`,
 *     so no other request can interleave between a read and its write. A plain
 *     read-check-then-write is already atomic here.
 *   - ATOMICITY is not free. A mutation touches two or three tables (`card`,
 *     `reservations`, `ledger`). Without an explicit transaction, a throw
 *     halfway through would leave the balance updated but the ledger row
 *     missing. `transactionSync` rolls the whole group back on throw, which is
 *     also how the guards below reject a bad mutation: they throw, and the
 *     partial writes vanish.
 * Belt and braces on top of that: `card.balance_cents` carries a
 * `CHECK (balance_cents >= 0)` constraint, so even a logic bug cannot persist a
 * negative balance -- SQLite refuses the write and the transaction unwinds.
 *
 * STORED BALANCE, NOT DERIVED
 * `card.balance_cents` is maintained in the same transaction that appends to the
 * append-only `ledger` table, rather than being recomputed as SUM(ledger.delta)
 * on every read. Durable Object SQLite bills by rows read, and a card used for
 * years would make every balance check cost more than the last. The ledger stays
 * the audit trail: `audit()` re-derives the balance from it and reports any
 * drift, and `history()` returns it verbatim.
 *
 * MONEY MODEL
 *   balance_cents  spendable right now
 *   pending        sum of active reservations (already deducted from balance)
 *   spent          sum of committed reservations
 *   invariant: initial + restored == balance + pending + spent
 *
 * Stripe remains the system of record for orders, sessions and the promotion
 * codes themselves. This object is the system of record for how much of a card
 * is left.
 */

import { cancelPaymentIntent } from "../routes/stripe.js";

/** Stripe Checkout Sessions live at most 24h; a reservation must not outlive one. */
export const RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;

export const GIFT_CARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS card (
     code             TEXT    PRIMARY KEY,
     initial_cents    INTEGER NOT NULL CHECK (initial_cents > 0),
     balance_cents    INTEGER NOT NULL CHECK (balance_cents >= 0),
     recipient_email  TEXT,
     source           TEXT,
     stripe_promo_id  TEXT,
     issued_at        INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS reservations (
     session_id     TEXT    PRIMARY KEY,
     reservation_id TEXT    NOT NULL UNIQUE,
     cents          INTEGER NOT NULL CHECK (cents > 0),
     state          TEXT    NOT NULL CHECK (state IN ('active','committed','released','expired')),
     created_at     INTEGER NOT NULL,
     expires_at     INTEGER NOT NULL,
     resolved_at    INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS reservations_active ON reservations (state, expires_at)`,
  `CREATE TABLE IF NOT EXISTS restores (
     charge_id  TEXT    PRIMARY KEY,
     cents      INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS ledger (
     id            INTEGER PRIMARY KEY AUTOINCREMENT,
     created_at    INTEGER NOT NULL,
     kind          TEXT    NOT NULL,
     delta_cents   INTEGER NOT NULL,
     balance_after INTEGER NOT NULL,
     reason        TEXT,
     external_id   TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS ledger_external ON ledger (external_id)`
];

/** Methods the fetch dispatcher will route to. Anything else 404s. */
const RPC_METHODS = new Set([
  "issue",
  "updateRecipientEmail",
  "getBalance",
  "reserve",
  "extend",
  "commit",
  "release",
  "restore",
  "void",
  "activeHolds",
  "history",
  "audit"
]);

const ERROR_STATUS = {
  invalid_code: 400,
  invalid_amount: 400,
  invalid_session: 400,
  invalid_charge: 400,
  invalid_recipient: 400,
  not_issued: 404,
  already_issued: 409,
  already_voided: 409,
  reservation_exists: 409,
  reservation_not_found: 404,
  reservation_not_active: 409,
  insufficient_balance: 409
};

/** A refusal the caller is expected to handle; never a bug, never a 500. */
export class LedgerError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "LedgerError";
    this.code = code;
    this.status = ERROR_STATUS[code] || 409;
  }
}

/**
 * Canonical form of a gift-card code. MUST be used before `idFromName` so that
 * "yall-gift50" and " YALL-GIFT50 " address the same object as "YALL-GIFT50".
 *
 * Issued codes are `YALL-XXXX-XXXX-XXXX` (12 symbols over Crockford base32 --
 * see workers/routes/gift-cards.js). Whitespace is removed rather than
 * collapsed, and the same twelve characters typed WITHOUT the inner dashes
 * canonicalise to the grouped form, so a shopper who retypes a code off a
 * printed email reaches the same Durable Object either way. Getting that wrong
 * is not a cosmetic bug: a second spelling of a code is a second, empty ledger.
 *
 * The older `YALL-[A-Z0-9]{6,16}` shape is still accepted. No code in it was
 * ever issued -- this ledger has never held a card, which is why there is no
 * migration anywhere in this change -- but the shape appears in fixtures and in
 * the `YALL-PTS-` reservation, and rejecting it here would only move the
 * failure somewhere less obvious.
 */
export function normalizeCode(code) {
  if (typeof code !== "string") throw new LedgerError("invalid_code", "Code must be a string.");
  const clean = code.trim().toUpperCase().replace(/\s+/g, "");
  if (/^YALL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(clean)) return clean;
  const flat = /^YALL-([0-9A-Z]{12})$/.exec(clean);
  if (flat) {
    const body = flat[1];
    return `YALL-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
  }
  if (/^YALL-(?:PTS-)?[A-Z0-9]{6,16}$/.test(clean)) return clean;
  throw new LedgerError("invalid_code", "Code is not a Y'allternative gift-card code.");
}

function assertCents(value, field) {
  if (!Number.isInteger(value) || value <= 0 || value > 100000000) {
    throw new LedgerError("invalid_amount", `${field} must be a positive integer of cents.`);
  }
  return value;
}

function assertId(value, code, field) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 255) {
    throw new LedgerError(code, `${field} must be a non-empty string.`);
  }
  return value.trim();
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

export class GiftCardLedger {
  /**
   * @param {object} ctx Durable Object state: `storage.sql`, `storage.setAlarm`
   * @param {object} env Worker bindings (unused today; kept for phase B)
   */
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    // Schema creation is synchronous on DO SQLite, so it can run in the
    // constructor -- no blockConcurrencyWhile needed and no per-request check.
    for (const statement of GIFT_CARD_SCHEMA) this.sql.exec(statement);
  }

  /* ---------------------------------------------------------------- reads */

  /** @returns {Promise<object>} spendable balance plus the pending/spent split. */
  async getBalance() {
    return this.#snapshot();
  }

  /**
   * The holds that are still open against this card: one per unpaid Checkout
   * Session, oldest first. Checkout reads this to find a hold left behind by
   * the same shopper's earlier, abandoned attempt (see reclaimUnpaidHolds in
   * checkout.js).
   *
   * @returns {Promise<Array<{sessionId: string, cents: number}>>}
   */
  async activeHolds() {
    return this.sql
      .exec(
        "SELECT session_id, cents FROM reservations WHERE state = 'active' ORDER BY created_at ASC"
      )
      .toArray()
      .map((row) => ({ sessionId: row.session_id, cents: row.cents }));
  }

  /** @returns {Promise<object>} the card row, its reservations and the full ledger. */
  async history() {
    return {
      card: this.#card(),
      reservations: this.sql.exec("SELECT * FROM reservations ORDER BY created_at ASC").toArray(),
      ledger: this.sql.exec("SELECT * FROM ledger ORDER BY id ASC").toArray()
    };
  }

  /**
   * Re-derives the balance from the append-only ledger and compares it with the
   * stored one. Used by the tests and available as an operational spot-check.
   */
  async audit() {
    const card = this.#card();
    const derived = this.sql
      .exec("SELECT COALESCE(SUM(delta_cents), 0) AS total FROM ledger")
      .toArray()[0].total;
    const stored = card ? card.balance_cents : 0;
    const snapshot = this.#snapshot();
    const conserved = card
      ? card.initial_cents + snapshot.restoredCents - snapshot.voidedCents ===
        snapshot.balanceCents + snapshot.pendingCents + snapshot.spentCents
      : true;
    return { ok: derived === stored && conserved, derivedCents: derived, storedCents: stored };
  }

  /* ------------------------------------------------------------- mutations */

  /**
   * Records a newly sold (or newly minted) card. A code may be issued once;
   * a byte-identical replay -- a retried Stripe webhook -- is a no-op rather
   * than an error, so callers do not have to distinguish the two.
   *
   * @param {{code: string, initialCents: number, recipientEmail?: string,
   *          source?: string, stripePromoId?: string}} args
   */
  async issue(args) {
    const params = args || {};
    const code = normalizeCode(params.code);
    const initialCents = assertCents(params.initialCents, "initialCents");
    const recipientEmail =
      typeof params.recipientEmail === "string" ? params.recipientEmail.trim().toLowerCase() : null;
    const source = typeof params.source === "string" ? params.source.slice(0, 64) : null;
    const promoId = typeof params.stripePromoId === "string" ? params.stripePromoId : null;

    const existing = this.#card();
    if (existing) {
      const identical =
        existing.code === code &&
        existing.initial_cents === initialCents &&
        (existing.stripe_promo_id || null) === promoId;
      if (identical) return { ...this.#snapshot(), alreadyIssued: true };
      throw new LedgerError("already_issued", "This gift-card code has already been issued.");
    }

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        `INSERT INTO card
           (code, initial_cents, balance_cents, recipient_email, source, stripe_promo_id, issued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        code,
        initialCents,
        initialCents,
        recipientEmail,
        source,
        promoId,
        now
      );
      this.#appendSync(now, "issue", initialCents, initialCents, source || "issued", promoId);
    });
    return { ...this.#snapshot(), alreadyIssued: false };
  }

  /**
   * Updates `card.recipient_email` when the buyer edits a scheduled or failed
   * gift card's recipient before delivery, so future balance-update and refund
   * emails NEVER leak the live bearer gift code to the old recipient address.
   *
   * @param {{recipientEmail: string}} args
   */
  async updateRecipientEmail(args) {
    const params = args || {};
    const raw =
      typeof params.recipientEmail === "string" ? params.recipientEmail.trim().toLowerCase() : "";
    if (!raw || raw.length > 254 || !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(raw)) {
      throw new LedgerError("invalid_recipient", "Valid recipientEmail is required.");
    }
    return this.ctx.storage.transactionSync(() => {
      const card = this.#card();
      if (!card) throw new LedgerError("not_issued", "Unknown gift-card code.");
      if (this.#isVoidedSync()) {
        throw new LedgerError("already_voided", "Cannot update recipient on a voided gift card.");
      }
      this.sql.exec("UPDATE card SET recipient_email = ? WHERE code = ?", raw, card.code);
      return this.#snapshot();
    });
  }

  /**
   * Holds `cents` against the card for one Checkout Session. Atomic: it either
   * takes the whole amount or refuses. Refuses when the card is unknown, when
   * the spendable balance is short, or when this session already holds a
   * reservation -- a second tab therefore cannot stack a second hold.
   *
   * @param {{sessionId: string, cents: number}} args
   * @returns {Promise<{reservationId: string, reservedCents: number, remainingCents: number, expiresAt: number}>}
   */
  async reserve(args) {
    const params = args || {};
    const sessionId = assertId(params.sessionId, "invalid_session", "sessionId");
    const cents = assertCents(params.cents, "cents");
    const now = Date.now();
    const expiresAt = now + RESERVATION_TTL_MS;
    const reservationId = `res_${now.toString(36)}_${sessionId.slice(-12)}`;

    await this.#cancelStalePaymentIntents(now);

    const result = this.ctx.storage.transactionSync(() => {
      const card = this.#card();
      if (!card) throw new LedgerError("not_issued", "Unknown gift-card code.");
      if (this.#isVoidedSync()) {
        throw new LedgerError("already_voided", "Cannot reserve balance on a voided gift card.");
      }

      // Sweep first: a hold from an abandoned session that is already past its
      // 24h life must not keep funds locked just because the alarm has not run.
      this.#expireStaleSync(now);

      const prior = this.sql
        .exec("SELECT state FROM reservations WHERE session_id = ?", sessionId)
        .toArray()[0];
      if (prior && prior.state === "active") {
        throw new LedgerError("reservation_exists", "This session already holds a reservation.");
      }
      if (prior && prior.state === "committed") {
        throw new LedgerError("reservation_exists", "This session has already been charged.");
      }

      // Conditional debit: the WHERE clause is the real guard. Combined with the
      // CHECK constraint on balance_cents there is no path to a negative balance.
      const write = this.sql.exec(
        `UPDATE card SET balance_cents = balance_cents - ?
          WHERE code = ? AND balance_cents >= ?`,
        cents,
        card.code,
        cents
      );
      if (!write.rowsWritten) {
        throw new LedgerError("insufficient_balance", "Gift card balance is too low.");
      }

      this.sql.exec(
        `INSERT INTO reservations
           (session_id, reservation_id, cents, state, created_at, expires_at)
         VALUES (?, ?, ?, 'active', ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           reservation_id = excluded.reservation_id,
           cents          = excluded.cents,
           state          = 'active',
           created_at     = excluded.created_at,
           expires_at     = excluded.expires_at,
           resolved_at    = NULL`,
        sessionId,
        reservationId,
        cents,
        now,
        expiresAt
      );

      const remaining = this.#card().balance_cents;
      this.#appendSync(now, "reserve", -cents, remaining, "checkout_session", sessionId);
      return { reservationId, reservedCents: cents, remainingCents: remaining, expiresAt };
    });

    await this.#rescheduleAlarm();
    return result;
  }

  /**
   * Turns an active hold into a permanent debit. Idempotent: a webhook redelivery
   * of `checkout.session.completed` returns the same answer without moving money.
   *
   * `cents`, when given, is what Stripe ACTUALLY discounted for this session
   * and may be less than the hold: the coupon discounts line items only, so a
   * hold sized against a cart Stripe then priced differently would otherwise
   * debit money the shopper never got credit for. The difference goes straight
   * back to the spendable balance in the same transaction. It can never settle
   * MORE than the hold -- the hold is the most the card agreed to pay.
   *
   * @param {{sessionId: string, cents?: number}} args
   * @returns {Promise<{committed: boolean, alreadyCommitted: boolean, cents: number, releasedCents: number}>}
   */
  async commit(args) {
    const params = args || {};
    const sessionId = assertId(params.sessionId, "invalid_session", "sessionId");
    // 0 is a legal settlement (Stripe applied none of the hold); assertCents
    // rejects it because nowhere else may move zero cents, so it is special-cased.
    const settleCents =
      params.cents === undefined || params.cents === null
        ? null
        : params.cents === 0
          ? 0
          : assertCents(params.cents, "cents");
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec("SELECT * FROM reservations WHERE session_id = ?", sessionId)
        .toArray()[0];
      if (!row) throw new LedgerError("reservation_not_found", "No reservation for that session.");
      if (row.state === "committed") {
        return { committed: true, alreadyCommitted: true, cents: row.cents, releasedCents: 0 };
      }
      if (row.state !== "active") {
        throw new LedgerError(
          "reservation_not_active",
          `Reservation is ${row.state}; it cannot be committed.`
        );
      }
      const spent = settleCents === null ? row.cents : Math.min(settleCents, row.cents);
      const unspent = row.cents - spent;
      if (spent === 0) {
        // Nothing was spent: this is a release, not a commit, and the row says so.
        const released = this.#releaseRowSync(row, now, "release", "settled_zero");
        return {
          committed: false,
          alreadyCommitted: false,
          cents: 0,
          releasedCents: released.cents
        };
      }
      if (unspent > 0) {
        // Shrink the hold to what was really spent and hand the rest back.
        // Recorded as a release so the ledger's history says where the money
        // went, and the invariant (initial + restored - voided == balance +
        // pending + spent) holds without a new row kind. On a voided card,
        // absorb the unspent cents as voided so spendable balance stays zero.
        this.sql.exec("UPDATE reservations SET cents = ? WHERE session_id = ?", spent, sessionId);
        if (this.#isVoidedSync()) {
          const balance = this.#card().balance_cents;
          this.#appendSync(
            now,
            "release",
            unspent,
            balance + unspent,
            "settled_below_hold",
            sessionId
          );
          this.#appendSync(now, "void", -unspent, balance, "voided_card_release", sessionId);
        } else {
          this.sql.exec(
            "UPDATE card SET balance_cents = balance_cents + ? WHERE code = (SELECT code FROM card)",
            unspent
          );
          this.#appendSync(
            now,
            "release",
            unspent,
            this.#card().balance_cents,
            "settled_below_hold",
            sessionId
          );
        }
      }
      this.sql.exec(
        "UPDATE reservations SET state = 'committed', resolved_at = ? WHERE session_id = ?",
        now,
        sessionId
      );
      // The funds left the spendable balance at reserve() time, so committing
      // moves no money -- delta 0. The row exists so the ledger tells the whole
      // story of the card without having to join the reservations table.
      const balance = this.#card().balance_cents;
      this.#appendSync(now, "commit", 0, balance, "order_paid", sessionId);
      return { committed: true, alreadyCommitted: false, cents: spent, releasedCents: unspent };
    });
    await this.#rescheduleAlarm();
    return result;
  }

  /**
   * Extends an active hold for delayed-notification payment methods (e.g., ACH)
   * so the 24h alarm does not credit the balance back while cash is clearing.
   * Idempotent and forgiving: returns `{extended:false}` if already committed
   * or absent.
   *
   * @param {{sessionId: string, ttlMs?: number}} args
   */
  async extend(args) {
    const params = args || {};
    const sessionId = assertId(params.sessionId, "invalid_session", "sessionId");
    const ttlMs =
      Number.isFinite(Number(params.ttlMs)) && Number(params.ttlMs) > 0
        ? Math.min(Math.round(Number(params.ttlMs)), 30 * 24 * 60 * 60 * 1000)
        : 14 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec("SELECT * FROM reservations WHERE session_id = ?", sessionId)
        .toArray()[0];
      if (!row) return { extended: false, reason: "not_found" };
      if (row.state !== "active") return { extended: false, reason: row.state };
      const nextExpiry = Math.max(Number(row.expires_at) || 0, now + ttlMs);
      this.sql.exec(
        "UPDATE reservations SET expires_at = ? WHERE session_id = ? AND state = 'active'",
        nextExpiry,
        sessionId
      );
      return { extended: true, expiresAt: nextExpiry, cents: row.cents };
    });
    await this.#rescheduleAlarm();
    return result;
  }

  /**
   * Returns an unspent hold to the card. Idempotent, and deliberately forgiving:
   * `checkout.session.expired` fires for sessions that never reserved anything,
   * and a committed reservation is never quietly un-charged.
   *
   * @param {{sessionId: string, reason?: string}} args
   */
  async release(args) {
    const params = args || {};
    const sessionId = assertId(params.sessionId, "invalid_session", "sessionId");
    const reason = typeof params.reason === "string" ? params.reason.slice(0, 64) : "released";
    const now = Date.now();
    const result = this.ctx.storage.transactionSync(() => {
      const row = this.sql
        .exec("SELECT * FROM reservations WHERE session_id = ?", sessionId)
        .toArray()[0];
      if (!row) return { released: false, reason: "not_found" };
      if (row.state === "committed") return { released: false, reason: "committed" };
      if (row.state !== "active") return { released: false, reason: "already_resolved" };
      return this.#releaseRowSync(row, now, "release", reason);
    });
    await this.#rescheduleAlarm();
    return result;
  }

  /**
   * Puts refunded money back on the card. Idempotent per `chargeId`: the first
   * write of the charge id wins and a redelivered refund event is a no-op.
   * When `sessionId` is supplied, verifies a `committed` reservation exists
   * for that session and caps the restore so a refunded recovered or expired
   * session can never mint free balance above what was actually spent.
   *
   * @param {{chargeId: string, cents: number, sessionId?: string}} args
   */
  async restore(args) {
    const params = args || {};
    const chargeId = assertId(params.chargeId, "invalid_charge", "chargeId");
    const requestedCents = assertCents(params.cents, "cents");
    const sessionId =
      typeof params.sessionId === "string" && params.sessionId.trim()
        ? assertId(params.sessionId, "invalid_session", "sessionId")
        : null;
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      const card = this.#card();
      if (!card) throw new LedgerError("not_issued", "Unknown gift-card code.");
      if (this.#isVoidedSync()) {
        return {
          ...this.#snapshot(),
          restored: false,
          alreadyRestored: false,
          reason: "already_voided"
        };
      }
      let cents = requestedCents;
      if (sessionId) {
        const resRow = this.sql
          .exec("SELECT cents, state FROM reservations WHERE session_id = ?", sessionId)
          .toArray()[0];
        if (!resRow || resRow.state !== "committed") {
          return {
            ...this.#snapshot(),
            restored: false,
            alreadyRestored: false,
            reason: "session_not_committed"
          };
        }
        const sums = this.sql
          .exec(
            "SELECT COALESCE(SUM(CASE WHEN state = 'committed' THEN cents END), 0) AS spent FROM reservations"
          )
          .toArray()[0];
        const restoredSoFar = this.sql
          .exec("SELECT COALESCE(SUM(cents), 0) AS total FROM restores")
          .toArray()[0].total;
        const maxAllowed = Math.min(
          Number(resRow.cents) || 0,
          Math.max(0, (Number(sums.spent) || 0) - (Number(restoredSoFar) || 0))
        );
        cents = Math.min(cents, maxAllowed);
        if (!(cents > 0)) {
          return {
            ...this.#snapshot(),
            restored: false,
            alreadyRestored: false,
            reason: "restore_cap_reached"
          };
        }
      }
      const claim = this.sql.exec(
        "INSERT OR IGNORE INTO restores (charge_id, cents, created_at) VALUES (?, ?, ?)",
        chargeId,
        cents,
        now
      );
      if (!claim.rowsWritten) {
        return { ...this.#snapshot(), restored: false, alreadyRestored: true };
      }
      this.sql.exec(
        "UPDATE card SET balance_cents = balance_cents + ? WHERE code = ?",
        cents,
        card.code
      );
      const balance = this.#card().balance_cents;
      this.#appendSync(now, "restore", cents, balance, "refund", chargeId);
      return { ...this.#snapshot(), restored: true, alreadyRestored: false, restoredCents: cents };
    });
  }

  /**
   * Voids any remaining unspent balance on a purchased gift card (e.g., when
   * the purchase order is fully refunded or disputed). Idempotent per
   * `externalId` when provided. Reports `spentOrPendingCents` so the caller
   * can alert the owner if part of the card was already used or held.
   *
   * @param {{reason?: string, externalId?: string}} [args]
   */
  async void(args) {
    const params = args || {};
    const reason = typeof params.reason === "string" ? params.reason.slice(0, 64) : "voided";
    const externalId =
      typeof params.externalId === "string" && params.externalId.trim()
        ? params.externalId.trim().slice(0, 255)
        : null;
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      const card = this.#card();
      if (!card) {
        return {
          issued: false,
          voided: false,
          alreadyVoided: false,
          voidedCents: 0,
          spentOrPendingCents: 0
        };
      }
      if (externalId) {
        const prior = this.sql
          .exec("SELECT 1 FROM ledger WHERE kind = 'void' AND external_id = ? LIMIT 1", externalId)
          .toArray()[0];
        if (prior) {
          const snap = this.#snapshot();
          return {
            ...snap,
            voided: false,
            alreadyVoided: true,
            voidedCents: 0,
            spentOrPendingCents: snap.pendingCents + snap.spentCents
          };
        }
      }
      const voidedCents = card.balance_cents;
      if (voidedCents > 0) {
        this.sql.exec("UPDATE card SET balance_cents = 0 WHERE code = ?", card.code);
      }
      this.#appendSync(now, "void", -voidedCents, 0, reason, externalId);
      const snap = this.#snapshot();
      return {
        ...snap,
        voided: voidedCents > 0,
        alreadyVoided: false,
        voidedCents,
        spentOrPendingCents: snap.pendingCents + snap.spentCents
      };
    });
  }

  /* ----------------------------------------------------------------- alarm */

  /**
   * Releases every hold whose 24h life has run out, then re-arms for the next.
   * For unexpiring Express PaymentIntents (`pi_*`), cancel the PaymentIntent
   * in Stripe before releasing the balance so an abandoned wallet checkout
   * cannot be paid after the hold returns to the card.
   */
  async alarm() {
    const now = Date.now();
    await this.#cancelStalePaymentIntents(now);
    const expired = this.ctx.storage.transactionSync(() => this.#expireStaleSync(now));
    await this.#rescheduleAlarm();
    return { expired };
  }

  /* ------------------------------------------------------------- transport */

  /**
   * HTTP transport, so the class works as a plain Durable Object without the
   * `cloudflare:workers` RPC base class (which cannot be imported by the Node
   * test harness). Phase B may instead `extends DurableObject` and call the
   * methods directly; the method signatures are identical either way.
   */
  async fetch(request) {
    const method = new URL(request.url).pathname.replace(/^\/+/, "");
    if (!RPC_METHODS.has(method)) {
      return jsonResponse({ ok: false, error: "unknown_method" }, 404);
    }
    let args = {};
    if (request.method === "POST") {
      args = await request.json().catch(() => ({}));
    }
    try {
      return jsonResponse({ ok: true, result: await this[method](args) }, 200);
    } catch (err) {
      if (err instanceof LedgerError) {
        return jsonResponse({ ok: false, error: err.code, message: err.message }, err.status);
      }
      throw err;
    }
  }

  /* --------------------------------------------------------------- private */

  #card() {
    return this.sql.exec("SELECT * FROM card LIMIT 1").toArray()[0] || null;
  }

  #isVoidedSync() {
    return Boolean(this.sql.exec("SELECT 1 FROM ledger WHERE kind = 'void' LIMIT 1").toArray()[0]);
  }

  async #cancelStalePaymentIntents(now) {
    if (!this.env || !this.env.STRIPE_SECRET_KEY) return;
    const stalePis = this.sql
      .exec(
        "SELECT session_id FROM reservations WHERE state = 'active' AND expires_at <= ? AND session_id LIKE 'pi_%'",
        now
      )
      .toArray();
    if (stalePis.length === 0) return;
    for (const row of stalePis) {
      const sid = row && row.session_id ? String(row.session_id) : "";
      if (!sid) continue;
      let canceled = false;
      try {
        canceled = await cancelPaymentIntent(this.env, sid);
      } catch (err) {
        console.warn(`gift-card-ledger: cancelPaymentIntent failed for ${sid}:`, err);
      }
      if (!canceled) {
        this.sql.exec(
          "UPDATE reservations SET expires_at = ? WHERE session_id = ? AND state = 'active'",
          now + 60 * 60 * 1000,
          sid
        );
      }
    }
  }

  #snapshot() {
    const card = this.#card();
    if (!card) return { issued: false, balanceCents: 0, pendingCents: 0, spentCents: 0 };
    const sums = this.sql
      .exec(
        `SELECT
           COALESCE(SUM(CASE WHEN state = 'active'    THEN cents END), 0) AS pending,
           COALESCE(SUM(CASE WHEN state = 'committed' THEN cents END), 0) AS spent
         FROM reservations`
      )
      .toArray()[0];
    const restored = this.sql
      .exec("SELECT COALESCE(SUM(cents), 0) AS total FROM restores")
      .toArray()[0].total;
    const voided = this.sql
      .exec("SELECT COALESCE(SUM(-delta_cents), 0) AS total FROM ledger WHERE kind = 'void'")
      .toArray()[0].total;
    return {
      issued: true,
      code: card.code,
      balanceCents: card.balance_cents,
      pendingCents: sums.pending,
      spentCents: sums.spent,
      restoredCents: restored,
      voidedCents: voided,
      initialCents: card.initial_cents,
      recipientEmail: card.recipient_email,
      stripePromoId: card.stripe_promo_id,
      issuedAt: card.issued_at
    };
  }

  #appendSync(now, kind, delta, balanceAfter, reason, externalId) {
    this.sql.exec(
      `INSERT INTO ledger (created_at, kind, delta_cents, balance_after, reason, external_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      now,
      kind,
      delta,
      balanceAfter,
      reason || null,
      externalId || null
    );
  }

  #releaseRowSync(row, now, kind, reason) {
    const isVoided = this.#isVoidedSync();
    if (!isVoided) {
      this.sql.exec(
        "UPDATE card SET balance_cents = balance_cents + ? WHERE code = (SELECT code FROM card)",
        row.cents
      );
    }
    this.sql.exec(
      "UPDATE reservations SET state = ?, resolved_at = ? WHERE session_id = ?",
      kind === "expire" ? "expired" : "released",
      now,
      row.session_id
    );
    const balance = this.#card().balance_cents;
    if (isVoided) {
      this.#appendSync(now, kind, row.cents, balance + row.cents, reason, row.session_id);
      this.#appendSync(now, "void", -row.cents, balance, "voided_card_release", row.session_id);
    } else {
      this.#appendSync(now, kind, row.cents, balance, reason, row.session_id);
    }
    return { released: true, cents: row.cents, remainingCents: balance };
  }

  #expireStaleSync(now) {
    const stale = this.sql
      .exec("SELECT * FROM reservations WHERE state = 'active' AND expires_at <= ?", now)
      .toArray();
    for (const row of stale) this.#releaseRowSync(row, now, "expire", "reservation_expired");
    return stale.length;
  }

  async #rescheduleAlarm() {
    const next = this.sql
      .exec("SELECT MIN(expires_at) AS next FROM reservations WHERE state = 'active'")
      .toArray()[0].next;
    if (next != null) {
      await this.ctx.storage.setAlarm(next);
    } else if (typeof this.ctx.storage.deleteAlarm === "function") {
      await this.ctx.storage.deleteAlarm();
    }
  }
}

/**
 * Thin client for the Worker side: `giftCardLedger(env, code).reserve({...})`.
 * Hides `idFromName` + the fetch envelope and re-throws refusals as LedgerError
 * so calling code sees the same errors it would with direct RPC.
 */
export function giftCardLedger(env, code, bindingName = "GIFT_CARD_LEDGER") {
  const normalized = normalizeCode(code);
  const ns = env[bindingName];
  if (!ns) throw new LedgerError("not_issued", `Missing Durable Object binding ${bindingName}.`);
  const stub = ns.get(ns.idFromName(normalized));
  const call = async (method, args) => {
    const res = await stub.fetch(`https://gift-card-ledger/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args || {})
    });
    const body = await res.json();
    if (!body.ok) throw new LedgerError(body.error, body.message);
    return body.result;
  };
  return {
    code: normalized,
    issue: (args) => call("issue", { ...args, code: normalized }),
    updateRecipientEmail: (args) => call("updateRecipientEmail", args),
    getBalance: () => call("getBalance", {}),
    reserve: (args) => call("reserve", args),
    extend: (args) => call("extend", args),
    commit: (args) => call("commit", args),
    release: (args) => call("release", args),
    restore: (args) => call("restore", args),
    void: (args) => call("void", args),
    activeHolds: () => call("activeHolds", {}),
    history: () => call("history", {}),
    audit: () => call("audit", {})
  };
}

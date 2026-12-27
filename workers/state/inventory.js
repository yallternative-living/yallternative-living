/**
 * @fileoverview The inventory ledger -- the live, authoritative count behind a
 * product's `stock`, in D1.
 *
 * WHY THIS EXISTS
 * Audit finding "inventory is not authoritative and never decrements": `stock`
 * in assets/data/products.json was the only count. workers/checkout.js capped
 * quantities against it (allocateStock) but nothing wrote it back on a sale,
 * so a sell-out took effect only after a CMS save -> build -> CDN -> the
 * Worker's 300s catalog cache -- and until then the same last unit could be
 * sold to everyone who asked. This module counts DOWN, the way the gift-card
 * ledger counts a card down (workers/state/gift-card-ledger.js): reserve at
 * checkout, commit when the session is paid, release when it expires, restock
 * on a full refund.
 *
 * TWO NUMBERS, ONE OWNER
 * products.json stays the place the owner SETS a count -- the "Stock count"
 * field in the CMS. This table is what the count has become since. The rule
 * that joins them is `seed_stock`:
 *   - The first time a tracked product (a finite numeric `stock` in
 *     products.json) is seen with no row, a row is seeded: on_hand = stock,
 *     seed_stock = stock.
 *   - Whenever products.json's stock differs from the row's seed_stock, the
 *     owner has corrected the count: on_hand = new stock, seed_stock = new
 *     stock. Units held by an in-flight checkout stay held (reserved is not
 *     touched), and on_hand is never set below them, so the CHECK below holds.
 *   - Otherwise the row is left alone: a sale that took on_hand from 10 to 7
 *     is not undone by a rebuild that still says 10.
 * So editing the CMS field resets the live count, and NOT editing it leaves
 * the live count to run. The CMS hint says exactly that.
 *
 * WHY D1 AND NOT A DURABLE OBJECT
 * Two shoppers racing for the last unit is the whole problem, and D1 answers
 * it without a single-writer object: `reserved <= on_hand` is a CHECK
 * constraint, every reserve is one `db.batch` (a transaction in D1), and a
 * batch that trips the constraint is rolled back whole. Two racing batches
 * serialise at the database; the second finds no room and fails. No
 * read-check-then-write anywhere on the reserve path.
 *
 * NUMBERS
 *   on_hand   units on the shelf, INCLUDING the ones held for open sessions
 *   reserved  units held by active holds
 *   available = on_hand - reserved   (what the shop may still sell)
 *
 * HOLD STATE MACHINE (inventory_holds, one row per session and product)
 *   active    --commit-->   committed   (paid: on_hand -= qty, reserved -= qty)
 *   active    --release-->  released    (expired / failed / stale: reserved -= qty)
 *   committed --restock-->  restocked   (full refund: on_hand += qty)
 * "Stale" is HOLD_TTL_MS after the hold was taken, or ASYNC_PAYMENT_HOLD_MS
 * for a session that completed with its payment still clearing
 * (awaitDelayedPayment).
 * Every transition is keyed on the current state, so a redelivered webhook
 * finds nothing in the state it wants and moves nothing. The exactly-once
 * claim in webhook-events.js is the first line; this is the second.
 *
 * FAIL OPEN
 * Nothing here may take checkout down. The callers (routes/inventory.js)
 * catch every error from this module, log it, and fall back to the static
 * `stock` in products.json -- the behaviour the shop had before this ledger
 * existed. A refusal for WANT of stock is different from a failure and is
 * thrown as InventoryError so callers can tell the two apart.
 *
 * Except for a workshop TICKET. A seat has no static fallback worth the
 * name -- spots are a starting number, and a session sold against it with
 * no hold is a seat the ledger never hears about -- so the checkout hooks
 * refuse a ticket line (503, "try again in a minute") when the ledger cannot
 * count it, while every other line keeps failing open (routes/inventory.js).
 */

import { TICKET_ID_PREFIX } from "./tickets.js";
import { productStock, unitsOf } from "./stock-units.js";
import { withD1Retry } from "./job-state.js";

/** Max tracked ids to bind inside `product_id NOT IN (...)` (D1 caps bound
 *  params per statement at 100; leave headroom for the 5 fixed params). */
const MAX_INLINE_UNTRACK_IDS = 80;

/**
 * Checkout Sessions are created with `expires_at` 31 minutes out
 * (workers/checkout.js), so Stripe's `checkout.session.expired` releases an
 * unpaid hold at 31 minutes; this is the cron backstop for a lost webhook.
 * It was 25 hours against Stripe's 24-hour default, which let ONE unpaid
 * checkout hold a product's whole count for a day (red team, 2026-09-09).
 */
export const HOLD_TTL_MS = 35 * 60 * 1000;

/**
 * How long a hold may wait on a DELAYED payment, counted from when the hold
 * was taken. A session paid by a delayed-notification method (ACH Direct
 * Debit, the one Stripe offers a US shop) completes with `payment_status:
 * "unpaid"`; the money clears -- or does not -- up to four business days
 * later, as `checkout.session.async_payment_succeeded` (commit) or
 * `..._failed` (release), and Stripe retries a webhook it could not deliver
 * for three more days. Fourteen days covers both with room to spare and
 * still bounds a hold whose last event was lost. Before this, the 35-minute
 * sweep released the hold, the success event days later committed nothing,
 * and 10 paid seats went back on sale (red team, 2026-10-09).
 */
export const ASYNC_PAYMENT_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

/** Ceiling on a seeded count; anything larger is a typo, not a shelf. */
export const MAX_SEED_STOCK = 1000000;

/** seed_stock marker for a row whose product the owner stopped tracking. */
export const UNTRACKED_SEED = -1;

/** Below D1's 100-parameter limit per statement, with room for the fixed binds. */
const BIND_CHUNK = 90;

/** A refusal the caller is expected to handle; never a bug, never a 500. */
export class InventoryError extends Error {
  constructor(code, message, productId, options) {
    super(message || code, options);
    this.name = "InventoryError";
    this.code = code;
    this.productId = productId || null;
  }
}

/**
 * `[{id, stock}]` for every stock unit in a list of catalog entries: one per
 * tracked product, or one per option for a product whose sizes are counted
 * separately (workers/state/stock-units.js), each under its own unit id.
 * Accepts the raw `catalog.products` array or any iterable of entries with
 * `id`, `stock` and `variants` (site-data.js's product index, say).
 */
export function trackedProductsOf(entries) {
  const out = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry.id !== "string") continue;
    for (const unit of unitsOf(entry)) {
      const row = { id: unit.id, stock: unit.stock };
      // An entry read from a different file than the rest of the catalog (a
      // workshop ticket, from events.json) carries that file's own fetch
      // time; see syncInventory.
      if (Number.isFinite(entry.fetchedAt)) row.fetchedAt = entry.fetchedAt;
      out.push(row);
    }
  }
  return out;
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 255) {
    throw new InventoryError("invalid_session", "sessionId must be a non-empty string.");
  }
  return sessionId.trim();
}

function isConstraintError(err) {
  return /constraint/i.test(String((err && err.message) || err));
}

function isUniqueError(err) {
  return /UNIQUE|PRIMARY KEY/i.test(String((err && err.message) || err));
}

/**
 * Per-isolate memo of the catalog signature last synced, so the steady state
 * (same tracked ids and counts as last time) costs no queries. A string, not
 * a per-binding map: an isolate has one STATE_DB, and the env object that
 * carries it need not be the same object from one request to the next.
 */
let syncedSignature = null;

/** Test seam: forgets the memo so the next sync writes again. */
export function resetInventoryMemo() {
  syncedSignature = null;
}

/**
 * Seeds rows for tracked products that have none and re-seeds rows whose
 * seed_stock no longer matches products.json (an owner correction). One
 * batch, one statement per tracked product; steady state (same catalog as
 * last time on this isolate) costs nothing at all.
 *
 * @param {object} db D1 binding
 * @param {Array<{id: string, stock: number}>} tracked from trackedProductsOf()
 * @returns {Promise<{changed: number, tracked: number}>} rows written
 */
export async function syncInventory(db, tracked, now = Date.now(), catalogFetchedAt = null) {
  const list = Array.isArray(tracked) ? tracked : [];
  const signature = list.map((p) => `${p.id}:${p.stock}`).join("|");
  if (syncedSignature === signature) return { changed: 0, tracked: list.length };
  /* When this catalog was fetched from the site, in the site's clock. A
     reseed records it as seed_at, and a later sync only reseeds when ITS
     catalog is newer than that: an isolate still holding the catalog from
     before an owner correction (the Worker caches products.json for 300s per
     colo) used to flip the row back to the old count and erase the sales in
     between (red team, 2026-09-09). Without a fetch time the sync stamps
     `now`, which keeps the guard strictly forward-moving. */
  const catalogSeenAt = Number.isFinite(catalogFetchedAt) ? Math.floor(catalogFetchedAt) : now;
  const useInlineUntrack = list.length <= MAX_INLINE_UNTRACK_IDS;
  const statements = [];
  for (const p of list) {
    /* Each row is guarded by the fetch time of the file ITS count came from.
       A workshop ticket's spots come from events.json, cached separately
       from products.json; stamping every row with the older of the two
       refused a fresh correction whenever the other file's cached copy
       predated the last seed -- and the memo below then never retried it
       (red team, 2026-10-08). */
    const seenAt = Number.isFinite(p.fetchedAt) ? Math.floor(p.fetchedAt) : catalogSeenAt;
    statements.push(
      db
        .prepare(
          `INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at)
           VALUES (?, ?, 0, ?, ?, ?, ?)
           ON CONFLICT(product_id) DO UPDATE SET
             on_hand    = MAX(excluded.on_hand, inventory.reserved),
             seed_stock = excluded.seed_stock,
             seed_at    = excluded.seed_at,
             synced_at  = excluded.synced_at,
             updated_at = excluded.updated_at
           WHERE inventory.seed_stock <> excluded.seed_stock
             AND inventory.seed_at < excluded.seed_at`
        )
        .bind(p.id, p.stock, p.stock, seenAt, now, now)
    );
    // Only stamp synced_at per row when the catalog exceeds D1's inline NOT IN
    // parameter budget; for normal catalogs (<= 80 tracked SKUs), omitting
    // this eliminates 100% of steady-state cold-start row writes.
    if (!useInlineUntrack) {
      statements.push(
        db.prepare(`UPDATE inventory SET synced_at = ? WHERE product_id = ?`).bind(now, p.id)
      );
    }
  }
  /* Rows this sync did not touch belong to products the catalog no longer
     tracks. Mark them so that tracking the product again -- even at the
     very number it had before -- seeds fresh instead of silently resuming
     a count that went on changing while untracked (red team, 2026-09-09).
     seed_at goes to 0 so the guard above cannot block that reseed.

     NOT a workshop ticket's row. A ticket leaves the tracked list for
     reasons that say nothing about its seats: a colo still holding an
     events.json copy from before the workshop went on sale (cached up to
     300s per colo, with no fetch time this sweep could weigh), or the day
     after the date, when ticketEntriesOf() drops it -- and the owner then
     postpones it under the same id. Untracking it there reseeded the row
     to full spots on the next sync: 9 of 12 sold became 12 on sale again
     (red team, 2026-10-09). A ticket's row is keyed by its workshop's
     stamped id, which no other workshop ever takes, so it simply keeps its
     count while it is off the list and resumes it when it is back. The
     owner's correction still goes through the seed_stock/seed_at guard
     above: a new "Tickets available" number reseeds as it always did. */
  if (useInlineUntrack) {
    if (list.length > 0) {
      const placeholders = list.map(() => "?").join(", ");
      statements.push(
        db
          .prepare(
            `UPDATE inventory SET seed_stock = ?, seed_at = 0, updated_at = ?
             WHERE seed_stock <> ?
               AND substr(product_id, 1, ?) <> ?
               AND product_id NOT IN (${placeholders})`
          )
          .bind(
            UNTRACKED_SEED,
            now,
            UNTRACKED_SEED,
            TICKET_ID_PREFIX.length,
            TICKET_ID_PREFIX,
            ...list.map((p) => p.id)
          )
      );
    } else {
      statements.push(
        db
          .prepare(
            `UPDATE inventory SET seed_stock = ?, seed_at = 0, updated_at = ?
             WHERE seed_stock <> ?
               AND substr(product_id, 1, ?) <> ?`
          )
          .bind(UNTRACKED_SEED, now, UNTRACKED_SEED, TICKET_ID_PREFIX.length, TICKET_ID_PREFIX)
      );
    }
  } else {
    statements.push(
      db
        .prepare(
          `UPDATE inventory SET seed_stock = ?, seed_at = 0, updated_at = ?
           WHERE synced_at < ? AND seed_stock <> ?
             AND substr(product_id, 1, ?) <> ?`
        )
        .bind(UNTRACKED_SEED, now, now, UNTRACKED_SEED, TICKET_ID_PREFIX.length, TICKET_ID_PREFIX)
    );
  }
  const results = await withD1Retry(() => db.batch(statements), {
    attempts: 2,
    baseDelayMs: 100,
    label: "inventory:sync"
  });
  // Count seeds/reseeds only (skip synced_at stamps on the large-catalog path).
  const stride = useInlineUntrack ? 1 : 2;
  let changed = 0;
  for (let i = 0; i < list.length; i++) {
    const r = results[i * stride];
    changed += (r && r.meta && r.meta.changes) || 0;
  }
  syncedSignature = signature;
  return { changed, tracked: list.length };
}

/** The entries of a catalogue in either reader's shape (see syncFromCatalog). */
function catalogEntries(catalog) {
  if (!catalog || typeof catalog !== "object") return [];
  if (Array.isArray(catalog.products)) return catalog.products;
  if (typeof catalog.values === "function") return [...catalog.values()];
  return [];
}

/**
 * THE way a reader of the site's catalogue syncs the ledger -- the only one.
 * Three readers seed rows from what they loaded, and each used to carry its
 * own copy of the guard below, so one of them forgot it (red team,
 * 2026-10-09: the Square register's seedLedger synced a ticket-less list
 * during an events.json blip and the next sync sold 7 sold seats again):
 *   - workers/checkout.js loadCatalog()      `{products: [...]}`, via
 *     routes/inventory.js availabilityForCheckout (the money path);
 *   - workers/state/site-data.js loadProductIndex()   a Map, via
 *     routes/inventory.js handleInventory (/api/inventory);
 *   - the same index, via routes/square-webhook.js seedLedger (a register
 *     sale or refund, the push after every paid order, the hourly tick).
 *
 * Refuses -- `{synced: false}`, nothing written -- when the catalogue says
 * its calendar could not be read (`ticketsUnavailable`) or holds nothing at
 * all. A sync marks every row its list does not name as untracked, so a
 * list missing the products (or, before syncInventory stopped untracking
 * tickets, missing the tickets) erases what was sold. The caller then reads
 * the counts the ledger already has.
 *
 * @param {object} db D1 binding
 * @param {object|Map} catalog either reader's catalogue, with its
 *   non-enumerable `fetchedAt` and (when the calendar was down)
 *   `ticketsUnavailable`
 * @returns {Promise<{synced: boolean, reason?: string, changed: number,
 *   tracked: Array<{id: string, stock: number}>}>} `tracked` either way, so a
 *   refused caller still knows which ids to read
 */
export async function syncFromCatalog(db, catalog, now = Date.now()) {
  const tracked = trackedProductsOf(catalogEntries(catalog));
  if (!catalog || catalog.ticketsUnavailable) {
    return { synced: false, reason: "tickets-unavailable", changed: 0, tracked };
  }
  if (!catalogEntries(catalog).length) {
    return { synced: false, reason: "empty-catalog", changed: 0, tracked };
  }
  const out = await syncInventory(db, tracked, now, catalog.fetchedAt);
  return { synced: true, changed: out.changed, tracked };
}

/**
 * `Map<productId, {available, onHand, reserved}>` for the ids given. Products
 * with no row are absent from the map (the caller falls back to the catalog).
 */
export async function readAvailability(db, productIds) {
  const ids = [...new Set((productIds || []).filter((id) => typeof id === "string"))];
  const out = new Map();
  if (!ids.length) return out;
  // D1 binds at most 100 parameters per statement; read in chunks.
  for (let i = 0; i < ids.length; i += BIND_CHUNK) {
    const chunk = ids.slice(i, i + BIND_CHUNK);
    const marks = chunk.map(() => "?").join(", ");
    const res = await db
      .prepare(`SELECT product_id, on_hand, reserved FROM inventory WHERE product_id IN (${marks})`)
      .bind(...chunk)
      .all();
    for (const row of (res && res.results) || []) {
      const onHand = Number(row.on_hand);
      const reserved = Number(row.reserved);
      out.set(row.product_id, { available: Math.max(0, onHand - reserved), onHand, reserved });
    }
  }
  return out;
}

/** `Map<productId, available>` -- the shape allocateStock consumes. */
export async function availableCounts(db, productIds) {
  const rows = await readAvailability(db, productIds);
  const out = new Map();
  for (const [id, row] of rows) out.set(id, row.available);
  return out;
}

/** Sums duplicate product ids into one line each, dropping non-positive qty. */
export function normalizeHolds(holds) {
  const byProduct = new Map();
  for (const hold of Array.isArray(holds) ? holds : []) {
    if (!hold || typeof hold.productId !== "string") continue;
    const qty = Math.floor(Number(hold.qty));
    if (!Number.isFinite(qty) || qty <= 0) continue;
    byProduct.set(hold.productId, (byProduct.get(hold.productId) || 0) + qty);
  }
  return [...byProduct].map(([productId, qty]) => ({ productId, qty }));
}

/**
 * Holds `qty` units of each product for one Checkout Session. Atomic across
 * the whole list: either every product has room and every hold is written,
 * or nothing is. Refuses (InventoryError "insufficient_stock", naming the
 * product) when another session took the last units first, and
 * ("hold_exists") when this session already holds something -- a second call
 * for the same session cannot stack a second hold.
 *
 * Products with no inventory row are skipped, not held: they are untracked
 * as far as this ledger knows, and holding them would leave a hold that no
 * count backs.
 *
 * @param {object} db D1 binding
 * @param {string} sessionId Stripe Checkout Session id
 * @param {Array<{productId: string, qty: number}>} holds
 * @returns {Promise<{reserved: boolean, holds: Array<{productId: string, qty: number}>}>}
 */
export async function reserveInventory(db, sessionId, holds, now = Date.now()) {
  const session = assertSessionId(sessionId);
  const wanted = normalizeHolds(holds);
  if (!wanted.length) return { reserved: false, holds: [] };

  const rows = await readAvailability(
    db,
    wanted.map((h) => h.productId)
  );
  const tracked = wanted.filter((h) => rows.has(h.productId));
  if (!tracked.length) return { reserved: false, holds: [] };
  // Name the product before the batch when the answer is already no: the
  // batch would refuse too, but a constraint message does not say which row.
  for (const hold of tracked) {
    if (rows.get(hold.productId).available < hold.qty) {
      throw new InventoryError(
        "insufficient_stock",
        `Not enough ${hold.productId} left.`,
        hold.productId
      );
    }
  }

  const statements = [];
  for (const hold of tracked) {
    statements.push(
      db
        .prepare(
          `INSERT INTO inventory_holds (session_id, product_id, qty, state, created_at, updated_at)
           VALUES (?, ?, ?, 'active', ?, ?)`
        )
        .bind(session, hold.productId, hold.qty, now, now)
    );
    // The CHECK (reserved <= on_hand) is the real guard: a concurrent
    // session that took the room between the read above and this write makes
    // this statement fail, and D1 rolls the whole batch back.
    statements.push(
      db
        .prepare(
          "UPDATE inventory SET reserved = reserved + ?, updated_at = ? WHERE product_id = ?"
        )
        .bind(hold.qty, now, hold.productId)
    );
  }
  try {
    await db.batch(statements);
  } catch (err) {
    if (isUniqueError(err)) {
      throw new InventoryError("hold_exists", "This session already holds stock.", undefined, {
        cause: err
      });
    }
    if (isConstraintError(err)) {
      // Lost the race. Read again to say which product ran out.
      const after = await readAvailability(
        db,
        tracked.map((h) => h.productId)
      );
      const culprit =
        tracked.find((h) => (after.get(h.productId) || { available: 0 }).available < h.qty) ||
        tracked[0];
      throw new InventoryError(
        "insufficient_stock",
        `Not enough ${culprit.productId} left.`,
        culprit.productId,
        { cause: err }
      );
    }
    throw err;
  }
  return { reserved: true, holds: tracked };
}

/**
 * Moves every hold of a session in state `from` to state `to`, applying
 * `apply` -- the SET clause for the inventory row, with `?` standing for the
 * hold's qty wherever it appears -- per product inside the same batch. The
 * inventory update is guarded by the hold still being in `from`, so two
 * deliveries of the same transition cannot both move the count.
 */
async function transitionHolds(db, sessionId, from, to, apply, now) {
  const session = assertSessionId(sessionId);
  const res = await db
    .prepare(
      "SELECT product_id, qty FROM inventory_holds WHERE session_id = ? AND state = ? ORDER BY product_id"
    )
    .bind(session, from)
    .all();
  const rows = (res && res.results) || [];
  if (!rows.length) return [];
  const statements = [];
  const qtyMarks = (apply.match(/\?/g) || []).length;
  for (const row of rows) {
    const qtyBinds = Array.from({ length: qtyMarks }, () => row.qty);
    statements.push(
      db
        .prepare(
          `UPDATE inventory SET ${apply}, updated_at = ?
            WHERE product_id = ?
              AND EXISTS (SELECT 1 FROM inventory_holds
                           WHERE session_id = ? AND product_id = ? AND state = ?)`
        )
        .bind(...qtyBinds, now, row.product_id, session, row.product_id, from)
    );
    statements.push(
      db
        .prepare(
          `UPDATE inventory_holds SET state = ?, updated_at = ?
            WHERE session_id = ? AND product_id = ? AND state = ?`
        )
        .bind(to, now, session, row.product_id, from)
    );
  }
  await db.batch(statements);
  return rows.map((row) => ({ productId: row.product_id, qty: Number(row.qty) }));
}

/**
 * The session was paid: its held units leave the shelf for good.
 * Idempotent -- a redelivered `checkout.session.completed` finds no active
 * hold and returns `alreadyCommitted`.
 *
 * @returns {Promise<{committed: Array<{productId, qty}>, alreadyCommitted: boolean,
 *   soldOut: string[], late: (boolean|undefined),
 *   short: (Array<{productId, qty}>|undefined)}>} `soldOut` names the products
 *   this order took to zero. `late` marks a commit made from holds the sweep
 *   had already released; `short` then lists units that were no longer there.
 */
export async function commitInventory(db, sessionId, now = Date.now()) {
  const committed = await transitionHolds(
    db,
    sessionId,
    "active",
    "committed",
    "on_hand = on_hand - ?, reserved = reserved - ?",
    now
  );
  if (!committed.length) {
    // PAID, but the hold is no longer active: the webhook came (or was
    // retried) after the stale-hold sweep had put the units back on sale.
    // This used to return `committed: []` and say nothing -- a paid order
    // that took nothing off the shelf, so the same units were sold again
    // (2026-12 review). The units are owed to this order whatever the sweep
    // did, so take them from on_hand now. They may already have been sold
    // to someone else in the meantime: on_hand never drops below what other
    // sessions hold (the table's own CHECK), and whatever could not be taken
    // is reported as `short` for the owner to sort out by hand.
    const session = assertSessionId(sessionId);
    const releasedRes = await db
      .prepare(
        "SELECT product_id, qty FROM inventory_holds WHERE session_id = ? AND state = 'released'"
      )
      .bind(session)
      .all();
    const released = (releasedRes && releasedRes.results) || [];
    if (released.length) {
      const ids = released.map((row) => row.product_id);
      const before = await readAvailability(db, ids);
      const late = await transitionHolds(
        db,
        session,
        "released",
        "committed",
        "on_hand = MAX(on_hand - ?, reserved)",
        now
      );
      if (late.length) {
        const afterLate = await readAvailability(db, ids);
        const short = [];
        const took = [];
        const fixups = [];
        for (const hold of late) {
          const was = before.get(hold.productId);
          const is = afterLate.get(hold.productId);
          const taken = Math.min(hold.qty, was && is ? Math.max(0, was.onHand - is.onHand) : 0);
          if (taken < hold.qty) {
            short.push({ productId: hold.productId, qty: hold.qty - taken });
            /* The committed hold must say what actually left the shelf: a
               full refund restocks a committed hold's qty, so recording the
               whole order here put units that were never taken back on sale
               (phantom stock, then an oversell). A hold that took nothing
               goes back to released, which no refund ever restocks. */
            fixups.push(
              taken > 0
                ? db
                    .prepare(
                      `UPDATE inventory_holds SET qty = ?, updated_at = ?
                        WHERE session_id = ? AND product_id = ? AND state = 'committed'`
                    )
                    .bind(taken, now, session, hold.productId)
                : db
                    .prepare(
                      `UPDATE inventory_holds SET state = 'released', updated_at = ?
                        WHERE session_id = ? AND product_id = ? AND state = 'committed'`
                    )
                    .bind(now, session, hold.productId)
            );
          }
          if (taken > 0) took.push({ productId: hold.productId, qty: taken });
        }
        if (fixups.length) await db.batch(fixups);
        const soldOutLate = late
          .map((h) => h.productId)
          .filter((id) => (afterLate.get(id) || { available: 0 }).available <= 0);
        return {
          committed: took,
          alreadyCommitted: false,
          soldOut: soldOutLate,
          late: true,
          short
        };
      }
    }
    const prior = await db
      .prepare(
        `SELECT SUM(state = 'committed') AS committed, SUM(state = 'restocked') AS refunded
           FROM inventory_holds WHERE session_id = ?`
      )
      .bind(session)
      .first();
    const out = {
      committed: [],
      alreadyCommitted: Number(prior && prior.committed) > 0,
      soldOut: []
    };
    // Refunded in full before this completion was processed: its holds were
    // closed by restockInventory and nothing is taken (see there).
    if (Number(prior && prior.refunded) > 0) out.refunded = true;
    return out;
  }
  const after = await readAvailability(
    db,
    committed.map((h) => h.productId)
  );
  const soldOut = committed
    .map((h) => h.productId)
    .filter((id) => (after.get(id) || { available: 0 }).available <= 0);
  return { committed, alreadyCommitted: false, soldOut };
}

/**
 * The session died unpaid (expired, or its delayed payment failed): the held
 * units go back on sale. Idempotent and forgiving -- most expired sessions
 * never held anything tracked, and a committed hold is never un-sold here.
 *
 * @returns {Promise<{released: Array<{productId, qty}>}>}
 */
export async function releaseInventory(db, sessionId, now = Date.now()) {
  const released = await transitionHolds(
    db,
    sessionId,
    "active",
    "released",
    "reserved = reserved - ?",
    now
  );
  return { released };
}

/**
 * A full refund puts the order's units back on the shelf. Idempotent: only a
 * committed hold can be restocked, and it can be restocked once.
 *
 * A REFUND THAT ARRIVES BEFORE THE COMMIT. Stripe does not promise event
 * order, and `checkout.session.completed` is retried for days when its first
 * delivery fails -- so the refund of an order can be processed while that
 * order's hold is still `active`, or already `released` by the stale-hold
 * sweep. Restocking those used to do nothing, and the completion that
 * followed then committed (or late-committed) the refunded order's units off
 * the shelf for good: stock gone for an order that will never ship
 * (2026-12 audit). So a full refund also CLOSES every hold of the session
 * that never left the shelf -- an active hold gives its reservation back, a
 * released one changes no count -- by moving it to `restocked`, a state no
 * commit ever reads. Those holds are reported as `voided`, and only when
 * there were any, so the common case's answer is unchanged.
 *
 * @returns {Promise<{restocked: Array<{productId, qty}>,
 *   voided?: Array<{productId, qty, was: string}>}>} `voided` holds were
 *   closed without having been committed; an `active` one's units are on
 *   sale again.
 */
export async function restockInventory(db, sessionId, now = Date.now()) {
  const restocked = await transitionHolds(
    db,
    sessionId,
    "committed",
    "restocked",
    "on_hand = on_hand + ?",
    now
  );
  const unreserved = await transitionHolds(
    db,
    sessionId,
    "active",
    "restocked",
    "reserved = reserved - ?",
    now
  );
  const closed = await transitionHolds(
    db,
    sessionId,
    "released",
    "restocked",
    "on_hand = on_hand",
    now
  );
  const voided = [
    ...unreserved.map((h) => ({ ...h, was: "active" })),
    ...closed.map((h) => ({ ...h, was: "released" }))
  ];
  return voided.length ? { restocked, voided } : { restocked };
}

/**
 * The session completed but its payment is still on its way (a delayed-
 * notification method: `payment_status: "unpaid"`). Its holds must outlive
 * the 35-minute sweep -- they are released by `async_payment_failed` or
 * committed by `async_payment_succeeded`, whenever that comes -- yet not
 * forever, in case the last event is lost. No new column for it: the sweep
 * releases an active hold once `created_at` is HOLD_TTL_MS old, so moving
 * `created_at` forward by (ASYNC_PAYMENT_HOLD_MS - HOLD_TTL_MS) makes the
 * same sweep release it ASYNC_PAYMENT_HOLD_MS after it was taken.
 *
 * Exactly once per hold: an active hold's `updated_at` is the moment it was
 * taken (only a state change writes it), so `created_at = updated_at` means
 * "not extended yet", and a redelivered completion -- Stripe retries for
 * three days -- cannot push the bound out again. An active hold whose
 * created_at is later than its updated_at is one waiting on a payment.
 *
 * @returns {Promise<{extended: number}>} holds given the longer life
 */
export async function awaitDelayedPayment(db, sessionId) {
  const session = assertSessionId(sessionId);
  const res = await db
    .prepare(
      `UPDATE inventory_holds SET created_at = created_at + ?
        WHERE session_id = ? AND state = 'active' AND created_at = updated_at`
    )
    .bind(ASYNC_PAYMENT_HOLD_MS - HOLD_TTL_MS, session)
    .run();
  return { extended: Number((res && res.meta && res.meta.changes) || 0) };
}

/**
 * Cron backstop: releases active holds older than HOLD_TTL_MS. Stripe's
 * `checkout.session.expired` is the normal path; this catches a webhook that
 * never arrived, so a lost event cannot keep the last unit off the shelf
 * forever. A hold waiting on a delayed payment (awaitDelayedPayment) reads
 * as younger than it is, and is released ASYNC_PAYMENT_HOLD_MS after it was
 * taken instead.
 *
 * @returns {Promise<number>} holds released
 */
export async function sweepStaleHolds(db, now = Date.now(), ttlMs = HOLD_TTL_MS, options = {}) {
  const cutoff = now - ttlMs;
  const res = await db
    .prepare(
      "SELECT DISTINCT session_id FROM inventory_holds WHERE state = 'active' AND created_at < ?"
    )
    .bind(cutoff)
    .all();
  let released = 0;
  const beforeRelease = options && typeof options.beforeRelease === "function"
    ? options.beforeRelease
    : null;
  for (const row of (res && res.results) || []) {
    if (beforeRelease) {
      const proceed = await beforeRelease(row.session_id);
      if (proceed === false) continue;
    }
    const out = await releaseInventory(db, row.session_id, now);
    released += out.released.length;
  }
  return released;
}

/* ------------------------------------------------- off-site sales (Square) */

/**
 * A sale that happened OFF the site -- at the market register, through
 * Square (workers/routes/square-webhook.js) -- takes units straight off the
 * shelf. There is no hold to commit: the money is already taken, so this IS
 * the commit. Two guards, both inside the one UPDATE so a racing online
 * reserve cannot slip between a read and a write:
 *
 *   - on_hand never drops below `reserved`. Units an open online checkout is
 *     holding were promised to that shopper first; the register sale takes
 *     what is left and reports the rest as `short`.
 *   - on_hand never drops below zero. A register sale of something the site
 *     already counts as gone means the two shelves disagreed (a miscount, or
 *     a Square item mapped to the wrong product), and `short` says by how
 *     much so the owner can be told.
 *
 * Products with no inventory row are untracked here and are skipped, not
 * counted.
 *
 * ATOMIC WITH THE CALLER'S OWN CLAIM. Idempotency is the caller's -- the
 * register keeps one row per Square order (workers/state/square-sync.js) --
 * and a claim that is written in one statement and acted on in another is a
 * claim a crash can strand (red team, 2026-09-10: an isolate dying between
 * the two left the order "counted" and the shelf untouched, and every retry
 * saw a duplicate). So the caller may pass `options.guard`, a WHERE fragment
 * (with its binds) appended to every inventory UPDATE, and
 * `options.trailing`, prepared statements run in the SAME batch after them:
 * the guard makes the deduction conditional on the claim still being in the
 * state the caller expects, and the trailing statement moves the claim on.
 * Both happen or neither does, exactly as transitionHolds() does for online
 * holds. The trailing statements' results come back as `trailing` so the
 * caller can see whether its transition happened (a lost race shows zero
 * rows moved, and the `applied` numbers then mean nothing).
 *
 * @param {object} db D1 binding
 * @param {Array<{productId: string, qty: number}>} lines
 * @param {number} [now]
 * @param {{guard?: {sql: string, binds: Array}, trailing?: Array}} [options]
 * @returns {Promise<{applied: Array<{productId: string, qty: number, deducted: number, short: number}>,
 *   soldOut: string[], untracked: string[], trailing: Array}>}
 */
export async function deductOnHand(db, lines, now = Date.now(), options = {}) {
  const wanted = normalizeHolds(lines);
  const guard = options.guard && options.guard.sql ? ` AND ${options.guard.sql}` : "";
  const guardBinds = options.guard && Array.isArray(options.guard.binds) ? options.guard.binds : [];
  const trailing = Array.isArray(options.trailing) ? options.trailing : [];
  const before = await readAvailability(
    db,
    wanted.map((l) => l.productId)
  );
  const tracked = wanted.filter((l) => before.has(l.productId));
  const untracked = wanted.filter((l) => !before.has(l.productId)).map((l) => l.productId);
  if (!tracked.length) {
    // Nothing on the shelf to move, but the caller's claim still has to
    // advance or a sale of only unmapped items sits "pending" forever.
    const trailed = trailing.length ? await db.batch(trailing) : [];
    return { applied: [], soldOut: [], untracked, trailing: trailed };
  }
  const results = await db.batch([
    ...tracked.map((l) =>
      db
        .prepare(
          `UPDATE inventory SET on_hand = MAX(reserved, on_hand - ?), updated_at = ?
            WHERE product_id = ?${guard}`
        )
        .bind(l.qty, now, l.productId, ...guardBinds)
    ),
    ...trailing
  ]);
  const after = await readAvailability(
    db,
    tracked.map((l) => l.productId)
  );
  const applied = tracked.map((l) => {
    const was = before.get(l.productId).onHand;
    const is = (after.get(l.productId) || { onHand: was }).onHand;
    const deducted = Math.min(l.qty, Math.max(0, was - is));
    return { productId: l.productId, qty: l.qty, deducted, short: l.qty - deducted };
  });
  const soldOut = applied
    .map((a) => a.productId)
    .filter((id) => (after.get(id) || { available: 0 }).available <= 0);
  return { applied, soldOut, untracked, trailing: results.slice(tracked.length) };
}

/**
 * The off-site sale was refunded in full: its units go back on the shelf.
 * No ceiling -- the owner's Stock count is the ceiling, and a correction
 * there reseeds the row. Untracked products are skipped, and `options` is
 * the same guard/trailing contract as deductOnHand, for the same reason.
 *
 * @returns {Promise<{returned: Array<{productId: string, qty: number}>, untracked: string[], trailing: Array}>}
 */
export async function addOnHand(db, lines, now = Date.now(), options = {}) {
  const wanted = normalizeHolds(lines);
  const guard = options.guard && options.guard.sql ? ` AND ${options.guard.sql}` : "";
  const guardBinds = options.guard && Array.isArray(options.guard.binds) ? options.guard.binds : [];
  const trailing = Array.isArray(options.trailing) ? options.trailing : [];
  const rows = await readAvailability(
    db,
    wanted.map((l) => l.productId)
  );
  const tracked = wanted.filter((l) => rows.has(l.productId));
  const untracked = wanted.filter((l) => !rows.has(l.productId)).map((l) => l.productId);
  const results = await db.batch([
    ...tracked.map((l) =>
      db
        .prepare(
          `UPDATE inventory SET on_hand = on_hand + ?, updated_at = ? WHERE product_id = ?${guard}`
        )
        .bind(l.qty, now, l.productId, ...guardBinds)
    ),
    ...trailing
  ]);
  return { returned: tracked, untracked, trailing: results.slice(tracked.length) };
}

/** The raw rows, for tests and hand audits. */
export async function inventoryRows(db) {
  const res = await db.prepare("SELECT * FROM inventory ORDER BY product_id").all();
  return (res && res.results) || [];
}

export async function holdRows(db, sessionId) {
  const res = sessionId
    ? await db
        .prepare("SELECT * FROM inventory_holds WHERE session_id = ? ORDER BY product_id")
        .bind(assertSessionId(sessionId))
        .all()
    : await db.prepare("SELECT * FROM inventory_holds ORDER BY session_id, product_id").all();
  return (res && res.results) || [];
}

/**
 * The public answer: `{ products: { id: { available, tracked: true } } }`
 * for tracked products only. Syncs first (syncFromCatalog) so a product
 * tracked since the last build has a row to read; null when that sync was
 * refused, because a snapshot of a catalogue that could not be synced is not
 * one the route should publish.
 *
 * @param {object} db D1 binding
 * @param {Map|object} catalog site-data.js loadProductIndex()'s index (or
 *   checkout's catalogue)
 * @returns {Promise<{products: object}|null>}
 */
export async function inventorySnapshot(db, catalog, now = Date.now()) {
  const sync = await syncFromCatalog(db, catalog, now);
  if (!sync.synced) return null;
  const tracked = sync.tracked;
  const rows = await readAvailability(
    db,
    tracked.map((p) => p.id)
  );
  const counts = new Map();
  for (const p of tracked) {
    const row = rows.get(p.id);
    counts.set(p.id, row ? row.available : p.stock);
  }
  /* Keyed by PRODUCT, which is what a page knows. A product whose sizes are
     counted separately answers with what it has left across them, plus each
     size's own count under `options` (keyed by the option's label), so the
     product page can cap and badge the size the shopper has picked. */
  const products = {};
  for (const entry of catalogEntries(catalog)) {
    if (!entry || typeof entry.id !== "string") continue;
    const units = unitsOf(entry);
    if (!units.length) continue;
    const row = { available: productStock(entry, counts), tracked: true };
    if (units.some((u) => u.label !== null)) {
      row.options = {};
      for (const u of units) row.options[u.label] = counts.get(u.id);
    }
    products[entry.id] = row;
  }
  return { products };
}

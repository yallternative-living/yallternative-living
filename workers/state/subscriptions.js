/**
 * @fileoverview D1 access for Stripe Subscribe-and-Save records (`subscriptions`).
 */

const SUB_COLS =
  "subscription_id, customer_id, email_hash, status, product_id, product_name, variant_label, quantity, interval_key, unit_amount_cents, current_period_end, cancel_at_period_end, created_at, updated_at";

function rowToSub(r) {
  return {
    subscriptionId: r.subscription_id,
    customerId: r.customer_id,
    emailHash: r.email_hash,
    status: r.status,
    productId: r.product_id || "",
    productName: r.product_name || "",
    variantLabel: r.variant_label || "",
    quantity: Number(r.quantity) || 1,
    intervalKey: r.interval_key || "every-30-days",
    unitAmountCents: Number(r.unit_amount_cents) || 0,
    currentPeriodEnd: r.current_period_end || null,
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export async function upsertSubscription(db, sub) {
  const now = sub.now ?? Date.now();
  await db
    .prepare(
      `INSERT INTO subscriptions (
         subscription_id, customer_id, email_hash, status,
         product_id, product_name, variant_label, quantity,
         interval_key, unit_amount_cents, current_period_end,
         cancel_at_period_end, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(subscription_id) DO UPDATE SET
         customer_id = COALESCE(NULLIF(excluded.customer_id, ''), subscriptions.customer_id),
         email_hash = COALESCE(NULLIF(excluded.email_hash, ''), subscriptions.email_hash),
         status = excluded.status,
         product_id = COALESCE(NULLIF(excluded.product_id, ''), subscriptions.product_id),
         product_name = COALESCE(NULLIF(excluded.product_name, ''), subscriptions.product_name),
         variant_label = CASE WHEN excluded.variant_label != '' THEN excluded.variant_label ELSE subscriptions.variant_label END,
         quantity = CASE WHEN excluded.quantity > 0 THEN excluded.quantity ELSE subscriptions.quantity END,
         interval_key = COALESCE(NULLIF(excluded.interval_key, ''), subscriptions.interval_key),
         unit_amount_cents = CASE WHEN excluded.unit_amount_cents > 0 THEN excluded.unit_amount_cents ELSE subscriptions.unit_amount_cents END,
         current_period_end = COALESCE(excluded.current_period_end, subscriptions.current_period_end),
         cancel_at_period_end = excluded.cancel_at_period_end,
         updated_at = excluded.updated_at`
    )
    .bind(
      String(sub.subscriptionId),
      String(sub.customerId || ""),
      String(sub.emailHash || ""),
      String(sub.status || "active"),
      String(sub.productId || ""),
      String(sub.productName || ""),
      String(sub.variantLabel || ""),
      Math.max(1, Number(sub.quantity) || 1),
      String(sub.intervalKey || "every-30-days"),
      Math.max(0, Math.round(Number(sub.unitAmountCents) || 0)),
      sub.currentPeriodEnd ? Number(sub.currentPeriodEnd) : null,
      sub.cancelAtPeriodEnd ? 1 : 0,
      now,
      now
    )
    .run();
}

/** Strips internal identifiers before returning a subscription to a buyer. */
export function toPublicSubscription(sub) {
  if (!sub) return null;
  const out = {
    ...sub,
    isMultiItem:
      (Array.isArray(sub.items) && sub.items.length > 1) ||
      /(?:\(\+\d+\s+more\)|\s+\+\s+\d+\s+more\b)/i.test(String(sub.productName || ""))
  };
  delete out.customerId;
  delete out.emailHash;
  return out;
}

/** Internal listing retaining `customerId` for server-side Stripe lookups; callers must strip via `toPublicSubscription`. */
export async function listSubscriptionsRawByEmailHash(db, emailHash, limit = 25) {
  const cap = Math.max(1, Math.min(50, Number(limit) || 25));
  const res = await db
    .prepare(
      `SELECT ${SUB_COLS} FROM subscriptions WHERE email_hash = ? ORDER BY updated_at DESC LIMIT ?`
    )
    .bind(String(emailHash), cap)
    .all();
  return ((res && res.results) || []).map(rowToSub);
}

/** Public-to-owner listing — intentionally omits raw `customer_id` / `email_hash`. */
export async function listSubscriptionsByEmailHash(db, emailHash, limit = 25) {
  const rows = await listSubscriptionsRawByEmailHash(db, emailHash, limit);
  return rows.map((r) => toPublicSubscription(r));
}

export async function getSubscriptionById(db, subscriptionId) {
  if (!db || !subscriptionId) return null;
  const row = await db
    .prepare(`SELECT ${SUB_COLS} FROM subscriptions WHERE subscription_id = ? LIMIT 1`)
    .bind(String(subscriptionId))
    .first();
  return row ? rowToSub(row) : null;
}

export async function getOwnedSubscription(db, subscriptionId, emailHash) {
  if (!subscriptionId || !emailHash) return null;
  const row = await db
    .prepare(
      `SELECT ${SUB_COLS} FROM subscriptions WHERE subscription_id = ? AND email_hash = ? LIMIT 1`
    )
    .bind(String(subscriptionId), String(emailHash))
    .first();
  return row ? rowToSub(row) : null;
}

export async function findOwnedCustomerId(db, emailHash, requestedCustomerId = "") {
  const row = requestedCustomerId
    ? await db
        .prepare(
          `SELECT customer_id FROM subscriptions WHERE email_hash = ? AND customer_id = ? LIMIT 1`
        )
        .bind(String(emailHash), String(requestedCustomerId))
        .first()
    : await db
        .prepare(
          `SELECT customer_id FROM subscriptions WHERE email_hash = ? AND customer_id != '' ORDER BY updated_at DESC LIMIT 1`
        )
        .bind(String(emailHash))
        .first();
  return row && row.customer_id ? String(row.customer_id) : "";
}

export async function updateSubscriptionStatus(db, subscriptionId, patch = {}) {
  const now = patch.now ?? Date.now();
  const sets = ["updated_at = ?"];
  const args = [now];
  if (patch.status) {
    sets.push("status = ?");
    args.push(String(patch.status));
  }
  if (patch.intervalKey) {
    sets.push("interval_key = ?");
    args.push(String(patch.intervalKey));
  }
  if (patch.variantLabel !== undefined) {
    sets.push("variant_label = ?");
    args.push(String(patch.variantLabel || ""));
  }
  if (patch.unitAmountCents !== undefined && patch.unitAmountCents !== null) {
    sets.push("unit_amount_cents = ?");
    args.push(Math.max(0, Math.round(Number(patch.unitAmountCents) || 0)));
  }
  if (patch.quantity !== undefined && patch.quantity !== null) {
    sets.push("quantity = ?");
    args.push(Math.max(1, Math.round(Number(patch.quantity) || 1)));
  }
  if (patch.currentPeriodEnd !== undefined && patch.currentPeriodEnd !== null) {
    sets.push("current_period_end = ?");
    args.push(Number(patch.currentPeriodEnd));
  }
  if (patch.cancelAtPeriodEnd !== undefined) {
    sets.push("cancel_at_period_end = ?");
    args.push(patch.cancelAtPeriodEnd ? 1 : 0);
  }
  args.push(String(subscriptionId));
  const res = await db
    .prepare(`UPDATE subscriptions SET ${sets.join(", ")} WHERE subscription_id = ?`)
    .bind(...args)
    .run();
  return Boolean(res && res.meta && res.meta.changes > 0);
}

/** True when `emailHash` has any active, trialing, or past-due subscription row. */
export async function hasActiveSubscription(db, emailHash) {
  if (!db || !emailHash) return false;
  const row = await db
    .prepare(
      "SELECT 1 AS found FROM subscriptions WHERE email_hash = ? AND status IN ('active', 'trialing', 'past_due') LIMIT 1"
    )
    .bind(String(emailHash))
    .first();
  return Boolean(row);
}

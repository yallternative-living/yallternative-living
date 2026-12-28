/**
 * @fileoverview GET /api/inventory, plus the thin hooks checkout.js and
 * stripe-webhook.js call into the inventory ledger (workers/state/inventory.js).
 *
 * THE ROUTE
 * `{ products: { id: { available, tracked: true } } }` for tracked products
 * only -- a product with no `stock` count in the CMS is simply absent, and the
 * shop keeps rendering it from the static catalog. `Cache-Control: no-store`
 * (every JSON answer from this Worker is; routes/http.js), rate-limited per IP
 * like the other public routes, and 503 without STATE_DB. The shop
 * (assets/js/main.js) fetches it once per page load and, when it answers,
 * lets the live count override the static `stock` for badges and sold-out
 * state; when it does not answer, the static rendering stands.
 *
 * THE HOOKS -- and why every one of them fails OPEN
 * Checkout and the webhook are the money path. A D1 outage must degrade this
 * shop to what it was before the ledger existed (the static `stock` cap), not
 * take checkout offline, so each hook catches everything the ledger throws,
 * logs it under one greppable marker, and answers as though the ledger were
 * not there. The one thing that is NOT swallowed is a refusal for want of
 * stock: that is the answer the hook exists to give.
 *
 * EXCEPT FOR A WORKSHOP TICKET, which fails CLOSED. A product's static
 * `stock` is a real cap to fall back on; a workshop's spots are only where
 * its count started, and a seat sold with no hold is one the ledger never
 * hears of -- with every seat held, a D1 error used to sell the workshop
 * again (red team, 2026-10-09). When the ledger cannot count a ticket line
 * (uncountedTickets) or cannot hold it (reserveForCheckout), checkout
 * answers 503 TICKETS_UNCOUNTED_MESSAGE and sells nothing; the other lines
 * in the cart wait with it, which is a minute's retry, not a lost sale.
 *
 * ZERO-STOCK OWNER ALERT
 * When a commit takes a product to zero, `announceSoldOut` logs it under
 * INVENTORY_SOLD_OUT and emails the shop through routes/alerts.js's
 * alertOwner (deduped per product for six hours).
 */

import { json, clientIp } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { loadProductIndex } from "../state/site-data.js";
import { deleteCoupon, expireSession, findSessionByPaymentIntent } from "./stripe.js";
import { alertOwner } from "./alerts.js";
import { pushCountsForProducts } from "./square-webhook.js";
import {
  InventoryError,
  availableCounts,
  awaitDelayedPayment,
  commitInventory,
  inventorySnapshot,
  releaseInventory,
  reserveInventory,
  restockInventory,
  syncFromCatalog,
  trackedProductsOf
} from "../state/inventory.js";

/** Lookups per client per minute. The shop asks once per page load. */
export const INVENTORY_RATE_LIMIT = { limit: 30, period: 60 };

/** One marker for every log line from this file, so an outage is one grep. */
export const LOG_MARKER = "[INVENTORY]";
/** The zero-stock alert's own marker -- the line the owner alert is built on. */
export const SOLD_OUT_MARKER = "[INVENTORY_SOLD_OUT]";

function warnFailOpen(step, err) {
  console.error(
    `${LOG_MARKER} ${step} failed; falling back to the static stock in products.json:`,
    err && (err.stack || err.message || err)
  );
}

/* ------------------------------------------------------------------ route */

export async function handleInventory(request, env, origin, ctx) {
  if (!env.STATE_DB) {
    return json({ error: "Live stock is unavailable." }, 503, origin, env);
  }
  const limit = await checkRateLimit(env, `inventory:${clientIp(request)}`, {
    ...INVENTORY_RATE_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json({ error: "Too many requests. Please wait a minute." }, 429, origin, env);
  }
  const index = await loadProductIndex(env, ctx);
  if (!index.size) {
    return json({ error: "Live stock is unavailable." }, 503, origin, env);
  }
  await ensureSchema(env.STATE_DB);
  /* The index carries its own age (index.fetchedAt), so an isolate holding a
     copy older than the last owner correction cannot reseed a row backwards.
     No calendar means no workshop tickets in the index: syncFromCatalog
     refuses to sync that (workers/state/inventory.js), and a snapshot that
     would leave the tickets out is not published either -- 503, and the
     page keeps its static rendering. */
  const snapshot = await inventorySnapshot(env.STATE_DB, index, Date.now());
  if (!snapshot) {
    return json({ error: "Live stock is unavailable." }, 503, origin, env);
  }
  return json(snapshot, 200, origin, env);
}

/* --------------------------------------------------------- checkout hooks */

/**
 * `Map<productId, available>` for allocateStock, from the ledger -- or null
 * when the ledger cannot answer, in which case allocateStock uses the
 * catalog's own `stock` exactly as it did before the ledger existed. (A
 * workshop ticket does not get that fallback: see uncountedTickets.)
 */
export async function availabilityForCheckout(env, catalog, onError) {
  if (!env || !env.STATE_DB) return null;
  try {
    const tracked = trackedProductsOf(catalog && catalog.products);
    if (!tracked.length) return new Map();
    await ensureSchema(env.STATE_DB);
    /* A catalogue that could not read the calendar has no workshop tickets
       in it (workers/checkout.js loadCatalog); syncFromCatalog refuses to
       sync that list, and the counts the ledger already has are read
       instead. */
    await syncFromCatalog(env.STATE_DB, catalog, Date.now());
    return await availableCounts(
      env.STATE_DB,
      tracked.map((p) => p.id)
    );
  } catch (err) {
    if (typeof onError === "function") {
      onError(err);
    } else {
      warnFailOpen("reading availability", err);
    }
    return null;
  }
}

/**
 * What a shopper is told when a ticket cannot be counted right now. A 503:
 * nothing is wrong with the cart, so the drawer keeps the line.
 */
export const TICKETS_UNCOUNTED_MESSAGE =
  "We couldn't check how many workshop spots are left just now, so tickets can't be booked " +
  "this minute. Nothing was charged -- please try again in a moment.";

/**
 * The workshop tickets in an allocation that the ledger has no live count
 * for: `availability` is null (no STATE_DB, or the read failed) or has no
 * row for the ticket. A product in that position falls back to its static
 * `stock`; a ticket must not. Spots are only where the count STARTED, and a
 * session made with no ledger row is a seat no hold backs and no commit
 * counts -- with 12 of 12 held, a D1 error used to sell 12 more (red team,
 * 2026-10-09). So checkout refuses these lines (503), and reserveForCheckout
 * refuses the same way when the hold itself cannot be written.
 *
 * @param {Array<{qty: number, holds?: Array<{productId: string, isTicket?: boolean}>}>} allocation
 * @param {Map<string, number>|null} availability
 * @returns {string[]} ticket ids, once each
 */
export function uncountedTickets(allocation, availability) {
  const live = availability instanceof Map ? availability : null;
  const out = [];
  for (const line of allocation || []) {
    // A line allocated nothing sells nothing; buildLineItems refuses it.
    if (!line || !(line.qty > 0)) continue;
    for (const hold of (Array.isArray(line.holds) && line.holds) || []) {
      if (!hold || hold.isTicket !== true) continue;
      if (live && live.has(hold.productId)) continue;
      if (!out.includes(hold.productId)) out.push(hold.productId);
    }
  }
  return out;
}

/**
 * Sums allocateStock's per-line holds into one hold per product, keeping the
 * first cart line that touches each product so a refusal can name it back to
 * the drawer.
 *
 * @param {Array} items the cart lines as the client sent them
 * @param {Array<{qty: number, holds: Array<{productId: string, name: string, units: number}>}>} allocation
 * @returns {Array<{productId: string, name: string, qty: number, lineId: string, viaBox: boolean, label: (string|undefined)}>}
 */
export function holdsFromAllocation(items, allocation, customBoxId) {
  const byProduct = new Map();
  (allocation || []).forEach((line, idx) => {
    if (!line || !(line.qty > 0) || !Array.isArray(line.holds)) return;
    const item = items[idx] || {};
    const lineId = String(item.id);
    for (const hold of line.holds) {
      const qty = line.qty * hold.units;
      if (!(qty > 0)) continue;
      const prior = byProduct.get(hold.productId);
      if (prior) {
        prior.qty += qty;
      } else {
        byProduct.set(hold.productId, {
          productId: hold.productId,
          name: hold.name || hold.productId,
          qty,
          lineId,
          viaBox: lineId === customBoxId,
          ...(hold.label ? { label: hold.label } : {}),
          // Only when true, so a product's hold reads exactly as it did.
          ...(hold.isTicket === true ? { isTicket: true } : {})
        });
      }
    }
  });
  return [...byProduct.values()];
}

/**
 * Holds the tracked units of a cart against the Stripe session that now
 * exists. `{ ok: true }` when held (or when there is nothing tracked to hold,
 * or when the ledger is down -- fail open, logged); `{ ok: false, refusal,
 * name }` when another session took the last units first, with `refusal` in
 * the `unavailableDetails` shape the drawer already knows how to drop.
 *
 * A workshop ticket is the exception to failing open (uncountedTickets):
 * when the hold cannot be written, or the ledger had no row to hold a
 * ticket against, the answer is `{ ok: false, uncounted: [ids] }` -- the
 * caller unwinds the session and answers 503, because a seat sold with no
 * hold is one the ledger never learns of.
 */
export async function reserveForCheckout(env, sessionId, holds) {
  if (!Array.isArray(holds) || !holds.length) return { ok: true, held: [] };
  const ticketIds = holds.filter((h) => h && h.isTicket === true).map((h) => h.productId);
  if (!env.STATE_DB) {
    // checkout.js refuses a ticket line before it gets here (no live count);
    // this is the same refusal for any caller that did not.
    return ticketIds.length ? { ok: false, uncounted: ticketIds } : { ok: true, held: [] };
  }
  try {
    const out = await reserveInventory(env.STATE_DB, sessionId, holds);
    const heldIds = new Set(out.holds.map((h) => h.productId));
    const unheld = ticketIds.filter((id) => !heldIds.has(id));
    if (unheld.length) {
      // Held nothing for a ticket: it had no ledger row. The products it did
      // hold go back at once, with the session that is about to be unwound.
      console.error(`${LOG_MARKER} no ledger row for ${unheld.join(", ")}; refusing the ticket`);
      if (out.reserved) {
        try {
          await releaseInventory(env.STATE_DB, sessionId);
        } catch (releaseErr) {
          // The session is expired by the caller; its expiry webhook (or the
          // stale-hold sweep) releases these units if this did not.
          console.error(`${LOG_MARKER} releasing ${sessionId} threw:`, releaseErr);
        }
      }
      return { ok: false, uncounted: unheld };
    }
    return { ok: true, held: out.holds };
  } catch (err) {
    if (err instanceof InventoryError && err.code === "insufficient_stock") {
      const hold = holds.find((h) => h.productId === err.productId) || holds[0];
      const refusal = hold.viaBox
        ? { id: hold.lineId, reason: "member_unavailable", member: hold.productId }
        : {
            id: hold.lineId,
            reason: "sold_out",
            // Without the size, the drawer dropped every size of the product
            // (2026-12 audit); the static-stock refusal already names it.
            ...(hold.label ? { variant: hold.label } : {})
          };
      return { ok: false, refusal, name: hold.name, productId: hold.productId };
    }
    if (ticketIds.length) {
      console.error(
        `${LOG_MARKER} reserving for ${sessionId} failed; refusing the ticket(s) ` +
          `${ticketIds.join(", ")} rather than selling seats no hold backs:`,
        err && (err.stack || err.message || err)
      );
      return { ok: false, uncounted: ticketIds };
    }
    warnFailOpen(`reserving for ${sessionId}`, err);
    return { ok: true, held: [], failedOpen: true };
  }
}

/**
 * The session was created and then refused (the last unit went to someone
 * else): make it unpayable. The coupon, if one was minted, goes first and is
 * never re-minted; expiry is tried twice, like the gift-card unwind in
 * checkout.js, and a session that still will not expire is logged at error
 * level with its id so it can be expired by hand.
 */
export async function unwindRefusedSession(env, sessionId, couponId) {
  let couponDeleted = !couponId;
  if (couponId) {
    try {
      couponDeleted = await deleteCoupon(env, couponId);
    } catch (err) {
      console.error(`${LOG_MARKER} unwind: deleting coupon ${couponId} threw:`, err);
    }
  }
  let expired = false;
  for (let attempt = 1; attempt <= 2 && !expired; attempt++) {
    try {
      expired = await expireSession(env, sessionId);
    } catch (err) {
      console.error(
        `${LOG_MARKER} unwind: expiring session ${sessionId} threw (attempt ${attempt}):`,
        err
      );
    }
  }
  if (!expired || !couponDeleted) {
    console.error(
      `${LOG_MARKER} unwind incomplete for session ${sessionId}: ` +
        `coupon ${couponId || "(none)"} ${couponDeleted ? "deleted" : "NOT deleted"}, ` +
        `session ${expired ? "expired" : "NOT expired after 2 attempts"}. ` +
        `Expire the session in the Stripe Dashboard so it cannot be paid.`
    );
  }
  return { expired, couponDeleted };
}

/* ---------------------------------------------------------- webhook hooks */

/**
 * The zero-stock owner alert. Always the log line; then the owner email via
 * alertOwner (routes/alerts.js), keyed per product so the six-hour dedupe
 * window is per sell-out, not per order. Fire-and-forget: alertOwner never
 * rejects, so a mail outage cannot make Stripe replay the order.
 */
export function announceSoldOut(env, ctx, productIds, sessionId) {
  if (!Array.isArray(productIds) || !productIds.length) return;
  console.error(
    `${SOLD_OUT_MARKER} sold out by order ${sessionId}: ${productIds.join(", ")}. ` +
      `Set a new Stock count in the CMS to restock, or leave it at 0 to keep it Sold Out.`
  );
  for (const productId of productIds) {
    alertOwner(env, ctx, {
      key: `inventory-sold-out:${productId}`,
      subject: `Sold out: ${productId} -- the last unit just sold`,
      details: {
        product: productId,
        session: sessionId,
        next: "Set a new Stock count in the CMS to restock, or leave it at 0 to keep it Sold Out."
      }
    });
  }
}

/**
 * The shelf moved online; tell the market register (routes/square-webhook.js
 * writes the live count to Square). Fire-and-forget behind ctx.waitUntil in a
 * detached promise so register push errors never throw synchronously on the
 * checkout path, and a no-op until SQUARE_ACCESS_TOKEN is set. Never on the
 * money path: a register that did not hear costs a stale number at the table,
 * not an order.
 */
export function tellRegister(env, ctx, productIds) {
  if (!env || !env.SQUARE_ACCESS_TOKEN || !Array.isArray(productIds) || !productIds.length) return;
  const work = Promise.resolve()
    .then(() => pushCountsForProducts(env, ctx || null, productIds))
    .catch((err) => console.error(`${LOG_MARKER} Square push failed:`, err && err.message));
  try {
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
  } catch {
    // A ctx that refuses the promise still gets the detached work above.
  }
}

/** checkout.session.completed (paid): the held units leave the shelf. */
export async function commitInventoryForSession(session, env, ctx) {
  if (!env.STATE_DB || !session || !session.id) return { skipped: "no-state-db" };
  await ensureSchema(env.STATE_DB);
  const out = await commitInventory(env.STATE_DB, session.id);
  if (out.late) {
    // The order was paid after its hold had been swept back onto the shelf.
    // The count is corrected above; if the units had been sold again in the
    // gap, somebody is owed stock that is not there and only the owner can
    // settle that.
    const short = Array.isArray(out.short) ? out.short : [];
    console.error(
      `${LOG_MARKER} late commit for ${session.id}: ` +
        out.committed.map((h) => `${h.productId} x${h.qty}`).join(", ") +
        (short.length ? `; SHORT ${short.map((h) => `${h.productId} x${h.qty}`).join(", ")}` : "")
    );
    if (short.length) {
      alertOwner(env, ctx || null, {
        key: `inventory-late-commit:${session.id}`,
        subject: "A paid order may be short: its stock was sold again before payment was confirmed",
        details: {
          session: session.id,
          short: short.map((h) => `${h.productId} x${h.qty}`).join(", "),
          "what happened":
            "The payment confirmation arrived after the checkout hold had expired, and the held units had already been sold to another order",
          next: "Check the shelf for this order before packing; restock or contact the customer if it cannot be filled"
        }
      });
    }
  }
  if (out.soldOut.length) announceSoldOut(env, ctx || null, out.soldOut, session.id);
  tellRegister(
    env,
    ctx,
    out.committed.map((h) => h.productId)
  );
  return out;
}

/**
 * checkout.session.completed with the payment still clearing (ACH): the held
 * units stay held until async_payment_succeeded commits them or
 * async_payment_failed releases them -- not the 35 minutes an open session
 * gets (workers/state/inventory.js awaitDelayedPayment). NOT fail-open: the
 * caller pushes a throw to Stripe's retry, because a hold the sweep releases
 * here is a paid unit sold twice.
 */
export async function holdForDelayedPayment(session, env) {
  if (!env.STATE_DB || !session || !session.id) return { skipped: "no-state-db" };
  await ensureSchema(env.STATE_DB);
  return awaitDelayedPayment(env.STATE_DB, session.id);
}

/** checkout.session.expired / async_payment_failed: the held units go back on sale. */
export async function releaseInventoryForSession(session, env, reason, ctx) {
  if (!env.STATE_DB || !session || !session.id) return { skipped: "no-state-db" };
  await ensureSchema(env.STATE_DB);
  const out = await releaseInventory(env.STATE_DB, session.id);
  tellRegister(
    env,
    ctx,
    out.released.map((h) => h.productId)
  );
  return { ...out, reason: reason || "session_expired" };
}

/**
 * charge.refunded, in FULL: the order's units go back on the shelf. A partial
 * refund is an instruction about the cash, not the goods (the same reading
 * the gift-card restore takes), so it moves nothing.
 */
export async function restockInventoryForRefund(charge, env, ctx) {
  if (!env.STATE_DB) return { skipped: "no-state-db" };
  const refundedCents = Number(charge && charge.amount_refunded) || 0;
  const chargedCents = Number(charge && charge.amount);
  const fullyRefunded =
    (charge && charge.refunded === true) ||
    (Number.isFinite(chargedCents) && refundedCents > 0 && refundedCents >= chargedCents);
  if (!fullyRefunded) return { restocked: [], partialRefund: true };
  const paymentIntentId =
    charge.payment_intent && typeof charge.payment_intent === "object"
      ? charge.payment_intent.id
      : charge.payment_intent;
  if (!paymentIntentId) return { restocked: [], reason: "no-payment-intent" };
  let session = await findSessionByPaymentIntent(env, paymentIntentId);
  let targetSessionId = session && session.id ? session.id : null;
  if (!targetSessionId) {
    // Express Checkout charges directly against a PaymentIntent with no
    // Checkout Session behind it; holds are recorded under pi.id.
    const piRes = await fetch(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`,
      {
        headers: {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
          "Stripe-Version": "2026-06-24.dahlia"
        }
      }
    );
    if (!piRes || (!piRes.ok && piRes.status !== 404)) {
      throw new Error(`Could not look up the payment intent ${paymentIntentId} for restock`);
    }
    if (piRes.status !== 404) {
      const pi = await piRes.json();
      if (pi && pi.id && pi.metadata && pi.metadata.yl_checkout_flow === "express") {
        targetSessionId = pi.id;
      }
    }
  }
  if (!targetSessionId) return { restocked: [], reason: "no-session" };
  await ensureSchema(env.STATE_DB);
  const out = await restockInventory(env.STATE_DB, targetSessionId);
  // A hold voided while still active gave its reservation back, so its
  // available count moved too (workers/state/inventory.js restockInventory).
  tellRegister(env, ctx, [
    ...out.restocked.map((h) => h.productId),
    ...(out.voided || []).filter((h) => h.was === "active").map((h) => h.productId)
  ]);
  return out;
}

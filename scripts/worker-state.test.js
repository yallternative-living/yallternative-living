/**
 * @fileoverview Unit test suite for the Cloudflare state layer in workers/state/:
 *   - gift-card-ledger.js  (Durable Object, SQLite storage)
 *   - webhook-events.js    (D1, exactly-once webhook claiming)
 *   - loyalty.js           (D1, append-only points ledger)
 *   - magic-link.js        (WebCrypto HMAC tokens + D1 single-use burn)
 *   - rate-limit.js        (binding path + Durable Object fallback)
 *   - stripe-orders.js     (Stripe lookup, sanitised)
 *   - migrations.js        (idempotent schema application)
 *
 * and the Worker routes that are built on them, driven through the real
 * entrypoint (workers/checkout.js): the router, /api/gift-card-balance,
 * /api/stripe-webhook, /api/order-status, /api/restock, the whole
 * buy-a-card-then-spend-it path, and the generated netlify.toml that fronts
 * them.
 *
 * No network and no wrangler. D1 and Durable Object SQLite are both emulated on
 * Node's built-in `node:sqlite`, exposing the same call shapes the real bindings
 * do (`prepare().bind().run()` with `meta.changes`; `storage.sql.exec()` with
 * `.toArray()`/`.rowsWritten`; `storage.transactionSync`; `storage.setAlarm`).
 * If the emulator and the real binding ever disagree, that is a bug in this
 * file -- the shapes are asserted against the documented D1/DO APIs.
 *
 * Run: node scripts/worker-state.test.js
 */

const path = require("path");
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");
const { signStripeWebhook, withFrozenNow } = require("./lib/worker-test-env.js");

const ROOT = path.join(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

async function throwsAsync(fn, expectedCode, label) {
  try {
    await fn();
    failed++;
    console.error(`  ✗ ${label} (expected a throw, but it resolved)`);
  } catch (err) {
    const code = err && (err.code || err.message);
    if (!expectedCode || String(code).includes(expectedCode)) {
      passed++;
    } else {
      failed++;
      console.error(`  ✗ ${label}\n      expected code "${expectedCode}"\n      got "${code}"`);
    }
  }
}

/* ==========================================================================
   D1 and Durable Object emulation lives in scripts/lib/d1-emulator.js -- the
   route tests in scripts/worker-checkout.test.js drive the same ledger through
   the same emulators, and one copy cannot drift from the other.
   ========================================================================== */

const { makeD1, makeDurableCtx, makeNamespace } = require("./lib/d1-emulator.js");

/* ==========================================================================
   1. GiftCardLedger -- issue, reserve, commit, release, restore, expiry
   ========================================================================== */

async function testGiftCardLedger() {
  console.log("\n1. GiftCardLedger (Durable Object, SQLite)");
  const mod = await import("../workers/state/gift-card-ledger.js");
  const { GiftCardLedger, LedgerError, giftCardLedger, normalizeCode, RESERVATION_TTL_MS } = mod;

  eq(normalizeCode(" yall-gift50 "), "YALL-GIFT50", "normalizeCode upper-cases and trims");
  await throwsAsync(
    async () => normalizeCode("NOT-A-CODE"),
    "invalid_code",
    "normalizeCode rejects a foreign code"
  );
  assert(
    new LedgerError("insufficient_balance").status === 409,
    "LedgerError carries an HTTP status"
  );

  // --- issue -------------------------------------------------------------
  let ctx = makeDurableCtx();
  let card = new GiftCardLedger(ctx, {});
  const issued = await card.issue({
    code: "YALL-GIFT50",
    initialCents: 5000,
    recipientEmail: "Recipient@Example.com",
    source: "checkout",
    stripePromoId: "promo_123"
  });
  eq(issued.balanceCents, 5000, "issue() sets the opening balance");
  eq(issued.recipientEmail, "recipient@example.com", "issue() lowercases the recipient email");
  eq(issued.alreadyIssued, false, "issue() reports a first issue");

  const replay = await card.issue({
    code: "yall-gift50",
    initialCents: 5000,
    stripePromoId: "promo_123"
  });
  eq(replay.alreadyIssued, true, "a byte-identical re-issue is an idempotent no-op");
  eq(replay.balanceCents, 5000, "the idempotent re-issue does not double the balance");

  await throwsAsync(
    () => card.issue({ code: "YALL-GIFT50", initialCents: 9900 }),
    "already_issued",
    "a code cannot be re-issued with different terms"
  );

  // --- reserve -----------------------------------------------------------
  const held = await card.reserve({ sessionId: "cs_test_A", cents: 2600 });
  eq(held.reservedCents, 2600, "reserve() holds the requested amount");
  eq(held.remainingCents, 2400, "reserve() deducts the hold from the spendable balance");
  assert(
    typeof held.reservationId === "string" && held.reservationId.length > 4,
    "reserve() returns a reservationId"
  );
  assert(ctx._alarm.at === held.expiresAt, "reserve() arms the expiry alarm");
  assert(
    held.expiresAt - Date.now() > RESERVATION_TTL_MS - 5000,
    "the reservation expires roughly 24h out (Stripe session max life)"
  );

  let snapshot = await card.getBalance();
  eq(snapshot.pendingCents, 2600, "the held amount shows as pending");
  eq(snapshot.spentCents, 0, "nothing is spent before commit");

  await throwsAsync(
    () => card.reserve({ sessionId: "cs_test_A", cents: 100 }),
    "reservation_exists",
    "a second reserve for the SAME session is refused (no stacking from a second tab)"
  );

  await throwsAsync(
    () => card.reserve({ sessionId: "cs_test_B", cents: 2500 }),
    "insufficient_balance",
    "two sessions cannot together exceed the balance"
  );
  eq((await card.getBalance()).balanceCents, 2400, "the refused reserve moved no money");

  const second = await card.reserve({ sessionId: "cs_test_B", cents: 2400 });
  eq(second.remainingCents, 0, "the rest of the card can still be reserved by another session");
  await throwsAsync(
    () => card.reserve({ sessionId: "cs_test_C", cents: 1 }),
    "insufficient_balance",
    "an empty card refuses even one more cent"
  );

  // --- negative balance is structurally impossible -----------------------
  let checkRejected = false;
  try {
    ctx.storage.sql.exec("UPDATE card SET balance_cents = -1 WHERE code = 'YALL-GIFT50'");
  } catch {
    checkRejected = true;
  }
  assert(checkRejected, "SQLite CHECK constraint refuses a negative balance even via raw SQL");
  eq((await card.getBalance()).balanceCents, 0, "the balance survived the rejected raw write");

  // --- commit ------------------------------------------------------------
  const committed = await card.commit({ sessionId: "cs_test_A" });
  eq(committed.alreadyCommitted, false, "commit() settles an active hold");
  const recommitted = await card.commit({ sessionId: "cs_test_A" });
  eq(recommitted.alreadyCommitted, true, "commit() is idempotent for a webhook redelivery");
  snapshot = await card.getBalance();
  eq(snapshot.spentCents, 2600, "committed funds move from pending to spent");
  eq(snapshot.pendingCents, 2400, "the other session's hold is untouched by the commit");

  // --- release -----------------------------------------------------------
  const released = await card.release({ sessionId: "cs_test_B", reason: "session_expired" });
  eq(released.released, true, "release() returns an abandoned hold");
  eq(released.remainingCents, 2400, "released funds are spendable again");
  eq(
    await card.release({ sessionId: "cs_test_B" }),
    { released: false, reason: "already_resolved" },
    "release() is idempotent"
  );
  eq(
    await card.release({ sessionId: "cs_test_A" }),
    { released: false, reason: "committed" },
    "release() never un-charges a committed order"
  );
  eq(
    await card.release({ sessionId: "cs_never_seen" }),
    { released: false, reason: "not_found" },
    "release() tolerates a session that never reserved (checkout.session.expired noise)"
  );

  // --- restore -----------------------------------------------------------
  const restored = await card.restore({ chargeId: "ch_refund_1", cents: 1000 });
  eq(restored.restored, true, "restore() credits a refund back to the card");
  eq(restored.balanceCents, 3400, "restore() adds to the spendable balance");
  const restoreReplay = await card.restore({ chargeId: "ch_refund_1", cents: 1000 });
  eq(restoreReplay.alreadyRestored, true, "restore() is idempotent per chargeId");
  eq(restoreReplay.balanceCents, 3400, "the replayed restore added nothing");
  const otherRefund = await card.restore({ chargeId: "ch_refund_2", cents: 500 });
  eq(otherRefund.balanceCents, 3900, "a different chargeId restores independently");

  // --- ledger + invariants ----------------------------------------------
  const history = await card.history();
  eq(
    history.ledger.map((row) => row.kind),
    ["issue", "reserve", "reserve", "commit", "release", "restore", "restore"],
    "every mutation appended one ledger row, in order, and nothing else did"
  );
  assert(
    history.ledger.every((row) => typeof row.kind === "string" && row.created_at > 0),
    "ledger rows carry a kind and a timestamp"
  );
  assert(
    history.ledger.some((row) => row.external_id === "ch_refund_1" && row.kind === "restore"),
    "the ledger records the external id behind each mutation"
  );
  const audited = await card.audit();
  eq(audited.ok, true, "balance re-derived from the append-only ledger matches the stored balance");
  eq(audited.derivedCents, audited.storedCents, "no drift between ledger and stored balance");

  const totals = await card.getBalance();
  eq(
    totals.initialCents + totals.restoredCents,
    totals.balanceCents + totals.pendingCents + totals.spentCents,
    "value is conserved: initial + restored == balance + pending + spent"
  );

  // --- commit below the hold ---------------------------------------------
  // The webhook settles against what Stripe actually discounted. A hold of
  // 1000 that Stripe only applied 600 of commits 600 and hands 400 straight
  // back; the invariant must hold throughout.
  {
    const before = await card.getBalance();
    await card.reserve({ sessionId: "cs_test_D", cents: 1000 });
    const partial = await card.commit({ sessionId: "cs_test_D", cents: 600 });
    eq(partial.committed, true, "commit(cents) below the hold still commits");
    eq(partial.cents, 600, "…for the amount Stripe applied");
    eq(partial.releasedCents, 400, "…and reports what went back");
    const after = await card.getBalance();
    eq(after.spentCents, before.spentCents + 600, "spent grows by the settled amount only");
    eq(
      after.balanceCents,
      before.balanceCents - 600,
      "the card is down by the settled amount only"
    );
    eq(after.pendingCents, before.pendingCents, "nothing of that hold is still pending");
    const again = await card.commit({ sessionId: "cs_test_D", cents: 600 });
    eq(again.alreadyCommitted, true, "a redelivered partial commit is a no-op");
    eq(again.releasedCents, 0, "…that releases nothing twice");
    eq((await card.audit()).ok, true, "the ledger reconciles after a partial commit");

    // More than the hold can never be settled: the hold is the ceiling.
    await card.reserve({ sessionId: "cs_test_E", cents: 300 });
    const over = await card.commit({ sessionId: "cs_test_E", cents: 900 });
    eq(over.cents, 300, "commit(cents) above the hold settles the hold, not the ask");
    eq(over.releasedCents, 0, "…and releases nothing");

    // Zero is a release wearing a commit's clothes.
    await card.reserve({ sessionId: "cs_test_F", cents: 200 });
    const midpoint = await card.getBalance();
    const none = await card.commit({ sessionId: "cs_test_F", cents: 0 });
    eq(none.committed, false, "commit(0) does not commit");
    eq(none.releasedCents, 200, "…it releases the whole hold");
    eq(
      (await card.getBalance()).balanceCents,
      midpoint.balanceCents + 200,
      "…and the money is spendable again"
    );
    eq(
      await card.release({ sessionId: "cs_test_F" }),
      { released: false, reason: "already_resolved" },
      "…leaving nothing for a later expiry to release"
    );
    eq((await card.audit()).ok, true, "the ledger reconciles after a zero commit");
  }

  // --- alarm expiry ------------------------------------------------------
  ctx = makeDurableCtx();
  card = new GiftCardLedger(ctx, {});
  await card.issue({ code: "YALL-EXPIRE1", initialCents: 4000 });
  await card.reserve({ sessionId: "cs_stale", cents: 3000 });
  eq((await card.getBalance()).balanceCents, 1000, "hold reduces the balance before expiry");
  ctx.storage.sql.exec("UPDATE reservations SET expires_at = ? WHERE session_id = 'cs_stale'", 1);
  const swept = await card.alarm();
  eq(swept.expired, 1, "the alarm expires a hold past its 24h life");
  eq((await card.getBalance()).balanceCents, 4000, "an expired hold returns the money");
  eq(ctx._alarm.at, null, "with nothing left to expire, the alarm is cleared");
  eq((await card.audit()).ok, true, "the ledger still reconciles after an expiry");

  // A reserve arriving after the deadline but before the alarm still sees a
  // correct balance, because reserve() sweeps first.
  await card.reserve({ sessionId: "cs_late", cents: 4000 });
  ctx.storage.sql.exec("UPDATE reservations SET expires_at = ? WHERE session_id = 'cs_late'", 1);
  const afterSweep = await card.reserve({ sessionId: "cs_next", cents: 4000 });
  eq(afterSweep.reservedCents, 4000, "reserve() sweeps stale holds before judging the balance");

  // --- fetch transport + client stub -------------------------------------
  const ns = makeNamespace(GiftCardLedger);
  const client = mod.giftCardLedger({ GIFT_CARD_LEDGER: ns }, "yall-stub01");
  eq(client.code, "YALL-STUB01", "the client normalises the code before idFromName");
  await client.issue({ initialCents: 2000 });
  const viaStub = await client.reserve({ sessionId: "cs_stub", cents: 500 });
  eq(viaStub.remainingCents, 1500, "the fetch transport round-trips a reserve");
  await throwsAsync(
    () => client.reserve({ sessionId: "cs_stub2", cents: 999999 }),
    "insufficient_balance",
    "the fetch transport re-throws refusals as LedgerError"
  );
  const sameObject = mod.giftCardLedger({ GIFT_CARD_LEDGER: ns }, " YALL-STUB01 ");
  eq(
    (await sameObject.getBalance()).balanceCents,
    1500,
    "a differently-cased code addresses the same Durable Object"
  );
  const unknown = await ns.get(ns.idFromName("YALL-STUB01")).fetch("https://x/dropTable", {
    method: "POST"
  });
  eq(unknown.status, 404, "the fetch dispatcher refuses any method not on the allowlist");

  // --- adversarial: void guards, stale pi_* cancel in reserve(), HTTP 400 on invalid_recipient ---
  eq(
    new LedgerError("invalid_recipient").status,
    400,
    "LedgerError('invalid_recipient') maps to HTTP 400"
  );
  eq(
    new LedgerError("already_voided").status,
    409,
    "LedgerError('already_voided') maps to HTTP 409"
  );

  // 1) HTTP 400 on invalid_recipient via fetch()
  {
    const badRecipientRes = await ns
      .get(ns.idFromName("YALL-STUB01"))
      .fetch("https://x/updateRecipientEmail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientEmail: "not-an-email" })
      });
    eq(badRecipientRes.status, 400, "updateRecipientEmail() returns HTTP 400 on invalid_recipient");
    const badRecipientBody = await badRecipientRes.json();
    eq(badRecipientBody.error, "invalid_recipient", "invalid_recipient error code is returned");
  }

  // 2) Hold release, alarm expiry, reserve(), and restore() after void()
  {
    const vCtx = makeDurableCtx();
    const vCard = new GiftCardLedger(vCtx, {});
    await vCard.issue({ code: "YALL-VOIDADV1", initialCents: 5000 });
    await vCard.reserve({ sessionId: "cs_hold_rel", cents: 2000 });
    await vCard.reserve({ sessionId: "cs_hold_exp", cents: 1000 });

    const voided = await vCard.void({ reason: "order_refunded", externalId: "ch_void_adv1" });
    eq(voided.balanceCents, 0, "void() zeroes spendable balance");
    eq(voided.voidedCents, 2000, "void() voids only the unheld spendable balance initially");
    eq(voided.spentOrPendingCents, 3000, "void() reports held cents in spentOrPendingCents");

    // Releasing an active hold on a voided card must not credit balance back
    const rel = await vCard.release({ sessionId: "cs_hold_rel", reason: "session_expired" });
    eq(rel.released, true, "release() still resolves the active hold on a voided card");
    eq(rel.remainingCents, 0, "release() on a voided card keeps remainingCents at 0");
    let snap = await vCard.getBalance();
    eq(snap.balanceCents, 0, "balanceCents stays 0 after releasing a hold on a voided card");
    eq(snap.pendingCents, 1000, "released hold is no longer pending");
    eq(snap.voidedCents, 4000, "voidedCents absorbs the released hold");
    eq((await vCard.audit()).ok, true, "audit() passes after hold release on a voided card");

    // Expiring an active hold via alarm() on a voided card must not credit balance back
    vCtx.storage.sql.exec(
      "UPDATE reservations SET expires_at = 1 WHERE session_id = 'cs_hold_exp'"
    );
    const alarmOut = await vCard.alarm();
    eq(alarmOut.expired, 1, "alarm() expires the stale hold on a voided card");
    snap = await vCard.getBalance();
    eq(snap.balanceCents, 0, "balanceCents stays 0 after alarm expiry on a voided card");
    eq(snap.pendingCents, 0, "expired hold is no longer pending");
    eq(snap.voidedCents, 5000, "voidedCents absorbs the expired hold");
    eq((await vCard.audit()).ok, true, "audit() passes after alarm expiry on a voided card");

    // reserve() on a voided card throws LedgerError('already_voided') with status 409
    let reserveErr = null;
    try {
      await vCard.reserve({ sessionId: "cs_after_void", cents: 100 });
    } catch (err) {
      reserveErr = err;
    }
    eq(
      reserveErr && reserveErr.code,
      "already_voided",
      "reserve() on a voided card throws already_voided"
    );
    eq(reserveErr && reserveErr.status, 409, "reserve() on a voided card carries HTTP status 409");

    // HTTP fetch() for reserve() on a voided card returns 409
    const reserveHttp = await vCard.fetch(
      new Request("https://x/reserve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "cs_after_void_http", cents: 100 })
      })
    );
    eq(reserveHttp.status, 409, "HTTP reserve() on a voided card returns 409");
    eq((await reserveHttp.json()).error, "already_voided", "HTTP reserve() returns already_voided");

    // restore() on a voided card returns restored:false, reason:'already_voided' without crediting
    const restoreOut = await vCard.restore({ chargeId: "ch_refund_after_void", cents: 2000 });
    eq(restoreOut.restored, false, "restore() on a voided card returns restored: false");
    eq(
      restoreOut.alreadyRestored,
      false,
      "restore() on a voided card returns alreadyRestored: false"
    );
    eq(
      restoreOut.reason,
      "already_voided",
      "restore() on a voided card returns reason: already_voided"
    );
    eq(restoreOut.balanceCents, 0, "restore() on a voided card leaves balanceCents at 0");
    eq((await vCard.getBalance()).balanceCents, 0, "stored balanceCents remains 0 after restore()");
    eq((await vCard.audit()).ok, true, "audit() passes after restore() on a voided card");
  }

  // 3) Partial commit() and zero commit() after void()
  {
    const pCtx = makeDurableCtx();
    const pCard = new GiftCardLedger(pCtx, {});
    await pCard.issue({ code: "YALL-VOIDPART1", initialCents: 5000 });
    await pCard.reserve({ sessionId: "cs_partial_void", cents: 3000 });
    await pCard.reserve({ sessionId: "cs_zero_void", cents: 1000 });
    await pCard.void({ reason: "dispute", externalId: "dp_void_1" });

    const partial = await pCard.commit({ sessionId: "cs_partial_void", cents: 1200 });
    eq(partial.committed, true, "partial commit() still settles the spent portion");
    eq(partial.cents, 1200, "partial commit() records spent cents");
    eq(partial.releasedCents, 1800, "partial commit() reports unspent cents");
    let snap = await pCard.getBalance();
    eq(snap.balanceCents, 0, "partial commit() on a voided card returns no cents to balanceCents");
    eq(snap.spentCents, 1200, "partial commit() moves spent cents to spentCents");
    eq(snap.voidedCents, 2800, "voidedCents absorbs unspent partial-commit cents (1000 + 1800)");
    eq((await pCard.audit()).ok, true, "audit() passes after partial commit() on a voided card");

    const zero = await pCard.commit({ sessionId: "cs_zero_void", cents: 0 });
    eq(zero.committed, false, "zero commit() on a voided card does not commit");
    snap = await pCard.getBalance();
    eq(snap.balanceCents, 0, "zero commit() on a voided card leaves balanceCents at 0");
    eq(snap.pendingCents, 0, "zero commit() resolves the active hold");
    eq(snap.voidedCents, 3800, "voidedCents absorbs zero-commit hold (2800 + 1000)");
    eq((await pCard.audit()).ok, true, "audit() passes after zero commit() on a voided card");
  }

  // 4) Stale pi_* hold expiry inside reserve() cancels PaymentIntent or defers expiry by 1h
  {
    const origFetch = global.fetch;
    const cancelCalls = [];
    let cancelStatus = 200;
    global.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/v1/payment_intents/") && u.endsWith("/cancel") && init.method === "POST") {
        cancelCalls.push(u);
        return new Response(
          JSON.stringify(
            cancelStatus === 200
              ? { id: "pi_stale", status: "canceled" }
              : { error: { message: "boom" } }
          ),
          { status: cancelStatus, headers: { "Content-Type": "application/json" } }
        );
      }
      return origFetch(url, init);
    };
    try {
      // 4a) Cancel succeeds -> stale pi_* expires and new reserve() succeeds
      const sCtx = makeDurableCtx();
      const sCard = new GiftCardLedger(sCtx, { STRIPE_SECRET_KEY: "sk_test_pi_cancel" });
      await sCard.issue({ code: "YALL-PICANCEL1", initialCents: 3000 });
      await sCard.reserve({ sessionId: "pi_stale_ok_1", cents: 3000 });
      sCtx.storage.sql.exec(
        "UPDATE reservations SET expires_at = 1 WHERE session_id = 'pi_stale_ok_1'"
      );

      cancelStatus = 200;
      const nextHold = await sCard.reserve({ sessionId: "cs_after_pi_ok", cents: 3000 });
      eq(
        cancelCalls.length,
        1,
        "reserve() calls cancelPaymentIntent() before expiring a stale pi_* hold"
      );
      assert(
        Boolean(
          cancelCalls[0] && cancelCalls[0].includes("/v1/payment_intents/pi_stale_ok_1/cancel")
        ),
        "reserve() cancels the exact stale pi_* PaymentIntent"
      );
      eq(nextHold.reservedCents, 3000, "reserve() succeeds after stale pi_* cancellation succeeds");
      eq((await sCard.audit()).ok, true, "audit() passes after stale pi_* expiry in reserve()");

      // 4b) Cancel fails -> stale pi_* expiry deferred by 1h and reserve() cannot steal funds
      const fCtx = makeDurableCtx();
      const fCard = new GiftCardLedger(fCtx, { STRIPE_SECRET_KEY: "sk_test_pi_cancel" });
      await fCard.issue({ code: "YALL-PICANCEL2", initialCents: 3000 });
      await fCard.reserve({ sessionId: "pi_stale_fail_1", cents: 3000 });
      fCtx.storage.sql.exec(
        "UPDATE reservations SET expires_at = 1 WHERE session_id = 'pi_stale_fail_1'"
      );

      cancelStatus = 500;
      const beforeFail = Date.now();
      await throwsAsync(
        () => fCard.reserve({ sessionId: "cs_after_pi_fail", cents: 3000 }),
        "insufficient_balance",
        "reserve() refuses when stale pi_* cancelPaymentIntent() fails and hold is deferred"
      );
      eq(
        cancelCalls.length,
        2,
        "reserve() attempted cancelPaymentIntent() on the failing stale pi_* hold"
      );
      const deferredRow = fCtx.storage.sql
        .exec("SELECT state, expires_at FROM reservations WHERE session_id = 'pi_stale_fail_1'")
        .toArray()[0];
      eq(deferredRow.state, "active", "failed cancel leaves stale pi_* hold active");
      assert(
        deferredRow.expires_at >= beforeFail + 55 * 60 * 1000,
        "failed cancel defers stale pi_* hold expiry by ~1 hour"
      );
      eq((await fCard.audit()).ok, true, "audit() passes after deferred pi_* expiry in reserve()");
    } finally {
      global.fetch = origFetch;
    }
  }

  /* 5) GiftCardLedger.extend(): default 14d TTL, 30d cap, monotonic expiry,
        alarm rescheduling, no-op on missing/non-active holds, and RPC wrapper */
  {
    const extCtx = makeDurableCtx();
    const extCard = new GiftCardLedger(extCtx, {});
    await extCard.issue({ code: "YALL-EXTEND01", initialCents: 6000 });

    await throwsAsync(
      () => extCard.extend({}),
      "invalid_session",
      "extend() rejects missing sessionId"
    );

    const missing = await extCard.extend({ sessionId: "cs_missing_ext" });
    eq(missing, { extended: false, reason: "not_found" }, "extend() returns not_found when absent");

    const DAY_MS = 24 * 60 * 60 * 1000;
    const t0 = 1_750_000_000_000;
    await withFrozenNow(t0, async () => {
      await extCard.reserve({ sessionId: "cs_ext_active", cents: 2000 });
      const initialAlarm = extCtx._alarm.at;
      const setsBefore = extCtx._alarm.sets;

      // Default 14-day TTL when ttlMs is omitted
      const defaultRes = await extCard.extend({ sessionId: "cs_ext_active" });
      eq(defaultRes.extended, true, "extend() extends an active hold with default TTL");
      eq(defaultRes.cents, 2000, "extend() reports the held cents");
      eq(defaultRes.expiresAt, t0 + 14 * DAY_MS, "extend() defaults to a 14-day TTL");
      assert(extCtx._alarm.sets > setsBefore, "extend() reschedules the DO alarm");
      eq(extCtx._alarm.at, t0 + 14 * DAY_MS, "extend() moves the alarm to the extended expiry");
      assert(extCtx._alarm.at > initialAlarm, "extended alarm is later than the 24h hold alarm");

      // Monotonicity: a shorter TTL must not shrink an existing longer expiry
      const shorterRes = await extCard.extend({
        sessionId: "cs_ext_active",
        ttlMs: 2 * DAY_MS
      });
      eq(shorterRes.extended, true, "extend() succeeds monotonically for shorter ttlMs");
      eq(
        shorterRes.expiresAt,
        t0 + 14 * DAY_MS,
        "extend() never shortens an existing longer expiry"
      );

      // 30-day cap: ttlMs > 30 days is clamped to 30 days
      const cappedRes = await extCard.extend({
        sessionId: "cs_ext_active",
        ttlMs: 90 * DAY_MS
      });
      eq(cappedRes.extended, true, "extend() clamps oversized ttlMs");
      eq(cappedRes.expiresAt, t0 + 30 * DAY_MS, "extend() caps ttlMs at 30 days");
      eq(extCtx._alarm.at, t0 + 30 * DAY_MS, "alarm updates to the 30-day capped expiry");

      // Non-active holds (committed and released) return extended: false with row.state
      await extCard.commit({ sessionId: "cs_ext_active", spentCents: 2000 });
      const committedRes = await extCard.extend({ sessionId: "cs_ext_active" });
      eq(
        committedRes,
        { extended: false, reason: "committed" },
        "extend() is a no-op on a committed reservation"
      );

      await extCard.reserve({ sessionId: "cs_ext_released", cents: 1000 });
      await extCard.release({ sessionId: "cs_ext_released", reason: "test_release" });
      const releasedRes = await extCard.extend({ sessionId: "cs_ext_released" });
      eq(
        releasedRes,
        { extended: false, reason: "released" },
        "extend() is a no-op on a released reservation"
      );
    });
    eq((await extCard.audit()).ok, true, "audit() passes after extend() lifecycle");

    // RPC client wrapper: giftCardLedger(env, code).extend(...)
    const rpcEnv = { GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger) };
    const rpcCard = giftCardLedger(rpcEnv, "YALL-EXTRPC01");
    await rpcCard.issue({ initialCents: 4000 });
    await withFrozenNow(t0, async () => {
      await rpcCard.reserve({ sessionId: "cs_rpc_ext", cents: 1500 });
      const rpcRes = await rpcCard.extend({ sessionId: "cs_rpc_ext", ttlMs: 14 * DAY_MS });
      eq(rpcRes.extended, true, "giftCardLedger().extend() RPC wrapper extends active hold");
      eq(rpcRes.expiresAt, t0 + 14 * DAY_MS, "RPC extend() returns the extended expiresAt");
      eq(rpcRes.cents, 1500, "RPC extend() returns the reserved cents");
    });
    eq((await rpcCard.audit()).ok, true, "RPC extend() preserves ledger audit integrity");
  }
}

/* ==========================================================================
   2. webhook-events -- exactly-once claiming
   ========================================================================== */

async function testWebhookEvents(makeDb) {
  console.log("\n2. webhook-events (D1 exactly-once claim)");
  const { claimEvent, markEventDone, releaseEvent, getEvent, sweepOldEvents } =
    await import("../workers/state/webhook-events.js");
  const db = await makeDb();

  const first = await claimEvent(db, "evt_1", "checkout.session.completed");
  const second = await claimEvent(db, "evt_1", "checkout.session.completed");
  eq(first, true, "the first delivery claims the event");
  eq(second, false, "a redelivery of the same event id is refused");

  const claims = await Promise.all([
    claimEvent(db, "evt_race", "charge.refunded"),
    claimEvent(db, "evt_race", "charge.refunded"),
    claimEvent(db, "evt_race", "charge.refunded")
  ]);
  eq(claims.filter(Boolean).length, 1, "three simultaneous deliveries produce exactly one claim");

  eq(await markEventDone(db, "evt_1"), true, "markEventDone closes a processing claim");
  eq(await markEventDone(db, "evt_1"), false, "markEventDone is a no-op the second time");
  eq((await getEvent(db, "evt_1")).status, "done", "the row records the done status");
  eq(await claimEvent(db, "evt_1", "x"), false, "a finished event can never be re-claimed");

  eq(await claimEvent(db, "evt_fail", "charge.refunded"), true, "a failing handler claims first");
  eq(await releaseEvent(db, "evt_fail"), true, "releaseEvent gives a failed claim back");
  eq(await claimEvent(db, "evt_fail", "charge.refunded"), true, "Stripe's retry can then re-claim");
  eq(await releaseEvent(db, "evt_1"), false, "releaseEvent will not un-finish a done event");

  // A claim nobody finished and nobody released (D1 failed under the release,
  // or the isolate died): it must not swallow the provider's retries for the
  // thirty days until the sweep.
  const { STALE_CLAIM_MS } = await import("../workers/state/webhook-events.js");
  assert(
    Number.isFinite(STALE_CLAIM_MS) && STALE_CLAIM_MS >= 60 * 1000,
    "STALE_CLAIM_MS is a real window, longer than any live handler"
  );
  const t0 = 1_800_000_000_000;
  eq(await claimEvent(db, "evt_stranded", "checkout.session.completed", t0), true, "claimed");
  eq(
    await claimEvent(db, "evt_stranded", "checkout.session.completed", t0 + STALE_CLAIM_MS),
    false,
    "a redelivery inside the window still loses to the delivery that may be running"
  );
  const retries = await Promise.all([
    claimEvent(db, "evt_stranded", "checkout.session.completed", t0 + STALE_CLAIM_MS + 1),
    claimEvent(db, "evt_stranded", "checkout.session.completed", t0 + STALE_CLAIM_MS + 1)
  ]);
  eq(
    retries.filter(Boolean).length,
    1,
    "past the window exactly one redelivery takes the abandoned claim over"
  );
  eq(
    (await getEvent(db, "evt_stranded")).claimed_at,
    t0 + STALE_CLAIM_MS + 1,
    "...and the take-over restarts the window"
  );
  eq(await markEventDone(db, "evt_stranded", t0 + STALE_CLAIM_MS + 2), true, "it then finishes");
  eq(
    await claimEvent(db, "evt_stranded", "checkout.session.completed", t0 + 10 * STALE_CLAIM_MS),
    false,
    "a DONE event is never taken over, however old"
  );

  const now = Date.now();
  await claimEvent(db, "evt_old", "old", now - 40 * 24 * 60 * 60 * 1000);
  eq(await sweepOldEvents(db, 30, now), 1, "the cron sweep drops rows past the retention window");
  eq(await getEvent(db, "evt_old"), null, "the swept row is gone");
  assert((await getEvent(db, "evt_1")) !== null, "the sweep left recent rows alone");

  await throwsAsync(
    () => claimEvent(db, "evt bad id!", "x"),
    "Stripe-style id",
    "claimEvent rejects a malformed event id"
  );
}

/* ==========================================================================
   3. loyalty -- append-only points ledger
   ========================================================================== */

async function testLoyalty(makeDb) {
  console.log("\n3. loyalty (D1 append-only points ledger)");
  const { credit, debit, balance, statement, normalizeEmail } =
    await import("../workers/state/loyalty.js");
  const db = await makeDb();

  eq(normalizeEmail("  Shopper@Example.COM "), "shopper@example.com", "emails are normalised");
  await throwsAsync(
    async () => normalizeEmail("not-an-email"),
    "valid address",
    "an invalid email is refused before it can key a ledger row"
  );

  const email = "Shopper@Example.com";
  eq(await balance(db, email), 0, "an unknown customer has no points");

  const credited = await credit(db, { email, points: 120, orderId: "cs_order_00000001" });
  eq(credited.credited, true, "credit() awards points for an order");
  eq(credited.balance, 120, "the balance reflects the credit");

  const dupe = await credit(db, {
    email: "SHOPPER@example.com",
    points: 120,
    orderId: "cs_order_00000001"
  });
  eq(dupe.credited, false, "a redelivered order webhook does not pay out twice");
  eq(dupe.duplicate, true, "the duplicate is reported as such");
  eq(dupe.balance, 120, "the balance is unchanged by the duplicate");

  await credit(db, { email, points: 380, orderId: "cs_order_2", reason: "order" });
  eq(await balance(db, email), 500, "credits accumulate");

  const overdraw = await debit(db, {
    email,
    points: 501,
    reason: "redemption",
    refId: "YALL-PTS-AAAAAA"
  });
  eq(overdraw.ok, false, "a debit larger than the balance is refused");
  eq(overdraw.reason, "insufficient", "the refusal says why");
  eq(await balance(db, email), 500, "the refused debit wrote nothing");

  const spend = await debit(db, {
    email,
    points: 500,
    reason: "redemption",
    refId: "YALL-PTS-BBBBBB"
  });
  eq(spend.ok, true, "a debit within the balance succeeds");
  eq(spend.balance, 0, "the balance drops to zero");

  const replay = await debit(db, {
    email,
    points: 500,
    reason: "redemption",
    refId: "YALL-PTS-BBBBBB"
  });
  eq(replay.ok, false, "a repeated redemption reference is refused");
  eq(replay.reason, "duplicate", "the repeat is reported as a duplicate, not as insufficient");

  await credit(db, { email, points: 200, orderId: "cs_order_3" });
  const races = await Promise.all([
    debit(db, { email, points: 200, reason: "redemption", refId: "ref_race_1" }),
    debit(db, { email, points: 200, reason: "redemption", refId: "ref_race_2" })
  ]);
  eq(races.filter((r) => r.ok).length, 1, "two racing redemptions of the whole balance: one wins");
  eq(await balance(db, email), 0, "the balance never goes negative");

  const stmt = await statement(db, email);
  eq(stmt.balance, 0, "statement() reports the balance");
  eq(stmt.entries.length, 5, "statement() lists every credit and debit, append-only");
  assert(
    stmt.entries.every((row) => row.created_at > 0),
    "every ledger row carries a timestamp"
  );

  const other = await credit(db, { email: "other@example.com", points: 50, orderId: "cs_order_9" });
  eq(other.balance, 50, "ledgers are isolated per email");
  eq(await balance(db, email), 0, "another customer's credit did not leak in");
}

/* ==========================================================================
   4. magic-link -- HMAC tokens and single-use burn
   ========================================================================== */

async function testMagicLink(makeDb) {
  console.log("\n4. magic-link (WebCrypto HMAC + single-use burn)");
  const { signToken, verifyToken, burnToken, sweepBurnedTokens } =
    await import("../workers/state/magic-link.js");
  const db = await makeDb();
  const secret = "test-secret-value-at-least-16-chars";

  const minted = await signToken(secret, {
    email: "Shopper@Example.com",
    purpose: "points",
    ttlSeconds: 900
  });
  assert(minted.token.startsWith("v1."), "the token is version-prefixed");
  eq(minted.token.split(".").length, 3, "the token has three dot-separated parts");
  assert(!/[+/=]/.test(minted.token), "the token is base64url, safe in a URL");
  eq(minted.email, "shopper@example.com", "the signed email is normalised");

  const ok = await verifyToken(secret, minted.token);
  eq(ok.valid, true, "a fresh token verifies");
  eq(ok.email, "shopper@example.com", "verification returns the email claim");
  eq(ok.purpose, "points", "verification returns the purpose claim");
  eq(ok.tokenId, minted.tokenId, "verification returns the jti used for burning");

  eq(
    (await verifyToken("a-completely-different-secret-x", minted.token)).reason,
    "bad_signature",
    "a token signed with another secret is rejected"
  );

  const parts = minted.token.split(".");
  const tamperedPayload = await signToken(secret, {
    email: "attacker@evil.test",
    purpose: "points"
  });
  eq(
    (await verifyToken(secret, `${parts[0]}.${tamperedPayload.token.split(".")[1]}.${parts[2]}`))
      .reason,
    "bad_signature",
    "swapping the payload under a valid signature is rejected"
  );
  eq(
    (await verifyToken(secret, `${parts[0]}.${parts[1]}.${"A".repeat(parts[2].length)}`)).reason,
    "bad_signature",
    "a forged signature of the right length is rejected"
  );
  eq(
    (await verifyToken(secret, "garbage")).reason,
    "malformed",
    "garbage is rejected as malformed"
  );
  eq((await verifyToken(secret, "")).reason, "malformed", "an empty token is malformed");
  eq(
    (await verifyToken(secret, `v2.${parts[1]}.${parts[2]}`)).reason,
    "malformed",
    "an unknown version prefix is refused"
  );

  eq(
    (await verifyToken(secret, minted.token, { purpose: "order-status" })).reason,
    "wrong_purpose",
    "a points token cannot be replayed against the order-status endpoint"
  );

  const expiring = await signToken(secret, {
    email: "shopper@example.com",
    purpose: "points",
    ttlSeconds: 60,
    now: Date.now() - 120 * 1000
  });
  eq((await verifyToken(secret, expiring.token)).reason, "expired", "an expired token is rejected");
  eq(
    (await verifyToken(secret, expiring.token, { now: Date.now() - 119 * 1000 })).valid,
    true,
    "the same token was valid inside its window"
  );

  eq(await burnToken(db, minted.tokenId, minted.expiresAt), true, "the first use burns the token");
  eq(await burnToken(db, minted.tokenId, minted.expiresAt), false, "a replayed token is refused");
  eq(await burnToken(db, "not-hex!", 0), false, "a malformed token id cannot poison the table");

  const nowMs = Date.now();
  await burnToken(db, "abcdef0123456789", Math.floor(nowMs / 1000) - 10, nowMs);
  eq(await sweepBurnedTokens(db, nowMs), 1, "the sweep drops burns whose tokens already expired");
  assert(
    (await db.prepare("SELECT COUNT(*) AS n FROM burned_tokens").first()).n === 1,
    "the sweep kept the burn that is still inside its token's lifetime"
  );
}

/* ==========================================================================
   5. rate-limit -- binding path and Durable Object fallback
   ========================================================================== */

async function testRateLimit() {
  console.log("\n5. rate-limit (binding + Durable Object fallback)");
  const { checkRateLimit, RateLimitCounter } = await import("../workers/state/rate-limit.js");

  const calls = [];
  const bindingEnv = {
    RATE_LIMITER: {
      limit: async (args) => {
        calls.push(args.key);
        return { success: calls.length <= 2 };
      }
    }
  };
  eq(
    await checkRateLimit(bindingEnv, "1.2.3.4", { limit: 5, period: 60 }),
    { success: true, source: "binding" },
    "the Rate Limiting binding is used when present"
  );
  await checkRateLimit(bindingEnv, "1.2.3.4", { limit: 5, period: 60 });
  eq(
    (await checkRateLimit(bindingEnv, "1.2.3.4", { limit: 5, period: 60 })).success,
    false,
    "a refusal from the binding is passed through"
  );
  eq(calls[0], "1.2.3.4", "the key is forwarded to the binding verbatim");

  const doEnv = { RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter) };
  const outcomes = [];
  await withFrozenNow(1_700_000_000_000, async () => {
    for (let i = 0; i < 4; i++) {
      outcomes.push(await checkRateLimit(doEnv, "9.9.9.9", { limit: 3, period: 60 }));
    }
    eq(
      outcomes.map((o) => o.success),
      [true, true, true, false],
      "the Durable Object fallback counts exactly and refuses over the limit"
    );
    eq(outcomes[0].source, "durable-object", "the fallback reports its source");
    eq(outcomes[2].remaining, 0, "remaining reaches zero on the last allowed request");
    eq(
      (await checkRateLimit(doEnv, "8.8.8.8", { limit: 3, period: 60 })).success,
      true,
      "a different key gets its own counter"
    );
  });

  const counterCtx = makeDurableCtx();
  const counter = new RateLimitCounter(counterCtx, {});
  const base = 1_700_000_000_000;
  await counter.check({ limit: 2, period: 60, now: base });
  const secondHit = await counter.check({ limit: 2, period: 60, now: base + 1000 });
  eq(secondHit.success, true, "two hits inside one window are allowed");
  eq(
    (await counter.check({ limit: 2, period: 60, now: base + 2000 })).success,
    false,
    "the third is refused"
  );
  const nextWindow = await counter.check({ limit: 2, period: 60, now: base + 61000 });
  eq(nextWindow.success, true, "the counter resets in the next fixed window");
  eq(nextWindow.remaining, 1, "the new window starts from one hit");
  assert(counterCtx._alarm.sets > 0, "the counter arms an alarm so idle keys evict themselves");

  // RateLimitCounter.alarm(): deletes expired windows, keeps active windows,
  // and calls storage.deleteAll() only when zero windows remain.
  {
    const alarmCtx = makeDurableCtx();
    let deleteAllCalls = 0;
    const origDeleteAll = alarmCtx.storage.deleteAll.bind(alarmCtx.storage);
    alarmCtx.storage.deleteAll = async () => {
      deleteAllCalls++;
      return origDeleteAll();
    };
    const alarmCounter = new RateLimitCounter(alarmCtx, {});
    const windowBase = 1_700_000_040_000; // exact 60s boundary (divisible by 60_000)

    // Seed an expired window and an active/future window in SQLite storage
    alarmCtx.storage.sql.exec(
      "INSERT INTO windows (window_start, hits) VALUES (?, 2), (?, 1)",
      windowBase - 60_000,
      windowBase
    );

    await withFrozenNow(windowBase, async () => {
      await alarmCounter.alarm();
    });
    const remainingRows = alarmCtx.storage.sql
      .exec("SELECT window_start, hits FROM windows ORDER BY window_start")
      .toArray();
    eq(
      remainingRows,
      [{ window_start: windowBase, hits: 1 }],
      "RateLimitCounter.alarm() deletes expired windows while preserving active windows"
    );
    eq(
      deleteAllCalls,
      0,
      "RateLimitCounter.alarm() does NOT call deleteAll() while active windows remain"
    );

    // Advance past the remaining window: alarm deletes it and evicts storage via deleteAll()
    await withFrozenNow(windowBase + 60_000, async () => {
      await alarmCounter.alarm();
    });
    const afterAllExpired = alarmCtx.storage.sql
      .exec("SELECT COUNT(*) AS n FROM windows")
      .toArray()[0].n;
    eq(afterAllExpired, 0, "RateLimitCounter.alarm() removes all expired windows");
    eq(deleteAllCalls, 1, "RateLimitCounter.alarm() calls deleteAll() when zero windows remain");
  }

  eq(
    await checkRateLimit({}, "1.1.1.1", { limit: 1, period: 60 }),
    { success: true, source: "none" },
    "with no backend configured the limiter fails open and says so"
  );
  eq(
    (await checkRateLimit({}, "1.1.1.1", { limit: 1, period: 60, failOpen: false })).success,
    false,
    "failOpen:false turns a missing backend into a refusal"
  );
  await throwsAsync(
    () => checkRateLimit({}, "1.1.1.1", { limit: 0, period: 60 }),
    "positive integer",
    "a nonsensical limit is a programming error, not a silent allow"
  );
}

/* ==========================================================================
   6. stripe-orders -- sanitised lookup against a mocked Stripe
   ========================================================================== */

async function testStripeOrders(makeDb) {
  console.log("\n6. stripe-orders (mocked Stripe lookup)");
  const { lookupOrder } = await import("../workers/state/stripe-orders.js");
  const { recordOrderRow } = await import("../workers/state/orders.js");

  const session = {
    id: "cs_test_realorder",
    status: "complete",
    payment_status: "paid",
    amount_total: 4297,
    currency: "usd",
    created: 1_756_000_000,
    customer_details: {
      email: "Buyer@Example.com",
      phone: "+15125550123",
      address: { line1: "12 Secret Ln", city: "Austin", state: "TX", postal_code: "78704" }
    },
    collected_information: {
      shipping_details: {
        name: "Buyer Person",
        address: {
          line1: "12 Secret Ln",
          city: "Austin",
          state: "TX",
          postal_code: "78704",
          country: "US"
        }
      }
    },
    line_items: {
      data: [
        { description: "Frankincense Salve", quantity: 2 },
        { description: "Miracle Balm", quantity: 1 }
      ]
    },
    payment_intent: {
      id: "pi_123",
      metadata: {
        fulfillment_status: "shipped",
        tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400",
        shipped_at: "2026-08-28",
        gift_card_redeemed_code: "YALL-GIFT50"
      }
    }
  };

  let requested = null;
  const fetchImpl = async (url) => {
    requested = url;
    return { ok: true, status: 200, json: async () => session };
  };
  const env = { STRIPE_SECRET_KEY: "sk_test_x" };

  const found = await lookupOrder(env, {
    sessionId: "cs_test_realorder",
    email: "  buyer@EXAMPLE.com ",
    fetchImpl
  });
  eq(found.found, true, "a matching email returns the order");
  assert(requested.includes("expand[]=line_items"), "line_items are expanded in one request");
  assert(requested.includes("expand[]=payment_intent"), "the PaymentIntent is expanded too");
  eq(found.paymentStatus, "paid", "payment_status is surfaced");
  eq(found.status, "complete", "session status is surfaced");
  eq(found.amountTotalCents, 4297, "the order total is surfaced");
  eq(
    found.items,
    [
      { name: "Frankincense Salve", quantity: 2 },
      { name: "Miracle Balm", quantity: 1 }
    ],
    "line items come back as name and quantity only"
  );
  eq(
    found.shipTo,
    { city: "Austin", state: "TX", country: "US" },
    "only city/state/country ship out"
  );
  eq(found.fulfilment.status, "shipped", "fulfillment_status is read from PaymentIntent metadata");
  eq(found.fulfilment.shippedAt, "2026-08-28", "shipped_at is read from PaymentIntent metadata");
  assert(found.fulfilment.trackingUrl.startsWith("https://"), "the tracking URL is passed through");
  assert(
    requested.includes("expand[]=payment_intent.latest_charge"),
    "the charge is expanded for its refund state"
  );
  eq(found.delivery, "ship", "an order with a shipping address is a parcel");
  eq(found.pickupMarket, null, "a parcel names no pick-up market");
  eq(found.refund, "", "an order with no charge on file reports no refund");

  /* How the order reaches its buyer, and whether the money went back: the
     status page's words depend on both (it used to tell a refunded customer
     and a market pick-up alike "Paid, being packed"). */
  const variant = async (changes) =>
    lookupOrder(env, {
      sessionId: "cs_test_realorder",
      email: "buyer@example.com",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ...session, ...changes })
      })
    });
  const pickup = await variant({
    metadata: { pickup_market: "  Merry Little Market (Taylors, SC)  " },
    collected_information: null,
    shipping_details: null
  });
  eq(pickup.found, true, "the pick-up variant is found");
  eq(pickup.delivery, "pickup", "a recorded pick-up market makes it a pick-up");
  eq(pickup.pickupMarket, "Merry Little Market (Taylors, SC)", "the market is named, trimmed");
  const digital = await variant({
    metadata: {},
    collected_information: null,
    shipping_details: null,
    total_details: { amount_shipping: 0 }
  });
  eq(digital.delivery, "digital", "no address and no shipping charge is a digital order");
  eq(digital.pickupMarket, null, "a digital order names no market");
  const refunded = await variant({
    payment_intent: { id: "pi_123", metadata: {}, latest_charge: { refunded: true } }
  });
  eq(refunded.refund, "full", "a fully refunded charge reads full");
  const partial = await variant({
    payment_intent: {
      id: "pi_123",
      metadata: {},
      latest_charge: { refunded: false, amount_refunded: 500 }
    }
  });
  eq(partial.refund, "partial", "a part-refunded charge reads partial");
  const unexpanded = await variant({ payment_intent: { id: "pi_123", latest_charge: "ch_1" } });
  eq(unexpanded.refund, "", "an unexpanded charge id is not mistaken for a refund");
  eq(unexpanded.disputed, false, "...nor for a dispute");
  eq(found.disputed, false, "an order with no charge on file is not disputed");
  const disputed = await variant({
    payment_intent: {
      id: "pi_123",
      metadata: {},
      latest_charge: { refunded: false, disputed: true }
    }
  });
  eq(disputed.disputed, true, "a charge the card issuer is disputing reads disputed");

  const serialised = JSON.stringify(found);
  assert(!serialised.includes("Secret Ln"), "the street address is never returned");
  assert(!serialised.includes("78704"), "the postal code is never returned");
  assert(!serialised.includes("5125550123"), "the phone number is never returned");
  assert(!serialised.includes("YALL-GIFT50"), "unrelated metadata (a gift-card code) never leaks");
  assert(!serialised.includes("pi_123"), "internal Stripe object ids never leak");

  const mismatch = await lookupOrder(env, {
    sessionId: "cs_test_realorder",
    email: "stranger@example.com",
    fetchImpl
  });
  eq(mismatch, { found: false, error: "not_found" }, "a wrong email gets nothing back");
  eq(
    JSON.stringify(mismatch),
    JSON.stringify(
      await lookupOrder(env, {
        sessionId: "cs_test_missing00",
        email: "buyer@example.com",
        fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({ error: {} }) })
      })
    ),
    "a wrong email is indistinguishable from a missing session (no enumeration oracle)"
  );

  eq(
    await lookupOrder(env, { sessionId: "YL-1234", email: "buyer@example.com", fetchImpl }),
    { found: false, error: "not_found" },
    "a non-Stripe order reference never reaches Stripe"
  );
  eq(
    await lookupOrder(env, { sessionId: "cs_test_realorder", email: "", fetchImpl }),
    { found: false, error: "not_found" },
    "a missing email never reaches Stripe"
  );

  const legacy = {
    ...session,
    collected_information: undefined,
    shipping_details: { address: { city: "Lockhart", state: "TX", country: "US" } },
    payment_intent: { metadata: { tracking_url: "javascript:alert(1)" } }
  };
  const legacyResult = await lookupOrder(env, {
    sessionId: "cs_test_realorder",
    email: "buyer@example.com",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => legacy })
  });
  eq(legacyResult.shipTo.city, "Lockhart", "the legacy shipping_details field is still read");
  eq(legacyResult.fulfilment.trackingUrl, null, "a javascript: tracking URL is dropped");
  eq(
    legacyResult.fulfilment.status,
    "processing",
    "a missing fulfillment_status defaults to processing"
  );

  await throwsAsync(
    () =>
      lookupOrder(env, {
        sessionId: "cs_test_realorder",
        email: "buyer@example.com",
        fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
      }),
    "503",
    "a Stripe outage throws rather than reporting the order as missing"
  );
  await throwsAsync(
    () =>
      lookupOrder({}, { sessionId: "cs_test_realorder", email: "buyer@example.com", fetchImpl }),
    "STRIPE_SECRET_KEY",
    "a missing Stripe key is a loud configuration error"
  );

  // --- short 8-character order numbers resolved through D1 `orders` --------
  const db = await makeDb();
  const dbEnv = { STRIPE_SECRET_KEY: "sk_test_x", STATE_DB: db };
  await recordOrderRow(db, {
    sessionId: "cs_test_realorder",
    email: "buyer@example.com",
    created: 1_756_000_000_000,
    amountTotal: 4297,
    items: []
  });

  // Missing STATE_DB returns the same indistinguishable not_found without hitting Stripe.
  let stripeCalled = false;
  const noDbShort = await lookupOrder(env, {
    sessionId: "#EALORDER",
    email: "buyer@example.com",
    fetchImpl: async () => {
      stripeCalled = true;
      return { ok: true, status: 200, json: async () => session };
    }
  });
  eq(
    noDbShort,
    { found: false, error: "not_found" },
    "short order number without STATE_DB returns not_found"
  );
  eq(stripeCalled, false, "...and never calls Stripe");

  // Short order number with leading # resolves via D1 and fetches Stripe session.
  let resolvedUrl = null;
  const shortFound = await lookupOrder(dbEnv, {
    sessionId: "#EALORDER",
    email: "Buyer@Example.com",
    fetchImpl: async (url) => {
      resolvedUrl = url;
      return { ok: true, status: 200, json: async () => session };
    }
  });
  eq(shortFound.found, true, "short order number (#EALORDER) resolves through D1 and Stripe");
  eq(shortFound.sessionId, "cs_test_realorder", "...returning the full Stripe sessionId");
  assert(
    resolvedUrl && resolvedUrl.includes("/checkout/sessions/cs_test_realorder"),
    "...and fetched the resolved full session from Stripe"
  );

  // Case-insensitive match without leading #.
  const lowerShort = await lookupOrder(dbEnv, {
    sessionId: "  ealorder  ",
    email: "buyer@example.com",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => session })
  });
  eq(lowerShort.found, true, "lowercase short order number without # resolves case-insensitively");

  // Wrong email and unknown short code return the exact same not_found payload.
  const wrongEmailShort = await lookupOrder(dbEnv, {
    sessionId: "#EALORDER",
    email: "stranger@example.com",
    fetchImpl: async () => {
      stripeCalled = true;
      return { ok: true, status: 200, json: async () => session };
    }
  });
  const unknownShort = await lookupOrder(dbEnv, {
    sessionId: "#ZZZZ9999",
    email: "buyer@example.com",
    fetchImpl: async () => {
      stripeCalled = true;
      return { ok: true, status: 200, json: async () => session };
    }
  });
  eq(
    wrongEmailShort,
    { found: false, error: "not_found" },
    "wrong email on short ref -> not_found"
  );
  eq(
    JSON.stringify(wrongEmailShort),
    JSON.stringify(unknownShort),
    "wrong email and unknown short code are indistinguishable"
  );
  eq(stripeCalled, false, "...and neither reaches Stripe");

  // Two orders sharing the same 8-character suffix: newest (created DESC) wins.
  await recordOrderRow(db, {
    sessionId: "cs_test_newer_ealorder",
    email: "buyer@example.com",
    created: 1_756_999_999_000,
    amountTotal: 1999,
    items: []
  });
  let tieUrl = null;
  const tieRes = await lookupOrder(dbEnv, {
    sessionId: "#EALORDER",
    email: "buyer@example.com",
    fetchImpl: async (url) => {
      tieUrl = url;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ...session, id: "cs_test_newer_ealorder" })
      };
    }
  });
  eq(tieRes.found, true, "duplicate suffix resolves to a match");
  eq(tieRes.sessionId, "cs_test_newer_ealorder", "...picking the newest order by created DESC");
  assert(
    tieUrl && tieUrl.includes("/checkout/sessions/cs_test_newer_ealorder"),
    "...and querying Stripe for that newest session"
  );
}

/* ==========================================================================
   7. migrations -- idempotent, and in step with workers/schema.sql
   ========================================================================== */

async function testMigrations() {
  console.log("\n7. migrations (idempotent schema application & runtime guard)");
  const runtimeMod = await import("../workers/state/migrations.js");
  const runnerMod = await import("../workers/migrations-runner.js");
  const { ensureSchema, resetSchemaMemo, SCHEMA_VERSION } = runtimeMod;
  const { applyMigrations, SCHEMA_ALTERS, SCHEMA_STATEMENTS } = runnerMod;

  const db = makeD1(new DatabaseSync(":memory:"));
  const first = await applyMigrations(db);
  eq(first, { applied: true, version: SCHEMA_VERSION }, "the first run applies the schema");
  const second = await applyMigrations(db);
  eq(second, { applied: false, version: SCHEMA_VERSION }, "a second run is a no-op");

  for (const table of ["webhook_events", "loyalty_ledger", "burned_tokens", "schema_version"]) {
    const row = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .bind(table)
      .first();
    assert(row !== null, `migrations created the ${table} table`);
  }
  const indexes = (
    await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()
  ).results.map((r) => r.name);
  assert(indexes.includes("loyalty_ledger_email"), "the loyalty email index exists");
  assert(indexes.includes("webhook_events_claimed_at"), "the webhook sweep index exists");

  resetSchemaMemo();
  const memoDb = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(memoDb);
  const memoQueries = [];
  const spyMemoDb = {
    prepare(sql) {
      memoQueries.push(sql);
      return memoDb.prepare(sql);
    }
  };
  const a = ensureSchema(spyMemoDb);
  const b = ensureSchema(spyMemoDb);
  assert(a === b, "ensureSchema memoises the in-flight verification for the isolate");
  eq(
    await a,
    { applied: false, version: SCHEMA_VERSION },
    "ensureSchema resolves with { applied: false, version } on a current DB"
  );
  eq(memoQueries.length, 1, "cold isolate ensureSchema executes exactly one D1 query");
  assert(
    /^SELECT version FROM schema_version WHERE id = 1$/i.test(memoQueries[0].trim()),
    "ensureSchema cold start runs read-only SELECT version FROM schema_version WHERE id = 1"
  );
  eq(
    await ensureSchema(spyMemoDb),
    { applied: false, version: SCHEMA_VERSION },
    "subsequent ensureSchema calls return cached result"
  );
  eq(memoQueries.length, 1, "subsequent ensureSchema calls execute zero D1 queries");

  // Empty DB: ensureSchema throws actionable migration error and clears memo so retry works.
  resetSchemaMemo();
  const emptyDb = makeD1(new DatabaseSync(":memory:"));
  let emptyErr = null;
  try {
    await ensureSchema(emptyDb);
  } catch (err) {
    emptyErr = err;
  }
  assert(
    emptyErr &&
      emptyErr.code === "D1_SCHEMA_BEHIND" &&
      emptyErr.message.includes("workers/migrations/") &&
      !emptyErr.message.includes("workers/schema.sql") &&
      /wrangler d1 execute/i.test(emptyErr.message),
    "ensureSchema throws actionable D1_SCHEMA_BEHIND error on empty DB"
  );
  await applyMigrations(emptyDb);
  eq(
    await ensureSchema(emptyDb),
    { applied: false, version: SCHEMA_VERSION },
    "ensureSchema cleared memo on empty-DB failure and succeeds once migrated"
  );

  // Outdated DB: ensureSchema throws actionable migration error and clears memo.
  resetSchemaMemo();
  const outdatedDb = makeD1(new DatabaseSync(":memory:"));
  await outdatedDb.prepare(SCHEMA_STATEMENTS[0]).run();
  await outdatedDb
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, ?, 0)")
    .bind(SCHEMA_VERSION - 1)
    .run();
  let outdatedErr = null;
  try {
    await ensureSchema(outdatedDb);
  } catch (err) {
    outdatedErr = err;
  }
  assert(
    outdatedErr &&
      outdatedErr.code === "D1_SCHEMA_BEHIND" &&
      outdatedErr.message.includes(`v${SCHEMA_VERSION - 1}`) &&
      outdatedErr.message.includes("workers/migrations/") &&
      !outdatedErr.message.includes("workers/schema.sql") &&
      /wrangler d1 execute/i.test(outdatedErr.message),
    "ensureSchema throws actionable D1_SCHEMA_BEHIND error on outdated DB"
  );
  await applyMigrations(outdatedDb);
  eq(
    await ensureSchema(outdatedDb),
    { applied: false, version: SCHEMA_VERSION },
    "ensureSchema cleared memo on outdated-DB failure and succeeds once migrated"
  );
  resetSchemaMemo();

  // Production bundle check: workers/checkout.js must not bundle migrations DDL.
  const esbuild = require("esbuild");
  const bundleRes = await esbuild.build({
    entryPoints: [path.join(ROOT, "workers", "checkout.js")],
    bundle: true,
    minify: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    mainFields: ["browser", "module", "main"]
  });
  const bundleText = Buffer.from(bundleRes.outputFiles[0].contents).toString("utf8");
  for (const stmt of [...SCHEMA_STATEMENTS, ...SCHEMA_ALTERS]) {
    assert(
      !bundleText.includes(stmt),
      `bundled workers/checkout.js excludes migration DDL: ${stmt.slice(0, 48)}`
    );
  }
  assert(
    !/CREATE TABLE IF NOT EXISTS (?:schema_version|webhook_events|adverse_events|loyalty_rewards)/i.test(
      bundleText
    ),
    "bundled workers/checkout.js contains no D1 CREATE TABLE DDL from migrations"
  );
  assert(
    !/ALTER TABLE (?:inventory|orders|gift_card_deliveries)/i.test(bundleText),
    "bundled workers/checkout.js contains no D1 ALTER TABLE DDL from migrations"
  );

  // Parity with the documented schema: every table and index in schema.sql must
  // exist in SCHEMA_STATEMENTS, and vice versa.
  const sqlFile = fs.readFileSync(path.join(ROOT, "workers", "schema.sql"), "utf8");
  const objectsIn = (text) => {
    const found = [];
    const re = /CREATE\s+(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+([A-Za-z0-9_]+)/gi;
    let match;
    while ((match = re.exec(text)) !== null) found.push(`${match[1].toUpperCase()} ${match[2]}`);
    return found.sort();
  };
  eq(
    objectsIn(SCHEMA_STATEMENTS.join(";\n")),
    objectsIn(sqlFile),
    "migrations.js and workers/schema.sql declare exactly the same tables and indexes"
  );
  // ...and the same COLUMNS: a name-only check let a column added on one side
  // pass, which is exactly the fresh-vs-migrated drift the ALTERs can hide.
  const normalizeSql = (text) =>
    text
      .replace(/--[^\n]*/g, "")
      .replace(/\s+/g, " ")
      .replace(/\s*([(),])\s*/g, "$1")
      .trim()
      .toLowerCase();
  const statementsIn = (text) =>
    text
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map(normalizeSql)
      .filter((stmt) => stmt.startsWith("create "))
      .sort();
  eq(
    statementsIn(SCHEMA_STATEMENTS.join(";\n")),
    statementsIn(sqlFile),
    "every CREATE statement is byte-for-byte the same in both, comments and spacing aside"
  );
  // Every column an ALTER adds must also be in the CREATE (both files), so a
  // fresh database and a migrated one end up with the same table.
  for (const alter of SCHEMA_ALTERS) {
    const m = /ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(alter);
    assert(m, `ALTER statement is an ADD COLUMN: ${alter}`);
    const [, table, column] = m;
    const prefix = `create table if not exists ${table.toLowerCase()}(`;
    for (const [label, text] of [
      ["migrations.js", SCHEMA_STATEMENTS.join(";\n")],
      ["schema.sql", sqlFile]
    ]) {
      const create = statementsIn(text).find((stmt) => stmt.startsWith(prefix));
      assert(
        create && new RegExp(`[(,]${column.toLowerCase()} `).test(create),
        `${label}: ${table}.${column} (added by ALTER on a live database) is in the CREATE too`
      );
    }
  }
  assert(
    SCHEMA_STATEMENTS.every((s) => /IF NOT EXISTS/i.test(s)),
    "every migration statement is IF NOT EXISTS, so re-running is always safe"
  );

  // Versioned D1 upgrade files (workers/migrations/v29.sql .. v<SCHEMA_VERSION>.sql)
  // must be contiguous and produce full structural parity with workers/schema.sql
  // (tables, columns, types, defaults, CHECK constraints, and indexes).
  const migrationsDir = path.join(ROOT, "workers", "migrations");
  for (let v = 29; v <= SCHEMA_VERSION; v++) {
    assert(
      fs.existsSync(path.join(migrationsDir, `v${v}.sql`)),
      `workers/migrations/v${v}.sql exists for SCHEMA_VERSION=${SCHEMA_VERSION}`
    );
  }
  const snapshotDbSchema = (sqliteDb) => {
    const tables = sqliteDb
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all()
      .map((row) => ({
        name: row.name,
        columns: sqliteDb
          .prepare(`PRAGMA table_info(${row.name})`)
          .all()
          .map((c) => ({
            name: c.name,
            type: c.type,
            notnull: c.notnull,
            dflt_value: c.dflt_value,
            pk: c.pk
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        checks: (String(row.sql || "").match(/CHECK\s*\([^)]*\)/gi) || []).map((s) =>
          s.replace(/\s+/g, " ").trim().toLowerCase()
        )
      }));
    const indexes = sqliteDb
      .prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name"
      )
      .all()
      .map((r) => ({
        name: r.name,
        tbl_name: r.tbl_name,
        sql: String(r.sql || "")
          .replace(/\s+/g, " ")
          .replace(/IF NOT EXISTS\s+/i, "")
          .trim()
          .toLowerCase()
      }));
    return { tables, indexes };
  };
  const freshSchemaDb = new DatabaseSync(":memory:");
  freshSchemaDb.exec(sqlFile);
  const v28BaselineSql = sqlFile
    .replace(/^CREATE INDEX IF NOT EXISTS order_signals_email_hash_placed.*$/gm, "")
    .replace(/^CREATE INDEX IF NOT EXISTS email_queue_kind_email_created.*$/gm, "")
    .replace(/CREATE TABLE IF NOT EXISTS product_questions[\s\S]*?;\s*/m, "")
    .replace(/^CREATE INDEX IF NOT EXISTS product_questions_.*$/gm, "")
    .replace(/CREATE TABLE IF NOT EXISTS subscriptions[\s\S]*?;\s*/m, "")
    .replace(/^CREATE INDEX IF NOT EXISTS subscriptions_.*$/gm, "")
    .replace(/^\s*resolution_note\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'',?\s*$/gm, "")
    .replace(/^\s*is_gift_recipient\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0,?\s*$/gm, "")
    .replace(/^\s*theme\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'classic',?\s*$/gm, "")
    .replace(/^\s*pickup_market\s+TEXT,?\s*$/gm, "");
  const upgradedSchemaDb = new DatabaseSync(":memory:");
  upgradedSchemaDb.exec(v28BaselineSql);
  for (let v = 29; v <= SCHEMA_VERSION; v++) {
    upgradedSchemaDb.exec(fs.readFileSync(path.join(migrationsDir, `v${v}.sql`), "utf8"));
  }
  eq(
    snapshotDbSchema(upgradedSchemaDb),
    snapshotDbSchema(freshSchemaDb),
    `replaying workers/migrations/v29.sql..v${SCHEMA_VERSION}.sql matches workers/schema.sql (tables, columns, defaults, CHECKs, indexes)`
  );
  freshSchemaDb.close();
  upgradedSchemaDb.close();

  // Steady-state cold start: an already-current database runs ONLY a single
  // read-only SELECT against schema_version (zero DDL statements).
  const seenSql = [];
  const spyDb = {
    prepare(sql) {
      seenSql.push(sql);
      return db.prepare(sql);
    }
  };
  eq(
    await applyMigrations(spyDb),
    { applied: false, version: SCHEMA_VERSION },
    "steady-state applyMigrations is still a no-op"
  );
  eq(seenSql.length, 1, "cold start on a current database runs exactly one D1 query");
  assert(
    /^SELECT version FROM schema_version/i.test(seenSql[0]),
    "and that single query is read-only (no CREATE TABLE DDL)"
  );

  // Non-'no such table' errors on the version check must propagate, not run DDL.
  let propagated = false;
  try {
    await applyMigrations({
      prepare() {
        return {
          async first() {
            throw new Error("D1_ERROR: internal error; reference = e_schema_read");
          },
          async run() {
            throw new Error("should not reach DDL on transient error");
          }
        };
      }
    });
  } catch (err) {
    propagated = /internal error/.test(err.message);
  }
  assert(propagated, "transient errors on schema_version read propagate without running DDL");

  // v10 -> v11 upgrade: rebuilds legacy restock_signups (without variant) while
  // preserving existing rows with variant = '' and dropping UNIQUE(product_id, email).
  const legacyDb = makeD1(new DatabaseSync(":memory:"));
  await legacyDb
    .prepare(
      `CREATE TABLE schema_version (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         version INTEGER NOT NULL,
         applied_at INTEGER NOT NULL
       )`
    )
    .run();
  await legacyDb
    .prepare(
      `CREATE TABLE restock_signups (
         id TEXT PRIMARY KEY,
         product_id TEXT NOT NULL,
         email TEXT NOT NULL,
         created_at INTEGER NOT NULL,
         notified_at INTEGER,
         UNIQUE (product_id, email)
       )`
    )
    .run();
  await legacyDb
    .prepare("CREATE INDEX restock_signups_pending ON restock_signups (product_id, notified_at)")
    .run();
  await legacyDb
    .prepare(
      "INSERT INTO restock_signups (id, product_id, email, created_at, notified_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind("legacy-1", "sugar-scrub", "legacy@example.com", 1700000000000, null)
    .run();
  await legacyDb
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 10, 1700000000000)")
    .run();

  const upgraded = await applyMigrations(legacyDb);
  eq(upgraded, { applied: true, version: SCHEMA_VERSION }, "v10 database upgrades to v11");
  const legacyRows = (
    await legacyDb
      .prepare(
        "SELECT id, product_id, variant, email, created_at, notified_at FROM restock_signups"
      )
      .all()
  ).results;
  eq(
    legacyRows,
    [
      {
        id: "legacy-1",
        product_id: "sugar-scrub",
        variant: "",
        email: "legacy@example.com",
        created_at: 1700000000000,
        notified_at: null
      }
    ],
    "v10-to-v11 migration preserves legacy rows with variant = ''"
  );

  // v14 -> v15 upgrade: existing orders table without shipped_at/delivery gains
  // both columns idempotently without losing pre-existing rows.
  const v14Db = makeD1(new DatabaseSync(":memory:"));
  await v14Db
    .prepare(
      `CREATE TABLE schema_version (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         version INTEGER NOT NULL,
         applied_at INTEGER NOT NULL
       )`
    )
    .run();
  await v14Db
    .prepare(
      `CREATE TABLE orders (
         session_id TEXT PRIMARY KEY,
         email_hash TEXT NOT NULL,
         payment_intent TEXT,
         created INTEGER NOT NULL,
         amount_total INTEGER NOT NULL,
         currency TEXT NOT NULL,
         status TEXT NOT NULL,
         line_items_json TEXT NOT NULL,
         tracking_url TEXT,
         updated_at INTEGER NOT NULL
       )`
    )
    .run();
  await v14Db
    .prepare(
      `INSERT INTO orders (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, tracking_url, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      "cs_v14_keep",
      "hash14",
      "pi_v14_keep",
      1750000000000,
      4200,
      "usd",
      "shipped",
      "[]",
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204",
      1750000000000
    )
    .run();
  await v14Db
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 14, 1750000000000)")
    .run();

  resetSchemaMemo();
  const v15Upgraded = await applyMigrations(v14Db);
  eq(v15Upgraded, { applied: true, version: SCHEMA_VERSION }, "v14 database upgrades to v15");
  resetSchemaMemo();
  const v15Again = await applyMigrations(v14Db);
  eq(v15Again, { applied: false, version: SCHEMA_VERSION }, "v15 migration is idempotent");
  const v14Preserved = await v14Db
    .prepare(
      "SELECT session_id, status, tracking_url, shipped_at, delivery FROM orders WHERE session_id = 'cs_v14_keep'"
    )
    .first();
  eq(
    v14Preserved,
    {
      session_id: "cs_v14_keep",
      status: "shipped",
      tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204",
      shipped_at: null,
      delivery: null
    },
    "v14-to-v15 migration adds shipped_at and delivery without losing existing order data"
  );

  // v15 -> v16 upgrade: adds email_topic_preferences without disturbing
  // existing email_suppression rows (unsubscribe or bounce).
  const v15Db = makeD1(new DatabaseSync(":memory:"));
  await v15Db.prepare(SCHEMA_STATEMENTS[0]).run();
  await v15Db
    .prepare(
      `CREATE TABLE email_suppression (
         email TEXT PRIMARY KEY,
         reason TEXT,
         created_at INTEGER NOT NULL
       )`
    )
    .run();
  await v15Db
    .prepare("INSERT INTO email_suppression (email, reason, created_at) VALUES (?, ?, ?)")
    .bind("legacy-unsub@example.com", "unsubscribe", 1750000000000)
    .run();
  await v15Db
    .prepare("INSERT INTO email_suppression (email, reason, created_at) VALUES (?, ?, ?)")
    .bind("legacy-bounce@example.com", "bounce", 1750000000000)
    .run();
  await v15Db
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 15, 1750000000000)")
    .run();

  resetSchemaMemo();
  const v16Upgraded = await applyMigrations(v15Db);
  eq(v16Upgraded, { applied: true, version: SCHEMA_VERSION }, "v15 database upgrades to v16");
  resetSchemaMemo();
  const v16Again = await applyMigrations(v15Db);
  eq(v16Again, { applied: false, version: SCHEMA_VERSION }, "v16 migration is idempotent");
  const topicTable = await v15Db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_topic_preferences'"
    )
    .first();
  eq(Boolean(topicTable), true, "v16 migration creates the email_topic_preferences table");
  const gcTable = await v15Db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'gift_card_deliveries'"
    )
    .first();
  eq(Boolean(gcTable), true, "v17 migration creates the gift_card_deliveries table");
  const keptUnsub = await v15Db
    .prepare("SELECT reason FROM email_suppression WHERE email = ?")
    .bind("legacy-unsub@example.com")
    .first();
  const keptBounce = await v15Db
    .prepare("SELECT reason FROM email_suppression WHERE email = ?")
    .bind("legacy-bounce@example.com")
    .first();
  eq(
    keptUnsub && keptUnsub.reason,
    "unsubscribe",
    "v16 preserves existing unsubscribe suppression rows"
  );
  eq(
    keptBounce && keptBounce.reason,
    "bounce",
    "v16 preserves existing hard-bounce suppression rows"
  );
  await legacyDb
    .prepare(
      "INSERT INTO restock_signups (id, product_id, variant, email, created_at, notified_at) VALUES (?, ?, ?, ?, ?, NULL)"
    )
    .bind("var-s", "tank-top", "S", "legacy@example.com", 1700000001000)
    .run();
  await legacyDb
    .prepare(
      "INSERT INTO restock_signups (id, product_id, variant, email, created_at, notified_at) VALUES (?, ?, ?, ?, ?, NULL)"
    )
    .bind("var-m", "tank-top", "M", "legacy@example.com", 1700000002000)
    .run();
  const tankRows = (
    await legacyDb
      .prepare("SELECT variant FROM restock_signups WHERE product_id = 'tank-top' ORDER BY variant")
      .all()
  ).results;
  eq(
    tankRows.map((r) => r.variant),
    ["M", "S"],
    "after v11 upgrade, one email can subscribe to two variants of the same product"
  );

  // v17 -> v18+ upgrade: rebuilds legacy gift_card_deliveries lacking 'cancelled'
  // in its status CHECK constraint, preserving existing rows and enabling 'cancelled'.
  const v17Db = makeD1(new DatabaseSync(":memory:"));
  await v17Db.prepare(SCHEMA_STATEMENTS[0]).run();
  await v17Db
    .prepare(
      `CREATE TABLE gift_card_deliveries (
         session_id TEXT NOT NULL,
         unit_key TEXT NOT NULL,
         buyer_email_hash TEXT NOT NULL,
         amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
         recipient_email TEXT NOT NULL,
         sender_name TEXT NOT NULL DEFAULT '',
         personal_message TEXT NOT NULL DEFAULT '',
         deliver_on TEXT,
         deliver_at INTEGER NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('scheduled','sent','failed')),
         attempts INTEGER NOT NULL DEFAULT 0,
         sent_at INTEGER,
         resend_count INTEGER NOT NULL DEFAULT 0,
         last_resent_at INTEGER,
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL,
         PRIMARY KEY (session_id, unit_key)
       )`
    )
    .run();
  await v17Db
    .prepare(
      `INSERT INTO gift_card_deliveries
         (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
          sender_name, personal_message, deliver_on, deliver_at, status,
          attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      "cs_v17_gc",
      "unit_1",
      "buyer_hash_17",
      2500,
      "friend@example.com",
      "Savanna",
      "Happy birthday!",
      "2026-12-30",
      1798588800000,
      "scheduled",
      0,
      null,
      0,
      null,
      1760000000000,
      1760000000000
    )
    .run();
  await v17Db
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 17, 1760000000000)")
    .run();

  const v18Upgraded = await applyMigrations(v17Db);
  eq(
    v18Upgraded,
    { applied: true, version: SCHEMA_VERSION },
    "v17 database upgrades to current schema"
  );
  const v17Kept = await v17Db
    .prepare(
      "SELECT session_id, unit_key, amount_cents, recipient_email, status, sending_at, edit_version FROM gift_card_deliveries WHERE session_id = ?"
    )
    .bind("cs_v17_gc")
    .first();
  eq(
    v17Kept,
    {
      session_id: "cs_v17_gc",
      unit_key: "unit_1",
      amount_cents: 2500,
      recipient_email: "friend@example.com",
      status: "scheduled",
      sending_at: null,
      edit_version: 0
    },
    "v18 rebuild preserves legacy gift_card_deliveries row with v25 defaults"
  );
  await v17Db
    .prepare("UPDATE gift_card_deliveries SET status = 'cancelled' WHERE session_id = ?")
    .bind("cs_v17_gc")
    .run();
  const v17Cancelled = await v17Db
    .prepare("SELECT status FROM gift_card_deliveries WHERE session_id = ?")
    .bind("cs_v17_gc")
    .first();
  eq(
    v17Cancelled && v17Cancelled.status,
    "cancelled",
    "rebuilt gift_card_deliveries accepts status = 'cancelled'"
  );

  // v21 -> v22+ upgrade: rebuilds legacy order_change_requests lacking 'transfer_seat'
  // in its request_type CHECK constraint, preserving existing rows and enabling 'transfer_seat'.
  const v21Db = makeD1(new DatabaseSync(":memory:"));
  await v21Db.prepare(SCHEMA_STATEMENTS[0]).run();
  await v21Db
    .prepare(
      `CREATE TABLE order_change_requests (
         id TEXT PRIMARY KEY,
         session_id TEXT NOT NULL,
         email_hash TEXT NOT NULL,
         request_type TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address')),
         status TEXT NOT NULL DEFAULT 'pending',
         created_at INTEGER NOT NULL,
         updated_at INTEGER NOT NULL
       )`
    )
    .run();
  await v21Db
    .prepare(
      `INSERT INTO order_change_requests
         (id, session_id, email_hash, request_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      "cr_v21_1",
      "cs_v21_ord",
      "hash_21",
      "cancel_order",
      "pending",
      1765000000000,
      1765000000000
    )
    .run();
  await v21Db
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 21, 1765000000000)")
    .run();

  const v22Upgraded = await applyMigrations(v21Db);
  eq(
    v22Upgraded,
    { applied: true, version: SCHEMA_VERSION },
    "v21 database upgrades to current schema"
  );
  const v21Kept = await v21Db
    .prepare("SELECT id, session_id, request_type, status FROM order_change_requests WHERE id = ?")
    .bind("cr_v21_1")
    .first();
  eq(
    v21Kept,
    {
      id: "cr_v21_1",
      session_id: "cs_v21_ord",
      request_type: "cancel_order",
      status: "pending"
    },
    "v22 rebuild preserves legacy order_change_requests row"
  );
  await v21Db
    .prepare(
      `INSERT INTO order_change_requests
         (id, session_id, email_hash, request_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      "cr_v22_seat",
      "cs_v22_workshop",
      "hash_22",
      "transfer_seat",
      "pending",
      1766000000000,
      1766000000000
    )
    .run();
  const v22Seat = await v21Db
    .prepare("SELECT request_type FROM order_change_requests WHERE id = ?")
    .bind("cr_v22_seat")
    .first();
  eq(
    v22Seat && v22Seat.request_type,
    "transfer_seat",
    "rebuilt order_change_requests accepts request_type = 'transfer_seat'"
  );

  // v26 -> v28 upgrade: adds itemized totals + order_note columns to orders,
  // widens promo_redemptions PK to (session_id, promo_id), preserves existing
  // rows, and keeps both promo_redemptions indexes.
  const v26Db = makeD1(new DatabaseSync(":memory:"));
  await v26Db.prepare(SCHEMA_STATEMENTS[0]).run();
  await v26Db
    .prepare(
      `CREATE TABLE orders (
        session_id TEXT PRIMARY KEY, email_hash TEXT NOT NULL, payment_intent TEXT,
        created INTEGER NOT NULL, amount_total INTEGER NOT NULL, currency TEXT NOT NULL,
        status TEXT NOT NULL, line_items_json TEXT NOT NULL, tracking_url TEXT,
        shipped_at TEXT, delivery TEXT, is_gift_order INTEGER NOT NULL DEFAULT 0,
        hide_prices INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
      )`
    )
    .run();
  await v26Db
    .prepare(
      `CREATE TABLE promo_redemptions (
        session_id TEXT PRIMARY KEY, promo_id TEXT NOT NULL, coupon_id TEXT,
        code TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('active','committed','released')),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      )`
    )
    .run();
  await v26Db
    .prepare(
      `INSERT INTO orders (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      "cs_v26_legacy",
      "hash_v26",
      "pi_v26",
      1770000000000,
      4200,
      "usd",
      "shipped",
      "[]",
      1770000000000
    )
    .run();
  await v26Db
    .prepare(
      `INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'committed', ?, ?)`
    )
    .bind(
      "cs_v26_promo",
      "promo_legacy_1",
      "cpn_legacy_1",
      "LEGACY10",
      1770000000000,
      1770000000000
    )
    .run();
  await v26Db
    .prepare("INSERT INTO schema_version (id, version, applied_at) VALUES (1, 26, 1770000000000)")
    .run();

  resetSchemaMemo();
  const v37Upgraded = await applyMigrations(v26Db);
  eq(v37Upgraded, { applied: true, version: SCHEMA_VERSION }, "v26 database upgrades to v37");
  eq(SCHEMA_VERSION, 37, "SCHEMA_VERSION is 37");
  resetSchemaMemo();
  eq(
    await applyMigrations(v26Db),
    { applied: false, version: SCHEMA_VERSION },
    "v37 migration is idempotent on re-run"
  );
  const ocCols = ((await v26Db.prepare("PRAGMA table_info(order_claims)").all()).results || []).map(
    (c) => c.name
  );
  assert(
    ocCols.includes("credit_cents") && ocCols.includes("credit_issued_at"),
    "v37 migration adds credit_cents and credit_issued_at to order_claims"
  );
  await v26Db
    .prepare(
      `INSERT INTO order_claims (id, session_id, email_hash, claim_type, resolution, items_json, photo_count, status, created_at, updated_at)
       VALUES (?, ?, ?, 'damaged', 'store_credit', '[]', 1, 'submitted', 1, 1)`
    )
    .bind("YL-RC-V37-0001", "cs_test_v37_credit", "hash_v37")
    .run();
  const v37ClaimRow = await v26Db
    .prepare("SELECT resolution, credit_cents, credit_issued_at FROM order_claims WHERE id = ?")
    .bind("YL-RC-V37-0001")
    .first();
  eq(
    v37ClaimRow && v37ClaimRow.resolution,
    "store_credit",
    "v37 order_claims accepts store_credit"
  );
  eq(v37ClaimRow && v37ClaimRow.credit_cents, null, "v37 credit_cents defaults to NULL");
  eq(v37ClaimRow && v37ClaimRow.credit_issued_at, null, "v37 credit_issued_at defaults to NULL");
  const gcdIndexes = (
    (await v26Db.prepare("PRAGMA index_list(gift_card_deliveries)").all()).results || []
  ).map((idx) => idx.name);
  assert(
    gcdIndexes.includes("gift_card_deliveries_recipient"),
    "v36 migration adds gift_card_deliveries_recipient index"
  );
  const gcdCols = (
    (await v26Db.prepare("PRAGMA table_info(gift_card_deliveries)").all()).results || []
  ).map((c) => c.name);
  assert(gcdCols.includes("theme"), "v32 migration adds theme column to gift_card_deliveries");
  const ocrCols = (
    (await v26Db.prepare("PRAGMA table_info(order_change_requests)").all()).results || []
  ).map((c) => c.name);
  assert(
    ocrCols.includes("resolution_note"),
    "v33 migration adds resolution_note column to order_change_requests"
  );
  const orderCols = ((await v26Db.prepare("PRAGMA table_info(orders)").all()).results || []).map(
    (c) => c.name
  );
  assert(orderCols.includes("pickup_market"), "v34 migration adds pickup_market column to orders");
  await v26Db
    .prepare(
      "INSERT INTO order_change_requests (id, session_id, email_hash, request_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 1, 1)"
    )
    .bind("YL-CR-V34-0001", "cs_test_v34_pickup", "hash_v34", "reschedule_pickup")
    .run();
  await v26Db
    .prepare(
      "INSERT INTO order_change_requests (id, session_id, email_hash, request_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 1, 1)"
    )
    .bind("YL-CR-V34-0002", "cs_test_v34_ship", "hash_v34", "convert_to_shipping")
    .run();
  const v34OcrCount = await v26Db
    .prepare(
      "SELECT COUNT(*) AS n FROM order_change_requests WHERE id IN ('YL-CR-V34-0001','YL-CR-V34-0002')"
    )
    .first();
  eq(
    Number(v34OcrCount?.n || 0),
    2,
    "v34 migration widens order_change_requests CHECK for reschedule_pickup and convert_to_shipping"
  );
  await v26Db
    .prepare(
      "INSERT INTO order_claims (id, session_id, email_hash, claim_type, resolution, items_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'replacement', '[]', 1, 1)"
    )
    .bind("YL-RC-V35-0001", "cs_test_v35_missing", "hash_v35", "missing_item")
    .run();
  await v26Db
    .prepare(
      "INSERT INTO order_claims (id, session_id, email_hash, claim_type, resolution, items_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'replacement', '[]', 1, 1)"
    )
    .bind("YL-RC-V35-0002", "cs_test_v35_lost", "hash_v35", "lost_in_transit")
    .run();
  const v35ClaimsCount = await v26Db
    .prepare(
      "SELECT COUNT(*) AS n FROM order_claims WHERE id IN ('YL-RC-V35-0001','YL-RC-V35-0002')"
    )
    .first();
  eq(
    Number(v35ClaimsCount?.n || 0),
    2,
    "v35 migration widens order_claims CHECK for missing_item and lost_in_transit"
  );

  // Verify v29 composite indexes and EXPLAIN QUERY PLAN usage
  const osIndexes = (
    (
      await v26Db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'order_signals'"
        )
        .all()
    ).results || []
  ).map((r) => r.name);
  assert(
    osIndexes.includes("order_signals_email_hash_placed"),
    "v29 adds order_signals_email_hash_placed index"
  );
  const eqIndexes = (
    (
      await v26Db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'email_queue'")
        .all()
    ).results || []
  ).map((r) => r.name);
  assert(
    eqIndexes.includes("email_queue_kind_email_created"),
    "v29 adds email_queue_kind_email_created index"
  );
  const explainOne = (
    (
      await v26Db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT email FROM order_signals WHERE email_hash = ? ORDER BY placed_at DESC LIMIT 1"
        )
        .bind("hash_v26")
        .all()
    ).results || []
  )
    .map((r) => String(r.detail || ""))
    .join(" ");
  assert(
    explainOne.includes("order_signals_email_hash_placed") && !/TEMP B-TREE/i.test(explainOne),
    `emailForHash uses order_signals_email_hash_placed without temp sort: ${explainOne}`
  );
  const explainMany = (
    (
      await v26Db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT email_hash, email, placed_at FROM order_signals WHERE email_hash IN (?, ?) ORDER BY placed_at DESC"
        )
        .bind("h1", "h2")
        .all()
    ).results || []
  )
    .map((r) => String(r.detail || ""))
    .join(" ");
  assert(
    explainMany.includes("order_signals_email_hash_placed"),
    `emailsForHashes uses order_signals_email_hash_placed: ${explainMany}`
  );
  const explainBday = (
    (
      await v26Db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT b.email, b.month_day FROM birthday_club b WHERE b.month_day = ? AND NOT EXISTS (SELECT 1 FROM email_queue q WHERE q.kind = 'birthday' AND q.email = b.email AND q.created_at >= ?) LIMIT 500"
        )
        .bind("06-14", 0)
        .all()
    ).results || []
  )
    .map((r) => String(r.detail || ""))
    .join(" ");
  assert(
    explainBday.includes("email_queue_kind_email_created") && !/\bSCAN\s+q\b/i.test(explainBday),
    `birthdaysOn uses email_queue_kind_email_created without scanning q: ${explainBday}`
  );

  // Verify v31 order_claims columns exist
  const claimCols = (
    (await v26Db.prepare("PRAGMA table_info(order_claims)").all()).results || []
  ).map((c) => c.name);
  for (const col of ["resolution_note", "is_gift_recipient"]) {
    assert(claimCols.includes(col), `v31 order_claims table includes ${col}`);
  }

  // Verify all 7 new orders columns exist
  const ordersCols = ((await v26Db.prepare("PRAGMA table_info(orders)").all()).results || []).map(
    (c) => c.name
  );
  for (const col of [
    "amount_subtotal",
    "amount_discount",
    "discount_code",
    "gift_card_applied",
    "amount_shipping",
    "amount_tax",
    "order_note"
  ]) {
    assert(ordersCols.includes(col), `v28 orders table includes ${col}`);
  }

  // Verify promo_redemptions composite PK & indexes & preserved row
  const prRow = await v26Db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'promo_redemptions'")
    .first();
  assert(
    prRow && prRow.sql.includes("PRIMARY KEY (session_id, promo_id)"),
    "v28 promo_redemptions uses composite PRIMARY KEY (session_id, promo_id)"
  );
  const prIndexes = (
    (
      await v26Db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'promo_redemptions'"
        )
        .all()
    ).results || []
  ).map((r) => r.name);
  assert(
    prIndexes.includes("promo_redemptions_promo") && prIndexes.includes("promo_redemptions_coupon"),
    "v28 preserves promo_redemptions_promo and promo_redemptions_coupon indexes"
  );
  const keptPromo = await v26Db
    .prepare(
      "SELECT session_id, promo_id, coupon_id, code, state FROM promo_redemptions WHERE session_id = 'cs_v26_promo'"
    )
    .first();
  eq(
    keptPromo,
    {
      session_id: "cs_v26_promo",
      promo_id: "promo_legacy_1",
      coupon_id: "cpn_legacy_1",
      code: "LEGACY10",
      state: "committed"
    },
    "v28 rebuild preserves existing promo_redemptions row"
  );

  // Also allow inserting a second promo_id for the same session_id
  await v26Db
    .prepare(
      `INSERT INTO promo_redemptions (session_id, promo_id, coupon_id, code, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`
    )
    .bind(
      "cs_v26_promo",
      "promo_stacked_2",
      "cpn_stacked_2",
      "ALT-5555",
      1770000001000,
      1770000001000
    )
    .run();
  const stackedCount = await v26Db
    .prepare("SELECT COUNT(*) AS n FROM promo_redemptions WHERE session_id = 'cs_v26_promo'")
    .first();
  eq(Number(stackedCount.n), 2, "v28 promo_redemptions permits stacked promo_ids per session");

  const {
    backfillOrderTotals,
    deriveOrderSubtotalCents,
    extractOrderTotals,
    findOrderForEmailHash,
    recordOrderRow
  } = await import("../workers/state/orders.js");
  const legacyOrder = await findOrderForEmailHash(v26Db, "cs_v26_legacy", "hash_v26");
  eq(legacyOrder.amountTotalCents, 4200, "v26 legacy order preserves amountTotalCents");
  eq(legacyOrder.amountSubtotalCents, null, "v26 legacy order has null amountSubtotalCents");
  eq(legacyOrder.orderNote, null, "v26 legacy order has null orderNote");

  const bf = await backfillOrderTotals(v26Db, "cs_v26_legacy", "hash_v26", {
    amountSubtotalCents: 5000,
    amountDiscountCents: 1000,
    discountCode: "WINTER15",
    giftCardAppliedCents: 500,
    amountShippingCents: 1000,
    amountTaxCents: 300
  });
  eq(bf.updated, true, "backfillOrderTotals populates NULL legacy row once");
  const bfSecond = await backfillOrderTotals(v26Db, "cs_v26_legacy", "hash_v26", {
    amountSubtotalCents: 9999
  });
  eq(bfSecond.updated, false, "backfillOrderTotals never overwrites already-populated row");
  const populated = await findOrderForEmailHash(v26Db, "cs_v26_legacy", "hash_v26");
  eq(populated.amountSubtotalCents, 5000, "backfilled amountSubtotalCents persists");
  eq(populated.discountCode, "WINTER15", "backfilled discountCode persists");
  eq(populated.giftCardAppliedCents, 500, "backfilled giftCardAppliedCents persists");

  // Gross shipping invariant on $20 goods + $6 shipping paid fully by $26 gift card (cs_* AND pi_*)
  const csGcShip = extractOrderTotals({
    id: "cs_gc_ship_1",
    amount_subtotal: 2000,
    amount_total: 0,
    total_details: { amount_discount: 2000, amount_shipping: 0, amount_tax: 0 },
    metadata: {
      gift_card_amount_applied_cents: "2600",
      gift_card_shipping_applied_cents: "600",
      gift_card_redemptions: JSON.stringify([
        { c: "YALL-1111-2222-3333", a: 2600, g: 2000, s: 600 }
      ])
    }
  });
  eq(
    csGcShip,
    {
      amountSubtotalCents: 2000,
      amountDiscountCents: 0,
      discountCode: null,
      giftCardAppliedCents: 2600,
      amountShippingCents: 600,
      amountTaxCents: 0,
      amountTotalCents: 0
    },
    "cs_* extractOrderTotals adds gift_card_shipping_applied_cents back into gross shipping"
  );
  eq(
    csGcShip.amountSubtotalCents -
      csGcShip.amountDiscountCents -
      csGcShip.giftCardAppliedCents +
      csGcShip.amountShippingCents +
      csGcShip.amountTaxCents,
    csGcShip.amountTotalCents,
    "cs_* accounting invariant holds when gift card covers shipping"
  );

  const piGcShip = extractOrderTotals({
    id: "pi_gc_ship_1",
    amount_received: 0,
    metadata: {
      yl_subtotal_cents: "2000",
      yl_shipping_cents: "0",
      yl_tax_cents: "0",
      gift_card_redemptions: JSON.stringify([
        { c: "YALL-AAAA-BBBB-CCCC", a: 2600, g: 2000, s: 600 }
      ])
    }
  });
  eq(
    piGcShip,
    {
      amountSubtotalCents: 2000,
      amountDiscountCents: 0,
      discountCode: null,
      giftCardAppliedCents: 2600,
      amountShippingCents: 600,
      amountTaxCents: 0,
      amountTotalCents: 0
    },
    "pi_* extractOrderTotals adds entry.s shipping share back into gross shipping"
  );
  eq(
    piGcShip.amountSubtotalCents -
      piGcShip.amountDiscountCents -
      piGcShip.giftCardAppliedCents +
      piGcShip.amountShippingCents +
      piGcShip.amountTaxCents,
    piGcShip.amountTotalCents,
    "pi_* accounting invariant holds when gift card covers shipping"
  );

  // H3: recovered full-price session ignores cloned promo/gift-card metadata
  const recoveredTotals = extractOrderTotals({
    id: "cs_recovered_totals",
    recovered_from: "cs_old_expired",
    amount_total: 2000,
    amount_subtotal: 2000,
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
    metadata: {
      discount_code: "CLONED10",
      promo_discount_cents: "500",
      gift_card_amount_applied_cents: "1000",
      gift_card_shipping_applied_cents: "600",
      gift_card_redemptions: JSON.stringify([{ c: "YALL-AAAA-BBBB-CCCC", a: 1000, g: 400, s: 600 }])
    }
  });
  eq(
    recoveredTotals,
    {
      amountSubtotalCents: 2000,
      amountDiscountCents: 0,
      discountCode: null,
      giftCardAppliedCents: 0,
      amountShippingCents: 0,
      amountTaxCents: 0,
      amountTotalCents: 2000
    },
    "H3: extractOrderTotals ignores cloned promo/GC metadata on recovered sessions"
  );

  // H3: explicit metadata promo/GC goods discounts are capped by Stripe amount_discount
  const cappedTotals = extractOrderTotals({
    id: "cs_capped_totals",
    amount_total: 1800,
    amount_subtotal: 2000,
    total_details: { amount_discount: 200, amount_shipping: 0, amount_tax: 0 },
    metadata: {
      promo_discount_cents: "500",
      gift_card_amount_applied_cents: "1000"
    }
  });
  eq(cappedTotals.amountDiscountCents, 200, "H3: explicit promo capped at Stripe amount_discount");
  eq(cappedTotals.giftCardAppliedCents, 200, "H3: GC goods share capped at Stripe amount_discount");

  // M2: /api/order-summary normalizes cs_* and pi_* consistently ($20 goods + $10 ship - $5 promo - $25 GC = $0)
  {
    const { handleOrderSummary } = await import("../workers/routes/order-summary.js");
    const origFetchSum = global.fetch;
    try {
      const envSum = {
        SITE_ORIGIN: "https://yallternativeliving.com",
        STRIPE_SECRET_KEY: "sk_test_m2"
      };
      // cs_* case
      global.fetch = async () =>
        new Response(
          JSON.stringify({
            id: "cs_test_m2GcShip01",
            status: "complete",
            payment_status: "paid",
            amount_subtotal: 2000,
            amount_total: 0,
            currency: "usd",
            created: 1700000000,
            total_details: { amount_discount: 2000, amount_shipping: 0, amount_tax: 0 },
            metadata: {
              promo_discount_cents: "500",
              gift_card_amount_applied_cents: "2500",
              gift_card_shipping_applied_cents: "1000"
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      const csRes = await handleOrderSummary(
        new Request("https://yallternativeliving.com/api/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: "cs_test_m2GcShip01" })
        }),
        envSum,
        "https://yallternativeliving.com"
      );
      const csData = await csRes.json();
      eq(csData.amountSubtotalCents, 2000, "M2 cs_*: subtotal is $20");
      eq(csData.amountDiscountCents, 3000, "M2 cs_*: combined discount is $30 ($5 promo + $25 GC)");
      eq(csData.giftCardAppliedCents, 2500, "M2 cs_*: gift card applied is full $25");
      eq(csData.amountTotalCents, 0, "M2 cs_*: total is $0");

      // pi_* case
      global.fetch = async () =>
        new Response(
          JSON.stringify({
            id: "pi_testM2GcShip",
            status: "succeeded",
            amount: 0,
            amount_received: 0,
            currency: "usd",
            created: 1700000000,
            metadata: {
              yl_checkout_flow: "express",
              yl_subtotal_cents: "2000",
              yl_shipping_cents: "0",
              promo_discount_cents: "500",
              gift_card_redemptions: JSON.stringify([
                { c: "YALL-AAAA-BBBB-CCCC", a: 2500, g: 1500, s: 1000 }
              ])
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      const piRes = await handleOrderSummary(
        new Request("https://yallternativeliving.com/api/order-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: "pi_testM2GcShip" })
        }),
        envSum,
        "https://yallternativeliving.com"
      );
      const piData = await piRes.json();
      eq(piData.amountSubtotalCents, 2000, "M2 pi_*: subtotal is $20");
      eq(piData.amountDiscountCents, 3000, "M2 pi_*: combined discount is $30 ($5 promo + $25 GC)");
      eq(piData.giftCardAppliedCents, 2500, "M2 pi_*: gift card applied is full $25");
      eq(piData.amountTotalCents, 0, "M2 pi_*: total is $0");
    } finally {
      global.fetch = origFetchSum;
    }
  }

  // Stacked marketing + 2 loyalty reward codes merged cleanly (widened to 180 chars)
  const stackedTotals = extractOrderTotals({
    id: "cs_stacked_codes",
    amount_subtotal: 5000,
    amount_total: 3500,
    total_details: { amount_discount: 1500, amount_shipping: 0, amount_tax: 0 },
    metadata: {
      discount_code: "SPRING10",
      loyalty_reward_codes: "ALT-1111,ALT-2222,spring10",
      promo_discount_cents: "1500"
    }
  });
  eq(
    stackedTotals.discountCode,
    "SPRING10, ALT-1111, ALT-2222",
    "extractOrderTotals merges marketing + unique stacked loyalty codes"
  );

  // deriveOrderSubtotalCents refuses to blindly substitute total when adjustments exist
  const missingSubtotalSource = {
    id: "cs_legacy_no_sub",
    amount_total: 0,
    total_details: { amount_discount: 2000, amount_shipping: 0, amount_tax: 0 },
    metadata: {
      gift_card_amount_applied_cents: "2600",
      gift_card_shipping_applied_cents: "600"
    }
  };
  const missingExtracted = extractOrderTotals(missingSubtotalSource);
  eq(missingExtracted.amountSubtotalCents, null, "cs_* omits subtotal when Stripe omits it");
  eq(
    deriveOrderSubtotalCents(missingSubtotalSource, missingExtracted, 0),
    2000,
    "deriveOrderSubtotalCents reconstructs goods subtotal with gift card shipping"
  );
  eq(
    deriveOrderSubtotalCents(
      { id: "cs_bad_math", amount_total: 500, total_details: { amount_shipping: 1000 } },
      {
        amountSubtotalCents: null,
        amountDiscountCents: 0,
        giftCardAppliedCents: 0,
        amountShippingCents: 1000,
        amountTaxCents: 0,
        amountTotalCents: 500
      },
      500
    ),
    null,
    "deriveOrderSubtotalCents returns null rather than fabricating a negative subtotal"
  );

  // order_note persistence, control-char stripping, trim, 500-char cap, COALESCE preservation
  const noteDb = await recordOrderRow(v26Db, {
    sessionId: "cs_note_1",
    email: "note@example.com",
    amountTotal: 2500,
    orderNote: "  Leave at\x00 side porch\nThanks!\t ",
    items: [{ name: "Salve", quantity: 1, unitCents: 2500, productId: "p1", kind: "product" }]
  });
  const noteRow = await findOrderForEmailHash(v26Db, "cs_note_1", noteDb.emailHash);
  eq(
    noteRow.orderNote,
    "Leave at side porch\nThanks!",
    "recordOrderRow persists sanitized order_note"
  );
  await recordOrderRow(v26Db, {
    sessionId: "cs_note_1",
    email: "note@example.com",
    amountTotal: 2500,
    orderNote: "   ",
    items: [{ name: "Salve", quantity: 1, unitCents: 2500, productId: "p1", kind: "product" }]
  });
  const noteAfterRetry = await findOrderForEmailHash(v26Db, "cs_note_1", noteDb.emailHash);
  eq(
    noteAfterRetry.orderNote,
    "Leave at side porch\nThanks!",
    "recordOrderRow preserves existing order_note when retry omits/empties it"
  );
  const longNote = "x".repeat(600);
  const longRes = await recordOrderRow(v26Db, {
    sessionId: "cs_note_long",
    email: "note@example.com",
    amountTotal: 1000,
    orderNote: longNote,
    items: []
  });
  const longRow = await findOrderForEmailHash(v26Db, "cs_note_long", longRes.emailHash);
  eq(longRow.orderNote.length, 500, "recordOrderRow caps order_note at 500 chars");
}

/* ==========================================================================
   8. wrangler.toml -- the bindings the state layer needs are documented there
   ========================================================================== */

function testWranglerConfig() {
  console.log("\n8. wrangler.toml (bindings documented for phase B)");
  const toml = fs.readFileSync(path.join(ROOT, "workers", "wrangler.toml"), "utf8");
  assert(/GIFT_CARD_LEDGER/.test(toml), "wrangler.toml names the GIFT_CARD_LEDGER binding");
  assert(/RATE_LIMIT_COUNTER/.test(toml), "wrangler.toml names the RATE_LIMIT_COUNTER binding");
  assert(/STATE_DB/.test(toml), "wrangler.toml names the STATE_DB D1 binding");
  assert(
    /new_sqlite_classes/.test(toml),
    "the DO migration uses new_sqlite_classes (required for SQLite DOs on the free plan)"
  );
  assert(/wrangler d1 create/.test(toml), "wrangler.toml records the exact d1 create command");
  assert(
    /SITE_ORIGIN = "https:\/\/yallternativeliving.com"/.test(toml),
    "the existing SITE_ORIGIN var survived the edit"
  );
  assert(/^main = "checkout.js"$/m.test(toml), "the existing entrypoint survived the edit");
  assert(/^workers_dev = true$/m.test(toml), "the existing workers_dev setting survived the edit");
}

/* ==========================================================================
   9. The Worker's routes, end to end.

   These drive the REAL entrypoint (workers/checkout.js's default export) with
   the real ledger, the real D1 helpers and the real signature verification --
   only Stripe, Resend and the storage engine are simulated. What is being
   tested is the wiring the audit found missing, so a test that stubbed the
   handlers would be testing nothing.
   ========================================================================== */

const WEBHOOK_SECRET = "whsec_test_secret_for_the_suite";

/**
 * A Worker env with the state layer wired up the way wrangler.toml wires it:
 * one D1 database, one GiftCardLedger namespace, one RateLimitCounter
 * namespace. `sentEmails` and `stripeCalls` record what left the Worker.
 */
async function makeRouteEnv(overrides = {}) {
  const { GiftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { RateLimitCounter } = await import("../workers/state/rate-limit.js");
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  resetSchemaMemo();
  const db = makeD1(new DatabaseSync(":memory:"));
  await applyMigrations(db);
  return {
    SITE_ORIGIN: "https://yallternativeliving.com",
    STRIPE_SECRET_KEY: "sk_test_suite",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    RESEND_API_KEY: "re_test_suite",
    STATE_DB: db,
    GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
    RATE_LIMIT_COUNTER: makeNamespace(RateLimitCounter),
    ...overrides
  };
}

/** Swap global.fetch for a recorder, run `fn`, always put it back. */
async function withFetch(handler, fn) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts: opts || {} });
    const answer = await handler(String(url), opts || {}, calls);
    return answer || { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
  try {
    return await fn(calls);
  } finally {
    global.fetch = original;
  }
}

function post(path, body, headers = {}) {
  return new Request(`https://yallternativeliving.com${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://yallternativeliving.com",
      ...headers
    },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

const noCtx = { waitUntil: () => {} };

async function testRouter() {
  console.log("\n9. Router (workers/checkout.js entrypoint)");
  const worker = (await import("../workers/checkout.js")).default;
  const { routeOf } = await import("../workers/checkout-internals.js");
  const env = await makeRouteEnv();

  // Netlify's /api/* proxy forwards `:splat`, so the prefix is gone by the time
  // the Worker sees it; a Cloudflare route on the apex keeps it. Both work.
  eq(routeOf("/api/gift-card-balance"), "/gift-card-balance", "routeOf strips the /api prefix");
  eq(routeOf("/gift-card-balance"), "/gift-card-balance", "routeOf accepts the proxied path");
  eq(routeOf("/api/checkout/"), "/checkout", "routeOf ignores a trailing slash");
  eq(routeOf("/api"), "/checkout", "the bare proxy target is still checkout");
  eq(routeOf("/apifoo"), "/apifoo", "routeOf does not strip a prefix that merely starts with /api");

  const notFound = await worker.fetch(post("/api/nope", {}), env, noCtx);
  eq(notFound.status, 404, "an unknown route is a 404");
  eq((await notFound.json()).error, "Not Found", "...as JSON, not an HTML error page");
  eq(
    notFound.headers.get("Cache-Control"),
    "no-store",
    "every JSON response is Cache-Control: no-store (C-3)"
  );
  eq(notFound.headers.get("Vary"), "Origin", "every response varies on Origin");

  for (const route of [
    "/api/checkout",
    "/api/gift-card-balance",
    "/api/stripe-webhook",
    "/api/order-status",
    "/api/restock"
  ]) {
    const preflight = await worker.fetch(
      new Request(`https://yallternativeliving.com${route}`, {
        method: "OPTIONS",
        headers: { Origin: "https://yallternativeliving.com" }
      }),
      env,
      noCtx
    );
    eq(preflight.status, 204, `OPTIONS ${route} is a 204 preflight`);
    eq(
      preflight.headers.get("Access-Control-Allow-Origin"),
      "https://yallternativeliving.com",
      `OPTIONS ${route} echoes the allowed origin`
    );
  }

  const wrongMethod = await worker.fetch(
    new Request("https://yallternativeliving.com/api/restock", { method: "GET" }),
    env,
    noCtx
  );
  eq(wrongMethod.status, 405, "GET on a POST-only route is a 405");

  const hostile = await worker.fetch(
    post("/api/order-status", {}, { Origin: "https://evil.example" }),
    env,
    noCtx
  );
  eq(hostile.status, 403, "a cross-site Origin is refused on every route");
  eq(
    hostile.headers.get("Access-Control-Allow-Origin"),
    "https://yallternativeliving.com",
    "...and the refusal does not echo the attacker's origin back"
  );
}

/* ==========================================================================
   10. POST /api/gift-card-balance
   ========================================================================== */

async function testBalanceRoute() {
  console.log("\n10. POST /api/gift-card-balance");
  const worker = (await import("../workers/checkout.js")).default;
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const env = await makeRouteEnv();
  await giftCardLedger(env, "YALL-BAL1-BAL1-BAL1").issue({ initialCents: 5000, source: "test" });

  const found = await worker.fetch(
    post("/api/gift-card-balance", { code: "yall-bal1-bal1-bal1" }),
    env,
    noCtx
  );
  const foundBody = await found.json();
  eq(found.status, 200, "a real code returns 200");
  eq(foundBody.valid, true, "...with valid: true");
  eq(foundBody.balanceCents, 5000, "...the ledger balance in cents");
  eq(foundBody.formattedBalance, "$50", "...a formatted balance for the drawer");
  eq(foundBody.code, "YALL-BAL1-BAL1-BAL1", "...and the canonical code, upper-cased");
  eq(
    found.headers.get("Cache-Control"),
    "no-store",
    "a balance is never cached (C-3: the service worker served one shopper's card to another)"
  );

  const unknown = await worker.fetch(
    post("/api/gift-card-balance", { code: "YALL-ZZZZ-ZZZZ-ZZZZ" }),
    env,
    noCtx
  );
  eq(unknown.status, 404, "an unknown code is a 404");
  const { GENERIC_NOT_FOUND } = await import("../workers/routes/gift-card-balance.js");
  eq(
    (await unknown.json()).error,
    GENERIC_NOT_FOUND,
    "...with the same generic sentence a spent card gets, so the endpoint confirms nothing"
  );

  // Spend the card down to nothing; it must become indistinguishable from a
  // code that never existed.
  await giftCardLedger(env, "YALL-BAL1-BAL1-BAL1").reserve({ sessionId: "cs_spend", cents: 5000 });
  await giftCardLedger(env, "YALL-BAL1-BAL1-BAL1").commit({ sessionId: "cs_spend" });
  const spent = await worker.fetch(
    post("/api/gift-card-balance", { code: "YALL-BAL1-BAL1-BAL1" }),
    env,
    noCtx
  );
  eq(spent.status, 404, "a fully spent card answers exactly like an unknown one");
  eq((await spent.json()).error, GENERIC_NOT_FOUND, "...same sentence, no oracle");

  const malformed = await worker.fetch(
    post("/api/gift-card-balance", { code: "PROMO2026" }),
    env,
    noCtx
  );
  eq(malformed.status, 404, "a malformed code is refused");
  assert(
    /YALL-XXXX-XXXX-XXXX/.test((await malformed.json()).error),
    "...with the format, which is a typo the shopper can fix and reveals nothing"
  );

  // Rate limit: 10 a minute per IP, then 429. The eleventh request is the one
  // that must be refused.
  const limited = await makeRouteEnv();
  let statuses = [];
  await withFrozenNow(1_700_000_000_000, async () => {
    for (let i = 0; i < 12; i++) {
      const res = await worker.fetch(
        post(
          "/api/gift-card-balance",
          { code: "YALL-RATE-RATE-RATE" },
          { "X-Forwarded-For": "203.0.113.9" }
        ),
        limited,
        noCtx
      );
      statuses.push(res.status);
    }
    eq(
      statuses.slice(0, 10).every((s) => s === 404),
      true,
      "the first ten lookups are answered"
    );
    eq(statuses.slice(10), [429, 429], "the eleventh and twelfth are rate-limited");

    const otherIp = await worker.fetch(
      post(
        "/api/gift-card-balance",
        { code: "YALL-RATE-RATE-RATE" },
        { "X-Forwarded-For": "198.51.100.4" }
      ),
      limited,
      noCtx
    );
    eq(otherIp.status, 404, "the limit is per IP, not global");
  });

  const unbound = await makeRouteEnv({ GIFT_CARD_LEDGER: undefined });
  const guarded = await worker.fetch(
    post("/api/gift-card-balance", { code: "YALL-BAL1-BAL1-BAL1" }),
    unbound,
    noCtx
  );
  eq(guarded.status, 503, "with no ledger binding the route is 503, not a false 'not found'");
}

/* ==========================================================================
   11. POST /api/stripe-webhook
   ========================================================================== */

async function testWebhookRoute() {
  console.log("\n11. POST /api/stripe-webhook");
  const worker = (await import("../workers/checkout.js")).default;
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { verifyStripeSignature } = await import("../workers/routes/stripe-webhook.js");
  const { getEvent } = await import("../workers/state/webhook-events.js");

  /* --- signature verification (ported from the Netlify function's tests) --- */
  const body = JSON.stringify({ id: "evt_sig", type: "ping" });
  const parsed = await verifyStripeSignature(
    body,
    signStripeWebhook(body, WEBHOOK_SECRET),
    WEBHOOK_SECRET
  );
  eq(parsed.id, "evt_sig", "a correctly signed body verifies and parses");

  await throwsAsync(
    () => verifyStripeSignature(body, signStripeWebhook(body, "whsec_wrong"), WEBHOOK_SECRET),
    "Signature mismatch",
    "a body signed with the wrong secret is rejected"
  );
  await throwsAsync(
    () =>
      verifyStripeSignature(`${body} `, signStripeWebhook(body, WEBHOOK_SECRET), WEBHOOK_SECRET),
    "Signature mismatch",
    "a tampered body is rejected"
  );
  await throwsAsync(
    () => verifyStripeSignature(body, null, WEBHOOK_SECRET),
    "Missing Stripe-Signature",
    "a missing signature header is rejected"
  );
  await throwsAsync(
    () => verifyStripeSignature(body, `t=${Math.floor(Date.now() / 1000)},v1=`, WEBHOOK_SECRET),
    "Signature mismatch",
    "an empty v1 signature is rejected"
  );
  await throwsAsync(
    () => verifyStripeSignature(body, "not-a-header", WEBHOOK_SECRET),
    "Malformed Stripe-Signature",
    "a malformed signature header is rejected"
  );
  await throwsAsync(
    () =>
      verifyStripeSignature(
        body,
        signStripeWebhook(body, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 4000),
        WEBHOOK_SECRET
      ),
    "outside tolerance",
    "a captured payload replayed an hour later is rejected"
  );
  await throwsAsync(
    () => verifyStripeSignature(body, signStripeWebhook(body, WEBHOOK_SECRET), ""),
    "STRIPE_WEBHOOK_SECRET is not configured",
    "no configured secret means no verification, and no processing"
  );

  const env = await makeRouteEnv();
  const badSig = await worker.fetch(
    post("/api/stripe-webhook", body, { "Stripe-Signature": "t=1,v1=deadbeef" }),
    env,
    noCtx
  );
  eq(badSig.status, 400, "the route rejects a forged signature with a 400");
  eq(
    (await badSig.json()).error,
    "Invalid signature",
    "...and one fixed string, so the reason is not an oracle"
  );

  /* --- purchase: issue on the ledger and email both parties ------------- */
  const purchase = {
    id: "evt_purchase_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_purchase_1",
        payment_status: "paid",
        customer_details: { email: "buyer@example.com" },
        metadata: {
          gift_card_1_amount_cents: "5000",
          gift_card_1_qty: "2",
          gift_card_1_recipient: "friend@example.com",
          gift_card_1_sender: "Sam <script>",
          gift_card_1_message: "Enjoy!"
        }
      }
    }
  };
  const purchaseBody = JSON.stringify(purchase);
  const purchaseEnv = await makeRouteEnv();
  const emails = [];
  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        emails.push({ ...JSON.parse(opts.body), key: opts.headers["Idempotency-Key"] });
        return { ok: true, status: 200, json: async () => ({ id: "email_1" }) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", purchaseBody, {
          "Stripe-Signature": signStripeWebhook(purchaseBody, WEBHOOK_SECRET)
        }),
        purchaseEnv,
        noCtx
      );
      eq(res.status, 200, "a gift-card purchase is processed");
    }
  );

  const cardEmails = emails.filter(
    (e) => !e.key.startsWith("owner-order-email-") && !e.key.startsWith("buyer-order-confirm-")
  );
  eq(cardEmails.length, 4, "two cards mean two recipient emails and two buyer receipts");
  const recipientEmails = cardEmails.filter((e) => e.to === "friend@example.com");
  eq(recipientEmails.length, 2, "both cards reach the recipient");
  assert(
    recipientEmails.every((e) => /YALL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.test(e.html)),
    "each email carries a code in the YALL-XXXX-XXXX-XXXX format"
  );
  assert(
    recipientEmails.every((e) => e.html.includes("Sam &lt;script&gt;")),
    "the sender's name is HTML-escaped into the email"
  );
  assert(
    recipientEmails.every((e) => !e.html.includes("<script>")),
    "...so no raw tag from client input reaches the recipient's inbox"
  );
  assert(
    emails.every((e) => typeof e.key === "string" && e.key.includes("cs_purchase_1")),
    "every send carries a per-session, per-unit idempotency key"
  );

  const codes = recipientEmails.map(
    (e) => /YALL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.exec(e.html)[0]
  );
  assert(codes[0] !== codes[1], "two units of one line get two different codes");
  for (const code of codes) {
    const snapshot = await giftCardLedger(purchaseEnv, code).getBalance();
    eq(snapshot.balanceCents, 5000, `the ledger issued ${code} with the paid amount`);
    eq(snapshot.recipientEmail, "friend@example.com", "...against the recipient it was bought for");
  }

  /* --- exactly-once: the same event again does nothing ------------------ */
  const replayEmails = [];
  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        replayEmails.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", purchaseBody, {
          "Stripe-Signature": signStripeWebhook(purchaseBody, WEBHOOK_SECRET)
        }),
        purchaseEnv,
        noCtx
      );
      eq(res.status, 200, "a redelivered event still answers 200 (or Stripe retries forever)");
      eq((await res.json()).duplicate, true, "...and says it was a duplicate");
    }
  );
  eq(replayEmails.length, 0, "a redelivered event sends no second copy of anything");
  const claim = await getEvent(purchaseEnv.STATE_DB, "evt_purchase_1");
  eq(claim.status, "done", "the first delivery marked the event done");

  /* --- codes are derived, so a fresh ledger re-derives the same ones ---- */
  const { deriveGiftCardCode } = await import("../workers/routes/gift-cards.js");
  eq(
    await deriveGiftCardCode("cs_purchase_1", "1-1", WEBHOOK_SECRET),
    codes[0],
    "the code is a deterministic function of (session, unit, signing secret)"
  );
  assert(
    (await deriveGiftCardCode("cs_purchase_1", "1-1", "whsec_other")) !== codes[0],
    "...and of the secret, so a leaked session id does not reveal the code"
  );

  /* --- redemption: paying commits the hold ----------------------------- */
  const spendEnv = await makeRouteEnv();
  await giftCardLedger(spendEnv, "YALL-SPND-SPND-SPND").issue({
    initialCents: 5000,
    recipientEmail: "holder@example.com",
    source: "test"
  });
  await giftCardLedger(spendEnv, "YALL-SPND-SPND-SPND").reserve({
    sessionId: "cs_spend_1",
    cents: 2000
  });
  const completed = {
    id: "evt_spend_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_spend_1",
        payment_status: "paid",
        customer_details: { email: "holder@example.com" },
        metadata: {
          gift_card_redeemed_code: "YALL-SPND-SPND-SPND",
          gift_card_amount_applied_cents: "2000"
        }
      }
    }
  };
  const completedBody = JSON.stringify(completed);
  const spendEmails = [];
  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        const key = (opts.headers && opts.headers["Idempotency-Key"]) || "";
        spendEmails.push({ ...JSON.parse(opts.body), key });
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", completedBody, {
          "Stripe-Signature": signStripeWebhook(completedBody, WEBHOOK_SECRET)
        }),
        spendEnv,
        noCtx
      );
      eq(res.status, 200, "a paid order that used a gift card is processed");
    }
  );
  const afterSpend = await giftCardLedger(spendEnv, "YALL-SPND-SPND-SPND").getBalance();
  eq(afterSpend.balanceCents, 3000, "the balance is down by what was spent");
  eq(afterSpend.pendingCents, 0, "nothing is still held");
  eq(afterSpend.spentCents, 2000, "the hold became a permanent debit");
  const cardHolderEmails = spendEmails.filter(
    (e) => e.to === "holder@example.com" && !String(e.key || "").startsWith("buyer-order-confirm-")
  );
  eq(cardHolderEmails.length, 1, "the card holder is told what is left");
  assert(cardHolderEmails[0].subject.includes("$30.00"), "...and the email quotes the new balance");

  /* --- settle: the hold is charged at what Stripe APPLIED, not what was
     asked. The coupon discounts line items only; if Stripe applied less than
     the hold (a shipping-inclusive hold from an older client, a re-priced
     cart), the difference goes back to the card in the same transaction. --- */
  const OWNER = "owner@example.test";
  const settleEnv = await makeRouteEnv({ ORDER_NOTIFY_EMAIL: OWNER });
  await giftCardLedger(settleEnv, "YALL-STTL-STTL-STTL").issue({
    initialCents: 5000,
    recipientEmail: "holder@example.com",
    source: "test"
  });
  await giftCardLedger(settleEnv, "YALL-STTL-STTL-STTL").reserve({
    sessionId: "cs_settle_1",
    cents: 2000
  });
  const settleEvent = (id) =>
    JSON.stringify({
      id,
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_settle_1",
          payment_status: "paid",
          customer_details: { email: "holder@example.com" },
          total_details: { amount_discount: 1500, amount_shipping: 1000, amount_tax: 0 },
          metadata: {
            gift_card_redeemed_code: "YALL-STTL-STTL-STTL",
            gift_card_amount_applied_cents: "2000"
          }
        }
      }
    });
  const settleEmails = [];
  const resendOnly = async (url, opts) => {
    if (url.includes("api.resend.com")) {
      const mail = JSON.parse(opts.body);
      const key = (opts.headers && opts.headers["Idempotency-Key"]) || "";
      if (mail.to !== OWNER && !String(key).startsWith("buyer-order-confirm-")) {
        settleEmails.push(mail);
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
    return null;
  };
  for (const evtId of ["evt_settle_1", "evt_settle_1_redelivered"]) {
    const body = settleEvent(evtId);
    await withFetch(resendOnly, async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", body, {
          "Stripe-Signature": signStripeWebhook(body, WEBHOOK_SECRET)
        }),
        settleEnv,
        noCtx
      );
      eq(res.status, 200, `${evtId}: a session Stripe discounted below the hold is processed`);
    });
  }
  const afterSettle = await giftCardLedger(settleEnv, "YALL-STTL-STTL-STTL").getBalance();
  eq(afterSettle.spentCents, 1500, "the card is debited what Stripe actually applied");
  eq(afterSettle.balanceCents, 3500, "the 500 Stripe never applied is spendable again");
  eq(afterSettle.pendingCents, 0, "and nothing is still held");
  eq(settleEmails.length, 1, "one balance email, even across a redelivered event");
  assert(settleEmails[0].subject.includes("$35.00"), "...quoting the settled balance");
  eq(
    (await giftCardLedger(settleEnv, "YALL-STTL-STTL-STTL").audit()).ok,
    true,
    "ledger reconciles"
  );

  /* --- delayed payment: nothing is minted or debited until the money
     clears. `completed` with payment_status "unpaid" is recorded and
     skipped; `async_payment_succeeded` then runs the whole fulfilment;
     `async_payment_failed` is an expiry. --- */
  const asyncEnv = await makeRouteEnv({ ORDER_NOTIFY_EMAIL: OWNER });
  await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").issue({
    initialCents: 3000,
    recipientEmail: "holder@example.com",
    source: "test"
  });
  await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").reserve({
    sessionId: "cs_async_1",
    cents: 1000
  });
  const asyncSession = (payment_status) => ({
    id: "cs_async_1",
    payment_status,
    customer_details: { email: "buyer@example.com" },
    metadata: {
      gift_card_redeemed_code: "YALL-ASYN-ASYN-ASYN",
      gift_card_amount_applied_cents: "1000",
      gift_card_1_amount_cents: "2500",
      gift_card_1_recipient: "friend@example.com",
      gift_card_1_sender: "Sam"
    }
  });
  const asyncEmails = [];
  const resendForAsync = async (url, opts) => {
    if (url.includes("api.resend.com")) {
      const mail = JSON.parse(opts.body);
      if (mail.to !== OWNER) asyncEmails.push(mail);
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (url.includes("/v1/coupons/") && opts.method === "DELETE") {
      return { ok: true, status: 200, json: async () => ({ deleted: true }) };
    }
    return null;
  };
  const unpaidBody = JSON.stringify({
    id: "evt_async_unpaid",
    type: "checkout.session.completed",
    data: { object: asyncSession("unpaid") }
  });
  await withFetch(resendForAsync, async () => {
    const res = await worker.fetch(
      post("/api/stripe-webhook", unpaidBody, {
        "Stripe-Signature": signStripeWebhook(unpaidBody, WEBHOOK_SECRET)
      }),
      asyncEnv,
      noCtx
    );
    eq(res.status, 200, "an unpaid completion is acknowledged, not retried");
  });
  let asyncState = await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").getBalance();
  eq(asyncState.pendingCents, 1000, "unpaid: the hold is still a hold");
  eq(asyncState.spentCents, 0, "unpaid: nothing was debited");
  eq(asyncEmails.length, 0, "unpaid: no gift card was minted or emailed");

  const paidBody = JSON.stringify({
    id: "evt_async_paid",
    type: "checkout.session.async_payment_succeeded",
    data: { object: asyncSession("paid") }
  });
  await withFetch(resendForAsync, async () => {
    const res = await worker.fetch(
      post("/api/stripe-webhook", paidBody, {
        "Stripe-Signature": signStripeWebhook(paidBody, WEBHOOK_SECRET)
      }),
      asyncEnv,
      noCtx
    );
    eq(res.status, 200, "the delayed payment clearing is processed");
  });
  asyncState = await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").getBalance();
  eq(asyncState.pendingCents, 0, "paid: the hold is settled");
  eq(asyncState.spentCents, 1000, "paid: the card is debited");
  assert(
    asyncEmails.some((m) => String(m.to).includes("friend@")),
    "paid: the purchased card reaches its recipient"
  );
  assert(
    asyncEmails.some((m) => String(m.subject).includes("$20.00")),
    "paid: the spent card's holder is told the new balance"
  );

  await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").reserve({
    sessionId: "cs_async_2",
    cents: 500
  });
  const failedBody = JSON.stringify({
    id: "evt_async_failed",
    type: "checkout.session.async_payment_failed",
    data: {
      object: {
        id: "cs_async_2",
        payment_status: "unpaid",
        metadata: {
          gift_card_redeemed_code: "YALL-ASYN-ASYN-ASYN",
          gift_card_amount_applied_cents: "500",
          gift_card_ephemeral_coupon_id: "coupon_async_failed"
        }
      }
    }
  });
  await withFetch(resendForAsync, async (calls) => {
    const res = await worker.fetch(
      post("/api/stripe-webhook", failedBody, {
        "Stripe-Signature": signStripeWebhook(failedBody, WEBHOOK_SECRET)
      }),
      asyncEnv,
      noCtx
    );
    eq(res.status, 200, "a failed delayed payment is processed");
    assert(
      calls.some((c) => c.url.includes("coupon_async_failed") && c.opts.method === "DELETE"),
      "failed: the ephemeral coupon is deleted"
    );
  });
  asyncState = await giftCardLedger(asyncEnv, "YALL-ASYN-ASYN-ASYN").getBalance();
  eq(asyncState.pendingCents, 0, "failed: the hold is released");
  eq(asyncState.balanceCents, 2000, "failed: the money is spendable again");

  /* --- expiry: the hold goes back and the coupon is deleted ------------- */
  const expireEnv = await makeRouteEnv();
  await giftCardLedger(expireEnv, "YALL-EXPR-EXPR-EXPR").issue({
    initialCents: 4000,
    source: "test"
  });
  await giftCardLedger(expireEnv, "YALL-EXPR-EXPR-EXPR").reserve({
    sessionId: "cs_expire_1",
    cents: 1500
  });
  const expired = {
    id: "evt_expire_1",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_expire_1",
        metadata: {
          gift_card_redeemed_code: "YALL-EXPR-EXPR-EXPR",
          gift_card_amount_applied_cents: "1500",
          gift_card_ephemeral_coupon_id: "coupon_abandoned"
        }
      }
    }
  };
  const expiredBody = JSON.stringify(expired);
  await withFetch(
    async (url, opts) => {
      if (url.includes("/v1/coupons/") && opts.method === "DELETE") {
        return { ok: true, status: 200, json: async () => ({ deleted: true }) };
      }
      return null;
    },
    async (calls) => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", expiredBody, {
          "Stripe-Signature": signStripeWebhook(expiredBody, WEBHOOK_SECRET)
        }),
        expireEnv,
        noCtx
      );
      eq(res.status, 200, "an expired session is processed");
      assert(
        calls.some((c) => c.url.includes("coupon_abandoned") && c.opts.method === "DELETE"),
        "the ephemeral coupon an abandoned checkout left behind is deleted"
      );
    }
  );
  const afterExpiry = await giftCardLedger(expireEnv, "YALL-EXPR-EXPR-EXPR").getBalance();
  eq(afterExpiry.balanceCents, 4000, "an abandoned checkout puts the whole hold back");
  eq(afterExpiry.pendingCents, 0, "...and holds nothing");

  /* --- refund: the card share comes back on a FULL refund only, once (H-5,
     readiness audit 2026-09-08). The charge is the cash half; a partial cash
     refund is an instruction about the cash, and restoring the same amount
     to the card as well paid the shopper twice. --- */
  const refundEnv = await makeRouteEnv();
  await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").issue({
    initialCents: 5000,
    recipientEmail: "holder@example.com",
    source: "test"
  });
  await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").reserve({
    sessionId: "cs_refund_1",
    cents: 3000
  });
  await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").commit({ sessionId: "cs_refund_1" });

  const refundSession = {
    id: "cs_refund_1",
    metadata: {
      gift_card_redeemed_code: "YALL-RFND-RFND-RFND",
      gift_card_amount_applied_cents: "3000"
    }
  };
  const stripeForRefunds = async (url) => {
    if (url.includes("/checkout/sessions?payment_intent=")) {
      return { ok: true, status: 200, json: async () => ({ data: [refundSession] }) };
    }
    if (url.includes("api.resend.com")) {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    return null;
  };

  // The order was $50: $30 on the card (committed above) and a $20 charge.
  // A $10 partial refund of the charge is cash back, and ONLY cash back.
  const partial = {
    id: "evt_refund_1",
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_1",
        payment_intent: "pi_1",
        amount: 2000,
        amount_refunded: 1000,
        refunded: false
      }
    }
  };
  const partialBody = JSON.stringify(partial);
  await withFetch(stripeForRefunds, async () => {
    const res = await worker.fetch(
      post("/api/stripe-webhook", partialBody, {
        "Stripe-Signature": signStripeWebhook(partialBody, WEBHOOK_SECRET)
      }),
      refundEnv,
      noCtx
    );
    eq(res.status, 200, "a partial refund is processed");
  });
  eq(
    (await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").getBalance()).balanceCents,
    2000,
    "a $10 cash refund puts nothing back on the card -- the shopper got $10, not $20"
  );

  // The charge refunded in full: the whole card share comes back.
  const grown = {
    id: "evt_refund_2",
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_1",
        payment_intent: "pi_1",
        amount: 2000,
        amount_refunded: 2000,
        refunded: true
      }
    }
  };
  const grownBody = JSON.stringify(grown);
  await withFetch(stripeForRefunds, async () => {
    const res = await worker.fetch(
      post("/api/stripe-webhook", grownBody, {
        "Stripe-Signature": signStripeWebhook(grownBody, WEBHOOK_SECRET)
      }),
      refundEnv,
      noCtx
    );
    eq(res.status, 200, "a full refund of the charge is processed");
  });
  eq(
    (await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").getBalance()).balanceCents,
    5000,
    "a full refund restores exactly what the card paid, once"
  );

  // A THIRD delivery of the same money must move nothing at all.
  const again = {
    id: "evt_refund_3",
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_1",
        payment_intent: "pi_1",
        amount: 2000,
        amount_refunded: 2000,
        refunded: true
      }
    }
  };
  const againBody = JSON.stringify(again);
  await withFetch(stripeForRefunds, async () => {
    await worker.fetch(
      post("/api/stripe-webhook", againBody, {
        "Stripe-Signature": signStripeWebhook(againBody, WEBHOOK_SECRET)
      }),
      refundEnv,
      noCtx
    );
  });
  eq(
    (await giftCardLedger(refundEnv, "YALL-RFND-RFND-RFND").getBalance()).balanceCents,
    5000,
    "a re-delivered refund event mints no money"
  );

  /* --- split-tender refund: cash refunds do not duplicate to gift card (R1) -- */
  {
    const splitEnv = await makeRouteEnv();
    const splitCardCode = "YALL-SPLT-RFND-CARD";
    await giftCardLedger(splitEnv, splitCardCode).issue({
      initialCents: 5000,
      recipientEmail: "holder@example.com",
      source: "test"
    });
    // Order: $20 gift card applied + $30 cash paid = $50 total
    await giftCardLedger(splitEnv, splitCardCode).reserve({
      sessionId: "cs_split_refund",
      cents: 2000
    });
    await giftCardLedger(splitEnv, splitCardCode).commit({ sessionId: "cs_split_refund" });
    // Balance is now 3000 cents (5000 - 2000)
    eq((await giftCardLedger(splitEnv, splitCardCode).getBalance()).balanceCents, 3000);

    const splitSession = {
      id: "cs_split_refund",
      amount_total: 3000,
      metadata: {
        gift_card_redeemed_code: splitCardCode,
        gift_card_amount_applied_cents: "2000"
      }
    };

    const stripeForSplitRefunds = async (url) => {
      if (url.includes("/checkout/sessions?payment_intent=")) {
        return { ok: true, status: 200, json: async () => ({ data: [splitSession] }) };
      }
      if (url.includes("api.resend.com")) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    };

    // 1. Partial cash refund: $10 refunded to credit card (cashPaid = $30).
    // refundedCents ($10) <= cashPaidCents ($30) -> $0 restorable to gift card.
    const partialCashRefund = {
      id: "evt_split_rfnd_1",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_split_1",
          payment_intent: "pi_split_1",
          amount: 3000,
          amount_refunded: 1000,
          refunded: false
        }
      }
    };
    const partialBody = JSON.stringify(partialCashRefund);
    await withFetch(stripeForSplitRefunds, async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", partialBody, {
          "Stripe-Signature": signStripeWebhook(partialBody, WEBHOOK_SECRET)
        }),
        splitEnv,
        noCtx
      );
      eq(res.status, 200, "partial cash refund webhook is processed");
    });
    eq(
      (await giftCardLedger(splitEnv, splitCardCode).getBalance()).balanceCents,
      3000,
      "partial cash refund ($10) does NOT restore to gift card (cashPaid covers it)"
    );

    // 2. Full cash refund: the $30 charge refunded in full is "undo the
    // order", and only then does the $20 card share come back.
    const fullCashRefund = {
      id: "evt_split_rfnd_2",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_split_1",
          payment_intent: "pi_split_1",
          amount: 3000,
          amount_refunded: 3000,
          refunded: true
        }
      }
    };
    const fullBody = JSON.stringify(fullCashRefund);
    await withFetch(stripeForSplitRefunds, async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", fullBody, {
          "Stripe-Signature": signStripeWebhook(fullBody, WEBHOOK_SECRET)
        }),
        splitEnv,
        noCtx
      );
      eq(res.status, 200, "full cash refund webhook is processed");
    });
    eq(
      (await giftCardLedger(splitEnv, splitCardCode).getBalance()).balanceCents,
      5000,
      "a full cash refund restores the whole $20 card share, once"
    );

    // 3. Stripe never refunds more than the charge, so there is no "excess"
    // case: a redelivery of the full refund is the only thing that can follow,
    // and it must move nothing.
    const redelivered = {
      id: "evt_split_rfnd_3",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_split_1",
          payment_intent: "pi_split_1",
          amount: 3000,
          amount_refunded: 3000,
          refunded: true
        }
      }
    };
    const redeliveredBody = JSON.stringify(redelivered);
    await withFetch(stripeForSplitRefunds, async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", redeliveredBody, {
          "Stripe-Signature": signStripeWebhook(redeliveredBody, WEBHOOK_SECRET)
        }),
        splitEnv,
        noCtx
      );
      eq(res.status, 200, "a redelivered full refund is acknowledged");
    });
    eq(
      (await giftCardLedger(splitEnv, splitCardCode).getBalance()).balanceCents,
      5000,
      "...and restores nothing twice"
    );
  }

  /* --- unpaid session gating: settleRedemption & issuePurchasedCards (R1) -- */
  {
    const unpaidEnv = await makeRouteEnv();
    const cardCode = "YALL-UNPD-UNPD-UNPD";
    await giftCardLedger(unpaidEnv, cardCode).issue({
      initialCents: 5000,
      recipientEmail: "holder@example.com",
      source: "test"
    });
    await giftCardLedger(unpaidEnv, cardCode).reserve({
      sessionId: "cs_unpaid_1",
      cents: 2000
    });
    // Hold is active: balance 3000, pending 2000, spent 0
    let cardState = await giftCardLedger(unpaidEnv, cardCode).getBalance();
    eq(cardState.balanceCents, 3000);
    eq(cardState.pendingCents, 2000);

    const unpaidSession = {
      id: "evt_unpaid_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_unpaid_1",
          payment_status: "unpaid",
          customer_details: { email: "buyer@example.com" },
          metadata: {
            gift_card_redeemed_code: cardCode,
            gift_card_amount_applied_cents: "2000",
            gift_card_1_amount_cents: "2500",
            gift_card_1_qty: "1",
            gift_card_1_recipient: "friend@example.com",
            gift_card_1_sender: "Buyer",
            gift_card_1_message: "Here is your gift"
          }
        }
      }
    };
    const unpaidBody = JSON.stringify(unpaidSession);
    const emailedList = [];
    await withFetch(
      async (url, opts) => {
        if (url.includes("api.resend.com")) {
          emailedList.push(JSON.parse(opts.body));
          return { ok: true, status: 200, json: async () => ({ id: "email_unpaid" }) };
        }
        return null;
      },
      async () => {
        const res = await worker.fetch(
          post("/api/stripe-webhook", unpaidBody, {
            "Stripe-Signature": signStripeWebhook(unpaidBody, WEBHOOK_SECRET)
          }),
          unpaidEnv,
          noCtx
        );
        eq(res.status, 200, "webhook acknowledges unpaid checkout.session.completed");
      }
    );

    // Assert settleRedemption did not commit:
    cardState = await giftCardLedger(unpaidEnv, cardCode).getBalance();
    eq(cardState.balanceCents, 3000, "balance remained held, not committed");
    eq(cardState.pendingCents, 2000, "hold remains pending on unpaid session");
    eq(cardState.spentCents, 0, "no funds were permanently debited");

    // Assert issuePurchasedCards did not issue cards or send emails:
    eq(emailedList.length, 0, "no gift card emails sent on unpaid session");

    // Direct function verification with processStripeEvent:
    const { processStripeEvent } = await import("../workers/routes/stripe-webhook.js");
    const outcome = await processStripeEvent(unpaidSession, unpaidEnv, noCtx);
    eq(outcome.redemption, null, "settleRedemption returns null when session is unpaid");
    assert(
      Array.isArray(outcome.issued) && outcome.issued.length === 0,
      "issuePurchasedCards returns [] when session is unpaid"
    );
    eq(
      outcome.giftCardHold && outcome.giftCardHold.extended,
      true,
      "unpaid single-card session extends the gift-card hold"
    );
    eq(
      outcome.giftCardHold && outcome.giftCardHold.cents,
      2000,
      "unpaid single-card hold extension reports reserved cents"
    );
    assert(
      outcome.giftCardHold &&
        outcome.giftCardHold.expiresAt >= Date.now() + 13 * 24 * 60 * 60 * 1000,
      "unpaid single-card hold expiry is extended to ~14 days"
    );

    // Multi-card unpaid session: extends every gift card in gift_card_redemptions
    const multiUnpaidEnv = await makeRouteEnv();
    const mc1 = "YALL-UNPD-0001-AAAA";
    const mc2 = "YALL-UNPD-0002-BBBB";
    await giftCardLedger(multiUnpaidEnv, mc1).issue({
      initialCents: 3000,
      recipientEmail: "holder1@example.com",
      source: "test"
    });
    await giftCardLedger(multiUnpaidEnv, mc2).issue({
      initialCents: 4000,
      recipientEmail: "holder2@example.com",
      source: "test"
    });
    await giftCardLedger(multiUnpaidEnv, mc1).reserve({
      sessionId: "cs_unpaid_multi",
      cents: 1200
    });
    await giftCardLedger(multiUnpaidEnv, mc2).reserve({
      sessionId: "cs_unpaid_multi",
      cents: 1800
    });
    const multiUnpaidEvent = {
      id: "evt_unpaid_multi",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_unpaid_multi",
          payment_status: "unpaid",
          customer_details: { email: "buyer@example.com" },
          metadata: {
            gift_card_redemptions: JSON.stringify([
              { c: mc1, a: 1200, g: 1200, s: 0 },
              { c: mc2, a: 1800, g: 1800, s: 0 }
            ]),
            gift_card_amount_applied_cents: "3000"
          }
        }
      }
    };
    const multiOutcome = await processStripeEvent(multiUnpaidEvent, multiUnpaidEnv, noCtx);
    assert(
      Array.isArray(multiOutcome.giftCardHolds) && multiOutcome.giftCardHolds.length === 2,
      "unpaid multi-card session populates giftCardHolds for every redeemed card"
    );
    eq(
      multiOutcome.giftCardHolds.map((h) => [h.extended, h.cents]),
      [
        [true, 1200],
        [true, 1800]
      ],
      "unpaid multi-card session extends each card's hold"
    );
    eq(
      multiOutcome.giftCardHold,
      multiOutcome.giftCardHolds[0],
      "unpaid multi-card session mirrors first hold in outcome.giftCardHold"
    );

    // Error propagation: when giftCardLedger().extend() throws, processStripeEvent
    // rethrows a gift-card-hold error carrying error.partial with prior outcome.
    const failingLedgerEnv = await makeRouteEnv({
      GIFT_CARD_LEDGER: {
        idFromName: (name) => ({ name }),
        get: () => ({
          fetch: async () => {
            throw new Error("DO storage offline");
          }
        })
      }
    });
    let caughtExtendErr = null;
    try {
      await processStripeEvent(
        {
          id: "evt_unpaid_fail",
          type: "checkout.session.completed",
          data: {
            object: {
              id: "cs_unpaid_fail",
              payment_status: "unpaid",
              customer_details: { email: "buyer@example.com" },
              metadata: {
                gift_card_redeemed_code: "YALL-FAIL-0001-XXXX",
                gift_card_amount_applied_cents: "1000"
              }
            }
          }
        },
        failingLedgerEnv,
        noCtx
      );
    } catch (err) {
      caughtExtendErr = err;
    }
    assert(Boolean(caughtExtendErr), "unpaid session rethrows when giftCardLedger.extend throws");
    assert(
      caughtExtendErr && /^gift-card-hold:.*DO storage offline/.test(caughtExtendErr.message || ""),
      "thrown error is prefixed with gift-card-hold: and preserves cause message"
    );
    assert(
      caughtExtendErr &&
        caughtExtendErr.partial &&
        caughtExtendErr.partial.deferred === "payment-status-unpaid",
      "thrown error attaches error.partial containing the partial webhook outcome"
    );
  }

  /* --- unrelated events, and the startup guard -------------------------- */
  const ignored = JSON.stringify({ id: "evt_ignored", type: "payment_intent.created", data: {} });
  const ignoredRes = await worker.fetch(
    post("/api/stripe-webhook", ignored, {
      "Stripe-Signature": signStripeWebhook(ignored, WEBHOOK_SECRET)
    }),
    await makeRouteEnv(),
    noCtx
  );
  eq(ignoredRes.status, 200, "an event this shop does not care about is acknowledged, not retried");

  /* STATE_DB (D1) only backs the exactly-once claim table, and every webhook
     effect is idempotent on its own (ledger keyed on session/charge ids,
     Resend idempotency keys). The binding stays commented out in
     wrangler.toml until the owner has run `wrangler d1 create`, so the
     Worker must keep processing events without it rather than 503 -- a 503
     here would mean no gift card is ever fulfilled on a fresh deploy. */
  const unbound = await makeRouteEnv({ STATE_DB: undefined });
  const degraded = await worker.fetch(
    post("/api/stripe-webhook", ignored, {
      "Stripe-Signature": signStripeWebhook(ignored, WEBHOOK_SECRET)
    }),
    unbound,
    noCtx
  );
  eq(
    degraded.status,
    200,
    "with no D1 binding the webhook still processes events (claim table is optional)"
  );
  const degradedBody = await degraded.json();
  eq(degradedBody.received, true, "…and acknowledges the event");
  eq(degradedBody.duplicate, undefined, "…without a claim table it cannot flag duplicates");

  const noLedger = await makeRouteEnv({ GIFT_CARD_LEDGER: undefined });
  const guarded = await worker.fetch(
    post("/api/stripe-webhook", ignored, {
      "Stripe-Signature": signStripeWebhook(ignored, WEBHOOK_SECRET)
    }),
    noLedger,
    noCtx
  );
  eq(
    guarded.status,
    503,
    "with no ledger binding the webhook is 503 -- retryable, so Stripe holds the event"
  );
}

/* ==========================================================================
   12. POST /api/order-status
   ========================================================================== */

async function testOrderStatusRoute() {
  console.log("\n12. POST /api/order-status");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeRouteEnv();

  const session = {
    id: "cs_order_00000001",
    status: "complete",
    payment_status: "paid",
    amount_total: 4238,
    currency: "usd",
    created: 1756700000,
    customer_details: { email: "Shopper@Example.com", phone: "+15551234567" },
    collected_information: {
      shipping_details: {
        name: "A Shopper",
        address: {
          line1: "12 Private Street",
          city: "Landrum",
          state: "SC",
          postal_code: "29356",
          country: "US"
        }
      }
    },
    line_items: { data: [{ description: "Frankincense Salve (2oz)", quantity: 2 }] },
    payment_intent: {
      id: "pi_order_00000001",
      metadata: {
        fulfillment_status: "shipped",
        tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=99",
        shipped_at: "2026-09-01"
      }
    }
  };

  const stripe = async (url) =>
    url.includes("/checkout/sessions/cs_order_00000001")
      ? { ok: true, status: 200, json: async () => session }
      : { ok: false, status: 404, json: async () => ({ error: {} }) };

  let body;
  await withFetch(stripe, async () => {
    const res = await worker.fetch(
      post("/api/order-status", { sessionId: "cs_order_00000001", email: "shopper@example.com" }),
      env,
      noCtx
    );
    eq(res.status, 200, "the right session id with the right email returns the order");
    body = await res.json();
  });
  eq(body.found, true, "found: true");
  eq(body.status, "complete", "the session status is reported");
  eq(body.paymentStatus, "paid", "the payment status is reported");
  eq(body.amountTotal, 4238, "the total is reported in cents");
  eq(body.items, [{ name: "Frankincense Salve (2oz)", quantity: 2 }], "line items name and count");
  eq(body.shipping, { city: "Landrum", state: "SC" }, "only the city and state ship back");
  eq(
    body.fulfillment,
    {
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=99",
      shippedAt: "2026-09-01"
    },
    "the merchant's fulfilment keys are passed through"
  );
  eq(body.delivery, "ship", "the route says how the order reaches its buyer");
  eq(body.pickupMarket, null, "a parcel names no market");
  eq(body.refund, "", "no refund is reported for an untouched charge");
  eq(body.disputed, false, "no dispute is reported for an untouched charge");
  /* The same route for a pick-up that was part refunded and then disputed:
     every word the status page chooses from has to survive the trip. */
  const pickupSession = {
    ...session,
    metadata: { pickup_market: "Merry Little Market (Taylors, SC)" },
    payment_intent: {
      ...session.payment_intent,
      latest_charge: { refunded: false, amount_refunded: 500, disputed: true }
    }
  };
  await withFetch(
    async (url) =>
      url.includes("/checkout/sessions/cs_order_00000001")
        ? { ok: true, status: 200, json: async () => pickupSession }
        : { ok: false, status: 404, json: async () => ({ error: {} }) },
    async () => {
      const res = await worker.fetch(
        post("/api/order-status", { sessionId: "cs_order_00000001", email: "shopper@example.com" }),
        env,
        noCtx
      );
      eq(res.status, 200, "the pick-up variant is found through the route");
      const pickupBody = await res.json();
      eq(pickupBody.delivery, "pickup", "the route reports a pick-up");
      eq(pickupBody.pickupMarket, "Merry Little Market (Taylors, SC)", "...and its market");
      eq(pickupBody.refund, "partial", "...and a part refund");
      eq(pickupBody.disputed, true, "...and an open dispute");
    }
  );
  const serialised = JSON.stringify(body);
  assert(!serialised.includes("12 Private Street"), "the street address is never returned");
  assert(!serialised.includes("+15551234567"), "the phone number is never returned");
  assert(!serialised.includes("@example.com"), "the email is never echoed back");

  await withFetch(stripe, async () => {
    const mismatch = await worker.fetch(
      post("/api/order-status", {
        sessionId: "cs_order_00000001",
        email: "someone-else@example.com"
      }),
      env,
      noCtx
    );
    eq(mismatch.status, 404, "a real session with the wrong email is a 404");
    eq(
      await mismatch.json(),
      { found: false, error: "not_found" },
      "...byte-identical to a session that does not exist, so ids cannot be probed"
    );

    const missing = await worker.fetch(
      post("/api/order-status", {
        sessionId: "cs_does_not_exist_00",
        email: "shopper@example.com"
      }),
      env,
      noCtx
    );
    eq(missing.status, 404, "an unknown session id is a 404");
    eq(await missing.json(), { found: false, error: "not_found" }, "...with the same body");

    const nonsense = await worker.fetch(
      post("/api/order-status", { sessionId: "YL-1234", email: "shopper@example.com" }),
      env,
      noCtx
    );
    eq(nonsense.status, 404, "a made-up order number is a 404 (H-6: it used to be a confirmation)");
  });

  // 5 a minute per IP.
  const limited = await makeRouteEnv();
  const statuses = [];
  await withFrozenNow(1_700_000_000_000, async () => {
    await withFetch(stripe, async () => {
      for (let i = 0; i < 7; i++) {
        const res = await worker.fetch(
          post(
            "/api/order-status",
            { sessionId: "cs_does_not_exist_00", email: "a@b.com" },
            { "X-Forwarded-For": "203.0.113.55" }
          ),
          limited,
          noCtx
        );
        statuses.push(res.status);
      }
    });
  });
  eq(
    statuses.slice(0, 5).every((s) => s === 404),
    true,
    "five lookups a minute are answered"
  );
  eq(statuses.slice(5), [429, 429], "the sixth is rate-limited");
}

/* ==========================================================================
   13. POST /api/restock
   ========================================================================== */

async function testRestockRoute() {
  console.log("\n13. POST /api/restock");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeRouteEnv();

  let sent = null;
  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        sent = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({ id: "email" }) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/restock", { email: "waiting@example.com", product: "Miracle Balm" }),
        env,
        noCtx
      );
      eq(res.status, 200, "a valid restock request is accepted");
      eq((await res.json()).success, true, "...and reports success");
    }
  );
  eq(sent.to, "shop@yallternativeliving.com", "the alert goes to the shop's default address");
  eq(sent.reply_to, "waiting@example.com", "the requester is the reply-to, never the From");
  assert(sent.html.includes("Miracle Balm"), "the product is named in the alert");

  // Honeypot: same shape a person gets, and nothing sent.
  let honeypotSent = false;
  await withFetch(
    async (url) => {
      if (url.includes("api.resend.com")) {
        honeypotSent = true;
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/restock", {
          email: "bot@example.com",
          product: "Anything",
          website_hp: "filled in"
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "a honeypot hit gets the same status a person gets");
      eq((await res.json()).success, true, "...and the same success shape");
    }
  );
  eq(honeypotSent, false, "...but nothing is actually sent");

  const invalid = await worker.fetch(
    post("/api/restock", { email: "not-an-address", product: "x" }),
    env,
    noCtx
  );
  eq(invalid.status, 400, "an address that is not an address is refused");

  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        sent = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      await worker.fetch(
        post("/api/restock", { email: "ok@example.com", product: "<img src=x onerror=1>" }),
        env,
        noCtx
      );
    }
  );
  assert(
    !sent.html.includes("<img src=x") && sent.html.includes("&lt;img src=x onerror=1&gt;"),
    "a product name from the client is HTML-escaped"
  );

  const noKey = await makeRouteEnv({ RESEND_API_KEY: undefined });
  const unavailable = await worker.fetch(
    /* A real catalogue id: the route now refuses products it cannot match,
       so the no-mailer path is reached only with a known product. */
    post("/api/restock", { email: "waiting@example.com", product_id: "miracle-balm" }),
    noKey,
    noCtx
  );
  eq(
    unavailable.status,
    503,
    "with no mailer configured the endpoint says so rather than pretending it recorded the request"
  );
}

/* ==========================================================================
   14. The whole money path, in one go.

   purchase -> issue -> balance -> apply -> reserve -> pay -> commit ->
   balance reduced. Every step goes through the real Worker; the only fakes are
   Stripe and Resend.
   ========================================================================== */

async function testEndToEndMoneyPath() {
  console.log("\n14. End to end: buy a card, spend it, check what is left");
  const worker = (await import("../workers/checkout.js")).default;
  const env = await makeRouteEnv();

  const catalog = {
    products: [
      { id: "lavender-soak", name: "Lavender Soak", price: 18.0, category: "soaks" },
      {
        id: "yallternative-gift-card",
        name: "Digital Gift Card",
        price: 25.0,
        variants: { name: "Amount", options: [{ label: "Preset $25", priceDelta: 0 }] }
      }
    ],
    shop: { freeShippingThreshold: 40 }
  };

  /* 1. Buy a $25 gift card. */
  let giftSessionParams = null;
  await withFetch(
    async (url, opts) => {
      if (url.includes("products.json")) {
        return { ok: true, clone: () => ({ body: null }), json: async () => catalog };
      }
      if (url.includes("/checkout/sessions")) {
        giftSessionParams = new URLSearchParams(opts.body);
        return { ok: true, json: async () => ({ id: "cs_e2e_buy", url: "https://stripe/x" }) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [
            {
              id: "yallternative-gift-card",
              qty: 1,
              variant: "Preset $25",
              giftRecipientEmail: "gift@example.com",
              giftSenderName: "Sam"
            }
          ]
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "e2e: buying a gift card creates a session");
    }
  );
  eq(
    giftSessionParams.get("metadata[gift_card_1_amount_cents]"),
    "2500",
    "e2e: the session records the amount the webhook must put on the card"
  );

  /* 2. Stripe says it was paid. The webhook issues and emails the code. */
  const completed = JSON.stringify({
    id: "evt_e2e_buy",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_e2e_buy",
        payment_status: "paid",
        customer_details: { email: "sam@example.com" },
        metadata: {
          gift_card_1_amount_cents: "2500",
          gift_card_1_recipient: "gift@example.com",
          gift_card_1_sender: "Sam"
        }
      }
    }
  });
  let issuedCode = null;
  await withFetch(
    async (url, opts) => {
      if (url.includes("api.resend.com")) {
        const message = JSON.parse(opts.body);
        if (message.to === "gift@example.com") {
          issuedCode = /YALL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.exec(message.html)[0];
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", completed, {
          "Stripe-Signature": signStripeWebhook(completed, WEBHOOK_SECRET)
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "e2e: the purchase webhook succeeds");
    }
  );
  assert(Boolean(issuedCode), "e2e: the recipient was emailed a code");

  /* 3. The recipient checks the balance on the site. */
  const balanceRes = await worker.fetch(
    post("/api/gift-card-balance", { code: issuedCode }),
    env,
    noCtx
  );
  eq(balanceRes.status, 200, "e2e: the balance route finds the new card");
  eq((await balanceRes.json()).balanceCents, 2500, "e2e: it is worth what was paid for it");

  /* 4. They spend it on an $18 soak (+$10 shipping = $28).
     The $25 card covers the $18 goods + $7 of shipping, leaving $3 due. */
  let couponParams = null;
  let spendSessionParams = null;
  await withFetch(
    async (url, opts) => {
      if (url.includes("products.json")) {
        return { ok: true, clone: () => ({ body: null }), json: async () => catalog };
      }
      if (url.includes("/v1/coupons")) {
        couponParams = new URLSearchParams(opts.body);
        return { ok: true, json: async () => ({ id: "coupon_e2e" }) };
      }
      if (url.includes("/checkout/sessions")) {
        spendSessionParams = new URLSearchParams(opts.body);
        return { ok: true, json: async () => ({ id: "cs_e2e_spend", url: "https://stripe/y" }) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/checkout", {
          items: [{ id: "lavender-soak", qty: 1 }],
          giftCardCode: issuedCode
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "e2e: the card is applied at checkout");
    }
  );
  eq(couponParams.get("amount_off"), "1800", "e2e: coupon covers the $18 goods subtotal");
  eq(
    spendSessionParams.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"),
    "300",
    "e2e: remaining $7 on the card reduces $10 shipping to $3"
  );

  const held = await worker.fetch(post("/api/gift-card-balance", { code: issuedCode }), env, noCtx);
  eq(held.status, 404, "e2e: with all $25 held ($18 goods + $7 shipping), spendable balance is $0");

  /* 5. The order is paid; the hold becomes a debit. */
  const spend = JSON.stringify({
    id: "evt_e2e_spend",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_e2e_spend",
        payment_status: "paid",
        customer_details: { email: "gift@example.com" },
        metadata: {
          gift_card_redeemed_code: issuedCode,
          gift_card_amount_applied_cents: "2500",
          gift_card_redemptions: spendSessionParams.get("metadata[gift_card_redemptions]")
        }
      }
    }
  });
  await withFetch(
    async (url) =>
      url.includes("api.resend.com") ? { ok: true, status: 200, json: async () => ({}) } : null,
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", spend, {
          "Stripe-Signature": signStripeWebhook(spend, WEBHOOK_SECRET)
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "e2e: the paid order commits the hold");
    }
  );

  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const finalState = await giftCardLedger(env, issuedCode).getBalance();
  eq(finalState.balanceCents, 0, "e2e: the full $25 card balance was spent");
  eq(finalState.spentCents, 2500, "e2e: ...and the ledger records the full goods + shipping debit");
  eq(finalState.pendingCents, 0, "e2e: nothing is still held");
  const audit = await giftCardLedger(env, issuedCode).audit();
  eq(audit.ok, true, "e2e: the ledger reconciles against its own append-only history");
}

/* ==========================================================================
   15. Cloudflare Workers routing (replaced retired netlify.toml).
   ========================================================================== */

function testCloudflareRouting() {
  console.log("\n15. Cloudflare routing (wrangler.toml, workers/wrangler.toml, _redirects)");
  const workerWrangler = fs.readFileSync(path.join(ROOT, "workers/wrangler.toml"), "utf8");
  const rootWrangler = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
  const redirects = fs.readFileSync(path.join(ROOT, "_redirects"), "utf8");

  assert(!fs.existsSync(path.join(ROOT, "netlify.toml")), "retired netlify.toml is removed");
  assert(
    /pattern\s*=\s*"yallternativeliving\.com\/api\/\*"/.test(workerWrangler),
    "workers/wrangler.toml attaches yallternativeliving.com/api/* directly"
  );
  assert(
    /compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/.test(workerWrangler),
    'workers/wrangler.toml enables compatibility_flags = ["global_fetch_strictly_public"]'
  );
  const rwfMatch = /^\s*run_worker_first\s*=\s*\[([^\]]*)\]/m.exec(rootWrangler);
  const rwf = rwfMatch ? rwfMatch[1] : "";
  for (const route of ["/porch-light/*", "/404", "/404.html"]) {
    assert(rwf.includes(`"${route}"`), `root wrangler.toml run_worker_first covers ${route}`);
  }
  assert(
    !redirects.includes("/.netlify/functions/"),
    "_redirects carries no /.netlify/functions/* rules"
  );
  assert(!/^\/admin\/\*/m.test(redirects), "_redirects carries no /admin/* block rule");
  assert(
    !fs.existsSync(path.join(ROOT, "netlify", "functions")),
    "netlify/functions is gone -- the money path is one Worker now"
  );
}

/* ==========================================================================
   16. Multi-card webhook lifecycle (commit, expire, full refund) + D1 promo
   ========================================================================== */

async function testMultiCardWebhookLifecycle(makeDb) {
  console.log("\n16. Multi-card webhook lifecycle + D1 promo redemptions");
  const { default: worker } = await import("../workers/checkout.js");
  const { giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
  const { reservePromoRedemption, countPromoRedemptions } =
    await import("../workers/state/promo-redemptions.js");

  const db = await makeDb();
  const env = await makeRouteEnv({ STATE_DB: db });

  // Issue 2 cards and place holds for a multi-card session + D1 promo hold
  const c1 = "YALL-MULT-0001-AAAA";
  const c2 = "YALL-MULT-0002-BBBB";
  await giftCardLedger(env, c1).issue({
    initialCents: 1500,
    sessionId: "cs_buy_c1",
    recipientEmail: "a@example.com"
  });
  await giftCardLedger(env, c2).issue({
    initialCents: 2500,
    sessionId: "cs_buy_c2",
    recipientEmail: "a@example.com"
  });
  await giftCardLedger(env, c1).reserve({ cents: 1500, sessionId: "cs_multi_paid" });
  await giftCardLedger(env, c2).reserve({ cents: 2500, sessionId: "cs_multi_paid" });
  await reservePromoRedemption(db, {
    sessionId: "cs_multi_paid",
    promoId: "promo_SINGLE1",
    code: "SINGLE1",
    maxPromoRedemptions: 1
  });

  const redemptionsJson = JSON.stringify([
    { c: c1, a: 1500, g: 1500, s: 0 },
    { c: c2, a: 2500, g: 2000, s: 500 }
  ]);

  // 1. checkout.session.completed commits both cards and D1 promo
  const paidPayload = JSON.stringify({
    id: "evt_multi_paid",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_multi_paid",
        payment_status: "paid",
        payment_intent: "pi_multi_paid",
        customer_details: { email: "buyer@example.com" },
        metadata: {
          gift_card_redemptions: redemptionsJson,
          gift_card_amount_applied_cents: "4000",
          promo_id: "promo_SINGLE1",
          promo_code: "SINGLE1"
        }
      }
    }
  });
  await withFetch(
    async (url) =>
      url.includes("api.resend.com") ? { ok: true, status: 200, json: async () => ({}) } : null,
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", paidPayload, {
          "Stripe-Signature": signStripeWebhook(paidPayload, WEBHOOK_SECRET)
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "multi-card completed webhook succeeds");
    }
  );
  eq((await giftCardLedger(env, c1).getBalance()).spentCents, 1500, "card 1 committed 1500c");
  eq((await giftCardLedger(env, c2).getBalance()).spentCents, 2500, "card 2 committed 2500c");
  eq((await giftCardLedger(env, c1).audit()).ok, true, "card 1 ledger audit ok after commit");
  eq((await giftCardLedger(env, c2).audit()).ok, true, "card 2 ledger audit ok after commit");
  eq(
    (await countPromoRedemptions(db, "promo_SINGLE1")).promoCount,
    1,
    "D1 promo stays committed (count=1)"
  );

  // 2. Full charge.refunded restores both cards
  const refundPayload = JSON.stringify({
    id: "evt_multi_refund",
    type: "charge.refunded",
    data: {
      object: {
        id: "ch_multi_paid",
        payment_intent: "pi_multi_paid",
        amount: 500,
        amount_refunded: 500,
        refunded: true
      }
    }
  });
  await withFetch(
    async (url) => {
      if (url.includes("/checkout/sessions?payment_intent=pi_multi_paid")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "cs_multi_paid",
                metadata: {
                  gift_card_redemptions: redemptionsJson,
                  gift_card_amount_applied_cents: "4000"
                }
              }
            ]
          })
        };
      }
      if (url.includes("api.resend.com")) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return null;
    },
    async () => {
      const res = await worker.fetch(
        post("/api/stripe-webhook", refundPayload, {
          "Stripe-Signature": signStripeWebhook(refundPayload, WEBHOOK_SECRET)
        }),
        env,
        noCtx
      );
      eq(res.status, 200, "multi-card full refund webhook succeeds");
    }
  );
  eq((await giftCardLedger(env, c1).getBalance()).balanceCents, 1500, "card 1 restored on refund");
  eq((await giftCardLedger(env, c2).getBalance()).balanceCents, 2500, "card 2 restored on refund");
  eq((await giftCardLedger(env, c1).audit()).ok, true, "card 1 audit ok after refund");
  eq((await giftCardLedger(env, c2).audit()).ok, true, "card 2 audit ok after refund");

  // 3. checkout.session.expired releases all card holds + D1 promo hold
  await giftCardLedger(env, c1).reserve({ cents: 1000, sessionId: "cs_multi_exp" });
  await giftCardLedger(env, c2).reserve({ cents: 1200, sessionId: "cs_multi_exp" });
  await reservePromoRedemption(db, {
    sessionId: "cs_multi_exp",
    promoId: "promo_SINGLE2",
    code: "SINGLE2",
    maxPromoRedemptions: 1
  });
  const expPayload = JSON.stringify({
    id: "evt_multi_exp",
    type: "checkout.session.expired",
    data: {
      object: {
        id: "cs_multi_exp",
        metadata: {
          gift_card_redemptions: JSON.stringify([
            { c: c1, a: 1000, g: 1000, s: 0 },
            { c: c2, a: 1200, g: 1000, s: 200 }
          ]),
          promo_id: "promo_SINGLE2"
        }
      }
    }
  });
  const expRes = await worker.fetch(
    post("/api/stripe-webhook", expPayload, {
      "Stripe-Signature": signStripeWebhook(expPayload, WEBHOOK_SECRET)
    }),
    env,
    noCtx
  );
  eq(expRes.status, 200, "multi-card expired webhook succeeds");
  eq(
    (await giftCardLedger(env, c1).getBalance()).pendingCents,
    0,
    "card 1 hold released on expire"
  );
  eq(
    (await giftCardLedger(env, c2).getBalance()).pendingCents,
    0,
    "card 2 hold released on expire"
  );
  eq(
    (await countPromoRedemptions(db, "promo_SINGLE2")).promoCount,
    0,
    "D1 promo hold released on expire"
  );
}

/* ==========================================================================
   17. Atomic D1 promo redemption reservation (concurrency & edge cases)
   ========================================================================== */

async function testAtomicPromoRedemption(makeDb) {
  console.log("\n17. Atomic D1 promo redemption reservation");
  const {
    reservePromoRedemption,
    commitPromoRedemption,
    releasePromoRedemption,
    isPromoExhaustedInD1,
    hasCommittedPromoRedemption,
    sweepStalePromoHolds,
    PROMO_HOLD_TTL_MS,
    ASYNC_PROMO_HOLD_MS
  } = await import("../workers/state/promo-redemptions.js");

  // Wrap a D1 emulator with async query hops so non-atomic read-then-insert
  // flows interleave between SELECT COUNT(*) and INSERT.
  function withAsyncHops(inner) {
    const hop = () => new Promise((resolve) => setTimeout(resolve, 5));
    const wrapStmt = (stmt) => ({
      bind(...args) {
        return wrapStmt(stmt.bind(...args));
      },
      async run() {
        await hop();
        return stmt.run();
      },
      async first(col) {
        await hop();
        return stmt.first(col);
      },
      async all() {
        await hop();
        return stmt.all();
      }
    });
    return {
      prepare(sql) {
        return wrapStmt(inner.prepare(sql));
      },
      batch(stmts) {
        return inner.batch(stmts);
      }
    };
  }

  // 1. Concurrent reservePromoRedemption for maxPromoRedemptions = 1
  {
    const rawDb = await makeDb();
    const db = withAsyncHops(rawDb);
    const now = 1_700_000_000_000;
    const [r1, r2] = await Promise.all([
      reservePromoRedemption(
        db,
        {
          sessionId: "pi_race_1",
          promoId: "promo_RACE1",
          couponId: "cpn_RACE1",
          code: "RACE1",
          maxPromoRedemptions: 1,
          maxCouponRedemptions: 1
        },
        now
      ),
      reservePromoRedemption(
        db,
        {
          sessionId: "pi_race_2",
          promoId: "promo_RACE1",
          couponId: "cpn_RACE1",
          code: "RACE1",
          maxPromoRedemptions: 1,
          maxCouponRedemptions: 1
        },
        now
      )
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const expiredCount = [r1, r2].filter((r) => !r.ok && r.reason === "expired").length;
    eq(okCount, 1, "concurrent max_redemptions=1 allows exactly 1 reservation");
    eq(expiredCount, 1, "concurrent max_redemptions=1 rejects the second as expired");

    const rowsRes = await rawDb
      .prepare("SELECT session_id, state FROM promo_redemptions WHERE promo_id = ?")
      .bind("promo_RACE1")
      .all();
    const activeRows = (rowsRes.results || []).filter((r) => r.state === "active");
    eq(activeRows.length, 1, "promo_redemptions contains exactly 1 active row after race");

    // Idempotent retry for the winning session succeeds and does not count against itself
    const winnerId = activeRows[0].session_id;
    const retry = await reservePromoRedemption(
      db,
      {
        sessionId: winnerId,
        promoId: "promo_RACE1",
        couponId: "cpn_RACE1",
        code: "RACE1",
        maxPromoRedemptions: 1,
        maxCouponRedemptions: 1
      },
      now + 1000
    );
    eq(retry.ok, true, "idempotent retry for same session_id succeeds");

    // Unexpiring pi_* hold remains active past 35m TTL until canceled/swept or ASYNC_PROMO_HOLD_MS elapses
    const piAt35m = await reservePromoRedemption(
      db,
      {
        sessionId: "pi_after_ttl",
        promoId: "promo_RACE1",
        couponId: "cpn_RACE1",
        code: "RACE1",
        maxPromoRedemptions: 1,
        maxCouponRedemptions: 1
      },
      now + PROMO_HOLD_TTL_MS + 1
    );
    eq(piAt35m.ok, false, "unexpiring pi_* hold stays active past 35m TTL");

    const piAfterAsync = await reservePromoRedemption(
      db,
      {
        sessionId: "pi_after_async",
        promoId: "promo_RACE1",
        couponId: "cpn_RACE1",
        code: "RACE1",
        maxPromoRedemptions: 1,
        maxCouponRedemptions: 1
      },
      now + ASYNC_PROMO_HOLD_MS + 1
    );
    eq(piAfterAsync.ok, true, "pi_* hold expires after ASYNC_PROMO_HOLD_MS");

    // Auto-expiring cs_* hold past PROMO_HOLD_TTL_MS (35m) allows a new reservation
    const csDb = await makeDb();
    const cs1 = await reservePromoRedemption(
      csDb,
      {
        sessionId: "cs_ttl_1",
        promoId: "promo_CSTTL",
        couponId: "cpn_CSTTL",
        code: "CSTTL",
        maxPromoRedemptions: 1,
        maxCouponRedemptions: 1
      },
      now
    );
    eq(cs1.ok, true, "initial cs_* hold reserved");
    const afterTtl = await reservePromoRedemption(
      csDb,
      {
        sessionId: "cs_ttl_2",
        promoId: "promo_CSTTL",
        couponId: "cpn_CSTTL",
        code: "CSTTL",
        maxPromoRedemptions: 1,
        maxCouponRedemptions: 1
      },
      now + PROMO_HOLD_TTL_MS + 1
    );
    eq(afterTtl.ok, true, "expired active cs_* hold past 35m TTL allows a new reservation");
  }

  // 2. Concurrent reservePromoRedemption capped only by coupon max_redemptions = 1
  {
    const rawDb = await makeDb();
    const db = withAsyncHops(rawDb);
    const now = 1_700_000_000_000;
    const [r1, r2] = await Promise.all([
      reservePromoRedemption(
        db,
        {
          sessionId: "cs_cpn_1",
          promoId: "promo_SHARED_A",
          couponId: "cpn_SHARED_1",
          code: "SHAREDA",
          maxPromoRedemptions: null,
          maxCouponRedemptions: 1
        },
        now
      ),
      reservePromoRedemption(
        db,
        {
          sessionId: "cs_cpn_2",
          promoId: "promo_SHARED_B",
          couponId: "cpn_SHARED_1",
          code: "SHAREDB",
          maxPromoRedemptions: null,
          maxCouponRedemptions: 1
        },
        now
      )
    ]);
    eq([r1, r2].filter((r) => r.ok).length, 1, "concurrent coupon cap=1 allows only 1 reservation");
    eq(
      [r1, r2].filter((r) => !r.ok && r.reason === "expired").length,
      1,
      "concurrent coupon cap=1 rejects the second as expired"
    );
  }

  // 3. Uncapped promo inserts unconditionally for multiple concurrent sessions
  {
    const rawDb = await makeDb();
    const db = withAsyncHops(rawDb);
    const now = 1_700_000_000_000;
    const [r1, r2] = await Promise.all([
      reservePromoRedemption(
        db,
        {
          sessionId: "cs_uncapped_1",
          promoId: "promo_UNCAPPED",
          couponId: "cpn_UNCAPPED",
          code: "UNCAPPED",
          maxPromoRedemptions: null,
          maxCouponRedemptions: null
        },
        now
      ),
      reservePromoRedemption(
        db,
        {
          sessionId: "cs_uncapped_2",
          promoId: "promo_UNCAPPED",
          couponId: "cpn_UNCAPPED",
          code: "UNCAPPED",
          maxPromoRedemptions: null,
          maxCouponRedemptions: null
        },
        now
      )
    ]);
    eq(r1.ok, true, "uncapped promo reservation 1 succeeds");
    eq(r2.ok, true, "uncapped promo reservation 2 succeeds");

    // commitPromoRedemption preserves existing coupon_id and code when excluded is empty/null
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_preserve_meta",
        promoId: "promo_preserve_1",
        couponId: "cpn_keep_me",
        code: "KEEPME10"
      },
      now - 60 * 60 * 1000
    );
    await commitPromoRedemption(
      db,
      "cs_preserve_meta",
      { promoId: "promo_preserve_1", couponId: null, code: "" },
      now
    );
    const preserved = await db
      .prepare(
        "SELECT coupon_id, code, state FROM promo_redemptions WHERE session_id = ? AND promo_id = ?"
      )
      .bind("cs_preserve_meta", "promo_preserve_1")
      .first();
    eq(
      preserved,
      { coupon_id: "cpn_keep_me", code: "KEEPME10", state: "committed" },
      "commitPromoRedemption preserves existing coupon_id and code on conflict"
    );

    // Stacked active holds under one session_id are grouped once by sweepStalePromoHolds
    const staleAt = now - 60 * 60 * 1000;
    await reservePromoRedemption(
      db,
      { sessionId: "cs_sweep_stack", promoId: "promo_sw_1", couponId: "cpn_sw_1", code: "SW1" },
      staleAt
    );
    await reservePromoRedemption(
      db,
      { sessionId: "cs_sweep_stack", promoId: "promo_sw_2", couponId: "cpn_sw_2", code: "SW2" },
      staleAt + 1000
    );
    const seenSweep = [];
    const swept = await sweepStalePromoHolds(db, now, 30 * 60 * 1000, {
      beforeRelease: (sid) => {
        seenSweep.push(sid);
        return true;
      }
    });
    eq(
      seenSweep.filter((s) => s === "cs_sweep_stack").length,
      1,
      "sweepStalePromoHolds visits stacked session_id once via GROUP BY"
    );
    assert(swept.released >= 1, "sweepStalePromoHolds releases stale stacked holds");
  }

  // 4. isPromoExhaustedInD1: promo & coupon caps, TTL windows, bypasses, and fail-open
  {
    const db = await makeDb();
    const env = { STATE_DB: db };
    const now = 1_700_000_000_000;

    // Missing bindings / missing promo id
    eq(
      await isPromoExhaustedInD1(null, { id: "promo_MISS", max_redemptions: 1 }, now),
      false,
      "isPromoExhaustedInD1 returns false when env is null"
    );
    eq(
      await isPromoExhaustedInD1({}, { id: "promo_MISS", max_redemptions: 1 }, now),
      false,
      "isPromoExhaustedInD1 returns false when STATE_DB is missing"
    );
    eq(
      await isPromoExhaustedInD1(env, null, now),
      false,
      "isPromoExhaustedInD1 returns false when promotionCode is null"
    );
    eq(
      await isPromoExhaustedInD1(env, { max_redemptions: 1 }, now),
      false,
      "isPromoExhaustedInD1 returns false when promotionCode.id is missing"
    );

    // Uncapped promo bypasses D1 reads completely
    const throwingDb = {
      prepare() {
        throw new Error("D1_OUTAGE: promo_redemptions unavailable");
      }
    };
    eq(
      await isPromoExhaustedInD1(
        { STATE_DB: throwingDb },
        {
          id: "promo_UNCAP",
          max_redemptions: null,
          times_redeemed: 99,
          coupon: { id: "cpn_UNCAP", max_redemptions: null, times_redeemed: 99 }
        },
        now
      ),
      false,
      "isPromoExhaustedInD1 bypasses D1 when neither promo nor coupon has a cap"
    );

    // Promo-level cap combining Stripe times_redeemed and D1 counts
    const promoCapObj = {
      id: "promo_EXH_2",
      max_redemptions: 2,
      times_redeemed: 0,
      coupon: { id: "cpn_EXH_2", max_redemptions: null, times_redeemed: 0 }
    };
    eq(
      await isPromoExhaustedInD1(env, promoCapObj, now),
      false,
      "isPromoExhaustedInD1 false when 0 Stripe + 0 D1 < cap 2"
    );
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_exh_1",
        promoId: "promo_EXH_2",
        couponId: "cpn_EXH_2",
        code: "EXH2",
        maxPromoRedemptions: 2
      },
      now
    );
    eq(
      await isPromoExhaustedInD1(env, promoCapObj, now),
      false,
      "isPromoExhaustedInD1 false when 0 Stripe + 1 D1 < cap 2"
    );
    eq(
      await isPromoExhaustedInD1(env, { ...promoCapObj, times_redeemed: 1 }, now),
      true,
      "isPromoExhaustedInD1 true when 1 Stripe + 1 D1 >= cap 2"
    );
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_exh_2",
        promoId: "promo_EXH_2",
        couponId: "cpn_EXH_2",
        code: "EXH2",
        maxPromoRedemptions: 2
      },
      now
    );
    eq(
      await isPromoExhaustedInD1(env, promoCapObj, now),
      true,
      "isPromoExhaustedInD1 true when 0 Stripe + 2 D1 >= cap 2"
    );

    // Coupon-level cap shared across multiple promotion codes
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_sh_1",
        promoId: "promo_SH_1",
        couponId: "cpn_SH_2",
        code: "SH1",
        maxCouponRedemptions: 2
      },
      now
    );
    const sharedPromoB = {
      id: "promo_SH_2",
      max_redemptions: null,
      times_redeemed: 0,
      coupon: { id: "cpn_SH_2", max_redemptions: 2, times_redeemed: 0 }
    };
    eq(
      await isPromoExhaustedInD1(env, sharedPromoB, now),
      false,
      "isPromoExhaustedInD1 coupon cap false when 0 Stripe + 1 shared D1 < 2"
    );
    eq(
      await isPromoExhaustedInD1(
        env,
        { ...sharedPromoB, coupon: { ...sharedPromoB.coupon, times_redeemed: 1 } },
        now
      ),
      true,
      "isPromoExhaustedInD1 coupon cap true when 1 Stripe + 1 shared D1 >= 2"
    );
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_sh_2",
        promoId: "promo_SH_2",
        couponId: "cpn_SH_2",
        code: "SH2",
        maxCouponRedemptions: 2
      },
      now
    );
    eq(
      await isPromoExhaustedInD1(
        env,
        {
          id: "promo_SH_3",
          max_redemptions: null,
          times_redeemed: 0,
          coupon: { id: "cpn_SH_2", max_redemptions: 2, times_redeemed: 0 }
        },
        now
      ),
      true,
      "isPromoExhaustedInD1 coupon cap true for third promo sharing exhausted coupon"
    );

    // Expired cs_* hold past PROMO_HOLD_TTL_MS vs committed cs_* row
    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_ttl_exh",
        promoId: "promo_CS_EXH",
        couponId: "cpn_CS_EXH",
        code: "CSEXH",
        maxPromoRedemptions: 1
      },
      now
    );
    const csPromo = {
      id: "promo_CS_EXH",
      max_redemptions: 1,
      times_redeemed: 0,
      coupon: { id: "cpn_CS_EXH", max_redemptions: null, times_redeemed: 0 }
    };
    eq(
      await isPromoExhaustedInD1(env, csPromo, now + PROMO_HOLD_TTL_MS - 1),
      true,
      "isPromoExhaustedInD1 counts active cs_* hold before PROMO_HOLD_TTL_MS"
    );
    eq(
      await isPromoExhaustedInD1(env, csPromo, now + PROMO_HOLD_TTL_MS + 1),
      false,
      "isPromoExhaustedInD1 ignores expired active cs_* hold past PROMO_HOLD_TTL_MS"
    );
    await commitPromoRedemption(
      db,
      "cs_ttl_exh",
      { promoId: "promo_CS_EXH", couponId: "cpn_CS_EXH", code: "CSEXH" },
      now
    );
    eq(
      await isPromoExhaustedInD1(env, csPromo, now + ASYNC_PROMO_HOLD_MS + 1),
      true,
      "isPromoExhaustedInD1 counts committed cs_* row even past ASYNC_PROMO_HOLD_MS"
    );

    // Unexpiring pi_* hold across PROMO_HOLD_TTL_MS and ASYNC_PROMO_HOLD_MS
    await reservePromoRedemption(
      db,
      {
        sessionId: "pi_ttl_exh",
        promoId: "promo_PI_EXH",
        couponId: "cpn_PI_EXH",
        code: "PIEXH",
        maxPromoRedemptions: 1
      },
      now
    );
    const piPromo = {
      id: "promo_PI_EXH",
      max_redemptions: 1,
      times_redeemed: 0,
      coupon: { id: "cpn_PI_EXH", max_redemptions: null, times_redeemed: 0 }
    };
    eq(
      await isPromoExhaustedInD1(env, piPromo, now + PROMO_HOLD_TTL_MS + 1),
      true,
      "isPromoExhaustedInD1 keeps active pi_* hold exhausted past PROMO_HOLD_TTL_MS"
    );
    eq(
      await isPromoExhaustedInD1(env, piPromo, now + ASYNC_PROMO_HOLD_MS - 1),
      true,
      "isPromoExhaustedInD1 keeps active pi_* hold exhausted before ASYNC_PROMO_HOLD_MS"
    );
    eq(
      await isPromoExhaustedInD1(env, piPromo, now + ASYNC_PROMO_HOLD_MS + 1),
      false,
      "isPromoExhaustedInD1 releases active pi_* hold past ASYNC_PROMO_HOLD_MS"
    );

    // Fail-open when D1 throws
    const errors = [];
    const origError = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
      const failOpen = await isPromoExhaustedInD1(
        { STATE_DB: throwingDb },
        { id: "promo_ERR", max_redemptions: 1, times_redeemed: 0 },
        now
      );
      eq(failOpen, false, "isPromoExhaustedInD1 fails open when D1 throws");
      assert(
        errors.some(
          (msg) =>
            msg.includes("promo: could not read D1 promo_redemptions:") &&
            msg.includes("D1_OUTAGE: promo_redemptions unavailable")
        ),
        "isPromoExhaustedInD1 logs D1 error via console.error"
      );
    } finally {
      console.error = origError;
    }
  }

  // 5. releasePromoRedemption: active hold release, cap recovery, committed immutability, unknown/repeat
  {
    const db = await makeDb();
    const env = { STATE_DB: db };
    const now = 1_700_000_000_000;

    eq(
      await releasePromoRedemption(null, "cs_missing_db", now),
      { released: false },
      "releasePromoRedemption returns { released: false } when db is null"
    );
    eq(
      await releasePromoRedemption(db, "", now),
      { released: false },
      "releasePromoRedemption returns { released: false } when sessionId is empty"
    );
    eq(
      await releasePromoRedemption(db, "cs_never_existed", now),
      { released: false },
      "releasePromoRedemption returns { released: false } for unknown session"
    );

    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_rel_1",
        promoId: "promo_REL_1",
        couponId: "cpn_REL_1",
        code: "REL1",
        maxPromoRedemptions: 1
      },
      now
    );
    const relPromo = {
      id: "promo_REL_1",
      max_redemptions: 1,
      times_redeemed: 0,
      coupon: { id: "cpn_REL_1", max_redemptions: null, times_redeemed: 0 }
    };
    eq(
      await isPromoExhaustedInD1(env, relPromo, now),
      true,
      "promo is exhausted before releasePromoRedemption"
    );

    eq(
      await releasePromoRedemption(db, "cs_rel_1", now + 5000),
      { released: true },
      "releasePromoRedemption returns { released: true } for active hold"
    );
    eq(
      await releasePromoRedemption(db, "cs_rel_1", now + 6000),
      { released: false },
      "releasePromoRedemption returns { released: false } for already-released session"
    );
    eq(
      await isPromoExhaustedInD1(env, relPromo, now + 6000),
      false,
      "releasePromoRedemption frees cap for isPromoExhaustedInD1"
    );

    const reReserved = await reservePromoRedemption(
      db,
      {
        sessionId: "cs_rel_2",
        promoId: "promo_REL_1",
        couponId: "cpn_REL_1",
        code: "REL1",
        maxPromoRedemptions: 1
      },
      now + 7000
    );
    eq(
      reReserved.ok,
      true,
      "releasePromoRedemption frees cap for subsequent reservePromoRedemption"
    );

    // Committed rows remain immutable
    await commitPromoRedemption(
      db,
      "cs_rel_2",
      { promoId: "promo_REL_1", couponId: "cpn_REL_1", code: "REL1" },
      now + 8000
    );
    eq(
      await releasePromoRedemption(db, "cs_rel_2", now + 9000),
      { released: false },
      "releasePromoRedemption refuses to release committed row"
    );
    const committedRow = await db
      .prepare("SELECT state FROM promo_redemptions WHERE session_id = ? AND promo_id = ?")
      .bind("cs_rel_2", "promo_REL_1")
      .first();
    eq(committedRow && committedRow.state, "committed", "committed row state remains committed");
    eq(
      await isPromoExhaustedInD1(env, relPromo, now + 9000),
      true,
      "committed row still exhausts promo after releasePromoRedemption attempt"
    );
  }

  // 6. hasCommittedPromoRedemption: absent, active, released, blank, and committed states
  {
    const db = await makeDb();
    const now = 1_700_000_000_000;

    eq(
      await hasCommittedPromoRedemption(null, "promo_HCR"),
      false,
      "hasCommittedPromoRedemption returns false when db is null"
    );
    eq(
      await hasCommittedPromoRedemption(db, ""),
      false,
      "hasCommittedPromoRedemption returns false for empty promoId"
    );
    eq(
      await hasCommittedPromoRedemption(db, "   "),
      false,
      "hasCommittedPromoRedemption returns false for whitespace-only promoId"
    );
    eq(
      await hasCommittedPromoRedemption(db, null),
      false,
      "hasCommittedPromoRedemption returns false for null promoId"
    );
    eq(
      await hasCommittedPromoRedemption(db, "promo_HCR_ABSENT"),
      false,
      "hasCommittedPromoRedemption returns false when no row exists"
    );

    await reservePromoRedemption(
      db,
      {
        sessionId: "cs_hcr_1",
        promoId: "promo_HCR_1",
        couponId: "cpn_HCR_1",
        code: "HCR1",
        maxPromoRedemptions: 1
      },
      now
    );
    eq(
      await hasCommittedPromoRedemption(db, "promo_HCR_1"),
      false,
      "hasCommittedPromoRedemption returns false for unpaid active hold"
    );

    await releasePromoRedemption(db, "cs_hcr_1", now + 1000);
    eq(
      await hasCommittedPromoRedemption(db, "promo_HCR_1"),
      false,
      "hasCommittedPromoRedemption returns false for released row"
    );

    await commitPromoRedemption(
      db,
      "cs_hcr_2",
      { promoId: "promo_HCR_1", couponId: "cpn_HCR_1", code: "HCR1" },
      now + 2000
    );
    eq(
      await hasCommittedPromoRedemption(db, "promo_HCR_1"),
      true,
      "hasCommittedPromoRedemption returns true when row is committed"
    );
    eq(
      await hasCommittedPromoRedemption(db, "  promo_HCR_1  "),
      true,
      "hasCommittedPromoRedemption trims promoId before querying"
    );
  }
}

/* ==========================================================================
   18. State-layer documentation sync -- single-owner drift check
   ========================================================================== */

async function testStateDocsSync() {
  console.log("\n18. State-layer documentation sync (workers/state/README.md)");
  const { SCHEMA_VERSION } = await import("../workers/state/migrations.js");
  const sqlFile = fs.readFileSync(path.join(ROOT, "workers", "schema.sql"), "utf8");
  const tableMatches = sqlFile.match(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+[A-Za-z0-9_]+/gi) || [];
  const tableCount = tableMatches.length;
  assert(tableCount > 0, "workers/schema.sql declares at least one CREATE TABLE");

  const stateDir = path.join(ROOT, "workers", "state");
  const moduleFiles = fs
    .readdirSync(stateDir)
    .filter((name) => name.endsWith(".js"))
    .sort();
  const moduleCount = moduleFiles.length;
  assert(moduleCount > 0, "workers/state/ contains at least one .js module");

  const stateReadme = fs.readFileSync(path.join(stateDir, "README.md"), "utf8");

  // Every SCHEMA_VERSION mention in workers/state/README.md must match migrations.js.
  const versionMatches = [...stateReadme.matchAll(/SCHEMA_VERSION\s*=\s*(\d+)/g)];
  assert(
    versionMatches.length >= 3,
    "workers/state/README.md documents SCHEMA_VERSION in summary, inventory, and migrations section"
  );
  for (const m of versionMatches) {
    eq(
      Number(m[1]),
      SCHEMA_VERSION,
      `workers/state/README.md SCHEMA_VERSION (${m[1]}) matches migrations.js (${SCHEMA_VERSION})`
    );
  }

  // Every table count mention in workers/state/README.md must match workers/schema.sql.
  const tableCountMatches = [...stateReadme.matchAll(/\b(\d+)\s+tables\b/g)];
  assert(
    tableCountMatches.length >= 3,
    "workers/state/README.md documents D1 table count in summary, inventory, and migrations section"
  );
  for (const m of tableCountMatches) {
    eq(
      Number(m[1]),
      tableCount,
      `workers/state/README.md table count (${m[1]}) matches workers/schema.sql (${tableCount})`
    );
  }

  // Module count mentions and module inventory table must match workers/state/*.js.
  const summaryModuleMatch = stateReadme.match(/^(\d+)\s+small ES modules\b/m);
  assert(summaryModuleMatch !== null, "workers/state/README.md summary states the ES module count");
  if (summaryModuleMatch) {
    eq(
      Number(summaryModuleMatch[1]),
      moduleCount,
      `workers/state/README.md summary module count (${summaryModuleMatch[1]}) matches workers/state/ (${moduleCount})`
    );
  }

  const inventoryHeadingMatch = stateReadme.match(/^##\s+Module inventory\s+\((\d+)\s+modules\)/m);
  assert(
    inventoryHeadingMatch !== null,
    "workers/state/README.md has a Module inventory (<N> modules) heading"
  );
  if (inventoryHeadingMatch) {
    eq(
      Number(inventoryHeadingMatch[1]),
      moduleCount,
      `workers/state/README.md inventory heading (${inventoryHeadingMatch[1]}) matches workers/state/ (${moduleCount})`
    );
  }

  const listedModules = [...stateReadme.matchAll(/^\|\s*`([a-z0-9-]+\.js)`\s*\|/gm)]
    .map((m) => m[1])
    .sort();
  eq(
    listedModules,
    moduleFiles,
    "workers/state/README.md module inventory lists every workers/state/*.js file"
  );

  // docs/STATE-LAYER.md and workers/README.md must defer to workers/state/README.md
  // instead of duplicating SCHEMA_VERSION, table counts, or state module counts.
  const nonOwnerDocs = [
    {
      label: "docs/STATE-LAYER.md",
      content: fs.readFileSync(path.join(ROOT, "docs", "STATE-LAYER.md"), "utf8"),
      expectedLink: "../workers/state/README.md"
    },
    {
      label: "workers/README.md",
      content: fs.readFileSync(path.join(ROOT, "workers", "README.md"), "utf8"),
      expectedLink: "./state/README.md"
    }
  ];
  for (const doc of nonOwnerDocs) {
    assert(
      doc.content.includes(doc.expectedLink),
      `${doc.label} links to ${doc.expectedLink} as the single source of truth`
    );
    assert(
      !/SCHEMA_VERSION\s*=\s*\d+/.test(doc.content),
      `${doc.label} does not hardcode SCHEMA_VERSION = <N>`
    );
    assert(
      !/\b\d+\s+tables\b/i.test(doc.content),
      `${doc.label} does not hardcode D1 table counts`
    );
    assert(
      !/\b\d+\s+(?:`workers\/state\/`\s+module|state\s+modules?\b)/i.test(doc.content),
      `${doc.label} does not hardcode workers/state/ module counts`
    );
  }
}

async function testSharedStripeOrderHelpers() {
  console.log("\n--- shared Stripe order lookup helpers (workers/routes/stripe.js) ---");
  const {
    STRIPE_API_BASE,
    STRIPE_API_VERSION,
    fetchStripeOrder,
    isOrderId,
    isPaymentIntentId,
    isSessionId,
    stripeGetDetailed
  } = await import("../workers/routes/stripe.js");

  // ID format validators: loose vs strict session IDs and PaymentIntent IDs
  assert(isSessionId("cs_test_12345678"), "loose isSessionId accepts cs_test_...");
  assert(isSessionId("cs_custom_12345678"), "loose isSessionId preserves cs_... compatibility");
  assert(
    isSessionId("cs_live_12345678", { strict: true }),
    "strict isSessionId accepts cs_live_..."
  );
  assert(
    !isSessionId("cs_custom_12345678", { strict: true }),
    "strict isSessionId rejects non-(live|test) session prefixes"
  );
  assert(
    !isSessionId("cs_test_bad_under", { strict: true }),
    "strict isSessionId rejects underscores in session suffix"
  );
  assert(isPaymentIntentId("pi_3abcDEF_12345"), "isPaymentIntentId accepts pi_... IDs");
  assert(
    isOrderId("cs_custom_12345678") && !isOrderId("cs_custom_12345678", { strict: true }),
    "isOrderId forwards strict option to session validation"
  );

  // stripeGetDetailed: fetchImpl override precedence and status preservation
  const calls = [];
  const env = {
    STRIPE_SECRET_KEY: "sk_test_shared",
    fetchImpl: async (url, init) => {
      calls.push({ source: "env", url, init });
      return { ok: true, status: 200, json: async () => ({ id: "cs_test_env00001" }) };
    }
  };
  const envRes = await stripeGetDetailed(env, "/checkout/sessions/cs_test_env00001");
  eq(envRes.ok, true, "stripeGetDetailed uses env.fetchImpl by default");
  eq(envRes.status, 200, "stripeGetDetailed preserves 200 status");
  eq(calls[0].init.method, "GET", "stripeGetDetailed sends GET");
  eq(
    calls[0].init.headers["Stripe-Version"],
    STRIPE_API_VERSION,
    "stripeGetDetailed pins STRIPE_API_VERSION"
  );

  const overrideRes = await stripeGetDetailed(env, "/checkout/sessions/cs_test_override", {
    fetchImpl: async (url) => {
      calls.push({ source: "override", url });
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { code: "resource_missing", type: "invalid_request_error" } })
      };
    }
  });
  eq(calls[1].source, "override", "stripeGetDetailed prefers options.fetchImpl over env.fetchImpl");
  eq(overrideRes.ok, false, "stripeGetDetailed marks 404 as not ok");
  eq(overrideRes.status, 404, "stripeGetDetailed preserves HTTP 404");
  eq(overrideRes.errorCode, "resource_missing", "stripeGetDetailed extracts Stripe error code");

  const origErr = console.error;
  console.error = () => {};
  let netRes;
  try {
    netRes = await stripeGetDetailed(env, "/checkout/sessions/cs_test_netfail1", {
      fetchImpl: async () => {
        throw new Error("socket hang up");
      }
    });
  } finally {
    console.error = origErr;
  }
  eq(netRes.ok, false, "stripeGetDetailed catches network failure");
  eq(netRes.status, 0, "stripeGetDetailed returns status 0 on network failure");
  eq(netRes.errorCode, "network_error", "stripeGetDetailed tags network_error");

  // fetchStripeOrder: invalid ID, missing key, expand variants, not_found mappings, paid/complete
  const invalidStrict = await fetchStripeOrder(env, "cs_custom_12345678", {
    strictSessionId: true
  });
  eq(invalidStrict.reason, "invalid_id", "fetchStripeOrder enforces strictSessionId");

  const missingKey = await fetchStripeOrder({}, "cs_test_12345678");
  eq(missingKey.reason, "missing_key", "fetchStripeOrder reports missing_key when secret absent");

  const requestedUrls = [];
  const captureFetch =
    (payload, status = 200) =>
    async (url) => {
      requestedUrls.push(url);
      return { ok: status >= 200 && status < 300, status, json: async () => payload };
    };

  // No expand for order-summary style call
  const noExpand = await fetchStripeOrder(env, "cs_test_paid0001", {
    fetchImpl: captureFetch({
      id: "cs_test_paid0001",
      status: "complete",
      payment_status: "paid"
    }),
    strictSessionId: true,
    requirePaidComplete: true
  });
  eq(noExpand.ok, true, "fetchStripeOrder returns ok for paid, complete session");
  eq(
    requestedUrls[requestedUrls.length - 1],
    `${STRIPE_API_BASE}/checkout/sessions/cs_test_paid0001`,
    "fetchStripeOrder omits query string when no expand is requested"
  );

  // Per-caller paymentIntentExpand only expands on PaymentIntents
  const piExpanded = await fetchStripeOrder(env, "pi_test_expr0001", {
    fetchImpl: captureFetch({
      id: "pi_test_expr0001",
      status: "succeeded",
      metadata: { yl_checkout_flow: "express" }
    }),
    paymentIntentExpand: ["latest_charge"],
    requirePaidComplete: true
  });
  eq(piExpanded.ok, true, "fetchStripeOrder returns ok for succeeded express PaymentIntent");
  eq(
    requestedUrls[requestedUrls.length - 1],
    `${STRIPE_API_BASE}/payment_intents/pi_test_expr0001?expand[]=latest_charge`,
    "fetchStripeOrder appends paymentIntentExpand on PaymentIntent requests"
  );

  // Non-express PaymentIntent -> not_found
  const nonExpress = await fetchStripeOrder(env, "pi_test_nonexpr1", {
    fetchImpl: captureFetch({
      id: "pi_test_nonexpr1",
      status: "succeeded",
      metadata: { yl_checkout_flow: "other" }
    })
  });
  eq(nonExpress.reason, "not_found", "fetchStripeOrder rejects non-express PaymentIntents");

  // Unpaid session with requirePaidComplete -> not_found
  const unpaid = await fetchStripeOrder(env, "cs_test_unpaid01", {
    fetchImpl: captureFetch({
      id: "cs_test_unpaid01",
      status: "open",
      payment_status: "unpaid"
    }),
    requirePaidComplete: true
  });
  eq(unpaid.reason, "not_found", "fetchStripeOrder rejects unpaid/open session when required");

  // 200 with obj.error or mismatched id -> not_found
  const mismatched = await fetchStripeOrder(env, "cs_test_want0001", {
    fetchImpl: captureFetch({ id: "cs_test_other001" })
  });
  eq(mismatched.reason, "not_found", "fetchStripeOrder rejects mismatched obj.id");

  const payloadError = await fetchStripeOrder(env, "cs_test_err00001", {
    fetchImpl: captureFetch({ error: { message: "bad" } })
  });
  eq(payloadError.reason, "not_found", "fetchStripeOrder maps 200 obj.error to not_found");

  // 503 -> stripe_error with preserved status
  const outage = await fetchStripeOrder(env, "cs_test_50300001", {
    fetchImpl: captureFetch({}, 503)
  });
  eq(outage.reason, "stripe_error", "fetchStripeOrder maps 503 to stripe_error");
  eq(outage.status, 503, "fetchStripeOrder preserves 503 status");
}

/* ==========================================================================
   Runner
   ========================================================================== */

(async () => {
  const { applyMigrations, resetSchemaMemo } = await import("../workers/migrations-runner.js");
  const makeDb = async () => {
    const db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(db);
    return db;
  };

  await testGiftCardLedger();
  await testWebhookEvents(makeDb);
  await testLoyalty(makeDb);
  await testMagicLink(makeDb);
  await testRateLimit();
  await testStripeOrders(makeDb);
  await testSharedStripeOrderHelpers();
  await testMigrations();
  testWranglerConfig();
  resetSchemaMemo();

  await testRouter();
  await testBalanceRoute();
  await testWebhookRoute();
  await testOrderStatusRoute();
  await testRestockRoute();
  await testEndToEndMoneyPath();
  testCloudflareRouting();
  await testMultiCardWebhookLifecycle(makeDb);
  await testAtomicPromoRedemption(makeDb);
  await testStateDocsSync();
  resetSchemaMemo();

  // Verify order-emails.js exports DELIVERED_NOTICE and PICKUP_READY and batches across kinds
  {
    const orderEmails = await import("../workers/state/order-emails.js");
    const db = await makeDb();
    eq(orderEmails.DELIVERED_NOTICE, "delivered-notice", "DELIVERED_NOTICE constant exported");
    eq(orderEmails.PICKUP_READY, "pickup-ready", "PICKUP_READY constant exported");

    const orderId = "pi_multi_kind_test";
    eq(
      await orderEmails.recordOrderEmail(db, orderEmails.SHIP_NOTICE, orderId, 1000),
      true,
      "records SHIP_NOTICE for order"
    );
    eq(
      await orderEmails.orderEmailSent(db, orderEmails.DELIVERED_NOTICE, orderId),
      false,
      "SHIP_NOTICE does not collide with DELIVERED_NOTICE on same order id"
    );
    eq(
      await orderEmails.orderEmailSent(db, orderEmails.PICKUP_READY, orderId),
      false,
      "SHIP_NOTICE does not collide with PICKUP_READY on same order id"
    );
    eq(
      await orderEmails.recordOrderEmail(db, orderEmails.DELIVERED_NOTICE, orderId, 2000),
      true,
      "records independent DELIVERED_NOTICE row on same order id"
    );
    eq(
      await orderEmails.recordOrderEmail(db, orderEmails.PICKUP_READY, "cs_pickup_1", 3000),
      true,
      "records PICKUP_READY keyed by session_id"
    );
    const keys = await orderEmails.sentOrderEmailKeys(db, [
      [orderEmails.SHIP_NOTICE, orderId],
      [orderEmails.DELIVERED_NOTICE, orderId],
      [orderEmails.PICKUP_READY, orderId],
      [orderEmails.PICKUP_READY, "cs_pickup_1"]
    ]);
    eq(keys.has(`ship-notice:${orderId}`), true, "sentOrderEmailKeys finds SHIP_NOTICE");
    eq(keys.has(`delivered-notice:${orderId}`), true, "sentOrderEmailKeys finds DELIVERED_NOTICE");
    eq(keys.has(`pickup-ready:${orderId}`), false, "sentOrderEmailKeys omits unsent PICKUP_READY");
    eq(keys.has("pickup-ready:cs_pickup_1"), true, "sentOrderEmailKeys finds session PICKUP_READY");
  }

  // Verify loadProductIndex fetches products.json and events.json concurrently
  {
    const { loadProductIndex } = await import("../workers/state/site-data.js");
    const started = [];
    let releaseProducts;
    let releaseEvents;
    const productsGate = new Promise((r) => {
      releaseProducts = r;
    });
    const eventsGate = new Promise((r) => {
      releaseEvents = r;
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("/assets/data/products.json")) {
        started.push("products");
        if (started.includes("events")) {
          releaseProducts();
          releaseEvents();
        }
        await productsGate;
        return new Response(JSON.stringify({ products: [{ id: "p1", name: "P1", price: 10 }] }), {
          status: 200,
          headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
        });
      }
      if (s.includes("/assets/data/events.json")) {
        started.push("events");
        if (started.includes("products")) {
          releaseProducts();
          releaseEvents();
        }
        await eventsGate;
        return new Response(JSON.stringify({ upcoming: [], workshops: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json", Date: new Date().toUTCString() }
        });
      }
      return new Response("{}", { status: 404 });
    };
    try {
      const idx = await Promise.race([
        loadProductIndex({ SITE_ORIGIN: "https://example.test" }, null),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("loadProductIndex awaited sequentially")), 1000)
        )
      ]);
      eq(idx.has("p1"), true, "concurrent loadProductIndex loads products");
      eq(
        Boolean(idx.ticketsUnavailable),
        false,
        "concurrent loadProductIndex marks tickets available when events load"
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  console.log(`\nworker-state.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error("worker-state.test.js crashed:", err);
  process.exit(1);
});

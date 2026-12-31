/**
 * @fileoverview Cloudflare Worker handling all scheduled background jobs for
 * Y'allternative Living (`yallternative-cron`, configured in
 * `workers/wrangler-cron.toml` with `[triggers] crons = ["7 * * * *"]`).
 *
 * Extracted from `workers/checkout.js` so latency-sensitive `/api/*` HTTP
 * traffic does not bundle or load background cron modules into its isolate.
 *
 * Bindings (`workers/wrangler-cron.toml`): `STATE_DB` (shared `yallternative-state` D1).
 * Secrets (provisioned via `npx wrangler secret put --config workers/wrangler-cron.toml`):
 *   - STRIPE_SECRET_KEY
 *   - STRIPE_WEBHOOK_SECRET
 *   - RESEND_API_KEY
 *   - MAGIC_LINK_SECRET
 *   - SQUARE_ACCESS_TOKEN (optional)
 *   - KIT_API_KEY (optional)
 */

import { cancelPaymentIntent } from "./routes/stripe.js";
import {
  ALERT_WINDOW_MS,
  DAILY_ALERT_WINDOW_MS,
  TRANSIENT_ALERT_MIN_FAILURES,
  alertOwner,
  clearTransientFailure,
  recordTransientFailure
} from "./routes/alerts.js";
import { runLowStockCheck, runRestockAlerts } from "./routes/restock.js";
import { runMarketReminders } from "./routes/market-alerts.js";
import {
  purgePastWorkshopAttendeePii,
  sweepExpiredPendingAttendees
} from "./state/workshop-attendees.js";
import { runSquareReconcile } from "./routes/square-webhook.js";
import { runScheduledGiftCardDeliveries } from "./routes/gift-card-deliveries.js";
import { sweepKnownTokens } from "./routes/fulfillment.js";
import { sweepEmailQueue } from "./state/retention.js";
import { releasePromoRedemption, sweepStalePromoHolds } from "./state/promo-redemptions.js";
import { sweepOldEvents } from "./state/webhook-events.js";
import { sweepBurnedTokens } from "./state/magic-link.js";
import { ensureSchema } from "./state/migrations.js";
import {
  d1ErrorMessage,
  getJobState,
  isTransientD1Error,
  nyClock,
  setJobState,
  withD1Retry
} from "./state/job-state.js";
import { drainEmailQueue, runBirthdayClub } from "./routes/retention-emails.js";
import { sweepExpiredOrderAuthCodes } from "./state/orders.js";
import { sweepAnalyticsSends } from "./state/analytics-sends.js";
import { sweepOrderEmails } from "./state/order-emails.js";
import { sweepSquareSales } from "./state/square-sync.js";
import { sweepStaleHolds } from "./state/inventory.js";
import { runShipNoticeSweep } from "./routes/ship-notice.js";
import { runOrderDigest } from "./routes/order-digest.js";
import { runWorkshopReminders } from "./routes/workshop-reminders.js";
import { runReactionExport } from "./routes/reaction-export.js";

export default {
  /**
   * Hourly cron (`[triggers] crons = ["7 * * * *"]` in `workers/wrangler-cron.toml`):
   *   - Retention sweeps for webhook events, burned magic-link tokens,
   *     analytics sends, known admin tokens, order emails, email queue,
   *     stale inventory holds, and Square sales.
   *   - Square POS reconciliation and ship-notice metadata sweep.
   *   - Scheduled customer/owner jobs: birthday club (9am ET, idempotent per
   *     member per year), restock alerts, low-stock check, order digest,
   *     market reminders, workshop reminders, reaction export, and scheduled
   *     gift card deliveries.
   *   - Email queue drain for everything whose `send_after` has passed.
   *
   * Everything here is idempotent, so a missed tick costs a delay and nothing
   * else, and a doubled tick sends nothing twice. Failures are logged and do
   * not stop the later steps -- a birthday that cannot be minted must not also
   * stop the queued emails from going out.
   */
  async scheduled(controller, env, ctx) {
    if (!env.STATE_DB) return;
    ctx.waitUntil(
      (async () => {
        const now =
          controller && Number.isFinite(controller.scheduledTime)
            ? controller.scheduledTime
            : Date.now();
        try {
          await withD1Retry(() => ensureSchema(env.STATE_DB), { label: "cron:ensureSchema" });
        } catch (err) {
          const errorText = d1ErrorMessage(err);
          console.error("cron: ensureSchema failed:", (err && err.stack) || errorText);
          alertOwner(env, ctx, {
            key: "cron:ensure-schema",
            subject: "The hourly cron could not initialize the database schema",
            now,
            windowMs: ALERT_WINDOW_MS,
            details: {
              job: "ensureSchema",
              error: errorText,
              "what happens": "all hourly steps were skipped; retried next hour"
            }
          });
          return;
        }

        // Daily/monthly jobs self-retry on the next hourly tick, so a single
        // transient D1 blip is logged instead of paging immediately, and a
        // persistent failure emails at most once every 24 hours. The 90-day
        // maintenance DELETE sweeps also debounce transient D1 errors so a
        // brief D1 reset cannot fire multiple emails in one tick; non-
        // transient errors on hourly sweeps still alert immediately.
        const cronCadence = {
          "birthday club": "daily",
          "low-stock check": "daily",
          "order digest": "daily",
          "market reminders": "daily",
          "workshop reminders": "daily",
          "reaction export": "monthly"
        };
        const maintenanceSweeps = new Set([
          "webhook-events sweep",
          "burned-token sweep",
          "order-auth-codes sweep",
          "analytics-send sweep",
          "known-token sweep",
          "order-email sweep",
          "email-queue sweep",
          "square-sales sweep",
          "workshop-attendees sweep"
        ]);
        const retrySweep = (label, fn) => () => withD1Retry(fn, { label: `cron:${label}` });

        // Run the 90-day retention DELETE sweeps once per NY calendar day
        // instead of every hour (~160 fewer D1 range scans/day). The marker is
        // written only after all sweeps succeed so a failure retries next hour.
        // `inventory hold sweep` (35-minute hold TTL) ALWAYS runs hourly.
        const RETENTION_SWEEPS_JOB = "retention-sweeps";
        const todayNy = nyClock(now).day;
        let runRetentionSweeps;
        let retentionGateFailed = false;
        try {
          runRetentionSweeps = (await getJobState(env.STATE_DB, RETENTION_SWEEPS_JOB)) !== todayNy;
        } catch (err) {
          retentionGateFailed = true;
          runRetentionSweeps = false;
          console.warn(
            "cron: retention-sweeps gate read failed; skipping 90-day sweeps this hour:",
            d1ErrorMessage(err)
          );
        }
        const retentionSweepLabels = [];
        const failedSteps = new Set();

        const steps = [
          ...(runRetentionSweeps
            ? [
                [
                  "webhook-events sweep",
                  retrySweep("webhook-events sweep", () => sweepOldEvents(env.STATE_DB))
                ],
                [
                  "burned-token sweep",
                  retrySweep("burned-token sweep", () => sweepBurnedTokens(env.STATE_DB))
                ],
                /* Expired 6-digit cart sign-in challenges (`order_auth_codes`). */
                [
                  "order-auth-codes sweep",
                  retrySweep("order-auth-codes sweep", () =>
                    sweepExpiredOrderAuthCodes(env.STATE_DB)
                  )
                ],
                /* One row per paid order, kept 90 days so a very late Stripe
                   redelivery still cannot double-book revenue in Umami. Without a
                   sweeper this table would be the only one in the schema that grows
                   forever. */
                [
                  "analytics-send sweep",
                  retrySweep("analytics-send sweep", () => sweepAnalyticsSends(env.STATE_DB))
                ],
                /* The fulfilment dashboard's remembered GitHub sign-ins, by digest
                   (routes/fulfillment.js): a row older than 90 days grants nothing,
                   and without this sweep every token ever used stayed forever. */
                [
                  "known-token sweep",
                  retrySweep("known-token sweep", () => sweepKnownTokens(env.STATE_DB))
                ],
                /* One row per order that has been told it shipped, kept 90 days so a
                   late edit to the fulfilment metadata cannot send the notice twice.
                   Same reason as the row above: without a sweeper it grows forever. */
                [
                  "order-email sweep",
                  retrySweep("order-email sweep", () => sweepOrderEmails(env.STATE_DB))
                ],
                [
                  "email-queue sweep",
                  retrySweep("email-queue sweep", () => sweepEmailQueue(env.STATE_DB))
                ],
                /* One row per Square order counted off the shelf, kept 90 days so a
                   late full refund can put back what was taken. Swept for the same
                   reason as the rows above: without it the table grows forever. */
                [
                  "square-sales sweep",
                  retrySweep("square-sales sweep", () => sweepSquareSales(env.STATE_DB))
                ],
                /* Purge guest PII and allergy notes 30 days after the workshop date passes. */
                [
                  "workshop-attendees sweep",
                  retrySweep("workshop-attendees sweep", () =>
                    purgePastWorkshopAttendeePii(env.STATE_DB, todayNy)
                  )
                ]
              ]
            : []),
          /* Inventory holds whose Stripe session died without the expiry
             webhook arriving: released 35 minutes after they were taken (14
             days for a delayed payment still clearing) so a lost event
             cannot keep the last unit off the shelf
             (workers/state/inventory.js). */
          [
            "inventory hold sweep",
            retrySweep("inventory hold sweep", async () => {
              const beforeRelease = async (sessionId) => {
                if (typeof sessionId === "string" && sessionId.startsWith("pi_")) {
                  const canceled = await cancelPaymentIntent(env, sessionId);
                  if (!canceled) {
                    console.warn(
                      `inventory hold sweep: could not cancel stale PaymentIntent ${sessionId}; leaving hold active`
                    );
                    return false;
                  }
                }
                if (env.STATE_DB) {
                  await releasePromoRedemption(env.STATE_DB, sessionId).catch(() => {});
                }
                return true;
              };
              const inv = await sweepStaleHolds(env.STATE_DB, undefined, undefined, {
                beforeRelease
              });
              const promo = await sweepStalePromoHolds(env.STATE_DB, undefined, undefined, {
                beforeRelease
              });
              const attendees = await sweepExpiredPendingAttendees(env.STATE_DB);
              return {
                inventoryReleased: inv,
                promoReleased: promo.released,
                promoSkipped: promo.skipped,
                attendeesSwept: attendees.swept
              };
            })
          ],
          /* The market register (routes/square-webhook.js): re-read Square's
             item list so a SKU fixed in the Square Dashboard maps within the
             hour, then write the live count of every mapped product back to
             the register. A no-op until SQUARE_ACCESS_TOKEN is set. */
          ["square sync", () => runSquareReconcile(env, ctx)],
          /* The ship notice's real trigger: Stripe fires no event for a
             metadata edit on a PaymentIntent, so the hourly tick looks for
             orders marked shipped instead (routes/ship-notice.js). */
          ["ship-notice sweep", () => runShipNoticeSweep(env, ctx)],
          ["birthday club", () => runBirthdayClub(env, ctx)],
          ["restock alerts", () => runRestockAlerts(env, ctx)],
          ["low-stock check", () => runLowStockCheck(env, ctx, now)],
          ["order digest", () => runOrderDigest(env, ctx)],
          ["market reminders", () => runMarketReminders(env, ctx)],
          ["workshop reminders", () => runWorkshopReminders(env, ctx, now)],
          ["reaction export", () => runReactionExport(env, ctx)],
          ["scheduled gift cards", () => runScheduledGiftCardDeliveries(env, ctx, now)],
          ["email queue drain", () => drainEmailQueue(env, ctx)]
        ];
        const transientD1Failures = [];
        for (const [label, run] of steps) {
          const cadence = cronCadence[label] || "hourly";
          const debounceTransient = cadence !== "hourly" || maintenanceSweeps.has(label);
          if (maintenanceSweeps.has(label)) retentionSweepLabels.push(label);
          const alertKey = `cron:${label}`.replace(/\s+/g, "-");
          try {
            await run();
            if (debounceTransient) await clearTransientFailure(alertKey);
          } catch (err) {
            failedSteps.add(label);
            const errorText = d1ErrorMessage(err);
            console.error(`cron: ${label} failed:`, (err && err.stack) || errorText);
            if (isTransientD1Error(err)) {
              transientD1Failures.push({
                label,
                alertKey,
                cadence,
                debounced: debounceTransient,
                errorText
              });
              continue;
            }
            alertOwner(env, ctx, {
              key: alertKey,
              subject: `The ${cadence} "${label}" job failed`,
              now,
              windowMs: cadence !== "hourly" ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                job: label,
                error: errorText,
                "what happens": "the other hourly jobs still ran; this one is retried next hour"
              }
            });
          }
        }
        if (
          runRetentionSweeps &&
          !retentionGateFailed &&
          retentionSweepLabels.length > 0 &&
          retentionSweepLabels.every((label) => !failedSteps.has(label))
        ) {
          try {
            await setJobState(env.STATE_DB, RETENTION_SWEEPS_JOB, todayNy, now);
          } catch (err) {
            console.warn("cron: could not record retention-sweeps marker:", d1ErrorMessage(err));
          }
        }
        if (transientD1Failures.length === 0) {
          await clearTransientFailure("cron:d1-outage");
        } else if (transientD1Failures.length === 1) {
          const failure = transientD1Failures[0];
          let shouldAlert = true;
          if (failure.debounced) {
            const streak = await recordTransientFailure(failure.alertKey, { now });
            if (!streak.shouldAlert) {
              console.warn(
                `cron: ${failure.label} hit transient D1 error (${streak.count}/${TRANSIENT_ALERT_MIN_FAILURES}); holding alert until next consecutive failure`
              );
              shouldAlert = false;
            }
          }
          if (shouldAlert) {
            alertOwner(env, ctx, {
              key: failure.alertKey,
              subject: `The ${failure.cadence} "${failure.label}" job failed`,
              now,
              windowMs: failure.debounced ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                job: failure.label,
                error: failure.errorText,
                "what happens": "the other hourly jobs still ran; this one is retried next hour"
              }
            });
          }
        } else {
          // Collapse multi-step transient D1 failures into a single outage alert
          // instead of sending one email per cron step.
          const allDebounced = transientD1Failures.every((f) => f.debounced);
          let shouldAlert = true;
          if (allDebounced) {
            const streak = await recordTransientFailure("cron:d1-outage", { now });
            if (!streak.shouldAlert) {
              console.warn(
                `cron: D1 outage hit ${transientD1Failures.length} jobs (${streak.count}/${TRANSIENT_ALERT_MIN_FAILURES}); holding alert until next consecutive failure`
              );
              shouldAlert = false;
            }
          }
          if (shouldAlert) {
            alertOwner(env, ctx, {
              key: "cron:d1-outage",
              subject: `D1 outage affected ${transientD1Failures.length} scheduled jobs`,
              now,
              windowMs: allDebounced ? DAILY_ALERT_WINDOW_MS : ALERT_WINDOW_MS,
              details: {
                jobs: transientD1Failures.map((f) => f.label).join(", "),
                count: transientD1Failures.length,
                error: transientD1Failures[0].errorText,
                "what happens": "non-D1 jobs still ran; failing jobs retry next hour"
              }
            });
          }
        }
      })()
    );
  }
};

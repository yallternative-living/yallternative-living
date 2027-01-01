/**
 * @fileoverview POST /api/restock -- "email me when this is back" -- plus the
 * two hourly cron jobs that make that promise true.
 *
 * Ported from netlify/functions/submit-restock.js, which forwarded the request
 * to the shop by email through Resend. That is STILL what the route does, and
 * on purpose: the owner's mailbox is where a "people want this" signal is
 * actually noticed. What has been added is the other half -- the request is now
 * also written to `restock_signups`, so `runRestockAlerts` can write back to the
 * SHOPPER once the product is on the shelf again. Before this, the only thing
 * standing between a signup and a sale was the owner remembering.
 *
 * Three behaviours from the original are load-bearing and were kept exactly:
 *   - The honeypot (`website_hp`) gets the SAME success shape a person gets,
 *     and stores nothing. A bot that can tell it was caught is a bot that
 *     stops filling the field.
 *   - A missing RESEND_API_KEY is a 503, not a cheerful "we'll let you know".
 *     The version before that returned success while sending nothing anywhere,
 *     so every restock request the site ever collected was dropped on the floor
 *     while the shopper was told it had been received.
 *   - The response body shape (`{success, message}` / `{error}`) is what the
 *     restock modal in assets/js/main.js reads. It did not change.
 *
 * What is new besides the row: the rate limit the old file's header comment
 * claimed and did not have, and a product-id check -- a signup for a product
 * that is not in the catalogue can never be matched to a restock, so it is
 * refused at the door rather than stored somewhere nothing will ever read it.
 *
 * THE TWO JOBS (called hourly from the `scheduled` handler in checkout.js):
 *   runRestockAlerts   -- emails every pending signup whose product is back in
 *                         stock. A marketing send, so it goes through
 *                         `sendMarketingEmail`: suppression list honoured, a
 *                         signed unsubscribe link, RFC 8058 headers.
 *   runLowStockCheck   -- one note to the owner, once a day, listing what is
 *                         running out and how many people are waiting on it.
 *                         Transactional (owner's own mailbox), so it does not
 *                         carry an unsubscribe link.
 *
 * Both are switchable from /admin without a deploy: `site.enableRestockAlerts`
 * and `site.enableLowStockAlerts` in assets/data/content.json.
 *
 * NOTHING HERE LOGS AN EMAIL ADDRESS. The jobs log product ids and counts; the
 * idempotency keys carry a SHA-256 of the address, never the address.
 */

import {
  cleanSingleLine,
  clientIp,
  escapeHtml,
  json,
  readJson,
  resolveSiteOrigin,
  stripControlChars
} from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { loadProductIndex, loadSiteSettings } from "../state/site-data.js";
import {
  findVariantOption,
  isOptionCounted,
  optionKey,
  optionStock,
  productStock
} from "../state/stock-units.js";
import { availableCounts, trackedProductsOf } from "../state/inventory.js";
import { fromAddress, sendEmail } from "./gift-cards.js";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "./turnstile.js";
import {
  CANONICAL_SHOP_EMAIL,
  emailP,
  renderEmailButton,
  renderEmailShell
} from "./email-shell.js";
import {
  RESTOCK_BATCH_LIMIT,
  addRestockSignup,
  markRestockNotified,
  pendingRestockCounts,
  pendingRestockCountsFor,
  pendingRestockSignups
} from "../state/restock-signups.js";
import { claimDaily, getJobState, nyClock, setJobState, withD1Retry } from "../state/job-state.js";
import { ensureSchema } from "../state/migrations.js";
import { enableEmailTopic, hashEmail } from "../state/retention.js";
import { sendMarketingEmail } from "./retention-emails.js";

export const RESTOCK_RATE_LIMIT = { limit: 5, period: 60 };
export const DEFAULT_NOTIFY_EMAIL = CANONICAL_SHOP_EMAIL;

/** `site.automations.lowStockThreshold` when the CMS field is unset. */
export const DEFAULT_LOW_STOCK_THRESHOLD = 3;

/** `site.automations.restockEmailIntro` when the CMS field is unset. */
export const DEFAULT_RESTOCK_INTRO =
  "Good news: the thing you asked us to watch is back on the shelf.";

/** The `job_state` key and the New York hour the daily low-stock note runs at. */
export const LOW_STOCK_JOB = "low-stock";
export const LOW_STOCK_HOUR = 8;

/**
 * Inventory-aware FIFO wave defaults for counted products and workshops.
 * Each wave notifies at most `min(RESTOCK_BATCH_LIMIT, max(1, stock * 2))`
 * shoppers, then waits `RESTOCK_WAVE_COOLDOWN_MS` before sending the next wave
 * if units are still available.
 */
export const RESTOCK_WAVE_MULTIPLIER = 2;
export const RESTOCK_WAVE_COOLDOWN_MS = 4 * 60 * 60 * 1000;
export const RESTOCK_LOW_STOCK_NOTE_LIMIT = 5;

/** A product id, as the catalogue spells them: `sleep-salve`, `tank-top`. */
const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** `site.automations` from content.json, or `{}`. */
function automationsOf(site) {
  const a = site && site.automations;
  return a && typeof a === "object" ? a : {};
}

/**
 * The numeric unit count for a product, or `null` when it does not track units.
 *
 * `undefined`, `null` and `""` all mean "not counted" -- which is NOT zero. A
 * salve with no `stock` field is made to order and always available; reading
 * that as "0 left" would silence every alert on the shop's best sellers.
 */
export function stockLevel(entry, liveCounts) {
  // Sizes counted separately: what the product has left across them.
  if (isOptionCounted(entry)) return productStock(entry, liveCounts);
  if (liveCounts instanceof Map && entry && liveCounts.has(entry.id)) {
    return Math.max(0, Math.floor(Number(liveCounts.get(entry.id)) || 0));
  }
  const raw = entry ? entry.stock : undefined;
  if (raw === null || raw === undefined || raw === "") return null;
  const count = Number(raw);
  return Number.isFinite(count) ? count : null;
}

/**
 * Is this product buyable right now? The same three fields the product card
 * reads, in the same order: `comingSoon` wins, then an explicit
 * `inStock: false`, then the unit count if there is one.
 */
export function isInStock(entry, liveCounts) {
  if (!entry) return false;
  if (entry.comingSoon) return false;
  if (entry.inStock === false) return false;
  const count = stockLevel(entry, liveCounts);
  return count === null || count > 0;
}

/**
 * Resolves what the form posted to a catalogue entry. Ids are how the modal
 * identifies a product (`<input name="product_id">`), but the name is accepted
 * as a fallback because the JSON contract documented in workers/README.md is
 * `{email, product}` and a caller may well send the display name there.
 *
 * @returns {object|null}
 */
export function findProduct(index, candidates) {
  if (!index || !index.size) return null;
  const wanted = candidates.map((c) => cleanSingleLine(c)).filter(Boolean);
  for (const value of wanted) {
    const hit = index.get(value);
    if (hit) return hit;
  }
  const lowered = wanted.map((v) => v.toLowerCase());
  for (const entry of index.values()) {
    if (lowered.includes(String(entry.name || "").toLowerCase())) return entry;
  }
  return null;
}

/* ------------------------------------------------------------- the emails */

export { findVariantOption };

/**
 * Exact live numeric stock for a specific `(product, variant)` pair, or `null`
 * when the item is buyable and does not track numeric stock. Returns `0` when
 * the product or variant is not buyable (`comingSoon`, `inStock: false`,
 * unknown variant, `soldOut`, or zero units).
 */
export function variantStockLevel(entry, variant, liveCounts) {
  if (!entry || entry.comingSoon || entry.inStock === false) return 0;
  const wanted = cleanSingleLine(variant);
  if (!wanted) return stockLevel(entry, liveCounts);
  const opt = findVariantOption(entry, wanted);
  if (!opt || opt.soldOut === true) return 0;
  if (isOptionCounted(entry)) {
    return optionStock(entry, opt, liveCounts);
  }
  return stockLevel(entry, liveCounts);
}

/**
 * Is a specific variant (or the whole product when `variant` is empty) buyable
 * right now?
 */
export function isVariantInStock(entry, variant, liveCounts) {
  const count = variantStockLevel(entry, variant, liveCounts);
  return count === null || count > 0;
}

/** `job_state` key for a `(productId, variant)` wave cooldown timestamp. */
export function restockWaveJobKey(productId, variant = "") {
  const cleanVariant = cleanSingleLine(variant);
  return cleanVariant
    ? `restock-wave:${productId}::${optionKey(cleanVariant)}`
    : `restock-wave:${productId}`;
}

/**
 * Maximum successful alert emails allowed in one wave for a `(product, variant)`,
 * bounded by the remaining tick `budget` and `RESTOCK_BATCH_LIMIT`.
 * Uncounted items (`stockCount === null`) fall back to the full remaining budget.
 */
export function restockWaveLimit(stockCount, budget = RESTOCK_BATCH_LIMIT) {
  const remaining = Math.min(RESTOCK_BATCH_LIMIT, Math.max(0, Math.floor(Number(budget) || 0)));
  if (remaining <= 0) return 0;
  if (stockCount === null) return remaining;
  const count = Number(stockCount);
  if (!Number.isFinite(count) || count <= 0) return 0;
  const wave = Math.min(
    RESTOCK_BATCH_LIMIT,
    Math.max(1, Math.floor(count) * RESTOCK_WAVE_MULTIPLIER)
  );
  return Math.min(remaining, wave);
}

/**
 * The back-in-stock note itself. The opening line is `restockEmailIntro` from
 * the CMS, so the owner can rewrite the pitch without a deploy; everything
 * around it is fixed, because the product name and the link have to be right.
 */
export function restockAlertEmail(product, intro, siteOrigin, variant = "", stockCount = null) {
  const cleanVariant = cleanSingleLine(variant);
  const baseName = (product && product.name) || "the thing you asked about";
  const name = cleanVariant ? `${baseName} (${cleanVariant})` : baseName;
  const isTicket = Boolean(product && product.isTicket);
  const lead = cleanSingleLine(intro) || DEFAULT_RESTOCK_INTRO;
  const available =
    stockCount !== null && Number.isFinite(Number(stockCount)) && Number(stockCount) > 0
      ? Math.floor(Number(stockCount))
      : null;
  const showLowStock = available !== null && available <= RESTOCK_LOW_STOCK_NOTE_LIMIT;
  if (isTicket) {
    const workshopId =
      (product && product.workshopId) ||
      String((product && product.id) || "").replace(/^ticket-/, "");
    const url = `${siteOrigin}/events.html#${encodeURIComponent(workshopId)}`;
    const lowStockNote = showLowStock
      ? `Only ${available} ${available === 1 ? "seat is" : "seats are"} currently open at Y'allternative Living, and spots are first come, first served.`
      : "";
    const bodyHtml =
      emailP(escapeHtml(lead)) +
      emailP(
        "You joined the waitlist for this workshop, and a spot just opened up. Seats are limited, so grab yours while it is open."
      ) +
      (lowStockNote ? emailP(escapeHtml(lowStockNote)) : "") +
      renderEmailButton(url, "Claim a spot") +
      emailP(
        "If you have already moved on, no hard feelings — this is the only email you get about it.",
        { muted: true, margin: "0" }
      );
    const html = renderEmailShell({
      preheader: `Spots just opened up for ${name}.`,
      heading: `${name} has open seats`,
      bodyHtml
    });
    const text =
      `${name} has open seats.\n\n${lead}\n\n` +
      "You joined the waitlist for this workshop, and a spot just opened up. " +
      (lowStockNote ? `${lowStockNote}\n\n` : "") +
      `Seats are limited, so grab yours while it is open:\n\n${url}\n\n` +
      "This is the only email you get about it.";
    return { subject: `Spot open: ${name}`, html, text };
  }
  const baseUrl = `${siteOrigin}/products/${(product && product.id) || ""}.html`;
  const url = cleanVariant ? `${baseUrl}?variant=${encodeURIComponent(cleanVariant)}` : baseUrl;
  const lowStockNote = showLowStock
    ? `Only ${available} ${available === 1 ? "is" : "are"} currently in stock at the shop, available first come, first served.`
    : "";
  const bodyHtml =
    emailP(escapeHtml(lead)) +
    emailP(
      "You asked us to tell you when it turned up again, so here we are. Everything is made in small batches, so this is not a huge pile."
    ) +
    (lowStockNote ? emailP(escapeHtml(lowStockNote)) : "") +
    renderEmailButton(url, "Take a look") +
    emailP(
      "If you have already moved on, no hard feelings — this is the only email you get about it.",
      { muted: true, margin: "0" }
    );
  const html = renderEmailShell({
    preheader: `${name} is back in stock in limited small-batch quantities.`,
    heading: `${name} is back`,
    bodyHtml
  });
  const text =
    `${name} is back.\n\n${lead}\n\n` +
    "You asked us to tell you when it turned up again, so here we are. " +
    (lowStockNote ? `${lowStockNote}\n\n` : "") +
    `Small batches, so it is not a huge pile:\n\n${url}\n\n` +
    "This is the only email you get about it.";
  return { subject: `Back in stock: ${name}`, html, text };
}

/**
 * The owner's daily "you are running out" note. One email listing everything at
 * or under the threshold, with the waiting-list count beside each row, because
 * "3 left and 11 people waiting" is a different decision from "3 left".
 *
 * @param {Array<{name: string, id: string, stock: number, waiting: number}>} rows
 */
export function lowStockEmail(rows, threshold, siteOrigin) {
  const count = rows.length;
  const listHtml = rows
    .map(
      (row) =>
        `<li style="margin-bottom:8px;"><strong>${escapeHtml(row.name)}</strong> — ` +
        `${escapeHtml(String(row.stock))} left` +
        (row.waiting > 0
          ? `, <strong>${escapeHtml(String(row.waiting))}</strong> waiting on a restock alert`
          : ", nobody on the waiting list") +
        "</li>"
    )
    .join("");
  const heading = `${count} item${count === 1 ? " is" : "s are"} running low`;
  const bodyHtml =
    emailP(`At or under ${escapeHtml(String(threshold))} left, as of this morning:`) +
    `<ul class="yl-body" style="margin:0 0 18px;padding-left:20px;font-size:15px;line-height:1.65;color:#221a14;">${listHtml}</ul>` +
    renderEmailButton(`${siteOrigin}/admin/`, "Update stock in the CMS") +
    emailP(
      "Anyone on a waiting list is emailed automatically the next hour after the count goes back up. You do not have to do it.",
      { muted: true, margin: "0" }
    );
  const html = renderEmailShell({
    preheader: `${heading} (at or under ${threshold} left).`,
    heading,
    bodyHtml,
    footerHtml: "Daily stock check &middot; Y&#39;allternative Living, Landrum, SC"
  });
  const text =
    `${count} item${count === 1 ? " is" : "s are"} running low (at or under ${threshold} left):\n\n` +
    rows
      .map(
        (row) =>
          `- ${row.name}: ${row.stock} left, ` +
          (row.waiting > 0 ? `${row.waiting} waiting on a restock alert` : "nobody waiting")
      )
      .join("\n") +
    `\n\nUpdate stock: ${siteOrigin}/admin/\n` +
    "Waiting lists are emailed automatically once the count goes back up.";
  return {
    subject: `Low stock: ${count} item${count === 1 ? "" : "s"} at or under ${threshold}`,
    html,
    text
  };
}

/* ---------------------------------------------------------------- the route */

export async function handleRestock(request, env, origin) {
  const body = await readJson(request, "Invalid request payload.");

  const email = cleanSingleLine(body.email);
  const product = cleanSingleLine(
    body.product || body.product_name || body.product_id || body.productId,
    200
  );
  const honeypot = body.website_hp || body.hp_field;

  // Silent honeypot rejection: same body, same status, nothing sent, nothing
  // stored, nothing logged.
  if (honeypot) {
    return json({ success: true, message: "Request received." }, 200, origin, env);
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Please enter a valid email address." }, 400, origin, env);
  }

  const limit = await checkRateLimit(env, `restock:${clientIp(request)}`, {
    ...RESTOCK_RATE_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json(
      { error: "Too many requests. Please wait a minute and try again." },
      429,
      origin,
      env
    );
  }

  const turnstileToken =
    typeof body["cf-turnstile-response"] === "string" ? body["cf-turnstile-response"].trim() : "";
  const turnstileCheck = await verifyTurnstileToken({
    request,
    env,
    token: turnstileToken,
    expectedAction: TURNSTILE_ACTIONS.RESTOCK_ALERT
  });
  if (!turnstileCheck.ok) {
    return json(
      {
        error:
          turnstileCheck.reason === "unavailable"
            ? "Verification is temporarily unavailable. Please try again shortly."
            : "Bot check failed. Please try again."
      },
      turnstileCheck.reason === "unavailable" ? 503 : 403,
      origin,
      env
    );
  }

  // Which product is this? The catalogue is the authority; an id it does not
  // know can never be matched to a restock, so storing one would be a row that
  // is read forever and acted on never.
  let index = new Map();
  try {
    index = await loadProductIndex(env, null);
  } catch (err) {
    console.warn("restock: product catalogue lookup failed:", err && err.message);
  }
  const entry = findProduct(index, [
    body.product_id,
    body.productId,
    body.product,
    body.product_name
  ]);
  if (index.size && !entry) {
    // The catalogue loaded and does not contain it. Refuse rather than pretend.
    return json(
      { error: "We could not find that product. Please refresh the page and try again." },
      400,
      origin,
      env
    );
  }

  const rawVariant = cleanSingleLine(body.variant, 120);
  let canonicalVariant = "";
  if (rawVariant) {
    if (entry) {
      const matchedOpt = findVariantOption(entry, rawVariant);
      if (!matchedOpt) {
        return json(
          {
            error:
              "We could not find that option for this product. Please refresh the page and try again."
          },
          400,
          origin,
          env
        );
      }
      canonicalVariant = matchedOpt.label;
    } else {
      canonicalVariant = rawVariant;
    }
  }

  if (!env.RESEND_API_KEY) {
    console.error("restock: RESEND_API_KEY is not configured; request not forwarded");
    return json(
      { error: "Restock alerts are temporarily unavailable. Please email us instead." },
      503,
      origin,
      env
    );
  }

  // The row the hourly alert job reads. A repeat signup is a no-op thanks to
  // UNIQUE(product_id, email) -- it is a success, not an error, and the shopper
  // is told the same thing either way.
  //
  // Never fatal: if the state layer is missing or unhappy, the owner still gets
  // the notification below and the shopper still gets a straight answer. The
  // route degrading to exactly what it did before this table existed is the
  // whole point of the try/catch.
  const productId =
    (entry && entry.id) ||
    (PRODUCT_ID_RE.test(cleanSingleLine(body.product_id || body.productId || body.product))
      ? cleanSingleLine(body.product_id || body.productId || body.product)
      : "");
  let alreadyStored = false;
  if (!env.STATE_DB) {
    console.warn(
      "restock: STATE_DB is not bound; the shop was notified but no back-in-stock " +
        "signup was stored, so nobody will be emailed automatically"
    );
  } else if (!productId) {
    console.warn("restock: no usable product id on the request; signup not stored");
  } else {
    try {
      await ensureSchema(env.STATE_DB);
      const stored = await addRestockSignup(env.STATE_DB, {
        productId,
        variant: canonicalVariant,
        email
      });
      await enableEmailTopic(env.STATE_DB, email, "restock");
      alreadyStored = Boolean(stored && stored.duplicate);
      console.log(
        `restock: signup for ${productId}${canonicalVariant ? ` (${canonicalVariant})` : ""} ${alreadyStored ? "already on file" : "stored"}`
      );
    } catch (err) {
      console.error(`restock: could not store the signup for ${productId}:`, err && err.message);
    }
  }

  // Skip re-emailing the owner when this exact (product, variant, email) is already on
  // file -- stops repeat submits from burning Resend quota.
  if (alreadyStored) {
    return json(
      {
        success: true,
        message: "You're on the list — we'll email you when it's back in stock."
      },
      200,
      origin,
      env
    );
  }

  const to = env.RESTOCK_NOTIFY_EMAIL || DEFAULT_NOTIFY_EMAIL;
  const from =
    env.RESTOCK_FROM_EMAIL ||
    env.GIFT_CARD_FROM_EMAIL ||
    "Y'allternative Living <orders@yallternativeliving.com>";
  const baseProductName = (entry && entry.name) || product || "this item";
  const safeProduct = canonicalVariant
    ? `${baseProductName} (${canonicalVariant})`
    : baseProductName;

  let delivered;
  try {
    const signupHtml = renderEmailShell({
      preheader: `${email} requested a restock alert for ${safeProduct}.`,
      heading: `Restock request: ${safeProduct}`,
      bodyHtml:
        emailP(
          `<strong>${escapeHtml(email)}</strong> wants to be told when <strong>${escapeHtml(safeProduct)}</strong> is back in stock.`
        ) +
        emailP(
          "They will be emailed automatically once this item is marked back in stock in the CMS.",
          { muted: true, margin: "0" }
        ),
      footerHtml: "Sent from yallternativeliving.com. Hit reply to write to them directly."
    });
    const res = await sendEmail(env, {
      from,
      to,
      // The requester's address is the reply-to, never the From: it is
      // unverified input and this account's sending reputation is not.
      reply_to: stripControlChars(email),
      subject: `Restock request: ${safeProduct}`,
      html: signupHtml,
      text: `${email} wants to be told when ${safeProduct} is back in stock.`
    });
    delivered = Boolean(res && res.ok);
  } catch (err) {
    console.error("restock: notification failed to send:", err && err.message);
    delivered = false;
  }

  if (!delivered) {
    return json(
      { error: "We could not record that request just now. Please try again shortly." },
      502,
      origin,
      env
    );
  }

  return json(
    {
      success: true,
      message: `Thank you! We'll notify ${email} when ${safeProduct} is back in stock.`
    },
    200,
    origin,
    env
  );
}

/* ----------------------------------------------------------------- the jobs */

/**
 * Hourly: email every pending signup whose product is in stock again.
 *
 * Ordering is deliberate. `notified_at` is set only AFTER the send comes back
 * ok, so a Resend outage is retried on the next tick rather than swallowed --
 * and it IS set for a suppressed or unmailable address, because reconsidering
 * an unsubscribed shopper every hour forever is its own kind of bug.
 *
 * At most RESTOCK_BATCH_LIMIT signups are handled per tick; a big list drains
 * over the next few hours. The cap is on rows handled, not sends, so a list
 * that is mostly suppressed addresses cannot turn one tick into a full scan.
 *
 * @returns {Promise<object>} a summary; never throws.
 */
export async function runRestockAlerts(env, ctx, now = Date.now()) {
  const db = env && env.STATE_DB;
  if (!db) {
    console.log("restock alerts: STATE_DB is not bound; nothing to send");
    return { skipped: "no-state-db" };
  }

  const site = await loadSiteSettings(env, ctx);
  if (site.enableRestockAlerts === false) {
    console.log("restock alerts: switched off in the CMS (site.enableRestockAlerts)");
    return { skipped: "disabled" };
  }
  if (!env.MAGIC_LINK_SECRET || !env.RESEND_API_KEY) {
    // Same rule the retention layer holds: no signing secret means no working
    // unsubscribe link, and no API key means no send at all. Both are quiet
    // configuration facts, not errors to page anyone about.
    console.log("restock alerts: MAGIC_LINK_SECRET and RESEND_API_KEY are both required; skipping");
    return { skipped: "unconfigured" };
  }

  const pending = await withD1Retry(() => pendingRestockCounts(db), {
    label: "restock-alerts:pendingRestockCounts"
  });
  if (!pending.length) return { sent: 0, skipped: 0, failed: 0, products: 0 };

  const index = await loadProductIndex(env, ctx);
  if (!index.size) {
    console.warn("restock alerts: the product catalogue is unreachable; skipping this tick");
    return { skipped: "no-catalog" };
  }

  // Overlay live D1 inventory counts so sold-out workshops and products with
  // positive static CMS seed counts do not send false alerts, and reopened
  // D1 seats trigger alerts immediately.
  const trackedIds = trackedProductsOf([...index.values()]).map((p) => p.id);
  let liveCounts = null;
  if (trackedIds.length) {
    try {
      liveCounts = await withD1Retry(() => availableCounts(db, trackedIds), {
        label: "restock-alerts:availableCounts"
      });
    } catch (err) {
      console.error(
        "restock alerts: live inventory lookup failed; skipping this tick:",
        err && err.message
      );
      return { skipped: "inventory-unavailable" };
    }
  }

  const siteOrigin = resolveSiteOrigin(env);
  const intro = automationsOf(site).restockEmailIntro;

  let budget = RESTOCK_BATCH_LIMIT;
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const products = [];

  for (const row of pending) {
    if (budget <= 0) break;
    const product = index.get(row.productId);
    const variant = cleanSingleLine(row.variant);
    const stockCount = variantStockLevel(product, variant, liveCounts);
    if (!product || (stockCount !== null && stockCount <= 0)) continue;

    const isCounted = stockCount !== null;
    const waveJobKey = isCounted ? restockWaveJobKey(row.productId, variant) : "";
    if (isCounted) {
      const lastWaveRaw = await getJobState(db, waveJobKey);
      const lastWaveAt = Number(lastWaveRaw);
      if (
        Number.isFinite(lastWaveAt) &&
        lastWaveAt > 0 &&
        now - lastWaveAt < RESTOCK_WAVE_COOLDOWN_MS
      ) {
        continue;
      }
    }

    const waveLimit = restockWaveLimit(stockCount, budget);
    if (waveLimit <= 0) continue;

    // Fetch up to the remaining tick budget in FIFO order so suppressed or
    // bounced rows can be closed without consuming wave slots for valid shoppers.
    const signups = await pendingRestockSignups(db, row.productId, budget, variant);
    if (!signups.length) continue;
    products.push(variant ? `${row.productId}:${variant}` : row.productId);

    const message = restockAlertEmail(product, intro, siteOrigin, variant, stockCount);
    const variantSlug = variant ? `-${optionKey(variant)}` : "";
    let waveSent = 0;
    let waveFailed = 0;
    for (const signup of signups) {
      if (budget <= 0) break;
      if (isCounted && waveSent + waveFailed >= waveLimit) break;
      budget -= 1;
      let result;
      try {
        result = await sendMarketingEmail(env, db, {
          to: signup.email,
          topic: "restock",
          subject: message.subject,
          html: message.html,
          text: message.text,
          // A SHA-256 of the address, never the address: this string ends up in
          // Resend's dashboard and in this Worker's logs.
          idempotencyKey: `restock-${product.id}${variantSlug}-${await hashEmail(signup.email)}`
        });
      } catch (err) {
        console.error(`restock alerts: send failed for ${product.id}:`, err && err.message);
        result = { ok: false };
      }
      if (result && result.ok) {
        sent += 1;
        waveSent += 1;
        await markRestockNotified(db, signup.id, now);
      } else if (result && result.skipped) {
        // Suppressed or unmailable. Terminal, not a failure: close the row
        // without consuming a wave slot so the next valid shopper is not blocked.
        skipped += 1;
        await markRestockNotified(db, signup.id, now);
      } else {
        failed += 1;
        waveFailed += 1;
      }
    }

    // Record the cooldown only when at least one email succeeded so
    // suppressed-only waves or transient Resend outages do not stall the queue.
    if (isCounted && waveSent > 0) {
      await setJobState(db, waveJobKey, String(Math.round(now)), now);
    }
  }

  if (sent || skipped || failed) {
    console.log(
      `restock alerts: ${sent} sent, ${skipped} skipped, ${failed} deferred across ` +
        `${products.length} product(s): ${products.join(", ")}`
    );
  }
  return { sent, skipped, failed, products: products.length };
}

/**
 * Once a day at 08:00 America/New_York: one note to the owner listing every
 * product at or under `site.automations.lowStockThreshold`, with the number of
 * shoppers waiting on a restock alert for it.
 *
 * Nothing low means no email. An inbox that gets a daily "all fine" is an inbox
 * that stops reading the ones that are not.
 *
 * @returns {Promise<object>} a summary; never throws.
 */
export async function runLowStockCheck(env, ctx, now = Date.now()) {
  const db = env && env.STATE_DB;
  if (!db) {
    console.log("low-stock: STATE_DB is not bound; nothing to check");
    return { skipped: "no-state-db" };
  }

  const clock = nyClock(now);
  // The hour gate first, so 23 of the 24 daily ticks cost nothing at all -- no
  // catalogue fetch, no D1 read.
  if (clock.hour < LOW_STOCK_HOUR) return { skipped: "too-early" };

  const site = await loadSiteSettings(env, ctx);
  if (site.enableLowStockAlerts === false) {
    console.log("low-stock: switched off in the CMS (site.enableLowStockAlerts)");
    return { skipped: "disabled" };
  }
  if (!env.RESEND_API_KEY) {
    console.log("low-stock: RESEND_API_KEY is not configured; skipping");
    return { skipped: "unconfigured" };
  }

  if (!(await claimDaily(db, LOW_STOCK_JOB, LOW_STOCK_HOUR, now))) {
    return { skipped: "already-ran-today" };
  }

  const index = await loadProductIndex(env, ctx);
  if (!index.size) {
    console.error("low-stock: the product catalogue is unreachable; no note sent today");
    return { skipped: "no-catalog" };
  }

  // Overlay live D1 inventory counts so items sold down below the CMS seed
  // (e.g. cream-deodorant: seed 5, live 0) are caught by the daily alert.
  const trackedIds = trackedProductsOf([...index.values()]).map((p) => p.id);
  let liveCounts = null;
  if (trackedIds.length) {
    try {
      liveCounts = await withD1Retry(() => availableCounts(db, trackedIds), {
        label: "low-stock:availableCounts"
      });
    } catch (err) {
      try {
        await setJobState(db, LOW_STOCK_JOB, "", now, { attempts: 1 });
      } catch {
        // Never mask the original D1 failure with a rollback error.
      }
      throw err;
    }
  }

  const configured = Number(automationsOf(site).lowStockThreshold);
  const threshold =
    Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_LOW_STOCK_THRESHOLD;

  const low = [];
  for (const entry of index.values()) {
    if (entry.comingSoon) continue;
    const count = stockLevel(entry, liveCounts);
    if (count === null || count > threshold) continue;
    low.push({ id: entry.id, name: entry.name, stock: count, waiting: 0 });
  }
  if (!low.length) {
    console.log(`low-stock: nothing at or under ${threshold}; no note sent`);
    return { sent: 0, low: 0 };
  }
  low.sort((a, b) => a.stock - b.stock || a.id.localeCompare(b.id));

  let pending;
  try {
    pending = await withD1Retry(
      () =>
        pendingRestockCountsFor(
          db,
          low.map((r) => r.id)
        ),
      { label: "low-stock:pendingRestockCountsFor" }
    );
  } catch (err) {
    // Release today's marker so the next hourly tick retries instead of
    // silently losing today's low-stock note.
    try {
      await setJobState(db, LOW_STOCK_JOB, "", now, { attempts: 1 });
    } catch {
      // Never mask the original D1 failure with a rollback error.
    }
    throw err;
  }
  const pendingMap = new Map(pending.map((p) => [p.productId, p.waiting]));
  for (const row of low) {
    row.waiting = pendingMap.get(row.id) || 0;
  }

  const message = lowStockEmail(low, threshold, resolveSiteOrigin(env));
  const to = env.ORDER_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL || DEFAULT_NOTIFY_EMAIL;
  let ok = false;
  try {
    const res = await sendEmail(
      env,
      {
        from: env.RESTOCK_FROM_EMAIL || fromAddress(env),
        to,
        reply_to: DEFAULT_NOTIFY_EMAIL,
        subject: message.subject,
        html: message.html,
        text: message.text
      },
      `low-stock-${clock.day}`
    );
    ok = Boolean(res && res.ok);
  } catch (err) {
    console.error("low-stock: the owner note failed to send:", err && err.message);
  }
  if (!ok) console.error("low-stock: the owner note was not delivered");
  console.log(
    `low-stock: ${low.length} product(s) at or under ${threshold}: ${low.map((r) => r.id).join(", ")}`
  );
  return { sent: ok ? 1 : 0, low: low.length, threshold };
}

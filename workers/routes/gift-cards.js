/**
 * @fileoverview Gift-card codes and the emails that carry them.
 *
 * WHAT CHANGED, AND WHY IT MATTERS
 * A gift card used to BE a Stripe Promotion Code: the balance was the coupon's
 * `amount_off`, and spending it meant deactivating one promotion code and
 * minting a replacement carrying the remainder ("rollover"). That is the shape
 * audit C-2 grew out of -- Stripe has no reserve-then-settle primitive for
 * stored value, so two tabs both read the full balance, both got a discount,
 * and nothing was ever debited.
 *
 * A code is now nothing but a NAME for a row in the GiftCardLedger Durable
 * Object (workers/state/gift-card-ledger.js), which is strongly consistent and
 * serialises every mutation for that code. Stripe never holds a balance again:
 * a redemption mints a single-use ephemeral coupon for the amount the ledger
 * agreed to hold, and that is all. There is no rollover, no promotion code per
 * card, and no second place a balance can be wrong.
 *
 * CODE FORMAT
 * `YALL-XXXX-XXXX-XXXX` -- 12 characters over a 32-symbol alphabet, so 32^12 ~=
 * 1.15e18 codes. The old format was 8 characters over 36 with modulo bias
 * (audit, Medium/Payments), i.e. ~2.8e12 with some codes far likelier than
 * others; the ledger makes a balance real, which makes guessing worth doing.
 * The alphabet is Crockford's base32: no I, L, O or U, so a handwritten code
 * cannot be read back wrong and the set cannot spell anything unfortunate.
 *
 * Being 2^5 symbols is not a coincidence either -- see randomGiftCardCode.
 */

import { escapeHtml } from "./http.js";
import { importHmacKey } from "../state/crypto.js";
import {
  emailLink,
  emailP,
  renderCodeWell,
  renderEmailButton,
  renderEmailShell,
  renderQuoteWell
} from "./email-shell.js";

/**
 * Crockford base32. Exactly 32 symbols: I/L/O are dropped as look-alikes of
 * 1/1/0 and U is dropped so no code can spell an obscenity.
 */
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 12;
export const CODE_PREFIX = "YALL";

/**
 * Generates an 8-symbol Crockford base32 reference (`YL-<PREFIX>-XXXX-XXXX`)
 * over `CODE_ALPHABET` (32^8 ~= 1.1e12 combinations, no I/L/O/U).
 *
 * @param {string} prefix two-letter domain prefix (e.g. "CR", "RC", "AE")
 * @param {(array: Uint8Array) => Uint8Array} [getRandomValues] optional CSPRNG for tests
 * @returns {string}
 */
export function generateReferenceCode(prefix, getRandomValues) {
  const rng = getRandomValues || ((array) => crypto.getRandomValues(array));
  const bytes = new Uint8Array(8);
  rng(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `YL-${prefix}-${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

/** Accepts the canonical grouped form and the same 12 characters typed flat. */
const GROUPED_RE = /^YALL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;
const FLAT_RE = /^YALL-([0-9A-Z]{12})$/;

/** `YALL-XXXXXXXXXXXX` -> `YALL-XXXX-XXXX-XXXX`. */
export function formatGiftCardCode(body) {
  const chars = String(body).toUpperCase();
  return `${CODE_PREFIX}-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/**
 * Is this string shaped like one of our codes? Format is checked BEFORE any
 * lookup, so a malformed guess costs no Durable Object request and cannot be
 * used to measure how long a real lookup takes.
 *
 * The legacy `YALL-(?:PTS-)?[A-Z0-9]{6,16}` shape is still accepted because
 * workers/state/gift-card-ledger.js's `normalizeCode` accepts it and the two
 * must not disagree about what a code is. No code in that shape was ever
 * issued -- the ledger ships with an empty world -- so this is only about the
 * two files agreeing.
 */
export function isGiftCardCode(value) {
  if (typeof value !== "string") return false;
  const clean = value.trim().toUpperCase().replace(/\s+/g, "");
  return (
    GROUPED_RE.test(clean) || FLAT_RE.test(clean) || /^YALL-(?:PTS-)?[A-Z0-9]{6,16}$/.test(clean)
  );
}

/**
 * A fresh random code.
 *
 * Unbiased by construction. The old `digest[i] % 36` gave the first four
 * symbols of a 36-symbol alphabet a 8/256 chance against 7/256 for the rest --
 * small, but it is exactly the sort of skew that shrinks a search. Here the
 * alphabet is 32 symbols and 256 is a whole multiple of 32, so every byte maps
 * to exactly one symbol with equal probability.
 *
 * The rejection-sampling loop is kept even though it can never reject at 32
 * symbols: it is what makes the function still correct if the alphabet is ever
 * changed to a size that does not divide 256. `limit` is the largest multiple
 * of the alphabet size that fits in a byte; anything at or above it would fold
 * unevenly and is drawn again.
 */
export function randomGiftCardCode(getRandomValues) {
  const rng = getRandomValues || ((array) => crypto.getRandomValues(array)); /* WebCrypto CSPRNG */
  const size = CODE_ALPHABET.length;
  const limit = Math.floor(256 / size) * size;
  let out = "";
  while (out.length < CODE_LENGTH) {
    const bytes = new Uint8Array(CODE_LENGTH);
    rng(bytes);
    for (const byte of bytes) {
      if (out.length === CODE_LENGTH) break;
      if (byte >= limit) continue; // would be biased -- draw again
      out += CODE_ALPHABET[byte % size];
    }
  }
  return formatGiftCardCode(out);
}

/**
 * The code for one purchased gift-card UNIT, derived rather than drawn.
 *
 * Stripe delivers `checkout.session.completed` at least once and retries for
 * about three days. A random code would mint a different card on every
 * redelivery, so the code is an HMAC of (session id, unit key) under the
 * webhook signing secret: the same delivery always derives the same string,
 * `ledger.issue()` sees a byte-identical re-issue and no-ops, and the buyer
 * gets one card rather than four.
 *
 * The signing secret is the key because it is already required for this webhook
 * to be processed at all and it never leaves Cloudflare -- deriving from the
 * session id alone would let anyone who saw a `cs_…` in a URL compute the code.
 *
 * Same unbiased mapping as above: 256 is a whole multiple of 32, so `byte % 32`
 * is exactly `byte & 31` and every symbol is equally likely.
 *
 * @param {string} sessionId Stripe Checkout Session id
 * @param {string} unitKey   "<line index>-<unit number>", stable per unit
 * @param {string} secret    STRIPE_WEBHOOK_SECRET
 */
export async function deriveGiftCardCode(sessionId, unitKey, secret) {
  const key = await importHmacKey(String(secret || ""), ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`gift-code-${sessionId}-${unitKey}`)
  );
  const bytes = new Uint8Array(signature);
  const size = CODE_ALPHABET.length;
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[bytes[i] % size];
  return formatGiftCardCode(out);
}

/**
 * Expand the `gift_card_N_*` metadata groups on a session into one entry per
 * card actually bought.
 *
 * One metadata GROUP per gift-card LINE, carrying its quantity -- not one group
 * per unit. Stripe caps a session at 50 metadata keys and silently rejects the
 * request past that, so the old per-unit expansion made a 13-card order fail
 * outright (audit H-8). The expansion happens here instead, where there is no
 * cap.
 *
 * `unitKey` is what feeds the code derivation, so it must be stable across
 * redeliveries: it is always `<line>-<unit>`, never a running counter.
 */
/** Maximum horizon for scheduling a digital gift card delivery (in days). */
export const GIFT_CARD_MAX_SCHEDULE_DAYS = 365;

const DELIVER_ON_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function nyDateTimeParts(ms) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(new Date(ms));
  const get = (type) => Number((parts.find((p) => p.type === type) || {}).value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute")
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatIsoDateUtc(year, month, day) {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Parses a `YYYY-MM-DD` send date and normalizes it to 9:00 AM America/New_York
 * (DST-aware: 14:00 UTC in EST, 13:00 UTC in EDT). Returns `null` if blank or
 * not a valid calendar date.
 *
 * @param {string} rawDate
 * @returns {{deliverOn: string, deliverAtMs: number}|null}
 */
export function parseGiftCardDeliverOn(rawDate) {
  if (typeof rawDate !== "string") return null;
  const trimmed = rawDate.trim();
  if (!trimmed) return null;
  const m = DELIVER_ON_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  // Start with 14:00 UTC (9:00 AM EST) and adjust to exact 09:00 America/New_York.
  let ts = Date.UTC(year, month - 1, day, 14, 0, 0);
  const got = nyDateTimeParts(ts);
  const gotAsUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, 0);
  const wantAsUtc = Date.UTC(year, month - 1, day, 9, 0, 0);
  ts += wantAsUtc - gotAsUtc;
  const verify = nyDateTimeParts(ts);
  if (
    verify.year !== year ||
    verify.month !== month ||
    verify.day !== day ||
    verify.hour !== 9 ||
    verify.minute !== 0
  ) {
    return null;
  }
  return {
    deliverOn: formatIsoDateUtc(year, month, day),
    deliverAtMs: ts
  };
}

/**
 * Validates an optional buyer-supplied send date against today..+365 days in
 * America/New_York. Returns `null` when omitted/blank.
 *
 * @param {string|undefined|null} rawDate
 * @param {number} [now]
 * @returns {{valid: true, deliverOn: string, deliverAtMs: number, isFuture: boolean}|{valid: false, error: string}|null}
 */
export function validateGiftCardDeliverOn(rawDate, now = Date.now()) {
  if (rawDate === undefined || rawDate === null) return null;
  const trimmed = String(rawDate).trim();
  if (!trimmed) return null;
  const parsed = parseGiftCardDeliverOn(trimmed);
  if (!parsed) {
    return { valid: false, error: "Please enter a valid send date (YYYY-MM-DD)." };
  }
  const todayNy = nyDateTimeParts(now);
  const todayIso = formatIsoDateUtc(todayNy.year, todayNy.month, todayNy.day);
  if (parsed.deliverOn < todayIso) {
    return { valid: false, error: "Send date cannot be in the past." };
  }
  const maxDate = new Date(
    Date.UTC(todayNy.year, todayNy.month - 1, todayNy.day + GIFT_CARD_MAX_SCHEDULE_DAYS)
  );
  const maxIso = formatIsoDateUtc(
    maxDate.getUTCFullYear(),
    maxDate.getUTCMonth() + 1,
    maxDate.getUTCDate()
  );
  if (parsed.deliverOn > maxIso) {
    return {
      valid: false,
      error: `Gift cards can be scheduled up to ${GIFT_CARD_MAX_SCHEDULE_DAYS} days in advance.`
    };
  }
  return {
    valid: true,
    deliverOn: parsed.deliverOn,
    deliverAtMs: parsed.deliverAtMs,
    isFuture: parsed.deliverAtMs > now
  };
}

function formatDeliverOnReadable(deliverOn) {
  const parsed = parseGiftCardDeliverOn(deliverOn);
  if (!parsed) return String(deliverOn || "");
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "long",
    day: "numeric",
    year: "numeric"
  }).format(new Date(parsed.deliverAtMs));
}

export const DEFAULT_GIFT_CARD_THEME = "classic";

/** Canonical occasion themes; kept in sync with assets/data/gift-card-themes.json. */
export const GIFT_CARD_THEMES = Object.freeze({
  classic: Object.freeze({
    slug: "classic",
    label: "Classic",
    editionLabel: "Classic Edition",
    styleToken: "classic",
    emailAccent: "#7f4a13",
    emailHeading: "You've received a gift",
    emailSubject: "You received a {amount} Y'allternative Living gift card!"
  }),
  birthday: Object.freeze({
    slug: "birthday",
    label: "Birthday",
    editionLabel: "Birthday Edition",
    styleToken: "birthday",
    emailAccent: "#9a4a1c",
    emailHeading: "Happy Birthday! You've received a gift",
    emailSubject: "Happy Birthday! You received a {amount} Y'allternative Living gift card!"
  }),
  "thank-you": Object.freeze({
    slug: "thank-you",
    label: "Thank You",
    editionLabel: "Thank You Edition",
    styleToken: "thank-you",
    emailAccent: "#8f3b49",
    emailHeading: "A little thank-you gift for you",
    emailSubject: "Thank you! You received a {amount} Y'allternative Living gift card!"
  }),
  "self-care": Object.freeze({
    slug: "self-care",
    label: "Self-Care",
    editionLabel: "Self-Care Edition",
    styleToken: "self-care",
    emailAccent: "#3f6349",
    emailHeading: "Time for a little self-care",
    emailSubject: "A self-care treat: you received a {amount} Y'allternative Living gift card!"
  }),
  holiday: Object.freeze({
    slug: "holiday",
    label: "Holiday",
    editionLabel: "Holiday Edition",
    styleToken: "holiday",
    emailAccent: "#6d3f5b",
    emailHeading: "Warm holiday wishes and a gift for you",
    emailSubject: "Happy Holidays! You received a {amount} Y'allternative Living gift card!"
  })
});

export function normalizeGiftCardTheme(raw) {
  const slug = String(raw == null ? "" : raw)
    .trim()
    .toLowerCase();
  return Object.hasOwn(GIFT_CARD_THEMES, slug) ? slug : DEFAULT_GIFT_CARD_THEME;
}

export function validateGiftCardTheme(raw) {
  const slug = String(raw == null ? "" : raw)
    .trim()
    .toLowerCase();
  if (!slug) return { valid: true, theme: DEFAULT_GIFT_CARD_THEME };
  if (!Object.hasOwn(GIFT_CARD_THEMES, slug)) {
    return { valid: false, theme: DEFAULT_GIFT_CARD_THEME, error: "Invalid gift card theme." };
  }
  return { valid: true, theme: slug };
}

export function giftCardThemeMeta(theme) {
  return GIFT_CARD_THEMES[normalizeGiftCardTheme(theme)];
}

export function giftCardUnitsFrom(metadata) {
  const meta = metadata || {};
  const lines = Object.keys(meta)
    .map((k) => {
      const m = /^gift_card_(\d+)_amount_cents$/.exec(k);
      return m ? Number(m[1]) : null;
    })
    .filter((n) => n !== null)
    .sort((a, b) => a - b);

  const units = [];
  for (const n of lines) {
    const prefix = `gift_card_${n}`;
    const parsedQty = parseInt(meta[`${prefix}_qty`], 10);
    const qty = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1;
    const parsedDeliverOn = parseGiftCardDeliverOn(meta[`${prefix}_deliver_on`]);
    const theme = normalizeGiftCardTheme(meta[`${prefix}_theme`]);
    for (let q = 1; q <= qty; q++) {
      units.push({
        unitKey: `${n}-${q}`,
        amountCents: Number(meta[`${prefix}_amount_cents`]),
        recipientEmail: meta[`${prefix}_recipient`],
        senderName: meta[`${prefix}_sender`],
        personalMessage: meta[`${prefix}_message`],
        theme,
        deliverOn: parsedDeliverOn ? parsedDeliverOn.deliverOn : null,
        deliverAtMs: parsedDeliverOn ? parsedDeliverOn.deliverAtMs : null
      });
    }
  }
  return units;
}

/* ------------------------------------------------------------------ email */

const DEFAULT_FROM = "Y'allternative Living <gifts@yallternativeliving.com>";

export function fromAddress(env) {
  return env.GIFT_CARD_FROM_EMAIL || env.RESEND_FROM_EMAIL || env.FROM_EMAIL || DEFAULT_FROM;
}

/**
 * Send one email through Resend.
 *
 * A plain fetch, not the SDK: `resend` is a Node package and this is a Worker.
 *
 * `idempotencyKey` is passed both as Resend's own `Idempotency-Key` header and
 * as `X-Entity-Ref-ID`, exactly as the retired Netlify function did, so a
 * redelivered webhook cannot send a second copy of a gift card.
 *
 * @returns {Promise<{ok: boolean, status: number}>} never throws for a refusal;
 *   the caller decides whether an unsent email should fail the webhook.
 */
export async function sendEmail(env, message, idempotencyKey) {
  const apiKey = env && env.RESEND_API_KEY ? String(env.RESEND_API_KEY).trim() : "";
  if (!apiKey) {
    // Refusing to pretend. The old default of a literal "re_test" key made a
    // missing configuration look healthy: the send failed, the failure was
    // logged as a warning, and the webhook still returned 200 (audit H-9).
    throw new Error("RESEND_API_KEY is not configured");
  }
  // A caller's own `message.headers` are MERGED, not replaced. The retention
  // sends put `List-Unsubscribe` and `List-Unsubscribe-Post` there, and an
  // earlier version of this function overwrote the whole object with the
  // idempotency pair -- which would have silently dropped the one header a
  // marketing email is required to carry.
  const messageHeaders = {
    ...(message && message.headers ? message.headers : {}),
    ...(idempotencyKey
      ? { "X-Entity-Ref-ID": idempotencyKey, "Idempotency-Key": idempotencyKey }
      : {})
  };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
    },
    body: JSON.stringify({
      ...message,
      headers: Object.keys(messageHeaders).length ? messageHeaders : undefined
    })
  });
  return { ok: Boolean(res && res.ok), status: res ? res.status : 502 };
}

/** The card itself, to the person it was bought for. */
export function recipientEmailBody(
  code,
  amountCents,
  senderName,
  personalMessage,
  shopNote,
  theme
) {
  const amount = (amountCents / 100).toFixed(2);
  const safeSender = senderName ? escapeHtml(senderName) : "Someone special";
  const note = typeof shopNote === "string" ? shopNote.trim() : "";
  const themeMeta = giftCardThemeMeta(theme);
  const accentBanner =
    `<p style="margin:0 0 14px;">` +
    `<span style="display:inline-block;padding:4px 10px;border-radius:999px;border:1px solid ${escapeHtml(themeMeta.emailAccent)};color:${escapeHtml(themeMeta.emailAccent)};font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">` +
    `${escapeHtml(themeMeta.editionLabel)}` +
    `</span></p>`;
  const bodyHtml =
    accentBanner +
    emailP(
      `<strong>${safeSender}</strong> sent you a <strong>$${escapeHtml(amount)}</strong> gift card to Y&#39;allternative Living.`
    ) +
    (note ? emailP(escapeHtml(note)) : "") +
    (personalMessage ? renderQuoteWell(personalMessage) : "") +
    renderCodeWell({
      label: "Your gift code",
      value: code,
      subline: "Unused balances carry over automatically to future orders."
    }) +
    renderEmailButton("https://yallternativeliving.com/shop.html", "Shop the collection") +
    emailP(
      `Enter your code in the cart or check your balance any time at ${emailLink(
        "https://yallternativeliving.com/shop.html#gift-cards",
        "yallternativeliving.com/shop"
      )}.`,
      { muted: true, margin: "0" }
    );
  const html = renderEmailShell({
    preheader: `${senderName || "Someone special"} sent you a $${amount} Y'allternative Living gift card.`,
    heading: themeMeta.emailHeading,
    bodyHtml
  });
  const text =
    `${senderName ? senderName : "Someone special"} sent you a $${amount} gift card to Y'allternative Living!\n\n` +
    (note ? `${note}\n\n` : "") +
    (personalMessage ? `Personal Message:\n"${personalMessage}"\n\n` : "") +
    `Your Gift Code: ${code}\n` +
    `Unused balances carry over automatically across purchases.\n\n` +
    `Enter this code at checkout on https://yallternativeliving.com to redeem your gift card.`;
  return {
    subject: themeMeta.emailSubject.replace("{amount}", `$${amount}`),
    html,
    text
  };
}

/** The buyer's backup copy, so a mistyped recipient address is recoverable. */
export function buyerEmailBody(code, amountCents, recipient, personalMessage, isSelfGift, options) {
  const amount = (amountCents / 100).toFixed(2);
  const deliverOn =
    options && typeof options.deliverOn === "string" ? options.deliverOn.trim() : "";
  const scheduledDateLabel = deliverOn ? formatDeliverOnReadable(deliverOn) : "";
  const lead = deliverOn
    ? `Thank you for your order. Your gift card for <strong>${escapeHtml(recipient)}</strong> is scheduled to be emailed on <strong>${escapeHtml(scheduledDateLabel)}</strong> at 9:00 AM ET.`
    : isSelfGift
      ? "Thank you for your order. Your gift card is ready to use whenever you are."
      : `Thank you for your order. We sent your gift card to <strong>${escapeHtml(recipient)}</strong>.`;
  const recordNote = deliverOn
    ? `Keep this email for your records. You can send the gift card early or resend it any time from ${emailLink("https://yallternativeliving.com/orders.html", "Your Orders")}.`
    : "Keep this email for your records. If your recipient has trouble finding theirs, you can share this code directly with them.";
  const bodyHtml =
    emailP(lead) +
    (personalMessage ? renderQuoteWell(personalMessage) : "") +
    renderCodeWell({
      label: "Gift card code (backup copy)",
      value: code,
      subline: `Value: $${amount} USD — unused balances carry over automatically.`
    }) +
    emailP(recordNote, { muted: true }) +
    renderEmailButton("https://yallternativeliving.com/shop.html", "Visit our shop");
  const html = renderEmailShell({
    preheader: deliverOn
      ? `Your $${amount} gift card for ${recipient} is scheduled for ${scheduledDateLabel}.`
      : isSelfGift
        ? `Your $${amount} Y'allternative Living gift card is ready.`
        : `Backup copy of the $${amount} gift card sent to ${recipient}.`,
    heading: deliverOn ? "Gift card scheduled" : "Gift card confirmation",
    bodyHtml
  });
  const textLead = deliverOn
    ? `Your gift card for ${recipient} is scheduled to be delivered on ${scheduledDateLabel} (${deliverOn}) at 9:00 AM ET.`
    : isSelfGift
      ? `Your gift card is ready to use.`
      : `We've sent the gift card to ${recipient}.`;
  const textFooter = deliverOn
    ? `Need to send it early or resend it later? Visit https://yallternativeliving.com/orders.html\n`
    : `Keep this code for your records or forward it to your recipient if needed.\n`;
  const text =
    `Thank you for your gift card purchase from Y'allternative Living!\n\n` +
    textLead +
    `\n\n` +
    `Gift card code (backup copy): ${code}\n` +
    `Value: $${amount} USD\n\n` +
    (personalMessage ? `Personal Message:\n"${personalMessage}"\n\n` : "") +
    textFooter +
    `Redeem at checkout on https://yallternativeliving.com`;
  return {
    subject: deliverOn
      ? `Gift Card Scheduled: $${amount} to ${recipient} (${deliverOn})`
      : isSelfGift
        ? `Your $${amount} Y'allternative Living gift card is ready!`
        : `Gift Card Sent: $${amount} to ${recipient}`,
    html,
    text
  };
}

/** "You spent $X, $Y is left" -- sent after a paid order that used a card. */
export function balanceUpdateEmailBody(code, spentCents, remainingCents) {
  const spent = (spentCents / 100).toFixed(2);
  const remaining = (remainingCents / 100).toFixed(2);
  const safeCode = escapeHtml(code);
  if (remainingCents > 0) {
    const bodyHtml =
      emailP(
        `You used <strong>$${escapeHtml(spent)}</strong> from your gift card on your recent order.`
      ) +
      renderCodeWell({
        label: "Remaining balance",
        value: `$${remaining}`,
        subline: `Code: ${code}`,
        isCode: false
      }) +
      emailP(
        `Your gift code <strong>${safeCode}</strong> stays active and carries over to future orders until the balance reaches $0.00.`,
        { muted: true }
      ) +
      renderEmailButton("https://yallternativeliving.com/shop.html", "Shop the collection");
    return {
      subject: `Gift Card Balance Update: $${remaining} remaining on ${code}`,
      html: renderEmailShell({
        preheader: `$${remaining} remaining on gift card ${code}.`,
        heading: "Gift card balance update",
        bodyHtml
      }),
      text:
        `Y'allternative Living Gift Card Balance Update\n\n` +
        `You spent $${spent} on your recent order.\n` +
        `Remaining Balance: $${remaining}\n` +
        `Gift Code: ${code}\n\n` +
        `Your code remains active and can be redeemed on your next order at https://yallternativeliving.com`
    };
  }
  const redeemedBodyHtml =
    emailP(
      `Your Y&#39;allternative Living gift card (<strong>${safeCode}</strong>) has been fully used ($${escapeHtml(spent)} applied). Final balance: <strong>$0.00</strong>.`
    ) +
    emailP("Thank you for shopping with us. We hope you love your small-batch goods.", {
      muted: true
    }) +
    renderEmailButton("https://yallternativeliving.com/shop.html", "Visit our shop");
  return {
    subject: `Gift Card Fully Redeemed: ${code}`,
    html: renderEmailShell({
      preheader: `Gift card ${code} has been fully redeemed ($0.00 balance).`,
      heading: "Gift card fully redeemed",
      bodyHtml: redeemedBodyHtml
    }),
    text:
      `Your Y'allternative Living gift card (${code}) has been fully redeemed ($${spent} spent).\n` +
      `Final Balance: $0.00.\n\n` +
      `Thank you for supporting small-batch handmade self-care!`
  };
}

/** "A refund put $X back on your card." */
export function refundEmailBody(code, restoredCents, balanceCents) {
  const restored = (restoredCents / 100).toFixed(2);
  const balance = (balanceCents / 100).toFixed(2);
  const bodyHtml =
    emailP(
      `An order refund has been processed. <strong>$${escapeHtml(restored)}</strong> has been added back to your gift card.`
    ) +
    renderCodeWell({
      label: "Available balance",
      value: `$${balance}`,
      subline: `Code: ${code}`,
      isCode: false
    }) +
    emailP("Your code stays active and ready for your next order.", { muted: true, margin: "0" });
  return {
    subject: `Gift Card Balance Restored: $${restored} added back to ${code}`,
    html: renderEmailShell({
      preheader: `$${restored} restored to gift card ${code}. New balance: $${balance}.`,
      heading: "Gift card balance restored",
      bodyHtml
    }),
    text: `Your gift card balance on ${code} has been restored by $${restored}. Total available balance: $${balance}.`
  };
}

/**
 * @fileoverview The public retention endpoints.
 *
 *   POST /api/unsubscribe         opt out of every marketing send  (token, no PII)
 *   POST /api/newsletter-signup   subscribe in Kit + email single-use welcome code
 *   POST /api/kit-webhook         Kit subscriber.subscriber_activate webhook
 *   POST /api/welcome-code        email or claim (via signed token) a welcome code
 *   POST /api/birthday-club       store an MM/DD birthday + consent
 *   GET|POST /api/birthday-club/confirm
 *                                 apply a member's emailed birthday change (token)
 *   POST /api/loyalty-balance     read a points balance (email AND a signed token)
 *
 * SHARED RULES
 * - Every one of them needs `STATE_DB`. Without it they return 503 rather than
 *   pretending: a birthday "saved" nowhere is the failure mode this repo has
 *   been bitten by before (see the restock route's header).
 * - Every one of them is rate-limited by IP through workers/state/rate-limit.js.
 *   A limiter is not the security boundary -- the token is -- but it slows an
 *   enumeration attempt and caps what an abusive caller can spend of the
 *   Stripe/Resend budget.
 * - No response distinguishes "we have never heard of this address" from "done".
 *   These endpoints must not become a way to test whether an address is a
 *   customer.
 */

import { ClientError, clientIp, escapeHtml, json, readJson } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { burnToken, signToken, verifyToken } from "../state/magic-link.js";
import { hasOrders } from "../state/orders.js";
import { balance } from "../state/loyalty.js";
import {
  EMAIL_TOPICS,
  canonicalEmailForDedupe,
  contactForUnsubId,
  enableEmailTopic,
  getEmailPreferences,
  getWelcomeCode,
  hashEmail,
  isSuppressed,
  normalizeEmail,
  normalizeMonthDay,
  saveBirthday,
  saveWelcomeCode,
  setEmailPreferences,
  updateBirthday,
  suppressEmail,
  verifyUnsubscribeToken
} from "../state/retention.js";
import { bytesToHex, hmacSha256, timingSafeEqualStrings } from "../state/crypto.js";
import { createPromotionCode } from "./stripe.js";
import {
  birthdayChangeEmail,
  retentionConfig,
  sendMarketingEmail,
  WELCOME_CODE_DAYS,
  welcomeCodeEmail
} from "./retention-emails.js";
import { kitSubscribe, kitSubscriberStatus } from "./kit.js";
import { emailP, renderEmailShell } from "./email-shell.js";

export const UNSUBSCRIBE_RATE_LIMIT = { limit: 20, period: 60 };
export const NEWSLETTER_SIGNUP_RATE_LIMIT = { limit: 5, period: 60 };
export const WELCOME_CODE_RATE_LIMIT = { limit: 5, period: 60 };
export const BIRTHDAY_RATE_LIMIT = { limit: 5, period: 60 };
export const LOYALTY_BALANCE_RATE_LIMIT = { limit: 10, period: 60 };

/**
 * Body reader that accepts BOTH a JSON fetch and a plain HTML form post, so
 * every form here still works with JavaScript switched off.
 *
 * @returns {Promise<{data: object, isForm: boolean}>}
 */
async function readBody(request) {
  const type = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const form = await request.formData();
    const data = {};
    for (const [key, value] of form.entries()) data[key] = typeof value === "string" ? value : "";
    return { data, isForm: true };
  }
  return { data: await readJson(request), isForm: false };
}

async function limited(request, env, key, limit) {
  const result = await checkRateLimit(env, `${key}:${await clientIp(request, env)}`, {
    ...limit,
    failOpen: true
  });
  return !result.success;
}

function stateUnavailable(origin, env, message) {
  return json({ error: message }, 503, origin, env);
}

/* -------------------------------------------------- GET|POST /api/unsubscribe */

function unsubscribeHtmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https://yallternativeliving.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}

const PREFERENCE_TOPICS = [
  {
    id: "lifecycle",
    label: "Order follow-ups & loyalty",
    description: "Usage guides, review requests, replenishment reminders, loyalty rewards, and welcome codes."
  },
  {
    id: "restock",
    label: "Back-in-stock alerts",
    description: "One-time notifications when a sold-out item you asked about returns."
  },
  {
    id: "market",
    label: "Local market reminders",
    description: "A day-before heads-up when we'll have a table at an upcoming market."
  },
  {
    id: "birthday",
    label: "Birthday club rewards",
    description: "Your annual birthday treat and birthday date confirmations."
  }
];

function renderPreferenceForm(action, topicsState) {
  const rows = PREFERENCE_TOPICS.map((item) => {
    const checked = topicsState && topicsState[item.id] ? " checked" : "";
    const inputId = `yl-topic-${item.id}`;
    return (
      '<label for="' +
      inputId +
      '" class="yl-well" style="display:flex;align-items:flex-start;gap:12px;padding:12px 14px;margin:0 0 10px;' +
      'background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;cursor:pointer;">' +
      `<input id="${inputId}" type="checkbox" name="topics" value="${item.id}"${checked} ` +
      'style="margin:3px 0 0;width:18px;height:18px;flex:0 0 18px;accent-color:#7f4a13;cursor:pointer;">' +
      '<span style="display:block;">' +
      `<strong class="yl-heading" style="display:block;font-size:14px;line-height:1.35;color:#221a14;">${escapeHtml(item.label)}</strong>` +
      `<span class="yl-muted" style="display:block;margin-top:2px;font-size:13px;line-height:1.45;color:#5b4d3d;">${escapeHtml(item.description)}</span>` +
      "</span></label>"
    );
  }).join("");

  return (
    emailP(
      "Choose which automated emails you want from Y'allternative Living. Order receipts and shipping notices for anything you buy always go through."
    ) +
    `<form method="POST" action="${escapeHtml(action)}" style="margin:18px 0 0;">` +
    '<fieldset style="border:0;margin:0 0 16px;padding:0;">' +
    '<legend class="yl-muted" style="font-size:12px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:#5b4d3d;margin:0 0 10px;padding:0;">Email topics</legend>' +
    rows +
    "</fieldset>" +
    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:18px 0 0;">' +
    '<button type="submit" name="action" value="save" class="yl-btn" style="display:inline-block;padding:12px 22px;border:none;border-radius:6px;background:#7f4a13;color:#faf5ea;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;cursor:pointer;">Save preferences</button>' +
    '<button type="submit" name="action" value="unsubscribe_all" class="yl-well" style="display:inline-block;padding:11px 18px;border:1px solid #b8a68e;border-radius:6px;background:#faf5ea;color:#221a14;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;cursor:pointer;">Unsubscribe from all emails</button>' +
    "</div>" +
    "</form>"
  );
}

/**
 * Human-clickable GET /api/unsubscribe?t=<token>.
 *
 * Deliberately does NOT mutate D1 on GET so email link scanners and prefetchers
 * cannot silently unsubscribe shoppers. Instead it validates the signed token,
 * loads saved topic preferences, and renders a JS-free preference center form
 * with per-topic checkboxes, a Save button, and a global unsubscribe button.
 */
export async function handleUnsubscribeGet(request, env) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return unsubscribeHtmlResponse(
      renderEmailShell({
        preheader: "Email preferences are temporarily unavailable.",
        heading: "Temporarily unavailable",
        bodyHtml: emailP(
          "We could not process that link right now. Please email hello@yallternativeliving.com and we will remove you immediately.",
          { margin: "0" }
        )
      }),
      503
    );
  }
  const url = new URL(request.url);
  const token = url.searchParams.get("t") || "";
  const check = await verifyUnsubscribeToken(config.signingSecret, token);
  if (!check.valid) {
    return unsubscribeHtmlResponse(
      renderEmailShell({
        preheader: "This unsubscribe link is not valid.",
        heading: "This link isn't valid",
        bodyHtml: emailP(
          "That unsubscribe link looks incomplete or expired. Email hello@yallternativeliving.com and we will take you off every marketing list right away.",
          { margin: "0" }
        )
      }),
      400
    );
  }
  await ensureSchema(env.STATE_DB);
  const email = await contactForUnsubId(env.STATE_DB, check.unsubId);
  const prefs = email
    ? await getEmailPreferences(env.STATE_DB, email)
    : {
        bounced: false,
        topics: { lifecycle: true, restock: true, market: true, birthday: true }
      };

  const action = `/api/unsubscribe?t=${encodeURIComponent(token)}`;
  const bodyHtml = renderPreferenceForm(action, prefs.topics);
  return unsubscribeHtmlResponse(
    renderEmailShell({
      preheader: "Manage your Y'allternative Living email preferences or unsubscribe.",
      heading: "Email preferences",
      bodyHtml,
      footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
    }),
    200
  );
}

/**
 * Parses a POST /api/unsubscribe body without losing repeated `topics` fields.
 *
 * Returns `{ token, mode: 'unsubscribe_all' | 'save', topics: Record<string, boolean> | null }`.
 */
async function readUnsubscribePost(request, queryToken) {
  const type = String(request.headers.get("Content-Type") || "").toLowerCase();
  const buildTopicsMap = (selectedList) => {
    const set = new Set(
      (Array.isArray(selectedList) ? selectedList : []).map((v) => String(v).trim())
    );
    const map = {};
    for (const t of EMAIL_TOPICS) map[t] = set.has(t);
    return map;
  };

  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const form = await request.formData();
    const token =
      queryToken || (typeof form.get("token") === "string" ? String(form.get("token")) : "");
    const oneClick = form.get("List-Unsubscribe");
    const action = typeof form.get("action") === "string" ? String(form.get("action")).trim() : "";
    if (oneClick === "One-Click" || action === "unsubscribe_all") {
      return { token, mode: "unsubscribe_all", topics: null };
    }
    const rawTopics = form
      .getAll("topics")
      .filter((v) => typeof v === "string")
      .map((v) => v.trim());
    if (action === "save" || rawTopics.length > 0) {
      return { token, mode: "save", topics: buildTopicsMap(rawTopics) };
    }
    return { token, mode: "unsubscribe_all", topics: null };
  }

  if (type.includes("application/json")) {
    const body = await readJson(request);
    const token = queryToken || (typeof body.token === "string" ? body.token : "");
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (action === "unsubscribe_all") {
      return { token, mode: "unsubscribe_all", topics: null };
    }
    if (body.preferences && typeof body.preferences === "object" && !Array.isArray(body.preferences)) {
      const map = {};
      for (const t of EMAIL_TOPICS) map[t] = Boolean(body.preferences[t]);
      return { token, mode: "save", topics: map };
    }
    if (Array.isArray(body.topics) || action === "save") {
      return { token, mode: "save", topics: buildTopicsMap(body.topics || []) };
    }
    return { token, mode: "unsubscribe_all", topics: null };
  }

  return { token: queryToken, mode: "unsubscribe_all", topics: null };
}

/**
 * One-click unsubscribe (RFC 8058) and topic preference center POST handler.
 *
 * The URL in every marketing email's `List-Unsubscribe` header points here and
 * carries `?t=<unsub_id>.<signature>` -- an HMAC of the address, never the
 * address. Mail clients POST that URL with `List-Unsubscribe=One-Click`, which
 * executes an immediate global opt-out across all four topics. Human shoppers
 * using the preference page POST `action=save` with selected `topics` checkboxes
 * or `action=unsubscribe_all`.
 *
 * A token that does not verify is refused before any database read, so this is
 * not a way to enumerate `email_contacts`. A token that verifies but names an
 * address we have never written to reports success anyway -- there is nothing
 * to unsubscribe from, and saying so would confirm the address is unknown.
 */
export async function handleUnsubscribe(request, env, origin) {
  if (!env.STATE_DB) {
    return stateUnavailable(origin, env, "Unsubscribe is temporarily unavailable.");
  }
  const config = retentionConfig(env);
  if (!config.signingSecret) {
    console.error("unsubscribe: MAGIC_LINK_SECRET is not configured");
    return stateUnavailable(origin, env, "Unsubscribe is temporarily unavailable.");
  }

  const url = new URL(request.url);
  const queryToken = url.searchParams.get("t") || "";
  if (queryToken) {
    const preCheck = await verifyUnsubscribeToken(config.signingSecret, queryToken);
    if (!preCheck.valid) {
      return json({ error: "That unsubscribe link is not valid." }, 400, origin, env);
    }
  }

  const parsed = await readUnsubscribePost(request, queryToken);
  const token = parsed.token || "";
  const check = await verifyUnsubscribeToken(config.signingSecret, token);
  if (!check.valid) {
    return json({ error: "That unsubscribe link is not valid." }, 400, origin, env);
  }

  if (await limited(request, env, "unsubscribe", UNSUBSCRIBE_RATE_LIMIT)) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  await ensureSchema(env.STATE_DB);
  const email = await contactForUnsubId(env.STATE_DB, check.unsubId);
  let savedTopics = { lifecycle: false, restock: false, market: false, birthday: false };
  if (parsed.mode === "save" && parsed.topics) {
    if (email) {
      const updated = await setEmailPreferences(env.STATE_DB, email, parsed.topics);
      savedTopics = updated.topics;
    } else {
      savedTopics = parsed.topics;
    }
  } else if (email) {
    await suppressEmail(env.STATE_DB, email, "unsubscribe");
  }

  const anySubscribed = EMAIL_TOPICS.some((t) => Boolean(savedTopics[t]));
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  if (accept.includes("text/html") && !accept.includes("application/json")) {
    const manageHref = `/api/unsubscribe?t=${encodeURIComponent(token)}`;
    if (parsed.mode === "save" && anySubscribed) {
      const enabledLabels = PREFERENCE_TOPICS.filter((t) => savedTopics[t.id]).map((t) => t.label);
      const listHtml =
        '<ul style="margin:0 0 16px;padding:0 0 0 20px;font-size:14px;line-height:1.6;">' +
        enabledLabels.map((label) => `<li>${escapeHtml(label)}</li>`).join("") +
        "</ul>";
      return unsubscribeHtmlResponse(
        renderEmailShell({
          preheader: "Your Y'allternative Living email preferences have been saved.",
          heading: "Preferences saved",
          bodyHtml:
            emailP("You're still subscribed to:") +
            listHtml +
            emailP(
              `Order receipts and shipping notices for future orders always go through. <a class="yl-link" style="color:#7f4a13;text-decoration:underline;" href="${escapeHtml(manageHref)}">Change preferences again</a>.`,
              { muted: true, margin: "0" }
            ),
          footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
        }),
        200
      );
    }
    return unsubscribeHtmlResponse(
      renderEmailShell({
        preheader: "You are unsubscribed from marketing emails.",
        heading: "You're off the list",
        bodyHtml:
          emailP(
            "No more marketing emails from Y'allternative Living. Order confirmations and shipping notices for future orders still work normally."
          ) +
          emailP(
            `Changed your mind? <a class="yl-link" style="color:#7f4a13;text-decoration:underline;" href="${escapeHtml(manageHref)}">Update your email preferences</a>.`,
            { muted: true, margin: "0" }
          ),
        footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
      }),
      200
    );
  }

  if (parsed.mode === "save" && anySubscribed) {
    return json(
      {
        success: true,
        preferences: savedTopics,
        message: "Your email preferences have been updated."
      },
      200,
      origin,
      env
    );
  }

  return json(
    {
      success: true,
      preferences: savedTopics,
      message: "You're off the list. No more marketing email from us."
    },
    200,
    origin,
    env
  );
}

/* ----------------------------------------------------- POST /api/welcome-code */

/**
 * What every accepted email-only welcome-code request is told, whoever typed
 * which address. The code itself is never returned to an email-only request.
 */
export const WELCOME_EMAILED_MESSAGE =
  "If that address is on our list and hasn't ordered with us before, your code is on its way to its inbox.";

/** Neutral confirmation returned by POST /api/newsletter-signup for every accepted address. */
export const NEWSLETTER_SIGNED_UP_MESSAGE =
  "You're on the list, y'all! Keep an eye on your inbox for your welcome note.";

/** Welcome emails one address may be sent per hour, whoever is asking. */
export const WELCOME_CODE_EMAIL_RATE_LIMIT = { limit: 3, period: 3600 };

/** Magic-link purpose and TTL (45 days, matching the promo code lifetime) for inbox claim links. */
export const WELCOME_CLAIM_PURPOSE = "welcome-claim";
export const WELCOME_CLAIM_TTL_SECONDS = WELCOME_CODE_DAYS * 24 * 60 * 60;

/**
 * Idempotently mints a single-use 45-day Stripe Promotion Code for an eligible
 * first-time subscriber and sends one welcome email containing both the code
 * and a signed claim link to `welcome.html?t=<token>`.
 *
 * @returns {Promise<{ok: boolean, status?: number, error?: string, skipped?: string, sent?: boolean}>}
 */
async function mintAndSendWelcomeCode(env, email, canonical, config) {
  const hash = await hashEmail(canonical);
  const perAddress = await checkRateLimit(env, `welcome-code-mail:${hash}`, {
    ...WELCOME_CODE_EMAIL_RATE_LIMIT,
    failOpen: true
  });
  if (!perAddress.success) return { ok: true, skipped: "rate_limited" };

  let stored = await getWelcomeCode(env.STATE_DB, canonical);
  if (!stored) {
    // First order only, in the Worker's own records: Stripe's restriction
    // cannot see a returning shopper (see the header).
    const exact = await hashEmail(email);
    if ((await hasOrders(env.STATE_DB, exact)) || (await hasOrders(env.STATE_DB, hash))) {
      return { ok: true, skipped: "existing_customer" };
    }
    const expiresAt = Math.floor(Date.now() / 1000) + WELCOME_CODE_DAYS * 86400;
    const promo = await createPromotionCode(
      env,
      {
        couponId: config.welcomeCouponId,
        maxRedemptions: 1,
        expiresAt,
        firstTimeTransaction: true,
        metadata: { purpose: "welcome", email_hash: hash, order_email_hash: exact }
      },
      // Same address, same key, same code -- even if two tabs race.
      `welcome-${hash}`
    );
    if (!promo) {
      console.error("welcome-code: Stripe refused the promotion code");
      return {
        ok: false,
        status: 502,
        error: "We could not make your code just now. Please try again shortly."
      };
    }
    await saveWelcomeCode(env.STATE_DB, {
      email: canonical,
      code: promo.code,
      promoId: promo.id,
      expiresAt: promo.expiresAt || expiresAt
    });
    // Re-read rather than trusting the mint: if two tabs raced, the INSERT OR
    // IGNORE above kept the first code and this sends that one.
    stored = (await getWelcomeCode(env.STATE_DB, canonical)) || {
      code: promo.code,
      expiresAt: promo.expiresAt || expiresAt
    };
  }

  const { token } = await signToken(config.signingSecret, {
    email: canonical,
    purpose: WELCOME_CLAIM_PURPOSE,
    ttlSeconds: WELCOME_CLAIM_TTL_SECONDS,
    maxTtlSeconds: WELCOME_CLAIM_TTL_SECONDS
  });
  const claimUrl = `${config.siteOrigin}/welcome.html?t=${encodeURIComponent(token)}`;
  const message = welcomeCodeEmail(stored.code, config.siteOrigin, claimUrl);

  let sent;
  try {
    sent = await sendMarketingEmail(env, env.STATE_DB, {
      to: email,
      topic: "lifecycle",
      subject: message.subject,
      html: message.html,
      text: message.text,
      // One send per address per hour at most (the limiter above), and a
      // Resend retry inside that hour is the same email, not a second one.
      idempotencyKey: `welcome-code-${hash.slice(0, 24)}-${Math.floor(Date.now() / 3600000)}`
    });
  } catch (err) {
    console.error("welcome-code: the email could not be sent:", err && err.message);
    sent = { ok: false };
  }
  // A suppressed address (unsubscribed or bounced) is told the same thing as
  // everyone else: it is not a subscriber, and saying so would say who is.
  if (sent && (sent.ok || sent.reason === "suppressed")) {
    return { ok: true, sent: Boolean(sent.ok) };
  }
  console.error(
    `welcome-code: the welcome email was not sent (${(sent && (sent.reason || sent.status)) || "error"})`
  );
  return {
    ok: false,
    status: 502,
    error: "We could not send your code just now. Please try again shortly."
  };
}

/**
 * Mints ONE Stripe Promotion Code for a new subscriber and EMAILS it, OR
 * exchanges a signed inbox claim token (`welcome.html?t=<token>`) for the
 * stored code so the page can reveal and auto-apply it.
 *
 * ANTI-ENUMERATION (2026-12 audit):
 *   - An email-only request NEVER receives a code in JSON. It always returns
 *     the same `{ configured: true, emailed: true, message }` for new,
 *     existing, suppressed, and returning addresses.
 *   - A signed token request (`{ token }`) only returns `{ configured: true,
 *     code, expiresAt }` when the HMAC signature, expiry, purpose
 *     (`welcome-claim`), and stored `welcome_codes` row all match. Any invalid
 *     or tampered token returns 403 with no code.
 *
 * When `STRIPE_WELCOME_COUPON_ID` is unset the route answers
 * `{ configured: false }` and welcome.html falls back to the CMS `welcomeCode`
 * field -- the only situation in which that static string is still shown.
 */
export async function handleWelcomeCode(request, env, origin) {
  const body = await readJson(request);
  const rawToken = typeof body.token === "string" ? body.token.trim() : "";

  if (rawToken) {
    if (await limited(request, env, "welcome-code", WELCOME_CODE_RATE_LIMIT)) {
      return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
    }

    const config = retentionConfig(env);
    if (!config.welcomeCouponId || !env.STRIPE_SECRET_KEY) {
      return json({ configured: false }, 200, origin, env);
    }
    if (!env.STATE_DB || !config.signingSecret) {
      if (env.STATE_DB && !config.signingSecret) {
        console.error("welcome-code: MAGIC_LINK_SECRET is not configured");
      }
      return stateUnavailable(origin, env, "Welcome codes are temporarily unavailable.");
    }

    const check = await verifyToken(config.signingSecret, rawToken, {
      purpose: WELCOME_CLAIM_PURPOSE
    });
    if (!check.valid || !check.email) {
      return json({ error: "That welcome link is not valid any more." }, 403, origin, env);
    }

    await ensureSchema(env.STATE_DB);
    const stored = await getWelcomeCode(env.STATE_DB, check.email);
    if (!stored || !stored.code) {
      return json({ error: "That welcome link is not valid any more." }, 403, origin, env);
    }

    return json(
      { configured: true, code: stored.code, expiresAt: stored.expiresAt },
      200,
      origin,
      env
    );
  }

  let email;
  let canonical;
  try {
    email = normalizeEmail(body.email);
    canonical = canonicalEmailForDedupe(email);
  } catch {
    throw new ClientError("Please enter the email address you just subscribed with.");
  }

  if (await limited(request, env, "welcome-code", WELCOME_CODE_RATE_LIMIT)) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const config = retentionConfig(env);
  if (!config.welcomeCouponId || !env.STRIPE_SECRET_KEY) {
    // Not an error: it is the documented "not set up yet" state, and the page
    // has a fallback for exactly this.
    return json({ configured: false }, 200, origin, env);
  }
  if (!env.STATE_DB || !config.signingSecret || !env.RESEND_API_KEY) {
    // The code can only be delivered by email now, and an email needs all
    // three: somewhere to keep the code, a signed unsubscribe link, a sender.
    if (env.STATE_DB && !config.signingSecret) {
      console.error("welcome-code: MAGIC_LINK_SECRET is not configured");
    }
    if (!env.RESEND_API_KEY) console.error("welcome-code: RESEND_API_KEY is not configured");
    return stateUnavailable(origin, env, "Welcome codes are temporarily unavailable.");
  }
  await ensureSchema(env.STATE_DB);

  const accepted = () =>
    json({ configured: true, emailed: true, message: WELCOME_EMAILED_MESSAGE }, 200, origin, env);

  const kit = await kitSubscriberStatus(env, email);
  if (kit === null) {
    console.error("welcome-code: Kit could not be asked whether the address subscribed");
    return json(
      { error: "We could not check your subscription just now. Please try again shortly." },
      503,
      origin,
      env
    );
  }
  if (kit === "not-subscribed") return accepted();
  if (kit === "unconfigured") {
    console.warn(
      "welcome-code: KIT_API_KEY is not set -- the code goes only to the typed inbox, but the subscription itself is not verified"
    );
  }

  const result = await mintAndSendWelcomeCode(env, email, canonical, config);
  if (!result.ok) {
    return json({ error: result.error }, result.status || 502, origin, env);
  }
  return accepted();
}

/* ------------------------------------------------ POST /api/newsletter-signup */

function newsletterPage(ok, message, status, siteOrigin) {
  const shop = `${siteOrigin}/shop.html`;
  const home = `${siteOrigin}/index.html`;
  const bodyHtml =
    emailP(escapeHtml(message)) +
    emailP(
      `<a class="yl-link" href="${escapeHtml(shop)}">Start shopping</a> &middot; ` +
        `<a class="yl-link" href="${escapeHtml(home)}">Back to home</a>`,
      { margin: "0" }
    );
  return unsubscribeHtmlResponse(
    renderEmailShell({
      preheader: ok ? "You're on the list." : "Newsletter signup did not go through.",
      heading: ok ? "You're on the list, y'all" : "That didn't go through",
      bodyHtml,
      footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
    }),
    status
  );
}

/**
 * First-party newsletter signup proxy for the sitewide footer form.
 *
 * Accepts both JSON (`fetch`) and plain-HTML form posts (progressive
 * enhancement when JS is off). Validates the address, rejects non-empty
 * `footer_website` honeypot submissions, enforces IP and per-address rate
 * limits, subscribes the address in Kit via the v4 API, and (unless Kit double
 * opt-in is enabled) mints an idempotent single-use 10% welcome code and sends
 * one welcome email containing both the code and a signed `welcome.html?t=...`
 * link.
 *
 * Always returns the same neutral confirmation message for new, existing,
 * suppressed, and returning addresses, and never exposes a promo code in the
 * response.
 */
export async function handleNewsletterSignup(request, env, origin) {
  const { data, isForm } = await readBody(request);
  const config = retentionConfig(env);

  const done = (payload, status) => {
    if (!isForm) return json(payload, status, origin, env);
    const ok = Boolean(payload && payload.success);
    const message = ok
      ? payload.message
      : status === 503
        ? "Newsletter signup is temporarily unavailable. Please try again shortly."
        : (payload && payload.error) || "That didn't go through. Please try again.";
    return newsletterPage(ok, message, status, config.siteOrigin);
  };

  if (typeof data.footer_website === "string" && data.footer_website.trim()) {
    return done({ error: "Submission rejected." }, 400);
  }

  let email;
  let canonical;
  try {
    email = normalizeEmail(data.email_address || data.email);
    canonical = canonicalEmailForDedupe(email);
  } catch {
    return done({ error: "Please enter a valid email address." }, 400);
  }

  if (await limited(request, env, "newsletter-signup", NEWSLETTER_SIGNUP_RATE_LIMIT)) {
    return done({ error: "Too many requests. Please try again in a minute." }, 429);
  }

  if (!env.STATE_DB) {
    return isForm
      ? done({ error: "unavailable" }, 503)
      : stateUnavailable(origin, env, "Newsletter signup is temporarily unavailable.");
  }
  await ensureSchema(env.STATE_DB);

  const kit = await kitSubscribe(env, email);
  if (!kit.ok) {
    if (kit.state === "unconfigured") {
      console.error(
        "newsletter-signup: neither KIT_API_KEY nor KIT_FORM_ID is configured -- refusing to silently drop signup"
      );
    } else {
      console.error("newsletter-signup: Kit subscription failed");
    }
    return done(
      { error: "We could not complete your signup just now. Please try again shortly." },
      503
    );
  }
  if (kit.state === "form-fallback") {
    console.warn(
      "newsletter-signup: KIT_API_KEY is not set -- subscribed via public Kit form fallback"
    );
  }

  // If Kit double opt-in is enabled (Kit returns an inactive subscriber or
  // KIT_DOUBLE_OPT_IN is set), defer welcome-code minting until the
  // authenticated `subscriber.subscriber_activate` webhook fires.
  const doubleOptIn =
    kit.state === "inactive" ||
    String(env.KIT_DOUBLE_OPT_IN || "")
      .trim()
      .toLowerCase() === "true";

  if (
    !doubleOptIn &&
    config.welcomeCouponId &&
    env.STRIPE_SECRET_KEY &&
    config.signingSecret &&
    env.RESEND_API_KEY
  ) {
    const result = await mintAndSendWelcomeCode(env, email, canonical, config);
    if (!result.ok) {
      return done({ error: result.error }, result.status || 502);
    }
  }

  return done({ success: true, message: NEWSLETTER_SIGNED_UP_MESSAGE }, 200);
}

/* ------------------------------------------------------ POST /api/kit-webhook */

async function verifyKitWebhookAuth(request, rawBody, secret) {
  const sigHeader =
    request.headers.get("x-kit-signature") || request.headers.get("x-kit-hmac-sha256") || "";
  if (sigHeader) {
    const provided = sigHeader.trim().replace(/^sha256=/i, "").toLowerCase();
    const expected = bytesToHex(await hmacSha256(secret, rawBody));
    return timingSafeEqualStrings(expected, provided);
  }
  const secretHeader = request.headers.get("x-kit-webhook-secret") || "";
  if (secretHeader) {
    return timingSafeEqualStrings(secret, secretHeader.trim());
  }
  return false;
}

/**
 * Authenticated Kit webhook for double opt-in (`subscriber.subscriber_activate`).
 *
 * Answers 404 when `KIT_WEBHOOK_SECRET` is unset so the route has no surface
 * unless double opt-in webhook delivery is enabled.
 */
export async function handleKitWebhook(request, env, origin) {
  const secret =
    env && typeof env.KIT_WEBHOOK_SECRET === "string" ? env.KIT_WEBHOOK_SECRET.trim() : "";
  if (!secret) {
    return json({ error: "Not found" }, 404, origin, env);
  }

  const rawBody = await request.text();
  if (!(await verifyKitWebhookAuth(request, rawBody, secret))) {
    return json({ error: "Invalid webhook signature." }, 401, origin, env);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400, origin, env);
  }
  if (!payload || typeof payload !== "object") {
    return json({ error: "Invalid JSON payload." }, 400, origin, env);
  }

  const eventName = String(payload.event || payload.event_type || "")
    .trim()
    .toLowerCase();
  if (eventName && eventName !== "subscriber.subscriber_activate") {
    return json({ received: true, ignored: true }, 200, origin, env);
  }

  const rawEmail =
    payload.subscriber && typeof payload.subscriber.email_address === "string"
      ? payload.subscriber.email_address
      : "";
  let email;
  let canonical;
  try {
    email = normalizeEmail(rawEmail);
    canonical = canonicalEmailForDedupe(email);
  } catch {
    return json({ received: true, ignored: true }, 200, origin, env);
  }

  const config = retentionConfig(env);
  if (!env.STATE_DB) {
    return stateUnavailable(origin, env, "Welcome codes are temporarily unavailable.");
  }
  if (
    !config.welcomeCouponId ||
    !env.STRIPE_SECRET_KEY ||
    !config.signingSecret ||
    !env.RESEND_API_KEY
  ) {
    return json({ received: true, skipped: "unconfigured" }, 200, origin, env);
  }

  await ensureSchema(env.STATE_DB);
  const result = await mintAndSendWelcomeCode(env, email, canonical, config);
  if (!result.ok) {
    return json({ error: result.error }, result.status || 502, origin, env);
  }
  return json({ received: true }, 200, origin, env);
}

/* ---------------------------------------------------- POST /api/birthday-club */

/** Every successful birthday-club answer, new member or not (see below). */
export const BIRTHDAY_SAVED_MESSAGE =
  "You're in. We'll send something your way on the day. If this address was already in the club with a different date, we've emailed it a link to confirm the change.";

/** Change-confirmation emails one address may be sent per day. */
export const BIRTHDAY_CHANGE_EMAIL_RATE_LIMIT = { limit: 3, period: 86400 };

/** How long a birthday-change link works. */
export const BIRTHDAY_CHANGE_TTL_SECONDS = 24 * 60 * 60;

/** A change token's purpose carries the new date: `bday-MM-DD`. */
const BIRTHDAY_CHANGE_PURPOSE = /^bday-(\d{2})-(\d{2})$/;

/**
 * The no-JavaScript answer: a small page of its own, not a 303. The redirect
 * it replaces landed on thank-you.html?birthday=saved, which only
 * thank-you.js can read -- so with JavaScript off the visitor saw the static
 * "Your order is in" copy and no word about their birthday (forms audit).
 */
function birthdayPage(ok, message, status, siteOrigin) {
  const shop = `${siteOrigin}/shop.html`;
  const retry = `${siteOrigin}/thank-you.html#birthday-club-reward`;
  const bodyHtml =
    emailP(escapeHtml(message)) +
    (ok
      ? emailP(`<a class="yl-link" href="${escapeHtml(shop)}">Back to the shop</a>`, {
          margin: "0"
        })
      : emailP(
          `<a class="yl-link" href="${escapeHtml(retry)}">Try again</a> &middot; ` +
            `<a class="yl-link" href="${escapeHtml(shop)}">Back to the shop</a>`,
          { margin: "0" }
        ));
  return unsubscribeHtmlResponse(
    renderEmailShell({
      preheader: ok ? "Birthday saved." : "Your birthday was not saved.",
      heading: ok ? "You're in the birthday club" : "That didn't save",
      bodyHtml,
      footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
    }),
    status
  );
}

/**
 * Birthday club membership: an address, MM/DD, and when they said yes.
 *
 * NO YEAR, anywhere -- not in the form, not in the column, not in this handler.
 * A month and day cannot be turned into an age or used as a bank's security
 * question, which is the entire reason the existing form only ever asked for
 * MM/DD (research-J §4).
 *
 * A DIFFERENT DATE FOR AN ADDRESS ALREADY IN THE CLUB is not written here:
 * the form is unauthenticated, and letting it overwrite would let anybody
 * move somebody else's birthday (saveBirthday). It used to be dropped while
 * the page said "You're in" -- a corrected date silently ignored. Now the
 * address is emailed a signed link (BIRTHDAY_CHANGE_TTL_SECONDS) that
 * applies the new date when clicked (handleBirthdayConfirm). The answer on
 * screen is BIRTHDAY_SAVED_MESSAGE in every case, so it says what happened
 * without telling a stranger whether the address was already a member.
 *
 * Accepts a JSON fetch or a plain form post, so the form still works with
 * JavaScript off; a form post gets a small HTML page back (birthdayPage).
 */
export async function handleBirthdayClub(request, env, origin) {
  const { data, isForm } = await readBody(request);
  const config = retentionConfig(env);

  const done = (payload, status) => {
    if (!isForm) return json(payload, status, origin, env);
    const ok = Boolean(payload && payload.success);
    const message = ok
      ? payload.message
      : status === 503
        ? "The birthday club is temporarily unavailable. Please try again later."
        : (payload && payload.error) || "That didn't save. Please try again.";
    return birthdayPage(ok, message, status, config.siteOrigin);
  };

  // Same silent honeypot the restock route uses: a bot that can tell it was
  // caught is a bot that stops filling the field in.
  if (data.website_hp || data.bday_website) {
    return done({ success: true, message: BIRTHDAY_SAVED_MESSAGE }, 200);
  }

  let email;
  let monthDay;
  try {
    email = normalizeEmail(data.email || data.email_address);
  } catch {
    return done({ error: "Please enter a valid email address." }, 400);
  }
  try {
    monthDay = normalizeMonthDay(data.birthday || data.monthDay || data["fields[birthday]"]);
  } catch {
    return done({ error: "Please give your birthday as MM/DD, e.g. 06/14." }, 400);
  }

  if (await limited(request, env, "birthday-club", BIRTHDAY_RATE_LIMIT)) {
    return done({ error: "Too many requests. Please try again in a minute." }, 429);
  }
  if (!env.STATE_DB) {
    return isForm
      ? done({ error: "unavailable" }, 503)
      : stateUnavailable(origin, env, "The birthday club is temporarily unavailable.");
  }
  await ensureSchema(env.STATE_DB);
  const result = await saveBirthday(env.STATE_DB, { email, monthDay, source: "thank-you" });
  // Fresh signups re-enable only "birthday" for non-bounced, non-manually-suppressed
  // addresses; for already-registered members, do not let an unauthenticated repeat
  // submit re-enable an opted-out topic or email a change link.
  if (!result.alreadyRegistered) {
    await enableEmailTopic(env.STATE_DB, email, "birthday");
  } else {
    const suppressed = await isSuppressed(env.STATE_DB, email, "birthday");
    if (!suppressed) {
      await enableEmailTopic(env.STATE_DB, email, "birthday");
      if (result.requestedMonthDay !== result.monthDay) {
        const sent = await sendBirthdayChangeLink(env, email, result.requestedMonthDay);
        if (!sent) {
          return done({ error: "That didn't save just now. Please try again in a moment." }, 502);
        }
      }
    }
  }

  return done({ success: true, message: BIRTHDAY_SAVED_MESSAGE }, 200);
}

/**
 * Emails the change link. Returns false when unconfigured (no
 * MAGIC_LINK_SECRET or RESEND_API_KEY) or when a send was attempted and
 * failed; a limited or suppressed address returns true (nothing to report,
 * and nothing that would tell a stranger about the address).
 */
async function sendBirthdayChangeLink(env, email, monthDay) {
  const config = retentionConfig(env);
  if (!config.signingSecret || !env.RESEND_API_KEY) {
    console.error(
      "birthday-club: a member asked for a new date but MAGIC_LINK_SECRET or RESEND_API_KEY is unset"
    );
    return false;
  }
  const hash = await hashEmail(canonicalEmailForDedupe(email));
  const perAddress = await checkRateLimit(env, `birthday-change:${hash}`, {
    ...BIRTHDAY_CHANGE_EMAIL_RATE_LIMIT,
    failOpen: true
  });
  if (!perAddress.success) return true;
  const { token } = await signToken(config.signingSecret, {
    email,
    purpose: `bday-${monthDay}`,
    ttlSeconds: BIRTHDAY_CHANGE_TTL_SECONDS
  });
  const confirmUrl = `${config.siteOrigin}/api/birthday-club/confirm?t=${encodeURIComponent(token)}`;
  const message = birthdayChangeEmail(monthDay, confirmUrl);
  try {
    const sent = await sendMarketingEmail(env, env.STATE_DB, {
      to: email,
      topic: "birthday",
      subject: message.subject,
      html: message.html,
      text: message.text,
      idempotencyKey: `birthday-change-${hash.slice(0, 24)}-${monthDay}-${Math.floor(Date.now() / 3600000)}`
    });
    if (sent && (sent.ok || sent.reason === "suppressed")) return true;
    console.error(
      `birthday-club: change link not sent (${(sent && (sent.reason || sent.status)) || "error"})`
    );
    return false;
  } catch (err) {
    console.error("birthday-club: change link not sent:", err && err.message);
    return false;
  }
}

async function readBirthdayChangeToken(env, token) {
  const config = retentionConfig(env);
  const check = await verifyToken(config.signingSecret, String(token || ""));
  const match = check.valid ? BIRTHDAY_CHANGE_PURPOSE.exec(String(check.purpose || "")) : null;
  if (!match || !check.email) return null;
  let monthDay;
  try {
    monthDay = normalizeMonthDay(`${match[1]}-${match[2]}`);
  } catch {
    return null;
  }
  return { ...check, monthDay };
}

function birthdayConfirmPage(heading, bodyHtml, status) {
  return unsubscribeHtmlResponse(
    renderEmailShell({
      preheader: heading,
      heading,
      bodyHtml,
      footerHtml: "Y&#39;allternative Living &middot; Landrum, SC"
    }),
    status
  );
}

/**
 * GET /api/birthday-club/confirm?t=<token> -- the link in the change email.
 *
 * Renders a button and changes nothing, for the same reason the unsubscribe
 * link does: mail scanners and link prefetchers fetch every URL in an email,
 * and a GET that wrote would let them confirm a change nobody asked for.
 */
export async function handleBirthdayConfirmGet(request, env) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return birthdayConfirmPage(
      "Temporarily unavailable",
      emailP("We could not process that link right now. Please try again later.", {
        margin: "0"
      }),
      503
    );
  }
  const token = new URL(request.url).searchParams.get("t") || "";
  const check = await readBirthdayChangeToken(env, token);
  if (!check) {
    return birthdayConfirmPage(
      "This link isn't valid",
      emailP(
        "That link has expired or is incomplete. Send the date again from the birthday club form and we will email a fresh one.",
        { margin: "0" }
      ),
      400
    );
  }
  const [mm, dd] = check.monthDay.split("-");
  const action = `/api/birthday-club/confirm?t=${encodeURIComponent(token)}`;
  return birthdayConfirmPage(
    "Confirm your birthday",
    emailP(`Change the birthday on file to <strong>${escapeHtml(`${mm}/${dd}`)}</strong>?`) +
      `<form method="POST" action="${escapeHtml(action)}" style="margin:20px 0 0;">` +
      '<button type="submit" class="yl-btn" style="display:inline-block;padding:12px 24px;border:none;border-radius:6px;background:#7f4a13;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;cursor:pointer;">Yes, change it</button>' +
      "</form>",
    200
  );
}

/**
 * POST /api/birthday-club/confirm?t=<token> -- applies the change. The token
 * is single-use (burnToken) and only ever minted into an email to the address
 * it names, so whoever clicks it can read that inbox.
 */
export async function handleBirthdayConfirm(request, env) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return birthdayConfirmPage(
      "Temporarily unavailable",
      emailP("We could not process that link right now. Please try again later.", {
        margin: "0"
      }),
      503
    );
  }
  const token = new URL(request.url).searchParams.get("t") || "";
  const check = await readBirthdayChangeToken(env, token);
  await ensureSchema(env.STATE_DB);
  if (!check || !(await burnToken(env.STATE_DB, check.tokenId, check.expiresAt))) {
    return birthdayConfirmPage(
      "This link isn't valid",
      emailP(
        "That link has expired or was already used. Send the date again from the birthday club form and we will email a fresh one.",
        { margin: "0" }
      ),
      400
    );
  }
  await updateBirthday(env.STATE_DB, { email: check.email, monthDay: check.monthDay });
  const [mm, dd] = check.monthDay.split("-");
  return birthdayConfirmPage(
    "Birthday updated",
    emailP(
      `Done. The birthday on file is now <strong>${escapeHtml(`${mm}/${dd}`)}</strong>, and we'll send something your way on the day.`
    ) +
      emailP(
        `<a class="yl-link" href="${escapeHtml(`${config.siteOrigin}/shop.html`)}">Back to the shop</a>`,
        { margin: "0" }
      ),
    200
  );
}

/* -------------------------------------------------- POST /api/loyalty-balance */

/**
 * Reads an Alt-Points balance.
 *
 * REQUIRES BOTH the address and a signed `points` token that was emailed to
 * that address. Balance-by-email-alone would let anyone type a customer's
 * address into a form and learn what they have spent; that is the shape of the
 * bug audit finding C-1 was about, in read-only form.
 *
 * The token is NOT burned. It reads, it does not spend, and a link at the foot
 * of an email has to keep working on the second click.
 */
export async function handleLoyaltyBalance(request, env, origin) {
  const body = await readJson(request);
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return stateUnavailable(origin, env, "Points are temporarily unavailable.");
  }

  if (await limited(request, env, "loyalty-balance", LOYALTY_BALANCE_RATE_LIMIT)) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  let email;
  try {
    email = normalizeEmail(body.email);
  } catch {
    throw new ClientError("Please enter a valid email address.");
  }
  const check = await verifyToken(config.signingSecret, String(body.token || ""), {
    purpose: "points"
  });
  // One message for every refusal. Saying "expired" versus "wrong email" tells
  // a caller which half they got right.
  if (!check.valid || check.email !== email) {
    return json({ error: "That points link is not valid any more." }, 403, origin, env);
  }

  await ensureSchema(env.STATE_DB);
  const points = await balance(env.STATE_DB, email);
  return json(
    {
      balance: points,
      threshold: config.loyaltyThreshold,
      rewardCents: config.loyaltyRewardCents,
      // How many more points until the Worker mints a code on its own. There is
      // nothing to click: redemption is automatic (see payOutLoyalty).
      pointsToReward: Math.max(0, config.loyaltyThreshold - points)
    },
    200,
    origin,
    env
  );
}

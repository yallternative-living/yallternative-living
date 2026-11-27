/**
 * @fileoverview First-party contact and review form handler for the checkout Worker.
 *
 * Mounted on the existing Cloudflare Worker (workers/checkout.js) at:
 *   POST /api/contact  (contact.html)
 *   POST /api/review   (reviews.html, shop.html, products/*.html)
 *
 * Replaces Formspree so inquiries and reviews stay on our own domain with zero
 * third-party black-box spam drops, full Resend delivery visibility, and an
 * automatic plain-text confirmation email to the customer (sent ONLY after
 * Resend accepts Savanna's notification email).
 *
 * HONEST HONEYPOT POLICY (matches workers/routes/safety-report.js):
 *   Formspree's `_gotcha` silently discarded submissions while returning 200 OK,
 *   so any browser/password-manager autofill that populated the hidden input
 *   told a real customer "Your message has been sent" while leaving zero trace
 *   in Formspree or email. Here, a populated honeypot still sends nothing and
 *   spends zero Resend quota, but answers `{ ok: true, sent: false, error: ... }`
 *   so main.js displays the honest mailto fallback instead of faking success.
 *
 * RATE LIMITING & OPTIONAL TURNSTILE:
 *   Enforces per-client-IP and per-recipient-hash limits through the shared
 *   RATE_LIMIT_COUNTER Durable Object (fail-open if unbound). If
 *   TURNSTILE_SECRET_KEY is configured later, also verifies `cf-turnstile-response`.
 *
 * ZERO PII IN LOGS:
 *   Never logs submitter emails, names, or message bodies.
 */

import { ClientError, clientIp, escapeHtml, json, stripControlChars } from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { hashEmail } from "../state/retention.js";
import { sendEmail } from "./gift-cards.js";

export const DEFAULT_CONTACT_EMAIL = "hello@yallternativeliving.com";
export const DEFAULT_REVIEW_EMAIL = "shop@yallternativeliving.com";
export const DEFAULT_CONTACT_FROM = "Y'allternative Living <hello@yallternativeliving.com>";

const MAX_FIELD = 5000;
const MAX_EMAIL = 254;
const MAX_SUBJECT_NAME = 100;
const MAX_PRODUCT = 200;

/** Per client IP: a person sending a message and a review is fine; a flood is not. */
export const CONTACT_IP_RATE_LIMIT = { limit: 5, period: 600 };
/** Per recipient hash: caps how often anyone can trigger confirmations to one inbox. */
export const CONTACT_RECIPIENT_RATE_LIMIT = { limit: 3, period: 3600 };

const SIGNATURE = ["", "Y'allternative Living", "Landrum, SC"];

export const CONFIRMATIONS = {
  contact: {
    subject: "We got your message",
    text: [
      "Thanks, y'all!",
      "",
      "This is an automatic note to let you know your message arrived.",
      "We typically respond within two business days.",
      "",
      "If you want to add anything before then, just reply to this email.",
      ...SIGNATURE
    ].join("\n")
  },
  review: {
    subject: "We got your review",
    text: [
      "Thanks, y'all!",
      "",
      "This is an automatic note to let you know your review arrived.",
      "Savanna reads every one before it's posted, so it might take a few days",
      "to show up. Your email address stays private: we never publish it.",
      ...SIGNATURE
    ].join("\n")
  }
};

function cleanMultiline(value, maxLen = MAX_FIELD) {
  if (typeof value !== "string") return "";
  return stripControlChars(value.replace(/\r\n?/g, "\n")).slice(0, maxLen).trim();
}

function oneLine(value, maxLen = MAX_FIELD) {
  return cleanMultiline(value, maxLen).replace(/[\r\n\t]+/g, " ");
}

function pickField(data, names, maxLen = MAX_FIELD, multiline = false) {
  for (const key of names) {
    const raw = data[key];
    if (typeof raw === "string" && raw.trim()) {
      return multiline ? cleanMultiline(raw, maxLen) : oneLine(raw, maxLen);
    }
  }
  return "";
}

async function parseSubmission(request) {
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (ct.includes("application/json")) {
    let body;
    try {
      body = await request.json();
    } catch (_err) {
      throw new ClientError("Invalid form payload.", 400);
    }
    return body && typeof body === "object" ? body : {};
  }
  if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) {
    let form;
    try {
      form = await request.formData();
    } catch (_err) {
      throw new ClientError("Invalid form submission.", 400);
    }
    const out = {};
    for (const [k, v] of form.entries()) {
      if (typeof v === "string" && !(k in out)) out[k] = v;
    }
    return out;
  }
  throw new ClientError("Unsupported content type.", 415);
}

function safeReturnUrl(request, env, kind, statusParam) {
  const siteOrigin = (env && env.SITE_ORIGIN) || "https://yallternativeliving.com";
  const fallbackPath = kind === "review" ? "/reviews.html" : "/contact.html";
  const hash = kind === "review" ? "#reviewForm" : "#contactFormConfirm";
  const param = kind === "review" ? "review-sent" : "sent";
  let targetPath = fallbackPath;
  const referer = request.headers.get("Referer") || "";
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.origin === new URL(siteOrigin).origin && parsed.pathname.endsWith(".html")) {
        targetPath = parsed.pathname;
      }
    } catch (_err) {
      // Ignore malformed Referer and keep the default path.
    }
  }
  return `${siteOrigin}${targetPath}?${param}=${encodeURIComponent(statusParam)}${statusParam === "1" ? hash : ""}`;
}

async function handleSubmission(kind, request, env, origin) {
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  const wantsJson =
    accept.includes("application/json") ||
    String(request.headers.get("Content-Type") || "")
      .toLowerCase()
      .includes("application/json");

  const toEmail =
    kind === "review"
      ? (env && (env.REVIEW_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL)) || DEFAULT_REVIEW_EMAIL
      : (env && env.CONTACT_NOTIFY_EMAIL) || DEFAULT_CONTACT_EMAIL;
  const fromEmail =
    (env && (env.CONTACT_FROM_EMAIL || env.RESEND_FROM_EMAIL || env.FROM_EMAIL)) ||
    DEFAULT_CONTACT_FROM;

  const done = (payload, status, redirectFlag) => {
    if (wantsJson) return json(payload, status, origin, env);
    return new Response(null, {
      status: 303,
      headers: {
        Location: safeReturnUrl(request, env, kind, redirectFlag),
        "Cache-Control": "no-store"
      }
    });
  };

  let data;
  try {
    data = await parseSubmission(request);
  } catch (err) {
    if (err instanceof ClientError) {
      return done({ ok: false, sent: false, error: err.message }, err.status || 400, "error");
    }
    throw err;
  }

  // Honest honeypot: spend zero Resend quota, never pretend the message went out.
  const honeypot = pickField(data, ["_gotcha", "review_website", "website_hp"], 200);
  if (honeypot) {
    return done(
      {
        ok: true,
        sent: false,
        error:
          kind === "review"
            ? "Could not submit your review automatically -- it was not sent. Please email it directly to "
            : "Could not send your message automatically -- it was not sent. Please email us directly at "
      },
      200,
      "email-us"
    );
  }

  const name = pickField(data, ["name"], 200);
  const email = pickField(data, ["email", "_replyto"], MAX_EMAIL);
  const message = pickField(
    data,
    kind === "review" ? ["review", "message"] : ["message", "review"],
    MAX_FIELD,
    true
  );
  const product = pickField(data, ["product", "productName", "productId"], MAX_PRODUCT);
  const rating = pickField(data, ["rating"], 20);
  const turnstileToken = pickField(data, ["cf-turnstile-response"], 2048);

  if (!name || !message || (kind === "contact" && !email)) {
    return done(
      {
        ok: false,
        sent: false,
        error:
          kind === "review"
            ? "Please fill in your name and review."
            : "Please fill in your name, email, and message."
      },
      400,
      "error"
    );
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (email && (!emailRegex.test(email) || email.length > MAX_EMAIL)) {
    return done(
      { ok: false, sent: false, error: "Please provide a valid email address." },
      400,
      "error"
    );
  }

  if (kind === "review" && rating && !/^[1-5]$/.test(rating)) {
    return done(
      { ok: false, sent: false, error: "Please choose a rating between 1 and 5 stars." },
      400,
      "error"
    );
  }

  if (!env || !env.RESEND_API_KEY) {
    console.error(`contact route (${kind}): RESEND_API_KEY is not configured`);
    return done(
      {
        ok: false,
        sent: false,
        error:
          kind === "review"
            ? "Review submissions are temporarily unavailable. Please email your review to "
            : "The contact form is temporarily unavailable. Please email us directly at "
      },
      503,
      "error"
    );
  }

  // Rate-limit per client IP first, then per hashed submitter email when provided.
  const tooMany = () =>
    done(
      {
        ok: false,
        sent: false,
        error: "Too many submissions from this connection. Please wait a bit or email us at "
      },
      429,
      "error"
    );
  let byIp = { success: true };
  try {
    byIp = await checkRateLimit(env, `form:ip:${clientIp(request)}`, {
      ...CONTACT_IP_RATE_LIMIT,
      failOpen: true
    });
  } catch (err) {
    console.error("contact route: IP rate limit unavailable, failing open:", err && err.message);
  }
  if (!byIp.success) return tooMany();

  if (email) {
    let byRecipient = { success: true };
    try {
      byRecipient = await checkRateLimit(env, `form:to:${await hashEmail(email)}`, {
        ...CONTACT_RECIPIENT_RATE_LIMIT,
        failOpen: true
      });
    } catch (err) {
      console.error(
        "contact route: recipient rate limit unavailable, failing open:",
        err && err.message
      );
    }
    if (!byRecipient.success) return tooMany();
  }

  // Optional Turnstile verification if TURNSTILE_SECRET_KEY is ever enabled.
  if (env.TURNSTILE_SECRET_KEY) {
    try {
      const verify = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          secret: env.TURNSTILE_SECRET_KEY,
          response: turnstileToken || "",
          remoteip: clientIp(request)
        })
      });
      const outcome = await verify.json();
      if (!outcome || !outcome.success) {
        return done(
          { ok: false, sent: false, error: "Bot check failed. Please try again or email us at " },
          400,
          "error"
        );
      }
    } catch (err) {
      console.error("contact route: Turnstile verification failed:", err && err.message);
      return done(
        {
          ok: false,
          sent: false,
          error: "Verification is temporarily unavailable. Please email us at "
        },
        503,
        "error"
      );
    }
  }

  const subjectName = oneLine(name, MAX_SUBJECT_NAME);
  const details = [
    ["Name", name],
    ["Email", email || "(not given)"],
    ...(kind === "review"
      ? [
          ["Product", product || "General / whole shop"],
          ["Rating", rating ? `${rating}/5` : ""]
        ]
      : [])
  ].filter(([, val]) => val);
  const bodyLabel = kind === "review" ? "Review" : "Message";

  // 1. Deliver to Savanna's inbox FIRST. Never confirm to the customer unless accepted.
  let delivered = { ok: false, status: 502 };
  try {
    delivered = await sendEmail(env, {
      from: fromEmail,
      to: [toEmail],
      ...(email ? { reply_to: email } : {}),
      subject:
        kind === "review" ? `New review from ${subjectName}` : `New inquiry from ${subjectName}`,
      html:
        details.map(([k, v]) => `<p><strong>${k}:</strong> ${escapeHtml(v)}</p>`).join("") +
        `<p><strong>${bodyLabel}:</strong></p><p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>`,
      text: details.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\n${bodyLabel}:\n${message}`
    });
  } catch (err) {
    console.error(`contact route (${kind}): notification send threw:`, err && err.message);
  }
  if (!delivered.ok) {
    console.error(`contact route (${kind}): notification refused (status ${delivered.status})`);
    return done(
      {
        ok: false,
        sent: false,
        error:
          kind === "review"
            ? "Review submission failed -- your review was not sent. Please email your review directly to "
            : "Message sending failed -- your message was not sent. Please email us directly at "
      },
      502,
      "error"
    );
  }

  // 2. Fixed-text confirmation to the submitter (never echoes user input).
  if (email) {
    const confirmation = CONFIRMATIONS[kind];
    try {
      const ack = await sendEmail(env, {
        from: fromEmail,
        to: [email],
        reply_to: toEmail,
        subject: confirmation.subject,
        text: confirmation.text
      });
      if (!ack.ok) {
        console.error(`contact route (${kind}): confirmation refused (status ${ack.status})`);
      }
    } catch (err) {
      console.error(`contact route (${kind}): confirmation threw:`, err && err.message);
    }
  }

  return done({ ok: true, sent: true }, 200, "1");
}

export async function handleContact(request, env, origin) {
  return handleSubmission("contact", request, env, origin);
}

export async function handleReview(request, env, origin) {
  return handleSubmission("review", request, env, origin);
}

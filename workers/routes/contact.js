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
    heading: "We got your message",
    paragraphs: [
      "Thanks, y'all! This is a quick automatic note to let you know your message landed in our inbox.",
      "Savanna reads every note herself and typically writes back within two business days.",
      "Need to add anything before then? Just hit reply to this email."
    ],
    text: [
      "Thanks, y'all!",
      "",
      "This is a quick automatic note to let you know your message landed in our inbox. Savanna reads every note herself and typically writes back within two business days.",
      "",
      "Need to add anything before then? Just hit reply to this email.",
      ...SIGNATURE
    ].join("\n")
  },
  review: {
    subject: "We got your review",
    heading: "Thanks for your review",
    paragraphs: [
      "Thanks, y'all! This is a quick automatic note to let you know your review arrived.",
      "Savanna reads every review by hand before posting it to the site, so it may take a few days to show up. Your email address always stays private and is never published."
    ],
    text: [
      "Thanks, y'all!",
      "",
      "This is a quick automatic note to let you know your review arrived. Savanna reads every review by hand before posting it to the site, so it may take a few days to show up. Your email address always stays private and is never published.",
      ...SIGNATURE
    ].join("\n")
  }
};

function renderEmailShell({ preheader, eyebrow, heading, bodyHtml, footerHtml }) {
  const safePreheader = preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#120f0c;">${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>`
    : "";
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<meta name="color-scheme" content="dark light">' +
    '<meta name="supported-color-schemes" content="dark light">' +
    "</head>" +
    '<body style="margin:0;padding:0;background-color:#120f0c;' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    '-webkit-font-smoothing:antialiased;">' +
    safePreheader +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#120f0c;padding:28px 14px;">' +
    '<tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
    'style="max-width:560px;background-color:#17130f;color:#f3ead9;border-radius:14px;' +
    'border:1px solid #3c2f23;overflow:hidden;">' +
    // Top gold accent strip
    '<tr><td style="height:4px;background-color:#d69b5c;font-size:0;line-height:0;">&nbsp;</td></tr>' +
    // Brand header with logo
    '<tr><td style="padding:26px 28px 18px;border-bottom:1px solid #2b221a;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td style="padding-right:12px;vertical-align:middle;">' +
    '<img src="https://yallternativeliving.com/assets/img/logo.png" alt="Y&#39;allternative Living" ' +
    'width="40" height="40" style="display:block;width:40px;height:40px;border-radius:50%;border:1px solid #3c2f23;">' +
    "</td>" +
    '<td style="vertical-align:middle;">' +
    '<div style="font-size:16px;font-weight:700;color:#f5efe4;letter-spacing:0.01em;">Y&#39;allternative Living</div>' +
    `<div style="font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:#d69b5c;margin-top:2px;">${escapeHtml(eyebrow)}</div>` +
    "</td></tr></table></td></tr>" +
    // Main content
    '<tr><td style="padding:26px 28px 24px;line-height:1.65;">' +
    `<h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;font-weight:700;color:#f5efe4;">` +
    `${escapeHtml(heading)}</h1>` +
    bodyHtml +
    "</td></tr>" +
    // Footer
    '<tr><td style="padding:18px 28px 24px;background-color:#130f0c;border-top:1px solid #2b221a;' +
    'font-size:12px;line-height:1.6;color:#b9a896;">' +
    footerHtml +
    "</td></tr></table></td></tr></table></body></html>"
  );
}

export function buildConfirmationEmail(kind) {
  const conf = CONFIRMATIONS[kind] || CONFIRMATIONS.contact;
  const bodyHtml = conf.paragraphs
    .map(
      (p, i) =>
        `<p style="margin:0 0 ${i === conf.paragraphs.length - 1 ? "0" : "14px"};font-size:15px;line-height:1.65;color:#e8dfd0;">${escapeHtml(p)}</p>`
    )
    .join("");
  const html = renderEmailShell({
    preheader: conf.paragraphs[1] || conf.paragraphs[0],
    eyebrow: "Landrum, SC · Handmade Self-Care",
    heading: conf.heading,
    bodyHtml,
    footerHtml:
      'Y&#39;allternative Living &middot; Landrum, SC<br>' +
      '<a href="https://yallternativeliving.com/shop.html" style="color:#d69b5c;text-decoration:none;font-weight:600;">Visit the shop</a>' +
      ' &nbsp;&middot;&nbsp; ' +
      '<a href="https://yallternativeliving.com/contact.html" style="color:#d69b5c;text-decoration:none;font-weight:600;">Contact us</a>'
  });
  return { subject: conf.subject, html, text: conf.text };
}

export function buildNotificationEmail(kind, { name, email, product, rating, message }) {
  const subjectName = oneLine(name, MAX_SUBJECT_NAME);
  const starCount = kind === "review" && /^[1-5]$/.test(rating) ? Number(rating) : 0;
  const ratingDisplay = starCount
    ? `${"★".repeat(starCount)}${"☆".repeat(5 - starCount)} (${starCount}/5)`
    : "";
  const bodyLabel = kind === "review" ? "Review" : "Message";
  const rows = [
    ["From", name, false],
    ["Email", email || "(not given)", Boolean(email)],
    ...(kind === "review"
      ? [
          ["Product", product || "General / whole shop", false],
          ["Rating", ratingDisplay, false]
        ]
      : [])
  ].filter(([, val]) => val);

  const tableRowsHtml = rows
    .map(([label, val, isEmail], idx) => {
      const cell = isEmail
        ? `<a href="mailto:${escapeHtml(val)}" style="color:#d69b5c;text-decoration:underline;">${escapeHtml(val)}</a>`
        : escapeHtml(val);
      const border = idx < rows.length - 1 ? "border-bottom:1px solid #2e251d;" : "";
      return (
        "<tr>" +
        `<td style="padding:8px 14px 8px 0;${border}font-size:12px;font-weight:700;letter-spacing:0.06em;` +
        `text-transform:uppercase;color:#b9a896;white-space:nowrap;vertical-align:top;width:68px;">${escapeHtml(label)}</td>` +
        `<td style="padding:8px 0;${border}font-size:14px;color:#f5efe4;vertical-align:top;word-break:break-word;">${cell}</td>` +
        "</tr>"
      );
    })
    .join("");

  const replyButtonHtml = email
    ? '<div style="margin:22px 0 0;">' +
      `<a href="mailto:${escapeHtml(email)}?subject=${encodeURIComponent(
        kind === "review" ? "Re: Your Y'allternative Living review" : "Re: Your message to Y'allternative Living"
      )}" style="display:inline-block;background-color:#d69b5c;color:#17130f;text-decoration:none;` +
      'padding:11px 22px;border-radius:6px;font-size:13px;font-weight:700;letter-spacing:0.04em;">' +
      `Reply to ${escapeHtml(subjectName)}</a></div>`
    : "";

  const bodyHtml =
    '<div style="background-color:#211b15;border:1px solid #352b22;border-radius:10px;' +
    'padding:10px 18px;margin:0 0 22px;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">' +
    tableRowsHtml +
    "</table></div>" +
    `<p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:0.1em;` +
    `text-transform:uppercase;color:#d69b5c;">${escapeHtml(bodyLabel)}</p>` +
    '<div style="background-color:#211b15;border:1px solid #352b22;border-left:3px solid #d69b5c;border-radius:8px;' +
    'padding:16px 18px;font-size:15px;line-height:1.65;color:#f5efe4;white-space:pre-wrap;word-break:break-word;">' +
    escapeHtml(message).replace(/\n/g, "<br>") +
    "</div>" +
    replyButtonHtml;

  const html = renderEmailShell({
    preheader: oneLine(message, 120),
    eyebrow: kind === "review" ? "Website Customer Review" : "Website Contact Inquiry",
    heading: kind === "review" ? `New review from ${subjectName}` : `New inquiry from ${subjectName}`,
    bodyHtml,
    footerHtml: email
      ? `Sent via yallternativeliving.com &middot; Reply directly to this email to answer ${escapeHtml(subjectName)}.`
      : "Sent via yallternativeliving.com &middot; No email address was provided with this review."
  });

  const text =
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\n${bodyLabel}:\n${message}`;

  return {
    subject:
      kind === "review" ? `New review from ${subjectName}` : `New inquiry from ${subjectName}`,
    html,
    text
  };
}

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

  const notification = buildNotificationEmail(kind, {
    name,
    email,
    product,
    rating,
    message
  });

  // 1. Deliver to Savanna's inbox FIRST. Never confirm to the customer unless accepted.
  let delivered = { ok: false, status: 502 };
  try {
    delivered = await sendEmail(env, {
      from: fromEmail,
      to: [toEmail],
      ...(email ? { reply_to: email } : {}),
      subject: notification.subject,
      html: notification.html,
      text: notification.text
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

  // 2. Branded, fixed-text confirmation to the submitter (never echoes user input).
  if (email) {
    const confirmation = buildConfirmationEmail(kind);
    try {
      const ack = await sendEmail(env, {
        from: fromEmail,
        to: [email],
        reply_to: toEmail,
        subject: confirmation.subject,
        html: confirmation.html,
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

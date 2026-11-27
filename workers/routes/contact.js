/**
 * @fileoverview First-party contact and review form handler for the checkout Worker.
 *
 * Mounted on the existing Cloudflare Worker (workers/checkout.js) at:
 *   POST /api/contact  (contact.html)
 *   POST /api/review   (reviews.html, shop.html, products/*.html)
 *
 * Sends form submissions through Resend from yallternativeliving.com so we
 * have direct delivery logs and an automatic confirmation to the sender (sent
 * only after Resend accepts the shop's copy).
 *
 * HONEST HONEYPOT POLICY (matches workers/routes/safety-report.js):
 *   A populated honeypot sends nothing and spends zero Resend quota, but
 *   answers `{ ok: true, sent: false, error: ... }` so main.js shows the
 *   direct mailto fallback instead of pretending the message went out.
 *
 * RATE LIMITING & OPTIONAL TURNSTILE:
 *   Enforces per-client-IP and per-recipient-hash limits via RATE_LIMIT_COUNTER
 *   (fail-open if unbound). If TURNSTILE_SECRET_KEY is configured, also
 *   verifies `cf-turnstile-response`.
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
      "Thanks, y'all. Your message came through, and we usually reply within two business days.",
      "If you need to add anything before you hear back, just reply to this email."
    ],
    text: [
      "Thanks, y'all.",
      "",
      "Your message came through, and we usually reply within two business days.",
      "",
      "If you need to add anything before you hear back, just reply to this email.",
      ...SIGNATURE
    ].join("\n")
  },
  review: {
    subject: "We got your review",
    heading: "Thanks for your review",
    paragraphs: [
      "Thanks, y'all. Your review came through.",
      "We read every review before posting it to the site, so it can take a few days to show up. Your email stays private and is never published."
    ],
    text: [
      "Thanks, y'all.",
      "",
      "Your review came through. We read every review before posting it to the site, so it can take a few days to show up. Your email stays private and is never published.",
      ...SIGNATURE
    ].join("\n")
  }
};

function renderEmailShell({ preheader, heading, bodyHtml, footerHtml }) {
  const safePreheader = preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#f1e9d8;">${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>`
    : "";
  // Light inline baseline matches :root[data-theme="light"] (warm paper #faf5ea
  // on #f1e9d8, #221a14 ink, #7f4a13 accent) so clients without media queries
  // (including Gmail mobile dark auto-inversion) stay legible. Clients honoring
  // prefers-color-scheme or Outlook's [data-ogsc]/[data-ogsb] switch to the
  // site's dark palette (#17130f, #f3ead9, #d69b5c).
  const themeStyles =
    "<style>" +
    ":root{color-scheme:light dark;supported-color-schemes:light dark;}" +
    "@media (prefers-color-scheme:dark){" +
    ".yl-canvas{background-color:#0f0c0a !important;}" +
    ".yl-sheet{background-color:#17130f !important;border-color:#342a21 !important;color:#f3ead9 !important;}" +
    ".yl-rule{border-color:#2c231b !important;}" +
    ".yl-brand{color:#f3ead9 !important;}" +
    ".yl-heading{color:#f3ead9 !important;}" +
    ".yl-body{color:#e8dfd0 !important;}" +
    ".yl-muted{color:#cfc0a8 !important;}" +
    ".yl-accent{color:#d69b5c !important;}" +
    ".yl-link{color:#d69b5c !important;}" +
    ".yl-btn{background-color:#d69b5c !important;color:#17130f !important;}" +
    "}" +
    "[data-ogsb] .yl-canvas,[data-ogsc] .yl-canvas{background-color:#0f0c0a !important;}" +
    "[data-ogsb] .yl-sheet,[data-ogsc] .yl-sheet{background-color:#17130f !important;border-color:#342a21 !important;color:#f3ead9 !important;}" +
    "[data-ogsc] .yl-rule{border-color:#2c231b !important;}" +
    "[data-ogsc] .yl-brand{color:#f3ead9 !important;}" +
    "[data-ogsc] .yl-heading{color:#f3ead9 !important;}" +
    "[data-ogsc] .yl-body{color:#e8dfd0 !important;}" +
    "[data-ogsc] .yl-muted{color:#cfc0a8 !important;}" +
    "[data-ogsc] .yl-accent{color:#d69b5c !important;}" +
    "[data-ogsc] .yl-link{color:#d69b5c !important;}" +
    "[data-ogsb] .yl-btn,[data-ogsc] .yl-btn{background-color:#d69b5c !important;color:#17130f !important;}" +
    "</style>";

  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<meta name="color-scheme" content="light dark">' +
    '<meta name="supported-color-schemes" content="light dark">' +
    themeStyles +
    "</head>" +
    '<body class="yl-canvas" style="margin:0;padding:0;background-color:#f1e9d8;color:#221a14;' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    '-webkit-font-smoothing:antialiased;">' +
    safePreheader +
    '<table role="presentation" class="yl-canvas" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1e9d8;padding:24px 12px;">' +
    '<tr><td align="center">' +
    '<table role="presentation" class="yl-sheet" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
    'style="max-width:560px;background-color:#faf5ea;color:#221a14;border:1px solid #d8cbb4;border-radius:6px;border-collapse:separate;">' +
    '<tr><td class="yl-rule" style="padding:22px 28px 18px;border-bottom:1px solid #e3d8c4;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td style="padding-right:10px;vertical-align:middle;">' +
    '<img src="https://yallternativeliving.com/assets/img/logo.png" alt="Y&#39;allternative Living" ' +
    'width="36" height="36" style="display:block;width:36px;height:36px;border:0;outline:none;text-decoration:none;">' +
    "</td>" +
    '<td class="yl-brand" style="vertical-align:middle;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:18px;font-weight:400;color:#221a14;">' +
    "Y&#39;allternative Living" +
    "</td></tr></table></td></tr>" +
    '<tr><td style="padding:28px 28px 26px;">' +
    `<h1 class="yl-heading" style="margin:0 0 18px;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:24px;line-height:1.28;font-weight:400;color:#221a14;">` +
    `${escapeHtml(heading)}</h1>` +
    bodyHtml +
    "</td></tr>" +
    '<tr><td class="yl-rule yl-muted" style="padding:16px 28px 22px;border-top:1px solid #e3d8c4;font-size:12px;line-height:1.6;color:#5b4d3d;">' +
    footerHtml +
    "</td></tr></table></td></tr></table></body></html>"
  );
}

export function buildConfirmationEmail(kind) {
  const conf = CONFIRMATIONS[kind] || CONFIRMATIONS.contact;
  const paragraphsHtml = conf.paragraphs
    .map(
      (p) =>
        `<p class="yl-body" style="margin:0 0 15px;font-size:15px;line-height:1.65;color:#221a14;">${escapeHtml(p)}</p>`
    )
    .join("");
  const bodyHtml =
    paragraphsHtml +
    '<p class="yl-muted" style="margin:22px 0 0;font-size:14px;line-height:1.55;color:#5b4d3d;">' +
    "Y&#39;allternative Living<br>Landrum, SC" +
    "</p>";
  const html = renderEmailShell({
    preheader: conf.paragraphs[0],
    heading: conf.heading,
    bodyHtml,
    footerHtml:
      '<a class="yl-link" href="https://yallternativeliving.com" style="color:#7f4a13;text-decoration:underline;">yallternativeliving.com</a>'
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
    .map(([label, val, isEmail]) => {
      let cell;
      if (isEmail) {
        cell = `<a class="yl-link" href="mailto:${escapeHtml(val)}" style="color:#7f4a13;text-decoration:underline;">${escapeHtml(val)}</a>`;
      } else if (label === "Rating" && starCount) {
        const stars = `${"★".repeat(starCount)}${"☆".repeat(5 - starCount)}`;
        cell = `<span class="yl-accent" style="color:#7f4a13;letter-spacing:0.05em;">${stars}</span> (${starCount}/5)`;
      } else {
        cell = escapeHtml(val);
      }
      return (
        "<tr>" +
        `<td width="76" class="yl-muted" style="width:76px;padding:5px 12px 5px 0;font-size:13px;color:#5b4d3d;white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>` +
        `<td class="yl-body" style="padding:5px 0;font-size:14px;color:#221a14;vertical-align:top;word-break:break-word;">${cell}</td>` +
        "</tr>"
      );
    })
    .join("");

  const replyButtonHtml = email
    ? '<div style="margin:24px 0 0;">' +
      `<a class="yl-btn" href="mailto:${escapeHtml(email)}?subject=${encodeURIComponent(
        kind === "review"
          ? "Re: Your Y'allternative Living review"
          : "Re: Your message to Y'allternative Living"
      )}" style="display:inline-block;background-color:#7f4a13;color:#faf5ea;text-decoration:none;` +
      'padding:10px 20px;border-radius:4px;font-size:14px;font-weight:600;">' +
      `Reply to ${escapeHtml(subjectName)}</a></div>`
    : "";

  const bodyHtml =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 20px;">' +
    tableRowsHtml +
    "</table>" +
    '<div class="yl-rule yl-body" style="border-top:1px solid #e3d8c4;padding-top:20px;font-size:15px;line-height:1.65;color:#221a14;white-space:pre-wrap;word-break:break-word;">' +
    escapeHtml(message).replace(/\n/g, "<br>") +
    "</div>" +
    replyButtonHtml;

  const subject =
    kind === "review" ? `New review from ${subjectName}` : `New message from ${subjectName}`;

  const html = renderEmailShell({
    preheader: oneLine(message, 120),
    heading: subject,
    bodyHtml,
    footerHtml: email
      ? `Sent from yallternativeliving.com. Hit reply to answer ${escapeHtml(subjectName)}${subjectName.endsWith(".") ? "" : "."}`
      : "Sent from yallternativeliving.com. No email address was included with this review."
  });

  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\n${bodyLabel}:\n${message}`;

  return { subject, html, text };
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
            ? "Could not submit your review automatically, so it was not sent. Please email it directly to "
            : "Could not send your message automatically, so it was not sent. Please email us directly at "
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
            ? "Could not send your review right now. Please email it directly to "
            : "Could not send your message right now. Please email us directly at "
      },
      502,
      "error"
    );
  }

  // 2. Fixed-text confirmation to the submitter (never echoes user input).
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

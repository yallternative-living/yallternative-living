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

import {
  ClientError,
  clientIp,
  escapeHtml,
  json,
  oneLine,
  readRequestBody,
  resolveSiteOrigin,
  stripControlChars
} from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { hashEmail } from "../state/retention.js";
import { sendEmail } from "./gift-cards.js";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "./turnstile.js";
import {
  CANONICAL_HELLO_EMAIL,
  CANONICAL_SHOP_EMAIL,
  emailP,
  renderEmailButton,
  renderEmailShell,
  renderKeyValueTable
} from "./email-shell.js";
import {
  MAX_PHOTO_REQUEST_BYTES,
  MAX_TEXT_FORM_BYTES,
  encodeValidatedPhotos,
  isPhotoFormEntry
} from "./photo-uploads.js";

export const DEFAULT_CONTACT_EMAIL = CANONICAL_HELLO_EMAIL;
export const DEFAULT_REVIEW_EMAIL = CANONICAL_SHOP_EMAIL;
export const DEFAULT_CONTACT_FROM = "Y'allternative Living <hello@yallternativeliving.com>";

export const CONTACT_TOPICS = {
  general: "General / Order Support",
  custom: "Custom Order / Event Bulk",
  wholesale: "Wholesale / Retail Stockist"
};

export function normalizeContactTopic(raw) {
  const val = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (val === "wholesale" || val === "stockist" || val === "retail") return "wholesale";
  if (val === "custom" || val === "bulk" || val === "event") return "custom";
  if (val === "general" || val === "support" || val === "order") return "general";
  return "";
}

export const MAX_REVIEW_PHOTOS = 3;
export const MAX_REVIEW_REQUEST_BYTES = MAX_PHOTO_REQUEST_BYTES;

const MAX_FIELD = 5000;
const MAX_EMAIL = 254;
const MAX_SUBJECT_NAME = 100;
const MAX_PRODUCT = 200;
const MAX_ORDER_REF = 64;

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

export function buildConfirmationEmail(kind) {
  const conf = CONFIRMATIONS[kind] || CONFIRMATIONS.contact;
  const paragraphsHtml = conf.paragraphs.map((p) => emailP(escapeHtml(p))).join("");
  const bodyHtml =
    paragraphsHtml +
    '<p class="yl-muted" style="margin:22px 0 0;font-size:14px;line-height:1.55;color:#5b4d3d;">' +
    "Y&#39;allternative Living<br>Landrum, SC" +
    "</p>";
  const html = renderEmailShell({
    preheader: conf.paragraphs[0],
    heading: conf.heading,
    bodyHtml
  });
  return { subject: conf.subject, html, text: conf.text };
}

export function buildNotificationEmail(
  kind,
  {
    name,
    email,
    product,
    variant = "",
    orderRef = "",
    rating,
    message,
    photoCount = 0,
    topic = "",
    organization = "",
    storefrontUrl = "",
    retailChannel = "",
    cityState = "",
    resaleCertStatus = "",
    estimatedOrderTier = "",
    quantity = "",
    targetDate = "",
    productInterest = ""
  }
) {
  const subjectName = oneLine(name, { ...CONTACT_ONE_LINE, maxLen: MAX_SUBJECT_NAME });
  const normalizedTopic = kind === "contact" ? normalizeContactTopic(topic) : "";
  const topicLabel = normalizedTopic ? CONTACT_TOPICS[normalizedTopic] : "";
  const starCount = kind === "review" && /^[1-5]$/.test(rating) ? Number(rating) : 0;
  const ratingDisplay = starCount
    ? `${"★".repeat(starCount)}${"☆".repeat(5 - starCount)} (${starCount}/5)`
    : "";
  const bodyLabel = kind === "review" ? "Review" : "Message";
  const rows = [
    ["From", name, false],
    ["Email", email || "(not given)", Boolean(email)],
    ...(kind === "contact"
      ? [
          ["Topic", topicLabel, false],
          ["Order Reference", orderRef, false],
          ["Business / Event", organization, false],
          ["Storefront URL", storefrontUrl, false],
          ["Retail Channel", retailChannel, false],
          ["City & State", cityState, false],
          ["Resale Certificate", resaleCertStatus, false],
          ["Est. Order Tier", estimatedOrderTier, false],
          ["Est. Quantity", quantity, false],
          ["Target Date", targetDate, false],
          ["Products of Interest", productInterest, false]
        ]
      : []),
    ...(kind === "review"
      ? [
          ["Product", product || "General / whole shop", false],
          ["Variant", variant, false],
          ["Order Ref", orderRef, false],
          ["Rating", ratingDisplay, false],
          ...(photoCount > 0
            ? [
                [
                  "Photos",
                  `${photoCount} ${photoCount === 1 ? "photo" : "photos"} attached (review before publishing)`,
                  false
                ]
              ]
            : [])
        ]
      : [])
  ].filter(([, val]) => val);

  const formattedRows = rows.map(([label, val, isEmail]) => {
    let cell;
    if (isEmail) {
      cell = `<a class="yl-link" href="mailto:${encodeURIComponent(val)}" style="color:#7f4a13;text-decoration:underline;">${escapeHtml(val)}</a>`;
    } else if (label === "Rating" && starCount) {
      const stars = `${"★".repeat(starCount)}${"☆".repeat(5 - starCount)}`;
      cell = `<span class="yl-accent" style="color:#7f4a13;letter-spacing:0.05em;">${stars}</span> (${starCount}/5)`;
    } else {
      cell = escapeHtml(val);
    }
    return [label, cell];
  });

  const replyHref = email
    ? `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
        kind === "review"
          ? "Re: Your Y'allternative Living review"
          : "Re: Your message to Y'allternative Living"
      )}`
    : "";
  const replyButtonHtml = email ? renderEmailButton(replyHref, `Reply to ${subjectName}`) : "";

  const bodyHtml =
    renderKeyValueTable(formattedRows, { width: 76, nowrap: true, raw: true }) +
    '<div class="yl-rule yl-body" style="border-top:1px solid #e3d8c4;padding-top:20px;font-size:15px;line-height:1.65;color:#221a14;white-space:pre-wrap;word-break:break-word;">' +
    escapeHtml(message).replace(/\n/g, "<br>") +
    "</div>" +
    replyButtonHtml;

  const subject =
    kind === "review"
      ? `New review from ${subjectName}`
      : topicLabel
        ? `[${topicLabel}] New message from ${subjectName}`
        : `New message from ${subjectName}`;

  const html = renderEmailShell({
    preheader: oneLine(message, { ...CONTACT_ONE_LINE, maxLen: 120 }),
    heading: subject,
    bodyHtml,
    footerHtml: email
      ? `Sent from yallternativeliving.com. Hit reply to answer ${escapeHtml(subjectName)}${subjectName.endsWith(".") ? "" : "."}`
      : "Sent from yallternativeliving.com. No email address was included with this review."
  });

  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") + `\n\n${bodyLabel}:\n${message}`;

  return { subject, html, text };
}

const CONTACT_ONE_LINE = { stringOnly: true, stripControl: true, preserveSpaces: true };

function cleanMultiline(value, maxLen = MAX_FIELD) {
  if (typeof value !== "string") return "";
  return stripControlChars(value.replace(/\r\n?/g, "\n")).slice(0, maxLen).trim();
}

function pickField(data, names, maxLen = MAX_FIELD, multiline = false) {
  for (const key of names) {
    const raw = data[key];
    if (typeof raw === "string" && raw.trim()) {
      return multiline
        ? cleanMultiline(raw, maxLen)
        : oneLine(raw, { ...CONTACT_ONE_LINE, maxLen });
    }
  }
  return "";
}

export async function parseSubmission(request, options = {}) {
  const includeFiles = Boolean(options && options.includeFiles);
  const { data, files } = await readRequestBody(request, {
    maxBytes: includeFiles ? MAX_REVIEW_REQUEST_BYTES : MAX_TEXT_FORM_BYTES,
    tooLargeMessage: includeFiles
      ? "Uploaded photos exceed the 10 MB total size limit. Please upload smaller photos."
      : "Form submission is too large. Please shorten your message and try again.",
    invalidJsonMessage: "Invalid form payload.",
    invalidFormMessage: "Invalid form submission.",
    strictContentType: true,
    keepFirstDuplicate: true,
    fileFilter: includeFiles ? isPhotoFormEntry : null
  });
  return includeFiles ? { fields: data, files } : data;
}

/**
 * Validates optional review photo uploads against count, size, MIME type,
 * and magic bytes, returning Resend-ready base64 attachments.
 */
export async function validateAndEncodeReviewPhotos(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return [];
  if (list.length > MAX_REVIEW_PHOTOS) {
    throw new ClientError(`You can attach up to ${MAX_REVIEW_PHOTOS} photos per review.`, 400);
  }

  return encodeValidatedPhotos(list, "review-photo");
}

function safeReturnUrl(request, env, kind, statusParam) {
  const siteOrigin = resolveSiteOrigin(env);
  const fallbackPath = kind === "review" ? "/reviews.html" : "/contact.html";
  const confirmHash = kind === "review" ? "#reviewFormConfirm" : "#contactFormConfirm";
  const errorHash = kind === "review" ? "#reviewFormError" : "#contactFormError";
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
  return `${siteOrigin}${targetPath}?${param}=${encodeURIComponent(statusParam)}${statusParam === "1" ? confirmHash : errorHash}`;
}

async function handleSubmission(kind, request, env, origin) {
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  const wantsJson =
    accept.includes("application/json") ||
    String(request.headers.get("Content-Type") || "")
      .toLowerCase()
      .includes("application/json");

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

  // Rate-limit per client IP before allocating/parsing request bodies.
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

  let data;
  let uploadedFiles = [];
  try {
    if (kind === "review") {
      const parsed = await parseSubmission(request, { includeFiles: true });
      data = parsed.fields;
      uploadedFiles = parsed.files;
    } else {
      data = await parseSubmission(request);
    }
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
  const variant = kind === "review" ? pickField(data, ["variant"], 100) : "";
  const rawReviewOrderRef =
    kind === "review" ? pickField(data, ["orderRef", "order_ref", "order"], 32) : "";
  const reviewOrderRefMatch = /^#?([A-Za-z0-9]{8})$/.exec(rawReviewOrderRef.trim());
  const orderRef =
    kind === "review"
      ? reviewOrderRefMatch
        ? `#${reviewOrderRefMatch[1].toUpperCase()}`
        : ""
      : kind === "contact"
        ? pickField(data, ["order_ref", "order", "orderRef"], MAX_ORDER_REF)
        : "";
  const rating = pickField(data, ["rating"], 20);
  const topic = kind === "contact" ? normalizeContactTopic(pickField(data, ["topic"], 40)) : "";
  const organization = kind === "contact" ? pickField(data, ["organization"], 200) : "";
  const storefrontUrl =
    kind === "contact" ? pickField(data, ["storefront_url", "storefrontUrl"], 300) : "";
  const retailChannel =
    kind === "contact" ? pickField(data, ["retail_channel", "retailChannel"], 100) : "";
  const cityState = kind === "contact" ? pickField(data, ["city_state", "cityState"], 120) : "";
  const resaleCertStatus =
    kind === "contact" ? pickField(data, ["resale_cert_status", "resaleCertStatus"], 100) : "";
  const estimatedOrderTier =
    kind === "contact" ? pickField(data, ["estimated_order_tier", "estimatedOrderTier"], 100) : "";
  const quantity = kind === "contact" ? pickField(data, ["quantity"], 100) : "";
  const targetDate = kind === "contact" ? pickField(data, ["target_date", "targetDate"], 100) : "";
  const productInterest =
    kind === "contact" ? pickField(data, ["product_interest", "productInterest"], 500) : "";
  const turnstileToken = pickField(data, ["cf-turnstile-response"], 2048);

  const isWholesaleTopic = topic === "wholesale" || topic === "custom";
  const toEmail =
    kind === "review"
      ? (env && (env.REVIEW_NOTIFY_EMAIL || env.RESTOCK_NOTIFY_EMAIL)) || DEFAULT_REVIEW_EMAIL
      : (isWholesaleTopic && env && env.WHOLESALE_NOTIFY_EMAIL) ||
        (env && env.CONTACT_NOTIFY_EMAIL) ||
        DEFAULT_CONTACT_EMAIL;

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

  // Reject mailto:/header metacharacters (?, &, %, =, ;, ,, <, >) in addition to whitespace.
  const emailRegex = /^[^\s@?&%=;,<>]+@[^\s@?&%=;,<>]+\.[^\s@?&%=;,<>]+$/;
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

  let attachments = [];
  if (kind === "review" && uploadedFiles.length > 0) {
    try {
      attachments = await validateAndEncodeReviewPhotos(uploadedFiles);
    } catch (err) {
      if (err instanceof ClientError) {
        return done({ ok: false, sent: false, error: err.message }, err.status || 400, "error");
      }
      throw err;
    }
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

  // Canonical Turnstile verification when TURNSTILE_SECRET_KEY is bound.
  const turnstileCheck = await verifyTurnstileToken({
    request,
    env,
    token: turnstileToken,
    expectedAction: kind === "review" ? TURNSTILE_ACTIONS.REVIEW : TURNSTILE_ACTIONS.CONTACT
  });
  if (!turnstileCheck.ok) {
    if (turnstileCheck.reason === "unavailable") {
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
    return done(
      { ok: false, sent: false, error: "Bot check failed. Please try again or email us at " },
      400,
      "error"
    );
  }

  const notification = buildNotificationEmail(kind, {
    name,
    email,
    product,
    variant,
    orderRef,
    rating,
    message,
    photoCount: attachments.length,
    topic,
    organization,
    storefrontUrl,
    retailChannel,
    cityState,
    resaleCertStatus,
    estimatedOrderTier,
    quantity,
    targetDate,
    productInterest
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
      text: notification.text,
      ...(attachments.length > 0 ? { attachments } : {})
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

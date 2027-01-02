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
  bearerToken,
  clientIp,
  escapeHtml,
  json,
  oneLine,
  readRequestBody,
  resolveSiteOrigin,
  stripControlChars
} from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { hashEmail } from "../state/retention.js";
import {
  findOrderForEmailHash,
  findSessionIdByShortRef,
  listOrders,
  shortOrderRef
} from "../state/orders.js";
import { resolveEmailForOrdersSession, verifyOrdersSession } from "./orders-session.js";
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

export const REVIEW_SKIN_TYPES = Object.freeze(["Dry", "Normal", "Sensitive", "Oily/Combo"]);
export const REVIEW_SCENT_FEELS = Object.freeze(["Subtle", "Balanced", "Bold"]);

const CANCELLED_ORDER_STATUSES = new Set(["cancelled", "canceled", "refunded", "disputed_lost"]);

/**
 * Validates an optional cosmetic-safe review attribute against a strict allowlist.
 * Returns "" when omitted/blank, the canonical allowlisted string when valid,
 * or null when a non-empty unknown value is provided.
 */
export function normalizeReviewAttribute(raw, allowlist) {
  const val = typeof raw === "string" ? raw.trim() : "";
  if (!val) return "";
  const lower = val.toLowerCase();
  const match = (allowlist || []).find((entry) => entry.toLowerCase() === lower);
  return match || null;
}

function matchReviewedProductOnOrder(order, product, productId) {
  if (!order || !Array.isArray(order.items) || order.items.length === 0) return null;
  const status = String(order.status || "")
    .trim()
    .toLowerCase();
  if (CANCELLED_ORDER_STATUSES.has(status)) return null;

  const targetId = String(productId || "")
    .trim()
    .toLowerCase();
  const targetProd = String(product || "")
    .trim()
    .toLowerCase();

  // Whole-shop review matches any non-cancelled order with items.
  if ((!targetId && !targetProd) || targetProd === "general / whole shop") {
    return { matched: true, matchedProductId: "" };
  }

  for (const item of order.items) {
    if (!item || typeof item !== "object") continue;
    const itemId = String(item.productId || "")
      .trim()
      .toLowerCase();
    const itemName = String(item.name || "")
      .trim()
      .toLowerCase();

    if (itemId && (itemId === targetId || itemId === targetProd)) {
      return { matched: true, matchedProductId: item.productId || "" };
    }
    if (
      Array.isArray(item.boxProductIds) &&
      item.boxProductIds.some((pid) => {
        const clean = String(pid || "")
          .trim()
          .toLowerCase();
        return clean && (clean === targetId || clean === targetProd);
      })
    ) {
      return { matched: true, matchedProductId: targetId || targetProd };
    }
    if (item.bundleVariants && typeof item.bundleVariants === "object") {
      const bundleKey = Object.keys(item.bundleVariants).find((k) => {
        const clean = String(k || "")
          .trim()
          .toLowerCase();
        return clean && (clean === targetId || clean === targetProd);
      });
      if (bundleKey) {
        return { matched: true, matchedProductId: bundleKey };
      }
    }
    if (
      targetProd &&
      itemName &&
      (itemName === targetProd ||
        itemName.startsWith(`${targetProd} -`) ||
        itemName.startsWith(`${targetProd} (`) ||
        itemName.startsWith(`${targetProd} —`))
    ) {
      return { matched: true, matchedProductId: item.productId || "" };
    }
  }
  return null;
}

/**
 * Checks D1 `orders` using `emailHash` (never raw email) to confirm whether
 * the reviewer purchased the reviewed product. Fails closed (`d1Verified: false`)
 * on missing bindings, unmatched orders/products, or transient D1 errors.
 */
export async function verifyReviewAgainstD1Orders(
  env,
  { emailHash, orderRef = "", product = "", productId = "" }
) {
  const unverified = { d1Verified: false, matchedOrderRef: "", matchedProductId: "" };
  const db = env && env.STATE_DB;
  if (!db || !emailHash) return unverified;

  try {
    let orders = [];
    if (orderRef) {
      const sessionId = await findSessionIdByShortRef(db, emailHash, orderRef);
      if (sessionId) {
        const order = await findOrderForEmailHash(db, sessionId, emailHash);
        if (order) orders = [order];
      }
    } else {
      orders = await listOrders(db, emailHash);
    }

    for (const order of orders) {
      const hit = matchReviewedProductOnOrder(order, product, productId);
      if (hit && hit.matched) {
        const ref = shortOrderRef(order.sessionId);
        return {
          d1Verified: true,
          matchedOrderRef: ref ? `#${ref}` : "",
          matchedProductId: hit.matchedProductId || ""
        };
      }
    }
  } catch (err) {
    console.error(
      "contact route (review): D1 order verification unavailable, defaulting to unverified:",
      err && err.message
    );
  }
  return unverified;
}

const MAX_FIELD = 5000;
const MAX_EMAIL = 254;
const MAX_SUBJECT_NAME = 100;
const MAX_PRODUCT = 200;
const MAX_ORDER_REF = 64;

/** Per client IP: a person sending a message and a review is fine; a flood is not. */
export const CONTACT_IP_RATE_LIMIT = { limit: 5, period: 600 };
/** Per recipient hash: caps how often anyone can trigger confirmations to one inbox. */
export const CONTACT_RECIPIENT_RATE_LIMIT = { limit: 3, period: 3600 };
/** Authenticated orders-portal multi-item review quota (4-5+ item boxes). */
export const AUTH_REVIEW_IP_RATE_LIMIT = { limit: 10, period: 3600 };
export const AUTH_REVIEW_RECIPIENT_RATE_LIMIT = { limit: 10, period: 3600 };

/**
 * Records a lightweight `(order_ref, product_id)` review marker in existing
 * `order_signals` without adding a new D1 table or colliding with order rows
 * (`email` is empty, `email_hash` is namespaced with `review:`, `placed_at = 0`).
 */
export async function recordReviewedItemSignal(db, { emailHash, orderRef, productId }) {
  const cleanRef = String(orderRef || "")
    .trim()
    .replace(/^#/, "")
    .toUpperCase();
  const cleanProductId = String(productId || "")
    .trim()
    .toLowerCase();
  if (!db || !emailHash || !/^[A-Z0-9]{8}$/.test(cleanRef) || !cleanProductId) return false;
  try {
    await db
      .prepare(
        "INSERT OR IGNORE INTO order_signals (order_id, email, email_hash, product_ids, categories, placed_at) VALUES (?, '', ?, ?, ?, 0)"
      )
      .bind(`review:${cleanRef}:${cleanProductId}`, `review:${emailHash}`, cleanProductId, cleanRef)
      .run();
    return true;
  } catch (err) {
    console.error("contact route (review): failed to record review signal:", err && err.message);
    return false;
  }
}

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
    productId = "",
    variant = "",
    orderRef = "",
    rating,
    message,
    photoCount = 0,
    skinType = "",
    scentFeel = "",
    d1Verified = false,
    matchedOrderRef = "",
    matchedProductId = "",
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
  const isD1Verified = Boolean(d1Verified);
  const d1VerificationLabel = `d1Verified: ${isD1Verified ? "true" : "false"}${
    isD1Verified && matchedOrderRef ? ` (${matchedOrderRef})` : ""
  }`;
  const slugRe = /^[a-z0-9][a-z0-9-]*$/;
  const resolvedProductId =
    (slugRe.test(matchedProductId) && matchedProductId) ||
    (slugRe.test(productId) && productId) ||
    (slugRe.test(product) && product) ||
    "";
  const reviewJsonSnippet =
    kind === "review"
      ? JSON.stringify(
          {
            ...(resolvedProductId ? { productId: resolvedProductId } : {}),
            ...(variant ? { variant } : {}),
            name,
            rating: starCount || 5,
            text: message,
            date: new Date().toISOString().slice(0, 10),
            featured: false,
            verifiedBuyer: isD1Verified,
            ...(isD1Verified && matchedOrderRef ? { orderRef: matchedOrderRef } : {}),
            ...(skinType ? { skinType } : {}),
            ...(scentFeel ? { scentFeel } : {})
          },
          null,
          2
        )
      : "";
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
          ["D1 Verification", d1VerificationLabel, false],
          ["Matched Order Ref", isD1Verified ? matchedOrderRef : "", false],
          ["Skin Type", skinType, false],
          ["Scent Strength", scentFeel, false],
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

  const jsonSnippetHtml = reviewJsonSnippet
    ? '<div class="yl-rule" style="border-top:1px solid #e3d8c4;margin-top:20px;padding-top:16px;">' +
      '<p class="yl-muted" style="margin:0 0 8px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#5b4d3d;">site-reviews.json snippet</p>' +
      '<pre style="margin:0;padding:12px;border-radius:6px;background:#f3ecdf;color:#221a14;font-size:12px;line-height:1.5;overflow-x:auto;white-space:pre-wrap;word-break:break-word;">' +
      escapeHtml(reviewJsonSnippet) +
      "</pre></div>"
    : "";

  const bodyHtml =
    renderKeyValueTable(formattedRows, { width: 76, nowrap: true, raw: true }) +
    '<div class="yl-rule yl-body" style="border-top:1px solid #e3d8c4;padding-top:20px;font-size:15px;line-height:1.65;color:#221a14;white-space:pre-wrap;word-break:break-word;">' +
    escapeHtml(message).replace(/\n/g, "<br>") +
    "</div>" +
    jsonSnippetHtml +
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

  const text =
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\n${bodyLabel}:\n${message}` +
    (reviewJsonSnippet ? `\n\nsite-reviews.json snippet:\n${reviewJsonSnippet}` : "");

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

  // Optional `orders-session` Bearer authentication for inline reviews on orders.html.
  // Fails closed with 401 whenever an Authorization header is present but invalid/expired.
  let authSession = null;
  let authEmail = "";
  if (kind === "review") {
    const rawAuthHeader = String(request.headers.get("Authorization") || "").trim();
    if (rawAuthHeader) {
      const headerToken = bearerToken(request);
      const signingSecret = env && env.MAGIC_LINK_SECRET;
      const verified =
        headerToken && signingSecret ? await verifyOrdersSession(signingSecret, headerToken) : null;
      if (!verified) {
        return done(
          {
            ok: false,
            sent: false,
            error:
              "Your order session has expired. Please request a fresh sign-in link to submit your review."
          },
          401,
          "error"
        );
      }
      authSession = verified;
    }
  }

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
  const ipRateKey = authSession
    ? `form:auth-review:ip:${clientIp(request)}`
    : `form:ip:${clientIp(request)}`;
  const ipRateLimit = authSession ? AUTH_REVIEW_IP_RATE_LIMIT : CONTACT_IP_RATE_LIMIT;
  let byIp = { success: true };
  try {
    byIp = await checkRateLimit(env, ipRateKey, {
      ...ipRateLimit,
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
  const productId = kind === "review" ? pickField(data, ["productId", "product_id"], 80) : "";
  const variant = kind === "review" ? pickField(data, ["variant"], 100) : "";
  const rawSkinType = kind === "review" ? pickField(data, ["skinType", "skin_type"], 40) : "";
  const rawScentFeel = kind === "review" ? pickField(data, ["scentFeel", "scent_feel"], 40) : "";
  const skinType =
    kind === "review" ? normalizeReviewAttribute(rawSkinType, REVIEW_SKIN_TYPES) : "";
  const scentFeel =
    kind === "review" ? normalizeReviewAttribute(rawScentFeel, REVIEW_SCENT_FEELS) : "";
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

  if (kind === "review" && skinType === null) {
    return done(
      {
        ok: false,
        sent: false,
        error: "Please select a valid skin type (Dry, Normal, Sensitive, or Oily/Combo)."
      },
      400,
      "error"
    );
  }

  if (kind === "review" && scentFeel === null) {
    return done(
      {
        ok: false,
        sent: false,
        error: "Please select a valid scent strength (Subtle, Balanced, or Bold)."
      },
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

  if (authSession) {
    if (env && env.STATE_DB) {
      await ensureSchema(env.STATE_DB);
    }
    const resolved = await resolveEmailForOrdersSession(
      env && env.STATE_DB,
      env && env.MAGIC_LINK_SECRET,
      authSession.emailHash,
      authSession.scope
    );
    authEmail = resolved || "";
  }
  const effectiveEmail = authSession ? authEmail : email;
  const emailHash = authSession
    ? authSession.emailHash
    : effectiveEmail
      ? await hashEmail(effectiveEmail)
      : "";
  if (emailHash) {
    const recipientRateKey = authSession
      ? `form:auth-review:to:${emailHash}`
      : `form:to:${emailHash}`;
    const recipientRateLimit = authSession
      ? AUTH_REVIEW_RECIPIENT_RATE_LIMIT
      : CONTACT_RECIPIENT_RATE_LIMIT;
    let byRecipient = { success: true };
    try {
      byRecipient = await checkRateLimit(env, recipientRateKey, {
        ...recipientRateLimit,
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
  // Skipped for verified `orders-session` Bearer reviews (already inbox-authenticated).
  if (!authSession) {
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
  }

  const d1Check =
    kind === "review" && emailHash
      ? await verifyReviewAgainstD1Orders(env, { emailHash, orderRef, product, productId })
      : { d1Verified: false, matchedOrderRef: "", matchedProductId: "" };

  const notification = buildNotificationEmail(kind, {
    name,
    email: effectiveEmail,
    product,
    productId,
    variant,
    orderRef,
    rating,
    message,
    photoCount: attachments.length,
    skinType: skinType || "",
    scentFeel: scentFeel || "",
    d1Verified: d1Check.d1Verified,
    matchedOrderRef: d1Check.matchedOrderRef,
    matchedProductId: d1Check.matchedProductId,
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
      ...(effectiveEmail ? { reply_to: effectiveEmail } : {}),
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

  let reviewedProductId = "";
  if (kind === "review" && emailHash && env && env.STATE_DB) {
    const markerRef = d1Check.matchedOrderRef || orderRef;
    const markerProductId = d1Check.matchedProductId || productId;
    if (markerRef && markerProductId) {
      const saved = await recordReviewedItemSignal(env.STATE_DB, {
        emailHash,
        orderRef: markerRef,
        productId: markerProductId
      });
      if (saved) reviewedProductId = String(markerProductId).trim().toLowerCase();
    }
  }

  // 2. Fixed-text confirmation to the submitter (never echoes user input).
  if (effectiveEmail) {
    const confirmation = buildConfirmationEmail(kind);
    try {
      const ack = await sendEmail(env, {
        from: fromEmail,
        to: [effectiveEmail],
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

  if (authSession) {
    return done(
      {
        ok: true,
        sent: true,
        d1Verified: Boolean(d1Check.d1Verified),
        ...(reviewedProductId ? { reviewedProductId } : {})
      },
      200,
      "1"
    );
  }
  return done({ ok: true, sent: true }, 200, "1");
}

export async function handleContact(request, env, origin) {
  return handleSubmission("contact", request, env, origin);
}

export async function handleReview(request, env, origin) {
  return handleSubmission("review", request, env, origin);
}

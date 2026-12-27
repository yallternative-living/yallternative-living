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

import {
  bearerToken,
  ClientError,
  clientIp,
  escapeHtml,
  isFormContentType,
  json,
  readJson,
  readRequestBody
} from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { burnToken, openSubject, openText, signToken, verifyToken } from "../state/magic-link.js";
import {
  buildLoyaltySnapshot,
  credit,
  debit,
  getRewardById,
  recordReward
} from "../state/loyalty.js";
import { listActiveReferralRewards } from "../state/referrals.js";
import { emailForHash } from "../state/orders.js";
import { loadSiteSettings } from "../state/site-data.js";
import { createPromotionCode } from "./stripe.js";
import {
  EMAIL_TOPICS,
  canonicalEmailForDedupe,
  contactForUnsubId,
  enableEmailTopic,
  enqueueEmail,
  getEmailPreferences,
  getWelcomeCode,
  hashEmail,
  isSuppressed,
  normalizeEmail,
  normalizeMonthDay,
  saveBirthday,
  setEmailPreferences,
  updateBirthday,
  suppressEmail,
  verifyUnsubscribeToken
} from "../state/retention.js";
import { bytesToHex, hmacSha256, timingSafeEqualStrings } from "../state/crypto.js";
import {
  birthdayChangeEmail,
  mintAndSendWelcomeCode,
  retentionConfig,
  REWARD_CODE_DAYS,
  sendMarketingEmail,
  WELCOME_CLAIM_PURPOSE,
  WELCOME_CLAIM_TTL_SECONDS,
  WELCOME_CODE_EMAIL_RATE_LIMIT
} from "./retention-emails.js";
import { kitSubscribe, kitSubscriberStatus } from "./kit.js";
import { CANONICAL_HELLO_EMAIL, emailLink, emailP, renderEmailShell } from "./email-shell.js";
import { MAX_TEXT_FORM_BYTES, readBoundedRequest } from "./photo-uploads.js";

export const UNSUBSCRIBE_RATE_LIMIT = { limit: 20, period: 60 };
export const NEWSLETTER_SIGNUP_RATE_LIMIT = { limit: 5, period: 60 };
export const WELCOME_CODE_RATE_LIMIT = { limit: 5, period: 60 };
export const BIRTHDAY_RATE_LIMIT = { limit: 5, period: 60 };
export const LOYALTY_BALANCE_RATE_LIMIT = { limit: 10, period: 60 };
export const LOYALTY_REDEEM_RATE_LIMIT = { limit: 10, period: 60 };
export const LOYALTY_REDEEM_EMAIL_RATE_LIMIT = { limit: 10, period: 3600 };
const ORDERS_SESSION_PURPOSE = "orders-session";
const ORDERS_SESSION_EMAIL_DOMAIN = "orders-session-email";

async function limited(request, env, key, limit) {
  const result = await checkRateLimit(env, `${key}:${clientIp(request)}`, {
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

const UNSUB_TOKEN_SHAPE = /^[a-f0-9]{32}\.[a-f0-9]{32}$/i;

function normalizePreferenceLang(value) {
  const raw = String(value || "")
    .trim()
    .toLowerCase();
  if (!raw) return "";
  if (raw === "es" || raw.startsWith("es-")) return "es";
  if (raw === "en" || raw.startsWith("en-")) return "en";
  return "";
}

function parseAcceptLanguage(header) {
  const raw = String(header || "").trim();
  if (!raw) return "en";
  let bestLang = "";
  let bestQ = -1;
  for (const part of raw.split(",")) {
    const pieces = part.trim().split(";");
    const lang = normalizePreferenceLang(pieces[0]);
    if (!lang) continue;
    let q = 1;
    for (let i = 1; i < pieces.length; i++) {
      const m = /^q=([0-9.]+)$/i.exec(pieces[i].trim());
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > bestQ) {
      bestQ = q;
      bestLang = lang;
    }
  }
  return bestLang || "en";
}

function resolvePreferenceLang(request, explicitLang = "") {
  try {
    const url = new URL(request.url);
    const queryLang = normalizePreferenceLang(url.searchParams.get("lang"));
    if (queryLang) return queryLang;
  } catch {
    // Fall back to explicit lang or Accept-Language header if URL parsing fails.
  }
  const bodyLang = normalizePreferenceLang(explicitLang);
  if (bodyLang) return bodyLang;
  const header = request && request.headers ? request.headers.get("Accept-Language") : "";
  return parseAcceptLanguage(header);
}

/**
 * Returns true when a POST /api/unsubscribe caller expects a styled HTML page
 * (browser form submission or navigation) rather than a JSON API / RFC 8058
 * one-click response.
 */
export function wantsUnsubscribeHtml(request) {
  if (!request || !request.headers) return false;
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  if (accept.includes("application/json")) return false;
  if (accept.includes("text/html")) return true;
  const dest = String(request.headers.get("Sec-Fetch-Dest") || "").toLowerCase();
  return dest === "document" || dest === "iframe";
}

function safeTokenForUrl(token) {
  const s = String(token || "").trim();
  return UNSUB_TOKEN_SHAPE.test(s) ? s : "";
}

function buildPreferenceHref(token, lang) {
  const params = new URLSearchParams();
  const safeToken = safeTokenForUrl(token);
  if (safeToken) params.set("t", safeToken);
  if (lang === "en" || lang === "es") params.set("lang", lang);
  const qs = params.toString();
  return qs ? `/api/unsubscribe?${qs}` : "/api/unsubscribe";
}

const PREFERENCE_COPY = {
  en: {
    topics: [
      {
        id: "lifecycle",
        label: "Order follow-ups & loyalty",
        description:
          "Usage guides, review requests, replenishment reminders, loyalty rewards, and welcome codes."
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
    ],
    formPreheader: "Manage your Y'allternative Living email preferences or unsubscribe.",
    formHeading: "Email preferences",
    formIntro:
      "Choose which automated emails you want from Y'allternative Living. Order receipts and shipping notices for anything you buy always go through.",
    topicsLegend: "Email topics",
    saveButton: "Save preferences",
    unsubAllButton: "Unsubscribe from all emails",
    savedPreheader: "Your Y'allternative Living email preferences have been saved.",
    savedHeading: "Preferences saved",
    savedIntro: "You're still subscribed to:",
    savedNotePrefix: "Order receipts and shipping notices for future orders always go through.",
    changePrefsLink: "Change preferences again",
    unsubPreheader: "You are unsubscribed from marketing emails.",
    unsubHeading: "You're off the list",
    unsubBody:
      "No more marketing emails from Y'allternative Living. Order confirmations and shipping notices for future orders still work normally.",
    changedMindPrefix: "Changed your mind?",
    updatePrefsLink: "Update your email preferences",
    bouncedPreheader:
      "Email delivery to this address is paused because a previous email bounced.",
    bouncedHeading: "Email delivery is paused",
    bouncedBadge: "Delivery paused (hard bounce)",
    bouncedBody:
      "A previous email to this address bounced, so automated marketing emails are paused and topic settings cannot be changed from this page.",
    bouncedRecoveryPrefix: "To restore delivery to this address, email us at",
    bouncedRecoverySuffix: "and we'll get you sorted out.",
    error400Preheader: "This unsubscribe link is not valid.",
    error400Heading: "This link isn't valid",
    error400BodyPrefix: "That unsubscribe link looks incomplete or expired. Email",
    error400BodySuffix: "and we will take you off every marketing list right away.",
    error429Preheader: "Too many requests. Please try again in a minute.",
    error429Heading: "Too many requests",
    error429BodyPrefix:
      "You've made several preference requests in a row. Please wait a minute and try again, or email",
    error429BodySuffix: "and we'll update your preferences for you.",
    error503Preheader: "Email preferences are temporarily unavailable.",
    error503Heading: "Temporarily unavailable",
    error503BodyPrefix:
      "We could not process that request right now. Please try again shortly, or email",
    error503BodySuffix: "and we will help right away.",
    error500Preheader: "Something went wrong while updating email preferences.",
    error500Heading: "Something went wrong",
    error500BodyPrefix:
      "We ran into an unexpected error on our end. Please try again shortly, or email",
    error500BodySuffix: "and we will take care of it for you.",
    tryAgainLink: "Try again",
    backToPrefsLink: "Back to email preferences",
    startShopping: "Start shopping",
    backToHome: "Back to home",
    switchLangLabel: "Español",
    switchLangTarget: "es"
  },
  es: {
    topics: [
      {
        id: "lifecycle",
        label: "Seguimiento de pedidos y lealtad",
        description:
          "Guías de uso, solicitudes de reseñas, recordatorios de reposición, recompensas de lealtad y códigos de bienvenida."
      },
      {
        id: "restock",
        label: "Alertas de reposición",
        description:
          "Avisos únicos cuando vuelve a estar disponible un producto agotado que pediste."
      },
      {
        id: "market",
        label: "Recordatorios de mercados locales",
        description: "Un aviso el día anterior cuando tendremos mesa en un próximo mercado."
      },
      {
        id: "birthday",
        label: "Recompensas del club de cumpleaños",
        description: "Tu regalo anual de cumpleaños y confirmaciones de fecha de cumpleaños."
      }
    ],
    formPreheader:
      "Administra tus preferencias de correo de Y'allternative Living o cancela tu suscripción.",
    formHeading: "Preferencias de correo",
    formIntro:
      "Elige qué correos automáticos quieres recibir de Y'allternative Living. Los recibos de pedidos y avisos de envío de tus compras siempre se envían.",
    topicsLegend: "Temas de correo",
    saveButton: "Guardar preferencias",
    unsubAllButton: "Cancelar suscripción a todos los correos",
    savedPreheader: "Se guardaron tus preferencias de correo de Y'allternative Living.",
    savedHeading: "Preferencias guardadas",
    savedIntro: "Sigues suscrito a:",
    savedNotePrefix:
      "Los recibos de pedidos y avisos de envío de futuros pedidos siempre se envían.",
    changePrefsLink: "Cambiar preferencias de nuevo",
    unsubPreheader: "Cancelaste tu suscripción a los correos promocionales.",
    unsubHeading: "Ya saliste de la lista",
    unsubBody:
      "No recibirás más correos promocionales de Y'allternative Living. Las confirmaciones de pedidos y avisos de envío de futuras compras seguirán llegando normalmente.",
    changedMindPrefix: "¿Cambiaste de opinión?",
    updatePrefsLink: "Actualiza tus preferencias de correo",
    bouncedPreheader:
      "El envío de correos a esta dirección está en pausa debido a un rebote anterior.",
    bouncedHeading: "El envío de correos está en pausa",
    bouncedBadge: "Envío en pausa (rebote permanente)",
    bouncedBody:
      "Un correo anterior enviado a esta dirección rebotó, por lo que los correos automáticos están en pausa y no se pueden cambiar los temas desde esta página.",
    bouncedRecoveryPrefix: "Para restablecer el envío a esta dirección, escríbenos a",
    bouncedRecoverySuffix: "y con gusto lo resolvemos.",
    error400Preheader: "Este enlace para cancelar la suscripción no es válido.",
    error400Heading: "Este enlace no es válido",
    error400BodyPrefix: "Ese enlace parece incompleto o vencido. Escribe a",
    error400BodySuffix: "y te quitaremos de todas las listas promocionales de inmediato.",
    error429Preheader: "Demasiadas solicitudes. Inténtalo de nuevo en un minuto.",
    error429Heading: "Demasiadas solicitudes",
    error429BodyPrefix:
      "Hiciste varias solicitudes seguidas. Espera un minuto e inténtalo de nuevo, o escribe a",
    error429BodySuffix: "y actualizaremos tus preferencias por ti.",
    error503Preheader: "Las preferencias de correo no están disponibles temporalmente.",
    error503Heading: "Temporalmente no disponible",
    error503BodyPrefix:
      "No pudimos procesar esa solicitud en este momento. Inténtalo de nuevo pronto o escribe a",
    error503BodySuffix: "y te ayudaremos de inmediato.",
    error500Preheader: "Algo salió mal al actualizar tus preferencias de correo.",
    error500Heading: "Algo salió mal",
    error500BodyPrefix:
      "Ocurrió un error inesperado de nuestro lado. Inténtalo de nuevo pronto o escribe a",
    error500BodySuffix: "y nos encargaremos por ti.",
    tryAgainLink: "Intentar de nuevo",
    backToPrefsLink: "Volver a preferencias de correo",
    startShopping: "Empieza a comprar",
    backToHome: "Volver al inicio",
    switchLangLabel: "English",
    switchLangTarget: "en"
  }
};

function preferenceCopy(lang) {
  return lang === "es" ? PREFERENCE_COPY.es : PREFERENCE_COPY.en;
}

function renderStorefrontLinks(siteOrigin, lang) {
  const copy = preferenceCopy(lang);
  const base = String(siteOrigin || "https://yallternativeliving.com").replace(/\/+$/, "");
  const shop = `${base}/shop.html`;
  const home = `${base}/index.html`;
  return (
    '<div class="yl-rule" style="margin:22px 0 0;padding-top:16px;border-top:1px solid #e3d8c4;">' +
    emailP(
      `${emailLink(shop, copy.startShopping)} &middot; ${emailLink(home, copy.backToHome)}`,
      { margin: "0" }
    ) +
    "</div>"
  );
}

function renderPreferencePage({
  lang = "en",
  siteOrigin,
  token = "",
  preheader,
  heading,
  bodyHtml,
  status = 200
}) {
  const copy = preferenceCopy(lang);
  const toggleHref = buildPreferenceHref(token, copy.switchLangTarget);
  const footerHtml =
    "Y&#39;allternative Living &middot; Landrum, SC &middot; " +
    `<a class="yl-link" href="${escapeHtml(toggleHref)}" lang="${copy.switchLangTarget}" hreflang="${copy.switchLangTarget}" ` +
    `style="color:#7f4a13;text-decoration:underline;">${escapeHtml(copy.switchLangLabel)}</a>`;
  return unsubscribeHtmlResponse(
    renderEmailShell({
      lang: lang === "es" ? "es" : "en",
      preheader,
      heading,
      bodyHtml: bodyHtml + renderStorefrontLinks(siteOrigin, lang),
      footerHtml
    }),
    status
  );
}

function renderBounceNotice(lang) {
  const copy = preferenceCopy(lang);
  const supportLink = emailLink(`mailto:${CANONICAL_HELLO_EMAIL}`, CANONICAL_HELLO_EMAIL);
  return (
    '<div class="yl-well" style="margin:0 0 18px;padding:16px 18px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;">' +
    `<p class="yl-heading" style="margin:0 0 6px;font-size:14px;line-height:1.4;font-weight:700;color:#221a14;">${escapeHtml(copy.bouncedBadge)}</p>` +
    `<p class="yl-body" style="margin:0;font-size:14px;line-height:1.6;color:#221a14;">${escapeHtml(copy.bouncedBody)}</p>` +
    "</div>" +
    emailP(
      `${escapeHtml(copy.bouncedRecoveryPrefix)} ${supportLink} ${escapeHtml(copy.bouncedRecoverySuffix)}`,
      { margin: "0" }
    )
  );
}

/**
 * Renders a styled, zero-JS HTML error page for GET/POST /api/unsubscribe.
 * Exported so workers/checkout.js top-level catch blocks return HTML to
 * browsers on unexpected 500 or ClientError failures instead of raw JSON.
 */
export function renderUnsubscribeErrorResponse(request, env, status = 500, opts = {}) {
  const config = retentionConfig(env || {});
  const lang = opts.lang || resolvePreferenceLang(request);
  const copy = preferenceCopy(lang);
  let token = opts.token || "";
  if (!token && status !== 400) {
    try {
      token = new URL(request.url).searchParams.get("t") || "";
    } catch {
      token = "";
    }
  }
  const safeToken = status === 400 ? "" : safeTokenForUrl(token);
  const supportLink = emailLink(`mailto:${CANONICAL_HELLO_EMAIL}`, CANONICAL_HELLO_EMAIL);

  let preheader;
  let heading;
  let bodyPrefix;
  let bodySuffix;
  let retryLabel = "";

  if (status === 400) {
    preheader = copy.error400Preheader;
    heading = copy.error400Heading;
    bodyPrefix = copy.error400BodyPrefix;
    bodySuffix = copy.error400BodySuffix;
  } else if (status === 429) {
    preheader = copy.error429Preheader;
    heading = copy.error429Heading;
    bodyPrefix = copy.error429BodyPrefix;
    bodySuffix = copy.error429BodySuffix;
    retryLabel = copy.backToPrefsLink;
  } else if (status === 503) {
    preheader = copy.error503Preheader;
    heading = copy.error503Heading;
    bodyPrefix = copy.error503BodyPrefix;
    bodySuffix = copy.error503BodySuffix;
    retryLabel = copy.tryAgainLink;
  } else {
    preheader = copy.error500Preheader;
    heading = copy.error500Heading;
    bodyPrefix = copy.error500BodyPrefix;
    bodySuffix = copy.error500BodySuffix;
    retryLabel = copy.tryAgainLink;
  }

  let bodyHtml = emailP(
    `${escapeHtml(bodyPrefix)} ${supportLink} ${escapeHtml(bodySuffix)}`,
    { margin: safeToken && retryLabel ? "0 0 15px" : "0" }
  );
  if (safeToken && retryLabel) {
    const retryHref = buildPreferenceHref(safeToken, lang);
    bodyHtml += emailP(emailLink(retryHref, retryLabel), { margin: "0" });
  }

  return renderPreferencePage({
    lang,
    siteOrigin: config.siteOrigin,
    token: safeToken,
    preheader,
    heading,
    bodyHtml,
    status
  });
}

function renderPreferenceForm(action, topicsState, lang = "en") {
  const copy = preferenceCopy(lang);
  const rows = copy.topics
    .map((item) => {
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
    })
    .join("");

  return (
    emailP(escapeHtml(copy.formIntro)) +
    `<form method="POST" action="${escapeHtml(action)}" style="margin:18px 0 0;">` +
    `<input type="hidden" name="lang" value="${escapeHtml(lang)}">` +
    '<fieldset style="border:0;margin:0 0 16px;padding:0;">' +
    `<legend class="yl-muted" style="font-size:12px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:#5b4d3d;margin:0 0 10px;padding:0;">${escapeHtml(copy.topicsLegend)}</legend>` +
    rows +
    "</fieldset>" +
    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:18px 0 0;">' +
    `<button type="submit" name="action" value="save" class="yl-btn" style="display:inline-block;padding:12px 22px;border:none;border-radius:6px;background:#7f4a13;color:#faf5ea;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;cursor:pointer;">${escapeHtml(copy.saveButton)}</button>` +
    `<button type="submit" name="action" value="unsubscribe_all" class="yl-well" style="display:inline-block;padding:11px 18px;border:1px solid #b8a68e;border-radius:6px;background:#faf5ea;color:#221a14;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;cursor:pointer;">${escapeHtml(copy.unsubAllButton)}</button>` +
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
 * with per-topic checkboxes, a Save button, and a global unsubscribe button
 * (or a read-only bounce notice when the address is hard-bounced).
 */
export async function handleUnsubscribeGet(request, env) {
  const config = retentionConfig(env);
  const lang = resolvePreferenceLang(request);
  const copy = preferenceCopy(lang);
  if (!env.STATE_DB || !config.signingSecret) {
    return renderUnsubscribeErrorResponse(request, env, 503, { lang });
  }
  const url = new URL(request.url);
  const token = url.searchParams.get("t") || "";
  const check = await verifyUnsubscribeToken(config.signingSecret, token);
  if (!check.valid) {
    return renderUnsubscribeErrorResponse(request, env, 400, { lang });
  }
  await ensureSchema(env.STATE_DB);
  const email = await contactForUnsubId(env.STATE_DB, check.unsubId);
  const prefs = email
    ? await getEmailPreferences(env.STATE_DB, email)
    : {
        bounced: false,
        topics: { lifecycle: true, restock: true, market: true, birthday: true }
      };

  if (prefs.bounced) {
    return renderPreferencePage({
      lang,
      siteOrigin: config.siteOrigin,
      token,
      preheader: copy.bouncedPreheader,
      heading: copy.bouncedHeading,
      bodyHtml: renderBounceNotice(lang),
      status: 200
    });
  }

  const action = buildPreferenceHref(token, lang);
  const bodyHtml = renderPreferenceForm(action, prefs.topics, lang);
  return renderPreferencePage({
    lang,
    siteOrigin: config.siteOrigin,
    token,
    preheader: copy.formPreheader,
    heading: copy.formHeading,
    bodyHtml,
    status: 200
  });
}

/**
 * Parses a POST /api/unsubscribe body without losing repeated `topics` fields.
 *
 * Returns `{ token, mode: 'unsubscribe_all' | 'save', topics: Record<string, boolean> | null, lang: string }`.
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

  const bounded = await readBoundedRequest(
    request,
    MAX_TEXT_FORM_BYTES,
    "Request body is too large."
  );

  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    const form = await bounded.formData();
    const token =
      queryToken || (typeof form.get("token") === "string" ? String(form.get("token")) : "");
    const lang = typeof form.get("lang") === "string" ? String(form.get("lang")).trim() : "";
    const oneClick = form.get("List-Unsubscribe");
    const action = typeof form.get("action") === "string" ? String(form.get("action")).trim() : "";
    if (oneClick === "One-Click" || action === "unsubscribe_all") {
      return { token, mode: "unsubscribe_all", topics: null, lang };
    }
    const rawTopics = form
      .getAll("topics")
      .filter((v) => typeof v === "string")
      .map((v) => v.trim());
    if (action === "save" || rawTopics.length > 0) {
      return { token, mode: "save", topics: buildTopicsMap(rawTopics), lang };
    }
    return { token, mode: "unsubscribe_all", topics: null, lang };
  }

  if (type.includes("application/json")) {
    const body = await readJson(bounded);
    const token = queryToken || (typeof body.token === "string" ? body.token : "");
    const lang = typeof body.lang === "string" ? body.lang.trim() : "";
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (action === "unsubscribe_all") {
      return { token, mode: "unsubscribe_all", topics: null, lang };
    }
    if (body.preferences && typeof body.preferences === "object" && !Array.isArray(body.preferences)) {
      const map = {};
      for (const t of EMAIL_TOPICS) map[t] = Boolean(body.preferences[t]);
      return { token, mode: "save", topics: map, lang };
    }
    if (Array.isArray(body.topics) || action === "save") {
      return { token, mode: "save", topics: buildTopicsMap(body.topics || []), lang };
    }
    return { token, mode: "unsubscribe_all", topics: null, lang };
  }

  return { token: queryToken, mode: "unsubscribe_all", topics: null, lang: "" };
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
  const prefersHtml = wantsUnsubscribeHtml(request);
  let lang = resolvePreferenceLang(request);
  const config = retentionConfig(env);

  const errorResponse = (status, jsonMessage, token = "") => {
    if (prefersHtml) {
      return renderUnsubscribeErrorResponse(request, env, status, { lang, token });
    }
    if (status === 503) return stateUnavailable(origin, env, jsonMessage);
    return json({ error: jsonMessage }, status, origin, env);
  };

  if (!env.STATE_DB) {
    return errorResponse(503, "Unsubscribe is temporarily unavailable.");
  }
  if (!config.signingSecret) {
    console.error("unsubscribe: MAGIC_LINK_SECRET is not configured");
    return errorResponse(503, "Unsubscribe is temporarily unavailable.");
  }

  const url = new URL(request.url);
  const queryToken = url.searchParams.get("t") || "";
  if (queryToken) {
    const preCheck = await verifyUnsubscribeToken(config.signingSecret, queryToken);
    if (!preCheck.valid) {
      return errorResponse(400, "That unsubscribe link is not valid.");
    }
  }

  if (!queryToken && (await limited(request, env, "unsubscribe", UNSUBSCRIBE_RATE_LIMIT))) {
    return errorResponse(429, "Too many requests. Please try again in a minute.");
  }

  let parsed;
  try {
    parsed = await readUnsubscribePost(request, queryToken);
  } catch (err) {
    if (err instanceof ClientError) {
      return errorResponse(err.status || 400, err.message, queryToken);
    }
    return errorResponse(400, "Invalid request payload.", queryToken);
  }
  if (parsed.lang) lang = resolvePreferenceLang(request, parsed.lang);
  const token = parsed.token || "";
  const check = await verifyUnsubscribeToken(config.signingSecret, token);
  if (!check.valid) {
    return errorResponse(400, "That unsubscribe link is not valid.");
  }

  if (queryToken && (await limited(request, env, "unsubscribe", UNSUBSCRIBE_RATE_LIMIT))) {
    return errorResponse(429, "Too many requests. Please try again in a minute.", token);
  }

  await ensureSchema(env.STATE_DB);
  const email = await contactForUnsubId(env.STATE_DB, check.unsubId);
  let savedTopics = { lifecycle: false, restock: false, market: false, birthday: false };
  let isBounced = false;
  let wasUpdated = true;
  if (parsed.mode === "save" && parsed.topics) {
    if (email) {
      const updated = await setEmailPreferences(env.STATE_DB, email, parsed.topics);
      savedTopics = updated.topics;
      isBounced = Boolean(updated.bounced);
      wasUpdated = Boolean(updated.updated);
    } else {
      savedTopics = parsed.topics;
    }
  } else if (email) {
    const current = await getEmailPreferences(env.STATE_DB, email);
    if (current.bounced) {
      isBounced = true;
      wasUpdated = false;
    } else {
      await suppressEmail(env.STATE_DB, email, "unsubscribe");
    }
  }

  const anySubscribed = EMAIL_TOPICS.some((t) => Boolean(savedTopics[t]));
  const copy = preferenceCopy(lang);
  if (prefersHtml) {
    if (isBounced) {
      return renderPreferencePage({
        lang,
        siteOrigin: config.siteOrigin,
        token,
        preheader: copy.bouncedPreheader,
        heading: copy.bouncedHeading,
        bodyHtml: renderBounceNotice(lang),
        status: 200
      });
    }
    const manageHref = buildPreferenceHref(token, lang);
    if (parsed.mode === "save" && anySubscribed) {
      const enabledLabels = copy.topics
        .filter((t) => savedTopics[t.id])
        .map((t) => t.label);
      const listHtml =
        '<ul style="margin:0 0 16px;padding:0 0 0 20px;font-size:14px;line-height:1.6;">' +
        enabledLabels.map((label) => `<li>${escapeHtml(label)}</li>`).join("") +
        "</ul>";
      return renderPreferencePage({
        lang,
        siteOrigin: config.siteOrigin,
        token,
        preheader: copy.savedPreheader,
        heading: copy.savedHeading,
        bodyHtml:
          emailP(escapeHtml(copy.savedIntro)) +
          listHtml +
          emailP(
            `${escapeHtml(copy.savedNotePrefix)} ${emailLink(manageHref, copy.changePrefsLink)}.`,
            { muted: true, margin: "0" }
          ),
        status: 200
      });
    }
    return renderPreferencePage({
      lang,
      siteOrigin: config.siteOrigin,
      token,
      preheader: copy.unsubPreheader,
      heading: copy.unsubHeading,
      bodyHtml:
        emailP(escapeHtml(copy.unsubBody)) +
        emailP(
          `${escapeHtml(copy.changedMindPrefix)} ${emailLink(manageHref, copy.updatePrefsLink)}.`,
          { muted: true, margin: "0" }
        ),
      status: 200
    });
  }

  if (isBounced) {
    return json(
      {
        success: true,
        bounced: true,
        updated: false,
        preferences: savedTopics,
        message: `Delivery to this address is paused because a previous email bounced. Email ${CANONICAL_HELLO_EMAIL} to restore delivery.`
      },
      200,
      origin,
      env
    );
  }

  if (parsed.mode === "save" && anySubscribed) {
    return json(
      {
        success: true,
        bounced: false,
        updated: wasUpdated,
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
      bounced: false,
      updated: wasUpdated,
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

export { WELCOME_CLAIM_PURPOSE, WELCOME_CLAIM_TTL_SECONDS, WELCOME_CODE_EMAIL_RATE_LIMIT };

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
  const config = retentionConfig(env);
  let data;
  let isForm = isFormContentType(request);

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

  try {
    ({ data, isForm } = await readRequestBody(request));
  } catch (err) {
    if (err instanceof ClientError) return done({ error: err.message }, err.status || 400);
    throw err;
  }

  if (typeof data.footer_website === "string" && data.footer_website.trim()) {
    return done({ error: "Submission rejected." }, 400);
  }

  let email;
  let canonical;
  try {
    email = normalizeEmail(data.email_address || data.email);
    canonical = canonicalEmailForDedupe(email);
  } catch {
    return done({ code: "invalid_email", error: "Please enter a valid email address." }, 400);
  }

  if (await limited(request, env, "newsletter-signup", NEWSLETTER_SIGNUP_RATE_LIMIT)) {
    return done(
      { code: "rate_limited", error: "Too many requests. Please try again in a minute." },
      429
    );
  }

  if (!env.STATE_DB) {
    return done(
      {
        code: "service_unavailable",
        error: "Newsletter signup is temporarily unavailable."
      },
      503
    );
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
      {
        code: "service_unavailable",
        error: "We could not complete your signup just now. Please try again shortly."
      },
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
      const hash = await hashEmail(canonical);
      try {
        await enqueueEmail(env.STATE_DB, {
          id: `welcome-code:${hash}`,
          kind: "welcome-code",
          email,
          payload: { canonical },
          sendAfter: Date.now()
        });
      } catch (err) {
        console.error(
          "newsletter-signup: failed to enqueue welcome-code retry:",
          err && err.message
        );
      }
      return done(
        {
          success: true,
          message: NEWSLETTER_SIGNED_UP_MESSAGE,
          welcomeDelivery: "queued"
        },
        200
      );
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

  let rawBody;
  try {
    const bounded = await readBoundedRequest(
      request,
      MAX_TEXT_FORM_BYTES,
      "Request body is too large."
    );
    rawBody = await bounded.text();
  } catch (err) {
    if (err instanceof ClientError) {
      return json({ error: err.message }, err.status || 413, origin, env);
    }
    throw err;
  }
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
  const config = retentionConfig(env);
  let data;
  let isForm = isFormContentType(request);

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

  try {
    ({ data, isForm } = await readRequestBody(request));
  } catch (err) {
    if (err instanceof ClientError) return done({ error: err.message }, err.status || 400);
    throw err;
  }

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
  // enableEmailTopic refuses suppressed addresses by default, so neither fresh
  // nor repeat unauthenticated submits override prior opt-outs; for
  // already-registered members, also guard sendBirthdayChangeLink with
  // isSuppressed so unauthenticated updates never email suppressed addresses.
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

async function readOptionalJson(request) {
  const ct = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (!ct.includes("application/json")) return {};
  const bounded =
    request instanceof Response
      ? request
      : await readBoundedRequest(request, MAX_TEXT_FORM_BYTES, "Request body is too large.");
  const text = await bounded.text();
  if (!text || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    throw new ClientError("Invalid request payload.", 400, undefined, { cause: err });
  }
}

async function resolveOrdersSessionEmail(env, config, token) {
  if (!token) return null;
  const check = await verifyToken(config.signingSecret, token, {
    purpose: ORDERS_SESSION_PURPOSE
  });
  if (!check.valid || !check.subject) return null;
  const emailHash = await openSubject(config.signingSecret, check.subject);
  if (!emailHash) return null;
  await ensureSchema(env.STATE_DB);
  const found = await emailForHash(env.STATE_DB, emailHash);
  if (found) return found;
  if (check.scope) {
    const unsealed = await openText(
      config.signingSecret,
      check.scope,
      ORDERS_SESSION_EMAIL_DOMAIN
    );
    if (unsealed && (await hashEmail(unsealed)) === emailHash) return unsealed;
  }
  return null;
}

function buildRewardPromoVerdict(reward) {
  return {
    valid: true,
    code: reward.code,
    promotionCodeId: reward.promoId,
    kind: "amount",
    amountOffCents: reward.amountCents,
    percentOff: null,
    minimumAmountCents: 0,
    firstTimeOnly: false,
    expiresAt: reward.expiresAt
  };
}

/**
 * Reads an Alt-Points balance, recent ledger statement, and active reward codes.
 *
 * REQUIRES EITHER:
 *  - a signed `orders-session` Bearer token (minted when a customer opens their
 *    emailed orders link), OR
 *  - BOTH the email address and a signed `points` token emailed to that address.
 *
 * Balance-by-email-alone is refused (audit finding C-1).
 */
export async function handleLoyaltyBalance(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return stateUnavailable(origin, env, "Points are temporarily unavailable.");
  }

  const site = await loadSiteSettings(env, ctx);
  if (site && site.enableLoyaltyPoints === false) {
    return json({ error: "Alt-Points are switched off." }, 404, origin, env);
  }

  if (await limited(request, env, "loyalty-balance", LOYALTY_BALANCE_RATE_LIMIT)) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const headerToken = bearerToken(request);
  const body = headerToken ? await readOptionalJson(request) : await readJson(request);
  let email;

  if (headerToken) {
    email = await resolveOrdersSessionEmail(env, config, headerToken);
    if (!email) {
      return json({ error: "That points session is not valid any more." }, 403, origin, env);
    }
  } else {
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
  }

  const now = Date.now();
  const [snapshot, activeRewards] = await Promise.all([
    buildLoyaltySnapshot(env.STATE_DB, email, config, now),
    site && site.enablePromoCodes === false
      ? Promise.resolve([])
      : listActiveReferralRewards(env.STATE_DB, canonicalEmailForDedupe(email), now)
  ]);
  return json({ ...snapshot, activeRewards }, 200, origin, env);
}

/* --------------------------------------------------- POST /api/loyalty/redeem */

const BAD_REDEEM_AUTH_MESSAGE = "Please open your orders link to redeem Alt-Points.";

/**
 * Redeems 100 Alt-Points for a single-use expiring $5 Stripe promotion code,
 * persists it in `loyalty_rewards`, and returns the code plus updated statement.
 *
 * Requires a short-lived signed `orders-session` Bearer token (never accepts
 * raw email alone or long-lived read-only `points` links).
 */
export async function handleLoyaltyRedeem(request, env, origin, ctx) {
  const config = retentionConfig(env);
  if (!env.STATE_DB || !config.signingSecret) {
    return stateUnavailable(origin, env, "Rewards are temporarily unavailable.");
  }

  const site = await loadSiteSettings(env, ctx);
  if (site && site.enableLoyaltyPoints === false) {
    return json({ error: "Alt-Points are switched off." }, 404, origin, env);
  }

  if (await limited(request, env, "loyalty-redeem", LOYALTY_REDEEM_RATE_LIMIT)) {
    return json({ error: "Too many requests. Please try again in a minute." }, 429, origin, env);
  }

  const headerToken = bearerToken(request);
  const body = await readOptionalJson(request);
  const email = headerToken ? await resolveOrdersSessionEmail(env, config, headerToken) : null;

  if (!email) {
    return json({ error: BAD_REDEEM_AUTH_MESSAGE }, 403, origin, env);
  }

  if (!config.loyaltyCouponId || !env.STRIPE_SECRET_KEY) {
    return stateUnavailable(origin, env, "Rewards are temporarily unavailable.");
  }

  const hash = await hashEmail(email);
  const addrLimit = await checkRateLimit(env, `loyalty-redeem:h:${hash}`, {
    ...LOYALTY_REDEEM_EMAIL_RATE_LIMIT,
    failOpen: true
  });
  if (!addrLimit.success) {
    return json({ error: "Too many reward requests. Please try again later." }, 429, origin, env);
  }

  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const rawKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const safeKey = /^[A-Za-z0-9_-]{8,64}$/.test(rawKey) ? rawKey : crypto.randomUUID();
  const refId = `loyalty-redeem-${hash.slice(0, 16)}-${safeKey}`;
  const expiresAt = nowSec + REWARD_CODE_DAYS * 86400;

  const spent = await debit(
    env.STATE_DB,
    { email, points: config.loyaltyThreshold, reason: "redemption", refId },
    now
  );
  if (!spent.ok) {
    if (spent.reason === "duplicate") {
      const existing = await getRewardById(env.STATE_DB, refId, email);
      if (existing) {
        const isActive = existing.status === "active" && existing.expiresAt > nowSec;
        const [snapshot, activeRewards] = await Promise.all([
          buildLoyaltySnapshot(env.STATE_DB, email, config, now),
          site && site.enablePromoCodes === false
            ? Promise.resolve([])
            : listActiveReferralRewards(env.STATE_DB, canonicalEmailForDedupe(email), now)
        ]);
        return json(
          {
            ok: true,
            duplicate: true,
            reward: existing,
            promo: isActive ? buildRewardPromoVerdict(existing) : null,
            loyalty: { ...snapshot, activeRewards }
          },
          200,
          origin,
          env
        );
      }
      // If a previous attempt failed and refunded the debit, ask the caller
      // to retry with a fresh request rather than re-minting on a refunded key.
      const refunded = await env.STATE_DB.prepare(
        "SELECT 1 AS hit FROM loyalty_ledger WHERE email = ? AND order_id = ? LIMIT 1"
      )
        .bind(email, `refund:${refId}`)
        .first();
      if (!refunded) {
        // Debit succeeded previously, but recordReward did not finish (e.g.
        // isolate crash after Stripe mint). Replay Stripe under the same
        // Idempotency-Key to recover the already-minted code cleanly.
        let recovered = null;
        try {
          recovered = await createPromotionCode(
            env,
            {
              couponId: config.loyaltyCouponId,
              maxRedemptions: 1,
              expiresAt,
              metadata: { purpose: "loyalty", email_hash: hash, ref_id: refId }
            },
            refId
          );
        } catch (err) {
          console.error("loyalty: Stripe promo recovery failed:", err && err.message);
        }
        if (recovered && recovered.code && recovered.id) {
          const { reward } = await recordReward(
            env.STATE_DB,
            {
              id: refId,
              email,
              code: recovered.code,
              promoId: recovered.id,
              amountCents: config.loyaltyRewardCents,
              pointsSpent: config.loyaltyThreshold,
              orderId: null,
              expiresAt: Number(recovered.expiresAt) || expiresAt
            },
            now
          );
          if (reward) {
            const isActive = reward.status === "active" && reward.expiresAt > nowSec;
            const [snapshot, activeRewards] = await Promise.all([
              buildLoyaltySnapshot(env.STATE_DB, email, config, now),
              site && site.enablePromoCodes === false
                ? Promise.resolve([])
                : listActiveReferralRewards(env.STATE_DB, canonicalEmailForDedupe(email), now)
            ]);
            return json(
              {
                ok: true,
                duplicate: true,
                reward,
                promo: isActive ? buildRewardPromoVerdict(reward) : null,
                loyalty: { ...snapshot, activeRewards }
              },
              200,
              origin,
              env
            );
          }
        }
      }
      return json(
        { error: "This redemption is already being processed. Please refresh in a moment." },
        409,
        origin,
        env
      );
    }
    return json(
      {
        error: `You need at least ${config.loyaltyThreshold} Alt-Points to redeem a reward.`,
        balance: spent.balance,
        threshold: config.loyaltyThreshold
      },
      409,
      origin,
      env
    );
  }

  let promo;
  try {
    promo = await createPromotionCode(
      env,
      {
        couponId: config.loyaltyCouponId,
        maxRedemptions: 1,
        expiresAt,
        metadata: { purpose: "loyalty", email_hash: hash, ref_id: refId }
      },
      refId
    );
  } catch (err) {
    console.error("loyalty: Stripe promo mint failed:", err && err.message);
    promo = null;
  }

  if (!promo || !promo.code || !promo.id) {
    // Refund the atomic debit so a transient Stripe error never loses points.
    await credit(
      env.STATE_DB,
      {
        email,
        points: config.loyaltyThreshold,
        orderId: `refund:${refId}`,
        reason: "redemption_failed"
      },
      Date.now()
    );
    return json(
      { error: "Could not issue your reward code right now. Your points were not spent." },
      502,
      origin,
      env
    );
  }

  const { reward } = await recordReward(
    env.STATE_DB,
    {
      id: refId,
      email,
      code: promo.code,
      promoId: promo.id,
      amountCents: config.loyaltyRewardCents,
      pointsSpent: config.loyaltyThreshold,
      orderId: null,
      expiresAt: Number(promo.expiresAt) || expiresAt
    },
    now
  );

  const [snapshot, activeRewards] = await Promise.all([
    buildLoyaltySnapshot(env.STATE_DB, email, config, now),
    site && site.enablePromoCodes === false
      ? Promise.resolve([])
      : listActiveReferralRewards(env.STATE_DB, canonicalEmailForDedupe(email), now)
  ]);
  return json(
    {
      ok: true,
      reward,
      promo: buildRewardPromoVerdict(reward),
      loyalty: { ...snapshot, activeRewards }
    },
    200,
    origin,
    env
  );
}

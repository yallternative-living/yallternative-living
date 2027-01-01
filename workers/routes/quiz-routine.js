/**
 * @fileoverview POST /api/quiz-routine-email — emails a shopper's
 * allergen-safe Apothecary Quiz routine using server-authoritative catalog
 * data, Turnstile, honest honeypot, dual rate limits, and D1 suppression.
 */

import {
  ClientError,
  clientIp,
  escapeHtml,
  json,
  readJson,
  resolveSiteOrigin,
  stripControlChars
} from "./http.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";
import { hashEmail, isSuppressed, normalizeEmail } from "../state/retention.js";
import { sendEmail } from "./gift-cards.js";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "./turnstile.js";
import {
  CANONICAL_HELLO_EMAIL,
  emailP,
  renderEmailButton,
  renderEmailList,
  renderEmailShell
} from "./email-shell.js";
import { loadCatalog } from "../checkout-internals.js";

export const QUIZ_ROUTINE_IP_LIMIT = { limit: 5, period: 600 };
export const QUIZ_ROUTINE_EMAIL_LIMIT = { limit: 3, period: 3600 };
const ROUTINE_PATH_RE = /^\/shop\.html\?quiz=[A-Za-z0-9_~.%-]{1,200}$/;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/;
const FROM_EMAIL = `Y'allternative Living <${CANONICAL_HELLO_EMAIL}>`;

function safeList(raw, max) {
  return (Array.isArray(raw) ? raw : [])
    .map((v) => stripControlChars(String(v ?? "")).trim())
    .filter(Boolean)
    .slice(0, max);
}

export async function handleQuizRoutineEmail(request, env, origin, ctx) {
  const body = await readJson(request, "Invalid request payload.");
  if (body && String(body.quiz_website || "").trim()) {
    return json(
      { ok: true, sent: false, error: `Please email ${CANONICAL_HELLO_EMAIL} instead.` },
      200,
      origin,
      env
    );
  }
  const ts = await verifyTurnstileToken({
    request,
    env,
    token: body && body["cf-turnstile-response"],
    expectedAction: TURNSTILE_ACTIONS.QUIZ_ROUTINE
  });
  if (!ts.ok) {
    return json({ ok: false, error: "Please complete the verification check." }, 400, origin, env);
  }

  const rawEmail = typeof (body && body.email) === "string" ? body.email.trim() : "";
  if (!rawEmail || rawEmail.length > 254 || !EMAIL_RE.test(rawEmail)) {
    throw new ClientError("Please enter a valid email address.", 400);
  }
  const email = normalizeEmail(rawEmail);

  const ipLimit = await checkRateLimit(env, `quiz-email-ip:${clientIp(request)}`, {
    ...QUIZ_ROUTINE_IP_LIMIT,
    failOpen: true
  });
  if (!ipLimit.success) {
    return json(
      { ok: false, error: "Too many requests. Please wait a bit and try again." },
      429,
      origin,
      env
    );
  }
  const emailHash = await hashEmail(email);
  const emLimit = await checkRateLimit(env, `quiz-email-addr:${emailHash}`, {
    ...QUIZ_ROUTINE_EMAIL_LIMIT,
    failOpen: true
  });
  if (!emLimit.success) {
    return json(
      { ok: false, error: "That routine was already emailed recently. Check your inbox!" },
      429,
      origin,
      env
    );
  }

  const rawIds = safeList(body && body.productIds, 6);
  if (!rawIds.length) {
    throw new ClientError("No routine items provided.", 400);
  }
  const catalog = await loadCatalog(env, ctx);
  const byId = new Map();
  for (const p of (catalog && catalog.products) || []) if (p && p.id) byId.set(p.id, p);
  for (const b of (catalog && catalog.bundles) || []) {
    if (b && b.id) byId.set(b.id, { ...b, isBundle: true });
  }
  const items = rawIds.map((id) => byId.get(id)).filter(Boolean);
  if (!items.length || items.length !== rawIds.length) {
    throw new ClientError("One or more routine items could not be found.", 400);
  }

  const siteOrigin = resolveSiteOrigin(env);
  const rawPath = body && typeof body.routinePath === "string" ? body.routinePath.trim() : "";
  const routineUrl = ROUTINE_PATH_RE.test(rawPath)
    ? `${siteOrigin}${rawPath}`
    : `${siteOrigin}/shop.html`;
  const excluded = safeList(body && body.excludedAllergens, 12).map((s) => s.slice(0, 60));

  if (env.STATE_DB) {
    await ensureSchema(env.STATE_DB);
    if (await isSuppressed(env.STATE_DB, email)) {
      return json({ ok: true, sent: true }, 200, origin, env);
    }
  }

  const resolved = items.map((it) => ({
    it,
    href: it.isBundle
      ? `${siteOrigin}/shop.html#set-${encodeURIComponent(it.id)}`
      : `${siteOrigin}/products/${encodeURIComponent(it.id)}.html`
  }));
  const rowsHtml = resolved
    .map(({ it, href }) => {
      const price =
        Number(it.price) > 0 ? ` — $${Number(it.price).toFixed(2).replace(/\.00$/, "")}` : "";
      return `<li><a class="yl-link" href="${escapeHtml(href)}" style="color:#7f4a13;text-decoration:underline;">${escapeHtml(it.name || it.id)}</a>${escapeHtml(price)}</li>`;
    })
    .join("");
  const allergenHtml = excluded.length
    ? emailP(`Filtered out: <strong>${escapeHtml(excluded.join(", "))}</strong>.`, { muted: true })
    : "";
  const html = renderEmailShell({
    preheader: "Your Y'allternative Living Apothecary Quiz routine.",
    heading: "Your apothecary routine",
    bodyHtml:
      emailP("Here's the small-batch routine matched to your quiz answers:") +
      renderEmailList(rowsHtml, "0 0 18px", 15) +
      allergenHtml +
      renderEmailButton(routineUrl, "Reopen my saved routine") +
      emailP("Questions about ingredients or scents? Just reply to this email.", { muted: true })
  });
  const textLines = [
    "Your Y'allternative Living apothecary routine:",
    "",
    ...resolved.map(({ it, href }) => `- ${it.name || it.id}: ${href}`),
    ...(excluded.length ? ["", `Filtered out: ${excluded.join(", ")}`] : []),
    "",
    `Reopen my saved routine: ${routineUrl}`
  ];

  const sent = await sendEmail(env, {
    from: FROM_EMAIL,
    to: [email],
    reply_to: CANONICAL_HELLO_EMAIL,
    subject: "Your Y'allternative Living apothecary routine",
    html,
    text: textLines.join("\n")
  });
  if (!sent || !sent.ok) {
    return json(
      { ok: false, error: "Could not send your routine email right now. Try again shortly." },
      502,
      origin,
      env
    );
  }
  return json({ ok: true, sent: true }, 200, origin, env);
}

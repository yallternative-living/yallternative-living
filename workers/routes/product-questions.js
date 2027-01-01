/**
 * @fileoverview Product-page Q&A routes (`GET/POST /api/product-questions`,
 * admin `GET /api/fulfillment/questions`, `POST /api/fulfillment/questions/moderate`).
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
import {
  createProductQuestion,
  getProductQuestionById,
  listAdminQuestions,
  listPublishedQuestions,
  moderateProductQuestion
} from "../state/product-questions.js";
import { isSuppressed, normalizeEmail } from "../state/retention.js";
import { verifyAdminAuth } from "./fulfillment.js";
import { alertOwner } from "./alerts.js";
import { sendEmail } from "./gift-cards.js";
import { TURNSTILE_ACTIONS, verifyTurnstileToken } from "./turnstile.js";
import {
  CANONICAL_HELLO_EMAIL,
  emailP,
  renderEmailButton,
  renderEmailShell
} from "./email-shell.js";
import { loadCatalog } from "../checkout-internals.js";

export const PRODUCT_QUESTION_IP_LIMIT = { limit: 5, period: 600 };
const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/;
const FROM_EMAIL = `Y'allternative Living <${CANONICAL_HELLO_EMAIL}>`;

function publicHeaders(origin, env) {
  const res = json({}, 200, origin, env);
  const h = new Headers(res.headers);
  h.set("Cache-Control", "public, max-age=60");
  return h;
}

export async function handleProductQuestionsGet(request, env, origin) {
  const url = new URL(request.url);
  const productId = String(url.searchParams.get("product") || "").trim();
  if (!PRODUCT_ID_RE.test(productId)) {
    throw new ClientError("Invalid product id.", 400);
  }
  if (!env.STATE_DB) {
    return new Response(JSON.stringify({ ok: true, productId, questions: [] }), {
      status: 200,
      headers: publicHeaders(origin, env)
    });
  }
  await ensureSchema(env.STATE_DB);
  const questions = await listPublishedQuestions(env.STATE_DB, productId, 50);
  return new Response(JSON.stringify({ ok: true, productId, questions }), {
    status: 200,
    headers: publicHeaders(origin, env)
  });
}

export async function handleProductQuestionPost(request, env, origin, ctx) {
  const body = await readJson(request, "Invalid request payload.");
  if (body && String(body.qa_website || "").trim()) {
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
    expectedAction: TURNSTILE_ACTIONS.PRODUCT_QUESTION
  });
  if (!ts.ok) {
    return json({ ok: false, error: "Please complete the verification check." }, 400, origin, env);
  }
  const productId = String((body && body.productId) || "").trim();
  if (!PRODUCT_ID_RE.test(productId)) throw new ClientError("Invalid product id.", 400);

  const askerName = stripControlChars(String((body && body.askerName) || ""))
    .trim()
    .slice(0, 80);
  if (!askerName) throw new ClientError("Please enter your name.", 400);

  const rawEmail = body && body.askerEmail ? String(body.askerEmail).trim() : "";
  const askerEmail = rawEmail ? normalizeEmail(rawEmail) : "";
  if (askerEmail && (askerEmail.length > 254 || !EMAIL_RE.test(askerEmail))) {
    throw new ClientError("Please enter a valid email address or leave it blank.", 400);
  }

  const question = stripControlChars(String((body && body.question) || "")).trim();
  if (question.length < 10 || question.length > 800) {
    throw new ClientError("Please write a question between 10 and 800 characters.", 400);
  }

  const lim = await checkRateLimit(env, `product-qa:${clientIp(request)}`, {
    ...PRODUCT_QUESTION_IP_LIMIT,
    failOpen: true
  });
  if (!lim.success) {
    return json(
      { ok: false, error: "Too many questions submitted. Please try again in a few minutes." },
      429,
      origin,
      env
    );
  }
  if (!env.STATE_DB) {
    return json({ ok: false, error: "Q&A is temporarily unavailable." }, 503, origin, env);
  }

  const catalog = await loadCatalog(env, ctx);
  const product = ((catalog && catalog.products) || []).find((p) => p && p.id === productId);
  if (!product) throw new ClientError("Product not found.", 404);

  await ensureSchema(env.STATE_DB);
  const id = `qa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const saved = await createProductQuestion(env.STATE_DB, {
    id,
    productId,
    askerName,
    askerEmail,
    question
  });

  alertOwner(env, ctx, {
    key: "product-question:new",
    subject: `New product question on ${product.name || productId}`,
    details: { id, productId, askerName, preview: question.slice(0, 120) }
  });

  return json({ ok: true, id: saved.id, status: "pending" }, 201, origin, env);
}

export async function handleAdminQuestionsGet(request, env, origin) {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) return json({ error: "Unauthorized" }, auth.status || 401, origin, env);
  if (!env.STATE_DB) return json({ error: "STATE_DB unavailable" }, 503, origin, env);
  await ensureSchema(env.STATE_DB);
  const status = new URL(request.url).searchParams.get("status") || "";
  const questions = await listAdminQuestions(env.STATE_DB, { status, limit: 100 });
  return json({ ok: true, questions }, 200, origin, env);
}

export async function handleAdminQuestionModerate(request, env, origin) {
  const auth = await verifyAdminAuth(request, env);
  if (!auth.ok) return json({ error: "Unauthorized" }, auth.status || 401, origin, env);
  if (!env.STATE_DB) return json({ error: "STATE_DB unavailable" }, 503, origin, env);

  const body = await readJson(request, "Invalid request payload.");
  const id = String((body && body.id) || "").trim();
  const status = String((body && body.status) || "").trim();
  const answer = stripControlChars(String((body && body.answer) || ""))
    .trim()
    .slice(0, 2000);
  if (!id || (status !== "published" && status !== "rejected")) {
    throw new ClientError("Invalid moderation payload.", 400);
  }
  await ensureSchema(env.STATE_DB);
  const existing = await getProductQuestionById(env.STATE_DB, id);
  if (!existing) throw new ClientError("Question not found.", 404);

  const updated = await moderateProductQuestion(env.STATE_DB, { id, status, answer });
  if (!updated) throw new ClientError("Question could not be updated.", 409);

  let notified = false;
  if (
    status === "published" &&
    answer &&
    existing.askerEmail &&
    !(await isSuppressed(env.STATE_DB, existing.askerEmail))
  ) {
    const siteOrigin = resolveSiteOrigin(env);
    const productUrl = `${siteOrigin}/products/${encodeURIComponent(existing.productId)}.html#pdpQa`;
    const html = renderEmailShell({
      preheader: "Your question on Y'allternative Living has been answered.",
      heading: "Your question is answered",
      bodyHtml:
        emailP(`<strong>Q:</strong> ${escapeHtml(existing.question)}`) +
        emailP(`<strong>A:</strong> ${escapeHtml(answer)}`) +
        renderEmailButton(productUrl, "View on product page")
    });
    const mail = await sendEmail(env, {
      from: FROM_EMAIL,
      to: [existing.askerEmail],
      reply_to: CANONICAL_HELLO_EMAIL,
      subject: "Your Y'allternative Living question has been answered",
      html,
      text: `Q: ${existing.question}\n\nA: ${answer}\n\nView it here: ${productUrl}`
    }).catch(() => ({ ok: false }));
    notified = Boolean(mail && mail.ok);
  }

  return json({ ok: true, id, status, notified }, 200, origin, env);
}

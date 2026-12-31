/**
 * @fileoverview GET & POST /api/reviews/helpfulness -- D1-backed review helpfulness voting.
 *
 * PRIVACY:
 *   Never stores raw IP addresses or personal identifiers. The voter key is a
 *   salted SHA-256 prefix of the client IP (matching workers/routes/safety-report.js).
 *
 * ABUSE CONTROL:
 *   Both GET and POST are rate-limited per IP via RATE_LIMIT_COUNTER (fail-open
 *   if unbound). `reviewId` and optional `productId` are validated against strict
 *   identifier patterns before touching D1.
 */

import { ClientError, clientIp, json, readJson } from "./http.js";
import { sha256Hex } from "../state/crypto.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { ensureSchema } from "../state/migrations.js";

export const REVIEW_HELPFULNESS_GET_LIMIT = { limit: 60, period: 60 };
export const REVIEW_HELPFULNESS_POST_LIMIT = { limit: 30, period: 60 };

const REVIEW_ID_RE = /^[a-z0-9][a-z0-9_-]{1,79}$/i;
const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/i;

/** One-way salted voter handle; the raw IP is never stored in D1. */
export async function hashVoter(env, ip) {
  const salt = (env && env.MAGIC_LINK_SECRET) || "yl-review-vote";
  return (await sha256Hex(`${salt}:${ip}`)).slice(0, 32);
}

/**
 * GET /api/reviews/helpfulness[?productId=<slug>]
 * Returns `{ ok: true, counts: { [reviewId]: number }, voted: string[] }`.
 */
export async function handleReviewHelpfulnessGet(request, env, origin) {
  if (!env || !env.STATE_DB) {
    return json({ error: "Review helpfulness is temporarily unavailable." }, 503, origin, env);
  }
  const ip = clientIp(request);
  const limit = await checkRateLimit(env, `review-helpfulness:get:${ip}`, {
    ...REVIEW_HELPFULNESS_GET_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json({ error: "Too many requests. Please wait a minute." }, 429, origin, env);
  }

  const url = new URL(request.url);
  const rawProductId = String(url.searchParams.get("productId") || "").trim();
  if (rawProductId && !PRODUCT_ID_RE.test(rawProductId)) {
    return json({ error: "Invalid productId." }, 400, origin, env);
  }
  const productId = rawProductId.toLowerCase();

  await ensureSchema(env.STATE_DB);
  const voterHash = await hashVoter(env, ip);

  const stmt = productId
    ? env.STATE_DB.prepare(
        "SELECT review_id, COUNT(*) AS count, MAX(CASE WHEN voter_hash = ? THEN 1 ELSE 0 END) AS voted " +
          "FROM review_votes WHERE product_id = ? GROUP BY review_id"
      ).bind(voterHash, productId)
    : env.STATE_DB.prepare(
        "SELECT review_id, COUNT(*) AS count, MAX(CASE WHEN voter_hash = ? THEN 1 ELSE 0 END) AS voted " +
          "FROM review_votes GROUP BY review_id"
      ).bind(voterHash);

  const res = await stmt.all();
  const rows = (res && res.results) || [];
  const counts = {};
  const voted = [];
  for (const row of rows) {
    if (!row || !row.review_id) continue;
    counts[row.review_id] = Number(row.count) || 0;
    if (Number(row.voted) === 1) voted.push(row.review_id);
  }

  return json({ ok: true, counts, voted }, 200, origin, env);
}

/**
 * POST /api/reviews/helpfulness
 * Body: `{ reviewId: string, productId?: string }`
 * Toggles the voter's helpfulness vote for `reviewId` and returns
 * `{ ok: true, reviewId, voted: boolean, count: number }`.
 */
export async function handleReviewHelpfulnessPost(request, env, origin) {
  if (!env || !env.STATE_DB) {
    return json({ error: "Review helpfulness is temporarily unavailable." }, 503, origin, env);
  }
  const ip = clientIp(request);
  const limit = await checkRateLimit(env, `review-helpfulness:post:${ip}`, {
    ...REVIEW_HELPFULNESS_POST_LIMIT,
    failOpen: true
  });
  if (!limit.success) {
    return json({ error: "Too many votes. Please wait a minute and try again." }, 429, origin, env);
  }

  const body = await readJson(request, "Invalid vote payload.");
  const reviewId = typeof body.reviewId === "string" ? body.reviewId.trim() : "";
  if (!reviewId || !REVIEW_ID_RE.test(reviewId)) {
    throw new ClientError("Invalid reviewId.", 400);
  }
  const rawProductId = typeof body.productId === "string" ? body.productId.trim() : "";
  if (rawProductId && !PRODUCT_ID_RE.test(rawProductId)) {
    throw new ClientError("Invalid productId.", 400);
  }
  const productId = rawProductId.toLowerCase();

  await ensureSchema(env.STATE_DB);
  const voterHash = await hashVoter(env, ip);

  const del = await env.STATE_DB.prepare(
    "DELETE FROM review_votes WHERE review_id = ? AND voter_hash = ?"
  )
    .bind(reviewId, voterHash)
    .run();

  let voted = false;
  if (!del || !del.meta || !del.meta.changes) {
    await env.STATE_DB.prepare(
      "INSERT OR IGNORE INTO review_votes (review_id, product_id, voter_hash, created_at) VALUES (?, ?, ?, ?)"
    )
      .bind(reviewId, productId, voterHash, Date.now())
      .run();
    voted = true;
  }

  const row = await env.STATE_DB.prepare(
    "SELECT COUNT(*) AS count FROM review_votes WHERE review_id = ?"
  )
    .bind(reviewId)
    .first();
  const count = Number(row && row.count) || 0;

  return json({ ok: true, reviewId, voted, count }, 200, origin, env);
}

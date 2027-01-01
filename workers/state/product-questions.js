/**
 * @fileoverview D1 access for moderated product-page Q&A (`product_questions`).
 */

const VALID_STATUSES = new Set(["pending", "published", "rejected"]);
const QA_COLS =
  "id, product_id, asker_name, asker_email, question, answer, status, answered_at, created_at, updated_at";

function rowToQuestion(r, withEmail) {
  const out = {
    id: r.id,
    productId: r.product_id,
    askerName: r.asker_name,
    question: r.question,
    answer: r.answer || "",
    status: r.status,
    answeredAt: r.answered_at || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  if (withEmail === "bool") out.hasEmail = Boolean(r.asker_email);
  else if (withEmail) out.askerEmail = r.asker_email || "";
  return out;
}

export async function createProductQuestion(db, q) {
  const now = q.now ?? Date.now();
  await db
    .prepare(
      `INSERT INTO product_questions (id, product_id, asker_name, asker_email, question, answer, status, answered_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', 'pending', NULL, ?, ?)`
    )
    .bind(
      String(q.id),
      String(q.productId),
      String(q.askerName),
      String(q.askerEmail || ""),
      String(q.question),
      now,
      now
    )
    .run();
  return {
    id: String(q.id),
    productId: String(q.productId),
    askerName: String(q.askerName),
    question: String(q.question),
    status: "pending",
    createdAt: now
  };
}

/** Public listing — intentionally omits `asker_email`. */
export async function listPublishedQuestions(db, productId, limit = 50) {
  const cap = Math.max(1, Math.min(100, Number(limit) || 50));
  const res = await db
    .prepare(
      `SELECT id, product_id, asker_name, question, answer, answered_at, created_at
         FROM product_questions
        WHERE product_id = ? AND status = 'published'
        ORDER BY created_at DESC
        LIMIT ?`
    )
    .bind(String(productId), cap)
    .all();
  return ((res && res.results) || []).map((r) => ({
    id: r.id,
    productId: r.product_id,
    askerName: r.asker_name,
    question: r.question,
    answer: r.answer || "",
    answeredAt: r.answered_at || null,
    createdAt: r.created_at
  }));
}

export async function listAdminQuestions(db, { status = "", limit = 100 } = {}) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 100));
  const s = String(status || "").trim();
  const res = VALID_STATUSES.has(s)
    ? await db
        .prepare(
          `SELECT ${QA_COLS} FROM product_questions WHERE status = ? ORDER BY created_at DESC LIMIT ?`
        )
        .bind(s, cap)
        .all()
    : await db
        .prepare(
          `SELECT ${QA_COLS} FROM product_questions ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'published' THEN 1 ELSE 2 END, created_at DESC LIMIT ?`
        )
        .bind(cap)
        .all();
  return ((res && res.results) || []).map((r) => rowToQuestion(r, "bool"));
}

export async function getProductQuestionById(db, id) {
  const row = await db
    .prepare(`SELECT ${QA_COLS} FROM product_questions WHERE id = ? LIMIT 1`)
    .bind(String(id))
    .first();
  return row ? rowToQuestion(row, true) : null;
}

export async function moderateProductQuestion(db, { id, status, answer = "", now = Date.now() }) {
  if (!VALID_STATUSES.has(status)) throw new Error("Invalid question status");
  const trimmed = String(answer || "").trim();
  const answeredAt = status === "published" && trimmed ? now : null;
  const res = await db
    .prepare(
      `UPDATE product_questions
          SET status = ?, answer = ?, answered_at = COALESCE(?, answered_at), updated_at = ?
        WHERE id = ?`
    )
    .bind(status, trimmed, answeredAt, now, String(id))
    .run();
  return Boolean(res && res.meta && res.meta.changes > 0);
}

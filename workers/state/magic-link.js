/**
 * @fileoverview Stateless, single-use magic-link tokens (HMAC-SHA-256, WebCrypto).
 *
 * WHY
 * Two audit findings need "prove you own this email" without a password
 * database: C-1 (points may only be spent by the customer who earned them) and
 * H-6 (order status must not hand an order to anyone who types the session id).
 * A signed token emailed to the address is the cheapest honest answer.
 *
 * DESIGN
 * The token carries its own claims and is verified by recomputing the HMAC --
 * no storage read is needed to verify, so the hot path costs zero D1 queries.
 * Storage is used for exactly one thing: burning the token so it works once
 * (`burnToken`). That single INSERT OR IGNORE is the whole state footprint.
 *
 *   token := "v1." + base64url(JSON payload) + "." + base64url(HMAC-SHA-256)
 *   payload := { e: email, p: purpose, iat: seconds, exp: seconds, jti: id }
 *   -- or, for a link that must carry no PII at all (the order-history link),
 *   payload := { s: subject, p: purpose, iat, exp, jti } where `subject` is an
 *   opaque id the caller derives (a SHA-256 of the address). verifyToken
 *   hands back whichever claim the token carries.
 *
 * The signature covers "v1.<payload>", so neither the version nor any claim can
 * be edited without invalidating it. Comparison is constant-time: a byte-by-byte
 * early return would leak the correct signature one byte at a time to an
 * attacker who can measure response latency.
 *
 * `purpose` binds a token to one use (e.g., "points", "orders", "bday-MM-DD").
 * A token minted for one flow cannot be replayed for another.
 *
 * The secret is a Worker Secret (MAGIC_LINK_SECRET), never a var, never in
 * wrangler.toml. Rotating it invalidates every outstanding link, which is the
 * intended emergency behaviour.
 */

import {
  MIN_SECRET_LENGTH,
  bytesToBase64Url,
  bytesToHex,
  hexToBytes,
  hmacSha256,
  isUsableSecret,
  timingSafeEqualBytes
} from "./crypto.js";

const PREFIX = "v1";
const MAGIC_LINK_SECRET_ERROR = `magic-link: secret must be a string of at least ${MIN_SECRET_LENGTH} characters.`;
const DEFAULT_TTL_SECONDS = 15 * 60;
/**
 * Default ceiling on a token's life. Deliberately short: an order-history or
 * points link that works for a day is plenty, and a stolen one stops working.
 */
const MAX_TTL_SECONDS = 24 * 60 * 60;
/**
 * A caller may raise its OWN ceiling up to this, and must say so explicitly
 * (`maxTtlSeconds`). The retention emails do -- a "check your points" link at
 * the foot of a day-4 usage-guide email has to still work when someone digs
 * the email out three weeks later, and a balance read is not a money-moving
 * operation. Nothing on the money path passes it, so other links keep their
 * 24h cap.
 */
const ABSOLUTE_MAX_TTL_SECONDS = 180 * 24 * 60 * 60;
const MAX_TOKEN_LENGTH = 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function randomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Mints a token. The caller emails the link; nothing is stored at this point, so
 * minting is free and an unused token simply expires.
 *
 * @param {string} secret env.MAGIC_LINK_SECRET
 * @param {{email?: string, subject?: string, purpose: string, ttlSeconds?: number,
 *   maxTtlSeconds?: number, now?: number}} claims `maxTtlSeconds` raises this
 *   call's own ceiling above the 24h default, up to 180 days. Exactly one of
 *   `email` or `subject` (an opaque hex id, 16..160 chars; see sealSubject)
 *   is required.
 * @returns {Promise<{token: string, tokenId: string, expiresAt: number,
 *   email?: string, subject?: string}>}
 *   `expiresAt` is epoch SECONDS, matching the `exp` claim.
 */
export async function signToken(secret, claims) {
  const params = claims || {};
  const hasSubject = typeof params.subject === "string" && params.subject.length > 0;
  if (hasSubject) {
    if (params.email !== undefined) {
      throw new TypeError("magic-link: pass email or subject, not both.");
    }
    if (!/^[a-f0-9]{16,160}$/.test(params.subject)) {
      throw new TypeError("magic-link: subject must be a hex id of 16 to 160 characters.");
    }
  } else if (typeof params.email !== "string" || !params.email.includes("@")) {
    throw new TypeError("magic-link: email is required.");
  }
  if (typeof params.purpose !== "string" || !/^[a-z0-9_-]{3,32}$/.test(params.purpose)) {
    throw new TypeError("magic-link: purpose must be a short lowercase slug.");
  }
  const ceiling = Math.min(
    Math.max(Number(params.maxTtlSeconds) || MAX_TTL_SECONDS, 60),
    ABSOLUTE_MAX_TTL_SECONDS
  );
  const ttl = Math.min(Math.max(Number(params.ttlSeconds) || DEFAULT_TTL_SECONDS, 60), ceiling);
  const nowSeconds = Math.floor((params.now || Date.now()) / 1000);
  const email = hasSubject ? undefined : params.email.trim().toLowerCase();
  const scope =
    typeof params.scope === "string" && params.scope.trim()
      ? params.scope.trim().slice(0, 255)
      : undefined;
  const payload = {
    ...(hasSubject ? { s: params.subject } : { e: email }),
    p: params.purpose,
    ...(scope ? { sc: scope } : {}),
    iat: nowSeconds,
    exp: nowSeconds + ttl,
    jti: randomId()
  };
  const body = `${PREFIX}.${bytesToBase64Url(encoder.encode(JSON.stringify(payload)))}`;
  const signature = await hmacSha256(secret, body, MAGIC_LINK_SECRET_ERROR);
  return {
    token: `${body}.${bytesToBase64Url(signature)}`,
    tokenId: payload.jti,
    expiresAt: payload.exp,
    ...(hasSubject ? { subject: params.subject } : { email }),
    ...(scope ? { scope } : {})
  };
}

/**
 * Verifies signature, structure and expiry. Never throws on bad input -- a
 * malformed token is a normal event on a public endpoint.
 *
 * @param {string} secret
 * @param {string} token
 * @param {{purpose?: string, now?: number}} [options] `purpose` additionally
 *   requires the token to have been minted for that purpose.
 * @returns {Promise<{valid: boolean, reason?: string, email?: string,
 *   subject?: string, purpose?: string, tokenId?: string, expiresAt?: number}>}
 *   `email` is set for a token minted with one, `subject` for a token minted
 *   with an opaque subject; never both.
 */
export async function verifyToken(secret, token, options = {}) {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return { valid: false, reason: "malformed" };
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return { valid: false, reason: "malformed" };

  let expected;
  let provided;
  try {
    expected = await hmacSha256(secret, `${parts[0]}.${parts[1]}`, MAGIC_LINK_SECRET_ERROR);
    provided = base64UrlToBytes(parts[2]);
  } catch {
    return { valid: false, reason: "malformed" };
  }
  if (!timingSafeEqualBytes(expected, provided)) return { valid: false, reason: "bad_signature" };

  let payload;
  try {
    payload = JSON.parse(decoder.decode(base64UrlToBytes(parts[1])));
  } catch {
    return { valid: false, reason: "malformed" };
  }
  if (!payload || typeof payload.exp !== "number") return { valid: false, reason: "malformed" };
  const hasEmail = typeof payload.e === "string";
  const hasSubject = typeof payload.s === "string" && /^[a-f0-9]{16,160}$/.test(payload.s);
  if (hasEmail === hasSubject) return { valid: false, reason: "malformed" };

  const nowSeconds = Math.floor((options.now || Date.now()) / 1000);
  if (payload.exp <= nowSeconds) return { valid: false, reason: "expired" };
  if (options.purpose && payload.p !== options.purpose) {
    return { valid: false, reason: "wrong_purpose" };
  }
  return {
    valid: true,
    ...(hasEmail ? { email: payload.e } : { subject: payload.s }),
    purpose: payload.p,
    ...(typeof payload.sc === "string" && payload.sc.length > 0 ? { scope: payload.sc } : {}),
    tokenId: payload.jti,
    expiresAt: payload.exp
  };
}

/* ---------------------------------------------------------------- sealing */

/**
 * A subject the token can carry without giving anything away. A bare
 * SHA-256 of an address is still that address to anyone with a list of
 * likely addresses to hash (mail-provider logs, a proxy, a shared screenshot
 * of the URL), so the order-history link carries the hash ENCRYPTED instead:
 * AES-256-GCM under a key derived from the signing secret, a fresh IV per
 * call, hex-encoded so it satisfies the subject rule above. Only this Worker
 * can open it, and two links for one address never look alike.
 *
 * @param {string} secret env.MAGIC_LINK_SECRET
 * @param {string} hexId the value to hide -- a 16..64 char hex id
 * @returns {Promise<string>} hex: 12-byte IV, then ciphertext + tag (120
 *   characters for a SHA-256)
 */
export async function sealSubject(secret, hexId) {
  if (typeof hexId !== "string" || !/^([a-f0-9]{2}){8,32}$/.test(hexId)) {
    throw new TypeError("magic-link: sealSubject needs a hex id of 16 to 64 characters.");
  }
  const key = await sealingKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  // The id's BYTES are sealed, not its hex text: a 64-char hash is 32 bytes,
  // so the result is 12 + 32 + 16 = 60 bytes -- 120 hex characters.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, hexToBytes(hexId))
  );
  return bytesToHex(iv) + bytesToHex(sealed);
}

/**
 * The inverse of sealSubject. Never throws on bad input: a tampered, truncated
 * or foreign-secret subject opens to null, and the caller answers exactly as
 * it would for a bad signature.
 *
 * @returns {Promise<string|null>}
 */
export async function openSubject(secret, sealed) {
  // 12-byte IV + 8..32 id bytes + 16-byte tag, as hex: 72..120 characters.
  if (typeof sealed !== "string" || !/^[a-f0-9]{72,120}$/.test(sealed)) return null;
  try {
    const key = await sealingKey(secret);
    const bytes = hexToBytes(sealed);
    if (!bytes) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      key,
      bytes.slice(12)
    );
    const hexId = bytesToHex(new Uint8Array(plain));
    return /^[a-f0-9]{16,64}$/.test(hexId) ? hexId : null;
  } catch {
    return null;
  }
}

async function sealingKey(secret, domain = "subject-seal") {
  if (!isUsableSecret(secret)) {
    throw new TypeError(`magic-link: secret must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  // A key of its own, derived from the signing secret: the same secret never
  // does two jobs directly, and rotating it rotates both.
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(`${secret}\u0000${domain}`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Encrypts a short UTF-8 string under an AES-256-GCM key domain-separated from
 * `MAGIC_LINK_SECRET`, returning base64url(iv || ciphertext+tag). Used to hide
 * sensitive identifiers (such as Stripe session IDs inside gift-receipt links)
 * from URLs, logs, and browser history.
 *
 * @param {string} secret env.MAGIC_LINK_SECRET
 * @param {string} plaintext UTF-8 text (1..512 chars)
 * @param {string} [domain] key-derivation domain
 * @param {string} [aad] optional additional authenticated data
 * @returns {Promise<string>}
 */
export async function sealText(secret, plaintext, domain = "text-seal", aad = "") {
  if (typeof plaintext !== "string" || plaintext.length === 0 || plaintext.length > 512) {
    throw new TypeError("magic-link: sealText needs a non-empty string up to 512 characters.");
  }
  const key = await sealingKey(secret, domain);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const params = aad
    ? { name: "AES-GCM", iv, additionalData: encoder.encode(String(aad)) }
    : { name: "AES-GCM", iv };
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(params, key, encoder.encode(plaintext))
  );
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv, 0);
  combined.set(cipher, iv.length);
  return bytesToBase64Url(combined);
}

/**
 * The inverse of sealText. Never throws on bad, tampered, or foreign input.
 *
 * @param {string} secret env.MAGIC_LINK_SECRET
 * @param {string} sealed base64url(iv || ciphertext+tag)
 * @param {string} [domain] key-derivation domain
 * @param {string} [aad] optional additional authenticated data
 * @returns {Promise<string|null>}
 */
export async function openText(secret, sealed, domain = "text-seal", aad = "") {
  if (typeof sealed !== "string" || sealed.length < 32 || sealed.length > 1024) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
  try {
    const key = await sealingKey(secret, domain);
    const bytes = base64UrlToBytes(sealed);
    if (bytes.length < 29) return null; // 12-byte IV + >=1 byte plaintext + 16-byte tag
    const params = aad
      ? { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(String(aad)) }
      : { name: "AES-GCM", iv: bytes.slice(0, 12) };
    const plain = await crypto.subtle.decrypt(params, key, bytes.slice(12));
    return decoder.decode(plain);
  } catch {
    return null;
  }
}

/**
 * Makes a verified token single-use. Call AFTER verifyToken and BEFORE acting on
 * it; act only when this returns true.
 *
 * @param {object} db D1 binding
 * @param {string} tokenId the `tokenId` from verifyToken
 * @param {number} expiresAt epoch seconds, so the sweeper can drop the row later
 * @returns {Promise<boolean>} true for the first use, false for every replay
 */
export async function burnToken(db, tokenId, expiresAt, now = Date.now()) {
  if (typeof tokenId !== "string" || !/^[a-f0-9]{8,64}$/.test(tokenId)) return false;
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO burned_tokens (token_id, expires_at, burned_at) VALUES (?, ?, ?)`
    )
    .bind(tokenId, Number(expiresAt) || 0, now)
    .run();
  return (res && res.meta && res.meta.changes) === 1;
}

/**
 * Cron housekeeping: a burned token only has to stay burned until it would have
 * expired anyway.
 *
 * @returns {Promise<number>} rows deleted
 */
export async function sweepBurnedTokens(db, now = Date.now()) {
  const res = await db
    .prepare("DELETE FROM burned_tokens WHERE expires_at < ?")
    .bind(Math.floor(now / 1000))
    .run();
  return (res && res.meta && res.meta.changes) || 0;
}

/**
 * @fileoverview Shared WebCrypto signing, constant-time comparison, and
 * encoding primitives for Cloudflare Worker modules.
 *
 * Zero dependencies, no D1 or Durable Object bindings, and no domain-specific
 * token formats so every Worker route and state module can share one audited
 * implementation.
 */

const encoder = new TextEncoder();

/** Minimum length every HMAC signing secret on this Worker enforces. */
export const MIN_SECRET_LENGTH = 16;

/**
 * Returns true when `secret` is a string meeting the minimum length floor.
 *
 * @param {unknown} secret
 * @returns {boolean}
 */
export function isUsableSecret(secret) {
  return typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;
}

/**
 * Computes a lowercase hex-encoded SHA-256 digest using WebCrypto.
 *
 * @param {string|Uint8Array} value
 * @returns {Promise<string>}
 */
export async function sha256Hex(value) {
  const data = value instanceof Uint8Array ? value : encoder.encode(String(value ?? ""));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Imports a raw HMAC-SHA-256 CryptoKey for the requested usages.
 * Does not enforce `MIN_SECRET_LENGTH` so callers with legacy or external
 * webhook secrets preserve their existing validation semantics.
 *
 * @param {string|Uint8Array} secret
 * @param {KeyUsage[]} [usages=["sign"]]
 * @returns {Promise<CryptoKey>}
 */
export async function importHmacKey(secret, usages = ["sign"]) {
  const raw = secret instanceof Uint8Array ? secret : encoder.encode(String(secret ?? ""));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, usages);
}

/**
 * Computes an HMAC-SHA-256 digest using WebCrypto after enforcing the
 * minimum secret length floor.
 *
 * @param {string} secret
 * @param {string|Uint8Array} message
 * @param {string} [errorMessage] Optional caller-specific TypeError message.
 * @returns {Promise<Uint8Array>}
 */
export async function hmacSha256(secret, message, errorMessage) {
  if (!isUsableSecret(secret)) {
    throw new TypeError(
      errorMessage || `crypto: secret must be a string of at least ${MIN_SECRET_LENGTH} characters.`
    );
  }
  const key = await importHmacKey(secret, ["sign"]);
  const data = message instanceof Uint8Array ? message : encoder.encode(message);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

/**
 * Verifies an HMAC-SHA-256 signature using WebCrypto's constant-time verify.
 * Accepts either a pre-imported `CryptoKey` (e.g. from `importHmacKey`) or a
 * raw string/`Uint8Array` secret.
 *
 * @param {CryptoKey|string|Uint8Array} keyOrSecret
 * @param {Uint8Array} signature
 * @param {string|Uint8Array} message
 * @returns {Promise<boolean>}
 */
export async function hmacVerify(keyOrSecret, signature, message) {
  if (!(signature instanceof Uint8Array)) return false;
  const key =
    typeof keyOrSecret === "string" || keyOrSecret instanceof Uint8Array
      ? await importHmacKey(keyOrSecret, ["verify"])
      : keyOrSecret;
  const data = message instanceof Uint8Array ? message : encoder.encode(String(message ?? ""));
  return crypto.subtle.verify("HMAC", key, signature, data);
}

/**
 * Constant-time comparison for two strings.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Constant-time comparison for two byte arrays.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Encodes bytes as unpadded URL-safe Base64 (RFC 4648 section 5).
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Encodes bytes as lowercase hexadecimal.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Decodes a non-empty, even-length hexadecimal string into bytes.
 * Returns null for any invalid input.
 *
 * @param {unknown} hex
 * @returns {Uint8Array|null}
 */
export function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

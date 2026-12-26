/**
 * @fileoverview Shared photo upload validation, magic-byte inspection,
 * multipart entry filtering, and base64 attachment encoding for Worker routes.
 *
 * Used by POST /api/orders/claims (`workers/routes/claims.js`) and
 * POST /api/review (`workers/routes/contact.js`).
 */

import { ClientError } from "./http.js";

export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTO_REQUEST_BYTES = 11 * 1024 * 1024;
export const MAX_TEXT_FORM_BYTES = 64 * 1024;

export const ALLOWED_PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp"];

export const PHOTO_MIME_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

/**
 * Inspects file magic bytes to verify JPEG, PNG, or WebP headers.
 *
 * @param {Uint8Array} bytes
 * @returns {"image/jpeg"|"image/png"|"image/webp"|null}
 */
export function detectImageMime(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Chunked Uint8Array -> base64 conversion safe for multi-megabyte buffers. */
export function bytesToBase64(bytes) {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

/**
 * Rejects requests whose declared Content-Length exceeds the photo upload cap.
 *
 * @param {Request} request
 * @param {number} [maxBytes=MAX_PHOTO_REQUEST_BYTES]
 */
export function assertPhotoRequestSize(request, maxBytes = MAX_PHOTO_REQUEST_BYTES) {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new ClientError(
      "Uploaded photos exceed the 10 MB total size limit. Please upload smaller photos.",
      413
    );
  }
}

/**
 * Buffers a Request body up to `maxBytes` via stream reader so chunked or
 * Content-Length-omitted requests cannot exhaust Worker isolate memory.
 *
 * @param {Request} request
 * @param {number} maxBytes
 * @param {string} [tooLargeMessage]
 * @returns {Promise<Response>}
 */
export async function readBoundedRequest(request, maxBytes, tooLargeMessage) {
  const message =
    tooLargeMessage ||
    "Uploaded photos exceed the 10 MB total size limit. Please upload smaller photos.";
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new ClientError(message, 413);
  }
  const ct = request.headers.get("Content-Type");
  const headers = ct ? { "Content-Type": ct } : undefined;
  if (!request.body || typeof request.body.getReader !== "function") {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ClientError(message, 413);
    return new Response(buf, { headers });
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* ignore cancel errors */
      }
      throw new ClientError(message, 413);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(merged, { headers });
}

/**
 * Returns true when a FormData entry is a non-empty photo file upload.
 * Empty unselected file inputs (`size === 0` and no `name`) are ignored.
 *
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPhotoFormEntry(key, value) {
  if (!value || typeof value === "string" || typeof value.arrayBuffer !== "function") {
    return false;
  }
  if (
    typeof key !== "string" ||
    (key !== "photos" && key !== "photo" && !key.startsWith("photo"))
  ) {
    return false;
  }
  return value.size > 0 || Boolean(value.name);
}

/**
 * Validates uploaded files against MIME type, per-file and total size limits,
 * and magic bytes, returning Resend-ready base64 attachments.
 *
 * @param {Array<File>} files
 * @param {string} [filenamePrefix="photo"]
 * @returns {Promise<Array<{filename: string, content: string, content_type: string}>>}
 */
export async function encodeValidatedPhotos(files, filenamePrefix = "photo") {
  const list = Array.isArray(files) ? files : [];
  let totalBytes = 0;
  const attachments = [];

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const declaredMime = String(file.type || "")
      .trim()
      .toLowerCase();
    if (!ALLOWED_PHOTO_MIMES.includes(declaredMime)) {
      throw new ClientError("Photos must be JPEG, PNG, or WebP images.", 400);
    }
    if (typeof file.size === "number" && file.size > MAX_PHOTO_BYTES) {
      throw new ClientError("Each photo must be 4 MB or smaller.", 413);
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.length === 0) {
      throw new ClientError("One of the uploaded photos is empty.", 400);
    }
    if (bytes.length > MAX_PHOTO_BYTES) {
      throw new ClientError("Each photo must be 4 MB or smaller.", 413);
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_PHOTO_BYTES) {
      throw new ClientError("Total photo size must be 10 MB or smaller.", 413);
    }
    const detectedMime = detectImageMime(bytes);
    if (!detectedMime || detectedMime !== declaredMime) {
      throw new ClientError(
        "Photo file contents did not match a valid JPEG, PNG, or WebP image.",
        400
      );
    }
    const ext = PHOTO_MIME_EXTENSIONS[detectedMime] || "jpg";
    attachments.push({
      filename: `${filenamePrefix}-${i + 1}.${ext}`,
      content: bytesToBase64(bytes),
      content_type: detectedMime
    });
  }

  return attachments;
}

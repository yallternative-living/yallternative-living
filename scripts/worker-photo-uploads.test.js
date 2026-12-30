/**
 * @fileoverview Unit tests for workers/routes/photo-uploads.js helpers.
 *
 * Covers magic-byte detection, chunked base64 encoding across the 0x8000 slice
 * boundary, bounded stream reading with spoofed Content-Length / reader.cancel(),
 * FormData entry filtering, and photo validation/encoding guards.
 *
 * Run: node scripts/worker-photo-uploads.test.js
 */

let passed = 0;
let failed = 0;

function eq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ✗ ${label}\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`
    );
  }
}

async function expectClientError(fn, expectedStatus, label, expectedMessage) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  const { ClientError } = await import("../workers/routes/http.js");
  eq(caught instanceof ClientError, true, `${label}: throws ClientError`);
  eq(caught && caught.status, expectedStatus, `${label}: status is ${expectedStatus}`);
  if (expectedMessage !== undefined) {
    eq(caught && caught.message, expectedMessage, `${label}: message matches`);
  }
  return caught;
}

function makeJpegBytes(length = 16) {
  const bytes = new Uint8Array(length);
  if (length >= 1) bytes[0] = 0xff;
  if (length >= 2) bytes[1] = 0xd8;
  if (length >= 3) bytes[2] = 0xff;
  if (length >= 4) bytes[3] = 0xe0;
  return bytes;
}

function makePngBytes(length = 16) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const bytes = new Uint8Array(length);
  for (let i = 0; i < Math.min(length, sig.length); i++) {
    bytes[i] = sig[i];
  }
  return bytes;
}

function makeWebpBytes(length = 16, subtype = "WEBP") {
  const bytes = new Uint8Array(length);
  const riff = [0x52, 0x49, 0x46, 0x46];
  for (let i = 0; i < Math.min(length, 4); i++) {
    bytes[i] = riff[i];
  }
  for (let i = 0; i < subtype.length && i + 8 < length; i++) {
    bytes[i + 8] = subtype.charCodeAt(i);
  }
  return bytes;
}

function makeMockFile(bytes, type, options = {}) {
  const hasExplicitSize = Object.hasOwn(options, "size");
  let arrayBufferCalls = 0;
  const file = {
    name: options.name !== undefined ? options.name : "upload.jpg",
    type,
    size: hasExplicitSize ? options.size : bytes.byteLength,
    async arrayBuffer() {
      arrayBufferCalls++;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    getArrayBufferCalls() {
      return arrayBufferCalls;
    }
  };
  return file;
}

async function runWorkerPhotoUploadsTests() {
  const {
    MAX_PHOTO_BYTES,
    MAX_TOTAL_PHOTO_BYTES,
    detectImageMime,
    bytesToBase64,
    readBoundedRequest,
    isPhotoFormEntry,
    encodeValidatedPhotos
  } = await import("../workers/routes/photo-uploads.js");

  // ---------------------------------------------------------------------------
  // 1. detectImageMime
  // ---------------------------------------------------------------------------
  eq(detectImageMime(makeJpegBytes(16)), "image/jpeg", "detectImageMime identifies JPEG");
  eq(detectImageMime(makePngBytes(16)), "image/png", "detectImageMime identifies PNG");
  eq(detectImageMime(makeWebpBytes(16)), "image/webp", "detectImageMime identifies WebP");

  eq(
    detectImageMime(makeJpegBytes(12)),
    "image/jpeg",
    "detectImageMime accepts exact 12-byte JPEG header"
  );
  eq(
    detectImageMime(makePngBytes(12)),
    "image/png",
    "detectImageMime accepts exact 12-byte PNG header"
  );
  eq(
    detectImageMime(makeWebpBytes(12)),
    "image/webp",
    "detectImageMime accepts exact 12-byte WebP header"
  );

  // Truncated headers under 12 bytes
  eq(detectImageMime(new Uint8Array(0)), null, "detectImageMime rejects empty Uint8Array");
  eq(detectImageMime(makeJpegBytes(3)), null, "detectImageMime rejects 3-byte truncated JPEG");
  eq(detectImageMime(makeJpegBytes(11)), null, "detectImageMime rejects 11-byte truncated JPEG");
  eq(detectImageMime(makePngBytes(8)), null, "detectImageMime rejects 8-byte truncated PNG");
  eq(detectImageMime(makeWebpBytes(11)), null, "detectImageMime rejects 11-byte truncated WebP");

  // Non-WebP RIFF containers and non-image magic bytes
  eq(
    detectImageMime(makeWebpBytes(16, "WAVE")),
    null,
    "detectImageMime rejects RIFF WAVE container"
  );
  eq(
    detectImageMime(makeWebpBytes(16, "AVI ")),
    null,
    "detectImageMime rejects RIFF AVI container"
  );
  eq(
    detectImageMime(new TextEncoder().encode("%PDF-1.7\n1 0 obj")),
    null,
    "detectImageMime rejects PDF bytes"
  );
  eq(
    detectImageMime(new TextEncoder().encode("GIF89a0000000000")),
    null,
    "detectImageMime rejects GIF bytes"
  );
  eq(detectImageMime(new Uint8Array(16)), null, "detectImageMime rejects all-zero bytes");

  // Non-Uint8Array inputs
  eq(detectImageMime(null), null, "detectImageMime rejects null");
  eq(detectImageMime(undefined), null, "detectImageMime rejects undefined");
  eq(
    detectImageMime(Array.from(makeJpegBytes(16))),
    null,
    "detectImageMime rejects plain Array of JPEG bytes"
  );
  eq(detectImageMime(makeJpegBytes(16).buffer), null, "detectImageMime rejects raw ArrayBuffer");
  eq(detectImageMime("image/jpeg"), null, "detectImageMime rejects string");
  eq(detectImageMime({ length: 16 }), null, "detectImageMime rejects plain object");

  // ---------------------------------------------------------------------------
  // 2. bytesToBase64
  // ---------------------------------------------------------------------------
  eq(
    bytesToBase64(new Uint8Array(0)),
    "",
    "bytesToBase64 encodes empty Uint8Array as empty string"
  );

  const smallAscii = new TextEncoder().encode("Hello, Y'allternative!");
  eq(
    bytesToBase64(smallAscii),
    Buffer.from(smallAscii).toString("base64"),
    "bytesToBase64 matches Buffer base64 for small ASCII payload"
  );

  const allByteValues = new Uint8Array(256);
  for (let i = 0; i < 256; i++) allByteValues[i] = i;
  eq(
    bytesToBase64(allByteValues),
    Buffer.from(allByteValues).toString("base64"),
    "bytesToBase64 handles full 0x00-0xFF byte range"
  );

  for (const size of [0x8000 - 1, 0x8000, 0x8000 + 1, 0x8000 * 2 + 137]) {
    const payload = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      payload[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = bytesToBase64(payload);
    eq(
      encoded,
      Buffer.from(payload).toString("base64"),
      `bytesToBase64 accurately encodes ${size}-byte payload across 0x8000 boundary`
    );
  }

  // ---------------------------------------------------------------------------
  // 3. readBoundedRequest
  // ---------------------------------------------------------------------------

  // Spoofed small Content-Length with ReadableStream overflow -> reader.cancel() + 413
  {
    let cancelCalled = false;
    let pullCount = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pullCount++;
        if (pullCount <= 5) {
          controller.enqueue(new Uint8Array(10).fill(0x41));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelCalled = true;
      }
    });
    const req = {
      headers: new Headers({
        "Content-Length": "10",
        "Content-Type": "application/octet-stream"
      }),
      body: stream
    };
    await expectClientError(
      () => readBoundedRequest(req, 25),
      413,
      "readBoundedRequest rejects spoofed small Content-Length when stream exceeds maxBytes",
      "Uploaded photos exceed the 10 MB total size limit. Please upload smaller photos."
    );
    eq(cancelCalled, true, "readBoundedRequest invokes reader.cancel() on stream overflow");
    eq(
      pullCount <= 4,
      true,
      "readBoundedRequest stops pulling chunks once streamed bytes exceed maxBytes"
    );
  }

  // reader.cancel() throwing an error during overflow is swallowed and 413 is still thrown
  {
    let cancelAttempted = false;
    let reads = 0;
    const req = {
      headers: new Headers({ "Content-Length": "4" }),
      body: {
        getReader() {
          return {
            async read() {
              reads++;
              return { done: false, value: new Uint8Array(10) };
            },
            async cancel() {
              cancelAttempted = true;
              throw new Error("cancel failed");
            }
          };
        }
      }
    };
    await expectClientError(
      () => readBoundedRequest(req, 8, "Custom stream too large."),
      413,
      "readBoundedRequest ignores reader.cancel() error and throws 413",
      "Custom stream too large."
    );
    eq(cancelAttempted, true, "readBoundedRequest attempted reader.cancel() before ignoring error");
    eq(reads, 1, "readBoundedRequest stopped reading immediately after overflowing chunk");
  }

  // Exact maxBytes vs maxBytes + 1 via Content-Length and via stream
  {
    const exactBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const exactReq = new Request("https://example.test/api/upload", {
      method: "POST",
      headers: {
        "Content-Length": String(exactBytes.byteLength),
        "Content-Type": "application/octet-stream"
      },
      body: exactBytes
    });
    const res = await readBoundedRequest(exactReq, exactBytes.byteLength);
    const out = new Uint8Array(await res.arrayBuffer());
    eq(
      Array.from(out),
      Array.from(exactBytes),
      "readBoundedRequest accepts body at exact maxBytes limit"
    );
    eq(
      res.headers.get("Content-Type"),
      "application/octet-stream",
      "readBoundedRequest preserves Content-Type header"
    );
  }

  {
    let bodyTouched = false;
    const headerOverflowReq = {
      headers: new Headers({ "Content-Length": "17" }),
      body: {
        getReader() {
          bodyTouched = true;
          throw new Error("should not read body");
        }
      }
    };
    await expectClientError(
      () => readBoundedRequest(headerOverflowReq, 16, "Header too large."),
      413,
      "readBoundedRequest rejects Content-Length === maxBytes + 1 before reading stream",
      "Header too large."
    );
    eq(
      bodyTouched,
      false,
      "readBoundedRequest does not touch stream when Content-Length > maxBytes"
    );
  }

  {
    const overStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8).fill(1));
        controller.enqueue(new Uint8Array(9).fill(2));
        controller.close();
      }
    });
    const overReq = {
      headers: new Headers(),
      body: overStream
    };
    await expectClientError(
      () => readBoundedRequest(overReq, 16),
      413,
      "readBoundedRequest rejects stream of maxBytes + 1 bytes"
    );
  }

  // Malformed, NaN, and negative Content-Length headers fall through to stream reading
  for (const badHeader of ["not-a-number", "NaN", "-50", ""]) {
    const okReq = new Request("https://example.test/api/upload", {
      method: "POST",
      headers: { "Content-Length": badHeader },
      body: new Uint8Array([10, 20, 30])
    });
    const okRes = await readBoundedRequest(okReq, 10);
    const okBytes = new Uint8Array(await okRes.arrayBuffer());
    eq(
      Array.from(okBytes),
      [10, 20, 30],
      `readBoundedRequest falls through to stream for Content-Length="${badHeader}" within limit`
    );

    const overflowReq = {
      headers: new Headers({ "Content-Length": badHeader }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(11));
          controller.close();
        }
      })
    };
    await expectClientError(
      () => readBoundedRequest(overflowReq, 10),
      413,
      `readBoundedRequest enforces stream limit for Content-Length="${badHeader}"`
    );
  }

  // Multi-chunk assembly with empty and null/undefined chunks + Content-Type omission
  {
    const seq = [
      { done: false, value: new Uint8Array([1, 2]) },
      { done: false, value: null },
      { done: false, value: new Uint8Array(0) },
      { done: false, value: undefined },
      { done: false, value: new Uint8Array([3, 4, 5]) },
      { done: false, value: new Uint8Array([6]) },
      { done: true, value: undefined }
    ];
    let idx = 0;
    const mockReq = {
      headers: new Headers(),
      body: {
        getReader() {
          return {
            async read() {
              return seq[idx++];
            },
            async cancel() {}
          };
        }
      }
    };
    const res = await readBoundedRequest(mockReq, 6);
    const merged = new Uint8Array(await res.arrayBuffer());
    eq(
      Array.from(merged),
      [1, 2, 3, 4, 5, 6],
      "readBoundedRequest assembles multi-chunk stream while skipping empty and null chunks"
    );
    eq(
      res.headers.get("Content-Type"),
      null,
      "readBoundedRequest omits Content-Type when request has none"
    );
  }

  // Non-stream arrayBuffer fallback (body: null or body without getReader)
  {
    const fallbackBytes = new Uint8Array([9, 8, 7, 6]);
    const fallbackReq = {
      headers: new Headers({ "Content-Type": "multipart/form-data; boundary=test123" }),
      body: null,
      async arrayBuffer() {
        return fallbackBytes.buffer.slice(0);
      }
    };
    const res = await readBoundedRequest(fallbackReq, 4);
    const out = new Uint8Array(await res.arrayBuffer());
    eq(
      Array.from(out),
      [9, 8, 7, 6],
      "readBoundedRequest uses arrayBuffer fallback when body is null and <= maxBytes"
    );
    eq(
      res.headers.get("Content-Type"),
      "multipart/form-data; boundary=test123",
      "readBoundedRequest preserves Content-Type on arrayBuffer fallback"
    );

    const noReaderOverflowReq = {
      headers: new Headers(),
      body: {},
      async arrayBuffer() {
        return new Uint8Array(5).buffer;
      }
    };
    await expectClientError(
      () => readBoundedRequest(noReaderOverflowReq, 4, "Fallback too large."),
      413,
      "readBoundedRequest rejects arrayBuffer fallback when byteLength > maxBytes",
      "Fallback too large."
    );
  }

  // ---------------------------------------------------------------------------
  // 4. isPhotoFormEntry
  // ---------------------------------------------------------------------------
  const emptyUnselected = makeMockFile(new Uint8Array(0), "", { name: "", size: 0 });
  const namedZeroByte = makeMockFile(new Uint8Array(0), "image/jpeg", {
    name: "empty.jpg",
    size: 0
  });
  const unnamedNonEmpty = makeMockFile(makeJpegBytes(16), "image/jpeg", { name: "", size: 16 });
  const normalPhoto = makeMockFile(makeJpegBytes(16), "image/jpeg", {
    name: "photo.jpg",
    size: 16
  });

  eq(
    isPhotoFormEntry("photo", emptyUnselected),
    false,
    "isPhotoFormEntry ignores unselected empty file input (size 0, empty name)"
  );
  eq(
    isPhotoFormEntry("photo", namedZeroByte),
    true,
    "isPhotoFormEntry accepts named 0-byte file so encodeValidatedPhotos can reject it"
  );
  eq(
    isPhotoFormEntry("photo", unnamedNonEmpty),
    true,
    "isPhotoFormEntry accepts non-empty unnamed file"
  );
  eq(isPhotoFormEntry("photo", normalPhoto), true, "isPhotoFormEntry accepts key 'photo'");
  eq(isPhotoFormEntry("photos", normalPhoto), true, "isPhotoFormEntry accepts key 'photos'");
  eq(isPhotoFormEntry("photo_1", normalPhoto), true, "isPhotoFormEntry accepts key 'photo_1'");
  eq(
    isPhotoFormEntry("photo_front", normalPhoto),
    true,
    "isPhotoFormEntry accepts key 'photo_front'"
  );

  eq(
    isPhotoFormEntry("image", normalPhoto),
    false,
    "isPhotoFormEntry rejects non-photo key 'image'"
  );
  eq(isPhotoFormEntry("file", normalPhoto), false, "isPhotoFormEntry rejects non-photo key 'file'");
  eq(
    isPhotoFormEntry("my_photo", normalPhoto),
    false,
    "isPhotoFormEntry rejects key not starting with 'photo'"
  );
  eq(isPhotoFormEntry("", normalPhoto), false, "isPhotoFormEntry rejects empty key");
  eq(isPhotoFormEntry(null, normalPhoto), false, "isPhotoFormEntry rejects non-string key");

  eq(isPhotoFormEntry("photo", "not-a-file"), false, "isPhotoFormEntry rejects string value");
  eq(isPhotoFormEntry("photo", null), false, "isPhotoFormEntry rejects null value");
  eq(isPhotoFormEntry("photo", undefined), false, "isPhotoFormEntry rejects undefined value");
  eq(
    isPhotoFormEntry("photo", { size: 100, name: "a.jpg" }),
    false,
    "isPhotoFormEntry rejects object without arrayBuffer"
  );
  eq(
    isPhotoFormEntry("photo", { size: 100, name: "a.jpg", arrayBuffer: "not-a-fn" }),
    false,
    "isPhotoFormEntry rejects object with non-function arrayBuffer"
  );

  // ---------------------------------------------------------------------------
  // 5. encodeValidatedPhotos
  // ---------------------------------------------------------------------------

  // Valid JPEG, PNG, WebP uploads + default and custom filenamePrefix + uppercase MIME normalization
  {
    const jpeg = makeJpegBytes(24);
    const png = makePngBytes(24);
    const webp = makeWebpBytes(24);

    const defaultEncoded = await encodeValidatedPhotos([
      makeMockFile(jpeg, "  IMAGE/JPEG  "),
      makeMockFile(png, "Image/PNG"),
      makeMockFile(webp, "IMAGE/WEBP")
    ]);
    eq(defaultEncoded.length, 3, "encodeValidatedPhotos returns 3 attachments for 3 valid files");
    eq(
      defaultEncoded.map((a) => ({ filename: a.filename, content_type: a.content_type })),
      [
        { filename: "photo-1.jpg", content_type: "image/jpeg" },
        { filename: "photo-2.png", content_type: "image/png" },
        { filename: "photo-3.webp", content_type: "image/webp" }
      ],
      "encodeValidatedPhotos normalizes uppercase MIME types and uses default 'photo' prefix"
    );
    eq(
      defaultEncoded[0].content,
      Buffer.from(jpeg).toString("base64"),
      "encodeValidatedPhotos encodes JPEG bytes to base64"
    );
    eq(
      defaultEncoded[1].content,
      Buffer.from(png).toString("base64"),
      "encodeValidatedPhotos encodes PNG bytes to base64"
    );
    eq(
      defaultEncoded[2].content,
      Buffer.from(webp).toString("base64"),
      "encodeValidatedPhotos encodes WebP bytes to base64"
    );

    const customEncoded = await encodeValidatedPhotos([makeMockFile(png, "image/png")], "claim");
    eq(
      customEncoded[0].filename,
      "claim-1.png",
      "encodeValidatedPhotos honors custom filenamePrefix"
    );
  }

  // Non-array and empty array inputs
  eq(await encodeValidatedPhotos([]), [], "encodeValidatedPhotos returns [] for empty array");
  eq(await encodeValidatedPhotos(null), [], "encodeValidatedPhotos returns [] for null");
  eq(await encodeValidatedPhotos(undefined), [], "encodeValidatedPhotos returns [] for undefined");
  eq(await encodeValidatedPhotos("not-array"), [], "encodeValidatedPhotos returns [] for string");
  eq(await encodeValidatedPhotos({}), [], "encodeValidatedPhotos returns [] for plain object");

  // Null, undefined, and non-File entries -> 400 ClientError (not TypeError)
  await expectClientError(
    () => encodeValidatedPhotos([null]),
    400,
    "encodeValidatedPhotos([null]) rejects with 400 ClientError"
  );
  await expectClientError(
    () => encodeValidatedPhotos([undefined]),
    400,
    "encodeValidatedPhotos([undefined]) rejects with 400 ClientError"
  );
  await expectClientError(
    () => encodeValidatedPhotos([{ type: "image/jpeg" }]),
    400,
    "encodeValidatedPhotos([{ type: 'image/jpeg' }]) rejects with 400 ClientError"
  );
  await expectClientError(
    () => encodeValidatedPhotos(["string-entry"]),
    400,
    "encodeValidatedPhotos(['string-entry']) rejects with 400 ClientError"
  );
  await expectClientError(
    () => encodeValidatedPhotos([{ type: "image/jpeg", arrayBuffer: "not-a-fn" }]),
    400,
    "encodeValidatedPhotos rejects entry with non-function arrayBuffer"
  );

  // Unsupported declared MIME
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(makeJpegBytes(16), "image/gif")]),
    400,
    "encodeValidatedPhotos rejects unsupported declared MIME"
  );
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(makeJpegBytes(16), "")]),
    400,
    "encodeValidatedPhotos rejects empty declared MIME"
  );

  // 0-byte file
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(new Uint8Array(0), "image/jpeg")]),
    400,
    "encodeValidatedPhotos rejects 0-byte file",
    "One of the uploaded photos is empty."
  );

  // Mismatched magic bytes
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(makePngBytes(16), "image/jpeg")]),
    400,
    "encodeValidatedPhotos rejects PNG bytes declared as image/jpeg",
    "Photo file contents did not match a valid JPEG, PNG, or WebP image."
  );
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(makeJpegBytes(16), "image/png")]),
    400,
    "encodeValidatedPhotos rejects JPEG bytes declared as image/png"
  );
  await expectClientError(
    () => encodeValidatedPhotos([makeMockFile(makeWebpBytes(16, "WAVE"), "image/webp")]),
    400,
    "encodeValidatedPhotos rejects non-WebP RIFF bytes declared as image/webp"
  );

  // Spoofed file.size: declared large -> fast 413 without calling arrayBuffer()
  {
    const declaredTooBig = makeMockFile(makeJpegBytes(16), "image/jpeg", {
      size: MAX_PHOTO_BYTES + 1
    });
    await expectClientError(
      () => encodeValidatedPhotos([declaredTooBig]),
      413,
      "encodeValidatedPhotos fast-rejects when file.size > MAX_PHOTO_BYTES",
      "Each photo must be 4 MB or smaller."
    );
    eq(
      declaredTooBig.getArrayBufferCalls(),
      0,
      "encodeValidatedPhotos does not read arrayBuffer when file.size already exceeds 4 MB"
    );
  }

  // Spoofed file.size: declared small (16 bytes) but actual buffer > 4 MB -> 413
  {
    const spoofedSmall = makeMockFile(makeJpegBytes(MAX_PHOTO_BYTES + 1), "image/jpeg", {
      size: 16
    });
    await expectClientError(
      () => encodeValidatedPhotos([spoofedSmall]),
      413,
      "encodeValidatedPhotos rejects spoofed small file.size when actual buffer exceeds 4 MB",
      "Each photo must be 4 MB or smaller."
    );
  }

  // Exact per-file 4 MB limit passes; 4 MB + 1 fails
  {
    const exact4Mb = makeMockFile(makeJpegBytes(MAX_PHOTO_BYTES), "image/jpeg");
    const res = await encodeValidatedPhotos([exact4Mb]);
    eq(res.length, 1, "encodeValidatedPhotos accepts exact 4 MB photo");
    eq(res[0].content_type, "image/jpeg", "encodeValidatedPhotos preserves MIME for 4 MB photo");
  }

  // Exact total 10 MB limit (4 MB + 4 MB + 2 MB) passes; 10 MB + 1 byte fails
  {
    const fourMb = makeJpegBytes(MAX_PHOTO_BYTES);
    const twoMb = makePngBytes(MAX_TOTAL_PHOTO_BYTES - 2 * MAX_PHOTO_BYTES);
    const exact10Mb = await encodeValidatedPhotos([
      makeMockFile(fourMb, "image/jpeg"),
      makeMockFile(fourMb, "image/jpeg"),
      makeMockFile(twoMb, "image/png")
    ]);
    eq(exact10Mb.length, 3, "encodeValidatedPhotos accepts photos totaling exact 10 MB");

    const twoMbPlusOne = makePngBytes(MAX_TOTAL_PHOTO_BYTES - 2 * MAX_PHOTO_BYTES + 1);
    await expectClientError(
      () =>
        encodeValidatedPhotos([
          makeMockFile(fourMb, "image/jpeg"),
          makeMockFile(fourMb, "image/jpeg"),
          makeMockFile(twoMbPlusOne, "image/png")
        ]),
      413,
      "encodeValidatedPhotos rejects photos totaling 10 MB + 1 byte",
      "Total photo size must be 10 MB or smaller."
    );
  }

  console.log(`\nworker-photo-uploads.test.js: ${passed} passed, ${failed} failed`);
  if (require.main === module) process.exit(failed ? 1 : 0);
  return { passed, failed };
}

if (require.main === module) {
  runWorkerPhotoUploadsTests().catch((err) => {
    console.error("Worker photo-uploads test suite error:", err);
    process.exit(1);
  });
}

module.exports = { runWorkerPhotoUploadsTests };

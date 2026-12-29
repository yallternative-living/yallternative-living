/**
 * @fileoverview Unit tests for workers/state/crypto.js -- shared WebCrypto
 * signing, constant-time comparison, and encoding primitives.
 * Run: node scripts/worker-crypto.test.js
 */

const assert = require("assert");
const nodeCrypto = require("crypto");

let passed = 0;
let failed = 0;
const failures = [];

async function it(desc, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${desc}`);
  } catch (err) {
    failed++;
    failures.push(desc);
    console.log(`  ✗ ${desc}\n    ${err && err.message}`);
  }
}

(async () => {
  const {
    MIN_SECRET_LENGTH,
    isUsableSecret,
    sha256Hex,
    importHmacKey,
    hmacSha256,
    hmacVerify,
    timingSafeEqualStrings,
    timingSafeEqualBytes,
    bytesToBase64Url,
    bytesToHex,
    hexToBytes
  } = await import("../workers/state/crypto.js");

  console.log("\n--- MIN_SECRET_LENGTH & isUsableSecret ---");
  await it("enforces a 16-character secret floor", () => {
    assert.strictEqual(MIN_SECRET_LENGTH, 16);
    assert.strictEqual(isUsableSecret("a".repeat(16)), true);
    assert.strictEqual(isUsableSecret("a".repeat(32)), true);
    assert.strictEqual(isUsableSecret("a".repeat(15)), false);
    assert.strictEqual(isUsableSecret(""), false);
    assert.strictEqual(isUsableSecret(null), false);
    assert.strictEqual(isUsableSecret(undefined), false);
    assert.strictEqual(isUsableSecret(1234567890123456), false);
    assert.strictEqual(isUsableSecret({ length: 16 }), false);
    assert.strictEqual(isUsableSecret(new Array(16).fill("a")), false);
  });

  console.log("\n--- hmacSha256 ---");
  await it("matches Node crypto HMAC-SHA-256 for ASCII, empty, and UTF-8 messages", async () => {
    const secret = "abcdefghijklmnop";
    for (const msg of ["", "hello world", "gift-note|cs_test_12345678|1800000000", "y'all 🌿✨"]) {
      const actual = await hmacSha256(secret, msg);
      const expected = new Uint8Array(
        nodeCrypto.createHmac("sha256", secret).update(msg, "utf8").digest()
      );
      assert.ok(actual instanceof Uint8Array, "returns a Uint8Array");
      assert.strictEqual(actual.length, 32, "SHA-256 digest is 32 bytes");
      assert.deepStrictEqual(actual, expected, `digest matches for "${msg}"`);
    }
  });

  await it("accepts a Uint8Array message directly", async () => {
    const secret = "0123456789abcdef";
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const actual = await hmacSha256(secret, bytes);
    const expected = new Uint8Array(
      nodeCrypto.createHmac("sha256", secret).update(Buffer.from(bytes)).digest()
    );
    assert.deepStrictEqual(actual, expected);
  });

  await it("rejects short or non-string secrets with TypeError and default or custom message", async () => {
    for (const bad of ["", "short-secret-15", null, undefined, 1234567890123456]) {
      await assert.rejects(
        () => hmacSha256(bad, "payload"),
        (err) => err instanceof TypeError && /at least 16 characters/.test(err.message)
      );
    }
    const customMsg = "custom-caller: secret must be at least 16 characters.";
    await assert.rejects(
      () => hmacSha256("too-short", "payload", customMsg),
      (err) => err instanceof TypeError && err.message === customMsg
    );
  });

  console.log("\n--- sha256Hex ---");
  await it("matches Node crypto SHA-256 hex for ASCII, empty, UTF-8, and Uint8Array inputs", async () => {
    for (const input of ["", "hello world", "buyer@example.com", "y'all 🌿✨"]) {
      const actual = await sha256Hex(input);
      const expected = nodeCrypto.createHash("sha256").update(input, "utf8").digest("hex");
      assert.strictEqual(actual, expected, `digest matches for "${input}"`);
      assert.strictEqual(actual.length, 64, "SHA-256 hex digest is 64 characters");
    }
    const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const actualBytes = await sha256Hex(bytes);
    const expectedBytes = nodeCrypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    assert.strictEqual(actualBytes, expectedBytes);
    assert.strictEqual(await sha256Hex(null), await sha256Hex(""));
  });

  console.log("\n--- importHmacKey & hmacVerify ---");
  await it("imports HMAC keys without enforcing MIN_SECRET_LENGTH and signs/verifies accurately", async () => {
    const shortSecret = "short-key";
    const signKey = await importHmacKey(shortSecret, ["sign"]);
    const verifyKey = await importHmacKey(shortSecret, ["verify"]);
    const payload = "gift-code-cs_test_123-0-1";
    const sig = new Uint8Array(
      await crypto.subtle.sign("HMAC", signKey, new TextEncoder().encode(payload))
    );
    const expected = new Uint8Array(
      nodeCrypto.createHmac("sha256", shortSecret).update(payload, "utf8").digest()
    );
    assert.deepStrictEqual(sig, expected);
    assert.strictEqual(await hmacVerify(verifyKey, sig, payload), true);
    assert.strictEqual(await hmacVerify(verifyKey, sig, new TextEncoder().encode(payload)), true);
    assert.strictEqual(await hmacVerify(shortSecret, sig, payload), true);
    assert.strictEqual(await hmacVerify(verifyKey, sig, "tampered"), false);
    const badSig = new Uint8Array(sig);
    badSig[0] ^= 0xff;
    assert.strictEqual(await hmacVerify(verifyKey, badSig, payload), false);
    assert.strictEqual(await hmacVerify(shortSecret, badSig, payload), false);
    assert.strictEqual(await hmacVerify(verifyKey, "not-bytes", payload), false);
    assert.strictEqual(await hmacVerify(verifyKey, null, payload), false);
  });

  console.log("\n--- timingSafeEqualStrings ---");
  await it("compares equal, mismatched, different-length, and non-string values", () => {
    assert.strictEqual(timingSafeEqualStrings("", ""), true);
    assert.strictEqual(timingSafeEqualStrings("abc123", "abc123"), true);
    assert.strictEqual(timingSafeEqualStrings("y'all 🌿", "y'all 🌿"), true);
    assert.strictEqual(timingSafeEqualStrings("abc123", "Xbc123"), false);
    assert.strictEqual(timingSafeEqualStrings("abc123", "abX123"), false);
    assert.strictEqual(timingSafeEqualStrings("abc123", "abc12X"), false);
    assert.strictEqual(timingSafeEqualStrings("abc", "abcd"), false);
    assert.strictEqual(timingSafeEqualStrings("abcd", "abc"), false);
    assert.strictEqual(timingSafeEqualStrings(null, null), false);
    assert.strictEqual(timingSafeEqualStrings(undefined, undefined), false);
    assert.strictEqual(timingSafeEqualStrings("123", 123), false);
    assert.strictEqual(timingSafeEqualStrings(new Uint8Array(0), new Uint8Array(0)), false);
  });

  console.log("\n--- timingSafeEqualBytes ---");
  await it("compares equal, mismatched, different-length, and non-Uint8Array values", () => {
    assert.strictEqual(timingSafeEqualBytes(new Uint8Array(0), new Uint8Array(0)), true);
    assert.strictEqual(
      timingSafeEqualBytes(new Uint8Array([1, 2, 3, 255]), new Uint8Array([1, 2, 3, 255])),
      true
    );
    assert.strictEqual(
      timingSafeEqualBytes(new Uint8Array([0, 2, 3]), new Uint8Array([1, 2, 3])),
      false
    );
    assert.strictEqual(
      timingSafeEqualBytes(new Uint8Array([1, 0, 3]), new Uint8Array([1, 2, 3])),
      false
    );
    assert.strictEqual(
      timingSafeEqualBytes(new Uint8Array([1, 2, 0]), new Uint8Array([1, 2, 3])),
      false
    );
    assert.strictEqual(
      timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])),
      false
    );
    assert.strictEqual(timingSafeEqualBytes([1, 2, 3], [1, 2, 3]), false);
    assert.strictEqual(timingSafeEqualBytes("abc", "abc"), false);
    assert.strictEqual(timingSafeEqualBytes(null, new Uint8Array(0)), false);
    assert.strictEqual(timingSafeEqualBytes(new Uint8Array(0), undefined), false);
  });

  console.log("\n--- bytesToBase64Url ---");
  await it("produces unpadded URL-safe base64 matching Buffer.toString('base64url')", () => {
    const samples = [
      new Uint8Array(0),
      new Uint8Array([0]),
      new Uint8Array([0, 1]),
      new Uint8Array([0xfb, 0xff, 0xfe]), // standard base64 is "+//+" -> base64url "-__-"
      new Uint8Array([0xfb, 0xef, 0xbe, 0xff]), // tests both + and / and padding removal
      new Uint8Array(Array.from({ length: 64 }, (_, i) => i * 4))
    ];
    for (const sample of samples) {
      const encoded = bytesToBase64Url(sample);
      assert.strictEqual(encoded, Buffer.from(sample).toString("base64url"));
      assert.ok(!/[+/=]/.test(encoded), "contains no +, /, or = padding");
    }
  });

  console.log("\n--- bytesToHex & hexToBytes ---");
  await it("encodes bytes as lowercase zero-padded hex", () => {
    assert.strictEqual(bytesToHex(new Uint8Array(0)), "");
    assert.strictEqual(bytesToHex(new Uint8Array([0x00, 0x0a, 0x0f, 0x10, 0xff])), "000a0f10ff");
  });

  await it("decodes valid lowercase, uppercase, and mixed-case hex and round-trips", () => {
    assert.deepStrictEqual(
      hexToBytes("000a0f10ff"),
      new Uint8Array([0x00, 0x0a, 0x0f, 0x10, 0xff])
    );
    assert.deepStrictEqual(hexToBytes("DEADBEEF"), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    assert.deepStrictEqual(hexToBytes("aB12cD34"), new Uint8Array([0xab, 0x12, 0xcd, 0x34]));
    const allBytes = new Uint8Array(Array.from({ length: 256 }, (_, i) => i));
    assert.deepStrictEqual(hexToBytes(bytesToHex(allBytes)), allBytes);
  });

  await it("returns null for empty, odd-length, non-hex, or non-string inputs", () => {
    for (const bad of [
      "",
      "a",
      "abc",
      "zz",
      "0g",
      " 00",
      "00 ",
      "0x00",
      "ab-cd",
      "00\n",
      null,
      undefined,
      1234,
      new Uint8Array([0, 1]),
      {}
    ]) {
      assert.strictEqual(hexToBytes(bad), null, `rejects ${JSON.stringify(bad)}`);
    }
  });

  console.log(`\nworker-crypto.test.js: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log("Failures:", failures);
    process.exit(1);
  }
})();

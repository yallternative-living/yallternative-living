const fs = require("fs");
const os = require("os");
const path = require("path");
const { getJson, download } = require("./self-host-fonts.js");

let passed = 0;
let failed = 0;

function ok(msg) {
  passed++;
  console.log("  ✓ " + msg);
}

function fail(msg) {
  failed++;
  console.error("  ✗ " + msg);
}

function eq(actual, expected, msg) {
  if (actual === expected) ok(msg);
  else fail(`${msg}\n      Expected: ${expected}\n      Actual:   ${actual}`);
}

async function testGetJson() {
  console.log("\n--- getJson ---");
  const originalFetch = global.fetch;

  try {
    // 1. Success (200 OK, valid JSON)
    global.fetch = async (url, options) => {
      eq(url, "https://example.com/api", "Passes target URL to fetch");
      eq(options.headers["User-Agent"], "yallternative-living", "Sends User-Agent header");
      eq(options.signal instanceof AbortSignal, true, "Passes AbortSignal timeout to fetch");
      return {
        status: 200,
        json: async () => ({ foo: "bar" })
      };
    };

    try {
      const data = await getJson("https://example.com/api");
      eq(data.foo, "bar", "Resolves parsed JSON on 200 OK");
    } catch (err) {
      fail("Unexpected rejection on 200 OK: " + err.message);
    }

    // 2. HTTP Error (Non-200)
    global.fetch = async () => ({
      status: 404,
      json: async () => ({})
    });

    try {
      await getJson("https://example.com/api");
      fail("Should have rejected on 404");
    } catch (err) {
      eq(err.message, "Status 404", "Rejects with status code error on non-200");
    }

    // 3. JSON Parse Error
    global.fetch = async () => ({
      status: 200,
      json: async () => JSON.parse("invalid json")
    });

    try {
      await getJson("https://example.com/api");
      fail("Should have rejected on invalid JSON");
    } catch (err) {
      ok("Rejects on invalid JSON parsing: " + err.name);
    }

    // 4. Network Error
    global.fetch = async () => {
      throw new Error("Network failure");
    };

    try {
      await getJson("https://example.com/api");
      fail("Should have rejected on network error");
    } catch (err) {
      eq(err.message, "Network failure", "Rejects on request error");
    }
  } finally {
    global.fetch = originalFetch;
  }
}

async function testDownload() {
  console.log("\n--- download ---");
  const originalFetch = global.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "self-host-fonts-test-"));

  try {
    // 1. Success (200 OK)
    const expectedBytes = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]);
    const okDest = path.join(tmpDir, "font-ok.woff2");

    global.fetch = async (url, options) => {
      eq(url, "https://example.com/font.woff2", "Passes download URL to fetch");
      eq(options.signal instanceof AbortSignal, true, "Passes AbortSignal timeout to download");
      return {
        status: 200,
        arrayBuffer: async () =>
          expectedBytes.buffer.slice(
            expectedBytes.byteOffset,
            expectedBytes.byteOffset + expectedBytes.byteLength
          )
      };
    };

    try {
      await download("https://example.com/font.woff2", okDest);
      ok("Resolves on 200 OK");
      eq(fs.existsSync(okDest), true, "Creates destination file on 200 OK");
      eq(
        fs.readFileSync(okDest).equals(expectedBytes),
        true,
        "Writes exact downloaded bytes to destination file"
      );
    } catch (err) {
      fail("Unexpected rejection on 200 OK: " + err.message);
    }

    // 2. HTTP Error (Non-200)
    const errDest = path.join(tmpDir, "font-403.woff2");
    global.fetch = async () => ({
      status: 403
    });

    try {
      await download("https://example.com/font.woff2", errDest);
      fail("Should have rejected on 403");
    } catch (err) {
      eq(
        err.message,
        "HTTP 403 for https://example.com/font.woff2",
        "Rejects with HTTP error on non-200"
      );
      eq(fs.existsSync(errDest), false, "Does not create destination file on non-200");
    }

    // 3. Network Error
    const netDest = path.join(tmpDir, "font-neterr.woff2");
    global.fetch = async () => {
      throw new Error("Connection reset");
    };

    try {
      await download("https://example.com/font.woff2", netDest);
      fail("Should have rejected on network error");
    } catch (err) {
      eq(err.message, "Connection reset", "Rejects on request error");
      eq(fs.existsSync(netDest), false, "Does not create destination file on network error");
    }

    // 4. Write Error & Cleanup
    const writeErrDest = path.join(tmpDir, "font-writeerr.woff2");
    const originalWriteFile = fs.promises.writeFile;

    global.fetch = async () => ({
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
    });

    fs.promises.writeFile = async (dest) => {
      fs.writeFileSync(dest, "partial");
      throw new Error("Disk full");
    };

    try {
      await download("https://example.com/font.woff2", writeErrDest);
      fail("Should have rejected on write error");
    } catch (err) {
      eq(err.message, "Disk full", "Rethrows original write error");
      eq(fs.existsSync(writeErrDest), false, "Unlinks partial destination file on write error");
    } finally {
      fs.promises.writeFile = originalWriteFile;
    }
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  await testGetJson();
  await testDownload();
  console.log(`\nself-host-fonts.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error("self-host-fonts.test.js crashed:", err);
  process.exit(1);
});

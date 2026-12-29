/**
 * @fileoverview Unit tests for scripts/lib/puppeteer-launch.js.
 *
 * Verifies default launch options, `extraArgs` merging and deduplication,
 * `args` full override, environment `executablePath` resolution and precedence,
 * and explicit overrides without launching Chromium.
 *
 * Node-only: safe to run inside scripts/run-unit-tests.js with
 * PUPPETEER_SKIP_DOWNLOAD=true.
 *
 * Run: node scripts/puppeteer-launch.test.js
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  DEFAULT_PUPPETEER_ARGS,
  buildPuppeteerLaunchOptions,
  resolvePlaywrightChromiumPath,
  launchBrowser
} = require("./lib/puppeteer-launch.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} -- ${err.message}`);
  }
}

console.log("--- scripts/lib/puppeteer-launch.js unit tests ---");

test("exports buildPuppeteerLaunchOptions and launchBrowser functions", () => {
  assert.strictEqual(typeof buildPuppeteerLaunchOptions, "function");
  assert.strictEqual(typeof launchBrowser, "function");
  assert.ok(Array.isArray(DEFAULT_PUPPETEER_ARGS));
});

test("returns container-safe defaults when no overrides or env vars are set", () => {
  const opts = buildPuppeteerLaunchOptions(undefined, {});
  assert.strictEqual(opts.headless, true);
  assert.deepStrictEqual(opts.args, [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage"
  ]);
  assert.strictEqual(Object.hasOwn(opts, "executablePath"), false);
  assert.strictEqual(Object.hasOwn(opts, "protocolTimeout"), false);
  assert.strictEqual(Object.hasOwn(opts, "ignoreDefaultArgs"), false);
});

test("merges and deduplicates extraArgs with base args without mutating defaults", () => {
  const before = [...DEFAULT_PUPPETEER_ARGS];
  const opts = buildPuppeteerLaunchOptions(
    {
      extraArgs: ["--disable-gpu", "--no-sandbox", "--disable-web-security", "--disable-gpu"]
    },
    {}
  );
  assert.deepStrictEqual(opts.args, [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--disable-web-security"
  ]);
  assert.deepStrictEqual([...DEFAULT_PUPPETEER_ARGS], before);
});

test("supports full args override without mutating caller array", () => {
  const customArgs = ["--no-sandbox", "--custom-flag", "--no-sandbox"];
  const opts = buildPuppeteerLaunchOptions({ args: customArgs }, {});
  assert.deepStrictEqual(opts.args, ["--no-sandbox", "--custom-flag"]);
  assert.deepStrictEqual(customArgs, ["--no-sandbox", "--custom-flag", "--no-sandbox"]);
  assert.strictEqual(Object.hasOwn(opts, "extraArgs"), false);
});

test("resolves executablePath from PUPPETEER_EXECUTABLE_PATH", () => {
  const opts = buildPuppeteerLaunchOptions({}, { PUPPETEER_EXECUTABLE_PATH: "/usr/bin/chrome" });
  assert.strictEqual(opts.executablePath, "/usr/bin/chrome");
});

test("resolves executablePath from CHROME_PATH when PUPPETEER_EXECUTABLE_PATH is unset", () => {
  const opts = buildPuppeteerLaunchOptions({}, { CHROME_PATH: "/usr/bin/google-chrome" });
  assert.strictEqual(opts.executablePath, "/usr/bin/google-chrome");
});

test("prefers PUPPETEER_EXECUTABLE_PATH over CHROME_PATH", () => {
  const opts = buildPuppeteerLaunchOptions(
    {},
    {
      PUPPETEER_EXECUTABLE_PATH: "/opt/puppeteer/chrome",
      CHROME_PATH: "/usr/bin/google-chrome"
    }
  );
  assert.strictEqual(opts.executablePath, "/opt/puppeteer/chrome");
});

test("reads process.env when env argument is omitted", () => {
  const prevPup = process.env.PUPPETEER_EXECUTABLE_PATH;
  const prevChrome = process.env.CHROME_PATH;
  try {
    process.env.PUPPETEER_EXECUTABLE_PATH = "/tmp/fake-chromium";
    delete process.env.CHROME_PATH;
    const opts = buildPuppeteerLaunchOptions();
    assert.strictEqual(opts.executablePath, "/tmp/fake-chromium");
  } finally {
    if (prevPup === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
    else process.env.PUPPETEER_EXECUTABLE_PATH = prevPup;
    if (prevChrome === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = prevChrome;
  }
});

test("explicit overrides take precedence over defaults and env vars", () => {
  const opts = buildPuppeteerLaunchOptions(
    {
      headless: false,
      protocolTimeout: 120000,
      ignoreDefaultArgs: ["--hide-scrollbars"],
      executablePath: "/custom/chrome"
    },
    {
      PUPPETEER_EXECUTABLE_PATH: "/env/chrome",
      CHROME_PATH: "/usr/bin/google-chrome"
    }
  );
  assert.strictEqual(opts.headless, false);
  assert.strictEqual(opts.protocolTimeout, 120000);
  assert.deepStrictEqual(opts.ignoreDefaultArgs, ["--hide-scrollbars"]);
  assert.strictEqual(opts.executablePath, "/custom/chrome");
});

test("explicit empty executablePath omits executablePath even when env var is set", () => {
  const opts = buildPuppeteerLaunchOptions(
    { executablePath: "" },
    { PUPPETEER_EXECUTABLE_PATH: "/env/chrome" }
  );
  assert.strictEqual(Object.hasOwn(opts, "executablePath"), false);
});

test("exports resolvePlaywrightChromiumPath helper", () => {
  assert.strictEqual(typeof resolvePlaywrightChromiumPath, "function");
});

test("launchBrowser falls back to Playwright Chromium when no explicit or env path is set", () => {
  let receivedOpts = null;
  let resolverCalls = 0;
  const fakeBrowser = { id: "fake-browser" };
  const result = launchBrowser(
    { extraArgs: ["--disable-gpu"] },
    {
      env: {},
      puppeteer: {
        launch(opts) {
          receivedOpts = opts;
          return fakeBrowser;
        }
      },
      resolvePlaywrightChromiumPath() {
        resolverCalls++;
        return "/home/runner/.cache/ms-playwright/chromium-1260/chrome-linux/chrome";
      }
    }
  );
  assert.strictEqual(result, fakeBrowser);
  assert.strictEqual(resolverCalls, 1);
  assert.strictEqual(
    receivedOpts.executablePath,
    "/home/runner/.cache/ms-playwright/chromium-1260/chrome-linux/chrome"
  );
  assert.ok(receivedOpts.args.includes("--disable-gpu"));
});

test("launchBrowser uses explicit executablePath without calling Playwright resolver", () => {
  let receivedOpts = null;
  let resolverCalls = 0;
  launchBrowser(
    { executablePath: "/custom/chromium" },
    {
      env: { PUPPETEER_EXECUTABLE_PATH: "/env/chromium" },
      puppeteer: {
        launch(opts) {
          receivedOpts = opts;
          return {};
        }
      },
      resolvePlaywrightChromiumPath() {
        resolverCalls++;
        return "/playwright/chromium";
      }
    }
  );
  assert.strictEqual(resolverCalls, 0);
  assert.strictEqual(receivedOpts.executablePath, "/custom/chromium");
});

test("launchBrowser uses PUPPETEER_EXECUTABLE_PATH or CHROME_PATH without calling Playwright resolver", () => {
  let receivedOpts = null;
  let resolverCalls = 0;
  launchBrowser(
    {},
    {
      env: { CHROME_PATH: "/usr/bin/google-chrome" },
      puppeteer: {
        launch(opts) {
          receivedOpts = opts;
          return {};
        }
      },
      resolvePlaywrightChromiumPath() {
        resolverCalls++;
        return "/playwright/chromium";
      }
    }
  );
  assert.strictEqual(resolverCalls, 0);
  assert.strictEqual(receivedOpts.executablePath, "/usr/bin/google-chrome");
});

test("puppeteer-launch.js requires puppeteer-core lazily and no script requires puppeteer directly", () => {
  const helperSrc = fs.readFileSync(path.join(__dirname, "lib", "puppeteer-launch.js"), "utf8");
  assert.ok(
    helperSrc.includes('require("puppeteer-core")'),
    "puppeteer-launch.js should require puppeteer-core"
  );
  assert.ok(
    !/require\(\s*["']puppeteer["']\s*\)/.test(helperSrc),
    "puppeteer-launch.js must not require puppeteer"
  );

  const offenders = [];
  function scanDir(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.name.endsWith(".js")) {
        const src = fs.readFileSync(fullPath, "utf8");
        if (/(?:^|\n)[^"'`/\n]*\brequire\(\s*["']puppeteer["']\s*\)/.test(src)) {
          offenders.push(path.relative(__dirname, fullPath));
        }
      }
    }
  }
  scanDir(__dirname);
  assert.deepStrictEqual(
    offenders,
    [],
    `Found direct require("puppeteer") in scripts/: ${offenders.join(", ")}`
  );
});

console.log(`\npuppeteer-launch.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}

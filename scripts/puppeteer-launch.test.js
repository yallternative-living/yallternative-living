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
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const {
  DEFAULT_PUPPETEER_ARGS,
  buildPuppeteerLaunchOptions,
  resolvePlaywrightChromiumPath,
  launchBrowser,
  isSameOriginStaticAssetUrl,
  createBrowserErrorCollector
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

test("buildPuppeteerLaunchOptions strips errorGuard and localOnly so they are not forwarded to puppeteer.launch", () => {
  const opts = buildPuppeteerLaunchOptions(
    {
      extraArgs: ["--disable-gpu"],
      errorGuard: { ignoreFailedRequests: [/\/sw\.js$/] },
      localOnly: { allowServiceWorkerScript: true }
    },
    {}
  );
  assert.strictEqual(Object.hasOwn(opts, "errorGuard"), false);
  assert.strictEqual(Object.hasOwn(opts, "localOnly"), false);
  assert.ok(opts.args.includes("--disable-gpu"));
});

test("isSameOriginStaticAssetUrl matches loopback static assets and ignores third-party and API URLs", () => {
  assert.strictEqual(
    isSameOriginStaticAssetUrl("http://127.0.0.1:8080/assets/js/main.js?v=2.0"),
    true
  );
  assert.strictEqual(
    isSameOriginStaticAssetUrl("http://localhost:3000/assets/css/styles.css"),
    true
  );
  assert.strictEqual(isSameOriginStaticAssetUrl("http://127.0.0.1:8080/sw.js"), true);
  assert.strictEqual(isSameOriginStaticAssetUrl("http://127.0.0.1:8080/fonts/custom.woff2"), true);
  assert.strictEqual(isSameOriginStaticAssetUrl("http://localhost:8080/logo.webp"), true);

  assert.strictEqual(isSameOriginStaticAssetUrl("https://feeds.behold.so/abc.json"), false);
  assert.strictEqual(
    isSameOriginStaticAssetUrl("https://unpkg.com/@sveltia/cms/dist/sveltia-cms.js"),
    false
  );
  assert.strictEqual(isSameOriginStaticAssetUrl("https://csp-control.invalid/blocked.js"), false);
  assert.strictEqual(isSameOriginStaticAssetUrl("http://127.0.0.1:8080/api/checkout"), false);
  assert.strictEqual(isSameOriginStaticAssetUrl("data:image/png;base64,AAAA"), false);
  assert.strictEqual(isSameOriginStaticAssetUrl("not-a-url"), false);
});

function createFakePage(pageUrl = "http://127.0.0.1:8080/shop.html") {
  const emitter = new EventEmitter();
  emitter.url = () => pageUrl;
  return emitter;
}

function createFakeRequest(url, errorText = "net::ERR_FAILED", extra = {}) {
  return {
    url: () => url,
    failure: () => (errorText ? { errorText } : null),
    method: () => extra.method || "GET",
    resourceType: () => extra.resourceType || "script"
  };
}

function createFakeBrowser() {
  const pages = [];
  const contexts = [];
  let closed = false;
  return {
    pages,
    contexts,
    get closed() {
      return closed;
    },
    async newPage() {
      const p = createFakePage("http://127.0.0.1:8080/index.html");
      pages.push(p);
      return p;
    },
    async createBrowserContext() {
      const ctxPages = [];
      const ctx = {
        pages: ctxPages,
        async newPage() {
          const p = createFakePage("http://127.0.0.1:8080/shop.html");
          ctxPages.push(p);
          return p;
        }
      };
      contexts.push(ctx);
      return ctx;
    },
    async close() {
      closed = true;
    }
  };
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} -- ${err.message}`);
  }
}

async function runAsyncTests() {
  await testAsync(
    "launchBrowser wraps newPage() and createBrowserContext().newPage(), collects pageerror and same-origin static requestfailed, and fails on close()",
    async () => {
      const fakeBrowser = createFakeBrowser();
      const stderrLines = [];
      const exitCodes = [];

      const browser = await launchBrowser(
        { executablePath: "/fake/chrome" },
        {
          puppeteer: {
            async launch() {
              return fakeBrowser;
            }
          },
          stderr: (line) => stderrLines.push(line),
          setExitCode: (code) => exitCodes.push(code)
        }
      );

      const page1 = await browser.newPage();
      const ctx = await browser.createBrowserContext();
      const page2 = await ctx.newPage();

      // Ignored third-party and API failures
      page1.emit(
        "requestfailed",
        createFakeRequest("https://feeds.behold.so/feed.json", "net::ERR_BLOCKED_BY_CLIENT")
      );
      page1.emit(
        "requestfailed",
        createFakeRequest("https://csp-control.invalid/blocked.js", "net::ERR_BLOCKED_BY_CLIENT")
      );
      page1.emit(
        "requestfailed",
        createFakeRequest("http://127.0.0.1:8080/api/checkout", "net::ERR_FAILED")
      );
      page1.emit(
        "requestfailed",
        createFakeRequest("http://127.0.0.1:8080/assets/img/hero.jpg", "net::ERR_ABORTED")
      );
      assert.strictEqual(browser.getErrors().length, 0);

      // Collected errors across both direct page and isolated context page
      page1.emit("pageerror", new Error("Uncaught TypeError: boom"));
      page2.emit(
        "requestfailed",
        createFakeRequest("http://127.0.0.1:8080/assets/js/cart-drawer.js", "net::ERR_FAILED")
      );

      const collected = browser.getErrors();
      assert.strictEqual(collected.length, 2);
      assert.strictEqual(collected[0].type, "pageerror");
      assert.ok(collected[0].message.includes("Uncaught TypeError: boom"));
      assert.strictEqual(collected[1].type, "requestfailed");
      assert.strictEqual(collected[1].url, "http://127.0.0.1:8080/assets/js/cart-drawer.js");

      // Closing browser reports unconsumed errors to stderr and sets exit code 1
      await browser.close().catch(() => {});
      assert.strictEqual(fakeBrowser.closed, true);
      assert.deepStrictEqual(exitCodes, [1]);
      assert.ok(stderrLines.some((l) => l.includes("Uncaught TypeError: boom")));
      assert.ok(stderrLines.some((l) => l.includes("/assets/js/cart-drawer.js")));
      assert.strictEqual(browser.getErrors().length, 0);
    }
  );

  await testAsync(
    "launchBrowser errorGuard ignorePageErrors and ignoreFailedRequests suppress only matching failures",
    async () => {
      const fakeBrowser = createFakeBrowser();
      const stderrLines = [];
      const exitCodes = [];

      const browser = await launchBrowser(
        {
          executablePath: "/fake/chrome",
          errorGuard: {
            ignorePageErrors: [/expected synthetic crash/],
            ignoreFailedRequests: [
              /\/assets\/js\/cart-checkout\.js(?:$|\?)/,
              (entry) => entry.url.endsWith("/sw.js")
            ]
          }
        },
        {
          puppeteer: {
            async launch() {
              return fakeBrowser;
            }
          },
          stderr: (line) => stderrLines.push(line),
          setExitCode: (code) => exitCodes.push(code)
        }
      );

      const page = await browser.newPage();
      page.emit("pageerror", new Error("expected synthetic crash"));
      page.emit(
        "requestfailed",
        createFakeRequest("http://127.0.0.1:8080/assets/js/cart-checkout.js?v=2.0")
      );
      page.emit(
        "requestfailed",
        createFakeRequest("http://127.0.0.1:8080/sw.js", "net::ERR_BLOCKED_BY_CLIENT")
      );
      assert.strictEqual(browser.getErrors().length, 0);

      // Unexpected error still gets collected
      page.emit("pageerror", new Error("unexpected real crash"));
      assert.strictEqual(browser.getErrors().length, 1);
      assert.strictEqual(browser.getErrors()[0].message, "unexpected real crash");

      // Explicit consume() drains errors so close() does not fail
      const drained = browser.consume();
      assert.strictEqual(drained.length, 1);
      assert.strictEqual(browser.getErrors().length, 0);

      await browser.close();
      assert.deepStrictEqual(exitCodes, []);
      assert.deepStrictEqual(stderrLines, []);
    }
  );

  await testAsync(
    "launchBrowser honors errorGuard.enabled: false and errorGuard.failOnClose: false",
    async () => {
      const disabledBrowser = createFakeBrowser();
      const exitCodes1 = [];
      const b1 = await launchBrowser(
        { executablePath: "/fake/chrome", errorGuard: { enabled: false } },
        {
          puppeteer: {
            async launch() {
              return disabledBrowser;
            }
          },
          stderr: () => {},
          setExitCode: (code) => exitCodes1.push(code)
        }
      );
      const p1 = await b1.newPage();
      p1.emit("pageerror", new Error("ignored when disabled"));
      assert.strictEqual(b1.getErrors().length, 0);
      await b1.close();
      assert.deepStrictEqual(exitCodes1, []);

      const noFailBrowser = createFakeBrowser();
      const exitCodes2 = [];
      const b2 = await launchBrowser(
        { executablePath: "/fake/chrome", errorGuard: { failOnClose: false } },
        {
          puppeteer: {
            async launch() {
              return noFailBrowser;
            }
          },
          stderr: () => {},
          setExitCode: (code) => exitCodes2.push(code)
        }
      );
      const p2 = await b2.newPage();
      p2.emit("pageerror", new Error("recorded without failing close"));
      assert.strictEqual(b2.getErrors().length, 1);
      await b2.close();
      assert.deepStrictEqual(exitCodes2, []);
    }
  );

  await testAsync("createBrowserErrorCollector attachPage is idempotent on the same page", () => {
    const collector = createBrowserErrorCollector();
    const page = createFakePage();
    collector.attachPage(page);
    collector.attachPage(page);
    page.emit("pageerror", new Error("once only"));
    assert.strictEqual(collector.getErrors().length, 1);
  });

  await testAsync(
    "createBrowserErrorCollector ignores benign View Transition navigation-abort pageerror unless includeAborted is true",
    () => {
      const defaultCollector = createBrowserErrorCollector();
      const page1 = createFakePage("http://127.0.0.1:8080/shop.html?stripe=1");
      defaultCollector.attachPage(page1);
      page1.emit("pageerror", new Error("AbortError: Transition was skipped. Navigation aborted"));
      page1.emit("pageerror", new Error("Transition was skipped. Navigation aborted"));
      assert.strictEqual(defaultCollector.getErrors().length, 0);

      // Unrelated AbortErrors are still collected
      page1.emit("pageerror", new Error("AbortError: The user aborted a request."));
      assert.strictEqual(defaultCollector.getErrors().length, 1);
      assert.ok(
        defaultCollector.getErrors()[0].message.includes("AbortError: The user aborted a request.")
      );

      // Opt-in includeAborted: true still captures the View Transition abort
      const strictCollector = createBrowserErrorCollector({ includeAborted: true });
      const page2 = createFakePage("http://127.0.0.1:8080/shop.html?stripe=1");
      strictCollector.attachPage(page2);
      page2.emit("pageerror", new Error("AbortError: Transition was skipped. Navigation aborted"));
      assert.strictEqual(strictCollector.getErrors().length, 1);
    }
  );

  await testAsync(
    "wrapBrowserWithErrorCollector wraps Playwright browser.newContext() and captures HTTP 4xx/5xx static assets",
    async () => {
      const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
      const stderrLines = [];
      const exitCodes = [];
      const pwPage = createFakePage("http://127.0.0.1:8080/shop.html");
      const pwContext = {
        async newPage() {
          return pwPage;
        }
      };
      const fakePwBrowser = {
        async newContext() {
          return pwContext;
        },
        async close() {}
      };
      wrapBrowserWithErrorCollector(fakePwBrowser, {
        stderr: (msg) => stderrLines.push(msg),
        setExitCode: (code) => exitCodes.push(code)
      });
      const ctx = await fakePwBrowser.newContext();
      const page = await ctx.newPage();

      // Ignored: 200 OK, external 404, same-origin /api 500, and cross-engine navigation aborts
      page.emit("requestfailed", {
        url: () => "http://127.0.0.1:8080/assets/fonts/dm-sans-400.woff2",
        failure: () => ({ errorText: "NS_BINDING_ABORTED" })
      });
      page.emit("requestfailed", {
        url: () => "http://127.0.0.1:8080/assets/fonts/dm-sans-400.woff2",
        failure: () => ({ errorText: "Load request cancelled" })
      });
      page.emit("response", {
        status: () => 200,
        url: () => "http://127.0.0.1:8080/assets/css/styles.css",
        request: () => ({ resourceType: () => "stylesheet" })
      });
      page.emit("response", {
        status: () => 404,
        url: () => "https://cdn.example.com/missing.js",
        request: () => ({ resourceType: () => "script" })
      });
      page.emit("response", {
        status: () => 500,
        url: () => "http://127.0.0.1:8080/api/inventory",
        request: () => ({ resourceType: () => "fetch" })
      });
      assert.strictEqual(fakePwBrowser.getErrors().length, 0);

      // Captured: same-origin static asset 404 and 503
      page.emit("response", {
        status: () => 404,
        url: () => "http://127.0.0.1:8080/assets/js/missing.js",
        request: () => ({ resourceType: () => "script" })
      });
      page.emit("response", {
        status: () => 503,
        url: () => "http://127.0.0.1:8080/assets/css/styles.css",
        request: () => ({ resourceType: () => "stylesheet" })
      });
      assert.strictEqual(fakePwBrowser.errorCollector.getHttpErrors().length, 2);
      await fakePwBrowser.close();
      assert.deepStrictEqual(exitCodes, [1]);
      assert.ok(stderrLines.some((l) => l.includes("[http 404]")));
      assert.ok(stderrLines.some((l) => l.includes("[http 503]")));
    }
  );

  await testAsync(
    "createBrowserErrorCollector honors ignoreHttpErrors allowlist on HTTP 4xx/5xx responses",
    () => {
      const collector = createBrowserErrorCollector({
        ignoreHttpErrors: [/intentional-404\.js$/]
      });
      const page = createFakePage("http://127.0.0.1:8080/");
      collector.attachPage(page);
      page.emit("response", {
        status: () => 404,
        url: () => "http://127.0.0.1:8080/assets/js/intentional-404.js",
        request: () => ({ resourceType: () => "script" })
      });
      assert.strictEqual(collector.getErrors().length, 0);
      page.emit("response", {
        status: () => 404,
        url: () => "http://127.0.0.1:8080/assets/js/real-404.js",
        request: () => ({ resourceType: () => "script" })
      });
      assert.strictEqual(collector.getErrors().length, 1);
    }
  );

  await testAsync(
    "launchBrowser enables local-only isolation (bypass SW + cooperative abort/continue) by default on newPage and createBrowserContext",
    async () => {
      function createInterceptablePage(pageUrl) {
        const emitter = new EventEmitter();
        emitter.url = () => pageUrl;
        emitter.bypassSwCalls = [];
        emitter.interceptCalls = [];
        emitter.setBypassServiceWorker = async (val) => {
          emitter.bypassSwCalls.push(val);
        };
        emitter.setRequestInterception = async (val) => {
          emitter.interceptCalls.push(val);
        };
        return emitter;
      }

      const createdPages = [];
      const fakeBrowser = {
        async newPage() {
          const p = createInterceptablePage("http://127.0.0.1:8080/index.html");
          createdPages.push(p);
          return p;
        },
        async createBrowserContext() {
          return {
            async newPage() {
              const p = createInterceptablePage("http://127.0.0.1:8080/shop.html");
              createdPages.push(p);
              return p;
            }
          };
        },
        async close() {}
      };

      const browser = await launchBrowser(
        { executablePath: "/fake/chrome" },
        {
          puppeteer: {
            async launch() {
              return fakeBrowser;
            }
          }
        }
      );

      const page1 = await browser.newPage();
      const ctx = await browser.createBrowserContext();
      const page2 = await ctx.newPage();

      assert.deepStrictEqual(page1.bypassSwCalls, [true]);
      assert.deepStrictEqual(page1.interceptCalls, [true]);
      assert.deepStrictEqual(page2.bypassSwCalls, [true]);
      assert.deepStrictEqual(page2.interceptCalls, [true]);

      const actions = [];
      const makeCooperativeReq = (url) => ({
        url: () => url,
        interceptResolutionState: () => ({ action: "none" }),
        isInterceptResolutionHandled: () => false,
        continue: async (overrides, priority) => actions.push({ op: "continue", url, priority }),
        abort: async (reason, priority) => actions.push({ op: "abort", url, reason, priority })
      });

      page1.emit("request", makeCooperativeReq("http://127.0.0.1:8080/shop.html"));
      page1.emit("request", makeCooperativeReq("data:image/png;base64,AAAA"));
      page1.emit("request", makeCooperativeReq("http://127.0.0.1:8080/sw.js"));
      page2.emit("request", makeCooperativeReq("https://embed.tawk.to/widget.js"));

      assert.deepStrictEqual(actions, [
        { op: "continue", url: "http://127.0.0.1:8080/shop.html", priority: 0 },
        { op: "continue", url: "data:image/png;base64,AAAA", priority: 0 },
        {
          op: "abort",
          url: "http://127.0.0.1:8080/sw.js",
          reason: "blockedbyclient",
          priority: 0
        },
        {
          op: "abort",
          url: "https://embed.tawk.to/widget.js",
          reason: "blockedbyclient",
          priority: 0
        }
      ]);

      await browser.close();
    }
  );

  await testAsync(
    "launchBrowser cooperative isolation defers local requests to custom setRequestInterception handlers and survives setRequestInterception(false)",
    async () => {
      const page = new EventEmitter();
      page.url = () => "http://127.0.0.1:8080/shop.html";
      const rawInterceptCalls = [];
      page.setBypassServiceWorker = async () => {};
      page.setRequestInterception = async (val) => {
        rawInterceptCalls.push(val);
      };

      const browser = await launchBrowser(
        { executablePath: "/fake/chrome" },
        {
          puppeteer: {
            async launch() {
              return {
                async newPage() {
                  return page;
                },
                async close() {}
              };
            }
          }
        }
      );

      const p = await browser.newPage();
      await p.setRequestInterception(true);

      const log = [];
      const customHandler = (req) => {
        if (req.url().includes("/api/orders")) {
          log.push("custom-respond");
          req.respond({ status: 200, body: "{}" });
          return;
        }
        log.push("custom-continue");
        req.continue();
      };
      p.on("request", customHandler);

      let handled = false;
      const makeReq = (url) => {
        handled = false;
        return {
          url: () => url,
          interceptResolutionState: () => ({ action: handled ? "already-handled" : "none" }),
          isInterceptResolutionHandled: () => handled,
          respond: async () => {
            if (handled) throw new Error("Request is already handled!");
            handled = true;
          },
          continue: async (_ov, priority) => {
            if (handled) throw new Error("Request is already handled!");
            if (priority === undefined) {
              handled = true;
            } else {
              log.push(`default-continue:${priority}`);
            }
          },
          abort: async (_reason, priority) => {
            if (handled) throw new Error("Request is already handled!");
            if (priority === undefined) {
              handled = true;
            } else {
              log.push(`default-abort:${priority}`);
            }
          }
        };
      };

      // Local /api/orders -> default handler defers, custom handler responds without double-handle
      p.emit("request", makeReq("http://127.0.0.1:8080/api/orders"));
      assert.deepStrictEqual(log, ["custom-respond"]);

      // Removing custom handler + setRequestInterception(false) keeps CDP interception on and resumes default continue
      log.length = 0;
      p.off("request", customHandler);
      await p.setRequestInterception(false);
      assert.deepStrictEqual(rawInterceptCalls, [true, true, true]);

      p.emit("request", makeReq("http://127.0.0.1:8080/shop.html"));
      p.emit("request", makeReq("https://cdn.example.com/script.js"));
      assert.deepStrictEqual(log, ["default-continue:0", "default-abort:0"]);

      await browser.close();
    }
  );

  await testAsync(
    "launchBrowser honors localOnly: { allowServiceWorkerScript, allowedHosts }, localOnly: false, and errorGuard: false with default localOnly",
    async () => {
      function makeBrowserWithPage() {
        const page = new EventEmitter();
        page.url = () => "http://127.0.0.1:8080/";
        page.bypassSw = 0;
        page.intercept = 0;
        page.setBypassServiceWorker = async (v) => {
          if (v) page.bypassSw++;
        };
        page.setRequestInterception = async (v) => {
          if (v) page.intercept++;
        };
        return {
          page,
          browser: {
            async newPage() {
              return page;
            },
            async close() {}
          }
        };
      }

      // 1. allowServiceWorkerScript: true + allowedHosts
      const s1 = makeBrowserWithPage();
      const b1 = await launchBrowser(
        {
          executablePath: "/fake/chrome",
          localOnly: { allowServiceWorkerScript: true, allowedHosts: ["mock.local"] }
        },
        {
          puppeteer: {
            async launch() {
              return s1.browser;
            }
          }
        }
      );
      const p1 = await b1.newPage();
      assert.strictEqual(p1.bypassSw, 0);
      assert.strictEqual(p1.intercept, 1);
      const acts1 = [];
      const mkReq = (url) => ({
        url: () => url,
        interceptResolutionState: () => ({ action: "none" }),
        isInterceptResolutionHandled: () => false,
        continue: async () => acts1.push(`continue:${url}`),
        abort: async () => acts1.push(`abort:${url}`)
      });
      p1.emit("request", mkReq("http://127.0.0.1:8080/sw.js"));
      p1.emit("request", mkReq("https://mock.local/api/health"));
      p1.emit("request", mkReq("https://external.example/track.js"));
      assert.deepStrictEqual(acts1, [
        "continue:http://127.0.0.1:8080/sw.js",
        "continue:https://mock.local/api/health",
        "abort:https://external.example/track.js"
      ]);
      await b1.close();

      // 2. localOnly: false disables isolation completely
      const s2 = makeBrowserWithPage();
      const b2 = await launchBrowser(
        { executablePath: "/fake/chrome", localOnly: false },
        {
          puppeteer: {
            async launch() {
              return s2.browser;
            }
          }
        }
      );
      const p2 = await b2.newPage();
      assert.strictEqual(p2.bypassSw, 0);
      assert.strictEqual(p2.intercept, 0);
      assert.strictEqual(p2.listenerCount("request"), 0);
      await b2.close();

      // 3. errorGuard: false still applies default localOnly isolation
      const s3 = makeBrowserWithPage();
      const b3 = await launchBrowser(
        { executablePath: "/fake/chrome", errorGuard: false },
        {
          puppeteer: {
            async launch() {
              return s3.browser;
            }
          }
        }
      );
      const p3 = await b3.newPage();
      assert.strictEqual(p3.bypassSw, 1);
      assert.strictEqual(p3.intercept, 1);
      await b3.close();
    }
  );

  await testAsync(
    "all launchBrowser() suites preserve process.exitCode and all Playwright suites wrap error collector",
    () => {
      const scriptsDir = __dirname;
      const files = fs
        .readdirSync(scriptsDir)
        .filter((f) => f.endsWith(".browser.test.js") || f === "a11y-check.js");
      const exitViolations = [];
      const wrapViolations = [];

      for (const file of files) {
        const src = fs.readFileSync(path.join(scriptsDir, file), "utf8");
        if (src.includes("launchBrowser(")) {
          src.split(/\r?\n/).forEach((line, idx) => {
            if (
              /\bprocess\.exit\(\s*0\s*\)/.test(line) ||
              /\bprocess\.exit\(\s*failed\s*\?\s*1\s*:\s*0\s*\)/.test(line)
            ) {
              exitViolations.push(`${file}:${idx + 1}: ${line.trim()}`);
            }
          });
        }
        if (
          (src.includes("chromium.launch") || src.includes(".newContext(")) &&
          !src.includes("wrapBrowserWithErrorCollector")
        ) {
          wrapViolations.push(file);
        }
      }

      assert.deepStrictEqual(
        exitViolations,
        [],
        `Unchecked process.exit(0) overrides collector failures:\n  - ${exitViolations.join("\n  - ")}`
      );
      assert.deepStrictEqual(
        wrapViolations,
        [],
        `Playwright suites missing wrapBrowserWithErrorCollector:\n  - ${wrapViolations.join("\n  - ")}`
      );
    }
  );

  console.log(`\npuppeteer-launch.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runAsyncTests().catch((err) => {
  console.error("FATAL ERROR IN puppeteer-launch.test.js:", err);
  process.exit(1);
});

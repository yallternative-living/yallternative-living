/**
 * @fileoverview Mobile & desktop browser test suite for cart-drawer 6-digit OTP
 * loyalty sign-in, tap targets, >=16px iOS Safari no-zoom input font size,
 * scroll reachability, Turnstile wait & resend states, input scoping,
 * balance-fetch error recovery (500/429/network), 401/403 session clearing,
 * and BroadcastChannel cross-tab sync.
 *
 * Run: node scripts/loyalty-otp.browser.test.js
 * Optional: node scripts/loyalty-otp.browser.test.js --screenshots
 */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE_SCREENSHOTS = process.argv.includes("--screenshots");

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openCartDrawer(browser, base, vp, apiHandler) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    isMobile: vp.width < 800,
    hasTouch: vp.width < 800
  });
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
  });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") {
      req.abort("blockedbyclient").catch(() => {});
      return;
    }
    if (url.startsWith(base + "/api/")) {
      const pathname = new URL(url).pathname;
      const bodyStr = req.postData() || "";
      let body;
      try {
        body = bodyStr ? JSON.parse(bodyStr) : {};
      } catch {
        body = {};
      }
      const headers = req.headers();
      const res = apiHandler ? apiHandler({ pathname, body, headers, req }) : null;
      if (res === "ABORT") {
        req.abort("failed").catch(() => {});
        return;
      }
      if (res && typeof res.then === "function") {
        res
          .then((r) => {
            if (r === "ABORT") return req.abort("failed");
            return req.respond({
              status: r.status ?? 200,
              contentType: "application/json",
              body: JSON.stringify(r.body ?? {})
            });
          })
          .catch(() => {});
        return;
      }
      req
        .respond({
          status: res ? (res.status ?? 200) : 200,
          contentType: "application/json",
          body: JSON.stringify(res ? (res.body ?? {}) : { stock: {} })
        })
        .catch(() => {});
      return;
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });

  await page.goto(base + "/index.html", { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => window.YLCart && typeof window.YLCart.addItem === "function", {
    timeout: 10000
  });
  await page.evaluate(() => {
    const site = (window.YL_CONTENT = window.YL_CONTENT || {});
    site.site = site.site || {};
    site.site.enablePromoCodes = true;
    site.loyalty = Object.assign({}, site.loyalty || {}, {
      enabled: true,
      name: "Alt-Points",
      singular: "Alt-Point",
      pointsPerDollar: 1,
      rewardThreshold: 100,
      rewardCents: 500
    });
    window.YLCart.addItem({ id: "miracle-balm", name: "Miracle Balm", price: 24, qty: 1 });
    window.YLCart.open();
  });
  await page.waitForSelector("#yl-cart-drawer .yl-cart-foot-dock .yl-cart-checkout", {
    visible: true,
    timeout: 10000
  });
  await sleep(450);
  return { context, page };
}

async function scrollAndMeasure(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { exists: false };
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const dock = document.querySelector("#yl-cart-drawer .yl-cart-foot-dock");
    const dockRect = dock ? dock.getBoundingClientRect() : null;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    const reachable = !!(hit && (hit === el || el.contains(hit) || hit.contains(el)));
    const aboveDock = !dockRect || rect.bottom <= dockRect.top + 2;
    return {
      exists: true,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      fontSize: parseFloat(cs.fontSize) || 0,
      inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight + 1,
      aboveDock,
      reachable,
      text: (el.textContent || "").trim(),
      disabled: !!el.disabled
    };
  }, selector);
}

async function runViewportHappyPath(browser, base, vp) {
  const tag = `${vp.name} (${vp.width}x${vp.height})`;
  const apiLog = [];
  const { context, page } = await openCartDrawer(
    browser,
    base,
    vp,
    ({ pathname, body, headers }) => {
      apiLog.push({ pathname, body, auth: headers.authorization || "" });
      if (pathname === "/api/orders/request-code") {
        return {
          status: 200,
          body: { ok: true, message: `Code sent to ${body.email}.` }
        };
      }
      if (pathname === "/api/orders/verify-code") {
        return {
          status: 200,
          body: { ok: true, sessionToken: "sess_browser_happy_123", expiresInSeconds: 1800 }
        };
      }
      if (pathname === "/api/loyalty-balance") {
        return {
          status: 200,
          body: {
            balance: 150,
            threshold: 100,
            rewardCents: 500,
            canRedeem: true,
            rewards: [{ code: "ALT5-MOB1", amountCents: 500, status: "active" }]
          }
        };
      }
      return { status: 200, body: { stock: {} } };
    }
  );

  try {
    const signInBtn = await scrollAndMeasure(page, ".yl-cart-loyalty-signin");
    check(
      `${tag}: Sign in to redeem button exists and is reachable`,
      signInBtn.exists && signInBtn.reachable,
      JSON.stringify(signInBtn)
    );
    check(
      `${tag}: Sign in to redeem tap target >= 44px (${signInBtn.width}x${signInBtn.height})`,
      signInBtn.height >= 44 && signInBtn.width >= 44,
      JSON.stringify(signInBtn)
    );

    await page.click(".yl-cart-loyalty-signin");
    await page.waitForSelector("#yl-cart-lv-in", { visible: true, timeout: 10000 });

    const emailInput = await scrollAndMeasure(page, "#yl-cart-lv-in");
    const emailSubmit = await scrollAndMeasure(page, ".yl-cart-lv-submit");
    check(
      `${tag}: email .yl-cart-lv-input font-size >= 16px (${emailInput.fontSize}px)`,
      emailInput.exists && emailInput.fontSize >= 16,
      JSON.stringify(emailInput)
    );
    check(
      `${tag}: email input & submit tap targets >= 44px`,
      emailInput.height >= 44 && emailSubmit.height >= 44 && emailSubmit.width >= 44,
      JSON.stringify({ emailInput, emailSubmit })
    );
    check(
      `${tag}: email input & submit are scroll-reachable above dock`,
      emailInput.inViewport &&
        emailInput.reachable &&
        emailSubmit.inViewport &&
        emailSubmit.reachable,
      JSON.stringify({ emailInput, emailSubmit })
    );

    if (CAPTURE_SCREENSHOTS && vp.name === "mobile-390") {
      await page.screenshot({ path: "/tmp/loyalty-otp-email-390.png" });
    }

    await page.type("#yl-cart-lv-in", "shopper@example.com");
    await page.click(".yl-cart-lv-submit");
    await page.waitForSelector(".yl-cart-lv-otp", { visible: true, timeout: 10000 });

    const otpInput = await scrollAndMeasure(page, "#yl-cart-lv-in");
    const otpSubmit = await scrollAndMeasure(page, ".yl-cart-lv-submit");
    const changeBtn = await scrollAndMeasure(page, ".yl-cart-lv-change");
    const resendBtn = await scrollAndMeasure(page, ".yl-cart-lv-resend");
    check(
      `${tag}: OTP .yl-cart-lv-input font-size >= 16px (${otpInput.fontSize}px)`,
      otpInput.exists && otpInput.fontSize >= 16,
      JSON.stringify(otpInput)
    );
    check(
      `${tag}: OTP input, Verify, Change, Resend tap targets >= 44px`,
      otpInput.height >= 44 &&
        otpSubmit.height >= 44 &&
        changeBtn.height >= 44 &&
        changeBtn.width >= 44 &&
        resendBtn.height >= 44 &&
        resendBtn.width >= 44,
      JSON.stringify({ otpInput, otpSubmit, changeBtn, resendBtn })
    );
    check(
      `${tag}: OTP controls are scroll-reachable above dock`,
      otpInput.inViewport &&
        otpInput.reachable &&
        otpSubmit.inViewport &&
        otpSubmit.reachable &&
        resendBtn.inViewport &&
        resendBtn.reachable,
      JSON.stringify({ otpInput, otpSubmit, resendBtn })
    );

    if (CAPTURE_SCREENSHOTS && vp.name === "mobile-390") {
      await page.screenshot({ path: "/tmp/loyalty-otp-code-390.png" });
    }

    await page.type("#yl-cart-lv-in", "123456");
    await page.click(".yl-cart-lv-submit");
    await page.waitForSelector(".yl-cart-lv-bal", { visible: true, timeout: 10000 });

    const vaultInfo = await page.evaluate(() => ({
      bal: document.querySelector(".yl-cart-lv-bal")?.textContent?.trim() || "",
      code: document.querySelector(".yl-cart-lv-code")?.textContent?.trim() || "",
      applyExists: !!document.querySelector(".yl-cart-lv-apply")
    }));
    check(
      `${tag}: two-step OTP sign-in unlocks live Alt-Points vault`,
      vaultInfo.bal.includes("150") && vaultInfo.code === "ALT5-MOB1" && vaultInfo.applyExists,
      JSON.stringify(vaultInfo)
    );
    check(
      `${tag}: API sequence posted request-code, verify-code, and loyalty-balance with Bearer token`,
      apiLog.some(
        (r) => r.pathname === "/api/orders/request-code" && r.body.email === "shopper@example.com"
      ) &&
        apiLog.some((r) => r.pathname === "/api/orders/verify-code" && r.body.code === "123456") &&
        apiLog.some(
          (r) => r.pathname === "/api/loyalty-balance" && r.auth === "Bearer sess_browser_happy_123"
        ),
      JSON.stringify(apiLog)
    );

    if (CAPTURE_SCREENSHOTS && vp.name === "mobile-390") {
      await page.screenshot({ path: "/tmp/loyalty-otp-vault-390.png" });
    }
  } finally {
    await context.close();
  }
}

async function runInvalidCodeChangeResendTurnstileAndInputScoping(browser, base) {
  const vp = { name: "mobile-375", width: 375, height: 667 };
  const apiLog = [];
  const { context, page } = await openCartDrawer(browser, base, vp, ({ pathname, body }) => {
    apiLog.push({ pathname, body });
    if (pathname === "/api/orders/request-code") {
      return { status: 200, body: { ok: true, message: `Code sent to ${body.email}.` } };
    }
    if (pathname === "/api/orders/verify-code") {
      return { status: 403, body: { error: "That code is invalid or expired." } };
    }
    return { status: 200, body: { stock: {} } };
  });

  try {
    await page.click(".yl-cart-loyalty-signin");
    await page.waitForSelector("#yl-cart-lv-in", { visible: true, timeout: 10000 });
    await page.type("#yl-cart-lv-in", "resend-user@example.com");
    await page.click(".yl-cart-lv-submit");
    await page.waitForSelector(".yl-cart-lv-otp", { visible: true, timeout: 10000 });

    // 1. Invalid code shows role="alert" error
    await page.type("#yl-cart-lv-in", "000000");
    await page.click(".yl-cart-lv-submit");
    await page.waitForSelector(".yl-cart-lv-err[role='alert']", { visible: true, timeout: 10000 });
    const invalidErr = await page.$eval(".yl-cart-lv-err[role='alert']", (el) =>
      el.textContent.trim()
    );
    check(
      "Invalid OTP code renders accessible role='alert' error",
      invalidErr.toLowerCase().includes("invalid or expired"),
      invalidErr
    );

    // 2. Unscoped input event inside card does NOT overwrite auth.code
    const inputScopeOk = await page.evaluate(() => {
      const card = document.querySelector(".yl-cart-loyalty-vault");
      const mainIn = document.getElementById("yl-cart-lv-in");
      mainIn.value = "987654";
      mainIn.dispatchEvent(new Event("input", { bubbles: true }));
      const hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = "cf-turnstile-response";
      hidden.value = "TURNSTILE-NOISE";
      card.appendChild(hidden);
      hidden.dispatchEvent(new Event("input", { bubbles: true }));
      // Trigger a re-render via YLCart.open() / or inspect value after Change?
      // Better: trigger a harmless validation re-render or inspect by clicking nothing and checking via submit?
      // We can trigger a re-render by calling YLCart.render? Not exposed; instead toggle a harmless input or check after DOM re-render on invalid code.
      // Let's test directly by dispatching input on mainIn="12345" (5 digits -> fails format check -> calls ctx.render()),
      // after first injecting noise from hidden input!
      mainIn.value = "12345";
      mainIn.dispatchEvent(new Event("input", { bubbles: true }));
      hidden.value = "NOISE-OVERWRITE";
      hidden.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".yl-cart-lv-submit").click();
      return document.getElementById("yl-cart-lv-in")?.value || "";
    });
    check(
      "Card input listener ignores input events from elements other than #yl-cart-lv-in",
      inputScopeOk === "12345",
      `got "${inputScopeOk}"`
    );

    // 3. Resend code renders busy state BEFORE Turnstile resolves, keeps card attached, and does NOT show "Verifying…"
    await page.evaluate(() => {
      window.__resolveTurnstile = null;
      window.__turnstileCardConnected = null;
      window.YL_TELEMETRY = Object.assign({}, window.YL_TELEMETRY || {}, {
        waitForTurnstileToken(card) {
          window.__turnstileCardConnected = Boolean(card && card.isConnected);
          return new Promise((resolve) => {
            window.__resolveTurnstile = resolve;
          });
        },
        resetTurnstile() {}
      });
    });

    await page.click(".yl-cart-lv-resend");
    await sleep(50);

    const midTurnstile = await page.evaluate(() => {
      const submitBtn = document.querySelector(".yl-cart-lv-submit");
      const resendBtn = document.querySelector(".yl-cart-lv-resend");
      return {
        submitText: submitBtn?.textContent?.trim() || "",
        submitDisabled: !!submitBtn?.disabled,
        resendText: resendBtn?.textContent?.trim() || "",
        resendDisabled: !!resendBtn?.disabled,
        cardConnected: window.__turnstileCardConnected === true,
        hasTurnstileResolver: typeof window.__resolveTurnstile === "function"
      };
    });
    check(
      "Resend code disables controls BEFORE Turnstile resolves while keeping Turnstile card attached",
      midTurnstile.hasTurnstileResolver &&
        midTurnstile.cardConnected &&
        midTurnstile.submitDisabled &&
        midTurnstile.resendDisabled,
      JSON.stringify(midTurnstile)
    );
    check(
      "Resend code displays sending state and NEVER renders 'Verifying…'",
      !midTurnstile.submitText.includes("Verifying") &&
        (midTurnstile.resendText.includes("Sending") ||
          midTurnstile.submitText.includes("Sending")),
      JSON.stringify(midTurnstile)
    );

    // Resolve Turnstile and confirm request-code was posted with cf-turnstile-response
    const reqCountBefore = apiLog.filter((r) => r.pathname === "/api/orders/request-code").length;
    await page.evaluate(() => window.__resolveTurnstile("ts_mock_token_999"));
    await page.waitForFunction(
      () => {
        const btn = document.querySelector(".yl-cart-lv-resend");
        return btn && !btn.disabled;
      },
      { timeout: 10000 }
    );

    const reqCalls = apiLog.filter((r) => r.pathname === "/api/orders/request-code");
    check(
      "Resend code posts /api/orders/request-code with Turnstile token after resolution",
      reqCalls.length === reqCountBefore + 1 &&
        reqCalls[reqCalls.length - 1].body["cf-turnstile-response"] === "ts_mock_token_999",
      JSON.stringify(reqCalls)
    );

    // 4. Clicking Change returns to email step with email preserved
    await page.click(".yl-cart-lv-change");
    await page.waitForSelector('input#yl-cart-lv-in[type="email"]', {
      visible: true,
      timeout: 10000
    });
    const preservedEmail = await page.$eval("#yl-cart-lv-in", (el) => el.value);
    check(
      "Clicking Change returns to email step with email preserved",
      preservedEmail === "resend-user@example.com",
      preservedEmail
    );
  } finally {
    await context.close();
  }
}

async function runBalanceFailureRecovery(browser, base, failureMode) {
  const vp = { name: "mobile-390", width: 390, height: 844 };
  let balanceAttempts = 0;
  const { context, page } = await openCartDrawer(browser, base, vp, ({ pathname }) => {
    if (pathname === "/api/orders/request-code") {
      return { status: 200, body: { ok: true, message: "Code sent." } };
    }
    if (pathname === "/api/orders/verify-code") {
      return { status: 200, body: { ok: true, sessionToken: "sess_recover_" + failureMode } };
    }
    if (pathname === "/api/loyalty-balance") {
      balanceAttempts++;
      if (balanceAttempts === 1) {
        if (failureMode === "network") return "ABORT";
        if (failureMode === "429") {
          return { status: 429, body: { error: "Too many requests. Please wait a moment." } };
        }
        return { status: 500, body: { error: "Temporary loyalty service error." } };
      }
      return {
        status: 200,
        body: {
          balance: 210,
          threshold: 100,
          rewardCents: 500,
          canRedeem: true,
          rewards: [{ code: "ALT5-RECV", amountCents: 500, status: "active" }]
        }
      };
    }
    return { status: 200, body: { stock: {} } };
  });

  try {
    await page.click(".yl-cart-loyalty-signin");
    await page.waitForSelector("#yl-cart-lv-in", { visible: true, timeout: 10000 });
    await page.type("#yl-cart-lv-in", "recover@example.com");
    await page.click(".yl-cart-lv-submit");
    await page.waitForSelector(".yl-cart-lv-otp", { visible: true, timeout: 10000 });
    await page.type("#yl-cart-lv-in", "654321");
    await page.click(".yl-cart-lv-submit");

    // Wait briefly for verify-code + failing loyalty-balance to settle
    await sleep(400);

    const afterFail = await page.evaluate(() => {
      const submitBtn = document.querySelector(".yl-cart-lv-submit");
      const errEl = document.querySelector(".yl-cart-lv-err[role='alert']");
      const retryBtn = document.querySelector(".yl-cart-lv-retry");
      const fallbackSignIn = document.querySelector(".yl-cart-loyalty-signin");
      return {
        frozenOnVerifying: !!(submitBtn && submitBtn.textContent.includes("Verifying")),
        hasAlert: !!errEl,
        alertText: errEl?.textContent?.trim() || "",
        hasRetry: !!retryBtn,
        retryHeight: retryBtn ? Math.round(retryBtn.getBoundingClientRect().height) : 0,
        hasInertSignIn: !!fallbackSignIn
      };
    });

    check(
      `Balance failure (${failureMode}): form exits 'Verifying…' and renders role='alert' error`,
      !afterFail.frozenOnVerifying && afterFail.hasAlert && afterFail.alertText.length > 0,
      JSON.stringify(afterFail)
    );
    check(
      `Balance failure (${failureMode}): renders >=44px retry control and no inert Sign in to redeem button`,
      afterFail.hasRetry && afterFail.retryHeight >= 44 && !afterFail.hasInertSignIn,
      JSON.stringify(afterFail)
    );

    if (CAPTURE_SCREENSHOTS && failureMode === "500") {
      await page.screenshot({ path: "/tmp/loyalty-otp-balance-error-390.png" });
    }

    if (afterFail.hasRetry) {
      await page.click(".yl-cart-lv-retry");
      await page.waitForSelector(".yl-cart-lv-bal", { visible: true, timeout: 10000 });
      const recoveredBal = await page.$eval(".yl-cart-lv-bal", (el) => el.textContent.trim());
      check(
        `Balance failure (${failureMode}): clicking Retry recovers into live Alt-Points vault`,
        recoveredBal.includes("210") && balanceAttempts === 2,
        `${recoveredBal} (attempts=${balanceAttempts})`
      );
    }
  } finally {
    await context.close();
  }
}

async function runAuth401SessionClear(browser, base, statusCode) {
  const vp = { name: "mobile-375", width: 375, height: 667 };
  const { context, page } = await openCartDrawer(browser, base, vp, ({ pathname }) => {
    if (pathname === "/api/loyalty-balance") {
      return { status: statusCode, body: { error: "Session expired." } };
    }
    return { status: 200, body: { stock: {} } };
  });

  try {
    await page.evaluate(() => {
      sessionStorage.setItem("yl_orders_session_token", "sess_stale_token");
      const ch = new BroadcastChannel("yl_orders_session");
      ch.postMessage({ type: "session", token: "sess_stale_token" });
      ch.close();
    });
    await sleep(400);

    const state = await page.evaluate(() => ({
      token: sessionStorage.getItem("yl_orders_session_token"),
      hasSignIn: !!document.querySelector(".yl-cart-loyalty-signin"),
      hasRetry: !!document.querySelector(".yl-cart-lv-retry")
    }));
    check(
      `Balance ${statusCode}: clears expired session token and shows working Sign in to redeem button`,
      !state.token && state.hasSignIn && !state.hasRetry,
      JSON.stringify(state)
    );

    if (state.hasSignIn) {
      await page.click(".yl-cart-loyalty-signin");
      await page.waitForSelector("#yl-cart-lv-in", { visible: true, timeout: 10000 });
      const opened = await page.evaluate(
        () => !!document.querySelector('input#yl-cart-lv-in[type="email"]')
      );
      check(
        `Balance ${statusCode}: Sign in to redeem button opens email form after session clear`,
        opened
      );
    }
  } finally {
    await context.close();
  }
}

async function runBroadcastChannelSync(browser, base) {
  const vp = { name: "mobile-390", width: 390, height: 844 };
  const { context, page } = await openCartDrawer(browser, base, vp, ({ pathname, headers }) => {
    if (
      pathname === "/api/loyalty-balance" &&
      headers.authorization === "Bearer sess_other_tab_777"
    ) {
      return {
        status: 200,
        body: {
          balance: 185,
          threshold: 100,
          rewardCents: 500,
          canRedeem: true,
          rewards: [{ code: "ALT5-BC77", amountCents: 500, status: "active" }]
        }
      };
    }
    return { status: 200, body: { stock: {} } };
  });

  try {
    const page2 = await context.newPage();
    await page2.setRequestInterception(true);
    page2.on("request", (req) => {
      const url = req.url();
      if (url === base + "/sw.js") {
        req.abort("blockedbyclient").catch(() => {});
        return;
      }
      if (url.startsWith(base + "/api/")) {
        req.respond({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
        return;
      }
      const local = url.startsWith(base) || url.startsWith("data:");
      (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
    });
    await page2.goto(base + "/orders.html", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page2.evaluate(() => {
      window.__bcTest = new BroadcastChannel("yl_orders_session");
      window.__bcTest.postMessage({ type: "session", token: "sess_other_tab_777" });
    });
    await page.bringToFront();

    await page.waitForSelector(".yl-cart-lv-bal", { visible: true, timeout: 10000 });
    const synced = await page.evaluate(() => ({
      bal: document.querySelector(".yl-cart-lv-bal")?.textContent?.trim() || "",
      code: document.querySelector(".yl-cart-lv-code")?.textContent?.trim() || "",
      token: sessionStorage.getItem("yl_orders_session_token")
    }));
    check(
      "BroadcastChannel session message from another tab unlocks live vault automatically",
      synced.bal.includes("185") &&
        synced.code === "ALT5-BC77" &&
        synced.token === "sess_other_tab_777",
      JSON.stringify(synced)
    );

    await page2.evaluate(() => {
      window.__bcTest.postMessage({ type: "clear" });
    });
    await page.bringToFront();
    await page.waitForSelector(".yl-cart-loyalty-signin", { visible: true, timeout: 10000 });
    await page2.evaluate(() => {
      window.__bcTest?.close();
    });
    const cleared = await page.evaluate(() => ({
      token: sessionStorage.getItem("yl_orders_session_token"),
      hasVault: !!document.querySelector(".yl-cart-lv-bal")
    }));
    check(
      "BroadcastChannel clear message clears session and reverts to signed-out card",
      !cleared.token && !cleared.hasVault,
      JSON.stringify(cleared)
    );
    await page2.close();
  } finally {
    await context.close();
  }
}

async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const launchOpts = {
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  let browser;
  try {
    browser = await puppeteer.launch(launchOpts);

    console.log(
      "\n1. Happy-path OTP sign-in, >=16px input font, >=44px tap targets & scroll reachability"
    );
    for (const vp of [
      { name: "mobile-375", width: 375, height: 667 },
      { name: "mobile-390", width: 390, height: 844 },
      { name: "desktop-1200", width: 1200, height: 800 }
    ]) {
      await runViewportHappyPath(browser, base, vp);
    }

    console.log("\n2. Invalid code, input scoping, Resend Turnstile busy state, and Change email");
    await runInvalidCodeChangeResendTurnstileAndInputScoping(browser, base);

    console.log("\n3. Balance fetch failure recovery (500, 429, network error)");
    await runBalanceFailureRecovery(browser, base, "500");
    await runBalanceFailureRecovery(browser, base, "429");
    await runBalanceFailureRecovery(browser, base, "network");

    console.log("\n4. 401 and 403 session clearing");
    await runAuth401SessionClear(browser, base, 401);
    await runAuth401SessionClear(browser, base, 403);

    console.log("\n5. BroadcastChannel cross-tab sync");
    await runBroadcastChannelSync(browser, base);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`loyalty-otp.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (passed === 0) {
    console.error("No assertions ran -- refusing to report a pass.");
    process.exit(1);
  }
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN loyalty-otp.browser.test.js:", err);
  process.exit(1);
});

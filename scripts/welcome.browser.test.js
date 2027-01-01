#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Headless browser test suite for welcome.html and assets/js/welcome.js
 * across desktop (1280x800) and mobile (390x844) viewports.
 *
 * Covers:
 *   1. ?t= signed token claim: URL scrubbing, single POST /api/welcome-code,
 *      code card reveal, CTA styling, and promo staging.
 *   2. ?t= token error paths: 4xx worker error, 429 rate limit, and network
 *      error falling back to the manual form.
 *   3. Manual email submission: valid email -> emailed confirmation, invalid
 *      email -> role=alert + aria-invalid with zero network requests.
 *   4. Manual email HTTP 4xx, 429, and network errors with button re-enable.
 *   5. Duplicate Enter-key submission guard while a claim is in flight
 *      (prevents duplicate POST /api/welcome-code requests).
 *   6. Clipboard copy & fallbackSelect behavior:
 *      - clipboard.writeText failure selects the code and shows manual copy
 *        guidance instead of "Copied!".
 *      - clipboard.writeText success confirms "Copied!".
 *   7. Mobile (390x844) zero horizontal overflow and usable touch controls
 *      in both form and code-card states.
 *
 * Run: node scripts/welcome.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const CHROME_PATH =
  process.env.PUPPETEER_EXECUTABLE_PATH ||
  process.env.CHROME_PATH ||
  (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

let passed = 0;
let failed = 0;
const failures = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    failures.push(msg);
  }
}

async function openWelcome(browser, base, opts = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const closePage = page.close.bind(page);
  page.close = async () => {
    await closePage();
    await ctx.close();
  };

  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  }

  if (typeof opts.beforeLoad === "function") {
    await page.evaluateOnNewDocument(opts.beforeLoad);
  }

  const calls = [];
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = req.url();
    if (url === base + "/sw.js") {
      return req.abort("blockedbyclient").catch(() => {});
    }
    if (url.startsWith(base + "/api/welcome-code")) {
      const bodyStr = req.postData() || "";
      let parsed;
      try {
        parsed = bodyStr ? JSON.parse(bodyStr) : {};
      } catch {
        parsed = {};
      }
      const call = { method: req.method(), body: parsed };
      calls.push(call);
      if (typeof opts.onWelcomeApi === "function") {
        try {
          const res = await opts.onWelcomeApi(call, calls, req);
          if (res && res.abort) {
            return req.abort("failed").catch(() => {});
          }
          return req
            .respond({
              status: (res && res.status) || 200,
              contentType: "application/json",
              body: JSON.stringify((res && res.body) || {})
            })
            .catch(() => {});
        } catch {
          return req.abort("failed").catch(() => {});
        }
      }
      return req
        .respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ emailed: true })
        })
        .catch(() => {});
    }
    if (url.startsWith(base + "/api/")) {
      return req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    return (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });

  const query = opts.query || "";
  await page.goto(`${base}/welcome.html${query}`, { waitUntil: "networkidle2", timeout: 30000 });
  return { page, calls };
}

async function run() {
  console.log("Running welcome.html / assets/js/welcome.js browser tests...\n");
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser(CHROME_PATH ? { executablePath: CHROME_PATH } : undefined);

  try {
    /* 1. ?t= token claim + URL scrubbing (desktop + mobile) */
    console.log("1. ?t= token claim & URL scrubbing (desktop and mobile)");
    for (const mobile of [false, true]) {
      const label = mobile ? "mobile" : "desktop";
      const { page, calls } = await openWelcome(browser, base, {
        mobile,
        query: "?t=signed_tok_12345",
        onWelcomeApi: () => ({
          status: 200,
          body: { code: "WELCOME-9X4K" }
        })
      });
      await page.waitForFunction(
        () => {
          const card = document.getElementById("welcomeCodeCard");
          return card && !card.hidden;
        },
        { timeout: 5000 }
      );
      const state = await page.evaluate(() => {
        const card = document.getElementById("welcomeCodeCard");
        const codeEl = card ? card.querySelector(".welcome-code") : null;
        const form = document.getElementById("welcomeCodeForm");
        const cta = document.getElementById("welcomeShopCta");
        return {
          search: window.location.search,
          codeText: codeEl ? codeEl.textContent.trim() : "",
          codeIdRemoved: Boolean(codeEl && !codeEl.id),
          formHidden: Boolean(form && form.hidden),
          ctaPrimary: Boolean(cta && cta.classList.contains("btn-primary"))
        };
      });
      check(
        `[${label}] ?t= query parameter is scrubbed from address bar`,
        state.search === "",
        state.search
      );
      check(
        `[${label}] single POST /api/welcome-code sent with token payload`,
        calls.length === 1 && calls[0].body.token === "signed_tok_12345",
        JSON.stringify(calls)
      );
      check(
        `[${label}] code card shows WELCOME-9X4K, hides form, and makes Shop CTA primary`,
        state.codeText === "WELCOME-9X4K" &&
          state.codeIdRemoved &&
          state.formHidden &&
          state.ctaPrimary,
        JSON.stringify(state)
      );
      if (mobile) {
        const overflow = await measureHorizontalOverflow(page);
        check(
          "[mobile] zero horizontal overflow in code-card state",
          !overflow.hasOverflow,
          JSON.stringify(overflow)
        );
        const touch = await inspectTouchControls(page, ["#welcomeCodeCopyBtn", "#welcomeShopCta"], {
          minHeight: 36,
          minWidth: 44
        });
        check(
          "[mobile] copy button and Shop CTA fit viewport with usable touch targets",
          touch.ok,
          JSON.stringify(touch.results)
        );
        if (process.env.SAVE_SCREENSHOTS === "1") {
          await page.screenshot({ path: "/tmp/welcome-mobile-card.png" });
        }
      }
      await page.close();
    }

    /* 2. ?t= token error paths: 4xx, 429, network error */
    console.log("\n2. ?t= token error fallbacks (4xx, 429, network)");
    {
      const cases = [
        {
          name: "400 worker error",
          handler: () => ({ status: 400, body: { error: "That link has already been used." } }),
          expectSubstr: "already been used"
        },
        {
          name: "429 rate limit",
          handler: () => ({ status: 429, body: { error: "Too many requests" } }),
          expectSubstr: "give it a minute"
        },
        {
          name: "network failure",
          handler: () => ({ abort: true }),
          expectSubstr: "couldn't reach the server"
        }
      ];
      for (const tc of cases) {
        const { page } = await openWelcome(browser, base, {
          mobile: true,
          query: "?t=expired_tok",
          onWelcomeApi: tc.handler
        });
        await page.waitForFunction(
          () => {
            const form = document.getElementById("welcomeCodeForm");
            const status = document.getElementById("welcomeCodeStatus");
            return form && !form.hidden && status && !status.hidden;
          },
          { timeout: 5000 }
        );
        const res = await page.evaluate(() => ({
          statusText: document.getElementById("welcomeCodeStatus").textContent.trim(),
          formVisible: !document.getElementById("welcomeCodeForm").hidden,
          cardHidden: document.getElementById("welcomeCodeCard").hidden
        }));
        check(
          `?t= ${tc.name} reveals manual form with readable guidance`,
          res.formVisible &&
            res.cardHidden &&
            res.statusText.toLowerCase().includes(tc.expectSubstr.toLowerCase()),
          JSON.stringify(res)
        );
        const overflow = await measureHorizontalOverflow(page);
        check(
          `?t= ${tc.name} has zero horizontal overflow on mobile`,
          !overflow.hasOverflow,
          JSON.stringify(overflow)
        );
        await page.close();
      }
    }

    /* 3. Manual email submission & invalid email handling (mobile + desktop) */
    console.log("\n3. Manual email validation, submission & error states");
    {
      const { page, calls } = await openWelcome(browser, base, {
        mobile: true,
        onWelcomeApi: () => ({ status: 200, body: { emailed: true } })
      });
      await page.waitForFunction(
        () => {
          const form = document.getElementById("welcomeCodeForm");
          return form && !form.hidden;
        },
        { timeout: 5000 }
      );

      const overflowForm = await measureHorizontalOverflow(page);
      check(
        "[mobile] zero horizontal overflow in manual form state",
        !overflowForm.hasOverflow,
        JSON.stringify(overflowForm)
      );
      const touchForm = await inspectTouchControls(
        page,
        ["#welcome_email", '#welcomeCodeForm button[type="submit"]', "#welcomeShopCta"],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile] email input, submit button, and Shop CTA fit viewport with usable touch targets",
        touchForm.ok,
        JSON.stringify(touchForm.results)
      );

      /* Invalid email */
      await page.type("#welcome_email", "not-an-email");
      await page.click('#welcomeCodeForm button[type="submit"]');
      const badState = await page.evaluate(() => {
        const input = document.getElementById("welcome_email");
        const status = document.getElementById("welcomeCodeStatus");
        return {
          ariaInvalid: input.getAttribute("aria-invalid"),
          role: status.getAttribute("role"),
          statusHidden: status.hidden,
          statusText: status.textContent.trim()
        };
      });
      check(
        "invalid email sets aria-invalid, shows role=alert error, and makes zero network requests",
        badState.ariaInvalid === "true" &&
          badState.role === "alert" &&
          !badState.statusHidden &&
          calls.length === 0,
        JSON.stringify({ badState, calls })
      );

      /* Valid email */
      await page.$eval("#welcome_email", (el) => {
        el.value = "";
      });
      await page.type("#welcome_email", "shopper@example.com");
      await page.click('#welcomeCodeForm button[type="submit"]');
      await page.waitForFunction(() => document.getElementById("welcomeCodeForm").hidden === true, {
        timeout: 5000
      });
      const okState = await page.evaluate(() => ({
        formHidden: document.getElementById("welcomeCodeForm").hidden,
        statusText: document.getElementById("welcomeCodeStatus").textContent.trim(),
        ctaPrimary: document.getElementById("welcomeShopCta").classList.contains("btn-primary")
      }));
      check(
        "valid email POSTs { email }, hides form, shows inbox notice, and promotes Shop CTA",
        calls.length === 1 &&
          calls[0].body.email === "shopper@example.com" &&
          okState.formHidden &&
          okState.ctaPrimary &&
          okState.statusText.toLowerCase().includes("inbox"),
        JSON.stringify({ calls, okState })
      );
      await page.close();
    }

    /* 4. Manual email HTTP 4xx, 429, and network error handling */
    console.log("\n4. Manual email HTTP 4xx, 429, and network errors");
    {
      const errCases = [
        {
          name: "400 worker error",
          handler: () => ({
            status: 400,
            body: { error: "Please enter the email address you just subscribed with." }
          }),
          expectSubstr: "just subscribed with"
        },
        {
          name: "429 rate limit",
          handler: () => ({ status: 429, body: {} }),
          expectSubstr: "give it a minute"
        },
        {
          name: "network failure",
          handler: () => ({ abort: true }),
          expectSubstr: "couldn't reach the server"
        }
      ];
      for (const tc of errCases) {
        const { page } = await openWelcome(browser, base, {
          onWelcomeApi: tc.handler
        });
        await page.waitForFunction(() => !document.getElementById("welcomeCodeForm").hidden, {
          timeout: 5000
        });
        await page.type("#welcome_email", "reader@example.com");
        await page.click('#welcomeCodeForm button[type="submit"]');
        await page.waitForFunction(
          () => {
            const btn = document.querySelector('#welcomeCodeForm button[type="submit"]');
            const status = document.getElementById("welcomeCodeStatus");
            return btn && !btn.disabled && status && status.getAttribute("role") === "alert";
          },
          { timeout: 5000 }
        );
        const state = await page.evaluate(() => ({
          role: document.getElementById("welcomeCodeStatus").getAttribute("role"),
          text: document.getElementById("welcomeCodeStatus").textContent.trim(),
          btnDisabled: document.querySelector('#welcomeCodeForm button[type="submit"]').disabled
        }));
        check(
          `manual email ${tc.name} displays role=alert error and re-enables submit button`,
          state.role === "alert" &&
            !state.btnDisabled &&
            state.text.toLowerCase().includes(tc.expectSubstr.toLowerCase()),
          JSON.stringify(state)
        );
        await page.close();
      }
    }

    /* 5. Duplicate Enter-key submission guard */
    console.log("\n5. Duplicate Enter-key submission guard");
    {
      let releaseFirst;
      const firstRequestSeen = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      let finishApi;
      const apiGate = new Promise((resolve) => {
        finishApi = resolve;
      });

      const { page, calls } = await openWelcome(browser, base, {
        mobile: true,
        onWelcomeApi: async () => {
          releaseFirst();
          await apiGate;
          return { status: 200, body: { emailed: true } };
        }
      });
      await page.waitForFunction(() => !document.getElementById("welcomeCodeForm").hidden, {
        timeout: 5000
      });
      await page.focus("#welcome_email");
      await page.type("#welcome_email", "double@example.com");

      /* Press Enter twice while the first POST is still in flight */
      await page.keyboard.press("Enter");
      await firstRequestSeen;
      await page.keyboard.press("Enter");
      await page.evaluate(() => {
        const form = document.getElementById("welcomeCodeForm");
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await new Promise((r) => setTimeout(r, 150));

      check(
        "pressing Enter twice while claim is in flight sends only 1 POST /api/welcome-code",
        calls.length === 1,
        `calls=${calls.length}`
      );

      finishApi();
      await page.waitForFunction(() => document.getElementById("welcomeCodeForm").hidden === true, {
        timeout: 5000
      });
      await page.close();
    }

    /* 6. Clipboard fallback behavior */
    console.log("\n6. Clipboard copy & fallbackSelect behavior");
    {
      /* 6a. Clipboard API rejects -> selects the code and must NOT claim Copied! */
      const { page } = await openWelcome(browser, base, {
        mobile: true,
        query: "?t=copy_fail_tok",
        beforeLoad: () => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: () => Promise.reject(new Error("Clipboard denied"))
            }
          });
        },
        onWelcomeApi: () => ({ status: 200, body: { code: "FALLBACK-10" } })
      });
      await page.waitForFunction(() => !document.getElementById("welcomeCodeCard").hidden, {
        timeout: 5000
      });
      await page.click("#welcomeCodeCopyBtn");
      await new Promise((r) => setTimeout(r, 150));

      const failCopy = await page.evaluate(() => ({
        btnText: document.getElementById("welcomeCodeCopyBtn").textContent.trim(),
        statusText: document.getElementById("welcomeCodeCopyStatus").textContent.trim(),
        selectedText: window.getSelection ? window.getSelection().toString().trim() : ""
      }));
      check(
        "failed clipboard fallback selects the code and does NOT show 'Copied!'",
        failCopy.selectedText === "FALLBACK-10" &&
          failCopy.btnText !== "Copied!" &&
          /select|copy/i.test(failCopy.btnText) &&
          !/copied to clipboard/i.test(failCopy.statusText) &&
          /selected|manually/i.test(failCopy.statusText),
        JSON.stringify(failCopy)
      );
      await page.close();
    }

    {
      /* 6b. Clipboard API succeeds -> shows Copied! */
      const { page } = await openWelcome(browser, base, {
        query: "?t=copy_api_ok_tok",
        beforeLoad: () => {
          window.__copiedText = "";
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: (txt) => {
                window.__copiedText = txt;
                return Promise.resolve();
              }
            }
          });
        },
        onWelcomeApi: () => ({ status: 200, body: { code: "CLIP-OK-10" } })
      });
      await page.waitForFunction(() => !document.getElementById("welcomeCodeCard").hidden, {
        timeout: 5000
      });
      await page.click("#welcomeCodeCopyBtn");
      await page.waitForFunction(
        () => document.getElementById("welcomeCodeCopyBtn").textContent.trim() === "Copied!",
        { timeout: 3000 }
      );
      const apiOk = await page.evaluate(() => ({
        copied: window.__copiedText,
        btnText: document.getElementById("welcomeCodeCopyBtn").textContent.trim()
      }));
      check(
        "navigator.clipboard.writeText success copies code and shows 'Copied!'",
        apiOk.copied === "CLIP-OK-10" && apiOk.btnText === "Copied!",
        JSON.stringify(apiOk)
      );
      await page.close();
    }

    {
      /* 8. Storefront announcement CTA, floating teaser pill, lazy modal, submission, dismissal, focus, and axe wcag22aa */
      const axeSrc = fs.readFileSync(require.resolve("axe-core"), "utf8");
      const openStorefrontPage = async (pagePath, opts = {}) => {
        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        const closePage = page.close.bind(page);
        page.close = async () => {
          await closePage();
          await ctx.close();
        };
        if (opts.mobile) {
          await applyPuppeteerMobileViewport(page, "iphone");
        } else {
          await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        }
        const signupCalls = [];
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          const url = req.url();
          if (url === base + "/sw.js") {
            return req.abort("blockedbyclient").catch(() => {});
          }
          if (url.includes("/api/newsletter-signup")) {
            let body;
            try {
              body = JSON.parse(req.postData() || "{}");
            } catch {
              body = {};
            }
            signupCalls.push(body);
            return req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  ok: true,
                  message: "You're on the list, y'all! Keep an eye on your inbox."
                })
              })
              .catch(() => {});
          }
          return req.continue().catch(() => {});
        });
        await page.goto(base + pagePath, { waitUntil: "networkidle2", timeout: 45000 });
        return { page, signupCalls };
      };

      // 8a. Index page: zero modal assets on initial load, triggers visible, lazy-load on click, keyboard trap + Escape focus restore, axe wcag22aa dark & light
      {
        const { page, signupCalls } = await openStorefrontPage("/index.html");
        const initial = await page.evaluate(() => ({
          hasPill: !!document.getElementById("yl-welcome-pill"),
          hasAnnBtn: !!document.querySelector('[data-welcome-trigger="announcement"]'),
          hasModal: !!document.getElementById("yl-welcome-modal"),
          hasFooterSignup: !!document.getElementById("footerSignup"),
          modalResources: performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .filter((n) => n.includes("welcome-modal."))
        }));
        check(
          "index.html renders announcement trigger, floating pill, and #footerSignup with zero modal DOM on initial load",
          initial.hasPill && initial.hasAnnBtn && !initial.hasModal && initial.hasFooterSignup,
          JSON.stringify(initial)
        );
        check(
          "index.html downloads zero welcome-modal.js or welcome-modal.css before trigger click",
          initial.modalResources.length === 0,
          initial.modalResources.join(", ")
        );

        // Open via floating pill trigger
        await page.click('[data-welcome-trigger="pill"]');
        await page.waitForSelector("dialog#yl-welcome-modal[open]", { timeout: 5000 });
        const afterOpen = await page.evaluate(() => ({
          activeId: document.activeElement ? document.activeElement.id : "",
          title: document.getElementById("yl-welcome-modal-title")?.textContent?.trim() || "",
          modalResources: performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .filter((n) => n.includes("welcome-modal."))
        }));
        check(
          "clicking teaser pill lazy-loads welcome-modal.js + welcome-modal.css and focuses email input",
          afterOpen.modalResources.some((u) => u.includes("welcome-modal.js")) &&
            afterOpen.modalResources.some((u) => u.includes("welcome-modal.css")) &&
            afterOpen.activeId === "yl-welcome-email" &&
            afterOpen.title.includes("10% Off"),
          JSON.stringify(afterOpen)
        );

        // Axe wcag22aa in dark and light themes with modal open
        await page.addScriptTag({ content: axeSrc });
        for (const theme of ["dark", "light"]) {
          await page.evaluate((t) => {
            document.documentElement.setAttribute("data-theme", t);
          }, theme);
          const violations = await page.evaluate(async () => {
            const res = await window.axe.run(document.getElementById("yl-welcome-modal"), {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }
            });
            return res.violations.map((v) => `${v.id}: ${v.help}`);
          });
          check(
            `open welcome modal passes axe wcag22aa in ${theme} theme`,
            violations.length === 0,
            violations.join("; ")
          );
        }
        await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));

        // Escape closes modal and restores focus to pill trigger
        await page.keyboard.press("Escape");
        await page.waitForFunction(
          () => !document.getElementById("yl-welcome-modal")?.hasAttribute("open"),
          { timeout: 3000 }
        );
        const restored = await page.evaluate(() =>
          document.activeElement?.getAttribute("data-welcome-trigger")
        );
        check(
          "Escape closes welcome modal and restores focus to exact opener (pill)",
          restored === "pill",
          `activeElement trigger=${restored}`
        );

        // Open via announcement bar trigger and submit valid email
        await page.click('[data-welcome-trigger="announcement"]');
        await page.waitForSelector("dialog#yl-welcome-modal[open]", { timeout: 5000 });
        await page.type("#yl-welcome-email", "newfriend@example.com");
        await page.click(".yl-welcome-submit");
        await page.waitForSelector(".yl-welcome-modal-body.is-subscribed", { timeout: 5000 });
        const subState = await page.evaluate(() => ({
          pillGone: !document.getElementById("yl-welcome-pill"),
          stored: window.localStorage.getItem("yl_newsletter_subscribed"),
          confirmText:
            document.querySelector("#yl-welcome-modal .footer-signup-confirm")?.textContent || ""
        }));
        check(
          "submitting welcome modal posts to /api/newsletter-signup, shows confirmation, persists flag, and hides pill",
          signupCalls.length === 1 &&
            signupCalls[0].email_address === "newfriend@example.com" &&
            subState.pillGone &&
            subState.stored === "1" &&
            subState.confirmText.includes("You're on the list"),
          JSON.stringify({ signupCalls, subState })
        );

        // Reload stays subscribed (pill stays hidden)
        await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
        const pillAfterReload = await page.evaluate(
          () => !!document.getElementById("yl-welcome-pill")
        );
        check("floating pill stays hidden on reload after subscribing", !pillAfterReload);
        await page.close();
      }

      // 8b. Shop page: dismissing pill hides it immediately & across reloads while keeping announcement trigger
      {
        const { page } = await openStorefrontPage("/shop.html");
        await page.waitForSelector("#yl-welcome-pill .yl-welcome-pill-dismiss", { timeout: 5000 });
        await page.click("#yl-welcome-pill .yl-welcome-pill-dismiss");
        const dismissedNow = await page.evaluate(() => ({
          pillGone: !document.getElementById("yl-welcome-pill"),
          ts: window.localStorage.getItem("yl_welcome_pill_dismissed_at"),
          hasAnnBtn: !!document.querySelector('[data-welcome-trigger="announcement"]'),
          hasFooterSignup: !!document.getElementById("footerSignup")
        }));
        check(
          "dismissing pill on shop.html hides pill immediately and keeps announcement CTA + #footerSignup",
          dismissedNow.pillGone &&
            Number(dismissedNow.ts) > 0 &&
            dismissedNow.hasAnnBtn &&
            dismissedNow.hasFooterSignup,
          JSON.stringify(dismissedNow)
        );
        await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
        const stillHidden = await page.evaluate(() => !document.getElementById("yl-welcome-pill"));
        check("dismissed pill stays hidden across reload", stillHidden);
        await page.close();
      }

      // 8c. First generated product page shows pill + announcement trigger; suppressed pages hide pill
      {
        const pdpFile = fs
          .readdirSync(path.join(ROOT, "products"))
          .sort()
          .find((f) => f.endsWith(".html"));
        check("at least one generated product HTML page exists", Boolean(pdpFile));
        if (pdpFile) {
          const { page } = await openStorefrontPage(`/products/${pdpFile}`);
          const pdpState = await page.evaluate(() => ({
            hasPill: !!document.getElementById("yl-welcome-pill"),
            hasAnnBtn: !!document.querySelector('[data-welcome-trigger="announcement"]')
          }));
          check(
            "product page renders both announcement trigger and floating teaser pill",
            pdpState.hasPill && pdpState.hasAnnBtn,
            JSON.stringify(pdpState)
          );
          await page.close();
        }
      }

      for (const suppressedPath of ["/welcome.html", "/thank-you.html", "/orders.html"]) {
        const { page } = await openStorefrontPage(suppressedPath);
        const hasPill = await page.evaluate(() => !!document.getElementById("yl-welcome-pill"));
        check(`floating pill is suppressed on ${suppressedPath}`, !hasPill);
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\nwelcome.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0 || passed === 0) {
    failures.forEach((f) => console.error(f));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN welcome.browser.test.js:", err);
  process.exit(1);
});

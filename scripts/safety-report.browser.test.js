/**
 * @fileoverview End-to-end Puppeteer browser suite for the MoCRA adverse
 * reaction form on safety.html across Desktop (1280x800) and Mobile (375x812)
 * viewports.
 *
 * Covers:
 *   1. Form load, form.noValidate = true, zero horizontal overflow, zero pageerrors.
 *   2. Cross-field date validation & immediate error clearing when updating
 *      safety-first-use on both input and change events.
 *   3. Honeypot response ({ ok: true, filed: false }) showing #safetyEmailUs,
 *      followed by valid retry ({ ok: true, reference, emailed: true }) hiding
 *      #safetyEmailUs and #safetyForm and showing only #safetySuccess.
 *   4. emailed: false hides #safetyEmailedNote.
 *   5. HTTP 429 and HTTP 500 error panels with clickable mailto: links.
 *   6. No-JS 303 return-trip (?report=received&ref=AE-TEST&emailed=1&lang=es#safetySuccess)
 *      scrubbing only report/ref/emailed while preserving ?lang=es#safetySuccess.
 *   7. Zero analytics pings on form interaction and submission.
 *
 * Run: node scripts/safety-report.browser.test.js
 */

"use strict";

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

async function waitFor(page, fn, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const val = await page.evaluate(fn);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

async function openSafetyPage(browser, base, viewport, scenario = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);

  await page.evaluateOnNewDocument(() => {
    window.__analyticsTrackCalls = [];
    window.umami = {
      track: function (...args) {
        window.__analyticsTrackCalls.push(args);
      }
    };
  });

  if (typeof scenario.beforeLoad === "function") {
    await page.evaluateOnNewDocument(scenario.beforeLoad);
  }

  const seen = {
    safetyPosts: [],
    analyticsRequests: []
  };
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    const isLocal = url.startsWith(base);
    const pathname = isLocal ? url.slice(base.length).split("?")[0] : null;

    if (pathname === "/api/send" || pathname === "/api/collect" || /umami|analytics/i.test(url)) {
      seen.analyticsRequests.push({ url, method: req.method() });
      return req.abort().catch(() => {});
    }

    if (pathname === "/sw.js") {
      return req.abort().catch(() => {});
    }

    if (pathname === "/api/safety-report") {
      const bodyText = req.postData() || "";
      seen.safetyPosts.push({ method: req.method(), body: bodyText });
      const answer =
        typeof scenario.safetyReport === "function"
          ? scenario.safetyReport(req, seen.safetyPosts.length)
          : scenario.safetyReport || {
              status: 200,
              body: { ok: true, reference: "YL-AE-2026-0101", emailed: true }
            };
      return req
        .respond({
          status: answer.status,
          contentType: "application/json",
          headers: { "Cache-Control": "no-store" },
          body: JSON.stringify(answer.body)
        })
        .catch(() => {});
    }

    if (!isLocal) {
      return req.abort().catch(() => {});
    }
    return req.continue().catch(() => {});
  });

  return { context, page, seen, pageErrors };
}

async function runViewportSuite(browser, base, label, viewport, screenshotDir) {
  console.log(`\n=== ${label} (${viewport.width}x${viewport.height}) ===`);

  // 1. Date error clearing, honeypot -> retry cleanup, zero overflow, zero analytics
  {
    const run = await openSafetyPage(browser, base, viewport, {
      safetyReport: (_req, attempt) => {
        if (attempt === 1) {
          return {
            status: 200,
            body: {
              ok: true,
              filed: false,
              message:
                "We could not file this report automatically and nothing was saved. " +
                "Please email safety@yallternativeliving.com and tell us what happened."
            }
          };
        }
        return {
          status: 200,
          body: { ok: true, reference: "YL-AE-2026-0101", emailed: true }
        };
      }
    });

    try {
      await run.page.goto(`${base}/safety.html`, { waitUntil: "networkidle0" });

      const initial = await run.page.evaluate(() => ({
        noValidate: Boolean(document.getElementById("safetyForm")?.noValidate),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        optionCount: document.querySelectorAll("#safety-product option").length
      }));
      check(
        `[${label}] initializes safety form with noValidate=true and product options`,
        initial.noValidate && initial.optionCount > 2,
        JSON.stringify(initial)
      );
      check(
        `[${label}] zero horizontal overflow on initial form render`,
        initial.scrollWidth <= initial.innerWidth,
        `${initial.scrollWidth} > ${initial.innerWidth}`
      );

      // Fill required fields + inverted dates
      await run.page.evaluate(() => {
        document.getElementById("safety-description").value =
          "Mild redness on forearm after applying salve.";
        document.getElementById("safety-email").value = "reporter@example.com";
        document.getElementById("safety-first-use").value = "2026-03-10";
        document.getElementById("safety-reaction-date").value = "2026-03-01";
        document.getElementById("safetyForm").requestSubmit();
      });

      const badDateState = await run.page.evaluate(() => {
        const err = document.getElementById("safety-reaction-date-error");
        const input = document.getElementById("safety-reaction-date");
        return {
          errorVisible: Boolean(err && !err.hidden && err.textContent.trim().length > 0),
          ariaInvalid: input?.getAttribute("aria-invalid")
        };
      });
      check(
        `[${label}] inverted dates block submit and flag safety-reaction-date`,
        run.seen.safetyPosts.length === 0 &&
          badDateState.errorVisible &&
          badDateState.ariaInvalid === "true",
        JSON.stringify(badDateState)
      );

      // Correct safety-first-use via 'change' -> immediately clears safety-reaction-date error
      const clearedOnChange = await run.page.evaluate(() => {
        const first = document.getElementById("safety-first-use");
        first.value = "2026-02-28";
        first.dispatchEvent(new Event("change", { bubbles: true }));
        const err = document.getElementById("safety-reaction-date-error");
        const reaction = document.getElementById("safety-reaction-date");
        return {
          errorHidden: Boolean(err && err.hidden),
          errorText: err?.textContent || "",
          ariaInvalid: reaction?.getAttribute("aria-invalid")
        };
      });
      check(
        `[${label}] correcting safety-first-use clears #safety-reaction-date-error and aria-invalid on change`,
        clearedOnChange.errorHidden &&
          clearedOnChange.errorText === "" &&
          clearedOnChange.ariaInvalid === null,
        JSON.stringify(clearedOnChange)
      );

      // Re-trigger inverted date and verify clearing on 'input' as well
      const clearedOnInput = await run.page.evaluate(() => {
        const first = document.getElementById("safety-first-use");
        first.value = "2026-03-10";
        document.getElementById("safetyForm").requestSubmit();
        const wasVisible = !document.getElementById("safety-reaction-date-error").hidden;
        first.value = "2026-02-25";
        first.dispatchEvent(new Event("input", { bubbles: true }));
        const err = document.getElementById("safety-reaction-date-error");
        const reaction = document.getElementById("safety-reaction-date");
        return {
          wasVisible,
          errorHidden: Boolean(err && err.hidden),
          ariaInvalid: reaction?.getAttribute("aria-invalid")
        };
      });
      check(
        `[${label}] correcting safety-first-use clears #safety-reaction-date-error and aria-invalid on input`,
        clearedOnInput.wasVisible &&
          clearedOnInput.errorHidden &&
          clearedOnInput.ariaInvalid === null,
        JSON.stringify(clearedOnInput)
      );

      // First valid submit hits honeypot response -> shows #safetyEmailUs, keeps form visible
      await run.page.evaluate(() => {
        document.getElementById("safetyForm").requestSubmit();
      });
      const afterHoneypot = await waitFor(run.page, () => {
        const panel = document.getElementById("safetyEmailUs");
        if (!panel || panel.hidden) return null;
        return {
          emailUsHidden: panel.hidden,
          formHidden: Boolean(document.getElementById("safetyForm")?.hidden),
          successHidden: Boolean(document.getElementById("safetySuccess")?.hidden),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      });
      check(
        `[${label}] honeypot response shows #safetyEmailUs while keeping form visible`,
        Boolean(
          afterHoneypot &&
          !afterHoneypot.emailUsHidden &&
          !afterHoneypot.formHidden &&
          afterHoneypot.successHidden &&
          afterHoneypot.scrollWidth <= afterHoneypot.innerWidth
        ),
        JSON.stringify(afterHoneypot)
      );

      // Retry submit succeeds -> hides #safetyEmailUs & #safetyForm, shows only #safetySuccess
      await run.page.evaluate(() => {
        document.getElementById("safetyForm").requestSubmit();
      });
      const afterRetry = await waitFor(run.page, () => {
        const panel = document.getElementById("safetySuccess");
        if (!panel || panel.hidden) return null;
        return {
          emailUsHidden: Boolean(document.getElementById("safetyEmailUs")?.hidden),
          formHidden: Boolean(document.getElementById("safetyForm")?.hidden),
          successHidden: panel.hidden,
          reference: document.getElementById("safetyReference")?.textContent.trim() || "",
          emailedNoteHidden: Boolean(document.getElementById("safetyEmailedNote")?.hidden),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          trackCalls: window.__analyticsTrackCalls.length
        };
      });
      check(
        `[${label}] successful retry hides #safetyEmailUs and #safetyForm and shows only #safetySuccess`,
        Boolean(
          afterRetry &&
          afterRetry.emailUsHidden &&
          afterRetry.formHidden &&
          !afterRetry.successHidden &&
          afterRetry.reference === "YL-AE-2026-0101" &&
          !afterRetry.emailedNoteHidden &&
          afterRetry.scrollWidth <= afterRetry.innerWidth
        ),
        JSON.stringify(afterRetry)
      );
      check(
        `[${label}] zero analytics pings during safety form interactions and submission`,
        Boolean(
          afterRetry && afterRetry.trackCalls === 0 && run.seen.analyticsRequests.length === 0
        ),
        JSON.stringify({
          trackCalls: afterRetry ? afterRetry.trackCalls : -1,
          analyticsRequests: run.seen.analyticsRequests
        })
      );
      check(
        `[${label}] zero pageerrors in primary flow`,
        run.pageErrors.length === 0,
        run.pageErrors.join(" | ")
      );

      if (screenshotDir) {
        const file = path.join(screenshotDir, `safety-success-${label.toLowerCase()}.png`);
        await run.page.screenshot({ path: file, fullPage: true });
      }
    } finally {
      await run.context.close();
    }
  }

  // 2. emailed: false hides #safetyEmailedNote
  {
    const run = await openSafetyPage(browser, base, viewport, {
      safetyReport: {
        status: 200,
        body: { ok: true, reference: "YL-AE-2026-NOEMAIL", emailed: false }
      }
    });
    try {
      await run.page.goto(`${base}/safety.html`, { waitUntil: "networkidle0" });
      await run.page.evaluate(() => {
        document.getElementById("safety-description").value = "Mild itching after application.";
        document.getElementById("safety-email").value = "reporter@example.com";
        document.getElementById("safetyForm").requestSubmit();
      });
      const res = await waitFor(run.page, () => {
        const panel = document.getElementById("safetySuccess");
        if (!panel || panel.hidden) return null;
        return {
          reference: document.getElementById("safetyReference")?.textContent.trim() || "",
          emailedNoteHidden: Boolean(document.getElementById("safetyEmailedNote")?.hidden)
        };
      });
      check(
        `[${label}] emailed:false shows reference and hides #safetyEmailedNote`,
        Boolean(res && res.reference === "YL-AE-2026-NOEMAIL" && res.emailedNoteHidden),
        JSON.stringify(res)
      );
    } finally {
      await run.context.close();
    }
  }

  // 3. HTTP 429 & HTTP 500 error panels render clickable mailto: links
  {
    for (const status of [429, 500]) {
      const run = await openSafetyPage(browser, base, viewport, {
        safetyReport: {
          status,
          body: { error: `RAW_SERVER_DETAIL_${status}` }
        }
      });
      try {
        await run.page.goto(`${base}/safety.html`, { waitUntil: "networkidle0" });
        await run.page.evaluate(() => {
          document.getElementById("safety-description").value = "Skin irritation on hand.";
          document.getElementById("safety-email").value = "reporter@example.com";
          document.getElementById("safetyForm").requestSubmit();
        });
        const errState = await waitFor(run.page, () => {
          const box = document.getElementById("safetyFormError");
          if (!box || box.hidden) return null;
          const link = box.querySelector('a[href^="mailto:safety@yallternativeliving.com"]');
          return {
            text: box.textContent.trim(),
            href: link ? link.getAttribute("href") : "",
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });
        check(
          `[${label}] HTTP ${status} renders clickable mailto: link without leaking raw error`,
          Boolean(
            errState &&
            errState.href.startsWith("mailto:safety@yallternativeliving.com") &&
            !errState.text.includes(`RAW_SERVER_DETAIL_${status}`) &&
            errState.scrollWidth <= errState.innerWidth
          ),
          JSON.stringify(errState)
        );
      } finally {
        await run.context.close();
      }
    }
  }

  // 4. No-JS 303 return-trip preserves ?lang=es and #safetySuccess
  {
    const run = await openSafetyPage(browser, base, viewport);
    try {
      await run.page.goto(
        `${base}/safety.html?report=received&ref=AE-TEST&emailed=1&lang=es#safetySuccess`,
        { waitUntil: "networkidle0" }
      );
      const returnState = await waitFor(run.page, () => {
        const panel = document.getElementById("safetySuccess");
        if (!panel || panel.hidden) return null;
        return {
          search: window.location.search,
          hash: window.location.hash,
          reference: document.getElementById("safetyReference")?.textContent.trim() || "",
          emailedNoteHidden: Boolean(document.getElementById("safetyEmailedNote")?.hidden),
          formHidden: Boolean(document.getElementById("safetyForm")?.hidden),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      });
      check(
        `[${label}] 303 return-trip renders confirmation and preserves ?lang=es#safetySuccess`,
        Boolean(
          returnState &&
          returnState.search === "?lang=es" &&
          returnState.hash === "#safetySuccess" &&
          returnState.reference.length > 0 &&
          !returnState.emailedNoteHidden &&
          returnState.formHidden &&
          returnState.scrollWidth <= returnState.innerWidth
        ),
        JSON.stringify(returnState)
      );
      check(
        `[${label}] zero pageerrors on ?lang=es return-trip`,
        run.pageErrors.length === 0,
        run.pageErrors.join(" | ")
      );

      if (screenshotDir) {
        const file = path.join(screenshotDir, `safety-return-es-${label.toLowerCase()}.png`);
        await run.page.screenshot({ path: file, fullPage: true });
      }
    } finally {
      await run.context.close();
    }
  }
}

async function main() {
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser({ extraArgs: ["--disable-gpu"] });
  const screenshotDir = process.env.SAFETY_REPORT_SCREENSHOT_DIR || "";

  try {
    await runViewportSuite(browser, base, "Desktop", { width: 1280, height: 800 }, screenshotDir);
    await runViewportSuite(
      browser,
      base,
      "Mobile",
      { width: 375, height: 812, isMobile: true, hasTouch: true },
      screenshotDir
    );
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${"=".repeat(50)}`);
  console.log(`${passed} checks passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
  if (passed === 0) {
    console.error("No checks ran.");
    process.exit(1);
  }
  console.log("All good.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

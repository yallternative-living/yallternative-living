/**
 * @fileoverview Scroll-reveal regression gate.
 *
 * about.html once rendered as a header, a headline and a blank white expanse
 * for as long as it took a 165KB deferred main.js to arrive. `.reveal` carried
 * `opacity:0` in CSS unconditionally and only main.js could undo it, so every
 * revealed section was invisible until the script landed -- and about.html is
 * the page where that shows worst, because everything below its hero is
 * `.reveal` and nothing else is. On a slow connection it read as a broken page.
 *
 * The rule this gate exists to hold: content the browser has already painted is
 * never hidden afterwards, and content is never left waiting on a script to
 * become visible. The scroll animation itself is a bonus on top of that, so it
 * is asserted too -- a "fix" that deletes the animation is also a regression.
 *
 * IMPORTANT -- why this file spoofs navigator.webdriver:
 * main.js skips the IntersectionObserver entirely when navigator.webdriver is
 * true, marking every element visible at once. Every other Puppeteer suite in
 * this repo therefore exercises none of the reveal logic, which is why the
 * original bug shipped with a full green board. Each page here is opened with
 * navigator.webdriver forced to false, and assertReal() below fails the run if
 * that spoof ever stops working -- otherwise these checks would pass vacuously
 * while testing nothing, which is worse than not having them.
 *
 * Manages its own static server on port 8087, so nothing external needs to be
 * running first.
 *
 * Run: node scripts/reveal-check.js
 */

/* global document, window, getComputedStyle, scrollY */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const { TOP_PAGES } = require("./lib/site-metadata.js");

const PORT = 8087;
const ROOT = path.resolve(__dirname, "..");
const BASE = `http://127.0.0.1:${PORT}`;

/* Derive pages from TOP_PAGES by filtering to HTML files that contain .reveal
   elements (automatically includes wholesale.html and excludes pages like
   welcome.html that have zero .reveal elements). */
const PAGES = TOP_PAGES.filter((pageName) => {
  const filePath = path.join(ROOT, pageName);
  if (!fs.existsSync(filePath)) return false;
  const html = fs.readFileSync(filePath, "utf8");
  return /\bclass\s*=\s*["'][^"']*\breveal\b[^"']*["']/.test(html);
});

let passed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? " -- " + detail : ""}`);
    console.log(`  ✗ ${name}${detail ? " -- " + detail : ""}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage(browser, viewport) {
  const page = await browser.newPage();
  // See the file header: without this, main.js short-circuits and this whole
  // suite tests nothing.
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });
  await page.setViewport(viewport || { width: 1280, height: 800 });
  return page;
}

/* Elements a reader can actually see: at least a quarter of the box inside the
   viewport. A card peeking a few pixels over the fold is legitimately still
   waiting to animate in, and must not be counted as broken. */
const HIDDEN_BUT_VISIBLE = `[...document.querySelectorAll('.reveal')].filter(function (el) {
    var r = el.getBoundingClientRect();
    if (!r.height) return false;
    var shown = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    return shown / r.height > 0.25 && getComputedStyle(el).opacity !== '1';
  }).map(function (el) { return el.className; })
`;

async function hiddenButVisible(page) {
  return page.evaluate(`(function(){ return ${HIDDEN_BUT_VISIBLE}; })()`);
}

/* Fails the run if the webdriver spoof stopped working, rather than letting
   every later assertion pass for the wrong reason. */
async function assertReal(page, label) {
  const real = await page.evaluate(() => navigator.webdriver === false);
  check(
    `${label}: reveal logic actually ran (webdriver spoof holding)`,
    real,
    "navigator.webdriver is true, main.js skipped the observer"
  );
  return real;
}

(async () => {
  console.log("Starting scroll-reveal regression gate...\n");
  const server = await startStaticServer({ root: ROOT, port: PORT });
  const browser = await launchBrowser({
    errorGuard: {
      ignoreFailedRequests: [/\/assets\/js\/main\.js(?:$|\?)/]
    }
  });

  try {
    /* ---- 1. The original bug: main.js never arrives at all ----
       The strongest form of the regression. Under the old CSS this page was
       guaranteed blank below the hero; content must not depend on the script. */
    {
      console.log("main.js blocked entirely (the original about.html failure):");
      for (const pageName of PAGES) {
        const page = await newPage(browser);
        await page.setBypassServiceWorker(true);
        let mainJsAborted = false;
        await page.setRequestInterception(true);
        page.on("request", async (r) => {
          if (r.url().includes("/main.js")) {
            mainJsAborted = true;
            await r.abort().catch(() => {});
          } else {
            await r.continue().catch(() => {});
          }
        });
        await page.goto(`${BASE}/${pageName}`, { waitUntil: "domcontentloaded", timeout: 60000 });
        await sleep(1200);

        check(
          `${pageName}: main.js really was aborted`,
          mainJsAborted,
          "main.js never passed through request interception -- served from a cache or a worker"
        );

        const stillHidden = await hiddenButVisible(page);
        check(
          `${pageName}: nothing on screen left hidden with no main.js`,
          stillHidden.length === 0,
          stillHidden.join(", ")
        );

        if (pageName === "about.html") {
          const story = await page.evaluate(() => {
            // The first .reveal here is the photo frame; the copy lives in the
            // second column, so measure the section as a whole.
            const section = document.querySelector(".about-founder");
            const el = document.querySelector(".about-founder .reveal");
            return {
              opacity: el ? getComputedStyle(el).opacity : null,
              words: section
                ? (section.innerText || "").trim().split(/\s+/).filter(Boolean).length
                : 0
            };
          });
          check(
            "about.html story is visible with no main.js",
            story.opacity === "1",
            `opacity=${story.opacity}`
          );
          check("about.html story actually has its copy", story.words > 50, `${story.words} words`);
        }
        await page.close();
      }
    }

    /* ---- 2. Slow load: script lands well after first paint ----
       main.js must not hide content the reader is already looking at. */
    {
      console.log("\nmain.js delayed until after first paint:");
      for (const pageName of PAGES) {
        const page = await newPage(browser);
        /* The delay below is applied by request interception, and interception
           only sees requests that reach the network. The first page in this
           browser registers sw.js, which precaches main.js; from the second
           page on, the service worker answers main.js from its cache, no
           network request is made, and this handler never runs -- so on four
           of the five pages the "delayed" scenario silently did not exist.
           main.js then ran on the fast path, a few ms either side of first
           paint, where arming visible content is the DESIGNED behaviour, and
           whether the per-frame sampler caught an opacity-0 frame became a race
           the CI runner lost (run 33933162715, contact.html, min opacity 0.00)
           while every local run won it. Measured: pages 2-5 loaded main.js
           with transferSize 0 and workerStart > 0, interception never fired.
           Bypass the worker for this pass so the request is real, and assert
           below that the delay was actually applied -- a scenario that can be
           voided without a trace has to prove its own subject. */
        await page.setBypassServiceWorker(true);
        let mainJsHeldBack = false;
        await page.setRequestInterception(true);
        page.on("request", async (r) => {
          if (r.url().includes("/main.js")) {
            mainJsHeldBack = true;
            await sleep(1500);
          }
          r.continue();
        });
        // Sample every frame so a flash of hidden content is caught, not just
        // the settled end state.
        await page.evaluateOnNewDocument(() => {
          window.__minOpacity = 1;
          const tick = () => {
            document.querySelectorAll(".reveal").forEach((el) => {
              const r = el.getBoundingClientRect();
              if (!r.height) return;
              const shown = Math.max(
                0,
                Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)
              );
              if (shown / r.height > 0.25) {
                const o = parseFloat(getComputedStyle(el).opacity);
                if (o < window.__minOpacity) window.__minOpacity = o;
              }
            });
            window.requestAnimationFrame(tick);
          };
          window.requestAnimationFrame(tick);
        });
        await page.goto(`${BASE}/${pageName}`, { waitUntil: "networkidle2", timeout: 90000 });
        await sleep(1200);
        if (await assertReal(page, pageName)) {
          /* Without this, a page that lost its .reveal markup passes every
             check below on empty sets -- "nothing hidden" is trivially true of
             nothing. Green while testing nothing is the exact failure this
             file was written to prevent, so assert there is subject matter
             before asserting anything about it. */
          const revealCount = await page.evaluate(
            () => document.querySelectorAll(".reveal").length
          );
          check(
            `${pageName}: has reveal content to test`,
            revealCount > 0,
            "no .reveal elements on the page -- these checks would pass vacuously"
          );
          /* The subject of this whole pass is a late-arriving main.js. If the
             request never went through the interceptor, nothing below tests
             what it claims to, whatever it reports. */
          check(
            `${pageName}: main.js really was held back 1500ms (the slow-load scenario exists)`,
            mainJsHeldBack,
            "main.js never passed through request interception -- served from a cache or a worker, so the delay was not applied"
          );
          const stillHidden = await hiddenButVisible(page);
          check(
            `${pageName}: nothing on screen left hidden`,
            stillHidden.length === 0,
            stillHidden.join(", ")
          );
          const min = await page.evaluate(() => window.__minOpacity);
          check(
            `${pageName}: on-screen content never blinked out (min opacity ${min.toFixed(2)})`,
            min > 0.9,
            `dropped to ${min}`
          );
        }
        await page.close();
      }
    }

    /* ---- 3. Normal load: the entrance animation still plays ----
       Guarding only against hidden content would be satisfied by deleting the
       animation, so assert it survives.

       This pass used to assert that main.js ran BEFORE the browser's first
       paint ("paint entries = 0" at DOMContentLoaded) and that the first
       .reveal was therefore armed. Neither is a property of the page. main.js
       is a deferred script behind ~150KB of catalogue data, and whether
       Chromium paints the parsed markup before a deferred script executes is
       decided by the machine: on a loaded runner (the 4-worker integration
       pool, CI run 34282736447, on a tree that had not touched main.js,
       index.html or the reveal CSS) index.html had 2 paint entries by DCL,
       and wireReveal then did exactly what it is built to do with content
       that is already on screen -- left it visible instead of arming it --
       and both checks failed. main.js's own PAINT_PROTECTION_MS note records
       the same coin flip. A check that fails when the runner is slow is
       measuring the runner.

       What the file's rule actually requires is asserted on whichever path
       this run takes: every above-fold reveal is wired by DCL (armed to
       animate, or left visible -- never in limbo); nothing a reader has been
       looking at is hidden afterwards; and the animation itself is still
       wired and completes. The path taken is reported so a log reader can
       see which one a given run exercised. */
    {
      console.log("\nNormal load (entrance animation preserved):");
      const page = await newPage(browser);
      await page.evaluateOnNewDocument(() => {
        window.__atDCL = null;
        /* Per-element sampler, every frame: an element seen at full opacity
           while on screen, and later seen at less than that, was hidden after
           it had been painted. The one tolerance is main.js's own: a paint
           younger than PAINT_PROTECTION_MS (200ms) is the fast path where
           arming is correct, so an element visible for less than that before
           it was armed is the animation starting, not a blink -- the gate
           holds the same line main.js does, no looser. An element armed before
           it was ever painted climbs from 0 and is never flagged. */
        window.__hiddenAfterPaint = [];
        const PAINT_PROTECTION_MS = 200;
        const firstVisibleAt = new WeakMap();
        const flagged = new WeakSet();
        const tick = () => {
          const now = performance.now();
          document.querySelectorAll(".reveal").forEach((el) => {
            const r = el.getBoundingClientRect();
            if (!r.height) return;
            const shown = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
            if (shown / r.height <= 0.25) return;
            const o = parseFloat(getComputedStyle(el).opacity);
            if (o >= 1) {
              if (!firstVisibleAt.has(el)) firstVisibleAt.set(el, now);
            } else if (
              firstVisibleAt.has(el) &&
              now - firstVisibleAt.get(el) > PAINT_PROTECTION_MS &&
              !flagged.has(el)
            ) {
              flagged.add(el);
              window.__hiddenAfterPaint.push(
                el.className + " (visible " + Math.round(now - firstVisibleAt.get(el)) + "ms)"
              );
            }
          });
          window.requestAnimationFrame(tick);
        };
        window.requestAnimationFrame(tick);
        document.addEventListener("DOMContentLoaded", () => {
          const els = [...document.querySelectorAll(".reveal")];
          const fold = window.innerHeight;
          const aboveFold = els.filter((el) => el.getBoundingClientRect().top < fold);
          window.__atDCL = {
            paintEntries: performance.getEntriesByType("paint").length,
            reveals: els.length,
            aboveFold: aboveFold.length,
            aboveFoldArmed: aboveFold.filter((el) => el.classList.contains("reveal-armed")).length,
            aboveFoldIn: aboveFold.filter((el) => el.classList.contains("in")).length,
            armedAnywhere: els.filter((el) => el.classList.contains("reveal-armed")).length
          };
        });
      });
      await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle2", timeout: 60000 });
      await sleep(1200);
      if (await assertReal(page, "index.html")) {
        const dcl = await page.evaluate(() => window.__atDCL);
        check(
          "index.html: has above-fold reveal content to test",
          !!dcl && dcl.aboveFold > 0,
          dcl ? `${dcl.aboveFold} above-fold .reveal elements` : "DOMContentLoaded hook never ran"
        );
        if (dcl && dcl.aboveFold > 0) {
          const wired = dcl.aboveFoldArmed + dcl.aboveFoldIn;
          const path =
            dcl.aboveFoldArmed > 0
              ? `main.js beat first paint: ${dcl.aboveFoldArmed} armed to animate in`
              : `the browser painted first (${dcl.paintEntries} paint entries by DCL): ${dcl.aboveFoldIn} left visible, not re-hidden`;
          check(
            `index.html: every above-fold reveal is wired by DOMContentLoaded -- ${path}`,
            wired === dcl.aboveFold && (dcl.aboveFoldArmed === 0 || dcl.aboveFoldIn === 0),
            `${dcl.aboveFold} above the fold, ${dcl.aboveFoldArmed} armed, ${dcl.aboveFoldIn} shown -- a mix or a remainder means wireReveal skipped some`
          );
        }
        check(
          "index.html: the entrance animation is still wired (reveals armed at DCL)",
          !!dcl && dcl.armedAnywhere > 0,
          "no .reveal was armed -- the animation has been removed, not just deferred"
        );
        const hiddenAfterPaint = await page.evaluate(() => window.__hiddenAfterPaint);
        check(
          "index.html: nothing the reader had been looking at was hidden afterwards",
          hiddenAfterPaint.length === 0,
          hiddenAfterPaint.join(", ")
        );
        const settled = await hiddenButVisible(page);
        check(
          "index.html: animation completes, nothing left hidden",
          settled.length === 0,
          settled.join(", ")
        );
      }
      await page.close();
    }

    /* ---- 4. Below the fold still animates on scroll, and nothing strands ---- */
    {
      console.log("\nScrolling the page (below-fold reveals):");
      for (const pageName of ["about.html", "index.html"]) {
        const page = await newPage(browser);
        await page.goto(`${BASE}/${pageName}`, { waitUntil: "networkidle2", timeout: 90000 });
        await sleep(900);
        if (!(await assertReal(page, pageName))) {
          await page.close();
          continue;
        }
        const armed = await page.evaluate(
          () => document.querySelectorAll(".reveal-armed:not(.in)").length
        );
        check(`${pageName}: below-fold content is armed to animate`, armed > 0, `${armed} armed`);
        const height = await page.evaluate(() => document.body.scrollHeight);
        for (let y = 0; y <= height; y += 400) {
          await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
          await sleep(110);
        }
        await sleep(900);
        const stranded = await page.evaluate(() =>
          [...document.querySelectorAll(".reveal")]
            .filter(
              (el) => el.getBoundingClientRect().height > 0 && getComputedStyle(el).opacity !== "1"
            )
            .map((el) => el.className + " @" + Math.round(el.getBoundingClientRect().top + scrollY))
        );
        check(
          `${pageName}: every reveal fires once scrolled past`,
          stranded.length === 0,
          stranded.join(", ")
        );
        await page.close();
      }
    }

    /* ---- 5. Mobile: the viewport most exposed to a slow main.js ---- */
    {
      console.log("\nMobile 375x667, main.js delayed:");
      const page = await newPage(browser, {
        width: 375,
        height: 667,
        isMobile: true,
        hasTouch: true
      });
      await page.setRequestInterception(true);
      page.on("request", async (r) => {
        if (r.url().includes("/main.js")) await sleep(1500);
        r.continue();
      });
      await page.goto(`${BASE}/about.html`, { waitUntil: "networkidle2", timeout: 90000 });
      await sleep(1200);
      if (await assertReal(page, "about.html mobile")) {
        const stillHidden = await hiddenButVisible(page);
        check(
          "about.html mobile: nothing on screen left hidden",
          stillHidden.length === 0,
          stillHidden.join(", ")
        );
      }
      await page.close();
    }

    /* ---- 6. Reduced motion: reveals settle immediately at opacity 1 ---- */
    {
      console.log("\nReduced motion (prefers-reduced-motion: reduce):");
      const page = await newPage(browser);
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await page.goto(`${BASE}/about.html`, { waitUntil: "networkidle2", timeout: 90000 });
      if (await assertReal(page, "about.html reduced-motion")) {
        const rmState = await page.evaluate(() => {
          const reveals = [...document.querySelectorAll(".reveal")];
          return {
            total: reveals.length,
            armed: reveals.filter((el) => el.classList.contains("reveal-armed")).length,
            dim: reveals.filter((el) => getComputedStyle(el).opacity !== "1").length
          };
        });
        check(
          "about.html reduced-motion: zero reveals armed and all stay at opacity 1",
          rmState.total > 0 && rmState.armed === 0 && rmState.dim === 0,
          JSON.stringify(rmState)
        );
      }
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log("\n==================================================");
  if (failures.length) {
    console.log(`Scroll-reveal gate FAILED: ${failures.length} check(s) failed, ${passed} passed.`);
    failures.forEach((f) => console.log(`  - ${f}`));
    console.log("==================================================");
    process.exit(1);
  }
  console.log(`Scroll-reveal gate PASSED: ${passed} checks.`);
  console.log("==================================================");
})().catch((err) => {
  console.error("Scroll-reveal gate crashed:", err);
  process.exit(1);
});

/**
 * @fileoverview Cross-browser regression gate (Chromium, Firefox, WebKit).
 *
 * Every other browser suite in this repo drives Puppeteer, which means
 * Chromium and only Chromium. That is a real blind spot for a static site
 * whose audience is mostly phones: the engine most likely to behave
 * differently -- WebKit, i.e. Safari and every browser on iOS -- was never
 * exercised at all.
 *
 * This gate runs the behaviour that actually broke on all three engines via
 * Playwright, plus mobile Safari and mobile Chrome device profiles:
 *
 *   - about.html renders its story with main.js blocked outright. `.reveal`
 *     used to carry `opacity:0` in CSS with only a 165KB deferred main.js able
 *     to undo it, so this page was a headline over a blank expanse until the
 *     script landed.
 *   - main.js arriving late never hides content already on screen. Opacity is
 *     sampled every frame, so a one-frame flash fails the run rather than
 *     hiding behind a settled end state.
 *   - the scroll animation still plays: below-fold elements are armed and fire
 *     as they scroll into view. "Fixing" hidden content by deleting the
 *     animation has to fail too.
 *   - the pride underline is a hover affordance, not a page-load badge: flat on
 *     every nav link at rest including the current page, drawn on the hovered
 *     one only.
 *   - the same, with the Paint Timing API removed, standing in for a browser
 *     too old to report paints. main.js feature-detects that and takes the
 *     protective branch; this proves it on each engine rather than on Chromium
 *     alone.
 *
 * Like scripts/reveal-check.js, every context forces navigator.webdriver to
 * false, because main.js skips the IntersectionObserver entirely when it is
 * true -- without that these checks would pass while testing nothing. Each
 * engine asserts the spoof held.
 *
 * Third-party subresources (fonts, analytics, chat, translate) are aborted:
 * they are not under test and a hung external request would stall the run.
 *
 * Requires the Playwright engines, which are NOT installed by `npm install`:
 *     npx playwright install --with-deps chromium firefox webkit
 * A missing engine fails the run rather than skipping quietly -- a gate that
 * silently covers one engine instead of three is worse than no gate.
 *
 * Manages its own static server on an ephemeral port, so nothing external needs
 * to be running first.
 *
 * Run: node scripts/cross-browser-check.js
 */

/* global document, window, getComputedStyle, CSS, requestAnimationFrame */

const fs = require("fs");
const path = require("path");
const { startStaticServer } = require("./serve.js");
const {
  wrapBrowserWithErrorCollector,
  formatCollectedError
} = require("./lib/browser-error-collector.js");
const {
  waitForCondition,
  waitUntil,
  waitForAnimationFrames,
  waitForFontsReady,
  waitForIntentionalCooldown
} = require("./lib/browser-readiness.js");

let playwright;
try {
  playwright = require("playwright");
} catch (e) {
  console.error("Cross-browser gate cannot run: the 'playwright' package is not installed.");
  console.error("  npm install");
  console.error("  npx playwright install --with-deps chromium firefox webkit");
  process.exit(1);
}

const ROOT = path.resolve(__dirname, "..");
// Static sections (§0, §5, §6a, §6b) may share an engine process locally (max 2),
// while CI runs them strictly serially to avoid contention on 4-core runners.
// All rAF/hover/timing-sensitive sections (§1, §2a, §2b, §3, §4, mobile profiles)
// always run exclusively (1 active context per engine process).
const STATIC_CONTEXT_CONCURRENCY = process.env.CI ? 1 : 2;

function isAllowedCrossBrowserUrl(rawUrl, baseUrl) {
  return (
    rawUrl === baseUrl ||
    rawUrl.startsWith(`${baseUrl}/`) ||
    rawUrl.startsWith("data:") ||
    rawUrl.startsWith("blob:")
  );
}

function isExpectedBlockedMainJsError(entry) {
  if (!entry || entry.type !== "requestfailed" || typeof entry.url !== "string") {
    return false;
  }
  try {
    return new URL(entry.url).pathname === "/assets/js/main.js";
  } catch {
    return false;
  }
}

function createSemaphore(limit) {
  let active = 0;
  const queue = [];
  async function run(fn) {
    if (active >= limit) {
      await new Promise((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  }
  return { run };
}

function createBucket(headerLine = null) {
  const lines = headerLine ? [headerLine] : [];
  const failures = [];
  let passed = 0;

  function check(name, ok, detail) {
    if (ok) {
      passed++;
      lines.push(`   ✓ ${name}`);
    } else {
      failures.push(`${name}${detail ? " -- " + detail : ""}`);
      lines.push(`   ✗ ${name}${detail ? " -- " + detail : ""}`);
    }
  }

  function log(msg) {
    lines.push(msg);
  }

  return {
    check,
    log,
    toResult(name) {
      return { name, lines, passed, failures };
    }
  };
}

/* Playwright normally ships its own Chromium and resolving it is its job, not
   ours -- in CI this returns {} and Playwright is simply right. Some
   environments (including the container this repo's web sessions run in)
   pre-install a Chromium at a different revision under
   PLAYWRIGHT_BROWSERS_PATH, which Playwright declines to use. Only then do we
   go looking, and only for a binary Playwright's own expected path did not
   provide: hard-coding a layout here would silently pin the wrong build the
   day Playwright changes it (it already moved chrome-linux -> chrome-linux64). */
function chromiumLaunchOptions() {
  try {
    if (fs.existsSync(playwright.chromium.executablePath())) return {};
  } catch (e) {
    /* no resolvable default -- fall through and look for one */
  }
  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!browsersPath || !fs.existsSync(browsersPath)) return {};
  const candidate = fs
    .readdirSync(browsersPath)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort()
    .reverse()
    .flatMap((d) => [
      path.join(browsersPath, d, "chrome-linux64", "chrome"),
      path.join(browsersPath, d, "chrome-linux", "chrome")
    ])
    .find((p) => fs.existsSync(p));
  return candidate ? { executablePath: candidate } : {};
}

const ENGINES = [
  { name: "Chromium", type: () => playwright.chromium, options: chromiumLaunchOptions },
  { name: "Firefox", type: () => playwright.firefox, options: () => ({}) },
  { name: "WebKit", type: () => playwright.webkit, options: () => ({}) }
];

/* Sample opacity every frame: a fix that flashes hidden content for one frame
   is still a regression, and the settled end state would not show it. */
const FRAME_SAMPLER = () => {
  window.__minOpacity = 1;
  // Counted so the assertions can tell "never dropped below 1" apart from
  // "never looked at anything". An unsampled run reports a perfect score.
  window.__sampleCount = 0;
  const tick = () => {
    document.querySelectorAll(".reveal").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.height) return;
      const shown = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
      if (shown / r.height > 0.25) {
        window.__sampleCount++;
        const o = parseFloat(getComputedStyle(el).opacity);
        if (o < window.__minOpacity) window.__minOpacity = o;
      }
    });
    window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
};

/* Stand in for a browser too old to report paints. An unimplemented entry type
   returns an empty array rather than throwing, so main.js asks
   supportedEntryTypes first -- both halves are stubbed here to match. */
const REMOVE_PAINT_TIMING = () => {
  try {
    const original = performance.getEntriesByType.bind(performance);
    performance.getEntriesByType = (t) => (t === "paint" ? [] : original(t));
    Object.defineProperty(PerformanceObserver, "supportedEntryTypes", {
      get: () => ["mark", "measure", "navigation", "resource"]
    });
  } catch (e) {
    /* engine would not let us stub it; the probe below reports what it saw */
  }
};

async function makeContext(browser, baseUrl, opts) {
  opts = opts || {};
  const context = await browser.newContext(
    Object.assign(
      { viewport: { width: 1280, height: 800 }, serviceWorkers: "block" },
      opts.device || {}
    )
  );
  await context.addInitScript(() => {
    try {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
    } catch (e) {
      /* reported by the spoof assertion below */
    }
  });
  if (opts.killPaintTiming) await context.addInitScript(REMOVE_PAINT_TIMING);
  if (opts.sampleFrames) await context.addInitScript(FRAME_SAMPLER);
  await context.route("**/*", (route) =>
    isAllowedCrossBrowserUrl(route.request().url(), baseUrl) ? route.continue() : route.abort()
  );
  return context;
}

const HIDDEN_BUT_VISIBLE = () =>
  [...document.querySelectorAll(".reveal")]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      if (!r.height) return false;
      const shown = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
      return shown / r.height > 0.25 && getComputedStyle(el).opacity !== "1";
    })
    .map((el) => el.className);

const FLAT = (t) => t === "matrix(0, 0, 0, 1, 0, 0)" || t === "none";

function buildEngineTasks(engine, browser, baseUrl) {
  const tasks = [
    // -- capability probe, printed so a future failure has context
    {
      label: "capability probe",
      phase: "static",
      run: async ({ check, log }) => {
        const context = await makeContext(browser, baseUrl);
        try {
          const page = await context.newPage();
          await page.goto(`${baseUrl}/about.html`, { waitUntil: "domcontentloaded" });
          const features = await page.evaluate(() => ({
            ua: navigator.userAgent.slice(0, 52),
            paintTiming: (() => {
              try {
                return (PerformanceObserver.supportedEntryTypes || []).includes("paint");
              } catch (e) {
                return "err";
              }
            })(),
            cssNesting: (() => {
              try {
                return CSS.supports("selector(&)");
              } catch (e) {
                return "unknown";
              }
            })(),
            focusVisible: (() => {
              try {
                return CSS.supports("selector(:focus-visible)");
              } catch (e) {
                return "unknown";
              }
            })(),
            io: "IntersectionObserver" in window
          }));
          log(`   features: ${JSON.stringify(features)}`);
          check(`${engine.name}: IntersectionObserver available`, features.io === true, "missing");
          const spoofed = await page.evaluate(() => navigator.webdriver === false);
          check(
            `${engine.name}: reveal logic actually ran (webdriver spoof holding)`,
            spoofed,
            "navigator.webdriver is true, main.js skipped the observer"
          );
        } finally {
          await context.close().catch(() => {});
        }
      }
    },

    // -- 1. the original bug: main.js never arrives
    {
      label: "main.js blocked",
      phase: "exclusive",
      ignoreExpectedError: isExpectedBlockedMainJsError,
      run: async ({ check }) => {
        const context = await makeContext(browser, baseUrl);
        try {
          const page = await context.newPage();
          let intercepted = false;
          await page.route("**/main.js*", (r) => {
            intercepted = true;
            r.abort();
          });
          await page.goto(`${baseUrl}/about.html`, { waitUntil: "domcontentloaded" });
          await waitUntil(() => intercepted, { timeout: 5000, interval: 25 }).catch(() => {});
          await waitForCondition(
            page,
            () => Boolean(document.querySelector(".about-founder .reveal")),
            {
              timeout: 5000
            }
          ).catch(() => {});
          await waitForAnimationFrames(page, 2);
          const story = await page.evaluate(() => {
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
            `${engine.name}: main.js interception actually fired`,
            intercepted,
            "service worker bypassed the route?"
          );
          check(
            `${engine.name}: about.html renders with main.js blocked`,
            story.opacity === "1" && story.words > 50,
            `opacity=${story.opacity} words=${story.words}`
          );
        } finally {
          await context.close().catch(() => {});
        }
      }
    }
  ];

  // -- 2. slow main.js, with and without paint timing
  for (const variant of [
    { label: "slow main.js", killPaintTiming: false },
    { label: "slow main.js, no Paint Timing API", killPaintTiming: true }
  ]) {
    tasks.push({
      label: variant.label,
      phase: "exclusive",
      run: async ({ check }) => {
        const context = await makeContext(browser, baseUrl, {
          sampleFrames: true,
          killPaintTiming: variant.killPaintTiming
        });
        try {
          const page = await context.newPage();
          await page.route("**/main.js*", async (r) => {
            await waitForIntentionalCooldown(
              1500,
              "simulate slow-network main.js arrival after initial paint"
            );
            r.continue();
          });
          await page.goto(`${baseUrl}/about.html`, { waitUntil: "domcontentloaded" });
          await waitForCondition(
            page,
            () =>
              window.__sampleCount > 0 &&
              document.querySelectorAll(".reveal-armed:not(.in)").length > 0,
            { timeout: 10000 }
          ).catch(() => {});
          await waitForAnimationFrames(page, 4);
          const result = await page.evaluate(() => {
            const el = document.querySelector(".about-founder .reveal");
            return {
              min: window.__minOpacity,
              samples: window.__sampleCount,
              story: el ? getComputedStyle(el).opacity : null,
              armed: document.querySelectorAll(".reveal-armed:not(.in)").length
            };
          });
          const hidden = await page.evaluate(HIDDEN_BUT_VISIBLE);
          check(
            `${engine.name}: ${variant.label} -- opacity was actually sampled`,
            result.samples > 0,
            "the frame sampler saw no on-screen .reveal content, so the check below proves nothing"
          );
          check(
            `${engine.name}: ${variant.label} -- on-screen content never blinked out`,
            result.min > 0.9,
            `min opacity ${result.min}`
          );
          check(
            `${engine.name}: ${variant.label} -- story visible, nothing on screen hidden`,
            result.story === "1" && hidden.length === 0,
            `story=${result.story} hidden=[${hidden.join(", ")}]`
          );
          check(
            `${engine.name}: ${variant.label} -- scroll animation still armed below the fold`,
            result.armed > 0,
            `${result.armed} armed`
          );
        } finally {
          await context.close().catch(() => {});
        }
      }
    });
  }

  // -- 3. below-fold reveals fire on scroll, nothing strands
  tasks.push({
    label: "below-fold reveals",
    phase: "exclusive",
    run: async ({ check }) => {
      const context = await makeContext(browser, baseUrl);
      try {
        const page = await context.newPage();
        await page.goto(`${baseUrl}/about.html`, { waitUntil: "domcontentloaded" });
        await waitForCondition(
          page,
          () => document.querySelectorAll(".reveal-armed:not(.in)").length > 0,
          { timeout: 5000 }
        ).catch(() => {});
        const armed = await page.evaluate(
          () => document.querySelectorAll(".reveal-armed:not(.in)").length
        );
        check(`${engine.name}: below-fold content armed to animate`, armed > 0, `${armed} armed`);
        /* Step down the page the way a reader does, but make every step a
           position the engine has actually rendered. The page sets
           `scroll-behavior: smooth`, so a bare scrollTo() starts an animation
           and each later call retargets it: where the viewport is at any
           instant, and how many frames it paints on the way, is up to the
           engine and the machine. On CI WebKit the sweep crossed the second
           story section between two frames, the observer was never asked about
           it, and the run failed with two reveals "stuck" that were sitting
           above the viewport, never having been on screen (0 in every local
           run). That is the sweep outrunning the renderer, not content
           stranded in front of a reader. So: jump instantly, then wait for two
           animation frames at that position before moving on. Intersection
           observations are taken in the rendering update and delivered before
           the next one, so two frames is exactly "the observer has seen this
           position". The step count follows the live document height, because
           a page that grows after the first measurement would otherwise never
           be swept to its end. */
        const renderedFrame = () =>
          page.evaluate(
            () =>
              new Promise((resolve) => {
                const giveUp = setTimeout(() => resolve(false), 3000);
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    clearTimeout(giveUp);
                    resolve(true);
                  })
                );
              })
          );
        let framesMissed = 0;
        let steps = 0;
        for (let y = 0; ; y += 400) {
          await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
          if (!(await renderedFrame())) framesMissed++;
          await waitForAnimationFrames(page, 2);
          steps++;
          const height = await page.evaluate(() => document.documentElement.scrollHeight);
          if (y >= height || steps > 200) break;
        }
        check(
          `${engine.name}: every scroll step was rendered before the next`,
          framesMissed === 0 && steps > 1,
          `${framesMissed} of ${steps} steps never produced a frame`
        );
        /* A reveal still fading in is not stranded. A fixed 900ms wait read
           mid-transition opacity as "stuck" on a slow CI WebKit. Poll instead,
           up to 5s: anything still below full opacity after that is genuinely
           stranded, and the failure names it and says where it sits relative
           to the viewport, which is what tells a hidden-in-view bug apart
           from an element the sweep never showed. */
        const listStuck = () =>
          page.evaluate(() =>
            [...document.querySelectorAll(".reveal")]
              .filter(
                (el) =>
                  el.getBoundingClientRect().height > 0 && getComputedStyle(el).opacity !== "1"
              )
              .map((el) => {
                const r = el.getBoundingClientRect();
                const where =
                  r.bottom <= 0
                    ? "above viewport"
                    : r.top >= window.innerHeight
                      ? "below viewport"
                      : "in view";
                return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${[...el.classList].join(".")} (opacity ${getComputedStyle(el).opacity}, ${where})`;
              })
          );
        await waitForCondition(
          page,
          () =>
            [...document.querySelectorAll(".reveal")].every(
              (el) =>
                el.getBoundingClientRect().height === 0 || getComputedStyle(el).opacity === "1"
            ),
          { timeout: 5000, polling: 100 }
        ).catch(() => {});
        const stuck = await listStuck();
        check(
          `${engine.name}: every reveal fires once scrolled past`,
          stuck.length === 0,
          `${stuck.length} stuck after 5s: ${stuck.join(", ")}`
        );
      } finally {
        await context.close().catch(() => {});
      }
    }
  });

  // -- 4. pride underline is a hover affordance, not a page-load badge
  tasks.push({
    label: "pride underline hover",
    phase: "exclusive",
    run: async ({ check }) => {
      const context = await makeContext(browser, baseUrl);
      try {
        const page = await context.newPage();
        // about.html is where "Our Story" is the current page, so this also
        // proves the active link no longer carries a permanent underline.
        // Wait for full load, web fonts, and two painted frames so font swaps
        // cannot shift the link out from under the pointer during hover.
        await page.goto(`${baseUrl}/about.html`, { waitUntil: "load" });
        await waitForFontsReady(page, { timeout: 3000, frames: 2 });
        const atRest = await page.evaluate(() =>
          [...document.querySelectorAll(".nav-links a")].map(
            (a) => getComputedStyle(a, "::after").transform
          )
        );
        /* every() is true of an empty array, so if `.nav-links a` ever stopped
           matching -- a renamed class, a restructured header -- "flat on every
           link" would pass having examined no links at all. Assert there are
           links before asserting anything about them. */
        check(
          `${engine.name}: nav links found to test`,
          atRest.length >= 3,
          `${atRest.length} matched .nav-links a -- the selector is stale, so the check below proves nothing`
        );
        check(
          `${engine.name}: underline flat at rest on every link incl. current page`,
          atRest.length >= 3 && atRest.every(FLAT),
          JSON.stringify(atRest)
        );
        const readHoverState = () =>
          page.evaluate(() => {
            const links = [...document.querySelectorAll(".nav-links a")];
            const shop = links.find((a) => a.textContent.trim() === "Shop");
            return {
              shop: getComputedStyle(shop, "::after").transform,
              matchesHover: shop.matches(":hover"),
              others: links
                .filter((a) => a !== shop)
                .map((a) => getComputedStyle(a, "::after").transform)
            };
          });
        await page.hover('.nav-links a[href="shop.html"]');
        let hovered = await readHoverState();
        let rehovered = false;
        if (hovered.shop !== "matrix(1, 0, 0, 1, 0, 0)") {
          await waitUntil(
            async () => {
              hovered = await readHoverState();
              if (hovered.shop === "matrix(1, 0, 0, 1, 0, 0)") return true;
              if (!hovered.matchesHover && !rehovered) {
                rehovered = true;
                await page.hover('.nav-links a[href="shop.html"]');
              }
              return false;
            },
            { timeout: 3000, interval: 50 }
          ).catch(() => {});
          hovered = await readHoverState();
        }
        check(
          `${engine.name}: hovered link draws the underline`,
          hovered.shop === "matrix(1, 0, 0, 1, 0, 0)",
          `${hovered.shop} (matchesHover=${hovered.matchesHover})`
        );
        check(
          `${engine.name}: other links stay flat while hovering`,
          hovered.others.length > 0 && hovered.others.every(FLAT),
          `${hovered.others.length} other links: ${JSON.stringify(hovered.others)}`
        );
      } finally {
        await context.close().catch(() => {});
      }
    }
  });

  // -- 5. mobile nav drawer anchors flush below .site-header (with and without backdrop-filter)
  tasks.push({
    label: "mobile nav drawer",
    phase: "static",
    run: async ({ check }) => {
      const context = await makeContext(browser, baseUrl, {
        device: { viewport: { width: 390, height: 844 } }
      });
      try {
        const page = await context.newPage();
        await page.goto(`${baseUrl}/index.html`, { waitUntil: "load" });
        await waitForCondition(page, () => Boolean(document.querySelector(".nav-toggle")), {
          timeout: 5000
        });
        await waitForAnimationFrames(page, 2);
        await page.click(".nav-toggle");
        await page.waitForSelector(".nav-links.open", { timeout: 5000 });
        await page.waitForFunction(
          () => {
            const nav = document.querySelector(".nav-links.open");
            if (!nav) return false;
            const cs = getComputedStyle(nav);
            return (
              cs.visibility === "visible" &&
              cs.opacity === "1" &&
              (cs.transform === "none" || cs.transform === "matrix(1, 0, 0, 1, 0, 0)")
            );
          },
          { timeout: 3000 }
        );

        const measureDrawer = () =>
          page.evaluate(() => {
            const header = document.querySelector(".site-header");
            const nav = document.querySelector(".nav-links");
            if (!header || !nav) return null;
            const h = header.getBoundingClientRect();
            const n = nav.getBoundingClientRect();
            const cs = getComputedStyle(nav);
            return {
              open: nav.classList.contains("open"),
              position: cs.position,
              visibility: cs.visibility,
              opacity: cs.opacity,
              headerBottom: Math.round(h.bottom * 10) / 10,
              navTop: Math.round(n.top * 10) / 10,
              navLeft: Math.round(n.left * 10) / 10,
              navRight: Math.round(n.right * 10) / 10,
              navBottom: Math.round(n.bottom * 10) / 10,
              navHeight: Math.round(n.height * 10) / 10,
              viewportW: window.innerWidth,
              viewportH: window.innerHeight
            };
          });

        const normal = await measureDrawer();
        const isFlush = (g) =>
          !!g &&
          g.open &&
          g.visibility === "visible" &&
          g.opacity === "1" &&
          Math.abs(g.navTop - g.headerBottom) <= 2 &&
          g.navLeft <= 1 &&
          g.navRight >= g.viewportW - 1 &&
          g.navHeight > 100 &&
          g.navBottom <= g.viewportH + 1;

        check(
          `${engine.name}: mobile .nav-links.open sits flush below .site-header`,
          isFlush(normal),
          JSON.stringify(normal)
        );

        // Simulate Safari < 18 / unsupported backdrop-filter on .site-header:
        // the drawer must stay anchored flush under the header, not jump to 100vh.
        await page.addStyleTag({
          content:
            ".site-header { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }"
        });
        await waitForAnimationFrames(page, 2);
        const noBackdrop = await measureDrawer();
        check(
          `${engine.name}: mobile .nav-links.open stays flush below .site-header without backdrop-filter`,
          isFlush(noBackdrop),
          JSON.stringify(noBackdrop)
        );
      } finally {
        await context.close().catch(() => {});
      }
    }
  });

  // -- 6a. /admin tablet (768x1024) bottom inset
  tasks.push({
    label: "admin tablet bottom inset",
    phase: "static",
    run: async ({ check }) => {
      const tabletCtx = await makeContext(browser, baseUrl, {
        device: { viewport: { width: 768, height: 1024 }, hasTouch: true }
      });
      try {
        const tabletPage = await tabletCtx.newPage();
        await tabletPage.goto(`${baseUrl}/admin/index.html`, { waitUntil: "load" });
        await waitForCondition(
          tabletPage,
          () =>
            Boolean(
              document.getElementById("fulfillment-toggle") &&
              document.getElementById("cms-overlay-dock")
            ),
          { timeout: 5000 }
        ).catch(() => {});
        await waitForAnimationFrames(tabletPage, 2);
        const tabletMetrics = await tabletPage.evaluate(() => {
          const fulfillment = document.getElementById("fulfillment-toggle");
          const dock = document.getElementById("cms-overlay-dock");
          if (!fulfillment || !dock) return null;
          fulfillment.hidden = false;
          const fulfillmentBottom = parseFloat(getComputedStyle(fulfillment).bottom) || 0;
          const dockBottom = parseFloat(getComputedStyle(dock).bottom) || 0;
          const supportsDvh = typeof CSS !== "undefined" && CSS.supports("height", "100dvh");
          return { fulfillmentBottom, dockBottom, supportsDvh };
        });
        check(
          `${engine.name}: /admin at 768x1024 uses 14px bottom inset (no mobile bottom-nav gap)`,
          !!tabletMetrics &&
            Math.abs(tabletMetrics.fulfillmentBottom - 14) <= 1.5 &&
            Math.abs(tabletMetrics.dockBottom - 14) <= 1.5 &&
            tabletMetrics.supportsDvh,
          JSON.stringify(tabletMetrics)
        );
      } finally {
        await tabletCtx.close().catch(() => {});
      }
    }
  });

  // -- 6b. /admin landscape (667x375) #unsaved-guard-dialog containment
  tasks.push({
    label: "admin landscape dialog containment",
    phase: "static",
    run: async ({ check }) => {
      const landscapeCtx = await makeContext(browser, baseUrl, {
        device: { viewport: { width: 667, height: 375 }, hasTouch: true }
      });
      try {
        const landscapePage = await landscapeCtx.newPage();
        await landscapePage.goto(`${baseUrl}/admin/index.html`, { waitUntil: "load" });
        await waitForCondition(
          landscapePage,
          () => Boolean(document.getElementById("unsaved-guard-dialog")),
          { timeout: 5000 }
        ).catch(() => {});
        await waitForAnimationFrames(landscapePage, 2);
        const landscapeMetrics = await landscapePage.evaluate(() => {
          const dlg = document.getElementById("unsaved-guard-dialog");
          if (!dlg) return null;
          if (!dlg.open && typeof dlg.showModal === "function") dlg.showModal();
          const rect = dlg.getBoundingClientRect();
          const cs = getComputedStyle(dlg);
          const btnHeights = Array.from(dlg.querySelectorAll(".unsaved-guard-btn")).map(
            (b) => b.getBoundingClientRect().height
          );
          if (dlg.open && typeof dlg.close === "function") dlg.close();
          return {
            height: Math.round(rect.height * 10) / 10,
            innerHeight: window.innerHeight,
            overflowY: cs.overflowY,
            btnCount: btnHeights.length,
            minBtnHeight: btnHeights.length ? Math.min(...btnHeights) : 0
          };
        });
        check(
          `${engine.name}: /admin #unsaved-guard-dialog fits 667x375 with overflow-y: auto and >=44px buttons`,
          !!landscapeMetrics &&
            landscapeMetrics.height > 0 &&
            landscapeMetrics.height <= landscapeMetrics.innerHeight &&
            (landscapeMetrics.overflowY === "auto" || landscapeMetrics.overflowY === "scroll") &&
            landscapeMetrics.btnCount === 3 &&
            landscapeMetrics.minBtnHeight >= 43.5,
          JSON.stringify(landscapeMetrics)
        );
      } finally {
        await landscapeCtx.close().catch(() => {});
      }
    }
  });

  return tasks;
}

/* The real-world worst case for the original bug: a phone on a slow
   connection. Mobile Safari is the engine no other suite here covers. */
const MOBILE_PROFILES = [
  {
    name: "Mobile Safari",
    engineName: "WebKit",
    device: "iPhone 14"
  },
  {
    name: "Mobile Chrome",
    engineName: "Chromium",
    device: "Pixel 7"
  }
];

async function runMobileProfile(browser, profile, baseUrl, check, log) {
  const descriptor = playwright.devices[profile.device];
  if (!descriptor) {
    check(`${profile.name}: device profile available`, false, `${profile.device} unknown`);
    return;
  }
  const device = Object.assign({}, descriptor);
  delete device.defaultBrowserType;
  const context = await makeContext(browser, baseUrl, { device, sampleFrames: true });
  try {
    const page = await context.newPage();
    await page.route("**/main.js*", async (r) => {
      await waitForIntentionalCooldown(
        1500,
        "simulate slow-network main.js arrival on mobile profile"
      );
      r.continue();
    });
    await page.goto(`${baseUrl}/about.html`, { waitUntil: "domcontentloaded" });
    await waitForCondition(
      page,
      () =>
        window.__sampleCount > 0 &&
        document.querySelectorAll(".reveal-armed:not(.in)").length > 0 &&
        Boolean(document.querySelector(".nav-toggle")),
      { timeout: 10000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 4);
    const result = await page.evaluate(() => ({
      min: window.__minOpacity,
      story: getComputedStyle(document.querySelector(".about-founder .reveal")).opacity,
      hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
      width: window.innerWidth
    }));
    log(`   ${profile.name} (${result.width}px): min opacity ${result.min.toFixed(2)}`);
    check(
      `${profile.name}: content never hidden on a slow load`,
      result.min > 0.9 && result.story === "1",
      `min ${result.min} story ${result.story}`
    );
    check(`${profile.name}: no horizontal overflow`, !result.hScroll, "page scrolls sideways");

    await page.click(".nav-toggle");
    await page.waitForSelector(".nav-links.open", { timeout: 5000 });
    await page.waitForFunction(
      () => {
        const nav = document.querySelector(".nav-links.open");
        if (!nav) return false;
        const cs = getComputedStyle(nav);
        return (
          cs.visibility === "visible" &&
          cs.opacity === "1" &&
          (cs.transform === "none" || cs.transform === "matrix(1, 0, 0, 1, 0, 0)")
        );
      },
      { timeout: 3000 }
    );
    const drawer = await page.evaluate(() => {
      const header = document.querySelector(".site-header");
      const nav = document.querySelector(".nav-links");
      if (!header || !nav) return null;
      const h = header.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      const cs = getComputedStyle(nav);
      return {
        open: nav.classList.contains("open"),
        visibility: cs.visibility,
        opacity: cs.opacity,
        headerBottom: Math.round(h.bottom * 10) / 10,
        navTop: Math.round(n.top * 10) / 10,
        navBottom: Math.round(n.bottom * 10) / 10,
        navHeight: Math.round(n.height * 10) / 10,
        viewportH: window.innerHeight
      };
    });
    check(
      `${profile.name}: mobile .nav-links.open sits flush below .site-header`,
      !!drawer &&
        drawer.open &&
        drawer.visibility === "visible" &&
        drawer.opacity === "1" &&
        Math.abs(drawer.navTop - drawer.headerBottom) <= 2 &&
        drawer.navHeight > 100 &&
        drawer.navBottom <= drawer.viewportH + 1,
      JSON.stringify(drawer)
    );
  } finally {
    await context.close().catch(() => {});
  }
}

async function executeEngineBundle(engine, attachedProfiles, baseUrl) {
  const engineBucket = createBucket(`\n### ${engine.name}`);
  const profileBuckets = new Map(
    attachedProfiles.map((profile) => [
      profile.name,
      createBucket(`\n### ${profile.name} (device profile)`)
    ])
  );

  let browser;
  try {
    browser = wrapBrowserWithErrorCollector(await engine.type().launch(engine.options()));
  } catch (e) {
    const reason = e.message.split("\n")[0];
    engineBucket.check(
      `${engine.name}: engine available and usable`,
      false,
      `${reason} -- run: npx playwright install --with-deps chromium firefox webkit`
    );
    for (const profile of attachedProfiles) {
      profileBuckets
        .get(profile.name)
        .check(
          `${profile.name}: device profile available and usable`,
          false,
          `${engine.name} launch failed: ${reason}`
        );
    }
    return {
      engineResult: engineBucket.toResult(engine.name),
      profileResults: attachedProfiles.map((profile) =>
        profileBuckets.get(profile.name).toResult(profile.name)
      )
    };
  }

  try {
    const staticSemaphore = createSemaphore(STATIC_CONTEXT_CONCURRENCY);
    const desktopTasks = buildEngineTasks(engine, browser, baseUrl);
    const desktopBuckets = desktopTasks.map(() => createBucket());

    const runDesktopTask = async (task, idx) => {
      try {
        await task.run(desktopBuckets[idx]);
      } catch (e) {
        desktopBuckets[idx].check(
          `${engine.name}: ${task.label} completed`,
          false,
          `${e.message.split("\n")[0]}`
        );
      }
    };

    const indexedTasks = desktopTasks.map((task, idx) => ({ task, idx }));
    const staticTasks = indexedTasks.filter(({ task }) => task.phase === "static");
    const exclusiveTasks = indexedTasks.filter(({ task }) => task.phase !== "static");

    // Run lightweight static checks first (max 2 local / 1 CI), never overlapping
    // rAF/hover/timing-sensitive sections.
    await Promise.allSettled(
      staticTasks.map(({ task, idx }) => staticSemaphore.run(() => runDesktopTask(task, idx)))
    );
    const staticErrors = browser.consumeErrors();
    engineBucket.check(
      `${engine.name}: static desktop checks -- no runtime or asset errors`,
      staticErrors.length === 0,
      staticErrors.map(formatCollectedError).join("; ")
    );

    // Run all rAF/hover/timing-sensitive desktop sections and mobile profiles
    // strictly sequentially (1 active context per engine process).
    for (const { task, idx } of exclusiveTasks) {
      await runDesktopTask(task, idx);
      const rawErrors = browser.consumeErrors();
      const taskErrors =
        typeof task.ignoreExpectedError === "function"
          ? rawErrors.filter((entry) => !task.ignoreExpectedError(entry))
          : rawErrors;
      desktopBuckets[idx].check(
        `${engine.name}: ${task.label} -- no runtime or asset errors`,
        taskErrors.length === 0,
        taskErrors.map(formatCollectedError).join("; ")
      );
    }

    for (const profile of attachedProfiles) {
      const bucket = profileBuckets.get(profile.name);
      try {
        await runMobileProfile(browser, profile, baseUrl, bucket.check, bucket.log);
      } catch (e) {
        bucket.check(
          `${profile.name}: device profile available and usable`,
          false,
          `${e.message.split("\n")[0]}`
        );
      }
      const profileErrors = browser.consumeErrors();
      bucket.check(
        `${profile.name}: no runtime or asset errors`,
        profileErrors.length === 0,
        profileErrors.map(formatCollectedError).join("; ")
      );
    }

    const engineResult = engineBucket.toResult(engine.name);
    for (const bucket of desktopBuckets) {
      const part = bucket.toResult(engine.name);
      engineResult.lines.push(...part.lines);
      engineResult.passed += part.passed;
      engineResult.failures.push(...part.failures);
    }

    return {
      engineResult,
      profileResults: attachedProfiles.map((profile) =>
        profileBuckets.get(profile.name).toResult(profile.name)
      )
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

(async () => {
  console.log(
    "Starting parallel cross-browser gate (Chromium, Firefox, WebKit, Mobile Safari, Mobile Chrome)..."
  );
  const server = await startStaticServer({ root: ROOT, port: 0 });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const bundles = await Promise.all(
      ENGINES.map((engine) =>
        executeEngineBundle(
          engine,
          MOBILE_PROFILES.filter((profile) => profile.engineName === engine.name),
          baseUrl
        )
      )
    );

    const engineResultsByName = new Map(
      bundles.map((bundle) => [bundle.engineResult.name, bundle.engineResult])
    );
    const profileResultsByName = new Map();
    for (const bundle of bundles) {
      for (const profileResult of bundle.profileResults) {
        profileResultsByName.set(profileResult.name, profileResult);
      }
    }

    const orderedResults = [
      ...ENGINES.map((engine) => engineResultsByName.get(engine.name)),
      ...MOBILE_PROFILES.map((profile) => profileResultsByName.get(profile.name))
    ];

    let totalPassed = 0;
    const allFailures = [];

    orderedResults.forEach((res) => {
      console.log(res.lines.join("\n"));
      totalPassed += res.passed;
      allFailures.push(...res.failures);
    });

    console.log("\n" + "=".repeat(50));
    if (allFailures.length) {
      console.log(
        `Cross-browser gate FAILED: ${allFailures.length} check(s) failed, ${totalPassed} passed.`
      );
      allFailures.forEach((f) => console.log(`  - ${f}`));
      console.log("=".repeat(50));
      process.exit(1);
    }
    console.log(
      `Cross-browser gate PASSED: ${totalPassed} checks across 3 engines + 2 device profiles.`
    );
    console.log("=".repeat(50));
  } finally {
    await new Promise((r) => server.close(r));
  }
})().catch((err) => {
  console.error("Cross-browser gate crashed:", err);
  process.exit(1);
});

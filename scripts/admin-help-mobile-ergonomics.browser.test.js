/**
 * @fileoverview Browser regression suite for admin/help.html mobile ergonomics:
 *   - viewport-fit=cover meta tag
 *   - sticky top bar with .back and #top anchor that stays pinned on scroll
 *   - >= 44px touch targets for .back, .back-to-top, and all nav a links
 *   - section[id] anchor jumps clearing the sticky top bar
 *   - #top anchor returning to the top of the page
 *   - :focus-visible outline in both light and dark color schemes
 *   - prefers-reduced-motion: reduce preserving instant scroll behavior
 *   - zero horizontal overflow at mobile (375x812) and desktop (1280x800)
 *
 * Auto-discovered by scripts/run-integration-tests.js via the *.browser.test.js
 * naming contract.
 *
 * Run: node scripts/admin-help-mobile-ergonomics.browser.test.js
 */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT_DIR = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const failures = [];

function check(description, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${description}`);
  } else {
    failed++;
    const msg = `  ✗ ${description}${detail ? ` -- ${detail}` : ""}`;
    console.error(msg);
    failures.push(msg);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openHelpPage(browser, baseUrl, viewport) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    isMobile: !!viewport.isMobile,
    hasTouch: !!viewport.hasTouch
  });
  await page.goto(`${baseUrl}/admin/help.html`, {
    waitUntil: "networkidle2",
    timeout: 30000
  });
  return { context, page };
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT_DIR), 0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const launchOpts = {
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  let browser;
  try {
    browser = await puppeteer.launch(launchOpts);

    // 1. Mobile (375x812) layout, touch targets, sticky bar, anchor jumps, and focus rings
    {
      const { context, page } = await openHelpPage(browser, baseUrl, {
        width: 375,
        height: 812,
        isMobile: true,
        hasTouch: true
      });
      try {
        const metrics = await page.evaluate(() => {
          const viewportMeta = document.querySelector('meta[name="viewport"]');
          const topBar = document.querySelector(".top-bar");
          const backLink = document.querySelector(".top-bar .back");
          const topLink = document.querySelector('.top-bar a[href="#top"]');
          const navLinks = Array.from(document.querySelectorAll("nav a"));

          const topBarStyle = topBar ? getComputedStyle(topBar) : null;
          const topBarRect = topBar ? topBar.getBoundingClientRect() : null;
          const backRect = backLink ? backLink.getBoundingClientRect() : null;
          const topRect = topLink ? topLink.getBoundingClientRect() : null;

          return {
            viewportContent: viewportMeta ? viewportMeta.getAttribute("content") || "" : "",
            hasTopId: Boolean(document.getElementById("top")),
            topBarPosition: topBarStyle ? topBarStyle.position : "",
            topBarTop: topBarStyle ? topBarStyle.top : "",
            topBarHeight: topBarRect ? topBarRect.height : 0,
            backRect: backRect
              ? {
                  width: backRect.width,
                  height: backRect.height,
                  right: backRect.right
                }
              : null,
            topRect: topRect
              ? {
                  width: topRect.width,
                  height: topRect.height,
                  left: topRect.left
                }
              : null,
            navLinkCount: navLinks.length,
            navLinks: navLinks.map((a) => {
              const r = a.getBoundingClientRect();
              return {
                href: a.getAttribute("href"),
                width: r.width,
                height: r.height
              };
            }),
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });

        check(
          "[375x812] viewport meta includes viewport-fit=cover",
          metrics.viewportContent.includes("viewport-fit=cover"),
          metrics.viewportContent
        );
        check("[375x812] document defines id='top'", metrics.hasTopId);
        check(
          "[375x812] sticky top bar uses position: sticky; top: 0px",
          metrics.topBarPosition === "sticky" && metrics.topBarTop === "0px",
          `${metrics.topBarPosition} / ${metrics.topBarTop}`
        );
        check(
          "[375x812] .back meets >= 44x44px touch target floor",
          Boolean(metrics.backRect) &&
            metrics.backRect.height >= 44 &&
            metrics.backRect.width >= 44,
          JSON.stringify(metrics.backRect)
        );
        check(
          "[375x812] Top anchor meets >= 44x44px touch target floor",
          Boolean(metrics.topRect) && metrics.topRect.height >= 44 && metrics.topRect.width >= 44,
          JSON.stringify(metrics.topRect)
        );
        check(
          "[375x812] .back and Top anchor do not overlap in sticky bar",
          Boolean(metrics.backRect && metrics.topRect) &&
            metrics.backRect.right <= metrics.topRect.left + 0.5,
          JSON.stringify({ back: metrics.backRect, top: metrics.topRect })
        );
        check(
          `[375x812] at least 15 nav a links exist (found ${metrics.navLinkCount})`,
          metrics.navLinkCount >= 15
        );
        const shortNavLinks = metrics.navLinks.filter((l) => l.height < 44);
        check(
          `[375x812] all ${metrics.navLinkCount} nav a links are >= 44px tall`,
          metrics.navLinkCount >= 15 && shortNavLinks.length === 0,
          JSON.stringify(shortNavLinks)
        );
        check(
          "[375x812] zero horizontal overflow",
          metrics.scrollWidth <= metrics.innerWidth,
          `${metrics.scrollWidth} > ${metrics.innerWidth}`
        );

        // Emulate reduced motion for deterministic instant anchor jumps
        await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
        const reducedMotionBehavior = await page.evaluate(
          () => getComputedStyle(document.documentElement).scrollBehavior
        );
        check(
          "[375x812] prefers-reduced-motion: reduce keeps instant scroll-behavior: auto",
          reducedMotionBehavior === "auto",
          reducedMotionBehavior
        );

        // Click a deep TOC section link and confirm sticky bar stays pinned and does not cover heading
        await page.click('nav a[href="#ship"]');
        await sleep(150);
        const afterSectionJump = await page.evaluate(() => {
          const topBar = document.querySelector(".top-bar");
          const section = document.getElementById("ship");
          const heading = section ? section.querySelector("h2") : null;
          return {
            scrollY: window.scrollY,
            topBarTop: topBar ? topBar.getBoundingClientRect().top : -1,
            topBarBottom: topBar ? topBar.getBoundingClientRect().bottom : -1,
            sectionTop: section ? section.getBoundingClientRect().top : -1,
            headingTop: heading ? heading.getBoundingClientRect().top : -1
          };
        });
        check(
          "[375x812] sticky top bar stays pinned at top=0 after scrolling to #ship",
          afterSectionJump.scrollY > 500 && Math.abs(afterSectionJump.topBarTop) <= 1,
          JSON.stringify(afterSectionJump)
        );
        check(
          "[375x812] #ship heading clears the sticky top bar after anchor jump",
          afterSectionJump.headingTop >= afterSectionJump.topBarBottom - 1,
          JSON.stringify(afterSectionJump)
        );

        // Click Top anchor and confirm scroll returns to 0
        await page.click('.top-bar a[href="#top"]');
        await sleep(150);
        const scrollAfterTop = await page.evaluate(() => window.scrollY);
        check(
          "[375x812] clicking Top anchor returns page to scrollY === 0",
          scrollAfterTop === 0,
          `scrollY=${scrollAfterTop}`
        );

        // Verify :focus-visible outline in both light and dark modes via keyboard Tab
        for (const scheme of ["light", "dark"]) {
          await page.emulateMediaFeatures([
            { name: "prefers-color-scheme", value: scheme },
            { name: "prefers-reduced-motion", value: "reduce" }
          ]);
          await page.evaluate(() => {
            if (document.activeElement && document.activeElement.blur) {
              document.activeElement.blur();
            }
          });
          // Tab to .back, then .back-to-top, then first nav a
          const focusResults = [];
          for (let i = 0; i < 3; i++) {
            await page.keyboard.press("Tab");
            const active = await page.evaluate(() => {
              const el = document.activeElement;
              const style = el ? getComputedStyle(el) : null;
              return {
                tag: el ? el.tagName : "",
                cls: el ? el.className : "",
                href: el ? el.getAttribute("href") : "",
                matchesFocusVisible: el ? el.matches(":focus-visible") : false,
                outlineStyle: style ? style.outlineStyle : "",
                outlineWidth: style ? style.outlineWidth : "",
                outlineOffset: style ? style.outlineOffset : ""
              };
            });
            focusResults.push(active);
          }
          const allFocused =
            focusResults.length === 3 &&
            focusResults.every(
              (r) =>
                r.tag === "A" &&
                r.matchesFocusVisible &&
                r.outlineStyle === "solid" &&
                r.outlineWidth === "2px" &&
                r.outlineOffset === "2px"
            );
          check(
            `[375x812] ${scheme} mode :focus-visible applies 2px solid outline with 2px offset on .back, Top, and nav a`,
            allFocused,
            JSON.stringify(focusResults)
          );
        }
      } finally {
        await context.close();
      }
    }

    // 2. Desktop (1280x800) sanity check
    {
      const { context, page } = await openHelpPage(browser, baseUrl, {
        width: 1280,
        height: 800,
        isMobile: false,
        hasTouch: false
      });
      try {
        const desktop = await page.evaluate(() => {
          const back = document.querySelector(".top-bar .back");
          const top = document.querySelector('.top-bar a[href="#top"]');
          const navLinks = Array.from(document.querySelectorAll("nav a"));
          return {
            backHeight: back ? back.getBoundingClientRect().height : 0,
            topHeight: top ? top.getBoundingClientRect().height : 0,
            minNavHeight: Math.min(...navLinks.map((a) => a.getBoundingClientRect().height)),
            navCount: navLinks.length,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });
        check(
          "[1280x800] all controls meet >= 44px height with zero horizontal overflow",
          desktop.navCount >= 15 &&
            desktop.backHeight >= 44 &&
            desktop.topHeight >= 44 &&
            desktop.minNavHeight >= 44 &&
            desktop.scrollWidth <= desktop.innerWidth,
          JSON.stringify(desktop)
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

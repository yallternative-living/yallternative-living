/**
 * @fileoverview Browser regression suite verifying Build Your Own Box mobile
 * sticky footer bar, rounded-square checkbox affordance, validation scroll
 * clearance, focus preservation, and zero horizontal overflow across dark and
 * light themes.
 *
 * Run: node scripts/custom-box-mobile-sticky.browser.test.js
 * Optional: node scripts/custom-box-mobile-sticky.browser.test.js --screenshots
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

async function openPage(browser, base, vp, theme) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    isMobile: !!vp.isMobile,
    hasTouch: !!vp.hasTouch
  });
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument((t) => {
    localStorage.setItem("yl-theme", t);
  }, theme);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForSelector("#customBoxCard .custom-box-option", { timeout: 15000 });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(150);
  return { context, page };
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

  const browser = await puppeteer.launch(launchOpts);
  try {
    console.log(
      "\n1. Mobile 375x812 sticky footer, rounded-square checkboxes, and validation scroll"
    );
    for (const theme of ["dark", "light"]) {
      const vp = {
        name: `375x812-${theme}`,
        width: 375,
        height: 812,
        isMobile: true,
        hasTouch: true
      };
      const { context, page } = await openPage(browser, base, vp, theme);
      try {
        const initState = await page.evaluate(() => {
          const sec = document.getElementById("custom-box-section");
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const addBtn = document.getElementById("customBoxAdd");
          const cbs = Array.from(
            document.querySelectorAll(
              '#customBoxCard input[type="checkbox"][name="custom_box_items"]'
            )
          );
          const badges = Array.from(
            document.querySelectorAll("#customBoxCard .custom-box-check-badge")
          );
          const radii = badges.map((b) => parseFloat(getComputedStyle(b).borderTopLeftRadius));
          const secCs = sec ? getComputedStyle(sec) : null;
          const footCs = foot ? getComputedStyle(foot) : null;
          return {
            hasSection: !!sec && !sec.hidden,
            contain: secCs ? secCs.contain : "",
            cbCount: cbs.length,
            badgeCount: badges.length,
            radii,
            footPos: footCs ? footCs.position : "",
            footZ: footCs ? footCs.zIndex : "",
            footBg: footCs ? footCs.backgroundColor : "",
            addBtnHeight: addBtn ? addBtn.getBoundingClientRect().height : 0,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });

        check(
          `[${vp.name}] #custom-box-section renders with eligible checkboxes`,
          initState.hasSection && initState.cbCount >= 3
        );
        check(
          `[${vp.name}] #custom-box-section preserves contain: layout style`,
          initState.contain.includes("layout") && initState.contain.includes("style"),
          `contain=${initState.contain}`
        );
        check(
          `[${vp.name}] every unchecked .custom-box-check-badge is a rounded square (4-6px radius, not circle)`,
          initState.badgeCount > 0 && initState.radii.every((r) => r >= 4 && r <= 6),
          `radii=${initState.radii.slice(0, 4).join(",")}`
        );
        check(
          `[${vp.name}] .custom-box-foot uses position: sticky with z-index: 85`,
          initState.footPos === "sticky" && initState.footZ === "85",
          `position=${initState.footPos} zIndex=${initState.footZ}`
        );
        check(
          `[${vp.name}] #customBoxAdd meets >= 44px touch target height`,
          initState.addBtnHeight >= 44,
          `height=${initState.addBtnHeight}`
        );
        check(
          `[${vp.name}] zero horizontal overflow initially`,
          !initState.overflow,
          `scrollWidth=${initState.scrollWidth} innerWidth=${initState.innerWidth}`
        );

        // Scroll to midpoint of #custom-box-section and verify sticky pinning
        const midMetrics = await page.evaluate(() => {
          const sec = document.getElementById("custom-box-section");
          const r = sec.getBoundingClientRect();
          const targetY = window.scrollY + r.top + r.height * 0.35;
          window.scrollTo({ top: targetY, behavior: "instant" });
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const fr = foot.getBoundingClientRect();
          return {
            footTop: fr.top,
            footBottom: fr.bottom,
            footHeight: fr.height,
            vh: window.innerHeight
          };
        });
        await sleep(100);

        check(
          `[${vp.name}] .custom-box-foot stays pinned to viewport bottom at mid-section scroll`,
          Math.abs(midMetrics.footBottom - midMetrics.vh) <= 2 && midMetrics.footTop >= 0,
          `top=${Math.round(midMetrics.footTop)} bottom=${Math.round(midMetrics.footBottom)} vh=${midMetrics.vh}`
        );
        check(
          `[${vp.name}] .custom-box-foot height <= 120px in empty state`,
          midMetrics.footHeight <= 120,
          `height=${Math.round(midMetrics.footHeight)}px`
        );

        // Pick 3 items (including one with multi-option variants) and verify live updates + focus preservation + checked square badge
        const pickRes = await page.evaluate(() => {
          const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
          const multiIds = new Set(
            products
              .filter(
                (p) =>
                  p &&
                  p.variants &&
                  Array.isArray(p.variants.options) &&
                  p.variants.options.filter((o) => !o.soldOut).length > 1
              )
              .map((p) => p.id)
          );
          const getCbs = () =>
            Array.from(
              document.querySelectorAll(
                '#customBoxCard input[type="checkbox"][name="custom_box_items"]'
              )
            );
          const firstMulti = getCbs().find((cb) => multiIds.has(cb.value));
          const others = getCbs()
            .filter((cb) => !firstMulti || cb.value !== firstMulti.value)
            .slice(0, 2);
          const toPick = [firstMulti, ...others].filter(Boolean).map((cb) => cb.value);

          let focusPreserved = true;
          for (const id of toPick) {
            const cb = document.querySelector(
              `#customBoxCard input[type="checkbox"][value="${CSS.escape(id)}"]`
            );
            if (!cb) return { ok: false, reason: "missing cb " + id };
            cb.click();
            if (!document.activeElement || document.activeElement.value !== id) {
              focusPreserved = false;
            }
          }

          const checkedBadges = Array.from(
            document.querySelectorAll(
              "#customBoxCard .custom-box-option.is-chosen .custom-box-check-badge"
            )
          );
          const checkedRadii = checkedBadges.map((b) =>
            parseFloat(getComputedStyle(b).borderTopLeftRadius)
          );
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const fr = foot.getBoundingClientRect();
          const summaryText =
            document.querySelector("#customBoxCard .custom-box-summary")?.textContent || "";
          const addBtn = document.getElementById("customBoxAdd");
          return {
            ok: true,
            pickedCount: toPick.length,
            hasMulti: !!firstMulti,
            focusPreserved,
            checkedRadii,
            footHeight: fr.height,
            footBottom: fr.bottom,
            vh: window.innerHeight,
            summaryText: summaryText.trim(),
            addEnabled: !!addBtn && !addBtn.disabled,
            overflow: document.documentElement.scrollWidth > window.innerWidth
          };
        });
        await sleep(100);

        check(
          `[${vp.name}] picked 3 items including a variant product`,
          pickRes.ok && pickRes.pickedCount === 3 && pickRes.hasMulti
        );
        check(
          `[${vp.name}] keyboard focus stays on toggled checkbox after each pick`,
          pickRes.focusPreserved
        );
        check(
          `[${vp.name}] checked .custom-box-check-badge remains rounded square (4-6px radius)`,
          pickRes.checkedRadii.length === 3 && pickRes.checkedRadii.every((r) => r >= 4 && r <= 6),
          `radii=${pickRes.checkedRadii.join(",")}`
        );
        check(
          `[${vp.name}] sticky footer updates live count, discount status, and enables #customBoxAdd`,
          pickRes.summaryText.includes("3 of") &&
            pickRes.summaryText.includes("Save") &&
            pickRes.addEnabled,
          `summary="${pickRes.summaryText}" enabled=${pickRes.addEnabled}`
        );
        check(
          `[${vp.name}] .custom-box-foot height <= 120px with 3 items chosen`,
          pickRes.footHeight <= 120,
          `height=${Math.round(pickRes.footHeight)}px`
        );
        check(`[${vp.name}] zero horizontal overflow with 3 items chosen`, !pickRes.overflow);

        if (CAPTURE_SCREENSHOTS) {
          await page.screenshot({ path: `/tmp/custom-box-mobile-sticky-${theme}.png` });
        }

        // Scroll back up to mid-list and tap #customBoxAdd with missing variant choice
        await page.evaluate(() => {
          const sec = document.getElementById("custom-box-section");
          const r = sec.getBoundingClientRect();
          window.scrollTo({ top: window.scrollY + r.top + r.height * 0.2, behavior: "instant" });
        });
        await sleep(100);

        await page.click("#customBoxAdd");
        await sleep(500);

        const valRes = await page.evaluate(() => {
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const grp = document.querySelector("#customBoxCard .custom-box-choice-group.is-missing");
          const err = document.querySelector("#customBoxCard .custom-box-choice-error");
          const fr = foot ? foot.getBoundingClientRect() : null;
          const gr = grp ? grp.getBoundingClientRect() : null;
          const er = err ? err.getBoundingClientRect() : null;
          const active = document.activeElement;
          return {
            errVisible: !!err && !err.hidden && err.textContent.trim().length > 0,
            grpAboveFooter: !!gr && !!fr && gr.top >= 0 && gr.bottom <= fr.top + 2,
            errAboveFooter: !!er && !!fr && er.top >= 0 && er.bottom <= fr.top + 2,
            focusedRadio:
              !!active && active.matches('.custom-box-choice-group.is-missing input[type="radio"]'),
            gr: gr ? { top: Math.round(gr.top), bottom: Math.round(gr.bottom) } : null,
            er: er ? { top: Math.round(er.top), bottom: Math.round(er.bottom) } : null,
            fr: fr ? { top: Math.round(fr.top), bottom: Math.round(fr.bottom) } : null
          };
        });

        check(
          `[${vp.name}] missing variant error banner is visible above sticky footer`,
          valRes.errVisible && valRes.errAboveFooter,
          `err=${JSON.stringify(valRes.er)} foot=${JSON.stringify(valRes.fr)}`
        );
        check(
          `[${vp.name}] missing variant group is scrolled cleanly above sticky footer`,
          valRes.grpAboveFooter,
          `grp=${JSON.stringify(valRes.gr)} foot=${JSON.stringify(valRes.fr)}`
        );
        check(`[${vp.name}] focus moves to required variant radio control`, valRes.focusedRadio);

        if (CAPTURE_SCREENSHOTS && theme === "dark") {
          await page.screenshot({ path: `/tmp/custom-box-mobile-validation-${theme}.png` });
        }

        // Scroll past #custom-box-section to verify sticky footer releases cleanly
        const pastRes = await page.evaluate(() => {
          const footer =
            document.querySelector("footer") || document.getElementById("apothecary-quiz-section");
          if (footer) footer.scrollIntoView({ behavior: "instant", block: "end" });
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const fr = foot.getBoundingClientRect();
          return { footTop: fr.top, footBottom: fr.bottom };
        });
        await sleep(100);

        check(
          `[${vp.name}] scrolling past #custom-box-section releases .custom-box-foot cleanly`,
          pastRes.footBottom <= 0,
          `footTop=${Math.round(pastRes.footTop)} footBottom=${Math.round(pastRes.footBottom)}`
        );
      } finally {
        await context.close();
      }
    }

    console.log("\n2. Mobile 320x568 zero horizontal overflow & compact height");
    for (const theme of ["dark", "light"]) {
      const vp = {
        name: `320x568-${theme}`,
        width: 320,
        height: 568,
        isMobile: true,
        hasTouch: true
      };
      const { context, page } = await openPage(browser, base, vp, theme);
      try {
        const res = await page.evaluate(() => {
          const cbs = Array.from(
            document.querySelectorAll(
              '#customBoxCard input[type="checkbox"][name="custom_box_items"]'
            )
          ).slice(0, 3);
          for (const cb of cbs) cb.click();
          const sec = document.getElementById("custom-box-section");
          const r = sec.getBoundingClientRect();
          window.scrollTo({ top: window.scrollY + r.top + r.height * 0.3, behavior: "instant" });
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const fr = foot.getBoundingClientRect();
          const addBtn = document.getElementById("customBoxAdd");
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            footHeight: fr.height,
            footBottom: fr.bottom,
            vh: window.innerHeight,
            addBtnHeight: addBtn.getBoundingClientRect().height
          };
        });
        check(
          `[${vp.name}] zero horizontal overflow at 320px`,
          res.scrollWidth <= res.innerWidth,
          `scrollWidth=${res.scrollWidth} innerWidth=${res.innerWidth}`
        );
        check(
          `[${vp.name}] sticky footer pinned and <= 120px tall at 320px`,
          Math.abs(res.footBottom - res.vh) <= 2 && res.footHeight <= 120,
          `height=${Math.round(res.footHeight)} bottom=${Math.round(res.footBottom)} vh=${res.vh}`
        );
        check(
          `[${vp.name}] #customBoxAdd >= 44px tall at 320px`,
          res.addBtnHeight >= 44,
          `height=${res.addBtnHeight}`
        );
      } finally {
        await context.close();
      }
    }

    console.log("\n3. Desktop 1280x800 preserves static footer and rounded-square checkboxes");
    {
      const vp = {
        name: "1280x800-dark",
        width: 1280,
        height: 800,
        isMobile: false,
        hasTouch: false
      };
      const { context, page } = await openPage(browser, base, vp, "dark");
      try {
        const res = await page.evaluate(() => {
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const tracker = document.querySelector("#customBoxCard .custom-box-tracker");
          const badges = Array.from(
            document.querySelectorAll("#customBoxCard .custom-box-check-badge")
          );
          const radii = badges.map((b) => parseFloat(getComputedStyle(b).borderTopLeftRadius));
          const footPos = foot ? getComputedStyle(foot).position : "";
          return {
            footPos,
            hasTracker: !!tracker && tracker.getBoundingClientRect().height > 0,
            radii
          };
        });
        check(
          `[${vp.name}] desktop .custom-box-foot stays static`,
          res.footPos === "static",
          `position=${res.footPos}`
        );
        check(`[${vp.name}] desktop .custom-box-tracker stays visible`, res.hasTracker);
        check(
          `[${vp.name}] desktop .custom-box-check-badge uses rounded-square radius`,
          res.radii.length > 0 && res.radii.every((r) => r >= 4 && r <= 6),
          `radii=${res.radii.slice(0, 4).join(",")}`
        );

        if (CAPTURE_SCREENSHOTS) {
          await page.evaluate(() => {
            const sec = document.getElementById("custom-box-section");
            if (sec) sec.scrollIntoView({ behavior: "instant", block: "start" });
          });
          await sleep(150);
          await page.screenshot({ path: "/tmp/custom-box-desktop-dark.png" });
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("\nFailures:\n" + errors.join("\n"));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

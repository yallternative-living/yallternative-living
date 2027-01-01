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
const { launchBrowser } = require("./lib/puppeteer-launch.js");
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

async function openPage(browser, base, vp, theme, lang = "en") {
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
  await page.evaluateOnNewDocument(
    (t, l) => {
      localStorage.setItem("yl-theme", t);
      if (l && l !== "en") localStorage.setItem("yl-lang", l);
    },
    theme,
    lang
  );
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
  if (lang && lang !== "en") {
    await page.waitForFunction(
      (target) => document.documentElement.getAttribute("data-yl-lang") === target,
      { timeout: 10000 },
      lang
    );
  }
  await page.evaluate(() => {
    const sec = document.getElementById("custom-box-section");
    if (sec) sec.scrollIntoView({ behavior: "instant" });
  });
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

  const browser = await launchBrowser();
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

    console.log(
      "\n4. Mobile keyboard Tab / Shift+Tab focus visibility (WCAG 2.2 SC 2.4.11) at 390x844 & 320x568"
    );
    const focusViewports = [
      { name: "390x844-dark", width: 390, height: 844, isMobile: true, hasTouch: true },
      { name: "320x568-dark", width: 320, height: 568, isMobile: true, hasTouch: true }
    ];

    async function auditKeyboardFocusSweep(page, label, capturePath) {
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);

      // Position viewport at the start of #custom-box-section and blur any prior focus
      // so focusing the first checkbox triggers fresh focus-scroll behavior.
      await page.evaluate(() => {
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        const sec = document.getElementById("custom-box-section");
        if (sec) {
          const r = sec.getBoundingClientRect();
          window.scrollTo({ top: Math.max(0, window.scrollY + r.top - 150), behavior: "instant" });
        }
      });
      await sleep(80);

      const inspectActive = () =>
        page.evaluate(() => {
          const active = document.activeElement;
          const card = document.getElementById("customBoxCard");
          if (!active || !card || !card.contains(active)) {
            return { insideCard: false, tag: active ? active.tagName : null, id: active?.id || "" };
          }
          const isCheckbox = active.matches('.custom-box-option input[type="checkbox"]');
          const isRadio = active.matches('.custom-box-choice-group input[type="radio"]');
          if (!isCheckbox && !isRadio) {
            return {
              insideCard: true,
              isBoxInput: false,
              id: active.id || "",
              tag: active.tagName
            };
          }

          const inputRect = active.getBoundingClientRect();
          const enclosingLabel = active.closest("label");
          const visualEl = isRadio && enclosingLabel ? enclosingLabel : active;
          const visualRect = visualEl.getBoundingClientRect();
          const cs = getComputedStyle(active);
          const scrollMarginBottom = parseFloat(cs.scrollMarginBottom) || 0;
          const htmlScrollPaddingBottom =
            parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;

          const vh = window.innerHeight;
          const foot = card.querySelector(".custom-box-foot");
          const footRect = foot ? foot.getBoundingClientRect() : null;
          const compareBar = document.querySelector(".yl-compare-bar:not([hidden])");
          const compareRect = compareBar ? compareBar.getBoundingClientRect() : null;

          const bottomCandidates = [vh];
          if (footRect && footRect.height > 0 && footRect.top < vh) {
            bottomCandidates.push(footRect.top);
          }
          if (compareRect && compareRect.height > 0 && compareRect.top < vh) {
            bottomCandidates.push(compareRect.top);
          }
          const bottomLimit = Math.min(...bottomCandidates);

          const topSelectors = [".site-header", ".shop-controls"];
          let topLimit = 0;
          for (const sel of topSelectors) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const pos = getComputedStyle(el).position;
            if (pos !== "fixed" && pos !== "sticky") continue;
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.top <= 2 && r.bottom > topLimit) {
              topLimit = r.bottom;
            }
          }

          const cx = Math.min(
            window.innerWidth - 1,
            Math.max(1, visualRect.left + visualRect.width / 2)
          );
          const cy = Math.min(vh - 1, Math.max(1, visualRect.top + visualRect.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          const hitObstruction = hit
            ? !!hit.closest(".custom-box-foot, .yl-compare-bar, .site-header, .shop-controls")
            : true;
          const hitSelfOrLabel =
            !!hit && (hit === active || (!!enclosingLabel && enclosingLabel.contains(hit)));

          const obscuredBottom = visualRect.bottom > bottomLimit + 1;
          const obscuredTop = visualRect.top < topLimit - 1;

          return {
            insideCard: true,
            isBoxInput: true,
            kind: isCheckbox ? "checkbox" : "radio",
            id: active.id || `${active.name}:${active.value}`,
            scrollMarginBottom,
            htmlScrollPaddingBottom,
            visualTop: Math.round(visualRect.top),
            visualBottom: Math.round(visualRect.bottom),
            inputTop: Math.round(inputRect.top),
            inputBottom: Math.round(inputRect.bottom),
            topLimit: Math.round(topLimit),
            bottomLimit: Math.round(bottomLimit),
            obscuredBottom,
            obscuredTop,
            hitObstruction,
            hitSelfOrLabel,
            hitTag: hit ? `${hit.tagName}.${String(hit.className || "").split(" ")[0]}` : "null"
          };
        });

      const firstCbSelector = '#customBoxCard input[type="checkbox"][name="custom_box_items"]';
      const totalCheckboxes = await page.evaluate(
        (sel) => document.querySelectorAll(sel).length,
        firstCbSelector
      );
      await page.focus(firstCbSelector);
      await sleep(50);

      const forwardVisited = [];
      const forwardObscured = [];
      let capturedShot = false;

      // Forward Tab sweep across all checkboxes and radio groups
      for (let step = 0; step < 60; step++) {
        const info = await inspectActive();
        if (!info.insideCard) break;
        if (info.isBoxInput) {
          forwardVisited.push(info);
          if (
            info.obscuredBottom ||
            info.obscuredTop ||
            info.hitObstruction ||
            !info.hitSelfOrLabel
          ) {
            forwardObscured.push(info);
          }
          if (
            capturePath &&
            !capturedShot &&
            forwardVisited.length === Math.min(8, totalCheckboxes)
          ) {
            await page.screenshot({ path: capturePath });
            capturedShot = true;
          }
          // If inside a radio group, also ArrowRight through sibling radios in the group
          if (info.kind === "radio") {
            const groupSize = await page.evaluate(() => {
              const grp = document.activeElement?.closest(".custom-box-choice-group");
              return grp ? grp.querySelectorAll('input[type="radio"]:not(:disabled)').length : 0;
            });
            for (let r = 1; r < groupSize; r++) {
              await page.keyboard.press("ArrowRight");
              await sleep(30);
              const rInfo = await inspectActive();
              if (rInfo.isBoxInput) {
                forwardVisited.push(rInfo);
                if (
                  rInfo.obscuredBottom ||
                  rInfo.obscuredTop ||
                  rInfo.hitObstruction ||
                  !rInfo.hitSelfOrLabel
                ) {
                  forwardObscured.push(rInfo);
                }
              }
            }
          }
        } else if (info.id === "customBoxAdd") {
          break;
        }
        await page.keyboard.press("Tab");
        await sleep(30);
      }

      // Backward Shift+Tab sweep back to the first checkbox
      const backwardVisited = [];
      const backwardObscured = [];
      for (let step = 0; step < 60; step++) {
        await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        await page.keyboard.up("Shift");
        await sleep(30);
        const info = await inspectActive();
        if (!info.insideCard) break;
        if (info.isBoxInput) {
          backwardVisited.push(info);
          if (
            info.obscuredBottom ||
            info.obscuredTop ||
            info.hitObstruction ||
            !info.hitSelfOrLabel
          ) {
            backwardObscured.push(info);
          }
          if (info.id === forwardVisited[0]?.id) break;
        }
      }

      const allVisited = [...forwardVisited, ...backwardVisited];
      const minMargin = allVisited.reduce(
        (min, item) => Math.min(min, item.scrollMarginBottom),
        Infinity
      );

      check(
        `[${label}] forward Tab visits all ${totalCheckboxes} checkboxes`,
        forwardVisited.filter((v) => v.kind === "checkbox").length === totalCheckboxes,
        `visited=${forwardVisited.filter((v) => v.kind === "checkbox").length}/${totalCheckboxes}`
      );
      check(
        `[${label}] all visited Custom Box inputs compute scroll-margin-bottom >= 140px`,
        allVisited.length >= totalCheckboxes && minMargin >= 140,
        `minScrollMarginBottom=${minMargin}px count=${allVisited.length}`
      );
      check(
        `[${label}] forward Tab leaves zero obscured Custom Box inputs`,
        forwardObscured.length === 0,
        forwardObscured
          .slice(0, 3)
          .map(
            (o) =>
              `${o.id}(top=${o.visualTop},bot=${o.visualBottom},topLim=${o.topLimit},botLim=${o.bottomLimit},hit=${o.hitTag})`
          )
          .join("; ")
      );
      check(
        `[${label}] backward Shift+Tab visits inputs with zero obscured controls`,
        backwardVisited.length >= totalCheckboxes && backwardObscured.length === 0,
        `visited=${backwardVisited.length} obscured=${backwardObscured
          .slice(0, 3)
          .map(
            (o) =>
              `${o.id}(top=${o.visualTop},bot=${o.visualBottom},topLim=${o.topLimit},botLim=${o.bottomLimit},hit=${o.hitTag})`
          )
          .join("; ")}`
      );

      return { forwardVisited, backwardVisited };
    }

    for (const vp of focusViewports) {
      const { context, page } = await openPage(browser, base, vp, "dark");
      try {
        // State A: 0 items chosen (empty state)
        await auditKeyboardFocusSweep(page, `${vp.name} / 0-item`, null);

        // State B: 3 items chosen including a multi-variant product (adds variant radios)
        const picked3 = await page.evaluate(() => {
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
          const cbs = Array.from(
            document.querySelectorAll(
              '#customBoxCard input[type="checkbox"][name="custom_box_items"]'
            )
          );
          const firstMulti = cbs.find((cb) => multiIds.has(cb.value));
          const others = cbs
            .filter((cb) => !firstMulti || cb.value !== firstMulti.value)
            .slice(0, 2);
          for (const id of [firstMulti, ...others].filter(Boolean).map((cb) => cb.value)) {
            const cb = document.querySelector(
              `#customBoxCard input[type="checkbox"][value="${CSS.escape(id)}"]`
            );
            if (cb) cb.click();
          }
          return document.querySelectorAll(
            '#customBoxCard .custom-box-choice-group input[type="radio"]:not(:disabled)'
          ).length;
        });
        await sleep(100);
        check(
          `[${vp.name} / 3-item] renders enabled variant radios for keyboard sweep`,
          picked3 >= 2,
          `radios=${picked3}`
        );

        const stateB = await auditKeyboardFocusSweep(
          page,
          `${vp.name} / 3-item`,
          CAPTURE_SCREENSHOTS && vp.width === 390 ? "/tmp/custom-box-focus-390-3item.png" : null
        );
        check(
          `[${vp.name} / 3-item] keyboard sweep covers variant radios`,
          stateB.forwardVisited.filter((v) => v.kind === "radio").length >= 2,
          `radiosVisited=${stateB.forwardVisited.filter((v) => v.kind === "radio").length}`
        );

        // State C: Open .yl-compare-bar stacked beneath .custom-box-foot
        await page.evaluate(() => {
          const btns = Array.from(document.querySelectorAll(".card-compare-btn"));
          if (btns[0]) btns[0].click();
          if (btns[1]) btns[1].click();
        });
        await page.waitForSelector(".yl-compare-bar:not([hidden])", { timeout: 5000 });
        await sleep(100);

        const compareMetrics = await page.evaluate(() => {
          const htmlPad =
            parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
          const bar = document.querySelector(".yl-compare-bar:not([hidden])");
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const br = bar ? bar.getBoundingClientRect() : null;
          const fr = foot ? foot.getBoundingClientRect() : null;
          return {
            htmlPad,
            barHeight: br ? Math.round(br.height) : 0,
            footHeight: fr ? Math.round(fr.height) : 0
          };
        });
        check(
          `[${vp.name} / compare-bar] root html scroll-padding-bottom >= 112px when .yl-compare-bar is open`,
          compareMetrics.htmlPad >= 112,
          `htmlScrollPaddingBottom=${compareMetrics.htmlPad}px bar=${compareMetrics.barHeight}px foot=${compareMetrics.footHeight}px`
        );

        await auditKeyboardFocusSweep(
          page,
          `${vp.name} / compare-bar`,
          CAPTURE_SCREENSHOTS && vp.width === 390 ? "/tmp/custom-box-focus-390-compare.png" : null
        );
      } finally {
        await context.close();
      }
    }

    console.log(
      "\n5. Mobile edit-mode footer keeps Cancel + Update on one row (320x568, 375x812, 667x375 in EN & ES)"
    );
    const editViewports = [
      { name: "320x568", width: 320, height: 568, isMobile: true, hasTouch: true },
      { name: "375x812", width: 375, height: 812, isMobile: true, hasTouch: true },
      { name: "667x375", width: 667, height: 375, isMobile: true, hasTouch: true }
    ];
    for (const vp of editViewports) {
      for (const lang of ["en", "es"]) {
        const theme = vp.width === 375 && lang === "en" ? "light" : "dark";
        const label = `${vp.name}-${lang}`;
        const { context, page } = await openPage(browser, base, vp, theme, lang);
        try {
          const editState = await page.evaluate(() => {
            const cbs = Array.from(
              document.querySelectorAll(
                '#customBoxCard input[type="checkbox"][name="custom_box_items"]'
              )
            ).slice(0, 3);
            const ids = cbs.map((cb) => cb.value);
            for (const id of ids) {
              const cb = document.querySelector(
                `#customBoxCard input[type="checkbox"][value="${CSS.escape(id)}"]`
              );
              if (cb && !cb.checked) cb.click();
            }
            const groups = Array.from(
              document.querySelectorAll("#customBoxCard .custom-box-choice-group")
            );
            for (const grp of groups) {
              const radio = grp.querySelector('input[type="radio"]:not(:disabled)');
              if (radio && !radio.checked) radio.click();
            }
            const addBtn = document.getElementById("customBoxAdd");
            if (!addBtn || addBtn.disabled) {
              return { ok: false, reason: "addBtn missing or disabled before creating box" };
            }
            addBtn.click();
            const cart = window.YLCart;
            if (cart && typeof cart.close === "function") cart.close();
            const boxItem =
              cart &&
              typeof cart.items === "function" &&
              cart.items().find((it) => it && it.id === "custom-box");
            if (!boxItem) {
              return { ok: false, reason: "custom-box not found in cart" };
            }
            const key = cart.lineKey(boxItem);
            window.dispatchEvent(new CustomEvent("yl-edit-custom-box", { detail: { key } }));

            const sec = document.getElementById("custom-box-section");
            if (sec) {
              const r = sec.getBoundingClientRect();
              window.scrollTo({
                top: window.scrollY + r.top + r.height * 0.25,
                behavior: "instant"
              });
            }

            const foot = document.querySelector("#customBoxCard .custom-box-foot");
            const cancelBtn = document.getElementById("customBoxCancel");
            const updateBtn = document.getElementById("customBoxAdd");
            if (!foot || !cancelBtn || !updateBtn) {
              return { ok: false, reason: "missing footer or edit buttons" };
            }
            const fr = foot.getBoundingClientRect();
            const cr = cancelBtn.getBoundingClientRect();
            const ur = updateBtn.getBoundingClientRect();
            const cancelCenterY = cr.top + cr.height / 2;
            const updateCenterY = ur.top + ur.height / 2;
            return {
              ok: true,
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              footHeight: fr.height,
              footLeft: fr.left,
              footRight: fr.right,
              footBottom: fr.bottom,
              vh: window.innerHeight,
              cancel: {
                left: cr.left,
                right: cr.right,
                top: cr.top,
                bottom: cr.bottom,
                width: cr.width,
                height: cr.height,
                text: cancelBtn.textContent.trim()
              },
              update: {
                left: ur.left,
                right: ur.right,
                top: ur.top,
                bottom: ur.bottom,
                width: ur.width,
                height: ur.height,
                text: updateBtn.textContent.trim()
              },
              sameRow:
                Math.abs(cancelCenterY - updateCenterY) <= 4 &&
                cr.right <= ur.left + 1 &&
                cr.bottom > ur.top &&
                ur.bottom > cr.top,
              withinFooter: cr.left >= fr.left - 1 && ur.right <= fr.right + 1
            };
          });
          await sleep(100);

          check(`[${label}] entered custom box edit mode`, editState.ok, editState.reason || "");
          if (editState.ok) {
            check(
              `[${label}] #customBoxCancel and #customBoxAdd share one horizontal row`,
              editState.sameRow,
              `cancel=${JSON.stringify(editState.cancel)} update=${JSON.stringify(editState.update)}`
            );
            check(
              `[${label}] both edit buttons keep >= 44x44px touch targets`,
              editState.cancel.width >= 44 &&
                editState.cancel.height >= 44 &&
                editState.update.width >= 44 &&
                editState.update.height >= 44,
              `cancel=${Math.round(editState.cancel.width)}x${Math.round(editState.cancel.height)} update=${Math.round(editState.update.width)}x${Math.round(editState.update.height)}`
            );
            check(
              `[${label}] zero horizontal overflow and buttons stay inside footer`,
              editState.scrollWidth <= editState.innerWidth && editState.withinFooter,
              `scrollWidth=${editState.scrollWidth} innerWidth=${editState.innerWidth} withinFooter=${editState.withinFooter}`
            );
            check(
              `[${label}] .custom-box-foot stays under 120px tall in edit mode`,
              editState.footHeight <= 120,
              `height=${Math.round(editState.footHeight)}px`
            );

            if (CAPTURE_SCREENSHOTS) {
              await page.screenshot({ path: `/tmp/custom-box-edit-${label}.png` });
            }
          }
        } finally {
          await context.close();
        }
      }
    }

    console.log(
      "\n6. Short landscape 667x375 unsticks .custom-box-foot and resets scroll-margin-bottom across dark and light themes"
    );
    for (const theme of ["dark", "light"]) {
      const vp = {
        name: `667x375-${theme}`,
        width: 667,
        height: 375,
        isMobile: true,
        hasTouch: true
      };
      const { context, page } = await openPage(browser, base, vp, theme);
      try {
        const res = await page.evaluate(() => {
          const sec = document.getElementById("custom-box-section");
          if (sec) {
            const r = sec.getBoundingClientRect();
            window.scrollTo({
              top: window.scrollY + r.top + r.height * 0.2,
              behavior: "instant"
            });
          }
          const foot = document.querySelector("#customBoxCard .custom-box-foot");
          const footCs = foot ? getComputedStyle(foot) : null;
          const opt = document.querySelector("#customBoxCard .custom-box-option");
          const cb = document.querySelector(
            '#customBoxCard .custom-box-option input[type="checkbox"]'
          );
          return {
            footPos: footCs ? footCs.position : "",
            footShadow: footCs ? footCs.boxShadow : "",
            optScrollMarginBottom: opt ? parseFloat(getComputedStyle(opt).scrollMarginBottom) : -1,
            cbScrollMarginBottom: cb ? parseFloat(getComputedStyle(cb).scrollMarginBottom) : -1,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth
          };
        });
        check(
          `[${vp.name}] .custom-box-foot computes position: static with box-shadow: none on short landscape`,
          res.footPos === "static" && res.footShadow === "none",
          `position=${res.footPos} shadow=${res.footShadow}`
        );
        check(
          `[${vp.name}] Custom Box option and checkbox reset scroll-margin-bottom to 0px on short landscape`,
          res.optScrollMarginBottom === 0 && res.cbScrollMarginBottom === 0,
          `opt=${res.optScrollMarginBottom}px cb=${res.cbScrollMarginBottom}px`
        );
        check(
          `[${vp.name}] zero horizontal overflow on 667x375 landscape`,
          res.scrollWidth <= res.innerWidth,
          `scrollWidth=${res.scrollWidth} innerWidth=${res.innerWidth}`
        );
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

/**
 * @fileoverview Shared runner and full-sweep CLI for text layout checks:
 * headings, button labels and other short strings, measured line box by line
 * box across the viewport range.
 *
 * Two defects this catches, both found by the 2026-09-03 sweep and invisible to
 * every other gate (nothing overflows the page, so the viewport-stress suite is
 * green, and axe has no opinion about where a line breaks):
 *
 * 1. CLIPPED. `.btn` carries `white-space: nowrap` plus `overflow: hidden` (the
 *    latter clips the ::after sheen to the rounded corners), so a label too long
 *    for its button is cut at both ends with no ellipsis and no reflow. On a
 *    320px screen the gift-card CTA "Choose an amount & add to cart" wanted
 *    266px inside a 230px button and lost ~18px off each end. This is a hard
 *    failure: text the shopper cannot read is never acceptable.
 *
 * 2. ORPHANS. A wrapped string whose last line is a stub -- "Y'allternative
 *    Living Unisex T-Shirt" breaking to a 35px line under a 217px one. Fixed
 *    for product cards and FAQ questions with `text-wrap: pretty`; the rest are
 *    held to a budget so the count cannot creep back up.
 *
 * Measuring notes:
 *   - Line boxes come from Range.getClientRects() grouped by VERTICAL OVERLAP,
 *     not by rect.top. A nested <small> sits on the same visual line with a
 *     different top, and bucketing on top alone reports one line as two.
 *   - "Clipped" compares the text against the BORDER box, not the padding box.
 *     Text that spills into its own padding is tight, not cut off; scrollWidth
 *     reports the latter as overflow and is not usable here.
 *   - Anything rendered off-screen is skipped, so the honeypot label ("Leave
 *     this field blank", parked at left: -999px) is not mistaken for overflow.
 *
 * CI sharding:
 *   - `npm run test:integration` auto-discovers the two viewport-partitioned
 *     suites (`text-layout-narrow.browser.test.js` for 320/375/430px with
 *     ORPHAN_BUDGET = 1, and `text-layout-wide.browser.test.js` for
 *     768/1024/1440px with ORPHAN_BUDGET = 0).
 *   - `.github/workflows/cms-publish.yml` and `scripts/cms-post-merge-isolation.js`
 *     invoke this file directly to run the full 6-viewport x 20-page (120-render)
 *     sweep with ORPHAN_BUDGET = 1.
 *
 * Run: node scripts/text-layout-check.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const { emitWorkflowError } = require("./lib/gh-annotations.js");

const ROOT = path.resolve(__dirname, "..");

/* Orphan budget: re-measured 2026-12-28 after typography polish cleared
   remaining card/eyebrow stubs (3 -> 1). Lowered to 1 to lock that in.
   The lone survivor is orders.html's receipt summary at 430px. */
const DEFAULT_ORPHAN_BUDGET = 1;

/* 320 and 375 are where labels run out of button; 1024 is where the product
   grid columns are at their narrowest relative to the type; 1440 is the widest
   the .container ever gets. */
const DEFAULT_VIEWPORTS = [320, 375, 430, 768, 1024, 1440];

/* The four product pages measured by name when this was written, less any that
   has been deleted in /admin since, and never fewer than four. */
function productPages() {
  const live = fs
    .readdirSync(path.join(ROOT, "products"))
    .filter((f) => f.endsWith(".html"))
    .sort();
  const named = [
    "bug-spray.html",
    "whipped-body-butter.html",
    "yallternative-gift-card.html",
    "unisex-tshirt.html"
  ].filter((f) => live.includes(f));
  const pages = [...new Set(named.concat(live))].slice(0, 4);
  if (pages.length < 4) throw new Error("products/ holds fewer than four pages to measure");
  return pages.map((f) => `/products/${f}`);
}

function buildPages() {
  return [
    "/index.html",
    "/shop.html",
    "/about.html",
    "/events.html",
    "/contact.html",
    "/faq.html",
    "/journal.html",
    "/reviews.html",
    "/policies.html",
    "/safety.html",
    "/terms.html",
    "/privacy.html",
    "/orders.html",
    "/thank-you.html",
    "/welcome.html",
    "/404.html",
    ...productPages()
  ];
}

/** Runs in the page. Returns one entry per string that clips or orphans. */
const COLLECT = function () {
  function lineBoxes(el) {
    // Measure text nodes one at a time so visually-hidden text can be left
    // out: a screen-reader-only span is a 1x1 clipped box, but the text
    // INSIDE it still lays out at full width (the "(opens in new tab)" after
    // "TikTok" measures 125px), and a whole-element range reported a clip
    // that no one can see. A text node is skipped when any ancestor up to
    // the measured element is a clipped box 2px or smaller.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const rects = [];
    let node;
    while ((node = walker.nextNode())) {
      let hidden = false;
      for (let a = node.parentElement; a && a !== el; a = a.parentElement) {
        const b = a.getBoundingClientRect();
        if (b.width <= 2 && b.height <= 2) {
          hidden = true;
          break;
        }
      }
      if (hidden) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      Array.from(range.getClientRects()).forEach((r) => {
        if (r.width > 0.5 && r.height > 0.5) rects.push(r);
      });
    }
    rects.sort((a, b) => a.top - b.top);
    const lines = [];
    rects.forEach((rect) => {
      const mid = rect.top + rect.height / 2;
      const hit = lines.find((l) => mid >= l.top && mid <= l.bottom);
      if (hit) {
        hit.top = Math.min(hit.top, rect.top);
        hit.bottom = Math.max(hit.bottom, rect.bottom);
        hit.left = Math.min(hit.left, rect.left);
        hit.right = Math.max(hit.right, rect.right);
      } else {
        lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
      }
    });
    return lines.map((l) => Math.round(l.right - l.left));
  }

  function describe(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    if (el.className && typeof el.className === "string") {
      s += "." + el.className.trim().split(/\s+/).slice(0, 2).join(".");
    }
    return s;
  }

  const out = [];
  const PRODUCT_NAMES = new Set(
    ((window.YL_PRODUCTS || {}).products || []).map((p) => p && p.name).filter(Boolean)
  );
  const SELECTOR = "h1,h2,h3,h4,.btn,button,.eyebrow,.tag,figcaption,label,summary,th,dt";
  document.querySelectorAll(SELECTOR).forEach((el) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Hidden by design, in the three shapes this site uses: parked off-screen
    // (the honeypot label at left: -999px), collapsed to a 1px box, or clipped
    // away (.sr-only). None is laid out against a real column, so its line
    // boxes mean nothing -- and a 1px box "clips" all of its text by
    // definition, which would drown the clipping check in false positives.
    if (rect.right <= 0 || rect.left >= window.innerWidth) return;
    if (rect.width <= 2 || rect.height <= 2) return;

    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") return;
    if (cs.clip === "rect(0px, 0px, 0px, 0px)" || /inset\(\s*50%/.test(cs.clipPath)) return;

    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (text.length < 3) return;

    // Text that lives in nested block children is measured on those children.
    // Not inside a flex/grid parent, though: those blockify their children,
    // so a <button class="btn"> (inline-flex) with an <svg> icon computed as
    // having a "block" child and was skipped -- which exempted every icon
    // button and every <summary> from the clipping gate (red-team M-2).
    const ownDisplay = cs.display;
    const blockifies = /flex|grid/.test(ownDisplay);
    const hasBlockChild =
      !blockifies &&
      Array.from(el.children).some((c) => {
        const d = getComputedStyle(c).display;
        return d === "block" || d === "flex" || d === "grid" || d === "list-item";
      });
    if (hasBlockChild) return;

    const lines = lineBoxes(el);
    if (!lines.length) return;
    const widest = Math.max(...lines);
    const last = lines[lines.length - 1];

    const flags = [];
    if (/hidden|clip/.test(cs.overflowX) && widest > rect.width + 1) flags.push("clipped");
    // Orphans are budgeted for SITE copy. A product name is catalogue data
    // the owner renames in /admin; counting those made a content commit able
    // to turn this gate red (red-team M-3), so a string that is a product
    // name -- alone or with a " -- Size/Scent/Blend" variant suffix -- is
    // measured for clipping but not for orphans.
    // "startsWith": variant labels append " -- Size", and the box-builder's
    // option labels run the name straight into its category and price.
    const isProductName = Array.from(PRODUCT_NAMES).some((n) => text.startsWith(n));
    // A <label> wrapping a control (checkbox rows, the ritual picker cards)
    // is a row, not a run of copy; its "lines" are its parts.
    const isControlRow = el.tagName === "LABEL" && el.querySelector("input,select,textarea");
    if (!isProductName && !isControlRow && lines.length >= 2 && last / widest < 0.3) {
      flags.push("orphan");
    }
    if (!flags.length) return;

    out.push({
      selector: describe(el),
      text: text.slice(0, 60),
      flags: flags,
      lines: lines,
      boxWidth: Math.round(rect.width)
    });
  });
  return out;
};

/**
 * Runs the text-layout sweep for the given viewports and orphan budget.
 * @param {{
 *   viewports?: !Array<number|{width: number, height?: number}>,
 *   orphanBudget?: number,
 *   suiteName?: string
 * }=} opts
 */
async function runTextLayout(opts = {}) {
  const rawViewports = opts.viewports || DEFAULT_VIEWPORTS;
  const viewports = rawViewports
    .map((v) =>
      typeof v === "number"
        ? { width: v, height: 900 }
        : { width: v.width, height: v.height || 900 }
    )
    .sort((a, b) => a.width - b.width);
  const orphanBudget =
    typeof opts.orphanBudget === "number" ? opts.orphanBudget : DEFAULT_ORPHAN_BUDGET;
  const suiteName = opts.suiteName || "text-layout-check.js";
  const pages = buildPages();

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

  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  const isCi = Boolean(process.env.CI && process.env.CI !== "false" && process.env.CI !== "0");
  const poolOverride = Number(process.env.INTEGRATION_POOL_CONCURRENCY);
  const CONCURRENCY =
    Number.isInteger(poolOverride) && poolOverride >= 1 ? poolOverride : isCi ? 2 : 3;
  const pageSlots = new Array(pages.length);
  let browser;
  let renders = 0;

  try {
    browser = await launchBrowser({ protocolTimeout: 120000 });
    let nextIndex = 0;

    async function runWorker() {
      for (;;) {
        const pageIndex = nextIndex++;
        if (pageIndex >= pages.length) return;
        const url = pages[pageIndex];
        const perViewport = new Array(viewports.length);
        const context = await browser.createBrowserContext();
        try {
          const page = await context.newPage();
          await page.setRequestInterception(true);
          page.on("request", (req) => {
            const reqUrl = req.url();
            if (reqUrl === base + "/sw.js") {
              return void req.abort("blockedbyclient").catch(() => {});
            }
            if (reqUrl.startsWith(base + "/api/")) {
              return void req
                .respond({ status: 200, contentType: "application/json", body: "{}" })
                .catch(() => {});
            }
            const local =
              reqUrl.startsWith(base) || reqUrl.startsWith("data:") || reqUrl.startsWith("blob:");
            (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
          });

          // Start at the smallest viewport and walk strictly ascending so
          // updateAnnouncementCrowding() (early-return at max-width: 1100px)
          // only ever activates once we reach >1100px (e.g. 1440px).
          await page.setViewport({
            width: viewports[0].width,
            height: viewports[0].height,
            deviceScaleFactor: 1
          });
          await page.goto(base + url, { waitUntil: "networkidle2", timeout: 45000 });
          await page.evaluate(async () => {
            // The scroll reveal parks content at opacity 0 until main.js sees it;
            // un-arm it so every string is laid out, not just what is in view.
            document
              .querySelectorAll(".reveal-armed")
              .forEach((el) => el.classList.remove("reveal-armed"));
            if (document.fonts && document.fonts.ready) {
              let timerId;
              await Promise.race([
                document.fonts.ready,
                new Promise((resolve) => {
                  timerId = setTimeout(resolve, 10000);
                })
              ]);
              if (timerId !== undefined) clearTimeout(timerId);
            }
          });

          for (let vi = 0; vi < viewports.length; vi++) {
            const vp = viewports[vi];
            if (vi > 0) {
              await page.setViewport({
                width: vp.width,
                height: vp.height,
                deviceScaleFactor: 1
              });
            }
            await page.evaluate(async (isWide) => {
              document
                .querySelectorAll(".reveal-armed")
                .forEach((el) => el.classList.remove("reveal-armed"));
              if (isWide) {
                // main.js debounces updateAnnouncementCrowding() by 150ms on resize.
                await new Promise((resolve) => setTimeout(resolve, 300));
              }
              const pendingImgs = Array.from(document.querySelectorAll("img")).filter((img) => {
                if (img.complete) return false;
                const r = img.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && !!(img.currentSrc || img.getAttribute("src"));
              });
              if (pendingImgs.length) {
                let timerId;
                await Promise.race([
                  Promise.allSettled(
                    pendingImgs.map(
                      (img) =>
                        new Promise((resolve) => {
                          img.addEventListener("load", resolve, { once: true });
                          img.addEventListener("error", resolve, { once: true });
                        })
                    )
                  ),
                  new Promise((resolve) => {
                    timerId = setTimeout(resolve, 2000);
                  })
                ]);
                if (timerId !== undefined) clearTimeout(timerId);
              }
              await new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve))
              );
            }, vp.width > 1100);
            const found = await page.evaluate(COLLECT);
            perViewport[vi] = found;
          }
          pageSlots[pageIndex] = perViewport;
        } finally {
          await context.close();
        }
      }
    }

    if (pages.length && viewports.length) {
      const workerCount = Math.min(CONCURRENCY, pages.length);
      const outcomes = await Promise.allSettled(
        Array.from({ length: workerCount }, () => runWorker())
      );
      const firstRejection = outcomes.find((o) => o.status === "rejected");
      if (firstRejection) throw firstRejection.reason;
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  const clipped = [];
  const orphans = [];
  for (let vi = 0; vi < viewports.length; vi++) {
    const vp = viewports[vi];
    for (let pi = 0; pi < pages.length; pi++) {
      const url = pages[pi];
      const found = pageSlots[pi][vi];
      renders++;
      found.forEach((f) => {
        const entry = Object.assign({ page: url, viewport: vp.width }, f);
        if (f.flags.indexOf("clipped") !== -1) clipped.push(entry);
        if (f.flags.indexOf("orphan") !== -1) orphans.push(entry);
      });
    }
    console.log(`  · ${vp.width}px swept`);
  }

  console.log(`\n--- Clipped text (${pages.length} pages x ${viewports.length} viewports) ---`);
  clipped.forEach((c) => {
    console.error(
      `  ${c.page} @${c.viewport}px  ${c.selector}  text ${Math.max(...c.lines)}px in a ` +
        `${c.boxWidth}px box :: "${c.text}"`
    );
  });
  check(
    `no text is clipped by its own box across ${renders} renders`,
    clipped.length === 0,
    clipped.length ? `${clipped.length} clipped string(s), listed above` : ""
  );

  console.log(`\n--- Orphaned last lines (budget ${orphanBudget}) ---`);
  orphans.forEach((o) => {
    console.log(
      `  ${o.page} @${o.viewport}px  ${o.selector}  ${JSON.stringify(o.lines)} :: "${o.text}"`
    );
  });
  check(
    `orphaned last lines stay within budget (${orphans.length}/${orphanBudget})`,
    orphans.length <= orphanBudget,
    orphans.length > orphanBudget
      ? `${orphans.length - orphanBudget} more than the budget -- fix the new one(s) rather than raising it`
      : ""
  );
  if (orphans.length < orphanBudget) {
    console.log(
      `  note: ${orphanBudget - orphans.length} under budget -- lower ORPHAN_BUDGET to ` +
        `${orphans.length} to lock the improvement in.`
    );
  }

  console.log("\n================================================================");
  console.log(`${suiteName}: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    const affectedPages = Array.from(
      new Set(
        clipped
          .concat(orphans.length > orphanBudget ? orphans : [])
          .map((item) => String(item.page || "").replace(/^\/+/, ""))
          .filter(Boolean)
      )
    ).slice(0, 3);
    const pageLabel = affectedPages.length ? affectedPages.join(", ") : "site-wide";
    const parts = [];
    if (clipped.length > 0) {
      const firstClip = clipped[0];
      parts.push(
        `${clipped.length} clipped text item(s), e.g. ${String(firstClip.page).replace(/^\/+/, "")} @${firstClip.viewport}px ("${firstClip.text}")`
      );
    }
    if (orphans.length > orphanBudget) {
      const examples = orphans
        .slice(0, 2)
        .map((o) => `${String(o.page).replace(/^\/+/, "")} @${o.viewport}px ("${o.text}")`)
        .join(", ");
      parts.push(`orphaned last lines ${orphans.length}/${orphanBudget} budget (${examples})`);
    }
    emitWorkflowError(
      "Text-layout gate failed",
      `Page: ${pageLabel} - ${parts.length ? parts.join("; ") : errors.slice(0, 2).join("; ")}`
    );
    process.exit(1);
  }
}

module.exports = {
  DEFAULT_ORPHAN_BUDGET,
  DEFAULT_VIEWPORTS,
  runTextLayout
};

if (require.main === module) {
  runTextLayout({
    viewports: DEFAULT_VIEWPORTS,
    orphanBudget: DEFAULT_ORPHAN_BUDGET,
    suiteName: "text-layout-check.js"
  }).catch((err) => {
    console.error("FATAL ERROR IN text-layout-check.js:", err);
    emitWorkflowError(
      "Text-layout gate failed",
      `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
    );
    process.exit(1);
  });
}

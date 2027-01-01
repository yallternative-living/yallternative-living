/**
 * @fileoverview Wide-viewport partition (768/1024/1440px) of the text-layout
 * browser suite. Enforces ORPHAN_BUDGET = 0 so combined orphan budget across
 * narrow (1) and wide (0) stays strictly 1.
 *
 * Run: node scripts/text-layout-wide.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { runTextLayout } = require("./text-layout-check.js");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const { createCheckRunner } = require("./lib/browser-test-pool.js");
const { emitWorkflowError } = require("./lib/gh-annotations.js");

const ROOT = path.resolve(__dirname, "..");
const ORPHAN_BUDGET = 0;
const MIN_LAST_LINE_RATIO = 0.3;
const VIEWPORTS = [
  { width: 768, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 900 }
];

function findGiftCardProductRoute() {
  const productsDir = path.join(ROOT, "products");
  const files = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort();
  const match = files.find((f) =>
    fs.readFileSync(path.join(productsDir, f), "utf8").includes('id="customPresetBtn"')
  );
  if (!match) {
    throw new Error("Could not locate gift-card product page containing #customPresetBtn");
  }
  return `/products/${match}`;
}

function findOddReviewedPdpRoute() {
  const productsDir = path.join(ROOT, "products");
  const files = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort();
  const match = files.find((f) => {
    const html = fs.readFileSync(path.join(productsDir, f), "utf8");
    const section = html.match(/id="pdpReviewsGrid"[^>]*>([\s\S]*?)<\/section>/);
    if (!section) return false;
    const count = (section[1].match(/class="quote-card/g) || []).length;
    return count >= 3 && count % 2 === 1;
  });
  if (!match) {
    throw new Error(
      "Could not locate a reviewed product page with #pdpReviewsGrid and an odd count (>= 3) of .quote-card items"
    );
  }
  return `/products/${match}`;
}

function findVariantReviewPdpRoute() {
  const productsDir = path.join(ROOT, "products");
  const files = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort();
  const match = files.find((f) =>
    fs.readFileSync(path.join(productsDir, f), "utf8").includes('id="review_variant"')
  );
  if (!match) {
    throw new Error("Could not locate a product page containing #review_variant");
  }
  return `/products/${match}`;
}

function measureElementLayout(selector) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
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
  rects.forEach((r) => {
    const mid = r.top + r.height / 2;
    const hit = lines.find((l) => mid >= l.top && mid <= l.bottom);
    if (hit) {
      hit.top = Math.min(hit.top, r.top);
      hit.bottom = Math.max(hit.bottom, r.bottom);
      hit.left = Math.min(hit.left, r.left);
      hit.right = Math.max(hit.right, r.right);
    } else {
      lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
  });
  const lineWidths = lines.map((l) => Math.round(l.right - l.left));
  const widest = lineWidths.length ? Math.max(...lineWidths) : 0;
  const last = lineWidths.length ? lineWidths[lineWidths.length - 1] : 0;
  const clipped = /hidden|clip/.test(cs.overflowX) && widest > rect.width + 1;
  return {
    text: (el.textContent || "").replace(/\s+/g, " ").trim(),
    lines: lineWidths,
    widest,
    last,
    ratio: widest > 0 ? last / widest : 0,
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    clipped
  };
}

async function openSpanishPage(browser, base, url) {
  const context = await browser.createBrowserContext();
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
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem("yl-lang", "es");
    } catch {
      /* ignore storage errors */
    }
  });
  await page.setViewport({
    width: VIEWPORTS[0].width,
    height: VIEWPORTS[0].height,
    deviceScaleFactor: 1
  });
  await page.goto(base + url, { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => document.documentElement.getAttribute("lang") === "es", {
    timeout: 15000
  });
  await page.evaluate(async () => {
    document.querySelectorAll(".reveal-armed").forEach((el) => el.classList.remove("reveal-armed"));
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
  return { context, page };
}

async function runSpanishWideChecks() {
  const runner = createCheckRunner("text-layout-wide.browser.test.js (es)");
  const { check } = runner;
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    browser = await launchBrowser({ protocolTimeout: 120000 });

    console.log("\n--- Spanish wide-viewport checks (768/1024/1440px) ---");
    {
      const giftCardRoute = findGiftCardProductRoute();
      const giftViewports = [{ width: 768, height: 1024 }, ...VIEWPORTS];
      const { context, page } = await openSpanishPage(browser, base, giftCardRoute);
      try {
        for (let vi = 0; vi < giftViewports.length; vi++) {
          const vp = giftViewports[vi];
          await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
          await page.evaluate(async () => {
            document
              .querySelectorAll(".reveal-armed")
              .forEach((el) => el.classList.remove("reveal-armed"));
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve))
            );
          });
          const customBtn = await page.evaluate(measureElementLayout, "#customPresetBtn");
          const presetButtons = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".preset-grid .preset-btn")).map((btn) => {
              const r = btn.getBoundingClientRect();
              return {
                text: (btn.textContent || "").replace(/\s+/g, " ").trim(),
                top: Math.round(r.top),
                width: Math.round(r.width),
                height: Math.round(r.height)
              };
            })
          );
          check(
            `[es @${vp.width}x${vp.height}] #customPresetBtn renders Spanish label on one 44px line`,
            Boolean(
              customBtn &&
              customBtn.text === "Personalizado" &&
              customBtn.lines.length === 1 &&
              customBtn.height === 44 &&
              !customBtn.clipped
            ),
            customBtn
              ? `text="${customBtn.text}", lines=${JSON.stringify(customBtn.lines)}, height=${customBtn.height}px, width=${customBtn.width}px, clipped=${customBtn.clipped}`
              : "#customPresetBtn not found"
          );
          const minWidth = presetButtons.reduce(
            (min, b) => Math.min(min, b.width),
            Number.POSITIVE_INFINITY
          );
          const uniformHeight = presetButtons.every((b) => b.height === 44);
          check(
            `[es @${vp.width}x${vp.height}] all gift card preset buttons keep >=44px width and uniform 44px height`,
            presetButtons.length === 5 && minWidth >= 44 && uniformHeight,
            JSON.stringify(presetButtons)
          );
          if (vp.width === 768 && vp.height === 1024) {
            const firstTop = presetButtons.length ? presetButtons[0].top : 0;
            const singleRow =
              presetButtons.length === 5 &&
              presetButtons.every((b) => Math.abs(b.top - firstTop) <= 1);
            check(
              `[es @768x1024] all 5 .preset-grid .preset-btn buttons sit on one row`,
              singleRow,
              JSON.stringify(presetButtons)
            );
          }
        }
      } finally {
        await context.close();
      }
    }

    {
      const pdpRoute = findOddReviewedPdpRoute();
      const pdpViewports = [
        { width: 768, height: 1024 },
        { width: 900, height: 900 },
        { width: 1024, height: 900 }
      ];
      const { context, page } = await openSpanishPage(browser, base, pdpRoute);
      try {
        for (const vp of pdpViewports) {
          await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
          await page.evaluate(async () => {
            document
              .querySelectorAll(".reveal-armed")
              .forEach((el) => el.classList.remove("reveal-armed"));
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve))
            );
          });
          const gridInfo = await page.evaluate(() => {
            const grid = document.getElementById("pdpReviewsGrid");
            if (!grid) return null;
            const cards = Array.from(grid.querySelectorAll(":scope > .quote-card")).map((c) => {
              const r = c.getBoundingClientRect();
              return { width: r.width, height: r.height };
            });
            return {
              gridWidth: grid.getBoundingClientRect().width,
              cardCount: cards.length,
              cards
            };
          });
          const lastCard =
            gridInfo && gridInfo.cards.length ? gridInfo.cards[gridInfo.cards.length - 1] : null;
          check(
            `[${pdpRoute} @${vp.width}x${vp.height}] trailing odd card in #pdpReviewsGrid spans both tablet columns`,
            Boolean(
              gridInfo &&
              gridInfo.cardCount >= 3 &&
              gridInfo.cardCount % 2 === 1 &&
              lastCard &&
              Math.abs(lastCard.width - gridInfo.gridWidth) <= 1.5
            ),
            JSON.stringify(gridInfo)
          );
        }
      } finally {
        await context.close();
      }
    }

    {
      const { context, page } = await openSpanishPage(browser, base, "/orders.html");
      try {
        for (let vi = 0; vi < VIEWPORTS.length; vi++) {
          const vp = VIEWPORTS[vi];
          if (vi > 0) {
            await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
          }
          await page.evaluate(async () => {
            document
              .querySelectorAll(".reveal-armed")
              .forEach((el) => el.classList.remove("reveal-armed"));
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve))
            );
          });
          const summary = await page.evaluate(
            measureElementLayout,
            "summary.orders-receipt-summary"
          );
          const balanced =
            summary &&
            summary.lines.length > 0 &&
            (summary.lines.length === 1 || summary.ratio >= MIN_LAST_LINE_RATIO);
          check(
            `[es @${vp.width}px] summary.orders-receipt-summary stays balanced (>=0.30 last-line ratio)`,
            Boolean(summary && /recibo/i.test(summary.text) && !summary.clipped && balanced),
            summary
              ? `text="${summary.text}", lines=${JSON.stringify(summary.lines)}, ratio=${summary.ratio.toFixed(2)}, clipped=${summary.clipped}`
              : "summary.orders-receipt-summary not found"
          );
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  runner.finish({
    onFail: ({ errors }) => {
      emitWorkflowError("Spanish wide text-layout gate failed", errors.slice(0, 3).join("; "));
    }
  });
}

async function runFooterWordmarkChecks() {
  const runner = createCheckRunner("text-layout-wide.browser.test.js (footer wordmark)");
  const { check } = runner;
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  const widths = [960, 980, 1024];
  let browser;

  try {
    browser = await launchBrowser({ protocolTimeout: 120000 });
    for (const lang of ["en", "es"]) {
      const context = await browser.createBrowserContext();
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
      await page.evaluateOnNewDocument((l) => {
        try {
          localStorage.setItem("yl-lang", l);
        } catch {
          /* ignore storage errors */
        }
      }, lang);
      try {
        await page.setViewport({ width: widths[0], height: 900, deviceScaleFactor: 1 });
        await page.goto(base + "/index.html", { waitUntil: "networkidle2", timeout: 45000 });
        await page.waitForFunction(
          (l) => document.documentElement.getAttribute("lang") === l,
          { timeout: 15000 },
          lang
        );
        await page.evaluate(async () => {
          if (document.fonts && document.fonts.ready) {
            let timer;
            await Promise.race([
              document.fonts.ready,
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("fonts timeout")), 10000);
              })
            ])
              .catch(() => {})
              .finally(() => clearTimeout(timer));
          }
        });
        for (const width of widths) {
          await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
          await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          );
          const layout = await page.evaluate(
            measureElementLayout,
            ".footer-brand .brand .brand-word"
          );
          const overflow = await page.evaluate(() => {
            const el = document.querySelector(".footer-brand .brand .brand-word");
            if (!el) return null;
            return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
          });
          check(
            `[${lang} @${width}px] footer wordmark is not horizontally clipped`,
            Boolean(
              layout &&
              !layout.clipped &&
              overflow &&
              overflow.scrollWidth <= overflow.clientWidth + 1
            ),
            JSON.stringify({ layout, overflow })
          );
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  runner.finish({
    onFail: ({ errors }) => {
      emitWorkflowError("Footer wordmark gate failed", errors.slice(0, 3).join("; "));
    }
  });
}

async function runFormAlignmentChecks() {
  const runner = createCheckRunner("text-layout-wide.browser.test.js (form row alignment)");
  const { check } = runner;
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  const formViewports = [
    { width: 768, height: 1024 },
    { width: 1024, height: 900 },
    { width: 1440, height: 900 }
  ];
  const pdpRoute = findVariantReviewPdpRoute();
  const routes = ["/wholesale.html", "/reviews.html", pdpRoute];
  const MAX_OFFSET_PX = 1.5;
  let browser;

  try {
    browser = await launchBrowser({ protocolTimeout: 120000 });
    for (const lang of ["en", "es"]) {
      for (const route of routes) {
        const context = await browser.createBrowserContext();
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
        await page.evaluateOnNewDocument((l) => {
          try {
            localStorage.setItem("yl-lang", l);
          } catch {
            /* ignore storage errors */
          }
        }, lang);

        try {
          await page.setViewport({
            width: formViewports[0].width,
            height: formViewports[0].height,
            deviceScaleFactor: 1
          });
          await page.goto(base + route, { waitUntil: "networkidle2", timeout: 45000 });
          await page.waitForFunction(
            (l) => document.documentElement.getAttribute("lang") === l,
            { timeout: 15000 },
            lang
          );
          await page.evaluate(async () => {
            document
              .querySelectorAll(".reveal-armed")
              .forEach((el) => el.classList.remove("reveal-armed"));
            if (document.fonts && document.fonts.ready) {
              let timer;
              await Promise.race([
                document.fonts.ready,
                new Promise((resolve) => {
                  timer = setTimeout(resolve, 10000);
                })
              ]);
              if (timer !== undefined) clearTimeout(timer);
            }
          });

          for (const vp of formViewports) {
            await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
            await page.evaluate(
              () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            );

            if (route === "/wholesale.html") {
              const rows = await page.evaluate(() =>
                Array.from(document.querySelectorAll(".wholesale-form-row")).map((row, idx) => {
                  const controls = Array.from(
                    row.querySelectorAll(":scope > .field > input, :scope > .field > select")
                  ).map((el) => ({
                    id: el.id,
                    top: el.getBoundingClientRect().top
                  }));
                  const tops = controls.map((c) => c.top);
                  const spread = tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
                  return { idx, controls, spread };
                })
              );
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] all .wholesale-form-row sibling controls align within ${MAX_OFFSET_PX}px`,
                rows.length === 4 &&
                  rows.every((r) => r.controls.length >= 2 && r.spread <= MAX_OFFSET_PX),
                JSON.stringify(rows)
              );
            } else if (route === "/reviews.html") {
              const metrics = await page.evaluate(() => {
                const topOf = (sel) => {
                  const el = document.querySelector(sel);
                  return el ? el.getBoundingClientRect().top : null;
                };
                const bottomOf = (sel) => {
                  const el = document.querySelector(sel);
                  return el ? el.getBoundingClientRect().bottom : null;
                };
                return {
                  nameTop: topOf("#review_name"),
                  emailTop: topOf("#review_email"),
                  orderRefTop: topOf("#review_order_ref"),
                  productTop: topOf("#review_product"),
                  skinLabelBottom: bottomOf("#reviewSkinLabel"),
                  scentLabelBottom: bottomOf("#reviewScentLabel"),
                  skinPillsTop: topOf('[aria-labelledby="reviewSkinLabel"]'),
                  scentPillsTop: topOf('[aria-labelledby="reviewScentLabel"]')
                };
              });
              const pairAligned = (a, b) =>
                typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= MAX_OFFSET_PX;
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] #review_name and #review_email top edges align within ${MAX_OFFSET_PX}px`,
                pairAligned(metrics.nameTop, metrics.emailTop),
                JSON.stringify(metrics)
              );
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] #review_order_ref and #review_product top edges align within ${MAX_OFFSET_PX}px`,
                pairAligned(metrics.orderRefTop, metrics.productTop),
                JSON.stringify(metrics)
              );
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] #reviewSkinLabel and #reviewScentLabel and their pill groups stay aligned within ${MAX_OFFSET_PX}px`,
                pairAligned(metrics.skinLabelBottom, metrics.scentLabelBottom) &&
                  pairAligned(metrics.skinPillsTop, metrics.scentPillsTop),
                JSON.stringify(metrics)
              );
            } else {
              const metrics = await page.evaluate(() => {
                const topOf = (sel) => {
                  const el = document.querySelector(sel);
                  return el ? el.getBoundingClientRect().top : null;
                };
                return {
                  nameTop: topOf("#review_name"),
                  emailTop: topOf("#review_email"),
                  ratingTop: topOf("#review_rating"),
                  variantTop: topOf("#review_variant")
                };
              });
              const pairAligned = (a, b) =>
                typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= MAX_OFFSET_PX;
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] #review_name and #review_email top edges align within ${MAX_OFFSET_PX}px`,
                pairAligned(metrics.nameTop, metrics.emailTop),
                JSON.stringify(metrics)
              );
              check(
                `[${lang} ${route} @${vp.width}x${vp.height}] #review_rating and #review_variant top edges align within ${MAX_OFFSET_PX}px`,
                pairAligned(metrics.ratingTop, metrics.variantTop),
                JSON.stringify(metrics)
              );
            }
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  runner.finish({
    onFail: ({ errors }) => {
      emitWorkflowError("Form row alignment gate failed", errors.slice(0, 3).join("; "));
    }
  });
}

async function main() {
  await runTextLayout({
    viewports: VIEWPORTS,
    orphanBudget: ORPHAN_BUDGET,
    suiteName: "text-layout-wide.browser.test.js"
  });
  await runSpanishWideChecks();
  await runFooterWordmarkChecks();
  await runFormAlignmentChecks();
}

main().catch((err) => {
  console.error("FATAL ERROR IN text-layout-wide.browser.test.js:", err);
  emitWorkflowError(
    "Text-layout gate failed",
    `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
  );
  process.exit(1);
});

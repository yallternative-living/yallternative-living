/**
 * @fileoverview Part 2 of the PDP buy-box browser suite: single-PDP interaction
 * flows (sections 4-11):
 *
 *   4. scrolling one page end to end never shows two Add controls or none,
 *      and moves nothing (layout shift)
 *   5. the size pills, the price, the bar and ?variant= still move together
 *   6. apparel: "Size & fit guide" opens the fit notes; a sold-out size is
 *      neither selectable nor preselected
 *   7. the save heart, the 2-up related grid and the 44px lightbox dots
 *   8-9. sticky bar variant sheet, keyboard focus trap & disabled-radio edge
 *   10. PDP Alt-Points earn badge updates on variant and quantity changes
 *   11. tablet notify CTA wrapping and zero clipping (821/834/860px; EN & ES)
 *
 * Companion suite: scripts/pdp-buy-box-sweep.browser.test.js
 * Run: node scripts/pdp-buy-box-interactions.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const {
  startFixtureStaticServer,
  productRoute,
  resolveProductPricing,
  selectVariantProduct,
  selectApparelProduct,
  selectGiftCardProduct
} = require("./lib/fixture-static-server.js");
const {
  ROOT,
  DESKTOP,
  ON_SCREEN,
  CONCURRENCY,
  sleep,
  doubleRaf,
  waitFontsAndFrames,
  waitStickyVisible,
  waitSheetHidden,
  waitCartItems,
  createCheckRunner,
  createRecorder,
  runPool,
  openPage,
  readFirstScreen
} = require("./lib/pdp-buy-box-helpers.js");

const PHONE = { width: 375, height: 667, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };

const { check, finish, recordBrowserErrors } = createCheckRunner(
  "pdp-buy-box-interactions.browser.test.js"
);

async function run() {
  const pages = fs
    .readdirSync(path.join(ROOT, "products"))
    .filter((f) => f.endsWith(".html"))
    .sort();

  const fixtureServer = await startFixtureStaticServer();
  const { baseUrl: base, catalog } = fixtureServer;
  const salveProduct = selectVariantProduct(catalog, {
    hasNegativePriceDelta: true,
    hasPairsWith: true
  });
  const salveRoute = productRoute(salveProduct);
  const salvePricing = resolveProductPricing(salveProduct);
  const salveDefaultOpt = salvePricing.defaultOption;
  const salveAltOpt =
    salvePricing.options.find(
      (o) => !o.soldOut && o.label !== salveDefaultOpt.label && o.priceDelta !== 0
    ) || salvePricing.options.find((o) => !o.soldOut && o.label !== salveDefaultOpt.label);
  const salveAltParamSource =
    "[?&]variant=" +
    salveAltOpt.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "(\\+|%20)");
  const salveAltParamRe = new RegExp(salveAltParamSource);
  const soldOutApparel = selectApparelProduct(catalog, { hasSoldOutOption: true });
  const soldOutApparelRoute = productRoute(soldOutApparel);
  const nonApparelVariant = selectVariantProduct(catalog, { excludeCategory: "apparel" });
  const nonApparelVariantRoute = productRoute(nonApparelVariant);
  const openApparel = selectApparelProduct(catalog, {
    minOpenOptions: 2,
    excludeIds: [soldOutApparel.id]
  });
  const openApparelRoute = productRoute(openApparel);
  const openApparelPromoRoute = productRoute(openApparel, "?promo=WELCOME10");
  const posDeltaProduct = selectVariantProduct(catalog, { hasPositivePriceDelta: true });
  const posDeltaRoute = productRoute(posDeltaProduct);
  const giftCardRoute = productRoute(selectGiftCardProduct(catalog));
  let browser;
  try {
    browser = await launchBrowser({
      errorGuard: {
        ignoreFailedRequests: [/\/sw\.js(?:$|\?)/]
      }
    });

    /* ---- 4-11: independent sections run concurrently, emitted in exact order ---- */
    const mobile390 = {
      width: 390,
      height: 844,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1
    };
    const sectionTasks = [
      /* §4: scroll one page end to end */
      async () => {
        const rec = createRecorder(check);
        rec.log(`\n4. scrolling ${salveProduct.id} at 375x667`);
        const page = await openPage(browser, base, salveRoute, PHONE);
        try {
          const start = await readFirstScreen(page, ON_SCREEN);
          rec.check(
            "the bar stays hidden at first paint while the button starts below the fold",
            !start.barHasVisibleClass &&
              start.barAriaHidden === "true" &&
              !start.ctaOnScreen &&
              start.variantGroupOverlap === 0
          );
          const total = await page.evaluate(
            () => document.documentElement.scrollHeight - window.innerHeight
          );
          const bad = [];
          let sawButtonAlone = false;
          let sawBarAfter = false;
          let steps = 0;
          for (let y = 0; y <= total; y += 90) {
            await page.evaluate((top) => window.scrollTo(0, top), y);
            await sleep(120);
            const s = await readFirstScreen(page, ON_SCREEN);
            steps++;
            const expectedBar = !s.ctaOnScreen && s.scrolledPastCta;
            if (s.barShown !== expectedBar || (s.ctaOnScreen && s.barShown))
              bad.push(
                `y=${y} button=${s.ctaOnScreen} past=${s.scrolledPastCta} bar=${s.barShown}`
              );
            if (s.ctaOnScreen && !s.barShown) sawButtonAlone = true;
            if (sawButtonAlone && s.barShown && !s.ctaOnScreen) sawBarAfter = true;
          }
          rec.check(
            `at every one of ${steps} scroll positions #pdpStickyBar activates only after scrolling past the CTA and never doubles up`,
            steps > 10 && bad.length === 0,
            bad.slice(0, 5).join("; ")
          );
          /* Open the sticky variant sheet while scrolled past CTA, then scroll back
             to 14px under the stuck header and verify both bar and sheet close. */
          await page.evaluate(() => {
            const trigger = document.getElementById("pdpStickyVariantTrigger");
            if (trigger) trigger.click();
          });
          await waitSheetHidden(page, false, 1500);
          const stuck = await page.evaluate(() => {
            const header = document.querySelector(".site-header");
            const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
            if (!header || !cta) return null;
            const bottom = (parseFloat(getComputedStyle(header).top) || 0) + header.offsetHeight;
            window.scrollTo({
              top: Math.max(0, window.scrollY + cta.getBoundingClientRect().top - bottom - 14),
              behavior: "instant"
            });
            return bottom;
          });
          await page
            .waitForFunction(
              () => {
                const bar = document.getElementById("pdpStickyBar");
                const sheet = document.getElementById("pdpStickyVariantSheet");
                const barShown =
                  !!bar &&
                  bar.classList.contains("is-visible") &&
                  bar.getAttribute("aria-hidden") === "false";
                return !barShown && (!sheet || sheet.hidden);
              },
              { timeout: 1500 }
            )
            .catch(() => {});
          await doubleRaf(page);
          const under = await readFirstScreen(page, ON_SCREEN);
          const sheetClosed = await page.evaluate(() => {
            const sheet = document.getElementById("pdpStickyVariantSheet");
            return !sheet || sheet.hidden;
          });
          rec.check(
            "with the button whole and 14px under the stuck header, the bar hides and closes #pdpStickyVariantSheet",
            stuck !== null &&
              under.ctaOnScreen &&
              !under.barShown &&
              sheetClosed &&
              Math.abs(under.ctaTop - (stuck + 14)) <= 2,
            JSON.stringify({
              stuck,
              ctaTop: under.ctaTop,
              bar: under.barShown,
              on: under.ctaOnScreen,
              sheetClosed
            })
          );
          rec.check("the bar stays away while the page's own button is on screen", sawButtonAlone);
          rec.check("and appears once the button has scrolled away above", sawBarAfter);
          const end = await readFirstScreen(page, ON_SCREEN);
          rec.check(
            "showing and hiding the bar moves nothing on the page (shift " +
              (end.shift === null ? "n/a" : end.shift.toFixed(4)) +
              ")",
            end.shift !== null && end.shift < 0.01
          );
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §5: size, price, bar and URL together */
      async () => {
        const rec = createRecorder(check);
        rec.log("\n5. choosing a size at 375x667");
        const page = await openPage(browser, base, salveRoute, PHONE);
        try {
          const read = () =>
            page.evaluate(() => {
              const checked = document.querySelector(
                ".pdp-details .pdp-variant-group input:checked"
              );
              const add = document.getElementById("pdpAddToCart");
              const barAdd = document.querySelector(".pdp-sticky-add-btn");
              const triggerVal = document.querySelector("#pdpStickyBar .pdp-sticky-variant-value");
              const sheetChecked = document.querySelector(
                '#pdpStickyVariantSheet input[type="radio"]:checked'
              );
              return {
                pills: document.querySelectorAll(
                  ".pdp-details .pdp-variant-group input[type='radio']"
                ).length,
                pillHeights: [...document.querySelectorAll(".pdp-details .pdp-variant-option")].map(
                  (l) => Math.round(l.getBoundingClientRect().height)
                ),
                checked: checked ? checked.value : null,
                price: document.querySelector(".pdp-price").innerText.trim(),
                barPrice: document.querySelector(".pdp-sticky-price").textContent.trim(),
                barSelect: triggerVal ? triggerVal.textContent.trim() : null,
                sheetChecked: sheetChecked ? sheetChecked.value : null,
                addValue: add ? add.getAttribute("data-item-custom1-value") : null,
                barAddValue: barAdd ? barAdd.getAttribute("data-item-custom1-value") : null,
                search: window.location.search
              };
            });
          const before = await read();
          rec.check(
            "two size pills, each at least 44px tall",
            before.pills === salvePricing.options.length &&
              before.pillHeights.every((h) => h >= 44),
            JSON.stringify(before.pillHeights)
          );
          rec.check(
            `${salveDefaultOpt.label} is selected at ${salveDefaultOpt.formattedPrice}, on the page and on the bar`,
            before.checked === salveDefaultOpt.label &&
              before.price === salveDefaultOpt.formattedPrice &&
              before.barPrice === salveDefaultOpt.formattedPrice
          );
          await page.evaluate((altLabel) => {
            const input = [
              ...document.querySelectorAll('.pdp-variant-group input[type="radio"]')
            ].find((el) => el.value === altLabel);
            if (input) input.click();
          }, salveAltOpt.label);
          await page
            .waitForFunction(
              (expectedPrice, paramReSource) => {
                const price = document.querySelector(".pdp-price");
                return (
                  price &&
                  price.innerText.trim() === expectedPrice &&
                  new RegExp(paramReSource).test(window.location.search)
                );
              },
              { timeout: 1500 },
              salveAltOpt.formattedPrice,
              salveAltParamSource
            )
            .catch(() => {});
          const after = await read();
          rec.check(
            `picking ${salveAltOpt.label} moves the price, the bar, both add buttons and ?variant= together`,
            after.checked === salveAltOpt.label &&
              after.price === salveAltOpt.formattedPrice &&
              after.barPrice === salveAltOpt.formattedPrice &&
              after.barSelect === salveAltOpt.label &&
              after.addValue === salveAltOpt.label &&
              after.barAddValue === salveAltOpt.label &&
              salveAltParamRe.test(after.search),
            JSON.stringify(after)
          );
          await page.reload({ waitUntil: "networkidle2" });
          await waitFontsAndFrames(page);
          const reloaded = await read();
          rec.check(
            "the choice survives a reload",
            reloaded.checked === salveAltOpt.label &&
              reloaded.price === salveAltOpt.formattedPrice &&
              reloaded.barPrice === salveAltOpt.formattedPrice &&
              reloaded.barSelect === salveAltOpt.label,
            JSON.stringify(reloaded)
          );
          // Scroll past the buy button so the bar activates, then add from the bar.
          await page.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await waitStickyVisible(page, true, 2000);
          const scrolled = await readFirstScreen(page, ON_SCREEN);
          await page.evaluate(() => document.querySelector(".pdp-sticky-add-btn").click());
          await waitCartItems(page, 1, 2000);
          const cart = await page.evaluate(() => {
            try {
              return (JSON.parse(localStorage.getItem("yl-cart-v1")) || {}).items || [];
            } catch {
              return null;
            }
          });
          rec.check(
            "the bar adds the chosen size after scrolling past the buy button, at that size's price",
            scrolled.barShown &&
              Array.isArray(cart) &&
              cart.length === 1 &&
              cart[0].id === salveProduct.id &&
              cart[0].variantLabel === salveAltOpt.label &&
              cart[0].price + cart[0].variantDelta === salveAltOpt.unitPrice,
            JSON.stringify(cart)
          );
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §6a: apparel product with sold-out size */
      async () => {
        const rec = createRecorder(check);
        rec.log(`\n6. ${soldOutApparel.id} sizes at 375x667`);
        const page = await openPage(browser, base, soldOutApparelRoute, PHONE);
        try {
          const soldOut = ((soldOutApparel.variants && soldOutApparel.variants.options) || [])
            .filter((o) => o.soldOut)
            .map((o) => o.label);
          const open = ((soldOutApparel.variants && soldOutApparel.variants.options) || [])
            .filter((o) => !o.soldOut)
            .map((o) => o.label);
          rec.check(
            "the catalogue still has a sold-out and an open tank top size (the subject of this check)",
            soldOut.length > 0 && open.length > 0,
            JSON.stringify({ soldOut, open })
          );
          const s = await page.evaluate(() => {
            const radios = [
              ...document.querySelectorAll(".pdp-details .pdp-variant-group input[type='radio']")
            ];
            const link = document.querySelector(
              ".pdp-details .pdp-variant-group .pdp-size-guide-link"
            );
            const target = link ? document.querySelector(link.getAttribute("href")) : null;
            const r = link ? link.getBoundingClientRect() : null;
            return {
              radios: radios.map((x) => ({
                value: x.value,
                disabled: x.disabled,
                soldOut: x.getAttribute("data-sold-out") === "true",
                checked: x.checked
              })),
              linkText: link ? link.textContent.trim() : null,
              linkHeight: r ? Math.round(r.height) : 0,
              targetTag: target ? target.tagName : null,
              targetOpen: target ? target.open : null
            };
          });
          rec.check(
            "every sold-out size is marked data-sold-out (selectable) and none is preselected",
            s.radios.length === soldOut.length + open.length &&
              soldOut.every((label) =>
                s.radios.some((r) => r.value === label && r.soldOut && !r.disabled && !r.checked)
              ),
            JSON.stringify(s.radios)
          );
          rec.check(
            "the first size still on sale is the one preselected",
            s.radios.filter((r) => r.checked).length === 1 &&
              s.radios.find((r) => r.checked).value === open[0]
          );
          rec.check(
            '"Fit notes & sizing help" sits with the size pills, a 44px target, pointing at a closed accordion',
            s.linkText === "Fit notes & sizing help" &&
              s.linkHeight >= 44 &&
              s.targetTag === "DETAILS" &&
              s.targetOpen === false,
            JSON.stringify(s)
          );
          await page.evaluate(() => document.querySelector(".pdp-size-guide-link").click());
          await sleep(900);
          const opened = await page.evaluate(() => {
            const link = document.querySelector(".pdp-size-guide-link");
            const target = document.querySelector(link.getAttribute("href"));
            const r = target.getBoundingClientRect();
            const header = document.querySelector(".site-header").getBoundingClientRect();
            const help = target.querySelector(".pdp-fit-help");
            const helpLinks = help
              ? [...help.querySelectorAll("a")].map((a) => ({
                  href: a.getAttribute("href"),
                  text: a.textContent.trim(),
                  height: Math.round(a.getBoundingClientRect().height)
                }))
              : [];
            return {
              open: target.open,
              top: Math.round(r.top),
              headerBottom: Math.round(header.bottom),
              vh: window.innerHeight,
              focusOnSummary: document.activeElement === target.querySelector("summary"),
              hasHelp: !!help,
              helpLinks,
              text: target.textContent.replace(/\s+/g, " ").trim().slice(0, 40)
            };
          });
          rec.check(
            "it opens the fit notes, scrolls them clear of the header, and puts focus on them",
            opened.open &&
              opened.top >= opened.headerBottom &&
              opened.top < opened.vh - 44 &&
              opened.focusOnSummary,
            JSON.stringify(opened)
          );
          rec.check(
            "the expanded fit notes include pre-filled mailto, contact, and policy links with 44px targets",
            opened.hasHelp &&
              opened.helpLinks.some(
                (l) =>
                  l.href &&
                  l.href.startsWith("mailto:hello@yallternativeliving.com?subject=") &&
                  decodeURIComponent(l.href).includes(soldOutApparel.name) &&
                  l.height >= 44
              ) &&
              opened.helpLinks.some((l) => l.href === "../contact.html" && l.height >= 44) &&
              opened.helpLinks.some((l) => l.href === "../policies.html" && l.height >= 44),
            JSON.stringify(opened.helpLinks)
          );
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §6b: non-apparel variant product has no fit-guide link */
      async () => {
        const rec = createRecorder(check);
        const plain = await openPage(browser, base, nonApparelVariantRoute, PHONE);
        try {
          const none = await plain.evaluate(() => ({
            pills: document.querySelectorAll(".pdp-variant-group input[type='radio']").length,
            link: !!document.querySelector(".pdp-size-guide-link")
          }));
          rec.check(
            `${nonApparelVariant.id} has size pills and no fit-guide link`,
            none.pills > 0 && !none.link,
            JSON.stringify(none)
          );
        } finally {
          await plain.browserContext().close();
        }
        return rec;
      },

      /* §7: heart, related, lightbox */
      async () => {
        const rec = createRecorder(check);
        rec.log("\n7. save, related products and the photo viewer at 375x667");
        const page = await openPage(browser, base, salveRoute, PHONE);
        try {
          const s = await page.evaluate(() => {
            const heart = document.querySelector(".pdp-actions .pdp-wish-btn");
            const buy = document.getElementById("pdpBuyNow");
            const hr = heart ? heart.getBoundingClientRect() : null;
            const br = buy ? buy.getBoundingClientRect() : null;
            const grid = document.querySelector(".pdp-related .related-grid");
            const cards = grid ? [...grid.querySelectorAll(".related-card")] : [];
            return {
              heartName: heart ? heart.getAttribute("aria-label") : null,
              heartSize: hr ? [Math.round(hr.width), Math.round(hr.height)] : null,
              sameRow:
                hr && br ? Math.abs(hr.top + hr.height / 2 - (br.top + br.height / 2)) < 4 : false,
              columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0,
              cards: cards.length,
              cardWidths: cards.map((c) => Math.round(c.getBoundingClientRect().width)),
              clipped: cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length
            };
          });
          rec.check(
            "the save heart is in the action row beside Buy Now, 44px or more, with a name",
            /^Save .+ for later$/.test(s.heartName || "") &&
              s.heartSize &&
              s.heartSize[0] >= 44 &&
              s.heartSize[1] >= 44 &&
              s.sameRow,
            JSON.stringify(s)
          );
          rec.check(
            "related products are a 2-up grid, nothing clipped",
            s.cards >= 2 &&
              s.columns === 2 &&
              s.clipped === 0 &&
              s.cardWidths.every((w) => w >= 140),
            JSON.stringify(s)
          );
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.evaluate(() => document.getElementById("pdpGalleryOpen").click());
          await page.waitForSelector(".lightbox-dot", { visible: true, timeout: 5000 });
          const dots = await page.evaluate(() =>
            [...document.querySelectorAll(".lightbox-dot")].map((d) => {
              const r = d.getBoundingClientRect();
              return {
                w: Math.round(r.width),
                h: Math.round(r.height),
                inView: r.left >= 0 && r.right <= window.innerWidth
              };
            })
          );
          rec.check(
            `the photo viewer's ${dots.length} dots are each at least 44x44 and inside the screen`,
            dots.length >= 2 && dots.every((d) => d.w >= 44 && d.h >= 44 && d.inView),
            JSON.stringify(dots)
          );
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §8a & §8b: small phone sticky bar at 320x568 and 360x640 */
      ...[
        { width: 320, height: 568, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
        { width: 360, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
      ].map((vp) => async () => {
        const rec = createRecorder(check);
        rec.log(
          `\n8. the sticky bar on a small phone, ${soldOutApparel.id} at ${vp.width}x${vp.height}`
        );
        const page = await openPage(browser, base, soldOutApparelRoute, vp);
        try {
          /* Two of them, chosen on the page's own stepper before scrolling. */
          const stepped = await page.evaluate(() => {
            const plus = document.querySelector('.pdp-qty-btn[data-qty-step="1"]');
            const input = document.getElementById("pdpQty");
            if (!plus || !input) return null;
            plus.click();
            return input.value;
          });
          rec.check("the page's quantity stepper went to 2", stepped === "2", String(stepped));
          await page.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await waitStickyVisible(page, true, 2000);
          const bar = await page.evaluate(() => {
            const el = document.getElementById("pdpStickyBar");
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const add = el.querySelector(".pdp-sticky-add-btn");
            const select = el.querySelector("#pdpStickyVariantTrigger");
            const a = add ? add.getBoundingClientRect() : null;
            const sel = select ? select.getBoundingClientRect() : null;
            return {
              shown:
                el.classList.contains("is-visible") && r.height > 0 && r.top < window.innerHeight,
              height: Math.round(r.height),
              share: Number((r.height / window.innerHeight).toFixed(3)),
              addW: a ? Math.round(a.width) : 0,
              addH: a ? Math.round(a.height) : 0,
              addInside: !!a && a.left >= 0 && a.right <= window.innerWidth,
              selectW: sel ? Math.round(sel.width) : 0,
              selectH: sel ? Math.round(sel.height) : 0,
              sameRow:
                !!a && !!sel && Math.abs(a.top + a.height / 2 - (sel.top + sel.height / 2)) < 8,
              qty: add ? add.getAttribute("data-item-quantity") : null,
              docWidth: document.documentElement.scrollWidth
            };
          });
          rec.check(
            "the bar is showing at the foot of the page, with a size select and an Add button",
            !!bar && bar.shown && bar.addW > 0 && bar.selectW > 0,
            JSON.stringify(bar)
          );
          if (bar && bar.shown) {
            rec.check(
              `the bar is one row, ${bar.height}px (it was 152px, over a quarter of the screen)`,
              bar.height <= 76 && bar.sameRow,
              JSON.stringify(bar)
            );
            rec.check(
              `its select (${bar.selectW}x${bar.selectH}) and Add (${bar.addW}x${bar.addH}) are 44px targets inside the screen`,
              bar.selectH >= 44 &&
                bar.addH >= 44 &&
                bar.selectW >= 88 &&
                bar.addInside &&
                bar.docWidth <= vp.width,
              JSON.stringify(bar)
            );
            rec.check(
              "the bar's Add carries the quantity chosen on the page",
              bar.qty === "2",
              String(bar.qty)
            );
            /* Open the sticky sheet, test Escape focus restore, then pick the first open size. */
            const sheetEscapeOk = await page.evaluate(() => {
              const trigger = document.getElementById("pdpStickyVariantTrigger");
              const sheet = document.getElementById("pdpStickyVariantSheet");
              if (!trigger || !sheet) return false;
              trigger.click();
              const opened = !sheet.hidden && trigger.getAttribute("aria-expanded") === "true";
              sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
              const closed =
                sheet.hidden &&
                trigger.getAttribute("aria-expanded") === "false" &&
                document.activeElement === trigger;
              return opened && closed;
            });
            rec.check(
              "sticky bar sheet opens on trigger click, dismisses on Escape, and restores focus",
              sheetEscapeOk
            );
            await page.click("#pdpStickyVariantTrigger");
            await waitSheetHidden(page, false, 1500);
            const targetLabel = await page.evaluate(() => {
              const labels = Array.from(
                document.querySelectorAll("#pdpStickyVariantSheet .pdp-variant-option")
              );
              const openLabel = labels.find((lbl) => {
                const r = lbl.querySelector('input[type="radio"]');
                return r && r.value && !r.disabled && r.getAttribute("data-sold-out") !== "true";
              });
              if (!openLabel) return null;
              const rect = openLabel.getBoundingClientRect();
              const radio = openLabel.querySelector('input[type="radio"]');
              return {
                value: radio.value,
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2
              };
            });
            rec.check("an enabled sticky variant pill is visible to tap", !!targetLabel);
            if (targetLabel) {
              await page.mouse.click(targetLabel.x, targetLabel.y);
              await page
                .waitForFunction(
                  (expectedVal) => {
                    const trigger = document.getElementById("pdpStickyVariantTrigger");
                    const sheet = document.getElementById("pdpStickyVariantSheet");
                    const checked = document.querySelector(
                      '#pdpStickyVariantSheet input[type="radio"]:checked'
                    );
                    return (
                      !!checked &&
                      checked.value === expectedVal &&
                      !!sheet &&
                      sheet.hidden &&
                      !!trigger &&
                      trigger.getAttribute("aria-expanded") === "false" &&
                      document.activeElement === trigger
                    );
                  },
                  { timeout: 1500 },
                  targetLabel.value
                )
                .catch(() => {});
              const afterTap = await page.evaluate((expectedVal) => {
                const trigger = document.getElementById("pdpStickyVariantTrigger");
                const sheet = document.getElementById("pdpStickyVariantSheet");
                const checked = document.querySelector(
                  '#pdpStickyVariantSheet input[type="radio"]:checked'
                );
                return {
                  selected: checked ? checked.value : null,
                  expectedVal,
                  hidden: !!sheet && sheet.hidden,
                  expanded: trigger ? trigger.getAttribute("aria-expanded") : null,
                  focusRestored: !!trigger && document.activeElement === trigger
                };
              }, targetLabel.value);
              rec.check(
                "tapping a sticky variant label selects it, closes the sheet, and restores focus",
                afterTap.selected === afterTap.expectedVal &&
                  afterTap.hidden &&
                  afterTap.expanded === "false" &&
                  afterTap.focusRestored,
                JSON.stringify(afterTap)
              );
            }
            await page.evaluate(() =>
              document.querySelector("#pdpStickyBar .pdp-sticky-add-btn").click()
            );
            await waitCartItems(page, 1, 2000);
            const line = await page.evaluate(() => {
              try {
                const cart = JSON.parse(localStorage.getItem("yl-cart-v1") || "null");
                const items = (cart && cart.items) || [];
                return { lines: items.length, qty: items[0] ? items[0].qty : null };
              } catch {
                return null;
              }
            });
            rec.check(
              "pressing it puts 2 in the cart, not 1",
              !!line && line.lines === 1 && line.qty === 2,
              JSON.stringify(line)
            );
          }
        } finally {
          await page.browserContext().close();
        }
        return rec;
      }),

      /* §9a: EN promo banner layering, pointer taps & arrow keys */
      async () => {
        const rec = createRecorder(check);
        rec.log("\n9. sticky sheet promo layering, pointer taps, arrow keys & Spanish at 390x844");
        const page = await openPage(browser, base, openApparelPromoRoute, mobile390);
        try {
          await page.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });
          await page.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await page
            .waitForFunction(
              () => {
                const bar = document.getElementById("pdpStickyBar");
                const banner = document.getElementById("yl-promo-banner");
                if (!bar || !banner) return false;
                const barRect = bar.getBoundingClientRect();
                return (
                  bar.classList.contains("is-visible") &&
                  barRect.bottom <= window.innerHeight + 1 &&
                  banner.getBoundingClientRect().bottom <= barRect.top + 1
                );
              },
              { timeout: 2000 }
            )
            .catch(() => {});

          const beforeOpen = await page.evaluate(() => {
            const bar = document.getElementById("pdpStickyBar");
            const banner = document.getElementById("yl-promo-banner");
            if (!bar || !banner) return null;
            const barR = bar.getBoundingClientRect();
            const banR = banner.getBoundingClientRect();
            const cs = getComputedStyle(banner);
            return {
              barVisible: bar.classList.contains("is-visible"),
              bannerZ: Number(cs.zIndex),
              barZ: Number(getComputedStyle(bar).zIndex),
              bannerTop: Math.round(banR.top),
              bannerBottom: Math.round(banR.bottom),
              barTop: Math.round(barR.top),
              aboveBar: banR.bottom <= barR.top + 1
            };
          });
          rec.check(
            "promo banner sits below sticky bar z-index and above it vertically before sheet opens",
            !!beforeOpen &&
              beforeOpen.barVisible &&
              beforeOpen.bannerZ < beforeOpen.barZ &&
              beforeOpen.aboveBar,
            JSON.stringify(beforeOpen)
          );

          await page.click("#pdpStickyVariantTrigger");
          await page
            .waitForFunction(
              () => {
                const sheet = document.getElementById("pdpStickyVariantSheet");
                const banner = document.getElementById("yl-promo-banner");
                if (!sheet || sheet.hidden || !banner) return false;
                const cs = getComputedStyle(banner);
                return (
                  cs.opacity === "0" && cs.visibility === "hidden" && cs.pointerEvents === "none"
                );
              },
              { timeout: 1500 }
            )
            .catch(() => {});

          const openCheck = await page.evaluate(() => {
            const sheet = document.getElementById("pdpStickyVariantSheet");
            const banner = document.getElementById("yl-promo-banner");
            if (!sheet || !banner) return null;
            const pills = Array.from(sheet.querySelectorAll(".pdp-variant-option"));
            const hitResults = pills.map((pill) => {
              const r = pill.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return {
                text: pill.textContent.trim(),
                insideSheet: !!hit && sheet.contains(hit),
                hitPromo: !!hit && banner.contains(hit)
              };
            });
            const banCs = getComputedStyle(banner);
            return {
              sheetOpen: !sheet.hidden,
              pillCount: pills.length,
              allUnblocked:
                hitResults.length >= 2 && hitResults.every((h) => h.insideSheet && !h.hitPromo),
              bannerHidden:
                banCs.opacity === "0" &&
                banCs.visibility === "hidden" &&
                banCs.pointerEvents === "none",
              scrollWidth: sheet.scrollWidth,
              clientWidth: sheet.clientWidth,
              hitResults
            };
          });
          rec.check(
            "opening sticky sheet hides promo banner and every size pill hit-tests inside the sheet",
            !!openCheck &&
              openCheck.sheetOpen &&
              openCheck.allUnblocked &&
              openCheck.bannerHidden &&
              openCheck.scrollWidth <= openCheck.clientWidth,
            JSON.stringify(openCheck)
          );

          /* Arrow-key navigation moves selection without closing the sheet. */
          const beforeArrow = await page.evaluate(() => {
            const checked = document.querySelector(
              '#pdpStickyVariantSheet input[type="radio"]:checked'
            );
            if (checked) checked.focus();
            return checked ? checked.value : null;
          });
          await page.keyboard.press("ArrowRight");
          await page
            .waitForFunction(
              (prev) => {
                const checked = document.querySelector(
                  '#pdpStickyVariantSheet input[type="radio"]:checked'
                );
                return !!checked && checked.value !== prev;
              },
              { timeout: 1500 },
              beforeArrow
            )
            .catch(() => {});
          const afterArrow = await page.evaluate(() => {
            const sheet = document.getElementById("pdpStickyVariantSheet");
            const checked = document.querySelector(
              '#pdpStickyVariantSheet input[type="radio"]:checked'
            );
            return {
              value: checked ? checked.value : null,
              sheetStillOpen: !!sheet && !sheet.hidden
            };
          });
          rec.check(
            "arrow keys change sticky sheet radio selection without closing the sheet",
            !!beforeArrow &&
              !!afterArrow.value &&
              afterArrow.value !== beforeArrow &&
              afterArrow.sheetStillOpen,
            JSON.stringify({ beforeArrow, afterArrow })
          );

          /* Real pointer tap on a different enabled option selects it, closes the sheet,
             restores focus to the trigger, and restores the promo banner without layout jump. */
          const pillToTap = await page.evaluate((currentVal) => {
            const labels = Array.from(
              document.querySelectorAll("#pdpStickyVariantSheet .pdp-variant-option")
            );
            const pick =
              labels.find((lbl) => {
                const r = lbl.querySelector('input[type="radio"]');
                return (
                  r &&
                  !r.disabled &&
                  r.getAttribute("data-sold-out") !== "true" &&
                  r.value !== currentVal
                );
              }) ||
              labels.find((lbl) => {
                const r = lbl.querySelector('input[type="radio"]');
                return r && !r.disabled;
              });
            if (!pick) return null;
            const rect = pick.getBoundingClientRect();
            const radio = pick.querySelector('input[type="radio"]');
            return {
              value: radio.value,
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2
            };
          }, afterArrow.value);
          rec.check("an enabled pill is available for pointer tap", !!pillToTap);
          if (pillToTap) {
            await page.mouse.click(pillToTap.x, pillToTap.y);
            await page
              .waitForFunction(
                (expectedVal) => {
                  const trigger = document.getElementById("pdpStickyVariantTrigger");
                  const sheet = document.getElementById("pdpStickyVariantSheet");
                  const banner = document.getElementById("yl-promo-banner");
                  const checked = document.querySelector(
                    '#pdpStickyVariantSheet input[type="radio"]:checked'
                  );
                  if (!checked || !sheet || !trigger || !banner) return false;
                  const banCs = getComputedStyle(banner);
                  return (
                    checked.value === expectedVal &&
                    sheet.hidden &&
                    document.activeElement === trigger &&
                    banCs.opacity === "1" &&
                    banCs.visibility === "visible" &&
                    banCs.pointerEvents !== "none"
                  );
                },
                { timeout: 1500 },
                pillToTap.value
              )
              .catch(() => {});
            const afterClose = await page.evaluate((expectedVal) => {
              const trigger = document.getElementById("pdpStickyVariantTrigger");
              const sheet = document.getElementById("pdpStickyVariantSheet");
              const banner = document.getElementById("yl-promo-banner");
              const bar = document.getElementById("pdpStickyBar");
              const checked = document.querySelector(
                '#pdpStickyVariantSheet input[type="radio"]:checked'
              );
              const banR = banner ? banner.getBoundingClientRect() : null;
              const barR = bar ? bar.getBoundingClientRect() : null;
              const banCs = banner ? getComputedStyle(banner) : null;
              return {
                selected: checked ? checked.value : null,
                expectedVal,
                sheetHidden: !!sheet && sheet.hidden,
                focusRestored: !!trigger && document.activeElement === trigger,
                bannerVisible:
                  !!banCs &&
                  banCs.opacity === "1" &&
                  banCs.visibility === "visible" &&
                  banCs.pointerEvents !== "none",
                bannerTop: banR ? Math.round(banR.top) : null,
                bannerBottom: banR ? Math.round(banR.bottom) : null,
                aboveBar: !!banR && !!barR && banR.bottom <= barR.top + 1
              };
            }, pillToTap.value);
            rec.check(
              "tapping a pill updates selection, closes sheet, restores focus, and restores promo banner without jump",
              afterClose.selected === afterClose.expectedVal &&
                afterClose.sheetHidden &&
                afterClose.focusRestored &&
                afterClose.bannerVisible &&
                afterClose.aboveBar &&
                !!beforeOpen &&
                Math.abs(afterClose.bannerTop - beforeOpen.bannerTop) <= 1 &&
                Math.abs(afterClose.bannerBottom - beforeOpen.bannerBottom) <= 1,
              JSON.stringify({ beforeOpen, afterClose })
            );
          }
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §9b: Spanish mode (yl-lang=es) at 390x844 in isolated context */
      async () => {
        const rec = createRecorder(check);
        const esPage = await openPage(browser, base, openApparelPromoRoute, mobile390, {
          lang: "es"
        });
        try {
          await esPage
            .waitForFunction(
              () =>
                (document.documentElement.getAttribute("data-yl-lang") ||
                  document.documentElement.lang) === "es",
              { timeout: 2000 }
            )
            .catch(() => {});
          await esPage.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await waitStickyVisible(esPage, true, 2000);
          await esPage.click("#pdpStickyVariantTrigger");
          await waitSheetHidden(esPage, false, 1500);
          const esSheet = await esPage.evaluate(() => {
            const sheet = document.getElementById("pdpStickyVariantSheet");
            const pills = sheet ? Array.from(sheet.querySelectorAll(".pdp-variant-option")) : [];
            const sRect = sheet ? sheet.getBoundingClientRect() : null;
            return {
              lang:
                document.documentElement.getAttribute("data-yl-lang") ||
                document.documentElement.lang,
              sheetOpen: !!sheet && !sheet.hidden,
              scrollWidth: sheet ? sheet.scrollWidth : null,
              clientWidth: sheet ? sheet.clientWidth : null,
              pillCount: pills.length,
              allInsideBounds:
                !!sRect &&
                pills.length >= 2 &&
                pills.every((p) => {
                  const r = p.getBoundingClientRect();
                  return r.left >= sRect.left - 1 && r.right <= sRect.right + 1;
                })
            };
          });
          rec.check(
            "Spanish mode sticky variant sheet has 0px horizontal overflow at 390x844",
            esSheet.lang === "es" &&
              esSheet.sheetOpen &&
              esSheet.scrollWidth <= esSheet.clientWidth &&
              esSheet.allInsideBounds,
            JSON.stringify(esSheet)
          );
        } finally {
          await esPage.browserContext().close();
        }
        return rec;
      },

      /* §9c: Keyboard focus trap, aria-modal, arrow selection, Escape fallback & all-disabled edge case */
      async () => {
        const rec = createRecorder(check);
        const trapPage = await openPage(browser, base, openApparelRoute, mobile390);
        try {
          await trapPage.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await waitStickyVisible(trapPage, true, 2000);
          await trapPage.click("#pdpStickyVariantTrigger");
          await trapPage
            .waitForFunction(
              () => {
                const sheet = document.getElementById("pdpStickyVariantSheet");
                const checked = sheet ? sheet.querySelector('input[type="radio"]:checked') : null;
                return !!sheet && !sheet.hidden && !!checked && document.activeElement === checked;
              },
              { timeout: 1500 }
            )
            .catch(() => {});

          const describeActive = () =>
            trapPage.evaluate(() => {
              const sheet = document.getElementById("pdpStickyVariantSheet");
              const close = document.getElementById("pdpStickyVariantSheetClose");
              const trigger = document.getElementById("pdpStickyVariantTrigger");
              const checked = sheet ? sheet.querySelector('input[type="radio"]:checked') : null;
              const active = document.activeElement;
              return {
                ariaModal: sheet ? sheet.getAttribute("aria-modal") : null,
                sheetOpen: !!sheet && !sheet.hidden,
                insideSheet: !!sheet && !!active && sheet.contains(active),
                onClose: !!close && active === close,
                onCheckedRadio: !!checked && active === checked,
                onTrigger: !!trigger && active === trigger,
                checkedVal: checked ? checked.value : null,
                activeTag: active ? active.tagName : null,
                activeId: active ? active.id : null
              };
            });
          const waitFocused = (targetIdOrRadio) =>
            trapPage
              .waitForFunction(
                (mode) => {
                  if (mode === "close") {
                    return (
                      document.activeElement ===
                      document.getElementById("pdpStickyVariantSheetClose")
                    );
                  }
                  if (mode === "checked") {
                    const sheet = document.getElementById("pdpStickyVariantSheet");
                    const checked = sheet
                      ? sheet.querySelector('input[type="radio"]:checked')
                      : null;
                    return !!checked && document.activeElement === checked;
                  }
                  if (mode === "trigger") {
                    const sheet = document.getElementById("pdpStickyVariantSheet");
                    return (
                      !!sheet &&
                      sheet.hidden &&
                      document.activeElement === document.getElementById("pdpStickyVariantTrigger")
                    );
                  }
                  return false;
                },
                { timeout: 1500 },
                targetIdOrRadio
              )
              .catch(() => {});

          const initialTrap = await describeActive();
          rec.check(
            "sticky variant sheet exposes aria-modal='true' and focuses the checked radio on open at 390x844",
            initialTrap.ariaModal === "true" && initialTrap.sheetOpen && initialTrap.onCheckedRadio,
            JSON.stringify(initialTrap)
          );

          await trapPage.keyboard.press("Tab");
          await waitFocused("close");
          const afterTab1 = await describeActive();
          rec.check(
            "Tab #1 from checked radio wraps to #pdpStickyVariantSheetClose instead of escaping",
            afterTab1.sheetOpen && afterTab1.insideSheet && afterTab1.onClose,
            JSON.stringify(afterTab1)
          );

          await trapPage.keyboard.press("Tab");
          await waitFocused("checked");
          const afterTab2 = await describeActive();
          rec.check(
            "Tab #2 from #pdpStickyVariantSheetClose returns to the checked radio",
            afterTab2.sheetOpen && afterTab2.insideSheet && afterTab2.onCheckedRadio,
            JSON.stringify(afterTab2)
          );

          await trapPage.keyboard.down("Shift");
          await trapPage.keyboard.press("Tab");
          await trapPage.keyboard.up("Shift");
          await waitFocused("close");
          const afterShiftTab1 = await describeActive();
          rec.check(
            "Shift+Tab #1 from checked radio moves to #pdpStickyVariantSheetClose",
            afterShiftTab1.sheetOpen && afterShiftTab1.insideSheet && afterShiftTab1.onClose,
            JSON.stringify(afterShiftTab1)
          );

          await trapPage.keyboard.down("Shift");
          await trapPage.keyboard.press("Tab");
          await trapPage.keyboard.up("Shift");
          await waitFocused("checked");
          const afterShiftTab2 = await describeActive();
          rec.check(
            "Shift+Tab #2 from #pdpStickyVariantSheetClose wraps back to the checked radio",
            afterShiftTab2.sheetOpen && afterShiftTab2.insideSheet && afterShiftTab2.onCheckedRadio,
            JSON.stringify(afterShiftTab2)
          );

          await trapPage.keyboard.press("ArrowRight");
          await trapPage
            .waitForFunction(
              (prev) => {
                const checked = document.querySelector(
                  '#pdpStickyVariantSheet input[type="radio"]:checked'
                );
                return !!checked && checked.value !== prev;
              },
              { timeout: 1500 },
              initialTrap.checkedVal
            )
            .catch(() => {});
          const afterArrowTrap = await describeActive();
          await trapPage.keyboard.press("Tab");
          await waitFocused("close");
          const afterArrowTab = await describeActive();
          rec.check(
            "arrow-key radio selection stays open and subsequent Tab still wraps to #pdpStickyVariantSheetClose",
            afterArrowTrap.sheetOpen &&
              afterArrowTrap.checkedVal !== initialTrap.checkedVal &&
              afterArrowTab.sheetOpen &&
              afterArrowTab.insideSheet &&
              afterArrowTab.onClose,
            JSON.stringify({ initialTrap, afterArrowTrap, afterArrowTab })
          );

          await trapPage.keyboard.press("Escape");
          await waitFocused("trigger");
          const afterEsc = await describeActive();
          rec.check(
            "Escape closes the sticky variant sheet and restores focus to #pdpStickyVariantTrigger",
            !afterEsc.sheetOpen && afterEsc.onTrigger,
            JSON.stringify(afterEsc)
          );

          /* Document-level Escape fallback when focus is outside the sheet */
          await trapPage.click("#pdpStickyVariantTrigger");
          await waitSheetHidden(trapPage, false, 1500);
          await trapPage.evaluate(() => {
            if (document.activeElement && typeof document.activeElement.blur === "function") {
              document.activeElement.blur();
            }
          });
          await trapPage.keyboard.press("Escape");
          await waitFocused("trigger");
          const afterDocEsc = await describeActive();
          rec.check(
            "document-level Escape fallback closes open sheet and restores focus to #pdpStickyVariantTrigger",
            !afterDocEsc.sheetOpen && afterDocEsc.onTrigger,
            JSON.stringify(afterDocEsc)
          );

          /* Edge case: all variant radios disabled -> focus stays on #pdpStickyVariantSheetClose */
          await trapPage.evaluate(() => {
            document
              .querySelectorAll('#pdpStickyVariantSheet input[type="radio"]')
              .forEach((r) => (r.disabled = true));
          });
          await trapPage.click("#pdpStickyVariantTrigger");
          await waitFocused("close");
          const disabledOpen = await describeActive();
          await trapPage.keyboard.press("Tab");
          await doubleRaf(trapPage);
          const disabledTab = await describeActive();
          await trapPage.keyboard.down("Shift");
          await trapPage.keyboard.press("Tab");
          await trapPage.keyboard.up("Shift");
          await doubleRaf(trapPage);
          const disabledShiftTab = await describeActive();
          rec.check(
            "when all variant radios are disabled, focus stays trapped on #pdpStickyVariantSheetClose",
            disabledOpen.sheetOpen &&
              disabledOpen.onClose &&
              disabledTab.sheetOpen &&
              disabledTab.onClose &&
              disabledShiftTab.sheetOpen &&
              disabledShiftTab.onClose,
            JSON.stringify({ disabledOpen, disabledTab, disabledShiftTab })
          );
        } finally {
          await trapPage.browserContext().close();
        }
        return rec;
      },

      /* §10: PDP Alt-Points earn badge inside .pdp-price-row */
      async () => {
        const rec = createRecorder(check);
        rec.log("\n10. PDP Alt-Points earn badge inside .pdp-price-row");
        const page = await openPage(browser, base, posDeltaRoute, DESKTOP);
        try {
          const initial = await page.evaluate(() => {
            const badge = document.querySelector(".pdp-price-row .alt-points-badge");
            const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
            const priceEl = document.querySelector(".pdp-price-row .pdp-price-value");
            const radios = [...document.querySelectorAll(".pdp-variant-group input[type='radio']")];
            return {
              hasBadge: !!badge,
              tpl: badge ? badge.getAttribute("data-i18n-tpl") : null,
              pts: vars.points ? Number(vars.points) : null,
              price: priceEl ? Number(priceEl.textContent.trim()) : null,
              radios: radios.map((r) => ({
                value: r.value,
                checked: r.checked,
                delta: Number(r.getAttribute("data-delta") || 0),
                disabled: r.disabled
              }))
            };
          });
          rec.check(
            `${posDeltaProduct.id} PDP renders .alt-points-badge inside .pdp-price-row with default variant earn count`,
            initial.hasBadge &&
              initial.tpl === "tpl.earnPoints" &&
              initial.price > 0 &&
              initial.pts === Math.floor(initial.price),
            JSON.stringify(initial)
          );

          // Select a higher-priced variant
          const higherIdx = initial.radios.findIndex(
            (r) => !r.checked && !r.disabled && r.delta > 0
          );
          if (higherIdx >= 0) {
            await page.evaluate((idx) => {
              const r = document.querySelectorAll(".pdp-variant-group input[type='radio']")[idx];
              if (r) r.click();
            }, higherIdx);
            await page
              .waitForFunction(
                (prevPrice) => {
                  const badge = document.querySelector(".pdp-price-row .alt-points-badge");
                  const vars = badge
                    ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}")
                    : {};
                  const priceEl = document.querySelector(".pdp-price-row .pdp-price-value");
                  const price = priceEl ? Number(priceEl.textContent.trim()) : 0;
                  const pts = vars.points ? Number(vars.points) : 0;
                  return price > prevPrice && pts === Math.floor(price);
                },
                { timeout: 1500 },
                initial.price
              )
              .catch(() => {});
            const afterVariant = await page.evaluate(() => {
              const badge = document.querySelector(".pdp-price-row .alt-points-badge");
              const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
              const priceEl = document.querySelector(".pdp-price-row .pdp-price-value");
              return {
                pts: vars.points ? Number(vars.points) : null,
                price: priceEl ? Number(priceEl.textContent.trim()) : null
              };
            });
            rec.check(
              "selecting a higher-priced variant updates .alt-points-badge immediately",
              afterVariant.price > initial.price &&
                afterVariant.pts === Math.floor(afterVariant.price),
              JSON.stringify(afterVariant)
            );

            // Increase #pdpQty via stepper button (+1 -> qty 2)
            await page.evaluate(() => {
              const inc = document.querySelector('.pdp-qty-btn[data-qty-step="1"]');
              if (inc) inc.click();
            });
            await page
              .waitForFunction(
                (expectedPts) => {
                  const badge = document.querySelector(".pdp-price-row .alt-points-badge");
                  const vars = badge
                    ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}")
                    : {};
                  const qty = document.getElementById("pdpQty");
                  return (
                    qty &&
                    Number(qty.value) === 2 &&
                    vars.points &&
                    Number(vars.points) === expectedPts
                  );
                },
                { timeout: 1500 },
                Math.floor(afterVariant.price * 2)
              )
              .catch(() => {});
            const afterQty = await page.evaluate(() => {
              const badge = document.querySelector(".pdp-price-row .alt-points-badge");
              const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
              const qty = document.getElementById("pdpQty");
              return {
                pts: vars.points ? Number(vars.points) : null,
                qty: qty ? Number(qty.value) : null
              };
            });
            rec.check(
              "increasing #pdpQty updates .alt-points-badge to Math.floor(unitPrice * qty)",
              afterQty.qty === 2 && afterQty.pts === Math.floor(afterVariant.price * 2),
              JSON.stringify(afterQty)
            );
          } else {
            rec.check(
              `${posDeltaProduct.id} has a higher-priced variant to select`,
              false,
              JSON.stringify(initial)
            );
          }
        } finally {
          await page.browserContext().close();
        }
        return rec;
      },

      /* §11: tablet notify CTA wrapping & zero horizontal clipping (EN & ES) */
      async () => {
        const rec = createRecorder(check);
        rec.log(
          "\n11. tablet notify CTA wrapping and zero clipping (821px, 834px, 860px; EN & ES)"
        );
        const comingSoonFile = pages.find((file) => {
          const html = fs.readFileSync(path.join(ROOT, "products", file), "utf8");
          return html.includes("yl-notify-toggle") && html.includes("stock-badge coming-soon");
        });
        const soldOutFile = pages.find((file) => {
          const html = fs.readFileSync(path.join(ROOT, "products", file), "utf8");
          return html.includes("yl-notify-toggle") && html.includes("stock-badge sold-out");
        });
        rec.check(
          "catalogue has at least one coming-soon and one sold-out notify PDP to verify",
          Boolean(comingSoonFile && soldOutFile),
          JSON.stringify({ comingSoonFile, soldOutFile })
        );

        const tabletTargets = [
          { kind: "coming-soon", file: comingSoonFile },
          { kind: "sold-out", file: soldOutFile }
        ].filter((t) => Boolean(t.file));
        const tabletWidths = [821, 834, 860];
        const langs = [
          { code: "en", query: "" },
          { code: "es", query: "?lang=es" }
        ];

        for (const target of tabletTargets) {
          for (const lang of langs) {
            const urlPath = `/products/${target.file}${lang.query}`;
            const page = await openPage(browser, base, urlPath, {
              width: tabletWidths[0],
              height: 1024,
              deviceScaleFactor: 1
            });
            try {
              const failures = [];
              for (const width of tabletWidths) {
                await page.setViewport({ width, height: 1024, deviceScaleFactor: 1 });
                await sleep(80);
                const metrics = await page.evaluate(() => {
                  const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
                  const compare = document.querySelector(".pdp-actions .pdp-compare-btn");
                  if (!cta) return { hasCta: false };
                  const ctaRect = cta.getBoundingClientRect();
                  const compareRect = compare ? compare.getBoundingClientRect() : null;
                  return {
                    hasCta: true,
                    text: cta.textContent.trim(),
                    scrollWidth: cta.scrollWidth,
                    clientWidth: cta.clientWidth,
                    ctaWidth: Math.round(ctaRect.width),
                    ctaBottom: Math.round(ctaRect.bottom),
                    compareTop: compareRect ? Math.round(compareRect.top) : null
                  };
                });
                if (!metrics.hasCta || metrics.scrollWidth > metrics.clientWidth) {
                  failures.push({ width, ...metrics });
                }
              }
              rec.check(
                `${target.kind} (${target.file}, ${lang.code}) notify CTA has zero horizontal clipping at ${tabletWidths.join("px, ")}px`,
                failures.length === 0,
                JSON.stringify(failures)
              );

              // At desktop (1280px), notify CTA and Compare should remain side by side on one row
              await page.setViewport(DESKTOP);
              await sleep(80);
              const desktopRow = await page.evaluate(() => {
                const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
                const compare = document.querySelector(".pdp-actions .pdp-compare-btn");
                if (!cta || !compare) return { ok: false };
                const ctaRect = cta.getBoundingClientRect();
                const compareRect = compare.getBoundingClientRect();
                return {
                  ok:
                    cta.scrollWidth <= cta.clientWidth &&
                    Math.abs(ctaRect.top - compareRect.top) <= 4 &&
                    compareRect.left >= ctaRect.right - 1,
                  ctaScrollWidth: cta.scrollWidth,
                  ctaClientWidth: cta.clientWidth,
                  ctaTop: Math.round(ctaRect.top),
                  compareTop: Math.round(compareRect.top),
                  ctaRight: Math.round(ctaRect.right),
                  compareLeft: Math.round(compareRect.left)
                };
              });
              rec.check(
                `${target.kind} (${target.file}, ${lang.code}) keeps notify CTA and Compare side by side on desktop (1280px)`,
                desktopRow.ok,
                JSON.stringify(desktopRow)
              );
            } finally {
              await page.browserContext().close();
            }
          }
        }
        return rec;
      },

      /* §12: live zero-stock PDP mounts scent-matched alternatives shelf with >=44px rows */
      async () => {
        const rec = createRecorder(check);
        rec.log(`\n12. sold-out PDP scent-matched alternatives shelf (${salveProduct.id})`);
        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        try {
          await page.setViewport(DESKTOP);
          await page.setBypassServiceWorker(true);
          await page.setRequestInterception(true);
          page.on("request", (req) => {
            if (req.url().includes("/api/inventory")) {
              return req.respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  products: { [salveProduct.id]: { tracked: true, available: 0 } }
                })
              });
            }
            if (!req.url().startsWith(base)) return req.abort();
            return req.continue();
          });
          await page.goto(base + salveRoute, { waitUntil: "networkidle0" });
          await page.waitForSelector("#pdpAlternativesShelf a.pdp-alt-row", { timeout: 5000 });

          const shelfInfo = await page.evaluate(() => {
            const shelf = document.getElementById("pdpAlternativesShelf");
            const rows = shelf ? [...shelf.querySelectorAll("a.pdp-alt-row")] : [];
            return {
              present: !!shelf,
              heading: shelf?.querySelector(".pdp-alts-heading")?.textContent?.trim() || "",
              count: rows.length,
              allProductLinks: rows.every((a) =>
                /^\/products\/[^/]+\.html$/.test(a.getAttribute("href") || "")
              ),
              minHeight: rows.length
                ? Math.min(...rows.map((a) => Math.round(a.getBoundingClientRect().height)))
                : 0,
              hasInStockPills: rows.every(
                (a) => a.querySelector(".pdp-alt-stock")?.textContent?.trim() === "In stock"
              )
            };
          });
          rec.check(
            "live zero-stock swap mounts #pdpAlternativesShelf with 1-3 buyable links and >=44px rows",
            shelfInfo.present &&
              shelfInfo.count >= 1 &&
              shelfInfo.count <= 3 &&
              shelfInfo.allProductLinks &&
              shelfInfo.hasInStockPills &&
              shelfInfo.minHeight >= 44,
            JSON.stringify(shelfInfo)
          );
        } finally {
          await ctx.close();
        }
        return rec;
      },

      /* §13: Desktop 1024px sticky gallery balance & non-overlap on gift card PDP */
      async () => {
        const rec = createRecorder(check);
        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        try {
          await page.setViewport({ width: 1024, height: 900 });
          await page.setBypassServiceWorker(true);
          await page.goto(base + salveRoute, { waitUntil: "networkidle0" });
          const salveSticky = await page.evaluate(() => {
            const g = document.querySelector(".pdp-layout > .pdp-gallery");
            return g ? getComputedStyle(g).position : null;
          });
          rec.check(
            "1024x900: standard PDP .pdp-gallery uses position: sticky",
            salveSticky === "sticky",
            `position=${salveSticky}`
          );

          await page.goto(base + giftCardRoute, {
            waitUntil: "networkidle0"
          });
          const gcCheck = await page.evaluate(() => {
            const g = document.querySelector(".pdp-layout-gc > .pdp-gallery");
            const s = document.querySelector(".pdp-layout-gc > section");
            const pos = g ? getComputedStyle(g).position : null;
            const gr = g ? g.getBoundingClientRect() : null;
            const sr = s ? s.getBoundingClientRect() : null;
            return {
              position: pos,
              overlaps: !!(gr && sr && gr.bottom > sr.top + 1)
            };
          });
          rec.check(
            "1024x900: gift-card PDP disables sticky gallery and never overlaps balance section",
            gcCheck.position !== "sticky" && !gcCheck.overlaps,
            JSON.stringify(gcCheck)
          );
        } finally {
          await ctx.close();
        }
        return rec;
      },

      /* §14: Lazy-loading network gates for pdp-sticky-bar.js and pdp-ritual.js */
      async () => {
        const rec = createRecorder(check);
        rec.log(
          `\n14. lazy-loading gates for pdp-sticky-bar.js & pdp-ritual.js on ${salveProduct.id}`
        );
        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        try {
          const requestedUrls = [];
          page.on("request", (req) => requestedUrls.push(req.url()));
          await page.setViewport(DESKTOP);
          await page.setBypassServiceWorker(true);
          await page.goto(base + salveRoute, { waitUntil: "networkidle0" });

          const stickyBefore = requestedUrls.filter((u) =>
            u.includes("/assets/js/pdp-sticky-bar.js")
          ).length;
          const ritualBefore = requestedUrls.filter((u) =>
            u.includes("/assets/js/pdp-ritual.js")
          ).length;

          rec.check(
            "desktop PDP initial load makes 0 network requests for assets/js/pdp-sticky-bar.js",
            stickyBefore === 0,
            `requests=${stickyBefore}`
          );
          rec.check(
            "non-scrolling desktop PDP load makes 0 network requests for assets/js/pdp-ritual.js",
            ritualBefore === 0,
            `requests=${ritualBefore}`
          );

          /* Desktop variant selection still works immediately without pdp-sticky-bar.js */
          await page.evaluate((altLabel) => {
            const radio = [
              ...document.querySelectorAll('.pdp-details .pdp-variant-group input[type="radio"]')
            ].find((r) => r.value === altLabel);
            if (radio) {
              radio.checked = true;
              radio.dispatchEvent(new Event("change", { bubbles: true }));
            }
          }, salveAltOpt.label);
          await doubleRaf(page);
          const desktopVariantText = await page.evaluate(
            () => document.getElementById("pdpVariantCurrent")?.textContent || ""
          );
          const stickyAfterVariant = requestedUrls.filter((u) =>
            u.includes("/assets/js/pdp-sticky-bar.js")
          ).length;
          rec.check(
            "desktop variant selection syncs #pdpVariantCurrent without loading pdp-sticky-bar.js",
            desktopVariantText.includes(salveAltOpt.label) && stickyAfterVariant === 0,
            `text=${JSON.stringify(desktopVariantText)} stickyRequests=${stickyAfterVariant}`
          );

          /* Scrolling to #pdpRitualSection loads pdp-ritual.js and initializes it */
          await page.evaluate(() => {
            const sec = document.getElementById("pdpRitualSection");
            if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
          });
          await page
            .waitForFunction(
              () =>
                Boolean(window.YL_PDP_RITUAL) &&
                Boolean(document.getElementById("pdpRitualSection")?._ylRitualInit),
              { timeout: 3000 }
            )
            .catch(() => {});
          const ritualAfterScroll = requestedUrls.filter((u) =>
            u.includes("/assets/js/pdp-ritual.js")
          ).length;
          const ritualInitialized = await page.evaluate(
            () =>
              Boolean(window.YL_PDP_RITUAL) &&
              Boolean(document.getElementById("pdpRitualSection")?._ylRitualInit)
          );
          rec.check(
            "scrolling to #pdpRitualSection lazy-loads and initializes assets/js/pdp-ritual.js",
            ritualAfterScroll >= 1 && ritualInitialized,
            `requests=${ritualAfterScroll} initialized=${ritualInitialized}`
          );

          /* Resizing desktop viewport below 768px lazy-loads pdp-sticky-bar.js */
          await page.setViewport(PHONE);
          await page
            .waitForFunction(
              () =>
                Boolean(window.YL_PDP_STICKY_BAR) &&
                Boolean(document.getElementById("pdpStickyBar")?._ylStickyInit),
              { timeout: 3000 }
            )
            .catch(() => {});
          const stickyAfterResize = requestedUrls.filter((u) =>
            u.includes("/assets/js/pdp-sticky-bar.js")
          ).length;
          const stickyInitialized = await page.evaluate(
            () =>
              Boolean(window.YL_PDP_STICKY_BAR) &&
              Boolean(document.getElementById("pdpStickyBar")?._ylStickyInit)
          );
          rec.check(
            "resizing below 768px lazy-loads and initializes assets/js/pdp-sticky-bar.js",
            stickyAfterResize >= 1 && stickyInitialized,
            `requests=${stickyAfterResize} initialized=${stickyInitialized}`
          );
        } finally {
          await ctx.close();
        }
        return rec;
      }
    ];

    const workerCount = Math.min(CONCURRENCY, sectionTasks.length);
    const sectionRecs = await runPool(sectionTasks, workerCount, async (task) => {
      return task();
    });
    for (const rec of sectionRecs) rec.flush();
  } finally {
    if (browser) {
      recordBrowserErrors(browser);
      await browser.close();
    }
    await fixtureServer.close();
  }

  finish();
}

run().catch((err) => {
  console.error("FATAL ERROR IN pdp-buy-box-interactions.browser.test.js:", err);
  process.exit(1);
});

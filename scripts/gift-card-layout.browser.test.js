/**
 * @fileoverview Browser suite for the gift-card widget in shop.html
 * (#giftCardModal), covering the 2026-09-03 rendered-audit findings. Every
 * other gate missed these because none of them ever opens this dialog on a
 * phone-width viewport -- text-layout.browser.test.js measures every page at
 * 320-1440px but never clicks `#gift-cards`, so a defect that only exists
 * inside a <dialog> that has to be showModal()'d first sailed through clean.
 *
 * H1 (high): `.btn` is `white-space: nowrap` above 360px, and the block CTA
 * "Add $25 Gift Card to Cart" (and the longer "Add $500 Gift Card to Cart")
 * was wide enough to become the min-content of the `.gift-card-widget`
 * single-column grid track below 768px, forcing the preset row, both text
 * inputs, the CTA and the preview past the card's right edge from ~361px to
 * ~430px wide (21px past the border at 375px). Fixed with `min-width: 0` on
 * the grid column and `minmax(0, 1fr)` on its track, plus unconditional
 * `white-space: normal` on the (always full-width) CTA button.
 *
 * M1 (medium): the amount chip (`.card-amount-large`) was a fixed 29.6px
 * tall, inset a fixed 16px from the card's top-right corner. The artwork
 * (assets/img/gift-card.png, 1024x646 -- measured with sharp) has its
 * "Y'ALLTERNATIVE" wordmark arc starting at 26.5% of the card's height, so
 * a fixed-px chip that fit fine at the ~340px+ preview widths it was tuned
 * for started overlapping the wordmark once the preview -- which shrinks
 * independently of the viewport, since it's a grid column, not the page --
 * dropped under ~260px wide. Fixed by putting the chip's font-size and
 * padding in cqi (a container query on `.gift-card-preview`) and the
 * preview's own inset in %, both of which resolve against the preview's own
 * width; because the preview's aspect-ratio is fixed, that keeps the chip's
 * footprint the same ~15-19% of the card's height at every size, well clear
 * of the 26.5% line, instead of an absolute size that only matched one width.
 *
 * Both checks run at a stack of narrow widths (H1's own failure band was
 * ~361-430px) and with the widest preset amount selected, since a narrower
 * label would have hidden H1 even in the affected band.
 *
 * Run: node scripts/gift-card-layout.browser.test.js
 */

const { launchBrowser } = require("./lib/puppeteer-launch.js");
const {
  startFixtureStaticServer,
  selectGiftCardProduct,
  productRoute,
  formatCatalogPrice
} = require("./lib/fixture-static-server.js");

let passed = 0;
let failed = 0;
const errors = [];

/**
 * Clicks #addGiftCardBtn after the layout has settled. A failed validation
 * focuses the email field, which under `html { scroll-behavior: smooth }`
 * starts a scroll, and showing or hiding the inline error reflows the form, so
 * the button can move between Puppeteer computing its hit point and the mouse
 * event landing (seen on the 4-worker CI shard). Puppeteer's own coverage check
 * still runs inside page.click(), so a button genuinely covered by another
 * element (e.g. the sticky bar) still fails the test instead of being skipped.
 */
async function clickAddGiftCardSettled(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const btn = document.getElementById("addGiftCardBtn");
        if (btn) btn.scrollIntoView({ block: "center", behavior: "instant" });
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      })
  );
  await page.click("#addGiftCardBtn");
}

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

// H1's own failure band, plus the boundaries the finding named explicitly.
const H1_WIDTHS = [361, 375, 390, 400, 410, 420, 430];

// M1's target preview widths span a stacked-mobile card up through a
// two-column layout's narrower one; the viewports below are chosen (and
// verified in the fix) to land the *rendered preview element* near each.
const M1_VIEWPORTS = [320, 806];

/** Dial the widget to its widest CTA label ("Add $500 Gift Card to Cart")
 * so a narrower amount can't hide an overflow that only shows up at $500. */
async function selectFiveHundred(page) {
  await page.evaluate(() => {
    const customBtn = document.getElementById("customPresetBtn");
    if (customBtn) customBtn.click();
    const input = document.getElementById("customGiftAmount");
    if (input) {
      input.value = "500";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
}

/** Navigating to the SAME document with only the hash changed is a
 * same-document navigation Chrome does not re-run scripts for, so the
 * modal's "open on load if the hash is #gift-cards" check
 * (assets/js/main.js) never fires on a second `page.goto` to the same
 * page. Each check below opens a fresh page and navigates to the
 * hash-bearing URL as its FIRST navigation -- this is the gap that let H1
 * ship: no other suite opens this dialog at all. */
async function openGiftModal(browser, base, width) {
  const page = await browser.newPage();
  // Puppeteer pages in the same browser share localStorage per origin, so a
  // later M4 (i18n) page in this run would otherwise leak its "yl-lang" into
  // every check that runs after it. Force English so H1/M1/L3 -- which are
  // about the default copy, not translation -- always see it regardless of
  // what ran before.
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.removeItem("yl-lang");
    } catch {
      /* ignore */
    }
  });
  await page.setViewport({ width, height: 1200, deviceScaleFactor: 1 });
  await page.goto(base + "/shop.html#gift-cards", { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
  return page;
}

async function run() {
  const fixtureServer = await startFixtureStaticServer();
  const base = fixtureServer.baseUrl;
  const giftCard = selectGiftCardProduct(fixtureServer.catalog);
  const giftCardRoute = productRoute(giftCard);
  const giftCardEsRoute = productRoute(giftCard, "?lang=es");
  const PRICE_10 = formatCatalogPrice(10);
  const PRICE_25 = formatCatalogPrice(25);
  const PRICE_50 = formatCatalogPrice(50);
  const PRICE_100 = formatCatalogPrice(100);
  const PRICE_500 = formatCatalogPrice(500);
  const MOCK_BALANCE_STR = formatCatalogPrice(42.5);
  let browser;

  try {
    browser = await launchBrowser();

    // ---- H1: no horizontal overflow, at $25 and at the widest label ----
    for (const width of H1_WIDTHS) {
      for (const amount of ["25", "500"]) {
        const page = await openGiftModal(browser, base, width);
        if (amount === "500") await selectFiveHundred(page);

        const result = await page.evaluate(() => {
          const modal = document.getElementById("giftCardModal");
          const cs = getComputedStyle(modal);
          const modalRect = modal.getBoundingClientRect();
          const contentRight =
            modalRect.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);

          const controls = [
            ...modal.querySelectorAll(
              ".gift-card-widget button, .gift-card-widget input, .gift-card-widget textarea, .gift-card-widget .preset-btn, .gift-card-widget .custom-amount-input-wrap"
            )
          ];
          const overflowing = controls
            .map((el) => {
              const r = el.getBoundingClientRect();
              return {
                sel: el.id || el.className || el.tagName,
                right: Math.round(r.right),
                over: Math.round((r.right - contentRight) * 10) / 10
              };
            })
            .filter((c) => c.over > 0.5);

          return {
            scrollWidth: modal.scrollWidth,
            clientWidth: modal.clientWidth,
            overflowing,
            ctaText: (document.getElementById("addGiftCardBtnText") || {}).textContent
          };
        });

        await page.close();

        check(
          `H1: #giftCardModal has no horizontal overflow at ${width}px wide ($${amount} selected, CTA "${result.ctaText}")`,
          result.scrollWidth <= result.clientWidth,
          `scrollWidth ${result.scrollWidth} > clientWidth ${result.clientWidth}`
        );
        check(
          `H1: no control right edge passes the card's content box at ${width}px ($${amount})`,
          result.overflowing.length === 0,
          result.overflowing.length ? JSON.stringify(result.overflowing) : ""
        );
      }
    }

    // ---- M1: the amount chip never reaches the artwork's wordmark arc ----
    // Measured against assets/img/gift-card.png (1024x646) with sharp: the
    // "Y'ALLTERNATIVE" wordmark's topmost ink sits at 26.5% of the card's
    // height. Give real margin (not just "doesn't touch") since font
    // rendering and sub-pixel rounding vary by platform.
    const WORDMARK_TOP_FRACTION = 0.265;
    const REQUIRED_CLEARANCE = 0.05; // at least 5 points of headroom below the line

    for (const width of M1_VIEWPORTS) {
      const page = await openGiftModal(browser, base, width);
      const result = await page.evaluate(() => {
        const preview = document.getElementById("giftCardPreview");
        const chip = document.getElementById("giftCardAmountDisplay");
        const previewRect = preview.getBoundingClientRect();
        const chipRect = chip.getBoundingClientRect();
        return {
          previewWidth: previewRect.width,
          chipBottomFraction: (chipRect.bottom - previewRect.top) / previewRect.height
        };
      });
      await page.close();

      check(
        `M1: amount chip clears the wordmark arc with margin at viewport ${width}px (preview ~${Math.round(result.previewWidth)}px wide)`,
        result.chipBottomFraction <= WORDMARK_TOP_FRACTION - REQUIRED_CLEARANCE,
        `chip bottom at ${(result.chipBottomFraction * 100).toFixed(1)}% of card height, ` +
          `wordmark starts at ${(WORDMARK_TOP_FRACTION * 100).toFixed(1)}%`
      );
    }

    // ---- M4: the 4 numeric preset buttons keep equal widths while
    // #customPresetBtn spans 2 columns so Spanish "Personalizado" stays on
    // one 44px line without clipping on portrait phones (modal & PDP).
    const M4_TARGETS = [
      { label: "modal", route: "/shop.html#gift-cards", widths: [320, 360, 390], waitModal: true },
      { label: "PDP", route: giftCardEsRoute, widths: [320], waitModal: false }
    ];
    for (const lang of ["es"]) {
      for (const target of M4_TARGETS) {
        for (const width of target.widths) {
          const page = await browser.newPage();
          await page.evaluateOnNewDocument((l) => {
            try {
              localStorage.setItem("yl-lang", l);
            } catch {
              /* ignore */
            }
          }, lang);
          await page.setViewport({ width, height: 1200, deviceScaleFactor: 1 });
          await page.goto(base + target.route, {
            waitUntil: "networkidle2",
            timeout: 45000
          });
          if (target.waitModal) {
            await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
          } else {
            await page.waitForSelector("#customPresetBtn", { timeout: 5000 });
          }
          await page.waitForFunction(
            () => {
              const btn = document.getElementById("customPresetBtn");
              return btn && btn.textContent.trim() === "Personalizado";
            },
            { timeout: 10000 }
          );

          const result = await page.evaluate(() => {
            const grid = document.querySelector(".preset-grid");
            const btns = grid ? [...grid.querySelectorAll(".preset-btn")] : [];
            const numericBtns = btns.filter((b) => b.id !== "customPresetBtn");
            const customBtn = document.getElementById("customPresetBtn");
            const numericWidths = numericBtns.map(
              (b) => Math.round(b.getBoundingClientRect().width * 10) / 10
            );
            const customRect = customBtn ? customBtn.getBoundingClientRect() : null;
            const gridCs = grid ? getComputedStyle(grid) : null;
            const gap = gridCs ? parseFloat(gridCs.columnGap || gridCs.gap) || 0 : 0;
            const customGridColumn = customBtn ? getComputedStyle(customBtn).gridColumn : "";
            const clipped = btns.filter((b) => b.scrollWidth > b.clientWidth + 1);

            let lineCount = 0;
            if (customBtn) {
              const walker = document.createTreeWalker(customBtn, NodeFilter.SHOW_TEXT);
              const rects = [];
              let node;
              while ((node = walker.nextNode())) {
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
                } else {
                  lines.push({ top: r.top, bottom: r.bottom });
                }
              });
              lineCount = lines.length;
            }

            return {
              numericWidths,
              customWidth: customRect ? Math.round(customRect.width * 10) / 10 : 0,
              customHeight: customRect ? Math.round(customRect.height * 10) / 10 : 0,
              customLines: lineCount,
              customGridColumn,
              gap,
              clippedCount: clipped.length,
              customText: customBtn ? customBtn.textContent.trim() : ""
            };
          });
          await page.close();

          const distinctNumericWidths = new Set(result.numericWidths);
          const expectedSpanWidth =
            result.numericWidths.length > 0 ? result.numericWidths[0] * 2 + result.gap : 0;
          check(
            `M4 (${target.label} ${lang} @${width}px): 4 numeric preset buttons keep equal widths (${JSON.stringify(result.numericWidths)})`,
            result.numericWidths.length === 4 && distinctNumericWidths.size <= 1,
            `${distinctNumericWidths.size} distinct widths`
          );
          check(
            `M4 (${target.label} ${lang} @${width}px): #customPresetBtn spans 2 columns ("${result.customText}", width=${result.customWidth}px vs expected=${expectedSpanWidth}px, gridColumn="${result.customGridColumn}")`,
            result.customGridColumn.includes("span 2") &&
              Math.abs(result.customWidth - expectedSpanWidth) <= 2,
            JSON.stringify(result)
          );
          check(
            `M4 (${target.label} ${lang} @${width}px): "${result.customText}" stays on one 44px line without clipping`,
            result.customLines === 1 &&
              Math.abs(result.customHeight - 44) <= 0.5 &&
              result.clippedCount === 0,
            JSON.stringify(result)
          );
        }
      }
    }

    // ---- L3: the tab pills stay on one line at 320/360 ----
    for (const width of [320, 360]) {
      const page = await openGiftModal(browser, base, width);
      const result = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll(".gift-modal-tabs .btn")];
        return tabs.map((t) => ({
          text: t.textContent.trim(),
          scrollWidth: t.scrollWidth,
          clientWidth: t.clientWidth
        }));
      });
      await page.close();

      result.forEach((t) => {
        check(
          `L3: "${t.text}" tab stays on one line at ${width}px`,
          t.scrollWidth <= t.clientWidth + 1,
          `scrollWidth ${t.scrollWidth} > clientWidth ${t.clientWidth}`
        );
      });
    }

    // ---- PDP inline gift card configurator & balance checker ----
    {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.removeItem("yl-lang");
          localStorage.removeItem("yl-cart-v1");
          localStorage.removeItem("yl_applied_gift_card");
        } catch {
          /* ignore */
        }
      });
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        if (req.url().endsWith("/api/gift-card-balance")) {
          return void req
            .respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                valid: true,
                code: "YALL-ABCD-2345-EFGH",
                balance: 42.5,
                formattedBalance: "$42.50",
                initialAmount: 50
              })
            })
            .catch(() => {});
        }
        req.continue().catch(() => {});
      });

      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto(base + giftCardRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });

      const initial = await page.evaluate(() => {
        const panel = document.getElementById("giftCardBalancePanel");
        const form = document.getElementById("giftCardBalanceForm");
        const balanceInput = document.getElementById("giftCardBalanceInput");
        const amountNote = document.getElementById("customGiftAmountNote");
        const addBtn = document.getElementById("addGiftCardBtn");
        const stickyLink = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
        const stickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");
        const panelStyle = panel ? getComputedStyle(panel) : null;
        return {
          hasModal: !!document.getElementById("giftCardModal"),
          priceText: (document.getElementById("giftCardAmountDisplay") || {}).textContent,
          stickyPriceText: stickyPrice ? stickyPrice.textContent.trim() : null,
          btnText: (document.getElementById("addGiftCardBtnText") || {}).textContent,
          itemImage: addBtn ? addBtn.getAttribute("data-item-image") : null,
          stickyHref: stickyLink ? stickyLink.getAttribute("href") : null,
          balanceVisible:
            !!panel &&
            !!form &&
            panelStyle.display !== "none" &&
            panelStyle.visibility !== "hidden",
          balanceFormHasNovalidate: !!form && form.hasAttribute("novalidate"),
          balanceInputHasRequired: !!balanceInput && balanceInput.hasAttribute("required"),
          amountNoteAriaLive: amountNote ? amountNote.getAttribute("aria-live") : null,
          amountNoteAriaAtomic: amountNote ? amountNote.getAttribute("aria-atomic") : null
        };
      });

      check("PDP: no #giftCardModal on product page", !initial.hasModal);
      check(
        `PDP: initial visible price is ${PRICE_25} (got "${initial.priceText}")`,
        initial.priceText === PRICE_25
      );
      check(
        `PDP: initial sticky bar price is ${PRICE_25} (got "${initial.stickyPriceText}")`,
        initial.stickyPriceText === PRICE_25
      );
      check(
        `PDP: initial CTA text is "Add ${PRICE_25} Gift Card to Cart" (got "${initial.btnText}")`,
        initial.btnText === `Add ${PRICE_25} Gift Card to Cart`
      );
      check(
        `PDP: add-to-cart uses root-relative image path (got "${initial.itemImage}")`,
        initial.itemImage === "/assets/img/gift-card.png"
      );
      check(
        `PDP: sticky bar targets inline configurator (got "${initial.stickyHref}")`,
        initial.stickyHref === "#giftCardConfigurator"
      );
      check("PDP: balance checker panel & form are immediately visible", initial.balanceVisible);
      check(
        "PDP: #giftCardBalanceForm has novalidate and #giftCardBalanceInput keeps required",
        initial.balanceFormHasNovalidate && initial.balanceInputHasRequired,
        JSON.stringify({
          balanceFormHasNovalidate: initial.balanceFormHasNovalidate,
          balanceInputHasRequired: initial.balanceInputHasRequired
        })
      );
      check(
        'PDP: #customGiftAmountNote has aria-live="polite" and aria-atomic="true"',
        initial.amountNoteAriaLive === "polite" && initial.amountNoteAriaAtomic === "true",
        JSON.stringify({
          amountNoteAriaLive: initial.amountNoteAriaLive,
          amountNoteAriaAtomic: initial.amountNoteAriaAtomic
        })
      );

      // Preset selection ($100)
      await page.click('.preset-btn[data-amount="100"]');
      const afterPreset = await page.evaluate(() => ({
        price: (document.getElementById("giftCardAmountDisplay") || {}).textContent,
        btnText: (document.getElementById("addGiftCardBtnText") || {}).textContent,
        custom1: (document.getElementById("addGiftCardBtn") || {}).getAttribute(
          "data-item-custom1-value"
        )
      }));
      check(
        `PDP: clicking ${PRICE_100} preset updates price, button label, and cart attribute`,
        afterPreset.price === PRICE_100 &&
          afterPreset.btnText === `Add ${PRICE_100} Gift Card to Cart` &&
          afterPreset.custom1 === `Preset ${PRICE_100}`,
        JSON.stringify(afterPreset)
      );

      // Custom amount clamping ($10 floor and $500 ceiling)
      await page.click("#customPresetBtn");
      const clampLow = await page.evaluate(() => {
        const group = document.getElementById("customAmountGroup");
        const input = document.getElementById("customGiftAmount");
        const note = document.getElementById("customGiftAmountNote");
        input.value = "5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          groupVisible: getComputedStyle(group).display !== "none",
          inputVal: input.value,
          price: (document.getElementById("giftCardAmountDisplay") || {}).textContent,
          btnText: (document.getElementById("addGiftCardBtnText") || {}).textContent,
          noteText: note ? note.textContent.trim() : ""
        };
      });
      check(
        `PDP: custom amount clamps below ${PRICE_10} up to ${PRICE_10} and updates live #customGiftAmountNote`,
        clampLow.groupVisible &&
          clampLow.inputVal === "10" &&
          clampLow.price === PRICE_10 &&
          clampLow.btnText === `Add ${PRICE_10} Gift Card to Cart` &&
          /minimum is \$10/i.test(clampLow.noteText),
        JSON.stringify(clampLow)
      );

      const clampHigh = await page.evaluate(() => {
        const input = document.getElementById("customGiftAmount");
        const note = document.getElementById("customGiftAmountNote");
        input.value = "999";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          inputVal: input.value,
          price: (document.getElementById("giftCardAmountDisplay") || {}).textContent,
          btnText: (document.getElementById("addGiftCardBtnText") || {}).textContent,
          noteText: note ? note.textContent.trim() : ""
        };
      });
      check(
        `PDP: custom amount clamps above ${PRICE_500} down to ${PRICE_500} and updates live #customGiftAmountNote`,
        clampHigh.inputVal === "500" &&
          clampHigh.price === PRICE_500 &&
          clampHigh.btnText === `Add ${PRICE_500} Gift Card to Cart` &&
          /maximum is \$500/i.test(clampHigh.noteText),
        JSON.stringify(clampHigh)
      );

      // Empty email reveals inline #giftRecipientEmailError without calling reportValidity()
      await page.evaluate(() => {
        const input = document.getElementById("giftRecipientEmail");
        window.__reportValidityCalls = 0;
        const orig = input.reportValidity.bind(input);
        input.reportValidity = function () {
          window.__reportValidityCalls += 1;
          return orig();
        };
      });
      await clickAddGiftCardSettled(page);
      const emptyEmailState = await page.evaluate(() => {
        const err = document.getElementById("giftRecipientEmailError");
        const input = document.getElementById("giftRecipientEmail");
        return {
          ariaInvalid: input.getAttribute("aria-invalid"),
          errorVisible: !!err && !err.hidden && err.textContent.trim().length > 0,
          focused: document.activeElement === input,
          reportValidityCalls: window.__reportValidityCalls
        };
      });
      check(
        "PDP: empty recipient email reveals #giftRecipientEmailError without calling reportValidity()",
        emptyEmailState.ariaInvalid === "true" &&
          emptyEmailState.errorVisible &&
          emptyEmailState.focused &&
          emptyEmailState.reportValidityCalls === 0,
        JSON.stringify(emptyEmailState)
      );

      // Email validation rejects invalid email
      await page.type("#giftRecipientEmail", "bad@email");
      await page.type("#giftSenderName", "Savanna");
      await clickAddGiftCardSettled(page);
      const invalidEmailState = await page.evaluate(() => {
        const err = document.getElementById("giftRecipientEmailError");
        const input = document.getElementById("giftRecipientEmail");
        let cartItems;
        try {
          const parsed = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          cartItems = Array.isArray(parsed) ? parsed : (parsed && parsed.items) || [];
        } catch {
          cartItems = [];
        }
        return {
          ariaInvalid: input.getAttribute("aria-invalid"),
          errorVisible: !!err && !err.hidden && err.textContent.trim().length > 0,
          cartCount: cartItems.length
        };
      });
      check(
        "PDP: invalid recipient email blocks add-to-cart and shows error",
        invalidEmailState.ariaInvalid === "true" &&
          invalidEmailState.errorVisible &&
          invalidEmailState.cartCount === 0,
        JSON.stringify(invalidEmailState)
      );

      // Sender name validation rejects empty and whitespace-only values with inline ARIA alert
      await page.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        email.value = "friend@example.com";
        email.dispatchEvent(new Event("input", { bubbles: true }));
        const sender = document.getElementById("giftSenderName");
        sender.value = "   ";
        sender.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await clickAddGiftCardSettled(page);
      const invalidSenderState = await page.evaluate(() => {
        const input = document.getElementById("giftSenderName");
        const err = document.getElementById("giftSenderNameError");
        let cartItems;
        try {
          const parsed = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          cartItems = Array.isArray(parsed) ? parsed : (parsed && parsed.items) || [];
        } catch {
          cartItems = [];
        }
        return {
          ariaDescribedBy: input.getAttribute("aria-describedby"),
          ariaInvalid: input.getAttribute("aria-invalid"),
          errorRole: err ? err.getAttribute("role") : null,
          errorVisible: !!err && !err.hidden && err.textContent.trim().length > 0,
          focused: document.activeElement === input,
          cartCount: cartItems.length
        };
      });
      check(
        "PDP: whitespace-only sender name blocks add-to-cart and shows inline role=alert error",
        invalidSenderState.ariaDescribedBy === "giftSenderNameError" &&
          invalidSenderState.ariaInvalid === "true" &&
          invalidSenderState.errorRole === "alert" &&
          invalidSenderState.errorVisible &&
          invalidSenderState.focused &&
          invalidSenderState.cartCount === 0,
        JSON.stringify(invalidSenderState)
      );

      // Typing into #giftSenderName clears aria-invalid and hides #giftSenderNameError
      await page.evaluate(() => {
        const sender = document.getElementById("giftSenderName");
        sender.value = "";
      });
      await page.type("#giftSenderName", "Savanna");
      const clearedSenderState = await page.evaluate(() => {
        const input = document.getElementById("giftSenderName");
        const err = document.getElementById("giftSenderNameError");
        return {
          ariaInvalid: input.getAttribute("aria-invalid"),
          errorHidden: !!err && err.hidden === true
        };
      });
      check(
        "PDP: typing into #giftSenderName clears aria-invalid and hides #giftSenderNameError",
        clearedSenderState.ariaInvalid === null && clearedSenderState.errorHidden,
        JSON.stringify(clearedSenderState)
      );

      // Updated English promo-stacking copy on PDP
      const enCopy = await page.evaluate(() => {
        const text = document.body.textContent || "";
        return {
          hasStacksCopy: /stacks with promo codes/i.test(text),
          hasStaleCopy:
            /can['’]t be (used to buy another gift card or )?stacked with promo codes/i.test(text)
        };
      });
      check(
        "PDP: English redemption and blurb copy states gift cards stack with promo codes",
        enCopy.hasStacksCopy && !enCopy.hasStaleCopy,
        JSON.stringify(enCopy)
      );

      // Valid email + add to cart
      await page.evaluate(() => {
        const input = document.getElementById("giftRecipientEmail");
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.type("#giftRecipientEmail", "friend@example.com");
      await page.type("#giftMessage", "Happy birthday!");
      await page.click('.preset-btn[data-amount="50"]');
      await clickAddGiftCardSettled(page);
      await new Promise((r) => setTimeout(r, 200));

      const afterAdd = await page.evaluate(() => {
        let items;
        try {
          const parsed = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          items = Array.isArray(parsed) ? parsed : (parsed && parsed.items) || [];
        } catch {
          items = [];
        }
        const drawer = document.getElementById("yl-cart-drawer");
        const drawerOpen =
          !!drawer && (drawer.matches(":popover-open") || drawer.classList.contains("open"));
        return {
          count: items.length,
          first: items[0] || null,
          drawerOpen
        };
      });
      check(
        "PDP: valid submission adds $50 gift card with root-relative image to cart",
        afterAdd.count === 1 &&
          afterAdd.first &&
          afterAdd.first.id === "yallternative-gift-card" &&
          afterAdd.first.image === "/assets/img/gift-card.png" &&
          afterAdd.drawerOpen,
        JSON.stringify(afterAdd)
      );

      // Close cart drawer before testing balance lookup + apply
      await page.evaluate(() => {
        const closeBtn = document.querySelector(".yl-cart-close");
        if (closeBtn) closeBtn.click();
      });
      await new Promise((r) => setTimeout(r, 150));

      // Empty balance form submission sets accessible error state instead of native validation
      await page.click("#checkBalanceSubmitBtn");
      const emptyBalanceState = await page.evaluate(() => {
        const input = document.getElementById("giftCardBalanceInput");
        const result = document.getElementById("giftCardBalanceResult");
        return {
          ariaInvalid: input ? input.getAttribute("aria-invalid") : null,
          ariaDescribedBy: input ? input.getAttribute("aria-describedby") : null,
          focused: document.activeElement === input,
          resultVisible: !!result && !result.hidden && result.textContent.trim().length > 0,
          resultText: result ? result.textContent.trim() : ""
        };
      });
      check(
        "PDP: empty #giftCardBalanceForm submit sets aria-invalid, aria-describedby, focus, and visible error",
        emptyBalanceState.ariaInvalid === "true" &&
          emptyBalanceState.ariaDescribedBy === "giftCardBalanceResult" &&
          emptyBalanceState.focused &&
          emptyBalanceState.resultVisible,
        JSON.stringify(emptyBalanceState)
      );

      // Typing into #giftCardBalanceInput clears aria-invalid and aria-describedby
      await page.type("#giftCardBalanceInput", "yallabcd2345efgh");
      const clearedBalanceInvalid = await page.evaluate(() => {
        const input = document.getElementById("giftCardBalanceInput");
        return {
          ariaInvalid: input ? input.getAttribute("aria-invalid") : null,
          ariaDescribedBy: input ? input.getAttribute("aria-describedby") : null
        };
      });
      check(
        "PDP: typing into #giftCardBalanceInput clears aria-invalid and aria-describedby",
        clearedBalanceInvalid.ariaInvalid === null &&
          clearedBalanceInvalid.ariaDescribedBy === null,
        JSON.stringify(clearedBalanceInvalid)
      );

      // Balance lookup & apply to cart
      await page.click("#checkBalanceSubmitBtn");
      await page.waitForSelector("#applyCheckedGiftCardBtn", { timeout: 5000 });
      await page.click("#applyCheckedGiftCardBtn");
      await new Promise((r) => setTimeout(r, 200));

      const afterApply = await page.evaluate(() => {
        let applied;
        try {
          applied = JSON.parse(localStorage.getItem("yl_applied_gift_card") || "null");
        } catch {
          applied = null;
        }
        const first = Array.isArray(applied) ? applied[0] : null;
        const drawer = document.getElementById("yl-cart-drawer");
        const drawerOpen =
          !!drawer && (drawer.matches(":popover-open") || drawer.classList.contains("open"));
        return {
          isArray: Array.isArray(applied),
          count: Array.isArray(applied) ? applied.length : 0,
          code: first && first.code,
          balance: first && first.balance,
          drawerOpen
        };
      });
      check(
        "PDP: balance checker applies valid code to YLCart and opens cart drawer",
        afterApply.isArray &&
          afterApply.count === 1 &&
          afterApply.code === "YALL-ABCD-2345-EFGH" &&
          afterApply.balance === 42.5 &&
          afterApply.drawerOpen,
        JSON.stringify(afterApply)
      );

      // Mobile sticky bar is hidden at scrollY = 0 on 390x844 while #giftCardConfigurator is in view,
      // and becomes visible once scrolled past #giftCardConfigurator
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.evaluate(() => {
        const closeBtn = document.querySelector(".yl-cart-close");
        if (closeBtn) closeBtn.click();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      await new Promise((r) => setTimeout(r, 300));
      const stickyAtTop = await page.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        const cfg = document.getElementById("giftCardConfigurator");
        const addBtn = document.getElementById("addGiftCardBtn");
        const cfgRect = cfg ? cfg.getBoundingClientRect() : null;
        const btnRect = addBtn ? addBtn.getBoundingClientRect() : null;
        return {
          scrollY: window.scrollY,
          cfgTop: cfgRect ? Math.round(cfgRect.top) : null,
          btnHeight: btnRect ? Math.round(btnRect.height) : null,
          isVisible: !!bar && bar.classList.contains("is-visible"),
          ariaHidden: bar ? bar.getAttribute("aria-hidden") : null
        };
      });
      check(
        `PDP (390x844): #addGiftCardBtn keeps normal mobile height < 80px (got ${stickyAtTop.btnHeight}px)`,
        stickyAtTop.btnHeight !== null && stickyAtTop.btnHeight >= 44 && stickyAtTop.btnHeight < 80,
        JSON.stringify(stickyAtTop)
      );
      check(
        "PDP (390x844): sticky bar is hidden at scrollY = 0 while #giftCardConfigurator is in view",
        stickyAtTop.scrollY === 0 &&
          stickyAtTop.cfgTop !== null &&
          stickyAtTop.cfgTop < 844 &&
          !stickyAtTop.isVisible &&
          stickyAtTop.ariaHidden === "true",
        JSON.stringify(stickyAtTop)
      );

      // Mobile sticky bar scrolls to inline configurator without leaving page
      await page.evaluate(() => {
        window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
      });
      await new Promise((r) => setTimeout(r, 250));
      const stickyAtBottom = await page.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        return {
          isVisible: !!bar && bar.classList.contains("is-visible"),
          ariaHidden: bar ? bar.getAttribute("aria-hidden") : null
        };
      });
      check(
        "PDP (390x844): sticky bar appears after scrolling past #giftCardConfigurator",
        stickyAtBottom.isVisible && stickyAtBottom.ariaHidden === "false",
        JSON.stringify(stickyAtBottom)
      );
      const beforeStickyClickUrl = page.url();
      await page.evaluate(() => {
        const link = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
        if (link) link.click();
      });
      await page.waitForFunction(
        () => {
          const cfg = document.getElementById("giftCardConfigurator");
          if (!cfg) return false;
          const r = cfg.getBoundingClientRect();
          return r.top >= -50 && r.top < window.innerHeight;
        },
        { timeout: 3000 }
      );
      const afterStickyClick = await page.evaluate(() => {
        const cfg = document.getElementById("giftCardConfigurator");
        const rect = cfg ? cfg.getBoundingClientRect() : null;
        return {
          hash: window.location.hash,
          pathname: window.location.pathname,
          top: rect ? Math.round(rect.top) : null
        };
      });
      check(
        "PDP: sticky bar CTA scrolls to #giftCardConfigurator on the same page",
        afterStickyClick.pathname === giftCardRoute &&
          afterStickyClick.hash === "#giftCardConfigurator" &&
          afterStickyClick.top !== null &&
          afterStickyClick.top >= -50 &&
          afterStickyClick.top < 844 &&
          beforeStickyClickUrl.includes(giftCardRoute),
        JSON.stringify(afterStickyClick)
      );

      // Spanish (?lang=es) localized validation alerts & updated redemption copy
      await page.goto(base + giftCardEsRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForFunction(
        () =>
          typeof window.YL_T === "function" &&
          window.YL_T("gift.missingSenderName") !== "gift.missingSenderName" &&
          /correo/i.test(window.YL_T("gift.missingEmail")),
        { timeout: 5000 }
      );
      const esCopy = await page.evaluate(() => {
        const text = document.body.textContent || "";
        return {
          hasStacksCopy: /se puede combinar con c[oó]digos promocionales/i.test(text),
          hasStaleCopy:
            /no se puede combinar con c[oó]digos promocionales|ni se combina con c[oó]digos promocionales/i.test(
              text
            )
        };
      });
      check(
        "PDP (?lang=es): Spanish copy states gift cards stack with promo codes",
        esCopy.hasStacksCopy && !esCopy.hasStaleCopy,
        JSON.stringify(esCopy)
      );

      await clickAddGiftCardSettled(page);
      const esEmptyEmail = await page.evaluate(() => {
        const err = document.getElementById("giftRecipientEmailError");
        return {
          hidden: err ? err.hidden : true,
          text: err ? err.textContent.trim() : ""
        };
      });
      check(
        "PDP (?lang=es): empty recipient email shows localized Spanish error",
        !esEmptyEmail.hidden && /destinatario/i.test(esEmptyEmail.text),
        JSON.stringify(esEmptyEmail)
      );

      await page.type("#giftRecipientEmail", "bad@email");
      await clickAddGiftCardSettled(page);
      const esInvalidEmail = await page.evaluate(() => {
        const err = document.getElementById("giftRecipientEmailError");
        return {
          hidden: err ? err.hidden : true,
          text: err ? err.textContent.trim() : ""
        };
      });
      check(
        "PDP (?lang=es): invalid recipient email shows localized Spanish error",
        !esInvalidEmail.hidden && /correo electr[oó]nico v[aá]lido/i.test(esInvalidEmail.text),
        JSON.stringify(esInvalidEmail)
      );

      await page.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        email.value = "amiga@example.com";
        email.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await clickAddGiftCardSettled(page);
      const esMissingSender = await page.evaluate(() => {
        const input = document.getElementById("giftSenderName");
        const err = document.getElementById("giftSenderNameError");
        return {
          ariaInvalid: input ? input.getAttribute("aria-invalid") : null,
          hidden: err ? err.hidden : true,
          text: err ? err.textContent.trim() : ""
        };
      });
      check(
        "PDP (?lang=es): missing sender name sets aria-invalid and shows localized Spanish error",
        esMissingSender.ariaInvalid === "true" &&
          !esMissingSender.hidden &&
          /tu nombre/i.test(esMissingSender.text),
        JSON.stringify(esMissingSender)
      );

      check(
        "PDP: zero uncaught page errors during full gift card flow",
        pageErrors.length === 0,
        pageErrors.join("; ")
      );

      await page.close();
    }

    // ---- Mobile #giftCardModal interactive validation, custom amount, and balance tab ----
    for (const vp of [
      { width: 375, height: 812 },
      { width: 390, height: 844 }
    ]) {
      const tag = `Modal (${vp.width}x${vp.height}): `;
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.removeItem("yl-lang");
          localStorage.removeItem("yl-cart-v1");
          localStorage.removeItem("yl_applied_gift_card");
        } catch {
          /* ignore */
        }
      });
      await page.setViewport({
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        isMobile: true,
        hasTouch: true
      });
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        if (req.url().endsWith("/api/gift-card-balance")) {
          return void req
            .respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                valid: true,
                code: "YALL-ABCD-2345-EFGH",
                balance: 42.5,
                formattedBalance: "$42.50",
                initialAmount: 50
              })
            })
            .catch(() => {});
        }
        req.continue().catch(() => {});
      });

      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto(base + "/shop.html#gift-cards", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });

      // 1. Balance-tab input checks (font-size >= 16px, tap height >= 44px, empty validation, lookup)
      await page.click("#tabCheckGiftCardBalance");
      const balanceTabState = await page.evaluate(() => {
        const panel = document.getElementById("giftCardBalancePanel");
        const input = document.getElementById("giftCardBalanceInput");
        const submitBtn = document.getElementById("checkBalanceSubmitBtn");
        const modal = document.getElementById("giftCardModal");
        const inputRect = input ? input.getBoundingClientRect() : null;
        const btnRect = submitBtn ? submitBtn.getBoundingClientRect() : null;
        return {
          panelVisible: !!panel && !panel.hidden && getComputedStyle(panel).display !== "none",
          inputFontSize: input ? parseFloat(getComputedStyle(input).fontSize) : 0,
          inputHeight: inputRect ? Math.round(inputRect.height * 10) / 10 : 0,
          btnHeight: btnRect ? Math.round(btnRect.height * 10) / 10 : 0,
          modalOverflow: modal ? modal.scrollWidth - modal.clientWidth : 0
        };
      });
      check(
        `${tag}#giftCardBalancePanel opens with >= 16px input font-size (got ${balanceTabState.inputFontSize}px) and >= 44px tap targets`,
        balanceTabState.panelVisible &&
          balanceTabState.inputFontSize >= 16 &&
          balanceTabState.inputHeight >= 44 &&
          balanceTabState.btnHeight >= 44 &&
          balanceTabState.modalOverflow <= 1,
        JSON.stringify(balanceTabState)
      );

      // Empty balance submit sets aria-invalid + visible error
      await page.click("#checkBalanceSubmitBtn");
      const mobileEmptyBalance = await page.evaluate(() => {
        const input = document.getElementById("giftCardBalanceInput");
        const result = document.getElementById("giftCardBalanceResult");
        return {
          ariaInvalid: input ? input.getAttribute("aria-invalid") : null,
          ariaDescribedBy: input ? input.getAttribute("aria-describedby") : null,
          visible: !!result && !result.hidden && result.textContent.trim().length > 0
        };
      });
      check(
        `${tag}empty balance submit shows accessible error state`,
        mobileEmptyBalance.ariaInvalid === "true" &&
          mobileEmptyBalance.ariaDescribedBy === "giftCardBalanceResult" &&
          mobileEmptyBalance.visible,
        JSON.stringify(mobileEmptyBalance)
      );

      // Valid balance lookup renders result without overflow
      await page.type("#giftCardBalanceInput", "yallabcd2345efgh");
      await page.click("#checkBalanceSubmitBtn");
      await page.waitForSelector("#applyCheckedGiftCardBtn", { timeout: 5000 });
      const mobileBalanceResult = await page.evaluate((expectedBalance) => {
        const modal = document.getElementById("giftCardModal");
        const result = document.getElementById("giftCardBalanceResult");
        return {
          hasAmount: !!result && result.textContent.includes(expectedBalance),
          modalOverflow: modal ? modal.scrollWidth - modal.clientWidth : 0
        };
      }, MOCK_BALANCE_STR);
      check(
        `${tag}balance lookup renders ${MOCK_BALANCE_STR} result with no modal overflow`,
        mobileBalanceResult.hasAmount && mobileBalanceResult.modalOverflow <= 1,
        JSON.stringify(mobileBalanceResult)
      );

      // 2. Switch back to Purchase tab and test custom-amount entry (49.99, 1e2, empty)
      await page.click("#tabPurchaseGiftCard");
      await page.click("#customPresetBtn");

      const decimalEntry = await page.evaluate(() => {
        const input = document.getElementById("customGiftAmount");
        const display = document.getElementById("giftCardAmountDisplay");
        const cta = document.getElementById("addGiftCardBtnText");
        const note = document.getElementById("customGiftAmountNote");
        input.value = "49.99";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const afterInput = {
          display: display ? display.textContent.trim() : "",
          cta: cta ? cta.textContent.trim() : "",
          note: note ? note.textContent.trim() : ""
        };
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          afterInput,
          afterChangeVal: input.value,
          afterChangeDisplay: display ? display.textContent.trim() : "",
          inputFontSize: parseFloat(getComputedStyle(input).fontSize)
        };
      });
      check(
        `${tag}custom amount 49.99 rounds to ${PRICE_50} on input and change`,
        decimalEntry.afterInput.display === PRICE_50 &&
          decimalEntry.afterInput.cta === `Add ${PRICE_50} Gift Card to Cart` &&
          /rounded to \$50\./i.test(decimalEntry.afterInput.note) &&
          decimalEntry.afterChangeVal === "50" &&
          decimalEntry.afterChangeDisplay === PRICE_50 &&
          decimalEntry.inputFontSize >= 16,
        JSON.stringify(decimalEntry)
      );

      const sciEntry = await page.evaluate(() => {
        const input = document.getElementById("customGiftAmount");
        const display = document.getElementById("giftCardAmountDisplay");
        const cta = document.getElementById("addGiftCardBtnText");
        input.value = "1e2";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const afterInputDisplay = display ? display.textContent.trim() : "";
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          afterInputDisplay,
          afterChangeVal: input.value,
          afterChangeDisplay: display ? display.textContent.trim() : "",
          cta: cta ? cta.textContent.trim() : ""
        };
      });
      check(
        `${tag}custom amount 1e2 sets amount to ${PRICE_100} on input and change`,
        sciEntry.afterInputDisplay === PRICE_100 &&
          sciEntry.afterChangeVal === "100" &&
          sciEntry.afterChangeDisplay === PRICE_100 &&
          sciEntry.cta === `Add ${PRICE_100} Gift Card to Cart`,
        JSON.stringify(sciEntry)
      );

      // Clearing custom amount resets stale $100 display back to default
      const clearedEntry = await page.evaluate(() => {
        const input = document.getElementById("customGiftAmount");
        const display = document.getElementById("giftCardAmountDisplay");
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return { display: display ? display.textContent.trim() : "" };
      });
      check(
        `${tag}clearing custom amount does not leave stale ${PRICE_100} price`,
        clearedEntry.display === PRICE_25,
        JSON.stringify(clearedEntry)
      );

      // Re-enter 49.99 so the mobile modal screenshot & cart add reflect $50
      await page.evaluate(() => {
        const input = document.getElementById("customGiftAmount");
        input.value = "49.99";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });

      // 3. Interactive email validation: reject internal space, accept padded email
      await page.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        const sender = document.getElementById("giftSenderName");
        email.value = "john doe@example.com";
        email.dispatchEvent(new Event("input", { bubbles: true }));
        sender.value = "Savanna";
        sender.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await clickAddGiftCardSettled(page);
      const spaceEmailState = await page.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        const err = document.getElementById("giftRecipientEmailError");
        let cartItems;
        try {
          const parsed = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          cartItems = Array.isArray(parsed) ? parsed : (parsed && parsed.items) || [];
        } catch {
          cartItems = [];
        }
        return {
          ariaInvalid: email ? email.getAttribute("aria-invalid") : null,
          errorVisible: !!err && !err.hidden && err.textContent.trim().length > 0,
          cartCount: cartItems.length
        };
      });
      check(
        `${tag}internal-space email "john doe@example.com" is rejected inline`,
        spaceEmailState.ariaInvalid === "true" &&
          spaceEmailState.errorVisible &&
          spaceEmailState.cartCount === 0,
        JSON.stringify(spaceEmailState)
      );

      if (process.env.CAPTURE_SCREENSHOTS === "1" && vp.width === 390) {
        await page.screenshot({ path: "/tmp/gift-card-modal-mobile.png" });
      }

      // Outer whitespace email is accepted and trimmed when adding to cart
      await page.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        email.value = "  mama@gmail.com  ";
        email.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await clickAddGiftCardSettled(page);
      await new Promise((r) => setTimeout(r, 200));
      const addedMobile = await page.evaluate(() => {
        let items;
        try {
          const parsed = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          items = Array.isArray(parsed) ? parsed : (parsed && parsed.items) || [];
        } catch {
          items = [];
        }
        return {
          count: items.length,
          first: items[0] || null
        };
      });
      check(
        `${tag}padded email "  mama@gmail.com  " adds $50 gift card with trimmed email`,
        addedMobile.count === 1 &&
          addedMobile.first &&
          addedMobile.first.giftRecipientEmail === "mama@gmail.com" &&
          addedMobile.first.variantLabel === "Preset $50",
        JSON.stringify(addedMobile)
      );

      check(`${tag}zero uncaught page errors`, pageErrors.length === 0, pageErrors.join("; "));
      await page.close();
    }

    // ---- Mobile 16px font-size floor & desktop font-size preservation ----
    // Prevents iOS Safari auto-zoom on focus for gift card configurator,
    // balance check, and wishlist share fallback inputs on mobile / coarse
    // pointer viewports while preserving <16px desktop typography.
    const FONT_FLOOR_VIEWPORTS = [
      { width: 360, height: 640, isMobile: true, hasTouch: true, expectFloor: true },
      { width: 390, height: 844, isMobile: true, hasTouch: true, expectFloor: true },
      { width: 640, height: 360, isMobile: true, hasTouch: true, expectFloor: true },
      { width: 1280, height: 800, isMobile: false, hasTouch: false, expectFloor: false }
    ];
    const GIFT_CARD_INPUT_SELECTORS = [
      "#giftRecipientEmail",
      "#giftSenderName",
      "#giftMessage",
      "#giftDeliverOn",
      "#giftCardBalanceInput"
    ];

    for (const vp of FONT_FLOOR_VIEWPORTS) {
      const label = `${vp.width}x${vp.height} ${vp.expectFloor ? "mobile" : "desktop"}`;
      const page = await browser.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.removeItem("yl-lang");
          localStorage.setItem("yl-wishlist", JSON.stringify(["yallternative-gift-card"]));
        } catch {
          /* ignore */
        }
        try {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: () => Promise.reject(new Error("clipboard blocked in test"))
            }
          });
        } catch {
          /* ignore */
        }
      });

      await page.setViewport({
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch
      });

      await page.goto(base + giftCardRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });

      const giftCardMetrics = await page.evaluate((selectors) => {
        const controls = selectors.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { sel, exists: false, visible: false, fontSize: 0, overRight: 0 };
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const parent = el.parentElement;
          const parentRect = parent ? parent.getBoundingClientRect() : null;
          return {
            sel,
            exists: true,
            visible:
              cs.display !== "none" &&
              cs.visibility !== "hidden" &&
              rect.width > 0 &&
              rect.height > 0,
            fontSize: Number(parseFloat(cs.fontSize).toFixed(2)),
            overRight: parentRect ? Math.round((rect.right - parentRect.right) * 10) / 10 : 0
          };
        });
        return {
          controls,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      }, GIFT_CARD_INPUT_SELECTORS);

      const allGiftExistAndVisible =
        giftCardMetrics.controls.length === GIFT_CARD_INPUT_SELECTORS.length &&
        giftCardMetrics.controls.every((c) => c.exists && c.visible);
      const giftFontOk = vp.expectFloor
        ? giftCardMetrics.controls.every((c) => c.fontSize >= 16)
        : giftCardMetrics.controls.every((c) => c.fontSize > 0 && c.fontSize < 16);
      const giftNoControlOverflow = giftCardMetrics.controls.every((c) => c.overRight <= 0.5);

      check(
        `Font floor (${label}): gift card inputs (${GIFT_CARD_INPUT_SELECTORS.join(", ")}) compute to ${vp.expectFloor ? ">= 16px" : "< 16px"} with zero overflow`,
        allGiftExistAndVisible &&
          giftFontOk &&
          !giftCardMetrics.docOverflow &&
          giftNoControlOverflow,
        JSON.stringify(giftCardMetrics)
      );

      // Open wishlist drawer and trigger the share URL fallback row so .wish-share-input is visible
      await page.click("#wishToggle");
      await page.waitForSelector("#wishDrawer.open #wishShareBtn", { timeout: 5000 });
      await page.click("#wishShareBtn");
      await page.waitForSelector("#wishShareFallback:not([hidden]) .wish-share-input", {
        timeout: 5000
      });

      const wishMetrics = await page.evaluate(() => {
        const input = document.querySelector(".wish-share-input");
        const drawer = document.getElementById("wishDrawer");
        const row = document.querySelector(".wish-share-fallback-row");
        if (!input) return { exists: false };
        const cs = getComputedStyle(input);
        const rect = input.getBoundingClientRect();
        const rowRect = row ? row.getBoundingClientRect() : null;
        return {
          exists: true,
          visible:
            cs.display !== "none" &&
            cs.visibility !== "hidden" &&
            rect.width > 0 &&
            rect.height > 0,
          fontSize: Number(parseFloat(cs.fontSize).toFixed(2)),
          valueLength: input.value.length,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth,
          drawerOverflow: drawer ? drawer.scrollWidth > drawer.clientWidth + 1 : false,
          rowOverflow: row ? row.scrollWidth > row.clientWidth + 1 : false,
          inputExceedsRow: rowRect ? rect.right - rowRect.right > 0.5 : false
        };
      });

      const wishFontOk = vp.expectFloor
        ? wishMetrics.fontSize >= 16
        : wishMetrics.fontSize > 0 && wishMetrics.fontSize < 16;

      check(
        `Font floor (${label}): .wish-share-input computes to ${vp.expectFloor ? ">= 16px" : "< 16px"} with zero overflow`,
        wishMetrics.exists &&
          wishMetrics.visible &&
          wishMetrics.valueLength > 0 &&
          wishFontOk &&
          !wishMetrics.docOverflow &&
          !wishMetrics.drawerOverflow &&
          !wishMetrics.rowOverflow &&
          !wishMetrics.inputExceedsRow,
        JSON.stringify(wishMetrics)
      );

      check(
        `Font floor (${label}): zero uncaught page errors`,
        pageErrors.length === 0,
        pageErrors.join("; ")
      );
      await page.close();
    }

    // ---- Occasion Themes & Live Card Preview (shop modal + PDP, desktop + mobile) ----
    const THEME_TARGETS = [
      {
        label: "shop modal (desktop 1280px)",
        route: "/shop.html#gift-cards",
        width: 1280,
        modal: true
      },
      {
        label: "shop modal (mobile 375px)",
        route: "/shop.html#gift-cards",
        width: 375,
        modal: true
      },
      { label: "PDP (desktop 1280px)", route: giftCardRoute, width: 1280, modal: false },
      { label: "PDP (mobile 375px)", route: giftCardRoute, width: 375, modal: false }
    ];
    const EXPECTED_THEMES = [
      { slug: "classic", edition: "Classic Edition" },
      { slug: "birthday", edition: "Birthday Edition" },
      { slug: "thank-you", edition: "Thank You Edition" },
      { slug: "self-care", edition: "Self-Care Edition" },
      { slug: "holiday", edition: "Holiday Edition" }
    ];

    for (const target of THEME_TARGETS) {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.removeItem("yl-lang");
          localStorage.removeItem("yl-cart-v1");
        } catch {
          /* ignore */
        }
      });
      await page.setViewport({ width: target.width, height: 1000, deviceScaleFactor: 1 });
      await page.goto(base + target.route, { waitUntil: "networkidle2", timeout: 45000 });
      if (target.modal) {
        await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
      } else {
        await page.waitForSelector("#giftCardPreview", { timeout: 5000 });
      }

      // Click through all 5 themes and verify live preview + button custom6 + zero overflow
      for (const theme of EXPECTED_THEMES) {
        const res = await page.evaluate((slug) => {
          const sw = document.querySelector(`.theme-swatch[data-theme="${slug}"]`);
          if (!sw) return { found: false };
          sw.click();
          const preview = document.getElementById("giftCardPreview");
          const label = document.getElementById("giftCardThemeLabel");
          const btn = document.getElementById("addGiftCardBtn");
          return {
            found: true,
            previewTheme: preview ? preview.getAttribute("data-theme") : "",
            editionText: label ? label.textContent.trim() : "",
            pressed: sw.getAttribute("aria-pressed"),
            custom6: btn ? btn.getAttribute("data-item-custom6-value") : "",
            docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
          };
        }, theme.slug);

        check(
          `Themes (${target.label}): selecting '${theme.slug}' updates preview, badge, custom6, with zero overflow`,
          res.found &&
            res.previewTheme === theme.slug &&
            res.editionText.toLowerCase() === theme.edition.toLowerCase() &&
            res.pressed === "true" &&
            res.custom6 === theme.slug &&
            !res.docOverflow,
          JSON.stringify(res)
        );
      }

      // Select Birthday theme, type fields, verify live preview mirrors inputs in real time
      const liveRes = await page.evaluate(() => {
        const bday = document.querySelector('.theme-swatch[data-theme="birthday"]');
        if (bday) bday.click();
        const preset50 = document.querySelector('.preset-btn[data-amount="50"]');
        if (preset50) preset50.click();
        const setVal = (id, val, ev) => {
          const el = document.getElementById(id);
          if (!el) return;
          el.value = val;
          el.dispatchEvent(new Event(ev || "input", { bubbles: true }));
        };
        setVal("giftRecipientEmail", "birthday-friend@example.com");
        setVal("giftSenderName", "Morgan");
        setVal("giftMessage", "Hope your day is wonderful!");
        setVal("giftDeliverOn", "2027-06-15", "change");
        const amtEl =
          document.getElementById("giftCardPreviewAmount") ||
          document.getElementById("giftCardAmountDisplay");
        return {
          amount: amtEl ? amtEl.textContent.trim() : "",
          recipient: (
            document.getElementById("giftCardPreviewRecipient") || {}
          ).textContent?.trim(),
          sender: (document.getElementById("giftCardPreviewSender") || {}).textContent?.trim(),
          message: (document.getElementById("giftCardPreviewMessage") || {}).textContent?.trim(),
          date: (document.getElementById("giftCardPreviewDate") || {}).textContent?.trim(),
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      });

      check(
        `Live preview (${target.label}): mirrors amount, recipient, sender, message, and send date with zero overflow`,
        liveRes.amount === "$50" &&
          liveRes.recipient === "birthday-friend@example.com" &&
          liveRes.sender === "Morgan" &&
          liveRes.message.includes("Hope your day is wonderful!") &&
          /Jun 15, 2027/.test(liveRes.date) &&
          !liveRes.docOverflow,
        JSON.stringify(liveRes)
      );

      // On PDP desktop, add to cart and confirm cart drawer displays Theme: Birthday and stores giftTheme
      if (!target.modal && target.width === 1280) {
        await clickAddGiftCardSettled(page);
        await page
          .waitForFunction(
            () => {
              const drawer = document.getElementById("yl-cart-drawer");
              return (
                drawer && (drawer.matches(":popover-open") || drawer.classList.contains("open"))
              );
            },
            { timeout: 5000 }
          )
          .catch(() => {});
        const cartCheck = await page.evaluate(() => {
          const drawerText = (document.getElementById("yl-cart-drawer") || {}).textContent || "";
          const raw = localStorage.getItem("yl-cart-v1");
          const parsed = raw ? JSON.parse(raw) : [];
          const stored = Array.isArray(parsed) ? parsed : parsed.items || [];
          return {
            hasThemeLabel: /Theme:\s*Birthday/i.test(drawerText),
            storedTheme: stored[0] ? stored[0].giftTheme : null
          };
        });
        check(
          `Cart persistence (${target.label}): cart drawer shows Theme: Birthday and stores giftTheme='birthday'`,
          cartCheck.hasThemeLabel && cartCheck.storedTheme === "birthday",
          JSON.stringify(cartCheck)
        );
      }

      check(
        `Themes (${target.label}): zero uncaught page errors`,
        pageErrors.length === 0,
        pageErrors.join("; ")
      );
      await page.close();
    }

    // ---- WCAG 2.2 SC 1.4.11 & 1.4.3 contrast on PDP active preset pill (dark & light) ----
    for (const theme of ["dark", "light"]) {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));
      await page.evaluateOnNewDocument((t) => {
        try {
          localStorage.removeItem("yl-lang");
          localStorage.setItem("yl-theme", t);
        } catch {
          /* ignore */
        }
      }, theme);
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      await page.goto(base + giftCardRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.evaluate((t) => {
        document.documentElement.setAttribute("data-theme", t);
      }, theme);
      await page.waitForSelector(".pdp-layout-gc .preset-btn.active", { timeout: 5000 });

      const metrics = await page.evaluate(() => {
        function parseRgba(str) {
          if (!str) return null;
          const m = str.match(
            /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
          );
          if (!m) return null;
          return {
            r: Number(m[1]),
            g: Number(m[2]),
            b: Number(m[3]),
            a: m[4] === undefined ? 1 : Number(m[4])
          };
        }
        function compositeOver(fg, bg) {
          const a = fg.a;
          return {
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a),
            a: 1
          };
        }
        function luminance(c) {
          const ch = [c.r, c.g, c.b].map((v) => {
            const s = v / 255;
            return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        }
        function contrastRatio(c1, c2) {
          const l1 = luminance(c1);
          const l2 = luminance(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function findSurfaceBg(node) {
          let cur = node.parentElement;
          while (cur) {
            const bg = parseRgba(getComputedStyle(cur).backgroundColor);
            if (bg && bg.a >= 0.95) return bg;
            cur = cur.parentElement;
          }
          return parseRgba(getComputedStyle(document.body).backgroundColor);
        }

        const activeBtn = document.querySelector(".pdp-layout-gc .preset-btn.active");
        if (!activeBtn) return { found: false };
        const cs = getComputedStyle(activeBtn);
        const rect = activeBtn.getBoundingClientRect();
        const surfaceBg = findSurfaceBg(activeBtn);
        const bgRaw = parseRgba(cs.backgroundColor);
        const bg = bgRaw && surfaceBg ? compositeOver(bgRaw, surfaceBg) : null;
        const borderRaw = parseRgba(cs.borderTopColor);
        const border = borderRaw && surfaceBg ? compositeOver(borderRaw, surfaceBg) : null;
        const fgRaw = parseRgba(cs.color);
        const fg = fgRaw && bg ? compositeOver(fgRaw, bg) : null;

        return {
          found: true,
          height: Math.round(rect.height * 10) / 10,
          backgroundColor: cs.backgroundColor,
          borderColor: cs.borderTopColor,
          color: cs.color,
          fillContrast: bg && surfaceBg ? Number(contrastRatio(bg, surfaceBg).toFixed(2)) : 0,
          borderContrast:
            border && surfaceBg ? Number(contrastRatio(border, surfaceBg).toFixed(2)) : 0,
          textContrast: fg && bg ? Number(contrastRatio(fg, bg).toFixed(2)) : 0
        };
      });

      check(
        `PDP contrast (${theme}): .pdp-layout-gc .preset-btn.active clears >= 3.0:1 non-text and >= 4.5:1 text contrast`,
        metrics.found &&
          metrics.height >= 44 &&
          metrics.fillContrast >= 3.0 &&
          metrics.borderContrast >= 3.0 &&
          metrics.textContrast >= 4.5,
        JSON.stringify(metrics)
      );
      check(
        `PDP contrast (${theme}): zero uncaught page errors`,
        pageErrors.length === 0,
        pageErrors.join("; ")
      );
      await page.close();
    }

    // ---- Visual audit regression: #closeGiftModalBtn stays pinned inside #giftCardModal at 400x909 ----
    {
      const page = await openGiftModal(browser, base, 400);
      await page.setViewport({ width: 400, height: 909, deviceScaleFactor: 1 });
      const stickyCheck = await page.evaluate(() => {
        const modal = document.getElementById("giftCardModal");
        const closeBtn = document.getElementById("closeGiftModalBtn");
        const addBtn = document.getElementById("addGiftCardBtn");
        if (!modal || !closeBtn || !addBtn) return { found: false };
        modal.scrollTop = modal.scrollHeight;
        const mr = modal.getBoundingClientRect();
        const cr = closeBtn.getBoundingClientRect();
        return {
          found: true,
          scrolledTop: modal.scrollTop,
          closeTop: Math.round(cr.top),
          closeBottom: Math.round(cr.bottom),
          modalTop: Math.round(mr.top),
          modalBottom: Math.round(mr.bottom),
          w: Math.round(cr.width),
          h: Math.round(cr.height),
          position: getComputedStyle(closeBtn).position
        };
      });
      check(
        "400x909: #closeGiftModalBtn stays sticky and visible inside #giftCardModal when scrolled to bottom",
        stickyCheck.found &&
          stickyCheck.position === "sticky" &&
          stickyCheck.closeTop >= stickyCheck.modalTop - 1 &&
          stickyCheck.closeBottom <= stickyCheck.modalBottom + 1 &&
          stickyCheck.w >= 44 &&
          stickyCheck.h >= 44,
        JSON.stringify(stickyCheck)
      );
      await page.keyboard.press("Escape");
      await page
        .waitForFunction(() => !document.querySelector("#giftCardModal[open]"), { timeout: 3000 })
        .catch(() => {});
      const escClosed = await page.evaluate(() => !document.querySelector("#giftCardModal[open]"));
      check("400x909: Escape closes #giftCardModal", escClosed);
      await page.close();
    }

    // ---- Spanish .theme-swatch overflow regression ("Autocuidado") at 844x390 & 320x568 ----
    const SWATCH_TARGETS = [
      { label: "PDP", route: giftCardEsRoute, waitModal: false },
      { label: "modal", route: "/shop.html#gift-cards", waitModal: true }
    ];
    const SWATCH_VIEWPORTS = [
      { width: 844, height: 390 },
      { width: 320, height: 568 }
    ];
    for (const target of SWATCH_TARGETS) {
      for (const vp of SWATCH_VIEWPORTS) {
        const page = await browser.newPage();
        const pageErrors = [];
        page.on("pageerror", (err) => pageErrors.push(err.message));
        await page.evaluateOnNewDocument(() => {
          try {
            localStorage.setItem("yl-lang", "es");
          } catch {
            /* ignore */
          }
        });
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
        await page.goto(base + target.route, {
          waitUntil: "networkidle2",
          timeout: 45000
        });
        if (target.waitModal) {
          await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
        } else {
          await page.waitForSelector('.theme-swatch[data-theme="self-care"]', { timeout: 5000 });
        }
        await page.waitForFunction(
          () => {
            const sw = document.querySelector('.theme-swatch[data-theme="self-care"] span');
            return sw && sw.textContent.trim() === "Autocuidado";
          },
          { timeout: 10000 }
        );

        const metrics = await page.evaluate(() => {
          const swatches = [...document.querySelectorAll(".theme-swatch")];
          return swatches.map((btn) => {
            const btnRect = btn.getBoundingClientRect();
            const label = btn.querySelector("span") || btn;
            const range = document.createRange();
            range.selectNodeContents(label);
            const textRects = [...range.getClientRects()].filter(
              (r) => r.width > 0.5 && r.height > 0.5
            );
            const textLeft = textRects.length
              ? Math.min(...textRects.map((r) => r.left))
              : btnRect.left;
            const textRight = textRects.length
              ? Math.max(...textRects.map((r) => r.right))
              : btnRect.right;
            const lines = [];
            textRects
              .slice()
              .sort((a, b) => a.top - b.top)
              .forEach((r) => {
                const mid = r.top + r.height / 2;
                const hit = lines.find((l) => mid >= l.top && mid <= l.bottom);
                if (hit) {
                  hit.top = Math.min(hit.top, r.top);
                  hit.bottom = Math.max(hit.bottom, r.bottom);
                } else {
                  lines.push({ top: r.top, bottom: r.bottom });
                }
              });
            return {
              theme: btn.getAttribute("data-theme"),
              text: label.textContent.trim(),
              scrollWidth: btn.scrollWidth,
              clientWidth: btn.clientWidth,
              btnWidth: Math.round(btnRect.width * 10) / 10,
              leftOverflow: Math.round((btnRect.left - textLeft) * 100) / 100,
              rightOverflow: Math.round((textRight - btnRect.right) * 100) / 100,
              lineCount: lines.length
            };
          });
        });

        await page.close();

        const overflowingScroll = metrics.filter((m) => m.scrollWidth > m.clientWidth);
        const overflowingBox = metrics.filter((m) => m.leftOverflow > 0.5 || m.rightOverflow > 0.5);
        const selfCare = metrics.find((m) => m.theme === "self-care");
        check(
          `es swatches (${target.label} @${vp.width}x${vp.height}): every .theme-swatch has scrollWidth <= clientWidth`,
          metrics.length === 5 && overflowingScroll.length === 0,
          JSON.stringify(overflowingScroll.length ? overflowingScroll : metrics)
        );
        check(
          `es swatches (${target.label} @${vp.width}x${vp.height}): every .theme-swatch label text stays inside button border box`,
          metrics.length === 5 && overflowingBox.length === 0,
          JSON.stringify(overflowingBox.length ? overflowingBox : metrics)
        );
        check(
          `es swatches (${target.label} @${vp.width}x${vp.height}): "Autocuidado" fits on a single line`,
          !!selfCare && selfCare.text === "Autocuidado" && selfCare.lineCount === 1,
          JSON.stringify(selfCare)
        );
        check(
          `es swatches (${target.label} @${vp.width}x${vp.height}): zero uncaught page errors`,
          pageErrors.length === 0,
          pageErrors.join("; ")
        );
      }
    }

    // ---- Spanish PDP & modal swatch grid overflow and input baseline alignment (900x900 & 1280x800) ----
    const ES_LAYOUT_VIEWPORTS = [
      { width: 900, height: 900 },
      { width: 1280, height: 800 }
    ];
    for (const vp of ES_LAYOUT_VIEWPORTS) {
      const page = await browser.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.setItem("yl-lang", "es");
        } catch {
          /* ignore */
        }
      });
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
      await page.goto(base + giftCardEsRoute, { waitUntil: "networkidle2", timeout: 45000 });
      await page.waitForFunction(
        () => {
          const sw = document.querySelector('.theme-swatch[data-theme="self-care"]');
          return sw && /autocuidado/i.test(sw.textContent || "");
        },
        { timeout: 10000 }
      );

      const layout = await page.evaluate(() => {
        const swatches = [...document.querySelectorAll(".theme-swatch")].map((sw) => {
          const r = sw.getBoundingClientRect();
          return {
            theme: sw.getAttribute("data-theme"),
            text: (sw.textContent || "").trim(),
            scrollWidth: sw.scrollWidth,
            clientWidth: sw.clientWidth,
            top: Math.round(r.top)
          };
        });
        const email = document.getElementById("giftRecipientEmail");
        const sender = document.getElementById("giftSenderName");
        const emailRect = email ? email.getBoundingClientRect() : null;
        const senderRect = sender ? sender.getBoundingClientRect() : null;
        const topDelta =
          emailRect && senderRect ? Math.abs(emailRect.top - senderRect.top) : Infinity;
        return {
          swatches,
          overflowing: swatches.filter((s) => s.scrollWidth > s.clientWidth),
          distinctRows: new Set(swatches.map((s) => s.top)).size,
          emailTop: emailRect ? Math.round(emailRect.top * 10) / 10 : null,
          senderTop: senderRect ? Math.round(senderRect.top * 10) / 10 : null,
          topDelta: Number.isFinite(topDelta) ? Math.round(topDelta * 10) / 10 : null
        };
      });

      check(
        `ES PDP (${vp.width}x${vp.height}): all .theme-swatch buttons have zero horizontal overflow`,
        layout.swatches.length === 5 && layout.overflowing.length === 0,
        JSON.stringify(layout.overflowing)
      );
      check(
        `ES PDP (${vp.width}x${vp.height}): #giftRecipientEmail and #giftSenderName share top baseline (<= 1px delta)`,
        layout.topDelta !== null && layout.topDelta <= 1,
        JSON.stringify({
          emailTop: layout.emailTop,
          senderTop: layout.senderTop,
          topDelta: layout.topDelta
        })
      );
      if (vp.width >= 1280) {
        check(
          `ES PDP (${vp.width}x${vp.height}): all 5 theme swatches fit on one row`,
          layout.distinctRows === 1,
          JSON.stringify(layout.swatches)
        );
      }

      // Verify inline validation error remains visible without clipping under align-items: end
      await clickAddGiftCardSettled(page);
      const errCheck = await page.evaluate(() => {
        const err = document.getElementById("giftRecipientEmailError");
        if (!err) return { found: false };
        const r = err.getBoundingClientRect();
        return {
          found: true,
          visible: !err.hidden && err.textContent.trim().length > 0,
          height: Math.round(r.height),
          overflowY: err.scrollHeight > err.clientHeight + 1
        };
      });
      check(
        `ES PDP (${vp.width}x${vp.height}): inline #giftRecipientEmailError displays clearly without clipping`,
        errCheck.found && errCheck.visible && errCheck.height > 0 && !errCheck.overflowY,
        JSON.stringify(errCheck)
      );

      check(
        `ES PDP (${vp.width}x${vp.height}): zero uncaught page errors`,
        pageErrors.length === 0,
        pageErrors.join("; ")
      );
      await page.close();
    }

    // ---- Spanish #giftCardModal in shop.html: zero swatch overflow and 1 row on wide desktop ----
    for (const vp of ES_LAYOUT_VIEWPORTS) {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.setItem("yl-lang", "es");
        } catch {
          /* ignore */
        }
      });
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
      await page.goto(base + "/shop.html#gift-cards", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
      await page.waitForFunction(
        () => {
          const sw = document.querySelector('#giftCardModal .theme-swatch[data-theme="self-care"]');
          return sw && /autocuidado/i.test(sw.textContent || "");
        },
        { timeout: 10000 }
      );

      const modalLayout = await page.evaluate(() => {
        const modal = document.getElementById("giftCardModal");
        const swatches = [...modal.querySelectorAll(".theme-swatch")].map((sw) => ({
          theme: sw.getAttribute("data-theme"),
          scrollWidth: sw.scrollWidth,
          clientWidth: sw.clientWidth,
          top: Math.round(sw.getBoundingClientRect().top)
        }));
        const email = document.getElementById("giftRecipientEmail");
        const sender = document.getElementById("giftSenderName");
        const topDelta =
          email && sender
            ? Math.abs(email.getBoundingClientRect().top - sender.getBoundingClientRect().top)
            : Infinity;
        return {
          modalOverflow: modal.scrollWidth > modal.clientWidth,
          overflowing: swatches.filter((s) => s.scrollWidth > s.clientWidth),
          distinctRows: new Set(swatches.map((s) => s.top)).size,
          topDelta: Number.isFinite(topDelta) ? Math.round(topDelta * 10) / 10 : null,
          swatchCount: swatches.length
        };
      });

      check(
        `ES modal (${vp.width}x${vp.height}): zero swatch or modal horizontal overflow`,
        modalLayout.swatchCount === 5 &&
          modalLayout.overflowing.length === 0 &&
          !modalLayout.modalOverflow,
        JSON.stringify(modalLayout)
      );
      check(
        `ES modal (${vp.width}x${vp.height}): #giftRecipientEmail and #giftSenderName share top baseline (<= 1px delta)`,
        modalLayout.topDelta !== null && modalLayout.topDelta <= 1,
        JSON.stringify(modalLayout)
      );
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await fixtureServer.close();
  }

  console.log("\n================================================================");
  console.log(`gift-card-layout.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN gift-card-layout.browser.test.js:", err);
  process.exit(1);
});

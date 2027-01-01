/**
 * @fileoverview Playwright WCAG 2.2 keyboard focus, persistent live-region, and
 * modifier-only search shortcut verification suite.
 *
 * Verifies:
 *   1. Cart Share button retains focus immediately and after the 3000ms reset render.
 *   2. Embedded checkout dialog restores focus to opener on close button and Escape.
 *   3. Compare bar updates textContent on a persistent <span role="status"> node without innerHTML replacement.
 *   4. Compare modal keeps focus inside modal on item removal and restores opener/fallback on close.
 *   5. Restock Alert form submit moves focus to #restockDoneBtn instead of document.body.
 *   6. Reviews empty-state reset moves focus to #reviewSearchInput instead of document.body.
 *   7. Bare `/` does not hijack focus into #globalSearchInput, while Ctrl+K / Cmd+K toggles search.
 *   8. Review photo upload errors link #review_photos_error in aria-describedby and clear cleanly.
 *   9. Lightbox exposes aria-current="true" on active .lightbox-dot and sets review vs product dialog aria-label.
 *  10. Product page controls inside overflow: hidden containers (.pdp-accordion-summary, .pdp-qty-input,
 *      .related-card-link) draw inset :focus-visible rings that stay inside their parent clip box at
 *      desktop (1280x800) and mobile (390x844) viewports.
 *  11. Mobile navigation drawer semantics, ancestor-aware inert, Tab trap & Spanish label.
 *  12. Gift card fields (PDP and #giftCardModal), #global-search-modal .search-variant-chip,
 *      and homepage discovery controls (.home-category-tile, .home-discovery-pill)
 *      use shared --focus-ring-shadow (>= 3.0:1 contrast in dark & light themes) and non-none
 *      transparent outline for forced-colors mode.
 *  13. Zero :focus-visible ring clipping across .announcement-bar, .global-search-results-wrapper,
 *      .orders-claim-body, and .yl-cart-upsell-list at 768x1024, 1024x900, and 1280x800 in dark and
 *      light themes.
 *  14. WCAG 2.2 SC 1.4.11 non-text contrast (>= 3.0:1) for .event-share-btn, .carousel-pause,
 *      .pdp-layout-gc .preset-btn.active and .theme-swatch.active (plus >= 4.5:1 text), and
 *      .wish-btn / .wish-btn.active across dark & light themes.
 *  15. Welcome offer controls (.announcement-welcome-btn:focus-visible, .yl-welcome-pill border,
 *      .yl-welcome-pill-trigger, .yl-welcome-pill-dismiss, .yl-welcome-modal-close, .yl-welcome-input)
 *      across dark, light, and prefers-contrast: more modes.
 */

const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  playwrightLocalOnlyContextOptions,
  waitForAnimationFrames,
  waitForCondition,
  waitForDialogClose,
  waitForDialogOpen,
  waitForFontsReady
} = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  ✓ " + name);
  } else {
    failed++;
    console.error("  ✗ " + name + (detail ? " -- " + detail : ""));
  }
}

async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const launchOpts = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const browser = wrapBrowserWithErrorCollector(await chromium.launch(launchOpts));

  try {
    const context = await browser.newContext(
      playwrightLocalOnlyContextOptions({ viewport: { width: 1280, height: 800 } })
    );
    const page = await context.newPage();
    await enableLocalOnlyRequestInterception(page);

    /* 1. Bare `/` does not open search; Ctrl+K toggles search (WCAG 2.1.4) */
    console.log("\n[1] Search shortcut (WCAG 2.1.4)");
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !!window.YL_A11y);

    const beforeSlash = await page.evaluate(() => {
      const link = document.querySelector(".site-nav a, header a, button");
      link.focus();
      return document.activeElement
        ? document.activeElement.tagName +
            ":" +
            (document.activeElement.id || document.activeElement.className)
        : "";
    });
    await page.keyboard.press("/");
    await waitForAnimationFrames(page, 2);
    const afterSlash = await page.evaluate(() => ({
      active: document.activeElement
        ? document.activeElement.tagName +
          ":" +
          (document.activeElement.id || document.activeElement.className)
        : "",
      activeId: document.activeElement ? document.activeElement.id : "",
      modalOpen: !!document.querySelector("#global-search-modal[open]")
    }));
    check(
      "Bare `/` leaves activeElement unchanged and does not open search modal",
      afterSlash.active === beforeSlash &&
        afterSlash.activeId !== "globalSearchInput" &&
        !afterSlash.modalOpen,
      JSON.stringify({ beforeSlash, afterSlash })
    );

    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${modifier}+k`);
    await waitForDialogOpen(page, "#global-search-modal", { timeout: 3000 });
    const afterCmdKOpen = await page.evaluate(() => ({
      modalOpen: !!document.querySelector("#global-search-modal[open]"),
      activeId: document.activeElement ? document.activeElement.id : ""
    }));
    check(
      "Ctrl+K / Cmd+K opens global search modal and focuses #globalSearchInput",
      afterCmdKOpen.modalOpen && afterCmdKOpen.activeId === "globalSearchInput",
      JSON.stringify(afterCmdKOpen)
    );
    await page.keyboard.press(`${modifier}+k`);
    await waitForDialogClose(page, "#global-search-modal", { timeout: 3000 });
    const afterCmdKClose = await page.evaluate(
      () => !!document.querySelector("#global-search-modal[open]")
    );
    check("Ctrl+K / Cmd+K toggles global search modal closed", !afterCmdKClose);

    /* 2. Cart Share button focus across immediate + 3000ms timer re-renders (WCAG 2.4.3) */
    console.log("\n[2] Cart Share focus persistence (WCAG 2.4.3)");
    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !!window.YLCart && !!window.YL_A11y);

    await page.evaluate(() => {
      try {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.resolve() }
        });
      } catch {
        navigator.clipboard.writeText = () => Promise.resolve();
      }
      window.YLCart.add({
        id: "sleep-salve",
        name: "Sleep Salve",
        price: 18,
        variant: "2 oz",
        qty: 1
      });
      window.YLCart.open();
    });
    await page.waitForSelector(".yl-cart-options-toggle", { state: "visible" });
    await page.click(".yl-cart-options-toggle");
    await page.waitForSelector(".yl-cart-share-btn", { state: "visible" });

    await page.focus(".yl-cart-share-btn");
    await page.click(".yl-cart-share-btn");
    await waitForCondition(
      page,
      () =>
        Boolean(document.querySelector(".yl-cart-share-btn")?.textContent?.includes("Link Copied")),
      { timeout: 3000, message: "Share Cart button did not transition to Link Copied" }
    );
    const immediateShareState = await page.evaluate(() => ({
      activeClass: document.activeElement ? document.activeElement.className : "",
      text: document.activeElement ? document.activeElement.textContent.trim() : ""
    }));
    check(
      "Share Cart button keeps focus immediately after copy render",
      immediateShareState.activeClass.includes("yl-cart-share-btn") &&
        immediateShareState.text.includes("Link Copied"),
      JSON.stringify(immediateShareState)
    );

    await waitForCondition(
      page,
      () =>
        Boolean(document.querySelector(".yl-cart-share-btn")?.textContent?.includes("Share Cart")),
      { timeout: 6000, message: "Share Cart button did not reset after 3000ms" }
    );
    const resetShareState = await page.evaluate(() => ({
      activeClass: document.activeElement ? document.activeElement.className : "",
      text: document.activeElement ? document.activeElement.textContent.trim() : ""
    }));
    check(
      "Share Cart button keeps focus after 3000ms reset render",
      resetShareState.activeClass.includes("yl-cart-share-btn") &&
        resetShareState.text.includes("Share Cart"),
      JSON.stringify(resetShareState)
    );

    await page.evaluate(() => window.YLCart.close());

    /* 3. Embedded checkout dialog focus restoration (WCAG 2.4.3) */
    console.log("\n[3] Embedded checkout dialog focus restoration (WCAG 2.4.3)");
    await page.addScriptTag({ url: `${baseUrl}/assets/js/embedded-checkout.js` });
    const embeddedCheck = await page.evaluate(async () => {
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.id = "testEmbeddedTrigger";
      trigger.textContent = "Checkout Trigger";
      document.body.appendChild(trigger);
      trigger.focus();

      window.Stripe = function () {
        return {
          initEmbeddedCheckout: async () => ({
            mount: (el) => {
              if (el && typeof el !== "string") el.textContent = "Mock Stripe Checkout";
            },
            destroy: () => {}
          })
        };
      };

      await window.YL_EMBEDDED_CHECKOUT.open({
        pk: "pk_test_123",
        clientSecret: "cs_test_secret",
        onReady: () => {}
      });
      const dialogOpen = !!document.querySelector("#ylEmbeddedCheckoutDialog[open]");
      document.querySelector(".yl-embedded-checkout-close").click();
      const afterCloseBtn = document.activeElement ? document.activeElement.id : "";

      trigger.focus();
      await window.YL_EMBEDDED_CHECKOUT.open({
        pk: "pk_test_123",
        clientSecret: "cs_test_secret",
        onReady: () => {}
      });
      return { dialogOpen, afterCloseBtn };
    });
    check(
      "Closing #ylEmbeddedCheckoutDialog via close button restores focus to triggering control",
      embeddedCheck.dialogOpen && embeddedCheck.afterCloseBtn === "testEmbeddedTrigger",
      JSON.stringify(embeddedCheck)
    );

    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#ylEmbeddedCheckoutDialog", { timeout: 3000 });
    const afterEscEmbedded = await page.evaluate(() => ({
      dialogOpen: !!document.querySelector("#ylEmbeddedCheckoutDialog[open]"),
      activeId: document.activeElement ? document.activeElement.id : ""
    }));
    check(
      "Closing #ylEmbeddedCheckoutDialog via Escape restores focus to triggering control",
      !afterEscEmbedded.dialogOpen && afterEscEmbedded.activeId === "testEmbeddedTrigger",
      JSON.stringify(afterEscEmbedded)
    );

    /* 4. Compare bar persistent role="status" and compare modal focus (WCAG 4.1.3 & 2.4.3) */
    console.log("\n[4] Compare bar live status & compare modal focus (WCAG 4.1.3 & 2.4.3)");
    const compareBtns = page.locator(".card-compare-btn");
    const compareCount = await compareBtns.count();
    check("Shop grid renders >= 4 compare buttons", compareCount >= 4, `found ${compareCount}`);

    await compareBtns.nth(0).click();
    await compareBtns.nth(1).click();
    await page.waitForSelector("#ylCompareBar:not([hidden])");

    const statusBeforeThird = await page.evaluate(() => {
      const node = document.querySelector('#ylCompareBar .yl-compare-bar-summary[role="status"]');
      window.__ylStatusNode = node;
      return node ? node.textContent.trim() : null;
    });
    check(
      "Compare bar shows persistent role=status with '2 picked'",
      statusBeforeThird === "2 picked",
      JSON.stringify(statusBeforeThird)
    );

    await compareBtns.nth(2).click();
    const statusAfterThird = await page.evaluate(() => {
      const node = document.querySelector('#ylCompareBar .yl-compare-bar-summary[role="status"]');
      return {
        sameNode: node === window.__ylStatusNode,
        text: node ? node.textContent.trim() : null
      };
    });
    check(
      "Adding 3rd compare item updates textContent on the SAME role=status DOM node",
      statusAfterThird.sameNode && statusAfterThird.text === "3 picked",
      JSON.stringify(statusAfterThird)
    );

    await compareBtns.nth(3).click();
    const statusAtLimit = await page.evaluate(() => {
      const node = document.querySelector('#ylCompareBar .yl-compare-bar-summary[role="status"]');
      return {
        sameNode: node === window.__ylStatusNode,
        text: node ? node.textContent.trim() : null
      };
    });
    check(
      "Exceeding 3-item limit updates textContent on the SAME role=status DOM node",
      statusAtLimit.sameNode && statusAtLimit.text.includes("3 is the most you can compare"),
      JSON.stringify(statusAtLimit)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-compare-bar.png" });
    }

    await page.focus(".yl-compare-open-btn");
    await page.click(".yl-compare-open-btn");
    await page.waitForSelector("#ylCompareModal[open]");
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-compare-modal.png" });
    }

    await page.focus("#ylCompareModal [data-compare-remove]");
    await page.click("#ylCompareModal [data-compare-remove]");
    const afterFirstRemove = await page.evaluate(() => {
      const active = document.activeElement;
      const modal = document.getElementById("ylCompareModal");
      return {
        inModal: !!(modal && active && modal.contains(active)),
        isRemoveOrClose: !!(
          active &&
          (active.hasAttribute("data-compare-remove") ||
            active.classList.contains("yl-compare-close-btn"))
        )
      };
    });
    check(
      "Removing an item in #ylCompareModal moves focus to next remove or close button",
      afterFirstRemove.inModal && afterFirstRemove.isRemoveOrClose,
      JSON.stringify(afterFirstRemove)
    );

    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#ylCompareModal", { timeout: 3000 });
    const afterCompareEsc = await page.evaluate(() => ({
      modalOpen: !!document.querySelector("#ylCompareModal[open]"),
      activeClass: document.activeElement ? document.activeElement.className : ""
    }));
    check(
      "Closing #ylCompareModal restores focus to compare opener",
      !afterCompareEsc.modalOpen && afterCompareEsc.activeClass.includes("yl-compare-open-btn"),
      JSON.stringify(afterCompareEsc)
    );

    await page.focus(".yl-compare-open-btn");
    await page.click(".yl-compare-open-btn");
    await page.waitForSelector("#ylCompareModal[open]");
    await page.click("#ylCompareModal [data-compare-remove]");
    await waitForDialogClose(page, "#ylCompareModal", { timeout: 3000 });
    const afterAutoClose = await page.evaluate(() => ({
      modalOpen: !!document.querySelector("#ylCompareModal[open]"),
      activeClass: document.activeElement ? document.activeElement.className : "",
      isBody: document.activeElement === document.body
    }));
    check(
      "Auto-closing #ylCompareModal (<2 items) restores focus to fallback product card button",
      !afterAutoClose.modalOpen &&
        !afterAutoClose.isBody &&
        afterAutoClose.activeClass.includes("card-compare-btn"),
      JSON.stringify(afterAutoClose)
    );

    /* 5. Restock Alert submission focus restoration (WCAG 2.4.3) */
    console.log("\n[5] Restock Alert submission focus restoration (WCAG 2.4.3)");
    await page.route("**/api/restock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true })
      });
    });

    await page.evaluate(() => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "yl-notify-toggle";
      btn.setAttribute("data-notify-for", "sleep-salve");
      btn.textContent = "Notify";
      document.body.appendChild(btn);
      btn.click();
    });
    await page.waitForSelector("#restock-alert-modal[open]");
    await page.fill("#restock-email-input", "shopper@example.com");
    await page.click("#restockSubmitBtn");
    await page.waitForFunction(() => {
      const msg = document.getElementById("restockSuccessMessage");
      return msg && !msg.hidden;
    });
    const restockFocus = await page.evaluate(() => ({
      formHidden: document.getElementById("restockAlertForm").hidden,
      activeId: document.activeElement ? document.activeElement.id : "",
      isBody: document.activeElement === document.body
    }));
    check(
      "Submitting Restock Alert moves focus to #restockDoneBtn or #restockSuccessMessage",
      restockFocus.formHidden &&
        !restockFocus.isBody &&
        (restockFocus.activeId === "restockDoneBtn" ||
          restockFocus.activeId === "restockSuccessMessage"),
      JSON.stringify(restockFocus)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-restock-success.png" });
    }

    /* 6. Reviews empty-state reset focus restoration (WCAG 2.4.3) */
    console.log("\n[6] Reviews empty-state reset focus restoration (WCAG 2.4.3)");
    await page.goto(`${baseUrl}/reviews.html`, { waitUntil: "networkidle" });
    await page.fill("#reviewSearchInput", "zzzz-no-review-matches-this-query");
    await page.waitForSelector("#reviewsEmptyState:not([hidden])");
    await page.focus("#reviewsResetBtn");
    await page.click("#reviewsResetBtn");
    await page.waitForFunction(() => {
      const empty = document.getElementById("reviewsEmptyState");
      return empty && empty.hidden;
    });
    const reviewsFocus = await page.evaluate(() => ({
      activeId: document.activeElement ? document.activeElement.id : "",
      isBody: document.activeElement === document.body
    }));
    check(
      "Activating #reviewsResetBtn moves focus to #reviewSearchInput instead of document.body",
      !reviewsFocus.isBody && reviewsFocus.activeId === "reviewSearchInput",
      JSON.stringify(reviewsFocus)
    );

    /* 7. Review photo upload error aria-describedby linking (WCAG 3.3.1 & 1.3.1) */
    console.log("\n[7] Review photo upload error aria-describedby linking (WCAG 3.3.1 & 1.3.1)");
    const initialPhotoAria = await page.evaluate(() => {
      const input = document.getElementById("review_photos");
      const err = document.getElementById("review_photos_error");
      return {
        exists: !!(input && err),
        describedBy: input ? input.getAttribute("aria-describedby") : null,
        invalid: input ? input.getAttribute("aria-invalid") : null,
        errHidden: err ? err.hidden : null
      };
    });
    check(
      "#review_photos starts with aria-describedby='review_photos_hint' and hidden error",
      initialPhotoAria.exists &&
        initialPhotoAria.describedBy === "review_photos_hint" &&
        initialPhotoAria.invalid === null &&
        initialPhotoAria.errHidden === true,
      JSON.stringify(initialPhotoAria)
    );

    await page.setInputFiles("#review_photos", {
      name: "invalid-notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not an image")
    });
    const invalidPhotoAria = await page.evaluate(() => {
      const input = document.getElementById("review_photos");
      const err = document.getElementById("review_photos_error");
      return {
        describedBy: input ? input.getAttribute("aria-describedby") : null,
        invalid: input ? input.getAttribute("aria-invalid") : null,
        errHidden: err ? err.hidden : null,
        errText: err ? err.textContent.trim() : ""
      };
    });
    check(
      "Invalid photo upload links #review_photos_error in aria-describedby and sets aria-invalid='true'",
      invalidPhotoAria.invalid === "true" &&
        invalidPhotoAria.describedBy === "review_photos_hint review_photos_error" &&
        invalidPhotoAria.errHidden === false &&
        invalidPhotoAria.errText.length > 0,
      JSON.stringify(invalidPhotoAria)
    );

    await page.setInputFiles("#review_photos", {
      name: "still-invalid.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("still not an image")
    });
    const repeatedInvalidDescribedBy = await page.evaluate(() => {
      const input = document.getElementById("review_photos");
      return input ? input.getAttribute("aria-describedby") : null;
    });
    check(
      "Repeated invalid uploads do not duplicate review_photos_error in aria-describedby",
      repeatedInvalidDescribedBy === "review_photos_hint review_photos_error",
      JSON.stringify(repeatedInvalidDescribedBy)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.locator("#review_photos").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "/tmp/a11y-review-photo-error.png" });
    }

    const validPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64"
    );
    await page.setInputFiles("#review_photos", {
      name: "valid-photo.png",
      mimeType: "image/png",
      buffer: validPng
    });
    const validPhotoAria = await page.evaluate(() => {
      const input = document.getElementById("review_photos");
      const err = document.getElementById("review_photos_error");
      return {
        describedBy: input ? input.getAttribute("aria-describedby") : null,
        invalid: input ? input.getAttribute("aria-invalid") : null,
        errHidden: err ? err.hidden : null
      };
    });
    check(
      "Valid photo upload removes review_photos_error from aria-describedby and preserves review_photos_hint",
      validPhotoAria.invalid === null &&
        validPhotoAria.describedBy === "review_photos_hint" &&
        validPhotoAria.errHidden === true,
      JSON.stringify(validPhotoAria)
    );

    /* 8. Lightbox aria-current on .lightbox-dot and dialog aria-label (WCAG 4.1.2, 1.3.1 & 2.4.6) */
    console.log(
      "\n[8] Lightbox aria-current on .lightbox-dot and dialog aria-label (WCAG 4.1.2, 1.3.1 & 2.4.6)"
    );
    await page.evaluate(() => {
      const wrap = document.createElement("div");
      wrap.id = "testReviewPhotosFixture";
      wrap.className = "review-photos";
      wrap.innerHTML =
        '<button type="button" class="review-photo-btn" data-photo-src="assets/img/backroad-soak.jpg" aria-label="View review photo 1"><img src="assets/img/backroad-soak.jpg" alt="Customer review photo 1"></button>' +
        '<button type="button" class="review-photo-btn" data-photo-src="assets/img/backroad-soak-alt1.jpg" aria-label="View review photo 2"><img src="assets/img/backroad-soak-alt1.jpg" alt="Customer review photo 2"></button>';
      document.body.appendChild(wrap);
    });

    await page.click("#testReviewPhotosFixture .review-photo-btn");
    await page.waitForSelector("#imageLightboxModal[open]");

    const reviewLightboxState = await page.evaluate(() => {
      const dialog = document.getElementById("imageLightboxModal");
      const dots = Array.from(document.querySelectorAll("#lightboxDots .lightbox-dot")).map(
        (d) => ({
          active: d.classList.contains("active"),
          ariaCurrent: d.getAttribute("aria-current"),
          ariaLabel: d.getAttribute("aria-label")
        })
      );
      return {
        dialogLabel: dialog ? dialog.getAttribute("aria-label") : null,
        dots
      };
    });
    check(
      "Review photo gallery sets #imageLightboxModal aria-label to 'Customer review photo viewer'",
      reviewLightboxState.dialogLabel === "Customer review photo viewer",
      JSON.stringify(reviewLightboxState)
    );
    check(
      "Active .lightbox-dot exposes aria-current='true' while inactive dot omits aria-current",
      reviewLightboxState.dots.length === 2 &&
        reviewLightboxState.dots[0].active === true &&
        reviewLightboxState.dots[0].ariaCurrent === "true" &&
        reviewLightboxState.dots[0].ariaLabel === "Go to image 1" &&
        reviewLightboxState.dots[1].active === false &&
        reviewLightboxState.dots[1].ariaCurrent === null &&
        reviewLightboxState.dots[1].ariaLabel === "Go to image 2",
      JSON.stringify(reviewLightboxState.dots)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-review-lightbox.png" });
    }

    await page.click("#lightboxDots .lightbox-dot:nth-child(2)");
    const afterDotSwitch = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#lightboxDots .lightbox-dot")).map((d) => ({
        active: d.classList.contains("active"),
        ariaCurrent: d.getAttribute("aria-current")
      }))
    );
    check(
      "Selecting second .lightbox-dot moves aria-current='true' to the newly active dot",
      afterDotSwitch.length === 2 &&
        afterDotSwitch[0].active === false &&
        afterDotSwitch[0].ariaCurrent === null &&
        afterDotSwitch[1].active === true &&
        afterDotSwitch[1].ariaCurrent === "true",
      JSON.stringify(afterDotSwitch)
    );

    await page.click("#imageLightboxModal .lightbox-close");
    await page.waitForFunction(() => !document.querySelector("#imageLightboxModal[open]"));

    await page.evaluate(() => {
      window.openLightbox(
        ["assets/img/backroad-soak.jpg", "assets/img/backroad-soak-alt1.jpg"],
        "assets/img/backroad-soak.jpg",
        "backroad-soak"
      );
    });
    await page.waitForSelector("#imageLightboxModal[open]");
    const productLightboxState = await page.evaluate(() => {
      const dialog = document.getElementById("imageLightboxModal");
      const firstDot = document.querySelector("#lightboxDots .lightbox-dot");
      return {
        dialogLabel: dialog ? dialog.getAttribute("aria-label") : null,
        firstDotCurrent: firstDot ? firstDot.getAttribute("aria-current") : null
      };
    });
    check(
      "Opening a product gallery after a review gallery resets aria-label to 'Product photo viewer'",
      productLightboxState.dialogLabel === "Product photo viewer" &&
        productLightboxState.firstDotCurrent === "true",
      JSON.stringify(productLightboxState)
    );
    await page.click("#imageLightboxModal .lightbox-close");

    /* 7. Overlay-aware live announcements in #shopFilterSheet and #wishDrawer (WCAG 4.1.3) */
    console.log("\n[7] Overlay-aware live regions in #shopFilterSheet & #wishDrawer (WCAG 4.1.3)");
    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !!window.YL_A11y && !!window.YL_WISHLIST);

    // 7a. Opening #shopFilterSheet via showModal() mounts a non-inert role="status" inside the dialog
    await page.evaluate(() => {
      const btn = document.getElementById("shopFilterOpenBtn");
      if (btn) btn.click();
    });
    await page.waitForSelector("#shopFilterSheet[open]");

    const sheetMounted = await page.evaluate(() => {
      const sheet = document.getElementById("shopFilterSheet");
      const status = sheet
        ? sheet.querySelector('[data-yl-live-announcer="polite"][role="status"]')
        : null;
      const applyBtn = document.getElementById("shopSheetApplyBtn");
      return {
        isModal: !!(sheet && sheet.matches(":modal")),
        hasStatus: !!status,
        live: status ? status.getAttribute("aria-live") : null,
        atomic: status ? status.getAttribute("aria-atomic") : null,
        srOnly: !!(status && status.classList.contains("sr-only")),
        nonInert: !!(status && !status.closest("[inert]")),
        outsideApplyBtn: !!(status && applyBtn && !applyBtn.contains(status))
      };
    });
    check(
      "Opening #shopFilterSheet mounts a non-inert sr-only role=status region inside the modal dialog",
      sheetMounted.isModal &&
        sheetMounted.hasStatus &&
        sheetMounted.live === "polite" &&
        sheetMounted.atomic === "true" &&
        sheetMounted.srOnly &&
        sheetMounted.nonInert &&
        sheetMounted.outsideApplyBtn,
      JSON.stringify(sheetMounted)
    );

    // 7b. Toggling a filter inside #shopFilterSheet announces result count without moving focus
    const filterPill = page.locator('#shopFilterSheet [data-exclude-allergen="tree-nuts"]');
    await filterPill.focus();
    await filterPill.click();
    await waitForCondition(
      page,
      () => {
        const status = document.querySelector(
          '#shopFilterSheet [data-yl-live-announcer="polite"][role="status"]'
        );
        return Boolean(status && status.textContent.trim().length > 0);
      },
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);

    const afterSheetFilter = await page.evaluate(() => {
      const sheet = document.getElementById("shopFilterSheet");
      const status = sheet
        ? sheet.querySelector('[data-yl-live-announcer="polite"][role="status"]')
        : null;
      const applyCount = document.getElementById("shopSheetApplyCount");
      const active = document.activeElement;
      return {
        statusText: status ? status.textContent.trim() : "",
        applyCountText: applyCount ? applyCount.textContent.trim() : "",
        focusStayedOnPill: !!(
          active && active.getAttribute("data-exclude-allergen") === "tree-nuts"
        )
      };
    });
    check(
      "Toggling a filter inside #shopFilterSheet updates in-dialog status region without moving focus",
      afterSheetFilter.statusText.length > 0 &&
        afterSheetFilter.applyCountText.includes(afterSheetFilter.statusText) &&
        afterSheetFilter.focusStayedOnPill,
      JSON.stringify(afterSheetFilter)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-shop-filter-sheet.png" });
    }

    // 7c. Closing #shopFilterSheet and changing a filter on the main page does not write to dialog status
    await page.click("#shopFilterSheetClose");
    await page.waitForFunction(() => {
      const sheet = document.getElementById("shopFilterSheet");
      return sheet && !sheet.open;
    });
    const closedStatusBefore = await page.evaluate(() => {
      const status = document.querySelector(
        '#shopFilterSheet [data-yl-live-announcer="polite"][role="status"]'
      );
      if (status) status.textContent = "__sentinel__";
      return status ? status.textContent : "";
    });
    await page
      .locator(
        '#filterRow .filter-pill[data-filter]:not([aria-pressed="true"]):not([aria-disabled="true"])'
      )
      .first()
      .click();
    await waitForAnimationFrames(page, 3);
    const afterClosedFilter = await page.evaluate(() => {
      const status = document.querySelector(
        '#shopFilterSheet [data-yl-live-announcer="polite"][role="status"]'
      );
      const shopCount = document.getElementById("shopCount");
      return {
        dialogStatusText: status ? status.textContent : "",
        shopCountText: shopCount ? shopCount.textContent.trim() : ""
      };
    });
    check(
      "Changing filters when #shopFilterSheet is closed updates #shopCount and does not write to dialog status",
      closedStatusBefore === "__sentinel__" &&
        afterClosedFilter.dialogStatusText === "__sentinel__" &&
        afterClosedFilter.shopCountText.length > 0,
      JSON.stringify(afterClosedFilter)
    );

    // 7d. Opening #wishDrawer mounts a non-inert role="status" inside #wishDrawer
    await page.evaluate(() => {
      try {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.resolve() }
        });
      } catch {
        navigator.clipboard.writeText = () => Promise.resolve();
      }
      window.YL_WISHLIST.add("sleep-salve", "2 oz");
      const toggle = document.getElementById("wishToggle");
      if (toggle) toggle.click();
    });
    await page.waitForSelector("#wishDrawer.open");

    const wishMounted = await page.evaluate(() => {
      const drawer = document.getElementById("wishDrawer");
      const status = drawer
        ? drawer.querySelector('[data-yl-live-announcer="polite"][role="status"]')
        : null;
      const shareBtn = document.getElementById("wishShareBtn");
      return {
        hasStatus: !!status,
        live: status ? status.getAttribute("aria-live") : null,
        atomic: status ? status.getAttribute("aria-atomic") : null,
        srOnly: !!(status && status.classList.contains("sr-only")),
        nonInert: !!(status && !status.closest("[inert]")),
        outsideShareBtn: !!(status && shareBtn && !shareBtn.contains(status))
      };
    });
    check(
      "Opening #wishDrawer mounts a non-inert sr-only role=status region inside #wishDrawer",
      wishMounted.hasStatus &&
        wishMounted.live === "polite" &&
        wishMounted.atomic === "true" &&
        wishMounted.srOnly &&
        wishMounted.nonInert &&
        wishMounted.outsideShareBtn,
      JSON.stringify(wishMounted)
    );

    // 7e. Activating #wishShareBtn announces copy confirmation on first and consecutive clicks without moving focus
    await page.focus("#wishShareBtn");
    await page.click("#wishShareBtn");
    await waitForCondition(
      page,
      () => {
        const status = document.querySelector(
          '#wishDrawer [data-yl-live-announcer="polite"][role="status"]'
        );
        return Boolean(status && status.textContent.trim().length > 0);
      },
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);
    const firstCopy = await page.evaluate(() => {
      const status = document.querySelector(
        '#wishDrawer [data-yl-live-announcer="polite"][role="status"]'
      );
      const btn = document.getElementById("wishShareBtn");
      return {
        statusText: status ? status.textContent.trim() : "",
        btnText: btn ? btn.textContent.trim() : "",
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "Activating #wishShareBtn updates in-drawer status region and keeps focus on #wishShareBtn",
      firstCopy.statusText.length > 0 &&
        firstCopy.btnText.includes("Copied") &&
        firstCopy.activeId === "wishShareBtn",
      JSON.stringify(firstCopy)
    );
    if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
      await page.screenshot({ path: "/tmp/a11y-wish-drawer-copied.png" });
    }

    // Consecutive click: observe clear + async rewrite via MutationObserver
    const repeatCopy = await page.evaluate(async () => {
      const status = document.querySelector(
        '#wishDrawer [data-yl-live-announcer="polite"][role="status"]'
      );
      const transitions = [];
      const observer = new MutationObserver(() => {
        transitions.push(status.textContent.trim());
      });
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      document.getElementById("wishShareBtn").click();
      await new Promise((resolve) => {
        let frames = 0;
        function checkDone() {
          frames += 1;
          if ((transitions.length >= 2 && status.textContent.trim().length > 0) || frames >= 12) {
            resolve();
            return;
          }
          requestAnimationFrame(checkDone);
        }
        requestAnimationFrame(checkDone);
      });
      observer.disconnect();
      return {
        transitions,
        finalText: status.textContent.trim(),
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "Consecutive #wishShareBtn click clears and re-writes in-drawer status region without moving focus",
      repeatCopy.transitions.includes("") &&
        repeatCopy.finalText.length > 0 &&
        repeatCopy.activeId === "wishShareBtn",
      JSON.stringify(repeatCopy)
    );

    // Visual label still resets after 3 seconds
    await waitForCondition(
      page,
      () => {
        const btn = document.getElementById("wishShareBtn");
        return Boolean(btn && !/copied/i.test(btn.textContent));
      },
      { timeout: 6000, message: "#wishShareBtn label did not reset after 3000ms" }
    );
    const wishReset = await page.evaluate(() => {
      const btn = document.getElementById("wishShareBtn");
      return {
        btnText: btn ? btn.textContent.trim() : "",
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "#wishShareBtn preserves 3-second visual label reset and retains focus",
      wishReset.btnText.includes("Share Wishlist") && wishReset.activeId === "wishShareBtn",
      JSON.stringify(wishReset)
    );

    /* 10. Product page inset focus rings inside overflow: hidden parents (WCAG 2.4.7) */
    console.log(
      "\n[10] Product page inset focus rings inside overflow: hidden parents (WCAG 2.4.7)"
    );
    const pdpTargets = [
      {
        path: "/products/sleep-salve.html",
        controls: [
          { selector: "summary.pdp-accordion-summary", parent: ".pdp-accordion", testOpen: true },
          { selector: "input.pdp-qty-input", parent: ".pdp-qty", testOpen: false },
          { selector: "a.related-card-link", parent: ".card", testOpen: false }
        ]
      },
      {
        path: "/products/unisex-tshirt.html",
        controls: [
          { selector: "summary.pdp-accordion-summary", parent: ".pdp-accordion", testOpen: true },
          { selector: "input.pdp-qty-input", parent: ".pdp-qty", testOpen: false },
          { selector: "a.related-card-link", parent: ".card", testOpen: false }
        ]
      },
      {
        path: "/products/yallternative-gift-card.html",
        controls: [
          { selector: "summary.pdp-accordion-summary", parent: ".pdp-accordion", testOpen: true },
          { selector: "a.related-card-link", parent: ".card", testOpen: false }
        ]
      }
    ];
    const pdpViewports = [
      { name: "1280x800", width: 1280, height: 800 },
      { name: "390x844", width: 390, height: 844 }
    ];

    async function measureInsetFocusRing(targetPage, selector, parentSelector) {
      return targetPage.evaluate(
        ({ sel, parentSel }) => {
          const el = document.querySelector(sel);
          if (!el) return { found: false };
          const clipParent = el.closest(parentSel);
          if (!clipParent) return { found: true, hasClipParent: false };

          const style = getComputedStyle(el);
          const parentStyle = getComputedStyle(clipParent);
          const outlineWidth = parseFloat(style.outlineWidth) || 0;
          const outlineOffset = parseFloat(style.outlineOffset) || 0;
          const outwardReach = outlineOffset + outlineWidth;

          const elRect = el.getBoundingClientRect();
          const pRect = clipParent.getBoundingClientRect();
          const bTop = parseFloat(parentStyle.borderTopWidth) || 0;
          const bRight = parseFloat(parentStyle.borderRightWidth) || 0;
          const bBottom = parseFloat(parentStyle.borderBottomWidth) || 0;
          const bLeft = parseFloat(parentStyle.borderLeftWidth) || 0;

          const clipTop = pRect.top + bTop;
          const clipRight = pRect.right - bRight;
          const clipBottom = pRect.bottom - bBottom;
          const clipLeft = pRect.left + bLeft;

          const outTop = elRect.top - outwardReach;
          const outRight = elRect.right + outwardReach;
          const outBottom = elRect.bottom + outwardReach;
          const outLeft = elRect.left - outwardReach;

          const tol = 0.5;
          return {
            found: true,
            hasClipParent: true,
            parentOverflow: parentStyle.overflow,
            isActive: document.activeElement === el,
            focusVisible: el.matches(":focus-visible"),
            outlineStyle: style.outlineStyle,
            outlineWidth,
            outlineOffset,
            withinTop: outTop >= clipTop - tol,
            withinRight: outRight <= clipRight + tol,
            withinBottom: outBottom <= clipBottom + tol,
            withinLeft: outLeft >= clipLeft - tol,
            detailsOpen:
              clipParent.tagName === "DETAILS" ? clipParent.hasAttribute("open") : undefined
          };
        },
        { sel: selector, parentSel: parentSelector }
      );
    }

    for (const vp of pdpViewports) {
      const vpContext = await browser.newContext(
        playwrightLocalOnlyContextOptions({ viewport: { width: vp.width, height: vp.height } })
      );
      const vpPage = await vpContext.newPage();
      await enableLocalOnlyRequestInterception(vpPage);
      try {
        for (const target of pdpTargets) {
          await vpPage.goto(`${baseUrl}${target.path}`, { waitUntil: "networkidle" });
          await waitForFontsReady(vpPage);
          for (const ctrl of target.controls) {
            const exists = (await vpPage.locator(ctrl.selector).count()) > 0;
            check(
              `${target.path} (${vp.name}): ${ctrl.selector} exists`,
              exists,
              `missing ${ctrl.selector}`
            );
            if (!exists) continue;

            // Focus target, then Shift+Tab and Tab so keyboard modality triggers :focus-visible
            await vpPage.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (el) {
                el.scrollIntoView({ behavior: "instant", block: "center" });
                el.focus();
              }
            }, ctrl.selector);
            await vpPage.keyboard.press("Shift+Tab");
            await vpPage.keyboard.press("Tab");

            const ring = await measureInsetFocusRing(vpPage, ctrl.selector, ctrl.parent);
            const ok =
              ring.found &&
              ring.hasClipParent &&
              ring.isActive &&
              ring.focusVisible &&
              ring.outlineStyle !== "none" &&
              ring.outlineWidth >= 2 &&
              ring.outlineOffset <= -2 &&
              ring.withinTop &&
              ring.withinRight &&
              ring.withinBottom &&
              ring.withinLeft;
            check(
              `${target.path} (${vp.name}): ${ctrl.selector} inset focus ring stays inside ${ctrl.parent}`,
              ok,
              JSON.stringify(ring)
            );

            if (ctrl.testOpen) {
              await vpPage.keyboard.press("Enter");
              const openRing = await measureInsetFocusRing(vpPage, ctrl.selector, ctrl.parent);
              const openOk =
                openRing.detailsOpen === true &&
                openRing.isActive &&
                openRing.focusVisible &&
                openRing.outlineStyle !== "none" &&
                openRing.outlineWidth >= 2 &&
                openRing.outlineOffset <= -2 &&
                openRing.withinTop &&
                openRing.withinRight &&
                openRing.withinBottom &&
                openRing.withinLeft;
              check(
                `${target.path} (${vp.name}): open ${ctrl.selector} inset focus ring stays inside ${ctrl.parent}`,
                openOk,
                JSON.stringify(openRing)
              );
            }
          }
        }
      } finally {
        await vpContext.close();
      }
    }

    /* 11. Mobile navigation drawer semantics, ancestor-aware inert, Tab trap & Spanish label (WCAG 2.4.3 / 2.5.3 / 4.1.2) */
    console.log("\n[11] Mobile nav drawer a11y @390x844 (WCAG 2.4.3 / 2.5.3 / 4.1.2)");
    const mobileCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions({ viewport: { width: 390, height: 844 } })
    );
    const mobilePage = await mobileCtx.newPage();
    await enableLocalOnlyRequestInterception(mobilePage);
    try {
      await mobilePage.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
      await waitForFontsReady(mobilePage);
      await mobilePage.waitForFunction(() => !!window.YL_A11y);

      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector(".nav-links.open");

      const openDialogState = await mobilePage.evaluate(() => {
        const nav = document.querySelector("ul.nav-links");
        const brand = document.querySelector(".brand");
        const toggle = document.querySelector(".nav-toggle");
        const ctaSiblings = Array.from(document.querySelectorAll(".nav-cta > *")).filter(
          (el) => el !== toggle
        );
        const main = document.querySelector("main");
        const firstLink = nav.querySelector("a");
        return {
          role: nav.getAttribute("role"),
          ariaModal: nav.getAttribute("aria-modal"),
          ariaLabel: nav.getAttribute("aria-label"),
          firstFocused: document.activeElement === firstLink,
          brandInert: brand?.hasAttribute("inert") && brand?.getAttribute("data-nav-inert") === "1",
          mainInert: main?.hasAttribute("inert") && main?.getAttribute("data-nav-inert") === "1",
          toggleNotInert: !toggle.hasAttribute("inert"),
          ctaCount: ctaSiblings.length,
          allCtaSiblingsInert:
            ctaSiblings.length > 0 &&
            ctaSiblings.every(
              (el) => el.hasAttribute("inert") && el.getAttribute("data-nav-inert") === "1"
            )
        };
      });
      check(
        "Open mobile drawer preserves semantic <ul> (no disallowed dialog role), sets aria-label, and marks .brand, non-toggle .nav-cta buttons, and main inert",
        openDialogState.role === null &&
          openDialogState.ariaModal === null &&
          Boolean(openDialogState.ariaLabel) &&
          openDialogState.firstFocused &&
          openDialogState.brandInert &&
          openDialogState.mainInert &&
          openDialogState.toggleNotInert &&
          openDialogState.allCtaSiblingsInert,
        JSON.stringify(openDialogState)
      );

      if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
        await waitForFontsReady(mobilePage);
        await waitForAnimationFrames(mobilePage, 3);
        await mobilePage.screenshot({ path: "/tmp/a11y-mobile-drawer-en.png" });
      }

      // Backward Shift+Tab from first drawer link -> .nav-toggle -> #mobileLangSelect
      await mobilePage.keyboard.press("Shift+Tab");
      const afterShiftTab1 = await mobilePage.evaluate(
        () => document.activeElement?.classList.contains("nav-toggle") || false
      );
      await mobilePage.keyboard.press("Shift+Tab");
      const afterShiftTab2 = await mobilePage.evaluate(() => document.activeElement?.id || "");
      check(
        "Backward Shift+Tab from first drawer link moves to .nav-toggle and then #mobileLangSelect",
        afterShiftTab1 && afterShiftTab2 === "mobileLangSelect",
        JSON.stringify({ afterShiftTab1, afterShiftTab2 })
      );

      // Forward Tab from #mobileLangSelect -> .nav-toggle -> first drawer link
      await mobilePage.keyboard.press("Tab");
      const afterTab1 = await mobilePage.evaluate(
        () => document.activeElement?.classList.contains("nav-toggle") || false
      );
      await mobilePage.keyboard.press("Tab");
      const afterTab2 = await mobilePage.evaluate(
        () => document.activeElement === document.querySelector("ul.nav-links a")
      );
      check(
        "Forward Tab from #mobileLangSelect moves directly to .nav-toggle and wraps to first drawer link",
        afterTab1 && afterTab2,
        JSON.stringify({ afterTab1, afterTab2 })
      );

      // Escape closes drawer and restores focus to .nav-toggle
      await mobilePage.keyboard.press("Escape");
      const afterEsc = await mobilePage.evaluate(() => {
        const nav = document.querySelector("ul.nav-links");
        const toggle = document.querySelector(".nav-toggle");
        return {
          open: nav.classList.contains("open"),
          role: nav.getAttribute("role"),
          ariaModal: nav.getAttribute("aria-modal"),
          ariaLabel: nav.getAttribute("aria-label"),
          remainingNavInert: document.querySelectorAll('[data-nav-inert="1"]').length,
          focusedToggle: document.activeElement === toggle
        };
      });
      check(
        "Escape closes mobile drawer, removes dialog/inert attrs, and restores focus to .nav-toggle",
        !afterEsc.open &&
          afterEsc.role === null &&
          afterEsc.ariaModal === null &&
          afterEsc.ariaLabel === null &&
          afterEsc.remainingNavInert === 0 &&
          afterEsc.focusedToggle,
        JSON.stringify(afterEsc)
      );

      // Reopen, resize above 1024px -> removes dialog attrs and data-nav-inert
      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector(".nav-links.open");
      await mobilePage.setViewportSize({ width: 1200, height: 800 });
      await waitForCondition(
        mobilePage,
        () => !document.querySelector("ul.nav-links")?.classList.contains("open"),
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(mobilePage, 2);
      const afterDesktopResize = await mobilePage.evaluate(() => {
        const nav = document.querySelector("ul.nav-links");
        return {
          open: nav.classList.contains("open"),
          role: nav.getAttribute("role"),
          ariaModal: nav.getAttribute("aria-modal"),
          ariaLabel: nav.getAttribute("aria-label"),
          navInert: nav.hasAttribute("inert"),
          remainingNavInert: document.querySelectorAll('[data-nav-inert="1"]').length
        };
      });
      check(
        "Resizing above 1024px closes drawer, clears aria-label, and releases all data-nav-inert markers",
        !afterDesktopResize.open &&
          afterDesktopResize.role === null &&
          afterDesktopResize.ariaModal === null &&
          afterDesktopResize.ariaLabel === null &&
          !afterDesktopResize.navInert &&
          afterDesktopResize.remainingNavInert === 0,
        JSON.stringify(afterDesktopResize)
      );

      // Spanish mode: #mobileLangSelect exposes accessible name "Idioma" and keeps native option names
      await mobilePage.setViewportSize({ width: 390, height: 844 });
      await mobilePage.evaluate(() => {
        localStorage.setItem("yl-lang", "es");
      });
      await mobilePage.reload({ waitUntil: "networkidle" });
      await mobilePage.waitForFunction(
        () => window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage() === "es"
      );
      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector(".nav-links.open");
      await mobilePage.waitForFunction(
        () =>
          document.querySelector('label[for="mobileLangSelect"]')?.textContent.trim() === "Idioma"
      );

      const esState = await mobilePage.evaluate(() => {
        const nav = document.querySelector("ul.nav-links");
        const sel = document.getElementById("mobileLangSelect");
        const lbl = document.querySelector('label[for="mobileLangSelect"]');
        const options = Array.from(sel.options).map((o) => ({
          value: o.value,
          text: o.textContent.trim(),
          lang: o.getAttribute("lang")
        }));
        return {
          navAriaLabel: nav.getAttribute("aria-label"),
          selectAriaLabel: sel.getAttribute("aria-label"),
          selectTranslate: sel.getAttribute("translate"),
          labelText: lbl ? lbl.textContent.trim() : "",
          options
        };
      });
      const esLangBox = await mobilePage.getByRole("combobox", { name: "Idioma" }).count();
      check(
        "Spanish mode exposes accessible name 'Idioma' on #mobileLangSelect while preserving native option labels",
        esState.selectAriaLabel === null &&
          esState.selectTranslate === "no" &&
          esState.labelText === "Idioma" &&
          esLangBox === 1 &&
          esState.navAriaLabel === "Navegación principal" &&
          esState.options.some(
            (o) => o.value === "en" && o.text === "English" && o.lang === "en"
          ) &&
          esState.options.some((o) => o.value === "es" && o.text === "Español" && o.lang === "es"),
        JSON.stringify({ esState, esLangBox })
      );

      if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
        await waitForFontsReady(mobilePage);
        await waitForAnimationFrames(mobilePage, 3);
        await mobilePage.screenshot({ path: "/tmp/a11y-mobile-drawer-es.png" });
      }
    } finally {
      await mobileCtx.close();
    }

    /* 12. Shared --focus-ring-shadow contrast & forced-colors outline on gift card fields and search variant chips (WCAG 2.4.7 / 1.4.11) */
    console.log(
      "\n[12] Shared focus-ring contrast on gift card fields & search variant chips (dark + light)"
    );
    async function measureSharedFocusRing(targetPage, selector) {
      return targetPage.evaluate(async (sel) => {
        const el = document.querySelector(sel);
        if (!el) return { found: false };
        // Wait a frame so newly-triggered CSS transitions register in getAnimations(), then settle them.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {})));

        function parseRgba(str) {
          if (!str) return null;
          const m = str.match(
            /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i
          );
          if (!m) return null;
          return {
            r: parseFloat(m[1]),
            g: parseFloat(m[2]),
            b: parseFloat(m[3]),
            a: m[4] === undefined ? 1 : parseFloat(m[4])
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
          return (
            parseRgba(getComputedStyle(document.body).backgroundColor) || {
              r: 23,
              g: 19,
              b: 15,
              a: 1
            }
          );
        }

        const style = getComputedStyle(el);
        const outlineColor = parseRgba(style.outlineColor);
        const shadowColors = (style.boxShadow || "").match(/rgba?\([^)]+\)/gi) || [];
        const parsedShadows = shadowColors.map(parseRgba).filter(Boolean);
        const surfaceBg = findSurfaceBg(el);
        const outerRingRaw =
          parsedShadows.length > 0 ? parsedShadows[parsedShadows.length - 1] : null;
        const outerRing = outerRingRaw ? compositeOver(outerRingRaw, surfaceBg) : null;
        const ringContrast = outerRing ? contrastRatio(outerRing, surfaceBg) : 0;

        const elBgRaw = parseRgba(style.backgroundColor);
        const elBg = elBgRaw ? compositeOver(elBgRaw, surfaceBg) : surfaceBg;
        const elFgRaw = parseRgba(style.color);
        const elFg = elFgRaw ? compositeOver(elFgRaw, elBg) : null;
        const textContrast = elFg ? contrastRatio(elFg, elBg) : 0;

        return {
          found: true,
          isActive: document.activeElement === el,
          focusVisible: el.matches(":focus-visible"),
          outlineStyle: style.outlineStyle,
          outlineWidth: parseFloat(style.outlineWidth) || 0,
          outlineOffset: parseFloat(style.outlineOffset) || 0,
          outlineTransparent: !!(outlineColor && outlineColor.a === 0),
          shadowCount: parsedShadows.length,
          boxShadow: style.boxShadow,
          ringContrast: Number(ringContrast.toFixed(2)),
          textContrast: Number(textContrast.toFixed(2))
        };
      }, selector);
    }

    const focusThemes = ["dark", "light"];
    const giftFieldSelectors = [
      "#giftRecipientEmail",
      "#giftSenderName",
      "#giftMessage",
      "#giftDeliverOn"
    ];

    for (const theme of focusThemes) {
      const themeCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const themePage = await themeCtx.newPage();
      try {
        await themePage.addInitScript((t) => {
          localStorage.setItem("yl-theme", t);
        }, theme);

        // 12a. Gift card PDP fields
        const giftCardPdpPath = pdpTargets.find((t) => t.path.includes("gift-card")).path;
        await themePage.goto(`${baseUrl}${giftCardPdpPath}`, {
          waitUntil: "networkidle"
        });
        await themePage.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
        }, theme);

        for (const sel of giftFieldSelectors) {
          await themePage.evaluate((s) => {
            const el = document.querySelector(s);
            if (el) {
              el.scrollIntoView({ behavior: "instant", block: "center" });
              el.focus();
            }
          }, sel);
          await themePage.keyboard.press("Shift+Tab");
          await themePage.keyboard.press("Tab");

          const ring = await measureSharedFocusRing(themePage, sel);
          check(
            `Gift card PDP (${theme}): ${sel} uses transparent outline & >= 3.0:1 focus ring`,
            ring.found &&
              ring.isActive &&
              ring.focusVisible &&
              ring.outlineStyle !== "none" &&
              ring.outlineWidth >= 2 &&
              ring.outlineTransparent &&
              ring.shadowCount >= 2 &&
              ring.ringContrast >= 3.0,
            JSON.stringify(ring)
          );
          if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1" && sel === "#giftRecipientEmail") {
            await themePage.screenshot({ path: `/tmp/a11y-gift-pdp-focus-${theme}.png` });
          }
        }

        // 12b. Shop #giftCardModal fields
        await themePage.goto(`${baseUrl}/shop.html#gift-cards`, { waitUntil: "networkidle" });
        await themePage.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
        }, theme);
        await themePage.waitForSelector("#giftCardModal[open]");
        await themePage.waitForSelector("#giftCardModal #giftRecipientEmail", {
          state: "visible"
        });

        for (const sel of giftFieldSelectors) {
          const modalSel = `#giftCardModal ${sel}`;
          await themePage.evaluate((s) => {
            const el = document.querySelector(s);
            if (el) {
              el.scrollIntoView({ behavior: "instant", block: "center" });
              el.focus();
            }
          }, modalSel);
          await themePage.keyboard.press("Shift+Tab");
          await themePage.keyboard.press("Tab");

          const ring = await measureSharedFocusRing(themePage, modalSel);
          check(
            `#giftCardModal (${theme}): ${sel} uses transparent outline & >= 3.0:1 focus ring`,
            ring.found &&
              ring.isActive &&
              ring.focusVisible &&
              ring.outlineStyle !== "none" &&
              ring.outlineWidth >= 2 &&
              ring.outlineTransparent &&
              ring.shadowCount >= 2 &&
              ring.ringContrast >= 3.0,
            JSON.stringify(ring)
          );
          if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1" && sel === "#giftRecipientEmail") {
            await themePage.screenshot({ path: `/tmp/a11y-gift-modal-focus-${theme}.png` });
          }
        }
        await themePage.keyboard.press("Escape");
        await themePage.waitForFunction(() => !document.querySelector("#giftCardModal[open]"));

        // 12c. #global-search-modal .search-variant-chip (unselected and aria-checked="true")
        await themePage.keyboard.press(`${modifier}+k`);
        await themePage.waitForSelector("#global-search-modal[open]");
        await themePage.fill("#globalSearchInput", "salve");
        await themePage.waitForSelector("#global-search-modal .search-variant-trigger", {
          state: "visible"
        });
        await themePage.click("#global-search-modal .search-variant-trigger");
        await themePage.waitForSelector(
          "#global-search-modal .search-variant-chip:not([disabled]):not(.is-sold-out)",
          { state: "visible" }
        );

        const chipSel =
          "#global-search-modal .search-variant-chip:not([disabled]):not(.is-sold-out)";
        // Trigger keyboard focus-visible on the first enabled variant chip
        await themePage.evaluate((s) => {
          const chip = document.querySelector(s);
          if (chip) {
            chip.setAttribute("tabindex", "0");
            chip.focus();
          }
        }, chipSel);
        await themePage.keyboard.press("Shift+Tab");
        await themePage.keyboard.press("Tab");
        await themePage.evaluate((s) => {
          const chip = document.querySelector(s);
          if (chip && document.activeElement !== chip) chip.focus();
        }, chipSel);
        // ArrowRight/ArrowLeft keeps keyboard modality active inside the radiogroup
        await themePage.keyboard.press("ArrowRight");
        await themePage.keyboard.press("ArrowLeft");

        const unselectedChipRing = await measureSharedFocusRing(themePage, chipSel);
        check(
          `#global-search-modal (${theme}): unselected .search-variant-chip uses transparent outline & >= 3.0:1 focus ring`,
          unselectedChipRing.found &&
            unselectedChipRing.isActive &&
            unselectedChipRing.focusVisible &&
            unselectedChipRing.outlineStyle !== "none" &&
            unselectedChipRing.outlineWidth >= 2 &&
            unselectedChipRing.outlineTransparent &&
            unselectedChipRing.shadowCount >= 2 &&
            unselectedChipRing.ringContrast >= 3.0,
          JSON.stringify(unselectedChipRing)
        );
        if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
          await themePage.screenshot({ path: `/tmp/a11y-search-variant-chip-${theme}.png` });
        }

        // Verify aria-checked="true" selected chip preserves high-contrast --ink on --whiskey + focus ring
        await themePage.evaluate((s) => {
          const chip = document.querySelector(s);
          if (chip) chip.setAttribute("aria-checked", "true");
        }, chipSel);
        const selectedChipRing = await measureSharedFocusRing(themePage, chipSel);
        check(
          `#global-search-modal (${theme}): focused selected .search-variant-chip[aria-checked="true"] preserves >= 4.5:1 text & >= 3.0:1 focus ring`,
          selectedChipRing.found &&
            selectedChipRing.isActive &&
            selectedChipRing.focusVisible &&
            selectedChipRing.outlineStyle !== "none" &&
            selectedChipRing.outlineWidth >= 2 &&
            selectedChipRing.outlineTransparent &&
            selectedChipRing.shadowCount >= 2 &&
            selectedChipRing.ringContrast >= 3.0 &&
            selectedChipRing.textContrast >= 4.5,
          JSON.stringify(selectedChipRing)
        );

        // 12d. Homepage discovery category tiles & vibe/scent pills (dark/light + forced-colors)
        await themePage.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
        await themePage.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
        }, theme);

        const homeDiscoverySelectors = [
          { selector: ".home-category-tile", label: ".home-category-tile" },
          { selector: ".home-discovery-pill", label: ".home-discovery-pill" }
        ];

        for (const item of homeDiscoverySelectors) {
          await themePage.evaluate((s) => {
            const el = document.querySelector(s);
            if (el) {
              el.scrollIntoView({ behavior: "instant", block: "center" });
              el.focus();
            }
          }, item.selector);
          await themePage.keyboard.press("Shift+Tab");
          await themePage.keyboard.press("Tab");

          const ring = await measureSharedFocusRing(themePage, item.selector);
          check(
            `Homepage discovery (${theme}): ${item.label} uses transparent 2px outline with offset & >= 3.0:1 focus ring`,
            ring.found &&
              ring.isActive &&
              ring.focusVisible &&
              ring.outlineStyle !== "none" &&
              ring.outlineWidth >= 2 &&
              ring.outlineOffset >= 2 &&
              ring.outlineTransparent &&
              ring.shadowCount >= 2 &&
              ring.ringContrast >= 3.0,
            JSON.stringify(ring)
          );

          await themePage.emulateMedia({ forcedColors: "active" });
          const forcedRing = await measureSharedFocusRing(themePage, item.selector);
          await themePage.emulateMedia({ forcedColors: "none" });
          check(
            `Homepage discovery (${theme}, forced-colors): ${item.label} preserves visible system 2px outline with offset`,
            forcedRing.found &&
              forcedRing.isActive &&
              forcedRing.focusVisible &&
              forcedRing.outlineStyle !== "none" &&
              forcedRing.outlineWidth >= 2 &&
              forcedRing.outlineOffset >= 2 &&
              !forcedRing.outlineTransparent,
            JSON.stringify(forcedRing)
          );
        }
      } finally {
        await themeCtx.close();
      }
    }

    {
      /* 13. Focus-visible ring clipping regression suite across 4 containers (dark & light) */
      console.log(
        "\n[13] Focus-visible ring clipping across 4 containers (768x1024, 1024x900, 1280x800, dark/light)"
      );

      async function openThemedContext(width, height, theme) {
        const ctx = await browser.newContext({ viewport: { width, height } });
        await ctx.addInitScript((t) => {
          try {
            window.localStorage.setItem("yl-theme", t);
            window.localStorage.setItem("yl-lang", "en");
          } catch {
            // ignore storage errors
          }
          if (document.documentElement) {
            document.documentElement.setAttribute("data-theme", t);
          }
        }, theme);
        return ctx;
      }

      const focusThemes = ["dark", "light"];

      // 13a. Announcement bar link focus ring at 768x1024 and 1024x900 (dark & light)
      for (const vp of [
        { name: "768x1024", width: 768, height: 1024 },
        { name: "1024x900", width: 1024, height: 900 }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(vp.width, vp.height, theme);
          const p = await ctx.newPage();
          try {
            await p.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
            await p.waitForSelector(".announcement-bar a", { state: "visible" });
            await p.evaluate(() => {
              const skip = document.querySelector(".skip-link");
              if (skip) skip.focus();
            });
            let reachedAnnouncement = false;
            for (let step = 0; step < 5; step++) {
              await p.keyboard.press("Tab");
              reachedAnnouncement = await p.evaluate(() =>
                Boolean(
                  document.activeElement && document.activeElement.matches(".announcement-bar a")
                )
              );
              if (reachedAnnouncement) break;
            }
            const annRing = await p.evaluate(() => {
              const el = document.activeElement;
              const bar = el ? el.closest(".announcement-bar") : null;
              if (!el || !bar || !el.matches(".announcement-bar a")) return { found: false };
              const style = getComputedStyle(el);
              const barStyle = getComputedStyle(bar);
              const outlineWidth = parseFloat(style.outlineWidth) || 0;
              const outlineOffset = parseFloat(style.outlineOffset) || 0;
              const outwardReach = outlineOffset + outlineWidth;
              const elRect = el.getBoundingClientRect();
              const barRect = bar.getBoundingClientRect();
              const clipTop = Math.max(0, barRect.top + (parseFloat(barStyle.borderTopWidth) || 0));
              const clipBottom = barRect.bottom - (parseFloat(barStyle.borderBottomWidth) || 0);
              const outTop = elRect.top - outwardReach;
              const outBottom = elRect.bottom + outwardReach;
              return {
                found: true,
                focusVisible: el.matches(":focus-visible"),
                outlineStyle: style.outlineStyle,
                outlineWidth,
                outlineOffset,
                outlineMatchesColor: style.outlineColor === style.color,
                height: Math.round(elRect.height * 10) / 10,
                topClipPx: Math.max(0, Math.round((clipTop - outTop) * 10) / 10),
                bottomClipPx: Math.max(0, Math.round((outBottom - clipBottom) * 10) / 10),
                outTop: Math.round(outTop * 10) / 10,
                clipTop: Math.round(clipTop * 10) / 10
              };
            });
            check(
              `Announcement bar (${vp.name} ${theme}): link has unclipped inset focus ring and >=44px height`,
              reachedAnnouncement &&
                annRing.found &&
                annRing.focusVisible &&
                annRing.outlineStyle !== "none" &&
                annRing.outlineWidth >= 2 &&
                annRing.outlineOffset === -3 &&
                annRing.outlineMatchesColor &&
                annRing.height >= 44 &&
                annRing.topClipPx === 0 &&
                annRing.bottomClipPx === 0,
              JSON.stringify(annRing)
            );
            if (
              process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
              vp.name === "768x1024" &&
              theme === "dark"
            ) {
              await p.screenshot({ path: "/tmp/a11y-focus-announcement-768-dark.png" });
            }
          } finally {
            await ctx.close();
          }
        }
      }

      // 13b. Global Search results wrapper at 768x1024 and 1280x800 (dark & light)
      for (const vp of [
        { name: "768x1024", width: 768, height: 1024 },
        { name: "1280x800", width: 1280, height: 800 }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(vp.width, vp.height, theme);
          const p = await ctx.newPage();
          try {
            await p.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
            await p.waitForFunction(() => !!window.YL_A11y);
            await p.keyboard.press(`${modifier}+k`);
            await p.waitForSelector("#global-search-modal[open]");
            await p.fill("#globalSearchInput", "a");
            await p.waitForSelector("#globalSearchResultsWrapper a.search-item-main", {
              state: "visible"
            });
            await waitForAnimationFrames(p, 2);

            const overflowInfo = await p.evaluate(() => {
              const w = document.getElementById("globalSearchResultsWrapper");
              const count = w ? w.querySelectorAll("a.search-item-main").length : 0;
              return {
                count,
                scrollHeight: w ? w.scrollHeight : 0,
                clientHeight: w ? w.clientHeight : 0
              };
            });

            const clippedRows = [];
            let measuredRows = 0;
            let scrolledPastTop = false;
            for (let step = 0; step < 30; step++) {
              await p.keyboard.press("Tab");
              const rowState = await p.evaluate(() => {
                const el = document.activeElement;
                const wrapper = document.getElementById("globalSearchResultsWrapper");
                if (!el || !wrapper || !wrapper.contains(el)) {
                  return { inWrapper: false };
                }
                if (!el.matches("a.search-item-main")) {
                  return { inWrapper: true, isMainRow: false };
                }
                const style = getComputedStyle(el);
                const wStyle = getComputedStyle(wrapper);
                const outlineWidth = parseFloat(style.outlineWidth) || 0;
                const outlineOffset = parseFloat(style.outlineOffset) || 0;
                const outwardReach = outlineOffset + outlineWidth;
                const elRect = el.getBoundingClientRect();
                const wRect = wrapper.getBoundingClientRect();
                const clipTop = wRect.top + (parseFloat(wStyle.borderTopWidth) || 0);
                const clipBottom = wRect.bottom - (parseFloat(wStyle.borderBottomWidth) || 0);
                const outTop = elRect.top - outwardReach;
                const outBottom = elRect.bottom + outwardReach;
                return {
                  inWrapper: true,
                  isMainRow: true,
                  focusVisible: el.matches(":focus-visible"),
                  scrollTop: wrapper.scrollTop,
                  topClipPx: Math.max(0, Math.round((clipTop - outTop) * 10) / 10),
                  bottomClipPx: Math.max(0, Math.round((outBottom - clipBottom) * 10) / 10),
                  text: (el.textContent || "").trim().slice(0, 40)
                };
              });
              if (rowState.inWrapper && rowState.isMainRow) {
                measuredRows++;
                if (rowState.scrollTop > 0) scrolledPastTop = true;
                if (
                  !rowState.focusVisible ||
                  rowState.bottomClipPx > 0.5 ||
                  rowState.topClipPx > 0.5
                ) {
                  clippedRows.push(rowState);
                }
                if (
                  process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
                  vp.name === "1280x800" &&
                  theme === "dark" &&
                  scrolledPastTop &&
                  measuredRows === 8
                ) {
                  await p.screenshot({ path: "/tmp/a11y-focus-global-search-1280-dark.png" });
                }
                if (scrolledPastTop && measuredRows >= 10) break;
              }
            }
            check(
              `Global Search (${vp.name} ${theme}): a.search-item-main focus rings have 0px bottom/top clipping`,
              overflowInfo.scrollHeight > overflowInfo.clientHeight &&
                measuredRows >= 4 &&
                scrolledPastTop &&
                clippedRows.length === 0,
              JSON.stringify({ overflowInfo, measuredRows, scrolledPastTop, clippedRows })
            );
          } finally {
            await ctx.close();
          }
        }
      }

      // 13c. Orders damage-claim drawer body at 768x1024, 1024x900, 1280x800, and 1440x900 (dark & light)
      const mockOrdersForFocus = {
        orders: [
          {
            sessionId: "cs_test_focus_claim",
            placedAt: 1757400000,
            amountTotalCents: 6800,
            currency: "usd",
            status: "shipped",
            trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
            items: [
              {
                name: "Sleep Salve (2 oz)",
                quantity: 2,
                unitCents: 1800,
                productId: "sleep-salve",
                variant: "2 oz",
                kind: "product",
                reorderable: true
              },
              {
                name: "Backroad Bath Soak (8 oz)",
                quantity: 1,
                unitCents: 1600,
                productId: "backroad-soak",
                variant: "8 oz",
                kind: "product",
                reorderable: true
              }
            ]
          }
        ],
        loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
        claims: [],
        sessionToken: "v1.mock-orders-session-token.sig",
        claimToken: "v1.mock-claim-session-token.sig"
      };

      for (const vp of [
        { name: "768x1024", width: 768, height: 1024 },
        { name: "1024x900", width: 1024, height: 900 },
        { name: "1280x800", width: 1280, height: 800 },
        { name: "1440x900", width: 1440, height: 900 }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(vp.width, vp.height, theme);
          const p = await ctx.newPage();
          await p.route("**/*", (route) => {
            const url = route.request().url();
            if (url === `${baseUrl}/sw.js`) return route.abort("blockedbyclient");
            if (url.startsWith(`${baseUrl}/api/orders`)) {
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                headers: { "Cache-Control": "no-store" },
                body: JSON.stringify(mockOrdersForFocus)
              });
            }
            if (url.startsWith(`${baseUrl}/api/`)) {
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ ok: true })
              });
            }
            if (url.startsWith(baseUrl) || url.startsWith("data:") || url.startsWith("blob:")) {
              return route.continue();
            }
            return route.abort("blockedbyclient");
          });
          try {
            await p.goto(`${baseUrl}/orders.html?token=tok_focus_claim_test`, {
              waitUntil: "networkidle"
            });
            await p.waitForSelector(".orders-claim-btn", { state: "visible" });
            await p.click(".orders-claim-btn");
            await p.waitForSelector("#ordersClaimDialog[open]");
            await waitForAnimationFrames(p, 2);

            const measuredControls = {};
            for (let step = 0; step < 30; step++) {
              await p.keyboard.press("Tab");
              const ctrlState = await p.evaluate(() => {
                const el = document.activeElement;
                const body = document.querySelector("#ordersClaimDialog .orders-claim-body");
                if (!el || !body || !body.contains(el)) return { inBody: false };
                let key = null;
                if (el.id === "ordersClaimNotes") key = "ordersClaimNotes";
                else if (el.id === "ordersClaimPhotos") key = "ordersClaimPhotos";
                else if (el.id === "ordersClaimSubmitBtn") key = "ordersClaimSubmitBtn";
                else if (
                  el.tagName === "BUTTON" &&
                  (el.id === "ordersClaimCancelBtn" ||
                    el.classList.contains("orders-claim-cancel") ||
                    /cancel/i.test(el.textContent || ""))
                ) {
                  key = "ordersClaimCancel";
                }
                if (!key) return { inBody: true, key: null };
                const style = getComputedStyle(el);
                const bStyle = getComputedStyle(body);
                const outlineWidth = parseFloat(style.outlineWidth) || 0;
                const outlineOffset = parseFloat(style.outlineOffset) || 0;
                const outwardReach = outlineOffset + outlineWidth;
                const elRect = el.getBoundingClientRect();
                const bRect = body.getBoundingClientRect();
                const clipTop = bRect.top + (parseFloat(bStyle.borderTopWidth) || 0);
                const clipBottom = bRect.bottom - (parseFloat(bStyle.borderBottomWidth) || 0);
                const outTop = elRect.top - outwardReach;
                const outBottom = elRect.bottom + outwardReach;
                return {
                  inBody: true,
                  key,
                  focusVisible: el.matches(":focus-visible"),
                  outlineStyle: style.outlineStyle,
                  topClipPx: Math.max(0, Math.round((clipTop - outTop) * 10) / 10),
                  bottomClipPx: Math.max(0, Math.round((outBottom - clipBottom) * 10) / 10),
                  scrollTop: body.scrollTop
                };
              });
              if (ctrlState.inBody && ctrlState.key && !measuredControls[ctrlState.key]) {
                measuredControls[ctrlState.key] = ctrlState;
                if (
                  process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
                  vp.name === "1280x800" &&
                  theme === "dark" &&
                  ctrlState.key === "ordersClaimSubmitBtn"
                ) {
                  await p.screenshot({ path: "/tmp/a11y-focus-orders-claim-1280-dark.png" });
                }
                if (
                  process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
                  vp.name === "1440x900" &&
                  ctrlState.key === "ordersClaimNotes"
                ) {
                  await p.screenshot({
                    path: `/tmp/a11y-focus-orders-claim-notes-1440-${theme}.png`
                  });
                }
              }
              if (
                measuredControls.ordersClaimNotes &&
                measuredControls.ordersClaimPhotos &&
                measuredControls.ordersClaimSubmitBtn &&
                measuredControls.ordersClaimCancel
              ) {
                break;
              }
            }
            const requiredKeys = [
              "ordersClaimNotes",
              "ordersClaimPhotos",
              "ordersClaimSubmitBtn",
              "ordersClaimCancel"
            ];
            const allUnclipped = requiredKeys.every((k) => {
              const c = measuredControls[k];
              return (
                c &&
                c.focusVisible &&
                c.outlineStyle !== "none" &&
                c.bottomClipPx <= 0.5 &&
                c.topClipPx <= 0.5
              );
            });
            check(
              `Orders claim drawer (${vp.name} ${theme}): #ordersClaimNotes, #ordersClaimPhotos, #ordersClaimSubmitBtn, and Cancel have 0px bottom/top focus clipping`,
              allUnclipped,
              JSON.stringify(measuredControls)
            );
          } finally {
            await ctx.close();
          }
        }
      }

      // 13d. Cart upsell list 3rd card horizontal focus scroll at 768x1024 and 1280x800 (dark & light)
      for (const vp of [
        { name: "768x1024", width: 768, height: 1024 },
        { name: "1280x800", width: 1280, height: 800 }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(vp.width, vp.height, theme);
          const p = await ctx.newPage();
          try {
            await p.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
            await p.waitForFunction(() => !!window.YLCart);
            await p.evaluate(() => {
              window.YLCart.add({
                id: "sleep-salve",
                name: "Sleep Salve",
                price: 18,
                variant: "2 oz",
                qty: 1
              });
              window.YLCart.open();
            });
            await p.waitForSelector(".yl-cart-upsell-list .yl-cart-upsell-item", {
              state: "visible"
            });
            await waitForAnimationFrames(p, 2);

            // Focus the first upsell item, then Tab forward to the 3rd upsell item
            await p.evaluate(() => {
              const first = document.querySelector(".yl-cart-upsell-list .yl-cart-upsell-item");
              if (first) first.focus();
            });
            let reachedThird = false;
            for (let step = 0; step < 15; step++) {
              await p.keyboard.press("Tab");
              reachedThird = await p.evaluate(() => {
                const items = document.querySelectorAll(
                  ".yl-cart-upsell-list .yl-cart-upsell-item"
                );
                return items.length >= 3 && document.activeElement === items[2];
              });
              if (reachedThird) break;
            }
            await waitForAnimationFrames(p, 2);

            const upsellRing = await p.evaluate(() => {
              const list = document.querySelector(".yl-cart-upsell-list");
              const items = list ? list.querySelectorAll(".yl-cart-upsell-item") : [];
              const el = items[2];
              if (!list || !el) return { found: false, count: items.length };
              const style = getComputedStyle(el);
              const listStyle = getComputedStyle(list);
              const outlineWidth = parseFloat(style.outlineWidth) || 0;
              const outlineOffset = parseFloat(style.outlineOffset) || 0;
              const outwardReach = outlineOffset + outlineWidth;
              const elRect = el.getBoundingClientRect();
              const listRect = list.getBoundingClientRect();
              const clipLeft = listRect.left + (parseFloat(listStyle.borderLeftWidth) || 0);
              const clipRight = listRect.right - (parseFloat(listStyle.borderRightWidth) || 0);
              const outLeft = elRect.left - outwardReach;
              const outRight = elRect.right + outwardReach;
              return {
                found: true,
                count: items.length,
                isActive: document.activeElement === el,
                focusVisible: el.matches(":focus-visible"),
                outlineStyle: style.outlineStyle,
                scrollLeft: Math.round(list.scrollLeft * 10) / 10,
                scrollWidth: list.scrollWidth,
                clientWidth: list.clientWidth,
                rightClipPx: Math.max(0, Math.round((outRight - clipRight) * 10) / 10),
                leftClipPx: Math.max(0, Math.round((clipLeft - outLeft) * 10) / 10)
              };
            });
            check(
              `Cart upsell list (${vp.name} ${theme}): Tab to 3rd card scrolls scrollLeft > 0 with 0px right-edge clipping`,
              reachedThird &&
                upsellRing.found &&
                upsellRing.isActive &&
                upsellRing.focusVisible &&
                upsellRing.outlineStyle !== "none" &&
                upsellRing.scrollLeft > 0 &&
                upsellRing.rightClipPx === 0 &&
                upsellRing.leftClipPx === 0,
              JSON.stringify(upsellRing)
            );
            if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1" && vp.name === "1280x800") {
              await p.screenshot({
                path: `/tmp/a11y-focus-cart-upsell-1280-${theme}.png`
              });
            }
          } finally {
            await ctx.close();
          }
        }
      }

      // 13e. Product Comparison modal final ACTION row focus clipping at 1440x900 (dark & light)
      for (const theme of focusThemes) {
        const ctx = await openThemedContext(1440, 900, theme);
        const p = await ctx.newPage();
        try {
          await p.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
          await p.waitForFunction(
            () => document.querySelectorAll("#shopGrid .card-compare-btn").length >= 3,
            null,
            { timeout: 15000 }
          );
          await p.evaluate(() => {
            const cards = Array.from(document.querySelectorAll("#shopGrid .card[data-id]")).filter(
              (c) => !!c.querySelector(".card-compare-btn")
            );
            const withVariant = cards.filter((c) => !!c.querySelector(".card-variant-select"));
            const withoutVariant = cards.filter((c) => !c.querySelector(".card-variant-select"));
            const ordered = [...withVariant, ...withoutVariant].slice(0, 3);
            for (const card of ordered) {
              card.querySelector(".card-compare-btn").click();
            }
          });
          await p.waitForSelector(".yl-compare-open-btn", { state: "visible", timeout: 10000 });
          await p.click(".yl-compare-open-btn");
          await p.waitForSelector("#ylCompareModal[open] .yl-compare-actions", {
            state: "visible",
            timeout: 10000
          });
          await p.waitForFunction(
            () => {
              const actions = document.querySelectorAll(
                "#ylCompareModalBody tbody tr:last-child .yl-compare-actions a, #ylCompareModalBody tbody tr:last-child .yl-compare-actions button"
              );
              const modal = document.getElementById("ylCompareModal");
              const animating =
                modal &&
                typeof modal.getAnimations === "function" &&
                modal.getAnimations({ subtree: true }).some((a) => a.playState === "running");
              return actions.length > 0 && !animating;
            },
            { timeout: 5000 }
          );

          const actionCount = await p.evaluate(
            () =>
              document.querySelectorAll(
                "#ylCompareModalBody tbody tr:last-child .yl-compare-actions a, #ylCompareModalBody tbody tr:last-child .yl-compare-actions button"
              ).length
          );

          const measuredActions = [];
          const seenIndexes = new Set();
          for (let step = 0; step < 60; step++) {
            await p.keyboard.press("Tab");
            const actionState = await p.evaluate(() => {
              const el = document.activeElement;
              const body = document.getElementById("ylCompareModalBody");
              if (!el || !body || !body.contains(el)) return { inActionRow: false };
              const actionEls = Array.from(
                body.querySelectorAll(
                  "tbody tr:last-child .yl-compare-actions a, tbody tr:last-child .yl-compare-actions button"
                )
              );
              const idx = actionEls.indexOf(el);
              if (idx === -1) return { inActionRow: false };
              const style = getComputedStyle(el);
              const bStyle = getComputedStyle(body);
              const outlineWidth = parseFloat(style.outlineWidth) || 0;
              const outlineOffset = parseFloat(style.outlineOffset) || 0;
              const outwardReach = outlineOffset + outlineWidth;
              const elRect = el.getBoundingClientRect();
              const bRect = body.getBoundingClientRect();
              const clipTop = bRect.top + (parseFloat(bStyle.borderTopWidth) || 0);
              const clipBottom = bRect.bottom - (parseFloat(bStyle.borderBottomWidth) || 0);
              const outTop = elRect.top - outwardReach;
              const outBottom = elRect.bottom + outwardReach;
              return {
                inActionRow: true,
                idx,
                text: (el.textContent || "").trim(),
                focusVisible: el.matches(":focus-visible"),
                outlineStyle: style.outlineStyle,
                topClipPx: Math.max(0, Math.round((clipTop - outTop) * 10) / 10),
                bottomClipPx: Math.max(0, Math.round((outBottom - clipBottom) * 10) / 10),
                scrollTop: Math.round(body.scrollTop * 10) / 10
              };
            });
            if (actionState.inActionRow && !seenIndexes.has(actionState.idx)) {
              seenIndexes.add(actionState.idx);
              measuredActions.push(actionState);
              if (
                process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
                seenIndexes.size === actionCount
              ) {
                await p.screenshot({
                  path: `/tmp/a11y-focus-compare-modal-1440-${theme}.png`
                });
              }
              if (seenIndexes.size >= actionCount) break;
            }
          }

          const allActionsUnclipped =
            actionCount >= 2 &&
            measuredActions.length === actionCount &&
            measuredActions.every(
              (a) =>
                a.focusVisible &&
                a.outlineStyle !== "none" &&
                a.bottomClipPx <= 0.5 &&
                a.topClipPx <= 0.5
            );
          check(
            `Compare modal (1440x900 ${theme}): final ACTION row buttons have 0px bottom/top focus clipping`,
            allActionsUnclipped,
            JSON.stringify({ actionCount, measuredActions })
          );
        } finally {
          await ctx.close();
        }
      }

      /* 14. WCAG 2.2 SC 1.4.11 non-text contrast across events, gift card, and wishlist controls */
      console.log(
        "\n[14] WCAG 2.2 SC 1.4.11 control contrast (.event-share-btn, .carousel-pause, .pdp-layout-gc .preset-btn.active, .wish-btn)"
      );

      const contrastEventsFixture = {
        upcoming: [
          {
            id: "a11y-upcoming-2099-05-01",
            date: "2099-05-01",
            dateLabel: "May 1, 2099 · Saturday, 11am–4pm",
            name: "Nightshade Makers Market",
            type: "Alt Market",
            location: "Landrum, SC",
            zip: "29356",
            venue: "Railroad Depot",
            address: "211 N Trade Ave",
            note: "Small-batch apothecary goods."
          }
        ],
        past: [
          {
            id: "a11y-past-2025-10-18",
            date: "2025-10-18",
            dateLabel: "October 18, 2025 · Saturday, 11am–5pm",
            name: "Autumn Oddities Market",
            type: "Alt Market",
            location: "Greenville, SC",
            zip: "29601",
            venue: "Judson Mill",
            address: "701 Easley Bridge Rd",
            note: "Fall pop-up."
          },
          {
            id: "a11y-past-2025-11-08",
            date: "2025-11-08",
            dateLabel: "November 8, 2025 · Saturday, 12pm–6pm",
            name: "Winter Night Bazaar",
            type: "Alt Market",
            location: "Asheville, NC",
            zip: "28801",
            venue: "Foundy Street",
            address: "37 Foundy St",
            note: "Holiday market."
          }
        ]
      };

      async function measureControlContrast(targetPage, selector) {
        return targetPage.evaluate((sel) => {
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

          const el = document.querySelector(sel);
          if (!el) return { found: false };
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const surfaceBg = findSurfaceBg(el);
          const borderRaw = parseRgba(cs.borderTopColor);
          const bgRaw = parseRgba(cs.backgroundColor);
          const elBg = bgRaw && surfaceBg ? compositeOver(bgRaw, surfaceBg) : surfaceBg;
          const borderOverSurface =
            borderRaw && surfaceBg ? compositeOver(borderRaw, surfaceBg) : null;
          const borderOverSelf = borderRaw && elBg ? compositeOver(borderRaw, elBg) : null;
          const fgRaw = parseRgba(cs.color);
          const fg = fgRaw && elBg ? compositeOver(fgRaw, elBg) : null;

          return {
            found: true,
            visible: cs.display !== "none" && rect.width > 0 && rect.height > 0,
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
            borderColor: cs.borderTopColor,
            backgroundColor: cs.backgroundColor,
            color: cs.color,
            borderContrast:
              borderOverSurface && surfaceBg
                ? Number(contrastRatio(borderOverSurface, surfaceBg).toFixed(2))
                : 0,
            borderOverSelfContrast:
              borderOverSelf && elBg ? Number(contrastRatio(borderOverSelf, elBg).toFixed(2)) : 0,
            fillContrast: elBg && surfaceBg ? Number(contrastRatio(elBg, surfaceBg).toFixed(2)) : 0,
            textContrast: fg && elBg ? Number(contrastRatio(fg, elBg).toFixed(2)) : 0
          };
        }, selector);
      }

      // 14a. Events page: .event-share-btn & tablet .carousel-pause (768x1024 & 1440x900, dark & light)
      for (const vp of [
        { name: "768x1024", width: 768, height: 1024, checkPause: true },
        { name: "1440x900", width: 1440, height: 900, checkPause: false }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(vp.width, vp.height, theme);
          const p = await ctx.newPage();
          await p.route("**/*", (route) => {
            const url = route.request().url();
            if (url.includes("/assets/js/events-data.js")) {
              return route.fulfill({
                status: 200,
                contentType: "application/javascript; charset=utf-8",
                body: `window.YL_EVENTS = ${JSON.stringify(contrastEventsFixture)};`
              });
            }
            if (url.includes("/assets/js/events-past-data.js")) {
              return route.fulfill({
                status: 200,
                contentType: "application/javascript; charset=utf-8",
                body: "window.YL_EVENTS_PAST = [];"
              });
            }
            if (url === `${baseUrl}/sw.js`) return route.abort("blockedbyclient");
            if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
            return route.abort("blockedbyclient");
          });
          try {
            await p.goto(`${baseUrl}/events.html`, { waitUntil: "networkidle" });
            await p.waitForSelector("#upcomingEvents .event-share-btn", { state: "visible" });
            const shareM = await measureControlContrast(p, "#upcomingEvents .event-share-btn");
            check(
              `Events (${vp.name} ${theme}): .event-share-btn border contrast >= 3.0:1`,
              shareM.found && shareM.visible && shareM.borderContrast >= 3.0,
              JSON.stringify(shareM)
            );
            if (vp.checkPause) {
              await p.waitForSelector("#pastEvents .carousel-pause", { state: "visible" });
              const pauseM = await measureControlContrast(p, "#pastEvents .carousel-pause");
              check(
                `Events (${vp.name} ${theme}): .carousel-pause border contrast >= 3.0:1 and >= 44px target`,
                pauseM.found &&
                  pauseM.visible &&
                  pauseM.width >= 44 &&
                  pauseM.height >= 44 &&
                  pauseM.borderContrast >= 3.0,
                JSON.stringify(pauseM)
              );
            }
          } finally {
            await ctx.close();
          }
        }
      }

      // 14b. Gift card PDP: .pdp-layout-gc .preset-btn.active & .theme-swatch.active (1280x800, dark & light)
      const gcPdpPath = pdpTargets.find((t) => t.path.includes("gift-card")).path;
      for (const theme of focusThemes) {
        const ctx = await openThemedContext(1280, 800, theme);
        const p = await ctx.newPage();
        await enableLocalOnlyRequestInterception(p);
        try {
          await p.goto(`${baseUrl}${gcPdpPath}`, { waitUntil: "networkidle" });
          await p.waitForSelector(".pdp-layout-gc .preset-btn.active", { state: "visible" });
          const presetM = await measureControlContrast(p, ".pdp-layout-gc .preset-btn.active");
          check(
            `Gift card PDP (1280x800 ${theme}): .pdp-layout-gc .preset-btn.active >= 3.0:1 non-text and >= 4.5:1 text`,
            presetM.found &&
              presetM.visible &&
              presetM.fillContrast >= 3.0 &&
              presetM.borderContrast >= 3.0 &&
              presetM.textContrast >= 4.5,
            JSON.stringify(presetM)
          );
          await p.waitForSelector(".pdp-layout-gc .theme-swatch.active", { state: "visible" });
          const swatchM = await measureControlContrast(p, ".pdp-layout-gc .theme-swatch.active");
          check(
            `Gift card PDP (1280x800 ${theme}): .pdp-layout-gc .theme-swatch.active >= 3.0:1 border and >= 4.5:1 text`,
            swatchM.found &&
              swatchM.visible &&
              swatchM.borderContrast >= 3.0 &&
              swatchM.borderOverSelfContrast >= 3.0 &&
              swatchM.textContrast >= 4.5,
            JSON.stringify(swatchM)
          );
        } finally {
          await ctx.close();
        }
      }

      // 14c. Wishlist heart (.wish-btn & .wish-btn.active) contrast in dark & light modes on /, /shop.html, and PDP
      const relatedPdpPath = pdpTargets.find((t) => !t.path.includes("gift-card")).path;
      for (const wishTarget of [
        { label: "/index.html", path: "/index.html", isCardOverlay: true },
        { label: "/shop.html", path: "/shop.html", isCardOverlay: true },
        { label: relatedPdpPath, path: relatedPdpPath, isCardOverlay: false }
      ]) {
        for (const theme of focusThemes) {
          const ctx = await openThemedContext(1280, 800, theme);
          const p = await ctx.newPage();
          await enableLocalOnlyRequestInterception(p);
          try {
            await p.goto(`${baseUrl}${wishTarget.path}`, { waitUntil: "networkidle" });
            await p.waitForSelector(".wish-btn", { state: "visible" });
            if (theme === "dark") {
              const wishM = await measureControlContrast(p, ".wish-btn");
              check(
                `Wishlist overlay (${wishTarget.label} dark): .wish-btn border contrast >= 3.0:1`,
                wishM.found &&
                  wishM.visible &&
                  wishM.borderContrast >= 3.0 &&
                  wishM.borderOverSelfContrast >= 3.0,
                JSON.stringify(wishM)
              );
            }
            await p.locator(".wish-btn").first().click();
            await p.waitForSelector(".wish-btn.active", { state: "visible" });
            const activeM = await measureControlContrast(p, ".wish-btn.active");
            const activeNonTextOk =
              theme === "dark"
                ? activeM.borderContrast >= 3.0 &&
                  (!wishTarget.isCardOverlay || activeM.borderOverSelfContrast >= 3.0)
                : Math.max(activeM.borderContrast, activeM.fillContrast) >= 3.0;
            check(
              `Wishlist button (${wishTarget.label} ${theme}): .wish-btn.active non-text contrast >= 3.0:1`,
              activeM.found && activeM.visible && activeNonTextOk,
              JSON.stringify(activeM)
            );
          } finally {
            await ctx.close();
          }
        }
      }

      /* 15. Welcome offer focus outlines, pill border contrast, forced-colors & prefers-contrast: more */
      console.log(
        "\n[15] Welcome offer focus outlines & pill border contrast (dark, light, prefers-contrast: more)"
      );

      async function focusForFocusVisible(targetPage, selector) {
        await targetPage.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) {
            if (!el.closest("dialog[open]")) {
              el.scrollIntoView({ behavior: "instant", block: "center" });
            }
            el.focus();
          }
        }, selector);
        await targetPage.keyboard.press("Shift+Tab");
        await targetPage.keyboard.press("Tab");
        const matched = await targetPage.evaluate((sel) => {
          const el = document.querySelector(sel);
          return !!(el && document.activeElement === el && el.matches(":focus-visible"));
        }, selector);
        if (!matched) {
          await targetPage.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) el.focus();
          }, selector);
          await targetPage.keyboard.press("Tab");
          await targetPage.keyboard.press("Shift+Tab");
        }
      }

      async function measureWelcomeOutline(targetPage, selector, surfaceSelector) {
        return targetPage.evaluate(
          async ({ sel, surfSel }) => {
            const el = document.querySelector(sel);
            if (!el) return { found: false };
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {})));

            function parseRgba(str) {
              if (!str) return null;
              const m = str.match(
                /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i
              );
              if (!m) return null;
              return {
                r: parseFloat(m[1]),
                g: parseFloat(m[2]),
                b: parseFloat(m[3]),
                a: m[4] === undefined ? 1 : parseFloat(m[4])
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
              if (surfSel) {
                const surfNode = document.querySelector(surfSel);
                const surfBg = surfNode
                  ? parseRgba(getComputedStyle(surfNode).backgroundColor)
                  : null;
                if (surfBg && surfBg.a >= 0.95) return surfBg;
              }
              let cur = node.parentElement;
              while (cur) {
                const bg = parseRgba(getComputedStyle(cur).backgroundColor);
                if (bg && bg.a >= 0.95) return bg;
                cur = cur.parentElement;
              }
              return parseRgba(getComputedStyle(document.body).backgroundColor);
            }

            const cs = getComputedStyle(el);
            const surfaceBg = findSurfaceBg(el);
            const outlineRaw = parseRgba(cs.outlineColor);
            const outlineColor =
              outlineRaw && surfaceBg ? compositeOver(outlineRaw, surfaceBg) : null;
            const outlineContrast =
              outlineColor && surfaceBg ? contrastRatio(outlineColor, surfaceBg) : 0;

            return {
              found: true,
              isActive: document.activeElement === el,
              focusVisible: el.matches(":focus-visible"),
              outlineStyle: cs.outlineStyle,
              outlineWidth: parseFloat(cs.outlineWidth) || 0,
              outlineOffset: parseFloat(cs.outlineOffset) || 0,
              outlineColor: cs.outlineColor,
              outlineTransparent: !!(outlineRaw && outlineRaw.a === 0),
              outlineContrast: Number(outlineContrast.toFixed(2))
            };
          },
          { sel: selector, surfSel: surfaceSelector || null }
        );
      }

      for (const theme of focusThemes) {
        const ctx = await openThemedContext(1280, 800, theme);
        const p = await ctx.newPage();
        await enableLocalOnlyRequestInterception(p);
        try {
          await p.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
          await p.waitForSelector(".announcement-welcome-btn", { state: "visible" });
          await p.waitForSelector("#yl-welcome-pill", { state: "visible" });

          // 15a. Announcement welcome button :focus-visible outline contrast (>= 3.0:1 over announcement bar)
          await focusForFocusVisible(p, ".announcement-welcome-btn");
          const annOutline = await measureWelcomeOutline(
            p,
            ".announcement-welcome-btn",
            ".announcement-bar"
          );
          check(
            `Welcome bar (${theme}): .announcement-welcome-btn:focus-visible draws 2px solid outline >= 3.0:1 over announcement bar`,
            annOutline.found &&
              annOutline.isActive &&
              annOutline.focusVisible &&
              annOutline.outlineStyle === "solid" &&
              annOutline.outlineWidth === 2 &&
              annOutline.outlineOffset === 2 &&
              !annOutline.outlineTransparent &&
              annOutline.outlineContrast >= 3.0,
            JSON.stringify(annOutline)
          );
          if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1") {
            await p.screenshot({ path: `/tmp/a11y-welcome-bar-focus-${theme}.png` });
          }

          // 15b. Floating welcome pill border contrast (>= 3.0:1 against page surface)
          const pillBorder = await measureControlContrast(p, ".yl-welcome-pill");
          check(
            `Welcome pill (${theme}): .yl-welcome-pill border contrast >= 3.0:1`,
            pillBorder.found && pillBorder.visible && pillBorder.borderContrast >= 3.0,
            JSON.stringify(pillBorder)
          );

          // 15c. Floating welcome pill buttons: transparent forced-colors outline + >= 3.0:1 focus ring
          for (const sel of [".yl-welcome-pill-trigger", ".yl-welcome-pill-dismiss"]) {
            await focusForFocusVisible(p, sel);
            const ring = await measureSharedFocusRing(p, sel);
            check(
              `Welcome pill (${theme}): ${sel}:focus-visible preserves transparent outline & >= 3.0:1 focus ring`,
              ring.found &&
                ring.isActive &&
                ring.focusVisible &&
                ring.outlineStyle === "solid" &&
                ring.outlineWidth >= 2 &&
                ring.outlineTransparent &&
                ring.shadowCount >= 2 &&
                ring.ringContrast >= 3.0,
              JSON.stringify(ring)
            );
            if (
              process.env.CAPTURE_A11Y_SCREENSHOTS === "1" &&
              sel === ".yl-welcome-pill-trigger"
            ) {
              await p.screenshot({ path: `/tmp/a11y-welcome-pill-focus-${theme}.png` });
            }
          }

          // 15d. Open welcome modal (lazy-loads welcome-modal.css after styles.css)
          await p.click(".yl-welcome-pill-trigger");
          await p.waitForSelector("#yl-welcome-modal[open]", { state: "visible" });
          await p.waitForFunction(() =>
            Array.from(document.styleSheets).some((s) =>
              (s.href || "").includes("welcome-modal.css")
            )
          );

          for (const sel of ["#yl-welcome-email", "#yl-welcome-modal-close"]) {
            await focusForFocusVisible(p, sel);
            const ring = await measureSharedFocusRing(p, sel);
            check(
              `Welcome modal (${theme}): ${sel}:focus-visible preserves transparent outline & >= 3.0:1 focus ring`,
              ring.found &&
                ring.isActive &&
                ring.focusVisible &&
                ring.outlineStyle === "solid" &&
                ring.outlineWidth >= 2 &&
                ring.outlineTransparent &&
                ring.shadowCount >= 2 &&
                ring.ringContrast >= 3.0,
              JSON.stringify(ring)
            );
            if (process.env.CAPTURE_A11Y_SCREENSHOTS === "1" && sel === "#yl-welcome-email") {
              await p.screenshot({ path: `/tmp/a11y-welcome-modal-focus-${theme}.png` });
            }
          }

          // 15e. prefers-contrast: more mode — 3px solid var(--focus-ring) wins on all 4 controls
          //      even after welcome-modal.css lazy-loads after styles.css, and announcement button stays >= 3.0:1.
          await p.emulateMedia({ contrast: "more" });
          await waitForAnimationFrames(p, 2);

          for (const sel of ["#yl-welcome-email", "#yl-welcome-modal-close"]) {
            await focusForFocusVisible(p, sel);
            const hcOutline = await measureWelcomeOutline(p, sel);
            check(
              `Welcome modal (${theme}, prefers-contrast: more): ${sel}:focus-visible draws 3px solid outline >= 3.0:1`,
              hcOutline.found &&
                hcOutline.isActive &&
                hcOutline.focusVisible &&
                hcOutline.outlineStyle === "solid" &&
                hcOutline.outlineWidth === 3 &&
                !hcOutline.outlineTransparent &&
                hcOutline.outlineContrast >= 3.0,
              JSON.stringify(hcOutline)
            );
          }

          await p.click("#yl-welcome-modal-close");
          await waitForDialogClose(p, "#yl-welcome-modal", { timeout: 3000 });

          for (const sel of [".yl-welcome-pill-trigger", ".yl-welcome-pill-dismiss"]) {
            await focusForFocusVisible(p, sel);
            const hcOutline = await measureWelcomeOutline(p, sel);
            check(
              `Welcome pill (${theme}, prefers-contrast: more): ${sel}:focus-visible draws 3px solid outline >= 3.0:1`,
              hcOutline.found &&
                hcOutline.isActive &&
                hcOutline.focusVisible &&
                hcOutline.outlineStyle === "solid" &&
                hcOutline.outlineWidth === 3 &&
                !hcOutline.outlineTransparent &&
                hcOutline.outlineContrast >= 3.0,
              JSON.stringify(hcOutline)
            );
          }

          await focusForFocusVisible(p, ".announcement-welcome-btn");
          const hcAnnOutline = await measureWelcomeOutline(
            p,
            ".announcement-welcome-btn",
            ".announcement-bar"
          );
          check(
            `Welcome bar (${theme}, prefers-contrast: more): .announcement-welcome-btn:focus-visible maintains >= 3.0:1 outline`,
            hcAnnOutline.found &&
              hcAnnOutline.isActive &&
              hcAnnOutline.focusVisible &&
              hcAnnOutline.outlineStyle === "solid" &&
              hcAnnOutline.outlineWidth >= 2 &&
              !hcAnnOutline.outlineTransparent &&
              hcAnnOutline.outlineContrast >= 3.0,
            JSON.stringify(hcAnnOutline)
          );
        } finally {
          await ctx.close();
        }
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

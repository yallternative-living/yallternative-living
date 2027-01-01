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
 */

const path = require("path");
const { chromium } = require("playwright");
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
  const browser = await chromium.launch(launchOpts);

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
    await page.click('#filterRow [data-filter="salves"]');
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
                el.scrollIntoView({ block: "center" });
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
        () =>
          document.querySelector('label[for="mobileLangSelect"]')?.textContent.trim() === "Idioma"
      );
      await mobilePage.click(".nav-toggle");
      await mobilePage.waitForSelector(".nav-links.open");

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

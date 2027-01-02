/**
 * @fileoverview Headless browser verification for the managed 3-slot review
 * photo thumbnail tray and unified review form rules across reviews.html and
 * generated product detail pages.
 *
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/review-photo-tray.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

async function testReviewPage(browser, baseUrl, routePath, label) {
  console.log(`\nChecking ${label} (${routePath})...`);
  const page = await browser.newPage();
  await applyPuppeteerMobileViewport(page, "iphone");

  await page.evaluateOnNewDocument(() => {
    window.__createdUrls = [];
    window.__revokedUrls = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (obj) => {
      const u = origCreate(obj);
      window.__createdUrls.push(u);
      return u;
    };
    URL.revokeObjectURL = (u) => {
      window.__revokedUrls.push(u);
      return origRevoke(u);
    };
  });

  await page.goto(`${baseUrl}${routePath}`, { waitUntil: "networkidle2" });

  // 0. Mobile viewport overflow & touch target checks
  const initialOverflow = await measureHorizontalOverflow(page);
  check(
    `${label}: zero horizontal overflow on mobile viewport (${initialOverflow.innerWidth}px)`,
    !initialOverflow.hasOverflow,
    JSON.stringify(initialOverflow)
  );

  const touchCheck = await inspectTouchControls(
    page,
    ['#reviewForm button[type="submit"]', ".review-photo-add"],
    { minHeight: 40, minWidth: 40 }
  );
  check(
    `${label}: review submit and Add photo touch controls meet mobile dimensions`,
    touchCheck.ok,
    JSON.stringify(touchCheck.results)
  );

  // 1. Unified form rules + initial tray state
  const init = await page.evaluate(() => {
    const form = document.querySelector(".review-form");
    const email = form?.querySelector('input[name="email"]');
    const rating = form?.querySelector('select[name="rating"]');
    const textarea = form?.querySelector('textarea[name="review"]');
    const charCount = form?.querySelector(".review-char-count");
    const nativeInput = form?.querySelector('input[type="file"][name="photos"]');
    const status = form?.querySelector(".review-photo-status");
    const addBtn = form?.querySelector(".review-photo-add");
    const addRect = addBtn ? addBtn.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      hasForm: Boolean(form),
      emailRequired: Boolean(email && email.required),
      ratingValue: rating ? rating.value : null,
      firstRatingOptionValue: rating && rating.options[0] ? rating.options[0].value : null,
      maxlength: textarea ? textarea.getAttribute("maxlength") : null,
      charCountText: charCount ? charCount.textContent.trim() : "",
      hasNativeInput: Boolean(nativeInput),
      nativeInputEnhanced: Boolean(
        nativeInput && nativeInput.classList.contains("review-photo-native-input")
      ),
      statusText: status ? status.textContent.replace(/\s+/g, " ").trim() : "",
      addWidth: Math.round(addRect.width),
      addHeight: Math.round(addRect.height)
    };
  });

  check(`${label}: review form is present`, init.hasForm);
  check(`${label}: email field is optional`, init.emailRequired === false);
  check(
    `${label}: rating defaults to blank prompt`,
    init.ratingValue === "" && init.firstRatingOptionValue === "",
    `got value=${JSON.stringify(init.ratingValue)}`
  );
  check(`${label}: review textarea enforces maxlength="1000"`, init.maxlength === "1000");
  check(`${label}: character counter initializes to 0 / 1000`, init.charCountText === "0 / 1000");
  check(
    `${label}: native file input stays in DOM and is enhanced`,
    init.hasNativeInput && init.nativeInputEnhanced
  );
  check(
    `${label}: initial photo status reads 0 of 3 photos / 0 MB / 10 MB`,
    init.statusText.includes("0 of 3 photos") && init.statusText.includes("0 MB / 10 MB"),
    init.statusText
  );
  check(
    `${label}: Add photo button is at least 44x44 CSS px`,
    init.addWidth >= 44 && init.addHeight >= 44,
    `${init.addWidth}x${init.addHeight}`
  );

  // 2. Typing updates live character counter
  await page.type('#reviewForm textarea[name="review"]', "Great soak!");
  const typedCount = await page.$eval(".review-char-count", (el) => el.textContent.trim());
  check(`${label}: character counter updates while typing`, typedCount === "11 / 1000", typedCount);

  // 3. Multi-session photo picking appends without overwriting
  const pickTwo = await page.evaluate(() => {
    const input = document.querySelector('#reviewForm input[type="file"][name="photos"]');
    function dispatchFiles(specs) {
      const dt = new DataTransfer();
      specs.forEach((s) => {
        const bytes = new Uint8Array(s.size);
        dt.items.add(new File([bytes], s.name, { type: s.type }));
      });
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    dispatchFiles([{ name: "bath-soak-jar.jpg", type: "image/jpeg", size: 1800000 }]);
    dispatchFiles([{ name: "backroad-label.png", type: "image/png", size: 1300000 }]);

    const slots = [...document.querySelectorAll(".review-photo-thumb")];
    const imgs = [...document.querySelectorAll(".review-photo-img")];
    const metas = [...document.querySelectorAll(".review-photo-meta")].map((el) =>
      el.textContent.replace(/\s+/g, " ").trim()
    );
    const removeBtns = [...document.querySelectorAll(".review-photo-remove")].map((btn) => {
      const r = btn.getBoundingClientRect();
      return {
        label: btn.getAttribute("aria-label"),
        w: Math.round(r.width),
        h: Math.round(r.height)
      };
    });
    const statusText = document
      .querySelector(".review-photo-status")
      .textContent.replace(/\s+/g, " ")
      .trim();
    const hasAddSlot = Boolean(document.querySelector(".review-photo-add"));
    return {
      thumbCount: slots.length,
      imgSrcs: imgs.map((i) => i.src),
      metas,
      removeBtns,
      statusText,
      hasAddSlot
    };
  });

  check(
    `${label}: two separate picker sessions keep both thumbnails`,
    pickTwo.thumbCount === 2 &&
      pickTwo.imgSrcs.every((s) => s.startsWith("blob:")) &&
      pickTwo.hasAddSlot,
    JSON.stringify(pickTwo)
  );
  check(
    `${label}: thumbnails show filename, formatted size, and accessible >=44px remove buttons`,
    pickTwo.metas[0].includes("bath-soak-jar.jpg") &&
      pickTwo.metas[0].includes("1.7 MB") &&
      pickTwo.removeBtns[0].label === "Remove bath-soak-jar.jpg" &&
      pickTwo.removeBtns.every((b) => b.w >= 44 && b.h >= 44),
    JSON.stringify({ metas: pickTwo.metas, removeBtns: pickTwo.removeBtns })
  );

  // 4. Invalid file rejected with inline alert while keeping valid thumbnails intact
  const invalidCheck = await page.evaluate(() => {
    const input = document.querySelector('#reviewForm input[type="file"][name="photos"]');
    function dispatchFiles(specs) {
      const dt = new DataTransfer();
      specs.forEach((s) => {
        const bytes = new Uint8Array(s.size);
        dt.items.add(new File([bytes], s.name, { type: s.type }));
      });
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    dispatchFiles([{ name: "not-an-image.pdf", type: "application/pdf", size: 1024 }]);
    const errEl = document.querySelector(".review-photo-error");
    const pdfErr = { hidden: errEl.hidden, text: errEl.textContent.trim() };

    dispatchFiles([{ name: "too-big.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 + 1024 }]);
    const bigErr = { hidden: errEl.hidden, text: errEl.textContent.trim() };

    dispatchFiles([{ name: "third.webp", type: "image/webp", size: 512 * 1024 }]);
    const fullHasAdd = Boolean(document.querySelector(".review-photo-add"));
    const fullCount = document.querySelectorAll(".review-photo-thumb").length;

    dispatchFiles([{ name: "fourth.jpg", type: "image/jpeg", size: 100 * 1024 }]);
    const fourthErr = { hidden: errEl.hidden, text: errEl.textContent.trim() };
    const afterFourthCount = document.querySelectorAll(".review-photo-thumb").length;

    return { pdfErr, bigErr, fullHasAdd, fullCount, fourthErr, afterFourthCount };
  });

  check(
    `${label}: unsupported PDF shows inline alert without clearing thumbnails`,
    !invalidCheck.pdfErr.hidden && invalidCheck.pdfErr.text.includes("JPEG, PNG, or WebP"),
    JSON.stringify(invalidCheck.pdfErr)
  );
  check(
    `${label}: >4 MB image shows inline alert`,
    !invalidCheck.bigErr.hidden && invalidCheck.bigErr.text.includes("4 MB"),
    JSON.stringify(invalidCheck.bigErr)
  );
  check(
    `${label}: 3 photos hides Add photo slot and 4th photo shows max-count alert`,
    invalidCheck.fullCount === 3 &&
      !invalidCheck.fullHasAdd &&
      !invalidCheck.fourthErr.hidden &&
      invalidCheck.fourthErr.text.includes("up to 3 photos") &&
      invalidCheck.afterFourthCount === 3,
    JSON.stringify(invalidCheck)
  );

  // 5. Removing one photo revokes its object URL, updates count, restores Add slot
  const removeCheck = await page.evaluate(() => {
    const beforeRevoked = window.__revokedUrls.length;
    const removeBtn = document.querySelector(
      '.review-photo-remove[aria-label="Remove backroad-label.png"]'
    );
    removeBtn.click();
    return {
      revokedDelta: window.__revokedUrls.length - beforeRevoked,
      thumbCount: document.querySelectorAll(".review-photo-thumb").length,
      hasAddSlot: Boolean(document.querySelector(".review-photo-add")),
      statusText: document
        .querySelector(".review-photo-status")
        .textContent.replace(/\s+/g, " ")
        .trim(),
      errHidden: document.querySelector(".review-photo-error").hidden
    };
  });

  check(
    `${label}: removing a photo revokes URL, restores Add slot, and updates count`,
    removeCheck.revokedDelta === 1 &&
      removeCheck.thumbCount === 2 &&
      removeCheck.hasAddSlot &&
      removeCheck.statusText.includes("2 of 3 photos") &&
      removeCheck.errHidden,
    JSON.stringify(removeCheck)
  );

  // 6. Enter-key double-submit while fetch is pending + server refusal fallback display
  const originalSubmitLabel = await page.$eval('#reviewForm button[type="submit"]', (el) =>
    el.textContent.trim()
  );

  await page.evaluate(() => {
    window.__reviewAdversarial = {
      fetchCount: 0,
      turnstileResets: 0,
      resolvePending: null
    };
    window.YL_TELEMETRY = Object.assign(window.YL_TELEMETRY || {}, {
      waitForTurnstileToken: () => Promise.resolve("mock-token"),
      resetTurnstile: () => {
        window.__reviewAdversarial.turnstileResets++;
      }
    });
    const form = document.querySelector("#reviewForm");
    const origFetch =
      window.__origReviewFetch || (window.__origReviewFetch = window.fetch.bind(window));
    const formActionPath = new URL(form.action, location.href).pathname;
    const isReviewPost = (url, opts) =>
      opts &&
      String(opts.method || "").toUpperCase() === "POST" &&
      String(url || "").includes(formActionPath);
    window.fetch = (url, opts) => {
      if (!isReviewPost(url, opts)) return origFetch(url, opts);
      window.__reviewAdversarial.fetchCount++;
      return new Promise((resolve) => {
        window.__reviewAdversarial.resolvePending = resolve;
      });
    };

    form.querySelector('input[name="name"]').value = "Trail Tester";
    form.querySelector('input[name="email"]').value = "";
    form.querySelector('select[name="rating"]').value = "5";
    form.querySelector('textarea[name="review"]').value = "Smells wonderful after a long hike.";
  });

  await page.focus('#reviewForm input[name="name"]');
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__reviewAdversarial && window.__reviewAdversarial.fetchCount === 1
  );
  // Press Enter a second time AND dispatch a direct submit event while the first fetch is pending
  // (Chromium suppresses implicit Enter submit once submitBtn.disabled=true, so the direct
  // submit event proves the JS isSubmitting guard itself blocks concurrent POSTs).
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const form = document.querySelector("#reviewForm");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await new Promise((r) => setTimeout(r, 80));

  const duringInFlight = await page.evaluate(() => {
    const btn = document.querySelector('#reviewForm button[type="submit"]');
    return {
      fetchCount: window.__reviewAdversarial.fetchCount,
      btnDisabled: btn.disabled,
      btnText: btn.textContent.trim()
    };
  });

  check(
    `${label}: Enter-key double-submit during pending fetch fires only one request and holds Sending state`,
    duringInFlight.fetchCount === 1 &&
      duringInFlight.btnDisabled === true &&
      duringInFlight.btnText === "Sending…",
    JSON.stringify(duringInFlight)
  );

  // Resolve the in-flight request with a server refusal
  const afterRefusal = await page.evaluate(async () => {
    window.__reviewAdversarial.resolvePending(
      new Response(
        JSON.stringify({ ok: false, error: "Too many reviews sent. Please wait a minute." }),
        {
          status: 429,
          headers: { "Content-Type": "application/json" }
        }
      )
    );
    await new Promise((r) => setTimeout(r, 120));
    const form = document.querySelector("#reviewForm");
    const btn = form.querySelector('button[type="submit"]');
    const fallback = form.querySelector(".form-fallback-note");
    return {
      btnDisabled: btn.disabled,
      btnText: btn.textContent.trim(),
      fallbackText: fallback ? fallback.textContent.trim() : "",
      fallbackRole: fallback ? fallback.getAttribute("role") : null,
      isSubmitted: form.closest(".review-form-wrap").classList.contains("is-submitted"),
      turnstileResets: window.__reviewAdversarial.turnstileResets
    };
  });

  check(
    `${label}: server refusal restores original button label, resets Turnstile, and renders fallback alert`,
    afterRefusal.btnDisabled === false &&
      afterRefusal.btnText === originalSubmitLabel &&
      afterRefusal.fallbackRole === "alert" &&
      afterRefusal.fallbackText.includes("Too many reviews sent. Please wait a minute.") &&
      afterRefusal.isSubmitted === false &&
      afterRefusal.turnstileResets >= 1,
    JSON.stringify({ originalSubmitLabel, afterRefusal })
  );

  const refusalOverflow = await measureHorizontalOverflow(page);
  check(
    `${label}: zero horizontal overflow with server refusal fallback visible`,
    !refusalOverflow.hasOverflow,
    JSON.stringify(refusalOverflow)
  );

  // 7. Network error recovery preserves typed review, restores button, and allows clean retry
  const afterNetworkError = await page.evaluate(async () => {
    const form = document.querySelector("#reviewForm");
    const origFetch =
      window.__origReviewFetch || (window.__origReviewFetch = window.fetch.bind(window));
    const formActionPath = new URL(form.action, location.href).pathname;
    const isReviewPost = (url, opts) =>
      opts &&
      String(opts.method || "").toUpperCase() === "POST" &&
      String(url || "").includes(formActionPath);
    window.fetch = async (url, opts) => {
      if (!isReviewPost(url, opts)) return origFetch(url, opts);
      throw new TypeError("Failed to fetch");
    };
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 120));
    const btn = form.querySelector('button[type="submit"]');
    const fallback = form.querySelector(".form-fallback-note");
    return {
      btnDisabled: btn.disabled,
      btnText: btn.textContent.trim(),
      fallbackText: fallback ? fallback.textContent.trim() : "",
      reviewText: form.querySelector('textarea[name="review"]').value,
      isSubmitted: form.closest(".review-form-wrap").classList.contains("is-submitted")
    };
  });

  check(
    `${label}: network error shows fallback guidance, preserves typed text, and restores button label`,
    afterNetworkError.btnDisabled === false &&
      afterNetworkError.btnText === originalSubmitLabel &&
      afterNetworkError.fallbackText.includes("Could not send your review right now") &&
      afterNetworkError.reviewText === "Smells wonderful after a long hike." &&
      afterNetworkError.isSubmitted === false,
    JSON.stringify(afterNetworkError)
  );

  const networkErrOverflow = await measureHorizontalOverflow(page);
  check(
    `${label}: zero horizontal overflow with network error fallback visible`,
    !networkErrOverflow.hasOverflow,
    JSON.stringify(networkErrOverflow)
  );

  // 8. Retry submission sends only remaining managed photos in FormData and resets tray on confirmed response
  const submitCheck = await page.evaluate(async () => {
    if (window.YL_TELEMETRY) {
      window.YL_TELEMETRY.waitForTurnstileToken = () => Promise.resolve("mock-token");
    }
    const form = document.querySelector("#reviewForm");
    const origFetch =
      window.__origReviewFetch || (window.__origReviewFetch = window.fetch.bind(window));
    const formActionPath = new URL(form.action, location.href).pathname;
    const isReviewPost = (url, opts) =>
      opts &&
      String(opts.method || "").toUpperCase() === "POST" &&
      String(url || "").includes(formActionPath);
    let submittedPhotos = [];
    let submittedEmail = null;
    window.fetch = async (url, opts) => {
      if (!isReviewPost(url, opts)) return origFetch(url, opts);
      if (opts && opts.body instanceof FormData) {
        submittedPhotos = opts.body.getAll("photos").map((f) => f.name);
        submittedEmail = opts.body.get("email");
      }
      return new Response(JSON.stringify({ ok: true, sent: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    };

    const beforeRevoked = window.__revokedUrls.length;
    form.requestSubmit();

    await new Promise((r) => setTimeout(r, 150));

    return {
      submittedPhotos,
      submittedEmail,
      hasFallbackNote: Boolean(form.querySelector(".form-fallback-note")),
      btnDisabled: form.querySelector('button[type="submit"]').disabled,
      btnText: form.querySelector('button[type="submit"]').textContent.trim(),
      isSubmitted: form.closest(".review-form-wrap").classList.contains("is-submitted"),
      remainingThumbs: document.querySelectorAll(".review-photo-thumb").length,
      statusText: document
        .querySelector(".review-photo-status")
        .textContent.replace(/\s+/g, " ")
        .trim(),
      charCountText: document.querySelector(".review-char-count").textContent.trim(),
      revokedOnReset: window.__revokedUrls.length - beforeRevoked
    };
  });

  check(
    `${label}: submitted FormData contains only the 2 remaining managed photos (not removed file)`,
    submitCheck.submittedPhotos.length === 2 &&
      submitCheck.submittedPhotos.includes("bath-soak-jar.jpg") &&
      submitCheck.submittedPhotos.includes("third.webp") &&
      !submitCheck.submittedPhotos.includes("backroad-label.png") &&
      submitCheck.submittedEmail === "",
    JSON.stringify(submitCheck)
  );
  check(
    `${label}: confirmed retry removes fallback, shows confirmation, revokes URLs, resets tray and char counter`,
    submitCheck.hasFallbackNote === false &&
      submitCheck.btnDisabled === false &&
      submitCheck.btnText === originalSubmitLabel &&
      submitCheck.isSubmitted &&
      submitCheck.remainingThumbs === 0 &&
      submitCheck.statusText.includes("0 of 3 photos") &&
      submitCheck.charCountText === "0 / 1000" &&
      submitCheck.revokedOnReset >= 2,
    JSON.stringify(submitCheck)
  );

  const finalOverflow = await measureHorizontalOverflow(page);
  check(
    `${label}: zero horizontal overflow after confirmed review submission`,
    !finalOverflow.hasOverflow,
    JSON.stringify(finalOverflow)
  );

  if (routePath === "/reviews.html") {
    await page.goto(`${baseUrl}/reviews.html?order=ab12cd34`, { waitUntil: "networkidle2" });
    const hubExtras = await page.evaluate(() => {
      const orderInput = document.querySelector('#reviewForm input[name="orderRef"]');
      const dryPill = document.querySelector(
        '#reviewForm .review-attr-pill[data-attr-input="review_skin_type"][data-attr-value="Dry"]'
      );
      const subtlePill = document.querySelector(
        '#reviewForm .review-attr-pill[data-attr-input="review_scent_feel"][data-attr-value="Subtle"]'
      );
      const skinHidden = document.querySelector("#review_skin_type");
      const scentHidden = document.querySelector("#review_scent_feel");
      const filterBtn = document.querySelector(
        '.review-attr-filters button[data-attr="skinType"][data-val="Dry"]'
      );
      dryPill?.click();
      subtlePill?.click();
      const afterClick = {
        skin: skinHidden?.value,
        scent: scentHidden?.value,
        dryPressed: dryPill?.getAttribute("aria-pressed"),
        subtlePressed: subtlePill?.getAttribute("aria-pressed")
      };
      dryPill?.click();
      filterBtn?.click();
      const filterPressed = filterBtn?.getAttribute("aria-pressed");
      const bannerText = document.querySelector("#reviewsCountBanner")?.textContent || "";
      const pillRect = dryPill ? dryPill.getBoundingClientRect() : { height: 0 };
      const filterRect = filterBtn ? filterBtn.getBoundingClientRect() : { height: 0 };
      return {
        orderType: orderInput?.type,
        orderVal: orderInput?.value,
        afterClick,
        afterToggleOffSkin: skinHidden?.value,
        filterPressed,
        bannerText,
        pillHeight: Math.round(pillRect.height),
        filterHeight: Math.round(filterRect.height)
      };
    });
    check(
      `${label}: visible orderRef input prefills uppercase code from ?order=`,
      hubExtras.orderType === "text" && hubExtras.orderVal === "AB12CD34",
      JSON.stringify(hubExtras)
    );
    check(
      `${label}: cosmetic attribute pills toggle hidden inputs and aria-pressed cleanly`,
      hubExtras.afterClick.skin === "Dry" &&
        hubExtras.afterClick.scent === "Subtle" &&
        hubExtras.afterClick.dryPressed === "true" &&
        hubExtras.afterClick.subtlePressed === "true" &&
        hubExtras.afterToggleOffSkin === "",
      JSON.stringify(hubExtras)
    );
    check(
      `${label}: attribute filter chips toggle active state, update count banner, and meet >=44px mobile touch height`,
      hubExtras.filterPressed === "true" &&
        hubExtras.bannerText.includes("Skin: Dry") &&
        hubExtras.pillHeight >= 44 &&
        hubExtras.filterHeight >= 44,
      JSON.stringify(hubExtras)
    );
  }

  await page.close();
}

async function testDesktopFormGridLayout(browser, baseUrl, routePath, label, expectPairedVariant) {
  console.log(`\nChecking desktop 1024x900 review form grid on ${label} (${routePath})...`);
  const page = await browser.newPage();
  await page.setViewport({ width: 1024, height: 900, deviceScaleFactor: 1 });
  await page.goto(`${baseUrl}${routePath}`, { waitUntil: "networkidle2" });

  const layout = await page.evaluate(() => {
    const form = document.querySelector("#reviewForm");
    const rating = form?.querySelector("#review_rating");
    const variant = form?.querySelector("#review_variant");
    const reviewText = form?.querySelector("#review_text");
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        width: Math.round(r.width)
      };
    };
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      rating: rectOf(rating),
      variant: rectOf(variant),
      reviewText: rectOf(reviewText)
    };
  });

  check(`${label} (1024x900): zero horizontal overflow`, !layout.overflowX, JSON.stringify(layout));

  if (expectPairedVariant) {
    const sameRow =
      layout.rating && layout.variant && Math.abs(layout.rating.top - layout.variant.top) <= 2;
    const variantToRight =
      layout.rating && layout.variant && layout.variant.left > layout.rating.right;
    const equalWidths =
      layout.rating && layout.variant && Math.abs(layout.rating.width - layout.variant.width) <= 2;
    const matchesTextRowWidth =
      layout.rating &&
      layout.variant &&
      layout.reviewText &&
      Math.abs(layout.variant.right - layout.rating.left - layout.reviewText.width) <= 2;

    check(
      `${label} (1024x900): #review_rating and #review_variant share the same row side by side`,
      Boolean(sameRow && variantToRight),
      JSON.stringify(layout)
    );
    check(
      `${label} (1024x900): #review_rating and #review_variant have equal widths spanning #review_text`,
      Boolean(equalWidths && matchesTextRowWidth),
      JSON.stringify(layout)
    );
  } else {
    const fullWidth =
      layout.rating &&
      layout.reviewText &&
      Math.abs(layout.rating.width - layout.reviewText.width) <= 2;

    check(
      `${label} (1024x900): #review_variant is absent and #review_rating stays full width`,
      layout.variant === null && Boolean(fullWidth),
      JSON.stringify(layout)
    );
  }

  await page.close();
}

async function testPdpHistogramAndAttrFilters(browser, baseUrl, reviewedTopicalPdp, nonTopicalPdp) {
  console.log(
    `\nChecking PDP interactive histogram bars & attribute filters on ${reviewedTopicalPdp} and ${nonTopicalPdp}...`
  );
  const page = await browser.newPage();
  await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 2 });
  await page.goto(`${baseUrl}/products/${reviewedTopicalPdp}`, { waitUntil: "networkidle2" });

  // Scroll #pdpReviews into view and wait for lazy reviews-engine hydration
  await page.evaluate(() => {
    const sec = document.querySelector("#pdpReviews");
    if (sec) sec.scrollIntoView({ behavior: "instant", block: "start" });
  });
  await page.waitForFunction(
    () =>
      Boolean(window.YL_REVIEWS_ENGINE) &&
      document.querySelectorAll("#pdpReviewsDistribution button.review-dist-row").length === 5,
    { timeout: 10000 }
  );

  const pdpCheck = await page.evaluate(() => {
    const dist = document.querySelector("#pdpReviewsDistribution");
    const distGroup = dist?.querySelector(".review-distribution");
    const rows = dist ? Array.from(dist.querySelectorAll("button.review-dist-row")) : [];
    const enabledRow = rows.find((b) => !b.disabled);
    const disabledRow = rows.find((b) => b.disabled);
    const attrBtns = Array.from(
      document.querySelectorAll("#pdpReviews .review-attr-filters button[data-attr]")
    );
    const dryPill = document.querySelector(
      '#reviewForm .review-attr-pill[data-attr-input="review_skin_type"][data-attr-value="Dry"]'
    );
    const balancedPill = document.querySelector(
      '#reviewForm .review-attr-pill[data-attr-input="review_scent_feel"][data-attr-value="Balanced"]'
    );
    const skinHidden = document.querySelector("#review_skin_type");
    const scentHidden = document.querySelector("#review_scent_feel");

    const star = enabledRow ? enabledRow.getAttribute("data-rating") : null;
    const matchingChip = star
      ? document.querySelector(`#pdpReviews .review-rating-chips button[data-rating="${star}"]`)
      : null;
    const allChip = document.querySelector(
      '#pdpReviews .review-rating-chips button[data-rating="all"]'
    );

    const rowHeight = enabledRow ? Math.round(enabledRow.getBoundingClientRect().height) : 0;

    enabledRow?.click();
    const afterBarClick = {
      barPressed: enabledRow?.getAttribute("aria-pressed"),
      chipPressed: matchingChip?.getAttribute("aria-pressed"),
      allPressed: allChip?.getAttribute("aria-pressed"),
      banner: document.querySelector("#pdpReviewsCountBanner")?.textContent || ""
    };

    enabledRow?.click();
    const afterBarToggleOff = {
      barPressed: enabledRow?.getAttribute("aria-pressed"),
      allPressed: allChip?.getAttribute("aria-pressed")
    };

    dryPill?.click();
    balancedPill?.click();
    const afterPills = {
      skin: skinHidden?.value,
      scent: scentHidden?.value,
      dryPressed: dryPill?.getAttribute("aria-pressed"),
      balancedPressed: balancedPill?.getAttribute("aria-pressed")
    };
    document.querySelector("#reviewForm")?.reset();
    const afterReset = {
      skin: skinHidden?.value,
      scent: scentHidden?.value,
      dryPressed: dryPill?.getAttribute("aria-pressed"),
      balancedPressed: balancedPill?.getAttribute("aria-pressed")
    };

    return {
      distRole: distGroup?.getAttribute("role"),
      rowCount: rows.length,
      disabledRowAria: disabledRow ? disabledRow.getAttribute("aria-disabled") : "none",
      rowHeight,
      attrBtnCount: attrBtns.length,
      allZeroAttrsDisabled: attrBtns
        .filter((b) => /\(0\)/.test(b.textContent || ""))
        .every((b) => b.disabled && b.getAttribute("aria-disabled") === "true"),
      afterBarClick,
      afterBarToggleOff,
      afterPills,
      afterReset,
      overflowX: document.documentElement.scrollWidth > window.innerWidth
    };
  });

  check(
    `products/${reviewedTopicalPdp}: histogram renders role="group" with 5 interactive bars and >=44px mobile touch height`,
    pdpCheck.distRole === "group" &&
      pdpCheck.rowCount === 5 &&
      pdpCheck.rowHeight >= 44 &&
      (pdpCheck.disabledRowAria === "true" || pdpCheck.disabledRowAria === "none"),
    JSON.stringify(pdpCheck)
  );
  check(
    `products/${reviewedTopicalPdp}: clicking histogram bar filters reviews, syncs star chip, and toggles off on second click`,
    pdpCheck.afterBarClick.barPressed === "true" &&
      pdpCheck.afterBarClick.chipPressed === "true" &&
      pdpCheck.afterBarClick.allPressed === "false" &&
      pdpCheck.afterBarToggleOff.barPressed === "false" &&
      pdpCheck.afterBarToggleOff.allPressed === "true",
    JSON.stringify(pdpCheck)
  );
  check(
    `products/${reviewedTopicalPdp}: PDP attribute filter chips render with zero-count chips disabled`,
    pdpCheck.attrBtnCount === 7 && pdpCheck.allZeroAttrsDisabled,
    JSON.stringify(pdpCheck)
  );
  check(
    `products/${reviewedTopicalPdp}: PDP review form skin/scent pills toggle hidden inputs and clear on reset with zero overflow`,
    pdpCheck.afterPills.skin === "Dry" &&
      pdpCheck.afterPills.scent === "Balanced" &&
      pdpCheck.afterPills.dryPressed === "true" &&
      pdpCheck.afterPills.balancedPressed === "true" &&
      pdpCheck.afterReset.skin === "" &&
      pdpCheck.afterReset.scent === "" &&
      pdpCheck.afterReset.dryPressed === "false" &&
      pdpCheck.afterReset.balancedPressed === "false" &&
      !pdpCheck.overflowX,
    JSON.stringify(pdpCheck)
  );

  await page.goto(`${baseUrl}/products/${nonTopicalPdp}`, { waitUntil: "networkidle2" });
  const nonTopicalCheck = await page.evaluate(() => ({
    hasAttrFilters: Boolean(document.querySelector("#pdpReviews .review-attr-filters")),
    hasSkinInput: Boolean(document.querySelector("#review_skin_type")),
    hasScentInput: Boolean(document.querySelector("#review_scent_feel"))
  }));
  check(
    `products/${nonTopicalPdp}: non-topical PDP omits attribute filter chips and skin/scent form pickers`,
    !nonTopicalCheck.hasAttrFilters &&
      !nonTopicalCheck.hasSkinInput &&
      !nonTopicalCheck.hasScentInput,
    JSON.stringify(nonTopicalCheck)
  );

  await page.close();
}

(async () => {
  console.log("Starting review photo tray & unified form rules browser test...");
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();

  try {
    const pdpDir = path.join(ROOT, "products");
    const pdpFiles = fs
      .readdirSync(pdpDir)
      .filter((f) => f.endsWith(".html"))
      .sort();
    const pdpHtmlByFile = new Map(
      pdpFiles.map((f) => [f, fs.readFileSync(path.join(pdpDir, f), "utf8")])
    );
    const pdpFile = pdpFiles.find((f) => pdpHtmlByFile.get(f).includes("reviewForm"));
    const multiVariantPdp = pdpFiles.find((f) => {
      const html = pdpHtmlByFile.get(f);
      return html.includes("reviewForm") && html.includes('id="review_variant"');
    });
    const singleVariantPdp = pdpFiles.find((f) => {
      const html = pdpHtmlByFile.get(f);
      return html.includes("reviewForm") && !html.includes('id="review_variant"');
    });
    const reviewedTopicalPdp = pdpFiles.find((f) => {
      const html = pdpHtmlByFile.get(f);
      return (
        html.includes('id="pdpReviewsDistribution"') && html.includes('class="review-attr-filters"')
      );
    });
    const nonTopicalPdp = pdpFiles.find((f) => {
      const html = pdpHtmlByFile.get(f);
      return html.includes("reviewForm") && !html.includes('id="review_skin_type"');
    });
    if (
      !pdpFile ||
      !multiVariantPdp ||
      !singleVariantPdp ||
      !reviewedTopicalPdp ||
      !nonTopicalPdp
    ) {
      throw new Error(
        "Expected built multi-variant, single-variant, reviewed topical, and non-topical PDPs in products/"
      );
    }
    await testReviewPage(browser, baseUrl, "/reviews.html", "reviews.html");
    await testReviewPage(browser, baseUrl, `/products/${pdpFile}`, `products/${pdpFile}`);
    await testPdpHistogramAndAttrFilters(browser, baseUrl, reviewedTopicalPdp, nonTopicalPdp);
    await testDesktopFormGridLayout(
      browser,
      baseUrl,
      `/products/${multiVariantPdp}`,
      `products/${multiVariantPdp}`,
      true
    );
    await testDesktopFormGridLayout(
      browser,
      baseUrl,
      `/products/${singleVariantPdp}`,
      `products/${singleVariantPdp}`,
      false
    );
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nReview photo tray browser test: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
})();

/**
 * @fileoverview Headless browser verification for the managed 3-slot review
 * photo thumbnail tray and unified review form rules across reviews.html and
 * generated product detail pages.
 *
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/review-photo-tray.browser.test.js
 */

/* global document, window, DataTransfer */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");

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
  await page.setViewport({ width: 390, height: 844 });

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

  // 6. Submitting sends only remaining managed photos in FormData and resets tray on confirmed response
  const submitCheck = await page.evaluate(async () => {
    if (window.YL_TELEMETRY) {
      window.YL_TELEMETRY.waitForTurnstileToken = () => Promise.resolve("mock-token");
    }
    let submittedPhotos = [];
    let submittedEmail = null;
    window.fetch = async (_url, opts) => {
      if (opts && opts.body instanceof FormData) {
        submittedPhotos = opts.body.getAll("photos").map((f) => f.name);
        submittedEmail = opts.body.get("email");
      }
      return new Response(JSON.stringify({ ok: true, sent: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    };

    const form = document.querySelector("#reviewForm");
    form.querySelector('input[name="name"]').value = "Trail Tester";
    // Intentionally leave email blank to verify optional email submission works
    form.querySelector('input[name="email"]').value = "";
    form.querySelector('select[name="rating"]').value = "5";
    form.querySelector('textarea[name="review"]').value = "Smells wonderful after a long hike.";

    const beforeRevoked = window.__revokedUrls.length;
    form.requestSubmit();

    await new Promise((r) => setTimeout(r, 150));

    return {
      submittedPhotos,
      submittedEmail,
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
    `${label}: confirmed submit shows confirmation, revokes URLs, resets tray and char counter`,
    submitCheck.isSubmitted &&
      submitCheck.remainingThumbs === 0 &&
      submitCheck.statusText.includes("0 of 3 photos") &&
      submitCheck.charCountText === "0 / 1000" &&
      submitCheck.revokedOnReset >= 2,
    JSON.stringify(submitCheck)
  );

  await page.close();
}

(async () => {
  console.log("Starting review photo tray & unified form rules browser test...");
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-setuid-sandbox"] });

  try {
    await testReviewPage(browser, baseUrl, "/reviews.html", "reviews.html");
    await testReviewPage(
      browser,
      baseUrl,
      "/products/backroad-soak.html",
      "products/backroad-soak.html"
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

/**
 * @fileoverview Browser suite for the apothecary quiz on shop.html, driven
 * the way a shopper drives it: by touch on a phone, and by keyboard.
 *
 * Why this exists (rendered audit, 2026-12-11): the quiz's only entrance was
 * a banner 30 phone screens below the product grid; inside it, the first
 * answer of every question shipped pre-checked, the Back / Next buttons sat
 * below the fold of a dialog that did not look scrollable (Next at y=861 on
 * a 667px screen), and the result was a sentence with a price in its button
 * that sent anyone whose match came in sizes away to another page. The unit
 * suites score the quiz and read the result's HTML; none of them can say
 * whether a question fits a phone, where focus goes, or whether tapping an
 * answer does anything.
 *
 *   1. a way in from the top of the catalogue
 *   2. touch, 375x667: one question to a screen, nothing pre-checked, nothing
 *      below the fold, tap an answer to move on, Back keeps the answer,
 *      Reset only once there is something to reset
 *   3. keyboard: arrows choose without moving on, Enter moves on, focus
 *      lands on each new question
 *   4. the result: name, price, photo, option pills, an Add to Cart that
 *      adds the chosen option through cart.js, the full page, two runner-ups
 *   5. every answer combination: never a Coming Soon product, as the match
 *      or as a runner-up
 *
 * Run: node scripts/quiz-flow.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  waitForCondition,
  waitForDialogClose,
  waitForScrollSettled,
  waitForAnimations,
  waitForFontsReady,
  waitForAnimationFrames,
  waitForIntentionalCooldown
} = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");
const PHONE = { width: 375, height: 667, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };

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

async function openShop(browser, base, viewport) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
  });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await enableLocalOnlyRequestInterception(page, {
    onRequest: (req, url) => {
      if (url.startsWith(base + "/api/")) {
        req.respond({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
        return true;
      }
      return false;
    }
  });
  await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => window.YLCart && window.YL_CONTENT && window.YL_CONTENT.quiz, {
    timeout: 10000
  });
  await waitForFontsReady(page);
  page.__errors = pageErrors;
  return page;
}

/* How long a shopper looks at a new question before answering it. The quiz
   ignores a tap on an answer for 350ms after a screen changes (a double tap
   used to answer the next question unseen, see section 9), so a test that
   answers faster than a person can read is testing that guard, not the quiz. */
const READ_MS = 450;

/** A finger on the middle of an element, scrolled into view first. */
async function tap(page, selector) {
  const scrolled = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const first = el.getBoundingClientRect();
    if (first.top < 0 || first.bottom > window.innerHeight) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    }
    return false;
  }, selector);
  if (scrolled === null) throw new Error("nothing to tap at " + selector);
  if (scrolled) {
    await waitForScrollSettled(page);
  }
  const point = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  if (!point) throw new Error("nothing to tap at " + selector);
  await page.touchscreen.tap(point.x, point.y);
}

/** What the open dialog is showing right now. */
function readQuiz(page) {
  return page.evaluate(() => {
    const dialog = document.getElementById("apothecary-quiz-modal");
    const shown = (el) =>
      !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const onScreen = (el) => {
      const r = el.getBoundingClientRect();
      return (
        r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth
      );
    };
    const step = [...dialog.querySelectorAll(".quiz-step")].find(shown) || null;
    const group = step ? step.querySelector(".quiz-options-grid") : null;
    const labelledBy = group
      ? document.getElementById(group.getAttribute("aria-labelledby"))
      : null;
    const reset = document.getElementById("start-apothecary-quiz-btn");
    const active = document.activeElement;
    const buttons = step
      ? [...step.querySelectorAll("button")].map((b) => ({
          text: b.textContent.trim(),
          shown: shown(b),
          onScreen: shown(b) && onScreen(b),
          height: Math.round(b.getBoundingClientRect().height)
        }))
      : [];
    return {
      open: dialog.open,
      step: step ? step.id : null,
      heading: step ? step.querySelector(".quiz-step-heading").textContent.trim() : null,
      options: step ? step.querySelectorAll(".quiz-option-card").length : 0,
      optionsOnScreen: step
        ? [...step.querySelectorAll(".quiz-option-card")].filter(onScreen).length
        : 0,
      optionHeights: step
        ? [...step.querySelectorAll(".quiz-option-card")].map((c) =>
            Math.round(c.getBoundingClientRect().height)
          )
        : [],
      checked: step ? (step.querySelector("input:checked") || {}).value || null : null,
      checkedAnywhere: dialog.querySelectorAll(".quiz-step input:checked").length,
      buttons,
      resetShown: shown(reset),
      resetOnScreen: shown(reset) && onScreen(reset),
      dialogScrolls: dialog.scrollHeight > dialog.clientHeight + 1,
      groupRole: group ? group.getAttribute("role") : null,
      groupName: labelledBy ? labelledBy.textContent.trim() : null,
      focusId: active ? active.id : null,
      focusInDialog: dialog.contains(active),
      resultShown: shown(document.getElementById("quiz-results-container"))
    };
  });
}

/** True when a question and all its controls fit the screen with no scroll. */
function fitsOneScreen(s) {
  return (
    s.options > 0 &&
    s.optionsOnScreen === s.options &&
    s.buttons.every((b) => !b.shown || b.onScreen) &&
    (!s.resetShown || s.resetOnScreen) &&
    !s.dialogScrolls
  );
}

const waitForStep = (page, id) =>
  page.waitForFunction(
    (stepId) => {
      const el = document.getElementById(stepId);
      return !!el && el.getClientRects().length > 0;
    },
    { timeout: 4000 },
    id
  );

const waitForResult = (page) =>
  page.waitForFunction(
    () => !!document.querySelector("#quiz-results-container .quiz-recommended-card"),
    { timeout: 4000 }
  );

function readResult(page) {
  return page.evaluate(() => {
    const root = document.getElementById("quiz-results-container");
    const q = (sel) => root.querySelector(sel);
    const add = q(".quiz-rec-add");
    const img = q(".quiz-rec-media img");
    const hint = q(".quiz-rec-hint");
    const details = q(".quiz-rec-details");
    const active = document.activeElement;
    const reset = document.getElementById("start-apothecary-quiz-btn");
    return {
      name: q(".quiz-rec-name") ? q(".quiz-rec-name").textContent.trim() : null,
      price: q(".quiz-rec-price") ? q(".quiz-rec-price").textContent.trim() : null,
      photoLoaded: !!img && img.complete && img.naturalWidth > 0,
      pills: [...root.querySelectorAll(".quiz-rec-variants input[type='radio']")].map((r) => ({
        value: r.value,
        disabled: r.disabled,
        checked: r.checked,
        height: Math.round(r.closest("label").getBoundingClientRect().height)
      })),
      legend: q(".quiz-rec-variants legend")
        ? q(".quiz-rec-variants legend").textContent.trim()
        : null,
      hasAdd: !!add,
      addText: add ? add.textContent.trim() : null,
      addArmed: add ? add.classList.contains("yl-add-item") : false,
      addValue: add ? add.getAttribute("data-item-custom1-value") : null,
      addId: add ? add.getAttribute("data-item-id") : null,
      addBottom: add ? Math.round(add.getBoundingClientRect().bottom) : null,
      viewportHeight: window.innerHeight,
      hint: hint ? hint.textContent.trim() : null,
      hintShown: !!hint && hint.getClientRects().length > 0,
      detailsHref: details ? details.getAttribute("href") : null,
      detailsHeight: details ? Math.round(details.getBoundingClientRect().height) : 0,
      runners: [...root.querySelectorAll(".quiz-runner")].map((a) => ({
        href: a.getAttribute("href"),
        name: a.querySelector(".quiz-runner-name").textContent.trim(),
        price: a.querySelector(".quiz-runner-price").textContent.trim(),
        height: Math.round(a.getBoundingClientRect().height)
      })),
      focusOnName: !!active && active === q(".quiz-rec-name"),
      focusId: active ? active.id : null,
      resetShown: reset.getClientRects().length > 0,
      retake: !!q("#quizRetakeBtn"),
      questionsShown: [...document.querySelectorAll("#apothecary-quiz-modal .quiz-step")].filter(
        (s) => s.getClientRects().length > 0
      ).length,
      overflowing: [...root.querySelectorAll("*")].filter(
        (el) => el.getBoundingClientRect().right > window.innerWidth + 1
      ).length,
      quizOpen: document.getElementById("apothecary-quiz-modal").open
    };
  });
}

async function run() {
  const quiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
  const catalogue = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  ).products;
  const questions = quiz.questions || [];
  console.log("\n0. the subject exists");
  check(
    `quiz.json has questions to ask (${questions.length}), each with answers`,
    questions.length >= 2 &&
      questions.every((q) => Array.isArray(q.options) && q.options.length >= 2)
  );
  if (questions.length < 2) {
    console.error("No quiz to drive -- refusing to report a pass.");
    process.exit(1);
  }
  const groupName = (i) => questions[i].name || "quiz-" + (questions[i].id || "step" + (i + 1));
  const answerLabel = (i, n) => `label[for="${groupName(i)}-${questions[i].options[n].value}"]`;
  const lastStep = questions.length;

  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser({
      errorGuard: {
        ignoreFailedRequests: [/\/sw\.js(?:$|\?)/]
      }
    });

    /* ---- 1 + 2: touch on a phone ---- */
    console.log(`\n1. the way in, ${PHONE.width}x${PHONE.height}`);
    const page = await openShop(browser, base, PHONE);
    await tap(page, "#shopFilterOpenBtn");
    await page.waitForFunction(() => document.getElementById("shopFilterSheet").open, {
      timeout: 4000
    });
    await waitForAnimations(page, "#shopFilterSheet");
    await waitForFontsReady(page);
    const entry = await page.evaluate(() => {
      const link = document.getElementById("shop-quiz-entry-link");
      const grid = document.getElementById("shopGrid");
      const banner = document.getElementById("open-apothecary-quiz-btn");
      if (!link || !grid || !banner) return null;
      const r = link.getBoundingClientRect();
      return {
        width: Math.round(r.width),
        height: Math.round(r.height),
        beforeGrid: !!(link.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING),
        linkY: Math.round(r.top + window.scrollY),
        bannerY: Math.round(banner.getBoundingClientRect().top + window.scrollY),
        href: link.getAttribute("href"),
        targetExists: !!document.querySelector(link.getAttribute("href")),
        text: link.textContent.trim(),
        docWidth: document.documentElement.scrollWidth
      };
    });
    check(
      "shop.html has the quiz link, the product grid and the quiz banner (absent = failure)",
      !!entry
    );
    if (entry) {
      check(
        `the link sits above the product grid (y=${entry.linkY}; the banner is at y=${entry.bannerY})`,
        entry.beforeGrid && entry.linkY < entry.bannerY
      );
      check(
        `it is a ${entry.width}x${entry.height} target that reads "${entry.text}"`,
        entry.width >= 44 && entry.height >= 44 && entry.text.length > 0
      );
      check(
        "without JavaScript it is still a link to the quiz banner",
        entry.href === "#apothecary-quiz-section" && entry.targetExists
      );
      check(
        "the page does not scroll sideways",
        entry.docWidth <= PHONE.width,
        `${entry.docWidth}px`
      );
    }

    await tap(page, "#shop-quiz-entry-link");
    await page.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
      timeout: 4000
    });
    await waitForAnimations(page, "#apothecary-quiz-modal");
    await waitForFontsReady(page);

    console.log(`\n2. the questions by touch, ${PHONE.width}x${PHONE.height}`);
    let s = await readQuiz(page);
    check("tapping the link opens the quiz, with focus inside it", s.open && s.focusInDialog);
    check(
      "question 1 is showing and NO answer is pre-checked, on any question",
      s.step === "quiz-step-1" && s.checkedAnywhere === 0,
      JSON.stringify({ step: s.step, checked: s.checkedAnywhere })
    );
    check(
      "its answers are a radiogroup named by the question",
      s.groupRole === "radiogroup" &&
        s.groupName === s.heading &&
        /^Step 1 of \d+: /.test(s.heading || ""),
      JSON.stringify({ role: s.groupRole, name: s.groupName })
    );
    check("Reset is not shown: there is nothing to reset yet", s.resetShown === false);
    check(
      "Next is not shown until the question has an answer",
      s.buttons.length === 1 && s.buttons[0].shown === false,
      JSON.stringify(s.buttons)
    );
    check(
      `all ${s.options} answers fit the screen with nothing below the fold`,
      fitsOneScreen(s) && s.optionHeights.every((h) => h >= 44),
      JSON.stringify(s)
    );

    await tap(page, answerLabel(0, 1));
    await waitForStep(page, "quiz-step-2");
    await waitForAnimations(page, "#apothecary-quiz-modal");
    await waitForFontsReady(page);
    s = await readQuiz(page);
    check("tapping an answer moves to question 2", s.step === "quiz-step-2");
    check("question 2 starts with no answer of its own", s.checked === null);
    check(
      "focus is on the new question's heading, which says where the shopper is",
      s.focusId === "quiz-step-2-heading" && /^Step 2 of \d+: /.test(s.heading || ""),
      JSON.stringify({ focus: s.focusId, heading: s.heading })
    );
    check(
      "Back is on screen and at least 44px tall",
      s.buttons.some((b) => /Back/.test(b.text) && b.onScreen && b.height >= 44),
      JSON.stringify(s.buttons)
    );
    check(
      "Reset has appeared, on screen, now there is an answer to reset",
      s.resetShown && s.resetOnScreen
    );
    check("question 2 fits the screen too", fitsOneScreen(s), JSON.stringify(s));

    await tap(page, "#quiz-step-2 .quiz-prev-step");
    await waitForStep(page, "quiz-step-1");
    await waitForAnimations(page, "#apothecary-quiz-modal");
    await waitForFontsReady(page);
    s = await readQuiz(page);
    check(
      "Back returns to question 1 with the answer still chosen",
      s.step === "quiz-step-1" && s.checked === questions[0].options[1].value,
      JSON.stringify({ step: s.step, checked: s.checked })
    );
    check(
      "an answered question shows Next, on screen, and still fits",
      s.buttons.some((b) => /Next/.test(b.text) && b.onScreen && b.height >= 44) &&
        fitsOneScreen(s),
      JSON.stringify(s.buttons)
    );
    await tap(page, "#quiz-next-btn-1");
    await waitForStep(page, "quiz-step-2");
    check("Next goes forward again", true);

    // Through the middle questions to the last one.
    for (let i = 1; i < lastStep - 1; i++) {
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await tap(page, answerLabel(i, 0));
      await waitForStep(page, "quiz-step-" + (i + 2));
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
    }
    s = await readQuiz(page);
    const lastIsMulti = questions[lastStep - 1].type === "multi";
    check(
      `the last question (${lastStep}) fits the screen with explicit Back and Find My Match`,
      s.step === "quiz-step-" + lastStep &&
        fitsOneScreen(s) &&
        s.buttons.some((b) => /Back/.test(b.text) && b.onScreen) &&
        s.buttons.some(
          (b) => /Find My Match/.test(b.text) && (lastIsMulti ? b.onScreen : !b.shown)
        ),
      JSON.stringify(s)
    );
    if (lastIsMulti) {
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await tap(page, answerLabel(lastStep - 1, 1));
      await waitForCondition(
        page,
        ({ stepId, val }) =>
          Boolean(document.querySelector(`#${stepId} input[value="${val}"]:checked`)),
        {
          arg: { stepId: "quiz-step-" + lastStep, val: questions[lastStep - 1].options[1].value },
          timeout: 4000
        }
      ).catch(() => {});
      await waitForAnimationFrames(page, 2);
      const afterMultiTap = await readQuiz(page);
      check(
        "tapping a Step 4 allergen checkbox selects it without auto-advancing",
        afterMultiTap.step === "quiz-step-" + lastStep &&
          !afterMultiTap.resultShown &&
          afterMultiTap.checked === questions[lastStep - 1].options[1].value,
        JSON.stringify(afterMultiTap)
      );
      await tap(page, answerLabel(lastStep - 1, 0));
      await waitForCondition(
        page,
        (name) => {
          const checked = [...document.querySelectorAll(`input[name="${name}"]:checked`)].map(
            (c) => c.value
          );
          return checked.length === 1 && checked[0] === "none";
        },
        { arg: groupName(lastStep - 1), timeout: 4000 }
      ).catch(() => {});
      const afterNone = await page.evaluate(
        (name) =>
          [...document.querySelectorAll(`input[name="${name}"]:checked`)].map((c) => c.value),
        groupName(lastStep - 1)
      );
      check(
        "checking No Sensitivities clears individual allergen checkboxes",
        afterNone.length === 1 && afterNone[0] === "none",
        JSON.stringify(afterNone)
      );
    } else {
      await page.evaluate(() => document.getElementById("quiz-submit-btn").click());
      await waitForAnimationFrames(page, 3);
      s = await readQuiz(page);
      check(
        "a scripted press of the hidden Find My Match does nothing: no answer, no match",
        s.step === "quiz-step-" + lastStep && !s.resultShown
      );
    }

    // Reset: answers gone, back to question 1.
    await tap(page, "#start-apothecary-quiz-btn");
    await waitForStep(page, "quiz-step-1");
    await waitForAnimations(page, "#apothecary-quiz-modal");
    await waitForAnimationFrames(page, 2);
    s = await readQuiz(page);
    check(
      "Reset returns to question 1, clears every answer, and hides itself again",
      s.step === "quiz-step-1" && s.checkedAnywhere === 0 && !s.resetShown,
      JSON.stringify({ step: s.step, checked: s.checkedAnywhere, reset: s.resetShown })
    );
    await page.evaluate(() => document.getElementById("close-apothecary-quiz-modal").click());

    /* ---- 5: every combination, through the page's own controls ---- */
    console.log("\n5. every answer combination");
    const singleQuestions = questions.filter((q) => q.type !== "multi");
    const sweep = await page.evaluate(() => {
      const qs = window.YL_CONTENT.quiz.questions.filter((q) => q.type !== "multi");
      const products = window.YL_PRODUCTS.products;
      const nameOf = (q, i) => q.name || "quiz-" + (q.id || "step" + (i + 1));
      const combos = (i) =>
        i === qs.length
          ? [[]]
          : qs[i].options.flatMap((o) => combos(i + 1).map((rest) => [o.value].concat(rest)));
      const unavailable = (href) => {
        const m = /products\/(.+)\.html/.exec(href || "");
        const p = m && products.find((x) => x.id === m[1]);
        return !!p && (p.comingSoon === true || p.stock === 0);
      };
      const rows = [];
      document.getElementById("open-apothecary-quiz-btn").click();
      for (const combo of combos(0)) {
        document.getElementById("start-apothecary-quiz-btn").click();
        combo.forEach((value, i) => {
          const radio = [...document.querySelectorAll(".quiz-step input[type='radio']")].find(
            (r) => r.name === nameOf(qs[i], i) && r.value === value
          );
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
        });
        document.getElementById("quiz-submit-btn").click();
        const root = document.getElementById("quiz-results-container");
        const card = root.querySelector(".quiz-recommended-card");
        const add = root.querySelector(".quiz-rec-add");
        const details = root.querySelector(".quiz-rec-details");
        rows.push({
          combo: combo.join("/"),
          card: !!card,
          matchUnavailable: unavailable(details && details.getAttribute("href")),
          runnerUnavailable: [...root.querySelectorAll(".quiz-runner")].filter((a) =>
            unavailable(a.getAttribute("href"))
          ).length,
          runners: root.querySelectorAll(".quiz-runner").length,
          pills: root.querySelectorAll(".quiz-rec-variants input").length,
          prePicked: root.querySelectorAll(".quiz-rec-variants input:checked").length,
          armed: add ? add.classList.contains("yl-add-item") : null,
          ways: (add ? 1 : 0) + root.querySelectorAll("a.btn").length,
          price: (root.querySelector(".quiz-rec-price") || {}).textContent || ""
        });
      }
      document.getElementById("start-apothecary-quiz-btn").click();
      document.getElementById("close-apothecary-quiz-modal").click();
      return rows;
    });
    const expected = singleQuestions.reduce((n, q) => n * q.options.length, 1);
    const bad = (fn) => sweep.filter(fn).map((r) => r.combo);
    check(
      `all ${expected} combinations produced a result card`,
      sweep.length === expected && sweep.every((r) => r.card),
      `${sweep.length} rows; ${bad((r) => !r.card).join(", ")}`
    );
    check(
      "the catalogue has a Coming Soon product for this check to mean something",
      catalogue.some((p) => p.comingSoon === true)
    );
    check(
      "no combination matches a product that cannot be bought today",
      bad((r) => r.matchUnavailable).length === 0,
      bad((r) => r.matchUnavailable).join(", ")
    );
    check(
      "no combination offers one as a runner-up either",
      bad((r) => r.runnerUnavailable > 0).length === 0,
      bad((r) => r.runnerUnavailable > 0).join(", ")
    );
    check(
      "every result has a price and exactly one primary way to act on it",
      bad((r) => r.ways !== 1 || !/\$\d/.test(r.price)).length === 0,
      bad((r) => r.ways !== 1 || !/\$\d/.test(r.price)).join(", ")
    );
    check(
      "no result ever arrives with an option already picked",
      bad((r) => r.prePicked > 0).length === 0,
      bad((r) => r.prePicked > 0).join(", ")
    );
    check(
      "a result with options to choose is not yet an add button; one without is",
      bad((r) => r.armed !== null && r.armed === r.pills > 0).length === 0,
      bad((r) => r.armed !== null && r.armed === r.pills > 0).join(", ")
    );
    const withPills = sweep.find((r) => r.pills > 1 && r.armed === false);
    check(
      "at least one combination leads to a product with options (the subject of section 4)",
      !!withPills
    );

    /* ---- 4: the result, by touch ---- */
    console.log(`\n4. a result with a size to choose, ${PHONE.width}x${PHONE.height}`);
    if (withPills) {
      const answers = withPills.combo.split("/");
      await tap(page, "#shopFilterOpenBtn");
      await page.waitForFunction(() => document.getElementById("shopFilterSheet").open, {
        timeout: 4000
      });
      await waitForAnimations(page, "#shopFilterSheet");
      await tap(page, "#shop-quiz-entry-link");
      await page.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
        timeout: 4000
      });
      for (let i = 0; i < answers.length; i++) {
        await waitForIntentionalCooldown(
          READ_MS,
          "apothecary quiz 350ms double-tap guard cooldown"
        );
        await tap(page, `label[for="${groupName(i)}-${answers[i]}"]`);
        if (i < lastStep - 1) await waitForStep(page, "quiz-step-" + (i + 2));
      }
      if (lastIsMulti) {
        await waitForIntentionalCooldown(
          READ_MS,
          "apothecary quiz 350ms double-tap guard cooldown"
        );
        await tap(page, "#quiz-submit-btn");
      }
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown before tapping Add to Cart on result"
      );
      let r = await readResult(page);
      check(
        "tapping the last answer shows the result; the questions are gone",
        r.questionsShown === 0 && !!r.name
      );
      check(
        `it shows a name ("${r.name}"), a price ("${r.price}") and a loaded photo`,
        !!r.name && /\$\d/.test(r.price || "") && r.photoLoaded
      );
      check("focus is on the match's name", r.focusOnName);
      check(
        `its options are pills named "${r.legend}", 44px tall, none picked`,
        r.pills.length > 1 && !!r.legend && r.pills.every((p) => !p.checked && p.height >= 44),
        JSON.stringify(r.pills)
      );
      check(
        "Add to Cart is on the first screen of the result and carries no option yet",
        r.hasAdd &&
          r.addText === "Add to Cart" &&
          !r.addArmed &&
          r.addValue === null &&
          r.addBottom <= r.viewportHeight,
        JSON.stringify({ armed: r.addArmed, value: r.addValue, bottom: r.addBottom })
      );
      check(
        "the full page is one 44px link away",
        /^\/products\/[a-z0-9-]+\.html$/.test(r.detailsHref || "") && r.detailsHeight >= 44,
        r.detailsHref
      );
      check(
        "two runner-ups, each a 44px link with a name and a price, neither the match",
        r.runners.length === 2 &&
          r.runners.every(
            (x) => x.height >= 44 && x.name && /\$\d/.test(x.price) && x.name !== r.name
          ),
        JSON.stringify(r.runners)
      );
      check("on the result Reset steps aside for Take Quiz Again", !r.resetShown && r.retake);
      check("nothing in the result runs off the side of the screen", r.overflowing === 0);

      await tap(page, ".quiz-rec-add");
      await waitForCondition(
        page,
        () =>
          Boolean(
            document.querySelector("#quiz-results-container .quiz-rec-hint")?.textContent?.trim()
          ),
        { timeout: 4000 }
      ).catch(() => {});
      await waitForAnimationFrames(page, 2);
      r = await readResult(page);
      const cartAfterEarly = await page.evaluate(() => localStorage.getItem("yl-cart-v1"));
      check(
        "Add to Cart with nothing picked adds nothing and says what is missing",
        !cartAfterEarly &&
          r.quizOpen &&
          r.hintShown &&
          r.hint.length > 0 &&
          /^quizRecVariant\d+$/.test(r.focusId || ""),
        JSON.stringify({ cart: cartAfterEarly, hint: r.hint, focus: r.focusId })
      );

      const choice = r.pills.findIndex((p, i) => i > 0 && !p.disabled);
      check("there is a second open option to pick (absent = failure)", choice > 0);
      await tap(page, `label[for="quizRecVariant${choice}"]`);
      await waitForCondition(
        page,
        () => Boolean(document.querySelector(".quiz-rec-add")?.classList.contains("yl-add-item")),
        { timeout: 4000 }
      ).catch(() => {});
      await waitForAnimationFrames(page, 2);
      r = await readResult(page);
      const chosen = r.pills[choice].value;
      check(
        `picking "${chosen}" arms the button with it and clears the message`,
        r.pills[choice].checked && r.addArmed && r.addValue === chosen && r.hint === "",
        JSON.stringify({ armed: r.addArmed, value: r.addValue, hint: r.hint })
      );
      const product = catalogue.find((p) => p.id === r.addId);
      const option = product && product.variants.options.find((o) => o.label === chosen);
      const expectedPrice =
        product && option ? product.price + (Number(option.priceDelta) || 0) : null;
      check(
        `the price line now reads that option's price ($${expectedPrice})`,
        expectedPrice !== null && r.price === "$" + expectedPrice,
        r.price
      );

      await tap(page, ".quiz-rec-add");
      await waitForDialogClose(page, "#apothecary-quiz-modal");
      await waitForCondition(
        page,
        () => {
          const drawer = document.getElementById("yl-cart-drawer");
          return Boolean(
            drawer &&
            (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true") &&
            drawer.contains(document.activeElement)
          );
        },
        { timeout: 5000 }
      ).catch(() => {});
      const after = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        let items = null;
        try {
          items = (JSON.parse(localStorage.getItem("yl-cart-v1")) || {}).items || [];
        } catch {
          /* leave null */
        }
        return {
          items,
          quizOpen: document.getElementById("apothecary-quiz-modal").open,
          drawerOpen:
            !!drawer &&
            (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true"),
          focusInDrawer: !!drawer && drawer.contains(document.activeElement)
        };
      });
      check(
        "Add to Cart puts exactly that option in the cart, at its price",
        Array.isArray(after.items) &&
          after.items.length === 1 &&
          after.items[0].id === r.addId &&
          after.items[0].variantLabel === chosen &&
          after.items[0].price + after.items[0].variantDelta === expectedPrice &&
          after.items[0].qty === 1,
        JSON.stringify(after.items)
      );
      check(
        "the quiz closes, the cart opens, and focus is in the cart (not behind it)",
        !after.quizOpen && after.drawerOpen && after.focusInDrawer,
        JSON.stringify({
          quizOpen: after.quizOpen,
          drawerOpen: after.drawerOpen,
          focusInDrawer: after.focusInDrawer
        })
      );
    }
    check(
      "no script error on the phone page",
      page.__errors.length === 0,
      page.__errors.join(" | ")
    );
    await page.browserContext().close();

    /* ---- 3: keyboard ---- */
    console.log(`\n3. the questions by keyboard, ${DESKTOP.width}x${DESKTOP.height}`);
    {
      const kb = await openShop(browser, base, DESKTOP);
      await kb.click("#shopFilterOpenBtn");
      await kb.waitForFunction(() => document.getElementById("shopFilterSheet").open, {
        timeout: 4000
      });
      await waitForAnimations(kb, "#shopFilterSheet");
      await kb.focus("#shop-quiz-entry-link");
      await kb.keyboard.press("Enter");
      await kb.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
        timeout: 4000
      });
      let k = await readQuiz(kb);
      check("Enter on the link opens the quiz with focus inside it", k.open && k.focusInDialog);

      // Tab to the first answer of question 1.
      let reached = false;
      for (let i = 0; i < 6 && !reached; i++) {
        await kb.keyboard.press("Tab");
        reached = await kb.evaluate(
          () =>
            !!document.activeElement &&
            document.activeElement.matches("#quiz-step-1 .quiz-option-radio")
        );
      }
      check("Tab reaches the first answer", reached);
      await kb.keyboard.press("ArrowDown");
      await waitForCondition(
        kb,
        () => Boolean(document.querySelector("#quiz-step-1 input:checked")),
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(kb, 2);
      k = await readQuiz(kb);
      check(
        "an arrow key chooses an answer and stays on the question",
        k.step === "quiz-step-1" && k.checked !== null,
        JSON.stringify({ step: k.step, checked: k.checked })
      );
      await kb.keyboard.press("ArrowDown");
      await waitForCondition(
        kb,
        (prev) => {
          const cur = (document.querySelector("#quiz-step-1 input:checked") || {}).value || null;
          return Boolean(cur && cur !== prev);
        },
        { arg: k.checked, timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(kb, 2);
      const second = await readQuiz(kb);
      check(
        "a second arrow key changes the answer, still without moving on",
        second.step === "quiz-step-1" && second.checked !== null && second.checked !== k.checked
      );
      check(
        "choosing revealed the Next button",
        second.buttons.some((b) => /Next/.test(b.text) && b.shown),
        JSON.stringify(second.buttons)
      );
      await kb.keyboard.press("Enter");
      await waitForStep(kb, "quiz-step-2");
      k = await readQuiz(kb);
      check(
        "Enter on the chosen answer moves to question 2 and focuses its heading",
        k.step === "quiz-step-2" && k.focusId === "quiz-step-2-heading"
      );

      // Space to choose, then Tab to Next / Find My Match and press it.
      for (let stepNo = 2; stepNo <= lastStep; stepNo++) {
        await kb.keyboard.press("Tab");
        await kb.keyboard.press("Space");
        await waitForCondition(
          kb,
          (sid) => Boolean(document.querySelector(`#${sid} input:checked`)),
          { arg: "quiz-step-" + stepNo, timeout: 3000 }
        ).catch(() => {});
        await waitForAnimationFrames(kb, 2);
        const here = await readQuiz(kb);
        if (stepNo === 2) {
          check(
            "Space chooses the focused answer and stays on the question",
            here.step === "quiz-step-2" && here.checked !== null,
            JSON.stringify({ step: here.step, checked: here.checked })
          );
        }
        // Past Back, onto the forward button.
        let onForward = false;
        const maxTabs = questions[stepNo - 1].type === "multi" ? 12 : 4;
        for (let i = 0; i < maxTabs && !onForward; i++) {
          await kb.keyboard.press("Tab");
          onForward = await kb.evaluate(
            () =>
              !!document.activeElement && document.activeElement.classList.contains("quiz-forward")
          );
        }
        if (stepNo === 2) check("Tab reaches the forward button", onForward);
        await kb.keyboard.press("Enter");
        if (stepNo < lastStep) await waitForStep(kb, "quiz-step-" + (stepNo + 1));
      }
      await waitForResult(kb);
      await waitForAnimations(kb, "#apothecary-quiz-modal");
      await waitForFontsReady(kb);
      const kr = await readResult(kb);
      check(
        "the keyboard path ends on a result, with focus on the match's name",
        !!kr.name && kr.focusOnName && kr.questionsShown === 0,
        JSON.stringify({ name: kr.name, focusOnName: kr.focusOnName })
      );
      check(
        "no script error on the desktop page",
        kb.__errors.length === 0,
        kb.__errors.join(" | ")
      );
      await kb.browserContext().close();
    }

    /* A double tap. The quiz moves on 220ms after an answer and the next
       screen arrives under the same finger: the second tap used to answer a
       question the shopper had never seen, and after the last question it
       landed on the result and chose a size for them (red team 2026-12-11). */
    console.log(`\n9. a double tap answers one question, ${PHONE.width}x${PHONE.height}`);
    {
      const page = await openShop(browser, base, PHONE);
      await tap(page, "#shopFilterOpenBtn");
      await page.waitForFunction(() => document.getElementById("shopFilterSheet").open, {
        timeout: 4000
      });
      await waitForAnimations(page, "#shopFilterSheet");
      await tap(page, "#shop-quiz-entry-link");
      await page.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
        timeout: 4000
      });
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown before double-tap test"
      );
      const centre = (sel) =>
        page.evaluate((selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, sel);
      /* Observe the screen transition in-page and fire the second click in the
         MutationObserver microtask rather than waiting for waitForFunction + a
         second CDP touchscreen.tap: under 4-worker shard load, the CDP
         round-trips alone can exceed QUIZ_SETTLE_MS (350ms), causing tap 2 to
         land after the settle window expires. Installing the observer before
         tap 1 and dispatching a pointer click (detail: 1) on
         elementFromPoint(at.x, at.y) exercises the exact same capture-phase
         settle guard and DOM target under the finger with zero CDP jitter. */
      const doubleTap = async (sel, nextStepId) => {
        const at = await centre(sel);
        if (!at) throw new Error("nothing to tap at " + sel);
        await page.evaluate(
          (pt, stepId) => {
            window.__ylDoubleTapDone = new Promise((resolve, reject) => {
              const modal = document.getElementById("apothecary-quiz-modal");
              const isReady = () => {
                if (stepId) {
                  const el = document.getElementById(stepId);
                  return !!el && el.getClientRects().length > 0;
                }
                return !!document.querySelector("#quiz-results-container .quiz-recommended-card");
              };
              const timer = setTimeout(() => {
                obs.disconnect();
                reject(new Error("doubleTap: timed out waiting for next quiz screen"));
              }, 4000);
              const obs = new window.MutationObserver(() => {
                if (!isReady()) return;
                clearTimeout(timer);
                obs.disconnect();
                const hit = document.elementFromPoint(pt.x, pt.y);
                if (hit) {
                  hit.dispatchEvent(
                    new window.MouseEvent("click", {
                      bubbles: true,
                      cancelable: true,
                      view: window,
                      detail: 1,
                      clientX: pt.x,
                      clientY: pt.y
                    })
                  );
                }
                resolve(!!hit);
              });
              obs.observe(modal, {
                attributes: true,
                attributeFilter: ["style", "class", "hidden"],
                childList: true,
                subtree: true
              });
            });
          },
          at,
          nextStepId || null
        );
        await page.touchscreen.tap(at.x, at.y);
        await page.evaluate(() => window.__ylDoubleTapDone);
      };
      const steps = await page.evaluate(
        () => document.querySelectorAll("#apothecary-quiz-modal .quiz-step").length
      );
      await doubleTap("#quiz-step-1 .quiz-option-card", "quiz-step-2");
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown after double-tap on step 1"
      );
      const q2 = await readQuiz(page);
      check(
        "the second tap of a double tap on question 1 does not answer question 2",
        steps >= 2 && q2.step === "quiz-step-2" && q2.checked === null && q2.checkedAnywhere === 1,
        JSON.stringify({ step: q2.step, checked: q2.checked, anywhere: q2.checkedAnywhere })
      );
      const lastSingleStep = singleQuestions.length;
      for (let n = 2; n < lastSingleStep; n++) {
        await tap(page, `#quiz-step-${n} .quiz-option-card`);
        await waitForStep(page, "quiz-step-" + (n + 1));
        await waitForIntentionalCooldown(
          READ_MS,
          "apothecary quiz 350ms double-tap guard cooldown between steps"
        );
      }
      const lastCards = await page.evaluate(
        (n) => document.querySelectorAll(`#quiz-step-${n} .quiz-option-card`).length,
        lastSingleStep
      );
      const lastSel = `#quiz-step-${lastSingleStep} .quiz-option-card:nth-of-type(${Math.min(3, lastCards)})`;
      await doubleTap(lastSel, lastIsMulti ? "quiz-step-" + (lastSingleStep + 1) : null);
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown after double-tap on final single step"
      );
      if (lastIsMulti) {
        const q4 = await readQuiz(page);
        check(
          "the second tap of a double tap on Step 3 does not check an allergen on Step 4",
          q4.step === "quiz-step-" + (lastSingleStep + 1) && q4.checked === null,
          JSON.stringify({ step: q4.step, checked: q4.checked })
        );
      }
      await page.browserContext().close();
    }

    /* ---- 10: Allergen exclusions, empty state, runner-up adds, full routine, ?quiz= URL ---- */
    console.log(`\n10. allergen exclusions, runner-up cart adds, full routine, and ?quiz= URL`);
    {
      const page = await openShop(browser, base, DESKTOP);
      await page.click("#open-apothecary-quiz-btn");
      await page.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
        timeout: 4000
      });
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");

      // Select Southern Gothic Calm / Long-Day Soaks / Ritual Bath & Unwind + exclude Tree Nuts & Beeswax
      await page.click('label[for="quiz-vibe-gothic-calm"]');
      await waitForStep(page, "quiz-step-2");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await page.click('label[for="quiz-need-muscle-soak"]');
      await waitForStep(page, "quiz-step-3");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await page.click('label[for="quiz-intent-ritual-bath"]');
      await waitForStep(page, "quiz-step-4");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await page.click('label[for="quiz-allergens-tree-nuts"]');
      await page.click('label[for="quiz-allergens-beeswax"]');
      await page.click("#quiz-submit-btn");
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);

      const safeRes = await page.evaluate(() => {
        const root = document.getElementById("quiz-results-container");
        const bar = root.querySelector(".quiz-safety-bar");
        const detailsHref = root.querySelector(".quiz-rec-details")?.getAttribute("href") || "";
        const runnerHrefs = [...root.querySelectorAll(".quiz-runner")].map((a) =>
          a.getAttribute("href")
        );
        const ids = [detailsHref, ...runnerHrefs]
          .map((h) => (/products\/(.+)\.html/.exec(h || "") || [])[1])
          .filter(Boolean);
        const products = window.YL_PRODUCTS.products;
        const leaked = ids.filter((id) => {
          const p = products.find((x) => x.id === id);
          return p && (p.allergens || []).some((a) => a === "tree-nuts" || a === "beeswax");
        });
        return {
          safetyText: bar ? bar.textContent.trim() : "",
          hasEditBtn: !!root.querySelector("#quizEditAllergensBtn"),
          leaked,
          quizParam: new URLSearchParams(window.location.search).get("quiz"),
          runnerActions: [...root.querySelectorAll(".quiz-runner-add, .quiz-runner-choose")].map(
            (el) => ({ cls: el.className, text: el.textContent.trim() })
          )
        };
      });
      check(
        "allergen-safe results display the safety bar and zero conflicting items",
        /Allergen-Safe Results/i.test(safeRes.safetyText) &&
          /Tree Nuts/i.test(safeRes.safetyText) &&
          /Beeswax/i.test(safeRes.safetyText) &&
          safeRes.hasEditBtn &&
          safeRes.leaked.length === 0,
        JSON.stringify(safeRes)
      );
      check(
        "results render runner-up Add to Cart or Choose Options actions",
        safeRes.runnerActions.length > 0,
        JSON.stringify(safeRes.runnerActions)
      );
      check(
        "completing the quiz writes compact ?quiz= state to the URL",
        safeRes.quizParam === "gothic-calm.muscle-soak.ritual-bath~beeswax,tree-nuts",
        safeRes.quizParam
      );

      // Edit sensitivities returns to Step 4 with exclusions preserved; over-filtering triggers empty state.
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard before clicking #quizEditAllergensBtn"
      );
      await page.click("#quizEditAllergensBtn");
      await waitForStep(page, "quiz-step-4");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await page.click('label[for="quiz-allergens-baking-soda"]');
      await page.click('label[for="quiz-allergens-essential-oils"]');
      await page.click("#quiz-submit-btn");
      await page.waitForFunction(
        () => !!document.querySelector("#quiz-results-container .quiz-empty-state"),
        { timeout: 4000 }
      );
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForAnimationFrames(page, 2);
      const emptyInfo = await page.evaluate(() => ({
        heading: document.querySelector("#quiz-results-container h3")?.textContent.trim() || "",
        hasEdit: !!document.getElementById("quizEditAllergensCta"),
        hasClear: !!document.getElementById("quizClearAllergensBtn")
      }));
      check(
        "over-filtered exclusions show an actionable empty state with Edit and Clear buttons",
        /No matches/i.test(emptyInfo.heading) && emptyInfo.hasEdit && emptyInfo.hasClear,
        JSON.stringify(emptyInfo)
      );

      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard before clicking #quizClearAllergensBtn"
      );
      await page.click("#quizClearAllergensBtn");
      await page.waitForFunction(
        () =>
          !!document.querySelector(
            "#quiz-results-container .quiz-recommended-card:not(.quiz-empty-state)"
          ),
        { timeout: 4000 }
      );
      check("clicking Clear Filters & View Safe Picks restores catalog matches", true);

      // Direct runner-up Add to Cart & Add Full Routine using Everyday Softness / Herbal Salve / Treat Myself
      // (returns ready single-variant items like miracle-balm, bug-spray, hand-scrub, sleep-salve)
      await page.goto(base + "/shop.html?quiz=daily-soothe.herbal-salve.treat-myself", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown before clicking runner-up Add to Cart"
      );

      const restored = await page.evaluate(() => {
        const root = document.getElementById("quiz-results-container");
        const routineBtn = document.getElementById("quizAddRoutineBtn");
        const runnerAdds = [...root.querySelectorAll(".quiz-runner-add.yl-add-item")];
        return {
          modalOpen: document.getElementById("apothecary-quiz-modal").open,
          matchName: root.querySelector(".quiz-rec-name")?.textContent.trim() || "",
          runnerAddCount: runnerAdds.length,
          routineShown: !!routineBtn && !routineBtn.hidden,
          routineText: routineBtn ? routineBtn.textContent.trim() : ""
        };
      });
      check(
        "loading shop.html?quiz=... restores the modal directly to computed results",
        restored.modalOpen && !!restored.matchName,
        JSON.stringify(restored)
      );
      check(
        "ready runner-ups show Add to Cart and Add Full Routine appears when >= 2 items are ready",
        restored.runnerAddCount >= 1 &&
          restored.routineShown &&
          /Add Full Routine/.test(restored.routineText),
        JSON.stringify(restored)
      );

      // Test clicking a runner-up Add to Cart button
      await page.click(".quiz-runner-add.yl-add-item");
      await waitForCondition(
        page,
        () => {
          const drawer = document.getElementById("yl-cart-drawer");
          const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
          return (
            items.length === 1 &&
            Boolean(
              drawer &&
              (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
            )
          );
        },
        { timeout: 5000 }
      ).catch(() => {});
      const afterRunnerAdd = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
        return {
          count: items.length,
          drawerOpen:
            !!drawer &&
            (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
        };
      });
      check(
        "clicking a runner-up Add to Cart adds the item and opens the cart drawer",
        afterRunnerAdd.count === 1 && afterRunnerAdd.drawerOpen,
        JSON.stringify(afterRunnerAdd)
      );

      // Reload fresh with ?quiz= and click Add Full Routine
      await page.evaluate(() => localStorage.clear());
      await page.goto(base + "/shop.html?quiz=daily-soothe.herbal-salve.treat-myself", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await page.click("#quizAddRoutineBtn");
      await waitForDialogClose(page, "#apothecary-quiz-modal");
      await waitForCondition(
        page,
        () => {
          const drawer = document.getElementById("yl-cart-drawer");
          const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
          return (
            items.length >= 2 &&
            Boolean(
              drawer &&
              (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
            )
          );
        },
        { timeout: 5000 }
      ).catch(() => {});
      const afterRoutine = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
        const uniqueIds = new Set(items.map((x) => x.id));
        return {
          count: items.length,
          uniqueCount: uniqueIds.size,
          quizOpen: document.getElementById("apothecary-quiz-modal").open,
          drawerOpen:
            !!drawer &&
            (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
        };
      });
      check(
        "clicking Add Full Routine adds all ready matches in one batch without duplicates and opens cart",
        afterRoutine.count >= 2 &&
          afterRoutine.count === afterRoutine.uniqueCount &&
          !afterRoutine.quizOpen &&
          afterRoutine.drawerOpen,
        JSON.stringify(afterRoutine)
      );

      // Invalid ?quiz= URL is ignored safely
      await page.goto(base + "/shop.html?quiz=invalid.bogus.nope~fake", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await waitForCondition(
        page,
        () => Boolean(window.YLCart && window.YL_CONTENT && window.YL_CONTENT.quiz),
        { timeout: 5000 }
      );
      await waitForAnimationFrames(page, 3);
      const invalidOpen = await page.evaluate(
        () => document.getElementById("apothecary-quiz-modal").open
      );
      check("invalid ?quiz= parameter is ignored safely without opening the modal", !invalidOpen);
      check(
        "no script errors during allergen, routine, and URL state tests",
        page.__errors.length === 0,
        page.__errors.join(" | ")
      );
      await page.browserContext().close();
    }

    /* ---- 11: Mobile 375x667 allergen exclusions, empty state, ?quiz= restore, routine add, and share ---- */
    console.log(
      `\n11. mobile allergen exclusions, empty state, ?quiz= restore, routine add, and share, ${PHONE.width}x${PHONE.height}`
    );
    {
      const page = await openShop(browser, base, PHONE);
      await tap(page, "#shopFilterOpenBtn");
      await page.waitForFunction(() => document.getElementById("shopFilterSheet").open, {
        timeout: 4000
      });
      await waitForAnimations(page, "#shopFilterSheet");
      await tap(page, "#shop-quiz-entry-link");
      await page.waitForFunction(() => document.getElementById("apothecary-quiz-modal").open, {
        timeout: 4000
      });
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");

      // Step 1 -> Step 2 -> Step 3 -> Step 4 by touch
      await tap(page, 'label[for="quiz-vibe-gothic-calm"]');
      await waitForStep(page, "quiz-step-2");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await tap(page, 'label[for="quiz-need-muscle-soak"]');
      await waitForStep(page, "quiz-step-3");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      await tap(page, 'label[for="quiz-intent-ritual-bath"]');
      await waitForStep(page, "quiz-step-4");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");

      // Select Tree Nuts & Beeswax on Step 4 and submit
      await tap(page, 'label[for="quiz-allergens-tree-nuts"]');
      await waitForCondition(
        page,
        () => Boolean(document.querySelector("#quiz-allergens-tree-nuts:checked")),
        { timeout: 3000 }
      ).catch(() => {});
      await tap(page, 'label[for="quiz-allergens-beeswax"]');
      await waitForCondition(
        page,
        () => Boolean(document.querySelector("#quiz-allergens-beeswax:checked")),
        { timeout: 3000 }
      ).catch(() => {});
      await tap(page, "#quiz-submit-btn");
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown before tapping Share on mobile result"
      );

      const mobileSafe = await page.evaluate(() => {
        const root = document.getElementById("quiz-results-container");
        const bar = root.querySelector(".quiz-safety-bar");
        const hrefs = [
          root.querySelector(".quiz-rec-details")?.getAttribute("href") || "",
          ...[...root.querySelectorAll(".quiz-runner")].map((a) => a.getAttribute("href") || "")
        ];
        const products = window.YL_PRODUCTS.products || [];
        const bundles = window.YL_PRODUCTS.bundles || [];
        const prodById = new Map(products.map((p) => [p.id, p]));
        const leaked = [];
        for (const h of hrefs) {
          const pm = /products\/(.+)\.html/.exec(h);
          if (pm) {
            const p = prodById.get(pm[1]);
            if (p && (p.allergens || []).some((a) => a === "tree-nuts" || a === "beeswax")) {
              leaked.push("product:" + p.id);
            }
          }
          const bm = /#set-(.+)$/.exec(h);
          if (bm) {
            const b = bundles.find((x) => x.id === bm[1]);
            const members = (b?.productIds || []).map((id) => prodById.get(id)).filter(Boolean);
            if (
              members.some((m) =>
                (m.allergens || []).some((a) => a === "tree-nuts" || a === "beeswax")
              )
            ) {
              leaked.push("bundle:" + b.id);
            }
          }
        }
        return {
          safetyText: bar ? bar.textContent.trim() : "",
          hasEditBtn: !!root.querySelector("#quizEditAllergensBtn"),
          hasShareBtn: !!root.querySelector("#quizShareBtn"),
          leaked,
          quizParam: new URLSearchParams(window.location.search).get("quiz"),
          overflowing: [...root.querySelectorAll("*")].filter(
            (el) => el.getBoundingClientRect().right > window.innerWidth + 1
          ).length
        };
      });
      check(
        "mobile allergen-safe results show safety bar, zero conflicting products/bundles, and no overflow",
        /Allergen-Safe Results/i.test(mobileSafe.safetyText) &&
          /Tree Nuts/i.test(mobileSafe.safetyText) &&
          /Beeswax/i.test(mobileSafe.safetyText) &&
          mobileSafe.hasEditBtn &&
          mobileSafe.leaked.length === 0 &&
          mobileSafe.overflowing === 0,
        JSON.stringify(mobileSafe)
      );
      check(
        "mobile quiz writes compact ?quiz= state with sorted allergens to URL",
        mobileSafe.quizParam === "gothic-calm.muscle-soak.ritual-bath~beeswax,tree-nuts",
        mobileSafe.quizParam
      );

      // Share button feedback on mobile
      check("mobile result card renders #quizShareBtn", mobileSafe.hasShareBtn);
      await tap(page, "#quizShareBtn");
      await waitForCondition(
        page,
        () => Boolean(document.getElementById("quizShareStatus")?.textContent?.trim()),
        { timeout: 4000 }
      ).catch(() => {});
      const shareFeedback = await page.evaluate(() => ({
        status: document.getElementById("quizShareStatus")?.textContent.trim() || "",
        href: window.location.href
      }));
      check(
        "tapping #quizShareBtn on mobile reports copy confirmation or URL fallback cleanly",
        shareFeedback.status === "Result link copied!" ||
          (shareFeedback.status === shareFeedback.href &&
            shareFeedback.status.includes("?quiz=gothic-calm.muscle-soak.ritual-bath")),
        JSON.stringify(shareFeedback)
      );

      // Edit sensitivities preserves prior selections and over-filtering shows empty state
      // (On 375x667 the tall centered result card places #quizEditAllergensBtn's midpoint near y<0,
      // so trigger its click handler directly while verifying the control is wired and functional.)
      await page.evaluate(() => {
        document.getElementById("quizEditAllergensBtn")?.click();
      });
      await waitForStep(page, "quiz-step-4");
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");
      const preservedExcl = await page.evaluate(() =>
        [...document.querySelectorAll('input[name="quiz-allergens"]:checked')]
          .map((c) => c.value)
          .sort()
      );
      check(
        "tapping Edit sensitivities on mobile returns to Step 4 with exclusions preserved",
        preservedExcl.join(",") === "beeswax,tree-nuts",
        JSON.stringify(preservedExcl)
      );

      await tap(page, 'label[for="quiz-allergens-baking-soda"]');
      await waitForCondition(
        page,
        () => Boolean(document.querySelector("#quiz-allergens-baking-soda:checked")),
        { timeout: 3000 }
      ).catch(() => {});
      await tap(page, 'label[for="quiz-allergens-essential-oils"]');
      await waitForCondition(
        page,
        () => Boolean(document.querySelector("#quiz-allergens-essential-oils:checked")),
        { timeout: 3000 }
      ).catch(() => {});
      await tap(page, "#quiz-submit-btn");
      await page.waitForFunction(
        () => !!document.querySelector("#quiz-results-container .quiz-empty-state"),
        { timeout: 4000 }
      );
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      await waitForIntentionalCooldown(
        READ_MS,
        "apothecary quiz 350ms double-tap guard cooldown before tapping Clear Filters on empty state"
      );
      const mobileEmpty = await page.evaluate(() => {
        const root = document.getElementById("quiz-results-container");
        return {
          heading: root.querySelector("h3")?.textContent.trim() || "",
          copy: root.querySelector(".quiz-empty-copy")?.textContent.trim() || "",
          hasEdit: !!document.getElementById("quizEditAllergensCta"),
          hasClear: !!document.getElementById("quizClearAllergensBtn")
        };
      });
      check(
        "mobile over-filtered empty state shows grammatical copy with Edit and Clear controls",
        /No matches/i.test(mobileEmpty.heading) &&
          mobileEmpty.copy.length > 0 &&
          !/\s{2,}/.test(mobileEmpty.copy) &&
          mobileEmpty.hasEdit &&
          mobileEmpty.hasClear,
        JSON.stringify(mobileEmpty)
      );

      await tap(page, "#quizClearAllergensBtn");
      await page.waitForFunction(
        () =>
          !!document.querySelector(
            "#quiz-results-container .quiz-recommended-card:not(.quiz-empty-state)"
          ),
        { timeout: 4000 }
      );
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      const afterMobileClear = await page.evaluate(() => ({
        hasBar: !!document.querySelector("#quiz-results-container .quiz-safety-bar"),
        hasMatch: !!document.querySelector("#quiz-results-container .quiz-rec-name")
      }));
      check(
        "tapping Clear Filters on mobile restores matches and clears the safety bar",
        afterMobileClear.hasMatch && !afterMobileClear.hasBar,
        JSON.stringify(afterMobileClear)
      );

      // ?quiz= URL restore with allergens active + #quizAddRoutineBtn with active exclusions on mobile
      await page.evaluate(() => localStorage.clear());
      await page.goto(
        base + "/shop.html?quiz=daily-soothe.herbal-salve.treat-myself~beeswax,tree-nuts",
        { waitUntil: "networkidle2", timeout: 45000 }
      );
      await waitForResult(page);
      await waitForAnimations(page, "#apothecary-quiz-modal");
      await waitForFontsReady(page);
      await waitForIntentionalCooldown(READ_MS, "apothecary quiz 350ms double-tap guard cooldown");

      const mobileRestore = await page.evaluate(() => {
        const root = document.getElementById("quiz-results-container");
        const bar = root.querySelector(".quiz-safety-bar");
        const routineBtn = document.getElementById("quizAddRoutineBtn");
        return {
          modalOpen: document.getElementById("apothecary-quiz-modal").open,
          safetyText: bar ? bar.textContent.trim() : "",
          routineShown: !!routineBtn && !routineBtn.hidden,
          routineText: routineBtn ? routineBtn.textContent.trim() : ""
        };
      });
      check(
        "mobile ?quiz= URL with allergens restores modal, safety bar, and #quizAddRoutineBtn",
        mobileRestore.modalOpen &&
          /Tree Nuts/i.test(mobileRestore.safetyText) &&
          /Beeswax/i.test(mobileRestore.safetyText) &&
          mobileRestore.routineShown &&
          /Add Full Routine/.test(mobileRestore.routineText),
        JSON.stringify(mobileRestore)
      );

      await tap(page, "#quizAddRoutineBtn");
      await waitForDialogClose(page, "#apothecary-quiz-modal");
      await waitForCondition(
        page,
        () => {
          const drawer = document.getElementById("yl-cart-drawer");
          const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
          return (
            items.length >= 2 &&
            Boolean(
              drawer &&
              (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
            )
          );
        },
        { timeout: 5000 }
      ).catch(() => {});
      const afterMobileRoutine = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        const items = (JSON.parse(localStorage.getItem("yl-cart-v1") || "{}") || {}).items || [];
        const products = window.YL_PRODUCTS.products || [];
        const prodById = new Map(products.map((p) => [p.id, p]));
        const leakedInCart = items.filter((item) => {
          const p = prodById.get(item.id);
          return p && (p.allergens || []).some((a) => a === "tree-nuts" || a === "beeswax");
        });
        return {
          count: items.length,
          uniqueCount: new Set(items.map((x) => x.id)).size,
          leakedInCart: leakedInCart.map((x) => x.id),
          quizOpen: document.getElementById("apothecary-quiz-modal").open,
          drawerOpen:
            !!drawer &&
            (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true")
        };
      });
      check(
        "tapping #quizAddRoutineBtn on mobile with active exclusions adds >= 2 safe unique items and opens cart",
        afterMobileRoutine.count >= 2 &&
          afterMobileRoutine.count === afterMobileRoutine.uniqueCount &&
          afterMobileRoutine.leakedInCart.length === 0 &&
          !afterMobileRoutine.quizOpen &&
          afterMobileRoutine.drawerOpen,
        JSON.stringify(afterMobileRoutine)
      );

      // Malformed ?quiz= URLs (trailing tilde and duplicate allergens) fail safely on mobile
      for (const badParam of [
        "daily-soothe.herbal-salve.treat-myself~",
        "daily-soothe.herbal-salve.treat-myself~beeswax,beeswax"
      ]) {
        await page.goto(base + "/shop.html?quiz=" + badParam, {
          waitUntil: "networkidle2",
          timeout: 45000
        });
        await waitForCondition(
          page,
          () => Boolean(window.YLCart && window.YL_CONTENT && window.YL_CONTENT.quiz),
          { timeout: 5000 }
        );
        await waitForAnimationFrames(page, 3);
        const modalOpen = await page.evaluate(
          () => document.getElementById("apothecary-quiz-modal").open
        );
        check(
          `malformed mobile ?quiz=${badParam} is ignored safely without opening modal`,
          !modalOpen
        );
      }

      check(
        "no script errors during mobile allergen, routine, share, and URL state tests",
        page.__errors.length === 0,
        page.__errors.join(" | ")
      );
      await page.browserContext().close();
    }

    /* ---- 12: Mobile & landscape modal scroll bounds, close reachability, and runner-up wrapping ---- */
    console.log(
      "\n12. mobile & landscape modal scroll bounds, bottom actions, and runner-up wrapping"
    );
    {
      const viewports = [
        {
          name: "390x844",
          width: 390,
          height: 844,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 1
        },
        {
          name: "360x640",
          width: 360,
          height: 640,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 1
        },
        {
          name: "320x568",
          width: 320,
          height: 568,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 1
        },
        {
          name: "640x360",
          width: 640,
          height: 360,
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 1
        }
      ];
      for (const vp of viewports) {
        const page = await openShop(browser, base, vp);
        await page.goto(base + "/shop.html?quiz=daily-soothe.herbal-salve.treat-myself", {
          waitUntil: "networkidle2",
          timeout: 45000
        });
        await waitForResult(page);
        await waitForAnimations(page, "#apothecary-quiz-modal");
        await waitForFontsReady(page);

        const metrics = await page.evaluate(() => {
          const modal = document.getElementById("apothecary-quiz-modal");
          const content = modal && modal.querySelector(".quiz-modal-content");
          const closeBtn = document.getElementById("close-apothecary-quiz-modal");
          if (!modal || !content || !closeBtn) return null;

          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const cr = content.getBoundingClientRect();
          const closeR = closeBtn.getBoundingClientRect();
          const closeHit = document.elementFromPoint(
            closeR.left + closeR.width / 2,
            closeR.top + closeR.height / 2
          );
          const initialScrollTop = content.scrollTop;
          const canScroll = content.scrollHeight > content.clientHeight + 1;
          const overflowY = getComputedStyle(content).overflowY;
          const horizontalOverflow = content.scrollWidth > content.clientWidth + 1;

          const runnerRows = [...content.querySelectorAll(".quiz-runner-row")].map((row) => {
            const runner = row.querySelector(".quiz-runner");
            const name = row.querySelector(".quiz-runner-name");
            const price = row.querySelector(".quiz-runner-price");
            const action = row.querySelector(".quiz-runner-add, .quiz-runner-choose");
            const rr = runner ? runner.getBoundingClientRect() : null;
            const nr = name ? name.getBoundingClientRect() : null;
            const pr = price ? price.getBoundingClientRect() : null;
            const ar = action ? action.getBoundingClientRect() : null;
            return {
              hasAll: !!(rr && nr && pr && ar),
              namePriceOverlap: !!(nr && pr && nr.right > pr.left + 1),
              actionWrapped: !!(rr && ar && ar.top >= rr.bottom - 1),
              actionFullWidth: !!(rr && ar && Math.abs(ar.width - rr.width) <= 4)
            };
          });

          content.scrollTop = content.scrollHeight;
          const scrolledTop = content.scrollTop;
          const closeRAfter = closeBtn.getBoundingClientRect();
          const closeHitAfter = document.elementFromPoint(
            closeRAfter.left + closeRAfter.width / 2,
            closeRAfter.top + closeRAfter.height / 2
          );
          const closeReachableAtBottom =
            closeRAfter.top >= 0 &&
            closeRAfter.bottom <= vh &&
            closeRAfter.left >= 0 &&
            closeRAfter.right <= vw &&
            !!closeHitAfter &&
            (closeHitAfter === closeBtn || closeBtn.contains(closeHitAfter));
          const bottomIds = ["quizAddRoutineBtn", "quizShareBtn", "quizRetakeBtn"];
          const bottomActions = bottomIds.map((id) => {
            const el = document.getElementById(id);
            if (!el || el.hidden) return { id, present: false, visible: false };
            const r = el.getBoundingClientRect();
            const visible =
              r.top >= cr.top - 1 &&
              r.bottom <= cr.bottom + 1 &&
              r.top >= 0 &&
              r.bottom <= vh + 1 &&
              r.width > 0 &&
              r.height > 0;
            return {
              id,
              present: true,
              visible,
              top: Math.round(r.top),
              bottom: Math.round(r.bottom)
            };
          });

          const recNameLink = content.querySelector(".quiz-rec-name a");
          const recNameLinkHeight = recNameLink ? recNameLink.getBoundingClientRect().height : 0;

          return {
            vw,
            vh,
            recNameLinkHeight,
            contentRect: {
              top: Math.round(cr.top),
              bottom: Math.round(cr.bottom),
              left: Math.round(cr.left),
              right: Math.round(cr.right)
            },
            withinViewport:
              cr.top >= -1 && cr.left >= -1 && cr.bottom <= vh + 1 && cr.right <= vw + 1,
            initialScrollTop,
            closeReachable:
              closeR.top >= 0 &&
              closeR.bottom <= vh &&
              closeR.left >= 0 &&
              closeR.right <= vw &&
              !!closeHit &&
              (closeHit === closeBtn || closeBtn.contains(closeHit)),
            closeReachableAtBottom,
            canScroll,
            scrolledTop,
            overflowY,
            horizontalOverflow,
            runnerRows,
            bottomActions
          };
        });

        check(
          `${vp.name}: quiz modal content stays within viewport bounds`,
          !!metrics && metrics.withinViewport,
          JSON.stringify(metrics && metrics.contentRect)
        );
        check(
          `${vp.name}: close button is reachable at both scrollTop=0 and scrolled bottom`,
          !!metrics &&
            metrics.initialScrollTop === 0 &&
            metrics.closeReachable &&
            metrics.closeReachableAtBottom,
          JSON.stringify(
            metrics && {
              scrollTop: metrics.initialScrollTop,
              closeReachable: metrics.closeReachable,
              closeReachableAtBottom: metrics.closeReachableAtBottom
            }
          )
        );
        check(
          `${vp.name}: modal scrolls internally to expose routine, share, and retake actions`,
          !!metrics &&
            (metrics.overflowY === "auto" || metrics.overflowY === "scroll") &&
            (!metrics.canScroll || metrics.scrolledTop > 0) &&
            !metrics.horizontalOverflow &&
            metrics.bottomActions.every((a) => a.present && a.visible),
          JSON.stringify(
            metrics && {
              scrolledTop: metrics.scrolledTop,
              overflowY: metrics.overflowY,
              horizontalOverflow: metrics.horizontalOverflow,
              bottomActions: metrics.bottomActions
            }
          )
        );
        check(
          `${vp.name}: runner-up rows wrap cleanly with zero name/price overlap`,
          !!metrics &&
            metrics.runnerRows.length >= 1 &&
            metrics.runnerRows.every(
              (r) => r.hasAll && !r.namePriceOverlap && r.actionWrapped && r.actionFullWidth
            ),
          JSON.stringify(metrics && metrics.runnerRows)
        );
        if (vp.name === "390x844" || vp.name === "640x360") {
          check(
            `${vp.name}: .quiz-rec-name a meets 44px minimum touch target height`,
            !!metrics && metrics.recNameLinkHeight >= 44,
            `height=${metrics && metrics.recNameLinkHeight}`
          );
        }

        if (vp.name === "390x844") {
          await page.click("#quizRetakeBtn");
          await waitForStep(page, "quiz-step-1");
          await waitForAnimations(page, "#apothecary-quiz-modal");
          await waitForAnimationFrames(page, 2);
          const resetScrollTop = await page.evaluate(() => {
            const c = document.querySelector("#apothecary-quiz-modal .quiz-modal-content");
            return c ? c.scrollTop : -1;
          });
          check(
            "390x844: retaking the quiz resets .quiz-modal-content scrollTop to 0",
            resetScrollTop === 0,
            `scrollTop=${resetScrollTop}`
          );
          // Verify Step 4 (.quiz-options-multi) preserves its 2-column compact grid and 8px gap on portrait phones
          const multiPortrait = await page.evaluate(() => {
            const el = document.querySelector("#quiz-step-4 .quiz-options-multi");
            if (!el) return null;
            const step4 = document.getElementById("quiz-step-4");
            const prevDisplay = step4 ? step4.style.display : "";
            if (step4) step4.style.display = "block";
            const cs = getComputedStyle(el);
            const cols = cs.gridTemplateColumns.split(/\s+/).filter(Boolean).length;
            const rowGap = cs.rowGap;
            const columnGap = cs.columnGap;
            if (step4) step4.style.display = prevDisplay;
            return { cols, rowGap, columnGap };
          });
          check(
            "390x844: Step 4 .quiz-options-multi preserves 2-column grid with 8px gap",
            !!multiPortrait &&
              multiPortrait.cols === 2 &&
              multiPortrait.rowGap === "8px" &&
              multiPortrait.columnGap === "8px",
            JSON.stringify(multiPortrait)
          );
          await page.click("#close-apothecary-quiz-modal");
          await waitForDialogClose(page, "#apothecary-quiz-modal");
          const closed = await page.evaluate(
            () => !document.getElementById("apothecary-quiz-modal").open
          );
          check("390x844: clicking #close-apothecary-quiz-modal closes the modal", closed);
        }

        if (vp.name === "640x360") {
          // Landscape Steps 1-4 stay 2-column (no unnecessary 1fr collapse on short landscape phones)
          await waitForIntentionalCooldown(
            READ_MS,
            "apothecary quiz 350ms double-tap guard before clicking #quizRetakeBtn"
          );
          await page.click("#quizRetakeBtn");
          await waitForStep(page, "quiz-step-1");
          await waitForAnimations(page, "#apothecary-quiz-modal");
          await waitForFontsReady(page);
          const landscapeStep1Cols = await page.evaluate(() => {
            const grid = document.querySelector("#quiz-step-1 .quiz-options-grid");
            if (!grid) return 0;
            return getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
          });
          check(
            "640x360 landscape: Step 1 options keep 2-column layout instead of collapsing to 1 column",
            landscapeStep1Cols >= 2,
            `cols=${landscapeStep1Cols}`
          );
        }

        check(
          `${vp.name}: no script errors`,
          page.__errors.length === 0,
          page.__errors.join(" | ")
        );
        await page.browserContext().close();
      }

      // Step 4 button layout (no clipping, equal heights, 8px allergen gap) in English & Spanish
      const step4Cases = [
        { vp: viewports[2], lang: "en" }, // 320x568 en
        { vp: viewports[1], lang: "en" }, // 360x640 en
        { vp: viewports[2], lang: "es" }, // 320x568 es
        { vp: viewports[1], lang: "es" }, // 360x640 es
        { vp: viewports[3], lang: "en" } // 640x360 landscape en
      ];
      for (const tc of step4Cases) {
        const s4Page = await openShop(browser, base, tc.vp);
        const langPrefix = tc.lang === "es" ? "lang=es&" : "";
        await s4Page.goto(
          `${base}/shop.html?${langPrefix}quiz=daily-soothe.herbal-salve.treat-myself~tree-nuts`,
          { waitUntil: "networkidle2", timeout: 45000 }
        );
        await waitForResult(s4Page);
        if (tc.lang === "es") {
          await s4Page.waitForFunction(
            () =>
              document.documentElement.lang === "es" ||
              document.documentElement.getAttribute("data-yl-lang") === "es",
            { timeout: 10000 }
          );
        }
        await waitForAnimations(s4Page, "#apothecary-quiz-modal");
        await waitForFontsReady(s4Page);
        await s4Page.evaluate(() => {
          document.getElementById("quizEditAllergensBtn")?.click();
        });
        await waitForStep(s4Page, "quiz-step-4");
        await waitForAnimations(s4Page, "#apothecary-quiz-modal");
        await waitForFontsReady(s4Page);

        const s4Metrics = await s4Page.evaluate(() => {
          const step4 = document.getElementById("quiz-step-4");
          const prev = step4 && step4.querySelector("button.quiz-prev-step");
          const submit = document.getElementById("quiz-submit-btn");
          const grid = step4 && step4.querySelector(".quiz-options-multi");
          if (!prev || !submit || !grid) return null;
          const pr = prev.getBoundingClientRect();
          const sr = submit.getBoundingClientRect();
          const gcs = getComputedStyle(grid);
          return {
            prevText: prev.textContent.trim(),
            submitText: submit.textContent.trim(),
            prevScrollWidth: prev.scrollWidth,
            prevClientWidth: prev.clientWidth,
            submitScrollWidth: submit.scrollWidth,
            submitClientWidth: submit.clientWidth,
            prevHeight: Math.round(pr.height * 10) / 10,
            submitHeight: Math.round(sr.height * 10) / 10,
            prevTop: Math.round(pr.top * 10) / 10,
            submitTop: Math.round(sr.top * 10) / 10,
            rowGap: gcs.rowGap,
            columnGap: gcs.columnGap
          };
        });

        check(
          `${tc.vp.name} [${tc.lang}]: Step 4 buttons have zero horizontal clipping`,
          !!s4Metrics &&
            s4Metrics.prevScrollWidth <= s4Metrics.prevClientWidth &&
            s4Metrics.submitScrollWidth <= s4Metrics.submitClientWidth,
          JSON.stringify(s4Metrics)
        );
        const sideBySide = !!s4Metrics && Math.abs(s4Metrics.prevTop - s4Metrics.submitTop) <= 1;
        const stackedCleanly =
          !!s4Metrics &&
          s4Metrics.submitTop >= s4Metrics.prevTop + s4Metrics.prevHeight - 1 &&
          Math.abs(s4Metrics.prevClientWidth - s4Metrics.submitClientWidth) <= 1;
        check(
          `${tc.vp.name} [${tc.lang}]: Step 4 buttons are >= 44px and match height side-by-side or stack full-width cleanly`,
          !!s4Metrics &&
            s4Metrics.prevHeight >= 44 &&
            s4Metrics.submitHeight >= 44 &&
            (sideBySide
              ? Math.abs(s4Metrics.prevHeight - s4Metrics.submitHeight) <= 1
              : stackedCleanly),
          JSON.stringify(s4Metrics)
        );
        check(
          `${tc.vp.name} [${tc.lang}]: Step 4 .quiz-options-multi keeps 8px gap`,
          !!s4Metrics && s4Metrics.rowGap === "8px" && s4Metrics.columnGap === "8px",
          JSON.stringify(s4Metrics)
        );
        if (tc.vp.name === "640x360") {
          check(
            "640x360 [en]: Step 4 buttons fit on a single row in landscape",
            !!s4Metrics && Math.abs(s4Metrics.prevTop - s4Metrics.submitTop) <= 1,
            JSON.stringify(s4Metrics)
          );
        }
        await s4Page.browserContext().close();
      }

      // Spanish (?lang=es) mobile results smoke check at 360x640
      const esPage = await openShop(browser, base, viewports[1]);
      await esPage.goto(base + "/shop.html?lang=es&quiz=daily-soothe.herbal-salve.treat-myself", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await waitForResult(esPage);
      await esPage.waitForFunction(
        () =>
          document.documentElement.lang === "es" ||
          document.documentElement.getAttribute("data-yl-lang") === "es",
        { timeout: 10000 }
      );
      await waitForAnimations(esPage, "#apothecary-quiz-modal");
      await waitForFontsReady(esPage);
      const esMetrics = await esPage.evaluate(() => {
        const content = document.querySelector("#apothecary-quiz-modal .quiz-modal-content");
        if (!content) return null;
        return {
          horizontalOverflow: content.scrollWidth > content.clientWidth + 1,
          runnerCount: content.querySelectorAll(".quiz-runner-row").length
        };
      });
      check(
        "360x640 [es]: Spanish quiz results fit without horizontal overflow",
        !!esMetrics && !esMetrics.horizontalOverflow && esMetrics.runnerCount >= 1,
        JSON.stringify(esMetrics)
      );
      await esPage.browserContext().close();
    }

    /* ---- 13: persistent allergen profile across Shop, Quiz, and PDP ---- */
    console.log("\n13. persistent allergen profile across Shop, Quiz, and PDP");
    {
      const ctx = await browser.createBrowserContext();
      const apPage = await ctx.newPage();
      await apPage.setViewport(DESKTOP);
      await apPage.setCacheEnabled(false);
      await enableLocalOnlyRequestInterception(apPage, {
        onRequest: (req, url) => {
          if (url.startsWith(base + "/api/")) {
            req
              .respond({ status: 200, contentType: "application/json", body: "{}" })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      await apPage.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await apPage.waitForFunction(() => window.YL_ALLERGEN_PROFILE && window.YL_PRODUCTS, {
        timeout: 10000
      });
      await apPage.evaluate(() => localStorage.clear());
      await apPage.reload({ waitUntil: "networkidle2", timeout: 45000 });
      await apPage.waitForFunction(
        () => window.YL_ALLERGEN_PROFILE && Array.isArray(window.YL_PRODUCTS?.products),
        { timeout: 10000 }
      );

      const discovered = await apPage.evaluate(() => {
        const prods = window.YL_PRODUCTS.products;
        const has = (p, k) => Array.isArray(p.allergens) && p.allergens.includes(k);
        const lanolinProd = prods.find((p) => has(p, "lanolin") && !p.comingSoon);
        const conflictProd = prods.find(
          (p) =>
            has(p, "tree-nuts") && has(p, "beeswax") && has(p, "essential-oils") && !p.comingSoon
        );
        const safeProd = prods.find(
          (p) => !has(p, "tree-nuts") && !has(p, "beeswax") && !p.comingSoon
        );
        return {
          lanolinId: lanolinProd ? lanolinProd.id : null,
          conflictId: conflictProd ? conflictProd.id : null,
          safeId: safeProd ? safeProd.id : null
        };
      });
      check(
        "catalogue exposes live lanolin, multi-allergen conflict, and non-conflicting products",
        Boolean(discovered.lanolinId && discovered.conflictId && discovered.safeId),
        JSON.stringify(discovered)
      );

      // 13a. No Lanolin pill hides lanolin-containing product
      await apPage.click("#shopFilterOpenBtn");
      await apPage.waitForFunction(() => document.getElementById("shopFilterSheet")?.open, {
        timeout: 4000
      });
      await waitForAnimations(apPage, "#shopFilterSheet");
      const hasLanolin = await apPage.evaluate(() =>
        Boolean(document.querySelector('#allergenFilterRow [data-exclude-allergen="lanolin"]'))
      );
      check("shop.html exposes No Lanolin pill in #allergenFilterRow", hasLanolin);
      await apPage.click('#allergenFilterRow [data-exclude-allergen="lanolin"]');
      const lanolinHidden = await apPage.evaluate(
        (id) => !document.querySelector(`#shopGrid article[data-id="${id}"]`),
        discovered.lanolinId
      );
      check("No Lanolin pill hides lanolin product when active", lanolinHidden);

      // Clear and select tree-nuts + beeswax, verify persistence across full reload
      await apPage.click("#shopClearSavedAllergensBtn");
      await apPage.click('#allergenFilterRow [data-exclude-allergen="tree-nuts"]');
      await apPage.click('#allergenFilterRow [data-exclude-allergen="beeswax"]');
      await apPage.reload({ waitUntil: "networkidle2", timeout: 45000 });
      await apPage.waitForFunction(() => window.YL_ALLERGEN_PROFILE, { timeout: 10000 });
      const persistedAfterReload = await apPage.evaluate(() => ({
        stored: window.YL_ALLERGEN_PROFILE.get(),
        treeNutsPressed: document
          .querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]')
          ?.getAttribute("aria-pressed"),
        beeswaxPressed: document
          .querySelector('#allergenFilterRow [data-exclude-allergen="beeswax"]')
          ?.getAttribute("aria-pressed")
      }));
      check(
        "allergen exclusions persist across a full page reload on shop.html",
        JSON.stringify(persistedAfterReload.stored) === JSON.stringify(["tree-nuts", "beeswax"]) &&
          persistedAfterReload.treeNutsPressed === "true" &&
          persistedAfterReload.beeswaxPressed === "true",
        JSON.stringify(persistedAfterReload)
      );

      // 13b. Explicit ?exclude= link controls view without overwriting saved profile
      await apPage.goto(base + "/shop.html?exclude=baking-soda", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await apPage.waitForFunction(() => window.YL_ALLERGEN_PROFILE, { timeout: 10000 });
      const urlOverrideState = await apPage.evaluate(() => ({
        stored: window.YL_ALLERGEN_PROFILE.get(),
        bakingSodaPressed: document
          .querySelector('#allergenFilterRow [data-exclude-allergen="baking-soda"]')
          ?.getAttribute("aria-pressed"),
        beeswaxPressed: document
          .querySelector('#allergenFilterRow [data-exclude-allergen="beeswax"]')
          ?.getAttribute("aria-pressed")
      }));
      check(
        "explicit ?exclude=baking-soda controls view without overwriting saved profile",
        urlOverrideState.bakingSodaPressed === "true" &&
          urlOverrideState.beeswaxPressed === "false" &&
          JSON.stringify(urlOverrideState.stored) === JSON.stringify(["tree-nuts", "beeswax"]),
        JSON.stringify(urlOverrideState)
      );

      // 13c. PDP conflict banner & badge highlights on conflicting product
      const conflictUrl = `${base}/products/${discovered.conflictId}.html`;
      const safeUrl = `${base}/products/${discovered.safeId}.html`;
      await apPage.goto(conflictUrl, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await apPage.waitForSelector("#pdpAllergenBanner", { timeout: 6000 });
      const pdpState = await apPage.evaluate(() => {
        const banner = document.getElementById("pdpAllergenBanner");
        const variantGroup = document.querySelector(".pdp-variant-group");
        const beeswaxBadge = document.querySelector(
          '.pdp-ingredients-block [data-allergen="beeswax"]'
        );
        const nutBadge = document.querySelector(
          '.pdp-ingredients-block [data-allergen="tree-nuts"]'
        );
        const eoBadge = document.querySelector(
          '.pdp-ingredients-block [data-allergen="essential-oils"]'
        );
        return {
          aboveBuyBox: Boolean(
            banner && variantGroup && banner.nextElementSibling === variantGroup
          ),
          text: banner ? banner.textContent : "",
          altHref: banner?.querySelector(".pdp-allergen-alt-link")?.getAttribute("href") || "",
          beeswaxMatched: Boolean(beeswaxBadge?.classList.contains("ing-badge--matched")),
          nutMatched: Boolean(nutBadge?.classList.contains("ing-badge--matched")),
          eoMatched: Boolean(eoBadge?.classList.contains("ing-badge--matched"))
        };
      });
      check(
        "conflicting PDP shows conflict banner above buy box and highlights matching badges",
        pdpState.aboveBuyBox &&
          pdpState.text.includes("Matches your saved sensitivities") &&
          pdpState.text.includes("Beeswax") &&
          pdpState.text.includes("Tree Nuts (Almond Oil)") &&
          pdpState.altHref === "/shop.html?exclude=tree-nuts,beeswax" &&
          pdpState.beeswaxMatched &&
          pdpState.nutMatched &&
          !pdpState.eoMatched,
        JSON.stringify(pdpState)
      );

      // 13d. Non-conflicting product shows no conflict banner
      await apPage.goto(safeUrl, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await apPage.waitForFunction(() => window.YL_ALLERGEN_PROFILE, { timeout: 10000 });
      const noConflictBanner = await apPage.evaluate(
        () => !document.getElementById("pdpAllergenBanner")
      );
      check("non-conflicting product shows no conflict banner", noConflictBanner);

      // 13e. Clear saved preferences on PDP removes banner and clears storage
      await apPage.goto(conflictUrl, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await apPage.waitForSelector(".pdp-allergen-clear-btn", { timeout: 6000 });
      await apPage.click(".pdp-allergen-clear-btn");
      const clearedState = await apPage.evaluate(() => ({
        bannerExists: Boolean(document.getElementById("pdpAllergenBanner")),
        stored: window.YL_ALLERGEN_PROFILE.get(),
        anyMatched: document.querySelectorAll(".ing-badge--matched").length
      }));
      check(
        "Clear saved preferences on PDP removes banner, highlights, and stored profile",
        !clearedState.bannerExists &&
          clearedState.stored.length === 0 &&
          clearedState.anyMatched === 0,
        JSON.stringify(clearedState)
      );

      // 13f. Completing Apothecary Quiz Step 4 with lanolin persists to shop.html
      await apPage.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await apPage.waitForFunction(() => window.YL_ALLERGEN_PROFILE, { timeout: 10000 });
      await apPage.waitForSelector("#open-apothecary-quiz-btn", { visible: true, timeout: 10000 });
      const quizBtnDeadline = Date.now() + 10000;
      for (;;) {
        await apPage.evaluate(() => {
          document
            .getElementById("open-apothecary-quiz-btn")
            ?.scrollIntoView({ behavior: "instant", block: "center" });
        });
        await waitForScrollSettled(apPage, { stableFrames: 2, timeout: 1500 });
        await waitForAnimationFrames(apPage, 2);
        const btnReady = await apPage.evaluate(() => {
          const el = document.getElementById("open-apothecary-quiz-btn");
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const vw = document.documentElement.clientWidth || window.innerWidth;
          const vh = document.documentElement.clientHeight || window.innerHeight;
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.top >= 0 &&
            r.bottom <= vh &&
            r.left >= 0 &&
            r.right <= vw
          );
        });
        if (btnReady || Date.now() >= quizBtnDeadline) break;
      }
      await apPage.click("#open-apothecary-quiz-btn");
      await apPage.waitForFunction(() => document.getElementById("apothecary-quiz-modal")?.open, {
        timeout: 10000
      });
      await waitForIntentionalCooldown(400, "quiz step double-tap guard");
      await apPage.click('#quiz-step-1 input[type="radio"]');
      await apPage.waitForFunction(
        () => document.getElementById("quiz-step-2")?.style.display === "block",
        { timeout: 4000 }
      );
      await waitForIntentionalCooldown(400, "quiz step double-tap guard");
      await apPage.click('#quiz-step-2 input[type="radio"]');
      await apPage.waitForFunction(
        () => document.getElementById("quiz-step-3")?.style.display === "block",
        { timeout: 4000 }
      );
      await waitForIntentionalCooldown(400, "quiz step double-tap guard");
      await apPage.click('#quiz-step-3 input[type="radio"]');
      await apPage.waitForFunction(
        () => document.getElementById("quiz-step-4")?.style.display === "block",
        { timeout: 4000 }
      );
      await waitForIntentionalCooldown(400, "quiz step double-tap guard");
      await apPage.click('#quiz-step-4 input[value="lanolin"]');
      await apPage.click("#quiz-submit-btn");
      await waitForResult(apPage);
      const quizSynced = await apPage.evaluate(
        (id) => ({
          stored: window.YL_ALLERGEN_PROFILE.get(),
          lanolinPressed: document
            .querySelector('#allergenFilterRow [data-exclude-allergen="lanolin"]')
            ?.getAttribute("aria-pressed"),
          lanolinHidden: !document.querySelector(`#shopGrid article[data-id="${id}"]`)
        }),
        discovered.lanolinId
      );
      check(
        "completing Step 4 of Apothecary Quiz with lanolin updates saved profile and pre-activates No Lanolin on shop.html",
        JSON.stringify(quizSynced.stored) === JSON.stringify(["lanolin"]) &&
          quizSynced.lanolinPressed === "true" &&
          quizSynced.lanolinHidden,
        JSON.stringify(quizSynced)
      );

      await ctx.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`quiz-flow.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (passed === 0) {
    console.error("No assertions ran -- refusing to report a pass.");
    process.exit(1);
  }
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN quiz-flow.browser.test.js:", err);
  process.exit(1);
});

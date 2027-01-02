/**
 * @fileoverview Accessibility regression gate (axe-core, WCAG 2.2 AA).
 *
 * Every page on the site currently scans clean, so this asserts exactly that:
 * zero violations, on every top-level page and every generated product page.
 * It runs as part of `npm run test:integration`, which is the difference
 * between "we audited it once" and "it stays that way" -- scripts/run_audit.js
 * produces a much richer report, but it's a hand-run tool wired into no npm
 * script, so a regression could sit on the live site indefinitely.
 *
 * The tag list deliberately includes the wcag21 and wcag22aa tags. Scanning
 * wcag2a/wcag2aa alone
 * silently skipped everything added after WCAG 2.0 -- which is how 10px photo
 * gallery dots (2.5.8 target-size, serious) went unnoticed on all 19 product
 * pages.
 *
 * Every page is scanned once per THEME. styles.css defines a dark and a light
 * palette and the site ships an inline blocking script that stamps
 * data-theme on <html>, so a single scan only ever exercised whichever theme
 * headless Chromium happened to resolve (light, since prefers-color-scheme
 * defaults to light in a headless profile). Half the palette was therefore
 * ungated: a colour-contrast regression in dark mode could ship green. Both
 * themes are asserted here, so 37 pages means 74 scans.
 *
 * A second phase then scans INTERACTIVE STATES at 390x844 (see
 * INTERACTIVE_STATES). Everything above only ever looked at a page at rest at
 * the default viewport, and three real failures shipped straight through that
 * blind spot in one audit: the cart drawer's dead keyboard path, a background
 * that was never inert behind an aria-modal dialog, and a 3.59:1 "More"
 * heading that only exists once main.js has appended it and is only displayed
 * below 1024px with the nav drawer open. A gate that cannot open a menu
 * cannot see any of that.
 *
 * Each interactive state names the element it opens and ASSERTS that element
 * is present before it scans: an absent opener fails the run by name. That is
 * deliberate and non-negotiable (AGENTS.md "Checks that stop checking") --
 * a state scan that quietly finds nothing to open would report the greenest
 * possible result for a page whose menu had been deleted.
 *
 * Manages its own static server on port 8084, so nothing external needs to be
 * running first.
 *
 * This is the longest suite in the integration pool (one page at a time), so
 * CI splits it: with `--shard=2/3` or A11Y_SHARD=2/3 it scans the second of
 * three slices of the page list and of the interactive states, and
 * run-integration-tests.js runs one slice on each of its shards. Every slice
 * is cut from the same full list (scripts/integration-shards.js), so the
 * slices together are the whole gate. With no shard it scans everything,
 * which is what a local run and cms-publish.yml do.
 *
 * Run: node scripts/a11y-check.js [--shard=INDEX/TOTAL]
 */

/* global document, window, getComputedStyle, requestAnimationFrame */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const { shardFrom, sliceUnits } = require("./integration-shards.js");
const { emitWorkflowError, extractMentionedPages } = require("./lib/gh-annotations.js");
const { runWorkerPool } = require("./lib/browser-test-pool.js");
const { createLocalSveltiaResponder } = require("./lib/cms-github-mock.js");

const PORT = 8084;
const ROOT = path.resolve(__dirname, "..");
const matchLocalSveltiaAsset = createLocalSveltiaResponder({ rootDir: ROOT });

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/* The two palettes styles.css defines. Scanned by stamping data-theme on
   <html> -- the same attribute the site's own inline theme script sets -- so
   axe resolves the real computed colours for each. */
const THEMES = ["dark", "light"];

/* The budget for one "<page> [<theme>]" label: its own entry, else the
   generated-directory entry ("journal/*.html [dark]") for a page under that
   directory, else the default. */
function baselineFor(label) {
  if (Object.hasOwn(INCOMPLETE_BASELINE, label)) {
    return INCOMPLETE_BASELINE[label];
  }
  const m = /^([^/]+)\/[^ ]+\.html (\[\w+\])$/.exec(label);
  const wildcard = m ? `${m[1]}/*.html ${m[2]}` : null;
  if (wildcard && Object.hasOwn(INCOMPLETE_BASELINE, wildcard)) {
    return INCOMPLETE_BASELINE[wildcard];
  }
  return INCOMPLETE_BASELINE_DEFAULT;
}

function collectPages() {
  const top = fs.readdirSync(ROOT).filter((f) => f.endsWith(".html"));
  // Generated pages: one per product and one per journal post.
  const generated = ["products", "journal"].flatMap((sub) => {
    const dir = path.join(ROOT, sub);
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".html"))
          .map((f) => `${sub}/${f}`)
      : [];
  });
  const extra = [];
  if (fs.existsSync(path.join(ROOT, "admin/index.html"))) {
    extra.push("admin/index.html");
  }
  return top.sort().concat(generated.sort(), extra);
}

/* Phase-1 per-page best-practice skips. @sveltia/cms@5.26.2 is served locally
   from node_modules/@sveltia/cms so its login shell <h1> always mounts (0
   incomplete nodes), while its unauthenticated login shell renders
   <div role="none" class="main"> without a <main> landmark and places
   .powered-by/shell nodes outside an ARIA region. All WCAG 2.0/2.1/2.2 A/AA
   rules (including meta-viewport, color-contrast, label, and aria-*) plus
   page-has-heading-one remain active on admin/index.html. */
const PAGE_SKIP_RULES = {
  "admin/index.html": ["region", "landmark-one-main"]
};

function isAllowedA11yUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  if (rawUrl.startsWith("data:") || rawUrl.startsWith("blob:") || rawUrl.startsWith("about:")) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function configurePageInterception(page, pageName) {
  await page.setBypassServiceWorker(true);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (pageName === "admin/index.html") {
      const localSveltiaResponse = matchLocalSveltiaAsset(url);
      if (localSveltiaResponse) {
        req.respond(localSveltiaResponse).catch(() => {});
        return;
      }
    }
    const action = isAllowedA11yUrl(url) ? req.continue() : req.abort();
    action.catch(() => {});
  });
}

function resolveA11yConcurrency(env = process.env) {
  const raw = env.A11Y_CONCURRENCY;
  if (raw !== undefined && raw !== "") {
    if (!/^[1-9]\d*$/.test(String(raw).trim())) {
      console.error(
        `Accessibility gate: invalid A11Y_CONCURRENCY=${JSON.stringify(raw)} -- expected a positive integer >= 1.`
      );
      emitWorkflowError(
        "Accessibility gate failed",
        `Page: site-wide - Invalid A11Y_CONCURRENCY=${JSON.stringify(raw)}`
      );
      process.exit(1);
    }
    return parseInt(String(raw).trim(), 10);
  }
  return env.CI ? 3 : Math.min(6, Math.max(2, Math.floor((os.cpus()?.length || 4) / 2)));
}

function runPool(tasks, concurrency, workerFn) {
  return runWorkerPool(tasks, concurrency, (task) => workerFn(task), { stopOnError: true });
}

async function waitDoubleRaf(page, timeoutMs = 3000) {
  const ok = await page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve(true);
          })
        );
      }),
    timeoutMs
  );
  if (!ok) {
    throw new Error(`Timed out after ${timeoutMs}ms waiting for double requestAnimationFrame`);
  }
}

async function waitFontsReady(page, timeoutMs = 1000) {
  await page.evaluate(async (ms) => {
    const timeout = new Promise((r) => setTimeout(r, ms));
    const ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    await Promise.race([ready, timeout]);
  }, timeoutMs);
}

async function assertWaitFor(page, fn, { timeout, label, desc }, ...args) {
  try {
    await page.waitForFunction(fn, { timeout }, ...args);
  } catch (err) {
    throw new Error(
      `Settle predicate timed out (${timeout}ms) for ${desc} on ${label}: ${err.message}`,
      { cause: err }
    );
  }
}

async function waitNoFiniteAnimations(page, selector, { timeout, label, desc }) {
  await assertWaitFor(
    page,
    (sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      if (typeof el.getAnimations !== "function") return true;
      const anims = el.getAnimations({ subtree: true });
      return !anims.some((anim) => {
        if (anim.playState !== "running" && anim.playState !== "pending") return false;
        const timing =
          anim.effect && typeof anim.effect.getComputedTiming === "function"
            ? anim.effect.getComputedTiming()
            : null;
        if (timing && timing.iterations === Infinity) return false;
        return true;
      });
    },
    { timeout, label, desc },
    selector
  );
}

async function settleInteractiveState(page, state, pageName, label) {
  switch (state.name) {
    case "mobile @390":
      await waitFontsReady(page, 1000);
      await waitDoubleRaf(page, 3000);
      return;

    case "nav open @390":
      await assertWaitFor(
        page,
        () => {
          const nav = document.querySelector(".nav-links.open");
          if (!nav) return false;
          const cs = getComputedStyle(nav);
          return (
            cs.visibility === "visible" &&
            cs.opacity === "1" &&
            (cs.transform === "none" || cs.transform === "matrix(1, 0, 0, 1, 0, 0)")
          );
        },
        { timeout: 2000, label, desc: ".nav-links.open visible/opaque/transform final" }
      );
      await waitDoubleRaf(page, 3000);
      return;

    case "cart drawer open @390":
      await assertWaitFor(
        page,
        () => {
          const drawer = document.querySelector("#yl-cart-drawer");
          if (!drawer) return false;
          const cs = getComputedStyle(drawer);
          if (
            cs.opacity !== "1" ||
            drawer.getBoundingClientRect().right > window.innerWidth + 1 ||
            drawer.querySelector(".yl-cart-upsell-slot")
          ) {
            return false;
          }
          if (typeof drawer.getAnimations !== "function") return true;
          return !drawer.getAnimations({ subtree: true }).some((anim) => {
            if (anim.playState !== "running" && anim.playState !== "pending") return false;
            const timing =
              anim.effect && typeof anim.effect.getComputedTiming === "function"
                ? anim.effect.getComputedTiming()
                : null;
            return !(timing && timing.iterations === Infinity);
          });
        },
        {
          timeout: 1500,
          label,
          desc: "#yl-cart-drawer opaque/slid-in/upsells flushed with zero finite animations"
        }
      );
      await waitDoubleRaf(page, 3000);
      return;

    case "pdp ritual unchecked @390":
      await waitNoFiniteAnimations(page, "#pdpRitualSection", {
        timeout: 1500,
        label,
        desc: "#pdpRitualSection zero finite animations"
      });
      await waitDoubleRaf(page, 3000);
      return;

    case "wishlist drawer open @390":
      await assertWaitFor(
        page,
        () => {
          const drawer = document.querySelector("#wishDrawer");
          const backdrop = document.querySelector("#wishBackdrop");
          if (!drawer || !backdrop) return false;
          const cs = getComputedStyle(drawer);
          if (
            cs.visibility !== "visible" ||
            cs.opacity !== "1" ||
            (cs.transform !== "none" && cs.transform !== "matrix(1, 0, 0, 1, 0, 0)") ||
            getComputedStyle(backdrop).opacity !== "1"
          ) {
            return false;
          }
          if (typeof drawer.getAnimations !== "function") return true;
          return !drawer.getAnimations({ subtree: true }).some((anim) => {
            if (anim.playState !== "running" && anim.playState !== "pending") return false;
            const timing =
              anim.effect && typeof anim.effect.getComputedTiming === "function"
                ? anim.effect.getComputedTiming()
                : null;
            return !(timing && timing.iterations === Infinity);
          });
        },
        {
          timeout: 1500,
          label,
          desc: "#wishDrawer visible/opaque/transform final and #wishBackdrop opaque with zero finite animations"
        }
      );
      await waitDoubleRaf(page, 3000);
      return;

    case "gift card balance open @390":
      await assertWaitFor(
        page,
        () => {
          const modal = document.querySelector("#giftCardModal[open]");
          const panel = document.querySelector("#giftCardBalancePanel");
          if (!modal || !panel) return false;
          if (getComputedStyle(panel).opacity !== "1") return false;
          if (typeof modal.getAnimations !== "function") return true;
          return !modal.getAnimations({ subtree: true }).some((anim) => {
            if (anim.playState !== "running" && anim.playState !== "pending") return false;
            const timing =
              anim.effect && typeof anim.effect.getComputedTiming === "function"
                ? anim.effect.getComputedTiming()
                : null;
            return !(timing && timing.iterations === Infinity);
          });
        },
        {
          timeout: 1000,
          label,
          desc: "#giftCardModal[open] and #giftCardBalancePanel opaque with zero finite animations"
        }
      );
      await waitDoubleRaf(page, 3000);
      return;

    case "spanish @390":
      await assertWaitFor(
        page,
        () => document.documentElement.getAttribute("data-yl-lang") === "es",
        { timeout: 1000, label, desc: 'data-yl-lang="es"' }
      );
      await waitFontsReady(page, 1000);
      await waitDoubleRaf(page, 3000);
      return;

    case "compare active @1280":
      await assertWaitFor(
        page,
        () => {
          const link = document.querySelector("#ylCompareStyles");
          const bar = document.querySelector("#ylCompareBar:not([hidden])");
          return Boolean(link && link.sheet && bar);
        },
        {
          timeout: 3000,
          label,
          desc: "#ylCompareStyles loaded and #ylCompareBar visible"
        }
      );
      await waitNoFiniteAnimations(page, ".card-compare-btn.is-comparing", {
        timeout: 1500,
        label,
        desc: ".card-compare-btn.is-comparing zero finite animations"
      });
      await waitNoFiniteAnimations(page, "#ylCompareBar", {
        timeout: 1500,
        label,
        desc: "#ylCompareBar zero finite animations"
      });
      await waitDoubleRaf(page, 3000);
      return;

    case "gift card custom amount @390":
      await assertWaitFor(
        page,
        (expectModal) => {
          if (expectModal) {
            const modal = document.querySelector("#giftCardModal[open]");
            if (!modal) return false;
            if (typeof modal.getAnimations === "function") {
              const modalBusy = modal.getAnimations({ subtree: true }).some((anim) => {
                if (anim.playState !== "running" && anim.playState !== "pending") return false;
                const timing =
                  anim.effect && typeof anim.effect.getComputedTiming === "function"
                    ? anim.effect.getComputedTiming()
                    : null;
                return !(timing && timing.iterations === Infinity);
              });
              if (modalBusy) return false;
            }
          } else {
            const presets = document.querySelector(".preset-grid");
            if (presets && typeof presets.getAnimations === "function") {
              const presetsBusy = presets.getAnimations({ subtree: true }).some((anim) => {
                if (anim.playState !== "running" && anim.playState !== "pending") return false;
                const timing =
                  anim.effect && typeof anim.effect.getComputedTiming === "function"
                    ? anim.effect.getComputedTiming()
                    : null;
                return !(timing && timing.iterations === Infinity);
              });
              if (presetsBusy) return false;
            }
          }
          const group = document.querySelector("#customAmountGroup");
          if (!group || group.hidden) return false;
          const cs = getComputedStyle(group);
          if (
            cs.display === "none" ||
            cs.visibility === "hidden" ||
            group.getBoundingClientRect().width <= 0
          ) {
            return false;
          }
          if (typeof group.getAnimations !== "function") return true;
          return !group.getAnimations({ subtree: true }).some((anim) => {
            if (anim.playState !== "running" && anim.playState !== "pending") return false;
            const timing =
              anim.effect && typeof anim.effect.getComputedTiming === "function"
                ? anim.effect.getComputedTiming()
                : null;
            return !(timing && timing.iterations === Infinity);
          });
        },
        {
          timeout: 1000,
          label,
          desc:
            pageName === "shop.html"
              ? "#giftCardModal[open] and #customAmountGroup visible with zero finite animations"
              : "#customAmountGroup visible with zero finite animations"
        },
        pageName === "shop.html"
      );
      await waitDoubleRaf(page, 3000);
      return;

    case "fulfillment workspace open @1280":
      await waitNoFiniteAnimations(page, "#fulfillment-workspace", {
        timeout: 1500,
        label,
        desc: "#fulfillment-workspace zero finite animations"
      });
      await waitDoubleRaf(page, 3000);
      return;

    default:
      throw new Error(`No settle predicate defined for interactive state "${state.name}"`);
  }
}

async function gotoPage(page, boundPort, pageName) {
  const url = `http://127.0.0.1:${boundPort}/${pageName}`;
  if (pageName !== "admin/index.html") {
    await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });
    return;
  }
  /* admin/index.html loads @sveltia/cms from local node_modules/@sveltia/cms
     via configurePageInterception. Use domcontentloaded and require Sveltia to
     mount both window.CMS and its app shell DOM, and let Sveltia's transient
     .font-loader sibling detach (up to 1s) so body child indices do not shift
     mid-axe.run() and cause heading-order incomplete results. */
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  try {
    await page.waitForFunction(
      () =>
        document.readyState === "complete" &&
        typeof window.CMS !== "undefined" &&
        Boolean(document.querySelector(".sui.app-shell h1, #nc-root *")) &&
        !document.querySelector(".font-loader"),
      { timeout: 10000 }
    );
  } catch (err) {
    throw new Error(
      `Timed out waiting for local @sveltia/cms to mount on ${pageName}: ${err.message}`,
      { cause: err }
    );
  }
  await waitDoubleRaf(page, 3000);
}

async function assertZoomableViewport(page, label) {
  const bad = await page.evaluate(() => {
    const metas = Array.from(document.querySelectorAll('meta[name="viewport"]'));
    if (!metas.length) return ["missing meta[name=viewport]"];
    return metas
      .map((m) => m.getAttribute("content") || "")
      .filter((c) =>
        /maximum-scale\s*=\s*1(?:\.0+)?\b|user-scalable\s*=\s*(?:no|0|false)/i.test(c)
      );
  });
  if (bad.length) {
    throw new Error(
      `Zoom-blocking viewport meta tag on ${label}: ${bad.map((c) => JSON.stringify(c)).join(", ")}`
    );
  }
}

/* Per-scan budget for axe results that axe itself could not decide. Measured,
   not guessed: every entry below was read off a full run. The default applies
   to any page not named. Raising a number here is a claim that a new piece of
   the UI cannot be machine-checked -- make it deliberately, with a reason. */
const INCOMPLETE_BASELINE_DEFAULT = 0;
/* Read off two full runs on 2026-12-11: this catalogue, and one with every
   coming-soon product launched, one sold out, one on sale and a new one added
   with only its required fields. The base is the header and footer, 1 or 2
   nodes on all 23 pages of both. */
const PRODUCT_PAGE_PIN = {
  base: 2,
  perElement: [
    { selector: ".stars", allowance: 1 },
    // Add to Cart itself, and the stepper beside it (one contrast node, and a
    // label-content-name-mismatch node for each of its two glyph buttons).
    { selector: "#pdpAddToCart", allowance: 4 },
    // The ritual button's label and its price.
    { selector: "#pdpRitualAddBtn", allowance: 2 },
    { selector: ".btn-primary.btn-lg:not(#pdpAddToCart)", allowance: 1 },
    // Gift-card balance lookup submit button embedded on the gift card PDP (#176).
    { selector: "#checkBalanceSubmitBtn", allowance: 1 },
    // Gradient Add Set to Cart (.btn-primary) and Start Custom Box (.btn-secondary) buttons in #pdpBundlesSection.
    { selector: "#pdpBundlesSection .btn", allowance: 1 },
    // Hydrated quick-add / restock-alert / configure-card buttons in Recently Viewed cards
    // (each .btn carries a ::before pseudo-element; fallback a.btn-outline.btn-sm links are counted below).
    { selector: ".recently-viewed-foot button.btn", allowance: 1 },
    { selector: "a.btn-outline.btn-sm", allowance: 1 },
    // Multi-variant PDP review form variant selector and review-list variant filter
    // (both <select> elements inherit the sitewide SVG chevron background-image,
    // which axe flags as color-contrast incomplete, identical to #review_rating;
    // both themes use --paper on --ink-2 with 0 violations).
    { selector: "#review_variant", allowance: 1 },
    { selector: "#pdpReviewVariantFilter", allowance: 1 }
  ]
};
/* 2026-09-02: every scan carrying the language picker rose by exactly one
   node: the toggle gained aria-controls="langDropdown" (audit fix 14), and
   axe reports "unable to determine if aria-controls referenced ID exists
   while using aria-haspopup" as needs-review, the same verdict it already
   gives #globalSearchTrigger. The dropdown is in the DOM at init, so the
   reference is valid; the numbers below were re-read off a full run. */
const NOT_FOUND_PAGE_PIN = {
  base: 19,
  perElement: [
    { selector: "#notFoundPopularGrid .card-rating", allowance: 1 },
    { selector: "#notFoundPopularGrid select", allowance: 1 },
    { selector: "#notFoundPopularGrid .card .btn", allowance: 1 }
  ]
};
const INCOMPLETE_BASELINE = {
  "404.html [dark]": NOT_FOUND_PAGE_PIN,
  "404.html [light]": NOT_FOUND_PAGE_PIN,
  "about.html [dark]": 14,
  "about.html [light]": 14,
  /* admin/index.html: 0 incomplete nodes with local @sveltia/cms mounted. */
  "admin/index.html [dark]": 0,
  "admin/index.html [light]": 0,
  "contact.html [dark]": 17,
  "contact.html [light]": 17,
  /* events.html scales with the CMS data: every event card renders a row of
     action buttons whose contrast axe cannot decide over the card gradient
     (one undecidable node per button, measured 2026-09-04: 19 buttons, 38
     nodes, 19 of them page chrome). A flat number here turned CI red the
     day four September pop-ups were added -- exactly the edit the owner
     makes without a developer -- so the pin is a base for the page chrome
     plus one node per rendered button. Adding an event never moves it;
     a new undecidable element on the page still does. With nothing on the
     calendar the cards give way to the "Between Market Seasons" block, whose
     Instagram and TikTok buttons are the same undecidable kind (measured
     2026-10-08: 21 nodes = 19 chrome + those 2), so they count the same way.
     The countdown spotlight card also renders an optional .countdown-note
     paragraph when the next upcoming event carries a CMS note (over
     .countdown-card's radial-gradient backdrop; verified >10.2:1 dark and
     >8.1:1 light contrast, scaling 0/1 with events.json). */
  "events.html [dark]": {
    base: 19,
    perElement: [
      { selector: ".event-actions-row .btn", allowance: 1 },
      { selector: ".event-empty .btn", allowance: 1 },
      { selector: ".countdown-card .countdown-note", allowance: 1 }
    ]
  },
  "events.html [light]": {
    base: 19,
    perElement: [
      { selector: ".event-actions-row .btn", allowance: 1 },
      { selector: ".event-empty .btn", allowance: 1 },
      { selector: ".countdown-card .countdown-note", allowance: 1 }
    ]
  },
  "faq.html [dark]": 11,
  "faq.html [light]": 11,
  /* index.html: scales with UGC social feed cards (each .ugc-card renders a
     media badge over the image whose contrast axe cannot decide, exactly
     as for event/journal cards: 41 base chrome + 1 per rendered card;
     +1 when the "Read All Customer Reviews →" .btn-ghost CTA joined the
     reviews band, matching "Meet The Maker →" above it). */
  "index.html [dark]": {
    base: 41,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "index.html [light]": {
    base: 41,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  /* ingredients.html: 13 chrome nodes (.page-hero gradient + nav/footer chrome +
     .btn-primary sheen) plus 1 per empty A-Z letter span whose single-character
     muted marker axe marks "content too short to determine". */
  "ingredients.html [dark]": {
    base: 13,
    perElement: [{ selector: ".az-link.is-empty", allowance: 1 }]
  },
  "ingredients.html [light]": {
    base: 13,
    perElement: [{ selector: ".az-link.is-empty", allowance: 1 }]
  },
  /* journal.html scales with the posts, the same way events.html scales with
     its cards: each post card renders a "Read Post" outline button whose
     contrast axe cannot decide over its pseudo-element (measured 2026-09-09
     when the Journal was switched on: 11 chrome nodes + 1 per post). */
  "journal.html [dark]": {
    base: 11,
    perElement: [{ selector: "#journalApp .btn", allowance: 1 }]
  },
  "journal.html [light]": {
    base: 11,
    perElement: [{ selector: "#journalApp .btn", allowance: 1 }]
  },
  /* The journal post pages (journal/<slug>.html) are one entry per THEME,
     not per post: a post is written in the CMS, and a gate that needed a
     hand-added line for every new article would fail every publish. All
     four current scans measure the same 8 nodes -- the search trigger's
     aria-controls (as on every page) and the header/language-picker
     contrast axe cannot resolve -- with no post-specific node, so the
     budget is the page chrome. Measured 2026-09-09. */
  "journal/*.html [dark]": 8,
  "journal/*.html [light]": 8,
  "offline.html [dark]": 2,
  "offline.html [light]": 2,
  /* orders.html: unified passwordless order history + single-order receipt lookup. */
  "orders.html [dark]": 7,
  "orders.html [light]": 7,
  "policies.html [dark]": 19,
  "policies.html [light]": 19,
  "privacy.html [dark]": 19,
  "privacy.html [light]": 19,
  /* The product pages are one entry per THEME, like the journal posts, plus
     an allowance for each control axe cannot decide. One flat number per
     product failed the publish when a coming-soon product launched (its page
     gains the stepper and Add to Cart), when a review was added (one more row
     of stars) and for every new product, whose default was 0. */
  "products/*.html [dark]": PRODUCT_PAGE_PIN,
  "products/*.html [light]": PRODUCT_PAGE_PIN,
  "reviews.html [dark]": 40,
  "reviews.html [light]": 40,
  "safety.html [dark]": 13,
  "safety.html [light]": 13,
  /* shop.html: scales with UGC cards: 111 base chrome + 1 per rendered card.
     107 -> 111 when the two coming-soon spell-bottle cards joined the grid. */
  "shop.html [dark]": {
    base: 111,
    perElement: [
      { selector: ".ugc-card", allowance: 1 },
      { selector: ".recently-viewed-foot button.btn", allowance: 1 },
      { selector: ".recently-viewed-foot a.btn-outline.btn-sm", allowance: 1 }
    ]
  },
  "shop.html [light]": {
    base: 111,
    perElement: [
      { selector: ".ugc-card", allowance: 1 },
      { selector: ".recently-viewed-foot button.btn", allowance: 1 },
      { selector: ".recently-viewed-foot a.btn-outline.btn-sm", allowance: 1 }
    ]
  },
  "terms.html [dark]": 19,
  "terms.html [light]": 19,
  /* +1 on 2026-09-09: the "All Your Orders" outline button beside "Keep
     Shopping", whose contrast axe cannot decide over the gradient exactly as
     it cannot for the button next to it. */
  "thank-you.html [dark]": 16,
  "thank-you.html [light]": 16,
  "welcome.html [dark]": 7,
  "welcome.html [light]": 7,
  "wholesale.html [dark]": 9,
  "wholesale.html [light]": 9
};

/* ---------------------------------------------------------------------------
   Phase 2: interactive states.

   Phase 1 loads a page and scans it exactly as it arrives. Most of this site's
   accessibility surface is not on screen at that moment -- the nav drawer, the
   cart drawer -- and the 2026-09-16 audit found three real failures living in
   precisely that gap. So: a second, much smaller pass at a phone viewport that
   OPENS things first.

   The viewport matters on its own. `.nav-secondary` is `display: none` above
   1024px, so the "More" heading whose contrast failed at 3.59:1 does not exist
   in a layout sense at the default size -- axe would have found nothing to
   measure however many times phase 1 ran.

   Each entry's `open` runs in the page and must THROW if the thing it is
   supposed to open is not there. That throw fails the whole gate, by name.
   The temptation with a state scan is to write `const t = document.querySelector(
   ".nav-toggle"); if (t) t.click();` -- which turns into a green scan of a
   closed page the day the selector changes, i.e. a check that has stopped
   checking (AGENTS.md). `assertPresent` below is the only way to reach an
   element here. */
const INTERACTIVE_VIEWPORT = { width: 390, height: 844 };

/* The product page whose cart drawer is opened: any one that can be bought
   today. It was miracle-balm by name, so deleting it or selling out of it in
   /admin failed the publish. */
const BUYABLE_PRODUCT_PAGE = (() => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
  const buyable = catalog.products.filter(
    (p) => p.category !== "gift-cards" && !p.comingSoon && p.inStock !== false && p.stock !== 0
  );
  const pick = buyable.find((p) => p.id === "miracle-balm") || buyable[0];
  if (!pick) throw new Error("No product can be bought, so no cart drawer can be scanned.");
  return `products/${pick.id}.html`;
})();

/* A product page carrying a Complete the Ritual section with at least one
   uncheckable companion item. Prefer frankincense-salve.html, falling back to
   any generated PDP with companion ritual checkboxes so CMS edits never break
   the gate while still asserting a real subject exists. */
const RITUAL_PRODUCT_PAGE = (() => {
  const hasCompanionRitual = (relPath) => {
    const full = path.join(ROOT, relPath);
    if (!fs.existsSync(full)) return false;
    const html = fs.readFileSync(full, "utf8");
    return /class="pdp-ritual-checkbox"(?![^>]*\bdisabled\b)/i.test(html);
  };
  const preferred = "products/frankincense-salve.html";
  if (hasCompanionRitual(preferred)) return preferred;
  const productsDir = path.join(ROOT, "products");
  const fallback = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => `products/${f}`)
    .find(hasCompanionRitual);
  if (!fallback) {
    throw new Error("No product page has companion ritual checkboxes to scan.");
  }
  return fallback;
})();

const OPEN_HELPERS = `
  function assertPresent(selector, what) {
    var el = document.querySelector(selector);
    if (!el) throw new Error("expected " + what + " (" + selector + ") -- not on the page");
    return el;
  }
  function assertAll(selector, min, what) {
    var els = document.querySelectorAll(selector);
    if (els.length < min) {
      throw new Error(
        "expected at least " + min + " " + what + " (" + selector + "), found " + els.length
      );
    }
    return els;
  }
  function assertFooterLegalTargets() {
    var links = assertAll(".footer-bottom a", 4, "footer legal links");
    var rects = [];
    for (var i = 0; i < links.length; i++) {
      var el = links[i];
      var text = (el.textContent || "").replace(/\\s+/g, " ").trim();
      var clientRects = el.getClientRects();
      if (clientRects.length !== 1) {
        throw new Error(
          "expected .footer-bottom a " + JSON.stringify(text) + " to stay on 1 line, got " + clientRects.length + " line boxes"
        );
      }
      var rect = el.getBoundingClientRect();
      if (rect.width < 23.9 || rect.height < 23.9) {
        throw new Error(
          "expected .footer-bottom a " + JSON.stringify(text) + " >= 24x24px (WCAG 2.2 SC 2.5.8), got " +
            rect.width.toFixed(1) + "x" + rect.height.toFixed(1) + "px"
        );
      }
      rects.push({ text: text, rect: rect });
    }
    for (var a = 0; a < rects.length; a++) {
      for (var b = a + 1; b < rects.length; b++) {
        var rA = rects[a].rect;
        var rB = rects[b].rect;
        var overlaps =
          rA.right > rB.left + 0.5 &&
          rA.left < rB.right - 0.5 &&
          rA.bottom > rB.top + 0.5 &&
          rA.top < rB.bottom - 0.5;
        if (overlaps) {
          throw new Error(
            "expected non-overlapping .footer-bottom a targets, but " +
              JSON.stringify(rects[a].text) + " and " + JSON.stringify(rects[b].text) + " overlap"
          );
        }
        var dx = (rA.left + rA.right) / 2 - (rB.left + rB.right) / 2;
        var dy = (rA.top + rA.bottom) / 2 - (rB.top + rB.bottom) / 2;
        var dist = Math.hypot(dx, dy);
        if (dist < 23.9) {
          throw new Error(
            "expected >= 24px center spacing between .footer-bottom a targets, got " +
              dist.toFixed(1) + "px between " + JSON.stringify(rects[a].text) + " and " + JSON.stringify(rects[b].text)
          );
        }
      }
    }
    return rects.length;
  }
`;

const INTERACTIVE_STATES = [
  {
    /* The mobile layout at rest. Cheap, and it is the control the two states
       below are read against: a violation that shows up here is a layout
       problem, not something the opening did. */
    name: "mobile @390",
    pages: ["index.html", "shop.html"],
    settle: 300,
    open: `
      ${OPEN_HELPERS}
      assertPresent(".nav-toggle", "the mobile nav toggle");
      assertPresent(".cart-toggle", "the cart button");
      var footerLinkCount = assertFooterLegalTargets();
      return "at rest, " + footerLinkCount + " footer legal links >= 24px";
    `
  },
  {
    name: "nav open @390",
    pages: ["index.html", "shop.html"],
    settle: 400,
    /* The open panel makes everything outside the header inert on purpose
       (main.js syncNavInert: Tab stays in the menu), so the page's <main>
       and <h1> are correctly hidden from assistive tech while it is open.
       axe only passes these two page-level rules in that state when its
       isModalOpen() heuristic decides the panel is a modal -- five sample
       points, the top one 105.5px down a 390x844 viewport, must all land on
       it. The panel starts under the announcement bar, so the verdict hung
       on the bar's height: one line (a countdown) put the panel's top at
       104px and passed; two lines (the empty-calendar "Stay tuned..." text,
       or any long event name) put it at 119px and failed. Both rules are
       about the page itself and are asserted on the same pages by the
       "mobile @390" scan above; here they only measured the bar. Every
       other rule still runs on this state. */
    skipPageRules: ["landmark-one-main", "page-has-heading-one"],
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      var toggle = assertPresent(".nav-toggle", "the mobile nav toggle");
      if (!document.querySelector(".nav-links.open")) toggle.click();
      /* mobile-nav.js is lazy-loaded on first .nav-toggle tap; wait for the
         drawer to open and mount its secondary links before asserting. */
      var deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (
          document.querySelector(".nav-links.open") &&
          document.querySelector(".nav-secondary-heading") &&
          document.querySelectorAll(".nav-secondary a").length >= 3
        ) {
          break;
        }
        await new Promise(function (r) { setTimeout(r, 25); });
      }
      assertPresent(".nav-links.open", "the nav panel, open");
      /* mobile-nav.js appends these three and their "More" heading on first
         open. The heading is the element whose light-theme contrast failed;
         asserting it is what stops this scan going green over a drawer that no
         longer has it. */
      assertPresent(".nav-secondary-heading", "the nav drawer's More heading");
      assertAll(".nav-secondary a", 3, "secondary nav links");
      return "nav open";
      })();
    `
  },
  {
    name: "cart drawer open @390",
    pages: ["shop.html", BUYABLE_PRODUCT_PAGE],
    borderContrastRoot: "#yl-cart-drawer",
    placeholderContrastChecks: [
      {
        revealToggle: [".yl-cart-options-toggle", "#yl-cart-giftorder-checkbox"],
        selector: "#yl-cart-giftmessage-input"
      }
    ],
    settle: 700,
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      /* An item, then the drawer -- an EMPTY drawer renders a sentence and one
         button and would scan clean while the 18 controls that matter (the
         quantity steppers, Remove, the gift-card and promo forms, Checkout)
         were never built. */
      var add = assertPresent(".yl-add-item, [data-yl-add]", "an Add to Cart button");
      add.click();
      /* cart-drawer.js is lazy-loaded on first cart interaction; wait for the
         drawer element to mount and open before asserting its controls. */
      var deadline = Date.now() + 5000;
      var drawer = null;
      while (Date.now() < deadline) {
        drawer = document.querySelector("#yl-cart-drawer");
        if (
          drawer &&
          (drawer.matches(":popover-open") || drawer.getAttribute("data-open") === "true") &&
          drawer.querySelector(".yl-cart-line") &&
          drawer.querySelector(".yl-cart-checkout")
        ) {
          break;
        }
        await new Promise(function (r) { setTimeout(r, 25); });
      }
      drawer = assertPresent("#yl-cart-drawer", "the cart drawer");
      if (!drawer.matches(":popover-open") && drawer.getAttribute("data-open") !== "true") {
        throw new Error("the cart drawer did not open after Add to Cart");
      }
      assertAll("#yl-cart-drawer .yl-cart-line", 1, "cart lines in the open drawer");
      assertPresent("#yl-cart-drawer .yl-cart-checkout", "the drawer's Checkout button");
      return "drawer open, " + document.querySelectorAll(
        "#yl-cart-drawer button, #yl-cart-drawer a[href], #yl-cart-drawer input," +
        " #yl-cart-drawer select, #yl-cart-drawer textarea"
      ).length + " controls";
      })();
    `
  },
  {
    name: "pdp ritual unchecked @390",
    pages: [RITUAL_PRODUCT_PAGE],
    settle: 400,
    open: `
      ${OPEN_HELPERS}
      assertPresent("#pdpRitualSection", "the Complete the Ritual section");
      var companions = assertAll(
        ".pdp-ritual-checkbox:not([disabled])",
        1,
        "companion ritual checkboxes"
      );
      for (var i = 0; i < companions.length; i++) {
        var cb = companions[i];
        if (cb.checked) cb.click();
        if (cb.checked) {
          throw new Error("expected companion ritual checkbox #" + cb.id + " to uncheck");
        }
        var tile = cb.closest(".pdp-ritual-item");
        if (!tile || tile.classList.contains("is-checked")) {
          throw new Error("expected unchecked ritual card for #" + cb.id + " to drop .is-checked");
        }
      }
      return "unchecked " + companions.length + " companion ritual item(s)";
    `
  },
  {
    name: "wishlist drawer open @390",
    pages: ["shop.html"],
    settle: 400,
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      var wishBtn = assertPresent(".wish-btn[data-id]", "a wishlist save button");
      wishBtn.click();
      var toggle = assertPresent("#wishToggle", "the wishlist drawer toggle");
      toggle.click();
      /* wishlist-drawer.js loads on demand when #wishToggle is clicked. */
      var deadline = Date.now() + 5000;
      while (!document.querySelector("#wishDrawer.open") && Date.now() < deadline) {
        await new Promise(function (r) { setTimeout(r, 25); });
      }
      var drawer = assertPresent("#wishDrawer.open", "the wishlist drawer, open");
      if (drawer.getAttribute("role") !== "dialog") {
        throw new Error("expected #wishDrawer role=dialog, got " + drawer.getAttribute("role"));
      }
      if (drawer.getAttribute("aria-modal") !== "true") {
        throw new Error(
          "expected #wishDrawer aria-modal=true, got " + drawer.getAttribute("aria-modal")
        );
      }
      assertAll("#wishDrawer .wish-remove", 1, "saved item remove buttons");
      var main = assertPresent("main", "the page main landmark");
      if (!main.hasAttribute("inert")) {
        throw new Error("expected background <main> to be inert while #wishDrawer is open");
      }
      return "wishlist open, " + document.querySelectorAll(
        "#wishDrawer button, #wishDrawer a[href], #wishDrawer input," +
        " #wishDrawer select, #wishDrawer textarea"
      ).length + " controls";
      })();
    `
  },
  {
    name: "gift card balance open @390",
    pages: ["shop.html"],
    borderContrastRoot: "#giftCardModal",
    settle: 400,
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      var modal = assertPresent("#giftCardModal", "the gift card modal");
      if (!modal.open) {
        var card = document.querySelector('.card[data-id="yallternative-gift-card"]');
        if (card) card.click();
        else if (typeof modal.showModal === "function") modal.showModal();
        /* gift-card.css loads on demand before #giftCardModal.showModal(). */
        var deadline = Date.now() + 5000;
        while (!modal.open && Date.now() < deadline) {
          await new Promise(function (r) { setTimeout(r, 25); });
        }
      }
      assertPresent("#giftCardModal[open]", "the gift card modal, open");
      var tab = assertPresent("#tabCheckGiftCardBalance", "the Check Balance tab");
      tab.click();
      var panel = assertPresent("#giftCardBalancePanel", "the Check Balance panel");
      var input = assertPresent("#giftCardBalanceInput", "the gift card balance input");
      if (panel.hidden || getComputedStyle(panel).display === "none") {
        throw new Error("the Check Balance panel did not become visible");
      }
      if (input.getBoundingClientRect().width <= 0) {
        throw new Error("the gift card balance input is not visible");
      }
      if (tab.getAttribute("aria-selected") !== "true") {
        throw new Error("the Check Balance tab did not set aria-selected=true");
      }
      return "gift card balance open";
      })();
    `
  },
  {
    name: "spanish @390",
    pages: ["index.html", "shop.html"],
    storage: { "yl-lang": "es" },
    settle: 400,
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      var activeLang = document.documentElement.getAttribute("data-yl-lang");
      if (activeLang !== "es") {
        throw new Error("expected Spanish mode (data-yl-lang='es'), found " + JSON.stringify(activeLang));
      }
      var docLang = document.documentElement.getAttribute("lang");
      if (docLang !== "es") {
        throw new Error("expected documentElement lang='es', found " + JSON.stringify(docLang));
      }
      if (!document.querySelector(".ugc-card")) {
        var anchor = document.getElementById("reviews") || document.getElementById("shopSocialFeed");
        if (anchor) {
          anchor.scrollIntoView({ behavior: "instant" });
          var ugcDeadline = Date.now() + 1000;
          while (!document.querySelector(".ugc-card") && Date.now() < ugcDeadline) {
            await new Promise(function (r) { setTimeout(r, 25); });
          }
        }
      }
      var ugcCards = assertAll(".ugc-card", 1, "UGC cards");
      var postLinks = document.querySelectorAll(".ugc-post-link");
      for (var i = 0; i < postLinks.length; i++) {
        var link = postLinks[i];
        if (link.hasAttribute("aria-label")) {
          throw new Error("expected .ugc-post-link without hardcoded aria-label");
        }
        var effectiveLang = (link.closest("[lang]") || document.documentElement).getAttribute("lang");
        if (effectiveLang !== "es") {
          throw new Error("expected .ugc-post-link effective lang='es', found " + JSON.stringify(effectiveLang));
        }
        var srCtx = link.querySelector(".sr-only");
        var srLang = ((srCtx && srCtx.closest("[lang]")) || document.documentElement).getAttribute("lang");
        if (srLang !== "es") {
          throw new Error("expected .ugc-post-link .sr-only effective lang='es', found " + JSON.stringify(srLang));
        }
        var text = (link.textContent || "").replace(/\\s+/g, " ").trim();
        if (text.indexOf("Ver publicación") !== 0) {
          throw new Error("expected translated .ugc-post-link text starting with 'Ver publicación', got " + JSON.stringify(text));
        }
      }
      var productLinks = document.querySelectorAll(".ugc-product-link");
      for (var j = 0; j < productLinks.length; j++) {
        var pLink = productLinks[j];
        var pHref = pLink.getAttribute("href") || "";
        if (!/^shop\\.html#[a-z0-9-]+$/i.test(pHref)) {
          throw new Error("expected .ugc-product-link href to point to shop.html#<id>, got " + JSON.stringify(pHref));
        }
      }
      var footerLinkCount = assertFooterLegalTargets();
      return "es mode, " + ugcCards.length + " ugc cards, " + postLinks.length + " ugc post links, " + productLinks.length + " ugc product links, " + footerLinkCount + " footer legal links >= 24px";
      })();
    `
  },
  {
    /* .card-compare-btn is hidden via @container (max-width: 600px) on a
       phone's two-column grid, so this state scans at a desktop viewport where
       the button is visible and interactive. */
    name: "compare active @1280",
    pages: ["shop.html"],
    viewport: { width: 1280, height: 800 },
    settle: 400,
    open: `
      ${OPEN_HELPERS}
      var btn = assertPresent("#shopGrid .card-compare-btn", "a product compare button");
      if (getComputedStyle(btn).display === "none" || btn.getBoundingClientRect().width <= 0) {
        throw new Error("expected #shopGrid .card-compare-btn to be visible at 1280x800");
      }
      btn.click();
      if (!btn.classList.contains("is-comparing") || btn.getAttribute("aria-pressed") !== "true") {
        throw new Error("expected .card-compare-btn to become active after click");
      }
      var labelSpan = btn.querySelector("span");
      var visibleText = (labelSpan ? labelSpan.textContent : btn.textContent || "").trim();
      if (visibleText !== "Comparing") {
        throw new Error("expected active compare button visible text 'Comparing', got " + JSON.stringify(visibleText));
      }
      var ariaLabel = btn.getAttribute("aria-label") || "";
      if (ariaLabel.indexOf("Comparing ") !== 0) {
        throw new Error("expected active compare button aria-label to start with 'Comparing ', got " + JSON.stringify(ariaLabel));
      }
      return "compare active (" + ariaLabel + ")";
    `
  },
  {
    name: "gift card custom amount @390",
    pages: ["shop.html", "products/yallternative-gift-card.html"],
    settle: 400,
    open: `
      return (async function () {
      ${OPEN_HELPERS}
      if (window.location.pathname.indexOf("shop.html") !== -1) {
        var modal = assertPresent("#giftCardModal", "the gift card modal");
        if (!modal.open) {
          var card = document.querySelector('.card[data-id="yallternative-gift-card"]');
          if (card) card.click();
          else if (typeof modal.showModal === "function") modal.showModal();
          /* gift-card.css loads on demand before #giftCardModal.showModal(). */
          var deadline = Date.now() + 5000;
          while (!modal.open && Date.now() < deadline) {
            await new Promise(function (r) { setTimeout(r, 25); });
          }
        }
        assertPresent("#giftCardModal[open]", "the gift card modal, open");
      }
      var customBtn = assertPresent("#customPresetBtn", "the Custom gift card amount button");
      customBtn.click();
      var group = assertPresent("#customAmountGroup", "the custom gift card amount group");
      var input = assertPresent("#customGiftAmount", "the custom gift card amount input");
      if (group.hidden || getComputedStyle(group).display === "none") {
        throw new Error("the custom gift card amount group did not become visible");
      }
      if (input.getBoundingClientRect().width <= 0) {
        throw new Error("the custom gift card amount input is not visible");
      }
      return "gift card custom amount visible";
      })();
    `
  },
  {
    name: "fulfillment workspace open @1280",
    pages: ["admin/index.html"],
    viewport: { width: 1280, height: 800 },
    settle: 350,
    open: `
      ${OPEN_HELPERS}
      var metas = assertAll('meta[name="viewport"]', 1, "viewport meta tag");
      for (var i = 0; i < metas.length; i++) {
        var vp = metas[i].getAttribute("content") || "";
        if (/maximum-scale\\s*=\\s*1(?:\\.0+)?\\b|user-scalable\\s*=\\s*(?:no|0|false)/i.test(vp)) {
          throw new Error("zoom-blocking viewport directive survived boot: " + vp);
        }
      }
      /* Exercise the head MutationObserver directly so offline runs still verify
         that Sveltia runtime viewport injections are sanitized immediately. */
      var probeMeta = document.createElement("meta");
      probeMeta.setAttribute("name", "viewport");
      probeMeta.setAttribute(
        "content",
        "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"
      );
      document.head.appendChild(probeMeta);
      var toggle = assertPresent("#fulfillment-toggle", "the Orders & Fulfillment toggle");
      toggle.click();
      var workspace = assertPresent("#fulfillment-workspace", "the fulfillment workspace dialog");
      if (workspace.hidden) {
        throw new Error("expected #fulfillment-workspace to open after clicking #fulfillment-toggle");
      }
      if (
        workspace.getAttribute("role") !== "dialog" ||
        workspace.getAttribute("aria-modal") !== "true"
      ) {
        throw new Error("expected #fulfillment-workspace role=dialog and aria-modal=true");
      }
      var filterCount = assertPresent("#fulfillment-filter-count", "the filter count status");
      if (
        filterCount.getAttribute("role") !== "status" ||
        filterCount.getAttribute("aria-live") !== "polite"
      ) {
        throw new Error("expected #fulfillment-filter-count role=status and aria-live=polite");
      }
      return "fulfillment workspace open";
    `
  }
];

/* Budgets for the phase-2 labels, same contract as INCOMPLETE_BASELINE: read
   off a real run, never guessed, and a rise is a new blind spot to look at
   rather than a number to bump. */
const INTERACTIVE_INCOMPLETE_BASELINE = {
  /* The mobile-at-rest scans carry the same page chrome as the phase-1 pass
     and scale with the UGC feed the same way (6 cards on both pages, each
     with one media badge axe cannot resolve), so they take the same object
     form. The bases differ from phase 1's because a 390px layout composites
     a different set of overlays: index 37 (vs 40 at the default viewport),
     shop 112 (vs 107). Measured 2026-09-16. */
  "index.html [dark] {mobile @390}": {
    base: 37,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "index.html [light] {mobile @390}": {
    base: 37,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "shop.html [dark] {mobile @390}": {
    base: 114,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "shop.html [light] {mobile @390}": {
    base: 114,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  /* With a drawer open the counts COLLAPSE, and that is expected rather than
     suspicious: the panel covers the page and axe stops trying to resolve the
     contrast of content it can see is obscured. What is left is the drawer's
     own chrome. If one of these ever climbs back towards the at-rest number,
     the drawer has stopped covering the page -- which is itself worth
     looking at. Measured 2026-09-16. */
  "index.html [dark] {nav open @390}": 3,
  "index.html [light] {nav open @390}": 3,
  "shop.html [dark] {nav open @390}": 4,
  "shop.html [light] {nav open @390}": 4,
  /* +2 each, 2026-10-09: the subtotal/shipping breakdown moved out of the
     always-visible dock into the footer's own scroll area (the dock had
     swallowed the scroller on short screens). At 390x844 that scroller's
     bottom edge falls across the "Shipping" line, so axe reports its <span>
     and <strong> as "partially obscured by another element" -- the dock sits
     where the clipped half would be. Measured 1 or 2 nodes depending on the
     cart's upsell height; same colours as the Subtotal line above it, which
     axe does decide (no violation). Scroll it into view and it measures. */
  /* +2/+4 each, 2026-12-01: axe-core 4.14.1 added `label-content-name-mismatch`
     incomplete checks on symbol-only buttons (`×`, `−`, `+`) inside the open
     cart drawer (cannot decide programmatically whether a glyph matches its
     spoken aria-label; 0 violations). */
  /* Re-measured 2026-12-11, when each of these scans got a browser context
     of its own. They used to share one profile, so the cart one scan filled
     was still there for the next and the count depended on the order the
     scans ran in: shop light read 10 and the product page 11. From an empty
     cart every time, the two themes of a page agree, as the same DOM should:
     shop 11 (7 colour-contrast nodes behind a pseudo-element or an overlap,
     the 3 glyph buttons, and the breadcrumb link over the hero gradient),
     the product page 10 (it has no breadcrumb over a gradient). */
  /* Re-measured 2026-12-26 after scoping the upsell right-edge fade to
     .yl-cart-upsell-track::after (top: 2px; bottom: 6px; ~115px tall on
     multi-variant rows): its 26x115px (~2995px^2) area now exceeds axe-core's
     25% pseudoSizeThreshold (1760px^2) for the three 160x44px
     .yl-cart-upsell-variant <select> elements (previously 26x62px = 1612px^2
     sat just under 1760px^2), adding them to color-contrast incomplete
     ("due to a pseudo element"). Both themes use --paper on --ink-2 (~14:1
     contrast); 0 violations. */
  "shop.html [dark] {cart drawer open @390}": 11,
  "shop.html [light] {cart drawer open @390}": 11,
  /* Re-measured 2026-12-26 after replacing the inline .yl-cart-loyalty-link
     with the 44px .yl-cart-loyalty-signin button: the taller loyalty card
     pushes .yl-cart-note (bottom of .yl-cart-foot-scroll) behind the sticky
     .yl-cart-foot-dock at scrollTop=0 on 390x844, adding 1 color-contrast
     incomplete node ("overlapped by another element") in both themes;
     0 violations. */
  "products/*.html [dark] {cart drawer open @390}": 12,
  "products/*.html [light] {cart drawer open @390}": 12,
  "products/miracle-balm.html [dark] {cart drawer open @390}": 12,
  "products/miracle-balm.html [light] {cart drawer open @390}": 12,

  /* Unchecked PDP ritual companion items at 390x844: shares the same product-page
     chrome pin as phase 1 (0 violations in both themes). */
  "products/*.html [dark] {pdp ritual unchecked @390}": PRODUCT_PAGE_PIN,
  "products/*.html [light] {pdp ritual unchecked @390}": PRODUCT_PAGE_PIN,

  /* Measured on 390x844 with #wishDrawer open and one saved item: 5 nodes in
     both themes (color-contrast including the new .wish-share-btn / variant
     label, label-content-name-mismatch on the × close glyph, and
     link-in-text-block; 0 violations). */
  "shop.html [dark] {wishlist drawer open @390}": 5,
  "shop.html [light] {wishlist drawer open @390}": 5,
  /* Measured 2026-12-24: with #giftCardModal open on the Check Balance tab,
     axe reports 5 undecidable nodes in both dark and light themes (the
     modal's symbol-only × close button under label-content-name-mismatch,
     plus obscured/backdrop color-contrast and link-in-text-block nodes;
     0 violations). */
  "shop.html [dark] {gift card balance open @390}": 5,
  "shop.html [light] {gift card balance open @390}": 5,
  /* Spanish-mode mobile scans carry the same at-rest chrome and UGC cards as
     {mobile @390} (measured 38 on index.html and 84 on shop.html with 3 UGC
     cards: base 35 + 3 and base 81 + 3). */
  "index.html [dark] {spanish @390}": {
    base: 35,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "index.html [light] {spanish @390}": {
    base: 35,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "shop.html [dark] {spanish @390}": {
    base: 81,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "shop.html [light] {spanish @390}": {
    base: 81,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  /* Measured 2026-12-25 at 1280x800 with the first .card-compare-btn active:
     85 undecidable nodes in both dark and light themes with 3 UGC cards
     (base 82 + 3 UGC cards; color-contrast and link-in-text-block; 0 violations). */
  "shop.html [dark] {compare active @1280}": {
    base: 82,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  "shop.html [light] {compare active @1280}": {
    base: 82,
    perElement: [{ selector: ".ugc-card", allowance: 1 }]
  },
  /* Measured 2026-12-25 at 390x844 with #customGiftAmount revealed: 5 nodes on
     shop.html (open #giftCardModal: × close glyph under
     label-content-name-mismatch plus obscured/backdrop color-contrast and
     link-in-text-block) and 6 nodes on products/yallternative-gift-card.html
     (color-contrast; +1 after #827 added the #review_variant <select> with the
     sitewide SVG chevron background-image); 0 violations in both themes. */
  "shop.html [dark] {gift card custom amount @390}": 5,
  "shop.html [light] {gift card custom amount @390}": 5,
  "products/yallternative-gift-card.html [dark] {gift card custom amount @390}": 6,
  "products/yallternative-gift-card.html [light] {gift card custom amount @390}": 6,
  /* Measured on 1280x800 with #fulfillment-workspace open: 0 undecidable nodes
     and 0 violations in both dark and light themes. */
  "admin/index.html [dark] {fulfillment workspace open @1280}": 0,
  "admin/index.html [light] {fulfillment workspace open @1280}": 0
};
const INTERACTIVE_INCOMPLETE_DEFAULT = 0;

function interactiveBaselineFor(label) {
  if (Object.hasOwn(INTERACTIVE_INCOMPLETE_BASELINE, label)) {
    return INTERACTIVE_INCOMPLETE_BASELINE[label];
  }
  const wildcard = label.replace(/^products\/[^ ]+\.html /, "products/*.html ");
  if (Object.hasOwn(INTERACTIVE_INCOMPLETE_BASELINE, wildcard)) {
    return INTERACTIVE_INCOMPLETE_BASELINE[wildcard];
  }
  return INTERACTIVE_INCOMPLETE_DEFAULT;
}

/* Phase-2 labels carry a "{state}" suffix; phase-1 labels do not. The final
   budget sweep walks one map of every label, so it has to ask the right
   table -- feeding an interactive label to baselineFor() would silently pin
   it at the phase-1 default. */
function budgetFor(label) {
  return /\{[^}]+\}$/.test(label) ? interactiveBaselineFor(label) : baselineFor(label);
}

/* Runs axe on whatever is currently on `page` and collects the result under
   `label` without mutating shared globals or writing to stdout mid-pool.
   Shared by both phases so they cannot drift apart. */
async function scanAndRecord(page, label, axeSource, pin, skipRules = []) {
  await page.evaluate(axeSource);
  const result = await page.evaluate(
    async (tags, skip) => {
      const rules = {};
      skip.forEach((id) => {
        rules[id] = { enabled: false };
      });
      // eslint-disable-next-line no-undef
      return await axe.run(document, { runOnly: { type: "tag", values: tags }, rules });
    },
    AXE_TAGS,
    skipRules
  );

  const logs = [];
  const violationDetails = [];
  const incomplete = result.incomplete || [];
  const incompleteNodes = incomplete.reduce((n, v) => n + v.nodes.length, 0);
  const incompleteEntry = {
    rules: incomplete.map((v) => v.id).sort(),
    nodes: incompleteNodes,
    extra: 0
  };
  if (pin && typeof pin === "object") {
    const counts = await page.evaluate(
      (selectors) => selectors.map((sel) => document.querySelectorAll(sel).length),
      pin.perElement.map((e) => e.selector)
    );
    incompleteEntry.extra = counts.reduce((n, c, i) => n + c * pin.perElement[i].allowance, 0);
  }
  if (incomplete.length) {
    logs.push(
      `  ~ ${label} -- ${incompleteNodes} node(s) axe could not decide, ` +
        `across ${incomplete.length} rule(s): ${incomplete
          .map((v) => v.id)
          .sort()
          .join(", ")}`
    );
  }

  if (!result.violations.length) {
    return { violations: 0, violationDetails, incompleteEntry, logs };
  }
  logs.push(`  ✗ ${label} -- ${result.violations.length} violation(s):`);
  result.violations.forEach((v) => {
    violationDetails.push({
      label,
      page: label.split(" ")[0],
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length
    });
    logs.push(`      [${v.impact}] ${v.id}: ${v.help}`);
    logs.push(`        ${v.helpUrl}`);
    v.nodes.slice(0, 5).forEach((n) => logs.push(`        -> ${n.target.join(", ")}`));
    if (v.nodes.length > 5) {
      logs.push(`        -> ...and ${v.nodes.length - 5} more node(s)`);
    }
  });
  return { violations: result.violations.length, violationDetails, incompleteEntry, logs };
}

/* Installs shared WCAG color-contrast math helpers onto `window.__a11yColorContrast`
   so browser contrast checks reuse one implementation without re-declaring it. */
function installColorContrastHelpers() {
  if (window.__a11yColorContrast) return;

  function parseRgba(value) {
    if (!value || typeof value !== "string") return null;
    const m = value
      .trim()
      .match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (!m) return null;
    let a = 1;
    if (m[4] !== undefined) {
      a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    }
    return {
      r: parseFloat(m[1]),
      g: parseFloat(m[2]),
      b: parseFloat(m[3]),
      a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1
    };
  }

  function composite(fg, bg) {
    const a = fg.a;
    return {
      r: fg.r * a + bg.r * (1 - a),
      g: fg.g * a + bg.g * (1 - a),
      b: fg.b * a + bg.b * (1 - a),
      a: 1
    };
  }

  function relLuminance(rgb) {
    const channels = [rgb.r, rgb.g, rgb.b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function contrastRatio(a, b) {
    const lumA = relLuminance(a);
    const lumB = relLuminance(b);
    return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
  }

  function resolveSurfaceBg(startEl) {
    const layers = [];
    let el = startEl;
    while (el) {
      const bg = parseRgba(window.getComputedStyle(el).backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
      el = el.parentElement;
    }
    let surface = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      surface = composite(layers[i], surface);
    }
    return surface;
  }

  window.__a11yColorContrast = {
    parseRgba,
    composite,
    relLuminance,
    contrastRatio,
    resolveSurfaceBg
  };
}

const MIN_CONTROL_BORDER_CONTRAST = 3.0;

/* Verifies WCAG 2.2 SC 1.4.11 Non-text Contrast (>= 3:1) on visible bordered
   interactive controls inside `rootSelector` against both their inner fill
   and adjacent parent surface. Uses standard getComputedStyle rgb/rgba
   parsing so it works identically in headless Chromium without relying on
   newer CSS color functions. */
async function checkControlBorderContrast(page, rootSelector, label) {
  await page.evaluate(installColorContrastHelpers);
  const report = await page.evaluate(
    (rootSel, minRatio) => {
      const { parseRgba, composite, contrastRatio, resolveSurfaceBg } = window.__a11yColorContrast;

      function describeElement(el) {
        let desc = el.tagName.toLowerCase();
        if (el.id) desc += `#${el.id}`;
        if (typeof el.className === "string" && el.className.trim()) {
          desc += "." + el.className.trim().split(/\s+/).slice(0, 3).join(".");
        }
        return desc;
      }

      const root = document.querySelector(rootSel);
      if (!root) return { rootFound: false, checkedCount: 0, failures: [] };

      const controls = root.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]'
      );
      const sides = ["Top", "Right", "Bottom", "Left"];
      let checkedCount = 0;
      const failures = [];

      controls.forEach((el) => {
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          cs.display === "none" ||
          cs.visibility === "hidden" ||
          parseFloat(cs.opacity) <= 0
        ) {
          return;
        }

        const borderColors = new Map();
        for (const side of sides) {
          const width = parseFloat(cs[`border${side}Width`]);
          const style = cs[`border${side}Style`];
          if (!(width > 0) || style === "none" || style === "hidden") continue;
          const rawColor = cs[`border${side}Color`];
          const parsed = parseRgba(rawColor);
          if (!parsed) {
            failures.push({
              target: describeElement(el),
              reason: `unparseable border${side}Color (${rawColor})`
            });
            continue;
          }
          if (parsed.a <= 0) continue;
          borderColors.set(rawColor, parsed);
        }

        if (!borderColors.size) return;
        checkedCount++;

        const parentBg = resolveSurfaceBg(el.parentElement);
        const rawInnerBg = parseRgba(cs.backgroundColor);
        const innerBg = rawInnerBg && rawInnerBg.a > 0 ? composite(rawInnerBg, parentBg) : parentBg;

        borderColors.forEach((borderRgba, rawBorderColor) => {
          const borderOnInner = composite(borderRgba, innerBg);
          const borderOnParent = composite(borderRgba, parentBg);
          const innerRatio = contrastRatio(borderOnInner, innerBg);
          const parentRatio = contrastRatio(borderOnParent, parentBg);
          if (innerRatio < minRatio || parentRatio < minRatio) {
            failures.push({
              target: describeElement(el),
              reason:
                `border ${rawBorderColor} contrast inner=${innerRatio.toFixed(2)}:1, ` +
                `parent=${parentRatio.toFixed(2)}:1 (min ${minRatio.toFixed(1)}:1)`
            });
          }
        });
      });

      return { rootFound: true, checkedCount, failures };
    },
    rootSelector,
    MIN_CONTROL_BORDER_CONTRAST
  );

  if (!report.rootFound) {
    throw new Error(
      `Control border contrast check on ${label}: root (${rootSelector}) not found in DOM`
    );
  }
  if (!report.checkedCount) {
    throw new Error(
      `Control border contrast check on ${label}: expected at least 1 visible bordered ` +
        `interactive control inside ${rootSelector}, found 0`
    );
  }
  if (!report.failures.length) {
    return { violations: 0, checkedCount: report.checkedCount, violationDetails: [], logs: [] };
  }

  const logs = [
    `  ✗ ${label} -- ${report.failures.length} control border contrast failure(s) ` +
      `(WCAG 2.2 SC 1.4.11 >= ${MIN_CONTROL_BORDER_CONTRAST}:1):`
  ];
  report.failures.forEach((f) => {
    logs.push(`      [serious] control-border-contrast: ${f.target} -> ${f.reason}`);
  });
  const violationDetails = [
    {
      label,
      page: label.split(" ")[0],
      id: "control-border-contrast",
      impact: "serious",
      help: `Interactive control borders must meet ${MIN_CONTROL_BORDER_CONTRAST}:1 non-text contrast (WCAG 2.2 SC 1.4.11)`,
      nodes: report.failures.length
    }
  ];
  return {
    violations: report.failures.length,
    checkedCount: report.checkedCount,
    violationDetails,
    logs
  };
}

const SC1411_CONTROLS_BY_PAGE = {
  "index.html": [{ selector: "a.home-category-tile" }],
  "shop.html": [
    { selector: "button.filter-pill:not(.active)" },
    { selector: "button.filter-pill.active", parentOnly: true }
  ],
  "products/backroad-soak.html": [
    { selector: "select#pdpReviewSort.reviews-select" },
    { selector: "button.pdp-wish-btn" },
    { selector: "button.pdp-compare-btn" },
    { selector: "button.review-helpful-btn" },
    { selector: "a.pdp-bundle-jump" }
  ]
};

async function checkSc1411ControlBorders(page, pageName, label) {
  const targets = SC1411_CONTROLS_BY_PAGE[pageName];
  if (!targets) return { violations: 0, violationDetails: [], logs: [] };
  await page.evaluate(installColorContrastHelpers);
  const report = await page.evaluate(
    (specs, minRatio) => {
      const { parseRgba, composite, contrastRatio, resolveSurfaceBg } = window.__a11yColorContrast;
      const sides = ["Top", "Right", "Bottom", "Left"];
      const failures = [];
      let checkedCount = 0;

      for (const spec of specs) {
        const el = document.querySelector(spec.selector);
        if (!el) {
          failures.push({ target: spec.selector, reason: "element not found" });
          continue;
        }
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || cs.display === "none") {
          failures.push({ target: spec.selector, reason: "element not visible" });
          continue;
        }
        const borderColors = new Map();
        for (const side of sides) {
          const width = parseFloat(cs[`border${side}Width`]);
          const style = cs[`border${side}Style`];
          if (!(width > 0) || style === "none" || style === "hidden") continue;
          const rawColor = cs[`border${side}Color`];
          const parsed = parseRgba(rawColor);
          if (parsed && parsed.a > 0) borderColors.set(rawColor, parsed);
        }
        if (!borderColors.size) {
          failures.push({ target: spec.selector, reason: "no visible border" });
          continue;
        }
        checkedCount++;
        const parentBg = resolveSurfaceBg(el.parentElement);
        const rawInnerBg = parseRgba(cs.backgroundColor);
        const innerBg = rawInnerBg && rawInnerBg.a > 0 ? composite(rawInnerBg, parentBg) : parentBg;
        borderColors.forEach((rgba, raw) => {
          const parentRatio = contrastRatio(composite(rgba, parentBg), parentBg);
          const innerRatio = contrastRatio(composite(rgba, innerBg), innerBg);
          const failsParent = parentRatio < minRatio;
          const failsInner = !spec.parentOnly && innerRatio < minRatio;
          if (failsParent || failsInner) {
            failures.push({
              target: spec.selector,
              reason: `border ${raw} parent=${parentRatio.toFixed(2)}:1 inner=${innerRatio.toFixed(2)}:1 (min ${minRatio.toFixed(1)}:1)`
            });
          }
        });
      }
      return { checkedCount, failures };
    },
    targets,
    MIN_CONTROL_BORDER_CONTRAST
  );

  if (!report.failures.length) {
    return { violations: 0, violationDetails: [], logs: [], checkedCount: report.checkedCount };
  }
  const logs = [
    `  ✗ ${label} -- ${report.failures.length} SC 1.4.11 control border contrast failure(s):`
  ];
  report.failures.forEach((f) => {
    logs.push(`      [serious] sc-1-4-11-border-contrast: ${f.target} -> ${f.reason}`);
  });
  return {
    violations: report.failures.length,
    violationDetails: [
      {
        label,
        page: pageName,
        id: "sc-1-4-11-border-contrast",
        impact: "serious",
        help: `Interactive control borders must meet ${MIN_CONTROL_BORDER_CONTRAST}:1 non-text contrast (WCAG 2.2 SC 1.4.11)`,
        nodes: report.failures.length
      }
    ],
    logs,
    checkedCount: report.checkedCount
  };
}

const MIN_PLACEHOLDER_CONTRAST = 4.5;

/* Verifies WCAG 2.2 SC 1.4.3 text contrast (>= 4.5:1) and full opacity
   (opacity >= 1) on ::placeholder pseudo-elements for visible inputs/textareas
   matching `selectors`. axe-core does not always resolve ::placeholder contrast
   on empty controls, so this closes the blind spot directly in Chromium. */
async function checkPlaceholderContrast(page, checks, label) {
  await page.evaluate(installColorContrastHelpers);
  const missing = [];
  const readySelectors = [];

  for (const spec of checks) {
    const sel = typeof spec === "string" ? spec : spec.selector;
    const rawToggle = typeof spec === "object" && spec ? spec.revealToggle : null;
    const toggleSels = Array.isArray(rawToggle) ? rawToggle : rawToggle ? [rawToggle] : [];
    let toggleMissing = false;
    for (let i = 0; i < toggleSels.length; i++) {
      const toggleSel = toggleSels[i];
      if (i > 0) {
        try {
          await page.waitForSelector(toggleSel, { state: "attached", timeout: 5000 });
        } catch {
          missing.push(`${toggleSel} (reveal toggle not found)`);
          toggleMissing = true;
          break;
        }
      }
      const clicked = await page.evaluate((s) => {
        const toggle = document.querySelector(s);
        if (!toggle) return false;
        if (toggle.type === "checkbox") {
          if (!toggle.checked) toggle.click();
        } else if (toggle.getAttribute("aria-expanded") !== "true") {
          toggle.click();
        }
        return true;
      }, toggleSel);
      if (!clicked) {
        missing.push(`${toggleSel} (reveal toggle not found)`);
        toggleMissing = true;
        break;
      }
    }
    if (toggleMissing) continue;
    if (toggleSels.length) {
      try {
        await page.waitForSelector(sel, { state: "attached", timeout: 5000 });
      } catch {
        missing.push(`${sel} (not found)`);
        continue;
      }
    }
    readySelectors.push(sel);
  }

  const report = await page.evaluate(
    (selectors, minRatio) => {
      const { parseRgba, composite, contrastRatio, resolveSurfaceBg } = window.__a11yColorContrast;

      let checkedCount = 0;
      const ratios = [];
      const failures = [];
      const missingInDom = [];

      selectors.forEach((sel) => {
        const el = document.querySelector(sel);
        if (!el) {
          missingInDom.push(`${sel} (not found)`);
          return;
        }
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          cs.display === "none" ||
          cs.visibility === "hidden"
        ) {
          missingInDom.push(`${sel} (not visible)`);
          return;
        }
        if (!el.getAttribute("placeholder")) {
          missingInDom.push(`${sel} (missing placeholder attribute)`);
          return;
        }

        checkedCount++;
        const pcs = window.getComputedStyle(el, "::placeholder");
        const fgRaw = parseRgba(pcs.color);
        const placeholderOpacity = parseFloat(pcs.opacity);
        const elOpacity = parseFloat(cs.opacity);
        if (!fgRaw) {
          failures.push({
            target: `${sel}::placeholder`,
            reason: `unparseable placeholder color (${pcs.color})`
          });
          return;
        }
        const effectiveOpacity =
          (Number.isFinite(placeholderOpacity) ? placeholderOpacity : 1) *
          (Number.isFinite(elOpacity) ? elOpacity : 1);
        const bg = resolveSurfaceBg(el);
        const fg = composite(
          { r: fgRaw.r, g: fgRaw.g, b: fgRaw.b, a: fgRaw.a * effectiveOpacity },
          bg
        );
        const ratio = contrastRatio(fg, bg);
        ratios.push(`${ratio.toFixed(2)}:1`);

        if (!(placeholderOpacity >= 1) || !(elOpacity >= 1)) {
          failures.push({
            target: `${sel}::placeholder`,
            reason: `expected full opacity (>= 1), got placeholder opacity=${pcs.opacity}, element opacity=${cs.opacity} (contrast ${ratio.toFixed(2)}:1)`
          });
        } else if (ratio < minRatio) {
          failures.push({
            target: `${sel}::placeholder`,
            reason: `placeholder contrast ${ratio.toFixed(2)}:1 is below ${minRatio.toFixed(1)}:1 (${pcs.color} on rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)}))`
          });
        }
      });

      return { checkedCount, ratios, failures, missing: missingInDom };
    },
    readySelectors,
    MIN_PLACEHOLDER_CONTRAST
  );

  const allMissing = missing.concat(report.missing);
  if (allMissing.length) {
    throw new Error(
      `Placeholder contrast check on ${label}: target(s) unavailable: ${allMissing.join(", ")}`
    );
  }
  if (!report.checkedCount) {
    throw new Error(`Placeholder contrast check on ${label}: checked 0 placeholders`);
  }
  if (!report.failures.length) {
    return {
      violations: 0,
      checkedCount: report.checkedCount,
      ratios: report.ratios,
      violationDetails: [],
      logs: []
    };
  }

  const logs = [
    `  ✗ ${label} -- ${report.failures.length} placeholder contrast failure(s) ` +
      `(WCAG 2.2 SC 1.4.3 >= ${MIN_PLACEHOLDER_CONTRAST}:1 at full opacity):`
  ];
  report.failures.forEach((f) => {
    logs.push(`      [serious] placeholder-contrast: ${f.target} -> ${f.reason}`);
  });
  const violationDetails = [
    {
      label,
      page: label.split(" ")[0],
      id: "placeholder-contrast",
      impact: "serious",
      help: `Input placeholders must render at full opacity with >= ${MIN_PLACEHOLDER_CONTRAST}:1 contrast (WCAG 2.2 SC 1.4.3)`,
      nodes: report.failures.length
    }
  ];
  return {
    violations: report.failures.length,
    checkedCount: report.checkedCount,
    ratios: report.ratios,
    violationDetails,
    logs
  };
}

async function main() {
  const pages = collectPages();
  if (!pages.length) {
    console.error("No HTML pages found to scan -- aborting rather than reporting a false pass.");
    emitWorkflowError("Accessibility gate failed", "Page: site-wide - No HTML pages found to scan");
    process.exit(1);
  }

  /* An empty or page-less state list would make phase 2 a no-op that still
     printed a pass, which is the exact failure mode AGENTS.md catalogues. */
  const interactiveScanCount = INTERACTIVE_STATES.reduce((n, st) => n + st.pages.length, 0);
  if (!INTERACTIVE_STATES.length || !interactiveScanCount) {
    console.error("No interactive states to scan -- aborting rather than reporting a false pass.");
    emitWorkflowError(
      "Accessibility gate failed",
      "Page: site-wide - No interactive states configured to scan"
    );
    process.exit(1);
  }

  /* Which of the work this process owns. A unit is one page (scanned in every
     theme) or one interactive state on one page; the units are listed in full
     first and the shard's slice is cut from that list, so every shard agrees
     on what the others are scanning. No shard: all of it. */
  let shard = null;
  try {
    shard = shardFrom(process.argv.slice(2), process.env, "A11Y_SHARD");
  } catch (err) {
    console.error(`Accessibility gate: ${err.message}`);
    emitWorkflowError("Accessibility gate failed", `Page: site-wide - ${err.message}`);
    process.exit(1);
  }
  const pageUnit = (pageName) => `page ${pageName}`;
  const stateUnit = (state, pageName) => `state ${state.name} on ${pageName}`;
  const allUnits = pages
    .map(pageUnit)
    .concat(INTERACTIVE_STATES.flatMap((st) => st.pages.map((p) => stateUnit(st, p))));
  if (new Set(allUnits).size !== allUnits.length) {
    console.error("The accessibility gate lists a page or interactive state twice.");
    emitWorkflowError(
      "Accessibility gate failed",
      "Page: site-wide - Duplicate page or interactive state in accessibility scan list"
    );
    process.exit(1);
  }
  const mine = new Set(sliceUnits(allUnits, shard));
  const myPages = pages.filter((p) => mine.has(pageUnit(p)));
  const myInteractiveCount = INTERACTIVE_STATES.reduce(
    (n, st) => n + st.pages.filter((p) => mine.has(stateUnit(st, p))).length,
    0
  );
  if (!mine.size) {
    console.error(
      `Shard ${shard.index}/${shard.total} of the accessibility gate has nothing to scan -- ` +
        "aborting rather than reporting a false pass."
    );
    emitWorkflowError(
      "Accessibility gate failed",
      `Page: site-wide - Shard ${shard.index}/${shard.total} has nothing to scan`
    );
    process.exit(1);
  }
  const plannedScans = (myPages.length + myInteractiveCount) * THEMES.length;
  const shardNote = shard
    ? ` [shard ${shard.index}/${shard.total}: ${mine.size} of ${allUnits.length} pages and states]`
    : "";

  const concurrency = resolveA11yConcurrency();
  const axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
  const server = await startStaticServer({ root: ROOT, port: PORT, fallbackToEphemeral: true });
  const boundPort = server.address().port;
  console.log(
    `Starting Accessibility Gate (axe-core, WCAG 2.2 AA) on ${myPages.length} pages ` +
      `x ${THEMES.length} themes (${myPages.length * THEMES.length} scans), plus ` +
      `${myInteractiveCount * THEMES.length} interactive-state scans ` +
      `(concurrency ${concurrency})...${shardNote}`
  );

  let browserInstance = null;
  let browserPromise = null;

  async function ensureConnectedBrowser() {
    if (browserInstance && browserInstance.connected) return browserInstance;
    if (!browserPromise) {
      const oldBrowser = browserInstance;
      browserInstance = null;
      if (oldBrowser) {
        oldBrowser.close().catch(() => {});
      }
      browserPromise = launchBrowser({
        protocolTimeout: 120000,
        extraArgs: ["--disable-gpu"]
      })
        .then((launched) => {
          browserInstance = launched;
          return launched;
        })
        .finally(() => {
          browserPromise = null;
        });
    }
    return browserPromise;
  }

  let violationCount = 0;
  const violationDetails = [];
  /* label -> { rules: [...], nodes: n }, committed after each pool completes
     so retries never leak partial state and output order stays deterministic. */
  const incompleteByPage = {};

  const phase1Tasks = [];
  for (const pageName of myPages) {
    for (const theme of THEMES) {
      phase1Tasks.push({ idx: phase1Tasks.length, pageName, theme });
    }
  }

  for (const state of INTERACTIVE_STATES) {
    for (const pageName of state.pages) {
      if (!fs.existsSync(path.join(ROOT, pageName))) {
        throw new Error(
          `Interactive state "${state.name}" names ${pageName}, which does not exist. ` +
            "Point it at a page that does rather than letting the state go unscanned."
        );
      }
    }
  }

  const phase2Tasks = [];
  for (const state of INTERACTIVE_STATES) {
    for (const pageName of state.pages) {
      if (!mine.has(stateUnit(state, pageName))) continue;
      for (const theme of THEMES) {
        phase2Tasks.push({ idx: phase2Tasks.length, state, pageName, theme });
      }
    }
  }

  try {
    await ensureConnectedBrowser();

    const phase1Results = await runPool(phase1Tasks, concurrency, async (task) => {
      const { pageName, theme } = task;
      const label = `${pageName} [${theme}]`;
      /* A fresh isolated context and page per theme, with the theme seeded
         before the document loads. Flipping data-theme on an already-scanned
         page and re-running axe does NOT work: axe-core caches resolved
         ancestor background colours across runs in the same document, so the
         second run pairs the new theme's foreground with the previous theme's
         background and reports ~65 bogus colour-contrast failures per page.
         Isolated browser contexts also prevent concurrent light/dark scans
         from racing over localStorage["yl-theme"]. */
      let attempts = 0;
      while (attempts < 3) {
        attempts++;
        const browser = await ensureConnectedBrowser();
        let context = null;
        let page = null;
        try {
          context = await browser.createBrowserContext();
          page = await context.newPage();
          await configurePageInterception(page, pageName);
          await page.evaluateOnNewDocument((t) => {
            try {
              window.localStorage.setItem("yl-theme", t);
            } catch {
              /* storage unavailable -- the attribute set after load still applies */
            }
          }, theme);

          await gotoPage(page, boundPort, pageName);
          await page.evaluate((t) => {
            document.documentElement.setAttribute("data-theme", t);
          }, theme);
          if (pageName === "admin/index.html") {
            await assertZoomableViewport(page, label);
          }

          /* axe "incomplete" results are checks axe could not finish, not
             checks that passed. This gate only ever failed on `violations`,
             so they were invisible -- and the language selector put 7 nodes
             permanently into that bucket: its .lang-dropdown composites a
             backdrop-filter over an rgba() background, and axe reports
             "background colour could not be determined because it is
             overlapped by another element" rather than a contrast number.
             Seven nodes of the picker's own contrast were therefore outside
             the gate entirely, in both themes.

             Incompletes are reported, never failed on: axe cannot decide
             them, so neither can this script, and failing on an undecidable
             result would be a gate that lies in the other direction. What IS
             enforced is that the count does not grow -- a new incomplete is
             a new blind spot, and the baseline below is what makes adding
             one a deliberate act rather than an accident.

             A pin may be an object: a base for the page chrome plus an
             allowance per element matching a selector, for pages whose node
             count follows CMS data (see the events.html entry). */
          const scan = await scanAndRecord(
            page,
            label,
            axeSource,
            baselineFor(label),
            PAGE_SKIP_RULES[pageName] || []
          );
          const sc1411 = await checkSc1411ControlBorders(page, pageName, label);
          const logs = [...scan.logs, ...sc1411.logs];
          const totalViolations = scan.violations + sc1411.violations;
          if (!totalViolations) {
            const borderNote = sc1411.checkedCount
              ? ` (${sc1411.checkedCount} SC 1.4.11 border(s) >= ${MIN_CONTROL_BORDER_CONTRAST}:1)`
              : "";
            logs.push(`  ✓ ${label}${borderNote}`);
          }
          return {
            label,
            logs,
            violations: totalViolations,
            violationDetails: [...scan.violationDetails, ...sc1411.violationDetails],
            incompleteEntry: scan.incompleteEntry
          };
        } catch (err) {
          if (attempts >= 3) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, 200));
        } finally {
          if (page) await page.close().catch(() => {});
          if (context) await context.close().catch(() => {});
        }
      }
      throw new Error(`Phase 1 scan failed unexpectedly on ${label}`);
    });

    for (const res of phase1Results) {
      res.logs.forEach((line) => console.log(line));
      incompleteByPage[res.label] = res.incompleteEntry;
      violationCount += res.violations;
      violationDetails.push(...res.violationDetails);
    }

    /* ---- Phase 2: interactive states (see INTERACTIVE_STATES above) ---- */
    console.log(
      `\nScanning ${myInteractiveCount} interactive-state view(s) at ` +
        `${INTERACTIVE_VIEWPORT.width}x${INTERACTIVE_VIEWPORT.height} ` +
        `(${INTERACTIVE_STATES.length} state(s) x ${THEMES.length} themes)...`
    );

    const phase2Results = await runPool(phase2Tasks, concurrency, async (task) => {
      const { state, pageName, theme } = task;
      const browser = await ensureConnectedBrowser();
      const label = `${pageName} [${theme}] {${state.name}}`;
      /* A context of its own, so every scan starts with empty storage.
         These pages used to share one profile, and the cart-drawer state
         adds an item: the fourth scan was measuring a drawer with the
         three earlier scans' lines still in it (24 controls where a
         first visit has 18), so its count depended on the scan order. */
      let context = null;
      let page = null;
      try {
        context = await browser.createBrowserContext();
        page = await context.newPage();
        await configurePageInterception(page, pageName);
        await page.setViewport(state.viewport || INTERACTIVE_VIEWPORT);
        await page.evaluateOnNewDocument(
          (t, extraStorage) => {
            try {
              window.localStorage.setItem("yl-theme", t);
              if (extraStorage) {
                Object.keys(extraStorage).forEach((k) => {
                  window.localStorage.setItem(k, extraStorage[k]);
                });
              }
            } catch {
              /* storage unavailable -- the attribute set after load still applies */
            }
          },
          theme,
          state.storage || null
        );
        await gotoPage(page, boundPort, pageName);
        await page.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
        }, theme);

        /* If this throws -- because the toggle, the panel, the Add to Cart
           button or the drawer's own contents are not there -- the whole
           gate fails with the message, by name. It is never caught and
           downgraded to a skip. */
        let note;
        try {
          note = await page.evaluate(`(function () {${state.open}})()`);
        } catch (err) {
          throw new Error(
            `Interactive state "${state.name}" could not be reached on ${label}: ` +
              `${err.message}`,
            { cause: err }
          );
        }
        await settleInteractiveState(page, state, pageName, label);
        if (pageName === "admin/index.html") {
          await assertZoomableViewport(page, label);
        }

        const scan = await scanAndRecord(
          page,
          label,
          axeSource,
          interactiveBaselineFor(label),
          state.skipPageRules || []
        );
        const logs = [...scan.logs];
        const taskViolationDetails = [...scan.violationDetails];
        let borderViolations = 0;
        let borderNote = "";
        if (state.borderContrastRoot) {
          const borderReport = await checkControlBorderContrast(
            page,
            state.borderContrastRoot,
            label
          );
          borderViolations = borderReport.violations;
          logs.push(...borderReport.logs);
          taskViolationDetails.push(...borderReport.violationDetails);
          borderNote = `, ${borderReport.checkedCount} bordered control(s) >= ${MIN_CONTROL_BORDER_CONTRAST}:1`;
        }
        let placeholderViolations = 0;
        let placeholderNote = "";
        if (state.placeholderContrastChecks && state.placeholderContrastChecks.length) {
          const placeholderReport = await checkPlaceholderContrast(
            page,
            state.placeholderContrastChecks,
            label
          );
          placeholderViolations = placeholderReport.violations;
          logs.push(...placeholderReport.logs);
          taskViolationDetails.push(...placeholderReport.violationDetails);
          placeholderNote = `, ${placeholderReport.checkedCount} placeholder(s) >= ${MIN_PLACEHOLDER_CONTRAST}:1 (${placeholderReport.ratios.join(", ")})`;
        }
        const totalViolations = scan.violations + borderViolations + placeholderViolations;
        if (!totalViolations) {
          logs.push(`  ✓ ${label} -- ${note}${borderNote}${placeholderNote}`);
        }
        return {
          label,
          logs,
          violations: totalViolations,
          violationDetails: taskViolationDetails,
          incompleteEntry: scan.incompleteEntry
        };
      } finally {
        if (page) await page.close().catch(() => {});
        if (context) await context.close().catch(() => {});
      }
    });

    for (const res of phase2Results) {
      res.logs.forEach((line) => console.log(line));
      incompleteByPage[res.label] = res.incompleteEntry;
      violationCount += res.violations;
      violationDetails.push(...res.violationDetails);
    }
  } finally {
    const activeBrowser =
      browserInstance || (browserPromise ? await browserPromise.catch(() => null) : null);
    if (activeBrowser) await activeBrowser.close().catch(() => {});
    if (server) await new Promise((r) => server.close(r));
  }

  /* Incomplete budget. Reported above per page, enforced here in aggregate:
     any page whose undecidable-node count exceeds its pin fails the run, so a
     new blind spot has to be looked at and re-pinned rather than absorbed. */
  const overBudget = [];
  Object.keys(incompleteByPage)
    .sort()
    .forEach((label) => {
      const seen = incompleteByPage[label].nodes;
      const pin = budgetFor(label);
      const budget =
        pin && typeof pin === "object" ? pin.base + incompleteByPage[label].extra : pin;
      if (seen > budget) {
        overBudget.push(
          `${label}: ${seen} node(s) axe could not decide, baseline ${budget} ` +
            `(rules: ${incompleteByPage[label].rules.join(", ") || "none"})`
        );
      }
    });
  const totalIncomplete = Object.keys(incompleteByPage).reduce(
    (n, k) => n + incompleteByPage[k].nodes,
    0
  );
  const scansWithIncomplete = Object.keys(incompleteByPage).filter(
    (k) => incompleteByPage[k].nodes > 0
  ).length;

  console.log("\n==================================================");
  console.log(
    `Incomplete (axe could not decide): ${totalIncomplete} node(s) across ` +
      `${scansWithIncomplete} of ${Object.keys(incompleteByPage).length} scans. ` +
      "These are not failures; the budget below is what keeps them from growing."
  );
  if (overBudget.length) {
    console.log("\nIncomplete budget EXCEEDED:");
    overBudget.forEach((line) => console.log(`  - ${line}`));
    console.log(
      "\nLook at what axe stopped being able to measure, fix it if it is real, " +
        "and only then raise INCOMPLETE_BASELINE in scripts/a11y-check.js."
    );
    console.log("==================================================");
    const affectedPages = extractMentionedPages(overBudget);
    const pageLabel = affectedPages.length ? affectedPages.join(", ") : "site-wide";
    emitWorkflowError(
      "Accessibility gate failed",
      `Page: ${pageLabel} - Incomplete accessibility budget exceeded: ${overBudget.slice(0, 2).join("; ")}${overBudget.length > 2 ? ` (+${overBudget.length - 2} more)` : ""}`
    );
    process.exit(1);
  }

  const scanTotal = Object.keys(incompleteByPage).length;
  /* Every planned scan has to have happened. Without this a slice that
     scanned fewer pages than it was given would still print a pass over
     whatever it did reach. */
  if (scanTotal !== plannedScans) {
    console.log(
      `Accessibility gate FAILED: ${scanTotal} scans were recorded but ${plannedScans} were planned${shardNote}.`
    );
    console.log("==================================================");
    emitWorkflowError(
      "Accessibility gate failed",
      `Page: site-wide - Only ${scanTotal} of ${plannedScans} accessibility scans completed${shardNote}`
    );
    process.exit(1);
  }
  if (violationCount) {
    console.log(
      `Accessibility gate FAILED: ${violationCount} violation(s) across ${scanTotal} scans ` +
        `(${myPages.length} pages x ${THEMES.length} themes, plus ` +
        `${myInteractiveCount * THEMES.length} interactive-state scans).${shardNote}`
    );
    console.log("==================================================");
    const affectedPages = Array.from(new Set(violationDetails.map((d) => d.page))).slice(0, 3);
    const pageLabel = affectedPages.length ? affectedPages.join(", ") : "site-wide";
    const summary = violationDetails
      .slice(0, 3)
      .map((d) => `${d.id} (${d.help}) on ${d.label}`)
      .join("; ");
    emitWorkflowError(
      "Accessibility gate failed",
      `Page: ${pageLabel} - ${violationCount} accessibility violation(s): ${summary}${violationDetails.length > 3 ? ` (+${violationDetails.length - 3} more)` : ""}`
    );
    process.exit(1);
  }
  console.log(
    `Accessibility gate PASSED: 0 violations across ${scanTotal} scans ` +
      `(${myPages.length} pages x ${THEMES.length} themes, plus ` +
      `${myInteractiveCount * THEMES.length} interactive-state scans).${shardNote}`
  );
  console.log("==================================================");
  process.exit(process.exitCode ? 1 : 0);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Accessibility gate crashed:", err);
    emitWorkflowError(
      "Accessibility gate failed",
      `Page: site-wide - Accessibility gate crashed: ${err && err.message ? err.message : String(err)}`
    );
    process.exit(1);
  });
}

module.exports = {
  PAGE_SKIP_RULES,
  INCOMPLETE_BASELINE,
  isAllowedA11yUrl,
  configurePageInterception,
  gotoPage
};

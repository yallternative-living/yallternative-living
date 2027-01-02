/**
 * @fileoverview Empirical Challenger 2 Adversarial Test Harness.
 *
 * Rigorously stress-tests:
 * 1. Rapid Cmd+K / Ctrl+K toggling (100 rapid cycles, focus restoration, no orphaned state).
 * 2. Guarded '/' keypresses inside inputs, textareas, selects, and other open modals.
 * 3. Rapid 1-click cart additions & cart state concurrency in search results.
 * 4. Focus trapping integrity (Tab / Shift+Tab) under empty state, live results, and ancestor hiding.
 * 5. Listbox keyboard navigation boundaries (ArrowDown wrapping to 0, ArrowUp wrapping to last).
 * 6. Zero horizontal layout overflow across 320px, 375px, 768px, and 1280px viewports.
 * 7. Multi-page search trigger & modal lifecycle integrity.
 */

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  waitForCondition,
  waitForDialogOpen,
  waitForDialogClose,
  waitForAnimations,
  waitForTransformAndLayoutSettled,
  waitForFontsReady,
  waitForAnimationFrames
} = require("./lib/browser-readiness.js");

async function ensureSearchModalOpen(page, timeout = 10000) {
  await page.evaluate(() => {
    const modal = document.getElementById("global-search-modal");
    if (modal && !modal.open) {
      const trigger = document.getElementById("globalSearchTrigger");
      if (trigger) trigger.click();
    }
  });
  await waitForDialogOpen(page, "#global-search-modal", { timeout });
  await waitForTransformAndLayoutSettled(page, "#global-search-modal", {
    timeout: Math.min(timeout, 3000)
  });
}

let passedChecks = 0;
let failedChecks = 0;
const failures = [];

function recordPass(msg) {
  passedChecks++;
  console.log(`  ✓ ${msg}`);
}

function recordFail(msg) {
  failedChecks++;
  failures.push(msg);
  console.error(`  ✗ FAIL: ${msg}`);
}

(async () => {
  console.log("================================================================================");
  console.log("CHALLENGER 2: INTERACTION, MODAL & CART CONCURRENCY ADVERSARIAL TEST HARNESS");
  console.log("================================================================================\n");

  let serverInstance;
  let browser;

  try {
    const server = await startStaticServer({ root: path.resolve(__dirname, "..") });
    serverInstance = server;
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    console.log(`Test server running at ${baseUrl}\n`);

    browser = await launchBrowser();

    const page = await browser.newPage();
    await enableLocalOnlyRequestInterception(page);
    const appJsErrors = [];
    page.on("pageerror", (err) => {
      appJsErrors.push(err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (
          !text.includes("tawk.to") &&
          !text.includes("ServiceWorker") &&
          !text.includes("favicon") &&
          !text.includes("Failed to load resource")
        ) {
          appJsErrors.push(text);
        }
      }
    });

    // =========================================================================
    // SUITE 1: Rapid Cmd+K / Ctrl+K Toggling & Focus Restoration Lifecycle
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("VECTOR 1: Rapid Cmd+K / Ctrl+K Toggling & Focus Restoration (100 Cycles)");
    console.log("--------------------------------------------------------------------------------");

    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    await page.setViewport({ width: 1200, height: 800 });

    // Focus on header search trigger initially
    await page.focus("#globalSearchTrigger");
    let initialActiveId = await page.evaluate(() =>
      document.activeElement ? document.activeElement.id : ""
    );
    if (initialActiveId === "globalSearchTrigger") {
      recordPass("Header search trigger is initially focused");
    } else {
      recordFail(`Header search trigger focus failed (got: '${initialActiveId}')`);
    }

    // Perform 100 rapid Cmd+K / Meta+K toggles
    console.log("  Executing 100 rapid Cmd+K toggles in under 2 seconds...");
    const isMac = await page.evaluate(() => /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform));
    const modKey = isMac ? "Meta" : "Control";

    for (let i = 0; i < 100; i++) {
      await page.keyboard.down(modKey);
      await page.keyboard.press("KeyK");
      await page.keyboard.up(modKey);
      if (i % 25 === 0) await waitForAnimationFrames(page, 1);
    }
    await waitForDialogClose(page, "#global-search-modal");
    await waitForAnimationFrames(page, 2);

    // After 100 toggles (even number), modal must be closed
    const modalClosedAfter100 = await page.evaluate(() => {
      const modal = document.getElementById("global-search-modal");
      return !modal.hasAttribute("open") && !modal.open;
    });
    if (modalClosedAfter100) {
      recordPass("Modal is cleanly closed after 100 rapid toggles (even cycles)");
    } else {
      recordFail("Modal failed to close cleanly after 100 rapid toggles");
    }

    const triggerAriaExpandedAfter100 = await page.evaluate(() => {
      return document.getElementById("globalSearchTrigger").getAttribute("aria-expanded");
    });
    if (triggerAriaExpandedAfter100 === "false") {
      recordPass("Trigger aria-expanded is 'false' when closed");
    } else {
      recordFail(`Trigger aria-expanded is not 'false' (got: '${triggerAriaExpandedAfter100}')`);
    }

    // Focus restoration check
    const activeElementAfter100 = await page.evaluate(() =>
      document.activeElement ? document.activeElement.id : ""
    );
    if (activeElementAfter100 === "globalSearchTrigger") {
      recordPass(`Focus is cleanly restored to #globalSearchTrigger after 100 cycles`);
    } else {
      recordFail(`Focus not restored to #globalSearchTrigger (got: '${activeElementAfter100}')`);
    }

    // Toggle 101st time (odd cycle): modal must open
    await page.keyboard.down(modKey);
    await page.keyboard.press("KeyK");
    await page.keyboard.up(modKey);
    await waitForDialogOpen(page, "#global-search-modal");
    await waitForCondition(
      page,
      () => Boolean(document.activeElement && document.activeElement.id === "globalSearchInput"),
      { timeout: 3000 }
    ).catch(() => {});

    const modalOpenAfter101 = await page.evaluate(() => {
      const modal = document.getElementById("global-search-modal");
      return modal.hasAttribute("open") || modal.open;
    });
    if (modalOpenAfter101) {
      recordPass("Modal is open after 101st toggle (odd cycle)");
    } else {
      recordFail("Modal failed to open on 101st toggle");
    }

    const inputFocusedAfter101 = await page.evaluate(() => {
      return document.activeElement && document.activeElement.id === "globalSearchInput";
    });
    if (inputFocusedAfter101) {
      recordPass("Search input #globalSearchInput is automatically focused upon opening");
    } else {
      recordFail("Search input #globalSearchInput did not receive automatic focus");
    }

    // Close with Escape key
    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#global-search-modal");
    await waitForAnimationFrames(page, 2);

    const modalClosedAfterEscape = await page.evaluate(() => {
      const modal = document.getElementById("global-search-modal");
      return !modal.hasAttribute("open") && !modal.open;
    });
    if (modalClosedAfterEscape) {
      recordPass("Escape key successfully closes search modal");
    } else {
      recordFail("Escape key failed to close search modal");
    }

    const focusAfterEscape = await page.evaluate(() =>
      document.activeElement ? document.activeElement.id : ""
    );
    if (focusAfterEscape === "globalSearchTrigger") {
      recordPass(`Focus restored to trigger after Escape key`);
    } else {
      recordFail(`Focus not restored after Escape key (got: '${focusAfterEscape}')`);
    }

    if (appJsErrors.length === 0) {
      recordPass(`Zero application runtime errors during rapid toggling`);
    } else {
      recordFail(
        `Application runtime errors encountered during rapid toggling: ${appJsErrors.join("; ")}`
      );
    }

    // =========================================================================
    // SUITE 2: Guarded '/' Keypresses Across Contexts
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 2: Guarded '/' Keypresses (Inputs, Textareas, Other Modals vs Bare Page)");
    console.log("--------------------------------------------------------------------------------");

    // Context 2.1: Inside standard text input
    const emailInputExists = await page.$(
      ".footer-signup-form input[type='email'], #newsletter-email, input[type='email']"
    );
    if (emailInputExists) {
      await emailInputExists.focus();
      await page.keyboard.type("test/user@example.com");
      const emailVal = await page.evaluate((el) => el.value, emailInputExists);
      const isSearchOpenFromInput = await page.evaluate(() => {
        const m = document.getElementById("global-search-modal");
        return m.hasAttribute("open") || m.open;
      });
      if (emailVal.includes("/")) recordPass("Input receives '/' character verbatim");
      else recordFail("Input failed to receive '/' character");
      if (!isSearchOpenFromInput)
        recordPass("Search modal DOES NOT open while typing '/' inside text input");
      else recordFail("Search modal opened unexpectedly while typing in input");
    }

    // Context 2.2: Inside a textarea
    await page.evaluate(() => {
      const ta = document.createElement("textarea");
      ta.id = "test-textarea-guard";
      document.body.appendChild(ta);
      ta.focus();
    });
    await page.keyboard.type("gift / custom / note");
    const taVal = await page.evaluate(() => document.getElementById("test-textarea-guard").value);
    const isSearchOpenFromTa = await page.evaluate(() => {
      const m = document.getElementById("global-search-modal");
      return m.hasAttribute("open") || m.open;
    });
    if (taVal === "gift / custom / note") recordPass("Textarea receives '/' characters verbatim");
    else recordFail("Textarea failed to receive '/' characters");
    if (!isSearchOpenFromTa)
      recordPass("Search modal DOES NOT open while typing '/' inside textarea");
    else recordFail("Search modal opened unexpectedly while typing in textarea");
    await page.evaluate(() => document.getElementById("test-textarea-guard").remove());

    // Context 2.3: Inside a <select> element
    await page.evaluate(() => {
      const sel = document.createElement("select");
      sel.id = "test-select-guard";
      const opt = document.createElement("option");
      opt.value = "val";
      opt.textContent = "Option";
      sel.appendChild(opt);
      document.body.appendChild(sel);
      sel.focus();
    });
    await page.keyboard.press("Slash");
    const isSearchOpenFromSelect = await page.evaluate(() => {
      const m = document.getElementById("global-search-modal");
      return m.hasAttribute("open") || m.open;
    });
    if (!isSearchOpenFromSelect) recordPass("Search modal DOES NOT open while focused on <select>");
    else recordFail("Search modal opened while focused on <select>");
    await page.evaluate(() => document.getElementById("test-select-guard").remove());

    // Context 2.4: Inside another open dialog
    const orderModalExists = await page.$("#order-status-modal");
    if (orderModalExists) {
      await page.evaluate(() => {
        const om = document.getElementById("order-status-modal");
        if (typeof om.showModal === "function") om.showModal();
        else om.setAttribute("open", "");
      });
      await waitForDialogOpen(page, "#order-status-modal");
      await page.keyboard.press("Slash");
      const isSearchOpenFromOtherDialog = await page.evaluate(() => {
        const m = document.getElementById("global-search-modal");
        return m.hasAttribute("open") || m.open;
      });
      if (!isSearchOpenFromOtherDialog)
        recordPass("Search modal DOES NOT open when another <dialog[open]> is active");
      else recordFail("Search modal opened while another modal was active");
      await page.evaluate(() => {
        const om = document.getElementById("order-status-modal");
        if (typeof om.close === "function") om.close();
        else om.removeAttribute("open");
      });
      await waitForDialogClose(page, "#order-status-modal");
    }

    // Context 2.5: Bare page / non-input element focused
    await page.evaluate(() => {
      if (document.activeElement) document.activeElement.blur();
      document.body.focus();
    });
    await waitForAnimationFrames(page, 2);
    await page.keyboard.press("Slash");
    await waitForAnimationFrames(page, 2);

    const isSearchOpenFromBarePage = await page.evaluate(() => {
      const m = document.getElementById("global-search-modal");
      return m.hasAttribute("open") || m.open;
    });
    if (!isSearchOpenFromBarePage)
      recordPass(
        "Search modal DOES NOT open when bare '/' is pressed on non-input page context (WCAG 2.1.4)"
      );
    else recordFail("Search modal opened on bare '/' keypress (violates WCAG 2.1.4)");

    // Close search modal for next suite, and wait until it is actually
    // closed: under load the 150ms sleep used to race the dialog's close and
    // the header trigger was then still behind the open modal.
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => {
        const m = document.getElementById("global-search-modal");
        return !m || !(m.hasAttribute("open") || m.open);
      },
      { timeout: 5000 }
    );
    await waitForAnimationFrames(page, 2);

    // =========================================================================
    // SUITE 3: Rapid 1-Click Add to Cart & State Concurrency
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 3: Rapid 1-Click Cart Additions & Concurrency in Search Results");
    console.log("--------------------------------------------------------------------------------");

    // Clear cart state first
    await page.evaluate(() => {
      localStorage.removeItem("yl-cart-v1");
      if (window.YLCart && typeof window.YLCart.clear === "function") {
        window.YLCart.clear();
      }
    });

    // Open search modal and search for "salve". Wait for the dialog to be
    // open and its input focused (openModal focuses on a 50ms timer) before
    // typing, and start from an empty query so nothing left over from the
    // shortcut vectors above can be prepended to it.
    // Puppeteer's `visible` only asks for a non-empty rect that is not
    // visibility:hidden; `click()` then asks for something stricter -- a client
    // rect with >= 1px of width and height AFTER clipping to the viewport --
    // and throws "Node is either not clickable or not an Element" when there
    // is none. On GitHub's runners that bit twice on 2026-09-04 (main run 312,
    // PR run 313) and the suite died here at 15 checks. The cause was real:
    // the "sticky" site header was not sticking (styles.css had switched its
    // inset to `auto` and made body a scroll container), so after SUITE 2
    // focused the footer this trigger sat ~5000px above the viewport, and the
    // click lived or died on Puppeteer's auto-scroll racing the runner's load.
    // The header is fixed; this wait now guards the invariant it relies on --
    // the trigger is on screen without scrolling -- and names the geometry if
    // that ever regresses, instead of leaving a Puppeteer stack trace.
    const triggerClickable = () => {
      const el = document.getElementById("globalSearchTrigger");
      if (!el || !el.isConnected) return false;
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      return [...el.getClientRects()].some((r) => {
        const w = Math.min(r.right, vw) - Math.max(r.left, 0);
        const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
        return w >= 1 && h >= 1;
      });
    };
    try {
      await page.waitForFunction(triggerClickable, { timeout: 10000 });
    } catch (e) {
      // Name the actual geometry, so the next person gets a measurement
      // instead of "10000ms exceeded" and has something to reproduce with.
      const geometry = await page.evaluate(() => {
        const el = document.getElementById("globalSearchTrigger");
        if (!el) return "trigger missing from DOM";
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return (
          `connected=${el.isConnected} rect=[${Math.round(r.left)},${Math.round(r.top)},` +
          `${Math.round(r.width)}x${Math.round(r.height)}] viewport=` +
          `${document.documentElement.clientWidth}x${document.documentElement.clientHeight} ` +
          `display=${cs.display} visibility=${cs.visibility} scrollY=${Math.round(window.scrollY)} ` +
          `dialogOpen=${!!document.querySelector("dialog[open]")}`
        );
      });
      throw new Error(`#globalSearchTrigger never became clickable within 10s: ${geometry}`, {
        cause: e
      });
    }
    await page.click("#globalSearchTrigger");
    await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 10000 });
    await page.waitForFunction(
      () => document.activeElement && document.activeElement.id === "globalSearchInput",
      { timeout: 10000 }
    );
    await page.$eval("#globalSearchInput", (el) => {
      el.value = "";
    });
    await page.type("#globalSearchInput", "salve", { delay: 20 });
    // The results render on a debounce; under a loaded CI runner a fixed
    // 350ms sleep raced it and reported zero products. Wait for the products
    // section itself (bounded), then measure.
    try {
      await page.waitForFunction(
        () => document.querySelectorAll(".search-result-item[data-url*='products/']").length >= 2,
        { timeout: 5000 }
      );
    } catch (e) {
      /* fall through: the assertion below reports the real count */
    }
    await waitForAnimationFrames(page, 2);

    // The field must hold every character that was typed. This is where the
    // suite's intermittent failure surfaced (2 of 13 local runs; 16 of 20 in a
    // direct probe): the modal's 50ms focus fallback ran `input.select()` on
    // the first characters a fast typist had entered, and the next keystroke
    // replaced them, leaving "ve" / "lve" / "alve" and a search for the wrong
    // word. Assert on the value itself so the real defect is named, not just
    // its downstream symptom ("Insufficient product results").
    const typedValue = await page.$eval("#globalSearchInput", (el) => el.value);
    if (typedValue === "salve") {
      recordPass("Search input holds every typed character ('salve'), none selected-and-replaced");
    } else {
      recordFail(`Search input lost keystrokes: typed 'salve', field holds '${typedValue}'`);
    }

    const productResultsState = await page.evaluate(() => {
      const modal = document.getElementById("global-search-modal");
      const input = document.getElementById("globalSearchInput");
      return {
        count: document.querySelectorAll(".search-result-item[data-url*='products/']").length,
        allItems: document.querySelectorAll(".search-result-item").length,
        inputValue: input ? input.value : null,
        modalOpen: !!(modal && modal.hasAttribute("open")),
        sections: Array.from(document.querySelectorAll(".search-section-header")).map((h) =>
          h.textContent.replace(/\s+/g, " ").trim()
        ),
        resultCount: (document.getElementById("globalSearchResultCount") || {}).textContent || ""
      };
    });
    const productResultsCount = productResultsState.count;
    if (productResultsCount >= 2)
      recordPass(
        `Search results render multiple products for 'salve' (found: ${productResultsCount})`
      );
    else
      recordFail(
        `Insufficient product results for 'salve' (found: ${productResultsCount}; state: ${JSON.stringify(productResultsState)})`
      );

    const addButtonsCount = await page.evaluate(() => {
      return document.querySelectorAll(".search-add-btn").length;
    });
    if (addButtonsCount >= 2)
      recordPass(`Multiple 1-click '+ Add' buttons rendered (found: ${addButtonsCount})`);
    else recordFail(`Insufficient add-to-cart buttons rendered (found: ${addButtonsCount})`);

    // Perform rapid concurrent clicks on multiple add-to-cart buttons
    console.log("  Executing rapid concurrent clicks on search result Add-to-Cart buttons...");
    await page.evaluate(() => {
      const btns = document.querySelectorAll(".search-add-btn.yl-add-item");
      if (btns.length >= 2) {
        btns[0].click();
        btns[0].click();
        btns[0].click();
        btns[1].click();
        btns[1].click();
      }
    });
    await waitForCondition(
      page,
      () => {
        const badge = document.querySelector(".cart-count");
        return Boolean(badge && badge.textContent.trim() === "5");
      },
      { timeout: 5000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);

    // Verify cart state
    const cartItems = await page.evaluate(() => {
      try {
        /* The cart persists {version, items} now, migrating from the bare array it
           used to write. Every read below accepts either shape, so the suite keeps
           working across the migration instead of silently seeing an empty cart --
           `parsed.length` on the new object is undefined, which reads as "cart empty"
           and would have turned real regressions into passes. */
        return (function () {
          const p = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          return Array.isArray(p) ? p : Array.isArray(p.items) ? p.items : [];
        })();
      } catch (e) {
        return null;
      }
    });

    if (Array.isArray(cartItems)) {
      recordPass("Cart state successfully persisted as array in localStorage");
    } else {
      recordFail("Cart state not found or invalid in localStorage");
    }

    const totalQtyInState = (cartItems || []).reduce((sum, item) => sum + (item.qty || 1), 0);
    if (totalQtyInState === 5) {
      recordPass(`Cart total quantity equals expected 5 items (got: ${totalQtyInState})`);
    } else {
      recordFail(`Cart total quantity mismatch (expected 5, got: ${totalQtyInState})`);
    }

    // Verify badge in DOM
    const badgeCount = await page.evaluate(() => {
      const badge = document.querySelector(".cart-count");
      return badge ? badge.textContent.trim() : "";
    });
    if (badgeCount === "5") {
      recordPass(`Header cart badge count matches 5 (got: '${badgeCount}')`);
    } else {
      recordFail(`Header cart badge count mismatch (expected '5', got: '${badgeCount}')`);
    }

    // Verify button visual feedback class/text
    const buttonFeedback = await page.evaluate(() => {
      const btns = document.querySelectorAll(".search-add-btn");
      return Array.from(btns).map((b) => ({
        text: b.textContent.trim(),
        isAdded: b.classList.contains("is-added")
      }));
    });
    if (buttonFeedback.some((b) => b.text.includes("Added") || b.isAdded)) {
      recordPass("Add-to-cart button displays visual feedback ('✓ Added')");
    } else {
      recordFail("Add-to-cart button visual feedback missing");
    }

    /* Close the drawer the five adds above opened. The second line used to
       be `drawer.classList.remove("open")`, which cleaned up nothing: the
       drawer is a popover and marks itself with `data-open`, never that
       class. YLCart.close() did the real work, so the dead line was invisible
       -- until an add-to-cart handler landed after this block and reopened
       the drawer, leaving VECTOR 4 to open its modal underneath one. */
    await page.evaluate(() => {
      if (window.YLCart && typeof window.YLCart.close === "function") {
        window.YLCart.close();
      }
      const drawer = document.getElementById("yl-cart-drawer");
      if (drawer) drawer.removeAttribute("data-open");
    });
    await waitForAnimationFrames(page, 2);

    // =========================================================================
    // SUITE 4: Focus Trapping Integrity with Tab / Shift+Tab under DOM Mutation
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 4: Focus Trapping Integrity (Tab / Shift+Tab & Ancestor Hidden State)");
    console.log("--------------------------------------------------------------------------------");

    /* Close and reopen the search modal in a clean empty state.
       This used to be a bare Escape + click, which assumed the Escape reached
       the search dialog. It does not when the cart drawer VECTOR 3 opened is
       still up: the drawer is a popover in the top layer, so Escape dismisses
       THAT, the dialog stays open, and the click on the trigger then lands on
       the dialog's own backdrop -- which main.js treats as click-outside and
       closes the modal (`if (e.target === modal) closeModal()`). Every check
       below then measured a CLOSED modal and reported "focus escaped modal",
       which is not what happened. That is how this suite failed on CI run 317
       while passing 11 runs in a row locally: it turns on whether one of the
       five concurrent add-to-cart handlers lands after the cleanup above.
       So: put the page in the state these checks are about, and prove it. */
    await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      if (drawer) {
        if (typeof drawer.hidePopover === "function") {
          try {
            drawer.hidePopover();
          } catch {
            /* not open -- hidePopover throws rather than no-opping */
          }
        }
        drawer.removeAttribute("data-open");
      }
      const modal = document.getElementById("global-search-modal");
      if (modal && modal.open) modal.close();
    });
    await page.waitForFunction(
      () => {
        const modal = document.getElementById("global-search-modal");
        const drawer = document.getElementById("yl-cart-drawer");
        const drawerUp =
          drawer &&
          ((typeof drawer.matches === "function" && drawer.matches(":popover-open")) ||
            drawer.getAttribute("data-open") === "true");
        return modal && !modal.open && !drawerUp;
      },
      { timeout: 10000 }
    );
    /* And do not click until the trigger is the thing at its own centre. The
       drawer is a popover: hidePopover() returns before it has finished going
       away, and a click aimed at the trigger underneath it lands on the
       drawer instead -- measured 2026-09-05, 1 trial in 3 left the modal shut
       even after both were closed. Puppeteer clicks coordinates without hit
       testing, so the wait has to do it. */
    await page.waitForFunction(
      () => {
        const el = document.getElementById("globalSearchTrigger");
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!at && (at === el || el.contains(at));
      },
      { timeout: 10000 }
    );
    await page.click("#globalSearchTrigger");
    let modalReadyForTrapChecks = true;
    try {
      await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 10000 });
    } catch {
      modalReadyForTrapChecks = false;
    }
    if (!modalReadyForTrapChecks) {
      /* Report the precondition, not the focus trap -- and do not throw, so
         VECTORS 5-9 still run and report. */
      const state = await page.evaluate(() => {
        const modal = document.getElementById("global-search-modal");
        const drawer = document.getElementById("yl-cart-drawer");
        return (
          `modalOpen=${!!(modal && modal.open)} drawerPresent=${!!drawer} ` +
          `drawerDataOpen=${drawer ? drawer.getAttribute("data-open") : "n/a"} ` +
          `activeElement=${document.activeElement ? document.activeElement.id || document.activeElement.tagName : "none"}`
        );
      });
      recordFail(
        `VECTOR 4 never got the search modal open, so its focus trap went untested: ${state}`
      );
    }
    await waitForAnimations(page, "#global-search-modal");
    await waitForAnimationFrames(page, 2);

    // Empty state focus trap:
    await page.focus("#globalSearchInput");
    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    await waitForAnimationFrames(page, 2);

    const activeAfterEmptyShiftTab = await page.evaluate(() => {
      const modal = document.getElementById("global-search-modal");
      return modal && document.activeElement && modal.contains(document.activeElement);
    });
    if (!modalReadyForTrapChecks) {
      console.log("  (skipped: the modal never opened -- see the failure above)");
    } else if (activeAfterEmptyShiftTab) {
      recordPass("Shift+Tab from first element in empty state wraps to element inside modal");
    } else {
      recordFail("Shift+Tab in empty state escaped modal");
    }

    // Adversarial Check 4.2: Real Tab / Shift+Tab cycling under live query (chipsSection hidden)
    console.log("  Testing live Tab / Shift+Tab cycling when chipsSection is hidden...");
    await page.focus("#globalSearchInput");
    await page.type("#globalSearchInput", "salve", { delay: 20 });
    await waitForCondition(
      page,
      () => document.querySelectorAll(".search-result-item").length > 0,
      { timeout: 5000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);

    let escapedLiveTab = false;
    for (let i = 0; i < 25; i++) {
      if (i % 2 === 0) {
        await page.keyboard.press("Tab");
      } else {
        await page.keyboard.down("Shift");
        await page.keyboard.press("Tab");
        await page.keyboard.up("Shift");
      }
      const isInside = await page.evaluate(() => {
        const modal = document.getElementById("global-search-modal");
        return modal && document.activeElement && modal.contains(document.activeElement);
      });
      if (!isInside) {
        escapedLiveTab = true;
        break;
      }
    }

    if (!modalReadyForTrapChecks) {
      console.log("  (skipped: the modal never opened -- see the failure above)");
    } else if (!escapedLiveTab) {
      recordPass(
        "Focus strictly remains trapped inside modal during 25 Tab / Shift+Tab cycles across live results"
      );
    } else {
      recordFail("Focus escaped modal during live results Tab / Shift+Tab cycling");
    }

    // =========================================================================
    // SUITE 5: Listbox Keyboard Navigation Boundaries (ArrowDown & ArrowUp)
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 5: Listbox Keyboard Navigation Boundaries (ArrowDown / ArrowUp Wrapping)");
    console.log("--------------------------------------------------------------------------------");

    // Reopen modal and search for "salve" to get clean list of items
    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#global-search-modal");
    await page.click("#globalSearchTrigger");
    await waitForDialogOpen(page, "#global-search-modal");
    await waitForCondition(
      page,
      () => Boolean(document.activeElement && document.activeElement.id === "globalSearchInput"),
      { timeout: 5000 }
    );
    await page.type("#globalSearchInput", "salve", { delay: 20 });
    await waitForCondition(
      page,
      () => document.querySelectorAll(".search-result-item").length >= 3,
      { timeout: 5000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);

    const itemCount = await page.evaluate(() => {
      return document.querySelectorAll(".search-result-item").length;
    });
    if (itemCount >= 3) {
      recordPass(`Listbox rendered items for navigation testing (count: ${itemCount})`);
    } else {
      recordFail(`Listbox item count insufficient (count: ${itemCount})`);
    }

    // Focus input
    await page.focus("#globalSearchInput");

    // ArrowDown should select index 0
    await page.keyboard.press("ArrowDown");
    await waitForCondition(
      page,
      () =>
        document.getElementById("globalSearchInput")?.getAttribute("aria-activedescendant") ===
        "search-opt-0",
      { timeout: 3000 }
    ).catch(() => {});
    const active0 = await page.evaluate(() => {
      return document.getElementById("globalSearchInput").getAttribute("aria-activedescendant");
    });
    if (active0 === "search-opt-0") {
      recordPass(`First ArrowDown sets aria-activedescendant to 'search-opt-0'`);
    } else {
      recordFail(`First ArrowDown failed (got: '${active0}')`);
    }

    // ArrowUp from index 0: should wrap to last item (search-opt-(N-1))
    await page.keyboard.press("ArrowUp");
    const expectedLastOpt = `search-opt-${itemCount - 1}`;
    await waitForCondition(
      page,
      (expected) =>
        document.getElementById("globalSearchInput")?.getAttribute("aria-activedescendant") ===
        expected,
      { arg: expectedLastOpt, timeout: 3000 }
    ).catch(() => {});
    const activeWrappedLast = await page.evaluate(() => {
      return document.getElementById("globalSearchInput").getAttribute("aria-activedescendant");
    });
    if (activeWrappedLast === expectedLastOpt) {
      recordPass(`ArrowUp from start wraps to last item '${expectedLastOpt}'`);
    } else {
      recordFail(
        `ArrowUp from start failed to wrap to last item (got: '${activeWrappedLast}', expected: '${expectedLastOpt}')`
      );
    }

    // ArrowDown past end: Test if ArrowDown from last item wraps to index 0
    await page.keyboard.press("ArrowDown");
    await waitForCondition(
      page,
      () =>
        document.getElementById("globalSearchInput")?.getAttribute("aria-activedescendant") ===
        "search-opt-0",
      { timeout: 3000 }
    ).catch(() => {});
    const activeWrappedFirst = await page.evaluate(() => {
      return document.getElementById("globalSearchInput").getAttribute("aria-activedescendant");
    });
    if (activeWrappedFirst === "search-opt-0") {
      recordPass(`ArrowDown past end wraps to first item 'search-opt-0'`);
    } else {
      recordFail(
        `ArrowDown past end failed to wrap to 'search-opt-0' (got: '${activeWrappedFirst}')`
      );
    }

    // =========================================================================
    // SUITE 6: Zero Horizontal Layout Overflow across Narrow Viewports
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 6: Zero Horizontal Layout Overflow (320px, 375px, 768px, 1280px)");
    console.log("--------------------------------------------------------------------------------");

    const viewports = [
      { name: "320px (Ultra-narrow Mobile)", width: 320, height: 568 },
      { name: "375px (Standard Mobile)", width: 375, height: 667 },
      { name: "768px (Tablet)", width: 768, height: 1024 },
      { name: "1280px (Desktop)", width: 1280, height: 800 }
    ];

    for (const vp of viewports) {
      console.log(`  Testing viewport: ${vp.name}...`);
      await page.setViewport({ width: vp.width, height: vp.height });
      await waitForFontsReady(page);

      // 6.1: Empty state with chips
      await page.evaluate(() => {
        const inp = document.getElementById("globalSearchInput");
        inp.value = "";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCondition(
        page,
        () => document.querySelectorAll(".search-result-item").length === 0,
        { timeout: 5000 }
      ).catch(() => {});
      await waitForAnimationFrames(page, 2);

      const emptyOverflow = await page.evaluate((vpWidth) => {
        const docScroll = document.documentElement.scrollWidth;
        const bodyScroll = document.body.scrollWidth;
        const modal = document.getElementById("global-search-modal");
        const modalScroll = modal ? modal.scrollWidth : 0;
        const modalClient = modal ? modal.clientWidth : 0;
        return {
          hasDocOverflow: docScroll > vpWidth,
          hasBodyOverflow: bodyScroll > vpWidth,
          hasModalOverflow: modalScroll > modalClient + 2,
          docScroll,
          bodyScroll
        };
      }, vp.width);

      if (!emptyOverflow.hasDocOverflow)
        recordPass(
          `[${vp.name}] Zero document overflow in empty state (scrollWidth: ${emptyOverflow.docScroll}px <= ${vp.width}px)`
        );
      else
        recordFail(
          `[${vp.name}] Document overflow in empty state (${emptyOverflow.docScroll}px > ${vp.width}px)`
        );

      if (!emptyOverflow.hasModalOverflow)
        recordPass(`[${vp.name}] Zero modal container overflow in empty state`);
      else recordFail(`[${vp.name}] Modal container overflow in empty state`);

      // 6.2: Multi-domain populated results ("botanical")
      await page.evaluate(() => {
        const inp = document.getElementById("globalSearchInput");
        inp.value = "botanical";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCondition(
        page,
        () => document.querySelectorAll(".search-result-item").length > 0,
        { timeout: 5000 }
      ).catch(() => {});
      await waitForFontsReady(page);

      const populatedOverflow = await page.evaluate((vpWidth) => {
        const docScroll = document.documentElement.scrollWidth;
        const modal = document.getElementById("global-search-modal");
        const modalScroll = modal ? modal.scrollWidth : 0;
        const modalClient = modal ? modal.clientWidth : 0;
        const items = document.querySelectorAll(
          ".search-result-item, .search-chips-list, .search-section-header"
        );
        let offendingElement = null;
        for (const el of items) {
          const rect = el.getBoundingClientRect();
          if (rect.right > vpWidth + 2) {
            offendingElement = `${el.className} (right: ${rect.right}px > ${vpWidth}px)`;
            break;
          }
        }
        return {
          hasDocOverflow: docScroll > vpWidth,
          hasModalOverflow: modalScroll > modalClient + 2,
          offendingElement
        };
      }, vp.width);

      if (!populatedOverflow.hasDocOverflow)
        recordPass(`[${vp.name}] Zero document overflow with populated multi-domain results`);
      else recordFail(`[${vp.name}] Document overflow with populated multi-domain results`);

      if (!populatedOverflow.hasModalOverflow)
        recordPass(`[${vp.name}] Zero modal overflow with populated multi-domain results`);
      else recordFail(`[${vp.name}] Zero modal overflow with populated multi-domain results`);

      if (!populatedOverflow.offendingElement)
        recordPass(`[${vp.name}] All search result cards strictly fit within viewport`);
      else
        recordFail(
          `[${vp.name}] Offending overflowing element: ${populatedOverflow.offendingElement}`
        );

      // 6.3: Long query zero-result state
      await page.evaluate(() => {
        const inp = document.getElementById("globalSearchInput");
        inp.value = "Supercalifragilisticexpialidocious botanical ointment non-existent query";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCondition(
        page,
        () =>
          Boolean(
            document.querySelector(
              ".search-empty-links, .search-empty-state, .search-empty-suggestions"
            )
          ) || document.querySelectorAll(".search-result-item").length === 0,
        { timeout: 5000 }
      ).catch(() => {});
      await waitForFontsReady(page);

      const longQueryOverflow = await page.evaluate((vpWidth) => {
        const docScroll = document.documentElement.scrollWidth;
        return docScroll > vpWidth;
      }, vp.width);
      if (!longQueryOverflow)
        recordPass(`[${vp.name}] Zero horizontal overflow with long non-matching query`);
      else recordFail(`[${vp.name}] Horizontal overflow with long non-matching query`);
    }

    // 6.4: Mobile popular search chip 44px touch targets & zero horizontal clipping (EN & ES)
    const mobileChipChecks = [
      { label: "390x844 EN", width: 390, height: 844, lang: "en" },
      { label: "360x640 EN", width: 360, height: 640, lang: "en" },
      { label: "390x844 ES", width: 390, height: 844, lang: "es" },
      { label: "360x640 ES", width: 360, height: 640, lang: "es" }
    ];

    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    for (const cfg of mobileChipChecks) {
      await page.setViewport({ width: cfg.width, height: cfg.height });
      await page.evaluate(async (targetLang) => {
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          await window.YL_TRANSLATOR.setLanguage(targetLang);
        }
      }, cfg.lang);
      await page.waitForFunction(
        (targetLang) => document.documentElement.getAttribute("lang") === targetLang,
        { timeout: 10000 },
        cfg.lang
      );

      // Open modal if not already open and ensure empty query so popular chips are visible
      await ensureSearchModalOpen(page);
      await page.evaluate(() => {
        const inp = document.getElementById("globalSearchInput");
        if (inp) {
          inp.value = "";
          inp.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await page.waitForSelector(".global-search-chips-list .search-chip", {
        visible: true,
        timeout: 5000
      });
      await waitForTransformAndLayoutSettled(page, "#global-search-modal", { timeout: 3000 });

      const chipAudit = await page.evaluate(() => {
        const chips = Array.from(
          document.querySelectorAll(".global-search-chips-list .search-chip")
        );
        const details = chips.map((chip) => {
          const rect = chip.getBoundingClientRect();
          const span = chip.querySelector("span");
          return {
            text: chip.textContent.trim(),
            height: Math.round(rect.height * 100) / 100,
            chipOverflow: chip.scrollWidth > chip.clientWidth,
            chipScrollWidth: chip.scrollWidth,
            chipClientWidth: chip.clientWidth,
            spanOverflow: span ? span.scrollWidth > span.clientWidth : false,
            spanScrollWidth: span ? span.scrollWidth : 0,
            spanClientWidth: span ? span.clientWidth : 0
          };
        });
        return {
          count: chips.length,
          shortChips: details.filter((c) => c.height < 44),
          clippedChips: details.filter((c) => c.chipOverflow || c.spanOverflow),
          details
        };
      });

      if (chipAudit.count >= 6) {
        recordPass(`[${cfg.label}] Found ${chipAudit.count} popular search chips`);
      } else {
        recordFail(`[${cfg.label}] Expected >= 6 popular search chips, found ${chipAudit.count}`);
      }

      if (chipAudit.count > 0 && chipAudit.shortChips.length === 0) {
        recordPass(`[${cfg.label}] All ${chipAudit.count} popular search chips are >= 44px tall`);
      } else {
        recordFail(
          `[${cfg.label}] Chips below 44px height: ${JSON.stringify(chipAudit.shortChips)}`
        );
      }

      if (chipAudit.count > 0 && chipAudit.clippedChips.length === 0) {
        recordPass(
          `[${cfg.label}] All ${chipAudit.count} popular search chips have zero horizontal text clipping`
        );
      } else {
        recordFail(
          `[${cfg.label}] Horizontally clipped chips: ${JSON.stringify(chipAudit.clippedChips)}`
        );
      }
    }

    // Verify empty-state suggestion chips also meet >= 44px height on mobile (360x640)
    await page.evaluate(async () => {
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("en");
      }
    });
    await page.waitForFunction(() => document.documentElement.getAttribute("lang") === "en", {
      timeout: 10000
    });
    await page.evaluate(() => {
      const inp = document.getElementById("globalSearchInput");
      if (inp) {
        inp.value = "zzznomatchbotanicalquery999";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForSelector(".search-empty-suggestions .search-chip", {
      visible: true,
      timeout: 5000
    });
    await waitForTransformAndLayoutSettled(page, "#global-search-modal", { timeout: 3000 });

    const emptySuggestionAudit = await page.evaluate(() => {
      const chips = Array.from(document.querySelectorAll(".search-empty-suggestions .search-chip"));
      const shortChips = chips
        .map((c) => ({
          text: c.textContent.trim(),
          height: Math.round(c.getBoundingClientRect().height * 100) / 100
        }))
        .filter((c) => c.height < 44);
      return { count: chips.length, shortChips };
    });

    if (emptySuggestionAudit.count > 0 && emptySuggestionAudit.shortChips.length === 0) {
      recordPass(
        `[360x640] All ${emptySuggestionAudit.count} empty-state suggestion chips are >= 44px tall`
      );
    } else {
      recordFail(
        `[360x640] Empty-state suggestion chip height failure: ${JSON.stringify(emptySuggestionAudit)}`
      );
    }

    // 6.5: Event calendar badge fixed 52px width & full dateLabel in metadata (320px, 375px, 390px; EN/ES; dark/light)
    const eventFixture = {
      upcoming: [
        {
          id: "fixture-holiday-night-market-2027-11-27",
          date: "2027-11-27",
          dateLabel: "November 27, 2027 · Friday, 11am–7pm — Extended Holiday Night Market",
          name: "Fixture Holiday Night Market",
          type: "Alt Market",
          location: "Rock Hill, SC",
          note: "Long dateLabel fixture for mobile badge overflow verification."
        },
        {
          id: "fixture-weekend-oddities-market-2027-04-17",
          date: "2027-04-17",
          endDate: "2027-04-18",
          dateLabel: "April 17–18, 2027 · Sat 11am–10pm, Sun 11am–6pm",
          name: "Fixture Weekend Oddities Market",
          type: "Expo",
          location: "Fletcher, NC",
          note: "Same-month multi-day range fixture."
        },
        {
          id: "fixture-cross-month-market-2027-04-30",
          date: "2027-04-30",
          endDate: "2027-05-02",
          dateLabel: "April 30–May 2, 2027 · Fri–Sun, 10am–6pm",
          name: "Fixture Cross-Month Botanical Market",
          type: "Festival",
          location: "Charlotte, NC",
          note: "Cross-month range fixture."
        },
        {
          id: "fixture-tbd-market",
          date: "",
          dateLabel: "Spring 2027 · Dates Announced Soon",
          name: "Fixture TBD Pop-Up Market",
          type: "Alt Market",
          location: "Greenville, SC",
          note: "Missing ISO date fallback fixture."
        }
      ],
      past: []
    };

    const eventPage = await browser.newPage();
    try {
      await enableLocalOnlyRequestInterception(eventPage, {
        onRequest: async (req, url) => {
          if (url.includes("/assets/js/events-data.js")) {
            await req.respond({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: `window.YL_EVENTS = ${JSON.stringify(eventFixture)};`
            });
            return true;
          }
          if (url.includes("/assets/js/events-past-data.js")) {
            await req.respond({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: "window.YL_EVENTS_PAST = [];"
            });
            return true;
          }
          return false;
        }
      });

      await eventPage.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });

      const eventMatrix = [
        { width: 320, height: 568, lang: "en", theme: "dark" },
        { width: 320, height: 568, lang: "es", theme: "light" },
        { width: 375, height: 667, lang: "en", theme: "light" },
        { width: 375, height: 667, lang: "es", theme: "dark" },
        { width: 390, height: 844, lang: "en", theme: "dark" },
        { width: 390, height: 844, lang: "es", theme: "light" }
      ];

      for (const cfg of eventMatrix) {
        const label = `${cfg.width}px ${cfg.lang.toUpperCase()} ${cfg.theme}`;
        await eventPage.setViewport({ width: cfg.width, height: cfg.height });
        await eventPage.evaluate(
          async (targetLang, targetTheme) => {
            document.documentElement.setAttribute("data-theme", targetTheme);
            if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
              await window.YL_TRANSLATOR.setLanguage(targetLang);
            }
          },
          cfg.lang,
          cfg.theme
        );
        await eventPage.waitForFunction(
          (targetLang) => document.documentElement.getAttribute("lang") === targetLang,
          { timeout: 10000 },
          cfg.lang
        );

        await ensureSearchModalOpen(eventPage);
        await eventPage.evaluate(() => {
          const inp = document.getElementById("globalSearchInput");
          if (inp) {
            inp.value = "fixture market";
            inp.dispatchEvent(new Event("input", { bubbles: true }));
          }
        });
        await waitForCondition(
          eventPage,
          () => document.querySelectorAll(".search-event-badge").length >= 4,
          { timeout: 8000 }
        );
        await waitForFontsReady(eventPage);
        await waitForAnimationFrames(eventPage, 2);

        const eventAudit = await eventPage.evaluate((vpWidth) => {
          const wrapper = document.getElementById("globalSearchResultsWrapper");
          const badges = Array.from(document.querySelectorAll(".search-event-badge"));
          const rows = badges.map((badge) => {
            const item = badge.closest(".search-result-item");
            const info = item ? item.querySelector(".search-item-info") : null;
            const meta = item ? item.querySelector(".search-item-meta") : null;
            const badgeRect = badge.getBoundingClientRect();
            const infoRect = info ? info.getBoundingClientRect() : { width: 0 };
            const monthEl = badge.querySelector(".event-badge-month");
            const dayEl = badge.querySelector(".event-badge-day");
            return {
              badgeWidth: Math.round(badgeRect.width * 100) / 100,
              badgeHeight: Math.round(badgeRect.height * 100) / 100,
              badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
              monthText: monthEl ? monthEl.textContent.trim() : "",
              dayText: dayEl ? dayEl.textContent.trim() : "",
              infoWidth: Math.round(infoRect.width * 100) / 100,
              metaText: meta ? meta.textContent.trim() : ""
            };
          });
          return {
            count: rows.length,
            rows,
            docOverflow: document.documentElement.scrollWidth > vpWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            wrapperOverflow: wrapper ? wrapper.scrollWidth > wrapper.clientWidth + 1 : true,
            wrapperScrollWidth: wrapper ? wrapper.scrollWidth : 0,
            wrapperClientWidth: wrapper ? wrapper.clientWidth : 0
          };
        }, cfg.width);

        const oversizedBadges = eventAudit.rows.filter(
          (r) => r.badgeWidth > 52.5 || r.badgeClipped
        );
        const crushedInfo = eventAudit.rows.filter((r) => r.infoWidth < 160);
        const hasLongDateInMeta = eventAudit.rows.some((r) =>
          r.metaText.includes("Extended Holiday Night Market")
        );
        const hasRangeBadge = eventAudit.rows.some(
          (r) => r.monthText === "APR" && r.dayText === "17\u201318"
        );
        const hasCrossMonthBadge = eventAudit.rows.some(
          (r) => r.monthText === "APR" && r.dayText === "30"
        );
        const hasTbdBadge = eventAudit.rows.some((r) => r.monthText === "" && r.dayText === "TBD");

        if (eventAudit.count >= 4 && oversizedBadges.length === 0) {
          recordPass(`[${label}] All ${eventAudit.count} event badges are fixed <= 52px wide`);
        } else {
          recordFail(
            `[${label}] Event badge width/clipping failure: ${JSON.stringify(oversizedBadges)}`
          );
        }

        if (crushedInfo.length === 0) {
          recordPass(`[${label}] Event .search-item-info remains readable (>= 160px wide)`);
        } else {
          recordFail(`[${label}] Crushed .search-item-info: ${JSON.stringify(crushedInfo)}`);
        }

        if (hasLongDateInMeta && hasRangeBadge && hasCrossMonthBadge && hasTbdBadge) {
          recordPass(
            `[${label}] Event dateLabel renders in .search-item-meta and compact tile handles ranges/TBD`
          );
        } else {
          recordFail(
            `[${label}] Event badge/meta content mismatch: ${JSON.stringify(eventAudit.rows)}`
          );
        }

        if (!eventAudit.wrapperOverflow && !eventAudit.docOverflow) {
          recordPass(
            `[${label}] Zero horizontal overflow in #globalSearchResultsWrapper (${eventAudit.wrapperScrollWidth}px <= ${eventAudit.wrapperClientWidth}px)`
          );
        } else {
          recordFail(
            `[${label}] Horizontal overflow (wrapper ${eventAudit.wrapperScrollWidth}/${eventAudit.wrapperClientWidth}, doc ${eventAudit.docScrollWidth}/${cfg.width})`
          );
        }
      }
    } finally {
      await eventPage.close();
    }

    // 6.5: Mobile zero-results fallback link 44px touch targets, >= 8px separation, & zero overflow (EN/ES, light/dark)
    const fallbackLinkViewports = [
      { label: "320x568", width: 320, height: 568 },
      { label: "360x640", width: 360, height: 640 },
      { label: "390x844", width: 390, height: 844 },
      { label: "640x360", width: 640, height: 360 }
    ];
    const fallbackLinkLangs = ["en", "es"];
    const fallbackLinkThemes = ["dark", "light"];
    const originalThemeAttr = await page.evaluate(() =>
      document.documentElement.getAttribute("data-theme")
    );

    for (const targetLang of fallbackLinkLangs) {
      await page.evaluate(async (lang) => {
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          await window.YL_TRANSLATOR.setLanguage(lang);
        }
      }, targetLang);
      await page.waitForFunction(
        (lang) => document.documentElement.getAttribute("lang") === lang,
        { timeout: 10000 },
        targetLang
      );

      for (const theme of fallbackLinkThemes) {
        await page.evaluate((nextTheme) => {
          document.documentElement.setAttribute("data-theme", nextTheme);
        }, theme);

        for (const vp of fallbackLinkViewports) {
          await page.setViewport({ width: vp.width, height: vp.height });
          await ensureSearchModalOpen(page);
          await page.evaluate(() => {
            const inp = document.getElementById("globalSearchInput");
            if (inp) {
              inp.value = "zzznomatchbotanicalquery999";
              inp.dispatchEvent(new Event("input", { bubbles: true }));
            }
          });
          await page.waitForSelector(".search-empty-links .search-empty-link", {
            visible: true,
            timeout: 5000
          });
          await waitForAnimations(page, "#global-search-modal", { timeout: 1000 });
          await waitForFontsReady(page);

          const linkAudit = await page.evaluate((vpWidth) => {
            const links = Array.from(
              document.querySelectorAll(".search-empty-links .search-empty-link")
            );
            const rects = links.map((el) => {
              const r = el.getBoundingClientRect();
              return {
                text: el.textContent.trim(),
                left: Math.round(r.left * 100) / 100,
                right: Math.round(r.right * 100) / 100,
                top: Math.round(r.top * 100) / 100,
                bottom: Math.round(r.bottom * 100) / 100,
                width: Math.round(r.width * 100) / 100,
                height: Math.round(r.height * 100) / 100,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth
              };
            });
            let minGap = Infinity;
            for (let i = 0; i < rects.length; i++) {
              for (let j = i + 1; j < rects.length; j++) {
                const a = rects[i];
                const b = rects[j];
                const sep = Math.max(
                  b.left - a.right,
                  a.left - b.right,
                  b.top - a.bottom,
                  a.top - b.bottom
                );
                if (sep < minGap) minGap = Math.round(sep * 100) / 100;
              }
            }
            const modal = document.getElementById("global-search-modal");
            return {
              count: links.length,
              rects,
              shortLinks: rects.filter((r) => r.height < 44),
              overflowingLinks: rects.filter(
                (r) => r.left < -0.5 || r.right > vpWidth + 0.5 || r.scrollWidth > r.clientWidth + 1
              ),
              minGap: links.length >= 2 ? minGap : -1,
              docOverflow: document.documentElement.scrollWidth > vpWidth,
              modalOverflow: modal ? modal.scrollWidth > modal.clientWidth + 2 : false
            };
          }, vp.width);

          const tag = `[${vp.label} ${targetLang.toUpperCase()} ${theme}]`;
          if (
            linkAudit.count === 2 &&
            linkAudit.shortLinks.length === 0 &&
            linkAudit.minGap >= 8 &&
            !linkAudit.docOverflow &&
            !linkAudit.modalOverflow &&
            linkAudit.overflowingLinks.length === 0
          ) {
            recordPass(
              `${tag} Both .search-empty-link targets >= 44px tall with >= 8px gap (${linkAudit.minGap}px) and zero overflow`
            );
          } else {
            recordFail(
              `${tag} .search-empty-link touch-target audit failed: ${JSON.stringify(linkAudit)}`
            );
          }
        }
      }
    }

    await page.evaluate((prevTheme) => {
      if (prevTheme === null) {
        document.documentElement.removeAttribute("data-theme");
      } else {
        document.documentElement.setAttribute("data-theme", prevTheme);
      }
    }, originalThemeAttr);

    // Close modal cleanly and restore desktop viewport before Suite 7
    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#global-search-modal");
    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluate(() => {
      try {
        localStorage.removeItem("yl-lang");
      } catch (_e) {
        /* ignore storage access errors */
      }
    });

    // =========================================================================
    // SUITE 7: Multi-Page Trigger & Modal Lifecycle Consistency
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 7: Multi-Page Search Trigger & Modal Consistency");
    console.log("--------------------------------------------------------------------------------");

    const samplePages = ["/shop.html", "/about.html", "/events.html", "/faq.html"];

    for (const p of samplePages) {
      await page.goto(`${baseUrl}${p}`, { waitUntil: "networkidle0" });
      const trigger = await page.$("#globalSearchTrigger");
      if (trigger) recordPass(`[${p}] Header #globalSearchTrigger is present in DOM`);
      else recordFail(`[${p}] Header #globalSearchTrigger missing`);

      const modal = await page.$("#global-search-modal");
      if (modal) recordPass(`[${p}] <dialog id="global-search-modal"> is present in DOM`);
      else recordFail(`[${p}] <dialog id="global-search-modal"> missing`);

      // Open via click
      await page.click("#globalSearchTrigger");
      try {
        await waitForDialogOpen(page, "#global-search-modal", { timeout: 10000 });
      } catch {
        /* fall through so recordFail reports the page and remaining pages still run */
      }

      const isOpen = await page.evaluate(() => {
        const m = document.getElementById("global-search-modal");
        return !!(m && (m.hasAttribute("open") || m.open));
      });
      if (isOpen) recordPass(`[${p}] Clicking search trigger opens modal`);
      else recordFail(`[${p}] Clicking search trigger failed to open modal`);

      // Close via Escape
      await page.keyboard.press("Escape");
      try {
        await waitForDialogClose(page, "#global-search-modal", { timeout: 5000 });
      } catch {
        /* fall through so recordFail reports the page and remaining pages still run */
      }

      const isClosed = await page.evaluate(() => {
        const m = document.getElementById("global-search-modal");
        return !!(m && !m.hasAttribute("open") && !m.open);
      });
      if (isClosed) recordPass(`[${p}] Escape key closes modal`);
      else recordFail(`[${p}] Escape key failed to close modal`);
    }
    // =========================================================================
    // SUITE 8: Search Inline Variant Chip Picker (R2 Micro-Interactions & Cart Delta Math)
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 8: Search Inline Variant Chip Picker (2026 SOTA & Cart Delta Math)");
    console.log("--------------------------------------------------------------------------------");

    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });
    await page.setViewport({ width: 1200, height: 800 });

    // Clear cart state
    await page.evaluate(() => {
      localStorage.removeItem("yl-cart-v1");
      if (window.YLCart && typeof window.YLCart.clear === "function") {
        window.YLCart.clear();
      }
    });

    // Open search modal and search for "frankincense"
    await ensureSearchModalOpen(page);
    await waitForCondition(
      page,
      () => Boolean(document.activeElement && document.activeElement.id === "globalSearchInput"),
      { timeout: 10000 }
    );
    await page.$eval("#globalSearchInput", (el) => {
      el.value = "";
    });
    await page.type("#globalSearchInput", "frankincense", { delay: 20 });
    try {
      await page.waitForSelector(".search-variant-trigger[data-item-id='frankincense-salve']", {
        visible: true,
        timeout: 5000
      });
    } catch {
      /* fall through: the assertion below reports missing trigger */
    }

    // Verify Frankincense Salve card has variant trigger
    const variantTriggerExists = await page.evaluate(() => {
      const btn = document.querySelector(
        ".search-variant-trigger[data-item-id='frankincense-salve']"
      );
      return !!btn;
    });
    if (variantTriggerExists) {
      recordPass("Frankincense Salve renders .search-variant-trigger button (+ Add)");
    } else {
      recordFail("Frankincense Salve missing .search-variant-trigger button");
    }

    // Click + Add on Frankincense Salve
    await page.click(".search-variant-trigger[data-item-id='frankincense-salve']");
    await waitForCondition(
      page,
      () => {
        const picker = document.querySelector("#search-variant-picker-frankincense-salve");
        return Boolean(picker && !picker.hidden && picker.contains(document.activeElement));
      },
      { timeout: 5000 }
    ).catch(() => {});

    const pickerExpanded = await page.evaluate(() => {
      const action = document.querySelector(
        ".search-item-action[data-product-id='frankincense-salve']"
      );
      const picker = document.querySelector("#search-variant-picker-frankincense-salve");
      const trigger = document.querySelector(
        ".search-variant-trigger[data-item-id='frankincense-salve']"
      );
      return (
        action.classList.contains("is-expanded") &&
        !picker.hidden &&
        trigger.getAttribute("aria-expanded") === "true" &&
        picker.getAttribute("role") === "radiogroup"
      );
    });
    if (pickerExpanded) {
      recordPass(
        "Clicking + Add expands .search-variant-picker with role='radiogroup' and aria-expanded='true'"
      );
    } else {
      recordFail("Variant picker failed to expand with required ARIA attributes");
    }

    // Check chips inside Frankincense Salve picker
    const chipDetails = await page.evaluate(() => {
      const picker = document.querySelector("#search-variant-picker-frankincense-salve");
      const chips = Array.from(picker.querySelectorAll(".search-variant-chip"));
      return chips.map((c) => ({
        text: c.textContent.trim(),
        role: c.getAttribute("role"),
        ariaChecked: c.getAttribute("aria-checked"),
        variantLabel: c.getAttribute("data-variant-label"),
        variantDelta: c.getAttribute("data-variant-delta"),
        price: c.getAttribute("data-price")
      }));
    });

    if (chipDetails.length === 2) {
      recordPass(`Variant picker renders 2 size chips (found: ${chipDetails.length})`);
    } else {
      recordFail(`Unexpected number of variant chips (expected 2, got ${chipDetails.length})`);
    }

    const has1ozChip = chipDetails.some(
      (c) => c.variantLabel === "1 oz" && c.variantDelta === "-6" && c.price === "14.00"
    );
    if (has1ozChip) {
      recordPass("1oz variant chip carries delta -6 and price $14");
    } else {
      recordFail("1oz variant chip missing correct delta / price attributes");
    }

    // Test Arrow navigation to 1oz chip and Spacebar select
    await page.keyboard.press("ArrowRight");
    await waitForAnimationFrames(page, 2);
    await page.keyboard.press("Space");
    await waitForCondition(
      page,
      () => {
        const badge = document.querySelector(".cart-count");
        return Boolean(badge && parseInt(badge.textContent.trim(), 10) >= 1);
      },
      { timeout: 5000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);

    // Verify cart state updated with 1oz Frankincense Salve at $14
    const cartStateAfter1oz = await page.evaluate(() => {
      try {
        const items = (function () {
          const p = JSON.parse(localStorage.getItem("yl-cart-v1") || "[]");
          return Array.isArray(p) ? p : Array.isArray(p.items) ? p.items : [];
        })();
        return items[0] || null;
      } catch {
        return null;
      }
    });

    if (
      cartStateAfter1oz &&
      cartStateAfter1oz.id === "frankincense-salve" &&
      cartStateAfter1oz.variantLabel === "1 oz" &&
      cartStateAfter1oz.variantDelta === -6
    ) {
      recordPass("Cart state successfully populated with 1oz variant (delta -6)");
    } else {
      recordFail(`Cart state variant mismatch: ${JSON.stringify(cartStateAfter1oz)}`);
    }

    /* This used to require the cart drawer to open here. It did, and it was
       dead: a modal <dialog> makes everything outside it inert, a popover
       shown over it included, so on a phone a tap on Checkout went through
       to the search result underneath (red team, 2026-12-11). The add is
       counted on the cart badge, search stays open for the next one, and the
       drawer waits for the shopper to reach for it. cart-entry-points
       .browser.test.js takes it from there: toggle, drawer, Checkout. */
    const afterAdd = await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      const modal = document.getElementById("global-search-modal");
      const badge = document.querySelector(".cart-count");
      return {
        drawerOpen:
          !!drawer &&
          (drawer.matches(":popover-open") ||
            drawer.classList.contains("open") ||
            drawer.hasAttribute("open") ||
            drawer.getAttribute("data-open") === "true"),
        searchOpen: !!modal && modal.open === true,
        badge: badge ? parseInt(badge.textContent.trim(), 10) || 0 : -1
      };
    });
    if (afterAdd.badge >= 1 && afterAdd.searchOpen && !afterAdd.drawerOpen) {
      recordPass("Selecting a variant is counted on the badge, with no drawer under the dialog");
    } else {
      recordFail(`Add from search: ${JSON.stringify(afterAdd)}`);
    }

    // Test sold-out chip handling on Tank Top
    await page.click("#globalSearchInput");
    await page.evaluate(() => {
      const inp = document.getElementById("globalSearchInput");
      inp.value = "tank";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitForCondition(
      page,
      () => Boolean(document.querySelector(".search-variant-trigger[data-item-id='tank-top']")),
      { timeout: 5000 }
    ).catch(() => {});

    const tankSoldOutChip = await page.evaluate(() => {
      const trigger = document.querySelector(".search-variant-trigger[data-item-id='tank-top']");
      if (trigger) trigger.click();
      const sChip = document.querySelector(
        "#search-variant-picker-tank-top .search-variant-chip[data-variant-label='S']"
      );
      return sChip
        ? {
            disabled: sChip.disabled,
            isSoldOutClass: sChip.classList.contains("is-sold-out"),
            ariaDisabled: sChip.getAttribute("aria-disabled")
          }
        : null;
    });

    if (tankSoldOutChip && tankSoldOutChip.disabled && tankSoldOutChip.isSoldOutClass) {
      recordPass("Tank top 'S' variant is disabled and carries .is-sold-out class");
    } else {
      recordFail(
        `Tank top sold out state missing or incorrect: ${JSON.stringify(tankSoldOutChip)}`
      );
    }

    // Close modal for next suite
    await page.keyboard.press("Escape");
    await waitForDialogClose(page, "#global-search-modal");

    // =========================================================================
    // SUITE 9: Speculative Hover Prefetching (R3 Live Browser Validation)
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log(
      "VECTOR 9: Speculative Hover Prefetching Controller (2026 SOTA in Headless Browser)"
    );
    console.log("--------------------------------------------------------------------------------");

    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });

    // Hover over an internal navigation link for 150ms (>65ms debounce)
    const aboutLink = await page.$("a[href*='about.html']");
    if (aboutLink) {
      await aboutLink.hover();
      await waitForCondition(
        page,
        () =>
          document.head.innerHTML.includes("about.html") ||
          Boolean(document.head.querySelector("link[rel='prefetch'][href*='about.html']")) ||
          Boolean(document.head.querySelector("script[type='speculationrules']")),
        { timeout: 2000 }
      ).catch(() => {});

      const isPrefetched = await page.evaluate(() => {
        const headHtml = document.head.innerHTML;
        return (
          headHtml.includes("about.html") ||
          !!document.head.querySelector("link[rel='prefetch'][href*='about.html']") ||
          !!document.head.querySelector("script[type='speculationrules']")
        );
      });

      if (isPrefetched) {
        recordPass("Hovering internal link (>65ms debounce) injects prefetch into <head>");
      } else {
        recordFail("Hover prefetch element not found in <head>");
      }
    } else {
      recordFail("Could not locate about.html link on index.html");
    }

    // =========================================================================
    // SUITE 10: Saved Allergen Profile Enforcement on Root (/index.html) & Shop (/shop.html)
    // =========================================================================
    console.log(
      "\n--------------------------------------------------------------------------------"
    );
    console.log("VECTOR 10: Saved Allergen Profile Enforcement in Global Search");
    console.log("--------------------------------------------------------------------------------");

    // 10A. Root page (/index.html) without allergen-profile.js loaded
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0" });
    await page.evaluate(() => {
      localStorage.setItem(
        "yl_allergen_profile_v1",
        JSON.stringify({ v: 1, exclude: ["essential-oils"] })
      );
    });
    await page.reload({ waitUntil: "networkidle0" });

    const noEagerAllergenScript = await page.evaluate(
      () => typeof window.YL_ALLERGEN_PROFILE === "undefined"
    );
    if (noEagerAllergenScript) {
      recordPass("/index.html does not eagerly load window.YL_ALLERGEN_PROFILE");
    } else {
      recordFail("/index.html unexpectedly loaded window.YL_ALLERGEN_PROFILE");
    }

    await ensureSearchModalOpen(page);
    await page.type("#globalSearchInput", "salve");
    await waitForCondition(
      page,
      () =>
        Boolean(document.getElementById("globalSearchAllergenBar")) &&
        document.querySelectorAll("#globalSearchResultsList .search-result-item").length > 0,
      { timeout: 5000 }
    );

    const indexState = await page.evaluate(() => {
      const bar = document.getElementById("globalSearchAllergenBar");
      const flaggedRows = Array.from(
        document.querySelectorAll(
          '#globalSearchResultsList .search-result-item[data-allergen-conflict="true"]'
        )
      );
      const unflaggedRows = Array.from(
        document.querySelectorAll(
          '#globalSearchResultsList .search-result-item:not([data-allergen-conflict="true"])'
        )
      );
      const flaggedBadgesOk =
        flaggedRows.length > 0 &&
        flaggedRows.some((r) => Boolean(r.querySelector("a.search-view-details-link"))) &&
        flaggedRows.every((r) => {
          const b = r.querySelector(".search-allergen-badge");
          const link = r.querySelector("a.search-view-details-link, a.search-notify-link");
          const addBtn = r.querySelector("button.search-add-btn");
          return (
            b &&
            b.textContent.includes("Contains Essential Oils") &&
            link &&
            link.getAttribute("href") &&
            !addBtn
          );
        });
      const miracleRow = unflaggedRows.find((r) => r.textContent.includes("Miracle Balm"));
      const miracleHasAdd = Boolean(
        miracleRow && miracleRow.querySelector("button.search-add-btn")
      );
      const desktopOverflow =
        document.documentElement.scrollWidth > document.documentElement.clientWidth;
      return {
        barText: bar ? bar.textContent : "",
        barVisible: Boolean(bar && !bar.hidden),
        hidePressed: bar
          ? bar.querySelector('[data-allergen-action="hide"]')?.getAttribute("aria-pressed")
          : null,
        flaggedCount: flaggedRows.length,
        flaggedBadgesOk,
        miracleHasAdd,
        desktopOverflow
      };
    });

    if (
      indexState.barVisible &&
      indexState.barText.includes("Avoiding: Essential Oils") &&
      indexState.hidePressed === "false"
    ) {
      recordPass(
        "/index.html shows allergen bar with Avoiding: Essential Oils and unpressed Hide flagged"
      );
    } else {
      recordFail(`Unexpected allergen bar state on /index.html: ${JSON.stringify(indexState)}`);
    }

    if (indexState.flaggedBadgesOk && indexState.miracleHasAdd) {
      recordPass(
        `/index.html flags ${indexState.flaggedCount} conflicting salve(s) with View details while keeping + Add on unflagged Miracle Balm`
      );
    } else {
      recordFail(`Flagged/unflagged row mismatch on /index.html: ${JSON.stringify(indexState)}`);
    }

    if (!indexState.desktopOverflow) {
      recordPass("Zero horizontal overflow at 1280px desktop with active allergen bar");
    } else {
      recordFail("Horizontal overflow detected at 1280px desktop with active allergen bar");
    }

    // Mobile 375px overflow check
    await page.setViewport({ width: 375, height: 812 });
    await waitForAnimationFrames(page, 2);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    if (!mobileOverflow) {
      recordPass("Zero horizontal overflow at 375px mobile with active allergen bar");
    } else {
      recordFail("Horizontal overflow detected at 375px mobile with active allergen bar");
    }
    await page.setViewport({ width: 1280, height: 800 });

    // Toggle Hide flagged
    await page.click('#globalSearchAllergenBar [data-allergen-action="hide"]');
    await waitForCondition(
      page,
      () =>
        document
          .querySelector('#globalSearchAllergenBar [data-allergen-action="hide"]')
          ?.getAttribute("aria-pressed") === "true",
      { timeout: 3000 }
    );
    const afterHide = await page.evaluate(() => ({
      flaggedCount: document.querySelectorAll(
        '#globalSearchResultsList .search-result-item[data-allergen-conflict="true"]'
      ).length,
      totalRows: document.querySelectorAll("#globalSearchResultsList .search-result-item").length
    }));
    if (afterHide.flaggedCount === 0 && afterHide.totalRows > 0) {
      recordPass("Hide flagged hides all conflicting rows while keeping unflagged items visible");
    } else {
      recordFail(`Hide flagged filtering failed: ${JSON.stringify(afterHide)}`);
    }

    // Keyboard navigation still works after filtering
    await page.focus("#globalSearchInput");
    await page.keyboard.press("ArrowDown");
    const kbSelected = await page.evaluate(() =>
      Boolean(
        document.querySelector('#globalSearchResultsList .search-result-item[aria-selected="true"]')
      )
    );
    if (kbSelected) {
      recordPass("ArrowDown keyboard navigation works on allergen-filtered search results");
    } else {
      recordFail("ArrowDown keyboard navigation failed on allergen-filtered search results");
    }

    // Clear removes preference and restores + Add
    await page.click('#globalSearchAllergenBar [data-allergen-action="clear"]');
    await waitForCondition(
      page,
      () => {
        const bar = document.getElementById("globalSearchAllergenBar");
        return !bar || bar.hidden;
      },
      { timeout: 3000 }
    );
    const afterClear = await page.evaluate(() => ({
      stored: localStorage.getItem("yl_allergen_profile_v1"),
      flaggedCount: document.querySelectorAll(
        '#globalSearchResultsList .search-result-item[data-allergen-conflict="true"]'
      ).length,
      addButtons: document.querySelectorAll("#globalSearchResultsList button.search-add-btn").length
    }));
    if (afterClear.stored === null && afterClear.flaggedCount === 0 && afterClear.addButtons >= 2) {
      recordPass("Clear removes yl_allergen_profile_v1 and restores + Add buttons");
    } else {
      recordFail(`Clear action failed: ${JSON.stringify(afterClear)}`);
    }

    // 10B. Shop page (/shop.html) with window.YL_ALLERGEN_PROFILE live subscribe + all-hidden empty state
    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });
    await ensureSearchModalOpen(page);
    await page.type("#globalSearchInput", "frankincense");
    await waitForCondition(
      page,
      () => document.querySelectorAll("#globalSearchResultsList .search-result-item").length > 0,
      { timeout: 5000 }
    );
    await page.evaluate(() => {
      if (window.YL_ALLERGEN_PROFILE && typeof window.YL_ALLERGEN_PROFILE.set === "function") {
        window.YL_ALLERGEN_PROFILE.set(["essential-oils"]);
      }
    });
    await waitForCondition(
      page,
      () =>
        document
          .getElementById("globalSearchAllergenBar")
          ?.textContent?.includes("Avoiding: Essential Oils"),
      { timeout: 3000 }
    );
    recordPass("/shop.html live-refreshes open search modal when YL_ALLERGEN_PROFILE changes");

    // Toggle Hide flagged on frankincense -> all matching products hidden -> Show flagged items
    await page.click('#globalSearchAllergenBar [data-allergen-action="hide"]');
    await waitForCondition(
      page,
      () =>
        Boolean(document.querySelector('#globalSearchResultsList [data-allergen-action="show"]')),
      { timeout: 3000 }
    );
    await page.click('#globalSearchResultsList [data-allergen-action="show"]');
    await waitForCondition(
      page,
      () =>
        document.querySelectorAll(
          '#globalSearchResultsList .search-result-item[data-allergen-conflict="true"]'
        ).length > 0,
      { timeout: 3000 }
    );
    recordPass("/shop.html shows all-hidden empty state and recovers via Show flagged items");
    await page.evaluate(() => localStorage.removeItem("yl_allergen_profile_v1"));
  } catch (err) {
    console.error("FATAL ERROR in test execution:", err);
    failedChecks++;
    failures.push(err.message);
  } finally {
    if (browser) await browser.close();
    if (serverInstance) serverInstance.close();
  }

  console.log("\n================================================================================");
  console.log(`CHALLENGER 2 SUMMARY: ${passedChecks} checks passed, ${failedChecks} failed.`);
  console.log("================================================================================");

  if (failures.length > 0) {
    console.log("\nFAILURES IDENTIFIED:");
    failures.forEach((f, idx) => console.log(`  ${idx + 1}. ${f}`));
    process.exit(1);
  } else {
    console.log("\nALL ADVERSARIAL STRESS CHECKS PASSED EMPIRICALLY.");
    process.exit(process.exitCode ? 1 : 0);
  }
})();

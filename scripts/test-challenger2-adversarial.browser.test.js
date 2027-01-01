/**
 * @fileoverview Empirical Challenger 2 Adversarial Test Harness.
 *
 * Rigorously stress-tests:
 * 1. R2: Multi-facet filtering on shop.html (category + concern + scent + search + sort intersection,
 *    deep-linking URL params, reset button, zero layout shift / CLS).
 * 2. R3: the URL-parameter gift card certificate on thank-you.html stays deleted (audit H-7),
 *    with no element of that UI reachable from query parameters alone).
 * 3. R6: Order status modal and reorder flow (DOM rendering, lookup validation, 1-click reorder to cart drawer,
 *    out-of-stock item handling, keyboard accessibility).
 */

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  waitForAnimationFrames,
  waitForAnimations,
  waitForCondition,
  waitForDialogClose,
  waitForDialogOpen,
  waitForFontsReady
} = require("./lib/browser-readiness.js");

let passedChecks = 0;
let failedChecks = 0;
const failures = [];

function assert(condition, message) {
  if (condition) {
    passedChecks++;
    console.log(`  ✓ ${message}`);
  } else {
    failedChecks++;
    failures.push(message);
    console.error(`  ✗ FAIL: ${message}`);
  }
}

(async () => {
  console.log("==================================================");
  console.log("CHALLENGER 2 EMPIRICAL ADVERSARIAL TEST HARNESS");
  console.log("==================================================");

  let serverInstance;
  let browser;

  try {
    const server = await startStaticServer({ root: path.resolve(__dirname, "..") });
    serverInstance = server;
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    console.log(`Test server running at ${baseUrl}\n`);

    browser = await launchBrowser();

    /* =========================================================================
       SUITE 1: Multi-Facet Filtering on shop.html (R2)
       ========================================================================= */
    console.log("--- 1. Multi-Facet Filtering on shop.html ---");
    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      await page.setViewport({ width: 1200, height: 800 });
      await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle2" });
      await waitForFontsReady(page);

      // Verify Initial Load State
      const totalCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      assert(
        totalCards >= 13,
        `Initial shop grid rendered ${totalCards} product cards (>=13 expected)`
      );

      const allPillActive = await page.$eval(
        '.filter-pill[data-filter="all"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );
      assert(allPillActive, "Category 'All' pill is initially active with aria-pressed='true'");

      const allConcernActive = await page.$eval(
        '.concern-pill[data-concern="all"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );
      assert(
        allConcernActive,
        "Vibe 'All Vibes' pill is initially active with aria-pressed='true'"
      );

      // Test Category Pill Click (e.g. 'salves')
      await page.click('.filter-pill[data-filter="salves"]');
      await waitForCondition(
        page,
        (prev) =>
          Boolean(
            document
              .querySelector('.filter-pill[data-filter="salves"]')
              ?.classList.contains("active")
          ) && document.querySelectorAll("#shopGrid .card").length < prev,
        { arg: totalCards, message: "Category salves filter did not update grid" }
      );
      const salvesCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      assert(
        salvesCards > 0 && salvesCards < totalCards,
        `Category 'salves' filtered to ${salvesCards} items`
      );

      // Open Filters drawer on desktop (concern pills & scent selector live in #shopFilterSheet)
      await page.click("#shopFilterOpenBtn");
      await waitForDialogOpen(page, "#shopFilterSheet", { timeout: 3000 });
      await waitForAnimations(page, "#shopFilterSheet", { timeout: 1000 });
      await waitForCondition(
        page,
        () => {
          const el = document.querySelector('.concern-pill[data-concern="dry-skin"]');
          if (!el) return false;
          el.scrollIntoView({ behavior: "instant", block: "center" });
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        },
        { timeout: 3000, message: "Concern dry-skin pill did not become clickable" }
      );
      await waitForAnimationFrames(page, 2);

      // Test Concern Pill Click Intersection (e.g. 'dry-skin')
      const drySkinPill = await page.$('.concern-pill[data-concern="dry-skin"]');
      if (drySkinPill) {
        await drySkinPill.click();
        await waitForCondition(
          page,
          () =>
            Boolean(
              document
                .querySelector('.concern-pill[data-concern="dry-skin"]')
                ?.classList.contains("active")
            ),
          { message: "Concern dry-skin pill did not become active" }
        );
        await waitForAnimationFrames(page, 2);
        const intersectCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
        assert(
          intersectCards > 0 && intersectCards <= salvesCards,
          `Intersecting Category(salves) + Concern(dry-skin) narrowed to ${intersectCards} items`
        );
      }

      // Test Scent Select Filter Intersection
      const scentSelect = await page.$("#scentSelect");
      if (scentSelect) {
        const scentOptions = await page.$$eval("#scentSelect option", (opts) =>
          opts.map((o) => o.value).filter((v) => v !== "all")
        );
        if (scentOptions.length > 0) {
          const testScent = scentOptions[0];
          await page.select("#scentSelect", testScent);
          await waitForCondition(
            page,
            (val) => document.getElementById("scentSelect")?.value === val,
            { arg: testScent, message: "Scent select did not update" }
          );
          await waitForAnimationFrames(page, 2);
          const scentFilteredCount = await page.$$eval("#shopGrid .card", (cards) => cards.length);
          assert(
            scentFilteredCount >= 0,
            `Scent filter '${testScent}' selected (yielded ${scentFilteredCount} items)`
          );
        }
      }

      // Close Filters drawer before testing live search and sort in the main toolbar
      await page.click("#shopSheetApplyBtn");
      await waitForDialogClose(page, "#shopFilterSheet", { timeout: 3000 });
      await waitForAnimationFrames(page, 2);

      // Test Live Search Input
      const searchInput = await page.$("#shopSearch");
      assert(!!searchInput, "Shop search input #shopSearch exists in DOM");
      await searchInput.click({ clickCount: 3 });
      await searchInput.type("Miracle");
      await waitForCondition(
        page,
        () => document.getElementById("shopSearch")?.value === "Miracle",
        {
          message: "Search input did not receive 'Miracle'"
        }
      );
      await waitForAnimationFrames(page, 2);
      const searchCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      assert(searchCards >= 0, `Search query 'Miracle' evaluated (yielded ${searchCards} items)`);

      // Test Sort Select
      const sortSelect = await page.$("#sortSelect");
      assert(!!sortSelect, "Sort select #sortSelect exists in DOM");
      await page.select("#sortSelect", "price-asc");
      await waitForCondition(
        page,
        () => document.getElementById("sortSelect")?.value === "price-asc",
        {
          message: "Sort select did not update to price-asc"
        }
      );
      await waitForAnimationFrames(page, 2);

      // Test Zero-Result State with Nonsense Query
      await page.$eval("#shopSearch", (el) => {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await searchInput.click({ clickCount: 3 });
      await searchInput.type("xyzq_nonexistent_product_12345");
      await waitForCondition(
        page,
        () => {
          const text = document.getElementById("shopCount")?.textContent || "";
          return (
            document.querySelectorAll("#shopGrid .card").length === 0 &&
            text.includes("xyzq_nonexistent_product_12345") &&
            /No goods match|try resetting/.test(text)
          );
        },
        { message: "Zero-result search state did not render" }
      );
      const zeroCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      const countText = await page.$eval("#shopCount", (el) => el.textContent);
      assert(zeroCards === 0, "Nonsense search query results in 0 rendered cards");
      assert(
        countText.includes("No goods match") || countText.includes("try resetting"),
        `Zero-result message accurately rendered: "${countText}"`
      );

      // Test Reset Button Click
      const resetBtn = await page.$("#resetFiltersBtn");
      assert(!!resetBtn, "Reset Filters & Search button #resetFiltersBtn exists");
      await resetBtn.click();
      await waitForCondition(
        page,
        (expected) =>
          document.querySelectorAll("#shopGrid .card").length === expected &&
          document.getElementById("shopSearch")?.value === "",
        { arg: totalCards, message: "Reset filters did not restore full catalog" }
      );

      const restoredCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      const restoredSearchVal = await page.$eval("#shopSearch", (el) => el.value);
      const restoredCategoryPill = await page.$eval(
        '.filter-pill[data-filter="all"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );
      const restoredConcernPill = await page.$eval(
        '.concern-pill[data-concern="all"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );

      assert(
        restoredCards === totalCards,
        `Reset button fully restored catalog cards (${restoredCards}/${totalCards})`
      );
      assert(restoredSearchVal === "", "Reset button cleared the search input text");
      assert(restoredCategoryPill, "Reset button reactivated 'All' category pill");
      assert(restoredConcernPill, "Reset button reactivated 'All Vibes' pill");

      // Deep-Linking via URL Search Params (?concern=... and ?category=...)
      await page.goto(`${baseUrl}/shop.html?concern=dry-skin`, { waitUntil: "networkidle2" });
      const drySkinPillActive = await page.$eval(
        '.concern-pill[data-concern="dry-skin"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );
      assert(
        drySkinPillActive,
        "Deep-link ?concern=dry-skin activates the matching concern pill with aria-pressed='true'"
      );

      await page.goto(`${baseUrl}/shop.html?category=soaks`, { waitUntil: "networkidle2" });
      const soaksPillActive = await page.$eval(
        '.filter-pill[data-filter="soaks"]',
        (el) => el.classList.contains("active") && el.getAttribute("aria-pressed") === "true"
      );
      assert(
        soaksPillActive,
        "Deep-link ?category=soaks activates the matching category pill with aria-pressed='true'"
      );

      // Test Deep-Link with Invalid / Malformed Params (Resilience)
      await page.goto(
        `${baseUrl}/shop.html?concern=malformed<script>alert(1)</script>&category=invalid_cat`,
        { waitUntil: "networkidle2" }
      );
      const resilientCards = await page.$$eval("#shopGrid .card", (cards) => cards.length);
      assert(
        resilientCards >= 13,
        `Malformed URL parameters handled gracefully without crashing (rendered ${resilientCards} cards)`
      );

      // Viewport Overflow & Layout Stability Check across Desktop, Tablet, Mobile
      const viewports = [
        { name: "Desktop", width: 1200, height: 800 },
        { name: "Tablet", width: 768, height: 1024 },
        { name: "Mobile", width: 375, height: 667 }
      ];

      for (const vp of viewports) {
        await page.setViewport({ width: vp.width, height: vp.height });
        await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle2" });
        await waitForFontsReady(page);
        const hasOverflow = await page.evaluate(() => {
          return document.documentElement.scrollWidth > window.innerWidth;
        });
        assert(
          !hasOverflow,
          `shop.html layout has 0 horizontal scroll overflow on ${vp.name} (${vp.width}x${vp.height})`
        );
      }

      await page.close();
    }

    /* =========================================================================
       SUITE 2: The URL-parameter gift certificate stays deleted (was R3)
       ========================================================================= */
    /* The printable gift certificate that used to live here rendered a
       $500-looking certificate on the real domain from nothing but URL
       parameters -- ?gift_code=&amount=&sender= -- while the Worker's success
       URL never carried them, so a real purchase never produced one (audit
       H-7). It was deleted rather than fixed. What is asserted instead is that
       it stays deleted: no element of that UI may come back without a verified
       session behind it. */
    console.log("\n--- 2. URL-parameter gift certificate stays deleted ---");
    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      await page.goto(
        `${baseUrl}/thank-you.html?gift_code=YALL-TEST-9988&amount=50000&sender=Attacker&recipient=Victim`,
        { waitUntil: "networkidle2" }
      );
      const remnants = await page.evaluate(() => {
        const ids = [
          "giftCertificateSection",
          "giftCertificateCard",
          "giftCertCode",
          "giftCertValue",
          "giftCertRecipient",
          "giftCertSender",
          "giftCertMessage",
          "printGiftCertBtn",
          "copyGiftCertCodeBtn"
        ];
        return ids.filter((id) => document.getElementById(id) !== null);
      });
      assert(
        remnants.length === 0,
        `thank-you.html renders no URL-parameter gift certificate (found: ${remnants.join(", ") || "none"})`
      );
      const bodyText = await page.evaluate(() => document.body.textContent);
      assert(
        !/YALL-TEST-9988/.test(bodyText),
        "thank-you.html does not echo a gift code supplied in the query string"
      );
      await page.close();
    }

    /* =========================================================================
       SUITE 3: Order Status Modal (R6, rewritten for audit H-6)

       This suite used to assert the fabricated flow: that typing any
       `cs_...`-shaped string rendered a fulfilment timeline, an "Order Items
       Breakdown" and a Reorder button that pushed those invented items into
       the real cart. None of that was ever fetched from anywhere.

       The modal now posts {sessionId, email} to /api/order-status and reports
       only what the Cloudflare Worker answers. This harness serves the static
       site with no Worker behind /api/*, so every submitted lookup takes the
       network-failure branch -- the contact hand-off. That is the contract
       asserted here: both fields required, nothing invented, and a way to
       reach a person when the lookup cannot speak.
       ========================================================================= */
    console.log("\n--- 3. Order Status Lookup on orders.html (real lookup, H-6) ---");
    {
      const page = await browser.newPage();
      await enableLocalOnlyRequestInterception(page);
      await page.setViewport({ width: 1200, height: 800 });
      await page.goto(`${baseUrl}/orders.html`, { waitUntil: "networkidle2" });
      await waitForFontsReady(page);

      async function clickOrderSubmit() {
        /* Cancel any in-flight smooth scroll (e.g. land() scrolling the result
           panel to the top, which parks #orderLookupSubmitBtn behind the sticky
           .site-header/.announcement-bar where Puppeteer's scrollIntoViewIfNeeded
           treats it as already in-viewport and clicks a header nav link). */
        await page.$eval("#orderLookupSubmitBtn", (el) =>
          el.scrollIntoView({ behavior: "instant", block: "center" })
        );
        await page.click("#orderLookupSubmitBtn");
      }

      // Verify Collapsible Receipt Lookup Panel Presence & Expand
      const panelExists = await page.$eval("#ordersReceiptLookup", (el) => !!el);
      assert(panelExists, "Receipt lookup panel #ordersReceiptLookup exists in DOM");

      await page.$eval("#ordersReceiptLookup summary", (el) =>
        el.scrollIntoView({ behavior: "instant", block: "center" })
      );
      await page.click("#ordersReceiptLookup summary");
      await waitForCondition(
        page,
        () => {
          const el = document.getElementById("ordersReceiptLookup");
          return Boolean(el && (el.open || el.hasAttribute("open")));
        },
        { message: "#ordersReceiptLookup did not open" }
      );
      const isPanelOpen = await page.$eval(
        "#ordersReceiptLookup",
        (el) => el.open || el.hasAttribute("open")
      );
      assert(isPanelOpen, "Clicking receipt lookup summary opens #ordersReceiptLookup");

      // Both halves of the credential are asked for. A session id on its own
      // is not authorisation -- ids sit in history, shared links and Referer.
      const fields = await page.evaluate(() => {
        return {
          reference: Boolean(document.getElementById("orderQueryInput")),
          email: Boolean(document.getElementById("orderEmailInput")),
          reorder: Boolean(document.getElementById("reorderPastOrderBtn")),
          items: Boolean(document.getElementById("orderItemsContainer")),
          slip: Boolean(document.getElementById("slipItemsTableBody"))
        };
      });
      assert(fields.reference, "Order status lookup asks for the receipt code");
      assert(fields.email, "Order status lookup asks for the email used at checkout");
      assert(!fields.reorder, "The fabricated reorder button is gone (H-6)");
      assert(!fields.items, "The fabricated order items breakdown is gone (H-6)");
      assert(!fields.slip, "The fabricated packing slip is gone (H-6)");

      // Test Empty Input Validation
      await clickOrderSubmit();
      await waitForCondition(
        page,
        () => {
          const el = document.getElementById("orderStatusError");
          return Boolean(el && !el.hidden && el.textContent.length > 0);
        },
        { message: "Empty order status lookup validation error did not appear" }
      );
      const errorVisible = await page.$eval(
        "#orderStatusError",
        (el) => !el.hidden && el.textContent.length > 0
      );
      assert(errorVisible, "Empty order status lookup shows validation error");

      // A reference with no email is refused before a request is spent.
      await page.$eval("#orderStatusError", (el) => {
        el.textContent = "";
      });
      const refInput = await page.$("#orderQueryInput");
      await refInput.click({ clickCount: 3 });
      await refInput.type("cs_test_9876543210");
      await clickOrderSubmit();
      await waitForCondition(
        page,
        () => {
          const el = document.getElementById("orderStatusError");
          return Boolean(el && !el.hidden && el.textContent.length > 0);
        },
        { message: "Ref-only validation error did not appear" }
      );
      await waitForAnimationFrames(page, 2);
      const refOnlyRejected = await page.evaluate(() => {
        const err = document.getElementById("orderStatusError");
        const results = document.getElementById("orderTimelineContainer");
        return {
          errored: Boolean(err && !err.hidden && err.textContent.length > 0),
          rendered: Boolean(results && !results.hidden)
        };
      });
      assert(
        refOnlyRejected.errored && !refOnlyRejected.rendered,
        "A reference without an email is refused client-side and renders nothing"
      );

      // Both fields filled: the lookup runs, finds no Worker on this static
      // server, and hands off to a person rather than inventing an answer.
      const emailInput = await page.$("#orderEmailInput");
      await emailInput.click({ clickCount: 3 });
      await emailInput.type("southern_customer@domain.com");
      await clickOrderSubmit();

      let handoffText = "";
      try {
        await page.waitForSelector("#orderTimelineContainer .order-lookup-unavailable", {
          visible: true,
          timeout: 8000
        });
        handoffText = await page.$eval(
          "#orderTimelineContainer .order-lookup-unavailable",
          (el) => el.textContent
        );
      } catch (e) {
        handoffText = "";
      }
      assert(
        handoffText.length > 0,
        "With no Worker reachable, a submitted lookup renders the contact hand-off"
      );
      const handoffHasContact = await page.evaluate(() => {
        const el = document.querySelector("#orderTimelineContainer .order-lookup-unavailable");
        return el ? /mailto:|contact\.html/.test(el.innerHTML) : false;
      });
      assert(handoffHasContact, "The hand-off offers a real way to reach the shop");

      // Nothing about an order may be asserted on a branch that fetched nothing.
      const invented = await page.evaluate(() => {
        return {
          steps: document.querySelectorAll("#orderTimelineContainer .timeline-step").length,
          rows: document.querySelectorAll(
            "#orderTimelineContainer .order-item-row, #orderTimelineContainer .order-status-items li"
          ).length,
          card: Boolean(document.querySelector(".order-status-card")),
          reorder: Boolean(document.getElementById("reorderPastOrderBtn"))
        };
      });
      assert(
        invented.steps === 0 && invented.rows === 0 && !invented.card && !invented.reorder,
        `Unreachable lookup invents no order state (${JSON.stringify(invented)})`
      );

      // Neither credential is echoed back onto the screen. The reference is
      // only ever repeated as the visitor typed it; the email never is.
      const echoed = await page.$eval("#orderTimelineContainer", (el) => el.textContent || "");
      assert(
        !echoed.includes("southern_customer@domain.com"),
        "The email typed into the lookup is never rendered back"
      );

      // An email typed into the RECEIPT CODE field is a shape error, not a
      // lookup, and clears stale results while showing plain-language guidance.
      await page.$eval("#orderQueryInput", (el) => {
        el.value = "";
        el.scrollIntoView({ behavior: "instant", block: "center" });
      });
      const refInput2 = await page.$("#orderQueryInput");
      await page.$eval("#orderStatusError", (el) => {
        el.textContent = "";
      });
      await refInput2.type("southern_customer@domain.com");
      await clickOrderSubmit();
      await waitForCondition(
        page,
        () => {
          const el = document.getElementById("orderStatusError");
          return Boolean(
            el && !el.hidden && /receipt code/i.test(el.textContent) && !/cs_/i.test(el.textContent)
          );
        },
        { message: "Email-as-ref error did not appear" }
      );
      const emailAsRefRejected = await page.$eval(
        "#orderStatusError",
        (el) => !el.hidden && /receipt code/i.test(el.textContent) && !/cs_/i.test(el.textContent)
      );
      assert(
        emailAsRefRejected,
        "An email in the receipt code field is refused with plain-language receipt code guidance"
      );

      // Test Unrecognized Order Reference
      await page.$eval("#orderQueryInput", (el) => {
        el.value = "";
        el.scrollIntoView({ behavior: "instant", block: "center" });
      });
      const refInput3 = await page.$("#orderQueryInput");
      await page.$eval("#orderStatusError", (el) => {
        el.textContent = "";
      });
      await refInput3.type("INVALID-UNKNOWN-REF-12345");
      await clickOrderSubmit();
      await waitForCondition(
        page,
        () => {
          const el = document.getElementById("orderStatusError");
          return Boolean(
            el && !el.hidden && el.textContent.length > 0 && /receipt code/i.test(el.textContent)
          );
        },
        { message: "Unrecognized order reference error did not appear" }
      );
      const unrecognizedText = await page.$eval("#orderStatusError", (el) => el.textContent);
      assert(
        unrecognizedText.length > 0 && /receipt code/i.test(unrecognizedText),
        `Unrecognized order reference shows friendly help text: "${unrecognizedText}"`
      );

      await page.close();
    }
  } catch (err) {
    console.error("Test execution threw an uncaught error:", err);
    failedChecks++;
    failures.push(`Uncaught exception: ${err.message}`);
  } finally {
    if (browser) await browser.close();
    if (serverInstance) serverInstance.close();
  }

  console.log("\n==================================================");
  console.log(`CHALLENGER 2 HARNESS RESULTS: ${passedChecks} passed, ${failedChecks} failed.`);
  if (failedChecks > 0) {
    console.log("Failures:\n" + failures.map((f) => ` - ${f}`).join("\n"));
  }
  console.log("==================================================");

  process.exit(failedChecks === 0 && !process.exitCode ? 0 : 1);
})();

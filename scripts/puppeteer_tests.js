/**
 * @fileoverview Automated Headless Browser Integration Test Suite for Y'allternative Living.
 *
 * Automatically manages a local static HTTP server lifecycle on port 8082, then executes
 * multi-viewport integration tests across Desktop (1200x800), Tablet (768x1024), and
 * Mobile (375x667) viewports. Validates internal link integrity, responsive navigation
 * drawer toggling, newsletter form submission interception, and the on-site cart's
 * add-to-cart + drawer flow (assets/js/cart.js -- checkout itself hands off to Stripe's
 * hosted page, which this local static-server test harness can't exercise).
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");

(async () => {
  console.log("Starting Puppeteer tests...");
  let exitCode = 0;
  let browser;
  let localServer;
  let url;

  try {
    localServer = await startStaticServer({
      root: path.resolve(__dirname, ".."),
      port: 8082,
      fallbackToEphemeral: true
    });
    url = `http://127.0.0.1:${localServer.address().port}`;
    console.log(`Started local static server on ${url}`);

    browser = await launchBrowser();
    const page = await browser.newPage();

    // 1. Check for Broken Links (Internal)
    console.log("--- Testing Broken Links ---");
    await page.goto(url, { waitUntil: "networkidle2" });
    const hrefs = await page.$$eval("a", (links) =>
      links.map((a) => a.href).filter((h) => h.startsWith("http"))
    );
    let brokenLinks = [];
    let linksChecked = 0;
    for (let href of [...new Set(hrefs)]) {
      if (href.startsWith(url)) {
        linksChecked++;
        try {
          const res = await page.goto(href, { waitUntil: "domcontentloaded" });
          if (res && res.status() >= 400) {
            brokenLinks.push(`${href} (Status: ${res.status()})`);
          }
        } catch (e) {
          brokenLinks.push(`${href} (Error: ${e.message})`);
        }
      }
    }

    /* "0 broken links" out of 0 links is not a pass. The homepage header,
       footer and featured grid carry well over fifteen internal links (18
       with the social feed switched off, 21 with it on), so an empty or
       near-empty crawl means the anchors, the selector or the page failed
       to render -- exactly the regression this check exists to catch. */
    const MIN_INTERNAL_LINKS = 15;
    if (linksChecked < MIN_INTERNAL_LINKS) {
      console.log(
        `❌ Only ${linksChecked} internal links found on the homepage ` +
          `(expected at least ${MIN_INTERNAL_LINKS}) -- nothing to verify.`
      );
      exitCode = 1;
    }

    if (brokenLinks.length > 0) {
      console.log(`❌ Found ${brokenLinks.length} broken links:`);
      brokenLinks.forEach((b) => console.log(b));
      exitCode = 1;
    } else if (linksChecked >= MIN_INTERNAL_LINKS) {
      console.log(`✅ No broken internal links found on homepage (${linksChecked} checked).`);
    }

    // 2. Test Mobile Menu Interaction
    console.log("--- Testing Mobile Menu ---");
    await page.goto(url, { waitUntil: "networkidle2" });
    await page.setViewport({ width: 375, height: 667 });

    const menuToggle = await page.$(".nav-toggle");
    if (menuToggle) {
      // The closed drawer is `visibility: hidden`, and the tab order depends
      // on it, so what is checked here is the real state and not `display`
      // (which is `flex` whether the drawer is open or closed -- the old
      // `display !== "none"` check could not fail).
      const closedState = await page.$eval(".nav-links", (el) => ({
        // eslint-disable-next-line no-undef
        visibility: window.getComputedStyle(el).visibility,
        open: el.classList.contains("open")
      }));
      await menuToggle.click();
      // main.js moves focus into the first link in the SAME task as it adds
      // `.open`. If the CSS ever animates `visibility` on the way open, that
      // focus() silently no-ops (the element is still hidden at that instant)
      // and a keyboard user's next Tab leaves the menu they just opened.
      const openState = await page.evaluate(() => {
        // eslint-disable-next-line no-undef
        const nav = document.querySelector(".nav-links");
        return {
          open: nav.classList.contains("open"),
          // eslint-disable-next-line no-undef
          visibility: window.getComputedStyle(nav).visibility,
          // eslint-disable-next-line no-undef
          focusInside: nav.contains(document.activeElement),
          // eslint-disable-next-line no-undef
          expanded: document.querySelector(".nav-toggle").getAttribute("aria-expanded")
        };
      });

      if (closedState.open || closedState.visibility !== "hidden") {
        console.log(
          `❌ Mobile menu should start closed and hidden (open=${closedState.open}, visibility=${closedState.visibility}).`
        );
        exitCode = 1;
      } else if (!openState.open || openState.visibility !== "visible") {
        console.log(
          `❌ Mobile menu did not open after clicking toggle (open=${openState.open}, visibility=${openState.visibility}).`
        );
        exitCode = 1;
      } else if (!openState.focusInside) {
        console.log(
          "❌ Mobile menu opened but focus did not move into it (keyboard users lose the menu)."
        );
        exitCode = 1;
      } else if (openState.expanded !== "true") {
        console.log(
          `❌ Mobile menu toggle aria-expanded is "${openState.expanded}", expected "true".`
        );
        exitCode = 1;
      } else {
        console.log("✅ Mobile menu opens, becomes visible, and receives focus.");
      }
    } else {
      console.log("❌ Mobile menu toggle button not found.");
      exitCode = 1;
    }
    // 2b. Test Viewport Responsiveness & Horizontal Scroll Overflow (Desktop, Tablet, Mobile)
    console.log(
      "--- Testing Viewports Responsiveness & Overflow (1200x800, 768x1024, 375x667) ---"
    );
    const testViewports = [
      { name: "Desktop", width: 1200, height: 800 },
      { name: "Tablet", width: 768, height: 1024 },
      { name: "Mobile", width: 375, height: 667 }
    ];
    const vpOverflowResults = await Promise.all(
      testViewports.map(async (vp) => {
        const vpPage = await browser.newPage();
        try {
          await vpPage.setViewport({ width: vp.width, height: vp.height });
          await vpPage.goto(url, { waitUntil: "networkidle2" });
          const hasOverflow = await vpPage.evaluate(
            // eslint-disable-next-line no-undef
            () => document.documentElement.scrollWidth > window.innerWidth
          );
          return { vp, hasOverflow };
        } finally {
          await vpPage.close();
        }
      })
    );
    for (const r of vpOverflowResults) {
      if (!r.hasOverflow) {
        console.log(
          `✅ ${r.vp.name} viewport (${r.vp.width}x${r.vp.height}) layout renders without horizontal overflow.`
        );
      } else {
        console.log(
          `❌ ${r.vp.name} viewport (${r.vp.width}x${r.vp.height}) has horizontal scroll overflow.`
        );
        exitCode = 1;
      }
    }

    // 3. Test Form Submissions
    console.log("--- Testing Newsletter Form ---");
    await page.goto(url, { waitUntil: "networkidle2" });
    const emailInput = await page.$("#footer_email");
    if (emailInput) {
      await emailInput.type("test@example.com");

      const expectedAction = "/api/newsletter-signup";

      let intercepted = false;
      let postedTo = null;
      await page.setRequestInterception(true);
      const requestHandler = (req) => {
        if (req.isInterceptResolutionHandled()) return;
        if (req.method() === "POST") {
          postedTo = req.url();
          if (req.url().includes(expectedAction)) intercepted = true;
          req.abort();
        } else {
          req.continue();
        }
      };
      page.on("request", requestHandler);

      await page.$eval(".footer-signup-form", (form) => form.submit()).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));

      if (intercepted) {
        console.log(
          "✅ Newsletter form posts to first-party Worker proxy (" + expectedAction + ")."
        );
      } else if (postedTo) {
        console.log(
          "❌ Newsletter form posted to " + postedTo + " instead of " + expectedAction + "."
        );
        exitCode = 1;
      } else {
        console.log("❌ Newsletter form issued no POST at all.");
        exitCode = 1;
      }

      page.off("request", requestHandler);
      await page.setRequestInterception(false);
    } else {
      console.log("❌ Newsletter form not found.");
      exitCode = 1;
    }

    // 4. Test the on-site cart (cart.js) add-to-cart + drawer flow
    console.log("--- Testing Cart Flow ---");
    await page.goto(`${url}/shop.html`, { waitUntil: "networkidle2" });
    await page.waitForSelector(".yl-add-item", { timeout: 5000 }).catch(() => {});
    const addBtn = await page.$(".yl-add-item");
    if (addBtn) {
      await addBtn.click();
      let cartLineVisible = false;
      try {
        // addItemFromButton() renders the line item then calls openDrawer()
        // (see assets/js/cart.js) -- waiting on the rendered line, not just
        // the popover opening, also proves the add itself actually worked.
        await page.waitForSelector("#yl-cart-drawer .yl-cart-line", {
          visible: true,
          timeout: 10000
        });
        cartLineVisible = true;
      } catch (e) {
        cartLineVisible = false;
      }

      let badgeUpdated = false;
      if (cartLineVisible) {
        badgeUpdated = await page
          .$eval(
            ".cart-count",
            (el) => el.textContent.trim() !== "" && el.textContent.trim() !== "0"
          )
          .catch(() => false);
      }

      if (cartLineVisible && badgeUpdated) {
        console.log("✅ Cart integration verified (item added, drawer opened, badge updated).");
      } else if (cartLineVisible) {
        console.log(
          "❌ Cart drawer opened with a line item, but the nav badge count didn't update."
        );
        exitCode = 1;
      } else {
        console.log("❌ Cart drawer/line item did not appear after Add to Cart.");
        exitCode = 1;
      }
    } else {
      console.log("❌ No 'Add to Cart' button found on shop.html.");
      exitCode = 1;
    }

    // 5. Test Countdown Ticker (R1)
    /* Every state on a pinned clock and a fixed calendar. This used to read
       the real events.json on the real clock and accept only the >=1-day
       layout (it required #yl-countdown-days), so it went red whenever the
       next market was less than a day away -- 2026-10-23, the eve of the
       Foothills Fantasy Festival, with the ticker correctly reading "21 Hours,
       29 Mins". Now each state gets its own browser context (no service
       worker carried over), its page clock frozen before any script runs, and
       events-data.js answered with one fixture event, so each layout is
       asserted exactly on every day the suite runs.

       The fixture starts at 10am Eastern on 5 Dec 2026 (EST, so 15:00Z): the
       ticker reads the opening time from dateLabel. */
    console.log("--- Testing Countdown Ticker (R1) ---");
    const tickerEvent = {
      id: "fixture-market-2026-12-05",
      date: "2026-12-05",
      dateLabel: "December 5, 2026 · Saturday, 10am–4pm",
      name: "Fixture Market",
      type: "Alt Market",
      location: "Landrum, SC"
    };
    const tickerDetails = `${tickerEvent.name} (${tickerEvent.location})`;
    const tickerStates = [
      {
        label: "3+ days out",
        now: "2026-12-02T12:00:00Z",
        upcoming: [tickerEvent],
        hero: `3 Days, 03 Hours until ${tickerDetails}`,
        spans: { days: true, hours: true, minutes: false },
        banner: "3 Days, 03 Hours until pop-up"
      },
      {
        label: "under a day out",
        now: "2026-12-04T17:30:00Z",
        upcoming: [tickerEvent],
        hero: `21 Hours, 30 Mins until ${tickerDetails}`,
        spans: { days: false, hours: true, minutes: true },
        banner: "21 Hours, 30 Mins until pop-up"
      },
      {
        label: "under an hour out",
        now: "2026-12-05T14:35:00Z",
        upcoming: [tickerEvent],
        hero: `25 Mins until ${tickerDetails}`,
        spans: { days: false, hours: false, minutes: true },
        banner: "25 Mins until pop-up"
      },
      {
        label: "market open now",
        now: "2026-12-05T16:00:00Z",
        upcoming: [tickerEvent],
        hero: `${tickerEvent.name} · ${tickerEvent.location}`,
        spans: { days: false, hours: false, minutes: false },
        banner: `${tickerEvent.location} · ${tickerEvent.dateLabel}`
      },
      {
        label: "nothing on the calendar",
        now: "2026-12-05T16:00:00Z",
        upcoming: [],
        hero: "Stay tuned for new confirmed market dates! | Handcrafted in Landrum, SC",
        spans: { days: false, hours: false, minutes: false },
        bannerHidden: true
      }
    ];
    for (const state of tickerStates) {
      const context = await browser.createBrowserContext();
      try {
        const tickerPage = await context.newPage();
        // sw.js installs on index.html and would answer events.html from its
        // own cache, where this page's request interception never sees it.
        await tickerPage.setBypassServiceWorker(true);
        await tickerPage.evaluateOnNewDocument((frozenIso) => {
          const frozen = Date.parse(frozenIso);
          const RealDate = Date;
          class FrozenDate extends RealDate {
            constructor(...args) {
              if (args.length) super(...args);
              else super(frozen);
            }
            static now() {
              return frozen;
            }
          }
          globalThis.Date = FrozenDate;
        }, state.now);
        let fixtureServed = 0;
        await tickerPage.setRequestInterception(true);
        tickerPage.on("request", (req) => {
          if (req.isInterceptResolutionHandled()) return;
          if (new URL(req.url()).pathname === "/assets/js/events-data.js") {
            fixtureServed++;
            req.respond({
              status: 200,
              contentType: "application/javascript",
              body: `window.YL_EVENTS = ${JSON.stringify({ upcoming: state.upcoming, past: [] })};`
            });
          } else {
            req.continue();
          }
        });

        await tickerPage.goto(`${url}/index.html`, { waitUntil: "networkidle2" });
        const hero = await tickerPage
          .$eval("#heroCountdownTimer", (el) => ({
            text: el.textContent.replace(/\s+/g, " ").trim(),
            linkHref: el.querySelector("a") ? el.querySelector("a").getAttribute("href") : null,
            days: !!el.querySelector("#yl-countdown-days"),
            hours: !!el.querySelector("#yl-countdown-hours"),
            minutes: !!el.querySelector("#yl-countdown-minutes")
          }))
          .catch(() => null);

        await tickerPage.goto(`${url}/events.html`, { waitUntil: "networkidle2" });
        const bannerInfo = await tickerPage
          .$eval("#eventsCountdownBanner", (el) => ({
            text: el.textContent.replace(/\s+/g, " ").trim(),
            hidden: el.hidden === true,
            height: Math.round(el.getBoundingClientRect().height)
          }))
          .catch(() => null);

        const problems = [];
        if (fixtureServed < 2) {
          problems.push(
            `the fixture calendar was served ${fixtureServed}x, expected once per page`
          );
        }
        if (!hero) {
          problems.push("#heroCountdownTimer missing on index.html");
        } else {
          if (hero.text !== state.hero) {
            problems.push(`hero read "${hero.text}", expected "${state.hero}"`);
          }
          if (state.label === "market open now" && hero.linkHref !== "/events.html") {
            problems.push(`live event ticker must link to /events.html (got ${hero.linkHref})`);
          }
          for (const unit of ["days", "hours", "minutes"]) {
            if (hero[unit] !== state.spans[unit]) {
              problems.push(`#yl-countdown-${unit} ${hero[unit] ? "present" : "missing"}`);
            }
          }
        }
        if (bannerInfo === null) {
          problems.push("#eventsCountdownBanner missing on events.html");
        } else if (state.bannerHidden) {
          if (!bannerInfo.hidden || bannerInfo.height !== 0 || bannerInfo.text !== "") {
            problems.push(
              `expected #eventsCountdownBanner hidden with 0 height (got hidden=${bannerInfo.hidden}, height=${bannerInfo.height}, text="${bannerInfo.text}")`
            );
          }
        } else if (!bannerInfo.text.includes(state.banner)) {
          problems.push(
            `banner read "${bannerInfo.text}", expected it to contain "${state.banner}"`
          );
        }

        if (problems.length) {
          console.log(`❌ Countdown ticker, ${state.label}: ${problems.join("; ")}.`);
          exitCode = 1;
        } else {
          console.log(
            `✅ Countdown ticker, ${state.label}: "${hero.text}" / "${state.bannerHidden ? "hidden" : state.banner}".`
          );
        }
      } finally {
        await context.close();
      }
    }

    // 6. Test Consolidated Order Status on orders.html (R2)
    console.log("--- Testing Consolidated Order Status on orders.html (R2) ---");
    for (const targetPage of ["thank-you.html", "shop.html"]) {
      await page.goto(`${url}/${targetPage}`, { waitUntil: "networkidle2" });
      const modalGone = await page.evaluate(() => {
        /* eslint-disable no-undef */
        return (
          !document.getElementById("order-status-modal") &&
          !document.getElementById("openOrderStatusBtn")
        );
        /* eslint-enable no-undef */
      });
      if (modalGone) {
        console.log(`✅ Retired order-status modal and trigger are absent on ${targetPage}.`);
      } else {
        console.log(`❌ Retired order-status modal or trigger still present on ${targetPage}.`);
        exitCode = 1;
      }
    }
    await page.goto(`${url}/orders.html`, { waitUntil: "networkidle2" });
    await page.waitForFunction(
      () => {
        /* eslint-disable no-undef */
        const btn = document.getElementById("orderLookupSubmitBtn");
        return Boolean(btn && !btn.disabled);
        /* eslint-enable no-undef */
      },
      { timeout: 10000 }
    );
    await page.$eval("#ordersReceiptLookup summary", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    await page.click("#ordersReceiptLookup summary");
    await page.waitForSelector("#orderQueryInput", { visible: true, timeout: 5000 });
    await page.type("#orderQueryInput", "cs_test_123456789");
    await page.type("#orderEmailInput", "shopper@example.com");
    /* Cancel any in-flight focus-triggered smooth scroll (html has
       scroll-behavior: smooth) so Puppeteer's mouse.click lands on the button
       even under heavy CI load. */
    await page.$eval("#orderLookupSubmitBtn", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    await page.click("#orderLookupSubmitBtn");
    await page.waitForSelector(
      "#orderTimelineContainer .timeline-step, #orderTimelineContainer .order-lookup-unavailable",
      {
        visible: true,
        timeout: 30000
      }
    );
    const hasResult = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const steps = document.querySelectorAll("#orderTimelineContainer .timeline-step").length;
      const unavailable = document.querySelector(
        "#orderTimelineContainer .order-lookup-unavailable"
      );
      return steps >= 3 || unavailable !== null;
      /* eslint-enable no-undef */
    });
    if (hasResult) {
      console.log("✅ Order status lookup response rendered on orders.html.");
    } else {
      console.log("❌ Order status lookup response missing on orders.html.");
      exitCode = 1;
    }

    // 7. Test Alt-Points Loyalty System (R3)
    console.log("--- Testing Alt-Points Loyalty System (R3) ---");
    await page.goto(`${url}/shop.html`, { waitUntil: "networkidle2" });
    /* The Cart Flow section above left an item in localStorage and nothing
       since empties it -- thank-you.html only clears the cart after a real
       Stripe redirect now (keyed on session_id, see assets/js/thank-you.js),
       so visiting that page no longer doubles as a reset. Start from a
       known-empty cart, or the expected point total below is the wrong one. */
    await page.evaluate(() => {
      /* eslint-disable no-undef */
      if (window.YLCart && typeof window.YLCart.clear === "function") window.YLCart.clear();
      /* eslint-enable no-undef */
    });
    /* The badge follows the CMS flag. It is OFF today: the points it
       advertised could not be redeemed anywhere (the redemption route was
       removed after audit finding C-1), so showing "Earn N Alt-Points" was a
       promise the shop could not keep. When the flag is off the badge must
       be absent; when it is on it must render. */
    const loyaltyOn =
      JSON.parse(fs.readFileSync(path.join(__dirname, "..", "assets/data/content.json"), "utf8"))
        .site.enableLoyaltyPoints !== false;
    const badgeText = await page
      .$eval(".alt-points-badge", (el) => el.textContent.trim())
      .catch(() => null);
    if (loyaltyOn && badgeText && badgeText.includes("Earn")) {
      console.log(`✅ Product card displays Alt-Points badge ("${badgeText}").`);
    } else if (!loyaltyOn && badgeText === null) {
      console.log("✅ Alt-Points badge is absent while the loyalty programme is switched off.");
    } else {
      console.log(
        `❌ Alt-Points badge state does not match content.json (enableLoyaltyPoints=${loyaltyOn}, badge=${JSON.stringify(badgeText)}).`
      );
      exitCode = 1;
    }

    const shopAddBtn = await page.$(".card .yl-add-item");
    if (shopAddBtn) {
      const itemPrice = await page.evaluate(
        (btn) => parseFloat(btn.getAttribute("data-item-price")),
        shopAddBtn
      );
      await shopAddBtn.click();
      await page.waitForSelector("#yl-cart-drawer .yl-cart-line", { visible: true, timeout: 5000 });

      /* The drawer's Alt-Points total is gone: nothing credits the points and
         the endpoint that redeemed them minted real Stripe credit for anyone
         who asked (audit C-1). Assert the money it does quote instead, and
         that the withdrawn counter has not come back. */
      const pointsCounter = await page.$("#cart-points-count");
      if (pointsCounter) {
        console.log("❌ #cart-points-count is back in the cart drawer -- Alt-Points are not real.");
        exitCode = 1;
      } else {
        console.log("✅ Cart drawer shows no Alt-Points counter.");
      }

      const subtotalText = await page
        .$eval(".yl-cart-subtotal strong", (el) => el.textContent.trim())
        .catch(() => null);
      const subtotalValue = subtotalText ? parseFloat(subtotalText.replace(/[^0-9.]/g, "")) : NaN;
      if (Math.abs(subtotalValue - itemPrice) < 0.005) {
        console.log(`✅ Cart drawer subtotal matches the item price (${subtotalText}).`);
      } else {
        console.log(
          `❌ Cart drawer subtotal mismatch (expected $${itemPrice}, got ${subtotalText}).`
        );
        exitCode = 1;
      }
    } else {
      console.log("❌ No product card Add to Cart button (.card .yl-add-item) found on shop.html.");
      exitCode = 1;
    }

    // 8. Test Reviews & Social Proof Search, Filter & Verified Badges (R5)
    console.log("--- Testing Customer Reviews Search & Filter Page (R5) ---");
    await page.goto(`${url}/reviews.html`, { waitUntil: "networkidle2" });
    const reviewsGrid = await page.$("#reviewsGrid");
    if (reviewsGrid) {
      const initialCards = await page.$$(".review-card");
      if (initialCards.length >= 3) {
        console.log(`✅ reviews.html rendered ${initialCards.length} review cards.`);
      } else {
        console.log(`❌ reviews.html rendered fewer than 3 cards (got ${initialCards.length}).`);
        exitCode = 1;
      }

      const verifiedBadges = await page.$$(".badge-verified");
      if (verifiedBadges.length >= 2) {
        console.log(
          `✅ reviews.html successfully rendered ${verifiedBadges.length} verified buyer badges.`
        );
      } else {
        console.log(`❌ reviews.html failed to render verified buyer badges.`);
        exitCode = 1;
      }

      // Test Live Search
      await page.type("#reviewSearchInput", "scooper");
      await new Promise((r) => setTimeout(r, 200));
      const filteredCards = await page.$$(".review-card");
      const bannerText = await page.$eval("#reviewsCountBanner", (el) => el.textContent);
      if (filteredCards.length === 1 && bannerText.includes("1 review")) {
        console.log(
          "✅ reviews.html keyword search dynamically filters cards and updates live counter."
        );
      } else {
        console.log(
          `❌ reviews.html keyword search failed (got ${filteredCards.length} cards, banner: "${bannerText}").`
        );
        exitCode = 1;
      }

      // Test Clear / Star Rating Filter
      await page.$eval("#reviewSearchInput", (el) => {
        el.value = "";
        el.dispatchEvent(new Event("input"));
      });
      await new Promise((r) => setTimeout(r, 150));
      const chip5 = await page.$('button[data-rating="5"]');
      if (chip5) {
        await chip5.click();
        await new Promise((r) => setTimeout(r, 200));
        const fiveStarCards = await page.$$(".review-card");
        if (fiveStarCards.length >= 2) {
          console.log(
            `✅ reviews.html star rating filter chip narrowed to 5-star reviews (${fiveStarCards.length} cards).`
          );
        } else {
          console.log("❌ reviews.html star rating filter failed.");
          exitCode = 1;
        }
      } else {
        console.log('❌ reviews.html star rating chip button[data-rating="5"] not found.');
        exitCode = 1;
      }

      // Reset
      const resetBtn = await page.$('button[data-rating="all"]');
      if (resetBtn) {
        await resetBtn.click();
        await new Promise((r) => setTimeout(r, 200));
        const restoredCards = await page.$$(".review-card");
        if (restoredCards.length === initialCards.length) {
          console.log("✅ reviews.html reset button restored all review cards.");
        } else {
          console.log(
            `❌ reviews.html reset button restored ${restoredCards.length} review cards, expected ${initialCards.length}.`
          );
          exitCode = 1;
        }
      } else {
        console.log('❌ reviews.html reset chip button[data-rating="all"] not found.');
        exitCode = 1;
      }
    } else {
      console.log("❌ #reviewsGrid element missing on reviews.html.");
      exitCode = 1;
    }

    console.log("--- Testing Apothecary Recommendation Quiz (R4) ---");
    await page.goto(`${url}/shop.html`, { waitUntil: "networkidle2" });
    const quizSection = await page.$("#apothecary-quiz-section");
    if (quizSection) {
      const openQuizBtn = await page.$("#open-apothecary-quiz-btn");
      if (openQuizBtn) {
        await page.evaluate((b) => b.click(), openQuizBtn);
        await new Promise((r) => setTimeout(r, 200));
      } else {
        console.log("❌ #open-apothecary-quiz-btn not found inside #apothecary-quiz-section.");
        exitCode = 1;
      }
      /* One question to a screen: clicking an answer on Steps 1–3 moves on
         automatically, and Step 4 (optional multi-select allergen exclusions)
         submits via #quiz-submit-btn (scripts/quiz-flow.browser.test.js covers
         Back, multi-select exclusions, the keyboard path, and URL state). Each
         wait is for the NEXT screen, so a quiz that stopped advancing fails
         here by timing out rather than by clicking a hidden input. */
      const preChecked = await page.$$eval(
        '#apothecary-quiz-modal .quiz-step input[type="radio"]',
        (radios) => ({ total: radios.length, checked: radios.filter((r) => r.checked).length })
      );
      if (preChecked.total === 0 || preChecked.checked !== 0) {
        console.log(
          `❌ Apothecary Quiz should open with answers to choose and none pre-checked (found ${preChecked.checked} of ${preChecked.total} checked).`
        );
        exitCode = 1;
      }
      /* A shopper reads a question before answering it; the quiz ignores a
         tap on an answer for 350ms after a screen changes, so that the second
         tap of a double tap is not an answer to a question nobody has seen
         (quiz-flow.browser.test.js section 9 holds that). */
      const readQuestion = () => new Promise((r) => setTimeout(r, 450));
      await readQuestion();
      await page.click('#quiz-step-1 input[type="radio"]');
      await page.waitForSelector("#quiz-step-2", { visible: true, timeout: 5000 });

      await readQuestion();
      await page.click('#quiz-step-2 input[type="radio"]');
      await page.waitForSelector("#quiz-step-3", { visible: true, timeout: 5000 });

      await readQuestion();
      await page.click('#quiz-step-3 input[type="radio"]');
      await page.waitForSelector("#quiz-step-4", { visible: true, timeout: 5000 });

      await readQuestion();
      await page.click("#quiz-submit-btn");
      await page.waitForSelector("#quiz-results-container .quiz-recommended-card", {
        visible: true,
        timeout: 5000
      });

      const recCard = await page.$(".quiz-recommended-card");
      if (recCard) {
        console.log(
          "✅ Apothecary Quiz completed 4-step flow and rendered its recommendation card."
        );
      } else {
        console.log("❌ Apothecary Quiz failed to render recommendation card.");
        exitCode = 1;
      }
    } else {
      console.log("❌ #apothecary-quiz-section element missing on shop.html.");
      exitCode = 1;
    }

    // Order status asks a real endpoint now (audit H-6) and reports only what
    // it answers; it never invents an order. This static server has no Worker
    // behind /api/order-status, so a submitted lookup takes the network-failure
    // branch -- the contact hand-off -- which is exactly what has to be
    // asserted here: no timeline, no item rows, no reorder, no packing slip.
    // A ?session_id= may prefill the reference and must not auto-submit; the
    // email is the other half of the credential and is always typed by hand.
    console.log("--- Testing Order Status honest hand-off (H-6) ---");
    await page.goto(`${url}/order-status.html?session_id=cs_test_sample12345`, {
      waitUntil: "networkidle2"
    });

    const fabricated = await page.evaluate(() => {
      /* eslint-disable no-undef */
      return {
        card: Boolean(document.querySelector(".order-status-card")),
        rows: document.querySelectorAll(".order-item-row").length,
        reorder: Boolean(document.getElementById("reorderPastOrderBtn")),
        slip: Boolean(document.getElementById("slipItemsTableBody")),
        verifyField: Boolean(document.getElementById("order-verify-input")),
        referenceInput: Boolean(document.getElementById("orderQueryInput")),
        emailInput: Boolean(document.getElementById("orderEmailInput")),
        prefill: (document.getElementById("orderQueryInput") || {}).value || "",
        emailPrefill: (document.getElementById("orderEmailInput") || {}).value || "",
        resultText: (document.getElementById("orderTimelineContainer") || {}).textContent || ""
      };
      /* eslint-enable no-undef */
    });
    if (!fabricated.card && fabricated.rows === 0 && !fabricated.reorder && !fabricated.slip) {
      console.log("✅ order-status.html renders no fabricated order for ?session_id=.");
    } else {
      console.log(
        "❌ order-status.html still renders fabricated order content: " + JSON.stringify(fabricated)
      );
      exitCode = 1;
    }
    if (!fabricated.verifyField) {
      console.log("✅ order-status.html no longer asks for an unverified email/zip.");
    } else {
      console.log("❌ order-status.html still carries the fake verification field.");
      exitCode = 1;
    }

    // Both halves of the credential are asked for, on the page itself.
    if (fabricated.referenceInput && fabricated.emailInput) {
      console.log("✅ order-status.html asks for both the reference and the checkout email.");
    } else {
      console.log(
        "❌ order-status.html is missing a lookup field: " +
          JSON.stringify({
            reference: fabricated.referenceInput,
            email: fabricated.emailInput
          })
      );
      exitCode = 1;
    }

    // ?session_id= prefills the reference, leaves the email alone, and submits
    // nothing on its own.
    if (
      fabricated.prefill === "cs_test_sample12345" &&
      fabricated.emailPrefill === "" &&
      fabricated.resultText.trim() === ""
    ) {
      console.log("✅ ?session_id= prefills the reference without auto-submitting.");
    } else {
      console.log(
        "❌ ?session_id= prefill/auto-submit behaviour is wrong: " + JSON.stringify(fabricated)
      );
      exitCode = 1;
    }

    // The page's own form is #orderStatusPageForm (#orderStatusForm is the
    // modal's, on thank-you.html and shop.html).
    const lookupForm = await page.$("#orderStatusPageForm, form.order-status-page-form");
    if (lookupForm) {
      await page.waitForFunction(
        () => {
          /* eslint-disable no-undef */
          const btn = document.getElementById("orderLookupSubmitBtn");
          return Boolean(btn && !btn.disabled);
          /* eslint-enable no-undef */
        },
        { timeout: 10000 }
      );
      await page.type("#orderEmailInput", "someone@example.com");
      await page.$eval("#orderLookupSubmitBtn", (el) =>
        el.scrollIntoView({ behavior: "instant", block: "center" })
      );
      await page.click("#orderLookupSubmitBtn");
      let handoff = null;
      try {
        handoff = await page.waitForSelector(".order-lookup-unavailable", {
          visible: true,
          timeout: 8000
        });
      } catch (e) {
        handoff = null;
      }
      const handoffHasContact = handoff
        ? await page.evaluate((el) => /mailto:|contact\.html/.test(el.innerHTML), handoff)
        : false;
      if (handoff && handoffHasContact) {
        console.log(
          "✅ Submitted lookup renders the contact hand-off with a way to reach the shop."
        );
      } else {
        console.log("❌ Submitted lookup did not render the contact hand-off.");
        exitCode = 1;
      }

      // Whatever branch it took, it may not have invented an order on the way.
      const afterSubmit = await page.evaluate(() => {
        /* eslint-disable no-undef */
        return {
          card: Boolean(document.querySelector(".order-status-card")),
          rows: document.querySelectorAll(".order-item-row, .order-status-items li").length,
          steps: document.querySelectorAll("#orderTimelineContainer .timeline-step").length,
          reorder: Boolean(document.getElementById("reorderPastOrderBtn")),
          slip: Boolean(document.getElementById("slipItemsTableBody"))
        };
        /* eslint-enable no-undef */
      });
      if (
        !afterSubmit.card &&
        afterSubmit.rows === 0 &&
        afterSubmit.steps === 0 &&
        !afterSubmit.reorder &&
        !afterSubmit.slip
      ) {
        console.log("✅ With no Worker reachable, the lookup asserts nothing about an order.");
      } else {
        console.log(
          "❌ Submitted lookup rendered order content with no Worker behind it: " +
            JSON.stringify(afterSubmit)
        );
        exitCode = 1;
      }
    } else {
      console.log("❌ order-status.html lookup form not found.");
      exitCode = 1;
    }

    // 9. Test Global Search Suite (Spotlight Modal, Multi-Domain, Chips, Shortcuts, 1-Click Cart, ARIA Traversal)
    console.log("--- Testing Global Search Suite (2026 SOTA) ---");

    // 9.1 Multi-Viewport Header Search Trigger & Dialog Lifecycle
    console.log("  -- 9.1 Header Search Trigger across Desktop, Tablet, and Mobile --");
    const vpSearchTriggerResults = await Promise.all(
      testViewports.map(async (vp) => {
        const vpPage = await browser.newPage();
        try {
          await vpPage.setViewport({ width: vp.width, height: vp.height });
          await vpPage.goto(`${url}/index.html`, { waitUntil: "networkidle2" });

          const searchBtn = await vpPage.$("#globalSearchTrigger");
          if (!searchBtn) {
            return {
              vp,
              error: `#globalSearchTrigger button missing on index.html (${vp.name} viewport).`
            };
          }

          await vpPage.click("#globalSearchTrigger");
          await vpPage.waitForSelector("#global-search-modal[open]", {
            visible: true,
            timeout: 5000
          });

          const modalState = await vpPage.evaluate(() => {
            /* eslint-disable no-undef */
            const modal = document.getElementById("global-search-modal");
            const input = document.getElementById("globalSearchInput");
            const trigger = document.getElementById("globalSearchTrigger");
            const chipsSection = document.getElementById("globalSearchChipsSection");
            return {
              isOpen: modal && modal.hasAttribute("open"),
              isInputFocused: document.activeElement === input,
              ariaExpanded: trigger && trigger.getAttribute("aria-expanded") === "true",
              chipsVisible: chipsSection && !chipsSection.hidden
            };
            /* eslint-enable no-undef */
          });

          if (
            !modalState.isOpen ||
            !modalState.isInputFocused ||
            !modalState.ariaExpanded ||
            !modalState.chipsVisible
          ) {
            return { vp, error: `modal open failure: ${JSON.stringify(modalState)}` };
          }

          // Close modal via close button
          await vpPage.click("#globalSearchCloseBtn");
          await vpPage.waitForFunction(
            // eslint-disable-next-line no-undef
            () => !document.getElementById("global-search-modal").hasAttribute("open"),
            { timeout: 5000 }
          );

          const closedAria = await vpPage.$eval("#globalSearchTrigger", (el) =>
            el.getAttribute("aria-expanded")
          );
          if (closedAria !== "false") {
            return { vp, error: "aria-expanded not reset after closing modal." };
          }

          return { vp, ok: true };
        } catch (err) {
          return { vp, error: err.message };
        } finally {
          await vpPage.close();
        }
      })
    );

    for (const r of vpSearchTriggerResults) {
      if (r.ok) {
        console.log(
          `✅ ${r.vp.name} viewport (${r.vp.width}x${r.vp.height}): Header trigger opens search modal, focuses input, sets aria-expanded, and displays chips.`
        );
        console.log(
          `✅ ${r.vp.name} viewport: Modal closed via close button and aria-expanded reset to false.`
        );
      } else {
        console.log(`❌ ${r.vp.name} viewport: ${r.error}`);
        exitCode = 1;
      }
    }

    // 9.2 Keyboard Shortcuts (Cmd+K / Ctrl+K)
    console.log("  -- 9.2 Keyboard Shortcuts (Cmd+K / Ctrl+K) --");
    await page.evaluate(() => {
      /* eslint-disable no-undef */
      const isMac = /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true
        })
      );
      /* eslint-enable no-undef */
    });
    await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });
    const cmdKOpened = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const modal = document.getElementById("global-search-modal");
      return modal && modal.hasAttribute("open");
      /* eslint-enable no-undef */
    });
    if (cmdKOpened) {
      console.log("✅ Cmd+K / Ctrl+K keyboard shortcut opens search modal.");
    } else {
      console.log("❌ Cmd+K / Ctrl+K shortcut failed to open search modal.");
      exitCode = 1;
    }

    // Toggle closed with Cmd+K / Ctrl+K
    await page.evaluate(() => {
      /* eslint-disable no-undef */
      const isMac = /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true
        })
      );
      /* eslint-enable no-undef */
    });
    await page.waitForFunction(
      // eslint-disable-next-line no-undef
      () => !document.getElementById("global-search-modal").hasAttribute("open"),
      { timeout: 5000 }
    );
    console.log("✅ Cmd+K / Ctrl+K keyboard shortcut toggles search modal closed.");

    // 9.3 Bare Slash (/) Does Not Hijack Input (WCAG 2.2 SC 2.1.4)
    console.log("  -- 9.3 Bare Slash (/) Disabled (WCAG 2.2 SC 2.1.4) --");
    // When body is focused, pressing bare '/' must NOT open modal
    // eslint-disable-next-line no-undef
    await page.evaluate(() => document.body.focus());
    await page.keyboard.press("Slash");
    const slashOnBodyModalClosed = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const modal = document.getElementById("global-search-modal");
      return !modal || (!modal.hasAttribute("open") && !modal.open);
      /* eslint-enable no-undef */
    });
    if (slashOnBodyModalClosed) {
      console.log("✅ Unfocused '/' keypress does not open search modal (WCAG 2.1.4).");
    } else {
      console.log("❌ Unfocused '/' keypress unexpectedly opened search modal.");
      exitCode = 1;
    }

    // Focus an input and verify '/' does NOT open modal and enters '/' in input.
    // The main page may still be on order-status.html from the H-6 block, and
    // that page carries no newsletter footer, so anchor this check on index.html
    // where #footer_email is guaranteed to exist.
    await page.goto(`${url}/index.html`, { waitUntil: "networkidle2" });
    const footerEmail = await page.$("#footer_email");
    if (footerEmail) {
      await page.click("#footer_email");
      await page.keyboard.type("test/");
      const slashInInputModalClosed = await page.evaluate(() => {
        /* eslint-disable no-undef */
        const modal = document.getElementById("global-search-modal");
        const email = document.getElementById("footer_email");
        return (!modal || !modal.hasAttribute("open")) && email && email.value.includes("/");
        /* eslint-enable no-undef */
      });
      if (slashInInputModalClosed) {
        console.log("✅ Guarded '/' does not intercept typing inside form inputs.");
      } else {
        console.log("❌ Guarded '/' improperly intercepted typing inside input field.");
        exitCode = 1;
      }
      await page.$eval("#footer_email", (el) => {
        el.value = "";
      });
    } else {
      console.log("❌ #footer_email input not found -- '/' guard could not be exercised.");
      exitCode = 1;
    }

    // 9.4 Escape Key Closes Modal & Restores Focus
    console.log("  -- 9.4 Escape Key Closes Modal & Restores Focus --");
    await page.click("#globalSearchTrigger");
    await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      // eslint-disable-next-line no-undef
      () => !document.getElementById("global-search-modal").hasAttribute("open"),
      { timeout: 5000 }
    );

    const focusRestored = await page.evaluate(() => {
      /* eslint-disable no-undef */
      return document.activeElement && document.activeElement.id === "globalSearchTrigger";
      /* eslint-enable no-undef */
    });
    if (focusRestored) {
      console.log("✅ Escape key closes search modal and restores focus to search trigger.");
    } else {
      console.log("❌ Escape key failed to restore focus to search trigger button.");
      exitCode = 1;
    }

    // 9.5 Popular Search Quick Chips & Clear Button
    console.log("  -- 9.5 Popular Search Quick Chips & Clear Button --");
    await page.click("#globalSearchTrigger");
    await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });

    const chipCount = await page.$$eval(".search-chip", (chips) => chips.length);
    if (chipCount >= 5) {
      console.log(`✅ Popular search chips rendered in zero-state (${chipCount} chips).`);
    } else {
      console.log(`❌ Expected at least 5 popular search chips, found ${chipCount}.`);
      exitCode = 1;
    }

    // Click 'Bedtime & Sleep' (data-search-query="sleep") chip
    const sleepChip = await page.$('.search-chip[data-search-query="sleep"]');
    if (sleepChip) {
      await sleepChip.click();
      await page.waitForSelector("#globalSearchResultsList .search-result-item", {
        visible: true,
        timeout: 5000
      });

      const chipExecutionState = await page.evaluate(() => {
        /* eslint-disable no-undef */
        const input = document.getElementById("globalSearchInput");
        const chipsSection = document.getElementById("globalSearchChipsSection");
        const clearBtn = document.getElementById("globalSearchClearBtn");
        const items = document.querySelectorAll("#globalSearchResultsList .search-result-item");
        return {
          inputValue: input ? input.value : "",
          chipsHidden: chipsSection ? chipsSection.hidden : false,
          clearBtnVisible: clearBtn ? !clearBtn.hidden : false,
          itemCount: items.length
        };
        /* eslint-enable no-undef */
      });

      if (
        chipExecutionState.inputValue === "sleep" &&
        chipExecutionState.chipsHidden &&
        chipExecutionState.clearBtnVisible &&
        chipExecutionState.itemCount > 0
      ) {
        console.log(
          `✅ Clicking popular chip executes search for "${chipExecutionState.inputValue}" and renders ${chipExecutionState.itemCount} items.`
        );
      } else {
        console.log("❌ Popular search chip execution failed:", chipExecutionState);
        exitCode = 1;
      }

      // Test Clear Button
      await page.click("#globalSearchClearBtn");
      await new Promise((r) => setTimeout(r, 100));

      const clearedState = await page.evaluate(() => {
        /* eslint-disable no-undef */
        const input = document.getElementById("globalSearchInput");
        const chipsSection = document.getElementById("globalSearchChipsSection");
        const results = document.getElementById("globalSearchResultsList");
        return {
          inputEmpty: input && input.value === "",
          chipsRestored: chipsSection && !chipsSection.hidden,
          resultsEmpty: results && results.innerHTML.trim() === ""
        };
        /* eslint-enable no-undef */
      });

      if (clearedState.inputEmpty && clearedState.chipsRestored && clearedState.resultsEmpty) {
        console.log(
          "✅ Clear button resets input, clears results list, and restores popular chips."
        );
      } else {
        console.log("❌ Clear button failed to reset search state:", clearedState);
        exitCode = 1;
      }
    } else {
      console.log(
        '❌ Popular search chip .search-chip[data-search-query="sleep"] not found in the search modal.'
      );
      exitCode = 1;
    }

    // 9.6 Universal Cross-Content Search & Live Segmented Results
    console.log("  -- 9.6 Universal Cross-Content Search & Segmented Results --");
    await page.type("#globalSearchInput", "sleep");
    await new Promise((r) => setTimeout(r, 300)); // debounce wait
    await page.waitForSelector("#globalSearchResultsList .search-results-section", {
      visible: true,
      timeout: 5000
    });

    const segmentedResults = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const prodSec = document.getElementById("search-section-products-title");
      const jrnlSec = document.getElementById("search-section-journal-title");
      const evtSec = document.getElementById("search-section-events-title");
      const faqSec = document.getElementById("search-section-faq-title");
      const thumbs = document.querySelectorAll(".search-item-thumb");
      const prices = document.querySelectorAll(".search-item-price");
      const stockBadges = document.querySelectorAll(".stock-badge");
      const liveCount = document.getElementById("globalSearchResultCount");

      return {
        hasProducts: !!prodSec,
        hasJournal: !!jrnlSec,
        hasEvents: !!evtSec,
        hasFaq: !!faqSec,
        thumbsValid:
          thumbs.length > 0 &&
          Array.from(thumbs).every((img) => img.getAttribute("src") && img.getAttribute("alt")),
        pricesValid:
          prices.length > 0 && Array.from(prices).every((p) => p.textContent.includes("$")),
        stockBadgesValid: stockBadges.length > 0,
        liveStatusText: liveCount ? liveCount.textContent : ""
      };
      /* eslint-enable no-undef */
    });

    if (
      segmentedResults.hasProducts &&
      segmentedResults.thumbsValid &&
      segmentedResults.pricesValid &&
      segmentedResults.stockBadgesValid
    ) {
      console.log(
        `✅ Cross-content search rendered segmented results with thumbnails, prices, stock badges, and live status: "${segmentedResults.liveStatusText}".`
      );
    } else {
      console.log("❌ Segmented search results validation failed:", segmentedResults);
      exitCode = 1;
    }

    // 9.7 Inline 1-Click [ + Add ] Button to Cart Flow
    console.log("  -- 9.7 Inline 1-Click [ + Add ] Button to Cart Flow --");
    const initialCartCount = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const badge = document.querySelector(".cart-count");
      return badge ? parseInt(badge.textContent.trim() || "0", 10) : 0;
      /* eslint-enable no-undef */
    });

    const searchAddBtn = await page.$("#globalSearchResultsList .search-add-btn");
    if (searchAddBtn) {
      await searchAddBtn.click();
      await new Promise((r) => setTimeout(r, 400));

      const cartAddState = await page.evaluate((initialCount) => {
        /* eslint-disable no-undef */
        const modal = document.getElementById("global-search-modal");
        const badge = document.querySelector(".cart-count");
        const currentCount = badge ? parseInt(badge.textContent.trim() || "0", 10) : 0;
        const addBtn = document.querySelector("#globalSearchResultsList .search-add-btn");
        return {
          modalStillOpen: modal && modal.hasAttribute("open"),
          badgeIncremented: currentCount > initialCount,
          buttonShowsAdded:
            addBtn &&
            (addBtn.classList.contains("is-added") || addBtn.textContent.includes("Added"))
        };
        /* eslint-enable no-undef */
      }, initialCartCount);

      if (cartAddState.modalStillOpen && cartAddState.badgeIncremented) {
        console.log(
          "✅ Inline 1-click '+ Add' button added product to cart, incremented header cart count, and kept search modal open."
        );
      } else {
        console.log("❌ Inline 1-click add to cart failed:", cartAddState);
        exitCode = 1;
      }
    } else {
      console.log("❌ Inline '+ Add' button not found in product search results.");
      exitCode = 1;
    }

    // 9.8 WAI-ARIA Combobox & Keyboard Arrow Navigation
    console.log("  -- 9.8 WAI-ARIA Combobox & Keyboard Arrow Navigation --");
    await page.$eval("#globalSearchInput", (el) => {
      el.value = "";
    });
    await page.type("#globalSearchInput", "salve");
    await new Promise((r) => setTimeout(r, 300));
    await page.waitForSelector("#globalSearchResultsList .search-result-item", {
      visible: true,
      timeout: 5000
    });

    /* The popup is an ARIA GRID, not a listbox. Each row carries a link and
       (for products) an "+ Add" button, and the APG says outright that a
       listbox option cannot host interactive content -- axe-core reported 13
       serious `nested-interactive` nodes for the old markup, and a negative
       tabindex would not have cleared it (audit C, finding H5). The row ids
       and aria-activedescendant behaviour below are deliberately unchanged;
       only the roles moved. */
    const gridShape = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const list = document.getElementById("globalSearchResultsList");
      const row = list && list.querySelector(".search-result-item");
      const input = document.getElementById("globalSearchInput");
      return {
        listRole: list && list.getAttribute("role"),
        listNamed: !!(list && list.getAttribute("aria-label")),
        inputPopup: input && input.getAttribute("aria-haspopup"),
        rowRole: row && row.getAttribute("role"),
        rowId: row && row.id,
        rowgroups: list ? list.querySelectorAll('[role="rowgroup"]').length : 0,
        cellsInRow: row ? row.querySelectorAll('[role="gridcell"]').length : 0,
        optionsLeft: list ? list.querySelectorAll('[role="option"]').length : 0
      };
      /* eslint-enable no-undef */
    });
    if (
      gridShape.listRole === "grid" &&
      gridShape.listNamed &&
      gridShape.inputPopup === "grid" &&
      gridShape.rowRole === "row" &&
      gridShape.rowId === "search-opt-0" &&
      gridShape.rowgroups >= 1 &&
      gridShape.cellsInRow >= 1 &&
      gridShape.optionsLeft === 0
    ) {
      console.log(
        "✅ Search popup uses the APG combobox-with-grid pattern (grid > rowgroup > row > gridcell), no role=option left."
      );
    } else {
      console.log("❌ Search popup ARIA shape is wrong:", gridShape);
      exitCode = 1;
    }

    /* The whole point of the grid pattern: the link and the Add button are
       legitimate focusable content because they sit in separate gridcells,
       not inside an option. Assert the row actually still carries both. */
    const productRowControls = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const rows = Array.from(
        document.querySelectorAll("#globalSearchResultsList .search-result-item")
      );
      const withAdd = rows.filter((r) => r.querySelector(".search-add-btn"));
      if (!withAdd.length) return { rowsWithAdd: 0 };
      const r = withAdd[0];
      const linkCell = r.querySelector('[role="gridcell"] > a.search-item-main');
      const actionCell = r.querySelector('.search-item-action[role="gridcell"]');
      return {
        rowsWithAdd: withAdd.length,
        linkInOwnCell: !!linkCell,
        actionIsCell: !!actionCell,
        addStillThere: !!(actionCell && actionCell.querySelector(".search-add-btn"))
      };
      /* eslint-enable no-undef */
    });
    if (
      productRowControls.rowsWithAdd > 0 &&
      productRowControls.linkInOwnCell &&
      productRowControls.actionIsCell &&
      productRowControls.addStillThere
    ) {
      console.log(
        `✅ ${productRowControls.rowsWithAdd} product row(s) keep the inline link and Add button, in separate gridcells.`
      );
    } else {
      console.log("❌ Product row controls/gridcells wrong:", productRowControls);
      exitCode = 1;
    }

    // Press ArrowDown to select 1st item
    await page.keyboard.press("ArrowDown");
    const opt0State = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const input = document.getElementById("globalSearchInput");
      const opt0 = document.getElementById("search-opt-0");
      return {
        inputDescendant: input ? input.getAttribute("aria-activedescendant") : null,
        opt0Selected:
          opt0 &&
          opt0.classList.contains("is-selected") &&
          opt0.getAttribute("aria-selected") === "true"
      };
      /* eslint-enable no-undef */
    });

    if (opt0State.inputDescendant === "search-opt-0" && opt0State.opt0Selected) {
      console.log(
        "✅ ArrowDown key highlights first option (search-opt-0) and updates aria-activedescendant."
      );
    } else {
      console.log("❌ ArrowDown failed on search-opt-0:", opt0State);
      exitCode = 1;
    }

    // Press ArrowDown again to select 2nd item
    await page.keyboard.press("ArrowDown");
    const opt1State = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const input = document.getElementById("globalSearchInput");
      const opt1 = document.getElementById("search-opt-1");
      return {
        inputDescendant: input ? input.getAttribute("aria-activedescendant") : null,
        opt1Selected:
          opt1 &&
          opt1.classList.contains("is-selected") &&
          opt1.getAttribute("aria-selected") === "true"
      };
      /* eslint-enable no-undef */
    });

    if (opt1State.inputDescendant === "search-opt-1" && opt1State.opt1Selected) {
      console.log(
        "✅ ArrowDown key navigates to second option (search-opt-1) and updates aria-activedescendant."
      );
    } else {
      console.log("❌ ArrowDown failed on search-opt-1:", opt1State);
      exitCode = 1;
    }

    // Press ArrowUp to go back to 1st item
    await page.keyboard.press("ArrowUp");
    const optBackState = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const input = document.getElementById("globalSearchInput");
      const opt0 = document.getElementById("search-opt-0");
      return {
        inputDescendant: input ? input.getAttribute("aria-activedescendant") : null,
        opt0Selected: opt0 && opt0.classList.contains("is-selected")
      };
      /* eslint-enable no-undef */
    });

    if (optBackState.inputDescendant === "search-opt-0" && optBackState.opt0Selected) {
      console.log("✅ ArrowUp key returns to previous option (search-opt-0).");
    } else {
      console.log("❌ ArrowUp failed to return to previous option:", optBackState);
      exitCode = 1;
    }

    // Press Enter to navigate to selected option
    const expectedUrl = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const opt0 = document.getElementById("search-opt-0");
      return opt0 ? opt0.getAttribute("data-url") : null;
      /* eslint-enable no-undef */
    });

    if (expectedUrl) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 5000 }),
        page.keyboard.press("Enter")
      ]);
      const currentUrl = page.url();
      const targetSlug = expectedUrl.split("/").pop().replace(".html", "");
      if (
        currentUrl.includes(expectedUrl) ||
        (currentUrl.includes("shop.html") && currentUrl.includes(targetSlug))
      ) {
        console.log(`✅ Enter key executed selection and navigated to ${currentUrl}.`);
      } else {
        console.log(
          `❌ Enter key navigation mismatch (expected ${expectedUrl} or shop.html#${targetSlug}, got ${currentUrl}).`
        );
        exitCode = 1;
      }
    } else {
      console.log(
        "❌ #search-opt-0 carried no data-url -- there was no selected search result to activate."
      );
      exitCode = 1;
    }

    // 9.9 Strict 100% Monoline Vector SVGs Invariant (Zero Emojis)
    console.log("  -- 9.9 Monoline Vector SVGs Invariant --");
    await page.goto(`${url}/index.html`, { waitUntil: "networkidle2" });
    const emojiCheck = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const modal = document.getElementById("global-search-modal");
      if (!modal) return { found: false, count: 0 };
      const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
      const html = modal.innerHTML;
      return {
        hasEmoji: emojiRegex.test(html),
        svgCount: modal.querySelectorAll("svg.yl-icon").length
      };
      /* eslint-enable no-undef */
    });

    if (!emojiCheck.hasEmoji && emojiCheck.svgCount >= 6) {
      console.log(
        `✅ Strict monoline SVG invariant verified: 0 emojis in modal, ${emojiCheck.svgCount} monoline SVGs rendered.`
      );
    } else {
      console.log("❌ Monoline SVG invariant violation in search modal:", emojiCheck);
      exitCode = 1;
    }

    // 10. Language Switcher UI & In-Place Translation Flow (M4)
    console.log("--- Testing Language Switcher & Localization Flow (M4) ---");
    await page.setViewport({ width: 1200, height: 800 });
    await page.goto(`${url}/index.html`, { waitUntil: "networkidle2" });

    let googleTranslateNetworkCalls = 0;
    page.on("request", (req) => {
      const reqUrl = req.url();
      if (reqUrl.includes("translate.google") || reqUrl.includes("translate.googleapis")) {
        googleTranslateNetworkCalls++;
      }
    });

    // 10.1 Verify language selector injection
    const langWrapExists = await page.$("#langSelectorWrap");
    if (langWrapExists) {
      console.log("✅ #langSelectorWrap injected successfully into nav.");
    } else {
      console.log("❌ #langSelectorWrap missing from header nav.");
      exitCode = 1;
    }

    // 10.2 Verify toggle button ARIA attributes
    const toggleAria = await page.$eval(".lang-toggle", (btn) => ({
      ariaLabel: btn.getAttribute("aria-label"),
      ariaExpanded: btn.getAttribute("aria-expanded"),
      ariaHasPopup: btn.getAttribute("aria-haspopup"),
      ariaControls: btn.getAttribute("aria-controls"),
      currentCode: (btn.querySelector(".lang-current-code") || {}).textContent
    }));

    if (
      toggleAria.ariaLabel === "Select language, current language EN, English" &&
      toggleAria.ariaExpanded === "false" &&
      toggleAria.ariaHasPopup === "listbox" &&
      toggleAria.ariaControls === "langDropdown" &&
      toggleAria.currentCode === "EN"
    ) {
      console.log(
        "✅ .lang-toggle ARIA contract verified (expanded=false, haspopup=listbox, code=EN)."
      );
    } else {
      console.log("❌ .lang-toggle ARIA contract violation:", toggleAria);
      exitCode = 1;
    }

    // 10.3 Open dropdown via click
    await page.click(".lang-toggle");
    await page.waitForSelector(".lang-dropdown.open", { timeout: 3000 });
    const isExpanded = await page.$eval(".lang-toggle", (btn) => btn.getAttribute("aria-expanded"));
    if (isExpanded === "true") {
      console.log(
        "✅ .lang-toggle click opened dropdown (aria-expanded=true, .lang-dropdown.open)."
      );
    } else {
      console.log("❌ .lang-toggle click failed to update aria-expanded to true.");
      exitCode = 1;
    }

    // 10.4 Select Spanish (es)
    await page.click('.lang-option[data-lang="es"]');
    await page.waitForFunction(
      () =>
        /* eslint-disable-next-line no-undef */
        document.documentElement.getAttribute("lang") === "es",
      { timeout: 3000 }
    );

    const esState = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const docLang = document.documentElement.getAttribute("lang");
      const dropdownLabel = document.getElementById("langDropdown")?.getAttribute("aria-label");
      const toggleLabel = document.querySelector(".lang-toggle")?.getAttribute("aria-label");
      const savedLang = localStorage.getItem("yl-lang");
      const currentCode = document.querySelector(".lang-current-code")?.textContent;
      const navLinks = Array.from(document.querySelectorAll(".nav-links a")).map((a) =>
        a.textContent.trim()
      );
      const brandLogo =
        document.querySelector(".brand-word")?.textContent.trim() ||
        document.querySelector(".brand")?.textContent.trim() ||
        "";
      const cookies = document.cookie;
      return {
        docLang,
        dropdownLabel,
        toggleLabel,
        savedLang,
        currentCode,
        navLinks,
        brandLogo,
        cookies
      };
      /* eslint-enable no-undef */
    });

    if (
      esState.docLang === "es" &&
      esState.dropdownLabel === "Seleccionar idioma" &&
      esState.toggleLabel === "Seleccionar idioma, idioma actual ES, Español" &&
      esState.savedLang === "es" &&
      esState.currentCode === "ES" &&
      esState.navLinks.includes("Tienda") &&
      esState.brandLogo.includes("Y'allternative")
    ) {
      console.log(
        "✅ Spanish translation verified in-place: <html lang='es'>, localized switcher ARIA labels, code=ES, 'Tienda' translated, brand preserved."
      );
    } else {
      console.log("❌ Spanish translation state mismatch:", esState);
      exitCode = 1;
    }

    // 10.5 Verify zero googtrans cookies & zero Google Translate network calls
    if (!esState.cookies.includes("googtrans") && googleTranslateNetworkCalls === 0) {
      console.log(
        "✅ Zero Google Translate network calls & zero googtrans cookies verified in browser."
      );
    } else {
      console.log(
        `❌ Privacy invariant violation: googtrans in cookies (${esState.cookies}) or network calls (${googleTranslateNetworkCalls}).`
      );
      exitCode = 1;
    }

    // 10.6 Switch back to English (en)
    await page.click(".lang-toggle");
    await page.waitForSelector(".lang-dropdown.open", { timeout: 3000 });
    await page.click('.lang-option[data-lang="en"]');
    await page.waitForFunction(
      () =>
        /* eslint-disable-next-line no-undef */
        document.documentElement.getAttribute("lang") === "en",
      { timeout: 3000 }
    );

    const enState = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const docLang = document.documentElement.getAttribute("lang");
      const leftoverMarks = document.querySelectorAll(
        "body [lang]:not(.lang-option):not(#mobileLangSelect option)"
      ).length;
      const savedLang = localStorage.getItem("yl-lang");
      const currentCode = document.querySelector(".lang-current-code")?.textContent;
      const navLinks = Array.from(document.querySelectorAll(".nav-links a")).map((a) =>
        a.textContent.trim()
      );
      return { docLang, leftoverMarks, savedLang, currentCode, navLinks };
      /* eslint-enable no-undef */
    });

    if (
      enState.docLang === "en" &&
      enState.leftoverMarks === 0 &&
      enState.savedLang === "en" &&
      enState.currentCode === "EN" &&
      enState.navLinks.includes("Shop")
    ) {
      console.log(
        "✅ English cleanly restored in-place: lang=en, 0 leftover element marks, code=EN, 'Shop' restored."
      );
    } else {
      console.log("❌ English restoration state mismatch:", enState);
      exitCode = 1;
    }

    // 11. Mobile Header & Drawer Preferences (< 480px)
    console.log("--- Testing Mobile Header & Drawer Preferences (< 480px) ---");
    await page.setViewport({ width: 375, height: 667 });
    await page.goto(`${url}/index.html`, { waitUntil: "networkidle2" });

    // 11.1 Verify header controls hidden on < 480px
    const headerHidden = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const langWrap = document.querySelector(".nav-cta .lang-selector-wrap");
      const themeBtn = document.querySelector(".nav-cta .theme-toggle");
      const langDisplay = langWrap ? window.getComputedStyle(langWrap).display : null;
      const themeDisplay = themeBtn ? window.getComputedStyle(themeBtn).display : null;
      return langDisplay === "none" && themeDisplay === "none";
      /* eslint-enable no-undef */
    });
    if (headerHidden) {
      console.log("✅ Language & Theme controls hidden from .nav-cta on 375px mobile viewport.");
    } else {
      console.log("❌ Language & Theme controls still visible in header on mobile.");
      exitCode = 1;
    }

    // 11.2 Open mobile drawer and check preferences controls
    await page.click(".nav-toggle");
    await page.waitForSelector(".nav-links.open", { timeout: 3000 });
    const prefsExist = await page.evaluate(() => {
      /* eslint-disable no-undef */
      const drawerTheme = document.getElementById("mobileThemeToggle");
      const drawerLang = document.getElementById("mobileLangSelect");
      return !!(drawerTheme && drawerLang);
      /* eslint-enable no-undef */
    });
    if (prefsExist) {
      console.log("✅ Mobile preferences (Appearance switch and Language select) found in drawer.");
    } else {
      console.log("❌ Mobile preferences missing from mobile drawer.");
      exitCode = 1;
    }

    // 11.3 Test theme toggling in mobile drawer
    const initialTheme = await page.evaluate(
      /* eslint-disable-next-line no-undef */
      () => document.documentElement.getAttribute("data-theme") || "dark"
    );
    await page.click("#mobileThemeToggle");
    const toggledTheme = await page.evaluate(
      /* eslint-disable-next-line no-undef */
      () => document.documentElement.getAttribute("data-theme")
    );
    if (toggledTheme !== initialTheme) {
      console.log(
        `✅ Mobile theme switch successfully changed theme from ${initialTheme} to ${toggledTheme}.`
      );
    } else {
      console.log("❌ Mobile theme switch failed to toggle theme.");
      exitCode = 1;
    }

    // 11.4 Test language selection in mobile drawer
    await page.select("#mobileLangSelect", "es");
    await page.waitForFunction(
      () =>
        /* eslint-disable-next-line no-undef */
        document.querySelector('[lang="es"]:not(.lang-option):not(#mobileLangSelect option)') !==
        null,
      { timeout: 3000 }
    );
    const mobileEsCheck = await page.evaluate(() => {
      /* eslint-disable no-undef */
      return {
        savedLang: localStorage.getItem("yl-lang"),
        markedCount: document.querySelectorAll(
          '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
        ).length
      };
      /* eslint-enable no-undef */
    });
    if (mobileEsCheck.savedLang === "es" && mobileEsCheck.markedCount > 0) {
      console.log(
        `✅ Mobile drawer language select translated page to Spanish (${mobileEsCheck.markedCount} elements).`
      );
    } else {
      console.log("❌ Mobile drawer language select failed:", mobileEsCheck);
      exitCode = 1;
    }

    // Restore to English & original theme
    await page.select("#mobileLangSelect", "en");
    await page.waitForFunction(
      () =>
        /* eslint-disable-next-line no-undef */
        document.querySelector('[lang="es"]:not(.lang-option):not(#mobileLangSelect option)') ===
        null,
      { timeout: 3000 }
    );
    if (toggledTheme !== initialTheme) {
      await page.click("#mobileThemeToggle");
    }

    /* eslint-disable no-undef -- the evaluate() callbacks below run in the page */

    // 11.5 The drawer's language select is 16px, so iOS Safari does not zoom on focus
    {
      const fontPx = await page.evaluate(() => {
        const sel = document.getElementById("mobileLangSelect");
        return sel ? parseFloat(getComputedStyle(sel).fontSize) : null;
      });
      if (typeof fontPx === "number" && fontPx >= 16) {
        console.log(`✅ Drawer language select is ${fontPx}px at 375px (no iOS focus zoom).`);
      } else {
        console.log(
          `❌ Drawer language select computes to ${fontPx}px at 375px -- iOS Safari zooms under 16px.`
        );
        exitCode = 1;
      }
    }

    // 11.6 The select follows the language actually in effect when a dictionary fails to load
    {
      const failPage = await browser.newPage();
      try {
        await failPage.setViewport({ width: 375, height: 667 });
        await failPage.setBypassServiceWorker(true);
        await failPage.evaluateOnNewDocument(() => {
          try {
            localStorage.removeItem("yl-lang");
          } catch {
            /* ignore */
          }
        });
        await failPage.setRequestInterception(true);
        let esBlocked = 0;
        failPage.on("request", (req) => {
          if (/\/assets\/js\/locales\/es\.js/.test(req.url())) {
            esBlocked++;
            req.abort("internetdisconnected").catch(() => {});
            return;
          }
          req.continue().catch(() => {});
        });
        await failPage.goto(`${url}/index.html`, { waitUntil: "networkidle2" });
        await failPage.click(".nav-toggle");
        await failPage.waitForSelector("#mobileLangSelect", { visible: true, timeout: 3000 });
        await failPage.select("#mobileLangSelect", "es");
        await failPage
          .waitForFunction(() => document.getElementById("mobileLangSelect").value === "en", {
            timeout: 5000
          })
          .catch(() => {});
        const st = await failPage.evaluate(() => ({
          select: document.getElementById("mobileLangSelect").value,
          translator: window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage(),
          esMarked: document.querySelectorAll(
            '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
          ).length
        }));
        if (esBlocked > 0 && st.translator === "en" && st.select === "en" && st.esMarked === 0) {
          console.log(
            "✅ Drawer language select falls back to English when the es dictionary cannot load."
          );
        } else {
          console.log(
            "❌ Drawer language select disagrees with the page after a failed dictionary load:",
            { esBlocked, ...st }
          );
          exitCode = 1;
        }
      } catch (e) {
        console.log("❌ Drawer language fallback check errored:", e.message);
        exitCode = 1;
      } finally {
        await failPage.close();
      }
    }

    // 11.7 The drawer's own labels are translated with the rest of the page
    {
      const esPhrases = JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "assets", "data", "locales", "es.json"), "utf8")
      ).phrases;
      const en = JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "assets", "data", "locales", "en.json"), "utf8")
      ).phrases;
      const wanted = ["nav.more", "nav.preferences", "nav.appearance", "nav.language"];
      const esPage = await browser.newPage();
      try {
        await esPage.setViewport({ width: 375, height: 667 });
        await esPage.evaluateOnNewDocument(() => {
          try {
            localStorage.setItem("yl-lang", "es");
          } catch {
            /* ignore */
          }
        });
        await esPage.goto(`${url}/index.html`, { waitUntil: "networkidle2" });
        await esPage.waitForFunction(
          () =>
            document.querySelector(
              '[lang="es"]:not(.lang-option):not(#mobileLangSelect option)'
            ) !== null,
          {
            timeout: 5000
          }
        );
        await esPage.click(".nav-toggle");
        await esPage.waitForSelector(".nav-mobile-prefs", { visible: true, timeout: 3000 });
        const shown = await esPage.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              ".nav-links .nav-secondary-heading, .nav-links .nav-mobile-pref-label"
            )
          ).map((el) => el.textContent.trim())
        );
        const bad = wanted.filter(
          (k) =>
            !esPhrases[k] || !en[k] || esPhrases[k] === en[k] || shown.indexOf(esPhrases[k]) === -1
        );
        if (shown.length === wanted.length && bad.length === 0) {
          console.log(`✅ Drawer headings and labels render in Spanish: ${shown.join(" / ")}`);
        } else {
          console.log("❌ Drawer labels not translated under es:", { shown, missing: bad });
          exitCode = 1;
        }
      } catch (e) {
        console.log("❌ Drawer label translation check errored:", e.message);
        exitCode = 1;
      } finally {
        await esPage.close();
      }
    }

    // 12. PDP photo lightbox: focused photo viewer (no ritual upsell, no duplicate ids, full-height mobile) and on-page ritual works
    console.log("--- Testing PDP photo lightbox focus & on-page ritual bundle ---");
    {
      const pdp = await browser.newPage();
      try {
        await pdp.setViewport({ width: 1200, height: 900 });
        await pdp.goto(`${url}/products/bug-spray.html`, { waitUntil: "networkidle2" });
        const hasSubjects = await pdp.evaluate(
          () =>
            !!document.getElementById("pdpRitualSection") &&
            !!document.getElementById("pdpGalleryOpen")
        );
        if (!hasSubjects) throw new Error("bug-spray.html has no ritual section or gallery button");
        await pdp.click("#pdpGalleryOpen");
        await pdp.waitForSelector("#imageLightboxModal[open] #lightboxImage", {
          visible: true,
          timeout: 5000
        });
        const lbDesktop = await pdp.evaluate(() => {
          const dialog = document.getElementById("imageLightboxModal");
          const content = dialog.querySelector(".lightbox-content");
          const dlgRect = dialog.getBoundingClientRect();
          const contentRect = content.getBoundingClientRect();
          const seen = {};
          document.querySelectorAll("[id]").forEach((el) => {
            seen[el.id] = (seen[el.id] || 0) + 1;
          });
          return {
            hasRitualWrap: !!document.getElementById("lightboxRitualWrap"),
            hasModalRitual: !!document.getElementById("modalRitualSection"),
            scrollOverflow: dialog.scrollHeight > dialog.clientHeight + 2,
            centerDelta: Math.abs(
              contentRect.left + contentRect.width / 2 - (dlgRect.left + dlgRect.width / 2)
            ),
            totalIds: Object.keys(seen).length,
            dups: Object.keys(seen).filter((k) => seen[k] > 1)
          };
        });
        if (
          !lbDesktop.hasRitualWrap &&
          !lbDesktop.hasModalRitual &&
          !lbDesktop.scrollOverflow &&
          lbDesktop.centerDelta <= 4 &&
          lbDesktop.totalIds > 50 &&
          lbDesktop.dups.length === 0
        ) {
          console.log(
            `✅ Desktop lightbox renders no ritual upsell, centers cleanly, and has zero duplicate ids (${lbDesktop.totalIds} ids checked).`
          );
        } else {
          console.log("❌ Desktop lightbox check failed:", lbDesktop);
          exitCode = 1;
        }

        // Verify mobile viewport (<768px): no 44dvh cap and no vertical modal scrolling
        await pdp.setViewport({ width: 390, height: 844 });
        await new Promise((r) => setTimeout(r, 150));
        const lbMobile = await pdp.evaluate(() => {
          const dialog = document.getElementById("imageLightboxModal");
          const content = dialog.querySelector(".lightbox-content");
          const style = getComputedStyle(content);
          return {
            scrollOverflow: dialog.scrollHeight > dialog.clientHeight + 2,
            contentHeight: Math.round(content.getBoundingClientRect().height),
            maxHeight: style.maxHeight
          };
        });
        if (!lbMobile.scrollOverflow && lbMobile.contentHeight > 844 * 0.5) {
          console.log(
            `✅ Mobile lightbox uses full viewport stage (${lbMobile.contentHeight}px) without vertical scrolling.`
          );
        } else {
          console.log("❌ Mobile lightbox layout check failed:", lbMobile);
          exitCode = 1;
        }

        await pdp.click("#imageLightboxModal .lightbox-close");
        await pdp.waitForFunction(() => !document.querySelector("#imageLightboxModal[open]"));

        const click = await pdp.evaluate(async () => {
          const page = document.getElementById("pdpRitualSection");
          const tiles = page.querySelectorAll(".pdp-ritual-item");
          const tile = Array.from(tiles).find((t) => {
            const cb = t.querySelector(".pdp-ritual-checkbox");
            return cb && !cb.disabled;
          });
          if (!tile) return { missing: true };
          const own = tile.querySelector(".pdp-ritual-checkbox");
          const pid = tile.getAttribute("data-product-id");
          const total = () => page.querySelector(".pdp-ritual-total-price").textContent.trim();
          const before = { own: own.checked, total: total() };
          own.click();
          await new Promise((r) => setTimeout(r, 200));
          return {
            pid,
            before,
            after: { own: own.checked, total: total() }
          };
        });
        if (
          !click.missing &&
          click.before.own === true &&
          click.after.own === false &&
          click.after.total !== click.before.total
        ) {
          console.log(
            `✅ On-page #pdpRitualSection checkbox toggles ${click.pid} (total ${click.before.total} -> ${click.after.total}).`
          );
        } else {
          console.log("❌ On-page PDP ritual checkbox interaction failed:", click);
          exitCode = 1;
        }
      } catch (e) {
        console.log("❌ PDP lightbox check errored:", e.message);
        exitCode = 1;
      } finally {
        await pdp.close();
      }
    }

    // 13. Card rows: flex rows stretch their cards to one height, grids keep equal rows
    console.log("--- Testing card row heights (flex rows stretch, grids stay even) ---");
    {
      const cardPage = await browser.newPage();
      try {
        for (const width of [1200, 375]) {
          await cardPage.setViewport({ width, height: 900 });
          await cardPage.goto(`${url}/events.html`, { waitUntil: "networkidle2" });
          const rows = await cardPage.evaluate(() => {
            const heights = (els) => els.map((c) => Math.round(c.getBoundingClientRect().height));
            /* A fixture first, so the rule is tested whatever events.json
               holds: two cards of very different length in a plain flex row. */
            const row = document.createElement("div");
            row.style.cssText = "display:flex;gap:16px;width:600px";
            row.innerHTML =
              '<article class="card"><div class="card-body"><p>Short.</p></div></article>' +
              '<article class="card"><div class="card-body">' +
              "<p>A much longer card body that wraps over several lines so that its natural height is well past the short one.</p>".repeat(
                3
              ) +
              "</div></article>";
            document.querySelector("main").appendChild(row);
            const fixture = heights(Array.from(row.children));
            row.remove();
            const carousel = document.querySelector(".events-carousel-inner");
            const slides = carousel ? Array.from(carousel.querySelectorAll(":scope > .card")) : [];
            return { fixture, carousel: heights(slides) };
          });
          const even = (hs) => hs.length >= 2 && Math.max(...hs) - Math.min(...hs) <= 1;
          const carouselCheck = width > 768 ? even(rows.carousel) : rows.carousel.length >= 2;
          if (even(rows.fixture) && carouselCheck) {
            console.log(
              `✅ ${width}px: flex-row cards share one height (fixture ${rows.fixture.join("/")}, past-events carousel ${rows.carousel.join("/")}).`
            );
          } else {
            console.log(
              `❌ ${width}px: cards in a flex row are not stretched to one height:`,
              rows
            );
            exitCode = 1;
          }
        }
        await cardPage.setViewport({ width: 1200, height: 900 });
        await cardPage.goto(`${url}/shop.html`, { waitUntil: "networkidle2" });
        const grid = await cardPage.evaluate(() => {
          const byRow = {};
          document.querySelectorAll("#shopGrid > .card").forEach((c) => {
            const r = c.getBoundingClientRect();
            if (!r.height) return;
            const key = Math.round(r.top + scrollY);
            (byRow[key] = byRow[key] || []).push(Math.round(r.height));
          });
          return Object.keys(byRow).map((k) => byRow[k]);
        });
        const fullRows = grid.filter((hs) => hs.length >= 2);
        const uneven = fullRows.filter((hs) => Math.max(...hs) - Math.min(...hs) > 1);
        if (fullRows.length >= 2 && uneven.length === 0) {
          console.log(`✅ shop.html grid: ${fullRows.length} rows, every row one height.`);
        } else {
          console.log("❌ shop.html grid rows are uneven or missing:", grid);
          exitCode = 1;
        }
      } catch (e) {
        console.log("❌ Card row check errored:", e.message);
        exitCode = 1;
      } finally {
        await cardPage.close();
      }
    }

    // 14. Shop search: Enter filters in place instead of reloading the page
    console.log("--- Testing shop search Enter key (no reload) ---");
    {
      const searchPage = await browser.newPage();
      try {
        await searchPage.setViewport({ width: 1200, height: 900 });
        await searchPage.goto(`${url}/shop.html`, { waitUntil: "networkidle2" });
        await searchPage.waitForSelector("#shopSearchForm #shopSearch", { timeout: 5000 });
        const before = await searchPage.evaluate(() => {
          window.__ylNoReload = "still-here";
          return document.querySelectorAll("#shopGrid > .card").length;
        });
        /* A reload is a new DOCUMENT request for the main frame. The shop
           also rewrites its own URL with history.replaceState() as filters
           change, so a URL or framenavigated check would cry wolf; a
           document request (or the marker vanishing) cannot. */
        let documentRequests = 0;
        searchPage.on("request", (req) => {
          if (req.isNavigationRequest() && req.frame() === searchPage.mainFrame()) {
            documentRequests++;
          }
        });
        await searchPage.click("#shopSearch");
        await searchPage.keyboard.type("salve");
        await searchPage.keyboard.press("Enter");
        await new Promise((r) => setTimeout(r, 1000));
        const after = await searchPage.evaluate(() => ({
          marker: window.__ylNoReload,
          value: document.getElementById("shopSearch").value,
          cards: document.querySelectorAll("#shopGrid > .card").length
        }));
        if (
          documentRequests === 0 &&
          after.marker === "still-here" &&
          after.value === "salve" &&
          before > 0 &&
          after.cards > 0 &&
          after.cards < before
        ) {
          console.log(
            `✅ Enter in shop search filtered in place (${before} -> ${after.cards} cards, no reload).`
          );
        } else {
          console.log("❌ Enter in shop search reloaded or did not filter:", {
            documentRequests,
            before,
            ...after
          });
          exitCode = 1;
        }
      } catch (e) {
        console.log("❌ Shop search Enter check errored:", e.message);
        exitCode = 1;
      } finally {
        await searchPage.close();
      }
    }

    // 15. Mobile events carousel: hit-target spacing, arrow clearance, and natural slide height
    console.log(
      "--- Testing mobile events carousel geometry (390x844 and 360x640 on events.html) ---"
    );
    {
      const carouselPage = await browser.newPage();
      try {
        for (const vp of [
          { width: 390, height: 844 },
          { width: 360, height: 640 }
        ]) {
          await carouselPage.setViewport(vp);
          await carouselPage.goto(`${url}/events.html`, { waitUntil: "networkidle2" });
          await carouselPage.waitForSelector(".events-carousel .carousel-dot", { timeout: 5000 });
          await carouselPage.evaluate(() => document.fonts.ready);
          const metrics = await carouselPage.evaluate(() => {
            const carousel = document.querySelector(".events-carousel");
            const inner = document.querySelector(".events-carousel-inner");
            const slides = Array.from(
              document.querySelectorAll(".events-carousel-inner > .event-card")
            );
            const dots = Array.from(document.querySelectorAll(".events-carousel .carousel-dot"));
            const pause = document.querySelector(".events-carousel .carousel-pause");
            const prev = document.querySelector(".events-carousel .carousel-prev");
            const next = document.querySelector(".events-carousel .carousel-next");
            if (
              !carousel ||
              !inner ||
              slides.length < 2 ||
              dots.length < 2 ||
              !pause ||
              !prev ||
              !next
            ) {
              return { missing: true };
            }

            // Ensure controls are centered in the viewport before elementFromPoint probing.
            carousel.scrollIntoView({ behavior: "instant", block: "center" });

            const trackHeight = Math.round(inner.getBoundingClientRect().height * 10) / 10;
            const slide1 = slides[0];
            const slide1Height = Math.round(slide1.getBoundingClientRect().height * 10) / 10;

            const cardBody = slide1.querySelector(".card-body");
            const bodyStyle = getComputedStyle(cardBody);
            const bodyRect = cardBody.getBoundingClientRect();
            const contentLeft = bodyRect.left + parseFloat(bodyStyle.paddingLeft);
            const contentRight = bodyRect.right - parseFloat(bodyStyle.paddingRight);
            const prevRect = prev.getBoundingClientRect();
            const nextRect = next.getBoundingClientRect();
            const leftClearance = Math.round((contentLeft - prevRect.right) * 10) / 10;
            const rightClearance = Math.round((nextRect.left - contentRight) * 10) / 10;

            const dotsRow = document.querySelector(".events-carousel .carousel-dots");
            dotsRow.scrollIntoView({ behavior: "instant", block: "center" });

            const targets = [
              ...dots.map((el, i) => ({ label: `dot-${i + 1}`, el })),
              { label: "pause", el: pause }
            ];
            const hitMismatches = [];
            for (const { label, el } of targets) {
              const r = el.getBoundingClientRect();
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              // Probe center and outer bounds of the 44x44px hit box.
              const halfW = Math.max(r.width / 2, 22) - 1;
              const halfH = Math.max(r.height / 2, 22) - 1;
              const points = [
                ["center", cx, cy],
                ["left", cx - halfW, cy],
                ["right", cx + halfW, cy],
                ["top", cx, cy - halfH],
                ["bottom", cx, cy + halfH]
              ];
              for (const [ptName, x, y] of points) {
                const hit = document.elementFromPoint(x, y);
                if (!hit || (hit !== el && !el.contains(hit))) {
                  hitMismatches.push({
                    target: label,
                    point: ptName,
                    x: Math.round(x * 10) / 10,
                    y: Math.round(y * 10) / 10,
                    hitClass: hit ? hit.className || hit.tagName : "null"
                  });
                }
              }
            }

            const pauseRect = pause.getBoundingClientRect();
            return {
              missing: false,
              trackHeight,
              slide1Height,
              leftClearance,
              rightClearance,
              pauseWidth: Math.round(pauseRect.width * 10) / 10,
              pauseHeight: Math.round(pauseRect.height * 10) / 10,
              hitMismatches
            };
          });

          const maxSlide1Height = vp.width >= 390 ? 360 : 420;
          if (
            !metrics.missing &&
            metrics.hitMismatches.length === 0 &&
            metrics.pauseWidth >= 44 &&
            metrics.pauseHeight >= 44 &&
            metrics.leftClearance >= 8 &&
            metrics.rightClearance >= 8 &&
            metrics.slide1Height > 0 &&
            metrics.slide1Height < maxSlide1Height &&
            metrics.slide1Height < metrics.trackHeight - 50
          ) {
            console.log(
              `✅ ${vp.width}x${vp.height} events carousel: 0 hit-target overlaps, pause ${metrics.pauseWidth}x${metrics.pauseHeight}px, arrow clearance ${metrics.leftClearance}/${metrics.rightClearance}px, Slide 1 height ${metrics.slide1Height}px (track ${metrics.trackHeight}px).`
            );
          } else {
            console.log(
              `❌ ${vp.width}x${vp.height} events carousel geometry check failed:`,
              metrics
            );
            exitCode = 1;
          }
        }
      } catch (e) {
        console.log("❌ Mobile events carousel geometry check errored:", e.message);
        exitCode = 1;
      } finally {
        await carouselPage.close();
      }
    }

    /* eslint-enable no-undef */
  } catch (e) {
    console.error("❌ Unexpected error in Puppeteer tests:", e);
    exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (localServer) {
      await new Promise((resolve) => localServer.close(resolve));
      console.log("Closed local static server.");
    }
    process.exit(exitCode);
  }
})();

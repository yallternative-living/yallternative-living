/**
 * @fileoverview The medical-query router, driven in a real browser.
 *
 * A shopper types "psoriasis" into a shop that sells body butter. The legal
 * brief of 2026-09-04 (section 7(c)) says what has to happen: recognise the
 * word, match on NOTHING, and answer with a fixed note saying we make comfort
 * products and not medicines, above a link to a cosmetically-named shelf. This
 * suite is that requirement, asserted against the shipped pages rather than
 * against the functions -- because every part of the requirement is about what
 * a reader (and a regulator, and a crawler) can actually SEE.
 *
 * What it holds:
 *
 *   1. "psoriasis"           note visible, dry-skin shelf, ZERO product tiles,
 *                            and NOT the ordinary "No Apothecary Items Found"
 *                            panel -- that panel answers a search that failed,
 *                            and this search was answered.
 *   2. "wound salve"         note visible AND the salves still listed, exactly
 *                            as a search for "salve" alone lists them. Only the
 *                            medical token is taken out of the matching.
 *   3. "cure for itchy skin" note visible, and the same products "itchy skin"
 *                            finds on its own.
 *   4. "itchy skin"          NO note. Lay symptom vocabulary is not medical
 *                            vocabulary, and treating it as such would put a
 *                            disclaimer on half the shop's real traffic.
 *   5. the note is inline    Not inside anything hidden, collapsed, closed or
 *                            aria-hidden, at any depth. FTC's Health Products
 *                            Compliance Guidance calls hyperlinked disclosures
 *                            avoidable, and 16 CFR 465.1(c)(4) says a
 *                            disclosure the reader must click or hover to see
 *                            is not clear and conspicuous.
 *   6. noindex               present for a medical query and absent otherwise,
 *                            so the rendered results view never gets filed
 *                            under the word.
 *   7. nothing PRESENTS the  no disease word in the page text, in a popular
 *      words                 chip, or in the modal's suggestion UI. This is
 *                            the constraint the brief calls the single most
 *                            important one: recognising a condition is lawful,
 *                            presenting a list of them is MHRA Appendix 9.
 *   8. the modal too         the global search dialog is a search surface as
 *                            much as the shop grid is.
 *
 * Run: node scripts/medical-query-router.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const ES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;

/* Words that may legitimately appear in the shop's own rendered copy, with the
   reason. Everything else on the router's list must appear nowhere: this is a
   subset check, not an equality one, so the day the owner renames "Y'all Heal
   Now" (which the 2026-09-01 review recommends) this suite gets quieter rather
   than red. */
const RENDERED_WORD_ALLOWLIST = {
  heal: "the \"Y'all Heal Now\" product name -- the owner's decision, flagged in the review",
  diagnose: 'the footer disclaimer ("not intended to diagnose, treat, cure, or prevent")',
  treat: "the same footer disclaimer, and the router note itself",
  cure: "the same footer disclaimer, and the router note itself",
  medicine: 'the router note ("we make comfort products, not medicines")',
  medicines: "the router note",
  /* Added 2026-09-04 with the pest words. Both are the OWNER'S copy, not the
     build's, and this suite has no business rewriting either: "mosquitoes" is
     the bug spray's blurb ("Tell the mosquitoes to buzz off, naturally") and
     the gift-set blurb that quotes it, and "bites" is a republished Etsy
     review ("No bites!!"). Brief 7(g) puts a repellency word on surfaces 1, 2
     and 3 -- surface 1 is her prose, and 7(e) already has the republished
     reviews as an open decision for her. What the router can do is stop the
     SITE wiring the word to a jar, which is what this suite tests; what it
     cannot do is edit her listing. Flagged, not fixed, and the day either one
     is reworded this entry stops matching and the suite gets quieter. */
  mosquitoes: "the bug spray's own blurb -- the owner's copy, flagged in the 2026-09-01 review",
  bites: 'a republished Etsy review ("No bites!!") -- brief 7(e) is the open decision on those'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const failures = [];

function ok(msg) {
  passed++;
  console.log("  ✓ " + msg);
}

function bad(msg, detail) {
  failed++;
  failures.push(msg + (detail ? " -- " + detail : ""));
  console.error("  ✗ FAIL: " + msg + (detail ? "\n      " + detail : ""));
}

function check(cond, msg, detail) {
  if (cond) ok(msg);
  else bad(msg, detail);
}

(async () => {
  console.log("=".repeat(80));
  console.log("MEDICAL-QUERY ROUTER (legal brief 2026-09-04, section 7(c))");
  console.log("=".repeat(80) + "\n");

  let serverInstance = null;
  let browser = null;

  try {
    const server = await startStaticServer({ root: ROOT });
    serverInstance = server;
    const baseUrl = "http://127.0.0.1:" + server.address().port;
    console.log("Test server on " + baseUrl + "\n");

    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle2" });

    const eagerIndexLoaded = await page.evaluate(() => Boolean(window.YL_SEARCH_INDEX));
    check(
      !eagerIndexLoaded,
      "shop.html does not eagerly load window.YL_SEARCH_INDEX on initial page load"
    );

    /* ------------------------------------------------------------------
       Drive the shop grid.
       ------------------------------------------------------------------ */
    async function search(text) {
      await page.evaluate((t) => {
        const input = document.getElementById("shopSearch");
        input.value = t;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, text);
      /* The shop search debounces at 150ms. */
      await sleep(400);
      return page.evaluate(() => {
        const note = document.getElementById("shopMedicalNote");
        const grid = document.getElementById("shopGrid");
        const link = note ? note.querySelector("a") : null;
        const cards = Array.from(grid.querySelectorAll("article.card"));
        const social = document.querySelectorAll(
          "#shopSocialFeed, #homeSocialFeed, .ugc-card, .ugc-section, #siteReviewsList"
        );
        const prev = Array.from(social).map((el) => el.style.display);
        social.forEach((el) => {
          el.style.display = "none";
        });
        const text = document.body.innerText.toLowerCase();
        social.forEach((el, i) => {
          el.style.display = prev[i];
        });
        return {
          noteExists: !!note,
          noteVisible: !!note && !note.hidden && !!note.offsetParent,
          noteText: note ? note.innerText.trim() : "",
          linkHref: link ? link.getAttribute("href") : null,
          linkText: link ? link.textContent.trim() : null,
          cardIds: cards.map((c) => c.getAttribute("data-id")),
          hasEmptyStatePanel: !!grid.querySelector(".yl-no-results"),
          countText: (document.getElementById("shopCount") || {}).textContent || "",
          robots: Array.from(document.head.querySelectorAll('meta[name="robots"]')).map(
            (m) => m.getAttribute("content") || ""
          ),
          bodyText: text
        };
      });
    }

    const LEDE =
      "We make comfort products, not medicines — nothing here is meant to diagnose, treat, cure or prevent anything.";
    const INVITE = "If you're looking for something kind to dry, rough skin, start here.";
    const OUTDOOR_INVITE =
      "If you're looking for something kind to porch nights and trail days, start here.";

    // --- 1. "psoriasis": recognised, answered, and matched against nothing ---
    console.log('\n[1] "psoriasis" -- a named disease, alone');
    const psoriasis = await search("psoriasis");
    const terms = await page.evaluate(() =>
      window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.medicalQueryTerms)
        ? window.YL_SEARCH_INDEX.medicalQueryTerms
        : []
    );
    check(
      terms.length >= 30,
      "the shipped index loads on demand and carries the router's word list (" +
        terms.length +
        " words)"
    );
    check(psoriasis.noteVisible, "the note is visible");
    check(
      psoriasis.noteText.indexOf(LEDE) === 0,
      "it opens with the fixed non-claim wording, verbatim",
      JSON.stringify(psoriasis.noteText)
    );
    check(
      psoriasis.noteText.indexOf(INVITE) !== -1,
      "and ends with the invitation to a cosmetically-named shelf",
      JSON.stringify(psoriasis.noteText)
    );
    check(
      /shop\.html\?concern=dry-skin$/.test(psoriasis.linkHref || ""),
      "the link points at the Dry, Rough Skin concern",
      String(psoriasis.linkHref)
    );
    check(
      psoriasis.linkText === "start here",
      "the link text is three cosmetic words, not a condition name",
      String(psoriasis.linkText)
    );
    check(
      !/psoriasis|eczema|dermatitis/.test(psoriasis.linkHref || ""),
      "and the URL carries no condition name either"
    );
    check(psoriasis.cardIds.length === 0, "zero product tiles", psoriasis.cardIds.join(", "));
    check(
      !psoriasis.hasEmptyStatePanel,
      'and NOT the bare "No Apothecary Items Found" panel -- the search was answered'
    );
    check(
      psoriasis.countText.indexOf("psoriasis") === -1,
      "the result count line does not quote the word back",
      JSON.stringify(psoriasis.countText)
    );
    check(
      psoriasis.robots.some((c) => c.indexOf("noindex") !== -1),
      "a robots noindex meta is present for the medical query",
      JSON.stringify(psoriasis.robots)
    );
    check(
      psoriasis.bodyText.indexOf("psoriasis") === -1,
      "and the word appears nowhere in the rendered page text"
    );

    /* The note must be reachable without any action: no ancestor hidden,
       collapsed, closed or aria-hidden. */
    const enclosure = await page.evaluate(() => {
      const note = document.getElementById("shopMedicalNote");
      if (!note) return { found: false };
      const problems = [];
      let el = note;
      while (el && el !== document.documentElement) {
        const cs = window.getComputedStyle(el);
        const name = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "");
        if (el.hasAttribute("hidden")) problems.push(name + " [hidden]");
        if (el.getAttribute("aria-hidden") === "true") problems.push(name + " [aria-hidden]");
        if (cs.display === "none") problems.push(name + " display:none");
        if (cs.visibility === "hidden" || cs.visibility === "collapse") {
          problems.push(name + " visibility:" + cs.visibility);
        }
        if (Number(cs.opacity) === 0) problems.push(name + " opacity:0");
        if (el.tagName === "DETAILS" && !el.open) problems.push(name + " closed <details>");
        if (el.tagName === "DIALOG" && !el.open) problems.push(name + " closed <dialog>");
        el = el.parentElement;
      }
      const rect = note.getBoundingClientRect();
      const grid = document.getElementById("shopGrid");
      return {
        found: true,
        problems: problems,
        height: rect.height,
        aboveResults: rect.top <= grid.getBoundingClientRect().top,
        insideSummary: !!note.closest("summary"),
        insideTooltip: !!note.closest('[role="tooltip"]')
      };
    });
    check(
      enclosure.found && !enclosure.problems.length,
      "no ancestor hides or collapses the note",
      (enclosure.problems || []).join(", ")
    );
    check(enclosure.height > 0, "the note has real height on screen (" + enclosure.height + "px)");
    check(enclosure.aboveResults, "and sits ABOVE the results, not below them");
    check(
      !enclosure.insideSummary && !enclosure.insideTooltip,
      "it is not inside a <summary> or a tooltip"
    );

    // --- 2. "wound salve": the ordinary word still works ---
    console.log('\n[2] "wound salve" -- a medical word beside an ordinary one');
    const salveOnly = await search("salve");
    check(!salveOnly.noteVisible, '"salve" alone shows no note');
    check(
      salveOnly.cardIds.length > 0,
      '"salve" finds products (' + salveOnly.cardIds.length + ")"
    );

    const woundSalve = await search("wound salve");
    check(woundSalve.noteVisible, "the note is visible");
    check(
      JSON.stringify(woundSalve.cardIds) === JSON.stringify(salveOnly.cardIds),
      'and the salves are still listed -- exactly what "salve" alone lists',
      JSON.stringify(woundSalve.cardIds) + " vs " + JSON.stringify(salveOnly.cardIds)
    );
    check(
      woundSalve.cardIds.some((id) => /salve|balm/.test(id || "")),
      "including the salves themselves",
      woundSalve.cardIds.join(", ")
    );
    check(/\bwound\b/.test(woundSalve.bodyText) === false, '"wound" is rendered nowhere');

    // --- 3. "cure for itchy skin": a statutory verb around lay vocabulary ---
    console.log('\n[3] "cure for itchy skin" -- a drug verb around lay vocabulary');
    const itchyOnly = await search("itchy skin");
    check(!itchyOnly.noteVisible, '"itchy skin" alone shows NO note -- it is lay vocabulary');
    check(
      !itchyOnly.robots.some((c) => c.indexOf("noindex") !== -1),
      "and leaves the page indexable",
      JSON.stringify(itchyOnly.robots)
    );
    check(
      itchyOnly.cardIds.length >= 10,
      '"itchy skin" finds the shop\'s comfort products (' + itchyOnly.cardIds.length + ")"
    );

    const cureItchy = await search("cure for itchy skin");
    check(cureItchy.noteVisible, "the note is visible");
    check(
      JSON.stringify(cureItchy.cardIds) === JSON.stringify(itchyOnly.cardIds),
      "and the same " + itchyOnly.cardIds.length + ' products are found as for "itchy skin"',
      JSON.stringify(cureItchy.cardIds)
    );
    check(
      cureItchy.countText.indexOf("cure") === -1,
      "the count line does not quote the query back",
      JSON.stringify(cureItchy.countText)
    );

    // --- 3b. "mosquito bites": a pesticidal query, both words routed ---
    console.log('\n[3b] "mosquito bites" -- FIFRA, not the FD&C Act');
    const mosquitoBites = await search("mosquito bites");
    check(mosquitoBites.noteVisible, "the note is visible");
    check(
      mosquitoBites.noteText.indexOf(LEDE) === 0,
      "with the same fixed wording as a disease query -- the note is product-independent",
      JSON.stringify(mosquitoBites.noteText)
    );
    check(
      mosquitoBites.noteText.indexOf(OUTDOOR_INVITE) !== -1,
      "and the outdoor-defense invitation, which names a porch and a trail, not a pest",
      JSON.stringify(mosquitoBites.noteText)
    );
    check(
      /shop\.html\?concern=outdoor-defense$/.test(mosquitoBites.linkHref || ""),
      "the link points at the cosmetically-named outdoor shelf",
      String(mosquitoBites.linkHref)
    );
    check(
      mosquitoBites.cardIds.length === 0,
      "zero product tiles -- both words were routed, so nothing ordinary was typed",
      mosquitoBites.cardIds.join(", ")
    );
    check(
      !mosquitoBites.hasEmptyStatePanel,
      "and not the empty-state panel: the search was answered, not failed"
    );
    check(
      mosquitoBites.countText.indexOf("mosquito") === -1,
      "the count line does not quote the pest back",
      JSON.stringify(mosquitoBites.countText)
    );
    check(
      mosquitoBites.robots.some((c) => c.indexOf("noindex") !== -1),
      "and the view is noindexed like any other routed query",
      JSON.stringify(mosquitoBites.robots)
    );

    /* The lay half of the same rule: "bug spray" is the shop's own product
       form, it names no pest, and it must still find the bug spray. */
    const bugSpray = await search("bug spray");
    check(!bugSpray.noteVisible, '"bug spray" alone shows no note -- it names no pest');
    check(
      bugSpray.cardIds.includes("bug-spray"),
      '"bug spray" still finds the bug spray (' + bugSpray.cardIds.length + " tiles)",
      bugSpray.cardIds.join(", ")
    );

    // --- 4. nothing PRESENTS the words ---
    console.log("\n[4] recognised, never presented");
    await search("");
    const rendered = await page.evaluate((list) => {
      const social = document.querySelectorAll(
        "#shopSocialFeed, #homeSocialFeed, .ugc-card, .ugc-section, #siteReviewsList"
      );
      const prev = Array.from(social).map((el) => el.style.display);
      social.forEach((el) => {
        el.style.display = "none";
      });
      const text = document.body.innerText.toLowerCase();
      social.forEach((el, i) => {
        el.style.display = prev[i];
      });
      return list.filter((word) => {
        const pattern = word.replace(/[-]/g, "[- ]").replace(/[^a-z0-9[\]\- ]/g, "");
        return new RegExp("\\b" + pattern + "\\b").test(text);
      });
    }, terms);
    const unexpected = rendered.filter((w) => !Object.hasOwn(RENDERED_WORD_ALLOWLIST, w));
    check(
      unexpected.length === 0,
      "no router word is rendered on the shop page except the documented ones",
      "unexpected: " + unexpected.join(", ") + " | allowed and present: " + rendered.join(", ")
    );
    [
      "eczema",
      "psoriasis",
      "dermatitis",
      "rosacea",
      "acne",
      "insomnia",
      "arthritis",
      "infection",
      "repellent",
      /* The pest words the shop's own copy does NOT say. "mosquitoes" and
         "bites" are in the allowlist above because her blurb and a republished
         review say them; "tick" and "ticks" appear nowhere rendered, and must
         not start. */
      "tick",
      "ticks"
    ].forEach((disease) => {
      check(
        rendered.indexOf(disease) === -1,
        "no named condition on the page: " + JSON.stringify(disease)
      );
    });

    /* ------------------------------------------------------------------
       5. The global search dialog is a search surface too.
       ------------------------------------------------------------------ */
    console.log("\n[5] the global search modal");
    await page.evaluate(() => {
      const trigger =
        document.getElementById("globalSearchTrigger") ||
        document.querySelector("[data-action='open-global-search']");
      if (trigger) trigger.click();
    });
    await sleep(400);

    const chipQueries = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".search-chip")).map(
        (c) => (c.getAttribute("data-search-query") || "") + " " + c.textContent
      )
    );
    check(chipQueries.length > 0, "the popular-search chips render (" + chipQueries.length + ")");
    const chipHit = chipQueries.filter((chip) =>
      terms.some((t) => chip.toLowerCase().indexOf(t) !== -1)
    );
    check(
      chipHit.length === 0,
      "and no chip offers a medical word as a search",
      chipHit.join(" | ")
    );

    async function modalSearch(text) {
      await page.evaluate((t) => {
        const input = document.getElementById("globalSearchInput");
        input.value = t;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, text);
      await sleep(600);
      return page.evaluate(() => {
        const note = document.getElementById("globalSearchMedicalNote");
        const list = document.getElementById("globalSearchResultsList");
        const chips = document.getElementById("globalSearchChipsSection");
        return {
          noteVisible: !!note && !note.hidden && !!note.offsetParent,
          noteText: note ? note.innerText.trim() : "",
          noteBeforeResults: !!note && !!(note.compareDocumentPosition(list) & 4),
          rows: list.querySelectorAll(".search-result-item").length,
          hasEmptyPanel: !!list.querySelector(".search-empty-state"),
          countText: (document.getElementById("globalSearchResultCount") || {}).textContent || "",
          chipsText: chips ? chips.innerText.toLowerCase() : "",
          bodyText: document.body.innerText.toLowerCase()
        };
      });
    }

    const modalPsoriasis = await modalSearch("psoriasis");
    check(modalPsoriasis.noteVisible, "the note is visible in the modal");
    check(modalPsoriasis.noteBeforeResults, "and is rendered above the results list");
    check(modalPsoriasis.rows === 0, "zero result rows", String(modalPsoriasis.rows));
    check(
      !modalPsoriasis.hasEmptyPanel,
      "and not the zero-result panel, which would name the query in a heading"
    );
    check(
      modalPsoriasis.countText.indexOf("psoriasis") === -1 &&
        modalPsoriasis.bodyText.indexOf("psoriasis") === -1,
      "the word reaches no rendered string",
      JSON.stringify(modalPsoriasis.countText)
    );

    const modalWound = await modalSearch("wound salve");
    check(modalWound.noteVisible, '"wound salve" keeps the note in the modal');
    check(
      modalWound.rows > 0,
      "and still returns the salves (" + modalWound.rows + " rows)",
      String(modalWound.rows)
    );

    const modalItchy = await modalSearch("itchy skin");
    check(!modalItchy.noteVisible, '"itchy skin" shows no note in the modal either');
    check(modalItchy.rows > 0, "and returns products (" + modalItchy.rows + " rows)");

    await modalSearch("");
    const suggestionHit = await page.evaluate((list) => {
      const chips = document.getElementById("globalSearchChipsSection");
      const text = chips ? chips.innerText.toLowerCase() : "";
      const queries = Array.from(document.querySelectorAll("[data-search-query]"))
        .map((el) => (el.getAttribute("data-search-query") || "").toLowerCase())
        .join(" ");
      return list.filter((t) => text.indexOf(t) !== -1 || queries.indexOf(t) !== -1);
    }, terms);
    check(
      suggestionHit.length === 0,
      "the modal's suggestion UI offers no medical word",
      suggestionHit.join(", ")
    );

    /* ------------------------------------------------------------------
       6. Mobile viewport (390x844) medical-query routing (EN & ?lang=es)
       ------------------------------------------------------------------ */
    console.log("\n[6] mobile viewport (390x844) medical-query routing (EN & ?lang=es)");
    {
      const mobilePage = await browser.newPage();
      mobilePage.on("pageerror", (err) => pageErrors.push("[mobile] " + err.message));
      await applyPuppeteerMobileViewport(mobilePage, "iphone");

      await mobilePage.goto(baseUrl + "/shop.html", { waitUntil: "networkidle2" });
      const mobileSearch = async (text, expectCards) => {
        await mobilePage.evaluate((t) => {
          const input = document.getElementById("shopSearch");
          input.value = t;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, text);
        await mobilePage.waitForFunction(
          (mode) => {
            const terms =
              window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.medicalQueryTerms)
                ? window.YL_SEARCH_INDEX.medicalQueryTerms
                : [];
            const note = document.getElementById("shopMedicalNote");
            const grid = document.getElementById("shopGrid");
            if (!terms.length || !note || note.hidden || !note.offsetParent || !grid) return false;
            const count = grid.querySelectorAll("article.card").length;
            if (mode === "none") return count === 0;
            if (mode === "some") return count > 0;
            return true;
          },
          { timeout: 5000 },
          expectCards || "any"
        );
        return mobilePage.evaluate(() => {
          const note = document.getElementById("shopMedicalNote");
          const grid = document.getElementById("shopGrid");
          const link = note ? note.querySelector("a") : null;
          const cards = Array.from(grid.querySelectorAll("article.card"));
          const rect = note ? note.getBoundingClientRect() : null;
          const linkRect = link ? link.getBoundingClientRect() : null;
          return {
            noteVisible: !!note && !note.hidden && !!note.offsetParent,
            noteText: note ? note.innerText.trim() : "",
            noteAboveResults: !!rect && rect.top <= grid.getBoundingClientRect().top,
            linkWithinViewport:
              !!linkRect && linkRect.left >= -1 && linkRect.right <= window.innerWidth + 1,
            cardCount: cards.length,
            robots: Array.from(document.head.querySelectorAll('meta[name="robots"]')).map(
              (m) => m.getAttribute("content") || ""
            ),
            bodyText: document.body.innerText.toLowerCase()
          };
        });
      };

      const mPsoriasis = await mobileSearch("psoriasis", "none");
      const mOverflow1 = await measureHorizontalOverflow(mobilePage);
      const mTouch1 = await inspectTouchControls(
        mobilePage,
        ["#shopSearch", "#globalSearchTrigger"],
        { minHeight: 36, minWidth: 36 }
      );
      check(
        mPsoriasis.noteVisible &&
          mPsoriasis.noteAboveResults &&
          mPsoriasis.linkWithinViewport &&
          mPsoriasis.cardCount === 0 &&
          mPsoriasis.robots.some((c) => c.includes("noindex")) &&
          !mPsoriasis.bodyText.includes("psoriasis"),
        "[mobile 390x844] 'psoriasis' shows inline #shopMedicalNote above results with 0 cards, noindex, and no condition echo",
        JSON.stringify(mPsoriasis)
      );
      check(
        !mOverflow1.hasOverflow && mTouch1.ok,
        "[mobile 390x844] medical-query note has zero horizontal overflow and valid touch controls",
        JSON.stringify({ mOverflow1, mTouch1 })
      );

      const mWound = await mobileSearch("wound salve", "some");
      const mOverflow2 = await measureHorizontalOverflow(mobilePage);
      check(
        mWound.noteVisible && mWound.cardCount > 0 && !mOverflow2.hasOverflow,
        "[mobile 390x844] 'wound salve' shows #shopMedicalNote, lists salves, and has zero horizontal overflow",
        JSON.stringify({ mWound, mOverflow2 })
      );

      // Mobile global search modal
      await mobilePage.click("#globalSearchTrigger");
      await mobilePage.waitForSelector("#global-search-modal[open]", {
        visible: true,
        timeout: 5000
      });
      await mobilePage.evaluate(() => {
        const input = document.getElementById("globalSearchInput");
        input.value = "psoriasis";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await mobilePage.waitForFunction(
        () => {
          const terms =
            window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.medicalQueryTerms)
              ? window.YL_SEARCH_INDEX.medicalQueryTerms
              : [];
          const note = document.getElementById("globalSearchMedicalNote");
          return terms.length > 0 && !!note && !note.hidden && !!note.offsetParent;
        },
        { timeout: 5000 }
      );
      const mModal = await mobilePage.evaluate(() => {
        const note = document.getElementById("globalSearchMedicalNote");
        const list = document.getElementById("globalSearchResultsList");
        return {
          noteVisible: !!note && !note.hidden && !!note.offsetParent,
          noteBeforeResults: !!note && !!(note.compareDocumentPosition(list) & 4),
          rows: list ? list.querySelectorAll(".search-result-item").length : -1,
          bodyText: document.body.innerText.toLowerCase()
        };
      });
      const mModalOverflow = await measureHorizontalOverflow(mobilePage);
      const mModalTouch = await inspectTouchControls(mobilePage, ["#globalSearchInput"], {
        minHeight: 36,
        minWidth: 44
      });
      check(
        mModal.noteVisible &&
          mModal.noteBeforeResults &&
          mModal.rows === 0 &&
          !mModal.bodyText.includes("psoriasis") &&
          !mModalOverflow.hasOverflow &&
          mModalTouch.ok,
        "[mobile 390x844] global search modal shows #globalSearchMedicalNote for 'psoriasis' with 0 rows, zero overflow, and valid touch controls",
        JSON.stringify({ mModal, mModalOverflow, mModalTouch })
      );

      // Spanish mobile medical-query banner (?lang=es)
      await mobilePage.goto(baseUrl + "/shop.html?lang=es", { waitUntil: "networkidle2" });
      await mobilePage.waitForFunction(
        () => window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage() === "es",
        { timeout: 10000 }
      );
      const mEsPsoriasis = await mobileSearch("psoriasis", "none");
      const mEsOverflow = await measureHorizontalOverflow(mobilePage);
      check(
        mEsPsoriasis.noteVisible &&
          mEsPsoriasis.noteText.includes(ES["search.medicalNoteLede"]) &&
          mEsPsoriasis.noteText.includes(ES["search.medicalStartHere"]) &&
          mEsPsoriasis.cardCount === 0 &&
          !mEsOverflow.hasOverflow,
        "[mobile 390x844 ?lang=es] medical-query banner renders Spanish lede & CTA with zero horizontal overflow",
        JSON.stringify({
          noteText: mEsPsoriasis.noteText,
          expectedLede: ES["search.medicalNoteLede"],
          expectedStart: ES["search.medicalStartHere"],
          mEsOverflow
        })
      );
      if (process.env.YL_SHOT_DIR && fs.existsSync(process.env.YL_SHOT_DIR)) {
        await mobilePage.evaluate(() => {
          const note = document.getElementById("shopMedicalNote");
          if (note) note.scrollIntoView({ behavior: "instant", block: "center" });
        });
        await sleep(200);
        await mobilePage.screenshot({
          path: path.join(process.env.YL_SHOT_DIR, "mobile-shop-psoriasis-es.png")
        });
      }
      await mobilePage.close();
    }

    check(pageErrors.length === 0, "no uncaught page errors", pageErrors.join(" | "));

    /* Screenshots for the record. */
    const shotDir = process.env.YL_SHOT_DIR;
    if (shotDir && fs.existsSync(shotDir)) {
      await page.keyboard.press("Escape");
      await sleep(200);
      const intoView = () =>
        page.evaluate(() => {
          const note = document.getElementById("shopMedicalNote");
          if (note) note.scrollIntoView({ behavior: "instant", block: "center" });
        });
      await search("psoriasis");
      await intoView();
      await sleep(200);
      await page.screenshot({ path: path.join(shotDir, "shop-psoriasis.png") });
      await search("wound salve");
      await intoView();
      await sleep(200);
      await page.screenshot({ path: path.join(shotDir, "shop-wound-salve.png") });
      console.log("\nscreenshots written to " + shotDir);
    }
  } catch (err) {
    bad("suite crashed", err && err.stack ? err.stack : String(err));
  } finally {
    if (browser) await browser.close();
    if (serverInstance) serverInstance.close();
  }

  console.log("\n" + "=".repeat(80));
  console.log("MEDICAL-QUERY ROUTER: " + passed + " passed, " + failed + " failed");
  if (failures.length) failures.forEach((f) => console.log("  - " + f));
  console.log("=".repeat(80));
  process.exit(failed || process.exitCode ? 1 : 0);
})();

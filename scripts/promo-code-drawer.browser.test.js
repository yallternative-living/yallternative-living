/**
 * @fileoverview Browser suite for the promo-code flow in the cart drawer
 * (assets/js/cart.js + workers/routes/promo-preview.js), driven end to end
 * against a mocked /api so the drawer under test is the shipped one and the
 * Worker's answers are the documented contract.
 *
 * Why a browser suite: scripts/cart.test.js proves the state machine over a
 * mock DOM, and scripts/worker-promo-preview.test.js proves the Worker; this
 * is the only place the two meet -- a real click on a real button, a real
 * localStorage, a real reload, and the request the drawer actually sends.
 *
 *   1. "Add promo code" sits beside the gift card prompt; an unknown code is
 *      refused with the curated sentence and nothing is stored
 *   2. a valid code shows the estimated discount line and the adjusted
 *      total, persists as yl_applied_promo, and survives a reload
 *   3. a gift card takes the session's one discount: the code goes idle,
 *      the notice explains, removing the card brings the code back
 *   4. a code under its minimum stays applied with no discount line and
 *      the "at least $X" terms; adding to the cart re-checks it (debounced)
 *      and the line appears
 *   5. checkout POSTs discount_code; a Worker refusal naming the code
 *      drops it and says why
 *   6. the CMS switch (site.enablePromoCodes) hides the box
 *   7. the drawer stays within the viewport at phone width with both
 *      panels open (nothing overflows the codes row)
 *
 * Run: node scripts/promo-code-drawer.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");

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
    const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

/* The Worker, as the drawer sees it. `state.promo` is what /api/promo-preview
   answers for a code; anything else is unknown. Every request the drawer
   makes to /api is recorded so the suite can assert on the bodies. */
function mockApi(state) {
  return async (req) => {
    const url = new URL(req.url());
    const record = { path: url.pathname, body: null };
    try {
      record.body = JSON.parse(req.postData() || "null");
    } catch {
      record.body = null;
    }
    state.requests.push(record);
    const reply = (status, body) =>
      req.respond({
        status,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
        body: JSON.stringify(body)
      });
    if (url.pathname === "/api/promo-preview") {
      if (state.promoAnswer) return reply(state.promoAnswer.status, state.promoAnswer.body);
      const code = record.body && record.body.code;
      const subtotalCents = state.subtotalFor(record.body && record.body.items);
      const promo = state.promos[code];
      if (!promo)
        return reply(200, { valid: false, reason: "unknown", error: "That code isn't valid." });
      if (promo.minimumAmountCents && subtotalCents < promo.minimumAmountCents) {
        return reply(200, {
          valid: false,
          reason: "minimum_not_met",
          minimumAmountCents: promo.minimumAmountCents,
          error: `This code needs a subtotal of at least $${promo.minimumAmountCents / 100}.`
        });
      }
      const estimated =
        promo.kind === "percent"
          ? Math.round((subtotalCents * promo.percentOff) / 100)
          : Math.min(subtotalCents, promo.amountOffCents);
      return reply(200, {
        valid: true,
        code,
        kind: promo.kind,
        percentOff: promo.kind === "percent" ? promo.percentOff : null,
        amountOffCents: promo.kind === "amount" ? promo.amountOffCents : null,
        minimumAmountCents: promo.minimumAmountCents || 0,
        restrictions: { firstTimeOnly: false },
        estimatedDiscountCents: estimated,
        subtotalCents
      });
    }
    if (url.pathname === "/api/gift-card-balance") {
      if (state.giftCardAnswer) {
        return reply(state.giftCardAnswer.status, state.giftCardAnswer.body);
      }
      return reply(200, {
        valid: true,
        code: "YALL-TEST-TEST-TEST",
        balanceCents: 5000,
        balance: 50,
        formattedBalance: "$50",
        pendingCents: 0,
        currency: "usd",
        expires: null
      });
    }
    if (url.pathname === "/api/checkout") {
      if (state.checkoutAnswer)
        return reply(state.checkoutAnswer.status, state.checkoutAnswer.body);
      return reply(200, { url: `${state.base}/thank-you.html?mock=1` });
    }
    if (url.pathname === "/api/inventory") {
      return reply(200, { stock: {} });
    }
    return reply(404, { error: "no such route" });
  };
}

async function newPage(browser, base, state, width) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
  /* Pages in one browser share localStorage per origin, so each section
     starts from an empty cart -- once per TAB (sessionStorage is per tab),
     so the reload in section 2 keeps what that section stored. */
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.removeItem("yl-lang");
      if (!sessionStorage.getItem("yl-promo-suite-init")) {
        localStorage.clear();
        sessionStorage.setItem("yl-promo-suite-init", "1");
      }
    } catch {
      /* ignore */
    }
  });
  await page.setRequestInterception(true);
  const api = mockApi(state);
  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith(base + "/api/")) {
      api(req).catch(() => {});
      return;
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  return page;
}

/* See challenger-m2-verification.browser.test.js: the drawer slides in over
   320ms and nothing inside it is clickable until it has settled. */
async function waitForDrawerOpen(page) {
  await page.waitForSelector(".yl-cart-drawer:popover-open, .yl-cart-drawer[data-open='true']", {
    timeout: 3000
  });
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return false;
      const r = d.getBoundingClientRect();
      return r.width > 0 && r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5;
    },
    { timeout: 3000, polling: "raf" }
  );
}

async function expandOrderOptions(page) {
  await page.evaluate(() => {
    const toggle = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
    if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
  });
}

async function addFirstItem(page) {
  await page.waitForSelector(".yl-add-item", { timeout: 5000 });
  await page.click(".yl-add-item");
  await page.waitForSelector("#yl-cart-drawer .yl-cart-line", { visible: true, timeout: 10000 });
  await waitForDrawerOpen(page);
  await expandOrderOptions(page);
}

async function footText(page) {
  return page.$eval("#yl-cart-foot", (el) => el.textContent.replace(/\s+/g, " "));
}

async function footHas(page, selector) {
  return page.$eval("#yl-cart-foot", (el, sel) => !!el.querySelector(sel), selector);
}

async function applyCode(page, code) {
  await expandOrderOptions(page);
  await page.waitForSelector("#yl-cart-foot .yl-cart-promo-toggle", { visible: true });
  await page.click("#yl-cart-foot .yl-cart-promo-toggle");
  await page.waitForSelector("#yl-cart-foot .yl-cart-promo-input", { visible: true });
  await page.type("#yl-cart-foot .yl-cart-promo-input", code);
  await page.click("#yl-cart-foot .yl-cart-promo-btn");
}

async function storedPromo(page) {
  return page.evaluate(() => {
    try {
      const raw = localStorage.getItem("yl_applied_promo");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
}

async function run() {
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;

  const cachedCatalog = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  );
  const state = {
    base,
    requests: [],
    checkoutAnswer: null,
    promos: {
      WELCOME10: { kind: "percent", percentOff: 10 },
      FIVEOFF: { kind: "amount", amountOffCents: 500 },
      BIG25: { kind: "percent", percentOff: 25, minimumAmountCents: 100000 }
    },
    /* The mock prices the cart from the same catalog the page renders --
       the drawer's own unit prices are what the totals assert against, so
       the estimate here only needs to agree with them. */
    subtotalFor(items) {
      let cents = 0;
      for (const it of items || []) {
        const p = (cachedCatalog.products || []).find((x) => x.id === it.id);
        if (!p) continue;
        let price = Number(p.price) || 0;
        if (p.variants && Array.isArray(p.variants.options) && it.variant) {
          const opt = p.variants.options.find((o) => o.label === it.variant);
          if (opt) price += Number(opt.priceDelta) || 0;
        }
        cents += Math.round(price * 100) * (Number(it.qty) || 1);
      }
      return cents;
    }
  };

  try {
    browser = await launchBrowser();

    // ---- 1. the prompt, and an unknown code ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      check(
        "1: 'Add promo code' is offered in the codes row beside the gift card prompt",
        await page.$$eval("#yl-cart-foot .yl-cart-codes button", (buttons) => {
          const labels = buttons.map((button) => button.textContent.trim());
          return labels.includes("Add gift card") && labels.includes("Add promo code");
        })
      );
      const sideBySide = await page.$eval("#yl-cart-foot .yl-cart-codes", (row) => {
        const [a, b] = row.children;
        if (!a || !b) return false;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return Math.abs(ra.top - rb.top) < 2 && rb.left >= ra.right - 1;
      });
      check("1: at desktop width the two prompts sit side by side", sideBySide);
      check(
        "1: opening the drawer without a promo code skips downloading promo-banner.js",
        await page.evaluate(() => typeof window.YL_PROMO_BANNER === "undefined")
      );
      state.requests.length = 0;
      await applyCode(page, "nope");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-msg", { visible: true });
      check(
        "1: clicking the promo toggle loads promo-banner.js on demand",
        await page.evaluate(() => typeof window.YL_PROMO_BANNER === "object")
      );
      const msg = await page.$eval("#yl-cart-foot .yl-cart-promo-msg", (el) => el.textContent);
      check(
        "1: an unknown code is refused with the curated sentence",
        /isn't valid/.test(msg),
        msg
      );
      const preview = state.requests.find((r) => r.path === "/api/promo-preview");
      check(
        "1: the drawer asked /api/promo-preview with the normalized code",
        preview && preview.body.code === "NOPE"
      );
      check(
        "1: ...and the cart's lines in checkout's shape",
        preview &&
          Array.isArray(preview.body.items) &&
          preview.body.items.length === 1 &&
          "id" in preview.body.items[0]
      );
      check("1: nothing is stored for a refused code", (await storedPromo(page)) === null);
      check(
        "1: no discount line for a refused code",
        !(await footHas(page, ".yl-cart-promo-line"))
      );
      await page.close();
    }

    // ---- 2. a valid code, the totals, persistence ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      const before = await page.$eval(
        "#yl-cart-foot .yl-cart-total-due strong",
        (el) => el.textContent
      );
      await applyCode(page, "welcome10");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      const line = await page.$eval("#yl-cart-foot .yl-cart-promo-line", (el) =>
        el.textContent.replace(/\s+/g, " ")
      );
      check(
        "2: a valid code shows the estimated discount line",
        /Promo code \(WELCOME10\)/.test(line) && /-\$/.test(line),
        line
      );
      const after = await page.$eval(
        "#yl-cart-foot .yl-cart-total-due strong",
        (el) => el.textContent
      );
      const toNum = (s) => Number(String(s).replace(/[^0-9.]/g, ""));
      const off = toNum(line.split("-$")[1]);
      check(
        "2: the estimated total drops by exactly the discount",
        Math.abs(toNum(before) - off - toNum(after)) < 0.006,
        `${before} - ${off} -> ${after}`
      );
      const subtotal = await page.$eval(
        "#yl-cart-foot .yl-cart-subtotal strong",
        (el) => el.textContent
      );
      check(
        "2: the discount is 10% of the goods subtotal",
        Math.abs(toNum(subtotal) * 0.1 - off) < 0.006,
        `${subtotal} vs ${off}`
      );
      const stored = await storedPromo(page);
      check(
        "2: the code persists as yl_applied_promo",
        stored && stored.code === "WELCOME10" && stored.kind === "percent"
      );
      check(
        "2: ...holding no Stripe ids",
        !JSON.stringify(stored).includes("promo_") && !JSON.stringify(stored).includes("coupon")
      );
      const terms = await page.$eval("#yl-cart-foot .yl-cart-promo-terms", (el) => el.textContent);
      check("2: the applied panel shows the code's terms", /10% off/.test(terms), terms);
      await page.reload({ waitUntil: "networkidle2" });
      await page.evaluate(() => window.YLCart.open());
      await waitForDrawerOpen(page);
      check(
        "2: a reload keeps the applied code and its line",
        await footHas(page, ".yl-cart-promo-line")
      );
      check("2: the totals note is unchanged", /at checkout/.test(await footText(page)));
      await page.close();
    }

    // ---- 3. promo code stacks with gift card ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      await applyCode(page, "welcome10");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      await page.click("#yl-cart-foot .yl-cart-giftcard-toggle");
      await page.waitForSelector("#yl-cart-foot .yl-cart-giftcard-input", { visible: true });
      await page.type("#yl-cart-foot .yl-cart-giftcard-input", "YALL-TEST-TEST-TEST");
      await page.click("#yl-cart-foot .yl-cart-giftcard-btn");
      await page.waitForSelector(
        "#yl-cart-foot .yl-cart-giftcard-applied:not(.yl-cart-promo-applied)",
        { visible: true }
      );
      check(
        "3: with a gift card applied the promo line stays active",
        await footHas(page, ".yl-cart-promo-line")
      );
      check(
        "3: ...and the promo box is no longer idle",
        !(await footHas(page, ".yl-cart-promo-idle"))
      );
      check(
        "3: ...while the code stays stored",
        ((await storedPromo(page)) || {}).code === "WELCOME10"
      );
      check(
        "3: the gift card discount line is shown",
        /Gift Card Discount/.test(await footText(page))
      );
      await page.click(
        "#yl-cart-foot .yl-cart-giftcard-applied:not(.yl-cart-promo-applied) .yl-cart-giftcard-remove"
      );
      await page.waitForFunction(
        () =>
          !document.querySelector(
            "#yl-cart-foot .yl-cart-giftcard-applied:not(.yl-cart-promo-applied)"
          )
      );
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      check("3: removing the gift card keeps the promo code active", true);
      await page.close();
    }

    // ---- 4. a minimum, and the debounced re-check ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      await applyCode(page, "big25");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-msg", { visible: true });
      const msg = await page.$eval("#yl-cart-foot .yl-cart-promo-msg", (el) => el.textContent);
      check(
        "4: a code under its minimum says how much is needed",
        /at least \$1,?000/.test(msg),
        msg
      );
      check("4: ...and is not applied", (await storedPromo(page)) === null);

      // Lower the bar so the code applies, then raise the cart past it.
      state.promos.BIG25.minimumAmountCents = 1;
      await page.click("#yl-cart-foot .yl-cart-promo-btn");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      state.promos.BIG25.minimumAmountCents = 100000;
      state.requests.length = 0;
      // Two quick quantity bumps: one re-check, after the cart settles.
      await page.click(
        "#yl-cart-drawer .yl-cart-line [data-cart-action='inc'], #yl-cart-drawer .yl-cart-line .yl-cart-qty-inc, #yl-cart-drawer .yl-cart-line button[aria-label='Increase quantity']"
      );
      await page.click(
        "#yl-cart-drawer .yl-cart-line [data-cart-action='inc'], #yl-cart-drawer .yl-cart-line .yl-cart-qty-inc, #yl-cart-drawer .yl-cart-line button[aria-label='Increase quantity']"
      );
      await new Promise((r) => setTimeout(r, 300));
      check(
        "4: a cart change does not re-check the code at once",
        state.requests.filter((r) => r.path === "/api/promo-preview").length === 0
      );
      await page.waitForFunction(
        () => !document.querySelector("#yl-cart-foot .yl-cart-promo-line"),
        { timeout: 5000 }
      );
      const rechecks = state.requests.filter((r) => r.path === "/api/promo-preview");
      check("4: one debounced re-check followed", rechecks.length === 1, String(rechecks.length));
      check(
        "4: ...for the applied code against the cart as it is now",
        rechecks[0] && rechecks[0].body.code === "BIG25" && rechecks[0].body.items[0].qty === 3
      );
      const terms = await page.$eval("#yl-cart-foot .yl-cart-promo-terms", (el) => el.textContent);
      check(
        "4: past the minimum the code stays applied, with no line and the terms naming the minimum",
        /at least/.test(terms),
        terms
      );
      await page.close();
    }

    // ---- 5. checkout carries the code; a refusal drops it ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      await applyCode(page, "fiveoff");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      state.requests.length = 0;
      state.checkoutAnswer = {
        status: 400,
        body: {
          error: "That code has expired or has already been used.",
          promo: { code: "FIVEOFF", applied: false, reason: "expired" }
        }
      };
      await page.click("#yl-cart-foot .yl-cart-checkout");
      await page.waitForSelector("#yl-cart-foot .yl-cart-error", { visible: true, timeout: 5000 });
      const checkout = state.requests.find((r) => r.path === "/api/checkout");
      check(
        "5: checkout POSTs the applied code as discount_code",
        checkout && checkout.body.discount_code === "FIVEOFF"
      );
      check("5: ...and no gift card", checkout && !checkout.body.gift_card_code);
      const err = await page.$eval("#yl-cart-foot .yl-cart-error", (el) => el.textContent);
      check("5: a Worker refusal naming the code is shown", /expired/.test(err), err);
      await page.waitForFunction(() => !localStorage.getItem("yl_applied_promo"), {
        timeout: 3000
      });
      check("5: ...and the code is dropped from storage", (await storedPromo(page)) === null);
      check(
        "5: ...and the code box is reopened with the reason",
        await footHas(page, ".yl-cart-promo-form .yl-cart-promo-msg")
      );
      state.checkoutAnswer = null;
      await page.close();
    }

    // ---- 6. the CMS switch ----
    {
      const page = await newPage(browser, base, state, 1200);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      await applyCode(page, "welcome10");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", { visible: true });
      await page.evaluate(() => {
        window.YL_CONTENT.site.enablePromoCodes = false;
        window.YLCart.render();
      });
      check(
        "6: site.enablePromoCodes false hides the promo box",
        !(await footHas(page, ".yl-cart-promo-wrap"))
      );
      check("6: ...and applies no discount", !(await footHas(page, ".yl-cart-promo-line")));
      check(
        "6: ...while the gift card prompt stays",
        await footHas(page, ".yl-cart-giftcard-toggle")
      );
      state.requests.length = 0;
      await page.click("#yl-cart-foot .yl-cart-checkout");
      await page
        .waitForFunction(() => location.pathname.endsWith("/thank-you.html"), { timeout: 10000 })
        .catch(() => {});
      const checkout = state.requests.find((r) => r.path === "/api/checkout");
      check(
        "6: ...and checkout sends no discount_code",
        checkout && !("discount_code" in checkout.body)
      );
      await page.close();
    }

    // ---- 7. phone width: nothing overflows ----
    for (const width of [320, 375]) {
      const page = await newPage(browser, base, state, width);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      await page.click("#yl-cart-foot .yl-cart-promo-toggle");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-input", { visible: true });
      await page.click("#yl-cart-foot .yl-cart-giftcard-toggle");
      await page.waitForSelector("#yl-cart-foot .yl-cart-giftcard-form .yl-cart-giftcard-input", {
        visible: true
      });
      const overflow = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        const right = drawer.getBoundingClientRect().right;
        const bad = [];
        drawer.querySelectorAll(".yl-cart-codes *").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width && r.right > right + 0.5) bad.push(el.className || el.tagName);
        });
        return { bad, scroll: drawer.scrollWidth, client: drawer.clientWidth };
      });
      check(
        `7: at ${width}px both code boxes open without horizontal overflow`,
        overflow.bad.length === 0 && overflow.scroll <= overflow.client,
        JSON.stringify(overflow)
      );
      await page.close();
    }

    // ---- 8. a refused code keeps what was typed, and keeps focus ----
    /* Every path through either Apply re-renders the footer, and a render
       replaces the field. A mistyped or refused code used to come back as an
       empty box with focus on <body>: find the field again, then retype it
       (2026-12 rendered audit). On a phone, where it costs the most. */
    {
      const page = await newPage(browser, base, state, 375);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await addFirstItem(page);
      const PROMO = "#yl-cart-foot .yl-cart-promo-input";
      const CARD = "#yl-cart-foot #yl-cart-giftcard-input";
      /* One box as the shopper finds it once the request has settled. */
      const box = async (inputSel, msgSel) => {
        await page.waitForFunction(
          () => !document.querySelector("#yl-cart-foot .yl-cart-giftcard-btn[disabled]"),
          { timeout: 5000 }
        );
        return page.evaluate(
          (iSel, mSel) => {
            const input = document.querySelector(iSel);
            const msg = document.querySelector(mSel);
            const active = document.activeElement;
            return {
              exists: !!input,
              value: input ? input.value : null,
              focused: !!input && active === input,
              active: active ? active.tagName + "." + String(active.className) : "",
              error: msg ? msg.textContent.trim() : null,
              role: msg ? msg.getAttribute("role") : null
            };
          },
          inputSel,
          msgSel
        );
      };
      const kept = (b, value) =>
        b.exists && b.value === value && b.focused && !!b.error && b.role === "alert";
      const retype = async (sel, text) => {
        await page.focus(sel);
        await page.$eval(sel, (el) => el.select());
        await page.keyboard.press("Backspace");
        if (text) await page.keyboard.type(text);
      };

      await page.click("#yl-cart-foot .yl-cart-promo-toggle");
      await page.waitForSelector(PROMO, { visible: true });
      const opened = await box(PROMO, "#yl-cart-foot .yl-cart-promo-msg");
      check("8: opening the promo box puts focus in it", opened.focused, opened.active);

      await page.click("#yl-cart-foot .yl-cart-promo-btn");
      let b = await box(PROMO, "#yl-cart-foot .yl-cart-promo-msg");
      check(
        "8: promo, nothing typed: asked for a code, focus back in the box",
        kept(b, ""),
        JSON.stringify(b)
      );

      await retype(PROMO, "sum mer!");
      await page.click("#yl-cart-foot .yl-cart-promo-btn");
      b = await box(PROMO, "#yl-cart-foot .yl-cart-promo-msg");
      check(
        "8: promo, not a code at all: what was typed stays, focus stays",
        kept(b, "sum mer!"),
        JSON.stringify(b)
      );

      await retype(PROMO, "nope");
      await page.keyboard.press("Enter");
      b = await box(PROMO, "#yl-cart-foot .yl-cart-promo-msg");
      check(
        "8: promo, refused by the Worker: what was typed stays, focus stays",
        kept(b, "nope"),
        JSON.stringify(b)
      );

      state.promoAnswer = { status: 500, body: { error: "boom" } };
      await page.click("#yl-cart-foot .yl-cart-promo-btn");
      b = await box(PROMO, "#yl-cart-foot .yl-cart-promo-msg");
      check(
        "8: promo, Worker down: what was typed stays, focus stays",
        kept(b, "nope"),
        JSON.stringify(b)
      );
      check(
        "8: ...and the Worker's own error text is not shown",
        !/boom/.test(b.error || ""),
        b.error
      );
      state.promoAnswer = null;

      await page.click("#yl-cart-foot .yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)");
      await page.waitForSelector(CARD, { visible: true });
      const cardOpened = await box(
        CARD,
        "#yl-cart-foot .yl-cart-giftcard-msg:not(.yl-cart-promo-msg)"
      );
      check("8: opening the gift card box puts focus in it", cardOpened.focused, cardOpened.active);
      check(
        "8: ...and leaves the promo box's draft alone",
        (await page.$eval(PROMO, (el) => el.value)) === "nope"
      );
      const CARD_MSG = "#yl-cart-foot .yl-cart-giftcard-msg:not(.yl-cart-promo-msg)";
      const CARD_APPLY = "#yl-cart-foot .yl-cart-giftcard-btn:not(.yl-cart-promo-btn)";

      await page.click(CARD_APPLY);
      b = await box(CARD, CARD_MSG);
      check(
        "8: gift card, nothing typed: asked for a code, focus back in the box",
        kept(b, ""),
        JSON.stringify(b)
      );

      state.giftCardAnswer = {
        status: 404,
        body: { valid: false, error: "We couldn't find that card." }
      };
      const before = state.requests.filter((r) => r.path === "/api/gift-card-balance").length;
      await retype(CARD, "yall-1234-5678-90ab");
      await page.keyboard.press("Enter");
      b = await box(CARD, CARD_MSG);
      check(
        "8: gift card, refused by the Worker: all nineteen characters stay, focus stays",
        kept(b, "yall-1234-5678-90ab") && /couldn't find/.test(b.error),
        JSON.stringify(b)
      );
      const lookups = state.requests.filter((r) => r.path === "/api/gift-card-balance");
      check(
        "8: ...after exactly one balance lookup, and no promo lookup for the card's code",
        lookups.length === before + 1 &&
          !state.requests.some(
            (r) => r.path === "/api/promo-preview" && /YALL/.test(String(r.body && r.body.code))
          ),
        String(lookups.length - before)
      );

      state.giftCardAnswer = { status: 503, body: { error: "down" } };
      await page.click(CARD_APPLY);
      b = await box(CARD, CARD_MSG);
      check(
        "8: gift card, service down: the code stays, focus stays",
        kept(b, "yall-1234-5678-90ab"),
        JSON.stringify(b)
      );

      state.giftCardAnswer = null;
      await page.click(CARD_APPLY);
      await page.waitForSelector(
        "#yl-cart-foot .yl-cart-giftcard-remove:not(.yl-cart-promo-remove)",
        {
          visible: true
        }
      );
      const applied = await page.evaluate(() => {
        const a = document.activeElement;
        return {
          cls: a ? String(a.className) : "",
          inDrawer: !!a && !!a.closest && !!a.closest("#yl-cart-drawer"),
          boxGone: !document.querySelector("#yl-cart-foot #yl-cart-giftcard-input")
        };
      });
      check(
        "8: gift card accepted: the box gives way to the applied card, focus on its Remove (not <body>)",
        applied.boxGone && applied.inDrawer && /yl-cart-giftcard-remove/.test(applied.cls),
        JSON.stringify(applied)
      );
      await page.keyboard.press("Enter");
      await page.waitForSelector(CARD, { timeout: 5000 });
      const removed = await page.evaluate(() => {
        const a = document.activeElement;
        const input = document.querySelector("#yl-cart-foot #yl-cart-giftcard-input");
        return {
          inDrawer: !!a && !!a.closest && !!a.closest("#yl-cart-drawer"),
          active: a ? a.tagName + "." + String(a.className) : "",
          value: input ? input.value : null
        };
      });
      check(
        "8: removing the card keeps focus in the drawer and starts from an empty box",
        removed.inDrawer && removed.value === "",
        JSON.stringify(removed)
      );
      await page.close();
    }

    // ---- 9. auto-apply promo links (?promo= / ?code=), scrubbing, staging ----
    {
      // 9a: Empty cart + ?promo=WELCOME10 -> URL scrubbed, staged, auto-applied on first add
      const page = await newPage(browser, base, state, 1200);
      state.requests.length = 0;
      await page.goto(base + "/shop.html?promo=welcome10", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const landed = await page.evaluate(() => ({
        search: window.location.search,
        staged: sessionStorage.getItem("yl_pending_welcome_promo"),
        drawerMountedOnLoad: Boolean(document.getElementById("yl-cart-drawer"))
      }));
      check(
        "9: ?promo= is scrubbed from the address bar on load",
        landed.search === "",
        landed.search
      );
      check(
        "9: empty cart stages normalized code in sessionStorage",
        landed.staged === "WELCOME10",
        String(landed.staged)
      );
      check(
        "9: empty cart does not call /api/promo-preview on load",
        !state.requests.some((r) => r.path === "/api/promo-preview")
      );
      check(
        "9: empty cart ?promo= keeps cart drawer lazy on load",
        landed.drawerMountedOnLoad === false
      );
      await page.click(".cart-toggle");
      await waitForDrawerOpen(page);
      await page.waitForFunction(
        () => {
          const el = document.getElementById("yl-cart-items");
          return Boolean(el && /Promo code WELCOME10 saved/.test(el.innerHTML));
        },
        { timeout: 5000 }
      );
      const emptyHtml = await page.evaluate(
        () => document.getElementById("yl-cart-items")?.innerHTML || ""
      );
      check(
        "9: empty cart renders staged confirmation notice",
        /Promo code WELCOME10 saved/.test(emptyHtml),
        emptyHtml
      );
      await page.evaluate(() => {
        if (window.YLCart && typeof window.YLCart.close === "function") window.YLCart.close();
      });
      await page.waitForFunction(
        () => {
          const d = document.getElementById("yl-cart-drawer");
          return !d || (!d.matches(":popover-open") && d.getAttribute("data-open") !== "true");
        },
        { timeout: 3000 }
      );

      // Adding first item auto-applies WELCOME10 and expands Order options & codes
      await page.waitForSelector(".yl-add-item", { timeout: 5000 });
      await page.click(".yl-add-item");
      await page.waitForSelector("#yl-cart-foot .yl-cart-promo-line", {
        visible: true,
        timeout: 10000
      });
      await waitForDrawerOpen(page);
      const appliedState = await page.evaluate(() => ({
        staged: sessionStorage.getItem("yl_pending_welcome_promo"),
        optionsExpanded: document
          .querySelector("#yl-cart-foot .yl-cart-options-toggle")
          ?.getAttribute("aria-expanded"),
        notice: document.querySelector("#yl-cart-foot .yl-cart-storage-notice")?.textContent || "",
        line: document.querySelector("#yl-cart-foot .yl-cart-promo-line")?.textContent || ""
      }));
      check(
        "9: first add-to-cart clears staged key and auto-applies WELCOME10",
        appliedState.staged === null && /WELCOME10/.test(appliedState.line),
        JSON.stringify(appliedState)
      );
      check(
        "9: Order options & codes expands automatically when link promo applies",
        appliedState.optionsExpanded === "true",
        String(appliedState.optionsExpanded)
      );
      check(
        "9: confirmation banner is shown for auto-applied promo",
        /Promo code WELCOME10 applied/.test(appliedState.notice),
        appliedState.notice
      );

      // 9b: Non-empty cart + ?code=FIVEOFF -> scrubbed and applied immediately
      state.requests.length = 0;
      await page.goto(base + "/shop.html?code=fiveoff", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForFunction(
        () => {
          try {
            const p = JSON.parse(localStorage.getItem("yl_applied_promo") || "null");
            return p && p.code === "FIVEOFF";
          } catch {
            return false;
          }
        },
        { timeout: 5000 }
      );
      const nonEmptySearch = await page.evaluate(() => window.location.search);
      check(
        "9: ?code= alias is scrubbed and applied immediately on non-empty cart",
        nonEmptySearch === ""
      );
      await page.close();

      // 9c: Invalid staged code -> rejected on first add, clears staged key, opens promo section with error
      const pageInvalid = await newPage(browser, base, state, 1200);
      state.requests.length = 0;
      await pageInvalid.goto(base + "/shop.html?promo=NOPE", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await pageInvalid.waitForSelector(".yl-add-item", { timeout: 5000 });
      await pageInvalid.click(".yl-add-item");
      await pageInvalid.waitForSelector("#yl-cart-foot .yl-cart-promo-msg", {
        visible: true,
        timeout: 10000
      });
      const invalidState = await pageInvalid.evaluate(() => ({
        staged: sessionStorage.getItem("yl_pending_welcome_promo"),
        msg: document.querySelector("#yl-cart-foot .yl-cart-promo-msg")?.textContent || "",
        optionsExpanded: document
          .querySelector("#yl-cart-foot .yl-cart-options-toggle")
          ?.getAttribute("aria-expanded")
      }));
      check(
        "9: rejected staged code clears key, opens promo section, and shows curated error",
        invalidState.staged === null &&
          invalidState.optionsExpanded === "true" &&
          /isn't valid/.test(invalidState.msg),
        JSON.stringify(invalidState)
      );
      await pageInvalid.close();

      // 9d: site.enablePromoCodes === false ignores ?promo=
      const pageDisabled = await newPage(browser, base, state, 1200);
      await pageDisabled.evaluateOnNewDocument(() => {
        let val;
        Object.defineProperty(window, "YL_CONTENT", {
          configurable: true,
          get() {
            return val;
          },
          set(v) {
            if (v && v.site) v.site.enablePromoCodes = false;
            val = v;
          }
        });
      });
      state.requests.length = 0;
      await pageDisabled.goto(base + "/shop.html?promo=WELCOME10", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const disabledStaged = await pageDisabled.evaluate(() =>
        sessionStorage.getItem("yl_pending_welcome_promo")
      );
      check(
        "9: site.enablePromoCodes === false ignores ?promo= (not staged, no preview request)",
        disabledStaged === null && !state.requests.some((r) => r.path === "/api/promo-preview"),
        String(disabledStaged)
      );
      await pageDisabled.close();
    }

    // ------------------------------------------------------------------
    // 10. Storefront promo banner, persistent $20 minimum staging, and PDP Buy Now
    // ------------------------------------------------------------------
    console.log("\n[10] Storefront promo banner, $20 minimum persistence & PDP Buy Now");
    {
      state.promos.BDAY5 = { kind: "amount", amountOffCents: 500, minimumAmountCents: 2000 };
      const page = await newPage(browser, base, state, 1280);
      state.requests.length = 0;
      await page.goto(base + "/shop.html?promo=BDAY5", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });
      const arrival = await page.evaluate(() => {
        const b = document.getElementById("yl-promo-banner");
        const drawer = document.getElementById("yl-cart-drawer");
        return {
          search: window.location.search,
          staged: sessionStorage.getItem("yl_pending_welcome_promo"),
          role: b?.getAttribute("role"),
          text: b?.textContent.replace(/\s+/g, " ").trim() || "",
          hasRemove: !!b?.querySelector(".yl-promo-banner-remove"),
          hasDismiss: !!b?.querySelector(".yl-promo-banner-dismiss"),
          drawerOpen:
            drawer?.getAttribute("data-open") === "true" || !!drawer?.matches?.(":popover-open")
        };
      });
      check(
        "10: /shop.html?promo=BDAY5 strips URL, keeps drawer closed, and shows accessible promo banner",
        arrival.search === "" &&
          arrival.staged === "BDAY5" &&
          arrival.role === "status" &&
          arrival.text.includes("BDAY5") &&
          arrival.hasRemove &&
          arrival.hasDismiss &&
          !arrival.drawerOpen,
        JSON.stringify(arrival)
      );

      // Add a $14 catalog item (under $20 minimum) -> BDAY5 stays staged, banner updates with $20 minimum + shortfall
      await page.evaluate(() => {
        window.YLCart.addItem({
          id: "beard-salve",
          name: "Bourbon Beard Salve",
          price: 14,
          qty: 1
        });
      });
      await page.waitForFunction(
        () => {
          const b = document.getElementById("yl-promo-banner");
          return b && b.getAttribute("data-state") === "minimum";
        },
        { timeout: 5000 }
      );
      const underMin = await page.evaluate(() => ({
        staged: sessionStorage.getItem("yl_pending_welcome_promo"),
        minStored: sessionStorage.getItem("yl_pending_promo_min"),
        bannerText:
          document.getElementById("yl-promo-banner")?.textContent.replace(/\s+/g, " ").trim() || "",
        applied: localStorage.getItem("yl_applied_promo")
      }));
      check(
        "10: adding $14 item keeps BDAY5 staged and updates banner with $6 shortfall / $20 minimum",
        underMin.staged === "BDAY5" &&
          underMin.minStored === "2000" &&
          underMin.applied === null &&
          underMin.bannerText.includes("$6") &&
          underMin.bannerText.includes("$20 minimum"),
        JSON.stringify(underMin)
      );

      // Add second $14 item -> crosses $20 -> auto-applies BDAY5, updates cart totals and storefront banner
      await page.evaluate(() => {
        window.YLCart.addItem({
          id: "beard-salve",
          name: "Bourbon Beard Salve",
          price: 14,
          qty: 1
        });
      });
      await page.waitForFunction(
        () => {
          const b = document.getElementById("yl-promo-banner");
          return b && b.getAttribute("data-state") === "applied";
        },
        { timeout: 5000 }
      );
      const crossed = await page.evaluate(() => ({
        staged: sessionStorage.getItem("yl_pending_welcome_promo"),
        applied: JSON.parse(localStorage.getItem("yl_applied_promo") || "null"),
        bannerText:
          document.getElementById("yl-promo-banner")?.textContent.replace(/\s+/g, " ").trim() || "",
        foot: document.getElementById("yl-cart-foot")?.textContent.replace(/\s+/g, " ") || ""
      }));
      check(
        "10: adding second $14 item auto-applies BDAY5 and updates cart totals and banner",
        crossed.staged === null &&
          crossed.applied?.code === "BDAY5" &&
          crossed.bannerText.includes("BDAY5") &&
          crossed.bannerText.includes("$5 off") &&
          crossed.foot.includes("-$5"),
        JSON.stringify(crossed)
      );

      // Close drawer to return to storefront, then Dismiss hides banner without clearing code
      await page.evaluate(() => window.YLCart.close());
      await page.waitForFunction(
        () => {
          const d = document.getElementById("yl-cart-drawer");
          return (
            !d ||
            (!d.matches?.(":popover-open") &&
              d.getAttribute("data-open") !== "true" &&
              getComputedStyle(d).visibility === "hidden")
          );
        },
        { timeout: 3000 }
      );
      await page.click("#yl-promo-banner .yl-promo-banner-dismiss");
      const afterDismiss = await page.evaluate(() => ({
        bannerPresent: !!document.getElementById("yl-promo-banner"),
        applied: JSON.parse(localStorage.getItem("yl_applied_promo") || "null")
      }));
      check(
        "10: Dismiss hides storefront banner without removing the promo code",
        !afterDismiss.bannerPresent && afterDismiss.applied?.code === "BDAY5",
        JSON.stringify(afterDismiss)
      );
      await page.close();
    }

    // ------------------------------------------------------------------
    // 11. Mobile 390x844 scroll-padding-bottom, zero focus occlusion, and focus recovery
    // ------------------------------------------------------------------
    console.log("\n[11] Mobile 390x844 promo banner scroll-padding & keyboard focus recovery");
    {
      state.promos.BDAY5 = { kind: "amount", amountOffCents: 500, minimumAmountCents: 2000 };
      const page = await newPage(browser, base, state, 390);
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.goto(base + "/shop.html?promo=BDAY5", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });

      const aloneMetrics = await page.evaluate(() => {
        const htmlStyle = getComputedStyle(document.documentElement);
        const spb = parseFloat(htmlStyle.scrollPaddingBottom) || 0;
        const propH = document.documentElement.style.getPropertyValue("--promo-banner-h").trim();
        const banner = document.getElementById("yl-promo-banner");
        const bRect = banner.getBoundingClientRect();
        const clearanceNeeded = window.innerHeight - bRect.top;

        // Scroll to top, then scroll a below-the-fold control into view at block:"end"
        // (which respects html scroll-padding-bottom) and focus it
        window.scrollTo({ top: 0, behavior: "instant" });
        const candidates = Array.from(
          document.querySelectorAll("main a[href], main button:not(:disabled)")
        ).filter((el) => {
          if (banner.contains(el)) return false;
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.height < 160 &&
            r.left >= 0 &&
            r.right <= window.innerWidth &&
            r.top > window.innerHeight
          );
        });
        const target = candidates[Math.min(candidates.length - 1, 6)] || candidates[0];
        let fullyObscured = false;
        let targetRect = null;
        if (target) {
          target.scrollIntoView({ block: "end", behavior: "instant" });
          target.focus({ preventScroll: true });
          const r = target.getBoundingClientRect();
          const bNow = banner.getBoundingClientRect();
          targetRect = { top: r.top, bottom: r.bottom, bannerTop: bNow.top };
          fullyObscured = r.top >= bNow.top && r.bottom <= bNow.bottom;
        }
        return {
          spb,
          propH,
          clearanceNeeded,
          hasTarget: !!target,
          fullyObscured,
          targetRect
        };
      });
      check(
        "11: mobile 390x844 #yl-promo-banner alone sets --promo-banner-h, reserves scroll-padding-bottom, and avoids full focus occlusion",
        parseFloat(aloneMetrics.propH) > 0 &&
          aloneMetrics.spb >= aloneMetrics.clearanceNeeded &&
          aloneMetrics.hasTarget &&
          !aloneMetrics.fullyObscured,
        JSON.stringify(aloneMetrics)
      );

      // Keyboard Enter on Dismiss recovers focus off document.body, clears --promo-banner-h, and announces dismissal
      await page.evaluate(() => {
        const outside = document.querySelector(".cart-toggle") || document.querySelector("main a");
        if (outside) outside.focus();
        const dismiss = document.querySelector("#yl-promo-banner .yl-promo-banner-dismiss");
        if (dismiss) dismiss.focus();
      });
      await page.keyboard.press("Enter");
      const afterDismissKey = await page.evaluate(() => {
        const liveNodes = Array.from(
          document.querySelectorAll('[data-yl-live-announcer], [role="status"], [aria-live]')
        ).map((n) => (n.textContent || "").trim());
        return {
          bannerPresent: !!document.getElementById("yl-promo-banner"),
          activeTag: document.activeElement?.tagName || "",
          activeIsBody:
            !document.activeElement ||
            document.activeElement === document.body ||
            document.activeElement === document.documentElement,
          propH: document.documentElement.style.getPropertyValue("--promo-banner-h").trim(),
          announcedDismiss: liveNodes.some((t) => t.includes("Promo banner dismissed"))
        };
      });
      check(
        "11: pressing Enter on .yl-promo-banner-dismiss recovers focus off body, clears --promo-banner-h, and announces dismissal",
        !afterDismissKey.bannerPresent &&
          !afterDismissKey.activeIsBody &&
          afterDismissKey.propH === "" &&
          afterDismissKey.announcedDismiss,
        JSON.stringify(afterDismissKey)
      );
      await page.close();

      // Stacked state: PDP 390x844 with #yl-promo-banner above .pdp-sticky-bar.is-visible
      const pdpPage = await newPage(browser, base, state, 390);
      await pdpPage.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await pdpPage.goto(base + "/products/backroad-soak.html?promo=BDAY5", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await pdpPage.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });
      await pdpPage.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
      });
      await pdpPage.waitForSelector(".pdp-sticky-bar.is-visible", { visible: true, timeout: 5000 });

      const stackedMetrics = await pdpPage.evaluate(() => {
        const htmlStyle = getComputedStyle(document.documentElement);
        const spb = parseFloat(htmlStyle.scrollPaddingBottom) || 0;
        const promoH = document.documentElement.style.getPropertyValue("--promo-banner-h").trim();
        const stickyH = document.documentElement.style.getPropertyValue("--pdp-sticky-h").trim();
        const banner = document.getElementById("yl-promo-banner");
        const sticky = document.querySelector(".pdp-sticky-bar.is-visible");
        const bRect = banner.getBoundingClientRect();
        const sRect = sticky.getBoundingClientRect();
        const combinedTop = Math.min(bRect.top, sRect.top);
        const clearanceNeeded = window.innerHeight - combinedTop;

        // Focus a control near the bottom of main using scrollIntoView({ block: "end", behavior: "instant" })
        // so scroll-padding-bottom clears both .pdp-sticky-bar.is-visible and #yl-promo-banner
        const candidates = Array.from(
          document.querySelectorAll("main a[href], main button:not(:disabled)")
        ).filter((el) => {
          if (banner.contains(el) || sticky.contains(el)) return false;
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.height < 160 &&
            r.left >= 0 &&
            r.right <= window.innerWidth
          );
        });
        const target = candidates[candidates.length - 1] || candidates[0];
        let fullyObscured = false;
        let targetRect = null;
        if (target) {
          target.scrollIntoView({ block: "end", behavior: "instant" });
          target.focus({ preventScroll: true });
          const r = target.getBoundingClientRect();
          const bNow = banner.getBoundingClientRect();
          const sNow = sticky.getBoundingClientRect();
          const topBarEdge = Math.min(bNow.top, sNow.top);
          targetRect = { top: r.top, bottom: r.bottom, topBarEdge };
          fullyObscured = r.top >= topBarEdge;
        }
        return {
          spb,
          promoH,
          stickyH,
          clearanceNeeded,
          hasTarget: !!target,
          fullyObscured,
          targetRect
        };
      });
      check(
        "11: mobile 390x844 PDP #yl-promo-banner stacked above .pdp-sticky-bar.is-visible reserves combined scroll-padding-bottom and avoids full focus occlusion",
        parseFloat(stackedMetrics.promoH) > 0 &&
          parseFloat(stackedMetrics.stickyH) > 0 &&
          stackedMetrics.spb >= stackedMetrics.clearanceNeeded &&
          stackedMetrics.hasTarget &&
          !stackedMetrics.fullyObscured,
        JSON.stringify(stackedMetrics)
      );

      // Keyboard Enter on Remove recovers focus off document.body and clears --promo-banner-h
      await pdpPage.evaluate(() => {
        const outside = document.querySelector(".cart-toggle") || document.querySelector("main a");
        if (outside) outside.focus();
        const removeBtn = document.querySelector("#yl-promo-banner .yl-promo-banner-remove");
        if (removeBtn) removeBtn.focus();
      });
      await pdpPage.keyboard.press("Enter");
      const afterRemoveKey = await pdpPage.evaluate(() => ({
        bannerPresent: !!document.getElementById("yl-promo-banner"),
        activeTag: document.activeElement?.tagName || "",
        activeIsBody:
          !document.activeElement ||
          document.activeElement === document.body ||
          document.activeElement === document.documentElement,
        propH: document.documentElement.style.getPropertyValue("--promo-banner-h").trim(),
        staged: sessionStorage.getItem("yl_pending_welcome_promo")
      }));
      check(
        "11: pressing Enter on .yl-promo-banner-remove recovers focus off body and clears --promo-banner-h",
        !afterRemoveKey.bannerPresent &&
          !afterRemoveKey.activeIsBody &&
          afterRemoveKey.propH === "" &&
          afterRemoveKey.staged === null,
        JSON.stringify(afterRemoveKey)
      );
      await pdpPage.close();
    }

    // ------------------------------------------------------------------
    // 12. Overlay hiding (cart drawer, wishlist drawer, filter sheet, mobile nav)
    //     and light/dark theme surface contrast, button borders, and hover states
    // ------------------------------------------------------------------
    console.log(
      "\n[12] Promo banner hides behind overlays and preserves light-theme contrast/hover"
    );
    {
      state.promos.WELCOME10 = { kind: "percent", percentOff: 10, minimumAmountCents: 0 };
      const page = await newPage(browser, base, state, 1280);
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
      await page.goto(base + "/shop.html?promo=WELCOME10", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await page.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });

      const readBannerVisibility = () =>
        page.evaluate(() => {
          const b = document.getElementById("yl-promo-banner");
          if (!b) return { present: false };
          const cs = getComputedStyle(b);
          return {
            present: true,
            opacity: cs.opacity,
            visibility: cs.visibility,
            pointerEvents: cs.pointerEvents,
            staged: sessionStorage.getItem("yl_pending_welcome_promo")
          };
        });

      const isHidden = (v) =>
        v.present && v.opacity === "0" && v.visibility === "hidden" && v.pointerEvents === "none";
      const isVisible = (v) =>
        v.present && v.opacity === "1" && v.visibility === "visible" && v.pointerEvents !== "none";

      // 12a. Desktop dark mode hover feedback on Remove & Dismiss buttons
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-theme", "dark");
      });
      await page.hover("#yl-promo-banner .yl-promo-banner-remove");
      const darkHoverRemove = await page.evaluate(() => {
        const btn = document.querySelector("#yl-promo-banner .yl-promo-banner-remove");
        const cs = getComputedStyle(btn);
        return { color: cs.color, borderColor: cs.borderColor };
      });
      check(
        "12: dark mode .yl-promo-banner-remove:hover applies --whiskey (#d69b5c)",
        darkHoverRemove.color === "rgb(214, 155, 92)" &&
          darkHoverRemove.borderColor === "rgb(214, 155, 92)",
        JSON.stringify(darkHoverRemove)
      );

      // 12b. Light theme surface, code badge contrast, button borders, and hover states
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-theme", "light");
      });
      // Move mouse away before reading resting light-mode styles
      await page.mouse.move(10, 10);
      const lightMetrics = await page.evaluate(() => {
        const parseRgb = (s) => {
          const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const composite = (fg, bg) => {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a)
          ];
        };
        const relLum = ([r, g, b]) => {
          const lin = (c) => {
            const v = c / 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        };
        const contrast = (c1, c2) => {
          const l1 = relLum(c1);
          const l2 = relLum(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const banner = document.getElementById("yl-promo-banner");
        const code = banner.querySelector(".yl-promo-banner-code");
        const removeBtn = banner.querySelector(".yl-promo-banner-remove");
        const dismissBtn = banner.querySelector(".yl-promo-banner-dismiss");
        const bCs = getComputedStyle(banner);
        const cCs = getComputedStyle(code);
        const rCs = getComputedStyle(removeBtn);
        const dCs = getComputedStyle(dismissBtn);

        const bg = parseRgb(bCs.backgroundColor);
        const fg = parseRgb(bCs.color);
        const codeFg = parseRgb(cCs.color);
        const codeBgRaw = parseRgb(cCs.backgroundColor);
        const codeBg = codeBgRaw ? composite(codeBgRaw, bg) : bg;
        const removeBorder = parseRgb(rCs.borderTopColor);
        const dismissBorder = parseRgb(dCs.borderTopColor);

        return {
          bannerBg: bCs.backgroundColor,
          bannerColor: bCs.color,
          textContrast: Number(contrast(fg, bg).toFixed(2)),
          codeColor: cCs.color,
          codeContrast: Number(contrast(codeFg, codeBg).toFixed(2)),
          removeBorder: rCs.borderTopColor,
          dismissBorder: dCs.borderTopColor,
          removeBorderContrast: Number(contrast(removeBorder, bg).toFixed(2)),
          dismissBorderContrast: Number(contrast(dismissBorder, bg).toFixed(2))
        };
      });
      check(
        "12: light mode #yl-promo-banner uses light --ink-2 surface, dark --paper text (>=4.5:1), --whiskey code (>=4.5:1), and --control-border buttons (>=3:1)",
        lightMetrics.bannerBg === "rgb(241, 233, 216)" &&
          lightMetrics.bannerColor === "rgb(34, 26, 20)" &&
          lightMetrics.textContrast >= 4.5 &&
          lightMetrics.codeColor === "rgb(127, 74, 19)" &&
          lightMetrics.codeContrast >= 4.5 &&
          lightMetrics.removeBorder === "rgb(135, 112, 82)" &&
          lightMetrics.dismissBorder === "rgb(135, 112, 82)" &&
          lightMetrics.removeBorderContrast >= 3 &&
          lightMetrics.dismissBorderContrast >= 3,
        JSON.stringify(lightMetrics)
      );

      await page.hover("#yl-promo-banner .yl-promo-banner-remove");
      const lightHoverRemove = await page.evaluate(() => {
        const btn = document.querySelector("#yl-promo-banner .yl-promo-banner-remove");
        const cs = getComputedStyle(btn);
        return { color: cs.color, borderColor: cs.borderColor };
      });
      await page.hover("#yl-promo-banner .yl-promo-banner-dismiss");
      const lightHoverDismiss = await page.evaluate(() => {
        const btn = document.querySelector("#yl-promo-banner .yl-promo-banner-dismiss");
        const cs = getComputedStyle(btn);
        return { color: cs.color, borderColor: cs.borderColor };
      });
      check(
        "12: light mode :hover applies --whiskey (#7f4a13) to .yl-promo-banner-remove and .yl-promo-banner-dismiss",
        lightHoverRemove.color === "rgb(127, 74, 19)" &&
          lightHoverRemove.borderColor === "rgb(127, 74, 19)" &&
          lightHoverDismiss.color === "rgb(127, 74, 19)" &&
          lightHoverDismiss.borderColor === "rgb(127, 74, 19)",
        JSON.stringify({ lightHoverRemove, lightHoverDismiss })
      );

      // 12c. Cart Drawer hides banner while open and restores visibility on close
      await page.evaluate(() => window.YLCart.open());
      await page.waitForFunction(
        () => {
          const d = document.getElementById("yl-cart-drawer");
          return d && (d.matches?.(":popover-open") || d.getAttribute("data-open") === "true");
        },
        { timeout: 5000 }
      );
      const duringCart = await readBannerVisibility();
      await page.evaluate(() => window.YLCart.close());
      await page.waitForFunction(
        () => {
          const d = document.getElementById("yl-cart-drawer");
          return !d || (!d.matches?.(":popover-open") && d.getAttribute("data-open") !== "true");
        },
        { timeout: 5000 }
      );
      const afterCart = await readBannerVisibility();
      check(
        "12: Cart Drawer hides #yl-promo-banner when open and restores it with staged code on close",
        isHidden(duringCart) && isVisible(afterCart) && afterCart.staged === "WELCOME10",
        JSON.stringify({ duringCart, afterCart })
      );

      // 12d. Wishlist Drawer hides banner while open and restores visibility on close
      await page.click(".wish-toggle");
      await page.waitForSelector(".wish-drawer.open", { timeout: 5000 });
      const duringWish = await readBannerVisibility();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".wish-drawer.open"), {
        timeout: 5000
      });
      const afterWish = await readBannerVisibility();
      check(
        "12: Wishlist Drawer hides #yl-promo-banner when open and restores it with staged code on close",
        isHidden(duringWish) && isVisible(afterWish) && afterWish.staged === "WELCOME10",
        JSON.stringify({ duringWish, afterWish })
      );

      // 12e. Tablet/mobile (768x1024): Filter Sheet and Mobile Nav hide banner while open
      await page.setViewport({ width: 768, height: 1024, deviceScaleFactor: 1 });
      await page.waitForSelector("#shopFilterOpenBtn", { visible: true, timeout: 5000 });
      await page.click("#shopFilterOpenBtn");
      await page.waitForSelector("dialog.shop-filter-sheet[open]", { timeout: 5000 });
      const duringFilter = await readBannerVisibility();
      await page.evaluate(() => document.getElementById("shopFilterSheetClose")?.click());
      await page.waitForFunction(() => !document.querySelector("dialog.shop-filter-sheet[open]"), {
        timeout: 5000
      });
      const afterFilter = await readBannerVisibility();
      check(
        "12: Filter Sheet hides #yl-promo-banner when open and restores it with staged code on close",
        isHidden(duringFilter) && isVisible(afterFilter) && afterFilter.staged === "WELCOME10",
        JSON.stringify({ duringFilter, afterFilter })
      );

      await page.click(".nav-toggle");
      await page.waitForSelector(".nav-links.open", { timeout: 5000 });
      const duringNav = await readBannerVisibility();
      await page.click(".nav-toggle");
      await page.waitForFunction(() => !document.querySelector(".nav-links.open"), {
        timeout: 5000
      });
      const afterNav = await readBannerVisibility();
      check(
        "12: Mobile Nav hides #yl-promo-banner when open and restores it with staged code on close",
        isHidden(duringNav) && isVisible(afterNav) && afterNav.staged === "WELCOME10",
        JSON.stringify({ duringNav, afterNav })
      );

      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`promo-code-drawer.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN promo-code-drawer.browser.test.js:", err);
  process.exit(1);
});

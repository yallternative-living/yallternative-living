/**
 * @fileoverview Drives orders.html -- the passwordless order history -- in a
 * real browser with the Worker mocked at the network layer.
 *
 * The Worker is not in this test (scripts/worker-orders.test.js covers it);
 * every `/api/orders*` request is intercepted by Puppeteer and answered from
 * a scenario, so this suite is about what the PAGE does with each answer:
 *
 *   1. The form: JavaScript enables the button, a bad address is refused
 *      before any request, a good one is POSTed as `{email}` and the page
 *      then shows the CMS confirmation with the form gone.
 *   2. Neutrality: the DOM after "known address" and "unknown address" is
 *      byte-identical -- the page can't tell, so neither can anyone reading
 *      over a shoulder.
 *   3. `?token=`: the token is scrubbed from the address bar, the list is
 *      requested with it, and every field the Worker sends is painted --
 *      date, items with quantities and unit prices, total, status words,
 *      tracking link (http(s) only), points balance -- with no address
 *      anywhere on the page.
 *   4. Reorder puts the reorderable lines into the REAL cart (cart.js) with
 *      their quantity and option, skips the gift card, and opens the drawer.
 *   5. A used/expired token (403) explains itself and leaves the form up;
 *      the CMS switch off hides the form and shows the contact hand-off.
 *
 * Run: node scripts/orders-page.browser.test.js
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

/* The real catalog decides what is reorderable: a variant-bearing product
   with an in-stock option, and a plain in-stock product. */
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
const variantProduct = catalog.products.find(
  (p) =>
    p.inStock !== false &&
    p.variants &&
    Array.isArray(p.variants.options) &&
    p.variants.options.length
);
const liveOption = variantProduct && variantProduct.variants.options.find((o) => !o.soldOut);
const plainProduct = catalog.products.find(
  (p) =>
    p.inStock !== false &&
    p.id !== "gift-card" &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
);

const ORDERS = {
  orders: [
    {
      sessionId: "cs_test_newest",
      placedAt: 1757400000,
      amountTotalCents: 6250,
      currency: "usd",
      status: "shipped",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
      items: [
        {
          name: `${variantProduct.name} (${liveOption.label})`,
          quantity: 2,
          unitCents: Math.round(variantProduct.price * 100),
          productId: variantProduct.id,
          variant: liveOption.label,
          kind: "product",
          reorderable: true
        },
        {
          name: plainProduct.name,
          quantity: 1,
          unitCents: Math.round(plainProduct.price * 100),
          productId: plainProduct.id,
          variant: "",
          kind: "product",
          reorderable: true
        },
        {
          name: "Digital Gift Card ($25.00)",
          quantity: 1,
          unitCents: 2500,
          productId: "gift-card",
          variant: "Preset $25",
          kind: "gift-card",
          reorderable: false
        }
      ]
    },
    {
      sessionId: "cs_test_older",
      placedAt: 1751000000,
      amountTotalCents: 1800,
      currency: "usd",
      status: "processing",
      trackingUrl: "javascript:alert(1)",
      items: [
        {
          name: "Something Discontinued",
          quantity: 1,
          unitCents: 1800,
          productId: "no-such-product",
          variant: "",
          kind: "product",
          reorderable: true
        }
      ]
    }
  ],
  loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
  claims: [],
  claimToken: "v1.mock-claim-session-token.sig"
};

/**
 * A page whose /api/orders* calls are answered from `scenario` and whose
 * other off-origin requests are blocked (chat, analytics). `scenario.content`
 * rewrites content-data.js so the CMS switch can be flipped per scenario.
 */
async function pageWith(browser, base, scenario) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (scenario && scenario.mobile) {
    await applyPuppeteerMobileViewport(page, scenario.mobile === true ? "iphone" : scenario.mobile);
  }
  const seen = {
    link: [],
    codeRequest: [],
    codeVerify: [],
    list: [],
    claims: [],
    changeRequests: [],
    giftCardResends: [],
    emailPreferences: [],
    giftCardUpdates: [],
    orderStatus: [],
    loyaltyRedeem: [],
    loyaltyBalance: [],
    receiptTotals: [],
    subActions: [],
    reviews: [],
    analytics: []
  };
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    // Scripts load as /assets/js/x.js?v=2.0 -- match on the path alone.
    const pathname = url.startsWith(base) ? url.slice(base.length).split("?")[0] : null;
    const respond = (status, body) =>
      req
        .respond({
          status,
          contentType: "application/json",
          headers: { "Cache-Control": "no-store" },
          body: JSON.stringify(body)
        })
        .catch(() => {});
    if (pathname === "/api/order-status" && scenario.orderStatus) {
      seen.orderStatus.push({
        method: req.method(),
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.orderStatus === "function"
          ? scenario.orderStatus({
              method: req.method(),
              body: req.postData() || ""
            })
          : scenario.orderStatus;
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/request-link") {
      seen.link.push({ method: req.method(), body: req.postData() || "" });
      const answer =
        typeof scenario.link === "function"
          ? scenario.link({ method: req.method(), body: req.postData() || "" })
          : scenario.link || { status: 200, body: { ok: true, message: "neutral" } };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/request-code") {
      seen.codeRequest.push({ method: req.method(), body: req.postData() || "" });
      const answer =
        typeof scenario.codeRequest === "function"
          ? scenario.codeRequest({ method: req.method(), body: req.postData() || "" })
          : scenario.codeRequest || { status: 200, body: { ok: true, message: "neutral" } };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/verify-code") {
      seen.codeVerify.push({ method: req.method(), body: req.postData() || "" });
      const answer =
        typeof scenario.codeVerify === "function"
          ? scenario.codeVerify({ method: req.method(), body: req.postData() || "" })
          : scenario.codeVerify || {
              status: 200,
              body: { ok: true, sessionToken: "v1.otp-session-token.sig", expiresAt: 1900000000 }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/email-preferences") {
      const postBody = req.postData() || "";
      seen.emailPreferences.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: postBody
      });
      const answer =
        typeof scenario.emailPreferences === "function"
          ? scenario.emailPreferences({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: postBody
            })
          : scenario.emailPreferences || {
              status: 200,
              body: {
                ok: true,
                emailPreferences: {
                  bounced: false,
                  manualSuppressed: false,
                  topics: { lifecycle: true, restock: true, market: true, birthday: true }
                }
              }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/claims") {
      seen.claims.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer = scenario.claims || {
        status: 200,
        body: {
          ok: true,
          reference: "YL-RC-TEST-1234",
          emailed: true,
          claim: {
            id: "YL-RC-TEST-1234",
            sessionId: "cs_test_newest",
            claimType: "exchange",
            resolution: "exchange",
            items: [{ name: plainProduct.name, quantity: 1 }],
            photoCount: 0,
            status: "submitted"
          }
        }
      };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/review") {
      const postBody = req.postData() || "";
      seen.reviews.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: postBody
      });
      const answer =
        typeof scenario.review === "function"
          ? scenario.review({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: postBody
            })
          : scenario.review || { status: 200, body: { ok: true, sent: true, d1Verified: true } };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/change-request") {
      seen.changeRequests.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.changeRequest === "function"
          ? scenario.changeRequest({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: req.postData() || ""
            })
          : scenario.changeRequest || {
              status: 201,
              body: {
                ok: true,
                reference: "YL-CR-TEST-5678",
                emailed: true,
                changeRequest: {
                  id: "YL-CR-TEST-5678",
                  sessionId: "cs_test_processing_clean",
                  requestType: "edit_address",
                  status: "pending",
                  createdAt: 1760000000
                }
              }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/gift-card-resend") {
      seen.giftCardResends.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.giftCardResend === "function"
          ? scenario.giftCardResend({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: req.postData() || ""
            })
          : scenario.giftCardResend || {
              status: 200,
              body: { ok: true, action: "resent" }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/gift-card-update") {
      seen.giftCardUpdates.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.giftCardUpdate === "function"
          ? scenario.giftCardUpdate({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: req.postData() || ""
            })
          : scenario.giftCardUpdate || {
              status: 200,
              body: { ok: true }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/loyalty/redeem") {
      seen.loyaltyRedeem.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.loyaltyRedeem === "function"
          ? scenario.loyaltyRedeem({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: req.postData() || ""
            })
          : scenario.loyaltyRedeem || { status: 403, body: { error: "Unauthenticated" } };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/loyalty-balance") {
      seen.loyaltyBalance.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.loyaltyBalance === "function"
          ? scenario.loyaltyBalance({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: req.postData() || ""
            })
          : scenario.loyaltyBalance || { status: 404, body: { error: "Not mocked" } };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/receipt-totals") {
      const postBody = req.postData() || "";
      seen.receiptTotals.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: postBody
      });
      const answer =
        typeof scenario.receiptTotals === "function"
          ? scenario.receiptTotals({
              method: req.method(),
              auth: req.headers().authorization || "",
              body: postBody
            })
          : scenario.receiptTotals || {
              status: 200,
              body: {
                ok: true,
                cached: false,
                amountSubtotalCents: 4000,
                amountDiscountCents: 0,
                discountCode: null,
                giftCardAppliedCents: 0,
                amountShippingCents: 500,
                amountTaxCents: 0,
                amountTotalCents: 4500
              }
            };
      return respond(answer.status, answer.body);
    }
    if ((pathname && pathname.startsWith("/porch-light/")) || /umami|plausible/i.test(url)) {
      seen.analytics.push(url);
    }
    if (pathname === "/api/orders/subscriptions") {
      const answer =
        typeof scenario.subscriptions === "function"
          ? scenario.subscriptions()
          : scenario.subscriptions || {
              status: 200,
              body: { ok: true, subscriptions: [], canOpenBillingPortal: false }
            };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/api/orders/billing-portal") {
      seen.subActions.push({
        method: req.method(),
        pathname,
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.billingPortal === "function"
          ? scenario.billingPortal({
              method: req.method(),
              pathname,
              auth: req.headers().authorization || ""
            })
          : scenario.billingPortal || {
              status: 200,
              body: { ok: true, url: `${base}/orders.html#portal` }
            };
      return respond(answer.status, answer.body);
    }
    if (
      pathname &&
      /^\/api\/orders\/subscriptions\/[^/]+\/(skip|cadence|pause|resume|quantity|order-now|swap|add-addon|remove-addon|apply-reward)$/.test(
        pathname
      )
    ) {
      const postBody = req.postData() || "";
      seen.subActions.push({
        method: req.method(),
        pathname,
        auth: req.headers().authorization || "",
        body: postBody
      });
      const answer =
        typeof scenario.subscriptionAction === "function"
          ? scenario.subscriptionAction({
              method: req.method(),
              pathname,
              auth: req.headers().authorization || "",
              body: postBody
            })
          : { status: 200, body: { ok: true, subscription: {} } };
      return respond(answer.status, answer.body);
    }
    if (pathname && pathname.startsWith("/api/orders")) {
      const headers = req.headers();
      seen.list.push({
        method: req.method(),
        url: url.slice(base.length),
        authorization: headers.authorization || ""
      });
      const answer =
        typeof scenario.list === "function"
          ? scenario.list({ method: req.method(), url: url.slice(base.length), headers })
          : scenario.list || { status: 200, body: ORDERS };
      return respond(answer.status, answer.body);
    }
    if (pathname === "/assets/js/content-data.js" && scenario.content) {
      const src = fs.readFileSync(path.join(ROOT, "assets/js/content-data.js"), "utf8");
      const patched = src.replace(
        /"enableOrderHistory":\s*(true|false)/,
        `"enableOrderHistory": ${scenario.content.enableOrderHistory}`
      );
      return req
        .respond({ status: 200, contentType: "text/javascript; charset=utf-8", body: patched })
        .catch(() => {});
    }
    if (pathname === "/assets/js/events-data.js" && scenario.events) {
      return req
        .respond({
          status: 200,
          contentType: "text/javascript; charset=utf-8",
          body: `window.YL_EVENTS = ${JSON.stringify(scenario.events)};`
        })
        .catch(() => {});
    }
    if (typeof scenario.onRequest === "function" && scenario.onRequest(req, pathname)) {
      return;
    }
    const local = pathname !== null || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  return { page, context, seen, pageErrors };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await page.evaluate(fn);
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(60);
  }
}

async function clickOrderLookupSubmit(page, timeoutMs = 4000) {
  await waitFor(
    page,
    () => {
      const btn = document.getElementById("orderLookupSubmitBtn");
      return Boolean(btn && !btn.disabled);
    },
    timeoutMs
  );
  await page.$eval("#orderLookupSubmitBtn", (el) =>
    el.scrollIntoView({ behavior: "instant", block: "center" })
  );
  await page.click("#orderLookupSubmitBtn");
}

async function formSnapshot(page) {
  return page.evaluate(() => {
    const card = document.getElementById("ordersRequestCard");
    const form = document.getElementById("ordersRequestForm");
    const confirm = document.getElementById("ordersRequestConfirm");
    const result = document.getElementById("ordersResultSection");
    return {
      cardHidden: !!(card && card.hidden),
      formHidden: !!(form && form.hidden),
      confirmHidden: !!(confirm && confirm.hidden),
      confirmText: confirm ? confirm.textContent.trim() : "",
      resultHidden: !!(result && result.hidden),
      mainHtml: document.getElementById("main-content").innerHTML
    };
  });
}

async function main() {
  check(
    "control: the catalog has a variant product with a live option",
    !!(variantProduct && liveOption)
  );
  check("control: the catalog has a plain in-stock product", !!plainProduct);
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`\n=== orders.html (${base}) ===\n`);

  const browser = await launchBrowser({
    errorGuard: {
      ignoreFailedRequests: [
        /\/assets\/js\/orders-claim-drawer\.js(?:$|\?)/,
        /\/assets\/js\/orders-gift-receipt\.js(?:$|\?)/,
        /\/assets\/js\/orders-subscriptions-swap\.js(?:$|\?)/,
        /\/assets\/js\/orders-subscriptions-actions\.js(?:$|\?)/,
        /\/assets\/js\/products-data\.js(?:$|\?)/
      ]
    }
  });

  try {
    /* ------------------------------------------------------------ 1 + 2 */
    console.log("Scenario 1: the email form, and its one answer");
    const known = await pageWith(browser, base, {});
    await known.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    const enabled = await waitFor(
      known.page,
      () => !document.getElementById("ordersRequestBtn").disabled
    );
    check("JavaScript enables the submit button (it ships disabled for the no-JS case)", !!enabled);
    const initial = await formSnapshot(known.page);
    check("the result panel starts hidden", initial.resultHidden && initial.confirmHidden);
    check(
      "the page is noindexed",
      await known.page.evaluate(() =>
        /noindex/.test((document.querySelector('meta[name="robots"]') || {}).content || "")
      )
    );

    await known.page.type("#ordersEmailInput", "not-an-address");
    await known.page.click("#ordersRequestBtn");
    await sleep(150);
    const badState = await known.page.evaluate(() => ({
      error: document.getElementById("ordersRequestError").hidden,
      text: document.getElementById("ordersRequestError").textContent
    }));
    check(
      "a bad address is refused on the page",
      badState.error === false && badState.text.length > 0
    );
    check(
      "and NO request leaves the browser for it",
      known.seen.codeRequest.length === 0 && known.seen.link.length === 0
    );

    await known.page.evaluate(() => {
      document.getElementById("ordersEmailInput").value = "Buyer@Example.com";
    });
    await known.page.click("#ordersRequestBtn");
    const confirmed = await waitFor(
      known.page,
      () => !document.getElementById("ordersRequestConfirm").hidden
    );
    check("a good address shows the confirmation", !!confirmed);
    check(
      "exactly one POST went to /api/orders/request-code",
      known.seen.codeRequest.length === 1 &&
        known.seen.codeRequest[0].method === "POST" &&
        known.seen.link.length === 0
    );
    let posted = null;
    try {
      posted = JSON.parse(known.seen.codeRequest[0].body);
    } catch {
      posted = null;
    }
    check(
      "with the address as JSON {email}",
      !!posted && posted.email === "Buyer@Example.com" && Object.keys(posted).length === 1,
      JSON.stringify(posted)
    );
    const afterKnown = await formSnapshot(known.page);
    check("the email form is hidden once the code is requested", afterKnown.formHidden);
    check(
      "the 6-digit code verification form is visible",
      await known.page.evaluate(() => !document.getElementById("ordersVerifyForm").hidden)
    );
    const content = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    check(
      "the confirmation is the CMS wording, not the Worker's",
      afterKnown.confirmText === content.orders.confirmation.replace(/\s+/g, " ").trim(),
      afterKnown.confirmText
    );
    check(
      "the error box is cleared",
      await known.page.evaluate(() => document.getElementById("ordersRequestError").hidden)
    );
    check("no page errors", known.pageErrors.length === 0, known.pageErrors.join(" | "));
    await known.context.close();

    // The same flow for an address the (mocked) Worker knows nothing about.
    const unknown = await pageWith(browser, base, {
      codeRequest: { status: 200, body: { ok: true, message: "different worker copy" } }
    });
    await unknown.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    await waitFor(unknown.page, () => !document.getElementById("ordersRequestBtn").disabled);
    // Same keystrokes as the known flow (a refused address first), so the only
    // difference between the two runs is what the Worker knew.
    await unknown.page.type("#ordersEmailInput", "not-an-address");
    await unknown.page.click("#ordersRequestBtn");
    await sleep(150);
    await unknown.page.evaluate(() => {
      document.getElementById("ordersEmailInput").value = "stranger@example.com";
    });
    await unknown.page.click("#ordersRequestBtn");
    await waitFor(unknown.page, () => !document.getElementById("ordersRequestConfirm").hidden);
    const afterUnknown = await formSnapshot(unknown.page);
    const strip = (s) => s.mainHtml.replace(/value="[^"]*"/g, "");
    check(
      "NEUTRALITY: the page after an unknown address is byte-identical to the page after a known one",
      strip(afterUnknown) === strip(afterKnown)
    );
    await unknown.context.close();

    // And a bounced address produces the exact same DOM as well.
    const bounced = await pageWith(browser, base, {
      codeRequest: { status: 200, body: { ok: true, message: "bounced neutral" } }
    });
    await bounced.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    await waitFor(bounced.page, () => !document.getElementById("ordersRequestBtn").disabled);
    await bounced.page.type("#ordersEmailInput", "not-an-address");
    await bounced.page.click("#ordersRequestBtn");
    await waitFor(bounced.page, () => !document.getElementById("ordersRequestError").hidden);
    await bounced.page.evaluate(() => {
      document.getElementById("ordersEmailInput").value = "bounced@example.com";
    });
    await bounced.page.click("#ordersRequestBtn");
    await waitFor(bounced.page, () => !document.getElementById("ordersRequestConfirm").hidden);
    const afterBounced = await formSnapshot(bounced.page);
    check(
      "NEUTRALITY: the page after a bounced address is byte-identical to the page after a known one",
      strip(afterBounced) === strip(afterKnown)
    );
    await bounced.context.close();

    // A rate limit is the one thing the page does say.
    const limited = await pageWith(browser, base, {
      codeRequest: { status: 429, body: { error: "slow" } }
    });
    await limited.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    await waitFor(limited.page, () => !document.getElementById("ordersRequestBtn").disabled);
    await limited.page.evaluate(() => {
      document.getElementById("ordersEmailInput").value = "buyer@example.com";
    });
    await limited.page.click("#ordersRequestBtn");
    const limitText = await waitFor(limited.page, () => {
      const e = document.getElementById("ordersRequestError");
      return !e.hidden && e.textContent;
    });
    check(
      "a 429 is explained and the form stays",
      /ten minutes/i.test(limitText || "") && !(await formSnapshot(limited.page)).formHidden
    );
    await limited.context.close();

    /* ------------------------------------------------------------ 3 + 4 */
    console.log("\nScenario 2: the emailed link opens the list");
    const list = await pageWith(browser, base, {});
    await list.page.goto(`${base}/orders.html?token=v1.payload.signature`, {
      waitUntil: "networkidle2"
    });
    const painted = await waitFor(
      list.page,
      () => document.querySelectorAll(".orders-card").length === 2
    );
    check("two order cards are painted", !!painted);
    check(
      "the list was requested ONCE, by GET, with the token",
      list.seen.list.length === 1 &&
        list.seen.list[0].method === "GET" &&
        list.seen.list[0].url === "/api/orders?token=v1.payload.signature",
      JSON.stringify(list.seen.list)
    );
    check(
      "THE TOKEN IS SCRUBBED FROM THE ADDRESS BAR",
      (await list.page.evaluate(() => window.location.search)) === ""
    );
    check("the email form is gone", (await formSnapshot(list.page)).cardHidden);

    const dom = await list.page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".orders-card"));
      return {
        heading: document.querySelector(".orders-list-heading").textContent.trim(),
        bodyText: document.body.innerText,
        cards: cards.map((c) => ({
          title: c.querySelector(".orders-card-title").textContent.trim(),
          status: c.querySelector(".orders-status").textContent.trim(),
          items: Array.from(c.querySelectorAll(".orders-item")).map((li) =>
            li.textContent.replace(/\s+/g, " ").trim()
          ),
          total: (c.querySelector(".orders-total") || {}).textContent || "",
          track: c.querySelector("a.btn")
            ? {
                href: c.querySelector("a.btn").getAttribute("href"),
                rel: c.querySelector("a.btn").getAttribute("rel"),
                target: c.querySelector("a.btn").getAttribute("target")
              }
            : null,
          statusLink: (c.querySelector(".orders-status-link") || {}).getAttribute
            ? c.querySelector(".orders-status-link").getAttribute("href")
            : null,
          reorder: !!c.querySelector(".orders-reorder-btn")
        })),
        loyalty: (document.querySelector(".orders-loyalty-balance") || {}).textContent || ""
      };
    });
    check("the heading counts the orders", /2 orders/.test(dom.heading), dom.heading);
    check(
      "newest first",
      /2025|2026/.test(dom.cards[0].title) && dom.cards[0].statusLink.includes("cs_test_newest"),
      dom.cards[0].title
    );
    check("the date is rendered", /Placed .*\d{4}/.test(dom.cards[0].title), dom.cards[0].title);
    check(
      "shipped reads Shipped; processing reads the packing line",
      dom.cards[0].status === "Shipped" && /packed/i.test(dom.cards[1].status)
    );
    check(
      "every item shows quantity and unit price",
      dom.cards[0].items.length === 3 &&
        dom.cards[0].items.every((t) => /× \d+ · \$[\d.]+ each/.test(t)),
      JSON.stringify(dom.cards[0].items)
    );
    check("the gift-card line is listed too", /Gift Card/.test(dom.cards[0].items[2]));
    check(
      "the total is shown as money",
      /Total: \$62\.50/.test(dom.cards[0].total),
      dom.cards[0].total
    );
    check(
      "the tracking link is a real, safe link",
      !!dom.cards[0].track &&
        dom.cards[0].track.href.startsWith("https://tools.usps.com/") &&
        /noopener/.test(dom.cards[0].track.rel) &&
        dom.cards[0].track.target === "_blank"
    );
    check("a javascript: tracking link is NOT rendered", dom.cards[1].track === null);
    check(
      "each card links to orders.html receipt lookup with its reference",
      dom.cards[0].statusLink === "orders.html?session_id=cs_test_newest"
    );
    check(
      "each card has a Reorder button",
      dom.cards.every((c) => c.reorder)
    );
    check("the points balance is shown", /40/.test(dom.loyalty), dom.loyalty);
    check(
      "NO ADDRESS ANYWHERE ON THE PAGE",
      !/@/.test(dom.bodyText.replace(/(?:orders|hello)@yallternativeliving\.com/g, ""))
    );
    check("no page errors", list.pageErrors.length === 0, list.pageErrors.join(" | "));

    // Reorder: into the real cart.
    await list.page.evaluate(() => {
      try {
        localStorage.removeItem("yl-cart-v1");
      } catch {
        /* ignore */
      }
      if (window.YLCart) window.YLCart.clear();
    });
    await list.page.click(".orders-card:first-child .orders-reorder-btn");
    const cartItems = await waitFor(list.page, () => {
      const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
      return items.length ? JSON.stringify(items) : null;
    });
    const parsed = cartItems ? JSON.parse(cartItems) : [];
    check(
      "Reorder puts the two product lines in the cart, not the gift card",
      parsed.length === 2,
      cartItems
    );
    const variantLine = parsed.find((i) => i.id === variantProduct.id);
    const plainLine = parsed.find((i) => i.id === plainProduct.id);
    check(
      "with the quantity and option that were bought",
      !!variantLine && variantLine.qty === 2 && variantLine.variantLabel === liveOption.label,
      JSON.stringify(variantLine)
    );
    check(
      "and the live catalog price, not a number from the server",
      !!plainLine && plainLine.qty === 1 && plainLine.price === plainProduct.price,
      JSON.stringify(plainLine)
    );
    const note = await list.page.evaluate(
      () => document.querySelector(".orders-card:first-child .orders-reorder-note").textContent
    );
    check(
      "the page says what went in and what was skipped",
      /Added|added/.test(note) && /1 could not/.test(note),
      note
    );
    const drawerOpen = await waitFor(
      list.page,
      () => {
        const d = document.getElementById("yl-cart-drawer");
        return (
          !!d &&
          (d.matches(":popover-open") ||
            d.getAttribute("data-open") === "true" ||
            d.classList.contains("open"))
        );
      },
      3000
    );
    check("the cart drawer opens", !!drawerOpen);

    // The second card's only line is not in the catalog any more.
    await list.page.evaluate(() => window.YLCart && window.YLCart.close && window.YLCart.close());
    await list.page.click(".orders-card:nth-child(2) .orders-reorder-btn");
    const note2 = await waitFor(list.page, () => {
      const n = document.querySelector(".orders-card:nth-child(2) .orders-reorder-note");
      return n && !n.hidden && n.textContent;
    });
    check(
      "a line that is no longer sold is explained, not added",
      /Nothing from this order/i.test(note2 || ""),
      note2
    );
    check(
      "and the cart is unchanged",
      (await list.page.evaluate(() => window.YLCart.items().length)) === 2
    );
    /* A refresh after the list: the token is spent and gone from the URL,
       so the page is the bare form again. It has to say why (orders.js's
       header has promised this note since the page was written; nothing
       rendered it). */
    await list.page.reload({ waitUntil: "networkidle2" });
    const spentText = await waitFor(list.page, () => {
      const n = document.querySelector(".orders-notice");
      return n && n.textContent;
    });
    check(
      "a refresh after the list explains the link was single-use",
      /one use|opened your orders once/i.test(spentText || ""),
      spentText
    );
    check(
      "and offers the form to ask for a fresh link",
      !(await formSnapshot(list.page)).cardHidden
    );
    check(
      "without asking the Worker for the list again",
      list.seen.list.length === 1,
      String(list.seen.list.length)
    );
    await list.context.close();

    /* ---------------------------------------------------------------- 5 */
    console.log("\nScenario 3: a used link, and the switch");
    const used = await pageWith(browser, base, {
      list: { status: 403, body: { error: "That link is not valid any more." } }
    });
    /* A phone-sized viewport, set before the load (changing isMobile
       afterwards reloads the page, and the token is single-use). */
    await used.page.setViewport({ width: 375, height: 667, isMobile: true, hasTouch: true });
    await used.page.goto(`${base}/orders.html?token=v1.old.old`, { waitUntil: "networkidle2" });
    const usedText = await waitFor(used.page, () => {
      const n = document.querySelector(".orders-notice");
      return n && n.textContent;
    });
    check(
      "a 403 says the link expired or was used",
      /expired|already used/i.test(usedText || ""),
      usedText
    );
    check("and the form is still there to ask again", !(await formSnapshot(used.page)).cardHidden);
    /* The notice used to render UNDER the email card: at 375x667 it sat at
       y=728, off the screen, while its own words said "ask for a fresh one
       below". Measured on a phone-sized viewport, because that is where it
       was invisible. */
    const usedLayout = await used.page.evaluate(() => {
      const notice = document.querySelector(".orders-notice");
      const card = document.getElementById("ordersRequestCard");
      if (!notice || !card) return null;
      window.scrollTo(0, 0);
      const n = notice.getBoundingClientRect();
      return {
        noticeTop: n.top,
        noticeBottom: n.bottom,
        cardTop: card.getBoundingClientRect().top,
        viewport: window.innerHeight,
        focused: document.activeElement === notice
      };
    });
    check("the notice and the card were both found to measure", !!usedLayout);
    check(
      "the used-link notice sits ABOVE the email card",
      !!usedLayout && usedLayout.noticeBottom <= usedLayout.cardTop,
      JSON.stringify(usedLayout)
    );
    check(
      "and is on the first screen of a 375x667 phone",
      !!usedLayout && usedLayout.noticeTop >= 0 && usedLayout.noticeBottom <= usedLayout.viewport,
      JSON.stringify(usedLayout)
    );
    check("and holds focus, so the form is the next stop", !!usedLayout && usedLayout.focused);
    check(
      "the token was still scrubbed",
      (await used.page.evaluate(() => window.location.search)) === ""
    );
    await used.context.close();

    const off = await pageWith(browser, base, { content: { enableOrderHistory: false } });
    await off.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    const offText = await waitFor(off.page, () => {
      const n = document.querySelector(".orders-notice");
      return n && n.textContent;
    });
    check(
      "with enableOrderHistory off the page shows the hand-off",
      /switched off/i.test(offText || ""),
      offText
    );
    const offState = await formSnapshot(off.page);
    check("and hides the form", offState.cardHidden);
    check(
      "with an email link to fall back on",
      await off.page.evaluate(() => !!document.querySelector('.orders-notice a[href^="mailto:"]'))
    );
    check("and requests nothing", off.seen.link.length === 0 && off.seen.list.length === 0);
    await off.context.close();

    /* ------------------------------------------------------------ 6: tab session */
    console.log("\nScenario 4: tab-scoped session persists across refresh and Back");
    let expireSession = false;
    const SESSION_TOKEN = "v1.sessionPayload.sessionSig";
    const tabSession = await pageWith(browser, base, {
      list: ({ url, headers }) => {
        if (url === "/api/orders?token=v1.magic.sig") {
          return { status: 200, body: { ...ORDERS, sessionToken: SESSION_TOKEN } };
        }
        if (headers.authorization === `Bearer ${SESSION_TOKEN}`) {
          if (expireSession) {
            return { status: 403, body: { error: "That link is not valid any more." } };
          }
          return { status: 200, body: ORDERS };
        }
        return { status: 403, body: { error: "That link is not valid any more." } };
      }
    });
    await tabSession.page.goto(`${base}/orders.html?token=v1.magic.sig`, {
      waitUntil: "networkidle2"
    });
    check(
      "initial magic-link load paints both order cards",
      !!(await waitFor(
        tabSession.page,
        () => document.querySelectorAll(".orders-card").length === 2
      ))
    );
    check(
      "sessionToken is stored in sessionStorage and URL is clean",
      (
        await tabSession.page.evaluate(() => ({
          search: window.location.search,
          stored: window.sessionStorage.getItem("yl_orders_session_token")
        }))
      ).stored === SESSION_TOKEN &&
        (await tabSession.page.evaluate(() => window.location.search)) === ""
    );

    // Reload: orders persist via Authorization: Bearer <sessionToken>.
    await tabSession.page.reload({ waitUntil: "networkidle2" });
    check(
      "after reload, both order cards stay visible",
      !!(await waitFor(
        tabSession.page,
        () => document.querySelectorAll(".orders-card").length === 2
      ))
    );
    check(
      "reload called GET /api/orders with Authorization: Bearer <sessionToken>",
      tabSession.seen.list.length === 2 &&
        tabSession.seen.list[1].url === "/api/orders" &&
        tabSession.seen.list[1].authorization === `Bearer ${SESSION_TOKEN}`,
      JSON.stringify(tabSession.seen.list[1])
    );
    check("email form stays hidden on reload", (await formSnapshot(tabSession.page)).cardHidden);

    // Navigate away and press Back: orders still reload via Bearer sessionToken.
    await tabSession.page.goto(`${base}/order-status.html`, { waitUntil: "networkidle2" });
    await tabSession.page.goBack({ waitUntil: "networkidle2" });
    check(
      "after navigating away and pressing Back, orders still render",
      !!(await waitFor(
        tabSession.page,
        () => document.querySelectorAll(".orders-card").length === 2
      ))
    );
    check(
      "Back navigation keeps URL clean (no token or email)",
      (await tabSession.page.evaluate(() => window.location.search)) === ""
    );

    // Session expiry (403): clears sessionStorage and reveals request-link form.
    expireSession = true;
    await tabSession.page.reload({ waitUntil: "networkidle2" });
    const expiredNotice = await waitFor(tabSession.page, () => {
      const n = document.querySelector(".orders-notice");
      return n && n.textContent;
    });
    check(
      "when the 30-minute session expires (403), an expired notice is shown",
      /expired|already used/i.test(expiredNotice || ""),
      expiredNotice
    );
    check(
      "sessionStorage token is cleared on 403",
      (
        await tabSession.page.evaluate(() => ({
          token: window.sessionStorage.getItem("yl_orders_session_token"),
          flag: window.sessionStorage.getItem("yl_orders_link_opened")
        }))
      ).token === null
    );
    check(
      "and the request-link form is shown again",
      !(await formSnapshot(tabSession.page)).cardHidden
    );
    check(
      "no page errors in tab-session flow",
      tabSession.pageErrors.length === 0,
      tabSession.pageErrors.join(" | ")
    );
    await tabSession.context.close();

    // Restricted browser where sessionStorage throws: page still works cleanly.
    const blockedStorage = await pageWith(browser, base, {
      list: { status: 200, body: { ...ORDERS, sessionToken: SESSION_TOKEN } }
    });
    await blockedStorage.page.evaluateOnNewDocument(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new Error("SecurityError: storage blocked");
        }
      });
    });
    await blockedStorage.page.goto(`${base}/orders.html?token=v1.magic.sig`, {
      waitUntil: "networkidle2"
    });
    check(
      "blocked sessionStorage still renders orders on initial magic-link load",
      !!(await waitFor(
        blockedStorage.page,
        () => document.querySelectorAll(".orders-card").length === 2
      ))
    );
    await blockedStorage.page.reload({ waitUntil: "networkidle2" });
    check(
      "blocked sessionStorage falls back cleanly to the request-link form on reload",
      !(await formSnapshot(blockedStorage.page)).cardHidden
    );
    check(
      "with zero page errors",
      blockedStorage.pageErrors.length === 0,
      blockedStorage.pageErrors.join(" | ")
    );
    await blockedStorage.context.close();

    const on = await pageWith(browser, base, {});
    await on.page.goto(`${base}/thank-you.html`, { waitUntil: "networkidle2" });
    check(
      "thank-you.html links to the page",
      await on.page.evaluate(
        () => !!document.querySelector('a.orders-history-link[href="orders.html"]')
      )
    );
    check(
      "and the footer does, on every page",
      await on.page.evaluate(
        () => !!document.querySelector('footer a.orders-history-link[href="/orders.html"]')
      )
    );
    await on.context.close();

    /* ------------------------------------------------------------ 6 */
    console.log("Scenario 6: self-serve order claim drawer & badges");
    const claimPage = await pageWith(browser, base, {});
    await claimPage.page.goto(`${base}/orders.html?token=v1.claim-flow.sig`, {
      waitUntil: "networkidle2"
    });
    const claimBtnText = await waitFor(claimPage.page, () => {
      const btn = document.querySelector(".orders-claim-btn");
      return btn ? btn.textContent.trim() : null;
    });
    check(
      "each order card renders a Report an issue or exchange button",
      claimBtnText === "Report an issue or exchange",
      JSON.stringify(claimBtnText)
    );

    // Ensure claimToken is kept strictly in memory (never URL, localStorage, or sessionStorage)
    const tokenLeaked = await claimPage.page.evaluate(() => {
      const tok = "mock-claim-session-token";
      const inUrl = window.location.href.includes(tok);
      const inLocal = JSON.stringify(window.localStorage || {}).includes(tok);
      const inSession = JSON.stringify(window.sessionStorage || {}).includes(tok);
      return inUrl || inLocal || inSession;
    });
    check("claimToken is never stored in URL, localStorage, or sessionStorage", !tokenLeaked);

    // Open claim drawer on first order card (lazy-loads orders-claim-drawer.js on first click)
    await claimPage.page.click(".orders-claim-btn");
    await waitFor(claimPage.page, () => {
      const dlg = document.getElementById("ordersClaimDialog");
      return !!(dlg && dlg.open);
    });
    const drawerState = await claimPage.page.evaluate(() => {
      const dlg = document.getElementById("ordersClaimDialog");
      const items = document.querySelectorAll("#ordersClaimItems .orders-claim-item-row");
      return { open: !!(dlg && dlg.open), itemCount: items.length };
    });
    check("clicking the claim button opens the claim dialog", drawerState.open);
    check(
      "claim drawer pre-populates all line items from order.items",
      drawerState.itemCount === ORDERS.orders[0].items.length,
      `got ${drawerState.itemCount}`
    );

    // Submit with no items checked -> item checkboxes marked aria-invalid + aria-describedby="ordersClaimError"
    await claimPage.page.click("#ordersClaimSubmitBtn");
    const noItemErrState = await claimPage.page.evaluate(() => {
      const err = document.getElementById("ordersClaimError");
      const cbs = Array.from(document.querySelectorAll('#ordersClaimItems input[type="checkbox"]'));
      return {
        err: err && !err.hidden ? err.textContent.trim() : "",
        count: cbs.length,
        allInvalid: cbs.length > 0 && cbs.every((cb) => cb.getAttribute("aria-invalid") === "true"),
        allDescribed:
          cbs.length > 0 &&
          cbs.every((cb) =>
            (cb.getAttribute("aria-describedby") || "").split(/\s+/).includes("ordersClaimError")
          ),
        focusedFirstCheckbox: document.activeElement === cbs[0]
      };
    });
    check(
      "submitting claim with no items checked sets aria-invalid and aria-describedby on item checkboxes",
      /select at least one item/i.test(noItemErrState.err) &&
        noItemErrState.allInvalid &&
        noItemErrState.allDescribed &&
        noItemErrState.focusedFirstCheckbox &&
        claimPage.seen.claims.length === 0,
      JSON.stringify(noItemErrState)
    );

    // Check one item -> clears item checkbox error state
    await claimPage.page.click('#ordersClaimItems input[type="checkbox"]');
    const itemClearedState = await claimPage.page.evaluate(() => {
      const cbs = Array.from(document.querySelectorAll('#ordersClaimItems input[type="checkbox"]'));
      return {
        anyInvalid: cbs.some((cb) => cb.hasAttribute("aria-invalid")),
        anyDescribed: cbs.some((cb) => cb.hasAttribute("aria-describedby"))
      };
    });
    check(
      "checking a claim item clears aria-invalid and aria-describedby on item checkboxes",
      !itemClearedState.anyInvalid && !itemClearedState.anyDescribed,
      JSON.stringify(itemClearedState)
    );

    // Submit damaged claim without photo -> blocked with inline error, aria-invalid="true", and merged aria-describedby
    await claimPage.page.click("#ordersClaimSubmitBtn");
    const damageErrState = await claimPage.page.evaluate(() => {
      const el = document.getElementById("ordersClaimError");
      const photoInput = document.getElementById("ordersClaimPhotos");
      return {
        err: el && !el.hidden ? el.textContent.trim() : "",
        ariaInvalid: photoInput ? photoInput.getAttribute("aria-invalid") : null,
        ariaDescribedBy: photoInput ? photoInput.getAttribute("aria-describedby") : null,
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "damaged claim without photo shows inline validation error, sets aria-invalid and preserves ordersClaimPhotosHint",
      /photo/i.test(damageErrState.err) &&
        damageErrState.ariaInvalid === "true" &&
        damageErrState.ariaDescribedBy === "ordersClaimError ordersClaimPhotosHint" &&
        damageErrState.activeId === "ordersClaimPhotos" &&
        claimPage.seen.claims.length === 0,
      JSON.stringify(damageErrState)
    );

    // Attach two valid photos -> clears error state while keeping hint, sets descriptive Remove aria-labels
    const photosAttached = await claimPage.page.evaluate(() => {
      const input = document.getElementById("ordersClaimPhotos");
      const dt = new DataTransfer();
      dt.items.add(
        new File([new Uint8Array([137, 80, 78, 71])], "front.png", { type: "image/png" })
      );
      dt.items.add(
        new File([new Uint8Array([137, 80, 78, 71])], "back.png", { type: "image/png" })
      );
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      const btns = Array.from(document.querySelectorAll("#ordersClaimPhotoList button"));
      const status = document.getElementById("ordersClaimPhotoStatus");
      const dlg = document.getElementById("ordersClaimDialog");
      return {
        ariaInvalid: input.getAttribute("aria-invalid"),
        ariaDescribedBy: input.getAttribute("aria-describedby"),
        buttons: btns.map((b) => ({
          text: b.textContent.trim(),
          ariaLabel: b.getAttribute("aria-label")
        })),
        statusRole: status ? status.getAttribute("role") : null,
        statusLive: status ? status.getAttribute("aria-live") : null,
        statusInsideDialog: !!(status && dlg && dlg.contains(status))
      };
    });
    check(
      "valid photo upload clears aria-invalid, restores ordersClaimPhotosHint, and renders accessible Remove buttons",
      photosAttached.ariaInvalid === null &&
        photosAttached.ariaDescribedBy === "ordersClaimPhotosHint" &&
        photosAttached.buttons.length === 2 &&
        photosAttached.buttons[0].text === "Remove" &&
        photosAttached.buttons[0].ariaLabel === "Remove front.png" &&
        photosAttached.buttons[1].text === "Remove" &&
        photosAttached.buttons[1].ariaLabel === "Remove back.png" &&
        photosAttached.statusRole === "status" &&
        photosAttached.statusLive === "polite" &&
        photosAttached.statusInsideDialog,
      JSON.stringify(photosAttached)
    );

    // Remove first photo via Enter -> focus moves to second photo's Remove button and status updates
    await claimPage.page.focus('#ordersClaimPhotoList button[aria-label="Remove front.png"]');
    await claimPage.page.keyboard.press("Enter");
    const afterFirstRemove = await claimPage.page.evaluate(() => {
      const dlg = document.getElementById("ordersClaimDialog");
      const active = document.activeElement;
      const status = document.getElementById("ordersClaimPhotoStatus");
      return {
        activeTag: active ? active.tagName : "",
        activeAriaLabel: active ? active.getAttribute("aria-label") : null,
        inDialog: !!(dlg && active && dlg.contains(active)),
        statusText: status ? status.textContent.trim() : "",
        remainingCount: document.querySelectorAll("#ordersClaimPhotoList button").length
      };
    });
    check(
      "pressing Enter on first photo Remove focuses next Remove button inside dialog and updates status region",
      afterFirstRemove.inDialog &&
        afterFirstRemove.activeTag === "BUTTON" &&
        afterFirstRemove.activeAriaLabel === "Remove back.png" &&
        afterFirstRemove.remainingCount === 1 &&
        /front\.png/.test(afterFirstRemove.statusText),
      JSON.stringify(afterFirstRemove)
    );

    // Remove final photo via Space -> focus moves to #ordersClaimPhotos and status updates
    await claimPage.page.keyboard.press("Space");
    const afterLastRemove = await claimPage.page.evaluate(() => {
      const dlg = document.getElementById("ordersClaimDialog");
      const active = document.activeElement;
      const status = document.getElementById("ordersClaimPhotoStatus");
      return {
        activeId: active ? active.id : "",
        inDialog: !!(dlg && active && dlg.contains(active)),
        statusText: status ? status.textContent.trim() : "",
        listHidden: document.getElementById("ordersClaimPhotoList").hidden
      };
    });
    check(
      "pressing Space on final photo Remove moves focus to #ordersClaimPhotos and updates status region",
      afterLastRemove.inDialog &&
        afterLastRemove.activeId === "ordersClaimPhotos" &&
        afterLastRemove.listHidden === true &&
        /back\.png/.test(afterLastRemove.statusText),
      JSON.stringify(afterLastRemove)
    );

    // Re-trigger photo error then close & reopen dialog -> error state clears on reopen
    await claimPage.page.click("#ordersClaimSubmitBtn");
    await claimPage.page.click("#ordersClaimCloseBtn");
    await claimPage.page.click(".orders-claim-btn");
    const afterClaimReopen = await claimPage.page.evaluate(() => {
      const photoInput = document.getElementById("ordersClaimPhotos");
      const err = document.getElementById("ordersClaimError");
      return {
        errHidden: !!(err && err.hidden),
        ariaInvalid: photoInput ? photoInput.getAttribute("aria-invalid") : null,
        ariaDescribedBy: photoInput ? photoInput.getAttribute("aria-describedby") : null
      };
    });
    check(
      "reopening claim dialog clears photo aria-invalid and restores ordersClaimPhotosHint",
      afterClaimReopen.errHidden &&
        afterClaimReopen.ariaInvalid === null &&
        afterClaimReopen.ariaDescribedBy === "ordersClaimPhotosHint",
      JSON.stringify(afterClaimReopen)
    );

    // Check first item again before switching to exchange and submitting
    await claimPage.page.click('#ordersClaimItems input[type="checkbox"]');

    // Verify all 5 claim types, optional photos, policy notes, and lost_in_transit auto-select
    await claimPage.page.select("#ordersClaimType", "missing_item");
    const missingMode = await claimPage.page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll("#ordersClaimType option")).map(
        (o) => o.value
      );
      const box = document.getElementById("ordersClaimPolicyNote");
      const photoLbl = document.querySelector('label[for="ordersClaimPhotos"]');
      const notes = document.getElementById("ordersClaimNotes");
      return {
        opts,
        policy: box ? box.textContent : "",
        photoLabel: photoLbl ? photoLbl.textContent : "",
        placeholder: notes ? notes.placeholder : ""
      };
    });
    check(
      "claim drawer offers all 5 claim types and missing_item shows optional photos + packing-slip policy",
      missingMode.opts.join(",") === "damaged,wrong_item,missing_item,lost_in_transit,exchange" &&
        /packing slip/i.test(missingMode.policy) &&
        /optional/i.test(missingMode.photoLabel) &&
        /packing slip/i.test(missingMode.placeholder),
      JSON.stringify(missingMode)
    );

    await claimPage.page.select("#ordersClaimType", "lost_in_transit");
    const lostMode = await claimPage.page.evaluate(() => {
      const cbs = Array.from(document.querySelectorAll('#ordersClaimItems input[type="checkbox"]'));
      const box = document.getElementById("ordersClaimPolicyNote");
      const photoLbl = document.querySelector('label[for="ordersClaimPhotos"]');
      const notes = document.getElementById("ordersClaimNotes");
      const scratch = document.createElement("div");
      if (window.YL_ORDERS_PAGE && window.YL_ORDERS_PAGE.paintClaimBadges) {
        window.YL_ORDERS_PAGE.paintClaimBadges(scratch, [
          { id: "YL-RC-MISS-0001", claimType: "missing_item", status: "submitted" },
          { id: "YL-RC-LOST-0002", claimType: "lost_in_transit", status: "submitted" }
        ]);
      }
      return {
        allChecked: cbs.length > 0 && cbs.every((cb) => cb.checked),
        policy: box ? box.textContent : "",
        photoLabel: photoLbl ? photoLbl.textContent : "",
        placeholder: notes ? notes.placeholder : "",
        badgesText: scratch.textContent || ""
      };
    });
    check(
      "lost_in_transit pre-selects all items, shows carrier policy note, optional photos, and badge labels",
      lostMode.allChecked &&
        /USPS|UPS/i.test(lostMode.policy) &&
        /optional/i.test(lostMode.photoLabel) &&
        /tracking/i.test(lostMode.placeholder) &&
        /Missing item/i.test(lostMode.badgesText) &&
        /Lost in transit/i.test(lostMode.badgesText),
      JSON.stringify(lostMode)
    );

    // Switch to exchange -> shows hygiene final-sale notice, postage rule, and Need help? link
    await claimPage.page.select("#ordersClaimType", "exchange");
    const exchangePolicy = await claimPage.page.evaluate(() => {
      const box = document.getElementById("ordersClaimPolicyNote");
      return {
        text: box ? box.textContent : "",
        hasHelpLink: !!(box && box.querySelector('a[href^="/contact.html"]'))
      };
    });
    check(
      "exchange mode shows hygiene final-sale notice and postage rule with Need help? link",
      /final sale/i.test(exchangePolicy.text) &&
        /shipping/i.test(exchangePolicy.text) &&
        exchangePolicy.hasHelpLink,
      exchangePolicy.text
    );

    // Select an available replacement variant if the checked item is multi-variant
    const variantBtn = await claimPage.page.$(
      ".orders-claim-variant-group:not([hidden]) .orders-claim-variant-btn:not(:disabled)"
    );
    if (variantBtn) await variantBtn.click();

    // Submit exchange claim
    await claimPage.page.click("#ordersClaimSubmitBtn");
    const refShown = await waitFor(claimPage.page, () => {
      const box = document.getElementById("ordersClaimSuccess");
      return box && !box.hidden ? box.textContent : "";
    });
    check(
      "submitting valid claim sends Authorization Bearer token and displays YL-RC reference",
      /YL-RC-TEST-1234/.test(refShown || "") &&
        claimPage.seen.claims.length === 1 &&
        claimPage.seen.claims[0].auth === "Bearer v1.mock-claim-session-token.sig",
      JSON.stringify({ refShown, calls: claimPage.seen.claims })
    );
    const badgeText = await claimPage.page.evaluate(() => {
      const badge = document.querySelector(".orders-claim-badge");
      return badge ? badge.textContent.trim() : "";
    });
    check(
      "order card immediately displays the submitted claim reference badge",
      /YL-RC-TEST-1234/.test(badgeText),
      badgeText
    );
    check("no uncaught page errors during claim flow", claimPage.pageErrors.length === 0);
    await claimPage.context.close();
    /* ------------------------------------------------------------ 7 */
    console.log("\nScenario 7: Consolidated receipt lookup, redirect, and stale result clearing");
    const redir = await pageWith(browser, base, {});
    await redir.page.goto(`${base}/order-status.html?session_id=cs_test_redirect123`, {
      waitUntil: "networkidle2"
    });
    const redirState = await redir.page.evaluate(() => {
      const details = document.getElementById("ordersReceiptLookup");
      const input = document.getElementById("orderQueryInput");
      const email = document.getElementById("orderEmailInput");
      const timeline = document.getElementById("orderTimelineContainer");
      return {
        pathname: window.location.pathname,
        search: window.location.search,
        open: Boolean(details && details.open),
        code: input ? input.value : "",
        email: email ? email.value : "",
        timelineText: timeline ? timeline.textContent.trim() : ""
      };
    });
    check(
      "/order-status.html?session_id=... redirects to /orders.html preserving query string",
      redirState.pathname === "/orders.html" &&
        redirState.search === "?session_id=cs_test_redirect123",
      JSON.stringify(redirState)
    );
    check(
      "redirected ?session_id= automatically expands #ordersReceiptLookup and pre-fills without auto-submitting",
      redirState.open &&
        redirState.code === "cs_test_redirect123" &&
        redirState.email === "" &&
        redirState.timelineText === "",
      JSON.stringify(redirState)
    );
    await redir.page.type("#orderEmailInput", "shopper@example.com");
    await clickOrderLookupSubmit(redir.page);
    const unavailableRendered = await waitFor(redir.page, () => {
      const el = document.querySelector("#orderTimelineContainer .order-lookup-unavailable");
      return el && !document.getElementById("orderStatusResultSection").hidden;
    });
    check("submitting valid format renders lookup result", !!unavailableRendered);

    // Now submit an invalid code and verify stale result is cleared & hidden.
    await redir.page.$eval("#orderQueryInput", (el) => {
      el.value = "";
      el.scrollIntoView({ behavior: "instant", block: "center" });
    });
    await redir.page.type("#orderQueryInput", "NOT-A-CODE");
    await clickOrderLookupSubmit(redir.page);
    await waitFor(redir.page, () => {
      const err = document.getElementById("orderStatusError");
      return err && !err.hidden && err.textContent.trim().length > 0;
    });
    const cleared = await redir.page.evaluate(() => {
      const sec = document.getElementById("orderStatusResultSection");
      const tl = document.getElementById("orderTimelineContainer");
      const err = document.getElementById("orderStatusError");
      return {
        secHidden: Boolean(sec && sec.hidden),
        tlHidden: Boolean(tl && tl.hidden),
        tlText: tl ? tl.textContent.trim() : "",
        errText: err ? err.textContent.trim() : ""
      };
    });
    check(
      "re-submitting an invalid code hides and clears stale order results with plain-language guidance",
      cleared.secHidden &&
        cleared.tlHidden &&
        cleared.tlText === "" &&
        cleared.errText.length > 0 &&
        !/cs_/i.test(cleared.errText),
      JSON.stringify(cleared)
    );
    await redir.context.close();

    /* ------------------------------------------------------------ 8 */
    console.log("\nScenario 8: pre-fulfillment cancellation and US shipping address edit");
    let persistedChangeRequests = [];
    const CHANGE_ORDERS = {
      orders: [
        {
          sessionId: "cs_test_processing_clean",
          placedAt: 1758000000,
          amountTotalCents: 3400,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          items: [
            {
              name: plainProduct.name,
              quantity: 1,
              unitCents: Math.round(plainProduct.price * 100),
              productId: plainProduct.id,
              variant: "",
              kind: "product",
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_shipped_no_change",
          placedAt: 1757400000,
          amountTotalCents: 2800,
          currency: "usd",
          status: "shipped",
          trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400999",
          items: [
            {
              name: plainProduct.name,
              quantity: 1,
              unitCents: Math.round(plainProduct.price * 100),
              productId: plainProduct.id,
              variant: "",
              kind: "product",
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_refunded_no_change",
          placedAt: 1757000000,
          amountTotalCents: 1800,
          currency: "usd",
          status: "refunded",
          trackingUrl: "",
          items: [
            {
              name: plainProduct.name,
              quantity: 1,
              unitCents: Math.round(plainProduct.price * 100),
              productId: plainProduct.id,
              variant: "",
              kind: "product",
              reorderable: true
            }
          ]
        }
      ],
      loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
      claims: [],
      changeRequests: [],
      claimToken: "v1.mock-claim-session-token.sig",
      sessionToken: "v1.change-session.sig"
    };

    const changePage = await pageWith(browser, base, {
      list: () => ({
        status: 200,
        body: {
          ...CHANGE_ORDERS,
          changeRequests: persistedChangeRequests,
          orders: CHANGE_ORDERS.orders.map((o) => ({
            ...o,
            changeRequests: persistedChangeRequests.filter((r) => r.sessionId === o.sessionId)
          }))
        }
      }),
      changeRequest: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        const rec = {
          id: "YL-CR-TEST-5678",
          sessionId: parsedBody.session_id,
          requestType: parsedBody.request_type,
          status: "pending",
          createdAt: 1760000000
        };
        persistedChangeRequests = [rec];
        return {
          status: 201,
          body: {
            ok: true,
            reference: rec.id,
            emailed: true,
            changeRequest: rec
          }
        };
      }
    });

    await changePage.page.goto(`${base}/orders.html?token=v1.change-flow.sig`, {
      waitUntil: "networkidle2"
    });
    const changeCardsReady = await waitFor(
      changePage.page,
      () => document.querySelectorAll(".orders-card").length === 3
    );
    check("three order cards rendered for pre-fulfillment test", !!changeCardsReady);

    const changeButtonCounts = await changePage.page.evaluate(() =>
      Array.from(document.querySelectorAll(".orders-card")).map((card) => ({
        hasBtn: !!card.querySelector(".orders-change-btn"),
        status: (card.querySelector(".orders-status") || {}).textContent || ""
      }))
    );
    check(
      "Cancel or edit address button renders ONLY on processing order without trackingUrl",
      changeButtonCounts[0].hasBtn === true &&
        changeButtonCounts[1].hasBtn === false &&
        changeButtonCounts[2].hasBtn === false,
      JSON.stringify(changeButtonCounts)
    );

    // Open dialog on the processing order (lazy-loads orders-change-request.js on first click)
    await changePage.page.click(".orders-card:first-child .orders-change-btn");
    await waitFor(changePage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    const changeDlgOpen = await changePage.page.evaluate(() => {
      const dlg = document.getElementById("ordersChangeDialog");
      const addr = document.getElementById("ordersChangeAddressFields");
      return {
        open: !!(dlg && dlg.open),
        addrHidden: !!(addr && addr.hidden),
        defaultType: (document.getElementById("ordersChangeType") || {}).value
      };
    });
    check(
      "clicking Cancel or edit address opens dialog with cancel_order selected and address fields hidden",
      changeDlgOpen.open &&
        changeDlgOpen.addrHidden &&
        changeDlgOpen.defaultType === "cancel_order",
      JSON.stringify(changeDlgOpen)
    );

    // Switch to edit_address -> address fields appear
    await changePage.page.select("#ordersChangeType", "edit_address");
    const addrVisible = await changePage.page.evaluate(
      () => !document.getElementById("ordersChangeAddressFields").hidden
    );
    check("selecting edit_address reveals US shipping address fields", addrVisible);

    // Submit without filling address -> inline validation error, aria-invalid + focus on line1, no network request
    await changePage.page.click("#ordersChangeSubmitBtn");
    const addrErrState = await changePage.page.evaluate(() => {
      const el = document.getElementById("ordersChangeError");
      const line1 = document.getElementById("ordersChangeAddrLine1");
      return {
        err: el && !el.hidden ? el.textContent.trim() : "",
        ariaInvalid: line1 ? line1.getAttribute("aria-invalid") : null,
        ariaDescribedBy: line1 ? line1.getAttribute("aria-describedby") : null,
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "empty address shows inline validation error, marks/focuses #ordersChangeAddrLine1, and blocks POST",
      /street address/i.test(addrErrState.err) &&
        addrErrState.ariaInvalid === "true" &&
        addrErrState.ariaDescribedBy === "ordersChangeError" &&
        addrErrState.activeId === "ordersChangeAddrLine1" &&
        changePage.seen.changeRequests.length === 0,
      JSON.stringify(addrErrState)
    );

    // Typing into #ordersChangeAddrLine1 clears aria-invalid and aria-describedby
    await changePage.page.type("#ordersChangeAddrName", "Jamie Buyer");
    await changePage.page.type("#ordersChangeAddrLine1", "456 Trade St");
    const clearedLine1Invalid = await changePage.page.evaluate(() => {
      const line1 = document.getElementById("ordersChangeAddrLine1");
      return {
        ariaInvalid: line1 ? line1.getAttribute("aria-invalid") : null,
        ariaDescribedBy: line1 ? line1.getAttribute("aria-describedby") : null
      };
    });
    check(
      "typing into invalid address input clears aria-invalid and aria-describedby",
      clearedLine1Invalid.ariaInvalid === null && clearedLine1Invalid.ariaDescribedBy === null,
      JSON.stringify(clearedLine1Invalid)
    );

    // Fill remaining valid US shipping address fields step by step, verifying city, state, and ZIP validation
    await changePage.page.type("#ordersChangeAddrLine2", "Apt 2B");

    // Empty city -> marks and focuses #ordersChangeAddrCity
    await changePage.page.click("#ordersChangeSubmitBtn");
    const cityErrState = await changePage.page.evaluate(() => {
      const city = document.getElementById("ordersChangeAddrCity");
      return {
        ariaInvalid: city ? city.getAttribute("aria-invalid") : null,
        ariaDescribedBy: city ? city.getAttribute("aria-describedby") : null,
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "empty city marks and focuses #ordersChangeAddrCity with aria-invalid and aria-describedby",
      cityErrState.ariaInvalid === "true" &&
        cityErrState.ariaDescribedBy === "ordersChangeError" &&
        cityErrState.activeId === "ordersChangeAddrCity",
      JSON.stringify(cityErrState)
    );
    await changePage.page.type("#ordersChangeAddrCity", "Landrum");

    // Empty state -> marks and focuses #ordersChangeAddrState
    await changePage.page.click("#ordersChangeSubmitBtn");
    const stateErrState = await changePage.page.evaluate(() => {
      const st = document.getElementById("ordersChangeAddrState");
      return {
        ariaInvalid: st ? st.getAttribute("aria-invalid") : null,
        ariaDescribedBy: st ? st.getAttribute("aria-describedby") : null,
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "empty state marks and focuses #ordersChangeAddrState with aria-invalid and aria-describedby",
      stateErrState.ariaInvalid === "true" &&
        stateErrState.ariaDescribedBy === "ordersChangeError" &&
        stateErrState.activeId === "ordersChangeAddrState",
      JSON.stringify(stateErrState)
    );
    await changePage.page.select("#ordersChangeAddrState", "SC");

    // Invalid ZIP -> marks and focuses #ordersChangeAddrZip, and request-type toggle clears it
    await changePage.page.type("#ordersChangeAddrZip", "ABCDE");
    await changePage.page.click("#ordersChangeSubmitBtn");
    const zipErrState = await changePage.page.evaluate(() => {
      const zip = document.getElementById("ordersChangeAddrZip");
      return {
        ariaInvalid: zip ? zip.getAttribute("aria-invalid") : null,
        ariaDescribedBy: zip ? zip.getAttribute("aria-describedby") : null,
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "invalid ZIP marks and focuses #ordersChangeAddrZip with aria-invalid and aria-describedby",
      zipErrState.ariaInvalid === "true" &&
        zipErrState.ariaDescribedBy === "ordersChangeError" &&
        zipErrState.activeId === "ordersChangeAddrZip",
      JSON.stringify(zipErrState)
    );
    await changePage.page.select("#ordersChangeType", "cancel_order");
    await changePage.page.select("#ordersChangeType", "edit_address");
    const zipClearedOnToggle = await changePage.page.evaluate(() => {
      const zip = document.getElementById("ordersChangeAddrZip");
      return {
        ariaInvalid: zip ? zip.getAttribute("aria-invalid") : null,
        ariaDescribedBy: zip ? zip.getAttribute("aria-describedby") : null
      };
    });
    check(
      "switching request type clears aria-invalid and aria-describedby on invalid address fields",
      zipClearedOnToggle.ariaInvalid === null && zipClearedOnToggle.ariaDescribedBy === null,
      JSON.stringify(zipClearedOnToggle)
    );

    await changePage.page.$eval("#ordersChangeAddrZip", (el) => {
      el.value = "";
    });
    await changePage.page.type("#ordersChangeAddrZip", "29356");
    await changePage.page.type("#ordersChangeNotes", "Moved to apartment 2B.");
    await changePage.page.click("#ordersChangeSubmitBtn");

    const changeRefShown = await waitFor(changePage.page, () => {
      const box = document.getElementById("ordersChangeSuccess");
      return box && !box.hidden ? box.textContent : "";
    });
    let postedChange = null;
    try {
      postedChange = JSON.parse(changePage.seen.changeRequests[0].body);
    } catch {
      postedChange = null;
    }
    check(
      "submitting valid edit_address sends Bearer token + JSON address and shows YL-CR reference",
      /YL-CR-TEST-5678/.test(changeRefShown || "") &&
        changePage.seen.changeRequests.length === 1 &&
        changePage.seen.changeRequests[0].auth === "Bearer v1.mock-claim-session-token.sig" &&
        postedChange &&
        postedChange.request_type === "edit_address" &&
        postedChange.shipping_address &&
        postedChange.shipping_address.postal_code === "29356",
      JSON.stringify({ changeRefShown, calls: changePage.seen.changeRequests })
    );

    const postSubmitCardState = await changePage.page.evaluate(() => {
      const badge = document.querySelector(".orders-card:first-child .orders-change-badge");
      const btn = document.querySelector(".orders-card:first-child .orders-change-btn");
      return {
        badgeText: badge ? badge.textContent.trim() : "",
        btnDisabled: !!(btn && btn.disabled),
        btnText: btn ? btn.textContent.trim() : ""
      };
    });
    check(
      "order card immediately displays pending address update badge and disables change button with YL-CR reference",
      /Address update pending/i.test(postSubmitCardState.badgeText) &&
        /YL-CR-TEST-5678/.test(postSubmitCardState.badgeText) &&
        postSubmitCardState.btnDisabled === true &&
        /YL-CR-TEST-5678/.test(postSubmitCardState.btnText),
      JSON.stringify(postSubmitCardState)
    );

    // Close dialog via Done -> focus should land on badges/card rather than dropping to <body>
    await changePage.page.click("#ordersChangeSuccess button");
    const afterCloseFocus = await changePage.page.evaluate(() => {
      const active = document.activeElement;
      return {
        tag: active ? active.tagName.toLowerCase() : "",
        className: active ? active.className : "",
        inCard: !!(active && active.closest && active.closest(".orders-card"))
      };
    });
    check(
      "closing dialog after hold moves focus to order card/badges instead of body",
      afterCloseFocus.tag !== "body" && afterCloseFocus.inCard,
      JSON.stringify(afterCloseFocus)
    );

    // Reload via tab session and verify badge AND disabled button persist from GET /api/orders changeRequests
    await changePage.page.reload({ waitUntil: "networkidle2" });
    const reloadState = await waitFor(changePage.page, () => {
      const badge = document.querySelector(".orders-card:first-child .orders-change-badge");
      const btn = document.querySelector(".orders-card:first-child .orders-change-btn");
      if (!badge || !btn) return null;
      return {
        badgeText: badge.textContent.trim(),
        btnDisabled: !!btn.disabled,
        btnText: btn.textContent.trim()
      };
    });
    check(
      "pending change-request badge and disabled button with YL-CR reference persist after reload",
      !!reloadState &&
        /Address update pending/i.test(reloadState.badgeText) &&
        /YL-CR-TEST-5678/.test(reloadState.badgeText) &&
        reloadState.btnDisabled === true &&
        /YL-CR-TEST-5678/.test(reloadState.btnText),
      JSON.stringify(reloadState)
    );

    // Verify public helper contracts for open vs closed holds and plain-string address validation
    const helperChecks = await changePage.page.evaluate(() => {
      const api = window.YL_ORDERS_PAGE;
      const baseOrd = { sessionId: "cs_test_1", status: "processing", trackingUrl: "" };
      return {
        noChangesEligible: api.isEligibleForChangeRequest(baseOrd),
        closedHoldEligible: api.isEligibleForChangeRequest({
          ...baseOrd,
          changeRequests: [{ id: "YL-CR-OLD-1", status: "resolved" }]
        }),
        openHoldEligible: api.isEligibleForChangeRequest({
          ...baseOrd,
          changeRequests: [{ id: "YL-CR-OPEN-1", status: "pending" }]
        }),
        addrErrType: typeof api.validateUsShippingAddress({ line1: "" }),
        addrValidStr: api.validateUsShippingAddress({
          line1: "456 Trade St",
          city: "Landrum",
          state: "SC",
          postal_code: "29356"
        })
      };
    });
    check(
      "isEligibleForChangeRequest respects open vs closed holds and validateUsShippingAddress returns string",
      helperChecks.noChangesEligible === true &&
        helperChecks.closedHoldEligible === true &&
        helperChecks.openHoldEligible === false &&
        helperChecks.addrErrType === "string" &&
        helperChecks.addrValidStr === "",
      JSON.stringify(helperChecks)
    );
    check(
      "no uncaught page errors during pre-fulfillment flow",
      changePage.pageErrors.length === 0
    );
    await changePage.context.close();

    // Stale-tab 409 Conflict edge case: server reports an already-open hold
    const stalePage = await pageWith(browser, base, {
      list: () => ({ status: 200, body: CHANGE_ORDERS }),
      changeRequest: () => ({
        status: 409,
        body: {
          error:
            "A pre-fulfillment change request is already open for this order (YL-CR-STALE-99).",
          reference: "YL-CR-STALE-99"
        }
      })
    });
    await stalePage.page.goto(`${base}/orders.html?token=v1.stale-change.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(stalePage.page, () => document.querySelectorAll(".orders-card").length === 3);
    await stalePage.page.click(".orders-card:first-child .orders-change-btn");
    await waitFor(stalePage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    await stalePage.page.click("#ordersChangeSubmitBtn");
    const stale409State = await waitFor(stalePage.page, () => {
      const err = document.getElementById("ordersChangeError");
      if (!err || err.hidden) return null;
      const badge = document.querySelector(".orders-card:first-child .orders-change-badge");
      const btn = document.querySelector(".orders-card:first-child .orders-change-btn");
      return {
        errText: err.textContent.trim(),
        badgeText: badge ? badge.textContent.trim() : "",
        btnDisabled: !!(btn && btn.disabled),
        btnText: btn ? btn.textContent.trim() : ""
      };
    });
    check(
      "stale-tab 409 syncs active hold badge and disables change button with server reference",
      !!stale409State &&
        /YL-CR-STALE-99/.test(stale409State.errText) &&
        /YL-CR-STALE-99/.test(stale409State.badgeText) &&
        stale409State.btnDisabled === true &&
        /YL-CR-STALE-99/.test(stale409State.btnText),
      JSON.stringify(stale409State)
    );
    await stalePage.context.close();

    // Closed change-request outcome cards (Resolved & Declined) with shop notes in dark & light themes
    const OUTCOME_ORDERS = {
      orders: [
        {
          sessionId: "cs_test_resolved_a1b2c3d4",
          created: 1798675200,
          amountTotal: 4800,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          delivery: "shipping",
          items: [
            { name: "Tallow & Honey Balm", quantity: 1 },
            { name: "Cedar & Clove Soap Bar", quantity: 2 }
          ],
          claims: [],
          changeRequests: [
            {
              id: "YL-CR-7K4M-9P2Q",
              sessionId: "cs_test_resolved_a1b2c3d4",
              requestType: "edit_address",
              status: "resolved",
              resolutionNote:
                "Updated your shipping address to 412 Pine St, Landrum, SC before packing. Your parcel goes out tomorrow.",
              createdAt: 1798761600,
              updatedAt: 1798804800
            }
          ],
          allowedChangeActions: ["cancel_order", "edit_address"],
          changeRequestEligible: true
        },
        {
          sessionId: "cs_test_declined_e9f01234",
          created: 1798761600,
          amountTotal: 3600,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          delivery: "shipping",
          items: [{ name: "Small-Batch Botanical Salve", quantity: 1 }],
          claims: [],
          changeRequests: [
            {
              id: "YL-CR-3N8R-5W1X",
              sessionId: "cs_test_declined_e9f01234",
              requestType: "cancel_order",
              status: "rejected",
              resolutionNote:
                "Your order is already packed for carrier pickup. Once it arrives, you can request an exchange or return here.",
              createdAt: 1798761600,
              updatedAt: 1798804800
            }
          ],
          allowedChangeActions: ["cancel_order", "edit_address"],
          changeRequestEligible: true
        }
      ],
      loyalty: null,
      claimToken: "v1.mock-outcome-claim-token.sig",
      claimTokenExpiresAt: Math.floor(Date.now() / 1000) + 1800,
      sessionToken: "v1.mock-outcome-session-token.sig"
    };
    const outcomePage = await pageWith(browser, base, {
      list: () => ({ status: 200, body: OUTCOME_ORDERS })
    });
    await outcomePage.page.goto(`${base}/orders.html?token=v1.outcome-history.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(outcomePage.page, () => document.querySelectorAll(".orders-card").length === 2);
    const outcomeState = await outcomePage.page.evaluate(() => {
      const readTheme = () => {
        const cards = [...document.querySelectorAll(".orders-card")];
        return cards.map((card) => {
          const badge = card.querySelector(".orders-change-badge");
          const pill = badge ? badge.querySelector(".orders-claim-status-pill") : null;
          const note = badge ? badge.querySelector(".orders-claim-note") : null;
          const btn = card.querySelector(".orders-change-btn");
          return {
            statusAttr: badge ? badge.getAttribute("data-change-status") : "",
            typeAttr: badge ? badge.getAttribute("data-change-type") : "",
            text: badge ? badge.textContent.trim() : "",
            pillText: pill ? pill.textContent.trim() : "",
            pillBg: pill ? getComputedStyle(pill).backgroundColor : "",
            pillColor: pill ? getComputedStyle(pill).color : "",
            noteText: note ? note.textContent.trim() : "",
            btnExists: !!btn,
            btnDisabled: !!(btn && btn.disabled)
          };
        });
      };
      document.documentElement.setAttribute("data-theme", "dark");
      const dark = readTheme();
      document.documentElement.setAttribute("data-theme", "light");
      const light = readTheme();
      document.documentElement.removeAttribute("data-theme");
      return { dark, light };
    });
    check(
      "closed change-request cards render Resolved and Declined pills, updated dates, notes, and keep change button enabled",
      outcomeState.dark.length === 2 &&
        outcomeState.dark[0].statusAttr === "resolved" &&
        /YL-CR-7K4M-9P2Q/.test(outcomeState.dark[0].text) &&
        /Address update/.test(outcomeState.dark[0].text) &&
        /Resolved\s*·\s*Updated/.test(outcomeState.dark[0].pillText) &&
        /Updated your shipping address/.test(outcomeState.dark[0].noteText) &&
        outcomeState.dark[0].btnExists === true &&
        outcomeState.dark[0].btnDisabled === false &&
        outcomeState.dark[1].statusAttr === "rejected" &&
        /YL-CR-3N8R-5W1X/.test(outcomeState.dark[1].text) &&
        /Cancel order/.test(outcomeState.dark[1].text) &&
        /Declined\s*·\s*Updated/.test(outcomeState.dark[1].pillText) &&
        /already packed for carrier pickup/.test(outcomeState.dark[1].noteText) &&
        outcomeState.dark[1].btnExists === true &&
        outcomeState.dark[1].btnDisabled === false &&
        outcomeState.dark[0].pillBg !== outcomeState.light[0].pillBg &&
        outcomeState.dark[1].pillBg !== outcomeState.light[1].pillBg,
      JSON.stringify(outcomeState)
    );
    await outcomePage.context.close();

    /* ------------------------------------------------------------ 9 */
    console.log(
      "\nScenario 9: single-order lookup (orders.html?session_id=...) change requests, badges, and shipped state"
    );
    let singlePersistedChanges = [];
    let singleOrderMode = "eligible";
    const SINGLE_SESSION_ID = "cs_test_singlechange1234";
    const singlePage = await pageWith(browser, base, {
      orderStatus: () => {
        if (singleOrderMode === "shipped") {
          return {
            status: 200,
            body: {
              found: true,
              sessionId: SINGLE_SESSION_ID,
              status: "complete",
              paymentStatus: "paid",
              amountTotal: 4800,
              amountTotalCents: 4800,
              currency: "usd",
              placedAt: 1758000000,
              items: [
                {
                  name: plainProduct.name,
                  quantity: 2,
                  unitCents: Math.round(plainProduct.price * 100),
                  productId: plainProduct.id,
                  variant: "",
                  kind: "product",
                  reorderable: true
                }
              ],
              shipping: { city: "Landrum", state: "SC" },
              fulfillment: {
                status: "shipped",
                trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
                shippedAt: "2026-03-16"
              },
              delivery: "ship",
              pickupMarket: null,
              refund: "",
              disputed: false,
              claimToken: "v1.single-order-claim-token.sig",
              claimTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
              claims: [],
              changeRequests: [],
              changeRequestEligible: false
            }
          };
        }
        return {
          status: 200,
          body: {
            found: true,
            sessionId: SINGLE_SESSION_ID,
            status: "complete",
            paymentStatus: "paid",
            amountTotal: 4800,
            amountTotalCents: 4800,
            currency: "usd",
            placedAt: 1758000000,
            items: [
              {
                name: plainProduct.name,
                quantity: 2,
                unitCents: Math.round(plainProduct.price * 100),
                productId: plainProduct.id,
                variant: "",
                kind: "product",
                reorderable: true
              }
            ],
            shipping: { city: "Landrum", state: "SC" },
            fulfillment: {
              status: "processing",
              trackingUrl: null,
              shippedAt: null
            },
            delivery: "ship",
            pickupMarket: null,
            refund: "",
            disputed: false,
            claimToken: "v1.single-order-claim-token.sig",
            claimTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
            claims:
              singleOrderMode === "cancel_hold"
                ? [
                    {
                      id: "YL-RC-7777-8888",
                      sessionId: SINGLE_SESSION_ID,
                      claimType: "damaged",
                      status: "submitted"
                    }
                  ]
                : [],
            changeRequests:
              singleOrderMode === "cancel_hold"
                ? [
                    {
                      id: "YL-CR-HOLD-9999",
                      sessionId: SINGLE_SESSION_ID,
                      requestType: "cancel_order",
                      status: "pending",
                      createdAt: 1760000000
                    }
                  ]
                : singlePersistedChanges,
            changeRequestEligible: true
          }
        };
      },
      changeRequest: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        const rec = {
          id: "YL-CR-ABCD-1234",
          sessionId: parsedBody.session_id,
          requestType: parsedBody.request_type,
          status: "pending",
          createdAt: 1760000000
        };
        singlePersistedChanges = [rec];
        return {
          status: 201,
          body: {
            ok: true,
            reference: rec.id,
            emailed: true,
            changeRequest: rec
          }
        };
      }
    });

    await singlePage.page.goto(`${base}/orders.html?session_id=${SINGLE_SESSION_ID}`, {
      waitUntil: "networkidle2"
    });
    const eligibilityChecks = await singlePage.page.evaluate(() => {
      const api = window.YL_ORDERS_PAGE;
      return {
        hasOpenChange: typeof (api && api.openChangeRequestDrawer) === "function",
        topLevelTrackingBlocked: api.isEligibleForChangeRequest({
          sessionId: "cs_1",
          status: "processing",
          trackingUrl: "https://tools.usps.com/1"
        }),
        nestedTrackingBlocked: api.isEligibleForChangeRequest({
          sessionId: "cs_1",
          status: "complete",
          fulfillment: { status: "processing", trackingUrl: "https://tools.usps.com/2" }
        }),
        explicitEligibleTrue: api.isEligibleForChangeRequest({
          sessionId: "cs_1",
          status: "complete",
          fulfillment: { status: "processing", trackingUrl: null },
          changeRequestEligible: true
        }),
        explicitEligibleFalse: api.isEligibleForChangeRequest({
          sessionId: "cs_1",
          status: "complete",
          fulfillment: { status: "processing", trackingUrl: null },
          changeRequestEligible: false
        })
      };
    });
    check(
      "YL_ORDERS_PAGE exports openChangeRequestDrawer and handles top-level/nested trackingUrl + changeRequestEligible",
      eligibilityChecks.hasOpenChange === true &&
        eligibilityChecks.topLevelTrackingBlocked === false &&
        eligibilityChecks.nestedTrackingBlocked === false &&
        eligibilityChecks.explicitEligibleTrue === true &&
        eligibilityChecks.explicitEligibleFalse === false,
      JSON.stringify(eligibilityChecks)
    );

    await singlePage.page.type("#orderEmailInput", "shopper@example.com");
    await clickOrderLookupSubmit(singlePage.page);
    const singleCardReady = await waitFor(
      singlePage.page,
      () => !!document.querySelector("#orderTimelineContainer .order-status-result")
    );
    check("single-order lookup renders order-status-result card", !!singleCardReady);

    const singleButtons = await singlePage.page.evaluate(() =>
      Array.from(document.querySelectorAll("#orderTimelineContainer .orders-actions button")).map(
        (b) => ({
          text: b.textContent.trim(),
          cls: b.className,
          aria: b.getAttribute("aria-label") || ""
        })
      )
    );
    check(
      "single-order lookup shows Reorder, Print Receipt, Cancel or edit address, and Report an issue or exchange",
      singleButtons.length === 4 &&
        singleButtons[0].text === "Reorder" &&
        singleButtons[1].text === "Print Receipt" &&
        singleButtons[2].text === "Cancel or edit address" &&
        singleButtons[3].text === "Report an issue or exchange" &&
        /Cancel or edit address for order/i.test(singleButtons[2].aria),
      JSON.stringify(singleButtons)
    );

    // Open change-request drawer from single-order card and submit address edit
    await singlePage.page.$eval("#orderTimelineContainer .orders-change-btn", (el) => {
      el.scrollIntoView({ behavior: "instant", block: "center" });
    });
    await singlePage.page.click("#orderTimelineContainer .orders-change-btn");
    const singleChangeDlgOpen = await waitFor(singlePage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    check("single-order change-request dialog opened", !!singleChangeDlgOpen);
    await singlePage.page.select("#ordersChangeType", "edit_address");
    await singlePage.page.type("#ordersChangeAddrLine1", "456 Trade St");
    await singlePage.page.type("#ordersChangeAddrCity", "Landrum");
    await singlePage.page.select("#ordersChangeAddrState", "SC");
    await singlePage.page.type("#ordersChangeAddrZip", "29356");
    await singlePage.page.click("#ordersChangeSubmitBtn");

    const singleChangeDone = await waitFor(singlePage.page, () => {
      const box = document.getElementById("ordersChangeSuccess");
      return box && !box.hidden ? box.textContent : "";
    });
    check(
      "single-order change-request submits with minted claimToken and confirms reference",
      /YL-CR-ABCD-1234/.test(singleChangeDone || "") &&
        singlePage.seen.changeRequests.length === 1 &&
        singlePage.seen.changeRequests[0].auth === "Bearer v1.single-order-claim-token.sig",
      JSON.stringify({ singleChangeDone, calls: singlePage.seen.changeRequests })
    );

    // Close modal via Done and verify hold button is disabled and focus moves to badges/card (not body)
    await singlePage.page.click("#ordersChangeSuccess button");
    const afterCloseState = await singlePage.page.evaluate(() => {
      const badge = document.querySelector("#orderTimelineContainer .orders-change-badge");
      const btn = document.querySelector("#orderTimelineContainer .orders-change-btn");
      const card = document.querySelector("#orderTimelineContainer .order-status-result");
      const active = document.activeElement;
      return {
        badgeText: badge ? badge.textContent.trim() : "",
        btnDisabled: !!(btn && btn.disabled),
        btnText: btn ? btn.textContent.trim() : "",
        focusInCard: !!(active && active !== document.body && card && card.contains(active))
      };
    });
    check(
      "single-order card updates .orders-claim-badges in place, disables hold button, and moves keyboard focus inside card",
      /YL-CR-ABCD-1234/.test(afterCloseState.badgeText) &&
        /Address update pending/i.test(afterCloseState.badgeText) &&
        afterCloseState.btnDisabled === true &&
        /YL-CR-ABCD-1234/.test(afterCloseState.btnText) &&
        afterCloseState.focusInCard === true,
      JSON.stringify(afterCloseState)
    );

    // Re-lookup with existing cancellation hold + claim badge
    singleOrderMode = "cancel_hold";
    await clickOrderLookupSubmit(singlePage.page);
    const holdBadges = await waitFor(singlePage.page, () => {
      const badges = Array.from(
        document.querySelectorAll("#orderTimelineContainer .orders-claim-badge")
      ).map((b) => b.textContent.trim());
      return badges.length === 2 ? badges : null;
    });
    check(
      "single-order lookup displays Cancel order Pending badge alongside claim badges on reload",
      Array.isArray(holdBadges) &&
        holdBadges.some(
          (t) => /YL-CR-HOLD-9999/.test(t) && /Cancel order/i.test(t) && /Pending/i.test(t)
        ) &&
        holdBadges.some((t) => /YL-RC-7777-8888/.test(t)),
      JSON.stringify(holdBadges)
    );

    // Re-lookup as a shipped order with tracking link -> hides Cancel or edit address
    singleOrderMode = "shipped";
    await clickOrderLookupSubmit(singlePage.page);
    const shippedState = await waitFor(singlePage.page, () => {
      const heading = document.querySelector(
        "#orderTimelineContainer .order-status-result-heading"
      );
      if (!heading || heading.textContent.trim() !== "Shipped") return null;
      return {
        hasTrack: !!document.querySelector('#orderTimelineContainer a[href*="tools.usps.com"]'),
        buttons: Array.from(
          document.querySelectorAll("#orderTimelineContainer .orders-actions button")
        ).map((b) => b.textContent.trim()),
        hasChangeBtn: !!document.querySelector("#orderTimelineContainer .orders-change-btn")
      };
    });
    check(
      "shipped single-order lookup shows Track this shipment, Reorder, Print Receipt, Report an issue or exchange, and hides Cancel or edit address",
      shippedState &&
        shippedState.hasTrack === true &&
        shippedState.hasChangeBtn === false &&
        shippedState.buttons.length === 3 &&
        shippedState.buttons[0] === "Reorder" &&
        shippedState.buttons[1] === "Print Receipt" &&
        shippedState.buttons[2] === "Report an issue or exchange",
      JSON.stringify(shippedState)
    );
    check(
      "no uncaught page errors during single-order lookup flow",
      singlePage.pageErrors.length === 0
    );
    await singlePage.context.close();

    /* ------------------------------------------- 10: gift card eligibility & inline confirm */
    console.log(
      "\nScenario 10: gift card eligibility, live cancel refresh & inline send-now confirm"
    );
    const GIFT_CARD_ORDERS = {
      orders: [
        {
          sessionId: "cs_gc_active_order",
          placedAt: 1760100000,
          amountTotalCents: 7500,
          currency: "usd",
          status: "processing",
          delivery: "digital",
          trackingUrl: "",
          items: [
            {
              name: "Digital Gift Card ($50.00)",
              quantity: 1,
              unitCents: 5000,
              productId: "gift-card",
              variant: "Preset $50",
              kind: "gift-card",
              reorderable: false
            }
          ],
          claims: [],
          changeRequests: [],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_active_order",
              unitKey: "1-1",
              amountCents: 5000,
              recipientEmail: "early-bird@example.com",
              senderName: "Alex",
              deliverOn: "2027-07-15",
              deliverAt: 1815656400,
              status: "scheduled",
              sentAt: null,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: true
            },
            {
              sessionId: "cs_gc_active_order",
              unitKey: "1-2",
              amountCents: 2500,
              recipientEmail: "later-friend@example.com",
              senderName: "Alex",
              deliverOn: "2027-08-20",
              deliverAt: 1818766800,
              status: "scheduled",
              sentAt: null,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: true
            }
          ]
        },
        {
          sessionId: "cs_gc_cancelled_card",
          placedAt: 1760050000,
          amountTotalCents: 2500,
          currency: "usd",
          status: "processing",
          delivery: "digital",
          items: [],
          claims: [],
          changeRequests: [],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_cancelled_card",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "cancelled-rec@example.com",
              senderName: "Alex",
              deliverOn: "2027-07-15",
              deliverAt: 1815656400,
              status: "cancelled",
              sentAt: null,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: false,
              blockedReason: "cancelled",
              requiresConfirmation: false
            }
          ]
        },
        {
          sessionId: "cs_gc_refunded_order",
          placedAt: 1760040000,
          amountTotalCents: 2500,
          currency: "usd",
          status: "refunded",
          delivery: "digital",
          items: [],
          claims: [],
          changeRequests: [],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_refunded_order",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "refunded-rec@example.com",
              senderName: "Alex",
              deliverOn: null,
              deliverAt: 1760040000,
              status: "sent",
              sentAt: 1760040060,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: false,
              blockedReason: "order_refunded",
              requiresConfirmation: false
            }
          ]
        },
        {
          sessionId: "cs_gc_disputed_order",
          placedAt: 1760030000,
          amountTotalCents: 2500,
          currency: "usd",
          status: "disputed",
          delivery: "digital",
          items: [],
          claims: [],
          changeRequests: [],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_disputed_order",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "disputed-rec@example.com",
              senderName: "Alex",
              deliverOn: null,
              deliverAt: 1760030000,
              status: "sent",
              sentAt: 1760030060,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: false,
              blockedReason: "order_disputed",
              requiresConfirmation: false
            }
          ]
        },
        {
          sessionId: "cs_gc_pending_cancel_order",
          placedAt: 1760020000,
          amountTotalCents: 2500,
          currency: "usd",
          status: "processing",
          delivery: "digital",
          items: [],
          claims: [],
          changeRequests: [
            {
              id: "YL-CR-PEND-1",
              sessionId: "cs_gc_pending_cancel_order",
              requestType: "cancel_order",
              status: "pending",
              createdAt: 1760020100
            }
          ],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_pending_cancel_order",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "pending-rec@example.com",
              senderName: "Alex",
              deliverOn: "2027-07-15",
              deliverAt: 1815656400,
              status: "scheduled",
              sentAt: null,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: false,
              blockedReason: "pending_cancel",
              requiresConfirmation: false
            }
          ]
        }
      ],
      loyalty: null,
      claims: [],
      changeRequests: [],
      claimToken: "v1.gc-eligibility-claim-token.sig"
    };

    const gcPage = await pageWith(browser, base, {
      list: { status: 200, body: GIFT_CARD_ORDERS },
      giftCardResend: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        if (!parsedBody.confirm_early_send) {
          return {
            status: 400,
            body: {
              error: "Please confirm that you want to send this scheduled gift card early.",
              code: "confirm_early_send_required"
            }
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            action: "sent_now",
            delivery: {
              sessionId: parsedBody.session_id,
              unitKey: parsedBody.unit_key,
              amountCents: 5000,
              recipientEmail: "early-bird@example.com",
              senderName: "Alex",
              deliverOn: "2027-07-15",
              deliverAt: 1815656400,
              status: "sent",
              sentAt: 1760100500,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: false
            }
          }
        };
      },
      changeRequest: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        return {
          status: 201,
          body: {
            ok: true,
            reference: "YL-CR-GC-CANCEL",
            emailed: true,
            changeRequest: {
              id: "YL-CR-GC-CANCEL",
              sessionId: parsedBody.session_id,
              requestType: parsedBody.request_type,
              status: "pending",
              createdAt: 1760100900
            }
          }
        };
      }
    });

    await gcPage.page.goto(`${base}/orders.html?token=v1.gc-elig.sig`, {
      waitUntil: "networkidle2"
    });
    const gcCardsReady = await waitFor(
      gcPage.page,
      () =>
        document.querySelectorAll(".orders-card").length === 5 &&
        !document.querySelector(".orders-gift-cards-loading")
    );
    check("five gift-card eligibility order cards rendered", !!gcCardsReady);

    const blockedAudit = await gcPage.page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".orders-card"));
      return cards.map((card) => {
        const rows = Array.from(card.querySelectorAll(".orders-gift-card-row"));
        return rows.map((row) => {
          const badge = row.querySelector(".orders-gift-status");
          const note = row.querySelector(".orders-gift-block-note");
          const btn = row.querySelector(".orders-gift-resend-btn");
          return {
            unitKey: row.getAttribute("data-unit-key"),
            badgeText: badge ? badge.textContent.trim() : "",
            badgeClass: badge ? badge.className : "",
            noteVisible: !!(note && !note.hidden),
            noteText: note ? note.textContent.trim() : "",
            btnVisible: !!(btn && !btn.hidden),
            btnDisabled: !!(btn && btn.disabled)
          };
        });
      });
    });

    const cancelledRow = blockedAudit[1][0];
    check(
      "cancelled gift card renders Cancelled badge (is-cancelled), explanation, and no active button",
      cancelledRow.badgeText === "Cancelled" &&
        /\bis-cancelled\b/.test(cancelledRow.badgeClass) &&
        cancelledRow.noteVisible &&
        /cancelled/i.test(cancelledRow.noteText) &&
        !cancelledRow.btnVisible &&
        cancelledRow.btnDisabled,
      JSON.stringify(cancelledRow)
    );

    const refundedRow = blockedAudit[2][0];
    check(
      "refunded order gift card renders Delivery paused badge, explanation, and no active button",
      refundedRow.badgeText === "Delivery paused" &&
        /\bis-paused\b/.test(refundedRow.badgeClass) &&
        refundedRow.noteVisible &&
        /refunded/i.test(refundedRow.noteText) &&
        !refundedRow.btnVisible &&
        refundedRow.btnDisabled,
      JSON.stringify(refundedRow)
    );

    const disputedRow = blockedAudit[3][0];
    check(
      "disputed order gift card renders Delivery paused badge, explanation, and no active button",
      disputedRow.badgeText === "Delivery paused" &&
        disputedRow.noteVisible &&
        /review/i.test(disputedRow.noteText) &&
        !disputedRow.btnVisible &&
        disputedRow.btnDisabled,
      JSON.stringify(disputedRow)
    );

    const pendingCancelRow = blockedAudit[4][0];
    check(
      "pending cancel_order gift card renders Delivery paused badge, explanation, and no active button",
      pendingCancelRow.badgeText === "Delivery paused" &&
        pendingCancelRow.noteVisible &&
        /cancellation/i.test(pendingCancelRow.noteText) &&
        !pendingCancelRow.btnVisible &&
        pendingCancelRow.btnDisabled,
      JSON.stringify(pendingCancelRow)
    );

    // Clicking Send now on scheduled card 1-1 opens inline confirmation with zero network requests
    const sendNowSelector =
      '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"] .orders-gift-resend-btn';
    await gcPage.page.click(sendNowSelector);
    const confirmOpenState = await gcPage.page.evaluate(() => {
      const row = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"]'
      );
      const strip = row.querySelector(".orders-gift-confirm");
      const text = strip.querySelector(".orders-gift-confirm-text").textContent.trim();
      const sendBtn = strip.querySelector(".orders-gift-confirm-send");
      const keepBtn = strip.querySelector(".orders-gift-confirm-keep");
      return {
        visible: !strip.hidden,
        text,
        sendText: sendBtn.textContent.trim(),
        keepText: keepBtn.textContent.trim(),
        sendHeight: sendBtn.getBoundingClientRect().height,
        keepHeight: keepBtn.getBoundingClientRect().height,
        focusedKeep: document.activeElement === keepBtn
      };
    });
    check(
      "clicking Send now opens inline confirmation strip showing email & scheduled date with 44px buttons and zero network requests",
      confirmOpenState.visible &&
        confirmOpenState.text.includes("early-bird@example.com") &&
        /Jul 15, 2027/i.test(confirmOpenState.text) &&
        confirmOpenState.sendText === "Confirm send now" &&
        confirmOpenState.keepText === "Keep scheduled" &&
        confirmOpenState.sendHeight >= 44 &&
        confirmOpenState.keepHeight >= 44 &&
        confirmOpenState.focusedKeep &&
        gcPage.seen.giftCardResends.length === 0,
      JSON.stringify({ confirmOpenState, resends: gcPage.seen.giftCardResends })
    );

    // Print CSS hides gift card action buttons and inline confirmation controls
    await gcPage.page.emulateMediaType("print");
    const printHidden = await gcPage.page.evaluate(() => {
      const row = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"]'
      );
      const strip = row.querySelector(".orders-gift-confirm");
      const btn2 = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-2"] .orders-gift-resend-btn'
      );
      return {
        confirmDisplay: window.getComputedStyle(strip).display,
        btnDisplay: window.getComputedStyle(btn2).display
      };
    });
    await gcPage.page.emulateMediaType("screen");
    check(
      "@media print hides both .orders-gift-resend-btn and .orders-gift-confirm",
      printHidden.confirmDisplay === "none" && printHidden.btnDisplay === "none",
      JSON.stringify(printHidden)
    );

    // Clicking Keep scheduled closes prompt with zero network requests and restores focus to Send now
    await gcPage.page.click(
      '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"] .orders-gift-confirm-keep'
    );
    const afterKeepState = await gcPage.page.evaluate(() => {
      const row = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"]'
      );
      const strip = row.querySelector(".orders-gift-confirm");
      const btn = row.querySelector(".orders-gift-resend-btn");
      return {
        stripHidden: strip.hidden,
        btnVisible: !btn.hidden,
        focusedBtn: document.activeElement === btn
      };
    });
    check(
      "clicking Keep scheduled closes prompt, restores focus to Send now, and sends no request",
      afterKeepState.stripHidden &&
        afterKeepState.btnVisible &&
        afterKeepState.focusedBtn &&
        gcPage.seen.giftCardResends.length === 0,
      JSON.stringify(afterKeepState)
    );

    // Confirming Send now sends confirm_early_send: true and updates badge to Sent
    await gcPage.page.click(sendNowSelector);
    await gcPage.page.click(
      '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"] .orders-gift-confirm-send'
    );
    const afterConfirmSend = await waitFor(gcPage.page, () => {
      const row = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-1"]'
      );
      const badge = row.querySelector(".orders-gift-status");
      if (!badge || !/\bis-sent\b/.test(badge.className)) return null;
      const feedback = row.querySelector(".orders-gift-feedback");
      return {
        badgeText: badge.textContent.trim(),
        feedbackText: feedback ? feedback.textContent.trim() : "",
        feedbackRole: feedback ? feedback.getAttribute("role") : "",
        stripHidden: row.querySelector(".orders-gift-confirm").hidden
      };
    });
    const postedResend =
      gcPage.seen.giftCardResends.length === 1
        ? JSON.parse(gcPage.seen.giftCardResends[0].body || "{}")
        : null;
    check(
      "clicking Confirm send now posts confirm_early_send: true, updates badge to Sent, and announces status",
      !!afterConfirmSend &&
        afterConfirmSend.stripHidden &&
        afterConfirmSend.feedbackRole === "status" &&
        /early-bird@example\.com/.test(afterConfirmSend.feedbackText) &&
        postedResend &&
        postedResend.confirm_early_send === true &&
        postedResend.unit_key === "1-1",
      JSON.stringify({ afterConfirmSend, postedResend })
    );

    // Submitting cancel_order on cs_gc_active_order immediately pauses remaining scheduled card 1-2 without reload
    await gcPage.page.click(".orders-card:first-child .orders-change-btn");
    await waitFor(gcPage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    await gcPage.page.click("#ordersChangeSubmitBtn");
    const cancelSuccess = await waitFor(gcPage.page, () => {
      const box = document.getElementById("ordersChangeSuccess");
      return box && !box.hidden ? box.textContent : "";
    });
    const row2AfterCancel = await gcPage.page.evaluate(() => {
      const row = document.querySelector(
        '.orders-card:first-child .orders-gift-card-row[data-unit-key="1-2"]'
      );
      const badge = row.querySelector(".orders-gift-status");
      const note = row.querySelector(".orders-gift-block-note");
      const btn = row.querySelector(".orders-gift-resend-btn");
      return {
        badgeText: badge ? badge.textContent.trim() : "",
        badgeClass: badge ? badge.className : "",
        noteVisible: !!(note && !note.hidden),
        noteText: note ? note.textContent.trim() : "",
        btnVisible: !!(btn && !btn.hidden),
        btnDisabled: !!(btn && btn.disabled)
      };
    });
    check(
      "submitting cancel_order immediately updates gift card rows on that order card to Delivery paused with controls disabled",
      /YL-CR-GC-CANCEL/.test(cancelSuccess || "") &&
        row2AfterCancel.badgeText === "Delivery paused" &&
        /\bis-paused\b/.test(row2AfterCancel.badgeClass) &&
        row2AfterCancel.noteVisible &&
        /cancellation/i.test(row2AfterCancel.noteText) &&
        !row2AfterCancel.btnVisible &&
        row2AfterCancel.btnDisabled,
      JSON.stringify({ cancelSuccess, row2AfterCancel })
    );
    check(
      "no uncaught page errors during gift card eligibility & confirmation flow",
      gcPage.pageErrors.length === 0,
      gcPage.pageErrors.join(" | ")
    );
    await gcPage.context.close();

    // ------------------------------------------------------------------
    // Scenario 11: Gift card button Label in Name (EN/ES) & focus fallback
    // ------------------------------------------------------------------
    console.log("Scenario 11: gift card button Label in Name (EN/ES) & focus fallback");
    const GC_A11Y_ORDERS = {
      orders: [
        {
          sessionId: "cs_gc_a11y_order",
          placedAt: 1760100000,
          amountTotalCents: 10000,
          currency: "usd",
          status: "paid",
          delivery: "digital",
          items: [
            {
              name: "Digital Gift Card",
              option: "$25",
              quantity: 4,
              amountTotalCents: 10000,
              unitAmountCents: 2500
            }
          ],
          claims: [],
          changeRequests: [],
          giftCardDeliveries: [
            {
              sessionId: "cs_gc_a11y_order",
              unitKey: "u-sched",
              amountCents: 2500,
              recipientEmail: "sched-a11y@example.com",
              senderName: "Alex",
              deliverOn: "2027-08-20",
              deliverAt: 1818766800,
              status: "scheduled",
              sentAt: null,
              resendCount: 0,
              lastResentAt: null,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: true
            },
            {
              sessionId: "cs_gc_a11y_order",
              unitKey: "u-sent",
              amountCents: 2500,
              recipientEmail: "resend-a11y@example.com",
              senderName: "Alex",
              deliverOn: null,
              deliverAt: 1760100000,
              status: "sent",
              sentAt: 1760100060,
              resendCount: 4,
              lastResentAt: 1760100120,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: false
            },
            {
              sessionId: "cs_gc_a11y_order",
              unitKey: "u-limit",
              amountCents: 2500,
              recipientEmail: "limit-a11y@example.com",
              senderName: "Alex",
              deliverOn: null,
              deliverAt: 1760100000,
              status: "sent",
              sentAt: 1760100060,
              resendCount: 5,
              lastResentAt: 1760100180,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: false,
              blockedReason: "resend_limit_reached",
              requiresConfirmation: false
            },
            {
              sessionId: "cs_gc_a11y_order",
              unitKey: "u-retry",
              amountCents: 2500,
              recipientEmail: "retry-a11y@example.com",
              senderName: "Alex",
              deliverOn: null,
              deliverAt: 1760100000,
              status: "sent",
              sentAt: 1760100060,
              resendCount: 1,
              lastResentAt: 1760100100,
              maxResends: 5,
              cooldownSeconds: 300,
              canAct: true,
              blockedReason: null,
              requiresConfirmation: false
            }
          ]
        }
      ],
      loyalty: null,
      claims: [],
      changeRequests: [],
      claimToken: "v1.gc-a11y-claim-token.sig"
    };

    const gcA11yPage = await pageWith(browser, base, {
      list: { status: 200, body: GC_A11Y_ORDERS },
      giftCardResend: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        if (parsedBody.unit_key === "u-sent") {
          return {
            status: 200,
            body: {
              ok: true,
              action: "resent",
              delivery: {
                sessionId: "cs_gc_a11y_order",
                unitKey: "u-sent",
                amountCents: 2500,
                recipientEmail: "resend-a11y@example.com",
                senderName: "Alex",
                deliverOn: null,
                deliverAt: 1760100000,
                status: "sent",
                sentAt: 1760100060,
                resendCount: 5,
                lastResentAt: 1760100999,
                maxResends: 5,
                cooldownSeconds: 300,
                canAct: false,
                blockedReason: "resend_limit_reached",
                requiresConfirmation: false
              }
            }
          };
        }
        if (parsedBody.unit_key === "u-sched") {
          return {
            status: 409,
            body: {
              ok: false,
              error: "This gift card delivery was cancelled and cannot be resent.",
              delivery: {
                sessionId: "cs_gc_a11y_order",
                unitKey: "u-sched",
                amountCents: 2500,
                recipientEmail: "sched-a11y@example.com",
                senderName: "Alex",
                deliverOn: "2027-08-20",
                deliverAt: 1818766800,
                status: "cancelled",
                sentAt: null,
                resendCount: 0,
                lastResentAt: null,
                maxResends: 5,
                cooldownSeconds: 300,
                canAct: false,
                blockedReason: "cancelled",
                requiresConfirmation: false
              }
            }
          };
        }
        return {
          status: 500,
          body: { ok: false, error: "Temporary delivery outage." }
        };
      }
    });

    await gcA11yPage.page.goto(`${base}/orders.html?token=v1.gc-a11y.sig`, {
      waitUntil: "networkidle2"
    });
    const gcA11yReady = await waitFor(
      gcA11yPage.page,
      () => document.querySelectorAll(".orders-gift-card-row").length === 4
    );
    check("four gift card rows rendered for a11y & focus fallback scenario", !!gcA11yReady);

    const readGiftBtnLabels = () =>
      gcA11yPage.page.evaluate(() => {
        const keys = ["u-sched", "u-sent", "u-limit"];
        return keys.map((unitKey) => {
          const btn = document.querySelector(
            `.orders-gift-card-row[data-unit-key="${unitKey}"] .orders-gift-resend-btn`
          );
          const visible = btn ? btn.textContent.trim() : "";
          const aria = btn ? btn.getAttribute("aria-label") || "" : "";
          const tpl = btn ? btn.getAttribute("data-i18n-tpl-aria-label") || "" : "";
          return {
            unitKey,
            visible,
            aria,
            tpl,
            labelInName: Boolean(visible && aria.toLowerCase().includes(visible.toLowerCase())),
            startsWithLabel: Boolean(
              visible && aria.toLowerCase().startsWith(visible.toLowerCase())
            )
          };
        });
      });

    const enLabels = await readGiftBtnLabels();
    check(
      "EN gift card action buttons start aria-label with exact visible text for scheduled, resend, and resend_limit_reached",
      enLabels.length === 3 &&
        enLabels.every((r) => r.labelInName && r.startsWithLabel) &&
        enLabels[0].visible === "Send now" &&
        enLabels[0].aria === "Send now: gift card to sched-a11y@example.com" &&
        enLabels[0].tpl === "orders.giftSendNowAria" &&
        enLabels[1].visible === "Resend gift card" &&
        enLabels[1].aria === "Resend gift card to resend-a11y@example.com" &&
        enLabels[1].tpl === "orders.giftResendAria" &&
        enLabels[2].visible === "Resend limit reached" &&
        enLabels[2].aria === "Resend limit reached for limit-a11y@example.com" &&
        enLabels[2].tpl === "orders.giftResendLimitAria",
      JSON.stringify(enLabels)
    );

    // Switch live to Spanish and verify Label in Name + no stale aria-labels
    await gcA11yPage.page.evaluate(async () => {
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("es", { persist: false });
      }
    });
    const esLabels = await readGiftBtnLabels();
    check(
      "ES gift card action buttons start aria-label with exact visible text for scheduled, resend, and resend_limit_reached",
      esLabels.length === 3 &&
        esLabels.every((r) => r.labelInName && r.startsWithLabel) &&
        esLabels[0].visible === "Enviar ahora" &&
        esLabels[0].aria === "Enviar ahora: tarjeta de regalo a sched-a11y@example.com" &&
        esLabels[1].visible === "Reenviar tarjeta de regalo" &&
        esLabels[1].aria === "Reenviar tarjeta de regalo a resend-a11y@example.com" &&
        esLabels[2].visible === "Límite de reenvíos alcanzado" &&
        esLabels[2].aria === "Límite de reenvíos alcanzado para limit-a11y@example.com",
      JSON.stringify(esLabels)
    );

    // Switch back to EN for focus fallback assertions
    await gcA11yPage.page.evaluate(async () => {
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("en", { persist: false });
      }
    });

    // 1) Resending u-sent transitions to resend_limit_reached (disabled button) -> focus moves to .orders-gift-feedback
    await gcA11yPage.page.click(
      '.orders-gift-card-row[data-unit-key="u-sent"] .orders-gift-resend-btn'
    );
    const limitFocusState = await waitFor(gcA11yPage.page, () => {
      const row = document.querySelector('.orders-gift-card-row[data-unit-key="u-sent"]');
      const btn = row.querySelector(".orders-gift-resend-btn");
      const fb = row.querySelector(".orders-gift-feedback");
      if (!fb || fb.hidden || !btn.disabled) return null;
      return {
        btnDisabled: btn.disabled,
        btnHidden: btn.hidden,
        btnText: btn.textContent.trim(),
        btnAria: btn.getAttribute("aria-label") || "",
        fbTabindex: fb.getAttribute("tabindex"),
        activeIsFeedback: document.activeElement === fb,
        activeTag: document.activeElement ? document.activeElement.tagName : ""
      };
    });
    check(
      "send response entering resend_limit_reached focuses .orders-gift-feedback with tabindex=-1 and updates aria-label",
      !!limitFocusState &&
        limitFocusState.btnDisabled &&
        !limitFocusState.btnHidden &&
        limitFocusState.btnText === "Resend limit reached" &&
        limitFocusState.btnAria === "Resend limit reached for resend-a11y@example.com" &&
        limitFocusState.fbTabindex === "-1" &&
        limitFocusState.activeIsFeedback,
      JSON.stringify(limitFocusState)
    );

    // 2) Early-sending u-sched returns cancelled (hidden button) -> focus moves to .orders-gift-feedback
    await gcA11yPage.page.click(
      '.orders-gift-card-row[data-unit-key="u-sched"] .orders-gift-resend-btn'
    );
    await gcA11yPage.page.click(
      '.orders-gift-card-row[data-unit-key="u-sched"] .orders-gift-confirm-send'
    );
    const cancelledFocusState = await waitFor(gcA11yPage.page, () => {
      const row = document.querySelector('.orders-gift-card-row[data-unit-key="u-sched"]');
      const btn = row.querySelector(".orders-gift-resend-btn");
      const fb = row.querySelector(".orders-gift-feedback");
      if (!fb || fb.hidden || !btn.hidden) return null;
      return {
        btnHidden: btn.hidden,
        fbTabindex: fb.getAttribute("tabindex"),
        activeIsFeedback: document.activeElement === fb,
        activeTag: document.activeElement ? document.activeElement.tagName : ""
      };
    });
    check(
      "send response entering hidden cancelled state focuses .orders-gift-feedback with tabindex=-1 instead of dropping to body",
      !!cancelledFocusState &&
        cancelledFocusState.btnHidden &&
        cancelledFocusState.fbTabindex === "-1" &&
        cancelledFocusState.activeIsFeedback,
      JSON.stringify(cancelledFocusState)
    );

    // 3) Transient 500 on u-retry keeps actionBtn enabled -> focus returns to actionBtn for immediate retry
    await gcA11yPage.page.click(
      '.orders-gift-card-row[data-unit-key="u-retry"] .orders-gift-resend-btn'
    );
    const retryFocusState = await waitFor(gcA11yPage.page, () => {
      const row = document.querySelector('.orders-gift-card-row[data-unit-key="u-retry"]');
      const btn = row.querySelector(".orders-gift-resend-btn");
      const fb = row.querySelector(".orders-gift-feedback");
      if (!fb || fb.hidden || btn.disabled) return null;
      return {
        btnDisabled: btn.disabled,
        btnHidden: btn.hidden,
        activeIsBtn: document.activeElement === btn,
        activeTag: document.activeElement ? document.activeElement.tagName : ""
      };
    });
    check(
      "transient send error leaving button enabled restores focus to the action button",
      !!retryFocusState &&
        !retryFocusState.btnDisabled &&
        !retryFocusState.btnHidden &&
        retryFocusState.activeIsBtn,
      JSON.stringify(retryFocusState)
    );

    check(
      "no uncaught page errors during gift card a11y & focus fallback scenario",
      gcA11yPage.pageErrors.length === 0,
      gcA11yPage.pageErrors.join(" | ")
    );
    await gcA11yPage.context.close();

    /* ----------------------------------------------------------------------
       Scenario 12: Gift set & custom box reorder hydration, sold-out skips,
       and legacy rebuild links
       ---------------------------------------------------------------------- */
    console.log(
      "\nScenario 12: gift set & custom box reorder hydration, sold-out skips, and legacy rebuild links"
    );
    const variantBundle = (catalog.bundles || []).find((b) => {
      if (!b || b.inStock === false || !Array.isArray(b.productIds) || !b.productIds.length) {
        return false;
      }
      const members = b.productIds.map((pid) => catalog.products.find((p) => p && p.id === pid));
      if (members.some((m) => !m || m.inStock === false || m.comingSoon)) return false;
      return members.some(
        (m) =>
          m.variants &&
          Array.isArray(m.variants.options) &&
          m.variants.options.some((o) => o && !o.soldOut)
      );
    });
    const bundleChoices = {};
    if (variantBundle) {
      variantBundle.productIds.forEach((pid) => {
        const m = catalog.products.find((p) => p && p.id === pid);
        const open =
          m && m.variants && Array.isArray(m.variants.options)
            ? m.variants.options.find((o) => o && !o.soldOut)
            : null;
        if (open) bundleChoices[pid] = open.label;
      });
    }
    const boxCfg = (catalog.shop && catalog.shop.customBox) || {};
    const boxEligibleCats = Array.isArray(boxCfg.eligibleCategories)
      ? boxCfg.eligibleCategories
      : [];
    const boxCandidates = catalog.products.filter(
      (p) =>
        p &&
        p.inStock !== false &&
        !p.comingSoon &&
        p.id !== "yallternative-gift-card" &&
        p.id !== "gift-card" &&
        (!boxEligibleCats.length || boxEligibleCats.includes(p.category))
    );
    const boxMemberProducts = boxCandidates.slice(0, Number(boxCfg.minItems) || 3);
    const boxIds = boxMemberProducts.map((p) => p.id);
    const boxVariants = {};
    boxMemberProducts.forEach((p) => {
      const open =
        p.variants && Array.isArray(p.variants.options)
          ? p.variants.options.find((o) => o && !o.soldOut)
          : null;
      if (open) boxVariants[p.id] = open.label;
    });

    check(
      "live catalog has a variant-bearing bundle and eligible custom-box products for kit reorder test",
      Boolean(variantBundle && Object.keys(bundleChoices).length > 0 && boxIds.length >= 3)
    );

    const kitOrdersPayload = {
      orders: [
        {
          sessionId: "cs_test_kits_valid",
          placedAt: 1759000000,
          amountTotalCents: 9500,
          currency: "usd",
          status: "shipped",
          items: [
            {
              name: variantBundle.name,
              quantity: 1,
              unitCents: 100, // intentionally stale to confirm live kit pricing
              productId: variantBundle.id,
              variant: "",
              kind: "gift-set",
              bundleVariants: bundleChoices,
              reorderable: true
            },
            {
              name: `Build-Your-Own Box (${boxIds.length} items)`,
              quantity: 1,
              unitCents: 100,
              productId: "custom-box",
              variant: "",
              kind: "custom-box",
              boxProductIds: boxIds,
              ...(Object.keys(boxVariants).length ? { bundleVariants: boxVariants } : {}),
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_kits_legacy",
          placedAt: 1758000000,
          amountTotalCents: 4500,
          currency: "usd",
          status: "shipped",
          items: [
            {
              name: variantBundle.name,
              quantity: 1,
              unitCents: 4500,
              productId: variantBundle.id,
              variant: "",
              kind: "gift-set",
              reorderable: false
            }
          ]
        },
        {
          sessionId: "cs_test_kits_soldout_member",
          placedAt: 1757000000,
          amountTotalCents: 6300,
          currency: "usd",
          status: "shipped",
          items: [
            {
              name: plainProduct.name,
              quantity: 1,
              unitCents: Math.round(plainProduct.price * 100),
              productId: plainProduct.id,
              variant: "",
              kind: "product",
              reorderable: true
            },
            {
              name: variantBundle.name,
              quantity: 1,
              unitCents: 4500,
              productId: variantBundle.id,
              variant: "",
              kind: "gift-set",
              bundleVariants: {
                ...bundleChoices,
                [Object.keys(bundleChoices)[0]]: "Nonexistent Sold-Out Option"
              },
              reorderable: true
            }
          ]
        }
      ],
      loyalty: { balance: 20, threshold: 100, rewardCents: 500, pointsToReward: 80 },
      claims: [],
      claimToken: "v1.mock-kit-claim-token.sig"
    };

    const kitPage = await pageWith(browser, base, {
      list: { status: 200, body: kitOrdersPayload }
    });
    await kitPage.page.goto(`${base}/orders.html?token=v1.kits-token.sig`, {
      waitUntil: "networkidle2"
    });
    await kitPage.page.waitForSelector(".orders-card", { timeout: 5000 });

    // 1. Reorder valid gift-set + custom-box
    await kitPage.page.click('.orders-reorder-btn[data-session-id="cs_test_kits_valid"]');
    await kitPage.page.waitForFunction(
      () => {
        const d = document.getElementById("yl-cart-drawer");
        return (
          window.YLCart &&
          window.YLCart.items().length === 2 &&
          Boolean(
            d &&
            (d.matches(":popover-open") ||
              d.getAttribute("data-open") === "true" ||
              d.classList.contains("open"))
          )
        );
      },
      { timeout: 5000 }
    );
    const reorderedKits = await kitPage.page.evaluate(() => {
      const d = document.getElementById("yl-cart-drawer");
      return {
        items: window.YLCart.items(),
        drawerOpen: Boolean(
          d &&
          (d.matches(":popover-open") ||
            d.getAttribute("data-open") === "true" ||
            d.classList.contains("open"))
        ),
        noteText: document
          .querySelector(".orders-card:nth-child(1) .orders-reorder-note")
          .textContent.trim(),
        hasRebuildLink: Boolean(
          document.querySelector(".orders-card:nth-child(1) .orders-rebuild-link")
        )
      };
    });
    const sortObj = (obj) =>
      Object.fromEntries(
        Object.keys(obj || {})
          .sort()
          .map((k) => [k, obj[k]])
      );
    const reorderedSet = reorderedKits.items.find((i) => i.id === `bundle-${variantBundle.id}`);
    const reorderedBox = reorderedKits.items.find((i) => i.id === "custom-box");
    check(
      "reordering a gift set adds bundle-<id> with saved bundleVariants and live kit price",
      Boolean(
        reorderedSet &&
        reorderedSet.price > 1 &&
        JSON.stringify(sortObj(reorderedSet.bundleVariants)) ===
          JSON.stringify(sortObj(bundleChoices))
      ),
      JSON.stringify(reorderedSet)
    );
    check(
      "reordering a custom box adds custom-box with saved boxProductIds, bundleVariants, and live price",
      Boolean(
        reorderedBox &&
        reorderedBox.price > 1 &&
        JSON.stringify(reorderedBox.boxProductIds) === JSON.stringify(boxIds) &&
        (!Object.keys(boxVariants).length ||
          JSON.stringify(sortObj(reorderedBox.bundleVariants)) ===
            JSON.stringify(sortObj(boxVariants)))
      ),
      JSON.stringify(reorderedBox)
    );
    check(
      "reordering valid kits opens cart drawer with no rebuild link needed",
      reorderedKits.drawerOpen && !reorderedKits.hasRebuildLink,
      JSON.stringify({
        drawerOpen: reorderedKits.drawerOpen,
        hasRebuildLink: reorderedKits.hasRebuildLink
      })
    );

    // Reload to prove sanitizeStoredItems keeps both hydrated kit lines
    await kitPage.page.reload({ waitUntil: "networkidle2" });
    const afterReloadKits = await kitPage.page.evaluate(() =>
      window.YLCart ? window.YLCart.items() : []
    );
    check(
      "reordered gift set and custom box survive page reload without being dropped by sanitizeStoredItems",
      afterReloadKits.length === 2 &&
        afterReloadKits.some((i) => i.id === `bundle-${variantBundle.id}`) &&
        afterReloadKits.some((i) => i.id === "custom-box"),
      JSON.stringify(afterReloadKits)
    );

    // Clear cart and reload orders list for legacy + sold-out tests
    await kitPage.page.evaluate(() => window.YLCart && window.YLCart.clear());
    await kitPage.page.goto(`${base}/orders.html?token=v1.kits-token-2.sig`, {
      waitUntil: "networkidle2"
    });
    await kitPage.page.waitForSelector(".orders-card", { timeout: 5000 });

    // 2. Legacy gift set (reorderable: false) shows shop.html rebuild link
    await kitPage.page.click('.orders-reorder-btn[data-session-id="cs_test_kits_legacy"]');
    const legacyResult = await kitPage.page.evaluate(() => {
      const link = document.querySelector(".orders-card:nth-child(2) .orders-rebuild-link");
      return {
        cartCount: window.YLCart ? window.YLCart.count() : -1,
        linkHref: link ? link.getAttribute("href") : null,
        linkText: link ? link.textContent.trim() : ""
      };
    });
    check(
      "legacy gift set without saved choices skips cart add and shows direct shop.html rebuild link",
      legacyResult.cartCount === 0 &&
        legacyResult.linkHref === "shop.html" &&
        legacyResult.linkText.length > 0,
      JSON.stringify(legacyResult)
    );

    // 3. Gift set with sold-out/unknown member option is skipped cleanly while plain product is added + rebuild link shown
    await kitPage.page.click('.orders-reorder-btn[data-session-id="cs_test_kits_soldout_member"]');
    await kitPage.page.waitForFunction(() => window.YLCart && window.YLCart.items().length === 1, {
      timeout: 5000
    });
    const soldOutResult = await kitPage.page.evaluate(() => {
      const link = document.querySelector(".orders-card:nth-child(3) .orders-rebuild-link");
      return {
        items: window.YLCart ? window.YLCart.items() : [],
        linkHref: link ? link.getAttribute("href") : null
      };
    });
    check(
      "kit with unavailable member option is skipped while valid product is added and shop.html rebuild link is shown",
      soldOutResult.items.length === 1 &&
        soldOutResult.items[0].id === plainProduct.id &&
        soldOutResult.linkHref === "shop.html",
      JSON.stringify(soldOutResult)
    );
    check(
      "no uncaught page errors during kit reorder flow",
      kitPage.pageErrors.length === 0,
      kitPage.pageErrors.join(" | ")
    );
    await kitPage.context.close();

    // --- Alt-Points statement, reward vault, manual redemption, and cart drawer ---
    console.log("\n--- Alt-Points statement, reward vault, and cart drawer ---");
    const initialLoyalty = {
      balance: 140,
      threshold: 100,
      rewardCents: 500,
      pointsToReward: 0,
      canRedeem: true,
      entries: [
        {
          id: "loy_1",
          points: 80,
          reason: "order",
          orderId: "cs_test_newest",
          createdAt: Date.UTC(2026, 11, 20)
        },
        {
          id: "loy_2",
          points: -100,
          reason: "redemption",
          orderId: "cs_test_older",
          createdAt: Date.UTC(2026, 11, 14)
        },
        {
          id: "loy_3",
          points: 160,
          reason: "order",
          orderId: "cs_test_older",
          createdAt: Date.UTC(2026, 11, 12)
        }
      ],
      rewards: [
        {
          id: "rw_1",
          code: "ALT5-8K2M",
          amountCents: 500,
          pointsSpent: 100,
          expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400,
          status: "active",
          createdAt: 1760500000
        }
      ]
    };
    const afterRedeemLoyalty = {
      balance: 40,
      threshold: 100,
      rewardCents: 500,
      pointsToReward: 60,
      canRedeem: false,
      entries: [
        {
          id: "loy_4",
          points: -100,
          reason: "redemption",
          orderId: null,
          createdAt: Date.now()
        },
        ...initialLoyalty.entries
      ],
      rewards: [
        {
          id: "rw_2",
          code: "ALT5-NEW1",
          amountCents: 500,
          pointsSpent: 100,
          expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400,
          status: "active",
          createdAt: Math.floor(Date.now() / 1000)
        },
        ...initialLoyalty.rewards
      ]
    };
    let currentLoyalty = initialLoyalty;
    const loyPage = await pageWith(browser, base, {
      list: {
        status: 200,
        body: {
          ...ORDERS,
          sessionToken: "sess_loyalty_vault_tok",
          loyalty: initialLoyalty
        }
      },
      loyaltyBalance: () => ({ status: 200, body: currentLoyalty }),
      loyaltyRedeem: () => {
        currentLoyalty = afterRedeemLoyalty;
        return {
          status: 200,
          body: {
            ok: true,
            reward: afterRedeemLoyalty.rewards[0],
            promo: {
              valid: true,
              code: "ALT5-NEW1",
              kind: "amount",
              amountOffCents: 500,
              minimumAmountCents: 0,
              firstTimeOnly: false
            },
            loyalty: afterRedeemLoyalty
          }
        };
      }
    });
    await loyPage.page.goto(`${base}/orders.html?token=loyalty_tok#list`, {
      waitUntil: "networkidle0"
    });
    const vaultInitial = await waitFor(loyPage.page, () => {
      const bal = document.querySelector(".orders-loyalty-balance");
      const code = document.querySelector(".orders-loyalty-code");
      const rows = document.querySelectorAll(".orders-loyalty-table tbody tr");
      const redeemBtn = document.querySelector(".orders-loyalty-redeem-btn");
      if (!bal || !code || !rows.length || !redeemBtn) return null;
      return {
        balText: bal.textContent.trim(),
        codeText: code.textContent.trim(),
        historyRows: rows.length,
        redeemText: redeemBtn.textContent.trim(),
        hasCopy: !!document.querySelector(".orders-loyalty-copy-btn"),
        hasApply: !!document.querySelector(".orders-loyalty-apply-btn")
      };
    });
    check(
      "Alt-Points vault renders balance (140), active code (ALT5-8K2M), Copy/Apply buttons, redeem CTA, and history table",
      !!vaultInitial &&
        /140/.test(vaultInitial.balText) &&
        vaultInitial.codeText === "ALT5-8K2M" &&
        vaultInitial.historyRows === 3 &&
        vaultInitial.hasCopy &&
        vaultInitial.hasApply &&
        /100/.test(vaultInitial.redeemText),
      JSON.stringify(vaultInitial)
    );

    // Click Redeem 100 points for $5
    await loyPage.page.click(".orders-loyalty-redeem-btn");
    const vaultAfterRedeem = await waitFor(loyPage.page, () => {
      const bal = document.querySelector(".orders-loyalty-balance");
      const codes = Array.from(document.querySelectorAll(".orders-loyalty-code")).map((el) =>
        el.textContent.trim()
      );
      const rows = document.querySelectorAll(".orders-loyalty-table tbody tr");
      if (!bal || !/40/.test(bal.textContent) || !codes.includes("ALT5-NEW1")) return null;
      return {
        balText: bal.textContent.trim(),
        codes,
        historyRows: rows.length,
        redeemGone: !document.querySelector(".orders-loyalty-redeem-btn")
      };
    });
    check(
      "manual Redeem calls POST /api/loyalty/redeem with Bearer token, updates balance to 40, and adds ALT5-NEW1 to vault & history",
      !!vaultAfterRedeem &&
        loyPage.seen.loyaltyRedeem.length === 1 &&
        loyPage.seen.loyaltyRedeem[0].auth === "Bearer sess_loyalty_vault_tok" &&
        vaultAfterRedeem.codes.includes("ALT5-NEW1") &&
        vaultAfterRedeem.codes.includes("ALT5-8K2M") &&
        vaultAfterRedeem.historyRows === 4 &&
        vaultAfterRedeem.redeemGone,
      JSON.stringify({ vaultAfterRedeem, seen: loyPage.seen.loyaltyRedeem })
    );

    // Seed an item in cart (keeping drawer closed) and click Apply to cart on ALT5-NEW1
    await loyPage.page.evaluate((prod) => {
      if (window.YLCart && typeof window.YLCart.addItem === "function") {
        window.YLCart.addItem({ id: prod.id, name: prod.name, price: prod.price, qty: 1 });
        if (typeof window.YLCart.close === "function") window.YLCart.close();
      }
    }, plainProduct);
    await loyPage.page.click(".orders-loyalty-apply-btn");
    const drawerAfterApply = await waitFor(loyPage.page, () => {
      const drawer = document.querySelector(".yl-cart-drawer.is-open, #yl-cart-drawer.is-open");
      const foot = document.getElementById("yl-cart-foot");
      const appliedRaw = localStorage.getItem("yl_applied_loyalty_rewards");
      if (!foot || !appliedRaw) return null;
      const appliedList = JSON.parse(appliedRaw);
      const html = foot.innerHTML || "";
      if (!html.includes("ALT5-NEW1") || !html.includes("yl-cart-loyalty-vault")) return null;
      return {
        open: !!drawer,
        appliedCode: Array.isArray(appliedList) && appliedList[0] ? appliedList[0].code : "",
        hasVault: html.includes("yl-cart-loyalty-vault")
      };
    });
    check(
      "clicking Apply to cart applies ALT5-NEW1 to localStorage and opens cart drawer with live Alt-Points vault",
      !!drawerAfterApply &&
        drawerAfterApply.appliedCode === "ALT5-NEW1" &&
        drawerAfterApply.hasVault,
      JSON.stringify(drawerAfterApply)
    );
    check(
      "no uncaught page errors during Alt-Points vault & cart drawer flow",
      loyPage.pageErrors.length === 0,
      loyPage.pageErrors.join(" | ")
    );
    await loyPage.context.close();

    /* ----------------------------------------------------------------------
       11. Server-driven order change action capabilities (EN & ES, history + lookup)
       ---------------------------------------------------------------------- */
    const CAP_ORDERS = {
      orders: [
        {
          sessionId: "cs_cap_ship_1111",
          placedAt: Math.floor(Date.now() / 1000) - 3600,
          amountTotalCents: 3800,
          currency: "usd",
          status: "processing",
          delivery: "ship",
          trackingUrl: null,
          allowedChangeActions: ["cancel_order", "edit_address"],
          changeRequestEligible: true,
          items: [{ name: "Sleep Salve", quantity: 1, productId: "sleep-salve", kind: "product" }]
        },
        {
          sessionId: "cs_cap_pickup_2222",
          placedAt: Math.floor(Date.now() / 1000) - 7200,
          amountTotalCents: 2400,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          trackingUrl: null,
          allowedChangeActions: ["cancel_order"],
          changeRequestEligible: true,
          items: [{ name: "Sleep Salve", quantity: 1, productId: "sleep-salve", kind: "product" }]
        },
        {
          sessionId: "cs_cap_dig_unsent_3333",
          placedAt: Math.floor(Date.now() / 1000) - 10800,
          amountTotalCents: 2500,
          currency: "usd",
          status: "processing",
          delivery: "digital",
          trackingUrl: null,
          allowedChangeActions: ["cancel_order"],
          changeRequestEligible: true,
          giftCardDeliveries: [
            {
              sessionId: "cs_cap_dig_unsent_3333",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "future@example.com",
              status: "scheduled",
              deliverOn: "2027-01-15",
              canAct: true
            }
          ],
          items: [{ name: "Digital Gift Card ($25.00)", quantity: 1, kind: "gift-card" }]
        },
        {
          sessionId: "cs_cap_dig_sent_4444",
          placedAt: Math.floor(Date.now() / 1000) - 14400,
          amountTotalCents: 5000,
          currency: "usd",
          status: "processing",
          delivery: "digital",
          trackingUrl: null,
          allowedChangeActions: [],
          changeRequestEligible: false,
          giftCardDeliveries: [
            {
              sessionId: "cs_cap_dig_sent_4444",
              unitKey: "1-1",
              amountCents: 2500,
              recipientEmail: "sent@example.com",
              status: "sent",
              sentAt: Math.floor(Date.now() / 1000) - 1000,
              canAct: true
            },
            {
              sessionId: "cs_cap_dig_sent_4444",
              unitKey: "1-2",
              amountCents: 2500,
              recipientEmail: "later@example.com",
              status: "scheduled",
              deliverOn: "2027-02-01",
              canAct: true
            }
          ],
          items: [{ name: "Digital Gift Card ($25.00)", quantity: 2, kind: "gift-card" }]
        }
      ],
      loyalty: null,
      claimToken: "v1.cap-claim.sig",
      sessionToken: "v1.cap-session.sig"
    };

    const capPage = await pageWith(browser, base, {
      list: () => ({ status: 200, body: CAP_ORDERS }),
      orderStatus: ({ body }) => {
        const req = JSON.parse(body || "{}");
        const isSentDigital = req.sessionId === "cs_test_capdigsent4444";
        return {
          status: 200,
          body: {
            found: true,
            sessionId: req.sessionId,
            status: "complete",
            paymentStatus: "paid",
            amountTotal: 2500,
            amountTotalCents: 2500,
            currency: "usd",
            placedAt: Math.floor(Date.now() / 1000) - 3600,
            items: [{ name: "Digital Gift Card ($25.00)", quantity: 1, kind: "gift-card" }],
            shipping: null,
            fulfillment: { status: "processing", trackingUrl: null, shippedAt: null },
            delivery: isSentDigital ? "digital" : "pickup",
            pickupMarket: isSentDigital ? "" : "Landrum Farmers Market",
            refund: "",
            disputed: false,
            claimToken: "v1.cap-single.sig",
            claimTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
            claims: [],
            changeRequests: [],
            allowedChangeActions: isSentDigital ? [] : ["cancel_order"],
            changeRequestEligible: !isSentDigital
          }
        };
      }
    });

    await capPage.page.goto(`${base}/orders.html?token=v1.cap-test.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(capPage.page, () => document.querySelectorAll(".orders-card").length === 4);

    const enCards = await capPage.page.evaluate(() =>
      Array.from(document.querySelectorAll(".orders-card")).map((card) => {
        const changeBtn = card.querySelector(".orders-change-btn");
        const claimBtn = card.querySelector(".orders-claim-btn");
        return {
          changeText: changeBtn ? changeBtn.textContent.trim() : null,
          changeAria: changeBtn ? changeBtn.getAttribute("aria-label") : null,
          hasClaimBtn: !!claimBtn
        };
      })
    );
    check(
      "order history renders Cancel or edit address for ship, Cancel order for pickup/unsent digital, and hides button for sent digital (EN)",
      enCards[0].changeText === "Cancel or edit address" &&
        enCards[1].changeText === "Cancel order" &&
        /^Cancel order\b/.test(enCards[1].changeAria || "") &&
        enCards[2].changeText === "Cancel order" &&
        enCards[3].changeText === null &&
        enCards[3].hasClaimBtn === true,
      JSON.stringify(enCards)
    );

    // Open cancel-only dialog for pickup order -> cancel-only heading, hidden type selector, focus on notes
    await capPage.page.click(".orders-card:nth-child(2) .orders-change-btn");
    await waitFor(capPage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    const pickupDialog = await capPage.page.evaluate(() => {
      const title = document.getElementById("ordersChangeTitle");
      const typeField = document.getElementById("ordersChangeTypeField");
      const editOpt = document.querySelector('#ordersChangeType option[value="edit_address"]');
      return {
        title: title ? title.textContent.trim() : "",
        typeFieldHidden: !!(typeField && typeField.hidden),
        editOptHidden: !!(editOpt && editOpt.hidden && editOpt.disabled),
        activeId: document.activeElement ? document.activeElement.id : ""
      };
    });
    check(
      "cancel-only dialog for pickup order shows Cancel order heading, hides request-type selector, and focuses notes",
      pickupDialog.title === "Cancel order" &&
        pickupDialog.typeFieldHidden === true &&
        pickupDialog.editOptHidden === true &&
        pickupDialog.activeId === "ordersChangeNotes",
      JSON.stringify(pickupDialog)
    );
    await capPage.page.click("#ordersChangeCloseBtn");

    // Open ship dialog -> combined heading and visible request-type selector
    await capPage.page.click(".orders-card:nth-child(1) .orders-change-btn");
    const shipDialog = await capPage.page.evaluate(() => {
      const title = document.getElementById("ordersChangeTitle");
      const typeField = document.getElementById("ordersChangeTypeField");
      return {
        title: title ? title.textContent.trim() : "",
        typeFieldHidden: !!(typeField && typeField.hidden)
      };
    });
    check(
      "ship order dialog shows combined heading and visible request-type selector",
      shipDialog.title === "Cancel order or update shipping address" &&
        shipDialog.typeFieldHidden === false,
      JSON.stringify(shipDialog)
    );
    await capPage.page.click("#ordersChangeCloseBtn");

    // Switch to Spanish (es) and verify localized button labels & cancel-only dialog title
    await capPage.page.evaluate(async () => {
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("es");
      }
    });
    const esCards = await waitFor(capPage.page, () => {
      const cards = Array.from(document.querySelectorAll(".orders-card"));
      if (cards.length !== 4) return null;
      const firstBtn = cards[0].querySelector(".orders-change-btn");
      if (!firstBtn || !/Cancelar o editar/.test(firstBtn.textContent.trim())) return null;
      return cards.map((card) => {
        const changeBtn = card.querySelector(".orders-change-btn");
        return {
          changeText: changeBtn ? changeBtn.textContent.trim() : null,
          changeAria: changeBtn ? changeBtn.getAttribute("aria-label") : null
        };
      });
    });
    check(
      "Spanish locale renders Cancelar o editar dirección for ship and Cancelar pedido for pickup/unsent digital",
      !!esCards &&
        esCards[0].changeText === "Cancelar o editar dirección" &&
        /^Cancelar o editar dirección\b/.test(esCards[0].changeAria || "") &&
        esCards[1].changeText === "Cancelar pedido" &&
        /^Cancelar pedido\b/.test(esCards[1].changeAria || "") &&
        esCards[2].changeText === "Cancelar pedido" &&
        esCards[3].changeText === null,
      JSON.stringify(esCards)
    );
    await capPage.page.click(".orders-card:nth-child(2) .orders-change-btn");
    const esDialogTitle = await capPage.page.evaluate(() => {
      const title = document.getElementById("ordersChangeTitle");
      return title ? title.textContent.trim() : "";
    });
    check(
      "Spanish cancel-only dialog shows Cancelar pedido heading",
      esDialogTitle === "Cancelar pedido",
      JSON.stringify({ esDialogTitle })
    );
    await capPage.page.click("#ordersChangeCloseBtn");

    // Switch back to EN and check single-order lookup for pickup (Cancel order) and sent digital (hidden)
    await capPage.page.evaluate(async () => {
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("en");
      }
      sessionStorage.clear();
    });
    await capPage.page.goto(`${base}/orders.html?session_id=cs_test_cappickup2222`, {
      waitUntil: "networkidle2"
    });
    await capPage.page.type("#orderEmailInput", "cap@example.com");
    await clickOrderLookupSubmit(capPage.page);
    const singlePickupBtn = await waitFor(capPage.page, () => {
      const btn = document.querySelector("#orderTimelineContainer .orders-change-btn");
      return btn
        ? { text: btn.textContent.trim(), aria: btn.getAttribute("aria-label") || "" }
        : null;
    });
    check(
      "single-order lookup renders Cancel order for pickup order",
      !!singlePickupBtn &&
        singlePickupBtn.text === "Cancel order" &&
        /^Cancel order\b/.test(singlePickupBtn.aria),
      JSON.stringify(singlePickupBtn)
    );

    await capPage.page.evaluate(() => {
      const refInput = document.getElementById("orderQueryInput");
      if (refInput) refInput.value = "cs_test_capdigsent4444";
    });
    await clickOrderLookupSubmit(capPage.page);
    const singleSentState = await waitFor(capPage.page, () => {
      const heading = document.querySelector(
        "#orderTimelineContainer .order-status-result-heading"
      );
      if (!heading || !/email/i.test(heading.textContent.trim())) return null;
      return {
        hasChangeBtn: !!document.querySelector("#orderTimelineContainer .orders-change-btn"),
        hasClaimBtn: !!document.querySelector("#orderTimelineContainer .orders-claim-btn")
      };
    });
    check(
      "single-order lookup hides change button for sent digital order while keeping claim button",
      !!singleSentState &&
        singleSentState.hasChangeBtn === false &&
        singleSentState.hasClaimBtn === true,
      JSON.stringify(singleSentState)
    );
    check(
      "no uncaught page errors during server-driven change action capability flow",
      capPage.pageErrors.length === 0,
      capPage.pageErrors.join(" | ")
    );
    await capPage.context.close();

    /* ── 12. Inline Email preferences card (re-opt-in, unsubscribe, reload, read-only) ── */
    console.log("\n12. Inline Email preferences card");
    let serverPrefs = {
      bounced: false,
      manualSuppressed: false,
      topics: { lifecycle: false, restock: false, market: false, birthday: false }
    };
    const prefsPage = await pageWith(browser, base, {
      list: () => ({
        status: 200,
        body: {
          ...ORDERS,
          sessionToken: "v1.prefs-session-token.sig",
          emailPreferences: {
            bounced: serverPrefs.bounced,
            manualSuppressed: serverPrefs.manualSuppressed,
            topics: { ...serverPrefs.topics }
          }
        }
      }),
      emailPreferences: ({ body }) => {
        const parsed = JSON.parse(body || "{}");
        if (parsed.unsubscribeAll) {
          serverPrefs.topics = { lifecycle: false, restock: false, market: false, birthday: false };
        } else if (parsed.topics) {
          serverPrefs.topics = {
            lifecycle: Boolean(parsed.topics.lifecycle),
            restock: Boolean(parsed.topics.restock),
            market: Boolean(parsed.topics.market),
            birthday: Boolean(parsed.topics.birthday)
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            emailPreferences: {
              bounced: false,
              manualSuppressed: false,
              topics: { ...serverPrefs.topics }
            }
          }
        };
      }
    });
    await prefsPage.page.goto(`${base}/orders.html?token=v1.prefs-magic.sig`, {
      waitUntil: "networkidle2"
    });
    const initialPrefsUi = await waitFor(prefsPage.page, () => {
      const card = document.querySelector("#ordersList .orders-email-prefs");
      if (!card) return null;
      const checks = Array.from(card.querySelectorAll('input[type="checkbox"][data-topic]'));
      return {
        count: checks.length,
        states: Object.fromEntries(checks.map((c) => [c.getAttribute("data-topic"), c.checked])),
        hasSave: !!card.querySelector(".orders-email-prefs-save"),
        hasUnsub: !!card.querySelector(".orders-email-prefs-unsub"),
        hasFieldset: !!card.querySelector("fieldset > legend")
      };
    });
    check(
      "email preferences card renders all 4 topic checkboxes, fieldset/legend, and action buttons",
      !!initialPrefsUi &&
        initialPrefsUi.count === 4 &&
        initialPrefsUi.hasSave &&
        initialPrefsUi.hasUnsub &&
        initialPrefsUi.hasFieldset &&
        initialPrefsUi.states.lifecycle === false &&
        initialPrefsUi.states.restock === false &&
        initialPrefsUi.states.market === false &&
        initialPrefsUi.states.birthday === false,
      JSON.stringify(initialPrefsUi)
    );

    // Unsubscribed buyer re-enables Back-in-stock alerts and Birthday club rewards
    await prefsPage.page.click('.orders-email-prefs input[data-topic="restock"]');
    await prefsPage.page.click('.orders-email-prefs input[data-topic="birthday"]');
    await prefsPage.page.click(".orders-email-prefs-save");
    const savedMsg = await waitFor(prefsPage.page, () => {
      const el = document.querySelector(".orders-email-prefs-status");
      return el && /Preferences saved/i.test(el.textContent) ? el.textContent.trim() : null;
    });
    check(
      "saving selected topics shows inline Preferences saved confirmation",
      !!savedMsg,
      savedMsg
    );
    check(
      "POST /api/orders/email-preferences sends Bearer session token and 4 topic booleans",
      prefsPage.seen.emailPreferences.length === 1 &&
        prefsPage.seen.emailPreferences[0].auth === "Bearer v1.prefs-session-token.sig" &&
        JSON.parse(prefsPage.seen.emailPreferences[0].body).topics.restock === true &&
        JSON.parse(prefsPage.seen.emailPreferences[0].body).topics.birthday === true &&
        JSON.parse(prefsPage.seen.emailPreferences[0].body).topics.lifecycle === false &&
        JSON.parse(prefsPage.seen.emailPreferences[0].body).topics.market === false,
      JSON.stringify(prefsPage.seen.emailPreferences)
    );

    // Reloading /orders.html with the active session token displays the updated topic states
    await prefsPage.page.reload({ waitUntil: "networkidle2" });
    const reloadedPrefs = await waitFor(prefsPage.page, () => {
      const card = document.querySelector("#ordersList .orders-email-prefs");
      if (!card) return null;
      const checks = Array.from(card.querySelectorAll('input[type="checkbox"][data-topic]'));
      return Object.fromEntries(checks.map((c) => [c.getAttribute("data-topic"), c.checked]));
    });
    check(
      "reloading /orders.html with active session token displays updated topic states",
      !!reloadedPrefs &&
        reloadedPrefs.restock === true &&
        reloadedPrefs.birthday === true &&
        reloadedPrefs.lifecycle === false &&
        reloadedPrefs.market === false,
      JSON.stringify(reloadedPrefs)
    );

    // Clicking Unsubscribe from all emails turns all four topics off
    await prefsPage.page.click(".orders-email-prefs-unsub");
    const unsubState = await waitFor(prefsPage.page, () => {
      const status = document.querySelector(".orders-email-prefs-status");
      if (!status || !/Unsubscribed/i.test(status.textContent)) return null;
      const checks = Array.from(
        document.querySelectorAll('.orders-email-prefs input[type="checkbox"][data-topic]')
      );
      return {
        status: status.textContent.trim(),
        allOff: checks.every((c) => c.checked === false)
      };
    });
    check(
      "Unsubscribe from all emails unchecks all topics and shows confirmation",
      !!unsubState && unsubState.allOff === true,
      JSON.stringify(unsubState)
    );
    check(
      "no uncaught page errors during editable email preferences flow",
      prefsPage.pageErrors.length === 0,
      prefsPage.pageErrors.join(" | ")
    );
    await prefsPage.context.close();

    // Hard-bounced buyer sees read-only notice and disabled topic controls
    const bouncedPage = await pageWith(browser, base, {
      list: {
        status: 200,
        body: {
          ...ORDERS,
          sessionToken: "v1.bounced-session.sig",
          emailPreferences: {
            bounced: true,
            manualSuppressed: false,
            topics: { lifecycle: false, restock: false, market: false, birthday: false }
          }
        }
      }
    });
    await bouncedPage.page.goto(`${base}/orders.html?token=v1.bounced-magic.sig`, {
      waitUntil: "networkidle2"
    });
    const bouncedUi = await waitFor(bouncedPage.page, () => {
      const card = document.querySelector("#ordersList .orders-email-prefs");
      if (!card) return null;
      const notice = card.querySelector(".orders-email-prefs-notice");
      const mail = card.querySelector(".orders-email-prefs-support-link");
      const checks = Array.from(card.querySelectorAll('input[type="checkbox"][data-topic]'));
      return {
        hasNotice: !!notice,
        noticeText: notice ? notice.textContent : "",
        mailto: mail ? mail.getAttribute("href") : "",
        allDisabled: checks.length === 4 && checks.every((c) => c.disabled === true),
        hasSaveBtn: !!card.querySelector(".orders-email-prefs-save"),
        hasUnsubBtn: !!card.querySelector(".orders-email-prefs-unsub")
      };
    });
    check(
      "hard-bounced buyer sees read-only delivery paused notice, support email, and disabled checkboxes",
      !!bouncedUi &&
        bouncedUi.hasNotice &&
        /bounced/i.test(bouncedUi.noticeText) &&
        bouncedUi.mailto === "mailto:orders@yallternativeliving.com" &&
        bouncedUi.allDisabled &&
        !bouncedUi.hasSaveBtn &&
        !bouncedUi.hasUnsubBtn,
      JSON.stringify(bouncedUi)
    );
    await bouncedPage.context.close();

    // ------------------------------------------------------------------
    // Inline gift card recipient, delivery date & personal message editor
    // ------------------------------------------------------------------
    console.log("\nInline gift card recipient, schedule & message editor");
    const editOrdersPayload = {
      orders: [
        {
          sessionId: "cs_test_gcedit_sched",
          placedAt: 1760500000,
          amountTotalCents: 12500,
          currency: "usd",
          status: "paid",
          trackingUrl: "",
          items: [
            {
              name: "Digital Gift Card ($50.00)",
              quantity: 1,
              unitCents: 5000,
              productId: "gift-card",
              variant: "Preset $50",
              kind: "gift-card",
              reorderable: false
            }
          ],
          giftCardDeliveries: [
            {
              sessionId: "cs_test_gcedit_sched",
              unitKey: "0-0",
              recipientEmail: "alex.rivera@example.com",
              senderName: "Jordan",
              personalMessage: "Happy early birthday!",
              amountCents: 5000,
              deliverOn: "2027-01-15",
              deliverAt: 1800021600,
              status: "scheduled",
              sentAt: 0,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 0,
              resendsRemaining: 5,
              canResend: true
            },
            {
              sessionId: "cs_test_gcedit_sched",
              unitKey: "0-1",
              recipientEmail: "bounced@exampel.com",
              senderName: "Jordan",
              personalMessage: "Enjoy!",
              amountCents: 5000,
              deliverOn: "2027-01-20",
              deliverAt: 1800453600,
              status: "failed",
              sentAt: 0,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 5,
              resendsRemaining: 5,
              canResend: true
            },
            {
              sessionId: "cs_test_gcedit_sched",
              unitKey: "0-2",
              recipientEmail: "already.sent@example.com",
              senderName: "Jordan",
              personalMessage: "Already delivered",
              amountCents: 2500,
              deliverOn: "",
              deliverAt: 0,
              status: "sent",
              sentAt: 1760500100,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 1,
              resendsRemaining: 5,
              canResend: true
            }
          ]
        }
      ],
      loyalty: { balance: 10, threshold: 100, rewardCents: 500, pointsToReward: 90 },
      claims: [],
      changeRequests: [],
      claimToken: "v1.mock-gcedit-token.sig"
    };

    const editPage = await pageWith(browser, base, {
      list: { status: 200, body: editOrdersPayload },
      giftCardUpdate: ({ body }) => {
        const parsed = JSON.parse(body || "{}");
        const deliverOn = parsed.deliver_on || "";
        return {
          status: 200,
          body: {
            ok: true,
            delivery: {
              sessionId: parsed.session_id,
              unitKey: parsed.unit_key,
              recipientEmail: parsed.recipient_email,
              senderName: "Jordan",
              personalMessage: parsed.personal_message || "",
              amountCents: 5000,
              deliverOn,
              deliverAt: deliverOn ? 1800885600 : 0,
              status: "scheduled",
              sentAt: 0,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 0,
              resendsRemaining: 5,
              canResend: true
            }
          }
        };
      }
    });

    await editPage.page.goto(`${base}/orders.html?token=v1.gcedit.sig`, {
      waitUntil: "networkidle2"
    });
    const initialEditRows = await waitFor(editPage.page, () => {
      const rows = Array.from(document.querySelectorAll(".orders-gift-card-row"));
      if (rows.length !== 3) return null;
      return rows.map((row) => {
        const editBtn = row.querySelector(".orders-gift-edit-btn");
        const resendBtn = row.querySelector(".orders-gift-resend-btn");
        return {
          title: row.querySelector(".orders-gift-card-title")?.textContent.trim() || "",
          badge: row.querySelector(".orders-gift-status")?.textContent.trim() || "",
          hasEditBtn: !!(editBtn && !editBtn.hidden),
          hasResendBtn: !!(resendBtn && !resendBtn.hidden)
        };
      });
    });
    check(
      "Edit details button appears on scheduled and failed rows, hidden on sent row",
      !!initialEditRows &&
        initialEditRows[0].hasEditBtn === true &&
        initialEditRows[1].hasEditBtn === true &&
        initialEditRows[2].hasEditBtn === false &&
        initialEditRows[2].hasResendBtn === true,
      JSON.stringify(initialEditRows)
    );

    // Open inline editor on scheduled card and verify prefill + focus
    await editPage.page.evaluate(() => {
      document
        .querySelectorAll(".orders-gift-card-row")[0]
        .querySelector(".orders-gift-edit-btn")
        .click();
    });
    const openEditorState = await editPage.page.evaluate(() => {
      const row = document.querySelectorAll(".orders-gift-card-row")[0];
      const form = row.querySelector(".orders-gift-edit-form");
      const email = form?.querySelector('input[type="email"]');
      const date = form?.querySelector('input[type="date"]');
      const msg = form?.querySelector("textarea");
      return {
        open: !!(form && !form.hidden),
        email: email?.value || "",
        date: date?.value || "",
        msg: msg?.value || "",
        focusedEmail: document.activeElement === email
      };
    });
    check(
      "clicking Edit details opens inline form prefilled with email, date, and personal message",
      openEditorState.open &&
        openEditorState.email === "alex.rivera@example.com" &&
        openEditorState.date === "2027-01-15" &&
        openEditorState.msg === "Happy early birthday!" &&
        openEditorState.focusedEmail === true,
      JSON.stringify(openEditorState)
    );

    // Invalid email shows inline validation error without clearing user input
    await editPage.page.evaluate(() => {
      const form = document
        .querySelectorAll(".orders-gift-card-row")[0]
        .querySelector(".orders-gift-edit-form");
      form.querySelector('input[type="email"]').value = "not-an-email";
      form.querySelector('button[type="submit"]').click();
    });
    const invalidState = await editPage.page.evaluate(() => {
      const form = document
        .querySelectorAll(".orders-gift-card-row")[0]
        .querySelector(".orders-gift-edit-form");
      const email = form.querySelector('input[type="email"]');
      const err = form.querySelector(".orders-gift-edit-error");
      return {
        emailValue: email.value,
        errorText: err && !err.hidden ? err.textContent.trim() : "",
        ariaInvalid: email.getAttribute("aria-invalid")
      };
    });
    check(
      "invalid email displays inline error without clearing input or hitting API",
      invalidState.emailValue === "not-an-email" &&
        invalidState.errorText.length > 0 &&
        invalidState.ariaInvalid === "true" &&
        editPage.seen.giftCardUpdates.length === 0,
      JSON.stringify(invalidState)
    );

    // Press Escape -> closes inline form and returns focus to Edit details button
    await editPage.page.keyboard.press("Escape");
    const afterEscape = await editPage.page.evaluate(() => {
      const row = document.querySelectorAll(".orders-gift-card-row")[0];
      const form = row.querySelector(".orders-gift-edit-form");
      const btn = row.querySelector(".orders-gift-edit-btn");
      return {
        formHidden: !!(form && form.hidden),
        focusedBtn: document.activeElement === btn
      };
    });
    check(
      "pressing Escape closes inline editor and restores focus to Edit details button",
      afterEscape.formHidden === true && afterEscape.focusedBtn === true,
      JSON.stringify(afterEscape)
    );

    // Open failed card editor, fix typo email & save -> status flips to Scheduled and form closes
    await editPage.page.evaluate(() => {
      const row = document.querySelectorAll(".orders-gift-card-row")[1];
      row.querySelector(".orders-gift-edit-btn").click();
      const form = row.querySelector(".orders-gift-edit-form");
      form.querySelector('input[type="email"]').value = "fixed@example.com";
      form.querySelector('input[type="date"]').value = "2027-01-25";
      form.querySelector("textarea").value = "Fixed the email!";
      form.querySelector('button[type="submit"]').click();
    });
    const afterSave = await waitFor(editPage.page, () => {
      const row = document.querySelectorAll(".orders-gift-card-row")[1];
      const form = row?.querySelector(".orders-gift-edit-form");
      if (!row || !form || !form.hidden) return null;
      return {
        title: row.querySelector(".orders-gift-card-title")?.textContent.trim() || "",
        badge: row.querySelector(".orders-gift-status")?.textContent.trim() || "",
        feedbackText: row.querySelector(".orders-gift-feedback")?.textContent.trim() || ""
      };
    });
    const sentReq = editPage.seen.giftCardUpdates[0]
      ? JSON.parse(editPage.seen.giftCardUpdates[0].body)
      : null;
    check(
      "saving failed card updates recipient, resets status badge to Scheduled, and sends expected payload",
      !!afterSave &&
        afterSave.title.includes("fixed@example.com") &&
        afterSave.badge.includes("Scheduled") &&
        afterSave.feedbackText.includes("fixed@example.com") &&
        sentReq &&
        sentReq.session_id === "cs_test_gcedit_sched" &&
        sentReq.unit_key === "0-1" &&
        sentReq.recipient_email === "fixed@example.com" &&
        sentReq.deliver_on === "2027-01-25" &&
        sentReq.personal_message === "Fixed the email!",
      JSON.stringify({ afterSave, sentReq })
    );
    check(
      "no uncaught page errors during inline gift card editor flow",
      editPage.pageErrors.length === 0,
      editPage.pageErrors.join(" | ")
    );
    await editPage.context.close();

    /* ------------------------------------------------------------ 13 */
    console.log("\nScenario 13: lazy-loading order sub-flows, caching, and retry recovery");
    const unauthLazyPage = await pageWith(browser, base, {});
    await unauthLazyPage.page.setBypassServiceWorker(true);
    const unauthSubflows = [];
    unauthLazyPage.page.on("request", (req) => {
      const u = req.url();
      if (
        /\/assets\/js\/orders-(loyalty|reorder|email-prefs|waitlists|gift-cards|gift-receipt|claim-drawer|change-request)\.js/.test(
          u
        )
      ) {
        unauthSubflows.push(new URL(u).pathname);
      }
    });
    await unauthLazyPage.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    check(
      "unauthenticated orders.html loads neither orders-loyalty.js nor orders-reorder.js",
      unauthSubflows.length === 0,
      JSON.stringify(unauthSubflows)
    );
    await unauthLazyPage.context.close();

    const lazyPage = await pageWith(browser, base, {
      list: () => ({ status: 200, body: CHANGE_ORDERS })
    });
    await lazyPage.page.setBypassServiceWorker(true);
    const requestedSubflows = [];
    lazyPage.page.on("request", (req) => {
      const u = req.url();
      if (
        /\/assets\/js\/orders-(gift-cards|gift-receipt|claim-drawer|change-request)\.js/.test(u)
      ) {
        requestedSubflows.push(new URL(u).pathname);
      }
    });
    await lazyPage.page.goto(`${base}/orders.html?token=v1.lazy-check.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(lazyPage.page, () => document.querySelectorAll(".orders-card").length === 3);
    check(
      "initial orders.html load without gift cards does not request any extracted sub-flow scripts",
      requestedSubflows.length === 0,
      JSON.stringify(requestedSubflows)
    );

    // Click change-request button twice -> script requested once and cached
    await lazyPage.page.click(".orders-card:first-child .orders-change-btn");
    await waitFor(lazyPage.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    await lazyPage.page.click("#ordersChangeCloseBtn");
    await lazyPage.page.click(".orders-card:first-child .orders-change-btn");
    const changeReqs = requestedSubflows.filter((p) => p.endsWith("orders-change-request.js"));
    check(
      "change-request module loads once on click and is cached for repeat clicks",
      changeReqs.length === 1 && requestedSubflows.length === 1,
      JSON.stringify(requestedSubflows)
    );
    await lazyPage.page.click("#ordersChangeCloseBtn");

    // Click claim button twice -> script requested once and cached
    await lazyPage.page.click(".orders-card:first-child .orders-claim-btn");
    await waitFor(lazyPage.page, () => {
      const dlg = document.getElementById("ordersClaimDialog");
      return !!(dlg && dlg.open);
    });
    await lazyPage.page.click("#ordersClaimCloseBtn");
    await lazyPage.page.click(".orders-card:first-child .orders-claim-btn");
    const claimReqs = requestedSubflows.filter((p) => p.endsWith("orders-claim-drawer.js"));
    check(
      "claim drawer module loads once on click and is cached for repeat clicks",
      claimReqs.length === 1 &&
        requestedSubflows.filter((p) => p.endsWith("orders-gift-cards.js")).length === 0 &&
        requestedSubflows.filter((p) => p.endsWith("orders-gift-receipt.js")).length === 0,
      JSON.stringify(requestedSubflows)
    );
    const delegatedChecks = await lazyPage.page.evaluate(() => ({
      claimErr: window.YL_ORDERS_PAGE.validateClaimPhotos([], "damaged"),
      addrErr: window.YL_ORDERS_PAGE.validateUsShippingAddress({ line1: "" })
    }));
    check(
      "YL_ORDERS_PAGE delegates validateClaimPhotos and validateUsShippingAddress to loaded modules",
      /photo/i.test(delegatedChecks.claimErr) && /street address/i.test(delegatedChecks.addrErr),
      JSON.stringify(delegatedChecks)
    );
    await lazyPage.context.close();

    // Script load failure recovery: first request fails, retry succeeds
    const retryContext = await browser.createBrowserContext();
    const retryPage = await retryContext.newPage();
    await retryPage.setBypassServiceWorker(true);
    const retryPageErrors = [];
    retryPage.on("pageerror", (e) => retryPageErrors.push(e.message));
    await retryPage.setRequestInterception(true);
    let failClaimOnce = true;
    retryPage.on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/orders?token=") || u.endsWith("/api/orders")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(ORDERS)
        });
      }
      if (u.includes("/assets/js/orders-claim-drawer.js") && failClaimOnce) {
        failClaimOnce = false;
        return req.abort("failed");
      }
      return req.continue();
    });
    await retryPage.goto(`${base}/orders.html?token=v1.retry-check.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(retryPage, () => document.querySelectorAll(".orders-card").length === 2);
    await retryPage.click(".orders-card:first-child .orders-claim-btn");
    const retryNotice = await waitFor(retryPage, () => {
      const box = document.querySelector(".orders-card:first-child .orders-module-error");
      const btn = box && box.querySelector("button");
      return box && btn
        ? {
            role: box.getAttribute("role"),
            text: box.textContent.trim(),
            btnText: btn.textContent.trim()
          }
        : null;
    });
    check(
      "failed sub-flow script load shows recoverable role=alert retry notice",
      !!retryNotice && retryNotice.role === "alert" && /Try again/i.test(retryNotice.btnText),
      JSON.stringify(retryNotice)
    );
    await retryPage.click(".orders-card:first-child .orders-module-error button");
    const recoveredOpen = await waitFor(retryPage, () => {
      const dlg = document.getElementById("ordersClaimDialog");
      return !!(dlg && dlg.open);
    });
    check(
      "clicking Try again clears failed loader cache and opens the claim drawer",
      recoveredOpen === true && retryPageErrors.length === 0,
      JSON.stringify({ recoveredOpen, retryPageErrors })
    );
    await retryContext.close();

    // Gift receipt ?gift_receipt= lazy-load, retry recovery, and photo validation
    const giftLazyContext = await browser.createBrowserContext();
    const giftLazyPage = await giftLazyContext.newPage();
    await giftLazyPage.setBypassServiceWorker(true);
    const giftLazyErrors = [];
    giftLazyPage.on("pageerror", (e) => giftLazyErrors.push(e.message));
    await giftLazyPage.setRequestInterception(true);
    let failGiftModOnce = true;
    const giftModReqs = [];
    giftLazyPage.on("request", (req) => {
      const u = req.url();
      if (u.includes("/assets/js/orders-gift-receipt.js")) {
        giftModReqs.push(new URL(u).pathname);
        if (failGiftModOnce) {
          failGiftModOnce = false;
          return req.abort("failed");
        }
      }
      if (u.includes("/api/gift-receipt?token=")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            giftReceipt: true,
            order: {
              orderNumber: "GIFT7741",
              placedAt: 1757400000,
              status: "delivered",
              trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
              isGiftOrder: true,
              hidePrices: true,
              items: [
                {
                  productId: "tallow-balm",
                  name: "Whipped Tallow Balm",
                  variant: "4 oz",
                  quantity: 1,
                  kind: "product"
                }
              ],
              claims: []
            }
          })
        });
      }
      return req.continue();
    });
    await giftLazyPage.goto(`${base}/orders.html?gift_receipt=gift.lazy.token`, {
      waitUntil: "networkidle2"
    });
    const giftRetryNotice = await waitFor(giftLazyPage, () => {
      const box = document.querySelector("#ordersList .orders-module-error");
      const btn = box && box.querySelector("button");
      return box && btn
        ? { role: box.getAttribute("role"), btnText: btn.textContent.trim() }
        : null;
    });
    check(
      "failed orders-gift-receipt.js load shows recoverable role=alert retry notice",
      !!giftRetryNotice &&
        giftRetryNotice.role === "alert" &&
        /Try again/i.test(giftRetryNotice.btnText),
      JSON.stringify(giftRetryNotice)
    );
    await giftLazyPage.click("#ordersList .orders-module-error button");
    const giftViewState = await waitFor(giftLazyPage, () => {
      const card = document.querySelector(".gift-receipt-card");
      const form = document.getElementById("giftClaimForm");
      return card && form ? { text: card.textContent, hasForm: true } : null;
    });
    check(
      "clicking Try again lazy-loads orders-gift-receipt.js and renders price-free gift receipt",
      !!giftViewState &&
        giftModReqs.length === 2 &&
        /Order #GIFT7741/.test(giftViewState.text) &&
        /Prices hidden/.test(giftViewState.text) &&
        !giftViewState.text.includes("$"),
      JSON.stringify({ giftModReqs, text: giftViewState && giftViewState.text })
    );
    await giftLazyPage.select("#giftClaimType", "damaged");
    await giftLazyPage.$eval("#giftRecipientEmail", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    await giftLazyPage.type("#giftRecipientEmail", "recipient@example.com");
    await giftLazyPage.$eval("#giftClaimSubmitBtn", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    await giftLazyPage.click("#giftClaimSubmitBtn");
    const giftPhotoErr = await waitFor(giftLazyPage, () => {
      const box = document.getElementById("giftClaimError");
      return box && !box.hidden && box.textContent.trim() ? box.textContent.trim() : null;
    });
    check(
      "gift receipt damaged claim validates missing photo uploads via relocated claim helper",
      typeof giftPhotoErr === "string" &&
        /photo/i.test(giftPhotoErr) &&
        giftLazyErrors.length === 0,
      JSON.stringify({ giftPhotoErr, giftLazyErrors })
    );

    await giftLazyPage.setViewport({
      width: 1280,
      height: 800,
      isMobile: false,
      hasTouch: false
    });
    const giftTrackDesktop = await giftLazyPage.evaluate(() => {
      const a = document.querySelector(".gift-receipt-track-strip a");
      const r = a ? a.getBoundingClientRect() : null;
      return {
        height: r ? Math.round(r.height * 10) / 10 : 0,
        width: r ? Math.round(r.width * 10) / 10 : 0,
        overflow: document.documentElement.scrollWidth - window.innerWidth
      };
    });
    check(
      "gift receipt tracking link retains compact desktop height at 1280x800",
      giftTrackDesktop.height > 0 && giftTrackDesktop.height < 44 && giftTrackDesktop.overflow <= 0,
      JSON.stringify(giftTrackDesktop)
    );
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 568 }
    ]) {
      await giftLazyPage.setViewport({
        width: vp.width,
        height: vp.height,
        isMobile: true,
        hasTouch: true
      });
      await waitFor(giftLazyPage, () => {
        const a = document.querySelector(".gift-receipt-track-strip a");
        return a && a.getBoundingClientRect().height > 0;
      });
      const giftTrackMobile = await giftLazyPage.evaluate(() => {
        const a = document.querySelector(".gift-receipt-track-strip a");
        const r = a ? a.getBoundingClientRect() : null;
        return {
          height: r ? Math.round(r.height * 10) / 10 : 0,
          width: r ? Math.round(r.width * 10) / 10 : 0,
          overflow: document.documentElement.scrollWidth - window.innerWidth
        };
      });
      check(
        `gift receipt tracking link meets >= 44x44px touch target with 0px overflow at ${vp.width}x${vp.height}`,
        giftTrackMobile.height >= 44 &&
          giftTrackMobile.width >= 44 &&
          giftTrackMobile.overflow <= 0,
        JSON.stringify({ vp, giftTrackMobile })
      );
    }
    await giftLazyContext.close();

    /* ------------------------------------------------------------ 14 */
    console.log("\nScenario 14: mobile viewport workshop transfer_seat validation and submission");
    const WORKSHOP_TRANSFER_ORDERS = {
      orders: [
        {
          sessionId: "cs_test_workshop_mobile",
          placedAt: 1759000000,
          amountTotalCents: 4500,
          currency: "usd",
          status: "processing",
          delivery: "workshop",
          workshopIds: ["workshop-salve"],
          allowedChangeActions: ["transfer_seat", "cancel_order"],
          trackingUrl: "",
          items: [
            {
              name: "Herbal Salve Workshop Seat",
              quantity: 1,
              unitCents: 4500,
              productId: "workshop-salve",
              variant: "Oct 18 · 2:00 PM",
              kind: "workshop",
              reorderable: false
            }
          ],
          claims: [],
          changeRequests: []
        }
      ],
      loyalty: { balance: 25, threshold: 100, rewardCents: 500, pointsToReward: 75 },
      claims: [],
      changeRequests: [],
      claimToken: "v1.mock-workshop-token.sig"
    };

    const mobileWorkshop = await pageWith(browser, base, {
      list: { status: 200, body: WORKSHOP_TRANSFER_ORDERS },
      events: {
        workshops: [
          {
            id: "workshop-salve",
            kind: "workshop",
            name: "Herbal Salve Workshop",
            dateLabel: "Oct 18 · 2:00 PM",
            venue: "Old Mill Studio",
            address: "114 W Main St",
            location: "San Marcos, TX",
            zip: "78666"
          }
        ],
        upcoming: [],
        past: []
      },
      changeRequest: ({ body }) => {
        const parsedBody = JSON.parse(body || "{}");
        return {
          status: 201,
          body: {
            ok: true,
            reference: "YL-CR-WKS-42",
            emailed: true,
            changeRequest: {
              id: "YL-CR-WKS-42",
              sessionId: parsedBody.session_id,
              requestType: parsedBody.request_type,
              status: "pending",
              createdAt: 1760100000
            }
          }
        };
      }
    });
    await mobileWorkshop.page.setViewport({
      width: 375,
      height: 667,
      isMobile: true,
      hasTouch: true
    });
    await mobileWorkshop.page.goto(`${base}/orders.html?token=v1.workshop-mobile.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(
      mobileWorkshop.page,
      () => document.querySelectorAll(".orders-card").length === 1
    );

    await mobileWorkshop.page.click(".orders-card:first-child .orders-change-btn");
    const mobileTransferOpen = await waitFor(mobileWorkshop.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      const sel = document.getElementById("ordersChangeType");
      const tf = document.getElementById("ordersChangeTransferFields");
      const af = document.getElementById("ordersChangeAddressFields");
      if (!dlg || !dlg.open || !sel || !tf || !af) return null;
      return {
        requestType: sel.value,
        transferVisible: !tf.hidden,
        addressHidden: !!af.hidden
      };
    });
    check(
      "mobile workshop drawer opens with transfer_seat selected and attendee fields visible",
      !!mobileTransferOpen &&
        mobileTransferOpen.requestType === "transfer_seat" &&
        mobileTransferOpen.transferVisible === true &&
        mobileTransferOpen.addressHidden === true,
      JSON.stringify(mobileTransferOpen)
    );

    // 1. Missing attendee name shows accessible inline error with zero requests
    await mobileWorkshop.page.click("#ordersChangeSubmitBtn");
    const missingNameState = await waitFor(mobileWorkshop.page, () => {
      const err = document.getElementById("ordersChangeError");
      const inp = document.getElementById("ordersChangeAttendeeName");
      if (!err || err.hidden) return null;
      return {
        role: err.getAttribute("role"),
        text: err.textContent.trim(),
        ariaInvalid: inp ? inp.getAttribute("aria-invalid") : null
      };
    });
    check(
      "empty attendee name shows accessible inline error and sends no request",
      !!missingNameState &&
        missingNameState.role === "alert" &&
        /attendee/i.test(missingNameState.text) &&
        missingNameState.ariaInvalid === "true" &&
        mobileWorkshop.seen.changeRequests.length === 0,
      JSON.stringify(missingNameState)
    );

    // 2. Typing into attendee name clears aria-invalid, and invalid email triggers email error
    await mobileWorkshop.page.type("#ordersChangeAttendeeName", "Jordan Avery");
    const nameClearedInvalid = await mobileWorkshop.page.evaluate(() => {
      const inp = document.getElementById("ordersChangeAttendeeName");
      return inp ? inp.getAttribute("aria-invalid") : "missing";
    });
    check(
      "typing into attendee name clears aria-invalid on input",
      nameClearedInvalid === null,
      String(nameClearedInvalid)
    );
    await mobileWorkshop.page.type("#ordersChangeAttendeeEmail", "not-an-email");
    await mobileWorkshop.page.click("#ordersChangeSubmitBtn");
    const badEmailState = await waitFor(mobileWorkshop.page, () => {
      const err = document.getElementById("ordersChangeError");
      const inp = document.getElementById("ordersChangeAttendeeEmail");
      if (!err || err.hidden || !inp || inp.getAttribute("aria-invalid") !== "true") return null;
      return {
        text: err.textContent.trim(),
        ariaInvalid: inp.getAttribute("aria-invalid")
      };
    });
    check(
      "invalid attendee email shows accessible inline error and sends no request",
      !!badEmailState &&
        /email/i.test(badEmailState.text) &&
        badEmailState.ariaInvalid === "true" &&
        mobileWorkshop.seen.changeRequests.length === 0,
      JSON.stringify(badEmailState)
    );

    // Verify mobile layout ergonomics inside open dialog (no horizontal overflow, >= 44px tap targets)
    const mobileDialogMetrics = await mobileWorkshop.page.evaluate(() => {
      const dlg = document.getElementById("ordersChangeDialog");
      const submitBtn = document.getElementById("ordersChangeSubmitBtn");
      const closeBtn = document.getElementById("ordersChangeCloseBtn");
      const dlgRect = dlg ? dlg.getBoundingClientRect() : null;
      const submitRect = submitBtn ? submitBtn.getBoundingClientRect() : null;
      const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        dlgOverflow: dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : true,
        dlgRight: dlgRect ? Math.round(dlgRect.right) : 9999,
        innerWidth: window.innerWidth,
        submitHeight: submitRect ? Math.round(submitRect.height) : 0,
        closeWidth: closeRect ? Math.round(closeRect.width) : 0,
        closeHeight: closeRect ? Math.round(closeRect.height) : 0
      };
    });
    check(
      "mobile workshop transfer dialog fits 375px viewport with no overflow and >= 44px buttons",
      !mobileDialogMetrics.docOverflow &&
        !mobileDialogMetrics.dlgOverflow &&
        mobileDialogMetrics.dlgRight <= mobileDialogMetrics.innerWidth + 1 &&
        mobileDialogMetrics.submitHeight >= 44 &&
        mobileDialogMetrics.closeWidth >= 44 &&
        mobileDialogMetrics.closeHeight >= 44,
      JSON.stringify(mobileDialogMetrics)
    );

    // 3. Valid attendee submits transfer_seat payload and paints pending hold badge
    await mobileWorkshop.page.$eval("#ordersChangeAttendeeEmail", (el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await mobileWorkshop.page.type("#ordersChangeAttendeeEmail", "jordan.avery@example.com");
    await mobileWorkshop.page.type("#ordersChangeNotes", "Friend taking my workshop seat");
    await mobileWorkshop.page.click("#ordersChangeSubmitBtn");
    const transferSuccess = await waitFor(mobileWorkshop.page, () => {
      const box = document.getElementById("ordersChangeSuccess");
      if (!box || box.hidden) return null;
      return {
        text: box.textContent.replace(/\s+/g, " ").trim(),
        formHidden: !!document.getElementById("ordersChangeForm").hidden
      };
    });
    const transferSent = mobileWorkshop.seen.changeRequests[0]
      ? JSON.parse(mobileWorkshop.seen.changeRequests[0].body)
      : null;
    check(
      "valid mobile transfer_seat submits expected payload and shows confirmation reference",
      !!transferSuccess &&
        transferSuccess.formHidden === true &&
        transferSuccess.text.includes("YL-CR-WKS-42") &&
        mobileWorkshop.seen.changeRequests.length === 1 &&
        !!transferSent &&
        transferSent.session_id === "cs_test_workshop_mobile" &&
        transferSent.request_type === "transfer_seat" &&
        transferSent.attendee_name === "Jordan Avery" &&
        transferSent.attendee_email === "jordan.avery@example.com" &&
        transferSent.notes === "Friend taking my workshop seat",
      JSON.stringify({ transferSuccess, transferSent })
    );

    await mobileWorkshop.page.click("#ordersChangeSuccess button");
    const afterTransferCard = await waitFor(mobileWorkshop.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      const card = document.querySelector(".orders-card:first-child");
      if (!card || (dlg && dlg.open)) return null;
      const btn = card.querySelector(".orders-change-btn");
      return {
        cardText: card.textContent.replace(/\s+/g, " ").trim(),
        btnDisabled: !!(btn && btn.disabled),
        badgeCount: card.querySelectorAll(".orders-claim-badge, .orders-change-badge").length
      };
    });
    check(
      "workshop order card reflects pending transfer hold badge and disables trigger button",
      !!afterTransferCard &&
        afterTransferCard.cardText.includes("YL-CR-WKS-42") &&
        afterTransferCard.btnDisabled === true &&
        afterTransferCard.badgeCount >= 1,
      JSON.stringify(afterTransferCard)
    );
    check(
      "no uncaught page errors during mobile workshop transfer_seat flow",
      mobileWorkshop.pageErrors.length === 0,
      mobileWorkshop.pageErrors.join(" | ")
    );

    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 568 }
    ]) {
      await mobileWorkshop.page.setViewport({
        width: vp.width,
        height: vp.height,
        isMobile: true,
        hasTouch: true
      });
      const workshopLinksMobile = await mobileWorkshop.page.evaluate(() => {
        const links = Array.from(document.querySelectorAll(".yl-workshop-links a"));
        const rects = links.map((a) => {
          const r = a.getBoundingClientRect();
          return {
            text: a.textContent.trim(),
            left: Math.round(r.left * 10) / 10,
            right: Math.round(r.right * 10) / 10,
            top: Math.round(r.top * 10) / 10,
            width: Math.round(r.width * 10) / 10,
            height: Math.round(r.height * 10) / 10
          };
        });
        const gap = rects.length >= 2 ? Math.round((rects[1].left - rects[0].right) * 10) / 10 : -1;
        return {
          rects,
          gap,
          overflow: document.documentElement.scrollWidth - window.innerWidth
        };
      });
      check(
        `workshop direction links meet >= 44x44px touch targets with >= 8px gap and 0px overflow at ${vp.width}x${vp.height}`,
        workshopLinksMobile.rects.length === 2 &&
          workshopLinksMobile.rects.every((r) => r.height >= 44 && r.width >= 44) &&
          workshopLinksMobile.gap >= 8 &&
          workshopLinksMobile.overflow <= 0,
        JSON.stringify({ vp, workshopLinksMobile })
      );
    }

    await mobileWorkshop.context.close();

    const desktopWorkshop = await pageWith(browser, base, {
      list: { status: 200, body: WORKSHOP_TRANSFER_ORDERS },
      events: {
        workshops: [
          {
            id: "workshop-salve",
            kind: "workshop",
            name: "Herbal Salve Workshop",
            dateLabel: "Oct 18 · 2:00 PM",
            venue: "Old Mill Studio",
            address: "114 W Main St",
            location: "San Marcos, TX",
            zip: "78666"
          }
        ],
        upcoming: [],
        past: []
      }
    });
    await desktopWorkshop.page.setViewport({
      width: 1280,
      height: 800,
      isMobile: false,
      hasTouch: false
    });
    await desktopWorkshop.page.goto(`${base}/orders.html?token=v1.workshop-desktop.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(
      desktopWorkshop.page,
      () => document.querySelectorAll(".yl-workshop-links a").length === 2
    );
    const workshopLinksDesktop = await desktopWorkshop.page.evaluate(() => {
      const links = Array.from(document.querySelectorAll(".yl-workshop-links a"));
      return {
        rects: links.map((a) => {
          const r = a.getBoundingClientRect();
          return {
            text: a.textContent.trim(),
            width: Math.round(r.width * 10) / 10,
            height: Math.round(r.height * 10) / 10
          };
        }),
        overflow: document.documentElement.scrollWidth - window.innerWidth
      };
    });
    check(
      "workshop direction links retain compact desktop height at 1280x800",
      workshopLinksDesktop.rects.length === 2 &&
        workshopLinksDesktop.rects.every((r) => r.height > 0 && r.height < 44) &&
        workshopLinksDesktop.overflow <= 0,
      JSON.stringify(workshopLinksDesktop)
    );
    await desktopWorkshop.context.close();

    /* ------------------------------------------------------------ Tracking copy button touch target */
    console.log(
      "\nScenario: tracking copy button keeps >= 44px touch target in landscape and portrait"
    );
    const trackingOrders = {
      orders: [
        {
          sessionId: "cs_test_tracking_touch",
          placedAt: 1757400000,
          shippedAt: 1757486400,
          amountTotalCents: 4400,
          currency: "usd",
          status: "shipped",
          trackingUrl:
            "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899562849102345",
          items: [
            {
              name: `${variantProduct.name} (${liveOption.label})`,
              quantity: 2,
              unitCents: Math.round(variantProduct.price * 100),
              productId: variantProduct.id,
              variant: liveOption.label,
              kind: "product",
              reorderable: true
            }
          ]
        }
      ],
      loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
      claims: [],
      claimToken: "v1.mock-claim-session-token.sig"
    };

    for (const vp of [
      { label: "640x360 landscape", width: 640, height: 360 },
      { label: "390x844 portrait", width: 390, height: 844 }
    ]) {
      const trackingTouch = await pageWith(browser, base, {
        list: { status: 200, body: trackingOrders }
      });
      await trackingTouch.page.setViewport({
        width: vp.width,
        height: vp.height,
        isMobile: true,
        hasTouch: true
      });
      await trackingTouch.page.goto(`${base}/orders.html?token=v1.tracking-touch.sig`, {
        waitUntil: "networkidle2"
      });
      const rendered = await waitFor(
        trackingTouch.page,
        () => !!document.querySelector(".yl-copy-btn") && !!document.querySelector(".yl-track-btn")
      );
      check(`tracking copy and track buttons render at ${vp.label}`, !!rendered);

      const metrics = await trackingTouch.page.evaluate(() => {
        const copyBtn = document.querySelector(".yl-copy-btn");
        const trackBtn = document.querySelector(".yl-track-btn");
        const copyRect = copyBtn ? copyBtn.getBoundingClientRect() : null;
        const trackRect = trackBtn ? trackBtn.getBoundingClientRect() : null;
        return {
          copyWidth: copyRect ? copyRect.width : 0,
          copyHeight: copyRect ? copyRect.height : 0,
          trackHeight: trackRect ? trackRect.height : 0,
          copyText: copyBtn ? copyBtn.textContent.trim() : "",
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      });
      check(
        `.yl-copy-btn measures >= 44px tall at ${vp.label} with zero horizontal overflow`,
        metrics.copyHeight >= 44 &&
          metrics.copyWidth >= 44 &&
          metrics.trackHeight >= 44 &&
          !metrics.docOverflow,
        JSON.stringify(metrics)
      );

      await trackingTouch.page.click(".yl-copy-btn");
      const afterCopy = await waitFor(trackingTouch.page, () => {
        const copyBtn = document.querySelector(".yl-copy-btn");
        if (!copyBtn || copyBtn.textContent.trim() === "Copy") return null;
        const r = copyBtn.getBoundingClientRect();
        return { text: copyBtn.textContent.trim(), height: r.height };
      });
      check(
        `clicking .yl-copy-btn at ${vp.label} switches label without shrinking below 44px`,
        !!afterCopy && /copied/i.test(afterCopy.text) && afterCopy.height >= 44,
        JSON.stringify(afterCopy)
      );
      check(
        `no uncaught page errors at ${vp.label}`,
        trackingTouch.pageErrors.length === 0,
        trackingTouch.pageErrors.join(" | ")
      );
      await trackingTouch.context.close();
    }

    /* ------------------------------------------------------------ Dark-theme browser print & receipt isolation */
    console.log(
      "\nScenario: dark-theme browser print resets order cards unconditionally and hides overlays"
    );
    const printScenario = await pageWith(browser, base, {
      list: { status: 200, body: ORDERS }
    });
    await printScenario.page.setViewport({ width: 1280, height: 900 });
    await printScenario.page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem("yl-theme", "dark");
      } catch (e) {
        void e;
      }
    });
    await printScenario.page.goto(`${base}/orders.html?token=v1.print-dark-check.sig`, {
      waitUntil: "networkidle2"
    });
    const printReady = await waitFor(
      printScenario.page,
      () => document.querySelectorAll(".orders-card").length === 2
    );
    check("orders.html renders 2 order cards for dark-theme print check", !!printReady);

    await printScenario.page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
      const promo = document.createElement("div");
      promo.className = "yl-promo-banner";
      promo.id = "yl-promo-banner-orders-print-test";
      promo.textContent = "Code SAVE10 active";
      document.body.appendChild(promo);

      const backdrop = document.createElement("div");
      backdrop.className = "wish-backdrop open";
      backdrop.id = "wish-backdrop-orders-print-test";
      document.body.appendChild(backdrop);

      const drawer = document.createElement("aside");
      drawer.className = "wish-drawer open";
      drawer.id = "wish-drawer-orders-print-test";
      drawer.textContent = "Saved items";
      document.body.appendChild(drawer);
    });

    await printScenario.page.emulateMediaType("print");
    const browserPrint = await printScenario.page.evaluate(() => {
      const displayOf = (sel) => {
        const el = document.querySelector(sel);
        return el ? window.getComputedStyle(el).display : null;
      };
      const cards = Array.from(document.querySelectorAll(".orders-card")).map((card) => {
        const cs = window.getComputedStyle(card);
        const item = card.querySelector(".orders-item");
        const itemCs = item ? window.getComputedStyle(item) : null;
        return {
          display: cs.display,
          bg: cs.backgroundColor,
          color: cs.color,
          borderColor: cs.borderTopColor,
          breakInside: cs.breakInside,
          itemColor: itemCs ? itemCs.color : null
        };
      });
      const heading = document.querySelector(".orders-list-heading");
      const headingCs = heading ? window.getComputedStyle(heading) : null;
      return {
        bodyBg: window.getComputedStyle(document.body).backgroundColor,
        bodyColor: window.getComputedStyle(document.body).color,
        headingDisplay: headingCs ? headingCs.display : null,
        headingBg: headingCs ? headingCs.backgroundColor : null,
        headingColor: headingCs ? headingCs.color : null,
        loyaltyDisplay: displayOf(".orders-loyalty"),
        referralDisplay: displayOf(".orders-referral"),
        emailPrefsDisplay: displayOf(".orders-email-prefs"),
        actionsDisplay: displayOf(".orders-actions"),
        reorderNoteDisplay: displayOf(".orders-reorder-note"),
        promoDisplay: displayOf("#yl-promo-banner-orders-print-test"),
        drawerDisplay: displayOf("#wish-drawer-orders-print-test"),
        backdropDisplay: displayOf("#wish-backdrop-orders-print-test"),
        cards
      };
    });

    check(
      "browser print in dark theme renders white-background, black-text order cards with break-inside: avoid",
      browserPrint.bodyBg === "rgb(255, 255, 255)" &&
        browserPrint.bodyColor === "rgb(0, 0, 0)" &&
        browserPrint.cards.length === 2 &&
        browserPrint.cards.every(
          (c) =>
            c.display !== "none" &&
            c.bg === "rgb(255, 255, 255)" &&
            c.color === "rgb(0, 0, 0)" &&
            c.breakInside === "avoid" &&
            (!c.itemColor || c.itemColor === "rgb(0, 0, 0)")
        ),
      JSON.stringify(browserPrint)
    );
    check(
      "browser print keeps .orders-list-heading visible in black ink on white",
      browserPrint.headingDisplay !== "none" &&
        browserPrint.headingColor === "rgb(0, 0, 0)" &&
        browserPrint.headingBg === "rgb(255, 255, 255)",
      JSON.stringify(browserPrint)
    );
    check(
      "browser print hides non-receipt order chrome and floating overlays unconditionally",
      (browserPrint.loyaltyDisplay === null || browserPrint.loyaltyDisplay === "none") &&
        (browserPrint.referralDisplay === null || browserPrint.referralDisplay === "none") &&
        (browserPrint.emailPrefsDisplay === null || browserPrint.emailPrefsDisplay === "none") &&
        (browserPrint.actionsDisplay === null || browserPrint.actionsDisplay === "none") &&
        (browserPrint.reorderNoteDisplay === null || browserPrint.reorderNoteDisplay === "none") &&
        browserPrint.promoDisplay === "none" &&
        browserPrint.drawerDisplay === "none" &&
        browserPrint.backdropDisplay === "none",
      JSON.stringify(browserPrint)
    );

    // Single-order print isolation & gift receipt price suppression remain intact
    const receiptIsolation = await printScenario.page.evaluate(() => {
      const cards = document.querySelectorAll(".orders-card");
      cards[0].setAttribute("data-print-active", "true");
      cards[0].setAttribute("data-print-gift", "true");
      const heading = document.querySelector(".orders-list-heading");
      const unitPrice = cards[0].querySelector(".orders-item-unit-price");
      const total = cards[0].querySelector(".orders-total");
      const res = {
        activeDisplay: window.getComputedStyle(cards[0]).display,
        siblingDisplay: window.getComputedStyle(cards[1]).display,
        headingDisplay: heading ? window.getComputedStyle(heading).display : null,
        unitPriceDisplay: unitPrice ? window.getComputedStyle(unitPrice).display : null,
        totalDisplay: total ? window.getComputedStyle(total).display : null
      };
      cards[0].removeAttribute("data-print-active");
      cards[0].removeAttribute("data-print-gift");
      return res;
    });
    await printScenario.page.emulateMediaType("screen");

    check(
      "data-print-active='true' isolates active card and hides sibling card and list heading",
      receiptIsolation.activeDisplay === "block" &&
        receiptIsolation.siblingDisplay === "none" &&
        receiptIsolation.headingDisplay === "none",
      JSON.stringify(receiptIsolation)
    );
    check(
      "data-print-gift='true' hides unit prices and order total on gift receipt print",
      receiptIsolation.unitPriceDisplay === "none" && receiptIsolation.totalDisplay === "none",
      JSON.stringify(receiptIsolation)
    );
    check(
      "no uncaught page errors during dark-theme print media check",
      printScenario.pageErrors.length === 0,
      printScenario.pageErrors.join(" | ")
    );
    await printScenario.context.close();

    /* ---------------------------------------------------------------- mobile */
    console.log("\nScenario 15: mobile interactive orders flows (375x667 & 390x844)");

    // 15A. Mobile 375x667 magic-link request form
    const mobileMagic = await pageWith(browser, base, { mobile: "se" });
    await mobileMagic.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    await waitFor(mobileMagic.page, () => {
      const btn = document.querySelector('#ordersRequestForm button[type="submit"]');
      return !!(btn && !btn.disabled);
    });
    const magicOverflowBefore = await measureHorizontalOverflow(mobileMagic.page);
    check(
      "[mobile 375x667] magic-link page has zero horizontal overflow before submit",
      !magicOverflowBefore.hasOverflow,
      JSON.stringify(magicOverflowBefore)
    );
    const magicTouch = await inspectTouchControls(
      mobileMagic.page,
      ["#ordersEmailInput", '#ordersRequestForm button[type="submit"]'],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      "[mobile 375x667] magic-link input and submit button fit viewport with usable touch targets",
      magicTouch.ok,
      JSON.stringify(magicTouch.results)
    );
    await mobileMagic.page.type("#ordersEmailInput", "mobile-shopper@example.com");
    await mobileMagic.page.click('#ordersRequestForm button[type="submit"]');
    const magicConfirmed = await waitFor(mobileMagic.page, () => {
      const confirm = document.getElementById("ordersRequestConfirm");
      const verifyForm = document.getElementById("ordersVerifyForm");
      return !!(confirm && !confirm.hidden && verifyForm && !verifyForm.hidden);
    });
    const magicOverflowAfter = await measureHorizontalOverflow(mobileMagic.page);
    const otpTouch = await inspectTouchControls(
      mobileMagic.page,
      [
        "#ordersCodeInput",
        "#ordersVerifyBtn",
        "#ordersResendCodeBtn",
        "#ordersChangeEmailBtn",
        "#ordersFallbackLinkBtn"
      ],
      { minHeight: 40, minWidth: 44 }
    );
    check(
      "[mobile 375x667] OTP submit POSTs /api/orders/request-code, reveals code step with usable touch targets and zero overflow",
      Boolean(magicConfirmed) &&
        mobileMagic.seen.codeRequest.length === 1 &&
        otpTouch.ok &&
        !magicOverflowAfter.hasOverflow &&
        mobileMagic.pageErrors.length === 0,
      JSON.stringify({
        magicConfirmed,
        codeRequests: mobileMagic.seen.codeRequest,
        otpTouch: otpTouch.results,
        magicOverflowAfter,
        pageErrors: mobileMagic.pageErrors
      })
    );
    await mobileMagic.context.close();

    // 15B. Mobile 390x844 authenticated order management flows:
    // claim drawer, cancel/address change request, inline gift-card edit & resend,
    // reward vault redemption, email preferences, and reorder-to-cart drawer.
    let mobileLoyaltyState = {
      balance: 140,
      threshold: 100,
      rewardCents: 500,
      pointsToReward: 0,
      canRedeem: true,
      entries: [
        {
          id: "loy_mob_1",
          points: 140,
          reason: "order",
          orderId: "cs_test_mobile_flow",
          createdAt: Date.UTC(2026, 11, 20)
        }
      ],
      rewards: [
        {
          id: "rw_mob_1",
          code: "ALT5-MOB0",
          amountCents: 500,
          pointsSpent: 100,
          expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400,
          status: "active",
          createdAt: 1760500000
        }
      ]
    };
    const mobileAfterRedeemLoyalty = {
      balance: 40,
      threshold: 100,
      rewardCents: 500,
      pointsToReward: 60,
      canRedeem: false,
      entries: [
        {
          id: "loy_mob_2",
          points: -100,
          reason: "redemption",
          orderId: null,
          createdAt: Date.now()
        },
        ...mobileLoyaltyState.entries
      ],
      rewards: [
        {
          id: "rw_mob_2",
          code: "ALT5-MOB1",
          amountCents: 500,
          pointsSpent: 100,
          expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400,
          status: "active",
          createdAt: Math.floor(Date.now() / 1000)
        },
        ...mobileLoyaltyState.rewards
      ]
    };
    const mobileOrdersPayload = {
      orders: [
        {
          sessionId: "cs_test_mobile_flow",
          placedAt: 1760500000,
          amountTotalCents: 8750,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          items: [
            {
              name: `${variantProduct.name} (${liveOption.label})`,
              quantity: 1,
              unitCents: Math.round(variantProduct.price * 100),
              productId: variantProduct.id,
              variant: liveOption.label,
              kind: "product",
              reorderable: true
            },
            {
              name: plainProduct.name,
              quantity: 1,
              unitCents: Math.round(plainProduct.price * 100),
              productId: plainProduct.id,
              variant: "",
              kind: "product",
              reorderable: true
            }
          ],
          giftCardDeliveries: [
            {
              sessionId: "cs_test_mobile_flow",
              unitKey: "m-0",
              recipientEmail: "scheduled.mobile@example.com",
              senderName: "Riley",
              personalMessage: "Enjoy!",
              amountCents: 5000,
              deliverOn: "2027-02-14",
              deliverAt: 1802613600,
              status: "scheduled",
              sentAt: 0,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 0,
              resendsRemaining: 5,
              canResend: true
            },
            {
              sessionId: "cs_test_mobile_flow",
              unitKey: "m-1",
              recipientEmail: "sent.mobile@example.com",
              senderName: "Riley",
              personalMessage: "Already sent",
              amountCents: 2500,
              deliverOn: "",
              deliverAt: 0,
              status: "sent",
              sentAt: 1760500100,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 1,
              resendsRemaining: 5,
              canResend: true
            }
          ]
        }
      ],
      loyalty: mobileLoyaltyState,
      emailPreferences: {
        bounced: false,
        manualSuppressed: false,
        topics: { lifecycle: true, restock: false, market: false, birthday: false }
      },
      claims: [],
      changeRequests: [],
      claimToken: "v1.mobile-claim.sig",
      sessionToken: "v1.mobile-session.sig"
    };

    const mobileFlow = await pageWith(browser, base, {
      mobile: "iphone",
      list: () => ({
        status: 200,
        body: { ...mobileOrdersPayload, loyalty: mobileLoyaltyState }
      }),
      claims: {
        status: 200,
        body: {
          ok: true,
          reference: "YL-RC-MOB-1001",
          emailed: true,
          claim: {
            id: "YL-RC-MOB-1001",
            sessionId: "cs_test_mobile_flow",
            claimType: "exchange",
            resolution: "exchange",
            items: [{ name: plainProduct.name, quantity: 1 }],
            photoCount: 0,
            status: "submitted"
          }
        }
      },
      changeRequest: ({ body }) => {
        const parsed = JSON.parse(body || "{}");
        return {
          status: 201,
          body: {
            ok: true,
            reference: "YL-CR-MOB-2002",
            emailed: true,
            changeRequest: {
              id: "YL-CR-MOB-2002",
              sessionId: parsed.session_id,
              requestType: parsed.request_type,
              status: "pending",
              createdAt: 1760600000
            }
          }
        };
      },
      giftCardUpdate: ({ body }) => {
        const parsed = JSON.parse(body || "{}");
        return {
          status: 200,
          body: {
            ok: true,
            delivery: {
              sessionId: parsed.session_id,
              unitKey: parsed.unit_key,
              recipientEmail: parsed.recipient_email,
              senderName: "Riley",
              personalMessage: parsed.personal_message || "",
              amountCents: 5000,
              deliverOn: parsed.deliver_on || "2027-02-14",
              deliverAt: 1802613600,
              status: "scheduled",
              sentAt: 0,
              resendCount: 0,
              lastResentAt: 0,
              attempts: 0,
              resendsRemaining: 5,
              canResend: true
            }
          }
        };
      },
      giftCardResend: () => ({
        status: 200,
        body: {
          ok: true,
          action: "resent",
          delivery: {
            sessionId: "cs_test_mobile_flow",
            unitKey: "m-1",
            recipientEmail: "sent.mobile@example.com",
            senderName: "Riley",
            personalMessage: "Already sent",
            amountCents: 2500,
            deliverOn: "",
            deliverAt: 0,
            status: "sent",
            sentAt: 1760500100,
            resendCount: 1,
            lastResentAt: Math.floor(Date.now() / 1000),
            attempts: 2,
            resendsRemaining: 4,
            canResend: true
          }
        }
      }),
      loyaltyBalance: () => ({ status: 200, body: mobileLoyaltyState }),
      loyaltyRedeem: () => {
        mobileLoyaltyState = mobileAfterRedeemLoyalty;
        return {
          status: 200,
          body: {
            ok: true,
            reward: mobileAfterRedeemLoyalty.rewards[0],
            promo: {
              valid: true,
              code: "ALT5-MOB1",
              kind: "amount",
              amountOffCents: 500,
              minimumAmountCents: 0,
              firstTimeOnly: false
            },
            loyalty: mobileAfterRedeemLoyalty
          }
        };
      }
    });

    await mobileFlow.page.goto(`${base}/orders.html?token=v1.mobile-flow.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(
      mobileFlow.page,
      () =>
        !!document.querySelector(".orders-claim-btn") &&
        !!document.querySelector(".orders-change-btn") &&
        !!document.querySelector(".orders-loyalty-redeem-btn") &&
        !!document.querySelector(".orders-email-prefs-save")
    );

    const listOverflow = await measureHorizontalOverflow(mobileFlow.page);
    check(
      "[mobile 390x844] authenticated order history has zero horizontal overflow",
      !listOverflow.hasOverflow,
      JSON.stringify(listOverflow)
    );
    const listTouch = await inspectTouchControls(
      mobileFlow.page,
      [
        ".orders-reorder-btn",
        ".orders-claim-btn",
        ".orders-change-btn",
        ".orders-loyalty-redeem-btn",
        ".orders-email-prefs-save"
      ],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      "[mobile 390x844] order card, loyalty redeem, and email preference controls meet touch/fit checks",
      listTouch.ok,
      JSON.stringify(listTouch.results)
    );

    // 1) Order claim drawer on mobile
    await mobileFlow.page.click(".orders-claim-btn");
    await waitFor(mobileFlow.page, () => {
      const dlg = document.getElementById("ordersClaimDialog");
      return !!(dlg && dlg.open);
    });
    const claimOverflow = await measureHorizontalOverflow(mobileFlow.page);
    const claimTouch = await inspectTouchControls(
      mobileFlow.page,
      ["#ordersClaimType", "#ordersClaimSubmitBtn"],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      "[mobile 390x844] claim drawer opens with zero overflow and usable touch controls",
      !claimOverflow.hasOverflow && claimTouch.ok,
      JSON.stringify({ claimOverflow, claimTouch: claimTouch.results })
    );
    await mobileFlow.page.select("#ordersClaimType", "exchange");
    await mobileFlow.page.click('#ordersClaimItems input[type="checkbox"]');
    const mobVariantBtn = await mobileFlow.page.$(
      ".orders-claim-variant-group:not([hidden]) .orders-claim-variant-btn:not(:disabled)"
    );
    if (mobVariantBtn) await mobVariantBtn.click();
    await mobileFlow.page.click("#ordersClaimSubmitBtn");
    await waitFor(mobileFlow.page, () => {
      const dlg = document.getElementById("ordersClaimDialog");
      const status = document.getElementById("ordersClaimStatus");
      return Boolean((dlg && !dlg.open) || (status && /YL-RC-MOB-1001/i.test(status.textContent)));
    });
    await mobileFlow.page.evaluate(() => {
      const dlg = document.getElementById("ordersClaimDialog");
      if (dlg && dlg.open) dlg.close();
    });
    check(
      "[mobile 390x844] claim drawer submits POST /api/orders/claims",
      mobileFlow.seen.claims.length === 1,
      JSON.stringify(mobileFlow.seen.claims)
    );

    // 2) Cancel & address change request dialog on mobile
    await mobileFlow.page.click(".orders-change-btn");
    await waitFor(mobileFlow.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      return !!(dlg && dlg.open);
    });
    await mobileFlow.page.select("#ordersChangeType", "edit_address");
    const changeOverflow = await measureHorizontalOverflow(mobileFlow.page);
    const changeTouch = await inspectTouchControls(
      mobileFlow.page,
      [
        "#ordersChangeAddrName",
        "#ordersChangeAddrLine1",
        "#ordersChangeAddrZip",
        "#ordersChangeSubmitBtn"
      ],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      "[mobile 390x844] change-request address form has zero overflow and usable touch controls",
      !changeOverflow.hasOverflow && changeTouch.ok,
      JSON.stringify({ changeOverflow, changeTouch: changeTouch.results })
    );
    await mobileFlow.page.type("#ordersChangeAddrName", "Riley Mobile");
    await mobileFlow.page.type("#ordersChangeAddrLine1", "789 Porch Ln");
    await mobileFlow.page.type("#ordersChangeAddrCity", "Landrum");
    await mobileFlow.page.select("#ordersChangeAddrState", "SC");
    await mobileFlow.page.type("#ordersChangeAddrZip", "29356");
    await mobileFlow.page.click("#ordersChangeSubmitBtn");
    await waitFor(mobileFlow.page, () => {
      const dlg = document.getElementById("ordersChangeDialog");
      const status = document.getElementById("ordersChangeStatus");
      return Boolean((dlg && !dlg.open) || (status && /YL-CR-MOB-2002/i.test(status.textContent)));
    });
    await mobileFlow.page.evaluate(() => {
      const dlg = document.getElementById("ordersChangeDialog");
      if (dlg && dlg.open) dlg.close();
    });
    check(
      "[mobile 390x844] change-request dialog submits edit_address to POST /api/orders/change-request",
      mobileFlow.seen.changeRequests.length === 1 &&
        JSON.parse(mobileFlow.seen.changeRequests[0].body).request_type === "edit_address",
      JSON.stringify(mobileFlow.seen.changeRequests)
    );

    // 3) Inline gift-card edit and resend on mobile
    await mobileFlow.page.click('.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-btn');
    const gcEditOverflow = await measureHorizontalOverflow(mobileFlow.page);
    const gcEditTouch = await inspectTouchControls(
      mobileFlow.page,
      [
        '.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-form input[type="email"]',
        '.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-form button[type="submit"]'
      ],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      "[mobile 390x844] inline gift-card editor has zero overflow and usable touch controls",
      !gcEditOverflow.hasOverflow && gcEditTouch.ok,
      JSON.stringify({ gcEditOverflow, gcEditTouch: gcEditTouch.results })
    );
    await mobileFlow.page.evaluate(() => {
      const form = document.querySelector(
        '.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-form'
      );
      form.querySelector('input[type="email"]').value = "updated.mobile@example.com";
      form.querySelector("textarea").value = "Updated mobile gift note!";
    });
    await mobileFlow.page.click(
      '.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-form button[type="submit"]'
    );
    await waitFor(mobileFlow.page, () => {
      const form = document.querySelector(
        '.orders-gift-card-row[data-unit-key="m-0"] .orders-gift-edit-form'
      );
      return Boolean(form && form.hidden);
    });
    check(
      "[mobile 390x844] inline gift-card editor saves via POST /api/orders/gift-card-update",
      mobileFlow.seen.giftCardUpdates.length === 1 &&
        JSON.parse(mobileFlow.seen.giftCardUpdates[0].body).recipient_email ===
          "updated.mobile@example.com",
      JSON.stringify(mobileFlow.seen.giftCardUpdates)
    );

    await mobileFlow.page.click(
      '.orders-gift-card-row[data-unit-key="m-1"] .orders-gift-resend-btn'
    );
    await waitFor(mobileFlow.page, () => {
      const row = document.querySelector('.orders-gift-card-row[data-unit-key="m-1"]');
      return Boolean(row && /resent|4 remaining/i.test(row.textContent));
    });
    check(
      "[mobile 390x844] gift-card resend button posts to /api/orders/gift-card-resend",
      mobileFlow.seen.giftCardResends.length === 1,
      JSON.stringify(mobileFlow.seen.giftCardResends)
    );

    // 4) Reward vault redemption on mobile
    await mobileFlow.page.click(".orders-loyalty-redeem-btn");
    const mobileVaultRedeemed = await waitFor(mobileFlow.page, () => {
      const codes = Array.from(document.querySelectorAll(".orders-loyalty-code")).map((el) =>
        el.textContent.trim()
      );
      return codes.includes("ALT5-MOB1");
    });
    const vaultOverflow = await measureHorizontalOverflow(mobileFlow.page);
    check(
      "[mobile 390x844] reward vault redemption posts /api/loyalty/redeem and updates vault with zero overflow",
      Boolean(mobileVaultRedeemed) &&
        mobileFlow.seen.loyaltyRedeem.length === 1 &&
        !vaultOverflow.hasOverflow,
      JSON.stringify({ mobileVaultRedeemed, vaultOverflow, seen: mobileFlow.seen.loyaltyRedeem })
    );

    // 5) Email preferences save on mobile
    await mobileFlow.page.click('.orders-email-prefs input[data-topic="restock"]');
    await mobileFlow.page.click(".orders-email-prefs-save");
    const mobilePrefsSaved = await waitFor(mobileFlow.page, () => {
      const el = document.querySelector(".orders-email-prefs-status");
      return Boolean(el && /Preferences saved/i.test(el.textContent));
    });
    const prefsOverflow = await measureHorizontalOverflow(mobileFlow.page);
    check(
      "[mobile 390x844] email preferences save posts /api/orders/email-preferences with zero overflow",
      Boolean(mobilePrefsSaved) &&
        mobileFlow.seen.emailPreferences.length === 1 &&
        !prefsOverflow.hasOverflow,
      JSON.stringify({ mobilePrefsSaved, prefsOverflow, seen: mobileFlow.seen.emailPreferences })
    );

    // 6) Reorder-to-cart drawer on mobile
    await mobileFlow.page.click(".orders-card:first-child .orders-reorder-btn");
    const mobileCartReady = await waitFor(mobileFlow.page, () => {
      const d = document.getElementById("yl-cart-drawer");
      const open =
        !!d &&
        (d.matches(":popover-open") ||
          d.getAttribute("data-open") === "true" ||
          d.classList.contains("open"));
      return Boolean(open && window.YLCart && window.YLCart.items().length === 2);
    });
    const reorderOverflow = await measureHorizontalOverflow(mobileFlow.page);
    check(
      "[mobile 390x844] reorder populates cart and opens cart drawer with zero horizontal overflow",
      Boolean(mobileCartReady) && !reorderOverflow.hasOverflow,
      JSON.stringify({ mobileCartReady, reorderOverflow })
    );
    if (process.env.SAVE_SCREENSHOTS === "1") {
      await mobileFlow.page.screenshot({ path: "/tmp/orders-mobile-reorder-drawer.png" });
    }
    check(
      "[mobile 390x844] no uncaught page errors across interactive mobile orders flows",
      mobileFlow.pageErrors.length === 0,
      mobileFlow.pageErrors.join(" | ")
    );
    await mobileFlow.context.close();

    /* ------------------------------------------------------------ 22 */
    console.log(
      "\nScenario 22: legacy receipt totals backfill (load button retry + print-time ensureBeforePrint)"
    );
    const LEGACY_TOTALS_SESSION = "v1.legacy-totals-session.sig";
    const LEGACY_TOTALS_ORDERS = {
      orders: [
        {
          sessionId: "cs_test_legacy_click_01",
          placedAt: 1759000000,
          amountSubtotalCents: null,
          amountTotalCents: 4700,
          currency: "usd",
          status: "delivered",
          delivery: "ship",
          trackingUrl: "",
          items: [
            {
              name: "Legacy Tallow Balm (4 oz)",
              quantity: 2,
              unitCents: 2300,
              productId: "legacy-balm",
              variant: "",
              kind: "product",
              reorderable: false
            }
          ]
        },
        {
          sessionId: "cs_test_legacy_print_02",
          placedAt: 1758500000,
          amountSubtotalCents: null,
          amountTotalCents: 3600,
          currency: "usd",
          status: "shipped",
          delivery: "ship",
          trackingUrl: "",
          items: [
            {
              name: "Legacy Herbal Salve (2 oz)",
              quantity: 1,
              unitCents: 3000,
              productId: "legacy-salve",
              variant: "",
              kind: "product",
              reorderable: false
            }
          ]
        }
      ],
      loyalty: { balance: 0, threshold: 100, rewardCents: 500, pointsToReward: 100 },
      claims: [],
      sessionToken: LEGACY_TOTALS_SESSION
    };

    let clickTotalsAttempts = 0;
    const legacyPage = await pageWith(browser, base, {
      list: { status: 200, body: LEGACY_TOTALS_ORDERS },
      receiptTotals: ({ body }) => {
        const parsed = JSON.parse(body || "{}");
        if (parsed.sessionId === "cs_test_legacy_click_01") {
          clickTotalsAttempts += 1;
          if (clickTotalsAttempts === 1) {
            return {
              status: 503,
              body: { error: "Could not load itemized receipt totals right now." }
            };
          }
          return {
            status: 200,
            body: {
              ok: true,
              cached: false,
              sessionId: "cs_test_legacy_click_01",
              amountSubtotalCents: 4600,
              amountDiscountCents: 500,
              discountCode: "SPRING5",
              giftCardAppliedCents: 0,
              amountShippingCents: 400,
              amountTaxCents: 200,
              amountTotalCents: 4700
            }
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            cached: false,
            sessionId: "cs_test_legacy_print_02",
            amountSubtotalCents: 3000,
            amountDiscountCents: 0,
            discountCode: null,
            giftCardAppliedCents: 0,
            amountShippingCents: 600,
            amountTaxCents: 0,
            amountTotalCents: 3600
          }
        };
      }
    });
    await legacyPage.page.evaluateOnNewDocument(() => {
      window.__printEvents = [];
      window.print = () => {
        const active = document.querySelector(".orders-card[data-print-active]");
        const dl = active ? active.querySelector("dl.orders-totals") : null;
        window.__printEvents.push({
          hasTotalsDl: Boolean(dl),
          totalsText: dl ? dl.textContent.replace(/\s+/g, " ").trim() : ""
        });
      };
    });
    await legacyPage.page.goto(`${base}/orders.html?token=v1.legacy-totals-link.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(
      legacyPage.page,
      () => document.querySelectorAll(".orders-card .orders-totals-load-btn").length === 2
    );

    // 1) First click fails (503) -> button restores enabled state and label
    await legacyPage.page.click(".orders-card:nth-child(1) .orders-totals-load-btn");
    const afterFailState = await waitFor(legacyPage.page, () => {
      const btn = document.querySelector(".orders-card:nth-child(1) .orders-totals-load-btn");
      if (!btn || btn.disabled) return null;
      return {
        disabled: btn.disabled,
        label: btn.textContent.trim(),
        hasDl: Boolean(document.querySelector(".orders-card:nth-child(1) dl.orders-totals"))
      };
    });
    check(
      "failed /api/orders/receipt-totals restores orders-totals-load-btn without rendering <dl>",
      Boolean(afterFailState) &&
        afterFailState.disabled === false &&
        /Show itemized breakdown/i.test(afterFailState.label) &&
        afterFailState.hasDl === false &&
        legacyPage.seen.receiptTotals.length === 1,
      JSON.stringify({ afterFailState, seen: legacyPage.seen.receiptTotals })
    );

    // 2) Retry click succeeds (200) -> renders <dl class="orders-totals"> with Bearer POST payload
    await legacyPage.page.click(".orders-card:nth-child(1) .orders-totals-load-btn");
    const afterRetryDl = await waitFor(legacyPage.page, () => {
      const dl = document.querySelector(".orders-card:nth-child(1) dl.orders-totals");
      return dl ? dl.textContent.replace(/\s+/g, " ").trim() : null;
    });
    check(
      "retry click on orders-totals-load-btn sends Bearer POST and renders <dl class='orders-totals'>",
      Boolean(afterRetryDl) &&
        /Subtotal.*\$46\.00/.test(afterRetryDl) &&
        /Discount \(SPRING5\).*-\$5\.00/.test(afterRetryDl) &&
        /Shipping.*\$4\.00/.test(afterRetryDl) &&
        /Tax.*\$2\.00/.test(afterRetryDl) &&
        /Total paid.*\$47\.00/.test(afterRetryDl) &&
        legacyPage.seen.receiptTotals.length === 2 &&
        legacyPage.seen.receiptTotals[1].method === "POST" &&
        legacyPage.seen.receiptTotals[1].auth === `Bearer ${LEGACY_TOTALS_SESSION}` &&
        JSON.parse(legacyPage.seen.receiptTotals[1].body).sessionId === "cs_test_legacy_click_01",
      JSON.stringify({ afterRetryDl, seen: legacyPage.seen.receiptTotals })
    );

    // 3) Clicking orders-print-btn on second legacy order triggers ensureBeforePrint before printing
    await legacyPage.page.click(".orders-card:nth-child(2) .orders-print-btn");
    const printResult = await waitFor(legacyPage.page, () =>
      window.__printEvents.length >= 1 ? window.__printEvents[0] : null
    );
    check(
      "clicking orders-print-btn on legacy order loads totals via ensureBeforePrint before window.print()",
      Boolean(printResult) &&
        printResult.hasTotalsDl === true &&
        /Subtotal.*\$30\.00/.test(printResult.totalsText) &&
        /Shipping.*\$6\.00/.test(printResult.totalsText) &&
        /Total paid.*\$36\.00/.test(printResult.totalsText) &&
        legacyPage.seen.receiptTotals.length === 3 &&
        legacyPage.seen.receiptTotals[2].auth === `Bearer ${LEGACY_TOTALS_SESSION}` &&
        JSON.parse(legacyPage.seen.receiptTotals[2].body).sessionId === "cs_test_legacy_print_02",
      JSON.stringify({ printResult, seen: legacyPage.seen.receiptTotals })
    );
    if (process.env.SAVE_SCREENSHOTS === "1") {
      await legacyPage.page.screenshot({ path: "/tmp/orders-receipt-totals-backfill.png" });
    }
    check(
      "no uncaught page errors during legacy receipt totals backfill scenario",
      legacyPage.pageErrors.length === 0,
      legacyPage.pageErrors.join(" | ")
    );
    await legacyPage.context.close();

    /* ------------------------------------------------------------ 23 */
    console.log("\nScenario 23: deferred orders-panels.css & media=print orders-print.css");
    const lazyCssScenario = await pageWith(browser, base, {
      listStatus: 200,
      listBody: {
        orders: [
          {
            ...ORDERS.orders[0],
            claimEligible: true,
            allowedChangeActions: ["cancel_order", "edit_address"]
          }
        ]
      }
    });
    const cssRequests = [];
    lazyCssScenario.page.on("response", (res) => {
      const url = res.url();
      if (url.includes("/assets/css/orders")) {
        cssRequests.push({ url, status: res.status() });
      }
    });

    await lazyCssScenario.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    const initialCssState = await lazyCssScenario.page.evaluate(() => {
      const printLink = document.querySelector('link[rel="stylesheet"][href*="orders-print.css"]');
      const panelsLink = document.querySelector(
        'link[rel="stylesheet"][href*="orders-panels.css"]'
      );
      const panelsFetched = performance
        .getEntriesByType("resource")
        .some((e) => e.name.includes("orders-panels.css"));
      return {
        hasPrintLink: Boolean(printLink),
        printMedia: printLink ? printLink.getAttribute("media") : null,
        hasPanelsLink: Boolean(panelsLink),
        panelsFetched
      };
    });
    check(
      "initial orders.html links orders-print.css with media='print'",
      initialCssState.hasPrintLink && initialCssState.printMedia === "print",
      JSON.stringify(initialCssState)
    );
    check(
      "initial orders.html does not download orders-panels.css before lazy modules trigger",
      !initialCssState.hasPanelsLink &&
        !initialCssState.panelsFetched &&
        !cssRequests.some((r) => r.url.includes("orders-panels.css")),
      JSON.stringify({ initialCssState, cssRequests })
    );

    await lazyCssScenario.page.goto(`${base}/orders.html?token=valid-lazy-css-token`, {
      waitUntil: "networkidle2"
    });
    await waitFor(lazyCssScenario.page, () => Boolean(document.querySelector(".orders-claim-btn")));
    if (process.env.SAVE_SCREENSHOTS === "1") {
      await lazyCssScenario.page.screenshot({ path: "/tmp/orders-initial-history.png" });
    }
    const beforeClaimClickPanels = await lazyCssScenario.page.evaluate(() => ({
      hasLink: Boolean(document.querySelector('link[rel="stylesheet"][href*="orders-panels.css"]')),
      fetched: performance
        .getEntriesByType("resource")
        .some((e) => e.name.includes("orders-panels.css"))
    }));
    check(
      "order history without secondary panels does not download orders-panels.css",
      !beforeClaimClickPanels.hasLink &&
        !beforeClaimClickPanels.fetched &&
        !cssRequests.some((r) => r.url.includes("orders-panels.css")),
      JSON.stringify({ beforeClaimClickPanels, cssRequests })
    );

    await lazyCssScenario.page.click(".orders-claim-btn");
    const dialogStyled = await waitFor(lazyCssScenario.page, () => {
      const dlg = document.querySelector(".orders-claim-dialog[open]");
      if (!dlg) return null;
      const cs = window.getComputedStyle(dlg);
      const link = document.querySelector('link[rel="stylesheet"][href*="orders-panels.css"]');
      const resEntry = performance
        .getEntriesByType("resource")
        .find((e) => e.name.includes("orders-panels.css"));
      return {
        hasLink: Boolean(link),
        hasSheet: Boolean(link && link.sheet),
        fetched: Boolean(resEntry),
        display: cs.display,
        flexDirection: cs.flexDirection,
        overflow: cs.overflow
      };
    });
    if (process.env.SAVE_SCREENSHOTS === "1") {
      await lazyCssScenario.page.screenshot({ path: "/tmp/orders-claim-drawer-styled.png" });
    }
    check(
      "triggering claim drawer loads orders-panels.css and styles .orders-claim-dialog[open]",
      Boolean(
        dialogStyled &&
        dialogStyled.hasLink &&
        dialogStyled.hasSheet &&
        dialogStyled.fetched &&
        dialogStyled.display === "flex" &&
        dialogStyled.flexDirection === "column" &&
        dialogStyled.overflow === "hidden"
      ),
      JSON.stringify({ dialogStyled, cssRequests })
    );
    check(
      "no uncaught page errors during lazy CSS split scenario",
      lazyCssScenario.pageErrors.length === 0,
      lazyCssScenario.pageErrors.join(" | ")
    );
    await lazyCssScenario.context.close();

    /* ------------------------------------------------------------ 25 */
    console.log(
      "\nScenario 25: per-item Buy again, product links, Sold out + Notify me & skipped-items summary"
    );
    const soldOutProduct = catalog.products.find(
      (p) => p.inStock === false && p.id !== "gift-card"
    );
    const testBundle =
      (catalog.bundles || []).find(
        (b) =>
          Array.isArray(b.productIds) &&
          b.productIds.some((pid) => {
            const mp = catalog.products.find((p) => p.id === pid);
            return (
              mp && mp.variants && Array.isArray(mp.variants.options) && mp.variants.options.length
            );
          })
      ) || null;
    const bundleFirstMember =
      testBundle &&
      testBundle.productIds
        .map((pid) => catalog.products.find((p) => p.id === pid))
        .find(
          (mp) =>
            mp && mp.variants && Array.isArray(mp.variants.options) && mp.variants.options.length
        );
    const soldOutVariantLabel = "Nonexistent Sold Out Variant";
    const buyAgainOrder = {
      sessionId: "cs_test_buy_again_24",
      placedAt: 1760600000,
      amountTotalCents: 11200,
      currency: "usd",
      status: "delivered",
      items: [
        {
          name: `${variantProduct.name} (${liveOption.label})`,
          quantity: 1,
          unitCents: Math.round(variantProduct.price * 100),
          productId: variantProduct.id,
          variant: liveOption.label,
          kind: "product",
          reorderable: true
        },
        {
          name: plainProduct.name,
          quantity: 2,
          unitCents: Math.round(plainProduct.price * 100),
          productId: plainProduct.id,
          variant: "",
          kind: "product",
          reorderable: true
        },
        {
          name: `${variantProduct.name} (${soldOutVariantLabel})`,
          quantity: 1,
          unitCents: Math.round(variantProduct.price * 100),
          productId: variantProduct.id,
          variant: soldOutVariantLabel,
          kind: "product",
          reorderable: true
        },
        ...(soldOutProduct
          ? [
              {
                name: soldOutProduct.name,
                quantity: 1,
                unitCents: Math.round(soldOutProduct.price * 100),
                productId: soldOutProduct.id,
                variant: "",
                kind: "product",
                reorderable: true
              }
            ]
          : []),
        ...(testBundle && bundleFirstMember
          ? [
              {
                name: testBundle.name,
                quantity: 1,
                unitCents: Math.round(testBundle.price * 100),
                productId: testBundle.id,
                variant: "",
                kind: "bundle",
                reorderable: true,
                bundleVariants: { [bundleFirstMember.id]: "Unavailable Bundle Option" }
              }
            ]
          : []),
        {
          name: "Digital Gift Card ($25.00)",
          quantity: 1,
          unitCents: 2500,
          productId: "gift-card",
          variant: "Preset $25",
          kind: "gift-card",
          reorderable: false
        }
      ]
    };

    const buyAgainScenario = await pageWith(browser, base, {
      list: { status: 200, body: { orders: [buyAgainOrder] } }
    });
    const restockAssetRequests = [];
    buyAgainScenario.page.on("response", (res) => {
      const url = res.url();
      if (url.includes("restock-modal")) {
        restockAssetRequests.push({ url, status: res.status() });
      }
    });

    await buyAgainScenario.page.goto(`${base}/orders.html?token=valid-buy-again-token`, {
      waitUntil: "networkidle2"
    });
    await waitFor(buyAgainScenario.page, () =>
      Boolean(document.querySelector(".orders-buy-again-btn"))
    );

    // 24.1 Product links, Buy again buttons, and Sold out + Notify me rows
    const rowInspection = await buyAgainScenario.page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".orders-item"));
      return {
        restockLoadedBeforeClick: performance
          .getEntriesByType("resource")
          .some((e) => e.name.includes("restock-modal")),
        rows: rows.map((row) => {
          const link = row.querySelector("a.orders-item-link");
          const buyBtn = row.querySelector(".orders-buy-again-btn");
          const soldBadge = row.querySelector(".orders-item-stock-badge");
          const notifyBtn = row.querySelector(".orders-notify-btn.yl-notify-toggle");
          return {
            text: row.textContent.trim(),
            linkHref: link ? link.getAttribute("href") : null,
            linkText: link ? link.textContent.trim() : null,
            hasBuyAgain: Boolean(buyBtn),
            buyAgainText: buyBtn ? buyBtn.textContent.trim() : null,
            soldBadgeText: soldBadge ? soldBadge.textContent.trim() : null,
            hasNotifyBtn: Boolean(notifyBtn),
            notifyProductId: notifyBtn ? notifyBtn.getAttribute("data-notify-for") : null,
            notifyVariant: notifyBtn ? notifyBtn.getAttribute("data-notify-variant") : null
          };
        })
      };
    });

    check(
      "restock-modal assets are not eagerly downloaded on orders.html before Notify me click",
      !rowInspection.restockLoadedBeforeClick && restockAssetRequests.length === 0,
      JSON.stringify({ rowInspection, restockAssetRequests })
    );
    check(
      "reorderable catalog lines render /products/<id>.html links while non-reorderable gift card stays plain text",
      rowInspection.rows[0].linkHref === `/products/${variantProduct.id}.html` &&
        rowInspection.rows[1].linkHref === `/products/${plainProduct.id}.html` &&
        rowInspection.rows[rowInspection.rows.length - 1].linkHref === null,
      JSON.stringify(rowInspection.rows)
    );
    check(
      "in-stock reorderable rows show Buy again while unavailable variant row shows Sold out + Notify me",
      rowInspection.rows[0].hasBuyAgain &&
        rowInspection.rows[1].hasBuyAgain &&
        !rowInspection.rows[2].hasBuyAgain &&
        rowInspection.rows[2].soldBadgeText === "Sold out" &&
        rowInspection.rows[2].hasNotifyBtn &&
        rowInspection.rows[2].notifyProductId === variantProduct.id &&
        rowInspection.rows[2].notifyVariant === soldOutVariantLabel,
      JSON.stringify(rowInspection.rows.slice(0, 3))
    );

    // 24.2 Clicking per-item Buy again adds only that item with live catalog pricing and opens cart drawer
    await buyAgainScenario.page.click(".orders-item:first-child .orders-buy-again-btn");
    const singleBuyState = await waitFor(buyAgainScenario.page, () => {
      const items = window.YLCart ? window.YLCart.items() : [];
      const drawer = document.getElementById("yl-cart-drawer");
      const open = Boolean(
        drawer &&
        (drawer.matches(":popover-open") ||
          drawer.getAttribute("data-open") === "true" ||
          drawer.classList.contains("open"))
      );
      if (items.length !== 1 || !open) return null;
      return {
        items,
        drawerOpen: open
      };
    });
    const expectedLivePrice =
      variantProduct.price +
      (typeof liveOption.priceDelta === "number" ? liveOption.priceDelta : 0);
    check(
      "clicking per-item Buy again adds only that line with live price & variant and opens cart drawer",
      Boolean(
        singleBuyState &&
        singleBuyState.items.length === 1 &&
        singleBuyState.items[0].id === variantProduct.id &&
        singleBuyState.items[0].variantLabel === liveOption.label &&
        Math.abs(singleBuyState.items[0].price - expectedLivePrice) < 0.001 &&
        singleBuyState.drawerOpen
      ),
      JSON.stringify({ singleBuyState, expectedLivePrice })
    );

    // Close cart drawer & clear cart before testing Notify me modal
    await buyAgainScenario.page.evaluate(() => {
      if (window.YLCart) {
        if (typeof window.YLCart.close === "function") window.YLCart.close();
        window.YLCart.clear();
      }
    });

    // 24.3 Clicking row Notify me lazy-loads restock-modal and opens dialog prefilled with product + variant
    await buyAgainScenario.page.click(".orders-item .orders-notify-btn.yl-notify-toggle");
    const modalPrefill = await waitFor(buyAgainScenario.page, () => {
      const dlg = document.getElementById("restock-alert-modal");
      if (!dlg || !dlg.open) return null;
      const pid = document.getElementById("restockProductId");
      const pname = document.getElementById("restockProductNameInput");
      const pvar = document.getElementById("restockVariantInput");
      const heading = document.getElementById("restockProductName");
      return {
        open: dlg.open,
        productId: pid ? pid.value : null,
        productNameInput: pname ? pname.value : null,
        variantInput: pvar ? pvar.value : null,
        headingText: heading ? heading.textContent.trim() : null,
        restockScriptLoaded: performance
          .getEntriesByType("resource")
          .some((e) => e.name.includes("restock-modal.js"))
      };
    });
    check(
      "clicking row Notify me lazy-loads restock-modal and prefills product ID, name, and variant",
      Boolean(
        modalPrefill &&
        modalPrefill.open &&
        modalPrefill.productId === variantProduct.id &&
        modalPrefill.variantInput === soldOutVariantLabel &&
        modalPrefill.restockScriptLoaded
      ),
      JSON.stringify({ modalPrefill, restockAssetRequests })
    );
    await buyAgainScenario.page.evaluate(() => {
      const dlg = document.getElementById("restock-alert-modal");
      if (dlg && dlg.open) dlg.close();
    });

    // 24.4 Whole-order Reorder renders named skipped-items summary banner
    await buyAgainScenario.page.click(
      '.orders-reorder-btn[data-session-id="cs_test_buy_again_24"]'
    );
    const bannerState = await waitFor(buyAgainScenario.page, () => {
      const note = document.querySelector(".orders-reorder-note.is-partial");
      if (!note) return null;
      const summary = note.querySelector(".orders-reorder-summary");
      const items = Array.from(note.querySelectorAll(".orders-skipped-item")).map((li) => {
        const link = li.querySelector("a");
        const notify = li.querySelector(".yl-notify-toggle");
        return {
          text: li.textContent.trim(),
          linkHref: link ? link.getAttribute("href") : null,
          isRebuildLink: Boolean(link && link.classList.contains("orders-rebuild-link")),
          hasNotify: Boolean(notify),
          notifyProductId: notify ? notify.getAttribute("data-notify-for") : null,
          notifyVariant: notify ? notify.getAttribute("data-notify-variant") : null
        };
      });
      return {
        summaryText: summary ? summary.textContent.trim() : "",
        items,
        cartIds: window.YLCart ? window.YLCart.items().map((i) => i.id) : []
      };
    });
    check(
      "whole-order Reorder adds in-stock items and renders named skipped-items summary banner",
      Boolean(
        bannerState &&
        bannerState.cartIds.includes(variantProduct.id) &&
        bannerState.cartIds.includes(plainProduct.id) &&
        /added to your cart\./i.test(bannerState.summaryText) &&
        bannerState.items.some(
          (it) =>
            it.text.includes(variantProduct.name) &&
            it.linkHref === `/products/${variantProduct.id}.html` &&
            it.hasNotify &&
            it.notifyVariant === soldOutVariantLabel
        ) &&
        (!testBundle ||
          !bundleFirstMember ||
          bannerState.items.some(
            (it) =>
              it.text.includes(testBundle.name) &&
              it.text.includes(bundleFirstMember.name) &&
              it.linkHref === "shop.html" &&
              it.isRebuildLink
          ))
      ),
      JSON.stringify(bannerState)
    );

    // 24.5 Print media hides per-item Buy again, Notify me, Sold out badge, and skipped-items banner
    await buyAgainScenario.page.emulateMediaType("print");
    const printHideState = await buyAgainScenario.page.evaluate(() => {
      const disp = (sel) => {
        const el = document.querySelector(sel);
        return el ? window.getComputedStyle(el).display : null;
      };
      return {
        buyAgain: disp(".orders-buy-again-btn"),
        notify: disp(".orders-notify-btn"),
        soldBadge: disp(".orders-item-stock-badge"),
        reorderNote: disp(".orders-reorder-note")
      };
    });
    await buyAgainScenario.page.emulateMediaType("screen");
    check(
      "print media hides Buy again, Notify me, Sold out badge, and skipped-items summary banner",
      printHideState.buyAgain === "none" &&
        printHideState.notify === "none" &&
        printHideState.soldBadge === "none" &&
        printHideState.reorderNote === "none",
      JSON.stringify(printHideState)
    );
    check(
      "no uncaught page errors during desktop Buy again & skipped-items summary scenario",
      buyAgainScenario.pageErrors.length === 0,
      buyAgainScenario.pageErrors.join(" | ")
    );
    await buyAgainScenario.context.close();

    // 24.6 Mobile 390x844 touch targets (>= 44px) and zero horizontal overflow
    const mobileBuyAgain = await pageWith(browser, base, {
      mobile: "iphone",
      list: { status: 200, body: { orders: [buyAgainOrder] } }
    });
    await mobileBuyAgain.page.goto(`${base}/orders.html?token=valid-mobile-buy-again-token`, {
      waitUntil: "networkidle2"
    });
    await waitFor(mobileBuyAgain.page, () =>
      Boolean(document.querySelector(".orders-buy-again-btn"))
    );
    await mobileBuyAgain.page.click('.orders-reorder-btn[data-session-id="cs_test_buy_again_24"]');
    await waitFor(mobileBuyAgain.page, () =>
      Boolean(document.querySelector(".orders-reorder-note.is-partial"))
    );
    await mobileBuyAgain.page.evaluate(() => {
      if (window.YLCart && typeof window.YLCart.close === "function") {
        window.YLCart.close();
      }
    });
    const mobileBuyOverflow = await measureHorizontalOverflow(mobileBuyAgain.page);
    const mobileBuyTouch = await inspectTouchControls(
      mobileBuyAgain.page,
      [
        ".orders-buy-again-btn",
        ".orders-notify-btn",
        ".orders-item-link",
        ".orders-skipped-item .orders-notify-btn"
      ],
      { minHeight: 44, minWidth: 44 }
    );
    check(
      "[mobile 390x844] Buy again, Notify me, product links, and skipped banner fit with zero overflow and >= 44px touch targets",
      !mobileBuyOverflow.hasOverflow && mobileBuyTouch.ok && mobileBuyAgain.pageErrors.length === 0,
      JSON.stringify({
        mobileBuyOverflow,
        mobileBuyTouch: mobileBuyTouch.results,
        pageErrors: mobileBuyAgain.pageErrors
      })
    );
    await mobileBuyAgain.context.close();

    // -----------------------------------------------------------------------
    // Scenario 24: Per-item review links + server search, status filters, &
    //              40-order Load more pagination (desktop + mobile 390x844)
    // -----------------------------------------------------------------------
    console.log("\nScenario 24: review links + search/status filters + 40-order pagination");
    const s24BoxIds = catalog.products
      .filter(
        (p) => p.inStock !== false && p.id !== "yallternative-gift-card" && p.category !== "apparel"
      )
      .slice(0, 2)
      .map((p) => p.id);
    const allForty = Array.from({ length: 40 }, (_, idx) => {
      const n = 39 - idx;
      const status =
        idx === 0
          ? "delivered"
          : idx === 1
            ? "shipped"
            : idx === 2
              ? "processing"
              : idx === 3
                ? "refunded"
                : ["processing", "shipped", "delivered", "cancelled", "refunded"][n % 5];
      const delivery = idx === 1 ? "pickup" : "ship";
      const suffix = idx === 39 ? "OLDREF99" : String(n).padStart(8, "0");
      return {
        sessionId: `cs_test_b58_${suffix}`,
        placedAt: 1760000000 - idx * 86400,
        amountTotalCents: 3600,
        currency: "usd",
        status,
        delivery,
        items:
          idx === 0
            ? [
                {
                  name: `${variantProduct.name} (${liveOption.label})`,
                  quantity: 1,
                  unitCents: 1800,
                  productId: variantProduct.id,
                  variant: liveOption.label,
                  kind: "product",
                  reorderable: true
                },
                {
                  name: "Custom Box",
                  quantity: 1,
                  unitCents: 3600,
                  productId: "custom-box",
                  boxProductIds: [variantProduct.id, ...s24BoxIds],
                  kind: "custom-box",
                  reorderable: true
                },
                {
                  name: "Digital Gift Card ($25.00)",
                  quantity: 1,
                  unitCents: 2500,
                  productId: "gift-card",
                  kind: "gift-card",
                  reorderable: false
                }
              ]
            : [
                {
                  name: idx === 39 ? "Vintage Balm Archive" : plainProduct.name,
                  quantity: 1,
                  unitCents: 1800,
                  productId: plainProduct.id,
                  variant: "",
                  kind: "product",
                  reorderable: true
                }
              ]
      };
    });
    const buckets = {
      processing: ["processing", "disputed"],
      shipped: ["shipped", "fulfilled"],
      delivered: ["delivered"],
      cancelled: ["cancelled", "canceled", "refunded", "disputed_lost"]
    };
    const mockPaged = ({ url }) => {
      const sp = new URL(url, base).searchParams;
      const st = (sp.get("status") || "all").toLowerCase();
      const q = (sp.get("q") || "").trim().toLowerCase();
      const off = Math.max(0, Number(sp.get("offset")) || 0);
      const lim = Math.min(25, Math.max(1, Number(sp.get("limit")) || 20));
      let rows = allForty.slice();
      if (st !== "all" && buckets[st]) rows = rows.filter((o) => buckets[st].includes(o.status));
      if (q) {
        const rq = q.replace(/^#/, "");
        rows = rows.filter(
          (o) =>
            o.sessionId.toLowerCase().includes(rq) ||
            JSON.stringify(o.items).toLowerCase().includes(q)
        );
      }
      const slice = rows.slice(off, off + lim);
      const counts = {
        all: allForty.length,
        processing: 0,
        shipped: 0,
        delivered: 0,
        cancelled: 0
      };
      allForty.forEach((o) => {
        Object.keys(buckets).forEach((k) => {
          if (buckets[k].includes(o.status)) counts[k]++;
        });
      });
      return {
        status: 200,
        body: {
          orders: slice,
          totalCount: rows.length,
          totalAllCount: allForty.length,
          hasMore: off + slice.length < rows.length,
          nextOffset: off + slice.length < rows.length ? off + slice.length : null,
          statusCounts: counts,
          loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
          claims: [],
          claimToken: "v1.mock-claim-session-token.sig",
          sessionToken: "v1.mock-orders-session.sig"
        }
      };
    };

    const s24 = await pageWith(browser, base, { mobile: "iphone", list: mockPaged });
    await s24.page.goto(`${base}/orders.html?token=v1.b58.sig`, { waitUntil: "networkidle2" });
    await waitFor(s24.page, () => document.querySelectorAll(".orders-card").length === 20);
    const s24Init = await s24.page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".orders-card"));
      const deliveredLinks = Array.from(cards[0].querySelectorAll(".orders-item-review-link")).map(
        (a) => a.getAttribute("href")
      );
      const pickupLinks = Array.from(cards[1].querySelectorAll(".orders-item-review-link")).map(
        (a) => a.getAttribute("href")
      );
      const procLinks = cards[2].querySelectorAll(".orders-item-review-link").length;
      const refLinks = cards[3].querySelectorAll(".orders-item-review-link").length;
      return {
        cardCount: cards.length,
        hasLoadMore: Boolean(document.querySelector(".orders-load-more-btn")),
        hasLoyalty: Boolean(document.querySelector(".orders-loyalty")),
        summary: document.querySelector(".orders-result-summary")?.textContent.trim() || "",
        deliveredLinks,
        pickupLinks,
        procLinks,
        refLinks,
        heading: document.querySelector(".orders-list-heading")?.textContent.trim() || ""
      };
    });
    check(
      "initial page shows 20 of 40 orders and Load more",
      s24Init.cardCount === 20 &&
        s24Init.hasLoadMore &&
        s24Init.summary === "Showing 20 of 40 orders",
      JSON.stringify(s24Init)
    );
    check(
      "delivered order links include variant & order ref and deduplicate box items",
      s24Init.deliveredLinks.length ===
        s24BoxIds.filter((id) => id !== variantProduct.id).length + 1 &&
        s24Init.deliveredLinks[0].includes("variant=") &&
        s24Init.deliveredLinks[0].includes("order=") &&
        s24Init.deliveredLinks[0].endsWith("#pdpReviews"),
      JSON.stringify(s24Init.deliveredLinks)
    );
    check(
      "picked-up order renders review links while processing/refunded render none",
      s24Init.pickupLinks.length > 0 && s24Init.procLinks === 0 && s24Init.refLinks === 0,
      JSON.stringify(s24Init)
    );

    const ov24 = await measureHorizontalOverflow(s24.page);
    check(
      "[mobile 390x844] orders toolbar & pills have zero horizontal overflow",
      !ov24.hasOverflow,
      JSON.stringify(ov24)
    );
    const tc24 = await inspectTouchControls(
      s24.page,
      ["#ordersSearchInput", ".orders-status-pill", ".orders-load-more-btn"],
      { minHeight: 44, minWidth: 40 }
    );
    check(
      "[mobile 390x844] search input, status pills, and Load more meet 44px touch targets",
      tc24.ok,
      JSON.stringify(tc24.results)
    );

    // Load more appends page 2 cleanly (20 -> 40) without re-requesting magic link
    await s24.page.click(".orders-load-more-btn");
    await waitFor(s24.page, () => document.querySelectorAll(".orders-card").length === 40);
    const afterMore = await s24.page.evaluate(() => ({
      count: document.querySelectorAll(".orders-card").length,
      loadMoreHidden: document.querySelector(".orders-pagination")?.hidden === true
    }));
    check(
      "Load more appends remaining 20 orders (total 40) and hides button",
      afterMore.count === 40 && afterMore.loadMoreHidden,
      JSON.stringify(afterMore)
    );

    // Search older-than-25 ref via Bearer session token while keeping loyalty visible
    await s24.page.type("#ordersSearchInput", "#OLDREF99");
    await s24.page.keyboard.press("Enter");
    await waitFor(s24.page, () => document.querySelectorAll(".orders-card").length === 1);
    const afterSearch = await s24.page.evaluate(() => ({
      text: document.querySelector(".orders-card")?.textContent || "",
      hasLoyalty: Boolean(document.querySelector(".orders-loyalty"))
    }));
    check(
      "search finds order #OLDREF99 and keeps loyalty panel visible",
      afterSearch.text.includes("Vintage Balm Archive") && afterSearch.hasLoyalty,
      JSON.stringify(afterSearch)
    );

    // Zero-match search + Reset filters restores all orders via Bearer session
    await s24.page.$eval("#ordersSearchInput", (el) => {
      el.value = "zzznomatch999";
    });
    await s24.page.focus("#ordersSearchInput");
    await s24.page.keyboard.press("Enter");
    await waitFor(s24.page, () => !document.querySelector(".orders-filter-empty")?.hidden);
    await s24.page.click(".orders-reset-filters-btn");
    await waitFor(s24.page, () => document.querySelectorAll(".orders-card").length === 20);
    const bearerCalls = s24.seen.list.filter((r) => r.authorization.startsWith("Bearer "));
    check(
      "filter/search/reset/load-more all use Bearer session token",
      bearerCalls.length >= 3,
      JSON.stringify(s24.seen.list)
    );
    check(
      "Scenario 24 has zero uncaught page errors",
      s24.pageErrors.length === 0,
      s24.pageErrors.join(" | ")
    );
    await s24.context.close();

    /* --------------------------------------------------------------- 25 */
    console.log("\nScenario 25: inline subscription controls (quantity, send-now, pause, resume)");
    const subStartMs = Date.UTC(2027, 1, 14, 12, 0, 0);
    const subPausedMs = Date.UTC(2027, 2, 20, 12, 0, 0);
    const s25 = await pageWith(browser, base, {
      mobile: "iphone",
      list: {
        status: 200,
        body: {
          ...ORDERS,
          sessionToken: "v1.sub-session.sig"
        }
      },
      subscriptions: {
        status: 200,
        body: {
          ok: true,
          canOpenBillingPortal: true,
          subscriptions: [
            {
              subscriptionId: "sub_ui_active_1",
              productId: "whipped-tallow-balm",
              productName: "Whipped Tallow Balm",
              variantLabel: "Lavender & Cedar",
              quantity: 2,
              intervalKey: "every-30-days",
              unitAmountCents: 2520,
              status: "active",
              currentPeriodEnd: subStartMs
            },
            {
              subscriptionId: "sub_ui_paused_1",
              productId: "sleep-salve",
              productName: "Sleep Salve",
              variantLabel: "2 oz Tin",
              quantity: 1,
              intervalKey: "every-60-days",
              unitAmountCents: 1800,
              status: "paused",
              currentPeriodEnd: subPausedMs
            }
          ]
        }
      },
      subscriptionAction: ({ pathname, body }) => {
        const parsed = JSON.parse(body || "{}");
        if (pathname.endsWith("/quantity")) {
          return {
            status: 200,
            body: {
              ok: true,
              subscription: { subscriptionId: "sub_ui_active_1", quantity: parsed.quantity }
            }
          };
        }
        if (pathname.endsWith("/order-now")) {
          return {
            status: 200,
            body: {
              ok: true,
              subscription: {
                subscriptionId: "sub_ui_active_1",
                status: "active",
                currentPeriodEnd: Date.UTC(2027, 2, 1, 12, 0, 0)
              }
            }
          };
        }
        if (pathname.endsWith("/pause")) {
          return {
            status: 200,
            body: {
              ok: true,
              subscription: {
                subscriptionId: "sub_ui_active_1",
                status: "paused",
                currentPeriodEnd: Date.UTC(2027, 4, 1, 12, 0, 0)
              }
            }
          };
        }
        if (pathname.endsWith("/resume")) {
          return {
            status: 200,
            body: {
              ok: true,
              subscription: {
                subscriptionId: "sub_ui_paused_1",
                status: "active",
                currentPeriodEnd: Date.UTC(2027, 3, 20, 12, 0, 0)
              }
            }
          };
        }
        return { status: 200, body: { ok: true, subscription: {} } };
      }
    });
    await s25.page.goto(`${base}/orders.html?token=v1.sub.sig`, { waitUntil: "networkidle2" });
    await waitFor(
      s25.page,
      () =>
        document.querySelectorAll(".orders-sub-card").length === 2 &&
        document.querySelector("#ordersSubscriptionsSection")?.dataset?.subActionsBound === "1"
    );

    const s25Init = await s25.page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".orders-sub-card"));
      return {
        count: cards.length,
        activeHasStepper: Boolean(cards[0]?.querySelector(".orders-sub-qty")),
        activeQty: cards[0]?.querySelector(".orders-sub-qty-val")?.textContent?.trim(),
        activeHasSendNow: Boolean(cards[0]?.querySelector(".orders-sub-order-now-btn")),
        activeHasSkip: Boolean(cards[0]?.querySelector(".orders-sub-skip-btn")),
        activeHasPause: Boolean(cards[0]?.querySelector(".orders-sub-pause-btn")),
        pausedBadge: cards[1]?.querySelector(".orders-sub-badge")?.textContent?.trim(),
        pausedText: cards[1]?.querySelector(".orders-sub-meta")?.textContent?.trim(),
        pausedHasResume: Boolean(cards[1]?.querySelector(".orders-sub-resume-btn"))
      };
    });
    check(
      "active card renders quantity stepper, Send now, Skip, and Pause",
      s25Init.count === 2 &&
        s25Init.activeHasStepper &&
        s25Init.activeQty === "2" &&
        s25Init.activeHasSendNow &&
        s25Init.activeHasSkip &&
        s25Init.activeHasPause,
      JSON.stringify(s25Init)
    );
    check(
      "paused card renders Paused badge, resume date, and Resume plan button",
      s25Init.pausedBadge === "Paused" &&
        /Mar 20, 2027/.test(s25Init.pausedText || "") &&
        s25Init.pausedHasResume,
      JSON.stringify(s25Init)
    );

    // Touch targets and zero horizontal overflow on mobile 390x844
    const ov25 = await measureHorizontalOverflow(s25.page);
    check(
      "[mobile 390x844] subscription cards have zero horizontal overflow",
      !ov25.hasOverflow,
      JSON.stringify(ov25)
    );
    const tc25 = await inspectTouchControls(
      s25.page,
      [
        ".orders-sub-qty-btn",
        ".orders-sub-select",
        ".orders-sub-order-now-btn",
        ".orders-sub-skip-btn",
        ".orders-sub-pause-btn",
        ".orders-sub-resume-btn"
      ],
      { minHeight: 44, minWidth: 44 }
    );
    check(
      "[mobile 390x844] subscription stepper and action buttons meet 44px touch targets",
      tc25.ok,
      JSON.stringify(tc25.results)
    );

    // Quantity stepper increment 2 -> 3
    await s25.page.click(
      '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-qty-btn[data-qty="1"]'
    );
    await waitFor(
      s25.page,
      () =>
        document
          .querySelector('.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-qty-val')
          ?.textContent?.trim() === "3"
    );
    check(
      "quantity stepper posts { quantity: 3 } with Bearer token",
      s25.seen.subActions.some(
        (a) =>
          a.pathname === "/api/orders/subscriptions/sub_ui_active_1/quantity" &&
          a.auth === "Bearer v1.sub-session.sig" &&
          JSON.parse(a.body).quantity === 3
      ),
      JSON.stringify(s25.seen.subActions)
    );

    // Send now inline charge confirmation ($75.60 for qty 3 x $25.20)
    await s25.page.click(
      '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-order-now-btn'
    );
    const sendNowConfirm = await waitFor(s25.page, () => {
      const box = document.querySelector(
        '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-confirm'
      );
      return box && !box.hidden ? box.querySelector(".orders-sub-confirm-text")?.textContent : null;
    });
    check(
      "Send now opens inline confirmation with charge total ($75.60) before firing",
      /\$75\.60/.test(sendNowConfirm || "") &&
        !s25.seen.subActions.some((a) => a.pathname.endsWith("/order-now")),
      String(sendNowConfirm)
    );
    await s25.page.click('.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-confirm-btn');
    await waitFor(s25.page, () =>
      /Mar 1, 2027/.test(
        document.querySelector(
          '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-next-date'
        )?.textContent || ""
      )
    );
    check(
      "confirming Send now posts /order-now and updates next cycle date",
      s25.seen.subActions.some((a) => a.pathname.endsWith("/order-now")),
      JSON.stringify(s25.seen.subActions)
    );

    // Pause with inline duration selector (2 months) -> transitions active card to Paused card
    await s25.page.click('.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-pause-btn');
    await waitFor(
      s25.page,
      () =>
        !document.querySelector(
          '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-pause-field'
        )?.hidden
    );
    await s25.page.select(
      '.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-pause-months',
      "2"
    );
    await s25.page.click('.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-confirm-btn');
    await waitFor(
      s25.page,
      () =>
        document
          .querySelector('.orders-sub-card[data-sub-id="sub_ui_active_1"] .orders-sub-badge')
          ?.textContent?.trim() === "Paused"
    );
    const afterPause = await s25.page.evaluate(() => {
      const card = document.querySelector('.orders-sub-card[data-sub-id="sub_ui_active_1"]');
      return {
        badge: card?.querySelector(".orders-sub-badge")?.textContent?.trim(),
        hasResume: Boolean(card?.querySelector(".orders-sub-resume-btn")),
        meta: card?.querySelector(".orders-sub-meta")?.textContent?.trim()
      };
    });
    check(
      "Pause posts { months: 2 } and re-renders card as Paused with resume date and Resume button",
      afterPause.badge === "Paused" &&
        afterPause.hasResume &&
        /May 1, 2027/.test(afterPause.meta || "") &&
        s25.seen.subActions.some(
          (a) => a.pathname.endsWith("/pause") && JSON.parse(a.body).months === 2
        ),
      JSON.stringify(afterPause)
    );

    // Resume paused card -> transitions to Active card with controls
    await s25.page.click('.orders-sub-card[data-sub-id="sub_ui_paused_1"] .orders-sub-resume-btn');
    await waitFor(
      s25.page,
      () =>
        !document.querySelector(
          '.orders-sub-card[data-sub-id="sub_ui_paused_1"] .orders-sub-confirm'
        )?.hidden
    );
    await s25.page.click('.orders-sub-card[data-sub-id="sub_ui_paused_1"] .orders-sub-confirm-btn');
    await waitFor(
      s25.page,
      () =>
        document
          .querySelector('.orders-sub-card[data-sub-id="sub_ui_paused_1"] .orders-sub-badge')
          ?.textContent?.trim() === "Active"
    );
    const afterResume = await s25.page.evaluate(() => {
      const card = document.querySelector('.orders-sub-card[data-sub-id="sub_ui_paused_1"]');
      return {
        badge: card?.querySelector(".orders-sub-badge")?.textContent?.trim(),
        hasStepper: Boolean(card?.querySelector(".orders-sub-qty")),
        hasPause: Boolean(card?.querySelector(".orders-sub-pause-btn"))
      };
    });
    check(
      "Resume posts /resume and re-renders card as Active with controls",
      afterResume.badge === "Active" &&
        afterResume.hasStepper &&
        afterResume.hasPause &&
        s25.seen.subActions.some((a) => a.pathname.endsWith("/resume")),
      JSON.stringify(afterResume)
    );

    check(
      "orders.html sends zero analytics requests during subscription actions",
      s25.seen.analytics.length === 0,
      JSON.stringify(s25.seen.analytics)
    );
    check(
      "Scenario 25 has zero uncaught page errors",
      s25.pageErrors.length === 0,
      s25.pageErrors.join(" | ")
    );
    await s25.context.close();

    /* --------------------------------------------------------------- 26 */
    // Scenario 26: Pickup order card (scheduled market + 24h reminder notice) &
    // Manage pickup or cancel drawer (reschedule_pickup + convert_to_shipping)
    const currentPickupLabel = "Landrum Farmers Market — Saturday, May 9, 2099 (Landrum, SC)";
    const nextPickupLabel = "Tryon Market — Saturday, May 16, 2099 (Tryon, NC)";
    const PICKUP_EVENTS = {
      upcoming: [
        {
          id: "landrum-2099-05-09",
          name: "Landrum Farmers Market",
          date: "2099-05-09",
          dateLabel: "Saturday, May 9, 2099",
          location: "Landrum, SC",
          kind: "market",
          status: "upcoming"
        },
        {
          id: "tryon-2099-05-16",
          name: "Tryon Market",
          date: "2099-05-16",
          dateLabel: "Saturday, May 16, 2099",
          location: "Tryon, NC",
          kind: "market",
          status: "upcoming"
        }
      ]
    };
    const PICKUP_ORDERS = {
      orders: [
        {
          sessionId: "cs_test_pickup_a1b2c3d4",
          placedAt: 1798675200,
          amountTotalCents: 3800,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          delivery: "pickup",
          pickupMarket: currentPickupLabel,
          allowedChangeActions: ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
          changeRequestEligible: true,
          changeRequests: [],
          claims: [],
          items: [
            {
              name: "Cedar & Sage Soap",
              quantity: 2,
              unitCents: 1900,
              productId: "cedar-soap",
              kind: "product",
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_pickup_e5f6g7h8",
          placedAt: 1798675100,
          amountTotalCents: 2400,
          currency: "usd",
          status: "processing",
          trackingUrl: "",
          delivery: "pickup",
          pickupMarket: currentPickupLabel,
          allowedChangeActions: ["reschedule_pickup", "convert_to_shipping", "cancel_order"],
          changeRequestEligible: true,
          changeRequests: [],
          claims: [],
          items: [
            {
              name: "Pine Resin Salve",
              quantity: 1,
              unitCents: 2400,
              productId: "pine-salve",
              kind: "product",
              reorderable: true
            }
          ]
        }
      ],
      claims: [],
      claimToken: "v1.mock-pickup-token.sig"
    };
    let pickupReqCount = 0;
    const s26 = await pageWith(browser, base, {
      events: PICKUP_EVENTS,
      list: () => ({ status: 200, body: PICKUP_ORDERS }),
      changeRequest: ({ body }) => {
        pickupReqCount += 1;
        const parsed = JSON.parse(body || "{}");
        const ref = pickupReqCount === 1 ? "YL-CR-PICK-2501" : "YL-CR-PICK-2502";
        return {
          status: 201,
          body: {
            ok: true,
            reference: ref,
            emailed: true,
            changeRequest: {
              id: ref,
              sessionId: parsed.session_id,
              requestType: parsed.request_type,
              status: "pending",
              createdAt: 1798675300
            }
          }
        };
      }
    });
    await s26.page.goto(`${base}/orders.html?token=v1.pickup-s26.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(s26.page, () => document.querySelectorAll(".orders-card").length === 2);

    const pickupCardInfo = await s26.page.evaluate(() => {
      const card = document.querySelector(".orders-card:first-child");
      return {
        marketText: card?.querySelector(".yl-pickup-market")?.textContent?.trim() || "",
        reminderText: card?.querySelector(".yl-pickup-reminder")?.textContent?.trim() || "",
        btnText: card?.querySelector(".orders-change-btn")?.textContent?.trim() || ""
      };
    });
    check(
      "Scenario 26: pickup card renders scheduled market, 24h reminder notice, and Manage pickup or cancel button",
      pickupCardInfo.marketText.includes(currentPickupLabel) &&
        /24h reminder email scheduled/i.test(pickupCardInfo.reminderText) &&
        /Manage pickup or cancel/i.test(pickupCardInfo.btnText),
      JSON.stringify(pickupCardInfo)
    );

    await s26.page.click(".orders-card:first-child .orders-change-btn");
    await waitFor(s26.page, () => Boolean(document.getElementById("ordersChangeDialog")?.open));
    const drawerOpenInfo = await s26.page.evaluate(() => ({
      title: document.getElementById("ordersChangeTitle")?.textContent?.trim() || "",
      subtitle: document.getElementById("ordersChangeSubtitle")?.textContent?.trim() || "",
      selectedType: document.getElementById("ordersChangeType")?.value || "",
      pickupVisible: document.getElementById("ordersChangePickupFields")?.hidden === false,
      addrHidden: document.getElementById("ordersChangeAddressFields")?.hidden === true,
      reminderVisible:
        document.getElementById("ordersChangeWorkshopReminderNote")?.hidden === false,
      marketOpts: Array.from(document.querySelectorAll("#ordersChangePickupMarket option")).map(
        (o) => o.value
      )
    }));
    check(
      "Scenario 26: Manage pickup drawer defaults to reschedule_pickup, excludes current market, and shows 24h notice",
      /Manage pickup or cancel/i.test(drawerOpenInfo.title) &&
        drawerOpenInfo.subtitle.includes(currentPickupLabel) &&
        drawerOpenInfo.selectedType === "reschedule_pickup" &&
        drawerOpenInfo.pickupVisible &&
        drawerOpenInfo.addrHidden &&
        drawerOpenInfo.reminderVisible &&
        drawerOpenInfo.marketOpts.length === 1 &&
        drawerOpenInfo.marketOpts[0] === nextPickupLabel,
      JSON.stringify(drawerOpenInfo)
    );

    await s26.page.click("#ordersChangeSubmitBtn");
    await waitFor(s26.page, () => document.getElementById("ordersChangeSuccess")?.hidden === false);
    const reschedulePost = JSON.parse(s26.seen.changeRequests[0]?.body || "{}");
    const postRescheduleCard = await s26.page.evaluate(() => ({
      successText: document.getElementById("ordersChangeSuccess")?.textContent?.trim() || "",
      badgeText:
        document
          .querySelector(".orders-card:first-child .orders-change-badge")
          ?.textContent?.trim() || "",
      btnDisabled: Boolean(
        document.querySelector(".orders-card:first-child .orders-change-btn")?.disabled
      )
    }));
    check(
      "Scenario 26: reschedule_pickup posts target_pickup_market, shows YL-CR ref, and paints Move pickup badge",
      reschedulePost.request_type === "reschedule_pickup" &&
        reschedulePost.target_pickup_market === nextPickupLabel &&
        postRescheduleCard.successText.includes("YL-CR-PICK-2501") &&
        /Move pickup/i.test(postRescheduleCard.badgeText) &&
        postRescheduleCard.btnDisabled,
      JSON.stringify({ reschedulePost, postRescheduleCard })
    );

    await s26.page.click("#ordersChangeSuccess button");
    await s26.page.click(".orders-card:nth-child(2) .orders-change-btn");
    await waitFor(s26.page, () => Boolean(document.getElementById("ordersChangeDialog")?.open));
    await s26.page.select("#ordersChangeType", "convert_to_shipping");
    await s26.page.type("#ordersChangeAddrName", "Morgan Vale");
    await s26.page.type("#ordersChangeAddrLine1", "789 Oak Ridge Rd");
    await s26.page.type("#ordersChangeAddrCity", "Landrum");
    await s26.page.select("#ordersChangeAddrState", "SC");
    await s26.page.type("#ordersChangeAddrZip", "29356");
    await s26.page.click("#ordersChangeSubmitBtn");
    await waitFor(s26.page, () => document.getElementById("ordersChangeSuccess")?.hidden === false);
    const convertPost = JSON.parse(s26.seen.changeRequests[1]?.body || "{}");
    const postConvertBadge = await s26.page.evaluate(
      () =>
        document
          .querySelector(".orders-card:nth-child(2) .orders-change-badge")
          ?.textContent?.trim() || ""
    );
    check(
      "Scenario 26: convert_to_shipping posts US shipping_address and paints Switch to shipping badge",
      convertPost.request_type === "convert_to_shipping" &&
        convertPost.shipping_address?.line1 === "789 Oak Ridge Rd" &&
        convertPost.shipping_address?.postal_code === "29356" &&
        /Switch to shipping/i.test(postConvertBadge),
      JSON.stringify({ convertPost, postConvertBadge })
    );
    check(
      "Scenario 26 has zero uncaught page errors",
      s26.pageErrors.length === 0,
      s26.pageErrors.join(" | ")
    );
    await s26.context.close();

    /* --------------------------------------------------------------- 27 */
    // Scenario 27: Resolved & unresolved pickup venue/maps/calendar links on
    // magic-link Orders list + receipt lookup, closed-order calendar omission,
    // zero PII/tokens in hrefs, and mobile 44px touch targets without overflow.
    const s27Label =
      "The Black Lantern Bazaar — January 30, 2027 · Saturday, 11am–3pm (Rock Hill, SC)";
    const s27UnresolvedLabel = "Cancelled Autumn Pop-Up — October 31, 2099 (Landrum, SC)";
    const s27Events = {
      upcoming: [
        {
          id: "black-lantern-bazaar-2027-01-30",
          name: "The Black Lantern Bazaar",
          date: "2027-01-30",
          dateLabel: "January 30, 2027 · Saturday, 11am–3pm",
          venue: "The Pour Market",
          address: "378 Technology Center Way",
          location: "Rock Hill, SC",
          zip: "29730",
          note: "Oddities, occult, ritual goods & tarot."
        }
      ],
      past: []
    };
    const s27Orders = {
      orders: [
        {
          sessionId: "cs_test_pickup_resolved_a4f82c19",
          placedAt: 1798848000,
          amountTotalCents: 2400,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickupMarket: s27Label,
          items: [
            {
              name: "Cedar & Sage Tallow Balm (4 oz)",
              quantity: 1,
              unitCents: 2400,
              productId: plainProduct.id,
              kind: "product",
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_pickup_unresolved_11223344",
          placedAt: 1798847000,
          amountTotalCents: 1800,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickupMarket: s27UnresolvedLabel,
          items: [
            {
              name: "Backroad Soak",
              quantity: 1,
              unitCents: 1800,
              productId: plainProduct.id,
              kind: "product",
              reorderable: true
            }
          ]
        },
        {
          sessionId: "cs_test_pickup_pickedup_55667788",
          placedAt: 1798846000,
          amountTotalCents: 2400,
          currency: "usd",
          status: "fulfilled",
          delivery: "pickup",
          pickupMarket: s27Label,
          items: [{ name: "Cedar & Sage Tallow Balm (4 oz)", quantity: 1, unitCents: 2400 }]
        },
        {
          sessionId: "cs_test_pickup_refunded_9900aabb",
          placedAt: 1798845000,
          amountTotalCents: 2400,
          currency: "usd",
          status: "refunded",
          delivery: "pickup",
          pickupMarket: s27Label,
          items: [{ name: "Cedar & Sage Tallow Balm (4 oz)", quantity: 1, unitCents: 2400 }]
        },
        {
          sessionId: "cs_test_pickup_converted_ccddeeff",
          placedAt: 1798844000,
          amountTotalCents: 2400,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickupMarket: s27Label,
          changeRequests: [
            {
              id: "YL-CR-CONV-1",
              requestType: "convert_to_shipping",
              status: "pending"
            }
          ],
          items: [{ name: "Cedar & Sage Tallow Balm (4 oz)", quantity: 1, unitCents: 2400 }]
        }
      ],
      claims: [],
      claimToken: "v1.secret-claim-token-s27.sig"
    };
    const s27 = await pageWith(browser, base, {
      mobile: "iphone",
      events: s27Events,
      list: () => ({ status: 200, body: s27Orders })
    });
    await s27.page.goto(`${base}/orders.html?token=v1.secret-magic-token-s27.sig`, {
      waitUntil: "networkidle2"
    });
    await waitFor(s27.page, () => document.querySelectorAll(".orders-card").length === 5);

    const s27Audit = await s27.page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".orders-card"));
      const inspectCard = (card) => {
        const pickup = card?.querySelector(".yl-pickup-card");
        const links = Array.from(pickup?.querySelectorAll(".yl-pickup-action-link") || []).map(
          (a) => {
            const rect = a.getBoundingClientRect();
            return {
              text: a.textContent.trim(),
              href: a.getAttribute("href") || "",
              target: a.getAttribute("target") || "",
              rel: a.getAttribute("rel") || "",
              download: a.getAttribute("download") || "",
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            };
          }
        );
        return {
          market: pickup?.querySelector(".yl-pickup-value")?.textContent?.trim() || "",
          date: pickup?.querySelector(".yl-pickup-date")?.textContent?.trim() || "",
          venue: pickup?.querySelector(".yl-pickup-venue")?.textContent?.trim() || "",
          fallbackHref: pickup?.querySelector(".yl-pickup-fallback a")?.getAttribute("href") || "",
          hasReminder: Boolean(pickup?.querySelector(".yl-pickup-reminder")),
          hasCalendarRow: Boolean(pickup?.querySelector(".yl-pickup-calendar-row")),
          links
        };
      };
      return cards.map(inspectCard);
    });

    const resolvedCard = s27Audit[0];
    const gMapsLink = resolvedCard.links.find((l) => l.text === "Google Maps");
    const aMapsLink = resolvedCard.links.find((l) => l.text === "Apple Maps");
    const gCalLink = resolvedCard.links.find((l) => l.text === "Google Calendar");
    const icsLink = resolvedCard.links.find((l) => l.text === "Download .ics");
    const allResolvedHrefs = resolvedCard.links.map((l) => l.href).join("\n");
    check(
      "Scenario 27: resolved pickup card renders date/hours, venue address, Google/Apple Maps, Google Calendar, .ics download, and 24h reminder",
      resolvedCard.date === "January 30, 2027 · Saturday, 11am–3pm" &&
        resolvedCard.venue === "The Pour Market, 378 Technology Center Way, Rock Hill, SC 29730" &&
        Boolean(gMapsLink) &&
        gMapsLink.href.startsWith("https://www.google.com/maps/dir/?api=1&destination=") &&
        gMapsLink.target === "_blank" &&
        gMapsLink.rel === "noopener noreferrer" &&
        Boolean(aMapsLink) &&
        aMapsLink.href.startsWith("https://maps.apple.com/?daddr=") &&
        aMapsLink.target === "_blank" &&
        aMapsLink.rel === "noopener noreferrer" &&
        Boolean(gCalLink) &&
        gCalLink.href.startsWith("https://calendar.google.com/calendar/render?") &&
        gCalLink.target === "_blank" &&
        gCalLink.rel === "noopener noreferrer" &&
        Boolean(icsLink) &&
        icsLink.href.startsWith("data:text/calendar;charset=utf-8,") &&
        icsLink.download === "black-lantern-bazaar-2027-01-30.ics" &&
        resolvedCard.hasReminder,
      JSON.stringify(resolvedCard)
    );
    check(
      "Scenario 27: generated map and calendar hrefs contain zero customer PII, order IDs, or tokens",
      !/secret-magic-token|secret-claim-token|cs_test_pickup|@gmail\.com|@example\.com/i.test(
        allResolvedHrefs
      ),
      allResolvedHrefs
    );
    check(
      "Scenario 27: unresolved market falls back to raw market name, 24h reminder, and events.html link with no map/calendar links",
      s27Audit[1].market === s27UnresolvedLabel &&
        s27Audit[1].hasReminder &&
        s27Audit[1].fallbackHref === "events.html" &&
        s27Audit[1].links.length === 0,
      JSON.stringify(s27Audit[1])
    );
    check(
      "Scenario 27: picked-up, refunded, and convert_to_shipping orders omit calendar export links while keeping market label and venue",
      [s27Audit[2], s27Audit[3], s27Audit[4]].every(
        (c) =>
          c.market === s27Label &&
          c.venue.includes("378 Technology Center Way") &&
          !c.hasCalendarRow &&
          !c.hasReminder
      ),
      JSON.stringify(s27Audit.slice(2))
    );

    const s27Overflow = await measureHorizontalOverflow(s27.page);
    const s27TouchOk = resolvedCard.links.every((l) => l.height >= 44 && l.width >= 44);
    check(
      "Scenario 27: mobile Orders pickup action links meet 44px touch targets with zero horizontal overflow",
      s27TouchOk && s27Overflow.overflowPx === 0,
      JSON.stringify({ overflow: s27Overflow, links: resolvedCard.links })
    );
    check(
      "Scenario 27 (magic-link list) has zero uncaught page errors",
      s27.pageErrors.length === 0,
      s27.pageErrors.join(" | ")
    );
    await s27.context.close();

    // Scenario 27b: Single-order receipt lookup renders pickup card with venue, maps, and calendar
    const s27Lookup = await pageWith(browser, base, {
      mobile: "iphone",
      events: s27Events,
      orderStatus: () => ({
        status: 200,
        body: {
          found: true,
          sessionId: "cs_test_lookupPickup99887766",
          status: "complete",
          paymentStatus: "paid",
          delivery: "pickup",
          pickupMarket: "The Black Lantern Bazaar",
          amountTotalCents: 2400,
          currency: "usd",
          placedAt: 1798848000,
          items: [{ name: "Cedar & Sage Tallow Balm (4 oz)", quantity: 1 }],
          fulfillment: { status: "processing", trackingUrl: null, shippedAt: null }
        }
      })
    });
    await s27Lookup.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
    await s27Lookup.page.click("#ordersReceiptLookup summary");
    await s27Lookup.page.evaluate(() => {
      const det = document.getElementById("ordersReceiptLookup");
      if (det && !det.open) det.querySelector("summary")?.click();
    });
    await waitFor(
      s27Lookup.page,
      () => Boolean(document.getElementById("ordersReceiptLookup")?.open),
      6000
    );
    await s27Lookup.page.type("#orderQueryInput", "cs_test_lookupPickup99887766");
    await s27Lookup.page.type("#orderEmailInput", "shopper@example.com");
    await clickOrderLookupSubmit(s27Lookup.page, 6000);
    await s27Lookup.page.evaluate(() => {
      const res = document.querySelector(".order-status-result .yl-pickup-card");
      const form = document.getElementById("orderStatusPageForm");
      const btn = document.getElementById("orderLookupSubmitBtn");
      if (!res && btn && !btn.disabled && form) {
        if (typeof form.requestSubmit === "function") form.requestSubmit(btn);
        else btn.click();
      }
    });
    await waitFor(
      s27Lookup.page,
      () => Boolean(document.querySelector(".order-status-result .yl-pickup-card")),
      10000
    );
    const lookupPickupInfo = await s27Lookup.page.evaluate(() => {
      const pickup = document.querySelector(".order-status-result .yl-pickup-card");
      const links = Array.from(pickup?.querySelectorAll(".yl-pickup-action-link") || []).map(
        (a) => ({
          text: a.textContent.trim(),
          href: a.getAttribute("href") || "",
          download: a.getAttribute("download") || "",
          height: Math.round(a.getBoundingClientRect().height)
        })
      );
      return {
        market: pickup?.querySelector(".yl-pickup-value")?.textContent?.trim() || "",
        date: pickup?.querySelector(".yl-pickup-date")?.textContent?.trim() || "",
        venue: pickup?.querySelector(".yl-pickup-venue")?.textContent?.trim() || "",
        hasReminder: Boolean(pickup?.querySelector(".yl-pickup-reminder")),
        links
      };
    });
    const lookupOverflow = await measureHorizontalOverflow(s27Lookup.page);
    const lookupHrefs = lookupPickupInfo.links.map((l) => l.href).join("\n");
    check(
      "Scenario 27b: receipt lookup renders resolved pickup card with venue, hours, maps, calendar, 44px touch targets, and zero PII/overflow",
      lookupPickupInfo.market === "The Black Lantern Bazaar" &&
        lookupPickupInfo.date === "January 30, 2027 · Saturday, 11am–3pm" &&
        lookupPickupInfo.venue ===
          "The Pour Market, 378 Technology Center Way, Rock Hill, SC 29730" &&
        lookupPickupInfo.links.length === 4 &&
        lookupPickupInfo.links.every((l) => l.height >= 44) &&
        lookupPickupInfo.hasReminder &&
        !/shopper@example\.com|cs_test_lookup_pickup/i.test(lookupHrefs) &&
        lookupOverflow.overflowPx === 0,
      JSON.stringify({ lookupPickupInfo, lookupOverflow })
    );
    check(
      "Scenario 27b (receipt lookup) has zero uncaught page errors",
      s27Lookup.pageErrors.length === 0,
      s27Lookup.pageErrors.join(" | ")
    );
    await s27Lookup.context.close();

    /* --------------------------------------------------------------- 28 */
    {
      console.log(
        "\nScenario 28: inline variant swap, cancel-save bar, and Update payment method button"
      );
      const s28 = await pageWith(browser, base, {
        mobile: "iphone",
        list: {
          status: 200,
          body: {
            ...ORDERS,
            sessionToken: "v1.sub-swap-session.sig"
          }
        },
        subscriptions: {
          status: 200,
          body: {
            ok: true,
            canOpenBillingPortal: true,
            subscriptions: [
              {
                subscriptionId: "sub_swap_1",
                productId: "frankincense-salve",
                productName: "Y'all Heal Now Miracle Frankincense Salve",
                variantLabel: "2 oz",
                quantity: 1,
                intervalKey: "every-30-days",
                unitAmountCents: 1800,
                status: "active",
                currentPeriodEnd: Date.UTC(2027, 1, 14, 12, 0, 0)
              },
              {
                subscriptionId: "sub_swap_2",
                productId: "shimmer-oil",
                productName: "Shimmer Body Oil",
                variantLabel: "Seduction",
                quantity: 1,
                intervalKey: "every-30-days",
                unitAmountCents: 1710,
                status: "active",
                currentPeriodEnd: Date.UTC(2027, 1, 20, 12, 0, 0)
              }
            ]
          }
        },
        billingPortal: {
          status: 500,
          body: { error: "Portal preview intercepted" }
        },
        subscriptionAction: ({ pathname, body }) => {
          const parsed = JSON.parse(body || "{}");
          if (pathname.endsWith("/swap")) {
            return {
              status: 200,
              body: {
                ok: true,
                subscription: {
                  subscriptionId: "sub_swap_1",
                  variantLabel: parsed.variantLabel,
                  unitAmountCents: 1260
                }
              }
            };
          }
          if (pathname.endsWith("/skip")) {
            return {
              status: 200,
              body: {
                ok: true,
                subscription: {
                  subscriptionId: "sub_swap_2",
                  currentPeriodEnd: Date.UTC(2027, 2, 20, 12, 0, 0)
                }
              }
            };
          }
          if (pathname.endsWith("/pause")) {
            return {
              status: 200,
              body: {
                ok: true,
                subscription: {
                  subscriptionId: "sub_swap_2",
                  status: "paused",
                  currentPeriodEnd: Date.UTC(2027, 3, 20, 12, 0, 0)
                }
              }
            };
          }
          return { status: 200, body: { ok: true, subscription: {} } };
        }
      });
      await s28.page.goto(`${base}/orders.html?token=v1.swap.sig`, { waitUntil: "networkidle2" });
      await waitFor(
        s28.page,
        () =>
          document.querySelectorAll(".orders-sub-card").length === 2 &&
          Boolean(document.querySelector(".orders-sub-variant-select")) &&
          Boolean(document.querySelector(".orders-sub-cancel-plan-btn"))
      );

      const s27Init = await s28.page.evaluate(() => {
        const c1 = document.querySelector('.orders-sub-card[data-sub-id="sub_swap_1"]');
        const c2 = document.querySelector('.orders-sub-card[data-sub-id="sub_swap_2"]');
        return {
          c1Opts: Array.from(c1?.querySelectorAll(".orders-sub-variant-select option") || []).map(
            (o) => ({ value: o.value, text: o.textContent.trim(), disabled: o.disabled })
          ),
          c2Opts: Array.from(c2?.querySelectorAll(".orders-sub-variant-select option") || []).map(
            (o) => o.value
          ),
          hasCancelPlan1: Boolean(c1?.querySelector(".orders-sub-cancel-plan-btn")),
          footerBtnText: document.querySelector("#ordersBillingPortalBtn")?.textContent?.trim()
        };
      });
      check(
        "Scenario 28: multi-variant cards render Scent or size dropdown, Cancel plan button, and Update payment method footer",
        s27Init.c1Opts.length === 2 &&
          s27Init.c1Opts.some((o) => o.value === "1 oz" && /\$12\.60/.test(o.text)) &&
          s27Init.c2Opts.length === 3 &&
          s27Init.hasCancelPlan1 &&
          s27Init.footerBtnText === "Update payment method",
        JSON.stringify(s27Init)
      );

      // Selecting 1 oz opens inline swap confirmation previewing $12.60; Keep current reverts without firing /swap
      await s28.page.select(
        '.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-variant-select',
        "1 oz"
      );
      const swapPreview = await waitFor(s28.page, () => {
        const box = document.querySelector(
          '.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-confirm'
        );
        return box && !box.hidden
          ? box.querySelector(".orders-sub-confirm-text")?.textContent
          : null;
      });
      check(
        "Scenario 28: selecting a different variant previews discounted recurring price ($12.60) before firing /swap",
        /1 oz/.test(swapPreview || "") &&
          /\$12\.60/.test(swapPreview || "") &&
          !s28.seen.subActions.some((a) => a.pathname.endsWith("/swap")),
        String(swapPreview)
      );
      await s28.page.click('.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-cancel-btn');
      const revertedVal = await s28.page.$eval(
        '.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-variant-select',
        (el) => el.value
      );
      check(
        "Scenario 28: canceling variant swap reverts dropdown to previous value",
        revertedVal === "2 oz",
        revertedVal
      );

      // Confirming variant swap posts /swap and updates card title and price
      await s28.page.select(
        '.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-variant-select',
        "1 oz"
      );
      await waitFor(
        s28.page,
        () =>
          !document.querySelector('.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-confirm')
            ?.hidden
      );
      await s28.page.click('.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-confirm-btn');
      await waitFor(s28.page, () =>
        /\(1 oz\)/.test(
          document.querySelector('.orders-sub-card[data-sub-id="sub_swap_1"] .orders-sub-name')
            ?.textContent || ""
        )
      );
      const afterSwap = await s28.page.evaluate(() => {
        const c = document.querySelector('.orders-sub-card[data-sub-id="sub_swap_1"]');
        return {
          name: c?.querySelector(".orders-sub-name")?.textContent?.trim(),
          meta: c?.querySelector(".orders-sub-meta")?.textContent?.trim(),
          fb: c?.querySelector(".orders-sub-feedback")?.textContent?.trim()
        };
      });
      check(
        "Scenario 28: confirming variant swap posts /swap and updates card title, unit price, and feedback",
        s28.seen.subActions.some(
          (a) =>
            a.pathname === "/api/orders/subscriptions/sub_swap_1/swap" &&
            JSON.parse(a.body).variantLabel === "1 oz"
        ) &&
          /\(1 oz\)/.test(afterSwap.name || "") &&
          /\$12\.60 each/.test(afterSwap.meta || "") &&
          /1 oz/.test(afterSwap.fb || ""),
        JSON.stringify(afterSwap)
      );

      // Clicking Cancel plan opens inline cancel-save bar with skip, pause 1 month, switch scent/size, continue to cancel, keep plan
      await s28.page.click(
        '.orders-sub-card[data-sub-id="sub_swap_2"] .orders-sub-cancel-plan-btn'
      );
      await waitFor(
        s28.page,
        () =>
          !document.querySelector(
            '.orders-sub-card[data-sub-id="sub_swap_2"] .orders-sub-save-actions'
          )?.hidden
      );
      const saveBarInfo = await s28.page.evaluate(() => {
        const c = document.querySelector('.orders-sub-card[data-sub-id="sub_swap_2"]');
        return {
          hasSkip: Boolean(c?.querySelector(".orders-sub-save-skip-btn")),
          hasPause: Boolean(c?.querySelector(".orders-sub-save-pause-btn")),
          hasSwap: Boolean(c?.querySelector(".orders-sub-save-swap-btn")),
          hasPortal: Boolean(c?.querySelector(".orders-sub-save-portal-btn")),
          hasKeep: Boolean(c?.querySelector(".orders-sub-save-keep-btn"))
        };
      });
      check(
        "Scenario 28: Cancel plan opens inline save bar with skip, pause 1 month, switch scent or size, continue to cancel, and keep plan",
        saveBarInfo.hasSkip &&
          saveBarInfo.hasPause &&
          saveBarInfo.hasSwap &&
          saveBarInfo.hasPortal &&
          saveBarInfo.hasKeep,
        JSON.stringify(saveBarInfo)
      );

      // Mobile 390x844 overflow & 44px touch targets with save bar open
      const ov27 = await measureHorizontalOverflow(s28.page);
      check(
        "[mobile 390x844] subscription cards with variant select and cancel-save bar have zero horizontal overflow",
        !ov27.hasOverflow,
        JSON.stringify(ov27)
      );
      const tc27 = await inspectTouchControls(
        s28.page,
        [
          ".orders-sub-variant-select",
          ".orders-sub-cancel-plan-btn",
          ".orders-sub-save-skip-btn",
          ".orders-sub-save-pause-btn",
          ".orders-sub-save-swap-btn",
          ".orders-sub-save-portal-btn",
          ".orders-sub-save-keep-btn",
          "#ordersBillingPortalBtn"
        ],
        { minHeight: 44, minWidth: 44 }
      );
      check(
        "[mobile 390x844] variant select, cancel-save controls, and footer button meet 44px touch targets",
        tc27.ok,
        JSON.stringify(tc27.results)
      );

      // One-click Skip next shipment from save bar
      await s28.page.click('.orders-sub-card[data-sub-id="sub_swap_2"] .orders-sub-save-skip-btn');
      await waitFor(s28.page, () =>
        /Mar 20, 2027/.test(
          document.querySelector('.orders-sub-card[data-sub-id="sub_swap_2"] .orders-sub-next-date')
            ?.textContent || ""
        )
      );
      check(
        "Scenario 28: one-click Skip next shipment from save bar posts /skip and updates next date",
        s28.seen.subActions.some((a) => a.pathname === "/api/orders/subscriptions/sub_swap_2/skip"),
        JSON.stringify(s28.seen.subActions)
      );

      // Clicking Update payment method in footer posts /api/orders/billing-portal directly without opening save bar
      await s28.page.click("#ordersBillingPortalBtn");
      await waitFor(s28.page, () =>
        /Portal preview intercepted/.test(
          document.querySelector("#ordersSubStatus")?.textContent || ""
        )
      );
      check(
        "Scenario 28: Update payment method button posts /api/orders/billing-portal directly",
        s28.seen.subActions.some((a) => a.pathname === "/api/orders/billing-portal"),
        JSON.stringify(s28.seen.subActions)
      );

      check(
        "Scenario 28 has zero uncaught page errors",
        s28.pageErrors.length === 0,
        s28.pageErrors.join(" | ")
      );
      await s28.context.close();
    }

    /* --------------------------------------------------------------- 29 */
    {
      console.log("\nScenario 29: lazy-loaded multi-item review drawer & 401 expired session");
      const boxProducts = catalog.products
        .filter((p) => p && p.category !== "gift-cards" && p.category !== "workshops")
        .slice(0, 5);
      const boxOrder = {
        sessionId: "cs_test_box_drawer_A1B2C3D4",
        placedAt: 1735000000,
        currency: "usd",
        amountTotalCents: 6500,
        status: "delivered",
        delivery: "shipping",
        trackingUrl: "",
        shippedAt: 1735086400,
        reviewedProductIds: [boxProducts[0].id],
        items: [
          {
            productId: "pick-and-mix",
            name: "Pick & Mix 5-Item Box",
            quantity: 1,
            unitCents: 6500,
            reorderable: false,
            boxProductIds: boxProducts.map((p) => p.id)
          }
        ],
        claims: [],
        changeRequests: [],
        giftCardDeliveries: [],
        allowedChangeActions: [],
        changeRequestEligible: false
      };
      let rejectNextReview401 = false;
      const s29 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: {
            orders: [boxOrder],
            totalCount: 1,
            totalAllCount: 1,
            hasMore: false,
            nextOffset: null,
            statusCounts: { all: 1, processing: 0, shipped: 0, delivered: 1, cancelled: 0 },
            claims: [],
            changeRequests: [],
            claimToken: "v1.mock-claim.sig",
            sessionToken: "v1.mock-orders-review-session.sig"
          }
        },
        review: () => {
          if (rejectNextReview401) {
            return {
              status: 401,
              body: {
                ok: false,
                sent: false,
                error: "Your order session has expired. Request a fresh sign-in link."
              }
            };
          }
          return { status: 200, body: { ok: true, sent: true, d1Verified: true } };
        }
      });
      await s29.page.setViewport({ width: 1280, height: 860 });
      await s29.page.setBypassServiceWorker(true);
      const s27Assets = [];
      s29.page.on("request", (req) => {
        const u = req.url();
        if (u.includes("orders-review-drawer") || u.includes("orders-panels.css")) {
          s27Assets.push(u);
        }
      });
      await s29.page.goto(`${base}/orders.html?token=v1.s29.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s29.page, () => document.querySelectorAll(".orders-card").length === 1);
      const s27BeforeClick = await s29.page.evaluate(() => ({
        hasReviewBtn: Boolean(document.querySelector(".orders-review-btn")),
        reviewedBadges: document.querySelectorAll(".orders-item-reviewed-badge").length,
        reviewLinks: document.querySelectorAll(".orders-item-review-link").length,
        drawerLoaded: Boolean(window.YL_ORDERS_REVIEW_DRAWER)
      }));
      check(
        "Scenario 29: initial load defers review drawer JS/CSS and renders Review items + Reviewed badge",
        s27BeforeClick.hasReviewBtn &&
          s27BeforeClick.reviewedBadges === 1 &&
          s27BeforeClick.reviewLinks === 4 &&
          !s27BeforeClick.drawerLoaded &&
          s27Assets.length === 0,
        JSON.stringify({ s27BeforeClick, s27Assets })
      );

      await s29.page.click(".orders-review-btn");
      await waitFor(s29.page, () => Boolean(document.getElementById("ordersReviewDialog")?.open));
      check(
        "Scenario 29: clicking Review items lazy-loads orders-review-drawer.js and orders-panels.css",
        s27Assets.some((u) => u.includes("orders-review-drawer.js")) &&
          s27Assets.some((u) => u.includes("orders-panels.css")),
        JSON.stringify(s27Assets)
      );

      await s29.page.type("#ordersReviewDisplayName", "Morgan R.");
      // Submit remaining 4 items in one session without Turnstile prompts
      for (let idx = 1; idx < boxProducts.length; idx++) {
        await waitFor(s29.page, () =>
          Boolean(document.querySelector(".orders-review-star[data-star='5']"))
        );
        await s29.page.click(".orders-review-star[data-star='5']");
        await s29.page.type(
          "#ordersReviewTextarea",
          `Loved ${boxProducts[idx].name} — rich texture and clean scent.`
        );
        if (idx === 1) {
          await s29.page.click('.orders-review-pill[data-scent-feel="Subtle"]');
        }
        await s29.page.click("#ordersReviewSubmitBtn");
        await s29.page.waitForFunction(
          (expectedCount) =>
            document.querySelectorAll(".orders-item-reviewed-badge").length === expectedCount,
          { timeout: 4000 },
          idx + 1
        );
      }

      const s27AfterAll = await s29.page.evaluate(() => ({
        reviewedBadges: document.querySelectorAll(".orders-item-reviewed-badge").length,
        remainingLinks: document.querySelectorAll(".orders-item-review-link").length,
        doneHeading:
          document.querySelector(".orders-review-already-done h3")?.textContent?.trim() || "",
        ftcNote: document.querySelector(".orders-review-ftc-note")?.textContent?.trim() || ""
      }));
      check(
        "Scenario 29: submitting remaining 4 items sends Bearer session token and marks all 5 Reviewed",
        s29.seen.reviews.length === 4 &&
          s29.seen.reviews.every((r) => r.auth === "Bearer v1.mock-orders-review-session.sig") &&
          s27AfterAll.reviewedBadges === 5 &&
          s27AfterAll.remainingLinks === 0 &&
          s27AfterAll.doneHeading === "All items reviewed",
        JSON.stringify({ seenCount: s29.seen.reviews.length, s27AfterAll })
      );

      // Close drawer with Escape
      await s29.page.keyboard.press("Escape");
      await waitFor(s29.page, () => !document.getElementById("ordersReviewDialog")?.open);

      // Expired session (401) preserves typed text and displays clear sign-in message
      const s29Exp = await pageWith(browser, base, {
        list: {
          status: 200,
          body: {
            orders: [{ ...boxOrder, reviewedProductIds: [] }],
            totalCount: 1,
            totalAllCount: 1,
            hasMore: false,
            nextOffset: null,
            statusCounts: { all: 1, processing: 0, shipped: 0, delivered: 1, cancelled: 0 },
            claims: [],
            changeRequests: [],
            claimToken: "v1.mock-claim.sig",
            sessionToken: "v1.expired-orders-session.sig"
          }
        },
        review: () => ({
          status: 401,
          body: { ok: false, sent: false, error: "Expired" }
        })
      });
      await s29Exp.page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
      await s29Exp.page.goto(`${base}/orders.html?token=v1.s27exp.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s29Exp.page, () => Boolean(document.querySelector(".orders-item-review-link")));
      await s29Exp.page.click(".orders-item-review-link");
      await waitFor(s29Exp.page, () =>
        Boolean(document.getElementById("ordersReviewDialog")?.open)
      );
      await waitFor(s29Exp.page, () => {
        const addBtn = document.querySelector(".orders-review-photo-add");
        return Boolean(addBtn && Math.round(addBtn.getBoundingClientRect().width) === 64);
      });

      // Mobile photo tray: upload 2 photos at 390px and verify 44x44px remove targets & non-overlap
      const mobilePhotoCheck = await s29Exp.page.evaluate(() => {
        const input = document.getElementById("ordersReviewPhotos");
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(1024)], "bottle-1.jpg", { type: "image/jpeg" }));
        dt.items.add(new File([new Uint8Array(1024)], "bottle-2.png", { type: "image/png" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));

        const rectObj = (el) => {
          const r = el.getBoundingClientRect();
          return {
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            left: r.left,
            width: Math.round(r.width),
            height: Math.round(r.height)
          };
        };
        const overlaps = (a, b) =>
          !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);

        const thumbs = [...document.querySelectorAll(".orders-review-photo-thumb")].map(rectObj);
        const removes = [...document.querySelectorAll(".orders-review-photo-remove")].map(
          (btn) => ({
            rect: rectObj(btn),
            ariaLabel: btn.getAttribute("aria-label") || "",
            glyphHidden:
              btn
                .querySelector(".orders-review-photo-remove-glyph")
                ?.getAttribute("aria-hidden") === "true"
          })
        );
        const addEl = document.querySelector(".orders-review-photo-add");
        const addRect = addEl ? rectObj(addEl) : null;
        return {
          thumbs,
          removes,
          addRect,
          removeOverlap: removes.length === 2 ? overlaps(removes[0].rect, removes[1].rect) : false,
          removeAddOverlap: Boolean(addRect && removes.some((rm) => overlaps(rm.rect, addRect))),
          countText: document.querySelector(".orders-review-photo-count")?.textContent?.trim() || ""
        };
      });
      check(
        "Scenario 29: mobile photo remove buttons measure >=44x44px, wrap aria-hidden glyph, and do not overlap",
        mobilePhotoCheck.thumbs.length === 2 &&
          mobilePhotoCheck.thumbs.every((t) => t.width === 64 && t.height === 64) &&
          mobilePhotoCheck.addRect?.width === 64 &&
          mobilePhotoCheck.addRect?.height === 64 &&
          mobilePhotoCheck.removes.length === 2 &&
          mobilePhotoCheck.removes.every(
            (rm) => rm.rect.width >= 44 && rm.rect.height >= 44 && rm.glyphHidden && rm.ariaLabel
          ) &&
          !mobilePhotoCheck.removeOverlap &&
          !mobilePhotoCheck.removeAddOverlap &&
          mobilePhotoCheck.countText === "2 of 3 uploaded",
        JSON.stringify(mobilePhotoCheck)
      );

      // Verify 3 thumbnails fit cleanly at 320px width with zero horizontal overflow, then remove them
      await s29Exp.page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true });
      const narrowCheck = await s29Exp.page.evaluate(() => {
        const input = document.getElementById("ordersReviewPhotos");
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(1024)], "bottle-3.webp", { type: "image/webp" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        const dialog = document.getElementById("ordersReviewDialog");
        const tray = dialog?.querySelector(".orders-review-photo-tray");
        const trayRect = tray ? tray.getBoundingClientRect() : null;
        const thumbs = [...document.querySelectorAll(".orders-review-photo-thumb")].map((el) => {
          const r = el.getBoundingClientRect();
          return { right: r.right, width: Math.round(r.width), height: Math.round(r.height) };
        });
        const removes = [...document.querySelectorAll(".orders-review-photo-remove")].map((b) => {
          const r = b.getBoundingClientRect();
          return { width: Math.round(r.width), height: Math.round(r.height) };
        });
        return {
          thumbCount: thumbs.length,
          thumbsFitTray: Boolean(
            trayRect &&
            thumbs.every((t) => t.width === 64 && t.height === 64 && t.right <= trayRect.right + 1)
          ),
          removes,
          trayOverflow: tray ? tray.scrollWidth > tray.clientWidth + 1 : true,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      });
      check(
        "Scenario 29: three 64x64px thumbnails fit cleanly at 320px with >=44x44px remove targets and zero overflow",
        narrowCheck.thumbCount === 3 &&
          narrowCheck.thumbsFitTray &&
          narrowCheck.removes.every((r) => r.width >= 44 && r.height >= 44) &&
          !narrowCheck.trayOverflow &&
          !narrowCheck.docOverflow,
        JSON.stringify(narrowCheck)
      );

      await s29Exp.page.click(".orders-review-photo-remove");
      const afterRemove = await s29Exp.page.evaluate(() => ({
        thumbCount: document.querySelectorAll(".orders-review-photo-thumb").length,
        countText: document.querySelector(".orders-review-photo-count")?.textContent?.trim() || "",
        focusedClass: document.activeElement?.className || ""
      }));
      check(
        "Scenario 29: clicking photo remove button removes thumbnail, updates counter, and preserves focus",
        afterRemove.thumbCount === 2 &&
          afterRemove.countText === "2 of 3 uploaded" &&
          afterRemove.focusedClass.includes("orders-review-photo-remove"),
        JSON.stringify(afterRemove)
      );

      // Clear remaining test photos before 401 submission check
      await s29Exp.page.click(".orders-review-photo-remove");
      await s29Exp.page.click(".orders-review-photo-remove");
      await s29Exp.page.type("#ordersReviewDisplayName", "Morgan R.");
      await s29Exp.page.click(".orders-review-star[data-star='4']");
      const preservedText = "My carefully written review that must not be lost on 401.";
      await s29Exp.page.type("#ordersReviewTextarea", preservedText);
      await s29Exp.page.click("#ordersReviewSubmitBtn");
      await waitFor(
        s29Exp.page,
        () => document.getElementById("ordersReviewError")?.hidden === false
      );
      const expState = await s29Exp.page.evaluate(() => ({
        errorText: document.getElementById("ordersReviewError")?.textContent?.trim() || "",
        textareaValue: document.getElementById("ordersReviewTextarea")?.value || ""
      }));
      check(
        "Scenario 29: HTTP 401 shows expired-session alert and preserves typed review text",
        /fresh sign-in link/i.test(expState.errorText) && expState.textareaValue === preservedText,
        JSON.stringify(expState)
      );
      check(
        "Scenario 29 has zero uncaught page errors",
        s29.pageErrors.length === 0 && s29Exp.pageErrors.length === 0,
        [...s29.pageErrors, ...s29Exp.pageErrors].join(" | ")
      );
      await s29.context.close();
      await s29Exp.context.close();
    }

    // ------------------------------------------------------------------
    // Scenario 30: Gift cards received panel, live balances, Used status,
    // pending hold note, and expandable redemption history disclosures
    // ------------------------------------------------------------------
    {
      const s30 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: {
            orders: [
              {
                sessionId: "cs_gc_live_order_1",
                placedAt: 1795737600,
                amountTotalCents: 2500,
                currency: "usd",
                status: "fulfilled",
                delivery: "digital",
                items: [
                  {
                    name: "Digital Gift Card ($25.00)",
                    quantity: 1,
                    unitCents: 2500,
                    productId: "gift-card",
                    variant: "Preset $25",
                    kind: "gift-card",
                    reorderable: false
                  }
                ],
                giftCardDeliveries: [
                  {
                    sessionId: "cs_gc_live_order_1",
                    unitKey: "0-0",
                    amountCents: 2500,
                    recipientEmail: "sam@example.com",
                    status: "sent",
                    sentAt: 1795737600,
                    resendCount: 0,
                    maxResends: 5,
                    canAct: true,
                    blockedReason: null,
                    requiresConfirmation: false,
                    balanceCents: 0,
                    pendingCents: 0,
                    spentCents: 2500,
                    cardStatus: "used",
                    history: [
                      { kind: "commit", at: 1796256000, deltaCents: -2500, balanceAfterCents: 0 },
                      { kind: "issue", at: 1795737600, deltaCents: 2500, balanceAfterCents: 2500 }
                    ]
                  }
                ]
              }
            ],
            receivedGiftCards: [
              {
                amountCents: 5000,
                senderName: "Jordan M.",
                status: "sent",
                sentAt: 1796083200,
                balanceCents: 3250,
                pendingCents: 500,
                spentCents: 1750,
                cardStatus: "active",
                history: [
                  {
                    kind: "commit",
                    at: 1797206400,
                    deltaCents: -1750,
                    balanceAfterCents: 3250,
                    orderRef: "B7E49210"
                  },
                  { kind: "issue", at: 1796083200, deltaCents: 5000, balanceAfterCents: 5000 }
                ]
              },
              {
                amountCents: 2500,
                senderName: "Alex R.",
                status: "sent",
                sentAt: 1795000000,
                balanceCents: 0,
                pendingCents: 0,
                spentCents: 2500,
                cardStatus: "used",
                history: [
                  {
                    kind: "commit",
                    at: 1795500000,
                    deltaCents: -2500,
                    balanceAfterCents: 0,
                    orderRef: "A1C2D3E4"
                  },
                  { kind: "issue", at: 1795000000, deltaCents: 2500, balanceAfterCents: 2500 }
                ]
              }
            ],
            totalCount: 1,
            totalAllCount: 1,
            hasMore: false,
            nextOffset: null,
            statusCounts: { all: 1, processing: 0, shipped: 0, delivered: 1, cancelled: 0 },
            claims: [],
            changeRequests: [],
            claimToken: "v1.mock-claim-s30.sig",
            sessionToken: "v1.mock-session-s30.sig"
          }
        }
      });

      await s30.page.goto(`${base}/orders.html?token=v1.s30.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(
        s30.page,
        () =>
          Boolean(document.querySelector(".orders-received-gc")) &&
          Boolean(document.querySelector(".orders-gift-card-row .orders-gift-balance"))
      );

      const s30Initial = await s30.page.evaluate(() => {
        const panel = document.querySelector(".orders-received-gc");
        const heading = panel?.querySelector("h2")?.textContent?.trim() || "";
        const rows = Array.from(panel?.querySelectorAll(".orders-received-gc-row") || []).map(
          (r) => ({
            balance: r.querySelector(".orders-received-gc-balance")?.textContent?.trim() || "",
            state: r.querySelector(".orders-gift-state")?.textContent?.trim() || "",
            sub: r.querySelector(".orders-received-gc-sub")?.textContent?.trim() || "",
            pending: r.querySelector(".orders-gift-pending")?.textContent?.trim() || "",
            histHidden: r.querySelector(".orders-gift-history")?.hidden
          })
        );
        const buyerRow = document.querySelector(".orders-gift-card-row");
        return {
          heading,
          rows,
          buyerBalance: buyerRow?.querySelector(".orders-gift-balance")?.textContent?.trim() || "",
          buyerState: buyerRow?.querySelector(".orders-gift-state")?.textContent?.trim() || "",
          hasResendBtn: Boolean(buyerRow?.querySelector(".orders-gift-resend-btn")),
          buyerHistHidden: buyerRow?.querySelector(".orders-gift-history")?.hidden
        };
      });

      check(
        "Scenario 30: Gift cards received panel renders above order history with active, pending hold, and depleted cards",
        s30Initial.heading === "Gift cards received" &&
          s30Initial.rows.length === 2 &&
          s30Initial.rows[0].balance === "$32.50 remaining" &&
          s30Initial.rows[0].state === "Active" &&
          /\$50 original.*From Jordan M\./.test(s30Initial.rows[0].sub) &&
          s30Initial.rows[0].pending === "$5 pending at checkout" &&
          s30Initial.rows[1].balance === "$0 remaining" &&
          s30Initial.rows[1].state === "Used" &&
          s30Initial.rows[0].histHidden === true,
        JSON.stringify(s30Initial)
      );
      check(
        "Scenario 30: Buyer order card shows inline live balance, Used badge, and intact Resend control",
        s30Initial.buyerBalance === "$0 remaining of $25" &&
          s30Initial.buyerState === "Used" &&
          s30Initial.hasResendBtn &&
          s30Initial.buyerHistHidden === true,
        JSON.stringify(s30Initial)
      );

      // Expand received history & buyer history
      await s30.page.click(".orders-received-gc-row .orders-gift-history-btn");
      await s30.page.click(".orders-gift-card-row .orders-gift-history-btn");

      const s30Expanded = await s30.page.evaluate(() => {
        const recvBtn = document.querySelector(".orders-received-gc-row .orders-gift-history-btn");
        const recvHist = document.querySelector(".orders-received-gc-row .orders-gift-history");
        const buyerBtn = document.querySelector(".orders-gift-card-row .orders-gift-history-btn");
        const buyerHist = document.querySelector(".orders-gift-card-row .orders-gift-history");
        return {
          recvExpanded: recvBtn?.getAttribute("aria-expanded"),
          recvLabel: recvBtn?.textContent?.trim(),
          recvText: recvHist?.textContent?.trim() || "",
          recvHidden: recvHist?.hidden,
          buyerExpanded: buyerBtn?.getAttribute("aria-expanded"),
          buyerText: buyerHist?.textContent?.trim() || "",
          buyerHidden: buyerHist?.hidden
        };
      });

      check(
        "Scenario 30: Clicking View history expands dated redemption entries with amounts and post-transaction balances",
        s30Expanded.recvExpanded === "true" &&
          s30Expanded.recvLabel === "Hide history" &&
          s30Expanded.recvHidden === false &&
          /Redeemed on order #B7E49210/.test(s30Expanded.recvText) &&
          /-\$17\.50/.test(s30Expanded.recvText) &&
          /Balance \$32\.50/.test(s30Expanded.recvText) &&
          /Gift card issued/.test(s30Expanded.recvText) &&
          s30Expanded.buyerExpanded === "true" &&
          s30Expanded.buyerHidden === false &&
          /Redeemed by recipient/.test(s30Expanded.buyerText) &&
          /Balance \$0(?:\.00)?/.test(s30Expanded.buyerText),
        JSON.stringify(s30Expanded)
      );

      check(
        "Scenario 30 has zero uncaught page errors",
        s30.pageErrors.length === 0,
        s30.pageErrors.join(" | ")
      );
      await s30.context.close();
    }

    /* ------------------------------------------------------------ 31: subscription one-time add-ons */
    {
      console.log(
        "\nScenario 31: subscription one-time add-ons picker, allergen profile filter & remove"
      );
      let currentAddons = [];
      const s31Sub = {
        subscriptionId: "sub_addon_ui_1",
        status: "active",
        productId: "frankincense-salve",
        productName: "Frankincense & Myrrh Salve",
        variantLabel: "2 oz",
        intervalKey: "every-30-days",
        quantity: 1,
        unitAmountCents: 1800,
        currentPeriodEnd: Date.UTC(2026, 4, 15, 12, 0, 0),
        cancelAtPeriodEnd: false,
        pendingAddons: currentAddons
      };
      const s31 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: { ...ORDERS, sessionToken: "v1.s31-addon-session.sig" }
        },
        subscriptions: {
          status: 200,
          body: {
            ok: true,
            subscriptions: [s31Sub],
            canOpenBillingPortal: true
          }
        },
        subscriptionAction: ({ pathname, body }) => {
          const parsed = JSON.parse(body || "{}");
          if (pathname.endsWith("/add-addon")) {
            const added = {
              invoiceItemId: "ii_ui_added_" + (currentAddons.length + 1),
              productId: parsed.productId || "oatmeal-honey-soap",
              productName: "Added Item",
              variantLabel: parsed.variantLabel || "",
              quantity: Number(parsed.quantity) || 1,
              amountCents: 1200 * (Number(parsed.quantity) || 1)
            };
            currentAddons = [...currentAddons, added];
            return {
              status: 200,
              body: {
                ok: true,
                addon: added,
                pendingAddons: currentAddons,
                subscription: { ...s31Sub, pendingAddons: currentAddons }
              }
            };
          }
          if (pathname.endsWith("/remove-addon")) {
            currentAddons = currentAddons.filter((a) => a.invoiceItemId !== parsed.invoiceItemId);
            return {
              status: 200,
              body: {
                ok: true,
                removedInvoiceItemId: parsed.invoiceItemId,
                pendingAddons: currentAddons,
                subscription: { ...s31Sub, pendingAddons: currentAddons }
              }
            };
          }
          return { status: 200, body: { ok: true, subscription: s31Sub } };
        }
      });
      await s31.page.setViewport({ width: 1280, height: 900 });
      await s31.page.setBypassServiceWorker(true);
      await s31.page.evaluateOnNewDocument(() => {
        window.localStorage.setItem("yl_allergen_profile_v1", JSON.stringify(["beeswax"]));
      });
      const addonAssets = [];
      s31.page.on("request", (req) => {
        const u = req.url();
        if (u.includes("orders-subscription-addons.js")) addonAssets.push(u);
      });

      await s31.page.goto(`${base}/orders.html?token=v1.s31.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s31.page, () => Boolean(document.querySelector(".orders-sub-addon-btn")));

      const beforeClick = await s31.page.evaluate(() => ({
        hasAddonBtn: Boolean(document.querySelector(".orders-sub-addon-btn")),
        moduleLoaded: Boolean(window.YL_ORDERS_SUB_ADDONS)
      }));
      check(
        "Scenario 31: active subscription renders Add one-time item and defers orders-subscription-addons.js until click",
        beforeClick.hasAddonBtn && !beforeClick.moduleLoaded && addonAssets.length === 0,
        JSON.stringify({ beforeClick, addonAssets })
      );

      // Click Add one-time item -> lazy-loads orders-subscription-addons.js and opens picker
      await s31.page.click(".orders-sub-addon-btn");
      await waitFor(s31.page, () =>
        Boolean(document.querySelector(".orders-sub-picker:not([hidden])"))
      );
      check(
        "Scenario 31: clicking Add one-time item lazy-loads orders-subscription-addons.js",
        addonAssets.some((u) => u.includes("orders-subscription-addons.js")),
        JSON.stringify(addonAssets)
      );

      const pickerState = await s31.page.evaluate(() => {
        const picker = document.querySelector(".orders-sub-picker");
        const items = picker ? Array.from(picker.querySelectorAll(".orders-sub-picker-item")) : [];
        const conflicts = items.filter((el) => el.dataset.allergenConflict === "true");
        const subText = picker?.querySelector(".orders-sub-picker-sub")?.textContent || "";
        const addonBtnRect = document
          .querySelector(".orders-sub-addon-btn")
          ?.getBoundingClientRect();
        const addBtnRect = picker
          ?.querySelector(".orders-sub-picker-add-btn")
          ?.getBoundingClientRect();
        return {
          itemCount: items.length,
          conflictCount: conflicts.length,
          hasAllergenSub: /allergen profile/i.test(subText),
          hasWarnPill: Boolean(picker?.querySelector(".orders-sub-allergen-pill")),
          addonBtnHeight: addonBtnRect ? Math.round(addonBtnRect.height) : 0,
          addBtnHeight: addBtnRect ? Math.round(addBtnRect.height) : 0
        };
      });
      check(
        "Scenario 31: picker shows catalog items, local allergen profile warning pill, and >=44px touch targets",
        pickerState.itemCount > 0 &&
          pickerState.conflictCount > 0 &&
          pickerState.hasAllergenSub &&
          pickerState.hasWarnPill &&
          pickerState.addonBtnHeight >= 44 &&
          pickerState.addBtnHeight >= 44,
        JSON.stringify(pickerState)
      );

      // Toggle Hide items with my allergens -> hides conflicting rows
      await s31.page.click(".orders-sub-picker-hide-allergens");
      const hiddenState = await s31.page.evaluate(() => {
        const conflicts = Array.from(
          document.querySelectorAll('.orders-sub-picker-item[data-allergen-conflict="true"]')
        );
        return conflicts.length > 0 && conflicts.every((el) => el.hidden);
      });
      check(
        "Scenario 31: Hide items with my allergens checkbox hides conflicting rows",
        hiddenState
      );

      // Step qty on first visible non-conflicting item and click Add to next box
      await s31.page.evaluate(() => {
        const row = Array.from(document.querySelectorAll(".orders-sub-picker-item")).find(
          (el) => !el.hidden
        );
        if (!row) return;
        const inc = row.querySelector('.orders-sub-picker-qty-btn[data-delta="1"]');
        if (inc) inc.click();
        const addBtn = row.querySelector(".orders-sub-picker-add-btn");
        if (addBtn) addBtn.click();
      });
      await waitFor(
        s31.page,
        () => document.querySelectorAll(".orders-sub-addon-row").length === 1
      );
      check(
        "Scenario 31: adding one-time item POSTs /add-addon with quantity 2 and renders pending add-on row",
        s31.seen.subActions.some(
          (a) =>
            a.pathname === "/api/orders/subscriptions/sub_addon_ui_1/add-addon" &&
            JSON.parse(a.body || "{}").quantity === 2
        ),
        JSON.stringify(s31.seen.subActions)
      );

      // Remove pending add-on
      const removeBtnHeight = await s31.page.evaluate(() => {
        const r = document.querySelector(".orders-sub-addon-remove-btn")?.getBoundingClientRect();
        return r ? Math.round(r.height) : 0;
      });
      await s31.page.click(".orders-sub-addon-remove-btn");
      await waitFor(
        s31.page,
        () => document.querySelectorAll(".orders-sub-addon-row").length === 0
      );
      check(
        "Scenario 31: clicking Remove (>=44px) POSTs /remove-addon and clears pending add-on row",
        removeBtnHeight >= 44 &&
          s31.seen.subActions.some(
            (a) =>
              a.pathname === "/api/orders/subscriptions/sub_addon_ui_1/remove-addon" &&
              JSON.parse(a.body || "{}").invoiceItemId === "ii_ui_added_1"
          ),
        JSON.stringify({ removeBtnHeight, actions: s31.seen.subActions })
      );
      check(
        "Scenario 31 has zero uncaught page errors",
        s31.pageErrors.length === 0,
        s31.pageErrors.join(" | ")
      );
      await s31.context.close();
    }

    // ------------------------------------------------------------------
    // Scenario 32: Inline itemized multi-item subscription rows (#1127)
    // ------------------------------------------------------------------
    {
      console.log(
        "\nScenario 32: inline itemized multi-item subscription rows, per-item quantity/swap, and cancel-save"
      );
      const multiVarProducts = catalog.products.filter(
        (p) =>
          p.inStock !== false &&
          !["apparel", "gift-cards", "workshops", "bundles", "custom-boxes"].includes(p.category) &&
          p.variants &&
          Array.isArray(p.variants.options) &&
          p.variants.options.filter((o) => o && !o.soldOut && o.inStock !== false).length >= 2
      );
      const pA = multiVarProducts.find((p) => p.id === "shimmer-oil") || multiVarProducts[0];
      const pB =
        multiVarProducts.find((p) => p.id === "shea-butter") ||
        multiVarProducts.find((p) => p.id !== pA.id) ||
        pA;
      const optA0 = pA.variants.options.find((o) => o && !o.soldOut);
      const optB0 = pB.variants.options.find((o) => o && !o.soldOut);
      const optB1 = pB.variants.options.find((o) => o && !o.soldOut && o.label !== optB0.label);
      const subCents = (p, o) =>
        Math.max(50, Math.round(Math.round((p.price + (o.priceDelta || 0)) * 100) * 0.9));
      const unitA = subCents(pA, optA0);
      const unitB0 = subCents(pB, optB0);
      const unitB1 = subCents(pB, optB1);

      let stateItems = [
        {
          stripeItemId: "si_browser_1",
          productId: pA.id,
          productName: pA.name,
          variantLabel: optA0.label,
          quantity: 1,
          unitAmountCents: unitA
        },
        {
          stripeItemId: "si_browser_2",
          productId: pB.id,
          productName: pB.name,
          variantLabel: optB0.label,
          quantity: 1,
          unitAmountCents: unitB0
        }
      ];
      const sumCents = (arr) => arr.reduce((s, it) => s + it.unitAmountCents * it.quantity, 0);

      const s32 = await pageWith(browser, base, {
        mobile: "iphone",
        list: {
          status: 200,
          body: {
            ...ORDERS,
            sessionToken: "v1.multi-items-sess.sig"
          }
        },
        subscriptions: {
          status: 200,
          body: {
            ok: true,
            canOpenBillingPortal: true,
            subscriptions: [
              {
                subscriptionId: "sub_multi_ui_1",
                status: "active",
                productId: pA.id,
                productName: `${pA.name} + 1 more`,
                variantLabel: optA0.label,
                quantity: 2,
                intervalKey: "every-30-days",
                unitAmountCents: sumCents(stateItems),
                currentPeriodEnd: Date.UTC(2027, 1, 1, 12, 0, 0),
                isMultiItem: true,
                items: stateItems
              }
            ]
          }
        },
        subscriptionAction: ({ pathname, body }) => {
          const parsed = JSON.parse(body || "{}");
          if (pathname.endsWith("/quantity")) {
            stateItems = stateItems.map((it) =>
              it.stripeItemId === parsed.stripeItemId ? { ...it, quantity: parsed.quantity } : it
            );
            return {
              status: 200,
              body: {
                ok: true,
                subscription: {
                  subscriptionId: "sub_multi_ui_1",
                  quantity: stateItems.reduce((s, it) => s + it.quantity, 0),
                  unitAmountCents: sumCents(stateItems),
                  isMultiItem: true,
                  items: stateItems
                }
              }
            };
          }
          if (pathname.endsWith("/swap")) {
            stateItems = stateItems.map((it) =>
              it.stripeItemId === parsed.stripeItemId
                ? { ...it, variantLabel: parsed.variantLabel, unitAmountCents: unitB1 }
                : it
            );
            return {
              status: 200,
              body: {
                ok: true,
                subscription: {
                  subscriptionId: "sub_multi_ui_1",
                  unitAmountCents: sumCents(stateItems),
                  isMultiItem: true,
                  items: stateItems
                }
              }
            };
          }
          return { status: 200, body: { ok: true, subscription: {} } };
        }
      });

      await s32.page.goto(`${base}/orders.html?token=v1.multi-items.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s32.page, () => document.querySelectorAll(".orders-sub-item-row").length === 2);

      const initMulti = await s32.page.evaluate(() => {
        const card = document.querySelector('.orders-sub-card[data-sub-id="sub_multi_ui_1"]');
        const rows = Array.from(card?.querySelectorAll(".orders-sub-item-row") || []);
        return {
          heading: card?.querySelector(".orders-sub-items-head")?.textContent?.trim(),
          rowCount: rows.length,
          names: rows.map((r) => r.querySelector(".orders-sub-item-name")?.textContent?.trim()),
          decDisabled: rows.map(
            (r) => r.querySelector('.orders-sub-item-qty-btn[data-qty="-1"]')?.disabled
          ),
          selectCount: card?.querySelectorAll(".orders-sub-item-variant").length || 0
        };
      });
      check(
        "Scenario 32: active multi-item card renders Items in this shipment with per-item steppers and variant dropdowns",
        initMulti.heading === "Items in this shipment" &&
          initMulti.rowCount === 2 &&
          initMulti.decDisabled[0] === true &&
          initMulti.decDisabled[1] === true &&
          initMulti.selectCount === 2,
        JSON.stringify(initMulti)
      );

      await s32.page.click(
        '.orders-sub-item-row[data-item-id="si_browser_1"] .orders-sub-item-qty-btn[data-qty="1"]'
      );
      await waitFor(
        s32.page,
        () =>
          document
            .querySelector(
              '.orders-sub-item-row[data-item-id="si_browser_1"] .orders-sub-item-qty-val'
            )
            ?.textContent?.trim() === "2"
      );
      const afterQty = await s32.page.evaluate(() => ({
        decDisabled: document.querySelector(
          '.orders-sub-item-row[data-item-id="si_browser_1"] .orders-sub-item-qty-btn[data-qty="-1"]'
        )?.disabled,
        meta: document.querySelector(".orders-sub-meta")?.textContent?.trim()
      }));
      check(
        "Scenario 32: tapping + on item 1 POSTs { stripeItemId, quantity: 2 } and refreshes row + shipment total",
        afterQty.decDisabled === false &&
          s32.seen.subActions.some((a) => {
            const b = JSON.parse(a.body || "{}");
            return (
              a.pathname === "/api/orders/subscriptions/sub_multi_ui_1/quantity" &&
              b.stripeItemId === "si_browser_1" &&
              b.quantity === 2
            );
          }),
        JSON.stringify({ afterQty, actions: s32.seen.subActions })
      );

      await s32.page.select(
        '.orders-sub-item-row[data-item-id="si_browser_2"] .orders-sub-item-variant',
        optB1.label
      );
      const confirmTxt = await waitFor(s32.page, () => {
        const box = document.querySelector(".orders-sub-confirm");
        return box && !box.hidden
          ? box.querySelector(".orders-sub-confirm-text")?.textContent?.trim()
          : null;
      });
      check(
        "Scenario 32: changing item 2 dropdown opens inline confirmation showing updated unit price and next shipment total",
        Boolean(confirmTxt) &&
          confirmTxt.includes(pB.name) &&
          confirmTxt.includes(optB1.label) &&
          /Next shipment total becomes \$/.test(confirmTxt),
        String(confirmTxt)
      );

      await s32.page.click(".orders-sub-confirm-btn");
      await waitFor(
        s32.page,
        () =>
          document.querySelector(".orders-sub-confirm")?.hidden === true &&
          /Updated/.test(document.querySelector(".orders-sub-feedback")?.textContent || "")
      );
      check(
        "Scenario 32: confirming item 2 swap POSTs { stripeItemId, variantLabel } without 409",
        s32.seen.subActions.some((a) => {
          const b = JSON.parse(a.body || "{}");
          return (
            a.pathname === "/api/orders/subscriptions/sub_multi_ui_1/swap" &&
            b.stripeItemId === "si_browser_2" &&
            b.variantLabel === optB1.label
          );
        }),
        JSON.stringify(s32.seen.subActions)
      );

      await s32.page.click(".orders-sub-cancel-plan-btn");
      await waitFor(s32.page, () => Boolean(document.querySelector(".orders-sub-save-swap-btn")));
      await s32.page.click(".orders-sub-save-swap-btn");
      const focusedItemId = await s32.page.evaluate(
        () => document.activeElement?.dataset?.itemId || ""
      );
      check(
        "Scenario 32: Cancel plan on multi-item card offers Switch scent or size and focuses first swappable dropdown",
        focusedItemId === "si_browser_1",
        focusedItemId
      );

      const ov32 = await measureHorizontalOverflow(s32.page);
      check(
        "[mobile 390x844] multi-item subscription card has zero horizontal overflow",
        !ov32.hasOverflow,
        JSON.stringify(ov32)
      );
      const tc32 = await inspectTouchControls(
        s32.page,
        [".orders-sub-item-variant", ".orders-sub-item-qty-btn"],
        { minHeight: 44, minWidth: 44 }
      );
      check(
        "[mobile 390x844] itemized variant selects and quantity stepper buttons meet 44px touch targets",
        tc32.ok,
        JSON.stringify(tc32.results)
      );
      check(
        "Scenario 32 has zero uncaught page errors",
        s32.pageErrors.length === 0,
        s32.pageErrors.join(" | ")
      );
      await s32.context.close();
    }

    /* ---------------------------------------------------- Scenario 33: OTP (#1130) */
    {
      console.log(
        "\nScenario 33: 6-digit OTP verification (spaced & plain), 403 errors, resend, change email, and magic-link fallback"
      );

      let verifyCalls = 0;
      const s33a = await pageWith(browser, base, {
        codeVerify: ({ body }) => {
          verifyCalls++;
          const parsed = JSON.parse(body || "{}");
          if (verifyCalls === 1) {
            return {
              status: 403,
              body: { error: "<img src=x onerror=alert(1)> That code is invalid or has expired." }
            };
          }
          if (parsed.email === "otp-spaced@example.com" && parsed.code === "482910") {
            return {
              status: 200,
              body: { ok: true, sessionToken: "v1.spaced-otp-session.sig", expiresAt: 1900000000 }
            };
          }
          return { status: 403, body: { error: "Invalid code" } };
        }
      });
      await s33a.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
      await waitFor(s33a.page, () => !document.getElementById("ordersRequestBtn").disabled);
      await s33a.page.type("#ordersEmailInput", "otp-spaced@example.com");
      await s33a.page.click("#ordersRequestBtn");
      await waitFor(s33a.page, () => !document.getElementById("ordersVerifyForm").hidden);

      const slotVisibleStep2 = await s33a.page.evaluate(() => {
        const slot = document.querySelector("#ordersRequestCard > .yl-turnstile-slot");
        const reqForm = document.getElementById("ordersRequestForm");
        return Boolean(slot && reqForm && reqForm.hidden && !reqForm.contains(slot));
      });
      check(
        "Scenario 33A: .yl-turnstile-slot stays outside hidden #ordersRequestForm on Step 2",
        slotVisibleStep2
      );

      await s33a.page.type("#ordersCodeInput", "123");
      await s33a.page.click("#ordersVerifyBtn");
      await waitFor(s33a.page, () => !document.getElementById("ordersVerifyError").hidden);
      const shortErr = await s33a.page.evaluate(() => ({
        hidden: document.getElementById("ordersVerifyError").hidden,
        text: document.getElementById("ordersVerifyError").textContent.trim()
      }));
      check(
        "Scenario 33A: non-6-digit code is rejected client-side with zero network calls",
        shortErr.hidden === false && shortErr.text.length > 0 && s33a.seen.codeVerify.length === 0,
        JSON.stringify(shortErr)
      );

      await s33a.page.evaluate(() => {
        document.getElementById("ordersCodeInput").value = "000 000";
      });
      await s33a.page.click("#ordersVerifyBtn");
      await waitFor(
        s33a.page,
        () =>
          !document.getElementById("ordersVerifyError").hidden &&
          /invalid or has expired/i.test(document.getElementById("ordersVerifyError").textContent)
      );
      const errSafety = await s33a.page.evaluate(() => {
        const el = document.getElementById("ordersVerifyError");
        return {
          hasImg: el.querySelectorAll("img").length > 0,
          verifyHidden: document.getElementById("ordersVerifyForm").hidden
        };
      });
      check(
        "Scenario 33A: 403 error renders safely via textContent and keeps code form visible",
        !errSafety.hasImg && !errSafety.verifyHidden,
        JSON.stringify(errSafety)
      );

      await s33a.page.click("#ordersResendCodeBtn");
      await waitFor(
        s33a.page,
        () =>
          document.getElementById("ordersVerifyError").hidden &&
          !document.getElementById("ordersResendCodeBtn").disabled &&
          document.getElementById("ordersCodeInput").value === ""
      );
      check(
        "Scenario 33A: Resend code sends another POST /api/orders/request-code and clears error",
        s33a.seen.codeRequest.length === 2,
        JSON.stringify(s33a.seen.codeRequest)
      );

      await s33a.page.type("#ordersCodeInput", "482 910");
      await s33a.page.click("#ordersVerifyBtn");
      const s33aPainted = await waitFor(
        s33a.page,
        () => document.querySelectorAll(".orders-card").length === 2
      );
      const s33aState = await s33a.page.evaluate(() => ({
        url: window.location.href,
        storedToken: window.sessionStorage.getItem("yl_orders_session_token"),
        cardHidden: document.getElementById("ordersRequestCard").hidden
      }));
      check(
        "Scenario 33A: spaced 6-digit code verifies, stores yl_orders_session_token, loads orders via Bearer with zero URL PII/token and zero analytics",
        Boolean(s33aPainted) &&
          s33aState.storedToken === "v1.spaced-otp-session.sig" &&
          s33aState.cardHidden &&
          !s33aState.url.includes("token=") &&
          !s33aState.url.includes("otp-spaced") &&
          s33a.seen.list.length === 1 &&
          s33a.seen.list[0].authorization === "Bearer v1.spaced-otp-session.sig" &&
          s33a.seen.analytics.length === 0 &&
          s33a.pageErrors.length === 0,
        JSON.stringify({ s33aState, list: s33a.seen.list, errors: s33a.pageErrors })
      );
      await s33a.context.close();

      const s33b = await pageWith(browser, base, {
        codeVerify: ({ body }) => {
          const parsed = JSON.parse(body || "{}");
          return parsed.email === "otp-plain@example.com" && parsed.code === "654321"
            ? {
                status: 200,
                body: { ok: true, sessionToken: "v1.plain-otp-session.sig", expiresAt: 1900000000 }
              }
            : { status: 403, body: { error: "Invalid code" } };
        }
      });
      await s33b.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
      await waitFor(s33b.page, () => !document.getElementById("ordersRequestBtn").disabled);
      await s33b.page.type("#ordersEmailInput", "otp-plain@example.com");
      await s33b.page.click("#ordersRequestBtn");
      await waitFor(s33b.page, () => !document.getElementById("ordersVerifyForm").hidden);
      await s33b.page.type("#ordersCodeInput", "654321");
      await s33b.page.click("#ordersVerifyBtn");
      const s33bPainted = await waitFor(
        s33b.page,
        () => document.querySelectorAll(".orders-card").length === 2
      );
      check(
        "Scenario 33B: plain 6-digit code verifies and opens orders via Bearer session",
        Boolean(s33bPainted) &&
          s33b.seen.list.length === 1 &&
          s33b.seen.list[0].authorization === "Bearer v1.plain-otp-session.sig" &&
          s33b.pageErrors.length === 0,
        JSON.stringify({ list: s33b.seen.list, errors: s33b.pageErrors })
      );
      await s33b.context.close();

      const s33c = await pageWith(browser, base, {});
      await s33c.page.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
      await waitFor(s33c.page, () => !document.getElementById("ordersRequestBtn").disabled);
      await s33c.page.type("#ordersEmailInput", "fallback-user@example.com");
      await s33c.page.click("#ordersRequestBtn");
      await waitFor(s33c.page, () => !document.getElementById("ordersVerifyForm").hidden);

      await s33c.page.click("#ordersChangeEmailBtn");
      const afterChange = await s33c.page.evaluate(() => ({
        formHidden: document.getElementById("ordersRequestForm").hidden,
        verifyHidden: document.getElementById("ordersVerifyForm").hidden,
        confirmHidden: document.getElementById("ordersRequestConfirm").hidden,
        emailVal: document.getElementById("ordersEmailInput").value,
        action: document.getElementById("ordersRequestForm").getAttribute("data-turnstile-action")
      }));
      check(
        "Scenario 33C: Try a different email resets back to email form in order_code mode",
        !afterChange.formHidden &&
          afterChange.verifyHidden &&
          afterChange.confirmHidden &&
          afterChange.emailVal === "" &&
          afterChange.action === "order_code",
        JSON.stringify(afterChange)
      );

      await s33c.page.click("#ordersUseLinkBtn");
      await waitFor(
        s33c.page,
        () =>
          document.getElementById("ordersRequestForm").getAttribute("data-turnstile-action") ===
          "order_link"
      );
      await s33c.page.type("#ordersEmailInput", "link-user@example.com");
      await s33c.page.click("#ordersRequestBtn");
      await waitFor(
        s33c.page,
        () =>
          !document.getElementById("ordersRequestConfirm").hidden &&
          !document.getElementById("ordersTryAnotherWrap").hidden
      );
      const afterEmailLink = await s33c.page.evaluate(() => ({
        verifyHidden: document.getElementById("ordersVerifyForm").hidden,
        confirmText: document.getElementById("ordersRequestConfirm").textContent.trim()
      }));
      check(
        "Scenario 33C: magic-link toggle from email step switches action to order_link and POSTs /api/orders/request-link",
        s33c.seen.link.length === 1 &&
          JSON.parse(s33c.seen.link[0].body).email === "link-user@example.com" &&
          afterEmailLink.verifyHidden &&
          /one-time link/i.test(afterEmailLink.confirmText),
        JSON.stringify({ links: s33c.seen.link, afterEmailLink })
      );

      await s33c.page.click("#ordersTryAnotherBtn");
      await waitFor(s33c.page, () => !document.getElementById("ordersRequestForm").hidden);
      await s33c.page.type("#ordersEmailInput", "code-to-link@example.com");
      await s33c.page.click("#ordersRequestBtn");
      await waitFor(s33c.page, () => !document.getElementById("ordersVerifyForm").hidden);
      await s33c.page.click("#ordersFallbackLinkBtn");
      await waitFor(
        s33c.page,
        () =>
          document.getElementById("ordersVerifyForm").hidden &&
          !document.getElementById("ordersTryAnotherWrap").hidden
      );
      check(
        "Scenario 33C: magic-link fallback from code-entry step POSTs /api/orders/request-link and shows neutral link confirmation",
        s33c.seen.link.length === 2 &&
          JSON.parse(s33c.seen.link[1].body).email === "code-to-link@example.com" &&
          s33c.pageErrors.length === 0,
        JSON.stringify({ links: s33c.seen.link, errors: s33c.pageErrors })
      );
      await s33c.context.close();
    }

    /* ------------------------------------------------------------ 34: swap script failure decouples pendingAddons & inline retry (#1132) */
    {
      console.log(
        "\nScenario 34: orders-subscriptions-swap.js failure preserves pendingAddons and recovers via inline retry"
      );
      let failSwapOnce = true;
      let swapRequests = 0;
      let currentAddons = [
        {
          invoiceItemId: "ii_s34_sched_1",
          productId: "oatmeal-honey-soap",
          productName: "Oatmeal Honey Soap",
          variantLabel: "Standard",
          quantity: 1,
          amountCents: 1200
        }
      ];
      const s34Sub = {
        subscriptionId: "sub_s34_swap_retry",
        status: "active",
        productId: "frankincense-salve",
        productName: "Frankincense & Myrrh Salve",
        variantLabel: "2 oz",
        intervalKey: "every-30-days",
        quantity: 1,
        unitAmountCents: 1800,
        currentPeriodEnd: Date.UTC(2026, 4, 15, 12, 0, 0),
        cancelAtPeriodEnd: false,
        pendingAddons: currentAddons
      };
      const s34 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: { ...ORDERS, sessionToken: "v1.s34-swap-retry.sig" }
        },
        subscriptions: {
          status: 200,
          body: { ok: true, subscriptions: [s34Sub], canOpenBillingPortal: true }
        },
        subscriptionAction: ({ pathname, body }) => {
          const parsed = JSON.parse(body || "{}");
          if (pathname.endsWith("/remove-addon")) {
            currentAddons = currentAddons.filter((a) => a.invoiceItemId !== parsed.invoiceItemId);
            return {
              status: 200,
              body: {
                ok: true,
                removedInvoiceItemId: parsed.invoiceItemId,
                pendingAddons: currentAddons,
                subscription: { ...s34Sub, pendingAddons: currentAddons }
              }
            };
          }
          return { status: 200, body: { ok: true, subscription: s34Sub } };
        },
        onRequest: (req, pathname) => {
          if (pathname === "/assets/js/orders-subscriptions-swap.js") {
            swapRequests++;
            if (failSwapOnce) {
              failSwapOnce = false;
              req.abort("failed").catch(() => {});
              return true;
            }
          }
          return false;
        }
      });
      await s34.page.setViewport({ width: 1280, height: 900 });
      await s34.page.setBypassServiceWorker(true);
      await s34.page.goto(`${base}/orders.html?token=v1.s34.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(
        s34.page,
        () =>
          document.querySelectorAll(".orders-sub-addon-row").length === 1 &&
          Boolean(document.querySelector("#ordersSubStatus .orders-sub-retry-btn"))
      );

      const s34Before = await s34.page.evaluate(() => {
        const st = document.querySelector("#ordersSubStatus");
        const retryBtn = st?.querySelector(".orders-sub-retry-btn");
        const rect = retryBtn?.getBoundingClientRect();
        return {
          addonCount: document.querySelectorAll(".orders-sub-addon-row").length,
          hasVariantSelect: Boolean(document.querySelector(".orders-sub-variant-select")),
          hasCancelPlan: Boolean(document.querySelector(".orders-sub-cancel-plan-btn")),
          statusHidden: st ? st.hidden : true,
          statusRole: st?.getAttribute("role"),
          statusLive: st?.getAttribute("aria-live"),
          statusText: st?.textContent || "",
          retryType: retryBtn?.getAttribute("type"),
          retryHeight: rect ? Math.round(rect.height) : 0,
          selectDisabled: document.querySelector(".orders-sub-select")?.disabled
        };
      });
      check(
        "Scenario 34: failed swap load still hydrates pendingAddons, keeps core controls enabled, and shows accessible inline retry",
        s34Before.addonCount === 1 &&
          !s34Before.hasVariantSelect &&
          !s34Before.hasCancelPlan &&
          !s34Before.statusHidden &&
          s34Before.statusRole === "status" &&
          s34Before.statusLive === "polite" &&
          /switching and cancel options couldn't load/i.test(s34Before.statusText) &&
          s34Before.retryType === "button" &&
          s34Before.retryHeight >= 44 &&
          s34Before.selectDisabled === false,
        JSON.stringify(s34Before)
      );

      await s34.page.click(".orders-sub-addon-remove-btn");
      await waitFor(
        s34.page,
        () => document.querySelectorAll(".orders-sub-addon-row").length === 0
      );
      check(
        "Scenario 34: scheduled add-on remains removable when swap script failed",
        s34.seen.subActions.some((a) => a.pathname.endsWith("/remove-addon"))
      );

      await s34.page.click("#ordersSubStatus .orders-sub-retry-btn");
      await waitFor(
        s34.page,
        () =>
          Boolean(document.querySelector(".orders-sub-cancel-plan-btn")) &&
          Boolean(document.querySelector("#ordersSubStatus")?.hidden)
      );
      const s34After = await s34.page.evaluate(() => ({
        hasCancelPlan: Boolean(document.querySelector(".orders-sub-cancel-plan-btn")),
        hasVariantSelect: Boolean(document.querySelector(".orders-sub-variant-select")),
        statusHidden: document.querySelector("#ordersSubStatus")?.hidden === true
      }));
      check(
        "Scenario 34: clicking inline retry reloads orders-subscriptions-swap.js, binds cancel/swap controls, and clears status",
        swapRequests === 2 && s34After.hasCancelPlan && s34After.statusHidden,
        JSON.stringify({ swapRequests, s34After })
      );
      check(
        "Scenario 34 has zero uncaught page errors",
        s34.pageErrors.length === 0,
        s34.pageErrors.join(" | ")
      );
      await s34.context.close();
    }

    /* ------------------------------------------------------------ 35: actions script failure & inline retry recovery (#1132) */
    {
      console.log(
        "\nScenario 35: orders-subscriptions-actions.js failure recovers via inline retry button"
      );
      let failActionsOnce = true;
      let actionsRequests = 0;
      const s35Sub = {
        subscriptionId: "sub_s35_act_retry",
        status: "active",
        productId: "frankincense-salve",
        productName: "Frankincense & Myrrh Salve",
        variantLabel: "2 oz",
        intervalKey: "every-30-days",
        quantity: 1,
        unitAmountCents: 1800,
        currentPeriodEnd: Date.UTC(2026, 4, 15, 12, 0, 0),
        cancelAtPeriodEnd: false,
        pendingAddons: []
      };
      const s35 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: { ...ORDERS, sessionToken: "v1.s35-act-retry.sig" }
        },
        subscriptions: {
          status: 200,
          body: { ok: true, subscriptions: [s35Sub], canOpenBillingPortal: true }
        },
        onRequest: (req, pathname) => {
          if (pathname === "/assets/js/orders-subscriptions-actions.js") {
            actionsRequests++;
            if (failActionsOnce) {
              failActionsOnce = false;
              req.abort("failed").catch(() => {});
              return true;
            }
          }
          return false;
        }
      });
      await s35.page.setViewport({ width: 1280, height: 900 });
      await s35.page.setBypassServiceWorker(true);
      await s35.page.goto(`${base}/orders.html?token=v1.s35.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s35.page, () =>
        Boolean(document.querySelector("#ordersSubStatus .orders-sub-retry-btn"))
      );

      const s35Before = await s35.page.evaluate(() => {
        const st = document.querySelector("#ordersSubStatus");
        const btn = st?.querySelector(".orders-sub-retry-btn");
        const rect = btn?.getBoundingClientRect();
        return {
          selectDisabled: document.querySelector(".orders-sub-select")?.disabled === true,
          pauseDisabled: document.querySelector(".orders-sub-pause-btn")?.disabled === true,
          portalDisabled: document.querySelector("#ordersBillingPortalBtn")?.disabled === true,
          statusText: st?.textContent || "",
          retryType: btn?.getAttribute("type"),
          retryHeight: rect ? Math.round(rect.height) : 0
        };
      });
      check(
        "Scenario 35: failed actions load disables cards, keeps portal button enabled, and renders accessible inline retry",
        s35Before.selectDisabled &&
          s35Before.pauseDisabled &&
          !s35Before.portalDisabled &&
          /couldn't load/i.test(s35Before.statusText) &&
          s35Before.retryType === "button" &&
          s35Before.retryHeight >= 44,
        JSON.stringify(s35Before)
      );

      await s35.page.click("#ordersSubStatus .orders-sub-retry-btn");
      await waitFor(
        s35.page,
        () =>
          document.querySelector(".orders-sub-select")?.disabled === false &&
          document.querySelector("#ordersSubscriptionsSection")?.dataset?.subActionsBound === "1"
      );
      const s35After = await s35.page.evaluate(() => ({
        selectDisabled: document.querySelector(".orders-sub-select")?.disabled,
        pauseDisabled: document.querySelector(".orders-sub-pause-btn")?.disabled,
        statusHidden: document.querySelector("#ordersSubStatus")?.hidden === true
      }));
      check(
        "Scenario 35: clicking inline retry reloads actions, binds listeners, re-enables controls, and clears status",
        actionsRequests === 2 &&
          s35After.selectDisabled === false &&
          s35After.pauseDisabled === false &&
          s35After.statusHidden,
        JSON.stringify({ actionsRequests, s35After })
      );
      check(
        "Scenario 35 has zero uncaught page errors",
        s35.pageErrors.length === 0,
        s35.pageErrors.join(" | ")
      );
      await s35.context.close();
    }

    /* ------------------------------------------------------------ 36: products-data.js failure does not cache empty add-on picker (#1132) */
    {
      console.log(
        "\nScenario 36: products-data.js failure shows card feedback without caching empty picker and recovers on next click"
      );
      let productsRequests = 0;
      const s36Sub = {
        subscriptionId: "sub_s36_cat_retry",
        status: "active",
        productId: "frankincense-salve",
        productName: "Frankincense & Myrrh Salve",
        variantLabel: "2 oz",
        intervalKey: "every-30-days",
        quantity: 1,
        unitAmountCents: 1800,
        currentPeriodEnd: Date.UTC(2026, 4, 15, 12, 0, 0),
        cancelAtPeriodEnd: false,
        pendingAddons: []
      };
      const s36 = await pageWith(browser, base, {
        list: {
          status: 200,
          body: { ...ORDERS, sessionToken: "v1.s36-cat-retry.sig" }
        },
        subscriptions: {
          status: 200,
          body: { ok: true, subscriptions: [s36Sub], canOpenBillingPortal: true }
        },
        onRequest: (req, pathname) => {
          if (pathname === "/assets/js/products-data.js") {
            productsRequests++;
            if (productsRequests <= 2) {
              req.abort("failed").catch(() => {});
              return true;
            }
          }
          return false;
        }
      });
      await s36.page.setViewport({ width: 1280, height: 900 });
      await s36.page.setBypassServiceWorker(true);
      await s36.page.goto(`${base}/orders.html?token=v1.s36.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(
        s36.page,
        () =>
          document.querySelector(".orders-sub-addon-btn") &&
          document.querySelector(".orders-sub-addon-btn").disabled === false
      );

      await s36.page.click(".orders-sub-addon-btn");
      await waitFor(s36.page, () => {
        const fb = document.querySelector(".orders-sub-feedback");
        return Boolean(fb && !fb.hidden && fb.classList.contains("is-error"));
      });
      const s36AfterFail = await s36.page.evaluate(() => ({
        hasPicker: Boolean(document.querySelector(".orders-sub-picker")),
        feedbackText: document.querySelector(".orders-sub-feedback")?.textContent || "",
        btnDisabled: document.querySelector(".orders-sub-addon-btn")?.disabled
      }));
      check(
        "Scenario 36: failed products-data.js load shows error feedback without mounting empty picker",
        !s36AfterFail.hasPicker &&
          /catalog/i.test(s36AfterFail.feedbackText) &&
          s36AfterFail.btnDisabled === false,
        JSON.stringify({ productsRequests, s36AfterFail })
      );

      await s36.page.click(".orders-sub-addon-btn");
      await waitFor(
        s36.page,
        () =>
          Boolean(document.querySelector(".orders-sub-picker:not([hidden])")) &&
          document.querySelectorAll(".orders-sub-picker-item").length > 0
      );
      const s36Recovered = await s36.page.evaluate(() => ({
        itemCount: document.querySelectorAll(".orders-sub-picker-item").length,
        feedbackHidden: document.querySelector(".orders-sub-feedback")?.hidden === true
      }));
      check(
        "Scenario 36: second click retries products-data.js, clears error feedback, and opens populated picker",
        productsRequests >= 3 && s36Recovered.itemCount > 0 && s36Recovered.feedbackHidden,
        JSON.stringify({ productsRequests, s36Recovered })
      );
      check(
        "Scenario 36 has zero uncaught page errors",
        s36.pageErrors.length === 0,
        s36.pageErrors.join(" | ")
      );
      await s36.context.close();
    }

    // ------------------------------------------------------------------
    // Scenario 37: Subscription card inline reward picker (#1137)
    // ------------------------------------------------------------------
    console.log("\nScenario 37: Subscription card inline reward picker");
    {
      const nowMs = Date.now();
      const expSec1 = Math.floor((nowMs + 25 * 86400 * 1000) / 1000);
      const expMs2 = nowMs + 18 * 86400 * 1000;
      let s37Subs = [
        {
          subscriptionId: "sub_rw_ui_1",
          status: "active",
          productId: "sleep-salve",
          productName: "Sleep Salve",
          variantLabel: "2 oz",
          quantity: 1,
          intervalKey: "every-30-days",
          unitAmountCents: 1800,
          currentPeriodEnd: Date.UTC(2030, 5, 15),
          cancelAtPeriodEnd: false,
          appliedDiscount: null
        },
        {
          subscriptionId: "sub_rw_ui_2",
          status: "active",
          productId: "cedar-balm",
          productName: "Cedar Balm",
          variantLabel: "2 oz",
          quantity: 1,
          intervalKey: "every-30-days",
          unitAmountCents: 1600,
          currentPeriodEnd: Date.UTC(2030, 5, 22),
          cancelAtPeriodEnd: false,
          appliedDiscount: null
        },
        {
          subscriptionId: "sub_rw_ui_pre",
          status: "active",
          productId: "oatmeal-soap",
          productName: "Oatmeal Honey Soap",
          variantLabel: "4 oz",
          quantity: 1,
          intervalKey: "every-60-days",
          unitAmountCents: 1200,
          currentPeriodEnd: Date.UTC(2030, 6, 1),
          cancelAtPeriodEnd: false,
          appliedDiscount: { code: "YL-PRE-5OFF", promoId: "promo_pre", amountOffCents: 500 }
        }
      ];
      let s37Loyalty = {
        balance: 140,
        threshold: 100,
        rewardCents: 500,
        rewards: [
          {
            id: "rw_ui_1",
            code: "YL-ALT-7K2M",
            amountCents: 500,
            status: "active",
            expiresAt: expSec1
          }
        ],
        entries: []
      };
      let s37Referrals = {
        code: "FRIEND-UI",
        activeRewards: [
          {
            code: "YL-REF-4N9P",
            amountCents: 500,
            expiresAt: expMs2
          }
        ]
      };
      const s37 = await pageWith(browser, base, {
        list: () => ({
          status: 200,
          body: {
            ...ORDERS,
            loyalty: s37Loyalty,
            referral: s37Referrals,
            sessionToken: "v1.s37.session.tok"
          }
        }),
        subscriptions: () => ({
          status: 200,
          body: { ok: true, subscriptions: s37Subs, canOpenBillingPortal: true }
        }),
        loyaltyRedeem: () => {
          s37Loyalty = {
            ...s37Loyalty,
            balance: 40,
            rewards: [
              ...s37Loyalty.rewards,
              {
                id: "rw_ui_mint",
                code: "YL-MINT-5OFF",
                amountCents: 500,
                status: "active",
                expiresAt: expSec1
              }
            ]
          };
          return {
            status: 200,
            body: {
              ok: true,
              balance: 40,
              reward: {
                id: "rw_ui_mint",
                code: "YL-MINT-5OFF",
                amountCents: 500,
                expiresAt: expSec1
              },
              loyalty: s37Loyalty
            }
          };
        },
        subscriptionAction: ({ pathname, body }) => {
          const parsed = JSON.parse(body || "{}");
          const m = /\/subscriptions\/([^/]+)\/apply-reward$/.exec(pathname);
          if (m) {
            const sid = m[1];
            const disc = {
              code: String(parsed.code || "").toUpperCase(),
              promoId: "promo_" + sid,
              amountOffCents: 500
            };
            s37Subs = s37Subs.map((s) =>
              s.subscriptionId === sid ? { ...s, appliedDiscount: disc } : s
            );
            s37Loyalty = {
              ...s37Loyalty,
              rewards: s37Loyalty.rewards.filter((r) => r.code !== disc.code)
            };
            return {
              status: 200,
              body: {
                ok: true,
                appliedDiscount: disc,
                subscription: s37Subs.find((s) => s.subscriptionId === sid)
              }
            };
          }
          return { status: 200, body: { ok: true, subscription: s37Subs[0] } };
        }
      });
      await s37.page.setViewport({ width: 1280, height: 900 });
      await s37.page.setBypassServiceWorker(true);
      const rewardAssets = [];
      s37.page.on("request", (req) => {
        const u = req.url();
        if (u.includes("orders-subscription-rewards.js")) rewardAssets.push(u);
      });

      await s37.page.goto(`${base}/orders.html?token=v1.s37.sig`, {
        waitUntil: "networkidle2"
      });
      await waitFor(s37.page, () => {
        const b = document.querySelector(
          '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-btn'
        );
        return Boolean(b && !b.disabled);
      });

      const initState = await s37.page.evaluate(() => {
        const c1 = document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_1"]');
        const cPre = document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_pre"]');
        const btn1 = c1?.querySelector(".orders-sub-reward-btn");
        const btnPre = cPre?.querySelector(".orders-sub-reward-btn");
        const r1 = btn1?.getBoundingClientRect();
        return {
          moduleLoaded: Boolean(window.YL_ORDERS_SUB_REWARDS),
          btn1Enabled: Boolean(btn1 && !btn1.disabled),
          btn1Height: r1 ? Math.round(r1.height) : 0,
          preDiscountText: cPre?.querySelector(".orders-sub-discount")?.textContent?.trim() || "",
          preBtnDisabled: Boolean(btnPre && btnPre.disabled)
        };
      });
      check(
        "Scenario 37: active card renders enabled >=44px Apply reward, defers orders-subscription-rewards.js, and pre-discounted card shows summary + disables Apply reward",
        !initState.moduleLoaded &&
          rewardAssets.length === 0 &&
          initState.btn1Enabled &&
          initState.btn1Height >= 44 &&
          /\$5(?:\.00)? off next shipment/.test(initState.preDiscountText) &&
          initState.preDiscountText.includes("YL-PRE-5OFF") &&
          initState.preBtnDisabled,
        JSON.stringify({ initState, rewardAssets })
      );

      await s37.page.click('.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-btn');
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector(
            '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-tray:not([hidden])'
          )
        )
      );
      const trayState = await s37.page.evaluate(() => {
        const tray = document.querySelector(
          '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-tray'
        );
        const codes = Array.from(tray?.querySelectorAll(".orders-sub-reward-item") || []).map(
          (el) => el.dataset.rewardCode
        );
        const text = tray?.textContent || "";
        const selRect = tray
          ?.querySelector(".orders-sub-reward-select-btn")
          ?.getBoundingClientRect();
        return {
          codes,
          hasRedeemBtn: Boolean(tray?.querySelector(".orders-sub-reward-redeem-btn")),
          hasExpiry: /Expires/i.test(text),
          selHeight: selRect ? Math.round(selRect.height) : 0
        };
      });
      check(
        "Scenario 37: clicking Apply reward lazy-loads orders-subscription-rewards.js and lists Alt-Points + referral codes with expiry and Redeem CTA",
        rewardAssets.some((u) => u.includes("orders-subscription-rewards.js")) &&
          trayState.codes.includes("YL-ALT-7K2M") &&
          trayState.codes.includes("YL-REF-4N9P") &&
          trayState.hasRedeemBtn &&
          trayState.hasExpiry &&
          trayState.selHeight >= 44,
        JSON.stringify({ trayState, rewardAssets })
      );

      await s37.page.click(
        '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-item[data-reward-code="YL-ALT-7K2M"] .orders-sub-reward-select-btn'
      );
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector(
            '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-confirm:not([hidden])'
          )
        )
      );
      await s37.page.click(
        '.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-reward-confirm-btn'
      );
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-discount')
        )
      );
      const afterApply1 = await s37.page.evaluate(() => {
        const c1 = document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_1"]');
        return {
          discText: c1?.querySelector(".orders-sub-discount")?.textContent?.trim() || "",
          btnDisabled: Boolean(c1?.querySelector(".orders-sub-reward-btn")?.disabled),
          trayGone: !c1?.querySelector(".orders-sub-reward-tray"),
          vaultText: document.getElementById("loyalty")?.textContent || ""
        };
      });
      check(
        "Scenario 37: applying existing code POSTs /apply-reward, shows $5.00 off next shipment, disables Apply reward, and removes spent code from vault",
        /\$5(?:\.00)? off next shipment/.test(afterApply1.discText) &&
          afterApply1.discText.includes("YL-ALT-7K2M") &&
          afterApply1.btnDisabled &&
          afterApply1.trayGone &&
          !afterApply1.vaultText.includes("YL-ALT-7K2M") &&
          s37.seen.subActions.some(
            (a) =>
              a.pathname === "/api/orders/subscriptions/sub_rw_ui_1/apply-reward" &&
              JSON.parse(a.body || "{}").code === "YL-ALT-7K2M"
          ),
        JSON.stringify({ afterApply1, actions: s37.seen.subActions })
      );

      await s37.page.click('.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-reward-btn');
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector(
            '.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-reward-redeem-btn'
          )
        )
      );
      await s37.page.click(
        '.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-reward-redeem-btn'
      );
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector(
            '.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-reward-confirm:not([hidden])'
          )
        )
      );
      await s37.page.click(
        '.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-reward-confirm-btn'
      );
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-discount')
        )
      );
      const afterRedeemApply = await s37.page.evaluate(() => {
        const c2 = document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_2"]');
        return {
          discText: c2?.querySelector(".orders-sub-discount")?.textContent?.trim() || "",
          btnDisabled: Boolean(c2?.querySelector(".orders-sub-reward-btn")?.disabled)
        };
      });
      check(
        "Scenario 37: Redeem 100 Alt-Points & apply mints code via /api/loyalty/redeem and applies it via /apply-reward",
        s37.seen.loyaltyRedeem.length === 1 &&
          /\$5(?:\.00)? off next shipment/.test(afterRedeemApply.discText) &&
          afterRedeemApply.discText.includes("YL-MINT-5OFF") &&
          afterRedeemApply.btnDisabled &&
          s37.seen.subActions.some(
            (a) =>
              a.pathname === "/api/orders/subscriptions/sub_rw_ui_2/apply-reward" &&
              JSON.parse(a.body || "{}").code === "YL-MINT-5OFF"
          ),
        JSON.stringify({
          afterRedeemApply,
          redeems: s37.seen.loyaltyRedeem,
          actions: s37.seen.subActions
        })
      );

      await s37.page.reload({ waitUntil: "networkidle2" });
      await waitFor(s37.page, () =>
        Boolean(
          document.querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-discount')
        )
      );
      const persisted = await s37.page.evaluate(() => ({
        d1:
          document
            .querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_1"] .orders-sub-discount')
            ?.textContent?.trim() || "",
        d2:
          document
            .querySelector('.orders-sub-card[data-sub-id="sub_rw_ui_2"] .orders-sub-discount')
            ?.textContent?.trim() || ""
      }));
      check(
        "Scenario 37: applied discounts persist across page reload",
        persisted.d1.includes("YL-ALT-7K2M") && persisted.d2.includes("YL-MINT-5OFF"),
        JSON.stringify(persisted)
      );
      check(
        "Scenario 37 has zero uncaught page errors",
        s37.pageErrors.length === 0,
        s37.pageErrors.join(" | ")
      );
      await s37.context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${"=".repeat(50)}`);
  console.log(`${passed} checks passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
  if (passed === 0) {
    console.error("No checks ran.");
    process.exit(1);
  }
  console.log("All good.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

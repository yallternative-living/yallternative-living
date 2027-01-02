/**
 * @fileoverview Browser integration test for Sveltia CMS live preview template
 * and the integrated Orders & Fulfillment workspace inside /admin/.
 *
 * Verifies that:
 * 1. Sveltia CMS loads admin/index.html with preview-templates.js and fulfillment.js
 *    cleanly without CSP or runtime errors.
 * 2. Signed-out clicks open the integrated workspace with 0 API calls, set
 *    background siblings `inert`, trap Tab focus inside the dialog, and close
 *    cleanly on Escape.
 * 3. Real epoch-millisecond `orders.created` timestamps render valid 4-digit years
 *    (regression guard against multiplying ms by 1000 into year 57,876).
 * 4. Friendly inline validation catches bare tracking numbers instead of https:// links.
 * 5. Both PaymentIntent orders and $0 (payment_intent: null) orders fulfill cleanly,
 *    and signing out mid-flight aborts/discards late API responses so customer PII
 *    never re-paints onto the signed-out screen.
 * 6. Visiting legacy /admin/fulfillment.html redirects cleanly to /admin/?panel=fulfillment.
 */

const { launchBrowser } = require("./lib/puppeteer-launch.js");
const path = require("path");
const { startStaticServer } = require("./serve.js");
const { installGitHubMock, readAdminCsp } = require("./lib/cms-github-mock.js");

const ROOT_DIR = path.resolve(__dirname, "..");

let server;
let browser;

const apiLog = {
  listCalls: 0,
  fulfillCalls: [],
  inventorySetCalls: [],
  githubRefCalls: 0,
  githubDispatchCalls: []
};

let mockInventory = [
  {
    productId: "sleep-salve",
    name: "Sleep Salve",
    onHand: 0,
    reserved: 0,
    available: 0,
    restockWaiting: 3,
    updatedAt: 1764200000000
  },
  {
    productId: "hand-scrub",
    name: "Hand Scrub",
    onHand: 14,
    reserved: 1,
    available: 13,
    restockWaiting: 0,
    updatedAt: 1764200000000
  }
];
const mockRestockSummary = [
  { productId: "sleep-salve", name: "Sleep Salve", waiting: 3, tracked: true },
  {
    productId: "untracked-balm",
    name: "Untracked <img src=x onerror=alert(1)>",
    waiting: 2,
    tracked: false
  }
];

let mockPendingRefs = [
  { ref: "refs/heads/cms/products/beard-salve", object: { sha: "1111111" } },
  { ref: "refs/heads/cms/products/shea-butter", object: { sha: "2222222" } },
  { ref: "refs/heads/cms/products/sleep-salve", object: { sha: "3333333" } }
];
let mockWorkflowRuns = [];

let listDelayMs = 0;

let mockOrders = [
  {
    session_id: "cs_live_a1b2c3_order1",
    payment_intent: "pi_3MockOrderOne111",
    email: "buyer+<b>xss</b>@example.com",
    // Real D1 epoch milliseconds (2025-11-26) — guards against ms * 1000 bug!
    created: 1764200000000,
    amount_total: 4200,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Frankincense Salve", variant: "2 oz", quantity: 2 }])
  },
  {
    session_id: "cs_live_zero_gc_order2",
    payment_intent: null,
    email: "giftcard@example.com",
    created: 1764210000000,
    amount_total: 0,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Lavender Soak", quantity: 1 }])
  }
];

// The Copy Market Post step is served this calendar instead of the real
// events.json. It used to assert on a real market by name ("Uncommon Holiday
// Market", 5-6 December 2026) and so failed for good the day that market
// passed. The fixture's date is always a month ahead of the run.
let eventsFixture = null;
function futureMarketFixture() {
  const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const iso = d.toISOString().slice(0, 10);
  return {
    upcoming: [
      {
        id: "fixture-night-market-" + iso,
        date: iso,
        dateLabel: "Fixture date · Saturday, 5pm–9pm",
        name: "Fixture Night Market",
        type: "Night Market",
        location: "Landrum, SC",
        venue: "Fixture Hall",
        address: "1 Fixture St",
        emoji: "🌙",
        note: "Test fixture."
      }
    ],
    past: []
  };
}

function startServer() {
  const adminCsp = readAdminCsp(ROOT_DIR);
  return startStaticServer({
    root: ROOT_DIR,
    headers: (info) =>
      info.pathname.startsWith("/admin") ? { "Content-Security-Policy": adminCsp } : {},
    onRequest(req, res, ctx) {
      if (ctx.pathname === "/assets/data/events.json" && eventsFixture) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(eventsFixture));
        return true;
      }
      if (ctx.pathname === "/api/unfulfilled-orders" && req.method === "GET") {
        apiLog.listCalls += 1;
        const auth = req.headers.authorization || "";
        const respond = () => {
          if (auth !== "Bearer gho_test_valid_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Sign in to the CMS with GitHub first." }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ orders: mockOrders, truncated: false }));
        };
        if (listDelayMs > 0) {
          setTimeout(respond, listDelayMs);
        } else {
          respond();
        }
        return true;
      }
      if (ctx.pathname === "/api/fulfill-order" && req.method === "POST") {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk;
        });
        req.on("end", () => {
          const auth = req.headers.authorization || "";
          let body = {};
          try {
            body = JSON.parse(raw || "{}");
          } catch (_) {
            body = {};
          }
          apiLog.fulfillCalls.push({ auth, body });
          if (auth !== "Bearer gho_test_valid_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Unauthorized" }));
            return;
          }
          mockOrders = mockOrders.filter((o) =>
            body.payment_intent
              ? o.payment_intent !== body.payment_intent
              : o.session_id !== body.session_id
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true }));
        });
        return true;
      }
      if (ctx.pathname === "/api/fulfillment/inventory" && req.method === "GET") {
        if ((req.headers.authorization || "") !== "Bearer gho_test_valid_token") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return true;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ inventory: mockInventory, restockSummary: mockRestockSummary }));
        return true;
      }
      if (ctx.pathname === "/api/fulfillment/inventory" && req.method === "POST") {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk;
        });
        req.on("end", () => {
          let body = {};
          try {
            body = JSON.parse(raw || "{}");
          } catch (_) {
            body = {};
          }
          apiLog.inventorySetCalls.push(body);
          const item = mockInventory.find((x) => x.productId === body.productId);
          const onHand = Number(body.onHand) || 0;
          const reserved = item ? item.reserved : 0;
          const available = Math.max(0, onHand - reserved);
          if (item) {
            item.onHand = onHand;
            item.available = available;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              productId: body.productId,
              onHand,
              reserved,
              available,
              updatedAt: Date.now()
            })
          );
        });
        return true;
      }
      if (
        ctx.pathname ===
          "/mock-github/repos/yallternative-living/yallternative-living/git/matching-refs/heads/cms/" &&
        req.method === "GET"
      ) {
        apiLog.githubRefCalls += 1;
        if ((req.headers.authorization || "") !== "Bearer gho_test_valid_token") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Bad credentials" }));
          return true;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(mockPendingRefs));
        return true;
      }
      if (
        ctx.pathname ===
          "/mock-github/repos/yallternative-living/yallternative-living/actions/workflows/cms-publish.yml/runs" &&
        req.method === "GET"
      ) {
        if ((req.headers.authorization || "") !== "Bearer gho_test_valid_token") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Bad credentials" }));
          return true;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ workflow_runs: mockWorkflowRuns }));
        return true;
      }
      if (
        ctx.pathname ===
          "/mock-github/repos/yallternative-living/yallternative-living/dispatches" &&
        req.method === "POST"
      ) {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk;
        });
        req.on("end", () => {
          let body;
          try {
            body = JSON.parse(raw || "{}");
          } catch (_) {
            body = {};
          }
          apiLog.githubDispatchCalls.push({
            auth: req.headers.authorization || "",
            body
          });
          if ((req.headers.authorization || "") !== "Bearer gho_test_valid_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: "Bad credentials" }));
            return;
          }
          mockWorkflowRuns = [
            { status: "in_progress", conclusion: null, created_at: new Date().toISOString() }
          ];
          res.writeHead(204);
          res.end();
        });
        return true;
      }
      return false;
    }
  }).then((s) => {
    server = s;
    return s;
  });
}

async function run() {
  console.log("Starting Sveltia CMS Live Preview & Unified Fulfillment Browser Test...");
  await startServer();
  const port = server.address().port;

  const errors = [];
  try {
    browser = await launchBrowser();

    const page = await browser.newPage();
    await page.setRequestInterception(true);
    installGitHubMock(page, [], { rootDir: ROOT_DIR });
    await page.evaluateOnNewDocument((serverPort) => {
      window.__YL_GITHUB_API_BASE__ = `http://localhost:${serverPort}/mock-github`;
      window.__YL_TEST_CMS_LISTENERS__ = { preSave: [], postSave: [] };
      let cmsRef;
      Object.defineProperty(window, "CMS", {
        configurable: true,
        enumerable: true,
        get() {
          return cmsRef;
        },
        set(val) {
          cmsRef = val;
          if (val && typeof val.registerEventListener === "function" && !val.__ylTestWrapped) {
            const orig = val.registerEventListener.bind(val);
            val.registerEventListener = function (listener) {
              if (listener && listener.name && typeof listener.handler === "function") {
                if (!window.__YL_TEST_CMS_LISTENERS__[listener.name]) {
                  window.__YL_TEST_CMS_LISTENERS__[listener.name] = [];
                }
                window.__YL_TEST_CMS_LISTENERS__[listener.name].push(listener.handler);
              }
              return orig(listener);
            };
            val.__ylTestWrapped = true;
          }
        }
      });
    }, port);
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(`Console Error: ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      errors.push(`Page Error: ${err.message}`);
    });

    console.log("  Navigating to /admin/index.html...");
    await page.goto(`http://localhost:${port}/admin/index.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });

    // 1. Verify Sveltia CMS globals, shared markdown parser, and all 8 preview templates
    const registration = await page.evaluate(() => ({
      hasCMS: typeof window.CMS !== "undefined",
      hasCreateClass: typeof window.createClass === "function",
      hasH: typeof window.h === "function",
      hasUtils: typeof window.YL_UTILS === "object" && window.YL_UTILS !== null,
      hasMarkdownParse:
        typeof window.YL_MARKDOWN === "object" &&
        typeof window.YL_MARKDOWN.parseMarkdown === "function",
      previewKeys: window.YL_CMS_PREVIEWS
        ? [
            "products",
            "journal",
            "storeConfig",
            "events",
            "reviews",
            "content",
            "quiz",
            "wholesale",
            "socialFeed"
          ].filter((k) => typeof window.YL_CMS_PREVIEWS[k] === "function")
        : []
    }));
    if (
      !registration.hasCMS ||
      !registration.hasCreateClass ||
      !registration.hasH ||
      !registration.hasUtils ||
      !registration.hasMarkdownParse ||
      registration.previewKeys.length !== 9
    ) {
      throw new Error(`Missing expected CMS/preview globals: ${JSON.stringify(registration)}`);
    }
    console.log(
      "  ✓ Sveltia CMS globals, shared YL_MARKDOWN.parseMarkdown, and all 9 preview templates present"
    );

    // 1b. Render all 9 preview templates in both Dark and Light themes using real React/Sveltia h()
    const previewRenderCheck = await page.evaluate(async () => {
      // Wait briefly for catalog-config.json & products.json fetch to settle
      await new Promise((r) => setTimeout(r, 200));
      const previews = window.YL_CMS_PREVIEWS;
      const samples = {
        products: {
          name: "Backroad Recovery Soak",
          category: "soaks",
          price: 16,
          sale: { price: 12, label: "Spring Sale" },
          tags: ["vegan", "bestseller"],
          variants: {
            name: "Size",
            options: [
              { label: "10 oz", priceDelta: 0, stock: 0 },
              { label: "20 oz", priceDelta: 6, stock: 3 }
            ]
          },
          scentProfile: { top: "Peppermint", intensity: "Strong", intensityScore: 4 },
          usageGuide: { howToApply: "Add to warm tub." }
        },
        journal: {
          title: "Botanical Notes",
          date: "2026-12-01",
          featuredProductId: "sleep-salve",
          content: "Mix _lavender_ and __shea__.\n\n***\n\n+ Step one"
        },
        storeConfig: {
          shop: { name: "Y'allternative Living", rating: 4.9, reviewCount: 35 },
          categories: [{ id: "soaks", label: "Soaks" }],
          bundles: [
            {
              id: "fixture-savings-bundle",
              name: "Fixture Savings Bundle",
              price: 40,
              discountPercent: 10,
              productIds: ["fixture-salve-a", "fixture-scrub-b", "fixture-spray-c"]
            }
          ]
        },
        events: {
          upcoming: [{ name: "Night Market", dateLabel: "May 1", location: "Landrum, SC" }]
        },
        reviews: {
          reviews: [
            {
              name: "Valerie",
              productId: "fixture-salve-a",
              variant: "2 oz",
              helpfulCount: 7,
              rating: 5,
              date: "2026-04-12",
              text: "Amazing salve!",
              verifiedBuyer: true,
              ownerReply: "Thank you so much, Valerie!"
            },
            {
              name: "Jordan",
              productId: "fixture-salve-a",
              variant: "Scent: Lavender",
              helpfulCount: -2,
              rating: 5,
              date: "2026-03-08",
              text: "Fast shipping and smells incredible!",
              verifiedBuyer: false,
              orderRef: "ORD-2026-001"
            },
            {
              name: "Alex",
              variant: "   ",
              rating: 4,
              date: "2026-02-30",
              text: "Picked up at the market.",
              verifiedBuyer: false,
              orderRef: "   "
            }
          ]
        },
        content: {
          site: {
            announcement: {
              enabled: true,
              text: "Free shipping $40+",
              accent: "whiskey",
              link: "shop.html"
            },
            seasonalNotice: {
              enabled: true,
              text: "Holiday cutoff Dec 18",
              link: "events.html",
              showInHeader: true,
              showInCart: true
            },
            logoDesktop: "assets/img/logo.png",
            logoMobile: "assets/img/logo.png",
            logoMobileAlt: "Mobile logo alt",
            ogImage: "assets/img/og-image.jpg",
            ogImageAlt: "Social share preview"
          },
          home: {
            heroTitle: "Self-Care For Bold Hearts",
            featureImage: "assets/img/shea-butter.jpg",
            featureImageAlt: "Small batch shea butter",
            discovery: {
              eyebrow: "Browse The Apothecary",
              title: "Shop by Category",
              text: "Jump straight to the shelf you need.",
              vibeScentLabel: "Browse by Vibe & Scent:"
            },
            quizBanner: {
              eyebrow: "Apothecary Matchmaker",
              title: "Find Your Custom Self-Care Match",
              text: "Answer 4 quick questions to match you.",
              buttonText: "Take the Quiz"
            }
          }
        },
        quiz: {
          title: "Find Your Match",
          questions: [{ title: "Step 1", options: [{ label: "Gothic Calm" }] }]
        },
        wholesale: {
          eyebrow: "Stockist Partnership",
          heroTitle: "Stock Y'allternative Living in Your Shop",
          heroIntro: "Handmade small-batch botanical salves and mineral soaks.",
          termsTitle: "Wholesale Program Terms",
          openingMinimum: "$200",
          reorderMinimum: "$100",
          wholesaleMargin: "50% off MSRP",
          marginTiers: [{ tier: "$200–$400", margin: "50% off MSRP" }],
          leadTime: "5 to 7 business days",
          testerPolicy: "1 free tester per 6-unit case",
          shippingTerms: "Ships from Landrum, SC.",
          responseTime: "Replies within two business days.",
          wholesaleEmail: "wholesale@yallternativeliving.com",
          bestsellersEyebrow: "Shelf Staples",
          bestsellersTitle: "Wholesale-Ready Bestsellers",
          featuredProducts: [{ id: "frankincense-salve", casePack: "6-pack" }],
          formEyebrow: "New Account Inquiry",
          formTitle: "Apply for a Stockist Account",
          formIntro: "Share a few details about your shop.",
          supportEyebrow: "Apothecary Desk",
          supportTitle: "Direct Wholesale Support",
          supportIntro: "Handled in-house in Landrum, SC."
        },
        socialFeed: {
          posts: [{ image: "assets/img/shea-butter.jpg", caption: "Fresh batch!", handle: "@yall" }]
        }
      };

      const getChildren = (node) => {
        if (!node || typeof node !== "object") return [];
        const raw =
          node.props && node.props.children !== undefined ? node.props.children : node.children;
        return Array.isArray(raw) ? raw : raw !== undefined && raw !== null ? [raw] : [];
      };
      const collectText = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return "";
        if (typeof node === "string" || typeof node === "number") return String(node);
        if (Array.isArray(node)) return node.map(collectText).join(" ");
        return getChildren(node).map(collectText).join(" ");
      };
      const findByClass = (node, className, acc = []) => {
        if (!node || typeof node !== "object") return acc;
        if (Array.isArray(node)) {
          node.forEach((n) => findByClass(n, className, acc));
          return acc;
        }
        const cls = (node.props && node.props.className) || "";
        if (typeof cls === "string" && cls.split(/\s+/).includes(className)) {
          acc.push(node);
        }
        getChildren(node).forEach((child) => findByClass(child, className, acc));
        return acc;
      };
      const checkReviewsTree = (tree) => {
        const cards = findByClass(tree, "cms-review-card");
        const cardTexts = cards.map(collectText);
        const fullText = collectText(tree);
        const replyLabels = findByClass(tree, "cms-owner-reply-label");
        const card0Tags = cards[0] ? findByClass(cards[0], "review-variant-tag") : [];
        const card1Tags = cards[1] ? findByClass(cards[1], "review-variant-tag") : [];
        const card2Tags = cards[2] ? findByClass(cards[2], "review-variant-tag") : [];
        const helpfulBadges = findByClass(tree, "cms-review-helpful-badge");
        return (
          cards.length === 3 &&
          cardTexts[0].includes("Verified Buyer") &&
          cardTexts[0].includes("Apr 2026") &&
          card0Tags.length === 1 &&
          collectText(card0Tags[0]).trim() === "Size: 2 oz" &&
          cardTexts[1].includes("Verified Buyer") &&
          cardTexts[1].includes("Mar 2026") &&
          card1Tags.length === 1 &&
          collectText(card1Tags[0]).trim() === "Scent: Lavender" &&
          !cardTexts[2].includes("Verified Buyer") &&
          card2Tags.length === 0 &&
          helpfulBadges.length === 3 &&
          collectText(helpfulBadges[0]).trim() === "Helpful (7)" &&
          collectText(helpfulBadges[1]).trim() === "Helpful (0)" &&
          collectText(helpfulBadges[2]).trim() === "Helpful (0)" &&
          !fullText.includes("ORD-2026-001") &&
          !fullText.includes("2026-04-12") &&
          !fullText.includes("2026-03-08") &&
          !fullText.includes("2026-02-30") &&
          !fullText.includes("Savanna replied:") &&
          replyLabels.length === 1 &&
          replyLabels[0].type === "p" &&
          collectText(replyLabels[0]).trim() === "Reply from Savanna"
        );
      };
      const extractTreeText = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return "";
        if (typeof node === "string" || typeof node === "number") return String(node);
        if (Array.isArray(node)) return node.map(extractTreeText).join("");
        if (node && node.props && node.props.children !== undefined) {
          return extractTreeText(node.props.children);
        }
        return "";
      };

      const results = {};
      let storeConfigBundleText = "";
      for (const [key, data] of Object.entries(samples)) {
        if (key === "storeConfig") {
          previews.setCatalogData({
            products: [
              { id: "fixture-salve-a", name: "Fixture Salve", price: 18 },
              { id: "fixture-scrub-b", name: "Fixture Scrub", price: 14 },
              { id: "fixture-spray-c", name: "Fixture Spray", price: 12 }
            ]
          });
        } else if (key === "reviews") {
          previews.setCatalogData({
            products: [
              {
                id: "fixture-salve-a",
                name: "Fixture Salve",
                price: 18,
                variants: { name: "Size" }
              }
            ]
          });
        }
        const Comp = previews[key];
        const inst = new Comp({ entry: { data } });
        if (typeof inst.componentDidMount === "function") inst.componentDidMount();
        const darkTree = inst.render();
        if (key === "storeConfig") {
          storeConfigBundleText = extractTreeText(darkTree);
        }
        inst.state = Object.assign({}, inst.state, { previewTheme: "light" });
        const lightTree = inst.render();
        if (typeof inst.componentWillUnmount === "function") inst.componentWillUnmount();
        results[key] = {
          darkOk:
            Boolean(
              darkTree && darkTree.props && darkTree.props["data-preview-theme"] === "dark"
            ) &&
            (key !== "reviews" || checkReviewsTree(darkTree)),
          lightOk:
            Boolean(
              lightTree && lightTree.props && lightTree.props["data-preview-theme"] === "light"
            ) &&
            (key !== "reviews" || checkReviewsTree(lightTree))
        };
      }
      const ProductComp = previews.products;
      const variantInst = new ProductComp({
        entry: {
          data: {
            name: "Rainbow Stag Tank",
            category: "apparel",
            price: 28,
            stock: 4,
            variants: {
              name: "Size",
              options: [
                { label: "S", priceDelta: 0, stock: 8 },
                { label: "M", priceDelta: 0, stock: 3 }
              ]
            }
          }
        }
      });
      if (typeof variantInst.componentDidMount === "function") variantInst.componentDidMount();
      const wellStockedText = extractTreeText(variantInst.render());
      variantInst.state = Object.assign({}, variantInst.state, { selectedVariantIndex: 1 });
      const lowStockVariantText = extractTreeText(variantInst.render());
      variantInst.state = Object.assign({}, variantInst.state, { selectedVariantIndex: 0 });
      const backToWellStockedText = extractTreeText(variantInst.render());
      if (typeof variantInst.componentWillUnmount === "function") {
        variantInst.componentWillUnmount();
      }

      const sharedStockInst = new ProductComp({
        entry: {
          data: {
            name: "Shared Stock Tank",
            category: "apparel",
            price: 26,
            stock: 4,
            variants: {
              name: "Size",
              options: [
                { label: "S", priceDelta: 0 },
                { label: "M", priceDelta: 0 }
              ]
            }
          }
        }
      });
      if (typeof sharedStockInst.componentDidMount === "function") {
        sharedStockInst.componentDidMount();
      }
      const sharedStockText = extractTreeText(sharedStockInst.render());
      if (typeof sharedStockInst.componentWillUnmount === "function") {
        sharedStockInst.componentWillUnmount();
      }

      // Preview parity checks: unscented 0/5 meter, gallery per-photo alt cycling,
      // journal hero alt, formatted dates, and featured product CTA buttons
      const findNodes = (node, pred, acc = []) => {
        if (!node || typeof node !== "object") return acc;
        if (Array.isArray(node)) {
          node.forEach((n) => findNodes(n, pred, acc));
          return acc;
        }
        if (pred(node)) acc.push(node);
        getChildren(node).forEach((child) => findNodes(child, pred, acc));
        return acc;
      };

      const unscentedInst = new ProductComp({
        entry: {
          data: {
            name: "Unscented Miracle Balm",
            image: "assets/img/shea-butter.jpg",
            imageAlt: "Main balm jar",
            images: [
              { photo: "assets/img/logo.png", alt: "Close-up balm texture" },
              { photo: "assets/img/og-image.jpg", alt: "" }
            ],
            scentProfile: { intensityScore: 0 }
          }
        }
      });
      const uTree0 = unscentedInst.render();
      const uImg0 = findNodes(uTree0, (n) => n.type === "img")[0];
      const uDots = findNodes(uTree0, (n) =>
        ((n.props && n.props.className) || "").split(/\s+/).includes("cms-intensity-dot")
      );
      const uFilledDots = uDots.filter((n) =>
        ((n.props && n.props.className) || "").split(/\s+/).includes("is-filled")
      );
      const uText = extractTreeText(uTree0);

      unscentedInst.state = Object.assign({}, unscentedInst.state, { activeImageIndex: 1 });
      const uImg1 = findNodes(unscentedInst.render(), (n) => n.type === "img")[0];
      unscentedInst.state = Object.assign({}, unscentedInst.state, { activeImageIndex: 2 });
      const uImg2 = findNodes(unscentedInst.render(), (n) => n.type === "img")[0];

      const JournalComp = previews.journal;
      previews.setCatalogData({
        products: [
          {
            id: "yallternative-gift-card",
            name: "Gift Card",
            category: "gift-cards",
            price: 25
          },
          { id: "soon-item", name: "Soon Salve", category: "salves", price: 18, comingSoon: true },
          { id: "sold-item", name: "Sold Salve", category: "salves", price: 18, stock: 0 },
          { id: "live-item", name: "Live Salve", category: "salves", price: 18, stock: 5 }
        ]
      });
      const renderJournalCta = (featuredProductId, extraData = {}) => {
        const jInst = new JournalComp({
          entry: {
            data: Object.assign(
              {
                title: "Parity Journal Post",
                date: "2026-12-01",
                image: "assets/img/shea-butter.jpg",
                featuredProductId,
                content: "Body copy."
              },
              extraData
            )
          }
        });
        const jTree = jInst.render();
        const hero = findNodes(jTree, (n) =>
          ((n.props && n.props.className) || "").split(/\s+/).includes("cms-journal-hero")
        )[0];
        const cta = findNodes(jTree, (n) =>
          ((n.props && n.props.className) || "").split(/\s+/).includes("cms-preview-inert-btn")
        )[0];
        return {
          heroAlt: hero && hero.props ? hero.props.alt : null,
          ctaText: cta ? extractTreeText(cta) : null,
          fullText: extractTreeText(jTree)
        };
      };
      const jLive = renderJournalCta("live-item");
      const jGift = renderJournalCta("yallternative-gift-card", {
        imageAlt: "Custom journal cover"
      });
      const jSoon = renderJournalCta("soon-item");
      const jSold = renderJournalCta("sold-item");

      return {
        results,
        storeConfigBundleText,
        variantStockCheck: {
          wellStockedHasBadge: wellStockedText.includes("Only "),
          lowStockHasOnly3: lowStockVariantText.includes("Only 3 left"),
          backToWellStockedHasBadge: backToWellStockedText.includes("Only "),
          sharedStockHasOnly4: sharedStockText.includes("Only 4 left")
        },
        parityCheck: {
          unscentedLabelOk: uText.includes("Intensity: Unscented (0/5)"),
          unscentedNoteOk: uText.includes(
            "Naturally unscented and free from added essential oils or synthetic fragrances. Perfect for sensitive skin."
          ),
          unscentedDotCount: uDots.length,
          unscentedFilledCount: uFilledDots.length,
          galleryAlts: [
            uImg0 && uImg0.props.alt,
            uImg1 && uImg1.props.alt,
            uImg2 && uImg2.props.alt
          ],
          journalBlankHeroAlt: jLive.heroAlt,
          journalCustomHeroAlt: jGift.heroAlt,
          journalFormattedDateOk: jLive.fullText.includes("Published on December 1, 2026"),
          journalCtas: {
            live: jLive.ctaText,
            gift: jGift.ctaText,
            soon: jSoon.ctaText,
            sold: jSold.ctaText
          }
        }
      };
    });
    const failedTemplates = Object.entries(previewRenderCheck.results).filter(
      ([, r]) => !r.darkOk || !r.lightOk
    );
    if (failedTemplates.length > 0) {
      throw new Error(`Preview template render check failed: ${JSON.stringify(failedTemplates)}`);
    }
    if (
      !previewRenderCheck.storeConfigBundleText.includes("$40.00") ||
      !previewRenderCheck.storeConfigBundleText.includes("Save 9%") ||
      previewRenderCheck.storeConfigBundleText.includes("Save 10%")
    ) {
      throw new Error(
        `StoreConfigPreview bundle savings mismatch in browser preview: ${previewRenderCheck.storeConfigBundleText}`
      );
    }
    const vsc = previewRenderCheck.variantStockCheck;
    if (
      vsc.wellStockedHasBadge ||
      !vsc.lowStockHasOnly3 ||
      vsc.backToWellStockedHasBadge ||
      !vsc.sharedStockHasOnly4
    ) {
      throw new Error(
        `ProductPreview variant stock threshold mismatch in browser preview: ${JSON.stringify(vsc)}`
      );
    }
    const pc = previewRenderCheck.parityCheck;
    if (
      !pc.unscentedLabelOk ||
      !pc.unscentedNoteOk ||
      pc.unscentedDotCount !== 5 ||
      pc.unscentedFilledCount !== 0 ||
      JSON.stringify(pc.galleryAlts) !==
        JSON.stringify(["Main balm jar", "Close-up balm texture", "Unscented Miracle Balm"]) ||
      pc.journalBlankHeroAlt !== "" ||
      pc.journalCustomHeroAlt !== "Custom journal cover" ||
      !pc.journalFormattedDateOk ||
      pc.journalCtas.live !== "+ Add to Cart" ||
      pc.journalCtas.gift !== "Configure Card" ||
      pc.journalCtas.soon !== "Coming Soon" ||
      pc.journalCtas.sold !== "Sold Out"
    ) {
      throw new Error(
        `Product/Journal preview parity mismatch in browser preview: ${JSON.stringify(pc)}`
      );
    }
    console.log(
      "  ✓ All 9 CMS preview templates render cleanly in Dark and Light themes (including computed bundle savings and variant stock badges)"
    );

    // 1b. ContentPreview parity: all 5 banner accents (with computed light/dark styles),
    // safe & rejected links, seasonal placement badges, and logoMobile/ogImage/featureImage
    const contentParityCheck = await page.evaluate(async () => {
      const previews = window.YL_CMS_PREVIEWS;
      const ContentPreview = previews.content;

      const getChildren = (node) => {
        if (!node || typeof node !== "object") return [];
        const raw =
          node.props && node.props.children !== undefined ? node.props.children : node.children;
        return Array.isArray(raw) ? raw : raw !== undefined && raw !== null ? [raw] : [];
      };
      const walk = (node, fn) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach((n) => walk(n, fn));
          return;
        }
        fn(node);
        getChildren(node).forEach((child) => walk(child, fn));
      };
      const findByClass = (tree, cls) => {
        const out = [];
        walk(tree, (n) => {
          const c = (n.props && n.props.className) || "";
          if (typeof c === "string" && c.split(/\s+/).includes(cls)) out.push(n);
        });
        return out;
      };
      const findByProp = (tree, prop, val) => {
        const out = [];
        walk(tree, (n) => {
          if (n.props && n.props[prop] !== undefined) {
            if (val === undefined || n.props[prop] === val) out.push(n);
          }
        });
        return out;
      };

      // Load assets/css/styles.css + admin/preview.css (matching CMS preview iframe registration)
      // so computed accent colors, welcome offer trigger contrast, and non-fixed pill overrides are verified.
      // Use a <link> for styles.css so relative ../fonts/ URLs resolve under /assets/fonts/.
      const storefrontStyleEl = document.createElement("link");
      storefrontStyleEl.id = "test-storefront-css";
      storefrontStyleEl.rel = "stylesheet";
      storefrontStyleEl.href = "/assets/css/styles.css";
      await new Promise((resolve, reject) => {
        storefrontStyleEl.addEventListener("load", resolve, { once: true });
        storefrontStyleEl.addEventListener("error", reject, { once: true });
        document.head.appendChild(storefrontStyleEl);
      });

      const cssText = await fetch("/admin/preview.css").then((r) => r.text());
      const styleEl = document.createElement("style");
      styleEl.id = "test-preview-css";
      styleEl.textContent = cssText;
      document.head.appendChild(styleEl);

      const host = document.createElement("div");
      host.id = "test-content-preview-host";
      document.body.appendChild(host);

      const accents = ["default", "whiskey", "moss", "lavender", "rust"];
      const accentResults = {};
      for (const accent of accents) {
        const inst = new ContentPreview({
          entry: {
            data: {
              site: {
                announcement: {
                  enabled: true,
                  text: "Accent " + accent,
                  accent,
                  link: "shop.html"
                }
              }
            }
          }
        });
        accentResults[accent] = {};
        for (const theme of ["dark", "light"]) {
          inst.state = Object.assign({}, inst.state, { previewTheme: theme });
          const tree = inst.render();
          const banner = findByClass(tree, "cms-banner-announcement")[0];
          const cls = (banner && banner.props && banner.props.className) || "";
          const dataAccent = banner && banner.props && banner.props["data-banner-accent"];
          const links = findByProp(banner, "data-banner-link", "/shop.html");

          host.innerHTML = "";
          const wrap = document.createElement("div");
          wrap.className = "cms-preview-wrapper";
          wrap.setAttribute("data-preview-theme", theme);
          const bar = document.createElement("div");
          bar.className = cls;
          bar.textContent = "Accent " + accent;
          wrap.appendChild(bar);
          host.appendChild(wrap);
          const cs = window.getComputedStyle(bar);

          accentResults[accent][theme] = {
            classOk:
              accent === "default"
                ? !cls.includes("announcement-accent-")
                : cls.includes("announcement-accent-" + accent),
            attrOk: accent === "default" ? dataAccent === undefined : dataAccent === accent,
            linkOk: links.length === 1,
            bg: cs.backgroundColor,
            color: cs.color
          };
        }
      }

      // Welcome offer triggers: dark & light computed styles + non-fixed inline pill override
      const welcomeInst = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: {
                enabled: true,
                text: "Free shipping over $40",
                accent: "default"
              },
              welcomeOffer: {
                enabled: true,
                announcementLabel: "Claim 10% Off",
                pillLabel: "Save 10%"
              }
            }
          }
        }
      });
      const welcomeResults = {};
      for (const theme of ["dark", "light"]) {
        welcomeInst.state = Object.assign({}, welcomeInst.state, { previewTheme: theme });
        const tree = welcomeInst.render();
        const banner = findByClass(tree, "cms-banner-announcement")[0];
        const bannerBtn = banner ? findByClass(banner, "announcement-welcome-btn")[0] : null;
        const pill = findByClass(tree, "yl-welcome-pill")[0];
        const pillTrigger = pill ? findByClass(pill, "yl-welcome-pill-trigger")[0] : null;
        const pillDismiss = pill ? findByClass(pill, "yl-welcome-pill-dismiss")[0] : null;

        host.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.className = "cms-preview-wrapper";
        wrap.setAttribute("data-preview-theme", theme);

        const barEl = document.createElement("div");
        barEl.className = "cms-banner-bar cms-banner-announcement";
        const btnEl = document.createElement("span");
        btnEl.className = "announcement-welcome-btn";
        btnEl.textContent = "Claim 10% Off";
        barEl.appendChild(btnEl);
        wrap.appendChild(barEl);

        const pillWrap = document.createElement("div");
        pillWrap.className = "cms-welcome-pill-preview";
        const pillEl = document.createElement("div");
        pillEl.className = "yl-welcome-pill";
        const trigEl = document.createElement("span");
        trigEl.className = "yl-welcome-pill-trigger";
        trigEl.textContent = "Save 10%";
        const dismissEl = document.createElement("span");
        dismissEl.className = "yl-welcome-pill-dismiss";
        dismissEl.textContent = "×";
        pillEl.appendChild(trigEl);
        pillEl.appendChild(dismissEl);
        pillWrap.appendChild(pillEl);
        wrap.appendChild(pillWrap);
        host.appendChild(wrap);

        const btnCs = window.getComputedStyle(btnEl);
        const pillCs = window.getComputedStyle(pillEl);
        const trigCs = window.getComputedStyle(trigEl);
        const dismissCs = window.getComputedStyle(dismissEl);

        welcomeResults[theme] = {
          vdomOk: Boolean(bannerBtn && pill && pillTrigger && pillDismiss),
          btnBg: btnCs.backgroundColor,
          btnColor: btnCs.color,
          pillPosition: pillCs.position,
          pillDisplay: pillCs.display,
          pillBg: pillCs.backgroundColor,
          pillBorder: pillCs.borderColor,
          triggerColor: trigCs.color,
          dismissColor: dismissCs.color
        };
      }

      const disabledWelcomeTree = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: { enabled: true, text: "Banner only" },
              welcomeOffer: { enabled: false, announcementLabel: "Off", pillLabel: "Off" }
            }
          }
        }
      }).render();
      const welcomeDisabledOk =
        findByClass(disabledWelcomeTree, "announcement-welcome-btn").length === 0 &&
        findByClass(disabledWelcomeTree, "yl-welcome-pill").length === 0 &&
        findByProp(disabledWelcomeTree, "data-welcome-offer-state", "hidden").length === 1;

      // Unsafe links + inactive seasonal placement + brand & story images (blank story copy)
      const fullInst = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: {
                enabled: true,
                text: "Unsafe link check",
                accent: "bogus",
                link: "javascript:alert(1)"
              },
              seasonalNotice: {
                enabled: true,
                text: "Paused notice",
                link: "data:text/html,x",
                showInHeader: false,
                showInCart: false
              },
              logoDesktop: "assets/img/logo.png",
              logoMobile: "assets/img/logo.png",
              logoMobileAlt: "Mobile logo alt",
              ogImage: "assets/img/og-image.jpg",
              ogImageAlt: "Social share preview"
            },
            home: {
              heroTitle: "Bold Hearts",
              featureImage: "assets/img/shea-butter.jpg",
              featureImageAlt: "Small batch shea butter"
            }
          }
        }
      });
      const fullTree = fullInst.render();
      const unsafeLinkCount = findByClass(fullTree, "cms-banner-link").length;
      const inactivePills = findByProp(fullTree, "data-seasonal-placement", "none");
      const mobileMedia = findByProp(fullTree, "data-brand-media", "logoMobile");
      const ogMedia = findByProp(fullTree, "data-brand-media", "ogImage");
      const storyMedia = findByProp(fullTree, "data-home-media", "featureImage");

      // Active header + cart placement badges
      const activeSeasonalTree = new ContentPreview({
        entry: {
          data: {
            site: {
              seasonalNotice: {
                enabled: true,
                text: "Active notice",
                link: "events.html",
                showInHeader: true,
                showInCart: true
              }
            }
          }
        }
      }).render();
      const activePlacements = findByProp(activeSeasonalTree, "data-seasonal-placement").map(
        (n) => n.props["data-seasonal-placement"]
      );

      storefrontStyleEl.remove();
      styleEl.remove();
      host.remove();

      return {
        accentResults,
        welcomeResults,
        welcomeDisabledOk,
        unsafeLinkCount,
        inactiveCount: inactivePills.length,
        activePlacements,
        mobileOk: mobileMedia.length === 1,
        ogOk: ogMedia.length === 1,
        storyOk: storyMedia.length === 1 && storyMedia[0].props.alt === "Small batch shea butter"
      };
    });

    for (const accent of ["default", "whiskey", "moss", "lavender", "rust"]) {
      for (const theme of ["dark", "light"]) {
        const r = contentParityCheck.accentResults[accent][theme];
        if (!r.classOk || !r.attrOk || !r.linkOk) {
          throw new Error(
            `ContentPreview accent ${accent} (${theme}) check failed: ${JSON.stringify(r)}`
          );
        }
      }
    }
    if (
      contentParityCheck.accentResults.whiskey.dark.bg ===
      contentParityCheck.accentResults.whiskey.light.bg
    ) {
      throw new Error(
        `ContentPreview whiskey accent must adapt between dark and light themes: ${JSON.stringify(contentParityCheck.accentResults.whiskey)}`
      );
    }
    if (
      contentParityCheck.accentResults.default.dark.bg ===
        contentParityCheck.accentResults.moss.dark.bg ||
      contentParityCheck.accentResults.moss.dark.bg ===
        contentParityCheck.accentResults.lavender.dark.bg ||
      contentParityCheck.accentResults.lavender.dark.bg ===
        contentParityCheck.accentResults.rust.dark.bg
    ) {
      throw new Error(
        `ContentPreview banner accents must render distinct background colors: ${JSON.stringify(contentParityCheck.accentResults)}`
      );
    }
    const wDark = contentParityCheck.welcomeResults.dark;
    const wLight = contentParityCheck.welcomeResults.light;
    if (
      !wDark.vdomOk ||
      !wLight.vdomOk ||
      !contentParityCheck.welcomeDisabledOk ||
      wDark.pillPosition === "fixed" ||
      wLight.pillPosition === "fixed" ||
      wDark.pillDisplay !== "inline-flex" ||
      wLight.pillDisplay !== "inline-flex" ||
      wDark.btnBg === wLight.btnBg ||
      wDark.btnColor === wLight.btnColor ||
      wDark.pillBg === wLight.pillBg ||
      wDark.triggerColor === wLight.triggerColor ||
      wDark.dismissColor === wLight.dismissColor
    ) {
      throw new Error(
        `ContentPreview welcomeOffer dark/light or inline positioning check failed: ${JSON.stringify(
          {
            dark: wDark,
            light: wLight,
            welcomeDisabledOk: contentParityCheck.welcomeDisabledOk
          }
        )}`
      );
    }
    if (
      contentParityCheck.unsafeLinkCount !== 0 ||
      contentParityCheck.inactiveCount !== 1 ||
      JSON.stringify(contentParityCheck.activePlacements) !== JSON.stringify(["header", "cart"]) ||
      !contentParityCheck.mobileOk ||
      !contentParityCheck.ogOk ||
      !contentParityCheck.storyOk
    ) {
      throw new Error(
        `ContentPreview links/placement/media browser check failed: ${JSON.stringify(contentParityCheck)}`
      );
    }
    console.log(
      "  ✓ ContentPreview verifies all 5 banner accents (dark/light CSS), welcome offer triggers, links, seasonal placement badges, and mobile/OG/story images"
    );

    // 1b-2. QuizPreview allergen filter parity (Step 4 multi-select, badges, checkboxes, exclusive badge, option icons, dark & light themes)
    const quizParityCheck = await page.evaluate(async () => {
      const previews = window.YL_CMS_PREVIEWS;
      const QuizPreview = previews.quiz;
      const quizData = await fetch("/assets/data/quiz.json").then((r) => r.json());
      const quizWithIcons = structuredClone(quizData);
      quizWithIcons.questions[0].options[0].icon = "🌙";
      quizWithIcons.questions[3].options[0].icon = "🌿";

      const getChildren = (node) => {
        if (!node || typeof node !== "object") return [];
        const raw =
          node.props && node.props.children !== undefined ? node.props.children : node.children;
        return Array.isArray(raw) ? raw : raw !== undefined && raw !== null ? [raw] : [];
      };
      const walk = (node, fn) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach((n) => walk(n, fn));
          return;
        }
        fn(node);
        getChildren(node).forEach((child) => walk(child, fn));
      };
      const findByClass = (tree, cls) => {
        const out = [];
        walk(tree, (n) => {
          const c = (n.props && n.props.className) || "";
          if (typeof c === "string" && c.split(/\s+/).includes(cls)) out.push(n);
        });
        return out;
      };
      const collectText = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return "";
        if (typeof node === "string" || typeof node === "number") return String(node);
        if (Array.isArray(node)) return node.map(collectText).join(" ");
        return getChildren(node).map(collectText).join(" ");
      };

      const cssText = await fetch("/admin/preview.css").then((r) => r.text());
      const styleEl = document.createElement("style");
      styleEl.id = "test-quiz-preview-css";
      styleEl.textContent = cssText;
      document.head.appendChild(styleEl);

      const host = document.createElement("div");
      host.id = "test-quiz-preview-host";
      document.body.appendChild(host);

      const inst = new QuizPreview({ entry: { data: quizWithIcons } });
      if (typeof inst.componentDidMount === "function") inst.componentDidMount();

      const themeResults = {};
      for (const theme of ["dark", "light"]) {
        inst.state = Object.assign({}, inst.state, { previewTheme: theme });
        const tree = inst.render();
        const steps = findByClass(tree, "cms-quiz-step");
        const step1 = steps[0];
        const step4 = steps[3];
        const step1Pills = findByClass(step1, "cms-stat-pill").map(collectText);
        const step1Icons = findByClass(step1, "cms-quiz-option-icon").map(collectText);
        const step4MultiBadges = findByClass(step4, "cms-quiz-badge-multi").map(collectText);
        const step4OptBadges = findByClass(step4, "cms-quiz-badge-optional").map(collectText);
        const step4Checkboxes = findByClass(step4, "cms-quiz-checkbox");
        const step4Pills = findByClass(step4, "cms-stat-pill").map(collectText);
        const step4Exclusive = findByClass(step4, "cms-quiz-exclusive-badge").map(collectText);
        const step4Icons = findByClass(step4, "cms-quiz-option-icon").map(collectText);

        host.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.className = "cms-preview-wrapper";
        wrap.setAttribute("data-preview-theme", theme);
        const badgeEl = document.createElement("span");
        badgeEl.className = "cms-quiz-badge cms-quiz-badge-multi";
        badgeEl.textContent = "Multi-select filter";
        const boxEl = document.createElement("span");
        boxEl.className = "cms-quiz-checkbox";
        wrap.appendChild(badgeEl);
        wrap.appendChild(boxEl);
        host.appendChild(wrap);
        const badgeStyle = window.getComputedStyle(badgeEl);
        const boxStyle = window.getComputedStyle(boxEl);

        themeResults[theme] = {
          stepCount: steps.length,
          step1HasWeight: step1Pills.some((t) => t.includes("Weight:")),
          step1Icon: step1Icons[0] || "",
          step4MultiBadge: step4MultiBadges[0] || "",
          step4OptBadge: step4OptBadges[0] || "",
          step4CheckboxCount: step4Checkboxes.length,
          step4HasWeight: step4Pills.some((t) => t.includes("Weight:")),
          step4ExclusiveCount: step4Exclusive.length,
          step4ExclusiveText: step4Exclusive[0] || "",
          step4Icon: step4Icons[0] || "",
          badgeColor: badgeStyle.color,
          badgeBg: badgeStyle.backgroundColor,
          badgePointerEvents: badgeStyle.pointerEvents,
          boxWidth: boxStyle.width,
          boxHeight: boxStyle.height,
          boxPointerEvents: boxStyle.pointerEvents
        };
      }

      if (typeof inst.componentWillUnmount === "function") inst.componentWillUnmount();
      styleEl.remove();
      host.remove();
      return themeResults;
    });

    for (const theme of ["dark", "light"]) {
      const r = quizParityCheck[theme];
      if (
        r.stepCount !== 4 ||
        !r.step1HasWeight ||
        r.step1Icon !== "🌙" ||
        r.step4MultiBadge !== "Multi-select filter" ||
        r.step4OptBadge !== "Optional" ||
        r.step4CheckboxCount !== 7 ||
        r.step4HasWeight ||
        r.step4ExclusiveCount !== 1 ||
        r.step4ExclusiveText !== "Clears other choices" ||
        r.step4Icon !== "🌿" ||
        r.badgePointerEvents !== "none" ||
        r.boxPointerEvents !== "none" ||
        r.boxWidth !== "18px" ||
        r.boxHeight !== "18px"
      ) {
        throw new Error(`QuizPreview allergen parity (${theme}) failed: ${JSON.stringify(r)}`);
      }
    }
    if (quizParityCheck.dark.badgeColor === quizParityCheck.light.badgeColor) {
      throw new Error(
        `QuizPreview badge color must adapt between dark and light themes: ${JSON.stringify(quizParityCheck)}`
      );
    }
    console.log(
      "  ✓ QuizPreview renders Step 4 allergen filter parity (badges, inert checkboxes, exclusive badge, option icons, zero Weight pills) in Dark and Light themes"
    );

    // 1b2. WholesalePreview async catalog sync, product photos, and dark/light CSS layout & contrast tokens
    const wholesalePreviewCheck = await page.evaluate(async () => {
      const previews = window.YL_CMS_PREVIEWS;
      const WholesalePreview = previews.wholesale;

      const vdomToDom = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") {
          return document.createTextNode("");
        }
        if (typeof node === "string" || typeof node === "number") {
          return document.createTextNode(String(node));
        }
        if (Array.isArray(node)) {
          const frag = document.createDocumentFragment();
          node.forEach((child) => frag.appendChild(vdomToDom(child)));
          return frag;
        }
        if (typeof node !== "object" || !node.type) {
          return document.createTextNode("");
        }
        const isSvg = node.type === "svg" || node.type === "circle" || node.type === "path";
        const el = isSvg
          ? document.createElementNS("http://www.w3.org/2000/svg", node.type)
          : document.createElement(node.type);
        const props = node.props || {};
        for (const [k, v] of Object.entries(props)) {
          if (
            k === "children" ||
            k === "key" ||
            typeof v === "function" ||
            v === undefined ||
            v === null
          ) {
            continue;
          }
          if (k === "className") {
            el.setAttribute("class", String(v));
          } else if (k === "style" && typeof v === "object") {
            Object.assign(el.style, v);
          } else {
            el.setAttribute(k, String(v));
          }
        }
        const children = props.children !== undefined ? props.children : node.children;
        if (children !== undefined && children !== null) {
          const list = Array.isArray(children) ? children : [children];
          list.forEach((child) => el.appendChild(vdomToDom(child)));
        }
        return el;
      };

      const cssText = await fetch("/admin/preview.css").then((r) => r.text());
      const styleEl = document.createElement("style");
      styleEl.id = "test-wholesale-preview-css";
      styleEl.textContent = cssText;
      document.head.appendChild(styleEl);

      const host = document.createElement("div");
      host.id = "test-wholesale-preview-host";
      host.style.width = "640px";
      document.body.appendChild(host);

      const sampleData = {
        eyebrow: "Stockist Partnership",
        heroTitle: "Stock Y'allternative Living in Your Shop",
        heroIntro: "Handmade small-batch botanical salves and mineral soaks.",
        termsTitle: "Wholesale Program Terms",
        openingMinimum: "$200",
        reorderMinimum: "$100",
        wholesaleMargin: "50% off MSRP",
        marginTiers: [{ tier: "$200–$400", margin: "50% off MSRP" }],
        leadTime: "5 to 7 business days",
        testerPolicy: "1 free tester per 6-unit case",
        shippingTerms: "Ships from Landrum, SC.",
        responseTime: "Replies within two business days.",
        wholesaleEmail: "wholesale@yallternativeliving.com",
        bestsellersEyebrow: "Shelf Staples",
        bestsellersTitle: "Wholesale-Ready Bestsellers",
        featuredProducts: [
          { id: "frankincense-salve", casePack: "6-pack" },
          { id: "backroad-soak", casePack: "12-pack" },
          { id: "unknown-sku", casePack: "6-pack" }
        ],
        formEyebrow: "New Account Inquiry",
        formTitle: "Apply for a Stockist Account",
        formIntro: "Share a few details about your shop.",
        supportEyebrow: "Apothecary Desk",
        supportTitle: "Direct Wholesale Support",
        supportIntro: "Handled in-house in Landrum, SC."
      };

      previews.setCatalogData({ products: [] });
      const inst = new WholesalePreview({ entry: { data: sampleData } });
      let setStateCalls = 0;
      const origSetState = inst.setState.bind(inst);
      inst.setState = function (patch) {
        setStateCalls++;
        return origSetState(patch);
      };
      if (typeof inst.componentDidMount === "function") inst.componentDidMount();

      previews.setCatalogData({
        products: [
          {
            id: "frankincense-salve",
            name: "Y'all Heal Now Salve",
            price: 20,
            image: "assets/img/frankincense-salve.jpg"
          },
          {
            id: "backroad-soak",
            name: "Backroad Recovery Soak",
            price: 10,
            image: "assets/img/backroad-soak.jpg"
          }
        ]
      });

      const themeResults = {};
      for (const theme of ["dark", "light"]) {
        inst.state = Object.assign({}, inst.state, { previewTheme: theme });
        const tree = inst.render();
        host.innerHTML = "";
        host.appendChild(vdomToDom(tree));

        const copyEl = host.querySelector(".cms-section-copy");
        const subEl = host.querySelector(".cms-sub-heading");
        const kvListEl = host.querySelector(".cms-kv-list");
        const kvRowEl = host.querySelector(".cms-kv-row");
        const kvLabelEl = host.querySelector(".cms-kv-label");
        const kvValueEl = host.querySelector(".cms-kv-value");
        const tiersEl = host.querySelector(".cms-wholesale-tiers");
        const skuGridEl = host.querySelector(".cms-wholesale-sku-grid");
        const skuCards = Array.from(host.querySelectorAll(".cms-wholesale-sku-card"));
        const skuMediaEl = host.querySelector(".cms-wholesale-sku-media");
        const skuImgs = Array.from(host.querySelectorAll(".cms-wholesale-sku-img"));

        const copyStyle = window.getComputedStyle(copyEl);
        const subStyle = window.getComputedStyle(subEl);
        const kvListStyle = window.getComputedStyle(kvListEl);
        const kvRowStyle = window.getComputedStyle(kvRowEl);
        const kvLabelStyle = window.getComputedStyle(kvLabelEl);
        const kvValueStyle = window.getComputedStyle(kvValueEl);
        const tiersStyle = window.getComputedStyle(tiersEl);
        const skuGridStyle = window.getComputedStyle(skuGridEl);
        const skuCardStyle = window.getComputedStyle(skuCards[0]);
        const mediaRect = skuMediaEl.getBoundingClientRect();

        themeResults[theme] = {
          copyColor: copyStyle.color,
          subColor: subStyle.color,
          kvListDisplay: kvListStyle.display,
          kvListDirection: kvListStyle.flexDirection,
          kvRowDisplay: kvRowStyle.display,
          kvRowBorderBottomWidth: parseFloat(kvRowStyle.borderBottomWidth),
          kvLabelColor: kvLabelStyle.color,
          kvValueColor: kvValueStyle.color,
          tiersBorderTopWidth: parseFloat(tiersStyle.borderTopWidth),
          tiersMarginTop: parseFloat(tiersStyle.marginTop),
          skuGridDisplay: skuGridStyle.display,
          skuCardCount: skuCards.length,
          skuCardDisplay: skuCardStyle.display,
          skuCardBg: skuCardStyle.backgroundColor,
          skuCardBorderWidth: parseFloat(skuCardStyle.borderTopWidth),
          mediaWidth: Math.round(mediaRect.width),
          mediaHeight: Math.round(mediaRect.height),
          imgSrcs: skuImgs.map((img) => img.getAttribute("src")),
          imgAlts: skuImgs.map((img) => img.getAttribute("alt")),
          text: host.textContent || "",
          overflow: host.scrollWidth > host.clientWidth
        };
      }

      if (typeof inst.componentWillUnmount === "function") inst.componentWillUnmount();
      styleEl.remove();
      host.remove();
      return { setStateCalls, themes: themeResults };
    });

    if (wholesalePreviewCheck.setStateCalls < 1) {
      throw new Error(
        `WholesalePreview must trigger setState on async setCatalogData, got ${wholesalePreviewCheck.setStateCalls}`
      );
    }
    for (const theme of ["dark", "light"]) {
      const r = wholesalePreviewCheck.themes[theme];
      const expectedPaperDim = theme === "dark" ? "rgb(223, 212, 194)" : "rgb(74, 62, 49)";
      const expectedPaper = theme === "dark" ? "rgb(243, 234, 217)" : "rgb(34, 26, 20)";
      const expectedInk2 = theme === "dark" ? "rgb(30, 24, 21)" : "rgb(241, 233, 216)";
      if (
        r.copyColor !== expectedPaperDim ||
        r.kvLabelColor !== expectedPaperDim ||
        r.kvValueColor !== expectedPaper ||
        r.subColor !== expectedPaper ||
        r.skuCardBg !== expectedInk2 ||
        r.kvListDisplay !== "flex" ||
        r.kvListDirection !== "column" ||
        r.kvRowDisplay !== "flex" ||
        r.kvRowBorderBottomWidth < 1 ||
        r.tiersBorderTopWidth < 1 ||
        r.tiersMarginTop < 8 ||
        r.skuGridDisplay !== "grid" ||
        r.skuCardCount !== 3 ||
        r.skuCardDisplay !== "flex" ||
        r.skuCardBorderWidth < 1 ||
        r.mediaWidth <= 0 ||
        Math.abs(r.mediaWidth - r.mediaHeight) > 2 ||
        r.overflow ||
        r.imgSrcs[0] !== "/assets/img/frankincense-salve.jpg" ||
        r.imgAlts[0] !== "Y'all Heal Now Salve" ||
        r.imgSrcs[1] !== "/assets/img/backroad-soak.jpg" ||
        r.imgAlts[1] !== "Backroad Recovery Soak" ||
        r.imgSrcs[2] !== "/assets/img/placeholder-coming-soon-1200.png" ||
        r.imgAlts[2] !== "unknown-sku" ||
        r.text.includes("frankincense-salve") ||
        !r.text.includes("Y'all Heal Now Salve") ||
        !r.text.includes("MSRP $20")
      ) {
        throw new Error(
          `WholesalePreview DOM/CSS/image check (${theme}) failed: ${JSON.stringify(r)}`
        );
      }
    }
    console.log(
      "  ✓ WholesalePreview async catalog sync, featured SKU product photos, and Dark/Light preview.css layout & contrast tokens verified"
    );

    // 1c. ContentPreview storefront experience cards (loyalty, dispatch, promo, emails),
    // formatted social platform labels, and multi-paragraph story/bio splitting in dark & light themes
    const storefrontPreviewCheck = await page.evaluate(async () => {
      const previews = window.YL_CMS_PREVIEWS;
      const ContentPreview = previews.content;

      const getChildren = (node) => {
        if (!node || typeof node !== "object") return [];
        const raw =
          node.props && node.props.children !== undefined ? node.props.children : node.children;
        return Array.isArray(raw) ? raw : raw !== undefined && raw !== null ? [raw] : [];
      };
      const extractText = (node) => {
        if (node === null || node === undefined || node === false) return "";
        if (typeof node === "string" || typeof node === "number") return String(node);
        if (Array.isArray(node)) return node.map(extractText).join(" ");
        return extractText(getChildren(node));
      };
      const walk = (node, fn) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach((n) => walk(n, fn));
          return;
        }
        fn(node);
        getChildren(node).forEach((child) => walk(child, fn));
      };
      const findByProp = (tree, prop, val) => {
        const out = [];
        walk(tree, (n) => {
          if (n.props && n.props[prop] !== undefined) {
            if (val === undefined || n.props[prop] === val) out.push(n);
          }
        });
        return out;
      };
      const findByType = (tree, type) => {
        const out = [];
        walk(tree, (n) => {
          if (n.type === type) out.push(n);
        });
        return out;
      };
      const findByClass = (tree, cls) => {
        const out = [];
        walk(tree, (n) => {
          const c = n.props && typeof n.props.className === "string" ? n.props.className : "";
          if (c.split(/\s+/).includes(cls)) out.push(n);
        });
        return out;
      };

      const sharedHelpersLoaded =
        typeof window.YL_UTILS?.loyaltyPointsForPrice === "function" &&
        typeof window.YL_DISPATCH?.cutoff === "function";

      const sampleData = {
        site: {
          social: {
            instagram: "https://instagram.com/yallternativeliving",
            tiktok: "https://tiktok.com/@yallternativeliving",
            facebook: "https://facebook.com/yallternativeliving",
            etsy: "https://etsy.com/shop/YallternativeLivinCO"
          },
          enableLoyaltyPoints: true,
          loyaltyBadgeEmoji: "✨",
          loyaltyPointsName: "Porch Points",
          loyaltyPointsSingular: "Porch Point",
          loyaltyPointsPerDollar: 2,
          enableDispatchCountdown: true,
          dispatch: { cutoffHour: 15, cutoffMinute: 30 },
          enablePromoCodes: true,
          promoCodePrompt: "  Got a code?  ",
          enableUsageGuideEmails: true,
          usageGuideDelayDays: 5,
          enableReplenishmentEmails: true,
          replenishmentDelayDays: ""
        },
        home: {
          discovery: {
            eyebrow: "Browse The Apothecary",
            title: "Shop by Category",
            text: "Jump straight to the shelf you need.",
            vibeScentLabel: "Browse by Vibe & Scent:"
          },
          quizBanner: {
            eyebrow: "Apothecary Matchmaker",
            title: "Find Your Custom Self-Care Match",
            text: "Answer 4 quick questions to match you.",
            buttonText: "Take the Quiz"
          },
          story: {
            title: "Small Batch, Big Feels",
            body: "First porch paragraph.\n\nSecond porch paragraph."
          }
        },
        about: {
          bioHeading: "Meet Savanna",
          bio: "Bio paragraph one.\n\nBio paragraph two."
        }
      };

      const tree = new ContentPreview({ entry: { data: sampleData } }).render();
      const loyaltyCard = findByProp(tree, "data-preview-card", "loyalty")[0];
      const dispatchCard = findByProp(tree, "data-preview-card", "dispatch")[0];
      const promoCard = findByProp(tree, "data-preview-card", "promo")[0];
      const emailCard = findByProp(tree, "data-preview-card", "emails")[0];
      const socialLine = findByProp(tree, "data-social-profiles", "true")[0];
      const storyCopy = findByProp(tree, "data-copy-field", "home.story.body")[0];
      const bioCopy = findByProp(tree, "data-copy-field", "about.bio")[0];
      const discoveryCard = findByProp(tree, "data-content-card", "home-discovery")[0];
      const quizBannerCard = findByProp(tree, "data-content-card", "home-quiz-banner")[0];
      const quizBannerOnHasDraft = findByClass(quizBannerCard, "cms-banner-draft").length > 0;

      // Verify disabled/paused states
      const pausedTree = new ContentPreview({
        entry: {
          data: {
            site: {
              enableApothecaryQuiz: false,
              enableLoyaltyPoints: false,
              enableDispatchCountdown: false,
              dispatch: { cutoffHour: "", cutoffMinute: "" },
              enablePromoCodes: false,
              promoCodePrompt: "  ",
              enableUsageGuideEmails: false,
              usageGuideDelayDays: 99,
              enableReplenishmentEmails: false,
              replenishmentDelayDays: 3
            },
            home: {
              quizBanner: {
                eyebrow: "Apothecary Matchmaker",
                title: "Find Your Custom Self-Care Match",
                text: "Answer 4 quick questions to match you.",
                buttonText: "Take the Quiz"
              }
            }
          }
        }
      }).render();
      const pausedLoyalty = findByProp(pausedTree, "data-preview-card", "loyalty")[0];
      const pausedDispatch = findByProp(pausedTree, "data-preview-card", "dispatch")[0];
      const pausedPromo = findByProp(pausedTree, "data-preview-card", "promo")[0];
      const pausedEmails = findByProp(pausedTree, "data-preview-card", "emails")[0];
      const pausedQuizBanner = findByProp(pausedTree, "data-content-card", "home-quiz-banner")[0];
      const pausedQuizDraftText = extractText(findByClass(pausedQuizBanner, "cms-banner-draft")[0]);

      // Verify computed CSS styles in dark and light themes
      const cssText = await fetch("/admin/preview.css").then((r) => r.text());
      const styleEl = document.createElement("style");
      styleEl.id = "test-storefront-preview-css";
      styleEl.textContent = cssText;
      document.head.appendChild(styleEl);

      const host = document.createElement("div");
      document.body.appendChild(host);
      const themeStyles = {};
      for (const theme of ["dark", "light"]) {
        host.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.className = "cms-preview-wrapper";
        wrap.setAttribute("data-preview-theme", theme);
        const pill = document.createElement("span");
        pill.className = "cms-loyalty-pill";
        pill.textContent = "★ Earn 24 Alt-Points";
        const promoBox = document.createElement("div");
        promoBox.className = "cms-promo-prompt-box";
        promoBox.textContent = "Add promo code";
        const discoveryCopy = document.createElement("p");
        discoveryCopy.className = "cms-hero-sub cms-home-discovery-copy";
        discoveryCopy.textContent = "Jump straight to the shelf you need.";
        const vibeLabel = document.createElement("span");
        vibeLabel.className = "cms-home-discovery-vibe-label";
        vibeLabel.textContent = "Browse by Vibe & Scent:";
        const quizCta = document.createElement("span");
        quizCta.className = "cms-home-quiz-cta";
        quizCta.textContent = "Take the Quiz";
        wrap.appendChild(pill);
        wrap.appendChild(promoBox);
        wrap.appendChild(discoveryCopy);
        wrap.appendChild(vibeLabel);
        wrap.appendChild(quizCta);
        host.appendChild(wrap);
        const pillCs = window.getComputedStyle(pill);
        const promoCs = window.getComputedStyle(promoBox);
        const discCopyCs = window.getComputedStyle(discoveryCopy);
        const vibeCs = window.getComputedStyle(vibeLabel);
        const quizCtaCs = window.getComputedStyle(quizCta);
        themeStyles[theme] = {
          pillBg: pillCs.backgroundColor,
          pillColor: pillCs.color,
          promoBg: promoCs.backgroundColor,
          promoPointerEvents: promoCs.pointerEvents,
          discCopyColor: discCopyCs.color,
          discCopyWrap: discCopyCs.textWrap,
          vibeColor: vibeCs.color,
          quizCtaBg: quizCtaCs.backgroundColor,
          quizCtaColor: quizCtaCs.color
        };
      }
      styleEl.remove();
      host.remove();

      return {
        sharedHelpersLoaded,
        loyaltyText: extractText(loyaltyCard),
        dispatchText: extractText(dispatchCard),
        promoText: extractText(promoCard),
        emailText: extractText(emailCard),
        socialText: extractText(socialLine),
        storyParaCount: findByType(storyCopy, "p").length,
        bioParaCount: findByType(bioCopy, "p").length,
        promoHasFormOrLink:
          findByType(promoCard, "form").length + findByType(promoCard, "a").length > 0,
        pausedLoyaltyActive: pausedLoyalty?.props?.["data-card-active"],
        pausedDispatchText: extractText(pausedDispatch),
        pausedPromoText: extractText(pausedPromo),
        pausedEmailText: extractText(pausedEmails),
        discoveryText: extractText(discoveryCard),
        quizBannerText: extractText(quizBannerCard),
        quizBannerOnHasDraft,
        pausedQuizDraftText,
        themeStyles
      };
    });

    if (
      !storefrontPreviewCheck.sharedHelpersLoaded ||
      !storefrontPreviewCheck.loyaltyText.includes("✨ Earn 48 Porch Points") ||
      !storefrontPreviewCheck.loyaltyText.includes(
        "2 pts per $1 · Singular: ✨ Earn 1 Porch Point"
      ) ||
      !storefrontPreviewCheck.dispatchText.includes("Order by 3:30 PM ET to ship today") ||
      !storefrontPreviewCheck.promoText.includes("Got a code?") ||
      storefrontPreviewCheck.promoHasFormOrLink ||
      !storefrontPreviewCheck.emailText.includes("Usage Guide — 5 days after shipping") ||
      !storefrontPreviewCheck.emailText.includes("Category defaults") ||
      storefrontPreviewCheck.socialText !==
        "Social profiles: Instagram, TikTok, Facebook, Etsy shop" ||
      storefrontPreviewCheck.storyParaCount !== 2 ||
      storefrontPreviewCheck.bioParaCount !== 2 ||
      storefrontPreviewCheck.pausedLoyaltyActive !== "false" ||
      !storefrontPreviewCheck.pausedDispatchText.includes("Order by 2 PM ET to ship today") ||
      !storefrontPreviewCheck.pausedPromoText.includes("Add promo code") ||
      !storefrontPreviewCheck.pausedEmailText.includes("Usage Guide — 60 days after shipping") ||
      !storefrontPreviewCheck.pausedEmailText.includes(
        "Restock Reminder — 7 days after shipping"
      ) ||
      !storefrontPreviewCheck.discoveryText.includes("Browse The Apothecary") ||
      !storefrontPreviewCheck.discoveryText.includes("Shop by Category") ||
      !storefrontPreviewCheck.discoveryText.includes("Jump straight to the shelf you need.") ||
      !storefrontPreviewCheck.discoveryText.includes("Browse by Vibe & Scent:") ||
      !storefrontPreviewCheck.quizBannerText.includes("Apothecary Matchmaker") ||
      !storefrontPreviewCheck.quizBannerText.includes("Find Your Custom Self-Care Match") ||
      !storefrontPreviewCheck.quizBannerText.includes("Answer 4 quick questions to match you.") ||
      !storefrontPreviewCheck.quizBannerText.includes("Take the Quiz") ||
      storefrontPreviewCheck.quizBannerOnHasDraft ||
      !storefrontPreviewCheck.pausedQuizDraftText.includes("Shop · Show the product quiz") ||
      storefrontPreviewCheck.themeStyles.dark.pillColor ===
        storefrontPreviewCheck.themeStyles.light.pillColor ||
      storefrontPreviewCheck.themeStyles.dark.discCopyColor ===
        storefrontPreviewCheck.themeStyles.light.discCopyColor ||
      storefrontPreviewCheck.themeStyles.dark.vibeColor ===
        storefrontPreviewCheck.themeStyles.light.vibeColor ||
      storefrontPreviewCheck.themeStyles.dark.quizCtaBg ===
        storefrontPreviewCheck.themeStyles.light.quizCtaBg ||
      storefrontPreviewCheck.themeStyles.dark.promoPointerEvents !== "none" ||
      storefrontPreviewCheck.themeStyles.light.promoPointerEvents !== "none"
    ) {
      throw new Error(
        `ContentPreview storefront cards/social/paragraphs browser check failed: ${JSON.stringify(storefrontPreviewCheck)}`
      );
    }
    console.log(
      "  ✓ ContentPreview verifies storefront cards (loyalty, dispatch, promo, emails), social labels, paragraph splitting & dark/light CSS"
    );

    // 2. Signed-out state -> #fulfillment-toggle is hidden, and ?panel=fulfillment opens
    // the signed-out dialog with 0 API calls, background inert, Tab trapped, Escape closes
    const signedOutToggle = await page.evaluate(() => {
      const toggle = document.getElementById("fulfillment-toggle");
      return {
        hidden: Boolean(toggle && toggle.hidden),
        display: toggle ? window.getComputedStyle(toggle).display : ""
      };
    });
    if (!signedOutToggle.hidden || signedOutToggle.display !== "none") {
      throw new Error(
        `#fulfillment-toggle must be hidden when signed out, got: ${JSON.stringify(signedOutToggle)}`
      );
    }
    await page.goto(`http://localhost:${port}/admin/index.html?panel=fulfillment`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    const modalState = await page.evaluate(() => {
      const toggle = document.getElementById("fulfillment-toggle");
      const appText = document.getElementById("app").textContent;
      return {
        toggleInert: Boolean(toggle && (toggle.inert || toggle.closest("[inert]"))),
        appText
      };
    });
    if (!modalState.appText.includes("Sign in to view orders") || !modalState.toggleInert) {
      throw new Error(`Unexpected signed-out modal state: ${JSON.stringify(modalState)}`);
    }
    if (apiLog.listCalls !== 0) {
      throw new Error(`Signed-out open should make 0 API calls, made ${apiLog.listCalls}`);
    }
    if (apiLog.githubRefCalls !== 0) {
      throw new Error(
        `Signed-out CMS load should make 0 GitHub ref calls, made ${apiLog.githubRefCalls}`
      );
    }
    const publishHiddenSignedOut = await page.$eval("#publish-now-control", (el) => el.hidden);
    if (!publishHiddenSignedOut) {
      throw new Error("#publish-now-control must stay hidden when signed out");
    }
    for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
    const focusInsideDialog = await page.evaluate(() => {
      const ws = document.getElementById("fulfillment-workspace");
      return Boolean(ws && ws.contains(document.activeElement));
    });
    if (!focusInsideDialog) {
      throw new Error("Tab focus escaped outside #fulfillment-workspace");
    }
    await page.keyboard.press("Escape");
    const restoredAfterEsc = await page.evaluate(() => ({
      hidden: document.getElementById("fulfillment-workspace").hidden,
      toggleInert: (() => {
        const t = document.getElementById("fulfillment-toggle");
        return Boolean(t && (t.inert || t.closest("[inert]")));
      })()
    }));
    if (!restoredAfterEsc.hidden || restoredAfterEsc.toggleInert) {
      throw new Error(
        `Escape close did not restore background state: ${JSON.stringify(restoredAfterEsc)}`
      );
    }
    console.log(
      "  ✓ Signed-out dialog makes 0 API calls, sets background inert, traps Tab, closes on Escape"
    );

    // 3. Sign in -> live badge = 2, real ms dates render valid 2025 year (never 57876)
    await page.evaluate(() => {
      localStorage.setItem(
        "sveltia-cms.user",
        JSON.stringify({ login: "savanna", token: "gho_test_valid_token" })
      );
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await page.waitForFunction(
      () => {
        const t = document.getElementById("fulfillment-toggle");
        const b = document.getElementById("fulfillment-badge");
        return (
          t &&
          !t.hidden &&
          window.getComputedStyle(t).display !== "none" &&
          b &&
          !b.hidden &&
          b.textContent.trim() === "2"
        );
      },
      { timeout: 5000 }
    );

    // 3b. Publish Now button appears with pending count 3, does NOT auto-dispatch on load,
    // dispatches repository_dispatch cms-publish-now on click, and hides in editor
    await page.waitForFunction(
      () => {
        const wrap = document.getElementById("publish-now-control");
        const badge = document.getElementById("publish-now-badge");
        return wrap && !wrap.hidden && badge && !badge.hidden && badge.textContent.trim() === "3";
      },
      { timeout: 5000 }
    );
    if (apiLog.githubDispatchCalls.length !== 0) {
      throw new Error(
        `Initial load with existing cms/* branches must not auto-dispatch, got: ${JSON.stringify(apiLog.githubDispatchCalls)}`
      );
    }
    await page.click("#publish-now-btn");
    await page.waitForFunction(
      () => {
        const label = document.getElementById("publish-now-label");
        return label && label.textContent.includes("Publishing 3 edits");
      },
      { timeout: 5000 }
    );
    if (
      apiLog.githubDispatchCalls.length !== 1 ||
      apiLog.githubDispatchCalls[0].auth !== "Bearer gho_test_valid_token" ||
      apiLog.githubDispatchCalls[0].body.event_type !== "cms-publish-now"
    ) {
      throw new Error(
        `Unexpected Publish Now dispatch payload: ${JSON.stringify(apiLog.githubDispatchCalls)}`
      );
    }
    const editorViewCheck = await page.evaluate(() => {
      window.location.hash = "#/collections/products/entries/beard-salve";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      const el = document.getElementById("publish-now-control");
      const attrInEditor = el.getAttribute("data-cms-view");
      const displayInEditor = window.getComputedStyle(el).display;
      window.location.hash = "#/collections";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      return { attrInEditor, displayInEditor };
    });
    if (editorViewCheck.attrInEditor !== "editor") {
      throw new Error(
        `Expected Publish Now data-cms-view="editor", got ${editorViewCheck.attrInEditor}`
      );
    }
    if (editorViewCheck.displayInEditor === "none") {
      throw new Error("Publish Now compact status bar must remain visible inside entry editors");
    }
    console.log(
      "  ✓ Publish Now shows live pending count (3), dispatches immediate workflow, and stays visible as a compact bar inside editors"
    );

    // 3c. Unsaved-changes guard: Save & Leave completion, preSave cancellation, and browser Back interception
    const guardCheck = await page.evaluate(async () => {
      const waitTick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
      const firePostSave = () => {
        const list =
          (window.__YL_TEST_CMS_LISTENERS__ && window.__YL_TEST_CMS_LISTENERS__.postSave) || [];
        list.forEach((fn) => fn({ entry: {} }));
      };
      const fireInvalidPreSave = async () => {
        const list =
          (window.__YL_TEST_CMS_LISTENERS__ && window.__YL_TEST_CMS_LISTENERS__.preSave) || [];
        let threw = false;
        const mockContext = {
          products: [],
          catalogConfig: { categories: [{ id: "salves", label: "Salves" }] },
          events: { upcoming: [], past: [] },
          reviews: { reviews: [] },
          content: {},
          quiz: {}
        };
        for (const fn of list) {
          try {
            await fn(
              {
                entry: {
                  collection: "products",
                  slug: "invalid-product",
                  data: { id: "invalid-product", name: "", price: -1 }
                }
              },
              { context: mockContext }
            );
          } catch (_) {
            threw = true;
          }
        }
        return threw;
      };

      let backFired = 0;
      let saveFired = 0;
      const bar = document.createElement("div");
      bar.id = "mock-sveltia-editor-bar";
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.setAttribute("aria-label", "Cancel Editing");
      backBtn.addEventListener("click", () => {
        backFired += 1;
      });
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.textContent = "Save";
      saveBtn.disabled = false;
      saveBtn.addEventListener("click", () => {
        saveFired += 1;
      });
      bar.appendChild(backBtn);
      bar.appendChild(saveBtn);
      document.body.appendChild(bar);

      // Build real history entries: collection list -> dirty entry editor
      window.location.hash = "#/collections/products";
      await waitTick();
      window.location.hash = "#/collections/products/entries/beard-salve";
      await waitTick();

      const dlg = document.getElementById("unsaved-guard-dialog");
      const postSaveRegistered =
        ((window.__YL_TEST_CMS_LISTENERS__ && window.__YL_TEST_CMS_LISTENERS__.postSave) || [])
          .length > 0;

      // 1) Dirty Back click -> blocked, opens dialog
      backBtn.click();
      const openedOnDirty = Boolean(dlg && dlg.open);
      const backBlockedOnDirty = backFired === 0;

      // 2) "Save & Leave" -> closes dialog, clicks Save, waits for postSave, then exits
      document.getElementById("unsaved-guard-save").click();
      const savedViaGuard = saveFired === 1 && !dlg.open;
      const stayedBeforePostSave = backFired === 0;
      firePostSave();
      const exitedAfterPostSave = backFired === 1 && !dlg.open;

      // 3) "Save & Leave" blocked by preSave validation -> stays on editor even if postSave fires later
      backBtn.click();
      document.getElementById("unsaved-guard-save").click();
      const validationBlockedSave = await fireInvalidPreSave();
      const validationBannerVisible = !document.getElementById("cms-validation-banner").hidden;
      firePostSave();
      const stayedAfterValidationError = backFired === 1 && !dlg.open;
      const dismissBtn = document.querySelector("#cms-validation-banner button");
      if (dismissBtn) dismissBtn.click();

      // 4) Dirty Back click again -> "Leave Without Saving" fires Back handler cleanly
      backBtn.click();
      document.getElementById("unsaved-guard-leave").click();
      const leftViaGuard = backFired === 2 && !dlg.open;
      await waitTick(80);

      // 5) Browser Back hash navigation on dirty editor -> intercepted, restores hash, opens dialog
      let dialogOpenCount = 0;
      const origShowModal = dlg.showModal.bind(dlg);
      dlg.showModal = function () {
        dialogOpenCount += 1;
        return origShowModal();
      };

      window.history.back();
      await waitTick(120);
      const backHashRestored =
        window.location.hash === "#/collections/products/entries/beard-salve";
      const backHashOpenedOnce = Boolean(dlg.open) && dialogOpenCount === 1;

      // Keep Editing keeps user on the editor route
      document.getElementById("unsaved-guard-stay").click();
      await waitTick();
      const stayedOnKeepEditing =
        !dlg.open && window.location.hash === "#/collections/products/entries/beard-salve";

      // Browser Back again -> Leave Without Saving navigates to destination hash
      window.history.back();
      await waitTick(120);
      const backPromptedAgain = Boolean(dlg.open) && dialogOpenCount === 2;
      document.getElementById("unsaved-guard-leave").click();
      await waitTick(120);
      const navigatedOnHashLeave = !dlg.open && window.location.hash === "#/collections/products";

      // Re-enter dirty editor -> Browser Back -> Save & Leave navigates to destination hash after postSave
      window.location.hash = "#/collections/products/entries/beard-salve";
      await waitTick(120);
      window.history.back();
      await waitTick(120);
      document.getElementById("unsaved-guard-save").click();
      await waitTick();
      const hashStayedBeforePostSave =
        !dlg.open && window.location.hash === "#/collections/products/entries/beard-salve";
      firePostSave();
      await waitTick(120);
      const hashNavigatedAfterPostSave =
        !dlg.open && window.location.hash === "#/collections/products";

      // 6) Clean editor (Save disabled) -> Back button AND browser Back exit immediately with no dialog
      window.location.hash = "#/collections/products/entries/beard-salve";
      await waitTick(120);
      saveBtn.disabled = true;
      backBtn.click();
      const cleanExitedImmediately = backFired === 3 && !dlg.open;
      window.history.back();
      await waitTick(120);
      const cleanHashExitedImmediately =
        !dlg.open && window.location.hash === "#/collections/products";

      dlg.showModal = origShowModal;
      bar.remove();
      window.location.hash = "#/collections";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      return {
        postSaveRegistered,
        openedOnDirty,
        backBlockedOnDirty,
        savedViaGuard,
        stayedBeforePostSave,
        exitedAfterPostSave,
        validationBlockedSave,
        validationBannerVisible,
        stayedAfterValidationError,
        leftViaGuard,
        backHashRestored,
        backHashOpenedOnce,
        stayedOnKeepEditing,
        backPromptedAgain,
        navigatedOnHashLeave,
        hashStayedBeforePostSave,
        hashNavigatedAfterPostSave,
        cleanExitedImmediately,
        cleanHashExitedImmediately
      };
    });
    const failedGuardChecks = Object.entries(guardCheck).filter(([, ok]) => !ok);
    if (failedGuardChecks.length > 0) {
      throw new Error(`Unsaved-changes guard check failed: ${JSON.stringify(guardCheck)}`);
    }
    console.log(
      "  ✓ Unsaved-changes guard completes Save & Leave on postSave, stays on validation errors, guards browser Back hash nav, and skips when clean"
    );

    // 3d. Real-time product variant QA guard flags missing priceDelta=0 live and clears once fixed
    const variantGuardCheck = await page.evaluate(() => {
      const form = document.createElement("div");
      form.id = "mock-variant-editor";
      const makeField = (keyPath, type, val) => {
        const wrap = document.createElement("div");
        wrap.setAttribute("data-key-path", keyPath);
        const inp = document.createElement("input");
        inp.type = type;
        inp.value = val;
        wrap.appendChild(inp);
        form.appendChild(wrap);
        return inp;
      };
      const delta1 = makeField("variants.options.0.priceDelta", "number", "3");
      makeField("variants.options.1.priceDelta", "number", "5");
      document.body.appendChild(form);

      window.location.hash = "#/collections/products/entries/shea-butter";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      delta1.dispatchEvent(new window.Event("input", { bubbles: true }));

      const banner = document.getElementById("cms-validation-banner");
      const warnedWhenMissingZero = Boolean(
        banner && !banner.hidden && banner.textContent.includes("$0")
      );

      delta1.value = "0";
      delta1.dispatchEvent(new window.Event("input", { bubbles: true }));
      const clearedWhenZeroRestored = Boolean(banner && banner.hidden);

      form.remove();
      window.location.hash = "#/collections";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      return { warnedWhenMissingZero, clearedWhenZeroRestored };
    });
    if (!variantGuardCheck.warnedWhenMissingZero || !variantGuardCheck.clearedWhenZeroRestored) {
      throw new Error(
        `Real-time variant QA guard check failed: ${JSON.stringify(variantGuardCheck)}`
      );
    }
    console.log(
      "  ✓ Real-time variant QA guard warns immediately on missing priceDelta=0 and clears when restored"
    );

    await page.click("#fulfillment-toggle");
    await page.waitForSelector("#app .card", { timeout: 5000 });

    const cardsInfo = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#app .card"));
      const injectedBold = document.querySelector("#app .card-header b");
      return {
        count: cards.length,
        hasInjectedHtml: Boolean(injectedBold),
        firstHeader: cards[0] ? cards[0].querySelector(".card-header").textContent : "",
        firstDate: cards[0] ? cards[0].querySelector(".order-date").textContent : ""
      };
    });
    if (
      cardsInfo.count !== 2 ||
      cardsInfo.hasInjectedHtml ||
      !cardsInfo.firstHeader.includes("<b>xss</b>") ||
      !cardsInfo.firstDate.includes("2025") ||
      cardsInfo.firstDate.includes("57876")
    ) {
      throw new Error(`Order card render/date/escaping check failed: ${JSON.stringify(cardsInfo)}`);
    }
    console.log("  ✓ Epoch-ms dates render cleanly in 2025 and customer HTML is escaped");

    // 3b. Quick order filter (#fulfillment-filter) & Copy email button
    const filterVisible = await page.$eval("#fulfillment-filter-bar", (el) => !el.hidden);
    if (!filterVisible) {
      throw new Error("Expected #fulfillment-filter-bar to appear when 2+ orders are waiting");
    }
    // Red-team regression: searching raw JSON property keys like "quantity" must NOT match orders!
    await page.type("#fulfillment-filter", "quantity");
    const jsonKeyMatches = await page.evaluate(
      () => Array.from(document.querySelectorAll("#app .card")).filter((c) => !c.hidden).length
    );
    if (jsonKeyMatches !== 0) {
      throw new Error(`Expected 0 matches for raw JSON key "quantity", got ${jsonKeyMatches}`);
    }
    await page.$eval("#fulfillment-filter", (el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.type("#fulfillment-filter", "giftcard@example.com");
    const filteredCounts = await page.evaluate(() => ({
      visibleCards: Array.from(document.querySelectorAll("#app .card")).filter((c) => !c.hidden)
        .length,
      countLabel: document.getElementById("fulfillment-filter-count").textContent.trim(),
      hasCopyBtn: Boolean(document.querySelector("#app .card .btn-copy-email"))
    }));
    if (
      filteredCounts.visibleCards !== 1 ||
      filteredCounts.countLabel !== "Showing 1 of 2" ||
      !filteredCounts.hasCopyBtn
    ) {
      throw new Error(
        `Fulfillment order filter/copy check failed: ${JSON.stringify(filteredCounts)}`
      );
    }
    await page.$eval("#fulfillment-filter", (el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    console.log("  ✓ Order filter narrows results live and Copy email button renders cleanly");

    // 4. Bare tracking number gives friendly inline error (zero POST)
    await page.type('#app .card:first-child input[name="tracking"]', "9400111899223344556677");
    await page.click('#app .card:first-child button[type="submit"]');
    const inlineErr = await page.$eval("#app .card:first-child .card-error", (el) => ({
      hidden: el.hidden,
      text: el.textContent
    }));
    if (
      inlineErr.hidden ||
      !inlineErr.text.includes("https://") ||
      apiLog.fulfillCalls.length !== 0
    ) {
      throw new Error(
        `Expected friendly https:// hint on bare tracking number: ${JSON.stringify(inlineErr)}`
      );
    }
    console.log("  ✓ Bare tracking number shows friendly https:// inline error without submitting");

    // 5. Replace with valid URL and fulfill first (PaymentIntent) order
    await page.$eval('#app .card:first-child input[name="tracking"]', (el) => {
      el.value = "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000";
    });
    await page.click('#app .card:first-child button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll("#app .card").length === 1, {
      timeout: 5000
    });
    const badgeAfterFirst = await page.$eval("#fulfillment-badge", (el) => el.textContent.trim());
    if (
      badgeAfterFirst !== "1" ||
      apiLog.fulfillCalls[0].body.payment_intent !== "pi_3MockOrderOne111"
    ) {
      throw new Error(`First order fulfillment check failed: badge=${badgeAfterFirst}`);
    }

    // 6. Fulfill second ($0 / payment_intent: null) order via session_id fallback
    await page.click('#app .card:first-child button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll("#app .card").length === 0, {
      timeout: 5000
    });
    if (
      apiLog.fulfillCalls.length !== 2 ||
      apiLog.fulfillCalls[1].body.session_id !== "cs_live_zero_gc_order2" ||
      apiLog.fulfillCalls[1].body.payment_intent
    ) {
      throw new Error(
        `$0 order session_id fulfillment failed: ${JSON.stringify(apiLog.fulfillCalls[1])}`
      );
    }
    console.log("  ✓ Both PaymentIntent and $0 (session_id) orders fulfill cleanly");

    // 6b. Live Inventory tab: canonical { inventory, restockSummary }, Waitlist badge, +5 stepper,
    // Low Stock filter, Print Market Prep, and Copy Market Post
    await page.click("#fulfillment-tab-inventory");
    await page.waitForSelector(".inventory-row", { timeout: 5000 });
    const invRender = await page.evaluate(() => {
      const banner = document.querySelector(".inventory-waitlist-banner");
      const waitlistBadge = document.querySelector(".inventory-waitlist-badge");
      return {
        rowCount: document.querySelectorAll(".inventory-row").length,
        waitlistText: waitlistBadge ? waitlistBadge.textContent.trim() : "",
        bannerText: banner ? banner.textContent : "",
        bannerHasImgTag: Boolean(banner && banner.querySelector("img"))
      };
    });
    if (
      invRender.rowCount !== 2 ||
      invRender.waitlistText !== "3 waiting" ||
      !invRender.bannerText.includes("2 waiting") ||
      invRender.bannerHasImgTag
    ) {
      throw new Error(`Live Inventory render/XSS check failed: ${JSON.stringify(invRender)}`);
    }

    // Filter to Waitlist only -> 1 row visible
    await page.click('#inventory-filter-chips [data-inventory-filter="waitlist"]');
    const visibleWaitlistRows = await page.evaluate(
      () => Array.from(document.querySelectorAll(".inventory-row")).filter((r) => !r.hidden).length
    );
    if (visibleWaitlistRows !== 1) {
      throw new Error(`Waitlist filter expected 1 visible row, got ${visibleWaitlistRows}`);
    }
    await page.click('#inventory-filter-chips [data-inventory-filter="all"]');

    // Toggle Low Stock First -> pushes Sleep Salve (available=0, 3 waiting) to first row
    await page.click("#inventory-sort-low");
    const firstRowName = await page.$eval(
      ".inventory-row:first-child .inventory-product-name",
      (el) => el.textContent.trim()
    );
    if (firstRowName !== "Sleep Salve") {
      throw new Error(`Low Stock First expected Sleep Salve first, got ${firstRowName}`);
    }

    // Click +5 stepper on Sleep Salve (0 -> 5) -> saves and announces automatic waitlist emails
    await page.click('.inventory-row:first-child .inventory-step-btn[data-step="5"]');
    await page.waitForFunction(
      () => {
        const fb = document.querySelector(".inventory-row:first-child .inventory-row-feedback");
        return fb && !fb.hidden && fb.textContent.includes("waitlisted will be emailed");
      },
      { timeout: 5000 }
    );
    if (
      apiLog.inventorySetCalls.length !== 1 ||
      apiLog.inventorySetCalls[0].productId !== "sleep-salve" ||
      apiLog.inventorySetCalls[0].onHand !== 5
    ) {
      throw new Error(`+5 stepper API call mismatch: ${JSON.stringify(apiLog.inventorySetCalls)}`);
    }

    // Print Market Prep sheet stays populated past 2s during a non-blocking mobile print
    // session, handles back-to-back clicks cleanly, and cleans up on afterprint
    const printResult = await page.evaluate(async () => {
      let printed = 0;
      let htmlDuringPrint = "";
      const origPrint = window.print;
      try {
        window.print = () => {
          printed += 1;
          const sheet = document.getElementById("packing-slip-sheet");
          htmlDuringPrint = sheet ? sheet.innerHTML : "";
        };
        document.getElementById("inventory-print-prep").click();
        await new Promise((r) => setTimeout(r, 2100));
        const sheet = document.getElementById("packing-slip-sheet");
        const hiddenAfterDelay = Boolean(sheet && sheet.hidden);
        const htmlAfterDelay = sheet ? sheet.innerHTML : "";

        // Back-to-back print click before afterprint should detach prior listeners cleanly
        document.getElementById("inventory-print-prep").click();
        const hiddenAfterSecondClick = Boolean(sheet && sheet.hidden);
        const htmlAfterSecondClick = sheet ? sheet.innerHTML : "";

        window.dispatchEvent(new window.Event("afterprint"));
        return {
          printed,
          htmlDuringPrint,
          hiddenAfterDelay,
          htmlAfterDelay,
          hiddenAfterSecondClick,
          htmlAfterSecondClick,
          cleanedHidden: Boolean(sheet && sheet.hidden),
          cleanedEmpty: Boolean(sheet && sheet.innerHTML === "")
        };
      } finally {
        window.print = origPrint;
      }
    });
    if (
      printResult.printed !== 2 ||
      !printResult.htmlDuringPrint.includes("Market-Day Prep") ||
      !printResult.htmlDuringPrint.includes("Sleep Salve") ||
      printResult.hiddenAfterDelay ||
      !printResult.htmlAfterDelay.includes("Market-Day Prep") ||
      !printResult.htmlAfterDelay.includes("Sleep Salve") ||
      printResult.hiddenAfterSecondClick ||
      !printResult.htmlAfterSecondClick.includes("Market-Day Prep") ||
      !printResult.cleanedHidden ||
      !printResult.cleanedEmpty
    ) {
      throw new Error(`Print Market Prep / cleanup failed: ${JSON.stringify(printResult)}`);
    }

    // Copy Market Post copies the formatted upcoming events from /assets/data/events.json
    eventsFixture = futureMarketFixture();
    const copiedMarketPost = await page.evaluate(async () => {
      let captured = "";
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (t) => {
            captured = t;
            return Promise.resolve();
          }
        }
      });
      document.getElementById("fulfillment-copy-markets").click();
      await new Promise((r) => setTimeout(r, 250));
      return {
        captured,
        liveText: document.getElementById("fulfillment-status-live").textContent
      };
    });
    eventsFixture = null;
    if (
      !copiedMarketPost.captured.includes("Fixture Night Market") ||
      !copiedMarketPost.captured.includes("Fixture Hall") ||
      !copiedMarketPost.captured.includes("https://yallternativeliving.com/events.html") ||
      !copiedMarketPost.liveText.includes("Copied upcoming market schedule")
    ) {
      throw new Error(`Copy Market Post failed: ${JSON.stringify(copiedMarketPost)}`);
    }

    // Return to To Ship tab for the in-flight sign-out race check next
    await page.click("#fulfillment-tab-unfulfilled");
    console.log(
      "  ✓ Live Inventory (Waitlist badges, +5 stepper, filter chips, Print Market Prep) & Copy Market Post verified"
    );

    // 7. In-flight fetch race on sign-out (red-team P1 #4): late response must NOT re-paint PII!
    mockOrders = [
      {
        session_id: "cs_live_secret_race",
        payment_intent: "pi_3RaceTest999",
        email: "secret-pii@example.com",
        created: 1764220000000,
        amount_total: 5500,
        currency: "usd",
        status: "processing",
        line_items_json: JSON.stringify([{ name: "Sleep Salve", quantity: 1 }])
      }
    ];
    listDelayMs = 200;
    await page.click("#fulfillment-refresh");
    // Sign out immediately while the 200ms fetch is still in flight
    await page.evaluate(() => {
      localStorage.setItem("sveltia-cms.user", "{}");
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await new Promise((r) => setTimeout(r, 380));
    listDelayMs = 0;

    const afterRace = await page.evaluate(() => ({
      appText: document.getElementById("app").textContent,
      badgeHidden: document.getElementById("fulfillment-badge").hidden,
      toggleHidden: document.getElementById("fulfillment-toggle").hidden
    }));
    if (
      afterRace.appText.includes("secret-pii@example.com") ||
      !afterRace.badgeHidden ||
      !afterRace.toggleHidden
    ) {
      throw new Error(
        `In-flight fetch re-painted PII or left toggle visible after sign-out: ${JSON.stringify(afterRace)}`
      );
    }
    console.log("  ✓ In-flight fetch aborted/discarded on sign-out (zero PII re-paint)");

    // 8. Legacy /admin/fulfillment.html redirects into unified /admin/?panel=fulfillment
    await page.goto(`http://localhost:${port}/admin/fulfillment.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    if (!page.url().includes("/admin/?panel=fulfillment")) {
      throw new Error(`Expected redirect to /admin/?panel=fulfillment, got ${page.url()}`);
    }
    console.log(
      "  ✓ Legacy /admin/fulfillment.html redirects cleanly into unified /admin/?panel=fulfillment"
    );

    // 8b. Mobile overlay vertical stacking & desktop editor banner specificity regression checks
    await page.goto(`http://localhost:${port}/admin/index.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });
    // Step 7 signed out; restore signed-in session so authenticated CMS views show #fulfillment-toggle
    await page.evaluate(() => {
      localStorage.setItem(
        "sveltia-cms.user",
        JSON.stringify({ login: "savanna", token: "gho_test_valid_token" })
      );
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await page.waitForSelector("#fulfillment-toggle:not([hidden])", { timeout: 5000 });

    const mobileViewports = [
      { width: 320, height: 568 },
      { width: 375, height: 812 },
      { width: 390, height: 844 }
    ];
    const viewCases = [
      {
        hash: "#/collections",
        expectedView: "home",
        expectFulfillmentVisible: true,
        hasBottomNav: true
      },
      {
        hash: "#/collections/products",
        expectedView: "collection-list",
        expectFulfillmentVisible: false,
        hasBottomNav: true
      },
      {
        hash: "#/workflow",
        expectedView: "workflow",
        expectFulfillmentVisible: false,
        hasBottomNav: true
      },
      {
        hash: "#/collections/products/entries/sleep-salve",
        expectedView: "editor",
        expectFulfillmentVisible: false,
        hasBottomNav: false
      }
    ];
    const publishModes = ["hidden", "visible", "status"];

    for (const vp of mobileViewports) {
      await page.setViewport(vp);
      for (const vc of viewCases) {
        for (const mode of publishModes) {
          const check = await page.evaluate(
            ({ hash, mode: pubMode, vpHeight }) => {
              window.location.hash = hash;
              window.dispatchEvent(new window.HashChangeEvent("hashchange"));

              const fulfillment = document.getElementById("fulfillment-toggle");
              const helpLink = document.getElementById("admin-help-link");
              const overlayDock = document.getElementById("cms-overlay-dock");
              const publishControl = document.getElementById("publish-now-control");
              const publishBtn = document.getElementById("publish-now-btn");
              const publishStatus = document.getElementById("publish-now-status");
              const bannerStack = document.querySelector(".cms-banner-stack");
              const claimsBanner = document.getElementById("cms-claims-banner");
              const validationBanner = document.getElementById("cms-validation-banner");

              claimsBanner.hidden = true;
              publishControl.hidden = pubMode === "hidden";
              publishStatus.hidden = pubMode !== "status";
              publishStatus.textContent =
                pubMode === "status"
                  ? "Changes saved — auto-publishing in ~1 min. Click Publish Now to publish right away."
                  : "";
              validationBanner.hidden = false;
              validationBanner.innerHTML =
                '<div class="cms-error-card__header"><p class="cms-error-card__title">Check before saving</p>' +
                '<button type="button" class="cms-error-card__dismiss" aria-label="Dismiss">✕</button></div>' +
                '<ul class="cms-error-card__list"><li class="cms-error-card__item"><p class="cms-error-card__msg">Price must be greater than $0.</p></li></ul>';

              const dismissBtn = validationBanner.querySelector(".cms-error-card__dismiss");

              const rectOf = (el) => {
                if (!el) return null;
                const style = window.getComputedStyle(el);
                if (el.hidden || style.display === "none") return null;
                const r = el.getBoundingClientRect();
                return {
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  left: r.left,
                  width: r.width,
                  height: r.height
                };
              };
              const overlaps = (a, b) =>
                Boolean(
                  a &&
                  b &&
                  a.width > 0 &&
                  a.height > 0 &&
                  b.width > 0 &&
                  b.height > 0 &&
                  a.left < b.right &&
                  a.right > b.left &&
                  a.top < b.bottom &&
                  a.bottom > b.top
                );

              const fRect = rectOf(fulfillment);
              const hRect = rectOf(helpLink);
              const dockRect = rectOf(overlayDock);
              const pRect = rectOf(publishControl);
              const pBtnRect = rectOf(publishBtn);
              const bRect = rectOf(bannerStack);
              const vRect = rectOf(validationBanner);
              const dRect = rectOf(dismissBtn);

              return {
                dockView: overlayDock ? overlayDock.getAttribute("data-cms-view") : null,
                bannerView: bannerStack.getAttribute("data-cms-view"),
                dockContainsBoth: Boolean(
                  overlayDock &&
                  overlayDock.contains(bannerStack) &&
                  overlayDock.contains(publishControl)
                ),
                dockPointerEvents: overlayDock
                  ? window.getComputedStyle(overlayDock).pointerEvents
                  : null,
                controlPointerEvents: window.getComputedStyle(publishControl).pointerEvents,
                btnPointerEvents: window.getComputedStyle(publishBtn).pointerEvents,
                dismissPointerEvents: dismissBtn
                  ? window.getComputedStyle(dismissBtn).pointerEvents
                  : null,
                fRect,
                hRect,
                dockRect,
                pRect,
                pBtnRect,
                bRect,
                vRect,
                dRect,
                fOverlapsH: overlaps(fRect, hRect),
                fOverlapsP: overlaps(fRect, pRect),
                fOverlapsB: overlaps(fRect, bRect),
                hOverlapsP: overlaps(hRect, pRect),
                hOverlapsB: overlaps(hRect, bRect),
                pOverlapsB: overlaps(pRect, bRect),
                bannerToPublishGap: pRect && bRect ? pRect.top - bRect.bottom : null,
                bottomNavTop: vpHeight - 56
              };
            },
            { hash: vc.hash, mode, vpHeight: vp.height }
          );

          const label = `${vp.width}x${vp.height} ${vc.expectedView} publish=${mode}`;
          if (!check.dockContainsBoth || check.dockView !== vc.expectedView) {
            throw new Error(
              `[${label}] Expected #cms-overlay-dock to contain banners & publish control with data-cms-view='${vc.expectedView}', got ${JSON.stringify({ dockContainsBoth: check.dockContainsBoth, dockView: check.dockView })}`
            );
          }
          if (check.bannerView !== vc.expectedView) {
            throw new Error(
              `[${label}] Expected .cms-banner-stack data-cms-view='${vc.expectedView}', got '${check.bannerView}'`
            );
          }
          if (
            check.dockPointerEvents !== "none" ||
            check.controlPointerEvents !== "none" ||
            check.btnPointerEvents !== "auto" ||
            check.dismissPointerEvents !== "auto"
          ) {
            throw new Error(
              `[${label}] Expected pointer-events none/none/auto/auto on dock/control/btn/dismiss, got ${check.dockPointerEvents}/${check.controlPointerEvents}/${check.btnPointerEvents}/${check.dismissPointerEvents}`
            );
          }
          if (vc.expectFulfillmentVisible && !check.fRect) {
            throw new Error(`[${label}] Expected .fulfillment-link to be visible`);
          }
          if (!vc.expectFulfillmentVisible && check.fRect) {
            throw new Error(`[${label}] Expected .fulfillment-link to be hidden`);
          }
          if (!check.hRect) {
            throw new Error(`[${label}] Expected .admin-help-link to be visible`);
          }
          for (const [ctrlName, ctrlRect] of [
            ["#fulfillment-toggle", check.fRect],
            ["#admin-help-link", check.hRect],
            ["#publish-now-btn", check.pRect ? check.pBtnRect : null],
            [".cms-error-card__dismiss", check.dRect]
          ]) {
            if (ctrlRect && (ctrlRect.width < 44 || ctrlRect.height < 44)) {
              throw new Error(
                `[${label}] Mobile tap target ${ctrlName} below 44x44px: ${ctrlRect.width.toFixed(1)}x${ctrlRect.height.toFixed(1)}`
              );
            }
          }
          if (
            check.fOverlapsH ||
            check.fOverlapsP ||
            check.fOverlapsB ||
            check.hOverlapsP ||
            check.hOverlapsB ||
            check.pOverlapsB
          ) {
            throw new Error(
              `[${label}] Overlay bounding-box overlap detected: ${JSON.stringify(check)}`
            );
          }
          if (check.bannerToPublishGap !== null && check.bannerToPublishGap < 7.5) {
            throw new Error(
              `[${label}] Expected >= 8px gap between .cms-banner-stack and #publish-now-control, got ${check.bannerToPublishGap.toFixed(1)}px`
            );
          }
          if (vc.hasBottomNav) {
            for (const [name, rect] of [
              ["fulfillment", check.fRect],
              ["helpLink", check.hRect],
              ["publishControl", check.pRect],
              ["bannerStack", check.bRect]
            ]) {
              if (rect && rect.bottom > check.bottomNavTop + 0.5) {
                throw new Error(
                  `[${label}] ${name} (bottom=${rect.bottom.toFixed(1)}) overlaps 56px bottom nav (top=${check.bottomNavTop})`
                );
              }
            }
          }
          if (!check.vRect || check.vRect.height > 240.5 || check.vRect.top < 0) {
            throw new Error(
              `[${label}] Validation banner height/top out of bounds: ${JSON.stringify(check.vRect)}`
            );
          }
        }
      }
    }

    // 8b. 375x812 multi-line publish error + dual banners + simulated visualViewport keyboard offset
    await page.setViewport({ width: 375, height: 812 });
    const mobileStress = await page.evaluate(() => {
      window.location.hash = "#/collections/products/entries/sleep-salve";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));

      const overlayDock = document.getElementById("cms-overlay-dock");
      const helpLink = document.getElementById("admin-help-link");
      const publishControl = document.getElementById("publish-now-control");
      const publishStatus = document.getElementById("publish-now-status");
      const publishBtn = document.getElementById("publish-now-btn");
      const bannerStack = document.querySelector(".cms-banner-stack");
      const claimsBanner = document.getElementById("cms-claims-banner");
      const validationBanner = document.getElementById("cms-validation-banner");

      publishControl.hidden = false;
      publishStatus.hidden = false;
      publishStatus.setAttribute("data-tone", "error");
      publishStatus.textContent =
        "Publish check failed: Sleep Salve variant priceDelta must include a base 0 option before the storefront build can deploy your saved edits.";
      claimsBanner.hidden = false;
      claimsBanner.innerHTML =
        '<div class="cms-error-card__header"><p class="cms-error-card__title">Claims heads-up</p>' +
        '<button type="button" class="cms-error-card__dismiss" aria-label="Dismiss">✕</button></div>' +
        '<ul class="cms-error-card__list"><li class="cms-error-card__item"><p class="cms-error-card__msg">Avoid medical claims in description.</p></li></ul>';
      validationBanner.hidden = false;
      validationBanner.innerHTML =
        '<div class="cms-error-card__header"><p class="cms-error-card__title">Check before saving</p>' +
        '<button type="button" class="cms-error-card__dismiss" aria-label="Dismiss">✕</button></div>' +
        '<ul class="cms-error-card__list"><li class="cms-error-card__item"><p class="cms-error-card__msg">Price must be greater than $0.</p></li></ul>';

      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          left: r.left,
          width: r.width,
          height: r.height
        };
      };
      const overlaps = (a, b) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

      const beforeDock = rectOf(overlayDock);
      const beforeP = rectOf(publishControl);
      const beforeB = rectOf(bannerStack);
      const beforeH = rectOf(helpLink);
      const beforeBtn = rectOf(publishBtn);
      const beforeStatus = rectOf(publishStatus);

      // Simulate virtual keyboard shrinking visualViewport.height from 812 -> 480 (332px inset)
      let keyboardOffsetCss = "";
      let afterDock = null;
      let afterP = null;
      let afterB = null;
      let restoredOffsetCss = "";
      if (window.visualViewport) {
        Object.defineProperty(window.visualViewport, "height", {
          configurable: true,
          get: () => 480
        });
        window.visualViewport.dispatchEvent(new window.Event("resize"));
        keyboardOffsetCss = window
          .getComputedStyle(document.documentElement)
          .getPropertyValue("--cms-keyboard-offset")
          .trim();
        afterDock = rectOf(overlayDock);
        afterP = rectOf(publishControl);
        afterB = rectOf(bannerStack);
        delete window.visualViewport.height;
        window.visualViewport.dispatchEvent(new window.Event("resize"));
        restoredOffsetCss = window
          .getComputedStyle(document.documentElement)
          .getPropertyValue("--cms-keyboard-offset")
          .trim();
      }
      claimsBanner.hidden = true;

      return {
        beforeDock,
        beforeP,
        beforeB,
        beforeH,
        beforeBtn,
        beforeStatusHeight: beforeStatus.height,
        beforeGap: beforeP.top - beforeB.bottom,
        beforeOverlaps:
          overlaps(beforeP, beforeB) || overlaps(beforeH, beforeP) || overlaps(beforeH, beforeB),
        keyboardOffsetCss,
        afterDock,
        afterGap: afterP && afterB ? afterP.top - afterB.bottom : null,
        afterOverlaps: afterP && afterB ? overlaps(afterP, afterB) : false,
        restoredOffsetCss
      };
    });
    if (
      mobileStress.beforeOverlaps ||
      mobileStress.beforeGap < 7.5 ||
      mobileStress.beforeDock.top < 0 ||
      mobileStress.beforeStatusHeight < 48 ||
      mobileStress.keyboardOffsetCss !== "332px" ||
      !mobileStress.afterDock ||
      mobileStress.afterDock.bottom >= mobileStress.beforeDock.bottom - 300 ||
      mobileStress.afterDock.top < 0 ||
      mobileStress.afterOverlaps ||
      mobileStress.afterGap < 7.5 ||
      mobileStress.restoredOffsetCss !== "0px"
    ) {
      throw new Error(
        `375x812 multi-line + visualViewport keyboard check failed: ${JSON.stringify(mobileStress)}`
      );
    }

    // Desktop editor check: unified dock keeps .cms-banner-stack >= 8px above #publish-now-control
    // and keeps #admin-help-link visible as a compact bottom-left pill with zero overlap
    await page.setViewport({ width: 1280, height: 800 });
    const desktopEditor = await page.evaluate(() => {
      window.location.hash = "#/collections/products/entries/sleep-salve";
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));

      const helpLink = document.getElementById("admin-help-link");
      const overlayDock = document.getElementById("cms-overlay-dock");
      const publishControl = document.getElementById("publish-now-control");
      const publishStatus = document.getElementById("publish-now-status");
      const bannerStack = document.querySelector(".cms-banner-stack");
      const validationBanner = document.getElementById("cms-validation-banner");

      publishControl.hidden = false;
      publishStatus.hidden = false;
      publishStatus.textContent = "Changes saved — auto-publishing in ~1 min.";
      validationBanner.hidden = false;

      const hStyle = window.getComputedStyle(helpLink);
      const hRect = helpLink.getBoundingClientRect();
      const pRect = publishControl.getBoundingClientRect();
      const bRect = bannerStack.getBoundingClientRect();
      const boxOverlaps = (a, b) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return {
        dockView: overlayDock ? overlayDock.getAttribute("data-cms-view") : null,
        bannerView: bannerStack.getAttribute("data-cms-view"),
        bannerToPublishGap: pRect.top - bRect.bottom,
        helpDisplay: hStyle.display,
        helpHeight: hRect.height,
        helpLeft: hRect.left,
        overlaps:
          boxOverlaps(pRect, bRect) || boxOverlaps(hRect, pRect) || boxOverlaps(hRect, bRect)
      };
    });
    if (
      desktopEditor.dockView !== "editor" ||
      desktopEditor.bannerView !== "editor" ||
      desktopEditor.bannerToPublishGap < 7.5 ||
      desktopEditor.helpDisplay === "none" ||
      desktopEditor.helpHeight < 32 ||
      desktopEditor.helpLeft > 24 ||
      desktopEditor.overlaps
    ) {
      throw new Error(`Desktop editor banner dock check failed: ${JSON.stringify(desktopEditor)}`);
    }
    console.log(
      "  ✓ Mobile overlay dock (320x568, 375x812, 390x844), 44x44px tap targets, keyboard offset & desktop editor verified"
    );

    // 8c. Mobile preview iframe layout (375x812 & 768x1024): bottom clearance, 44px
    // disclosure targets, :focus-visible rings in dark & light themes, scrollable
    // size chart region, and stacked/wrapped featured journal card.
    await page.setViewport({ width: 375, height: 812 });
    const mobilePreviewSetup = await page.evaluate(async () => {
      const cssText = await fetch("/admin/preview.css").then((r) => r.text());
      const styleEl = document.createElement("style");
      styleEl.id = "test-mobile-preview-css";
      styleEl.textContent = cssText;
      document.head.appendChild(styleEl);

      const host = document.createElement("div");
      host.id = "test-mobile-preview-host";
      host.style.cssText =
        "position:fixed;inset:0;z-index:999999;overflow:auto;background:#17130f;";
      document.body.appendChild(host);

      const vnodeToDom = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return null;
        if (typeof node === "string" || typeof node === "number") {
          return document.createTextNode(String(node));
        }
        if (Array.isArray(node)) {
          const frag = document.createDocumentFragment();
          node.forEach((child) => {
            const el = vnodeToDom(child);
            if (el) frag.appendChild(el);
          });
          return frag;
        }
        if (typeof node !== "object" || typeof node.type !== "string") return null;
        const el = document.createElement(node.type);
        const props = node.props || {};
        Object.keys(props).forEach((k) => {
          if (k === "children" || k === "key" || typeof props[k] === "function") return;
          const v = props[k];
          if (v === undefined || v === null || v === false) return;
          if (k === "className") {
            el.setAttribute("class", String(v));
          } else if (k === "tabIndex") {
            el.setAttribute("tabindex", String(v));
          } else if (k === "htmlFor") {
            el.setAttribute("for", String(v));
          } else if (v === true) {
            el.setAttribute(k, "");
          } else {
            el.setAttribute(k, String(v));
          }
        });
        const children = props.children !== undefined ? props.children : node.children;
        const childDom = vnodeToDom(children);
        if (childDom) el.appendChild(childDom);
        return el;
      };

      const previews = window.YL_CMS_PREVIEWS;
      previews.setCatalogData({
        products: [
          {
            id: "cedar-sage-balm",
            name: "Cedar & Sage Tallow Balm",
            category: "salves",
            scent: "Botanical Care",
            price: 34,
            sale: { price: 28, label: "Sale" },
            blurb: "Whipped grass-fed tallow infused with wildcrafted desert sage and cedarwood.",
            image: "assets/img/shea-butter.jpg"
          }
        ]
      });

      const productInst = new previews.products({
        entry: {
          data: {
            name: "Botanical Apothecary Tee",
            category: "apparel",
            price: 32,
            sizeChart: {
              fitNote: "Unisex relaxed fit.",
              rows: [
                { size: "S", chest: '36–38"', length: '27.5"', notes: "Relaxed botanical fit" },
                { size: "M", chest: '39–41"', length: '28.5"', notes: "True to apothecary cut" },
                { size: "L", chest: '42–44"', length: '29.5"', notes: "Generous layering room" }
              ]
            }
          }
        }
      });
      const journalInst = new previews.journal({
        entry: {
          data: {
            title: "Small-Batch Botanical Care",
            date: "2026-12-01",
            featuredProductId: "cedar-sage-balm",
            content: "Notes from the apothecary bench."
          }
        }
      });
      const storeInst = new previews.storeConfig({
        entry: {
          data: {
            shop: {
              name: "Y'allternative Living",
              rating: 4.9,
              reviewCount: 35,
              giftWrap: {
                enabled: true,
                label: "Add gift wrapping",
                price: 5,
                description: ""
              }
            },
            faq: [{ question: "How do I store tallow balms?", answer: "Keep cool and dry." }]
          }
        }
      });
      const contentInst = new previews.content({
        entry: {
          data: {
            site: { announcement: { enabled: false } },
            home: { heroTitle: "Self-Care For Bold Hearts" }
          }
        }
      });

      const productDom = vnodeToDom(productInst.render());
      const journalDom = vnodeToDom(journalInst.render());
      const storeDom = vnodeToDom(storeInst.render());
      const contentDom = vnodeToDom(contentInst.render());

      // Open the PDP details so size chart scrollability and summary geometry are measurable
      const pdpDetails = productDom.querySelector(".cms-pdp-details");
      if (pdpDetails) pdpDetails.open = true;

      // Append journal featured card, FAQ item, and section tabs into the main preview wrapper
      // so all interactive controls can be measured and keyboard-focused in both themes.
      const featuredCard = journalDom.querySelector(".cms-journal-featured");
      const giftWrapCard = storeDom.querySelector(".cms-gift-wrap-card");
      const faqItem = storeDom.querySelector(".cms-faq-item");
      const sectionTabs = contentDom.querySelector(".cms-section-tabs");
      if (sectionTabs) productDom.appendChild(sectionTabs);
      if (featuredCard) productDom.appendChild(featuredCard);
      if (giftWrapCard) productDom.appendChild(giftWrapCard);
      if (faqItem) productDom.appendChild(faqItem);

      host.appendChild(productDom);

      const wrapperCs = window.getComputedStyle(productDom);
      const pdpSummary = productDom.querySelector(".cms-pdp-summary");
      const faqSummary = productDom.querySelector(".cms-faq-item summary");
      const giftWrapRow = productDom.querySelector(".cms-gift-wrap-row");
      const giftWrapDesc = productDom.querySelector(".cms-gift-wrap-desc");
      const scrollRegion = productDom.querySelector(".cms-size-chart-scroll");
      const featuredBody = productDom.querySelector(".cms-journal-featured-body");
      const featuredThumb = productDom.querySelector(".cms-journal-featured-thumb");
      const featuredDetails = productDom.querySelector(".cms-journal-featured-details");
      const featuredFoot = productDom.querySelector(".cms-journal-featured-foot");

      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));

      const beforeScrollLeft = scrollRegion ? scrollRegion.scrollLeft : -1;
      if (scrollRegion) scrollRegion.scrollTo({ left: 40, behavior: "instant" });
      const afterScrollLeft = scrollRegion ? scrollRegion.scrollLeft : -1;
      if (scrollRegion) scrollRegion.scrollTo({ left: 0, behavior: "instant" });

      return {
        paddingBottom: parseFloat(wrapperCs.paddingBottom),
        pdpSummaryHeight: pdpSummary ? pdpSummary.getBoundingClientRect().height : 0,
        pdpSummaryAlign: pdpSummary ? window.getComputedStyle(pdpSummary).alignItems : "",
        faqSummaryHeight: faqSummary ? faqSummary.getBoundingClientRect().height : 0,
        faqSummaryAlign: faqSummary ? window.getComputedStyle(faqSummary).alignItems : "",
        giftWrapRowHeight: giftWrapRow ? giftWrapRow.getBoundingClientRect().height : 0,
        giftWrapHasDesc: Boolean(giftWrapDesc),
        scrollRole: scrollRegion ? scrollRegion.getAttribute("role") : null,
        scrollAriaLabel: scrollRegion ? scrollRegion.getAttribute("aria-label") : null,
        scrollTabIndex: scrollRegion ? scrollRegion.tabIndex : -1,
        scrollOverflowX: scrollRegion ? window.getComputedStyle(scrollRegion).overflowX : "",
        scrollWidth: scrollRegion ? scrollRegion.scrollWidth : 0,
        clientWidth: scrollRegion ? scrollRegion.clientWidth : 0,
        beforeScrollLeft,
        afterScrollLeft,
        featuredDirection: featuredBody ? window.getComputedStyle(featuredBody).flexDirection : "",
        thumbBottom: featuredThumb ? featuredThumb.getBoundingClientRect().bottom : 0,
        detailsTop: featuredDetails ? featuredDetails.getBoundingClientRect().top : 0,
        footFlexWrap: featuredFoot ? window.getComputedStyle(featuredFoot).flexWrap : "",
        footRight: featuredFoot ? featuredFoot.getBoundingClientRect().right : 0,
        cardRight: featuredCard ? featuredCard.getBoundingClientRect().right : 0
      };
    });

    if (
      mobilePreviewSetup.paddingBottom < 88 ||
      mobilePreviewSetup.pdpSummaryHeight < 44 ||
      mobilePreviewSetup.pdpSummaryAlign !== "center" ||
      mobilePreviewSetup.faqSummaryHeight < 44 ||
      mobilePreviewSetup.faqSummaryAlign !== "center" ||
      mobilePreviewSetup.giftWrapHasDesc ||
      mobilePreviewSetup.giftWrapRowHeight < 44 ||
      mobilePreviewSetup.scrollRole !== "region" ||
      mobilePreviewSetup.scrollAriaLabel !== "Size chart" ||
      mobilePreviewSetup.scrollTabIndex !== 0 ||
      mobilePreviewSetup.scrollOverflowX !== "auto" ||
      mobilePreviewSetup.scrollWidth <= mobilePreviewSetup.clientWidth ||
      mobilePreviewSetup.afterScrollLeft <= mobilePreviewSetup.beforeScrollLeft ||
      mobilePreviewSetup.featuredDirection !== "column" ||
      mobilePreviewSetup.thumbBottom > mobilePreviewSetup.detailsTop + 1 ||
      mobilePreviewSetup.footFlexWrap !== "wrap" ||
      mobilePreviewSetup.footRight > mobilePreviewSetup.cardRight + 1
    ) {
      throw new Error(
        `Mobile preview layout/target/scroll/stack check failed: ${JSON.stringify(mobilePreviewSetup)}`
      );
    }

    // Verify :focus-visible outlines in both dark and light themes using keyboard modality
    const focusSelectors = [
      ".cms-preview-theme-btn",
      ".cms-pdp-summary",
      ".cms-size-chart-scroll",
      ".cms-section-tab",
      ".cms-faq-item summary",
      ".cms-gift-wrap-checkbox"
    ];
    const focusResults = { dark: {}, light: {} };
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => {
        const wrap = document.querySelector("#test-mobile-preview-host .cms-preview-wrapper");
        if (wrap) wrap.setAttribute("data-preview-theme", t);
      }, theme);
      for (const sel of focusSelectors) {
        // Place a temporary sentinel button right before target and Tab into it so
        // Chromium enters keyboard focus modality and matches :focus-visible.
        await page.evaluate((selector) => {
          const target = document.querySelector(`#test-mobile-preview-host ${selector}`);
          if (!target) throw new Error(`Missing focus target: ${selector}`);
          let sentinel = document.getElementById("test-focus-sentinel");
          if (!sentinel) {
            sentinel = document.createElement("button");
            sentinel.id = "test-focus-sentinel";
            sentinel.type = "button";
            sentinel.textContent = "sentinel";
            sentinel.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
          }
          const insertBeforeNode =
            target.tagName === "SUMMARY" && target.parentNode ? target.parentNode : target;
          insertBeforeNode.parentNode.insertBefore(sentinel, insertBeforeNode);
          sentinel.focus();
        }, sel);
        await page.keyboard.press("Tab");
        focusResults[theme][sel] = await page.evaluate((selector) => {
          const target = document.querySelector(`#test-mobile-preview-host ${selector}`);
          const sentinel = document.getElementById("test-focus-sentinel");
          if (sentinel) sentinel.remove();
          const cs = window.getComputedStyle(target);
          return {
            isActive: document.activeElement === target,
            matchesFocusVisible: target.matches(":focus-visible"),
            outlineStyle: cs.outlineStyle,
            outlineWidth: parseFloat(cs.outlineWidth),
            outlineColor: cs.outlineColor
          };
        }, sel);
      }
    }
    for (const sel of focusSelectors) {
      const darkR = focusResults.dark[sel];
      const lightR = focusResults.light[sel];
      if (
        !darkR.isActive ||
        !darkR.matchesFocusVisible ||
        darkR.outlineStyle === "none" ||
        darkR.outlineWidth < 2 ||
        !lightR.isActive ||
        !lightR.matchesFocusVisible ||
        lightR.outlineStyle === "none" ||
        lightR.outlineWidth < 2 ||
        darkR.outlineColor === lightR.outlineColor
      ) {
        throw new Error(
          `:focus-visible outline check failed for '${sel}': ${JSON.stringify({ dark: darkR, light: lightR })}`
        );
      }
    }

    // Verify featured card stays side-by-side on wider (> 540px) viewports
    await page.setViewport({ width: 768, height: 1024 });
    const tabletFeaturedDirection = await page.evaluate(() => {
      const featuredBody = document.querySelector(
        "#test-mobile-preview-host .cms-journal-featured-body"
      );
      const dir = featuredBody ? window.getComputedStyle(featuredBody).flexDirection : "";
      const host = document.getElementById("test-mobile-preview-host");
      if (host) host.remove();
      const styleEl = document.getElementById("test-mobile-preview-css");
      if (styleEl) styleEl.remove();
      return dir;
    });
    if (tabletFeaturedDirection !== "row") {
      throw new Error(
        `Expected .cms-journal-featured-body flexDirection='row' at 768px, got '${tabletFeaturedDirection}'`
      );
    }
    await page.setViewport({ width: 1280, height: 800 });
    console.log(
      "  ✓ Mobile preview (375x812) bottom clearance, 44px disclosures, dark/light :focus-visible outlines, scrollable size chart & stacked featured card verified"
    );

    // 8d. ProductPreview desktop card parity (assets/css/styles.css + admin/preview.css):
    // 3/2 photo crop, 2-line blurb clamp, compact desktop spacing in dark & light themes,
    // and >=44px touch targets without horizontal overflow on mobile & coarse-pointer viewports.
    await page.setViewport({ width: 1280, height: 800 });
    const cardParityDesktop = await page.evaluate(async () => {
      const loadStylesheet = (id, href) =>
        new Promise((resolve, reject) => {
          const existing = document.getElementById(id);
          if (existing) {
            resolve();
            return;
          }
          const link = document.createElement("link");
          link.id = id;
          link.rel = "stylesheet";
          link.href = href;
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener("error", () => reject(new Error(`Failed to load ${href}`)), {
            once: true
          });
          document.head.appendChild(link);
        });
      await loadStylesheet("test-card-parity-styles-css", "/assets/css/styles.css");
      await loadStylesheet("test-card-parity-product-cards-css", "/assets/css/product-cards.css");
      await loadStylesheet("test-card-parity-card-gallery-css", "/assets/css/card-gallery.css");
      await loadStylesheet("test-card-parity-preview-css", "/admin/preview.css");

      const host = document.createElement("div");
      host.id = "test-card-parity-host";
      host.style.cssText =
        "position:fixed;inset:0;z-index:999999;overflow:auto;background:#17130f;";
      document.body.appendChild(host);

      const vnodeToDom = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return null;
        if (typeof node === "string" || typeof node === "number") {
          return document.createTextNode(String(node));
        }
        if (Array.isArray(node)) {
          const frag = document.createDocumentFragment();
          node.forEach((child) => {
            const el = vnodeToDom(child);
            if (el) frag.appendChild(el);
          });
          return frag;
        }
        if (typeof node !== "object" || typeof node.type !== "string") return null;
        const el = document.createElement(node.type);
        const props = node.props || {};
        Object.keys(props).forEach((k) => {
          if (k === "children" || k === "key" || typeof props[k] === "function") return;
          const v = props[k];
          if (v === undefined || v === null || v === false) return;
          if (k === "className") {
            el.setAttribute("class", String(v));
          } else if (k === "tabIndex") {
            el.setAttribute("tabindex", String(v));
          } else if (k === "htmlFor") {
            el.setAttribute("for", String(v));
          } else if (v === true) {
            el.setAttribute(k, "");
          } else {
            el.setAttribute(k, String(v));
          }
        });
        const children = props.children !== undefined ? props.children : node.children;
        const childDom = vnodeToDom(children);
        if (childDom) el.appendChild(childDom);
        return el;
      };

      const previews = window.YL_CMS_PREVIEWS;
      const productInst = new previews.products({
        entry: {
          data: {
            id: "cedar-sage-balm",
            name: "Cedar & Sage Tallow Balm",
            category: "salves",
            price: 34,
            image: "assets/img/shea-butter.jpg",
            blurb:
              "Whipped grass-fed tallow slow-infused with wildcrafted desert sage, crushed cedarwood needles, and soothing calendula petals for deeply restorative dry-skin care from dawn until dusk.",
            ingredients: ["Grass-fed tallow", "Wildcrafted desert sage", "Cedarwood essential oil"],
            variants: {
              name: "Jar Size",
              options: [
                { label: "2 oz", priceDelta: 0 },
                { label: "4 oz", priceDelta: 14 }
              ]
            }
          }
        }
      });

      const productDom = vnodeToDom(productInst.render());
      host.appendChild(productDom);

      const measure = () => {
        const wrap = host.querySelector(".cms-preview-card-wrap");
        const card = host.querySelector(".cms-preview-card-wrap .card");
        const media = card.querySelector(".card-media");
        const body = card.querySelector(".card-body");
        const eyebrow = card.querySelector(".cms-card-eyebrow-row");
        const blurb = card.querySelector(".card-blurb");
        const ingredientsSummary = card.querySelector(".card-ingredients summary");
        const foot = card.querySelector(".card-foot");
        const footRow = card.querySelector(".card-foot-row");
        const variantGroup = card.querySelector(".variant-pill-group");
        const variantLabel = card.querySelector(".variant-select-label");
        const variantPills = Array.from(card.querySelectorAll(".pdp-variant-option"));
        const unitEls = Array.from(card.querySelectorAll(".pdp-variant-unit"));
        const savingsEls = Array.from(card.querySelectorAll(".pdp-variant-savings"));
        const actionBtn = card.querySelector(".card-foot-row > .btn");

        const resolveRgba = (colorStr) => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext("2d");
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = colorStr;
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2], d[3] / 255];
        };
        const compositeOver = (fg, bg) => {
          const a = fg[3];
          return [
            Math.round(fg[0] * a + bg[0] * (1 - a)),
            Math.round(fg[1] * a + bg[1] * (1 - a)),
            Math.round(fg[2] * a + bg[2] * (1 - a)),
            1
          ];
        };
        const relLum = (rgb) => {
          const lin = (c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
        };
        const contrastRatio = (fg, bg) => {
          const l1 = relLum(fg);
          const l2 = relLum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const mediaRect = media.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const cardCs = window.getComputedStyle(card);
        const cardBgRgba = resolveRgba(cardCs.backgroundColor);
        const mediaCs = window.getComputedStyle(media);
        const bodyCs = window.getComputedStyle(body);
        const eyebrowCs = window.getComputedStyle(eyebrow);
        const blurbCs = window.getComputedStyle(blurb);
        const summaryCs = window.getComputedStyle(ingredientsSummary);
        const footCs = window.getComputedStyle(foot);
        const footRowCs = window.getComputedStyle(footRow);
        const variantGroupCs = window.getComputedStyle(variantGroup);
        const variantLabelCs = window.getComputedStyle(variantLabel);
        const firstPillCs = window.getComputedStyle(variantPills[0]);

        const unitContrasts = unitEls.map((el) => {
          const pill = el.closest(".pdp-variant-option");
          const pillBg = compositeOver(
            resolveRgba(window.getComputedStyle(pill).backgroundColor),
            cardBgRgba
          );
          const fg = compositeOver(resolveRgba(window.getComputedStyle(el).color), pillBg);
          return contrastRatio(fg, pillBg);
        });
        const savingsContrasts = savingsEls.map((el) => {
          const pill = el.closest(".pdp-variant-option");
          const pillBg = compositeOver(
            resolveRgba(window.getComputedStyle(pill).backgroundColor),
            cardBgRgba
          );
          const badgeBg = compositeOver(
            resolveRgba(window.getComputedStyle(el).backgroundColor),
            pillBg
          );
          const fg = compositeOver(resolveRgba(window.getComputedStyle(el).color), badgeBg);
          return contrastRatio(fg, badgeBg);
        });

        return {
          wrapMaxWidth: window.getComputedStyle(wrap).maxWidth,
          cardBg: cardCs.backgroundColor,
          cardColor: cardCs.color,
          mediaAspectRatio: mediaCs.aspectRatio,
          mediaRatio: mediaRect.height > 0 ? mediaRect.width / mediaRect.height : 0,
          bodyPadding: bodyCs.padding,
          bodyGap: bodyCs.rowGap,
          eyebrowMinHeight: parseFloat(eyebrowCs.minHeight),
          blurbClamp: blurbCs.webkitLineClamp,
          blurbOverflow: blurbCs.overflow,
          blurbLineHeight: parseFloat(blurbCs.lineHeight),
          blurbFontSize: parseFloat(blurbCs.fontSize),
          blurbClientHeight: blurb.clientHeight,
          blurbScrollHeight: blurb.scrollHeight,
          summaryPaddingTop: parseFloat(summaryCs.paddingTop),
          summaryPaddingBottom: parseFloat(summaryCs.paddingBottom),
          footPaddingTop: parseFloat(footCs.paddingTop),
          footGap: footCs.rowGap,
          footRowPaddingTop: parseFloat(footRowCs.paddingTop),
          variantGroupMarginTop: parseFloat(variantGroupCs.marginTop),
          variantGroupGap: variantGroupCs.rowGap,
          variantLabelMarginBottom: parseFloat(variantLabelCs.marginBottom),
          variantPillPadding: firstPillCs.padding,
          variantPillSizes: variantPills.map((p) => {
            const r = p.getBoundingClientRect();
            return {
              width: r.width,
              height: r.height,
              overflowsCard: r.right > cardRect.right + 1
            };
          }),
          unitTexts: unitEls.map((el) => el.textContent.trim()),
          savingsTexts: savingsEls.map((el) => el.textContent.trim()),
          unitContrasts,
          savingsContrasts,
          badgeOverflow: [...unitEls, ...savingsEls].some((el) => {
            const pill = el.closest(".pdp-variant-option");
            return el.getBoundingClientRect().right > pill.getBoundingClientRect().right + 1;
          }),
          actionBtnSize: {
            width: actionBtn.getBoundingClientRect().width,
            height: actionBtn.getBoundingClientRect().height
          }
        };
      };

      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const dark = measure();
      productDom.setAttribute("data-preview-theme", "light");
      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      if (typeof productDom.getAnimations === "function") {
        productDom.getAnimations({ subtree: true }).forEach((a) => a.finish());
      }
      const light = measure();
      productDom.setAttribute("data-preview-theme", "dark");
      if (typeof productDom.getAnimations === "function") {
        productDom.getAnimations({ subtree: true }).forEach((a) => a.finish());
      }

      return { dark, light };
    });

    for (const theme of ["dark", "light"]) {
      const m = cardParityDesktop[theme];
      const expectedTwoLineMax = Math.ceil(m.blurbLineHeight * 2) + 2;
      const lineHeightRatio = m.blurbFontSize > 0 ? m.blurbLineHeight / m.blurbFontSize : 0;
      if (
        m.wrapMaxWidth !== "360px" ||
        Math.abs(m.mediaRatio - 1.5) > 0.05 ||
        m.bodyPadding !== "14px 16px 16px" ||
        m.bodyGap !== "5px" ||
        m.eyebrowMinHeight !== 24 ||
        m.blurbClamp !== "2" ||
        m.blurbOverflow !== "hidden" ||
        Math.abs(lineHeightRatio - 1.42) > 0.05 ||
        m.blurbScrollHeight <= m.blurbClientHeight ||
        m.blurbClientHeight > expectedTwoLineMax ||
        m.summaryPaddingTop !== 6 ||
        m.summaryPaddingBottom !== 6 ||
        m.footPaddingTop !== 8 ||
        m.footGap !== "4px" ||
        m.footRowPaddingTop !== 2 ||
        m.variantGroupMarginTop !== 0 ||
        m.variantGroupGap !== "5px" ||
        m.variantLabelMarginBottom !== 3 ||
        m.variantPillPadding !== "4px 11px" ||
        m.variantPillSizes.length < 2 ||
        m.variantPillSizes.some((s) => s.width < 43.5 || s.height < 43.5 || s.overflowsCard) ||
        m.unitTexts.length !== 2 ||
        m.unitTexts[0] !== "$17.00 per oz" ||
        m.unitTexts[1] !== "$12.00 per oz" ||
        m.savingsTexts.length !== 1 ||
        m.savingsTexts[0] !== "Save 29%" ||
        m.unitContrasts.some((c) => c < 4.5) ||
        m.savingsContrasts.some((c) => c < 4.5) ||
        m.badgeOverflow ||
        m.actionBtnSize.height < 43.5
      ) {
        throw new Error(
          `ProductPreview desktop card parity check failed (${theme}): ${JSON.stringify(m)}`
        );
      }
    }
    if (
      cardParityDesktop.dark.cardBg === cardParityDesktop.light.cardBg ||
      cardParityDesktop.dark.cardColor === cardParityDesktop.light.cardColor
    ) {
      throw new Error(
        `ProductPreview card should preserve distinct dark/light theme colors: ${JSON.stringify({
          dark: { bg: cardParityDesktop.dark.cardBg, color: cardParityDesktop.dark.cardColor },
          light: { bg: cardParityDesktop.light.cardBg, color: cardParityDesktop.light.cardColor }
        })}`
      );
    }

    // Verify mobile (375x812), coarse-pointer tablet, and hybrid-touch tablet touch targets & zero horizontal overflow
    const measureTouchViewport = () =>
      page.evaluate(async () => {
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(r))
        );
        const host = document.getElementById("test-card-parity-host");
        const card = host.querySelector(".cms-preview-card-wrap .card");
        const themeBtns = Array.from(host.querySelectorAll(".cms-preview-theme-btn"));
        const summary = card.querySelector(".card-ingredients summary");
        const pills = Array.from(card.querySelectorAll(".pdp-variant-option"));
        const unitAndSavingsBadges = Array.from(
          card.querySelectorAll(".pdp-variant-unit, .pdp-variant-savings")
        );
        const actionBtn = card.querySelector(".card-foot-row > .btn");
        const cardRect = card.getBoundingClientRect();
        const summaryRect = summary.getBoundingClientRect();
        const actionRect = actionBtn.getBoundingClientRect();
        return {
          matchesCoarse: window.matchMedia("(pointer: coarse)").matches,
          matchesFine: window.matchMedia("(pointer: fine)").matches,
          matchesAnyCoarse: window.matchMedia("(any-pointer: coarse)").matches,
          themeBtnSizes: themeBtns.map((b) => {
            const r = b.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
          summaryHeight: summaryRect.height,
          summaryWidth: summaryRect.width,
          pillSizes: pills.map((p) => {
            const r = p.getBoundingClientRect();
            return {
              width: r.width,
              height: r.height,
              overflowsCard: r.right > cardRect.right + 1
            };
          }),
          badgeCount: unitAndSavingsBadges.length,
          badgeOverflow: unitAndSavingsBadges.some((el) => {
            const pill = el.closest(".pdp-variant-option");
            const r = el.getBoundingClientRect();
            const pr = pill.getBoundingClientRect();
            return r.right > pr.right + 1 || r.left < pr.left - 1;
          }),
          actionWidth: actionRect.width,
          actionHeight: actionRect.height,
          hostOverflowX: host.scrollWidth > host.clientWidth + 1,
          cardOverflowRight: cardRect.right > host.clientWidth + 1
        };
      });

    const assertTouchMetrics = (label, m, pointerMode) => {
      const pointerOk =
        pointerMode === "coarse"
          ? m.matchesCoarse
          : pointerMode === "hybrid"
            ? m.matchesFine && !m.matchesCoarse && m.matchesAnyCoarse
            : true;
      if (
        !pointerOk ||
        m.themeBtnSizes.length < 2 ||
        m.themeBtnSizes.some((s) => s.width < 43.5 || s.height < 43.5) ||
        m.summaryHeight < 43.5 ||
        m.summaryWidth < 43.5 ||
        m.pillSizes.some((s) => s.width < 43.5 || s.height < 43.5 || s.overflowsCard) ||
        m.badgeCount < 3 ||
        m.badgeOverflow ||
        m.actionWidth < 43.5 ||
        m.actionHeight < 43.5 ||
        m.hostOverflowX ||
        m.cardOverflowRight
      ) {
        throw new Error(
          `ProductPreview touch-target/overflow check failed (${label}): ${JSON.stringify(m)}`
        );
      }
    };

    // 1. Mobile viewport (max-width: 540px)
    await page.setViewport({ width: 375, height: 812 });
    assertTouchMetrics("mobile-375", await measureTouchViewport(), "narrow");

    // 2. Coarse-pointer tablet (820x1180, pointer: coarse) without reloading the page
    const cdp = await page.createCDPSession();
    try {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 820,
        height: 1180,
        deviceScaleFactor: 1,
        mobile: true
      });
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      assertTouchMetrics("coarse-820", await measureTouchViewport(), "coarse");
    } finally {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      await cdp.detach();
    }

    // 3. Hybrid-touch tablet (820x1180, pointer: fine + any-pointer: coarse, !pointer: coarse).
    // CDP touch emulation forces primaryPointerType=coarse in headless Linux Chromium, so launch
    // a dedicated browser with Blink pointer flags (fine=4, coarse|fine=6) to verify the
    // (any-pointer: coarse) media query directly.
    const hybridBrowser = await launchBrowser({
      defaultViewport: { width: 820, height: 1180 },
      extraArgs: ["--blink-settings=primaryPointerType=4,availablePointerTypes=6"]
    });
    try {
      const hybridPage = await hybridBrowser.newPage();
      await hybridPage.goto(`http://localhost:${port}/robots.txt`, {
        waitUntil: "domcontentloaded"
      });
      const cardHostHtml = await page.evaluate(() => {
        const host = document.getElementById("test-card-parity-host");
        return host ? host.outerHTML : "";
      });
      await hybridPage.setContent(
        `<!doctype html><html><head><link rel="stylesheet" href="http://localhost:${port}/assets/css/styles.css"><link rel="stylesheet" href="http://localhost:${port}/assets/css/product-cards.css"><link rel="stylesheet" href="http://localhost:${port}/admin/preview.css"></head><body>${cardHostHtml}</body></html>`,
        { waitUntil: "networkidle0" }
      );
      const hybridMetrics = await hybridPage.evaluate(async () => {
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(r))
        );
        const host = document.getElementById("test-card-parity-host");
        const card = host.querySelector(".cms-preview-card-wrap .card");
        const themeBtns = Array.from(host.querySelectorAll(".cms-preview-theme-btn"));
        const summary = card.querySelector(".card-ingredients summary");
        const pills = Array.from(card.querySelectorAll(".pdp-variant-option"));
        const actionBtn = card.querySelector(".card-foot-row > .btn");
        const summaryRect = summary.getBoundingClientRect();
        const actionRect = actionBtn.getBoundingClientRect();
        return {
          matchesCoarse: window.matchMedia("(pointer: coarse)").matches,
          matchesFine: window.matchMedia("(pointer: fine)").matches,
          matchesAnyCoarse: window.matchMedia("(any-pointer: coarse)").matches,
          themeBtnSizes: themeBtns.map((b) => {
            const r = b.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
          summaryHeight: summaryRect.height,
          summaryWidth: summaryRect.width,
          pillSizes: pills.map((p) => {
            const r = p.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
          actionWidth: actionRect.width,
          actionHeight: actionRect.height,
          hostOverflowX: host.scrollWidth > host.clientWidth + 1,
          cardOverflowRight: card.getBoundingClientRect().right > host.clientWidth + 1
        };
      });
      assertTouchMetrics("hybrid-820", hybridMetrics, "hybrid");
    } finally {
      await hybridBrowser.close();
    }

    await page.evaluate(() => {
      [
        "test-card-parity-host",
        "test-card-parity-styles-css",
        "test-card-parity-product-cards-css",
        "test-card-parity-card-gallery-css",
        "test-card-parity-preview-css"
      ].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.remove();
      });
    });
    await page.setViewport({ width: 1280, height: 800 });
    console.log(
      "  ✓ ProductPreview desktop card parity (3/2 media, 2-line blurb clamp, dark/light themes) & 44px mobile/coarse-pointer touch targets verified"
    );

    // 8b. StoreConfigPreview milestone icons + EventsPreview & ContentPreview solo-maker labels
    const milestoneAndLabelCheck = await page.evaluate(async () => {
      const previews = window.YL_CMS_PREVIEWS;
      const mountVdom = (node, container) => {
        const SVG_NS = "http://www.w3.org/2000/svg";
        const build = (n, inSvg) => {
          if (n === null || n === undefined || typeof n === "boolean") {
            return document.createTextNode("");
          }
          if (typeof n === "string" || typeof n === "number") {
            return document.createTextNode(String(n));
          }
          if (Array.isArray(n)) {
            const frag = document.createDocumentFragment();
            n.forEach((child) => frag.appendChild(build(child, inSvg)));
            return frag;
          }
          const isSvg = inSvg || n.type === "svg";
          const el = isSvg
            ? document.createElementNS(SVG_NS, n.type)
            : document.createElement(n.type);
          const props = n.props || {};
          Object.keys(props).forEach((k) => {
            if (k === "children" || k === "key" || typeof props[k] === "function") return;
            if (k === "className") {
              el.setAttribute("class", String(props[k]));
            } else if (props[k] !== null && props[k] !== undefined && props[k] !== false) {
              el.setAttribute(k, String(props[k]));
            }
          });
          const children =
            n.children !== undefined
              ? n.children
              : props.children !== undefined
                ? props.children
                : [];
          (Array.isArray(children) ? children : [children]).forEach((c) => {
            el.appendChild(build(c, isSvg));
          });
          return el;
        };
        container.appendChild(build(node, false));
      };

      const cssLink = document.createElement("link");
      cssLink.id = "test-milestone-preview-css";
      cssLink.rel = "stylesheet";
      cssLink.href = "/admin/preview.css";
      document.head.appendChild(cssLink);
      await new Promise((resolve) => {
        cssLink.onload = resolve;
        cssLink.onerror = resolve;
        setTimeout(resolve, 1500);
      });

      const host = document.createElement("div");
      host.id = "test-milestone-label-host";
      host.style.width = "640px";
      document.body.appendChild(host);

      const storeVdom = new previews.storeConfig({
        entry: {
          data: {
            shop: {
              freeShippingThreshold: 40,
              freeGift: { threshold: 60, name: "Free Pocket Salve" },
              shippingMilestones: [
                { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
                { threshold: 60, reward: "Free Pocket Salve", icon: "gift" },
                { threshold: 80, reward: "Mystery Sample", icon: "sparkle" },
                { threshold: 100, reward: "Handwritten Note", icon: "heart" },
                { threshold: 120, reward: "Unknown Fallback", icon: "rocket" },
                { threshold: 140, reward: "Proto Fallback", icon: "constructor" }
              ]
            }
          }
        }
      }).render();
      mountVdom(storeVdom, host);

      const eventsVdom = new previews.events({
        now: "2026-10-17T14:00:00Z",
        entry: {
          data: {
            upcoming: [
              {
                name: "Open Cutoff Market",
                date: "2026-10-24",
                dateLabel: "October 24, 2026 · 10am–4pm",
                url: "https://example.com/open"
              },
              {
                name: "Closed Cutoff Market",
                date: "2026-10-17",
                dateLabel: "October 17, 2026 · 11am–5pm",
                url: "https://example.com/closed"
              }
            ],
            workshops: [
              {
                name: "Open Cutoff Workshop",
                date: "2026-10-25",
                dateLabel: "October 25, 2026 · 2pm–4pm",
                pickupCutoffHours: 24,
                price: 45,
                spots: 8
              },
              {
                name: "Closed Cutoff Workshop",
                date: "2026-10-17",
                dateLabel: "October 17, 2026 · 6pm–8pm",
                price: 55,
                spots: 3
              }
            ],
            past: [{ name: "Landrum Farmers Market", date: "2026-06-01" }]
          }
        }
      }).render();
      const eventsWrap = document.createElement("div");
      eventsWrap.id = "test-events-preview-wrap";
      mountVdom(eventsVdom, eventsWrap);
      host.appendChild(eventsWrap);

      const parseRgb = (val) => {
        const m = String(val || "").match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
      };
      const relLum = (rgb) => {
        const toLin = (c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * toLin(rgb[0]) + 0.7152 * toLin(rgb[1]) + 0.0722 * toLin(rgb[2]);
      };
      const contrastRatio = (fg, bg) => {
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const readCutoffMetrics = (theme) => {
        const previewWrapper = eventsWrap.querySelector(".cms-preview-wrapper");
        if (previewWrapper) previewWrapper.setAttribute("data-preview-theme", theme);
        return Array.from(eventsWrap.querySelectorAll(".cms-event-pickup-cutoff")).map((el) => {
          const card = el.closest(".cms-event-card");
          const fg = parseRgb(window.getComputedStyle(el).color);
          const bg = parseRgb(card ? window.getComputedStyle(card).backgroundColor : "");
          return {
            text: el.textContent.trim(),
            isClosed: el.classList.contains("is-closed"),
            contrast: fg && bg ? Number(contrastRatio(fg, bg).toFixed(2)) : 0
          };
        });
      };
      const pickupCutoffsDark = readCutoffMetrics("dark");
      const pickupCutoffsLight = readCutoffMetrics("light");
      const pastCardCutoffCount = eventsWrap.querySelectorAll(
        ".cms-event-card.is-past .cms-event-pickup-cutoff"
      ).length;

      const contentBlankVdom = new previews.content({
        entry: {
          data: {
            home: {
              findUs: { eyebrow: "", title: "Popping Up In The Wild", text: "Local markets." }
            }
          }
        }
      }).render();
      const contentCustomVdom = new previews.content({
        entry: {
          data: {
            home: {
              findUs: {
                eyebrow: "Catch Me Locally",
                title: "Popping Up In The Wild",
                text: "Local markets."
              }
            }
          }
        }
      }).render();
      const blankWrap = document.createElement("div");
      blankWrap.id = "test-content-blank";
      mountVdom(contentBlankVdom, blankWrap);
      host.appendChild(blankWrap);
      const customWrap = document.createElement("div");
      customWrap.id = "test-content-custom";
      mountVdom(contentCustomVdom, customWrap);
      host.appendChild(customWrap);

      const milestoneItems = Array.from(host.querySelectorAll(".cms-milestone-item"));
      const milestoneData = milestoneItems.map((el) => {
        const svg = el.querySelector("svg[data-milestone-icon]");
        const style = window.getComputedStyle(el);
        return {
          text: el.textContent.trim(),
          icon: svg ? svg.getAttribute("data-milestone-icon") : null,
          ariaHidden: svg ? svg.getAttribute("aria-hidden") : null,
          shapeCount: svg ? svg.children.length : 0,
          display: style.display,
          alignItems: style.alignItems
        };
      });

      const eventsText = host.textContent;
      const blankFindUsMeta =
        blankWrap.querySelector(".cms-mini-card-meta")?.textContent.trim() || "";
      const customFindUsMeta =
        customWrap.querySelector(".cms-mini-card-meta")?.textContent.trim() || "";

      host.remove();
      cssLink.remove();

      return {
        milestoneData,
        hasRecentAppearances: eventsText.includes("Recent Appearances (1)"),
        hasPastEvents: eventsText.includes("Past Events ("),
        blankFindUsMeta,
        customFindUsMeta,
        pickupCutoffsDark,
        pickupCutoffsLight,
        pastCardCutoffCount
      };
    });

    const expectedIcons = ["truck", "gift", "sparkle", "heart", "truck", "truck"];
    if (
      milestoneAndLabelCheck.milestoneData.length !== expectedIcons.length ||
      milestoneAndLabelCheck.milestoneData.some(
        (m, i) =>
          m.icon !== expectedIcons[i] ||
          m.ariaHidden !== "true" ||
          m.shapeCount < 1 ||
          (m.display !== "inline-flex" && m.display !== "flex") ||
          m.alignItems !== "center"
      )
    ) {
      throw new Error(
        `StoreConfigPreview milestone icon browser check failed: ${JSON.stringify(milestoneAndLabelCheck.milestoneData)}`
      );
    }
    if (
      !milestoneAndLabelCheck.hasRecentAppearances ||
      milestoneAndLabelCheck.hasPastEvents ||
      milestoneAndLabelCheck.blankFindUsMeta !== "Find Me In Person" ||
      milestoneAndLabelCheck.customFindUsMeta !== "Catch Me Locally"
    ) {
      throw new Error(
        `EventsPreview/ContentPreview solo-maker label browser check failed: ${JSON.stringify(milestoneAndLabelCheck)}`
      );
    }
    const expectedCutoffs = [
      {
        text: "Pre-order pickup for this market has closed — shop in person at the booth!",
        isClosed: true
      },
      { text: "Pre-order pickup closes Fri, Oct 23, 6 PM ET", isClosed: false },
      { text: "Pre-order pickup for this event has closed.", isClosed: true },
      { text: "Pre-order pickup closes Sat, Oct 24, 2 PM ET", isClosed: false }
    ];
    const checkCutoffs = (themeName, list) => {
      if (
        !Array.isArray(list) ||
        list.length !== expectedCutoffs.length ||
        list.some(
          (item, idx) =>
            item.text !== expectedCutoffs[idx].text ||
            item.isClosed !== expectedCutoffs[idx].isClosed ||
            item.contrast < 4.5
        )
      ) {
        throw new Error(
          `EventsPreview pickup cutoff ${themeName}-theme browser check failed: ${JSON.stringify(list)}`
        );
      }
    };
    checkCutoffs("dark", milestoneAndLabelCheck.pickupCutoffsDark);
    checkCutoffs("light", milestoneAndLabelCheck.pickupCutoffsLight);
    if (milestoneAndLabelCheck.pastCardCutoffCount !== 0) {
      throw new Error(
        `EventsPreview past card unexpectedly rendered ${milestoneAndLabelCheck.pastCardCutoffCount} pickup cutoff elements`
      );
    }
    console.log(
      "  ✓ StoreConfigPreview milestone SVG icons, EventsPreview/ContentPreview solo-maker labels, and EventsPreview pickup cutoff dark/light contrast verified"
    );

    // 8e. Admin & Fulfillment workspace theme-aware focus rings (WCAG 2.2 SC 1.4.11 >= 3:1 in Light Mode,
    // #d69b5c in Dark Mode, light rings on always-dark banners) and :hover / :focus-visible outline separation
    const prevAdminTheme = await page.evaluate(() =>
      document.documentElement.getAttribute("data-theme")
    );
    try {
      await page.evaluate(() => {
        const existing = document.getElementById("test-admin-focus-host");
        if (existing) existing.remove();
        const host = document.createElement("div");
        host.id = "test-admin-focus-host";
        host.style.cssText =
          "position:fixed;inset:0;z-index:999999;overflow:auto;padding:24px;background:#fbfaf9;display:flex;flex-direction:column;gap:14px;";
        host.innerHTML = `
          <div id="test-focus-blur-target" style="padding:4px 8px;width:40px;height:20px;"></div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
            <a id="tf-fulfillment-link" class="fulfillment-link" href="#orders" style="position:static;">Orders</a>
            <a id="tf-admin-help-link" class="admin-help-link" href="#help" style="position:static;">Help</a>
            <button id="tf-publish-now-btn" class="publish-now-btn" type="button">Publish Now</button>
            <button id="tf-publish-now-btn-disabled" class="publish-now-btn" type="button" disabled>Publishing…</button>
            <button id="tf-unsaved-guard-btn" class="unsaved-guard-btn unsaved-guard-btn--secondary" type="button">Stay</button>
          </div>
          <div class="publish-now-status" style="width:fit-content;">
            Status <a id="tf-publish-status-link" class="publish-now-status__link" href="#run">View log</a>
          </div>
          <div class="cms-validation-banner" style="width:320px;">
            <div class="cms-error-card__header">
              <p class="cms-error-card__title">Validation error</p>
              <button id="tf-error-dismiss" class="cms-error-card__dismiss" type="button">Dismiss</button>
            </div>
          </div>
          <div class="fulfillment-workspace" style="position:static;inset:auto;height:auto;padding:16px;background:var(--fw-bg);display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
            <button id="tf-fw-ghost" class="fulfillment-btn fulfillment-btn--ghost" type="button">Refresh</button>
            <button id="tf-fw-primary" class="fulfillment-btn fulfillment-btn--primary" type="button">Mark Shipped</button>
            <button id="tf-fw-primary-disabled" class="fulfillment-btn fulfillment-btn--primary" type="button" disabled>Saving…</button>
            <button id="tf-fw-tab" class="fulfillment-tab" type="button" role="tab" aria-selected="false">Orders</button>
            <button id="tf-fw-chip" class="fulfillment-chip" type="button" aria-pressed="false">Processing</button>
            <input id="tf-fw-filter-input" class="fulfillment-filter-input" type="search" value="salve" style="flex:0 0 180px;" />
            <button id="tf-fw-print-slip" class="btn-print-slip" type="button">Print Slip</button>
            <button id="tf-fw-step-btn" class="inventory-step-btn" type="button">+1</button>
            <button id="tf-fw-step-btn-disabled" class="inventory-step-btn" type="button" disabled>-1</button>
            <input id="tf-fw-inventory-input" class="inventory-input" type="number" value="5" />
          </div>
        `;
        document.body.appendChild(host);
      });

      const themedControls = [
        { id: "tf-fulfillment-link", group: "outer", hoverSeparated: true },
        { id: "tf-admin-help-link", group: "outer", hoverSeparated: true },
        { id: "tf-publish-now-btn", group: "outer", hoverSeparated: true },
        { id: "tf-unsaved-guard-btn", group: "outer", hoverSeparated: false },
        { id: "tf-fw-ghost", group: "fw", hoverSeparated: true },
        { id: "tf-fw-primary", group: "fw", hoverSeparated: true },
        { id: "tf-fw-tab", group: "fw", hoverSeparated: false },
        { id: "tf-fw-chip", group: "fw", hoverSeparated: false },
        { id: "tf-fw-filter-input", group: "fw", hoverSeparated: false },
        { id: "tf-fw-print-slip", group: "fw", hoverSeparated: true },
        { id: "tf-fw-step-btn", group: "fw", hoverSeparated: true },
        { id: "tf-fw-inventory-input", group: "fw", hoverSeparated: false }
      ];
      const darkBannerControls = [
        {
          id: "tf-publish-status-link",
          expectedRgb: "rgb(214, 155, 92)",
          bgHexes: ["#231d19"]
        },
        {
          id: "tf-error-dismiss",
          expectedRgb: "rgb(240, 194, 138)",
          bgHexes: ["#4a1c1c", "#3d2c14"]
        }
      ];
      const disabledControlIds = [
        "tf-publish-now-btn-disabled",
        "tf-fw-primary-disabled",
        "tf-fw-step-btn-disabled"
      ];

      const hexToRgb = (hex) => {
        const clean = hex.replace("#", "");
        return [
          parseInt(clean.slice(0, 2), 16),
          parseInt(clean.slice(2, 4), 16),
          parseInt(clean.slice(4, 6), 16)
        ];
      };
      const parseRgbStr = (str) => {
        const m = String(str).match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
        if (!m) throw new Error(`Could not parse RGB string: ${str}`);
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const relLum = (rgb) => {
        const lin = (c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
      };
      const contrastRatio = (fg, bg) => {
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const lightSurfaces = ["#eeebe8", "#f4f2f0", "#fbfaf9"];

      for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
          const host = document.getElementById("test-admin-focus-host");
          if (host) host.style.background = t === "light" ? "#fbfaf9" : "#171a1d";
        }, theme);

        for (const ctrl of [...themedControls, ...darkBannerControls]) {
          // 1. Keyboard modality :focus-visible check
          await page.evaluate((id) => {
            const target = document.getElementById(id);
            if (!target) throw new Error(`Missing focus target #${id}`);
            let sentinel = document.getElementById("test-admin-focus-sentinel");
            if (!sentinel) {
              sentinel = document.createElement("button");
              sentinel.id = "test-admin-focus-sentinel";
              sentinel.type = "button";
              sentinel.textContent = "sentinel";
              sentinel.style.cssText =
                "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
            }
            target.parentNode.insertBefore(sentinel, target);
            sentinel.focus();
          }, ctrl.id);
          await page.keyboard.press("Tab");

          const focusMetrics = await page.evaluate((id) => {
            const target = document.getElementById(id);
            const sentinel = document.getElementById("test-admin-focus-sentinel");
            if (sentinel) sentinel.remove();
            const cs = window.getComputedStyle(target);
            return {
              isActive: document.activeElement === target,
              matchesFocusVisible: target.matches(":focus-visible"),
              outlineStyle: cs.outlineStyle,
              outlineWidth: parseFloat(cs.outlineWidth),
              outlineColor: cs.outlineColor
            };
          }, ctrl.id);

          if (
            !focusMetrics.isActive ||
            !focusMetrics.matchesFocusVisible ||
            focusMetrics.outlineStyle !== "solid" ||
            focusMetrics.outlineWidth < 2
          ) {
            throw new Error(
              `Admin :focus-visible check failed for #${ctrl.id} (${theme}): ${JSON.stringify(focusMetrics)}`
            );
          }

          if (ctrl.expectedRgb) {
            if (focusMetrics.outlineColor !== ctrl.expectedRgb) {
              throw new Error(
                `Always-dark banner #${ctrl.id} (${theme}) expected outlineColor ${ctrl.expectedRgb}, got ${focusMetrics.outlineColor}`
              );
            }
            const ringRgb = parseRgbStr(focusMetrics.outlineColor);
            for (const bgHex of ctrl.bgHexes) {
              const ratio = contrastRatio(ringRgb, hexToRgb(bgHex));
              if (ratio < 3.0) {
                throw new Error(
                  `Always-dark banner #${ctrl.id} (${theme}) focus ring contrast ${ratio.toFixed(2)}:1 < 3:1 on ${bgHex}`
                );
              }
            }
          } else {
            const expectedRgb = theme === "light" ? "rgb(109, 63, 18)" : "rgb(214, 155, 92)";
            if (focusMetrics.outlineColor !== expectedRgb) {
              throw new Error(
                `Admin control #${ctrl.id} (${theme}) expected outlineColor ${expectedRgb}, got ${focusMetrics.outlineColor}`
              );
            }
            if (theme === "light") {
              const ringRgb = parseRgbStr(focusMetrics.outlineColor);
              for (const surfaceHex of lightSurfaces) {
                const ratio = contrastRatio(ringRgb, hexToRgb(surfaceHex));
                if (ratio < 3.0) {
                  throw new Error(
                    `Admin control #${ctrl.id} Light Mode focus ring contrast ${ratio.toFixed(2)}:1 < 3:1 on ${surfaceHex}`
                  );
                }
              }
            }
          }

          // 2. Pointer :hover separation check (no focus outline leak on hover)
          await page.evaluate(() => {
            if (document.activeElement && typeof document.activeElement.blur === "function") {
              document.activeElement.blur();
            }
          });
          await page.click("#test-focus-blur-target");
          await page.hover(`#${ctrl.id}`);
          const hoverMetrics = await page.evaluate((id) => {
            const target = document.getElementById(id);
            const cs = window.getComputedStyle(target);
            return {
              matchesHover: target.matches(":hover"),
              matchesFocusVisible: target.matches(":focus-visible"),
              outlineStyle: cs.outlineStyle,
              outlineWidth: parseFloat(cs.outlineWidth),
              outlineColor: cs.outlineColor
            };
          }, ctrl.id);
          const hasVisibleHoverOutline =
            hoverMetrics.outlineStyle !== "none" &&
            hoverMetrics.outlineWidth > 0 &&
            hoverMetrics.outlineColor !== "rgba(0, 0, 0, 0)";
          if (
            !hoverMetrics.matchesHover ||
            hoverMetrics.matchesFocusVisible ||
            hasVisibleHoverOutline
          ) {
            throw new Error(
              `Hover outline leak detected on #${ctrl.id} (${theme}): ${JSON.stringify(hoverMetrics)}`
            );
          }
        }

        // 3. Disabled button guard check
        for (const disabledId of disabledControlIds) {
          await page.hover(`#${disabledId}`);
          const disabledMetrics = await page.evaluate((id) => {
            const el = document.getElementById(id);
            const cs = window.getComputedStyle(el);
            return {
              outlineStyle: cs.outlineStyle,
              outlineWidth: parseFloat(cs.outlineWidth),
              outlineColor: cs.outlineColor
            };
          }, disabledId);
          const hasVisibleDisabledOutline =
            disabledMetrics.outlineStyle !== "none" &&
            disabledMetrics.outlineWidth > 0 &&
            disabledMetrics.outlineColor !== "rgba(0, 0, 0, 0)";
          if (hasVisibleDisabledOutline) {
            throw new Error(
              `Disabled control #${disabledId} (${theme}) should not render a visible outline, got ${JSON.stringify(disabledMetrics)}`
            );
          }
        }
      }
    } finally {
      await page.evaluate((prev) => {
        const host = document.getElementById("test-admin-focus-host");
        if (host) host.remove();
        const sentinel = document.getElementById("test-admin-focus-sentinel");
        if (sentinel) sentinel.remove();
        if (prev === null) {
          document.documentElement.removeAttribute("data-theme");
        } else {
          document.documentElement.setAttribute("data-theme", prev);
        }
      }, prevAdminTheme);
    }
    console.log(
      "  ✓ Admin & Fulfillment workspace Light/Dark :focus-visible contrast (>=3:1 Light, #d69b5c Dark, dark-banner exceptions) & :hover outline separation verified"
    );

    // 8f. ReviewsPreview (.review-card-attrs / .review-attr-badge) & ProductPreview
    // (.card-rating-row / .card-intensity-badge) dark/light visual parity & zero overflow
    await page.setViewport({ width: 1280, height: 800 });
    const attrBadgeParity = await page.evaluate(async () => {
      const loadStylesheet = (id, href) =>
        new Promise((resolve, reject) => {
          const existing = document.getElementById(id);
          if (existing) {
            resolve();
            return;
          }
          const link = document.createElement("link");
          link.id = id;
          link.rel = "stylesheet";
          link.href = href;
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener("error", () => reject(new Error(`Failed to load ${href}`)), {
            once: true
          });
          document.head.appendChild(link);
        });
      await loadStylesheet("test-card-parity-styles-css", "/assets/css/styles.css");
      await loadStylesheet("test-card-parity-product-cards-css", "/assets/css/product-cards.css");
      await loadStylesheet("test-card-parity-card-gallery-css", "/assets/css/card-gallery.css");
      await loadStylesheet("test-card-parity-preview-css", "/admin/preview.css");

      const host = document.createElement("div");
      host.id = "test-attr-badge-parity-host";
      host.style.cssText =
        "position:fixed;inset:0;z-index:999999;overflow:auto;background:#17130f;padding:16px;";
      document.body.appendChild(host);

      const vnodeToDom = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return null;
        if (typeof node === "string" || typeof node === "number") {
          return document.createTextNode(String(node));
        }
        if (Array.isArray(node)) {
          const frag = document.createDocumentFragment();
          node.forEach((child) => {
            const el = vnodeToDom(child);
            if (el) frag.appendChild(el);
          });
          return frag;
        }
        if (typeof node !== "object" || typeof node.type !== "string") return null;
        const el = document.createElement(node.type);
        const props = node.props || {};
        Object.keys(props).forEach((k) => {
          if (k === "children" || k === "key" || typeof props[k] === "function") return;
          const v = props[k];
          if (v === undefined || v === null || v === false) return;
          if (k === "className") {
            el.setAttribute("class", String(v));
          } else if (k === "tabIndex") {
            el.setAttribute("tabindex", String(v));
          } else if (k === "htmlFor") {
            el.setAttribute("for", String(v));
          } else if (v === true) {
            el.setAttribute(k, "");
          } else {
            el.setAttribute(k, String(v));
          }
        });
        const children = props.children !== undefined ? props.children : node.children;
        const childDom = vnodeToDom(children);
        if (childDom) el.appendChild(childDom);
        return el;
      };

      const previews = window.YL_CMS_PREVIEWS;
      const reviewsDom = vnodeToDom(
        new previews.reviews({
          entry: {
            data: {
              reviews: [
                {
                  name: "Rowan M.",
                  rating: 5,
                  date: "2026-04-12",
                  text: "Absorbs fast and smells gently earthy.",
                  skinType: "Dry & Sensitive",
                  scentFeel: "Earthy & Subtle",
                  verifiedBuyer: true
                },
                {
                  name: "Casey T.",
                  rating: 5,
                  date: "2026-04-08",
                  text: "No attribute pills on this one."
                }
              ]
            }
          }
        }).render()
      );
      const productRatedDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "cedar-salve",
              name: "Cedar & Sage Tallow Balm",
              category: "salves",
              price: 34,
              blurb: "Small-batch tallow salve.",
              rating: { value: 4.9, count: 14 },
              scentProfile: { intensity: "Medium" }
            }
          }
        }).render()
      );
      const productUnscentedDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "unscented-salve",
              name: "Pure Unscented Balm",
              category: "salves",
              price: 22,
              blurb: "Gentle unscented salve.",
              scentProfile: { intensity: "Unscented" }
            }
          }
        }).render()
      );

      host.appendChild(reviewsDom);
      host.appendChild(productRatedDom);
      host.appendChild(productUnscentedDom);

      const measure = () => {
        const reviewCards = Array.from(reviewsDom.querySelectorAll(".cms-review-card"));
        const attrsWrap = reviewCards[0].querySelector(".review-card-attrs");
        const attrBadges = Array.from(reviewCards[0].querySelectorAll(".review-attr-badge"));
        const emptyCardAttrs = reviewCards[1].querySelector(".review-card-attrs");
        const attrsCs = window.getComputedStyle(attrsWrap);
        const badge0Cs = window.getComputedStyle(attrBadges[0]);
        const reviewCardRect = reviewCards[0].getBoundingClientRect();

        const ratedCard = productRatedDom.querySelector(".card");
        const ratedRow = ratedCard.querySelector(".card-rating-row");
        const ratedBadge = ratedRow.querySelector(".card-intensity-badge");
        const ratedRowCs = window.getComputedStyle(ratedRow);
        const ratedBadgeCs = window.getComputedStyle(ratedBadge);
        const ratedCardRect = ratedCard.getBoundingClientRect();

        const unscentedCard = productUnscentedDom.querySelector(".card");
        const unscentedRow = unscentedCard.querySelector(".card-rating-row");
        const unscentedBadge = unscentedRow.querySelector(".card-intensity-badge");

        return {
          reviewAttrsDisplay: attrsCs.display,
          reviewAttrsWrap: attrsCs.flexWrap,
          reviewBadgeTexts: attrBadges.map((el) => el.textContent.trim()),
          reviewBadgeBg: badge0Cs.backgroundColor,
          reviewBadgeColor: badge0Cs.color,
          reviewBadgeBorderRadius: badge0Cs.borderRadius,
          reviewBadgeOverflow: attrBadges.some(
            (el) => el.getBoundingClientRect().right > reviewCardRect.right + 1
          ),
          emptyCardHasAttrs: Boolean(emptyCardAttrs),
          ratedRowDisplay: ratedRowCs.display,
          ratedRowHasRating: Boolean(ratedRow.querySelector(".card-rating")),
          ratedBadgeText: ratedBadge.textContent.trim(),
          ratedBadgeAttr: ratedBadge.getAttribute("data-intensity"),
          ratedBadgeColor: ratedBadgeCs.color,
          ratedBadgeBg: ratedBadgeCs.backgroundColor,
          ratedBadgeBorderRadius: ratedBadgeCs.borderRadius,
          ratedBadgeOverflow: ratedBadge.getBoundingClientRect().right > ratedCardRect.right + 1,
          unscentedHasRow: Boolean(unscentedRow),
          unscentedHasRating: Boolean(unscentedRow.querySelector(".card-rating")),
          unscentedBadgeText: unscentedBadge.textContent.trim(),
          unscentedBadgeAttr: unscentedBadge.getAttribute("data-intensity")
        };
      };

      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const dark = measure();
      [reviewsDom, productRatedDom, productUnscentedDom].forEach((dom) =>
        dom.setAttribute("data-preview-theme", "light")
      );
      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const light = measure();

      return { dark, light };
    });

    try {
      for (const theme of ["dark", "light"]) {
        const m = attrBadgeParity[theme];
        if (
          m.reviewAttrsDisplay !== "flex" ||
          m.reviewAttrsWrap !== "wrap" ||
          m.reviewBadgeTexts.length !== 2 ||
          m.reviewBadgeTexts[0] !== "Skin: Dry & Sensitive" ||
          m.reviewBadgeTexts[1] !== "Scent: Earthy & Subtle" ||
          m.reviewBadgeBorderRadius !== "999px" ||
          m.reviewBadgeOverflow ||
          m.emptyCardHasAttrs ||
          m.ratedRowDisplay !== "flex" ||
          !m.ratedRowHasRating ||
          m.ratedBadgeText !== "Scent: Medium" ||
          m.ratedBadgeAttr !== "Medium" ||
          m.ratedBadgeBorderRadius !== "999px" ||
          m.ratedBadgeOverflow ||
          !m.unscentedHasRow ||
          m.unscentedHasRating ||
          m.unscentedBadgeText !== "Scent: Unscented" ||
          m.unscentedBadgeAttr !== "Unscented"
        ) {
          throw new Error(
            `CMS preview attribute badge parity check failed (${theme}): ${JSON.stringify(m)}`
          );
        }
      }
      if (
        attrBadgeParity.dark.reviewBadgeBg === attrBadgeParity.light.reviewBadgeBg ||
        attrBadgeParity.dark.reviewBadgeColor === attrBadgeParity.light.reviewBadgeColor ||
        attrBadgeParity.dark.ratedBadgeColor === attrBadgeParity.light.ratedBadgeColor
      ) {
        throw new Error(
          `CMS preview attribute badges should adapt colors between dark and light themes: ${JSON.stringify(attrBadgeParity)}`
        );
      }

      await page.setViewport({ width: 375, height: 812 });
      const mobileOverflow = await page.evaluate(async () => {
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(r))
        );
        const host = document.getElementById("test-attr-badge-parity-host");
        const reviewCard = host.querySelector(".cms-review-card");
        const reviewRect = reviewCard.getBoundingClientRect();
        const attrOverflow = Array.from(reviewCard.querySelectorAll(".review-attr-badge")).some(
          (el) => el.getBoundingClientRect().right > reviewRect.right + 1
        );
        const productCards = Array.from(host.querySelectorAll(".cms-preview-card-wrap .card"));
        const intensityOverflow = productCards.some((card) => {
          const badge = card.querySelector(".card-intensity-badge");
          return (
            badge && badge.getBoundingClientRect().right > card.getBoundingClientRect().right + 1
          );
        });
        return {
          hostOverflow: host.scrollWidth > host.clientWidth + 1,
          attrOverflow,
          intensityOverflow
        };
      });
      if (
        mobileOverflow.hostOverflow ||
        mobileOverflow.attrOverflow ||
        mobileOverflow.intensityOverflow
      ) {
        throw new Error(
          `CMS preview attribute badges overflowed on 375px mobile viewport: ${JSON.stringify(mobileOverflow)}`
        );
      }
    } finally {
      await page.evaluate(() => {
        const host = document.getElementById("test-attr-badge-parity-host");
        if (host) host.remove();
      });
      await page.setViewport({ width: 1280, height: 800 });
    }
    console.log(
      "  ✓ ReviewsPreview attribute badges & ProductPreview intensity badges verified across dark/light themes and mobile viewport"
    );

    // 8g. ProductPreview Subscribe & Save 10% preview block: dark/light themes,
    // variant price recalculation, zero mobile overflow, and suppression for ineligible items
    await page.setViewport({ width: 1280, height: 800 });
    const subscribeParity = await page.evaluate(async () => {
      const loadStylesheet = (id, href) =>
        new Promise((resolve, reject) => {
          const existing = document.getElementById(id);
          if (existing) {
            resolve();
            return;
          }
          const link = document.createElement("link");
          link.id = id;
          link.rel = "stylesheet";
          link.href = href;
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener("error", () => reject(new Error(`Failed to load ${href}`)), {
            once: true
          });
          document.head.appendChild(link);
        });
      await loadStylesheet("test-card-parity-styles-css", "/assets/css/styles.css");
      await loadStylesheet("test-card-parity-product-cards-css", "/assets/css/product-cards.css");
      await loadStylesheet("test-card-parity-card-gallery-css", "/assets/css/card-gallery.css");
      await loadStylesheet("test-card-parity-preview-css", "/admin/preview.css");

      const host = document.createElement("div");
      host.id = "test-subscribe-preview-host";
      host.style.cssText =
        "position:fixed;inset:0;z-index:999999;overflow:auto;background:#17130f;padding:16px;";
      document.body.appendChild(host);

      const vnodeToDom = (node) => {
        if (node === null || node === undefined || typeof node === "boolean") return null;
        if (typeof node === "string" || typeof node === "number") {
          return document.createTextNode(String(node));
        }
        if (Array.isArray(node)) {
          const frag = document.createDocumentFragment();
          node.forEach((child) => {
            const el = vnodeToDom(child);
            if (el) frag.appendChild(el);
          });
          return frag;
        }
        if (typeof node !== "object" || typeof node.type !== "string") return null;
        const el = document.createElement(node.type);
        const props = node.props || {};
        Object.keys(props).forEach((k) => {
          if (k === "children" || k === "key" || typeof props[k] === "function") return;
          const v = props[k];
          if (v === undefined || v === null || v === false) return;
          if (k === "className") {
            el.setAttribute("class", String(v));
          } else if (k === "tabIndex") {
            el.setAttribute("tabindex", String(v));
          } else if (k === "htmlFor") {
            el.setAttribute("for", String(v));
          } else if (v === true) {
            el.setAttribute(k, "");
          } else {
            el.setAttribute(k, String(v));
          }
        });
        const children = props.children !== undefined ? props.children : node.children;
        const childDom = vnodeToDom(children);
        if (childDom) el.appendChild(childDom);
        return el;
      };

      const previews = window.YL_CMS_PREVIEWS;
      const eligibleInst = new previews.products({
        entry: {
          data: {
            id: "sleep-salve",
            name: "Hush Y'all Sleep Salve",
            category: "salves",
            price: 18,
            blurb: "Magnesium & arnica bedtime salve.",
            variants: {
              name: "Size",
              options: [
                { label: "2 oz", priceDelta: 0, stock: 8 },
                { label: "4 oz", priceDelta: 12, stock: 6 }
              ]
            }
          }
        }
      });

      const eligibleDefaultDom = vnodeToDom(eligibleInst.render());
      eligibleInst.state = Object.assign({}, eligibleInst.state, { selectedVariantIndex: 1 });
      const eligibleLargeDom = vnodeToDom(eligibleInst.render());

      const ineligibleApparelDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "camp-tee",
              name: "Y'allternative Camp Tee",
              category: "apparel",
              price: 28,
              blurb: "Soft cotton unisex tee."
            }
          }
        }).render()
      );
      const ineligibleGiftCardDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "yallternative-gift-card",
              name: "Y'allternative Gift Card",
              category: "salves",
              price: 25,
              blurb: "Digital gift card."
            }
          }
        }).render()
      );
      const ineligibleComingSoonDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "new-soak",
              name: "Autumn Cedar Soak",
              category: "soaks",
              price: 16,
              comingSoon: true,
              blurb: "Coming soon."
            }
          }
        }).render()
      );
      const ineligibleSoldOutDom = vnodeToDom(
        new previews.products({
          entry: {
            data: {
              id: "empty-balm",
              name: "Empty Balm",
              category: "body",
              price: 22,
              stock: 0,
              blurb: "Sold out."
            }
          }
        }).render()
      );

      host.appendChild(eligibleDefaultDom);
      host.appendChild(eligibleLargeDom);
      host.appendChild(ineligibleApparelDom);
      host.appendChild(ineligibleGiftCardDom);
      host.appendChild(ineligibleComingSoonDom);
      host.appendChild(ineligibleSoldOutDom);

      const measure = () => {
        const box = eligibleDefaultDom.querySelector(".cms-pdp-subscribe-box");
        const boxRect = box.getBoundingClientRect();
        const detailsRect = eligibleDefaultDom
          .querySelector(".cms-pdp-details")
          .getBoundingClientRect();
        const boxCs = window.getComputedStyle(box);
        const discPriceEl = box.querySelector('[data-subscribe-role="discount-price"]');
        const discCs = window.getComputedStyle(discPriceEl);
        const noteEl = box.querySelector(".cms-pdp-subscribe-note");
        const noteCs = window.getComputedStyle(noteEl);
        const cadenceEls = Array.from(box.querySelectorAll(".cms-pdp-subscribe-cadence"));
        const largeBox = eligibleLargeDom.querySelector(".cms-pdp-subscribe-box");

        return {
          defaultOnce: box.querySelector('[data-subscribe-role="once-price"]').textContent.trim(),
          defaultDiscount: discPriceEl.textContent.trim(),
          largeOnce: largeBox
            .querySelector('[data-subscribe-role="once-price"]')
            .textContent.trim(),
          largeDiscount: largeBox
            .querySelector('[data-subscribe-role="discount-price"]')
            .textContent.trim(),
          cadences: cadenceEls.map((el) => el.textContent.trim()),
          noteText: noteEl.textContent.trim(),
          boxBg: boxCs.backgroundColor,
          boxColor: boxCs.color,
          discColor: discCs.color,
          noteColor: noteCs.color,
          boxOverflow: boxRect.right > detailsRect.right + 1,
          cadenceOverflow: cadenceEls.some(
            (el) => el.getBoundingClientRect().right > boxRect.right + 1
          ),
          apparelHasBox: Boolean(ineligibleApparelDom.querySelector(".cms-pdp-subscribe-box")),
          giftCardHasBox: Boolean(ineligibleGiftCardDom.querySelector(".cms-pdp-subscribe-box")),
          comingSoonHasBox: Boolean(
            ineligibleComingSoonDom.querySelector(".cms-pdp-subscribe-box")
          ),
          soldOutHasBox: Boolean(ineligibleSoldOutDom.querySelector(".cms-pdp-subscribe-box"))
        };
      };

      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const dark = measure();
      [eligibleDefaultDom, eligibleLargeDom].forEach((dom) =>
        dom.setAttribute("data-preview-theme", "light")
      );
      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const light = measure();

      return { dark, light };
    });

    try {
      const expectedDefaultOnce = "$" + (18).toFixed(2);
      const expectedDefaultDiscount =
        "$" + (Math.max(50, Math.round(18 * 100 * 0.9)) / 100).toFixed(2);
      const expectedLargeOnce = "$" + (18 + 12).toFixed(2);
      const expectedLargeDiscount =
        "$" + (Math.max(50, Math.round((18 + 12) * 100 * 0.9)) / 100).toFixed(2);
      for (const theme of ["dark", "light"]) {
        const m = subscribeParity[theme];
        if (
          m.defaultOnce !== expectedDefaultOnce ||
          m.defaultDiscount !== expectedDefaultDiscount ||
          m.largeOnce !== expectedLargeOnce ||
          m.largeDiscount !== expectedLargeDiscount ||
          m.cadences.join("|") !== "Every 30 days|Every 60 days|Every 90 days" ||
          m.noteText !== "Skip, pause, or cancel anytime." ||
          m.boxOverflow ||
          m.cadenceOverflow ||
          m.apparelHasBox ||
          m.giftCardHasBox ||
          m.comingSoonHasBox ||
          m.soldOutHasBox
        ) {
          throw new Error(
            `ProductPreview Subscribe & Save parity check failed (${theme}): ${JSON.stringify(m)}`
          );
        }
      }
      if (
        subscribeParity.dark.boxBg === subscribeParity.light.boxBg ||
        subscribeParity.dark.boxColor === subscribeParity.light.boxColor ||
        subscribeParity.dark.discColor === subscribeParity.light.discColor ||
        subscribeParity.dark.noteColor === subscribeParity.light.noteColor
      ) {
        throw new Error(
          `ProductPreview Subscribe & Save block should adapt colors between dark and light themes: ${JSON.stringify(subscribeParity)}`
        );
      }

      await page.setViewport({ width: 375, height: 812 });
      const subscribeMobileOverflow = await page.evaluate(async () => {
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(r))
        );
        const host = document.getElementById("test-subscribe-preview-host");
        const boxes = Array.from(host.querySelectorAll(".cms-pdp-subscribe-box"));
        const boxOverflow = boxes.some((box) => {
          const parent = box.closest(".cms-pdp-details");
          return (
            parent && box.getBoundingClientRect().right > parent.getBoundingClientRect().right + 1
          );
        });
        const pillOverflow = boxes.some((box) => {
          const br = box.getBoundingClientRect();
          return Array.from(box.querySelectorAll(".cms-pdp-subscribe-cadence")).some(
            (el) => el.getBoundingClientRect().right > br.right + 1
          );
        });
        return {
          hostOverflow: host.scrollWidth > host.clientWidth + 1,
          boxOverflow,
          pillOverflow
        };
      });
      if (
        subscribeMobileOverflow.hostOverflow ||
        subscribeMobileOverflow.boxOverflow ||
        subscribeMobileOverflow.pillOverflow
      ) {
        throw new Error(
          `ProductPreview Subscribe & Save block overflowed on 375px mobile viewport: ${JSON.stringify(subscribeMobileOverflow)}`
        );
      }
    } finally {
      await page.evaluate(() => {
        const host = document.getElementById("test-subscribe-preview-host");
        if (host) host.remove();
      });
      await page.setViewport({ width: 1280, height: 800 });
    }
    console.log(
      "  ✓ ProductPreview Subscribe & Save 10% preview block verified across dark/light themes, variant updates, mobile viewport, and ineligible exclusions"
    );

    // 9. Zero unexpected console errors
    const criticalErrors = errors.filter(
      (e) => !e.includes("githubstatus.com") && !e.includes("manifest")
    );
    if (criticalErrors.length > 0) {
      throw new Error(`Encountered browser errors:\n${criticalErrors.join("\n")}`);
    }
    console.log("  ✓ No console or runtime errors occurred");
    console.log("All CMS live preview & unified fulfillment red-team tests passed.");
  } finally {
    if (browser) await browser.close();
    if (server) server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

/**
 * @fileoverview Unit tests for the Waitlists card (assets/js/orders-waitlists.js
 * mounted by renderOrders in assets/js/orders.js):
 *   - Placement between Email Preferences and the order list
 *   - Rendering when orders list is empty (waitlist-only shopper)
 *   - Omitted when restockSignups is empty
 *   - Live stock badges (Back in stock, Seats open, Waiting), variant, type, price, date
 *   - Quick-add via window.YLCart + polite live announcement
 *   - Safe View workshop link + blocking javascript: URLs
 *   - Remove alert POST to /api/orders/restock-cancel without altering emailPreferences.topics.restock
 *   - XSS safety (textContent only, never innerHTML)
 *
 * Run: node scripts/orders-waitlists.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) passed++;
  else {
    failed++;
    console.error("  ✗ " + label);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== "object") return out;
  if (pred(root)) out.push(root);
  const kids = root.children || [];
  for (let i = 0; i < kids.length; i++) findAll(kids[i], pred, out);
  return out;
}

function findOne(root, pred) {
  const hits = findAll(root, pred);
  return hits[0] || null;
}

function hasClass(node, cls) {
  return String(node?.className || "")
    .split(/\s+/)
    .includes(cls);
}

function loadSandbox(options = {}) {
  const addedToCart = [];
  const fetchCalls = [];
  const sessionToken = Object.hasOwn(options, "sessionToken")
    ? options.sessionToken
    : "v1.session-tok.sig";

  const fakeDoc = {
    readyState: "complete",
    documentElement: { lang: "en" },
    createElement: createMockElement,
    createTextNode: (s) => ({ nodeType: 3, textContent: String(s ?? "") }),
    getElementById: () => null,
    addEventListener: () => {}
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    document: fakeDoc,
    location: {
      search: "",
      pathname: "/orders.html",
      hash: "",
      origin: "https://yallternativeliving.com",
      href: "https://yallternativeliving.com/orders.html"
    },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: {
      getItem: (k) => (k === "yl_orders_session_token" ? sessionToken : null),
      setItem() {},
      removeItem() {}
    },
    YL_CONTENT: { site: {} },
    YL_PRODUCTS: [
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        price: 20,
        image: "/assets/img/sleep-salve.jpg",
        category: "salves",
        stock: 6,
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "4 oz", priceDelta: 12 }
          ]
        }
      }
    ],
    YLCart: {
      addItem(item) {
        addedToCart.push(item);
      }
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      const resBody =
        typeof options.onFetch === "function"
          ? options.onFetch(String(url), init)
          : { status: 200, data: { ok: true, restockSignups: [] } };
      return {
        status: resBody.status,
        ok: resBody.status >= 200 && resBody.status < 300,
        json: async () => resBody.data
      };
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  for (const rel of [
    "assets/js/storefront-utils.js",
    "assets/js/order-fulfillment.js",
    "assets/js/orders-email-prefs.js",
    "assets/js/orders-waitlists.js",
    "assets/js/orders.js"
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    vm.runInNewContext(src, sandbox, { filename: rel });
  }

  return { sandbox, addedToCart, fetchCalls };
}

(async () => {
  console.log("Running orders-waitlists.test.js...\n");

  const SAMPLE_SIGNUPS = [
    {
      id: "rs_1",
      productId: "sleep-salve",
      variant: "4 oz",
      name: "Hush Y'all Magnesium Arnica Sleep Salve",
      kind: "product",
      createdAt: Date.UTC(2026, 11, 18, 15, 0, 0),
      inStock: true,
      price: 32,
      url: "/products/sleep-salve.html?variant=4%20oz"
    },
    {
      id: "rs_2",
      productId: "cream-deo",
      variant: "",
      name: "Feral but FRESH Cream Deodorant",
      kind: "product",
      createdAt: Date.UTC(2026, 11, 22, 15, 0, 0),
      inStock: false,
      price: 15,
      url: "/products/cream-deo.html"
    },
    {
      id: "rs_3",
      productId: "ticket-yuletide-2026",
      variant: "",
      name: "Sip, Sparkle & Create: A Yuletide Gathering",
      kind: "workshop",
      createdAt: Date.UTC(2026, 11, 24, 15, 0, 0),
      inStock: true,
      price: 60,
      url: "/events.html#yuletide-2026"
    }
  ];

  // 1. Placement between Email Preferences and orders list + live badges + actions
  {
    const { sandbox, addedToCart, fetchCalls } = loadSandbox({
      onFetch: () => ({
        status: 200,
        data: { ok: true, restockSignups: SAMPLE_SIGNUPS.slice(1) }
      })
    });
    const container = sandbox.document.createElement("div");
    const data = {
      orders: [
        {
          sessionId: "cs_test_1",
          placedAt: 1757400000,
          amountTotalCents: 2000,
          currency: "usd",
          status: "processing",
          items: []
        }
      ],
      emailPreferences: {
        bounced: false,
        manualSuppressed: false,
        topics: { lifecycle: true, restock: true, market: true, birthday: true }
      },
      restockSignups: SAMPLE_SIGNUPS
    };
    sandbox.YL_ORDERS_PAGE.renderOrders(container, data);

    const children = container.children;
    const prefsIdx = children.findIndex((c) => hasClass(c, "orders-email-prefs"));
    const waitlistsIdx = children.findIndex((c) => hasClass(c, "orders-waitlists"));
    const ordersIdx = children.findIndex((c) => hasClass(c, "orders-list"));
    assert(prefsIdx !== -1 && waitlistsIdx !== -1 && ordersIdx !== -1, "all three sections render");
    assert(
      prefsIdx < waitlistsIdx && waitlistsIdx < ordersIdx,
      "waitlists card is placed between Email Preferences and the order list"
    );

    const card = children[waitlistsIdx];
    const heading = findOne(card, (n) => hasClass(n, "orders-waitlists-title"));
    eq(heading?.textContent, "Back-in-stock & workshop waitlists", "card renders expected heading");

    const rows = findAll(card, (n) => hasClass(n, "orders-waitlist-row"));
    eq(rows.length, 3, "renders all three waitlist rows");

    const badges = rows.map(
      (r) => findOne(r, (n) => hasClass(n, "orders-waitlist-badge"))?.textContent
    );
    eq(
      badges,
      ["Back in stock", "Waiting", "Seats open"],
      "renders Back in stock, Waiting, and Seats open badges"
    );

    const firstTitle = findOne(rows[0], (n) => hasClass(n, "orders-waitlist-name"))?.textContent;
    eq(
      firstTitle,
      "Hush Y'all Magnesium Arnica Sleep Salve — 4 oz",
      "product row displays name and variant"
    );

    const firstMeta = findOne(rows[0], (n) => hasClass(n, "orders-waitlist-meta"))?.textContent;
    assert(
      firstMeta.includes("Product") && firstMeta.includes("$32") && firstMeta.includes("Joined "),
      "product row meta shows type, price, and signup date"
    );

    const workshopMeta = findOne(rows[2], (n) => hasClass(n, "orders-waitlist-meta"))?.textContent;
    assert(
      workshopMeta.includes("Workshop") && workshopMeta.includes("$60"),
      "workshop row meta shows Workshop type and price"
    );

    // Quick-add via window.YLCart
    const addBtn = findOne(rows[0], (n) => hasClass(n, "orders-waitlist-add-btn"));
    assert(Boolean(addBtn), "in-stock product renders Add to cart button");
    addBtn.dispatchEvent({ type: "click" });
    eq(addedToCart.length, 1, "Add to cart calls window.YLCart.addItem");
    eq(addedToCart[0].id, "sleep-salve", "cart line carries product id");
    eq(addedToCart[0].variantLabel, "4 oz", "cart line carries variant label");
    eq(addedToCart[0].variantDelta, 12, "cart line carries catalog variant delta");
    eq(addBtn.textContent, "Added to cart", "button label updates to Added to cart");

    const statusEl = findOne(card, (n) => hasClass(n, "orders-waitlists-status"));
    eq(statusEl?.getAttribute("aria-live"), "polite", "status region has aria-live='polite'");
    assert(
      String(statusEl?.textContent || "").includes("added to your cart"),
      "cart addition is announced in polite status region"
    );

    // Sold-out product has no Add to cart button
    assert(
      !findOne(rows[1], (n) => hasClass(n, "orders-waitlist-add-btn")),
      "sold-out product omits Add to cart button"
    );

    // In-stock workshop renders View workshop link
    const viewLink = findOne(rows[2], (n) => hasClass(n, "orders-waitlist-view-link"));
    assert(Boolean(viewLink), "available workshop renders View workshop link");
    eq(
      viewLink?.getAttribute("href"),
      "https://yallternativeliving.com/events.html#yuletide-2026",
      "View workshop link goes through safeLinkUrl"
    );

    // Remove alert posts to /api/orders/restock-cancel without altering restock checkbox
    const restockCb = findOne(
      children[prefsIdx],
      (n) => n.tagName === "INPUT" && n.getAttribute("data-topic") === "restock"
    );
    eq(restockCb?.checked, true, "global restock email topic starts checked");

    const removeBtn = findOne(rows[0], (n) => hasClass(n, "orders-waitlist-remove-btn"));
    removeBtn.dispatchEvent({ type: "click" });
    await new Promise((r) => setTimeout(r, 15));

    eq(fetchCalls.length, 1, "Remove alert sends one POST request");
    eq(fetchCalls[0].url, "/api/orders/restock-cancel", "POST targets /api/orders/restock-cancel");
    eq(
      fetchCalls[0].init.headers.Authorization,
      "Bearer v1.session-tok.sig",
      "POST includes Bearer orders-session token"
    );
    eq(JSON.parse(fetchCalls[0].init.body), { id: "rs_1" }, "POST body sends signup id");

    const remainingRows = findAll(card, (n) => hasClass(n, "orders-waitlist-row"));
    eq(remainingRows.length, 2, "removed row is removed from the DOM");
    eq(restockCb?.checked, true, "global restock email topic stays checked after single removal");
    assert(
      String(statusEl?.textContent || "").includes("Removed alert"),
      "removal is announced in polite status region"
    );
  }

  // 2. Waitlist-only shopper with no past orders still sees the card
  {
    const { sandbox } = loadSandbox();
    const container = sandbox.document.createElement("div");
    sandbox.YL_ORDERS_PAGE.renderOrders(container, {
      orders: [],
      emailPreferences: {
        bounced: false,
        manualSuppressed: false,
        topics: { lifecycle: true, restock: true, market: true, birthday: true }
      },
      restockSignups: [SAMPLE_SIGNUPS[1]]
    });
    const card = findOne(container, (n) => hasClass(n, "orders-waitlists"));
    assert(Boolean(card), "waitlists card renders even when orders array is empty");
  }

  // 3. Card is omitted when restockSignups is empty
  {
    const { sandbox } = loadSandbox();
    const container = sandbox.document.createElement("div");
    sandbox.YL_ORDERS_PAGE.renderOrders(container, {
      orders: [],
      restockSignups: []
    });
    assert(
      !findOne(container, (n) => hasClass(n, "orders-waitlists")),
      "waitlists card is omitted when restockSignups is empty"
    );
  }

  // 4. XSS safety: dangerous name, variant, and javascript: URL
  {
    const { sandbox } = loadSandbox();
    const container = sandbox.document.createElement("div");
    sandbox.YL_ORDERS_PAGE.renderOrders(container, {
      orders: [],
      restockSignups: [
        {
          id: "rs_xss",
          productId: "ticket-evil",
          variant: "<script>alert(1)</script>",
          name: "<img src=x onerror=alert(1)>",
          kind: "workshop",
          createdAt: Date.UTC(2026, 11, 24),
          inStock: true,
          price: 50,
          url: "javascript:alert(1)"
        }
      ]
    });
    const card = findOne(container, (n) => hasClass(n, "orders-waitlists"));
    const nameEl = findOne(card, (n) => hasClass(n, "orders-waitlist-name"));
    eq(
      nameEl?.textContent,
      "<img src=x onerror=alert(1)> — <script>alert(1)</script>",
      "XSS payload is rendered strictly as textContent"
    );
    assert(
      !findOne(card, (n) => hasClass(n, "orders-waitlist-view-link")),
      "javascript: URL is blocked by safeLinkUrl and no link is rendered"
    );
  }

  // 5. H11: catalogProduct reads real { products: [...] } shape for image, category, maxQty, price, variantDelta
  {
    const { sandbox } = loadSandbox();
    sandbox.window.YL_PRODUCTS = {
      products: [
        {
          id: "lavender-salve",
          name: "Lavender Salve",
          price: 16,
          image: "assets/img/lavender-salve.jpg",
          category: "salves",
          stock: 4,
          variants: {
            options: [{ label: "4 oz", priceDelta: 8 }]
          }
        }
      ]
    };
    let addedItem = null;
    sandbox.YLCart = {
      addItem: (item) => {
        addedItem = item;
      },
      openDrawer: () => {}
    };
    const container = sandbox.document.createElement("div");
    sandbox.YL_ORDERS_PAGE.renderOrders(container, {
      orders: [],
      restockSignups: [
        {
          id: "rs_h11",
          productId: "lavender-salve",
          variant: "4 oz",
          name: "Lavender Salve",
          kind: "product",
          createdAt: Date.UTC(2026, 11, 24),
          inStock: true,
          price: 24,
          url: "/products/lavender-salve.html"
        }
      ]
    });
    const addBtn = findOne(container, (n) => hasClass(n, "orders-waitlist-add-btn"));
    assert(Boolean(addBtn), "H11: Add to cart button rendered for in-stock waitlist item");
    addBtn.dispatchEvent({ type: "click" });
    assert(Boolean(addedItem), "H11: clicking Add to cart invokes YLCart.addItem");
    eq(addedItem.image, "assets/img/lavender-salve.jpg", "H11: preserves catalog image");
    eq(addedItem.category, "salves", "H11: preserves catalog category");
    eq(addedItem.maxQty, 4, "H11: preserves catalog maxQty");
    eq(addedItem.price, 16, "H11: uses catalog base price");
    eq(addedItem.variantDelta, 8, "H11: uses catalog variantDelta");
  }

  console.log(`\norders-waitlists.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();

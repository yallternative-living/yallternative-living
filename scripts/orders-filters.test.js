#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Node-only happy-dom unit suite for assets/js/orders-filters.js
 * (YL_ORDERS_FILTERS) using static fixtures from scripts/fixtures/catalog/.
 *
 * Covers every export:
 *   - STATUS_FILTERS
 *   - isReviewableOrder
 *   - reviewTargetsForLine
 *   - buildReviewHref
 *   - appendItemReviewLinks
 *   - renderOrderItems
 *   - buildQueryString
 *   - mountOrderBrowser (debounced search, submit, clear, status pills,
 *     pagination, empty state + reset, stale reqSeq cancellation, error recovery)
 *   - Zero-innerHTML security invariant
 *
 * Run: node scripts/orders-filters.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");
const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);

const REGULAR_PRODUCTS = (fixtureProducts.products || []).filter(
  (p) => p && p.category !== "gift-cards" && p.category !== "workshops"
);
const SAMPLE_PROD_A = REGULAR_PRODUCTS[0];
const SAMPLE_PROD_B = REGULAR_PRODUCTS[1];
const SAMPLE_BUNDLE = (fixtureProducts.bundles || []).find(
  (b) => b && Array.isArray(b.productIds) && b.productIds.length >= 2
);
if (!SAMPLE_PROD_A || !SAMPLE_PROD_B || !SAMPLE_BUNDLE) {
  throw new Error("Fixture catalog must contain at least 2 products and 1 multi-item bundle");
}

let passed = 0;
let failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}${detail ? " — " + detail : ""}`);
  }
}

function eq(actual, expected, name) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}\n      expected ${e}\n      got      ${a}`);
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function createDomEnv() {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "https://yallternativeliving.com/orders.html" });
  const doc = win.document;

  global.window = win;
  global.document = doc;
  global.HTMLElement = win.HTMLElement;
  global.Element = win.Element;
  global.Node = win.Node;
  global.Event = win.Event;
  global.MouseEvent = win.MouseEvent;

  win.YL_PRODUCTS = fixtureProducts;

  const modPath = require.resolve("../assets/js/orders-filters.js");
  delete require.cache[modPath];
  const ordersFilters = require(modPath);

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  return { win, doc, ordersFilters, el };
}

async function testPureHelpers() {
  console.log("\nPure exports & helpers");
  const { ordersFilters, el, doc } = await createDomEnv();
  const {
    STATUS_FILTERS,
    isReviewableOrder,
    reviewTargetsForLine,
    appendItemReviewLinks,
    buildQueryString
  } = ordersFilters;

  // STATUS_FILTERS
  eq(
    STATUS_FILTERS.map((s) => s[0]),
    ["all", "processing", "shipped", "delivered", "cancelled"],
    "exports expected STATUS_FILTERS keys"
  );

  // isReviewableOrder
  check("delivered shipping order is reviewable", isReviewableOrder({ status: "delivered" }));
  check(
    "case/whitespace normalized status is reviewable",
    isReviewableOrder({ status: "  Delivered ", delivery: " Shipping " })
  );
  check(
    "shipped pickup order is reviewable",
    isReviewableOrder({ status: "shipped", delivery: "pickup" })
  );
  check(
    "fulfilled pickup order is reviewable",
    isReviewableOrder({ status: "fulfilled", delivery: "pickup" })
  );
  check(
    "shipped shipping order is not reviewable yet",
    !isReviewableOrder({ status: "shipped", delivery: "shipping" })
  );
  check(
    "processing order is not reviewable",
    !isReviewableOrder({ status: "processing", delivery: "pickup" })
  );
  check(
    "delivered workshop order is not reviewable",
    !isReviewableOrder({ status: "delivered", delivery: "workshop" })
  );
  check(
    "delivered digital order is not reviewable",
    !isReviewableOrder({ status: "delivered", delivery: "digital" })
  );
  check(
    "null/primitive orders are not reviewable",
    !isReviewableOrder(null) && !isReviewableOrder("x")
  );

  // reviewTargetsForLine
  eq(reviewTargetsForLine(null), [], "returns empty array for null line");
  eq(
    reviewTargetsForLine({ kind: "gift-card", productId: SAMPLE_PROD_A.id }),
    [],
    "skips gift-card kind"
  );
  eq(
    reviewTargetsForLine({ kind: "workshop", productId: SAMPLE_PROD_A.id }),
    [],
    "skips workshop kind"
  );
  eq(
    reviewTargetsForLine({ productId: "yallternative-gift-card" }),
    [],
    "skips gift-card productId"
  );
  eq(reviewTargetsForLine({ productId: "gift-card" }), [], "skips legacy gift-card productId");
  eq(reviewTargetsForLine({ productId: "does-not-exist" }), [], "skips unknown productId");
  eq(
    reviewTargetsForLine({ productId: SAMPLE_PROD_A.id, variant: "2 oz" }),
    [{ id: SAMPLE_PROD_A.id, name: SAMPLE_PROD_A.name, variant: "2 oz" }],
    "resolves single product target with variant"
  );
  eq(
    reviewTargetsForLine({
      productId: "custom-box",
      boxProductIds: [SAMPLE_PROD_A.id, "yallternative-gift-card", SAMPLE_PROD_B.id],
      bundleVariants: { [SAMPLE_PROD_A.id]: "4 oz" }
    }),
    [
      { id: SAMPLE_PROD_A.id, name: SAMPLE_PROD_A.name, variant: "4 oz" },
      { id: SAMPLE_PROD_B.id, name: SAMPLE_PROD_B.name, variant: "" }
    ],
    "expands custom boxProductIds, skipping gift cards and applying bundleVariants"
  );
  eq(
    reviewTargetsForLine({ productId: "bundle-" + SAMPLE_BUNDLE.id }).map((t) => t.id),
    SAMPLE_BUNDLE.productIds,
    "expands bundle- prefixed bundle ID into member product IDs"
  );
  eq(
    reviewTargetsForLine({ productId: SAMPLE_BUNDLE.id }).map((t) => t.id),
    SAMPLE_BUNDLE.productIds,
    "expands raw bundle ID into member product IDs"
  );

  // buildReviewHref behavior (internal helper, verified via appendItemReviewLinks)
  const hrefLi = el("li");
  appendItemReviewLinks(
    hrefLi,
    { status: "delivered", sessionId: "cs_href" },
    { productId: SAMPLE_PROD_A.id, variant: "2 oz & calm" },
    new Set(),
    { el, shortOrderRef: () => "YL-100" }
  );
  eq(
    hrefLi.querySelector("a").getAttribute("href"),
    `/products/${encodeURIComponent(SAMPLE_PROD_A.id)}.html?variant=2%20oz%20%26%20calm&order=YL-100#pdpReviews`,
    "encodes variant and order ref into review href"
  );
  const bareHrefLi = el("li");
  appendItemReviewLinks(
    bareHrefLi,
    { status: "delivered", sessionId: "cs_bare" },
    { productId: SAMPLE_PROD_A.id, variant: "" },
    new Set(),
    { el }
  );
  eq(
    bareHrefLi.querySelector("a").getAttribute("href"),
    `/products/${encodeURIComponent(SAMPLE_PROD_A.id)}.html#pdpReviews`,
    "omits query string when variant and order ref are empty"
  );

  // appendItemReviewLinks
  const li = el("li");
  const seen = new Set();
  const helpers = { el, shortOrderRef: (sid) => "REF-" + String(sid || "").slice(-4) };
  eq(
    appendItemReviewLinks(
      li,
      { status: "processing", sessionId: "cs_1234" },
      { productId: SAMPLE_PROD_A.id },
      seen,
      helpers
    ),
    0,
    "does not append review links for non-reviewable order"
  );
  eq(
    appendItemReviewLinks(
      li,
      { status: "delivered", sessionId: "cs_1234" },
      { productId: SAMPLE_PROD_A.id, variant: "2 oz" },
      seen,
      helpers
    ),
    1,
    "appends single 'Leave a review' link for delivered order"
  );
  eq(li.querySelector("a").textContent, "Leave a review", "labels single link 'Leave a review'");
  check(
    "encodes orderRef from shortOrderRef in href",
    li.querySelector("a").getAttribute("href").includes("order=REF-1234#pdpReviews")
  );
  eq(
    appendItemReviewLinks(
      li,
      { status: "delivered", sessionId: "cs_1234" },
      { productId: SAMPLE_PROD_A.id },
      seen,
      helpers
    ),
    0,
    "deduplicates review links via seenIds Set"
  );
  const bundleLi = doc.createElement("li");
  const bundleAdded = appendItemReviewLinks(
    bundleLi,
    { status: "delivered", sessionId: "cs_9999" },
    { productId: "bundle-" + SAMPLE_BUNDLE.id },
    new Set(),
    helpers
  );
  eq(bundleAdded, SAMPLE_BUNDLE.productIds.length, "appends one review link per bundle member");
  check(
    "labels multi-target links with 'Review <name>'",
    Array.from(bundleLi.querySelectorAll("a")).every((a) => a.textContent.startsWith("Review "))
  );

  // buildQueryString
  eq(buildQueryString(null), "", "buildQueryString returns empty string for null");
  eq(
    buildQueryString({ status: "all", q: "   ", offset: 0, limit: 0, ordersOnly: false }),
    "",
    "omits default/empty query params"
  );
  eq(
    buildQueryString({
      status: "  Delivered ",
      q: "  salve #42 ",
      offset: 10.9,
      limit: 20.7,
      ordersOnly: true
    }),
    "status=delivered&q=salve%20%2342&offset=10&limit=20&ordersOnly=1",
    "encodes status, trimmed q, floored offset/limit, and ordersOnly"
  );
}

async function testRenderOrderItems() {
  console.log("\nrenderOrderItems");
  const { win, ordersFilters, el } = await createDomEnv();
  const tr = (_k, v, fb) => (typeof fb === "string" ? fb : v);
  const money = (cents) => (cents ? "$" + (cents / 100).toFixed(2) : "");
  const addedLines = [];
  win.YLCart = { addItem: (line) => addedLines.push(line) };

  const emptyNode = ordersFilters.renderOrderItems({ items: [] }, { el, tr, money });
  check("renders fallback paragraph when order has no items", emptyNode.tagName === "P");

  const listNode = ordersFilters.renderOrderItems(
    {
      status: "delivered",
      currency: "usd",
      sessionId: "cs_5555",
      items: [
        {
          name: '<img src=x onerror="alert(1)">' + SAMPLE_PROD_A.name,
          quantity: 2,
          unitCents: 1800,
          reorderable: true,
          productId: SAMPLE_PROD_A.id
        },
        {
          name: SAMPLE_PROD_B.name,
          quantity: 1,
          unitCents: 1200,
          reorderable: false,
          productId: SAMPLE_PROD_B.id
        }
      ]
    },
    {
      el,
      tr,
      money,
      safeProductHref: (id) => `/products/${id}.html`,
      shortOrderRef: () => "5555",
      label: (node, text) => node.setAttribute("aria-label", text),
      mkBtn: (cls, text, onClick) => {
        const b = el("button", cls, text);
        b.addEventListener("click", onClick);
        return b;
      },
      makeNotifyBtn: (detail, itemName) =>
        el("button", "notify-btn", "Notify " + itemName + " (" + detail.reason + ")"),
      cartLinesFor: (_order, rowStates) => {
        rowStates[0] = {
          ok: true,
          entry: { id: SAMPLE_PROD_A.id },
          cartLine: { id: SAMPLE_PROD_A.id, qty: 2 }
        };
        rowStates[1] = {
          ok: false,
          detail: { canNotify: true, productId: SAMPLE_PROD_B.id, reason: "coming_soon" }
        };
      }
    }
  );

  check(
    "renders zero injected HTML elements for malicious item name",
    listNode.querySelectorAll("img").length === 0
  );
  check(
    "renders product link for reorderable available item",
    Boolean(listNode.querySelector("a.orders-item-link"))
  );
  check(
    "renders Coming soon badge for coming_soon item",
    listNode.textContent.includes("Coming soon")
  );
  check(
    "renders notify button for unavailable item",
    Boolean(listNode.querySelector(".notify-btn"))
  );
  const buyAgainBtn = listNode.querySelector(".orders-buy-again-btn");
  check("renders Buy again button for available item", Boolean(buyAgainBtn));
  buyAgainBtn.click();
  eq(addedLines, [{ id: SAMPLE_PROD_A.id, qty: 2 }], "Buy again calls YLCart.addItem");
  eq(
    listNode.querySelectorAll(".orders-item-review-link").length,
    2,
    "appends per-item review links for delivered order"
  );
}

async function testMountOrderBrowser() {
  console.log("\nmountOrderBrowser");
  const { win, doc, ordersFilters, el } = await createDomEnv();
  const makeOrder = (id, status, sessionId) => ({ id, status, sessionId });
  const renderOrder = (ord) => {
    const node = el("article", "order-card", `${ord.id}:${ord.status}`);
    node.setAttribute("data-order-id", ord.id);
    if (Array.isArray(ord.claims)) node.setAttribute("data-claims", String(ord.claims.length));
    if (Array.isArray(ord.changeRequests)) {
      node.setAttribute("data-changes", String(ord.changeRequests.length));
    }
    return node;
  };

  // Hidden toolbar when totalAllCount <= 0
  const zeroHost = el("div");
  ordersFilters.mountOrderBrowser(
    zeroHost,
    { orders: [], totalCount: 0, totalAllCount: 0, hasMore: false },
    { el, renderOrder, fetchPage: () => Promise.resolve({ status: 200, data: { orders: [] } }) }
  );
  check("hides toolbar when totalAllCount is 0", zeroHost.querySelector(".orders-toolbar").hidden);
  check(
    "hides empty-filter banner when totalAllCount is 0",
    zeroHost.querySelector(".orders-filter-empty").hidden
  );

  // Active order browser
  const host = el("div");
  doc.body.appendChild(host);
  const queries = [];
  let nextFetchImpl = (q) => {
    queries.push(q);
    return Promise.resolve({
      status: 200,
      data: { orders: [], totalCount: 0, totalAllCount: 3, hasMore: false, nextOffset: null }
    });
  };

  ordersFilters.mountOrderBrowser(
    host,
    {
      orders: [makeOrder("o1", "delivered", "cs_1"), makeOrder("o2", "processing", "cs_2")],
      claims: [{ sessionId: "cs_1", id: "cl_1" }],
      changeRequests: [{ sessionId: "cs_2", id: "cr_1" }],
      totalCount: 3,
      totalAllCount: 3,
      hasMore: true,
      nextOffset: 2,
      statusCounts: { all: 3, delivered: 2, processing: 1 }
    },
    { el, renderOrder, fetchPage: (q) => nextFetchImpl(q) }
  );

  const searchInput = host.querySelector("#ordersSearchInput");
  const clearBtn = host.querySelector(".orders-search-clear");
  const searchForm = host.querySelector(".orders-search-form");
  const pillsWrap = host.querySelector(".orders-status-pills");
  const summary = host.querySelector(".orders-result-summary");
  const listEl = host.querySelector(".orders-list");
  const emptyEl = host.querySelector(".orders-filter-empty");
  const pagerEl = host.querySelector(".orders-pagination");

  eq(listEl.querySelectorAll(".order-card").length, 2, "renders initial orders");
  eq(
    listEl.querySelector('[data-order-id="o1"]').getAttribute("data-claims"),
    "1",
    "decorates order with matching top-level claims"
  );
  eq(
    listEl.querySelector('[data-order-id="o2"]').getAttribute("data-changes"),
    "1",
    "decorates order with matching top-level changeRequests"
  );
  eq(summary.textContent, "Showing 2 of 3 orders", "renders initial result summary");
  check(
    "displays pill counts from statusCounts",
    host.querySelector('[data-status-filter="delivered"]').textContent === "Delivered (2)"
  );
  check("shows pagination button when hasMore is true", !pagerEl.hidden);

  // Pagination append
  const page2 = deferred();
  nextFetchImpl = (q) => {
    queries.push(q);
    return page2.promise;
  };
  pagerEl.querySelector(".orders-load-more-btn").click();
  check(
    "disables Load more button while loading",
    pagerEl.querySelector(".orders-load-more-btn").disabled
  );
  eq(
    queries[0],
    { status: "all", q: "", offset: 2, ordersOnly: true },
    "requests nextOffset on Load more"
  );
  page2.resolve({
    status: 200,
    data: {
      orders: [makeOrder("o3", "delivered", "cs_3")],
      totalCount: 3,
      totalAllCount: 3,
      hasMore: false,
      nextOffset: null
    }
  });
  await flushMicrotasks();
  eq(listEl.querySelectorAll(".order-card").length, 3, "appends page 2 orders");
  check("hides pagination when hasMore becomes false", pagerEl.hidden);

  // Status pill click + duplicate pill no-op
  queries.length = 0;
  nextFetchImpl = (q) => {
    queries.push(q);
    return Promise.resolve({
      status: 200,
      data: {
        orders: [makeOrder("o1", "delivered", "cs_1")],
        totalCount: 1,
        totalAllCount: 3,
        hasMore: false,
        nextOffset: null
      }
    });
  };
  host.querySelector('[data-status-filter="all"]').click();
  await flushMicrotasks();
  eq(queries.length, 0, "clicking active pill is a no-op");
  host.querySelector('[data-status-filter="delivered"]').click();
  await flushMicrotasks();
  eq(
    queries[0],
    { status: "delivered", q: "", offset: 0, ordersOnly: true },
    "filters by clicked status pill"
  );
  eq(summary.textContent, "Showing 1 of 1 order", "uses singular 'order' when totalCount === 1");
  eq(
    host.querySelector('[data-status-filter="delivered"]').getAttribute("aria-pressed"),
    "true",
    "sets aria-pressed=true on active status pill"
  );

  // Debounced search input
  queries.length = 0;
  searchInput.value = "  salve ";
  searchInput.dispatchEvent(new win.Event("input"));
  check("shows clear button when search input has text", !clearBtn.hidden);
  eq(queries.length, 0, "debounces search input instead of querying synchronously");
  await new Promise((resolve) => setTimeout(resolve, 310));
  await flushMicrotasks();
  eq(
    queries[0],
    { status: "delivered", q: "salve", offset: 0, ordersOnly: true },
    "queries trimmed text after 250ms debounce"
  );

  // Search form submit bypasses debounce immediately
  queries.length = 0;
  searchInput.value = "balm";
  searchInput.dispatchEvent(new win.Event("input"));
  searchForm.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(
    queries[0],
    { status: "delivered", q: "balm", offset: 0, ordersOnly: true },
    "queries immediately on search form submit"
  );

  // Stale reqSeq cancellation
  const slowReq = deferred();
  const fastReq = deferred();
  let callNum = 0;
  nextFetchImpl = (q) => {
    queries.push(q);
    callNum++;
    return callNum === 1 ? slowReq.promise : fastReq.promise;
  };
  searchInput.value = "first";
  searchForm.dispatchEvent(new win.Event("submit", { cancelable: true }));
  searchInput.value = "second";
  searchForm.dispatchEvent(new win.Event("submit", { cancelable: true }));
  fastReq.resolve({
    status: 200,
    data: {
      orders: [makeOrder("fresh", "delivered", "cs_fresh")],
      totalCount: 1,
      totalAllCount: 3,
      hasMore: false
    }
  });
  await flushMicrotasks();
  slowReq.resolve({
    status: 200,
    data: {
      orders: [makeOrder("stale", "delivered", "cs_stale")],
      totalCount: 99,
      totalAllCount: 99,
      hasMore: false
    }
  });
  await flushMicrotasks();
  eq(
    Array.from(listEl.querySelectorAll(".order-card")).map((n) => n.getAttribute("data-order-id")),
    ["fresh"],
    "ignores stale out-of-order response using reqSeq guard"
  );
  eq(summary.textContent, "Showing 1 of 1 order", "does not overwrite summary with stale response");

  // Empty state + Reset filters
  nextFetchImpl = () =>
    Promise.resolve({
      status: 200,
      data: { orders: [], totalCount: 0, totalAllCount: 3, hasMore: false }
    });
  pillsWrap.querySelector('[data-status-filter="cancelled"]').click();
  await flushMicrotasks();
  check("shows empty-filter state when filtered results are empty", !emptyEl.hidden);
  eq(
    summary.textContent,
    "No matching orders found.",
    "updates summary for empty filtered results"
  );

  let focused = false;
  searchInput.focus = () => {
    focused = true;
  };
  nextFetchImpl = (q) => {
    queries.push(q);
    return Promise.resolve({
      status: 200,
      data: {
        orders: [makeOrder("o1", "delivered", "cs_1")],
        totalCount: 1,
        totalAllCount: 3,
        hasMore: false
      }
    });
  };
  queries.length = 0;
  emptyEl.querySelector(".orders-reset-filters-btn").click();
  await flushMicrotasks();
  eq(
    queries[0],
    { status: "all", q: "", offset: 0, ordersOnly: true },
    "Reset filters clears status and q"
  );
  check("Reset filters focuses search input", focused);
  check("hides empty state once rows return", emptyEl.hidden);

  // Clear button
  searchInput.value = "temp";
  clearBtn.hidden = false;
  focused = false;
  queries.length = 0;
  clearBtn.click();
  await flushMicrotasks();
  eq(searchInput.value, "", "Clear button clears input value");
  check("Clear button hides itself and focuses search input", clearBtn.hidden && focused);
  eq(
    queries[0],
    { status: "all", q: "", offset: 0, ordersOnly: true },
    "Clear button triggers fresh query"
  );

  // Error recovery: non-200 status and rejected promise
  nextFetchImpl = () => Promise.resolve({ status: 500, data: null });
  pillsWrap.querySelector('[data-status-filter="shipped"]').click();
  await flushMicrotasks();
  check(
    "shows error summary on non-200 response",
    summary.textContent.includes("couldn't update your orders")
  );
  nextFetchImpl = () => Promise.reject(new Error("network down"));
  pillsWrap.querySelector('[data-status-filter="processing"]').click();
  await flushMicrotasks();
  check(
    "shows error summary on rejected fetchPage promise",
    summary.textContent.includes("couldn't update your orders")
  );
}

function testZeroInnerHtmlInvariant() {
  console.log("\nSecurity invariant");
  for (const rel of ["assets/js/orders-filters.js", "assets/js/orders-review-drawer.js"]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    check(
      `${rel} contains zero innerHTML/outerHTML/insertAdjacentHTML usage`,
      !/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(stripped)
    );
  }
}

async function testReviewedBadgesAndDrawerIntercept() {
  console.log("\nReviewed badges & inline drawer intercept");
  const { ordersFilters, el } = await createDomEnv();
  const order = {
    status: "delivered",
    sessionId: "cs_test_rev_12345678",
    reviewedProductIds: [SAMPLE_PROD_A.id],
    items: [
      { productId: SAMPLE_PROD_A.id, name: SAMPLE_PROD_A.name, quantity: 1 },
      { productId: SAMPLE_PROD_B.id, name: SAMPLE_PROD_B.name, quantity: 1 }
    ]
  };
  const targets = ordersFilters.reviewTargetsForOrder(order, {});
  eq(
    targets.map((t) => t.id),
    [SAMPLE_PROD_A.id, SAMPLE_PROD_B.id],
    "reviewTargetsForOrder collects deduplicated targets across items"
  );

  const clicked = [];
  let sessionActive = false;
  const listNode = ordersFilters.renderOrderItems(order, {
    el,
    tr: (_k, _v, f) => (typeof f === "string" ? f : _v),
    money: () => "$12.00",
    shortOrderRef: () => "12345678",
    hasReviewSession: () => sessionActive,
    onReviewItem: (ord, target) => clicked.push({ ref: ord.sessionId, id: target.id })
  });

  const badges = listNode.querySelectorAll(".orders-item-reviewed-badge");
  const links = listNode.querySelectorAll(".orders-item-review-link");
  eq(badges.length, 1, "renders Reviewed badge for reviewedProductIds item");
  eq(badges[0].textContent, "Reviewed", "badge text is Reviewed");
  eq(links.length, 1, "renders Leave a review link only for unreviewed item");
  check(
    "unreviewed item keeps PDP fallback href",
    links[0].getAttribute("href").includes(`/products/${SAMPLE_PROD_B.id}.html`)
  );

  // Without active session, clicking does NOT intercept (falls back to PDP link)
  links[0].click();
  eq(clicked.length, 0, "does not intercept click when orders-session is inactive");

  // With active session, clicking opens the inline drawer for that item
  sessionActive = true;
  links[0].click();
  eq(
    clicked,
    [{ ref: "cs_test_rev_12345678", id: SAMPLE_PROD_B.id }],
    "intercepts click and passes order + product target when orders-session is active"
  );
}

async function main() {
  console.log("orders-filters.test.js");
  await testPureHelpers();
  await testRenderOrderItems();
  await testMountOrderBrowser();
  await testReviewedBadgesAndDrawerIntercept();
  testZeroInnerHtmlInvariant();
  console.log(`\norders-filters.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

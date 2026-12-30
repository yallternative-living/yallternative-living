#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Standalone unit tests for assets/js/ugc-feed.js.
 *
 * Imports makeUgcFeed directly, injects spy dependencies, loads static fallback
 * posts from scripts/fixtures/catalog/social-feed.json, and verifies:
 *  - Exact gridElem.innerHTML write counts and wireReveal call counts across
 *    static-only loads, non-production hosts, webdriver sessions, non-OK HTTP
 *    responses (402, 500), network rejections, empty live payloads, and live
 *    Behold.so hydration.
 *  - All initUgcFeed homepage and shop-page hydration / anchor-selection paths.
 *
 * Run: node scripts/ugc-feed.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const makeUgcFeed = require("../assets/js/ugc-feed.js");

const FIXTURE_SOCIAL_FEED = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/catalog/social-feed.json"), "utf8")
);

const unhandledRejections = [];
process.on("unhandledRejection", (reason) => {
  unhandledRejections.push(reason);
});

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

function flushMicrotasks(ticks = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => {});
  }
  return p;
}

function createTrackedGrid() {
  let html = "";
  let writeCount = 0;
  const grid = {
    get writeCount() {
      return writeCount;
    },
    get innerHTML() {
      return html;
    },
    set innerHTML(val) {
      writeCount++;
      html = String(val);
    }
  };
  return grid;
}

function createSection(display = "none", previousElementSibling = null) {
  return {
    style: { display },
    previousElementSibling
  };
}

function setGlobalNavigator(value) {
  Object.defineProperty(globalThis, "navigator", {
    value,
    configurable: true,
    writable: true
  });
}

function createHarness(options = {}) {
  const {
    hostname = "yallternativeliving.com",
    hash = "",
    windowWebdriver = false,
    globalWebdriver = false,
    enableSocialFeed = true,
    instagramFeedId = "",
    siteConfig = null,
    socialFeed = structuredClone(FIXTURE_SOCIAL_FEED),
    products = { products: [] },
    elementsById = {},
    ylUtils = undefined,
    fetchImpl = null
  } = options;

  const calls = {
    wireReveal: [],
    byId: [],
    pictureHTML: [],
    instagramPermalink: [],
    safeImageSrc: [],
    attrEsc: [],
    i18nVarsAttr: [],
    fetch: []
  };

  const spies = {
    _S: { bag: "<path/>" },
    enableSocialFeed,
    instagramFeedId,
    wireReveal(section) {
      calls.wireReveal.push(section);
    },
    byId(id) {
      calls.byId.push(id);
      return Object.hasOwn(elementsById, id) ? elementsById[id] : null;
    },
    pictureHTML(item, opts) {
      calls.pictureHTML.push({ item, opts });
      return `<picture><img src="${item.image}" alt="${opts.alt}"></picture>`;
    },
    instagramPermalink(url) {
      calls.instagramPermalink.push(url);
      if (typeof url !== "string") return "";
      const trimmed = url.trim();
      return /^https:\/\/(?:www\.)?instagram\.com\//i.test(trimmed) ? trimmed : "";
    },
    safeImageSrc(src) {
      calls.safeImageSrc.push(src);
      return typeof src === "string" ? src.trim() : "";
    },
    attrEsc(val) {
      calls.attrEsc.push(val);
      return String(val == null ? "" : val)
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    },
    i18nVarsAttr(obj) {
      calls.i18nVarsAttr.push(obj);
      return JSON.stringify(obj).replace(/"/g, "&quot;");
    }
  };

  globalThis.window = {
    location: { hostname, hash },
    navigator: { webdriver: windowWebdriver },
    YL_CONTENT: siteConfig ? { site: siteConfig } : undefined,
    YL_SOCIAL_FEED: socialFeed,
    YL_PRODUCTS: products,
    YL_UTILS: ylUtils
  };
  setGlobalNavigator({ webdriver: globalWebdriver });

  globalThis.fetch = (url) => {
    calls.fetch.push(url);
    if (fetchImpl) return fetchImpl(url);
    return Promise.reject(new Error("Unexpected fetch call in test: " + url));
  };

  const api = makeUgcFeed(spies);
  return { api, calls };
}

(async function run() {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  try {
    console.log("=== 1. renderUgcFeed write counts and fallback paths ===");

    await test("disabled social feed or missing DOM elements performs zero writes and zero wireReveal calls", async () => {
      const { api, calls } = createHarness({
        enableSocialFeed: false,
        instagramFeedId: "feed-123"
      });
      const grid = createTrackedGrid();
      const section = createSection("none");
      api.renderUgcFeed(grid, section);
      await flushMicrotasks();

      assert.strictEqual(grid.writeCount, 0);
      assert.strictEqual(calls.wireReveal.length, 0);
      assert.strictEqual(calls.fetch.length, 0);
      assert.strictEqual(section.style.display, "none");

      const enabled = createHarness({ enableSocialFeed: true });
      enabled.api.renderUgcFeed(null, section);
      enabled.api.renderUgcFeed(grid, null);
      assert.strictEqual(grid.writeCount, 0);
      assert.strictEqual(enabled.calls.wireReveal.length, 0);
    });

    await test("static-only load (empty instagramFeedId) writes innerHTML once and calls wireReveal once", async () => {
      const { api, calls } = createHarness({
        hostname: "yallternativeliving.com",
        siteConfig: { enableSocialFeed: true, instagramFeedId: "" }
      });
      const grid = createTrackedGrid();
      const section = createSection("none");

      api.renderUgcFeed(grid, section);
      await flushMicrotasks();

      assert.strictEqual(grid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(calls.wireReveal[0], section);
      assert.strictEqual(calls.fetch.length, 0);
      assert.strictEqual(section.style.display, "block");
      assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));
      assert.strictEqual(calls.pictureHTML.length, FIXTURE_SOCIAL_FEED.posts.length);
      assert.strictEqual(calls.safeImageSrc.length, FIXTURE_SOCIAL_FEED.posts.length);
      assert.strictEqual(calls.instagramPermalink.length, FIXTURE_SOCIAL_FEED.posts.length);
      assert.ok(calls.attrEsc.length > 0);
    });

    await test("non-production host skips live fetch and renders static fallback exactly once", async () => {
      const { api, calls } = createHarness({
        hostname: "localhost",
        siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-live-id" }
      });
      const grid = createTrackedGrid();
      const section = createSection("none");

      assert.strictEqual(api.shouldFetchLiveSocialFeed(), false);
      api.renderUgcFeed(grid, section);
      await flushMicrotasks();

      assert.strictEqual(grid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(calls.fetch.length, 0);
      assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].productName));
    });

    await test("webdriver sessions (window.navigator and global navigator) skip live fetch and render once", async () => {
      for (const flags of [
        { windowWebdriver: true, globalWebdriver: false },
        { windowWebdriver: false, globalWebdriver: true }
      ]) {
        const { api, calls } = createHarness({
          hostname: "www.yallternativeliving.com",
          windowWebdriver: flags.windowWebdriver,
          globalWebdriver: flags.globalWebdriver,
          siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-live-id" }
        });
        const grid = createTrackedGrid();
        const section = createSection("none");

        assert.strictEqual(api.shouldFetchLiveSocialFeed(), false);
        api.renderUgcFeed(grid, section);
        await flushMicrotasks();

        assert.strictEqual(grid.writeCount, 1);
        assert.strictEqual(calls.wireReveal.length, 1);
        assert.strictEqual(calls.fetch.length, 0);
      }
    });

    await test("non-OK HTTP responses (402 and 500) keep initial static render without rewriting DOM", async () => {
      for (const status of [402, 500]) {
        const { api, calls } = createHarness({
          hostname: "yallternativeliving.com",
          siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-overage" },
          fetchImpl: () => Promise.resolve({ ok: false, status })
        });
        const grid = createTrackedGrid();
        const section = createSection("none");

        api.renderUgcFeed(grid, section);
        assert.strictEqual(grid.writeCount, 1, `sync initial paint for HTTP ${status}`);
        await flushMicrotasks();

        assert.strictEqual(calls.fetch.length, 1);
        assert.strictEqual(grid.writeCount, 1, `no second write on HTTP ${status}`);
        assert.strictEqual(calls.wireReveal.length, 1, `single wireReveal on HTTP ${status}`);
        assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));
      }
    });

    await test("network fetch rejection keeps initial static render with no unhandled rejection", async () => {
      const rejectionsBefore = unhandledRejections.length;
      const { api, calls } = createHarness({
        hostname: "yallternativeliving.com",
        siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-offline" },
        fetchImpl: () => Promise.reject(new Error("ECONNRESET"))
      });
      const grid = createTrackedGrid();
      const section = createSection("none");

      api.renderUgcFeed(grid, section);
      await flushMicrotasks();

      assert.strictEqual(calls.fetch.length, 1);
      assert.strictEqual(grid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(unhandledRejections.length, rejectionsBefore);
      assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));
    });

    await test("empty live payloads ([] and { posts: [] }) keep initial static render without rewriting DOM", async () => {
      for (const payload of [[], { username: "yallternativeliving", posts: [] }]) {
        const { api, calls } = createHarness({
          hostname: "yallternativeliving.com",
          siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-empty" },
          fetchImpl: () => Promise.resolve({ ok: true, json: () => Promise.resolve(payload) })
        });
        const grid = createTrackedGrid();
        const section = createSection("none");

        api.renderUgcFeed(grid, section);
        await flushMicrotasks();

        assert.strictEqual(calls.fetch.length, 1);
        assert.strictEqual(grid.writeCount, 1);
        assert.strictEqual(calls.wireReveal.length, 1);
        assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));
      }
    });

    await test("successful live Behold.so hydration writes innerHTML twice and calls wireReveal twice", async () => {
      const { api, calls } = createHarness({
        hostname: "yallternativeliving.com",
        siteConfig: { enableSocialFeed: true, instagramFeedId: "behold-live-ok" },
        fetchImpl: () =>
          Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                username: "yallternativeliving",
                posts: [
                  {
                    id: "live-1",
                    permalink: "https://www.instagram.com/p/LIVE001/",
                    sizes: { medium: { mediaUrl: "https://behold.pictures/live-1.webp" } },
                    caption: "Live studio pour straight from the workshop",
                    altText: "Live studio pour photo"
                  }
                ]
              })
          })
      });
      const grid = createTrackedGrid();
      const section = createSection("none");

      api.renderUgcFeed(grid, section);
      assert.strictEqual(grid.writeCount, 1, "synchronous static paint for zero CLS");
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.ok(grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));

      await flushMicrotasks();

      assert.strictEqual(calls.fetch.length, 1);
      assert.strictEqual(calls.fetch[0], "https://feeds.behold.so/behold-live-ok");
      assert.strictEqual(grid.writeCount, 2, "live payload replaces initial static paint");
      assert.strictEqual(calls.wireReveal.length, 2);
      assert.ok(grid.innerHTML.includes("Live studio pour straight from the workshop"));
      assert.ok(grid.innerHTML.includes("https://behold.pictures/live-1.webp"));
      assert.ok(!grid.innerHTML.includes(FIXTURE_SOCIAL_FEED.posts[0].caption));
      assert.strictEqual(calls.i18nVarsAttr.length, 1);
      assert.deepStrictEqual(calls.i18nVarsAttr[0], { handle: "@yallternativeliving" });
    });

    console.log("\n=== 2. initUgcFeed hydration and anchor selection ===");

    await test("initUgcFeed renders homepage socialFeedGrid when home elements are present", async () => {
      const homeGrid = createTrackedGrid();
      const homeSection = createSection("none");
      const { api, calls } = createHarness({
        elementsById: {
          socialFeedGrid: homeGrid,
          homeSocialFeed: homeSection
        }
      });

      api.initUgcFeed();
      await flushMicrotasks();

      assert.strictEqual(homeGrid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(calls.wireReveal[0], homeSection);
      assert.strictEqual(homeSection.style.display, "block");
      assert.deepStrictEqual(calls.byId, [
        "socialFeedGrid",
        "homeSocialFeed",
        "shopSocialFeedGrid",
        "shopSocialFeed"
      ]);
    });

    await test("initUgcFeed observes previousElementSibling when shopSocialFeed is hidden", async () => {
      const shopGrid = createTrackedGrid();
      const prevSibling = { id: "shopCatalogSection" };
      const shopSection = createSection("none", prevSibling);
      const observeCalls = [];
      const { api, calls } = createHarness({
        elementsById: {
          shopSocialFeedGrid: shopGrid,
          shopSocialFeed: shopSection
        },
        ylUtils: {
          observeNear(anchor, cb) {
            observeCalls.push({ anchor, cb });
          }
        }
      });

      api.initUgcFeed();
      assert.strictEqual(shopGrid.writeCount, 0, "does not hydrate eagerly before observer fires");
      assert.strictEqual(calls.wireReveal.length, 0);
      assert.strictEqual(observeCalls.length, 1);
      assert.strictEqual(observeCalls[0].anchor, prevSibling);

      observeCalls[0].cb();
      await flushMicrotasks();
      assert.strictEqual(shopGrid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(calls.wireReveal[0], shopSection);
    });

    await test("initUgcFeed falls back to shopSocialFeed section when hidden and no previousElementSibling exists", async () => {
      const shopGrid = createTrackedGrid();
      const shopSection = createSection("none", null);
      const observeCalls = [];
      const { api, calls } = createHarness({
        elementsById: {
          shopSocialFeedGrid: shopGrid,
          shopSocialFeed: shopSection
        },
        ylUtils: {
          observeNear(anchor, cb) {
            observeCalls.push({ anchor, cb });
          }
        }
      });

      api.initUgcFeed();
      assert.strictEqual(shopGrid.writeCount, 0);
      assert.strictEqual(observeCalls.length, 1);
      assert.strictEqual(observeCalls[0].anchor, shopSection);

      observeCalls[0].cb();
      await flushMicrotasks();
      assert.strictEqual(shopGrid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
    });

    await test("initUgcFeed observes shopSocialFeed directly when section is already visible", async () => {
      const shopGrid = createTrackedGrid();
      const prevSibling = { id: "shopCatalogSection" };
      const shopSection = createSection("block", prevSibling);
      const observeCalls = [];
      const { api, calls } = createHarness({
        elementsById: {
          shopSocialFeedGrid: shopGrid,
          shopSocialFeed: shopSection
        },
        ylUtils: {
          observeNear(anchor, cb) {
            observeCalls.push({ anchor, cb });
          }
        }
      });

      api.initUgcFeed();
      assert.strictEqual(shopGrid.writeCount, 0);
      assert.strictEqual(observeCalls.length, 1);
      assert.strictEqual(observeCalls[0].anchor, shopSection);

      observeCalls[0].cb();
      await flushMicrotasks();
      assert.strictEqual(shopGrid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
    });

    await test("initUgcFeed hydrates shopSocialFeed eagerly when URL hash is #shopSocialFeed", async () => {
      const shopGrid = createTrackedGrid();
      const shopSection = createSection("none", { id: "shopCatalogSection" });
      const observeCalls = [];
      const { api, calls } = createHarness({
        hash: "#shopSocialFeed",
        elementsById: {
          shopSocialFeedGrid: shopGrid,
          shopSocialFeed: shopSection
        },
        ylUtils: {
          observeNear(anchor, cb) {
            observeCalls.push({ anchor, cb });
          }
        }
      });

      api.initUgcFeed();
      await flushMicrotasks();

      assert.strictEqual(observeCalls.length, 0);
      assert.strictEqual(shopGrid.writeCount, 1);
      assert.strictEqual(calls.wireReveal.length, 1);
      assert.strictEqual(shopSection.style.display, "block");
    });

    await test("initUgcFeed hydrates shopSocialFeed eagerly when YL_UTILS.observeNear is absent", async () => {
      for (const ylUtils of [undefined, {}]) {
        const shopGrid = createTrackedGrid();
        const shopSection = createSection("none", { id: "shopCatalogSection" });
        const { api, calls } = createHarness({
          elementsById: {
            shopSocialFeedGrid: shopGrid,
            shopSocialFeed: shopSection
          },
          ylUtils
        });

        api.initUgcFeed();
        await flushMicrotasks();

        assert.strictEqual(shopGrid.writeCount, 1);
        assert.strictEqual(calls.wireReveal.length, 1);
        assert.strictEqual(shopSection.style.display, "block");
      }
    });

    assert.strictEqual(
      unhandledRejections.length,
      0,
      `Expected 0 unhandled rejections, got ${unhandledRejections.length}`
    );
  } finally {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
    if (origNavDesc) {
      Object.defineProperty(globalThis, "navigator", origNavDesc);
    }
  }

  console.log(`\nugc-feed.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

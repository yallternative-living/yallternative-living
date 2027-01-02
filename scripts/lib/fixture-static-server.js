"use strict";

/**
 * @fileoverview Shared fixture-overlay static server and deterministic catalog
 * selector helpers for browser regression suites.
 *
 * Wraps `startStaticServer` from `scripts/serve.js` via its `onRequest` hook so
 * loopback binding, Host header checks, path traversal containment, and cache
 * headers remain active while requests for `/assets/data/*.json` and
 * `/assets/js/*-data.js` are served from `scripts/fixtures/catalog/` (with
 * optional per-test overrides).
 */

const fs = require("fs");
const path = require("path");
const { startStaticServer } = require("../serve.js");

const ROOT_DIR = path.resolve(__dirname, "../..");
const FIXTURE_CATALOG_DIR = path.resolve(ROOT_DIR, "scripts/fixtures/catalog");

const FIXTURE_OVERLAY_ROUTES = Object.freeze({
  "/assets/data/products.json": "products.json",
  "/assets/data/catalog-config.json": "catalog-config.json",
  "/assets/data/content.json": "content.json",
  "/assets/data/events.json": "events.json",
  "/assets/data/quiz.json": "quiz.json",
  "/assets/data/site-reviews.json": "site-reviews.json",
  "/assets/data/social-feed.json": "social-feed.json",
  "/assets/data/wholesale.json": "wholesale.json",
  "/assets/js/products-data.js": "products-data.js",
  "/assets/js/products-details-data.js": "products-details-data.js",
  "/assets/js/events-data.js": "events-data.js",
  "/assets/js/events-past-data.js": "events-past-data.js",
  "/assets/js/site-reviews-data.js": "site-reviews-data.js",
  "/assets/js/content-data.js": "content-data.js",
  "/assets/js/quiz-data.js": "quiz-data.js",
  "/assets/js/journal-data.js": "journal-data.js",
  "/assets/js/social-feed-data.js": "social-feed-data.js",
  "/assets/js/search-data.js": "search-data.js"
});

const SUBDIR_OVERLAY_RE = /^\/assets\/data\/(products|journal)\/([a-z0-9_-]+\.json)$/i;
const OVERLAY_CACHE_HEADERS = Object.freeze({ "Cache-Control": "no-cache" });

let cachedCatalog = null;
let cachedContent = null;
let cachedEvents = null;

function contentTypeForPath(pathname) {
  const ext = path.extname(pathname).toLowerCase();
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  return "application/octet-stream";
}

function resolveExtraHeaders(headersOpt, info) {
  if (!headersOpt) return {};
  if (typeof headersOpt === "function") {
    return headersOpt(info) || {};
  }
  return headersOpt;
}

/**
 * Load a fresh deep clone of `scripts/fixtures/catalog/products.json`.
 * @return {!Object}
 */
function loadFixtureCatalog() {
  if (!cachedCatalog) {
    cachedCatalog = JSON.parse(
      fs.readFileSync(path.join(FIXTURE_CATALOG_DIR, "products.json"), "utf8")
    );
  }
  return structuredClone(cachedCatalog);
}

/**
 * Load a fresh deep clone of `scripts/fixtures/catalog/content.json`.
 * @return {!Object}
 */
function loadFixtureContent() {
  if (!cachedContent) {
    cachedContent = JSON.parse(
      fs.readFileSync(path.join(FIXTURE_CATALOG_DIR, "content.json"), "utf8")
    );
  }
  return structuredClone(cachedContent);
}

/**
 * Load a fresh deep clone of `scripts/fixtures/catalog/events.json`.
 * @return {!Object}
 */
function loadFixtureEvents() {
  if (!cachedEvents) {
    cachedEvents = JSON.parse(
      fs.readFileSync(path.join(FIXTURE_CATALOG_DIR, "events.json"), "utf8")
    );
  }
  return structuredClone(cachedEvents);
}

/**
 * Resolve a request pathname to a fixture file path under
 * `scripts/fixtures/catalog/`, or null if the pathname is not overlaid.
 * @param {string} pathname
 * @return {?string}
 */
function resolveFixtureOverlayFile(pathname) {
  if (Object.hasOwn(FIXTURE_OVERLAY_ROUTES, pathname)) {
    const filePath = path.join(FIXTURE_CATALOG_DIR, FIXTURE_OVERLAY_ROUTES[pathname]);
    return fs.existsSync(filePath) ? filePath : null;
  }
  const subMatch = SUBDIR_OVERLAY_RE.exec(pathname);
  if (subMatch) {
    const filePath = path.join(FIXTURE_CATALOG_DIR, subMatch[1], subMatch[2]);
    return fs.existsSync(filePath) ? filePath : null;
  }
  return null;
}

/**
 * Start a loopback static server via `scripts/serve.js` that overlays catalog
 * JSON and JS data bundles from `scripts/fixtures/catalog/`.
 *
 * @param {{
 *   root?: string,
 *   port?: number,
 *   fallbackToEphemeral?: boolean,
 *   host?: string,
 *   overrides?: Object<string, (string|!Buffer|!Object|function(!Object, !Object, !Object): *)>,
 *   onRequest?: function(!Object, !Object, !Object): *,
 *   headers?: (Object|function(!Object): Object),
 *   transform?: function(!Buffer, !Object): (string|!Buffer),
 *   mimeTypes?: Object<string, string>
 * }=} options
 * @return {!Promise<{
 *   server: !Object,
 *   port: number,
 *   baseUrl: string,
 *   catalog: !Object,
 *   content: !Object,
 *   events: !Object,
 *   close: function(): !Promise<void>
 * }>}
 */
async function startFixtureStaticServer(options = {}) {
  const opts = options || {};
  const overrides = opts.overrides && typeof opts.overrides === "object" ? opts.overrides : null;
  const userOnRequest = typeof opts.onRequest === "function" ? opts.onRequest : null;

  const server = await startStaticServer({
    root: opts.root || ROOT_DIR,
    port: opts.port,
    fallbackToEphemeral: opts.fallbackToEphemeral,
    host: opts.host,
    headers: opts.headers,
    transform: opts.transform,
    mimeTypes: opts.mimeTypes,
    onRequest(req, res, ctx) {
      if (userOnRequest) {
        const handledByUser = userOnRequest(req, res, ctx);
        if (handledByUser) return true;
      }

      if (overrides && Object.hasOwn(overrides, ctx.pathname)) {
        const override = overrides[ctx.pathname];
        if (typeof override === "function") {
          const handled = override(req, res, ctx);
          return handled === undefined ? true : Boolean(handled);
        }
        const isBuffer = Buffer.isBuffer(override);
        const body = isBuffer
          ? override
          : typeof override === "string"
            ? override
            : JSON.stringify(override, null, 2);
        const headers = Object.assign(
          { "Content-Type": contentTypeForPath(ctx.pathname) },
          OVERLAY_CACHE_HEADERS,
          resolveExtraHeaders(opts.headers, {
            pathname: ctx.pathname,
            filePath: null,
            status: 200
          })
        );
        res.writeHead(200, headers);
        res.end(body);
        return true;
      }

      const fixtureFile = resolveFixtureOverlayFile(ctx.pathname);
      if (!fixtureFile) return false;

      let body = fs.readFileSync(fixtureFile);
      const info = { pathname: ctx.pathname, filePath: fixtureFile, status: 200 };
      if (typeof opts.transform === "function") {
        body = opts.transform(body, info);
      }
      const headers = Object.assign(
        { "Content-Type": contentTypeForPath(fixtureFile) },
        OVERLAY_CACHE_HEADERS,
        resolveExtraHeaders(opts.headers, info)
      );
      res.writeHead(200, headers);
      res.end(body);
      return true;
    }
  });

  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const catalog = loadFixtureCatalog();
  const content = loadFixtureContent();
  const events = loadFixtureEvents();

  return {
    server,
    port,
    baseUrl,
    catalog,
    content,
    events,
    close() {
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

/**
 * Format a numeric dollar price identically to the storefront UI (`$20` for
 * whole dollars, `$19.99` when cents are non-zero).
 * @param {number} amount
 * @return {string}
 */
function formatCatalogPrice(amount) {
  const num = Math.round(Number(amount) * 100) / 100;
  return Number.isInteger(num) ? `$${num}` : `$${num.toFixed(2)}`;
}

/**
 * Extract a product slug ID from a product object or string.
 * @param {string|!Object} productOrId
 * @return {string}
 */
function productIdOf(productOrId) {
  if (typeof productOrId === "string") return productOrId.trim();
  if (productOrId && typeof productOrId.id === "string") return productOrId.id.trim();
  throw new Error("Expected a product object with .id or a non-empty product ID string");
}

/**
 * Build a storefront PDP route path dynamically from a product or slug ID.
 * @param {string|!Object} productOrId
 * @param {string=} query Optional query string (e.g. "?promo=WELCOME10" or "?lang=es")
 * @return {string}
 */
function productRoute(productOrId, query = "") {
  const id = productIdOf(productOrId);
  const suffix = query
    ? query.startsWith("?") || query.startsWith("#")
      ? query
      : `?${query}`
    : "";
  return `/products/${id}.html${suffix}`;
}

/**
 * Check whether a pre-rendered static PDP HTML page exists on disk.
 * @param {string|!Object} productOrId
 * @param {string=} rootDir
 * @return {boolean}
 */
function hasBuiltPdp(productOrId, rootDir = ROOT_DIR) {
  const id = productIdOf(productOrId);
  return fs.existsSync(path.join(rootDir, "products", `${id}.html`));
}

function getProductsList(catalog) {
  if (Array.isArray(catalog)) return catalog;
  if (catalog && Array.isArray(catalog.products)) return catalog.products;
  return loadFixtureCatalog().products;
}

function isProductBuyable(product) {
  return Boolean(product && product.inStock !== false && !product.comingSoon && !product.soldOut);
}

/**
 * Resolve default and per-option pricing for a catalog product.
 * @param {!Object} product
 * @param {string=} variantLabel Optional specific variant label to price.
 * @return {{
 *   basePrice: number,
 *   delta: number,
 *   unitPrice: number,
 *   formattedPrice: string,
 *   defaultOption: ?Object,
 *   options: !Array<!Object>
 * }}
 */
function resolveProductPricing(product, variantLabel) {
  const basePrice = Number(product && product.price) || 0;
  const rawOptions =
    product && product.variants && Array.isArray(product.variants.options)
      ? product.variants.options
      : [];
  const options = rawOptions.map((opt) => {
    const delta = Number(opt && opt.priceDelta) || 0;
    const unitPrice = Math.round((basePrice + delta) * 100) / 100;
    return {
      label: opt.label,
      priceDelta: delta,
      soldOut: Boolean(opt.soldOut),
      unitPrice,
      formattedPrice: formatCatalogPrice(unitPrice)
    };
  });
  const defaultOption = options.find((o) => !o.soldOut) || options[0] || null;
  const chosen = variantLabel
    ? options.find((o) => o.label === variantLabel) || defaultOption
    : defaultOption;
  const delta = chosen ? chosen.priceDelta : 0;
  const unitPrice = Math.round((basePrice + delta) * 100) / 100;
  return {
    basePrice,
    delta,
    unitPrice,
    formattedPrice: formatCatalogPrice(unitPrice),
    defaultOption,
    options
  };
}

/**
 * Resolve the pre-rendered static PDP route and expected prices from the served
 * catalog for a product object or ID.
 * @param {string|!Object} productOrId
 * @param {!Object=} catalog
 * @param {string=} rootDir
 * @return {{
 *   product: !Object,
 *   route: string,
 *   hasBuiltHtml: boolean,
 *   pricing: !Object
 * }}
 */
function resolveBuiltPdpRouteAndPrices(productOrId, catalog, rootDir = ROOT_DIR) {
  const products = getProductsList(catalog);
  const id = productIdOf(productOrId);
  const product = products.find((p) => p && p.id === id);
  if (!product) {
    throw new Error(`Product "${id}" not found in served catalog`);
  }
  return {
    product,
    route: productRoute(product),
    hasBuiltHtml: hasBuiltPdp(product, rootDir),
    pricing: resolveProductPricing(product)
  };
}

/**
 * Select a deterministic multi-variant product from the served catalog.
 * @param {!Object=} catalog
 * @param {{
 *   requireBuiltPdp?: boolean,
 *   hasPriceDelta?: boolean,
 *   hasPositivePriceDelta?: boolean,
 *   hasNegativePriceDelta?: boolean,
 *   hasSoldOutOption?: boolean,
 *   hasPairsWith?: boolean,
 *   hasBundles?: boolean,
 *   category?: string,
 *   excludeCategory?: string,
 *   minOptions?: number,
 *   minOpenOptions?: number,
 *   predicate?: function(!Object): boolean,
 *   rootDir?: string
 * }=} options
 * @return {!Object}
 */
function selectVariantProduct(catalog, options = {}) {
  const cat = catalog && Array.isArray(catalog.products) ? catalog : loadFixtureCatalog();
  const products = cat.products;
  const bundles = Array.isArray(cat.bundles) ? cat.bundles : [];
  const rootDir = options.rootDir || ROOT_DIR;
  const requireBuilt = options.requireBuiltPdp !== false;
  const minOptions = options.minOptions || 2;

  const found = products.find((p) => {
    if (!isProductBuyable(p) || p.category === "gift-cards") return false;
    if (requireBuilt && !hasBuiltPdp(p, rootDir)) return false;
    if (options.category && p.category !== options.category) return false;
    if (options.excludeCategory && p.category === options.excludeCategory) return false;
    const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    if (opts.length < minOptions) return false;
    const openOpts = opts.filter((o) => !o.soldOut);
    if (options.minOpenOptions && openOpts.length < options.minOpenOptions) return false;
    if (options.hasSoldOutOption && !opts.some((o) => Boolean(o.soldOut))) return false;
    if (options.hasPriceDelta && !opts.some((o) => Number(o.priceDelta) !== 0)) return false;
    if (options.hasPositivePriceDelta && !opts.some((o) => Number(o.priceDelta) > 0)) return false;
    if (options.hasNegativePriceDelta && !opts.some((o) => Number(o.priceDelta) < 0)) return false;
    if (options.hasPairsWith) {
      const pairs = Array.isArray(p.pairsWith) ? p.pairsWith : [];
      const buyablePairs = pairs.filter((pid) =>
        isProductBuyable(products.find((cand) => cand.id === pid))
      );
      if (buyablePairs.length === 0) return false;
    }
    if (options.hasBundles) {
      const inBundle = bundles.some(
        (b) => Array.isArray(b.productIds) && b.productIds.includes(p.id)
      );
      if (!inBundle) return false;
    }
    if (typeof options.predicate === "function" && !options.predicate(p)) return false;
    return true;
  });

  if (!found) {
    throw new Error(`No matching variant product found in catalog (${JSON.stringify(options)})`);
  }
  return found;
}

/**
 * Select a deterministic plain (non-variant) product from the served catalog.
 * @param {!Object=} catalog
 * @param {{
 *   requireBuiltPdp?: boolean,
 *   category?: string,
 *   predicate?: function(!Object): boolean,
 *   rootDir?: string
 * }=} options
 * @return {!Object}
 */
function selectPlainProduct(catalog, options = {}) {
  const products = getProductsList(catalog);
  const rootDir = options.rootDir || ROOT_DIR;
  const requireBuilt = options.requireBuiltPdp !== false;

  const found = products.find((p) => {
    if (!isProductBuyable(p) || p.category === "gift-cards") return false;
    if (requireBuilt && !hasBuiltPdp(p, rootDir)) return false;
    if (options.category && p.category !== options.category) return false;
    const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    if (opts.length > 0) return false;
    if (typeof options.predicate === "function" && !options.predicate(p)) return false;
    return true;
  });

  if (!found) {
    throw new Error(`No matching plain product found in catalog (${JSON.stringify(options)})`);
  }
  return found;
}

/**
 * Select a deterministic apparel product from the served catalog.
 * @param {!Object=} catalog
 * @param {{
 *   requireBuiltPdp?: boolean,
 *   hasSoldOutOption?: boolean,
 *   minOpenOptions?: number,
 *   excludeIds?: !Array<string>,
 *   predicate?: function(!Object): boolean,
 *   rootDir?: string
 * }=} options
 * @return {!Object}
 */
function selectApparelProduct(catalog, options = {}) {
  const exclude = new Set(Array.isArray(options.excludeIds) ? options.excludeIds : []);
  return selectVariantProduct(catalog, {
    ...options,
    category: "apparel",
    predicate: (p) =>
      !exclude.has(p.id) && (typeof options.predicate !== "function" || options.predicate(p))
  });
}

/**
 * Select the gift card product from the served catalog.
 * @param {!Object=} catalog
 * @return {!Object}
 */
function selectGiftCardProduct(catalog) {
  const products = getProductsList(catalog);
  const found = products.find(
    (p) => p && (p.category === "gift-cards" || p.id.includes("gift-card"))
  );
  if (!found) {
    throw new Error("Gift card product not found in catalog");
  }
  return found;
}

/**
 * Select an active bundle whose member products all exist in the served catalog.
 * @param {!Object=} catalog
 * @param {{ predicate?: function(!Object): boolean }=} options
 * @return {!Object}
 */
function selectActiveBundle(catalog, options = {}) {
  const cat = catalog && Array.isArray(catalog.products) ? catalog : loadFixtureCatalog();
  const byId = new Map(cat.products.map((p) => [p.id, p]));
  const bundles = Array.isArray(cat.bundles) ? cat.bundles : [];
  const found = bundles.find((b) => {
    if (!b || !Array.isArray(b.productIds) || b.productIds.length === 0) return false;
    if (!b.productIds.every((pid) => isProductBuyable(byId.get(pid)))) return false;
    if (typeof options.predicate === "function" && !options.predicate(b)) return false;
    return true;
  });
  if (!found) {
    throw new Error("No active bundle found in catalog");
  }
  return found;
}

/**
 * Select a buyable product with buyable `pairsWith` ritual partners and compute
 * its default ritual pricing breakdown.
 * @param {!Object=} catalog
 * @param {{
 *   requireBuiltPdp?: boolean,
 *   minBuyablePairs?: number,
 *   requireAllPairsMultiVariant?: boolean,
 *   requirePairWithPositiveDelta?: boolean,
 *   minTotal?: number,
 *   requireUncheckLastDropsBelow?: number,
 *   excludeIds?: !Array<string>,
 *   rootDir?: string
 * }=} options
 * @return {{
 *   product: !Object,
 *   pairs: !Array<!Object>,
 *   route: string,
 *   defaultPrices: !Array<number>,
 *   total: number
 * }}
 */
function selectRitualProduct(catalog, options = {}) {
  const cat = catalog && Array.isArray(catalog.products) ? catalog : loadFixtureCatalog();
  const byId = new Map(cat.products.map((p) => [p.id, p]));
  const rootDir = options.rootDir || ROOT_DIR;
  const requireBuilt = options.requireBuiltPdp !== false;
  const minBuyablePairs = options.minBuyablePairs || 2;
  const exclude = new Set(Array.isArray(options.excludeIds) ? options.excludeIds : []);

  for (const p of cat.products) {
    if (!isProductBuyable(p) || p.category === "gift-cards" || exclude.has(p.id)) continue;
    if (requireBuilt && !hasBuiltPdp(p, rootDir)) continue;
    const rawPairs = Array.isArray(p.pairsWith) ? p.pairsWith : [];
    const pairs = rawPairs
      .map((pid) => byId.get(pid))
      .filter((partner) => isProductBuyable(partner));
    if (pairs.length < minBuyablePairs) continue;
    if (
      options.requireAllPairsMultiVariant &&
      !pairs.every(
        (partner) =>
          partner.variants &&
          Array.isArray(partner.variants.options) &&
          partner.variants.options.length >= 2
      )
    ) {
      continue;
    }
    if (
      options.requirePairWithPositiveDelta &&
      !pairs.some(
        (partner) =>
          partner.variants &&
          Array.isArray(partner.variants.options) &&
          partner.variants.options.some((o) => Number(o.priceDelta) > 0)
      )
    ) {
      continue;
    }
    const items = [p, ...pairs];
    const defaultPrices = items.map((item) => resolveProductPricing(item).unitPrice);
    const total = Math.round(defaultPrices.reduce((sum, n) => sum + n, 0) * 100) / 100;
    if (typeof options.minTotal === "number" && total < options.minTotal) continue;
    if (typeof options.requireUncheckLastDropsBelow === "number") {
      const withoutLast =
        Math.round(defaultPrices.slice(0, -1).reduce((sum, n) => sum + n, 0) * 100) / 100;
      if (withoutLast >= options.requireUncheckLastDropsBelow) continue;
    }
    return {
      product: p,
      pairs,
      route: productRoute(p),
      defaultPrices,
      total
    };
  }

  throw new Error(`No matching ritual product found in catalog (${JSON.stringify(options)})`);
}

module.exports = {
  ROOT_DIR,
  FIXTURE_CATALOG_DIR,
  FIXTURE_OVERLAY_ROUTES,
  loadFixtureCatalog,
  loadFixtureContent,
  loadFixtureEvents,
  resolveFixtureOverlayFile,
  startFixtureStaticServer,
  formatCatalogPrice,
  productRoute,
  hasBuiltPdp,
  resolveProductPricing,
  resolveBuiltPdpRouteAndPrices,
  selectVariantProduct,
  selectPlainProduct,
  selectApparelProduct,
  selectGiftCardProduct,
  selectActiveBundle,
  selectRitualProduct
};

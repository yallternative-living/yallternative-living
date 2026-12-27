/**
 * @fileoverview Live edge catalog endpoints backed by canonical products.json
 * overlaid with real-time D1 inventory counts:
 *
 *   GET /api/catalog.json        Machine-readable JSON catalog for shopping
 *                                agents, integrations, and live stock clients.
 *   GET /api/merchant-feed.xml   Google Merchant Center RSS 2.0 product feed
 *                                with per-variant items sharing item_group_id
 *                                and live D1 availability.
 *
 * Both routes fail open to the static catalog `stock` when D1 is unbound or
 * transiently unreachable, so crawlers and Merchant Center never get a 500
 * from a database blip.
 */

import { availabilityForCheckout } from "./inventory.js";
import {
  resolveVariantDimension,
  resolveVariantOptionAttrs,
  variantFeedId
} from "../state/merchant-variants.js";
import { isOptionCounted, productStock, unitFor } from "../state/stock-units.js";

const DEFAULT_ORIGIN = "https://yallternativeliving.com";
const GIFT_CARD_ID = "yallternative-gift-card";
const DEFAULT_FREE_SHIPPING_THRESHOLD = 40;
const FLAT_SHIPPING_DOLLARS = 10;

const GOOGLE_CATEGORY_BY_SLUG = {
  apparel: "Apparel & Accessories > Clothing > Shirts & Tops",
  wear: "Apparel & Accessories > Clothing > Shirts & Tops",
  soaks: "Health & Beauty > Personal Care > Cosmetics > Bath & Body > Bath Salts & Soaks",
  salves: "Health & Beauty > Personal Care > Cosmetics > Skin Care",
  body: "Health & Beauty > Personal Care > Cosmetics > Skin Care",
  ritual: "Home & Garden > Household Supplies > Air Fresheners",
  potions: "Home & Garden > Decor"
};

/** Escapes XML 1.0 special characters and strips forbidden control bytes. */
export function xmlText(value) {
  return (
    String(value === null || value === undefined ? "" : value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
  );
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function siteOriginOf(env) {
  return String((env && env.SITE_ORIGIN) || DEFAULT_ORIGIN).replace(/\/+$/, "");
}

function absImageUrl(origin, rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${origin}/${trimmed.replace(/^\/+/, "")}`;
}

function isRasterImageUrl(url) {
  if (!url) return false;
  return !/\.svg(?:[?#].*)?$/i.test(url);
}

function variantDescription(baseDesc, activeLabel, allOptions, isSizeVariant) {
  let text = String(baseDesc || "");
  if (!text || !isSizeVariant) return text;
  const active = String(activeLabel || "").trim();
  const sizePattern = /^\d+(?:\.\d+)?\s*(?:oz|fl\s*oz|ml|g|lb|lbs)$/i;
  if (!sizePattern.test(active)) return text;
  for (const opt of Array.isArray(allOptions) ? allOptions : []) {
    const other = String((opt && opt.label) || "").trim();
    if (!other || other.toLowerCase() === active.toLowerCase() || !sizePattern.test(other)) {
      continue;
    }
    const escaped = other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    text = text.replace(new RegExp(`\\b${escaped}\\b`, "gi"), () => active);
  }
  return text;
}

function freeShippingThresholdOf(catalog) {
  const raw = catalog && catalog.shop ? catalog.shop.freeShippingThreshold : undefined;
  if (raw === null || raw === undefined || raw === "") return DEFAULT_FREE_SHIPPING_THRESHOLD;
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_FREE_SHIPPING_THRESHOLD;
  return num <= 0 ? 0 : num;
}

function warnLiveAvailabilityError(err) {
  console.warn("live-feeds: D1 inventory unavailable, using static stock:", err && err.message);
}

/**
 * Is this size/scent unbuyable? Its "Sold out?" switch, or -- where the
 * product's sizes are counted separately (workers/state/stock-units.js) --
 * its own count having run out, by the ledger's number when there is one.
 */
function optionSoldOut(product, opt, liveMap) {
  if (!opt || opt.soldOut === true) return true;
  if (!isOptionCounted(product)) return false;
  const unit = unitFor(product, opt.label);
  const left = liveMap && liveMap.has(unit.id) ? Number(liveMap.get(unit.id)) : unit.stock;
  return !(left > 0);
}

function resolveProductStock(product, liveMap) {
  const comingSoon = Boolean(product && product.comingSoon);
  // The product's own count, or what is left across its separately counted
  // sizes; the ledger's number where it has one, else the catalogue's.
  const left = productStock(product, liveMap);
  const available = left === undefined ? null : left;
  const hasVariants = Boolean(
    product.variants && Array.isArray(product.variants.options) && product.variants.options.length
  );
  const allVariantsSoldOut =
    hasVariants && product.variants.options.every((opt) => optionSoldOut(product, opt, liveMap));
  const inStock =
    !comingSoon &&
    product.inStock !== false &&
    !allVariantsSoldOut &&
    (available === null || available > 0);
  return { comingSoon, available, inStock, hasVariants };
}

function resolveBundlePrice(bundle, productMap) {
  if (typeof bundle.price === "number" && Number.isFinite(bundle.price) && bundle.price > 0) {
    return roundMoney(bundle.price);
  }
  let sum = 0;
  for (const id of Array.isArray(bundle.productIds) ? bundle.productIds : []) {
    const p = productMap.get(id);
    if (!p || typeof p.price !== "number") return null;
    sum += typeof p.originalPrice === "number" ? p.originalPrice : p.price;
  }
  return roundMoney(sum * (1 - (Number(bundle.discountPercent) || 0) / 100));
}

/**
 * Pure builder for GET /api/catalog.json so unit tests can inspect output
 * directly as well as through the Worker router.
 */
export function buildCatalogJson(catalog, liveMap, origin, now = new Date()) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const rawProducts = Array.isArray(catalog && catalog.products) ? catalog.products : [];
  const shopProducts = rawProducts.filter((p) => p && p.id && p.isTicket !== true);
  const productMap = new Map(shopProducts.map((p) => [p.id, p]));
  const stockByProductId = new Map();

  const products = shopProducts.map((p) => {
    const stock = resolveProductStock(p, liveMap);
    stockByProductId.set(p.id, stock);
    const basePrice = roundMoney(p.price);
    const variants = stock.hasVariants
      ? {
          name: p.variants.name || "Option",
          options: p.variants.options
            .filter((opt) => opt && opt.label)
            .map((opt) => {
              const delta = Number(opt.priceDelta) || 0;
              const optInStock = stock.inStock && !optionSoldOut(p, opt, liveMap);
              return {
                label: String(opt.label),
                price: roundMoney(basePrice + delta),
                priceDelta: delta,
                inStock: optInStock,
                soldOut: !optInStock
              };
            })
        }
      : null;

    return {
      id: p.id,
      name: p.name || p.id,
      category: p.category || "",
      price: basePrice,
      ...(typeof p.originalPrice === "number"
        ? { originalPrice: roundMoney(p.originalPrice) }
        : {}),
      url: `${base}/products/${encodeURIComponent(p.id)}.html`,
      image: absImageUrl(base, p.image),
      blurb: p.blurb || "",
      description: p.description || p.blurb || "",
      ingredients: Array.isArray(p.ingredients) ? p.ingredients : [],
      ingredientsNote: p.ingredientsNote || "",
      scent: p.scent || "",
      tags: Array.isArray(p.tags) ? p.tags : [],
      comingSoon: stock.comingSoon,
      available: stock.available,
      inStock: stock.inStock,
      variants
    };
  });

  const rawBundles = Array.isArray(catalog && catalog.bundles) ? catalog.bundles : [];
  const bundles = rawBundles
    .filter((b) => b && b.id)
    .map((b) => {
      const memberIds = Array.isArray(b.productIds) ? b.productIds : [];
      const memberStocks = memberIds.map((id) => stockByProductId.get(id));
      const allMembersInStock =
        memberIds.length > 0 && memberStocks.every((st) => st && st.inStock);
      const trackedCounts = memberStocks
        .filter((st) => st && typeof st.available === "number")
        .map((st) => st.available);
      const bundleAvailable = trackedCounts.length ? Math.min(...trackedCounts) : null;
      return {
        id: b.id,
        name: b.name || b.id,
        price: resolveBundlePrice(b, productMap),
        discountPercent: Number(b.discountPercent) || 0,
        productIds: memberIds,
        blurb: b.blurb || "",
        url: `${base}/shop.html#bundle-${encodeURIComponent(b.id)}`,
        available: bundleAvailable,
        inStock: b.inStock !== false && !b.comingSoon && allMembersInStock
      };
    });

  return {
    updatedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    currency: "USD",
    freeShippingThreshold: freeShippingThresholdOf(catalog),
    products,
    bundles
  };
}

/**
 * Pure builder for GET /api/merchant-feed.xml (Google Merchant Center RSS 2.0).
 * Emits one `<item>` per variant for multi-variant products sharing
 * `<g:item_group_id>`, with exact variant price, single `<g:size>` / `<g:title>`,
 * `?variant=<encoded>` `<g:link>`, and live `<g:availability>` from D1.
 */
export function buildMerchantFeedXml(catalog, liveMap, origin) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const freeShipFloor = freeShippingThresholdOf(catalog);
  const categoryLabels = {};
  for (const cat of Array.isArray(catalog && catalog.categories) ? catalog.categories : []) {
    if (cat && cat.id) categoryLabels[cat.id] = cat.label || cat.id;
  }

  const rawProducts = Array.isArray(catalog && catalog.products) ? catalog.products : [];
  const physicalProducts = rawProducts.filter(
    (p) => p && p.id && p.id !== GIFT_CARD_ID && p.isTicket !== true
  );

  const itemsXml = [];

  for (const product of physicalProducts) {
    const prodId = String(product.id);
    const sku = String(product.sku || prodId);
    const baseName = String(product.name || "Y'allternative Living Product");
    const rawDesc = String(product.description || product.blurb || baseName);
    const baseUrl = `${base}/products/${encodeURIComponent(prodId)}.html`;
    const catSlug = String(product.category || "");
    const productType = xmlText(categoryLabels[catSlug] || catSlug || "Apothecary");

    let googleCategoryRaw =
      GOOGLE_CATEGORY_BY_SLUG[catSlug] || "Health & Beauty > Personal Care > Cosmetics > Skin Care";
    if (prodId === "protection-keychain") {
      googleCategoryRaw = "Apparel & Accessories > Handbag & Wallet Accessories > Keychains";
    } else if (prodId === "bath-tea") {
      googleCategoryRaw =
        "Health & Beauty > Personal Care > Cosmetics > Bath & Body > Bath Additives";
    }
    const googleCategory = xmlText(googleCategoryRaw);

    const images = [];
    const mainImg = absImageUrl(base, product.image);
    if (mainImg && isRasterImageUrl(mainImg)) images.push(mainImg);
    if (Array.isArray(product.images)) {
      for (const extra of product.images) {
        const raw = typeof extra === "string" ? extra : extra && extra.photo;
        const full = absImageUrl(base, raw);
        if (full && isRasterImageUrl(full) && !images.includes(full)) {
          images.push(full);
        }
      }
    }
    // An SVG placeholder is no use to Google; the build renders a JPEG card
    // for every product.
    if (!images.length) images.push(`${base}/assets/img/og/${encodeURIComponent(prodId)}.jpg`);
    const mainImageXml = images.length
      ? `      <g:image_link>${xmlText(images[0])}</g:image_link>\n`
      : "";
    const additionalImagesXml = images
      .slice(1, 11)
      .map((img) => `      <g:additional_image_link>${xmlText(img)}</g:additional_image_link>\n`)
      .join("");

    const stock = resolveProductStock(product, liveMap);
    const isApparel = catSlug === "apparel" || catSlug === "wear";
    const isGoogleApparel = googleCategoryRaw.startsWith("Apparel & Accessories");
    const basePrice = Number(product.price || 0);
    const originalBasePrice =
      typeof product.originalPrice === "number" && product.originalPrice > basePrice
        ? product.originalPrice
        : null;

    const emitItem = ({
      id,
      groupId,
      title,
      description,
      link,
      price,
      salePrice,
      availability,
      attrs,
      productDetail
    }) => {
      const effectivePrice = salePrice !== null ? salePrice : price;
      const shippingRate =
        freeShipFloor > 0 && effectivePrice >= freeShipFloor
          ? "0.00 USD"
          : `${FLAT_SHIPPING_DOLLARS.toFixed(2)} USD`;

      const resolvedAttrs = attrs || { size: "", color: "", material: "", pattern: "" };
      let variantTags = "";
      if (groupId) {
        variantTags += `      <g:item_group_id>${xmlText(groupId)}</g:item_group_id>\n`;
      }
      if (isGoogleApparel) {
        variantTags +=
          "      <g:age_group>adult</g:age_group>\n" +
          "      <g:gender>unisex</g:gender>\n" +
          `      <g:color>${xmlText(resolvedAttrs.color || "Black")}</g:color>\n`;
      } else if (resolvedAttrs.color) {
        variantTags += `      <g:color>${xmlText(resolvedAttrs.color)}</g:color>\n`;
      }
      if (resolvedAttrs.size) {
        variantTags += `      <g:size>${xmlText(resolvedAttrs.size)}</g:size>\n`;
      }
      if (resolvedAttrs.material) {
        variantTags += `      <g:material>${xmlText(resolvedAttrs.material)}</g:material>\n`;
      }
      if (resolvedAttrs.pattern) {
        variantTags += `      <g:pattern>${xmlText(resolvedAttrs.pattern)}</g:pattern>\n`;
      }
      if (productDetail) {
        variantTags +=
          "      <g:product_detail>\n" +
          "        <g:section_name>Variant</g:section_name>\n" +
          `        <g:attribute_name>${xmlText(productDetail.name)}</g:attribute_name>\n` +
          `        <g:attribute_value>${xmlText(productDetail.value)}</g:attribute_value>\n` +
          "      </g:product_detail>\n";
      }

      const salePriceXml =
        salePrice !== null
          ? `      <g:sale_price>${salePrice.toFixed(2)} USD</g:sale_price>\n`
          : "";

      itemsXml.push(
        "    <item>\n" +
          `      <g:id>${xmlText(id)}</g:id>\n` +
          `      <g:title>${xmlText(title)}</g:title>\n` +
          `      <g:description>${xmlText(description !== undefined ? description : rawDesc)}</g:description>\n` +
          `      <g:link>${xmlText(link)}</g:link>\n` +
          mainImageXml +
          additionalImagesXml +
          `      <g:availability>${availability}</g:availability>\n` +
          `      <g:price>${price.toFixed(2)} USD</g:price>\n` +
          salePriceXml +
          "      <g:brand>Y&apos;allternative Living</g:brand>\n" +
          "      <g:identifier_exists>no</g:identifier_exists>\n" +
          "      <g:condition>new</g:condition>\n" +
          `      <g:product_type>${productType}</g:product_type>\n` +
          `      <g:google_product_category>${googleCategory}</g:google_product_category>\n` +
          variantTags +
          "      <g:shipping>\n" +
          "        <g:country>US</g:country>\n" +
          `        <g:price>${shippingRate}</g:price>\n` +
          "        <g:min_handling_time>1</g:min_handling_time>\n" +
          "        <g:max_handling_time>3</g:max_handling_time>\n" +
          "        <g:min_transit_time>2</g:min_transit_time>\n" +
          "        <g:max_transit_time>5</g:max_transit_time>\n" +
          "      </g:shipping>\n" +
          "    </item>"
      );
    };

    const options = stock.hasVariants
      ? product.variants.options.filter((opt) => opt && opt.label)
      : [];
    const dimension = resolveVariantDimension(product, isApparel);
    const isSizeVariant = Boolean(dimension && dimension.schemaProp === "size");

    if (options.length > 1) {
      for (const opt of options) {
        const label = String(opt.label).trim();
        const delta = Number(opt.priceDelta) || 0;
        const itemPrice = roundMoney(
          (originalBasePrice !== null ? originalBasePrice : basePrice) + delta
        );
        const itemSalePrice = originalBasePrice !== null ? roundMoney(basePrice + delta) : null;
        let availability = "in_stock";
        if (
          stock.comingSoon ||
          product.inStock === false ||
          optionSoldOut(product, opt, liveMap) ||
          (stock.available !== null && stock.available <= 0)
        ) {
          availability = "out_of_stock";
        }
        const attrs = resolveVariantOptionAttrs(opt, dimension);
        const productDetail =
          dimension && dimension.emitProductDetail && dimension.rawName
            ? { name: dimension.rawName, value: label }
            : null;
        emitItem({
          id: variantFeedId(sku, label),
          groupId: sku,
          title: `${baseName} — ${label}`,
          description: variantDescription(rawDesc, label, options, isSizeVariant),
          link: `${baseUrl}?variant=${encodeURIComponent(label)}`,
          price: itemPrice,
          salePrice: itemSalePrice,
          availability,
          attrs,
          productDetail
        });
      }
    } else {
      const singleOpt = options.length === 1 ? options[0] : null;
      const delta = singleOpt ? Number(singleOpt.priceDelta) || 0 : 0;
      let availability = "in_stock";
      /* Not "preorder": nothing coming soon can be ordered yet, and Google
         wants a ship date with that word. The pages' JSON-LD and the static
         feed say the same (schemaAvailability in build-site-data.js). */
      if (
        stock.comingSoon ||
        product.inStock === false ||
        (singleOpt && optionSoldOut(product, singleOpt, liveMap)) ||
        (stock.available !== null && stock.available <= 0)
      ) {
        availability = "out_of_stock";
      }
      emitItem({
        id: sku.slice(0, 50).replace(/-+$/, ""),
        groupId: "",
        title: baseName,
        link: baseUrl,
        price: roundMoney((originalBasePrice !== null ? originalBasePrice : basePrice) + delta),
        salePrice: originalBasePrice !== null ? roundMoney(basePrice + delta) : null,
        availability,
        attrs: {
          size:
            isSizeVariant && singleOpt
              ? String(singleOpt.label).trim()
              : String(product.size || "").trim(),
          color: "",
          material: "",
          pattern: ""
        },
        productDetail: null
      });
    }
  }

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n' +
    "  <channel>\n" +
    "    <title>Y&apos;allternative Living Product Catalog</title>\n" +
    `    <link>${xmlText(base)}/shop.html</link>\n` +
    "    <description>Handmade small-batch salves, bath soaks, body care, and apparel from Y&apos;allternative Living in Landrum, SC.</description>\n" +
    (itemsXml.length ? `${itemsXml.join("\n")}\n` : "") +
    "  </channel>\n" +
    "</rss>\n"
  );
}

/**
 * GET /api/catalog.json
 */
export async function handleCatalogJson(request, env, origin, ctx, deps) {
  const loadCatalog = deps && deps.loadCatalog;
  if (typeof loadCatalog !== "function") {
    return new Response(JSON.stringify({ error: "Catalog loader unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  }
  const catalog = await loadCatalog(env, ctx);
  const liveMap = await availabilityForCheckout(env, catalog, warnLiveAvailabilityError);
  const payload = buildCatalogJson(catalog, liveMap, siteOriginOf(env));
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*"
    }
  });
}

/**
 * GET /api/merchant-feed.xml
 */
export async function handleMerchantFeed(request, env, origin, ctx, deps) {
  const loadCatalog = deps && deps.loadCatalog;
  if (typeof loadCatalog !== "function") {
    return new Response("Catalog loader unavailable", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
  const catalog = await loadCatalog(env, ctx);
  const liveMap = await availabilityForCheckout(env, catalog, warnLiveAvailabilityError);
  const xml = buildMerchantFeedXml(catalog, liveMap, siteOriginOf(env));
  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*"
    }
  });
}

/**
 * @fileoverview Shared Google Merchant Center and Schema.org variant-attribute
 * mapper used by both the live Cloudflare Worker feed (`workers/routes/live-feeds.js`)
 * and the static site/feed builder (`scripts/build-site-data.js`).
 *
 * Pure ESM with zero Node built-in imports so it runs identically in the
 * Cloudflare Workers runtime and via synchronous `require()` in Node 22+/24+.
 */

export const VARIANT_ATTR_MAX_LEN = {
  size: 100,
  color: 100,
  material: 200,
  pattern: 100
};

export const VARIANT_OVERRIDE_KEYS = ["size", "color", "material", "pattern"];

export const VARIANT_DIMENSION_REGISTRY = {
  size: {
    mode: "group",
    feedTag: "size",
    variesBy: "https://schema.org/size",
    schemaProp: "size",
    emitProductDetail: false,
    maxLength: VARIANT_ATTR_MAX_LEN.size
  },
  color: {
    mode: "group",
    feedTag: "color",
    variesBy: "https://schema.org/color",
    schemaProp: "color",
    emitProductDetail: false,
    maxLength: VARIANT_ATTR_MAX_LEN.color
  },
  material: {
    mode: "group",
    feedTag: "material",
    variesBy: "https://schema.org/material",
    schemaProp: "material",
    emitProductDetail: false,
    maxLength: VARIANT_ATTR_MAX_LEN.material
  },
  pattern: {
    mode: "group",
    feedTag: "pattern",
    variesBy: "https://schema.org/pattern",
    schemaProp: "pattern",
    emitProductDetail: false,
    maxLength: VARIANT_ATTR_MAX_LEN.pattern
  },
  blend: {
    mode: "group",
    feedTag: "material",
    variesBy: "https://schema.org/material",
    schemaProp: "material",
    emitProductDetail: true,
    maxLength: VARIANT_ATTR_MAX_LEN.material
  },
  scent: {
    mode: "group",
    feedTag: "pattern",
    variesBy: "https://schema.org/pattern",
    schemaProp: "pattern",
    emitProductDetail: true,
    maxLength: VARIANT_ATTR_MAX_LEN.pattern
  },
  amount: {
    mode: "aggregate-offer",
    feedTag: null,
    variesBy: null,
    schemaProp: null,
    emitProductDetail: false,
    maxLength: null
  }
};

/**
 * Trims a feed attribute string and caps it at `maxLen` characters.
 *
 * @param {*} value
 * @param {number} [maxLen]
 * @returns {string}
 */
export function truncateFeedAttr(value, maxLen) {
  const cleaned = String(value || "").trim();
  if (!cleaned) return "";
  if (typeof maxLen === "number" && maxLen > 0 && cleaned.length > maxLen) {
    return cleaned.slice(0, maxLen).trim();
  }
  return cleaned;
}

/**
 * Resolves a product's variant dimension descriptor from `product.variants.name`
 * (or falls back to `size` for apparel products).
 *
 * @param {object} product
 * @param {boolean} isApparel
 * @returns {object|null}
 */
export function resolveVariantDimension(product, isApparel) {
  const rawName = String((product && product.variants && product.variants.name) || "").trim();
  const key = rawName.toLowerCase();
  if (key && Object.hasOwn(VARIANT_DIMENSION_REGISTRY, key)) {
    return Object.assign({ key, rawName }, VARIANT_DIMENSION_REGISTRY[key]);
  }
  if (isApparel) {
    return Object.assign(
      { key: "size", rawName: rawName || "Size" },
      VARIANT_DIMENSION_REGISTRY.size
    );
  }
  return null;
}

/**
 * Resolves the Merchant Center / Schema.org variant attribute values
 * (`size`, `color`, `material`, `pattern`) for a single variant option.
 *
 * @param {object} opt
 * @param {object|null} dimension
 * @returns {{size: string, color: string, material: string, pattern: string}}
 */
export function resolveVariantOptionAttrs(opt, dimension) {
  const attrs = {
    size: "",
    color: "",
    material: "",
    pattern: ""
  };
  const label = String((opt && opt.label) || "").trim();
  if (dimension && dimension.feedTag) {
    const override =
      opt && typeof opt[dimension.feedTag] === "string" ? opt[dimension.feedTag].trim() : "";
    attrs[dimension.feedTag] = truncateFeedAttr(
      override || label,
      dimension.maxLength || VARIANT_ATTR_MAX_LEN[dimension.feedTag]
    );
  }
  for (const attrKey of VARIANT_OVERRIDE_KEYS) {
    if (opt && typeof opt[attrKey] === "string" && opt[attrKey].trim()) {
      attrs[attrKey] = truncateFeedAttr(opt[attrKey], VARIANT_ATTR_MAX_LEN[attrKey]);
    }
  }
  return attrs;
}

/**
 * Builds a Google Merchant Center `<g:id>` (max 50 characters, no trailing
 * hyphen) from a product SKU and variant label.
 *
 * @param {string} sku
 * @param {string} label
 * @returns {string}
 */
export function variantFeedId(sku, label) {
  const varSlug = String(label || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Google Merchant Center limits <g:id> to 50 characters; trim any trailing
  // hyphen left when the 50-char slice lands on a word boundary.
  return `${String(sku || "")}-${varSlug || "opt"}`.slice(0, 50).replace(/-+$/, "");
}

/**
 * @fileoverview Which count a sale draws from: the product's, or one of its
 * sizes'.
 *
 * WHY THIS EXISTS
 * `stock` used to be one number per product, and a size or scent carried
 * only a "Sold out?" switch. A tank top with `stock: 4` across L and 1X let
 * the shop sell four L when the shelf held one, because nothing knew how the
 * four were split; and the same single number was written to every Square
 * variation, so the register showed "4 left" on both sizes.
 *
 * THE RULE (one rule, three implementations that must agree: this module for
 * the Worker, normalizeOptionStock() in scripts/build-site-data.js for the
 * built pages, optionCounted() in assets/js/cart.js for the drawer;
 * scripts/stock-units.test.js drives all three with the same fixtures)
 *
 *   A product is OPTION-COUNTED when it has options and EVERY option carries
 *   a whole-number `stock`. Each option is then its own stock unit, counted
 *   on its own, and the product's own `stock` field is ignored: what the
 *   product has left is the sum of its options that are not switched off
 *   with "Sold out?".
 *
 *   Any other product (no options, or a count on only some of them) is
 *   counted exactly as before: one unit, the product's own `stock`, shared
 *   by all its options. A half-filled set of option counts is refused by
 *   `npm test` (scripts/qa-check.js) so it cannot reach the shop; this
 *   module still reads it the safe, old way if it ever does.
 *
 * A UNIT IS A LEDGER ROW
 * The inventory ledger keys its rows and holds by an opaque id
 * (workers/state/inventory.js), and so does the Square mapping
 * (square_catalog.product_id). An option's unit takes the id
 * `<productId>::<option key>`, so reserving, committing, releasing,
 * restocking, the register's counts and the owner's corrections all work on
 * a size the way they work on a product, with no schema change and no second
 * code path. A product id can never contain "::" (the CMS id pattern is
 * lowercase letters, digits and single hyphens), so the two cannot collide.
 */

/** Joins a product id to an option key in a unit id. */
export const UNIT_SEPARATOR = "::";

/** Same ceiling the ledger seeds with (workers/state/inventory.js MAX_SEED_STOCK). */
const MAX_COUNT = 1000000;

function isCount(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function clampCount(value) {
  return Math.min(MAX_COUNT, Math.max(0, Math.floor(value)));
}

/**
 * How an option is named inside a unit id: lower-cased, every run of
 * anything but a letter or digit turned into one hyphen. "1 oz" -> "1-oz",
 * "Y'all Means All" -> "y-all-means-all". Never shown to a shopper.
 */
export function optionKey(label) {
  return String(label === null || label === undefined ? "" : label)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Normalises a variant label for matching: lower-cased with all whitespace
 * removed ("2 oz" and "2oz" are the same size).
 */
export function normalizeVariantLabel(value) {
  return String(value === null || value === undefined ? "" : value)
    .toLowerCase()
    .replace(/\s+/g, "");
}

/** How a chosen label is compared to an option's (the rule checkout.js uses). */
function labelsMatch(a, b) {
  const left = normalizeVariantLabel(a);
  return Boolean(left) && left === normalizeVariantLabel(b);
}

/**
 * Resolves a variant label against a product's catalogue options using
 * `normalizeVariantLabel`. Returns `null` for empty, null, or whitespace-only
 * labels, or when no option matches.
 */
export function findVariantOption(entry, label) {
  const wanted = normalizeVariantLabel(label);
  if (!wanted) return null;
  return optionsOf(entry).find((o) => labelsMatch(wanted, o.label)) || null;
}

/** The id of an option's stock unit. */
export function unitId(productId, label) {
  return `${productId}${UNIT_SEPARATOR}${optionKey(label)}`;
}

/** `{productId, optionKey}` for any ledger id; `optionKey` is null for a product's own unit. */
export function splitUnitId(id) {
  const text = String(id === null || id === undefined ? "" : id);
  const at = text.indexOf(UNIT_SEPARATOR);
  if (at <= 0) return { productId: text, optionKey: null };
  return { productId: text.slice(0, at), optionKey: text.slice(at + UNIT_SEPARATOR.length) };
}

/** A product's options, as objects with a usable label. */
export function optionsOf(entry) {
  const list = entry && entry.variants && entry.variants.options;
  if (!Array.isArray(list)) return [];
  return list.filter((o) => o && typeof o.label === "string" && optionKey(o.label));
}

/**
 * True when every option of the product carries its own count (see THE RULE
 * above). Two options whose labels reduce to the same key would share a
 * ledger row without meaning to, so that product is read the old way too.
 */
export function isOptionCounted(entry) {
  const raw = entry && entry.variants && entry.variants.options;
  const options = optionsOf(entry);
  if (!options.length || !Array.isArray(raw) || raw.length !== options.length) return false;
  const seen = new Set();
  for (const opt of options) {
    if (!isCount(opt.stock)) return false;
    const key = optionKey(opt.label);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function unitOfOption(entry, opt) {
  return {
    id: unitId(entry.id, opt.label),
    productId: entry.id,
    label: opt.label,
    name: `${entry.name || entry.id} (${opt.label})`,
    stock: clampCount(opt.stock)
  };
}

/**
 * The option a line with no (or an unknown) choice draws from: the first
 * option on sale at the base price, the one the product page pre-selects.
 * Reached as a fallback (e.g., `expandLine` in workers/state/square-sync.js)
 * when a set or box member is rung up without a chosen size.
 */
function defaultOption(entry) {
  const options = optionsOf(entry);
  const open = options.filter((o) => !o.soldOut);
  return (
    open.find((o) => !o.priceDelta) || open[0] || options.find((o) => !o.priceDelta) || options[0]
  );
}

/**
 * The stock unit a sale of `entry` in option `label` draws from, or null
 * when nothing counts it (made to order, a bundle, a gift card).
 *
 * @param {object} entry a catalogue product (or workshop ticket)
 * @param {string} [label] the chosen option, as the catalogue spells it or as
 *   the cart sent it
 * @returns {{id: string, productId: string, label: (string|null), name: string, stock: number}|null}
 */
export function unitFor(entry, label) {
  if (!entry || typeof entry.id !== "string") return null;
  if (isOptionCounted(entry)) {
    const chosen = findVariantOption(entry, label);
    return unitOfOption(entry, chosen || defaultOption(entry));
  }
  if (!isCount(entry.stock)) return null;
  return {
    id: entry.id,
    productId: entry.id,
    label: null,
    name: entry.name || entry.id,
    stock: clampCount(entry.stock)
  };
}

/** Every stock unit of a product: one per option when option-counted, else at most one. */
export function unitsOf(entry) {
  if (!entry || typeof entry.id !== "string") return [];
  if (isOptionCounted(entry)) return optionsOf(entry).map((opt) => unitOfOption(entry, opt));
  const own = unitFor(entry);
  return own ? [own] : [];
}

/**
 * Live or catalogue stock count for a single option of an option-counted
 * product, clamped to a non-negative integer. Reads `counts` by `unitId`
 * when present, otherwise falls back to clamped catalogue `opt.stock`.
 *
 * @param {object} entry
 * @param {object} opt
 * @param {Map<string, number>} [counts] live `available` by unit id
 * @returns {number}
 */
export function optionStock(entry, opt, counts) {
  if (!entry || typeof entry.id !== "string" || !opt || typeof opt.label !== "string") {
    return 0;
  }
  const id = unitId(entry.id, opt.label);
  if (counts instanceof Map && counts.has(id)) {
    return Math.max(0, Math.floor(Number(counts.get(id)) || 0));
  }
  const raw = Number(opt.stock);
  return Number.isFinite(raw) ? clampCount(raw) : 0;
}

/**
 * What a product has left as a whole, or `undefined` when it is not counted.
 * For an option-counted product that is the sum of the options still on sale
 * ("Sold out?" off); `counts` supplies live numbers by unit id where the
 * ledger has them, and the catalogue's own number stands in where it has not.
 *
 * @param {object} entry
 * @param {Map<string, number>} [counts] live `available` by unit id
 * @returns {number|undefined}
 */
export function productStock(entry, counts) {
  const live = counts instanceof Map ? counts : null;
  const read = (unit) =>
    live && live.has(unit.id)
      ? Math.max(0, Math.floor(Number(live.get(unit.id)) || 0))
      : unit.stock;
  if (isOptionCounted(entry)) {
    return optionsOf(entry)
      .filter((opt) => !opt.soldOut)
      .reduce((sum, opt) => sum + optionStock(entry, opt, live), 0);
  }
  const own = unitFor(entry);
  return own ? read(own) : undefined;
}

/**
 * The product a ledger id belongs to and, for an option's unit, which option.
 * `index` is anything with `.get(productId)` (site-data.js's product index).
 *
 * @returns {{entry: object, unit: object}|null} null when the catalogue has
 *   no such product, or no such option on it
 */
export function resolveUnit(index, id) {
  if (!index || typeof index.get !== "function") return null;
  const { productId, optionKey: key } = splitUnitId(id);
  const entry = index.get(productId);
  if (!entry) return null;
  if (key === null) {
    const own = isOptionCounted(entry) ? null : unitFor(entry);
    return own ? { entry, unit: own } : null;
  }
  const unit = unitsOf(entry).find((u) => u.id === id);
  return unit ? { entry, unit } : null;
}

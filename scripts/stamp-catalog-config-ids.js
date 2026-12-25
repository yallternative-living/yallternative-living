#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Stamps missing IDs for categories, concerns, bundles, and
 * volumePricing in assets/data/catalog-config.json before
 * scripts/build-site-data.js runs.
 *
 * The CMS marks all four storeConfig ID fields `readonly: true` so editors
 * never hand-edit slugs that nine relation widgets and live URLs depend on.
 * While admin/cms-labels.js generates these IDs during preSave, a cached tab,
 * an unchained listener, or a direct JSON edit can still commit a blank ID.
 * This script persists those missing IDs back into catalog-config.json using
 * the same slugification, collision suffixing, and fallback prefixes as
 * scripts/build-site-data.js.
 *
 * Rules:
 *   - Every existing non-empty ID is preserved untouched.
 *   - Blank (missing, null, or whitespace-only) IDs are stamped with a unique
 *     slug derived from label/name (or the section fallback prefix).
 *   - Malformed JSON, non-object roots, non-array sections, non-string IDs,
 *     and duplicate non-empty IDs fail fast rather than silently overwriting
 *     an owned ID.
 *   - Idempotent: if all IDs are already present, the file is not rewritten.
 *
 * Run: node scripts/stamp-catalog-config-ids.js [--file <catalog-config.json>]
 */

const fs = require("fs");
const path = require("path");
const { generateUniqueId } = require("./build-site-data.js");

const DEFAULT_CATALOG_CONFIG_PATH = path.join(__dirname, "../assets/data/catalog-config.json");

const SECTIONS = [
  {
    key: "categories",
    fallbackPrefix: "category",
    sourceFn: (item) => item.label
  },
  {
    key: "concerns",
    fallbackPrefix: "concern",
    sourceFn: (item) => item.name
  },
  {
    key: "bundles",
    fallbackPrefix: "bundle",
    sourceFn: (item) => item.name
  },
  {
    key: "volumePricing",
    fallbackPrefix: "deal",
    sourceFn: (item) => item.name || item.label
  }
];

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Stamps missing IDs in `configPath` for categories, concerns, bundles, and
 * volumePricing.
 *
 * @param {string} [configPath] Path to catalog-config.json.
 * @return {{stamped: Array<{section: string, index: number, id: string}>, changed: boolean}}
 */
function stampCatalogConfigIds(configPath = DEFAULT_CATALOG_CONFIG_PATH) {
  const raw = fs.readFileSync(configPath, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Malformed JSON in ${configPath}: ${err.message}`, { cause: err });
  }
  if (!isPlainObject(data)) {
    throw new Error(`Expected a JSON object in ${configPath}.`);
  }

  const report = { stamped: [], changed: false };

  for (const section of SECTIONS) {
    const list = data[section.key];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      throw new Error(`Expected "${section.key}" to be an array in ${configPath}.`);
    }

    const used = new Set();
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isPlainObject(item)) continue;
      if (item.id === undefined || item.id === null) continue;
      if (typeof item.id !== "string") {
        throw new Error(
          `Invalid non-string id in "${section.key}" at index ${i} in ${configPath}.`
        );
      }
      const trimmed = item.id.trim();
      if (!trimmed) continue;
      if (used.has(trimmed)) {
        throw new Error(`Duplicate ${section.key} id "${trimmed}" in ${configPath}.`);
      }
      used.add(trimmed);
    }

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isPlainObject(item)) continue;
      const isBlank =
        item.id === undefined ||
        item.id === null ||
        (typeof item.id === "string" && item.id.trim() === "");
      if (!isBlank) continue;

      const nextId = generateUniqueId(used, section.sourceFn(item), section.fallbackPrefix, i);
      list[i] = Object.assign({ id: nextId }, item, { id: nextId });
      report.stamped.push({ section: section.key, index: i, id: nextId });
      report.changed = true;
    }
  }

  if (report.changed) {
    fs.writeFileSync(configPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  return report;
}

/** `--file <path>` or `--file=<path>`, else DEFAULT_CATALOG_CONFIG_PATH. */
function fileFromArgv(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--file") {
      if (!argv[i + 1]) throw new Error("--file needs a path to a catalog-config.json file.");
      return argv[i + 1];
    }
    if (argv[i].startsWith("--file=")) return argv[i].slice("--file=".length);
  }
  return DEFAULT_CATALOG_CONFIG_PATH;
}

if (require.main === module) {
  try {
    const configPath = fileFromArgv(process.argv.slice(2));
    const report = stampCatalogConfigIds(configPath);
    for (const s of report.stamped) {
      console.log(`Stamped ${s.section}[${s.index}] id "${s.id}" in ${path.basename(configPath)}.`);
    }
    if (!report.changed) {
      console.log("Every catalog-config entry already has a valid id.");
    }
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = { stampCatalogConfigIds, DEFAULT_CATALOG_CONFIG_PATH };

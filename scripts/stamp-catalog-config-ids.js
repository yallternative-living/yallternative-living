#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Stamps missing and duplicate IDs for categories, concerns,
 * bundles, and volumePricing in assets/data/catalog-config.json before
 * scripts/build-site-data.js runs.
 *
 * The CMS marks all four storeConfig ID fields `readonly: true` so editors
 * never hand-edit slugs that nine relation widgets and live URLs depend on.
 * While admin/cms-labels.js generates and deduplicates these IDs during
 * preSave, a cached tab, an unchained listener, or a direct JSON edit can
 * still commit a blank or duplicated ID. This script persists unique IDs back
 * into catalog-config.json using the same slugification, collision suffixing,
 * fallback prefixes, and deterministic keeper rule as admin/cms-labels.js and
 * scripts/build-site-data.js.
 *
 * Rules:
 *   - Every existing unique non-empty ID is preserved untouched.
 *   - Blank (missing, null, or whitespace-only) IDs are stamped with a unique
 *     slug derived from label/name (or the section fallback prefix).
 *   - Duplicate non-empty IDs keep one deterministic owner (preferring the
 *     item whose derived slug matches the existing ID, falling back to the
 *     first occurrence) and restamp every other duplicate with a unique slug.
 *   - Malformed JSON, non-object roots, non-array sections, and non-string
 *     IDs fail fast.
 *   - Idempotent: if all IDs are already present and unique, the file is not
 *     rewritten.
 *
 * Run: node scripts/stamp-catalog-config-ids.js [--file <catalog-config.json>]
 */

const fs = require("fs");
const path = require("path");
const { slugify, generateUniqueId } = require("./build-site-data.js");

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
 * Stamps missing and duplicate IDs in `configPath` for categories, concerns,
 * bundles, and volumePricing.
 *
 * @param {string} [configPath] Path to catalog-config.json.
 * @return {{stamped: Array<{section: string, index: number, id: string, previousId?: string}>, changed: boolean}}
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
    const keeperIndexById = new Map();
    const keeperMatchesById = new Map();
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
      used.add(trimmed);
      const matchesSlug = slugify(section.sourceFn(item)) === trimmed;
      if (!keeperIndexById.has(trimmed)) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, matchesSlug);
      } else if (!keeperMatchesById.get(trimmed) && matchesSlug) {
        keeperIndexById.set(trimmed, i);
        keeperMatchesById.set(trimmed, true);
      }
    }

    const kept = new Set();
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isPlainObject(item)) continue;
      const trimmed = typeof item.id === "string" ? item.id.trim() : "";
      if (trimmed && keeperIndexById.get(trimmed) === i && !kept.has(trimmed)) {
        kept.add(trimmed);
        continue;
      }

      const nextId = generateUniqueId(used, section.sourceFn(item), section.fallbackPrefix, i);
      kept.add(nextId);
      list[i] = Object.assign({ id: nextId }, item, { id: nextId });
      const entry = { section: section.key, index: i, id: nextId };
      if (trimmed) entry.previousId = trimmed;
      report.stamped.push(entry);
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
      if (s.previousId) {
        console.log(
          `Restamped duplicate ${s.section}[${s.index}] id "${s.previousId}" -> "${s.id}" in ${path.basename(configPath)}.`
        );
      } else {
        console.log(
          `Stamped ${s.section}[${s.index}] id "${s.id}" in ${path.basename(configPath)}.`
        );
      }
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

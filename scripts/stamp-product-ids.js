#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Reconciles blank or duplicated product IDs in
 * assets/data/products/*.json before scripts/build-site-data.js runs.
 *
 * The CMS's "Product ID" field is read-only to protect live URLs
 * (`products/<id>.html`), bundles, and reviews, and the products collection
 * sets `slug: "{{name}}"`. When an editor duplicates a product and saves without
 * renaming (or when a copy retains the original read-only `id`), Sveltia
 * writes a new file such as `<original-id>-1.json` still carrying
 * `"id": "<original-id>"`. `loadCatalog()` in scripts/build-site-data.js
 * strictly requires `p.id === fileId` and would otherwise fail the build.
 *
 * Rules:
 *   - Any file whose `fileId` matches `PRODUCT_ID_RE` and whose stored `id`
 *     equals `fileId` owns that `id` and is NEVER modified.
 *   - Any file with a valid `fileId` whose `id` is blank (missing, null, or
 *     whitespace-only) is stamped with `p.id = fileId`.
 *   - Any file with a valid `fileId` whose string `id` is already owned by
 *     another file (`owners.has(rawId)`) is reconciled to `p.id = fileId`.
 *   - Files with invalid filename stems (failing `PRODUCT_ID_RE`), malformed
 *     JSON, non-string `id` values, or unowned mismatched IDs are left
 *     untouched so scripts/build-site-data.js fails with a clear error.
 *
 * Run: node scripts/stamp-product-ids.js [--dir <products directory>]
 */

const fs = require("fs");
const path = require("path");
const { PRODUCT_ID_RE } = require("./build-site-data.js");

const DEFAULT_PRODUCTS_DIR = path.join(__dirname, "../assets/data/products");

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Reconciles blank or duplicated product IDs in `productsDir`.
 *
 * @param {string} [productsDir] Path to the products JSON directory.
 * @return {{stamped: Array<{file: string, id: string}>,
 *   restamped: Array<{file: string, from: string, to: string}>,
 *   written: string[]}}
 */
function stampProductIds(productsDir = DEFAULT_PRODUCTS_DIR) {
  const report = { stamped: [], restamped: [], written: [] };
  if (!fs.existsSync(productsDir)) return report;

  const files = fs
    .readdirSync(productsDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const records = [];
  const owners = new Set();

  for (const file of files) {
    const filePath = path.join(productsDir, file);
    const fileId = path.basename(file, ".json");
    let data;
    try {
      data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (_err) {
      // Leave malformed JSON for build-site-data.js to report.
      continue;
    }
    if (!isPlainObject(data)) continue;
    const validFileId = PRODUCT_ID_RE.test(fileId);
    if (validFileId && typeof data.id === "string" && data.id === fileId) {
      owners.add(fileId);
    }
    records.push({ file, filePath, fileId, validFileId, data });
  }

  for (const rec of records) {
    if (!rec.validFileId) continue;

    const { file, filePath, fileId, data } = rec;
    const isBlank =
      data.id === undefined ||
      data.id === null ||
      (typeof data.id === "string" && data.id.trim() === "");

    if (isBlank) {
      const updated = Object.assign({ id: fileId }, data, { id: fileId });
      fs.writeFileSync(filePath, JSON.stringify(updated, null, 2) + "\n", "utf8");
      owners.add(fileId);
      report.stamped.push({ file, id: fileId });
      report.written.push(fileId);
      continue;
    }

    if (typeof data.id !== "string") continue;

    const rawId = data.id.trim();
    if (rawId === fileId) continue;

    // Only reconcile when the copied id is already owned by another product file.
    if (owners.has(rawId)) {
      const updated = Object.assign({ id: fileId }, data, { id: fileId });
      fs.writeFileSync(filePath, JSON.stringify(updated, null, 2) + "\n", "utf8");
      owners.add(fileId);
      report.restamped.push({ file, from: rawId, to: fileId });
      report.written.push(fileId);
    }
  }

  return report;
}

/** `--dir <path>` or `--dir=<path>`, else DEFAULT_PRODUCTS_DIR. */
function dirFromArgv(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") {
      if (!argv[i + 1]) throw new Error("--dir needs a path to a products directory.");
      return argv[i + 1];
    }
    if (argv[i].startsWith("--dir=")) return argv[i].slice("--dir=".length);
  }
  return DEFAULT_PRODUCTS_DIR;
}

if (require.main === module) {
  try {
    const dir = dirFromArgv(process.argv.slice(2));
    const report = stampProductIds(dir);
    for (const s of report.stamped) {
      console.log(`Stamped product id "${s.id}" in ${s.file}.`);
    }
    for (const r of report.restamped) {
      console.log(`Reconciled duplicated product id in ${r.file}: "${r.from}" -> "${r.to}".`);
    }
    if (!report.written.length) {
      console.log("Every product already has a valid matching id.");
    }
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = { stampProductIds, DEFAULT_PRODUCTS_DIR };

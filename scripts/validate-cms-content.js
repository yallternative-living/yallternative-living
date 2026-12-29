#!/usr/bin/env node
/**
 * @fileoverview Validates every CMS-managed JSON file in `assets/data/` against
 * `admin/config.yml` using Sveltia CMS's official `CMS.validateContent()` API.
 *
 * Catches schema drift before anyone opens `/admin` (for example, a newly
 * required field, a removed select option, a mismatched type, or a broken
 * pattern across products, journal posts, or singletons).
 *
 * Exit codes:
 *   0 - All collections and singletons conform to admin/config.yml.
 *   1 - One or more validation errors were found (printed as file: keyPath: message).
 */

"use strict";

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "admin/config.yml");

function installHappyDomGlobals(WindowCtor) {
  const win = new WindowCtor({ url: "http://localhost/" });
  // Node 24 defines built-in lazy localStorage/sessionStorage getters on
  // globalThis that emit ExperimentalWarning when accessed without
  // --localstorage-file; shadow them with happy-dom's storage before import.
  for (const storageKey of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(globalThis, storageKey, {
      value: win[storageKey],
      configurable: true,
      writable: true
    });
  }
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (!(key in globalThis)) {
      Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
    }
  }
  globalThis.window = globalThis;
  return win;
}

function collectJsonFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(dirPath, name));
}

async function run() {
  const { Window } = await import("happy-dom");
  const win = installHappyDomGlobals(Window);

  // Silence Sveltia's verbose startup debug dump while preserving warnings/errors.
  const origDebug = console.debug;
  console.debug = () => {};

  const configWarnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    const msg = args.map((a) => String(a)).join(" ");
    if (/not defined in the Sveltia CMS configuration schema|configuration/i.test(msg)) {
      configWarnings.push(msg);
    }
    origWarn.apply(console, args);
  };

  try {
    const { default: CMS } = await import("@sveltia/cms");
    const config = yaml.load(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (!config || typeof config !== "object") {
      throw new Error("Could not parse admin/config.yml");
    }

    let checkedFiles = 0;
    let totalErrors = 0;

    // 1. Validate folder collections (e.g. products, journal)
    const collections = Array.isArray(config.collections) ? config.collections : [];
    for (const col of collections) {
      if (!col || col.divider || !col.folder || !col.name) continue;
      const folderAbs = path.join(ROOT, col.folder);
      const files = collectJsonFiles(folderAbs);
      if (files.length === 0) {
        console.error(
          `${col.folder}: expected at least one .json entry for collection "${col.name}"`
        );
        totalErrors += 1;
        continue;
      }
      for (const fileAbs of files) {
        const rel = path.relative(ROOT, fileAbs);
        const data = JSON.parse(fs.readFileSync(fileAbs, "utf8"));
        const { valid, errors } = await CMS.validateContent({
          config,
          collection: col.name,
          data
        });
        checkedFiles += 1;
        if (!valid && Array.isArray(errors)) {
          for (const err of errors) {
            console.error(
              `${rel}: ${err.keyPath || "entry"}: ${err.message} (${err.type || "error"})`
            );
            totalErrors += 1;
          }
        }
      }
    }

    // 2. Validate singletons (storeConfig, events, reviews, content, quiz, socialFeed)
    const singletons = Array.isArray(config.singletons) ? config.singletons : [];
    for (const singleton of singletons) {
      if (!singleton || singleton.divider || !singleton.file || !singleton.name) continue;
      const fileAbs = path.join(ROOT, singleton.file);
      const rel = path.relative(ROOT, fileAbs);
      if (!fs.existsSync(fileAbs)) {
        console.error(`${rel}: singleton file missing for "${singleton.name}"`);
        totalErrors += 1;
        continue;
      }
      const data = JSON.parse(fs.readFileSync(fileAbs, "utf8"));
      const { valid, errors } = await CMS.validateContent({
        config,
        collection: "_singletons",
        file: singleton.name,
        data
      });
      checkedFiles += 1;
      if (!valid && Array.isArray(errors)) {
        for (const err of errors) {
          console.error(
            `${rel}: ${err.keyPath || "entry"}: ${err.message} (${err.type || "error"})`
          );
          totalErrors += 1;
        }
      }
    }

    if (checkedFiles === 0) {
      console.error("CMS content validation checked 0 files — refusing vacuous pass.");
      process.exitCode = 1;
      return;
    }

    if (configWarnings.length > 0) {
      console.error(
        `CMS config schema emitted ${configWarnings.length} warning(s) while validating admin/config.yml.`
      );
      process.exitCode = 1;
      return;
    }

    if (totalErrors > 0) {
      console.error(
        `\nCMS content schema validation FAILED: ${totalErrors} error(s) across ${checkedFiles} file(s).`
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      `CMS content schema validation passed: ${checkedFiles} file(s) validated against admin/config.yml with 0 errors and 0 config schema warnings.`
    );
  } finally {
    console.debug = origDebug;
    console.warn = origWarn;
    if (win && typeof win.close === "function") {
      try {
        await win.close();
      } catch {
        // Ignore happy-dom teardown noise on exit
      }
    }
  }
}

run().catch((err) => {
  console.error("CMS content schema validation crashed:", err && err.stack ? err.stack : err);
  process.exit(1);
});

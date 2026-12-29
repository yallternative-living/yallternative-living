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
 *   1 - One or more validation errors or config warnings were found.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "admin/config.yml");

let validationWindow = null;
let cachedCms = null;

/**
 * Polyfills ES2025 Uint8Array hex/base64 helpers missing on Node 24 LTS (CI).
 * `@sveltia/cms@5.26.2`'s `getHash` calls `new Uint8Array(i).toHex()`, which
 * crashes without this when running under Node 24 instead of Node 25+.
 *
 * @param {Uint8ArrayConstructor} [target]
 */
function installUint8ArrayPolyfills(target = Uint8Array) {
  const proto = target.prototype;
  if (typeof proto.toHex !== "function") {
    Object.defineProperty(proto, "toHex", {
      value: function toHex() {
        return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString("hex");
      },
      configurable: true,
      writable: true
    });
  }
  if (typeof proto.toBase64 !== "function") {
    Object.defineProperty(proto, "toBase64", {
      value: function toBase64(options) {
        const encoding = options && options.alphabet === "base64url" ? "base64url" : "base64";
        const out = Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString(encoding);
        return options && options.omitPadding === true ? out.replace(/=+$/, "") : out;
      },
      configurable: true,
      writable: true
    });
  }
  if (typeof target.fromHex !== "function") {
    Object.defineProperty(target, "fromHex", {
      value: function fromHex(str) {
        if (typeof str !== "string" || str.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(str)) {
          throw new SyntaxError("Invalid hex string");
        }
        return new target(Buffer.from(str, "hex"));
      },
      configurable: true,
      writable: true
    });
  }
  if (typeof target.fromBase64 !== "function") {
    Object.defineProperty(target, "fromBase64", {
      value: function fromBase64(str, options) {
        if (typeof str !== "string") {
          throw new TypeError("Expected base64 string");
        }
        const encoding = options && options.alphabet === "base64url" ? "base64url" : "base64";
        return new target(Buffer.from(str, encoding));
      },
      configurable: true,
      writable: true
    });
  }
}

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

async function ensureValidationContext() {
  installUint8ArrayPolyfills();
  if (!validationWindow) {
    const { Window } = await import("happy-dom");
    validationWindow = installHappyDomGlobals(Window);
  }
  if (!cachedCms) {
    const mod = await import("@sveltia/cms");
    cachedCms = mod.default;
  }
  // Clear Sveltia's `sveltia-cms.validated-configs` cache before every run so
  // mutated configs are never skipped via cached schema hashes.
  if (globalThis.localStorage && typeof globalThis.localStorage.clear === "function") {
    globalThis.localStorage.clear();
  }
  return { win: validationWindow, CMS: cachedCms };
}

async function closeValidationWindow() {
  const win = validationWindow;
  validationWindow = null;
  if (win && typeof win.close === "function") {
    try {
      await win.close();
    } catch {
      // Ignore happy-dom teardown noise on exit
    }
  }
}

function collectJsonFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(dirPath, name));
}

function formatValidationError(err) {
  return `✗ ${err.file}: ${err.keyPath}: ${err.message} (${err.type})`;
}

/**
 * Validates CMS-managed content files against a Sveltia config.
 *
 * When reusing the process-wide validation window, callers passing `config`
 * directly should provide a fresh object (e.g. `structuredClone(baseConfig)`)
 * because Sveltia caches the last applied config by object identity.
 *
 * @param {object} [options]
 * @param {string} [options.root]
 * @param {string} [options.configPath]
 * @param {object} [options.config]
 * @param {boolean} [options.silent]
 * @returns {Promise<{ ok: boolean, checkedFiles: number, errors: Array<{file: string, keyPath: string, message: string, type: string}>, warnings: string[] }>}
 */
async function validateCmsContent(options = {}) {
  const { root = ROOT, configPath = CONFIG_PATH, config: configOverride, silent = false } = options;
  const { CMS } = await ensureValidationContext();

  // Silence Sveltia's verbose startup debug dump while capturing all warnings.
  const origDebug = console.debug;
  console.debug = () => {};

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    const msg = args.map((a) => String(a)).join(" ");
    warnings.push(msg);
    if (!silent) {
      origWarn.apply(console, args);
    }
  };

  const validationErrors = [];
  let checkedFiles = 0;

  function recordError(file, keyPath, message, type = "error") {
    const entry = {
      file,
      keyPath: keyPath || "entry",
      message,
      type: type || "error"
    };
    validationErrors.push(entry);
    if (!silent) {
      console.error(formatValidationError(entry));
    }
  }

  try {
    const config =
      configOverride !== undefined
        ? configOverride
        : yaml.load(fs.readFileSync(configPath, "utf8"));
    if (!config || typeof config !== "object") {
      throw new Error(`Could not parse ${path.relative(root, configPath) || configPath}`);
    }

    // 1. Validate folder collections (e.g. products, journal)
    const collections = Array.isArray(config.collections) ? config.collections : [];
    for (const col of collections) {
      if (!col || col.divider || !col.folder || !col.name) continue;
      const folderAbs = path.join(root, col.folder);
      const files = collectJsonFiles(folderAbs);
      if (files.length === 0) {
        recordError(
          col.folder,
          "entry",
          `expected at least one .json entry for collection "${col.name}"`,
          "missing"
        );
        continue;
      }
      for (const fileAbs of files) {
        const rel = path.relative(root, fileAbs);
        const data = JSON.parse(fs.readFileSync(fileAbs, "utf8"));
        const { valid, errors } = await CMS.validateContent({
          config,
          collection: col.name,
          data
        });
        checkedFiles += 1;
        if (!valid) {
          if (Array.isArray(errors) && errors.length > 0) {
            for (const err of errors) {
              recordError(rel, err.keyPath || "entry", err.message, err.type || "error");
            }
          } else {
            recordError(rel, "entry", "validation failed without error details", "error");
          }
        }
      }
    }

    // 2. Validate singletons (storeConfig, events, reviews, content, quiz, socialFeed)
    const singletons = Array.isArray(config.singletons) ? config.singletons : [];
    for (const singleton of singletons) {
      if (!singleton || singleton.divider || !singleton.file || !singleton.name) continue;
      const fileAbs = path.join(root, singleton.file);
      const rel = path.relative(root, fileAbs);
      if (!fs.existsSync(fileAbs)) {
        recordError(rel, "entry", `singleton file missing for "${singleton.name}"`, "missing");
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
      if (!valid) {
        if (Array.isArray(errors) && errors.length > 0) {
          for (const err of errors) {
            recordError(rel, err.keyPath || "entry", err.message, err.type || "error");
          }
        } else {
          recordError(rel, "entry", "validation failed without error details", "error");
        }
      }
    }

    const ok = checkedFiles > 0 && validationErrors.length === 0 && warnings.length === 0;
    return {
      ok,
      checkedFiles,
      errors: validationErrors,
      warnings
    };
  } finally {
    console.debug = origDebug;
    console.warn = origWarn;
  }
}

async function run() {
  try {
    const result = await validateCmsContent({ silent: false });

    if (result.checkedFiles === 0) {
      console.error("CMS content validation checked 0 files — refusing vacuous pass.");
    }
    if (result.warnings.length > 0) {
      console.error(
        `CMS config schema emitted ${result.warnings.length} warning(s) while validating admin/config.yml.`
      );
    }
    if (result.errors.length > 0) {
      console.error(
        `\nCMS content schema validation FAILED: ${result.errors.length} error(s) across ${result.checkedFiles} file(s).`
      );
    }
    if (!result.ok) {
      process.exitCode = 1;
      return;
    }

    console.log(
      `CMS content schema validation passed: ${result.checkedFiles} file(s) validated against admin/config.yml with 0 errors and 0 config schema warnings.`
    );
  } finally {
    await closeValidationWindow();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error("CMS content schema validation crashed:", err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  installUint8ArrayPolyfills,
  validateCmsContent,
  closeValidationWindow
};

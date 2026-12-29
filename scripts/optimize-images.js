#!/usr/bin/env node
"use strict";

/* ==========================================================
   Y'ALLTERNATIVE LIVING -- responsive AVIF+WebP image pipeline
   ----------------------------------------------------------
   Generates small/medium/full AVIF *and* WebP variants for every
   product photo in assets/img/, then writes
   assets/js/image-manifest.js so the site's <picture> markup always
   knows exactly which variants exist and how wide each one is.

   AVIF goes first in the <picture> markup (main.js) because it's
   the better-compressing modern format (2026 browser support is
   effectively universal on anything that isn't ancient); WebP is
   the fallback for the rare holdout, and the original JPG is the
   final safety net for anything that supports neither.

   This ALSO runs automatically on every deploy (netlify.toml,
   before build-site-data.js so new variants land in the
   generated <picture> markup) -- so a photo uploaded through /admin
   gets optimized without anyone running anything. Incremental: photos
   whose variants already exist and whose source is unchanged are
   skipped, so a no-new-photos deploy costs ~2 seconds.

   Run it by hand any time a new product photo gets dropped into
   assets/img/ locally -- HOW TO ADD A NEW PRODUCT PHOTO:
     1. Drop the new .jpg into assets/img/
     2. Reference it from assets/data/products.json as usual (that is the
        catalog source of truth; assets/js/products-data.js is generated
        from it by scripts/build-site-data.js)
     3. Run: node scripts/optimize-images.js
        (or: npm run optimize-images)
   That regenerates both formats' variants and the manifest so the
   new photo gets the same fast, responsive treatment automatically
   -- nobody has to remember a manual conversion step.

   This is a deploy-time build tool only. Requires the "sharp"
   package in package.json dependencies. The deployed site itself
   stays 100% static HTML/CSS/JS -- sharp never ships to dist/, it
   just pre-generates files that get committed/deployed alongside
   everything else.
   ========================================================== */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

// sharp is a deploy-time build tool in package.json's dependencies, and this
// script runs as the first step of every deploy (see netlify.toml). If a host
// or local checkout ever runs without dependencies installed, a hard require
// here would abort the whole build, which on this site means a CMS edit
// silently never goes live. Photos being unoptimized is a slow page; a failed
// deploy is no page at all, so degrade instead of dying: warn, leave whatever
// variants are already committed in place, and let the rest of the build run.
const IS_CHECK_MODE = process.argv.indexOf("--check") !== -1;
const REQUIRE_SHARP =
  process.argv.indexOf("--require-sharp") !== -1 ||
  (Boolean(process.env.CI) && !process.env.NETLIFY);

let sharp = null;
if (!IS_CHECK_MODE) {
  try {
    sharp = require("sharp");
  } catch (err) {
    if (REQUIRE_SHARP) {
      console.error(
        "Error: [optimize-images] sharp is not installed in CI -- cannot generate image variants or update assets/js/image-manifest.js."
      );
      process.exit(1);
    }
    console.warn(
      "\n[optimize-images] sharp is not installed -- skipping image optimization.\n" +
        "  Already-committed AVIF/WebP variants still ship; only brand-new photos\n" +
        "  stay full-size. Run `npm install` locally, or make sure the deploy\n" +
        "  installs dependencies, then re-run to generate the missing ones.\n"
    );
    process.exit(0);
  }
}

// prettier stays in devDependencies and is omitted during Netlify deploys
// (`NPM_FLAGS = "--omit=dev"`). Tolerate its absence here so deploys still
// finish cleanly (scripts/minify-assets.js minifies image-manifest.js
// immediately afterward, while local `npm run optimize-images` formats it).
let prettier;
try {
  prettier = require("prettier");
} catch (err) {
  prettier = null;
}

const ROOT = path.join(__dirname, "..");
const IMG_DIR = path.join(ROOT, "assets", "img");
const OPT_DIR = path.join(ROOT, "assets", "img-optimized");
const OPT_REL_PREFIX = "assets/img-optimized/";
const MANIFEST_PATH = path.join(ROOT, "assets", "js", "image-manifest.js");
const META_PATH = path.join(ROOT, "scripts", "image-manifest-meta.json");

const WIDTHS = [480, 800]; // plus one "full" variant at the source's own width

/* Per-file width sets for images that are NOT product photos. The default
   480/800 ladder is sized for a photo that fills a card or a PDP hero; it is
   the wrong ladder for a 48px chrome icon, where the useful candidates are
   the 1x/2x/3x device-pixel-ratio sizes. logo.png used to be skipped entirely
   for that reason (see SKIP_EXACT below) -- which left the site serving a
   512x512, 201KB PNG into a 48x48 box on all 65 pages, the single largest
   asset on the domain and 38% of the homepage's cold mobile transfer
   (live audit 2026-09-02, finding H-1). It gets variants now, at its own
   sizes. */
const WIDTH_OVERRIDES = {
  // 1x/2x/3x/4x of the 48px box the markup declares. A file listed here also
  // skips the always-widest "full" variant below: a 512w candidate in a
  // srcset whose sizes attribute says 48px is a 29KB trap for the handful of
  // DPR>3.5 devices, and nothing on the site paints this mark larger than 48.
  "logo.png": [48, 96, 144, 192]
};
const WEBP_QUALITY = 80;
// AVIF's compression curve isn't the same as WebP's -- a lower quality
// number here looks comparable to WEBP_QUALITY=80 while encoding
// smaller, which is the whole point of adding it.
const AVIF_QUALITY = 55;
// libaom's default encode effort (4) is noticeably slower per image than
// WebP for a real gain of only a few percent smaller files -- effort 2
// keeps AVIF's size advantage over WebP while running several times
// faster, which matters when re-encoding dozens of photos at once.
const AVIF_EFFORT = 2;

/* Small/UI images that don't need the responsive treatment -- they really
   ARE tiny. logo.jpg is the 5.7KB source artwork; nothing on the site links
   to it. logo.png is deliberately NOT here any more: the comment that
   justified skipping it ("already tiny") was false for the 201KB file the
   repo actually shipped. Favicons stay skipped because <link rel=icon> and
   the webmanifest need real PNGs, not AVIF. */
const SKIP_EXACT = ["logo.jpg"];

const SOURCE_EXT_RE = /\.(jpe?g|png|webp)$/i;

function shouldSkip(filename) {
  if (SKIP_EXACT.indexOf(filename) !== -1) return true;
  if (/^favicon/i.test(filename)) return true;
  return false;
}

/**
 * Classifies source raster images in `assets/img/` and computes deterministic
 * variant prefixes for outputs written into `assets/img-optimized/`.
 *
 * Because generated variants live in `assets/img-optimized/` rather than
 * `assets/img/`, every `.jpg`, `.jpeg`, `.png`, and `.webp` file in `assets/img/`
 * (outside `SKIP_EXACT` and `favicon*`) is treated as an independent source
 * image -- including Sveltia browser-converted WebP uploads whose stem matches
 * an existing `.jpg` or `.png`.
 *
 * Non-colliding files keep their existing `<base>` prefix (zero cache churn).
 * Cross-extension collisions (e.g. `sample.jpg` + `sample.png` or
 * `shea-butter.jpg` + `shea-butter.webp`) deterministically receive
 * `<base>-<ext>` (e.g. `sample-jpg`, `sample-png`, `shea-butter-webp`) so
 * neither overwrites the other. Case-only collisions on the exact same
 * extension (`sample.jpg` + `sample.JPG`) throw because they cannot coexist
 * safely across filesystems.
 *
 * @param {!Array<string>} dirFiles Filenames in the image directory.
 * @return {!Array<{filename: string, base: string, ext: string, variantPrefix: string, colliding: boolean}>}
 */
function resolveSourceImages(dirFiles) {
  const allSources = (dirFiles || [])
    .filter(function (f) {
      return SOURCE_EXT_RE.test(f) && !shouldSkip(f);
    })
    .sort();
  const baseGroups = {};
  allSources.forEach(function (f) {
    const baseKey = f.replace(SOURCE_EXT_RE, "").toLowerCase();
    if (!baseGroups[baseKey]) baseGroups[baseKey] = [];
    baseGroups[baseKey].push(f);
  });

  const usedPrefixes = {};
  return allSources.map(function (f) {
    const extMatch = SOURCE_EXT_RE.exec(f);
    const ext = extMatch ? extMatch[1].toLowerCase() : "";
    const base = f.replace(SOURCE_EXT_RE, "");
    const baseKey = base.toLowerCase();
    const colliding = baseGroups[baseKey].length > 1;
    const variantPrefix = colliding ? base + "-" + ext : base;
    const prefixKey = variantPrefix.toLowerCase();
    if (usedPrefixes[prefixKey]) {
      throw new Error(
        "[optimize-images] Basename collision in assets/img/: " +
          usedPrefixes[prefixKey] +
          " and " +
          f +
          " resolve to the same variant prefix (" +
          variantPrefix +
          "). Rename or remove one."
      );
    }
    usedPrefixes[prefixKey] = f;
    return {
      filename: f,
      base: base,
      ext: ext,
      variantPrefix: variantPrefix,
      colliding: colliding
    };
  });
}

/**
 * Fast pre-merge validation of an image directory (no Sharp encoding).
 * Rejects unconverted .heic/.heif files and unresolvable basename collisions.
 *
 * @param {string=} imgDir Directory to validate (defaults to IMG_DIR).
 * @return {{sources: !Array<!Object>, collidingPairs: !Array<string>}}
 */
function validateImageDir(imgDir) {
  const dir = imgDir || IMG_DIR;
  if (!fs.existsSync(dir)) {
    return { sources: [], collidingPairs: [] };
  }
  const entries = fs.readdirSync(dir).filter(function (f) {
    try {
      return !fs.statSync(path.join(dir, f)).isDirectory();
    } catch (e) {
      return true;
    }
  });
  const unconvertedHeic = entries.filter(function (f) {
    return /\.(heic|heif)$/i.test(f);
  });
  if (unconvertedHeic.length) {
    throw new Error(
      "[optimize-images] Unconverted HEIC/HEIF file(s) in assets/img/: " +
        unconvertedHeic.join(", ") +
        ". Upload through /admin so Sveltia converts them to WebP, or convert to JPG/PNG/WebP first."
    );
  }
  const sources = resolveSourceImages(entries);
  const collidingPairs = sources
    .filter(function (s) {
      return s.colliding;
    })
    .map(function (s) {
      return s.filename + " -> " + s.variantPrefix;
    });
  return { sources: sources, collidingPairs: collidingPairs };
}

/**
 * Finds stray generated files inside `assets/img/` using the image manifest
 * and `resolveSourceImages` instead of filename-suffix heuristics.
 *
 * - Any `.avif` file in `assets/img/` is always flagged (AVIFs are always
 *   generated variants and belong in `assets/img-optimized/`).
 * - Any `.webp` file in `assets/img/` that `resolveSourceImages` registers as
 *   a source AND is recorded as a source key in `manifest` (`assets/img/<f>`)
 *   is allowed (including numeric-suffix Sveltia uploads like `img-480.webp`
 *   or `photo-jpg-192.webp`).
 * - Any `.webp` file in `assets/img/` that is neither skipped (`shouldSkip`)
 *   nor present as a registered source key in `manifest` is flagged.
 *
 * @param {!Array<string>} dirEntries Non-directory filenames in `assets/img/`.
 * @param {!Object<string, !Object>} manifest Loaded `YL_IMAGES` manifest object.
 * @return {!Array<{file: string, reason: string}>}
 */
function findStrayFilesInImgDir(dirEntries, manifest) {
  const entries = Array.isArray(dirEntries) ? dirEntries : [];
  const manifestObj = manifest && typeof manifest === "object" ? manifest : {};
  const registeredSources = new Set(
    resolveSourceImages(entries).map(function (s) {
      return s.filename;
    })
  );
  const stray = [];
  entries.forEach(function (f) {
    if (/\.avif$/i.test(f)) {
      stray.push({
        file: f,
        reason: "stray .avif file (move/regenerate variants into assets/img-optimized/)"
      });
      return;
    }
    if (/\.webp$/i.test(f) && !shouldSkip(f)) {
      const key = "assets/img/" + f;
      if (!registeredSources.has(f) || !Object.hasOwn(manifestObj, key)) {
        stray.push({
          file: f,
          reason:
            "unregistered .webp inside assets/img/ (run npm run optimize-images or move variants into assets/img-optimized/)"
        });
      }
    }
  });
  return stray;
}

function variantPrefixMatches(entry, expectedPrefix) {
  if (!entry || !entry.variants) return false;
  const avif = entry.variants.avif || [];
  const webp = entry.variants.webp || [];
  const prefixRe = new RegExp(
    "^" +
      OPT_REL_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
      expectedPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
      "(?:-\\d+)?\\."
  );
  return (
    avif.length > 0 &&
    webp.length > 0 &&
    avif.every(function (v) {
      return prefixRe.test(v.file);
    }) &&
    webp.every(function (v) {
      return v.file === entry.key || prefixRe.test(v.file);
    })
  );
}

async function optimizeOne(filename, opts) {
  const options = opts || {};
  const imgDir = options.imgDir || IMG_DIR;
  const optDir = options.optDir || OPT_DIR;
  const extMatch = SOURCE_EXT_RE.exec(filename);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";
  const rawBase = filename.replace(SOURCE_EXT_RE, "");
  const base = options.variantPrefix || (options.includeExt ? rawBase + "-" + ext : rawBase);
  const isWebpSource = ext === "webp";
  const srcPath = path.join(imgDir, filename);
  if (!fs.existsSync(optDir)) {
    fs.mkdirSync(optDir, { recursive: true });
  }
  const meta = await sharp(srcPath).metadata();
  const srcWidth = meta.width || 1200;
  const srcHeight = meta.height || Math.round(srcWidth * 0.85);

  const avifVariants = [];
  const webpVariants = [];

  const tasks = [];

  const widths = WIDTH_OVERRIDES[filename] || WIDTHS;
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i];
    if (w >= srcWidth) continue; // never upscale

    const webpOut = base + "-" + w + ".webp";
    tasks.push(
      sharp(srcPath)
        .resize({ width: w })
        .webp({ quality: WEBP_QUALITY })
        .toFile(path.join(optDir, webpOut))
    );
    webpVariants.push({ width: w, file: OPT_REL_PREFIX + webpOut });

    const avifOut = base + "-" + w + ".avif";
    tasks.push(
      sharp(srcPath)
        .resize({ width: w })
        .avif({ quality: AVIF_QUALITY, effort: AVIF_EFFORT })
        .toFile(path.join(optDir, avifOut))
    );
    avifVariants.push({ width: w, file: OPT_REL_PREFIX + avifOut });
  }

  // Full-size variants for photos: always included, always the widest --
  // this is what large screens / the srcset's biggest candidate use. Files
  // with an explicit width ladder (WIDTH_OVERRIDES) opt out: their ladder
  // already tops out at the largest size anything on the site paints them.
  if (!WIDTH_OVERRIDES[filename]) {
    if (isWebpSource) {
      // Reuse a standalone .webp source in assets/img/ as its own full-size WebP
      // fallback rather than re-encoding WebP->WebP unnecessarily.
      webpVariants.push({ width: srcWidth, file: "assets/img/" + filename });
    } else {
      const fullWebp = base + ".webp";
      tasks.push(
        sharp(srcPath).webp({ quality: WEBP_QUALITY }).toFile(path.join(optDir, fullWebp))
      );
      webpVariants.push({ width: srcWidth, file: OPT_REL_PREFIX + fullWebp });
    }

    const fullAvif = base + ".avif";
    tasks.push(
      sharp(srcPath)
        .avif({ quality: AVIF_QUALITY, effort: AVIF_EFFORT })
        .toFile(path.join(optDir, fullAvif))
    );
    avifVariants.push({ width: srcWidth, file: OPT_REL_PREFIX + fullAvif });
  }

  await Promise.all(tasks);

  const beforeSize = fs.statSync(srcPath).size;
  return {
    key: "assets/img/" + filename,
    width: srcWidth,
    height: srcHeight,
    size: beforeSize,
    variants: { avif: avifVariants, webp: webpVariants }
  };
}

/**
 * Encodes a single manifest entry as a compact tuple for the runtime hydrator:
 *   [filename, width, height, resizedWidths, flags?, prefixOverride?]
 *
 * `flags` is a bitmask:
 *   - bit 1 (1): include full-size variant at source width (omitted for WIDTH_OVERRIDES)
 *   - bit 2 (2): full-size WebP reuses `assets/img/<filename>` (standalone .webp source)
 * When `flags === 1` and there is no `prefixOverride`, `flags` is omitted to save bytes.
 *
 * @param {string} key Manifest key (e.g. "assets/img/backroad-soak-alt1.jpg").
 * @param {!Object} entry Manifest entry object.
 * @return {!Array<*>} Compact tuple row.
 */
function serializeManifestRow(key, entry) {
  const filename = key.startsWith("assets/img/") ? key.slice("assets/img/".length) : key;
  const rawBase = filename.replace(SOURCE_EXT_RE, "");
  const avif = (entry && entry.variants && entry.variants.avif) || [];
  const webp = (entry && entry.variants && entry.variants.webp) || [];
  const srcWidth = entry.width;
  const srcHeight = entry.height;

  let prefix = rawBase;
  const resizedWidths = [];
  let hasFull = false;

  for (let i = 0; i < avif.length; i++) {
    const v = avif[i];
    if (!v || typeof v.file !== "string") continue;
    const isFullCandidate = v.width === srcWidth && v.file.endsWith(".avif");
    const resizedSuffix = "-" + v.width + ".avif";
    if (!isFullCandidate && v.file.startsWith(OPT_REL_PREFIX) && v.file.endsWith(resizedSuffix)) {
      prefix = v.file.slice(OPT_REL_PREFIX.length, -resizedSuffix.length);
      resizedWidths.push(v.width);
    } else if (v.file.startsWith(OPT_REL_PREFIX) && v.file.endsWith(".avif")) {
      const candidatePrefix = v.file.slice(OPT_REL_PREFIX.length, -".avif".length);
      if (v.width === srcWidth) {
        prefix = candidatePrefix;
        hasFull = true;
      }
    }
  }

  const webpReusesSource =
    hasFull &&
    webp.some(function (v) {
      return v && v.width === srcWidth && v.file === key;
    });

  const flags = (hasFull ? 1 : 0) | (webpReusesSource ? 2 : 0);
  const row = [filename, srcWidth, srcHeight, resizedWidths];
  if (prefix !== rawBase) {
    row.push(flags, prefix);
  } else if (flags !== 1) {
    row.push(flags);
  }
  return row;
}

/**
 * Loads build-only source byte sizes used for incremental skip detection.
 * Stored outside published directories so `size` never ships in image-manifest.js.
 *
 * @param {string=} metaPath Optional path override (defaults to META_PATH).
 * @return {!Object<string, number>} Map of manifest key to source file byte size.
 */
function loadImageMeta(metaPath) {
  const targetPath = metaPath || META_PATH;
  if (!fs.existsSync(targetPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

/**
 * Writes build-only source byte sizes deterministically (sorted keys).
 *
 * @param {!Object<string, number>} meta Map of manifest key to source file byte size.
 * @param {string=} metaPath Optional path override (defaults to META_PATH).
 */
function writeImageMeta(meta, metaPath) {
  const targetPath = metaPath || META_PATH;
  const sorted = {};
  Object.keys(meta || {})
    .sort()
    .forEach(function (key) {
      if (typeof meta[key] === "number" && Number.isFinite(meta[key])) {
        sorted[key] = meta[key];
      }
    });
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(targetPath, JSON.stringify(sorted, null, 2) + "\n");
}

/**
 * Writes the image manifest file as a compact tuple table with an IIFE hydrator
 * that reconstructs the exact runtime `window.YL_IMAGES` object shape.
 *
 * Formatted with prettier (same config `npm run format` uses) before it
 * touches disk so Netlify builds and local `npm run build-data` runs emit
 * identical bytes.
 *
 * @param {!Object} manifest The manifest object containing image details and responsive sizes.
 * @param {string=} manifestPath Optional path override (defaults to MANIFEST_PATH).
 */
async function writeManifest(manifest, manifestPath) {
  const targetPath = manifestPath || MANIFEST_PATH;
  const rows = Object.keys(manifest || {})
    .sort()
    .map(function (key) {
      return serializeManifestRow(key, manifest[key]);
    });
  const header =
    "/**\n" +
    " * @fileoverview Auto-generated image manifest mapping original product photos\n" +
    " * to responsive AVIF and WebP sizes.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n";
  const body =
    "window.YL_IMAGES = (function () {\n" +
    "  var rows = " +
    JSON.stringify(rows, null, 2) +
    ";\n" +
    "  var out = {};\n" +
    '  var imgPrefix = "assets/img/";\n' +
    '  var optPrefix = "assets/img-optimized/";\n' +
    "  var extRe = /\\.(jpe?g|png|webp)$/i;\n" +
    "  for (var i = 0; i < rows.length; i++) {\n" +
    "    var r = rows[i];\n" +
    "    var file = r[0];\n" +
    "    var w = r[1];\n" +
    "    var h = r[2];\n" +
    "    var widths = r[3];\n" +
    "    var flags = r.length > 4 ? r[4] : 1;\n" +
    '    var base = r[5] || file.replace(extRe, "");\n' +
    "    var key = imgPrefix + file;\n" +
    "    var avif = [];\n" +
    "    var webp = [];\n" +
    "    for (var j = 0; j < widths.length; j++) {\n" +
    "      var vw = widths[j];\n" +
    '      var stem = optPrefix + base + "-" + vw;\n' +
    '      avif.push({ width: vw, file: stem + ".avif" });\n' +
    '      webp.push({ width: vw, file: stem + ".webp" });\n' +
    "    }\n" +
    "    if (flags & 1) {\n" +
    '      avif.push({ width: w, file: optPrefix + base + ".avif" });\n' +
    '      webp.push({ width: w, file: flags & 2 ? key : optPrefix + base + ".webp" });\n' +
    "    }\n" +
    "    out[key] = {\n" +
    "      key: key,\n" +
    "      width: w,\n" +
    "      height: h,\n" +
    "      variants: { avif: avif, webp: webp }\n" +
    "    };\n" +
    "  }\n" +
    "  return out;\n" +
    "})();\n";
  let output = header + body;
  if (prettier) {
    try {
      const config =
        (await prettier.resolveConfig(targetPath)) ||
        (await prettier.resolveConfig(MANIFEST_PATH)) ||
        {};
      output = await prettier.format(output, { ...config, filepath: targetPath });
    } catch (err) {
      console.warn(
        "[optimize-images] prettier formatting failed -- writing an unformatted manifest: " +
          (err && err.message)
      );
    }
  }
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(targetPath, output);
}

function loadExistingManifest(manifestPath) {
  const targetPath = manifestPath || MANIFEST_PATH;
  if (!fs.existsSync(targetPath)) return {};
  try {
    const raw = fs.readFileSync(targetPath, "utf8");
    const sandbox = { window: {} };
    vm.runInNewContext(raw, sandbox);
    const parsed = sandbox.window && sandbox.window.YL_IMAGES;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

/**
 * Removes manifest entries whose source files are no longer present in assets/img/.
 *
 * @param {!Object} manifest Mutable manifest object loaded from image-manifest.js.
 * @param {!Array<{filename: string}>} sources Live source records from validateImageDir().
 * @return {!Array<string>} Sorted list of pruned manifest keys.
 */
function pruneManifestKeys(manifest, sources) {
  const liveKeys = new Set(
    (sources || []).map(function (s) {
      return "assets/img/" + s.filename;
    })
  );
  const pruned = [];
  Object.keys(manifest)
    .sort()
    .forEach(function (key) {
      if (!liveKeys.has(key)) {
        delete manifest[key];
        pruned.push(key);
      }
    });
  return pruned;
}

/**
 * Collects all variant filenames under assets/img-optimized/ referenced by the manifest.
 *
 * @param {!Object} manifest Image manifest object.
 * @return {!Set<string>} Set of basenames inside assets/img-optimized/.
 */
function collectReferencedVariants(manifest) {
  const referenced = new Set();
  Object.keys(manifest || {}).forEach(function (key) {
    const entry = manifest[key];
    if (!entry || !entry.variants) return;
    const allVariants = (entry.variants.avif || []).concat(entry.variants.webp || []);
    allVariants.forEach(function (variant) {
      if (variant && typeof variant.file === "string" && variant.file.startsWith(OPT_REL_PREFIX)) {
        referenced.add(variant.file.slice(OPT_REL_PREFIX.length));
      }
    });
  });
  return referenced;
}

/**
 * Finds .avif and .webp files in assets/img-optimized/ not referenced by the manifest.
 *
 * @param {!Object} manifest Image manifest object.
 * @param {string=} optDir Directory to inspect (defaults to OPT_DIR).
 * @return {!Array<string>} Sorted list of orphaned variant filenames inside optDir.
 */
function findOrphanedVariants(manifest, optDir) {
  const dir = optDir || OPT_DIR;
  if (!fs.existsSync(dir)) return [];
  const referenced = collectReferencedVariants(manifest);
  return fs
    .readdirSync(dir)
    .filter(function (f) {
      if (!/\.(avif|webp)$/i.test(f)) return false;
      try {
        if (fs.statSync(path.join(dir, f)).isDirectory()) return false;
      } catch (e) {
        return false;
      }
      return !referenced.has(f);
    })
    .sort();
}

/**
 * Deletes unreferenced .avif and .webp files from assets/img-optimized/.
 * Never deletes files outside optDir (assets/img/ is never touched).
 *
 * @param {!Object} manifest Image manifest object.
 * @param {string=} optDir Directory to prune (defaults to OPT_DIR).
 * @return {!Array<string>} Sorted list of deleted variant filenames.
 */
function pruneOrphanedVariants(manifest, optDir) {
  const dir = optDir || OPT_DIR;
  const orphaned = findOrphanedVariants(manifest, dir);
  orphaned.forEach(function (filename) {
    fs.unlinkSync(path.join(dir, filename));
  });
  return orphaned;
}

/**
 * Validates assets/img/ and checks for manifest or optimized-variant drift without encoding.
 * Fails if image-manifest.js contains keys missing from assets/img/ or if
 * assets/img-optimized/ contains .avif/.webp files unreferenced by the manifest.
 *
 * @param {{imgDir?: string, optDir?: string, manifestPath?: string}=} opts Optional path overrides.
 * @return {{sources: !Array<!Object>, collidingPairs: !Array<string>, staleKeys: !Array<string>, orphanedVariants: !Array<string>}}
 */
function checkImageSync(opts) {
  const options = opts || {};
  const imgDir = options.imgDir || IMG_DIR;
  const optDir = options.optDir || OPT_DIR;
  const manifestPath = options.manifestPath || MANIFEST_PATH;

  const report = validateImageDir(imgDir);
  const manifest = loadExistingManifest(manifestPath);
  const liveKeys = new Set(
    report.sources.map(function (s) {
      return "assets/img/" + s.filename;
    })
  );
  const staleKeys = Object.keys(manifest)
    .filter(function (k) {
      return !liveKeys.has(k);
    })
    .sort();
  const orphanedVariants = findOrphanedVariants(manifest, optDir);

  if (staleKeys.length || orphanedVariants.length) {
    const problems = [];
    if (staleKeys.length) {
      problems.push("stale manifest key(s) missing from assets/img/: " + staleKeys.join(", "));
    }
    if (orphanedVariants.length) {
      problems.push(
        "unreferenced variant file(s) in assets/img-optimized/: " + orphanedVariants.join(", ")
      );
    }
    throw new Error(
      "[optimize-images] --check failed: " +
        problems.join("; ") +
        ". Run `node scripts/optimize-images.js` to reconcile."
    );
  }

  return {
    sources: report.sources,
    collidingPairs: report.collidingPairs,
    staleKeys: staleKeys,
    orphanedVariants: orphanedVariants
  };
}

async function run(opts) {
  const options = opts || {};
  const rootDir = options.rootDir || ROOT;
  const imgDir =
    options.imgDir || (options.rootDir ? path.join(rootDir, "assets", "img") : IMG_DIR);
  const optDir =
    options.optDir || (options.rootDir ? path.join(rootDir, "assets", "img-optimized") : OPT_DIR);
  const manifestPath =
    options.manifestPath ||
    (options.rootDir ? path.join(rootDir, "assets", "js", "image-manifest.js") : MANIFEST_PATH);
  const metaPath =
    options.metaPath ||
    (options.rootDir ? path.join(rootDir, "scripts", "image-manifest-meta.json") : META_PATH);
  const cliArgs = Array.isArray(options.argv) ? options.argv : process.argv.slice(2);
  const checkMode =
    options.checkMode !== undefined
      ? Boolean(options.checkMode)
      : cliArgs.indexOf("--check") !== -1;

  if (checkMode) {
    const report = checkImageSync({
      imgDir: imgDir,
      optDir: optDir,
      manifestPath: manifestPath
    });
    console.log(
      "[optimize-images] --check passed (" +
        report.sources.length +
        " source images validated" +
        (report.collidingPairs.length
          ? ", " + report.collidingPairs.length + " collision-safe prefixed"
          : "") +
        ")."
    );
    return;
  }

  if (!fs.existsSync(imgDir)) {
    console.log("Creating missing image directory: " + imgDir);
    fs.mkdirSync(imgDir, { recursive: true });
  }
  if (!fs.existsSync(optDir)) {
    fs.mkdirSync(optDir, { recursive: true });
  }

  const validation = validateImageDir(imgDir);
  let sources = validation.sources;

  // Optional: `node scripts/optimize-images.js tank-top,unisex-tshirt`
  // restricts this run to just those base filenames (no extension) --
  // encoding AVIF at real quality is slow enough that doing all 40+
  // photos in one process can take longer than is comfortable in a
  // single terminal session, so batching a few at a time is supported.
  // Every run merges into whatever manifest already exists (and writes
  // it after EACH photo, not just at the end) so a batch that gets
  // interrupted partway never loses previously-finished work.
  const force = cliArgs.indexOf("--force") !== -1 || cliArgs.indexOf("-f") !== -1;
  const args = cliArgs.filter(function (arg) {
    return !arg.startsWith("-");
  });
  const onlyArg = args.join(",");
  const isFullRun = !onlyArg;

  if (!isFullRun) {
    const wanted = onlyArg.split(",").map(function (s) {
      return s.trim();
    });
    sources = sources.filter(function (s) {
      return wanted.indexOf(s.base) !== -1 || wanted.indexOf(s.filename) !== -1;
    });
    if (!sources.length) {
      console.log("No matching files for: " + onlyArg);
      return;
    }
  }

  const manifest = loadExistingManifest(manifestPath);
  const imageMeta = loadImageMeta(metaPath);
  let prunedKeys = [];
  if (isFullRun) {
    prunedKeys = pruneManifestKeys(manifest, sources);
    prunedKeys.forEach(function (key) {
      delete imageMeta[key];
    });
    if (prunedKeys.length) {
      console.log(
        "Pruned " + prunedKeys.length + " deleted source key(s): " + prunedKeys.join(", ")
      );
    }
  }

  let optimizedCount = 0;
  let beforeTotal = 0;
  let avifSmallestTotal = 0; // what an AVIF-capable phone actually downloads
  let avifFullTotal = 0; // what an AVIF-capable desktop actually downloads
  let webpSmallestTotal = 0; // same, for the WebP fallback path
  let beforeSize, avifSizes, webpSizes;

  const sizeCache = {};
  const getSize = function (vPath) {
    if (sizeCache[vPath] !== undefined) return sizeCache[vPath];
    try {
      sizeCache[vPath] = fs.statSync(vPath).size;
    } catch (e) {
      sizeCache[vPath] = 0;
    }
    return sizeCache[vPath];
  };

  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    const filename = source.filename;
    const fullPath = path.join(imgDir, filename);
    const currentSize = fs.statSync(fullPath).size;
    const entryKey = "assets/img/" + filename;
    let entry = manifest[entryKey];
    const recordedSize = Object.hasOwn(imageMeta, entryKey)
      ? imageMeta[entryKey]
      : entry && entry.size;

    if (
      !force &&
      entry &&
      recordedSize === currentSize &&
      entry.variants &&
      variantPrefixMatches(entry, source.variantPrefix)
    ) {
      // Check if all variant files actually exist on disk
      let allExist = true;
      const checkVariant = function (v) {
        if (getSize(path.join(rootDir, v.file)) === 0) allExist = false;
      };
      entry.variants.avif.forEach(checkVariant);
      entry.variants.webp.forEach(checkVariant);

      if (allExist) {
        console.log(filename + " is already optimized. Skipping.");
        beforeSize = recordedSize || currentSize;
        beforeTotal += beforeSize;
        avifSizes = entry.variants.avif.map(function (v) {
          return getSize(path.join(rootDir, v.file));
        });
        webpSizes = entry.variants.webp.map(function (v) {
          return getSize(path.join(rootDir, v.file));
        });
        avifSmallestTotal += Math.min(...avifSizes);
        avifFullTotal += avifSizes[avifSizes.length - 1];
        webpSmallestTotal += Math.min(...webpSizes);
        continue;
      }
    }

    entry = await optimizeOne(filename, {
      variantPrefix: source.variantPrefix,
      imgDir: imgDir,
      optDir: optDir
    });
    manifest[entry.key] = entry;
    imageMeta[entry.key] = entry.size;
    optimizedCount++;
    await writeManifest(manifest, manifestPath); // persist after every photo, not just at the end
    writeImageMeta(imageMeta, metaPath);

    beforeSize = entry.size || currentSize;
    beforeTotal += beforeSize;

    avifSizes = entry.variants.avif.map(function (v) {
      return fs.statSync(path.join(rootDir, v.file)).size;
    });
    webpSizes = entry.variants.webp.map(function (v) {
      return fs.statSync(path.join(rootDir, v.file)).size;
    });
    avifSmallestTotal += Math.min(...avifSizes);
    avifFullTotal += avifSizes[avifSizes.length - 1];
    webpSmallestTotal += Math.min(...webpSizes);

    console.log(
      filename +
        ": " +
        Math.round(beforeSize / 1024) +
        "KB jpg -> " +
        "avif[" +
        entry.variants.avif
          .map(function (v, idx) {
            return v.width + "w " + Math.round(avifSizes[idx] / 1024) + "KB";
          })
          .join(", ") +
        "] " +
        "webp[" +
        entry.variants.webp
          .map(function (v, idx) {
            return v.width + "w " + Math.round(webpSizes[idx] / 1024) + "KB";
          })
          .join(", ") +
        "]"
    );
  }

  if (isFullRun) {
    const prunedVariants = pruneOrphanedVariants(manifest, optDir);
    if (prunedVariants.length) {
      console.log(
        "Deleted " +
          prunedVariants.length +
          " orphaned variant file(s) from assets/img-optimized/: " +
          prunedVariants.join(", ")
      );
    }
  }

  if (optimizedCount > 0 || prunedKeys.length > 0 || !fs.existsSync(manifestPath)) {
    await writeManifest(manifest, manifestPath);
    writeImageMeta(imageMeta, metaPath);
    console.log("");
    console.log("wrote assets/js/image-manifest.js (" + sources.length + " photos)");
  } else {
    if (!fs.existsSync(metaPath) && Object.keys(imageMeta).length > 0) {
      writeImageMeta(imageMeta, metaPath);
    }
    console.log("");
    console.log("assets/js/image-manifest.js is up to date (" + sources.length + " photos)");
  }

  if (!sources.length || beforeTotal === 0) {
    if (!sources.length) {
      console.log("No source product photos found in assets/img/.");
    }
    return;
  }

  console.log(
    "A browser only ever downloads ONE variant per image (whichever format+\n" +
      "size its <picture> pick lands on), never all of them -- so the real\n" +
      "comparison is against the single original JPG each replaces:"
  );
  console.log(
    "  Phones, AVIF-capable (~96%+ of traffic in 2026): " +
      Math.round(beforeTotal / 1024) +
      "KB -> " +
      Math.round(avifSmallestTotal / 1024) +
      "KB (" +
      Math.round((1 - avifSmallestTotal / beforeTotal) * 100) +
      "% smaller)"
  );
  console.log(
    "  Desktop, AVIF-capable, full size:                 " +
      Math.round(beforeTotal / 1024) +
      "KB -> " +
      Math.round(avifFullTotal / 1024) +
      "KB (" +
      Math.round((1 - avifFullTotal / beforeTotal) * 100) +
      "% smaller)"
  );
  console.log(
    "  Phones, WebP fallback (no AVIF support):          " +
      Math.round(beforeTotal / 1024) +
      "KB -> " +
      Math.round(webpSmallestTotal / 1024) +
      "KB (" +
      Math.round((1 - webpSmallestTotal / beforeTotal) * 100) +
      "% smaller)"
  );
}

if (require.main === module) {
  run().catch(function (err) {
    console.error(err);
    process.exit(1);
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    shouldSkip,
    resolveSourceImages,
    validateImageDir,
    findStrayFilesInImgDir,
    variantPrefixMatches,
    optimizeOne,
    serializeManifestRow,
    loadImageMeta,
    writeImageMeta,
    writeManifest,
    loadExistingManifest,
    pruneManifestKeys,
    collectReferencedVariants,
    findOrphanedVariants,
    pruneOrphanedVariants,
    checkImageSync,
    run
  };
}

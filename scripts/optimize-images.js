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

   This is a dev-time build tool only. Requires the "sharp"
   devDependency (see package.json). The deployed site itself
   stays 100% static HTML/CSS/JS -- sharp never ships, it just
   pre-generates files that get committed/deployed alongside
   everything else.
   ========================================================== */

const fs = require("fs");
const path = require("path");

// sharp is a devDependency, and this script now runs as the first step of
// every deploy (see netlify.toml). If a host ever skips
// devDependencies -- setting NODE_ENV=production is the usual way -- a hard
// require here would abort the whole build, which on this site means a CMS
// edit silently never goes live. Photos being unoptimized is a slow page;
// a failed deploy is no page at all, so degrade instead of dying: warn,
// leave whatever variants are already committed in place, and let the rest
// of the build run.
const IS_CHECK_MODE = process.argv.indexOf("--check") !== -1;

let sharp = null;
if (!IS_CHECK_MODE) {
  try {
    sharp = require("sharp");
  } catch (err) {
    console.warn(
      "\n[optimize-images] sharp is not installed -- skipping image optimization.\n" +
        "  Already-committed AVIF/WebP variants still ship; only brand-new photos\n" +
        "  stay full-size. Run `npm install` locally, or make sure the deploy\n" +
        "  installs devDependencies, then re-run to generate the missing ones.\n"
    );
    process.exit(0);
  }
}

// Same degrade-instead-of-dying reasoning as sharp above: prettier is a
// devDependency too, and a host that skips devDependencies must still be
// able to finish a build (with an unformatted manifest, see writeManifest())
// rather than crash.
let prettier;
try {
  prettier = require("prettier");
} catch (err) {
  prettier = null;
}

const ROOT = path.join(__dirname, "..");
const IMG_DIR = path.join(ROOT, "assets", "img");
const MANIFEST_PATH = path.join(ROOT, "assets", "js", "image-manifest.js");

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
   ARE tiny. logo.jpg is the 5.7KB artwork source scripts/make-logo.js reads;
   nothing on the site links to it. logo.png is deliberately NOT here any
   more: the comment that justified skipping it ("already tiny") was false
   for the 201KB file the repo actually shipped. Favicons stay skipped
   because <link rel=icon> and the webmanifest need real PNGs, not AVIF --
   their size problem is fixed by re-encoding in scripts/make-logo.js
   instead. */
const SKIP_EXACT = ["logo.jpg"];

const SOURCE_EXT_RE = /\.(jpe?g|png|webp)$/i;
const NON_WEBP_EXT_RE = /\.(jpe?g|png)$/i;
const GENERATED_WIDTH_TOKEN = "(?:480|800|48|96|144|192)";
const GENERATED_COLLISION_WEBP_RE = new RegExp(
  "^(.+)-(?:jpg|jpeg|png)(?:-" + GENERATED_WIDTH_TOKEN + ")?$",
  "i"
);
const GENERATED_WIDTH_WEBP_RE = new RegExp("^(.+)-" + GENERATED_WIDTH_TOKEN + "$", "i");

function shouldSkip(filename) {
  if (SKIP_EXACT.indexOf(filename) !== -1) return true;
  if (/^favicon/i.test(filename)) return true;
  return false;
}

/**
 * Classifies source raster images in a directory list, distinguishing
 * standalone .webp sources (such as Sveltia's browser-converted HEIC uploads)
 * from generated .webp variants, and computes deterministic variant prefixes.
 *
 * Non-colliding files keep their existing `<base>` prefix (zero cache churn).
 * Cross-extension collisions (e.g. `sample.jpg` + `sample.png`) deterministically
 * receive `<base>-<ext>` (e.g. `sample-jpg`, `sample-png`) so neither overwrites
 * the other. Case-only collisions on the exact same extension (`sample.jpg` +
 * `sample.JPG`) throw because they cannot coexist safely across filesystems.
 *
 * @param {!Array<string>} dirFiles Filenames in the image directory.
 * @return {!Array<{filename: string, base: string, ext: string, variantPrefix: string, colliding: boolean}>}
 */
function resolveSourceImages(dirFiles) {
  const sorted = (dirFiles || []).slice().sort();
  const dirLower = new Set(
    sorted.map(function (f) {
      return f.toLowerCase();
    })
  );

  const nonWebpSources = sorted.filter(function (f) {
    return NON_WEBP_EXT_RE.test(f) && !shouldSkip(f);
  });
  const nonWebpBases = new Set(
    nonWebpSources.map(function (f) {
      return f.replace(NON_WEBP_EXT_RE, "").toLowerCase();
    })
  );

  const webpSources = sorted.filter(function (f) {
    if (!/\.webp$/i.test(f) || shouldSkip(f)) return false;
    const stem = f.replace(/\.webp$/i, "");
    const stemLower = stem.toLowerCase();
    // Full-size generated WebP for an existing .jpg/.jpeg/.png source
    if (nonWebpBases.has(stemLower)) return false;
    // Collision-safe generated WebP (e.g. sample-jpg.webp, sample-png-480.webp)
    const collMatch = GENERATED_COLLISION_WEBP_RE.exec(stem);
    if (collMatch && nonWebpBases.has(collMatch[1].toLowerCase())) return false;
    // Resized width variant of an existing .jpg/.jpeg/.png or standalone .webp source
    const widthMatch = GENERATED_WIDTH_WEBP_RE.exec(stem);
    if (widthMatch) {
      const parentLower = widthMatch[1].toLowerCase();
      if (nonWebpBases.has(parentLower) || dirLower.has(parentLower + ".webp")) {
        return false;
      }
    }
    return true;
  });

  const allSources = nonWebpSources.concat(webpSources).sort();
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

function variantPrefixMatches(entry, expectedPrefix) {
  if (!entry || !entry.variants) return false;
  const avif = entry.variants.avif || [];
  const webp = entry.variants.webp || [];
  const prefixRe = new RegExp(
    "^assets/img/" + expectedPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:-\\d+)?\\."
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
  const extMatch = SOURCE_EXT_RE.exec(filename);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";
  const rawBase = filename.replace(SOURCE_EXT_RE, "");
  const base = options.variantPrefix || (options.includeExt ? rawBase + "-" + ext : rawBase);
  const isWebpSource = ext === "webp";
  const srcPath = path.join(IMG_DIR, filename);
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
        .toFile(path.join(IMG_DIR, webpOut))
    );
    webpVariants.push({ width: w, file: "assets/img/" + webpOut });

    const avifOut = base + "-" + w + ".avif";
    tasks.push(
      sharp(srcPath)
        .resize({ width: w })
        .avif({ quality: AVIF_QUALITY, effort: AVIF_EFFORT })
        .toFile(path.join(IMG_DIR, avifOut))
    );
    avifVariants.push({ width: w, file: "assets/img/" + avifOut });
  }

  // Full-size variants for photos: always included, always the widest --
  // this is what large screens / the srcset's biggest candidate use. Files
  // with an explicit width ladder (WIDTH_OVERRIDES) opt out: their ladder
  // already tops out at the largest size anything on the site paints them.
  if (!WIDTH_OVERRIDES[filename]) {
    if (isWebpSource) {
      // Avoid overwriting a .webp source file in place (Sharp rejects input === output
      // and re-encoding WebP->WebP would degrade quality unnecessarily).
      webpVariants.push({ width: srcWidth, file: "assets/img/" + filename });
    } else {
      const fullWebp = base + ".webp";
      tasks.push(
        sharp(srcPath).webp({ quality: WEBP_QUALITY }).toFile(path.join(IMG_DIR, fullWebp))
      );
      webpVariants.push({ width: srcWidth, file: "assets/img/" + fullWebp });
    }

    const fullAvif = base + ".avif";
    tasks.push(
      sharp(srcPath)
        .avif({ quality: AVIF_QUALITY, effort: AVIF_EFFORT })
        .toFile(path.join(IMG_DIR, fullAvif))
    );
    avifVariants.push({ width: srcWidth, file: "assets/img/" + fullAvif });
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
 * Writes the image manifest file with a descriptive JSDoc header.
 *
 * Formatted with prettier (same config `npm run format` uses) before it
 * touches disk. Netlify's build runs this script directly, with no `npm run
 * format` step after it (see netlify.toml), while a local
 * `npm run build-data` runs build-site-data.js and then `npm run format`.
 * Those two pipelines used to disagree on quoted-vs-unquoted object keys
 * (raw `JSON.stringify` quotes every key; prettier's default `quoteProps:
 * "as-needed"` drops the quotes on the identifier-shaped ones), so the
 * sha256 digest scripts/build-site-data.js's updateServiceWorker() computes
 * over this file -- to name the service-worker cache -- never matched what a
 * real Netlify deploy actually shipped. Formatting here, at the source,
 * makes both pipelines emit the exact same bytes.
 *
 * @param {!Object} manifest The manifest object containing image details and responsive sizes.
 */
async function writeManifest(manifest) {
  const header =
    "/**\n" +
    " * @fileoverview Auto-generated image manifest mapping original product photos\n" +
    " * to responsive AVIF and WebP sizes.\n" +
    " * Do not hand-edit this file.\n" +
    " * @const {!Object}\n" +
    " */\n";
  const body = "window.YL_IMAGES = " + JSON.stringify(manifest, null, 2) + ";\n";
  let output = header + body;
  if (prettier) {
    try {
      const config = (await prettier.resolveConfig(MANIFEST_PATH)) || {};
      output = await prettier.format(output, { ...config, filepath: MANIFEST_PATH });
    } catch (err) {
      console.warn(
        "[optimize-images] prettier formatting failed -- writing an unformatted manifest: " +
          (err && err.message)
      );
    }
  }
  const dir = path.dirname(MANIFEST_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(MANIFEST_PATH, output);
}

function loadExistingManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  try {
    const raw = fs.readFileSync(MANIFEST_PATH, "utf8");
    const match = /window\.YL_IMAGES\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(raw);
    if (!match) return {};
    // Prettier formats generated JS with unquoted identifier keys (e.g. `width: 480`).
    // Quote bare keys safely outside string literals before JSON.parse so no eval() runs.
    const jsonLike = match[1].replace(
      /"(?:\\.|[^"\\])*"|(\b[A-Za-z_$][A-Za-z0-9_$]*)\s*:/g,
      function (tok, bareKey) {
        return bareKey ? '"' + bareKey + '":' : tok;
      }
    );
    const parsed = JSON.parse(jsonLike);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

async function run() {
  if (IS_CHECK_MODE) {
    const report = validateImageDir(IMG_DIR);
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

  if (!fs.existsSync(IMG_DIR)) {
    console.log("Creating missing image directory: " + IMG_DIR);
    fs.mkdirSync(IMG_DIR, { recursive: true });
  }

  const validation = validateImageDir(IMG_DIR);
  let sources = validation.sources;

  if (!sources.length) {
    console.log("No source product photos found in assets/img/ -- nothing to do.");
    return;
  }

  // Optional: `node scripts/optimize-images.js tank-top,unisex-tshirt`
  // restricts this run to just those base filenames (no extension) --
  // encoding AVIF at real quality is slow enough that doing all 40+
  // photos in one process can take longer than is comfortable in a
  // single terminal session, so batching a few at a time is supported.
  // Every run merges into whatever manifest already exists (and writes
  // it after EACH photo, not just at the end) so a batch that gets
  // interrupted partway never loses previously-finished work.
  const force = process.argv.indexOf("--force") !== -1 || process.argv.indexOf("-f") !== -1;
  const args = process.argv.slice(2).filter(function (arg) {
    return !arg.startsWith("-");
  });
  const onlyArg = args.join(",");
  if (onlyArg) {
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

  const manifest = loadExistingManifest();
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
    const fullPath = path.join(IMG_DIR, filename);
    const currentSize = fs.statSync(fullPath).size;
    let entry = manifest["assets/img/" + filename];

    if (
      !force &&
      entry &&
      entry.size === currentSize &&
      entry.variants &&
      variantPrefixMatches(entry, source.variantPrefix)
    ) {
      // Check if all variant files actually exist on disk
      let allExist = true;
      const checkVariant = function (v) {
        if (getSize(path.join(ROOT, v.file)) === 0) allExist = false;
      };
      entry.variants.avif.forEach(checkVariant);
      entry.variants.webp.forEach(checkVariant);

      if (allExist) {
        console.log(filename + " is already optimized. Skipping.");
        beforeSize = entry.size || currentSize;
        beforeTotal += beforeSize;
        avifSizes = entry.variants.avif.map(function (v) {
          return getSize(path.join(ROOT, v.file));
        });
        webpSizes = entry.variants.webp.map(function (v) {
          return getSize(path.join(ROOT, v.file));
        });
        avifSmallestTotal += Math.min.apply(null, avifSizes);
        avifFullTotal += avifSizes[avifSizes.length - 1];
        webpSmallestTotal += Math.min.apply(null, webpSizes);
        continue;
      }
    }

    entry = await optimizeOne(filename, { variantPrefix: source.variantPrefix });
    manifest[entry.key] = entry;
    await writeManifest(manifest); // persist after every photo, not just at the end

    beforeSize = entry.size || currentSize;
    beforeTotal += beforeSize;

    avifSizes = entry.variants.avif.map(function (v) {
      return fs.statSync(path.join(ROOT, v.file)).size;
    });
    webpSizes = entry.variants.webp.map(function (v) {
      return fs.statSync(path.join(ROOT, v.file)).size;
    });
    avifSmallestTotal += Math.min.apply(null, avifSizes);
    avifFullTotal += avifSizes[avifSizes.length - 1];
    webpSmallestTotal += Math.min.apply(null, webpSizes);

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

  await writeManifest(manifest);

  console.log("");
  console.log("wrote assets/js/image-manifest.js (" + sources.length + " photos)");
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
    variantPrefixMatches,
    optimizeOne,
    writeManifest,
    loadExistingManifest,
    run
  };
}

#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Generates dedicated safe-zone maskable PWA icons (192x192 and 512x512).
 *
 * Maskable icons require artwork to sit inside the central 80% safe circle
 * (a 40% diameter radius / ~66-68% inner square) so Android adaptive launchers
 * never clip the Y'allternative Living emblem. Reusing the regular `any` icon
 * as `maskable` crops the outer edges.
 *
 * WHEN IT REGENERATES
 * Only when its INPUTS change: the logo's bytes or the recipe below. Their
 * sha256 is kept in scripts/maskable-icons.stamp.json beside the icons it
 * describes, and a run whose fingerprint matches the stamp touches nothing.
 *
 * It used to regenerate every time and skip the write when the new bytes
 * equalled the old ones. That holds on one machine and nowhere else: the same
 * logo through the same pinned sharp resizes to different PIXELS on Netlify's
 * Linux x64 than on the macOS arm64 the committed icons came from (up to 49
 * levels apart on edge pixels, measured 2026-12-10). Both icons are in
 * sw.js's precache list, whose contents name the cache, so every deploy
 * shipped a CACHE_NAME that `main` did not have and the deploy check in
 * AGENTS.md ("live sw.js CACHE_NAME equals main's") could never pass.
 * Comparing outputs cannot fix that; comparing inputs does.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const LOGO_SRC = path.join(ROOT, "assets/img/logo.png");
const BG_COLOR = { r: 23, g: 19, b: 15, alpha: 1 }; // #17130f (--ink)

const TARGETS = [
  { size: 192, out: path.join(ROOT, "assets/img/favicon-192-maskable.png") },
  { size: 512, out: path.join(ROOT, "assets/img/favicon-512-maskable.png") }
];
const STAMP_PATH = path.join(__dirname, "maskable-icons.stamp.json");
// 66% inner logo guarantees full clearance inside the 80% circular safe zone.
const INNER_RATIO = 0.66;

/* Everything besides the logo that decides what the icons look like. Change
   any of it (a size, the safe-zone ratio, the background) and the fingerprint
   moves with it, so the next run regenerates. */
function recipe(targets) {
  return [
    "maskable-icons/v1",
    "sizes=" + targets.map((t) => t.size).join(","),
    "inner=" + INNER_RATIO,
    "bg=" + [BG_COLOR.r, BG_COLOR.g, BG_COLOR.b, BG_COLOR.alpha].join(",")
  ].join("|");
}

/** sha256 over the recipe and the logo's bytes: the generator's whole input. */
function sourceFingerprint(logoSrc, targets) {
  return crypto
    .createHash("sha256")
    .update(recipe(targets || TARGETS) + "\n")
    .update(fs.readFileSync(logoSrc || LOGO_SRC))
    .digest("hex");
}

/** The fingerprint the icons on disk were made from, or "" when unknown. */
function readStamp(stampPath) {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampPath || STAMP_PATH, "utf8"));
    return stamp && typeof stamp.fingerprint === "string" ? stamp.fingerprint : "";
  } catch {
    return "";
  }
}

function writeStamp(stampPath, fingerprint) {
  const body = {
    note: "Written by scripts/generate-maskable-icons.js: the sha256 of the logo and recipe the committed maskable icons were made from. Commit it with the icons. Do not edit by hand.",
    fingerprint
  };
  fs.writeFileSync(stampPath, JSON.stringify(body, null, 2) + "\n", "utf8");
}

/**
 * @param {{logoSrc?: string, targets?: Array<{size: number, out: string}>,
 *   stampPath?: string, root?: string}=} options Overrides for tests; a real
 *   run takes none.
 */
async function generateMaskableIcons(options) {
  const opts = options || {};
  const logoSrc = opts.logoSrc || LOGO_SRC;
  const targets = opts.targets || TARGETS;
  const stampPath = opts.stampPath || STAMP_PATH;
  const root = opts.root || ROOT;
  if (!fs.existsSync(logoSrc)) {
    throw new Error("generate-maskable-icons: missing source " + logoSrc);
  }
  const fingerprint = sourceFingerprint(logoSrc, targets);
  if (readStamp(stampPath) === fingerprint && targets.every((t) => fs.existsSync(t.out))) {
    // Same logo, same recipe, both icons present: they are already these
    // icons, whatever this machine's encoder would have made of them.
    return targets.map((t) => ({
      path: path.relative(root, t.out),
      bytes: fs.statSync(t.out).size,
      written: false,
      upToDate: true
    }));
  }
  const results = [];
  for (const t of targets) {
    const innerSize = Math.round(t.size * INNER_RATIO);
    const pad = Math.floor((t.size - innerSize) / 2);
    const logoBuf = await sharp(logoSrc)
      .resize(innerSize, innerSize, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9, palette: false })
      .toBuffer();

    const outBuf = await sharp({
      create: {
        width: t.size,
        height: t.size,
        channels: 4,
        background: BG_COLOR
      }
    })
      .composite([{ input: logoBuf, left: pad, top: pad }])
      .png({ compressionLevel: 9, effort: 7 })
      .toBuffer();

    const existed = fs.existsSync(t.out);
    const same = existed && fs.readFileSync(t.out).equals(outBuf);
    if (!same) {
      fs.writeFileSync(t.out, outBuf);
    }
    results.push({ path: path.relative(root, t.out), bytes: outBuf.length, written: !same });
  }
  // After the icons, never before: a run that dies halfway leaves the old
  // stamp, so the next one starts over instead of trusting half a set.
  writeStamp(stampPath, fingerprint);
  return results;
}

module.exports = {
  generateMaskableIcons,
  sourceFingerprint,
  readStamp,
  LOGO_SRC,
  STAMP_PATH,
  TARGETS
};

if (require.main === module) {
  generateMaskableIcons()
    .then((rows) => {
      rows.forEach((r) => {
        console.log(
          `maskable-icon: ${r.path} (${(r.bytes / 1024).toFixed(1)} KB)${r.written ? " [written]" : r.upToDate ? " [up to date: logo and recipe unchanged]" : " [unchanged]"}`
        );
      });
    })
    .catch((err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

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
 * Deterministic output: only overwrites when content actually changes, so
 * verify-build-reproducibility.js stays clean.
 */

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

async function generateMaskableIcons() {
  if (!fs.existsSync(LOGO_SRC)) {
    throw new Error("generate-maskable-icons: missing source " + LOGO_SRC);
  }
  const results = [];
  for (const t of TARGETS) {
    // 66% inner logo guarantees full clearance inside the 80% circular safe zone.
    const innerSize = Math.round(t.size * 0.66);
    const pad = Math.floor((t.size - innerSize) / 2);
    const logoBuf = await sharp(LOGO_SRC)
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
    results.push({ path: path.relative(ROOT, t.out), bytes: outBuf.length, written: !same });
  }
  return results;
}

module.exports = { generateMaskableIcons };

if (require.main === module) {
  generateMaskableIcons()
    .then((rows) => {
      rows.forEach((r) => {
        console.log(
          `maskable-icon: ${r.path} (${(r.bytes / 1024).toFixed(1)} KB)${r.written ? " [written]" : " [unchanged]"}`
        );
      });
    })
    .catch((err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

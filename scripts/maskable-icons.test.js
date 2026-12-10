#!/usr/bin/env node
"use strict";

/**
 * @fileoverview The maskable PWA icons are regenerated when their inputs
 * change and at no other time.
 *
 * Why this matters: both icons are in sw.js's precache list, and the sha256
 * of that list's contents names the service-worker cache. The generator used
 * to re-encode them on every build and skip the write when the bytes matched,
 * which is only true on the machine that made them. Netlify's Linux build
 * produced different pixels from the same logo, so every deploy served a
 * CACHE_NAME that `main` did not have (2026-12-10). See the header of
 * scripts/generate-maskable-icons.js.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const sharp = require("sharp");
const icons = require("./generate-maskable-icons.js");

let passed = 0;
let failed = 0;
function assert(condition, label, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${label}${detail ? "\n      " + detail : ""}`);
  }
}

(async () => {
  console.log("\n1. the committed icons");
  {
    assert(fs.existsSync(icons.LOGO_SRC), "the logo the icons are made from exists");
    const missing = icons.TARGETS.filter((t) => !fs.existsSync(t.out)).map((t) => t.out);
    assert(
      icons.TARGETS.length === 2 && !missing.length,
      "both maskable icons exist",
      missing.join(", ")
    );
    const stamp = icons.readStamp();
    assert(
      /^[0-9a-f]{64}$/.test(stamp),
      "the stamp beside them holds a sha256",
      JSON.stringify(stamp)
    );
    /* The one that catches a real mistake: logo.png replaced (or the recipe
       edited) without `npm run generate-icons`. The committed icons would
       then be the OLD artwork, and the next deploy would quietly regenerate
       them with bytes main never had. */
    assert(
      stamp === icons.sourceFingerprint(),
      "the stamp matches the committed logo and recipe (if not: npm run generate-icons, commit the icons and the stamp)",
      `stamp ${stamp.slice(0, 12)} vs logo+recipe ${icons.sourceFingerprint().slice(0, 12)}`
    );
  }

  console.log("\n2. the rule, in a scratch directory");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-maskable-"));
  try {
    const logoSrc = path.join(dir, "logo.png");
    fs.copyFileSync(icons.LOGO_SRC, logoSrc);
    const targets = [
      { size: 192, out: path.join(dir, "m-192.png") },
      { size: 512, out: path.join(dir, "m-512.png") }
    ];
    const stampPath = path.join(dir, "stamp.json");
    const run = () => icons.generateMaskableIcons({ logoSrc, targets, stampPath, root: dir });

    const first = await run();
    assert(
      first.length === 2 && first.every((r) => r.written),
      "a first run writes both icons",
      JSON.stringify(first)
    );
    assert(
      icons.readStamp(stampPath) === icons.sourceFingerprint(logoSrc, targets),
      "...and stamps them with the logo-and-recipe fingerprint"
    );
    const meta = await sharp(targets[1].out).metadata();
    assert(meta.width === 512 && meta.height === 512, "...at the size asked for");

    /* Another platform's encoding of the same icon: same artwork, other
       bytes. This is what Netlify's build did to the committed files. */
    const foreign = await sharp(targets[0].out).png({ compressionLevel: 0 }).toBuffer();
    assert(
      !foreign.equals(fs.readFileSync(targets[0].out)),
      "(the stand-in really has different bytes)"
    );
    fs.writeFileSync(targets[0].out, foreign);
    const second = await run();
    assert(
      second.every((r) => r.written === false && r.upToDate === true),
      "a run with the same logo and recipe reports both icons up to date",
      JSON.stringify(second)
    );
    assert(
      fs.readFileSync(targets[0].out).equals(foreign),
      "...and leaves an icon alone even where this machine would encode it differently"
    );

    // A missing icon is regenerated whatever the stamp says.
    fs.unlinkSync(targets[1].out);
    const third = await run();
    assert(fs.existsSync(targets[1].out), "a missing icon is made again");
    assert(
      third.some((r) => r.written),
      "...and reported as written",
      JSON.stringify(third)
    );

    // A new logo moves the fingerprint, so both icons follow it.
    const before = fs.readFileSync(targets[0].out);
    fs.writeFileSync(
      logoSrc,
      await sharp(icons.LOGO_SRC).negate({ alpha: false }).png().toBuffer()
    );
    const fourth = await run();
    assert(
      fourth.every((r) => r.written) && !fs.readFileSync(targets[0].out).equals(before),
      "a changed logo regenerates the icons",
      JSON.stringify(fourth)
    );
    assert(
      icons.readStamp(stampPath) === icons.sourceFingerprint(logoSrc, targets),
      "...and moves the stamp with it"
    );

    // An unreadable stamp is "unknown", which regenerates rather than trusts.
    fs.writeFileSync(stampPath, "not json");
    assert(icons.readStamp(stampPath) === "", "a corrupt stamp reads as unknown");
    const fifth = await run();
    assert(
      fifth.every((r) => r.upToDate !== true),
      "...so the icons are regenerated, not trusted",
      JSON.stringify(fifth)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\nmaskable-icons.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

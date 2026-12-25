#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Build-time generator for branded 1200x630 OpenGraph social share cards.
 *
 * Raw square 800x800 product photos crop awkwardly on iMessage, X/Twitter,
 * Facebook, and Discord (`summary_large_image` expects 1200x630 / 1.91:1).
 * This script uses `sharp` (already in devDependencies) to compose clean,
 * deterministic 1200x630 JPEG cards under `assets/img/og/<slug>.jpg` carrying
 * the product or journal hero photo framed beside Y'allternative Living
 * editorial typography, price, and verified star rating.
 */

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "assets/img/og");

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapLines(text, maxChars, maxLines) {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let current = "";
  for (const w of words) {
    const candidate = current ? current + " " + w : w;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\W+$/, "").slice(0, maxChars - 1) + "…";
  }
  return lines;
}

function extractImagePath(item) {
  if (typeof item === "string") return item.trim();
  if (item && typeof item === "object" && typeof item.photo === "string") {
    return item.photo.trim();
  }
  return "";
}

function resolveProductImage(p) {
  const firstGallery = p && Array.isArray(p.images) ? extractImagePath(p.images[0]) : "";
  const primary = p && typeof p.image === "string" ? p.image.trim() : "";
  return firstGallery || primary || "assets/img/og-image.jpg";
}

function resolveRasterPath(imgPath) {
  if (!imgPath || typeof imgPath !== "string") return null;
  const clean = imgPath.replace(/^\/+/, "");
  const full = path.join(ROOT, clean);
  if (fs.existsSync(full)) return full;
  return null;
}

function buildOverlaySvg({ eyebrow, title, subtitle, metaLine }) {
  const titleLines = wrapLines(title, 22, 3);
  const subLines = wrapLines(subtitle, 38, 2);

  const titleSvg = titleLines
    .map(
      (line, i) =>
        `<text x="612" y="${214 + i * 54}" font-family="Georgia, 'Times New Roman', serif" font-size="44" font-weight="700" fill="#f3ead9">${escapeXml(line)}</text>`
    )
    .join("");

  const subStartY = 214 + titleLines.length * 54 + 26;
  const subSvg = subLines
    .map(
      (line, i) =>
        `<text x="612" y="${subStartY + i * 32}" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#cfc0a8">${escapeXml(line)}</text>`
    )
    .join("");

  return Buffer.from(
    `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#17130f"/>
          <stop offset="100%" stop-color="#221b14"/>
        </linearGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#bg)"/>
      <rect x="24" y="24" width="1152" height="582" rx="18" fill="none" stroke="#d69b5c" stroke-opacity="0.45" stroke-width="2"/>
      <rect x="56" y="56" width="518" height="518" rx="14" fill="#0f0c0a" stroke="#d69b5c" stroke-opacity="0.35" stroke-width="2"/>
      <text x="612" y="138" font-family="Helvetica, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="3" fill="#d69b5c">${escapeXml((eyebrow || "HANDMADE APOTHECARY").toUpperCase())}</text>
      ${titleSvg}
      ${subSvg}
      ${
        metaLine
          ? `<text x="612" y="486" font-family="Helvetica, Arial, sans-serif" font-size="24" font-weight="700" fill="#e5b884">${escapeXml(metaLine)}</text>`
          : ""
      }
      <line x1="612" y1="518" x2="1136" y2="518" stroke="#d69b5c" stroke-opacity="0.3" stroke-width="1"/>
      <text x="612" y="556" font-family="Georgia, 'Times New Roman', serif" font-size="22" fill="#f3ead9">Y&#39;allternative Living</text>
      <text x="1136" y="556" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="#cfc0a8">Landrum, SC · yallternativeliving.com</text>
    </svg>`
  );
}

async function composeCard({ slug, imagePath, eyebrow, title, subtitle, metaLine }) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, `${slug}.jpg`);
  const svgBuf = buildOverlaySvg({ eyebrow, title, subtitle, metaLine });

  const composites = [];
  const srcImg = resolveRasterPath(imagePath) || resolveRasterPath("assets/img/og-image.jpg");
  if (srcImg) {
    const thumbBuf = await sharp(srcImg)
      .resize(506, 506, { fit: "cover", position: "centre" })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    composites.push({ input: thumbBuf, left: 62, top: 62 });
  }

  const outBuf = await sharp(svgBuf)
    .composite(composites)
    .jpeg({ quality: 84, mozjpeg: true, progressive: true })
    .toBuffer();

  const same = fs.existsSync(outPath) && fs.readFileSync(outPath).equals(outBuf);
  if (!same) {
    fs.writeFileSync(outPath, outBuf);
  }
  return {
    slug,
    relPath: `assets/img/og/${slug}.jpg`,
    bytes: outBuf.length,
    written: !same
  };
}

function loadProductsFromDisk() {
  const productsDir = path.join(ROOT, "assets/data/products");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
  let products = Array.isArray(base.products) ? base.products.slice() : [];
  if (fs.existsSync(productsDir)) {
    const files = fs
      .readdirSync(productsDir)
      .filter((f) => f.endsWith(".json"))
      .sort();
    if (files.length) {
      products = files.map((f) => JSON.parse(fs.readFileSync(path.join(productsDir, f), "utf8")));
    }
  }
  const catMap = {};
  (base.categories || []).forEach((c) => {
    if (c && c.id) catMap[c.id] = c.label || c.id;
  });
  return { products, catMap };
}

function loadJournalPostsFromDisk() {
  const dir = path.join(ROOT, "assets/data/journal");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      return { slug: f.replace(/\.json$/, ""), ...data };
    });
}

async function generateAllOgCards() {
  const { products, catMap } = loadProductsFromDisk();
  const reviewsDoc = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8")
  );
  const reviewsList = Array.isArray(reviewsDoc) ? reviewsDoc : reviewsDoc.reviews || [];
  const results = [];

  for (const p of products) {
    if (!p || !p.id) continue;
    const prodReviews = reviewsList.filter((r) => r && r.productId === p.id);
    const avg = prodReviews.length
      ? (prodReviews.reduce((s, r) => s + Number(r.rating || 5), 0) / prodReviews.length).toFixed(1)
      : p.rating
        ? Number(p.rating).toFixed(1)
        : null;
    const count = prodReviews.length || Number(p.reviewCount || 0);
    const priceLabel = p.comingSoon
      ? "Coming Soon"
      : p.price != null
        ? `$${Number(p.price).toFixed(2).replace(/\.00$/, "")}`
        : "";
    const metaParts = [];
    if (priceLabel) metaParts.push(priceLabel);
    if (avg && count > 0) metaParts.push(`★ ${avg} (${count} review${count === 1 ? "" : "s"})`);
    if (p.size) metaParts.push(p.size);

    const img = resolveProductImage(p);
    results.push(
      await composeCard({
        slug: p.id,
        imagePath: img,
        eyebrow: catMap[p.category] || "Small-Batch Apothecary",
        title: p.name || p.id,
        subtitle: p.blurb || p.description || "",
        metaLine: metaParts.join("  ·  ")
      })
    );
  }

  const posts = loadJournalPostsFromDisk();
  for (const post of posts) {
    if (!post || !post.slug || post.draft) continue;
    results.push(
      await composeCard({
        slug: `journal-${post.slug}`,
        imagePath: post.image || "assets/img/og-image.jpg",
        eyebrow: "The Apothecary Journal",
        title: post.title || post.slug,
        subtitle: post.excerpt || post.summary || "",
        metaLine: post.readTime ? `${post.readTime} · Small-Batch Notes` : "Small-Batch Notes"
      })
    );
  }

  return results;
}

module.exports = {
  generateAllOgCards,
  composeCard,
  wrapLines,
  extractImagePath,
  resolveProductImage,
  resolveRasterPath
};

if (require.main === module) {
  generateAllOgCards()
    .then((rows) => {
      const written = rows.filter((r) => r.written).length;
      console.log(`og-cards: ${rows.length} cards verified (${written} updated) in assets/img/og/`);
    })
    .catch((err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

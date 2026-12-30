#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Synchronizes all @sveltia/cms version pins, SHA-384 SRI hash,
 * and transitive unpkg.com CSP directives from package.json and the locally
 * installed node_modules/@sveltia/cms/dist/sveltia-cms.js bundle.
 *
 * Updates:
 *   - admin/index.html (Sveltia <script> src + SHA-384 integrity)
 *   - admin/config.yml (line 1 yaml-language-server $schema URL)
 *   - _headers and netlify.toml (via scripts/build-security-headers.js)
 *
 * Usage:
 *   npm run sync-sveltia
 *   node scripts/sync-sveltia.js
 */

const fs = require("fs");
const path = require("path");
const {
  DEFAULT_ROOT,
  SVELTIA_PINS_MANIFEST_REL,
  resolveSveltiaPins,
  writeSveltiaPinsManifest
} = require("./lib/sveltia-pins");
const buildSecurityHeaders = require("./build-security-headers");

/**
 * Updates the Sveltia CMS <script> tag's src and integrity attributes in admin/index.html.
 *
 * @param {string} html
 * @param {ReturnType<typeof resolveSveltiaPins>} pins
 * @returns {string}
 */
function updateAdminIndexHtml(html, pins) {
  const scriptTagRe =
    /(<script\b[^>]*\bsrc=")https:\/\/unpkg\.com\/@sveltia\/cms@[^/"]+\/dist\/sveltia-cms\.js("[^>]*>)/i;
  const tagMatch = scriptTagRe.exec(html);
  if (!tagMatch) {
    throw new Error("Could not locate @sveltia/cms <script> tag in admin/index.html");
  }

  const originalTag = tagMatch[0];
  let updatedTag = originalTag.replace(
    /(\bsrc=")https:\/\/unpkg\.com\/@sveltia\/cms@[^/"]+\/dist\/sveltia-cms\.js(")/i,
    `$1${pins.scriptUrl}$2`
  );

  if (!/\bintegrity="sha384-[^"]+"/i.test(updatedTag)) {
    throw new Error(
      "Could not locate SHA-384 integrity attribute on @sveltia/cms <script> tag in admin/index.html"
    );
  }
  updatedTag = updatedTag.replace(/(\bintegrity=")sha384-[^"]+(")/i, `$1${pins.integrity}$2`);

  return (
    html.slice(0, tagMatch.index) + updatedTag + html.slice(tagMatch.index + originalTag.length)
  );
}

/**
 * Updates the yaml-language-server $schema header on line 1 of admin/config.yml.
 *
 * @param {string} yaml
 * @param {ReturnType<typeof resolveSveltiaPins>} pins
 * @returns {string}
 */
function updateAdminConfigYml(yaml, pins) {
  const schemaRe =
    /^(#\s*yaml-language-server:\s*\$schema=)https:\/\/unpkg\.com\/@sveltia\/cms@[^/\s]+\/schema\/sveltia-cms\.json(\r?\n)/;
  if (!schemaRe.test(yaml)) {
    throw new Error(
      "Could not locate yaml-language-server $schema header on line 1 of admin/config.yml"
    );
  }
  return yaml.replace(schemaRe, `$1${pins.schemaUrl}$2`);
}

/**
 * Synchronizes admin/index.html, admin/config.yml, _headers, and netlify.toml
 * with the @sveltia/cms version pinned in package.json.
 *
 * @param {{ root?: string, runBuildHeaders?: () => void }} [options]
 */
function syncSveltia(options = {}) {
  const root = options.root || DEFAULT_ROOT;
  const runBuildHeaders = options.runBuildHeaders || buildSecurityHeaders.run;
  const pins = resolveSveltiaPins(root);

  const adminIndexPath = path.join(root, "admin", "index.html");
  const adminIndexBefore = fs.readFileSync(adminIndexPath, "utf8");
  const adminIndexAfter = updateAdminIndexHtml(adminIndexBefore, pins);
  if (adminIndexAfter !== adminIndexBefore) {
    fs.writeFileSync(adminIndexPath, adminIndexAfter, "utf8");
    console.log(`updated admin/index.html (@sveltia/cms@${pins.version}, ${pins.integrity})`);
  } else {
    console.log(`admin/index.html already in sync (@sveltia/cms@${pins.version})`);
  }

  const adminConfigPath = path.join(root, "admin", "config.yml");
  const adminConfigBefore = fs.readFileSync(adminConfigPath, "utf8");
  const adminConfigAfter = updateAdminConfigYml(adminConfigBefore, pins);
  if (adminConfigAfter !== adminConfigBefore) {
    fs.writeFileSync(adminConfigPath, adminConfigAfter, "utf8");
    console.log(`updated admin/config.yml ($schema -> @sveltia/cms@${pins.version})`);
  } else {
    console.log(`admin/config.yml already in sync (@sveltia/cms@${pins.version})`);
  }

  const manifestUpdated = writeSveltiaPinsManifest(pins, root);
  if (manifestUpdated) {
    console.log(`updated ${SVELTIA_PINS_MANIFEST_REL} (@sveltia/cms@${pins.version})`);
  } else {
    console.log(`${SVELTIA_PINS_MANIFEST_REL} already in sync (@sveltia/cms@${pins.version})`);
  }

  if (typeof runBuildHeaders === "function") {
    runBuildHeaders();
  }

  return pins;
}

if (require.main === module) {
  syncSveltia();
}

module.exports = {
  updateAdminIndexHtml,
  updateAdminConfigYml,
  syncSveltia
};

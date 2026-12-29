"use strict";

/**
 * @fileoverview Derives @sveltia/cms version, local SHA-384 SRI digest, and all
 * nine transitive unpkg.com CSP package pins from package.json and the locally
 * installed node_modules/@sveltia/cms/dist/sveltia-cms.js bundle.
 *
 * Uses only Node built-ins (fs, path, crypto) with zero network access so
 * build-security-headers, sync-sveltia, qa-check, and tests stay fully offline
 * and deterministic.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEFAULT_ROOT = path.resolve(__dirname, "..", "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Exact ordered list of transitive unpkg.com packages that @sveltia/cms loads
 * dynamically at runtime and that /admin/* CSP allows by exact version prefix.
 */
const TRANSITIVE_UNPKG_PACKAGES = Object.freeze([
  "immutable",
  "@sindresorhus/transliterate",
  "exifr",
  "@discourse/heic",
  "@sveltia/ui",
  "@shikijs/langs",
  "@shikijs/themes",
  "turndown",
  "dayjs"
]);

const DEP_MAP_PACKAGES = new Set([
  "immutable",
  "@sindresorhus/transliterate",
  "exifr",
  "@discourse/heic",
  "@sveltia/ui",
  "turndown",
  "dayjs"
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isExactSemver(ver) {
  return typeof ver === "string" && SEMVER_RE.test(ver);
}

/**
 * Reads the exact pinned @sveltia/cms version from package.json devDependencies.
 *
 * @param {string} [root]
 * @returns {string}
 */
function readPackageSveltiaVersion(root = DEFAULT_ROOT) {
  const pkgPath = path.join(root, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = pkg && pkg.devDependencies && pkg.devDependencies["@sveltia/cms"];
  if (!isExactSemver(version)) {
    throw new Error(
      `Expected exact semver pin for devDependencies["@sveltia/cms"] in package.json, got ${JSON.stringify(version)}`
    );
  }
  return version;
}

/**
 * Reads the installed @sveltia/cms version from node_modules/@sveltia/cms/package.json.
 *
 * @param {string} [root]
 * @returns {string}
 */
function readInstalledSveltiaVersion(root = DEFAULT_ROOT) {
  const installedPkgPath = path.join(root, "node_modules", "@sveltia", "cms", "package.json");
  if (!fs.existsSync(installedPkgPath)) {
    throw new Error(
      `Missing ${installedPkgPath}. Run "npm install" before resolving @sveltia/cms pins.`
    );
  }
  const installedPkg = JSON.parse(fs.readFileSync(installedPkgPath, "utf8"));
  const version = installedPkg && installedPkg.version;
  if (!isExactSemver(version)) {
    throw new Error(
      `Expected exact semver version in node_modules/@sveltia/cms/package.json, got ${JSON.stringify(version)}`
    );
  }
  return version;
}

/**
 * Computes the SHA-384 Subresource Integrity attribute value from a Buffer or UTF-8 string.
 *
 * @param {Buffer|string} bundleContent
 * @returns {string}
 */
function computeSveltiaIntegrity(bundleContent) {
  const hash = crypto.createHash("sha384").update(bundleContent).digest("base64");
  return `sha384-${hash}`;
}

/**
 * Extracts Sveltia's embedded package.json dependencies map from dist/sveltia-cms.js.
 * Sveltia uses this object (e.g. `qPe={"@discourse/heic":`^1.0.0`,...}`) in its
 * runtime `uw(pkg)` helper (`qPe[e]?.replace(/^\D/, "")`) to construct unpkg URLs.
 *
 * @param {string} bundleSource
 * @returns {Record<string, string>}
 */
function extractEmbeddedDependencyMap(bundleSource) {
  const anchor = '"@discourse/heic":';
  let searchFrom = 0;
  while (searchFrom < bundleSource.length) {
    const idx = bundleSource.indexOf(anchor, searchFrom);
    if (idx === -1) break;

    const openBrace = bundleSource.lastIndexOf("{", idx);
    const closeBrace = bundleSource.indexOf("}", idx);
    if (openBrace !== -1 && closeBrace !== -1 && closeBrace - openBrace < 8192) {
      const objLiteral = bundleSource.slice(openBrace + 1, closeBrace);
      const map = {};
      const entryRe =
        /(?:["'`]([^"'`]+)["'`]|([A-Za-z_$][A-Za-z0-9_$-]*))\s*:\s*["'`]([^"'`]+)["'`]/g;
      let match;
      while ((match = entryRe.exec(objLiteral)) !== null) {
        const key = match[1] || match[2];
        const rawRange = match[3];
        const normalized = rawRange.replace(/^\D+/, "");
        map[key] = normalized;
      }
      if (Object.hasOwn(map, "@discourse/heic") && Object.hasOwn(map, "immutable")) {
        return map;
      }
    }
    searchFrom = idx + anchor.length;
  }
  return {};
}

/**
 * Extracts a direct `https://unpkg.com/<pkg>@<ver>/` pin from bundle source, if present.
 *
 * @param {string} bundleSource
 * @param {string} pkgName
 * @returns {string|null}
 */
function extractDirectUnpkgVersion(bundleSource, pkgName) {
  const re = new RegExp(`https:\\/\\/unpkg\\.com\\/${escapeRegExp(pkgName)}@([^/'"\`\\s]+)\\/`);
  const m = re.exec(bundleSource);
  return m ? m[1] : null;
}

/**
 * Extracts `@shikijs/langs` or `@shikijs/themes` version from bundle source.
 * Supports both direct `https://unpkg.com/@shikijs/<subpkg>@<ver>/` URLs and
 * Sveltia's minified template form (`oxe=`https://unpkg.com/@shikijs`, ... `${oxe}/langs@<ver>/`).
 *
 * @param {string} bundleSource
 * @param {"langs"|"themes"} subpkg
 * @returns {string|null}
 */
function extractShikiSubpackageVersion(bundleSource, subpkg) {
  const direct = extractDirectUnpkgVersion(bundleSource, `@shikijs/${subpkg}`);
  if (direct) return direct;

  const baseRe = /([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*["'`]https:\/\/unpkg\.com\/@shikijs["'`]/g;
  let baseMatch;
  while ((baseMatch = baseRe.exec(bundleSource)) !== null) {
    const varName = baseMatch[1];
    const windowSlice = bundleSource.slice(
      baseMatch.index,
      Math.min(bundleSource.length, baseMatch.index + 600)
    );
    const tplRe = new RegExp(`\\$\\{${escapeRegExp(varName)}\\}\\/${subpkg}@([^/'"\`\\s]+)\\/`);
    const tplMatch = tplRe.exec(windowSlice);
    if (tplMatch) return tplMatch[1];
  }
  return null;
}

/**
 * Extracts exact pinned versions for all nine transitive unpkg.com packages from
 * the contents of `node_modules/@sveltia/cms/dist/sveltia-cms.js`.
 * Fails fast if any package is missing, unparseable, or inconsistent.
 *
 * @param {string} bundleSource
 * @returns {Record<string, string>}
 */
function extractTransitiveUnpkgPins(bundleSource) {
  if (typeof bundleSource !== "string" || bundleSource.length === 0) {
    throw new Error("Cannot extract transitive unpkg.com pins from an empty @sveltia/cms bundle.");
  }

  const depMap = extractEmbeddedDependencyMap(bundleSource);
  const pins = {};
  const problems = [];

  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    let version = null;

    if (pkg === "@shikijs/langs") {
      version = extractShikiSubpackageVersion(bundleSource, "langs");
    } else if (pkg === "@shikijs/themes") {
      version = extractShikiSubpackageVersion(bundleSource, "themes");
    } else if (pkg === "@sveltia/ui") {
      const directVer = extractDirectUnpkgVersion(bundleSource, pkg);
      const mapVer = Object.hasOwn(depMap, pkg) ? depMap[pkg] : null;
      if (directVer && mapVer && directVer !== mapVer) {
        problems.push(
          `${pkg} has conflicting versions in sveltia-cms.js (direct unpkg URL: ${directVer}, dependency map: ${mapVer})`
        );
        continue;
      }
      version = directVer || mapVer;
    } else if (DEP_MAP_PACKAGES.has(pkg)) {
      const mapVer = Object.hasOwn(depMap, pkg) ? depMap[pkg] : null;
      const directVer = extractDirectUnpkgVersion(bundleSource, pkg);
      if (mapVer && directVer && mapVer !== directVer) {
        problems.push(
          `${pkg} has conflicting versions in sveltia-cms.js (dependency map: ${mapVer}, direct unpkg URL: ${directVer})`
        );
        continue;
      }
      version = mapVer || directVer;
    }

    if (!version) {
      problems.push(`${pkg} (not found in node_modules/@sveltia/cms/dist/sveltia-cms.js)`);
    } else if (!isExactSemver(version)) {
      problems.push(`${pkg} (unparseable version ${JSON.stringify(version)})`);
    } else {
      pins[pkg] = version;
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Failed to extract transitive unpkg.com pins from @sveltia/cms bundle: ${problems.join("; ")}`
    );
  }

  return pins;
}

/**
 * Resolves @sveltia/cms version, SHA-384 SRI integrity hash, and all nine
 * transitive unpkg.com CSP pins from the local repo checkout and node_modules.
 *
 * @param {string} [root]
 */
function resolveSveltiaPins(root = DEFAULT_ROOT) {
  const pkgVersion = readPackageSveltiaVersion(root);
  const installedVersion = readInstalledSveltiaVersion(root);

  if (pkgVersion !== installedVersion) {
    throw new Error(
      `@sveltia/cms version mismatch: package.json pins ${pkgVersion} but node_modules/@sveltia/cms/package.json has ${installedVersion}. Run "npm install" first.`
    );
  }

  const bundlePath = path.join(root, "node_modules", "@sveltia", "cms", "dist", "sveltia-cms.js");
  if (!fs.existsSync(bundlePath)) {
    throw new Error(`Missing ${bundlePath}. Run "npm install" before resolving @sveltia/cms pins.`);
  }

  const bundleBuffer = fs.readFileSync(bundlePath);
  const bundleSource = bundleBuffer.toString("utf8");
  const integrity = computeSveltiaIntegrity(bundleBuffer);
  const transitivePins = extractTransitiveUnpkgPins(bundleSource);
  const transitiveOrigins = TRANSITIVE_UNPKG_PACKAGES.map(
    (pkg) => `https://unpkg.com/${pkg}@${transitivePins[pkg]}/`
  );

  return {
    version: pkgVersion,
    scriptUrl: `https://unpkg.com/@sveltia/cms@${pkgVersion}/dist/sveltia-cms.js`,
    schemaUrl: `https://unpkg.com/@sveltia/cms@${pkgVersion}/schema/sveltia-cms.json`,
    integrity,
    distOrigin: `https://unpkg.com/@sveltia/cms@${pkgVersion}/dist/`,
    packageOrigin: `https://unpkg.com/@sveltia/cms@${pkgVersion}/`,
    packageJsonUrl: "https://unpkg.com/@sveltia/cms/package.json",
    transitivePins,
    transitiveOrigins
  };
}

/**
 * Extracts the Sveltia CMS <script> tag metadata from admin/index.html.
 *
 * @param {string} adminHtml
 * @returns {{ tag: string, src: string, version: string, integrity: string|null, crossorigin: string|null }|null}
 */
function extractAdminScriptTag(adminHtml) {
  const tagMatch =
    /<script\b[^>]*\bsrc="https:\/\/unpkg\.com\/@sveltia\/cms@([^/"]+)\/dist\/sveltia-cms\.js"[^>]*>/i.exec(
      adminHtml
    );
  if (!tagMatch) return null;
  const tag = tagMatch[0];
  const version = tagMatch[1];
  const srcMatch = /\bsrc="([^"]+)"/i.exec(tag);
  const integrityMatch = /\bintegrity="([^"]+)"/i.exec(tag);
  const crossoriginMatch = /\bcrossorigin="([^"]+)"/i.exec(tag);
  return {
    tag,
    src: srcMatch ? srcMatch[1] : "",
    version,
    integrity: integrityMatch ? integrityMatch[1] : null,
    crossorigin: crossoriginMatch ? crossoriginMatch[1] : null
  };
}

/**
 * Extracts the pinned @sveltia/cms version from admin/config.yml's $schema header.
 *
 * @param {string} configYml
 * @returns {string|null}
 */
function extractAdminConfigSchemaVersion(configYml) {
  const m =
    /^#\s*yaml-language-server:\s*\$schema=https:\/\/unpkg\.com\/@sveltia\/cms@([^/\s]+)\/schema\/sveltia-cms\.json\s*$/m.exec(
      configYml
    );
  return m ? m[1] : null;
}

/**
 * Parses a CSP string into a map of directive -> array of source tokens.
 *
 * @param {string} csp
 * @returns {Record<string, string[]>}
 */
function parseCspDirectives(csp) {
  const directives = {};
  if (typeof csp !== "string") return directives;
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    directives[tokens[0]] = tokens.slice(1);
  }
  return directives;
}

/**
 * Verifies that a /admin/* CSP string (from _headers or netlify.toml) contains
 * exact versioned @sveltia/cms and all nine transitive unpkg.com package pins
 * in both script-src and connect-src, with no wildcard unpkg.com origin.
 *
 * @param {string} csp
 * @param {ReturnType<typeof resolveSveltiaPins>} pins
 * @param {string} sourceLabel
 * @returns {{ ok: boolean, errors: string[] }}
 */
function verifyAdminCspPins(csp, pins, sourceLabel) {
  const errors = [];
  const directives = parseCspDirectives(csp);
  const scriptSrc = directives["script-src"] || [];
  const connectSrc = directives["connect-src"] || [];

  for (const [dirName, tokens] of [
    ["script-src", scriptSrc],
    ["connect-src", connectSrc]
  ]) {
    if (tokens.includes("https://unpkg.com") || tokens.includes("https://unpkg.com/")) {
      errors.push(
        `${sourceLabel} /admin/* ${dirName} must not allow wildcard https://unpkg.com/ origin`
      );
    }
  }

  if (!scriptSrc.includes(pins.distOrigin)) {
    const found = scriptSrc.find((t) => t.startsWith("https://unpkg.com/@sveltia/cms@"));
    errors.push(
      `${sourceLabel} /admin/* script-src @sveltia/cms pin drift: expected ${pins.distOrigin}, found ${found || "none"}`
    );
  }

  if (!connectSrc.includes(pins.packageOrigin)) {
    const found = connectSrc.find((t) => t.startsWith("https://unpkg.com/@sveltia/cms@"));
    errors.push(
      `${sourceLabel} /admin/* connect-src @sveltia/cms pin drift: expected ${pins.packageOrigin}, found ${found || "none"}`
    );
  }

  if (!connectSrc.includes(pins.packageJsonUrl)) {
    errors.push(`${sourceLabel} /admin/* connect-src is missing ${pins.packageJsonUrl}`);
  }

  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    const expectedOrigin = `https://unpkg.com/${pkg}@${pins.transitivePins[pkg]}/`;
    const prefix = `https://unpkg.com/${pkg}@`;

    for (const [dirName, tokens] of [
      ["script-src", scriptSrc],
      ["connect-src", connectSrc]
    ]) {
      const matching = tokens.filter((t) => t.startsWith(prefix));
      if (!tokens.includes(expectedOrigin)) {
        errors.push(
          `${sourceLabel} /admin/* ${dirName} transitive pin drift for ${pkg}: expected ${expectedOrigin}, found ${matching.join(", ") || "none"}`
        );
      } else if (matching.length > 1) {
        errors.push(
          `${sourceLabel} /admin/* ${dirName} has duplicate/drifted pins for ${pkg}: ${matching.join(", ")}`
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

const SVELTIA_PINS_MANIFEST_REL = path.join("scripts", "lib", "sveltia-pins.json");

/**
 * Serializes resolved Sveltia pins into the committed manifest format read by
 * scripts/build-security-headers.js during Netlify deploys (where
 * NPM_FLAGS="--omit=dev" omits node_modules/@sveltia/cms).
 *
 * @param {ReturnType<typeof resolveSveltiaPins>} pins
 * @returns {string}
 */
function formatSveltiaPinsManifest(pins) {
  const orderedTransitive = {};
  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    orderedTransitive[pkg] = pins.transitivePins[pkg];
  }
  const payload = {
    version: pins.version,
    integrity: pins.integrity,
    transitivePins: orderedTransitive
  };
  return JSON.stringify(payload, null, 2) + "\n";
}

/**
 * Hydrates a full Sveltia pins object from the committed manifest JSON
 * (scripts/lib/sveltia-pins.json) without touching node_modules/.
 * Safe to call under Netlify's `NPM_FLAGS="--omit=dev"`.
 *
 * @param {string} [root]
 */
function readSveltiaPinsManifest(root = DEFAULT_ROOT) {
  const pkgVersion = readPackageSveltiaVersion(root);
  const manifestPath = path.join(root, SVELTIA_PINS_MANIFEST_REL);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Missing ${manifestPath}. Run "npm run sync-sveltia" to generate the committed Sveltia pin manifest.`
    );
  }
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid JSON object in ${manifestPath}. Run "npm run sync-sveltia".`);
  }
  if (raw.version !== pkgVersion) {
    throw new Error(
      `Stale ${SVELTIA_PINS_MANIFEST_REL}: manifest pins ${raw.version} but package.json pins ${pkgVersion}. Run "npm run sync-sveltia".`
    );
  }
  if (typeof raw.integrity !== "string" || !/^sha384-[A-Za-z0-9+/=]+$/.test(raw.integrity)) {
    throw new Error(`Invalid SHA-384 integrity in ${manifestPath}. Run "npm run sync-sveltia".`);
  }
  const transitivePins = {};
  for (const pkg of TRANSITIVE_UNPKG_PACKAGES) {
    const ver = raw.transitivePins && raw.transitivePins[pkg];
    if (typeof ver !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(ver)) {
      throw new Error(
        `Missing or invalid transitive pin for "${pkg}" in ${manifestPath}. Run "npm run sync-sveltia".`
      );
    }
    transitivePins[pkg] = ver;
  }
  const transitiveOrigins = TRANSITIVE_UNPKG_PACKAGES.map(
    (pkg) => `https://unpkg.com/${pkg}@${transitivePins[pkg]}/`
  );
  return {
    version: raw.version,
    scriptUrl: `https://unpkg.com/@sveltia/cms@${raw.version}/dist/sveltia-cms.js`,
    schemaUrl: `https://unpkg.com/@sveltia/cms@${raw.version}/schema/sveltia-cms.json`,
    integrity: raw.integrity,
    distOrigin: `https://unpkg.com/@sveltia/cms@${raw.version}/dist/`,
    packageOrigin: `https://unpkg.com/@sveltia/cms@${raw.version}/`,
    packageJsonUrl: "https://unpkg.com/@sveltia/cms/package.json",
    transitivePins,
    transitiveOrigins
  };
}

/**
 * Writes scripts/lib/sveltia-pins.json if changed; returns whether it changed.
 *
 * @param {ReturnType<typeof resolveSveltiaPins>} pins
 * @param {string} [root]
 * @returns {boolean}
 */
function writeSveltiaPinsManifest(pins, root = DEFAULT_ROOT) {
  const manifestPath = path.join(root, SVELTIA_PINS_MANIFEST_REL);
  const next = formatSveltiaPinsManifest(pins);
  const prev = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : null;
  if (prev === next) return false;
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, next, "utf8");
  return true;
}

module.exports = {
  DEFAULT_ROOT,
  SVELTIA_PINS_MANIFEST_REL,
  TRANSITIVE_UNPKG_PACKAGES,
  readPackageSveltiaVersion,
  readInstalledSveltiaVersion,
  computeSveltiaIntegrity,
  extractEmbeddedDependencyMap,
  extractTransitiveUnpkgPins,
  resolveSveltiaPins,
  formatSveltiaPinsManifest,
  readSveltiaPinsManifest,
  writeSveltiaPinsManifest,
  extractAdminScriptTag,
  extractAdminConfigSchemaVersion,
  parseCspDirectives,
  verifyAdminCspPins
};

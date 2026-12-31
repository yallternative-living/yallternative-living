"use strict";

/**
 * @fileoverview Pure-Node repository hygiene checks shared by scripts/qa-check.js
 * (both full runs and `--hygiene-only` CI runs).
 *
 * Uses only Node built-in modules and the `git` CLI so CI can execute
 * `node scripts/qa-check.js --hygiene-only` without `npm ci` or third-party
 * dependencies.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { stripJsComments } = require("./doc-parity.js");

const RIVAL_LOCKFILES = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"];

const FORBIDDEN_TRACKED_PATTERNS = [
  {
    name: ".wrangler/",
    re: /(?:^|\/)\.wrangler(?:\/|$)/,
    remediation: "remove from git index (`git rm --cached`) and keep `.wrangler/` in .gitignore"
  },
  {
    name: "*.tmp",
    re: /\.tmp$/i,
    remediation: "remove temporary file from git index (`git rm --cached`)"
  },
  {
    name: "*.log",
    re: /\.log$/i,
    remediation: "remove log file from git index (`git rm --cached`)"
  },
  {
    name: ".DS_Store",
    re: /(?:^|\/)\.DS_Store$/,
    remediation: "remove macOS Finder metadata from git index (`git rm --cached`)"
  }
];

const IMAGE_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".avif",
  ".gif",
  ".ico",
  ".svg"
]);

const DEFAULT_MAX_BLOB_BYTES = 512 * 1024; // 512 KiB
const DEFAULT_ALLOWLIST_MAX_BYTES = 1024 * 1024; // 1 MiB ceiling for allowlisted source files

const DEFAULT_BLOB_SIZE_ALLOWLIST = new Set(["assets/js/main.js", "scripts/build-site-data.js"]);

const CORE_DOCS = [
  "docs/DEVELOPMENT.md",
  "docs/EDITING-GUIDE.md",
  "docs/SELF-HOSTING-FONTS.md",
  "docs/STRIPE-MIGRATION.md"
];

/**
 * Lists all git-tracked file paths (POSIX `/`-separated) in `root`.
 * Uses `git ls-files -z` so spaces and special characters are handled safely
 * and staged-but-uncommitted additions are caught before commit.
 *
 * @param {string} root
 * @returns {string[]}
 */
function listTrackedFiles(root) {
  const raw = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });
  return raw
    .split("\0")
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, "/"));
}

/**
 * Checks rival lockfiles (including `bun.lock`) and package.json/package-lock.json parity.
 */
function runLockfileHygiene(root, { ok, fail }) {
  try {
    const rivalLockfiles = RIVAL_LOCKFILES.filter((f) => fs.existsSync(path.join(root, f)));
    const lockPath = path.join(root, "package-lock.json");
    if (!fs.existsSync(lockPath)) {
      fail(
        "package-lock.json exists",
        "npm is this project's package manager (see .github/workflows)"
      );
      return;
    }

    if (rivalLockfiles.length) {
      fail(
        "package-lock.json is the only lockfile",
        "also found " +
          rivalLockfiles.join(", ") +
          " -- a deploy host will install from that one instead"
      );
    } else {
      ok("package-lock.json is the only lockfile");
    }

    const pkgPath = path.join(root, "package.json");
    if (!fs.existsSync(pkgPath)) {
      fail("package.json exists", "missing package.json");
      return;
    }

    const pkgJson = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const lockJson = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const declared = Object.assign({}, pkgJson.dependencies, pkgJson.devDependencies);
    // The lockfile mirrors package.json's own dependency block under the ""
    // (root) importer. Comparing the two catches a hand-edited package.json
    // that nobody re-ran `npm install` after.
    const lockRoot = (lockJson.packages && lockJson.packages[""]) || {};
    const lockDeclared = Object.assign({}, lockRoot.dependencies, lockRoot.devDependencies);
    const drift = [];
    Object.keys(declared).forEach((name) => {
      if (lockDeclared[name] !== declared[name]) {
        drift.push(
          name +
            " (package.json " +
            declared[name] +
            ", lock " +
            (lockDeclared[name] || "absent") +
            ")"
        );
      }
    });
    Object.keys(lockDeclared).forEach((name) => {
      if (!(name in declared)) drift.push(name + " (in lock, removed from package.json)");
    });
    if (drift.length) {
      fail("package-lock.json matches package.json", drift.join("; ") + " -- run `npm install`");
    } else {
      ok("package-lock.json matches package.json's declared dependencies");
    }
  } catch (e) {
    fail("lockfile hygiene", e.message);
  }
}

/**
 * Scans git-tracked paths and fails on forbidden patterns (.wrangler/, *.tmp, *.log, .DS_Store).
 */
function runTrackedArtifactHygiene(root, { ok, fail, trackedFiles } = {}) {
  try {
    const tracked = Array.isArray(trackedFiles) ? trackedFiles : listTrackedFiles(root);
    if (!tracked.length) {
      fail("tracked-artifact scan", "git ls-files returned 0 tracked files -- nothing to check");
      return;
    }

    const violations = [];
    tracked.forEach((rel) => {
      for (let i = 0; i < FORBIDDEN_TRACKED_PATTERNS.length; i++) {
        const rule = FORBIDDEN_TRACKED_PATTERNS[i];
        if (rule.re.test(rel)) {
          violations.push({ rel, rule });
          break;
        }
      }
    });

    if (violations.length) {
      violations.forEach(({ rel, rule }) => {
        fail(
          "forbidden tracked artifact: " + rel,
          "matched " + rule.name + " -- " + rule.remediation
        );
      });
    } else {
      ok(
        "tracked-artifact hygiene: 0 forbidden paths across " +
          tracked.length +
          " git-tracked files"
      );
    }
  } catch (e) {
    fail("tracked-artifact hygiene", e.message);
  }
}

/**
 * Enforces a configurable byte cap on tracked non-image blobs.
 */
function runGitBlobSizeGate(
  root,
  { ok, fail, maxBlobBytes, allowlist, allowlistMaxBytes, trackedFiles } = {}
) {
  try {
    const cap =
      typeof maxBlobBytes === "number" && Number.isFinite(maxBlobBytes) && maxBlobBytes > 0
        ? maxBlobBytes
        : DEFAULT_MAX_BLOB_BYTES;
    const allow = allowlist instanceof Set ? allowlist : DEFAULT_BLOB_SIZE_ALLOWLIST;
    const allowCap =
      typeof allowlistMaxBytes === "number" &&
      Number.isFinite(allowlistMaxBytes) &&
      allowlistMaxBytes > 0
        ? allowlistMaxBytes
        : Math.max(cap, DEFAULT_ALLOWLIST_MAX_BYTES);

    const tracked = Array.isArray(trackedFiles) ? trackedFiles : listTrackedFiles(root);
    if (!tracked.length) {
      fail("git blob-size gate", "git ls-files returned 0 tracked files -- nothing to check");
      return;
    }

    let checkedCount = 0;
    const oversized = [];

    tracked.forEach((rel) => {
      const ext = path.extname(rel).toLowerCase();
      if (IMAGE_EXTENSIONS.has(ext)) return;

      const abs = path.join(root, rel);
      let size;
      if (fs.existsSync(abs)) {
        const stat = fs.lstatSync(abs);
        if (!stat.isFile()) return;
        size = stat.size;
      } else {
        // File tracked in index but removed from working tree; read staged blob size.
        try {
          const out = execFileSync("git", ["cat-file", "-s", ":" + rel], {
            cwd: root,
            encoding: "utf8"
          }).trim();
          size = Number(out);
        } catch {
          return;
        }
      }

      checkedCount++;
      const limit = allow.has(rel) ? allowCap : cap;
      if (size > limit) {
        oversized.push({ rel, size, limit });
      }
    });

    if (!checkedCount) {
      fail("git blob-size gate", "0 non-image tracked files checked");
      return;
    }

    if (oversized.length) {
      oversized.forEach(({ rel, size, limit }) => {
        fail(
          "oversized tracked blob: " + rel,
          size +
            " bytes exceeds " +
            limit +
            " byte cap -- split, compress, or remove from git history"
        );
      });
    } else {
      ok(
        "git blob-size gate: all " +
          checkedCount +
          " tracked non-image blobs are within the " +
          cap +
          " byte cap"
      );
    }
  } catch (e) {
    fail("git blob-size gate", e.message);
  }
}

/**
 * Strips fenced code blocks (``` or ~~~) from Markdown text while keeping line
 * structure predictable.
 */
function stripFencedCodeBlocks(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!inFence) {
      if (fenceMatch) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        continue;
      }
      out.push(line);
    } else {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        /^\s*(?:`{3,}|~{3,})\s*$/.test(line)
      ) {
        inFence = false;
      }
    }
  }
  return out.join("\n");
}

/**
 * GitHub-compatible heading slugifier.
 * Keeps consecutive spaces as consecutive hyphens (e.g. "SEO & AI" -> "seo--ai").
 */
function slugifyHeading(rawHeading) {
  return rawHeading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");
}

/**
 * Extracts all valid anchor IDs from a Markdown file (ATX headings + explicit HTML id/name).
 *
 * @param {string} absPath
 * @returns {Set<string>}
 */
function extractMarkdownAnchors(absPath) {
  const raw = fs.readFileSync(absPath, "utf8");
  const stripped = stripFencedCodeBlocks(raw);
  const anchors = new Set();
  const counts = Object.create(null);

  stripped.split(/\r?\n/).forEach((line) => {
    const headingMatch = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch) {
      const base = slugifyHeading(headingMatch[1]);
      if (base) {
        const seen = counts[base] || 0;
        counts[base] = seen + 1;
        anchors.add(seen === 0 ? base : base + "-" + seen);
      }
    }
  });

  // Also recognize explicit HTML anchors like <a id="..."> or <a name="...">
  const htmlAnchorRe = /\b(?:id|name)\s*=\s*["']([^"']+)["']/gi;
  let hm;
  while ((hm = htmlAnchorRe.exec(stripped))) {
    anchors.add(hm[1].trim().toLowerCase());
  }

  return anchors;
}

/**
 * Validates all active tracked Markdown documentation files:
 *   - non-empty (> 100 chars) with an H1 heading
 *   - all relative file paths and `#anchor` links resolve cleanly
 */
function runMarkdownDocIntegrity(root, { ok, fail, requireCoreDocs = false, trackedFiles } = {}) {
  try {
    const tracked = Array.isArray(trackedFiles) ? trackedFiles : listTrackedFiles(root);
    let journalEnabled = true;
    try {
      const contentPath = path.join(root, "assets/data/content.json");
      if (fs.existsSync(contentPath)) {
        const contentJson = JSON.parse(fs.readFileSync(contentPath, "utf8"));
        journalEnabled = !!(contentJson && contentJson.site && contentJson.site.enableJournal);
      }
    } catch (_err) {
      journalEnabled = true;
    }
    const activeDocs = tracked.filter((rel) => {
      if (!/\.md$/i.test(rel)) return false;
      // Exclude vendored Claude skill bundles under .claude/
      if (rel.startsWith(".claude/")) return false;
      // Generated journal/*.md twins are pruned by build-site-data.js while site.enableJournal is off.
      if (!journalEnabled && rel.startsWith("journal/") && !fs.existsSync(path.join(root, rel))) {
        return false;
      }
      return true;
    });

    if (!activeDocs.length) {
      fail("active Markdown docs", "no tracked *.md files found -- nothing to check");
      return;
    }

    if (requireCoreDocs) {
      CORE_DOCS.forEach((coreDoc) => {
        if (!fs.existsSync(path.join(root, coreDoc))) {
          fail(coreDoc, "missing core documentation file");
        }
      });
    }

    const anchorCache = new Map();
    function getAnchors(absPath) {
      if (!anchorCache.has(absPath)) {
        anchorCache.set(absPath, extractMarkdownAnchors(absPath));
      }
      return anchorCache.get(absPath);
    }

    const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;
    let checkedLinks = 0;
    let docFailures = 0;
    let linkFailures = 0;

    activeDocs.forEach((rel) => {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) {
        docFailures++;
        fail(rel, "missing file on disk");
        return;
      }
      const text = fs.readFileSync(full, "utf8");
      if (!(text.trim().length > 100 && /^#\s+/m.test(text))) {
        docFailures++;
        fail(rel, "file empty (<= 100 chars) or missing top-level H1 header");
      }

      // Strip fenced code blocks and inline code spans before scanning links
      const withoutCode = stripFencedCodeBlocks(text).replace(/`[^`\n]*`/g, "");
      let match;
      linkRe.lastIndex = 0;
      while ((match = linkRe.exec(withoutCode))) {
        let rawTarget = match[1].trim();
        if (!rawTarget) continue;
        // Skip external URLs and non-file schemes
        if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(rawTarget)) continue;

        // Strip optional link title (e.g. `./foo.md "Title"`) and angle brackets
        if (rawTarget.startsWith("<")) {
          const endAngle = rawTarget.indexOf(">");
          rawTarget = endAngle !== -1 ? rawTarget.slice(1, endAngle) : rawTarget.slice(1);
        } else {
          rawTarget = rawTarget.split(/\s+/)[0];
        }
        if (!rawTarget) continue;

        const hashIdx = rawTarget.indexOf("#");
        const rawFilePart = hashIdx === -1 ? rawTarget : rawTarget.slice(0, hashIdx);
        const rawAnchor = hashIdx === -1 ? "" : rawTarget.slice(hashIdx + 1);
        const cleanFilePart = rawFilePart.split("?")[0];

        let decodedFilePart = cleanFilePart;
        try {
          decodedFilePart = decodeURIComponent(cleanFilePart);
        } catch {
          // Keep raw if malformed percent-encoding
        }

        let resolved;
        if (!decodedFilePart) {
          resolved = full;
        } else if (decodedFilePart.startsWith("/")) {
          resolved = path.resolve(root, decodedFilePart.slice(1));
        } else {
          resolved = path.resolve(path.dirname(full), decodedFilePart);
        }

        checkedLinks++;
        if (!fs.existsSync(resolved)) {
          linkFailures++;
          fail(
            rel + ": broken relative link",
            rawTarget + " (resolved to missing " + path.relative(root, resolved) + ")"
          );
          continue;
        }

        if (rawAnchor && /\.md$/i.test(resolved) && fs.statSync(resolved).isFile()) {
          let decodedAnchor = rawAnchor;
          try {
            decodedAnchor = decodeURIComponent(rawAnchor);
          } catch {
            // Keep raw
          }
          const anchors = getAnchors(resolved);
          if (!anchors.has(decodedAnchor.toLowerCase())) {
            linkFailures++;
            fail(
              rel + ": broken heading anchor",
              rawTarget +
                " (no matching heading #" +
                decodedAnchor +
                " in " +
                path.relative(root, resolved) +
                ")"
            );
          }
        }
      }
    });

    if (docFailures === 0) {
      ok("all " + activeDocs.length + " active Markdown docs are non-empty with H1 headings");
    }
    if (linkFailures === 0) {
      ok(
        "all " +
          checkedLinks +
          " relative Markdown link(s) and heading anchor(s) across " +
          activeDocs.length +
          " active docs resolve cleanly"
      );
    }
  } catch (e) {
    fail("Markdown documentation integrity", e.message);
  }
}

/**
 * Explicit allowlist for Worker `env.VAR_NAME` reads that are internal test
 * helpers or deprecated aliases intentionally omitted from operator docs.
 * Keep empty unless a key genuinely must not appear in `workers/README.md`.
 */
const DEFAULT_WORKER_ENV_ALLOWLIST = new Set();

/**
 * Recursively lists `.js` files under `dir` (POSIX relative paths from `root`).
 *
 * @param {string} root
 * @param {string} relDir
 * @returns {string[]}
 */
function listWorkerJsFiles(root, relDir) {
  const absDir = path.join(root, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out = [];
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const rel = relDir + "/" + entry.name;
    if (entry.isDirectory()) {
      out.push(...listWorkerJsFiles(root, rel));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Scans `workers/checkout.js`, `workers/routes/`, and `workers/state/` for
 * uppercase `env.VAR_NAME` (and `env?.VAR_NAME`, plus local `const alias = env`
 * aliases such as `const e = env || {}`) property reads.
 *
 * @param {string} root
 * @returns {{ files: string[], keys: Map<string, string[]> }}
 */
function collectWorkerEnvReads(root) {
  const files = [];
  if (fs.existsSync(path.join(root, "workers/checkout.js"))) {
    files.push("workers/checkout.js");
  }
  if (fs.existsSync(path.join(root, "workers/cron.js"))) {
    files.push("workers/cron.js");
  }
  files.push(...listWorkerJsFiles(root, "workers/routes"));
  files.push(...listWorkerJsFiles(root, "workers/state"));

  const keys = new Map();
  const aliasDeclRe = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*env\b/g;

  for (let i = 0; i < files.length; i++) {
    const rel = files[i];
    const raw = fs.readFileSync(path.join(root, rel), "utf8");
    const code = stripJsComments(raw);

    const envNames = new Set(["env"]);
    let aliasMatch;
    aliasDeclRe.lastIndex = 0;
    while ((aliasMatch = aliasDeclRe.exec(code))) {
      envNames.add(aliasMatch[1]);
    }

    const propRe = new RegExp(
      "\\b(?:" + Array.from(envNames).join("|") + ")\\s*(?:\\?\\.)?\\.\\s*([A-Z][A-Z0-9_]{2,})\\b",
      "g"
    );

    const lines = code.split(/\r?\n/);
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      let m;
      propRe.lastIndex = 0;
      while ((m = propRe.exec(line))) {
        const key = m[1];
        if (!keys.has(key)) keys.set(key, []);
        keys.get(key).push(rel + ":" + (lineIdx + 1));
      }
    }
  }

  return { files, keys };
}

/**
 * Verifies that every active `env.VAR_NAME` read across `workers/checkout.js`,
 * `workers/routes/`, and `workers/state/` is documented in `workers/README.md`
 * (unless explicitly listed in `allowlist`).
 */
function runWorkerConfigHygiene(root, { ok, fail, allowlist, requireWorkerFiles = false } = {}) {
  try {
    const { files, keys } = collectWorkerEnvReads(root);
    if (!files.length) {
      if (requireWorkerFiles) {
        fail(
          "Worker config hygiene",
          "no Worker JS files found under workers/checkout.js, workers/routes/, or workers/state/"
        );
      } else {
        ok("Worker config hygiene: no Worker files in fixture (skipped)");
      }
      return;
    }

    const readmePath = path.join(root, "workers/README.md");
    if (!fs.existsSync(readmePath)) {
      fail("workers/README.md exists", "missing workers/README.md to document Worker env keys");
      return;
    }

    const readme = fs.readFileSync(readmePath, "utf8");
    const allow = allowlist instanceof Set ? allowlist : DEFAULT_WORKER_ENV_ALLOWLIST;
    const missing = [];
    const sortedKeys = Array.from(keys.keys()).sort();

    for (let i = 0; i < sortedKeys.length; i++) {
      const key = sortedKeys[i];
      if (allow.has(key)) continue;
      const keyRe = new RegExp("\\b" + key + "\\b");
      if (!keyRe.test(readme)) {
        missing.push({ key, locs: keys.get(key) });
      }
    }

    if (missing.length) {
      missing.forEach(({ key, locs }) => {
        fail(
          "undocumented Worker env key: " + key,
          "read in " + locs.slice(0, 3).join(", ") + " -- document it in workers/README.md"
        );
      });
    } else {
      ok(
        "Worker config hygiene: all " +
          sortedKeys.length +
          " active env keys across " +
          files.length +
          " Worker files are documented in workers/README.md"
      );
    }
  } catch (e) {
    fail("Worker config hygiene", e.message);
  }
}

/**
 * Strips an inline YAML `# ...` comment outside single/double quotes and trims
 * surrounding whitespace and matching quotes from a scalar value.
 *
 * @param {string} raw
 * @returns {string}
 */
function parseYamlScalar(raw) {
  let quote = "";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        out += raw[++i];
      } else if (ch === quote) {
        quote = "";
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
      break;
    }
    out += ch;
  }
  return out.trim();
}

/**
 * Extracts `actions/setup-node` step descriptors from a GitHub Actions workflow
 * file using pure-Node line/indentation parsing (zero external YAML deps).
 *
 * @param {string} content
 * @returns {Array<{ line: number, hasNodeVersion: boolean, nodeVersionFile: string | null }>}
 */
function findSetupNodeSteps(content) {
  const lines = content.split(/\r?\n/);
  const results = [];

  let inSteps = false;
  let stepsIndent = -1;
  let stepItemIndent = -1;
  let currentStep = null;
  let inWith = false;
  let withIndent = -1;
  let blockScalarIndent = -1;

  function flushStep() {
    if (currentStep && currentStep.isSetupNode) {
      results.push({
        line: currentStep.line,
        hasNodeVersion: currentStep.hasNodeVersion,
        nodeVersionFile: currentStep.nodeVersionFile
      });
    }
    currentStep = null;
    inWith = false;
    withIndent = -1;
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;

    const indent = /^(\s*)/.exec(line)[1].length;
    const trimmed = line.trim();

    if (blockScalarIndent !== -1) {
      if (indent > blockScalarIndent) continue;
      blockScalarIndent = -1;
    }

    if (inSteps) {
      const isStepStartAtStepsIndent = indent === stepsIndent && /^-\s+/.test(trimmed);
      if (indent < stepsIndent || (indent === stepsIndent && !isStepStartAtStepsIndent)) {
        flushStep();
        inSteps = false;
        stepsIndent = -1;
        stepItemIndent = -1;
      }
    }

    if (!inSteps) {
      if (/^steps:\s*(?:#.*)?$/.test(trimmed)) {
        inSteps = true;
        stepsIndent = indent;
        stepItemIndent = -1;
      }
      continue;
    }

    if (/^-\s+/.test(trimmed) && (stepItemIndent === -1 || indent === stepItemIndent)) {
      flushStep();
      stepItemIndent = indent;
      currentStep = {
        line: idx + 1,
        isSetupNode: false,
        hasNodeVersion: false,
        nodeVersionFile: null
      };
      const rest = trimmed.replace(/^-\s+/, "");
      const restIndent = indent + (trimmed.length - rest.length);
      const usesMatch = /^uses:\s*(.+)$/.exec(rest);
      if (usesMatch) {
        const target = parseYamlScalar(usesMatch[1]);
        if (/^actions\/setup-node(?:@|$)/.test(target)) {
          currentStep.isSetupNode = true;
        }
      } else if (/^with:\s*(?:#.*)?$/.test(rest)) {
        inWith = true;
        withIndent = restIndent;
      } else if (/^[A-Za-z0-9_-]+:\s*[|>][+-]?\d*\s*(?:#.*)?$/.test(rest)) {
        blockScalarIndent = restIndent;
      }
      continue;
    }

    if (!currentStep) continue;

    if (inWith) {
      if (indent <= withIndent) {
        inWith = false;
        withIndent = -1;
      } else {
        if (/^node-version:\s*/.test(trimmed)) {
          currentStep.hasNodeVersion = true;
        }
        const nvfMatch = /^node-version-file:\s*(.*)$/.exec(trimmed);
        if (nvfMatch) {
          currentStep.nodeVersionFile = parseYamlScalar(nvfMatch[1]);
        }
        if (/^[A-Za-z0-9_-]+:\s*[|>][+-]?\d*\s*(?:#.*)?$/.test(trimmed)) {
          blockScalarIndent = indent;
        }
        continue;
      }
    }

    const usesMatch = /^uses:\s*(.+)$/.exec(trimmed);
    if (usesMatch) {
      const target = parseYamlScalar(usesMatch[1]);
      if (/^actions\/setup-node(?:@|$)/.test(target)) {
        currentStep.isSetupNode = true;
        currentStep.line = idx + 1;
      }
    } else if (/^with:\s*(?:#.*)?$/.test(trimmed)) {
      inWith = true;
      withIndent = indent;
    } else if (/^[A-Za-z0-9_-]+:\s*[|>][+-]?\d*\s*(?:#.*)?$/.test(trimmed)) {
      blockScalarIndent = indent;
    }
  }

  flushStep();
  return results;
}

/**
 * Verifies that `.nvmrc` exists and that every `actions/setup-node` step in
 * `.github/workflows/*.yml` uses `node-version-file: ".nvmrc"` instead of a
 * hardcoded `node-version` input.
 */
function runWorkflowNodeVersionHygiene(root, { ok, fail, requireWorkflows = false } = {}) {
  try {
    const workflowsDir = path.join(root, ".github/workflows");
    const workflowFiles = fs.existsSync(workflowsDir)
      ? fs
          .readdirSync(workflowsDir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
          .map((entry) => ".github/workflows/" + entry.name)
          .sort()
      : [];

    if (!workflowFiles.length) {
      if (requireWorkflows) {
        fail(
          "workflow Node-version hygiene",
          "no workflow files found under .github/workflows/ -- nothing to check"
        );
      } else {
        ok("workflow Node-version hygiene: no workflows in fixture (skipped)");
      }
      return;
    }

    const nvmrcPath = path.join(root, ".nvmrc");
    let nvmrcOk = false;
    if (!fs.existsSync(nvmrcPath)) {
      fail(
        ".nvmrc exists",
        "missing .nvmrc -- required as the single source of truth for workflow Node versions"
      );
    } else {
      const nvmrcValue = fs.readFileSync(nvmrcPath, "utf8").trim();
      if (!nvmrcValue) {
        fail(".nvmrc is non-empty", ".nvmrc is empty -- specify a Node version (e.g. 24)");
      } else {
        nvmrcOk = true;
      }
    }

    let setupNodeCount = 0;
    let nodeWorkflowCount = 0;
    const violations = [];

    for (let i = 0; i < workflowFiles.length; i++) {
      const rel = workflowFiles[i];
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      const steps = findSetupNodeSteps(content);
      if (steps.length > 0) nodeWorkflowCount++;
      for (let j = 0; j < steps.length; j++) {
        const step = steps[j];
        setupNodeCount++;
        const loc = rel + ":L" + step.line;
        if (step.hasNodeVersion) {
          violations.push({
            loc,
            reason: 'hardcoded `node-version` input -- use `node-version-file: ".nvmrc"` instead'
          });
        } else if (step.nodeVersionFile !== ".nvmrc") {
          violations.push({
            loc,
            reason:
              step.nodeVersionFile === null
                ? 'missing `node-version-file: ".nvmrc"` on actions/setup-node'
                : 'expected `node-version-file: ".nvmrc"`, got ' +
                  JSON.stringify(step.nodeVersionFile)
          });
        }
      }
    }

    if (requireWorkflows && setupNodeCount === 0) {
      fail(
        "workflow Node-version hygiene",
        "found 0 actions/setup-node steps across " + workflowFiles.length + " workflow file(s)"
      );
      return;
    }

    if (violations.length) {
      violations.forEach(({ loc, reason }) => {
        fail("workflow Node-version hygiene: " + loc, reason);
      });
    } else if (nvmrcOk) {
      ok(
        "workflow Node-version hygiene: .nvmrc exists and all " +
          setupNodeCount +
          " actions/setup-node step(s) across " +
          nodeWorkflowCount +
          ' workflow(s) use node-version-file: ".nvmrc"'
      );
    }
  } catch (e) {
    fail("workflow Node-version hygiene", e.message);
  }
}

/**
 * Runs all six repository hygiene checks in canonical order, computing the
 * tracked-file listing once so `git ls-files -z` is not spawned repeatedly.
 */
function runHygieneChecks(root, options = {}) {
  const {
    ok,
    fail,
    maxBlobBytes = DEFAULT_MAX_BLOB_BYTES,
    requireCoreDocs = false,
    requireWorkerFiles = false,
    requireWorkflows = false
  } = options;
  let trackedFiles = Array.isArray(options.trackedFiles) ? options.trackedFiles : undefined;
  if (trackedFiles === undefined) {
    try {
      trackedFiles = listTrackedFiles(root);
    } catch {
      trackedFiles = undefined;
    }
  }
  runLockfileHygiene(root, { ok, fail });
  runTrackedArtifactHygiene(root, { ok, fail, trackedFiles });
  runGitBlobSizeGate(root, { ok, fail, maxBlobBytes, trackedFiles });
  runMarkdownDocIntegrity(root, { ok, fail, requireCoreDocs, trackedFiles });
  runWorkerConfigHygiene(root, { ok, fail, requireWorkerFiles });
  runWorkflowNodeVersionHygiene(root, { ok, fail, requireWorkflows });
}

module.exports = {
  RIVAL_LOCKFILES,
  FORBIDDEN_TRACKED_PATTERNS,
  IMAGE_EXTENSIONS,
  DEFAULT_MAX_BLOB_BYTES,
  DEFAULT_ALLOWLIST_MAX_BYTES,
  DEFAULT_BLOB_SIZE_ALLOWLIST,
  DEFAULT_WORKER_ENV_ALLOWLIST,
  CORE_DOCS,
  listTrackedFiles,
  slugifyHeading,
  extractMarkdownAnchors,
  stripJsComments,
  collectWorkerEnvReads,
  findSetupNodeSteps,
  runLockfileHygiene,
  runTrackedArtifactHygiene,
  runGitBlobSizeGate,
  runMarkdownDocIntegrity,
  runWorkerConfigHygiene,
  runWorkflowNodeVersionHygiene,
  runHygieneChecks
};

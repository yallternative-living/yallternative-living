/**
 * @fileoverview Builds the directory Cloudflare Workers Static Assets publishes
 * (`dist/`) from an explicit allow-list of what the site serves. Runs BEFORE
 * `scripts/minify-assets.js --root dist` inside `scripts/deploy-site.js` so
 * tracked source assets stay clean and readable.
 *
 * WHY
 * Historically the host used to say `publish = "."`: the repository was the
 * deploy artifact, so every build script, audit document, Worker source and
 * lockfile sat in the publish directory behind case-sensitive deny-list rules
 * that `/Workers/checkout.js` and `/AGENTS.MD` bypassed on 2026-12-09. A file
 * that is not in `dist/` cannot be served under any spelling.
 *
 * WHAT IS PUBLISHED
 * A top-level entry is copied only when it is named in PUBLISHED_ENTRIES or
 * matches PUBLISHED_PATTERNS (pages, feeds and text files, so a new page or
 * verification file needs no edit here). When `site.enableJournal` is false in
 * `assets/data/content.json`, `journal`, `journal.html`, and `feed.xml` are
 * withheld from `dist/` so they naturally return HTTP 404. Everything named in
 * WITHHELD_ENTRIES, every other dot-entry and every top-level Markdown file is
 * deliberately left behind. Inside a published directory, dot-files and
 * `*.log` are skipped (the same rule scripts/serve.js applies locally).
 *
 * AN ENTRY THIS FILE HAS NEVER HEARD OF is not published, and says so:
 *   - at build time it is skipped with a warning, because a stray directory
 *     on the build machine must neither ship nor take the deploy down;
 *   - in `npm test` (scripts/prepare-publish.test.js) a git-tracked entry
 *     that is neither published nor withheld FAILS, so adding `guides/` to
 *     the repo forces the decision before merge instead of silently never
 *     deploying.
 *
 * The output is checked before the build is allowed to succeed: the pages,
 * headers, redirects, service worker and assets must be there, and nothing
 * withheld (or disabled journal route) may be -- compared case-insensitively.
 * A failed check aborts the build before Wrangler uploads anything.
 *
 * Usage:
 *   node scripts/prepare-publish.js              repo root -> <root>/dist
 *   node scripts/prepare-publish.js --out DIR    repo root -> DIR
 *   node scripts/prepare-publish.js --root DIR   another tree -> DIR/dist
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_ROOT = path.resolve(__dirname, "..");
const PUBLISH_DIR_NAME = "dist";

/* Served, by exact top-level name. */
const PUBLISHED_ENTRIES = [
  ".well-known",
  "_headers",
  "_redirects",
  "admin",
  "assets",
  "journal",
  "products",
  "favicon.ico",
  "site.webmanifest",
  "sw.js"
];

/* Entries withheld only while site.enableJournal is false in content.json. */
const JOURNAL_GATED_ENTRIES = ["journal", "journal.html", "feed.xml"];

/* Entries withheld only while site.enableWholesale is false in content.json. */
const WHOLESALE_GATED_ENTRIES = ["wholesale.html"];

/* Served, by shape: every top-level page, feed/sitemap and text file
   (robots.txt, llms.txt, the IndexNow key file). */
const PUBLISHED_PATTERNS = [/^[^.][^/]*\.html$/, /^[^.][^/]*\.xml$/, /^[^.][^/]*\.txt$/];

/* Tracked in git (or withheld defensively if re-added, e.g. netlify/) and
   deliberately NOT served. wrangler.toml and site-worker/ are read by
   Wrangler at deploy time, never placed inside dist/. */
const WITHHELD_ENTRIES = [
  "cms-auth",
  "docs",
  "scripts",
  "site-worker",
  "workers",
  "wrangler.toml",
  "netlify",
  "netlify.toml",
  "package.json",
  "package-lock.json",
  "eslint.config.mjs",
  "run-launch-checks.command"
];

/* Never tracked, never served: local and build-machine state. */
const LOCAL_ONLY_ENTRIES = ["node_modules", "tmp", PUBLISH_DIR_NAME];

/* What must exist in the output, or the build has produced something that
   is not the site. */
const REQUIRED_OUTPUT = [
  "index.html",
  "shop.html",
  "404.html",
  "_headers",
  "_redirects",
  "sw.js",
  "robots.txt",
  "sitemap.xml",
  "site.webmanifest",
  "admin/index.html",
  "assets/js/main.js",
  "assets/css/styles.css",
  "assets/data/products.json"
];

/**
 * Returns whether the Apothecary Journal is enabled in `assets/data/content.json`.
 * Defaults to true if unreadable so a transient parse error cannot hide live content.
 *
 * @param {string} root
 * @return {boolean}
 */
function isJournalEnabled(root) {
  try {
    const content = JSON.parse(
      fs.readFileSync(path.join(root || DEFAULT_ROOT, "assets/data/content.json"), "utf8")
    );
    return Boolean(content && content.site && content.site.enableJournal);
  } catch (e) {
    void e;
    return true;
  }
}

/**
 * Returns whether the Wholesale & Stockists page is enabled in `assets/data/content.json`.
 * Defaults to true when omitted or unreadable so a transient parse error cannot hide live content.
 *
 * @param {string} root
 * @return {boolean}
 */
function isWholesaleEnabled(root) {
  try {
    const content = JSON.parse(
      fs.readFileSync(path.join(root || DEFAULT_ROOT, "assets/data/content.json"), "utf8")
    );
    return !(content && content.site && content.site.enableWholesale === false);
  } catch (e) {
    void e;
    return true;
  }
}

/**
 * @param {string} name A top-level entry name.
 * @return {"publish"|"withhold"|"unknown"}
 */
function classifyEntry(name) {
  if (PUBLISHED_ENTRIES.includes(name)) return "publish";
  if (WITHHELD_ENTRIES.includes(name) || LOCAL_ONLY_ENTRIES.includes(name)) return "withhold";
  // Every other dot-entry (.git, .github, .claude, .env, .gitignore, .DS_Store,
  // .netlify ...) is configuration or state, never the site.
  if (name.startsWith(".")) return "withhold";
  if (/\.md$/i.test(name) || /\.log$/i.test(name)) return "withhold";
  if (PUBLISHED_PATTERNS.some((re) => re.test(name))) return "publish";
  return "unknown";
}

/* Inside a published directory: no dot-files (assets/data/.fuse_hidden*,
   a stray .DS_Store), no logs. `.well-known` itself is top-level and named. */
function shouldCopyInner(src) {
  const base = path.basename(src);
  if (base.startsWith(".")) return false;
  if (/\.log$/i.test(base)) return false;
  return true;
}

/** Lower-cased top-level names that must not appear in the output. */
function forbiddenNames() {
  return new Set(
    WITHHELD_ENTRIES.concat(LOCAL_ONLY_ENTRIES)
      .filter((name) => name !== PUBLISH_DIR_NAME)
      .map((name) => name.toLowerCase())
  );
}

/**
 * Check a publish directory. Returns the problems found (empty = good).
 * @param {string} outDir
 * @param {{journalEnabled?: boolean}=} options
 * @return {!Array<string>}
 */
function verifyPublishDir(outDir, options) {
  const opts = options || {};
  const journalEnabled = opts.journalEnabled !== undefined ? Boolean(opts.journalEnabled) : true;
  const wholesaleEnabled =
    opts.wholesaleEnabled !== undefined ? Boolean(opts.wholesaleEnabled) : true;
  const problems = [];
  for (const rel of REQUIRED_OUTPUT) {
    const file = path.join(outDir, rel);
    let size = -1;
    try {
      size = fs.statSync(file).size;
    } catch (e) {
      void e;
    }
    if (size < 0) problems.push("missing from the publish directory: " + rel);
    else if (size === 0) problems.push("empty in the publish directory: " + rel);
  }
  let entries;
  try {
    entries = fs.readdirSync(outDir);
  } catch (e) {
    problems.push("publish directory unreadable: " + e.message);
    return problems;
  }
  const forbidden = forbiddenNames();
  const journalForbidden = new Set(JOURNAL_GATED_ENTRIES.map((name) => name.toLowerCase()));
  const wholesaleForbidden = new Set(WHOLESALE_GATED_ENTRIES.map((name) => name.toLowerCase()));
  for (const name of entries) {
    const lower = name.toLowerCase();
    if (forbidden.has(lower)) problems.push("withheld entry was published: " + name);
    else if (!journalEnabled && journalForbidden.has(lower)) {
      problems.push("disabled journal entry was published: " + name);
    } else if (!wholesaleEnabled && wholesaleForbidden.has(lower)) {
      problems.push("disabled wholesale entry was published: " + name);
    } else if (/\.md$/.test(lower)) problems.push("top-level Markdown was published: " + name);
    else if (lower.startsWith(".") && lower !== ".well-known") {
      problems.push("dot-entry was published: " + name);
    }
  }
  return problems;
}

/**
 * Copy what the site serves from `root` into `outDir` (emptied first).
 * @param {{root: (string|undefined), outDir: (string|undefined),
 *          log: (function(string)|undefined)}=} options
 * @return {{outDir: string, published: !Array<string>, withheld: !Array<string>,
 *           unknown: !Array<string>, files: number, problems: !Array<string>}}
 */
function preparePublish(options) {
  const opts = options || {};
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const outDir = path.resolve(opts.outDir || path.join(root, PUBLISH_DIR_NAME));
  const log = opts.log || function () {};
  const journalEnabled = isJournalEnabled(root);
  const wholesaleEnabled = isWholesaleEnabled(root);

  if (outDir === root || root.startsWith(outDir + path.sep)) {
    throw new Error("prepare-publish: refusing to publish into " + outDir);
  }
  const outInsideRoot = outDir.startsWith(root + path.sep);
  if (outInsideRoot && path.dirname(outDir) !== root) {
    throw new Error("prepare-publish: an output inside the tree must be a top-level directory");
  }
  const outName = outInsideRoot ? path.basename(outDir) : null;
  if (outName && classifyEntry(outName) === "publish") {
    throw new Error("prepare-publish: the output would overwrite a published entry: " + outName);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const published = [];
  const withheld = [];
  const unknown = [];
  for (const name of fs.readdirSync(root).sort()) {
    if (name === outName) continue;
    const kind = classifyEntry(name);
    if (
      kind === "withhold" ||
      (!journalEnabled && JOURNAL_GATED_ENTRIES.includes(name)) ||
      (!wholesaleEnabled && WHOLESALE_GATED_ENTRIES.includes(name))
    ) {
      withheld.push(name);
      continue;
    }
    if (kind === "unknown") {
      unknown.push(name);
      log(
        "WARNING: " +
          name +
          " is neither published nor withheld in scripts/prepare-publish.js -- NOT published"
      );
      continue;
    }
    fs.cpSync(path.join(root, name), path.join(outDir, name), {
      recursive: true,
      // Follow nothing out of the tree: a link is copied as its target only
      // when that target is a real file inside a published entry.
      dereference: false,
      filter: (src) => src === path.join(root, name) || shouldCopyInner(src)
    });
    published.push(name);
  }

  let files = 0;
  const count = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) count(path.join(dir, entry.name));
      else files += 1;
    }
  };
  count(outDir);

  return {
    outDir,
    published,
    withheld,
    unknown,
    files,
    problems: verifyPublishDir(outDir, { journalEnabled, wholesaleEnabled })
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : undefined;
  };
  const root = flag("--root");
  const outDir = flag("--out");
  let result;
  try {
    result = preparePublish({ root, outDir, log: (line) => console.warn("[publish] " + line) });
  } catch (err) {
    console.error("[publish] FAILED: " + (err && err.message));
    process.exit(1);
  }
  console.log(
    "[publish] " +
      result.files +
      " files in " +
      result.outDir +
      " from " +
      result.published.length +
      " entries; withheld " +
      result.withheld.length +
      (result.unknown.length ? "; UNKNOWN (not published): " + result.unknown.join(", ") : "")
  );
  if (result.problems.length) {
    result.problems.forEach((p) => console.error("[publish] FAILED: " + p));
    process.exit(1);
  }
}

module.exports = {
  preparePublish,
  verifyPublishDir,
  classifyEntry,
  isJournalEnabled,
  isWholesaleEnabled,
  PUBLISH_DIR_NAME,
  PUBLISHED_ENTRIES,
  PUBLISHED_PATTERNS,
  JOURNAL_GATED_ENTRIES,
  WHOLESALE_GATED_ENTRIES,
  WITHHELD_ENTRIES,
  LOCAL_ONLY_ENTRIES,
  REQUIRED_OUTPUT
};

/**
 * @fileoverview The publish directory (scripts/prepare-publish.js): what
 * Netlify serves is built from a list, and nothing else is in it.
 *
 * On 2026-12-09 the live domain answered 200 for /Workers/checkout.js,
 * /AGENTS.MD, /Docs/TODO.md, /Package.json and /scripts%2Fqa-check.js. The
 * repository was the publish directory and the only thing holding those back
 * was a list of case-sensitive redirect rules. These checks pin the fix:
 *
 *   1. every git-tracked top-level entry is classified -- published or
 *      withheld, never unknown (an unknown entry is silently not deployed);
 *   2. a real run publishes the site and leaves source, docs, Worker and
 *      tooling behind, under any capitalisation;
 *   3. every page the site links from sitemap.xml and precaches from sw.js
 *      is in the publish directory (an allow-list that forgot a served file
 *      would 404 it on the live site);
 *   4. netlify.toml publishes that directory and builds it last;
 *   5. the guards: an unknown entry is not published, an incomplete output
 *      is refused, and the tree can never be published into itself.
 *
 * Run: node scripts/prepare-publish.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const {
  preparePublish,
  verifyPublishDir,
  classifyEntry,
  isJournalEnabled,
  isWholesaleEnabled,
  JOURNAL_GATED_ENTRIES,
  WHOLESALE_GATED_ENTRIES,
  PUBLISH_DIR_NAME,
  WITHHELD_ENTRIES,
  REQUIRED_OUTPUT
} = require("./prepare-publish.js");

const ROOT = path.resolve(__dirname, "..");
let passed = 0;
let failed = 0;

function assert(condition, label, detail) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}${detail ? `\n      ${detail}` : ""}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, label, `expected ${e}\n      got      ${a}`);
}

function trackedTopLevel() {
  try {
    return execFileSync("git", ["ls-tree", "--name-only", "HEAD"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  } catch (e) {
    void e;
    return null;
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "yl-publish-"));
try {
  console.log("\n1. every top-level entry is classified");
  {
    const onDisk = fs.readdirSync(ROOT);
    assert(onDisk.includes("index.html"), "the repository root was listed (absent = failure)");
    const tracked = trackedTopLevel();
    // No git (a tarball checkout): fall back to what is on disk, which is a
    // superset of what is tracked.
    const entries = tracked || onDisk;
    assert(entries.length >= 20, `found the top-level entries to classify (${entries.length})`);
    const unknown = entries.filter((name) => classifyEntry(name) === "unknown");
    eq(
      unknown,
      [],
      "no top-level entry is unknown to prepare-publish.js " +
        "(add it to PUBLISHED_ENTRIES if the site serves it, WITHHELD_ENTRIES if not)"
    );
    for (const name of [
      "index.html",
      "shop.html",
      "404.html",
      "sitemap.xml",
      "feed.xml",
      "merchant-feed.xml",
      "robots.txt",
      "llms.txt",
      "sw.js",
      "_headers",
      "_redirects",
      "assets",
      "products",
      "journal",
      "admin",
      ".well-known",
      "favicon.ico",
      "site.webmanifest"
    ]) {
      eq(classifyEntry(name), "publish", `${name} is published`);
    }
    for (const name of [
      "scripts",
      "docs",
      "workers",
      "cms-auth",
      "node_modules",
      "tmp",
      "package.json",
      "package-lock.json",
      "site-worker",
      "wrangler.toml",
      "netlify.toml",
      "eslint.config.mjs",
      "run-launch-checks.command",
      "AGENTS.md",
      "README.md",
      "SOMETHING-NEW.md",
      "AGENTS.MD",
      ".git",
      ".github",
      ".githooks",
      ".claude",
      ".env",
      ".env.production",
      ".gitignore",
      ".DS_Store",
      "npm-debug.log",
      PUBLISH_DIR_NAME
    ]) {
      eq(classifyEntry(name), "withhold", `${name} is withheld`);
    }
    eq(classifyEntry("guides"), "unknown", "a directory nobody classified is unknown, not served");
    eq(classifyEntry(".hidden.html"), "withhold", "a dot-file is withheld even with a page suffix");
  }

  console.log("\n2. a real run publishes the site and nothing else");
  const out = path.join(scratch, "out");
  const result = preparePublish({ root: ROOT, outDir: out });
  {
    eq(result.problems, [], "the output passes its own verification");
    assert(result.files > 200, `a real site's worth of files was copied (${result.files})`);
    for (const rel of REQUIRED_OUTPUT) {
      assert(fs.existsSync(path.join(out, rel)), `${rel} is in the publish directory`);
    }
    const top = fs.readdirSync(out);
    const lower = top.map((name) => name.toLowerCase());
    for (const name of WITHHELD_ENTRIES.concat(["node_modules", "tmp", ".git", ".github"])) {
      assert(!lower.includes(name.toLowerCase()), `${name} is not in the publish directory`);
    }
    eq(
      top.filter((name) => /\.md$/i.test(name)),
      [],
      "no top-level Markdown (AGENTS.md, README.md ...) is published"
    );
    eq(
      top.filter((name) => name.startsWith(".") && name !== ".well-known"),
      [],
      "no dot-entry but .well-known is published"
    );
    // The exact URLs that answered 200 on the live site.
    for (const leaked of [
      "workers/checkout.js",
      "workers/wrangler.toml",
      "docs/TODO.md",
      "AGENTS.md",
      "package.json",
      "scripts/qa-check.js",
      "cms-auth/wrangler.toml"
    ]) {
      assert(fs.existsSync(path.join(ROOT, leaked)), `${leaked} exists in the repo (the subject)`);
      assert(!fs.existsSync(path.join(out, leaked)), `${leaked} is not published`);
    }
    const dotInside = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.name.startsWith(".") && full !== path.join(out, ".well-known")) {
          dotInside.push(path.relative(out, full));
        }
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(out);
    eq(dotInside, [], "no dot-file anywhere inside the publish directory");
    eq(
      fs.readFileSync(path.join(out, "index.html"), "utf8"),
      fs.readFileSync(path.join(ROOT, "index.html"), "utf8"),
      "a published page is byte-identical to the built one"
    );
    assert(
      fs.existsSync(path.join(out, ".well-known/security.txt")),
      ".well-known/security.txt is published"
    );
  }

  console.log("\n3. everything the site points at is published");
  {
    const sitemap = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
    const locs = [...sitemap.matchAll(/<loc>https?:\/\/[^/]+\/([^<]*)<\/loc>/g)].map(
      (m) => m[1] || "index.html"
    );
    assert(locs.length >= 20, `sitemap.xml lists pages to check (${locs.length})`);
    eq(
      locs.filter((rel) => !fs.existsSync(path.join(out, decodeURIComponent(rel)))),
      [],
      "every sitemap URL is a file in the publish directory"
    );

    const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    const precached = [
      ...sw.matchAll(/["'](\/(?:assets|products|journal)\/[^"'?]+|\/[a-z0-9-]+\.html)["']/g)
    ]
      .map((m) => m[1].replace(/^\//, ""))
      .filter((rel, i, all) => all.indexOf(rel) === i);
    assert(precached.length >= 20, `sw.js names files to check (${precached.length})`);
    eq(
      precached.filter(
        (rel) => fs.existsSync(path.join(ROOT, rel)) && !fs.existsSync(path.join(out, rel))
      ),
      [],
      "every file sw.js precaches that exists in the repo is published"
    );

    const journalEnabled = isJournalEnabled(ROOT);
    const pages = fs
      .readdirSync(ROOT)
      .filter(
        (name) =>
          /^[^.].*\.html$/.test(name) && (journalEnabled || !JOURNAL_GATED_ENTRIES.includes(name))
      );
    assert(pages.length >= 15, `top-level pages found (${pages.length})`);
    eq(
      pages.filter((name) => !fs.existsSync(path.join(out, name))),
      [],
      "every enabled top-level page is published"
    );
    if (!journalEnabled) {
      for (const gated of JOURNAL_GATED_ENTRIES) {
        assert(
          !fs.existsSync(path.join(out, gated)),
          `disabled journal entry ${gated} is withheld from dist/`
        );
      }
    }
    for (const dir of ["products", "journal", "assets/img", "assets/fonts", "assets/js/locales"]) {
      // No journal/ at all is the owner's Journal switched off, or empty.
      if (dir === "journal" && !fs.existsSync(path.join(ROOT, dir))) continue;
      const src = fs.readdirSync(path.join(ROOT, dir)).filter((name) => !name.startsWith("."));
      assert(src.length > 0, `${dir}/ has files to compare (absent = failure)`);
      eq(
        src.filter((name) => !fs.existsSync(path.join(out, dir, name))),
        [],
        `everything in ${dir}/ is published`
      );
    }
  }

  console.log("\n4. wrangler.toml publishes dist/ and deploy-site.js builds it before minifying");
  {
    const toml = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
    const dirMatch = toml.match(/^\s*directory\s*=\s*"([^"]*)"/m);
    assert(Boolean(dirMatch), "wrangler.toml has an assets directory setting (absent = failure)");
    eq(
      dirMatch && dirMatch[1],
      "./" + PUBLISH_DIR_NAME,
      "it publishes ./dist, not the repository root"
    );
    const deploySite = fs.readFileSync(path.join(ROOT, "scripts/deploy-site.js"), "utf8");
    assert(
      deploySite.indexOf("scripts/prepare-publish.js") !== -1 &&
        deploySite.indexOf("scripts/minify-assets.js") !== -1 &&
        deploySite.indexOf("scripts/prepare-publish.js") <
          deploySite.indexOf("scripts/minify-assets.js"),
      "deploy-site.js runs prepare-publish.js before minify-assets.js --root <outDir>"
    );
    const ignored = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
    assert(/^\/dist\/$/m.test(ignored), "dist/ is git-ignored (a build output, never committed)");
  }

  console.log("\n5. the guards (including disabled journal withholding)");
  {
    const journalOffRoot = path.join(scratch, "journal-off");
    fs.mkdirSync(path.join(journalOffRoot, "assets/data"), { recursive: true });
    fs.mkdirSync(path.join(journalOffRoot, "journal"), { recursive: true });
    fs.writeFileSync(
      path.join(journalOffRoot, "assets/data/content.json"),
      JSON.stringify({ site: { enableJournal: false } })
    );
    fs.writeFileSync(path.join(journalOffRoot, "journal/post.html"), "<html></html>");
    fs.writeFileSync(path.join(journalOffRoot, "journal.html"), "<html></html>");
    fs.writeFileSync(path.join(journalOffRoot, "feed.xml"), "<rss/>");
    const offRes = preparePublish({ root: journalOffRoot });
    for (const gated of ["journal", "journal.html", "feed.xml"]) {
      assert(
        offRes.withheld.includes(gated) && !fs.existsSync(path.join(offRes.outDir, gated)),
        `disabled journal entry ${gated} is withheld when enableJournal is false`
      );
    }
    fs.writeFileSync(path.join(offRes.outDir, "journal.html"), "<html></html>");
    assert(
      verifyPublishDir(offRes.outDir, { journalEnabled: false }).some((p) =>
        p.includes("journal.html")
      ),
      "verifyPublishDir refuses disabled journal.html when journalEnabled is false"
    );
    const tree = path.join(scratch, "tree");
    fs.mkdirSync(path.join(tree, "guides"), { recursive: true });
    fs.mkdirSync(path.join(tree, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tree, "guides/secret-plan.html"), "x");
    fs.writeFileSync(path.join(tree, "index.html"), "<html></html>");
    fs.writeFileSync(path.join(tree, "assets/.fuse_hidden01"), "x");
    fs.writeFileSync(path.join(tree, "assets/app.js"), "x");
    fs.writeFileSync(path.join(tree, "NOTES.md"), "x");
    const warnings = [];
    const partial = preparePublish({ root: tree, log: (line) => warnings.push(line) });
    eq(partial.unknown, ["guides"], "an unclassified directory is reported as unknown");
    assert(!fs.existsSync(path.join(tree, PUBLISH_DIR_NAME, "guides")), "...and is NOT published");
    assert(
      warnings.some((line) => line.includes("guides")),
      "...with a warning that names it"
    );
    assert(
      fs.existsSync(path.join(tree, PUBLISH_DIR_NAME, "assets/app.js")) &&
        !fs.existsSync(path.join(tree, PUBLISH_DIR_NAME, "assets/.fuse_hidden01")),
      "a dot-file inside a published directory is left behind"
    );
    assert(
      !fs.existsSync(path.join(tree, PUBLISH_DIR_NAME, "NOTES.md")),
      "Markdown is left behind"
    );
    assert(
      partial.problems.some((p) => p.includes("sw.js")),
      "a tree without the site's required files fails verification"
    );
    const second = preparePublish({ root: tree });
    assert(
      !fs.existsSync(path.join(tree, PUBLISH_DIR_NAME, PUBLISH_DIR_NAME)),
      "a second run does not copy the previous output into itself"
    );
    eq(second.files, partial.files, "...and produces the same file count (idempotent)");

    fs.mkdirSync(path.join(out, "Workers"), { recursive: true });
    assert(
      verifyPublishDir(out).some((p) => p.includes("Workers")),
      "verification refuses a withheld name in ANY capitalisation"
    );
    fs.rmSync(path.join(out, "Workers"), { recursive: true });
    fs.writeFileSync(path.join(out, "sw.js"), "");
    assert(
      verifyPublishDir(out).some((p) => p.includes("empty") && p.includes("sw.js")),
      "verification refuses an empty required file"
    );

    for (const [label, bad] of [
      ["the tree itself", { root: tree, outDir: tree }],
      ["a parent of the tree", { root: tree, outDir: path.dirname(tree) }],
      ["a published entry", { root: tree, outDir: path.join(tree, "assets") }],
      ["a nested path inside the tree", { root: tree, outDir: path.join(tree, "a", "b") }]
    ]) {
      let threw = false;
      try {
        preparePublish(bad);
      } catch (e) {
        threw = /prepare-publish/.test(String(e && e.message));
      }
      assert(threw, `publishing into ${label} is refused`);
    }
    assert(fs.existsSync(path.join(tree, "index.html")), "...and the refusals deleted nothing");

    // site.enableWholesale gating: wholesale.html withheld when false, published when true/omitted
    assert(
      WHOLESALE_GATED_ENTRIES.includes("wholesale.html"),
      "WHOLESALE_GATED_ENTRIES includes wholesale.html"
    );
    const wsTree = path.join(scratch, "wholesale-gate");
    fs.mkdirSync(path.join(wsTree, "assets", "data"), { recursive: true });
    fs.writeFileSync(path.join(wsTree, "index.html"), "<!doctype html>");
    fs.writeFileSync(path.join(wsTree, "wholesale.html"), "<!doctype html>");
    fs.writeFileSync(
      path.join(wsTree, "assets", "data", "content.json"),
      JSON.stringify({ site: { enableWholesale: false } })
    );
    eq(
      isWholesaleEnabled(wsTree),
      false,
      "isWholesaleEnabled returns false when site.enableWholesale=false"
    );
    const wsOff = preparePublish({ root: wsTree });
    assert(
      !fs.existsSync(path.join(wsOff.outDir, "wholesale.html")) &&
        wsOff.withheld.includes("wholesale.html"),
      "preparePublish withholds wholesale.html when site.enableWholesale is false"
    );
    fs.writeFileSync(path.join(wsOff.outDir, "wholesale.html"), "<!doctype html>");
    assert(
      verifyPublishDir(wsOff.outDir, { wholesaleEnabled: false }).some((p) =>
        p.includes("disabled wholesale entry")
      ),
      "verifyPublishDir rejects stray wholesale.html when wholesaleEnabled=false"
    );
    fs.writeFileSync(
      path.join(wsTree, "assets", "data", "content.json"),
      JSON.stringify({ site: { enableWholesale: true } })
    );
    eq(
      isWholesaleEnabled(wsTree),
      true,
      "isWholesaleEnabled returns true when site.enableWholesale=true"
    );
    const wsOn = preparePublish({ root: wsTree });
    assert(
      fs.existsSync(path.join(wsOn.outDir, "wholesale.html")),
      "preparePublish ships wholesale.html when site.enableWholesale is true"
    );
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}

console.log(`\nprepare-publish.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

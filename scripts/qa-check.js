#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Automated static quality assurance test suite ("npm test").
 *
 * Turns manual, one-off checks into a permanent, repeatable verification suite:
 *   - Every .js file in the project actually parses (node --check)
 *   - CSS braces balance (a real, if blunt, signal something got mismatched)
 *   - Every <script type="application/ld+json"> block on every page is valid JSON
 *   - Every internal href/src the pages reference points at a real file (no dead links, no 404'ing local assets)
 *   - Every image referenced anywhere (HTML/JS/CSS/JSON) exists on disk
 *   - image-manifest.js has both AVIF and WebP variants for every entry (nothing silently reverted to JPG-only)
 *   - products-data.js: every product has the required fields, and any variants block is well-formed (options array, numeric priceDelta, matches what build-site-data.js expects)
 *   - Gift card custom-field option string round-trips parse correctly (catches a malformed "Preset $NN[+X.XX]" before it ships)
 *   - WCAG contrast math for the site's actual current color tokens, parsed live out of styles.css -- not hardcoded historical values, so a future palette edit gets re-checked automatically instead of silently drifting out of compliance
 *
 * Run: node scripts/qa-check.js (or: npm test)
 * Exits non-zero if anything fails, so this is CI-friendly.
 */

var fs = require("fs");
var os = require("os");
var path = require("path");
var { execFile } = require("child_process");
/* The first-party analytics paths. They are served by proxy rules in
   netlify.toml, not by files in the repo, so the link checker
   below has to know about them -- and the CSP checks further down assert that
   NO Umami host is allow-listed precisely because these paths exist. */
var analyticsProxy = require("./lib/analytics-proxy");
var { escapeHtml, TOP_PAGES } = require("./lib/site-metadata.js");
var { renderMarkdown, markdownToPlainText } = require("../assets/js/markdown.js");
var cmsRules = require("../admin/cms-validation-rules.js");
var repoHygiene = require("./lib/repo-hygiene.js");
var docParity = require("./lib/doc-parity.js");
var sveltiaPinsLib = require("./lib/sveltia-pins.js");

var DEFAULT_ROOT = path.join(__dirname, "..");
var cliArgs = process.argv.slice(2);
var HYGIENE_ONLY = cliArgs.includes("--hygiene-only");
var FORCE_DOC_PARITY = cliArgs.includes("--doc-parity");
var ROOT = DEFAULT_ROOT;
var MAX_BLOB_BYTES = process.env.QA_MAX_BLOB_BYTES
  ? Number(process.env.QA_MAX_BLOB_BYTES)
  : repoHygiene.DEFAULT_MAX_BLOB_BYTES;

for (var argIdx = 0; argIdx < cliArgs.length; argIdx++) {
  var arg = cliArgs[argIdx];
  if (arg === "--root" && cliArgs[argIdx + 1]) {
    ROOT = path.resolve(cliArgs[++argIdx]);
  } else if (arg.indexOf("--root=") === 0) {
    ROOT = path.resolve(arg.slice("--root=".length));
  } else if (arg === "--max-blob-bytes" && cliArgs[argIdx + 1]) {
    MAX_BLOB_BYTES = Number(cliArgs[++argIdx]);
  } else if (arg.indexOf("--max-blob-bytes=") === 0) {
    MAX_BLOB_BYTES = Number(arg.slice("--max-blob-bytes=".length));
  }
}

var PAGES = TOP_PAGES;

/* The generated pages: one products/<id>.html per product and one
   journal/<slug>.html per published post. Both directories are built by
   build-site-data.js and both are shipped, so every check that walks the
   top-level pages walks these too. Returns "<sub>/<file>" strings; the
   journal directory is absent while the Journal is switched off. */
var generatedPagesCache = new Map();
function generatedPages(sub) {
  if (generatedPagesCache.has(sub)) return generatedPagesCache.get(sub);
  var dir = path.join(ROOT, sub);
  var list = !fs.existsSync(dir)
    ? []
    : fs
        .readdirSync(dir)
        .filter(function (f) {
          return /\.html$/.test(f);
        })
        .sort()
        .map(function (f) {
          return sub + "/" + f;
        });
  generatedPagesCache.set(sub, list);
  return list;
}

var textCache = new Map();
function readTextCached(absPath) {
  var key = path.resolve(absPath);
  if (!textCache.has(key)) {
    textCache.set(key, fs.readFileSync(key, "utf8"));
  }
  return textCache.get(key);
}

var jsonCache = new Map();
function readJsonCached(absPath) {
  var key = path.resolve(absPath);
  if (!jsonCache.has(key)) {
    jsonCache.set(key, JSON.parse(readTextCached(key)));
  }
  return jsonCache.get(key);
}

var jsonLdCache = new Map();
var JSON_LD_BLOCK_RE =
  /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
function extractJsonLdBlocksCached(absPath) {
  var key = path.resolve(absPath);
  if (!jsonLdCache.has(key)) {
    var html = readTextCached(key);
    var blocks = [];
    var m;
    JSON_LD_BLOCK_RE.lastIndex = 0;
    while ((m = JSON_LD_BLOCK_RE.exec(html))) {
      blocks.push({ raw: m[0], text: m[1] });
    }
    jsonLdCache.set(key, blocks);
  }
  return jsonLdCache.get(key);
}

var trackedFilesLoaded = false;
var trackedFilesCache;
function getTrackedFiles() {
  if (!trackedFilesLoaded) {
    trackedFilesLoaded = true;
    try {
      trackedFilesCache = repoHygiene.listTrackedFiles(ROOT);
    } catch (e) {
      trackedFilesCache = undefined;
    }
  }
  return trackedFilesCache;
}

var failures = [];
var passCount = 0;

function ok(label) {
  passCount++;
  console.log("  ✓ " + label);
}
function fail(label, detail) {
  failures.push(label + (detail ? " -- " + detail : ""));
  console.log("  ✗ " + label + (detail ? " -- " + detail : ""));
}

function section(title) {
  console.log("\n" + title);
}

function runHygieneOnly() {
  repoHygiene.runHygieneChecks(ROOT, {
    ok: ok,
    fail: fail,
    maxBlobBytes: MAX_BLOB_BYTES,
    requireCoreDocs: ROOT === DEFAULT_ROOT,
    requireWorkerFiles: ROOT === DEFAULT_ROOT,
    requireWorkflows: ROOT === DEFAULT_ROOT
  });

  if (ROOT === DEFAULT_ROOT || FORCE_DOC_PARITY) {
    section("Code-to-documentation contract parity");
    docParity.runDocParityChecks(ROOT, { ok: ok, fail: fail });
  }

  console.log("\n" + "=".repeat(50));
  console.log(passCount + " checks passed, " + failures.length + " failed.");
  if (failures.length) {
    console.log("\nFAILURES:");
    failures.forEach(function (f) {
      console.log("  - " + f);
    });
    process.exit(1);
  } else {
    console.log("All good.");
    process.exit(0);
  }
}

function collectJsFiles(rootDir) {
  var files = [];
  var rootDistDir = path.join(rootDir, "dist");
  (function walk(dir) {
    fs.readdirSync(dir).forEach(function (f) {
      var full = path.join(dir, f);
      if (f === "node_modules" || full === rootDistDir || f.startsWith(".")) return;
      var stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (f.endsWith(".js")) files.push(full);
    });
  })(rootDir);
  files.sort(function (a, b) {
    var relA = path.relative(rootDir, a);
    var relB = path.relative(rootDir, b);
    if (relA < relB) return -1;
    if (relA > relB) return 1;
    return 0;
  });
  return files;
}

function resolveSyntaxWorkerCount(fileCount, maxWorkersOverride, cpusFn) {
  if (fileCount <= 0) return 0;
  if (typeof maxWorkersOverride === "number" && maxWorkersOverride > 0) {
    return Math.max(1, Math.min(Math.floor(maxWorkersOverride), fileCount));
  }
  var getCpus = typeof cpusFn === "function" ? cpusFn : os.cpus;
  var cpus = typeof getCpus === "function" ? getCpus() : [];
  var cpuCount = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : 4;
  return Math.max(1, Math.min(cpuCount, fileCount));
}

function checkJsSyntaxFile(filePath, rootDir, options) {
  var opts = options || {};
  var execPath = opts.execPath || process.execPath;
  var rel = path.relative(rootDir, filePath);
  return new Promise(function (resolve) {
    execFile(
      execPath,
      ["--check", filePath],
      { maxBuffer: 1024 * 1024 },
      function (err, _stdout, stderr) {
        if (!err) {
          resolve({ file: filePath, rel: rel, ok: true, detail: "" });
          return;
        }
        var stderrText = stderr ? String(stderr) : "";
        var firstStderrLine = stderrText
          .split(/\r?\n/)
          .map(function (line) {
            return line.trim();
          })
          .find(Boolean);
        var detail =
          firstStderrLine || (err.signal ? "killed by " + err.signal : err.message || String(err));
        resolve({ file: filePath, rel: rel, ok: false, detail: detail });
      }
    );
  });
}

async function checkJsSyntaxPool(files, rootDir, options) {
  var opts = options || {};
  if (!files || files.length === 0) return [];
  var sortedFiles = files.slice().sort(function (a, b) {
    var relA = path.relative(rootDir, a);
    var relB = path.relative(rootDir, b);
    if (relA < relB) return -1;
    if (relA > relB) return 1;
    return 0;
  });
  var workerCount = resolveSyntaxWorkerCount(sortedFiles.length, opts.maxWorkers, opts.cpusFn);
  var results = new Array(sortedFiles.length);
  var nextIndex = 0;

  async function worker() {
    while (nextIndex < sortedFiles.length) {
      var idx = nextIndex++;
      results[idx] = await checkJsSyntaxFile(sortedFiles[idx], rootDir, opts);
    }
  }

  var workers = [];
  for (var w = 0; w < workerCount; w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

async function runFullQa() {
  /* ---------- 1) JS syntax ---------- */
  section("JavaScript syntax");
  var jsFiles = collectJsFiles(ROOT);
  var syntaxResults = await checkJsSyntaxPool(jsFiles, ROOT);
  syntaxResults.forEach(function (res) {
    if (res.ok) ok(res.rel);
    else fail(res.rel, res.detail);
  });

  /* ---------- 1b) Canonical source data files parse as JSON ----------
   The four assets/data/*.json files are what the CMS (and hand-edits)
   write to, and the build's readJson() bails hard if one is malformed.
   Checking them here too means `npm test` -- which is quick and can run
   pre-commit -- flags a broken data file up front with the exact name,
   instead of the owner only finding out when a deploy silently fails.
   Also confirms the expected top-level shape so a structurally-valid
   but wrong-shaped file (e.g. reviews.json missing its "reviews" key)
   is caught before it reaches the site. */
  section("Source data files (assets/data/*.json)");
  [
    { file: "assets/data/products.json", keys: ["products"] },
    { file: "assets/data/events.json", keys: ["upcoming", "past"] },
    { file: "assets/data/site-reviews.json", keys: ["reviews"] },
    { file: "assets/data/content.json", keys: ["site", "home", "about", "contact", "shop"] }
  ].forEach(function (spec) {
    var full = path.join(ROOT, spec.file);
    if (!fs.existsSync(full)) {
      fail(spec.file, "missing");
      return;
    }
    var parsed;
    try {
      parsed = readJsonCached(full);
    } catch (e) {
      fail(spec.file + " is not valid JSON", e.message);
      return;
    }
    var missingKeys = spec.keys.filter(function (k) {
      return !(k in parsed);
    });
    if (missingKeys.length) fail(spec.file + " missing expected key(s)", missingKeys.join(", "));
    else ok(spec.file + " parses + has " + spec.keys.join(", "));
  });

  /* ---------- 2) CSS brace balance ---------- */
  section("CSS brace balance");
  var cssPath = path.join(ROOT, "assets", "css", "styles.css");
  var css = "";
  if (!fs.existsSync(cssPath)) {
    fail("assets/css/styles.css", "missing");
  } else {
    css = readTextCached(cssPath);
    var openCount = (css.match(/\{/g) || []).length;
    var closeCount = (css.match(/\}/g) || []).length;
    if (openCount === closeCount)
      ok("styles.css: " + openCount + " open / " + closeCount + " close");
    else fail("styles.css brace mismatch", openCount + " open vs " + closeCount + " close");
  }

  /* ---------- 2b) CSS Safari / WebKit parity ----------
   Safari < 18 ignores unprefixed `backdrop-filter`, and iOS toolbars expand
   and collapse the visible viewport so `100vh`-only `max-height` ceilings clip
   bottom controls unless paired with a `100dvh` override. Parse each CSS block
   with a stack so nested `@media` / `&` rules inside a selector never hide the
   parent block's own declarations. */
  section("CSS Safari / WebKit parity");
  (function checkCssSafariParity() {
    var cssBlocksCache = new Map();
    function parseCssBlocks(source) {
      if (cssBlocksCache.has(source)) return cssBlocksCache.get(source);
      var blocks = [];
      var stack = [];
      var buf = "";
      var line = 1;
      var declLine = 0;
      var parenDepth = 0;
      var quote = null;

      function flushDecl(target, raw, startLine) {
        var text = raw.trim();
        if (!text) return;
        var colon = text.indexOf(":");
        if (colon === -1) return;
        target.declarations.push({
          prop: text.slice(0, colon).trim().toLowerCase(),
          val: text
            .slice(colon + 1)
            .trim()
            .replace(/\s+/g, " "),
          line: startLine
        });
      }

      for (var i = 0; i < source.length; i++) {
        var ch = source[i];
        var next = source[i + 1];

        if (quote) {
          buf += ch;
          if (ch === "\n") line++;
          if (ch === "\\" && next !== undefined) {
            buf += next;
            if (next === "\n") line++;
            i++;
          } else if (ch === quote) {
            quote = null;
          }
          continue;
        }

        if (ch === "/" && next === "*") {
          i += 2;
          while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
            if (source[i] === "\n") line++;
            i++;
          }
          i++;
          continue;
        }

        if (ch === '"' || ch === "'") {
          if (declLine === 0) declLine = line;
          quote = ch;
          buf += ch;
          continue;
        }

        if (ch === "\n") {
          line++;
          buf += ch;
          continue;
        }

        if (ch === "(") {
          if (declLine === 0) declLine = line;
          parenDepth++;
          buf += ch;
          continue;
        }
        if (ch === ")") {
          if (parenDepth > 0) parenDepth--;
          buf += ch;
          continue;
        }

        if (parenDepth === 0 && ch === ";") {
          if (stack.length) flushDecl(stack[stack.length - 1], buf, declLine || line);
          buf = "";
          declLine = 0;
          continue;
        }

        if (parenDepth === 0 && ch === "{") {
          stack.push({
            selector: buf.trim().replace(/\s+/g, " "),
            startLine: line,
            declarations: []
          });
          buf = "";
          declLine = 0;
          continue;
        }

        if (parenDepth === 0 && ch === "}") {
          if (stack.length) {
            var closed = stack.pop();
            flushDecl(closed, buf, declLine || line);
            blocks.push(closed);
          }
          buf = "";
          declLine = 0;
          continue;
        }

        if (declLine === 0 && !/\s/.test(ch)) declLine = line;
        buf += ch;
      }

      cssBlocksCache.set(source, blocks);
      return blocks;
    }

    var cssDir = path.join(ROOT, "assets", "css");
    var parityFiles = fs.existsSync(cssDir)
      ? fs
          .readdirSync(cssDir)
          .filter(function (f) {
            return f.endsWith(".css");
          })
          .sort()
          .map(function (f) {
            return "assets/css/" + f;
          })
      : ["assets/css/styles.css", "assets/css/cart.css"];
    var backdropBlocksChecked = 0;
    var vhMaxHeightBlocksChecked = 0;
    var unprefixedBackdrop = [];
    var vhOnlyMaxHeight = [];

    parityFiles.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) {
        fail(rel, "missing");
        return;
      }
      var src = readTextCached(full);
      var blocks = parseCssBlocks(src);
      blocks.forEach(function (block) {
        var label = rel + ":" + block.startLine + " (" + (block.selector || "<anonymous>") + ")";
        var backdropDecls = block.declarations.filter(function (d) {
          return d.prop === "backdrop-filter";
        });
        if (backdropDecls.length) {
          backdropBlocksChecked++;
          var webkitBackdropDecls = block.declarations.filter(function (d) {
            return d.prop === "-webkit-backdrop-filter";
          });
          backdropDecls.forEach(function (bd) {
            var matched = webkitBackdropDecls.some(function (wd) {
              return wd.val === bd.val;
            });
            if (!matched) {
              unprefixedBackdrop.push(
                label +
                  " has backdrop-filter: " +
                  bd.val +
                  " without matching -webkit-backdrop-filter"
              );
            }
          });
        }

        var maxHeightDecls = block.declarations.filter(function (d) {
          return d.prop === "max-height";
        });
        for (var j = 0; j < maxHeightDecls.length; j++) {
          if (/\b100vh\b/i.test(maxHeightDecls[j].val)) {
            vhMaxHeightBlocksChecked++;
            var hasDvhAfter = false;
            for (var k = j + 1; k < maxHeightDecls.length; k++) {
              if (/\b100dvh\b/i.test(maxHeightDecls[k].val)) {
                hasDvhAfter = true;
                break;
              }
            }
            if (!hasDvhAfter) {
              vhOnlyMaxHeight.push(
                label +
                  " declares max-height: " +
                  maxHeightDecls[j].val +
                  " without a 100dvh override"
              );
            }
          }
        }
      });
    });

    if (!backdropBlocksChecked) {
      fail(
        "CSS backdrop-filter parity scan",
        "0 backdrop-filter blocks found -- the parser or stylesheets changed and nothing was checked"
      );
    } else if (unprefixedBackdrop.length) {
      unprefixedBackdrop.forEach(function (msg) {
        fail("missing -webkit-backdrop-filter", msg);
      });
    } else {
      ok(
        "all " +
          backdropBlocksChecked +
          " backdrop-filter blocks across styles.css & cart.css carry matching -webkit-backdrop-filter"
      );
    }

    if (!vhMaxHeightBlocksChecked) {
      fail(
        "CSS 100vh max-height parity scan",
        "0 100vh max-height blocks found -- the parser or stylesheets changed and nothing was checked"
      );
    } else if (vhOnlyMaxHeight.length) {
      vhOnlyMaxHeight.forEach(function (msg) {
        fail("100vh max-height without 100dvh override", msg);
      });
    } else {
      ok(
        "all " +
          vhMaxHeightBlocksChecked +
          " 100vh max-height blocks across styles.css & cart.css carry a 100dvh override"
      );
    }

    /* Deprecated CSS properties that are obsolete in ES2020-era browsers and
     should not reappear in storefront or admin stylesheets. Scoped to exact
     property names so valid vendor-prefixed properties like
     -webkit-backdrop-filter and -webkit-line-clamp never trigger false
     positives. */
    section("Deprecated CSS properties");
    var DEPRECATED_CSS_PROPS = {
      "-webkit-overflow-scrolling":
        "remove (native momentum scrolling is standard in modern browsers)",
      "-webkit-appearance": "use appearance instead",
      "-moz-appearance": "use appearance instead",
      "-webkit-box-shadow": "use box-shadow instead",
      "-webkit-mask-image": "use mask-image instead",
      "-webkit-mask-repeat": "use mask-repeat instead",
      "-webkit-mask-position": "use mask-position instead",
      "-webkit-mask-size": "use mask-size instead",
      clip: "use clip-path: inset(50%) instead",
      "page-break-before": "use break-before instead",
      "page-break-after": "use break-after instead",
      "page-break-inside": "use break-inside instead"
    };

    var cssDirs = ["assets/css", "admin"];
    var cssFiles = [];
    cssDirs.forEach(function (dirRel) {
      var dirFull = path.join(ROOT, dirRel);
      if (!fs.existsSync(dirFull)) {
        fail("Deprecated CSS scan directory missing", dirRel);
        return;
      }
      (function walkCss(curDir) {
        fs.readdirSync(curDir)
          .sort()
          .forEach(function (entry) {
            var full = path.join(curDir, entry);
            var stat = fs.statSync(full);
            if (stat.isDirectory()) walkCss(full);
            else if (entry.endsWith(".css")) {
              cssFiles.push(path.relative(ROOT, full).replace(/\\/g, "/"));
            }
          });
      })(dirFull);
    });

    var deprecatedDeclsChecked = 0;
    var deprecatedViolations = [];
    cssFiles.forEach(function (rel) {
      var src = readTextCached(path.join(ROOT, rel));
      var blocks = parseCssBlocks(src);
      blocks.forEach(function (block) {
        block.declarations.forEach(function (d) {
          deprecatedDeclsChecked++;
          if (Object.hasOwn(DEPRECATED_CSS_PROPS, d.prop)) {
            deprecatedViolations.push({
              prop: d.prop,
              detail:
                rel +
                ":" +
                d.line +
                " (" +
                (block.selector || "<anonymous>") +
                ") declares " +
                d.prop +
                " -- " +
                DEPRECATED_CSS_PROPS[d.prop]
            });
          }
        });
      });
    });

    if (!cssFiles.length || !deprecatedDeclsChecked) {
      fail(
        "Deprecated CSS property scan",
        cssFiles.length +
          " stylesheets / " +
          deprecatedDeclsChecked +
          " declarations checked -- expected stylesheets under assets/css/ and admin/"
      );
    } else if (deprecatedViolations.length) {
      deprecatedViolations.forEach(function (v) {
        fail("deprecated CSS property " + v.prop, v.detail);
      });
    } else {
      ok(
        "0 deprecated CSS properties across " +
          cssFiles.length +
          " stylesheets (" +
          deprecatedDeclsChecked +
          " declarations checked)"
      );
    }
  })();

  /* ---------- 3) JSON-LD validity ---------- */
  section("JSON-LD validity");
  /* Every shipped page: the top-level ones AND the generated product and
   journal pages, which carry the Product / BlogPosting blocks CMS text flows
   into most. The three below are thank-you / utility pages with no
   structured data by design; every other page must carry at least one block,
   so a generator that silently stops emitting one fails here rather than
   leaving this loop with nothing to check. */
  var JSONLD_EXEMPT = ["404.html", "thank-you.html", "welcome.html"];
  var jsonLdPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
  var jsonLdBlockCount = 0;
  jsonLdPages.forEach(function (page) {
    var full = path.join(ROOT, page);
    if (!fs.existsSync(full)) {
      fail(page, "file missing");
      return;
    }
    var blocks = extractJsonLdBlocksCached(full);
    var n = 0;
    blocks.forEach(function (blk) {
      n++;
      jsonLdBlockCount++;
      var label = page + " JSON-LD block #" + n;
      var jsonText = blk.text;
      try {
        JSON.parse(jsonText);
        ok(label);
      } catch (e) {
        fail(label, e.message);
      }
      /* Valid JSON is not enough inside <script>: "</script" in any case closes
       the block, and "<!--" + "<script" sends the parser into its escaped
       state. The build writes every "<" as < (escapeJsonForScript), so
       ANY raw "<" in a body means a value reached the page unescaped. */
      if (jsonText.indexOf("<") !== -1) {
        fail(label, 'holds a raw "<" -- a value was written without escapeJsonForScript()');
      }
    });
    /* With the Journal off, or empty, journal.html is a "coming soon" notice. */
    var emptyJournal = page === "journal.html" && !generatedPages("journal").length;
    if (n === 0 && !emptyJournal && JSONLD_EXEMPT.indexOf(page) === -1) {
      fail(page, "carries no JSON-LD block");
    }
  });
  if (jsonLdBlockCount === 0) {
    fail("JSON-LD validity", "no JSON-LD blocks found on any page -- nothing was checked");
  } else {
    ok(jsonLdBlockCount + " JSON-LD blocks across " + jsonLdPages.length + " pages checked");
  }

  /* ---------- 4) Internal links + images resolve to real files ---------- */
  section("Internal links & asset references");
  var badLinks = [];
  PAGES.forEach(function (page) {
    var full = path.join(ROOT, page);
    if (!fs.existsSync(full)) return;
    var html = fs.readFileSync(full, "utf8");
    var refs = html.match(/(?:href|src)="([^"]+)"/g) || [];
    refs.forEach(function (r) {
      var m = r.match(/"([^"]+)"$/);
      if (!m) return;
      var target = m[1].replace(/<!--[\s\S]*?-->/g, "");
      if (/^(https?:|mailto:|tel:|#|data:|\/\/)/.test(target)) return;
      var clean = target.split("#")[0].split("?")[0];
      if (!clean) return;
      /* Served by a proxy rule, not by a file in the publish root. Asserted for
       real -- that the rule exists in all three config files -- by
       scripts/analytics.test.js; skipping it here without that would just be
       an exemption. */
      if (clean === analyticsProxy.ANALYTICS_SCRIPT_PATH) return;
      if (!fs.existsSync(path.join(ROOT, clean))) badLinks.push(page + " -> " + target);
    });
  });
  if (!badLinks.length)
    ok("all internal href/src targets resolve (" + PAGES.length + " pages checked)");
  else
    badLinks.forEach(function (b) {
      fail("broken reference", b);
    });

  var imgRefs = new Set();
  []
    .concat(
      PAGES.map(function (p) {
        return path.join(ROOT, p);
      }),
      [
        "assets/js/products-data.js",
        "assets/js/image-manifest.js",
        "assets/data/products.json",
        "assets/data/content.json"
      ].map(function (p) {
        return path.join(ROOT, p);
      })
    )
    .forEach(function (f) {
      if (!fs.existsSync(f)) return;
      var text = fs.readFileSync(f, "utf8");
      (text.match(/assets\/img\/[A-Za-z0-9_\-.]+/g) || []).forEach(function (m) {
        imgRefs.add(m);
      });
    });
  var missingImgs = Array.from(imgRefs).filter(function (r) {
    return !fs.existsSync(path.join(ROOT, r));
  });
  /* A floor, not a coverage target: this set is built by regex-scanning pages,
   so if that scan ever broke the filter below would find nothing missing and
   report "all 0 referenced image paths exist" as a pass. */
  if (!imgRefs.size) {
    fail(
      "image reference scan found any references at all",
      "0 refs scanned -- the check below would pass vacuously"
    );
  } else if (!missingImgs.length)
    ok("all " + imgRefs.size + " referenced image paths exist on disk");
  else
    missingImgs.forEach(function (m) {
      fail("missing image file", m);
    });

  /* ---------- 5) image-manifest.js: AVIF + WebP coverage ---------- */
  section("Responsive image manifest (AVIF + WebP coverage)");
  var manifestPath = path.join(ROOT, "assets/js/image-manifest.js");
  var manifest = {};
  if (!fs.existsSync(manifestPath)) {
    fail("assets/js/image-manifest.js", "missing -- run npm run optimize-images");
  } else {
    global.window = {};
    try {
      delete require.cache[require.resolve(manifestPath)];
    } catch (e) {
      /* not loaded yet, fine */
    }
    require(manifestPath);
    manifest = global.window.YL_IMAGES || {};
  }
  var manifestKeys = Object.keys(manifest);
  if (!manifestKeys.length) fail("image-manifest.js", "no entries found");
  else {
    var incomplete = manifestKeys.filter(function (k) {
      var v = manifest[k].variants;
      return !v || !v.avif || !v.avif.length || !v.webp || !v.webp.length;
    });
    if (!incomplete.length) ok(manifestKeys.length + " photos, all with AVIF + WebP variants");
    else
      incomplete.forEach(function (k) {
        fail("incomplete variants", k);
      });

    // Every variant file the manifest claims to exist actually needs to.
    var missingVariantFiles = [];
    manifestKeys.forEach(function (k) {
      var v = manifest[k].variants;
      ["avif", "webp"].forEach(function (fmt) {
        (v[fmt] || []).forEach(function (variant) {
          if (!fs.existsSync(path.join(ROOT, variant.file))) missingVariantFiles.push(variant.file);
        });
      });
    });
    if (!missingVariantFiles.length) ok("every manifest variant file exists on disk");
    else
      missingVariantFiles.forEach(function (f) {
        fail("manifest references missing file", f);
      });

    // Generated variants must live in assets/img-optimized/, never in assets/img/
    // (so Sveltia CMS's media picker stays free of build artifacts and standalone
    // .webp uploads never collide with generated files). Only a standalone .webp
    // source's own full-size fallback may point to assets/img/.
    var imgOptimizedDir = path.join(ROOT, "assets/img-optimized");
    if (!fs.existsSync(imgOptimizedDir)) {
      fail("assets/img-optimized/", "directory is missing -- run npm run optimize-images");
    } else {
      var optEntries = fs.readdirSync(imgOptimizedDir).filter(function (f) {
        return /\.(avif|webp)$/i.test(f);
      });
      if (!optEntries.length) {
        fail("assets/img-optimized/", "contains 0 generated .avif/.webp variants");
      } else {
        ok("assets/img-optimized/ contains " + optEntries.length + " generated variant files");
      }
    }

    var imgSourceDir = path.join(ROOT, "assets/img");
    var imgSourceEntries = fs.readdirSync(imgSourceDir).filter(function (f) {
      try {
        return !fs.statSync(path.join(imgSourceDir, f)).isDirectory();
      } catch (e) {
        return true;
      }
    });
    var optimizeImages = require("./optimize-images.js");
    var strayGeneratedInImg = [];
    var strayCheckFailed = false;
    try {
      strayGeneratedInImg = optimizeImages.findStrayFilesInImgDir(imgSourceEntries, manifest);
    } catch (err) {
      strayCheckFailed = true;
      fail("assets/img/ source classification", err.message);
    }
    if (!strayCheckFailed) {
      if (!strayGeneratedInImg.length) {
        ok(
          "assets/img/ contains no stray .avif or unregistered .webp files (all .webp sources registered in manifest)"
        );
      } else {
        strayGeneratedInImg.forEach(function (item) {
          fail("generated variant inside assets/img/", item.file + " (" + item.reason + ")");
        });
      }
    }

    var misplacedVariants = [];
    manifestKeys.forEach(function (k) {
      var v = manifest[k].variants;
      (v.avif || []).forEach(function (variant) {
        if (!/^assets\/img-optimized\//.test(variant.file)) {
          misplacedVariants.push(k + " -> " + variant.file);
        }
      });
      (v.webp || []).forEach(function (variant) {
        var isStandaloneWebpFallback = variant.file === k && /\.webp$/i.test(k);
        if (!isStandaloneWebpFallback && !/^assets\/img-optimized\//.test(variant.file)) {
          misplacedVariants.push(k + " -> " + variant.file);
        }
      });
    });
    if (!misplacedVariants.length) {
      ok("all manifest variants point under assets/img-optimized/ (or standalone .webp fallback)");
    } else {
      misplacedVariants.forEach(function (m) {
        fail("manifest variant outside assets/img-optimized/", m);
      });
    }
  }

  /* ---------- 6) products-data.js schema sanity ---------- */
  section("Product catalog schema");
  var productsDataPath = path.join(ROOT, "assets/js/products-data.js");
  var PRODUCTS = [];
  if (!fs.existsSync(productsDataPath)) {
    fail("assets/js/products-data.js", "missing -- run npm run build-data");
  } else {
    try {
      delete require.cache[require.resolve(productsDataPath)];
    } catch (e) {
      /* not loaded yet, fine */
    }
    require(productsDataPath);
    PRODUCTS = (global.window.YL_PRODUCTS && global.window.YL_PRODUCTS.products) || [];
  }
  if (fs.existsSync(productsDataPath) && !PRODUCTS.length)
    fail("products-data.js", "no products found");
  var REQUIRED_FIELDS = ["id", "name", "category", "price", "image", "blurb"];

  /* The only product categories with nothing to declare: printed apparel and the
   digital gift card. Everything else is something applied to skin and must
   list what is in it -- the PDP, the JSON-LD and the label all read from that
   array. Keep this list, not the individual product ids: a new salve must fail
   the check, a new t-shirt must not need an entry here. */
  var INGREDIENTS_EXEMPT_CATEGORIES = cmsRules.INGREDIENTS_EXEMPT_CATEGORIES;
  var exemptCategoriesInUse = PRODUCTS.filter(function (p) {
    return INGREDIENTS_EXEMPT_CATEGORIES.indexOf(p.category) !== -1;
  });
  if (exemptCategoriesInUse.length)
    ok(
      "ingredients allowlist covers " +
        exemptCategoriesInUse.length +
        " product(s) in " +
        JSON.stringify(INGREDIENTS_EXEMPT_CATEGORIES)
    );
  else
    fail(
      "ingredients allowlist " +
        JSON.stringify(INGREDIENTS_EXEMPT_CATEGORIES) +
        " matches no product -- delete it rather than leaving a dead exemption"
    );

  /* Size labels are matched byte-for-byte: workers/checkout.js resolves a
   client's variant against the catalog's own label (whitespace collapsed, not
   stripped), cart.js drops a stored line whose label no longer matches, and
   the label is printed into the Stripe line-item name. One spelling only,
   then -- "2 oz" with a space and lowercase unit, the form every other size
   already used when the 2026-09-08 audit (DI-15) found "2oz"/"1oz" beside
   "10 oz". Returns the offending fragments, empty when the label conforms. */
  var malformedOzFragments = cmsRules.malformedOzFragments;
  var ozLabelCount = 0;

  PRODUCTS.forEach(function (p) {
    var missing = REQUIRED_FIELDS.filter(function (f) {
      return p[f] === undefined || p[f] === null || p[f] === "";
    });
    if (!missing.length) ok(p.id + ": required fields present");
    else fail(p.id + ": missing required field(s)", missing.join(", "));

    cmsRules.validateProductPrice(p).forEach(function (issue) {
      fail(p.id + ": " + issue.message, String(p.price));
    });

    // These optional fields use a truthy/non-empty check rather than a
    // strict `!== undefined` -- the Sveltia CMS admin (see admin/config.yml,
    // docs/DEVELOPMENT.md section 20) writes an untouched optional object field as
    // `null` and an untouched optional list field as `[]`, not as an
    // omitted key, once a product has been saved through the CMS even
    // once. Treat "present but empty/null" the same as "omitted" so a
    // CMS-saved product with no rating/stock/ingredients doesn't trip a
    // false failure here.
    if (p.rating != null) {
      var ratingIssues = cmsRules.validateProductRating(p);
      if (!ratingIssues.length) {
        ok(p.id + ": rating well-formed (" + p.rating.value + " / " + p.rating.count + " reviews)");
      } else {
        ratingIssues.forEach(function (issue) {
          fail(p.id + ": " + issue.message, JSON.stringify(p.rating));
        });
      }
    }

    if (p.stock != null) {
      var stockOk = typeof p.stock === "number" && Number.isInteger(p.stock) && p.stock >= 0;
      if (stockOk) ok(p.id + ": stock well-formed (" + p.stock + ")");
      else
        fail(
          p.id + ": stock must be a non-negative integer (or omitted entirely if not tracked)",
          JSON.stringify(p.stock)
        );
    }

    /* An `ingredients` array used to be checked only when it was already there,
     so a product that shipped without one was silently exempt -- the check
     could not catch the case it exists for (audit "vacuous passes"). Every
     product the shop makes is now required to list its ingredients; the only
     exemptions are the two categories that have none to list, and the
     allowlist is asserted rather than assumed, so a new category cannot join
     it by accident. */
    var ingredientIssues = cmsRules.validateProductIngredients(p);
    if (!ingredientIssues.length) {
      if (!(p.ingredients && p.ingredients.length)) {
        ok(p.id + ": ingredients not required (category '" + p.category + "' is exempt)");
      } else {
        ok(p.id + ": ingredients well-formed (" + p.ingredients.length + " item(s))");
      }
    } else {
      ingredientIssues.forEach(function (issue) {
        fail(p.id + ": " + issue.message, issue.fix);
      });
    }

    if (p.variants) {
      var v = p.variants;
      var variantIssues = cmsRules.validateProductVariants(p);
      variantIssues.forEach(function (issue) {
        fail(p.id + ": " + issue.message);
      });
      if (Array.isArray(v.options) && v.options.length) {
        var labels = v.options.map(function (o) {
          return o.label;
        });
        var countedOptions = v.options.filter(function (o) {
          return o && o.stock !== undefined && o.stock !== null;
        });
        if (countedOptions.length && countedOptions.length === v.options.length) {
          var optionSum = v.options.reduce(function (sum, o) {
            return o.soldOut ? sum : sum + o.stock;
          }, 0);
          if (p.stockByOption === true && p.stock === optionSum)
            ok(p.id + ": stock is the sum of its separately counted options (" + optionSum + ")");
          else
            fail(
              p.id + ": options are counted separately but the build did not total them",
              "stock " + p.stock + ", options total " + optionSum
            );
        }
        v.options.forEach(function (o) {
          if (o && /\d\s*oz\b/i.test(String(o.label))) ozLabelCount++;
        });
        if (!variantIssues.length)
          ok(p.id + ": variants well-formed (" + v.name + ": " + labels.join(", ") + ")");
      }
    }
  });
  if (ozLabelCount > 0) {
    ok("every ounce size label (" + ozLabelCount + ') uses the spaced "N oz" form');
  } else {
    fail(
      "size-label form check found nothing to check",
      "no variant option label matches /\\d+\\s*oz/i -- the salves and soaks are sold by the ounce, so an empty match means the labels moved, not that the rule is satisfied"
    );
  }

  /* ---------- 6a) Sales schema sanity ---------- */
  section("Sales schema sanity");
  try {
    var RAW_CATALOG = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
    );
    var catIds = (RAW_CATALOG.categories || []).map(function (c) {
      return c.id;
    });
    /* The same "N oz" rule as the products-data.js loop above, run on the JSON
     the CMS actually writes: products-data.js is derived from it, and a build
     that has not been re-run yet is exactly when the two disagree. */
    var rawOzBad = [];
    var rawOzCount = 0;
    (RAW_CATALOG.products || []).forEach(function (p) {
      var opts = p && p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      opts.forEach(function (o) {
        if (!o || !/\d\s*oz\b/i.test(String(o.label))) return;
        rawOzCount++;
        var frag = malformedOzFragments(o.label);
        if (frag.length) rawOzBad.push(p.id + " " + JSON.stringify(o.label));
      });
    });
    if (rawOzBad.length) {
      fail(
        'products.json: size labels must use the "N oz" form (one space, lowercase unit)',
        rawOzBad.join(", ")
      );
    } else if (rawOzCount > 0) {
      ok("products.json: every ounce size label (" + rawOzCount + ') uses the spaced "N oz" form');
    } else {
      fail("products.json size-label form check found nothing to check", "no /\\d+\\s*oz/i labels");
    }
    (RAW_CATALOG.products || []).forEach(function (p) {
      cmsRules.validateProductSale(p).forEach(function (issue) {
        fail(p.id + ": " + issue.message);
      });
    });
    cmsRules.validateCategorySales(RAW_CATALOG.sales || [], catIds).forEach(function (issue) {
      if (issue.severity === "error") fail(issue.message);
    });
    ok("Sales schema is valid");
  } catch (e) {
    fail("products.json", "could not parse to validate sales: " + e.message);
  }

  /* ---------- 6a-2) Volume pricing rules schema sanity ---------- */
  section("Volume pricing rules schema sanity");
  try {
    var volRules =
      RAW_CATALOG.volumePricing || (RAW_CATALOG.shop && RAW_CATALOG.shop.volumePricing);
    if (volRules) {
      var volIssues = cmsRules.validateVolumePricing(volRules, catIds).filter(function (issue) {
        return issue.severity === "error";
      });
      volIssues.forEach(function (issue) {
        fail(issue.message);
      });
      if (Array.isArray(volRules) && !volIssues.length) {
        ok("Volume pricing rules schema is valid (" + volRules.length + " rules)");
      }
    } else {
      ok("No volume pricing rules defined (skipping)");
    }
  } catch (e) {
    fail("products.json", "could not validate volume pricing rules: " + e.message);
  }

  /* ---------- 6a-3) Custom box schema sanity ---------- */
  section("Custom box schema sanity");
  try {
    var catalogConfigPath = path.join(ROOT, "assets/data/catalog-config.json");
    var catalogConfig = fs.existsSync(catalogConfigPath)
      ? JSON.parse(fs.readFileSync(catalogConfigPath, "utf8"))
      : null;
    var customBoxCatIds =
      catalogConfig && Array.isArray(catalogConfig.categories)
        ? catalogConfig.categories
            .map(function (c) {
              return c && c.id;
            })
            .filter(Boolean)
        : catIds;
    var customBoxCfg =
      (catalogConfig && catalogConfig.shop && catalogConfig.shop.customBox) ||
      (RAW_CATALOG.shop && RAW_CATALOG.shop.customBox) ||
      null;
    if (customBoxCfg) {
      var customBoxIssues = cmsRules
        .validateCustomBox(customBoxCfg, customBoxCatIds, RAW_CATALOG.products || [])
        .filter(function (issue) {
          return issue.severity === "error";
        });
      customBoxIssues.forEach(function (issue) {
        fail(issue.field || "customBox", issue.message);
      });
      if (!customBoxIssues.length) {
        var eligiblePool = cmsRules.countEligibleCustomBoxProducts(
          RAW_CATALOG.products || [],
          customBoxCfg
        );
        ok(
          "Custom box config is valid (" +
            customBoxCfg.minItems +
            "-" +
            customBoxCfg.maxItems +
            " items, " +
            customBoxCfg.discountPercent +
            "% off, " +
            eligiblePool +
            " eligible products)"
        );
      }
    } else {
      ok("No custom box config defined (skipping)");
    }
    var giftWrapCfg =
      catalogConfig && catalogConfig.shop && catalogConfig.shop.giftWrap !== undefined
        ? catalogConfig.shop.giftWrap
        : RAW_CATALOG.shop && RAW_CATALOG.shop.giftWrap;
    if (
      giftWrapCfg !== undefined &&
      giftWrapCfg !== null &&
      typeof cmsRules.validateGiftWrap === "function"
    ) {
      var giftWrapIssues = cmsRules.validateGiftWrap(giftWrapCfg).filter(function (issue) {
        return issue && issue.severity === "error";
      });
      giftWrapIssues.forEach(function (issue) {
        fail(issue.field || "giftWrap", issue.message);
      });
      if (!giftWrapIssues.length) {
        ok(
          "Gift wrap config is valid (" +
            (giftWrapCfg.enabled === true ? "$" + Number(giftWrapCfg.price).toFixed(2) : "paused") +
            ")"
        );
      }
    }
  } catch (e) {
    fail("catalog-config.json", "could not validate custom box config: " + e.message);
  }

  /* ---------- 6b) Bundles / gift sets schema sanity ---------- */
  section("Bundles / gift sets");
  var BUNDLES = (global.window.YL_PRODUCTS && global.window.YL_PRODUCTS.bundles) || [];
  var FAQ = (typeof RAW_CATALOG === "object" && RAW_CATALOG && RAW_CATALOG.faq) || [];
  if (!BUNDLES.length) {
    console.log("  (no bundles defined -- fine, the shop page just skips that section)");
  } else {
    var productsByIdForBundles = {};
    PRODUCTS.forEach(function (p) {
      if (p && p.id) productsByIdForBundles[p.id] = p;
    });
    var bundleIssues = cmsRules
      .validateBundles(BUNDLES, {
        productsById: productsByIdForBundles,
        requireBundleId: true,
        requireBundleBlurb: true,
        requireDiscountPercent: true
      })
      .filter(function (issue) {
        return issue.severity === "error";
      });
    if (!bundleIssues.length) {
      BUNDLES.forEach(function (b) {
        ok("bundle " + (b.id || "(missing id)") + ": well-formed");
      });
    } else {
      bundleIssues.forEach(function (issue) {
        fail(issue.field || "bundle", issue.message);
      });
    }
  }

  /* ---------- 7) Gift card custom-field round-trip ---------- */
  section("Gift card custom-field syntax round-trip");
  // The gift card is the one product whose price options live directly in
  // static HTML rather than being built at runtime from products.json's
  // variants.options (see build-site-data.js's giftCardOptionsList loop and
  // workers/checkout.js's resolveGiftCardAmountCents(), which parses this
  // same "Preset $NN[+X.XX]" syntax server-side). Check it round-trips here
  // so a bad build-site-data.js edit gets caught before it ships.
  var shopHtmlForGiftCard = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
  var giftCardOptionsMatch = shopHtmlForGiftCard.match(/data-item-custom1-options="([^"]+)"/);
  if (giftCardOptionsMatch) {
    var giftCardParts = giftCardOptionsMatch[1].split("|");
    var giftCardParsedOk = giftCardParts.every(function (part) {
      return /^.+\[[+-]\d+\.\d{2}\]$/.test(part);
    });
    if (giftCardParsedOk)
      ok(
        "shop.html gift card: data-item-custom1-options options parse correctly (" +
          giftCardParts.length +
          " option(s))"
      );
    else
      fail(
        'shop.html gift card: data-item-custom1-options don\'t all match "Label[+X.XX]" pattern',
        giftCardOptionsMatch[1].slice(0, 120) + "…"
      );
  } else {
    fail(
      "shop.html gift card",
      "data-item-custom1-options attribute not found -- run npm run build-data"
    );
  }

  /* ---------- 8) WCAG contrast math (parsed live from styles.css) ---------- */
  section("WCAG 2.2 AA contrast (live-parsed from styles.css)");

  function parseTokens(block) {
    var tokens = {};
    var re = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
    var m;
    while ((m = re.exec(block))) tokens[m[1]] = m[2].trim();
    return tokens;
  }
  function resolveHex(tokens, value, depth) {
    depth = depth || 0;
    if (depth > 5) return null;
    var varMatch = value.match(/^var\(--([a-z0-9-]+)\)$/i);
    if (varMatch)
      return tokens[varMatch[1]] ? resolveHex(tokens, tokens[varMatch[1]], depth + 1) : null;
    var hexMatch = value.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
    return hexMatch ? hexMatch[0] : null;
  }
  function hexToRgb(hex) {
    hex = hex.replace("#", "");
    if (hex.length === 3)
      hex = hex
        .split("")
        .map(function (c) {
          return c + c;
        })
        .join("");
    var num = parseInt(hex, 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  function relLuminance(rgb) {
    var chan = rgb.map(function (c) {
      var s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
  }
  function contrastRatio(hexA, hexB) {
    var lumA = relLuminance(hexToRgb(hexA));
    var lumB = relLuminance(hexToRgb(hexB));
    var lighter = Math.max(lumA, lumB);
    var darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
  }

  // Base (dark theme) tokens live across MULTIPLE unqualified :root{}
  // blocks in this file (a palette block plus a separate "theme-invariant
  // tokens" block) -- merge every one of them, in file order, rather than
  // just the first match, or tokens declared in a later block get missed.
  function mergeAllBlocks(pattern) {
    var merged = {};
    var re = new RegExp(
      pattern.source,
      pattern.flags.indexOf("g") === -1 ? pattern.flags + "g" : pattern.flags
    );
    var m;
    while ((m = re.exec(css))) Object.assign(merged, parseTokens(m[1]));
    return merged;
  }
  var darkTokens = mergeAllBlocks(/:root\s*\{([\s\S]*?)\n\}/);
  var lightOverrides = mergeAllBlocks(/:root\[data-theme=["']light["']\]\s*\{([\s\S]*?)\n\}/);
  var lightTokens = Object.assign({}, darkTokens, lightOverrides);

  // Pairs that matter in practice on this site (foreground token,
  // background token, minimum ratio, human label). 4.5:1 = normal text,
  // 3:1 = large text / non-text UI components per WCAG 2.2 SC 1.4.3 / 1.4.11.
  var PAIRS = [
    ["paper", "ink", 4.5, "body text on primary background"],
    ["paper", "ink-2", 4.5, "body text on card background"],
    ["rose-text", "ink", 4.5, "rose-text on primary background"],
    ["rose-text", "ink-2", 4.5, "rose-text on card background"],
    ["whiskey", "ink", 4.5, "whiskey accent text on primary background"],
    ["whiskey", "ink-2", 4.5, "whiskey accent text on card background"],
    ["whiskey", "ink-3", 4.5, "whiskey accent text on raised card surface"],
    ["on-fill", "rose-dim", 4.5, "button text on filled rose button"],
    // Reverse of the "whiskey accent text" pair above: whiskey as a solid
    // FILL with ink as the text sitting on top (the cart badge). Added
    // after a swarm-audit finding that turned out to be a false positive
    // for this exact pair once actually computed (~7.7:1 dark / ~5.3:1
    // light) -- kept here so any future token change that WOULD break it
    // gets caught automatically instead of relying on manual recheck.
    ["ink", "whiskey", 4.5, "badge/button text on whiskey fill (e.g. cart badge)"],
    ["paper-dim", "ink", 4.5, "muted body text on primary background"],
    ["paper-dim", "ink-2", 4.5, "muted body text on card background"],
    ["paper-dim", "ink-3", 4.5, "muted body text on raised card surface"],
    ["paper-dim", "footer-bg", 4.5, "muted footer text on footer background"],
    ["control-border", "ink", 3.0, "interactive control border on primary background"],
    ["control-border", "ink-2", 3.0, "interactive control border on card background"],
    ["control-border", "ink-3", 3.0, "interactive control border on raised control surface"]
  ];

  [
    ["dark", darkTokens],
    ["light", lightTokens]
  ].forEach(function (pair) {
    var theme = pair[0],
      tokens = pair[1];
    PAIRS.forEach(function (spec) {
      var fgHex = resolveHex(tokens, tokens[spec[0]] || "");
      var bgHex = resolveHex(tokens, tokens[spec[1]] || "");
      if (!fgHex || !bgHex) {
        fail(
          "[" + theme + "] " + spec[3],
          "couldn't resolve --" + spec[0] + " or --" + spec[1] + " to a hex value"
        );
        return;
      }
      var ratio = contrastRatio(fgHex, bgHex);
      var label =
        "[" +
        theme +
        "] " +
        spec[3] +
        " (" +
        fgHex +
        " on " +
        bgHex +
        "): " +
        ratio.toFixed(2) +
        ":1";
      if (ratio >= spec[2]) ok(label);
      else fail(label, "below " + spec[2] + ":1 floor");
    });
  });

  // Static CSS guard: flag fractional `opacity` paired with text `color: var(--...)`
  // on non-disabled, non-hidden active selectors. Stacking fractional opacity over
  // muted semantic tokens (like --paper-dim or --whiskey) silently drags light-mode
  // contrast below WCAG 2.2 AA 4.5:1.
  function splitTopLevelSelectors(selectorText) {
    var parts = [];
    var cur = "";
    var parenDepth = 0;
    var bracketDepth = 0;
    var quote = null;
    for (var i = 0; i < selectorText.length; i++) {
      var ch = selectorText[i];
      if (quote) {
        cur += ch;
        if (ch === "\\" && i + 1 < selectorText.length) {
          cur += selectorText[++i];
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === "(") {
        parenDepth++;
        cur += ch;
      } else if (ch === ")") {
        parenDepth = Math.max(0, parenDepth - 1);
        cur += ch;
      } else if (ch === "[") {
        bracketDepth++;
        cur += ch;
      } else if (ch === "]") {
        bracketDepth = Math.max(0, bracketDepth - 1);
        cur += ch;
      } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }

  function combineNestedSelector(parentSel, childSel) {
    if (!parentSel) return childSel;
    var parents = splitTopLevelSelectors(parentSel);
    var children = splitTopLevelSelectors(childSel);
    var combined = [];
    parents.forEach(function (p) {
      children.forEach(function (c) {
        if (c.indexOf("&") !== -1) combined.push(c.replace(/&/g, p));
        else combined.push(p + " " + c);
      });
    });
    return combined.join(", ");
  }

  function isExemptOpacitySelector(sel) {
    // Disabled controls, hidden/sr-only elements, decorative pseudo-elements/separators,
    // and non-text media/icons are exempt from the active text opacity guard.
    return (
      /:disabled\b|\[disabled\b|\[aria-disabled=["']?true["']?\]|\.is-disabled\b|\.is-sold-out\b/i.test(
        sel
      ) ||
      /\[hidden\b|\.sr-only\b|\.visually-hidden\b|\.is-hidden\b/i.test(sel) ||
      /::(?:before|after)\b|\bsvg\b|\bimg\b|\.hero-separator\b|\.lightbox-close\b/i.test(sel)
    );
  }

  function findFractionalTextOpacityHits(cssText, relPath) {
    // Strip CSS comments while preserving newlines so reported line numbers match the file.
    var stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, function (m) {
      return m.replace(/[^\n]/g, " ");
    });
    var hits = [];
    var stack = [];
    var buf = "";
    var bufStartLine = 1;
    var line = 1;
    var quote = null;

    for (var i = 0; i < stripped.length; i++) {
      var ch = stripped[i];
      if (ch === "\n") line++;
      if (quote) {
        buf += ch;
        if (ch === "\\" && i + 1 < stripped.length) {
          var next = stripped[++i];
          if (next === "\n") line++;
          buf += next;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (!buf.trim()) bufStartLine = line;
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === "{") {
        var prelude = buf.trim().replace(/\s+/g, " ");
        var parent = stack.length ? stack[stack.length - 1] : null;
        var isAtRule = /^@/.test(prelude);
        var isExemptAtRule =
          Boolean(parent && parent.isExemptAtRule) ||
          /^@(?:keyframes|-webkit-keyframes|starting-style)\b/i.test(prelude);
        var effectiveSelector = isAtRule
          ? parent
            ? parent.effectiveSelector
            : ""
          : combineNestedSelector(parent ? parent.effectiveSelector : "", prelude);
        stack.push({
          prelude: prelude,
          effectiveSelector: effectiveSelector,
          decls: "",
          startLine: bufStartLine,
          isAtRule: isAtRule,
          isExemptAtRule: isExemptAtRule
        });
        buf = "";
        bufStartLine = line;
      } else if (ch === "}") {
        var frame = stack.pop();
        if (frame) {
          frame.decls += buf;
          if (!frame.isAtRule && !frame.isExemptAtRule && frame.effectiveSelector) {
            var opMatch = frame.decls.match(/(?:^|;)\s*opacity\s*:\s*(0?\.\d+)\b/i);
            var colorMatch = frame.decls.match(/(?:^|;)\s*color\s*:\s*var\(--([a-z0-9-]+)\b/i);
            if (opMatch && colorMatch) {
              var opVal = parseFloat(opMatch[1]);
              if (opVal > 0 && opVal < 1) {
                var activeSelectors = splitTopLevelSelectors(frame.effectiveSelector).filter(
                  function (sel) {
                    return !isExemptOpacitySelector(sel);
                  }
                );
                if (activeSelectors.length) {
                  hits.push({
                    file: relPath,
                    line: frame.startLine,
                    selector: activeSelectors.join(", "),
                    opacity: opMatch[1],
                    token: "--" + colorMatch[1]
                  });
                }
              }
            }
          }
        }
        buf = "";
        bufStartLine = line;
      } else if (ch === ";") {
        if (stack.length) stack[stack.length - 1].decls += buf + ";";
        buf = "";
        bufStartLine = line;
      } else {
        if (!buf.trim() && !/\s/.test(ch)) bufStartLine = line;
        buf += ch;
      }
    }
    return hits;
  }

  var cssDir = path.join(ROOT, "assets/css");
  var cssFiles = fs
    .readdirSync(cssDir)
    .filter(function (f) {
      return f.endsWith(".css");
    })
    .sort();
  if (!cssFiles.length) {
    fail("CSS text-opacity guard", "no CSS files found in assets/css/");
  } else {
    var opacityHits = [];
    cssFiles.forEach(function (fileName) {
      var relPath = "assets/css/" + fileName;
      var text = fs.readFileSync(path.join(cssDir, fileName), "utf8");
      opacityHits = opacityHits.concat(findFractionalTextOpacityHits(text, relPath));
    });
    if (!opacityHits.length) {
      ok(
        "no fractional opacity paired with text color tokens on active selectors (" +
          cssFiles.length +
          " stylesheets checked)"
      );
    } else {
      opacityHits.forEach(function (hit) {
        fail(
          "CSS fractional text opacity: " + hit.file + ":" + hit.line + " (" + hit.selector + ")",
          "combines color: var(" +
            hit.token +
            ") with opacity: " +
            hit.opacity +
            " -- use a full-opacity semantic color token instead"
        );
      });
    }
  }

  /* ---------- 8b) CSS typography legibility floor (>= 0.75rem / 12px) ---------- */
  section("CSS typography legibility floor (>= 0.75rem / 12px)");

  function splitCssTopLevelArgs(argStr) {
    var args = [];
    var depth = 0;
    var cur = "";
    for (var i = 0; i < argStr.length; i++) {
      var ch = argStr[i];
      if (ch === "(") {
        depth++;
        cur += ch;
      } else if (ch === ")") {
        depth = Math.max(0, depth - 1);
        cur += ch;
      } else if (ch === "," && depth === 0) {
        args.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) args.push(cur.trim());
    return args;
  }

  function parseStaticFontSizePx(expr) {
    var clean = expr.trim();
    if (/^var\(\s*--font-size-micro(?:-mobile)?(?:\s*,\s*([^)]+))?\s*\)$/i.test(clean)) {
      return 12;
    }
    if (/^0(?:px|rem|em|pt)?$/i.test(clean)) {
      return 0;
    }
    var m = clean.match(/^([0-9]*\.?[0-9]+)(rem|px|pt|em)$/i);
    if (!m) return null;
    var n = parseFloat(m[1]);
    var unit = m[2].toLowerCase();
    if (unit === "rem" || unit === "em") return n * 16;
    if (unit === "px") return n;
    if (unit === "pt") return (n * 4) / 3;
    return null;
  }

  function findSub12FontSizeHits(cssText, relPath) {
    var hits = [];
    var stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, function (m) {
      return m.replace(/[^\n]/g, " ");
    });
    var fluidRe = /\b[0-9]*\.?[0-9]+(?:cqi|cqw|vi|vw|svw|lvw|dvw)\b/i;
    var declRe = /(?:^|[\s;{])font-size\s*:\s*([^;{}]+)/gi;
    var m;
    while ((m = declRe.exec(stripped)) !== null) {
      var rawVal = m[1]
        .replace(/\s*!important\s*$/i, "")
        .replace(/\s+/g, " ")
        .trim();
      var line = stripped
        .slice(0, m.index + (m[0].length - m[0].trimStart().length))
        .split("\n").length;
      if (/^(?:inherit|initial|unset|revert)$/i.test(rawVal)) continue;

      var clampMatch = rawVal.match(/^clamp\(([\s\S]+)\)$/i);
      if (clampMatch) {
        var clampArgs = splitCssTopLevelArgs(clampMatch[1]);
        var clampMinPx = clampArgs.length >= 1 ? parseStaticFontSizePx(clampArgs[0]) : null;
        if (clampMinPx === null || clampMinPx < 12) {
          hits.push({
            file: relPath,
            line: line,
            value: rawVal,
            reason: "clamp() minimum must resolve to at least 0.75rem / 12px"
          });
        }
        continue;
      }

      var maxMatch = rawVal.match(/^max\(([\s\S]+)\)$/i);
      if (maxMatch) {
        var maxArgs = splitCssTopLevelArgs(maxMatch[1]);
        var hasValidFloor = maxArgs.some(function (arg) {
          var px = parseStaticFontSizePx(arg);
          return px !== null && px >= 12;
        });
        if (!hasValidFloor) {
          hits.push({
            file: relPath,
            line: line,
            value: rawVal,
            reason: "max() must include a static floor of at least 0.75rem / 12px"
          });
        }
        continue;
      }

      if (fluidRe.test(rawVal)) {
        hits.push({
          file: relPath,
          line: line,
          value: rawVal,
          reason:
            "unclamped container/viewport unit in font-size -- wrap in max(var(--font-size-micro), ...) or clamp(0.75rem, ...)"
        });
        continue;
      }

      var staticPx = parseStaticFontSizePx(rawVal);
      if (staticPx !== null && staticPx > 0 && staticPx < 12) {
        hits.push({
          file: relPath,
          line: line,
          value: rawVal,
          reason:
            "resolves to " +
            Number(staticPx.toFixed(2)) +
            "px (< 12px / 0.75rem) -- use var(--font-size-micro)"
        });
      }
    }
    return hits;
  }

  if (!cssFiles.length) {
    fail("CSS typography floor guard", "no CSS files found in assets/css/");
  } else {
    var stylesRootText = fs.readFileSync(path.join(cssDir, "styles.css"), "utf8");
    var hasMicroToken = /--font-size-micro\s*:\s*0\.75rem\s*;/.test(stylesRootText);
    var hasMicroMobileAlias =
      /--font-size-micro-mobile\s*:\s*var\(\s*--font-size-micro\s*\)\s*;/.test(stylesRootText);
    if (hasMicroToken && hasMicroMobileAlias) {
      ok(
        "assets/css/styles.css defines --font-size-micro: 0.75rem and --font-size-micro-mobile alias"
      );
    } else {
      fail(
        "CSS typography floor token",
        "assets/css/styles.css must define --font-size-micro: 0.75rem and --font-size-micro-mobile: var(--font-size-micro)"
      );
    }

    var fontFloorHits = [];
    cssFiles.forEach(function (fileName) {
      var relPath = "assets/css/" + fileName;
      var text = fs.readFileSync(path.join(cssDir, fileName), "utf8");
      fontFloorHits = fontFloorHits.concat(findSub12FontSizeHits(text, relPath));
    });
    if (!fontFloorHits.length) {
      ok(
        "all font-size declarations meet the 0.75rem / 12px legibility floor (" +
          cssFiles.length +
          " stylesheets checked)"
      );
    } else {
      fontFloorHits.forEach(function (hit) {
        fail(
          "CSS typography floor: " + hit.file + ":" + hit.line,
          hit.reason + " (got: font-size: " + hit.value + ")"
        );
      });
    }
  }

  /* ---------- 9) DOMAIN placeholder not shipped ---------- */
  section("Live-domain placeholder");
  var DOMAIN_PLACEHOLDER = "your-domain-here.com";
  var domainCheckFiles = ["sitemap.xml", "llms.txt", "robots.txt", "shop.html"].concat(PAGES);
  var domainHits = [];
  Array.from(new Set(domainCheckFiles)).forEach(function (rel) {
    var full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) return;
    var text = fs.readFileSync(full, "utf8");
    // Commented-out reminders ("<!-- add once deployed: ... -->") are fine
    // and expected pre-launch -- only count the placeholder where it's
    // live in actual markup/data, i.e. NOT inside an HTML comment.
    var withoutComments = text.replace(/<!--[\s\S]*?-->/g, "");
    if (withoutComments.indexOf(DOMAIN_PLACEHOLDER) !== -1) domainHits.push(rel);
  });
  if (!domainHits.length) {
    ok("no live (non-comment) references to the " + DOMAIN_PLACEHOLDER + " placeholder");
  } else {
    fail(
      "placeholder domain still live in generated output",
      domainHits.join(", ") +
        " -- set a real DOMAIN in scripts/build-site-data.js and re-run npm run build-data"
    );
  }

  /* ---------- 10) Security header config (_headers, Cloudflare limits, retired netlify.toml) ---------- */
  section("Security header config (_headers / Cloudflare Workers Static Assets)");
  function extractHeadersFileCSP() {
    var text = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
    var m = text.match(/\/\*\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+Content-Security-Policy:\s*(.+)/);
    return m ? m[1].trim() : null;
  }
  function parseHeadersBlocks(text) {
    var blocks = [];
    var current = null;
    text.split(/\r?\n/).forEach(function (line) {
      if (!line.trim() || /^\s*#/.test(line)) return;
      if (!/^\s/.test(line)) {
        current = { path: line.trim(), lines: [] };
        blocks.push(current);
      } else if (current) {
        current.lines.push(line.trim());
      }
    });
    return blocks;
  }
  try {
    var secHeadersPath = path.join(ROOT, "_headers");
    var headersText = fs.readFileSync(secHeadersPath, "utf8");
    var cspHeaders = extractHeadersFileCSP();
    if (!cspHeaders) {
      fail("could not extract main CSP from _headers", "run npm run build-security-headers first");
    } else {
      ok("_headers carries the main-site Content-Security-Policy");
    }

    if (fs.existsSync(path.join(ROOT, "netlify.toml"))) {
      fail("netlify.toml has been removed", "Netlify config must not coexist with wrangler.toml");
    } else {
      ok("retired netlify.toml is absent");
    }

    // Cloudflare Workers Static Assets _headers limits: <= 100 rules, <= 2000 chars/line.
    var headerBlocks = parseHeadersBlocks(headersText);
    var headerRuleCount = headerBlocks.reduce(function (sum, b) {
      return sum + b.lines.length;
    }, 0);
    if (headerRuleCount <= 100) {
      ok("_headers stays within Cloudflare 100-rule limit (" + headerRuleCount + " rules)");
    } else {
      fail("_headers exceeds Cloudflare 100-rule limit", headerRuleCount + " rules");
    }
    var longHeaderLines = headersText.split(/\r?\n/).filter(function (l) {
      return l.length > 2000;
    });
    if (longHeaderLines.length === 0) {
      ok("_headers lines all stay within Cloudflare 2000-character limit");
    } else {
      fail(
        "_headers has lines exceeding Cloudflare 2000-character limit",
        longHeaderLines.length + " line(s) > 2000 chars"
      );
    }

    var blockByPath = new Map(
      headerBlocks.map(function (b) {
        return [b.path, b.lines];
      })
    );

    ["/assets/img/*", "/assets/img-optimized/*", "/assets/fonts/*"].forEach(function (p) {
      var lines = blockByPath.get(p) || [];
      if (
        lines.some(function (l) {
          return /^Cache-Control:\s*public,\s*max-age=31536000,\s*immutable$/i.test(l);
        })
      ) {
        ok("_headers marks " + p + " immutable");
      } else {
        fail("_headers marks " + p + " immutable", "missing Cache-Control immutable header");
      }
    });

    ["/assets/css/*", "/assets/js/*", "/sw.js"].forEach(function (p) {
      var lines = blockByPath.get(p) || [];
      if (
        lines.some(function (l) {
          return /^Cache-Control:\s*public,\s*max-age=0,\s*must-revalidate$/i.test(l);
        })
      ) {
        ok("_headers sets " + p + " to must-revalidate");
      } else {
        fail("_headers sets " + p + " to must-revalidate", "missing must-revalidate header");
      }
    });

    ["/orders.html", "/thank-you.html", "/order-status.html", "/welcome.html"].forEach(
      function (p) {
        var lines = blockByPath.get(p) || [];
        if (lines.indexOf("! Referrer-Policy") !== -1) {
          ok("_headers detaches Referrer-Policy on " + p);
        } else {
          fail(
            "_headers detaches Referrer-Policy on " + p,
            "missing '! Referrer-Policy' detach line before Referrer-Policy: no-referrer"
          );
        }
      }
    );
  } catch (e) {
    fail("security header config check", e.message);
  }

  /* ---------- 10b) Top-level .md files are withheld from dist/ ---------- */
  section("Top-level Markdown files are withheld by prepare-publish.js");
  try {
    var prepLib = require("./prepare-publish.js");
    var mdFiles = [];
    var trackedList = getTrackedFiles();
    if (Array.isArray(trackedList)) {
      mdFiles = trackedList.filter(function (f) {
        return f && f.endsWith(".md") && !f.includes("/");
      });
    } else {
      mdFiles = fs.readdirSync(ROOT).filter(function (f) {
        return /\.md$/i.test(f);
      });
    }
    if (mdFiles.length === 0) {
      fail(
        "no top-level .md files found",
        "the repo has README.md at minimum -- the listing broke"
      );
    }
    var unwithheldMd = mdFiles.filter(function (f) {
      return prepLib.classifyEntry(f) !== "withhold";
    });
    if (unwithheldMd.length === 0) {
      ok("prepare-publish.js withholds all " + mdFiles.length + " tracked top-level .md files");
    } else {
      fail("top-level .md files not withheld by prepare-publish.js", unwithheldMd.join(", "));
    }
  } catch (e) {
    fail("top-level .md withhold check", e.message);
  }

  /* ---------- 10b) wrangler.toml + _redirects (Cloudflare Workers Static Assets) ---------- */
  section("Cloudflare Workers Static Assets routing (wrangler.toml + _redirects)");
  try {
    var rootWrangler = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
    if (/^\s*html_handling\s*=\s*"none"/m.test(rootWrangler)) {
      ok('wrangler.toml sets html_handling = "none"');
    } else {
      fail('wrangler.toml sets html_handling = "none"', "missing or changed");
    }
    if (/^\s*not_found_handling\s*=\s*"none"/m.test(rootWrangler)) {
      ok('wrangler.toml sets not_found_handling = "none" (unmatched paths reach site-worker)');
    } else {
      fail('wrangler.toml sets not_found_handling = "none"', "missing or changed");
    }
    if (/^\s*directory\s*=\s*"\.\/dist"/m.test(rootWrangler)) {
      ok('wrangler.toml publishes directory = "./dist"');
    } else {
      fail('wrangler.toml publishes directory = "./dist"', "missing or changed");
    }
    var rwfMatch = /^\s*run_worker_first\s*=\s*\[([^\]]*)\]/m.exec(rootWrangler);
    var rwfVal = rwfMatch ? rwfMatch[1] : "";
    ["/porch-light/*", "/404", "/404.html"].forEach(function (route) {
      if (rwfVal.indexOf('"' + route + '"') !== -1) {
        ok("wrangler.toml run_worker_first covers " + route);
      } else {
        fail("wrangler.toml run_worker_first covers " + route, "missing from run_worker_first");
      }
    });

    var redirectsText = fs.readFileSync(path.join(ROOT, "_redirects"), "utf8");
    var redirectLines = redirectsText
      .split(/\r?\n/)
      .map(function (l) {
        return l.trim();
      })
      .filter(function (l) {
        return l && !l.startsWith("#");
      });
    var redirectSet = new Set(redirectLines);

    // Cloudflare _redirects limits: <= 2000 static, <= 100 dynamic, <= 1000 chars/line.
    var dynamicCount = 0;
    var staticCount = 0;
    var longRedirectLines = [];
    redirectLines.forEach(function (line) {
      if (line.length > 1000) longRedirectLines.push(line);
      var from = line.split(/\s+/)[0] || "";
      if (from.indexOf("*") !== -1 || from.indexOf(":") !== -1) dynamicCount++;
      else staticCount++;
    });
    if (staticCount <= 2000 && dynamicCount <= 100) {
      ok(
        "_redirects stays within Cloudflare limits (" +
          staticCount +
          " static, " +
          dynamicCount +
          " dynamic)"
      );
    } else {
      fail(
        "_redirects exceeds Cloudflare limits",
        staticCount + " static (max 2000), " + dynamicCount + " dynamic (max 100)"
      );
    }
    if (longRedirectLines.length === 0) {
      ok("_redirects lines all stay within Cloudflare 1000-character limit");
    } else {
      fail(
        "_redirects has lines exceeding Cloudflare 1000-character limit",
        longRedirectLines.length + " line(s) > 1000 chars"
      );
    }

    [
      "/ /index.html 200",
      "/index.html / 301",
      "/admin /admin/ 301",
      "/admin/ /admin/index.html 200",
      "/safety /safety.html 200",
      "/order-status.html /orders.html 301",
      "/order-status /orders.html 301"
    ].forEach(function (rule) {
      if (redirectSet.has(rule)) {
        ok("_redirects has rule: " + rule);
      } else {
        fail(
          "_redirects missing required rule",
          rule + " -- re-run npm run build-security-headers"
        );
      }
    });

    var journalOnForRedirects = true;
    try {
      journalOnForRedirects = !!(
        JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")).site || {}
      ).enableJournal;
    } catch (e) {
      void e;
    }
    var shippedPages = fs.readdirSync(ROOT).filter(function (f) {
      return /\.html$/.test(f);
    });
    shippedPages = shippedPages.concat(
      generatedPages("products"),
      journalOnForRedirects ? generatedPages("journal") : []
    );
    var redirectSkip = ["index.html", "safety.html", "404.html", "order-status.html"];
    if (!journalOnForRedirects) redirectSkip.push("journal.html");
    var wantRedirects = shippedPages.filter(function (f) {
      return redirectSkip.indexOf(f) === -1;
    });
    if (wantRedirects.length < 20) {
      fail(
        "clean-URL redirect check found almost no pages",
        "expected the top-level pages plus 20 PDPs, got " + wantRedirects.length
      );
    } else {
      var missingRedirects = wantRedirects.filter(function (rel) {
        var clean = "/" + rel.replace(/\.html$/, "");
        return !redirectSet.has(clean + " /" + rel + " 301");
      });
      if (missingRedirects.length === 0) {
        ok(
          "all " +
            wantRedirects.length +
            " extensionless twins 301 to their canonical .html in _redirects"
        );
      } else {
        fail(
          "_redirects is missing clean-URL 301s",
          missingRedirects.join(", ") + " -- re-run npm run build-security-headers"
        );
      }
    }

    var hasCatchAll = redirectLines.some(function (l) {
      return /^\/\*\s/.test(l);
    });
    var hasProductsSplat = redirectLines.some(function (l) {
      return /^\/products\/\*\s/.test(l);
    });
    var has404Status = redirectLines.some(function (l) {
      return /\s404(\s|$)/.test(l);
    });
    if (!hasCatchAll) ok("_redirects has no /* catch-all rule");
    else fail("_redirects carries a /* catch-all rule", "forbidden on Cloudflare Workers");
    if (!hasProductsSplat)
      ok("_redirects has no /products/* splat (handled by site-worker/index.js)");
    else fail("_redirects carries a /products/* splat", "handled in site-worker/index.js instead");
    if (!has404Status) ok("_redirects uses no status 404 rules (handled by site-worker/index.js)");
    else fail("_redirects uses status 404", "Cloudflare _redirects does not support 404 status");
  } catch (e) {
    fail("wrangler.toml / _redirects check", e.message);
  }

  /* ---------- 10c) brand link + nav label are serializer-proof (C1, N3) ----- */
  section("Header chrome: entity-escaped brand label + named nav landmark");
  (function () {
    var chromePages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    if (chromePages.length < 30) {
      fail(
        "header-chrome check has almost nothing to scan",
        "expected 16 top-level pages plus 20 PDPs, got " + chromePages.length
      );
      return;
    }
    var rawApostrophe = [];
    var entityMissing = [];
    var navUnlabelled = [];
    chromePages.forEach(function (rel) {
      var p = path.join(ROOT, rel);
      if (!fs.existsSync(p)) return;
      var text = fs.readFileSync(p, "utf8");
      if (text.indexOf('class="brand"') === -1) return;
      if (text.indexOf('aria-label="Y\'allternative Living home"') !== -1) rawApostrophe.push(rel);
      if (text.indexOf('aria-label="Y&#39;allternative Living home"') === -1)
        entityMissing.push(rel);
      if (text.indexOf('<nav class="nav" aria-label="Main Navigation">') === -1) {
        navUnlabelled.push(rel);
      }
    });
    if (rawApostrophe.length === 0) {
      ok("no page writes the brand aria-label with a raw apostrophe");
    } else {
      fail(
        "brand aria-label carries a raw apostrophe",
        rawApostrophe.join(", ") +
          " -- write it as Y&#39;allternative so no serializer can split it"
      );
    }
    if (entityMissing.length === 0) {
      ok("all " + chromePages.length + " pages carry the entity-escaped brand aria-label");
    } else {
      fail("brand aria-label missing or altered", entityMissing.join(", "));
    }
    if (navUnlabelled.length === 0) {
      ok('every <nav class="nav"> carries aria-label="Main Navigation"');
    } else {
      fail(
        "nav landmark is unlabelled on some pages",
        navUnlabelled.join(", ") + " -- the generated PDPs and hand-written pages must agree"
      );
    }
  })();

  /* ---------- 10d) Coming-soon PDPs tell the truth (audit C: H1, H2, H3) ----
   Five products are pre-launch. Their PDPs used to render the physical
   trust strip unconditionally ("ships in 1-3 business days", "Secure
   checkout by Stripe") directly under their own October batch date and
   notify-me form (H2); tell visitors "No reviews of this one yet" about
   products whose real Etsy reviews /reviews.html publishes on the same site
   (H1); and hand an SVG to og:image and to schema.org Product.image, where
   no social-card renderer and no product feed accepts one (H3). */
  section("Coming-soon PDPs: no false shipping/checkout, no false 'no reviews', raster images");
  (function () {
    var comingSoonProducts;
    var allProductsForPdp;
    try {
      var pj = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      allProductsForPdp = pj.products || [];
      comingSoonProducts = allProductsForPdp.filter(function (p) {
        return p && p.comingSoon === true;
      });
    } catch (e) {
      fail("coming-soon PDP check could not read products.json", e.message);
      return;
    }
    if (!allProductsForPdp.length) {
      fail(
        "coming-soon PDP check has no catalogue to scan",
        "products.json parsed to zero products"
      );
      return;
    }
    if (!comingSoonProducts.length) {
      /* Not a failure -- but say so out loud rather than printing a green tick
       for a check that examined nothing. */
      console.log("  (no comingSoon products in the catalogue right now -- H1/H2 have no subject)");
    }

    var reviewsById = {};
    try {
      var rj = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8")
      );
      (rj.reviews || []).forEach(function (r) {
        if (!r || !r.productId) return;
        (reviewsById[r.productId] = reviewsById[r.productId] || []).push(r);
      });
    } catch (e) {
      fail("coming-soon PDP check could not read site-reviews.json", e.message);
      return;
    }

    var FALSE_ON_A_PRELAUNCH_PAGE = [
      "ships from Landrum, SC in 1&ndash;3 business days",
      "Secure checkout by Stripe",
      "exchange within 14 days"
    ];
    comingSoonProducts.forEach(function (p) {
      var pdp = path.join(ROOT, "products", p.id + ".html");
      if (!fs.existsSync(pdp)) {
        fail(p.id + ": PDP missing", "run npm run build-data");
        return;
      }
      var html = fs.readFileSync(pdp, "utf8");
      var lied = FALSE_ON_A_PRELAUNCH_PAGE.filter(function (s) {
        return html.indexOf(s) !== -1;
      });
      if (lied.length === 0) {
        ok(p.id + ": pre-launch PDP promises no shipping window, checkout or return clock");
      } else {
        fail(
          p.id + ": pre-launch PDP still promises things it cannot do",
          lied.join(" | ") + " -- gate renderPdpTrustHtml() on comingSoon"
        );
      }
      if (p.estimatedBatchDate) {
        if (html.indexOf("estimated batch date " + p.estimatedBatchDate) !== -1) {
          ok(p.id + ": trust strip states the real batch date (" + p.estimatedBatchDate + ")");
        } else {
          fail(p.id + ": trust strip does not state the batch date", p.estimatedBatchDate);
        }
      }
      var mine = reviewsById[p.id] || [];
      if (mine.length) {
        if (html.indexOf("No reviews of this one yet") === -1) {
          ok(p.id + ": does not claim 'no reviews' while " + mine.length + " are published");
        } else {
          fail(
            p.id + ": PDP says 'No reviews of this one yet'",
            "but site-reviews.json publishes " + mine.length + " review(s) of it"
          );
        }
        var missing = mine.filter(function (r) {
          return html.indexOf(escapeHtml(r.text)) === -1;
        });
        if (missing.length === 0) {
          ok(p.id + ": all " + mine.length + " real reviews are rendered on the PDP");
        } else {
          fail(p.id + ": PDP drops " + missing.length + " of its own published reviews", "");
        }
        if (html.indexOf('<p class="pdp-reviews-summary"><span class="stars"') !== -1) {
          ok(p.id + ": averaged star rating summary rendered from earlier-batch reviews");
        } else {
          fail(p.id + ": PDP with real reviews is missing its averaged star rating summary", "");
        }
      }
    });

    /* H3 applies to the whole catalogue, not just today's five: an SVG must
     never reach a social card or a product feed from any product. */
    var svgInSocial = [];
    allProductsForPdp.forEach(function (p) {
      var pdp = path.join(ROOT, "products", p.id + ".html");
      if (!fs.existsSync(pdp)) return;
      var html = readTextCached(pdp);
      var metaHits =
        html.match(/<meta (?:property="og:image"|name="twitter:image") content="[^"]*"/g) || [];
      if (!metaHits.length) {
        svgInSocial.push(p.id + " (no og:image at all)");
        return;
      }
      metaHits.forEach(function (tag) {
        if (/\.svg"/i.test(tag)) svgInSocial.push(p.id + " " + tag);
      });
      var ld = extractJsonLdBlocksCached(pdp);
      ld.forEach(function (blk) {
        var parsed;
        try {
          parsed = JSON.parse(blk.text);
        } catch (e) {
          return;
        }
        if (!parsed || (parsed["@type"] !== "Product" && parsed["@type"] !== "ProductGroup"))
          return;
        var imgs = [].concat(parsed.image || []);
        if (Array.isArray(parsed.hasVariant)) {
          parsed.hasVariant.forEach(function (v) {
            if (v && v.image) imgs = imgs.concat(v.image);
          });
        }
        imgs.forEach(function (u) {
          if (/\.svg$/i.test(String(u))) svgInSocial.push(p.id + " JSON-LD image " + u);
        });
      });
    });
    if (svgInSocial.length === 0) {
      ok("no PDP hands an SVG to og:image, twitter:image or schema.org Product.image");
    } else {
      fail(
        "SVG reaching a social card or product feed",
        svgInSocial.join(", ") + " -- route it through rasterImagePath() in build-site-data.js"
      );
    }
    [
      "assets/img/placeholder-coming-soon-og.jpg",
      "assets/img/placeholder-coming-soon-1200.png"
    ].forEach(function (rel) {
      if (fs.existsSync(path.join(ROOT, rel))) ok(rel + " exists on disk");
      else
        fail(rel + " is missing", "regenerate it -- see rasterImagePath() in build-site-data.js");
    });
  })();

  /* ---------- 10e) Live chat coverage matches what the privacy policy says
   (audit C, findings L3 and M9) -----------------------------------------
   The Tawk.to loader shipped on the 16 hand-written pages and on none of
   the 20 PDPs, while /privacy.html told readers it was "live on nearly
   every page of this site". 16 of 37 is not nearly every page, and the
   PDPs are exactly where a shopper has a question. Both halves are asserted
   here, together, because either one alone can drift into a lie. */
  section("Live chat coverage (all PDPs) matches the privacy policy's claim");
  (function () {
    var pdpDir = path.join(ROOT, "products");
    if (!fs.existsSync(pdpDir)) {
      fail("chat-coverage check found no products/ directory", "run npm run build-data");
      return;
    }
    var pdps = fs.readdirSync(pdpDir).filter(function (f) {
      return /\.html$/.test(f);
    });
    if (pdps.length < 15) {
      fail("chat-coverage check has almost no PDPs to scan", pdps.length + " found");
      return;
    }
    var withoutChat = pdps.filter(function (f) {
      var text = fs.readFileSync(path.join(pdpDir, f), "utf8");
      return text.indexOf("embed.tawk.to/") === -1 || text.indexOf("Tawk_LoadStart") === -1;
    });
    if (withoutChat.length === 0) {
      ok("all " + pdps.length + " product pages ship the deferred Tawk.to chat loader");
    } else {
      fail(
        withoutChat.length + " product page(s) ship no chat loader",
        withoutChat.join(", ") + " -- see renderTawkChatHtml() in build-site-data.js"
      );
    }
    /* The loader must stay deferred behind a real interaction: an idle-timeout
     fallback put the widget's iframe on screen with no user input and cost
     0.047 CLS on every page. */
    var eager = pdps.filter(function (f) {
      var text = fs.readFileSync(path.join(pdpDir, f), "utf8");
      return text.indexOf('["pointerdown", "keydown", "scroll", "touchstart"]') === -1;
    });
    if (eager.length === 0) ok("the PDP chat loader is deferred behind first interaction");
    else fail("PDP chat loader is not deferred", eager.join(", "));

    var privacyText = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
    if (/live on nearly every page/.test(privacyText)) {
      fail(
        "privacy.html still says the chat is on 'nearly every page'",
        "it is on every page now -- say so, or say the real number"
      );
    } else if (/live on every page of this site/.test(privacyText)) {
      ok("privacy.html states the real (now complete) chat coverage");
    } else {
      fail("privacy.html no longer describes chat coverage at all", "M9 asked for a true claim");
    }
    /* The other half of M9: #reviewForm is on shop, reviews AND all 20 PDPs.
     The policy named 2 of 22 locations, and "where" is what a reader checks
     a privacy policy for. */
    var reviewFormPages = [];
    ["shop.html", "reviews.html"].forEach(function (rel) {
      if (fs.readFileSync(path.join(ROOT, rel), "utf8").indexOf('id="reviewForm"') !== -1) {
        reviewFormPages.push(rel);
      }
    });
    pdps.forEach(function (f) {
      if (fs.readFileSync(path.join(pdpDir, f), "utf8").indexOf('id="reviewForm"') !== -1) {
        reviewFormPages.push("products/" + f);
      }
    });
    if (reviewFormPages.length > 2) {
      if (/on every product page/.test(privacyText)) {
        ok(
          "privacy.html lists product pages among the " +
            reviewFormPages.length +
            " places the review form actually appears"
        );
      } else {
        fail(
          "privacy.html under-reports where the review form lives",
          "it is on " + reviewFormPages.length + " pages, including every PDP"
        );
      }
    } else {
      fail("review-form sweep found it on 2 pages or fewer", "expected shop, reviews and 20 PDPs");
    }
  })();

  /* ---------- 10f) Copy that contradicted other copy (audit C: M1-M5, L11)
   ----------------------------------------------------------------------
   These are one-line regressions to re-introduce and impossible to spot by
   reading a diff, so each is pinned against the shipped page or the CMS
   source it comes from. */
  section("Content integrity: claims the rest of the site contradicts");
  (function () {
    var catalog;
    var content;
    try {
      catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
      content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
    } catch (e) {
      fail("content-integrity check could not read the CMS sources", e.message);
      return;
    }
    var products = catalog.products || [];
    if (!products.length) {
      fail("content-integrity check has no products to scan", "products.json parsed empty");
      return;
    }

    /* M1 -- "prescription" is drug vocabulary, on the same page as the
     sitewide "not medicine" disclaimer, in the shop's own words.

     Checked in BOTH places it lives. shop.html's quiz banner and modal
     subtitles are hand-written static copy, NOT wrapped in a YL: marker, so
     an earlier version of this check that read only content.json reported
     green while the shipped page still said "prescription" twice. Assert
     the bytes production serves as well as the CMS source. */
    var quiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
    var quizCopy = [quiz.subtitle, quiz.modalSubtitle].join(" ");
    var quizCopyIssues = cmsRules.validateQuizCopy(quiz);
    if (!quizCopy.trim()) {
      fail("quiz copy is empty in quiz.json", "nothing to check for M1");
    } else if (quizCopyIssues.length) {
      fail(
        "content.json's quiz copy offers a 'prescription'",
        quizCopyIssues
          .map(function (i) {
            return i.message;
          })
          .join("; ")
      );
    } else {
      ok("content.json's quiz copy offers a match, not a prescription");
    }
    var drugWordPages = [];
    var quizBannerSeen = false;
    PAGES.forEach(function (rel) {
      var fp = path.join(ROOT, rel);
      if (!fs.existsSync(fp)) return;
      var text = fs.readFileSync(fp, "utf8");
      if (/Answer \d+ quick questions/i.test(text)) quizBannerSeen = true;
      if (/prescription/i.test(text)) drugWordPages.push(rel);
    });
    if (!quizBannerSeen) {
      fail("the quiz banner copy was not found on any page", "M1 has no shipped subject to check");
    } else if (drugWordPages.length === 0) {
      ok("no shipped page uses the word 'prescription'");
    } else {
      fail("'prescription' still ships on a page", drugWordPages.join(", "));
    }
    /* The quiz's RESULT header is built at runtime by apothecary-quiz.js, so it is on no
     page for the sweep above to find -- and that is exactly how the first
     pass at this fix missed it. The word also appears in
     SEARCH_SYNONYM_BANNED in build-site-data.js: this repo already refuses
     "prescription" as a search synonym because it reads as a treatment
     claim, while the shop's own quiz was saying it out loud. */
    var quizResultCopy = fs.readFileSync(path.join(ROOT, "assets/js/apothecary-quiz.js"), "utf8");
    if (quizResultCopy.indexOf("Your Apothecary Match") === -1) {
      fail(
        "the quiz result header is missing from apothecary-quiz.js",
        "M1 has no runtime subject to check"
      );
    } else if (/Your Apothecary Prescription/i.test(quizResultCopy)) {
      fail(
        "the quiz still hands the shopper a 'Prescription'",
        "assets/js/apothecary-quiz.js result card"
      );
    } else {
      ok("the quiz result card offers a match, not a prescription");
    }

    /* M2, M3, M4 -- shared product compliance copy checks (methylisothiazolinone
     disclosure, preserved-formula purity overclaims, and pet-safety claims). */
    var allergenMisses = [];
    var purityOverclaims = [];
    var petClaims = [];
    products.forEach(function (p) {
      cmsRules.validateProductComplianceCopy(p).forEach(function (issue) {
        if (issue.ruleId === "product-allergen-disclosure") allergenMisses.push(p.id);
        else if (issue.ruleId === "product-preservative-purity-claim") purityOverclaims.push(p.id);
        else if (issue.ruleId === "product-pet-safety-claim") petClaims.push(p.id);
      });
    });

    if (allergenMisses.length === 0) {
      ok("every product containing methylisothiazolinone names it in its own safety copy");
    } else {
      fail(
        "a known contact allergen is disclosed only in the INCI string",
        allergenMisses.join(", ")
      );
    }

    if (purityOverclaims.length === 0) {
      ok("no preserved formula describes itself as 'pure essential oils'");
    } else {
      fail("'pure essential oils' claimed for a preserved formula", purityOverclaims.join(", "));
    }

    if (petClaims.length === 0) {
      ok("no product makes an affirmative pet-safety claim");
    } else {
      fail(
        "affirmative pet-safety claim in product copy",
        petClaims.join(", ") + " -- use access-control wording instead"
      );
    }

    /* M5 -- the FAQ and policies used to send shoppers to the product page
     for a per-item processing time that does not exist: 19 of 19 physical
     products carry the identical 1-3 day line. Assert BOTH halves: that the
     redirection is gone, and that the thing it lied about is still true. */
    var announcement = (content.site && content.site.announcement) || {};
    var shippingCopyIssues = cmsRules.validateShippingCopy(catalog, {
      announcementText: typeof announcement.text === "string" ? announcement.text : ""
    });
    var faqShipping = (catalog.faq || []).filter(function (f) {
      return /ship|processing/i.test(f.question || "");
    });
    if (!faqShipping.length) {
      ok("no FAQ entry is about shipping, so none can send shoppers to the product page");
    } else {
      var deferralIssues = shippingCopyIssues.filter(function (i) {
        return i.ruleId === "shipping-faq-deferral";
      });
      if (deferralIssues.length === 0) {
        ok("the shipping FAQ answers the processing-time question instead of deferring it");
      } else {
        fail("the FAQ still defers processing time to the product page", deferralIssues[0].fix);
      }
    }
    var policiesText = fs.readFileSync(path.join(ROOT, "policies.html"), "utf8");
    if (/processing times vary by product/i.test(policiesText)) {
      fail("policies.html still says processing times vary by product", "they do not");
    } else {
      ok("policies.html states the real processing time");
    }

    /* policies.html opens with an at-a-glance box. A summary that drifts from
     the policy under it is worse than no summary, so every figure in the box
     (a dollar amount, a number of days) must also appear in the policy text
     below it, and the free-shipping figure must be the one in products.json. */
    var glanceMatch = /<section class="policy-glance"[\s\S]*?<\/section>/.exec(policiesText);
    if (!glanceMatch) {
      fail("policies.html at-a-glance box", "not found");
    } else {
      var normalise = function (html) {
        return html
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/&ndash;|\u2013/g, "-")
          .replace(/<[^>]*>/g, " ");
      };
      var glanceText = normalise(glanceMatch[0]);
      var policyBody = normalise(policiesText.slice(glanceMatch.index + glanceMatch[0].length));
      var figures = glanceText.match(/\$\d+(?:\.\d+)?|\d+(?:-\d+)?\s+(?:business\s+)?days/g) || [];
      if (figures.length < 4) {
        fail(
          "policies.html at-a-glance box",
          "expected at least 4 figures to check, found " + figures.length
        );
      } else {
        /* Whole figures only: "$1" is not found inside "$10", nor "4 days"
         inside "14 days". With indexOf a box saying "a flat $1" and "within
         4 days" passed this check (red team, 2026-12-11). */
        var statesFigure = function (text, fig) {
          var from = 0;
          for (;;) {
            var at = text.indexOf(fig, from);
            if (at === -1) return false;
            var prev = at > 0 ? text.charAt(at - 1) : "";
            var next = text.charAt(at + fig.length);
            var nextTwo = text.slice(at + fig.length, at + fig.length + 2);
            if (!/[0-9.]/.test(prev) && !/[0-9]/.test(next) && !/^\.[0-9]/.test(nextTwo))
              return true;
            from = at + 1;
          }
        };
        var absent = figures.filter(function (fig) {
          return !statesFigure(policyBody, fig);
        });
        if (absent.length) {
          fail(
            "policies.html at-a-glance box states a figure the policy below it does not",
            absent.join(", ")
          );
        } else {
          ok(
            "policies.html at-a-glance: all " +
              figures.length +
              " figures are repeated from the policy text below"
          );
        }
      }
      /* The free-shipping figure, wherever the site states it in a sentence,
       is the one in products.json. The build writes it into all of them
       (applyFreeShippingToCatalog), so this reads the built copy. Only the
       policy has to state it: the FAQ and the announcement are the owner's to
       reword. */
      var rawThreshold = catalog.shop ? catalog.shop.freeShippingThreshold : undefined;
      var thresholdNumber =
        rawThreshold === null || rawThreshold === undefined || rawThreshold === ""
          ? NaN
          : Number(rawThreshold);
      var thresholdDollars = isFinite(thresholdNumber) ? Math.max(thresholdNumber, 0) : 40;
      var promised = [];
      var contentData = fs.readFileSync(path.join(ROOT, "assets/js/content-data.js"), "utf8");
      [
        ["policies.html at-a-glance", glanceText],
        ["policies.html", policyBody],
        ["faq.html", normalise(fs.readFileSync(path.join(ROOT, "faq.html"), "utf8"))],
        ["the announcement", contentData]
      ].forEach(function (source) {
        var re = /orders of \$(\d+(?:\.\d+)?) or more/gi;
        var m;
        while ((m = re.exec(source[1]))) promised.push([source[0], Number(m[1])]);
      });
      var announcementIssues = cmsRules.validateAnnouncementCopy(announcement, {
        freeShippingThreshold: thresholdDollars
      });
      var cmsThresholdMismatches = shippingCopyIssues
        .concat(announcementIssues)
        .filter(function (i) {
          return i.ruleId === "shipping-threshold-mismatch";
        });
      var wrong = promised.filter(function (p) {
        return !(thresholdDollars > 0) || p[1] !== thresholdDollars;
      });
      if (thresholdDollars > 0 && promised.length < 2) {
        fail(
          "free-shipping figure",
          "expected policies.html to state it twice; found " + promised.length + " statement(s)"
        );
      } else if (wrong.length || cmsThresholdMismatches.length) {
        fail(
          "free-shipping figure disagrees with products.json ($" + thresholdDollars + ")",
          wrong
            .map(function (p) {
              return p[0] + " says $" + p[1];
            })
            .concat(
              cmsThresholdMismatches.map(function (i) {
                return i.message;
              })
            )
            .join("; ")
        );
      } else {
        ok(
          "free-shipping figure: all " +
            promised.length +
            " statements match products.json ($" +
            thresholdDollars +
            ")"
        );
      }
    }

    /* L11 -- workers/checkout.js waives shipping at >= the threshold, so an
     exactly-$40.00 cart ships free. "over $40" left that case undefined. */
    var overFortyPages = [];
    ["policies.html", "faq.html", "index.html", "shop.html"].forEach(function (rel) {
      var fp = path.join(ROOT, rel);
      if (!fs.existsSync(fp)) return;
      if (/(?:orders?|shipping)[^<.]{0,40}\bover \$\d/i.test(fs.readFileSync(fp, "utf8"))) {
        overFortyPages.push(rel);
      }
    });
    var cmsOverDollarIssues = shippingCopyIssues
      .concat(cmsRules.validateAnnouncementCopy(announcement))
      .filter(function (i) {
        return i.ruleId === "shipping-over-dollar-wording";
      });
    cmsOverDollarIssues.forEach(function (i) {
      overFortyPages.push(i.field);
    });
    if (overFortyPages.length === 0) {
      ok('free-shipping copy says "$40 or more", matching the >= the Worker actually applies');
    } else {
      fail(
        'free-shipping copy still says "over $40"',
        overFortyPages.join(", ") + " -- the Worker ships a $40.00 cart free"
      );
    }
  })();

  /* ---------- 11) aggregateRating JSON-LD sanity (products/*.html) ---------- */
  section("Per-product aggregateRating JSON-LD");
  var shopHtml = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
  if (!PRODUCTS.length) {
    fail("products/*.html aggregateRating JSON-LD", "PRODUCTS catalogue is empty");
  } else {
    var ratedCount = 0;
    PRODUCTS.forEach(function (prod) {
      var pdpPath = path.join(ROOT, "products", prod.id + ".html");
      if (!fs.existsSync(pdpPath)) {
        fail("products/" + prod.id + ".html", "missing -- run npm run build-data");
        return;
      }
      var pdpBlocks = extractJsonLdBlocksCached(pdpPath);
      var productLd = null;
      pdpBlocks.forEach(function (blk) {
        try {
          var parsed = JSON.parse(blk.text.trim());
          if (parsed && (parsed["@type"] === "Product" || parsed["@type"] === "ProductGroup")) {
            productLd = parsed;
          }
        } catch (e) {
          fail("products/" + prod.id + ".html JSON-LD", "invalid JSON -- " + e.message);
        }
      });
      if (!productLd) {
        fail(
          "products/" + prod.id + ".html Product JSON-LD",
          "block not found -- run npm run build-data"
        );
        return;
      }
      if (productLd.aggregateRating === undefined) return;
      ratedCount++;
      var ar = productLd.aggregateRating;
      var val = Number(ar.ratingValue);
      var cnt = Number(ar.reviewCount);
      var good =
        ar["@type"] === "AggregateRating" &&
        val >= 0 &&
        val <= 5 &&
        Number.isInteger(cnt) &&
        cnt > 0;
      if (good) ok(prod.name + ": aggregateRating well-formed (" + val + " / " + cnt + ")");
      else fail(prod.name + ": aggregateRating malformed", JSON.stringify(ar));
    });
    if (!ratedCount)
      console.log(
        "  (no products currently carry aggregateRating -- fine if none have real reviews yet)"
      );
    var siteReviewsRawForCount = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8")
    );
    var siteReviewsArrForCount = Array.isArray(siteReviewsRawForCount)
      ? siteReviewsRawForCount
      : siteReviewsRawForCount.reviews || [];
    var productsWithDataRating = PRODUCTS.filter(function (p) {
      if (p.rating) return true;
      return siteReviewsArrForCount.some(function (r) {
        return r && r.productId === p.id && r.text && Number.isFinite(Number(r.rating));
      });
    }).length;
    if (ratedCount === productsWithDataRating) {
      ok(
        "aggregateRating present on products/*.html for exactly the " +
          ratedCount +
          " product(s) with real rating or review data -- none fabricated, none missing"
      );
    } else {
      fail(
        "aggregateRating count mismatch",
        ratedCount +
          " in products/*.html JSON-LD vs " +
          productsWithDataRating +
          " products with rating/review data in products-data.js + site-reviews.json -- run npm run build-data"
      );
    }
  }

  /* ---------- 12) Site-submitted reviews (site-reviews-data.js) ----------
   These are hand-added by Savanna after reading a review submission
   email (see that file's header comment + docs/DEVELOPMENT.md section 16) -- nothing
   here auto-publishes, but a typo'd entry could still ship broken markup
   or a bogus rating to the live "Customer Reviews" section, so it gets
   the same shape validation as everything else that reaches the page. */
  section("Site-submitted reviews (site-reviews-data.js)");
  var siteReviewsPath = path.join(ROOT, "assets/js/site-reviews-data.js");
  var SITE_REVIEWS = [];
  if (!fs.existsSync(siteReviewsPath)) {
    fail("assets/js/site-reviews-data.js", "missing -- run npm run build-data");
  } else {
    try {
      delete require.cache[require.resolve(siteReviewsPath)];
    } catch (e) {
      /* not loaded yet, fine */
    }
    require(siteReviewsPath);
    SITE_REVIEWS = global.window.YL_SITE_REVIEWS || [];
  }
  if (!SITE_REVIEWS.length) {
    console.log("  (no site reviews yet -- fine, the site falls back to an empty-state message)");
  } else {
    var reviewProductIds = PRODUCTS.map(function (p) {
      return p.id;
    });
    var seenReviewIds = {};
    SITE_REVIEWS.forEach(function (r, i) {
      var label = "review #" + (i + 1) + (r.id ? " (" + r.id + ")" : "");
      var problems = [];
      if (!r.id || typeof r.id !== "string") problems.push("missing/invalid id");
      else if (seenReviewIds[r.id]) problems.push("duplicate id");
      else seenReviewIds[r.id] = true;
      if (!r.name || typeof r.name !== "string") problems.push("missing/invalid name");
      if (!r.text || typeof r.text !== "string") problems.push("missing/invalid text");
      if (!(
        typeof r.rating === "number" &&
        Number.isInteger(r.rating) &&
        r.rating >= 1 &&
        r.rating <= 5
      )) {
        problems.push("rating must be an integer 1-5");
      }
      if (
        r.productId !== null &&
        r.productId !== undefined &&
        reviewProductIds.indexOf(r.productId) === -1
      ) {
        problems.push(
          'productId "' + r.productId + "\" doesn't match any product in products-data.js"
        );
      }
      if (r.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(r.date))
        problems.push("date must be YYYY-MM-DD");

      if (!problems.length) ok(label + ": well-formed");
      else fail(label, problems.join("; "));
    });
  }

  /* ---------- 13) HTML comments hiding a literal "<script" (regression
   guard) ----------
   Real bug found and fixed this session: shop.html's Gift Up placeholder
   comment used to read "paste the real <div>/<script> snippet", and that
   literal "<script>" text -- even though it's inert, commented-out
   prose -- was enough to fool build-security-headers.js's regex-based
   inline-script extractor (which doesn't parse real HTML, just scans for
   "<script...>...</script>") into treating it as a real opening tag and
   swallowing everything up to the next actual "</script>" as bogus
   "script content". That silently broke the CSP hash generation with no
   error until the mismatched-hash exception happened to fire. Guard
   against this whole bug class recurring in ANY future comment on ANY
   page, not just this one spot. */
  section(
    'HTML comments don\'t contain a literal "<script" (build-security-headers.js regex trap)'
  );
  PAGES.forEach(function (page) {
    var full = path.join(ROOT, page);
    if (!fs.existsSync(full)) return;
    var html = fs.readFileSync(full, "utf8");
    var comments = html.match(/<!--[\s\S]*?-->/g) || [];
    var offenders = comments.filter(function (c) {
      return /<script\b/i.test(c);
    });
    if (!offenders.length) ok(page + ': no comment contains a literal "<script"');
    else
      fail(
        page + ': HTML comment contains literal "<script"',
        'this breaks build-security-headers.js\'s naive tag scanner -- reword the comment to avoid the exact substring "<script"'
      );
  });

  /* ---------- 14) CSP covers every currently-wired third-party integration ---------- */
  section("CSP covers every currently-wired integration domain");
  var cspText = null;
  try {
    cspText = extractHeadersFileCSP();
  } catch (e) {
    /* handled below */
  }
  if (!cspText) {
    fail(
      "CSP domain coverage",
      "couldn't read _headers -- run npm run build-security-headers first"
    );
  } else {
    /* Umami is checked below rather than here: a substring match on "umami.is"
     is satisfied by cloud.umami.is alone, which is exactly how this site
     shipped analytics that recorded nothing. The two hosts live in different
     directives and both are mandatory. */
    var REQUIRED_CSP_SUBSTRINGS = [
      ["feeds.behold.so", "Behold.so (Instagram JSON feed connect-src)"]
    ];
    var liveChatOn;
    try {
      var cspContent = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
      );
      liveChatOn = !!(cspContent.site && cspContent.site.enableLiveChat);
      if (liveChatOn) {
        REQUIRED_CSP_SUBSTRINGS.push(
          ["embed.tawk.to", "Tawk.to (live chat script-src)"],
          ["*.tawk.to", "Tawk.to (connect/frame/img-src)"]
        );
      } else {
        if (cspText.indexOf("tawk.to") === -1) {
          ok("CSP omits Tawk.to origins while site.enableLiveChat is false");
        } else {
          fail(
            "CSP still allows tawk.to while site.enableLiveChat is false",
            "run npm run build-security-headers so disabled chat origins are omitted"
          );
        }
      }
      var kitAction = ((cspContent.site || {}).kitFormAction || "").trim();
      if (!kitAction || kitAction.indexOf("YOUR_") === 0) {
        ok("newsletter endpoint not configured yet -- no CSP origin to require");
      } else if (!/^https:\/\//.test(kitAction)) {
        fail("site.kitFormAction", "expected an https:// URL, got: " + kitAction);
      } else {
        var kitOrigin = "https://" + kitAction.split("/")[2];
        REQUIRED_CSP_SUBSTRINGS.push([kitOrigin, "newsletter form (site.kitFormAction)"]);
      }
    } catch (e) {
      fail("CSP newsletter origin check", "could not read content.json: " + e.message);
    }
    REQUIRED_CSP_SUBSTRINGS.forEach(function (pair) {
      if (cspText.indexOf(pair[0]) !== -1) ok("CSP includes " + pair[0] + " (" + pair[1] + ")");
      else
        fail(
          "CSP missing " + pair[0],
          pair[1] +
            " is wired into the site but not allowlisted -- it'll be silently blocked by the browser"
        );
    });
    /* Analytics takes one of TWO routes, chosen at runtime by
     assets/js/porch-light.js, and the policy has to allow both. Four
     assertions, none optional, because each failure is silent and each is
     silent in a different way:

       script-src cloud.umami.is  -- missing: the direct copy never loads, so
         EVERY visitor is demoted to the proxy and nobody's session id or
         country is their own. The dashboard still fills up. Nothing says why.
       connect-src gateway.umami.is -- missing: the direct copy loads
         perfectly and the browser refuses every pageview and every event it
         sends. This is not hypothetical; it is how this shop's dashboard read
         zero from the day analytics was switched on until 2026-09-02.
       'self' in both -- missing: the loader itself, or the fallback route,
         stops working, and blocked visitors go back to being uncounted.

     Note that a substring match on "umami.is" would pass on cloud.umami.is
     alone, which is exactly the check that let the outage above ship. The
     script origin and the collection origin are different hosts in different
     directives, so they are named separately here. */
    var connectSrcMatch = /connect-src ([^;]*)/.exec(cspText);
    var scriptSrcMatch = /script-src ([^;]*)/.exec(cspText);
    if (!connectSrcMatch || !scriptSrcMatch) {
      fail("CSP analytics directives", "could not find connect-src and script-src in _headers");
    } else {
      if (connectSrcMatch[1].indexOf(analyticsProxy.UMAMI_SEND_ORIGIN) !== -1) {
        ok(
          "CSP connect-src allows " +
            analyticsProxy.UMAMI_SEND_ORIGIN +
            " (where the direct tracker POSTs)"
        );
      } else {
        fail(
          "CSP connect-src does not allow " + analyticsProxy.UMAMI_SEND_ORIGIN,
          "the direct route posts every pageview and event there. cloud.umami.is is only where " +
            "the script is DOWNLOADED from -- allowing just that loads the tracker and then blocks " +
            "all of its data. connect-src was: " +
            connectSrcMatch[1].trim()
        );
      }
      if (scriptSrcMatch[1].indexOf(analyticsProxy.UMAMI_SCRIPT_ORIGIN) !== -1) {
        ok(
          "CSP script-src allows " +
            analyticsProxy.UMAMI_SCRIPT_ORIGIN +
            " (the direct tracker copy, tried first)"
        );
      } else {
        fail(
          "CSP script-src does not allow " + analyticsProxy.UMAMI_SCRIPT_ORIGIN,
          "without it the direct copy never loads and every visitor falls back to the proxy at " +
            analyticsProxy.ANALYTICS_SCRIPT_PATH +
            ", where the session and country are Netlify's"
        );
      }
      [
        [connectSrcMatch, "connect-src", analyticsProxy.ANALYTICS_SEND_PATH],
        [scriptSrcMatch, "script-src", analyticsProxy.ANALYTICS_LOADER_PATH]
      ].forEach(function (triple) {
        if (triple[0][1].indexOf("'self'") !== -1) {
          ok("CSP " + triple[1] + " allows 'self', which serves " + triple[2]);
        } else {
          fail(
            "CSP " + triple[1] + " does not allow 'self'",
            triple[2] + " is served from this origin -- without 'self' the browser blocks it"
          );
        }
      });
    }
    // Regression guard: Google Translate was replaced with a self-hosted,
    // cookieless in-place client localization engine (assets/js/translator.js).
    // No external Google Translate origins or scripts are permitted in the CSP.
    if (!/translate\.google/i.test(cspText)) {
      ok("CSP has no leftover Google Translate references (self-hosted localization)");
    } else {
      fail(
        "CSP still references Google Translate",
        "expected Google Translate to be fully removed from CSP"
      );
    }
    // Regression guard: Snipcart was fully removed in favor of a same-origin
    // cart + Stripe Checkout (see docs/STRIPE-MIGRATION.md). Stripe's hosted
    // checkout page is reached via a top-level redirect, not a fetch/frame/
    // form-action from this origin, so it never needs a CSP entry -- if
    // "snipcart" ever reappears here, something regressed.
    if (!/snipcart/i.test(cspText)) ok("CSP has no leftover Snipcart references");
    else
      fail("CSP still references Snipcart", "expected Snipcart to be fully removed from the CSP");
    // Regression guard: contact & review forms moved to first-party /api/contact
    // and /api/review on our own Cloudflare Worker + Resend; formspree.io should
    // no longer sit in connect-src or form-action.
    if (!/formspree\.io/i.test(cspText)) ok("CSP has no leftover Formspree references");
    else fail("CSP still references Formspree", "expected formspree.io to be removed from the CSP");
  }

  /* ---------- 15) Live chat (Tawk.to) placeholder wired consistently ---------- */
  section("Live chat (Tawk.to) placeholder present + identical on every page");
  var TAWK_RE = /<script>\s*var Tawk_API[\s\S]*?<\/script>/;
  var NO_CHAT_PAGES = ["orders.html", "thank-you.html"];
  var tawkTexts = {};
  PAGES.forEach(function (page) {
    var full = path.join(ROOT, page);
    if (!fs.existsSync(full)) return;
    var html = fs.readFileSync(full, "utf8");
    if (NO_CHAT_PAGES.includes(page)) {
      if (!TAWK_RE.test(html) && html.indexOf("embed.tawk.to") === -1) {
        ok(page + ": omits Tawk.to live chat script on sensitive order/receipt page");
      } else {
        fail(
          page + ": Tawk.to live chat script must be omitted",
          "found Tawk.to script or embed.tawk.to reference on sensitive page"
        );
      }
      return;
    }
    var m = html.match(TAWK_RE);
    if (!m) {
      fail(page + ": Tawk.to placeholder script", "not found");
      return;
    }
    tawkTexts[page] = m[0];
    ok(page + ": Tawk.to placeholder script present");
  });
  var tawkExpectedCount = PAGES.length - NO_CHAT_PAGES.length;
  var tawkUnique = Array.from(new Set(Object.values(tawkTexts)));
  if (Object.keys(tawkTexts).length === tawkExpectedCount && tawkUnique.length === 1) {
    ok("Tawk.to placeholder script is byte-identical across all " + tawkExpectedCount + " pages");
  } else if (Object.keys(tawkTexts).length === tawkExpectedCount) {
    fail(
      "Tawk.to placeholder script text diverges between pages",
      "found " + tawkUnique.length + " distinct version(s) -- should be exactly 1"
    );
  }

  /* ---------- 16) The retired third-party gift-card placeholder stays deleted ----------
   This section used to assert the OPPOSITE: that shop.html still carried a
   hidden #giftUpContainer holding the literal string YOUR_GIFTUP_ID. That
   was an unshipped integration for a third-party gift-card service the shop
   replaced with its own Cloudflare Worker gift-card system, and it was live
   in production's DOM on every visit to /shop.html (audit C, nit N2). The
   integration itself (CMS field, build-time embed, docs) was removed from
   the project on 2026-09-09; this sweep keeps its DOM footprint from coming
   back. The gift-card feature it was supposedly guarding is asserted for
   real below -- the modal, the balance lookup and the Worker route -- so
   nothing stopped being checked when the dead node went. */
  section("Retired third-party gift-card placeholder is gone; the real gift-card path is wired");
  (function () {
    var giftUpLeftovers = [];
    var allPagesForGiftUp = PAGES.slice();
    var giftUpProducts = path.join(ROOT, "products");
    if (fs.existsSync(giftUpProducts)) {
      fs.readdirSync(giftUpProducts)
        .filter(function (f) {
          return /\.html$/.test(f);
        })
        .forEach(function (f) {
          allPagesForGiftUp.push("products/" + f);
        });
    }
    if (allPagesForGiftUp.length < 30) {
      fail("Gift Up! sweep has almost nothing to scan", allPagesForGiftUp.length + " page(s)");
      return;
    }
    allPagesForGiftUp.forEach(function (rel) {
      var fp = path.join(ROOT, rel);
      if (!fs.existsSync(fp)) return;
      var text = fs.readFileSync(fp, "utf8");
      /* Comments explaining the removal are fine; a real element or the
       marker the generator used to fill are not. */
      if (/id="giftUpContainer"/.test(text) || /<!--YL:site\.giftUpId-->/.test(text)) {
        giftUpLeftovers.push(rel);
      }
    });
    if (giftUpLeftovers.length === 0) {
      ok("no page ships the retired #giftUpContainer / YL:site.giftUpId placeholder");
    } else {
      fail("retired Gift Up! placeholder is back in the DOM", giftUpLeftovers.join(", "));
    }
    /* The feature that replaced it, asserted so this section still has a
     subject: the shop's own gift-card modal and its balance lookup. */
    if (/id="giftCardModal"/.test(shopHtml)) ok("shop.html has the on-site #giftCardModal");
    else fail("shop.html", "#giftCardModal not found -- the gift-card section is missing");
    if (/id="tabCheckGiftCardBalance"/.test(shopHtml)) {
      ok("shop.html has the gift-card balance lookup tab");
    } else {
      fail("shop.html", "#tabCheckGiftCardBalance not found");
    }
  })();

  /* ---------- 17) Shop on-site search wired ---------- */
  section("Shop on-site search wired");
  var mainJsText = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
  var shopFiltersJsText = fs.readFileSync(path.join(ROOT, "assets/js/shop-filters.js"), "utf8");
  if (/id="shopSearch"/.test(shopHtml)) ok("shop.html has #shopSearch input");
  else fail("shop.html", "#shopSearch input not found");
  if (/getElementById\("shopSearch"\)/.test(mainJsText + "\n" + shopFiltersJsText))
    ok("shop-filters.js reads #shopSearch");
  else
    fail(
      "shop-filters.js",
      "doesn't reference #shopSearch -- search box would be inert markup with no listener"
    );

  /* ---------- 18) The site's FAQ: schema well-formed, generated
   content matches it, and shop.html preview stays in sync ----------
   There used to be three hand-typed copies of most of this (FAQ JSON-LD,
   visible prose, and a separate shop.html accordion) -- collapsed down to a
   single "faq" array in assets/data/products.json that build-site-data.js
   generates faq.html's JSON-LD + visible Q&A and shop.html's synced
   .faq-accordion preview from. This checks the source data is well-formed,
   that both generated parts of faq.html are actually fresh (not edited by
   hand since the last build-data run), and that shop.html's accordion stays
   in sync with it. */
  section("Site FAQ (single source, no duplication)");
  (function () {
    if (!FAQ.length) {
      fail("products-data.js CATALOG.faq", "no questions found");
      return;
    }
    var seenQuestions = Object.create(null);
    FAQ.forEach(function (item, i) {
      var label = "faq[" + i + "]" + (item.question ? ' "' + item.question + '"' : "");
      var problems = [];
      if (!item.question || typeof item.question !== "string" || !item.question.trim()) {
        problems.push("missing/invalid question");
      } else {
        var trimmedQuestion = item.question.trim();
        if (item.question !== trimmedQuestion) {
          problems.push("question has leading or trailing whitespace");
        }
        var normKey = trimmedQuestion.toLowerCase();
        if (seenQuestions[normKey]) problems.push("duplicate question");
        else seenQuestions[normKey] = true;
      }
      if (!item.answer || typeof item.answer !== "string" || !item.answer.trim()) {
        problems.push("missing/invalid answer");
      }
      if (!problems.length) ok(label + ": well-formed");
      else fail(label, problems.join("; "));
    });

    var faqHtml = readTextCached(path.join(ROOT, "faq.html"));

    // JSON-LD freshness: rebuild what it SHOULD say from FAQ and compare.
    var expectedLd = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: FAQ.map(function (item) {
        return {
          "@type": "Question",
          name: item.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: markdownToPlainText(item.answer)
          }
        };
      })
    };
    var ldMatch = faqHtml.match(
      /<script type="application\/ld\+json">\n(\{\s*\n\s*"@context": "https:\/\/schema\.org",\s*\n\s*"@type": "FAQPage"[\s\S]*?\n)<\/script>/
    );
    if (!ldMatch) {
      fail("faq.html FAQPage JSON-LD", "block not found -- run npm run build-data");
    } else {
      try {
        var actualLd = JSON.parse(ldMatch[1]);
        if (JSON.stringify(actualLd) === JSON.stringify(expectedLd)) {
          ok(
            "faq.html FAQPage JSON-LD matches products-data.js's faq array (" +
              FAQ.length +
              " question(s))"
          );
        } else {
          fail(
            "faq.html FAQPage JSON-LD is stale",
            "doesn't match products-data.js's faq array -- run npm run build-data"
          );
        }
      } catch (e) {
        fail("faq.html FAQPage JSON-LD", "invalid JSON -- " + e.message);
      }
    }

    // Visible prose freshness: pull every <div class="reveal" id="faq-N">
    // block out of the FAQ:START/FAQ:END markers and compare to FAQ.
    var markerMatch = faqHtml.match(/<!-- FAQ:START[\s\S]*?-->\n([\s\S]*?)\n\s*<!-- FAQ:END -->/);
    if (!markerMatch) {
      fail("faq.html FAQ:START/FAQ:END markers", "not found -- run npm run build-data");
    } else {
      var itemRe =
        /<div class="reveal" id="faq-\d+"[^>]*>\s*<h2>([\s\S]*?)<\/h2>\s*([\s\S]*?)\s*<\/div>/g;
      var m,
        visibleItems = [];
      while ((m = itemRe.exec(markerMatch[1])))
        visibleItems.push({ q: m[1].trim(), a: m[2].trim() });
      var expectedItems = FAQ.map(function (item) {
        return {
          q: escapeHtml(item.question),
          a: renderMarkdown(item.answer, { headingLevel: 3 })
        };
      });
      if (JSON.stringify(visibleItems) === JSON.stringify(expectedItems)) {
        ok("faq.html visible FAQ prose matches products-data.js's faq array");
      } else {
        fail(
          "faq.html visible FAQ prose is stale",
          "doesn't match products-data.js's faq array -- run npm run build-data"
        );
      }
      var catAttrCount = (markerMatch[1].match(/data-faq-category="[^"]+"/g) || []).length;
      if (
        /<!-- FAQ_FILTERS:START -->[\s\S]*?<!-- FAQ_FILTERS:END -->/.test(faqHtml) &&
        catAttrCount === FAQ.length
      ) {
        ok(
          "faq.html has FAQ_FILTERS toolbar and data-faq-category on all " + FAQ.length + " items"
        );
      } else {
        fail(
          "faq.html FAQ_FILTERS / data-faq-category",
          "missing FAQ_FILTERS markers or data-faq-category count (" +
            catAttrCount +
            " vs " +
            FAQ.length +
            ") -- run npm run build-data"
        );
      }
    }

    // Milestone 3: shop.html carries an on-site FAQ accordion section (#shop-faq) synced from products-data.js
    if (/class="faq-accordion"/.test(shopHtml) && /href="faq\.html"/.test(shopHtml)) {
      ok("shop.html has on-site FAQ accordion (.faq-accordion) and links to full faq.html");
    } else {
      fail(
        "shop.html",
        "missing .faq-accordion or link to faq.html -- expected on-site FAQ section synced from products-data.js"
      );
    }
  })();

  /* ---------- 19) Bundle pricing sanity (recomputed straight from
   products-data.js, no generated artifact to go stale) ----------
   Bundle price used to live in a separately-generated snipcart-
   products.json manifest, which could drift out of sync with the real
   catalog if someone forgot to rebuild. That's gone now: main.js's
   bundlesHTML() computes each bundle's price live in the browser, every
   page load, straight from window.YL_PRODUCTS -- so there's no static
   snapshot left to freshness-check against. What's still worth catching
   here is a bundle whose discount formula produces a nonsensical price
   (zero, negative, or not actually cheaper than buying the items apart),
   which would ship a broken-looking price to the shop page. */
  section("Bundle pricing sanity (recomputed from products-data.js)");
  if (!BUNDLES.length) {
    console.log("  (no bundles defined -- nothing to sanity-check)");
  } else {
    var PRODUCTS_BY_ID_QA = {};
    PRODUCTS.forEach(function (p) {
      PRODUCTS_BY_ID_QA[p.id] = p;
    });
    BUNDLES.forEach(function (b) {
      var missing = b.productIds.filter(function (id) {
        return !PRODUCTS_BY_ID_QA[id];
      });
      if (missing.length) return; // already reported as a failure in section 6b
      var fullPrice = b.productIds.reduce(function (sum, id) {
        var original = PRODUCTS_BY_ID_QA[id].originalPrice || PRODUCTS_BY_ID_QA[id].price;
        return sum + original;
      }, 0);
      var bundlePrice = Math.round(fullPrice * (1 - (b.discountPercent || 0) / 100) * 100) / 100;
      if (bundlePrice <= 0) {
        fail("bundle-" + b.id + ": computed price is not positive", "$" + bundlePrice);
      } else if (bundlePrice >= fullPrice) {
        fail(
          "bundle-" + b.id + ": computed price isn't actually a discount off the full price",
          "$" + bundlePrice.toFixed(2) + " >= $" + fullPrice.toFixed(2)
        );
      } else {
        ok(
          "bundle-" +
            b.id +
            ": computed price $" +
            bundlePrice.toFixed(2) +
            " (full $" +
            fullPrice.toFixed(2) +
            ") is sane"
        );
      }
    });
  }

  /* ---------- 20) products-data.js is a fresh, faithful generated mirror
   of products.json (data-flow-flip freshness check) ----------
   Since the CMS work this session, assets/data/products.json is the
   canonical, hand/CMS-edited source and assets/js/products-data.js is
   100% generated FROM it by build-site-data.js (previously the reverse
   direction) -- see that script's header comment. If someone hand-edits
   one without re-running the build, or a future refactor breaks the
   generation step, this catches it immediately rather than shipping a
   stale/divergent catalog to the live site. */
  section("products-data.js matches assets/data/products.json (data-flow-flip freshness)");
  var productsJsonPath = path.join(ROOT, "assets/data/products.json");
  if (!fs.existsSync(productsJsonPath)) {
    fail("assets/data/products.json", "file missing");
  } else {
    try {
      var canonicalCatalog = JSON.parse(fs.readFileSync(productsJsonPath, "utf8"));
      // Mirror build-site-data.js's sale baking (its "Process Products" step):
      // the generated catalog carries sale-adjusted price/originalPrice/sale
      // keys, so the raw source needs the same transform before deep-comparing.
      // Without this, any active entry in products.json's "sales" array makes
      // this check fail forever -- even immediately after `npm run build-data`.
      var qaSalesByCategory = {};
      (canonicalCatalog.sales || []).forEach(function (s) {
        qaSalesByCategory[s.category] = s;
      });
      (canonicalCatalog.products || []).forEach(function (p) {
        if (p.sale && p.sale.price) {
          p.originalPrice = p.price;
          p.price = p.sale.price;
        } else if (qaSalesByCategory[p.category]) {
          var qaCatSale = qaSalesByCategory[p.category];
          p.originalPrice = p.price;
          p.price = Math.round(p.price * (1 - qaCatSale.percentOff / 100) * 100) / 100;
          p.sale = { label: qaCatSale.label };
        }
      });
      /* Likewise the per-size counts: a size at 0 is sold out, and the product's
       own count is their total. Then apply the same client allowlist projection
       build-site-data.js uses for window.YL_PRODUCTS. */
      var buildSiteData = require("./build-site-data.js");
      buildSiteData.normalizeOptionStock(canonicalCatalog.products);
      var expectedCatalog = buildSiteData.projectClientCatalog(canonicalCatalog);
      var generatedCatalog = global.window.YL_PRODUCTS || {};
      if (JSON.stringify(generatedCatalog) === JSON.stringify(expectedCatalog)) {
        ok(
          "assets/js/products-data.js's window.YL_PRODUCTS deep-equals a fresh parse of products.json"
        );
      } else {
        fail(
          "assets/js/products-data.js is stale",
          "doesn't match assets/data/products.json (the real canonical source, e.g. after an /admin edit) -- run npm run build-data"
        );
      }
      var productsDetailsPath = path.join(ROOT, "assets/js/products-details-data.js");
      if (!fs.existsSync(productsDetailsPath)) {
        fail("assets/js/products-details-data.js", "missing -- run npm run build-data");
      } else {
        try {
          delete require.cache[require.resolve(productsDetailsPath)];
        } catch (e) {
          /* not loaded yet, fine */
        }
        require(productsDetailsPath);
        var expectedDetails = buildSiteData.projectProductDetails(canonicalCatalog);
        var generatedDetails = global.window.YL_PRODUCT_DETAILS || {};
        if (JSON.stringify(generatedDetails) === JSON.stringify(expectedDetails)) {
          ok(
            "assets/js/products-details-data.js's window.YL_PRODUCT_DETAILS deep-equals a fresh projection of products.json"
          );
        } else {
          fail(
            "assets/js/products-details-data.js is stale",
            "doesn't match assets/data/products.json -- run npm run build-data"
          );
        }
      }
    } catch (e) {
      fail("assets/data/products.json", "invalid JSON -- " + e.message);
    }
  }

  /* ---------- 21) admin/config.yml (Sveltia CMS) structural sanity ----------
   Deliberately regex/string-matched rather than parsed with a real YAML
   library: every other non-JSON config file this QA suite checks
   (netlify.toml, see section 10) is already validated the same
   lightweight way, and this project's build/QA scripts otherwise use
   zero external dependencies on purpose (see build-site-data.js's own
   header comment) -- adding a devDependency just for this one file would
   break that pattern for no real benefit, since config.yml's structure
   here is simple and stable enough for substring/regex checks. */
  section("admin/config.yml (Sveltia CMS) structural sanity");
  var configYmlPath = path.join(ROOT, "admin/config.yml");
  if (!fs.existsSync(configYmlPath)) {
    fail("admin/config.yml", "file missing");
  } else {
    var configYml = readTextCached(configYmlPath);

    if (/backend:\s*\n\s*name:\s*github\b/.test(configYml)) ok("backend.name is github");
    else
      fail(
        "admin/config.yml",
        'backend.name isn\'t "github" -- expected the GitHub backend (see DEVELOPMENT.md section 20)'
      );

    if (/repo:\s*YOUR_GITHUB_USERNAME\/YOUR_REPO_NAME/.test(configYml)) {
      console.log(
        "  (repo is still the YOUR_GITHUB_USERNAME/YOUR_REPO_NAME placeholder -- expected until a real GitHub repo exists, see DEVELOPMENT.md section 20)"
      );
    } else if (/repo:\s*[\w.-]+\/[\w.-]+/.test(configYml)) {
      ok("backend.repo has been set to a real-looking owner/repo");
    } else {
      fail("admin/config.yml", "backend.repo doesn't look like a valid owner/repo value");
    }

    if (
      /folder:\s*assets\/data\/products\b/.test(configYml) &&
      /file:\s*assets\/data\/catalog-config\.json\b/.test(configYml)
    ) {
      ok("CMS config points at assets/data/products folder and assets/data/catalog-config.json");
    } else if (/file:\s*assets\/data\/products\.json/.test(configYml)) {
      ok("file collection points at assets/data/products.json");
    } else {
      fail(
        "admin/config.yml",
        "doesn't reference assets/data/products or catalog-config.json -- the CMS wouldn't be editing the real catalog files"
      );
    }

    if (
      /media_folder:\s*\/assets\/img/.test(configYml) &&
      /public_folder:\s*\/assets\/img/.test(configYml)
    ) {
      ok("media_folder/public_folder both point at /assets/img");
    } else {
      fail("admin/config.yml", "media_folder/public_folder aren't both /assets/img");
    }

    if (
      /logo:\s*\n\s*src:\s*\/assets\/img\/logo\.png\b/.test(configYml) &&
      /show_in_header:\s*true\b/.test(configYml)
    ) {
      ok("CMS config declares structured logo with show_in_header: true");
    } else {
      fail("admin/config.yml", "missing structured logo object or show_in_header: true");
    }

    if (/logout_redirect_url:\s*https:\/\/yallternativeliving\.com\b/.test(configYml)) {
      ok("CMS config declares logout_redirect_url to public homepage");
    } else {
      fail("admin/config.yml", "missing logout_redirect_url to https://yallternativeliving.com");
    }

    if (
      /name:\s*products\b[\s\S]*?preview_path:\s*["']?products\/\{\{fields\.id\}\}\.html["']?/.test(
        configYml
      )
    ) {
      ok("CMS products collection declares live preview_path");
    } else {
      fail("admin/config.yml", "products collection missing preview_path");
    }

    if (
      /name:\s*products\b[\s\S]*?search_fields:\s*\[[\s\S]*?name[\s\S]*?blurb[\s\S]*?category[\s\S]*?id[\s\S]*?\]/.test(
        configYml
      )
    ) {
      ok("CMS products collection declares search_fields covering name, blurb, category, and id");
    } else {
      fail("admin/config.yml", "products collection missing search_fields");
    }

    if (
      /name:\s*products\b[\s\S]*?view_filters:\s*[\r\n]+[\s\S]*?In Stock[\s\S]*?Out of Stock[\s\S]*?Coming Soon[\s\S]*?Salves & Balms[\s\S]*?Bath Soaks[\s\S]*?Body & Skin[\s\S]*?Potions & Spellwork[\s\S]*?Ritual & Home[\s\S]*?Apparel[\s\S]*?Gift Sets[\s\S]*?Gift Cards[\s\S]*?Featured on Homepage[\s\S]*?Bestsellers[\s\S]*?Vegan[\s\S]*?Sensitive Skin Safe[\s\S]*?Cruelty-Free/.test(
        configYml
      )
    ) {
      ok(
        "CMS products collection declares comprehensive view_filters for stock, catalog categories, merchandising badges, and tags"
      );
    } else {
      fail("admin/config.yml", "products collection missing comprehensive view_filters");
    }

    if (
      /name:\s*journal\b[\s\S]*?view_filters:\s*[\r\n]+[\s\S]*?Apothecary[\s\S]*?Botanical Care[\s\S]*?Self-Care[\s\S]*?Small Batch[\s\S]*?Behind the Scenes/.test(
        configYml
      )
    ) {
      ok("CMS journal collection declares topic view_filters covering all published topics");
    } else {
      fail("admin/config.yml", "journal collection missing topic view_filters");
    }

    if (
      /name:\s*journal\b[\s\S]*?search_fields:\s*\[[\s\S]*?title[\s\S]*?excerpt[\s\S]*?tags[\s\S]*?\]/.test(
        configYml
      )
    ) {
      ok("CMS journal collection declares search_fields covering title, excerpt, and tags");
    } else {
      fail("admin/config.yml", "journal collection missing search_fields");
    }

    if (/name:\s*products\b[\s\S]*?sortable_fields:\s*[\r\n]+[\s\S]*?stock/.test(configYml)) {
      ok("CMS products collection allows sorting by live stock inventory count");
    } else {
      fail("admin/config.yml", "products collection missing sortable stock count");
    }

    if (
      /name:\s*products\b[\s\S]*?view_groups:\s*[\r\n]+\s*-\s*label:\s*["']?Category["']?[\s\S]*?field:\s*category\b[\s\S]*?-\s*label:\s*["']?In Stock["']?[\s\S]*?field:\s*inStock\b/.test(
        configYml
      )
    ) {
      ok("CMS products collection declares category and stock status view_groups");
    } else {
      fail("admin/config.yml", "products collection missing category and inStock view_groups");
    }

    if (
      /name:\s*journal\b[\s\S]*?preview_path:\s*["']?journal\/\{\{slug\}\}\.html["']?/.test(
        configYml
      )
    ) {
      ok("CMS journal collection declares live preview_path");
    } else {
      fail("admin/config.yml", "journal collection missing preview_path");
    }

    var storeConfigSeparated = /divider:\s*true[\s\S]*?name:\s*storeConfig\b/.test(configYml);
    var contentSeparated = /divider:\s*true[\s\S]*?name:\s*content\b/.test(configYml);
    var storeConfigBlock = (configYml.match(
      /-\s*name:\s*storeConfig\b[\s\S]*?(?=\r?\n\s*-\s*name:|\r?\n\s*-\s*divider:|$)/
    ) || [""])[0];
    var contentBlock = (configYml.match(
      /-\s*name:\s*content\b[\s\S]*?(?=\r?\n\s*-\s*name:|\r?\n\s*-\s*divider:|$)/
    ) || [""])[0];
    var singletonsPreserved =
      !/divider:\s*true/.test(storeConfigBlock) && !/divider:\s*true/.test(contentBlock);

    if (storeConfigSeparated && contentSeparated && singletonsPreserved) {
      ok(
        "CMS sidebar sections declare standalone divider: true partitions without collapsing singletons"
      );
    } else {
      fail(
        "admin/config.yml",
        "sidebar sections missing divider: true partitions or corrupting singletons"
      );
    }

    // Every image upload field must take only what the publisher accepts
    // (JPEG, PNG, WebP, and iPhone HEIC/HEIF converted to WebP in-browser by
    // Sveltia via @discourse/heic@1.0.0) and forbid external URLs (`choose_url: false`).
    // Every visible image field must also provide an optional sibling alt-text field.
    (function () {
      var EXPECTED_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif";
      var parsed;
      try {
        parsed = require("js-yaml").load(configYml);
      } catch (e) {
        fail("admin/config.yml image fields", "config.yml could not be parsed: " + e.message);
        return;
      }
      var imageFields = [];
      var missingAlt = [];
      (function walk(node, trail, siblings) {
        if (Array.isArray(node)) {
          node.forEach(function (child) {
            walk(child, trail, node);
          });
        } else if (node && typeof node === "object") {
          var here = node.name ? trail.concat(String(node.name)) : trail;
          if (node.widget === "image") {
            imageFields.push({ field: node, at: here.join(" > ") });
            var expectedAltName = node.name === "photo" ? "alt" : String(node.name) + "Alt";
            var siblingAlt =
              Array.isArray(siblings) &&
              siblings.find(function (s) {
                return s && s.name === expectedAltName && s.widget === "string";
              });
            if (!siblingAlt || siblingAlt.required !== false) {
              missingAlt.push(here.join(" > ") + " (expected optional " + expectedAltName + ")");
            }
          }
          Object.keys(node).forEach(function (k) {
            walk(node[k], here, null);
          });
        }
      })(parsed, [], null);
      var loose = imageFields.filter(function (f) {
        return f.field.accept !== EXPECTED_ACCEPT || f.field.choose_url !== false;
      });
      if (imageFields.length === 0) {
        fail("admin/config.yml image fields", "found no widget: image fields at all");
      } else if (loose.length) {
        fail(
          "admin/config.yml image fields",
          'missing accept: "' +
            EXPECTED_ACCEPT +
            '" or choose_url: false: ' +
            loose
              .map(function (f) {
                return f.at;
              })
              .join(", ")
        );
      } else {
        ok(
          "all " +
            imageFields.length +
            " CMS image fields enforce accept: " +
            EXPECTED_ACCEPT +
            " and choose_url: false"
        );
      }

      var mediaLibraryConfig =
        parsed &&
        parsed.media_libraries &&
        parsed.media_libraries.default &&
        parsed.media_libraries.default.config;
      var libraryAccept = mediaLibraryConfig && mediaLibraryConfig.accept;
      if (libraryAccept === undefined) {
        ok(
          "CMS media_libraries.default.config omits ignored top-level accept (each widget: image field enforces accept)"
        );
      } else {
        fail(
          "admin/config.yml media_libraries",
          "media_libraries.default.config.accept is ignored by Sveltia's schema and emits a console warning; keep accept on each widget: image field"
        );
      }

      var rasterTransform =
        mediaLibraryConfig &&
        mediaLibraryConfig.transformations &&
        mediaLibraryConfig.transformations.raster_image;
      if (rasterTransform && rasterTransform.format === "webp") {
        ok(
          "CMS media_libraries enables browser-side raster_image -> webp conversion (HEIC/HEIF support)"
        );
      } else {
        fail(
          "admin/config.yml media_libraries",
          "missing transformations.raster_image.format: webp for browser-side HEIC conversion"
        );
      }

      if (imageFields.length > 0 && missingAlt.length === 0) {
        ok(
          "all " +
            imageFields.length +
            " of " +
            imageFields.length +
            " (100.0%) CMS image fields declare an optional sibling alt-text field"
        );
      } else {
        fail(
          "admin/config.yml alt-text coverage",
          "missing optional sibling alt-text field on: " + missingAlt.join(", ")
        );
      }
    })();

    // Every real top-level key in each CMS-editable JSON file needs a
    // corresponding field defined in config.yml, or the CMS would silently
    // drop/hide that data the next time someone saves through the editor.
    // Covers all folder collections and singletons config.yml actually defines.
    var journalPostFiles = fs.existsSync(path.join(ROOT, "assets/data/journal"))
      ? fs
          .readdirSync(path.join(ROOT, "assets/data/journal"))
          .filter(function (f) {
            return f.endsWith(".json");
          })
          .map(function (f) {
            return "assets/data/journal/" + f;
          })
      : [];

    var productPostFiles = fs.existsSync(path.join(ROOT, "assets/data/products"))
      ? fs
          .readdirSync(path.join(ROOT, "assets/data/products"))
          .filter(function (f) {
            return f.endsWith(".json");
          })
          .map(function (f) {
            return "assets/data/products/" + f;
          })
      : [];
    if (!productPostFiles.length) fail("assets/data/products", "no individual product files found");

    // Every product JSON file's `images` gallery array (when present) must conform
    // to the CMS object schema in admin/config.yml: each entry is a plain object
    // with a non-empty string `photo` and an optional string `alt`.
    (function () {
      var invalidGalleryEntries = [];
      var checkedPhotos = 0;
      productPostFiles.forEach(function (relPath) {
        var full = path.join(ROOT, relPath);
        if (!fs.existsSync(full)) return;
        var doc;
        try {
          doc = JSON.parse(fs.readFileSync(full, "utf8"));
        } catch (e) {
          return; // invalid JSON already reported in section 1
        }
        if (doc.images === undefined) return;
        if (!Array.isArray(doc.images)) {
          invalidGalleryEntries.push(relPath + ": images must be an array");
          return;
        }
        doc.images.forEach(function (entry, idx) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            invalidGalleryEntries.push(
              relPath + " images[" + idx + "] must be an object { photo, alt? }"
            );
            return;
          }
          if (typeof entry.photo !== "string" || !entry.photo.trim()) {
            invalidGalleryEntries.push(
              relPath + " images[" + idx + "].photo must be a non-empty string"
            );
            return;
          }
          if (entry.alt !== undefined && typeof entry.alt !== "string") {
            invalidGalleryEntries.push(
              relPath + " images[" + idx + "].alt must be a string when present"
            );
            return;
          }
          checkedPhotos++;
        });
      });
      if (invalidGalleryEntries.length) {
        fail("assets/data/products/*.json images schema", invalidGalleryEntries.join("; "));
      } else if (checkedPhotos === 0) {
        fail(
          "assets/data/products/*.json images schema",
          "found 0 gallery photos across product files (check would pass vacuously)"
        );
      } else {
        ok(
          "all " +
            checkedPhotos +
            " gallery entries across assets/data/products/*.json match { photo, alt? } CMS schema"
        );
      }
    })();

    var configFieldNames = new Set();
    var configFieldRe = /-\s*\{?\s*name:\s*([A-Za-z0-9_$-]+)\b/g;
    var configFieldMatch;
    while ((configFieldMatch = configFieldRe.exec(configYml))) {
      configFieldNames.add(configFieldMatch[1]);
    }
    var simpleConfigKeyRe = /^[A-Za-z0-9_]+$/;

    [
      "assets/data/catalog-config.json",
      "assets/data/products.json",
      "assets/data/events.json",
      "assets/data/site-reviews.json",
      "assets/data/content.json",
      "assets/data/quiz.json",
      "assets/data/wholesale.json",
      "assets/data/social-feed.json"
    ]
      .concat(journalPostFiles)
      .concat(productPostFiles)
      .forEach(function (relPath) {
        var full = path.join(ROOT, relPath);
        if (!fs.existsSync(full)) return; // already reported missing in section 1 above
        try {
          var topLevelKeys = Object.keys(readJsonCached(full));
          topLevelKeys.forEach(function (key) {
            var found = simpleConfigKeyRe.test(key)
              ? configFieldNames.has(key)
              : new RegExp("-\\s*\\{?\\s*name:\\s*" + key + "\\b").test(configYml);
            if (found) ok("config.yml defines a field for " + relPath + "'s \"" + key + '" key');
            else
              fail(
                "admin/config.yml",
                'no "- name: ' +
                  key +
                  '" field found -- ' +
                  relPath +
                  " has this top-level key but the CMS has no field for it"
              );
          });
        } catch (e) {
          /* already reported as a failure in section 1 ("Source data files") above */
        }
      });
  }

  /* ---------- 22) Admin CSP (/admin/*) in _headers + Sveltia pin parity ---------- */
  section("Admin CSP (/admin/*) config (_headers)");
  function extractHeadersFileAdminBlock() {
    var text = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
    var m = text.match(/\/admin\/\*\s*\n((?:[ \t]+[^\n]*(?:\n|$))*)/);
    return m ? m[1] : "";
  }
  function extractHeadersFileAdminCSP() {
    var block = extractHeadersFileAdminBlock();
    var m = block.match(/^[ \t]+Content-Security-Policy:\s*(.+)/m);
    return m ? m[1].trim() : null;
  }
  try {
    var adminBlock = extractHeadersFileAdminBlock();
    var adminCspHeaders = extractHeadersFileAdminCSP();
    if (!adminCspHeaders) {
      fail(
        "could not extract /admin/* CSP from _headers",
        "run npm run build-security-headers first"
      );
    } else {
      ok("_headers carries the /admin/* Content-Security-Policy");
    }
    if (/^[ \t]+!\s*Content-Security-Policy\s*$/m.test(adminBlock)) {
      ok("_headers /admin/* detaches inherited Content-Security-Policy");
    } else {
      fail(
        "_headers /admin/* detaches inherited Content-Security-Policy",
        "missing '! Content-Security-Policy'"
      );
    }
    if (/^[ \t]+!\s*Referrer-Policy\s*$/m.test(adminBlock)) {
      ok("_headers /admin/* detaches inherited Referrer-Policy");
    } else {
      fail("_headers /admin/* detaches inherited Referrer-Policy", "missing '! Referrer-Policy'");
    }
    if (adminCspHeaders && cspHeaders && adminCspHeaders === cspHeaders) {
      fail(
        "/admin/* CSP is identical to the main-site CSP",
        "expected a separate, more permissive-for-Sveltia policy -- see build-security-headers.js's adminCsp"
      );
    } else if (adminCspHeaders) {
      ok("/admin/* CSP is a distinct policy from the main site's CSP (not accidentally reused)");
    }

    var sveltiaPins = sveltiaPinsLib.resolveSveltiaPins(ROOT);
    try {
      var committedPins = sveltiaPinsLib.readSveltiaPinsManifest(ROOT);
      var manifestMatches =
        committedPins.version === sveltiaPins.version &&
        committedPins.integrity === sveltiaPins.integrity &&
        committedPins.transitiveOrigins.join(" ") === sveltiaPins.transitiveOrigins.join(" ");
      if (manifestMatches) {
        ok(
          sveltiaPinsLib.SVELTIA_PINS_MANIFEST_REL +
            " matches local @sveltia/cms@" +
            sveltiaPins.version
        );
      } else {
        fail(
          sveltiaPinsLib.SVELTIA_PINS_MANIFEST_REL + " drift",
          "committed manifest disagrees with local node_modules/@sveltia/cms -- run npm run sync-sveltia"
        );
      }
    } catch (manifestErr) {
      fail(sveltiaPinsLib.SVELTIA_PINS_MANIFEST_REL + " parity", manifestErr.message);
    }
    var adminIndexText = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
    var adminScriptTag = sveltiaPinsLib.extractAdminScriptTag(adminIndexText);
    if (!adminScriptTag) {
      fail(
        "admin/index.html @sveltia/cms <script> tag",
        "could not locate https://unpkg.com/@sveltia/cms@.../dist/sveltia-cms.js"
      );
    } else {
      if (adminScriptTag.version === sveltiaPins.version) {
        ok("admin/index.html @sveltia/cms@" + adminScriptTag.version + " matches package.json");
      } else {
        fail(
          "admin/index.html @sveltia/cms version drift",
          "found " +
            adminScriptTag.version +
            ", expected " +
            sveltiaPins.version +
            " -- run npm run sync-sveltia"
        );
      }
      if (adminScriptTag.integrity === sveltiaPins.integrity) {
        ok(
          "admin/index.html @sveltia/cms SHA-384 integrity matches local node_modules/@sveltia/cms/dist/sveltia-cms.js"
        );
      } else {
        fail(
          "admin/index.html @sveltia/cms SHA-384 integrity drift",
          "found " +
            (adminScriptTag.integrity || "none") +
            ", expected " +
            sveltiaPins.integrity +
            " -- run npm run sync-sveltia"
        );
      }
      if (adminScriptTag.crossorigin === "anonymous") {
        ok('admin/index.html @sveltia/cms script sets crossorigin="anonymous"');
      } else {
        fail(
          "admin/index.html @sveltia/cms crossorigin attribute",
          'expected crossorigin="anonymous", got ' + JSON.stringify(adminScriptTag.crossorigin)
        );
      }
    }

    var adminConfigText = readTextCached(path.join(ROOT, "admin/config.yml"));
    var adminSchemaVer = sveltiaPinsLib.extractAdminConfigSchemaVersion(adminConfigText);
    if (adminSchemaVer === sveltiaPins.version) {
      ok("admin/config.yml $schema @sveltia/cms@" + adminSchemaVer + " matches package.json");
    } else {
      fail(
        "admin/config.yml $schema version drift",
        "found " +
          (adminSchemaVer || "none") +
          ", expected " +
          sveltiaPins.version +
          " -- run npm run sync-sveltia"
      );
    }

    if (adminCspHeaders) {
      var headersPinCheck = sveltiaPinsLib.verifyAdminCspPins(
        adminCspHeaders,
        sveltiaPins,
        "_headers"
      );
      if (headersPinCheck.ok) {
        ok(
          "_headers /admin/* CSP matches @sveltia/cms@" +
            sveltiaPins.version +
            " and all " +
            sveltiaPinsLib.TRANSITIVE_UNPKG_PACKAGES.length +
            " transitive unpkg.com pins"
        );
      } else {
        headersPinCheck.errors.forEach(function (errMsg) {
          fail("_headers /admin/* CSP Sveltia pin parity", errMsg + " -- run npm run sync-sveltia");
        });
      }
    }
  } catch (e) {
    fail("admin CSP sync check", e.message);
  }

  /* ---------- 23) Sveltia CMS static image integrations ---------- */
  section("Sveltia CMS static image integrations");
  try {
    var contentData = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    var manifestData = global.window.YL_IMAGES || {};

    var imageKeys = [
      { section: "site", key: "logoDesktop", required: true },
      { section: "site", key: "logoMobile", required: true },
      { section: "site", key: "ogImage", required: true },
      { section: "home", key: "heroImage", required: true },
      { section: "home", key: "featureImage", required: true },
      { section: "about", key: "bioImage", required: true },
      { section: "about", key: "secondaryImage", required: true },
      { section: "contact", key: "image", required: true },
      { section: "shop", key: "giftCardImage", required: true }
    ];

    imageKeys.forEach(function (spec) {
      var val = contentData[spec.section] && contentData[spec.section][spec.key];
      if (!val) {
        fail("content.json missing key " + spec.section + "." + spec.key);
        return;
      }
      var cleanPath = val.replace(/^\/+/, "");
      var fullPath = path.join(ROOT, cleanPath);
      if (!fs.existsSync(fullPath)) {
        fail(
          "CMS static image " +
            spec.section +
            "." +
            spec.key +
            " points to non-existent file: " +
            cleanPath
        );
      } else {
        ok("CMS static image " + spec.section + "." + spec.key + " exists: " + cleanPath);
      }

      if (spec.key !== "logoDesktop" && spec.key !== "logoMobile") {
        if (!manifestData[cleanPath]) {
          fail(
            "CMS static image " +
              spec.section +
              "." +
              spec.key +
              " (" +
              cleanPath +
              ") is missing from image-manifest.js"
          );
        } else {
          ok("CMS static image " + spec.section + "." + spec.key + " is optimized in manifest");
        }
      }
    });

    var pageWrappers = [
      { page: "index.html", marker: "YL:home.heroImage" },
      { page: "index.html", marker: "YL:home.featureImage" },
      { page: "about.html", marker: "YL:about.bioImage" },
      { page: "about.html", marker: "YL:about.secondaryImage" },
      { page: "contact.html", marker: "YL:contact.image" },
      { page: "shop.html", marker: "YL:shop.giftCardImage", isCss: true },
      { page: "assets/data/footer.html", marker: "YL:site.logoDesktop" }
    ];

    pageWrappers.forEach(function (spec) {
      var full = path.join(ROOT, spec.page);
      if (!fs.existsSync(full)) return;
      var html = fs.readFileSync(full, "utf8");
      if (spec.isCss) {
        var re = new RegExp("\\/\\*" + spec.marker.replace(".", "\\.") + "\\*\\/");
        if (!re.test(html)) {
          fail(spec.page + " is missing CSS wrapper comment for " + spec.marker);
        } else {
          ok(spec.page + " has CSS wrapper comment for " + spec.marker);
        }
      } else {
        var m = spec.marker.replace(".", "\\.");
        var reOpen = new RegExp("<!--" + m + "-->");
        var reClose = new RegExp("<!--/" + m + "-->");
        if (!reOpen.test(html) || !reClose.test(html)) {
          fail(spec.page + " is missing HTML wrapper comment for " + spec.marker);
        } else {
          ok(spec.page + " has HTML wrapper comments for " + spec.marker);
        }
      }
    });
  } catch (e) {
    fail("Sveltia CMS static images checks failed", e.message);
  }

  /* ---------- 24) Service Worker (sw.js) offline cache list ---------- */
  section("Service Worker (sw.js) cache asset resolution");
  var swPath = path.join(ROOT, "sw.js");
  if (!fs.existsSync(swPath)) {
    fail("sw.js", "missing file");
  } else {
    var swText = fs.readFileSync(swPath, "utf8");
    var matchAssets = swText.match(/const ASSETS_TO_CACHE = \[([\s\S]*?)\];/);
    if (!matchAssets) {
      fail("sw.js", "ASSETS_TO_CACHE array not found");
    } else {
      /* Strip comments first. The array is annotated, and an apostrophe in a
       comment ("every visitor's install budget") otherwise parses as the
       start of a quoted entry and turns the whole block into nonsense
       paths -- a red gate for a real, correct precache list. */
      var assetsBody = matchAssets[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      var rawAssets = assetsBody.match(/'([^']+)'/g) || [];
      var missingSwAssets = [];
      rawAssets.forEach(function (quoted) {
        var assetPath = quoted.slice(1, -1);
        if (assetPath === "/") assetPath = "/index.html";
        var clean = assetPath.replace(/^\/+/, "");
        var full = path.join(ROOT, clean);
        if (!fs.existsSync(full)) missingSwAssets.push(assetPath);
      });
      if (!rawAssets.length) {
        /* The array was located but no entries parsed out of it -- a quoting
         change in sw.js would do that. Without this, "all 0 cached assets
         exist" passes while the precache list goes unchecked. */
        fail("sw.js: ASSETS_TO_CACHE entries parsed", "0 entries parsed from the array");
      } else if (!missingSwAssets.length) {
        ok("sw.js: all " + rawAssets.length + " cached assets exist on disk");
      } else {
        missingSwAssets.forEach(function (ma) {
          fail("sw.js cached asset missing on disk", ma);
        });
      }

      /* Existing on disk is not the same as fetchable from the host. The site's
       own not-found page exists as a file and is served with a 404 status --
       that is what makes it the not-found page -- so precaching it can only
       ever fail. On 2026-09-03 it was on this list and, under cache.addAll(),
       took the whole 50-asset batch down with it: production had precached
       nothing at all, /offline.html included, behind a swallowed console
       warning. Both halves of that are asserted here. */
      var precached = rawAssets.map(function (quoted) {
        return quoted.slice(1, -1);
      });
      if (precached.indexOf("/404.html") === -1) {
        ok("sw.js: the 404 page is not precached (the host serves it with a 404 status)");
      } else {
        fail(
          "sw.js ASSETS_TO_CACHE",
          "includes '/404.html', which the host answers 404 -- it can never be cached"
        );
      }
      if (precached.indexOf("/offline.html") !== -1) {
        ok("sw.js: /offline.html is precached (the page the worker serves with no network)");
      } else {
        fail(
          "sw.js ASSETS_TO_CACHE",
          "lost '/offline.html' -- the offline fallback is never cached"
        );
      }
      /* Comments stripped first -- the note in sw.js explaining why addAll() was
       abandoned names it, and a gate that trips on its own decision record is
       worse than no gate. */
      var swCode = swText.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      if (/\.addAll\s*\(|\[\s*["']addAll["']\s*\]|\.addAll\s*\.\s*(call|apply)\b/.test(swCode)) {
        fail(
          "sw.js install strategy",
          "uses cache.addAll(), which is all-or-nothing: one URL the host answers " +
            "with a non-2xx status empties the entire precache"
        );
      } else {
        ok("sw.js: install precaches per asset, so one bad URL cannot empty the cache");
      }

      /* Routes marked Cache-Control: no-store in _headers (orders, receipts,
       order-status, admin) must never appear in ASSETS_TO_CACHE. Assert the
       subject exists first so a broken _headers parser cannot pass vacuously. */
      var headersPath = path.join(ROOT, "_headers");
      if (!fs.existsSync(headersPath)) {
        fail("sw.js no-store route check", "_headers file is missing");
      } else {
        var headersLines = fs.readFileSync(headersPath, "utf8").split(/\r?\n/);
        var currentRoute = null;
        var noStoreRoutes = [];
        headersLines.forEach(function (line) {
          var trimmed = line.trim();
          if (!trimmed || trimmed.charAt(0) === "#") return;
          if (!/^\s/.test(line)) {
            currentRoute = trimmed;
            return;
          }
          if (
            currentRoute &&
            /^cache-control\s*:/i.test(trimmed) &&
            /\bno-store\b/i.test(trimmed) &&
            noStoreRoutes.indexOf(currentRoute) === -1
          ) {
            noStoreRoutes.push(currentRoute);
          }
        });
        if (!noStoreRoutes.length) {
          fail(
            "sw.js no-store route check",
            "0 Cache-Control: no-store routes parsed from _headers"
          );
        } else {
          var precachedNoStore = [];
          noStoreRoutes.forEach(function (route) {
            if (route.endsWith("/*")) {
              var prefix = route.slice(0, -1);
              precached.forEach(function (entry) {
                if (entry.indexOf(prefix) === 0 && precachedNoStore.indexOf(entry) === -1) {
                  precachedNoStore.push(entry);
                }
              });
            } else if (precached.indexOf(route) !== -1 && precachedNoStore.indexOf(route) === -1) {
              precachedNoStore.push(route);
            }
          });
          if (!precachedNoStore.length) {
            ok(
              "sw.js: none of the " +
                noStoreRoutes.length +
                " Cache-Control: no-store routes from _headers are precached"
            );
          } else {
            fail(
              "sw.js ASSETS_TO_CACHE",
              "precaches Cache-Control: no-store route(s) from _headers: " +
                precachedNoStore.join(", ")
            );
          }
        }
      }
    }
  }

  /* ---------- 25) Cloudflare Worker scripts (workers/*.js) structural sanity ---------- */
  section("Cloudflare Workers code integrity (workers/*.js)");
  var checkoutWorkerPath = path.join(ROOT, "workers/checkout.js");
  if (!fs.existsSync(checkoutWorkerPath)) {
    fail("workers/checkout.js", "missing file");
  } else {
    var checkoutText = fs.readFileSync(checkoutWorkerPath, "utf8");
    if (/export default\s*\{/.test(checkoutText))
      ok("workers/checkout.js: exports default worker object");
    else fail("workers/checkout.js", "missing export default");
    var stripeRoutePath = path.join(ROOT, "workers/routes/stripe.js");
    var stripeRouteText = fs.existsSync(stripeRoutePath)
      ? fs.readFileSync(stripeRoutePath, "utf8")
      : "";
    if (
      /Stripe-Version/.test(checkoutText) ||
      (/from "\.\/routes\/stripe\.js"/.test(checkoutText) && /Stripe-Version/.test(stripeRouteText))
    )
      ok("workers/checkout.js: includes Stripe-Version header");
    else fail("workers/checkout.js", "missing Stripe-Version header");
    if (/SITE_ORIGIN/.test(checkoutText)) ok("workers/checkout.js: references SITE_ORIGIN in CORS");
    else fail("workers/checkout.js", "missing SITE_ORIGIN reference");
  }

  /* ---------- 26) Worker money-path routes (workers/routes/*.js) integrity ----------
   The Netlify Functions this section used to check were retired: gift-card
   fulfilment, balance lookup, order status and restock all live in the
   Cloudflare Worker now (docs/STATE-LAYER.md). Nothing may remain under
   netlify/functions -- a file there would be deployed by Netlify as a second,
   unaudited copy of the money path. */
  section("Worker money-path routes integrity (workers/routes/*.js)");
  var retiredFunctionsDir = path.join(ROOT, "netlify/functions");
  if (fs.existsSync(retiredFunctionsDir) && fs.readdirSync(retiredFunctionsDir).length) {
    fail(
      "netlify/functions is empty",
      "found " +
        fs.readdirSync(retiredFunctionsDir).join(", ") +
        " -- the money path moved to the Worker"
    );
  } else {
    ok("netlify/functions carries no code (money path lives in workers/)");
  }
  [
    "gift-cards",
    "stripe-webhook",
    "gift-card-balance",
    "order-status",
    "restock",
    "stripe"
  ].forEach(function (routeName) {
    var routePath = path.join(ROOT, "workers/routes/" + routeName + ".js");
    if (fs.existsSync(routePath)) ok("workers/routes/" + routeName + ".js exists");
    else fail("workers/routes/" + routeName + ".js", "missing file");
  });
  var giftCardRoutePath = path.join(ROOT, "workers/routes/gift-cards.js");
  if (fs.existsSync(giftCardRoutePath)) {
    var giftCardRouteText = fs.readFileSync(giftCardRoutePath, "utf8");
    var hasCsprngRefCode = /crypto\.getRandomValues/.test(giftCardRouteText);
    var hasHmacDerivation =
      /\bderiveGiftCardCode\b/.test(giftCardRouteText) &&
      /crypto\.subtle\.sign/.test(giftCardRouteText);
    if (hasCsprngRefCode && hasHmacDerivation)
      ok("gift-cards.js: uses crypto.getRandomValues and HMAC deriveGiftCardCode");
    else
      fail(
        "workers/routes/gift-cards.js",
        "missing CSPRNG (crypto.getRandomValues) or HMAC code derivation (deriveGiftCardCode + crypto.subtle.sign)"
      );
    if (/X-Entity-Ref-ID|Idempotency-Key/.test(giftCardRouteText))
      ok("gift-cards.js: sets a Resend idempotency header on gift-card emails");
    else fail("workers/routes/gift-cards.js", "missing Resend idempotency header");
  }

  /* ---------- 27) Project documentation integrity & relative link validation ---------- */
  section("Project documentation integrity & relative link validation");
  repoHygiene.runMarkdownDocIntegrity(ROOT, {
    ok: ok,
    fail: fail,
    requireCoreDocs: ROOT === DEFAULT_ROOT,
    trackedFiles: getTrackedFiles()
  });

  /* ---------- 28) Feature Expansion R1-R4 integrity ---------- */
  section("Feature Expansion R1-R4 DOM & logic integrity");

  var indexHtmlText = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  var eventsHtmlText = fs.readFileSync(path.join(ROOT, "events.html"), "utf8");
  if (/id="yl-countdown-ticker"/.test(indexHtmlText)) {
    ok("index.html contains #yl-countdown-ticker announcement bar");
  } else {
    fail("index.html", "missing #yl-countdown-ticker element");
  }
  if (/id="eventsCountdownBanner"/.test(eventsHtmlText)) {
    ok("events.html contains #eventsCountdownBanner element");
  } else {
    fail("events.html", "missing #eventsCountdownBanner element");
  }

  var thankYouHtmlText = fs.readFileSync(path.join(ROOT, "thank-you.html"), "utf8");
  var shopHtmlText = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
  if (
    !/id="order-status-modal"/.test(thankYouHtmlText) &&
    !/id="order-status-modal"/.test(shopHtmlText) &&
    !/id="openOrderStatusBtn"/.test(thankYouHtmlText) &&
    !/id="openOrderStatusBtn"/.test(shopHtmlText)
  ) {
    ok(
      "thank-you.html and shop.html no longer duplicate #order-status-modal or #openOrderStatusBtn"
    );
  } else {
    fail(
      "order-status-modal",
      "found retired #order-status-modal or #openOrderStatusBtn on thank-you.html or shop.html"
    );
  }

  /* Alt-Points are switched off end to end. Nothing ever credits them (the only
   balance was localStorage), and the redeem endpoint that used to mint a real
   Stripe coupon for anyone who asked now answers 410 (audit C-1). So the
   drawer no longer shows a points total, promises "you'll earn N", or offers a
   redeem button.

   This check used to require #cart-points-count to be present, which meant
   removing the dead UI turned the gate red -- a test arguing for keeping a
   feature that mints money for free. Inverted: the assertion is now that the
   redeem path stays gone until a real server-side ledger exists. */
  var cartJsText =
    fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8") +
    "\n" +
    fs.readFileSync(path.join(ROOT, "assets/js/cart-drawer.js"), "utf8");
  var redeemMarkup = /data-redeem-points/.test(cartJsText);
  var redeemFetch = /fetch\s*\(\s*["'`][^"'`]*redeem-points/.test(cartJsText);
  if (!redeemMarkup && !redeemFetch) {
    ok("cart.js and cart-drawer.js ship no Alt-Points redeem button and never call redeem-points");
  } else {
    fail(
      "assets/js/cart.js or assets/js/cart-drawer.js re-introduces Alt-Points redemption",
      [
        redeemMarkup ? "data-redeem-points markup found" : null,
        redeemFetch ? "fetch() to redeem-points found" : null
      ]
        .filter(Boolean)
        .join("; ") + " -- redeem-points answers 410 and no ledger credits points"
    );
  }

  if (
    /id="apothecary-quiz-section"/.test(shopHtmlText) &&
    /id="quiz-submit-btn"/.test(shopHtmlText)
  ) {
    ok("shop.html contains #apothecary-quiz-section and #quiz-submit-btn");
  } else {
    fail("shop.html", "missing #apothecary-quiz-section or #quiz-submit-btn");
  }

  /* ---------- Unit Test Suites ----------
   Deliberately NOT run from here any more. This file used to shell out to
   each scripts/*.test.js with stdio:"pipe" and collapse the result to a
   single ✓/✗ per suite, which threw away every assertion name and truncated
   the error to its first line -- a real failure reported itself as
   "node:internal/modules/cjs/loader:1386", which tells you nothing.
   scripts/run-unit-tests.js runs them with inherited stdio instead, and
   `npm test` runs it first, so the suites still gate every push -- once,
   with readable output, rather than twice with the second run mute. */

  /* ---------- Feature switches are actually wired ----------
   Every boolean in content.json's `site` block is a switch shown to Savanna
   in /admin. Nine of them once did nothing at all: three were switches for
   features that had never been built, and the rest were read from a
   window.YL_CONTENT global that no page ever emitted. A dashboard toggle that
   silently does nothing is worse than no toggle, so assert that each one is
   referenced by something that can actually act on it. */
  section("Every CMS feature switch is wired to real code");
  (function checkFeatureFlagsWired() {
    var contentJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    var siteCfg = contentJson.site || {};
    var workerSources = (function () {
      var out = "";
      ["workers", "workers/routes", "workers/state"].forEach(function (dir) {
        var abs = path.join(ROOT, dir);
        if (!fs.existsSync(abs)) return;
        fs.readdirSync(abs).forEach(function (f) {
          if (f.endsWith(".js")) out += fs.readFileSync(path.join(abs, f), "utf8");
        });
      });
      return out;
    })();
    var haystack =
      [
        "assets/js/main.js",
        "assets/js/events-engine.js",
        "assets/js/shop-filters.js",
        "assets/js/pdp-engine.js",
        "assets/js/shop-tools.js",
        "assets/js/order-status.js",
        "assets/js/cart.js",
        "assets/js/cart-drawer.js",
        "scripts/build-site-data.js",
        "scripts/check-events-rollover.js"
      ]
        .map(function (f) {
          var full = path.join(ROOT, f);
          return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
        })
        .join("\n") + workerSources;

    var flags = Object.keys(siteCfg).filter(function (k) {
      return k.indexOf("enable") === 0 && typeof siteCfg[k] === "boolean";
    });
    if (!flags.length) {
      fail("feature switches", "no enable* booleans found in content.json");
    }
    flags.forEach(function (flag) {
      if (haystack.indexOf(flag) !== -1) ok(flag + ": referenced by site code");
      else
        fail(
          flag + " is a dead switch",
          "exposed in the CMS but never read by main.js, cart.js or the build -- " +
            "either wire it up or remove it from admin/config.yml"
        );
    });

    // The reverse: the CMS must not offer switches that content.json doesn't have.
    var cmsPath = path.join(ROOT, "admin/config.yml");
    if (fs.existsSync(cmsPath)) {
      var cms = readTextCached(cmsPath);
      var cmsFlags = (cms.match(/name:\s*(enable[A-Z][A-Za-z0-9]*)/g) || []).map(function (m) {
        return m.replace(/name:\s*/, "");
      });
      var orphans = cmsFlags.filter(function (f) {
        return !(f in siteCfg);
      });
      if (!orphans.length) ok("no CMS switches missing from content.json");
      else fail("CMS switches with no config", orphans.join(", "));
    }
  })();

  /* ---------- CMS form endpoints actually reach the pages ----------
   Same rule as the switches above, for the three string fields that carry an
   integration endpoint. They live in an action="..." attribute, where a
   <!--YL:key--> marker can't survive the build's cleanAttributeMarkers()
   pass -- so for a while /admin offered "Newsletter Form Link (Kit)" and
   "Contact Form Code (Formspree)" while every page stayed pinned to the
   hardcoded placeholder, and main.js kept showing the "not connected yet"
   fallback no matter what was typed in. Assert the shipped attribute is the
   one build-site-data.js derives from content.json, so it can't drift back. */
  section(
    "Form endpoints (Kit newsletter + first-party /api/contact and /api/review) reach the built pages"
  );
  (function checkFormEndpointsWired() {
    var expectations = [
      {
        page: "index.html",
        className: "footer-signup-form",
        expected: "/api/newsletter-signup",
        field: "first-party /api/newsletter-signup route"
      },
      {
        page: "contact.html",
        className: "contact-form",
        expected: "/api/contact",
        field: "first-party /api/contact route"
      },
      {
        page: "reviews.html",
        className: "review-form",
        expected: "/api/review",
        field: "first-party /api/review route"
      }
    ];
    var checkoutWorkerSrc = fs.readFileSync(path.join(ROOT, "workers/checkout.js"), "utf8");
    if (/"\/newsletter-signup": handleNewsletterSignup/.test(checkoutWorkerSrc)) {
      ok("workers/checkout.js routes /newsletter-signup");
    } else {
      fail(
        "workers/checkout.js does not route /newsletter-signup",
        "the footer newsletter form would 404"
      );
    }
    if (/"\/contact": handleContact/.test(checkoutWorkerSrc)) {
      ok("workers/checkout.js routes /contact");
    } else {
      fail("workers/checkout.js does not route /contact", "the contact form would 404");
    }
    if (/"\/review": handleReview/.test(checkoutWorkerSrc)) {
      ok("workers/checkout.js routes /review");
    } else {
      fail("workers/checkout.js does not route /review", "the review forms would 404");
    }
    expectations.forEach(function (spec) {
      var full = path.join(ROOT, spec.page);
      if (!fs.existsSync(full)) {
        fail(spec.page, "missing file");
        return;
      }
      var html = fs.readFileSync(full, "utf8");
      var tags = html.match(/<form\b[^>]*>/g) || [];
      var match = null;
      tags.forEach(function (tag) {
        var cls = /\sclass="([^"]*)"/.exec(tag);
        if (!cls || cls[1].trim().split(/\s+/).indexOf(spec.className) === -1) return;
        var act = /\saction="([^"]*)"/.exec(tag);
        if (act) match = act[1];
      });
      if (match === null) {
        fail(spec.page + " ." + spec.className, "no form with that class and an action attribute");
      } else if (match === spec.expected) {
        ok(spec.page + " ." + spec.className + " action follows " + spec.field);
      } else {
        fail(
          spec.page + " ." + spec.className + " action ignores " + spec.field,
          'shipped "' + match + '" but content.json resolves to "' + spec.expected + '"'
        );
      }
    });
  })();

  /* ---------- HTML container-tag balance (regression guard) ----------
   Real bug this caught: shop.html's <div class="page-hero"> was never
   closed, so it wrapped the ENTIRE page instead of just the intro. That
   silently pulled every section on the page under the
   `.page-hero .container > * { max-width: 960px }` rule, capping the quiz,
   product grid and reviews at 960px and pinning them left -- the hero
   element measured 12,137px of a 12,937px page. <section id="reviews"> was
   unclosed too.

   Nothing caught it: browsers auto-correct unbalanced nesting rather than
   erroring, so the page still "worked" and only looked subtly wrong. This
   walks a tag stack over every page and fails on any container element that
   is never closed, closed out of order, or closed without being opened.

   Script/style bodies and comments are blanked out first (newlines kept so
   reported line numbers stay accurate) -- otherwise a "<div>" inside a JS
   string or a commented-out block counts as a real tag, which is exactly
   the false positive that made a naive open-vs-close count useless here. */
  section("HTML container-tag balance (no unclosed/mismatched elements)");
  (function checkTagBalance() {
    var VOID = [
      "area",
      "base",
      "br",
      "col",
      "embed",
      "hr",
      "img",
      "input",
      "link",
      "meta",
      "source",
      "track",
      "wbr"
    ];
    var TRACK = [
      "div",
      "section",
      "main",
      "header",
      "footer",
      "form",
      "dialog",
      "article",
      "nav",
      "ul",
      "ol",
      "li",
      "picture",
      "table",
      "figure"
    ];
    var blank = function (s) {
      return s.replace(/[^\n]/g, " ");
    };
    PAGES.forEach(function (page) {
      var full = path.join(ROOT, page);
      if (!fs.existsSync(full)) return;
      var raw = fs
        .readFileSync(full, "utf8")
        .replace(/<script[\s\S]*?<\/script>/gi, blank)
        .replace(/<style[\s\S]*?<\/style>/gi, blank)
        .replace(/<!--[\s\S]*?-->/g, blank);
      var stack = [];
      var problems = [];
      var re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
      var m;
      while ((m = re.exec(raw)) !== null) {
        var closing = m[1] === "/";
        var tag = m[2].toLowerCase();
        var attrs = m[3] || "";
        if (TRACK.indexOf(tag) === -1) continue;
        if (VOID.indexOf(tag) !== -1 || attrs.trim().slice(-1) === "/") continue;
        var line = raw.slice(0, m.index).split("\n").length;
        if (!closing) {
          stack.push({ tag: tag, line: line });
          continue;
        }
        var i = stack.length - 1;
        while (i >= 0 && stack[i].tag !== tag) i--;
        if (i === -1) {
          problems.push("stray </" + tag + "> at line " + line);
          continue;
        }
        for (var j = stack.length - 1; j > i; j--) {
          problems.push("<" + stack[j].tag + "> opened at line " + stack[j].line + " never closed");
        }
        stack.length = i;
      }
      stack.forEach(function (s) {
        problems.push("<" + s.tag + "> opened at line " + s.line + " never closed");
      });
      if (!problems.length) ok(page + ": container tags balanced");
      else fail(page + ": unbalanced HTML", problems.slice(0, 3).join("; "));
    });
  })();

  /* ---------- Milestone 3: FAQ Accordion & Post-Purchase Review Prompt ---------- */
  section("Milestone 3: FAQ Accordion & Post-Purchase Review Prompt");
  try {
    var shopHtmlContent = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
    if (
      shopHtmlContent.indexOf('id="shop-faq"') !== -1 &&
      shopHtmlContent.indexOf("<!-- SHOP_FAQ:START -->") !== -1 &&
      shopHtmlContent.indexOf("<!-- SHOP_FAQ:END -->") !== -1
    ) {
      ok("shop.html contains #shop-faq section with build markers");
    } else {
      fail("shop.html missing #shop-faq or SHOP_FAQ build markers");
    }

    var faqItemCount = (shopHtmlContent.match(/class="faq-accordion-item"/g) || []).length;
    var expectedFaqItems = Math.min(5, FAQ.length);
    if (faqItemCount > 0 && faqItemCount === expectedFaqItems) {
      ok("shop.html contains " + faqItemCount + " synced FAQ accordion items");
    } else {
      fail(
        "shop.html FAQ accordion shows " + faqItemCount + " items, expected " + expectedFaqItems
      );
    }

    var thankYouHtmlContent = fs.readFileSync(path.join(ROOT, "thank-you.html"), "utf8");
    if (
      thankYouHtmlContent.indexOf('id="post-purchase-review"') !== -1 &&
      thankYouHtmlContent.indexOf("review-prompt-card") !== -1
    ) {
      ok("thank-you.html contains #post-purchase-review section");
    } else {
      fail("thank-you.html missing #post-purchase-review section");
    }

    // The CTA has to land on the form itself, so assert the anchor exists too.
    var hasSiteReviewCta =
      thankYouHtmlContent.indexOf('href="reviews.html#write-a-review"') !== -1 &&
      fs.readFileSync(path.join(ROOT, "reviews.html"), "utf8").indexOf('id="write-a-review"') !==
        -1;
    var hasEtsyReviewCta = /href="https:\/\/www\.etsy\.com\/shop\/YallternativeLivinCO[^"]*"/.test(
      thankYouHtmlContent
    );
    if (hasSiteReviewCta && hasEtsyReviewCta) {
      ok("thank-you.html contains dual CTAs (Write A Review On Our Site & Review On Etsy)");
    } else {
      fail(
        "thank-you.html missing dual review CTAs",
        "Site CTA: " + hasSiteReviewCta + ", Etsy CTA: " + hasEtsyReviewCta
      );
    }

    var requiredShopFaqCssClasses = [
      ".shop-faq-section",
      ".faq-accordion",
      ".faq-accordion-item",
      ".faq-accordion-summary",
      ".faq-accordion-content"
    ];
    var shopCssText = fs.readFileSync(path.join(ROOT, "assets/css/shop.css"), "utf8");
    var missingShopFaqCss = requiredShopFaqCssClasses.filter(function (cls) {
      return shopCssText.indexOf(cls) === -1;
    });
    if (!missingShopFaqCss.length) {
      ok("shop.css contains all Milestone 3 required FAQ accordion CSS classes");
    } else {
      fail("shop.css missing required FAQ accordion CSS classes", missingShopFaqCss.join(", "));
    }

    var requiredThankYouReviewPromptCssClasses = [".review-prompt-section", ".review-prompt-card"];
    var thankYouCssText = fs.readFileSync(path.join(ROOT, "assets/css/thank-you.css"), "utf8");
    var missingThankYouReviewPromptCss = requiredThankYouReviewPromptCssClasses.filter(
      function (cls) {
        return thankYouCssText.indexOf(cls) === -1;
      }
    );
    if (!missingThankYouReviewPromptCss.length) {
      ok("thank-you.css contains all Milestone 3 route-only review prompt CSS classes");
    } else {
      fail(
        "thank-you.css missing required review prompt CSS classes",
        missingThankYouReviewPromptCss.join(", ")
      );
    }

    var stylesCssText = fs.readFileSync(path.join(ROOT, "assets/css/styles.css"), "utf8");
    var hasReviewPromptActionsCss = stylesCssText.indexOf(".review-prompt-actions") !== -1;
    if (hasReviewPromptActionsCss) {
      ok("styles.css defines shared .review-prompt-actions layout rules");
    } else {
      fail("styles.css missing shared .review-prompt-actions layout rules");
    }

    var reviewActionsStylesheetRe =
      /<link\s+rel="stylesheet"\s+href="assets\/css\/styles\.css(?:\?[^"]*)?"/i;
    var shopLoadsReviewActionsCss =
      shopHtmlContent.indexOf("review-prompt-actions") !== -1 &&
      reviewActionsStylesheetRe.test(shopHtmlContent);
    var thankYouLoadsReviewActionsCss =
      thankYouHtmlContent.indexOf("review-prompt-actions") !== -1 &&
      reviewActionsStylesheetRe.test(thankYouHtmlContent);
    if (hasReviewPromptActionsCss && shopLoadsReviewActionsCss && thankYouLoadsReviewActionsCss) {
      ok("shop.html and thank-you.html both load assets/css/styles.css for .review-prompt-actions");
    } else {
      fail(
        "shop.html and thank-you.html must both load the stylesheet defining .review-prompt-actions",
        "styles.css=" +
          hasReviewPromptActionsCss +
          ", shop.html=" +
          shopLoadsReviewActionsCss +
          ", thank-you.html=" +
          thankYouLoadsReviewActionsCss
      );
    }
  } catch (e) {
    fail("Milestone 3 verification", e.message);
  }

  /* ---------- Modular Architecture & Serverless Endpoint Checks ---------- */
  section("2026 SOTA Modules & Serverless Endpoints");
  try {
    var hasWorkerRestockRoute = fs.existsSync(path.join(ROOT, "workers/routes/restock.js"));
    if (hasWorkerRestockRoute) {
      ok("workers/routes/restock.js exists for first-party restock handling (/api/restock)");
    } else {
      fail("workers/routes/restock.js missing");
    }

    var hasSyncSocialFeedScript = fs.existsSync(path.join(ROOT, "scripts/sync-social-feed.js"));
    if (hasSyncSocialFeedScript) {
      ok("scripts/sync-social-feed.js exists for build-time UGC feed verification");
    } else {
      fail("scripts/sync-social-feed.js missing");
    }
  } catch (e) {
    fail("2026 SOTA architecture verification", e.message);
  }

  /* ---------- Minified output is not committed / Lockfile hygiene ----------
   Netlify picks the package manager by which lockfile it finds, and it
   installs dependencies with --frozen-lockfile. A second, unmaintained
   lockfile therefore quietly becomes the one that decides production
   deploys: pnpm-lock.yaml sat here months out of date while every human
   and every CI workflow ran npm, so the commit that dropped two unused
   dependencies updated package-lock.json, left pnpm-lock.yaml stale, and
   broke every Netlify deploy from that day on -- with the site's own test
   suite still passing green the whole time. One lockfile, kept in step
   with package.json. */
  /* ---------- minified output never reaches the repository ----------
   scripts/minify-assets.js runs on Netlify and stamps every file it writes
   with a marker; the repository is readable source and the tests read it.
   format:check catches a minified main.js, verify-build-reproducibility
   catches the generated data files, and NOTHING caught assets/css (red team,
   2026-09-09) -- once committed, the marker makes minify skip the file
   forever and the readable CSS is simply gone. */
  section("Minified output is not committed");
  (function () {
    var marker = "/*! minified by scripts/minify-assets.js */";
    ["assets/js", "assets/js/modules", "assets/js/locales", "assets/css", "admin"].forEach(
      function (dir) {
        var abs = path.join(ROOT, dir);
        if (!fs.existsSync(abs)) return;
        fs.readdirSync(abs)
          .filter(function (f) {
            return /\.(js|css)$/.test(f);
          })
          .forEach(function (f) {
            var rel = dir + "/" + f;
            var text = fs.readFileSync(path.join(abs, f), "utf8");
            if (text.trimEnd().endsWith(marker)) {
              fail(rel, "carries the minify marker -- minified output was committed");
            } else {
              ok(rel + " is readable source");
            }
          });
      }
    );
  })();

  section("Lockfile hygiene (one package manager, in sync with package.json)");
  repoHygiene.runLockfileHygiene(ROOT, { ok: ok, fail: fail });

  section("Tracked-artifact hygiene (no forbidden cache, temp, log, or OS files)");
  repoHygiene.runTrackedArtifactHygiene(ROOT, {
    ok: ok,
    fail: fail,
    trackedFiles: getTrackedFiles()
  });

  section("Git blob-size gate (tracked non-image blobs)");
  repoHygiene.runGitBlobSizeGate(ROOT, {
    ok: ok,
    fail: fail,
    maxBlobBytes: MAX_BLOB_BYTES,
    trackedFiles: getTrackedFiles()
  });

  section("Worker config hygiene (all active env.* keys documented in workers/README.md)");
  repoHygiene.runWorkerConfigHygiene(ROOT, {
    ok: ok,
    fail: fail,
    requireWorkerFiles: ROOT === DEFAULT_ROOT
  });

  section("Workflow Node-version hygiene (all actions/setup-node steps use .nvmrc)");
  repoHygiene.runWorkflowNodeVersionHygiene(ROOT, {
    ok: ok,
    fail: fail,
    requireWorkflows: ROOT === DEFAULT_ROOT
  });

  /* ---------- Deploy build dependencies / Checkout proxy ----------
   The cart POSTs to a same-origin path; Netlify proxies that path to the
   Cloudflare Worker that answers it. Three files have to agree on it --
   assets/js/cart.js (the path it calls), build-security-headers.js (the
   generator that emits the rule) and netlify.toml (the generated output).
   A mismatch has no visible symptom until a real shopper clicks Checkout and
   gets a 404, so it gets asserted rather than trusted. */
  /* ---------- Deploy config declares deploy tools and builds dist/ ---------- */
  section("Deploy config (wrangler.toml + deploy-site.js) and deploy build tools");
  try {
    var deployWrangler = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
    var deploySiteSrc = fs.readFileSync(path.join(ROOT, "scripts/deploy-site.js"), "utf8");
    var pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    var pkgDeps =
      pkgJson && pkgJson.dependencies && typeof pkgJson.dependencies === "object"
        ? pkgJson.dependencies
        : {};

    if (/^\s*directory\s*=\s*"\.\/dist"/m.test(deployWrangler)) {
      ok('wrangler.toml sets assets directory = "./dist"');
    } else {
      fail('wrangler.toml sets assets directory = "./dist"', "missing or changed");
    }

    var expectedCfAccount = "82a609d5472582e7e8da06e7396002d0";
    ["wrangler.toml", "workers/wrangler.toml", "cms-auth/wrangler.toml"].forEach(function (cfg) {
      var tomlText = fs.readFileSync(path.join(ROOT, cfg), "utf8");
      if (new RegExp('^\\s*account_id\\s*=\\s*"' + expectedCfAccount + '"', "m").test(tomlText)) {
        ok(cfg + " pins Cloudflare account_id = " + expectedCfAccount);
      } else {
        fail(
          cfg + " pins Cloudflare account_id",
          'expected account_id = "' + expectedCfAccount + '" to prevent wrong-account deploys'
        );
      }
    });

    var optIdx = deploySiteSrc.indexOf("optimize-images.js");
    var prepIdx = deploySiteSrc.indexOf("prepare-publish.js");
    var minIdx = deploySiteSrc.indexOf("minify-assets.js");
    if (optIdx !== -1) ok("scripts/deploy-site.js runs optimize-images.js");
    else fail("scripts/deploy-site.js runs optimize-images.js", "missing from deploy pipeline");
    if (prepIdx !== -1) ok("scripts/deploy-site.js runs prepare-publish.js");
    else fail("scripts/deploy-site.js runs prepare-publish.js", "missing from deploy pipeline");
    if (minIdx !== -1) ok("scripts/deploy-site.js runs minify-assets.js");
    else fail("scripts/deploy-site.js runs minify-assets.js", "missing from deploy pipeline");

    var requiredDeployDeps = ["sharp", "esbuild"];
    var missingDeployDeps = requiredDeployDeps.filter(function (dep) {
      return typeof pkgDeps[dep] !== "string" || !pkgDeps[dep].trim();
    });
    if (missingDeployDeps.length === 0) {
      ok("package.json declares sharp and esbuild in dependencies");
    } else {
      fail(
        "package.json declares deploy build tools in dependencies",
        "missing from package.json dependencies: " + missingDeployDeps.join(", ")
      );
    }
  } catch (e) {
    fail("deploy config / dependency check", e.message);
  }

  section("Checkout API routing (cart.js -> workers/wrangler.toml -> Cloudflare Worker)");
  try {
    var cartSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
    var cartMatch = cartSrc.match(/CHECKOUT_URL\s*=\s*"([^"]+)"/);
    var workerWrangler = fs.readFileSync(path.join(ROOT, "workers/wrangler.toml"), "utf8");

    if (!cartMatch) {
      fail("cart.js declares a CHECKOUT_URL");
    } else if (cartMatch[1].indexOf("/api/") === 0) {
      ok("cart.js CHECKOUT_URL uses same-origin /api/ prefix (" + cartMatch[1] + ")");
    } else {
      fail("cart.js CHECKOUT_URL starts with /api/", "found " + cartMatch[1]);
    }

    if (/pattern\s*=\s*"yallternativeliving\.com\/api\/\*"/.test(workerWrangler)) {
      ok("workers/wrangler.toml declares yallternativeliving.com/api/* route");
    } else {
      fail(
        "workers/wrangler.toml declares yallternativeliving.com/api/* route",
        "missing zone route"
      );
    }

    if (/compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/.test(workerWrangler)) {
      ok('workers/wrangler.toml enables compatibility_flags = ["global_fetch_strictly_public"]');
    } else {
      fail(
        'workers/wrangler.toml enables "global_fetch_strictly_public"',
        "required so same-zone fetches hit yallternative-site instead of Error 1042"
      );
    }
  } catch (e) {
    fail("checkout API routing check", e.message);
  }

  /* ---------- Feature flags: content.json stays the single source of truth ----------
   The build injects `YL:site.KEY` markers into HTML pages only -- never into
   assets/js/*.js -- so a flag literal baked into main.js is a second source of
   truth that content.json cannot correct. enableJournal drifted exactly that
   way: flipping it in /admin moved the nav link, sitemap.xml and the robots
   tag while main.js kept its own stale `false`, leaving a half-enabled
   Journal. Any flag main.js consumes must therefore read the live value from
   window.YL_CONTENT, keeping the literal only as a fallback. */
  section("Feature flags (main.js reads content.json, not a baked-in literal)");
  try {
    var mainJsSrc = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
    var buildSiteDataMod = require("./build-site-data.js");
    var runtimeSiteAllowlist = buildSiteDataMod.RUNTIME_CONTENT_SITE_KEYS || [];
    var contentDataSandbox = { window: {} };
    require("vm").runInNewContext(
      fs.readFileSync(path.join(ROOT, "assets/js/content-data.js"), "utf8"),
      contentDataSandbox
    );
    var emittedSite =
      (contentDataSandbox.window.YL_CONTENT && contentDataSandbox.window.YL_CONTENT.site) || {};
    var flagMarkers = mainJsSrc.match(/\/\*YL:site\.([a-zA-Z0-9]+)\*\//g) || [];
    var seenFlags = [];
    flagMarkers.forEach(function (marker) {
      var key = marker.replace("/*YL:site.", "").replace("*/", "");
      if (seenFlags.indexOf(key) !== -1) return;
      seenFlags.push(key);
      if (mainJsSrc.indexOf("window.YL_CONTENT.site." + key) !== -1) {
        ok("main.js reads " + key + " from YL_CONTENT (literal is only a fallback)");
      } else {
        fail(
          "main.js reads " + key + " from YL_CONTENT",
          "only the baked-in literal is used, so content.json cannot change it"
        );
      }
    });
    if (!seenFlags.length) {
      fail("feature flag markers found in main.js", "expected at least one YL:site marker");
    }

    var directSiteRefs = mainJsSrc.match(/window\.YL_CONTENT\.site\.([a-zA-Z0-9_]+)/g) || [];
    var referencedSiteKeys = [];
    seenFlags.forEach(function (k) {
      if (referencedSiteKeys.indexOf(k) === -1) referencedSiteKeys.push(k);
    });
    directSiteRefs.forEach(function (ref) {
      var key = ref.replace("window.YL_CONTENT.site.", "");
      if (referencedSiteKeys.indexOf(key) === -1) referencedSiteKeys.push(key);
    });
    if (!referencedSiteKeys.length) {
      fail(
        "main.js YL_CONTENT.site references found",
        "expected at least one window.YL_CONTENT.site.<key> reference in assets/js/main.js"
      );
    }
    referencedSiteKeys.forEach(function (key) {
      if (runtimeSiteAllowlist.indexOf(key) !== -1 && Object.hasOwn(emittedSite, key)) {
        ok("content-data.js allowlist emits site." + key + " referenced by main.js");
      } else {
        fail(
          "content-data.js allowlist emits site." + key + " referenced by main.js",
          "key is missing from RUNTIME_CONTENT_SITE_KEYS or emitted assets/js/content-data.js"
        );
      }
    });
  } catch (e) {
    fail("feature flag single-source-of-truth check", e.message);
  }

  /* ---------- Welcome page script integrity ---------- */
  section("Welcome page script integrity");
  try {
    var welcomeHtmlSrc = fs.readFileSync(path.join(ROOT, "welcome.html"), "utf8");
    if (welcomeHtmlSrc.indexOf("thank-you.js") === -1) {
      ok("welcome.html does not load thank-you.js (preventing premature purchase attribution)");
    } else {
      fail(
        "welcome.html does not load thank-you.js",
        "found thank-you.js reference in welcome.html which would trigger false purchase conversions"
      );
    }
  } catch (e) {
    fail("welcome.html script integrity check", e.message);
  }

  /* ---------- Milestone 6: Order Status & Fulfillment Packing Slip (R6) ---------- */
  section("Milestone 6: Order Status & Printable Fulfillment Packing Slip (R6)");
  try {
    var ordersHtmlSrc = fs.readFileSync(path.join(ROOT, "orders.html"), "utf8");
    if (
      ordersHtmlSrc.indexOf('id="orderStatusPageForm"') !== -1 &&
      ordersHtmlSrc.indexOf('id="orderQueryInput"') !== -1 &&
      ordersHtmlSrc.indexOf('id="ordersReceiptLookup"') !== -1
    ) {
      ok("orders.html contains #ordersReceiptLookup, #orderStatusPageForm, and #orderQueryInput");
    } else {
      fail(
        "orders.html lookup form",
        "missing #ordersReceiptLookup, #orderStatusPageForm, or #orderQueryInput"
      );
    }

    if (ordersHtmlSrc.indexOf('id="orderTimelineContainer"') !== -1) {
      ok("orders.html contains #orderTimelineContainer");
    } else {
      fail("orders.html progression timeline", "missing #orderTimelineContainer");
    }

    if (!/cs_live_|cs_/i.test(ordersHtmlSrc)) {
      ok("orders.html carries no raw Stripe cs_ / cs_live_ prefix in shopper-facing copy");
    } else {
      fail("orders.html plain-language copy", "found raw Stripe cs_ prefix in orders.html");
    }

    // Audit H-6: the page used to render a fabricated order (timeline, item
    // rows, a reorder button that added invented items to the cart, and a
    // printable packing slip) for any input. None of that may come back.
    [
      'id="reorderPastOrderBtn"',
      'id="printPackingSlipBtn"',
      'id="packingSlipContainer"',
      'class="packing-slip-table"',
      'id="slipItemsTableBody"',
      'id="order-verify-input"',
      "onclick="
    ].forEach(function (marker) {
      if (ordersHtmlSrc.indexOf(marker) === -1) {
        ok("orders.html carries no fabricated-order markup: " + marker);
      } else {
        fail("orders.html fabricated-order markup (H-6)", "found " + marker);
      }
    });

    // The packing slip, the fabricated order card and the URL-parameter gift
    // certificate are gone from the markup (H-6); their stylesheet rules went
    // with them so they cannot quietly come back styled.
    var stylesCssSrc = fs.readFileSync(path.join(ROOT, "assets/css/styles.css"), "utf8");
    if (stylesCssSrc.length > 0) {
      [
        ".packing-slip-",
        ".order-status-card",
        ".order-status-modal",
        "#order-status-modal",
        ".reorder-past-order-btn",
        ".gift-cert-",
        ".sale-badge",
        "#yl-cart-backdrop",
        ".card-link"
      ].forEach(function (deadSelector) {
        if (stylesCssSrc.indexOf(deadSelector) === -1) {
          ok("styles.css carries no rules for retired markup: " + deadSelector);
        } else {
          fail("styles.css retired-markup rules (H-6)", "still defines " + deadSelector);
        }
      });
    } else {
      fail("styles.css retired-markup rules (H-6)", "assets/css/styles.css is empty");
    }

    var ordersCssSrc = fs.readFileSync(path.join(ROOT, "assets/css/orders.css"), "utf8");
    if (ordersCssSrc.length > 0) {
      [".timeline-step.step-done"].forEach(function (deadSelector) {
        if (ordersCssSrc.indexOf(deadSelector) === -1) {
          ok("orders.css carries no rules for retired markup: " + deadSelector);
        } else {
          fail("orders.css retired-markup rules", "still defines " + deadSelector);
        }
      });
    } else {
      fail("orders.css retired-markup rules", "assets/css/orders.css is empty");
    }
  } catch (e) {
    fail("Milestone 6 QA assertions", e.message);
  }

  /* ---------- Global Search Suite Markup, Data Index & Invariants ---------- */
  section("Global Search Suite (2026 SOTA) Static QA");
  try {
    var searchDataPath = path.join(ROOT, "assets/js/search-data.js");
    if (fs.existsSync(searchDataPath)) {
      var searchDataSrc = fs.readFileSync(searchDataPath, "utf8");
      if (searchDataSrc.indexOf("window.YL_SEARCH_INDEX =") !== -1) {
        ok("assets/js/search-data.js exists and initializes window.YL_SEARCH_INDEX");
      } else {
        fail("assets/js/search-data.js", "missing window.YL_SEARCH_INDEX assignment");
      }

      /* SURFACE 3 AND SURFACE 4 MAY NOT OVERLAP, CHECKED ON THE SHIPPED FILE.
       The build refuses to emit an overlap (scripts/build-site-data.js, the
       guard beside medicalQueryTermList()), and this is the same assertion made
       against the artefact that is actually on disk -- because the file that
       ships is the one a regulator reads, and a build guard proves nothing
       about a search-data.js that was hand-edited, restored from a branch, or
       written by a build that no longer exists.

       What it forbids: a medicalQueryTerms word as a synonym KEY or as a synonym
       TERM. Surface 4 recognises a disease word and maps it to NO product; a
       synonym entry maps it to one, which is the disease-to-product mapping in
       a shipped file that the 2026-09-04 brief warns about at section 7(b) and
       that C-657/11 para 58 treats as advertising notwithstanding that it is
       "invisible to the internet user". */
      try {
        var searchRules = require(path.join(ROOT, "scripts/lib/search-enrichment-rules.js"));
        var routerWords = searchRules.medicalQueryTermList();
        var indexSandbox = { window: {} };
        new Function("window", searchDataSrc)(indexSandbox.window);
        var shippedIdx = indexSandbox.window.YL_SEARCH_INDEX || {};
        var synonymOffenders = [];
        [shippedIdx.synonyms || {}, shippedIdx.autoSynonyms || {}].forEach(function (synTable) {
          Object.keys(synTable).forEach(function (key) {
            var subjects = [{ label: "key " + key, text: key.replace(/_/g, " ") }].concat(
              (synTable[key] || []).map(function (t) {
                return { label: key + ' term "' + t + '"', text: String(t) };
              })
            );
            subjects.forEach(function (subject) {
              routerWords.forEach(function (word) {
                if (searchRules.containsPhrase(subject.text, word)) {
                  synonymOffenders.push(subject.label + ' <- "' + word + '"');
                }
              });
            });
          });
        });
        if (!routerWords.length) {
          fail("search-data.js router/synonym separation", "medicalQueryTermList() is empty");
        } else if (synonymOffenders.length) {
          fail(
            "search-data.js router/synonym separation",
            "a medicalQueryTerms word is wired to a product group: " + synonymOffenders.join(", ")
          );
        } else {
          ok(
            "assets/js/search-data.js wires none of the " +
              routerWords.length +
              " medicalQueryTerms words to a synonym key or term"
          );
        }

        var shippedRouterWords = (indexSandbox.window.YL_SEARCH_INDEX || {}).medicalQueryTerms;
        if (Array.isArray(shippedRouterWords) && shippedRouterWords.length === routerWords.length) {
          ok(
            "assets/js/search-data.js ships the router's word list (" +
              shippedRouterWords.length +
              " words), so the note is never silent"
          );
        } else {
          fail(
            "search-data.js medicalQueryTerms",
            "shipped list is " +
              JSON.stringify(shippedRouterWords) +
              ", expected " +
              routerWords.length +
              " words from search-enrichment-rules.js"
          );
        }
      } catch (e) {
        fail("search-data.js router/synonym separation", e.message);
      }
    } else {
      fail("assets/js/search-data.js", "file not found on disk");
    }

    var swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    if (swSrc.indexOf("'/assets/js/search-data.js'") !== -1) {
      ok("sw.js ASSETS_TO_CACHE includes '/assets/js/search-data.js'");
    } else {
      fail("sw.js caching", "missing '/assets/js/search-data.js' in cache asset list");
    }

    var allPagesToVerify = PAGES.concat(generatedPages("products"), generatedPages("journal")).map(
      function (p) {
        return path.join(ROOT, p);
      }
    );

    var missingTriggers = [];
    var missingModals = [];
    var eagerSearchScripts = [];
    var eagerWebMcpScripts = [];
    var eagerProductDetailsScripts = [];
    var emojiViolations = [];
    var emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

    allPagesToVerify.forEach(function (filePath) {
      var relPath = path.relative(ROOT, filePath);
      var htmlContent = fs.readFileSync(filePath, "utf8");

      if (
        htmlContent.indexOf('id="globalSearchTrigger"') === -1 ||
        htmlContent.indexOf('aria-controls="global-search-modal"') === -1
      ) {
        missingTriggers.push(relPath);
      }

      if (
        htmlContent.indexOf('id="global-search-modal"') === -1 ||
        htmlContent.indexOf('id="globalSearchInput"') === -1 ||
        htmlContent.indexOf('id="globalSearchResultsList"') === -1 ||
        htmlContent.indexOf('id="globalSearchResultCount"') === -1
      ) {
        missingModals.push(relPath);
      }

      if (/<script[^>]+src="[^"]*search-data\.js[^"]*"/i.test(htmlContent)) {
        eagerSearchScripts.push(relPath);
      }

      if (/<script[^>]+src="[^"]*webmcp-tools\.js[^"]*"/i.test(htmlContent)) {
        eagerWebMcpScripts.push(relPath);
      }

      if (/<script[^>]+src="[^"]*products-details-data\.js[^"]*"/i.test(htmlContent)) {
        eagerProductDetailsScripts.push(relPath);
      }

      var modalStart = htmlContent.indexOf('id="global-search-modal"');
      if (modalStart !== -1) {
        var modalEnd = htmlContent.indexOf("</dialog>", modalStart);
        if (modalEnd !== -1) {
          var modalSlice = htmlContent.substring(modalStart, modalEnd);
          if (emojiRegex.test(modalSlice)) {
            emojiViolations.push(relPath);
          }
        }
      }
    });

    if (missingTriggers.length === 0) {
      ok(
        "All " +
          allPagesToVerify.length +
          " pages contain #globalSearchTrigger with aria-controls contract"
      );
    } else {
      fail(
        "Pages missing #globalSearchTrigger",
        missingTriggers.slice(0, 5).join(", ") +
          (missingTriggers.length > 5 ? " and " + (missingTriggers.length - 5) + " more" : "")
      );
    }

    if (missingModals.length === 0) {
      ok(
        "All " +
          allPagesToVerify.length +
          ' pages contain <dialog id="global-search-modal"> with complete DOM contract'
      );
    } else {
      fail(
        "Pages missing #global-search-modal",
        missingModals.slice(0, 5).join(", ") +
          (missingModals.length > 5 ? " and " + (missingModals.length - 5) + " more" : "")
      );
    }

    if (eagerSearchScripts.length === 0) {
      ok(
        "Zero of " +
          allPagesToVerify.length +
          " pages eagerly load search-data.js (loaded on demand via ensureSearchIndexLoaded)"
      );
    } else {
      fail(
        "Pages eagerly loading search-data.js",
        eagerSearchScripts.slice(0, 5).join(", ") +
          (eagerSearchScripts.length > 5 ? " and " + (eagerSearchScripts.length - 5) + " more" : "")
      );
    }

    if (eagerWebMcpScripts.length === 0) {
      ok(
        "Zero of " +
          allPagesToVerify.length +
          " pages eagerly load webmcp-tools.js (feature-gated via ensureWebMcpLoaded)"
      );
    } else {
      fail(
        "Pages eagerly loading webmcp-tools.js",
        eagerWebMcpScripts.slice(0, 5).join(", ") +
          (eagerWebMcpScripts.length > 5 ? " and " + (eagerWebMcpScripts.length - 5) + " more" : "")
      );
    }

    if (eagerProductDetailsScripts.length === 0) {
      ok(
        "Zero of " +
          allPagesToVerify.length +
          " pages eagerly load products-details-data.js (loaded on demand via ensureProductDetailsLoaded)"
      );
    } else {
      fail(
        "Pages eagerly loading products-details-data.js",
        eagerProductDetailsScripts.slice(0, 5).join(", ") +
          (eagerProductDetailsScripts.length > 5
            ? " and " + (eagerProductDetailsScripts.length - 5) + " more"
            : "")
      );
    }

    var mainJsForLazyLoad = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
    var searchBootstrapForLazyLoad = fs.readFileSync(
      path.join(ROOT, "assets/js/global-search-bootstrap.js"),
      "utf8"
    );
    if (
      searchBootstrapForLazyLoad.indexOf("function ensureSearchIndexLoaded") !== -1 &&
      searchBootstrapForLazyLoad.indexOf("/assets/js/search-data.js?v=2.0") !== -1
    ) {
      ok(
        "assets/js/global-search-bootstrap.js lazy-loads /assets/js/search-data.js?v=2.0 via ensureSearchIndexLoaded()"
      );
    } else {
      fail(
        "assets/js/global-search-bootstrap.js search lazy-loader",
        "missing ensureSearchIndexLoaded() for /assets/js/search-data.js?v=2.0"
      );
    }

    if (
      mainJsForLazyLoad.indexOf("function ensureWebMcpLoaded") !== -1 &&
      mainJsForLazyLoad.indexOf("/assets/js/webmcp-tools.js?v=2.0") !== -1
    ) {
      ok(
        "assets/js/main.js feature-gates /assets/js/webmcp-tools.js?v=2.0 via ensureWebMcpLoaded()"
      );
    } else {
      fail(
        "assets/js/main.js WebMCP loader",
        "missing ensureWebMcpLoaded() for /assets/js/webmcp-tools.js?v=2.0"
      );
    }

    if (
      mainJsForLazyLoad.indexOf("function ensureProductDetailsLoaded") !== -1 &&
      mainJsForLazyLoad.indexOf("/assets/js/products-details-data.js?v=2.0") !== -1
    ) {
      ok(
        "assets/js/main.js lazy-loads /assets/js/products-details-data.js?v=2.0 via ensureProductDetailsLoaded()"
      );
    } else {
      fail(
        "assets/js/main.js product details lazy-loader",
        "missing ensureProductDetailsLoaded() for /assets/js/products-details-data.js?v=2.0"
      );
    }

    if (emojiViolations.length === 0) {
      ok(
        "Zero system emojis in search modal across all " +
          allPagesToVerify.length +
          " pages (100% monoline SVGs)"
      );
    } else {
      fail("Search modal system emoji violations found in", emojiViolations.slice(0, 5).join(", "));
    }
  } catch (e) {
    fail("Global Search Suite QA assertions", e.message);
  }

  /* ---------- Structured data: real product pages + shop.html ItemList (R5) ----------
   Reversed on 2026-09-01. The products/*.html pages used to be "doorways":
   noindex, canonical to shop.html, no JSON-LD, and a redirect on load
   (audit H-15), with the whole catalogue's Product/Offer payload on
   shop.html's ItemList. Google's product rich results and merchant listings
   only support pages focused on a single product and exclude noindex pages,
   so that arrangement could never earn them. Product pages are now real,
   indexable, self-canonical pages carrying their own Product + Breadcrumb
   JSON-LD; shop.html keeps its ItemList (linking to the product URLs) as the
   category page.

   This section asserts both halves: every PDP is indexable, self-canonical,
   redirect-free and carries parseable Product/ProductGroup, BreadcrumbList,
   AggregateRating, and Review schema; and shop.html's ItemList carries
   lightweight URL-only ListItem entries (position, url, name) pointing at
   each canonical product page with no embedded Product, Offer,
   AggregateRating, or Review nodes. */
  section("Structured data: indexable product pages + shop.html ItemList (R5)");
  try {
    var pdpFiles = fs.readdirSync(path.join(ROOT, "products")).filter(function (f) {
      return f.endsWith(".html");
    });

    if (pdpFiles.length === 0) {
      fail("PDP HTML files", "No products/*.html files found -- run npm run build-data");
    } else {
      ok("Found " + pdpFiles.length + " PDP HTML files in products/ directory");
    }

    PRODUCTS.forEach(function (prod) {
      var prodHtmlPath = path.join(ROOT, "products", prod.id + ".html");
      if (!fs.existsSync(prodHtmlPath)) {
        fail("PDP file missing for " + prod.id, "products/" + prod.id + ".html does not exist");
        return;
      }

      var html = readTextCached(prodHtmlPath);

      // 1. Indexable: no noindex, no redirect away from the page.
      if (/<meta name="robots" content="[^"]*noindex/.test(html)) {
        fail(prod.id + ": PDP must not be noindex", "product pages are the canonical destination");
      } else if (html.indexOf("window.location.replace") !== -1) {
        fail(prod.id + ": PDP must not redirect on load", "the doorway redirect is back");
      } else {
        ok(prod.id + ": PDP is indexable and does not redirect");
      }

      // 2. ...and canonicalises to itself.
      var selfCanonical =
        '<link rel="canonical" href="https://yallternativeliving.com/products/' +
        prod.id +
        '.html">';
      if (html.indexOf(selfCanonical) !== -1) {
        ok(prod.id + ": PDP canonical points at itself");
      } else {
        fail(
          prod.id + ": PDP canonical must point at the product page",
          (html.match(/<link rel="canonical"[^>]*>/) || ["no canonical at all"])[0]
        );
      }

      // 3. Product + BreadcrumbList JSON-LD that parses and prices the product.
      var blocks = extractJsonLdBlocksCached(prodHtmlPath);
      var pdpLd = [];
      blocks.forEach(function (blk) {
        try {
          pdpLd.push(JSON.parse(blk.text.trim()));
        } catch (err) {
          fail(prod.id + ": PDP JSON-LD block does not parse", err.message);
        }
      });
      var prodOpts =
        prod.variants && Array.isArray(prod.variants.options)
          ? prod.variants.options.filter(function (o) {
              return o && o.label;
            })
          : [];
      var isMultiVariant = prodOpts.length > 1;
      var variantKind = String((prod.variants && prod.variants.name) || "")
        .trim()
        .toLowerCase();
      var isAggregateOfferMulti = isMultiVariant && variantKind === "amount";
      var isProductGroup = isMultiVariant && !isAggregateOfferMulti;
      var expectedSchemaType = isProductGroup ? "ProductGroup" : "Product";
      var productLd = pdpLd.find(function (ld) {
        return ld["@type"] === "Product" || ld["@type"] === "ProductGroup";
      });
      var crumbLd = pdpLd.find(function (ld) {
        return ld["@type"] === "BreadcrumbList";
      });
      if (!productLd) {
        fail(
          prod.id + ": PDP must carry " + expectedSchemaType + " JSON-LD",
          blocks.length + " block(s) found"
        );
      } else if (productLd["@type"] !== expectedSchemaType) {
        fail(
          prod.id + ": PDP must carry " + expectedSchemaType + " JSON-LD",
          "got @type " + productLd["@type"]
        );
      } else if (isProductGroup) {
        var groupUrlOk =
          productLd.url === "https://yallternativeliving.com/products/" + prod.id + ".html";
        var groupIdOk = productLd.productGroupID === prod.id;
        var variesByArr = Array.isArray(productLd.variesBy) ? productLd.variesBy : [];
        var variesByProps = variesByArr
          .map(function (uri) {
            var m = String(uri || "").match(/\/([^/]+)$/);
            return m ? m[1] : "";
          })
          .filter(Boolean);
        var variesByOk = variesByArr.length > 0 && variesByProps.length === variesByArr.length;
        var variantsArr = Array.isArray(productLd.hasVariant) ? productLd.hasVariant : [];
        var digitalGroup = prod.id === "yallternative-gift-card";
        var seenVariantTuples = {};
        var variantAttrsUnique = true;
        var allVariantsOk =
          variantsArr.length === prodOpts.length &&
          variantsArr.every(function (v) {
            var o = (v && v.offers) || {};
            var vShippingOk = digitalGroup
              ? !o.shippingDetails && !o.hasMerchantReturnPolicy
              : Array.isArray(o.shippingDetails) && !!o.hasMerchantReturnPolicy;
            var propVals = variesByProps.map(function (propName) {
              return typeof (v && v[propName]) === "string" ? v[propName].trim() : "";
            });
            var hasProps = propVals.length > 0 && propVals.every(Boolean);
            var tupleKey = propVals.join("|").toLowerCase();
            if (hasProps) {
              if (seenVariantTuples[tupleKey]) {
                variantAttrsUnique = false;
              }
              seenVariantTuples[tupleKey] = true;
            }
            return (
              v &&
              v["@type"] === "Product" &&
              typeof v.sku === "string" &&
              v.sku.length > 0 &&
              typeof v.url === "string" &&
              v.url.indexOf("?variant=") !== -1 &&
              o["@type"] === "Offer" &&
              typeof o.price === "string" &&
              !!o.availability &&
              vShippingOk &&
              hasProps
            );
          });
        if (groupUrlOk && groupIdOk && variesByOk && variantAttrsUnique && allVariantsOk) {
          ok(
            prod.id +
              ": PDP ProductGroup JSON-LD has productGroupID, variesBy [" +
              variesByProps.join(",") +
              "], and " +
              variantsArr.length +
              " unique priced hasVariant offers"
          );
        } else {
          fail(
            prod.id + ": PDP ProductGroup JSON-LD incomplete",
            JSON.stringify({
              url: productLd.url,
              productGroupID: productLd.productGroupID,
              variesBy: productLd.variesBy,
              variesByOk: variesByOk,
              variantAttrsUnique: variantAttrsUnique,
              hasVariantCount: variantsArr.length,
              expectedVariants: prodOpts.length,
              allVariantsOk: allVariantsOk
            })
          );
        }
      } else if (isAggregateOfferMulti) {
        var aggOffers = productLd.offers || {};
        var subOffers = Array.isArray(aggOffers.offers) ? aggOffers.offers : [];
        var aggUrlOk =
          productLd.url === "https://yallternativeliving.com/products/" + prod.id + ".html";
        var digitalAgg = prod.id === "yallternative-gift-card";
        var aggTopShippingOk = digitalAgg
          ? !aggOffers.shippingDetails && !aggOffers.hasMerchantReturnPolicy
          : true;
        var subOffersOk =
          subOffers.length === prodOpts.length &&
          subOffers.every(function (o) {
            var oShipOk = digitalAgg
              ? !o.shippingDetails && !o.hasMerchantReturnPolicy
              : Array.isArray(o.shippingDetails) && !!o.hasMerchantReturnPolicy;
            return (
              o &&
              o["@type"] === "Offer" &&
              typeof o.price === "string" &&
              o.priceCurrency === "USD" &&
              !!o.availability &&
              typeof o.url === "string" &&
              o.url.indexOf("?variant=") !== -1 &&
              oShipOk
            );
          });
        var aggOk =
          aggUrlOk &&
          aggOffers["@type"] === "AggregateOffer" &&
          typeof aggOffers.lowPrice === "string" &&
          typeof aggOffers.highPrice === "string" &&
          aggOffers.priceCurrency === "USD" &&
          aggOffers.offerCount === prodOpts.length &&
          !!aggOffers.availability &&
          aggTopShippingOk &&
          subOffersOk;
        if (aggOk) {
          ok(
            prod.id +
              ": PDP Product JSON-LD has AggregateOffer ($" +
              aggOffers.lowPrice +
              "-$" +
              aggOffers.highPrice +
              ") across " +
              aggOffers.offerCount +
              " offers"
          );
        } else {
          fail(
            prod.id + ": PDP Product AggregateOffer JSON-LD incomplete",
            JSON.stringify({
              url: productLd.url,
              offerType: aggOffers["@type"],
              lowPrice: aggOffers.lowPrice,
              highPrice: aggOffers.highPrice,
              offerCount: aggOffers.offerCount,
              expectedOffers: prodOpts.length,
              subOffersOk: subOffersOk
            })
          );
        }
      } else {
        var pdpOffers = productLd.offers || {};
        var pdpPriceOk = pdpOffers["@type"] === "Offer" && typeof pdpOffers.price === "string";
        var pdpUrlOk =
          productLd.url === "https://yallternativeliving.com/products/" + prod.id + ".html";
        var digital = prod.id === "yallternative-gift-card";
        var shippingOk = digital
          ? !pdpOffers.shippingDetails && !pdpOffers.hasMerchantReturnPolicy
          : Array.isArray(pdpOffers.shippingDetails) && !!pdpOffers.hasMerchantReturnPolicy;
        if (pdpPriceOk && pdpUrlOk && pdpOffers.availability && shippingOk) {
          ok(prod.id + ": PDP Product JSON-LD has a priced offer, availability and its own URL");
        } else {
          fail(
            prod.id + ": PDP Product JSON-LD incomplete",
            JSON.stringify({
              url: productLd.url,
              offerType: pdpOffers["@type"],
              availability: pdpOffers.availability,
              shippingOk: shippingOk
            })
          );
        }
      }
      if (productLd) {
        var prodReviewsInSite = SITE_REVIEWS.filter(function (r) {
          return r && r.productId === prod.id && r.text && Number.isFinite(Number(r.rating));
        });

        // Ratings must still be backed by real data wherever they appear.
        if (prod.rating) {
          var ar = productLd.aggregateRating;
          if (
            ar &&
            ar["@type"] === "AggregateRating" &&
            Number(ar.ratingValue) === prod.rating.value &&
            Number(ar.reviewCount) === prod.rating.count
          ) {
            ok(prod.id + ": AggregateRating on PDP matches product rating data");
          } else {
            fail(
              prod.id + ": AggregateRating mismatch on PDP",
              JSON.stringify(ar) + " vs " + JSON.stringify(prod.rating)
            );
          }
        } else if (prodReviewsInSite.length > 0) {
          var arFromReviews = productLd.aggregateRating;
          var expectedReviewAvg =
            Math.round(
              (prodReviewsInSite.reduce(function (s, r) {
                return s + Number(r.rating);
              }, 0) /
                prodReviewsInSite.length) *
                10
            ) / 10;
          if (
            arFromReviews &&
            arFromReviews["@type"] === "AggregateRating" &&
            Number(arFromReviews.ratingValue) === expectedReviewAvg &&
            Number(arFromReviews.reviewCount) === prodReviewsInSite.length
          ) {
            ok(prod.id + ": AggregateRating on PDP matches site-reviews.json review data");
          } else {
            fail(
              prod.id + ": AggregateRating mismatch for site-reviewed product on PDP",
              JSON.stringify(arFromReviews)
            );
          }
        } else if (productLd.aggregateRating !== undefined) {
          fail(
            prod.id + ": Fabricated aggregateRating on an unrated PDP",
            JSON.stringify(productLd.aggregateRating)
          );
        } else {
          ok(prod.id + ": No ungrounded aggregateRating fabricated on PDP");
        }

        if (prodReviewsInSite.length > 0) {
          if (Array.isArray(productLd.review) && productLd.review.length > 0) {
            ok(
              prod.id +
                ": PDP carries " +
                productLd.review.length +
                " Review node(s) from site-reviews.json"
            );
          } else {
            fail(
              prod.id + ": PDP missing review array despite real site reviews",
              JSON.stringify(productLd.review || null)
            );
          }
        }
      }

      if (crumbLd) {
        ok(prod.id + ": PDP carries BreadcrumbList JSON-LD");
      } else {
        fail(prod.id + ": PDP must carry BreadcrumbList JSON-LD", "none found");
      }

      // 4. The visible breadcrumb still has to work for a human who lands here.
      //    Category and product anchors are plain ids now (shop.html#salves,
      //    shop.html#frankincense-salve); the old "#category-" prefix pointed at
      //    an anchor nothing on shop.html ever handled.
      var visibleBreadcrumbMatch = html.match(/<p class="breadcrumb">([\s\S]*?)<\/p>/);
      if (!visibleBreadcrumbMatch) {
        fail(prod.id + ": Visible breadcrumb element", 'Missing <p class="breadcrumb">');
      } else {
        var crumbHtml = visibleBreadcrumbMatch[1];
        var hasHome = crumbHtml.indexOf('<a href="/">Home</a>') !== -1;
        var hasShop = crumbHtml.indexOf('<a href="../shop.html">Shop</a>') !== -1;
        var hasCategory = crumbHtml.indexOf('href="../shop.html#' + prod.category + '"') !== -1;
        var hasProdName = crumbHtml.indexOf(escapeHtml(prod.name)) !== -1;

        if (hasHome && hasShop && hasCategory && hasProdName) {
          ok(
            prod.id +
              ": Visible 4-tier breadcrumb navigation matches Home > Shop > Category > Product"
          );
        } else {
          fail(prod.id + ": Visible breadcrumbs missing required tier", crumbHtml);
        }
      }
    });

    /* ---- shop.html ItemList: lightweight URL-only ListItem per product ---- */
    var shopPagePath = path.join(ROOT, "shop.html");
    var shopLdBlocks = extractJsonLdBlocksCached(shopPagePath);
    var shopLd = [];
    shopLdBlocks.forEach(function (blk, idx) {
      var jsonText = blk.text.trim();
      try {
        shopLd.push(JSON.parse(jsonText));
      } catch (err) {
        fail("shop.html JSON-LD block #" + (idx + 1) + " JSON parse error", err.message);
      }
    });

    var shopItemList = shopLd.find(function (ld) {
      return ld["@type"] === "ItemList";
    });

    if (!shopItemList || !Array.isArray(shopItemList.itemListElement)) {
      fail("shop.html ItemList", "No @type: ItemList block with an itemListElement array");
    } else if (shopItemList.itemListElement.length !== PRODUCTS.length) {
      fail(
        "shop.html ItemList covers every product",
        "ItemList has " +
          shopItemList.itemListElement.length +
          " entries, catalogue has " +
          PRODUCTS.length
      );
    } else {
      ok("shop.html ItemList carries all " + PRODUCTS.length + " products");

      var byUrl = {};
      shopItemList.itemListElement.forEach(function (entry) {
        if (entry && typeof entry.url === "string") byUrl[entry.url] = entry;
      });

      PRODUCTS.forEach(function (prod, idx) {
        var expectedUrl = "https://yallternativeliving.com/products/" + prod.id + ".html";
        var entry = byUrl[expectedUrl];
        if (!entry) {
          fail(
            prod.id + ": missing from shop.html ItemList",
            "no ListItem with url " + expectedUrl
          );
          return;
        }

        var hasEmbeddedSchema =
          entry.item !== undefined ||
          entry.offers !== undefined ||
          entry.aggregateRating !== undefined ||
          entry.review !== undefined;

        var entryValid =
          entry["@type"] === "ListItem" &&
          entry.position === idx + 1 &&
          entry.url === expectedUrl &&
          entry.name === prod.name &&
          !hasEmbeddedSchema;

        if (entryValid) {
          ok(
            prod.id +
              ": shop.html ItemList entry is a lightweight ListItem (#" +
              entry.position +
              ", " +
              expectedUrl +
              ")"
          );
        } else {
          fail(
            prod.id + ": shop.html ItemList entry invalid or embeds Product/Offer/Review fields",
            JSON.stringify(entry).slice(0, 300)
          );
        }
      });

      var serializedItemList = JSON.stringify(shopItemList);
      if (
        serializedItemList.indexOf('"@type":"Product"') === -1 &&
        serializedItemList.indexOf('"@type":"Offer"') === -1 &&
        serializedItemList.indexOf('"@type":"AggregateOffer"') === -1 &&
        serializedItemList.indexOf('"@type":"AggregateRating"') === -1 &&
        serializedItemList.indexOf('"@type":"Review"') === -1 &&
        serializedItemList.indexOf('"reviewBody"') === -1
      ) {
        ok(
          "shop.html ItemList contains no embedded Product, Offer, AggregateRating, or Review nodes"
        );
      } else {
        fail(
          "shop.html ItemList contains forbidden embedded schema nodes",
          serializedItemList.slice(0, 300)
        );
      }
    }
  } catch (e) {
    fail("Structured data QA check failed", e.message);
  }

  /* ---------- Draft products & stale product page pruning ----------
   Products saved with draft: true must stay private: excluded from
   assets/data/products.json, assets/js/products-data.js, products/<id>.html,
   products/<id>.md, sitemap.xml, feed.xml, merchant-feed.xml, search-data.js,
   and llms.txt. Stale product pages for drafted or removed products must be
   pruned on build. */
  section("Draft products exclusion & stale product page pruning");
  (function checkDraftProducts() {
    var productsDataDir = path.join(ROOT, "assets/data/products");
    var allProductIds = fs.existsSync(productsDataDir)
      ? fs
          .readdirSync(productsDataDir)
          .filter(function (f) {
            return /\.json$/.test(f);
          })
          .map(function (f) {
            return f.replace(/\.json$/, "");
          })
          .sort()
      : [];

    if (!allProductIds.length) {
      fail(
        "draft product check has no subject",
        "assets/data/products/ holds no product JSON files"
      );
      return;
    }

    var publishedProductIds = [];
    var draftProductIds = [];
    var expectedDraftRefs = [];
    allProductIds.forEach(function (id) {
      try {
        var parsed = JSON.parse(fs.readFileSync(path.join(productsDataDir, id + ".json"), "utf8"));
        if (parsed && parsed.draft === true) {
          draftProductIds.push(id);
          expectedDraftRefs.push({
            id: parsed.id || id,
            name: parsed.name || parsed.id || id
          });
        } else {
          publishedProductIds.push(id);
        }
      } catch (e) {
        publishedProductIds.push(id);
      }
    });
    expectedDraftRefs.sort(function (a, b) {
      return String(a.id).localeCompare(String(b.id));
    });

    var draftRefsPath = path.join(ROOT, "assets/data/product-draft-refs.json");
    if (!fs.existsSync(draftRefsPath)) {
      fail(
        "assets/data/product-draft-refs.json is missing",
        "re-run npm run build-data to generate the CMS draft product index"
      );
    } else {
      try {
        var draftRefsParsed = JSON.parse(fs.readFileSync(draftRefsPath, "utf8"));
        var actualDrafts =
          draftRefsParsed && Array.isArray(draftRefsParsed.drafts) ? draftRefsParsed.drafts : null;
        if (!actualDrafts) {
          fail(
            "assets/data/product-draft-refs.json must have a top-level drafts array",
            "re-run npm run build-data"
          );
        } else {
          var extraKeyEntry = actualDrafts.find(function (entry) {
            if (!entry || typeof entry !== "object") return true;
            var keys = Object.keys(entry).sort();
            return keys.length !== 2 || keys[0] !== "id" || keys[1] !== "name";
          });
          if (extraKeyEntry) {
            fail(
              "assets/data/product-draft-refs.json entries must contain only id and name",
              JSON.stringify(extraKeyEntry)
            );
          } else if (JSON.stringify(actualDrafts) !== JSON.stringify(expectedDraftRefs)) {
            fail(
              "assets/data/product-draft-refs.json disagrees with draft === true files in assets/data/products/*.json",
              "expected=" +
                JSON.stringify(expectedDraftRefs) +
                ", actual=" +
                JSON.stringify(actualDrafts)
            );
          } else {
            ok(
              "assets/data/product-draft-refs.json matches the " +
                expectedDraftRefs.length +
                " drafted product file(s) with minimal { id, name } entries"
            );
          }
        }
      } catch (e) {
        fail("assets/data/product-draft-refs.json is invalid JSON", e.message);
      }
    }

    var publishedSet = new Set(publishedProductIds);
    var compiledIds = PRODUCTS.map(function (p) {
      return p.id;
    });
    var draftLeakedInProductsJson = compiledIds.filter(function (id) {
      return !publishedSet.has(id);
    });
    if (
      draftLeakedInProductsJson.length === 0 &&
      compiledIds.length === publishedProductIds.length
    ) {
      ok(
        "assets/data/products.json matches the " +
          publishedProductIds.length +
          " published product file(s) with no drafts"
      );
    } else {
      fail(
        "assets/data/products.json product list disagrees with published product files",
        "compiled=" +
          compiledIds.length +
          ", published=" +
          publishedProductIds.length +
          (draftLeakedInProductsJson.length
            ? ", unexpected=" + draftLeakedInProductsJson.join(", ")
            : "")
      );
    }

    var productsDir = path.join(ROOT, "products");
    var productPageFiles = fs.existsSync(productsDir)
      ? fs.readdirSync(productsDir).filter(function (f) {
          return /\.(html|md)$/.test(f);
        })
      : [];
    var staleProductPages = productPageFiles.filter(function (f) {
      var baseId = f.replace(/\.(html|md)$/, "");
      return !publishedSet.has(baseId);
    });
    if (staleProductPages.length === 0) {
      ok("products/ holds no stale .html or .md page without a published product behind it");
    } else {
      fail(
        "stale product page(s) in products/ not backed by a published product",
        staleProductPages.join(", ") + " -- re-run npm run build-data"
      );
    }

    if (draftProductIds.length) {
      var feedXml = fs.existsSync(path.join(ROOT, "feed.xml"))
        ? fs.readFileSync(path.join(ROOT, "feed.xml"), "utf8")
        : "";
      var merchantFeedXml = fs.existsSync(path.join(ROOT, "merchant-feed.xml"))
        ? fs.readFileSync(path.join(ROOT, "merchant-feed.xml"), "utf8")
        : "";
      var sitemapXml = fs.existsSync(path.join(ROOT, "sitemap.xml"))
        ? fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8")
        : "";
      var llmsTxt = fs.existsSync(path.join(ROOT, "llms.txt"))
        ? fs.readFileSync(path.join(ROOT, "llms.txt"), "utf8")
        : "";
      var searchDataJs = fs.existsSync(path.join(ROOT, "assets/js/search-data.js"))
        ? fs.readFileSync(path.join(ROOT, "assets/js/search-data.js"), "utf8")
        : "";
      var productsDataJs = fs.existsSync(path.join(ROOT, "assets/js/products-data.js"))
        ? fs.readFileSync(path.join(ROOT, "assets/js/products-data.js"), "utf8")
        : "";
      var productsDetailsDataJs = fs.existsSync(
        path.join(ROOT, "assets/js/products-details-data.js")
      )
        ? fs.readFileSync(path.join(ROOT, "assets/js/products-details-data.js"), "utf8")
        : "";

      draftProductIds.forEach(function (id) {
        var htmlRel = "products/" + id + ".html";
        var mdRel = "products/" + id + ".md";
        var url = "https://yallternativeliving.com/" + htmlRel;
        if (fs.existsSync(path.join(ROOT, htmlRel))) {
          fail(id + ": draft product must not emit " + htmlRel, "draft === true must stay private");
        } else {
          ok(id + ": draft product has no public " + htmlRel);
        }
        if (fs.existsSync(path.join(ROOT, mdRel))) {
          fail(id + ": draft product must not emit " + mdRel, "draft === true must stay private");
        } else {
          ok(id + ": draft product has no public " + mdRel);
        }
        if (sitemapXml.indexOf(url) !== -1) {
          fail(id + ": draft product must not appear in sitemap.xml", url);
        } else {
          ok(id + ": draft product excluded from sitemap.xml");
        }
        if (feedXml.indexOf(url) !== -1 || merchantFeedXml.indexOf(url) !== -1) {
          fail(id + ": draft product must not appear in feed.xml or merchant-feed.xml", url);
        } else {
          ok(id + ": draft product excluded from feed.xml and merchant-feed.xml");
        }
        if (llmsTxt.indexOf(url) !== -1) {
          fail(id + ": draft product must not appear in llms.txt", url);
        } else {
          ok(id + ": draft product excluded from llms.txt");
        }
        if (
          searchDataJs.indexOf('"' + id + '"') !== -1 ||
          productsDataJs.indexOf('"' + id + '"') !== -1 ||
          productsDetailsDataJs.indexOf('"' + id + '"') !== -1
        ) {
          fail(
            id +
              ": draft product must not appear in search-data.js, products-data.js, or products-details-data.js",
            id
          );
        } else {
          ok(
            id +
              ": draft product excluded from search-data.js, products-data.js, and products-details-data.js"
          );
        }
      });
    }
  })();

  /* ---------- Journal post pages: journal/<slug>.html ----------
   A post used to exist only as journal.html#post-<slug>, one URL for a crawler
   however many posts were written. build-site-data.js now writes one static
   page per published post; this section asserts each is indexable,
   self-canonical, redirect-free and carries parseable BlogPosting +
   BreadcrumbList JSON-LD whose main entity is the page itself, that every
   place a post is advertised (journal.html's Blog JSON-LD, feed.xml,
   sitemap.xml, llms.txt) points at that page, and -- with the Journal
   switched off -- that no page is left behind. */
  section("Journal post pages (one indexable page per post)");
  (function checkJournalPostPages() {
    var contentJson;
    try {
      contentJson = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
      );
    } catch (e) {
      fail("content.json", "unreadable: " + e.message);
      return;
    }
    var journalOn = !!(contentJson.site || {}).enableJournal;
    var postsDir = path.join(ROOT, "assets/data/journal");
    var allPostIds = fs.existsSync(postsDir)
      ? fs
          .readdirSync(postsDir)
          .filter(function (f) {
            return /\.json$/.test(f);
          })
          .map(function (f) {
            return f.replace(/\.json$/, "");
          })
          .sort()
      : [];
    var postIds = [];
    var draftPostIds = [];
    allPostIds.forEach(function (id) {
      try {
        var parsedPost = JSON.parse(fs.readFileSync(path.join(postsDir, id + ".json"), "utf8"));
        if (parsedPost && parsedPost.draft === true) {
          draftPostIds.push(id);
        } else {
          postIds.push(id);
        }
      } catch (e) {
        postIds.push(id);
      }
    });
    var pageFiles = generatedPages("journal").map(function (p) {
      return p.replace(/^journal\//, "");
    });

    if (!journalOn) {
      if (pageFiles.length === 0) {
        ok("journal is switched off and journal/ holds no post pages");
      } else {
        fail(
          "journal is switched off but " + pageFiles.length + " journal/*.html page(s) remain",
          pageFiles.join(", ") + " -- re-run npm run build-data"
        );
      }
      return;
    }

    if (!postIds.length) {
      // The owner may delete every post; what must not remain is a page for one.
      if (pageFiles.length)
        fail("journal/ holds pages but there are no posts", pageFiles.join(", "));
      else ok("there are no journal posts, and no page claims otherwise");
      return;
    }
    var stale = pageFiles.filter(function (f) {
      return postIds.indexOf(f.replace(/\.html$/, "")) === -1;
    });
    if (stale.length) {
      fail("stale journal page(s) not backed by a post", stale.join(", "));
    } else {
      ok("journal/ holds no page without a post behind it");
    }

    var journalHtml = fs.readFileSync(path.join(ROOT, "journal.html"), "utf8");
    var feedXml = fs.existsSync(path.join(ROOT, "feed.xml"))
      ? fs.readFileSync(path.join(ROOT, "feed.xml"), "utf8")
      : "";
    var sitemapXml = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
    var llmsTxt = fs.readFileSync(path.join(ROOT, "llms.txt"), "utf8");
    var blogLd = null;
    if (fs.existsSync(path.join(ROOT, "journal.html"))) {
      extractJsonLdBlocksCached(path.join(ROOT, "journal.html")).forEach(function (blk) {
        try {
          var parsed = JSON.parse(blk.text.trim());
          if (parsed["@type"] === "Blog") blogLd = parsed;
        } catch (e) {
          /* reported by the JSON-LD parse check elsewhere */
        }
      });
    }
    var blogPostUrls = ((blogLd && blogLd.blogPost) || []).map(function (n) {
      return n && n.url;
    });

    postIds.forEach(function (id) {
      var rel = "journal/" + id + ".html";
      var full = path.join(ROOT, rel);
      var url = "https://yallternativeliving.com/" + rel;
      if (!fs.existsSync(full)) {
        fail("journal page missing for " + id, rel + " does not exist -- run npm run build-data");
        return;
      }
      var html = fs.readFileSync(full, "utf8");
      var post;
      try {
        post = JSON.parse(fs.readFileSync(path.join(postsDir, id + ".json"), "utf8"));
      } catch (e) {
        fail(id + ": post JSON unreadable", e.message);
        return;
      }

      if (/<meta name="robots" content="[^"]*noindex/.test(html)) {
        fail(id + ": journal page must not be noindex", "the page is the post's canonical home");
      } else if (html.indexOf("window.location.replace") !== -1) {
        fail(id + ": journal page must not redirect on load", "it is the destination");
      } else {
        ok(id + ": journal page is indexable and does not redirect");
      }

      if (html.indexOf('<link rel="canonical" href="' + url + '">') !== -1) {
        ok(id + ": canonical points at itself");
      } else {
        fail(
          id + ": canonical must point at " + url,
          (html.match(/<link rel="canonical"[^>]*>/) || ["no canonical at all"])[0]
        );
      }

      var titleMatch = /<title>([^<]*)<\/title>/.exec(html);
      var descMatch = /<meta name="description" content="([^"]*)">/.exec(html);
      if (titleMatch && titleMatch[1].trim() && descMatch && descMatch[1].trim()) {
        ok(id + ": has its own <title> and meta description");
      } else {
        fail(id + ": missing <title> or meta description", rel);
      }

      var ogImage = (/<meta property="og:image" content="([^"]*)">/.exec(html) || [])[1] || "";
      var ogPath = ogImage.replace(/^https:\/\/yallternativeliving\.com\//, "");
      if (ogImage && fs.existsSync(path.join(ROOT, ogPath))) {
        ok(id + ": og:image exists on disk (" + ogPath + ")");
      } else {
        fail(id + ": og:image missing or not on disk", ogImage || "no og:image tag");
      }

      var blocks = extractJsonLdBlocksCached(full);
      var lds = [];
      blocks.forEach(function (blk) {
        try {
          lds.push(JSON.parse(blk.text.trim()));
        } catch (err) {
          fail(id + ": journal page JSON-LD block does not parse", err.message);
        }
      });
      var posting = lds.find(function (ld) {
        return ld["@type"] === "BlogPosting";
      });
      var crumbs = lds.find(function (ld) {
        return ld["@type"] === "BreadcrumbList";
      });
      var mainEntity = posting && posting.mainEntityOfPage;
      var mainEntityId =
        mainEntity && (typeof mainEntity === "string" ? mainEntity : mainEntity["@id"]);
      if (
        posting &&
        posting.url === url &&
        mainEntityId === url &&
        posting.headline === post.title &&
        posting.datePublished === post.date
      ) {
        ok(id + ": BlogPosting JSON-LD names the page as its main entity");
      } else {
        fail(
          id + ": BlogPosting JSON-LD incomplete",
          JSON.stringify({
            found: !!posting,
            url: posting && posting.url,
            mainEntityOfPage: mainEntityId,
            headline: posting && posting.headline
          })
        );
      }
      var crumbItems = (crumbs && crumbs.itemListElement) || [];
      if (
        crumbItems.length === 3 &&
        crumbItems[1].item === "https://yallternativeliving.com/journal.html" &&
        crumbItems[2].item === url
      ) {
        ok(id + ": BreadcrumbList is Home > Journal > post");
      } else {
        fail(id + ": BreadcrumbList must be Home > Journal > post", JSON.stringify(crumbItems));
      }

      // The page must escape what it prints: a raw "<script" in the body that
      // is not one of the page's own tags means CMS text became markup.
      var bodyPart = html.slice(html.indexOf("<body"));
      var scriptTags = bodyPart.match(/<script/g) || [];
      var ownScripts = bodyPart.match(/<script(?: src="\/assets\/js\/|>\s*var Tawk_API)/g) || [];
      if (scriptTags.length === ownScripts.length) {
        ok(id + ": every <script> in the body is one of the page's own");
      } else {
        fail(
          id + ": unexpected <script> in the page body",
          scriptTags.length + " found, " + ownScripts.length + " expected"
        );
      }

      if (html.indexOf('href="/journal.html"') !== -1) {
        ok(id + ": links back to journal.html");
      } else {
        fail(id + ": has no link back to journal.html", "Back link / breadcrumb missing");
      }

      if (blogPostUrls.indexOf(url) !== -1) {
        ok(id + ": journal.html Blog JSON-LD lists the page");
      } else {
        fail(id + ": journal.html Blog JSON-LD does not list " + url, JSON.stringify(blogPostUrls));
      }
      if (feedXml.indexOf("<link>" + url + "</link>") !== -1) {
        ok(id + ": feed.xml item links to the page");
      } else {
        fail(id + ": feed.xml item does not link to " + url, "re-run npm run build-data");
      }
      var smRe = new RegExp(
        "<loc>" +
          url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
          "</loc>\\s*<lastmod>([^<]*)</lastmod>"
      );
      var sm = smRe.exec(sitemapXml);
      if (sm && sm[1] === String(post.date).slice(0, 10)) {
        ok(id + ": sitemap.xml lists the page with lastmod = post date");
      } else {
        fail(
          id + ": sitemap.xml entry missing or lastmod is not the post date",
          sm ? sm[1] : "no <loc> for " + url
        );
      }
      if (llmsTxt.indexOf("](" + url + ")") !== -1) {
        ok(id + ": llms.txt links to the page");
      } else {
        fail(id + ": llms.txt does not link to " + url, "re-run npm run build-data");
      }
      if (journalHtml.indexOf("#post-" + id) === -1 && html.indexOf("#post-" + id) === -1) {
        ok(id + ": no fragment (#post-) address is emitted for the post");
      } else {
        fail(
          id + ": a journal.html#post- fragment URL is still emitted",
          "use the static page URL"
        );
      }
    });

    if (draftPostIds.length) {
      var searchDataJs = fs.existsSync(path.join(ROOT, "assets/js/search-data.js"))
        ? fs.readFileSync(path.join(ROOT, "assets/js/search-data.js"), "utf8")
        : "";
      var journalDataJs = fs.existsSync(path.join(ROOT, "assets/js/journal-data.js"))
        ? fs.readFileSync(path.join(ROOT, "assets/js/journal-data.js"), "utf8")
        : "";
      draftPostIds.forEach(function (id) {
        var rel = "journal/" + id + ".html";
        var url = "https://yallternativeliving.com/" + rel;
        if (fs.existsSync(path.join(ROOT, rel))) {
          fail(
            id + ": draft journal post must not emit " + rel,
            "draft === true must stay private"
          );
        } else {
          ok(id + ": draft journal post has no public " + rel);
        }
        if (feedXml.indexOf(url) !== -1) {
          fail(id + ": draft journal post must not appear in feed.xml", url);
        } else {
          ok(id + ": draft journal post excluded from feed.xml");
        }
        if (sitemapXml.indexOf(url) !== -1) {
          fail(id + ": draft journal post must not appear in sitemap.xml", url);
        } else {
          ok(id + ": draft journal post excluded from sitemap.xml");
        }
        if (
          searchDataJs.indexOf('"' + id + '"') !== -1 ||
          journalDataJs.indexOf('"' + id + '"') !== -1
        ) {
          fail(
            id + ": draft journal post must not appear in search-data.js or journal-data.js",
            id
          );
        } else {
          ok(id + ": draft journal post excluded from search-data.js and journal-data.js");
        }
      });
    }
  })();

  /* ---------- Complete the Ritual Smart Cross-Sells (R2) ---------- */
  section("Complete the Ritual Smart Cross-Sells (R2)");
  try {
    var ritualContentJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
    );
    var ritualDefaults =
      (ritualContentJson && ritualContentJson.site && ritualContentJson.site.ritualDefaults) || {};
    var productsByIdMap = {};
    PRODUCTS.forEach(function (p) {
      if (p && p.id) productsByIdMap[p.id] = p;
    });
    var canonicalProducts =
      (typeof RAW_CATALOG === "object" && RAW_CATALOG && Array.isArray(RAW_CATALOG.products)
        ? RAW_CATALOG.products
        : PRODUCTS) || [];
    var canonicalProductsById = {};
    canonicalProducts.forEach(function (p) {
      if (p && p.id) canonicalProductsById[p.id] = p;
    });

    var botanicalProducts = PRODUCTS.filter(function (p) {
      return ["salves", "body", "soaks", "potions", "ritual"].includes(p.category);
    });

    ok("Found " + botanicalProducts.length + " botanical & apothecary product(s) in catalog");

    // Validate pairsWith and ritualTitle across every product via shared CMS rules
    canonicalProducts.forEach(function (p) {
      var pairIssues = cmsRules
        .validatePairsWithProduct(p, { productsById: productsByIdMap })
        .filter(function (issue) {
          return issue.severity === "error";
        });
      if (!pairIssues.length) {
        if (Array.isArray(p.pairsWith) && p.pairsWith.length > 0) {
          ok(
            p.id +
              ": pairsWith valid (" +
              p.pairsWith.length +
              " item(s), referential integrity and non-self-pairing passed)"
          );
        }
      } else {
        pairIssues.forEach(function (issue) {
          fail(p.id + ": " + issue.message, issue.fix);
        });
      }
    });

    botanicalProducts.forEach(function (p) {
      // Check PDP HTML rendering
      var pdpHtmlPath = path.join(ROOT, "products", p.id + ".html");
      if (fs.existsSync(pdpHtmlPath)) {
        var pdpHtml = fs.readFileSync(pdpHtmlPath, "utf8");
        var hasRitualSection = pdpHtml.indexOf('class="pdp-ritual-section"') !== -1;
        var hasRitualId = pdpHtml.indexOf('id="pdpRitualSection"') !== -1;
        var canonicalProd = canonicalProductsById[p.id] || p;
        var expectedRitualTitle =
          typeof canonicalProd.ritualTitle === "string" &&
          canonicalProd.ritualTitle.trim().length > 0
            ? canonicalProd.ritualTitle
            : ritualDefaults.title || "Botanical Pairing";
        var hasRitualTitle = pdpHtml.indexOf(escapeHtml(expectedRitualTitle)) !== -1;
        var hasAddBtn = pdpHtml.indexOf('id="pdpRitualAddBtn"') !== -1;
        var hasTotalPrice = pdpHtml.indexOf('id="pdpRitualTotalPrice"') !== -1;
        var hasNoReveal =
          pdpHtml.indexOf('class="pdp-ritual-section reveal"') === -1 &&
          pdpHtml.indexOf('class="reveal pdp-ritual-section"') === -1;

        // The build drops partners that cannot be bought (Coming Soon / no
        // stock), so a product whose every partner is unbuyable (or has no
        // pairsWith configured) renders no section at all -- and must not:
        // "Add All" used to add one.
        var buyablePartners = (canonicalProd.pairsWith || []).filter(function (pairedId) {
          var q = PRODUCTS.find(function (cand) {
            return cand && cand.id === pairedId;
          });
          return q && !q.comingSoon && q.stock !== 0;
        });
        // ...and the current product itself must be buyable: it is the disabled
        // "This Item" row inside "Add All", so a coming-soon or sold-out product
        // renders no ritual either (verify-C C-2).
        var selfUnbuyable = !!p.comingSoon || p.stock === 0;
        if (buyablePartners.length === 0 || selfUnbuyable) {
          if (!hasRitualSection && !hasRitualId && !hasAddBtn) {
            ok(
              p.id +
                ": PDP renders no ritual section (" +
                (selfUnbuyable
                  ? "the product itself is not on sale"
                  : !Array.isArray(canonicalProd.pairsWith) || canonicalProd.pairsWith.length === 0
                    ? "no pairsWith configured"
                    : "every partner is unbuyable") +
                ")"
            );
          } else {
            fail(
              p.id + ": PDP offers a ritual whose partners cannot be bought",
              "Coming-Soon / out-of-stock partners must be filtered out of the ritual markup"
            );
          }
        } else if (
          hasRitualSection &&
          hasRitualId &&
          hasRitualTitle &&
          hasAddBtn &&
          hasTotalPrice
        ) {
          ok(p.id + ": PDP renders complete ritual cross-sell markup");
        } else {
          fail(
            p.id + ": PDP ritual markup incomplete",
            "Missing ritual elements in products/" + p.id + ".html"
          );
        }

        if (hasNoReveal) {
          ok(
            p.id +
              ": PDP ritual section does not use .reveal class (prevents scroll-reveal gate failure)"
          );
        } else {
          fail(p.id + ": PDP ritual section illegally carries .reveal class");
        }
      }
    });

    // Verify PDP section order (#pdpReviews after .pdp-info and before upsells)
    // and that .pdp-related does not duplicate #pdpRitualSection companions.
    var pdpOrderChecked = 0;
    var pdpDedupeChecked = 0;
    PRODUCTS.forEach(function (p) {
      var pdpHtmlPath = path.join(ROOT, "products", p.id + ".html");
      if (!fs.existsSync(pdpHtmlPath)) return;
      var pdpHtml = fs.readFileSync(pdpHtmlPath, "utf8");
      var infoIdx = pdpHtml.indexOf('class="pdp-info"');
      var reviewsIdx = pdpHtml.indexOf('id="pdpReviews"');
      var bundlesIdx = pdpHtml.indexOf('id="pdpBundlesSection"');
      var ritualIdx = pdpHtml.indexOf('id="pdpRitualSection"');
      var relatedIdx = pdpHtml.indexOf('class="pdp-related');
      pdpOrderChecked++;

      if (infoIdx === -1 || reviewsIdx === -1 || !(infoIdx < reviewsIdx)) {
        fail(
          p.id + ": #pdpReviews must appear after .pdp-info",
          "Check renderProductPdpHtml in scripts/build-site-data.js"
        );
      } else if (bundlesIdx !== -1 && !(reviewsIdx < bundlesIdx)) {
        fail(
          p.id + ": #pdpReviews must precede #pdpBundlesSection",
          "Move renderPdpReviewsHtml above bundlesSectionHtml in scripts/build-site-data.js"
        );
      } else if (ritualIdx !== -1 && !(reviewsIdx < ritualIdx)) {
        fail(
          p.id + ": #pdpReviews must precede #pdpRitualSection",
          "Move renderPdpReviewsHtml above ritualSectionHtml in scripts/build-site-data.js"
        );
      } else if (bundlesIdx !== -1 && ritualIdx !== -1 && !(bundlesIdx < ritualIdx)) {
        fail(
          p.id + ": #pdpBundlesSection must precede #pdpRitualSection",
          "Keep bundlesSectionHtml before ritualSectionHtml in scripts/build-site-data.js"
        );
      } else if (relatedIdx !== -1 && !(reviewsIdx < relatedIdx)) {
        fail(
          p.id + ": #pdpReviews must precede .pdp-related",
          "Keep renderPdpReviewsHtml before renderRelatedProductsHtml in scripts/build-site-data.js"
        );
      } else {
        ok(p.id + ": PDP places #pdpReviews after .pdp-info and before upsell sections");
      }

      if (ritualIdx !== -1 && relatedIdx !== -1) {
        pdpDedupeChecked++;
        var ritualEnd = pdpHtml.indexOf("</section>", ritualIdx);
        var ritualSlice = ritualEnd !== -1 ? pdpHtml.slice(ritualIdx, ritualEnd) : "";
        var relatedEnd = pdpHtml.indexOf("</section>", relatedIdx);
        var relatedSlice = relatedEnd !== -1 ? pdpHtml.slice(relatedIdx, relatedEnd) : "";

        var ritualIds = [];
        var ritualRe = /class="pdp-ritual-item[^"]*"\s+data-product-id="([^"]+)"/g;
        var rm;
        while ((rm = ritualRe.exec(ritualSlice)) !== null) {
          if (rm[1] !== p.id) ritualIds.push(rm[1]);
        }

        var relatedIds = [];
        var relatedRe = /class="card related-card"\s+data-id="([^"]+)"/g;
        var relm;
        while ((relm = relatedRe.exec(relatedSlice)) !== null) {
          relatedIds.push(relm[1]);
        }

        var overlap = relatedIds.filter(function (id) {
          return ritualIds.indexOf(id) !== -1;
        });
        if (ritualIds.length === 0 || relatedIds.length === 0) {
          fail(
            p.id + ": could not extract ritual or related IDs for deduplication check",
            "Verify .pdp-ritual-item data-product-id and .related-card data-id markup"
          );
        } else if (overlap.length > 0) {
          fail(
            p.id + ": .pdp-related duplicates #pdpRitualSection item(s): " + overlap.join(", "),
            "Filter ritual companion IDs out of renderRelatedProductsHtml"
          );
        } else {
          ok(
            p.id +
              ": .pdp-related (" +
              relatedIds.length +
              " cards) has zero overlap with #pdpRitualSection (" +
              ritualIds.length +
              " companions)"
          );
        }
      }
    });
    if (pdpOrderChecked >= 10 && pdpDedupeChecked >= 4) {
      ok(
        "PDP ordering (" +
          pdpOrderChecked +
          " pages) and ritual-related deduplication (" +
          pdpDedupeChecked +
          " pages) verified"
      );
    } else {
      fail(
        "PDP ordering/deduplication check covered too few pages (order=" +
          pdpOrderChecked +
          ", dedupe=" +
          pdpDedupeChecked +
          ")"
      );
    }

    // Verify CMS config declarations
    var cmsConfig = readTextCached(path.join(ROOT, "admin/config.yml"));
    if (/name:\s*pairsWith/.test(cmsConfig) && /name:\s*ritualTitle/.test(cmsConfig)) {
      ok("admin/config.yml declares pairsWith relation widget and ritualTitle string widget");
    } else {
      fail("admin/config.yml missing pairsWith or ritualTitle declarations");
    }

    // Verify CSS styles exist in pdp-ritual.css and PDPs link pdp.css (+ pdp-ritual.css when ritual section is present)
    var ritualCss = fs.readFileSync(path.join(ROOT, "assets/css/pdp-ritual.css"), "utf8");
    if (
      ritualCss.indexOf(".pdp-ritual-section") !== -1 &&
      ritualCss.indexOf(".pdp-ritual-card") !== -1 &&
      ritualCss.indexOf(".pdp-ritual-item") !== -1 &&
      ritualCss.indexOf(".pdp-ritual-checkbox") !== -1 &&
      ritualCss.indexOf(".pdp-ritual-add-btn") !== -1
    ) {
      ok("assets/css/pdp-ritual.css contains required .pdp-ritual-* style rules");
    } else {
      fail("assets/css/pdp-ritual.css missing .pdp-ritual-* style rules");
    }
    var pdpFilesRitual = fs.readdirSync(path.join(ROOT, "products")).filter(function (f) {
      return f.endsWith(".html");
    });
    var unlinkedPdpRitual = [];
    var mismatchedRitualCss = [];
    pdpFilesRitual.forEach(function (f) {
      var html = fs.readFileSync(path.join(ROOT, "products", f), "utf8");
      if (html.indexOf("/assets/css/pdp.css") === -1) {
        unlinkedPdpRitual.push(f);
      }
      var hasRitualSection = html.indexOf('id="pdpRitualSection"') !== -1;
      var hasRitualCss = html.indexOf("/assets/css/pdp-ritual.css") !== -1;
      if (hasRitualSection !== hasRitualCss) {
        mismatchedRitualCss.push(f);
      }
    });
    if (pdpFilesRitual.length > 0 && unlinkedPdpRitual.length === 0) {
      ok("all " + pdpFilesRitual.length + " generated products/*.html link /assets/css/pdp.css");
    } else {
      fail("products/*.html missing /assets/css/pdp.css link", unlinkedPdpRitual.join(", "));
    }
    if (pdpFilesRitual.length > 0 && mismatchedRitualCss.length === 0) {
      ok(
        "products/*.html conditionally link /assets/css/pdp-ritual.css iff #pdpRitualSection exists"
      );
    } else {
      fail(
        "products/*.html /assets/css/pdp-ritual.css link mismatch",
        mismatchedRitualCss.join(", ")
      );
    }
  } catch (e) {
    fail("Complete the Ritual QA check failed", e.message);
  }

  /* ---------- Mobile Sticky Add-to-Cart Bottom Bar (R1) ---------- */
  /* ---------- Square SKUs: every register SKU means exactly one thing ----------
   The market register (workers/routes/square-webhook.js) turns a Square
   item's SKU into a product through resolveSku: the product's id, `id/size`,
   or any string under the product's `squareSkus`. That rule is only sound if
   no SKU can mean two products -- an alias that equals another product's id,
   or the same alias on two products, would silently count the wrong shelf
   down at a market with no error anywhere. The Worker resolves case- and
   whitespace-insensitively, so the check compares the same way. */
  section("Square SKUs (register) each map to exactly one product");
  (function () {
    var squareCatalog = JSON.parse(fs.readFileSync(productsJsonPath, "utf8"));
    var squareEntries = []
      .concat(Array.isArray(squareCatalog.products) ? squareCatalog.products : [])
      .concat(Array.isArray(squareCatalog.bundles) ? squareCatalog.bundles : []);
    var normSku = cmsRules.normalizeSquareSku;
    var idsNorm = {};
    squareEntries.forEach(function (e) {
      if (e && typeof e.id === "string") idsNorm[normSku(e.id)] = e.id;
    });
    var aliasOwner = {};
    var aliasCount = 0;
    var problems = 0;
    squareEntries.forEach(function (e) {
      if (!e || !Object.hasOwn(e, "squareSkus")) return;
      if (!Array.isArray(e.squareSkus)) {
        fail(e.id + ": squareSkus must be a list of strings", JSON.stringify(e.squareSkus));
        problems++;
        return;
      }
      e.squareSkus.forEach(function (raw) {
        if (typeof raw !== "string" || !raw.trim()) {
          fail(e.id + ": squareSkus has a blank or non-string entry", JSON.stringify(raw));
          problems++;
          return;
        }
        var sku = normSku(raw);
        aliasCount++;
        var head = sku.split(/[/:|\s]/)[0];
        if (idsNorm[sku] && idsNorm[sku] !== e.id) {
          fail(e.id + ": Square SKU '" + raw + "' is another product's id (" + idsNorm[sku] + ")");
          problems++;
        } else if (head && head !== sku && idsNorm[head] && idsNorm[head] !== e.id) {
          fail(
            e.id +
              ": Square SKU '" +
              raw +
              "' starts with another product's id (" +
              idsNorm[head] +
              ")"
          );
          problems++;
        } else if (aliasOwner[sku] && aliasOwner[sku] !== e.id) {
          fail(e.id + ": Square SKU '" + raw + "' is also listed on " + aliasOwner[sku]);
          problems++;
        } else {
          aliasOwner[sku] = e.id;
        }
      });
    });
    if (!problems) {
      ok(
        "products.json: " +
          aliasCount +
          " Square SKU alias(es) across " +
          squareEntries.length +
          " products and bundles, none ambiguous"
      );
    }
  })();

  section("Mobile Sticky Add-to-Cart Bottom Bar (R1)");
  try {
    var pdpProducts = PRODUCTS.filter(function (p) {
      return p && p.id;
    });

    if (pdpProducts.length > 0) {
      ok("Found " + pdpProducts.length + " product(s) for PDP sticky bar validation");
    } else {
      fail("PDP product count", "Expected at least 1 product in catalog, found 0");
    }

    pdpProducts.forEach(function (p) {
      var pdpHtmlPath = path.join(ROOT, "products", p.id + ".html");
      if (!fs.existsSync(pdpHtmlPath)) {
        fail("PDP file missing for " + p.id, "products/" + p.id + ".html does not exist");
        return;
      }

      var pdpHtml = fs.readFileSync(pdpHtmlPath, "utf8");
      var hasStickyBar = pdpHtml.indexOf('class="pdp-sticky-bar"') !== -1;
      var hasStickyId = pdpHtml.indexOf('id="pdpStickyBar"') !== -1;
      var hasAriaHidden = pdpHtml.indexOf('aria-hidden="true"') !== -1;
      var hasThumb = pdpHtml.indexOf('class="pdp-sticky-thumb"') !== -1;
      var hasInfo = pdpHtml.indexOf('class="pdp-sticky-info"') !== -1;
      var hasTitle =
        pdpHtml.indexOf('class="pdp-sticky-title"') !== -1 &&
        pdpHtml.indexOf(escapeHtml(p.name)) !== -1;
      var hasPrice = pdpHtml.indexOf('class="pdp-sticky-price"') !== -1;
      var hasAddBtn = pdpHtml.indexOf("pdp-sticky-add-btn") !== -1;
      var hasNoReveal =
        pdpHtml.indexOf('class="pdp-sticky-bar reveal"') === -1 &&
        pdpHtml.indexOf('class="reveal pdp-sticky-bar"') === -1;

      if (
        hasStickyBar &&
        hasStickyId &&
        hasAriaHidden &&
        hasThumb &&
        hasInfo &&
        hasTitle &&
        hasPrice &&
        hasAddBtn
      ) {
        ok(p.id + ": PDP renders complete sticky add-to-cart bottom bar markup");
      } else {
        fail(
          p.id + ": PDP sticky bottom bar markup incomplete",
          "Missing required elements in products/" + p.id + ".html"
        );
      }

      if (hasNoReveal) {
        ok(p.id + ": PDP sticky bar does not carry .reveal class (preserves reveal gate)");
      } else {
        fail(p.id + ": PDP sticky bar illegally carries .reveal class");
      }

      // If product has variants, check variant selector. The gift card's amount
      // is configured on shop.html (its bar links there), and a coming-soon
      // product has nothing to buy, so neither carries a picker.
      if (
        p.variants &&
        Array.isArray(p.variants.options) &&
        p.variants.options.length > 0 &&
        !p.comingSoon &&
        p.id !== "yallternative-gift-card"
      ) {
        var hasVariantTrigger =
          pdpHtml.indexOf('class="pdp-sticky-variant-trigger"') !== -1 &&
          pdpHtml.indexOf('id="pdpStickyVariantSheet"') !== -1;
        var hasAriaLabel = pdpHtml.indexOf('aria-label="Select variant"') === -1;
        var hasBasePrice = pdpHtml.indexOf('data-base-price="') !== -1;
        if (hasVariantTrigger && hasAriaLabel && hasBasePrice) {
          ok(p.id + ": PDP sticky bar includes accessible variant picker trigger and sheet");
        } else {
          fail(p.id + ": PDP sticky bar missing variant picker trigger/sheet or attributes");
        }
      }
    });

    // Verify hidden guard in pdp.css and sticky-bar rules in pdp-sticky-bar.css
    var pdpCoreCss = fs.readFileSync(path.join(ROOT, "assets/css/pdp.css"), "utf8");
    if (pdpCoreCss.indexOf(".pdp-sticky-bar:not(.is-visible)") !== -1) {
      ok("assets/css/pdp.css contains .pdp-sticky-bar:not(.is-visible) hidden guard");
    } else {
      fail("assets/css/pdp.css missing .pdp-sticky-bar:not(.is-visible) hidden guard");
    }
    var pdpStickyCss = fs.readFileSync(path.join(ROOT, "assets/css/pdp-sticky-bar.css"), "utf8");
    if (
      pdpStickyCss.indexOf(".pdp-sticky-bar") !== -1 &&
      pdpStickyCss.indexOf(".pdp-sticky-bar.is-visible") !== -1 &&
      pdpStickyCss.indexOf("@media (min-width: 768px)") !== -1 &&
      pdpStickyCss.indexOf(".pdp-sticky-thumb") !== -1 &&
      pdpStickyCss.indexOf(".pdp-sticky-add-btn") !== -1
    ) {
      ok("assets/css/pdp-sticky-bar.css contains required .pdp-sticky-bar style rules");
    } else {
      fail("assets/css/pdp-sticky-bar.css missing .pdp-sticky-bar style rules");
    }

    // Verify shop.html decoupling from pdp.css and dedicated recently-viewed.css extraction
    var shopHtmlDecouple = fs.readFileSync(path.join(ROOT, "shop.html"), "utf8");
    if (shopHtmlDecouple.indexOf("assets/css/pdp.css") === -1) {
      ok("shop.html does not link render-blocking assets/css/pdp.css");
    } else {
      fail("shop.html still links assets/css/pdp.css");
    }
    var shopCssDecouple = fs.readFileSync(path.join(ROOT, "assets/css/shop.css"), "utf8");
    if (
      shopCssDecouple.indexOf(".card .yl-add-item") !== -1 &&
      shopCssDecouple.indexOf(".card.is-deep-linked") !== -1
    ) {
      ok(
        "assets/css/shop.css contains relocated .card .yl-add-item and .card.is-deep-linked rules"
      );
    } else {
      fail("assets/css/shop.css missing relocated catalog card rules");
    }
    var rvCssPath = path.join(ROOT, "assets/css/recently-viewed.css");
    if (fs.existsSync(rvCssPath)) {
      var rvCss = fs.readFileSync(rvCssPath, "utf8");
      if (
        rvCss.indexOf(".recently-viewed-section") !== -1 &&
        rvCss.indexOf(".recently-viewed-card") !== -1
      ) {
        ok("assets/css/recently-viewed.css exists with .recently-viewed-* rules");
      } else {
        fail("assets/css/recently-viewed.css missing required .recently-viewed-* rules");
      }
    } else {
      fail("assets/css/recently-viewed.css is missing");
    }
    var swDecoupleSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
    if (swDecoupleSrc.indexOf("/assets/css/recently-viewed.css") === -1) {
      ok("sw.js does not precache on-demand /assets/css/recently-viewed.css");
    } else {
      fail("sw.js must not precache on-demand /assets/css/recently-viewed.css");
    }
  } catch (e) {
    fail("Mobile Sticky Add-to-Cart Bottom Bar QA check failed", e.message);
  }

  /* ---------- 30) Milestone 3: CMS Merchandising, Schema Validation & Quiz Integrity ---------- */
  section("Milestone 3: CMS Merchandising, Schema Validation & Quiz Integrity");

  // 1. Sveltia CMS Schema Validation (admin/config.yml)
  (function checkCmsSchemaExpansion() {
    try {
      var configYmlPath = path.join(ROOT, "admin/config.yml");
      if (!fs.existsSync(configYmlPath)) {
        fail("admin/config.yml", "file missing");
        return;
      }
      var cmsText = readTextCached(configYmlPath);

      // announcement schema
      var hasAnnouncement =
        /name:\s*announcement\b/.test(cmsText) &&
        /name:\s*accent\b[\s\S]*?options:\s*[\r\n]+\s*-\s*\{\s*label:[^}]+value:\s*["']?default["']?/i.test(
          cmsText
        ) &&
        /value:\s*["']?whiskey["']?/i.test(cmsText) &&
        /value:\s*["']?moss["']?/i.test(cmsText) &&
        /value:\s*["']?lavender["']?/i.test(cmsText) &&
        /value:\s*["']?rust["']?/i.test(cmsText);
      if (hasAnnouncement) {
        ok(
          "admin/config.yml declares site.announcement with all accent options (whiskey, moss, lavender, rust)"
        );
      } else {
        fail(
          "admin/config.yml",
          "missing or incomplete site.announcement schema with accent options"
        );
      }

      // seasonalNotice schema
      var seasonalNoticeBlock = (cmsText.match(
        /-\s*name:\s*seasonalNotice\b[\s\S]*?(?=\r?\n\s*-\s*name:|$)/i
      ) || [""])[0];
      var hasSeasonalNotice =
        /name:\s*seasonalNotice\b/.test(cmsText) &&
        /name:\s*showInCart\b/.test(seasonalNoticeBlock) &&
        /name:\s*showInHeader\b/.test(seasonalNoticeBlock);
      if (hasSeasonalNotice) {
        ok(
          "admin/config.yml declares site.seasonalNotice with showInCart and showInHeader toggles"
        );
      } else {
        fail("admin/config.yml", "missing site.seasonalNotice schema or toggles");
      }

      // social schema with regex guards
      var hasSocial = /name:\s*social\b/.test(cmsText);
      var socialFields = ["instagram", "tiktok", "facebook", "etsy", "pinterest", "youtube"];
      var allSocialGuarded = socialFields.every(function (field) {
        var fieldBlockRegex = new RegExp(
          "-\\s*name:\\s*" + field + "\\b([\\s\\S]*?)(?=\\r?\\n\\s*-\\s*(?:name:|\\{)|$)",
          "i"
        );
        var match = cmsText.match(fieldBlockRegex);
        if (!match) return false;
        // Sveltia's built-in URL validation (a real <input type=url> check)
        // replaced the hand-rolled "^$|^https?://" regex on 2026-09-04.
        return /\btype:\s*url\b/.test(match[0]);
      });
      if (hasSocial && allSocialGuarded) {
        ok("admin/config.yml declares site.social with type: url validation across all 6 channels");
      } else {
        fail(
          "admin/config.yml",
          "site.social missing or lacks type: url validation on every channel"
        );
      }

      // ritualDefaults schema
      var ritualBlock = (cmsText.match(
        /-\s*name:\s*ritualDefaults\b[\s\S]*?(?=\r?\n\s*-\s*name:|$)/i
      ) || [""])[0];
      var hasRitualDefaults =
        /name:\s*ritualDefaults\b/.test(cmsText) &&
        /name:\s*title\b/.test(ritualBlock) &&
        /name:\s*subtitle\b/.test(ritualBlock);
      if (hasRitualDefaults) {
        ok("admin/config.yml declares site.ritualDefaults (title, subtitle)");
      } else {
        fail("admin/config.yml", "missing site.ritualDefaults schema");
      }

      // estimatedBatchDate product schema
      var hasEstimatedBatchDate = /name:\s*estimatedBatchDate\b/.test(cmsText);
      if (hasEstimatedBatchDate) {
        ok("admin/config.yml declares products[].estimatedBatchDate widget");
      } else {
        fail("admin/config.yml", "missing products[].estimatedBatchDate widget");
      }

      // quiz schema
      var hasQuizSchema =
        /name:\s*quiz\b/.test(cmsText) &&
        /name:\s*questions\b/.test(cmsText) &&
        /name:\s*options\b/.test(cmsText) &&
        /name:\s*recommendedProductIds\b/.test(cmsText) &&
        /name:\s*recommendedBundleIds\b/.test(cmsText) &&
        /name:\s*categories\b/.test(cmsText) &&
        /name:\s*scoreWeight\b/.test(cmsText);
      if (hasQuizSchema) {
        ok(
          "admin/config.yml declares top-level quiz schema with questions, options, relation widgets, and scoreWeight"
        );
      } else {
        fail("admin/config.yml", "missing or incomplete top-level quiz schema");
      }
    } catch (e) {
      fail("CMS Schema Validation QA check failed", e.message);
    }
  })();

  // 2. Canonical Data Validation (content.json & products.json)
  (function checkCanonicalDataDefaults() {
    try {
      var contentJson = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
      );
      var site = contentJson.site || {};

      // announcement defaults
      if (
        site.announcement &&
        typeof site.announcement.enabled === "boolean" &&
        typeof site.announcement.text === "string" &&
        site.announcement.text.trim().length > 0 &&
        ["default", "whiskey", "moss", "lavender", "rust"].includes(site.announcement.accent)
      ) {
        ok(
          "content.json site.announcement defaults valid (enabled=" +
            site.announcement.enabled +
            ", accent=" +
            site.announcement.accent +
            ")"
        );
      } else {
        fail("content.json site.announcement invalid", JSON.stringify(site.announcement));
      }

      // Shared content validation (site.seasonalNotice, site.social, search.extraSynonyms)
      var contentIssues = cmsRules.validateContent(contentJson).filter(function (issue) {
        return issue.severity === "error";
      });
      var seasonalIssues = contentIssues.filter(function (issue) {
        return issue.fieldPath && issue.fieldPath.indexOf("site.seasonalNotice") === 0;
      });
      if (!seasonalIssues.length) {
        var sn = site.seasonalNotice || {};
        ok(
          "content.json site.seasonalNotice valid (enabled=" +
            Boolean(sn.enabled) +
            ", showInCart=" +
            Boolean(sn.showInCart) +
            ")"
        );
      } else {
        seasonalIssues.forEach(function (issue) {
          fail("content.json " + issue.message, issue.fix);
        });
      }

      // social profile URLs (any platform may be omitted/blank; populated URLs must use https://)
      var socialIssues = contentIssues.filter(function (issue) {
        return issue.fieldPath && issue.fieldPath.indexOf("site.social") === 0;
      });
      if (!socialIssues.length) {
        ok(
          "content.json site.social valid (all non-empty URLs use https://; blank channels hidden)"
        );
      } else {
        socialIssues.forEach(function (issue) {
          fail("content.json " + issue.message, issue.fix);
        });
      }

      // ritualDefaults
      if (
        site.ritualDefaults &&
        typeof site.ritualDefaults.title === "string" &&
        site.ritualDefaults.title.trim().length > 0 &&
        typeof site.ritualDefaults.subtitle === "string" &&
        site.ritualDefaults.subtitle.trim().length > 0
      ) {
        ok("content.json site.ritualDefaults valid ('" + site.ritualDefaults.title + "')");
      } else {
        fail("content.json site.ritualDefaults invalid", JSON.stringify(site.ritualDefaults));
      }

      // quiz structure (assets/data/quiz.json, merged into YL_CONTENT.quiz by the build)
      var quiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
      if (
        typeof quiz.eyebrow === "string" &&
        typeof quiz.title === "string" &&
        typeof quiz.subtitle === "string" &&
        Array.isArray(quiz.questions) &&
        quiz.questions.length >= 1
      ) {
        ok("content.json quiz structure valid with " + quiz.questions.length + " questions");
      } else {
        fail("content.json quiz structure missing or incomplete");
      }

      // products.json comingSoon products & optional estimatedBatchDate (via shared CMS rules)
      var productsJson = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
      );
      var rawProducts = productsJson.products || [];
      var comingSoonProducts = rawProducts.filter(function (p) {
        return p && p.comingSoon === true;
      });
      ok("Found " + comingSoonProducts.length + " coming-soon product(s) in products.json");

      var batchDateIssues = [];
      rawProducts.forEach(function (p) {
        cmsRules.validateProductEstimatedBatchDate(p).forEach(function (issue) {
          if (issue.severity === "error") batchDateIssues.push(issue);
        });
      });
      if (!batchDateIssues.length) {
        ok(
          "products.json estimatedBatchDate values valid across " +
            rawProducts.length +
            " product(s) (" +
            comingSoonProducts.length +
            " coming-soon)"
        );
      } else {
        batchDateIssues.forEach(function (issue) {
          fail("products.json " + issue.message, issue.fix);
        });
      }
    } catch (e) {
      fail("Canonical Data Validation QA check failed", e.message);
    }
  })();

  // 3. Footer & HTML Marker Checks (footer.html & built HTML pages)
  (function checkFooterAndSocialMarkers() {
    try {
      var footerPath = path.join(ROOT, "assets/data/footer.html");
      if (!fs.existsSync(footerPath)) {
        fail("assets/data/footer.html missing");
        return;
      }
      var footerHtml = fs.readFileSync(footerPath, "utf8");

      if (
        footerHtml.indexOf("<!--YL:site.socialRow-->") !== -1 &&
        footerHtml.indexOf("<!--/YL:site.socialRow-->") !== -1 &&
        footerHtml.indexOf("<!--YL:site.social.etsy-->") !== -1 &&
        footerHtml.indexOf("<!--/YL:site.social.etsy-->") !== -1
      ) {
        ok(
          "assets/data/footer.html contains comment markers <!--YL:site.socialRow--> and <!--YL:site.social.etsy-->"
        );
      } else {
        fail("assets/data/footer.html missing required social comment markers");
      }

      var contentJson = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
      );
      var social = contentJson.site.social || {};
      var activeSocialUrls = Object.keys(social)
        .map(function (k) {
          return social[k];
        })
        .filter(function (url) {
          return typeof url === "string" && url.startsWith("https://");
        });

      PAGES.forEach(function (pageFile) {
        var pagePath = path.join(ROOT, pageFile);
        if (!fs.existsSync(pagePath)) return;
        var pageHtml = fs.readFileSync(pagePath, "utf8");

        var hasSocialRow = pageHtml.indexOf('class="social-row"') !== -1;
        var hasAllActiveLinks = activeSocialUrls.every(function (url) {
          return pageHtml.indexOf('href="' + url + '"') !== -1;
        });

        if (hasSocialRow && hasAllActiveLinks) {
          ok(
            pageFile +
              ": contains rendered .social-row with all active social links matching content.json"
          );
        } else {
          fail(pageFile, "missing .social-row or active social link matching content.json");
        }
      });
    } catch (e) {
      fail("Footer & Social Markers QA check failed", e.message);
    }
  })();

  // 4. Quiz Referential Integrity
  (function checkQuizReferentialIntegrity() {
    try {
      var productsJson = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
      );
      var productIds = new Set(
        (productsJson.products || []).map(function (p) {
          return p.id;
        })
      );
      var bundleIds = new Set(
        (productsJson.bundles || []).map(function (b) {
          return b.id;
        })
      );
      var categoryIds = new Set(
        (productsJson.categories || []).map(function (c) {
          return c.id;
        })
      );
      var validItemIds = new Set([...productIds, ...bundleIds]);

      // The quiz shoppers get, not the file behind it: quiz.json may still name a
      // product deleted in /admin, and the build is what leaves it out.
      var quizSandbox = { window: {} };
      require("vm").runInNewContext(
        fs.readFileSync(path.join(ROOT, "assets/js/content-data.js"), "utf8"),
        quizSandbox
      );
      require("vm").runInNewContext(
        fs.readFileSync(path.join(ROOT, "assets/js/quiz-data.js"), "utf8"),
        quizSandbox
      );
      var quizJson = (quizSandbox.window.YL_CONTENT || {}).quiz || {};
      var questions = quizJson.questions || [];

      var allProductRefsValid = true;
      var allCategoryRefsValid = true;
      var allWeightsValid = true;
      var totalOptions = 0;

      questions.forEach(function (q) {
        (q.options || []).forEach(function (opt) {
          totalOptions++;
          (opt.recommendedProductIds || []).forEach(function (id) {
            if (!validItemIds.has(id)) {
              allProductRefsValid = false;
              fail("Quiz option " + opt.value, "references unknown product/bundle ID '" + id + "'");
            }
          });
          (opt.categories || []).forEach(function (cat) {
            if (!categoryIds.has(cat)) {
              allCategoryRefsValid = false;
              fail("Quiz option " + opt.value, "references unknown category ID '" + cat + "'");
            }
          });
          if (q.type !== "multi" && (typeof opt.scoreWeight !== "number" || opt.scoreWeight <= 0)) {
            allWeightsValid = false;
            fail("Quiz option " + opt.value, "invalid scoreWeight: " + opt.scoreWeight);
          }
        });
      });

      if (allProductRefsValid && allCategoryRefsValid && allWeightsValid && totalOptions >= 6) {
        ok(
          "Quiz referential integrity valid: all " +
            totalOptions +
            " options resolve to real catalog products, bundles, and categories with positive score weights"
        );
      }
    } catch (e) {
      fail("Quiz Referential Integrity QA check failed", e.message);
    }
  })();

  // 5. Announcement Accent Theme Contrast
  (function checkAnnouncementAccentContrast() {
    try {
      var ACCENTS = [
        { name: "whiskey", bgToken: "whiskey", fgToken: "ink" },
        { name: "moss", bgHex: "#3e5a4a", fgHex: "#f3ead9" },
        { name: "lavender", bgHex: "#4a385c", fgHex: "#f3ead9" },
        { name: "rust", bgHex: "#8a381e", fgHex: "#f3ead9" }
      ];

      ACCENTS.forEach(function (acc) {
        if (acc.bgToken && acc.fgToken) {
          ["dark", "light"].forEach(function (themeName) {
            var tokens = themeName === "dark" ? darkTokens : lightTokens;
            var fgHex = resolveHex(tokens, tokens[acc.fgToken] || "");
            var bgHex = resolveHex(tokens, tokens[acc.bgToken] || "");
            if (!fgHex || !bgHex) {
              fail(
                "Announcement accent " + acc.name + " (" + themeName + ")",
                "cannot resolve tokens"
              );
              return;
            }
            var ratio = contrastRatio(fgHex, bgHex);
            var label =
              "Announcement accent " +
              acc.name +
              " [" +
              themeName +
              "] (" +
              fgHex +
              " on " +
              bgHex +
              "): " +
              ratio.toFixed(2) +
              ":1";
            if (ratio >= 4.5) ok(label + " (meets WCAG 2.2 AA >= 4.5:1)");
            else fail(label, "fails WCAG 2.2 AA contrast");
          });
        } else {
          var ratio = contrastRatio(acc.fgHex, acc.bgHex);
          var label =
            "Announcement accent " +
            acc.name +
            " (" +
            acc.fgHex +
            " on " +
            acc.bgHex +
            "): " +
            ratio.toFixed(2) +
            ":1";
          if (ratio >= 4.5) ok(label + " (meets WCAG 2.2 AA >= 4.5:1)");
          else fail(label, "fails WCAG 2.2 AA contrast");
        }
      });

      // Verify CSS classes exist in styles.css
      var stylesCss = fs.readFileSync(path.join(ROOT, "assets/css/styles.css"), "utf8");
      var allAccentsStyled = ["whiskey", "moss", "lavender", "rust"].every(function (acc) {
        return (
          stylesCss.indexOf(".announcement-accent-" + acc) !== -1 &&
          stylesCss.indexOf("#yl-countdown-ticker.announcement-accent-" + acc) !== -1
        );
      });
      if (allAccentsStyled) {
        ok(
          "assets/css/styles.css contains .announcement-accent-* style rules for all 4 theme accents"
        );
      } else {
        fail("assets/css/styles.css missing .announcement-accent-* style rules");
      }
    } catch (e) {
      fail("Announcement Accent Contrast QA check failed", e.message);
    }
  })();

  /* ---------- Report a Reaction (safety.html) -- MoCRA adverse-event page ----------
   The page whose URL is printed on the packaging. Everything asserted here is
   something that, if it silently broke, would leave a jar in someone's hand
   pointing at a dead end: the clean-URL rewrite, the form's endpoint and field
   names, the eight serious-event checkboxes the FDA definition turns on, and
   the absence of any inline script (the CSP would refuse one, and this page is
   the last one that may fail to load).

   Note the shape of these checks: each one reads the real file and asserts the
   subject EXISTS before asserting anything about it. An `every()` over a
   selector that matched nothing is how four checks in this repo went green
   while examining nothing at all (AGENTS.md, "checks that stop checking"). */
  section("CSP baseline vs shipped pages (every inline script hash must be in _headers)");
  (function () {
    var crypto = require("crypto");
    var headersText = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
    var cspLine =
      headersText.split("\n").filter(function (l) {
        return /^\s*Content-Security-Policy:/.test(l);
      })[0] || "";
    var pageList = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var missing = [];
    var scanned = 0;
    pageList.forEach(function (page) {
      var file = path.join(ROOT, page);
      if (!fs.existsSync(file)) return;
      var html = fs.readFileSync(file, "utf8");
      var re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
      var mm;
      while ((mm = re.exec(html))) {
        var attrs = mm[1] || "";
        if (/\bsrc\s*=/i.test(attrs)) continue;
        if (/type\s*=\s*["']?(application\/ld\+json|speculationrules|text\/template)/i.test(attrs))
          continue;
        var body = mm[2];
        if (!body.trim()) continue;
        scanned++;
        var hash = "sha256-" + crypto.createHash("sha256").update(body, "utf8").digest("base64");
        if (cspLine.indexOf("'" + hash + "'") === -1) missing.push(page + " " + hash);
      }
    });
    if (!cspLine) fail("CSP line", "_headers carries no Content-Security-Policy line");
    else if (!scanned)
      fail("inline scripts", "no inline scripts found on any page -- the scan is broken");
    else if (missing.length) {
      fail(
        "inline scripts not covered by the shipped CSP (run npm run build-security-headers)",
        missing.join(", ")
      );
    } else
      ok(
        "all " +
          scanned +
          " inline scripts across " +
          pageList.length +
          " pages are hashed in _headers"
      );
  })();

  section("Report a Reaction page (safety.html) -- MoCRA adverse-event intake");
  (function checkSafetyPage() {
    var safetyPath = path.join(ROOT, "safety.html");
    if (!fs.existsSync(safetyPath)) {
      fail("safety.html", "missing -- this URL is printed on the packaging and cannot 404");
      return;
    }
    var safetyHtml = fs.readFileSync(safetyPath, "utf8");

    /* --- the same chrome every other top-level page ships (contact.html is the
     model; the shared PAGES loops above cover the Tawk block, the search modal,
     the footer and the JSON-LD, so this is what those do not check). --- */
    var chrome = [
      ["skip link", '<a href="#main-content" class="skip-link">'],
      ["header nav", '<header class="site-header">'],
      ["main landmark", '<main id="main-content">'],
      ["Umami marker", "<!--YL:site.umamiWebsiteId-->"],
      ["feature-style marker", "<!--YL:featureStyles-->"],
      ["cart drawer script", "assets/js/cart.js"],
      ["main.js", "assets/js/main.js"],
      ["page script (safety.js)", 'src="assets/js/safety.js"']
    ];
    chrome.forEach(function (pair) {
      if (safetyHtml.indexOf(pair[1]) !== -1) ok("safety.html has the " + pair[0]);
      else fail("safety.html is missing the " + pair[0], pair[1]);
    });

    if (/<script src="assets\/js\/safety\.js" defer><\/script>/.test(safetyHtml)) {
      ok("safety.html loads safety.js deferred");
    } else {
      fail("safety.html: safety.js must be loaded with defer", "found no deferred tag");
    }

    /* --- the theme-init snippet is the ONLY inline script. Anything else would
     need a new hash in scripts/inline-script-hashes.json, and a page that
     cannot execute its own form handler under the CSP is a page that silently
     stops accepting reports. --- */
    var inlineScripts = (
      safetyHtml.match(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g) || []
    ).filter(function (block) {
      return !/type\s*=\s*["']application\/ld\+json["']/.test(block);
    });
    var contactHtmlForTheme = fs.readFileSync(path.join(ROOT, "contact.html"), "utf8");
    var themeRe = /<script>\s*\n\s*\/\/ No-flash theme init[\s\S]*?<\/script>/;
    var contactTheme = contactHtmlForTheme.match(themeRe);
    var safetyTheme = safetyHtml.match(themeRe);
    if (contactTheme && safetyTheme && contactTheme[0] === safetyTheme[0]) {
      ok(
        "safety.html's theme-init script is byte-identical to contact.html's (hash already approved)"
      );
    } else {
      fail(
        "safety.html theme-init script diverges from contact.html's",
        "its CSP hash would change -- see scripts/inline-script-hashes.json"
      );
    }
    if (inlineScripts.length === 2) {
      ok("safety.html ships exactly 2 inline scripts (theme init + the shared Tawk.to loader)");
    } else {
      fail(
        "safety.html inline script count",
        "expected 2 (theme init + Tawk.to), found " +
          inlineScripts.length +
          " -- a new inline script needs a new CSP hash"
      );
    }

    /* --- the form itself --- */
    var formTag = (safetyHtml.match(/<form\b[^>]*class="safety-form"[^>]*>/) || [])[0];
    if (!formTag) {
      fail("safety.html .safety-form", "no form with that class -- there is no way to report");
    } else {
      if (/action="\/api\/safety-report"/.test(formTag)) {
        ok("safety.html form posts to /api/safety-report");
      } else {
        fail("safety.html form action", formTag);
      }
      if (/method="post"/i.test(formTag)) ok("safety.html form is a POST");
      else fail("safety.html form method", "must be POST -- the Worker refuses anything else");
    }

    var REQUIRED_FIELDS = [
      ["product_id", "which product"],
      ["lot", "lot or batch number"],
      ["channel", "purchase channel"],
      ["first_use_date", "date of first use"],
      ["reaction_date", "date the reaction started"],
      ["body_area", "where on the body"],
      ["description", "description of the reaction"],
      ["outcomes", "what happened next"],
      ["stopped_use", "whether they stopped using it"],
      ["reporter_name", "reporter name"],
      ["email", "reporter email"],
      ["reporter_phone", "reporter phone"],
      ["age_range", "age range"],
      ["sex", "sex"],
      ["contact_consent", "consent to follow-up"],
      ["website_hp", "honeypot"]
    ];
    var missingFields = REQUIRED_FIELDS.filter(function (pair) {
      return safetyHtml.indexOf('name="' + pair[0] + '"') === -1;
    });
    if (!missingFields.length) {
      ok(
        "safety.html carries all " +
          REQUIRED_FIELDS.length +
          " MedWatch 3500A fields the Worker reads, honeypot included"
      );
    } else {
      missingFields.forEach(function (pair) {
        fail("safety.html is missing the " + pair[1] + " field", 'name="' + pair[0] + '"');
      });
    }

    if (/name="email"[^>]*required|required[^>]*name="email"/.test(safetyHtml)) {
      ok("safety.html marks the email field required");
    } else {
      fail("safety.html email field", "must be required -- it is how the reference gets back");
    }
    if (/name="description"[^>]*required|required[^>]*name="description"/.test(safetyHtml)) {
      ok("safety.html marks the description field required");
    } else {
      fail("safety.html description field", "must be required -- there is no report without one");
    }

    /* --- the eight outcomes that make an event SERIOUS. These are the values
     the Worker computes its `serious` flag from; if a checkbox value here is
     renamed the flag silently stops being set and a 15-business-day FDA
     deadline is missed with no error anywhere. --- */
    var SERIOUS_VALUES = [
      "death",
      "life-threatening",
      "hospitalization",
      "disability",
      "congenital-anomaly",
      "infection",
      "disfigurement",
      "intervention"
    ];
    var missingSerious = SERIOUS_VALUES.filter(function (value) {
      return safetyHtml.indexOf('name="outcomes" value="' + value + '"') === -1;
    });
    if (!missingSerious.length) {
      ok("safety.html offers all 8 serious-adverse-event outcomes as checkboxes");
    } else {
      fail(
        "safety.html serious-outcome checkboxes missing",
        missingSerious.join(", ") + " -- the Worker's serious flag reads these exact values"
      );
    }
    ["doctor-visit", "otc-product", "cleared-up"].forEach(function (value) {
      if (safetyHtml.indexOf('name="outcomes" value="' + value + '"') !== -1) {
        ok('safety.html offers the "' + value + '" outcome');
      } else {
        fail("safety.html is missing the outcome " + value);
      }
    });

    var workerRoute = fs.readFileSync(path.join(ROOT, "workers/routes/safety-report.js"), "utf8");
    var pageValues = (safetyHtml.match(/name="outcomes" value="([a-z-]+)"/g) || []).map(
      function (m) {
        return m.replace(/^name="outcomes" value="/, "").replace(/"$/, "");
      }
    );
    if (!pageValues.length) {
      fail("safety.html outcome checkboxes", "none parsed -- the check below would be vacuous");
    } else {
      var unknown = pageValues.filter(function (value) {
        return workerRoute.indexOf('"' + value + '"') === -1;
      });
      if (!unknown.length) {
        ok(
          "all " +
            pageValues.length +
            " outcome values on the page are known to workers/routes/safety-report.js"
        );
      } else {
        fail("safety.html offers outcomes the Worker discards", unknown.join(", "));
      }
    }

    /* --- brand-voice / regulatory copy. This is a cosmetics page: it must not
     read as a drug claim, and it must say what happens to the record. The
     shared footer disclaimer legitimately contains "treat"/"cure" ("not
     intended to diagnose, treat, cure, or prevent"), so the page's own <main>
     is what is scanned. --- */
    var mainStart = safetyHtml.indexOf('<main id="main-content">');
    var mainEnd = safetyHtml.indexOf("</main>");
    if (mainStart === -1 || mainEnd === -1 || mainEnd < mainStart) {
      fail("safety.html <main>", "could not be isolated -- the copy checks below would be vacuous");
    } else {
      // Product names are injected into the product <select> at build time and
      // are the shop's own listing names, not this page's copy; scan around them.
      var mainCopy = safetyHtml
        .slice(mainStart, mainEnd)
        .replace(/<option[^>]*>[\s\S]*?<\/option>/gi, "");
      var claimWords = ["treat", "cure", "heal"].filter(function (word) {
        return new RegExp("\\b" + word, "i").test(mainCopy);
      });
      if (!claimWords.length) {
        ok('safety.html\'s own copy makes no drug claim (no "treat", "cure" or "heal")');
      } else {
        fail(
          "safety.html copy uses drug-claim language",
          claimWords.join(", ") + " -- this is a cosmetics page, not a medicine one"
        );
      }
      [
        ["15 business days", /15 business days/i],
        ["the MedWatch / FDA 3500A form", /3500A|MedWatch/i],
        ["the retention promise", /three years/i],
        ["what to do first (stop using it)", /stop using/i],
        ["emergency guidance (911)", /\b911\b/],
        ["Poison Control", /1-800-222-1222/]
      ].forEach(function (pair) {
        if (pair[1].test(mainCopy)) ok("safety.html tells the reader about " + pair[0]);
        else fail("safety.html does not mention " + pair[0]);
      });
    }

    /* --- the wiring around the page --- */
    var footerSrc = fs.readFileSync(path.join(ROOT, "assets/data/footer.html"), "utf8");
    if (/href="\/safety\.html"/.test(footerSrc)) {
      ok("assets/data/footer.html links to the reaction-report page");
    } else {
      fail("footer template has no link to /safety.html");
    }
    var pagesWithoutFooterLink = PAGES.filter(function (page) {
      var full = path.join(ROOT, page);
      if (!fs.existsSync(full)) return false;
      return fs.readFileSync(full, "utf8").indexOf('href="/safety.html"') === -1;
    });
    if (!pagesWithoutFooterLink.length) {
      ok("the reaction-report link reached all " + PAGES.length + " built footers");
    } else {
      fail(
        "pages whose footer is missing the reaction-report link",
        pagesWithoutFooterLink.join(", ") + " -- run npm run build-data"
      );
    }

    var redirectsSrc = fs.readFileSync(path.join(ROOT, "_redirects"), "utf8");
    if (/^\/safety\s+\/safety\.html\s+200$/m.test(redirectsSrc)) {
      ok("_redirects rewrites /safety to /safety.html (200, not a redirect)");
    } else {
      fail(
        "_redirects has no /safety rewrite",
        "that path is PRINTED ON THE PACKAGING and cannot 404 -- see build-security-headers.js"
      );
    }

    var sitemap = path.join(ROOT, "sitemap.xml");
    if (!fs.existsSync(sitemap)) {
      fail("sitemap.xml", "missing");
    } else if (fs.readFileSync(sitemap, "utf8").indexOf("/safety.html</loc>") !== -1) {
      ok("sitemap.xml lists safety.html");
    } else {
      fail("sitemap.xml does not list safety.html", "run npm run build-data");
    }

    var llms = path.join(ROOT, "llms.txt");
    if (!fs.existsSync(llms)) {
      fail("llms.txt", "missing");
    } else if (/\/safety\.html/.test(fs.readFileSync(llms, "utf8"))) {
      ok("llms.txt points assistants at the reaction-report page");
    } else {
      fail("llms.txt does not mention safety.html", "run npm run build-data");
    }

    /* llms.txt product lines are "- **Name** -- PRICE -- Category -- blurb"
     (build-site-data.js productLines). A comingSoon product is not for sale,
     so its price slot reads "(coming soon)" and carries no dollar figure --
     the 2026-09-08 audit (DI-16) found all five listed at full price with no
     availability marker. Every buyable product must still show a price, so
     the marker cannot leak onto in-stock lines either. */
    if (fs.existsSync(llms) && typeof RAW_CATALOG === "object" && RAW_CATALOG) {
      var llmsLines = fs.readFileSync(llms, "utf8").split("\n");
      var llmsProducts = Array.isArray(RAW_CATALOG.products) ? RAW_CATALOG.products : [];
      var llmsSoon = llmsProducts.filter(function (p) {
        return p && p.comingSoon === true;
      });
      if (!llmsProducts.length) {
        fail("llms.txt availability check has no subject", "products.json lists no products");
      }
      var llmsBad = [];
      llmsProducts.forEach(function (p) {
        var line = llmsLines.find(function (l) {
          return l.indexOf("- **" + p.name + "** -- ") === 0;
        });
        if (!line) {
          llmsBad.push(p.id + " (no product line)");
          return;
        }
        var priceSlot = line.split(" -- ")[1] || "";
        if (p.comingSoon === true) {
          if (priceSlot !== "(coming soon)" || /\$\s*\d/.test(priceSlot))
            llmsBad.push(p.id + ' (coming soon, price slot is "' + priceSlot + '")');
        } else if (!/^\$\d/.test(priceSlot) || /coming soon/i.test(priceSlot)) {
          llmsBad.push(p.id + ' (on sale, price slot is "' + priceSlot + '")');
        }
      });
      if (llmsBad.length) {
        fail("llms.txt availability markers", llmsBad.join("; ") + " -- run npm run build-data");
      } else if (llmsSoon.length) {
        ok(
          "llms.txt marks all " +
            llmsSoon.length +
            ' coming-soon products "(coming soon)" with no price, and prices the other ' +
            (llmsProducts.length - llmsSoon.length)
        );
      } else {
        ok("llms.txt prices every product (no coming-soon products to mark right now)");
      }
    }

    /* External links open in a new tab with rel="noopener noreferrer" -- both
     tokens. noopener alone severs window.opener; noreferrer also stops the
     shopper's URL (which can carry ?cart= share payloads and order-status
     tokens) being sent to Etsy, Instagram and the map providers as a
     Referer. The 2026-09-01 audit (L-crawl) found 233 links with noopener
     only. Checked on every top-level page and every generated product page;
     the source lives in the page files, assets/data/footer.html, main.js and
     build-site-data.js, so a miss here means one of those regressed. */
    var relPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var blankAnchors = 0;
    var relMisses = [];
    relPages.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      var html = fs.readFileSync(full, "utf8");
      var tagRe = /<a\b[^>]*>/gi;
      var tag;
      while ((tag = tagRe.exec(html))) {
        if (!/\btarget\s*=\s*["']_blank["']/i.test(tag[0])) continue;
        blankAnchors++;
        var relAttr = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
        var tokens = relAttr ? relAttr[1].toLowerCase().split(/\s+/) : [];
        if (tokens.indexOf("noopener") === -1 || tokens.indexOf("noreferrer") === -1) {
          relMisses.push(rel + ": " + tag[0].slice(0, 120));
        }
      }
    });
    if (!blankAnchors) {
      fail(
        "external-link rel check has no subject",
        'no <a target="_blank"> found on any page -- the footer alone links Etsy, Instagram and TikTok'
      );
    } else if (relMisses.length) {
      fail(
        relMisses.length + ' target="_blank" link(s) lack rel="noopener noreferrer"',
        relMisses.slice(0, 8).join(" | ") + (relMisses.length > 8 ? " | ..." : "")
      );
    } else {
      ok(
        "all " +
          blankAnchors +
          ' target="_blank" links across ' +
          relPages.length +
          ' pages carry rel="noopener noreferrer"'
      );
    }

    var privacyHtml = fs.readFileSync(path.join(ROOT, "privacy.html"), "utf8");
    [
      ["how long reaction reports are kept", /three years/i],
      ["that the FDA only sees them when the law requires it", /FDA/],
      ["that Resend delivers the email", /Resend/],
      ["it carries a link to the reporting page", /href="\/safety\.html"/]
    ].forEach(function (pair) {
      if (pair[1].test(privacyHtml)) ok("privacy.html says " + pair[0]);
      else fail("privacy.html does not say " + pair[0]);
    });

    /* --- the Worker end --- */
    var checkoutSrc = fs.readFileSync(path.join(ROOT, "workers/checkout.js"), "utf8");
    if (/"\/safety-report": handleSafetyReport/.test(checkoutSrc)) {
      ok("workers/checkout.js routes /safety-report");
    } else {
      fail("workers/checkout.js does not route /safety-report", "the form would 404");
    }
    if (/POST \/api\/safety-report/.test(checkoutSrc)) {
      ok("workers/checkout.js documents the route in its header comment");
    } else {
      fail("workers/checkout.js header comment does not list /api/safety-report");
    }

    var migrations = fs.readFileSync(path.join(ROOT, "workers/migrations-runner.js"), "utf8");
    var schemaSql = fs.readFileSync(path.join(ROOT, "workers/schema.sql"), "utf8");
    if (/CREATE TABLE IF NOT EXISTS adverse_events/.test(migrations)) {
      ok("workers/migrations-runner.js creates the adverse_events table");
    } else {
      fail("workers/migrations-runner.js has no adverse_events table");
    }
    if (/CREATE TABLE IF NOT EXISTS adverse_events/.test(schemaSql)) {
      ok("workers/schema.sql documents the adverse_events table");
    } else {
      fail("workers/schema.sql has no adverse_events table");
    }
  })();

  /* ---------- /.well-known/security.txt is present and not about to lapse ----------
   RFC 9116 requires Contact (at least once) and Expires (exactly once), and
   recommends an expiry under a year out. An expired security.txt is worse
   than no file: it tells a researcher the address is abandoned. The build
   hardcodes the date so the output stays reproducible, which means the only
   thing that can move it is a person -- so this gate is the reminder, and it
   goes red 30 days before the file lapses rather than on the day. */
  /* ---------- journal + feed are 404'd while the journal is switched off ----------
   site.enableJournal gates the whole feature, but journal.html and feed.xml
   are still written to disk and were still served 200 -- an orphan page with
   nothing on it and an RSS feed with zero items that a reader could subscribe
   to and never hear from (live audit 2026-09-02, L-2). build-security-headers
   .js adds a 404 rule for both while the flag is off. Assert the two agree,
   in both directions: a flag flipped on with the rules still in place would
   take the journal down silently, which is the worse failure of the two. */
  section("journal gate matches prepare-publish.js and _redirects");
  (function checkJournalGate() {
    var redirectsPath = path.join(ROOT, "_redirects");
    if (!fs.existsSync(redirectsPath)) {
      fail("_redirects", "missing -- run npm run build-security-headers");
      return;
    }
    var redirects = fs.readFileSync(redirectsPath, "utf8");
    var prepMod = require("./prepare-publish.js");
    var enabled = prepMod.isJournalEnabled(ROOT);
    ["journal", "journal.html", "feed.xml"].forEach(function (entry) {
      if (prepMod.JOURNAL_GATED_ENTRIES.indexOf(entry) !== -1) {
        ok("prepare-publish.js gates " + entry + " via JOURNAL_GATED_ENTRIES");
      } else {
        fail("prepare-publish.js gates " + entry, "missing from JOURNAL_GATED_ENTRIES");
      }
    });
    var hasJournalRedirect = /^\/journal(\/|\s)/m.test(redirects);
    if (!enabled && hasJournalRedirect) {
      fail(
        "journal is disabled but _redirects still contains /journal rules",
        "re-run npm run build-security-headers"
      );
    } else {
      ok(
        "_redirects matches site.enableJournal=" +
          enabled +
          (hasJournalRedirect ? " (journal redirects present)" : " (no /journal rules)")
      );
    }

    var wholesaleEnabled = prepMod.isWholesaleEnabled(ROOT);
    if (prepMod.WHOLESALE_GATED_ENTRIES.indexOf("wholesale.html") !== -1) {
      ok("prepare-publish.js gates wholesale.html via WHOLESALE_GATED_ENTRIES");
    } else {
      fail("prepare-publish.js gates wholesale.html", "missing from WHOLESALE_GATED_ENTRIES");
    }
    var hasWholesaleRedirect = /^\/wholesale(\/|\s)/m.test(redirects);
    if (!wholesaleEnabled && hasWholesaleRedirect) {
      fail(
        "wholesale is disabled but _redirects still contains /wholesale rules",
        "re-run npm run build-security-headers"
      );
    } else if (wholesaleEnabled && !hasWholesaleRedirect) {
      fail(
        "wholesale is enabled but _redirects is missing /wholesale rule",
        "re-run npm run build-security-headers"
      );
    } else {
      ok(
        "_redirects matches site.enableWholesale=" +
          wholesaleEnabled +
          (hasWholesaleRedirect ? " (/wholesale redirect present)" : " (no /wholesale rules)")
      );
    }
  })();

  section("security.txt (RFC 9116)");
  (function checkSecurityTxt() {
    var stPath = path.join(ROOT, ".well-known", "security.txt");
    if (!fs.existsSync(stPath)) {
      fail("/.well-known/security.txt", "missing -- run npm run build-data");
      return;
    }
    var st = fs.readFileSync(stPath, "utf8");
    var contacts = st.split("\n").filter(function (l) {
      return /^Contact:\s*\S/.test(l);
    });
    var expires = st.split("\n").filter(function (l) {
      return /^Expires:\s*\S/.test(l);
    });
    if (contacts.length >= 1) ok("security.txt has " + contacts.length + " Contact field(s)");
    else fail("security.txt has no Contact field", "RFC 9116 requires at least one");
    if (expires.length === 1) {
      ok("security.txt has exactly one Expires field");
      var when = Date.parse(expires[0].replace(/^Expires:\s*/, "").trim());
      if (isNaN(when)) {
        fail("security.txt Expires is not a parseable date", expires[0]);
      } else {
        var daysLeft = Math.floor((when - Date.now()) / 86400000);
        if (daysLeft <= 30) {
          fail(
            "security.txt expires in " + daysLeft + " day(s)",
            "move SECURITY_TXT_EXPIRES in scripts/build-site-data.js forward (under a year out) " +
              "and re-run npm run build-data"
          );
        } else if (daysLeft > 366) {
          fail(
            "security.txt expires " + daysLeft + " days out",
            "RFC 9116 recommends less than a year"
          );
        } else {
          ok("security.txt expiry is " + daysLeft + " days out (RFC 9116 wants under a year)");
        }
      }
    } else {
      fail(
        "security.txt Expires field count is " + expires.length,
        "RFC 9116 requires exactly one"
      );
    }
  })();

  /* ---------- SERP-safe <title> and meta description on every page ----------
   Google renders roughly the first 60 characters of a title and 155 of a
   description before it truncates. Nothing checked either, so four product
   titles and three page descriptions had drifted past those limits -- and the
   half of a title that gets cut is the end, which is where the brand lives
   (live audit 2026-09-02, L-6 and L-7). Lengths are measured on the DECODED
   text: "Y&#39;all" is one apostrophe to a search engine, not five characters.
   Uniqueness is checked in the same pass because a duplicated title is the
   other way this silently goes wrong. */
  section("SERP-safe titles and meta descriptions");
  (function checkSerpText() {
    var TITLE_MAX = 60;
    var DESC_MAX = 155;
    var serpPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var decode = function (str) {
      return String(str)
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&mdash;/g, "\u2014")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
    };
    var titles = {};
    var descs = {};
    var checked = 0;
    var longTitles = [];
    var longDescs = [];
    var dupes = [];
    serpPages.forEach(function (page) {
      var full = path.join(ROOT, page);
      if (!fs.existsSync(full)) return;
      var html = fs.readFileSync(full, "utf8");
      var tm = html.match(/<title>([\s\S]*?)<\/title>/);
      var dm = html.match(/<meta name="description" content="([\s\S]*?)">/);
      if (!tm) {
        fail(page + ": no <title>", "every page needs one");
        return;
      }
      /* 404.html, thank-you.html and welcome.html are noindex, nofollow -- they
       never appear in a result page, so there is no snippet for a description
       to fill. Everything indexable must have one. */
      var isNoindex = /<meta name="robots" content="[^"]*noindex/i.test(html);
      if (!dm && !isNoindex) {
        fail(page + ": no meta description", "every indexable page needs one");
        return;
      }
      checked++;
      var t = decode(tm[1]);
      if (t.length > TITLE_MAX) longTitles.push(page + " (" + t.length + "): " + t);
      if (titles[t]) dupes.push("title shared by " + titles[t] + " and " + page);
      else titles[t] = page;
      if (dm) {
        var d = decode(dm[1]);
        if (d.length > DESC_MAX) longDescs.push(page + " (" + d.length + ")");
        if (descs[d]) dupes.push("description shared by " + descs[d] + " and " + page);
        else descs[d] = page;
      }
    });
    /* An empty page list would make every "0 pages over the limit" line below
     pass while examining nothing. */
    if (checked < serpPages.length) {
      fail(
        "SERP text coverage",
        "only " + checked + " of " + serpPages.length + " pages passed the title/description check"
      );
    } else {
      ok("all " + checked + " pages carry a <title>, and every indexable one a description");
    }
    if (longTitles.length) {
      longTitles.forEach(function (t) {
        fail("<title> over " + TITLE_MAX + " chars -- Google will truncate it", t);
      });
    } else if (checked) {
      ok("all " + checked + " titles are within " + TITLE_MAX + " characters");
    }
    if (longDescs.length) {
      longDescs.forEach(function (d) {
        fail("meta description over " + DESC_MAX + " chars -- Google will truncate it", d);
      });
    } else if (checked) {
      ok("all " + checked + " meta descriptions are within " + DESC_MAX + " characters");
    }
    if (dupes.length) {
      dupes.forEach(function (d) {
        fail("duplicate SERP text", d);
      });
    } else if (checked) {
      ok("every title and description is unique across " + checked + " pages");
    }
  })();

  /* ---------- Milestone 4: Self-Hosted Localization Suite & Static QA Invariants ---------- */
  section("Milestone 4: Self-Hosted Localization Suite & Static QA Invariants");
  (function checkLocalizationInvariants() {
    // 1. Zero Google Translate domains in deploy configs (_headers)
    var deployFiles = ["_headers"];
    var forbiddenDomains = [
      "translate.google.com",
      "translate.googleapis.com",
      "translate-pa.googleapis.com"
    ];
    deployFiles.forEach(function (file) {
      var filePath = path.join(ROOT, file);
      if (!fs.existsSync(filePath)) {
        fail(file, "deploy config file missing");
        return;
      }
      var content = fs.readFileSync(filePath, "utf8");
      forbiddenDomains.forEach(function (domain) {
        if (content.indexOf(domain) === -1) {
          ok(file + ": zero occurrences of " + domain);
        } else {
          fail(file + " contains legacy Google Translate domain", domain);
        }
      });
    });

    // 2. Main CSP present in _headers (single source of truth)
    try {
      var cspHeaders = extractHeadersFileCSP();
      if (cspHeaders) {
        ok("M4: main CSP present in _headers");
      } else {
        fail("M4: main CSP missing from _headers");
      }
    } catch (e) {
      fail("M4: CSP check failed", e.message);
    }

    // 3. Zero legacy Google Translate CSS rules in assets/css/*.css
    var cssDir = path.join(ROOT, "assets/css");
    var legacyCssRules = [
      ".skiptranslate",
      "#google_translate_element",
      ".goog-te-banner-frame",
      "html.translated-ltr body",
      "body.translated-ltr",
      ".goog-te-combo"
    ];
    if (fs.existsSync(cssDir)) {
      var cssFiles = fs.readdirSync(cssDir).filter((f) => f.endsWith(".css"));
      if (cssFiles.length === 0) {
        fail("assets/css", "missing stylesheet files");
      }
      cssFiles.forEach(function (cssFile) {
        var cssPath = path.join(cssDir, cssFile);
        var cssContent = fs.readFileSync(cssPath, "utf8");
        legacyCssRules.forEach(function (rule) {
          if (cssContent.indexOf(rule) === -1) {
            ok(cssFile + ": zero legacy Google Translate CSS rule (" + rule + ")");
          } else {
            fail(cssFile + " contains legacy Google Translate CSS rule", rule);
          }
        });
      });
    } else {
      fail("assets/css", "missing css directory");
    }

    // 4. assets/data/locales/*.json exist and validate brand glossary terms
    var expectedLocales = ["en", "es"];
    expectedLocales.forEach(function (lang) {
      var localePath = path.join(ROOT, "assets/data/locales", lang + ".json");
      if (fs.existsSync(localePath)) {
        try {
          var parsedLocale = JSON.parse(fs.readFileSync(localePath, "utf8"));
          if (parsedLocale.meta && parsedLocale.meta.code === lang && parsedLocale.phrases) {
            var phraseCount = Object.keys(parsedLocale.phrases).length;
            if (phraseCount >= 40) {
              ok(
                "assets/data/locales/" +
                  lang +
                  ".json: valid dictionary with " +
                  phraseCount +
                  " phrases"
              );
            } else {
              fail(
                "assets/data/locales/" + lang + ".json",
                "too few phrases (" + phraseCount + ")"
              );
            }
          } else {
            fail("assets/data/locales/" + lang + ".json", "invalid schema structure");
          }
        } catch (err) {
          fail("assets/data/locales/" + lang + ".json", "JSON parse error: " + err.message);
        }
      } else {
        fail("assets/data/locales/" + lang + ".json", "locale file not found");
      }
    });

    // Brand glossary validation
    var glossaryPath = path.join(ROOT, "assets/data/brand-glossary.json");
    if (fs.existsSync(glossaryPath)) {
      try {
        var glossary = JSON.parse(fs.readFileSync(glossaryPath, "utf8"));
        if (Array.isArray(glossary.protectedTerms) && glossary.categories && glossary.rules) {
          ok(
            "assets/data/brand-glossary.json: structural schema valid with " +
              glossary.protectedTerms.length +
              " protected terms"
          );
          var requiredTerms = [
            "Y'allternative Living",
            "Porch Sweep",
            "Cathedral Dust",
            "Bless Your Heart",
            "Unbothered",
            "Calendula officinalis",
            "Arnica montana",
            "Boswellia carterii",
            "Lavandula angustifolia",
            "Magnesium chloride"
          ];
          requiredTerms.forEach(function (term) {
            if (glossary.protectedTerms.indexOf(term) !== -1) {
              ok("Brand glossary protects term: " + term);
            } else {
              fail("Brand glossary missing protected term", term);
            }
          });
        } else {
          fail("assets/data/brand-glossary.json", "missing protectedTerms, categories, or rules");
        }
      } catch (err) {
        fail("assets/data/brand-glossary.json", "JSON parse error: " + err.message);
      }
    } else {
      fail("assets/data/brand-glossary.json", "file not found");
    }

    // Locales-data.js compiled bundle validation
    var localesBundlePath = path.join(ROOT, "assets/js/locales-data.js");
    if (fs.existsSync(localesBundlePath)) {
      ok("assets/js/locales-data.js exists on disk");
    } else {
      fail("assets/js/locales-data.js", "missing bundle file -- run npm run build-data");
    }

    /* One dictionary file per locale, and a core that is still a core.
     locales-data.js is precached and therefore paid for by every visitor
     including the English majority, so its size is a shipped-bytes assertion,
     not a tidiness one: the day someone folds the phrase data back into it,
     this fails rather than the payload quietly tripling. */
    var enLocaleDocForParity = fs.existsSync(path.join(ROOT, "assets/data/locales/en.json"))
      ? JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8"))
      : { phrases: {} };
    var enPhrasesForParity = enLocaleDocForParity.phrases || {};
    var parityCatalogPath = path.join(ROOT, "assets/data/catalog-config.json");
    var parityFreeShipDollars = 40;
    if (fs.existsSync(parityCatalogPath)) {
      try {
        var parityCfg = JSON.parse(fs.readFileSync(parityCatalogPath, "utf8"));
        var rawShipThresh = Number(
          parityCfg && parityCfg.shop && parityCfg.shop.freeShippingThreshold
        );
        if (Number.isFinite(rawShipThresh) && rawShipThresh >= 0) {
          parityFreeShipDollars = rawShipThresh;
        }
      } catch {
        /* fall back to default 40 */
      }
    }
    var buildSiteDataForParity = require("./build-site-data.js");
    var freeShipPhraseRe = buildSiteDataForParity.FREE_SHIPPING_FIGURE;

    expectedLocales.forEach(function (code) {
      var localeFile = path.join(ROOT, "assets/js/locales/" + code + ".js");
      var sourceJsonFile = path.join(ROOT, "assets/data/locales/" + code + ".json");
      if (!fs.existsSync(localeFile)) {
        fail("assets/js/locales/" + code + ".js", "missing -- run npm run build-data");
        return;
      }
      ok("assets/js/locales/" + code + ".js exists on disk");
      if (!fs.existsSync(sourceJsonFile)) {
        fail("assets/js/locales/" + code + ".js", "source JSON missing for parity check");
        return;
      }
      try {
        var sourceDoc = JSON.parse(fs.readFileSync(sourceJsonFile, "utf8"));
        var resolvedLocale = require.resolve(localeFile);
        delete require.cache[resolvedLocale];
        var compiledDoc = require(resolvedLocale);
        if (
          !compiledDoc ||
          typeof compiledDoc !== "object" ||
          !compiledDoc.phrases ||
          typeof compiledDoc.phrases !== "object"
        ) {
          fail(
            "assets/js/locales/" + code + ".js",
            "exported module missing phrases object -- run npm run build-data"
          );
          return;
        }
        var srcPhrases = sourceDoc.phrases || {};
        var cmpPhrases = compiledDoc.phrases;
        var srcKeys = Object.keys(srcPhrases);
        var cmpKeys = Object.keys(cmpPhrases);
        if (!srcKeys.length) {
          fail("assets/data/locales/" + code + ".json", "has no phrases to compare");
          return;
        }
        var missingInCompiled = [];
        var valueDiffs = [];
        srcKeys.forEach(function (k) {
          if (!Object.hasOwn(cmpPhrases, k)) {
            missingInCompiled.push(k);
          } else {
            var expectedVal = srcPhrases[k];
            if (
              parityFreeShipDollars > 0 &&
              typeof expectedVal === "string" &&
              typeof enPhrasesForParity[k] === "string"
            ) {
              freeShipPhraseRe.lastIndex = 0;
              if (freeShipPhraseRe.test(enPhrasesForParity[k])) {
                expectedVal = buildSiteDataForParity.withFreeShippingFigure(
                  expectedVal,
                  parityFreeShipDollars
                );
              }
            }
            if (cmpPhrases[k] !== expectedVal) {
              valueDiffs.push(k);
            }
          }
        });
        var extraInCompiled = cmpKeys.filter(function (k) {
          return !Object.hasOwn(srcPhrases, k);
        });
        var metaDiffs = Object.keys(sourceDoc)
          .filter(function (k) {
            return k !== "phrases";
          })
          .filter(function (k) {
            return JSON.stringify(compiledDoc[k]) !== JSON.stringify(sourceDoc[k]);
          });
        if (
          missingInCompiled.length ||
          extraInCompiled.length ||
          valueDiffs.length ||
          metaDiffs.length
        ) {
          var parts = [];
          if (missingInCompiled.length) {
            parts.push(
              missingInCompiled.length +
                " missing key(s) (" +
                missingInCompiled.slice(0, 5).join(", ") +
                ")"
            );
          }
          if (extraInCompiled.length) {
            parts.push(
              extraInCompiled.length +
                " extra key(s) (" +
                extraInCompiled.slice(0, 5).join(", ") +
                ")"
            );
          }
          if (valueDiffs.length) {
            parts.push(
              valueDiffs.length + " mismatched value(s) (" + valueDiffs.slice(0, 5).join(", ") + ")"
            );
          }
          if (metaDiffs.length) {
            parts.push("metadata mismatch (" + metaDiffs.join(", ") + ")");
          }
          fail(
            "assets/js/locales/" + code + ".js",
            "out of sync with assets/data/locales/" +
              code +
              ".json: " +
              parts.join("; ") +
              " -- run npm run build-data"
          );
        } else {
          ok(
            "assets/js/locales/" +
              code +
              ".js matches assets/data/locales/" +
              code +
              ".json (" +
              srcKeys.length +
              " phrases)"
          );
        }
      } catch (err) {
        fail("assets/js/locales/" + code + ".js", "parity check failed: " + err.message);
      }
    });
    if (fs.existsSync(localesBundlePath)) {
      var coreBytes = fs.statSync(localesBundlePath).size;
      if (coreBytes < 60 * 1024) {
        ok(
          "assets/js/locales-data.js is still the small core (" +
            Math.round(coreBytes / 1024) +
            "KB)"
        );
      } else {
        fail(
          "assets/js/locales-data.js",
          "grew to " +
            Math.round(coreBytes / 1024) +
            "KB -- the dictionaries belong in assets/js/locales/<code>.js, not here"
        );
      }
    }

    /* 5. NO hreflang anywhere.
     The branch that added the translator also advertised five localised
     sites to search engines: x-default + en + five ?lang= alternates on 33
     pages, plus 224 <xhtml:link> elements in sitemap.xml. Every claim was
     false -- /shop.html?lang=es serves the byte-identical English file, with
     an English <title> and <meta description> the client-side engine never
     touches, and it canonicalises away from itself, which is exactly what
     Google's rule says an hreflang alternate must not do. The 2026-09-02
     audit (S5) called it: ship the picker, drop the SEO layer.

     These assertions are the inverse of the ones they replace, and they are
     written so an absent subject fails: the page list is asserted non-empty
     before anything is asserted over it. */
    var allHtmlPages = PAGES.concat(generatedPages("products"), generatedPages("journal")).map(
      function (p) {
        return path.join(ROOT, p);
      }
    );

    if (allHtmlPages.length >= 30) {
      ok("hreflang scan has " + allHtmlPages.length + " HTML pages to examine");
    } else {
      fail(
        "hreflang scan page list",
        "expected >= 30 pages (13 static + 19 PDPs), found " + allHtmlPages.length
      );
    }

    var hreflangPages = allHtmlPages.filter(function (filePath) {
      return /<link\s+rel="alternate"\s+hreflang=/i.test(fs.readFileSync(filePath, "utf8"));
    });

    if (hreflangPages.length === 0) {
      ok(
        "None of the " +
          allHtmlPages.length +
          " HTML pages carries an hreflang alternate (the ?lang= SEO layer is not shipped)"
      );
    } else {
      fail(
        "Pages still carrying hreflang tags",
        hreflangPages
          .map(function (f) {
            return path.relative(ROOT, f);
          })
          .join("; ") + " -- run npm run build-data, which strips them"
      );
    }

    // 6. sitemap.xml carries canonical URLs only -- no ?lang= alternates.
    var sitemapPath = path.join(ROOT, "sitemap.xml");
    if (fs.existsSync(sitemapPath)) {
      var sitemapContent = fs.readFileSync(sitemapPath, "utf8");

      var locCount = (sitemapContent.match(/<loc>/g) || []).length;
      if (locCount >= 30) {
        ok("sitemap.xml lists " + locCount + " canonical URLs");
      } else {
        fail("sitemap.xml", "expected >= 30 <loc> entries, found " + locCount);
      }

      var xhtmlLinkCount = (sitemapContent.match(/<xhtml:link/g) || []).length;
      if (xhtmlLinkCount === 0) {
        ok("sitemap.xml contains no <xhtml:link> localization alternates");
      } else {
        fail(
          "sitemap.xml alternate links",
          "expected 0 <xhtml:link> elements, found " + xhtmlLinkCount
        );
      }

      if (sitemapContent.indexOf("?lang=") === -1) {
        ok("sitemap.xml references no ?lang= URLs");
      } else {
        fail("sitemap.xml", "still references ?lang= URLs");
      }
    } else {
      fail("sitemap.xml", "file not found");
    }

    // 6b. robots.txt keeps crawlers off the ?lang= duplicates.
    var robotsPath = path.join(ROOT, "robots.txt");
    if (fs.existsSync(robotsPath)) {
      var robotsContent = fs.readFileSync(robotsPath, "utf8");
      if (/^Disallow: \/\*\?lang=$/m.test(robotsContent)) {
        ok("robots.txt disallows /*?lang= (no crawlable duplicate of every page)");
      } else {
        fail("robots.txt", "missing 'Disallow: /*?lang=' -- run npm run build-data");
      }
    } else {
      fail("robots.txt", "file not found");
    }

    // 6c. IndexNow ownership verification key file (<key>.txt) exists at site root.
    var indexNowKey = "8a4e9f2c6b1d7035e4a8c9f01234b567";
    var indexNowPath = path.join(ROOT, indexNowKey + ".txt");
    if (fs.existsSync(indexNowPath)) {
      var indexNowContent = fs.readFileSync(indexNowPath, "utf8").trim();
      if (indexNowContent === indexNowKey) {
        ok("IndexNow verification key file (" + indexNowKey + ".txt) matches key");
      } else {
        fail("IndexNow key file", indexNowKey + ".txt content does not match key");
      }
    } else {
      fail("IndexNow key file", indexNowKey + ".txt not found -- run npm run build-data");
    }

    // 6d. Google Merchant Center XML feed (merchant-feed.xml) exists, emits per-variant
    //     <g:item_group_id> items (never combined S/L/XL sizes), covers all physical products,
    //     and excludes the digital gift card.
    var merchantFeedPath = path.join(ROOT, "merchant-feed.xml");
    if (fs.existsSync(merchantFeedPath)) {
      var merchantFeedContent = fs.readFileSync(merchantFeedPath, "utf8");
      var itemBlocks = merchantFeedContent.match(/<item>[\s\S]*?<\/item>/g) || [];
      var hasCombinedSizes = /<g:size>[^<]*\/[^<]*<\/g:size>/.test(merchantFeedContent);
      var hasItemGroups = merchantFeedContent.indexOf("<g:item_group_id>") !== -1;
      var apparelMissingAttrs = itemBlocks.filter(function (block) {
        if (
          block.indexOf("<g:google_product_category>Apparel &amp; Accessories") === -1 &&
          block.indexOf("<g:google_product_category>Apparel & Accessories") === -1
        ) {
          return false;
        }
        return (
          block.indexOf("<g:age_group>") === -1 ||
          block.indexOf("<g:gender>") === -1 ||
          block.indexOf("<g:color>") === -1
        );
      });
      var keychainWithSize = itemBlocks.filter(function (block) {
        return (
          block.indexOf("<g:item_group_id>protection-keychain</g:item_group_id>") !== -1 &&
          block.indexOf("<g:size>") !== -1
        );
      });
      var extractFeedTag = function (block, tag) {
        var m = block.match(new RegExp("<g:" + tag + ">([^<]*)</g:" + tag + ">"));
        if (!m) return "";
        return m[1]
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&apos;/g, "'")
          .trim();
      };
      var groupTuples = {};
      var emptyVariantGroupItems = [];
      var duplicateVariantGroupItems = [];
      var overLengthVariantAttrs = [];
      itemBlocks.forEach(function (block) {
        var groupId = extractFeedTag(block, "item_group_id");
        var itemId = extractFeedTag(block, "id");
        var sizeVal = extractFeedTag(block, "size");
        var colorVal = extractFeedTag(block, "color");
        var patternVal = extractFeedTag(block, "pattern");
        var materialVal = extractFeedTag(block, "material");
        var ageGroupVal = extractFeedTag(block, "age_group");
        var genderVal = extractFeedTag(block, "gender");
        if (materialVal.length > 200) {
          overLengthVariantAttrs.push(itemId + ":material(" + materialVal.length + ")");
        }
        if (patternVal.length > 100) {
          overLengthVariantAttrs.push(itemId + ":pattern(" + patternVal.length + ")");
        }
        if (!groupId) return;
        var tupleValues = [sizeVal, colorVal, patternVal, materialVal, ageGroupVal, genderVal];
        if (
          tupleValues.every(function (v) {
            return !v;
          })
        ) {
          emptyVariantGroupItems.push(groupId + "/" + itemId);
        }
        var tupleKey = tupleValues
          .map(function (v) {
            return v.toLowerCase();
          })
          .join("|");
        if (!groupTuples[groupId]) groupTuples[groupId] = {};
        if (groupTuples[groupId][tupleKey]) {
          duplicateVariantGroupItems.push(groupId + "/" + itemId);
        } else {
          groupTuples[groupId][tupleKey] = itemId;
        }
      });
      if (
        merchantFeedContent.indexOf('xmlns:g="http://base.google.com/ns/1.0"') !== -1 &&
        itemBlocks.length >= 21 &&
        hasItemGroups &&
        !hasCombinedSizes &&
        apparelMissingAttrs.length === 0 &&
        keychainWithSize.length === 0 &&
        emptyVariantGroupItems.length === 0 &&
        duplicateVariantGroupItems.length === 0 &&
        overLengthVariantAttrs.length === 0 &&
        merchantFeedContent.indexOf("yallternative-gift-card") === -1
      ) {
        ok(
          "merchant-feed.xml emits " +
            itemBlocks.length +
            " spec-compliant per-variant items across " +
            Object.keys(groupTuples).length +
            " unique item_group_id groups with apparel attributes, and excludes the digital gift card"
        );
      } else {
        fail(
          "merchant-feed.xml",
          "failed GMC variant spec check (items=" +
            itemBlocks.length +
            ", item_group_id=" +
            hasItemGroups +
            ", combinedSizes=" +
            hasCombinedSizes +
            ", apparelMissingAttrs=" +
            apparelMissingAttrs.length +
            ", keychainWithSize=" +
            keychainWithSize.length +
            ", emptyVariantGroupItems=" +
            emptyVariantGroupItems.join(",") +
            ", duplicateVariantGroupItems=" +
            duplicateVariantGroupItems.join(",") +
            ", overLengthVariantAttrs=" +
            overLengthVariantAttrs.join(",") +
            ")"
        );
      }
    } else {
      fail("merchant-feed.xml", "file not found -- run npm run build-data");
    }

    // 6e. Universal Commerce Protocol discovery profile (/.well-known/ucp) & Markdown alternates.
    var ucpPath = path.join(ROOT, ".well-known/ucp");
    if (fs.existsSync(ucpPath)) {
      try {
        var ucpDoc = JSON.parse(fs.readFileSync(ucpPath, "utf8"));
        if (ucpDoc && ucpDoc.ucp && ucpDoc.ucp.version && ucpDoc.merchant && ucpDoc.webmcp) {
          ok(".well-known/ucp is valid JSON advertising UCP capabilities and WebMCP tools");
        } else {
          fail(".well-known/ucp", "missing required ucp/merchant/webmcp fields");
        }
      } catch (e) {
        fail(".well-known/ucp", "invalid JSON: " + e.message);
      }
    } else {
      fail(".well-known/ucp", "file not found -- run npm run build-data");
    }

    // 6f. Dedicated maskable PWA icons and branded 1200x630 OG cards exist.
    var mask192 = fs.existsSync(path.join(ROOT, "assets/img/favicon-192-maskable.png"));
    var mask512 = fs.existsSync(path.join(ROOT, "assets/img/favicon-512-maskable.png"));
    if (mask192 && mask512) {
      ok("Dedicated maskable PWA icons (192x192 and 512x512) exist on disk");
    } else {
      fail("PWA maskable icons", "missing favicon-192-maskable.png or favicon-512-maskable.png");
    }

    // 7. sw.js precaches /assets/js/translator.js and /assets/js/locales/en.js,
    //    while keeping lazy non-English assets (locales-data.js, translator-engine.js,
    //    and non-English dictionaries) out of ASSETS_TO_CACHE.
    var swPath = path.join(ROOT, "sw.js");
    if (fs.existsSync(swPath)) {
      var swContent = fs.readFileSync(swPath, "utf8");
      if (swContent.indexOf("'/assets/js/locales-data.js'") === -1) {
        ok("sw.js ASSETS_TO_CACHE omits '/assets/js/locales-data.js' (loads on demand)");
      } else {
        fail(
          "sw.js",
          "precaches '/assets/js/locales-data.js' -- glossary loads on demand for non-English visits"
        );
      }
      if (swContent.indexOf("'/assets/js/translator-engine.js'") === -1) {
        ok("sw.js ASSETS_TO_CACHE omits '/assets/js/translator-engine.js' (loads on demand)");
      } else {
        fail(
          "sw.js",
          "precaches '/assets/js/translator-engine.js' -- engine loads on demand for non-English visits"
        );
      }
      /* en is the runtime template dictionary every English page needs, so it is
       precached with the translator shim. Non-English dictionaries are
       deliberately NOT here -- see the note in sw.js -- and this asserts that
       too, because quietly precaching them would undo the split without failing
       anything else. */
      if (swContent.indexOf("'/assets/js/locales/en.js'") !== -1) {
        ok("sw.js ASSETS_TO_CACHE includes '/assets/js/locales/en.js'");
      } else {
        fail("sw.js", "missing '/assets/js/locales/en.js' in ASSETS_TO_CACHE");
      }
      var precachedLocales = expectedLocales.filter(function (code) {
        return code !== "en" && swContent.indexOf("'/assets/js/locales/" + code + ".js'") !== -1;
      });
      if (precachedLocales.length === 0) {
        ok("sw.js precaches no non-English dictionary (they load on demand)");
      } else {
        fail(
          "sw.js",
          "precaches " +
            precachedLocales.join(", ") +
            " -- those are fetched on demand on purpose; precaching them puts every dictionary on every visitor"
        );
      }
      if (swContent.indexOf("'/assets/js/translator.js'") !== -1) {
        ok("sw.js ASSETS_TO_CACHE includes '/assets/js/translator.js'");
      } else {
        fail("sw.js", "missing '/assets/js/translator.js' in ASSETS_TO_CACHE");
      }
    } else {
      fail("sw.js", "file not found");
    }
  })();

  /* ---------- Dictionary coverage ---------- */
  section("Localization: dictionary coverage");
  (function checkDictionaryCoverage() {
    /* The 2026-09-01 audit found 120 of 206 English dictionary values (58%)
     matching nothing on any page: the dictionary had been authored against an
     imagined shop, and nothing checked it against the real markup. The gate
     that catches that now lives in scripts/build-site-data.js and runs on every
     build; this re-asserts it from the static gate as well, so a dictionary
     edit committed without re-running the build cannot reach CI green. */
    var buildData;
    try {
      buildData = require("./build-site-data.js");
    } catch (err) {
      fail("build-site-data.js", "could not be required: " + err.message);
      return;
    }
    if (typeof buildData.validateDictionaryCoverage !== "function") {
      fail("build-site-data.js", "does not export validateDictionaryCoverage");
      return;
    }

    var LANGS = ["en", "es"];
    var locales = {};
    var loadFailed = false;
    LANGS.forEach(function (lang) {
      try {
        locales[lang] = JSON.parse(
          fs.readFileSync(path.join(ROOT, "assets/data/locales", lang + ".json"), "utf8")
        );
      } catch (err) {
        loadFailed = true;
        fail("assets/data/locales/" + lang + ".json", "unreadable: " + err.message);
      }
    });
    if (loadFailed) return;

    var runtimeManifest;
    var basis;
    try {
      runtimeManifest = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/i18n-runtime-strings.json"), "utf8")
      );
    } catch (err) {
      fail("assets/data/i18n-runtime-strings.json", "unreadable: " + err.message);
      return;
    }
    try {
      basis = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/i18n-translation-basis.json"), "utf8")
      );
    } catch (err) {
      fail("assets/data/i18n-translation-basis.json", "unreadable: " + err.message);
      return;
    }

    /* Count the subject before asserting over it: a dictionary that had somehow
     become empty would otherwise sail through every loop below. */
    var keyCount = Object.keys(locales.en.phrases || {}).length;
    if (keyCount >= 300) {
      ok("en.json carries " + keyCount + " dictionary keys");
    } else {
      fail("assets/data/locales/en.json", "only " + keyCount + " keys -- expected 300 or more");
      return;
    }
    var runtimeCount = (runtimeManifest.strings || []).length;
    if (runtimeCount > 0) {
      ok("i18n-runtime-strings.json declares " + runtimeCount + " runtime-only string(s)");
    } else {
      fail("assets/data/i18n-runtime-strings.json", "declares no strings");
    }
    var basisCount = Object.keys(basis.basis || {}).length;
    if (basisCount === keyCount) {
      ok("i18n-translation-basis.json records a basis for all " + basisCount + " key(s)");
    } else {
      fail(
        "assets/data/i18n-translation-basis.json",
        "records " + basisCount + " key(s) but en.json has " + keyCount
      );
    }

    try {
      /* The same allowance the build makes: text the owner edits in /admin may
       move ahead of its translation. The record itself must not be empty. */
      var cmsKeys = JSON.parse(
        fs.readFileSync(path.join(ROOT, "assets/data/i18n-cms-keys.json"), "utf8")
      ).keys;
      if (!Array.isArray(cmsKeys) || cmsKeys.length < 50) {
        fail("assets/data/i18n-cms-keys.json", "holds too few keys; run npm run build-data");
        return;
      }
      buildData.validateDictionaryCoverage(locales, runtimeManifest, basis, new Set(cmsKeys));
      ok(
        "every English dictionary value is reachable in the built site or the runtime " +
          "manifest, every locale is complete, and no English value has drifted from its " +
          "recorded translation basis"
      );
    } catch (err) {
      fail("dictionary coverage", err.message);
    }

    /* Reverse check: every static tr("...") / tr('...') key referenced in shipped
     assets/js/*.js files must exist with a non-empty value in en.json and es.json.
     Browserless and static so it runs cleanly in CI with PUPPETEER_SKIP_DOWNLOAD. */
    (function checkShippedJsTrKeys() {
      var jsDir = path.join(ROOT, "assets/js");
      var jsFiles = fs
        .readdirSync(jsDir)
        .filter(function (f) {
          return f.endsWith(".js");
        })
        .sort();
      var trPattern = /\btr\(\s*(["'])([^"']+)\1/g;
      var scannedFilesWithTr = 0;
      var distinctKeys = new Set();
      var missingEntries = [];

      jsFiles.forEach(function (fileName) {
        var src = fs.readFileSync(path.join(jsDir, fileName), "utf8");
        var fileKeys = new Set();
        var match;
        trPattern.lastIndex = 0;
        while ((match = trPattern.exec(src)) !== null) {
          fileKeys.add(match[2]);
          distinctKeys.add(match[2]);
        }
        if (!fileKeys.size) return;
        scannedFilesWithTr++;
        Array.from(fileKeys)
          .sort()
          .forEach(function (key) {
            var missingLangs = LANGS.filter(function (lang) {
              var val = locales[lang] && locales[lang].phrases && locales[lang].phrases[key];
              return typeof val !== "string" || !val.trim();
            });
            if (missingLangs.length) {
              missingEntries.push(
                "assets/js/" +
                  fileName +
                  ": '" +
                  key +
                  "' missing/empty in " +
                  missingLangs.join(", ")
              );
            }
          });
      });

      if (scannedFilesWithTr < 1 || distinctKeys.size < 50) {
        fail(
          "JS tr() key coverage",
          "only found " +
            distinctKeys.size +
            " tr() key(s) across " +
            scannedFilesWithTr +
            " file(s) in assets/js/ -- expected at least 50 keys"
        );
      } else if (missingEntries.length) {
        fail(
          "JS tr() key coverage",
          missingEntries.length +
            " missing or empty locale key(s) referenced via tr():\n      " +
            missingEntries.join("\n      ")
        );
      } else {
        ok(
          "all " +
            distinctKeys.size +
            " static tr() key(s) across " +
            scannedFilesWithTr +
            " shipped JS file(s) exist in en.json and es.json"
        );
      }
    })();

    /* The three keys the audit found identical in all five locales
     (pdp.completeTheRitual, pdp.botanicalPairing, quiz.title). They were dead
     entries -- none of those English strings existed on the site -- so they are
     now keyed to the strings the pages really show. Pinned by the real string,
     not by key name, so renaming a key cannot quietly retire the check. */
    var mustDiffer = [
      "Complete the Ritual",
      "Pair this item with complementary botanicals crafted to work together.",
      "Find Your Custom Self-Care Match"
    ];
    mustDiffer.forEach(function (englishText) {
      var key = null;
      Object.keys(locales.en.phrases).forEach(function (k) {
        if (locales.en.phrases[k] === englishText) key = k;
      });
      if (!key) {
        fail("dictionary", "no key holds the English string " + JSON.stringify(englishText));
        return;
      }
      var same = LANGS.slice(1).filter(function (lang) {
        return locales[lang].phrases[key] === englishText;
      });
      if (same.length === 0) {
        ok("'" + key + "' is translated in all five non-English locales");
      } else {
        fail("'" + key + "'", "still identical to English in: " + same.join(", "));
      }
    });

    /* Interactive storefront controls localization parity gate:
     Every tracked FAQ, cart, wishlist, and review key must exist in both en.json
     and es.json, differ from English in es.json, and remain wired in its target
     interactive module. */
    var INTERACTIVE_PARITY_SPECS = [
      {
        surface: "FAQ filter toolbar (build-site-data.js)",
        file: "scripts/build-site-data.js",
        keys: [
          "faq.searchLabel",
          "faq.searchPlaceholder",
          "faq.filterByTopic",
          "faq.catShippingMarkets",
          "faq.catReturnsOrders",
          "faq.catPaymentsGiftCards",
          "faq.catProductsIngredients",
          "faq.noMatch",
          "faq.showAll",
          "tpl.faqShowing",
          "tpl.faqShowingOne"
        ]
      },
      {
        surface: "FAQ filter runtime (faq-filter.js)",
        file: "assets/js/faq-filter.js",
        keys: ["tpl.faqShowing", "tpl.faqShowingOne"]
      },
      {
        surface: "Ingredient glossary filter runtime (ingredients-filter.js)",
        file: "assets/js/ingredients-filter.js",
        keys: ["tpl.ingredientsShowing", "tpl.ingredientsShowingOne"]
      },
      {
        surface: "Cart drawer milestones & options (cart-drawer.js)",
        file: "assets/js/cart-drawer.js",
        keys: [
          "cart.freeTrackedShipping",
          "cart.freePocketSalve",
          "cart.milestoneFreeShipping",
          "cart.milestoneFreePocketSalve",
          "tpl.cartMilestoneFreeItem",
          "cart.optionsTitle",
          "cart.optionsSub",
          "cart.optGiftCard",
          "tpl.cartOptGiftCards",
          "cart.optPromo",
          "cart.optGift",
          "cart.optPickup"
        ]
      },
      {
        surface: "Wishlist drawer (wishlist-drawer.js)",
        file: "assets/js/wishlist-drawer.js",
        keys: [
          "wish.title",
          "wish.close",
          "wish.viewCartCheckout",
          "wish.share",
          "wish.linkCopied",
          "wish.copyPrompt",
          "wish.storageNote"
        ]
      },
      {
        surface: "Review photo validation and tray (review-form.js)",
        file: "assets/js/review-form.js",
        keys: [
          "tpl.reviewPhotoMaxCount",
          "reviews.photoInvalidType",
          "reviews.photoEmpty",
          "reviews.photoTooLarge",
          "reviews.photoTotalTooLarge",
          "reviews.addPhoto",
          "tpl.reviewPhotoCount",
          "tpl.reviewPhotoFallbackName",
          "tpl.reviewPhotoRemoveAria"
        ]
      },
      {
        surface: "Reviews page form (reviews.html)",
        file: "reviews.html",
        keys: [
          "reviews.opt5Stars",
          "reviews.opt4Stars",
          "reviews.opt3Stars",
          "reviews.opt2Stars",
          "reviews.opt1Star",
          "reviews.photosLabel",
          "reviews.photosOptional",
          "reviews.photosHint"
        ]
      },
      {
        surface: "Product review form generator (build-site-data.js)",
        file: "scripts/build-site-data.js",
        keys: [
          "reviews.selectRating",
          "reviews.star5",
          "reviews.star4",
          "reviews.star3",
          "reviews.star2",
          "reviews.star1",
          "reviews.photosLabel",
          "reviews.photosOptional",
          "reviews.photosHint",
          "reviews.postedOnEtsy",
          "tpl.reviewsStarAria",
          "tpl.reviewsStarAriaOne"
        ]
      },
      {
        surface: "Reviews engine (reviews-engine.js)",
        file: "assets/js/reviews-engine.js",
        keys: [
          "reviews.aCustomer",
          "reviews.customerPhotos",
          "reviews.postedOnEtsy",
          "reviews.withPhotos",
          "tpl.reviewPhotoAlt",
          "tpl.reviewPhotoAltMulti",
          "tpl.reviewPhotoAltProd",
          "tpl.reviewPhotoAltProdMulti",
          "tpl.reviewViewPhoto",
          "tpl.reviewViewPhotoMulti",
          "tpl.reviewDistStar",
          "tpl.reviewDistStarOne",
          "tpl.reviewDistLabel",
          "tpl.reviewDistLabelOne",
          "tpl.reviewsStarAria",
          "tpl.reviewsStarAriaOne",
          "tpl.reviewsShowing",
          "tpl.reviewsShowingOne",
          "tpl.reviewsFilterQuery",
          "tpl.reviewsFilterProduct",
          "tpl.reviewsFilterRating"
        ]
      },
      {
        surface: "Promo banner and staged promo detail (promo-banner.js)",
        file: "assets/js/promo-banner.js",
        keys: [
          "promo.bannerApplied",
          "promo.bannerDismiss",
          "promo.bannerSaved",
          "promo.stagedEligible",
          "tpl.promoBannerAddMore",
          "tpl.promoBannerAppliedOff",
          "tpl.promoBannerNeedsMin",
          "tpl.promoBannerSavedMin",
          "tpl.promoStagedAddMore",
          "tpl.promoMinimum"
        ]
      },
      {
        surface: "Product comparison tray and modal (product-compare.js)",
        file: "assets/js/product-compare.js",
        keys: [
          "compare.compare",
          "compare.comparing",
          "compare.full",
          "tpl.cmpBtn",
          "tpl.cmpBtnOn",
          "tpl.cmpCnt",
          "tpl.cmpPick",
          "tpl.cmpRev1",
          "tpl.cmpRevN",
          "tpl.cmpRm",
          "tpl.cmpSold",
          "tpl.cmpVar"
        ]
      },
      {
        surface: "Custom box builder (shop-tools.js)",
        file: "assets/js/shop-tools.js",
        keys: [
          "tpl.boxCnt",
          "tpl.boxEmpty",
          "tpl.boxInc",
          "tpl.boxMiss",
          "tpl.boxMore",
          "tpl.boxSave",
          "tpl.boxSlot",
          "tpl.boxSub"
        ]
      },
      {
        surface: "PDP bundles and custom-box callout (build-site-data.js)",
        file: "scripts/build-site-data.js",
        keys: [
          "pdp.bundleAndSave",
          "pdp.customBoxTitle",
          "pdp.startCustomBox",
          "pdp.viewInGiftSets",
          "tpl.bundleSavePct",
          "tpl.pdpBundlesSubBoth",
          "tpl.pdpBundlesSubBox",
          "tpl.pdpBundlesSubSets",
          "tpl.pdpCustomBoxDesc",
          "tpl.pdpJumpBox",
          "tpl.pdpJumpMany",
          "tpl.pdpJumpManyOrBox",
          "tpl.pdpJumpOne",
          "tpl.pdpJumpOneOrBox",
          "tpl.pdpJumpUpToMany",
          "tpl.pdpJumpUpToManyOrBox",
          "tpl.pdpJumpUpToOne",
          "tpl.pdpJumpUpToOneOrBox",
          "tpl.pdpSaveOn"
        ]
      },
      {
        surface: "Bundle missing-option alert (bundle-card-utils.js)",
        file: "assets/js/bundle-card-utils.js",
        keys: ["tpl.bundleMissingOption"]
      }
    ];

    var parityCheckedKeys = 0;
    var parityFailures = [];
    INTERACTIVE_PARITY_SPECS.forEach(function (spec) {
      var srcPath = path.join(ROOT, spec.file);
      var srcText = "";
      try {
        srcText = fs.readFileSync(srcPath, "utf8");
      } catch (err) {
        parityFailures.push(spec.surface + ": unreadable " + spec.file + " (" + err.message + ")");
        return;
      }
      spec.keys.forEach(function (key) {
        parityCheckedKeys++;
        var enVal = locales.en.phrases[key];
        var esVal = locales.es.phrases[key];
        if (typeof enVal !== "string" || !enVal.trim()) {
          parityFailures.push(spec.surface + ": '" + key + "' missing in en.json");
        }
        if (typeof esVal !== "string" || !esVal.trim()) {
          parityFailures.push(spec.surface + ": '" + key + "' missing in es.json");
        } else if (esVal === enVal) {
          parityFailures.push(spec.surface + ": '" + key + "' in es.json is identical to English");
        }
        if (srcText.indexOf(key) === -1) {
          parityFailures.push(spec.surface + ": '" + key + "' is no longer wired in " + spec.file);
        }
      });
    });

    if (parityCheckedKeys > 0 && parityFailures.length === 0) {
      ok(
        "interactive storefront localization parity: all " +
          parityCheckedKeys +
          " tracked FAQ/cart/wishlist/review key check(s) exist in es.json, differ from English, and are wired"
      );
    } else {
      fail(
        "interactive storefront localization parity",
        parityFailures.length
          ? parityFailures.join("; ")
          : "no interactive parity keys were checked"
      );
    }

    /* The two legal pages carry a visible notice stating that the English text
     governs if any interpretation conflict occurs. Asserted on the built HTML
     rather than on a template, because it is the shipped page a shopper reads. */
    var LEGAL_PAGES = ["terms.html", "privacy.html"];
    var governsText =
      "Heads up: we keep this page in English on purpose. If your browser or our " +
      "language picker shows it another way, the English text is the one that counts.";
    var governsKey = null;
    Object.keys(locales.en.phrases).forEach(function (k) {
      if (locales.en.phrases[k] === governsText) governsKey = k;
    });
    if (governsKey) {
      ok("the governing-language line is a dictionary entry ('" + governsKey + "')");
      /* It may be translated -- but the translation has to still SAY that the
       English governs, so every locale must name English. Checking for the
       endonym is the cheap version of that and catches the failure that
       matters: a locale that quietly drops the clause or inverts it. */
      var englishWord = {
        es: ["inglés"],
        de: ["Englisch", "englische"],
        fr: ["anglais"],
        ja: ["英語"],
        zh: ["英文", "英语"],
        vi: ["tiếng Anh", "Tiếng Anh"],
        ko: ["영어"],
        pt: ["inglês"]
      };
      LANGS.slice(1).forEach(function (lang) {
        var value = locales[lang].phrases[governsKey] || "";
        /* A locale with no endonym listed is a gap in THIS table, not a pass:
         say so instead of throwing, and instead of skipping quietly. */
        if (!englishWord[lang]) {
          fail(
            "governing-language line",
            "no endonym for '" + lang + "' in qa-check's englishWord table"
          );
          return;
        }
        var hit = englishWord[lang].some(function (w) {
          return value.indexOf(w) !== -1;
        });
        if (hit) {
          ok("the governing-language line still names English in " + lang);
        } else {
          fail(
            "governing-language line [" + lang + "]",
            "does not mention English, so it no longer says the English text governs: " +
              JSON.stringify(value)
          );
        }
      });
    } else {
      fail("dictionary", "no key holds the governing-language line");
    }
    LEGAL_PAGES.forEach(function (page) {
      var p = path.join(ROOT, page);
      if (!fs.existsSync(p)) {
        fail(page, "file not found");
        return;
      }
      var html = fs.readFileSync(p, "utf8");
      if (html.indexOf("legal-lang-note") !== -1 && html.indexOf(governsText) !== -1) {
        ok(page + " states that the English version governs");
      } else {
        fail(page, "missing the 'English version governs' line");
      }
    });

    /* Every inline HTML concatenation of i18nVarsAttr(...) must wrap its output
     inside data-i18n-vars="...". i18nVarsAttr() returns only an HTML-escaped
     JSON string (not the attribute name or quotes), so appending it directly
     after data-i18n-tpl="..." emits a malformed attribute like
     {&quot;count&quot;:23}="" and silently breaks template variable substitution
     in assets/js/translator.js. Intermediate assignments (e.g.
     `var ratingVars = i18nVarsAttr(...)`), function declarations, comments, and
     property/mock definitions are allowed. */
    (function () {
      function collectJsFiles(dir, out) {
        if (!fs.existsSync(dir)) return;
        fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
          var full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === "node_modules") return;
            collectJsFiles(full, out);
          } else if (entry.isFile() && /\.js$/.test(entry.name)) {
            out.push(full);
          }
        });
      }

      function findMatchingParen(src, openIdx) {
        var depth = 0;
        var inStr = null;
        for (var i = openIdx; i < src.length; i++) {
          var ch = src[i];
          if (inStr) {
            if (ch === "\\") {
              i++;
            } else if (ch === inStr) {
              inStr = null;
            }
            continue;
          }
          if (ch === "'" || ch === '"' || ch === "`") {
            inStr = ch;
          } else if (ch === "(") {
            depth++;
          } else if (ch === ")") {
            depth--;
            if (depth === 0) return i;
          }
        }
        return -1;
      }

      var jsFiles = [];
      collectJsFiles(path.join(ROOT, "assets/js"), jsFiles);
      collectJsFiles(path.join(ROOT, "scripts"), jsFiles);

      var checkedCalls = 0;
      var unwrapped = [];

      jsFiles.forEach(function (filePath) {
        var relPath = path.relative(ROOT, filePath).replace(/\\/g, "/");
        if (relPath === "scripts/qa-check.js") return;
        var raw = fs.readFileSync(filePath, "utf8");
        if (raw.indexOf("i18nVarsAttr") === -1) return;
        var cleaned = docParity.stripJsComments(raw);
        var callRe = /\bi18nVarsAttr\s*\(/g;
        var m;
        while ((m = callRe.exec(cleaned)) !== null) {
          var idx = m.index;
          var before = cleaned.slice(0, idx);
          // Skip function declarations: `function i18nVarsAttr(...)`
          if (/\bfunction\s+$/.test(before)) continue;
          // Only check inline HTML concatenations (`+ i18nVarsAttr(` or `${i18nVarsAttr(`).
          // Intermediate variable assignments like `var ratingVars = i18nVarsAttr(...)`
          // are preceded by `=`, not `+` or `${`.
          var trimmedBefore = before.replace(/\s+$/, "");
          var isPlusConcat = /\+$/.test(trimmedBefore);
          var isTemplateExpr = /\$\{$/.test(trimmedBefore);
          if (!isPlusConcat && !isTemplateExpr) continue;

          checkedCalls++;
          var openParen = cleaned.indexOf("(", idx);
          var closeParen = findMatchingParen(cleaned, openParen);
          var lineNum = cleaned.slice(0, idx).split("\n").length;

          if (closeParen === -1) {
            unwrapped.push(relPath + ":" + lineNum + " (unclosed call)");
            continue;
          }

          var hasOpenAttr = false;
          var hasCloseQuote = false;
          if (isPlusConcat) {
            var beforePlus = trimmedBefore.slice(0, -1).replace(/\s+$/, "");
            hasOpenAttr =
              /data-i18n-vars=\\""$/.test(beforePlus) || /data-i18n-vars="['`]$/.test(beforePlus);
            var afterCall = cleaned.slice(closeParen + 1).replace(/^\s+/, "");
            hasCloseQuote =
              /^\+\s*'"/.test(afterCall) ||
              /^\+\s*"\\"/.test(afterCall) ||
              /^\+\s*`"/.test(afterCall);
          } else if (isTemplateExpr) {
            var beforeInterp = trimmedBefore.slice(0, -2);
            hasOpenAttr = /data-i18n-vars="$/.test(beforeInterp);
            var afterInterp = cleaned.slice(closeParen + 1).replace(/^\s+/, "");
            hasCloseQuote = /^\}"/.test(afterInterp);
          }

          if (!hasOpenAttr || !hasCloseQuote) {
            unwrapped.push(relPath + ":" + lineNum);
          }
        }
      });

      if (checkedCalls > 0 && unwrapped.length === 0) {
        ok(
          "i18nVarsAttr() inline HTML calls (" +
            checkedCalls +
            ') are all wrapped in data-i18n-vars="..."'
        );
      } else {
        fail(
          'i18nVarsAttr() must be wrapped in data-i18n-vars="..."',
          unwrapped.length
            ? "missing wrapper at: " + unwrapped.join(", ")
            : "no inline i18nVarsAttr() calls found"
        );
      }
    })();
  })();

  /* ---------- The closed cart drawer paints nothing ---------- */
  /* The drawer keeps `display: flex` so the data-open fallback can slide it in
   without the Popover API, which means the UA's
   `[popover]:not(:popover-open) { display: none }` never applies and the closed
   panel stays laid out just past the right edge. While it also carried the
   open state's box-shadow, that `-8px` blur pointed back at the page: a dark
   band ~44px wide down the right edge of all 40 pages, at every width
   (measured 2026-09-10: luminance 232 falling to 160 at the last column). The
   same `display` left a `role="dialog"` visible to the a11y tree on every
   page. Both are properties of the CLOSED rule, so both are pinned here. */
  section("Cart drawer: the closed state is invisible and silent");
  (function () {
    try {
      var cartCss = fs.readFileSync(path.join(ROOT, "assets/css/cart.css"), "utf8");
      /* Comments first -- the closed-state note quotes a CSS rule, braces and
       all, and a naive brace count would end the block inside it. */
      var bare = cartCss.replace(/\/\*[\s\S]*?\*\//g, "");
      var start = bare.indexOf(".yl-cart-drawer {");
      if (start === -1) {
        fail("cart.css", "no .yl-cart-drawer base rule");
        return;
      }
      var open = bare.indexOf("{", start);
      var depth = 0;
      var end = -1;
      for (var i = open; i < bare.length; i++) {
        if (bare[i] === "{") depth++;
        else if (bare[i] === "}") {
          depth--;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      var base = end === -1 ? "" : bare.slice(open, end);

      if (base.indexOf("box-shadow") === -1) {
        ok("the closed .yl-cart-drawer sets no box-shadow");
      } else {
        fail(
          "assets/css/cart.css",
          "the closed .yl-cart-drawer sets a box-shadow again -- it bleeds onto every page"
        );
      }
      if (/visibility:\s*hidden/.test(base)) {
        ok("the closed .yl-cart-drawer is visibility:hidden (out of the a11y tree)");
      } else {
        fail(
          "assets/css/cart.css",
          "the closed .yl-cart-drawer is not visibility:hidden -- an empty role=dialog on every page"
        );
      }

      /* ...and the open states put both back, on the popover path and the
       data-open fallback alike. */
      [".yl-cart-drawer:popover-open", '.yl-cart-drawer[data-open="true"]'].forEach(function (sel) {
        var at = bare.indexOf(sel + " {");
        var rule = at === -1 ? "" : bare.slice(at, bare.indexOf("}", at));
        if (rule.indexOf("box-shadow") !== -1 && /visibility:\s*visible/.test(rule)) {
          ok(sel + " restores the shadow and visibility");
        } else {
          fail("assets/css/cart.css", sel + " must set box-shadow and visibility: visible");
        }
      });
    } catch (e) {
      fail("cart drawer closed-state check", e.message);
    }
  })();

  section("Form hygiene: all interactive form controls carry name attributes");
  (function () {
    try {
      var htmlDistDir = path.join(ROOT, "dist");
      function walkHtml(dir, list) {
        fs.readdirSync(dir, { withFileTypes: true }).forEach(function (ent) {
          var full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            if (ent.name !== "node_modules" && full !== htmlDistDir && ent.name !== ".git")
              walkHtml(full, list);
          } else if (ent.name.endsWith(".html")) {
            list.push(full);
          }
        });
        return list;
      }
      /* The attributes of one tag, parsed rather than pattern-matched: the old
       test `/\bname\s*=/` was satisfied by `data-item-name="q"` (the \b sits
       between "-" and "n"), so a control with no name at all passed whenever
       it carried any *-name attribute (red team, 2026-10-09). Quoted values
       are consumed whole, so `placeholder="your name = ..."` cannot count
       either. */
      function tagAttributes(tag) {
        var attrs = {};
        var body = tag.replace(/^<[a-zA-Z][\w-]*/, "").replace(/\/?>$/, "");
        var re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
        var m;
        while ((m = re.exec(body))) {
          var v = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
          attrs[m[1].toLowerCase()] = v === undefined ? "" : v;
        }
        return attrs;
      }
      function hasName(tag) {
        var attrs = tagAttributes(tag);
        return Object.hasOwn(attrs, "name") && attrs.name.trim() !== "";
      }
      /* The rule's own subject, checked before it is trusted with the site. */
      if (
        hasName('<input type="search" data-item-name="q">') ||
        hasName('<input placeholder="your name = here">') ||
        !hasName('<input type="text" name="q">') ||
        !hasName("<select name='topic' id=x>") ||
        !hasName("<textarea name=message></textarea>")
      ) {
        fail("form hygiene self-test", "the name-attribute parser misreads its fixtures");
      }
      var htmlFiles = walkHtml(ROOT, []);
      var missingNameCount = 0;
      var examined = 0;
      htmlFiles.forEach(function (f) {
        var rel = path.relative(ROOT, f);
        var content = fs.readFileSync(f, "utf8");
        var tags = content.match(/<(input|select|textarea)\b[^>]*>/gi) || [];
        tags.forEach(function (tag) {
          examined++;
          if (!hasName(tag)) {
            fail(rel, "form control missing name attribute: " + tag.slice(0, 80));
            missingNameCount++;
          }
        });
      });
      if (!htmlFiles.length || examined === 0) {
        fail(
          "form hygiene check",
          "examined " +
            examined +
            " form controls in " +
            htmlFiles.length +
            " pages -- nothing to check"
        );
      } else if (missingNameCount === 0) {
        ok(
          "all " +
            examined +
            " interactive form controls across " +
            htmlFiles.length +
            " HTML pages carry name attributes"
        );
      }
    } catch (e) {
      fail("form hygiene check", e.message);
    }
  })();

  /* ---------- Every review[] in JSON-LD carries an aggregateRating ----------
   Google's rule, quoted from the Rich Results Test: "Multiple reviews without
   aggregateRating object". It is a critical issue and it drops the whole
   Product from review snippets. The 2026-10-25 builds (aef8341, 2a67a85)
   shipped it for the sugar scrub and the whipped body butter on shop.html:
   both were coming soon, so the generator kept their earlier-batch review[]
   and withheld the aggregateRating. Every other rating check here compared
   counts against products.json and site-reviews.json, and they agreed with
   the generator, so the board stayed green. This one asks Google's question
   directly, of every node in every shipped page, whatever emitted it. */
  section("JSON-LD: every node with review[] also carries aggregateRating");
  (function () {
    var ldPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var blockCount = 0;
    var reviewedNodes = 0;
    var missing = [];

    function visit(node, where) {
      if (Array.isArray(node)) {
        node.forEach(function (child) {
          visit(child, where);
        });
        return;
      }
      if (!node || typeof node !== "object") return;
      if (node.review !== undefined) {
        reviewedNodes++;
        var reviewCount = Array.isArray(node.review) ? node.review.length : 1;
        var ar = node.aggregateRating;
        if (!ar || ar["@type"] !== "AggregateRating") {
          missing.push(
            where +
              ": " +
              (node["@type"] || "?") +
              " '" +
              (node.name || "?") +
              "' has " +
              reviewCount +
              " review(s) and no aggregateRating"
          );
        }
      }
      Object.keys(node).forEach(function (k) {
        if (k !== "review") visit(node[k], where);
      });
    }

    ldPages.forEach(function (rel) {
      extractJsonLdBlocksCached(path.join(ROOT, rel)).forEach(function (blk) {
        blockCount++;
        try {
          visit(JSON.parse(blk.text), rel);
        } catch (e) {
          fail(rel + ": JSON-LD block does not parse", e.message);
        }
      });
    });

    // An absent subject is a failure, not an exemption: if the scan found no
    // pages, no blocks, or no reviewed nodes while products do carry their own
    // reviews, it examined nothing and must not report green.
    var productsWithOwnReviews = PRODUCTS.filter(function (p) {
      return SITE_REVIEWS.some(function (r) {
        return r && r.productId === p.id;
      });
    }).length;
    if (!ldPages.length || !blockCount) {
      fail(
        "JSON-LD review scan",
        ldPages.length + " pages, " + blockCount + " JSON-LD blocks -- nothing to check"
      );
    } else if (productsWithOwnReviews && !reviewedNodes) {
      fail(
        "JSON-LD review scan",
        productsWithOwnReviews +
          " products have their own reviews but no JSON-LD node carries review[]"
      );
    } else if (missing.length) {
      missing.forEach(function (msg) {
        fail("review[] without aggregateRating", msg);
      });
    } else {
      ok(
        "all " +
          reviewedNodes +
          " JSON-LD nodes with review[] carry aggregateRating (" +
          blockCount +
          " blocks across " +
          ldPages.length +
          " pages)"
      );
    }
  })();

  /* ---------- Every Product node in JSON-LD meets Google Rich Results rules ----------
   Google Search Central requires every @type: "Product" node to include a
   non-empty name and at least one of offers, review, or aggregateRating.
   Bare Product stubs on non-product pages (such as reviews.html or journal
   articles) trigger critical structured data errors. */
  section("JSON-LD: every Product node carries name and offers, review, or aggregateRating");
  (function () {
    var ldPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var blockCount = 0;
    var productNodes = 0;
    var invalid = [];

    function hasNonEmptyField(val) {
      if (!val) return false;
      if (Array.isArray(val)) return val.length > 0;
      return typeof val === "object" && Object.keys(val).length > 0;
    }

    function visit(node, where) {
      if (Array.isArray(node)) {
        node.forEach(function (child) {
          visit(child, where);
        });
        return;
      }
      if (!node || typeof node !== "object") return;
      var type = node["@type"];
      var isProduct = type === "Product" || (Array.isArray(type) && type.indexOf("Product") !== -1);
      if (isProduct) {
        productNodes++;
        var hasName = typeof node.name === "string" && node.name.trim().length > 0;
        var hasRequired =
          hasNonEmptyField(node.offers) ||
          hasNonEmptyField(node.review) ||
          hasNonEmptyField(node.aggregateRating);
        if (!hasName || !hasRequired) {
          var reasons = [];
          if (!hasName) reasons.push("missing non-empty name");
          if (!hasRequired) reasons.push("missing offers, review, or aggregateRating");
          invalid.push(
            where +
              ": Product '" +
              (node.name || node.url || "?") +
              "' (" +
              reasons.join("; ") +
              ")"
          );
        }
      }
      Object.keys(node).forEach(function (k) {
        visit(node[k], where);
      });
    }

    ldPages.forEach(function (rel) {
      extractJsonLdBlocksCached(path.join(ROOT, rel)).forEach(function (blk) {
        blockCount++;
        try {
          visit(JSON.parse(blk.text), rel);
        } catch (e) {
          fail(rel + ": JSON-LD block does not parse", e.message);
        }
      });
    });

    if (!ldPages.length || !blockCount) {
      fail(
        "JSON-LD Product scan",
        ldPages.length + " pages, " + blockCount + " JSON-LD blocks -- nothing to check"
      );
    } else if (PRODUCTS.length && !productNodes) {
      fail(
        "JSON-LD Product scan",
        PRODUCTS.length + " products exist but no @type: Product JSON-LD nodes were found"
      );
    } else if (invalid.length) {
      invalid.forEach(function (msg) {
        fail("invalid Product JSON-LD", msg);
      });
    } else {
      ok(
        "all " +
          productNodes +
          " Product JSON-LD nodes carry name and offers/review/aggregateRating (" +
          blockCount +
          " blocks across " +
          ldPages.length +
          " pages)"
      );
    }
  })();

  /* ---------- Secondary page breadcrumb landmarks ---------- */
  section("Secondary Page Breadcrumb Landmarks");
  (function () {
    var secondaryPages = [
      "about.html",
      "contact.html",
      "events.html",
      "faq.html",
      "ingredients.html",
      "journal.html",
      "policies.html",
      "privacy.html",
      "reviews.html",
      "safety.html",
      "shop.html",
      "terms.html",
      "wholesale.html"
    ];
    secondaryPages.forEach(function (file) {
      var html = fs.readFileSync(path.join(ROOT, file), "utf8");
      var navMatch = html.match(
        /<nav\s+class="breadcrumb-nav"\s+aria-label="Breadcrumb">([\s\S]*?)<\/nav>/
      );
      if (!navMatch) {
        fail(
          file + ": Breadcrumb landmark",
          'Missing <nav class="breadcrumb-nav" aria-label="Breadcrumb">'
        );
        return;
      }
      var inner = navMatch[1];
      var pMatch = inner.match(/<p class="breadcrumb">([\s\S]*?)<\/p>/);
      if (!pMatch) {
        fail(
          file + ": Breadcrumb paragraph",
          'Missing <p class="breadcrumb"> inside nav.breadcrumb-nav'
        );
        return;
      }
      var crumbHtml = pMatch[1];
      var hasHome = crumbHtml.indexOf('<a href="/">Home</a>') !== -1;
      var hasCurrent = /<span\b[^>]*\baria-current="page"[^>]*>[^<]+<\/span>/.test(crumbHtml);
      if (hasHome && hasCurrent) {
        ok(
          file +
            ': nav.breadcrumb-nav[aria-label="Breadcrumb"] with Home link and aria-current="page"'
        );
      } else {
        fail(
          file + ": Breadcrumb landmark contents",
          'Expected Home link and <span aria-current="page">, got: ' + crumbHtml.trim()
        );
      }
    });
  })();

  /* ---------- Canonical homepage links: no storefront <a href> targets index.html ---------- */
  section("Canonical homepage links (no storefront <a href> targets index.html)");
  (function () {
    var htmlTargets = PAGES.concat(generatedPages("products"), generatedPages("journal"), [
      "assets/data/footer.html"
    ]);
    if (htmlTargets.length < 30) {
      fail(
        "homepage canonical link check has almost nothing to scan",
        "expected 30+ storefront HTML files, got " + htmlTargets.length
      );
      return;
    }
    var indexHrefRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    var offending = [];
    htmlTargets.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      var text = fs.readFileSync(full, "utf8");
      var m;
      indexHrefRe.lastIndex = 0;
      while ((m = indexHrefRe.exec(text))) {
        var href = (m[1] != null ? m[1] : m[2] || "").trim();
        var pathPart = href.split(/[?#]/)[0];
        if (/^(?:\/|\.\.?\/)*index\.html$/i.test(pathPart)) {
          offending.push(rel + " (" + href + ")");
        }
      }
    });
    if (offending.length === 0) {
      ok("all " + htmlTargets.length + " storefront HTML files link to / instead of index.html");
    } else {
      fail(
        "storefront HTML contains <a href> targeting index.html",
        offending.slice(0, 15).join(", ") +
          (offending.length > 15 ? " (+" + (offending.length - 15) + " more)" : "")
      );
    }
  })();

  section("Scoped events-data.js loading (eager on 5 initial-render pages only)");
  (function () {
    var expected = ["events.html", "index.html", "orders.html", "shop.html", "thank-you.html"];
    var allStorefrontPages = PAGES.concat(generatedPages("products"), generatedPages("journal"));
    var eventsScriptRe = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*events-data\.js[^"']*["'][^>]*>/i;
    var actual = [];
    allStorefrontPages.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      if (eventsScriptRe.test(readTextCached(full))) actual.push(rel);
    });
    actual.sort();
    var extra = actual.filter(function (p) {
      return expected.indexOf(p) === -1;
    });
    var missing = expected.filter(function (p) {
      return actual.indexOf(p) === -1;
    });
    if (extra.length === 0 && missing.length === 0) {
      ok(
        "only the 5 initial-render pages eagerly include events-data.js (" +
          expected.join(", ") +
          "; scanned " +
          allStorefrontPages.length +
          " pages)"
      );
    } else {
      fail(
        "eager events-data.js script tags drifted from the 5 initial-render pages",
        (extra.length ? "unexpected: " + extra.join(", ") : "") +
          (extra.length && missing.length ? "; " : "") +
          (missing.length ? "missing: " + missing.join(", ") : "")
      );
    }
  })();

  section("Footer Journal link matches site.enableJournal");
  (function () {
    var contentPath = path.join(ROOT, "assets/data/content.json");
    var footerPath = path.join(ROOT, "assets/data/footer.html");
    var contentJson = JSON.parse(fs.readFileSync(contentPath, "utf8"));
    var journalOn = !!(contentJson.site && contentJson.site.enableJournal);
    var footerTpl = fs.readFileSync(footerPath, "utf8");
    if (
      footerTpl.indexOf("<!--YL:footer.journal-->") !== -1 &&
      footerTpl.indexOf("<!--/YL:footer.journal-->") !== -1
    ) {
      ok("assets/data/footer.html carries <!--YL:footer.journal--> markers");
    } else {
      fail("assets/data/footer.html missing <!--YL:footer.journal--> markers");
    }
    var targets = PAGES.filter(function (p) {
      return p !== "journal.html";
    }).concat(generatedPages("products"));
    var journalHrefRe = /<a\b[^>]*\bhref\s*=\s*["']\/?journal\.html(?:[?#][^"']*)?["']/i;
    var footerRe = /<footer\b[^>]*class=["'][^"']*site-footer[^"']*["'][^>]*>([\s\S]*?)<\/footer>/i;
    var bad = [];
    targets.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      var html = readTextCached(full);
      if (!journalOn) {
        if (journalHrefRe.test(html)) bad.push(rel);
      } else {
        var fm = footerRe.exec(html);
        if (!fm || !journalHrefRe.test(fm[1])) bad.push(rel);
      }
    });
    if (bad.length === 0) {
      ok(
        journalOn
          ? "all " + targets.length + " storefront pages include the footer Journal link"
          : "no shipped storefront page (" +
              targets.length +
              " scanned) links to disabled /journal.html"
      );
    } else {
      fail(
        journalOn
          ? "storefront pages missing footer Journal link while site.enableJournal=true"
          : "shipped storefront pages link to /journal.html while site.enableJournal=false",
        bad.slice(0, 15).join(", ") + (bad.length > 15 ? " (+" + (bad.length - 15) + " more)" : "")
      );
    }
  })();

  section("Footer Wholesale link matches site.enableWholesale");
  (function () {
    var contentPath = path.join(ROOT, "assets/data/content.json");
    var footerPath = path.join(ROOT, "assets/data/footer.html");
    var contentJson = JSON.parse(fs.readFileSync(contentPath, "utf8"));
    var wholesaleOn = !(contentJson.site && contentJson.site.enableWholesale === false);
    var footerTpl = fs.readFileSync(footerPath, "utf8");
    if (
      footerTpl.indexOf("<!--YL:footer.wholesale-->") !== -1 &&
      footerTpl.indexOf("<!--/YL:footer.wholesale-->") !== -1
    ) {
      ok("assets/data/footer.html carries <!--YL:footer.wholesale--> markers");
    } else {
      fail("assets/data/footer.html missing <!--YL:footer.wholesale--> markers");
    }
    var targets = PAGES.filter(function (p) {
      return p !== "wholesale.html";
    }).concat(generatedPages("products"));
    var wholesaleHrefRe = /<a\b[^>]*\bhref\s*=\s*["']\/?wholesale\.html(?:[?#][^"']*)?["']/i;
    var footerRe = /<footer\b[^>]*class=["'][^"']*site-footer[^"']*["'][^>]*>([\s\S]*?)<\/footer>/i;
    var bad = [];
    targets.forEach(function (rel) {
      var full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) return;
      var html = readTextCached(full);
      if (!wholesaleOn) {
        if (wholesaleHrefRe.test(html)) bad.push(rel);
      } else {
        var fm = footerRe.exec(html);
        if (!fm || !wholesaleHrefRe.test(fm[1])) bad.push(rel);
      }
    });
    if (bad.length === 0) {
      ok(
        wholesaleOn
          ? "all " + targets.length + " storefront pages include the footer Wholesale link"
          : "no shipped storefront page (" +
              targets.length +
              " scanned) links to disabled /wholesale.html"
      );
    } else {
      fail(
        wholesaleOn
          ? "storefront pages missing footer Wholesale link while site.enableWholesale=true"
          : "shipped storefront pages link to /wholesale.html while site.enableWholesale=false",
        bad.slice(0, 15).join(", ") + (bad.length > 15 ? " (+" + (bad.length - 15) + " more)" : "")
      );
    }
  })();

  /* ---------- Summary ---------- */
  console.log("\n" + "=".repeat(50));
  console.log(passCount + " checks passed, " + failures.length + " failed.");
  if (failures.length) {
    console.log("\nFAILURES:");
    failures.forEach(function (f) {
      console.log("  - " + f);
    });
    process.exit(1);
  } else {
    console.log("All good.");
    process.exit(0);
  }
}

if (require.main === module) {
  if (HYGIENE_ONLY) {
    runHygieneOnly();
  } else {
    runFullQa().catch(function (err) {
      console.error("Fatal error in qa-check.js:", err);
      process.exit(1);
    });
  }
}

module.exports = {
  collectJsFiles: collectJsFiles,
  resolveSyntaxWorkerCount: resolveSyntaxWorkerCount,
  checkJsSyntaxFile: checkJsSyntaxFile,
  checkJsSyntaxPool: checkJsSyntaxPool,
  runHygieneOnly: runHygieneOnly,
  runFullQa: runFullQa
};

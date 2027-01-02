"use strict";

/**
 * @fileoverview Zero-dependency code-to-documentation contract parity checks.
 *
 * Shared by `scripts/doc-parity.test.js` (auto-discovered by `npm test`) and
 * `scripts/qa-check.js --hygiene-only` (executed by the CI `doc-hygiene` job
 * on every pull request with zero `npm ci`).
 *
 * GUARDRAILS:
 *   - Uses ONLY built-in Node modules (`fs`, `path`).
 *   - Never reads or asserts live CMS content in `assets/data/` (products,
 *     prices, stock counts, or owner-editable copy).
 *   - Every check asserts its extracted subject is non-empty before comparing
 *     so a refactored source file can never cause a vacuous pass.
 *   - Every failure names the source file, the missing or stale token, and the
 *     target documentation file.
 */

const fs = require("fs");
const path = require("path");

/**
 * Reads a UTF-8 file relative to `root`, reporting a failure if missing.
 *
 * @param {string} root
 * @param {string} relPath
 * @param {{ fail: Function }} reporters
 * @returns {string|null}
 */
function readRel(root, relPath, { fail }) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) {
    fail(`doc parity: ${relPath} exists`, `missing required file ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, "utf8");
}

/**
 * Extracts a balanced `{ ... }` or `[ ... ]` block starting at `openIndex`.
 * Handles single/double/template strings and `//` + `/*` comments.
 *
 * @param {string} src
 * @param {number} openIndex
 * @param {string} openChar
 * @param {string} closeChar
 * @returns {string|null}
 */
function extractBalancedBlock(src, openIndex, openChar, closeChar) {
  if (openIndex < 0 || src[openIndex] !== openChar) return null;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === "`") inTemplate = false;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      continue;
    }

    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return src.slice(openIndex, i + 1);
    }
  }
  return null;
}

/**
 * Strips `/* ... *\/` and `// ...` comments from JS source while preserving
 * string literals (so URLs like `https://...` inside quotes remain intact).
 *
 * @param {string} src
 * @returns {string}
 */
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "new",
  "of",
  "do",
  "else",
  "yield",
  "await"
]);

function stripJsComments(src) {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let inRegex = false;
  let inRegexClass = false;
  const templateBraceStack = [];
  let canStartRegex = true;
  let prevNonSpace = "";

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += "\n";
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        canStartRegex = false;
        prevNonSpace = "";
      }
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        canStartRegex = false;
        prevNonSpace = "";
      }
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
        continue;
      }
      if (ch === "$" && next === "{") {
        out += src[++i];
        inTemplate = false;
        templateBraceStack.push(0);
        canStartRegex = true;
        prevNonSpace = "{";
        continue;
      }
      if (ch === "`") {
        inTemplate = false;
        canStartRegex = false;
        prevNonSpace = "";
      }
      continue;
    }
    if (inRegex) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += src[++i];
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        // Regex literals cannot span raw newlines; fail-safe recovery.
        inRegex = false;
        inRegexClass = false;
        canStartRegex = true;
        prevNonSpace = "";
        continue;
      }
      if (ch === "[" && !inRegexClass) {
        inRegexClass = true;
        continue;
      }
      if (ch === "]" && inRegexClass) {
        inRegexClass = false;
        continue;
      }
      if (ch === "/" && !inRegexClass) {
        inRegex = false;
        canStartRegex = false;
        prevNonSpace = "";
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      inRegex = true;
      inRegexClass = false;
      out += ch;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      out += ch;
      continue;
    }

    if (ch === "{") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]++;
      }
      canStartRegex = true;
      prevNonSpace = "{";
      out += ch;
      continue;
    }
    if (ch === "}") {
      if (templateBraceStack.length > 0) {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop();
          inTemplate = true;
          out += ch;
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1]--;
      }
      canStartRegex = true;
      prevNonSpace = "}";
      out += ch;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      out += word;
      canStartRegex = prevNonSpace !== "." && REGEX_PRECEDING_KEYWORDS.has(word);
      prevNonSpace = "";
      i = j - 1;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[0-9a-zA-Z._]/.test(src[j])) j++;
      out += src.slice(i, j);
      canStartRegex = false;
      prevNonSpace = "";
      i = j - 1;
      continue;
    }

    if (/\s/.test(ch)) {
      out += ch;
      continue;
    }

    if (ch === ")" || ch === "]") {
      canStartRegex = false;
      prevNonSpace = ch;
      out += ch;
      continue;
    }

    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out += ch + next;
      prevNonSpace = ch;
      i++;
      continue;
    }

    canStartRegex = true;
    prevNonSpace = ch;
    out += ch;
  }
  return out;
}

/**
 * Extracts a Markdown section starting at `startHeadingRe` up to (but not
 * including) `endHeadingRe` (or EOF if `endHeadingRe` is omitted/not found).
 *
 * @param {string} md
 * @param {RegExp} startHeadingRe
 * @param {RegExp} [endHeadingRe]
 * @returns {string|null}
 */
function extractMarkdownSection(md, startHeadingRe, endHeadingRe) {
  const startMatch = startHeadingRe.exec(md);
  if (!startMatch) return null;
  const rest = md.slice(startMatch.index);
  if (!endHeadingRe) return rest;
  const afterHeader = rest.indexOf("\n");
  if (afterHeader === -1) return rest;
  const endMatch = endHeadingRe.exec(rest.slice(afterHeader + 1));
  if (!endMatch) return rest;
  return rest.slice(0, afterHeader + 1 + endMatch.index);
}

/**
 * Extracts top-level keys under a root YAML mapping key (e.g. `jobs:` or `on:`)
 * using indentation only (zero external YAML parser).
 *
 * @param {string} yaml
 * @param {string} rootKey
 * @returns {string[]}
 */
function extractYamlChildKeys(yaml, rootKey) {
  const lines = yaml.split(/\r?\n/);
  const keys = [];
  let inSection = false;
  let childIndent = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (!inSection) {
      const rootMatch = new RegExp("^" + rootKey + "\\s*:(?:\\s*(?:#.*)?)$").exec(raw);
      if (rootMatch) {
        inSection = true;
        childIndent = null;
      }
      continue;
    }

    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) break;

    if (childIndent === null) {
      childIndent = indent;
    }
    if (indent === childIndent) {
      const keyMatch = /^\s*([A-Za-z0-9_-]+)\s*:/.exec(raw);
      if (keyMatch) {
        keys.push(keyMatch[1]);
      }
    }
  }
  return keys;
}

/**
 * 1. Worker HTTP route parity: `workers/checkout.js` (`ROUTES` + `/checkout`) vs `workers/README.md`.
 */
function checkWorkerRouteParity(root, { ok, fail }) {
  const srcPath = "workers/checkout.js";
  const docPath = "workers/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const routesMatch = /\bconst\s+ROUTES\s*=\s*\{/.exec(src);
  if (!routesMatch) {
    fail("Worker route parity", `could not locate \`const ROUTES = { ... }\` in ${srcPath}`);
    return;
  }
  const block = extractBalancedBlock(src, routesMatch.index + routesMatch[0].length - 1, "{", "}");
  if (!block) {
    fail("Worker route parity", `could not parse balanced ROUTES object in ${srcPath}`);
    return;
  }

  const cleanBlock = stripJsComments(block);
  const liveRoutes = new Set();
  if (/["']\/checkout["']/.test(src)) {
    liveRoutes.add("/checkout");
  }
  const keyRe = /["'](\/[^"']+)["']\s*:/g;
  let m;
  while ((m = keyRe.exec(cleanBlock)) !== null) {
    liveRoutes.add(m[1]);
  }
  const cleanSrc = stripJsComments(src);
  const subActionRe = /\/\^\\\/orders\\\/subscriptions\\\/\(\[\^\/\]\+\)\\\/\(([^)]+)\)\$\//.exec(
    cleanSrc
  );
  if (!subActionRe) {
    fail(
      "Worker route parity",
      `could not extract parameterized /orders/subscriptions/:id/* route pattern from ${srcPath}`
    );
    return;
  }
  const subActions = subActionRe[1]
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  if (subActions.length === 0) {
    fail(
      "Worker route parity",
      `extracted 0 parameterized /orders/subscriptions/:id/* actions from ${srcPath}`
    );
    return;
  }
  for (const action of subActions) {
    liveRoutes.add(`/orders/subscriptions/:id/${action}`);
  }

  if (liveRoutes.size === 0) {
    fail("Worker route parity", `extracted 0 routes from ${srcPath}`);
    return;
  }

  // Extract documented routes from the main HTTP route table in workers/README.md
  const tableHeaderIdx = doc.indexOf("| Route");
  if (tableHeaderIdx === -1) {
    fail("Worker route parity", `could not locate HTTP route table in ${docPath}`);
    return;
  }
  const tableLines = doc.slice(tableHeaderIdx).split(/\r?\n/);
  const docRoutes = new Set();
  for (let i = 2; i < tableLines.length; i++) {
    const line = tableLines[i];
    if (!line.trim().startsWith("|")) break;
    const rowMatch = /^\|\s*`[^`]*?(\/api\/[^`\s?]+)/.exec(line);
    if (rowMatch) {
      docRoutes.add(rowMatch[1].replace(/^\/api/, ""));
    }
  }

  if (docRoutes.size === 0) {
    fail("Worker route parity", `extracted 0 documented routes from route table in ${docPath}`);
    return;
  }

  const missingInDoc = [...liveRoutes].filter((r) => !docRoutes.has(r)).sort();
  const staleInDoc = [...docRoutes].filter((r) => !liveRoutes.has(r)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      fail(
        `Worker route parity (${srcPath} -> ${docPath})`,
        `undocumented route(s) in ${docPath}: ${missingInDoc.map((r) => "/api" + r).join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `Worker route parity (${docPath} -> ${srcPath})`,
        `stale route(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.map((r) => "/api" + r).join(", ")}`
      );
    }
    return;
  }

  ok(
    `Worker HTTP route parity: all ${liveRoutes.size} routes match between ${srcPath} and ${docPath}`
  );
}

/**
 * 2. State module parity: every `.js` file in `workers/state/` vs `workers/state/README.md`.
 */
function checkStateModuleParity(root, { ok, fail }) {
  const stateDirRel = "workers/state";
  const docPath = "workers/state/README.md";
  const stateDir = path.join(root, stateDirRel);
  if (!fs.existsSync(stateDir)) {
    fail(`State module parity`, `missing directory ${stateDirRel}`);
    return;
  }
  const doc = readRel(root, docPath, { fail });
  if (doc === null) return;

  const liveModules = fs
    .readdirSync(stateDir)
    .filter((f) => f.endsWith(".js"))
    .sort();

  if (liveModules.length === 0) {
    fail("State module parity", `found 0 .js modules in ${stateDirRel}/`);
    return;
  }

  const invSection = extractMarkdownSection(doc, /^## Module inventory\b/m, /^---$/m);
  if (!invSection) {
    fail("State module parity", `could not locate \`## Module inventory\` section in ${docPath}`);
    return;
  }

  const docModules = new Set();
  const rowRe = /^\|\s*`([^`]+\.js)`\s*\|/gm;
  let m;
  while ((m = rowRe.exec(invSection)) !== null) {
    docModules.add(m[1]);
  }

  if (docModules.size === 0) {
    fail("State module parity", `extracted 0 modules from \`## Module inventory\` in ${docPath}`);
    return;
  }

  const liveSet = new Set(liveModules);
  const missingInDoc = liveModules.filter((f) => !docModules.has(f));
  const staleInDoc = [...docModules].filter((f) => !liveSet.has(f)).sort();

  const detailHeadings = new Set();
  const headingRe = /^##\s+`([^`]+\.js)`/gm;
  while ((m = headingRe.exec(doc)) !== null) {
    detailHeadings.add(m[1]);
  }
  const missingHeadings = liveModules.filter((f) => !detailHeadings.has(f));
  const staleHeadings = [...detailHeadings].filter((f) => !liveSet.has(f)).sort();

  if (missingInDoc.length || staleInDoc.length || missingHeadings.length || staleHeadings.length) {
    if (missingInDoc.length) {
      fail(
        `State module parity (${stateDirRel}/ -> ${docPath})`,
        `undocumented state module(s) in ${docPath}: ${missingInDoc.join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `State module parity (${docPath} -> ${stateDirRel}/)`,
        `stale state module(s) in ${docPath} not found in ${stateDirRel}/: ${staleInDoc.join(", ")}`
      );
    }
    if (missingHeadings.length) {
      fail(
        `State module parity (${stateDirRel}/ -> ${docPath})`,
        `missing "## \`<module>.js\`" detail heading(s) in ${docPath}: ${missingHeadings.join(", ")}`
      );
    }
    if (staleHeadings.length) {
      fail(
        `State module parity (${docPath} -> ${stateDirRel}/)`,
        `stale "## \`<module>.js\`" detail heading(s) in ${docPath} not found in ${stateDirRel}/: ${staleHeadings.join(", ")}`
      );
    }
    return;
  }

  ok(
    `State module parity: all ${liveModules.length} modules in ${stateDirRel}/ match inventory table and detail headings in ${docPath}`
  );
}

/**
 * 3. D1 schema parity: `SCHEMA_VERSION` in `workers/state/migrations.js` and
 *    `CREATE TABLE IF NOT EXISTS` tables in `workers/schema.sql` vs
 *    `workers/state/README.md`.
 */
function checkD1SchemaParity(root, { ok, fail }) {
  const migrationsPath = "workers/state/migrations.js";
  const schemaPath = "workers/schema.sql";
  const targetDocs = ["workers/state/README.md"];

  const migrationsSrc = readRel(root, migrationsPath, { fail });
  const schemaSrc = readRel(root, schemaPath, { fail });
  if (migrationsSrc === null || schemaSrc === null) return;

  const verMatch = /export\s+const\s+SCHEMA_VERSION\s*=\s*(\d+)\s*;/.exec(migrationsSrc);
  if (!verMatch) {
    fail("D1 schema parity", `could not locate \`SCHEMA_VERSION\` in ${migrationsPath}`);
    return;
  }
  const liveVersion = Number(verMatch[1]);

  const liveTables = [];
  const tableRe = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi;
  let m;
  while ((m = tableRe.exec(schemaSrc)) !== null) {
    liveTables.push(m[1]);
  }
  if (liveTables.length === 0) {
    fail("D1 schema parity", `extracted 0 tables from ${schemaPath}`);
    return;
  }

  let hadFailure = false;
  for (const docPath of targetDocs) {
    const doc = readRel(root, docPath, { fail });
    if (doc === null) {
      hadFailure = true;
      continue;
    }

    const docVersions = [...doc.matchAll(/SCHEMA_VERSION\s*=\s*(\d+)/g)].map((x) => Number(x[1]));
    if (docVersions.length === 0) {
      fail(
        `D1 schema parity (${migrationsPath} -> ${docPath})`,
        `missing \`SCHEMA_VERSION = ${liveVersion}\` reference in ${docPath}`
      );
      hadFailure = true;
    } else {
      const staleVersions = [...new Set(docVersions.filter((v) => v !== liveVersion))];
      if (staleVersions.length) {
        fail(
          `D1 schema parity (${migrationsPath} -> ${docPath})`,
          `stale SCHEMA_VERSION (${staleVersions.join(", ")}) in ${docPath}; expected ${liveVersion}`
        );
        hadFailure = true;
      }
    }

    const docCounts = [
      ...doc.matchAll(/(?:across\s+|SCHEMA_VERSION\s*=\s*\d+,\s*)(\d+)\s+tables\b/g)
    ].map((x) => Number(x[1]));
    if (docCounts.length === 0) {
      fail(
        `D1 schema parity (${schemaPath} -> ${docPath})`,
        `missing table count (\`${liveTables.length} tables\`) in ${docPath}`
      );
      hadFailure = true;
    } else {
      const staleCounts = [...new Set(docCounts.filter((c) => c !== liveTables.length))];
      if (staleCounts.length) {
        fail(
          `D1 schema parity (${schemaPath} -> ${docPath})`,
          `stale table count (${staleCounts.join(", ")} tables) in ${docPath}; expected ${liveTables.length} tables`
        );
        hadFailure = true;
      }
    }

    const missingTables = liveTables.filter((t) => !new RegExp("\\b" + t + "\\b").test(doc));
    if (missingTables.length) {
      fail(
        `D1 schema parity (${schemaPath} -> ${docPath})`,
        `undocumented D1 table(s) in ${docPath}: ${missingTables.join(", ")}`
      );
      hadFailure = true;
    }
  }

  if (!hadFailure) {
    ok(
      `D1 schema parity: SCHEMA_VERSION = ${liveVersion} and all ${liveTables.length} tables match across ${targetDocs.join(", ")}`
    );
  }
}

/**
 * Extracts all active (non-noop) Stripe webhook event types handled by
 * `processStripeEvent()` in `workers/routes/stripe-webhook.js`.
 *
 * @param {string} src
 * @returns {{ events: Set<string>, error?: string }}
 */
function extractActiveStripeWebhookEvents(src) {
  const fnMatch = /export\s+async\s+function\s+processStripeEvent\s*\([^)]*\)\s*\{/.exec(src);
  if (!fnMatch) {
    return { events: new Set(), error: "could not locate `processStripeEvent`" };
  }
  const fnBlock = extractBalancedBlock(src, fnMatch.index + fnMatch[0].length - 1, "{", "}");
  if (!fnBlock) {
    return { events: new Set(), error: "could not parse `processStripeEvent` body" };
  }

  const cleanFn = stripJsComments(fnBlock);
  const activeEvents = new Set();

  // Match each `if (...) { ... }` / `else if (...) { ... }` condition containing `event.type === "..."`
  const condRe = /(?:else\s+)?if\s*\(([\s\S]*?)\)\s*\{/g;
  let m;
  while ((m = condRe.exec(cleanFn)) !== null) {
    const cond = m[1];
    const eventTypes = [...cond.matchAll(/event\.type\s*===\s*["']([^"']+)["']/g)].map((x) => x[1]);
    if (!eventTypes.length) continue;

    const branchBody = extractBalancedBlock(cleanFn, m.index + m[0].length - 1, "{", "}");
    if (!branchBody) continue;
    const inner = branchBody.slice(1, -1).trim();
    // Exclude explicitly ignored no-op branches (only `outcome.ignored = true;`)
    const isExplicitNoop = /^outcome\.ignored\s*=\s*true\s*;?$/.test(inner);
    if (isExplicitNoop) continue;

    for (const evt of eventTypes) {
      activeEvents.add(evt);
    }
  }

  return { events: activeEvents };
}

const ENGLISH_COUNT_WORDS = Object.freeze({
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20
});

function parseCountToken(raw) {
  const norm = String(raw || "")
    .trim()
    .toLowerCase();
  if (/^\d+$/.test(norm)) return Number(norm);
  return Object.hasOwn(ENGLISH_COUNT_WORDS, norm) ? ENGLISH_COUNT_WORDS[norm] : null;
}

const DORMANT_STRIPE_WEBHOOK_EVENTS = new Set(["payment_intent.updated"]);

function getSubscribableStripeEvents(activeEvents) {
  return [...activeEvents].filter((evt) => !DORMANT_STRIPE_WEBHOOK_EVENTS.has(evt));
}

function deriveStripeWebhookFamilies(subscribableEvents) {
  const byPrefix = new Map();
  for (const evt of subscribableEvents) {
    const dotIdx = evt.lastIndexOf(".");
    const prefix = dotIdx > 0 ? evt.slice(0, dotIdx) : evt;
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix).push(evt);
  }
  const families = [];
  for (const [prefix, events] of byPrefix.entries()) {
    if (events.length > 1) {
      families.push({ token: `${prefix}.*`, altToken: null });
    } else {
      families.push({ token: events[0], altToken: `${prefix}.*` });
    }
  }
  return families.sort((a, b) => a.token.localeCompare(b.token));
}

function checkStripeWebhookDocParity(
  root,
  { ok, fail },
  {
    docPath,
    label,
    sectionStart,
    sectionEnd,
    sectionLabel,
    includePathsInSetupErrors = false,
    countPattern = null
  }
) {
  const srcPath = "workers/routes/stripe-webhook.js";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const fullLabel = `${label} (${srcPath} -> ${docPath})`;
  const errorLabel = includePathsInSetupErrors ? fullLabel : label;

  const parsed = extractActiveStripeWebhookEvents(src);
  if (parsed.error) {
    fail(errorLabel, `${parsed.error} in ${srcPath}`);
    return;
  }
  const activeEvents = parsed.events;

  if (activeEvents.size === 0) {
    fail(errorLabel, `extracted 0 active Stripe webhook events from ${srcPath}`);
    return;
  }

  const webhookSection = extractMarkdownSection(doc, sectionStart, sectionEnd);
  if (!webhookSection) {
    fail(errorLabel, `could not locate \`${sectionLabel}\` section in ${docPath}`);
    return;
  }

  let hadFailure = false;

  const missingInDoc = [...activeEvents]
    .filter((evt) => !webhookSection.includes("`" + evt + "`"))
    .sort();

  if (missingInDoc.length) {
    fail(
      fullLabel,
      `undocumented active Stripe webhook event(s) in ${docPath}: ${missingInDoc.join(", ")}`
    );
    hadFailure = true;
  }

  const subscribableEvents = getSubscribableStripeEvents(activeEvents);
  const dormantCount = activeEvents.size - subscribableEvents.length;

  if (countPattern) {
    const countMatch = countPattern.exec(webhookSection);
    if (!countMatch) {
      fail(
        fullLabel,
        `could not locate stated subscribable Stripe webhook event count in ${docPath} (expected ${subscribableEvents.length})`
      );
      hadFailure = true;
    } else {
      const statedCount = parseCountToken(countMatch[1]);
      if (statedCount !== subscribableEvents.length) {
        fail(
          fullLabel,
          `stated subscribable Stripe webhook event count "${countMatch[1]}" (${statedCount}) in ${docPath} contradicts ${subscribableEvents.length} subscribable active events in ${srcPath} (${activeEvents.size} active minus ${dormantCount} dormant)`
        );
        hadFailure = true;
      }
    }
  }

  if (hadFailure) return;

  ok(
    `${label}: all ${activeEvents.size} active events (${subscribableEvents.length} subscribable, ${dormantCount} dormant) in ${srcPath} are documented in ${docPath}`
  );
}

/**
 * 4. Active Stripe webhook event parity: `workers/routes/stripe-webhook.js` vs `workers/README.md`.
 *    Excludes explicitly ignored no-op event branches (`outcome.ignored = true` only).
 */
function checkStripeWebhookEventParity(root, reporters) {
  checkStripeWebhookDocParity(root, reporters, {
    docPath: "workers/README.md",
    label: "Stripe webhook event parity",
    sectionStart: /^### 4\. Register the Stripe webhook\b/m,
    sectionEnd: /^### /m,
    sectionLabel: "### 4. Register the Stripe webhook",
    countPattern: /Subscribe\s+to\s+all\s+\*\*([a-z0-9-]+)\s+active\s+events\*\*/i
  });
}

/**
 * 5. `scheduled()` cron job parity: `workers/checkout.js` vs `workers/README.md`.
 */
function checkCronJobParity(root, { ok, fail }) {
  const srcPath = "workers/checkout.js";
  const docPath = "workers/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const schedIdx = src.indexOf("async scheduled(");
  if (schedIdx === -1) {
    fail("Cron job parity", `could not locate \`async scheduled(\` in ${srcPath}`);
    return;
  }
  const stepsMatch = /\bconst\s+steps\s*=\s*\[/.exec(src.slice(schedIdx));
  if (!stepsMatch) {
    fail("Cron job parity", `could not locate \`const steps = [ ... ]\` in ${srcPath}`);
    return;
  }
  const stepsOpenIdx = schedIdx + stepsMatch.index + stepsMatch[0].length - 1;
  const stepsBlock = extractBalancedBlock(src, stepsOpenIdx, "[", "]");
  if (!stepsBlock) {
    fail("Cron job parity", `could not parse balanced \`steps\` array in ${srcPath}`);
    return;
  }

  const cleanSteps = stripJsComments(stepsBlock);
  const liveJobs = [];
  const stepRe = /\[\s*["']([^"']+)["']\s*,/g;
  let m;
  while ((m = stepRe.exec(cleanSteps)) !== null) {
    liveJobs.push(m[1]);
  }

  if (liveJobs.length === 0) {
    fail("Cron job parity", `extracted 0 cron jobs from \`scheduled()\` in ${srcPath}`);
    return;
  }

  const cronSection = extractMarkdownSection(
    doc,
    /^\*\*The cron\.\*\*/m,
    /^\*\*Stripe webhook events\.\*\*|^### /m
  );
  if (!cronSection) {
    fail("Cron job parity", `could not locate \`**The cron.**\` section in ${docPath}`);
    return;
  }

  const docJobs = new Set();
  const docJobRe = /^-\s+`([^`]+)`/gm;
  while ((m = docJobRe.exec(cronSection)) !== null) {
    docJobs.add(m[1]);
  }

  if (docJobs.size === 0) {
    fail(
      "Cron job parity",
      `extracted 0 backticked cron job bullets from \`**The cron.**\` in ${docPath}`
    );
    return;
  }

  const liveSet = new Set(liveJobs);
  const missingInDoc = liveJobs.filter((j) => !docJobs.has(j));
  const staleInDoc = [...docJobs].filter((j) => !liveSet.has(j)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      fail(
        `Cron job parity (${srcPath} -> ${docPath})`,
        `undocumented scheduled() cron job(s) in ${docPath}: ${missingInDoc.join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `Cron job parity (${docPath} -> ${srcPath})`,
        `stale cron job(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.join(", ")}`
      );
    }
    return;
  }

  ok(
    `Cron job parity: all ${liveJobs.length} scheduled() jobs match between ${srcPath} and ${docPath}`
  );
}

/**
 * 6. npm script parity: `package.json` vs script tables in `AGENTS.md`.
 */
function checkNpmScriptParity(root, { ok, fail }) {
  const srcPath = "package.json";
  const docPath = "AGENTS.md";
  const pkgRaw = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (pkgRaw === null || doc === null) return;

  let pkg;
  try {
    pkg = JSON.parse(pkgRaw);
  } catch (err) {
    fail("npm script parity", `invalid JSON in ${srcPath}: ${err.message}`);
    return;
  }

  const liveScripts = Object.keys((pkg && pkg.scripts) || {}).sort();
  if (liveScripts.length === 0) {
    fail("npm script parity", `found 0 scripts in ${srcPath}`);
    return;
  }

  const scriptsSection = extractMarkdownSection(
    doc,
    /^## 3\. Maintenance Scripts & Verification Pipeline\b/m,
    /^### Page Weight Gate\b/m
  );
  if (!scriptsSection) {
    fail(
      "npm script parity",
      `could not locate \`## 3. Maintenance Scripts & Verification Pipeline\` section in ${docPath}`
    );
    return;
  }

  const docScripts = new Set();
  const lines = scriptsSection.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    const cmdMatch = /\|\s*`npm (?:run )?([a-zA-Z0-9:_-]+)`\s*\|/.exec(line);
    if (cmdMatch) {
      docScripts.add(cmdMatch[1]);
    }
  }

  if (docScripts.size === 0) {
    fail("npm script parity", `extracted 0 npm scripts from tables in ${docPath}`);
    return;
  }

  const liveSet = new Set(liveScripts);
  const missingInDoc = liveScripts.filter((s) => !docScripts.has(s));
  const staleInDoc = [...docScripts].filter((s) => !liveSet.has(s)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      fail(
        `npm script parity (${srcPath} -> ${docPath})`,
        `undocumented npm script(s) in ${docPath}: ${missingInDoc.join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `npm script parity (${docPath} -> ${srcPath})`,
        `stale npm script(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.join(", ")}`
      );
    }
    return;
  }

  ok(
    `npm script parity: all ${liveScripts.length} scripts match between ${srcPath} and ${docPath}`
  );
}

/**
 * 7. CI workflow parity: `.github/workflows/test.yml` job names and
 *    `.github/workflows/cms-publish.yml` triggers vs `AGENTS.md`.
 */
function checkCiWorkflowParity(root, { ok, fail }) {
  const testYmlPath = ".github/workflows/test.yml";
  const cmsYmlPath = ".github/workflows/cms-publish.yml";
  const docPath = "AGENTS.md";

  const testYml = readRel(root, testYmlPath, { fail });
  const cmsYml = readRel(root, cmsYmlPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (testYml === null || cmsYml === null || doc === null) return;

  const liveJobs = extractYamlChildKeys(testYml, "jobs");
  const liveCmsTriggers = extractYamlChildKeys(cmsYml, "on");

  if (liveJobs.length === 0) {
    fail("CI workflow parity", `extracted 0 jobs from ${testYmlPath}`);
    return;
  }
  if (liveCmsTriggers.length === 0) {
    fail("CI workflow parity", `extracted 0 triggers from ${cmsYmlPath}`);
    return;
  }

  const ciSection = extractMarkdownSection(doc, /^### What CI Runs\b/m, /^### /m);
  if (!ciSection) {
    fail("CI workflow parity", `could not locate \`### What CI Runs\` section in ${docPath}`);
    return;
  }

  let hadFailure = false;

  // Check test.yml row in GitHub Actions Workflows Index
  const testRowMatch = /^\|\s*`test\.yml`\s*\|([^\n]+)$/m.exec(ciSection);
  if (!testRowMatch) {
    fail("CI workflow parity", `could not locate \`test.yml\` table row in ${docPath}`);
    hadFailure = true;
  } else {
    const testRow = testRowMatch[1];
    const missingJobs = liveJobs.filter(
      (job) => !testRow.includes("`" + job + "`") || !ciSection.includes("`" + job + "`")
    );
    if (missingJobs.length) {
      fail(
        `CI workflow parity (${testYmlPath} -> ${docPath})`,
        `undocumented test.yml job(s) in ${docPath}: ${missingJobs.join(", ")}`
      );
      hadFailure = true;
    }

    // Extract job names listed in parentheses in the test.yml row, e.g. (`changes`, `doc-hygiene`, ...)
    const jobListMatch = /jobs\s*\(([^)]+)\)/i.exec(testRow);
    if (jobListMatch) {
      const docJobs = [...jobListMatch[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
      const liveJobSet = new Set(liveJobs);
      const staleJobs = docJobs.filter((j) => !liveJobSet.has(j));
      if (staleJobs.length) {
        fail(
          `CI workflow parity (${docPath} -> ${testYmlPath})`,
          `stale test.yml job(s) in ${docPath} not found in ${testYmlPath}: ${staleJobs.join(", ")}`
        );
        hadFailure = true;
      }
    }
  }

  // Check cms-publish.yml row in GitHub Actions Workflows Index
  const cmsRowMatch = /^\|\s*`cms-publish\.yml`\s*\|\s*([^|]+)\|/m.exec(ciSection);
  if (!cmsRowMatch) {
    fail("CI workflow parity", `could not locate \`cms-publish.yml\` table row in ${docPath}`);
    hadFailure = true;
  } else {
    const triggersCell = cmsRowMatch[1];
    const missingTriggers = liveCmsTriggers.filter((t) => !triggersCell.includes("`" + t + "`"));
    if (missingTriggers.length) {
      fail(
        `CI workflow parity (${cmsYmlPath} -> ${docPath})`,
        `undocumented cms-publish.yml trigger(s) in ${docPath}: ${missingTriggers.join(", ")}`
      );
      hadFailure = true;
    }

    // Catch stale triggers like `push` still listed in cms-publish.yml's trigger column
    const knownTriggers = [
      "push",
      "pull_request",
      "repository_dispatch",
      "schedule",
      "workflow_dispatch",
      "workflow_run"
    ];
    const liveTriggerSet = new Set(liveCmsTriggers);
    const staleTriggers = knownTriggers.filter(
      (t) => !liveTriggerSet.has(t) && triggersCell.includes("`" + t + "`")
    );
    if (staleTriggers.length) {
      fail(
        `CI workflow parity (${docPath} -> ${cmsYmlPath})`,
        `stale cms-publish.yml trigger(s) in ${docPath} not in ${cmsYmlPath}: ${staleTriggers.join(", ")}`
      );
      hadFailure = true;
    }
  }

  if (!hadFailure) {
    ok(
      `CI workflow parity: ${liveJobs.length} test.yml jobs and ${liveCmsTriggers.length} cms-publish.yml triggers match ${docPath}`
    );
  }
}

/**
 * 8. Browser analytics event parity: custom event calls in `assets/js/main.js`,
 *    `assets/js/telemetry.js`, and storefront JS modules vs `docs/ANALYTICS.md`.
 */
function checkBrowserAnalyticsParity(root, { ok, fail }) {
  const requiredSources = ["assets/js/main.js", "assets/js/telemetry.js"];
  const optionalSources = [
    "assets/js/cart.js",
    "assets/js/cart-drawer.js",
    "assets/js/cart-options.js",
    "assets/js/shared-cart.js",
    "assets/js/cart-checkout.js",
    "assets/js/cart-promo.js",
    "assets/js/cart-rewards.js",
    "assets/js/buy-now.js",
    "assets/js/events-engine.js",
    "assets/js/events-market-alerts.js",
    "assets/js/shop-filters.js",
    "assets/js/product-card-grid.js",
    "assets/js/pdp-engine.js",
    "assets/js/shop-tools.js",
    "assets/js/apothecary-quiz.js",
    "assets/js/promo-banner.js",
    "assets/js/restock-modal.js",
    "assets/js/wishlist-core.js",
    "assets/js/thank-you.js",
    "assets/js/translator.js",
    "assets/js/translator-menu.js"
  ];
  const docPath = "docs/ANALYTICS.md";
  const doc = readRel(root, docPath, { fail });
  if (doc === null) return;

  const liveEvents = new Map(); // eventName -> sourceFile
  for (const rel of requiredSources) {
    const src = readRel(root, rel, { fail });
    if (src === null) return;
    const clean = stripJsComments(src);
    const re = /(?:window\.plausible|\bumami\.track)\(\s*["']([^"']+)["']/g;
    let m;
    while ((m = re.exec(clean)) !== null) {
      if (!liveEvents.has(m[1])) liveEvents.set(m[1], rel);
    }
  }

  for (const rel of optionalSources) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const clean = stripJsComments(fs.readFileSync(full, "utf8"));
    const re =
      /(?:window\.plausible|\bumami\.track|(?:^|[^.\w])track|ctx\.track)\(\s*["']([^"']+)["']/gm;
    let m;
    while ((m = re.exec(clean)) !== null) {
      if (!liveEvents.has(m[1])) liveEvents.set(m[1], rel);
    }
  }

  if (liveEvents.size === 0) {
    fail(
      "Browser analytics event parity",
      `extracted 0 custom analytics events from ${requiredSources.join(", ")}`
    );
    return;
  }

  const eventsSection = extractMarkdownSection(doc, /^### Events\b/m, /^### /m);
  if (!eventsSection) {
    fail("Browser analytics event parity", `could not locate \`### Events\` section in ${docPath}`);
    return;
  }

  const docBrowserEvents = new Set();
  const lines = eventsSection.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    const rowMatch = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (!rowMatch) continue;
    // Server-side Stripe webhook event is explicitly marked as not from the browser
    if (/not the browser/i.test(line)) continue;
    docBrowserEvents.add(rowMatch[1]);
  }

  if (docBrowserEvents.size === 0) {
    fail(
      "Browser analytics event parity",
      `extracted 0 browser events from \`### Events\` table in ${docPath}`
    );
    return;
  }

  const missingInDoc = [...liveEvents.entries()]
    .filter(([evt]) => !docBrowserEvents.has(evt))
    .sort((a, b) => a[0].localeCompare(b[0]));
  const staleInDoc = [...docBrowserEvents].filter((evt) => !liveEvents.has(evt)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      const detail = missingInDoc.map(([evt, src]) => `"${evt}" (${src})`).join(", ");
      fail(
        `Browser analytics event parity (assets/js/ -> ${docPath})`,
        `undocumented browser event(s) in ${docPath}: ${detail}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `Browser analytics event parity (${docPath} -> assets/js/)`,
        `stale browser event(s) in ${docPath} not emitted by browser scripts: ${staleInDoc.join(", ")}`
      );
    }
    return;
  }

  ok(
    `Browser analytics event parity: all ${liveEvents.size} custom browser events match ${docPath}`
  );
}

/**
 * Normalizes an owner-alert key pattern so JS template interpolations
 * (`${session.id}`) and Markdown table placeholders (`<session id>`) compare
 * identically (`<*>`).
 *
 * @param {string} raw
 * @returns {string}
 */
function normalizeAlertKeyPattern(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "$" && raw[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < raw.length && depth > 0) {
        if (raw[i] === "{") depth++;
        else if (raw[i] === "}") depth--;
        if (depth > 0) i++;
      }
      out += "<*>";
      continue;
    }
    out += raw[i];
  }
  return out.replace(/<[^>]+>/g, "<*>").trim();
}

/**
 * Reads a template literal starting at index 0 (which must be `` ` ``) and
 * returns its raw inner text (without outer backticks), respecting escapes and
 * nested `${...}` blocks.
 *
 * @param {string} str
 * @returns {string|null}
 */
function readLeadingTemplateLiteral(str) {
  if (!str || str[0] !== "`") return null;
  let i = 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "$" && str[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < str.length && depth > 0) {
        if (str[i] === "\\") {
          i += 2;
          continue;
        }
        if (str[i] === "{") depth++;
        else if (str[i] === "}") depth--;
        i++;
      }
      continue;
    }
    if (ch === "`") {
      return str.slice(1, i);
    }
    i++;
  }
  return null;
}

/**
 * Extracts the top-level value expression for `propName` inside a balanced
 * JS object literal `{ ... }` (depth 1 only, ignoring nested objects like
 * `details: { ... }`).
 *
 * @param {string} objBlock
 * @param {string} propName
 * @returns {string|null}
 */
function extractTopLevelPropertyExpr(objBlock, propName) {
  if (!objBlock || objBlock[0] !== "{") return null;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  const propRe = new RegExp(`^(?:["']${propName}["']|${propName})\\s*:`);

  for (let i = 0; i < objBlock.length; i++) {
    const ch = objBlock[i];
    if (inSingle) {
      if (ch === "\\") i++;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") i++;
      else if (ch === "`") inTemplate = false;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      continue;
    }

    if (ch === "{" || ch === "(" || ch === "[") {
      depth++;
      continue;
    }
    if (ch === "}" || ch === ")" || ch === "]") {
      depth--;
      continue;
    }

    if (depth === 1) {
      const prev = i > 0 ? objBlock[i - 1] : "";
      if (/[A-Za-z0-9_$]/.test(prev)) continue;
      const m = propRe.exec(objBlock.slice(i));
      if (!m) continue;

      let start = i + m[0].length;
      while (start < objBlock.length && /\s/.test(objBlock[start])) start++;

      let valDepth = 0;
      let vSingle = false;
      let vDouble = false;
      let vTemplate = false;
      for (let j = start; j < objBlock.length; j++) {
        const c = objBlock[j];
        if (vSingle) {
          if (c === "\\") j++;
          else if (c === "'") vSingle = false;
          continue;
        }
        if (vDouble) {
          if (c === "\\") j++;
          else if (c === '"') vDouble = false;
          continue;
        }
        if (vTemplate) {
          if (c === "\\") j++;
          else if (c === "`") vTemplate = false;
          continue;
        }
        if (c === "'") {
          vSingle = true;
          continue;
        }
        if (c === '"') {
          vDouble = true;
          continue;
        }
        if (c === "`") {
          vTemplate = true;
          continue;
        }
        if (c === "{" || c === "(" || c === "[") {
          valDepth++;
          continue;
        }
        if (c === "}" || c === ")" || c === "]") {
          if (valDepth === 0) return objBlock.slice(start, j).trim();
          valDepth--;
          continue;
        }
        if (c === "," && valDepth === 0) {
          return objBlock.slice(start, j).trim();
        }
      }
      return objBlock.slice(start).trim();
    }
  }
  return null;
}

/**
 * Finds the top-level `{ ... }` options object argument inside an
 * `alertOwner(...)` call's balanced argument list `(...)`.
 *
 * @param {string} callArgs
 * @returns {string|null}
 */
function findOptionsObjectInCall(callArgs) {
  if (!callArgs || callArgs[0] !== "(") return null;
  let parenDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;

  for (let i = 0; i < callArgs.length; i++) {
    const ch = callArgs[i];
    if (inSingle) {
      if (ch === "\\") i++;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\") i++;
      else if (ch === "`") inTemplate = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      continue;
    }
    if (ch === ")") {
      parenDepth--;
      continue;
    }
    if (ch === "{" && parenDepth === 1) {
      return extractBalancedBlock(callArgs, i, "{", "}");
    }
  }
  return null;
}

/**
 * Resolves an `alertOwner` `key:` expression into one or more normalized key
 * patterns. Supports direct string/template literals and indirect local
 * variables or helper functions (e.g. `clientErrorAlertKey` in
 * `workers/routes/client-report.js` and `cron:${label}` in `workers/checkout.js`).
 *
 * @param {string} expr
 * @param {string} cleanSrc
 * @param {number} callIndex
 * @param {Set<string>} [visited]
 * @returns {string[]}
 */
function resolveAlertKeyExpr(expr, cleanSrc, callIndex, visited = new Set()) {
  const trimmed = String(expr || "").trim();
  if (!trimmed) return [];

  // Direct single- or double-quoted string literal
  const strMatch = /^["']([^"']+)["']$/.exec(trimmed);
  if (strMatch) {
    return [normalizeAlertKeyPattern(strMatch[1])];
  }

  // Direct template literal (optionally chained with .replace(...) etc.)
  if (trimmed[0] === "`") {
    const inner = readLeadingTemplateLiteral(trimmed);
    if (inner !== null && inner.trim()) {
      return [normalizeAlertKeyPattern(inner)];
    }
    return [];
  }

  // Indirect variable or member property (e.g. `alertKey` or `failure.alertKey`)
  if (/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(trimmed)) {
    const varName = trimmed.split(".").pop();
    if (visited.has("var:" + varName)) return [];
    visited.add("var:" + varName);

    const assignRe = new RegExp(`\\b(?:const|let|var)\\s+${varName}\\s*=\\s*([^;\\n]+)`, "g");
    const searchRegion = cleanSrc.slice(0, callIndex);
    let lastRhs = null;
    let m;
    while ((m = assignRe.exec(searchRegion)) !== null) {
      lastRhs = m[1].trim();
    }
    if (!lastRhs) {
      assignRe.lastIndex = 0;
      while ((m = assignRe.exec(cleanSrc)) !== null) {
        lastRhs = m[1].trim();
      }
    }
    if (!lastRhs) return [];
    return resolveAlertKeyExpr(lastRhs, cleanSrc, callIndex, visited);
  }

  // Helper function call inside expression (e.g. `record.kind === "error" ? clientErrorAlertKey(record) : null`)
  const callRe = /\b([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  const out = [];
  let cm;
  while ((cm = callRe.exec(trimmed)) !== null) {
    const fnName = cm[1];
    if (visited.has("fn:" + fnName)) continue;
    visited.add("fn:" + fnName);

    const fnDeclRe = new RegExp(`\\bfunction\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`);
    const fnMatch = fnDeclRe.exec(cleanSrc);
    if (!fnMatch) continue;
    const braceIdx = fnMatch.index + fnMatch[0].length - 1;
    const fnBody = extractBalancedBlock(cleanSrc, braceIdx, "{", "}");
    if (!fnBody) continue;

    const returnStrRe = /\breturn\s+(["'])([^"']+)\1/g;
    let rm;
    while ((rm = returnStrRe.exec(fnBody)) !== null) {
      if (rm[2].trim()) out.push(normalizeAlertKeyPattern(rm[2]));
    }
    const returnTplRe = /\breturn\s+`/g;
    let tm;
    while ((tm = returnTplRe.exec(fnBody)) !== null) {
      const inner = readLeadingTemplateLiteral(fnBody.slice(tm.index + tm[0].length - 1));
      if (inner !== null && inner.trim()) {
        out.push(normalizeAlertKeyPattern(inner));
      }
    }
  }
  return out;
}

/**
 * Recursively collects all non-test `.js` files under `workers/` as sorted
 * POSIX-style relative paths.
 *
 * @param {string} root
 * @returns {string[]}
 */
function collectWorkerJsFiles(root) {
  const workersDir = path.join(root, "workers");
  if (!fs.existsSync(workersDir)) return [];
  const results = [];

  function walk(absDir, relDir) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const absPath = path.join(absDir, entry.name);
      const relPath = relDir + "/" + entry.name;
      if (entry.isDirectory()) {
        walk(absPath, relPath);
      } else if (entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
        results.push(relPath);
      }
    }
  }

  walk(workersDir, "workers");
  return results.sort();
}

/**
 * 9. Owner alert key parity: all `alertOwner()` keys across `workers/` vs
 *    Section 2f (`### 2f. Owner alerts`) in `workers/README.md`.
 */
function checkOwnerAlertParity(root, { ok, fail }) {
  const docPath = "workers/README.md";
  const doc = readRel(root, docPath, { fail });
  if (doc === null) return;

  const section = extractMarkdownSection(doc, /^### 2f\. Owner alerts\b/m, /^### /m);
  if (!section) {
    fail("Owner alert parity", `could not locate \`### 2f. Owner alerts\` section in ${docPath}`);
    return;
  }

  const docKeys = new Map();
  const docSites = new Map();
  const lines = section.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    const rowMatch = /^\|\s*([^|]+)\|\s*`([^`]+)`\s*\|/.exec(line);
    if (!rowMatch) continue;
    const siteCell = rowMatch[1].trim();
    const rawKey = rowMatch[2].trim();
    const normKey = normalizeAlertKeyPattern(rawKey);
    docKeys.set(normKey, rawKey);
    const siteFileMatch = /`([^`]+\.js)`/.exec(siteCell);
    if (siteFileMatch) {
      const rawSite = siteFileMatch[1].trim();
      docSites.set(normKey, rawSite.startsWith("workers/") ? rawSite : `workers/${rawSite}`);
    } else {
      docSites.set(normKey, null);
    }
  }

  if (docKeys.size === 0) {
    fail(
      "Owner alert parity",
      `extracted 0 owner alert keys from \`### 2f. Owner alerts\` table in ${docPath}`
    );
    return;
  }

  const workerFiles = collectWorkerJsFiles(root);
  if (workerFiles.length === 0) {
    fail(
      "Owner alert parity",
      `found 0 Worker .js files under workers/ to compare with ${docPath}`
    );
    return;
  }

  const liveKeys = new Map();
  const unresolved = [];

  for (const rel of workerFiles) {
    const src = readRel(root, rel, { fail });
    if (src === null) return;
    const clean = stripJsComments(src);
    const callRe = /\balertOwner\s*\(/g;
    let m;
    while ((m = callRe.exec(clean)) !== null) {
      const before = clean.slice(Math.max(0, m.index - 24), m.index);
      if (/\bfunction\s+$/.test(before)) continue;

      const openParenIdx = m.index + m[0].length - 1;
      const callArgs = extractBalancedBlock(clean, openParenIdx, "(", ")");
      if (!callArgs) {
        unresolved.push({ file: rel, expr: "(unbalanced alertOwner call)" });
        continue;
      }

      const optsObj = findOptionsObjectInCall(callArgs);
      if (!optsObj) {
        unresolved.push({ file: rel, expr: "(missing options object)" });
        continue;
      }

      const keyExpr = extractTopLevelPropertyExpr(optsObj, "key");
      const resolved = resolveAlertKeyExpr(keyExpr, clean, m.index);
      if (resolved.length === 0) {
        unresolved.push({ file: rel, expr: keyExpr || "(missing key property)" });
        continue;
      }

      for (const normKey of resolved) {
        if (!liveKeys.has(normKey)) liveKeys.set(normKey, new Set());
        liveKeys.get(normKey).add(rel);
      }
    }
  }

  if (liveKeys.size === 0) {
    fail(
      "Owner alert parity",
      `extracted 0 alertOwner() keys from workers/ to compare with ${docPath}`
    );
    return;
  }

  if (unresolved.length > 0) {
    const detail = unresolved.map((u) => `${u.expr} (${u.file})`).join(", ");
    fail(
      `Owner alert parity (workers/ -> ${docPath})`,
      `could not resolve alertOwner() key expression(s) for ${docPath}: ${detail}`
    );
    return;
  }

  const missingInDoc = [...liveKeys.entries()]
    .filter(([normKey]) => !docKeys.has(normKey))
    .sort((a, b) => a[0].localeCompare(b[0]));
  const staleInDoc = [...docKeys.entries()]
    .filter(([normKey]) => !liveKeys.has(normKey))
    .sort((a, b) => a[1].localeCompare(b[1]));

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      const detail = missingInDoc
        .map(([normKey, files]) => `"${normKey}" (${[...files].sort().join(", ")})`)
        .join(", ");
      fail(
        `Owner alert parity (workers/ -> ${docPath})`,
        `undocumented alertOwner() key(s) in ${docPath}: ${detail}`
      );
    }
    if (staleInDoc.length) {
      const detail = staleInDoc.map(([, rawKey]) => `"${rawKey}"`).join(", ");
      fail(
        `Owner alert parity (${docPath} -> workers/)`,
        `stale owner alert key(s) in ${docPath} not emitted in workers/: ${detail}`
      );
    }
    return;
  }

  const siteMismatches = [];
  for (const [normKey, rawKey] of docKeys.entries()) {
    const liveFiles = liveKeys.get(normKey);
    if (!liveFiles) continue;
    const docSite = docSites.get(normKey);
    if (!docSite || !liveFiles.has(docSite)) {
      siteMismatches.push({
        rawKey,
        docSite: docSite || "(missing .js file)",
        liveFiles: [...liveFiles].sort()
      });
    }
  }
  if (siteMismatches.length > 0) {
    const detail = siteMismatches
      .map((m) => `"${m.rawKey}" attributed to ${m.docSite} (live: ${m.liveFiles.join(", ")})`)
      .join(", ");
    fail(
      `Owner alert parity (workers/ -> ${docPath})`,
      `stale alertOwner() source file attribution in ${docPath}: ${detail}`
    );
    return;
  }

  ok(
    `Owner alert parity: all ${liveKeys.size} alertOwner() key patterns and source file attributions across workers/ match ${docPath}`
  );
}

/**
 * 10. Development guide regression parity: verifies that `docs/DEVELOPMENT.md`
 *     does not reintroduce retired storefront claims that contradict shipped
 *     source contracts (compiled catalog pipeline, contact email, Resend-backed
 *     welcome codes, `reviews.html` review form, `orders` D1 schema v9, hidden
 *     Kit/Tawk.to CMS fields, pinned Sveltia CMS >= 1.x, gift card presets and
 *     `#giftDeliverOn` scheduling, `.webp` image optimizer support, and Section 20
 *     `cms-auth/` Option A status, `cms-publish.yml` 3-job auto-publisher
 *     (`debounce`, `batch-and-publish`, `notify-downstream`),
 *     and CMS labels).
 *
 *     Reads ONLY code/HTML/YAML source contracts and `docs/DEVELOPMENT.md`
 *     (never live CMS JSON files).
 */
function checkDevelopmentGuideParity(root, { ok, fail }) {
  const docPath = "docs/DEVELOPMENT.md";
  const buildPath = "scripts/build-site-data.js";
  const contactPath = "workers/routes/contact.js";
  const retentionPath = "workers/routes/retention.js";
  const welcomeJsPath = "assets/js/welcome.js";
  const reviewsHtmlPath = "reviews.html";
  const migrationsPath = "workers/migrations-runner.js";
  const adminConfigPath = "admin/config.yml";
  const adminIndexPath = "admin/index.html";
  const shopHtmlPath = "shop.html";
  const optimizeImagesPath = "scripts/optimize-images.js";
  const cmsPublishPath = ".github/workflows/cms-publish.yml";
  const cmsLabelsPath = "admin/cms-labels.js";
  const cmsAuthWranglerPath = "cms-auth/wrangler.toml";
  const minifyAssetsPath = "scripts/minify-assets.js";
  const redirectsPath = "_redirects";
  const checkoutWorkerPath = "workers/checkout.js";
  const siteMetadataPath = "scripts/lib/site-metadata.js";

  const doc = readRel(root, docPath, { fail });
  const buildSrc = readRel(root, buildPath, { fail });
  const contactSrc = readRel(root, contactPath, { fail });
  const retentionSrc = readRel(root, retentionPath, { fail });
  const welcomeJsSrc = readRel(root, welcomeJsPath, { fail });
  const reviewsHtml = readRel(root, reviewsHtmlPath, { fail });
  const migrationsSrc = readRel(root, migrationsPath, { fail });
  const adminConfigSrc = readRel(root, adminConfigPath, { fail });
  const adminIndexSrc = readRel(root, adminIndexPath, { fail });
  const shopHtml = readRel(root, shopHtmlPath, { fail });
  const optimizeImagesSrc = readRel(root, optimizeImagesPath, { fail });
  const cmsPublishSrc = readRel(root, cmsPublishPath, { fail });
  const cmsLabelsSrc = readRel(root, cmsLabelsPath, { fail });
  const cmsAuthWranglerSrc = readRel(root, cmsAuthWranglerPath, { fail });
  const minifyAssetsSrc = readRel(root, minifyAssetsPath, { fail });
  const redirectsSrc = readRel(root, redirectsPath, { fail });
  const checkoutWorkerSrc = readRel(root, checkoutWorkerPath, { fail });
  const siteMetadataSrc = readRel(root, siteMetadataPath, { fail });
  if (
    doc === null ||
    buildSrc === null ||
    contactSrc === null ||
    retentionSrc === null ||
    welcomeJsSrc === null ||
    reviewsHtml === null ||
    migrationsSrc === null ||
    adminConfigSrc === null ||
    adminIndexSrc === null ||
    shopHtml === null ||
    optimizeImagesSrc === null ||
    cmsPublishSrc === null ||
    cmsLabelsSrc === null ||
    cmsAuthWranglerSrc === null ||
    minifyAssetsSrc === null ||
    redirectsSrc === null ||
    checkoutWorkerSrc === null ||
    siteMetadataSrc === null
  ) {
    return;
  }

  // Non-vacuous source contract assertions before scanning docs/DEVELOPMENT.md.
  if (!/\bfunction\s+loadCatalog\s*\(/.test(buildSrc)) {
    fail(
      `Development guide parity (${buildPath} -> ${docPath})`,
      `could not locate loadCatalog() in ${buildPath}`
    );
    return;
  }
  if (!/hello@yallternativeliving\.com/i.test(contactSrc)) {
    fail(
      `Development guide parity (${contactPath} -> ${docPath})`,
      `could not locate hello@yallternativeliving.com in ${contactPath}`
    );
    return;
  }
  if (!/\bexport\s+async\s+function\s+handleWelcomeCode\b/.test(retentionSrc)) {
    fail(
      `Development guide parity (${retentionPath} -> ${docPath})`,
      `could not locate handleWelcomeCode() in ${retentionPath}`
    );
    return;
  }
  if (!/\bid=["']reviewForm["']/.test(reviewsHtml)) {
    fail(
      `Development guide parity (${reviewsHtmlPath} -> ${docPath})`,
      `could not locate #reviewForm in ${reviewsHtmlPath}`
    );
    return;
  }
  if (!/\/\/\s*v9\b[\s\S]{0,200}CREATE TABLE IF NOT EXISTS orders\b/.test(migrationsSrc)) {
    fail(
      `Development guide parity (${migrationsPath} -> ${docPath})`,
      `could not locate v9 orders migration in ${migrationsPath}`
    );
    return;
  }
  for (const hiddenField of ["kitFormAction", "tawkToPropertyId", "tawkToWidgetId"]) {
    const hiddenRe = new RegExp(
      `\\bname:\\s*${hiddenField}\\b[\\s\\S]{0,80}?\\bwidget:\\s*hidden\\b`
    );
    if (!hiddenRe.test(adminConfigSrc)) {
      fail(
        `Development guide parity (${adminConfigPath} -> ${docPath})`,
        `could not locate widget: hidden field "${hiddenField}" in ${adminConfigPath}`
      );
      return;
    }
  }
  if (!/\blabel:\s*["']Social Feed Backup["']/.test(adminConfigSrc)) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate label "Social Feed Backup" in ${adminConfigPath}`
    );
    return;
  }
  if (!/yallternative-cms-auth\.y-allternative-living\.workers\.dev/.test(adminConfigSrc)) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate deployed cms-auth Worker URL in ${adminConfigPath}`
    );
    return;
  }
  const sveltiaPinMatch = /@sveltia\/cms@(\d+)\.\d+/.exec(adminIndexSrc);
  if (!sveltiaPinMatch || Number(sveltiaPinMatch[1]) < 1) {
    fail(
      `Development guide parity (${adminIndexPath} -> ${docPath})`,
      `could not locate @sveltia/cms@<major>. (major >= 1) pin in ${adminIndexPath}`
    );
    return;
  }
  if (!/\bid=["']giftDeliverOn["']/.test(shopHtml)) {
    fail(
      `Development guide parity (${shopHtmlPath} -> ${docPath})`,
      `could not locate #giftDeliverOn in ${shopHtmlPath}`
    );
    return;
  }
  if (/\bdata-amount=["']10["']/.test(shopHtml)) {
    fail(
      `Development guide parity (${shopHtmlPath} -> ${docPath})`,
      `unexpected data-amount="10" preset button found in ${shopHtmlPath}`
    );
    return;
  }
  if (!/\bSOURCE_EXT_RE\s*=\s*\/[^/\n]*webp[^/\n]*\//i.test(optimizeImagesSrc)) {
    fail(
      `Development guide parity (${optimizeImagesPath} -> ${docPath})`,
      `could not locate webp in SOURCE_EXT_RE in ${optimizeImagesPath}`
    );
    return;
  }
  const cmsPublishJobs = new Set(extractYamlChildKeys(cmsPublishSrc, "jobs"));
  const requiredCmsPublishJobs = ["debounce", "batch-and-publish", "notify-downstream"];
  const missingCmsPublishJobs = requiredCmsPublishJobs.filter((j) => !cmsPublishJobs.has(j));
  if (missingCmsPublishJobs.length) {
    fail(
      `Development guide parity (${cmsPublishPath} -> ${docPath})`,
      `could not locate ${missingCmsPublishJobs.join(", ")} job(s) in ${cmsPublishPath}`
    );
    return;
  }
  if (!cmsLabelsSrc.includes('"Sign In Using Access Token"')) {
    fail(
      `Development guide parity (${cmsLabelsPath} -> ${docPath})`,
      `could not locate "Sign In Using Access Token" in ${cmsLabelsPath}`
    );
    return;
  }

  // Non-vacuous extraction of ALLOWED_DOMAINS from cms-auth/wrangler.toml
  const allowedDomainsMatch = /^\s*ALLOWED_DOMAINS\s*=\s*["']([^"']+)["']/m.exec(
    cmsAuthWranglerSrc
  );
  const allowedDomains = allowedDomainsMatch
    ? allowedDomainsMatch[1]
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean)
    : [];
  if (allowedDomains.length === 0) {
    fail(
      `Development guide parity (${cmsAuthWranglerPath} -> ${docPath})`,
      `could not extract non-empty ALLOWED_DOMAINS in ${cmsAuthWranglerPath}`
    );
    return;
  }

  // Non-vacuous extraction of renderTawkChatHtml() empty-ID no-op contract from scripts/build-site-data.js
  const renderTawkMatch = /\bfunction\s+renderTawkChatHtml\s*\([^)]*\)\s*\{/.exec(buildSrc);
  const renderTawkBody = renderTawkMatch
    ? extractBalancedBlock(
        buildSrc,
        renderTawkMatch.index + renderTawkMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    !renderTawkBody ||
    !/\benableLiveChat\b/.test(renderTawkBody) ||
    !/propertyId\s*=\s*chatOn\s*\?[^;]*:\s*""/.test(renderTawkBody) ||
    !/widgetId\s*=\s*chatOn\s*\?[^;]*:\s*""/.test(renderTawkBody) ||
    !/if\s*\(\s*!propertyId\s*\|\|\s*!widgetId\s*\)\s*return\s*;/.test(renderTawkBody)
  ) {
    fail(
      `Development guide parity (${buildPath} -> ${docPath})`,
      `could not verify renderTawkChatHtml() empty-ID no-op loader contract in ${buildPath}`
    );
    return;
  }

  // Non-vacuous extraction of JS_DIRS and CSS_DIRS from scripts/minify-assets.js
  const jsDirsMatch = /\bconst\s+JS_DIRS\s*=\s*\[([^\]]+)\]/.exec(minifyAssetsSrc);
  const cssDirsMatch = /\bconst\s+CSS_DIRS\s*=\s*\[([^\]]+)\]/.exec(minifyAssetsSrc);
  const jsDirs = jsDirsMatch
    ? [...jsDirsMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  const cssDirs = cssDirsMatch
    ? [...cssDirsMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  if (
    jsDirs.length === 0 ||
    cssDirs.length === 0 ||
    !jsDirs.includes("admin") ||
    !cssDirs.includes("admin")
  ) {
    fail(
      `Development guide parity (${minifyAssetsPath} -> ${docPath})`,
      `could not extract non-empty JS_DIRS/CSS_DIRS including "admin" in ${minifyAssetsPath}`
    );
    return;
  }

  // Non-vacuous extraction of canonical / redirect from _redirects
  if (!/^\/index\.html\s+\/\s+301$/m.test(redirectsSrc)) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `could not locate 301 redirect from "/index.html" to "/" in ${redirectsPath}`
    );
    return;
  }

  // Non-vacuous extraction of GiftCardLedger + ephemeral /coupons contract from workers/checkout.js
  // (+ shared workers/routes/checkout-discounts.js when present).
  const checkoutDiscountsFull = path.join(root, "workers/routes/checkout-discounts.js");
  const checkoutDiscountsSrc = fs.existsSync(checkoutDiscountsFull)
    ? fs.readFileSync(checkoutDiscountsFull, "utf8")
    : "";
  const combinedCheckoutWorkerSrc = `${checkoutWorkerSrc}\n${checkoutDiscountsSrc}`;
  if (
    !/\bGiftCardLedger\b/.test(combinedCheckoutWorkerSrc) ||
    !/stripePost\s*\(\s*env\s*,\s*["']\/coupons["'][\s\S]{0,300}?\bamount_off\b[\s\S]{0,200}?\bmax_redemptions\s*:\s*["']1["']/.test(
      combinedCheckoutWorkerSrc
    )
  ) {
    fail(
      `Development guide parity (${checkoutWorkerPath} -> ${docPath})`,
      `could not locate GiftCardLedger and single-use ephemeral /coupons redemption contract in ${checkoutWorkerPath}`
    );
    return;
  }

  // Non-vacuous extraction of whole-minute debounce (sleep <seconds>) from .github/workflows/cms-publish.yml
  // and ~3-5 min pipeline timing from admin/config.yml
  const cmsSleepMatch = /\bsleep\s+(\d+)\b/.exec(cmsPublishSrc);
  const cmsSleepSecs = cmsSleepMatch ? Number(cmsSleepMatch[1]) : 0;
  if (!cmsSleepMatch || cmsSleepSecs <= 0 || cmsSleepSecs % 60 !== 0) {
    fail(
      `Development guide parity (${cmsPublishPath} -> ${docPath})`,
      `could not locate positive whole-minute debounce ("sleep <seconds>") in ${cmsPublishPath}`
    );
    return;
  }
  const cmsDebounceMins = cmsSleepSecs / 60;
  if (!/3[–-]5\s*min\b/i.test(adminConfigSrc)) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate 3–5 min publish pipeline timing in ${adminConfigPath}`
    );
    return;
  }

  const topPagesMatch = /\bconst\s+TOP_PAGES\s*=\s*Object\.freeze\(\s*\[([\s\S]*?)\]\s*\)/.exec(
    siteMetadataSrc
  );
  const topPages = topPagesMatch
    ? [...topPagesMatch[1].matchAll(/["']([^"']+\.html)["']/g)].map((m) => m[1])
    : [];
  if (topPages.length === 0) {
    fail(
      `Development guide parity (${siteMetadataPath} -> ${docPath})`,
      `could not extract non-empty TOP_PAGES array from ${siteMetadataPath}`
    );
    return;
  }

  const quickStartSection = extractMarkdownSection(doc, /^### 1\. How to Edit\b/m, /^### 2\./m);
  const section2 = extractMarkdownSection(doc, /^## 2\./m, /^## 3\./m);
  const section5 = extractMarkdownSection(doc, /^## 5\./m, /^## 6\./m);
  const section6 = extractMarkdownSection(doc, /^## 6\./m, /^## 7\./m);
  const section12 = extractMarkdownSection(doc, /^## 12\./m, /^## 13\./m);
  const section15 = extractMarkdownSection(doc, /^## 15\./m, /^## \d+\./m);
  const section18 = extractMarkdownSection(doc, /^## 18\./m, /^## \d+\./m);
  const section19 = extractMarkdownSection(doc, /^## 19\./m, /^## \d+\./m);
  const section20 = extractMarkdownSection(doc, /^## 20\./m, /^## \d+\./m);
  if (!quickStartSection) {
    fail(
      `Development guide parity (${cmsPublishPath} -> ${docPath})`,
      `could not locate "### 1. How to Edit" section in ${docPath}`
    );
    return;
  }
  if (!section2) {
    fail(
      `Development guide parity (${siteMetadataPath} -> ${docPath})`,
      `could not locate Section 2 in ${docPath}`
    );
    return;
  }
  if (!section5 || !section6) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `could not locate Section 5 or Section 6 in ${docPath}`
    );
    return;
  }
  if (!section12) {
    fail(
      `Development guide parity (${minifyAssetsPath} -> ${docPath})`,
      `could not locate Section 12 in ${docPath}`
    );
    return;
  }
  if (!section15) {
    fail(
      `Development guide parity (${optimizeImagesPath} -> ${docPath})`,
      `could not locate Section 15 in ${docPath}`
    );
    return;
  }
  if (!section18) {
    fail(
      `Development guide parity (${shopHtmlPath} -> ${docPath})`,
      `could not locate Section 18 in ${docPath}`
    );
    return;
  }
  if (!section19) {
    fail(
      `Development guide parity (${buildPath} -> ${docPath})`,
      `could not locate Section 19 in ${docPath}`
    );
    return;
  }
  if (!section20) {
    fail(
      `Development guide parity (${cmsPublishPath} -> ${docPath})`,
      `could not locate Section 20 in ${docPath}`
    );
    return;
  }

  // Normalize single line-wraps within paragraphs so multi-line claims match reliably.
  const paragraphs = doc
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  let foundFailure = false;

  // 1) Retired hand-edit instructions on compiled products.json
  const handEditPatterns = [
    /\b(?:hand-?edit(?:ing)?|edit(?:ing)?\s+(?:the\s+[^.;]{0,40}\s+in\s+)?)`?[^`\s.;]*products\.json`?(?:\s+(?:directly|by\s+hand))?/i,
    /\bproducts\.json`?\s*,?\s*the\s+real,\s*canonical,\s*hand\/CMS-edited\b/i,
    /\bproducts\.json`?\s*\(the\s+canonical\s+source,\s*editable\s+by\s+hand\b/i,
    /\bproducts\.json`?\s*\(edit\s+directly,\s*or\s+via\s+\/admin\b/i,
    /\bproducts\.json\s+Canonical\s+catalog[^.\n]*edit\s+directly\b/i,
    /\bedits\s+the\s+real\s+`?[^`\s.;]*products\.json`?/i
  ];
  const negationPrefix = /\b(?:never|do\s+not|don't)\s+(?:hand-?edit|edit)\b/i;

  for (const para of paragraphs) {
    const sentences = para.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      if (!/products\.json/i.test(sentence)) continue;
      if (negationPrefix.test(sentence)) continue;
      for (const re of handEditPatterns) {
        const m = re.exec(sentence);
        if (m) {
          fail(
            `Development guide parity (${buildPath} -> ${docPath})`,
            `stale claim "${m[0]}" in ${docPath} contradicts loadCatalog() in ${buildPath} (compiled products.json must not be hand-edited)`
          );
          foundFailure = true;
          break;
        }
      }
      if (foundFailure) break;
    }
    if (foundFailure) break;
  }

  // 2) Retired Gmail address
  const gmailMatch = /y\.allternative\.living@gmail\.com/i.exec(doc);
  if (gmailMatch) {
    fail(
      `Development guide parity (${contactPath} -> ${docPath})`,
      `stale email "${gmailMatch[0]}" in ${docPath} contradicts hello@yallternativeliving.com in ${contactPath}`
    );
    foundFailure = true;
  }

  // 3) Retired blocked paid-Kit welcome email claim
  const kitBlockedRe =
    /automated\s+email\s+from\s+kit\.\s*blocked:\s*needs\s+a\s+paid\s+kit\s+plan|blocked:\s*needs\s+a\s+paid\s+kit\s+plan|automated\s+email\s+from\s+kit\.\s*blocked|kit['’]s\s+free\s+tier\s+does\s+not\s+include\s+sequences\s+or\s+visual\s+automations/i;
  for (const para of paragraphs) {
    const m = kitBlockedRe.exec(para);
    if (m) {
      fail(
        `Development guide parity (${retentionPath}, ${welcomeJsPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts POST /api/welcome-code in ${retentionPath} and ${welcomeJsPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 4) Retired shop.html Customer Reviews / #reviewForm claim
  const shopReviewRe =
    /`?shop\.html`?\s+has\s+a\s+"?customer\s+reviews"?\s+section|`?shop\.html`?[^.\n]{0,80}#reviewForm|#reviewForm[^.\n]{0,80}`?shop\.html`?/i;
  for (const para of paragraphs) {
    const m = shopReviewRe.exec(para);
    if (m) {
      fail(
        `Development guide parity (${reviewsHtmlPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts #reviewForm in ${reviewsHtmlPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 5) Retired D1 schema v8 attribution for orders table
  const ordersV8Re = /\borders\b[^.\n]{0,60}\bschema\s+v8\b|\bschema\s+v8\b[^.\n]{0,60}\borders\b/i;
  for (const para of paragraphs) {
    const m = ordersV8Re.exec(para);
    if (m) {
      fail(
        `Development guide parity (${migrationsPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts v9 orders migration in ${migrationsPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 6) Retired Page Wording / Global Site Assets & Configurations CMS menu
  const removedMenuMatch = /\bPage\s+Wording\b|Global\s+Site\s+Assets\s*&\s*Configurations/i.exec(
    doc
  );
  if (removedMenuMatch) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `stale menu "${removedMenuMatch[0]}" in ${docPath} contradicts widget: hidden Site Settings fields in ${adminConfigPath}`
    );
    foundFailure = true;
  }

  // 7) Retired pre-1.0 Sveltia CMS warning
  const pre1Match = /\bpre-1\.0\b/i.exec(doc);
  if (pre1Match) {
    fail(
      `Development guide parity (${adminIndexPath} -> ${docPath})`,
      `stale warning "${pre1Match[0]}" in ${docPath} contradicts pinned @sveltia/cms@${sveltiaPinMatch[1]}.x in ${adminIndexPath}`
    );
    foundFailure = true;
  }

  // 8) Gift card $10 preset regression and missing Send on / #giftDeliverOn coverage in Section 18
  const section18Norm = section18.replace(/\s+/g, " ");
  const giftPreset10Match = /preset\s+amounts?\s*\([^)]*\$10\b|\$10\s*,\s*\$25\b/i.exec(
    section18Norm
  );
  if (giftPreset10Match) {
    fail(
      `Development guide parity (${shopHtmlPath} -> ${docPath})`,
      `stale gift card preset "${giftPreset10Match[0]}" in ${docPath} Section 18 contradicts ${shopHtmlPath} (no data-amount="10" preset)`
    );
    foundFailure = true;
  }
  if (!/(?:#giftDeliverOn|\bdeliverOn\b|\bSend\s+on\b)/i.test(section18Norm)) {
    fail(
      `Development guide parity (${shopHtmlPath} -> ${docPath})`,
      `missing scheduled delivery coverage ("Send on" / #giftDeliverOn) in ${docPath} Section 18 required by ${shopHtmlPath}`
    );
    foundFailure = true;
  }

  // 9) JPEG/PNG-only image optimizer claims and missing .webp source coverage in Section 15
  const section15Norm = section15.replace(/\s+/g, " ");
  const jpegPngOnlyMatch =
    /\bSupports\s+JPEGs?\s+and\s+PNGs?\b(?!\s*,?\s*and\s+WebP)|\bDrop\s+the\s+new\s+\.jpg\s+or\s+\.png\b(?!\s*,|\s*or\s+\.webp)|\bonly\s+(?:JPEGs?|\.jpe?g)\s+and\s+(?:PNGs?|\.png)\b/i.exec(
      section15Norm
    );
  if (jpegPngOnlyMatch) {
    fail(
      `Development guide parity (${optimizeImagesPath} -> ${docPath})`,
      `stale format limit "${jpegPngOnlyMatch[0]}" in ${docPath} Section 15 contradicts webp support in SOURCE_EXT_RE in ${optimizeImagesPath}`
    );
    foundFailure = true;
  }
  if (!/\.webp\b/i.test(section15Norm)) {
    fail(
      `Development guide parity (${optimizeImagesPath} -> ${docPath})`,
      `missing ".webp" source format coverage in ${docPath} Section 15 required by SOURCE_EXT_RE in ${optimizeImagesPath}`
    );
    foundFailure = true;
  }

  // 10) Section 20 CMS labels, cms-auth/ Option A status, and cms-publish.yml 4-job flow
  const staleTokenLabelMatch = /\bSign\s+in\s+with\s+Token\b/i.exec(doc);
  if (staleTokenLabelMatch) {
    fail(
      `Development guide parity (${cmsLabelsPath} -> ${docPath})`,
      `stale label "${staleTokenLabelMatch[0]}" in ${docPath} contradicts "Sign In Using Access Token" in ${cmsLabelsPath}`
    );
    foundFailure = true;
  }

  const staleSocialLabelMatch = /\bSocial\s+Media\s+Feed\b/i.exec(doc);
  if (staleSocialLabelMatch) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `stale label "${staleSocialLabelMatch[0]}" in ${docPath} contradicts "Social Feed Backup" in ${adminConfigPath}`
    );
    foundFailure = true;
  }

  const section20Norm = section20.replace(/\s+/g, " ");
  const staleCmsAuthOptionBMatch =
    /cms-auth\/[^.]{0,160}\(Option\s+B\b|OAuth\s+login\s+popup\s*\(Option\s+B\)|just\s+needs\s+the\s+one-time\s+deploy/i.exec(
      section20Norm
    );
  if (staleCmsAuthOptionBMatch) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `stale cms-auth status "${staleCmsAuthOptionBMatch[0]}" in ${docPath} Section 20 contradicts already-deployed Option A Worker in ${adminConfigPath}`
    );
    foundFailure = true;
  }

  for (const jobName of requiredCmsPublishJobs) {
    if (!new RegExp(`\\b${jobName}\\b`).test(section20Norm)) {
      fail(
        `Development guide parity (${cmsPublishPath} -> ${docPath})`,
        `missing CMS Auto-Publisher job "${jobName}" in ${docPath} Section 20 required by ${cmsPublishPath}`
      );
      foundFailure = true;
    }
  }

  // 11) Section 19 Tawk.to empty-ID no-op loader contract (scripts/build-site-data.js)
  const section19Norm = section19.replace(/\s+/g, " ");
  const staleTawkOmittedMatch =
    /tawk\.to\s+script\s+is\s+(?:not\s+emitted|omitted)|does\s+not\s+emit\s+(?:the\s+)?tawk\.to\s+script/i.exec(
      section19Norm
    );
  if (staleTawkOmittedMatch) {
    fail(
      `Development guide parity (${buildPath} -> ${docPath})`,
      `stale claim "${staleTawkOmittedMatch[0]}" in ${docPath} Section 19 contradicts renderTawkChatHtml() empty-ID no-op loader in ${buildPath}`
    );
    foundFailure = true;
  }
  for (const [tokenLabel, tokenRe] of [
    ["renderTawkChatHtml", /\brenderTawkChatHtml\b/],
    ["propertyId", /\bpropertyId\b/],
    ["widgetId", /\bwidgetId\b/],
    ["no-op", /\bno-op\b/i],
    ["CSP hash", /\bCSP\b[^.\n]{0,60}\bhash\b/i]
  ]) {
    if (!tokenRe.test(section19Norm)) {
      fail(
        `Development guide parity (${buildPath} -> ${docPath})`,
        `missing "${tokenLabel}" explanation in ${docPath} Section 19 required by renderTawkChatHtml() in ${buildPath}`
      );
      foundFailure = true;
    }
  }

  // 12) Section 20 ALLOWED_DOMAINS parity with cms-auth/wrangler.toml
  if (!allowedDomains.includes("localhost")) {
    const staleLocalhostDomainMatch =
      /ALLOWED_DOMAINS[^.\n]{0,80}\([^)]*\blocalhost\b[^)]*\)|ALLOWED_DOMAINS\s*=\s*["']?[^"'\n]*\blocalhost\b|yallternativeliving\.com\s*,\s*localhost/i.exec(
        section20Norm
      );
    if (staleLocalhostDomainMatch) {
      fail(
        `Development guide parity (${cmsAuthWranglerPath} -> ${docPath})`,
        `stale ALLOWED_DOMAINS localhost entry "${staleLocalhostDomainMatch[0]}" in ${docPath} Section 20 contradicts ALLOWED_DOMAINS (${allowedDomains.join(",")}) in ${cmsAuthWranglerPath}`
      );
      foundFailure = true;
    }
  }
  for (const host of allowedDomains) {
    if (!section20Norm.includes(host)) {
      fail(
        `Development guide parity (${cmsAuthWranglerPath} -> ${docPath})`,
        `missing live ALLOWED_DOMAINS host "${host}" in ${docPath} Section 20 required by ${cmsAuthWranglerPath}`
      );
      foundFailure = true;
    }
  }

  // 13) Quick-Start publish timing parity (.github/workflows/cms-publish.yml & admin/config.yml)
  const quickStartNorm = quickStartSection.replace(/\s+/g, " ");
  const staleMinuteOrTwoMatch = /\bminute\s+or\s+two\b/i.exec(quickStartNorm);
  if (staleMinuteOrTwoMatch) {
    fail(
      `Development guide parity (${cmsPublishPath}, ${adminConfigPath} -> ${docPath})`,
      `stale publish latency "${staleMinuteOrTwoMatch[0]}" in ${docPath} contradicts ${cmsDebounceMins}-minute debounce (sleep ${cmsSleepSecs}) in ${cmsPublishPath} and 3–5 min pipeline in ${adminConfigPath}`
    );
    foundFailure = true;
  }
  const debounceTimingRe = new RegExp(
    `\\b${cmsDebounceMins}-minute\\b|\\bsleep\\s+${cmsSleepSecs}\\b`,
    "i"
  );
  if (!debounceTimingRe.test(quickStartNorm)) {
    fail(
      `Development guide parity (${cmsPublishPath} -> ${docPath})`,
      `missing ${cmsDebounceMins}-minute debounce timing ("${cmsDebounceMins}-minute" / "sleep ${cmsSleepSecs}") in ${docPath} Quick-Start Guide required by ${cmsPublishPath}`
    );
    foundFailure = true;
  }
  if (!/\b3[–-]5\s*minute/i.test(quickStartNorm)) {
    fail(
      `Development guide parity (${adminConfigPath} -> ${docPath})`,
      `missing 3–5 minute build/QA pipeline timing in ${docPath} Quick-Start Guide required by ${adminConfigPath}`
    );
    foundFailure = true;
  }

  // 14) Canonical / home links in Sections 5 & 6 (_redirects)
  const staleHeaderHrefMatch = /\bhref=["']\/?index\.html["']/i.exec(section5);
  if (staleHeaderHrefMatch) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `stale link "${staleHeaderHrefMatch[0]}" in ${docPath} Section 5 contradicts canonical "/" redirect in ${redirectsPath}`
    );
    foundFailure = true;
  }
  if (!/\bhref=["']\/["']/.test(section5)) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `missing canonical href="/" home link in ${docPath} Section 5 required by ${redirectsPath}`
    );
    foundFailure = true;
  }
  const section6Norm = section6.replace(/\s+/g, " ");
  const staleFooterPathMatch = /\(\s*`?\/index\.html`?\s*,/i.exec(section6Norm);
  if (staleFooterPathMatch) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `stale footer path "${staleFooterPathMatch[0]}" in ${docPath} Section 6 contradicts canonical "/" redirect in ${redirectsPath}`
    );
    foundFailure = true;
  }
  if (!/\(\s*`\/`\s*,/.test(section6Norm)) {
    fail(
      `Development guide parity (${redirectsPath} -> ${docPath})`,
      `missing canonical \`/\` root-absolute link example in ${docPath} Section 6 required by ${redirectsPath}`
    );
    foundFailure = true;
  }

  // 15) Asset minifier scope in Section 12 (scripts/minify-assets.js)
  const section12Norm = section12.replace(/\s+/g, " ");
  for (const dir of jsDirs) {
    const glob = `${dir}/*.js`;
    if (!section12Norm.includes(glob)) {
      fail(
        `Development guide parity (${minifyAssetsPath} -> ${docPath})`,
        `missing minified JS scope "${glob}" in ${docPath} Section 12 required by JS_DIRS in ${minifyAssetsPath}`
      );
      foundFailure = true;
    }
  }
  for (const dir of cssDirs) {
    const glob = `${dir}/*.css`;
    if (!section12Norm.includes(glob)) {
      fail(
        `Development guide parity (${minifyAssetsPath} -> ${docPath})`,
        `missing minified CSS scope "${glob}" in ${docPath} Section 12 required by CSS_DIRS in ${minifyAssetsPath}`
      );
      foundFailure = true;
    }
  }

  // 16) Live GiftCardLedger ephemeral Coupons in Section 18 (workers/checkout.js)
  const stalePromoCodeRedeemMatch =
    /redeems\s+a\s+gift\s+card\s+as\s+a\s+Stripe\s+Promotion\s+Code/i.exec(section18Norm);
  if (stalePromoCodeRedeemMatch) {
    fail(
      `Development guide parity (${checkoutWorkerPath} -> ${docPath})`,
      `stale claim "${stalePromoCodeRedeemMatch[0]}" in ${docPath} Section 18 contradicts GiftCardLedger ephemeral Coupons in ${checkoutWorkerPath}`
    );
    foundFailure = true;
  }
  const staleUnbuiltLedgerMatch = /it\s+means\s+a\s+balance-tracking\s+backend/i.exec(
    section18Norm
  );
  if (staleUnbuiltLedgerMatch) {
    fail(
      `Development guide parity (${checkoutWorkerPath} -> ${docPath})`,
      `stale unbuilt-ledger claim "${staleUnbuiltLedgerMatch[0]}" in ${docPath} Section 18 contradicts live GiftCardLedger Durable Object in ${checkoutWorkerPath}`
    );
    foundFailure = true;
  }
  for (const [tokenLabel, tokenRe] of [
    ["GiftCardLedger", /\bGiftCardLedger\b/],
    ["ephemeral Coupon", /\bephemeral\b[^.\n]{0,60}\bCoupon\b/i],
    ["single-use", /\bsingle-use\b/i]
  ]) {
    if (!tokenRe.test(section18Norm)) {
      fail(
        `Development guide parity (${checkoutWorkerPath} -> ${docPath})`,
        `missing "${tokenLabel}" documentation in ${docPath} Section 18 required by ${checkoutWorkerPath}`
      );
      foundFailure = true;
    }
  }

  // 17) Section 2 file tree covers all TOP_PAGES in scripts/lib/site-metadata.js
  const missingTopPages = topPages.filter(
    (page) => !new RegExp(`(^|\\s)${page.replace(/\./g, "\\.")}(\\s|$)`, "m").test(section2)
  );
  if (missingTopPages.length > 0) {
    fail(
      `Development guide parity (${siteMetadataPath} -> ${docPath})`,
      `missing TOP_PAGES entry/entries in ${docPath} Section 2: ${missingTopPages.join(", ")}`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Development guide parity: ${docPath} matches catalog, ${topPages.length} TOP_PAGES, welcome-code, review, contact, D1 schema v9, CMS settings/labels/publish, debounce timing, canonical /, minifier scope, GiftCardLedger ephemeral Coupons, ALLOWED_DOMAINS, renderTawkChatHtml, gift card, and image optimizer contracts`
  );
}

/**
 * 11. Project i18n architecture parity: verifies that `PROJECT.md` does not
 *     reintroduce retired claims that `locales/en.js` loads on demand, that
 *     `assets/js/main.js` injects only two scripts, that `data-i18n` is
 *     unused in shipped markup, or that `workers/checkout.js` passes no
 *     `locale` to Stripe Checkout.
 */
function checkProjectI18nParity(root, { ok, fail }) {
  const docPath = "PROJECT.md";
  const mainPath = "assets/js/main.js";
  const cartPath = "assets/js/cart.js";
  const cartCheckoutPath = "assets/js/cart-checkout.js";
  const checkoutPath = "workers/checkout.js";
  const translatorPath = "assets/js/translator.js";
  const translatorMenuPath = "assets/js/translator-menu.js";
  const translatorEnginePath = "assets/js/translator-engine.js";

  const doc = readRel(root, docPath, { fail });
  const mainSrc = readRel(root, mainPath, { fail });
  const cartSrc = readRel(root, cartPath, { fail });
  const cartCheckoutAbs = path.join(root, cartCheckoutPath);
  const cartCheckoutSrc = fs.existsSync(cartCheckoutAbs)
    ? fs.readFileSync(cartCheckoutAbs, "utf8")
    : "";
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const translatorSrc = readRel(root, translatorPath, { fail });
  const translatorMenuSrc = readRel(root, translatorMenuPath, { fail });
  const translatorEngineSrc = readRel(root, translatorEnginePath, { fail });
  if (
    doc === null ||
    mainSrc === null ||
    cartSrc === null ||
    checkoutSrc === null ||
    translatorSrc === null ||
    translatorMenuSrc === null ||
    translatorEngineSrc === null
  ) {
    return;
  }

  // Non-vacuous source contract assertions on translator.js, translator-menu.js & translator-engine.js
  if (
    !/document\.documentElement\.setAttribute\(\s*["']lang["']\s*,\s*target\s*\)/.test(
      translatorMenuSrc
    )
  ) {
    fail(
      `Project i18n parity (${translatorMenuPath} -> ${docPath})`,
      `could not locate document.documentElement.setAttribute("lang", target) contract in ${translatorMenuPath}`
    );
    return;
  }
  if (!translatorEngineSrc.includes("en-index.js")) {
    fail(
      `Project i18n parity (${translatorEnginePath} -> ${docPath})`,
      `could not locate en-index.js on-demand reverse-lookup contract in ${translatorEnginePath}`
    );
    return;
  }
  if (
    !translatorMenuSrc.includes("locales-data.js") ||
    !translatorSrc.includes("translator-menu.js") ||
    !translatorSrc.includes("translator-engine.js")
  ) {
    fail(
      `Project i18n parity (${translatorPath} -> ${docPath})`,
      `could not locate lazy locales-data.js / translator-menu.js / translator-engine.js loader contract in ${translatorPath} and ${translatorMenuPath}`
    );
    return;
  }

  // Non-vacuous source contract assertions on assets/js/main.js
  const eagerScripts = [
    ["/locales/en.js", /\/locales\/en\.js[\s\S]{0,160}\.async\s*=\s*false/],
    ["translator.js", /translator\.js[\s\S]{0,160}\.async\s*=\s*false/]
  ];
  for (const [label, re] of eagerScripts) {
    if (!re.test(mainSrc)) {
      fail(
        `Project i18n parity (${mainPath} -> ${docPath})`,
        `could not locate eager .async = false injection for ${label} in ${mainPath}`
      );
      return;
    }
  }
  if (/\/assets\/js\/locales-data\.js/.test(mainSrc)) {
    fail(
      `Project i18n parity (${mainPath} -> ${docPath})`,
      `${mainPath} must not eagerly inject locales-data.js (deferred to ${translatorPath})`
    );
    return;
  }

  // Non-vacuous source contract assertions on assets/js/cart-checkout.js & workers/checkout.js
  if (!/\blocale\s*:\s*checkoutLocale\s*\(\s*\)/.test(cartSrc + "\n" + cartCheckoutSrc)) {
    fail(
      `Project i18n parity (${cartCheckoutPath} -> ${docPath})`,
      `could not locate locale: checkoutLocale() payload contract in ${cartPath} or ${cartCheckoutPath}`
    );
    return;
  }
  const checkoutLocaleContracts = [
    ["CHECKOUT_LOCALES", /\bconst\s+CHECKOUT_LOCALES\s*=\s*new\s+Set\s*\(/],
    [
      "STRIPE_LOCALES (es -> es-419, pt -> pt-BR)",
      /\bconst\s+STRIPE_LOCALES\s*=\s*\{[^}]*\bes\s*:\s*["']es-419["'][^}]*\bpt\s*:\s*["']pt-BR["']/
    ],
    [
      'params.append("locale", checkoutLocale)',
      /params\.append\(\s*["']locale["']\s*,\s*checkoutLocale\s*\)/
    ]
  ];
  for (const [label, re] of checkoutLocaleContracts) {
    if (!re.test(checkoutSrc)) {
      fail(
        `Project i18n parity (${checkoutPath} -> ${docPath})`,
        `could not locate ${label} contract in ${checkoutPath}`
      );
      return;
    }
  }

  // Non-vacuous source contract assertion on shipped HTML data-i18n attributes
  const htmlCandidates = ["faq.html", "reviews.html", "thank-you.html"];
  const productsDir = path.join(root, "products");
  if (fs.existsSync(productsDir)) {
    for (const f of fs.readdirSync(productsDir).sort()) {
      if (f.endsWith(".html")) htmlCandidates.push(`products/${f}`);
    }
  }
  let totalDataI18n = 0;
  let filesWithDataI18n = 0;
  for (const rel of htmlCandidates) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const html = fs.readFileSync(full, "utf8");
    const matches = html.match(/\bdata-i18n=/g);
    if (matches && matches.length) {
      totalDataI18n += matches.length;
      filesWithDataI18n++;
    }
  }
  if (totalDataI18n === 0) {
    fail(
      `Project i18n parity (faq.html, reviews.html, products/*.html -> ${docPath})`,
      `found 0 data-i18n attributes across shipped HTML files`
    );
    return;
  }

  const paragraphs = doc
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  let foundFailure = false;

  // 1a) Retired on-demand English dictionary claim
  const onDemandEnRe =
    /avoids\s+parsing\s+translation\s+tables\s+on\s+every\s+english\s+page\s+view|one\s+on-demand\s+file\s+per\s+dictionary[\s\S]{0,200}locales\/\{en,es\}\.js/i;
  for (const para of paragraphs) {
    const m = onDemandEnRe.exec(para);
    if (m) {
      fail(
        `Project i18n parity (${mainPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts eager locales/en.js and translator.js loading in ${mainPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 1b) Retired eager three-script (locales-data.js) injection claim
  const staleThreeScriptRe =
    /`?assets\/js\/main\.js`?\s+(?:eagerly\s+)?injects\s+(?:all\s+three\s+scripts|both\s+scripts)/i;
  for (const para of paragraphs) {
    const m = staleThreeScriptRe.exec(para);
    if (m) {
      fail(
        `Project i18n parity (${mainPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts eager locales/en.js + translator.js injection (with lazy locales-data.js + translator-engine.js) in ${mainPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 2) Retired unused data-i18n claim
  const unusedDataI18nRe =
    /`?data-i18n`?\s+is\s+(?:not|never)\s+used\s+in\s+(?:the\s+)?shipped\s+markup/i;
  for (const para of paragraphs) {
    const m = unusedDataI18nRe.exec(para);
    if (m) {
      fail(
        `Project i18n parity (faq.html, reviews.html, products/*.html -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts active data-i18n attributes (${totalDataI18n} across ${filesWithDataI18n} shipped HTML files)`
      );
      foundFailure = true;
      break;
    }
  }

  // 3) Retired Stripe Checkout no-locale claim & positive locale-forwarding contract
  const staleCheckoutLocaleRe =
    /with\s+no\s+`?locale`?\s+passed|checkout\s+strings\s+are\s+out\s+of\s+reach/i;
  for (const para of paragraphs) {
    const m = staleCheckoutLocaleRe.exec(para);
    if (m) {
      fail(
        `Project i18n parity (${cartPath}, ${checkoutPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts locale forwarding in ${cartPath} and CHECKOUT_LOCALES/STRIPE_LOCALES in ${checkoutPath}`
      );
      foundFailure = true;
      break;
    }
  }
  const requiredCheckoutTokens = ["CHECKOUT_LOCALES", "STRIPE_LOCALES", "es-419", "pt-BR"];
  const missingCheckoutTokens = requiredCheckoutTokens.filter((token) => !doc.includes(token));
  if (missingCheckoutTokens.length) {
    fail(
      `Project i18n parity (${cartPath}, ${checkoutPath} -> ${docPath})`,
      `missing ${missingCheckoutTokens.join(", ")} in ${docPath} (live Stripe Checkout locale forwarding contract in ${cartPath} and ${checkoutPath})`
    );
    foundFailure = true;
  }

  // 4) Retired <html lang> stays "en" claim
  const staleHtmlLangRe = /`?(?:<html\s+lang>|html\[lang\])`?\s+stays\s+`?"?en"?`?/i;
  for (const para of paragraphs) {
    const m = staleHtmlLangRe.exec(para);
    if (m) {
      fail(
        `Project i18n parity (${translatorPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts document.documentElement.setAttribute("lang", target) in ${translatorPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 5) Require on-demand en-index.js reverse-lookup index documentation
  if (!doc.includes("en-index.js")) {
    fail(
      `Project i18n parity (${translatorPath} -> ${docPath})`,
      `missing en-index.js in ${docPath} (live on-demand reverse-lookup index in ${translatorPath})`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Project i18n parity: ${docPath} matches eager en.js loading in ${mainPath}, on-demand en-index.js and html[lang] sync in ${translatorPath}, active data-i18n markup, and Stripe Checkout locale forwarding in ${cartPath} and ${checkoutPath}`
  );
}

/**
 * 12. Test infrastructure parity: verifies that `TEST_INFRA.md` does not
 *     reintroduce retired claims contradicting `translator-lazy-locales.browser.test.js`
 *     Scenario 1, `i18n-new-strings.js` CMS-owned orphan pruning, Spanish
 *     localization of `search.medicalNoteLede`, empty `QUERY_SIDE_BLOCKED_BY_BUILD_ONLY`
 *     in `scripts/search-enrich.test.js`, or the 0-hit live-catalogue canary in
 *     `scripts/claims-review.test.js`.
 *
 *     Reads ONLY code/test/compiled-locale files (never live CMS JSON).
 */
function checkTestInfraParity(root, { ok, fail }) {
  const docPath = "TEST_INFRA.md";
  const lazyTestPath = "scripts/translator-lazy-locales.browser.test.js";
  const i18nNewPath = "scripts/i18n-new-strings.js";
  const mainPath = "assets/js/medical-query-router.js";
  const esLocalePath = "assets/js/locales/es.js";
  const searchEnrichTestPath = "scripts/search-enrich.test.js";
  const claimsReviewTestPath = "scripts/claims-review.test.js";
  const translatorPath = "assets/js/translator-menu.js";
  const translatorTestPath = "scripts/translator.test.js";

  const doc = readRel(root, docPath, { fail });
  const lazyTestSrc = readRel(root, lazyTestPath, { fail });
  const i18nNewSrc = readRel(root, i18nNewPath, { fail });
  const mainSrc = readRel(root, mainPath, { fail });
  const esLocaleSrc = readRel(root, esLocalePath, { fail });
  const searchEnrichTestSrc = readRel(root, searchEnrichTestPath, { fail });
  const claimsReviewTestSrc = readRel(root, claimsReviewTestPath, { fail });
  const translatorSrc = readRel(root, translatorPath, { fail });
  const translatorTestSrc = readRel(root, translatorTestPath, { fail });
  if (
    doc === null ||
    lazyTestSrc === null ||
    i18nNewSrc === null ||
    mainSrc === null ||
    esLocaleSrc === null ||
    searchEnrichTestSrc === null ||
    claimsReviewTestSrc === null ||
    translatorSrc === null ||
    translatorTestSrc === null
  ) {
    return;
  }

  // Non-vacuous source contract assertions
  if (
    !/document\.documentElement\.setAttribute\(\s*["']lang["']\s*,\s*target\s*\)/.test(
      translatorSrc
    )
  ) {
    fail(
      `Test infra parity (${translatorPath} -> ${docPath})`,
      `could not locate document.documentElement.setAttribute("lang", target) contract in ${translatorPath}`
    );
    return;
  }
  if (
    !/mockDocument\.documentElement\.getAttribute\(\s*["']lang["']\s*\)\s*,\s*["']es["']/.test(
      translatorTestSrc
    )
  ) {
    fail(
      `Test infra parity (${translatorTestPath} -> ${docPath})`,
      `could not locate lang="es" assertion on mockDocument.documentElement in ${translatorTestPath}`
    );
    return;
  }
  if (
    !/localeRequests\.length\s*===\s*1\s*&&\s*localeRequests\[0\]\s*===\s*["']en["']/.test(
      lazyTestSrc
    ) ||
    !/registry\.length\s*===\s*1\s*&&\s*registry\[0\]\s*===\s*["']en["']/.test(lazyTestSrc)
  ) {
    fail(
      `Test infra parity (${lazyTestPath} -> ${docPath})`,
      `could not locate Scenario 1 en-only assertions in ${lazyTestPath}`
    );
    return;
  }
  if (
    !/\bfunction\s+prunableOrphans\s*\(/.test(i18nNewSrc) ||
    !/\bfunction\s+applyWrite\s*\(/.test(i18nNewSrc) ||
    !/\bwithoutKeys\s*\(/.test(i18nNewSrc)
  ) {
    fail(
      `Test infra parity (${i18nNewPath} -> ${docPath})`,
      `could not locate prunableOrphans()/applyWrite() pruning contract in ${i18nNewPath}`
    );
    return;
  }
  if (!/data-i18n=["']search\.medicalNoteLede["']/.test(mainSrc)) {
    fail(
      `Test infra parity (${mainPath} -> ${docPath})`,
      `could not locate data-i18n="search.medicalNoteLede" in ${mainPath}`
    );
    return;
  }
  let esMedicalNoteLede;
  try {
    const esAbs = path.join(root, esLocalePath);
    const enAbs = path.join(root, "assets/js/locales/en.js");
    const enIdxAbs = path.join(root, "assets/js/locales/en-index.js");
    [esAbs, enAbs, enIdxAbs].forEach((p) => {
      try {
        delete require.cache[require.resolve(p)];
      } catch {
        // ignore if not yet cached
      }
    });
    const esDoc = require(esAbs);
    esMedicalNoteLede =
      (esDoc && esDoc.phrases && typeof esDoc.phrases["search.medicalNoteLede"] === "string"
        ? esDoc.phrases["search.medicalNoteLede"].trim()
        : "") || "";
  } catch {
    esMedicalNoteLede = "";
  }
  if (!esMedicalNoteLede) {
    fail(
      `Test infra parity (${esLocalePath} -> ${docPath})`,
      `could not locate Spanish translation for search.medicalNoteLede in ${esLocalePath}`
    );
    return;
  }
  if (
    !/assertDeep\(\s*rules\.QUERY_SIDE_BLOCKED_BY_BUILD_ONLY\s*,\s*\[\s*\]/.test(
      searchEnrichTestSrc
    )
  ) {
    fail(
      `Test infra parity (${searchEnrichTestPath} -> ${docPath})`,
      `could not locate QUERY_SIDE_BLOCKED_BY_BUILD_ONLY [] assertion in ${searchEnrichTestPath}`
    );
    return;
  }
  if (!/assertEqual\(\s*liveHits\.length\s*,\s*0\b/.test(claimsReviewTestSrc)) {
    fail(
      `Test infra parity (${claimsReviewTestPath} -> ${docPath})`,
      `could not locate liveHits.length === 0 canary assertion in ${claimsReviewTestPath}`
    );
    return;
  }

  const paragraphs = doc
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  let foundFailure = false;

  // 1) Retired Scenario 1 no-locale / empty-registry claim
  const lazyStaleRe =
    /english\s+visit\s+requests\s+no\s+`?\/assets\/js\/locales\/\*\.js`?|leaves\s+the\s+registry\s+empty/i;
  for (const para of paragraphs) {
    const m = lazyStaleRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${lazyTestPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts Scenario 1 (en fetched alone, en in window.YL_LOCALES) in ${lazyTestPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 2) Retired i18n:new never-deletes orphan claim
  const orphanStaleRe =
    /reported\s+only\.\s*nothing\s+is\s+ever\s+deleted|nothing\s+is\s+ever\s+deleted/i;
  for (const para of paragraphs) {
    if (!/\borphaned\b|i18n:new|i18n-new-strings/i.test(para)) continue;
    const m = orphanStaleRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${i18nNewPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts prunableOrphans()/applyWrite() CMS-owned orphan pruning in ${i18nNewPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 3) Retired English-only / no-dictionary-key medical-query note claim
  const medicalStaleRe =
    /the\s+note\s+is\s+english\s+in\s+both\s+shipped\s+locales|has\s+\*{0,2}no\s+dictionary\s+key\*{0,2}/i;
  for (const para of paragraphs) {
    const m = medicalStaleRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${mainPath}, ${esLocalePath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts localized search.medicalNoteLede in ${mainPath} and ${esLocalePath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 4) Retired TODO(legal-brief) / 3-word QUERY_SIDE_BLOCKED_BY_BUILD_ONLY claim
  const legalBriefStaleRe =
    /(?:^|\s)#{1,6}\s+TODO\(legal-brief\)|TODO\(legal-brief\)\s*:\s*where\s+the\s+build\s+and\s+the\s+policy\s+currently\s+disagree|pins\s+it\s+at\s+exactly\s+those\s+three\s+words/i;
  for (const para of paragraphs) {
    const m = legalBriefStaleRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${searchEnrichTestPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts empty QUERY_SIDE_BLOCKED_BY_BUILD_ONLY ([]) in ${searchEnrichTestPath}`
      );
      foundFailure = true;
      break;
    }
  }
  const hasEmptyBuildOnlyDoc = paragraphs.some(
    (p) =>
      p.includes("QUERY_SIDE_BLOCKED_BY_BUILD_ONLY") &&
      p.includes("[]") &&
      p.includes("MEDICAL_QUERY_TERMS")
  );
  if (!hasEmptyBuildOnlyDoc) {
    fail(
      `Test infra parity (${searchEnrichTestPath} -> ${docPath})`,
      `missing QUERY_SIDE_BLOCKED_BY_BUILD_ONLY [] / MEDICAL_QUERY_TERMS reconciliation in ${docPath} (live contract in ${searchEnrichTestPath})`
    );
    foundFailure = true;
  }

  // 5) Retired 1-hit live-catalogue canary claim
  const canaryStaleRe =
    /asserts\s+that\s+\*{0,2}exactly\s+one\*{0,2}\s+string[\s\S]{0,120}trips\s+a\s+new\s+category/i;
  for (const para of paragraphs) {
    const m = canaryStaleRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${claimsReviewTestPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts 0-hit live-catalogue canary (liveHits.length === 0) in ${claimsReviewTestPath}`
      );
      foundFailure = true;
      break;
    }
  }
  const hasZeroHitCanaryDoc = paragraphs.some(
    (p) => /live-catalogue\s+canary/i.test(p) && /asserts\s+`?0`?\s+live\s+hits/i.test(p)
  );
  if (!hasZeroHitCanaryDoc) {
    fail(
      `Test infra parity (${claimsReviewTestPath} -> ${docPath})`,
      `missing 0-hit live-catalogue canary ("asserts 0 live hits") in ${docPath} (live contract in ${claimsReviewTestPath})`
    );
    foundFailure = true;
  }

  // 6) Retired <html lang> stays "en" claim
  const staleHtmlLangRe = /`?(?:<html\s+lang>|html\[lang\])`?\s+stays\s+`?"?en"?`?/i;
  for (const para of paragraphs) {
    const m = staleHtmlLangRe.exec(para);
    if (m) {
      fail(
        `Test infra parity (${translatorPath}, ${translatorTestPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts html[lang] = "es" contract in ${translatorPath} and ${translatorTestPath}`
      );
      foundFailure = true;
      break;
    }
  }

  if (foundFailure) return;

  ok(
    `Test infra parity: ${docPath} matches html[lang] = "es" contract, lazy-locale Scenario 1, CMS orphan pruning, localized search.medicalNoteLede, empty QUERY_SIDE_BLOCKED_BY_BUILD_ONLY, and 0-hit live-catalogue canary`
  );
}

/**
 * 13. Accessibility gate documentation parity: verifies that `AGENTS.md`
 *     `### Accessibility Gate` documents `admin/index.html`, `PAGE_SKIP_RULES`,
 *     bounded `domcontentloaded` loading, and `assertZoomableViewport()` from
 *     `scripts/a11y-check.js`.
 */
function checkA11yGateDocParity(root, { ok, fail }) {
  const docPath = "AGENTS.md";
  const a11yPath = "scripts/a11y-check.js";

  const doc = readRel(root, docPath, { fail });
  const a11ySrc = readRel(root, a11yPath, { fail });
  if (doc === null || a11ySrc === null) return;

  // Non-vacuous source contract assertions on scripts/a11y-check.js
  const sourceContracts = [
    ["admin/index.html", /["']admin\/index\.html["']/],
    ["PAGE_SKIP_RULES", /\bconst\s+PAGE_SKIP_RULES\b/],
    ["domcontentloaded", /waitUntil:\s*["']domcontentloaded["']/],
    ["assertZoomableViewport()", /\bfunction\s+assertZoomableViewport\s*\(/]
  ];
  for (const [token, re] of sourceContracts) {
    if (!re.test(a11ySrc)) {
      fail(
        `Accessibility gate doc parity (${a11yPath} -> ${docPath})`,
        `could not locate ${token} contract in ${a11yPath}`
      );
      return;
    }
  }

  // Extract ### Accessibility Gate section from AGENTS.md
  const headingMatch = /^###\s+Accessibility Gate\s*$/m.exec(doc);
  if (!headingMatch) {
    fail(
      `Accessibility gate doc parity (${a11yPath} -> ${docPath})`,
      `could not locate ### Accessibility Gate section in ${docPath}`
    );
    return;
  }
  const afterHeading = doc.slice(headingMatch.index + headingMatch[0].length);
  const nextHeading = /\r?\n#{2,3}\s+/.exec(afterHeading);
  const section = (nextHeading ? afterHeading.slice(0, nextHeading.index) : afterHeading).trim();
  if (!section) {
    fail(
      `Accessibility gate doc parity (${a11yPath} -> ${docPath})`,
      `empty ### Accessibility Gate section in ${docPath}`
    );
    return;
  }

  const requiredTokens = [
    "admin/index.html",
    "PAGE_SKIP_RULES",
    "domcontentloaded",
    "assertZoomableViewport()"
  ];
  const missing = requiredTokens.filter((token) => !section.includes(token));
  if (missing.length) {
    fail(
      `Accessibility gate doc parity (${a11yPath} -> ${docPath})`,
      `missing ${missing.join(", ")} in ${docPath} ### Accessibility Gate section (live contract in ${a11yPath})`
    );
    return;
  }

  ok(
    `Accessibility gate doc parity: ${docPath} documents admin/index.html, PAGE_SKIP_RULES, domcontentloaded, and assertZoomableViewport() from ${a11yPath}`
  );
}

/**
 * 14. Gift card ledger RPC parity: every method in `RPC_METHODS` in
 *     `workers/state/gift-card-ledger.js` vs the `gift-card-ledger.js` API
 *     snippet in `workers/state/README.md`.
 */
function checkGiftCardLedgerRpcParity(root, { ok, fail }) {
  const srcPath = "workers/state/gift-card-ledger.js";
  const docPath = "workers/state/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const cleanSrc = stripJsComments(src);
  const rpcDecl = /\bconst\s+RPC_METHODS\s*=\s*new\s+Set\s*\(\s*\[/.exec(cleanSrc);
  if (!rpcDecl) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `could not locate RPC_METHODS Set in ${srcPath}`
    );
    return;
  }
  const bracketIdx = rpcDecl.index + rpcDecl[0].length - 1;
  const block = extractBalancedBlock(cleanSrc, bracketIdx, "[", "]");
  if (!block) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `could not extract RPC_METHODS array body in ${srcPath}`
    );
    return;
  }

  const liveMethods = new Set();
  const strRe = /["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g;
  let m;
  while ((m = strRe.exec(block)) !== null) {
    liveMethods.add(m[1]);
  }
  if (liveMethods.size === 0) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `extracted 0 RPC_METHODS from ${srcPath}`
    );
    return;
  }

  const section = extractMarkdownSection(doc, /^## `gift-card-ledger\.js`(?:\s|$)/m, /^## /m);
  if (!section) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `could not locate \`## \`gift-card-ledger.js\`\` section in ${docPath}`
    );
    return;
  }
  const codeBlockMatch = /```js\b[\s\S]*?```/.exec(section);
  if (!codeBlockMatch) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `could not locate js API snippet in \`gift-card-ledger.js\` section of ${docPath}`
    );
    return;
  }

  const docMethods = new Set();
  const callRe = /\bcard\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  while ((m = callRe.exec(codeBlockMatch[0])) !== null) {
    docMethods.add(m[1]);
  }
  if (docMethods.size === 0) {
    fail(
      `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
      `extracted 0 documented card.<method>() calls in ${docPath}`
    );
    return;
  }

  const missingInDoc = [...liveMethods].filter((k) => !docMethods.has(k)).sort();
  const staleInDoc = [...docMethods].filter((k) => !liveMethods.has(k)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      fail(
        `Gift card ledger RPC parity (${srcPath} -> ${docPath})`,
        `undocumented RPC method(s) from ${srcPath} missing in ${docPath}: ${missingInDoc.join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `Gift card ledger RPC parity (${docPath} -> ${srcPath})`,
        `stale RPC method(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.join(", ")}`
      );
    }
    return;
  }

  ok(
    `Gift card ledger RPC parity: all ${liveMethods.size} RPC_METHODS in ${srcPath} match ${docPath}`
  );
}

/**
 * 15. Gift card deliveries export parity: every exported symbol in
 *     `workers/state/gift-card-deliveries.js` vs the `Key exports` list in
 *     `workers/state/README.md`.
 */
function checkGiftCardDeliveriesExportParity(root, { ok, fail }) {
  const srcPath = "workers/state/gift-card-deliveries.js";
  const docPath = "workers/state/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const cleanSrc = stripJsComments(src);
  const liveExports = new Set();
  const exportRe =
    /^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm;
  let m;
  while ((m = exportRe.exec(cleanSrc)) !== null) {
    liveExports.add(m[1]);
  }
  if (liveExports.size === 0) {
    fail(
      `Gift card deliveries export parity (${srcPath} -> ${docPath})`,
      `extracted 0 exported symbols from ${srcPath}`
    );
    return;
  }

  const section = extractMarkdownSection(doc, /^## `gift-card-deliveries\.js`(?:\s|$)/m, /^## /m);
  if (!section) {
    fail(
      `Gift card deliveries export parity (${srcPath} -> ${docPath})`,
      `could not locate \`## \`gift-card-deliveries.js\`\` section in ${docPath}`
    );
    return;
  }
  const keyExportsMatch = /- \*\*Key exports:\*\*([\s\S]*?)(?:\n- \*\*|\n\n|$)/.exec(section);
  if (!keyExportsMatch) {
    fail(
      `Gift card deliveries export parity (${srcPath} -> ${docPath})`,
      `could not locate \`Key exports\` list in \`gift-card-deliveries.js\` section of ${docPath}`
    );
    return;
  }

  const strippedExportsText = keyExportsMatch[1].replace(/\([^)]*\)/g, "");
  const docExports = new Set();
  const tokenRe = /`([A-Za-z_$][A-Za-z0-9_$]*)`/g;
  while ((m = tokenRe.exec(strippedExportsText)) !== null) {
    docExports.add(m[1]);
  }
  if (docExports.size === 0) {
    fail(
      `Gift card deliveries export parity (${srcPath} -> ${docPath})`,
      `extracted 0 documented exports from \`gift-card-deliveries.js\` section of ${docPath}`
    );
    return;
  }

  const missingInDoc = [...liveExports].filter((k) => !docExports.has(k)).sort();
  const staleInDoc = [...docExports].filter((k) => !liveExports.has(k)).sort();

  if (missingInDoc.length || staleInDoc.length) {
    if (missingInDoc.length) {
      fail(
        `Gift card deliveries export parity (${srcPath} -> ${docPath})`,
        `undocumented export(s) from ${srcPath} missing in ${docPath}: ${missingInDoc.join(", ")}`
      );
    }
    if (staleInDoc.length) {
      fail(
        `Gift card deliveries export parity (${docPath} -> ${srcPath})`,
        `stale export(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.join(", ")}`
      );
    }
    return;
  }

  ok(
    `Gift card deliveries export parity: all ${liveExports.size} exports in ${srcPath} match ${docPath}`
  );
}

/**
 * 16. State layer refund, async-hold, cart-recovery, and hosted-checkout
 *     recovery/promo-code contract parity: verifies `docs/STATE-LAYER.md`
 *     against `workers/routes/stripe-webhook.js`,
 *     `workers/routes/retention-emails.js`, and `workers/checkout.js`.
 */
function checkStateLayerContractParity(root, { ok, fail }) {
  const docPath = "docs/STATE-LAYER.md";
  const webhookPath = "workers/routes/stripe-webhook.js";
  const retentionEmailsPath = "workers/routes/retention-emails.js";
  const checkoutPath = "workers/checkout.js";

  const doc = readRel(root, docPath, { fail });
  const webhookSrc = readRel(root, webhookPath, { fail });
  const retentionEmailsSrc = readRel(root, retentionEmailsPath, { fail });
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  if (doc === null || webhookSrc === null || retentionEmailsSrc === null || checkoutSrc === null) {
    return;
  }

  // Non-vacuous source contract assertions before scanning docs/STATE-LAYER.md.
  if (
    !/\bfullyRefunded\b/.test(webhookSrc) ||
    !/restoredCents\s*:\s*0\b/.test(webhookSrc) ||
    !/\brevokePurchasedGiftCards\s*\(/.test(webhookSrc)
  ) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `could not locate fullyRefunded / restoredCents: 0 / revokePurchasedGiftCards contract in ${webhookPath}`
    );
    return;
  }
  if (!/\.extend\s*\([\s\S]{0,160}ASYNC_PAYMENT_HOLD_MS/.test(webhookSrc)) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `could not locate async-payment extend() / ASYNC_PAYMENT_HOLD_MS contract in ${webhookPath}`
    );
    return;
  }
  if (
    !/session\.metadata\.recovery_cart\b/.test(retentionEmailsSrc) ||
    !/\/shop\.html\?cart=/.test(retentionEmailsSrc) ||
    !/&recovery=1\b/.test(retentionEmailsSrc)
  ) {
    fail(
      `State layer contract parity (${retentionEmailsPath} -> ${docPath})`,
      `could not locate session.metadata.recovery_cart / /shop.html?cart=...&recovery=1 contract in ${retentionEmailsPath}`
    );
    return;
  }
  const cleanCheckoutSrc = stripJsComments(checkoutSrc);
  if (/\ballow_promotion_codes\b/.test(cleanCheckoutSrc)) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `unexpected "allow_promotion_codes" found in ${checkoutPath}; update ${docPath} and parity check if Stripe hosted promo codes were intentionally re-enabled`
    );
    return;
  }
  const recoveryMatch = /\bconst\s+allowHostedRecovery\s*=\s*([\s\S]*?);/.exec(cleanCheckoutSrc);
  const recoveryConditions = recoveryMatch
    ? recoveryMatch[1]
        .split("&&")
        .map((part) => part.replace(/\s+/g, " ").trim())
        .filter(Boolean)
    : [];
  if (
    recoveryConditions.length === 0 ||
    !/params\.append\(\s*["']after_expiration\[recovery\]\[enabled\]["']\s*,\s*["']true["']\s*\)/.test(
      cleanCheckoutSrc
    )
  ) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `could not extract allowHostedRecovery conditions and after_expiration[recovery][enabled]=true from ${checkoutPath}`
    );
    return;
  }

  let foundFailure = false;

  // 1) Refund contract: reject retired min(applied, refunded) claim and require full-refund / 0-cent partial-refund rules.
  const staleMinRefundMatch = /min\s*\(\s*applied\s*,\s*refunded\s*\)/i.exec(doc);
  if (staleMinRefundMatch) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `stale refund claim "${staleMinRefundMatch[0]}" in ${docPath} contradicts partial-refund restoredCents: 0 in ${webhookPath}`
    );
    foundFailure = true;
  }
  if (!/\brevokePurchasedGiftCards\b/.test(doc)) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `missing token "revokePurchasedGiftCards" in ${docPath} required by ${webhookPath}`
    );
    foundFailure = true;
  }
  if (!/partial\s+refunds?\s+restore\s+`?0`?\s+cents/i.test(doc)) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `missing partial-refund "0 cents" rule in ${docPath} required by ${webhookPath}`
    );
    foundFailure = true;
  }

  // 2) Async-payment hold contract: require 14-day extension via extend().
  if (!/\b14\s*days?\b/i.test(doc) || !/\bextend\(\)/.test(doc)) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      `missing 14-day async-payment hold "extend()" contract in ${docPath} required by ${webhookPath}`
    );
    foundFailure = true;
  }

  // 3) Recovery contract: require metadata.recovery_cart and /shop.html?cart=...&recovery=1 fallback.
  if (!/\bmetadata\.recovery_cart\b/.test(doc)) {
    fail(
      `State layer contract parity (${retentionEmailsPath} -> ${docPath})`,
      `missing token "metadata.recovery_cart" in ${docPath} required by ${retentionEmailsPath}`
    );
    foundFailure = true;
  }
  if (!/\/shop\.html\?cart=[^`\s)]*&recovery=1/.test(doc)) {
    fail(
      `State layer contract parity (${retentionEmailsPath} -> ${docPath})`,
      `missing token "/shop.html?cart=...&recovery=1" fallback in ${docPath} required by ${retentionEmailsPath}`
    );
    foundFailure = true;
  }

  // 4) Hosted checkout promo-code and recovery contract: never sends allow_promotion_codes,
  //    and gates after_expiration[recovery][enabled]=true on all extracted allowHostedRecovery conditions.
  const stalePromoClaimMatch =
    /`?allow_promotion_codes`?\s*(?:=\s*true|stays\s+on\s+the\s+hosted\s+page)/i.exec(doc);
  if (stalePromoClaimMatch) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `stale promo-code claim "${stalePromoClaimMatch[0]}" in ${docPath} contradicts ${checkoutPath} never sending allow_promotion_codes`
    );
    foundFailure = true;
  }
  if (!/never\s+sends\s+`?allow_promotion_codes`?/i.test(doc)) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `missing explicit "never sends allow_promotion_codes" contract in ${docPath} required by ${checkoutPath}`
    );
    foundFailure = true;
  }
  const staleConditionCountMatch = /\ball\s+six\s+conditions\b/i.exec(doc);
  if (staleConditionCountMatch) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `stale hosted-recovery count "${staleConditionCountMatch[0]}" in ${docPath}; ${checkoutPath} enforces ${recoveryConditions.length} allowHostedRecovery conditions`
    );
    foundFailure = true;
  }
  if (!new RegExp(`\\ball\\s+${recoveryConditions.length}\\b`, "i").test(doc)) {
    fail(
      `State layer contract parity (${checkoutPath} -> ${docPath})`,
      `missing hosted-recovery condition count "all ${recoveryConditions.length}" in ${docPath} required by ${checkoutPath}`
    );
    foundFailure = true;
  }
  for (const cond of recoveryConditions) {
    if (!doc.includes(cond)) {
      fail(
        `State layer contract parity (${checkoutPath} -> ${docPath})`,
        `missing allowHostedRecovery condition "${cond}" in ${docPath} required by ${checkoutPath}`
      );
      foundFailure = true;
    }
  }

  // 5) Stripe webhook event family coverage in docs/STATE-LAYER.md
  const parsedWebhookEvents = extractActiveStripeWebhookEvents(webhookSrc);
  if (parsedWebhookEvents.error || parsedWebhookEvents.events.size === 0) {
    fail(
      `State layer contract parity (${webhookPath} -> ${docPath})`,
      parsedWebhookEvents.error
        ? `${parsedWebhookEvents.error} in ${webhookPath}`
        : `extracted 0 active Stripe webhook events from ${webhookPath}`
    );
    foundFailure = true;
  } else {
    const subscribableEvents = getSubscribableStripeEvents(parsedWebhookEvents.events);
    const requiredFamilies = deriveStripeWebhookFamilies(subscribableEvents);
    const webhookBulletMatch =
      /(?:^|\n)-\s+\*\*Stripe\s+→\s+Developers\s+→\s+Webhooks\.\*\*[\s\S]*?(?=\r?\n-\s+\*\*|\r?\n##\s|$)/.exec(
        doc
      );
    if (!webhookBulletMatch) {
      fail(
        `State layer contract parity (${webhookPath} -> ${docPath})`,
        `could not locate "Stripe → Developers → Webhooks." bullet in ${docPath}`
      );
      foundFailure = true;
    } else {
      const webhookBullet = webhookBulletMatch[0];
      const missingFamilies = requiredFamilies
        .filter(
          ({ token, altToken }) =>
            !webhookBullet.includes("`" + token + "`") &&
            (!altToken || !webhookBullet.includes("`" + altToken + "`"))
        )
        .map(({ token }) => token);
      if (missingFamilies.length > 0) {
        fail(
          `State layer contract parity (${webhookPath} -> ${docPath})`,
          `missing Stripe webhook event family/families in ${docPath}: ${missingFamilies.join(", ")}`
        );
        foundFailure = true;
      }
    }
  }

  if (foundFailure) return;

  ok(
    `State layer contract parity: ${docPath} matches refund, async-hold, cart-recovery, Stripe webhook family, and ${recoveryConditions.length}-condition hosted-recovery (no allow_promotion_codes) contracts in ${webhookPath}, ${retentionEmailsPath}, and ${checkoutPath}`
  );
}

/**
 * 17. Setup guide Stripe webhook event parity: `workers/routes/stripe-webhook.js`
 *     vs `docs/SETUP-GUIDE.md` Step 3.
 */
function checkSetupGuideWebhookParity(root, reporters) {
  checkStripeWebhookDocParity(root, reporters, {
    docPath: "docs/SETUP-GUIDE.md",
    label: "Setup guide Stripe webhook parity",
    sectionStart: /^## Step 3:/m,
    sectionEnd: /^## Step 4:/m,
    sectionLabel: "## Step 3:",
    includePathsInSetupErrors: true,
    countPattern: /choose\s+\*\*([a-z0-9-]+)\*\*\s+events/i
  });
}

/**
 * 18. Setup guide hidden integration fields parity: `admin/config.yml` vs `docs/SETUP-GUIDE.md`.
 *     Ensures `docs/SETUP-GUIDE.md` does not instruct owners to edit fields marked
 *     `widget: hidden` in `admin/config.yml`'s Connection codes block.
 */
function checkSetupGuideHiddenFieldsParity(root, { ok, fail }) {
  const srcPath = "admin/config.yml";
  const docPath = "docs/SETUP-GUIDE.md";
  const cfg = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (cfg === null || doc === null) return;

  const connStart = cfg.indexOf("# --- Checkout & spam protection");
  const connEnd = connStart !== -1 ? cfg.indexOf("- name: home", connStart) : -1;
  if (connStart === -1 || connEnd === -1) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `could not locate Checkout & spam protection through home hidden fields section in ${srcPath}`
    );
    return;
  }

  const connBlock = cfg.slice(connStart, connEnd);
  const hiddenFields = [];
  const flowRe = /-\s*\{([\s\S]*?)\}/g;
  let fm;
  while ((fm = flowRe.exec(connBlock)) !== null) {
    const body = fm[1];
    if (!/\bwidget\s*:\s*hidden\b/.test(body)) continue;
    const nameMatch = /\bname\s*:\s*["']?([A-Za-z0-9_]+)["']?/.exec(body);
    if (nameMatch) hiddenFields.push(nameMatch[1]);
  }

  if (hiddenFields.length === 0) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `extracted 0 widget: hidden integration fields from ${srcPath}`
    );
    return;
  }

  const step9 = extractMarkdownSection(doc, /^## Step 9:/m, /^## Step 10:/m);
  if (!step9) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `could not locate \`## Step 9:\` section in ${docPath}`
    );
    return;
  }

  const normalizedStep9 = step9.replace(/\s+/g, " ");
  let hadFailure = false;

  // 1) Reject any sentence/bullet instructing owners to edit a hidden field in /admin.
  const ownerEditRe =
    /\b(?:edit|enter|paste|fill\s+in|update|type|set)\b[^.\n]{0,120}\/admin|\bin\s+`?\/admin`?[^.\n]{0,120}\b(?:edit|enter|paste|fill\s+in|update|type|set)\b/i;
  const hiddenQualifierRe =
    /\b(?:hidden|developer(?:-managed)?|do\s+not\s+appear|not\s+appear|cannot\s+be\s+edited|rather\s+than)\b/i;

  const sentences = doc
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .flatMap((p) => p.split(/(?<=[.!?])\s+/));

  for (const field of hiddenFields) {
    const fieldRe = new RegExp(`\\b${field}\\b`);
    for (const sentence of sentences) {
      if (!fieldRe.test(sentence)) continue;
      if (ownerEditRe.test(sentence) && !hiddenQualifierRe.test(sentence)) {
        fail(
          `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
          `hidden field "${field}" (widget: hidden in ${srcPath}) is documented as owner-editable in ${docPath}`
        );
        hadFailure = true;
        break;
      }
    }
  }

  // 2) Reject the stale Step 9 Integration codes bullet that omits hidden/developer status.
  if (
    /-\s+\*\*Integration codes\*\*,\s+Kit link/i.test(normalizedStep9) ||
    !/widget:\s*hidden/i.test(normalizedStep9) ||
    !/\bdeveloper\b/i.test(normalizedStep9)
  ) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `Step 9 in ${docPath} must explain that widget: hidden integration fields (${hiddenFields.join(", ")}) in ${srcPath} require a developer edit`
    );
    hadFailure = true;
  }

  // 2b) Reject stale "All seven integration fields" count when hiddenFields.length !== 7.
  if (
    hiddenFields.length !== 7 &&
    /\ball\s+seven\s+integration\s+fields\b/i.test(normalizedStep9)
  ) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `stale count "All seven integration fields" in ${docPath} Step 9 contradicts ${hiddenFields.length} widget: hidden site fields in ${srcPath}`
    );
    hadFailure = true;
  }

  // 3) Verify every hidden integration field from admin/config.yml is accounted for in Step 9.
  const missingFields = hiddenFields.filter((f) => !step9.includes("`" + f + "`"));
  if (missingFields.length) {
    fail(
      `Setup guide hidden fields parity (${srcPath} -> ${docPath})`,
      `widget: hidden integration field(s) from ${srcPath} missing from Step 9 hidden-fields note in ${docPath}: ${missingFields.join(", ")}`
    );
    hadFailure = true;
  }

  if (hadFailure) return;

  ok(
    `Setup guide hidden fields parity: all ${hiddenFields.length} widget: hidden integration fields in ${srcPath} are documented as developer-managed in ${docPath}`
  );
}

/**
 * 19. Owner guide login label parity: `admin/cms-labels.js` & `docs/DEVELOPMENT.md`
 *     vs `docs/SETUP-GUIDE.md`, `docs/EDITING-GUIDE.md`, `README.md`, and `workers/README.md`.
 *     Fails if the stale label `"Sign in with Token"` reappears, if the live
 *     Sveltia CMS button label `"Sign In Using Access Token"` is missing, or if
 *     `workers/README.md` swaps Option A (OAuth) and Option B (Access Token)
 *     relative to `docs/DEVELOPMENT.md` Section 20.
 */
function checkOwnerGuideLoginLabelParity(root, { ok, fail }) {
  const srcPath = "admin/cms-labels.js";
  const devDocPath = "docs/DEVELOPMENT.md";
  const expectedLabel = "Sign In Using Access Token";
  const expectedOAuthLabel = "Sign In with GitHub";
  const staleLabel = "Sign in with Token";
  const targetDocs = [
    "docs/SETUP-GUIDE.md",
    "docs/EDITING-GUIDE.md",
    "README.md",
    "workers/README.md"
  ];

  const src = readRel(root, srcPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  if (src === null || devDoc === null) return;

  if (!src.includes(`"${expectedLabel}"`)) {
    fail(
      `Owner guide login label parity (${srcPath} -> ${targetDocs.join(", ")})`,
      `could not locate live login label "${expectedLabel}" in ${srcPath}`
    );
    return;
  }

  const devSection20 = extractMarkdownSection(devDoc, /^## 20\./m, /^## \d+\./m);
  const devSection20Norm = devSection20 ? devSection20.replace(/\s+/g, " ") : "";
  const devHasOptionAOAuth = new RegExp(`Option\\s+A\\s+[—-]\\s+"${expectedOAuthLabel}"`, "i").test(
    devSection20Norm
  );
  const devHasOptionBToken = new RegExp(`Option\\s+B\\s+[—-]\\s+"${expectedLabel}"`, "i").test(
    devSection20Norm
  );
  if (!devHasOptionAOAuth || !devHasOptionBToken) {
    fail(
      `Owner guide login label parity (${devDocPath} -> workers/README.md)`,
      `could not verify Option A ("${expectedOAuthLabel}") and Option B ("${expectedLabel}") mapping in ${devDocPath} Section 20`
    );
    return;
  }

  let hadFailure = false;
  for (const docPath of targetDocs) {
    const doc = readRel(root, docPath, { fail });
    if (doc === null) {
      hadFailure = true;
      continue;
    }
    if (/sign in with token/i.test(doc)) {
      fail(
        `Owner guide login label parity (${srcPath} -> ${docPath})`,
        `stale login label "${staleLabel}" found in ${docPath}; live label in ${srcPath} is "${expectedLabel}"`
      );
      hadFailure = true;
    }
    if (!doc.includes(expectedLabel)) {
      fail(
        `Owner guide login label parity (${srcPath} -> ${docPath})`,
        `missing live login label "${expectedLabel}" (from ${srcPath}) in ${docPath}`
      );
      hadFailure = true;
    }
    if (docPath === "workers/README.md") {
      const signInSection = extractMarkdownSection(doc, /^## Sign-in Worker\b/m, /^## /m);
      if (!signInSection) {
        fail(
          `Owner guide login label parity (${devDocPath} -> ${docPath})`,
          `could not locate "## Sign-in Worker" section in ${docPath}`
        );
        hadFailure = true;
      } else {
        const signInParagraphs = signInSection
          .split(/\r?\n\s*\r?\n/)
          .map((p) => p.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        const oauthPara = signInParagraphs.find((p) => /Sign in with GitHub/i.test(p)) || "";
        const tokenPara = signInParagraphs.find((p) => p.includes(expectedLabel)) || "";
        if (/\bOption\s+B\b/i.test(oauthPara) || !/\bOption\s+A\b/i.test(oauthPara)) {
          fail(
            `Owner guide login label parity (${devDocPath} -> ${docPath})`,
            `OAuth Sign-in Worker in ${docPath} must map to Option A (matching ${devDocPath} Section 20), not Option B`
          );
          hadFailure = true;
        }
        if (/\bOption\s+A\b/i.test(tokenPara) || !/\bOption\s+B\b/i.test(tokenPara)) {
          fail(
            `Owner guide login label parity (${devDocPath} -> ${docPath})`,
            `"${expectedLabel}" alternative in ${docPath} must map to Option B (matching ${devDocPath} Section 20), not Option A`
          );
          hadFailure = true;
        }
      }
    }
  }

  if (hadFailure) return;

  ok(
    `Owner guide login label parity: "${expectedLabel}" and Option A/B mapping match across ${targetDocs.join(", ")}`
  );
}

/**
 * 20. Fulfillment unfulfilled status parity: `WHERE status IN (...)` for the
 *     `unfulfilled` scope in `workers/routes/fulfillment.js` vs the
 *     `GET /api/unfulfilled-orders` row in `workers/README.md`.
 */
function checkFulfillmentUnfulfilledStatusParity(root, { ok, fail }) {
  const srcPath = "workers/routes/fulfillment.js";
  const docPath = "workers/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const cleanSrc = stripJsComments(src);
  const unfulfilledMatch =
    /if\s*\(\s*scope\s*===\s*["']unfulfilled["']\s*\)\s*\{[\s\S]{0,200}?WHERE\s+status\s+IN\s*\(([^)]+)\)/i.exec(
      cleanSrc
    );
  const statuses = [];
  if (unfulfilledMatch) {
    const statusRe = /['"]([a-z0-9_-]+)['"]/gi;
    let m;
    while ((m = statusRe.exec(unfulfilledMatch[1])) !== null) {
      if (!statuses.includes(m[1])) statuses.push(m[1]);
    }
  }
  if (statuses.length === 0) {
    fail(
      `Fulfillment unfulfilled status parity (${srcPath} -> ${docPath})`,
      `extracted 0 statuses from unfulfilled WHERE status IN (...) clause in ${srcPath}`
    );
    return;
  }

  const rowMatch = /^\|\s*`GET \/api\/unfulfilled-orders`\s*\|([^\n]*)\|$/m.exec(doc);
  if (!rowMatch) {
    fail(
      `Fulfillment unfulfilled status parity (${srcPath} -> ${docPath})`,
      `could not locate \`GET /api/unfulfilled-orders\` row in ${docPath}`
    );
    return;
  }

  const rowText = rowMatch[1];
  const missingStatuses = statuses.filter((st) => !rowText.includes("`" + st + "`"));
  if (missingStatuses.length) {
    fail(
      `Fulfillment unfulfilled status parity (${srcPath} -> ${docPath})`,
      `missing unfulfilled status token(s) from ${srcPath} on \`GET /api/unfulfilled-orders\` row in ${docPath}: ${missingStatuses.join(", ")}`
    );
    return;
  }

  ok(
    `Fulfillment unfulfilled status parity: ${statuses.join(", ")} in ${srcPath} match ${docPath}`
  );
}

/**
 * 21. Promo redemptions parity: live exports in `workers/state/promo-redemptions.js`
 *     and capped-promo / Express Checkout `pi_*` hold scope in `workers/checkout.js`
 *     vs `workers/state/README.md`.
 */
function checkPromoRedemptionsParity(root, { ok, fail }) {
  const srcPath = "workers/state/promo-redemptions.js";
  const checkoutPath = "workers/checkout.js";
  const docPath = "workers/state/README.md";
  const src = readRel(root, srcPath, { fail });
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || checkoutSrc === null || doc === null) return;

  const cleanSrc = stripJsComments(src);
  const liveExports = new Set();
  const exportRe =
    /^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm;
  let m;
  while ((m = exportRe.exec(cleanSrc)) !== null) {
    liveExports.add(m[1]);
  }
  if (liveExports.size === 0) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `extracted 0 exported symbols from ${srcPath}`
    );
    return;
  }

  const checkoutDiscountsFull = path.join(root, "workers/routes/checkout-discounts.js");
  const checkoutDiscountsSrc = fs.existsSync(checkoutDiscountsFull)
    ? fs.readFileSync(checkoutDiscountsFull, "utf8")
    : "";
  const cleanCheckout = stripJsComments(`${checkoutSrc}\n${checkoutDiscountsSrc}`);
  const hasExpressPiPromoReserve =
    /reservePromoRedemption\s*\([\s\S]{0,200}?sessionId\s*:\s*pi\.id\b/.test(cleanCheckout) ||
    (/reservePromoRedemption\s*\(/.test(cleanCheckout) &&
      /reserveCheckoutHoldsAndPromos\s*\([\s\S]{0,200}?\bpi\.id\b/.test(cleanCheckout));
  if (
    !/hasPromoRedemptionCap\s*\(\s*(?:promoCodeMeta|promoMeta)\s*\)/.test(cleanCheckout) ||
    !hasExpressPiPromoReserve
  ) {
    fail(
      `Promo redemptions parity (${checkoutPath} -> ${docPath})`,
      `could not locate capped-promo (hasPromoRedemptionCap) and Express Checkout (sessionId: pi.id) reservePromoRedemption contracts in ${checkoutPath}`
    );
    return;
  }

  const section = extractMarkdownSection(doc, /^## `promo-redemptions\.js`(?:\s|$)/m, /^## /m);
  if (!section) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `could not locate \`## \`promo-redemptions.js\`\` section in ${docPath}`
    );
    return;
  }

  const keyExportsMatch = /- \*\*Key exports:\*\*([\s\S]*?)(?:\n- \*\*|\n\n|$)/.exec(section);
  if (!keyExportsMatch) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `could not locate \`Key exports\` list in \`promo-redemptions.js\` section of ${docPath}`
    );
    return;
  }

  const strippedExportsText = keyExportsMatch[1].replace(/\([^)]*\)/g, "");
  const docExports = new Set();
  const tokenRe = /`([A-Za-z_$][A-Za-z0-9_$]*)`/g;
  while ((m = tokenRe.exec(strippedExportsText)) !== null) {
    docExports.add(m[1]);
  }
  if (docExports.size === 0) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `extracted 0 documented exports from \`promo-redemptions.js\` section of ${docPath}`
    );
    return;
  }

  let hadFailure = false;
  const missingInDoc = [...liveExports].filter((k) => !docExports.has(k)).sort();
  const staleInDoc = [...docExports].filter((k) => !liveExports.has(k)).sort();

  if (missingInDoc.length) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `undocumented export(s) from ${srcPath} missing in ${docPath}: ${missingInDoc.join(", ")}`
    );
    hadFailure = true;
  }
  if (staleInDoc.length) {
    fail(
      `Promo redemptions parity (${docPath} -> ${srcPath})`,
      `stale export(s) in ${docPath} not found in ${srcPath}: ${staleInDoc.join(", ")}`
    );
    hadFailure = true;
  }

  const inventoryRowMatch = /^\|\s*`promo-redemptions\.js`\s*\|([^\n]*)\|$/m.exec(doc);
  if (!inventoryRowMatch) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `could not locate \`promo-redemptions.js\` module inventory row in ${docPath}`
    );
    hadFailure = true;
  } else {
    const rowText = inventoryRowMatch[1];
    if (
      !/\bcapped\b/i.test(rowText) ||
      !/express\s+checkout/i.test(rowText) ||
      !/pi_\*/.test(rowText)
    ) {
      fail(
        `Promo redemptions parity (${checkoutPath} -> ${docPath})`,
        `module inventory row for \`promo-redemptions.js\` in ${docPath} must document capped promo codes and Express Checkout \`pi_*\` scope from ${checkoutPath}`
      );
      hadFailure = true;
    }
  }

  if (!/\bcapped\b/i.test(section)) {
    fail(
      `Promo redemptions parity (${checkoutPath} -> ${docPath})`,
      `missing capped promo code scope in \`promo-redemptions.js\` section of ${docPath} required by ${checkoutPath}`
    );
    hadFailure = true;
  }
  if (!/express\s+checkout/i.test(section) || !/pi_\*/.test(section)) {
    fail(
      `Promo redemptions parity (${checkoutPath} -> ${docPath})`,
      `missing Express Checkout \`pi_*\` hold scope in \`promo-redemptions.js\` section of ${docPath} required by ${checkoutPath}`
    );
    hadFailure = true;
  }
  if (!/\b14\s*(?:d|days?)\b/i.test(section)) {
    fail(
      `Promo redemptions parity (${srcPath} -> ${docPath})`,
      `missing 14-day async hold window in \`promo-redemptions.js\` section of ${docPath} required by ${srcPath}`
    );
    hadFailure = true;
  }

  if (hadFailure) return;

  ok(
    `Promo redemptions parity: all ${liveExports.size} exports and capped/Express scope in ${srcPath} and ${checkoutPath} match ${docPath}`
  );
}

/**
 * 22. Stripe orders lookup parity: D1 short-ref resolution, Express Checkout
 *     `pi_...` PaymentIntent lookup, Checkout Session `latest_charge` expansion,
 *     and email verification fields in `workers/state/stripe-orders.js` vs
 *     `workers/state/README.md`.
 */
function checkStripeOrdersLookupParity(root, { ok, fail }) {
  const srcPath = "workers/state/stripe-orders.js";
  const docPath = "workers/state/README.md";
  const src = readRel(root, srcPath, { fail });
  const doc = readRel(root, docPath, { fail });
  if (src === null || doc === null) return;

  const cleanSrc = stripJsComments(src);
  const requiredSourceTokens = [
    "findSessionIdByShortRef",
    "isPaymentIntentId",
    "expand[]=latest_charge",
    "expand[]=line_items&expand[]=payment_intent.latest_charge",
    "receipt_email",
    "billing_details.email",
    "customer_details.email",
    "customer_email"
  ];
  const missingSourceTokens = requiredSourceTokens.filter((tok) => !cleanSrc.includes(tok));
  if (missingSourceTokens.length) {
    fail(
      `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
      `could not locate lookup contract token(s) in ${srcPath}: ${missingSourceTokens.join(", ")}`
    );
    return;
  }

  const section = extractMarkdownSection(doc, /^## `stripe-orders\.js`(?:\s|$)/m, /^## /m);
  if (!section) {
    fail(
      `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
      `could not locate \`## \`stripe-orders.js\`\` section in ${docPath}`
    );
    return;
  }

  let hadFailure = false;

  const staleExpandMatch =
    /expand\[\]=line_items&expand\[\]=payment_intent(?!\.latest_charge)/.exec(section);
  if (staleExpandMatch) {
    fail(
      `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
      `stale expand query "${staleExpandMatch[0]}" in ${docPath} contradicts \`expand[]=line_items&expand[]=payment_intent.latest_charge\` in ${srcPath}`
    );
    hadFailure = true;
  }

  const inventoryRowMatch = /^\|\s*`stripe-orders\.js`\s*\|([^\n]*)\|$/m.exec(doc);
  if (!inventoryRowMatch) {
    fail(
      `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
      `could not locate \`stripe-orders.js\` module inventory row in ${docPath}`
    );
    hadFailure = true;
  } else {
    const rowText = inventoryRowMatch[1];
    if (/verified by matching `customer_details\.email`/i.test(rowText)) {
      fail(
        `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
        `stale token "verified by matching \`customer_details.email\`" in ${docPath} inventory row omits Express Checkout and fallback email fields in ${srcPath}`
      );
      hadFailure = true;
    }
    if (!/pi_(?:\.\.\.|\*)/.test(rowText) || !/short[- ]ref/i.test(rowText)) {
      fail(
        `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
        `module inventory row for \`stripe-orders.js\` in ${docPath} must document \`pi_...\` PaymentIntents and D1 short refs from ${srcPath}`
      );
      hadFailure = true;
    }
  }

  const requiredDocTokens = [
    "findSessionIdByShortRef",
    "pi_...",
    "expand[]=latest_charge",
    "expand[]=line_items&expand[]=payment_intent.latest_charge",
    "receipt_email",
    "latest_charge.billing_details.email",
    "customer_details.email",
    "session.customer_email"
  ];
  const missingDocTokens = requiredDocTokens.filter((tok) => !section.includes(tok));
  if (missingDocTokens.length) {
    fail(
      `Stripe orders lookup parity (${srcPath} -> ${docPath})`,
      `missing order lookup contract token(s) from ${srcPath} in ${docPath}: ${missingDocTokens.join(", ")}`
    );
    hadFailure = true;
  }

  if (hadFailure) return;

  ok(
    `Stripe orders lookup parity: short-ref, pi_... Express, cs_... session, and email verification contracts in ${srcPath} match ${docPath}`
  );
}

/**
 * 23. Retired Netlify functions & loyalty ledger parity: verifies that
 *     `workers/README.md` and `docs/STATE-LAYER.md` match `404` behavior (no
 *     redirect rules) in `scripts/build-security-headers.js` and the live D1
 *     `loyalty_ledger` module in `workers/state/loyalty.js`.
 */
function checkRetiredNetlifyAndLoyaltyDocParity(root, { ok, fail }) {
  const headersSrcPath = "scripts/build-security-headers.js";
  const loyaltySrcPath = "workers/state/loyalty.js";
  const targetDocs = ["workers/README.md", "docs/STATE-LAYER.md"];

  const headersSrc = readRel(root, headersSrcPath, { fail });
  const loyaltySrc = readRel(root, loyaltySrcPath, { fail });
  if (headersSrc === null || loyaltySrc === null) return;

  // Non-vacuous source verification for scripts/build-security-headers.js
  if (!headersSrc.includes("/.netlify/functions/") || !/\b404\b/.test(headersSrc)) {
    fail(
      `Retired Netlify & loyalty parity (${headersSrcPath} -> ${targetDocs.join(", ")})`,
      `could not locate /.netlify/functions/ 404 contract in ${headersSrcPath}`
    );
    return;
  }
  const cleanHeadersSrc = stripJsComments(headersSrc);
  if (/\.netlify\/functions\/[\s\S]{0,120}\b410\b/.test(cleanHeadersSrc)) {
    fail(
      `Retired Netlify & loyalty parity (${headersSrcPath} -> ${targetDocs.join(", ")})`,
      `unexpected 410 redirect rule for /.netlify/functions/ found in ${headersSrcPath}`
    );
    return;
  }

  // Non-vacuous source verification for workers/state/loyalty.js
  const cleanLoyaltySrc = stripJsComments(loyaltySrc);
  const loyaltyExports = new Set();
  const exportRe =
    /^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm;
  let m;
  while ((m = exportRe.exec(cleanLoyaltySrc)) !== null) {
    loyaltyExports.add(m[1]);
  }
  if (loyaltyExports.size === 0 || !cleanLoyaltySrc.includes("loyalty_ledger")) {
    fail(
      `Retired Netlify & loyalty parity (${loyaltySrcPath} -> ${targetDocs.join(", ")})`,
      `could not locate live loyalty_ledger exports in ${loyaltySrcPath}`
    );
    return;
  }

  let hadFailure = false;
  for (const docPath of targetDocs) {
    const doc = readRel(root, docPath, { fail });
    if (doc === null) {
      hadFailure = true;
      continue;
    }

    const stale410Match = /\b410(?:\s+Gone)?\b/i.exec(doc);
    if (stale410Match) {
      fail(
        `Retired Netlify & loyalty parity (${headersSrcPath} -> ${docPath})`,
        `stale "${stale410Match[0]}" claim in ${docPath} contradicts 404 behavior (no redirect rules) in ${headersSrcPath}`
      );
      hadFailure = true;
    }
    if (
      !doc.includes("/.netlify/functions/") ||
      !/\b404\b/.test(doc) ||
      !doc.includes(headersSrcPath)
    ) {
      fail(
        `Retired Netlify & loyalty parity (${headersSrcPath} -> ${docPath})`,
        `missing /.netlify/functions/ 404 or ${headersSrcPath} reference in ${docPath}`
      );
      hadFailure = true;
    }

    const staleNoLedgerMatch = /no\s+server-side\s+points\s+ledger/i.exec(doc);
    if (staleNoLedgerMatch) {
      fail(
        `Retired Netlify & loyalty parity (${loyaltySrcPath} -> ${docPath})`,
        `stale claim "${staleNoLedgerMatch[0]}" in ${docPath} contradicts live D1 loyalty_ledger in ${loyaltySrcPath}`
      );
      hadFailure = true;
    }
    if (!doc.includes("loyalty_ledger") || !doc.includes(loyaltySrcPath)) {
      fail(
        `Retired Netlify & loyalty parity (${loyaltySrcPath} -> ${docPath})`,
        `missing "loyalty_ledger" or "${loyaltySrcPath}" reference in ${docPath}`
      );
      hadFailure = true;
    }
  }

  if (hadFailure) return;

  ok(
    `Retired Netlify & loyalty parity: 404 behavior in ${headersSrcPath} and live loyalty_ledger in ${loyaltySrcPath} match ${targetDocs.join(", ")}`
  );
}

/**
 * 24. Editing guide parity: verifies that `docs/EDITING-GUIDE.md` matches the
 *     live `#cms-claims-banner` placement inside `.cms-overlay-dock`
 *     (`admin/index.html`, `admin/admin.css`) and the editable Quiz `Weight`
 *     (`scoreWeight`) field and preview chip (`admin/config.yml`,
 *     `admin/preview-templates.js`) with only `value`, `id`, and `name` hidden.
 *
 *     Reads ONLY code/HTML/CSS/YAML source contracts and `docs/EDITING-GUIDE.md`
 *     (never live CMS JSON files).
 */
function checkEditingGuideParity(root, { ok, fail }) {
  const docPath = "docs/EDITING-GUIDE.md";
  const adminHelpPath = "admin/help.html";
  const adminIndexPath = "admin/index.html";
  const adminCssPath = "admin/admin.css";
  const adminConfigPath = "admin/config.yml";
  const previewTemplatesPath = "admin/preview-templates.js";
  const validationRulesPath = "admin/cms-validation-rules.js";
  const claimsRulesPath = "admin/copy-claims-rules.js";

  const doc = readRel(root, docPath, { fail });
  const adminHelpSrc = readRel(root, adminHelpPath, { fail });
  const adminIndexSrc = readRel(root, adminIndexPath, { fail });
  const adminCssSrc = readRel(root, adminCssPath, { fail });
  const adminConfigSrc = readRel(root, adminConfigPath, { fail });
  const previewTemplatesSrc = readRel(root, previewTemplatesPath, { fail });
  const validationRulesSrc = readRel(root, validationRulesPath, { fail });
  const claimsRulesSrc = readRel(root, claimsRulesPath, { fail });
  if (
    doc === null ||
    adminHelpSrc === null ||
    adminIndexSrc === null ||
    adminCssSrc === null ||
    adminConfigSrc === null ||
    previewTemplatesSrc === null ||
    validationRulesSrc === null ||
    claimsRulesSrc === null
  ) {
    return;
  }

  // Non-vacuous source contract 1: #cms-claims-banner inside #cms-overlay-dock above #publish-now-control
  const dockIdx = adminIndexSrc.indexOf('id="cms-overlay-dock"');
  const claimsIdx = adminIndexSrc.indexOf('id="cms-claims-banner"');
  const publishIdx = adminIndexSrc.indexOf('id="publish-now-control"');
  const bannerStackIdx = adminIndexSrc.indexOf('class="cms-banner-stack"');
  if (
    dockIdx === -1 ||
    bannerStackIdx === -1 ||
    claimsIdx === -1 ||
    publishIdx === -1 ||
    !(dockIdx < bannerStackIdx && bannerStackIdx < claimsIdx && claimsIdx < publishIdx)
  ) {
    fail(
      `Editing guide parity (${adminIndexPath} -> ${docPath})`,
      `could not verify #cms-claims-banner inside .cms-banner-stack within #cms-overlay-dock above #publish-now-control in ${adminIndexPath}`
    );
    return;
  }

  // Non-vacuous source contract 2: .cms-overlay-dock fixed to bottom-right in admin/admin.css
  const dockCssMatch = /\.cms-overlay-dock\s*\{/.exec(adminCssSrc);
  const dockCssBlock = dockCssMatch
    ? extractBalancedBlock(adminCssSrc, dockCssMatch.index + dockCssMatch[0].length - 1, "{", "}")
    : null;
  if (
    !dockCssBlock ||
    !/\bposition\s*:\s*fixed\b/.test(dockCssBlock) ||
    !/\bbottom\s*:/.test(dockCssBlock) ||
    !/\bright\s*:/.test(dockCssBlock)
  ) {
    fail(
      `Editing guide parity (${adminCssPath} -> ${docPath})`,
      `could not verify bottom-right fixed positioning on .cms-overlay-dock in ${adminCssPath}`
    );
    return;
  }

  // Non-vacuous source contract 3: editable scoreWeight field and hidden value/id/name keys in admin/config.yml
  const scoreWeightMatch = /\bname:\s*scoreWeight\b/.exec(adminConfigSrc);
  const scoreWeightOpenIdx = scoreWeightMatch
    ? adminConfigSrc.lastIndexOf("{", scoreWeightMatch.index)
    : -1;
  const scoreWeightBlock =
    scoreWeightOpenIdx !== -1
      ? extractBalancedBlock(adminConfigSrc, scoreWeightOpenIdx, "{", "}")
      : null;
  const weightLabelMatch = scoreWeightBlock
    ? /\blabel:\s*["']([^"']+)["']/.exec(scoreWeightBlock)
    : null;
  const weightWidgetMatch = scoreWeightBlock ? /\bwidget:\s*(\w+)/.exec(scoreWeightBlock) : null;
  const weightDefaultMatch = scoreWeightBlock ? /\bdefault:\s*(\d+)/.exec(scoreWeightBlock) : null;
  const weightMinMatch = scoreWeightBlock ? /\bmin:\s*(\d+)/.exec(scoreWeightBlock) : null;
  const weightMaxMatch = scoreWeightBlock ? /\bmax:\s*(\d+)/.exec(scoreWeightBlock) : null;
  if (
    !scoreWeightBlock ||
    !weightLabelMatch ||
    !weightWidgetMatch ||
    weightWidgetMatch[1] !== "number" ||
    !weightDefaultMatch ||
    !weightMinMatch ||
    !weightMaxMatch
  ) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not extract editable number field scoreWeight (label/default/min/max) in ${adminConfigPath}`
    );
    return;
  }

  const weightLabel = weightLabelMatch[1];
  const weightDefault = weightDefaultMatch[1];
  const weightMin = weightMinMatch[1];
  const weightMax = weightMaxMatch[1];

  const hiddenSlice = adminConfigSrc.slice(
    scoreWeightOpenIdx + scoreWeightBlock.length,
    scoreWeightOpenIdx + scoreWeightBlock.length + 600
  );
  const hiddenQuizKeys = ["value", "id", "name"];
  for (const key of hiddenQuizKeys) {
    const keyRe = new RegExp(`\\bname:\\s*${key}\\b[\\s\\S]{0,60}?\\bwidget:\\s*hidden\\b`);
    if (!keyRe.test(hiddenSlice)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `could not locate hidden quiz key "${key}" (widget: hidden) after scoreWeight in ${adminConfigPath}`
      );
      return;
    }
  }

  // Non-vacuous source contract 4: Weight preview chip in admin/preview-templates.js
  if (
    !/\bopt\.scoreWeight\b/.test(previewTemplatesSrc) ||
    !new RegExp(`["']${weightLabel}:\\s*["']`).test(previewTemplatesSrc) ||
    !/className:\s*["']cms-stat-pill["'][^;\n]{0,80}key:\s*["']weight["']/.test(previewTemplatesSrc)
  ) {
    fail(
      `Editing guide parity (${previewTemplatesPath} -> ${docPath})`,
      `could not locate opt.scoreWeight "${weightLabel}:" preview chip rendering in ${previewTemplatesPath}`
    );
    return;
  }

  // Non-vacuous helper: extract an indented YAML list item block starting at `- name: <fieldName>`
  function extractYamlItemBlock(yamlSrc, fieldName) {
    const startRe = new RegExp(`^([ \\t]*)-\\s+name:\\s*${fieldName}\\b`, "m");
    const match = startRe.exec(yamlSrc);
    if (!match) return null;
    const indent = match[1].length;
    const afterStart = yamlSrc.slice(match.index);
    const lines = afterStart.split(/\r?\n/);
    const out = [lines[0]];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*$/.test(line) || /^\s*#/.test(line)) {
        out.push(line);
        continue;
      }
      const lineIndent = line.match(/^[ \t]*/)[0].length;
      if (lineIndent < indent || (lineIndent === indent && /^[ \t]*-/.test(line))) {
        break;
      }
      out.push(line);
    }
    return out.join("\n");
  }

  // Non-vacuous helper: extract a field's label from either flow `{ name: X, label: "..." }` or block `- name: X\n  label: "..."`
  function extractCmsFieldLabel(yamlSrc, fieldName) {
    const block = extractYamlItemBlock(yamlSrc, fieldName);
    if (block) {
      const blockLabel = /^\s*label:\s*(?:"([^"]+)"|'([^']+)')/m.exec(block);
      if (blockLabel) return blockLabel[1] || blockLabel[2];
    }
    const flowRe = new RegExp(`\\bname:\\s*${fieldName}\\b`);
    const flowMatch = flowRe.exec(yamlSrc);
    if (flowMatch) {
      const openIdx = yamlSrc.lastIndexOf("{", flowMatch.index);
      if (openIdx !== -1 && flowMatch.index - openIdx < 80) {
        const flowBlock = extractBalancedBlock(yamlSrc, openIdx, "{", "}");
        const flowLabel = flowBlock ? /\blabel:\s*(?:"([^"]+)"|'([^']+)')/.exec(flowBlock) : null;
        if (flowLabel) return flowLabel[1] || flowLabel[2];
      }
    }
    return null;
  }

  // Non-vacuous source contract 5: filterUi labels in admin/config.yml
  const filterUiBlock = extractYamlItemBlock(adminConfigSrc, "filterUi");
  const filterUiKeys = [
    "concernHeading",
    "priceHeading",
    "formulaHeading",
    "allergenHeading",
    "inStockOnly"
  ];
  const filterUiLabels = {};
  if (!filterUiBlock) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate filterUi object in ${adminConfigPath}`
    );
    return;
  }
  for (const key of filterUiKeys) {
    const label = extractCmsFieldLabel(filterUiBlock, key);
    if (!label) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `could not extract filterUi.${key} label in ${adminConfigPath}`
      );
      return;
    }
    filterUiLabels[key] = label;
  }

  // Non-vacuous source contract 6: 8 customer email settings in admin/config.yml
  const customerEmailKeys = [
    "enableUsageGuideEmails",
    "usageGuideDelayDays",
    "enableReplenishmentEmails",
    "replenishmentDelayDays",
    "enableWinbackEmails",
    "enableRewardExpiryReminders",
    "enableMarketReminders",
    "enableWorkshopReminders"
  ];
  const customerEmailLabels = {};
  for (const key of customerEmailKeys) {
    const label = extractCmsFieldLabel(adminConfigSrc, key);
    if (!label) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `could not extract customer email setting "${key}" label in ${adminConfigPath}`
      );
      return;
    }
    customerEmailLabels[key] = label;
  }

  // Non-vacuous source contract 7: Automated Email Messages (12 visible text fields + 3 hidden operational keys)
  const automationsBlock = extractYamlItemBlock(adminConfigSrc, "automations");
  const automationsParentLabel = automationsBlock
    ? /^\s*label:\s*["']([^"']+)["']/m.exec(automationsBlock)
    : null;
  if (!automationsBlock || !automationsParentLabel) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate automations ("Automated Email Messages") object in ${adminConfigPath}`
    );
    return;
  }
  const automationsVisibleFields = [];
  const autoFlowRe = /\{[^{}]*\bwidget:\s*text\b[^{}]*\}/g;
  let autoMatch;
  while ((autoMatch = autoFlowRe.exec(automationsBlock)) !== null) {
    const nameMatch = /\bname:\s*(\w+)/.exec(autoMatch[0]);
    const labelMatch = /\blabel:\s*(?:"([^"]+)"|'([^']+)')/.exec(autoMatch[0]);
    if (nameMatch && labelMatch) {
      automationsVisibleFields.push({ name: nameMatch[1], label: labelMatch[1] || labelMatch[2] });
    }
  }
  if (automationsVisibleFields.length < 12) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `extracted only ${automationsVisibleFields.length} visible text fields under automations in ${adminConfigPath} (expected >= 12)`
    );
    return;
  }
  const automationsHiddenKeys = ["lowStockThreshold", "orderDigestHour", "marketReminderHour"];
  for (const hiddenKey of automationsHiddenKeys) {
    const hiddenRe = new RegExp(
      `\\bname:\\s*${hiddenKey}\\b[\\s\\S]{0,40}?\\bwidget:\\s*hidden\\b`
    );
    if (!hiddenRe.test(automationsBlock)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `could not verify hidden operational key "${hiddenKey}" under automations in ${adminConfigPath}`
      );
      return;
    }
  }

  // Non-vacuous source contract 8: shipping cutoff controls (enableDispatchCountdown + dispatch.cutoffHour/cutoffMinute)
  const dispatchCountdownLabel = extractCmsFieldLabel(adminConfigSrc, "enableDispatchCountdown");
  const dispatchBlock = extractYamlItemBlock(adminConfigSrc, "dispatch");
  const dispatchParentLabel = dispatchBlock
    ? /^\s*label:\s*["']([^"']+)["']/m.exec(dispatchBlock)
    : null;
  const cutoffHourLabel = dispatchBlock ? extractCmsFieldLabel(dispatchBlock, "cutoffHour") : null;
  const cutoffMinuteLabel = dispatchBlock
    ? extractCmsFieldLabel(dispatchBlock, "cutoffMinute")
    : null;
  if (
    !dispatchCountdownLabel ||
    !dispatchBlock ||
    !dispatchParentLabel ||
    !cutoffHourLabel ||
    !cutoffMinuteLabel
  ) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not extract shipping cutoff controls (enableDispatchCountdown / dispatch / cutoffHour / cutoffMinute) in ${adminConfigPath}`
    );
    return;
  }

  // Non-vacuous source contract 9: six walkthrough labels in admin/config.yml
  const productsBlock = extractYamlItemBlock(adminConfigSrc, "products");
  const saleBlock = productsBlock ? extractYamlItemBlock(productsBlock, "sale") : null;
  const walkthroughLabels = {
    price: productsBlock ? extractCmsFieldLabel(productsBlock, "price") : null,
    variants: productsBlock ? extractCmsFieldLabel(productsBlock, "variants") : null,
    squareSkus: productsBlock ? extractCmsFieldLabel(productsBlock, "squareSkus") : null,
    unitPrice: extractCmsFieldLabel(adminConfigSrc, "unitPrice"),
    salePrice: saleBlock ? extractCmsFieldLabel(saleBlock, "price") : null,
    originalPrice: productsBlock ? extractCmsFieldLabel(productsBlock, "originalPrice") : null
  };
  for (const [key, label] of Object.entries(walkthroughLabels)) {
    if (!label) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `could not extract walkthrough field "${key}" label in ${adminConfigPath}`
      );
      return;
    }
  }

  // Non-vacuous source contract 10: sidebar singleton groups in admin/config.yml
  const singletonsIdx = adminConfigSrc.search(/^singletons:\s*$/m);
  const singletonGroups = [];
  if (singletonsIdx !== -1) {
    const singletonsSlice = adminConfigSrc.slice(singletonsIdx);
    const lines = singletonsSlice.split(/\r?\n/);
    let currentGroup = null;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^[A-Za-z0-9_-]+:/.test(line)) break;
      if (/^ {2}-\s+divider:\s*true\b/.test(line)) {
        currentGroup = [];
        singletonGroups.push(currentGroup);
        continue;
      }
      const nameMatch = /^ {2}-\s+name:\s*(\w+)\b/.exec(line);
      if (nameMatch) {
        if (!currentGroup) {
          currentGroup = [];
          singletonGroups.push(currentGroup);
        }
        let label = null;
        for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
          const lm = /^ {4}label:\s*(?:"([^"]+)"|'([^']+)')/.exec(lines[j]);
          if (lm) {
            label = lm[1] || lm[2];
            break;
          }
          if (/^ {2}-/.test(lines[j])) break;
        }
        if (label) currentGroup.push({ name: nameMatch[1], label });
      }
    }
  }
  const globalConfigGroup = singletonGroups.length >= 2 ? singletonGroups[1] : [];
  const socialFeedLastInGlobal =
    globalConfigGroup.length >= 3 &&
    globalConfigGroup[globalConfigGroup.length - 1].label === "Social Feed Backup";
  if (!socialFeedLastInGlobal) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not verify "Social Feed Backup" last under Global Configuration singletons in ${adminConfigPath}`
    );
    return;
  }

  // Non-vacuous source contract 11: search-synonyms-banned-term error in admin/cms-validation-rules.js
  if (!/"search-synonyms-banned-term"[\s\S]{0,60}?"error"/.test(validationRulesSrc)) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath})`,
      `could not verify "search-synonyms-banned-term" error rule in ${validationRulesPath}`
    );
    return;
  }

  // Non-vacuous source contract 12: prescription / prescriptions hard-block in copy-claims-rules.js and cms-validation-rules.js
  if (
    !/term:\s*["']prescription["']/.test(claimsRulesSrc) ||
    !/term:\s*["']prescriptions["']/.test(claimsRulesSrc)
  ) {
    fail(
      `Editing guide parity (${claimsRulesPath} -> ${docPath}, ${adminHelpPath})`,
      `could not verify "prescription" and "prescriptions" entries in ${claimsRulesPath}`
    );
    return;
  }
  if (
    !/"quiz-copy-prescription"[\s\S]{0,60}?"error"/.test(validationRulesSrc) ||
    !/"copy-prescription-word"[\s\S]{0,60}?"error"/.test(validationRulesSrc)
  ) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath}, ${adminHelpPath})`,
      `could not verify "quiz-copy-prescription" and "copy-prescription-word" error rules in ${validationRulesPath}`
    );
    return;
  }

  // Non-vacuous section extraction in docs/EDITING-GUIDE.md and admin/help.html
  const storeOpsSection = extractMarkdownSection(
    doc,
    /^### Store Operations\b/m,
    /^### Global Configuration\b/m
  );
  const globalConfigSection = extractMarkdownSection(doc, /^### Global Configuration\b/m, /^---$/m);
  const claimsSection = extractMarkdownSection(doc, /^### A note on wording\b/m, /^### /m);
  const searchWordsSection = extractMarkdownSection(
    doc,
    /^### A note on search words\b/m,
    /^### /m
  );
  const helpNewMatch = /<section\s+id=["']new["']>[\s\S]*?<\/section>/i.exec(adminHelpSrc);
  const helpNewSection = helpNewMatch ? helpNewMatch[0] : null;
  const quizSection = extractMarkdownSection(
    doc,
    /^#### G\. Interactive Apothecary Product Quiz\b/m,
    /^## /m
  );
  const filterBarSection = extractMarkdownSection(doc, /^#### The phone filter bar\b/m, /^---$/m);
  const customerEmailSection = extractMarkdownSection(
    doc,
    /^#### Customer email settings\b/m,
    /^---$/m
  );
  const walkthrough1Section = extractMarkdownSection(doc, /^### Walkthrough 1:/m, /^---$/m);
  const walkthrough2Section = extractMarkdownSection(doc, /^### Walkthrough 2:/m, /^---$/m);
  const walkthrough3Section = extractMarkdownSection(doc, /^### Walkthrough 3:/m, /^---$/m);
  if (!storeOpsSection || !globalConfigSection) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate "### Store Operations" or "### Global Configuration" section in ${docPath}`
    );
    return;
  }
  if (!claimsSection) {
    fail(
      `Editing guide parity (${adminIndexPath} -> ${docPath})`,
      `could not locate "### A note on wording" section in ${docPath}`
    );
    return;
  }
  if (!searchWordsSection) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath})`,
      `could not locate "### A note on search words" section in ${docPath}`
    );
    return;
  }
  if (!helpNewSection) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${adminHelpPath})`,
      `could not locate <section id="new"> in ${adminHelpPath}`
    );
    return;
  }
  if (!quizSection) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate "#### G. Interactive Apothecary Product Quiz" section in ${docPath}`
    );
    return;
  }
  if (!filterBarSection) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate "#### The phone filter bar" section in ${docPath}`
    );
    return;
  }
  if (!customerEmailSection) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate "#### Customer email settings" section in ${docPath}`
    );
    return;
  }
  if (!walkthrough1Section || !walkthrough2Section || !walkthrough3Section) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `could not locate Walkthrough 1, 2, or 3 sections in ${docPath}`
    );
    return;
  }

  const docNorm = doc.replace(/\s+/g, " ");
  const claimsNorm = claimsSection.replace(/\s+/g, " ");
  const quizNorm = quizSection.replace(/\s+/g, " ");

  let foundFailure = false;

  // 1) Claims banner must not be placed at the top of the screen and must document bottom-right dock
  const staleTopBannerMatch =
    /warning\s+banner(?:\s*\([^)]*\))?\s+appears\s+at\s+the\s+top\s+of\s+the\s+screen|claims\s+warning\s+banner[^.\n]{0,200}\btop\s+of\s+the\s+screen\b/i.exec(
      docNorm
    );
  if (staleTopBannerMatch) {
    fail(
      `Editing guide parity (${adminIndexPath}, ${adminCssPath} -> ${docPath})`,
      `stale placement "${staleTopBannerMatch[0]}" in ${docPath} contradicts bottom-right .cms-overlay-dock placement of #cms-claims-banner in ${adminIndexPath} and ${adminCssPath}`
    );
    foundFailure = true;
  }
  if (!/\bbottom-right\b/i.test(claimsNorm)) {
    fail(
      `Editing guide parity (${adminCssPath} -> ${docPath})`,
      `missing "bottom-right" placement for #cms-claims-banner in ${docPath} required by .cms-overlay-dock in ${adminCssPath}`
    );
    foundFailure = true;
  }
  if (!/#cms-claims-banner/.test(claimsNorm) && !/\boverlay\s+dock\b/i.test(claimsNorm)) {
    fail(
      `Editing guide parity (${adminIndexPath} -> ${docPath})`,
      `missing "#cms-claims-banner" / "overlay dock" reference in ${docPath} required by ${adminIndexPath}`
    );
    foundFailure = true;
  }

  // 2) Quiz scoring weights must not be described as hidden/automatic, and must document Weight (scoreWeight) + preview chip + hidden keys
  const staleHiddenWeightsMatch =
    /scoring\s+weights[^.\n]{0,80}(?:managed\s+automatically|behind\s+the\s+scenes|hidden)|(?:DOM\s+IDs|input\s+names)[^.\n]{0,60}scoring\s+weights[^.\n]{0,80}(?:automatically|behind\s+the\s+scenes)/i.exec(
      docNorm
    );
  if (staleHiddenWeightsMatch) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `stale claim "${staleHiddenWeightsMatch[0]}" in ${docPath} contradicts editable scoreWeight ("${weightLabel}") field in ${adminConfigPath}`
    );
    foundFailure = true;
  }

  if (!new RegExp(`\\b${weightLabel}\\b`).test(quizNorm)) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `missing editable "${weightLabel}" field documentation in ${docPath} Quiz section required by ${adminConfigPath}`
    );
    foundFailure = true;
  }
  if (
    !new RegExp(`\\b${weightMin}\\b[^.\\n]{0,20}\\b${weightMax}\\b`).test(quizNorm) ||
    !new RegExp(`default\\s+\`?${weightDefault}\`?`, "i").test(quizNorm)
  ) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `missing ${weightLabel} range (${weightMin} to ${weightMax}) or default (${weightDefault}) in ${docPath} Quiz section required by ${adminConfigPath}`
    );
    foundFailure = true;
  }
  if (!/\bpreview\b[^.\n]{0,80}\bWeight\b|\bWeight\b[^.\n]{0,40}\bchip\b/i.test(quizNorm)) {
    fail(
      `Editing guide parity (${previewTemplatesPath} -> ${docPath})`,
      `missing "${weightLabel}" preview chip coverage in ${docPath} Quiz section required by ${previewTemplatesPath}`
    );
    foundFailure = true;
  }

  // 3) Phone filter bar table must match filterUi labels and reject stale "Vibe group heading"
  if (/\bVibe group heading\b/i.test(doc)) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `stale label "Vibe group heading" in ${docPath} contradicts filterUi.concernHeading ("${filterUiLabels.concernHeading}") in ${adminConfigPath}`
    );
    foundFailure = true;
  }
  for (const key of filterUiKeys) {
    const label = filterUiLabels[key];
    if (!filterBarSection.includes(`**${label}**`)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `missing filterUi.${key} ("${label}") in phone filter bar table of ${docPath} required by ${adminConfigPath}`
      );
      foundFailure = true;
    }
  }

  // 4) Customer email settings, Automated Email Messages (12 visible fields), and shipping cutoff controls
  if (/The two customer-email settings/i.test(doc)) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `stale heading "The two customer-email settings" in ${docPath} omits the ${customerEmailKeys.length} customer email settings in ${adminConfigPath}`
    );
    foundFailure = true;
  }
  for (const key of customerEmailKeys) {
    const label = customerEmailLabels[key];
    if (!customerEmailSection.includes(`**${label}**`)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `missing customer email setting "${label}" (${key}) in ${docPath} required by ${adminConfigPath}`
      );
      foundFailure = true;
    }
  }
  if (!customerEmailSection.includes(automationsParentLabel[1])) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `missing "${automationsParentLabel[1]}" section in ${docPath} required by ${adminConfigPath}`
    );
    foundFailure = true;
  }
  for (const { name, label } of automationsVisibleFields) {
    if (!customerEmailSection.includes(`**${label}**`)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `missing Automated Email Messages field "${label}" (${name}) in ${docPath} required by ${adminConfigPath}`
      );
      foundFailure = true;
    }
  }
  for (const hiddenKey of automationsHiddenKeys) {
    if (new RegExp(`\\b${hiddenKey}\\b`).test(doc)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `hidden operational key "${hiddenKey}" under site.automations must not be exposed in ${docPath}`
      );
      foundFailure = true;
    }
  }
  for (const [key, label] of [
    ["enableDispatchCountdown", dispatchCountdownLabel],
    ["dispatch", dispatchParentLabel[1]],
    ["cutoffHour", cutoffHourLabel],
    ["cutoffMinute", cutoffMinuteLabel]
  ]) {
    if (!customerEmailSection.includes(`**${label}**`)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `missing shipping cutoff control "${label}" (${key}) in ${docPath} required by ${adminConfigPath}`
      );
      foundFailure = true;
    }
  }

  // 5) Six walkthrough labels must match admin/config.yml and reject drifted wording
  const walkthroughChecks = [
    {
      section: walkthrough1Section,
      sectionName: "Walkthrough 1",
      key: "price",
      label: walkthroughLabels.price,
      staleRe: /\*\*Price \(USD\)\*\*/,
      staleText: "Price (USD)"
    },
    {
      section: walkthrough1Section,
      sectionName: "Walkthrough 1",
      key: "variants",
      label: walkthroughLabels.variants,
      staleRe: /expand the \*\*Variants\*\* section/,
      staleText: "Variants"
    },
    {
      section: walkthrough1Section,
      sectionName: "Walkthrough 1",
      key: "squareSkus",
      label: walkthroughLabels.squareSkus,
      staleRe: /\*\*Square SKUs\*\* field/,
      staleText: "Square SKUs"
    },
    {
      section: walkthrough2Section,
      sectionName: "Walkthrough 2",
      key: "unitPrice",
      label: walkthroughLabels.unitPrice,
      staleRe: /\*\*Discounted unit price \(\$\)\*\*/,
      staleText: "Discounted unit price ($)"
    },
    {
      section: walkthrough3Section,
      sectionName: "Walkthrough 3",
      key: "sale.price",
      label: walkthroughLabels.salePrice,
      staleRe: /\*\*Sale price \(\$\)\*\*/,
      staleText: "Sale price ($)"
    },
    {
      section: walkthrough3Section,
      sectionName: "Walkthrough 3",
      key: "originalPrice",
      label: walkthroughLabels.originalPrice,
      staleRe: /Leave \*\*Original price\*\* blank/,
      staleText: "Original price"
    }
  ];
  for (const chk of walkthroughChecks) {
    if (chk.staleRe.test(chk.section)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `stale walkthrough label "${chk.staleText}" in ${chk.sectionName} of ${docPath} contradicts ${chk.key} ("${chk.label}") in ${adminConfigPath}`
      );
      foundFailure = true;
    }
    if (!chk.section.includes(`**${chk.label}**`)) {
      fail(
        `Editing guide parity (${adminConfigPath} -> ${docPath})`,
        `missing walkthrough label "${chk.label}" (${chk.key}) in ${chk.sectionName} of ${docPath} required by ${adminConfigPath}`
      );
      foundFailure = true;
    }
  }

  // 6) Sidebar order: Social Feed Backup must be last under Global Configuration, not under Store Operations
  if (/\bSocial Feed Backup\b/.test(storeOpsSection)) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `stale placement of "Social Feed Backup" under Store Operations in ${docPath} contradicts Global Configuration singleton order in ${adminConfigPath}`
    );
    foundFailure = true;
  }
  const globalOrderLabels = globalConfigGroup.map((g) => g.label);
  const globalIndices = globalOrderLabels.map((lbl) => globalConfigSection.indexOf(`**${lbl}**`));
  if (
    globalIndices.some((idx) => idx === -1) ||
    !globalIndices.every((idx, i) => i === 0 || idx > globalIndices[i - 1])
  ) {
    fail(
      `Editing guide parity (${adminConfigPath} -> ${docPath})`,
      `Global Configuration sidebar order in ${docPath} must list ${globalOrderLabels.join(" -> ")} (with "Social Feed Backup" last) matching ${adminConfigPath}`
    );
    foundFailure = true;
  }

  // 7) Extra search words must not instruct placing symptoms/conditions there and must note hard-blocking
  const searchWordsNorm = searchWordsSection.replace(/\s+/g, " ");
  const staleSearchSynonymsMatch =
    /symptoms\s+and\s+conditions[^.\n]{0,140}(?:go\s+under|belong\s+(?:in|under))[^.\n]{0,80}Extra\s+search\s+words/i.exec(
      searchWordsNorm
    );
  if (staleSearchSynonymsMatch) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath})`,
      `stale instruction "${staleSearchSynonymsMatch[0]}" in ${docPath} contradicts search-synonyms-banned-term error in ${validationRulesPath}`
    );
    foundFailure = true;
  }
  if (
    !/Extra search words/i.test(searchWordsNorm) ||
    !/\b(?:hard-?blocks?|blocks?\s+saving)\b/i.test(searchWordsNorm)
  ) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath})`,
      `missing plain-language save-blocking note for Extra search words in ${docPath} required by ${validationRulesPath}`
    );
    foundFailure = true;
  }
  if (/\bsearch-synonyms-banned-term\b/.test(doc)) {
    fail(
      `Editing guide parity (${validationRulesPath} -> ${docPath})`,
      `internal rule ID "search-synonyms-banned-term" must not be exposed in ${docPath}; use plain-language save-blocking wording`
    );
    foundFailure = true;
  }

  // 8) Prescription hard-block note in docs/EDITING-GUIDE.md and admin/help.html
  if (
    !/\bprescription\b/i.test(claimsNorm) ||
    !/\bprescriptions\b/i.test(claimsNorm) ||
    !/\b(?:hard-?blocks?|blocks?\s+saving)\b/i.test(claimsNorm)
  ) {
    fail(
      `Editing guide parity (${claimsRulesPath}, ${validationRulesPath} -> ${docPath})`,
      `missing "prescription" / "prescriptions" hard-block note in ${docPath} required by ${claimsRulesPath} and ${validationRulesPath}`
    );
    foundFailure = true;
  }
  const helpNewNorm = helpNewSection.replace(/\s+/g, " ");
  if (
    !/\bprescription\b/i.test(helpNewNorm) ||
    !/\bprescriptions\b/i.test(helpNewNorm) ||
    !/\b(?:hard-?blocks?|blocks?\s+saving)\b/i.test(helpNewNorm)
  ) {
    fail(
      `Editing guide parity (${claimsRulesPath}, ${validationRulesPath} -> ${adminHelpPath})`,
      `missing "prescription" / "prescriptions" hard-block note in ${adminHelpPath} required by ${claimsRulesPath} and ${validationRulesPath}`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Editing guide parity: ${docPath} and ${adminHelpPath} match sidebar order, Extra search words medical blocking, prescription hard-block, bottom-right overlay dock claims banner placement, editable Quiz "${weightLabel}" (${weightMin}-${weightMax}, default ${weightDefault}), filterUi (${filterUiKeys.length} fields), customer emails (${customerEmailKeys.length} settings + ${automationsVisibleFields.length} Automated Email Messages), shipping cutoff controls, and ${walkthroughChecks.length} walkthrough labels`
  );
}

/**
 * 25. Journal hash redirect doc parity: verifies that `assets/js/journal-engine.js`
 *     (`routeJournal()`) owns legacy `#post-` hash redirects (and `assets/js/main.js`
 *     does not), and that `AGENTS.md` documents `routeJournal()` in
 *     `assets/js/journal-engine.js` rather than attributing `#post-` redirects to
 *     `main.js`.
 */
function checkJournalRedirectDocParity(root, { ok, fail }) {
  const docPath = "AGENTS.md";
  const journalPath = "assets/js/journal-engine.js";
  const mainPath = "assets/js/main.js";

  const doc = readRel(root, docPath, { fail });
  const journalSrc = readRel(root, journalPath, { fail });
  const mainSrc = readRel(root, mainPath, { fail });
  if (doc === null || journalSrc === null || mainSrc === null) return;

  // Non-vacuous source contract assertions
  const journalContracts = [
    ["routeJournal()", /\bfunction\s+routeJournal\s*\(/],
    ["#post-", /["']#post-["']/],
    ["window.location.replace()", /window\.location\.replace\s*\(/]
  ];
  for (const [token, re] of journalContracts) {
    if (!re.test(journalSrc)) {
      fail(
        `Journal redirect doc parity (${journalPath} -> ${docPath})`,
        `could not locate ${token} redirect contract in ${journalPath}`
      );
      return;
    }
  }
  if (stripJsComments(mainSrc).includes("#post-")) {
    fail(
      `Journal redirect doc parity (${mainPath} -> ${docPath})`,
      `unexpected #post- redirect handling found in ${mainPath}; update ${docPath} and ${journalPath} parity contract`
    );
    return;
  }

  const lines = doc.split(/\r?\n/);
  let foundFailure = false;

  // Negative drift guard: reject attributing #post- redirects to main.js
  const staleMainRedirectRe =
    /(?:`?(?:assets\/js\/)?main\.js`?[^.\n]{0,80}\bredirect|redirect[^.\n]{0,80}`?(?:assets\/js\/)?main\.js`?)/i;
  for (const line of lines) {
    if (!line.includes("#post-")) continue;
    const m = staleMainRedirectRe.exec(line);
    if (m) {
      fail(
        `Journal redirect doc parity (${journalPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts routeJournal() #post- redirect ownership in ${journalPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // Positive check: AGENTS.md must name routeJournal() and assets/js/journal-engine.js for #post-
  const hasJournalRedirectDoc = lines.some(
    (line) =>
      line.includes("journal.html#post-<slug>") &&
      line.includes("routeJournal()") &&
      line.includes("assets/js/journal-engine.js")
  );
  if (!hasJournalRedirectDoc) {
    fail(
      `Journal redirect doc parity (${journalPath} -> ${docPath})`,
      `missing routeJournal() / assets/js/journal-engine.js attribution for journal.html#post-<slug> in ${docPath} (live contract in ${journalPath})`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Journal redirect doc parity: ${docPath} attributes journal.html#post-<slug> redirects to routeJournal() in ${journalPath}`
  );
}

/**
 * Extracts all `widget: hidden` field names declared in `admin/config.yml`
 * (supporting both flow-style `{ name: ..., widget: hidden }` and block-style
 * YAML mappings).
 *
 * @param {string} yamlSrc
 * @returns {string[]}
 */
function extractHiddenCmsKeys(yamlSrc) {
  const keys = new Set();
  const nonCommentSrc = yamlSrc
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

  const flowRe = /-\s*\{([\s\S]*?)\}/g;
  let fm;
  while ((fm = flowRe.exec(nonCommentSrc)) !== null) {
    const body = fm[1];
    if (!/\bwidget\s*:\s*hidden\b/.test(body)) continue;
    const nameMatch = /\bname\s*:\s*["']?([A-Za-z0-9_]+)["']?/.exec(body);
    if (nameMatch) keys.add(nameMatch[1]);
  }

  const lines = nonCommentSrc.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const startMatch = /^(\s*)-\s+name\s*:\s*["']?([A-Za-z0-9_]+)["']?\s*$/.exec(lines[i]);
    if (!startMatch) continue;
    const baseIndent = startMatch[1].length;
    const fieldName = startMatch[2];
    let propIndent = null;
    for (let j = i + 1; j < lines.length; j++) {
      const nextLine = lines[j];
      if (!nextLine.trim()) continue;
      const indent = nextLine.match(/^(\s*)/)[1].length;
      if (indent <= baseIndent) break;
      if (propIndent === null) propIndent = indent;
      if (indent !== propIndent) continue;
      if (/^\s+widget\s*:\s*hidden\b/.test(nextLine)) {
        keys.add(fieldName);
        break;
      }
    }
  }

  return [...keys];
}

/**
 * 26. Editor docs hidden-key & workflow drift guard:
 *     - Extracts all `widget: hidden` keys from `admin/config.yml` and rejects
 *       backticked/code references to hidden keys (and bare non-ordinary-English
 *       identifier leaks) in editor-facing sections of `docs/EDITING-GUIDE.md`
 *       and `admin/help.html`, while ignoring ordinary English prose words such
 *       as "name", "value", or "id".
 *     - Enforces promo-stacking parity against `workers/checkout.js` across
 *       `admin/config.yml`, `docs/EDITING-GUIDE.md`, and `admin/help.html`.
 *     - Enforces 4-step quiz + optional allergen exclusions parity against
 *       `assets/js/shop-tools.js` across `admin/config.yml` and
 *       `docs/EDITING-GUIDE.md`.
 *     - Enforces `More` -> `Stripe Coupons` and `Print Packing Slip` parity
 *       against `admin/index.html` and `admin/fulfillment.js`.
 */
function checkEditorDocsHiddenKeysAndDriftParity(root, { ok, fail }) {
  const adminConfigPath = "admin/config.yml";
  const editingGuidePath = "docs/EDITING-GUIDE.md";
  const helpHtmlPath = "admin/help.html";
  const checkoutPath = "workers/checkout.js";
  const apothecaryQuizPath = "assets/js/apothecary-quiz.js";
  const adminIndexPath = "admin/index.html";
  const fulfillmentPath = "admin/fulfillment.js";
  const checkoutInternalsPath = "workers/checkout-internals.js";
  const fulfillmentRoutePath = "workers/routes/fulfillment.js";
  const shipNoticeRoutePath = "workers/routes/ship-notice.js";
  const pickupRemindersRoutePath = "workers/routes/pickup-reminders.js";
  const claimsRoutePath = "workers/routes/claims.js";
  const allergenProfilePath = "assets/js/allergen-profile.js";
  const subActionsPath = "assets/js/orders-subscriptions-actions.js";

  const adminConfigSrc = readRel(root, adminConfigPath, { fail });
  const editingGuideSrc = readRel(root, editingGuidePath, { fail });
  const helpHtmlSrc = readRel(root, helpHtmlPath, { fail });
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const apothecaryQuizSrc = readRel(root, apothecaryQuizPath, { fail });
  const adminIndexSrc = readRel(root, adminIndexPath, { fail });
  const fulfillmentSrc = readRel(root, fulfillmentPath, { fail });
  const checkoutInternalsSrc = readRel(root, checkoutInternalsPath, { fail });
  const fulfillmentRouteSrc = readRel(root, fulfillmentRoutePath, { fail });
  const shipNoticeRouteSrc = readRel(root, shipNoticeRoutePath, { fail });
  const pickupRemindersRouteSrc = readRel(root, pickupRemindersRoutePath, { fail });
  const claimsRouteSrc = readRel(root, claimsRoutePath, { fail });
  const allergenProfileSrc = readRel(root, allergenProfilePath, { fail });
  const subActionsSrc = readRel(root, subActionsPath, { fail });

  if (
    adminConfigSrc === null ||
    editingGuideSrc === null ||
    helpHtmlSrc === null ||
    checkoutSrc === null ||
    apothecaryQuizSrc === null ||
    adminIndexSrc === null ||
    fulfillmentSrc === null ||
    checkoutInternalsSrc === null ||
    fulfillmentRouteSrc === null ||
    shipNoticeRouteSrc === null ||
    pickupRemindersRouteSrc === null ||
    claimsRouteSrc === null ||
    allergenProfileSrc === null ||
    subActionsSrc === null
  ) {
    return;
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 1) Non-vacuous extraction of all widget: hidden keys from admin/config.yml
  const hiddenKeys = extractHiddenCmsKeys(adminConfigSrc);
  if (hiddenKeys.length < 10) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath})`,
      `extracted only ${hiddenKeys.length} widget: hidden keys from ${adminConfigPath} (expected >= 10)`
    );
    return;
  }

  // 2) Non-vacuous source contract: promo stacking in workers/checkout.js (+ workers/routes/checkout-discounts.js)
  const checkoutDiscountsFull = path.join(root, "workers/routes/checkout-discounts.js");
  const checkoutDiscountsSrc = fs.existsSync(checkoutDiscountsFull)
    ? fs.readFileSync(checkoutDiscountsFull, "utf8")
    : "";
  const combinedCheckoutSrc = `${checkoutSrc}\n${checkoutDiscountsSrc}`;
  const maxGcMatch = /\bconst\s+MAX_GIFT_CARDS_PER_ORDER\s*=\s*(\d+)/.exec(combinedCheckoutSrc);
  if (!maxGcMatch || !/promoDiscountCents\s*\+\s*gcGoodsAppliedCents/.test(combinedCheckoutSrc)) {
    fail(
      `Editor docs hidden-key & drift guard (${checkoutPath})`,
      `could not locate MAX_GIFT_CARDS_PER_ORDER and promoDiscountCents + gcGoodsAppliedCents stacking contract in ${checkoutPath}`
    );
    return;
  }
  const maxGiftCards = maxGcMatch[1];

  // 3) Non-vacuous source contract: enablePromoCodes & scoreWeight hints in admin/config.yml
  const promoMatch = /\bname:\s*enablePromoCodes\b/.exec(adminConfigSrc);
  const promoOpenIdx = promoMatch ? adminConfigSrc.lastIndexOf("{", promoMatch.index) : -1;
  const promoBlock =
    promoOpenIdx !== -1 ? extractBalancedBlock(adminConfigSrc, promoOpenIdx, "{", "}") : null;
  const promoHintMatch = promoBlock ? /\bhint:\s*"([^"]+)"/.exec(promoBlock) : null;
  if (!promoHintMatch) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath})`,
      `could not extract enablePromoCodes hint in ${adminConfigPath}`
    );
    return;
  }
  const promoHint = promoHintMatch[1];

  const weightMatch = /\bname:\s*scoreWeight\b/.exec(adminConfigSrc);
  const weightOpenIdx = weightMatch ? adminConfigSrc.lastIndexOf("{", weightMatch.index) : -1;
  const weightBlock =
    weightOpenIdx !== -1 ? extractBalancedBlock(adminConfigSrc, weightOpenIdx, "{", "}") : null;
  const weightHintMatch = weightBlock ? /\bhint:\s*"([^"]+)"/.exec(weightBlock) : null;
  if (!weightHintMatch) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath})`,
      `could not extract scoreWeight hint in ${adminConfigPath}`
    );
    return;
  }
  const weightHint = weightHintMatch[1];

  // 4) Non-vacuous source contract: optional multi-select allergen step in assets/js/apothecary-quiz.js
  if (
    !/\bexcludedAllergens\b/.test(apothecaryQuizSrc) ||
    !/\ballergenStepIdx\b/.test(apothecaryQuizSrc) ||
    !/type\s*===\s*["']multi["']/.test(apothecaryQuizSrc)
  ) {
    fail(
      `Editor docs hidden-key & drift guard (${apothecaryQuizPath})`,
      `could not locate multi-select allergen step contract (excludedAllergens / allergenStepIdx) in ${apothecaryQuizPath}`
    );
    return;
  }

  // 5) Non-vacuous source contract: More menu -> Stripe Coupons & Copy Market Post, Print Packing Slip,
  //    Live Inventory controls (#inventory-filter-chips, #inventory-sort-low, #inventory-print-prep),
  //    and All Orders Export CSV (#fulfillment-export-csv)
  const moreMenuIdx = adminIndexSrc.indexOf('id="fulfillment-more-btn"');
  const stripeCouponsIdx = adminIndexSrc.indexOf("Stripe Coupons");
  if (moreMenuIdx === -1 || stripeCouponsIdx === -1 || stripeCouponsIdx < moreMenuIdx) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath})`,
      `could not verify #fulfillment-more-btn wrapping Stripe Coupons in ${adminIndexPath}`
    );
    return;
  }
  const copyMarketsIdx = adminIndexSrc.indexOf('id="fulfillment-copy-markets"');
  if (
    copyMarketsIdx === -1 ||
    copyMarketsIdx < moreMenuIdx ||
    !adminIndexSrc.includes("Copy Market Post")
  ) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath})`,
      `could not verify #fulfillment-copy-markets ("Copy Market Post") under #fulfillment-more-btn in ${adminIndexPath}`
    );
    return;
  }
  for (const [idAttr, label] of [
    ['id="inventory-filter-chips"', "#inventory-filter-chips"],
    ['id="inventory-sort-low"', "#inventory-sort-low"],
    ['id="inventory-print-prep"', "#inventory-print-prep"],
    ['id="fulfillment-export-csv"', "#fulfillment-export-csv"]
  ]) {
    if (!adminIndexSrc.includes(idAttr)) {
      fail(
        `Editor docs hidden-key & drift guard (${adminIndexPath})`,
        `could not locate ${label} control in ${adminIndexPath}`
      );
      return;
    }
  }
  if (!fulfillmentSrc.includes("Print Packing Slip")) {
    fail(
      `Editor docs hidden-key & drift guard (${fulfillmentPath})`,
      `could not locate "Print Packing Slip" control in ${fulfillmentPath}`
    );
    return;
  }

  // 6) Non-vacuous source contract: shop.giftWrap child fields omit condition: in admin/config.yml
  const configLines = adminConfigSrc.split(/\r?\n/);
  const giftWrapStartIdx = configLines.findIndex((line) => /^\s*-\s+name:\s*giftWrap\b/.test(line));
  if (giftWrapStartIdx === -1) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath})`,
      `could not locate shop.giftWrap field definition in ${adminConfigPath}`
    );
    return;
  }
  const giftWrapIndent = configLines[giftWrapStartIdx].match(/^(\s*)/)[1].length;
  const giftWrapLines = [configLines[giftWrapStartIdx]];
  for (let i = giftWrapStartIdx + 1; i < configLines.length; i++) {
    const line = configLines[i];
    if (line.trim() === "" || /^\s*#/.test(line)) {
      giftWrapLines.push(line);
      continue;
    }
    const indent = line.match(/^(\s*)/)[1].length;
    if (indent <= giftWrapIndent) break;
    giftWrapLines.push(line);
  }

  const giftWrapChildBlocks = {};
  for (const childName of ["enabled", "label", "description", "price"]) {
    const childRe = new RegExp(`^(\\s*)-\\s+(?:\\{[^}]*\\b)?name:\\s*${childName}\\b`);
    const childIdx = giftWrapLines.findIndex((line) => childRe.test(line));
    if (childIdx === -1) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath})`,
        `could not locate shop.giftWrap.${childName} field definition in ${adminConfigPath}`
      );
      return;
    }
    const childIndent = giftWrapLines[childIdx].match(/^(\s*)/)[1].length;
    const blockLines = [giftWrapLines[childIdx]];
    for (let i = childIdx + 1; i < giftWrapLines.length; i++) {
      const line = giftWrapLines[i];
      if (line.trim() === "" || /^\s*#/.test(line)) {
        blockLines.push(line);
        continue;
      }
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent <= childIndent) break;
      blockLines.push(line);
    }
    giftWrapChildBlocks[childName] = blockLines.join("\n");
  }

  let foundFailure = false;

  for (const childName of ["label", "description", "price"]) {
    const childBlock = giftWrapChildBlocks[childName];
    if (
      /^\s*condition\s*:/m.test(childBlock) ||
      /^[^\n]*\{[^}\n]*\bcondition\s*:/m.test(childBlock)
    ) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath})`,
        `shop.giftWrap.${childName} must omit condition: in ${adminConfigPath} so paused gift wrap fields stay editable`
      );
      foundFailure = true;
    }
  }

  // Strip developer-only Section 5 from docs/EDITING-GUIDE.md before scanning editor prose
  const editorFacingGuide = editingGuideSrc.replace(
    /^## 5\. The "Edit the File" Way[\s\S]*?(?=^## 6\.)/m,
    ""
  );
  const helpWithoutComments = helpHtmlSrc.replace(/<!--[\s\S]*?-->/g, "");
  const helpVisibleText = helpWithoutComments.replace(/<[^>]+>/g, " ");

  const ordinaryEnglishHiddenKeys = new Set(["value", "id", "name", "step"]);

  for (const key of hiddenKeys) {
    const escaped = escapeRe(key);
    const guideCodeRe = new RegExp("`" + escaped + "`");
    if (guideCodeRe.test(editorFacingGuide)) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
        `widget: hidden key "\`${key}\`" is exposed in editor-facing prose in ${editingGuidePath}`
      );
      foundFailure = true;
    }

    const helpCodeRe = new RegExp(`<code>\\s*${escaped}\\s*</code>|\`${escaped}\``);
    if (helpCodeRe.test(helpWithoutComments)) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
        `widget: hidden key "${key}" is exposed in code markup in ${helpHtmlPath}`
      );
      foundFailure = true;
    }

    if (!ordinaryEnglishHiddenKeys.has(key)) {
      const bareIdentRe = new RegExp(`\\b${escaped}\\b`);
      if (bareIdentRe.test(editorFacingGuide)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `widget: hidden identifier "${key}" is exposed in editor-facing prose in ${editingGuidePath}`
        );
        foundFailure = true;
      }
      if (bareIdentRe.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `widget: hidden identifier "${key}" is exposed in ${helpHtmlPath}`
        );
        foundFailure = true;
      }
    }
  }

  // Promo-stacking drift checks
  const contradictoryPromoRe =
    /can(?:'t|not)\s+(?:combine|stack)\s+with\s+gift\s+cards|do(?:es)?\s+not\s+(?:combine|stack)\s+with\s+gift\s+cards/i;
  const promoStackRequiredRe = new RegExp(
    `(?:stack|combine)s?\\s+with\\s+up\\s+to\\s+${maxGiftCards}\\s+gift\\s+cards`,
    "i"
  );

  for (const [labelPath, text] of [
    [adminConfigPath, promoHint],
    [editingGuidePath, editingGuideSrc],
    [helpHtmlPath, helpVisibleText]
  ]) {
    const norm = text.replace(/\s+/g, " ");
    const badMatch = contradictoryPromoRe.exec(norm);
    if (badMatch) {
      fail(
        `Editor docs hidden-key & drift guard (${checkoutPath} -> ${labelPath})`,
        `contradictory promo-stacking claim "${badMatch[0]}" in ${labelPath} contradicts MAX_GIFT_CARDS_PER_ORDER = ${maxGiftCards} stacking in ${checkoutPath}`
      );
      foundFailure = true;
    }
    if (!promoStackRequiredRe.test(norm)) {
      fail(
        `Editor docs hidden-key & drift guard (${checkoutPath} -> ${labelPath})`,
        `missing "stack with up to ${maxGiftCards} gift cards" promo-stacking documentation in ${labelPath} required by ${checkoutPath}`
      );
      foundFailure = true;
    }
  }

  // 4-step quiz + optional allergen exclusions drift checks
  const staleThreeStepRe = /\b(?:3-step|three-step)\s+quiz\b/i;
  for (const [labelPath, text] of [
    [editingGuidePath, editingGuideSrc],
    [helpHtmlPath, helpVisibleText]
  ]) {
    const m = staleThreeStepRe.exec(text);
    if (m) {
      fail(
        `Editor docs hidden-key & drift guard (${apothecaryQuizPath} -> ${labelPath})`,
        `stale "${m[0]}" wording in ${labelPath} contradicts 4-step quiz with optional allergen step in ${apothecaryQuizPath}`
      );
      foundFailure = true;
    }
  }

  const quizSection = extractMarkdownSection(
    editingGuideSrc,
    /^#### G\. Interactive Apothecary Product Quiz\b/m,
    /^## /m
  );
  const quizNorm = (quizSection || "").replace(/\s+/g, " ");
  if (!/\b4-step\s+quiz\b/i.test(quizNorm) || !/\ballergen/i.test(quizNorm)) {
    fail(
      `Editor docs hidden-key & drift guard (${apothecaryQuizPath} -> ${editingGuidePath})`,
      `Quiz section in ${editingGuidePath} must document the 4-step quiz and optional allergen exclusions step`
    );
    foundFailure = true;
  }
  if (
    /\bthe\s+three\s+answers\b/i.test(weightHint) ||
    !/\b4-step\s+quiz\b/i.test(weightHint) ||
    !/\ballergen/i.test(weightHint)
  ) {
    fail(
      `Editor docs hidden-key & drift guard (${apothecaryQuizPath} -> ${adminConfigPath})`,
      `scoreWeight hint in ${adminConfigPath} must describe the 4-step quiz and optional allergen exclusions step instead of "the three answers"`
    );
    foundFailure = true;
  }

  // More menu -> Stripe Coupons & Print Packing Slip checks
  const helpNorm = helpWithoutComments.replace(/\s+/g, " ");
  if (/<b>Orders &amp; Fulfillment<\/b>\s+and\s+press\s+<b>Stripe Coupons<\/b>/i.test(helpNorm)) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${helpHtmlPath})`,
      `stale direct Stripe Coupons path in ${helpHtmlPath}; must route through <b>More</b> menu per ${adminIndexPath}`
    );
    foundFailure = true;
  }
  if (
    !/<b>More<\/b>[^.]{0,40}<b>Stripe Coupons<\/b>/i.test(helpNorm) ||
    !helpNorm.includes("<b>Print Packing Slip</b>")
  ) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath}, ${fulfillmentPath} -> ${helpHtmlPath})`,
      `${helpHtmlPath} must document <b>More</b> -> <b>Stripe Coupons</b> and <b>Print Packing Slip</b>`
    );
    foundFailure = true;
  }
  if (
    !/Orders & Fulfillment\s*(?:→|->)\s*More\s*(?:→|->)\s*Stripe Coupons|`Orders & Fulfillment`\s*(?:→|->)\s*`More`\s*(?:→|->)\s*`Stripe Coupons`/.test(
      editingGuideSrc
    ) ||
    !editingGuideSrc.includes("Print Packing Slip")
  ) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath}, ${fulfillmentPath} -> ${editingGuidePath})`,
      `${editingGuidePath} must document Orders & Fulfillment -> More -> Stripe Coupons and Print Packing Slip`
    );
    foundFailure = true;
  }

  // Shipped Fulfillment & Live Inventory controls parity (Copy Market Post, Live Inventory chips,
  // Low Stock First, Print Market Prep, Export CSV)
  const helpControlChecks = [
    [
      /<b>More<\/b>[^.]{0,40}<b>Copy Market Post<\/b>/i.test(helpNorm),
      "<b>More</b> -> <b>Copy Market Post</b>"
    ],
    [
      /<b>Low Stock \((?:&le;|≤|<=)5\)<\/b>/i.test(helpNorm) &&
        helpNorm.includes("<b>Sold Out</b>") &&
        helpNorm.includes("<b>Waitlist</b>"),
      "Live Inventory filter chips (<b>Low Stock (&le;5)</b>, <b>Sold Out</b>, <b>Waitlist</b>)"
    ],
    [helpNorm.includes("<b>Low Stock First</b>"), "<b>Low Stock First</b>"],
    [helpNorm.includes("<b>Print Market Prep</b>"), "<b>Print Market Prep</b>"],
    [
      /<b>All Orders<\/b>[^.]{0,40}<b>Export CSV<\/b>/i.test(helpNorm),
      "<b>All Orders</b> -> <b>Export CSV</b>"
    ]
  ];
  for (const [ok, label] of helpControlChecks) {
    if (!ok) {
      fail(
        `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${helpHtmlPath})`,
        `${helpHtmlPath} must document ${label}`
      );
      foundFailure = true;
    }
  }

  const guideControlChecks = [
    [
      /Orders & Fulfillment\s*(?:→|->)\s*More\s*(?:→|->)\s*Copy Market Post|`Orders & Fulfillment`\s*(?:→|->)\s*`More`\s*(?:→|->)\s*`Copy Market Post`/.test(
        editingGuideSrc
      ),
      "Orders & Fulfillment -> More -> Copy Market Post"
    ],
    [
      /Low Stock \((?:≤|<=)5\)/.test(editingGuideSrc) &&
        editingGuideSrc.includes("Sold Out") &&
        editingGuideSrc.includes("Waitlist"),
      "Live Inventory filter chips (Low Stock (<=5), Sold Out, Waitlist)"
    ],
    [editingGuideSrc.includes("Low Stock First"), "Low Stock First"],
    [editingGuideSrc.includes("Print Market Prep"), "Print Market Prep"],
    [/All Orders[\s\S]{0,80}Export CSV/.test(editingGuideSrc), "All Orders -> Export CSV"]
  ];
  for (const [ok, label] of guideControlChecks) {
    if (!ok) {
      fail(
        `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${editingGuidePath})`,
        `${editingGuidePath} must document ${label}`
      );
      foundFailure = true;
    }
  }

  // Fulfillment tab parity: every .fulfillment-tab label in admin/index.html must
  // appear in admin/help.html (<b>...</b>) and docs/EDITING-GUIDE.md.
  const decodeHtmlEntities = (s) =>
    s
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

  const tabsContainerMatch =
    /<div\b[^>]*class=["'][^"']*\bfulfillment-tabs\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(
      adminIndexSrc
    );
  const fulfillmentTabLabels = [];
  if (tabsContainerMatch) {
    const tabBtnRe =
      /<button\b[^>]*class=["'][^"']*\bfulfillment-tab\b[^"']*["'][^>]*>([\s\S]*?)<\/button>/gi;
    let tabMatch;
    while ((tabMatch = tabBtnRe.exec(tabsContainerMatch[1])) !== null) {
      const label = decodeHtmlEntities(tabMatch[1].replace(/<[^>]+>/g, ""))
        .replace(/\s+/g, " ")
        .trim();
      if (label) fulfillmentTabLabels.push(label);
    }
  }
  if (fulfillmentTabLabels.length === 0) {
    fail(
      `Editor docs hidden-key & drift guard (${adminIndexPath})`,
      `extracted 0 .fulfillment-tab labels from .fulfillment-tabs in ${adminIndexPath}`
    );
    foundFailure = true;
  } else {
    const helpBoldLabels = new Set(
      [...helpWithoutComments.matchAll(/<b>([\s\S]*?)<\/b>/gi)].map((m) =>
        decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ""))
          .replace(/\s+/g, " ")
          .trim()
      )
    );
    for (const tabLabel of fulfillmentTabLabels) {
      if (!helpBoldLabels.has(tabLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must document fulfillment tab <b>${tabLabel}</b>`
        );
        foundFailure = true;
      }
      if (!editingGuideSrc.includes(tabLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${editingGuidePath})`,
          `${editingGuidePath} must document fulfillment tab "${tabLabel}"`
        );
        foundFailure = true;
      }
    }

    // Order Claims parity: action buttons, status pills, resolution note, and gift-recipient
    // email rule from admin/fulfillment.js must appear in admin/help.html and docs/EDITING-GUIDE.md.
    const claimActionsBlock = /CLAIM_ACTION_BUTTONS\s*=\s*\[([\s\S]*?)\];/.exec(fulfillmentSrc);
    const claimActionLabels = claimActionsBlock
      ? [...claimActionsBlock[1].matchAll(/\blabel\s*:\s*["']([^"']+)["']/g)].map((m) => m[1])
      : [];
    const claimStatusBlock = /CLAIM_STATUS_LABELS_MAP\s*=\s*\{([\s\S]*?)\};/.exec(fulfillmentSrc);
    const claimStatusLabels = claimStatusBlock
      ? [...claimStatusBlock[1].matchAll(/:\s*["']([^"']+)["']/g)].map((m) => m[1])
      : [];

    if (
      claimActionLabels.length === 0 ||
      claimStatusLabels.length === 0 ||
      !fulfillmentSrc.includes("Resolution note")
    ) {
      fail(
        `Editor docs hidden-key & drift guard (${fulfillmentPath})`,
        `could not extract CLAIM_ACTION_BUTTONS, CLAIM_STATUS_LABELS_MAP, and Resolution note from ${fulfillmentPath}`
      );
      foundFailure = true;
    } else {
      for (const reqLabel of [
        "Order Claim",
        "Resolution note",
        ...claimActionLabels,
        ...claimStatusLabels
      ]) {
        if (!helpBoldLabels.has(reqLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${helpHtmlPath})`,
            `${helpHtmlPath} must document Order Claims control/status <b>${reqLabel}</b>`
          );
          foundFailure = true;
        }
        if (!editingGuideSrc.includes(reqLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${editingGuidePath})`,
            `${editingGuidePath} must document Order Claims control/status "${reqLabel}"`
          );
          foundFailure = true;
        }
      }
      const giftNoEmailRe = /gift-recipient[\s\S]{0,60}no buyer email/i;
      if (!giftNoEmailRe.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must note that gift-recipient claims send no buyer email`
        );
        foundFailure = true;
      }
      if (!giftNoEmailRe.test(editingGuideSrc)) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${editingGuidePath})`,
          `${editingGuidePath} must note that gift-recipient claims send no buyer email`
        );
        foundFailure = true;
      }
    }

    // Order Holds parity: HOLD SHIPMENT, WORKSHOP SEAT TRANSFER, Mark Resolved, Decline Request,
    // and automated buyer status email from admin/fulfillment.js + workers/routes/fulfillment.js.
    const holdRequiredLabels = [
      "HOLD SHIPMENT",
      "WORKSHOP SEAT TRANSFER",
      "Mark Resolved",
      "Decline Request"
    ];
    const hasHoldUiContract = holdRequiredLabels.every((lbl) => fulfillmentSrc.includes(lbl));
    const hasHoldRouteContract =
      fulfillmentRouteSrc.includes("handleResolveChangeRequest") &&
      fulfillmentRouteSrc.includes("changeRequestStatusUpdateEmail") &&
      fulfillmentRouteSrc.includes("cancelScheduledGiftCardDeliveries");
    if (!hasHoldUiContract || !hasHoldRouteContract) {
      fail(
        `Editor docs hidden-key & drift guard (${fulfillmentPath})`,
        `could not verify Order Holds contract (HOLD SHIPMENT, WORKSHOP SEAT TRANSFER, Mark Resolved, Decline Request, handleResolveChangeRequest) in ${fulfillmentPath} and ${fulfillmentRoutePath}`
      );
      foundFailure = true;
    } else {
      for (const holdLabel of holdRequiredLabels) {
        if (!helpBoldLabels.has(holdLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${helpHtmlPath})`,
            `${helpHtmlPath} must document Order Holds label <b>${holdLabel}</b>`
          );
          foundFailure = true;
        }
        if (!editingGuideSrc.includes(holdLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${fulfillmentPath} -> ${editingGuidePath})`,
            `${editingGuidePath} must document Order Holds label "${holdLabel}"`
          );
          foundFailure = true;
        }
      }
      const buyerStatusEmailRe = /buyer\s+status\s+email/i;
      if (!buyerStatusEmailRe.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentRoutePath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must document that closing a hold sends an automated buyer status email`
        );
        foundFailure = true;
      }
      if (!buyerStatusEmailRe.test(editingGuideSrc)) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentRoutePath} -> ${editingGuidePath})`,
          `${editingGuidePath} must document that closing a hold sends an automated buyer status email`
        );
        foundFailure = true;
      }
    }

    // Exchange claim replacement variants parity (workers/routes/claims.js).
    const hasExchangeVariantContract =
      /\brequestedVariant\b/.test(claimsRouteSrc) &&
      /claimType\s*===\s*["']exchange["']/.test(claimsRouteSrc);
    if (!hasExchangeVariantContract) {
      fail(
        `Editor docs hidden-key & drift guard (${claimsRoutePath})`,
        `could not verify exchange claim replacement-variant contract (requestedVariant) in ${claimsRoutePath}`
      );
      foundFailure = true;
    } else {
      const claimedItemsRe = /claimed\s+line\s+items/i;
      const replacementVariantRe = /replacement-variant/i;
      for (const [docPath, text] of [
        [helpHtmlPath, helpVisibleText],
        [editingGuidePath, editingGuideSrc]
      ]) {
        if (!claimedItemsRe.test(text) || !replacementVariantRe.test(text)) {
          fail(
            `Editor docs hidden-key & drift guard (${claimsRoutePath} -> ${docPath})`,
            `${docPath} must document claimed line items and replacement-variant choices on exchange claims`
          );
          foundFailure = true;
        }
      }
    }

    // Subscribe & Save 10% parity (workers/checkout-internals.js): four eligible categories,
    // 10% discount, 30/60/90-day cadences, and /orders.html customer self-service.
    const subCatsMatch = /SUBSCRIBE_ELIGIBLE_CATEGORIES\s*=\s*new\s+Set\(\[([^\]]+)\]\)/.exec(
      checkoutInternalsSrc
    );
    const subCats = subCatsMatch
      ? [...subCatsMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
      : [];
    const subDiscountMatch = /SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT\s*=\s*(\d+)/.exec(
      checkoutInternalsSrc
    );
    const hasSubIntervals =
      checkoutInternalsSrc.includes('"every-30-days"') &&
      checkoutInternalsSrc.includes('"every-60-days"') &&
      checkoutInternalsSrc.includes('"every-90-days"');
    if (subCats.length < 4 || !subDiscountMatch || !hasSubIntervals) {
      fail(
        `Editor docs hidden-key & drift guard (${checkoutInternalsPath})`,
        `could not verify SUBSCRIBE_ELIGIBLE_CATEGORIES, SUBSCRIBE_DEFAULT_DISCOUNT_PERCENT, and 30/60/90-day SUBSCRIBE_INTERVALS in ${checkoutInternalsPath}`
      );
      foundFailure = true;
    } else {
      const subDiscountPct = subDiscountMatch[1];
      const subTitleRe = new RegExp(`Subscribe\\s*(?:&|&amp;)\\s*Save\\s*${subDiscountPct}%`, "i");
      const subCadenceRe = /\b30\b[\s\S]{0,20}\b60\b[\s\S]{0,20}\b90\b[\s\S]{0,20}day/i;
      for (const [docPath, text] of [
        [helpHtmlPath, helpVisibleText],
        [editingGuidePath, editingGuideSrc]
      ]) {
        const missingCats = subCats.filter(
          (cat) => !new RegExp(`\\b${escapeRe(cat)}\\b`, "i").test(text)
        );
        if (
          !subTitleRe.test(text) ||
          missingCats.length > 0 ||
          !subCadenceRe.test(text) ||
          !text.includes("/orders.html")
        ) {
          fail(
            `Editor docs hidden-key & drift guard (${checkoutInternalsPath} -> ${docPath})`,
            `${docPath} must document Subscribe & Save ${subDiscountPct}% (${subCats.join(", ")}), 30/60/90-day cadences, and /orders.html self-service`
          );
          foundFailure = true;
        }
      }
    }

    // Persistent shopper allergen profile & PDP warning banner parity
    // (assets/js/allergen-profile.js + admin/config.yml Allergens & exclusions).
    const hasAllergenProfileContract =
      allergenProfileSrc.includes("syncPdpConflicts") &&
      allergenProfileSrc.includes("pdpAllergenBanner");
    const allergensFieldMatch = /\bname:\s*allergens\b[\s\S]{0,120}\blabel:\s*"([^"]+)"/.exec(
      adminConfigSrc
    );
    const allergensLabel = allergensFieldMatch ? allergensFieldMatch[1] : "";
    if (!hasAllergenProfileContract || !allergensLabel) {
      fail(
        `Editor docs hidden-key & drift guard (${allergenProfilePath})`,
        `could not verify syncPdpConflicts/pdpAllergenBanner in ${allergenProfilePath} and Allergens & exclusions label in ${adminConfigPath}`
      );
      foundFailure = true;
    } else {
      if (!helpBoldLabels.has(allergensLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must document <b>${allergensLabel}</b>`
        );
        foundFailure = true;
      }
      if (!editingGuideSrc.includes(allergensLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `${editingGuidePath} must document "${allergensLabel}"`
        );
        foundFailure = true;
      }
      const persistAllergenRe = /allergen\s+exclusions\s+persist/i;
      const pdpBannerRe = /warning\s+banner/i;
      for (const [docPath, text] of [
        [helpHtmlPath, helpVisibleText],
        [editingGuidePath, editingGuideSrc]
      ]) {
        if (!persistAllergenRe.test(text) || !pdpBannerRe.test(text)) {
          fail(
            `Editor docs hidden-key & drift guard (${allergenProfilePath} -> ${docPath})`,
            `${docPath} must document persistent shopper allergen exclusions and PDP warning banners`
          );
          foundFailure = true;
        }
      }
    }

    // Internal code/storage identifiers for holds, claims, subscriptions, and allergen profiles
    // must not leak into editor-facing prose.
    const forbiddenInternalIds = [
      "requestedVariant",
      "resolution_note",
      "yallternative-gift-card",
      "yl_allergen_profile_v1",
      "pickupReminderIntro",
      "reschedule_pickup",
      "convert_to_shipping",
      "ready_for_pickup"
    ];
    for (const internalId of forbiddenInternalIds) {
      const idRe = new RegExp(`\\b${escapeRe(internalId)}\\b`);
      if (idRe.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${helpHtmlPath})`,
          `internal identifier "${internalId}" must not be exposed in ${helpHtmlPath}`
        );
        foundFailure = true;
      }
      if (idRe.test(editorFacingGuide)) {
        fail(
          `Editor docs hidden-key & drift guard (${editingGuidePath})`,
          `internal identifier "${internalId}" must not be exposed in editor-facing prose in ${editingGuidePath}`
        );
        foundFailure = true;
      }
    }
    if (/`allergens`/.test(editorFacingGuide)) {
      fail(
        `Editor docs hidden-key & drift guard (${editingGuidePath})`,
        `raw YAML key "\`allergens\`" must not be exposed in editor-facing prose in ${editingGuidePath}`
      );
      foundFailure = true;
    }
    if (/<code>\s*allergens\s*<\/code>|`allergens`/.test(helpWithoutComments)) {
      fail(
        `Editor docs hidden-key & drift guard (${helpHtmlPath})`,
        `raw YAML key "allergens" must not be exposed in code markup in ${helpHtmlPath}`
      );
      foundFailure = true;
    }

    // Pickup cutoff parity: pickupCutoffHours in admin/config.yml (Upcoming pop-ups &
    // Workshops & classes) must be documented by its human label in admin/help.html and
    // docs/EDITING-GUIDE.md without leaking the raw YAML key name.
    const pickupCutoffBlocks = [];
    const pickupKeyRe = /\bname:\s*pickupCutoffHours\b/g;
    let pickupMatch;
    while ((pickupMatch = pickupKeyRe.exec(adminConfigSrc)) !== null) {
      const openIdx = adminConfigSrc.lastIndexOf("{", pickupMatch.index);
      if (openIdx !== -1) {
        const block = extractBalancedBlock(adminConfigSrc, openIdx, "{", "}");
        if (block) pickupCutoffBlocks.push(block);
      }
    }
    const pickupLabelMatch =
      pickupCutoffBlocks.length > 0 ? /\blabel:\s*"([^"]+)"/.exec(pickupCutoffBlocks[0]) : null;
    const pickupLabel = pickupLabelMatch ? pickupLabelMatch[1] : "";
    const pickupRangeValid =
      pickupCutoffBlocks.length >= 2 &&
      pickupCutoffBlocks.every(
        (b) =>
          b.includes(`label: "${pickupLabel}"`) &&
          /\bmin:\s*0\b/.test(b) &&
          /\bmax:\s*168\b/.test(b)
      );

    if (!pickupLabel || !pickupRangeValid) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath})`,
        `could not verify pickupCutoffHours ("Pickup cutoff (hours before start)", 0-168) on both Upcoming pop-ups and Workshops & classes in ${adminConfigPath}`
      );
      foundFailure = true;
    } else {
      if (!helpBoldLabels.has(pickupLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must document <b>${pickupLabel}</b>`
        );
        foundFailure = true;
      }
      if (!editingGuideSrc.includes(pickupLabel)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `${editingGuidePath} must document "${pickupLabel}"`
        );
        foundFailure = true;
      }
      const cutoffHoursRe = /\b0\b[\s\S]{0,16}\b168\b[\s\S]{0,40}Eastern Time/i;
      const cutoffFallbackRe = /6\s*PM\s*ET[\s\S]{0,40}evening before/i;
      if (!cutoffHoursRe.test(helpVisibleText) || !cutoffFallbackRe.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `${helpHtmlPath} must document 0 to 168 hours in Eastern Time and the 6 PM ET evening-before default for "${pickupLabel}"`
        );
        foundFailure = true;
      }
      if (!cutoffHoursRe.test(editingGuideSrc) || !cutoffFallbackRe.test(editingGuideSrc)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `${editingGuidePath} must document 0 to 168 hours in Eastern Time and the 6 PM ET evening-before default for "${pickupLabel}"`
        );
        foundFailure = true;
      }
      if (/\bpickupCutoffHours\b/.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `raw YAML key "pickupCutoffHours" must not be exposed in ${helpHtmlPath}`
        );
        foundFailure = true;
      }
      if (/\bpickupCutoffHours\b/.test(editorFacingGuide)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `raw YAML key "pickupCutoffHours" must not be exposed in editor-facing prose in ${editingGuidePath}`
        );
        foundFailure = true;
      }
    }

    // Customer Reviews tags parity: skinType ("Skin type") and scentFeel ("Scent strength")
    // in admin/config.yml must be documented by their human labels in admin/help.html and
    // docs/EDITING-GUIDE.md without leaking raw YAML key names.
    const reviewTagSpecs = [
      { key: "skinType", expectedOptions: ["Dry", "Normal", "Sensitive", "Oily/Combo"] },
      { key: "scentFeel", expectedOptions: ["Subtle", "Balanced", "Bold"] }
    ];
    for (const { key, expectedOptions } of reviewTagSpecs) {
      const keyMatch = new RegExp(`\\bname:\\s*${key}\\b`).exec(adminConfigSrc);
      const openIdx = keyMatch ? adminConfigSrc.lastIndexOf("{", keyMatch.index) : -1;
      const block = openIdx !== -1 ? extractBalancedBlock(adminConfigSrc, openIdx, "{", "}") : null;
      const labelMatch = block ? /\blabel:\s*"([^"]+)"/.exec(block) : null;
      const label = labelMatch ? labelMatch[1] : "";
      const hasAllOptions =
        Boolean(block) && expectedOptions.every((opt) => block.includes(`"${opt}"`));

      if (!label || !hasAllOptions) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath})`,
          `could not verify Customer Reviews ${key} select field and options (${expectedOptions.join(", ")}) in ${adminConfigPath}`
        );
        foundFailure = true;
      } else {
        if (!helpBoldLabels.has(label)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
            `${helpHtmlPath} must document <b>${label}</b>`
          );
          foundFailure = true;
        }
        if (!editingGuideSrc.includes(label)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
            `${editingGuidePath} must document "${label}"`
          );
          foundFailure = true;
        }
        const rawKeyRe = new RegExp(`\\b${key}\\b`);
        if (rawKeyRe.test(helpVisibleText)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
            `raw YAML key "${key}" must not be exposed in ${helpHtmlPath}`
          );
          foundFailure = true;
        }
        if (rawKeyRe.test(editorFacingGuide)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
            `raw YAML key "${key}" must not be exposed in editor-facing prose in ${editingGuidePath}`
          );
          foundFailure = true;
        }
      }
    }

    // Site Settings welcomeOffer parity: welcomeOffer object and its child fields
    // (enabled, pillLabel, announcementLabel) in admin/config.yml must be documented
    // by their human labels in admin/help.html and docs/EDITING-GUIDE.md without
    // leaking the raw YAML key name.
    const welcomeOfferStartIdx = configLines.findIndex((line) =>
      /^\s*-\s+name:\s*welcomeOffer\b/.test(line)
    );
    let welcomeOfferText = "";
    if (welcomeOfferStartIdx !== -1) {
      const welcomeOfferIndent = configLines[welcomeOfferStartIdx].match(/^(\s*)/)[1].length;
      const welcomeOfferLines = [configLines[welcomeOfferStartIdx]];
      for (let i = welcomeOfferStartIdx + 1; i < configLines.length; i++) {
        const line = configLines[i];
        if (line.trim() === "" || /^\s*#/.test(line)) {
          welcomeOfferLines.push(line);
          continue;
        }
        const indent = line.match(/^(\s*)/)[1].length;
        if (indent <= welcomeOfferIndent) break;
        welcomeOfferLines.push(line);
      }
      welcomeOfferText = welcomeOfferLines.join("\n");
    }

    const welcomeParentLabelMatch = welcomeOfferText
      ? /^\s*label:\s*"([^"]+)"/m.exec(welcomeOfferText)
      : null;
    const welcomeParentLabel = welcomeParentLabelMatch ? welcomeParentLabelMatch[1] : "";
    const welcomeChildLabels = {};
    for (const childKey of ["enabled", "pillLabel", "announcementLabel"]) {
      const childMatch = new RegExp(`\\bname:\\s*${childKey}\\b`).exec(welcomeOfferText);
      const childOpenIdx = childMatch ? welcomeOfferText.lastIndexOf("{", childMatch.index) : -1;
      const childBlock =
        childOpenIdx !== -1 ? extractBalancedBlock(welcomeOfferText, childOpenIdx, "{", "}") : null;
      const childLabelMatch = childBlock ? /\blabel:\s*"([^"]+)"/.exec(childBlock) : null;
      welcomeChildLabels[childKey] = childLabelMatch ? childLabelMatch[1] : "";
    }

    if (
      !welcomeParentLabel ||
      !welcomeChildLabels.enabled ||
      !welcomeChildLabels.pillLabel ||
      !welcomeChildLabels.announcementLabel
    ) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath})`,
        `could not verify site.welcomeOffer ("Welcome 10% Off Offer (Pill & Banner Trigger)") and its enabled/pillLabel/announcementLabel fields in ${adminConfigPath}`
      );
      foundFailure = true;
    } else {
      const welcomeLabels = [
        welcomeParentLabel,
        welcomeChildLabels.enabled,
        welcomeChildLabels.pillLabel,
        welcomeChildLabels.announcementLabel
      ];
      for (const wLabel of welcomeLabels) {
        if (!helpBoldLabels.has(wLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
            `${helpHtmlPath} must document <b>${wLabel}</b>`
          );
          foundFailure = true;
        }
        if (!editingGuideSrc.includes(wLabel)) {
          fail(
            `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
            `${editingGuidePath} must document "${wLabel}"`
          );
          foundFailure = true;
        }
      }
      if (/\bwelcomeOffer\b/.test(helpVisibleText)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
          `raw YAML key "welcomeOffer" must not be exposed in ${helpHtmlPath}`
        );
        foundFailure = true;
      }
      if (/\bwelcomeOffer\b/.test(editorFacingGuide)) {
        fail(
          `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
          `raw YAML key "welcomeOffer" must not be exposed in editor-facing prose in ${editingGuidePath}`
        );
        foundFailure = true;
      }
    }
  }

  // Sveltia CMS 5.26+ create-button label & Products filter wording drift checks
  const staleCreateLabelRe = /\b(?:New Product|New Post)\b/;
  for (const [labelPath, text] of [
    [adminConfigPath, adminConfigSrc],
    [editingGuidePath, editingGuideSrc],
    [helpHtmlPath, helpVisibleText]
  ]) {
    const staleMatch = staleCreateLabelRe.exec(text);
    if (staleMatch) {
      fail(
        `Editor docs hidden-key & drift guard (${adminIndexPath} -> ${labelPath})`,
        `stale pre-5.26 Sveltia create-button label "${staleMatch[0]}" in ${labelPath}; use "New"`
      );
      foundFailure = true;
    }
  }

  const staleProductFilterChipsRe = /\b1-click\s+(?:filter|preset)\s+chips\b/i;
  const staleFilterMatch = staleProductFilterChipsRe.exec(editingGuideSrc);
  if (staleFilterMatch) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
      `stale Products view_filters wording "${staleFilterMatch[0]}" in ${editingGuidePath}; describe Sveltia's Filter menu`
    );
    foundFailure = true;
  }

  // Gift wrap toggle-visibility prose checks (admin/help.html #giftwrap and docs/EDITING-GUIDE.md row)
  const helpGiftWrapMatch = /<section\s+id=["']giftwrap["']>[\s\S]*?<\/section>/i.exec(
    helpWithoutComments
  );
  if (!helpGiftWrapMatch) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
      `could not locate <section id="giftwrap"> in ${helpHtmlPath}`
    );
    foundFailure = true;
  }
  const guideGiftWrapMatch = /^\|\s*\*\*Gift wrapping\*\*\s*\|.*$/m.exec(editingGuideSrc);
  if (!guideGiftWrapMatch) {
    fail(
      `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
      `could not locate **Gift wrapping** table row in ${editingGuidePath}`
    );
    foundFailure = true;
  }

  const toggleGatedGiftWrapRe =
    /\b(?:switch|turn|toggle)\s+Enable\s+gift\s+wrapping\s+on\s+to\s+edit\b|\bwhen\s+enabled,\s*edit\b|\bturn\s+on\s+Enable\s+gift\s+wrapping\s+(?:first\s+)?to\s+edit\b|\bmust\s+be\s+enabled\s+to\s+edit\b/i;
  const pausedEditableGiftWrapRe =
    /\bedit\b[^.]{0,180}\b(?:at\s+any\s+time|while\s+paused|even\s+when\b[^.]{0,50}\boff)\b|\b(?:stay|remain)s?\s+editable\b[^.]{0,140}\b(?:at\s+any\s+time|while\s+paused|even\s+when\b[^.]{0,50}\boff)\b/i;

  if (helpGiftWrapMatch) {
    const helpGiftWrapText = helpGiftWrapMatch[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const badHelpMatch = toggleGatedGiftWrapRe.exec(helpGiftWrapText);
    if (badHelpMatch) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
        `stale toggle-gated giftWrap phrasing "${badHelpMatch[0]}" in ${helpHtmlPath} contradicts unconditional shop.giftWrap.{label,description,price} fields in ${adminConfigPath}`
      );
      foundFailure = true;
    }
    if (!pausedEditableGiftWrapRe.test(helpGiftWrapText)) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${helpHtmlPath})`,
        `<section id="giftwrap"> in ${helpHtmlPath} must state that giftWrap copy and price fields can be edited at any time including while paused`
      );
      foundFailure = true;
    }
  }

  if (guideGiftWrapMatch) {
    const guideGiftWrapText = guideGiftWrapMatch[0].replace(/\*\*/g, "").replace(/\s+/g, " ");
    const badGuideMatch = toggleGatedGiftWrapRe.exec(guideGiftWrapText);
    if (badGuideMatch) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
        `stale toggle-gated giftWrap phrasing "${badGuideMatch[0]}" in ${editingGuidePath} contradicts unconditional shop.giftWrap.{label,description,price} fields in ${adminConfigPath}`
      );
      foundFailure = true;
    }
    if (!pausedEditableGiftWrapRe.test(guideGiftWrapText)) {
      fail(
        `Editor docs hidden-key & drift guard (${adminConfigPath} -> ${editingGuidePath})`,
        `**Gift wrapping** row in ${editingGuidePath} must state that giftWrap copy and price fields stay editable even when Enable gift wrapping is off`
      );
      foundFailure = true;
    }
  }

  // Batch 75 fulfillment, pickup, and subscription parity checks
  const helpTextNorm = helpVisibleText.replace(/\s+/g, " ");
  const guideTextNorm = editingGuideSrc.replace(/\s+/g, " ");

  // 1) Immediate milestone emails on save + pickup-ready notices (reject stale hourly-only claims)
  const hasImmediateDispatchContract =
    fulfillmentRouteSrc.includes("emailShipNotice") &&
    fulfillmentRouteSrc.includes("emailSessionFulfillmentNotice");
  const hasPickupReadyContract =
    shipNoticeRouteSrc.includes("PICKUP_READY_STATUS") &&
    shipNoticeRouteSrc.includes("pickupReadyEmail");
  if (!hasImmediateDispatchContract || !hasPickupReadyContract) {
    fail(
      `Editor docs hidden-key & drift guard (${fulfillmentRoutePath}, ${shipNoticeRoutePath})`,
      `could not verify immediate milestone dispatch (emailShipNotice/emailSessionFulfillmentNotice) in ${fulfillmentRoutePath} and pickup-ready email (PICKUP_READY_STATUS/pickupReadyEmail) in ${shipNoticeRoutePath}`
    );
    foundFailure = true;
  } else {
    const staleHourlyShipEmailRe =
      /\bgets?\s+an?\s+email\s+with\s+the\s+link\s+within\s+the\s+hour\b|\bwithin\s+the\s+hour\s*(?:—|--|-)\s*the\s+site\s+checks\s+Stripe\s+for\s+newly\s+shipped\s+orders\b|\bmark\s+something\s+shipped\s+at\s+2:05\b/i;
    const immediateMilestoneRe =
      /milestone\s+email[\s\S]{0,160}immediately|immediately[\s\S]{0,80}milestone\s+email/i;
    const hourlySweepFallbackRe = /hourly\s+(?:Stripe\s+)?sweep/i;
    const pickupReadyNoticeRe = /pickup-ready\s+notice/i;
    for (const [docPath, text] of [
      [helpHtmlPath, helpTextNorm],
      [editingGuidePath, guideTextNorm]
    ]) {
      const staleHourlyMatch = staleHourlyShipEmailRe.exec(text);
      if (staleHourlyMatch) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentRoutePath} -> ${docPath})`,
          `stale hourly-only shipping email claim "${staleHourlyMatch[0]}" in ${docPath} contradicts immediate milestone email dispatch on save in ${fulfillmentRoutePath}`
        );
        foundFailure = true;
      }
      if (
        !immediateMilestoneRe.test(text) ||
        !hourlySweepFallbackRe.test(text) ||
        !pickupReadyNoticeRe.test(text)
      ) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentRoutePath}, ${shipNoticeRoutePath} -> ${docPath})`,
          `${docPath} must document immediate milestone emails on save, hourly sweep fallback, and pickup-ready notices`
        );
        foundFailure = true;
      }
    }
  }

  // 2) Pickup reschedule and switch-to-shipping holds
  const hasPickupHoldContract =
    fulfillmentRouteSrc.includes('"reschedule_pickup"') &&
    fulfillmentRouteSrc.includes('"convert_to_shipping"');
  if (!hasPickupHoldContract) {
    fail(
      `Editor docs hidden-key & drift guard (${fulfillmentRoutePath})`,
      `could not verify pickup hold request types (reschedule_pickup, convert_to_shipping) in ${fulfillmentRoutePath}`
    );
    foundFailure = true;
  } else {
    const pickupRescheduleRe = /pickup\s+reschedule/i;
    const switchToShippingRe = /switch-to-shipping/i;
    for (const [docPath, text] of [
      [helpHtmlPath, helpTextNorm],
      [editingGuidePath, guideTextNorm]
    ]) {
      if (!pickupRescheduleRe.test(text) || !switchToShippingRe.test(text)) {
        fail(
          `Editor docs hidden-key & drift guard (${fulfillmentRoutePath} -> ${docPath})`,
          `${docPath} must document pickup reschedule and switch-to-shipping order holds`
        );
        foundFailure = true;
      }
    }
  }

  // 3) Automated 24-hour pre-market transactional pickup reminders
  const hasPickupReminderContract =
    pickupRemindersRouteSrc.includes("PICKUP_REMINDER_JOB") &&
    pickupRemindersRouteSrc.includes("runPickupReminders");
  if (!hasPickupReminderContract) {
    fail(
      `Editor docs hidden-key & drift guard (${pickupRemindersRoutePath})`,
      `could not verify PICKUP_REMINDER_JOB and runPickupReminders in ${pickupRemindersRoutePath}`
    );
    foundFailure = true;
  } else {
    const pickupReminderRe = /24-hour[\s\S]{0,40}pickup\s+reminder/i;
    for (const [docPath, text] of [
      [helpHtmlPath, helpTextNorm],
      [editingGuidePath, guideTextNorm]
    ]) {
      if (!pickupReminderRe.test(text)) {
        fail(
          `Editor docs hidden-key & drift guard (${pickupRemindersRoutePath} -> ${docPath})`,
          `${docPath} must document automated 24-hour pre-market pickup reminders`
        );
        foundFailure = true;
      }
    }
  }

  // 4) Self-service subscription pause, resume, quantity, and send-now actions on /orders.html
  const hasSubActionsContract =
    subActionsSrc.includes('"quantity"') &&
    subActionsSrc.includes('"pause"') &&
    subActionsSrc.includes('"resume"') &&
    subActionsSrc.includes('"order-now"');
  if (!hasSubActionsContract) {
    fail(
      `Editor docs hidden-key & drift guard (${subActionsPath})`,
      `could not verify quantity, pause, resume, and order-now subscription actions in ${subActionsPath}`
    );
    foundFailure = true;
  } else {
    const pauseResumeRe = /\bpause\b[\s\S]{0,30}\bresume\b/i;
    const quantityRe = /\bquantity\b/i;
    const sendNowRe = /\bsend[- ]now\b/i;
    for (const [docPath, text] of [
      [helpHtmlPath, helpTextNorm],
      [editingGuidePath, guideTextNorm]
    ]) {
      if (!pauseResumeRe.test(text) || !quantityRe.test(text) || !sendNowRe.test(text)) {
        fail(
          `Editor docs hidden-key & drift guard (${subActionsPath} -> ${docPath})`,
          `${docPath} must document /orders.html subscription pause, resume, quantity, and send-now actions`
        );
        foundFailure = true;
      }
    }
  }

  if (foundFailure) return;

  ok(
    `Editor docs hidden-key & drift guard: ${hiddenKeys.length} hidden CMS keys scrubbed from ${editingGuidePath} and ${helpHtmlPath}; promo stacking (up to ${maxGiftCards} gift cards), 4-step quiz, More -> Stripe Coupons, Print Packing Slip, unconditional giftWrap fields, and Batch 75 fulfillment/pickup/subscription guides synced`
  );
}

/**
 * 27. Cloudflare build and minifier parity: verifies that `AGENTS.md` documents
 *     every `JS_DIRS` and `CSS_DIRS` directory from `scripts/minify-assets.js`
 *     (including `admin`), states that `scripts/minify-assets.js` runs on
 *     `dist/` after `scripts/prepare-publish.js` (matching
 *     `scripts/deploy-site.js` and `wrangler.toml`).
 *
 *     Reads ONLY code/config/docs (never live CMS JSON under assets/data/).
 */
function checkCloudflareBuildAndMinifierParity(root, { ok, fail }) {
  const docPath = "AGENTS.md";
  const minifyPath = "scripts/minify-assets.js";
  const wranglerPath = "wrangler.toml";
  const deploySitePath = "scripts/deploy-site.js";

  const doc = readRel(root, docPath, { fail });
  const minifySrc = readRel(root, minifyPath, { fail });
  const wranglerSrc = readRel(root, wranglerPath, { fail });
  const deploySiteSrc = readRel(root, deploySitePath, { fail });
  if (doc === null || minifySrc === null || wranglerSrc === null || deploySiteSrc === null) return;

  // 1) Non-vacuous extraction of JS_DIRS and CSS_DIRS from scripts/minify-assets.js
  function extractStringArray(src, varName) {
    const m = new RegExp(`\\bconst\\s+${varName}\\s*=\\s*\\[([^\\]]*)\\]`).exec(src);
    if (!m) return [];
    return [...m[1].matchAll(/["']([^"']+)["']/g)].map((hit) => hit[1]);
  }

  const jsDirs = extractStringArray(minifySrc, "JS_DIRS");
  if (jsDirs.length === 0) {
    fail(
      `Cloudflare build & minifier parity (${minifyPath} -> ${docPath})`,
      `could not extract non-empty JS_DIRS array from ${minifyPath}`
    );
    return;
  }
  const cssDirs = extractStringArray(minifySrc, "CSS_DIRS");
  if (cssDirs.length === 0) {
    fail(
      `Cloudflare build & minifier parity (${minifyPath} -> ${docPath})`,
      `could not extract non-empty CSS_DIRS array from ${minifyPath}`
    );
    return;
  }

  // 2) Verify wrangler.toml publishes ./dist
  if (!/^\s*directory\s*=\s*"\.\/dist"/m.test(wranglerSrc)) {
    fail(
      `Cloudflare build & minifier parity (${wranglerPath} -> ${docPath})`,
      `could not verify assets directory = "./dist" in ${wranglerPath}`
    );
    return;
  }

  // 3) Non-vacuous extraction of prepare-publish -> minify-assets --root order from scripts/deploy-site.js
  const prepIdx = deploySiteSrc.indexOf("scripts/prepare-publish.js");
  const minIdx = deploySiteSrc.indexOf("scripts/minify-assets.js");
  const hasRootFlag = /"scripts\/minify-assets\.js"\s*,\s*"--root"/.test(deploySiteSrc);
  if (prepIdx === -1 || minIdx === -1 || prepIdx > minIdx || !hasRootFlag) {
    fail(
      `Cloudflare build & minifier parity (${deploySitePath} -> ${docPath})`,
      `could not verify scripts/prepare-publish.js runs before scripts/minify-assets.js --root in ${deploySitePath}`
    );
    return;
  }

  let foundFailure = false;

  // Check A: Minifier JS_DIRS and CSS_DIRS scope in AGENTS.md
  const missingGlobs = [];
  for (const dir of jsDirs) {
    const glob = `${dir}/*.js`;
    if (!doc.includes(glob)) missingGlobs.push(glob);
  }
  for (const dir of cssDirs) {
    const glob = `${dir}/*.css`;
    if (!doc.includes(glob)) missingGlobs.push(glob);
  }
  if (missingGlobs.length) {
    fail(
      `Cloudflare build & minifier parity (${minifyPath} -> ${docPath})`,
      `missing minification scope token(s) ${missingGlobs.join(", ")} in ${docPath} (JS_DIRS/CSS_DIRS in ${minifyPath})`
    );
    foundFailure = true;
  }

  const minifyRowMatch = /^\|[^\n]*`npm run minify`[^\n]*$/m.exec(doc);
  if (minifyRowMatch) {
    const row = minifyRowMatch[0];
    const rowMissing = [];
    for (const dir of jsDirs) {
      const glob = `${dir}/*.js`;
      if (!row.includes(glob)) rowMissing.push(glob);
    }
    for (const dir of cssDirs) {
      const glob = `${dir}/*.css`;
      if (!row.includes(glob)) rowMissing.push(glob);
    }
    if (rowMissing.length) {
      fail(
        `Cloudflare build & minifier parity (${minifyPath} -> ${docPath})`,
        `npm run minify table row in ${docPath} is missing ${rowMissing.join(", ")} (JS_DIRS/CSS_DIRS in ${minifyPath})`
      );
      foundFailure = true;
    }
  }

  // Check B: Minification runs on dist/ AFTER prepare-publish.js (must not claim in-place before prepare-publish)
  if (
    !/(?:scripts\/minify-assets\.js|minif(?:y|ies))\b[^\n]{0,260}\b(?:after\s+`?scripts\/prepare-publish\.js`?|on\s+`?dist\/?`?)/i.test(
      doc
    )
  ) {
    fail(
      `Cloudflare build & minifier parity (${deploySitePath} -> ${docPath})`,
      `${docPath} must document that scripts/minify-assets.js runs on dist/ after scripts/prepare-publish.js (matching ${deploySitePath})`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Cloudflare build & minifier parity: ${docPath} matches JS_DIRS (${jsDirs.length}), CSS_DIRS (${cssDirs.length}) in ${minifyPath}, ${wranglerPath}, and prepare-publish -> minify-assets --root order in ${deploySitePath}`
  );
}

/**
 * 28. Worker runtime contract parity across `workers/README.md`,
 *     `workers/state/README.md`, `docs/STATE-LAYER.md`, `docs/ANALYTICS.md`,
 *     and `docs/DEVELOPMENT.md`:
 *     verifies endpoint and cron counts/ordering, loyalty auth and webhook
 *     debits, the 7-route / 2-table order history contract (plus state line
 *     fields and `referral_codes` fallback), `clientIp()` last-hop parsing,
 *     restock D1 inventory / `events.json` / variant-slug key contracts,
 *     `sendToUmami()` `AbortSignal.timeout()` deadline, and `reportRevenue()`
 *     `stripe-webhook:` vs `analytics:` log prefixes.
 */
function checkWorkerRuntimeContractParity(root, { ok, fail }) {
  const checkoutPath = "workers/checkout.js";
  const retentionPath = "workers/routes/retention.js";
  const retentionEmailsPath = "workers/routes/retention-emails.js";
  const ordersRoutePath = "workers/routes/orders.js";
  const schemaPath = "workers/schema.sql";
  const ordersStatePath = "workers/state/orders.js";
  const httpPath = "workers/routes/http.js";
  const restockPath = "workers/routes/restock.js";
  const analyticsPath = "workers/routes/analytics.js";
  const stripeWebhookPath = "workers/routes/stripe-webhook.js";
  const healthPath = "workers/routes/health.js";
  const reviewHelpfulnessPath = "workers/routes/review-helpfulness.js";

  const workersDocPath = "workers/README.md";
  const stateDocPath = "workers/state/README.md";
  const stateLayerDocPath = "docs/STATE-LAYER.md";
  const analyticsDocPath = "docs/ANALYTICS.md";
  const devDocPath = "docs/DEVELOPMENT.md";

  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const retentionSrc = readRel(root, retentionPath, { fail });
  const retentionEmailsSrc = readRel(root, retentionEmailsPath, { fail });
  const ordersRouteSrc = readRel(root, ordersRoutePath, { fail });
  const schemaSrc = readRel(root, schemaPath, { fail });
  const ordersStateSrc = readRel(root, ordersStatePath, { fail });
  const httpSrc = readRel(root, httpPath, { fail });
  const restockSrc = readRel(root, restockPath, { fail });
  const analyticsSrc = readRel(root, analyticsPath, { fail });
  const stripeWebhookSrc = readRel(root, stripeWebhookPath, { fail });
  const healthSrc = readRel(root, healthPath, { fail });
  const reviewHelpfulnessSrc = readRel(root, reviewHelpfulnessPath, { fail });

  const workersDoc = readRel(root, workersDocPath, { fail });
  const stateDoc = readRel(root, stateDocPath, { fail });
  const stateLayerDoc = readRel(root, stateLayerDocPath, { fail });
  const analyticsDoc = readRel(root, analyticsDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });

  if (
    checkoutSrc === null ||
    retentionSrc === null ||
    retentionEmailsSrc === null ||
    ordersRouteSrc === null ||
    schemaSrc === null ||
    ordersStateSrc === null ||
    httpSrc === null ||
    restockSrc === null ||
    analyticsSrc === null ||
    stripeWebhookSrc === null ||
    healthSrc === null ||
    reviewHelpfulnessSrc === null ||
    workersDoc === null ||
    stateDoc === null ||
    stateLayerDoc === null ||
    analyticsDoc === null ||
    devDoc === null
  ) {
    return;
  }

  // --- Non-vacuous source extraction guards ---

  // 1) Endpoint count & cron steps from workers/checkout.js
  const routesMatch = /\bconst\s+ROUTES\s*=\s*\{/.exec(checkoutSrc);
  const routesBlock = routesMatch
    ? extractBalancedBlock(checkoutSrc, routesMatch.index + routesMatch[0].length - 1, "{", "}")
    : null;
  if (!routesBlock) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not extract ROUTES object from ${checkoutPath}`
    );
    return;
  }
  const cleanRoutes = stripJsComments(routesBlock);
  const routeKeys = [];
  const routeKeyRe = /["'](\/[^"']+)["']\s*:/g;
  let m;
  while ((m = routeKeyRe.exec(cleanRoutes)) !== null) {
    routeKeys.push(m[1]);
  }
  const hasCheckoutEndpoint = /["']\/checkout["']/.test(checkoutSrc);
  if (routeKeys.length === 0 || !hasCheckoutEndpoint) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not extract /checkout + ROUTES endpoints from ${checkoutPath}`
    );
    return;
  }
  const cleanCheckoutSrc = stripJsComments(checkoutSrc);
  const subActionRe = /\/\^\\\/orders\\\/subscriptions\\\/\(\[\^\/\]\+\)\\\/\(([^)]+)\)\$\//.exec(
    cleanCheckoutSrc
  );
  const subActions = subActionRe
    ? subActionRe[1]
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (subActions.length === 0) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not extract parameterized /orders/subscriptions/:id/* routes from ${checkoutPath}`
    );
    return;
  }
  const routesCount = routeKeys.length;
  const totalEndpoints = routesCount + 1 + subActions.length;

  const schedIdx = checkoutSrc.indexOf("async scheduled(");
  const stepsMatch =
    schedIdx >= 0 ? /\bconst\s+steps\s*=\s*\[/.exec(checkoutSrc.slice(schedIdx)) : null;
  const stepsBlock = stepsMatch
    ? extractBalancedBlock(
        checkoutSrc,
        schedIdx + stepsMatch.index + stepsMatch[0].length - 1,
        "[",
        "]"
      )
    : null;
  if (!stepsBlock) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not extract scheduled() steps array from ${checkoutPath}`
    );
    return;
  }
  const cleanSteps = stripJsComments(stepsBlock);
  const allCronJobs = [];
  const stepLabelRe = /\[\s*["']([^"']+)["']\s*,/g;
  while ((m = stepLabelRe.exec(cleanSteps)) !== null) {
    allCronJobs.push(m[1]);
  }
  const dailyMatch = /\brunRetentionSweeps\s*\?\s*\[/.exec(cleanSteps);
  const dailyBlock = dailyMatch
    ? extractBalancedBlock(cleanSteps, dailyMatch.index + dailyMatch[0].length - 1, "[", "]")
    : null;
  const dailyJobs = [];
  if (dailyBlock) {
    while ((m = stepLabelRe.exec(dailyBlock)) !== null) {
      dailyJobs.push(m[1]);
    }
  }
  const dailySweepCount = dailyJobs.length;
  const totalCronSteps = allCronJobs.length;
  const hourlyJobCount = totalCronSteps - dailySweepCount;
  if (dailySweepCount === 0 || hourlyJobCount <= 0) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not extract daily-gated sweeps and hourly/cadence jobs from ${checkoutPath}`
    );
    return;
  }
  if (
    !/\bsweepExpiredOrderAuthCodes\b/.test(cleanSteps) ||
    !/\brunWorkshopReminders\b/.test(cleanSteps) ||
    !/\bpurgePastWorkshopAttendeePii\b/.test(cleanSteps) ||
    !dailyJobs.includes("workshop-attendees sweep") ||
    !allCronJobs.includes("winback") ||
    !/\brunWinback\b/.test(cleanSteps)
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `could not locate sweepExpiredOrderAuthCodes, runWorkshopReminders, winback (runWinback), and workshop-attendees sweep (purgePastWorkshopAttendeePii) in scheduled() in ${checkoutPath}`
    );
    return;
  }
  const restockIdx = allCronJobs.indexOf("restock alerts");
  const lowStockIdx = allCronJobs.indexOf("low-stock check");
  const digestIdx = allCronJobs.indexOf("order digest");
  const pickupRemindersIdx = allCronJobs.indexOf("pickup reminders");
  const workshopRemindersIdx = allCronJobs.indexOf("workshop reminders");
  if (
    restockIdx === -1 ||
    lowStockIdx === -1 ||
    digestIdx === -1 ||
    pickupRemindersIdx === -1 ||
    workshopRemindersIdx === -1
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not locate restock alerts, low-stock check, order digest, pickup reminders, and workshop reminders in scheduled() in ${checkoutPath}`
    );
    return;
  }

  // 2) Loyalty auth & webhook debit contracts
  const balanceFnMatch = /\bexport\s+async\s+function\s+handleLoyaltyBalance\s*\([^)]*\)\s*\{/.exec(
    retentionSrc
  );
  const balanceBody = balanceFnMatch
    ? extractBalancedBlock(
        retentionSrc,
        balanceFnMatch.index + balanceFnMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  const redeemFnMatch = /\bexport\s+async\s+function\s+handleLoyaltyRedeem\s*\([^)]*\)\s*\{/.exec(
    retentionSrc
  );
  const redeemBody = redeemFnMatch
    ? extractBalancedBlock(
        retentionSrc,
        redeemFnMatch.index + redeemFnMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    !balanceBody ||
    !/\bresolveOrdersSessionEmail\b/.test(balanceBody) ||
    !/purpose\s*:\s*["']points["']/.test(balanceBody)
  ) {
    fail(
      `Worker runtime contract parity (${retentionPath} -> ${stateLayerDocPath})`,
      `could not locate orders-session + points auth contract in handleLoyaltyBalance in ${retentionPath}`
    );
    return;
  }
  if (
    !redeemBody ||
    !/\bresolveOrdersSessionEmail\b/.test(redeemBody) ||
    !/,\s*403\s*,/.test(redeemBody) ||
    /purpose\s*:\s*["']points["']/.test(redeemBody)
  ) {
    fail(
      `Worker runtime contract parity (${retentionPath} -> ${workersDocPath})`,
      `could not locate orders-session-only 403 auth contract in handleLoyaltyRedeem in ${retentionPath}`
    );
    return;
  }

  const payOutMatch = /\bexport\s+async\s+function\s+payOutLoyalty\s*\(/.exec(retentionEmailsSrc);
  const payOutParams = payOutMatch
    ? extractBalancedBlock(
        retentionEmailsSrc,
        payOutMatch.index + payOutMatch[0].length - 1,
        "(",
        ")"
      )
    : null;
  const payOutBodyOpen = payOutParams
    ? retentionEmailsSrc.indexOf(
        "{",
        payOutMatch.index + payOutMatch[0].length - 1 + payOutParams.length
      )
    : -1;
  const payOutBody =
    payOutBodyOpen >= 0 ? extractBalancedBlock(retentionEmailsSrc, payOutBodyOpen, "{", "}") : null;
  if (!payOutBody || !/\bdebit\s*\(/.test(payOutBody)) {
    fail(
      `Worker runtime contract parity (${retentionEmailsPath} -> ${stateDocPath})`,
      `could not locate payOutLoyalty debit() contract in ${retentionEmailsPath}`
    );
    return;
  }

  // 3) Order history dynamic route count, 503, dual-gate, 2-table, v28 columns, and state contracts
  const cleanOrdersRouteSrc = stripJsComments(ordersRouteSrc);
  const liveOrderHandlers = [
    ...cleanOrdersRouteSrc.matchAll(/\bexport\s+async\s+function\s+(handle[A-Za-z0-9_]+)\b/g)
  ].map((m) => m[1]);
  const liveOrderRouteCount = liveOrderHandlers.length;
  const sendOrderLinkMatch = /\bexport\s+async\s+function\s+sendOrderLink\s*\(/.exec(
    cleanOrdersRouteSrc
  );
  const sendOrderLinkParams = sendOrderLinkMatch
    ? extractBalancedBlock(
        cleanOrdersRouteSrc,
        sendOrderLinkMatch.index + sendOrderLinkMatch[0].length - 1,
        "(",
        ")"
      )
    : null;
  const sendOrderLinkOpenBrace = sendOrderLinkParams
    ? cleanOrdersRouteSrc.indexOf(
        "{",
        sendOrderLinkMatch.index + sendOrderLinkMatch[0].length - 1 + sendOrderLinkParams.length
      )
    : -1;
  const sendOrderLinkBody =
    sendOrderLinkOpenBrace >= 0
      ? extractBalancedBlock(cleanOrdersRouteSrc, sendOrderLinkOpenBrace, "{", "}")
      : null;
  if (
    !sendOrderLinkBody ||
    !/\bhasPendingRestockSignups\b/.test(sendOrderLinkBody) ||
    !/["']bounce["']/.test(sendOrderLinkBody) ||
    !/["']invalid["']/.test(sendOrderLinkBody) ||
    !/\bfunction\s+switchedOff\s*\(/.test(cleanOrdersRouteSrc)
  ) {
    fail(
      `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
      `could not verify sendOrderLink() (hasPendingRestockSignups, "bounce"/"invalid" suppression) and switchedOff() gate in ${ordersRoutePath}`
    );
    return;
  }
  const orderRouteCountWords = {
    1: "one",
    2: "two",
    3: "three",
    4: "four",
    5: "five",
    6: "six",
    7: "seven",
    8: "eight",
    9: "nine",
    10: "ten"
  };
  const liveOrderRouteCountWord =
    orderRouteCountWords[liveOrderRouteCount] || String(liveOrderRouteCount);
  const historyEnabledCalls = (
    cleanOrdersRouteSrc.match(/\bhistoryEnabled\s*\(\s*env\s*,\s*ctx\s*\)/g) || []
  ).length;
  if (
    liveOrderRouteCount === 0 ||
    !/!env\.STATE_DB\s*\|\|\s*!config\.signingSecret/.test(cleanOrdersRouteSrc) ||
    !/site\.enableOrderHistory\s*===\s*false\s*&&\s*site\.enableLoyaltyPoints\s*===\s*false/.test(
      cleanOrdersRouteSrc
    ) ||
    historyEnabledCalls < 4
  ) {
    fail(
      `Worker runtime contract parity (${ordersRoutePath} -> ${workersDocPath})`,
      `could not verify exported order handlers (found: ${liveOrderRouteCount}), STATE_DB/signingSecret 503 check, historyEnabled 404 gates, and dual feature gate in ${ordersRoutePath}`
    );
    return;
  }

  const ordersTableMatch = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+orders\s*\(/i.exec(schemaSrc);
  const ordersTableBlock = ordersTableMatch
    ? extractBalancedBlock(
        schemaSrc,
        ordersTableMatch.index + ordersTableMatch[0].length - 1,
        "(",
        ")"
      )
    : null;
  const v28OrderColumns = [
    "amount_subtotal",
    "amount_discount",
    "discount_code",
    "gift_card_applied",
    "amount_shipping",
    "amount_tax",
    "order_note"
  ];
  const missingV28Columns = ordersTableBlock
    ? v28OrderColumns.filter((col) => !new RegExp(`\\b${col}\\b`).test(ordersTableBlock))
    : v28OrderColumns;
  if (
    !ordersTableBlock ||
    !/\bshipped_at\b/.test(ordersTableBlock) ||
    !/\bdelivery\b/.test(ordersTableBlock) ||
    !/\bis_gift_order\b/.test(ordersTableBlock) ||
    !/\bhide_prices\b/.test(ordersTableBlock) ||
    missingV28Columns.length > 0 ||
    !/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+order_auth_codes\b/i.test(schemaSrc)
  ) {
    fail(
      `Worker runtime contract parity (${schemaPath} -> ${workersDocPath})`,
      `could not verify orders v15/v23/v28 columns (missing: ${missingV28Columns.join(", ") || "none"}) and order_auth_codes table in ${schemaPath}`
    );
    return;
  }

  const emailForHashMatch = /\bexport\s+async\s+function\s+emailForHash\s*\([^)]*\)\s*\{/.exec(
    ordersStateSrc
  );
  const emailForHashBody = emailForHashMatch
    ? extractBalancedBlock(
        ordersStateSrc,
        emailForHashMatch.index + emailForHashMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    !/\bbundleVariants\b/.test(ordersStateSrc) ||
    !/\bboxProductIds\b/.test(ordersStateSrc) ||
    !emailForHashBody ||
    !/FROM\s+order_signals\b/i.test(emailForHashBody) ||
    !/FROM\s+referral_codes\b/i.test(emailForHashBody)
  ) {
    fail(
      `Worker runtime contract parity (${ordersStatePath} -> ${stateDocPath})`,
      `could not verify bundleVariants, boxProductIds, and referral_codes fallback in ${ordersStatePath}`
    );
    return;
  }

  // 4) clientIp() trusts CF-Connecting-IP directly, with X-Forwarded-For fallback
  const clientIpMatch = /\bexport\s+function\s+clientIp\s*\([^)]*\)\s*\{/.exec(httpSrc);
  const clientIpBody = clientIpMatch
    ? extractBalancedBlock(httpSrc, clientIpMatch.index + clientIpMatch[0].length - 1, "{", "}")
    : null;
  if (
    !clientIpBody ||
    !/CF-Connecting-IP/.test(clientIpBody) ||
    !/if\s*\(\s*direct\s*\)\s*return\s+direct/.test(clientIpBody) ||
    /hops\.pop\(\)/.test(clientIpBody) ||
    !/X-Forwarded-For/.test(clientIpBody) ||
    !/return\s+hops\[hops\.length\s*-\s*1\]/.test(clientIpBody)
  ) {
    fail(
      `Worker runtime contract parity (${httpPath} -> ${stateLayerDocPath})`,
      `could not verify direct CF-Connecting-IP return (no hops.pop()) with X-Forwarded-For fallback in clientIp() in ${httpPath}`
    );
    return;
  }

  // 5) Restock alerts live D1 inventory, events.json workshops, and variant-slug key
  const restockFnMatch = /\bexport\s+async\s+function\s+runRestockAlerts\s*\(/.exec(restockSrc);
  const restockParams = restockFnMatch
    ? extractBalancedBlock(
        restockSrc,
        restockFnMatch.index + restockFnMatch[0].length - 1,
        "(",
        ")"
      )
    : null;
  const restockBodyOpen = restockParams
    ? restockSrc.indexOf(
        "{",
        restockFnMatch.index + restockFnMatch[0].length - 1 + restockParams.length
      )
    : -1;
  const restockFnBody =
    restockBodyOpen >= 0 ? extractBalancedBlock(restockSrc, restockBodyOpen, "{", "}") : null;
  if (
    !restockFnBody ||
    !/\bloadProductIndex\s*\(/.test(restockFnBody) ||
    !/\bavailableCounts\s*\(/.test(restockFnBody) ||
    !/\bvariantSlug\b/.test(restockFnBody) ||
    !/`restock-\$\{product\.id\}\$\{variantSlug\}-/.test(restockFnBody)
  ) {
    fail(
      `Worker runtime contract parity (${restockPath} -> ${workersDocPath})`,
      `could not verify live availableCounts overlay and restock-\${product.id}\${variantSlug}- key in ${restockPath}`
    );
    return;
  }

  // 6) sendToUmami() AbortSignal.timeout(3000) deadline & failure outcomes
  const analyticsTimeoutMatch = /\bexport\s+const\s+ANALYTICS_TIMEOUT_MS\s*=\s*(\d+)\s*;/.exec(
    analyticsSrc
  );
  const analyticsTimeoutMs = analyticsTimeoutMatch ? Number(analyticsTimeoutMatch[1]) : 0;
  const sendToUmamiMatch = /\bexport\s+async\s+function\s+sendToUmami\s*\([^)]*\)\s*\{/.exec(
    analyticsSrc
  );
  const sendToUmamiBody = sendToUmamiMatch
    ? extractBalancedBlock(
        analyticsSrc,
        sendToUmamiMatch.index + sendToUmamiMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    analyticsTimeoutMs <= 0 ||
    !sendToUmamiBody ||
    !/\bAbortSignal\.timeout\s*\(/.test(sendToUmamiBody) ||
    !sendToUmamiBody.includes('"bot-filtered"') ||
    !sendToUmamiBody.includes('"timeout"') ||
    !sendToUmamiBody.includes("`http-")
  ) {
    fail(
      `Worker runtime contract parity (${analyticsPath} -> ${stateLayerDocPath}, ${analyticsDocPath})`,
      `could not verify ANALYTICS_TIMEOUT_MS, AbortSignal.timeout(), and bot-filtered/timeout/http- outcomes in sendToUmami() in ${analyticsPath}`
    );
    return;
  }

  // 7) reportRevenue() stripe-webhook missing-config warning before analytics: error log
  const reportRevenueMatch = /\basync\s+function\s+reportRevenue\s*\([^)]*\)\s*\{/.exec(
    stripeWebhookSrc
  );
  const reportRevenueBody = reportRevenueMatch
    ? extractBalancedBlock(
        stripeWebhookSrc,
        reportRevenueMatch.index + reportRevenueMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  const missingWebsiteWarnToken =
    "stripe-webhook: UMAMI_WEBSITE_ID is not set -- revenue is not being reported";
  const warnIdx = reportRevenueBody ? reportRevenueBody.indexOf(missingWebsiteWarnToken) : -1;
  const notConfiguredIdx = reportRevenueBody ? reportRevenueBody.indexOf('"not-configured"') : -1;
  const analyticsErrMatch = reportRevenueBody
    ? /console\.error\s*\(\s*`analytics:/.exec(reportRevenueBody)
    : null;
  if (
    !reportRevenueBody ||
    warnIdx < 0 ||
    notConfiguredIdx < 0 ||
    !analyticsErrMatch ||
    warnIdx >= analyticsErrMatch.index ||
    notConfiguredIdx >= analyticsErrMatch.index
  ) {
    fail(
      `Worker runtime contract parity (${stripeWebhookPath} -> ${analyticsDocPath})`,
      `could not verify "${missingWebsiteWarnToken}" warning before "analytics:" error log in reportRevenue() in ${stripeWebhookPath}`
    );
    return;
  }

  // 8) /api/health schema_version check, schema_behind, d1Version, requiredVersion, and 503
  const cleanHealthSrc = stripJsComments(healthSrc);
  if (
    !/SELECT\s+version\s+FROM\s+schema_version\s+WHERE\s+id\s*=\s*1/i.test(cleanHealthSrc) ||
    !cleanHealthSrc.includes('"schema_behind"') ||
    !/\bd1Version\b/.test(cleanHealthSrc) ||
    !/\brequiredVersion\b/.test(cleanHealthSrc) ||
    !/ok\s*\?\s*200\s*:\s*503/.test(cleanHealthSrc)
  ) {
    fail(
      `Worker runtime contract parity (${healthPath} -> ${workersDocPath})`,
      `could not verify schema_version probe, schema_behind, d1Version, requiredVersion, and HTTP 503 in ${healthPath}`
    );
    return;
  }

  // 9) REVIEW_VOTE_SALT optional secret with fallback to MAGIC_LINK_SECRET
  const cleanReviewHelpfulnessSrc = stripJsComments(reviewHelpfulnessSrc);
  if (!/env\.REVIEW_VOTE_SALT\s*\|\|\s*env\.MAGIC_LINK_SECRET/.test(cleanReviewHelpfulnessSrc)) {
    fail(
      `Worker runtime contract parity (${reviewHelpfulnessPath} -> ${workersDocPath})`,
      `could not verify env.REVIEW_VOTE_SALT || env.MAGIC_LINK_SECRET fallback in ${reviewHelpfulnessPath}`
    );
    return;
  }

  let foundFailure = false;

  // --- Documentation contract assertions ---

  // A) Endpoint counts across workers/README.md and docs/STATE-LAYER.md
  if (
    !new RegExp(`\\*\\*${totalEndpoints}\\s+active\\s+backend\\s+endpoints\\*\\*`).test(
      workersDoc
    ) ||
    !new RegExp(`\\b${routesCount}\\s+entries\\s+in\\s+\`ROUTES\``).test(workersDoc)
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `missing endpoint count "${totalEndpoints} active backend endpoints" / "${routesCount} entries in \`ROUTES\`" in ${workersDocPath}`
    );
    foundFailure = true;
  }
  if (
    !new RegExp(`all\\s+(?:${totalEndpoints}|${routesCount})\\s+\`/api/\\*\`\\s+paths`).test(
      workersDoc
    )
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `missing active "/api/*" path count (${totalEndpoints} or ${routesCount}) in ${workersDocPath}`
    );
    foundFailure = true;
  }
  if (!new RegExp(`\\b${totalEndpoints}-route\\s+inventory\\b`).test(stateLayerDoc)) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing "${totalEndpoints}-route inventory" in ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (pickupRemindersIdx < workshopRemindersIdx) {
    const pickupDocIdx = stateLayerDoc.indexOf("runPickupReminders");
    const workshopDocIdx = stateLayerDoc.indexOf("runWorkshopReminders");
    if (pickupDocIdx === -1 || workshopDocIdx === -1 || pickupDocIdx > workshopDocIdx) {
      fail(
        `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
        `cron order mismatch in ${stateLayerDocPath}: expected pickup reminders (runPickupReminders) before workshop reminders (runWorkshopReminders)`
      );
      foundFailure = true;
    }
  }

  // B) Loyalty auth & webhook debit contracts
  const redeemRows = workersDoc
    .split(/\r?\n/)
    .filter((line) => /^\|\s*`POST \/api\/loyalty\/redeem`/.test(line));
  if (redeemRows.length < 2) {
    fail(
      `Worker runtime contract parity (${retentionPath} -> ${workersDocPath})`,
      `expected POST /api/loyalty/redeem rows in both route tables of ${workersDocPath}`
    );
    foundFailure = true;
  } else {
    for (const row of redeemRows) {
      if (/\{email,\s*token\}/.test(row) || /or\s+`points`\s+token/i.test(row)) {
        fail(
          `Worker runtime contract parity (${retentionPath} -> ${workersDocPath})`,
          `stale loyalty/redeem auth claim "{email, token}" or "or points token" in ${workersDocPath}`
        );
        foundFailure = true;
      }
      if (!/orders-session/.test(row) || !/\b403\b/.test(row)) {
        fail(
          `Worker runtime contract parity (${retentionPath} -> ${workersDocPath})`,
          `missing "orders-session" Bearer + "403" rejection on POST /api/loyalty/redeem in ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
  }
  const loyaltyStateSection = extractMarkdownSection(stateDoc, /^## `loyalty\.js`/m, /^## `/m);
  if (!loyaltyStateSection || !/\bpayOutLoyalty\b/.test(loyaltyStateSection)) {
    fail(
      `Worker runtime contract parity (${retentionEmailsPath} -> ${stateDocPath})`,
      `missing automatic Stripe webhook debit token "payOutLoyalty" in ${stateDocPath}`
    );
    foundFailure = true;
  }
  const loyaltyBalanceBullet = /-\s+\*\*`\/api\/loyalty-balance`[\s\S]*?(?=\n-\s+\*\*|\n\n)/.exec(
    stateLayerDoc
  );
  if (
    !loyaltyBalanceBullet ||
    !/`orders-session`/.test(loyaltyBalanceBullet[0]) ||
    !/`points`/.test(loyaltyBalanceBullet[0])
  ) {
    fail(
      `Worker runtime contract parity (${retentionPath} -> ${stateLayerDocPath})`,
      `missing "orders-session" Bearer support alongside "points" token for /api/loyalty-balance in ${stateLayerDocPath}`
    );
    foundFailure = true;
  }

  // C) Order history 7-route, 503, dual-gate, 2-table, v28 columns, and state contracts
  const orderHistoryWorkersSection = extractMarkdownSection(workersDoc, /^### 2b-ii\./m, /^### /m);
  if (!orderHistoryWorkersSection) {
    fail(
      `Worker runtime contract parity (${ordersRoutePath} -> ${workersDocPath})`,
      `could not locate section "### 2b-ii." in ${workersDocPath}`
    );
    foundFailure = true;
  } else {
    if (
      /\bBoth routes answer 503\b/i.test(orderHistoryWorkersSection) ||
      /\bAll 5 routes\b/i.test(orderHistoryWorkersSection) ||
      /\bis one additive table\b/i.test(orderHistoryWorkersSection)
    ) {
      fail(
        `Worker runtime contract parity (${ordersRoutePath} -> ${workersDocPath})`,
        `stale 2-route, 5-route, or 1-table claim in section 2b-ii of ${workersDocPath}`
      );
      foundFailure = true;
    }
    const orderHistoryIntro = orderHistoryWorkersSection.split(/^\| Route\b/m)[0] || "";
    const expectedOrderRoutePhrase = `${liveOrderRouteCount} routes`;
    for (const introToken of [expectedOrderRoutePhrase, "receipt-totals", "restock-cancel"]) {
      if (!orderHistoryIntro.includes(introToken)) {
        fail(
          `Worker runtime contract parity (${ordersRoutePath} -> ${workersDocPath})`,
          `missing order-history gating token "${introToken}" in section 2b-ii intro of ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
    const requiredOrderTokens = [
      expectedOrderRoutePhrase,
      "STATE_DB",
      "MAGIC_LINK_SECRET",
      "enableOrderHistory",
      "enableLoyaltyPoints",
      "receipt-totals",
      "restock-cancel",
      "is_gift_order",
      "hide_prices",
      "order_auth_codes",
      ...v28OrderColumns
    ];
    for (const token of requiredOrderTokens) {
      if (!orderHistoryWorkersSection.includes(token)) {
        fail(
          `Worker runtime contract parity (${ordersRoutePath}, ${schemaPath} -> ${workersDocPath})`,
          `missing order-history token "${token}" in section 2b-ii of ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const orderHistoryStateLayerSection = extractMarkdownSection(
    stateLayerDoc,
    /^### 4\.10\b/m,
    /^### /m
  );
  if (!orderHistoryStateLayerSection) {
    fail(
      `Worker runtime contract parity (${ordersRoutePath} -> ${stateLayerDocPath})`,
      `could not locate section "### 4.10" in ${stateLayerDocPath}`
    );
    foundFailure = true;
  } else {
    if (/\bsix routes\b/i.test(orderHistoryStateLayerSection)) {
      fail(
        `Worker runtime contract parity (${ordersRoutePath} -> ${stateLayerDocPath})`,
        `stale "six routes" count in section 4.10 of ${stateLayerDocPath}`
      );
      foundFailure = true;
    }
    const expectedStateLayerRoutePhrase = `${liveOrderRouteCountWord} routes`;
    const requiredStateLayerOrderTokens = [
      expectedStateLayerRoutePhrase,
      "/api/orders/request-link",
      "/api/orders/request-code",
      "/api/orders/verify-code",
      "GET /api/orders",
      "/api/orders/receipt-totals",
      "/api/orders/email-preferences",
      "/api/orders/restock-cancel",
      "is_gift_order",
      "hide_prices",
      "order_auth_codes"
    ];
    for (const token of requiredStateLayerOrderTokens) {
      if (!orderHistoryStateLayerSection.includes(token)) {
        fail(
          `Worker runtime contract parity (${ordersRoutePath}, ${schemaPath} -> ${stateLayerDocPath})`,
          `missing order-history token "${token}" in section 4.10 of ${stateLayerDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const ordersStateSection = extractMarkdownSection(stateDoc, /^## `orders\.js`/m, /^## `/m);
  if (!ordersStateSection) {
    fail(
      `Worker runtime contract parity (${ordersStatePath} -> ${stateDocPath})`,
      `could not locate section "## \`orders.js\`" in ${stateDocPath}`
    );
    foundFailure = true;
  } else {
    for (const token of ["bundleVariants", "boxProductIds", "referral_codes"]) {
      if (!ordersStateSection.includes(token)) {
        fail(
          `Worker runtime contract parity (${ordersStatePath} -> ${stateDocPath})`,
          `missing orders state token "${token}" in ${stateDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const devOrdersSection = extractMarkdownSection(devDoc, /^## 22\./m, /^## 23\./m);
  if (!devOrdersSection) {
    fail(
      `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
      `could not locate section "## 22." in ${devDocPath}`
    );
    foundFailure = true;
  } else {
    const devOrdersNorm = devOrdersSection.replace(/\s+/g, " ");
    if (/\bboth\s+routes\s+answer\s+404\b/i.test(devOrdersNorm)) {
      fail(
        `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
        `stale "both routes answer 404" claim in section 22 of ${devDocPath} contradicts ${liveOrderRouteCount} exported order route handlers gated by switchedOff() in ${ordersRoutePath}`
      );
      foundFailure = true;
    }
    if (
      !new RegExp(`\\ball\\s+${liveOrderRouteCount}\\b`).test(devOrdersNorm) ||
      !devOrdersNorm.includes("switchedOff()")
    ) {
      fail(
        `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
        `missing "all ${liveOrderRouteCount}" / "switchedOff()" order handler count in section 22 of ${devDocPath}`
      );
      foundFailure = true;
    }
    if (/not\s+on\s+the\s+suppression\s+list/i.test(devOrdersNorm)) {
      fail(
        `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
        `stale "not on the suppression list" claim in section 22 of ${devDocPath} contradicts bounce/invalid-only suppression in sendOrderLink() in ${ordersRoutePath}`
      );
      foundFailure = true;
    }
    for (const token of ["hasPendingRestockSignups", '"bounce"', '"invalid"']) {
      if (!devOrdersNorm.includes(token)) {
        fail(
          `Worker runtime contract parity (${ordersRoutePath} -> ${devDocPath})`,
          `missing sendOrderLink() contract token ${token} in section 22 of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  // D) Cron counts, ordering, and missing jobs
  const cronWorkersSection = extractMarkdownSection(
    workersDoc,
    /^\*\*The cron\.\*\*/m,
    /^\*\*Stripe webhook events\.\*\*|^### /m
  );
  if (
    !cronWorkersSection ||
    !new RegExp(
      `\\b${dailySweepCount}\\s+daily-gated\\s+maintenance\\s+sweeps\\s+plus\\s+${hourlyJobCount}\\s+hourly\\/cadence\\s+jobs\\b`
    ).test(cronWorkersSection)
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `missing cron step count "${dailySweepCount} daily-gated maintenance sweeps plus ${hourlyJobCount} hourly/cadence jobs" in ${workersDocPath}`
    );
    foundFailure = true;
  }
  const section2e = extractMarkdownSection(workersDoc, /^### 2e\./m, /^### /m);
  if (!section2e) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `could not locate section "### 2e." in ${workersDocPath}`
    );
    foundFailure = true;
  } else {
    if (restockIdx < digestIdx && lowStockIdx < digestIdx) {
      if (/Four more jobs[\s\S]{0,80}after the\s+order digest/i.test(section2e)) {
        fail(
          `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
          `stale cron ordering "Four more jobs ... after the order digest" in section 2e of ${workersDocPath}`
        );
        foundFailure = true;
      }
      if (
        !/`restock alerts`[\s\S]{0,40}`low-stock check`[\s\S]{0,40}before\s+`order digest`/i.test(
          section2e
        ) ||
        !/workshop reminders/i.test(section2e)
      ) {
        fail(
          `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
          `missing cron ordering ("restock alerts" and "low-stock check" before "order digest") or "workshop reminders" in section 2e of ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
  }
  const stateLayerSweepMatches = stateLayerDoc.match(/\bsweepExpiredOrderAuthCodes\b/g) || [];
  const stateLayerWorkshopMatches = stateLayerDoc.match(/\brunWorkshopReminders\b/g) || [];
  const stateLayerWorkshopSweepMatches =
    stateLayerDoc.match(/\bpurgePastWorkshopAttendeePii\b/g) || [];
  const stateLayerWinbackMatches = stateLayerDoc.match(/\brunWinback\b/g) || [];
  const stateLayerNorm = stateLayerDoc.replace(/\s+/g, " ");
  const expectedStateLayerCronSummaryRe = new RegExp(
    `\\(${totalCronSteps}\\s+steps:\\s+${dailySweepCount}\\s+daily-gated\\s+maintenance\\s+sweeps\\s+plus\\s+${hourlyJobCount}\\s+hourly\\/cadence\\s+jobs\\)`
  );
  const expectedStateLayerCronRunsRe = new RegExp(
    `runs\\s+${totalCronSteps}\\s+steps\\s*\\(${dailySweepCount}\\s+daily-gated\\s+maintenance\\s+sweeps\\s+plus\\s+${hourlyJobCount}\\s+hourly\\/cadence\\s+jobs\\)`
  );
  if (
    !expectedStateLayerCronSummaryRe.test(stateLayerNorm) ||
    !expectedStateLayerCronRunsRe.test(stateLayerNorm)
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing cron step counts "${totalCronSteps} steps" (${dailySweepCount} daily-gated maintenance sweeps plus ${hourlyJobCount} hourly/cadence jobs) across §4.6 and §5 of ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (stateLayerWinbackMatches.length < 2) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing "runWinback" (winback job) across cron sections (§4.6, §5) of ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (stateLayerSweepMatches.length < 3) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing "sweepExpiredOrderAuthCodes" across cron/sweeper sections (§3, §4.6, §5) of ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (stateLayerWorkshopMatches.length < 2) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing "runWorkshopReminders" across cron sections (§4.6, §5) of ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (stateLayerWorkshopSweepMatches.length < 3) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${stateLayerDocPath})`,
      `missing "purgePastWorkshopAttendeePii" across cron/sweeper sections (§3, §4.6, §5) of ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  const cronAlertRow = workersDoc
    .split(/\r?\n/)
    .find((line) => /^\|\s*`checkout\.js`\s+`scheduled`\s*\|\s*`cron:<step label>`/.test(line));
  if (
    !cronAlertRow ||
    !new RegExp(`\\b${dailySweepCount}\\s+daily\\s+maintenance\\s+sweeps\\b`).test(cronAlertRow) ||
    !cronAlertRow.includes("`retention-sweeps`")
  ) {
    fail(
      `Worker runtime contract parity (${checkoutPath} -> ${workersDocPath})`,
      `missing "${dailySweepCount} daily maintenance sweeps" gated by retention-sweeps in Owner Alerts table of ${workersDocPath}`
    );
    foundFailure = true;
  }

  // E) clientIp() trusts CF-Connecting-IP directly
  for (const [docPath, docText] of [
    [stateLayerDocPath, stateLayerDoc],
    [workersDocPath, workersDoc]
  ]) {
    if (/first\s+`?X-Forwarded-For`?\s+entry/i.test(docText)) {
      fail(
        `Worker runtime contract parity (${httpPath} -> ${docPath})`,
        `stale clientIp() claim "first X-Forwarded-For entry" in ${docPath}`
      );
      foundFailure = true;
    }
    if (/last\s+non-Cloudflare\s+`?X-Forwarded-For`?\s+hop/i.test(docText)) {
      fail(
        `Worker runtime contract parity (${httpPath} -> ${docPath})`,
        `stale clientIp() claim "last non-Cloudflare X-Forwarded-For hop" in ${docPath}`
      );
      foundFailure = true;
    }
    if (!/CF-Connecting-IP/.test(docText)) {
      fail(
        `Worker runtime contract parity (${httpPath} -> ${docPath})`,
        `missing direct CF-Connecting-IP clientIp() contract in ${docPath}`
      );
      foundFailure = true;
    }
  }

  // F) Restock alerts live D1 inventory, events.json workshops, and variant-slug key
  if (section2e) {
    if (section2e.includes("restock-<product id>-<hash>")) {
      fail(
        `Worker runtime contract parity (${restockPath} -> ${workersDocPath})`,
        `stale Resend key "restock-<product id>-<hash>" in section 2e of ${workersDocPath}`
      );
      foundFailure = true;
    }
    const requiredRestockTokens = [
      "events.json",
      "live D1 `inventory`",
      "restock-${product.id}${variantSlug}-${hash}"
    ];
    for (const token of requiredRestockTokens) {
      if (!section2e.includes(token)) {
        fail(
          `Worker runtime contract parity (${restockPath} -> ${workersDocPath})`,
          `missing restock alert token "${token}" in section 2e of ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  // G) sendToUmami() AbortSignal.timeout(3000) deadline in docs/STATE-LAYER.md
  const expectedAbortSignalToken = `AbortSignal.timeout(${analyticsTimeoutMs})`;
  if (/\bAbortController\b/.test(stateLayerDoc)) {
    fail(
      `Worker runtime contract parity (${analyticsPath} -> ${stateLayerDocPath})`,
      `stale "AbortController" reference for server-side Umami sends in ${stateLayerDocPath}`
    );
    foundFailure = true;
  }
  if (!stateLayerDoc.includes(expectedAbortSignalToken)) {
    fail(
      `Worker runtime contract parity (${analyticsPath} -> ${stateLayerDocPath})`,
      `missing "${expectedAbortSignalToken}" deadline for server-side Umami sends in ${stateLayerDocPath}`
    );
    foundFailure = true;
  }

  // H) reportRevenue() stripe-webhook missing-config warning vs analytics: failure log in docs/ANALYTICS.md
  if (/\bnot-configured\b/.test(analyticsDoc)) {
    fail(
      `Worker runtime contract parity (${stripeWebhookPath} -> ${analyticsDocPath})`,
      `stale "not-configured" token under analytics: log guidance in ${analyticsDocPath}`
    );
    foundFailure = true;
  }
  const requiredAnalyticsLogTokens = [
    "stripe-webhook: UMAMI_WEBSITE_ID is not set",
    "`analytics:`",
    "`bot-filtered`",
    "`timeout`"
  ];
  for (const token of requiredAnalyticsLogTokens) {
    if (!analyticsDoc.includes(token)) {
      fail(
        `Worker runtime contract parity (${stripeWebhookPath} -> ${analyticsDocPath})`,
        `missing revenue log token "${token}" in ${analyticsDocPath}`
      );
      foundFailure = true;
    }
  }
  if (!/`http-(?:\.\.\.|…)`/.test(analyticsDoc)) {
    fail(
      `Worker runtime contract parity (${stripeWebhookPath} -> ${analyticsDocPath})`,
      `missing revenue log token "http-..." in ${analyticsDocPath}`
    );
    foundFailure = true;
  }

  // I) /api/health row in workers/README.md
  const healthRow = workersDoc
    .split(/\r?\n/)
    .find((line) => /^\|\s*`GET\/HEAD \/api\/health`/.test(line));
  if (!healthRow) {
    fail(
      `Worker runtime contract parity (${healthPath} -> ${workersDocPath})`,
      `could not locate GET/HEAD /api/health row in ${workersDocPath}`
    );
    foundFailure = true;
  } else {
    if (/\bSELECT 1\b/i.test(healthRow)) {
      fail(
        `Worker runtime contract parity (${healthPath} -> ${workersDocPath})`,
        `stale "SELECT 1" probe claim on GET/HEAD /api/health in ${workersDocPath}`
      );
      foundFailure = true;
    }
    const requiredHealthTokens = [
      "SELECT version FROM schema_version WHERE id = 1",
      "schema_behind",
      "d1Version",
      "requiredVersion",
      "503"
    ];
    for (const token of requiredHealthTokens) {
      if (!healthRow.includes(token)) {
        fail(
          `Worker runtime contract parity (${healthPath} -> ${workersDocPath})`,
          `missing /api/health token "${token}" in ${workersDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  // J) REVIEW_VOTE_SALT in Optional secrets section of workers/README.md
  const optionalSecretsSection = extractMarkdownSection(
    workersDoc,
    /^\*\*Optional \/ feature-gated secrets/m,
    /^> Note on Turnstile|^### /m
  );
  const reviewVoteSaltLine = optionalSecretsSection
    ? optionalSecretsSection.split(/\r?\n/).find((line) => line.includes("REVIEW_VOTE_SALT"))
    : null;
  if (!reviewVoteSaltLine || !reviewVoteSaltLine.includes("MAGIC_LINK_SECRET")) {
    fail(
      `Worker runtime contract parity (${reviewHelpfulnessPath} -> ${workersDocPath})`,
      `missing optional secret "REVIEW_VOTE_SALT" (with MAGIC_LINK_SECRET fallback) in Optional secrets section of ${workersDocPath}`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Worker runtime contract parity: ${totalEndpoints} endpoints, ${totalCronSteps} cron steps (${dailySweepCount}+${hourlyJobCount}), /api/health schema_version probe, loyalty auth/webhook debits, ${liveOrderRouteCount}-route/2-table order history, REVIEW_VOTE_SALT secret, clientIp() last-hop, restock D1/events/variant-slug, Umami ${expectedAbortSignalToken}, and stripe-webhook/analytics revenue log contracts match across ${workersDocPath}, ${stateDocPath}, ${stateLayerDocPath}, ${analyticsDocPath}, and ${devDocPath}`
  );
}

/**
 * 29. Project quiz and ritual contract parity: verifies that `PROJECT.md`
 *     matches the live split shop-only quiz assets (`assets/css/quiz.css` and
 *     `assets/js/quiz-data.js` loaded by `shop.html`), the `RUNTIME_QUIZ_KEYS`
 *     runtime projection in `scripts/build-site-data.js`, and build-only
 *     `ritualDefaults` (excluded from `RUNTIME_CONTENT_SITE_KEYS` and unread
 *     by `assets/js/main.js`).
 */
function checkProjectQuizAndRitualParity(root, { ok, fail }) {
  const docPath = "PROJECT.md";
  const buildPath = "scripts/build-site-data.js";
  const mainPath = "assets/js/main.js";
  const quizBootstrapPath = "assets/js/shop-quiz-bootstrap.js";
  const quizCssPath = "assets/css/quiz.css";
  const stylesCssPath = "assets/css/styles.css";
  const shopHtmlPath = "shop.html";

  const doc = readRel(root, docPath, { fail });
  const buildSrc = readRel(root, buildPath, { fail });
  const mainSrc = readRel(root, mainPath, { fail });
  const quizBootstrapSrc = readRel(root, quizBootstrapPath, { fail });
  const quizCssSrc = readRel(root, quizCssPath, { fail });
  const stylesCssSrc = readRel(root, stylesCssPath, { fail });
  const shopHtmlSrc = readRel(root, shopHtmlPath, { fail });
  if (
    doc === null ||
    buildSrc === null ||
    mainSrc === null ||
    quizBootstrapSrc === null ||
    quizCssSrc === null ||
    stylesCssSrc === null ||
    shopHtmlSrc === null
  ) {
    return;
  }

  function extractStringArray(src, constName) {
    const re = new RegExp(`\\bconst\\s+${constName}\\s*=\\s*\\[`);
    const match = re.exec(src);
    if (!match) return null;
    const openIdx = match.index + match[0].length - 1;
    const block = extractBalancedBlock(src, openIdx, "[", "]");
    if (!block) return null;
    const code = stripJsComments(block);
    return [...code.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  }

  // 1) Non-vacuous source extraction: RUNTIME_QUIZ_KEYS & quiz-data.js emission
  const runtimeQuizKeys = extractStringArray(buildSrc, "RUNTIME_QUIZ_KEYS");
  if (!runtimeQuizKeys || runtimeQuizKeys.length === 0) {
    fail(
      `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
      `could not extract non-empty RUNTIME_QUIZ_KEYS array from ${buildPath}`
    );
    return;
  }

  const buildCodeOnly = stripJsComments(buildSrc);
  if (!/writeFile\(\s*["']assets\/js\/quiz-data\.js["']/.test(buildCodeOnly)) {
    fail(
      `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
      `could not locate writeFile("assets/js/quiz-data.js", ...) emission in ${buildPath}`
    );
    return;
  }

  // 2) Non-vacuous source extraction: RUNTIME_CONTENT_SITE_KEYS excludes ritualDefaults
  const runtimeSiteKeys = extractStringArray(buildSrc, "RUNTIME_CONTENT_SITE_KEYS");
  if (!runtimeSiteKeys || runtimeSiteKeys.length === 0) {
    fail(
      `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
      `could not extract non-empty RUNTIME_CONTENT_SITE_KEYS array from ${buildPath}`
    );
    return;
  }
  if (runtimeSiteKeys.includes("ritualDefaults")) {
    fail(
      `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
      `unexpected ritualDefaults in RUNTIME_CONTENT_SITE_KEYS in ${buildPath} (expected build-time only)`
    );
    return;
  }

  // 3) Non-vacuous source check: assets/js/main.js does not read ritualDefaults at runtime
  const mainCodeOnly = stripJsComments(mainSrc);
  if (/\britualDefaults\b/.test(mainCodeOnly)) {
    fail(
      `Project quiz and ritual parity (${mainPath} -> ${docPath})`,
      `unexpected runtime ritualDefaults reference in ${mainPath}`
    );
    return;
  }

  // 4) Non-vacuous CSS split check: .quiz rules live in assets/css/quiz.css, absent from assets/css/styles.css
  const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const quizCssClean = stripCssComments(quizCssSrc);
  const stylesCssClean = stripCssComments(stylesCssSrc);
  const quizRuleMatches = quizCssClean.match(/\.quiz[\w-]*\b/g);
  if (!quizRuleMatches || quizRuleMatches.length === 0) {
    fail(
      `Project quiz and ritual parity (${quizCssPath} -> ${docPath})`,
      `found 0 .quiz CSS rules in ${quizCssPath}`
    );
    return;
  }
  const leakedQuizRule = /\.quiz[\w-]*\b/.exec(stylesCssClean);
  if (leakedQuizRule) {
    fail(
      `Project quiz and ritual parity (${stylesCssPath} -> ${docPath})`,
      `unexpected ${leakedQuizRule[0]} CSS rule in ${stylesCssPath} (expected shop-only ${quizCssPath})`
    );
    return;
  }

  // 5) Non-vacuous shop.html / shop-quiz-bootstrap.js asset loading check
  const quizBootstrapCodeOnly = stripJsComments(quizBootstrapSrc);
  if (/<link\b[^>]*href=["']\/?assets\/css\/quiz\.css(?:\?[^"']*)?["']/i.test(shopHtmlSrc)) {
    fail(
      `Project quiz and ritual parity (${shopHtmlPath} -> ${docPath})`,
      `unexpected eager assets/css/quiz.css stylesheet link in ${shopHtmlPath} (expected lazy load via ${quizBootstrapPath})`
    );
    return;
  }
  if (!/["']\/?assets\/css\/quiz\.css(?:\?[^"']*)?["']/.test(quizBootstrapCodeOnly)) {
    fail(
      `Project quiz and ritual parity (${quizBootstrapPath} -> ${docPath})`,
      `could not locate lazy assets/css/quiz.css stylesheet loader in ${quizBootstrapPath}`
    );
    return;
  }
  if (/["']\/?assets\/css\/quiz\.css(?:\?[^"']*)?["']/.test(mainCodeOnly)) {
    fail(
      `Project quiz and ritual parity (${mainPath} -> ${docPath})`,
      `unexpected assets/css/quiz.css stylesheet loader in ${mainPath} (expected lazy load in ${quizBootstrapPath})`
    );
    return;
  }
  if (!/<script\b[^>]*src=["']assets\/js\/quiz-data\.js(?:\?[^"']*)?["']/i.test(shopHtmlSrc)) {
    fail(
      `Project quiz and ritual parity (${shopHtmlPath} -> ${docPath})`,
      `could not locate assets/js/quiz-data.js script tag in ${shopHtmlPath}`
    );
    return;
  }

  const lines = doc.split(/\r?\n/);
  let foundFailure = false;

  // 6a) Reject stale claim placing quiz styles under assets/css/styles.css
  const staleStylesQuizRe = /assets\/css\/styles\.css[^\n]*\bquiz\s+styles?\b/i;
  for (const line of lines) {
    const m = staleStylesQuizRe.exec(line);
    if (m) {
      fail(
        `Project quiz and ritual parity (${quizCssPath}, ${stylesCssPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} places quiz styles in ${stylesCssPath} instead of shop-only ${quizCssPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 6a2) Reject stale claim attributing assets/css/quiz.css lazy-loading to assets/js/main.js
  const staleQuizCssMainRe = /assets\/css\/quiz\.css[^\n]*`?(?:assets\/js\/)?main\.js`?/i;
  for (const line of lines) {
    const m = staleQuizCssMainRe.exec(line);
    if (m) {
      fail(
        `Project quiz and ritual parity (${quizCssPath}, ${quizBootstrapPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} attributes ${quizCssPath} lazy-loading to ${mainPath} instead of ${quizBootstrapPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 6b) Reject stale seven-key merge into shared YL_CONTENT.quiz claim
  const staleQuizMergeRe = /merged\s+into\s+`?YL_CONTENT\.quiz`?\s+by\s+the\s+build/i;
  for (const line of lines) {
    const m = staleQuizMergeRe.exec(line);
    if (m) {
      fail(
        `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts split shop-only assets/js/quiz-data.js (${runtimeQuizKeys.join(", ")}) emitted by ${buildPath}`
      );
      foundFailure = true;
      break;
    }
  }

  // 6c) Reject stale main.js runtime consumption of ritualDefaults
  const staleRitualMainRe =
    /\britualDefaults\b[^\n]*\b(?:consumed|read|loaded|used)\b[^\n]*`?(?:assets\/js\/)?main\.js`?|\b(?:assets\/js\/)?main\.js`?\s+(?:reads?|consumes?|uses?)\s+[^\n]*\britualDefaults\b/i;
  for (const line of lines) {
    const m = staleRitualMainRe.exec(line);
    if (m) {
      fail(
        `Project quiz and ritual parity (${buildPath}, ${mainPath} -> ${docPath})`,
        `stale claim "${m[0]}" in ${docPath} contradicts build-only ritualDefaults in ${buildPath} (unread in ${mainPath})`
      );
      foundFailure = true;
      break;
    }
  }

  // 6d) Require current contract tokens in PROJECT.md
  const requiredTokens = [
    { token: "assets/css/quiz.css", source: `${quizCssPath}, ${quizBootstrapPath}` },
    { token: "assets/js/shop-quiz-bootstrap.js", source: quizBootstrapPath },
    { token: "assets/js/quiz-data.js", source: `${buildPath}, ${shopHtmlPath}` },
    { token: "RUNTIME_QUIZ_KEYS", source: buildPath }
  ];
  for (const { token, source } of requiredTokens) {
    if (!doc.includes(token)) {
      fail(
        `Project quiz and ritual parity (${source} -> ${docPath})`,
        `missing required token ${token} in ${docPath} (live contract in ${source})`
      );
      foundFailure = true;
    }
  }

  const missingQuizKeys = runtimeQuizKeys.filter((key) => !doc.includes(`\`${key}\``));
  if (missingQuizKeys.length > 0) {
    fail(
      `Project quiz and ritual parity (${buildPath} -> ${docPath})`,
      `missing RUNTIME_QUIZ_KEYS member(s) ${missingQuizKeys.join(", ")} in ${docPath} (live allowlist in ${buildPath})`
    );
    foundFailure = true;
  }

  if (foundFailure) return;

  ok(
    `Project quiz and ritual parity: ${docPath} matches shop-only ${quizCssPath} and assets/js/quiz-data.js in ${shopHtmlPath}, ${runtimeQuizKeys.length}-key RUNTIME_QUIZ_KEYS (${runtimeQuizKeys.join(", ")}) in ${buildPath}, and build-only ritualDefaults (unread in ${mainPath})`
  );
}

const FONT_COUNT_WORDS = {
  1: "one",
  2: "two",
  3: "three",
  4: "four",
  5: "five",
  6: "six",
  7: "seven",
  8: "eight",
  9: "nine",
  10: "ten"
};

/**
 * Escapes special RegExp characters in a literal string.
 *
 * @param {string} str
 * @returns {string}
 */
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns true if `snippet` mentions `fontFile` either verbatim (e.g.
 * `dm-sans-600.woff2`), by stem (`dm-sans-600`), or via slash-grouped weight
 * shorthand for the same family (`dm-sans-400/500/600/700`).
 *
 * @param {string} snippet
 * @param {string} fontFile
 * @returns {boolean}
 */
function fontMentionedInSnippet(snippet, fontFile) {
  if (snippet.includes(fontFile)) return true;
  const stem = fontFile.replace(/\.woff2$/i, "");
  if (new RegExp(`\\b${escapeRegExp(stem)}\\b`).test(snippet)) return true;
  const weightMatch = /^(.+)-(\d+)$/.exec(stem);
  if (!weightMatch) return false;
  const [, family, weight] = weightMatch;
  const shorthandRe = new RegExp(`\\b${escapeRegExp(family)}-(\\d+(?:/\\d+)+)`, "g");
  for (const m of snippet.matchAll(shorthandRe)) {
    const weights = m[1].split("/");
    if (weights.includes(weight)) return true;
  }
  return false;
}

/**
 * 30) Developer, font, and setup guides parity:
 *     - Self-hosted `.woff2` files across `assets/fonts/`, `assets/css/styles.css`,
 *       and `sw.js` `ASSETS_TO_CACHE` match all four font mentions in
 *       `docs/DEVELOPMENT.md` and `docs/SELF-HOSTING-FONTS.md` (§1 & §5).
 *     - Metric-matched `@font-face` fallback names (`size-adjust:` blocks in
 *       `assets/css/styles.css`) match `docs/DEVELOPMENT.md` §15 and
 *       `docs/SELF-HOSTING-FONTS.md`.
 *     - Inline flat-rate `shippingCents` assignment in `workers/checkout.js` /
 *       `workers/checkout-internals.js` matches `docs/DEVELOPMENT.md` §8
 *       (no nonexistent `flatShippingRateCents`).
 *     - `admin/config.yml` `events` collection label matches `docs/DEVELOPMENT.md`
 *       and `docs/SETUP-GUIDE.md` (no retired `Markets, Fairs & Pride Dates`).
 */
function checkDeveloperGuidesFontShippingCmsParity(root, { ok, fail }) {
  const fontsDirRel = "assets/fonts";
  const stylesPath = "assets/css/styles.css";
  const swPath = "sw.js";
  const checkoutPath = "workers/checkout.js";
  const checkoutInternalsPath = "workers/checkout-internals.js";
  const adminConfigPath = "admin/config.yml";
  const devDocPath = "docs/DEVELOPMENT.md";
  const fontsDocPath = "docs/SELF-HOSTING-FONTS.md";
  const setupDocPath = "docs/SETUP-GUIDE.md";

  const fontsDirFull = path.join(root, fontsDirRel);
  if (!fs.existsSync(fontsDirFull) || !fs.statSync(fontsDirFull).isDirectory()) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `missing required directory ${fontsDirRel}/`
    );
    return;
  }
  const diskFonts = fs
    .readdirSync(fontsDirFull)
    .filter((f) => f.endsWith(".woff2"))
    .sort();
  if (diskFonts.length === 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `extracted 0 .woff2 font files from ${fontsDirRel}/`
    );
    return;
  }

  const stylesSrc = readRel(root, stylesPath, { fail });
  const swSrc = readRel(root, swPath, { fail });
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const checkoutInternalsSrc = readRel(root, checkoutInternalsPath, { fail });
  const adminConfigSrc = readRel(root, adminConfigPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  const fontsDoc = readRel(root, fontsDocPath, { fail });
  const setupDoc = readRel(root, setupDocPath, { fail });
  if (
    stylesSrc === null ||
    swSrc === null ||
    checkoutSrc === null ||
    checkoutInternalsSrc === null ||
    adminConfigSrc === null ||
    devDoc === null ||
    fontsDoc === null ||
    setupDoc === null
  ) {
    return;
  }

  // 1) Non-vacuous extraction of @font-face .woff2 files and metric-matched fallbacks from styles.css
  const cssFontSet = new Set();
  const metricFallbacks = [];
  for (const m of stylesSrc.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const block = m[1];
    const urlMatch = /url\(\s*["']?\.\.\/fonts\/([^"')]+\.woff2)["']?\s*\)/.exec(block);
    if (urlMatch) cssFontSet.add(urlMatch[1]);
    if (/\bsize-adjust\s*:/.test(block)) {
      const famMatch = /\bfont-family\s*:\s*["']([^"']+)["']/.exec(block);
      if (famMatch) metricFallbacks.push(famMatch[1].trim());
    }
  }
  const cssFonts = [...cssFontSet].sort();
  if (cssFonts.length === 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${stylesPath} -> ${devDocPath})`,
      `extracted 0 @font-face .woff2 rules from ${stylesPath}`
    );
    return;
  }
  if (metricFallbacks.length === 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${stylesPath} -> ${devDocPath})`,
      `extracted 0 metric-matched @font-face fallbacks (size-adjust) from ${stylesPath}`
    );
    return;
  }
  const missingInCss = diskFonts.filter((f) => !cssFontSet.has(f));
  const extraInCss = cssFonts.filter((f) => !diskFonts.includes(f));
  if (missingInCss.length > 0 || extraInCss.length > 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${stylesPath} <-> ${fontsDirRel}/ -> ${devDocPath})`,
      `font mismatch between ${fontsDirRel}/ and ${stylesPath}: missing in CSS=[${missingInCss.join(", ")}], extra in CSS=[${extraInCss.join(", ")}]`
    );
    return;
  }

  // 2) Non-vacuous extraction of precached /assets/fonts/*.woff2 paths from sw.js ASSETS_TO_CACHE
  const swCode = stripJsComments(swSrc);
  const cacheStart = /\bASSETS_TO_CACHE\s*=\s*\[/.exec(swCode);
  const cacheBlock = cacheStart
    ? extractBalancedBlock(swCode, cacheStart.index + cacheStart[0].length - 1, "[", "]")
    : null;
  const swFontSet = new Set();
  if (cacheBlock) {
    for (const m of cacheBlock.matchAll(/["']\/assets\/fonts\/([^"']+\.woff2)["']/g)) {
      swFontSet.add(m[1]);
    }
  }
  const swFonts = [...swFontSet].sort();
  if (swFonts.length === 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${swPath} -> ${fontsDocPath})`,
      `extracted 0 /assets/fonts/*.woff2 entries from ASSETS_TO_CACHE in ${swPath}`
    );
    return;
  }
  const missingInSw = diskFonts.filter((f) => !swFontSet.has(f));
  const extraInSw = swFonts.filter((f) => !diskFonts.includes(f));
  if (missingInSw.length > 0 || extraInSw.length > 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${swPath} <-> ${fontsDirRel}/ -> ${fontsDocPath})`,
      `font mismatch between ${fontsDirRel}/ and ${swPath}: missing in sw.js=[${missingInSw.join(", ")}], extra in sw.js=[${extraInSw.join(", ")}]`
    );
    return;
  }

  // 3) Non-vacuous extraction of flat shipping rate assigned to shippingCents in workers/checkout.js
  const checkoutCode = stripJsComments(checkoutSrc);
  const checkoutInternalsCode = stripJsComments(checkoutInternalsSrc);
  const shippingMatch =
    /\bconst\s+shippingCents\s*=\s*[^;]*\?\s*(\d+|FLAT_SHIPPING_CENTS)\s*:\s*0\s*;/.exec(
      checkoutCode
    );
  let flatShippingCents = "";
  if (shippingMatch) {
    if (shippingMatch[1] === "FLAT_SHIPPING_CENTS") {
      const constMatch = /\bexport\s+const\s+FLAT_SHIPPING_CENTS\s*=\s*(\d+)\s*;/.exec(
        checkoutInternalsCode
      );
      if (constMatch) flatShippingCents = constMatch[1];
    } else {
      flatShippingCents = shippingMatch[1];
    }
  }
  if (!flatShippingCents || Number(flatShippingCents) <= 0) {
    fail(
      `Developer guides font, shipping, and CMS parity (${checkoutPath} -> ${devDocPath})`,
      `could not extract shippingCents flat-rate amount in ${checkoutPath} / ${checkoutInternalsPath}`
    );
    return;
  }
  const hasFlatShippingRateCentsConst = /\bflatShippingRateCents\b/.test(checkoutCode);

  // 4) Non-vacuous extraction of events collection label from admin/config.yml
  const eventsLabelMatch =
    /^[ \t]*-\s+name:\s*["']?events["']?\s*\n[ \t]+label:\s*["']?([^"'\n]+)["']?/m.exec(
      adminConfigSrc
    );
  const eventsLabel = eventsLabelMatch ? eventsLabelMatch[1].trim() : "";
  if (!eventsLabel) {
    fail(
      `Developer guides font, shipping, and CMS parity (${adminConfigPath} -> ${devDocPath}, ${setupDocPath})`,
      `could not extract label for events collection in ${adminConfigPath}`
    );
    return;
  }

  let foundFailure = false;

  // A) docs/DEVELOPMENT.md font inventory across all 4 mentions
  const treeLineMatch = /^[^\n]*fonts\/\*\.woff2[^\n]*$/m.exec(devDoc);
  if (!treeLineMatch) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `missing "fonts/*.woff2" inventory line in ${devDocPath}`
    );
    foundFailure = true;
  } else {
    for (const fontFile of diskFonts) {
      if (!fontMentionedInSnippet(treeLineMatch[0], fontFile)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
          `missing "${fontFile}" in repo tree "fonts/*.woff2" line of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const devSection3 = extractMarkdownSection(devDoc, /^## 3\./m, /^## 4\./m);
  if (!devSection3) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `could not locate section "## 3." in ${devDocPath}`
    );
    foundFailure = true;
  } else {
    for (const fontFile of diskFonts) {
      if (!devSection3.includes(fontFile)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
          `missing "${fontFile}" in section 3 of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const devSection4 = extractMarkdownSection(devDoc, /^## 4\./m, /^## 5\./m);
  const headFontComment = devSection4
    ? /<!--[\s\S]*?assets\/fonts\/[\s\S]*?-->/.exec(devSection4)
    : null;
  if (!headFontComment) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `could not locate self-hosted font <head> comment in section 4 of ${devDocPath}`
    );
    foundFailure = true;
  } else {
    for (const fontFile of diskFonts) {
      if (!fontMentionedInSnippet(headFontComment[0], fontFile)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
          `missing "${fontFile}" in section 4 <head> boilerplate comment of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  const selfHostedParaMatch = /\*\*Self-hosted fonts\.\*\*[\s\S]*?(?:\n\n|$)/.exec(devDoc);
  if (!selfHostedParaMatch) {
    fail(
      `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
      `could not locate "**Self-hosted fonts.**" paragraph in ${devDocPath}`
    );
    foundFailure = true;
  } else {
    const fontPara = selfHostedParaMatch[0];
    for (const fontFile of diskFonts) {
      if (!fontPara.includes(fontFile)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
          `missing "${fontFile}" in section 15 "**Self-hosted fonts.**" of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
    const countWord = FONT_COUNT_WORDS[diskFonts.length];
    const countPattern = countWord
      ? new RegExp(
          `\\b(?:${countWord}|${diskFonts.length})\\s+static\\s+\`?\\.woff2\`?\\s+files`,
          "i"
        )
      : new RegExp(`\\b${diskFonts.length}\\s+static\\s+\`?\\.woff2\`?\\s+files`, "i");
    if (!countPattern.test(fontPara)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${devDocPath})`,
        `stale or missing "${countWord || diskFonts.length} static .woff2 files" count in section 15 of ${devDocPath}`
      );
      foundFailure = true;
    }

    // B) Metric-matched fallback names in docs/DEVELOPMENT.md §15
    for (const fallbackName of metricFallbacks) {
      if (!fontPara.includes(fallbackName)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${stylesPath} -> ${devDocPath})`,
          `missing metric-matched fallback "${fallbackName}" in section 15 of ${devDocPath}`
        );
        foundFailure = true;
      }
    }
    if (
      !metricFallbacks.includes("Georgia") &&
      /fallbacks\s*\([^)]*\bGeorgia\b[^)]*\)/.test(fontPara)
    ) {
      fail(
        `Developer guides font, shipping, and CMS parity (${stylesPath} -> ${devDocPath})`,
        `stale metric-matched fallback "Georgia" in section 15 of ${devDocPath}`
      );
      foundFailure = true;
    }
  }

  // C) docs/SELF-HOSTING-FONTS.md font inventory, metric-matched fallbacks, and §5 sw.js precache
  for (const fontFile of diskFonts) {
    if (!fontsDoc.includes(fontFile)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${fontsDirRel}/ -> ${fontsDocPath})`,
        `missing "${fontFile}" in ${fontsDocPath}`
      );
      foundFailure = true;
    }
  }
  for (const fallbackName of metricFallbacks) {
    if (!fontsDoc.includes(fallbackName)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${stylesPath} -> ${fontsDocPath})`,
        `missing metric-matched fallback "${fallbackName}" in ${fontsDocPath}`
      );
      foundFailure = true;
    }
  }
  const fontsSection5 = extractMarkdownSection(fontsDoc, /^## 5\./m, /^## 6\./m);
  if (!fontsSection5) {
    fail(
      `Developer guides font, shipping, and CMS parity (${swPath} -> ${fontsDocPath})`,
      `could not locate section "## 5." in ${fontsDocPath}`
    );
    foundFailure = true;
  } else {
    const swCountWord = FONT_COUNT_WORDS[swFonts.length];
    const swCountPattern = swCountWord
      ? new RegExp(
          `\\b(?:${swCountWord}|${swFonts.length})\\s+\`?/assets/fonts/\\*\\.woff2\`?`,
          "i"
        )
      : new RegExp(`\\b${swFonts.length}\\s+\`?/assets/fonts/\\*\\.woff2\`?`, "i");
    if (!swCountPattern.test(fontsSection5)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${swPath} -> ${fontsDocPath})`,
        `stale or missing "${swCountWord || swFonts.length} /assets/fonts/*.woff2" precache count in section 5 of ${fontsDocPath}`
      );
      foundFailure = true;
    }
    for (const fontFile of swFonts) {
      if (!fontsSection5.includes(fontFile)) {
        fail(
          `Developer guides font, shipping, and CMS parity (${swPath} -> ${fontsDocPath})`,
          `missing precached font "${fontFile}" in section 5 of ${fontsDocPath}`
        );
        foundFailure = true;
      }
    }
  }

  // D) docs/DEVELOPMENT.md inline shippingCents documentation (no nonexistent flatShippingRateCents)
  if (!hasFlatShippingRateCentsConst && /\bflatShippingRateCents\b/.test(devDoc)) {
    fail(
      `Developer guides font, shipping, and CMS parity (${checkoutPath} -> ${devDocPath})`,
      `stale nonexistent identifier "flatShippingRateCents" in ${devDocPath}`
    );
    foundFailure = true;
  }
  const shippingBulletMatch = /^- Shipping:[\s\S]*?(?=\n- |\n## |$)/m.exec(devDoc);
  if (!shippingBulletMatch) {
    fail(
      `Developer guides font, shipping, and CMS parity (${checkoutPath} -> ${devDocPath})`,
      `could not locate "- Shipping:" bullet in ${devDocPath}`
    );
    foundFailure = true;
  } else {
    const shippingBullet = shippingBulletMatch[0];
    if (!/\bshippingCents\b/.test(shippingBullet)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${checkoutPath} -> ${devDocPath})`,
        `missing "shippingCents" in "- Shipping:" bullet of ${devDocPath}`
      );
      foundFailure = true;
    }
    if (!new RegExp(`\\b${escapeRegExp(flatShippingCents)}\\b`).test(shippingBullet)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${checkoutPath} -> ${devDocPath})`,
        `missing inline flat-rate amount "${flatShippingCents}" in "- Shipping:" bullet of ${devDocPath}`
      );
      foundFailure = true;
    }
  }

  // E) admin/config.yml events collection label across docs/DEVELOPMENT.md and docs/SETUP-GUIDE.md
  const retiredEventsLabel = "Markets, Fairs & Pride Dates";
  for (const [targetPath, targetDoc] of [
    [devDocPath, devDoc],
    [setupDocPath, setupDoc]
  ]) {
    if (eventsLabel !== retiredEventsLabel && targetDoc.includes(retiredEventsLabel)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${adminConfigPath} -> ${targetPath})`,
        `stale retired events collection label "${retiredEventsLabel}" in ${targetPath}`
      );
      foundFailure = true;
    }
    if (!targetDoc.includes(eventsLabel)) {
      fail(
        `Developer guides font, shipping, and CMS parity (${adminConfigPath} -> ${targetPath})`,
        `missing live events collection label "${eventsLabel}" in ${targetPath}`
      );
      foundFailure = true;
    }
  }

  if (foundFailure) return;

  ok(
    `Developer guides font, shipping, and CMS parity: ${diskFonts.length} .woff2 fonts, ${metricFallbacks.length} metric-matched fallbacks (${metricFallbacks.join(", ")}), inline shippingCents (${flatShippingCents} cents), and CMS events label "${eventsLabel}" match across ${devDocPath}, ${fontsDocPath}, and ${setupDocPath}`
  );
}

/**
 * 31. Local QA & git hooks parity across `package.json`, `.github/workflows/test.yml`,
 *     `run-launch-checks.command`, `AGENTS.md`, and `.githooks/`.
 */
function checkLocalQaAndHooksParity(root, { ok, fail }) {
  const pkgPath = "package.json";
  const testYmlPath = ".github/workflows/test.yml";
  const launchPath = "run-launch-checks.command";
  const agentsPath = "AGENTS.md";
  const preCommitPath = ".githooks/pre-commit";
  const prePushPath = ".githooks/pre-push";

  const pkgRaw = readRel(root, pkgPath, { fail });
  const testYml = readRel(root, testYmlPath, { fail });
  const launchSrc = readRel(root, launchPath, { fail });
  const agentsDoc = readRel(root, agentsPath, { fail });
  const preCommitSrc = readRel(root, preCommitPath, { fail });
  const prePushSrc = readRel(root, prePushPath, { fail });
  if (
    pkgRaw === null ||
    testYml === null ||
    launchSrc === null ||
    agentsDoc === null ||
    preCommitSrc === null ||
    prePushSrc === null
  ) {
    return;
  }

  let pkg;
  try {
    pkg = JSON.parse(pkgRaw);
  } catch (err) {
    fail("Local QA & git hooks parity", `invalid JSON in ${pkgPath}: ${err.message}`);
    return;
  }

  const scripts = (pkg && pkg.scripts) || {};
  const qaLocalRaw = typeof scripts["qa:local"] === "string" ? scripts["qa:local"].trim() : "";
  if (!qaLocalRaw) {
    fail(
      `Local QA & git hooks parity (${pkgPath})`,
      `missing or empty "qa:local" script in ${pkgPath}`
    );
    return;
  }
  const qaLocalGates = qaLocalRaw
    .split(/\s*&&\s*/)
    .map((cmd) => cmd.trim())
    .filter(Boolean);
  if (qaLocalGates.length === 0) {
    fail(
      `Local QA & git hooks parity (${pkgPath})`,
      `extracted 0 ordered gates from "qa:local" in ${pkgPath}`
    );
    return;
  }

  // Extract ordered npm gates from the `qa:` job in `.github/workflows/test.yml`
  const ymlLines = testYml.split(/\r?\n/);
  let inQaJob = false;
  const ciQaGates = [];
  for (let i = 0; i < ymlLines.length; i++) {
    const line = ymlLines[i];
    if (!inQaJob) {
      if (/^ {2}qa\s*:/.test(line)) {
        inQaJob = true;
      }
      continue;
    }
    if (/^ {2}[A-Za-z0-9_-]+\s*:/.test(line)) {
      break;
    }
    const runMatch = /^\s*(?:-\s*)?run:\s*(.+?)\s*$/.exec(line);
    if (!runMatch) continue;
    const cmd = runMatch[1].trim();
    // Skip network-only `npm run audit:deps` so local pre-push `qa:local` stays offline-safe.
    if (/^npm (?:run [a-zA-Z0-9:_-]+|test)$/.test(cmd) && cmd !== "npm run audit:deps") {
      ciQaGates.push(cmd);
    }
  }
  if (ciQaGates.length === 0) {
    fail(
      `Local QA & git hooks parity (${testYmlPath})`,
      `extracted 0 npm gates from qa job in ${testYmlPath}`
    );
    return;
  }

  let hadFailure = false;

  // 1) package.json qa:local matches .github/workflows/test.yml qa job gates in exact order
  if (qaLocalGates.join(" && ") !== ciQaGates.join(" && ")) {
    fail(
      `Local QA & git hooks parity (${testYmlPath} -> ${pkgPath})`,
      `"qa:local" in ${pkgPath} (${qaLocalGates.join(" && ")}) disagrees with qa job in ${testYmlPath} (${ciQaGates.join(" && ")})`
    );
    hadFailure = true;
  }

  // 2) package.json prepare script wires .githooks safely (guarded on .git and CI)
  const prepareRaw = typeof scripts.prepare === "string" ? scripts.prepare : "";
  if (
    !prepareRaw.includes("core.hooksPath") ||
    !prepareRaw.includes(".githooks") ||
    !prepareRaw.includes(".git") ||
    !/\bCI\b/.test(prepareRaw)
  ) {
    fail(
      `Local QA & git hooks parity (${pkgPath})`,
      `"prepare" script in ${pkgPath} must configure core.hooksPath .githooks with .git and CI guards`
    );
    hadFailure = true;
  }

  // 3) run-launch-checks.command calls npm run qa:local before browser suites and guards read prompt
  const qaIdx = launchSrc.indexOf("npm run qa:local");
  const intIdx = launchSrc.indexOf("npm run test:integration");
  const cbIdx = launchSrc.indexOf("npm run test:cross-browser");
  if (qaIdx === -1) {
    fail(
      `Local QA & git hooks parity (${pkgPath} -> ${launchPath})`,
      `missing \`npm run qa:local\` invocation in ${launchPath}`
    );
    hadFailure = true;
  } else if (intIdx === -1 || cbIdx === -1 || qaIdx > intIdx || qaIdx > cbIdx) {
    fail(
      `Local QA & git hooks parity (${pkgPath} -> ${launchPath})`,
      `${launchPath} must invoke \`npm run qa:local\` before \`npm run test:integration\` and \`npm run test:cross-browser\``
    );
    hadFailure = true;
  }

  if (
    !/if\s+\[\s*-t\s+0\s*\]\s*&&\s*\[\s*-t\s+1\s*\];\s*then[\s\S]*?read\s+-n\s+1/.test(launchSrc)
  ) {
    fail(
      `Local QA & git hooks parity (${launchPath})`,
      `${launchPath} must guard \`read -n 1\` behind \`[ -t 0 ] && [ -t 1 ]\` for non-interactive shells`
    );
    hadFailure = true;
  }

  // 4) AGENTS.md Section 3 mandatory verification table includes qa:local and every qa:local gate + .githooks/
  const mandatorySection = extractMarkdownSection(
    agentsDoc,
    /^## 3\. Maintenance Scripts & Verification Pipeline\b/m,
    /^### /m
  );
  if (!mandatorySection) {
    fail(
      `Local QA & git hooks parity (${agentsPath})`,
      `could not locate Section 3 mandatory verification table in ${agentsPath}`
    );
    hadFailure = true;
  } else {
    const mandatoryScripts = new Set();
    for (const line of mandatorySection.split(/\r?\n/)) {
      if (!line.trim().startsWith("|")) continue;
      const m = /\|\s*`npm (?:run )?([a-zA-Z0-9:_-]+)`\s*\|/.exec(line);
      if (m) mandatoryScripts.add(m[1]);
    }
    if (mandatoryScripts.size === 0) {
      fail(
        `Local QA & git hooks parity (${agentsPath})`,
        `extracted 0 commands from Section 3 mandatory table in ${agentsPath}`
      );
      hadFailure = true;
    } else {
      const requiredMandatory = ["qa:local"].concat(
        qaLocalGates.map((cmd) => cmd.replace(/^npm\s+(?:run\s+)?/, ""))
      );
      const missingMandatory = requiredMandatory.filter((s) => !mandatoryScripts.has(s));
      if (missingMandatory.length) {
        fail(
          `Local QA & git hooks parity (${testYmlPath} -> ${agentsPath})`,
          `Section 3 mandatory verification table in ${agentsPath} is missing: ${missingMandatory.join(", ")}`
        );
        hadFailure = true;
      }
    }
  }

  const section3 = extractMarkdownSection(
    agentsDoc,
    /^## 3\. Maintenance Scripts & Verification Pipeline\b/m,
    /^### Page Weight Gate\b/m
  );
  if (!section3 || !section3.includes(".githooks/")) {
    fail(
      `Local QA & git hooks parity (${preCommitPath} -> ${agentsPath})`,
      `Section 3 of ${agentsPath} must document \`.githooks/\``
    );
    hadFailure = true;
  }

  // 5) .githooks/pre-commit and .githooks/pre-push run expected strict gates
  const requiredPreCommit = [
    "node scripts/qa-check.js --hygiene-only",
    "npm run lint",
    "npm run format:check",
    "npm run test:cms-schema"
  ];
  if (!/\bset\s+-[A-Za-z]*e/.test(preCommitSrc)) {
    fail(
      `Local QA & git hooks parity (${preCommitPath})`,
      `${preCommitPath} must enable strict exit-on-error mode (set -euo pipefail)`
    );
    hadFailure = true;
  }
  const missingPreCommit = requiredPreCommit.filter((cmd) => !preCommitSrc.includes(cmd));
  if (missingPreCommit.length) {
    fail(
      `Local QA & git hooks parity (${preCommitPath})`,
      `${preCommitPath} is missing required gate(s): ${missingPreCommit.join(", ")}`
    );
    hadFailure = true;
  }

  if (!/\bset\s+-[A-Za-z]*e/.test(prePushSrc) || !prePushSrc.includes("npm run qa:local")) {
    fail(
      `Local QA & git hooks parity (${prePushPath})`,
      `${prePushPath} must enable strict mode and execute \`npm run qa:local\``
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Local QA & git hooks parity: ${qaLocalGates.length} ordered gates match across ${pkgPath}, ${testYmlPath}, ${launchPath}, ${agentsPath}, and .githooks/`
    );
  }
}

/**
 * 32. CMS & README docs parity across `README.md`, `docs/DEVELOPMENT.md`, and
 *     `docs/EDITING-GUIDE.md`:
 *     - Publish timing in `README.md` matches the debounce sleep in
 *       `.github/workflows/cms-publish.yml` and the 3-5 min window + Publish
 *       Now bypass in `admin/config.yml` (rejects stale `1-2 minutes` claim).
 *     - Journal disabled status in `README.md` and `docs/DEVELOPMENT.md`
 *       (Section 2 File structure and header nav snippet) matches forced HTTP
 *       404 redirects in `_redirects` and the empty Journal nav slot in
 *       `index.html`.
 *     - Section 20 of `docs/DEVELOPMENT.md` documents object-form
 *       `publish_mode` (`type: editorial_workflow`,
 *       `allow_incomplete_drafts: false`) from `admin/config.yml` and
 *       `package.json` + `npm run sync-sveltia` from `scripts/sync-sveltia.js`
 *       (rejects scalar `publish_mode: editorial_workflow`, manual
 *       `openssl dgst -sha384`, and test-only `package.json` claims).
 *     - `docs/EDITING-GUIDE.md` states that partial per-option variant stock
 *       counts block Save inline, matching `variant-stock-all-or-none`
 *       severity `"error"` in `admin/cms-validation-rules.js`,
 *       `CMS.registerValidator` in `admin/cms-labels.js`, and `admin/help.html`.
 */
function checkCmsAndReadmeDocsParity(root, { ok, fail }) {
  const readmePath = "README.md";
  const devPath = "docs/DEVELOPMENT.md";
  const editingPath = "docs/EDITING-GUIDE.md";
  const publishYmlPath = ".github/workflows/cms-publish.yml";
  const configPath = "admin/config.yml";
  const preparePublishPath = "scripts/prepare-publish.js";
  const redirectsPath = "_redirects";
  const indexPath = "index.html";
  const pkgPath = "package.json";
  const syncSveltiaPath = "scripts/sync-sveltia.js";
  const validationRulesPath = "admin/cms-validation-rules.js";
  const cmsLabelsPath = "admin/cms-labels.js";
  const helpPath = "admin/help.html";

  const readmeDoc = readRel(root, readmePath, { fail });
  const devDoc = readRel(root, devPath, { fail });
  const editingDoc = readRel(root, editingPath, { fail });
  const publishYml = readRel(root, publishYmlPath, { fail });
  const configYml = readRel(root, configPath, { fail });
  const preparePublishSrc = readRel(root, preparePublishPath, { fail });
  const redirectsSrc = readRel(root, redirectsPath, { fail });
  const indexHtml = readRel(root, indexPath, { fail });
  const pkgRaw = readRel(root, pkgPath, { fail });
  const syncSveltiaSrc = readRel(root, syncSveltiaPath, { fail });
  const validationRulesSrc = readRel(root, validationRulesPath, { fail });
  const cmsLabelsSrc = readRel(root, cmsLabelsPath, { fail });
  const helpHtml = readRel(root, helpPath, { fail });

  if (
    readmeDoc === null ||
    devDoc === null ||
    editingDoc === null ||
    publishYml === null ||
    configYml === null ||
    preparePublishSrc === null ||
    redirectsSrc === null ||
    indexHtml === null ||
    pkgRaw === null ||
    syncSveltiaSrc === null ||
    validationRulesSrc === null ||
    cmsLabelsSrc === null ||
    helpHtml === null
  ) {
    return;
  }

  let pkg;
  try {
    pkg = JSON.parse(pkgRaw);
  } catch (err) {
    fail(
      `CMS & README docs parity (${pkgPath})`,
      `failed to parse ${pkgPath}: ${(err && err.message) || err}`
    );
    return;
  }

  let hadFailure = false;

  // --- 1) Publish timing (.github/workflows/cms-publish.yml + admin/cms-labels.js + admin/config.yml -> README.md, admin/help.html, docs/EDITING-GUIDE.md) ---
  const sleepMatch = /\bsleep\s+(\d+)\b/.exec(publishYml);
  const sleepSecs = sleepMatch ? Number(sleepMatch[1]) : 0;
  const hasPublishNowDispatch = publishYml.includes("cms-publish-now");
  const hasConfigWindow = /3\s*[–-]\s*5\s*min/i.test(configYml);
  const hasConfigSkipWindow = /2\s*[–-]\s*4\s*min/i.test(configYml);
  const hasConfigPublishNow = configYml.includes("Publish Now");
  const hasLabelsSkipWindow = /\b2\s*[–-]\s*4\s*min\b/i.test(cmsLabelsSrc);
  const hasLabelsTotalWindow = /\b3\s*[–-]\s*5\s*min\b/i.test(cmsLabelsSrc);

  if (!sleepMatch || sleepSecs <= 0 || sleepSecs % 60 !== 0) {
    fail(
      `CMS & README docs parity (${publishYmlPath} -> ${readmePath})`,
      `could not extract positive whole-minute debounce \`sleep <seconds>\` contract from ${publishYmlPath}`
    );
    hadFailure = true;
  } else if (!hasPublishNowDispatch) {
    fail(
      `CMS & README docs parity (${publishYmlPath} -> ${readmePath})`,
      `could not locate \`cms-publish-now\` bypass contract in ${publishYmlPath}`
    );
    hadFailure = true;
  } else if (!hasLabelsSkipWindow || !hasLabelsTotalWindow) {
    fail(
      `CMS & README docs parity (${cmsLabelsPath} -> ${helpPath}, ${editingPath})`,
      `could not locate 2-4 min Publish Now and 3-5 min total publish windows in ${cmsLabelsPath}`
    );
    hadFailure = true;
  } else if (!hasConfigWindow || !hasConfigSkipWindow || !hasConfigPublishNow) {
    fail(
      `CMS & README docs parity (${configPath} -> ${readmePath})`,
      `could not locate 3-5 min / 2-4 min publish windows and \`Publish Now\` contract in ${configPath}`
    );
    hadFailure = true;
  } else {
    const debounceMins = sleepSecs / 60;
    const staleTimingMatch = /\b1\s*(?:[-–]|to)\s*2\s*minutes?\b/i.exec(readmeDoc);
    if (staleTimingMatch) {
      fail(
        `CMS & README docs parity (${publishYmlPath} -> ${readmePath})`,
        `stale publish timing claim "${staleTimingMatch[0]}" in ${readmePath} contradicts ${debounceMins}-minute debounce in ${publishYmlPath} and 3-5 min window in ${configPath}`
      );
      hadFailure = true;
    }
    const debounceRe = new RegExp(`\\b${debounceMins}\\s*(?:-|\\s)?minutes?\\b`, "i");
    if (!debounceRe.test(readmeDoc)) {
      fail(
        `CMS & README docs parity (${publishYmlPath} -> ${readmePath})`,
        `missing ${debounceMins}-minute batch debounce timing in ${readmePath} (source: \`sleep ${sleepSecs}\` in ${publishYmlPath})`
      );
      hadFailure = true;
    }
    if (!/\b3\s*(?:[-–]|to)\s*5\s*minutes?\b/i.test(readmeDoc)) {
      fail(
        `CMS & README docs parity (${configPath} -> ${readmePath})`,
        `missing 3-5 minute publish window in ${readmePath} (source: ${configPath})`
      );
      hadFailure = true;
    }
    if (!readmeDoc.includes("Publish Now")) {
      fail(
        `CMS & README docs parity (${configPath} -> ${readmePath})`,
        `missing \`Publish Now\` bypass mention in ${readmePath} (source: ${publishYmlPath}, ${configPath})`
      );
      hadFailure = true;
    }

    const staleFourToSixRe = /\b4\s*[–-]\s*6\s*min(?:utes?)?\b/i;
    const staleHelpMatch = staleFourToSixRe.exec(helpHtml);
    if (staleHelpMatch) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${helpPath})`,
        `stale publish timing claim "${staleHelpMatch[0]}" in ${helpPath} contradicts ${debounceMins}-minute debounce in ${publishYmlPath} and 3-5 min / 2-4 min windows in ${cmsLabelsPath}`
      );
      hadFailure = true;
    }
    if (
      !debounceRe.test(helpHtml) ||
      !/\b3\s*[–-]\s*5\s*min(?:utes?)?\b/i.test(helpHtml) ||
      !/\b2\s*[–-]\s*4\s*min(?:utes?)?\b/i.test(helpHtml) ||
      !helpHtml.includes("Publish Now") ||
      !helpHtml.includes("Live Inventory")
    ) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${helpPath})`,
        `${helpPath} must document ${debounceMins}-minute batch wait, 3-5 min total Save window, 2-4 min Publish Now window, and Live Inventory immediate path`
      );
      hadFailure = true;
    }

    const staleEditingFourToSix = staleFourToSixRe.exec(editingDoc);
    if (staleEditingFourToSix) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${editingPath})`,
        `stale publish timing claim "${staleEditingFourToSix[0]}" in ${editingPath} contradicts ${debounceMins}-minute debounce in ${publishYmlPath} and 3-5 min / 2-4 min windows in ${cmsLabelsPath}`
      );
      hadFailure = true;
    }
    const staleInstantPrice = /\binstant\s+price\s+update\b/i.exec(editingDoc);
    if (staleInstantPrice) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${editingPath})`,
        `stale "${staleInstantPrice[0]}" claim in ${editingPath} contradicts ${debounceMins}-minute debounce in ${publishYmlPath} and 3-5 min / 2-4 min windows in ${cmsLabelsPath}`
      );
      hadFailure = true;
    }
    const stalePublishNowImmediate =
      /\bPublish\s+Now\b[^.\n]{0,140}\b(?:publish(?:es)?\s+immediately|push\s+live\s+right\s+away)\b/i.exec(
        editingDoc
      );
    if (stalePublishNowImmediate) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${editingPath})`,
        `stale immediate-publish claim "${stalePublishNowImmediate[0]}" in ${editingPath} contradicts 2-4 min Publish Now window in ${cmsLabelsPath}`
      );
      hadFailure = true;
    }
    if (
      !debounceRe.test(editingDoc) ||
      !/\b3\s*[–-]\s*5\s*min(?:utes?)?\b/i.test(editingDoc) ||
      !/\b2\s*[–-]\s*4\s*min(?:utes?)?\b/i.test(editingDoc) ||
      !editingDoc.includes("Publish Now") ||
      !editingDoc.includes("Live Inventory")
    ) {
      fail(
        `CMS & README docs parity (${publishYmlPath}, ${cmsLabelsPath} -> ${editingPath})`,
        `${editingPath} must document ${debounceMins}-minute batch wait, 3-5 min total Save window, 2-4 min Publish Now window, and Live Inventory immediate path`
      );
      hadFailure = true;
    }

    const staleImmediateUiRe =
      /\b(?:push\s+live\s+right\s+away|publish\s+right\s+away|publish\s+them\s+immediately|skip\s+the\s+wait\s+and\s+publish\s+immediately|right\s+now\s+instead\s+of\s+waiting)\b/i;
    const staleConfigImmediate = staleImmediateUiRe.exec(configYml);
    if (staleConfigImmediate) {
      fail(
        `CMS & README docs parity (${cmsLabelsPath} -> ${configPath})`,
        `stale immediate-publish copy "${staleConfigImmediate[0]}" in ${configPath} contradicts 2-4 min Publish Now window in ${cmsLabelsPath}`
      );
      hadFailure = true;
    }
    const staleLabelsImmediate = staleImmediateUiRe.exec(cmsLabelsSrc);
    if (staleLabelsImmediate) {
      fail(
        `CMS & README docs parity (${publishYmlPath} -> ${cmsLabelsPath})`,
        `stale immediate-publish copy "${staleLabelsImmediate[0]}" in ${cmsLabelsPath} contradicts 2-4 min Publish Now window`
      );
      hadFailure = true;
    }
  }

  // --- 2) Journal disabled status (scripts/prepare-publish.js + _redirects + index.html -> README.md, docs/DEVELOPMENT.md) ---
  const journalGateMatch = /\bconst\s+JOURNAL_GATED_ENTRIES\s*=\s*\[([^\]]*)\]/.exec(
    preparePublishSrc
  );
  const gatedEntries = journalGateMatch
    ? [...journalGateMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  const expectedJournalEntries = ["journal", "journal.html", "feed.xml"];
  const missingJournalEntries = expectedJournalEntries.filter((e) => !gatedEntries.includes(e));
  const hasJournalRedirectInFile = /^\/journal(\/|\s)/m.test(redirectsSrc);
  const emptyJournalNavSlot = "<!--YL:nav.journal--><!--/YL:nav.journal-->";
  const hasEmptyIndexNavSlot = indexHtml.includes(emptyJournalNavSlot);

  if (missingJournalEntries.length > 0) {
    fail(
      `CMS & README docs parity (${preparePublishPath} -> ${readmePath}, ${devPath})`,
      `could not verify JOURNAL_GATED_ENTRIES includes ${missingJournalEntries.join(", ")} in ${preparePublishPath}`
    );
    hadFailure = true;
  } else if (hasJournalRedirectInFile) {
    fail(
      `CMS & README docs parity (${redirectsPath} -> ${readmePath}, ${devPath})`,
      `found /journal redirect rule in ${redirectsPath} while Journal is disabled`
    );
    hadFailure = true;
  } else if (!hasEmptyIndexNavSlot) {
    fail(
      `CMS & README docs parity (${indexPath} -> ${devPath})`,
      `could not locate empty Journal nav slot \`${emptyJournalNavSlot}\` in ${indexPath}`
    );
    hadFailure = true;
  } else {
    const readmeJournalLine = readmeDoc
      .split(/\r?\n/)
      .find((line) => /^\s*-\s+\*\*Journal\b/.test(line));
    if (!readmeJournalLine) {
      fail(
        `CMS & README docs parity (${preparePublishPath} -> ${readmePath})`,
        `could not locate Journal dashboard bullet in ${readmePath}`
      );
      hadFailure = true;
    } else if (!/\bdisabled\b/i.test(readmeJournalLine) || !/\b404\b/.test(readmeJournalLine)) {
      fail(
        `CMS & README docs parity (${preparePublishPath} -> ${readmePath})`,
        `Journal bullet in ${readmePath} must state that Journal is currently disabled and returns 404 (source: ${preparePublishPath})`
      );
      hadFailure = true;
    }

    const fileStructureSection = extractMarkdownSection(
      devDoc,
      /^## 2\. File structure\b/m,
      /^## \d+\./m
    );
    if (!fileStructureSection) {
      fail(
        `CMS & README docs parity (${preparePublishPath} -> ${devPath})`,
        `could not locate Section 2 (File structure) in ${devPath}`
      );
      hadFailure = true;
    } else {
      if (fileStructureSection.includes("plus generated products/*.html and journal/*.html")) {
        fail(
          `CMS & README docs parity (${preparePublishPath} -> ${devPath})`,
          `stale unqualified "plus generated products/*.html and journal/*.html" in Section 2 of ${devPath} contradicts JOURNAL_GATED_ENTRIES in ${preparePublishPath}`
        );
        hadFailure = true;
      }
      if (fileStructureSection.includes("Journal index (+ generated journal/*.html post pages)")) {
        fail(
          `CMS & README docs parity (${preparePublishPath} -> ${devPath})`,
          `stale active Journal index entry in Section 2 of ${devPath} contradicts JOURNAL_GATED_ENTRIES in ${preparePublishPath}`
        );
        hadFailure = true;
      }
      const devJournalHtmlLine = fileStructureSection
        .split(/\r?\n/)
        .find((line) => /^\s*journal\.html\b/.test(line));
      const devJournalGlobLine = fileStructureSection
        .split(/\r?\n/)
        .find((line) => /^\s*journal\/\*\.html\b/.test(line));
      if (
        !devJournalHtmlLine ||
        !/\bdisabled\b/i.test(devJournalHtmlLine) ||
        !/\b404\b/.test(devJournalHtmlLine)
      ) {
        fail(
          `CMS & README docs parity (${preparePublishPath} -> ${devPath})`,
          `journal.html entry in Section 2 of ${devPath} must note Journal is currently disabled and returns 404 (source: ${preparePublishPath})`
        );
        hadFailure = true;
      }
      if (
        !devJournalGlobLine ||
        !/\bdisabled\b/i.test(devJournalGlobLine) ||
        !/\b404\b/.test(devJournalGlobLine)
      ) {
        fail(
          `CMS & README docs parity (${preparePublishPath} -> ${devPath})`,
          `journal/*.html entry in Section 2 of ${devPath} must note Journal is currently disabled and returns 404 (source: ${preparePublishPath})`
        );
        hadFailure = true;
      }
    }

    const activeJournalNavToken =
      '<!--YL:nav.journal--><li><a href="journal.html">Journal</a></li><!--/YL:nav.journal-->';
    if (devDoc.includes(activeJournalNavToken)) {
      fail(
        `CMS & README docs parity (${indexPath} -> ${devPath})`,
        `stale active nav link "${activeJournalNavToken}" in ${devPath} contradicts empty slot \`${emptyJournalNavSlot}\` in ${indexPath}`
      );
      hadFailure = true;
    } else if (!devDoc.includes(emptyJournalNavSlot)) {
      fail(
        `CMS & README docs parity (${indexPath} -> ${devPath})`,
        `missing empty Journal nav slot \`${emptyJournalNavSlot}\` in ${devPath} (source: ${indexPath})`
      );
      hadFailure = true;
    }
  }

  // --- 3) Section 20 publish_mode & Sveltia upgrade workflow ---
  // (admin/config.yml + package.json + scripts/sync-sveltia.js -> docs/DEVELOPMENT.md)
  const objectPublishModeRe =
    /^publish_mode:\s*\r?\n\s+type:\s*editorial_workflow\s*\r?\n\s+allow_incomplete_drafts:\s*false\b/m;
  const hasObjectPublishMode = objectPublishModeRe.test(configYml);
  const syncSveltiaScript =
    pkg.scripts && typeof pkg.scripts["sync-sveltia"] === "string"
      ? pkg.scripts["sync-sveltia"]
      : "";
  const sveltiaVersion =
    pkg.devDependencies && typeof pkg.devDependencies["@sveltia/cms"] === "string"
      ? pkg.devDependencies["@sveltia/cms"]
      : "";
  const syncTargets = ["admin/index.html", "admin/config.yml", "_headers"];
  const missingSyncTargets = syncTargets.filter((t) => !syncSveltiaSrc.includes(t));

  if (!hasObjectPublishMode) {
    fail(
      `CMS & README docs parity (${configPath} -> ${devPath})`,
      `could not locate object-form \`publish_mode\` (type: editorial_workflow, allow_incomplete_drafts: false) in ${configPath}`
    );
    hadFailure = true;
  } else if (!syncSveltiaScript.includes("scripts/sync-sveltia.js")) {
    fail(
      `CMS & README docs parity (${pkgPath} -> ${devPath})`,
      `missing \`sync-sveltia\` script invoking scripts/sync-sveltia.js in ${pkgPath}`
    );
    hadFailure = true;
  } else if (!/^\d+\.\d+\.\d+/.test(sveltiaVersion)) {
    fail(
      `CMS & README docs parity (${pkgPath} -> ${devPath})`,
      `missing exact pinned \`@sveltia/cms\` version in ${pkgPath} devDependencies`
    );
    hadFailure = true;
  } else if (missingSyncTargets.length > 0) {
    fail(
      `CMS & README docs parity (${syncSveltiaPath} -> ${devPath})`,
      `could not verify sync target(s) ${missingSyncTargets.join(", ")} in ${syncSveltiaPath}`
    );
    hadFailure = true;
  } else {
    const section20 = extractMarkdownSection(devDoc, /^## 20\. Product editor\b/m, /^## 21\./m);
    if (!section20) {
      fail(
        `CMS & README docs parity (${configPath} -> ${devPath})`,
        `could not locate Section 20 in ${devPath}`
      );
      hadFailure = true;
    } else {
      if (/`publish_mode:\s*editorial_workflow`/.test(section20)) {
        fail(
          `CMS & README docs parity (${configPath} -> ${devPath})`,
          `stale scalar \`publish_mode: editorial_workflow\` in Section 20 of ${devPath} contradicts object-form publish_mode in ${configPath}`
        );
        hadFailure = true;
      }
      if (
        !section20.includes("type: editorial_workflow") ||
        !section20.includes("allow_incomplete_drafts: false")
      ) {
        fail(
          `CMS & README docs parity (${configPath} -> ${devPath})`,
          `Section 20 of ${devPath} must document \`type: editorial_workflow\` and \`allow_incomplete_drafts: false\` (source: ${configPath})`
        );
        hadFailure = true;
      }
      if (/openssl\s+dgst\s+-sha384/i.test(section20)) {
        fail(
          `CMS & README docs parity (${syncSveltiaPath} -> ${devPath})`,
          `stale manual \`openssl dgst -sha384\` instruction in Section 20 of ${devPath}; use \`npm run sync-sveltia\` from ${syncSveltiaPath}`
        );
        hadFailure = true;
      }
      if (/solely\s+for\b[^.\n]*test:cms-schema/i.test(section20)) {
        fail(
          `CMS & README docs parity (${pkgPath} -> ${devPath})`,
          `stale claim that ${pkgPath} pins @sveltia/cms solely for test:cms-schema in Section 20 of ${devPath} (${pkgPath} is the single source of truth via ${syncSveltiaPath})`
        );
        hadFailure = true;
      }
      if (
        !section20.includes("npm run sync-sveltia") ||
        !section20.includes("scripts/sync-sveltia.js") ||
        !/single source of truth/i.test(section20)
      ) {
        fail(
          `CMS & README docs parity (${syncSveltiaPath} -> ${devPath})`,
          `Section 20 of ${devPath} must name ${pkgPath} as the single source of truth and document \`npm run sync-sveltia\` (\`${syncSveltiaPath}\`)`
        );
        hadFailure = true;
      }
      const expectedPinToken = `@sveltia/cms@${sveltiaVersion}`;
      if (!section20.includes(expectedPinToken)) {
        fail(
          `CMS & README docs parity (${pkgPath} -> ${devPath})`,
          `missing pinned version token \`${expectedPinToken}\` in Section 20 of ${devPath} (source: ${pkgPath})`
        );
        hadFailure = true;
      }
    }
  }

  // --- 4) Variant stock inline Save blocker ---
  // (admin/cms-validation-rules.js + admin/cms-labels.js + admin/help.html -> docs/EDITING-GUIDE.md)
  const variantStockErrorRe =
    /makeIssue\s*\(\s*["']variant-stock-all-or-none["']\s*,\s*["']error["']/;
  const hasVariantStockError = variantStockErrorRe.test(validationRulesSrc);
  const hasRegisterValidator =
    /\bregisterValidator\s*\(/.test(cmsLabelsSrc) && /\bvalidateEntry\s*\(/.test(cmsLabelsSrc);
  const stuckHelpMatch = /<section\s+id="stuck">[\s\S]*?<\/section>/i.exec(helpHtml);
  const hasHelpInlineBlocker =
    Boolean(stuckHelpMatch) &&
    /Before it saves/i.test(stuckHelpMatch[0]) &&
    /Some sizes have a stock number and others don't/i.test(stuckHelpMatch[0]);

  if (!hasVariantStockError) {
    fail(
      `CMS & README docs parity (${validationRulesPath} -> ${editingPath})`,
      `could not verify \`variant-stock-all-or-none\` severity "error" in ${validationRulesPath}`
    );
    hadFailure = true;
  } else if (!hasRegisterValidator) {
    fail(
      `CMS & README docs parity (${cmsLabelsPath} -> ${editingPath})`,
      `could not verify \`CMS.registerValidator\` / \`validateEntry\` wiring in ${cmsLabelsPath}`
    );
    hadFailure = true;
  } else if (!hasHelpInlineBlocker) {
    fail(
      `CMS & README docs parity (${helpPath} -> ${editingPath})`,
      `could not verify partial option stock inline Save blocker in ${helpPath} #stuck section`
    );
    hadFailure = true;
  } else {
    const variantStockPara = editingDoc
      .split(/\r?\n/)
      .find((line) => line.includes("**Sizes that run out separately.**"));
    if (!variantStockPara) {
      fail(
        `CMS & README docs parity (${validationRulesPath} -> ${editingPath})`,
        `could not locate "**Sizes that run out separately.**" paragraph in ${editingPath}`
      );
      hadFailure = true;
    } else {
      const staleWarnMatch = /(?:editor\s+warns\s+you|publish\s+checks\s+refuse)/i.exec(
        variantStockPara
      );
      if (staleWarnMatch) {
        fail(
          `CMS & README docs parity (${validationRulesPath} -> ${editingPath})`,
          `stale warning-only wording "${staleWarnMatch[0]}" in ${editingPath} contradicts \`variant-stock-all-or-none\` severity "error" in ${validationRulesPath} and inline validator in ${cmsLabelsPath}`
        );
        hadFailure = true;
      }
      if (!/blocks?\s+\*\*Save\*\*\s+inline/i.test(variantStockPara)) {
        fail(
          `CMS & README docs parity (${validationRulesPath} -> ${editingPath})`,
          `missing inline Save-blocking statement in ${editingPath} "**Sizes that run out separately.**" paragraph (source: ${validationRulesPath}, ${cmsLabelsPath}, ${helpPath})`
        );
        hadFailure = true;
      }
    }
  }

  if (!hadFailure) {
    ok(
      `CMS & README docs parity: publish timing, disabled Journal 404/nav slot, object-form publish_mode + sync-sveltia (@sveltia/cms@${sveltiaVersion}), and inline variant-stock Save blocker match across ${readmePath}, ${devPath}, and ${editingPath}`
    );
  }
}

/**
 * Extracts `backend.base_url` from a YAML config file using indentation only.
 *
 * @param {string} yaml
 * @returns {string|null}
 */
function extractBackendBaseUrl(yaml) {
  const lines = yaml.split(/\r?\n/);
  let inBackend = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!inBackend) {
      if (/^backend\s*:(?:\s*(?:#.*)?)$/.test(raw)) {
        inBackend = true;
      }
      continue;
    }
    if (!/^\s+/.test(raw)) break;
    const match = /^\s+base_url\s*:\s*["']?([^"'\s#]+)["']?/.exec(raw);
    if (match && match[1]) return match[1].trim();
  }
  return null;
}

/**
 * 32) Worker & Stripe docs parity (`workers/routes/stripe-webhook.js` +
 * `admin/config.yml` -> `workers/README.md` + `docs/STRIPE-MIGRATION.md`).
 *
 * Enforces three contracts:
 *   1. `isFulfillable` (`paid` + `no_payment_required`) and `reportRevenue`
 *      (`paid`-only Umami `Order Paid` revenue) in `workers/routes/stripe-webhook.js`
 *      match `workers/README.md` Step 4 and `docs/STRIPE-MIGRATION.md` Section 6.
 *   2. Committed `backend.base_url` in `admin/config.yml` matches `workers/README.md`
 *      Sign-in Worker Step 4 with no stale `YOUR-SUBDOMAIN` placeholder instruction.
 *   3. `docs/STRIPE-MIGRATION.md` exists and links environment variable setup
 *      directly to `workers/README.md#3-set-the-secrets` and `workers/wrangler.toml`
 *      rather than routing through `docs/DEVELOPMENT.md` section 8a.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkWorkerStripeDocsParity(root, reporters) {
  const { ok, fail } = reporters;
  const webhookPath = "workers/routes/stripe-webhook.js";
  const workersReadmePath = "workers/README.md";
  const adminConfigPath = "admin/config.yml";
  const migrationDocPath = "docs/STRIPE-MIGRATION.md";

  const webhookSrc = readRel(root, webhookPath, reporters);
  const workersReadme = readRel(root, workersReadmePath, reporters);
  const adminConfigSrc = readRel(root, adminConfigPath, reporters);
  const migrationDoc = readRel(root, migrationDocPath, reporters);
  if (
    webhookSrc === null ||
    workersReadme === null ||
    adminConfigSrc === null ||
    migrationDoc === null
  ) {
    return;
  }

  let hadFailure = false;
  const webhookCode = stripJsComments(webhookSrc);

  // 1) Non-vacuous extraction of isFulfillable + processStripeEvent gate + reportRevenue
  const isFulfillableHeader = /\bfunction\s+isFulfillable\s*\([^)]*\)\s*\{/.exec(webhookCode);
  const isFulfillableBody = isFulfillableHeader
    ? extractBalancedBlock(
        webhookCode,
        isFulfillableHeader.index + isFulfillableHeader[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    !isFulfillableBody ||
    !/\bpayment_status\s*===\s*["']paid["']/.test(isFulfillableBody) ||
    !/\bpayment_status\s*===\s*["']no_payment_required["']/.test(isFulfillableBody)
  ) {
    fail(
      `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
      `could not extract isFulfillable checking "paid" and "no_payment_required" from ${webhookPath}`
    );
    hadFailure = true;
  }

  const processEventHeader = /\bfunction\s+processStripeEvent\s*\([^)]*\)\s*\{/.exec(webhookCode);
  const processEventBody = processEventHeader
    ? extractBalancedBlock(
        webhookCode,
        processEventHeader.index + processEventHeader[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (!processEventBody || !/\bisFulfillable\s*\(/.test(processEventBody)) {
    fail(
      `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
      `could not verify processStripeEvent gates fulfillment on isFulfillable() in ${webhookPath}`
    );
    hadFailure = true;
  }

  const reportRevenueHeader = /\bfunction\s+reportRevenue\s*\([^)]*\)\s*\{/.exec(webhookCode);
  const reportRevenueBody = reportRevenueHeader
    ? extractBalancedBlock(
        webhookCode,
        reportRevenueHeader.index + reportRevenueHeader[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (!reportRevenueBody || !/\bpayment_status\s*!==\s*["']paid["']/.test(reportRevenueBody)) {
    fail(
      `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
      `could not extract reportRevenue checking payment_status !== "paid" from ${webhookPath}`
    );
    hadFailure = true;
  }

  // Verify workers/README.md Step 4 documents no_payment_required fulfillment & paid-only Umami revenue
  const step4Section = extractMarkdownSection(
    workersReadme,
    /^### 4\. Register the Stripe webhook\b/m,
    /^###?\s+/m
  );
  if (!step4Section) {
    fail(
      `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
      `missing "### 4. Register the Stripe webhook" section in ${workersReadmePath}`
    );
    hadFailure = true;
  } else {
    const completedBulletMatch =
      /^-\s+`checkout\.session\.completed`[\s\S]*?(?=\n-\s+`|\n###|\n##|(?![\s\S]))/m.exec(
        step4Section
      );
    const completedBullet = completedBulletMatch ? completedBulletMatch[0] : "";
    if (!completedBullet) {
      fail(
        `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
        `missing \`checkout.session.completed\` bullet in ${workersReadmePath} Step 4`
      );
      hadFailure = true;
    } else {
      if (!/`no_payment_required`/.test(completedBullet) || !/`paid`/.test(completedBullet)) {
        fail(
          `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
          `${workersReadmePath} Step 4 \`checkout.session.completed\` bullet must document both \`paid\` and \`no_payment_required\` fulfillment (matching isFulfillable in ${webhookPath})`
        );
        hadFailure = true;
      }
      if (/books Umami revenue[^.\n]*only once `payment_status` is `paid`/i.test(completedBullet)) {
        fail(
          `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
          `${workersReadmePath} Step 4 still claims \`checkout.session.completed\` fulfills only once \`payment_status\` is \`paid\`, contradicting isFulfillable in ${webhookPath}`
        );
        hadFailure = true;
      }
      if (
        !/Umami[\s\S]{0,80}`Order Paid`[\s\S]{0,80}\*\*?only\*\*?[\s\S]{0,60}`paid`/i.test(
          completedBullet
        )
      ) {
        fail(
          `Worker & Stripe docs parity (${webhookPath} -> ${workersReadmePath})`,
          `${workersReadmePath} Step 4 \`checkout.session.completed\` bullet must state that Umami \`Order Paid\` revenue books only for \`paid\` sessions (matching reportRevenue in ${webhookPath})`
        );
        hadFailure = true;
      }
    }
  }

  // Verify docs/STRIPE-MIGRATION.md Section 6 aligns with isFulfillable and reportRevenue
  const migrationSection6 = extractMarkdownSection(
    migrationDoc,
    /^### 6\. Fulfillment = Stripe webhook, NOT the redirect\b/m,
    /^##\s+/m
  );
  if (!migrationSection6) {
    fail(
      `Worker & Stripe docs parity (${webhookPath} -> ${migrationDocPath})`,
      `missing "### 6. Fulfillment = Stripe webhook, NOT the redirect" section in ${migrationDocPath}`
    );
    hadFailure = true;
  } else {
    if (!/`no_payment_required`/.test(migrationSection6)) {
      fail(
        `Worker & Stripe docs parity (${webhookPath} -> ${migrationDocPath})`,
        `${migrationDocPath} Section 6 must document \`no_payment_required\` fulfillment alongside \`paid\` orders (matching isFulfillable in ${webhookPath})`
      );
      hadFailure = true;
    }
    if (!/`Order Paid`[\s\S]{0,80}only[\s\S]{0,40}`paid`/i.test(migrationSection6)) {
      fail(
        `Worker & Stripe docs parity (${webhookPath} -> ${migrationDocPath})`,
        `${migrationDocPath} Section 6 must keep \`Order Paid\` revenue scoped only to \`paid\` orders (matching reportRevenue in ${webhookPath})`
      );
      hadFailure = true;
    }
  }

  // 2) Non-vacuous extraction of backend.base_url from admin/config.yml vs workers/README.md CMS Step 4
  const baseUrl = extractBackendBaseUrl(adminConfigSrc);
  if (!baseUrl) {
    fail(
      `Worker & Stripe docs parity (${adminConfigPath} -> ${workersReadmePath})`,
      `could not extract backend.base_url from ${adminConfigPath}`
    );
    hadFailure = true;
  } else {
    const cmsSection = extractMarkdownSection(
      workersReadme,
      /^## Sign-in Worker \(CMS login\)/m,
      /^##\s+/m
    );
    if (!cmsSection) {
      fail(
        `Worker & Stripe docs parity (${adminConfigPath} -> ${workersReadmePath})`,
        `missing "## Sign-in Worker (CMS login)" section in ${workersReadmePath}`
      );
      hadFailure = true;
    } else if (/^https:\/\//i.test(baseUrl) && !/YOUR-SUBDOMAIN/i.test(baseUrl)) {
      if (/YOUR-SUBDOMAIN/i.test(cmsSection)) {
        fail(
          `Worker & Stripe docs parity (${adminConfigPath} -> ${workersReadmePath})`,
          `stale \`YOUR-SUBDOMAIN\` placeholder instruction in ${workersReadmePath} contradicts live backend.base_url (${baseUrl}) committed in ${adminConfigPath}`
        );
        hadFailure = true;
      }
      if (!cmsSection.includes(baseUrl)) {
        fail(
          `Worker & Stripe docs parity (${adminConfigPath} -> ${workersReadmePath})`,
          `${workersReadmePath} Sign-in Worker section must reference the committed backend.base_url (${baseUrl}) from ${adminConfigPath}`
        );
        hadFailure = true;
      }
    }
  }

  // 3) Direct environment variable link in docs/STRIPE-MIGRATION.md (no circular DEVELOPMENT.md 8a hop)
  if (
    /DEVELOPMENT\.md[^\n]{0,160}(?:section\s+8a|environment\s+variable)/i.test(migrationDoc) ||
    /section\s+8a[^\n]{0,160}DEVELOPMENT\.md/i.test(migrationDoc)
  ) {
    fail(
      `Worker & Stripe docs parity (${workersReadmePath} -> ${migrationDocPath})`,
      `${migrationDocPath} must not route environment variable readers through docs/DEVELOPMENT.md section 8a; link directly to ${workersReadmePath}#3-set-the-secrets`
    );
    hadFailure = true;
  }
  if (!migrationDoc.includes("../workers/README.md#3-set-the-secrets")) {
    fail(
      `Worker & Stripe docs parity (${workersReadmePath} -> ${migrationDocPath})`,
      `${migrationDocPath} must link environment variable setup directly to ../workers/README.md#3-set-the-secrets`
    );
    hadFailure = true;
  }
  if (!migrationDoc.includes("workers/wrangler.toml")) {
    fail(
      `Worker & Stripe docs parity (workers/wrangler.toml -> ${migrationDocPath})`,
      `${migrationDocPath} must reference workers/wrangler.toml for [vars] environment variables`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Worker & Stripe docs parity: isFulfillable/reportRevenue (${webhookPath}), backend.base_url (${baseUrl} in ${adminConfigPath}), and direct env-var links match across ${workersReadmePath} and ${migrationDocPath}`
    );
  }
}

/**
 * 34. Frontend module ownership, Spanish search aliases, and browser test stack
 *     parity across `PROJECT.md`, `AGENTS.md`, `docs/DEVELOPMENT.md`,
 *     `TEST_INFRA.md`, and `workers/README.md`.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkFrontendModuleAndTestStackParity(root, { ok, fail }) {
  const cartDrawerPath = "assets/js/cart-drawer.js";
  const cartPath = "assets/js/cart.js";
  const quizPath = "assets/js/apothecary-quiz.js";
  const shopToolsPath = "assets/js/shop-tools.js";
  const shopFiltersPath = "assets/js/shop-filters.js";
  const shopSearchEnginePath = "assets/js/shop-search-engine.js";
  const eventsMarketAlertsPath = "assets/js/events-market-alerts.js";
  const eventsEnginePath = "assets/js/events-engine.js";
  const globalSearchPath = "assets/js/global-search.js";
  const globalSearchTestPath = "scripts/global-search.test.js";
  const pkgPath = "package.json";
  const projectDocPath = "PROJECT.md";
  const agentsDocPath = "AGENTS.md";
  const devDocPath = "docs/DEVELOPMENT.md";
  const testInfraDocPath = "TEST_INFRA.md";
  const workersDocPath = "workers/README.md";

  const cartDrawerSrc = readRel(root, cartDrawerPath, { fail });
  const cartSrc = readRel(root, cartPath, { fail });
  const quizSrc = readRel(root, quizPath, { fail });
  const shopToolsSrc = readRel(root, shopToolsPath, { fail });
  const shopFiltersSrc = readRel(root, shopFiltersPath, { fail });
  const shopSearchEngineSrc = readRel(root, shopSearchEnginePath, { fail });
  const eventsMarketAlertsSrc = readRel(root, eventsMarketAlertsPath, { fail });
  const eventsEngineSrc = readRel(root, eventsEnginePath, { fail });
  const globalSearchSrc = readRel(root, globalSearchPath, { fail });
  const globalSearchTestSrc = readRel(root, globalSearchTestPath, { fail });
  const pkgRaw = readRel(root, pkgPath, { fail });
  const projectDoc = readRel(root, projectDocPath, { fail });
  const agentsDoc = readRel(root, agentsDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  const testInfraDoc = readRel(root, testInfraDocPath, { fail });
  const workersDoc = readRel(root, workersDocPath, { fail });

  if (
    !cartDrawerSrc ||
    !cartSrc ||
    !quizSrc ||
    !shopToolsSrc ||
    !shopFiltersSrc ||
    !shopSearchEngineSrc ||
    !eventsMarketAlertsSrc ||
    !eventsEngineSrc ||
    !globalSearchSrc ||
    !globalSearchTestSrc ||
    !pkgRaw ||
    !projectDoc ||
    !agentsDoc ||
    !devDoc ||
    !testInfraDoc ||
    !workersDoc
  ) {
    return;
  }

  let extractionFailed = false;

  // 1) Non-vacuous source contract: cart-drawer.js owns seasonalNotice & lazy-loaded drawer DOM
  if (
    !cartDrawerSrc.includes("seasonalNotice") ||
    !cartDrawerSrc.includes("#yl-cart-seasonal-notice")
  ) {
    fail(
      `Frontend module and test stack parity (${cartDrawerPath})`,
      `could not extract seasonalNotice drawer contract (#yl-cart-seasonal-notice / seasonalNotice) from ${cartDrawerPath}`
    );
    extractionFailed = true;
  }
  if (!cartSrc.includes("cart-drawer") || cartSrc.includes("seasonalNotice")) {
    fail(
      `Frontend module and test stack parity (${cartPath})`,
      `${cartPath} must lazy-load cart-drawer without owning seasonalNotice directly`
    );
    extractionFailed = true;
  }

  // 2) Non-vacuous source contract: apothecary-quiz.js owns quiz, shop-tools.js owns custom box builder
  if (!/\b(?:var|function)\s+apothecaryQuiz\b/.test(quizSrc)) {
    fail(
      `Frontend module and test stack parity (${quizPath})`,
      `could not extract apothecaryQuiz controller from ${quizPath}`
    );
    extractionFailed = true;
  }
  if (
    !/\b(?:var|function)\s+initCustomBox\b/.test(shopToolsSrc) ||
    /\b(?:var|function)\s+apothecaryQuiz\b/.test(shopToolsSrc)
  ) {
    fail(
      `Frontend module and test stack parity (${shopToolsPath})`,
      `${shopToolsPath} must define initCustomBox and not apothecaryQuiz`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous source contract: shop-filters.js owns buildFilters(), shop-search-engine.js owns SYNONYM_GROUPS, CATEGORY_TERMS, SPANISH_SEARCH_ALIASES
  const shopFiltersCode = stripJsComments(shopFiltersSrc);
  if (!shopFiltersCode.includes("function buildFilters(")) {
    fail(
      `Frontend module and test stack parity (${shopFiltersPath})`,
      `could not extract function buildFilters( from ${shopFiltersPath}`
    );
    extractionFailed = true;
  }
  if (
    /\bSYNONYM_GROUPS\b/.test(shopFiltersCode) ||
    /\bSPANISH_SEARCH_ALIASES\b/.test(shopFiltersCode)
  ) {
    fail(
      `Frontend module and test stack parity (${shopFiltersPath})`,
      `unexpected SYNONYM_GROUPS or SPANISH_SEARCH_ALIASES in ${shopFiltersPath} (expected in ${shopSearchEnginePath})`
    );
    extractionFailed = true;
  }
  const shopSearchEngineCode = stripJsComments(shopSearchEngineSrc);
  const requiredSearchEngineSymbols = [
    "SYNONYM_GROUPS",
    "CATEGORY_TERMS",
    "SPANISH_SEARCH_ALIASES"
  ];
  const missingSearchEngineSymbols = requiredSearchEngineSymbols.filter(
    (sym) => !shopSearchEngineCode.includes(sym)
  );
  if (missingSearchEngineSymbols.length > 0) {
    fail(
      `Frontend module and test stack parity (${shopSearchEnginePath})`,
      `could not extract ${missingSearchEngineSymbols.join(", ")} from ${shopSearchEnginePath}`
    );
    extractionFailed = true;
  }

  // 3b) Non-vacuous source contract: events-market-alerts.js owns MARKET_ALERT_CONSENT & /api/market-alerts
  const eventsMarketAlertsCode = stripJsComments(eventsMarketAlertsSrc);
  const eventsEngineCode = stripJsComments(eventsEngineSrc);
  if (
    !/\bMARKET_ALERT_CONSENT\b/.test(eventsMarketAlertsCode) ||
    !eventsMarketAlertsCode.includes("/api/market-alerts")
  ) {
    fail(
      `Frontend module and test stack parity (${eventsMarketAlertsPath})`,
      `could not extract MARKET_ALERT_CONSENT and /api/market-alerts from ${eventsMarketAlertsPath}`
    );
    extractionFailed = true;
  }
  if (
    /\bMARKET_ALERT_CONSENT\b/.test(eventsEngineCode) ||
    eventsEngineCode.includes("/api/market-alerts")
  ) {
    fail(
      `Frontend module and test stack parity (${eventsEnginePath})`,
      `unexpected MARKET_ALERT_CONSENT or /api/market-alerts in ${eventsEnginePath} (expected in ${eventsMarketAlertsPath})`
    );
    extractionFailed = true;
  }
  if (
    !/path\.join\([^)]*["']shop-search-engine\.js["']\s*\)|assets\/js\/shop-search-engine\.js/.test(
      globalSearchTestSrc
    )
  ) {
    fail(
      `Frontend module and test stack parity (${globalSearchTestPath})`,
      `could not extract shop-search-engine.js source read in ${globalSearchTestPath}`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous source contract: SPANISH_SEARCH_ALIASES in global-search.js maps dormir & pomada
  const aliasDeclIdx = globalSearchSrc.indexOf("SPANISH_SEARCH_ALIASES");
  const aliasOpenIdx = aliasDeclIdx >= 0 ? globalSearchSrc.indexOf("{", aliasDeclIdx) : -1;
  const aliasBlock =
    aliasOpenIdx >= 0 ? extractBalancedBlock(globalSearchSrc, aliasOpenIdx, "{", "}") : null;
  if (
    !aliasBlock ||
    !/\bdormir\s*:\s*["']sleep["']/.test(aliasBlock) ||
    !/\bpomada\s*:\s*["']salve balm["']/.test(aliasBlock)
  ) {
    fail(
      `Frontend module and test stack parity (${globalSearchPath})`,
      `could not extract SPANISH_SEARCH_ALIASES mappings for dormir and pomada from ${globalSearchPath}`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous source contract: package.json devDependencies has puppeteer-core & playwright, not bare puppeteer
  let pkg;
  try {
    pkg = JSON.parse(pkgRaw);
  } catch (err) {
    fail(
      `Frontend module and test stack parity (${pkgPath})`,
      `invalid JSON in ${pkgPath}: ${err.message}`
    );
    return;
  }
  const devDeps = (pkg && pkg.devDependencies) || {};
  if (
    !Object.hasOwn(devDeps, "puppeteer-core") ||
    !Object.hasOwn(devDeps, "playwright") ||
    Object.hasOwn(devDeps, "puppeteer")
  ) {
    fail(
      `Frontend module and test stack parity (${pkgPath})`,
      `expected puppeteer-core and playwright (without bare puppeteer) in devDependencies of ${pkgPath}`
    );
    extractionFailed = true;
  }

  // 6) Non-vacuous source contract: scripts/*.browser.test.js Playwright suites & multi-engine suites
  const scriptsDir = path.join(root, "scripts");
  const browserSuites = fs.existsSync(scriptsDir)
    ? fs
        .readdirSync(scriptsDir)
        .filter((name) => name.endsWith(".browser.test.js"))
        .sort()
    : [];
  const playwrightImportRe = /\brequire\s*\(\s*["']playwright["']\s*\)/;
  const playwrightSuites = [];
  const multiEngineSuites = [];
  for (const name of browserSuites) {
    const suiteSrc = fs.readFileSync(path.join(scriptsDir, name), "utf8");
    if (playwrightImportRe.test(suiteSrc)) {
      playwrightSuites.push(name);
      if (/\bfirefox\b/.test(suiteSrc) && /\bwebkit\b/.test(suiteSrc)) {
        multiEngineSuites.push(name);
      }
    }
  }
  if (playwrightSuites.length === 0 || multiEngineSuites.length === 0) {
    fail(
      "Frontend module and test stack parity (scripts/*.browser.test.js)",
      `could not extract Playwright (*.browser.test.js: ${playwrightSuites.length}) and multi-engine Firefox/WebKit (${multiEngineSuites.length}) suites under scripts/`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // --- Doc 1: PROJECT.md ---
  const projectStalePatterns = [
    {
      re: /rendered\s+in\s+cart\s+drawer\s*\(`?assets\/js\/cart\.js`?\)|`?assets\/js\/cart\.js`?:\s*Cart\s+drawer\s+controller/i,
      source: `${cartDrawerPath}, ${cartPath}`,
      detail: "stale cart.js cart-drawer/seasonalNotice claim"
    },
    {
      re: /dynamically\s+rendered\s+by\s+`?assets\/js\/shop-tools\.js`?|custom\s+box\s+builder\s+and\s+apothecary\s+quiz\s+engine/i,
      source: `${quizPath}, ${shopToolsPath}`,
      detail: "stale shop-tools.js Apothecary Quiz ownership claim"
    },
    {
      re: /The\s+index\s+is\s+English-only|"dormir"\s+and\s+"pomada"\s+both\s+return\s+0\s+rows/i,
      source: `${globalSearchPath}, ${shopSearchEnginePath}`,
      detail: "stale English-only search claim contradicting SPANISH_SEARCH_ALIASES"
    },
    {
      re: /SPANISH_SEARCH_ALIASES[\s\S]{0,120}shop-filters\.js/i,
      source: `${globalSearchPath}, ${shopSearchEnginePath}`,
      detail: "stale shop-filters.js attribution for SPANISH_SEARCH_ALIASES"
    }
  ];
  for (const { re, source, detail } of projectStalePatterns) {
    const m = re.exec(projectDoc);
    if (m) {
      fail(
        `Frontend module and test stack parity (${source} -> ${projectDocPath})`,
        `${detail} ("${m[0]}") in ${projectDocPath} contradicts live source in ${source}`
      );
      hadFailure = true;
    }
  }
  const projectRequiredTokens = [
    { token: "assets/js/cart-drawer.js", source: cartDrawerPath },
    { token: "assets/js/apothecary-quiz.js", source: quizPath },
    { token: "assets/js/shop-tools.js", source: shopToolsPath },
    { token: "SPANISH_SEARCH_ALIASES", source: `${globalSearchPath}, ${shopSearchEnginePath}` },
    { token: "assets/js/global-search.js", source: globalSearchPath },
    { token: "assets/js/shop-search-engine.js", source: shopSearchEnginePath },
    { token: "dormir", source: globalSearchPath },
    { token: "pomada", source: globalSearchPath }
  ];
  for (const { token, source } of projectRequiredTokens) {
    if (!projectDoc.includes(token)) {
      fail(
        `Frontend module and test stack parity (${source} -> ${projectDocPath})`,
        `missing required token "${token}" in ${projectDocPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 2: AGENTS.md ---
  const agentsStalePatterns = [
    {
      re: /`?assets\/js\/shop-tools\.js`?\s*\(\s*the\s+quiz\s+and\s+the\s+box\s+builder/i,
      source: `${quizPath}, ${shopToolsPath}`,
      detail: "stale shop-tools.js quiz+box-builder claim"
    },
    {
      re: /Every\s+other\s+browser\s+suite\s+here\s+drives\s+Puppeteer/i,
      source: "scripts/*.browser.test.js",
      detail: "stale Puppeteer-only browser suite claim"
    },
    {
      re: /shop-filters\.js`?\s*\([^)\n]*query-time\s+search\s+synonyms/i,
      source: shopSearchEnginePath,
      detail: "stale shop-filters.js query-time search synonyms attribution"
    }
  ];
  for (const { re, source, detail } of agentsStalePatterns) {
    const m = re.exec(agentsDoc);
    if (m) {
      fail(
        `Frontend module and test stack parity (${source} -> ${agentsDocPath})`,
        `${detail} ("${m[0]}") in ${agentsDocPath} contradicts live source in ${source}`
      );
      hadFailure = true;
    }
  }
  const agentsRequiredTokens = [
    { token: "assets/js/shop-tools.js", source: shopToolsPath },
    { token: "assets/js/apothecary-quiz.js", source: quizPath },
    { token: "assets/js/cart-drawer.js", source: cartDrawerPath },
    { token: "assets/js/shop-filters.js", source: shopFiltersPath },
    { token: "assets/js/shop-search-engine.js", source: shopSearchEnginePath },
    { token: "SYNONYM_GROUPS", source: shopSearchEnginePath },
    { token: "puppeteer-core", source: pkgPath }
  ];
  for (const { token, source } of agentsRequiredTokens) {
    if (!agentsDoc.includes(token)) {
      fail(
        `Frontend module and test stack parity (${source} -> ${agentsDocPath})`,
        `missing required token "${token}" in ${agentsDocPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }
  const crossBrowserSection = extractMarkdownSection(
    agentsDoc,
    /^### Cross-Browser Gate\b/m,
    /^### Accessibility Gate\b/m
  );
  const requiredCrossBrowserTokens = ["*.browser.test.js", "playwright", "Firefox", "WebKit"];
  for (const token of requiredCrossBrowserTokens) {
    if (!crossBrowserSection || !crossBrowserSection.toLowerCase().includes(token.toLowerCase())) {
      fail(
        `Frontend module and test stack parity (scripts/*.browser.test.js -> ${agentsDocPath})`,
        `missing required token "${token}" in Cross-Browser Gate section of ${agentsDocPath} (live suites: ${playwrightSuites.length} Playwright, ${multiEngineSuites.length} multi-engine)`
      );
      hadFailure = true;
    }
  }

  // --- Doc 3: docs/DEVELOPMENT.md ---
  const devStalePatterns = [
    {
      re: /`?buildFilters\(\)`?\s+in\s+`?(?:assets\/js\/)?main\.js`?/i,
      source: shopFiltersPath,
      detail: "stale buildFilters() in main.js attribution"
    },
    {
      re: /js\/main\.js[\s\S]{0,160}filters\/sort/i,
      source: shopFiltersPath,
      detail: "stale filters/sort attribution under js/main.js"
    },
    {
      re: /js\/cart\.js[^\n]*cart\s+engine\s*\+\s*drawer/i,
      source: `${cartDrawerPath}, ${cartPath}`,
      detail: "stale cart engine + drawer attribution on js/cart.js"
    }
  ];
  for (const { re, source, detail } of devStalePatterns) {
    const m = re.exec(devDoc);
    if (m) {
      fail(
        `Frontend module and test stack parity (${source} -> ${devDocPath})`,
        `${detail} ("${m[0].replace(/\s+/g, " ").trim()}") in ${devDocPath} contradicts live source in ${source}`
      );
      hadFailure = true;
    }
  }
  for (const line of devDoc.split(/\r?\n/)) {
    if (
      /(?:devDependencies|`playwright`|`eslint`)/i.test(line) &&
      /`puppeteer`(?!-core)/.test(line)
    ) {
      fail(
        `Frontend module and test stack parity (${pkgPath} -> ${devDocPath})`,
        `stale bare \`puppeteer\` token in ${devDocPath} devDependencies listing contradicts \`puppeteer-core\` in ${pkgPath}`
      );
      hadFailure = true;
      break;
    }
  }
  const devRequiredTokens = [
    { token: "shop-filters.js", source: shopFiltersPath },
    { token: "buildFilters()", source: shopFiltersPath },
    { token: "cart-drawer.js", source: cartDrawerPath },
    { token: "puppeteer-core", source: pkgPath }
  ];
  for (const { token, source } of devRequiredTokens) {
    if (!devDoc.includes(token)) {
      fail(
        `Frontend module and test stack parity (${source} -> ${devDocPath})`,
        `missing required token "${token}" in ${devDocPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 4: TEST_INFRA.md ---
  const staleTestInfraRe =
    /`?(?:assets\/js\/)?main\.js`?'?s?\s+(?:own\s+)?`?SYNONYM_GROUPS`?\/`?CATEGORY_TERMS`?/i;
  const staleTestInfraMatch = staleTestInfraRe.exec(testInfraDoc);
  if (staleTestInfraMatch) {
    fail(
      `Frontend module and test stack parity (${shopSearchEnginePath}, ${globalSearchTestPath} -> ${testInfraDocPath})`,
      `stale claim "${staleTestInfraMatch[0]}" in ${testInfraDocPath} contradicts SYNONYM_GROUPS/CATEGORY_TERMS parsed from ${shopSearchEnginePath} in ${globalSearchTestPath}`
    );
    hadFailure = true;
  }
  const testInfraRequiredTokens = [
    {
      token: "assets/js/shop-search-engine.js",
      source: `${shopSearchEnginePath}, ${globalSearchTestPath}`
    },
    { token: "SYNONYM_GROUPS", source: shopSearchEnginePath },
    { token: "CATEGORY_TERMS", source: shopSearchEnginePath }
  ];
  for (const { token, source } of testInfraRequiredTokens) {
    if (!testInfraDoc.includes(token)) {
      fail(
        `Frontend module and test stack parity (${source} -> ${testInfraDocPath})`,
        `missing required token "${token}" in ${testInfraDocPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 5: workers/README.md (events-market-alerts.js / MARKET_ALERT_CONSENT) ---
  const workersMarketAlertStaleRe =
    /fetch\s+upgrade\s+in\s+`?assets\/js\/events-engine\.js`?|assets\/js\/events-engine\.js`?'?s?\s+`?MARKET_ALERT_CONSENT`?/i;
  const staleWorkersMarketMatch = workersMarketAlertStaleRe.exec(workersDoc);
  if (staleWorkersMarketMatch) {
    fail(
      `Frontend module and test stack parity (${eventsMarketAlertsPath} -> ${workersDocPath})`,
      `stale events-engine.js market-alerts attribution ("${staleWorkersMarketMatch[0]}") in ${workersDocPath} contradicts ${eventsMarketAlertsPath}`
    );
    hadFailure = true;
  }
  for (const token of [eventsMarketAlertsPath, "MARKET_ALERT_CONSENT"]) {
    if (!workersDoc.includes(token)) {
      fail(
        `Frontend module and test stack parity (${eventsMarketAlertsPath} -> ${workersDocPath})`,
        `missing required token "${token}" in ${workersDocPath} (live contract in ${eventsMarketAlertsPath})`
      );
      hadFailure = true;
    }
  }

  if (!hadFailure) {
    ok(
      `Frontend module and test stack parity: ${projectDocPath}, ${agentsDocPath}, ${devDocPath}, ${testInfraDocPath}, and ${workersDocPath} match split frontend modules (${cartDrawerPath}, ${quizPath}, ${shopToolsPath}, ${shopFiltersPath}, ${shopSearchEnginePath}, ${eventsMarketAlertsPath}), SPANISH_SEARCH_ALIASES in ${globalSearchPath}, ${playwrightSuites.length} Playwright (${multiEngineSuites.length} multi-engine) browser suites, and puppeteer-core in ${pkgPath}`
    );
  }
}

/**
 * 35. Checkout module attribution parity across `workers/README.md`,
 *     `docs/STATE-LAYER.md`, and `docs/DEVELOPMENT.md`:
 *     - Non-vacuous source verification of extracted checkout helpers in
 *       `workers/checkout-internals.js` (`isTaxEnabled`, `STRIPE_TAX_ENABLED`,
 *       `tax-probe`, `routeOf`, `resolveFreeShippingThresholdCents`,
 *       `DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`, `applySales`,
 *       `resolveBundlePriceDollars`) and `pickupLabelFor` in
 *       `workers/routes/stripe-webhook.js`.
 *     - Rejects stale `~211 KiB` size claims in `workers/README.md`.
 *     - Ensures none of the three guides attributes those helpers to
 *       `workers/checkout.js` or omits their real owning module.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkCheckoutModuleAttributionParity(root, { ok, fail }) {
  const internalsPath = "workers/checkout-internals.js";
  const webhookPath = "workers/routes/stripe-webhook.js";
  const checkoutPath = "workers/checkout.js";
  const workersReadmePath = "workers/README.md";
  const stateLayerDocPath = "docs/STATE-LAYER.md";
  const devDocPath = "docs/DEVELOPMENT.md";

  const internalsSrc = readRel(root, internalsPath, { fail });
  const webhookSrc = readRel(root, webhookPath, { fail });
  const workersReadme = readRel(root, workersReadmePath, { fail });
  const stateLayerDoc = readRel(root, stateLayerDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  if (
    internalsSrc === null ||
    webhookSrc === null ||
    workersReadme === null ||
    stateLayerDoc === null ||
    devDoc === null
  ) {
    return;
  }

  const internalsCode = stripJsComments(internalsSrc);
  const webhookCode = stripJsComments(webhookSrc);

  // 1) Non-vacuous source verification before comparing against documentation
  const sourceContracts = [
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "isTaxEnabled",
      pattern: /\bexport\s+async\s+function\s+isTaxEnabled\s*\(/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "STRIPE_TAX_ENABLED",
      pattern: /\benv\.STRIPE_TAX_ENABLED\b/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "tax-probe",
      pattern: /\balertOwner\s*\([\s\S]{0,160}?\bkey\s*:\s*["']tax-probe["']/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "routeOf",
      pattern: /\bexport\s+function\s+routeOf\s*\(/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "resolveFreeShippingThresholdCents",
      pattern: /\bexport\s+function\s+resolveFreeShippingThresholdCents\s*\(/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS",
      pattern: /\bconst\s+DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS\s*=/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "applySales",
      pattern: /\bfunction\s+applySales\s*\(/
    },
    {
      source: internalsPath,
      code: internalsCode,
      symbol: "resolveBundlePriceDollars",
      pattern: /\bexport\s+function\s+resolveBundlePriceDollars\s*\(/
    },
    {
      source: webhookPath,
      code: webhookCode,
      symbol: "pickupLabelFor",
      pattern: /\bexport\s+function\s+pickupLabelFor\s*\(/
    }
  ];

  const missingSourceSymbols = sourceContracts.filter(({ code, pattern }) => !pattern.test(code));
  if (missingSourceSymbols.length > 0) {
    for (const { source, symbol } of missingSourceSymbols) {
      fail(
        `Checkout module attribution parity (${source})`,
        `could not verify symbol "${symbol}" in ${source} (refusing vacuous pass)`
      );
    }
    return;
  }

  let hadFailure = false;

  // 2) workers/README.md: stale ~211 KiB size claim
  if (/~?\s*211\s*KiB\b/i.test(workersReadme)) {
    fail(
      `Checkout module attribution parity (${checkoutPath} -> ${workersReadmePath})`,
      `stale "~211 KiB" file-size claim for ${checkoutPath} in ${workersReadmePath}`
    );
    hadFailure = true;
  }

  // 3) workers/README.md: STRIPE_TAX_ENABLED env-var row
  const stripeTaxRowMatch = /^\|\s*`STRIPE_TAX_ENABLED`\s*\|.*$/m.exec(workersReadme);
  if (!stripeTaxRowMatch) {
    fail(
      `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
      `missing STRIPE_TAX_ENABLED table row in ${workersReadmePath} (defined in ${internalsPath})`
    );
    hadFailure = true;
  } else {
    const row = stripeTaxRowMatch[0];
    if (/\bcheckout\.js\b/.test(row)) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
        `STRIPE_TAX_ENABLED row in ${workersReadmePath} attributes symbol to ${checkoutPath} instead of ${internalsPath}`
      );
      hadFailure = true;
    }
    if (!row.includes(internalsPath)) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
        `STRIPE_TAX_ENABLED row in ${workersReadmePath} must reference owning module ${internalsPath}`
      );
      hadFailure = true;
    }
  }

  // 4) workers/README.md: tax-probe owner alert row in Section 2f
  const taxProbeRowMatch = /^\|[^\n]*\|\s*`tax-probe`\s*\|.*$/m.exec(workersReadme);
  if (!taxProbeRowMatch) {
    fail(
      `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
      `missing tax-probe owner alert row in ${workersReadmePath} (emitted by isTaxEnabled in ${internalsPath})`
    );
    hadFailure = true;
  } else {
    const row = taxProbeRowMatch[0];
    if (/\bcheckout\.js\b/.test(row)) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
        `tax-probe / isTaxEnabled row in ${workersReadmePath} attributes alert to ${checkoutPath} instead of ${internalsPath}`
      );
      hadFailure = true;
    }
    if (!row.includes("checkout-internals.js") || !row.includes("isTaxEnabled")) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${workersReadmePath})`,
        `tax-probe owner alert row in ${workersReadmePath} must cite checkout-internals.js and isTaxEnabled (${internalsPath})`
      );
      hadFailure = true;
    }
  }

  // 5) docs/STATE-LAYER.md: routeOf() attribution
  if (!/\brouteOf\(\)/.test(stateLayerDoc)) {
    fail(
      `Checkout module attribution parity (${internalsPath} -> ${stateLayerDocPath})`,
      `missing routeOf() documentation in ${stateLayerDocPath} (defined in ${internalsPath})`
    );
    hadFailure = true;
  } else {
    if (
      /`routeOf\(\)`[\s\S]{0,60}`workers\/checkout\.js`/.test(stateLayerDoc) ||
      /`workers\/checkout\.js`[\s\S]{0,60}`routeOf\(\)`/.test(stateLayerDoc)
    ) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${stateLayerDocPath})`,
        `routeOf() in ${stateLayerDocPath} is misattributed to ${checkoutPath} instead of ${internalsPath}`
      );
      hadFailure = true;
    }
    if (
      !/`routeOf\(\)`[\s\S]{0,60}`workers\/checkout-internals\.js`/.test(stateLayerDoc) &&
      !/`workers\/checkout-internals\.js`[\s\S]{0,60}`routeOf\(\)`/.test(stateLayerDoc)
    ) {
      fail(
        `Checkout module attribution parity (${internalsPath} -> ${stateLayerDocPath})`,
        `routeOf() in ${stateLayerDocPath} must reference owning module ${internalsPath}`
      );
      hadFailure = true;
    }
  }

  // 6) docs/DEVELOPMENT.md: extracted helper attributions
  const devAttributions = [
    {
      symbol: "resolveFreeShippingThresholdCents",
      symbolPattern: /`resolveFreeShippingThresholdCents(?:\([^)]*\))?`/,
      stalePattern:
        /`resolveFreeShippingThresholdCents(?:\([^)]*\))?`[\s\S]{0,40}`workers\/checkout\.js`|`workers\/checkout\.js`[\s\S]{0,40}`resolveFreeShippingThresholdCents(?:\([^)]*\))?`/,
      validPattern:
        /`resolveFreeShippingThresholdCents(?:\([^)]*\))?`[\s\S]{0,40}`workers\/checkout-internals\.js`|`workers\/checkout-internals\.js`[\s\S]{0,40}`resolveFreeShippingThresholdCents(?:\([^)]*\))?`/,
      owner: internalsPath
    },
    {
      symbol: "pickupLabelFor",
      symbolPattern: /`pickupLabelFor\(\)`/,
      stalePattern:
        /`pickupLabelFor\(\)`[\s\S]{0,40}`workers\/checkout\.js`|`workers\/checkout\.js`[\s\S]{0,40}`pickupLabelFor\(\)`/,
      validPattern:
        /`pickupLabelFor\(\)`[\s\S]{0,40}`workers\/routes\/stripe-webhook\.js`|`workers\/routes\/stripe-webhook\.js`[\s\S]{0,40}`pickupLabelFor\(\)`/,
      owner: webhookPath
    },
    {
      symbol: "applySales",
      symbolPattern: /`applySales\(\)`/,
      stalePattern:
        /`applySales\(\)`[\s\S]{0,40}`workers\/checkout\.js`|`workers\/checkout\.js`[\s\S]{0,40}`applySales\(\)`/,
      validPattern:
        /`applySales\(\)`[\s\S]{0,40}`workers\/checkout-internals\.js`|`workers\/checkout-internals\.js`[\s\S]{0,40}`applySales\(\)`/,
      owner: internalsPath
    },
    {
      symbol: "resolveBundlePriceDollars",
      symbolPattern: /`resolveBundlePriceDollars\(\)`/,
      stalePattern:
        /`resolveBundlePriceDollars\(\)`[\s\S]{0,40}`workers\/checkout\.js`|`workers\/checkout\.js`[\s\S]{0,40}`resolveBundlePriceDollars\(\)`/,
      validPattern:
        /`resolveBundlePriceDollars\(\)`[\s\S]{0,40}`workers\/checkout-internals\.js`|`workers\/checkout-internals\.js`[\s\S]{0,40}`resolveBundlePriceDollars\(\)`/,
      owner: internalsPath
    }
  ];

  for (const { symbol, symbolPattern, stalePattern, validPattern, owner } of devAttributions) {
    if (!symbolPattern.test(devDoc)) {
      fail(
        `Checkout module attribution parity (${owner} -> ${devDocPath})`,
        `missing "${symbol}" documentation in ${devDocPath} (defined in ${owner})`
      );
      hadFailure = true;
      continue;
    }
    if (stalePattern.test(devDoc)) {
      fail(
        `Checkout module attribution parity (${owner} -> ${devDocPath})`,
        `"${symbol}" in ${devDocPath} is misattributed to ${checkoutPath} instead of ${owner}`
      );
      hadFailure = true;
    }
    if (!validPattern.test(devDoc)) {
      fail(
        `Checkout module attribution parity (${owner} -> ${devDocPath})`,
        `"${symbol}" in ${devDocPath} must reference owning module ${owner}`
      );
      hadFailure = true;
    }
  }

  // Verify DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS stays documented alongside
  // resolveFreeShippingThresholdCents in docs/DEVELOPMENT.md without attributing it to workers/checkout.js
  if (!/`DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`/.test(devDoc)) {
    fail(
      `Checkout module attribution parity (${internalsPath} -> ${devDocPath})`,
      `missing "DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS" documentation in ${devDocPath} (defined in ${internalsPath})`
    );
    hadFailure = true;
  } else if (
    /`DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`[\s\S]{0,40}`workers\/checkout\.js`|`workers\/checkout\.js`[\s\S]{0,40}`DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS`/.test(
      devDoc
    )
  ) {
    fail(
      `Checkout module attribution parity (${internalsPath} -> ${devDocPath})`,
      `"DEFAULT_FREE_SHIPPING_THRESHOLD_CENTS" in ${devDocPath} is misattributed to ${checkoutPath} instead of ${internalsPath}`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Checkout module attribution parity: ${workersReadmePath}, ${stateLayerDocPath}, and ${devDocPath} attribute all 9 tracked checkout symbols to ${internalsPath} and ${webhookPath} without stale ~211 KiB claims`
    );
  }
}

/**
 * 36. Lazy-module frontend docs parity
 *
 * Verifies five live lazy-loaded CSS/JS contracts against four storefront
 * guides (`docs/DEVELOPMENT.md`, `docs/STRIPE-MIGRATION.md`, `PROJECT.md`, and
 * `TEST_INFRA.md`):
 *   - `index.html` deferred `<script>` block vs. `docs/DEVELOPMENT.md`.
 *   - `ensureCartCss()` on-demand `/assets/css/cart.css` loading in
 *     `assets/js/cart.js` vs. `docs/DEVELOPMENT.md` (no eager `<head>` link).
 *   - `ASSETS_TO_CACHE` in `sw.js` (precaches `/assets/js/cart.js`, excludes
 *     `/assets/css/cart.css`) vs. `docs/STRIPE-MIGRATION.md`.
 *   - `checkoutLocale()` and `toCheckoutPayload()` in `assets/js/cart-checkout.js`
 *     (absent from `assets/js/cart.js`) vs. `PROJECT.md`.
 *   - `medicalQueryRoute()` and `data-i18n="search.medicalNoteLede"` in
 *     `assets/js/medical-query-router.js` (loader stub in `assets/js/main.js`)
 *     vs. `TEST_INFRA.md`.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkLazyModuleDocsParity(root, { ok, fail }) {
  const indexPath = "index.html";
  const cartPath = "assets/js/cart.js";
  const swPath = "sw.js";
  const cartCheckoutPath = "assets/js/cart-checkout.js";
  const medicalRouterPath = "assets/js/medical-query-router.js";
  const mainPath = "assets/js/main.js";

  const devDocPath = "docs/DEVELOPMENT.md";
  const migrationDocPath = "docs/STRIPE-MIGRATION.md";
  const projectDocPath = "PROJECT.md";
  const testInfraDocPath = "TEST_INFRA.md";

  const indexSrc = readRel(root, indexPath, { fail });
  const cartSrc = readRel(root, cartPath, { fail });
  const swSrc = readRel(root, swPath, { fail });
  const cartCheckoutSrc = readRel(root, cartCheckoutPath, { fail });
  const medicalRouterSrc = readRel(root, medicalRouterPath, { fail });
  const mainSrc = readRel(root, mainPath, { fail });

  const devDoc = readRel(root, devDocPath, { fail });
  const migrationDoc = readRel(root, migrationDocPath, { fail });
  const projectDoc = readRel(root, projectDocPath, { fail });
  const testInfraDoc = readRel(root, testInfraDocPath, { fail });

  if (
    indexSrc === null ||
    cartSrc === null ||
    swSrc === null ||
    cartCheckoutSrc === null ||
    medicalRouterSrc === null ||
    mainSrc === null ||
    devDoc === null ||
    migrationDoc === null ||
    projectDoc === null ||
    testInfraDoc === null
  ) {
    return;
  }

  let extractionFailed = false;

  // 1) Non-vacuous extraction: index.html deferred scripts
  const indexDeferredScripts = [
    ...indexSrc.matchAll(/<script\s+src=["'](assets\/js\/[^"']+)["']\s+defer><\/script>/g)
  ].map((m) => m[1]);
  if (indexDeferredScripts.length === 0) {
    fail(
      `Lazy-module frontend docs parity (${indexPath})`,
      `could not extract deferred <script src="assets/js/..." defer> tags from ${indexPath}`
    );
    extractionFailed = true;
  }

  // 2) Non-vacuous extraction: assets/js/cart.js CART_CSS_HREF + ensureCartCss()
  const cartCssHrefMatch = /\bCART_CSS_HREF\s*=\s*["']([^"']+)["']/.exec(cartSrc);
  const cartCssHref = cartCssHrefMatch ? cartCssHrefMatch[1] : "";
  const hasEnsureCartCss =
    /\b(?:var|const|let)\s+ensureCartCss\s*=|\bfunction\s+ensureCartCss\s*\(/.test(cartSrc);
  if (!cartCssHref || !hasEnsureCartCss) {
    fail(
      `Lazy-module frontend docs parity (${cartPath})`,
      `could not locate CART_CSS_HREF and ensureCartCss() lazy CSS loader in ${cartPath}`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous extraction: sw.js ASSETS_TO_CACHE
  const swAssetsDecl = /\bASSETS_TO_CACHE\s*=\s*\[/.exec(swSrc);
  const swAssetsBlock = swAssetsDecl
    ? extractBalancedBlock(swSrc, swAssetsDecl.index + swAssetsDecl[0].length - 1, "[", "]")
    : null;
  const swAssetsEntries = swAssetsBlock
    ? [...stripJsComments(swAssetsBlock).matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
    : [];
  const excludedCartCss = cartCssHref || "/assets/css/cart.css";
  if (
    swAssetsEntries.length === 0 ||
    !swAssetsEntries.includes("/assets/js/cart.js") ||
    swAssetsEntries.includes(excludedCartCss)
  ) {
    fail(
      `Lazy-module frontend docs parity (${swPath})`,
      `could not verify ASSETS_TO_CACHE in ${swPath} precaches /assets/js/cart.js and excludes ${excludedCartCss} (extracted ${swAssetsEntries.length} entries)`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous extraction: assets/js/cart-checkout.js checkoutLocale() + toCheckoutPayload()
  const hasCheckoutLocale =
    /\b(?:var|const|let)\s+checkoutLocale\s*=|\bfunction\s+checkoutLocale\s*\(/.test(
      cartCheckoutSrc
    );
  const hasToCheckoutPayloadLocale =
    /\b(?:var|const|let)\s+toCheckoutPayload\s*=|\bfunction\s+toCheckoutPayload\s*\(/.test(
      cartCheckoutSrc
    ) && /\blocale\s*:\s*checkoutLocale\s*\(\s*\)/.test(cartCheckoutSrc);
  const cartDefinesCheckoutLocale =
    /\b(?:var|const|let)\s+checkoutLocale\s*=|\bfunction\s+checkoutLocale\s*\(/.test(
      stripJsComments(cartSrc)
    );
  if (!hasCheckoutLocale || !hasToCheckoutPayloadLocale || cartDefinesCheckoutLocale) {
    fail(
      `Lazy-module frontend docs parity (${cartCheckoutPath}, ${cartPath})`,
      `could not verify checkoutLocale() and toCheckoutPayload() locale contract in ${cartCheckoutPath} (not defined in ${cartPath})`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous extraction: assets/js/medical-query-router.js & assets/js/main.js loader stub
  const hasMedicalQueryRoute = /\bfunction\s+medicalQueryRoute\s*\(/.test(medicalRouterSrc);
  const hasMedicalNoteLede = /data-i18n=["']search\.medicalNoteLede["']/.test(medicalRouterSrc);
  const mainHasMedicalRouterStub = /loadLazyModule\(\s*["']medical-query-router["']/.test(mainSrc);
  const mainHasMedicalNoteLede = /data-i18n=["']search\.medicalNoteLede["']/.test(mainSrc);
  if (
    !hasMedicalQueryRoute ||
    !hasMedicalNoteLede ||
    !mainHasMedicalRouterStub ||
    mainHasMedicalNoteLede
  ) {
    fail(
      `Lazy-module frontend docs parity (${medicalRouterPath}, ${mainPath})`,
      `could not verify medicalQueryRoute() and data-i18n="search.medicalNoteLede" in ${medicalRouterPath} with lazy-loader stub in ${mainPath}`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // --- Doc 1: docs/DEVELOPMENT.md (deferred scripts + lazy cart.css) ---
  const devScriptBlockMatch = /```html\r?\n([\s\S]*?<\/body>\r?\n<\/html>)\r?\n```/.exec(devDoc);
  const devDeferredScripts = devScriptBlockMatch
    ? [
        ...devScriptBlockMatch[1].matchAll(
          /<script\s+src=["'](assets\/js\/[^"']+)["']\s+defer><\/script>/g
        )
      ].map((m) => m[1])
    : [];
  if (devDeferredScripts.length === 0) {
    fail(
      `Lazy-module frontend docs parity (${indexPath} -> ${devDocPath})`,
      `missing closing deferred <script> block in ${devDocPath} (live contract in ${indexPath})`
    );
    hadFailure = true;
  } else {
    for (const scriptSrc of indexDeferredScripts) {
      if (!devDeferredScripts.includes(scriptSrc)) {
        fail(
          `Lazy-module frontend docs parity (${indexPath} -> ${devDocPath})`,
          `missing deferred script "${scriptSrc}" in ${devDocPath} closing script block (live contract in ${indexPath})`
        );
        hadFailure = true;
      }
    }
    for (const scriptSrc of devDeferredScripts) {
      if (!indexDeferredScripts.includes(scriptSrc)) {
        fail(
          `Lazy-module frontend docs parity (${indexPath} -> ${devDocPath})`,
          `stale deferred script "${scriptSrc}" in ${devDocPath} closing script block not present in ${indexPath}`
        );
        hadFailure = true;
      }
    }
  }

  const staleEagerCartCssRe = /<link\b[^>]*rel=["']stylesheet["'][^>]*cart\.css[^>]*>/i;
  const staleEagerCartCssMatch = staleEagerCartCssRe.exec(devDoc);
  if (staleEagerCartCssMatch) {
    fail(
      `Lazy-module frontend docs parity (${cartPath} -> ${devDocPath})`,
      `stale eager cart.css stylesheet link instruction ("${staleEagerCartCssMatch[0]}") in ${devDocPath} contradicts on-demand ensureCartCss() in ${cartPath}`
    );
    hadFailure = true;
  }
  for (const token of ["ensureCartCss()", cartCssHref]) {
    if (!devDoc.includes(token)) {
      fail(
        `Lazy-module frontend docs parity (${cartPath} -> ${devDocPath})`,
        `missing required token "${token}" in ${devDocPath} (live contract in ${cartPath})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 2: docs/STRIPE-MIGRATION.md (sw.js precache contract) ---
  const staleSwCartCssRe =
    /precache\s+`?(?:\/assets\/js\/)?cart\.js`?\s+and\s+`?(?:\/assets\/css\/)?cart\.css`?/i;
  const staleSwMatch = staleSwCartCssRe.exec(migrationDoc);
  if (staleSwMatch) {
    fail(
      `Lazy-module frontend docs parity (${swPath} -> ${migrationDocPath})`,
      `stale sw.js precache claim ("${staleSwMatch[0]}") in ${migrationDocPath} contradicts ASSETS_TO_CACHE in ${swPath}`
    );
    hadFailure = true;
  }
  for (const token of ["/assets/js/cart.js", cartCssHref, "ASSETS_TO_CACHE"]) {
    if (!migrationDoc.includes(token)) {
      fail(
        `Lazy-module frontend docs parity (${swPath} -> ${migrationDocPath})`,
        `missing required token "${token}" in ${migrationDocPath} (live contract in ${swPath})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 3: PROJECT.md (cart-checkout.js inventory + checkoutLocale attribution) ---
  const staleProjectLocaleRe =
    /`?assets\/js\/cart\.js`?\s+sends\s+`?locale`?\s+in\s+the\s+checkout\s+payload/i;
  const staleProjectLocaleMatch = staleProjectLocaleRe.exec(projectDoc);
  if (staleProjectLocaleMatch) {
    fail(
      `Lazy-module frontend docs parity (${cartCheckoutPath} -> ${projectDocPath})`,
      `stale checkout locale attribution ("${staleProjectLocaleMatch[0]}") in ${projectDocPath} contradicts checkoutLocale()/toCheckoutPayload() in ${cartCheckoutPath}`
    );
    hadFailure = true;
  }
  for (const token of ["assets/js/cart-checkout.js", "checkoutLocale()", "toCheckoutPayload()"]) {
    if (!projectDoc.includes(token)) {
      fail(
        `Lazy-module frontend docs parity (${cartCheckoutPath} -> ${projectDocPath})`,
        `missing required token "${token}" in ${projectDocPath} (live contract in ${cartCheckoutPath})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 4: TEST_INFRA.md (medical-query-router.js attribution) ---
  const testInfraStalePatterns = [
    {
      re: /\*\*What the client does\.\*\*\s+`?assets\/js\/main\.js`?,\s+the\s+`?MEDICAL-QUERY ROUTER`?\s+block/i,
      source: `${medicalRouterPath}, ${mainPath}`,
      detail: "stale medicalQueryRoute() attribution to assets/js/main.js"
    },
    {
      re: /data-i18n="search\.medicalNoteLede"`?\s+in\s+`?assets\/js\/main\.js`?/i,
      source: medicalRouterPath,
      detail: 'stale data-i18n="search.medicalNoteLede" attribution to assets/js/main.js'
    },
    {
      re: /proves\s+the\s+string\s+still\s+exists\s+in\s+`?(?:assets\/js\/)?main\.js`?/i,
      source: medicalRouterPath,
      detail: "stale runtime manifest main.js check attribution"
    }
  ];
  for (const { re, source, detail } of testInfraStalePatterns) {
    const m = re.exec(testInfraDoc);
    if (m) {
      fail(
        `Lazy-module frontend docs parity (${source} -> ${testInfraDocPath})`,
        `${detail} ("${m[0].replace(/\s+/g, " ").trim()}") in ${testInfraDocPath} contradicts live source in ${source}`
      );
      hadFailure = true;
    }
  }
  for (const token of [
    "assets/js/medical-query-router.js",
    "medicalQueryRoute()",
    'data-i18n="search.medicalNoteLede"'
  ]) {
    if (!testInfraDoc.includes(token)) {
      fail(
        `Lazy-module frontend docs parity (${medicalRouterPath} -> ${testInfraDocPath})`,
        `missing required token "${token}" in ${testInfraDocPath} (live contract in ${medicalRouterPath})`
      );
      hadFailure = true;
    }
  }

  if (!hadFailure) {
    ok(
      `Lazy-module frontend docs parity: ${devDocPath}, ${migrationDocPath}, ${projectDocPath}, and ${testInfraDocPath} match ${indexDeferredScripts.length} deferred scripts in ${indexPath}, ensureCartCss() in ${cartPath}, ASSETS_TO_CACHE in ${swPath}, checkoutLocale() in ${cartCheckoutPath}, and medicalQueryRoute() in ${medicalRouterPath}`
    );
  }
}

/**
 * 37. Test, build, and CI runner docs parity: verifies that `AGENTS.md`,
 *     `TEST_INFRA.md`, and `docs/DEVELOPMENT.md` stay synchronized with:
 *       1) live text-layout scripts (`scripts/text-layout-check.js`,
 *          `scripts/text-layout-narrow.browser.test.js`,
 *          `scripts/text-layout-wide.browser.test.js`) and the
 *          `.github/workflows/cms-publish.yml` text-layout gate (with zero
 *          references to retired `text-layout.browser.test.js`),
 *       2) `FIXED_GATES` and `HEAVY_FIRST` in `scripts/run-unit-tests.js`,
 *       3) the CI integration shard matrix in `.github/workflows/test.yml`,
 *       4) direct Playwright and multi-engine `*.browser.test.js` suite counts
 *          detected by `scripts/integration-shards.js` and routed across
 *          `scripts/run-integration-tests.js` and
 *          `scripts/run-cross-browser-tests.js`, and
 *       5) the `npm run build-data` script command in `package.json`.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkTestAndCiRunnerDocsParity(root, { ok, fail }) {
  const runUnitPath = "scripts/run-unit-tests.js";
  const runIntegPath = "scripts/run-integration-tests.js";
  const runCrossPath = "scripts/run-cross-browser-tests.js";
  const integShardsPath = "scripts/integration-shards.js";
  const testWorkflowPath = ".github/workflows/test.yml";
  const cmsWorkflowPath = ".github/workflows/cms-publish.yml";
  const textLayoutCheckPath = "scripts/text-layout-check.js";
  const textLayoutNarrowPath = "scripts/text-layout-narrow.browser.test.js";
  const textLayoutWidePath = "scripts/text-layout-wide.browser.test.js";
  const siteMetadataPath = "scripts/lib/site-metadata.js";
  const pkgPath = "package.json";
  const agentsDocPath = "AGENTS.md";
  const testInfraDocPath = "TEST_INFRA.md";
  const devDocPath = "docs/DEVELOPMENT.md";
  const projectDocPath = "PROJECT.md";

  const runUnitSrc = readRel(root, runUnitPath, { fail });
  const runIntegSrc = readRel(root, runIntegPath, { fail });
  const runCrossSrc = readRel(root, runCrossPath, { fail });
  const integShardsSrc = readRel(root, integShardsPath, { fail });
  const testWorkflowSrc = readRel(root, testWorkflowPath, { fail });
  const cmsWorkflowSrc = readRel(root, cmsWorkflowPath, { fail });
  const textLayoutCheckSrc = readRel(root, textLayoutCheckPath, { fail });
  const textLayoutNarrowSrc = readRel(root, textLayoutNarrowPath, { fail });
  const textLayoutWideSrc = readRel(root, textLayoutWidePath, { fail });
  const siteMetadataSrc = readRel(root, siteMetadataPath, { fail });
  const pkgRaw = readRel(root, pkgPath, { fail });
  const agentsDoc = readRel(root, agentsDocPath, { fail });
  const testInfraDoc = readRel(root, testInfraDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  const projectDoc = readRel(root, projectDocPath, { fail });

  if (
    runUnitSrc === null ||
    runIntegSrc === null ||
    runCrossSrc === null ||
    integShardsSrc === null ||
    testWorkflowSrc === null ||
    cmsWorkflowSrc === null ||
    textLayoutCheckSrc === null ||
    textLayoutNarrowSrc === null ||
    textLayoutWideSrc === null ||
    siteMetadataSrc === null ||
    pkgRaw === null ||
    agentsDoc === null ||
    testInfraDoc === null ||
    devDoc === null ||
    projectDoc === null
  ) {
    return;
  }

  const WORD_TO_NUM = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20
  };
  function parseCountToken(raw) {
    if (!raw) return null;
    const lower = String(raw).trim().toLowerCase();
    if (/^\d+$/.test(lower)) return Number(lower);
    return Object.hasOwn(WORD_TO_NUM, lower) ? WORD_TO_NUM[lower] : null;
  }

  function extractStringArrayConst(cleanSrc, constName) {
    const declRe = new RegExp(`\\bconst\\s+${constName}\\s*=\\s*\\[`);
    const match = declRe.exec(cleanSrc);
    if (!match) return [];
    const openIdx = match.index + match[0].length - 1;
    const block = extractBalancedBlock(cleanSrc, openIdx, "[", "]");
    if (!block) return [];
    return [...block.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  }

  function extractViewportWidths(src) {
    const match = /\bconst\s+VIEWPORTS\s*=\s*\[/.exec(src);
    if (!match) return [];
    const openIdx = match.index + match[0].length - 1;
    const block = extractBalancedBlock(src, openIdx, "[", "]");
    if (!block) return [];
    return [...block.matchAll(/\bwidth\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
  }

  let extractionFailed = false;

  // 1) Non-vacuous extraction: text-layout CMS gate & split viewport suites
  const cmsTextLayoutGateRe = /--gate\s+"text-layout:node\s+scripts\/text-layout-check\.js"/;
  if (!cmsTextLayoutGateRe.test(cmsWorkflowSrc)) {
    fail(
      `Test and CI runner docs parity (${cmsWorkflowPath})`,
      `could not extract --gate "text-layout:node scripts/text-layout-check.js" from ${cmsWorkflowPath}`
    );
    extractionFailed = true;
  }
  if (!/\bfunction\s+runTextLayout\s*\(/.test(textLayoutCheckSrc)) {
    fail(
      `Test and CI runner docs parity (${textLayoutCheckPath})`,
      `could not extract function runTextLayout() from ${textLayoutCheckPath}`
    );
    extractionFailed = true;
  }
  const narrowWidths = extractViewportWidths(textLayoutNarrowSrc);
  if (narrowWidths.length === 0) {
    fail(
      `Test and CI runner docs parity (${textLayoutNarrowPath})`,
      `could not extract VIEWPORTS widths from ${textLayoutNarrowPath}`
    );
    extractionFailed = true;
  }
  const wideWidths = extractViewportWidths(textLayoutWideSrc);
  if (wideWidths.length === 0) {
    fail(
      `Test and CI runner docs parity (${textLayoutWidePath})`,
      `could not extract VIEWPORTS widths from ${textLayoutWidePath}`
    );
    extractionFailed = true;
  }
  const cleanSiteMetadataSrc = stripJsComments(siteMetadataSrc);
  const topPagesMatch = /\bconst\s+TOP_PAGES\s*=\s*(?:Object\.freeze\s*\(\s*)?\[/.exec(
    cleanSiteMetadataSrc
  );
  const topPagesBlock = topPagesMatch
    ? extractBalancedBlock(
        cleanSiteMetadataSrc,
        topPagesMatch.index + topPagesMatch[0].length - 1,
        "[",
        "]"
      )
    : null;
  const topPages = topPagesBlock
    ? [...topPagesBlock.matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  if (topPages.length === 0) {
    fail(
      `Test and CI runner docs parity (${siteMetadataPath})`,
      `could not extract non-empty TOP_PAGES array from ${siteMetadataPath}`
    );
    extractionFailed = true;
  }
  const cleanTextLayoutCheckSrc = stripJsComments(textLayoutCheckSrc);
  const defaultViewportsMatch = /\bconst\s+DEFAULT_VIEWPORTS\s*=\s*\[([^\]]+)\]/.exec(
    cleanTextLayoutCheckSrc
  );
  const defaultViewports = defaultViewportsMatch
    ? defaultViewportsMatch[1]
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
    : [];
  const productPagesSliceMatch = /\.slice\(\s*0\s*,\s*(\d+)\s*\)/.exec(cleanTextLayoutCheckSrc);
  const productPageCount = productPagesSliceMatch ? Number(productPagesSliceMatch[1]) : 0;
  if (defaultViewports.length === 0 || productPageCount === 0) {
    fail(
      `Test and CI runner docs parity (${textLayoutCheckPath})`,
      `could not extract DEFAULT_VIEWPORTS (${defaultViewports.length}) and productPages() slice count (${productPageCount}) from ${textLayoutCheckPath}`
    );
    extractionFailed = true;
  }
  const expectedSweepPages = topPages.length + productPageCount;
  const expectedSweepRenders = expectedSweepPages * defaultViewports.length;

  // 2) Non-vacuous extraction: FIXED_GATES & HEAVY_FIRST in scripts/run-unit-tests.js
  const cleanRunUnitSrc = stripJsComments(runUnitSrc);
  const fixedGates = extractStringArrayConst(cleanRunUnitSrc, "FIXED_GATES");
  if (fixedGates.length === 0) {
    fail(
      `Test and CI runner docs parity (${runUnitPath})`,
      `could not extract non-empty FIXED_GATES array from ${runUnitPath}`
    );
    extractionFailed = true;
  }
  const heavyFirst = extractStringArrayConst(cleanRunUnitSrc, "HEAVY_FIRST");
  if (heavyFirst.length === 0) {
    fail(
      `Test and CI runner docs parity (${runUnitPath})`,
      `could not extract non-empty HEAVY_FIRST array from ${runUnitPath}`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous extraction: CI integration shard count in .github/workflows/test.yml
  const matrixShardMatch = /\bshard:\s*\[([^\]]+)\]/.exec(testWorkflowSrc);
  const matrixShards = matrixShardMatch
    ? matrixShardMatch[1]
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
    : [];
  const cliShardMatch = /--shard=\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/.exec(testWorkflowSrc);
  const cliShardTotal = cliShardMatch ? Number(cliShardMatch[1]) : 0;
  if (matrixShards.length === 0 || cliShardTotal === 0 || matrixShards.length !== cliShardTotal) {
    fail(
      `Test and CI runner docs parity (${testWorkflowPath})`,
      `could not extract matching integration shard matrix (${matrixShards.length}) and --shard=N/${cliShardTotal} from ${testWorkflowPath}`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous extraction: direct Playwright and multi-engine *.browser.test.js suites
  const detectorPatternRe = /\/require\\\(\(\["'\]\)playwright\\1\\\)\//;
  const multiEnginePatternRe = /\/\\b\(\?:firefox\|webkit\)\\b\//;
  if (!detectorPatternRe.test(integShardsSrc) || !multiEnginePatternRe.test(integShardsSrc)) {
    fail(
      `Test and CI runner docs parity (${integShardsPath})`,
      `could not extract playwright/multi-engine detectors from ${integShardsPath}`
    );
    extractionFailed = true;
  }
  if (!runIntegSrc.includes("partitionBrowserSuites(")) {
    fail(
      `Test and CI runner docs parity (${runIntegPath})`,
      `could not verify partitionBrowserSuites() usage in ${runIntegPath}`
    );
    extractionFailed = true;
  }
  if (!runCrossSrc.includes("partitionBrowserSuites(")) {
    fail(
      `Test and CI runner docs parity (${runCrossPath})`,
      `could not verify partitionBrowserSuites() usage in ${runCrossPath}`
    );
    extractionFailed = true;
  }
  const scriptsDir = path.join(root, "scripts");
  const browserSuites = fs.existsSync(scriptsDir)
    ? fs
        .readdirSync(scriptsDir)
        .filter((name) => name.endsWith(".browser.test.js"))
        .sort()
    : [];
  const directPlaywrightRe = /require\((["'])playwright\1\)/;
  const multiEngineRe = /\b(?:firefox|webkit)\b/;
  const playwrightSuites = browserSuites.filter((name) =>
    directPlaywrightRe.test(fs.readFileSync(path.join(scriptsDir, name), "utf8"))
  );
  const multiEngineSuites = playwrightSuites.filter((name) =>
    multiEngineRe.test(fs.readFileSync(path.join(scriptsDir, name), "utf8"))
  );
  if (playwrightSuites.length === 0) {
    fail(
      `Test and CI runner docs parity (scripts/*.browser.test.js)`,
      `could not extract any direct playwright-requiring suites under scripts/*.browser.test.js`
    );
    extractionFailed = true;
  }
  if (multiEngineSuites.length === 0) {
    fail(
      `Test and CI runner docs parity (scripts/*.browser.test.js)`,
      `could not extract any multi-engine (firefox/webkit) suites under scripts/*.browser.test.js`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous extraction: package.json scripts["build-data"]
  let buildDataCmd;
  try {
    const pkg = JSON.parse(pkgRaw);
    buildDataCmd =
      pkg && pkg.scripts && typeof pkg.scripts["build-data"] === "string"
        ? pkg.scripts["build-data"].trim()
        : "";
  } catch (err) {
    fail(
      `Test and CI runner docs parity (${pkgPath})`,
      `invalid JSON in ${pkgPath}: ${err.message}`
    );
    return;
  }
  if (!buildDataCmd) {
    fail(
      `Test and CI runner docs parity (${pkgPath})`,
      `could not extract scripts["build-data"] from ${pkgPath}`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // --- Invariant 1: Text-layout scripts & CMS publish gate ---
  const retiredTextLayoutToken = "text-layout.browser.test.js";
  const textLayoutDocs = [
    { docPath: agentsDocPath, content: agentsDoc },
    { docPath: testInfraDocPath, content: testInfraDoc },
    { docPath: devDocPath, content: devDoc }
  ];
  for (const { docPath, content } of textLayoutDocs) {
    if (content.includes(retiredTextLayoutToken)) {
      fail(
        `Test and CI runner docs parity (${cmsWorkflowPath}, ${textLayoutCheckPath} -> ${docPath})`,
        `stale nonexistent token "${retiredTextLayoutToken}" in ${docPath} contradicts ${textLayoutCheckPath}, ${textLayoutNarrowPath}, and ${textLayoutWidePath}`
      );
      hadFailure = true;
    }
  }
  if (!agentsDoc.includes("text-layout-check.js")) {
    fail(
      `Test and CI runner docs parity (${cmsWorkflowPath} -> ${agentsDocPath})`,
      `missing required token "text-layout-check.js" in ${agentsDocPath} (live CMS gate in ${cmsWorkflowPath})`
    );
    hadFailure = true;
  }
  if (!/batch-and-publish[\s\S]{0,350}text-layout-check\.js/.test(devDoc)) {
    fail(
      `Test and CI runner docs parity (${cmsWorkflowPath} -> ${devDocPath})`,
      `missing required token "text-layout-check.js" in batch-and-publish description of ${devDocPath} (live CMS gate in ${cmsWorkflowPath})`
    );
    hadFailure = true;
  }
  const narrowViewportToken = `${narrowWidths.join("/")}px`;
  const wideViewportToken = `${wideWidths.join("/")}px`;
  const testInfraTextLayoutTokens = [
    { token: textLayoutNarrowPath, source: textLayoutNarrowPath },
    { token: narrowViewportToken, source: textLayoutNarrowPath },
    { token: textLayoutWidePath, source: textLayoutWidePath },
    { token: wideViewportToken, source: textLayoutWidePath },
    { token: textLayoutCheckPath, source: textLayoutCheckPath }
  ];
  for (const { token, source } of testInfraTextLayoutTokens) {
    if (!testInfraDoc.includes(token)) {
      fail(
        `Test and CI runner docs parity (${source} -> ${testInfraDocPath})`,
        `missing required token "${token}" in ${testInfraDocPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }
  const projectPageCountMatch = /\b(\d+)\s+built\s+static\s+HTML\s+pages\b/.exec(projectDoc);
  const documentedProjectPages = projectPageCountMatch ? Number(projectPageCountMatch[1]) : null;
  if (documentedProjectPages !== topPages.length) {
    fail(
      `Test and CI runner docs parity (${siteMetadataPath} -> ${projectDocPath})`,
      `static HTML page count mismatch in ${projectDocPath}: found "${projectPageCountMatch ? projectPageCountMatch[0] : "missing"}" but TOP_PAGES in ${siteMetadataPath} has ${topPages.length} pages`
    );
    hadFailure = true;
  }
  const sweepCountMatch = /\b(\d+)\s+pages\s*x\s*(\d+)\s+viewports\b/.exec(testInfraDoc);
  const documentedSweepPages = sweepCountMatch ? Number(sweepCountMatch[1]) : null;
  const documentedSweepViewports = sweepCountMatch ? Number(sweepCountMatch[2]) : null;
  if (
    documentedSweepPages !== expectedSweepPages ||
    documentedSweepViewports !== defaultViewports.length ||
    !testInfraDoc.includes(`${expectedSweepRenders} renders`)
  ) {
    fail(
      `Test and CI runner docs parity (${siteMetadataPath}, ${textLayoutCheckPath} -> ${testInfraDocPath})`,
      `text-layout sweep count mismatch in ${testInfraDocPath}: found "${sweepCountMatch ? sweepCountMatch[0] : "missing"}" but live buildPages() runs ${expectedSweepPages} pages x ${defaultViewports.length} viewports (${expectedSweepRenders} renders)`
    );
    hadFailure = true;
  }

  // --- Invariant 2: FIXED_GATES & HEAVY_FIRST in TEST_INFRA.md ---
  const testArchSection =
    extractMarkdownSection(testInfraDoc, /^## Test Architecture\b/m, /^## Coverage Goals\b/m) || "";
  const unitPoolSection =
    extractMarkdownSection(
      testArchSection,
      /^- \*\*Unit pool\*\*/m,
      /^- \*\*Integration pool\*\*/m
    ) || "";
  const fixedGatesCountMatch =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+sequential\s+`?FIXED_GATES`?/i.exec(
      unitPoolSection
    );
  const documentedFixedCount = fixedGatesCountMatch
    ? parseCountToken(fixedGatesCountMatch[1])
    : null;
  if (documentedFixedCount !== fixedGates.length) {
    fail(
      `Test and CI runner docs parity (${runUnitPath} -> ${testInfraDocPath})`,
      `FIXED_GATES count mismatch in ${testInfraDocPath}: found "${fixedGatesCountMatch ? fixedGatesCountMatch[0] : "missing"}" but ${runUnitPath} defines ${fixedGates.length} FIXED_GATES`
    );
    hadFailure = true;
  }
  const fixedGateSet = new Set(fixedGates);
  const numberedFixedItems = [...unitPoolSection.matchAll(/^\s*\d+\.\s+`([^`]+)`/gm)].map(
    (m) => m[1]
  );
  for (const gate of fixedGates) {
    if (!numberedFixedItems.includes(gate)) {
      fail(
        `Test and CI runner docs parity (${runUnitPath} -> ${testInfraDocPath})`,
        `missing required FIXED_GATES entry "${gate}" in ${testInfraDocPath} (live list in ${runUnitPath})`
      );
      hadFailure = true;
    }
  }
  for (const item of numberedFixedItems) {
    if (!fixedGateSet.has(item)) {
      fail(
        `Test and CI runner docs parity (${runUnitPath} -> ${testInfraDocPath})`,
        `stale FIXED_GATES entry "${item}" in ${testInfraDocPath} is not in FIXED_GATES in ${runUnitPath}`
      );
      hadFailure = true;
    }
  }
  const movedToHeavyPool = ["build-site-data.test.js", "express-checkout.test.js"].filter(
    (suite) => heavyFirst.includes(suite) && !fixedGateSet.has(suite)
  );
  if (movedToHeavyPool.length > 0) {
    if (!unitPoolSection.includes("HEAVY_FIRST")) {
      fail(
        `Test and CI runner docs parity (${runUnitPath} -> ${testInfraDocPath})`,
        `missing required token "HEAVY_FIRST" in Unit pool section of ${testInfraDocPath} (live pool in ${runUnitPath})`
      );
      hadFailure = true;
    }
    for (const suite of movedToHeavyPool) {
      if (!unitPoolSection.includes(suite)) {
        fail(
          `Test and CI runner docs parity (${runUnitPath} -> ${testInfraDocPath})`,
          `missing required HEAVY_FIRST suite note "${suite}" in Unit pool section of ${testInfraDocPath} (live pool in ${runUnitPath})`
        );
        hadFailure = true;
      }
    }
  }

  // --- Invariant 3: CI integration shard count in TEST_INFRA.md ---
  const expectedShardFlag = `--shard=N/${cliShardTotal}`;
  if (!testArchSection.includes(expectedShardFlag)) {
    fail(
      `Test and CI runner docs parity (${testWorkflowPath} -> ${testInfraDocPath})`,
      `missing required token "${expectedShardFlag}" in ${testInfraDocPath} (live matrix in ${testWorkflowPath})`
    );
    hadFailure = true;
  }
  for (const m of testInfraDoc.matchAll(/--shard=N\/(\d+)/g)) {
    if (Number(m[1]) !== cliShardTotal) {
      fail(
        `Test and CI runner docs parity (${testWorkflowPath} -> ${testInfraDocPath})`,
        `stale shard token "${m[0]}" in ${testInfraDocPath} contradicts ${cliShardTotal} shards in ${testWorkflowPath}`
      );
      hadFailure = true;
    }
  }
  const shardPhraseMatches = [
    ...testArchSection.matchAll(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+shards\b/gi
    )
  ];
  if (shardPhraseMatches.length < 2) {
    fail(
      `Test and CI runner docs parity (${testWorkflowPath} -> ${testInfraDocPath})`,
      `missing required "${cliShardTotal} shards" statements in Test Architecture section of ${testInfraDocPath} (expected integration pool + CI summary matching ${testWorkflowPath})`
    );
    hadFailure = true;
  } else {
    for (const m of shardPhraseMatches) {
      if (parseCountToken(m[1]) !== cliShardTotal) {
        fail(
          `Test and CI runner docs parity (${testWorkflowPath} -> ${testInfraDocPath})`,
          `stale shard count "${m[0]}" in ${testInfraDocPath} contradicts ${cliShardTotal} shards in ${testWorkflowPath}`
        );
        hadFailure = true;
      }
    }
  }

  // --- Invariant 4: Direct Playwright & multi-engine *.browser.test.js counts in AGENTS.md ---
  const crossBrowserSection =
    extractMarkdownSection(agentsDoc, /^### Cross-Browser Gate\b/m, /^### Accessibility Gate\b/m) ||
    "";
  const playwrightCountMatch =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+`?\*\.browser\.test\.js`?\s+suites\s+require\s+`?playwright`?\s+directly/i.exec(
      crossBrowserSection
    );
  const documentedPlaywrightCount = playwrightCountMatch
    ? parseCountToken(playwrightCountMatch[1])
    : null;
  if (documentedPlaywrightCount !== playwrightSuites.length) {
    fail(
      `Test and CI runner docs parity (scripts/*.browser.test.js, ${integShardsPath} -> ${agentsDocPath})`,
      `Playwright browser suite count mismatch in ${agentsDocPath}: found "${playwrightCountMatch ? playwrightCountMatch[0] : "missing"}" but scripts/*.browser.test.js has ${playwrightSuites.length} direct playwright-requiring suites`
    );
    hadFailure = true;
  }
  const multiEngineCountMatch =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+multi-engine\s+`?\*\.browser\.test\.js`?\s+suites/i.exec(
      crossBrowserSection
    );
  const documentedMultiEngineCount = multiEngineCountMatch
    ? parseCountToken(multiEngineCountMatch[1])
    : null;
  if (documentedMultiEngineCount !== multiEngineSuites.length) {
    fail(
      `Test and CI runner docs parity (scripts/*.browser.test.js, ${integShardsPath} -> ${agentsDocPath})`,
      `multi-engine Playwright suite count mismatch in ${agentsDocPath}: found "${multiEngineCountMatch ? multiEngineCountMatch[0] : "missing"}" but scripts/*.browser.test.js has ${multiEngineSuites.length} multi-engine suites`
    );
    hadFailure = true;
  }

  // --- Invariant 5: npm run build-data expansion in docs/DEVELOPMENT.md ---
  const staleBuildDataExpansion = "node scripts/build-site-data.js && npm run format";
  if (devDoc.includes(staleBuildDataExpansion)) {
    fail(
      `Test and CI runner docs parity (${pkgPath} -> ${devDocPath})`,
      `stale token "${staleBuildDataExpansion}" in ${devDocPath} contradicts scripts["build-data"] ("${buildDataCmd}") in ${pkgPath}`
    );
    hadFailure = true;
  }
  const updatingSection =
    extractMarkdownSection(
      devDoc,
      /^## 11\. Updating the site later\b/m,
      /^## 12\. Deployment\b/m
    ) || "";
  if (!updatingSection.includes(buildDataCmd)) {
    fail(
      `Test and CI runner docs parity (${pkgPath} -> ${devDocPath})`,
      `missing required scripts["build-data"] expansion "${buildDataCmd}" in section 11 of ${devDocPath} (live contract in ${pkgPath})`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Test and CI runner docs parity: ${agentsDocPath}, ${testInfraDocPath}, and ${devDocPath} match ${fixedGates.length} FIXED_GATES (${runUnitPath}), ${cliShardTotal} CI integration shards (${testWorkflowPath}), ${playwrightSuites.length} direct Playwright suites (${multiEngineSuites.length} multi-engine routed via ${integShardsPath}), text-layout-check.js + narrow (${narrowViewportToken}) / wide (${wideViewportToken}) suites, and build-data in ${pkgPath}`
    );
  }
}

/**
 * 38. Guides contract parity: verifies eight verified code-to-doc contracts
 *     across `docs/ANALYTICS.md`, `docs/DEVELOPMENT.md`, and
 *     `docs/EDITING-GUIDE.md`:
 *     1. `admin/config.yml` declares `umamiWebsiteId` as `widget: hidden` ->
 *        `docs/ANALYTICS.md` documents it as hidden in `/admin` rather than
 *        editable in Site Settings UI.
 *     2. `site-worker/index.js` serves `/porch-light/script.js` with
 *        `cacheTtl: 3600` and `Cache-Control: public, max-age=3600` ->
 *        `docs/ANALYTICS.md` documents the 1-hour (`max-age=3600`) cache TTL
 *        without stale 24-hour disk-cache claims.
 *     3. `scripts/lib/analytics-proxy.js`, `site-worker/index.js`, and
 *        `workers/routes/analytics.js` each define `UMAMI_SEND_URL` ->
 *        `docs/ANALYTICS.md` Umami host-migration steps list all three files.
 *     4. `package.json` includes `site-worker` / `site-worker/**\/*.js` in
 *        `lint`, `format`, and `format:check` -> `docs/DEVELOPMENT.md` Section 2
 *        includes `site-worker/` and `site-worker/**\/*.js`.
 *     5. `index.html` `#navLinks` labels `about.html` as `About` ->
 *        `docs/DEVELOPMENT.md` header boilerplate matches that label.
 *     6. `assets/js/main.js` `addToCartHTML()` and `cardHTML()` render no
 *        Etsy listing link -> `docs/DEVELOPMENT.md` does not claim product cards
 *        render `"or view the listing on Etsy"` links.
 *     7. `workers/state/orders.js` (`REORDERABLE_KINDS`) and
 *        `assets/js/orders-reorder.js` (`cartLinesFor`, `rebuildBundleCartLine`,
 *        `rebuildCustomBoxCartLine`) reorder custom boxes and gift sets ->
 *        `docs/DEVELOPMENT.md` documents kit reorder support while skipping
 *        gift cards and unavailable options.
 *     8. `_redirects` permanently redirects `/order-status.html` and
 *        `/order-status` to `/orders.html` with 301 -> `docs/EDITING-GUIDE.md`
 *        does not claim the Your Orders switch hides links on a separate
 *        `order-status` page.
 */
function checkGuidesContractParity(root, { ok, fail }) {
  const analyticsDocPath = "docs/ANALYTICS.md";
  const devDocPath = "docs/DEVELOPMENT.md";
  const setupDocPath = "docs/SETUP-GUIDE.md";
  const editingDocPath = "docs/EDITING-GUIDE.md";
  const adminConfigPath = "admin/config.yml";
  const siteWorkerPath = "site-worker/index.js";
  const analyticsProxyPath = "scripts/lib/analytics-proxy.js";
  const workerAnalyticsPath = "workers/routes/analytics.js";
  const checkoutPath = "workers/checkout.js";
  const checkoutDiscountsPath = "workers/routes/checkout-discounts.js";
  const pkgPath = "package.json";
  const indexHtmlPath = "index.html";
  const mainJsPath = "assets/js/main.js";
  const productCardGridJsPath = "assets/js/product-card-grid.js";
  const ordersStatePath = "workers/state/orders.js";
  const ordersJsPath = "assets/js/orders-reorder.js";
  const redirectsPath = "_redirects";

  const analyticsDoc = readRel(root, analyticsDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  const setupDoc = readRel(root, setupDocPath, { fail });
  const editingDoc = readRel(root, editingDocPath, { fail });
  const adminConfigSrc = readRel(root, adminConfigPath, { fail });
  const siteWorkerSrc = readRel(root, siteWorkerPath, { fail });
  const analyticsProxySrc = readRel(root, analyticsProxyPath, { fail });
  const workerAnalyticsSrc = readRel(root, workerAnalyticsPath, { fail });
  const checkoutSrc = readRel(root, checkoutPath, { fail });
  const checkoutDiscountsSrc = readRel(root, checkoutDiscountsPath, { fail });
  const pkgRaw = readRel(root, pkgPath, { fail });
  const indexHtmlSrc = readRel(root, indexHtmlPath, { fail });
  const mainJsSrc = readRel(root, mainJsPath, { fail });
  const productCardGridJsSrc = readRel(root, productCardGridJsPath, { fail });
  const ordersStateSrc = readRel(root, ordersStatePath, { fail });
  const ordersJsSrc = readRel(root, ordersJsPath, { fail });
  const redirectsSrc = readRel(root, redirectsPath, { fail });

  if (
    analyticsDoc === null ||
    devDoc === null ||
    setupDoc === null ||
    editingDoc === null ||
    adminConfigSrc === null ||
    siteWorkerSrc === null ||
    analyticsProxySrc === null ||
    workerAnalyticsSrc === null ||
    checkoutSrc === null ||
    checkoutDiscountsSrc === null ||
    pkgRaw === null ||
    indexHtmlSrc === null ||
    mainJsSrc === null ||
    productCardGridJsSrc === null ||
    ordersStateSrc === null ||
    ordersJsSrc === null ||
    redirectsSrc === null
  ) {
    return;
  }

  let extractionFailed = false;

  // 1) Non-vacuous extraction: umamiWebsiteId widget: hidden in admin/config.yml
  const umamiFieldMatch = /\bname:\s*umamiWebsiteId\b/.exec(adminConfigSrc);
  const umamiOpenIdx = umamiFieldMatch
    ? adminConfigSrc.lastIndexOf("{", umamiFieldMatch.index)
    : -1;
  const umamiBlock =
    umamiOpenIdx !== -1 ? extractBalancedBlock(adminConfigSrc, umamiOpenIdx, "{", "}") : null;
  const umamiWidgetMatch = umamiBlock ? /\bwidget:\s*(\w+)/.exec(umamiBlock) : null;
  if (!umamiBlock || !umamiWidgetMatch || umamiWidgetMatch[1] !== "hidden") {
    fail(
      `Guides contract parity (${adminConfigPath} -> ${analyticsDocPath})`,
      `could not extract umamiWebsiteId with widget: hidden from ${adminConfigPath}`
    );
    extractionFailed = true;
  }

  // 2) Non-vacuous extraction: /porch-light/script.js cacheTtl & Cache-Control in site-worker/index.js
  const siteWorkerCode = stripJsComments(siteWorkerSrc);
  const cacheTtlMatch = /\bcacheTtl\s*:\s*(\d+)/.exec(siteWorkerCode);
  const maxAgeMatch =
    /headers\.set\(\s*["']Cache-Control["']\s*,\s*["']public,\s*max-age=(\d+)["']\s*\)/.exec(
      siteWorkerCode
    );
  const cacheTtl = cacheTtlMatch ? Number(cacheTtlMatch[1]) : 0;
  const maxAge = maxAgeMatch ? Number(maxAgeMatch[1]) : 0;
  const cacheHours = cacheTtl > 0 && cacheTtl % 3600 === 0 ? cacheTtl / 3600 : 0;
  if (!cacheTtl || !maxAge || cacheTtl !== maxAge || !cacheHours) {
    fail(
      `Guides contract parity (${siteWorkerPath} -> ${analyticsDocPath})`,
      `could not extract matching cacheTtl and Cache-Control max-age from ${siteWorkerPath}`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous extraction: UMAMI_SEND_URL across all three analytics files
  const proxyCode = stripJsComments(analyticsProxySrc);
  const workerAnalyticsCode = stripJsComments(workerAnalyticsSrc);
  const proxySendOriginMatch = /\bUMAMI_SEND_ORIGIN\s*=\s*["']([^"']+)["']/.exec(proxyCode);
  const proxySendUrlMatch = /\bUMAMI_SEND_URL\s*=\s*([^;\n]+)/.exec(proxyCode);
  const siteWorkerSendUrlMatch = /\bUMAMI_SEND_URL\s*=\s*["']([^"']+)["']/.exec(siteWorkerCode);
  const workerSendUrlMatch = /\bUMAMI_SEND_URL\s*=\s*["']([^"']+)["']/.exec(workerAnalyticsCode);
  if (!proxySendOriginMatch || !proxySendUrlMatch) {
    fail(
      `Guides contract parity (${analyticsProxyPath} -> ${analyticsDocPath})`,
      `could not extract UMAMI_SEND_ORIGIN / UMAMI_SEND_URL from ${analyticsProxyPath}`
    );
    extractionFailed = true;
  }
  if (!siteWorkerSendUrlMatch) {
    fail(
      `Guides contract parity (${siteWorkerPath} -> ${analyticsDocPath})`,
      `could not extract UMAMI_SEND_URL from ${siteWorkerPath}`
    );
    extractionFailed = true;
  }
  if (!workerSendUrlMatch) {
    fail(
      `Guides contract parity (${workerAnalyticsPath} -> ${analyticsDocPath})`,
      `could not extract UMAMI_SEND_URL from ${workerAnalyticsPath}`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous extraction: package.json lint, format, and format:check include site-worker
  let lintCmd;
  let formatCmd;
  let formatCheckCmd;
  try {
    const pkg = JSON.parse(pkgRaw);
    lintCmd = pkg && pkg.scripts && typeof pkg.scripts.lint === "string" ? pkg.scripts.lint : "";
    formatCmd =
      pkg && pkg.scripts && typeof pkg.scripts.format === "string" ? pkg.scripts.format : "";
    formatCheckCmd =
      pkg && pkg.scripts && typeof pkg.scripts["format:check"] === "string"
        ? pkg.scripts["format:check"]
        : "";
  } catch (err) {
    fail(
      `Guides contract parity (${pkgPath} -> ${devDocPath})`,
      `invalid JSON in ${pkgPath}: ${err.message}`
    );
    return;
  }
  if (
    !lintCmd.includes("site-worker") ||
    !formatCmd.includes("site-worker/**/*.js") ||
    !formatCheckCmd.includes("site-worker/**/*.js")
  ) {
    fail(
      `Guides contract parity (${pkgPath} -> ${devDocPath})`,
      `could not verify site-worker / site-worker/**/*.js scope across lint, format, and format:check in ${pkgPath}`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous extraction: about.html nav label in index.html
  const navUlMatch = /<ul\b[^>]*\bid=["']navLinks["'][^>]*>([\s\S]*?)<\/ul>/i.exec(indexHtmlSrc);
  const aboutLinkMatch = navUlMatch
    ? /<a\b[^>]*\bhref=["']about\.html["'][^>]*>([^<]+)<\/a>/i.exec(navUlMatch[1])
    : null;
  const aboutNavLabel = aboutLinkMatch ? aboutLinkMatch[1].trim() : "";
  if (!aboutNavLabel) {
    fail(
      `Guides contract parity (${indexHtmlPath} -> ${devDocPath})`,
      `could not extract about.html label inside #navLinks in ${indexHtmlPath}`
    );
    extractionFailed = true;
  }

  // 6) Non-vacuous extraction: addToCartHTML in assets/js/main.js and cardHTML in assets/js/product-card-grid.js render no Etsy listing link
  const mainJsCode = stripJsComments(mainJsSrc);
  const cardHelpersFull = path.join(root, "assets/js/product-card-helpers.js");
  const addToCartSrcCode = fs.existsSync(cardHelpersFull)
    ? stripJsComments(fs.readFileSync(cardHelpersFull, "utf8"))
    : mainJsCode;
  const productCardGridJsCode = stripJsComments(productCardGridJsSrc);
  const addToCartMatch = /\bfunction\s+addToCartHTML\s*\([^)]*\)\s*\{/.exec(addToCartSrcCode);
  const addToCartBody = addToCartMatch
    ? extractBalancedBlock(
        addToCartSrcCode,
        addToCartMatch.index + addToCartMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  const cardHtmlMatch = /\bfunction\s+cardHTML\s*\([^)]*\)\s*\{/.exec(productCardGridJsCode);
  const cardHtmlBody = cardHtmlMatch
    ? extractBalancedBlock(
        productCardGridJsCode,
        cardHtmlMatch.index + cardHtmlMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (!addToCartBody || !cardHtmlBody) {
    fail(
      `Guides contract parity (${mainJsPath}, ${productCardGridJsPath} -> ${devDocPath})`,
      `could not extract addToCartHTML() from ${mainJsPath} and cardHTML() from ${productCardGridJsPath}`
    );
    extractionFailed = true;
  }
  if (/\bfunction\s+cardHTML\s*\(/.test(mainJsCode)) {
    fail(
      `Guides contract parity (${mainJsPath}, ${productCardGridJsPath} -> ${devDocPath})`,
      `unexpected function cardHTML() in ${mainJsPath} (expected in ${productCardGridJsPath})`
    );
    extractionFailed = true;
  }

  // 6b) Non-vacuous extraction: workers/checkout.js never sets allow_promotion_codes; checkout-discounts.js enforces enablePromoCodes
  const cleanCheckoutCode = stripJsComments(checkoutSrc);
  if (/\ballow_promotion_codes\b/.test(cleanCheckoutCode)) {
    fail(
      `Guides contract parity (${checkoutPath} -> ${devDocPath}, ${setupDocPath}, ${editingDocPath})`,
      `unexpected "allow_promotion_codes" found in ${checkoutPath}; update guides and parity check if Stripe hosted promo codes were intentionally re-enabled`
    );
    extractionFailed = true;
  }
  const cleanCheckoutDiscountsCode = stripJsComments(checkoutDiscountsSrc);
  if (
    !/\benablePromoCodes\b/.test(cleanCheckoutDiscountsCode) ||
    !/refuse\(\s*["']disabled["']/.test(cleanCheckoutDiscountsCode)
  ) {
    fail(
      `Guides contract parity (${checkoutDiscountsPath} -> ${devDocPath}, ${setupDocPath}, ${editingDocPath})`,
      `could not extract enablePromoCodes disabled-switch refusal in ${checkoutDiscountsPath}`
    );
    extractionFailed = true;
  }
  const cardsRenderEtsyLink =
    (addToCartBody && /on\s+Etsy|etsyUrl/i.test(addToCartBody)) ||
    (cardHtmlBody && /on\s+Etsy|etsyUrl/i.test(cardHtmlBody));

  // 7) Non-vacuous extraction: REORDERABLE_KINDS in workers/state/orders.js and kit rebuilders in assets/js/orders-reorder.js
  const ordersStateCode = stripJsComments(ordersStateSrc);
  const reorderKindsMatch = /\bREORDERABLE_KINDS\s*=\s*(\[[^\]]+\])/.exec(ordersStateCode);
  const reorderKinds = reorderKindsMatch
    ? [...reorderKindsMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1])
    : [];
  if (!reorderKinds.includes("gift-set") || !reorderKinds.includes("custom-box")) {
    fail(
      `Guides contract parity (${ordersStatePath} -> ${devDocPath})`,
      `could not extract REORDERABLE_KINDS including "gift-set" and "custom-box" from ${ordersStatePath}`
    );
    extractionFailed = true;
  }

  const ordersJsCode = stripJsComments(ordersJsSrc);
  const rebuildBundleMatch = /\bfunction\s+rebuildBundleCartLine\s*\([^)]*\)\s*\{/.exec(
    ordersJsCode
  );
  const rebuildBoxMatch = /\bfunction\s+rebuildCustomBoxCartLine\s*\([^)]*\)\s*\{/.exec(
    ordersJsCode
  );
  const cartLinesForMatch = /\bfunction\s+cartLinesFor\s*\([^)]*\)\s*\{/.exec(ordersJsCode);
  const cartLinesForBody = cartLinesForMatch
    ? extractBalancedBlock(
        ordersJsCode,
        cartLinesForMatch.index + cartLinesForMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  if (
    !rebuildBundleMatch ||
    !rebuildBoxMatch ||
    !cartLinesForBody ||
    !cartLinesForBody.includes("rebuildBundleCartLine(") ||
    !cartLinesForBody.includes("rebuildCustomBoxCartLine(")
  ) {
    fail(
      `Guides contract parity (${ordersJsPath} -> ${devDocPath})`,
      `could not extract cartLinesFor() calling rebuildBundleCartLine() and rebuildCustomBoxCartLine() from ${ordersJsPath}`
    );
    extractionFailed = true;
  }

  // 8) Non-vacuous extraction: /order-status(.html) 301 redirects in _redirects
  const hasOrderStatusHtmlRedirect = /^\/order-status\.html\s+\/orders\.html\s+301\b/m.test(
    redirectsSrc
  );
  const hasOrderStatusRedirect = /^\/order-status\s+\/orders\.html\s+301\b/m.test(redirectsSrc);
  if (!hasOrderStatusHtmlRedirect || !hasOrderStatusRedirect) {
    fail(
      `Guides contract parity (${redirectsPath} -> ${editingDocPath})`,
      `could not extract 301 redirects for /order-status.html and /order-status -> /orders.html from ${redirectsPath}`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // --- Contract 1: docs/ANALYTICS.md umamiWebsiteId hidden in /admin ---
  const analyticsIntro = extractMarkdownSection(analyticsDoc, /^#\s+/m, /^##\s+0\./m) || "";
  const analyticsIntroNorm = analyticsIntro.replace(/\s+/g, " ");
  const staleAdminEditableMatch =
    /\/admin\b[^.\n]{0,40}Site\s+Settings[^.\n]{0,40}umamiWebsiteId/i.exec(analyticsIntroNorm);
  if (staleAdminEditableMatch) {
    fail(
      `Guides contract parity (${adminConfigPath} -> ${analyticsDocPath})`,
      `stale editable-in-CMS claim "${staleAdminEditableMatch[0]}" in ${analyticsDocPath} contradicts widget: hidden for umamiWebsiteId in ${adminConfigPath}`
    );
    hadFailure = true;
  }
  if (!/\bwidget:\s*hidden\b|hidden\s+in\s+`?\/admin`?/i.test(analyticsIntroNorm)) {
    fail(
      `Guides contract parity (${adminConfigPath} -> ${analyticsDocPath})`,
      `missing hidden-in-/admin note for "umamiWebsiteId" in ${analyticsDocPath} (declared widget: hidden in ${adminConfigPath})`
    );
    hadFailure = true;
  }

  // --- Contract 2: docs/ANALYTICS.md 1-hour /porch-light/script.js cache TTL ---
  const analyticsSec0 = extractMarkdownSection(analyticsDoc, /^##\s+0\./m, /^##\s+1\./m) || "";
  const analyticsSec0Norm = analyticsSec0.replace(/\s+/g, " ");
  const staleCacheMatch = /\b24-hour\s+disk-cache\b/i.exec(analyticsSec0Norm);
  if (staleCacheMatch) {
    fail(
      `Guides contract parity (${siteWorkerPath} -> ${analyticsDocPath})`,
      `stale cache TTL "${staleCacheMatch[0]}" in ${analyticsDocPath} contradicts max-age=${maxAge} (${cacheHours}-hour) in ${siteWorkerPath}`
    );
    hadFailure = true;
  }
  const expectedCacheToken = `${cacheHours}-hour`;
  const expectedMaxAgeToken = `max-age=${maxAge}`;
  if (
    !analyticsSec0Norm.includes(expectedCacheToken) ||
    !analyticsSec0Norm.includes(expectedMaxAgeToken)
  ) {
    fail(
      `Guides contract parity (${siteWorkerPath} -> ${analyticsDocPath})`,
      `missing "${expectedCacheToken}" / "${expectedMaxAgeToken}" cache TTL in ${analyticsDocPath} (live contract in ${siteWorkerPath})`
    );
    hadFailure = true;
  }

  // --- Contract 3: docs/ANALYTICS.md three-file Umami host migration ---
  const hostMoveSection =
    extractMarkdownSection(
      analyticsDoc,
      /^\d+\.\s+\*\*Has Umami moved its collection host again\?\*\*/m,
      /^\d+\.\s+\*\*Is `\/porch-light\/api\/send`/m
    ) || "";
  const hostMoveNorm = hostMoveSection.replace(/\s+/g, " ");
  const staleBothFilesMatch = /\bupdate\s+\*\*both\*\*/i.exec(hostMoveNorm);
  if (staleBothFilesMatch) {
    fail(
      `Guides contract parity (${analyticsProxyPath}, ${siteWorkerPath}, ${workerAnalyticsPath} -> ${analyticsDocPath})`,
      `stale two-file claim "${staleBothFilesMatch[0]}" in ${analyticsDocPath} omits ${workerAnalyticsPath}`
    );
    hadFailure = true;
  }
  for (const requiredFile of [analyticsProxyPath, siteWorkerPath, workerAnalyticsPath]) {
    if (!hostMoveNorm.includes(requiredFile)) {
      fail(
        `Guides contract parity (${requiredFile} -> ${analyticsDocPath})`,
        `missing required host-migration file "${requiredFile}" in ${analyticsDocPath} (defines UMAMI_SEND_URL in ${requiredFile})`
      );
      hadFailure = true;
    }
  }
  if (!hostMoveNorm.includes("UMAMI_SEND_URL")) {
    fail(
      `Guides contract parity (${workerAnalyticsPath} -> ${analyticsDocPath})`,
      `missing required token "UMAMI_SEND_URL" in Umami host-migration runbook of ${analyticsDocPath} (defined in ${workerAnalyticsPath})`
    );
    hadFailure = true;
  }

  // --- Contract 4: docs/DEVELOPMENT.md site-worker lint/format scope ---
  const devSec2 = extractMarkdownSection(devDoc, /^##\s+2\./m, /^##\s+3\./m) || "";
  const lintLineMatch = /^npm run lint\b.*$/m.exec(devSec2);
  if (!lintLineMatch || !lintLineMatch[0].includes("site-worker/")) {
    fail(
      `Guides contract parity (${pkgPath} -> ${devDocPath})`,
      `missing "site-worker/" in npm run lint scope in ${devDocPath} Section 2 (live lint script in ${pkgPath})`
    );
    hadFailure = true;
  }
  if (!devSec2.includes("site-worker/**/*.js")) {
    fail(
      `Guides contract parity (${pkgPath} -> ${devDocPath})`,
      `missing "site-worker/**/*.js" in Prettier format scope in ${devDocPath} Section 2 (live format scripts in ${pkgPath})`
    );
    hadFailure = true;
  }

  // --- Contract 5: docs/DEVELOPMENT.md header nav boilerplate about.html label ---
  const devNavUlMatch = /<ul\b[^>]*\bid=["']navLinks["'][^>]*>([\s\S]*?)<\/ul>/i.exec(devDoc);
  const devAboutLinkMatch = devNavUlMatch
    ? /<a\b[^>]*\bhref=["']about\.html["'][^>]*>([^<]+)<\/a>/i.exec(devNavUlMatch[1])
    : null;
  const devAboutLabel = devAboutLinkMatch ? devAboutLinkMatch[1].trim() : "";
  if (devAboutLabel !== aboutNavLabel) {
    fail(
      `Guides contract parity (${indexHtmlPath} -> ${devDocPath})`,
      `header nav boilerplate about.html label "${devAboutLabel || "missing"}" in ${devDocPath} contradicts "${aboutNavLabel}" in ${indexHtmlPath}`
    );
    hadFailure = true;
  }

  // --- Contract 6: docs/DEVELOPMENT.md no product-card Etsy listing links & cardHTML() module attribution ---
  const devDocNorm = devDoc.replace(/\s+/g, " ");
  if (!cardsRenderEtsyLink) {
    const staleEtsyLinkMatch =
      /or\s+view\s+the\s+listing\s+on\s+Etsy(?:\s*↗)?|direct\s+listing\s+link\s+on\s+every\s+product/i.exec(
        devDocNorm
      );
    if (staleEtsyLinkMatch) {
      fail(
        `Guides contract parity (${mainJsPath}, ${productCardGridJsPath} -> ${devDocPath})`,
        `stale product-card Etsy link claim "${staleEtsyLinkMatch[0]}" in ${devDocPath} contradicts addToCartHTML() in ${mainJsPath} and cardHTML() in ${productCardGridJsPath}`
      );
      hadFailure = true;
    }
  }
  const staleCardHtmlMainMatch = /`?cardHTML\(\)`?\s+in\s+`?(?:assets\/js\/)?main\.js`?/i.exec(
    devDocNorm
  );
  if (staleCardHtmlMainMatch) {
    fail(
      `Guides contract parity (${productCardGridJsPath} -> ${devDocPath})`,
      `stale cardHTML() attribution "${staleCardHtmlMainMatch[0]}" in ${devDocPath} contradicts ${productCardGridJsPath}`
    );
    hadFailure = true;
  }
  if (!devDoc.includes(productCardGridJsPath)) {
    fail(
      `Guides contract parity (${productCardGridJsPath} -> ${devDocPath})`,
      `missing "${productCardGridJsPath}" attribution for cardHTML() in ${devDocPath}`
    );
    hadFailure = true;
  }

  // --- Contract 6b: No allow_promotion_codes or Stripe hosted promo field claims across guides ---
  const staleHostedPromoRe =
    /\ballow_promotion_codes\b|Stripe(?:'|’)?s\s+own\s+code\s+field[^\n.]*(?:still\s+works|keeps?\s+working|is\s+off\s+for\s+that\s+checkout)/i;
  for (const [guidePath, guideContent] of [
    [devDocPath, devDoc],
    [setupDocPath, setupDoc],
    [editingDocPath, editingDoc]
  ]) {
    const stalePromoMatch = staleHostedPromoRe.exec(guideContent.replace(/\s+/g, " "));
    if (stalePromoMatch) {
      fail(
        `Guides contract parity (${checkoutPath}, ${checkoutDiscountsPath} -> ${guidePath})`,
        `stale Stripe hosted promo field claim "${stalePromoMatch[0]}" in ${guidePath} contradicts ${checkoutPath} (no allow_promotion_codes) and ${checkoutDiscountsPath}`
      );
      hadFailure = true;
    }
  }
  for (const [guidePath, guideContent] of [
    [devDocPath, devDoc],
    [setupDocPath, setupDoc]
  ]) {
    if (!guideContent.includes(checkoutDiscountsPath)) {
      fail(
        `Guides contract parity (${checkoutDiscountsPath} -> ${guidePath})`,
        `missing "${checkoutDiscountsPath}" promo validation reference in ${guidePath}`
      );
      hadFailure = true;
    }
  }

  // --- Contract 7: docs/DEVELOPMENT.md orders.html Reorder kit support ---
  const reorderSection =
    extractMarkdownSection(
      devDoc,
      /^\d+\.\s+\*\*Reorder\*\*/m,
      /^\*\*Where the data lives\.\*\*/m
    ) || "";
  const reorderNorm = reorderSection.replace(/\s+/g, " ");
  const staleKitSkipMatch =
    /build-your-own\s+boxes\s+and\s+gift\s+sets[^.]{0,80}not\s+re-added/i.exec(reorderNorm);
  if (staleKitSkipMatch) {
    fail(
      `Guides contract parity (${ordersStatePath}, ${ordersJsPath} -> ${devDocPath})`,
      `stale kit-reorder claim "${staleKitSkipMatch[0]}" in ${devDocPath} contradicts REORDERABLE_KINDS in ${ordersStatePath} and cartLinesFor() in ${ordersJsPath}`
    );
    hadFailure = true;
  }
  if (!/custom[\s-]box(?:es)?/i.test(reorderNorm) || !/gift[\s-]sets?/i.test(reorderNorm)) {
    fail(
      `Guides contract parity (${ordersStatePath}, ${ordersJsPath} -> ${devDocPath})`,
      `missing custom-box / gift-set reorder documentation in ${devDocPath} (live support in ${ordersStatePath} and ${ordersJsPath})`
    );
    hadFailure = true;
  }

  // --- Contract 8: docs/EDITING-GUIDE.md retired order-status page switch claim ---
  const yourOrdersSwitchSection =
    extractMarkdownSection(
      editingDoc,
      /^\*\*One switch \(Site Settings → Switches & branding → Shop · Show the Your Orders/m,
      /^\*\*Points:\*\*/m
    ) || "";
  const yourOrdersSwitchNorm = yourOrdersSwitchSection.replace(/\s+/g, " ");
  const staleOrderStatusSwitchMatch = /\border-status\s+page\b/i.exec(yourOrdersSwitchNorm);
  if (staleOrderStatusSwitchMatch) {
    fail(
      `Guides contract parity (${redirectsPath} -> ${editingDocPath})`,
      `stale retired page reference "${staleOrderStatusSwitchMatch[0]}" in Your Orders switch note of ${editingDocPath} contradicts 301 redirect to /orders.html in ${redirectsPath}`
    );
    hadFailure = true;
  }
  if (
    !/\bfooter\b/i.test(yourOrdersSwitchNorm) ||
    !/\bthank-you\s+page\b/i.test(yourOrdersSwitchNorm)
  ) {
    fail(
      `Guides contract parity (${redirectsPath} -> ${editingDocPath})`,
      `missing active Your Orders switch locations ("footer", "thank-you page") in ${editingDocPath} (verified against ${redirectsPath})`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Guides contract parity: ${analyticsDocPath}, ${devDocPath}, and ${editingDocPath} match hidden umamiWebsiteId (${adminConfigPath}), ${cacheHours}-hour /porch-light/script.js cache (${siteWorkerPath}), 3-file Umami host migration (${analyticsProxyPath}, ${siteWorkerPath}, ${workerAnalyticsPath}), site-worker lint/format scope (${pkgPath}), "${aboutNavLabel}" nav label (${indexHtmlPath}), cardHTML/addToCartHTML without Etsy links (${mainJsPath}), kit reorder support (${ordersStatePath}, ${ordersJsPath}), and retired /order-status redirect (${redirectsPath})`
    );
  }
}

/**
 * 39. Deploy and CI docs parity: verifies that `workers/README.md`,
 *     `docs/SETUP-GUIDE.md`, `TEST_INFRA.md`, `AGENTS.md`, and `docs/TODO.md`
 *     stay synchronized with live deploy/CI contracts in:
 *     - `.github/workflows/deploy.yml` (`QA checks`, `cloudflare/wrangler-action`,
 *       `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `workers`, `cms-auth`)
 *     - `.github/workflows/claims-review.yml` (`LLM_PROVIDER: vertex`,
 *       `VERTEX_API_KEY`, `GEMINI_API_KEY`, non-zero exit on unexpected status
 *       or missing `$SUMMARY_JSON`, no `|| true`)
 *     - `.github/workflows/search-enrich.yml` (Cloudflare secrets,
 *       `scripts/deploy-site.js --build-only`, `cloudflare/wrangler-action`)
 *     - `.github/workflows/daily-build-hook.yml` (workflow `name:`)
 *     - `scripts/run-unit-tests.js` (`HEAVY_FIRST` parallel pool vs. sequential
 *       `FIXED_GATES`)
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkDeployAndCiDocsParity(root, { ok, fail }) {
  const deployWorkflowPath = ".github/workflows/deploy.yml";
  const claimsWorkflowPath = ".github/workflows/claims-review.yml";
  const searchEnrichWorkflowPath = ".github/workflows/search-enrich.yml";
  const dailyHookWorkflowPath = ".github/workflows/daily-build-hook.yml";
  const runUnitPath = "scripts/run-unit-tests.js";
  const workersWranglerPath = "workers/wrangler.toml";

  const workersReadmePath = "workers/README.md";
  const setupGuidePath = "docs/SETUP-GUIDE.md";
  const testInfraPath = "TEST_INFRA.md";
  const agentsPath = "AGENTS.md";
  const todoPath = "docs/TODO.md";

  const deployWorkflowSrc = readRel(root, deployWorkflowPath, { fail });
  const claimsWorkflowSrc = readRel(root, claimsWorkflowPath, { fail });
  const searchEnrichWorkflowSrc = readRel(root, searchEnrichWorkflowPath, { fail });
  const dailyHookWorkflowSrc = readRel(root, dailyHookWorkflowPath, { fail });
  const runUnitSrc = readRel(root, runUnitPath, { fail });
  const workersWranglerSrc = readRel(root, workersWranglerPath, { fail });

  const workersReadmeDoc = readRel(root, workersReadmePath, { fail });
  const setupGuideDoc = readRel(root, setupGuidePath, { fail });
  const testInfraDoc = readRel(root, testInfraPath, { fail });
  const agentsDoc = readRel(root, agentsPath, { fail });
  const todoDoc = readRel(root, todoPath, { fail });

  if (
    deployWorkflowSrc === null ||
    claimsWorkflowSrc === null ||
    searchEnrichWorkflowSrc === null ||
    dailyHookWorkflowSrc === null ||
    runUnitSrc === null ||
    workersWranglerSrc === null ||
    workersReadmeDoc === null ||
    setupGuideDoc === null ||
    testInfraDoc === null ||
    agentsDoc === null ||
    todoDoc === null
  ) {
    return;
  }

  function extractStringArrayConst(cleanSrc, constName) {
    const declRe = new RegExp(`\\bconst\\s+${constName}\\s*=\\s*\\[`);
    const match = declRe.exec(cleanSrc);
    if (!match) return [];
    const openIdx = match.index + match[0].length - 1;
    const block = extractBalancedBlock(cleanSrc, openIdx, "[", "]");
    if (!block) return [];
    return [...block.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  }

  let extractionFailed = false;

  // 1) Non-vacuous extraction: .github/workflows/deploy.yml
  const qaWorkflowMatch = /workflows:\s*\[\s*["']([^"']+)["']\s*\]/.exec(deployWorkflowSrc);
  const qaWorkflowName = qaWorkflowMatch ? qaWorkflowMatch[1].trim() : "";
  if (!qaWorkflowName) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath})`,
      `could not extract workflow_run workflows name from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }
  const deployActionMatch = /uses:\s*(cloudflare\/wrangler-action)@/.exec(deployWorkflowSrc);
  const wranglerAction = deployActionMatch ? deployActionMatch[1] : "";
  if (!wranglerAction) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath})`,
      `could not extract cloudflare/wrangler-action step from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }
  const deploySecrets = new Set(
    [...deployWorkflowSrc.matchAll(/secrets\.(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID)\b/g)].map(
      (m) => m[1]
    )
  );
  if (!deploySecrets.has("CLOUDFLARE_API_TOKEN") || !deploySecrets.has("CLOUDFLARE_ACCOUNT_ID")) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath})`,
      `could not extract CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID secrets from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }
  const deployWorkingDirs = new Set(
    [...deployWorkflowSrc.matchAll(/workingDirectory:\s*([a-zA-Z0-9._/-]+)/g)].map((m) => m[1])
  );
  if (!deployWorkingDirs.has("workers") || !deployWorkingDirs.has("cms-auth")) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath})`,
      `could not extract workers and cms-auth workingDirectory targets from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }

  const deployRunsD1Migrate = deployWorkflowSrc.includes("--migrate-d1-only");
  const workerHasZoneRoutes = /^\s*routes\s*=\s*\[/m.test(workersWranglerSrc);
  if (!deployRunsD1Migrate || !workerHasZoneRoutes) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath}, ${workersWranglerPath})`,
      `could not extract D1 migration (--migrate-d1-only) from ${deployWorkflowPath} and zone routes from ${workersWranglerPath}`
    );
    extractionFailed = true;
  }
  const deployEnvMatch = /^\s*environment:\s*([a-zA-Z0-9_-]+)\s*$/m.exec(deployWorkflowSrc);
  const deployEnvName = deployEnvMatch ? deployEnvMatch[1].trim() : "";
  if (!deployEnvName) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath})`,
      `could not extract deployment environment name from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }

  // 2) Non-vacuous extraction: .github/workflows/claims-review.yml
  const llmProviderMatch = /^\s*LLM_PROVIDER:\s*([a-zA-Z0-9_-]+)\s*$/m.exec(claimsWorkflowSrc);
  const llmProvider = llmProviderMatch ? llmProviderMatch[1].trim() : "";
  if (!llmProvider) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath})`,
      `could not extract LLM_PROVIDER from ${claimsWorkflowPath}`
    );
    extractionFailed = true;
  }
  const llmThinkingMatch = /^\s*LLM_THINKING:\s*([a-zA-Z0-9_-]+)\s*$/m.exec(claimsWorkflowSrc);
  const llmThinking = llmThinkingMatch ? llmThinkingMatch[1].trim() : "";
  if (!llmThinking) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath})`,
      `could not extract LLM_THINKING from ${claimsWorkflowPath}`
    );
    extractionFailed = true;
  }
  const primarySecretMatch = /VERTEX_API_KEY:\s*\$\{\{\s*secrets\.(VERTEX_API_KEY)\s*\}\}/.exec(
    claimsWorkflowSrc
  );
  const primarySecret = primarySecretMatch ? primarySecretMatch[1] : "";
  if (!primarySecret) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath})`,
      `could not extract VERTEX_API_KEY secret from ${claimsWorkflowPath}`
    );
    extractionFailed = true;
  }
  const fallbackSecretMatch = /GEMINI_API_KEY:\s*\$\{\{\s*secrets\.(GEMINI_API_KEY)\s*\}\}/.exec(
    claimsWorkflowSrc
  );
  const fallbackSecret = fallbackSecretMatch ? fallbackSecretMatch[1] : "";
  if (!fallbackSecret) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath})`,
      `could not extract GEMINI_API_KEY secret from ${claimsWorkflowPath}`
    );
    extractionFailed = true;
  }
  const hasStrictExitGuard =
    /\[\s*"\$STATUS"\s+-ne\s+0\s*\]\s*&&\s*\[\s*"\$STATUS"\s+-ne\s+1\s*\]/.test(
      claimsWorkflowSrc
    ) && /\[\s*!\s+-f\s+"\$SUMMARY_JSON"\s*\]/.test(claimsWorkflowSrc);
  if (!hasStrictExitGuard) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath})`,
      `could not extract strict $STATUS (0/1) and $SUMMARY_JSON exit guard from ${claimsWorkflowPath}`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous extraction: .github/workflows/search-enrich.yml -> deploy.yml
  const searchEnrichDispatchesDeploy = searchEnrichWorkflowSrc.includes(
    "gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=false -f notify_indexnow=false"
  );
  const searchEnrichHasNoWrangler =
    !searchEnrichWorkflowSrc.includes("cloudflare/wrangler-action") &&
    !searchEnrichWorkflowSrc.includes("CLOUDFLARE_API_TOKEN");
  const searchEnrichAction = wranglerAction;
  const deployHasBuildAndVerify =
    deployWorkflowSrc.includes("scripts/deploy-site.js --build-only") &&
    deployWorkflowSrc.includes("scripts/deploy-site.js --verify-only");
  if (
    !searchEnrichDispatchesDeploy ||
    !searchEnrichHasNoWrangler ||
    !searchEnrichAction ||
    !deployHasBuildAndVerify
  ) {
    fail(
      `Deploy and CI docs parity (${searchEnrichWorkflowPath})`,
      `could not extract Cloudflare deploy dispatch contract (gh workflow run deploy.yml --ref main without direct wrangler/Cloudflare secrets in ${searchEnrichWorkflowPath}, scripts/deploy-site.js --build-only/--verify-only, cloudflare/wrangler-action in ${deployWorkflowPath})`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous extraction: .github/workflows/daily-build-hook.yml
  const dailyHookNameMatch = /^name:\s*(.+?)\s*$/m.exec(dailyHookWorkflowSrc);
  const dailyHookName = dailyHookNameMatch ? dailyHookNameMatch[1].trim() : "";
  const dailyHookDispatchesDeploy = dailyHookWorkflowSrc.includes("gh workflow run deploy.yml");
  if (!dailyHookName || !dailyHookDispatchesDeploy) {
    fail(
      `Deploy and CI docs parity (${dailyHookWorkflowPath})`,
      `could not extract workflow name and gh workflow run deploy.yml dispatch from ${dailyHookWorkflowPath}`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous extraction: scripts/run-unit-tests.js
  const cleanRunUnitSrc = stripJsComments(runUnitSrc);
  const fixedGates = extractStringArrayConst(cleanRunUnitSrc, "FIXED_GATES");
  const heavyFirst = extractStringArrayConst(cleanRunUnitSrc, "HEAVY_FIRST");
  if (fixedGates.length === 0 || heavyFirst.length === 0) {
    fail(
      `Deploy and CI docs parity (${runUnitPath})`,
      `could not extract non-empty FIXED_GATES (${fixedGates.length}) and HEAVY_FIRST (${heavyFirst.length}) arrays from ${runUnitPath}`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // --- Doc 1: workers/README.md (deploy.yml + wrangler-action vs Workers Builds) ---
  const deployingSection =
    extractMarkdownSection(
      workersReadmeDoc,
      /^## Deploying `checkout\.js`/m,
      /^## Sign-in Worker\b/m
    ) || "";
  const requiredWorkersTokens = [
    { token: deployWorkflowPath, source: deployWorkflowPath },
    { token: wranglerAction, source: deployWorkflowPath },
    { token: qaWorkflowName, source: deployWorkflowPath }
  ];
  for (const { token, source } of requiredWorkersTokens) {
    if (!deployingSection.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${workersReadmePath})`,
        `missing required token "${token}" in Deploying section of ${workersReadmePath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }
  const retiredWorkersPhrases = [
    {
      re: /Option A \(Workers Builds\) is what this repo is now set up for/i,
      label: "Option A (Workers Builds) is what this repo is now set up for"
    },
    {
      re: /### Option A[^\n]*this is the configured path/i,
      label: "Option A ... this is the configured path"
    },
    {
      re: /not\s+written up here/i,
      label: "wrangler-action dismissed as not written up here"
    },
    {
      re: /overkill for a single small Worker/i,
      label: "wrangler-action dismissed as overkill for a single small Worker"
    }
  ];
  for (const { re, label } of retiredWorkersPhrases) {
    if (re.test(deployingSection)) {
      fail(
        `Deploy and CI docs parity (${deployWorkflowPath} -> ${workersReadmePath})`,
        `stale contradictory phrase "${label}" in ${workersReadmePath} contradicts active ${deployWorkflowPath}`
      );
      hadFailure = true;
    }
  }

  // --- Doc 2: docs/SETUP-GUIDE.md (Step 2E lists deploy.yml alongside cms-publish.yml & search-enrich.yml) ---
  const step2ESection =
    extractMarkdownSection(
      setupGuideDoc,
      /^\*\*E\. Enable automatic\b/m,
      /^\*\*F\. Retire Netlify\b/m
    ) || "";
  const requiredSetupTokens = [
    { token: "CLOUDFLARE_API_TOKEN", source: deployWorkflowPath },
    { token: "CLOUDFLARE_ACCOUNT_ID", source: deployWorkflowPath },
    { token: "D1: Edit", source: deployWorkflowPath },
    { token: "Workers Routes: Edit", source: workersWranglerPath },
    { token: deployWorkflowPath, source: deployWorkflowPath },
    { token: ".github/workflows/cms-publish.yml", source: deployWorkflowPath },
    { token: searchEnrichWorkflowPath, source: searchEnrichWorkflowPath }
  ];
  for (const { token, source } of requiredSetupTokens) {
    if (!step2ESection.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${setupGuidePath})`,
        `missing required token "${token}" in Step 2E of ${setupGuidePath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 3: TEST_INFRA.md (search-enrich.yml, deploy.yml, claims-review.yml) ---
  const searchEnrichNotCovered =
    extractMarkdownSection(
      testInfraDoc,
      /^### What is NOT covered here\b/m,
      /^## What is NOT covered, and why that matters\b/m
    ) || "";
  if (/The workflow has never executed/i.test(searchEnrichNotCovered)) {
    fail(
      `Deploy and CI docs parity (${searchEnrichWorkflowPath} -> ${testInfraPath})`,
      `stale contradictory phrase "The workflow has never executed" in ${testInfraPath} contradicts ${searchEnrichWorkflowPath}`
    );
    hadFailure = true;
  }
  const requiredSearchEnrichTokens = [
    { token: searchEnrichWorkflowPath, source: searchEnrichWorkflowPath },
    { token: "gh workflow run deploy.yml", source: searchEnrichWorkflowPath },
    { token: deployWorkflowPath, source: deployWorkflowPath }
  ];
  for (const { token, source } of requiredSearchEnrichTokens) {
    if (!searchEnrichNotCovered.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${testInfraPath})`,
        `missing required token "${token}" in search-enrich notes of ${testInfraPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }
  const staleSearchEnrichClaims = [
    {
      re: /cloudflare\/wrangler-action/i,
      label: "cloudflare/wrangler-action"
    },
    {
      re: /deploy-site\.js\s+--build-only/i,
      label: "deploy-site.js --build-only"
    },
    {
      re: /checks\s+`?CLOUDFLARE_API_TOKEN`?/i,
      label: "checks CLOUDFLARE_API_TOKEN"
    }
  ];
  for (const { re, label } of staleSearchEnrichClaims) {
    if (re.test(searchEnrichNotCovered)) {
      fail(
        `Deploy and CI docs parity (${searchEnrichWorkflowPath} -> ${testInfraPath})`,
        `stale search-enrich.yml deploy claim "${label}" in ${testInfraPath} contradicts ${searchEnrichWorkflowPath} (which dispatches ${deployWorkflowPath} via gh workflow run deploy.yml)`
      );
      hadFailure = true;
    }
  }

  const claimsSection =
    extractMarkdownSection(
      testInfraDoc,
      /^# The copy claims reviewer\b/m,
      /^# The 2026-09-04 research brief/m
    ) || "";
  const requiredClaimsTokens = [
    { token: "LLM_PROVIDER", source: claimsWorkflowPath },
    { token: llmProvider, source: claimsWorkflowPath },
    { token: "LLM_THINKING", source: claimsWorkflowPath },
    { token: llmThinking, source: claimsWorkflowPath },
    { token: primarySecret, source: claimsWorkflowPath },
    { token: fallbackSecret, source: claimsWorkflowPath },
    { token: "$SUMMARY_JSON", source: claimsWorkflowPath }
  ];
  for (const { token, source } of requiredClaimsTokens) {
    if (!claimsSection.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${testInfraPath})`,
        `missing required token "${token}" in claims-review section of ${testInfraPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }
  if (/review step is[\s\S]{0,20}\|\|\s*true/i.test(claimsSection)) {
    fail(
      `Deploy and CI docs parity (${claimsWorkflowPath} -> ${testInfraPath})`,
      `stale contradictory phrase "review step is || true" in ${testInfraPath} contradicts strict exit guard in ${claimsWorkflowPath}`
    );
    hadFailure = true;
  }

  const finalVerifySection =
    extractMarkdownSection(
      testInfraDoc,
      /^6\.\s+\*\*Verify the deploy actually served that commit\*\*/m,
      null
    ) || "";
  const requiredFinalDeployTokens = [
    { token: "deploy.yml", source: deployWorkflowPath },
    { token: "search-enrich.yml", source: searchEnrichWorkflowPath },
    { token: "cms-publish.yml", source: deployWorkflowPath },
    { token: "scripts/deploy-site.js", source: deployWorkflowPath }
  ];
  for (const { token, source } of requiredFinalDeployTokens) {
    if (!finalVerifySection.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${testInfraPath})`,
        `missing required token "${token}" in final deploy verification step of ${testInfraPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  // --- Doc 4: AGENTS.md (Step 11 HEAVY_FIRST parallel pool vs FIXED_GATES) ---
  const npmTestRowMatch = /^\|\s*11\s*\|\s*`npm run test`[^\n]*$/m.exec(agentsDoc);
  const npmTestRow = npmTestRowMatch ? npmTestRowMatch[0] : "";
  const parallelHeavySuites = ["express-checkout.test.js", "build-site-data.test.js"].filter(
    (s) => heavyFirst.includes(s) && !fixedGates.includes(s)
  );
  if (parallelHeavySuites.length > 0) {
    if (!npmTestRow.includes("HEAVY_FIRST")) {
      fail(
        `Deploy and CI docs parity (${runUnitPath} -> ${agentsPath})`,
        `missing required token "HEAVY_FIRST" in Step 11 (npm run test) row of ${agentsPath} (live pool in ${runUnitPath})`
      );
      hadFailure = true;
    }
    for (const suite of parallelHeavySuites) {
      if (!npmTestRow.includes(suite)) {
        fail(
          `Deploy and CI docs parity (${runUnitPath} -> ${agentsPath})`,
          `missing required HEAVY_FIRST suite "${suite}" in Step 11 (npm run test) row of ${agentsPath} (live pool in ${runUnitPath})`
        );
        hadFailure = true;
      }
      const isolatedRe = new RegExp(`isolated\\s+\`?${suite.replace(/\./g, "\\.")}\`?`, "i");
      if (isolatedRe.test(npmTestRow)) {
        fail(
          `Deploy and CI docs parity (${runUnitPath} -> ${agentsPath})`,
          `stale phrase "isolated ${suite}" in Step 11 (npm run test) row of ${agentsPath} contradicts parallel HEAVY_FIRST pool in ${runUnitPath}`
        );
        hadFailure = true;
      }
    }
  }

  // --- Doc 5: docs/TODO.md (Event Rollover Deploy + main-publish + deploy.yml) ---
  if (!todoDoc.includes(dailyHookName)) {
    fail(
      `Deploy and CI docs parity (${dailyHookWorkflowPath} -> ${todoPath})`,
      `missing required workflow name "${dailyHookName}" in ${todoPath} (live name in ${dailyHookWorkflowPath})`
    );
    hadFailure = true;
  }
  for (const retiredDailyHookName of [
    "Event Rollover Build Hook (Dormant)",
    "Event Rollover Deploy (Dormant)"
  ]) {
    if (dailyHookName !== retiredDailyHookName && todoDoc.includes(retiredDailyHookName)) {
      fail(
        `Deploy and CI docs parity (${dailyHookWorkflowPath} -> ${todoPath})`,
        `stale workflow name "${retiredDailyHookName}" in ${todoPath} contradicts "${dailyHookName}" in ${dailyHookWorkflowPath}`
      );
      hadFailure = true;
    }
  }
  if (/deploy-storefront\.yml/i.test(todoDoc)) {
    fail(
      `Deploy and CI docs parity (${dailyHookWorkflowPath} -> ${todoPath})`,
      `deleted workflow reference "deploy-storefront.yml" in ${todoPath} contradicts ${dailyHookWorkflowPath} dispatching ${deployWorkflowPath}`
    );
    hadFailure = true;
  }
  if (/repository\s+secrets|Secrets\s+and\s+variables\s*→\s*Actions/i.test(todoDoc)) {
    fail(
      `Deploy and CI docs parity (${deployWorkflowPath} -> ${todoPath})`,
      `stale Repository secrets instruction in ${todoPath} contradicts "${deployEnvName}" environment scope in ${deployWorkflowPath}`
    );
    hadFailure = true;
  }
  for (const { token, source } of [
    { token: deployEnvName, source: deployWorkflowPath },
    { token: deployWorkflowPath, source: dailyHookWorkflowPath }
  ]) {
    if (!todoDoc.includes(token)) {
      fail(
        `Deploy and CI docs parity (${source} -> ${todoPath})`,
        `missing required token "${token}" in ${todoPath} (live contract in ${source})`
      );
      hadFailure = true;
    }
  }

  if (!hadFailure) {
    ok(
      `Deploy and CI docs parity: ${workersReadmePath}, ${setupGuidePath}, ${testInfraPath}, ${agentsPath}, and ${todoPath} match ${deployWorkflowPath} (${qaWorkflowName}, ${wranglerAction}, D1: Edit, Workers Routes: Edit), ${claimsWorkflowPath} (${llmProvider}/${llmThinking}/${primarySecret}), ${searchEnrichWorkflowPath}, ${dailyHookWorkflowPath} ("${dailyHookName}"), and ${runUnitPath} (HEAVY_FIRST/${fixedGates.length} FIXED_GATES)`
    );
  }
}

/**
 * 40. State README & Wrangler config parity: verifies that:
 *     - `workers/state/README.md` matches `DEFAULT_SWEEP_DAYS` in
 *       `workers/state/analytics-sends.js` (90-day retention, not "Permanent")
 *       and `outcome.reason === "no-fetch"` release behavior in
 *       `workers/routes/stripe-webhook.js` (not "UMAMI_WEBSITE_ID was unset");
 *     - `workers/README.md` and `docs/STATE-LAYER.md` carry no retired
 *       Square-webhook proxy phrasing ("behind the proxy", "the proxy means");
 *     - `cms-auth/wrangler.toml`, `wrangler.toml`, and `workers/wrangler.toml`
 *       carry no retired Netlify proxy notes or broken "#4" comment references,
 *       reference `.github/workflows/deploy.yml`, and state the direct
 *       `yallternativeliving.com/api/*` route on `yallternative-checkout`.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkStateAndWranglerConfigParity(root, { ok, fail }) {
  const analyticsSendsPath = "workers/state/analytics-sends.js";
  const stripeWebhookPath = "workers/routes/stripe-webhook.js";
  const orderStatusRoutePath = "workers/routes/order-status.js";
  const deployWorkflowPath = ".github/workflows/deploy.yml";
  const rootWranglerPath = "wrangler.toml";
  const workersWranglerPath = "workers/wrangler.toml";
  const cmsAuthWranglerPath = "cms-auth/wrangler.toml";
  const stateDocPath = "workers/state/README.md";
  const workersDocPath = "workers/README.md";
  const stateLayerDocPath = "docs/STATE-LAYER.md";

  const analyticsSendsSrc = readRel(root, analyticsSendsPath, { fail });
  const stripeWebhookSrc = readRel(root, stripeWebhookPath, { fail });
  const orderStatusRouteSrc = readRel(root, orderStatusRoutePath, { fail });
  const deployWorkflowSrc = readRel(root, deployWorkflowPath, { fail });
  const rootWranglerSrc = readRel(root, rootWranglerPath, { fail });
  const workersWranglerSrc = readRel(root, workersWranglerPath, { fail });
  const cmsAuthWranglerSrc = readRel(root, cmsAuthWranglerPath, { fail });
  const stateDoc = readRel(root, stateDocPath, { fail });
  const workersDoc = readRel(root, workersDocPath, { fail });
  const stateLayerDoc = readRel(root, stateLayerDocPath, { fail });

  if (
    analyticsSendsSrc === null ||
    stripeWebhookSrc === null ||
    orderStatusRouteSrc === null ||
    deployWorkflowSrc === null ||
    rootWranglerSrc === null ||
    workersWranglerSrc === null ||
    cmsAuthWranglerSrc === null ||
    stateDoc === null ||
    workersDoc === null ||
    stateLayerDoc === null
  ) {
    return;
  }

  let extractionFailed = false;

  // 1) Non-vacuous extraction: DEFAULT_SWEEP_DAYS in workers/state/analytics-sends.js
  const cleanAnalyticsSendsSrc = stripJsComments(analyticsSendsSrc);
  const sweepDaysMatch = /\bexport\s+const\s+DEFAULT_SWEEP_DAYS\s*=\s*(\d+)\s*;/.exec(
    cleanAnalyticsSendsSrc
  );
  const sweepDays = sweepDaysMatch ? Number(sweepDaysMatch[1]) : 0;
  if (!sweepDays) {
    fail(
      `State README & Wrangler config parity (${analyticsSendsPath} -> ${stateDocPath})`,
      `could not extract DEFAULT_SWEEP_DAYS from ${analyticsSendsPath}`
    );
    extractionFailed = true;
  }

  // 2) Non-vacuous extraction: outcome.reason === "no-fetch" -> releaseAnalyticsSend in stripe-webhook.js
  const cleanWebhookSrc = stripJsComments(stripeWebhookSrc);
  const noFetchReleaseRe =
    /outcome\.reason\s*===\s*["']no-fetch["'][\s\S]{0,160}\breleaseAnalyticsSend\s*\(/;
  if (!noFetchReleaseRe.test(cleanWebhookSrc)) {
    fail(
      `State README & Wrangler config parity (${stripeWebhookPath} -> ${stateDocPath})`,
      `could not extract outcome.reason === "no-fetch" releaseAnalyticsSend() guard from ${stripeWebhookPath}`
    );
    extractionFailed = true;
  }

  // 3) Non-vacuous extraction: direct checkout route pattern in workers/wrangler.toml
  const apiRouteMatch = /pattern\s*=\s*["']([^"']+\/api\/\*)["']/.exec(workersWranglerSrc);
  const apiRoutePattern = apiRouteMatch ? apiRouteMatch[1] : "";
  if (!apiRoutePattern) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath} -> ${cmsAuthWranglerPath})`,
      `could not extract direct /api/* route pattern from ${workersWranglerPath}`
    );
    extractionFailed = true;
  }

  // 4) Non-vacuous extraction: deploy.yml deploys storefront and workers/
  if (
    !deployWorkflowSrc.includes("cloudflare/wrangler-action") ||
    !/workingDirectory:\s*workers\b/.test(deployWorkflowSrc)
  ) {
    fail(
      `State README & Wrangler config parity (${deployWorkflowPath})`,
      `could not extract storefront and workers/ wrangler-action deploy steps from ${deployWorkflowPath}`
    );
    extractionFailed = true;
  }

  // 5) Non-vacuous extraction: STATE_DB references in workers/routes/order-status.js
  const cleanOrderStatusSrc = stripJsComments(orderStatusRouteSrc);
  const orderStatusStateDbRefs = (cleanOrderStatusSrc.match(/\bSTATE_DB\b/g) || []).length;
  if (orderStatusStateDbRefs === 0) {
    fail(
      `State README & Wrangler config parity (${orderStatusRoutePath} -> ${workersWranglerPath})`,
      `could not extract STATE_DB references from ${orderStatusRoutePath}`
    );
    extractionFailed = true;
  }

  if (extractionFailed) return;

  let hadFailure = false;

  // A) workers/state/README.md analytics_sends 90-day retention & no-fetch release rule
  const analyticsRow = stateDoc
    .split(/\r?\n/)
    .find((line) => /^\|\s*`analytics-sends\.js`\s*\|/.test(line));
  if (!analyticsRow) {
    fail(
      `State README & Wrangler config parity (${analyticsSendsPath} -> ${stateDocPath})`,
      `could not locate analytics-sends.js row in Module inventory of ${stateDocPath}`
    );
    hadFailure = true;
  } else {
    if (/\bPermanent\b/i.test(analyticsRow)) {
      fail(
        `State README & Wrangler config parity (${analyticsSendsPath} -> ${stateDocPath})`,
        `stale "Permanent" claim on analytics-sends.js row in ${stateDocPath} contradicts DEFAULT_SWEEP_DAYS = ${sweepDays} in ${analyticsSendsPath}`
      );
      hadFailure = true;
    }
    if (!analyticsRow.includes(`${sweepDays}-day`)) {
      fail(
        `State README & Wrangler config parity (${analyticsSendsPath} -> ${stateDocPath})`,
        `missing "${sweepDays}-day" retention on analytics-sends.js row in ${stateDocPath}`
      );
      hadFailure = true;
    }
  }

  const analyticsSection = extractMarkdownSection(stateDoc, /^## `analytics-sends\.js`/m, /^## `/m);
  if (!analyticsSection) {
    fail(
      `State README & Wrangler config parity (${stripeWebhookPath} -> ${stateDocPath})`,
      `could not locate "## \`analytics-sends.js\`" section in ${stateDocPath}`
    );
    hadFailure = true;
  } else {
    if (/only\s+released\s+if\s+`?UMAMI_WEBSITE_ID`?\s+was\s+unset/i.test(analyticsSection)) {
      fail(
        `State README & Wrangler config parity (${stripeWebhookPath} -> ${stateDocPath})`,
        `stale release claim "only released if UMAMI_WEBSITE_ID was unset" in ${stateDocPath} contradicts outcome.reason === "no-fetch" in ${stripeWebhookPath}`
      );
      hadFailure = true;
    }
    if (!analyticsSection.includes("no-fetch")) {
      fail(
        `State README & Wrangler config parity (${stripeWebhookPath} -> ${stateDocPath})`,
        `missing "no-fetch" release condition in "## \`analytics-sends.js\`" of ${stateDocPath}`
      );
      hadFailure = true;
    }
  }

  // B) Stale Square webhook proxy phrasing in workers/README.md and docs/STATE-LAYER.md
  if (/workers\.dev\s+hostname\s+behind\s+the\s+proxy/i.test(workersDoc)) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath} -> ${workersDocPath})`,
      `stale "workers.dev hostname behind the proxy" phrasing in ${workersDocPath}`
    );
    hadFailure = true;
  }
  if (/the\s+proxy\s+means\s+`?request\.url`?\s+is\s+the\s+wrong\s+string/i.test(stateLayerDoc)) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath} -> ${stateLayerDocPath})`,
      `stale "the proxy means request.url is the wrong string" phrasing in ${stateLayerDocPath}`
    );
    hadFailure = true;
  }

  // C) cms-auth/wrangler.toml: no retired Netlify proxy note; states direct api route
  if (/Netlify\s+proxy/i.test(cmsAuthWranglerSrc)) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath} -> ${cmsAuthWranglerPath})`,
      `retired "Netlify proxy" comment in ${cmsAuthWranglerPath}`
    );
    hadFailure = true;
  }
  if (!cmsAuthWranglerSrc.includes(apiRoutePattern)) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath} -> ${cmsAuthWranglerPath})`,
      `missing direct checkout route "${apiRoutePattern}" in ${cmsAuthWranglerPath}`
    );
    hadFailure = true;
  }

  // D) wrangler.toml and workers/wrangler.toml: reference deploy.yml, no broken comment #4
  if (!rootWranglerSrc.includes(deployWorkflowPath)) {
    fail(
      `State README & Wrangler config parity (${deployWorkflowPath} -> ${rootWranglerPath})`,
      `missing "${deployWorkflowPath}" reference in ${rootWranglerPath}`
    );
    hadFailure = true;
  }
  if (!workersWranglerSrc.includes(deployWorkflowPath)) {
    fail(
      `State README & Wrangler config parity (${deployWorkflowPath} -> ${workersWranglerPath})`,
      `missing "${deployWorkflowPath}" reference in ${workersWranglerPath}`
    );
    hadFailure = true;
  }
  if (/comment\s*#4\b/i.test(workersWranglerSrc)) {
    fail(
      `State README & Wrangler config parity (${workersWranglerPath})`,
      `broken "comment #4" reference in ${workersWranglerPath}`
    );
    hadFailure = true;
  }
  const staleOrderStatusStateDbMatch =
    /order-status(?:\/balance)?\s+routes?\s+do\s+not\s+use\s+(?:it|STATE_DB)/i.exec(
      workersWranglerSrc.replace(/\s+/g, " ")
    );
  if (staleOrderStatusStateDbMatch) {
    fail(
      `State README & Wrangler config parity (${orderStatusRoutePath} -> ${workersWranglerPath})`,
      `stale comment "${staleOrderStatusStateDbMatch[0]}" in ${workersWranglerPath} contradicts ${orderStatusStateDbRefs} STATE_DB references in ${orderStatusRoutePath}`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `State README & Wrangler config parity: ${stateDocPath} (${sweepDays}-day analytics_sends + no-fetch release), ${workersDocPath}, ${stateLayerDocPath}, ${cmsAuthWranglerPath} (${apiRoutePattern}), ${rootWranglerPath}, and ${workersWranglerPath} (${deployWorkflowPath}) match live contracts`
    );
  }
}

/**
 * 41. Batch 76 doc sync parity across `AGENTS.md`, `TEST_INFRA.md`,
 *     `workers/README.md`, `workers/state/README.md`, `docs/STATE-LAYER.md`,
 *     `docs/DEVELOPMENT.md`, `docs/SETUP-GUIDE.md`, and `workers/wrangler.toml`:
 *     guards Playwright Docker container, admin/ perf budgets, local Sveltia
 *     a11y scope, 6 CMS claims-review files, 22-column orders (v34
 *     `pickup_market`), `cs_`/`pi_`/`in_` order prefixes, 5 change-request
 *     types, 2x-stock FIFO restock wave batching, `ON CONFLICT DO UPDATE`
 *     restock reactivation, 6 cron switches, immediate fulfillment D1/email
 *     timing, `invoice.paid` `subscription_update` + inventory deduction, and
 *     `UMAMI_WEBSITE_ID` comment hygiene.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function checkBatch76DocSyncParity(root, { ok, fail }) {
  const testWorkflowPath = ".github/workflows/test.yml";
  const a11yCheckPath = "scripts/a11y-check.js";
  const perfCheckPath = "scripts/perf-budget-check.js";
  const claimsReviewPath = "scripts/claims-review.js";
  const schemaPath = "workers/schema.sql";
  const v34MigrationPath = "workers/migrations/v34.sql";
  const ordersStatePath = "workers/state/orders.js";
  const changeReqStatePath = "workers/state/change-requests.js";
  const restockRoutePath = "workers/routes/restock.js";
  const restockStatePath = "workers/state/restock-signups.js";
  const marketAlertsRoutePath = "workers/routes/market-alerts.js";
  const pickupRemindersRoutePath = "workers/routes/pickup-reminders.js";
  const workshopRemindersRoutePath = "workers/routes/workshop-reminders.js";
  const reactionExportRoutePath = "workers/routes/reaction-export.js";
  const fulfillmentRoutePath = "workers/routes/fulfillment.js";
  const stripeWebhookPath = "workers/routes/stripe-webhook.js";
  const wranglerPath = "workers/wrangler.toml";

  const agentsDocPath = "AGENTS.md";
  const testInfraDocPath = "TEST_INFRA.md";
  const workersDocPath = "workers/README.md";
  const stateDocPath = "workers/state/README.md";
  const stateLayerDocPath = "docs/STATE-LAYER.md";
  const devDocPath = "docs/DEVELOPMENT.md";
  const setupDocPath = "docs/SETUP-GUIDE.md";

  const testWorkflowSrc = readRel(root, testWorkflowPath, { fail });
  const a11yCheckSrc = readRel(root, a11yCheckPath, { fail });
  const perfCheckSrc = readRel(root, perfCheckPath, { fail });
  const claimsReviewSrc = readRel(root, claimsReviewPath, { fail });
  const schemaSrc = readRel(root, schemaPath, { fail });
  const v34MigrationSrc = readRel(root, v34MigrationPath, { fail });
  const ordersStateSrc = readRel(root, ordersStatePath, { fail });
  const changeReqStateSrc = readRel(root, changeReqStatePath, { fail });
  const restockRouteSrc = readRel(root, restockRoutePath, { fail });
  const restockStateSrc = readRel(root, restockStatePath, { fail });
  const marketAlertsRouteSrc = readRel(root, marketAlertsRoutePath, { fail });
  const pickupRemindersRouteSrc = readRel(root, pickupRemindersRoutePath, { fail });
  const workshopRemindersRouteSrc = readRel(root, workshopRemindersRoutePath, { fail });
  const reactionExportRouteSrc = readRel(root, reactionExportRoutePath, { fail });
  const fulfillmentRouteSrc = readRel(root, fulfillmentRoutePath, { fail });
  const stripeWebhookSrc = readRel(root, stripeWebhookPath, { fail });
  const wranglerSrc = readRel(root, wranglerPath, { fail });

  const agentsDoc = readRel(root, agentsDocPath, { fail });
  const testInfraDoc = readRel(root, testInfraDocPath, { fail });
  const workersDoc = readRel(root, workersDocPath, { fail });
  const stateDoc = readRel(root, stateDocPath, { fail });
  const stateLayerDoc = readRel(root, stateLayerDocPath, { fail });
  const devDoc = readRel(root, devDocPath, { fail });
  const setupDoc = readRel(root, setupDocPath, { fail });

  if (
    testWorkflowSrc === null ||
    a11yCheckSrc === null ||
    perfCheckSrc === null ||
    claimsReviewSrc === null ||
    schemaSrc === null ||
    v34MigrationSrc === null ||
    ordersStateSrc === null ||
    changeReqStateSrc === null ||
    restockRouteSrc === null ||
    restockStateSrc === null ||
    marketAlertsRouteSrc === null ||
    pickupRemindersRouteSrc === null ||
    workshopRemindersRouteSrc === null ||
    reactionExportRouteSrc === null ||
    fulfillmentRouteSrc === null ||
    stripeWebhookSrc === null ||
    wranglerSrc === null ||
    agentsDoc === null ||
    testInfraDoc === null ||
    workersDoc === null ||
    stateDoc === null ||
    stateLayerDoc === null ||
    devDoc === null ||
    setupDoc === null
  ) {
    return;
  }

  // --- Non-vacuous source extractions ---

  // 1) G01: cross-browser Playwright Docker image in .github/workflows/test.yml
  const crossBrowserBlockMatch =
    /\bcross-browser:\s*[\r\n]+([\s\S]*?)(?:\r?\n\s{2}[a-z][a-z0-9_-]*:|$)/.exec(testWorkflowSrc);
  const playwrightImageMatch = crossBrowserBlockMatch
    ? /image:\s*(mcr\.microsoft\.com\/playwright:[^\s#]+)/.exec(crossBrowserBlockMatch[1])
    : null;
  if (!playwrightImageMatch) {
    fail(
      `Batch 76 doc sync parity (${testWorkflowPath} -> ${agentsDocPath})`,
      `could not extract Playwright container image from cross-browser job in ${testWorkflowPath}`
    );
    return;
  }
  const playwrightImage = playwrightImageMatch[1];

  // 2) G02: admin/index.html scoped assertZoomableViewport + local Sveltia asset serving
  const cleanA11ySrc = stripJsComments(a11yCheckSrc);
  const hasAdminViewportScope =
    /if\s*\(\s*pageName\s*===\s*["']admin\/index\.html["']\s*\)\s*\{\s*await\s+assertZoomableViewport\s*\(/.test(
      cleanA11ySrc
    );
  const hasLocalSveltia = /\bmatchLocalSveltiaAsset\b/.test(cleanA11ySrc);
  if (!hasAdminViewportScope || !hasLocalSveltia) {
    fail(
      `Batch 76 doc sync parity (${a11yCheckPath} -> ${agentsDocPath})`,
      `could not verify admin/index.html assertZoomableViewport scope and matchLocalSveltiaAsset in ${a11yCheckPath}`
    );
    return;
  }

  // 3) G03: admin/ JS & CSS budgets in scripts/perf-budget-check.js
  const cleanPerfSrc = stripJsComments(perfCheckSrc);
  const adminBudgetsMatch = /\bconst\s+ADMIN_BUDGETS_GZ_KB\s*=\s*\{/.exec(cleanPerfSrc);
  const adminBudgetsBlock = adminBudgetsMatch
    ? extractBalancedBlock(
        cleanPerfSrc,
        adminBudgetsMatch.index + adminBudgetsMatch[0].length - 1,
        "{",
        "}"
      )
    : null;
  const hasAdminRoots =
    /dir:\s*["']admin["']\s*,\s*ext:\s*["']\.js["']/.test(cleanPerfSrc) &&
    /dir:\s*["']admin["']\s*,\s*ext:\s*["']\.css["']/.test(cleanPerfSrc);
  if (!adminBudgetsBlock || !hasAdminRoots) {
    fail(
      `Batch 76 doc sync parity (${perfCheckPath} -> ${agentsDocPath})`,
      `could not extract ADMIN_BUDGETS_GZ_KB and admin/ .js/.css STOREFRONT_ASSET_ROOTS from ${perfCheckPath}`
    );
    return;
  }

  // 4) G04: CMS data files in FILE_SOURCES of scripts/claims-review.js
  const cleanClaimsSrc = stripJsComments(claimsReviewSrc);
  const fileSourcesMatch = /\bconst\s+FILE_SOURCES\s*=\s*\[/.exec(cleanClaimsSrc);
  const fileSourcesBlock = fileSourcesMatch
    ? extractBalancedBlock(
        cleanClaimsSrc,
        fileSourcesMatch.index + fileSourcesMatch[0].length - 1,
        "[",
        "]"
      )
    : null;
  const claimsFiles = [];
  if (fileSourcesBlock) {
    const fileRe = /\bfile:\s*["']([^"']+)["']/g;
    let fm;
    while ((fm = fileRe.exec(fileSourcesBlock)) !== null) {
      claimsFiles.push(fm[1]);
    }
  }
  if (claimsFiles.length === 0) {
    fail(
      `Batch 76 doc sync parity (${claimsReviewPath} -> ${testInfraDocPath})`,
      `could not extract FILE_SOURCES file list from ${claimsReviewPath}`
    );
    return;
  }

  // 5) G06: orders column count + v34 pickup_market in workers/schema.sql & v34.sql
  const ordersTableMatch = /CREATE TABLE IF NOT EXISTS orders\s*\(([\s\S]*?)\)\s*;/i.exec(
    schemaSrc
  );
  const ordersColumns = ordersTableMatch
    ? ordersTableMatch[1]
        .split(/\r?\n/)
        .map((line) => line.replace(/--.*$/, "").trim())
        .filter((line) => line && !/^(?:PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)\b/i.test(line))
        .map((line) => /^([a-z_][a-z0-9_]*)\b/i.exec(line))
        .filter(Boolean)
        .map((match) => match[1])
    : [];
  const hasV34PickupMarket =
    /ALTER\s+TABLE\s+orders\s+ADD\s+COLUMN\s+pickup_market\b/i.test(v34MigrationSrc) &&
    ordersColumns.includes("pickup_market");
  if (ordersColumns.length === 0 || !hasV34PickupMarket) {
    fail(
      `Batch 76 doc sync parity (${schemaPath}, ${v34MigrationPath} -> ${workersDocPath}, ${stateLayerDocPath})`,
      `could not extract orders columns and v34 pickup_market migration from ${schemaPath} and ${v34MigrationPath}`
    );
    return;
  }

  // 6) G07: cs_/pi_/in_ session_id prefixes in workers/state/orders.js
  const cleanOrdersStateSrc = stripJsComments(ordersStateSrc);
  const prefixMatch = /\(\?:([a-z|]+)\)_/.exec(cleanOrdersStateSrc);
  const orderPrefixes = prefixMatch ? prefixMatch[1].split("|").filter(Boolean) : [];
  if (orderPrefixes.length < 3) {
    fail(
      `Batch 76 doc sync parity (${ordersStatePath} -> ${stateDocPath}, ${stateLayerDocPath})`,
      `could not extract cs_/pi_/in_ sessionId prefix regex from ${ordersStatePath}`
    );
    return;
  }

  // 7) G08: CHANGE_REQUEST_TYPES in workers/state/change-requests.js
  const cleanChangeReqSrc = stripJsComments(changeReqStateSrc);
  const crMatch = /\bexport\s+const\s+CHANGE_REQUEST_TYPES\s*=\s*\[([\s\S]*?)\]/.exec(
    cleanChangeReqSrc
  );
  const changeRequestTypes = [];
  if (crMatch) {
    const strRe = /["']([a-z_]+)["']/g;
    let cm;
    while ((cm = strRe.exec(crMatch[1])) !== null) {
      changeRequestTypes.push(cm[1]);
    }
  }
  if (changeRequestTypes.length === 0) {
    fail(
      `Batch 76 doc sync parity (${changeReqStatePath} -> ${workersDocPath}, ${stateDocPath})`,
      `could not extract CHANGE_REQUEST_TYPES from ${changeReqStatePath}`
    );
    return;
  }

  // 8) G09 & G10: restock wave batching + ON CONFLICT DO UPDATE reactivation
  const cleanRestockRouteSrc = stripJsComments(restockRouteSrc);
  const waveMultMatch = /\bRESTOCK_WAVE_MULTIPLIER\s*=\s*(\d+)/.exec(cleanRestockRouteSrc);
  const waveCooldownMatch =
    /\bRESTOCK_WAVE_COOLDOWN_MS\s*=\s*(\d+)\s*\*\s*60\s*\*\s*60\s*\*\s*1000/.exec(
      cleanRestockRouteSrc
    );
  if (!waveMultMatch || !waveCooldownMatch) {
    fail(
      `Batch 76 doc sync parity (${restockRoutePath} -> ${workersDocPath})`,
      `could not extract RESTOCK_WAVE_MULTIPLIER and RESTOCK_WAVE_COOLDOWN_MS from ${restockRoutePath}`
    );
    return;
  }
  const waveMultiplier = Number(waveMultMatch[1]);
  const waveCooldownHours = Number(waveCooldownMatch[1]);

  const cleanRestockStateSrc = stripJsComments(restockStateSrc);
  const hasRestockUpsert =
    /ON CONFLICT\s*\(\s*product_id,\s*variant,\s*email\s*\)\s*DO UPDATE/i.test(
      cleanRestockStateSrc
    ) && /WHERE\s+restock_signups\.notified_at\s+IS\s+NOT\s+NULL/i.test(cleanRestockStateSrc);
  if (!hasRestockUpsert) {
    fail(
      `Batch 76 doc sync parity (${restockStatePath} -> ${stateDocPath})`,
      `could not verify ON CONFLICT DO UPDATE reactivation SQL in ${restockStatePath}`
    );
    return;
  }

  // 9) G11: 6 cron email switches across route modules
  const cronSwitchChecks = [
    ["enableRestockAlerts", stripJsComments(restockRouteSrc), restockRoutePath],
    ["enableLowStockAlerts", stripJsComments(restockRouteSrc), restockRoutePath],
    ["enableMarketReminders", stripJsComments(marketAlertsRouteSrc), marketAlertsRoutePath],
    ["enablePickupReminders", stripJsComments(pickupRemindersRouteSrc), pickupRemindersRoutePath],
    [
      "enableWorkshopReminders",
      stripJsComments(workshopRemindersRouteSrc),
      workshopRemindersRoutePath
    ],
    ["enableReactionExport", stripJsComments(reactionExportRouteSrc), reactionExportRoutePath]
  ];
  for (const [switchName, src, relPath] of cronSwitchChecks) {
    if (!new RegExp(`\\b${switchName}\\b`).test(src)) {
      fail(
        `Batch 76 doc sync parity (${relPath} -> ${workersDocPath})`,
        `could not locate cron switch ${switchName} in ${relPath}`
      );
      return;
    }
  }

  // 10) G12-G18: immediate D1 writes & milestone emails in workers/routes/fulfillment.js
  const cleanFulfillmentSrc = stripJsComments(fulfillmentRouteSrc);
  const requiredFulfillmentTokens = [
    "mergeShipment",
    "mergeShipmentBySession",
    "emailShipNotice",
    "emailSessionFulfillmentNotice",
    "ready_for_pickup"
  ];
  for (const token of requiredFulfillmentTokens) {
    if (!cleanFulfillmentSrc.includes(token)) {
      fail(
        `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${workersDocPath}, ${devDocPath}, ${setupDocPath})`,
        `could not locate ${token} in ${fulfillmentRoutePath}`
      );
      return;
    }
  }

  // 11) G19: invoice.paid subscription_update + D1 order + inventory deduction in stripe-webhook.js
  const cleanWebhookSrc = stripJsComments(stripeWebhookSrc);
  const invoicePaidIdx = cleanWebhookSrc.indexOf('event.type === "invoice.paid"');
  const invoiceUpcomingIdx = cleanWebhookSrc.indexOf('event.type === "invoice.upcoming"');
  const invoicePaidSlice =
    invoicePaidIdx >= 0 && invoiceUpcomingIdx > invoicePaidIdx
      ? cleanWebhookSrc.slice(invoicePaidIdx, invoiceUpcomingIdx)
      : "";
  if (
    !invoicePaidSlice.includes('"subscription_update"') ||
    !invoicePaidSlice.includes("recordOrderRow") ||
    !/UPDATE\s+inventory\s+SET\s+on_hand/i.test(invoicePaidSlice) ||
    !invoicePaidSlice.includes("tellRegister")
  ) {
    fail(
      `Batch 76 doc sync parity (${stripeWebhookPath} -> ${workersDocPath})`,
      `could not verify subscription_update, recordOrderRow, UPDATE inventory, and tellRegister in invoice.paid handler of ${stripeWebhookPath}`
    );
    return;
  }

  // 12) G20: configured coupons below UMAMI_WEBSITE_ID in workers/wrangler.toml
  const umamiIdx = wranglerSrc.search(/^UMAMI_WEBSITE_ID\s*=/m);
  const welcomeCouponIdx = wranglerSrc.search(/^STRIPE_WELCOME_COUPON_ID\s*=/m);
  const birthdayCouponIdx = wranglerSrc.search(/^STRIPE_BIRTHDAY_COUPON_ID\s*=/m);
  if (umamiIdx === -1 || welcomeCouponIdx <= umamiIdx || birthdayCouponIdx <= umamiIdx) {
    fail(
      `Batch 76 doc sync parity (${wranglerPath})`,
      `could not verify UMAMI_WEBSITE_ID followed by configured STRIPE_WELCOME_COUPON_ID and STRIPE_BIRTHDAY_COUPON_ID in ${wranglerPath}`
    );
    return;
  }

  // --- Documentation & config assertions ---
  let hadFailure = false;

  // G01
  if (!agentsDoc.includes(playwrightImage)) {
    fail(
      `Batch 76 doc sync parity (${testWorkflowPath} -> ${agentsDocPath})`,
      `missing Playwright container image "${playwrightImage}" in ${agentsDocPath}`
    );
    hadFailure = true;
  }
  if (/cached\s+Playwright\s+Chromium,\s+Firefox,\s+and\s+WebKit/i.test(agentsDoc)) {
    fail(
      `Batch 76 doc sync parity (${testWorkflowPath} -> ${agentsDocPath})`,
      `stale "cached Playwright Chromium, Firefox, and WebKit" claim in ${agentsDocPath}`
    );
    hadFailure = true;
  }

  // G02
  const a11ySection = extractMarkdownSection(agentsDoc, /^### Accessibility Gate\b/m, /^##/m);
  if (
    !a11ySection ||
    !a11ySection.includes("node_modules/@sveltia/cms") ||
    !/For `admin\/index\.html`[^.\n]*assertZoomableViewport\(\)/.test(a11ySection)
  ) {
    fail(
      `Batch 76 doc sync parity (${a11yCheckPath} -> ${agentsDocPath})`,
      `missing admin/index.html assertZoomableViewport() scope or local node_modules/@sveltia/cms note in ### Accessibility Gate of ${agentsDocPath}`
    );
    hadFailure = true;
  }

  // G03
  const perfRow = agentsDoc
    .split(/\r?\n/)
    .find((line) => line.includes("`npm run test:perf`") && line.includes("perf-budget-check.js"));
  if (!perfRow || !/`admin\/`\s+JS\s+and\s+CSS\s+budgets/i.test(perfRow)) {
    fail(
      `Batch 76 doc sync parity (${perfCheckPath} -> ${agentsDocPath})`,
      `missing "admin/ JS and CSS budgets" in npm run test:perf row of ${agentsDocPath}`
    );
    hadFailure = true;
  }

  // G04
  const claimsSection = extractMarkdownSection(
    testInfraDoc,
    /^## What it reads, and what it deliberately does not\b/m,
    /^## /m
  );
  if (!claimsSection) {
    fail(
      `Batch 76 doc sync parity (${claimsReviewPath} -> ${testInfraDocPath})`,
      `could not locate claims-review files section in ${testInfraDocPath}`
    );
    hadFailure = true;
  } else {
    if (/\bfive\s+CMS-written\s+data\s+files\b/i.test(claimsSection)) {
      fail(
        `Batch 76 doc sync parity (${claimsReviewPath} -> ${testInfraDocPath})`,
        `stale "five CMS-written data files" count in ${testInfraDocPath} (live count: ${claimsFiles.length})`
      );
      hadFailure = true;
    }
    for (const file of claimsFiles) {
      if (!claimsSection.includes(file)) {
        fail(
          `Batch 76 doc sync parity (${claimsReviewPath} -> ${testInfraDocPath})`,
          `missing CMS claims-review file "${file}" in ${testInfraDocPath}`
        );
        hadFailure = true;
      }
    }
  }

  // G06
  const ordersColPhrase = `${ordersColumns.length} columns total`;
  for (const [docContent, docRel] of [
    [workersDoc, workersDocPath],
    [stateLayerDoc, stateLayerDocPath]
  ]) {
    if (!docContent.includes("pickup_market") || !docContent.includes(ordersColPhrase)) {
      fail(
        `Batch 76 doc sync parity (${schemaPath}, ${v34MigrationPath} -> ${docRel})`,
        `missing "${ordersColPhrase}" or "pickup_market" in ${docRel}`
      );
      hadFailure = true;
    }
  }

  // G07
  for (const [docContent, docRel] of [
    [stateDoc, stateDocPath],
    [stateLayerDoc, stateLayerDocPath]
  ]) {
    for (const prefix of orderPrefixes) {
      if (!docContent.includes(`\`${prefix}_\``)) {
        fail(
          `Batch 76 doc sync parity (${ordersStatePath} -> ${docRel})`,
          `missing order row prefix \`${prefix}_\` in ${docRel}`
        );
        hadFailure = true;
      }
    }
  }

  // G08
  for (const [docContent, docRel] of [
    [workersDoc, workersDocPath],
    [stateDoc, stateDocPath]
  ]) {
    for (const crType of changeRequestTypes) {
      if (!docContent.includes(`\`${crType}\``)) {
        fail(
          `Batch 76 doc sync parity (${changeReqStatePath} -> ${docRel})`,
          `missing change-request type \`${crType}\` in ${docRel}`
        );
        hadFailure = true;
      }
    }
  }

  // G09 & G10
  if (
    !workersDoc.includes(`\`${waveMultiplier}x\``) ||
    !workersDoc.includes(`${waveCooldownHours}-hour cooldown`) ||
    !workersDoc.includes("FIFO")
  ) {
    fail(
      `Batch 76 doc sync parity (${restockRoutePath} -> ${workersDocPath})`,
      `missing ${waveMultiplier}x FIFO wave batching or ${waveCooldownHours}-hour cooldown in ${workersDocPath}`
    );
    hadFailure = true;
  }
  const restockStateSection = extractMarkdownSection(
    stateDoc,
    /^## `restock-signups\.js`/m,
    /^## /m
  );
  if (
    !restockStateSection ||
    !/ON CONFLICT/i.test(restockStateSection) ||
    !/DO UPDATE/i.test(restockStateSection) ||
    /\bINSERT OR IGNORE\b/.test(restockStateSection)
  ) {
    fail(
      `Batch 76 doc sync parity (${restockStatePath} -> ${stateDocPath})`,
      `missing ON CONFLICT DO UPDATE reactivation (or stale INSERT OR IGNORE) in restock-signups.js section of ${stateDocPath}`
    );
    hadFailure = true;
  }

  // G11 (cron switches)
  for (const [switchName] of cronSwitchChecks) {
    if (!workersDoc.includes(switchName)) {
      fail(
        `Batch 76 doc sync parity (${workersDocPath})`,
        `missing cron switch "${switchName}" in ${workersDocPath}`
      );
      hadFailure = true;
    }
  }
  if (/\|\s*`RESEND_API_KEY`\s*\(secret\)\s*\|\s*all four\b/i.test(workersDoc)) {
    fail(
      `Batch 76 doc sync parity (${workersDocPath})`,
      `stale "all four" count on RESEND_API_KEY cron table row in ${workersDocPath} (expected all six)`
    );
    hadFailure = true;
  }

  // G12-G18 (fulfillment immediate D1 & milestone emails)
  const fulfillRow = workersDoc
    .split(/\r?\n/)
    .find((line) => /^\|\s*`POST \/api\/fulfill-order`/.test(line));
  if (
    !fulfillRow ||
    !fulfillRow.includes("session_id") ||
    !fulfillRow.includes("ready_for_pickup") ||
    !/immediately/i.test(fulfillRow)
  ) {
    fail(
      `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${workersDocPath})`,
      `POST /api/fulfill-order row in ${workersDocPath} must document session_id, ready_for_pickup, and immediate D1/email behavior`
    );
    hadFailure = true;
  }
  if (
    /Only the\s+first save sends/i.test(workersDoc) ||
    /within the hour of the save,\s+not within seconds/i.test(workersDoc)
  ) {
    fail(
      `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${workersDocPath})`,
      `stale delayed-sweep or first-save-only fulfillment wording in ${workersDocPath}`
    );
    hadFailure = true;
  }
  if (
    !workersDoc.includes("mergeShipmentBySession") ||
    !workersDoc.includes("emailSessionFulfillmentNotice")
  ) {
    fail(
      `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${workersDocPath})`,
      `missing mergeShipmentBySession or emailSessionFulfillmentNotice in ${workersDocPath}`
    );
    hadFailure = true;
  }
  const devOrdersWhere = extractMarkdownSection(
    devDoc,
    /^\*\*Where the data lives\.\*\*/m,
    /^\*\*What the owner controls\.\*\*/m
  );
  if (
    !devOrdersWhere ||
    !devOrdersWhere.includes("schema v9") ||
    !devOrdersWhere.includes("ready_for_pickup") ||
    !devOrdersWhere.includes("session_id") ||
    !/immediately on save/i.test(devOrdersWhere)
  ) {
    fail(
      `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${devDocPath})`,
      `missing immediate on-save fulfillment (ready_for_pickup, session_id) or historical schema v9 in ${devDocPath}`
    );
    hadFailure = true;
  }
  if (
    !setupDoc.includes("ready_for_pickup") ||
    !setupDoc.includes("session_id") ||
    !/immediately on save/i.test(setupDoc)
  ) {
    fail(
      `Batch 76 doc sync parity (${fulfillmentRoutePath} -> ${setupDocPath})`,
      `missing immediate on-save fulfillment (ready_for_pickup, session_id) in ${setupDocPath}`
    );
    hadFailure = true;
  }

  // G19 (invoice.paid)
  const invoicePaidBullet = /- `invoice\.paid`,[\s\S]*?(?=\n- `invoice\.upcoming`)/.exec(
    workersDoc
  );
  if (
    !invoicePaidBullet ||
    !invoicePaidBullet[0].includes("subscription_update") ||
    !invoicePaidBullet[0].includes("`orders`") ||
    !invoicePaidBullet[0].includes("tellRegister")
  ) {
    fail(
      `Batch 76 doc sync parity (${stripeWebhookPath} -> ${workersDocPath})`,
      `invoice.paid bullet in ${workersDocPath} must document subscription_update, D1 orders insert, and D1/Square inventory deduction (tellRegister)`
    );
    hadFailure = true;
  }

  // G20 (workers/wrangler.toml)
  if (/unset\s+coupon\s+ids\s+above/i.test(wranglerSrc)) {
    fail(
      `Batch 76 doc sync parity (${wranglerPath})`,
      `stale "unset coupon ids above" comment in ${wranglerPath} (coupons are configured below)`
    );
    hadFailure = true;
  }

  if (!hadFailure) {
    ok(
      `Batch 76 doc sync parity: ${playwrightImage}, admin/ perf budgets, local @sveltia/cms a11y scope, ${claimsFiles.length} claims-review CMS files, ${ordersColumns.length}-column orders (v34 pickup_market, ${orderPrefixes.map((p) => `${p}_`).join("/")}), ${changeRequestTypes.length} change-request types, ${waveMultiplier}x/${waveCooldownHours}h restock waves + ON CONFLICT DO UPDATE, ${cronSwitchChecks.length} cron switches, immediate fulfillment D1/email saves, invoice.paid subscription_update + inventory deduction, and wrangler.toml comment hygiene match live sources`
    );
  }
}

/**
 * Runs all forty-one zero-dependency code-to-documentation parity checks.
 *
 * @param {string} root
 * @param {{ ok: Function, fail: Function }} reporters
 */
function runDocParityChecks(root, reporters) {
  checkWorkerRouteParity(root, reporters);
  checkStateModuleParity(root, reporters);
  checkD1SchemaParity(root, reporters);
  checkStripeWebhookEventParity(root, reporters);
  checkCronJobParity(root, reporters);
  checkNpmScriptParity(root, reporters);
  checkCiWorkflowParity(root, reporters);
  checkBrowserAnalyticsParity(root, reporters);
  checkOwnerAlertParity(root, reporters);
  checkDevelopmentGuideParity(root, reporters);
  checkProjectI18nParity(root, reporters);
  checkTestInfraParity(root, reporters);
  checkA11yGateDocParity(root, reporters);
  checkGiftCardLedgerRpcParity(root, reporters);
  checkGiftCardDeliveriesExportParity(root, reporters);
  checkStateLayerContractParity(root, reporters);
  checkSetupGuideWebhookParity(root, reporters);
  checkSetupGuideHiddenFieldsParity(root, reporters);
  checkOwnerGuideLoginLabelParity(root, reporters);
  checkFulfillmentUnfulfilledStatusParity(root, reporters);
  checkPromoRedemptionsParity(root, reporters);
  checkStripeOrdersLookupParity(root, reporters);
  checkRetiredNetlifyAndLoyaltyDocParity(root, reporters);
  checkEditingGuideParity(root, reporters);
  checkJournalRedirectDocParity(root, reporters);
  checkEditorDocsHiddenKeysAndDriftParity(root, reporters);
  checkCloudflareBuildAndMinifierParity(root, reporters);
  checkWorkerRuntimeContractParity(root, reporters);
  checkProjectQuizAndRitualParity(root, reporters);
  checkDeveloperGuidesFontShippingCmsParity(root, reporters);
  checkLocalQaAndHooksParity(root, reporters);
  checkCmsAndReadmeDocsParity(root, reporters);
  checkWorkerStripeDocsParity(root, reporters);
  checkFrontendModuleAndTestStackParity(root, reporters);
  checkCheckoutModuleAttributionParity(root, reporters);
  checkLazyModuleDocsParity(root, reporters);
  checkTestAndCiRunnerDocsParity(root, reporters);
  checkGuidesContractParity(root, reporters);
  checkDeployAndCiDocsParity(root, reporters);
  checkStateAndWranglerConfigParity(root, reporters);
  checkBatch76DocSyncParity(root, reporters);
  // workers/wrangler.toml.example was retired in favor of single-source
  // workers/wrangler.toml + repo-hygiene's runWorkerConfigHygiene check.
}

module.exports = {
  extractBalancedBlock,
  stripJsComments,
  extractYamlChildKeys,
  extractHiddenCmsKeys,
  checkWorkerRouteParity,
  checkStateModuleParity,
  checkD1SchemaParity,
  checkStripeWebhookEventParity,
  checkCronJobParity,
  checkNpmScriptParity,
  checkCiWorkflowParity,
  checkBrowserAnalyticsParity,
  checkOwnerAlertParity,
  checkDevelopmentGuideParity,
  checkProjectI18nParity,
  checkTestInfraParity,
  checkA11yGateDocParity,
  checkGiftCardLedgerRpcParity,
  checkGiftCardDeliveriesExportParity,
  checkStateLayerContractParity,
  checkSetupGuideWebhookParity,
  checkSetupGuideHiddenFieldsParity,
  checkOwnerGuideLoginLabelParity,
  checkFulfillmentUnfulfilledStatusParity,
  checkPromoRedemptionsParity,
  checkStripeOrdersLookupParity,
  checkRetiredNetlifyAndLoyaltyDocParity,
  checkEditingGuideParity,
  checkJournalRedirectDocParity,
  checkEditorDocsHiddenKeysAndDriftParity,
  checkCloudflareBuildAndMinifierParity,
  checkWorkerRuntimeContractParity,
  checkProjectQuizAndRitualParity,
  checkDeveloperGuidesFontShippingCmsParity,
  checkLocalQaAndHooksParity,
  checkCmsAndReadmeDocsParity,
  checkWorkerStripeDocsParity,
  checkFrontendModuleAndTestStackParity,
  checkCheckoutModuleAttributionParity,
  checkLazyModuleDocsParity,
  checkTestAndCiRunnerDocsParity,
  checkGuidesContractParity,
  checkDeployAndCiDocsParity,
  checkStateAndWranglerConfigParity,
  checkBatch76DocSyncParity,
  runDocParityChecks
};

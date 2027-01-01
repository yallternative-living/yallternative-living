/**
 * @fileoverview Node-only unit tests for scripts/lib/i18n-tooling.js.
 *
 * Verifies every exported rule, matcher, Puppeteer surface opener (via a
 * lightweight mock page), and utility helper without launching a browser, so
 * this suite runs in the CI `qa` job with `PUPPETEER_SKIP_DOWNLOAD=true`.
 *
 * Run: node scripts/i18n-tooling.test.js
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const tooling = require("./lib/i18n-tooling.js");
const newStrings = require("./i18n-new-strings.js");
const { createMockElement } = require("./lib/mock-dom.js");

let passed = 0;
let failed = 0;

function assert(condition, label, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ " + label + (detail ? "\n      " + detail : ""));
  }
}

function assertEqual(actual, expected, label) {
  assert(
    actual === expected,
    label,
    "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual)
  );
}

function makeEl(opts) {
  const el = createMockElement(
    opts.tagName || "div",
    opts.nodeType !== undefined ? { overrides: { nodeType: opts.nodeType } } : {}
  );
  if (opts.id) el.id = opts.id;
  if (opts.classes) el.classList.add(...opts.classes);
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) el.setAttribute(k, v);
  }
  return el;
}

function getHttp(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: port, path: reqPath, method: "GET" },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: body }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

(async () => {
  console.log("Running i18n-tooling pins...\n");

  // -------------------------------------------------------------------------
  // 1. Module exports & browserless load safety
  // -------------------------------------------------------------------------
  const expectedExports = [
    "DOM_SKIP_RULES",
    "shouldSkipElement",
    "installDomSkipHelper",
    "templateIsSpecificEnough",
    "buildTemplateMatchers",
    "matchingTemplateKey",
    "openSearchModal",
    "openQuizModal",
    "createStaticServer",
    "pause",
    "readJsonIfPresent"
  ];
  expectedExports.forEach((name) => {
    assert(tooling[name] !== undefined, "i18n-tooling exports " + name);
  });

  const toolingSrc = fs.readFileSync(path.join(ROOT, "scripts/lib/i18n-tooling.js"), "utf8");
  assert(
    !/require\(\s*["']puppeteer["']\s*\)/.test(toolingSrc),
    "i18n-tooling.js does not require('puppeteer') at module load time"
  );

  // -------------------------------------------------------------------------
  // 2. DOM_SKIP_RULES parity with assets/js/translator-engine.js & shouldSkipElement
  // -------------------------------------------------------------------------
  const translatorSrc = fs.readFileSync(path.join(ROOT, "assets/js/translator-engine.js"), "utf8");
  const skipFnMatch = translatorSrc.match(/function shouldSkipElement\(el\)\s*\{[\s\S]*?\n {2}\}/);
  assert(Boolean(skipFnMatch), "located shouldSkipElement() in assets/js/translator-engine.js");
  const skipFnSrc = skipFnMatch ? skipFnMatch[0] : "";

  assert(
    Array.isArray(tooling.DOM_SKIP_RULES.tags) && tooling.DOM_SKIP_RULES.tags.length >= 6,
    "DOM_SKIP_RULES.tags is a non-empty array"
  );
  assert(
    Array.isArray(tooling.DOM_SKIP_RULES.classes) && tooling.DOM_SKIP_RULES.classes.length >= 7,
    "DOM_SKIP_RULES.classes is a non-empty array"
  );
  assert(
    Array.isArray(tooling.DOM_SKIP_RULES.ids) && tooling.DOM_SKIP_RULES.ids.length >= 2,
    "DOM_SKIP_RULES.ids is a non-empty array"
  );

  // Serializable for page.evaluate()
  // eslint-disable-next-line no-restricted-syntax -- intentionally verifies JSON-serializability for page.evaluate()
  const roundTripped = JSON.parse(JSON.stringify(tooling.DOM_SKIP_RULES));
  assertEqual(
    JSON.stringify(roundTripped),
    JSON.stringify(tooling.DOM_SKIP_RULES),
    "DOM_SKIP_RULES is cleanly JSON-serializable for page.evaluate"
  );

  tooling.DOM_SKIP_RULES.tags.forEach((tag) => {
    assert(
      skipFnSrc.indexOf('"' + tag + '"') !== -1,
      "translator.js shouldSkipElement includes tag " + tag
    );
    assert(
      tooling.shouldSkipElement(makeEl({ tagName: tag.toLowerCase() })),
      "shouldSkipElement skips <" + tag.toLowerCase() + ">"
    );
  });

  tooling.DOM_SKIP_RULES.classes.forEach((cls) => {
    assert(
      skipFnSrc.indexOf('"' + cls + '"') !== -1,
      "translator.js shouldSkipElement includes class " + cls
    );
    assert(
      tooling.shouldSkipElement(makeEl({ classes: [cls] })),
      "shouldSkipElement skips ." + cls
    );
  });

  tooling.DOM_SKIP_RULES.ids.forEach((id) => {
    assert(
      skipFnSrc.indexOf('"' + id + '"') !== -1,
      "translator.js shouldSkipElement includes id #" + id
    );
    assert(tooling.shouldSkipElement(makeEl({ id: id })), "shouldSkipElement skips #" + id);
  });

  assert(
    tooling.shouldSkipElement(makeEl({ attrs: { translate: "no" } })),
    'shouldSkipElement skips translate="no"'
  );
  assert(
    !tooling.shouldSkipElement(makeEl({ tagName: "P", classes: ["copy"] })),
    "shouldSkipElement does not skip ordinary paragraphs"
  );
  assert(!tooling.shouldSkipElement(null), "shouldSkipElement returns false for null");
  assert(
    !tooling.shouldSkipElement(makeEl({ nodeType: 3, tagName: "SCRIPT" })),
    "shouldSkipElement returns false for non-element nodes"
  );
  assert(
    tooling.shouldSkipElement(makeEl({ classes: ["custom-skip"] }), {
      tags: [],
      classes: ["custom-skip"],
      ids: []
    }),
    "shouldSkipElement respects custom rules argument"
  );

  // -------------------------------------------------------------------------
  // 3. Template specificity & matcher parity with i18n-new-strings.js
  // -------------------------------------------------------------------------
  assertEqual(
    newStrings.templateIsSpecificEnough,
    tooling.templateIsSpecificEnough,
    "i18n-new-strings re-exports templateIsSpecificEnough from i18n-tooling"
  );
  assertEqual(
    newStrings.buildTemplateMatchers,
    tooling.buildTemplateMatchers,
    "i18n-new-strings re-exports buildTemplateMatchers from i18n-tooling"
  );
  assertEqual(
    newStrings.matchingTemplateKey,
    tooling.matchingTemplateKey,
    "i18n-new-strings re-exports matchingTemplateKey from i18n-tooling"
  );

  const enDoc = tooling.readJsonIfPresent("assets/data/locales/en.json");
  assert(Boolean(enDoc && enDoc.phrases), "readJsonIfPresent loads assets/data/locales/en.json");
  const allTplKeys = Object.keys(enDoc.phrases).filter(
    (k) =>
      k.indexOf("tpl.") === 0 &&
      typeof enDoc.phrases[k] === "string" &&
      enDoc.phrases[k].indexOf("{") !== -1
  );
  const matchers = tooling.buildTemplateMatchers(enDoc.phrases);
  const matcherKeySet = new Set(matchers.map((m) => m.key));
  const excludedTplKeys = allTplKeys.filter((k) => !matcherKeySet.has(k));

  assert(allTplKeys.length >= 10, "en.json has tpl.* entries to compile", allTplKeys.length);
  assert(
    excludedTplKeys.length >= 1,
    "broad tpl.* entries are excluded by templateIsSpecificEnough",
    excludedTplKeys.length
  );
  assert(!matcherKeySet.has("tpl.variantFor"), "tpl.variantFor is excluded from matchers");
  assert(
    !matcherKeySet.has("tpl.bundleVariantLabel"),
    "tpl.bundleVariantLabel is excluded from matchers"
  );
  assertEqual(
    tooling.matchingTemplateKey(matchers, "Aromatherapy mist for the threshold."),
    null,
    "ordinary prose with 'for' is not swallowed by tpl.variantFor"
  );
  assertEqual(
    tooling.matchingTemplateKey(matchers, "Enlarge photo of Sleep Salve"),
    "tpl.enlargePhoto",
    "specific tpl.* template matches filled string"
  );

  // -------------------------------------------------------------------------
  // 4. Puppeteer surface openers (mock page, no real Chromium needed)
  // -------------------------------------------------------------------------
  function createMockPage(elements) {
    const calls = [];
    const origDocument = global.document;
    const origEvent = global.Event;
    return {
      calls: calls,
      page: {
        evaluate: async function (fn, arg) {
          calls.push({ fn: fn.toString(), arg: arg });
          global.document = {
            getElementById: function (id) {
              return elements[id] || null;
            },
            querySelector: function (sel) {
              return elements[sel] || null;
            }
          };
          global.Event = function MockEvent(type, opts) {
            this.type = type;
            this.bubbles = Boolean(opts && opts.bubbles);
          };
          try {
            return fn(arg);
          } finally {
            if (origDocument === undefined) delete global.document;
            else global.document = origDocument;
            if (origEvent === undefined) delete global.Event;
            else global.Event = origEvent;
          }
        }
      }
    };
  }

  let searchClicks = 0;
  const searchInput = {
    value: "",
    events: [],
    dispatchEvent: function (ev) {
      this.events.push(ev);
    }
  };
  const mockSearchIdle = createMockPage({
    globalSearchTrigger: {
      click: function () {
        searchClicks++;
      }
    },
    "#global-search-modal input[type='search'], #globalSearchInput": searchInput
  });
  await tooling.openSearchModal(mockSearchIdle.page);
  assertEqual(searchClicks, 1, "openSearchModal(page) clicks #globalSearchTrigger");
  assertEqual(
    mockSearchIdle.calls.length,
    1,
    "openSearchModal(page) does not touch input when idle"
  );
  assertEqual(searchInput.value, "", "idle openSearchModal leaves search input empty");

  await tooling.openSearchModal(mockSearchIdle.page, "salve");
  assertEqual(searchClicks, 2, "openSearchModal(page, query) clicks #globalSearchTrigger");
  assertEqual(searchInput.value, "salve", "openSearchModal(page, query) sets input value");
  assertEqual(searchInput.events.length, 1, "openSearchModal(page, query) dispatches input event");
  assertEqual(searchInput.events[0].type, "input", "dispatched event type is 'input'");
  assertEqual(searchInput.events[0].bubbles, true, "dispatched input event bubbles");

  let quizClicks = 0;
  const mockQuiz = createMockPage({
    "open-apothecary-quiz-btn": {
      click: function () {
        quizClicks++;
      }
    }
  });
  await tooling.openQuizModal(mockQuiz.page);
  assertEqual(quizClicks, 1, "openQuizModal(page) clicks #open-apothecary-quiz-btn");

  const mockWindow = {};
  const injectedCalls = [];
  const mockHelperPage = {
    evaluate: async function (scriptOrFn) {
      injectedCalls.push(scriptOrFn);
      if (typeof scriptOrFn === "string") {
        vm.runInNewContext(scriptOrFn, { window: mockWindow });
      }
    }
  };
  await tooling.installDomSkipHelper(mockHelperPage);
  assertEqual(injectedCalls.length, 1, "installDomSkipHelper evaluates once on page");
  assertEqual(
    typeof injectedCalls[0],
    "string",
    "installDomSkipHelper passes an evaluable string script (CSP-safe)"
  );
  assertEqual(
    typeof mockWindow.__ylShouldSkipElement,
    "function",
    "installDomSkipHelper binds window.__ylShouldSkipElement"
  );
  assert(
    mockWindow.__ylShouldSkipElement(makeEl({ tagName: "script" })),
    "window.__ylShouldSkipElement(el) skips default DOM_SKIP_RULES tags when rules omitted"
  );
  assert(
    mockWindow.__ylShouldSkipElement(makeEl({ classes: ["notranslate"] })),
    "window.__ylShouldSkipElement(el) skips default DOM_SKIP_RULES classes when rules omitted"
  );
  assert(
    mockWindow.__ylShouldSkipElement(makeEl({ id: "langSelectorWrap" })),
    "window.__ylShouldSkipElement(el) skips default DOM_SKIP_RULES ids when rules omitted"
  );
  assert(
    !mockWindow.__ylShouldSkipElement(makeEl({ tagName: "P", classes: ["copy"] })),
    "window.__ylShouldSkipElement(el) does not skip ordinary paragraphs"
  );
  assert(
    mockWindow.__ylShouldSkipElement(makeEl({ classes: ["custom-skip"] }), {
      tags: [],
      classes: ["custom-skip"],
      ids: []
    }),
    "window.__ylShouldSkipElement(el, rules) respects explicit custom rules"
  );

  // -------------------------------------------------------------------------
  // 5. pause, readJsonIfPresent, createStaticServer
  // -------------------------------------------------------------------------
  const t0 = Date.now();
  await tooling.pause(15);
  assert(Date.now() - t0 >= 10, "pause resolves after delay");

  assertEqual(
    tooling.readJsonIfPresent("assets/data/does-not-exist-xyz.json"),
    null,
    "readJsonIfPresent returns null for missing relative file"
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-i18n-tooling-"));
  let server = null;
  try {
    const absJson = path.join(tmpDir, "sample.json");
    fs.writeFileSync(absJson, JSON.stringify({ hello: "world" }));
    const parsedAbs = tooling.readJsonIfPresent(absJson);
    assertEqual(parsedAbs && parsedAbs.hello, "world", "readJsonIfPresent reads absolute path");
    const parsedRel = tooling.readJsonIfPresent("sample.json", tmpDir);
    assertEqual(parsedRel && parsedRel.hello, "world", "readJsonIfPresent reads relative to root");

    fs.writeFileSync(path.join(tmpDir, "index.html"), "<html>ok</html>");
    server = await tooling.createStaticServer(0, tmpDir);
    const port = server.address().port;
    const res = await getHttp(port, "/index.html");
    assertEqual(res.status, 200, "createStaticServer serves files on loopback");
    assert(res.body.indexOf("ok") !== -1, "createStaticServer returns file content");
  } finally {
    if (server) await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // 6. Zero duplicated definitions across the three scripts
  // -------------------------------------------------------------------------
  const extractSrc = fs.readFileSync(path.join(ROOT, "scripts/extract-i18n-strings.js"), "utf8");
  const coverageSrc = fs.readFileSync(path.join(ROOT, "scripts/i18n-coverage-report.js"), "utf8");
  const newStringsSrc = fs.readFileSync(path.join(ROOT, "scripts/i18n-new-strings.js"), "utf8");

  [
    ["extract-i18n-strings.js", extractSrc],
    ["i18n-coverage-report.js", coverageSrc],
    ["i18n-new-strings.js", newStringsSrc]
  ].forEach(([name, src]) => {
    assert(
      src.indexOf("./lib/i18n-tooling.js") !== -1,
      name + " imports scripts/lib/i18n-tooling.js"
    );
    assert(src.indexOf("SKIP_TAGS") === -1, name + " has no local SKIP_TAGS");
    assert(src.indexOf("SKIP_CLASSES") === -1, name + " has no local SKIP_CLASSES");
    assert(
      !/function\s+shouldSkipElement\b/.test(src),
      name + " has no local shouldSkipElement definition"
    );
    assert(
      !/function\s+buildTemplateMatchers\b/.test(src),
      name + " has no local buildTemplateMatchers definition"
    );
    assert(
      !/function\s+matchingTemplateKey\b/.test(src),
      name + " has no local matchingTemplateKey definition"
    );
    assert(
      !/function\s+createStaticServer\b/.test(src),
      name + " has no local createStaticServer definition"
    );
    assert(
      !/\b(?:const|let|var|function)\s+pause\b/.test(src),
      name + " has no local pause definition"
    );
    assert(
      !/function\s+readJsonIfPresent\b/.test(src),
      name + " has no local readJsonIfPresent definition"
    );
    assert(!/\bconst\s+digest\s*=/.test(src), name + " has no inline SHA-1 digest helper");
  });

  assert(
    extractSrc.indexOf("installDomSkipHelper") !== -1 &&
      extractSrc.indexOf("window.__ylShouldSkipElement") !== -1,
    "extract-i18n-strings.js injects and uses window.__ylShouldSkipElement"
  );
  assert(
    coverageSrc.indexOf("installDomSkipHelper") !== -1 &&
      coverageSrc.indexOf("window.__ylShouldSkipElement") !== -1,
    "i18n-coverage-report.js injects and uses window.__ylShouldSkipElement"
  );
  assert(
    extractSrc.indexOf("digestEnglish") !== -1 && extractSrc.indexOf("./build-site-data.js") !== -1,
    "extract-i18n-strings.js imports digestEnglish from build-site-data.js"
  );
  assert(
    coverageSrc.indexOf("enableDispatchCountdown = false") !== -1 &&
      coverageSrc.indexOf("window.YLCart.addItem") !== -1,
    "i18n-coverage-report.js preserves deterministic cart-drawer setup"
  );

  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("i18n-tooling.test.js crashed:", err);
  process.exit(1);
});

/**
 * @fileoverview Unit tests for scripts/optimize-images.js
 * Run: node scripts/optimize-images.test.js
 */

const fs = require("fs");

// Mocking 'sharp' module for optimizeOne testing
const Module = require("module");
const originalRequire = Module.prototype.require;

let mockedTasks = [];
let writeMockFiles = false;

Module.prototype.require = function (moduleName) {
  if (moduleName === "sharp") {
    const sharpMock = (srcPath) => {
      let currentWidth = null;

      const instance = {
        metadata: async () => ({ width: 1200, height: 1020 }),
        resize: (opts) => {
          currentWidth = opts.width;
          return instance;
        },
        webp: () => instance,
        avif: () => instance,
        toFile: async (outPath) => {
          mockedTasks.push({ srcPath, outPath, width: currentWidth });
          if (writeMockFiles) {
            fs.writeFileSync(outPath, "mock-variant-bytes");
          }
          return { size: 5000 };
        }
      };
      return instance;
    };
    return sharpMock;
  }
  return originalRequire.apply(this, arguments);
};

const optimizeScript = require("./optimize-images.js");

let passed = 0;
let failed = 0;

function check(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

async function runTests() {
  console.log("Running optimize-images.js unit tests...\n");

  /* 1. shouldSkip */
  check(optimizeScript.shouldSkip("logo.jpg"), "shouldSkip skips logo.jpg");
  /* logo.png is deliberately NOT skipped any more (live audit 2026-09-02,
     H-1): skipping it shipped a 512x512, 201KB PNG into a 48x48 header box
     on every page. It gets its own 48/96/144 DPR ladder instead. */
  check(!optimizeScript.shouldSkip("logo.png"), "shouldSkip no longer skips logo.png");
  check(optimizeScript.shouldSkip("favicon.ico"), "shouldSkip skips favicon.ico");
  check(optimizeScript.shouldSkip("favicon-32x32.png"), "shouldSkip skips favicon variants");
  check(!optimizeScript.shouldSkip("product-1.jpg"), "shouldSkip includes product-1.jpg");
  check(!optimizeScript.shouldSkip("product-2.png"), "shouldSkip includes product-2.png");

  /* 2. loadExistingManifest */
  const originalExistsSync = fs.existsSync;
  fs.existsSync = (p) => {
    if (p.endsWith("image-manifest.js")) return false;
    return originalExistsSync(p);
  };

  const emptyManifest = optimizeScript.loadExistingManifest();
  check(
    Object.keys(emptyManifest).length === 0,
    "loadExistingManifest returns empty object if file is missing"
  );

  fs.existsSync = originalExistsSync;

  /* 3. writeManifest */
  const originalWriteFileSync = fs.writeFileSync;
  const originalMkdirSync = fs.mkdirSync;

  let writtenPath = null;
  let writtenData = null;
  fs.writeFileSync = (p, data) => {
    writtenPath = p;
    writtenData = data;
  };
  fs.mkdirSync = () => {}; // mock mkdirSync safely

  const testManifest = {
    "assets/img/test.jpg": {
      key: "assets/img/test.jpg",
      width: 1200,
      height: 1020,
      size: 15000,
      variants: {
        avif: [
          { width: 480, file: "assets/img-optimized/test-480.avif" },
          { width: 800, file: "assets/img-optimized/test-800.avif" },
          { width: 1200, file: "assets/img-optimized/test.avif" }
        ],
        webp: [
          { width: 480, file: "assets/img-optimized/test-480.webp" },
          { width: 800, file: "assets/img-optimized/test-800.webp" },
          { width: 1200, file: "assets/img-optimized/test.webp" }
        ]
      }
    },
    "assets/img/placeholder-coming-soon-1200.png": {
      key: "assets/img/placeholder-coming-soon-1200.png",
      width: 1200,
      height: 1200,
      size: 42000,
      variants: {
        avif: [
          { width: 480, file: "assets/img-optimized/placeholder-coming-soon-1200-480.avif" },
          { width: 800, file: "assets/img-optimized/placeholder-coming-soon-1200-800.avif" },
          { width: 1200, file: "assets/img-optimized/placeholder-coming-soon-1200.avif" }
        ],
        webp: [
          { width: 480, file: "assets/img-optimized/placeholder-coming-soon-1200-480.webp" },
          { width: 800, file: "assets/img-optimized/placeholder-coming-soon-1200-800.webp" },
          { width: 1200, file: "assets/img-optimized/placeholder-coming-soon-1200.webp" }
        ]
      }
    },
    "assets/img/standalone.webp": {
      key: "assets/img/standalone.webp",
      width: 1000,
      height: 800,
      size: 22000,
      variants: {
        avif: [
          { width: 480, file: "assets/img-optimized/standalone-480.avif" },
          { width: 800, file: "assets/img-optimized/standalone-800.avif" },
          { width: 1000, file: "assets/img-optimized/standalone.avif" }
        ],
        webp: [
          { width: 480, file: "assets/img-optimized/standalone-480.webp" },
          { width: 800, file: "assets/img-optimized/standalone-800.webp" },
          { width: 1000, file: "assets/img/standalone.webp" }
        ]
      }
    },
    "assets/img/logo.png": {
      key: "assets/img/logo.png",
      width: 512,
      height: 512,
      size: 201000,
      variants: {
        avif: [
          { width: 48, file: "assets/img-optimized/logo-48.avif" },
          { width: 96, file: "assets/img-optimized/logo-96.avif" },
          { width: 144, file: "assets/img-optimized/logo-144.avif" },
          { width: 192, file: "assets/img-optimized/logo-192.avif" }
        ],
        webp: [
          { width: 48, file: "assets/img-optimized/logo-48.webp" },
          { width: 96, file: "assets/img-optimized/logo-96.webp" },
          { width: 144, file: "assets/img-optimized/logo-144.webp" },
          { width: 192, file: "assets/img-optimized/logo-192.webp" }
        ]
      }
    },
    "assets/img/collision.jpg": {
      key: "assets/img/collision.jpg",
      width: 1200,
      height: 900,
      size: 31000,
      variants: {
        avif: [
          { width: 480, file: "assets/img-optimized/collision-jpg-480.avif" },
          { width: 800, file: "assets/img-optimized/collision-jpg-800.avif" },
          { width: 1200, file: "assets/img-optimized/collision-jpg.avif" }
        ],
        webp: [
          { width: 480, file: "assets/img-optimized/collision-jpg-480.webp" },
          { width: 800, file: "assets/img-optimized/collision-jpg-800.webp" },
          { width: 1200, file: "assets/img-optimized/collision-jpg.webp" }
        ]
      }
    }
  };

  await optimizeScript.writeManifest(testManifest);
  check(writtenPath.endsWith("image-manifest.js"), "writeManifest writes to correct path");
  check(
    writtenData.includes("window.YL_IMAGES = (function ()"),
    "writeManifest emits compact IIFE hydrator"
  );
  check(
    !writtenData.includes("15000") && !writtenData.includes("201000"),
    "writeManifest omits build-only source byte sizes from browser bundle"
  );
  check(
    !writtenData.includes("assets/img-optimized/test-480.avif"),
    "writeManifest does not repeat deterministic variant paths in serialized rows"
  );

  const hydratedSandbox = { window: {} };
  require("vm").runInNewContext(writtenData, hydratedSandbox);
  const hydrated = hydratedSandbox.window.YL_IMAGES;
  for (const [k, expected] of Object.entries(testManifest)) {
    const actual = hydrated[k];
    const expectedWithoutSize = {
      key: expected.key,
      width: expected.width,
      height: expected.height,
      variants: expected.variants
    };
    check(
      JSON.stringify(actual) === JSON.stringify(expectedWithoutSize),
      "writeManifest hydrates exact runtime shape for " + k
    );
    check(
      actual && !Object.hasOwn(actual, "size"),
      "hydrated manifest entry omits build-only size for " + k
    );
  }

  fs.writeFileSync = originalWriteFileSync;
  fs.mkdirSync = originalMkdirSync;

  /* 4. optimizeOne */
  const originalStatSync = fs.statSync;
  fs.statSync = () => {
    return { size: 102400 }; // Mock stat size for original image
  };

  mockedTasks = []; // reset

  const result = await optimizeScript.optimizeOne("mock-product.jpg");

  check(result.key === "assets/img/mock-product.jpg", "optimizeOne returns correct key");
  check(result.width === 1200, "optimizeOne returns correct source width");
  check(result.height === 1020, "optimizeOne returns correct source height");
  check(result.size === 102400, "optimizeOne returns correct source size");

  // Verify tasks generated

  // 480 webp + avif, 800 webp + avif, 1200 webp + avif = 6 total tasks
  check(mockedTasks.length === 6, "optimizeOne generates expected number of resizing tasks");

  // Check output paths in manifest result
  const avifFiles = result.variants.avif.map((v) => v.file);
  const webpFiles = result.variants.webp.map((v) => v.file);

  check(
    avifFiles.includes("assets/img-optimized/mock-product-480.avif"),
    "optimizeOne manifest includes 480w avif in assets/img-optimized/"
  );
  check(
    avifFiles.includes("assets/img-optimized/mock-product-800.avif"),
    "optimizeOne manifest includes 800w avif in assets/img-optimized/"
  );
  check(
    avifFiles.includes("assets/img-optimized/mock-product.avif"),
    "optimizeOne manifest includes full-size avif in assets/img-optimized/"
  );

  check(
    webpFiles.includes("assets/img-optimized/mock-product-480.webp"),
    "optimizeOne manifest includes 480w webp in assets/img-optimized/"
  );
  check(
    webpFiles.includes("assets/img-optimized/mock-product-800.webp"),
    "optimizeOne manifest includes 800w webp in assets/img-optimized/"
  );
  check(
    webpFiles.includes("assets/img-optimized/mock-product.webp"),
    "optimizeOne manifest includes full-size webp in assets/img-optimized/"
  );
  check(
    mockedTasks.every((t) => t.outPath.includes("assets/img-optimized/")),
    "optimizeOne writes all generated variants into assets/img-optimized/"
  );

  fs.statSync = originalStatSync;

  /* 5. resolveSourceImages: collision-safe naming & standalone WebP detection */
  const resolved = optimizeScript.resolveSourceImages([
    "beard-salve.jpg",
    "shea-butter.jpg",
    "shea-butter.webp",
    "sample.jpg",
    "sample.png",
    "iphone-photo.webp",
    "logo.jpg",
    "logo.png",
    "favicon-32.png",
    "favicon-custom.webp"
  ]);
  const byFile = Object.fromEntries(resolved.map((r) => [r.filename, r]));
  check(
    byFile["beard-salve.jpg"] &&
      byFile["beard-salve.jpg"].variantPrefix === "beard-salve" &&
      !byFile["beard-salve.jpg"].colliding,
    "non-colliding .jpg preserves existing variant prefix without extension token"
  );
  check(
    byFile["shea-butter.jpg"] &&
      byFile["shea-butter.jpg"].variantPrefix === "shea-butter-jpg" &&
      byFile["shea-butter.jpg"].colliding &&
      byFile["shea-butter.webp"] &&
      byFile["shea-butter.webp"].variantPrefix === "shea-butter-webp" &&
      byFile["shea-butter.webp"].colliding,
    "standalone .webp sharing a stem with an existing .jpg receives collision-safe variant prefixes"
  );
  check(
    byFile["sample.jpg"] &&
      byFile["sample.jpg"].variantPrefix === "sample-jpg" &&
      byFile["sample.jpg"].colliding,
    "colliding sample.jpg gets deterministic sample-jpg variant prefix"
  );
  check(
    byFile["sample.png"] &&
      byFile["sample.png"].variantPrefix === "sample-png" &&
      byFile["sample.png"].colliding,
    "colliding sample.png gets deterministic sample-png variant prefix"
  );
  check(
    byFile["iphone-photo.webp"] &&
      byFile["iphone-photo.webp"].variantPrefix === "iphone-photo" &&
      !byFile["iphone-photo.webp"].colliding,
    "standalone .webp source is discovered with its base prefix"
  );
  check(
    !byFile["favicon-32.png"] && !byFile["favicon-custom.webp"],
    "favicon* files (including .webp) are still skipped"
  );
  check(
    byFile["logo.png"] &&
      byFile["logo.png"].variantPrefix === "logo" &&
      !byFile["logo.png"].colliding,
    "skipped logo.jpg does not force a collision prefix onto logo.png"
  );

  let sameExtThrew = false;
  try {
    optimizeScript.resolveSourceImages(["dup.jpg", "dup.JPG"]);
  } catch (e) {
    sameExtThrew = /Basename collision/i.test(e.message);
  }
  check(sameExtThrew, "case-only same-extension collision (dup.jpg + dup.JPG) still throws");

  /* 6. optimizeOne with collision prefix & standalone WebP source */
  fs.statSync = () => ({ size: 51200 });
  mockedTasks = [];
  const jpgColl = await optimizeScript.optimizeOne("sample.jpg", { variantPrefix: "sample-jpg" });
  const pngColl = await optimizeScript.optimizeOne("sample.png", { variantPrefix: "sample-png" });
  const jpgAll = jpgColl.variants.avif.concat(jpgColl.variants.webp).map((v) => v.file);
  const pngAll = pngColl.variants.avif.concat(pngColl.variants.webp).map((v) => v.file);
  const overlap = jpgAll.filter((f) => pngAll.includes(f));
  check(
    overlap.length === 0 &&
      jpgAll.includes("assets/img-optimized/sample-jpg-480.avif") &&
      pngAll.includes("assets/img-optimized/sample-png-480.avif"),
    "colliding sample.jpg and sample.png emit distinct, non-overlapping AVIF and WebP entries in assets/img-optimized/"
  );

  mockedTasks = [];
  const webpRes = await optimizeScript.optimizeOne("iphone-photo.webp", {
    variantPrefix: "iphone-photo"
  });
  check(
    webpRes.variants.webp.some((v) => v.file === "assets/img/iphone-photo.webp") &&
      webpRes.variants.webp.some((v) => v.file === "assets/img-optimized/iphone-photo-480.webp") &&
      webpRes.variants.avif.some((v) => v.file === "assets/img-optimized/iphone-photo.avif") &&
      !mockedTasks.some((t) => t.outPath.endsWith("/iphone-photo.webp")),
    "standalone .webp source reuses itself for full-size WebP without overwriting in place and emits resized WebP + AVIF into assets/img-optimized/"
  );
  check(
    optimizeScript.variantPrefixMatches(webpRes, "iphone-photo"),
    "variantPrefixMatches accepts assets/img-optimized/ variants plus standalone .webp source fallback"
  );
  fs.statSync = originalStatSync;

  /* 7. validateImageDir rejects unconverted .heic files and classifies same-stem .jpg + .webp */
  const os = require("os");
  const path = require("path");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-opt-test-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "raw-iphone.heic"), "fake");
    let heicRejected = false;
    try {
      optimizeScript.validateImageDir(tmpDir);
    } catch (e) {
      heicRejected = /Unconverted HEIC\/HEIF/i.test(e.message);
    }
    check(heicRejected, "validateImageDir rejects unconverted .heic files");

    fs.unlinkSync(path.join(tmpDir, "raw-iphone.heic"));
    fs.writeFileSync(path.join(tmpDir, "shea-butter.jpg"), "fake");
    fs.writeFileSync(path.join(tmpDir, "shea-butter.webp"), "fake");
    const report = optimizeScript.validateImageDir(tmpDir);
    check(
      report.sources.length === 2 &&
        report.collidingPairs.length === 2 &&
        report.collidingPairs.includes("shea-butter.jpg -> shea-butter-jpg") &&
        report.collidingPairs.includes("shea-butter.webp -> shea-butter-webp"),
      "validateImageDir passes same-stem shea-butter.jpg + shea-butter.webp with collision-safe prefixes"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  /* 8. Missing sharp fails in CI (non-Netlify) or with --require-sharp, degrades on Netlify/local */
  const { spawnSync } = require("child_process");
  const missingSharpLoader =
    'const M = require("module");' +
    "const orig = M.prototype.require;" +
    "M.prototype.require = function (name) {" +
    '  if (name === "sharp") { const e = new Error("Cannot find module sharp"); e.code = "MODULE_NOT_FOUND"; throw e; }' +
    "  return orig.apply(this, arguments);" +
    "};" +
    'require("./scripts/optimize-images.js");';
  const rootDir = path.join(__dirname, "..");

  const ciEnv = { ...process.env, CI: "true" };
  delete ciEnv.NETLIFY;
  const ciRes = spawnSync(process.execPath, ["-e", missingSharpLoader], {
    cwd: rootDir,
    env: ciEnv,
    encoding: "utf8"
  });
  check(
    ciRes.status === 1 && /Error: \[optimize-images\] sharp is not installed/.test(ciRes.stderr),
    "missing sharp exits 1 with Error message when CI=true and NETLIFY is unset"
  );

  const strictEnv = { ...process.env };
  delete strictEnv.CI;
  delete strictEnv.NETLIFY;
  const strictRes = spawnSync(
    process.execPath,
    ["-e", missingSharpLoader, "--", "--require-sharp"],
    {
      cwd: rootDir,
      env: strictEnv,
      encoding: "utf8"
    }
  );
  check(
    strictRes.status === 1 &&
      /Error: \[optimize-images\] sharp is not installed/.test(strictRes.stderr),
    "missing sharp exits 1 when --require-sharp is passed"
  );

  const netlifyEnv = { ...process.env, CI: "true", NETLIFY: "true" };
  const netlifyRes = spawnSync(process.execPath, ["-e", missingSharpLoader], {
    cwd: rootDir,
    env: netlifyEnv,
    encoding: "utf8"
  });
  check(
    netlifyRes.status === 0 && /skipping image optimization/.test(netlifyRes.stderr),
    "missing sharp degrades gracefully (exit 0) when NETLIFY=true"
  );

  /* 9. Verify .github/workflows/cms-publish.yml and shared cms-compile.js run incremental optimize-images.js */
  const cmsWorkflow = fs.readFileSync(
    path.join(rootDir, ".github", "workflows", "cms-publish.yml"),
    "utf8"
  );
  const cmsWorkflowCode = cmsWorkflow
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const cmsCompileSrc = fs.readFileSync(path.join(rootDir, "scripts", "cms-compile.js"), "utf8");
  check(
    !cmsWorkflowCode.includes("optimize-images.js --check") && !cmsCompileSrc.includes("--check"),
    "cms-publish.yml and cms-compile.js must not pass --check to optimize-images.js"
  );
  check(
    /run_content_qa\(\)\s*\{[\s\S]*?node scripts\/optimize-images\.js &&\s*\n[\s\S]*?node scripts\/build-site-data\.js &&\s*\n[\s\S]*?node scripts\/qa-check\.js/.test(
      cmsWorkflowCode
    ),
    "cms-publish.yml run_content_qa must run incremental optimize-images.js before build-site-data.js and qa-check.js"
  );
  check(
    /Compile Data & Run Sanity Gates[\s\S]*?node scripts\/cms-compile\.js --base-head "\$BASE_HEAD"/.test(
      cmsWorkflowCode
    ) &&
      /scripts\/optimize-images\.js[\s\S]*?scripts\/build-site-data\.js[\s\S]*?"add", "-A"[\s\S]*?"commit"/.test(
        cmsCompileSrc
      ),
    "cms-publish.yml compile step must invoke shared scripts/cms-compile.js which runs incremental optimize-images.js before build-site-data.js and git add -A && git commit"
  );
  check(
    /clean_working_tree\(\)\s*\{[\s\S]*?git checkout -q -- \.[\s\S]*?git clean -q -fd/.test(
      cmsWorkflowCode
    ),
    "cms-publish.yml must preserve clean_working_tree (git checkout -q -- . and git clean -q -fd)"
  );

  /* 10. Pruning deleted sources, orphaned variants, collision cleanup, targeted runs, and --check */
  const makeTempWorkspace = () => {
    const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yl-opt-prune-"));
    const wsImg = path.join(wsRoot, "assets", "img");
    const wsOpt = path.join(wsRoot, "assets", "img-optimized");
    const wsManifest = path.join(wsRoot, "assets", "js", "image-manifest.js");
    fs.mkdirSync(wsImg, { recursive: true });
    fs.mkdirSync(wsOpt, { recursive: true });
    fs.mkdirSync(path.dirname(wsManifest), { recursive: true });
    return { wsRoot, wsImg, wsOpt, wsManifest };
  };

  writeMockFiles = true;
  try {
    /* 10a. Standalone .webp deletion prunes manifest key and variants while skipping unchanged photos */
    {
      const { wsRoot, wsImg, wsOpt, wsManifest } = makeTempWorkspace();
      try {
        fs.writeFileSync(path.join(wsImg, "keep-photo.jpg"), "fake-jpg-source");
        fs.writeFileSync(path.join(wsImg, "cms-upload.webp"), "fake-webp-source");

        mockedTasks = [];
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        let manifest = optimizeScript.loadExistingManifest(wsManifest);
        check(
          Boolean(manifest["assets/img/keep-photo.jpg"]) &&
            Boolean(manifest["assets/img/cms-upload.webp"]),
          "initial full run populates both .jpg and standalone .webp keys in manifest"
        );
        check(
          fs.existsSync(path.join(wsOpt, "cms-upload-480.webp")) &&
            fs.existsSync(path.join(wsOpt, "cms-upload.avif")),
          "initial full run writes standalone .webp variants into assets/img-optimized/"
        );

        // Delete standalone .webp source (simulating CMS media deletion)
        fs.unlinkSync(path.join(wsImg, "cms-upload.webp"));

        let checkCaughtStaleWebp = false;
        try {
          await optimizeScript.run({ rootDir: wsRoot, argv: ["--check"] });
        } catch (e) {
          checkCaughtStaleWebp = /stale manifest key.*assets\/img\/cms-upload\.webp/i.test(
            e.message
          );
        }
        check(
          checkCaughtStaleWebp,
          "--check fails when manifest has a stale standalone .webp key missing from assets/img/"
        );

        mockedTasks = [];
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        manifest = optimizeScript.loadExistingManifest(wsManifest);
        const optFilesAfter = fs.readdirSync(wsOpt).sort();
        const rawManifest = fs.readFileSync(wsManifest, "utf8");
        check(
          !manifest["assets/img/cms-upload.webp"] && Boolean(manifest["assets/img/keep-photo.jpg"]),
          "standalone .webp deletion removes its key from image-manifest.js and keeps live keys"
        );
        check(
          mockedTasks.length === 0,
          "deleting a standalone .webp does not re-encode unchanged photos (incremental skip preserved)"
        );
        check(
          !optFilesAfter.some((f) => f.startsWith("cms-upload")),
          "standalone .webp deletion deletes all its variants from assets/img-optimized/"
        );
        check(
          optFilesAfter.includes("keep-photo.avif") &&
            optFilesAfter.includes("keep-photo.webp") &&
            fs.existsSync(path.join(wsImg, "keep-photo.jpg")),
          "standalone .webp deletion preserves unrelated variants and never deletes sources in assets/img/"
        );
        const prettier = require("prettier");
        const prettierConfig =
          (await prettier.resolveConfig(
            path.join(__dirname, "..", "assets", "js", "image-manifest.js")
          )) || {};
        const formattedAgain = await prettier.format(rawManifest, {
          ...prettierConfig,
          filepath: wsManifest
        });
        check(
          rawManifest.includes('["keep-photo.jpg", 1200, 1020, [480, 800]]') &&
            rawManifest === formattedAgain,
          "persisted manifest after pruning remains Prettier-formatted"
        );

        let checkPassedAfterPrune = true;
        try {
          await optimizeScript.run({ rootDir: wsRoot, argv: ["--check"] });
        } catch (e) {
          checkPassedAfterPrune = false;
        }
        check(checkPassedAfterPrune, "--check passes after standalone .webp deletion is pruned");
      } finally {
        fs.rmSync(wsRoot, { recursive: true, force: true });
      }
    }

    /* 10b. Legacy .jpg and .png deletion prunes keys and all matching .avif/.webp variants */
    {
      const { wsRoot, wsImg, wsOpt, wsManifest } = makeTempWorkspace();
      try {
        fs.writeFileSync(path.join(wsImg, "legacy.jpg"), "fake-jpg");
        fs.writeFileSync(path.join(wsImg, "badge.png"), "fake-png");
        fs.writeFileSync(path.join(wsImg, "survivor.jpg"), "fake-survivor");
        fs.writeFileSync(path.join(wsOpt, ".gitkeep"), "");

        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        fs.unlinkSync(path.join(wsImg, "legacy.jpg"));
        fs.unlinkSync(path.join(wsImg, "badge.png"));

        mockedTasks = [];
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        const manifest = optimizeScript.loadExistingManifest(wsManifest);
        const optFiles = fs.readdirSync(wsOpt).sort();
        check(
          !manifest["assets/img/legacy.jpg"] &&
            !manifest["assets/img/badge.png"] &&
            Boolean(manifest["assets/img/survivor.jpg"]),
          "legacy .jpg and .png deletions remove both keys from image-manifest.js"
        );
        check(
          !optFiles.some((f) => f.startsWith("legacy") || f.startsWith("badge")) &&
            optFiles.includes("survivor.avif") &&
            optFiles.includes("survivor.webp") &&
            optFiles.includes(".gitkeep"),
          "legacy .jpg and .png deletions remove matching .avif/.webp variants and keep non-variant files"
        );
      } finally {
        fs.rmSync(wsRoot, { recursive: true, force: true });
      }
    }

    /* 10c. Collision-prefix cleanup & zero remaining sources */
    {
      const { wsRoot, wsImg, wsOpt, wsManifest } = makeTempWorkspace();
      try {
        fs.writeFileSync(path.join(wsImg, "shea-butter.jpg"), "fake-jpg");
        fs.writeFileSync(path.join(wsImg, "shea-butter.webp"), "fake-webp");

        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        const beforeOpt = fs.readdirSync(wsOpt);
        check(
          beforeOpt.includes("shea-butter-jpg.avif") && beforeOpt.includes("shea-butter-webp.avif"),
          "colliding shea-butter.jpg + shea-butter.webp initially emit prefixed variants"
        );

        // Delete the colliding .webp file while keeping shea-butter.jpg
        fs.unlinkSync(path.join(wsImg, "shea-butter.webp"));
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        const manifest = optimizeScript.loadExistingManifest(wsManifest);
        const afterOpt = fs.readdirSync(wsOpt).sort();
        const referenced = optimizeScript.collectReferencedVariants(manifest);

        check(
          !manifest["assets/img/shea-butter.webp"] &&
            Boolean(manifest["assets/img/shea-butter.jpg"]),
          "deleting shea-butter.webp removes its key while keeping shea-butter.jpg"
        );
        check(
          optimizeScript.variantPrefixMatches(
            manifest["assets/img/shea-butter.jpg"],
            "shea-butter"
          ),
          "surviving shea-butter.jpg is re-encoded under its non-colliding shea-butter prefix"
        );
        check(
          !afterOpt.some(
            (f) => f.startsWith("shea-butter-jpg") || f.startsWith("shea-butter-webp")
          ),
          "old shea-butter-jpg and shea-butter-webp variants are removed from assets/img-optimized/"
        );
        check(
          afterOpt.length > 0 && afterOpt.every((f) => referenced.has(f)),
          "after collision cleanup, only variants referenced by the updated manifest remain on disk"
        );

        // Delete the final remaining source photo -> zero sources remain
        fs.unlinkSync(path.join(wsImg, "shea-butter.jpg"));
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        const emptyAfterAllDeleted = optimizeScript.loadExistingManifest(wsManifest);
        const optAfterAllDeleted = fs.readdirSync(wsOpt).filter((f) => /\.(avif|webp)$/i.test(f));
        check(
          Object.keys(emptyAfterAllDeleted).length === 0 && optAfterAllDeleted.length === 0,
          "deleting the last source photo persists an empty manifest and deletes all remaining variants"
        );
      } finally {
        fs.rmSync(wsRoot, { recursive: true, force: true });
      }
    }

    /* 10d. Targeted subset run skips global manifest and variant pruning */
    {
      const { wsRoot, wsImg, wsOpt, wsManifest } = makeTempWorkspace();
      try {
        fs.writeFileSync(path.join(wsImg, "tank-top.jpg"), "fake-tank-top");
        fs.writeFileSync(path.join(wsImg, "other-photo.jpg"), "fake-other");

        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        // Delete other-photo.jpg and add an unrelated orphan file, then run targeted subset on tank-top
        fs.unlinkSync(path.join(wsImg, "other-photo.jpg"));
        fs.writeFileSync(path.join(wsOpt, "stray-orphan-480.avif"), "orphan");
        fs.writeFileSync(path.join(wsImg, "tank-top.jpg"), "fake-tank-top-updated-bytes");

        mockedTasks = [];
        await optimizeScript.run({ rootDir: wsRoot, argv: ["tank-top"] });

        const manifest = optimizeScript.loadExistingManifest(wsManifest);
        const wsMeta = path.join(wsRoot, "scripts", "image-manifest-meta.json");
        const meta = optimizeScript.loadImageMeta(wsMeta);
        check(
          Boolean(manifest["assets/img/tank-top.jpg"]) &&
            !Object.hasOwn(manifest["assets/img/tank-top.jpg"], "size") &&
            meta["assets/img/tank-top.jpg"] === Buffer.byteLength("fake-tank-top-updated-bytes") &&
            mockedTasks.length > 0,
          "targeted subset run updates the requested photo in image-manifest.js and build metadata"
        );
        mockedTasks = [];
        await optimizeScript.run({ rootDir: wsRoot, argv: ["tank-top"] });
        check(
          mockedTasks.length === 0,
          "incremental run skips unchanged photo using build metadata without size in image-manifest.js"
        );
        check(
          Boolean(manifest["assets/img/other-photo.jpg"]),
          "targeted subset run preserves unrelated manifest keys without global pruning"
        );
        check(
          fs.existsSync(path.join(wsOpt, "other-photo.avif")) &&
            fs.existsSync(path.join(wsOpt, "stray-orphan-480.avif")),
          "targeted subset run does not delete unrelated or orphaned variants in assets/img-optimized/"
        );
      } finally {
        fs.rmSync(wsRoot, { recursive: true, force: true });
      }
    }

    /* 10e. --check detects orphaned variants in assets/img-optimized/ even when manifest keys match */
    {
      const { wsRoot, wsImg, wsOpt } = makeTempWorkspace();
      try {
        fs.writeFileSync(path.join(wsImg, "clean.jpg"), "fake-clean");
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });

        // Add an unreferenced variant file in assets/img-optimized/
        fs.writeFileSync(path.join(wsOpt, "ghost-480.webp"), "orphan");

        let checkCaughtOrphan = false;
        try {
          await optimizeScript.run({ rootDir: wsRoot, argv: ["--check"] });
        } catch (e) {
          checkCaughtOrphan = /unreferenced variant file.*ghost-480\.webp/i.test(e.message);
        }
        check(
          checkCaughtOrphan,
          "--check fails when assets/img-optimized/ contains an unreferenced variant file"
        );

        // Full run cleans up the orphan even when no sources changed and no keys were pruned
        await optimizeScript.run({ rootDir: wsRoot, argv: [] });
        check(
          !fs.existsSync(path.join(wsOpt, "ghost-480.webp")),
          "full run removes stray unreferenced variant files from assets/img-optimized/"
        );

        let checkPassedClean = true;
        try {
          await optimizeScript.run({ rootDir: wsRoot, argv: ["--check"] });
        } catch (e) {
          checkPassedClean = false;
        }
        check(checkPassedClean, "--check passes once orphaned variants are cleaned up");
      } finally {
        fs.rmSync(wsRoot, { recursive: true, force: true });
      }
    }
  } finally {
    writeMockFiles = false;
  }

  /* 10f. Numeric-suffix .webp sources & manifest-aware stray check in assets/img/ */
  writeMockFiles = true;
  try {
    const { wsRoot, wsImg, wsOpt, wsManifest } = makeTempWorkspace();
    try {
      const numericWebpSources = ["img-480.webp", "hero-800.webp", "photo-jpg-192.webp"];
      numericWebpSources.forEach((f) => {
        fs.writeFileSync(path.join(wsImg, f), "fake-webp-" + f);
      });

      const resolvedNumeric = optimizeScript.resolveSourceImages(numericWebpSources);
      check(
        resolvedNumeric.length === 3 &&
          numericWebpSources.every((f) => resolvedNumeric.some((s) => s.filename === f)),
        "resolveSourceImages registers numeric-suffix .webp sources (img-480.webp, hero-800.webp, photo-jpg-192.webp)"
      );

      await optimizeScript.run({ rootDir: wsRoot, argv: [] });
      const numericManifest = optimizeScript.loadExistingManifest(wsManifest);

      check(
        numericWebpSources.every((f) => {
          const entry = numericManifest["assets/img/" + f];
          if (!entry || !entry.variants) return false;
          const avifInOpt =
            entry.variants.avif.length > 0 &&
            entry.variants.avif.every((v) => v.file.startsWith("assets/img-optimized/"));
          const webpValid =
            entry.variants.webp.length > 0 &&
            entry.variants.webp.every(
              (v) => v.file === "assets/img/" + f || v.file.startsWith("assets/img-optimized/")
            );
          return avifInOpt && webpValid;
        }),
        "numeric-suffix .webp sources generate variants inside assets/img-optimized/ with valid manifest entries"
      );

      const dirEntries = fs.readdirSync(wsImg);
      const strayClean = optimizeScript.findStrayFilesInImgDir(dirEntries, numericManifest);
      check(
        strayClean.length === 0,
        "findStrayFilesInImgDir allows registered numeric-suffix .webp sources in assets/img/"
      );

      // Stray .avif file in assets/img/ must always be rejected
      const strayWithAvif = optimizeScript.findStrayFilesInImgDir(
        dirEntries.concat(["hero-800.avif"]),
        numericManifest
      );
      check(
        strayWithAvif.length === 1 && strayWithAvif[0].file === "hero-800.avif",
        "findStrayFilesInImgDir rejects stray .avif files in assets/img/"
      );

      // Unregistered .webp file in assets/img/ (not in manifest) must be rejected
      const strayWithUnregisteredWebp = optimizeScript.findStrayFilesInImgDir(
        dirEntries.concat(["stray-480.webp"]),
        numericManifest
      );
      check(
        strayWithUnregisteredWebp.length === 1 &&
          strayWithUnregisteredWebp[0].file === "stray-480.webp",
        "findStrayFilesInImgDir rejects unregistered .webp files in assets/img/"
      );

      // Skipped files (logo.jpg, favicon-32.png) remain allowed
      const strayWithSkipped = optimizeScript.findStrayFilesInImgDir(
        dirEntries.concat(["logo.jpg", "favicon-32.png"]),
        numericManifest
      );
      check(
        strayWithSkipped.length === 0,
        "findStrayFilesInImgDir ignores skipped logo.jpg and favicon* files"
      );

      check(
        fs.existsSync(path.join(wsOpt, "img-480-480.avif")) &&
          fs.existsSync(path.join(wsOpt, "hero-800-800.avif")) &&
          fs.existsSync(path.join(wsOpt, "photo-jpg-192-480.webp")),
        "numeric-suffix .webp sources write resized variants into assets/img-optimized/"
      );
    } finally {
      fs.rmSync(wsRoot, { recursive: true, force: true });
    }
  } finally {
    writeMockFiles = false;
  }

  /* 10g. CLI --check against live repository exits 0 when synchronized */
  const cliCheckRes = spawnSync(process.execPath, ["scripts/optimize-images.js", "--check"], {
    cwd: rootDir,
    encoding: "utf8"
  });
  check(
    cliCheckRes.status === 0 && /--check passed/.test(cliCheckRes.stdout),
    "CLI `node scripts/optimize-images.js --check` exits 0 on synchronized repository"
  );

  console.log(`\noptimize-images.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});

/**
 * @fileoverview Unit tests for scripts/optimize-images.js
 * Run: node scripts/optimize-images.test.js
 */

const fs = require("fs");

// Mocking 'sharp' module for optimizeOne testing
const Module = require("module");
const originalRequire = Module.prototype.require;

let mockedTasks = [];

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
      variants: { avif: [], webp: [] }
    }
  };

  await optimizeScript.writeManifest(testManifest);
  check(writtenPath.endsWith("image-manifest.js"), "writeManifest writes to correct path");
  check(writtenData.includes("window.YL_IMAGES ="), "writeManifest includes window assignment");
  /* Unquoted: writeManifest now runs its JSON.stringify output through
     prettier (same config `npm run format` uses) before writing, so an
     identifier-shaped key like `width` loses its quotes -- matching the
     committed, prettier-formatted assets/js/image-manifest.js exactly,
     whether this script is run directly (Netlify's build) or as part of
     `npm run build-data` (which also runs `npm run format` afterwards). */
  check(writtenData.includes("width: 1200"), "writeManifest serializes manifest object correctly");
  check(
    !writtenData.includes('"width":'),
    "writeManifest output is prettier-formatted, not raw JSON"
  );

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

  console.log(`\noptimize-images.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});

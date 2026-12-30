#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Security headers and redirects generator for Cloudflare Workers
 * Static Assets (`_headers` and `_redirects`).
 *
 * This is a static site served by Cloudflare Workers Static Assets
 * (`wrangler.toml` + `site-worker/index.js`): response headers (CSP, HSTS,
 * Cache-Control, etc.) and static redirects are generated from one source of
 * truth here into:
 *
 *   _headers   -- Cloudflare Workers Static Assets header rules (with `!`
 *                 detach directives so narrower rules replace instead of
 *                 comma-joining headers from `/*`).
 *   _redirects -- Static internal redirects and rewrites (200/301). External
 *                 proxying (`/porch-light/*`), `/404` enforcement, and missing
 *                 `/products/*` -> `/shop.html` (302) live in
 *                 `site-worker/index.js`. All `/api/*` traffic hits the
 *                 separate `yallternative-checkout` Worker directly via a
 *                 Cloudflare Worker Route (`workers/wrangler.toml`).
 *
 * Deploying to something else (GitHub Pages, S3+CloudFront, a plain
 * nginx box, etc.)? Those headers need to be set in that host's own
 * config instead -- the CSP string below is still the one to use,
 * just copy it into whatever your host calls its headers config.
 *
 * Why a script instead of hand-written files: the CSP's script-src
 * allows the site's inline <script> blocks (see
 * scripts/inline-script-hashes.json for the approved set) by SHA-256 hash rather than the much
 * looser 'unsafe-inline' -- because 'unsafe-inline' defeats most of
 * what CSP is actually for. That means every time an inline script's
 * *exact text* changes, its hash changes too, and this needs to be
 * re-run:
 *
 *   node scripts/build-security-headers.js
 *
 * It reads every inline <script> out of every page this site ships --
 * all the top-level HTML files plus every generated products/*.html and
 * journal/*.html --
 * hashes them, and rewrites _headers + _redirects to
 * match. Safe to run any time; it doesn't touch products, images, or
 * anything else.
 *
 * IMPORTANT -- what the hash set is checked against:
 * This script used to hash whatever it found and emit it, which meant a
 * CSP that certified its own input. Anything that reached an inline
 * script -- including a value typed into the CMS at /admin and
 * interpolated into the Tawk.to snippet by build-site-data.js -- was
 * automatically allowlisted on the next deploy, so the policy could
 * never block it (audit findings C-4 and H-13). Every hash is now
 * checked against the committed baseline in
 * scripts/inline-script-hashes.json and an unrecognised one FAILS the
 * build. That is a deliberate speed bump: when you legitimately change
 * an inline script, read the diff, satisfy yourself it is yours, and
 * add the new hash to that file in the same commit.
 */

var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
/* The first-party analytics paths, shared with build-site-data.js (which puts
   them on the tracker tag). The proxy rules emitted from them are what make
   those paths resolve; see scripts/lib/analytics-proxy.js for why they exist
   and why they are named the way they are. */
var analyticsProxy = require("./lib/analytics-proxy");
var sveltiaPinsLib = require("./lib/sveltia-pins");

var ROOT = path.join(__dirname, "..");

/* The Cloudflare Worker that answers the whole money path, and the same-origin
   prefix the browser actually calls.

   All `/api/*` requests are handled directly by `yallternative-checkout`
   (`workers/wrangler.toml`) via a Cloudflare Worker Route on
   `yallternativeliving.com/api/*`. `workers/checkout-internals.js`'s
   `routeOf()` accepts both `/api/<route>` and stripped `/<route>`.

   API_PREFIX must stay consistent with CHECKOUT_URL in assets/js/cart.js: a
   silent mismatch breaks checkout with no visible error until someone tries to
   pay. */
var API_PREFIX = "/api";

/* The Netlify Functions that used to live under /.netlify/functions/ are
   deleted; their code moved into the Worker (audit C-1 deleted redeem-points
   outright). Nothing is emitted for those old URLs -- `site-worker/index.js`
   serves `/404.html` with HTTP 404 naturally (never 410). See
   docs/STATE-LAYER.md for the route each one became. */
var BASELINE_PATH = path.join(__dirname, "inline-script-hashes.json");

/* Paths that must never be served. The FIRST line of defence is that they
   are not in the publish directory at all (`scripts/prepare-publish.js` builds
   `dist/` from an explicit allow-list); `site-worker/index.js` answers 404
   for anything absent from `dist/`. `/admin/*` is deliberately absent: the
   CMS is served. */
var BASE_BLOCKED_PATHS = [
  "/scripts/*",
  "/docs/*",
  "/workers/*",
  "/cms-auth/*",
  "/netlify/*",
  "/.github/*",
  "/.githooks/*",
  "/.claude/*",
  "/netlify.toml",
  "/package.json",
  "/package-lock.json",
  // One rule per file, not "/*.md": Netlify only honours a trailing "*"
  // splat, so a "/*.md" rule matched nothing and README.md was served
  // (200, text/markdown) on the live domain. qa-check.js asserts every
  // git-tracked top-level .md file appears here.
  "/README.md",
  "/AGENTS.md",
  "/PROJECT.md",
  "/TEST_INFRA.md",
  "/eslint.config.mjs",
  "/.gitignore",
  "/.nvmrc",
  "/.prettierignore",
  "/.prettierrc.json",
  "/run-launch-checks.command"
];

/* The Apothecary Journal is gated off (site.enableJournal in
   assets/data/content.json). With it off, build-site-data.js still emits
   journal.html -- noindex, with an empty grid -- and feed.xml as a
   well-formed RSS document containing zero <item>s and a lastBuildDate frozen
   at whenever the last post was written. Both answered 200 on the live domain
   with no inbound link from any of the 65 pages (live audit 2026-09-02, L-2).
   An orphan page and an empty feed that a reader can subscribe to and never
   hear from are worse than a clean 404, so while the flag is off they are
   served as 404s. Turning the flag back on and redeploying removes these two
   rules automatically: Netlify runs this script on every
   build, right after build-site-data.js. scripts/qa-check.js asserts the flag
   and these rules agree, so the two cannot drift. */
/* "/journal/*" is the per-post pages (journal/<slug>.html). build-site-data.js
   removes them while the flag is off, but a CDN can still be holding one
   from the previous deploy, so the rule closes the whole prefix. */
var JOURNAL_PATHS = ["/journal.html", "/feed.xml", "/journal/*"];
function journalEnabled(root) {
  var targetRoot = root || ROOT;
  try {
    var content = JSON.parse(
      fs.readFileSync(path.join(targetRoot, "assets/data/content.json"), "utf8")
    );
    return !!(content.site && content.site.enableJournal);
  } catch (e) {
    /* Unreadable content.json is reported by build-site-data.js; assume the
       journal is ON here so a parse failure can never take a live page down. */
    return true;
  }
}
var BLOCKED_PATHS = BASE_BLOCKED_PATHS.concat(journalEnabled(ROOT) ? [] : JOURNAL_PATHS);

function liveChatEnabled(root) {
  var targetRoot = root || ROOT;
  try {
    var content = JSON.parse(
      fs.readFileSync(path.join(targetRoot, "assets/data/content.json"), "utf8")
    );
    return !!(content.site && content.site.enableLiveChat);
  } catch (e) {
    return false;
  }
}

function embeddedStripeEnabled(root) {
  var targetRoot = root || ROOT;
  try {
    var content = JSON.parse(
      fs.readFileSync(path.join(targetRoot, "assets/data/content.json"), "utf8")
    );
    var pk = String((content.site && content.site.stripePublishableKey) || "").trim();
    return /^pk_(live|test)_[A-Za-z0-9]+$/.test(pk);
  } catch (e) {
    return false;
  }
}

function turnstileEnabled(root) {
  var targetRoot = root || ROOT;
  try {
    var content = JSON.parse(
      fs.readFileSync(path.join(targetRoot, "assets/data/content.json"), "utf8")
    );
    var sk = String((content.site && content.site.turnstileSiteKey) || "").trim();
    return sk.length >= 10;
  } catch (e) {
    return false;
  }
}

/* ---------- clean-URL twins (audit C, M8 / C1 / L6) ----------
   Netlify's "Pretty URLs" post-processing used to do two things to every
   deployed page: re-serialise the HTML (which broke the brand link's
   aria-label, because a single-quoted attribute cannot hold the apostrophe
   in "Y'allternative" -- finding C1) and rewrite `href="shop.html"` to
   `href="/shop"` while ALSO serving that extensionless path at 200. The
   result was two live URLs per page, with 100% of internal links pointing
   at the one the canonical tag disowns (finding M8).

   `[build.processing.html] pretty_urls = false` below turns all of that off,
   so the bytes this repo emits are the bytes the CDN serves. That alone
   would leave every already-indexed extensionless URL 404ing, so each one
   gets an explicit 301 to its .html twin -- generated from the real page
   list rather than a catch-all splat, because a splat here could shadow
   the /api/* proxy above it and silently break checkout.

   Three pages are deliberately absent from the extensionless-to-.html list:
     index.html  -- its canonical IS the extensionless "/", so it instead gets
                    the reverse forced 301 redirect from /index.html to /.
     safety.html -- printed on the packaging; it keeps the status=200
                    rewrite below so the printed URL never even redirects.
     404.html    -- gets its own status=404 rules instead (finding L6). */
var CLEAN_URL_SKIP = ["index.html", "safety.html", "404.html", "order-status.html"];

function shippedHtmlPages(root) {
  var targetRoot = root || ROOT;
  var pages = [];
  fs.readdirSync(targetRoot)
    .filter(function (f) {
      return /\.html$/.test(f);
    })
    .sort()
    .forEach(function (f) {
      pages.push(f);
    });
  // The generated pages: products/<id>.html and journal/<slug>.html.
  ["products", "journal"].forEach(function (sub) {
    var dir = path.join(targetRoot, sub);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir)
      .filter(function (f) {
        return /\.html$/.test(f);
      })
      .sort()
      .forEach(function (f) {
        pages.push(sub + "/" + f);
      });
  });
  return pages;
}

/* The two first-party analytics proxy paths, as [from, to] pairs. Handled
   at runtime by `site-worker/index.js` (because Cloudflare `_redirects` does
   not proxy external origins with status 200). */
function analyticsProxyRules() {
  return [
    [analyticsProxy.ANALYTICS_SCRIPT_PATH, analyticsProxy.UMAMI_SCRIPT_URL],
    [analyticsProxy.ANALYTICS_SEND_PATH, analyticsProxy.UMAMI_SEND_URL]
  ];
}

/* [["/index.html", "/"], ["/shop", "/shop.html"], ["/products/bug-spray", "/products/bug-spray.html"], ...] */
function cleanUrlRedirects(root) {
  var includeJournal = journalEnabled(root);
  return [["/index.html", "/"]].concat(
    shippedHtmlPages(root)
      .filter(function (rel) {
        if (CLEAN_URL_SKIP.indexOf(rel) !== -1) return false;
        if (!includeJournal && (rel === "journal.html" || rel.indexOf("journal/") === 0)) {
          return false;
        }
        return true;
      })
      .map(function (rel) {
        return ["/" + rel.replace(/\.html$/, ""), "/" + rel];
      })
  );
}

var PAGES = [
  "index.html",
  "shop.html",
  "about.html",
  "contact.html",
  "events.html",
  "privacy.html",
  "404.html",
  "thank-you.html",
  // Previously missing from this list -- meaning these 4 pages' inline
  // scripts were never actually checked against the hashes this script
  // computes. Since the CSP header is identical on every page (see the
  // "/*" block below), a silently-diverging inline script on any of
  // these would have shipped a page that's broken under its own CSP
  // with no warning from this script. Added so every page that ships
  // an inline <script> is covered by the byte-identical check.
  "faq.html",
  "journal.html",
  "reviews.html",
  "orders.html",
  "policies.html",
  "terms.html",
  "welcome.html",
  // safety.html ships NO inline script of its own -- the theme-init snippet it
  // copies from contact.html is the only one, and its hash is already in the
  // baseline. It is listed anyway: a page absent from here is a page whose
  // inline scripts are never checked, which is exactly the gap this list was
  // widened to close for faq/journal/reviews/order-status.
  "safety.html",
  "offline.html"
];

/* Every page whose inline scripts the CSP has to cover. The static list
   above is the top-level site; the generated product pages are globbed
   because they are created by build-site-data.js from products.json, and a CMS
   commit can add or delete any of them. Naming one here (backroad-soak.html,
   until 2026-12-11) meant deleting that product stopped the publish.

   SECURITY_HEADERS_EXTRA_PAGES (env, path.delimiter-separated) appends pages
   that live OUTSIDE the site tree -- absolute paths are fine. It can only
   widen the check, never narrow it. It exists so build-security-headers.test.js
   can prove the gate refuses an unknown inline script without dropping a probe
   file into products/, where every other suite that globs the PDPs (and runs
   in parallel with it) would count it as a 20th product page. */
function allPages(root) {
  var targetRoot = root || ROOT;
  var pages = PAGES.slice();
  // products/*.html and journal/*.html are both generated by build-site-data.js
  // and both carry the theme-init inline script; glob them so none is unhashed.
  ["products", "journal"].forEach(function (sub) {
    var dir = path.join(targetRoot, sub);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir)
      .filter(function (f) {
        return /\.html$/.test(f);
      })
      .sort()
      .forEach(function (f) {
        var rel = sub + "/" + f;
        if (pages.indexOf(rel) === -1) pages.push(rel);
      });
  });
  var extra = process.env.SECURITY_HEADERS_EXTRA_PAGES;
  if (extra) {
    extra.split(path.delimiter).forEach(function (p) {
      if (p && pages.indexOf(p) === -1) pages.push(p);
    });
  }
  return pages;
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) {
    console.error(
      "[build-security-headers] Missing " +
        path.relative(ROOT, BASELINE_PATH) +
        " -- the CSP cannot be built without the approved inline-script baseline."
    );
    process.exit(1);
  }
  try {
    var parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
    return parsed && parsed.hashes ? parsed.hashes : {};
  } catch (e) {
    console.error(
      "[build-security-headers] " + path.relative(ROOT, BASELINE_PATH) + ": " + e.message
    );
    process.exit(1);
  }
}

/* Which of the inline scripts found on the pages are NOT in the baseline.
   `pageScripts` maps a page name to its array of inline script bodies. */
function findUnapprovedHashes(pageScripts, baseline) {
  var unapproved = [];
  var seen = {};
  Object.keys(pageScripts).forEach(function (page) {
    (pageScripts[page] || []).forEach(function (body) {
      var hash = "sha256-" + sha256Base64(body);
      if (baseline && Object.hasOwn(baseline, hash)) return;
      if (seen[hash]) {
        seen[hash].pages.push(page);
        return;
      }
      seen[hash] = { hash: hash, pages: [page], body: body };
      unapproved.push(seen[hash]);
    });
  });
  return unapproved;
}

function extractInlineScripts(html) {
  var out = [];
  var re = /<script(?![^>]*[\s/]src\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
  var m;
  while ((m = re.exec(html))) {
    // JSON-LD blocks (type="application/ld+json") are inert data, not
    // executable script -- browsers don't run them and CSP's script-src
    // doesn't govern them, so there's nothing to hash here.
    if (/type\s*=\s*["']application\/ld\+json["']/i.test(m[0])) continue;
    out.push(m[1]);
  }
  return out;
}

function sha256Base64(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("base64");
}

function readHtml(page, root) {
  // resolve, not join: SECURITY_HEADERS_EXTRA_PAGES entries may be absolute,
  // and path.join(ROOT, "/tmp/x") would wrongly produce "<ROOT>/tmp/x".
  var targetRoot = root || ROOT;
  var filePath = path.resolve(targetRoot, page);
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (e) {
    console.error("[build-security-headers] Could not read page " + page + ": " + e.message);
    process.exit(1);
  }
}

function run(opts) {
  var root = opts && opts.root ? path.resolve(opts.root) : ROOT;
  var canonical = readHtml("index.html", root);
  var canonicalScripts = extractInlineScripts(canonical);
  if (canonicalScripts.length < 1) {
    throw new Error(
      "Expected at least 1 real inline <script> block in index.html (the theme-init snippet) -- found " +
        canonicalScripts.length +
        ". Aborting so the CSP doesn't get built from stale assumptions."
    );
  }

  // Collect the inline scripts on every page, PDPs included.
  var pages = allPages(root);
  var pageScripts = {};
  var allTexts = {};
  var hashPages = {};
  pages.forEach(function (page) {
    var html = page === "index.html" ? canonical : readHtml(page, root);
    var scripts = extractInlineScripts(html);
    pageScripts[page] = scripts;
    scripts.forEach(function (body) {
      var h = sha256Base64(body);
      if (!allTexts[h]) allTexts[h] = body;
      hashPages[h] = hashPages[h] || [];
      hashPages[h].push(page);
    });
  });

  /* ---------- the gate ----------
     Runs before anything is written, so a failure leaves _headers
     and netlify.toml exactly as they were. */
  var baseline = readBaseline();
  var unapproved = findUnapprovedHashes(pageScripts, baseline);
  if (unapproved.length) {
    console.error(
      "\n[build-security-headers] Refusing to build: " +
        unapproved.length +
        " inline script(s) are not in the approved baseline.\n"
    );
    unapproved.forEach(function (item) {
      var preview = item.body.replace(/\s+/g, " ").trim().slice(0, 160);
      console.error("  " + item.hash);
      console.error("    on: " + item.pages.join(", "));
      console.error("    starts: " + preview + (item.body.length > 160 ? " ..." : ""));
      console.error("");
    });
    console.error(
      "  This is the check that stops CMS-authored text from being allowlisted by\n" +
        "  the CSP that is meant to contain it (audit C-4 / H-13). If YOU changed an\n" +
        "  inline script, read the block above, confirm every line of it is yours,\n" +
        "  then add the hash to scripts/inline-script-hashes.json with a note saying\n" +
        "  what the script does -- in the same commit as the change. If you did not\n" +
        "  change it, do not update the baseline: find out where it came from.\n"
    );
    process.exit(1);
  }

  /* Baseline entries that no longer match anything on the site are reported
     but not fatal -- a page can legitimately lose a script. They are left out
     of the emitted CSP: the policy carries hashes that exist, nothing else.
     (One hardcoded hash matching no page had been sitting in the script-src
     for exactly this reason.) */
  /* Baseline entries flagged "runtime": true are scripts a page's own JS
     creates after load (today: the speculation-rules JSON main.js appends),
     so no static page can carry them. They are emitted unconditionally and
     never counted as stale. */
  Object.keys(baseline).forEach(function (h) {
    if (baseline[h] && baseline[h].runtime === true) {
      allTexts[h.replace(/^sha256-/, "")] = true;
    }
  });
  var stale = Object.keys(baseline).filter(function (h) {
    return !allTexts[h.replace(/^sha256-/, "")];
  });
  if (stale.length) {
    console.warn(
      "[build-security-headers] " +
        stale.length +
        " baseline hash(es) match no page any more (left out of the CSP; remove them from " +
        "scripts/inline-script-hashes.json when you are sure): " +
        stale.join(", ")
    );
  }

  var hashes = Object.keys(allTexts)
    .sort()
    .map(function (h) {
      return "'sha256-" + h + "'";
    });

  var tawkOn = liveChatEnabled(root);
  var stripeOn = embeddedStripeEnabled(root);
  var turnstileOn = turnstileEnabled(root);
  var frameSources = [];
  if (tawkOn) frameSources.push("https://*.tawk.to");
  if (stripeOn) {
    frameSources.push(
      "https://js.stripe.com",
      "https://checkout.stripe.com",
      "https://hooks.stripe.com"
    );
  }
  if (turnstileOn) frameSources.push("https://challenges.cloudflare.com");

  var csp = [
    "default-src 'self'",
    "script-src 'self' " +
      analyticsProxy.UMAMI_SCRIPT_ORIGIN +
      (tawkOn ? " https://embed.tawk.to https://cdn.jsdelivr.net/emojione/" : "") +
      (stripeOn ? " https://js.stripe.com" : "") +
      (turnstileOn ? " https://challenges.cloudflare.com" : "") +
      " 'inline-speculation-rules' " +
      hashes.join(" "),
    "style-src 'self'" + (tawkOn ? " https://embed.tawk.to" : "") + " 'unsafe-inline'",
    "img-src 'self' data:" +
      (tawkOn ? " https://*.tawk.to https://cdn.jsdelivr.net/emojione/" : "") +
      (stripeOn ? " https://*.stripe.com" : "") +
      " https://*.behold.so https://*.behold.pictures https://behold.pictures https://*.cdninstagram.com",
    "font-src 'self'" + (tawkOn ? " https://embed.tawk.to" : ""),
    "connect-src 'self' " +
      analyticsProxy.UMAMI_SEND_ORIGIN +
      (tawkOn ? " https://*.tawk.to wss://*.tawk.to" : "") +
      (stripeOn ? " https://api.stripe.com https://checkout.stripe.com" : "") +
      (turnstileOn ? " https://challenges.cloudflare.com" : "") +
      " https://app.kit.com https://feeds.behold.so",
    frameSources.length ? "frame-src " + frameSources.join(" ") : "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://app.kit.com",
    "object-src 'none'",
    "report-to default",
    "upgrade-insecure-requests"
  ].join("; ");

  // ---------- /admin/* CSP (Sveltia CMS product editor) ----------
  // Deliberately a SEPARATE, path-scoped policy rather than loosening the
  // main site's CSP -- the CMS at /admin needs to talk to unpkg.com (its
  // own script bundle, loaded from a CDN with no local install step --
  // see admin/index.html) and GitHub's API, none of which the actual
  // public-facing pages ever need. Base directives (unpkg.com in
  // script-src/connect-src) are copied verbatim from Sveltia's own CSP
  // builder at https://sveltiacms.app/en/docs/security#setting-up-content-security-policy.
  // The GitHub-specific additions (api.github.com for REST+GraphQL,
  // *.githubusercontent.com for avatars and uploaded media) are added
  // from GitHub's own documented API/asset domains, NOT independently
  // re-verified against that same interactive CSP-builder tool (it's a
  // client-side widget with no way to fetch its per-backend output
  // statically) -- so treat this the same as the Tawk.to caveat
  // elsewhere in this project: once a real GitHub
  // repo + OAuth setup exists (see docs/DEVELOPMENT.md section 20), open the browser
  // console while using /admin and watch for "Refused to connect/load..."
  // CSP errors, then add whatever origin they name here and re-run this
  // script.
  // Sveltia loads its Material Symbols ICON FONT from an external CDN, not from
  // its own bundle: Google Fonts (fonts.googleapis.com CSS + fonts.gstatic.com
  // font files) on the version pinned in admin/index.html, and Fontsource via
  // jsDelivr (cdn.jsdelivr.net) on v0.174.0+. With only `font-src 'self'` the
  // font is blocked and every icon renders as its raw ligature text
  // ("bookmark_manager", "chevron_right", "expand_more", ...) -- which is
  // exactly what /admin looked like before this. Allow BOTH font sources so the
  // policy is correct whether or not admin/index.html's pin is later bumped:
  //   - style-src:   fonts.googleapis.com (Google Fonts CSS), cdn.jsdelivr.net
  //   - font-src:    fonts.gstatic.com (Google font files), cdn.jsdelivr.net, data:
  //   - connect-src: cdn.jsdelivr.net (Fontsource fetches its CSS/font), blob:, data:
  // These four are well-known font CDNs and this is the /admin-only policy, not
  // the public-site CSP. If a future Sveltia release names another origin,
  // watch the /admin console for "Refused to load..." and add it here.
  // Sveltia CMS converts uploaded .heic/.heif images to WebP in the browser by
  // dynamically loading @discourse/heic@1.0.0 inside a `blob:` module Web
  // Worker and instantiating its Emscripten WASM decoder (`heic_dec.wasm`).
  // On Safari/iOS WebKit, `OffscreenCanvas.convertToBlob({ type: "image/webp" })`
  // is unsupported and returns PNG bytes; Sveltia 5.26.2 bundles its WebP
  // encoder (`dist/chunks/webp.js` + `dist/chunks/assets/webp_enc*.wasm`) under
  // `@sveltia/cms@5.26.2/dist/` and loads `@sveltia/ui` + `@shikijs` for
  // Markdown code view.
  // Without an explicit `worker-src`, browsers fall back to `script-src`
  // (which omits `blob:`) and block the worker; without `'wasm-unsafe-eval'`,
  // `WebAssembly.instantiate()` fails with a CompileError. `'wasm-unsafe-eval'`
  // permits WebAssembly compilation only -- arbitrary JS `eval()` stays blocked.
  var sveltiaPins = sveltiaPinsLib.readSveltiaPinsManifest(root);
  var sveltiaTransitiveCsp = sveltiaPins.transitiveOrigins.join(" ");
  var adminCsp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' " + sveltiaPins.distOrigin + " " + sveltiaTransitiveCsp,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.githubusercontent.com",
    "font-src 'self' data: https://cdn.jsdelivr.net/fontsource/fonts/",
    "connect-src 'self' blob: data: " +
      sveltiaPins.packageOrigin +
      " " +
      sveltiaPins.packageJsonUrl +
      " " +
      sveltiaTransitiveCsp +
      " https://api.github.com https://*.githubusercontent.com https://www.githubstatus.com",
    "worker-src 'self' blob:",
    "manifest-src 'self' blob:",
    "media-src blob:",
    "frame-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "report-to default",
    "upgrade-insecure-requests"
  ].join("; ");

  /* /admin/* is served (Sveltia needs its own config.yml client-side), so it
     cannot be blocked -- but nothing under it should ever be in an index. It
     already carries a noindex meta tag and a robots.txt Disallow; a Disallow
     only stops the crawl, it does not stop a URL discovered elsewhere from
     being listed. X-Robots-Tag is the part that actually removes it. The
     2026-09-02 live audit (L-4) noted /admin/config.yml answers 200 and
     discloses the CMS backend and repo path; there are no credentials in it
     and Sveltia cannot work without it, so this is the available hardening,
     not a fix for the disclosure itself. */
  var ADMIN_ROBOTS_TAG = "noindex, nofollow, noarchive";

  var paymentPolicy = stripeOn
    ? 'payment=(self "https://js.stripe.com" "https://checkout.stripe.com")'
    : "payment=(self)";

  var otherHeaders = [
    ["X-Frame-Options", "DENY"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["Permissions-Policy", "geolocation=(), microphone=(), camera=(), usb=(), " + paymentPolicy],
    // HSTS is safe to ship now (only takes effect over real HTTPS, which
    // every realistic static host serves by default) but actually being
    // added to browsers' preload list is a separate, manual step at
    // https://hstspreload.org once the domain is live and stable.
    ["Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload"],
    // same-origin-allow-popups (not the stricter same-origin) so third-party
    // embeds (the Tawk.to chat widget) that might open a popup keep a working
    // window.opener back to this page -- still isolates this page's
    // browsing context group from unrelated cross-origin openers. Stripe
    // Checkout itself is a plain top-level redirect, not a popup, so it
    // doesn't actually need this -- kept as a safety margin for the embeds.
    ["Cross-Origin-Opener-Policy", "same-origin-allow-popups"],
    // W3C Reporting API v1 endpoint for CSP violations (matches `report-to default` above).
    ["Reporting-Endpoints", 'default="/api/client-report"']
  ];

  var SENSITIVE_NO_REFERRER_PAGES = [
    "/orders.html",
    "/thank-you.html",
    "/order-status.html",
    "/welcome.html"
  ];

  // ---------- _headers (Cloudflare Workers Static Assets) ----------
  // Cloudflare applies matching rules in UTF-8 byte order and JOINS duplicate
  // header names with commas instead of overriding them. `/*` sets no
  // Cache-Control (Cloudflare defaults HTML to public, max-age=0,
  // must-revalidate + ETag), so the asset cache rules below are disjoint.
  // Narrower rules that replace a `/*` security header MUST detach it first
  // with `! <Header-Name>` (exact single space after `!`).
  var headersFile = "/*\n";
  headersFile += "  Content-Security-Policy: " + csp + "\n";
  otherHeaders.forEach(function (pair) {
    headersFile += "  " + pair[0] + ": " + pair[1] + "\n";
  });
  headersFile += "\n/assets/img/*\n";
  headersFile += "  Cache-Control: public, max-age=31536000, immutable\n";
  headersFile += "\n/assets/img-optimized/*\n";
  headersFile += "  Cache-Control: public, max-age=31536000, immutable\n";
  headersFile += "\n/assets/fonts/*\n";
  headersFile += "  Cache-Control: public, max-age=31536000, immutable\n";
  headersFile += "\n/assets/css/*\n";
  headersFile += "  Cache-Control: public, max-age=0, must-revalidate\n";
  headersFile += "\n/assets/js/*\n";
  headersFile += "  Cache-Control: public, max-age=0, must-revalidate\n";
  headersFile += "\n/sw.js\n";
  headersFile += "  Cache-Control: public, max-age=0, must-revalidate\n";
  SENSITIVE_NO_REFERRER_PAGES.forEach(function (sensitivePath) {
    headersFile += "\n" + sensitivePath + "\n";
    headersFile += "  ! Referrer-Policy\n";
    headersFile += "  Referrer-Policy: no-referrer\n";
    headersFile += "  Cache-Control: no-store\n";
    headersFile += "  Cross-Origin-Resource-Policy: same-origin\n";
  });
  headersFile += "\n/admin/*\n";
  headersFile += "  ! Content-Security-Policy\n";
  headersFile += "  ! Referrer-Policy\n";
  headersFile += "  Content-Security-Policy: " + adminCsp + "\n";
  headersFile += "  X-Robots-Tag: " + ADMIN_ROBOTS_TAG + "\n";
  headersFile += "  Referrer-Policy: no-referrer\n";
  headersFile += "  Cache-Control: no-store\n";
  headersFile += "  Cross-Origin-Resource-Policy: same-origin\n";

  // Enforce Cloudflare Workers Static Assets _headers limits before writing.
  var headerLines = headersFile.split("\n");
  var headerRuleCount = headerLines.filter(function (line) {
    return line && !/^\s/.test(line) && line.charAt(0) !== "#";
  }).length;
  if (headerRuleCount > 100) {
    throw new Error("_headers exceeds Cloudflare 100-rule limit (" + headerRuleCount + " rules)");
  }
  headerLines.forEach(function (line, idx) {
    if (line.length > 2000) {
      throw new Error(
        "_headers line " +
          (idx + 1) +
          " exceeds Cloudflare 2,000-character limit (" +
          line.length +
          " chars)"
      );
    }
  });
  fs.writeFileSync(path.join(root, "_headers"), headersFile);
  console.log("wrote _headers (" + headerRuleCount + " Cloudflare rules)");

  // ---------- _redirects (Cloudflare Workers Static Assets) ----------
  // Static rules only: Cloudflare `_redirects` does not support status 404 or
  // external status=200 proxies. `/porch-light/*`, `/404`, `/404.html`, and
  // unmatched `/products/*` (302 -> /shop.html) live in `site-worker/index.js`;
  // `/api/*` is routed directly to `yallternative-checkout` via `workers/wrangler.toml`.
  var staticRedirectLines = [
    "/ /index.html 200",
    "/index.html / 301",
    "/admin /admin/ 301",
    "/admin/ /admin/index.html 200",
    "/safety /safety.html 200",
    "/order-status.html /orders.html 301",
    "/order-status /orders.html 301"
  ];
  cleanUrlRedirects(root).forEach(function (pair) {
    if (pair[0] === "/index.html" && pair[1] === "/") return;
    staticRedirectLines.push(pair[0] + " " + pair[1] + " 301");
  });

  // Enforce Cloudflare Workers Static Assets _redirects limits before writing.
  var dynamicRuleCount = 0;
  staticRedirectLines.forEach(function (line, idx) {
    if (line.length > 1000) {
      throw new Error(
        "_redirects line " +
          (idx + 1) +
          " exceeds Cloudflare 1,000-character limit (" +
          line.length +
          " chars)"
      );
    }
    var parts = line.split(/\s+/);
    if (parts[2] === "404") {
      throw new Error("_redirects line " + (idx + 1) + " uses unsupported status 404: " + line);
    }
    if (parts[0].indexOf("*") !== -1 || parts[0].indexOf(":") !== -1) dynamicRuleCount++;
  });
  var staticRuleCount = staticRedirectLines.length - dynamicRuleCount;
  if (staticRuleCount > 2000) {
    throw new Error(
      "_redirects exceeds Cloudflare 2,000 static-rule limit (" + staticRuleCount + ")"
    );
  }
  if (dynamicRuleCount > 100) {
    throw new Error(
      "_redirects exceeds Cloudflare 100 dynamic-rule limit (" + dynamicRuleCount + ")"
    );
  }

  var redirectsFile =
    "# Auto-generated by scripts/build-security-headers.js for Cloudflare Workers Static Assets.\n" +
    "# Do not hand-edit. External /porch-light/* proxies, /404 enforcement, and missing /products/*\n" +
    "# (302 -> /shop.html) live in site-worker/index.js; /api/* hits workers/wrangler.toml directly.\n" +
    staticRedirectLines.join("\n") +
    "\n";
  fs.writeFileSync(path.join(root, "_redirects"), redirectsFile);
  console.log(
    "wrote _redirects (" + staticRuleCount + " static rules, " + dynamicRuleCount + " dynamic)"
  );

  console.log("");
  console.log(
    "CSP covers " +
      hashes.length +
      " inline script hash(es). Analytics allows both routes: cloud.umami.is/gateway.umami.is " +
      "direct, falling back to " +
      analyticsProxy.ANALYTICS_PROXY_PREFIX +
      "/ on this domain (proxied by site-worker/index.js) when a blocker stops the first."
  );
  console.log(
    "IMPORTANT -- this could not be verified against a live checkout in a real browser during"
  );
  console.log(
    "development (sandboxed dev environment had no way to run one against real Stripe keys)."
  );
  console.log(
    "Before relying on this in production: deploy, open the browser console during a real"
  );
  console.log("checkout (add to cart -> /api/checkout -> redirect to Stripe), and check for any");
  console.log(
    "'Refused to ...' CSP violation messages. Note that checkout.stripe.com itself shouldn't"
  );
  console.log(
    "need an entry anywhere above -- it's reached via a top-level window.location redirect,"
  );
  console.log(
    "not a fetch/frame/form-action from this origin -- so a violation there would point at"
  );
  console.log("something unexpected worth investigating rather than a domain to allowlist.");
}

if (require.main === module) {
  var cliArgs = process.argv.slice(2);
  var cliRoot = null;
  for (var i = 0; i < cliArgs.length; i++) {
    if (cliArgs[i] === "--root" && cliArgs[i + 1]) {
      cliRoot = cliArgs[++i];
    } else if (cliArgs[i].indexOf("--root=") === 0) {
      cliRoot = cliArgs[i].slice("--root=".length);
    }
  }
  run(cliRoot ? { root: cliRoot } : undefined);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    extractInlineScripts: extractInlineScripts,
    sha256Base64: sha256Base64,
    allPages: allPages,
    readBaseline: readBaseline,
    findUnapprovedHashes: findUnapprovedHashes,
    BASELINE_PATH: BASELINE_PATH,
    API_PREFIX: API_PREFIX,
    BLOCKED_PATHS: BLOCKED_PATHS,
    CLEAN_URL_SKIP: CLEAN_URL_SKIP,
    shippedHtmlPages: shippedHtmlPages,
    cleanUrlRedirects: cleanUrlRedirects,
    analyticsProxyRules: analyticsProxyRules,
    journalEnabled: journalEnabled,
    run: run
  };
}

#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Security headers generator for Netlify _headers and netlify.toml configurations.
 *
 * This is a static site: response headers (CSP, HSTS, etc.) can't be
 * set from HTML alone -- they have to come from whatever actually
 * serves the files. So instead of a single universal fix, this script
 * writes both static-host header config formats for Netlify (the sole
 * static hosting platform):
 *
 *   _headers      -- Netlify / Cloudflare Pages format
 *   netlify.toml  -- Netlify format (Netlify actually honors BOTH this
 *                    and _headers for overlapping paths, which used to
 *                    mean two hand-maintained files could silently say
 *                    two different things -- generating both from the
 *                    same csp/otherHeaders below makes that impossible)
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
 * hashes them, and rewrites _headers + netlify.toml to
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

var ROOT = path.join(__dirname, "..");

/* The Cloudflare Worker that answers the whole money path, and the same-origin
   prefix the browser actually calls.

   This used to be a single rule for /api/checkout. The Worker now answers the
   full API surface (e.g., /api/gift-card-balance, /api/stripe-webhook,
   /api/order-status, /api/restock, /api/orders, /api/contact, /api/review;
   workers/checkout.js routes them), so the proxy is a wildcard
   and forwards the matched remainder with Netlify's `:splat`.

   NOTE FOR THE WORKER: `:splat` is the part that matched `*`, so
   /api/gift-card-balance arrives at the Worker as /gift-card-balance -- the
   /api prefix is NOT forwarded. workers/checkout.js's routeOf() accepts both
   spellings for exactly this reason. Change one, re-read the other.

   API_PREFIX must stay consistent with CHECKOUT_URL in assets/js/cart.js: a
   silent mismatch breaks checkout with no visible error until someone tries to
   pay. */
var API_PREFIX = "/api";
var CHECKOUT_PATH = API_PREFIX + "/checkout";
var API_PROXY_FROM = API_PREFIX + "/*";
var CHECKOUT_WORKER_URL = "https://yallternative-checkout.y-allternative-living.workers.dev";
var API_PROXY_TO = CHECKOUT_WORKER_URL + "/:splat";

/* The Netlify Functions that used to live under /.netlify/functions/ are
   deleted; their code moved into the Worker (audit C-1 deleted redeem-points
   outright). Netlify reserves that path prefix and rejects redirect rules on
   it, so nothing is emitted for the old URLs -- a deleted function answers
   404 on its own. See docs/STATE-LAYER.md for the route each one became. */
var BASELINE_PATH = path.join(__dirname, "inline-script-hashes.json");

/* Paths that must never be served. The FIRST line of defence is that they
   are not in the publish directory at all (scripts/prepare-publish.js builds
   dist/ from what the site serves); these rules are the second, and on
   their own they were not enough: they match the path as typed, Netlify
   resolves files case-insensitively, and `/Workers/checkout.js` answered
   200 while `/workers/checkout.js` was a 404 (live audit 2026-12-09). Netlify matches redirects in order and the checkout proxy is
   emitted after these, which is fine -- none of these patterns match
   /api/checkout. /admin/* is deliberately absent: the CMS is served. */
var BLOCKED_PATHS = [
  "/scripts/*",
  "/docs/*",
  "/workers/*",
  "/cms-auth/*",
  "/netlify/*",
  "/.github/*",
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
function journalEnabled() {
  try {
    var content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
    return !!(content.site && content.site.enableJournal);
  } catch (e) {
    /* Unreadable content.json is reported by build-site-data.js; assume the
       journal is ON here so a parse failure can never take a live page down. */
    return true;
  }
}
if (!journalEnabled()) {
  BLOCKED_PATHS = BLOCKED_PATHS.concat(JOURNAL_PATHS);
}

function liveChatEnabled() {
  try {
    var content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
    return !!(content.site && content.site.enableLiveChat);
  } catch (e) {
    return false;
  }
}

function embeddedStripeEnabled() {
  try {
    var content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
    var pk = String((content.site && content.site.stripePublishableKey) || "").trim();
    return /^pk_(live|test)_[A-Za-z0-9]+$/.test(pk);
  } catch (e) {
    return false;
  }
}

function turnstileEnabled() {
  try {
    var content = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8"));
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

function shippedHtmlPages() {
  var pages = [];
  fs.readdirSync(ROOT)
    .filter(function (f) {
      return /\.html$/.test(f);
    })
    .sort()
    .forEach(function (f) {
      pages.push(f);
    });
  // The generated pages: products/<id>.html and journal/<slug>.html.
  ["products", "journal"].forEach(function (sub) {
    var dir = path.join(ROOT, sub);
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

/* The two first-party analytics proxy rules, as [from, to] pairs. One source
   for netlify.toml's [[redirects]]. */
function analyticsProxyRules() {
  return [
    [analyticsProxy.ANALYTICS_SCRIPT_PATH, analyticsProxy.UMAMI_SCRIPT_URL],
    [analyticsProxy.ANALYTICS_SEND_PATH, analyticsProxy.UMAMI_SEND_URL]
  ];
}

/* [["/index.html", "/"], ["/shop", "/shop.html"], ["/products/bug-spray", "/products/bug-spray.html"], ...] */
function cleanUrlRedirects() {
  return [["/index.html", "/"]].concat(
    shippedHtmlPages()
      .filter(function (rel) {
        return CLEAN_URL_SKIP.indexOf(rel) === -1;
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
function allPages() {
  var pages = PAGES.slice();
  // products/*.html and journal/*.html are both generated by build-site-data.js
  // and both carry the theme-init inline script; glob them so none is unhashed.
  ["products", "journal"].forEach(function (sub) {
    var dir = path.join(ROOT, sub);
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

function readHtml(page) {
  // resolve, not join: SECURITY_HEADERS_EXTRA_PAGES entries may be absolute,
  // and path.join(ROOT, "/tmp/x") would wrongly produce "<ROOT>/tmp/x".
  var filePath = path.resolve(ROOT, page);
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (e) {
    console.error("[build-security-headers] Could not read page " + page + ": " + e.message);
    process.exit(1);
  }
}

function run() {
  var canonical = readHtml("index.html");
  var canonicalScripts = extractInlineScripts(canonical);
  if (canonicalScripts.length < 1) {
    throw new Error(
      "Expected at least 1 real inline <script> block in index.html (the theme-init snippet) -- found " +
        canonicalScripts.length +
        ". Aborting so the CSP doesn't get built from stale assumptions."
    );
  }

  // Collect the inline scripts on every page, PDPs included.
  var pages = allPages();
  var pageScripts = {};
  var allTexts = {};
  var hashPages = {};
  pages.forEach(function (page) {
    var html = page === "index.html" ? canonical : readHtml(page);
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

  var tawkOn = liveChatEnabled();
  var stripeOn = embeddedStripeEnabled();
  var turnstileOn = turnstileEnabled();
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
  // is unsupported and returns PNG bytes; Sveltia falls back to
  // @jsquash/webp@1.5.0 (plus its unpkg wasm-feature-detect redirect) to encode
  // genuine WebP files, and loads @sveltia/ui + @shikijs for Markdown code view.
  // Without an explicit `worker-src`, browsers fall back to `script-src`
  // (which omits `blob:`) and block the worker; without `'wasm-unsafe-eval'`,
  // `WebAssembly.instantiate()` fails with a CompileError. `'wasm-unsafe-eval'`
  // permits WebAssembly compilation only -- arbitrary JS `eval()` stays blocked.
  var adminCsp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' https://unpkg.com/@sveltia/cms@5.1.0/dist/ https://unpkg.com/immutable@5.2.1/ https://unpkg.com/@sindresorhus/transliterate@3.1.0/ https://unpkg.com/exifr@7.1.3/ https://unpkg.com/@discourse/heic@1.0.0/ https://unpkg.com/@jsquash/webp@1.5.0/ https://unpkg.com/wasm-feature-detect@%5E1.2.11 https://unpkg.com/wasm-feature-detect@1.10.1/ https://unpkg.com/@sveltia/ui@0.97.0/ https://unpkg.com/@shikijs/langs@4.6.0/ https://unpkg.com/@shikijs/themes@4.6.0/ https://unpkg.com/turndown@7.2.5/ https://unpkg.com/dayjs@1.11.23/",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.githubusercontent.com",
    "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
    "connect-src 'self' blob: data: https://unpkg.com/@sveltia/cms@5.1.0/ https://unpkg.com/@sveltia/cms/ https://unpkg.com/immutable@5.2.1/ https://unpkg.com/@sindresorhus/transliterate@3.1.0/ https://unpkg.com/exifr@7.1.3/ https://unpkg.com/@discourse/heic@1.0.0/ https://unpkg.com/@jsquash/webp@1.5.0/ https://unpkg.com/@sveltia/ui@0.97.0/ https://unpkg.com/@shikijs/langs@4.6.0/ https://unpkg.com/@shikijs/themes@4.6.0/ https://unpkg.com/turndown@7.2.5/ https://unpkg.com/dayjs@1.11.23/ https://cdn.jsdelivr.net https://api.github.com https://*.githubusercontent.com https://www.githubstatus.com",
    "worker-src 'self' blob:",
    "manifest-src 'self' blob:",
    "media-src blob:",
    "frame-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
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

  // ---------- _headers (Netlify / Cloudflare Pages) ----------
  // More specific paths win over "/*" for the SAME header key on both
  // Netlify and Cloudflare Pages, so the /admin/* block below gets its
  // own complete CSP instead of the main site's.
  var headersFile = "/*\n";
  headersFile += "  Content-Security-Policy: " + csp + "\n";
  otherHeaders.forEach(function (pair) {
    headersFile += "  " + pair[0] + ": " + pair[1] + "\n";
  });
  SENSITIVE_NO_REFERRER_PAGES.forEach(function (sensitivePath) {
    headersFile += "\n" + sensitivePath + "\n";
    headersFile += "  Referrer-Policy: no-referrer\n";
    headersFile += "  Cache-Control: no-store\n";
    headersFile += "  Cross-Origin-Resource-Policy: same-origin\n";
  });
  headersFile += "\n/assets/img-optimized/*\n";
  headersFile += "  Cache-Control: public, max-age=31536000, immutable\n";
  headersFile += "\n/admin/*\n";
  headersFile += "  Content-Security-Policy: " + adminCsp + "\n";
  headersFile += "  X-Robots-Tag: " + ADMIN_ROBOTS_TAG + "\n";
  headersFile += "  Referrer-Policy: no-referrer\n";
  headersFile += "  Cache-Control: no-store\n";
  headersFile += "  Cross-Origin-Resource-Policy: same-origin\n";
  fs.writeFileSync(path.join(ROOT, "_headers"), headersFile);
  console.log("wrote _headers (Netlify / Cloudflare Pages)");

  // ---------- netlify.toml ----------
  // The build config + per-path cache-control rules rarely change and
  // aren't security-sensitive, so they stay as plain text here -- only
  // the security-header block is built from the exact same csp/
  // otherHeaders every other file above uses, which is the part that
  // actually needs to never drift.
  var netlifyToml =
    "# Netlify config for this static site. A real build command now runs\n" +
    "# before every deploy (see [build] below) -- it used to be truly zero-\n" +
    "# build, but the Sveltia CMS at /admin (docs/DEVELOPMENT.md section 20) commits\n" +
    "# straight to assets/data/products.json, and that needs to be turned\n" +
    "# back into products-data.js/shop.html/faq.html/products/*.html/sitemap.xml/\n" +
    "# llms.txt on every deploy, not just when a human remembers to run\n" +
    "# scripts/build-site-data.js by hand.\n" +
    "#\n" +
    "# Auto-generated by scripts/build-security-headers.js -- don't hand-edit the\n" +
    '# [[headers]] for = "/*" block below, it\'ll just get overwritten and could\n' +
    "# drift out of sync with _headers again. Edit the csp/otherHeaders\n" +
    "# arrays in that script instead, then re-run it.\n\n" +
    "[build]\n" +
    // NOT ".": the repository used to be the publish directory, with the
    // source, docs and Worker held back only by the redirect rules further
    // down, and Netlify served `/Workers/checkout.js` and `/AGENTS.MD` past
    // them (it resolves files case-insensitively; the rules match as typed).
    // scripts/prepare-publish.js, the last build step, copies what the site
    // serves into dist/ and nothing else.
    '  publish = "dist"\n' +
    // The unshallow in front is what lets sitemap.xml carry real per-page
    // <lastmod> dates. build-site-data.js asks `git log` when each page's
    // sources last changed, and git does not fail on a shallow clone -- it
    // answers with the graft-point date for every file whose real last change
    // sits below it, so all 32 entries collapse onto one value. That is the
    // state a 2026-09-02 audit (L-1) flagged and the lastmod block was written
    // to escape. gitHistoryIsComplete() now refuses to fabricate dates and
    // preserves the committed ones instead, which is safe but goes stale if no
    // build ever has full history -- so give the build full history here.
    //
    // Failure is a no-op by construction: `--unshallow` on an already-complete
    // repository is a fatal error, an unauthenticated fetch is another, and
    // both are swallowed. The build then preserves the committed dates exactly
    // as it does today.
    //
    // The echo is not decoration, and it deliberately reports the RESULTING
    // STATE rather than the fetch's exit code -- those two answer different
    // questions, and only the state matters. `--unshallow` exits non-zero both
    // when the repository was already complete (dates get computed) and when
    // the fetch could not run at all (dates get preserved), so the exit code
    // cannot tell those apart. Without this line a fetch that silently never
    // works looks exactly like one that works, and the whole thing could be a
    // no-op for months unnoticed. `sitemap-git-shallow=false` in the deploy log
    // means the dates in the published sitemap were computed; `=true` means the
    // committed ones were preserved; `=unknown` means no usable git. That log
    // line is also the cheapest answer to the question AGENTS.md leaves open --
    // whether Netlify's build clone is shallow at all, which has never been
    // read off a build log. The next production deploy states it outright.
    // No quotes in the command: the values cannot contain spaces, so nothing
    // here needs TOML escaping that a later edit could get wrong.
    //
    // minify-assets.js is the last step that changes a file, and the one
    // whose output is never committed: the committed assets/js and assets/css
    // stay readable source that every test runs against, and the minified
    // bytes exist only on Netlify's build machine. prepare-publish.js then
    // copies the built tree, minus everything that is not the site, into the
    // publish directory. It runs after build-site-data.js because that regenerates
    // the *-data.js files it shrinks, and after build-security-headers.js
    // so the headers are written from the source tree the tests know. It
    // never touches sw.js (the live-site deploy check greps its CACHE_NAME
    // line) or any HTML (inline scripts are CSP-hashed), and file names do
    // not change, so the sw.js precache list and every ?v=2.0 reference
    // stay valid. scripts/minified-build.browser.test.js drives the site
    // from a minified copy of the tree so a breaking minifier upgrade fails
    // CI rather than the next deploy.
    '  command = "git fetch --unshallow 2>/dev/null || true; echo sitemap-git-shallow=$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown); node scripts/optimize-images.js && node scripts/generate-maskable-icons.js && node scripts/generate-og-cards.js && node scripts/build-site-data.js && node scripts/build-security-headers.js && node scripts/minify-assets.js && node scripts/prepare-publish.js"\n' +
    // Netlify meters this site in credits -- every build spends them -- and
    // this account's allowance ran out on 2026-09-04; the site could not
    // deploy at all until more were bought. A large share of the commits
    // that reach main change nothing Netlify serves -- CI workflow tweaks,
    // docs, the Cloudflare Worker (deployed by Cloudflare, not here), test
    // files -- so the build now refuses to spend credits on
    // them. git's exit code IS the decision: 0 (no difference outside the
    // excluded paths) cancels the build, anything else builds.
    //
    // The two tests in front of git are the safe default, and the first
    // version of this rule did not have them. Measured 2026-09-05: with
    // CACHED_COMMIT_REF empty the shell drops the word and `git diff --quiet
    // <commit> -- ...` compares the commit to the (clean) checkout -- exit 0,
    // build SKIPPED; with CACHED_COMMIT_REF equal to COMMIT_REF (Netlify's
    // first build, or a cleared cache) `git diff --quiet X X` is exit 0 too --
    // build SKIPPED. The comment here used to promise the opposite. Either
    // test failing exits 1, and 1 builds. `x` prefixes keep `[` well-formed
    // when a value is empty, without quotes that TOML would need escaping. Excludes only what is certainly not part of
    // the deploy; a needless build is cheap next to a skipped one, so when in
    // doubt leave a path OUT of this list. :(top,glob,exclude)*.md scopes the
    // Markdown exclusion to top-level docs so published products/*.md and
    // journal/*.md still trigger deploys; docs/ and workers/ are excluded by
    // directory, and withheld root configs match scripts/prepare-publish.js.
    // Generated here, like the rest of this file: a hand-edit does not
    // survive the next run of this script.
    "\n" +
    "  # Skip the build -- and its credits -- when nothing that ships changed.\n" +
    "  # git exits 0 when the diff since the last deployed commit touches only\n" +
    "  # the excluded paths (CI workflows, docs, the Cloudflare Worker, tests,\n" +
    "  # withheld root configs), and Netlify cancels a build whose ignore command\n" +
    "  # exits 0. Anything else builds, and the two tests up front make sure of\n" +
    "  # that when there is no cached commit to diff against (first build, cleared\n" +
    "  # cache): without them git compared the checkout to itself and skipped.\n" +
    "  # Top-level *.md is excluded with :(top,glob,exclude) so published\n" +
    "  # products/*.md and journal/*.md still trigger deploys. Excludes only what\n" +
    "  # is certainly not served; when in doubt leave a path out of this list.\n" +
    "  # Generated by scripts/build-security-headers.js.\n" +
    "  ignore = \"[ x$CACHED_COMMIT_REF != x ] && [ x$CACHED_COMMIT_REF != x$COMMIT_REF ] && git diff --quiet $CACHED_COMMIT_REF $COMMIT_REF -- . ':(exclude)docs' ':(exclude)workers' ':(exclude)cms-auth' ':(exclude).github' ':(exclude).claude' ':(exclude)run-launch-checks.command' ':(exclude)eslint.config.mjs' ':(exclude).gitignore' ':(exclude).prettierignore' ':(exclude).prettierrc.json' ':(exclude).stylelintrc.json' ':(top,glob,exclude)*.md' ':(exclude)scripts/*.test.js' ':(exclude)scripts/fixtures'\"\n\n" +
    // This block used to be hand-written into netlify.toml, which meant every
    // run of this script silently deleted it -- taking image optimization off
    // the deploy with it. Generated here so the two cannot drift apart again.
    "# The build needs devDependencies -- scripts/optimize-images.js requires\n" +
    '# "sharp" to generate each new photo\'s AVIF/WebP variants. Netlify installs\n' +
    "# devDependencies by default, but setting NODE_ENV=production (easy to do in\n" +
    "# the UI, and a common habit) silently makes npm skip them. Ask for them\n" +
    "# explicitly so that can't happen. optimize-images.js also degrades to a\n" +
    "# warning if sharp is missing anyway, so a mistake here costs unoptimized\n" +
    "# photos rather than a failed deploy.\n" +
    "#\n" +
    // Netlify meters this site in credits -- every build spends them -- and
    // this account's allowance ran out on 2026-09-04, so anything a build
    // downloads and never opens is worth deleting. Asking for
    // devDependencies (above) also installs puppeteer
    // and playwright -- the browser drivers the tests drive -- and their
    // install steps fetch browsers. Names verified on 2026-09-05 by reading
    // node_modules, not the docs: puppeteer 25.3.0 declares postinstall
    // "node install.mjs", whose downloadBrowsers() returns early when
    // lib/puppeteer/getConfiguration.js finds PUPPETEER_SKIP_DOWNLOAD --
    // that exact name, the pre-19.x PUPPETEER_SKIP_CHROMIUM_DOWNLOAD being
    // gone from 25.x, and the same name CI already sets in
    // .github/workflows/test.yml. playwright 1.62.1 registers no install
    // script at all, so it downloads nothing today; playwright-core's
    // installBrowsersForNpmInstall() still gates on
    // PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD, so that one is set too and a version
    // bump cannot quietly put the download back. Both read "1" as true. The
    // deploy launches no browser; the jobs that do run elsewhere, where
    // neither variable is set and both tools install a browser as usual.
    "# Asking for devDependencies also installs puppeteer and playwright, the\n" +
    "# browser drivers the tests drive. Puppeteer's install step downloads\n" +
    "# ~170MB of Chrome; playwright ships no install script at the version in\n" +
    "# package-lock.json but has long honoured the variable below, so it is\n" +
    "# set too rather than waiting for a bump to bring the download back.\n" +
    "# Nothing in the build command above opens a browser -- it optimizes\n" +
    "# images, rebuilds site data and rewrites these headers -- so those\n" +
    "# bytes are credits bought and thrown away. Netlify meters this site in\n" +
    "# credits, and every build spends them; this account's allowance ran out\n" +
    "# on 2026-09-04. These two lines are credits back. CI and laptops set\n" +
    "# neither, so the tests still get real browsers.\n" +
    "#\n" +
    "# The Node version for this build is pinned in .nvmrc (Netlify reads that\n" +
    "# ahead of every other source), not here -- one source of truth.\n" +
    "[build.environment]\n" +
    '  NPM_FLAGS = "--include=dev"\n' +
    '  PUPPETEER_SKIP_DOWNLOAD = "1"\n' +
    '  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"\n\n' +
    // ---- deploy-time HTML post-processing: OFF ----
    // See the CLEAN_URL_SKIP comment near the top of this script. Netlify's
    // post-processing re-serialised every page's HTML with single-quoted
    // attributes, which truncated `aria-label="Y'allternative Living home"`
    // at the apostrophe on all 36 pages -- the site's primary home link
    // announced as "Y" to a screen reader, and no repo-level test could see
    // it because the repo's own bytes were correct (audit C, finding C1).
    // The same pass rewrote every internal href to an extensionless URL that
    // is not the canonical one (finding M8).
    //
    // pretty_urls under [build.processing.html] is the ONE key that still
    // does anything here. Netlify's wider Asset Optimization stage (the old
    // [build.processing] skip_processing switch, plus the css/js/images
    // blocks) was deprecated in July 2023 and end-of-serviced on 2023-10-17,
    // so it is absent from the current docs and writing it would be
    // cargo-cult. A netlify.toml setting overrides the dashboard toggle, so
    // this also cannot be switched back on in the UI by accident.
    //
    // Turning pretty_urls off does NOT stop Netlify serving /shop from
    // shop.html: extensionless resolution is core routing with no toggle at
    // all, which is exactly why every twin below needs a FORCED 301.
    //
    // THIS BLOCK IS GENERATED. It lived only in netlify.toml once, which is
    // how the [build.environment] block above got silently deleted on the
    // next run of this script -- a hand-edit here does not survive a deploy.
    "# Deploy-time HTML post-processing is OFF. Netlify's Pretty URLs pass\n" +
    "# re-serialises every page and re-quotes attributes with single quotes,\n" +
    "# which truncated the brand link's aria-label at the apostrophe in\n" +
    '# "Y\'allternative" and rewrote internal hrefs to extensionless URLs that\n' +
    "# contradict each page's canonical. The bytes in this repo are the bytes\n" +
    "# that ship, and this key overrides the dashboard toggle so it cannot be\n" +
    "# turned back on in the UI. (The old [build.processing] skip_processing\n" +
    "# switch is deliberately NOT written: Netlify end-of-serviced that whole\n" +
    "# stage on 2023-10-17, so it is a no-op.)\n" +
    "# Generated by scripts/build-security-headers.js.\n" +
    "[build.processing.html]\n" +
    "  pretty_urls = false\n\n" +
    // ---- retired Netlify Functions ----
    // The four Netlify Functions this site used to run are deleted; the money
    // path is one Cloudflare Worker now (workers/checkout.js). No redirect
    // rule is emitted for their old /.netlify/functions/* URLs: Netlify
    // reserves that prefix and rejects redirect rules on it ("4 invalid
    // redirect rules" on deploy), and a deleted function already answers 404.
    // The client code no longer references those paths (asserted in
    // scripts/cart-engine.test.js).
    "# The Netlify Functions this site used to run are gone -- the money path\n" +
    "# is one Cloudflare Worker now (workers/checkout.js), reached via the\n" +
    "# /api/* proxy below. Generated by scripts/build-security-headers.js.\n\n" +
    // ---- the Worker proxy ----
    // The cart POSTs to a same-origin /api/checkout (assets/js/cart.js's
    // CHECKOUT_URL) and the other pages POST to their own /api/... paths. The
    // code that answers all of them is one Cloudflare Worker
    // (workers/checkout.js), which lives on a workers.dev hostname. status=200
    // makes this a PROXY rather than a redirect: Netlify fetches the Worker
    // server-side and returns its response, so the browser only ever talks to
    // yallternativeliving.com.
    //
    // Same-origin on purpose, and not just for tidiness -- the CSP below sets
    // connect-src 'self', so a fetch straight to workers.dev would be blocked
    // outright. Proxying keeps checkout working without punching a hole in the
    // CSP for a third-party origin.
    //
    // The wildcard matters for the webhook in particular: Netlify must forward
    // the request body BYTE FOR BYTE, because the Worker verifies Stripe's
    // signature over the raw bytes. If a Stripe delivery ever fails signature
    // verification through this hop, register the workers.dev URL with Stripe
    // directly instead -- see workers/README.md.
    //
    // A Cloudflare Worker *Route* on the real domain would remove this hop,
    // but Routes require Cloudflare to run the domain's DNS, and DNS lives at
    // Netlify. Not worth migrating a working site for it.
    //
    // This block is here rather than hand-written into netlify.toml because
    // this script rewrites that whole file on every deploy -- an edit made
    // directly there would vanish on the next build.
    "# Every /api/* route is answered by the Cloudflare Worker. `:splat` is the\n" +
    "# matched remainder, so /api/order-status reaches the Worker as\n" +
    "# /order-status -- workers/checkout.js's routeOf() accepts both spellings.\n" +
    "# The cart posts to " +
    CHECKOUT_PATH +
    "; assets/js/cart.js's CHECKOUT_URL must agree.\n" +
    "[[redirects]]\n" +
    '  from = "' +
    API_PROXY_FROM +
    '"\n' +
    '  to = "' +
    API_PROXY_TO +
    '"\n' +
    "  status = 200\n" +
    "  force = true\n" +
    '  signed = "API_PROXY_SIGNING_SECRET"\n\n' +
    // ---- the first-party analytics proxy ----
    // Two explicit paths, never a splat, and deliberately ABOVE the clean-URL
    // 301s further down: an extensionless-twin rule that ever grew a wildcard
    // would otherwise redirect the tracker's POST and silently end analytics.
    //
    // status = 200 makes both of these PROXIES, not redirects -- Netlify
    // fetches Umami server-side and returns the response, so the browser only
    // ever sees yallternativeliving.com. That is the whole point: list-based
    // blockers match hostnames, and cloud.umami.is / gateway.umami.is are both
    // on those lists (the shop owner's own router blocks them at DNS).
    //
    // force = true because Netlify's core routing would otherwise try to
    // resolve these paths against the published tree first, and there is no
    // /porch-light directory in the repo -- an unforced rule would 404.
    //
    // CAVEAT, MEASURED FROM UMAMI'S SOURCE, NOT GUESSED: Umami resolves the
    // visitor's IP from the first header present in a fixed list
    // (src/lib/ip.ts on master) that puts `cf-connecting-ip` AHEAD of
    // `x-nf-client-connection-ip` and `x-forwarded-for`. gateway.umami.is is
    // behind Cloudflare, which sets cf-connecting-ip to whoever opened the
    // connection -- which through this hop is Netlify, not the shopper. See
    // docs/ANALYTICS.md "What the proxy costs" before reading visitor counts
    // or the country breakdown as gospel.
    "# The analytics tracker is served and sends through THIS origin. Blockers\n" +
    "# match hostnames, so a first-party path is what keeps the shop countable.\n" +
    "# Two explicit paths, never a splat, and above the clean-URL rules below.\n" +
    "# Paths are defined once in scripts/lib/analytics-proxy.js -- the tracker\n" +
    "# tag in every page's <head> is generated from the same constants.\n" +
    analyticsProxyRules()
      .map(function (pair) {
        return (
          "[[redirects]]\n" +
          '  from = "' +
          pair[0] +
          '"\n' +
          '  to = "' +
          pair[1] +
          '"\n' +
          "  status = 200\n" +
          "  force = true\n\n"
        );
      })
      .join("") +
    // Belt to prepare-publish.js's braces: none of these paths is in the
    // publish directory any more, and these rules keep answering 404 for them
    // if that ever regresses (audit: Medium, SEO/content -- 1.5 MB of scripts/
    // alone was once a live URL on the real domain). Netlify applies the first MATCHING rule, and none of these
    // patterns overlap /api/*, so they block just as well after it as before
    // it. /admin/* is deliberately absent: the CMS has to keep being served.
    // /netlify/* still blocks the (now empty) source directory; the retired
    // function URLs under /.netlify/functions/ simply 404 (Netlify reserves
    // that prefix, so no rule can be written for it).
    "# Source, docs and tooling are never copied into the publish directory\n" +
    "# (scripts/prepare-publish.js); these rules are the second layer.\n" +
    "# /admin/ is deliberately not in this list -- the CMS is served.\n" +
    BLOCKED_PATHS.map(function (blockedPath) {
      return (
        "[[redirects]]\n" +
        '  from = "' +
        blockedPath +
        '"\n' +
        '  to = "/404.html"\n' +
        "  status = 404\n" +
        "  force = true\n\n"
      );
    }).join("") +
    // ---- clean URL for the printed-on-the-label safety page ----
    // MoCRA requires the LABEL to carry a contact through which a consumer can
    // report an adverse event, so this shop prints https://yallternativeliving
    // .com/safety on the packaging. A printed URL cannot be changed after the
    // jar is sold, so it must never 404: status=200 makes this a rewrite, not a
    // redirect -- /safety and /safety.html both serve the page, and the page's
    // own <link rel="canonical"> points search engines at the .html spelling so
    // the two are not indexed as duplicates. Netlify's own "pretty URLs" would
    // usually cover this; it is written out because the label is permanent and
    // a default that can be toggled off in a dashboard is not a guarantee.
    "# Clean URL for the safety page. This path is PRINTED ON THE PACKAGING\n" +
    "# (MoCRA adverse-event contact), so it must resolve forever. status=200 is\n" +
    "# a rewrite: /safety and /safety.html both serve safety.html.\n" +
    "[[redirects]]\n" +
    '  from = "/safety"\n' +
    '  to = "/safety.html"\n' +
    "  status = 200\n\n" +
    // ---- the error page answers 404 (audit C, finding L6) ----
    // Genuinely missing paths already 404. The error page itself was
    // fetchable at 200 under both /404 and /404.html, which is a soft-404
    // signal. force = true is required on BOTH rules: 404.html is a real file
    // in the publish root, and Netlify resolves the extensionless /404 to that
    // same file before consulting an unforced rule, so without force each
    // spelling is served with its old 200 (verified live 2026-09-02: the
    // unforced /404 rule was ignored while the forced /404.html one held).
    "# The error page itself answers 404, not 200 -- it was fetchable at 200\n" +
    "# under both spellings, which reads as a soft 404 to a crawler.\n" +
    "[[redirects]]\n" +
    '  from = "/404"\n' +
    '  to = "/404.html"\n' +
    "  status = 404\n" +
    "  force = true\n\n" +
    "[[redirects]]\n" +
    '  from = "/404.html"\n' +
    '  to = "/404.html"\n' +
    "  status = 404\n" +
    "  force = true\n\n" +
    "# Order status lookup consolidated into Your Orders (/orders.html).\n" +
    "# Permanent 301 redirects preserve query strings (e.g. ?session_id=...) so\n" +
    "# existing receipt and shipping email links land directly in the expanded\n" +
    "# receipt code lookup panel.\n" +
    "[[redirects]]\n" +
    '  from = "/order-status.html"\n' +
    '  to = "/orders.html"\n' +
    "  status = 301\n" +
    "  force = true\n\n" +
    "[[redirects]]\n" +
    '  from = "/order-status"\n' +
    '  to = "/orders.html"\n' +
    "  status = 301\n" +
    "  force = true\n\n" +
    // ---- extensionless twins 301 to the canonical .html (finding M8) ----
    // One explicit rule per shipped page, never a "/*" splat: a catch-all
    // here would sit after the /api/* proxy but before nothing else, and any
    // future reordering would let it swallow the checkout path.
    "# Every page was reachable at TWO live URLs (/shop and /shop.html, both\n" +
    "# 200) while the canonical named only one and every internal link pointed\n" +
    "# at the other. The extensionless spelling now 301s to the canonical .html.\n" +
    "# force = true because Netlify's core routing resolves /shop to shop.html\n" +
    "# on its own -- that is not the Pretty URLs feature and has no toggle, so\n" +
    "# an unforced rule would lose to the content Netlify already found there.\n" +
    "# One explicit rule per page -- deliberately not a catch-all splat, which\n" +
    "# could shadow the /api/* proxy above. Generated from the page list by\n" +
    "# scripts/build-security-headers.js; add a page and its rule appears.\n" +
    cleanUrlRedirects()
      .map(function (pair) {
        return (
          "[[redirects]]\n" +
          '  from = "' +
          pair[0] +
          '"\n' +
          '  to = "' +
          pair[1] +
          '"\n' +
          "  status = 301\n" +
          "  force = true\n\n"
        );
      })
      .join("") +
    // Unforced and last of the page rules: Netlify serves a page that exists
    // before it looks at this one, so only an address with no product behind
    // it any more (a deleted one in a bookmark, a search result, a printed QR
    // code) gets here. 302, because a product can come back.
    "# A product page that is gone sends the shopper to the shop, not a 404.\n" +
    "[[redirects]]\n" +
    '  from = "/products/*"\n' +
    '  to = "/shop.html"\n' +
    "  status = 302\n\n" +
    "# Long-lived caching for hashed/never-changing assets. Pages themselves\n" +
    "# (index.html, shop.html, etc.) intentionally aren't cached long here --\n" +
    "# Netlify already serves them with an ETag + must-revalidate by default,\n" +
    "# so browsers re-check on every visit and always get the latest deploy.\n" +
    "[[headers]]\n" +
    '  for = "/assets/img/*"\n' +
    "  [headers.values]\n" +
    '    Cache-Control = "public, max-age=31536000, immutable"\n\n' +
    "[[headers]]\n" +
    '  for = "/assets/img-optimized/*"\n' +
    "  [headers.values]\n" +
    '    Cache-Control = "public, max-age=31536000, immutable"\n\n' +
    "[[headers]]\n" +
    '  for = "/assets/fonts/*"\n' +
    "  [headers.values]\n" +
    '    Cache-Control = "public, max-age=31536000, immutable"\n\n' +
    "[[headers]]\n" +
    "  # Scripts and styles: revalidate every time (Netlify answers 304 from its\n" +
    "  # ETag, so this costs a round trip and no bytes). The old seven-day\n" +
    "  # max-age let a returning shopper run stale cart/checkout code for a\n" +
    "  # week: the browser cache answered before the service worker could\n" +
    "  # even see the request (verify-D H-2).\n" +
    '  for = "/assets/css/*"\n' +
    "  [headers.values]\n" +
    '    Cache-Control = "public, max-age=0, must-revalidate"\n\n' +
    "[[headers]]\n" +
    '  for = "/assets/js/*"\n' +
    "  [headers.values]\n" +
    '    Cache-Control = "public, max-age=0, must-revalidate"\n\n' +
    "# Baseline security headers on every page -- identical policy to\n" +
    "# _headers (see this script's csp/otherHeaders).\n" +
    "[[headers]]\n" +
    '  for = "/*"\n' +
    "  [headers.values]\n" +
    otherHeaders
      .map(function (pair) {
        return "    " + pair[0] + " = " + JSON.stringify(pair[1]) + "\n";
      })
      .join("") +
    "    Content-Security-Policy = " +
    JSON.stringify(csp) +
    "\n\n" +
    SENSITIVE_NO_REFERRER_PAGES.map(function (sensitivePath) {
      return (
        "[[headers]]\n" +
        '  for = "' +
        sensitivePath +
        '"\n' +
        "  [headers.values]\n" +
        '    Referrer-Policy = "no-referrer"\n' +
        '    Cache-Control = "no-store"\n' +
        '    Cross-Origin-Resource-Policy = "same-origin"\n\n'
      );
    }).join("") +
    "# Sveltia CMS (product editor, see docs/DEVELOPMENT.md section 20) gets its own\n" +
    '# CSP here -- more specific paths win over "/*" on Netlify, so this\n' +
    "# replaces (not adds to) the baseline CSP above for anything under\n" +
    "# /admin/. See the adminCsp comment in this script for what's in it\n" +
    "# and the honest caveat about it not being verified against a live\n" +
    "# GitHub-backed CMS session yet.\n" +
    "[[headers]]\n" +
    '  for = "/admin/*"\n' +
    "  [headers.values]\n" +
    "    Content-Security-Policy = " +
    JSON.stringify(adminCsp) +
    "\n" +
    "    X-Robots-Tag = " +
    JSON.stringify(ADMIN_ROBOTS_TAG) +
    "\n" +
    '    Referrer-Policy = "no-referrer"\n' +
    '    Cache-Control = "no-store"\n' +
    '    Cross-Origin-Resource-Policy = "same-origin"\n';
  fs.writeFileSync(path.join(ROOT, "netlify.toml"), netlifyToml);
  console.log("wrote netlify.toml");

  console.log("");
  console.log(
    "CSP covers " +
      hashes.length +
      " inline script hash(es). Analytics allows both routes: cloud.umami.is/gateway.umami.is " +
      "direct, falling back to " +
      analyticsProxy.ANALYTICS_PROXY_PREFIX +
      "/ on this domain when a blocker stops the first."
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
  run();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    extractInlineScripts: extractInlineScripts,
    sha256Base64: sha256Base64,
    allPages: allPages,
    readBaseline: readBaseline,
    findUnapprovedHashes: findUnapprovedHashes,
    BASELINE_PATH: BASELINE_PATH,
    BLOCKED_PATHS: BLOCKED_PATHS,
    CLEAN_URL_SKIP: CLEAN_URL_SKIP,
    shippedHtmlPages: shippedHtmlPages,
    cleanUrlRedirects: cleanUrlRedirects,
    analyticsProxyRules: analyticsProxyRules
  };
}

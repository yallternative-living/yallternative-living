"use strict";

/**
 * @fileoverview Shared GitHub & Sveltia CMS network mock harness for CMS
 * browser regression suites.
 *
 * Centralizes mock git tree generation, /admin/* CSP extraction, offline
 * node_modules/@sveltia/cms asset serving, and teardown-safe Puppeteer
 * request interception (safeRespond / safeContinue).
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { readPackageSveltiaVersion } = require("./sveltia-pins.js");

const DEFAULT_ROOT = path.resolve(__dirname, "..", "..");

const CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS"
});

const LOCAL_SVELTIA_MIME = Object.freeze({
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2"
});

/**
 * Builds a mocked GitHub git tree array from fixture-backed repo file entries.
 *
 * @param {Array<{ repoPath: string, fixturePath: string }>} mockFiles
 * @param {string} [rootDir]
 * @returns {Array<{ path: string, fixturePath: string, mode: string, type: string, sha: string, size: number }>}
 */
function buildMockTree(mockFiles, rootDir = DEFAULT_ROOT) {
  return mockFiles.map(({ repoPath, fixturePath }) => {
    const absPath = path.join(rootDir, fixturePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Required fixture file missing from repo: ${fixturePath}`);
    }
    const buf = fs.readFileSync(absPath);
    const sha = crypto.createHash("sha1").update(buf).digest("hex");
    return {
      path: repoPath,
      fixturePath,
      mode: "100644",
      type: "blob",
      sha,
      size: buf.length
    };
  });
}

/**
 * Extracts the `/admin/*` Content-Security-Policy header value from `_headers`.
 *
 * @param {string} [rootDir]
 * @returns {string}
 */
function readAdminCsp(rootDir = DEFAULT_ROOT) {
  const headersFile = fs.readFileSync(path.join(rootDir, "_headers"), "utf8");
  const match = headersFile.match(
    /\/admin\/\*(?:\s*\n[ \t]+[^\n]+)*?\s*\n[ \t]*Content-Security-Policy:\s*(.+)/
  );
  if (!match || !match[1].trim()) {
    throw new Error("_headers has no Content-Security-Policy for /admin/*");
  }
  return match[1].trim();
}

/**
 * Creates a reusable offline responder that serves `@sveltia/cms` metadata and
 * versioned assets from `node_modules/@sveltia/cms` with CORS headers and
 * directory-traversal protection.
 *
 * @param {object} [options]
 * @param {string} [options.rootDir]
 * @param {string} [options.sveltiaVersion]
 * @returns {(url: string) => { status: number, headers: Readonly<Record<string, string>>, contentType: string, body: string | Buffer } | null}
 */
function createLocalSveltiaResponder({ rootDir = DEFAULT_ROOT, sveltiaVersion } = {}) {
  const resolvedSveltiaVersion = sveltiaVersion || readPackageSveltiaVersion(rootDir);
  const localPackages = [
    {
      pattern: /^https:\/\/unpkg\.com\/@sveltia\/cms@[^/]+\/(.+?)(?:[?#].*)?$/,
      root: path.resolve(rootDir, "node_modules", "@sveltia", "cms")
    },
    {
      pattern: /^https:\/\/unpkg\.com\/@sindresorhus\/transliterate@[^/]+\/(.+?)(?:[?#].*)?$/,
      root: path.resolve(rootDir, "node_modules", "@sindresorhus", "transliterate")
    }
  ];

  return function matchLocalSveltiaAsset(url) {
    if (!url || typeof url !== "string") {
      return null;
    }
    if (url === "https://unpkg.com/@sveltia/cms/package.json") {
      return {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ name: "@sveltia/cms", version: resolvedSveltiaVersion })
      };
    }
    for (const pkg of localPackages) {
      const match = url.match(pkg.pattern);
      if (!match) {
        continue;
      }
      const rel = match[1];
      const abs = path.resolve(pkg.root, rel);
      if (
        !abs.startsWith(pkg.root + path.sep) ||
        !fs.existsSync(abs) ||
        !fs.statSync(abs).isFile()
      ) {
        return null;
      }
      const ext = path.extname(abs).toLowerCase();
      return {
        status: 200,
        headers: CORS_HEADERS,
        contentType: LOCAL_SVELTIA_MIME[ext] || "application/octet-stream",
        body: fs.readFileSync(abs)
      };
    }
    return null;
  };
}

/**
 * Installs offline Sveltia CMS asset serving and mocked GitHub REST/GraphQL
 * request interception on a Puppeteer page.
 *
 * @param {import("puppeteer-core").Page} page
 * @param {Array<{ path: string, fixturePath?: string, mode: string, type: string, sha: string, size: number, text?: string }>} tree
 * @param {object} [options]
 * @param {string} [options.rootDir]
 * @param {string} [options.sveltiaVersion]
 * @param {string} [options.commitOid]
 * @param {string|null} [options.contentJsonOverride]
 * @param {(ctx: { req: import("puppeteer-core").HTTPRequest, url: string, safeRespond: (req: import("puppeteer-core").HTTPRequest, payload: object) => Promise<void>, safeContinue: (req: import("puppeteer-core").HTTPRequest) => Promise<void>, corsHeaders: Readonly<Record<string, string>> }) => unknown} [options.beforeRequest]
 */
function installGitHubMock(
  page,
  tree,
  {
    rootDir = DEFAULT_ROOT,
    sveltiaVersion,
    commitOid = "deadbeef1234",
    contentJsonOverride = null,
    beforeRequest = null
  } = {}
) {
  const matchLocalSveltiaAsset = createLocalSveltiaResponder({ rootDir, sveltiaVersion });

  const safeRespond = (req, payload) => {
    try {
      return Promise.resolve(req.respond(payload)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };
  const safeContinue = (req) => {
    try {
      return Promise.resolve(req.continue()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };

  page.on("request", (req) => {
    const url = req.url();
    if (contentJsonOverride && url.includes("/assets/data/content.json")) {
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json; charset=utf-8",
        body: contentJsonOverride
      });
    }
    if (url.startsWith("https://www.githubstatus.com/")) {
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({
          status: { indicator: "none", description: "All Systems Operational" }
        })
      });
    }
    const localSveltiaResponse = matchLocalSveltiaAsset(url);
    if (localSveltiaResponse) {
      return safeRespond(req, localSveltiaResponse);
    }
    if (typeof beforeRequest === "function") {
      const handled = beforeRequest({
        req,
        url,
        safeRespond,
        safeContinue,
        corsHeaders: CORS_HEADERS
      });
      if (handled) {
        return handled;
      }
    }
    if (!url.includes("api.github.com")) {
      return safeContinue(req);
    }
    if (req.method() === "OPTIONS") {
      return safeRespond(req, { status: 204, headers: CORS_HEADERS });
    }
    if (url.endsWith("/user")) {
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({
          login: "savanna",
          name: "Savanna",
          email: "savanna@example.com"
        })
      });
    }
    if (url.includes("/git/trees/")) {
      const apiTree = tree.map(({ path: p, mode, type, sha, size }) => ({
        path: p,
        mode,
        type,
        sha,
        size
      }));
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ sha: "tree123", tree: apiTree, truncated: false })
      });
    }
    if (
      url.includes("/repos/yallternative-living/yallternative-living") &&
      !url.includes("/graphql")
    ) {
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ permissions: { push: true }, default_branch: "main" })
      });
    }
    if (url.includes("/graphql")) {
      let body;
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {
        body = {};
      }
      const query = body.query || "";
      if (query.includes("pullRequests")) {
        return safeRespond(req, {
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({ data: { repository: { pullRequests: { nodes: [] } } } })
        });
      }
      if (query.includes("history(first: 1)")) {
        return safeRespond(req, {
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({
            data: {
              repository: {
                ref: {
                  target: {
                    history: {
                      nodes: [{ oid: commitOid, message: "init" }]
                    }
                  }
                }
              }
            }
          })
        });
      }
      if (
        query.includes("blob_") ||
        query.includes("object(oid:") ||
        query.includes("object(expression:")
      ) {
        const repoObj = {};
        const re = /(\w+):\s*object\((?:oid:\s*"([^"]+)"|expression:\s*"([^"]+)")\)/g;
        let m;
        while ((m = re.exec(query)) !== null) {
          const alias = m[1];
          const oid = m[2];
          const expr = m[3];
          const entry = oid
            ? tree.find((t) => t.sha === oid)
            : tree.find((t) => expr && expr.endsWith(":" + t.path));
          if (entry) {
            repoObj[alias] = {
              text:
                typeof entry.text === "string"
                  ? entry.text
                  : fs.readFileSync(path.join(rootDir, entry.fixturePath), "utf8")
            };
          }
        }
        return safeRespond(req, {
          status: 200,
          headers: CORS_HEADERS,
          contentType: "application/json",
          body: JSON.stringify({ data: { repository: repoObj } })
        });
      }
      return safeRespond(req, {
        status: 200,
        headers: CORS_HEADERS,
        contentType: "application/json",
        body: JSON.stringify({ data: {} })
      });
    }
    return safeRespond(req, {
      status: 200,
      headers: CORS_HEADERS,
      contentType: "application/json",
      body: JSON.stringify({})
    });
  });
}

module.exports = {
  CORS_HEADERS,
  LOCAL_SVELTIA_MIME,
  buildMockTree,
  readAdminCsp,
  createLocalSveltiaResponder,
  installGitHubMock
};

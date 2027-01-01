#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Repeatable Stitch Loop data-stream sync for Y'allternative Living.
 *
 * Collects project product data streams, strips PII and secrets, validates each
 * payload against Stitch's context schema, and sends them to the configured
 * Stitch Loop workspace via the `stitch` CLI (`create context`, `edit context`
 * for rolling snapshots, and `upload file` for local Markdown docs).
 *
 * Streams:
 *   d1       Read-only, PII-stripped aggregates from D1 (`yallternative-state`)
 *   health   Live `/api/health`, storefront probe, `_version.txt`, and optional
 *            Cloudflare Workers / `/api/client-report` log export (--logs-file)
 *   umami    Umami Cloud API metrics (requires UMAMI_API_KEY) or --umami-file
 *   qa       Perf budget metrics + optional smoke (--run-smoke) / i18n (--run-i18n)
 *            / local audit JSON (--qa-file)
 *   catalog  Snapshot of products, catalog config, public reviews, quiz, events,
 *            and search enrichment from `assets/data/`
 *   docs     Uploads `docs/STATE-LAYER.md`, `docs/ANALYTICS.md`, and `docs/TODO.md`
 *            via `stitch upload file`
 *
 * Usage:
 *   node scripts/stitch-sync.js --dry-run
 *   node scripts/stitch-sync.js --streams catalog,health,qa --dry-run
 *   node scripts/stitch-sync.js --streams d1,health,qa,catalog,docs --mode upsert
 *   node scripts/stitch-sync.js --streams umami --umami-file ./tmp/umami-export.json
 *   node scripts/stitch-sync.js --streams health --logs-file ./tmp/cf-logs.ndjson
 *   node scripts/stitch-sync.js --streams all --mode create --expire-days 30
 *   node scripts/stitch-sync.js --streams all --out-dir ./tmp/stitch-payloads --dry-run
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_WORKSPACE = "4fd420bb-fe83-4398-aaef-98d1e530e02d";
const DEFAULT_SITE_ORIGIN = "https://yallternativeliving.com";
const DEFAULT_D1_DB = "yallternative-state";
const DEFAULT_WRANGLER_SPEC = "wrangler@4.177.0";
const DEFAULT_STATE_FILE = path.join(ROOT, "tmp", "stitch-sync-state.json");
const DEFAULT_UMAMI_API_BASE = "https://api.umami.is/v1";
const MAX_CONTEXT_BYTES = 10 * 1024 * 1024;
const REPO_ANNOTATION = "yallternative-living/yallternative-living";
const ALL_STREAMS = ["d1", "health", "umami", "qa", "catalog", "docs"];
const DOC_PATHS = ["docs/STATE-LAYER.md", "docs/ANALYTICS.md", "docs/TODO.md"];

const D1_QUERIES = {
  ordersByStatus: `
    SELECT status, currency, delivery, is_gift_order,
           COUNT(*) AS order_count,
           SUM(amount_total) AS gross_amount_cents,
           MIN(created) AS earliest_created,
           MAX(created) AS latest_created
    FROM orders
    GROUP BY status, currency, delivery, is_gift_order
    ORDER BY order_count DESC`,
  ordersLast30Days: `
    SELECT date(created, 'unixepoch') AS day,
           COUNT(*) AS order_count,
           SUM(amount_total) AS gross_amount_cents
    FROM orders
    WHERE created >= strftime('%s', 'now', '-30 days')
    GROUP BY day
    ORDER BY day DESC`,
  inventoryStatus: `
    SELECT product_id, on_hand, reserved, (on_hand - reserved) AS available,
           seed_stock, seed_at, synced_at, updated_at
    FROM inventory
    ORDER BY available ASC, product_id ASC`,
  inventoryHoldsByState: `
    SELECT state, COUNT(*) AS hold_rows, SUM(qty) AS total_qty,
           MIN(created_at) AS oldest_ms, MAX(created_at) AS newest_ms
    FROM inventory_holds
    GROUP BY state`,
  restockDemand: `
    SELECT product_id, variant,
           SUM(CASE WHEN notified_at IS NULL THEN 1 ELSE 0 END) AS pending_signups,
           SUM(CASE WHEN notified_at IS NOT NULL THEN 1 ELSE 0 END) AS notified_signups
    FROM restock_signups
    GROUP BY product_id, variant
    ORDER BY pending_signups DESC, product_id ASC`,
  orderClaimsSummary: `
    SELECT claim_type, resolution, status,
           COUNT(*) AS claim_count,
           SUM(photo_count) AS total_photos,
           MAX(created_at) AS latest_ms
    FROM order_claims
    GROUP BY claim_type, resolution, status
    ORDER BY claim_count DESC`,
  changeRequestsSummary: `
    SELECT request_type, status,
           COUNT(*) AS request_count,
           MAX(created_at) AS latest_ms
    FROM order_change_requests
    GROUP BY request_type, status
    ORDER BY request_count DESC`,
  emailQueueSummary: `
    SELECT kind, status,
           COUNT(*) AS row_count,
           MAX(attempts) AS max_attempts,
           MIN(send_after) AS next_send_after_ms
    FROM email_queue
    GROUP BY kind, status
    ORDER BY kind ASC, status ASC`,
  emailSuppressionsByReason: `
    SELECT COALESCE(reason, 'unknown') AS reason, COUNT(*) AS count
    FROM email_suppression
    GROUP BY reason`,
  adverseEventsTriage: `
    SELECT COALESCE(product_id, 'unspecified') AS product_id,
           COALESCE(lot, 'unspecified') AS lot,
           COALESCE(channel, 'unspecified') AS channel,
           serious, status,
           COUNT(*) AS report_count,
           MIN(created_at) AS earliest_ms,
           MAX(created_at) AS latest_ms
    FROM adverse_events
    GROUP BY product_id, lot, channel, serious, status
    ORDER BY serious DESC, report_count DESC`,
  referralsByStatus: `
    SELECT status, COUNT(*) AS count, MAX(created_at) AS latest_ms
    FROM referral_attributions
    GROUP BY status`,
  promoRedemptionsByState: `
    SELECT state, COUNT(*) AS count, MAX(updated_at) AS latest_ms
    FROM promo_redemptions
    GROUP BY state`,
  squareSalesByState: `
    SELECT state, COUNT(*) AS sale_count, MAX(sold_at) AS latest_sold_ms
    FROM square_sales
    GROUP BY state`,
  squareCatalogSync: `
    SELECT COUNT(*) AS total_variations,
           SUM(CASE WHEN product_id IS NULL THEN 1 ELSE 0 END) AS unresolved_variations,
           MAX(last_pushed_at) AS last_pushed_ms
    FROM square_catalog`,
  webhookEventsSummary: `
    SELECT COALESCE(type, 'unknown') AS type, status,
           COUNT(*) AS event_count,
           MAX(claimed_at) AS latest_claimed_ms
    FROM webhook_events
    GROUP BY type, status
    ORDER BY event_count DESC`,
  scheduledJobs: `
    SELECT job, updated_at
    FROM job_state
    WHERE job NOT LIKE 'known-token%' AND job NOT LIKE 'token:%'
    ORDER BY updated_at DESC`
};

/* ------------------------------------------------------------------- CLI */

function parseArgs(argv) {
  const opts = {
    streams: [...ALL_STREAMS],
    mode: "upsert",
    dryRun: false,
    workspace: "",
    stateFile: DEFAULT_STATE_FILE,
    outDir: "",
    expireDays: null,
    days: 30,
    d1Local: false,
    logsFile: "",
    umamiFile: "",
    qaFile: "",
    runSmoke: false,
    runI18n: false,
    siteOrigin: DEFAULT_SITE_ORIGIN
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[i];
    };

    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--d1-local") {
      opts.d1Local = true;
    } else if (arg === "--run-smoke") {
      opts.runSmoke = true;
    } else if (arg === "--run-i18n") {
      opts.runI18n = true;
    } else if (arg === "--streams") {
      const raw = next().trim().toLowerCase();
      if (raw === "all") {
        opts.streams = [...ALL_STREAMS];
      } else {
        const list = raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of list) {
          if (!ALL_STREAMS.includes(s)) {
            throw new Error(`Unknown stream "${s}". Valid: ${ALL_STREAMS.join(", ")}, all`);
          }
        }
        opts.streams = [...new Set(list)];
      }
    } else if (arg === "--mode") {
      const mode = next().trim().toLowerCase();
      if (mode !== "upsert" && mode !== "create") {
        throw new Error(`Invalid --mode "${mode}". Use "upsert" or "create".`);
      }
      opts.mode = mode;
    } else if (arg === "--workspace" || arg === "-w") {
      opts.workspace = next().trim();
    } else if (arg === "--state-file") {
      opts.stateFile = path.resolve(next());
    } else if (arg === "--out-dir") {
      opts.outDir = path.resolve(next());
    } else if (arg === "--expire-days") {
      const n = Number(next());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--expire-days must be a positive number.");
      }
      opts.expireDays = n;
    } else if (arg === "--days") {
      const n = Number(next());
      if (!Number.isFinite(n) || n <= 0 || n > 365) {
        throw new Error("--days must be between 1 and 365.");
      }
      opts.days = Math.floor(n);
    } else if (arg === "--logs-file") {
      opts.logsFile = path.resolve(next());
    } else if (arg === "--umami-file") {
      opts.umamiFile = path.resolve(next());
    } else if (arg === "--qa-file") {
      opts.qaFile = path.resolve(next());
    } else if (arg === "--site-origin") {
      opts.siteOrigin = next().trim().replace(/\/+$/, "");
    } else {
      throw new Error(`Unknown flag: ${arg}. Run with --help for usage.`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Stitch Loop Data Sync for Y'allternative Living

Usage:
  node scripts/stitch-sync.js [options]

Options:
  --streams <list>      Comma-separated: ${ALL_STREAMS.join(",")} or "all" (default: all)
  --mode <upsert|create> Refresh rolling snapshots via edit context (default) or always create new
  --dry-run             Validate payloads and preview stitch CLI commands without sending live data
  --workspace, -w <id>  Override workspace ID (defaults to .stitch.json)
  --state-file <path>   Path to rolling snapshot context ID map (default: tmp/stitch-sync-state.json)
  --out-dir <dir>       Write collected JSON payloads to this directory for inspection
  --expire-days <n>     Set optional expireTime (now + n days) on context payloads
  --days <n>            Lookback window for Umami API stats (default: 30)
  --d1-local            Query local Wrangler D1 database instead of --remote
  --logs-file <path>    Ingest local Cloudflare/client-report JSON or NDJSON log file
  --umami-file <path>   Ingest local Umami JSON export file (fallback when UMAMI_API_KEY is unset)
  --qa-file <path>      Attach an extra local QA/audit JSON report to the qa stream
  --run-smoke           Run scripts/smoke-test.js and include its status in the qa stream
  --run-i18n            Run scripts/i18n-coverage-report.js (slow, launches browser)
  --site-origin <url>   Storefront origin to probe (default: ${DEFAULT_SITE_ORIGIN})
  --help, -h            Show this message
`);
}

/* --------------------------------------------------------------- Helpers */

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function resolveWorkspace(opts) {
  if (opts.workspace) return opts.workspace;
  if (process.env.STITCH_WORKSPACE) return process.env.STITCH_WORKSPACE.trim();
  const localCfg = readJsonSafe(path.join(ROOT, ".stitch.json"));
  if (localCfg && typeof localCfg.workspace === "string" && localCfg.workspace.trim()) {
    return localCfg.workspace.trim();
  }
  return DEFAULT_WORKSPACE;
}

function resolveUmamiWebsiteId() {
  const content = readJsonSafe(path.join(ROOT, "assets", "data", "content.json"));
  const id = content && content.site && content.site.umamiWebsiteId;
  if (typeof id === "string" && id.trim()) return id.trim();
  const wranglerPath = path.join(ROOT, "workers", "wrangler.toml");
  if (fs.existsSync(wranglerPath)) {
    const text = fs.readFileSync(wranglerPath, "utf8");
    const match = text.match(/UMAMI_WEBSITE_ID\s*=\s*"([^"]+)"/);
    if (match) return match[1].trim();
  }
  return "";
}

function scrubText(raw, maxLen = 400) {
  if (raw === null || raw === undefined) return "";
  let out = String(raw)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  // Strip query strings / fragments from URLs
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => match.split(/[?#]/)[0]);
  // Mask emails, JWTs, Stripe secrets/sessions, and bearer tokens
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]");
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    "[redacted-jwt]"
  );
  out = out.replace(/\b(?:sk|pk|rk|whsec|cs)_(?:live|test)_[A-Za-z0-9]+\b/g, "[redacted-stripe]");
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[redacted]");
  out = out.replace(/\b(?:gho|ghp|github_pat)_[A-Za-z0-9_]+\b/g, "[redacted-gh]");
  return out.slice(0, maxLen);
}

function sanitizeValue(val, depth = 0) {
  if (depth > 8) return "[max-depth]";
  if (typeof val === "string") return scrubText(val, 600);
  if (Array.isArray(val)) return val.slice(0, 500).map((item) => sanitizeValue(item, depth + 1));
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (
        /^(email|reporter_?email|recipient_?email|reporter_?name|reporter_?phone|sender_?name|personal_?message|ip_?hash|code_?hash|session_?id|payment_?intent|token|secret|password|authorization|cookie|unsub_?id)$/i.test(
          k
        )
      ) {
        continue;
      }
      out[k] = sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

function loadState(stateFile) {
  const data = readJsonSafe(stateFile);
  if (data && typeof data === "object" && data.contexts && typeof data.contexts === "object") {
    return data;
  }
  return { workspace: "", contexts: {}, updatedAt: null };
}

function saveState(stateFile, state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function validateContextBody(body) {
  const errors = [];
  if (!body || typeof body !== "object") errors.push("body must be an object");
  if (typeof body.description !== "string" || !body.description.trim()) {
    errors.push("body.description is required and must be a non-empty string");
  }
  if (typeof body.dataSource !== "string" || !body.dataSource.trim()) {
    errors.push("body.dataSource must be a non-empty string");
  }
  if (!body.data || (typeof body.data !== "object" && typeof body.data !== "string")) {
    errors.push("body.data must be a JSON object or non-empty JSON string");
  }
  if (body.annotations !== undefined) {
    if (
      !body.annotations ||
      typeof body.annotations !== "object" ||
      Array.isArray(body.annotations)
    ) {
      errors.push("body.annotations must be a string-to-string object");
    } else {
      for (const [k, v] of Object.entries(body.annotations)) {
        if (typeof v !== "string") {
          errors.push(`body.annotations.${k} must be a string`);
        }
      }
    }
  }
  if (body.schema !== undefined && typeof body.schema !== "string") {
    errors.push("body.schema must be a string");
  }
  if (body.expireTime !== undefined && typeof body.expireTime !== "string") {
    errors.push("body.expireTime must be an ISO timestamp string");
  }
  const bytes = Buffer.byteLength(JSON.stringify(body.data || {}), "utf8");
  if (bytes > MAX_CONTEXT_BYTES) {
    errors.push(`body.data size ${bytes} exceeds 10 MB Stitch limit`);
  }
  return errors;
}

function runStitch(args) {
  const out = execFileSync("stitch", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  });
  return out.trim();
}

function parseJsonResponse(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

function extractContextId(response) {
  if (!response || typeof response !== "object") return "";
  if (typeof response.id === "string" && response.id) return response.id;
  if (typeof response.name === "string" && response.name.includes("/contexts/")) {
    return response.name.split("/contexts/").pop();
  }
  if (response.data && typeof response.data === "object") {
    return extractContextId(response.data);
  }
  return "";
}

function expireTimeFromDays(days) {
  if (!days) return undefined;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Queries existing Stitch Loop contexts for this workspace so `--mode upsert`
 * refreshes rolling snapshots in place even on stateless CI runners without a
 * local `tmp/stitch-sync-state.json`.
 */
function discoverRemoteContexts(workspace) {
  const discovered = {};
  try {
    const raw = runStitch(["find", "contexts", "-w", workspace, "--limit", "100", "--json"]);
    const parsed = parseJsonResponse(raw);
    const items =
      parsed && parsed.data && Array.isArray(parsed.data.items)
        ? parsed.data.items
        : parsed && Array.isArray(parsed.items)
          ? parsed.items
          : [];
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      const ann = item.annotations;
      if (!ann || ann.repo !== REPO_ANNOTATION || typeof ann.stream !== "string") continue;
      if (!discovered[ann.stream]) {
        discovered[ann.stream] = {
          id: item.id,
          dataSource: item.dataSource || "",
          createTime: item.createTime || null
        };
      }
    }
  } catch {
    // Non-fatal: fall back to local state file or create a new context.
  }
  return discovered;
}

/* ----------------------------------------------------- Stream collectors */

async function collectD1Stream(opts) {
  const collectedAt = new Date().toISOString();
  const modeFlag = opts.d1Local ? "--local" : "--remote";
  const results = {};
  const errors = {};

  for (const [key, sql] of Object.entries(D1_QUERIES)) {
    const compactSql = sql.replace(/\s+/g, " ").trim();
    try {
      const stdout = execFileSync(
        "npx",
        [
          "--yes",
          DEFAULT_WRANGLER_SPEC,
          "d1",
          "execute",
          DEFAULT_D1_DB,
          modeFlag,
          "--json",
          "--command",
          compactSql
        ],
        {
          cwd: path.join(ROOT, "workers"),
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"]
        }
      );
      const parsed = JSON.parse(stdout);
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      results[key] = first && Array.isArray(first.results) ? first.results : [];
    } catch (err) {
      let detail = "";
      const rawOut = String((err && (err.stdout || err.stderr)) || "").trim();
      if (rawOut) {
        try {
          const parsedErr = JSON.parse(rawOut);
          const apiErr = parsedErr && parsedErr.error;
          const noteText =
            apiErr && Array.isArray(apiErr.notes)
              ? apiErr.notes
                  .map((n) => n && n.text)
                  .filter(Boolean)
                  .join(" ")
              : "";
          detail = [apiErr && apiErr.text, noteText].filter(Boolean).join(" — ");
        } catch {
          detail = rawOut;
        }
      }
      if (!detail) detail = err && err.message ? String(err.message) : "failed";
      const scrubbed = scrubText(detail, 300);
      errors[key] = scrubbed;
      // Fail fast on auth / authorization failures instead of retrying all queries.
      if (/\b(7403|10000|not authorized|authentication|login|api token)\b/i.test(scrubbed)) {
        break;
      }
    }
  }

  return {
    stream: "d1",
    dataSource: "d1-operational-snapshot",
    description:
      "Read-only, PII-stripped operational aggregates from Cloudflare D1 yallternative-state " +
      "(orders, inventory, holds, restock signups, claims, change requests, email queue, MoCRA " +
      "adverse-event triage counts, referrals, promos, Square sync, webhooks, and scheduled jobs).",
    schema: JSON.stringify({
      collectedAt: "ISO-8601 string",
      database: "string",
      mode: "remote | local",
      tables: "Record<queryName, Array<aggregateRow>>",
      errors: "Record<queryName, scrubbedErrorString>"
    }),
    data: {
      collectedAt,
      database: DEFAULT_D1_DB,
      mode: opts.d1Local ? "local" : "remote",
      piiPolicy:
        "Aggregate counts and non-PII operational metadata only; no emails, phones, hashes, codes, or session IDs.",
      queryCount: Object.keys(D1_QUERIES).length,
      succeededCount: Object.keys(results).length,
      failedCount: Object.keys(errors).length,
      tables: results,
      errors
    }
  };
}

async function fetchProbe(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "User-Agent": "YallternativeLiving-StitchSync/1.0" },
      signal: AbortSignal.timeout(15000)
    });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    return { ok: res.ok, status: res.status, latencyMs, body: text };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      error: scrubText(err && err.message ? err.message : "network error", 200)
    };
  }
}

function parseLogsFile(logsFile) {
  if (!logsFile || !fs.existsSync(logsFile)) return null;
  const raw = fs.readFileSync(logsFile, "utf8").trim();
  if (!raw) return { source: path.basename(logsFile), count: 0, entries: [] };

  const parseNdjson = (text) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return { raw: line };
        }
      });

  let records;
  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      records = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      records = parseNdjson(raw);
    }
  } else {
    records = parseNdjson(raw);
  }

  return {
    source: path.basename(logsFile),
    totalLines: records.length,
    includedCount: Math.min(records.length, 300),
    entries: records.slice(-300).map((entry) => sanitizeValue(entry))
  };
}

async function collectHealthStream(opts) {
  const origin = opts.siteOrigin;
  const [homeProbe, healthProbe, versionProbe] = await Promise.all([
    fetchProbe(`${origin}/`),
    fetchProbe(`${origin}/api/health`),
    fetchProbe(`${origin}/_version.txt`)
  ]);

  let healthBody = null;
  if (healthProbe.body) {
    try {
      healthBody = JSON.parse(healthProbe.body);
    } catch {
      healthBody = { parseError: true };
    }
  }

  const logSnapshot = parseLogsFile(opts.logsFile);

  return {
    stream: "health",
    dataSource: "storefront-health-observability",
    description:
      "Live storefront HTTP readiness probe, checkout Worker /api/health checks (D1, Durable " +
      "Objects, Turnstile botCheck), deployed commit version, and optional scrubbed Cloudflare " +
      "Workers / /api/client-report log entries.",
    schema: JSON.stringify({
      collectedAt: "ISO-8601 string",
      origin: "string",
      storefront: "{ ok, status, latencyMs, error? }",
      apiHealth: "{ ok, status, latencyMs, payload, error? }",
      deployedVersion: "{ ok, status, latencyMs, version }",
      logs: "{ source, totalLines, includedCount, entries } | null"
    }),
    data: {
      collectedAt: new Date().toISOString(),
      origin,
      storefront: {
        ok: homeProbe.ok,
        status: homeProbe.status,
        latencyMs: homeProbe.latencyMs,
        ...(homeProbe.error ? { error: homeProbe.error } : {})
      },
      apiHealth: {
        ok: healthProbe.ok,
        status: healthProbe.status,
        latencyMs: healthProbe.latencyMs,
        payload: healthBody,
        ...(healthProbe.error ? { error: healthProbe.error } : {})
      },
      deployedVersion: {
        ok: versionProbe.ok,
        status: versionProbe.status,
        latencyMs: versionProbe.latencyMs,
        version: versionProbe.ok && versionProbe.body ? versionProbe.body.trim().slice(0, 64) : null
      },
      logs: logSnapshot,
      note: logSnapshot
        ? "Included scrubbed local log export."
        : "Pass --logs-file <path> to attach exported Cloudflare Workers logs or /api/client-report telemetry."
    }
  };
}

async function collectUmamiStream(opts) {
  const websiteId = resolveUmamiWebsiteId();
  const collectedAt = new Date().toISOString();

  if (opts.umamiFile) {
    if (!fs.existsSync(opts.umamiFile)) {
      return {
        stream: "umami",
        dataSource: "umami-analytics",
        description: "Umami analytics export file (missing on disk when script ran).",
        data: { collectedAt, websiteId, error: `File not found: ${path.basename(opts.umamiFile)}` }
      };
    }
    const raw = fs.readFileSync(opts.umamiFile, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { format: "text", lines: raw.split(/\r?\n/).slice(0, 500) };
    }
    return {
      stream: "umami",
      dataSource: "umami-analytics",
      description:
        "Umami storefront analytics and server-side 'Order Paid' revenue metrics imported from a local export file.",
      data: {
        collectedAt,
        websiteId,
        source: path.basename(opts.umamiFile),
        export: sanitizeValue(parsed)
      }
    };
  }

  const apiKey = (process.env.UMAMI_API_KEY || "").trim();
  const apiBase = (process.env.UMAMI_API_BASE || DEFAULT_UMAMI_API_BASE).replace(/\/+$/, "");

  if (!apiKey || !websiteId) {
    return {
      stream: "umami",
      dataSource: "umami-analytics",
      description:
        "Umami analytics placeholder — set UMAMI_API_KEY (or pass --umami-file <path>) to populate live funnel and 'Order Paid' revenue metrics.",
      data: {
        collectedAt,
        websiteId: websiteId || null,
        configured: false,
        instructions:
          "Export UMAMI_API_KEY from Umami Cloud API Keys and re-run with --streams umami, or pass --umami-file <export.json>."
      }
    };
  }

  const endAt = Date.now();
  const startAt = endAt - opts.days * 24 * 60 * 60 * 1000;
  const qs = `startAt=${startAt}&endAt=${endAt}`;
  const headers = {
    Accept: "application/json",
    "x-umami-api-key": apiKey,
    "User-Agent": "YallternativeLiving-StitchSync/1.0"
  };

  const fetchUmami = async (suffix) => {
    const res = await fetch(`${apiBase}/websites/${encodeURIComponent(websiteId)}${suffix}`, {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${suffix}`);
    }
    return res.json();
  };

  const out = {
    collectedAt,
    websiteId,
    configured: true,
    windowDays: opts.days,
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(endAt).toISOString(),
    errors: {}
  };

  const endpoints = {
    stats: `/stats?${qs}`,
    topPages: `/metrics?${qs}&type=url&limit=25`,
    topEvents: `/metrics?${qs}&type=event&limit=25`,
    referrers: `/metrics?${qs}&type=referrer&limit=25`,
    devices: `/metrics?${qs}&type=device&limit=10`
  };

  for (const [key, suffix] of Object.entries(endpoints)) {
    try {
      out[key] = await fetchUmami(suffix);
    } catch (err) {
      out.errors[key] = scrubText(err && err.message ? err.message : "request failed", 200);
    }
  }

  return {
    stream: "umami",
    dataSource: "umami-analytics",
    description:
      `Umami storefront product analytics over the last ${opts.days} days (stats, top pages, ` +
      "funnel events including server-side 'Order Paid', referrers, and devices).",
    schema: JSON.stringify({
      collectedAt: "ISO-8601 string",
      websiteId: "UUID",
      windowDays: "number",
      stats: "object",
      topPages: "array",
      topEvents: "array",
      referrers: "array",
      devices: "array"
    }),
    data: out
  };
}

function runNodeScriptCapture(scriptRelPath, extraArgs = []) {
  try {
    const stdout = execFileSync("node", [path.join(ROOT, scriptRelPath), ...extraArgs], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, exitCode: 0, output: stdout.trim() };
  } catch (err) {
    return {
      ok: false,
      exitCode: typeof err.status === "number" ? err.status : 1,
      output: String(err.stdout || "").trim(),
      error: scrubText(err.stderr || err.message || "failed", 800)
    };
  }
}

async function collectQaStream(opts) {
  const perfRun = runNodeScriptCapture("scripts/perf-budget-check.js");
  const perfLines = perfRun.output ? perfRun.output.split(/\r?\n/).slice(-120) : [];

  const data = {
    collectedAt: new Date().toISOString(),
    perfBudget: {
      ok: perfRun.ok,
      exitCode: perfRun.exitCode,
      lines: perfLines,
      ...(perfRun.error ? { error: perfRun.error } : {})
    }
  };

  if (opts.runSmoke) {
    const smokeRun = runNodeScriptCapture("scripts/smoke-test.js");
    data.smokeTest = {
      ok: smokeRun.ok,
      exitCode: smokeRun.exitCode,
      lines: smokeRun.output ? smokeRun.output.split(/\r?\n/).slice(-60) : [],
      ...(smokeRun.error ? { error: smokeRun.error } : {})
    };
  }

  if (opts.runI18n) {
    const tmpReport = path.join(ROOT, "tmp", "stitch-i18n-coverage.json");
    fs.mkdirSync(path.dirname(tmpReport), { recursive: true });
    const i18nRun = runNodeScriptCapture("scripts/i18n-coverage-report.js", ["--json", tmpReport]);
    data.i18nCoverage = {
      ok: i18nRun.ok,
      exitCode: i18nRun.exitCode,
      report: readJsonSafe(tmpReport),
      ...(i18nRun.error ? { error: i18nRun.error } : {})
    };
  }

  if (opts.qaFile && fs.existsSync(opts.qaFile)) {
    data.attachedReport = {
      source: path.basename(opts.qaFile),
      content: sanitizeValue(readJsonSafe(opts.qaFile))
    };
  }

  const etsyReportPath = path.join(ROOT, "scripts", "etsy-sync-report.md");
  if (fs.existsSync(etsyReportPath)) {
    data.etsySyncReportExcerpt = fs
      .readFileSync(etsyReportPath, "utf8")
      .split(/\r?\n/)
      .slice(0, 120)
      .join("\n");
  }

  return {
    stream: "qa",
    dataSource: "qa-perf-and-audits",
    description:
      "Storefront performance/bundle budget check (scripts/perf-budget-check.js), optional smoke " +
      "test (--run-smoke), i18n coverage report (--run-i18n), and local QA/audit excerpts.",
    schema: JSON.stringify({
      collectedAt: "ISO-8601 string",
      perfBudget: "{ ok, exitCode, lines, error? }",
      smokeTest: "optional { ok, exitCode, lines }",
      i18nCoverage: "optional { ok, exitCode, report }",
      attachedReport: "optional { source, content }"
    }),
    data
  };
}

async function collectCatalogStream() {
  const productsFile = readJsonSafe(path.join(ROOT, "assets", "data", "products.json")) || {};
  const config = readJsonSafe(path.join(ROOT, "assets", "data", "catalog-config.json")) || {};
  const reviewsFile = readJsonSafe(path.join(ROOT, "assets", "data", "site-reviews.json")) || {};
  const quiz = readJsonSafe(path.join(ROOT, "assets", "data", "quiz.json")) || {};
  const events = readJsonSafe(path.join(ROOT, "assets", "data", "events.json")) || {};
  const searchEnrichment =
    readJsonSafe(path.join(ROOT, "assets", "data", "search-enrichment.json")) || {};

  const products = Array.isArray(productsFile.products) ? productsFile.products : [];
  const bundles = Array.isArray(productsFile.bundles) ? productsFile.bundles : [];
  const reviews = Array.isArray(reviewsFile.reviews) ? reviewsFile.reviews : [];

  const compactProducts = products.map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    price: p.price,
    originalPrice: p.originalPrice ?? null,
    featured: Boolean(p.featured),
    bestseller: Boolean(p.bestseller),
    stock: p.stock ?? null,
    rating: p.rating || null,
    scent: p.scent || null,
    allergens: Array.isArray(p.allergens) ? p.allergens : [],
    variantCount: p.variants && Array.isArray(p.variants.options) ? p.variants.options.length : 0,
    soldOut: Boolean(p.soldOut)
  }));

  const searchKeys = Object.keys(searchEnrichment);
  const searchSummary = searchKeys.map((productId) => {
    const entry = searchEnrichment[productId] || {};
    return {
      productId,
      keywordCount: Array.isArray(entry.keywords) ? entry.keywords.length : 0,
      synonymGroupCount: Array.isArray(entry.querySynonyms) ? entry.querySynonyms.length : 0
    };
  });

  const ratingHistogram = {};
  for (const r of reviews) {
    const key = String(r.rating ?? "unknown");
    ratingHistogram[key] = (ratingHistogram[key] || 0) + 1;
  }

  return {
    stream: "catalog",
    dataSource: "catalog-reviews-cms-snapshot",
    description:
      "Structured snapshot of Y'allternative Living's product catalog, bundles, pricing/config, " +
      "public customer reviews, apothecary quiz configuration, market/workshop events, and search " +
      "enrichment coverage from assets/data/.",
    schema: JSON.stringify({
      collectedAt: "ISO-8601 string",
      counts:
        "{ products, bundles, reviews, upcomingEvents, workshops, pastEvents, searchEnrichedProducts }",
      products: "Array<compactProduct>",
      bundles: "Array<bundleSummary>",
      catalogConfig: "object (volume pricing, sales, categories, concerns, settings)",
      reviews: "{ ratingHistogram, items: Array<publicReview> }",
      quiz: "{ title, questionCount, questions }",
      events: "{ upcoming, workshops, pastCount }",
      searchEnrichmentSummary: "Array<{ productId, keywordCount, synonymGroupCount }>"
    }),
    data: {
      collectedAt: new Date().toISOString(),
      counts: {
        products: compactProducts.length,
        bundles: bundles.length,
        reviews: reviews.length,
        upcomingEvents: Array.isArray(events.upcoming) ? events.upcoming.length : 0,
        workshops: Array.isArray(events.workshops) ? events.workshops.length : 0,
        pastEvents: Array.isArray(events.past) ? events.past.length : 0,
        searchEnrichedProducts: searchKeys.length
      },
      products: compactProducts,
      bundles: bundles.map((b) => ({
        id: b.id,
        name: b.name,
        price: b.price,
        productIds: Array.isArray(b.productIds) ? b.productIds : [],
        featured: Boolean(b.featured)
      })),
      catalogConfig: sanitizeValue({
        volumePricing: config.volumePricing || null,
        sale: config.sale || null,
        categories: config.categories || [],
        concerns: config.concerns || [],
        shopSettings: config.shopSettings || null
      }),
      reviews: {
        ratingHistogram,
        items: reviews.map((r) => ({
          id: r.id,
          productId: r.productId,
          rating: r.rating,
          date: r.date,
          featured: Boolean(r.featured),
          verifiedBuyer: Boolean(r.verifiedBuyer),
          hasOwnerReply: Boolean(r.ownerReply),
          text: scrubText(r.text, 500)
        }))
      },
      quiz: {
        title: quiz.title || null,
        questionCount: Array.isArray(quiz.questions) ? quiz.questions.length : 0,
        questions: Array.isArray(quiz.questions)
          ? quiz.questions.map((q) => ({
              id: q.id,
              title: q.title,
              optionCount: Array.isArray(q.options) ? q.options.length : 0,
              options: Array.isArray(q.options)
                ? q.options.map((o) => ({
                    value: o.value,
                    label: o.label,
                    shopConcern: o.shopConcern || null,
                    recommendedProductIds: o.recommendedProductIds || []
                  }))
                : []
            }))
          : []
      },
      events: {
        upcoming: Array.isArray(events.upcoming) ? events.upcoming : [],
        workshops: Array.isArray(events.workshops) ? events.workshops : [],
        pastCount: Array.isArray(events.past) ? events.past.length : 0
      },
      searchEnrichmentSummary: searchSummary
    }
  };
}

/* ------------------------------------------------------ Stitch delivery */

function sendContext(item, opts, workspace, state) {
  const expireTime = expireTimeFromDays(opts.expireDays);
  const body = {
    dataSource: item.dataSource,
    description: item.description,
    data: item.data,
    annotations: {
      repo: REPO_ANNOTATION,
      stream: item.stream,
      generator: "scripts/stitch-sync.js",
      environment: opts.d1Local ? "local" : "prod"
    }
  };
  if (item.schema) body.schema = item.schema;
  if (expireTime) body.expireTime = expireTime;

  const validationErrors = validateContextBody(body);
  if (validationErrors.length) {
    throw new Error(
      `Payload validation failed for "${item.stream}": ${validationErrors.join("; ")}`
    );
  }

  if (opts.outDir) {
    fs.mkdirSync(opts.outDir, { recursive: true });
    const outPath = path.join(opts.outDir, `${item.stream}.json`);
    fs.writeFileSync(outPath, JSON.stringify(body, null, 2) + "\n", "utf8");
  }

  const existingId =
    opts.mode === "upsert" && state.contexts[item.stream] ? state.contexts[item.stream].id : "";
  const isEdit = Boolean(existingId);

  const envelope = isEdit
    ? {
        resource: "context",
        id: existingId,
        workspace,
        body,
        ...(opts.dryRun ? { dryRun: true } : {})
      }
    : { resource: "context", workspace, body, ...(opts.dryRun ? { dryRun: true } : {}) };

  const args = isEdit
    ? ["edit", "context", existingId, "--json", JSON.stringify(envelope)]
    : ["create", "context", "--json", JSON.stringify(envelope)];

  if (opts.dryRun) args.push("--dry-run");

  const payloadBytes = Buffer.byteLength(JSON.stringify(body.data), "utf8");
  const raw = runStitch(args);
  const parsed = parseJsonResponse(raw);
  const returnedId = extractContextId(parsed) || existingId;

  if (!opts.dryRun && returnedId) {
    state.workspace = workspace;
    state.contexts[item.stream] = {
      id: returnedId,
      dataSource: item.dataSource,
      lastSyncedAt: new Date().toISOString()
    };
  }

  return {
    stream: item.stream,
    action: isEdit ? "edit" : "create",
    dryRun: opts.dryRun,
    bytes: payloadBytes,
    contextId: returnedId || null,
    response: parsed
  };
}

function uploadDocs(opts, workspace) {
  const results = [];
  for (const relPath of DOC_PATHS) {
    const absPath = path.join(ROOT, relPath);
    if (!fs.existsSync(absPath)) {
      results.push({ file: relPath, skipped: true, reason: "missing" });
      continue;
    }
    const displayName = `Y'allternative ${path.basename(relPath)}`;
    const args = [
      "upload",
      "file",
      absPath,
      "-w",
      workspace,
      "--name",
      displayName,
      "--description",
      `Repository reference document (${relPath}) for Y'allternative Living.`,
      "--json"
    ];
    if (opts.dryRun) args.push("--dry-run");

    const raw = runStitch(args);
    results.push({
      file: relPath,
      action: "upload",
      dryRun: opts.dryRun,
      response: parseJsonResponse(raw)
    });
  }
  return results;
}

/* ------------------------------------------------------------------ Main */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const workspace = resolveWorkspace(opts);
  const state = loadState(opts.stateFile);

  // In upsert mode, populate missing stream IDs from the remote workspace so
  // stateless runs (e.g. GitHub Actions) edit rolling snapshots in place
  // instead of creating duplicates.
  if (opts.mode === "upsert") {
    const needsDiscovery = opts.streams.some(
      (s) => s !== "docs" && (!state.contexts[s] || !state.contexts[s].id)
    );
    if (needsDiscovery) {
      const remote = discoverRemoteContexts(workspace);
      for (const [stream, info] of Object.entries(remote)) {
        if (!state.contexts[stream] || !state.contexts[stream].id) {
          state.contexts[stream] = {
            id: info.id,
            dataSource: info.dataSource,
            lastSyncedAt: info.createTime || null
          };
        }
      }
    }
  }
  const summary = {
    workspace,
    mode: opts.mode,
    dryRun: opts.dryRun,
    streams: opts.streams,
    results: [],
    errors: []
  };

  for (const stream of opts.streams) {
    try {
      if (stream === "docs") {
        const docResults = uploadDocs(opts, workspace);
        summary.results.push({ stream: "docs", uploads: docResults });
        continue;
      }

      let item;
      if (stream === "d1") item = await collectD1Stream(opts);
      else if (stream === "health") item = await collectHealthStream(opts);
      else if (stream === "umami") item = await collectUmamiStream(opts);
      else if (stream === "qa") item = await collectQaStream(opts);
      else if (stream === "catalog") item = await collectCatalogStream();

      if (stream === "d1" && item.data && item.data.succeededCount === 0 && !opts.dryRun) {
        summary.results.push({
          stream: "d1",
          skipped: true,
          reason: "All D1 queries failed (check Wrangler auth / D1 read permissions)",
          errors: item.data.errors
        });
        summary.errors.push({
          stream: "d1",
          error: "All D1 queries failed; skipped sending empty context."
        });
        continue;
      }

      if (stream === "umami" && item.data && item.data.configured === false && !opts.dryRun) {
        summary.results.push({
          stream: "umami",
          skipped: true,
          reason: "UMAMI_API_KEY not set and no --umami-file provided"
        });
        continue;
      }

      const sent = sendContext(item, opts, workspace, state);
      summary.results.push(sent);
    } catch (err) {
      summary.errors.push({
        stream,
        error: scrubText(err && err.message ? err.message : String(err), 400)
      });
    }
  }

  if (!opts.dryRun) {
    saveState(opts.stateFile, state);
  }

  console.log(JSON.stringify(summary, null, 2));
  if (summary.errors.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("stitch-sync error:", err && err.message ? err.message : err);
  process.exit(1);
});

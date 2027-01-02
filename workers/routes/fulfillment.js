/**
 * @fileoverview The owner's fulfilment dashboard (admin/fulfillment.html):
 * list the orders still marked `processing` in D1, and push a shipped status
 * plus tracking link onto the Stripe PaymentIntent, exactly as typing it into
 * the Stripe Dashboard would. The hourly ship-notice sweep then emails the
 * customer and merges the status into D1 (routes/ship-notice.js).
 *
 * AUTH: the owner's own GitHub sign-in -- the same one Sveltia CMS already
 * uses at /admin/. The dashboard reads the token Sveltia stored
 * (localStorage `sveltia-cms.user`, field `token`) and sends it as
 * `Authorization: Bearer <gho_...>`; this Worker asks GitHub who that token
 * belongs to and whether it may push to the shop's repository.
 *
 * There is NO shared password. There used to be (`ADMIN_PASSWORD`), and a
 * shared secret on a public endpoint is guessable no matter how carefully it
 * is compared -- so it is gone rather than kept as a fallback, because a
 * fallback would have been the weakest link and the only one worth attacking.
 *
 * WHAT GITHUB IS ASKED, AND WHY EACH QUESTION
 *
 * 1. What can this TOKEN do? `permissions.push` on a repository describes the
 *    ACCOUNT's role, not the token: a "Sign in with GitHub" token some other
 *    site holds for the owner, minted with no scopes at all, reports the same
 *    push:true. So for a classic token -- `gho_` from an OAuth app, `ghp_`
 *    typed by hand -- its own scopes must include `public_repo` (what the CMS
 *    asks for) or `repo`. A fine-grained token (`github_pat_`, which is how
 *    the owner signs in to the CMS) reports no scopes at all, so it is asked
 *    directly whether it may write this repository -- see
 *    probeContentsWrite(). Any other token shape is refused. A token that
 *    passes can already push to the shop's repository, so this dashboard
 *    grants it nothing it could not take anyway.
 * 2. Which APP issued it? Optional: with GITHUB_CLIENT_ID and
 *    GITHUB_CLIENT_SECRET set (the CMS OAuth app's own, the pair
 *    cms-auth/sveltia-auth.js holds) the token is checked through
 *    `POST /applications/{client_id}/token`, which only answers for tokens
 *    that app issued. Every other token -- another app's, or a personal
 *    access token pasted into the CMS -- is then refused, so leave the pair
 *    unset while anyone signs in to the CMS with a token. Set the id without
 *    the secret and every request is refused (503): half a configuration
 *    fails closed.
 * 3. May the account push? `GET /repos/{owner}/{repo}` and `permissions.push`.
 *    The repository is PUBLIC, so any signed-in stranger's token also gets a
 *    200 from that call -- with push:false. The push bit, not the status code,
 *    separates the shop's owner from the rest of GitHub.
 *
 * 4. May the TOKEN write? probeContentsWrite(), for every token shape. The
 *    account's push bit and a classic token's scopes still leave one gap: an
 *    OAuth app the organisation has not approved holds a `public_repo` token
 *    that reports push:true on this public repository yet cannot push. Only
 *    asking for a write tells the two apart -- on an assumption about the
 *    order of GitHub's checks that has NOT been verified with live tokens;
 *    the note on probeContentsWrite() says what it is and how to check it.
 *
 * COST CONTROL, NOT A LOCK. A token that does not look like a GitHub token is
 * refused before anything else runs, and a verdict GitHub already gave is
 * served from a short per-isolate cache; neither touches the limiter. Only a
 * request that would actually go to GitHub is counted, in ONE GLOBAL bucket
 * that fails OPEN. Counting everything let anyone lock the owner out with 30
 * header-less requests a minute; counting only the GitHub round trips still
 * let anyone hold the bucket with 30 well-formed fake tokens a minute, and the
 * owner's own 60-second cache entry could not outlast that (red team,
 * 2026-10-08). So a token GitHub has said yes to is also remembered in D1 --
 * by its digest, never the token -- for KNOWN_TOKEN_MS, and when the global
 * bucket is full a remembered token is counted in a bucket of its own
 * instead. Nobody can mint a token whose digest is remembered without already
 * holding one the owner signed in with, so the flood cannot reach it. GitHub
 * is still asked every time the short cache runs out, and a token it refuses
 * is forgotten on the spot. What is left: a token never verified before (a
 * brand-new sign-in) waits out a flood -- the Stripe Dashboard stays
 * available meanwhile.
 *
 * The remembered digests are checked IN MEMORY: each isolate loads them with
 * one query at most once a minute, so a flood of refused fake tokens costs
 * one D1 read a minute rather than one per token; a yes or a refusal this
 * isolate hears updates its set at once. The hourly cron deletes rows older
 * than KNOWN_TOKEN_MS (sweepKnownTokens), so job_state does not keep every
 * token ever used.
 */

import { bearerToken, cleanText, ClientError, escapeHtml, json, readJson } from "./http.js";
import { sha256Hex } from "../state/crypto.js";
import { checkRateLimit } from "../state/rate-limit.js";
import { stripePost } from "./stripe.js";
import {
  emailsForHashes,
  findOrderByPaymentIntent,
  findOrderBySessionId,
  mergeShipment,
  mergeShipmentBySession,
  SESSION_FALLBACK_ID_RE,
  shortOrderRef
} from "../state/orders.js";
import {
  emailSessionFulfillmentNotice,
  emailShipNotice,
  PICKUP_READY_STATUS,
  SHIPPED_STATUSES
} from "./ship-notice.js";
import { safeUrl } from "../state/stripe-orders.js";
import { ensureSchema } from "../state/migrations.js";
import { loadProductIndex } from "../state/site-data.js";
import { inventoryRows, syncFromCatalog, UNTRACKED_SEED } from "../state/inventory.js";
import { pendingRestockCounts } from "../state/restock-signups.js";
import {
  findActiveChangeRequest,
  listOpenChangeRequestsBySessions,
  MAX_CHANGE_RESOLUTION_NOTE_LENGTH,
  RESOLVABLE_CHANGE_REQUEST_STATUSES,
  resolveChangeRequest
} from "../state/change-requests.js";
import {
  CLOSED_CLAIM_STATUSES,
  findClaimById,
  listClaimsBySessions,
  MAX_RESOLUTION_NOTE_LENGTH,
  UPDATABLE_CLAIM_STATUSES,
  updateClaimStatus
} from "../state/claims.js";
import { normalizeEmail, suppressionReason } from "../state/retention.js";
import {
  cancelScheduledGiftCardDeliveries,
  recordGiftCardDelivery
} from "../state/gift-card-deliveries.js";
import { giftCardLedger, LedgerError } from "../state/gift-card-ledger.js";
import { orderEmailSent, recordOrderEmail } from "../state/order-emails.js";
import { isOptionCounted, resolveUnit, splitUnitId, unitsOf } from "../state/stock-units.js";
import { tellRegister } from "./inventory.js";
import { deriveGiftCardCode, fromAddress, sendEmail } from "./gift-cards.js";
import {
  CANONICAL_ORDERS_EMAIL,
  emailP,
  renderCodeWell,
  renderEmail,
  renderEmailButton,
  renderEmailNoteCard,
  renderEmailSignoff,
  renderKeyValueTable
} from "./email-shell.js";
import { retentionConfig } from "./retention-emails.js";

/**
 * GitHub verifications per minute across all admin fulfilment routes together, all
 * callers in one bucket. Only a request that reaches GitHub is counted (see
 * gate()), so the owner's cached session never spends it. The key is a
 * constant on purpose: on the workers.dev hostname a caller picks its own
 * X-Forwarded-For, so a per-IP bucket would be per-attacker-string
 * (routes/http.js clientIp()).
 */
export const ADMIN_AUTH_RATE_LIMIT = { limit: 30, period: 60 };
const ADMIN_AUTH_RATE_KEY = "admin-auth";

/**
 * The bucket a token GitHub already said yes to falls back on when the global
 * one is full (file header, COST CONTROL). Keyed by the token's digest, so
 * each remembered token has its own and a flood of new ones shares none.
 */
export const KNOWN_TOKEN_RATE_LIMIT = { limit: 30, period: 60 };
const KNOWN_TOKEN_RATE_KEY = "admin-auth-known:";

/**
 * How long a yes from GitHub is remembered in D1 (job_state, key
 * `admin-known:<sha256 of the token>`). Long on purpose: the row grants no
 * access, it only says which bucket the token is counted in, and every use
 * renews it.
 */
export const KNOWN_TOKEN_MS = 90 * 24 * 60 * 60 * 1000;
const KNOWN_TOKEN_JOB = "admin-known:";

/** The repository whose push access grants the dashboard. Overridable per env. */
const DEFAULT_GITHUB_REPO = "yallternative-living/yallternative-living";

/**
 * Token shapes accepted (docs: "about authentication to GitHub"): `gho_` is
 * what the CMS OAuth flow mints, `ghp_` a classic personal access token, and
 * `github_pat_` a fine-grained one -- what the CMS's token sign-in is given.
 * GitHub App tokens (`ghu_`, `ghs_`) are refused: they report no scopes and
 * nobody signs in to the CMS with one. Anything else never reaches
 * api.github.com.
 */
const GITHUB_TOKEN_RE = /^(?:gho|ghp|github_pat)_[A-Za-z0-9_]{20,255}$/;
const FINE_GRAINED_PREFIX = "github_pat_";

/**
 * The write probeContentsWrite() attempts: a branch pointing at the all-zero
 * object id, which no object can have, so GitHub can never create it.
 */
const PROBE_REF = "refs/heads/fulfillment-dashboard-access-check";
const ZERO_SHA = "0".repeat(40);

/** Classic scopes that include pushing to a public repository. */
const PUSH_SCOPES = ["repo", "public_repo"];

/**
 * How long a verdict is trusted without asking GitHub again. A yes is kept
 * one minute, so a revoked token or a removed collaborator stops working
 * quickly; a no is kept five, so a flood of the same bad token stays free.
 */
const TOKEN_OK_CACHE_MS = 60 * 1000;
const TOKEN_REFUSED_CACHE_MS = 5 * 60 * 1000;

/** Entries past this are dropped oldest-first, so a flood cannot grow the map. */
const TOKEN_CACHE_MAX = 256;

/**
 * token digest -> { ok, status, login, expires }. Per-isolate and therefore
 * best-effort: a cold isolate just asks GitHub again. It exists so one
 * dashboard session (a list plus a dozen "Mark Shipped" clicks) costs a
 * couple of API calls, and so a flood of the same bad token costs none.
 */
const tokenCache = new Map();

/**
 * What the dashboard may write as `fulfillment_status`: the words the
 * ship-notice sweep and order-status.html understand, nothing else. Undoing
 * a shipment is done in the Stripe Dashboard, where the metadata lives.
 */
export const FULFILLMENT_STATUSES = [...SHIPPED_STATUSES, PICKUP_READY_STATUS];

/** Stripe PaymentIntent ids: `pi_` + alphanumerics. Anything else is not a path segment. */
const PAYMENT_INTENT_RE = /^pi_[A-Za-z0-9]{1,255}$/;

/** Checkout Session (`cs_...`), Express PaymentIntent (`pi_...`), or Invoice (`in_...`) ids stored in `orders.session_id`. */
const ORDER_SESSION_ID_RE = /^(?:cs|pi|in)_[A-Za-z0-9_]{1,255}$/;

/** Cap one admin orders list page across any scope. */
export const MAX_FULFILLMENT_ORDERS = 200;

/** Allowed `?scope=` filters for GET /api/fulfillment/orders and /api/unfulfilled-orders. */
export const ORDER_SCOPES = ["unfulfilled", "all", "shipped", "refunded", "disputed"];

/** Maximum owner-set on-hand count allowed via POST /api/fulfillment/inventory. */
export const MAX_ADMIN_INVENTORY_ON_HAND = 10000;

/** Matches the `tracking_url` column budget in state/orders.js and safeUrl(). */
const TRACKING_URL_MAX = 500;

const GITHUB_API = "https://api.github.com";

function repoOf(env) {
  return (
    (env && typeof env.GITHUB_REPO === "string" && env.GITHUB_REPO.trim()) || DEFAULT_GITHUB_REPO
  );
}

function githubHeaders(authorization) {
  return {
    Authorization: authorization,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    // api.github.com rejects a request with no User-Agent outright.
    "User-Agent": "yallternative-fulfillment"
  };
}

/** `X-OAuth-Scopes: public_repo, read:user` -> ["public_repo", "read:user"]. */
function parseScopes(header) {
  return String(header || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Who the token belongs to and what it may do, without trusting which app
 * issued it: `GET /user` answers with the login, and its `X-OAuth-Scopes`
 * header lists the token's scopes.
 *
 * @returns {Promise<{status: number, login: string, scopes: string[]}>}
 *   status 200 when GitHub accepted the token, 401 when it did not, 503 when
 *   GitHub could not be asked.
 */
async function identifyToken(token) {
  const res = await fetch(`${GITHUB_API}/user`, { headers: githubHeaders(`Bearer ${token}`) });
  if (res.status === 401) return { status: 401, login: "", scopes: [] };
  if (!res.ok) {
    // 403 here is OUR problem (rate limit, bad User-Agent), not the caller's.
    console.error(`fulfillment: GitHub refused the identity check (${res.status})`);
    return { status: 503, login: "", scopes: [] };
  }
  /* GitHub answers a CLASSIC token (gho_, ghp_) with an X-OAuth-Scopes
     header on every response -- present and empty when the token has no
     scopes. Absent, the 200 came from something other than GitHub's normal
     answer (a proxy, a cache, an outage page), and reading it as "no
     scopes" refused the owner for five minutes and forgot her remembered
     token (red team, 2026-10-09): 503, never cached. A fine-grained token
     (github_pat_) has no scopes and never gets the header, so it is not
     asked for one -- probeContentsWrite() decides for it. */
  const scopesHeader = res.headers.get("X-OAuth-Scopes");
  if (scopesHeader === null && !token.startsWith(FINE_GRAINED_PREFIX)) {
    console.error("fulfillment: GitHub's identity check answered without X-OAuth-Scopes");
    return { status: 503, login: "", scopes: [] };
  }
  const body = await res.json().catch(() => null);
  return {
    status: 200,
    login: (body && typeof body.login === "string" && body.login) || "",
    scopes: parseScopes(scopesHeader)
  };
}

/**
 * The same answer, but only for a token the CMS's own OAuth app issued:
 * `POST /applications/{client_id}/token`, authenticated as the app. GitHub
 * answers 404 for a token any other app issued (or one that is not valid).
 */
async function identifyAppToken(token, clientId, clientSecret) {
  const res = await fetch(`${GITHUB_API}/applications/${encodeURIComponent(clientId)}/token`, {
    method: "POST",
    headers: {
      ...githubHeaders(`Basic ${btoa(`${clientId}:${clientSecret}`)}`),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ access_token: token })
  });
  if (res.status === 404 || res.status === 422) return { status: 401, login: "", scopes: [] };
  if (!res.ok) {
    // 401 here means OUR client id / secret are wrong -- a configuration
    // problem, never a verdict on the caller's token.
    console.error(`fulfillment: GitHub refused the OAuth app token check (${res.status})`);
    return { status: 503, login: "", scopes: [] };
  }
  const body = await res.json().catch(() => null);
  /* GitHub's answer always carries the token's `scopes` list (empty when it
     has none). A 200 that is not JSON, or has no such list, is GitHub -- or
     something between -- failing to answer, not a token without scopes: as
     a 403 it was cached as a five-minute refusal and the owner's remembered
     token was forgotten (red team, 2026-10-09). 503, never cached. */
  if (!body || !Array.isArray(body.scopes)) {
    console.error("fulfillment: GitHub's OAuth app token check answered without a scopes list");
    return { status: 503, login: "", scopes: [] };
  }
  const user = body.user;
  return {
    status: 200,
    login: (user && typeof user.login === "string" && user.login) || "",
    scopes: body.scopes.map(String)
  };
}

/**
 * Ask GitHub whether this token may push to the shop's repository: checks 1-3
 * in the file header, in that order, stopping at the first no.
 *
 * @returns {Promise<{ok: boolean, status: number, login: string}>}
 *   `ok` true only when every check passed. `status` is what the caller
 *   should answer: 401 for a token GitHub (or the CMS app) will not accept,
 *   403 for a real token without the scope or the push access, 503 when
 *   GitHub could not be reached or this Worker is misconfigured.
 */
async function verifyGitHubPush(token, env) {
  const clientId = env && typeof env.GITHUB_CLIENT_ID === "string" && env.GITHUB_CLIENT_ID.trim();
  let identity;
  if (clientId) {
    const clientSecret = env.GITHUB_CLIENT_SECRET;
    if (typeof clientSecret !== "string" || !clientSecret) {
      console.error("fulfillment: GITHUB_CLIENT_ID is set without GITHUB_CLIENT_SECRET");
      return { ok: false, status: 503, login: "" };
    }
    identity = await identifyAppToken(token, clientId, clientSecret);
  } else {
    identity = await identifyToken(token);
  }
  if (identity.status !== 200) return { ok: false, status: identity.status, login: "" };
  const login = identity.login;
  // A fine-grained token has no scopes to read; probeContentsWrite() below
  // stands in for this check once the account is known to have push.
  const fineGrained = token.startsWith(FINE_GRAINED_PREFIX);
  if (!fineGrained && !identity.scopes.some((s) => PUSH_SCOPES.includes(s))) {
    return { ok: false, status: 403, login };
  }

  const res = await fetch(`${GITHUB_API}/repos/${repoOf(env)}`, {
    headers: githubHeaders(`Bearer ${token}`)
  });
  if (res.status === 401) return { ok: false, status: 401, login: "" };
  if (!res.ok) {
    // 403 here is OUR problem (rate limit, bad User-Agent), not the caller's
    // permissions -- a stranger's token gets 200 with push:false instead.
    console.error(`fulfillment: GitHub refused the permission check (${res.status})`);
    return { ok: false, status: res.status === 404 ? 401 : 503, login: "" };
  }
  const body = await res.json().catch(() => null);
  // A 200 that is not JSON is GitHub (or something between) failing to
  // answer, not a verdict on this token: never cached as a refusal.
  if (!body || typeof body !== "object") {
    console.error("fulfillment: GitHub's permission check answered without JSON");
    return { ok: false, status: 503, login: "" };
  }
  const perms = body.permissions;
  // Defensive: absent `permissions` is treated as no permission, never as yes.
  if (!perms || perms.push !== true) return { ok: false, status: 403, login };
  // Check 4 in the file header, for every token: what the token itself may
  // write, which neither the account's push bit nor a classic scope settles.
  const status = await probeContentsWrite(token, env);
  if (status !== 200) return { ok: false, status, login: status === 403 ? login : "" };
  return { ok: true, status: 200, login };
}

/**
 * May this token write the repository's contents? GitHub has no endpoint
 * that says, and `permissions` on the repository describes the account, so
 * it is asked with a write that cannot succeed: create PROBE_REF pointing at
 * ZERO_SHA. Nothing is created either way. Only a 422 counts as yes: every
 * other answer is a no (403/404) or a failure to ask (503).
 *
 * THE ASSUMPTION THIS RESTS ON -- UNVERIFIED. Reading a 422 as "may write"
 * assumes GitHub refuses a token WITHOUT write access (403 "Resource not
 * accessible by personal access token" / "...by integration", or 404)
 * BEFORE it validates the request body, so that only a token WITH write
 * access gets as far as rejecting the all-zero SHA (422 "Object does not
 * exist"). That is how GitHub's permission checks generally behave, but it
 * has NOT been confirmed with live tokens for this endpoint: confirming it
 * takes real tokens and real (doomed) write attempts, which no test here
 * makes. If GitHub ever validated the SHA first, a read-only token would get
 * the 422 too and pass, leaving the account's push bit (check 3) as the only
 * gate. To check by hand, with throwaway tokens against a scratch
 * repository, create a ref at the all-zero SHA using (a) a fine-grained
 * token with Contents read-only, (b) one with Contents read and write, and
 * (c) a classic public_repo token from an OAuth app the organisation has not
 * approved; (a) and (c) must answer 403 or 404 and only (b) 422. Re-check
 * whenever the X-GitHub-Api-Version below is bumped.
 *
 * @returns {Promise<number>} 200 when the token may write, 401 when GitHub
 *   refuses the token, 403 when it may not write, 503 when GitHub could not
 *   answer (a rate limit included -- that is about us, not the token).
 */
async function probeContentsWrite(token, env) {
  const res = await fetch(`${GITHUB_API}/repos/${repoOf(env)}/git/refs`, {
    method: "POST",
    headers: { ...githubHeaders(`Bearer ${token}`), "Content-Type": "application/json" },
    body: JSON.stringify({ ref: PROBE_REF, sha: ZERO_SHA })
  });
  if (res.status === 422) return 200;
  if (res.status === 401) return 401;
  if (res.status === 403 || res.status === 404) {
    // A rate limit is about us, not the token, and must not be cached as a
    // five-minute refusal. The primary limit says so with a zero remaining
    // count; the SECONDARY one keeps a non-zero count and sends Retry-After
    // and a "secondary rate limit" message instead.
    const body = await res.json().catch(() => null);
    const message = body && typeof body.message === "string" ? body.message : "";
    const rateLimited =
      res.headers.get("X-RateLimit-Remaining") === "0" ||
      res.headers.get("Retry-After") !== null ||
      /rate limit/i.test(message);
    if (!rateLimited) return 403;
  }
  console.error(`fulfillment: GitHub did not answer the write check (${res.status})`);
  return 503;
}

function cacheVerdict(key, result, now) {
  const ttl = result.ok ? TOKEN_OK_CACHE_MS : TOKEN_REFUSED_CACHE_MS;
  tokenCache.set(key, {
    ok: result.ok,
    status: result.status,
    login: result.login,
    expires: now + ttl
  });
  if (tokenCache.size > TOKEN_CACHE_MAX) {
    for (const [k, v] of tokenCache) if (v.expires <= now) tokenCache.delete(k);
    // Still over after the expired ones went: drop the oldest (Map keeps
    // insertion order), so a flood of distinct tokens cannot grow it.
    while (tokenCache.size > TOKEN_CACHE_MAX) tokenCache.delete(tokenCache.keys().next().value);
  }
}

/**
 * The bearer token: shape check and cache first -- both free, neither
 * counted -- then the global bucket, then GitHub, then cached.
 * @returns {Promise<{ok: boolean, status: number, login: string}>} status 429
 *   when the bucket is full; otherwise as verifyGitHubPush().
 */
export async function verifyAdminAuth(request, env, now = Date.now()) {
  const token = bearerToken(request);
  if (!token || !GITHUB_TOKEN_RE.test(token)) return { ok: false, status: 401, login: "" };

  const key = await sha256Hex(token);
  const hit = tokenCache.get(key);
  if (hit && hit.expires > now) return { ok: hit.ok, status: hit.status, login: hit.login };

  let limit = await checkRateLimit(env, ADMIN_AUTH_RATE_KEY, {
    ...ADMIN_AUTH_RATE_LIMIT,
    // Fails OPEN: the credential is a GitHub token, not a guessable secret,
    // so this bucket is cost control and must not lock the owner out.
    failOpen: true
  });
  if (!limit.success) {
    // The global bucket may be full of fake tokens. One GitHub already said
    // yes to is counted on its own instead (file header, COST CONTROL); D1
    // is only read here, while the bucket is full.
    if (!(await isKnownToken(env, key, now))) return { ok: false, status: 429, login: "" };
    limit = await checkRateLimit(env, KNOWN_TOKEN_RATE_KEY + key, {
      ...KNOWN_TOKEN_RATE_LIMIT,
      failOpen: true
    });
    if (!limit.success) return { ok: false, status: 429, login: "" };
  }

  const result = await verifyGitHubPush(token, env);
  // A 503 is about GitHub or this Worker, not about this token: never cached.
  if (result.status !== 503) cacheVerdict(key, result, now);
  if (result.ok) await rememberToken(env, key, now);
  else if (result.status === 401 || result.status === 403) await forgetToken(env, key);
  return result;
}

/**
 * The remembered digests, per isolate: digest -> when GitHub last said yes.
 * Read from D1 by ONE query at most once per KNOWN_TOKEN_RELOAD_MS. During
 * a flood the global bucket is full, so every refused fake token asks
 * isKnownToken() -- and that used to be one D1 SELECT per fake token (red
 * team, 2026-10-09). Now a flood costs this isolate one SELECT a minute,
 * whatever its size. The price: a yes another isolate remembered reaches
 * this one at the next reload, up to a minute later. A yes THIS isolate
 * hears goes in at once (rememberToken), and a refusal comes out at once
 * (forgetToken).
 */
const KNOWN_TOKEN_RELOAD_MS = 60 * 1000;
let knownTokens = null;
let knownTokensLoadedAt = 0;

/** job_state keys run `admin-known:<hex>`; this bounds the range above them. */
const KNOWN_TOKEN_JOB_END = KNOWN_TOKEN_JOB.slice(0, -1) + ";";

/**
 * Test seam: forgets this isolate's verdict cache (`"verdicts"`), its
 * remembered-token set (`"known"`), or both (no argument) -- standing in for
 * a cold isolate, or for the minute until the set's next reload.
 */
export function resetAuthMemo(which) {
  if (!which || which === "verdicts") tokenCache.clear();
  if (!which || which === "known") {
    knownTokens = null;
    knownTokensLoadedAt = 0;
  }
}

/**
 * The remembered set, reloaded when it is older than KNOWN_TOKEN_RELOAD_MS.
 * A failed read keeps whatever the isolate already had (empty at worst) and
 * still waits a minute before asking again, so a broken D1 is not asked once
 * per fake token either.
 */
async function loadKnownTokens(env, now) {
  if (knownTokens && now - knownTokensLoadedAt < KNOWN_TOKEN_RELOAD_MS) return knownTokens;
  // Claim the reload before the query: a request that arrives while it runs
  // keeps using the set this isolate already holds.
  knownTokensLoadedAt = now;
  const db = env && env.STATE_DB;
  if (db) {
    try {
      // A key range, not LIKE: `job` is the primary key, so this is an index
      // scan. Every remembered row comes back -- the hourly sweep keeps them
      // to KNOWN_TOKEN_MS -- and isKnownToken() judges each one's age.
      const res = await db
        .prepare("SELECT job, updated_at FROM job_state WHERE job > ? AND job < ?")
        .bind(KNOWN_TOKEN_JOB, KNOWN_TOKEN_JOB_END)
        .all();
      const fresh = new Map();
      for (const row of (res && res.results) || []) {
        fresh.set(String(row.job).slice(KNOWN_TOKEN_JOB.length), Number(row.updated_at));
      }
      knownTokens = fresh;
    } catch (err) {
      console.error("fulfillment: could not read the known-token list:", err && err.message);
    }
  }
  if (!knownTokens) knownTokens = new Map();
  return knownTokens;
}

/**
 * True when GitHub said yes to this token digest within KNOWN_TOKEN_MS.
 * A database that cannot be read answers no: the token is then simply
 * counted in the global bucket, as it was before this existed.
 */
async function isKnownToken(env, key, now) {
  const known = await loadKnownTokens(env, now);
  const at = known.get(key);
  return at !== undefined && now - at < KNOWN_TOKEN_MS;
}

/** Remember (or renew) a yes. Best-effort: a failed write costs the fallback only. */
async function rememberToken(env, key, now) {
  const db = env && env.STATE_DB;
  if (!db) return;
  try {
    await db
      .prepare(
        "INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?) " +
          "ON CONFLICT(job) DO UPDATE SET updated_at = excluded.updated_at"
      )
      .bind(KNOWN_TOKEN_JOB + key, now)
      .run();
  } catch (err) {
    console.error("fulfillment: could not remember the token:", err && err.message);
  }
  // In this isolate's set at once, whatever D1 said: it is GitHub's yes.
  if (knownTokens) {
    knownTokens.set(key, now);
  }
}

/** A token GitHub now refuses loses its own bucket straight away. */
async function forgetToken(env, key) {
  if (knownTokens) knownTokens.delete(key);
  const db = env && env.STATE_DB;
  if (!db) return;
  try {
    await db
      .prepare("DELETE FROM job_state WHERE job = ?")
      .bind(KNOWN_TOKEN_JOB + key)
      .run();
  } catch (err) {
    console.error("fulfillment: could not forget the token:", err && err.message);
  }
}

/**
 * The hourly cron (workers/checkout.js `scheduled`): deletes remembered
 * tokens older than KNOWN_TOKEN_MS. The 90 days used to be applied only when
 * a row was read, so a token used once stayed in job_state forever (red
 * team, 2026-10-09). Only `admin-known:` rows; every other job's row is left
 * alone.
 *
 * @returns {Promise<number>} rows deleted
 */
export async function sweepKnownTokens(db, now = Date.now()) {
  if (!db) return 0;
  const cutoff = now - KNOWN_TOKEN_MS;
  const res = await db
    .prepare("DELETE FROM job_state WHERE job > ? AND job < ? AND updated_at < ?")
    .bind(KNOWN_TOKEN_JOB, KNOWN_TOKEN_JOB_END, cutoff)
    .run();
  return Number((res && res.meta && res.meta.changes) || 0);
}

/** What each refusal says; anything else from verifyAdminAuth() is a 401. */
const REFUSALS = {
  401: "Sign in to the CMS with GitHub first.",
  403: "That GitHub account cannot manage this shop's orders.",
  429: "Too many requests. Please wait a minute and try again.",
  503: "Could not reach GitHub to check your sign-in."
};

/**
 * Returns `{refused}` with the Response to send when the caller is refused,
 * or `{refused: null, login}` -- the GitHub login, for the audit log line --
 * when they may proceed.
 */
async function gate(request, env, origin) {
  const auth = await verifyAdminAuth(request, env);
  if (auth.ok) return { refused: null, login: auth.login };
  const status = REFUSALS[auth.status] ? auth.status : 401;
  return { refused: json({ error: REFUSALS[status] }, status, origin, env), login: "" };
}

/**
 * GET /api/fulfillment/orders (and legacy alias GET /api/unfulfilled-orders)
 * Supports `?scope=unfulfilled|all|shipped|refunded|disputed` (default:
 * `unfulfilled`), returning up to MAX_FULFILLMENT_ORDERS (200) matching rows
 * from the D1 orders table sorted by `created DESC`, joined with emails.
 */
export async function handleUnfulfilledOrders(request, env, origin) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;
  if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);

  let scope = "unfulfilled";
  if (request && typeof request.url === "string" && request.url) {
    try {
      const rawScope = new URL(request.url).searchParams.get("scope");
      if (rawScope !== null && rawScope.trim() !== "") {
        scope = rawScope.trim().toLowerCase();
      }
    } catch {
      // Synthetic/relative test URL: keep default scope.
    }
  }
  if (!ORDER_SCOPES.includes(scope)) {
    return json({ error: `scope must be one of: ${ORDER_SCOPES.join(", ")}.` }, 400, origin, env);
  }

  let whereClause = "";
  if (scope === "unfulfilled") {
    whereClause = "WHERE status IN ('processing', 'paid', 'ready_for_pickup')";
  } else if (scope === "shipped") {
    whereClause = "WHERE status IN ('shipped', 'delivered', 'fulfilled')";
  } else if (scope === "refunded") {
    whereClause = "WHERE status = 'refunded'";
  } else if (scope === "disputed") {
    whereClause = "WHERE status IN ('disputed', 'disputed_lost')";
  }

  const res = await env.STATE_DB.prepare(
    "SELECT session_id, payment_intent, email_hash, created, amount_total, currency, status, " +
      "delivery, pickup_market, is_gift_order, hide_prices, " +
      "line_items_json, tracking_url, order_note, updated_at FROM orders " +
      whereClause +
      " ORDER BY created DESC LIMIT ?"
  )
    .bind(MAX_FULFILLMENT_ORDERS + 1)
    .all();

  const rows = res && res.results ? res.results : [];
  const truncated = rows.length > MAX_FULFILLMENT_ORDERS;
  const orders = truncated ? rows.slice(0, MAX_FULFILLMENT_ORDERS) : rows;

  // Resolve all distinct email hashes, open pre-fulfillment hold requests,
  // and open/recent order claims in batched D1 queries instead of N+1 loops.
  const sessionIds = orders.map((o) => o.session_id).filter(Boolean);
  const [emailMap, holdMap, claimsMap] = await Promise.all([
    emailsForHashes(env.STATE_DB, orders.map((o) => o.email_hash).filter(Boolean)),
    listOpenChangeRequestsBySessions(env.STATE_DB, sessionIds),
    listClaimsBySessions(env.STATE_DB, sessionIds)
  ]);
  for (const order of orders) {
    if (order.email_hash) {
      order.email = emailMap.get(order.email_hash) || "(unknown)";
    }
    const openReq = order.session_id ? holdMap.get(order.session_id) : null;
    order.fulfillment_hold = Boolean(openReq);
    order.change_request = openReq
      ? {
          id: openReq.id,
          request_type: openReq.requestType,
          status: openReq.status,
          created_at: openReq.createdAt
        }
      : null;
    const orderClaims = order.session_id ? claimsMap.get(order.session_id) : null;
    order.claims = Array.isArray(orderClaims) ? orderClaims.map(serializeFulfillmentClaim) : [];
  }

  // Customer emails just left the building: say to whom, in the Worker log.
  console.log(
    `fulfillment: ${login || "(unknown login)"} listed ${orders.length} ${scope} order(s)`
  );
  return json({ orders, truncated, scope }, 200, origin, env);
}

/**
 * GET /api/fulfillment/inventory
 * Returns live D1 inventory rows merged with catalog product names, protected
 * by the same GitHub push-permission auth and rate limit as orders.
 */
export async function handleFulfillmentInventoryGet(request, env, origin, ctx) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;
  if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);

  await ensureSchema(env.STATE_DB);
  const index = await loadProductIndex(env, ctx);
  if (index.size > 0 && !index.ticketsUnavailable) {
    try {
      await syncFromCatalog(env.STATE_DB, index, Date.now());
    } catch (err) {
      console.warn("fulfillment: inventory sync before read failed:", err && err.message);
    }
  }

  const rows = await inventoryRows(env.STATE_DB);
  const waitingById = new Map();
  try {
    const restockCounts = await pendingRestockCounts(env.STATE_DB);
    for (const entry of restockCounts) {
      if (entry && entry.productId && entry.waiting > 0) {
        waitingById.set(
          entry.productId,
          (waitingById.get(entry.productId) || 0) + (Number(entry.waiting) || 0)
        );
      }
    }
  } catch (err) {
    console.warn("fulfillment: restock waitlist read failed:", err && err.message);
  }

  const byId = new Map();
  // Products with at least one counted row, for the waitlist summary below
  // (the waitlist is per product; the rows may be per size).
  const trackedProducts = new Set();
  for (const row of rows) {
    if (!row || !row.product_id) continue;
    // A row is a product's count or one of its sizes' (stock-units.js); a
    // size is listed under its own name, "Tank Top (L)".
    const parentId = splitUnitId(row.product_id).productId;
    const catEntry = index.get(parentId);
    const hit = resolveUnit(index, row.product_id);
    // A row nothing counts any more: a product that left the catalogue, a
    // size that was renamed away, or the product-wide row of a product whose
    // sizes are now counted one by one.
    const stale = !catEntry || (!hit && (parentId !== row.product_id || isOptionCounted(catEntry)));
    if (Number(row.seed_stock) === UNTRACKED_SEED && stale) continue;
    const onHand = Number(row.on_hand) || 0;
    const reserved = Number(row.reserved) || 0;
    trackedProducts.add(parentId);
    byId.set(row.product_id, {
      productId: row.product_id,
      name: hit ? hit.unit.name : (catEntry && catEntry.name) || row.product_id,
      onHand,
      reserved,
      available: Math.max(0, onHand - reserved),
      restockWaiting: waitingById.get(parentId) || 0,
      updatedAt: Number(row.updated_at) || 0
    });
  }

  // Include tracked catalog entries not yet seeded in D1 (e.g. if events.json was down).
  for (const [id, entry] of index) {
    if (Array.isArray(entry.productIds) && entry.productIds.length > 0) continue;
    for (const unit of unitsOf(entry)) {
      if (byId.has(unit.id)) continue;
      trackedProducts.add(id);
      byId.set(unit.id, {
        productId: unit.id,
        name: unit.name,
        onHand: unit.stock,
        reserved: 0,
        available: unit.stock,
        restockWaiting: waitingById.get(id) || 0,
        updatedAt: 0
      });
    }
  }

  // Grouped counts ONLY (zero customer email addresses / zero PII) for any
  // product with pending restock signups, including untracked sold-out items.
  const restockSummary = [...waitingById.entries()]
    .map(([productId, waiting]) => {
      const catEntry = index.get(productId);
      return {
        productId,
        name: (catEntry && catEntry.name) || productId,
        waiting,
        tracked: trackedProducts.has(productId)
      };
    })
    .sort((a, b) => b.waiting - a.waiting);

  const inventory = [...byId.values()].sort((a, b) => a.productId.localeCompare(b.productId));
  console.log(
    `fulfillment: ${login || "(unknown login)"} listed ${inventory.length} inventory item(s)`
  );
  return json({ inventory, restockSummary }, 200, origin, env);
}

/**
 * POST /api/fulfillment/inventory
 * Owner override for live inventory count: validates `{ productId, onHand }`
 * against the canonical catalog and integer bounds `[0, 10000]`, updates D1
 * without violating active checkout holds (`on_hand >= reserved`), and returns
 * the updated `{ ok: true, productId, onHand, reserved, available }`.
 */
export async function handleFulfillmentInventorySet(request, env, origin, ctx) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;
  if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);

  const body = await readJson(request, "Invalid JSON");
  const productId = typeof body.productId === "string" ? body.productId.trim() : "";
  if (!productId) {
    throw new ClientError("productId is required.");
  }
  const onHand = body.onHand;
  if (
    typeof onHand !== "number" ||
    !Number.isInteger(onHand) ||
    onHand < 0 ||
    onHand > MAX_ADMIN_INVENTORY_ON_HAND
  ) {
    throw new ClientError(
      `onHand must be an integer between 0 and ${MAX_ADMIN_INVENTORY_ON_HAND}.`
    );
  }

  const index = await loadProductIndex(env, ctx);
  if (!index.size) {
    return json({ error: "Catalog unavailable" }, 503, origin, env);
  }
  // `productId` is a ledger id: a product, or one of its separately counted
  // sizes as `<product>::<size>` (workers/state/stock-units.js), exactly as
  // the list above handed it out.
  const { productId: parentId, optionKey } = splitUnitId(productId);
  const entry = index.get(parentId);
  const isBundle = Boolean(entry && Array.isArray(entry.productIds) && entry.productIds.length > 0);
  const hit = resolveUnit(index, productId);
  if (
    !entry ||
    isBundle ||
    (optionKey !== null && !hit) ||
    (optionKey === null && isOptionCounted(entry))
  ) {
    throw new ClientError(`Unknown catalog product: ${productId}`);
  }

  await ensureSchema(env.STATE_DB);
  const now = Date.now();
  const seedStock = hit ? hit.unit.stock : onHand;

  await env.STATE_DB.prepare(
    "INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, " +
      "updated_at) VALUES (?, ?, 0, ?, ?, ?, ?) ON CONFLICT(product_id) DO UPDATE SET on_hand = " +
      "MAX(excluded.on_hand, inventory.reserved), seed_at = MAX(inventory.seed_at, " +
      "excluded.seed_at), updated_at = excluded.updated_at"
  )
    .bind(productId, onHand, seedStock, now, now, now)
    .run();

  const row = await env.STATE_DB.prepare(
    "SELECT on_hand, reserved, updated_at FROM inventory WHERE product_id = ?"
  )
    .bind(productId)
    .first();

  const finalOnHand = row ? Number(row.on_hand) : onHand;
  const reserved = row ? Number(row.reserved) : 0;
  const available = Math.max(0, finalOnHand - reserved);
  const updatedAt = row ? Number(row.updated_at) : now;

  console.log(
    `fulfillment: ${login || "(unknown login)"} set inventory ${productId} onHand=${finalOnHand} (reserved=${reserved}, available=${available})`
  );
  // The market register reads the same count. Every other path that moves
  // the shelf (a sale, a release, a refund) tells it at once; this one did
  // not, so the register showed the old number until the hourly reconcile
  // (2026-12 audit). Fire-and-forget, and a no-op without SQUARE_ACCESS_TOKEN.
  tellRegister(env, ctx, [productId]);
  return json(
    { ok: true, productId, onHand: finalOnHand, reserved, available, updatedAt },
    200,
    origin,
    env
  );
}

const CHANGE_REQUEST_ID_RE = /^YL-CR-[A-Za-z0-9-]{4,24}$/;

function describeChangeRequestHold(activeHold) {
  if (!activeHold) return "Change request";
  if (activeHold.requestType === "cancel_order") return "Cancellation requested";
  if (activeHold.requestType === "edit_address") return "Address update requested";
  if (activeHold.requestType === "transfer_seat") return "Seat transfer requested";
  if (activeHold.requestType === "reschedule_pickup") return "Pickup reschedule requested";
  if (activeHold.requestType === "convert_to_shipping") return "Switch to shipping requested";
  return "Change requested";
}

function buildHoldConflictResponse(activeHold, origin, env) {
  const label = describeChangeRequestHold(activeHold);
  const ref = activeHold.id ? ` (${activeHold.id})` : "";
  const isTransfer = activeHold && activeHold.requestType === "transfer_seat";
  return json(
    {
      error: isTransfer
        ? `Order is on hold: ${label}${ref}. Update the workshop roster and resolve or decline the request before marking fulfilled.`
        : `Order is on hold: ${label}${ref}. Resolve or decline the change request before marking shipped.`,
      code: "fulfillment_hold",
      fulfillment_hold: true,
      change_request: {
        id: activeHold.id,
        request_type: activeHold.requestType,
        status: activeHold.status,
        created_at: activeHold.createdAt
      }
    },
    409,
    origin,
    env
  );
}

const CHANGE_REQUEST_STATUS_EMAIL_LABELS = {
  resolved: "Resolved",
  rejected: "Declined"
};

const CHANGE_REQUEST_TYPE_EMAIL_LABELS = {
  cancel_order: "Cancel order",
  edit_address: "Address update",
  transfer_seat: "Seat transfer",
  reschedule_pickup: "Pickup reschedule",
  convert_to_shipping: "Switch to US shipping"
};

function serializeFulfillmentChangeRequest(req) {
  return {
    id: req.id,
    session_id: req.sessionId,
    request_type: req.requestType,
    status: req.status,
    resolution_note: req.resolutionNote || "",
    created_at: req.createdAt,
    updated_at: req.updatedAt
  };
}

function renderStatusUpdateEmail({
  refId,
  sessionId,
  kindLabel,
  refLabel,
  typeLabel,
  statusLabel,
  summaryLine,
  note,
  siteOrigin
}) {
  const orderRef = shortOrderRef(sessionId);
  const ordersUrl = `${siteOrigin || "https://yallternativeliving.com"}/orders.html`;
  const rows = [
    [`${refLabel} reference`, refId],
    ...(orderRef ? [["Order", `#${orderRef}`]] : []),
    [`${refLabel} type`, typeLabel],
    ["Status", statusLabel]
  ];
  const bodyHtml =
    emailP(summaryLine) +
    renderKeyValueTable(rows) +
    (note ? renderEmailNoteCard("Note from the shop", note) : "") +
    renderEmailButton(ordersUrl, "View your orders") +
    emailP(
      `Questions about this update? Reply to this email or write to ${CANONICAL_ORDERS_EMAIL} with reference ${refId}.`
    ) +
    renderEmailSignoff();
  return {
    subject: `${kindLabel} update (${refId}): ${statusLabel}`,
    ...renderEmail({
      preheader: `${kindLabel} ${refId}: ${statusLabel}`,
      heading: `${kindLabel} update: ${statusLabel}`,
      bodyHtml
    })
  };
}

function changeRequestStatusUpdateEmail(req, siteOrigin) {
  const statusLabel = CHANGE_REQUEST_STATUS_EMAIL_LABELS[req.status] || req.status;
  return renderStatusUpdateEmail({
    refId: req.id,
    sessionId: req.sessionId,
    kindLabel: "Change request",
    refLabel: "Request",
    typeLabel: CHANGE_REQUEST_TYPE_EMAIL_LABELS[req.requestType] || "Change request",
    statusLabel,
    summaryLine:
      req.status === "rejected"
        ? `Y'allternative Living reviewed change request ${req.id} and marked it as declined.`
        : `Y'allternative Living marked change request ${req.id} as resolved.`,
    note: req.resolutionNote || "",
    siteOrigin
  });
}

/**
 * POST /api/fulfillment/change-request
 * Admin hold-resolution endpoint: closes an open pre-fulfillment change
 * request in `order_change_requests` by updating `status` to `resolved` or
 * `rejected`, optionally recording a non-PII staff `resolution_note` (max 500
 * chars), recording `updated_at`, and emailing the buyer via Resend.
 * Protected with the same GitHub push-permission gate and audit log as all
 * other fulfillment routes.
 */
export async function handleResolveChangeRequest(request, env, origin) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;
  if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);

  await ensureSchema(env.STATE_DB);

  const body = await readJson(request, "Invalid JSON");
  const rawId =
    typeof body.id === "string"
      ? body.id.trim()
      : typeof body.request_id === "string"
        ? body.request_id.trim()
        : "";
  if (!rawId || !CHANGE_REQUEST_ID_RE.test(rawId)) {
    throw new ClientError("Valid change request id is required.");
  }

  const rawStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!RESOLVABLE_CHANGE_REQUEST_STATUSES.includes(rawStatus)) {
    throw new ClientError(
      `status must be one of: ${RESOLVABLE_CHANGE_REQUEST_STATUSES.join(", ")}.`
    );
  }

  const rawSessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
  if (rawSessionId && !ORDER_SESSION_ID_RE.test(rawSessionId)) {
    throw new ClientError("session_id is not a valid Stripe order id.");
  }

  let resolutionNote;
  const rawNoteInput =
    body.resolution_note !== undefined ? body.resolution_note : body.resolutionNote;
  if (rawNoteInput !== undefined && rawNoteInput !== null) {
    if (typeof rawNoteInput !== "string") {
      throw new ClientError("resolution_note must be a string.");
    }
    const cleanedNote = cleanText(rawNoteInput, MAX_CHANGE_RESOLUTION_NOTE_LENGTH + 1);
    if (cleanedNote.length > MAX_CHANGE_RESOLUTION_NOTE_LENGTH) {
      throw new ClientError(
        `resolution_note must be ${MAX_CHANGE_RESOLUTION_NOTE_LENGTH} characters or fewer.`
      );
    }
    resolutionNote = cleanedNote;
  }

  const result = await resolveChangeRequest(env.STATE_DB, {
    id: rawId,
    status: rawStatus,
    resolutionNote,
    sessionId: rawSessionId || undefined
  });

  if (!result.ok) {
    if (result.reason === "not_found") {
      return json({ error: "Change request not found." }, 404, origin, env);
    }
    if (result.reason === "already_closed" && result.request) {
      return json(
        {
          error: `Change request ${result.request.id} is already ${result.request.status}.`,
          code: "already_closed",
          change_request: serializeFulfillmentChangeRequest(result.request)
        },
        409,
        origin,
        env
      );
    }
    throw new ClientError("Unable to update change request.");
  }

  const updated = result.request;
  // When staff confirms a cancel_order hold as resolved (not declined), cancel
  // any pending/scheduled digital gift card deliveries for that order so
  // releasing the hold never lets the hourly cron or "Send now" issue a
  // cancelled order's gift card before Stripe's refund webhook arrives.
  if (updated.requestType === "cancel_order" && updated.status === "resolved") {
    await cancelScheduledGiftCardDeliveries(env.STATE_DB, updated.sessionId).catch((err) => {
      console.warn(
        "fulfillment: failed to cancel scheduled gift card deliveries:",
        err && err.message
      );
    });
  }
  if (updated.requestType === "convert_to_shipping" && updated.status === "resolved") {
    await env.STATE_DB.prepare(
      "UPDATE orders SET delivery = 'ship', pickup_market = NULL, updated_at = ? WHERE session_id = ?"
    )
      .bind(Date.now(), updated.sessionId)
      .run()
      .catch((err) => {
        console.warn("fulfillment: failed to switch order delivery to ship:", err && err.message);
      });
  }
  if (updated.requestType === "reschedule_pickup" && updated.status === "resolved") {
    const rawNextMarket =
      typeof body.pickup_market === "string"
        ? body.pickup_market
        : typeof body.pickupMarket === "string"
          ? body.pickupMarket
          : "";
    const nextMarket = cleanText(rawNextMarket, 160);
    if (nextMarket) {
      await env.STATE_DB.prepare(
        "UPDATE orders SET pickup_market = ?, updated_at = ? WHERE session_id = ?"
      )
        .bind(nextMarket, Date.now(), updated.sessionId)
        .run()
        .catch((err) => {
          console.warn("fulfillment: failed to update pickup_market:", err && err.message);
        });
    }
  }

  let emailSent = false;
  let emailSkippedReason = null;

  if (!env.RESEND_API_KEY) {
    emailSkippedReason = "resend_unconfigured";
  } else if (!updated.emailHash) {
    emailSkippedReason = "no_email";
  } else {
    const emailMap = await emailsForHashes(env.STATE_DB, [updated.emailHash]);
    const buyerEmail = emailMap.get(updated.emailHash) || "";
    if (!buyerEmail) {
      emailSkippedReason = "no_email";
    } else {
      const suppressed = await suppressionReason(env.STATE_DB, buyerEmail);
      if (suppressed === "bounce" || suppressed === "invalid") {
        emailSkippedReason = "suppressed";
      } else {
        const { siteOrigin } = retentionConfig(env);
        const mail = changeRequestStatusUpdateEmail(updated, siteOrigin);
        const idempotencyKey = `change-request-status-${updated.id}-${updated.status}`;
        try {
          const delivery = await sendEmail(
            env,
            {
              from: fromAddress(env),
              to: buyerEmail,
              reply_to: CANONICAL_ORDERS_EMAIL,
              ...mail
            },
            idempotencyKey
          );
          if (delivery && delivery.ok) {
            emailSent = true;
          } else {
            emailSkippedReason = "resend_refused";
            console.error(
              `fulfillment: change request status email refused for ${updated.id} (${delivery ? delivery.status : "unknown"})`
            );
          }
        } catch (err) {
          emailSkippedReason = "resend_error";
          console.error(
            `fulfillment: change request status email failed for ${updated.id}:`,
            err && err.message
          );
        }
      }
    }
  }

  console.log(
    `fulfillment: ${login || "(unknown login)"} set change request ${updated.id} (${updated.sessionId}) to ${updated.status}`
  );
  return json(
    {
      ok: true,
      change_request: serializeFulfillmentChangeRequest(updated),
      email_sent: emailSent,
      ...(emailSkippedReason ? { email_skipped_reason: emailSkippedReason } : {})
    },
    200,
    origin,
    env
  );
}

const CLAIM_ID_RE = /^YL-RC-[A-Za-z0-9-]{4,24}$/;

const CLAIM_STATUS_EMAIL_LABELS = {
  under_review: "Under review",
  approved: "Approved",
  resolved: "Resolved",
  closed: "Closed",
  rejected: "Declined"
};

const CLAIM_TYPE_EMAIL_LABELS = {
  damaged: "Damaged item",
  wrong_item: "Wrong item",
  missing_item: "Missing item",
  lost_in_transit: "Lost in transit",
  exchange: "Exchange"
};

function serializeFulfillmentClaim(claim) {
  return {
    id: claim.id,
    session_id: claim.sessionId,
    claim_type: claim.claimType,
    resolution: claim.resolution,
    items: Array.isArray(claim.items) ? claim.items : [],
    notes: claim.notes || "",
    photo_count: claim.photoCount || 0,
    status: claim.status,
    resolution_note: claim.resolutionNote || "",
    is_gift_recipient: Boolean(claim.isGiftRecipient),
    credit_cents: claim.creditCents != null ? claim.creditCents : null,
    credit_issued_at: claim.creditIssuedAt != null ? claim.creditIssuedAt : null,
    created_at: claim.createdAt,
    updated_at: claim.updatedAt
  };
}

function claimStoreCreditEmail(claim, code, creditCents, siteOrigin) {
  const amount = (creditCents / 100).toFixed(2);
  const originUrl = siteOrigin || "https://yallternativeliving.com";
  const orderRef = shortOrderRef(claim.sessionId);
  const note = claim.resolutionNote || "";
  const rows = [
    ["Claim reference", claim.id],
    ...(orderRef && !claim.isGiftRecipient ? [["Order", `#${orderRef}`]] : []),
    ["Store credit", `$${amount}`]
  ];
  const bodyHtml =
    emailP(
      `I approved claim ${escapeHtml(claim.id)} and issued <strong>$${escapeHtml(amount)}</strong> in digital store credit for you.`
    ) +
    renderKeyValueTable(rows) +
    (note ? renderEmailNoteCard("Note from the shop", note) : "") +
    renderCodeWell({
      label: "Your store credit gift code",
      value: code,
      subline:
        "Enter this code at checkout. Unused balances carry over automatically and appear on Your Orders."
    }) +
    renderEmailButton(`${originUrl}/shop.html`, "Shop Y'allternative Living") +
    emailP(
      `Check your live balance any time on Your Orders (${originUrl}/orders.html). Questions? Reply to this email or write to ${CANONICAL_ORDERS_EMAIL} with reference ${escapeHtml(claim.id)}.`,
      { muted: true, margin: "0" }
    ) +
    renderEmailSignoff();
  return {
    subject: `Your $${amount} Y'allternative Living store credit is ready (${claim.id})`,
    ...renderEmail({
      preheader: `Claim ${claim.id} approved: $${amount} digital gift card ready to use.`,
      heading: "Your store credit is ready",
      bodyHtml
    })
  };
}

const CLAIM_CREDIT_EMAIL_KIND = "claim-credit";

async function sendClaimStoreCreditEmail(
  env,
  claim,
  creditCode,
  creditCents,
  recipientEmail,
  idempotencyKey,
  now
) {
  if (!env.RESEND_API_KEY) {
    return { emailSent: false, emailSkippedReason: "resend_unconfigured" };
  }
  const suppressed = await suppressionReason(env.STATE_DB, recipientEmail);
  if (suppressed === "bounce" || suppressed === "invalid") {
    return { emailSent: false, emailSkippedReason: "suppressed" };
  }
  const { siteOrigin } = retentionConfig(env);
  const mail = claimStoreCreditEmail(claim, creditCode, creditCents, siteOrigin);
  try {
    const delivery = await sendEmail(
      env,
      {
        from: fromAddress(env),
        to: recipientEmail,
        reply_to: CANONICAL_ORDERS_EMAIL,
        ...mail
      },
      idempotencyKey
    );
    if (delivery && delivery.ok) {
      await recordOrderEmail(env.STATE_DB, CLAIM_CREDIT_EMAIL_KIND, claim.id, now).catch((err) => {
        console.warn("fulfillment: failed to record claim-credit email send:", err && err.message);
      });
      return { emailSent: true, emailSkippedReason: null };
    }
    console.error(
      `fulfillment: store credit email refused for ${claim.id} (${delivery ? delivery.status : "unknown"})`
    );
    return { emailSent: false, emailSkippedReason: "resend_refused" };
  } catch (err) {
    console.error(`fulfillment: store credit email failed for ${claim.id}:`, err && err.message);
    return { emailSent: false, emailSkippedReason: "resend_error" };
  }
}

function claimStatusUpdateEmail(claim, siteOrigin) {
  const statusLabel = CLAIM_STATUS_EMAIL_LABELS[claim.status] || claim.status;
  let summaryLine = `The shop updated claim ${claim.id} to ${statusLabel}.`;
  if (claim.status === "under_review") {
    summaryLine = `Y'allternative Living is now reviewing claim ${claim.id}.`;
  } else if (claim.status === "approved") {
    summaryLine = `Y'allternative Living approved claim ${claim.id}.`;
  } else if (claim.status === "resolved" || claim.status === "closed") {
    summaryLine = `Y'allternative Living marked claim ${claim.id} as ${statusLabel.toLowerCase()}.`;
  } else if (claim.status === "rejected") {
    summaryLine = `Y'allternative Living reviewed claim ${claim.id} and marked it as declined.`;
  }
  return renderStatusUpdateEmail({
    refId: claim.id,
    sessionId: claim.sessionId,
    kindLabel: "Claim",
    refLabel: "Claim",
    typeLabel: CLAIM_TYPE_EMAIL_LABELS[claim.claimType] || "Order claim",
    statusLabel,
    summaryLine,
    note: claim.resolutionNote || "",
    siteOrigin
  });
}

/**
 * POST /api/fulfillment/claim
 * Admin claim-status endpoint: transitions an open claim in `order_claims` to
 * `under_review`, `approved`, `resolved`, `closed`, or `rejected`, records an
 * optional plain-text `resolution_note` (max 500 chars), and sends a status
 * email via Resend (suppressing hard-bounced addresses and gift-recipient
 * buyer notifications). Protected with the same GitHub push-permission gate
 * and audit log as all other fulfillment routes.
 */
export async function handleUpdateClaimStatus(request, env, origin) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;
  if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);

  await ensureSchema(env.STATE_DB);

  const body = await readJson(request, "Invalid JSON");
  const rawId =
    typeof body.id === "string"
      ? body.id.trim()
      : typeof body.claim_id === "string"
        ? body.claim_id.trim()
        : "";
  if (!rawId || !CLAIM_ID_RE.test(rawId)) {
    throw new ClientError("Valid claim id is required.");
  }

  const rawStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!UPDATABLE_CLAIM_STATUSES.includes(rawStatus)) {
    throw new ClientError(`status must be one of: ${UPDATABLE_CLAIM_STATUSES.join(", ")}.`);
  }

  const rawSessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
  if (rawSessionId && !ORDER_SESSION_ID_RE.test(rawSessionId)) {
    throw new ClientError("session_id is not a valid Stripe order id.");
  }

  let resolutionNote;
  const rawNoteInput =
    body.resolution_note !== undefined ? body.resolution_note : body.resolutionNote;
  if (rawNoteInput !== undefined && rawNoteInput !== null) {
    if (typeof rawNoteInput !== "string") {
      throw new ClientError("resolution_note must be a string.");
    }
    const cleanedNote = cleanText(rawNoteInput, MAX_RESOLUTION_NOTE_LENGTH + 1);
    if (cleanedNote.length > MAX_RESOLUTION_NOTE_LENGTH) {
      throw new ClientError(
        `resolution_note must be ${MAX_RESOLUTION_NOTE_LENGTH} characters or fewer.`
      );
    }
    resolutionNote = cleanedNote;
  }

  const rawCreditInput = body.credit_cents !== undefined ? body.credit_cents : body.creditCents;
  const hasCreditInput =
    rawCreditInput !== undefined && rawCreditInput !== null && rawCreditInput !== "";
  let parsedCreditCents = null;
  if (hasCreditInput) {
    const n = Number(rawCreditInput);
    if (!Number.isInteger(n) || n <= 0) {
      throw new ClientError("credit_cents must be a positive whole number of cents.");
    }
    parsedCreditCents = n;
  }

  const rawRecipientEmail =
    typeof body.recipient_email === "string"
      ? body.recipient_email.trim()
      : typeof body.recipientEmail === "string"
        ? body.recipientEmail.trim()
        : "";
  const wantsResendEmail = body.resend_email === true || body.resendEmail === true;

  const existing = await findClaimById(env.STATE_DB, rawId, rawSessionId || undefined);
  if (!existing) {
    return json({ error: "Claim not found." }, 404, origin, env);
  }

  const isStoreCredit = existing.resolution === "store_credit";
  const wantsCreditIssuance =
    isStoreCredit && (rawStatus === "approved" || rawStatus === "resolved");
  const now = Date.now();

  // Idempotent replay: re-sending the exact same approval/resolution after credit
  // was already issued returns the existing state without double-minting, while
  // allowing email retries when a prior Resend attempt failed or resendEmail is requested.
  if (wantsCreditIssuance && existing.creditIssuedAt != null && rawStatus === existing.status) {
    if (parsedCreditCents != null && parsedCreditCents !== existing.creditCents) {
      return json(
        {
          error: `Store credit of $${(existing.creditCents / 100).toFixed(2)} was already issued for claim ${existing.id}.`,
          code: "credit_already_issued",
          claim: serializeFulfillmentClaim(existing)
        },
        409,
        origin,
        env
      );
    }
    const priorEmailSent = await orderEmailSent(
      env.STATE_DB,
      CLAIM_CREDIT_EMAIL_KIND,
      existing.id
    ).catch(() => false);
    if (!wantsResendEmail && priorEmailSent) {
      return json(
        {
          ok: true,
          claim: serializeFulfillmentClaim(existing),
          store_credit: {
            issued: true,
            already_issued: true,
            credit_cents: existing.creditCents,
            issued_at: existing.creditIssuedAt
          },
          email_sent: false,
          email_skipped_reason: "already_issued"
        },
        200,
        origin,
        env
      );
    }

    const unitKey = `claim-${existing.id}`;
    let retryRecipient;
    if (existing.isGiftRecipient) {
      if (rawRecipientEmail) {
        try {
          retryRecipient = normalizeEmail(rawRecipientEmail);
        } catch {
          throw new ClientError(
            "A valid gift recipient email address is required to resend store credit."
          );
        }
      } else {
        const delivRow = await env.STATE_DB.prepare(
          "SELECT recipient_email FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ? LIMIT 1"
        )
          .bind(existing.sessionId, unitKey)
          .first()
          .catch(() => null);
        retryRecipient =
          delivRow && typeof delivRow.recipient_email === "string"
            ? delivRow.recipient_email.trim()
            : "";
      }
    } else {
      const emailMap = existing.emailHash
        ? await emailsForHashes(env.STATE_DB, [existing.emailHash])
        : new Map();
      retryRecipient = emailMap.get(existing.emailHash) || "";
      if (!retryRecipient) {
        const delivRow = await env.STATE_DB.prepare(
          "SELECT recipient_email FROM gift_card_deliveries WHERE session_id = ? AND unit_key = ? LIMIT 1"
        )
          .bind(existing.sessionId, unitKey)
          .first()
          .catch(() => null);
        retryRecipient =
          delivRow && typeof delivRow.recipient_email === "string"
            ? delivRow.recipient_email.trim()
            : "";
      }
    }

    let retrySent = false;
    let retrySkippedReason;
    if (!retryRecipient) {
      retrySkippedReason = "no_email";
    } else if (!env.STRIPE_WEBHOOK_SECRET) {
      retrySkippedReason = "gift_card_unconfigured";
    } else {
      const retryCode = await deriveGiftCardCode(
        existing.sessionId,
        unitKey,
        env.STRIPE_WEBHOOK_SECRET
      );
      const bucket = Math.floor(now / 60000);
      const idempotencyKey =
        wantsResendEmail || !priorEmailSent
          ? `claim-credit-${existing.id}-resend-${bucket}`
          : `claim-credit-${existing.id}`;
      const outcome = await sendClaimStoreCreditEmail(
        env,
        existing,
        retryCode,
        existing.creditCents,
        retryRecipient,
        idempotencyKey,
        now
      );
      retrySent = outcome.emailSent;
      retrySkippedReason = outcome.emailSkippedReason;
    }

    return json(
      {
        ok: true,
        claim: serializeFulfillmentClaim(existing),
        store_credit: {
          issued: true,
          already_issued: true,
          credit_cents: existing.creditCents,
          issued_at: existing.creditIssuedAt
        },
        email_sent: retrySent,
        ...(retrySkippedReason ? { email_skipped_reason: retrySkippedReason } : {})
      },
      200,
      origin,
      env
    );
  }

  if (
    wantsCreditIssuance &&
    existing.creditIssuedAt != null &&
    parsedCreditCents != null &&
    parsedCreditCents !== existing.creditCents
  ) {
    return json(
      {
        error: `Store credit of $${(existing.creditCents / 100).toFixed(2)} was already issued for claim ${existing.id}.`,
        code: "credit_already_issued",
        claim: serializeFulfillmentClaim(existing)
      },
      409,
      origin,
      env
    );
  }

  const shouldMintCredit =
    wantsCreditIssuance &&
    existing.creditIssuedAt == null &&
    !CLOSED_CLAIM_STATUSES.includes(existing.status);

  let mintedCredit = null;
  let mintedStub = null;
  let mintedUnitKey = "";
  let creditRecipientEmail = "";
  let creditCode = "";

  if (shouldMintCredit) {
    if (parsedCreditCents == null) {
      throw new ClientError(
        "credit_cents (positive whole number of cents) is required when approving or resolving a store credit claim."
      );
    }

    const order = await findOrderBySessionId(env.STATE_DB, existing.sessionId);
    const maxCreditCents =
      order && Number(order.amountTotalCents) > 0 ? Number(order.amountTotalCents) : 0;
    if (!order || maxCreditCents <= 0) {
      throw new ClientError(
        "Original order total could not be verified for store credit issuance."
      );
    }
    if (parsedCreditCents > maxCreditCents) {
      throw new ClientError(
        `Store credit amount cannot exceed the original order total ($${(maxCreditCents / 100).toFixed(2)}).`
      );
    }

    if (existing.isGiftRecipient) {
      // Never look up or email the original gift buyer on a gift-recipient claim.
      try {
        creditRecipientEmail = normalizeEmail(rawRecipientEmail);
      } catch {
        throw new ClientError(
          "A valid gift recipient email address is required to issue store credit for a gift claim."
        );
      }
    } else {
      const emailMap = existing.emailHash
        ? await emailsForHashes(env.STATE_DB, [existing.emailHash])
        : new Map();
      creditRecipientEmail = emailMap.get(existing.emailHash) || "";
      if (!creditRecipientEmail) {
        throw new ClientError("Buyer email could not be resolved for this order.");
      }
    }

    if (!env.GIFT_CARD_LEDGER || !env.STRIPE_WEBHOOK_SECRET) {
      return json(
        { error: "Digital gift card issuance is not configured on this Worker." },
        503,
        origin,
        env
      );
    }

    mintedUnitKey = `claim-${existing.id}`;
    creditCode = await deriveGiftCardCode(
      existing.sessionId,
      mintedUnitKey,
      env.STRIPE_WEBHOOK_SECRET
    );
    mintedStub = giftCardLedger(env, creditCode);
    let ledgerRes;
    try {
      ledgerRes = await mintedStub.issue({
        code: creditCode,
        initialCents: parsedCreditCents,
        recipientEmail: creditRecipientEmail,
        source: `claim:${existing.id}`
      });
    } catch (err) {
      if (err instanceof LedgerError && err.code === "already_issued") {
        return json(
          {
            error: `Store credit was already issued for claim ${existing.id} with a different amount.`,
            code: "credit_already_issued",
            claim: serializeFulfillmentClaim(existing)
          },
          409,
          origin,
          env
        );
      }
      throw err;
    }

    mintedCredit = {
      creditCents: parsedCreditCents,
      issuedAtMs: now,
      alreadyIssued: Boolean(ledgerRes && ledgerRes.alreadyIssued)
    };
  }

  const result = await updateClaimStatus(
    env.STATE_DB,
    {
      id: rawId,
      status: rawStatus,
      resolutionNote,
      sessionId: rawSessionId || undefined,
      ...(mintedCredit
        ? { creditCents: mintedCredit.creditCents, creditIssuedAtMs: mintedCredit.issuedAtMs }
        : {})
    },
    now
  );

  if (!result.ok) {
    // If a concurrent close/reject won the D1 transition after DO minting,
    // immediately void the newly minted card so zero funded credit leaks.
    if (mintedCredit && mintedStub && !(result.claim && result.claim.creditIssuedAt != null)) {
      try {
        await mintedStub.void({
          reason: "claim_closed_before_commit",
          externalId: `claim-race-void-${existing.id}`
        });
      } catch (voidErr) {
        console.error(
          `fulfillment: failed to void raced store credit for ${existing.id}:`,
          voidErr && voidErr.message
        );
      }
    }
    if (result.reason === "not_found") {
      return json({ error: "Claim not found." }, 404, origin, env);
    }
    if (
      (result.reason === "already_closed" || result.reason === "invalid_transition") &&
      result.claim
    ) {
      return json(
        {
          error: `Claim ${result.claim.id} is already ${result.claim.status}.`,
          code: result.reason,
          claim: serializeFulfillmentClaim(result.claim)
        },
        409,
        origin,
        env
      );
    }
    throw new ClientError("Unable to update claim.");
  }

  const updated = result.claim;

  if (mintedCredit && mintedUnitKey && creditRecipientEmail) {
    // Pass buyerEmailHash: "" so the store-credit card appears cleanly once
    // under receivedGiftCards ("Your Gift Cards") and is NOT duplicated in
    // order.giftCardDeliveries with a broken buyer resend action.
    await recordGiftCardDelivery(
      env.STATE_DB,
      {
        sessionId: existing.sessionId,
        unitKey: mintedUnitKey,
        buyerEmailHash: "",
        amountCents: mintedCredit.creditCents,
        recipientEmail: creditRecipientEmail,
        senderName: "Y'allternative Living",
        personalMessage: `Store credit issued for claim ${existing.id}`,
        theme: "classic",
        status: "sent",
        deliverAt: now,
        sentAt: now
      },
      now
    );
  }

  let emailSent = false;
  let emailSkippedReason = null;

  if (mintedCredit && creditCode && creditRecipientEmail) {
    const outcome = await sendClaimStoreCreditEmail(
      env,
      updated,
      creditCode,
      mintedCredit.creditCents,
      creditRecipientEmail,
      `claim-credit-${updated.id}`,
      now
    );
    emailSent = outcome.emailSent;
    emailSkippedReason = outcome.emailSkippedReason;
  } else if (updated.isGiftRecipient) {
    emailSkippedReason = "gift_recipient";
  } else if (!env.RESEND_API_KEY) {
    emailSkippedReason = "resend_unconfigured";
  } else if (!updated.emailHash) {
    emailSkippedReason = "no_email";
  } else {
    const emailMap = await emailsForHashes(env.STATE_DB, [updated.emailHash]);
    const buyerEmail = emailMap.get(updated.emailHash) || "";
    if (!buyerEmail) {
      emailSkippedReason = "no_email";
    } else {
      const suppressed = await suppressionReason(env.STATE_DB, buyerEmail);
      if (suppressed === "bounce" || suppressed === "invalid") {
        emailSkippedReason = "suppressed";
      } else {
        const { siteOrigin } = retentionConfig(env);
        const mail = claimStatusUpdateEmail(updated, siteOrigin);
        const idempotencyKey = `claim-status-${updated.id}-${updated.status}`;
        try {
          const delivery = await sendEmail(
            env,
            {
              from: fromAddress(env),
              to: buyerEmail,
              reply_to: CANONICAL_ORDERS_EMAIL,
              ...mail
            },
            idempotencyKey
          );
          if (delivery && delivery.ok) {
            emailSent = true;
          } else {
            emailSkippedReason = "resend_refused";
            console.error(
              `fulfillment: claim status email refused for ${updated.id} (${delivery ? delivery.status : "unknown"})`
            );
          }
        } catch (err) {
          emailSkippedReason = "resend_error";
          console.error(
            `fulfillment: claim status email failed for ${updated.id}:`,
            err && err.message
          );
        }
      }
    }
  }

  console.log(
    `fulfillment: ${login || "(unknown login)"} set claim ${updated.id} (${updated.sessionId}) to ${updated.status}` +
      (mintedCredit ? ` (store_credit=${mintedCredit.creditCents}c)` : "")
  );
  const storeCreditPayload = mintedCredit
    ? {
        issued: true,
        already_issued: mintedCredit.alreadyIssued,
        credit_cents: mintedCredit.creditCents,
        issued_at: updated.creditIssuedAt
      }
    : wantsCreditIssuance && updated.creditIssuedAt != null
      ? {
          issued: true,
          already_issued: true,
          credit_cents: updated.creditCents,
          issued_at: updated.creditIssuedAt
        }
      : null;

  return json(
    {
      ok: true,
      claim: serializeFulfillmentClaim(updated),
      ...(storeCreditPayload ? { store_credit: storeCreditPayload } : {}),
      email_sent: emailSent,
      ...(emailSkippedReason ? { email_skipped_reason: emailSkippedReason } : {})
    },
    200,
    origin,
    env
  );
}

/**
 * POST /api/fulfill-order
 * Takes { payment_intent, session_id, tracking_url, status } and pushes it
 * directly to Stripe PaymentIntent metadata (and immediately syncs D1 so the
 * order does not reappear as unfulfilled until the hourly sweep). For $0 /
 * 100%-gift-card-covered physical orders where Stripe creates no PaymentIntent,
 * falls back to updating D1 by session_id only when the stored row confirms
 * payment_intent IS NULL.
 */
export async function handleFulfillOrder(request, env, origin, ctx) {
  const { refused, login } = await gate(request, env, origin);
  if (refused) return refused;

  const body = await readJson(request, "Invalid JSON");

  const hasPaymentIntentProp = body.payment_intent !== undefined && body.payment_intent !== null;
  const rawPaymentIntent =
    typeof body.payment_intent === "string" ? body.payment_intent.trim() : "";
  const rawSessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";

  if (hasPaymentIntentProp && typeof body.payment_intent !== "string") {
    throw new ClientError("payment_intent is not a Stripe PaymentIntent id.");
  }

  const useSessionFallback = !rawPaymentIntent && Boolean(rawSessionId);
  if (!useSessionFallback) {
    if (!env.STRIPE_SECRET_KEY) {
      return json({ error: "Stripe not configured" }, 503, origin, env);
    }
    if (!rawPaymentIntent) throw new ClientError("Missing payment_intent");
    if (!PAYMENT_INTENT_RE.test(rawPaymentIntent)) {
      throw new ClientError("payment_intent is not a Stripe PaymentIntent id.");
    }
  } else if (!SESSION_FALLBACK_ID_RE.test(rawSessionId)) {
    throw new ClientError("session_id is not a Stripe Checkout Session id.");
  }

  const status = String(body.status || "shipped")
    .toLowerCase()
    .trim();
  if (!FULFILLMENT_STATUSES.includes(status)) {
    throw new ClientError(`status must be one of: ${FULFILLMENT_STATUSES.join(", ")}.`);
  }

  const rawTracking = body.tracking_url == null ? "" : String(body.tracking_url).trim();
  let trackingUrl = "";
  if (rawTracking) {
    if (rawTracking.length > TRACKING_URL_MAX) {
      throw new ClientError(`tracking_url must be at most ${TRACKING_URL_MAX} characters.`);
    }
    trackingUrl = safeUrl(rawTracking) || "";
    if (!trackingUrl) throw new ClientError("tracking_url must be an http(s) link.");
  }

  const shippedAt = new Date().toISOString().split("T")[0]; // YYYY-MM-DD

  if (useSessionFallback) {
    if (!env.STATE_DB) return json({ error: "No database available" }, 503, origin, env);
    await ensureSchema(env.STATE_DB);
    const existing = await env.STATE_DB.prepare(
      "SELECT payment_intent, status, tracking_url, shipped_at FROM orders WHERE session_id = ? LIMIT 1"
    )
      .bind(rawSessionId)
      .first();
    if (!existing) throw new ClientError("Order not found.", 404);
    if (existing.payment_intent) {
      throw new ClientError("Order has a PaymentIntent and must be fulfilled by payment_intent.");
    }
    const existingStatus = String(existing.status || "")
      .trim()
      .toLowerCase();
    if (
      existingStatus === "refunded" ||
      existingStatus === "disputed" ||
      existingStatus === "disputed_lost"
    ) {
      return json(
        { error: `Order cannot be fulfilled while status is ${existingStatus}.` },
        409,
        origin,
        env
      );
    }
    const activeHold = await findActiveChangeRequest(env.STATE_DB, rawSessionId);
    if (activeHold) {
      return buildHoldConflictResponse(activeHold, origin, env);
    }
    const normalizedTrackingUrl = trackingUrl || null;
    const alreadyMatches =
      existingStatus === status &&
      (existing.tracking_url || null) === normalizedTrackingUrl &&
      (existing.shipped_at || null) === shippedAt;
    const persisted = await mergeShipmentBySession(env.STATE_DB, {
      sessionId: rawSessionId,
      status,
      trackingUrl: normalizedTrackingUrl,
      shippedAt
    });
    if (!persisted && !alreadyMatches) {
      console.error(
        `fulfillment: mergeShipmentBySession updated 0 rows for ${rawSessionId} (status=${status})`
      );
      return json({ error: "Failed to persist fulfillment update." }, 500, origin, env);
    }
    if (env.RESEND_API_KEY) {
      try {
        await emailSessionFulfillmentNotice(
          { sessionId: rawSessionId, status, trackingUrl: normalizedTrackingUrl },
          env,
          ctx
        );
      } catch (err) {
        console.warn(
          "fulfillment: $0 milestone email failed (non-fatal):",
          rawSessionId,
          err && err.message
        );
      }
    }
    console.log(
      `fulfillment: ${login || "(unknown login)"} set ${rawSessionId} ($0/no-PI) to ${status}`
    );
    return json({ success: true }, 200, origin, env);
  }

  let existingOrder = null;
  if (env.STATE_DB) {
    await ensureSchema(env.STATE_DB);
    existingOrder = await findOrderByPaymentIntent(env.STATE_DB, rawPaymentIntent);
    const resolvedSessionId =
      (existingOrder && existingOrder.session_id) ||
      (ORDER_SESSION_ID_RE.test(rawSessionId) ? rawSessionId : rawPaymentIntent);
    if (resolvedSessionId) {
      const activeHold = await findActiveChangeRequest(env.STATE_DB, resolvedSessionId);
      if (activeHold) {
        return buildHoldConflictResponse(activeHold, origin, env);
      }
    }
  }

  const params = new URLSearchParams();
  params.append("metadata[fulfillment_status]", status);
  // A shipped save without a link leaves whatever is already on the intent
  // alone (it may have been typed into the Stripe Dashboard).
  if (trackingUrl) params.append("metadata[tracking_url]", trackingUrl);
  params.append("metadata[shipped_at]", shippedAt);

  const updated = await stripePost(
    env,
    `/payment_intents/${encodeURIComponent(rawPaymentIntent)}`,
    params
  );

  if (!updated) {
    // stripePost internally logs the error
    return json({ error: "Failed to update Stripe PaymentIntent" }, 500, origin, env);
  }

  // Sync D1 right away so refreshing /admin/ never resurrects this order as
  // unfulfilled while waiting for the hourly ship-notice sweep. Non-fatal: the
  // sweep reconciles D1 from Stripe metadata if D1 has a transient blip.
  if (env.STATE_DB) {
    try {
      await mergeShipment(env.STATE_DB, {
        paymentIntent: rawPaymentIntent,
        status,
        trackingUrl: trackingUrl || null,
        shippedAt
      });
    } catch (err) {
      console.warn("fulfillment: Stripe updated but immediate D1 sync failed:", err && err.message);
    }
  }

  if (env.RESEND_API_KEY) {
    const updatedMeta =
      updated && updated.metadata && typeof updated.metadata === "object" ? updated.metadata : {};
    const intentForNotice = {
      ...(updated && typeof updated === "object" ? updated : {}),
      id: rawPaymentIntent,
      metadata: {
        ...updatedMeta,
        fulfillment_status: status,
        ...(trackingUrl ? { tracking_url: trackingUrl } : {}),
        shipped_at: shippedAt
      }
    };
    try {
      await emailShipNotice(intentForNotice, env, ctx, Date.now(), {
        skipMerge: true,
        d1Order: existingOrder
      });
    } catch (err) {
      console.warn(
        "fulfillment: milestone email failed (will retry on sweep):",
        rawPaymentIntent,
        err && err.message
      );
    }
  }

  // The audit trail: which GitHub account marked which order, and how.
  console.log(`fulfillment: ${login || "(unknown login)"} set ${rawPaymentIntent} to ${status}`);

  return json({ success: true }, 200, origin, env);
}

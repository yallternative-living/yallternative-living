const path = require("path");
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error("FAIL:", label);
  }
}

function makeD1(dbSync) {
  return {
    prepare(sql) {
      const stmt = dbSync.prepare(sql);
      return {
        bind(...args) {
          return {
            async run() {
              const info = stmt.run(...args);
              return { success: true, meta: { changes: info.changes } };
            },
            async all() {
              const results = stmt.all(...args);
              return { success: true, results };
            },
            async first() {
              const result = stmt.get(...args);
              return result || null;
            }
          };
        },
        async run() {
          const info = stmt.run();
          return { success: true, meta: { changes: info.changes } };
        },
        async all() {
          const results = stmt.all();
          return { success: true, results };
        },
        async first() {
          const result = stmt.get();
          return result || null;
        }
      };
    },
    exec(sql) {
      dbSync.exec(sql);
    }
  };
}

/**
 * A stand-in for the Workers Rate Limiting binding (`env.RATE_LIMITER`):
 * records every key it is asked about and denies once `denyAfter` checks
 * have been made, so a test can prove the counter runs on every request.
 */
function makeLimiter(denyAfter = Infinity) {
  const calls = [];
  return {
    calls,
    async limit({ key }) {
      calls.push(key);
      return { success: calls.length <= denyAfter };
    }
  };
}

function request(headers, body) {
  return {
    headers: new Map(headers || []),
    json: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer
  };
}

const ORIGIN = "https://example.com";
// A push-capable owner token, a signed-in stranger, and one GitHub rejects.
const OWNER_TOKEN = "gho_ownerTokenAAAAAAAAAAAAAAAAAAAAAAAA";
const STRANGER_TOKEN = "gho_strangerTokenAAAAAAAAAAAAAAAAAAAA";
const REVOKED_TOKEN = "gho_revokedTokenAAAAAAAAAAAAAAAAAAAAA";
// The owner's account, but a token minted with NO scopes -- what any "Sign in
// with GitHub" site holds. GitHub still reports push:true for the repo.
const NO_SCOPE_TOKEN = "gho_noScopeTokenAAAAAAAAAAAAAAAAAAAAA";
// A classic PAT scoped `repo`, issued by no OAuth app.
const PAT_TOKEN = "ghp_classicPatTokenAAAAAAAAAAAAAAAAAA";
// Fine-grained PATs -- how the owner actually signs in to the CMS. GitHub
// reports no scopes for them; `contentsWrite` is what the token itself may do.
const FG_WRITE_TOKEN = "github_pat_11AAAAAAA0fineGrainedWriteAAAAAAAAAAAAAAAA";
const FG_READ_TOKEN = "github_pat_11AAAAAAA0fineGrainedReadAAAAAAAAAAAAAAAAA";
const AUTH = [["Authorization", "Bearer " + OWNER_TOKEN]];
const STRANGER_AUTH = [["Authorization", "Bearer " + STRANGER_TOKEN]];

/**
 * What the GitHub stub knows about each token: whose it is, the scopes
 * GitHub reports for it, whether that account may push, and whether the
 * CMS's own OAuth app issued it. A token not listed here is one GitHub
 * refuses (401), like REVOKED_TOKEN.
 */
const TOKENS = {
  [OWNER_TOKEN]: { login: "shop-owner", scopes: "public_repo, read:user", push: true, app: true },
  [STRANGER_TOKEN]: { login: "stranger", scopes: "public_repo", push: false, app: true },
  [NO_SCOPE_TOKEN]: { login: "shop-owner", scopes: "", push: true, app: false },
  [PAT_TOKEN]: { login: "shop-owner", scopes: "repo", push: true, app: false },
  [FG_WRITE_TOKEN]: { login: "shop-owner", scopes: null, push: true, contentsWrite: true },
  [FG_READ_TOKEN]: { login: "shop-owner", scopes: null, push: true, contentsWrite: false }
};

/**
 * A fresh push-capable owner token. The Worker caches verdicts per token, so
 * a test that must reach the limiter or GitHub needs a token not seen yet.
 */
let freshCount = 0;
function freshOwnerToken(overrides) {
  freshCount++;
  const token = "gho_fresh" + String(freshCount).padStart(4, "0") + "A".repeat(28);
  TOKENS[token] = { ...TOKENS[OWNER_TOKEN], ...overrides };
  return token;
}

/** A well-formed token GitHub has never issued (401 at the first call). */
function unknownToken(i) {
  return "gho_unknown" + String(i).padStart(4, "0") + "A".repeat(28);
}

function bearer(token) {
  return [["Authorization", "Bearer " + token]];
}

function ghResponse(status, body, scopes) {
  const headers = { "Content-Type": "application/json" };
  if (scopes != null) headers["X-OAuth-Scopes"] = scopes;
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Stands in for api.github.com. Records each call so a test can prove the
 * Worker asked (or did not ask), and answers the three endpoints the Worker
 * uses: `GET /user` (login + the X-OAuth-Scopes header), `GET /repos/...`
 * (the account's `permissions`), and `POST /applications/{id}/token` (the
 * OAuth app check, answered only for the app credentials in
 * state.clientId / state.clientSecret and only for tokens that app issued).
 */
function installGitHubStub(state) {
  const realFetch = global.fetch;
  global.fetch = async (url, options) => {
    const href = String(url);
    if (!href.startsWith("https://api.github.com/")) return realFetch(url, options);
    state.calls.push({ url: href, options });
    if (state.fail) return ghResponse(state.fail, {});
    const auth = String((options && options.headers && options.headers.Authorization) || "");
    const route = href.slice("https://api.github.com".length);

    if (route.startsWith("/applications/")) {
      const expected = "Basic " + btoa(`${state.clientId}:${state.clientSecret}`);
      if (auth !== expected) return ghResponse(401, { message: "Bad credentials" });
      const info = TOKENS[JSON.parse(options.body).access_token];
      if (!info || !info.app) return ghResponse(404, { message: "Not Found" });
      // A 200 that is not GitHub's answer: an HTML page, or JSON with no
      // scopes list (red team, 2026-10-09).
      if (state.appNotJson) {
        return new Response("<html>upstream error</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" }
        });
      }
      if (state.appNoScopes) return ghResponse(200, { user: { login: info.login } });
      return ghResponse(200, {
        scopes: info.scopes
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        user: { login: info.login }
      });
    }

    const info = TOKENS[auth.replace(/^Bearer /, "")];
    if (!info) return ghResponse(401, { message: "Bad credentials" });
    if (route === "/user") {
      // `dropScopesHeader`: a 200 with no X-OAuth-Scopes header at all --
      // what a fine-grained token always gets, and a classic one never does.
      return ghResponse(200, { login: info.login }, state.dropScopesHeader ? null : info.scopes);
    }
    if (route.endsWith("/git/refs") && options.method === "POST") {
      // The write check. GitHub refuses a token without Contents write before
      // it reads the body; one with it fails on the all-zero SHA instead.
      if (state.probeFail === "rate") {
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "0" }
        });
      }
      if (state.probeFail === "secondary") {
        // GitHub's SECONDARY limit: a non-zero remaining count, Retry-After.
        return new Response(
          JSON.stringify({ message: "You have exceeded a secondary rate limit." }),
          {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "X-RateLimit-Remaining": "4321",
              "Retry-After": "60"
            }
          }
        );
      }
      /* Each rate-limit signal ON ITS OWN, so dropping any one of the three
         from probeContentsWrite() is caught: the two cases above always
         send two at once. */
      const neutral = { message: "Forbidden" };
      if (state.probeFail === "remaining-only") {
        return new Response(JSON.stringify(neutral), {
          status: 403,
          headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "0" }
        });
      }
      if (state.probeFail === "retry-after-only") {
        return new Response(JSON.stringify(neutral), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "X-RateLimit-Remaining": "4321",
            "Retry-After": "30"
          }
        });
      }
      if (state.probeFail === "message-only") {
        return new Response(JSON.stringify({ message: "API rate limit exceeded for user" }), {
          status: 403,
          headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "4321" }
        });
      }
      if (state.probeFail === "plain-403") {
        return new Response(JSON.stringify(neutral), {
          status: 403,
          headers: { "Content-Type": "application/json", "X-RateLimit-Remaining": "4321" }
        });
      }
      if (state.probeFail) return ghResponse(state.probeFail, {});
      // A classic token writes when its account may push (the scopes were
      // checked first) unless `contentsWrite` says otherwise -- an OAuth app
      // the organisation has not approved, say.
      const canWrite = info.contentsWrite !== undefined ? info.contentsWrite : info.push;
      return canWrite
        ? ghResponse(422, { message: "Object does not exist" })
        : ghResponse(403, { message: "Resource not accessible by personal access token" });
    }
    if (route.startsWith("/repos/")) {
      if (state.repoNotJson) {
        return new Response("<html>upstream error</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" }
        });
      }
      // `noPerms`: a 200 with no permissions object at all.
      return ghResponse(
        200,
        info.noPerms
          ? { name: "repo" }
          : { permissions: { admin: info.push, push: info.push, pull: true } }
      );
    }
    return ghResponse(404, { message: "Not Found" });
  };
  return () => {
    global.fetch = realFetch;
  };
}

async function main() {
  const { applyMigrations, resetSchemaMemo } = await import(
    "file://" + process.cwd() + "/workers/migrations-runner.js"
  );
  const {
    handleUnfulfilledOrders,
    handleFulfillOrder,
    ADMIN_AUTH_RATE_LIMIT,
    FULFILLMENT_STATUSES,
    KNOWN_TOKEN_MS,
    resetAuthMemo,
    sweepKnownTokens
  } = await import("file://" + process.cwd() + "/workers/routes/fulfillment.js");
  const { SHIPPED_STATUSES } = await import(
    "file://" + process.cwd() + "/workers/routes/ship-notice.js"
  );

  const db = makeD1(new DatabaseSync(":memory:"));
  const env = {
    STATE_DB: db,
    STRIPE_SECRET_KEY: "sk_test_mock",
    // A permissive counter, so the baseline env exercises the limiter path;
    // denying and absent counters are tested on their own below.
    RATE_LIMITER: makeLimiter()
  };

  resetSchemaMemo();
  await applyMigrations(env.STATE_DB);

  // Setup: mock an unfulfilled order
  await env.STATE_DB.prepare(
    "INSERT INTO order_signals (order_id, email, email_hash, placed_at) VALUES (?, ?, ?, ?)"
  )
    .bind("cs_test_mock", "mock@example.com", "mockhash", 1700000000)
    .run();

  await env.STATE_DB.prepare(
    "INSERT INTO orders (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(
      "cs_test_mock",
      "mockhash",
      "pi_3TestMock0000",
      1700000000,
      2000,
      "usd",
      "processing",
      "[]",
      1700000000
    )
    .run();

  /* ------------------------------------------------ constants */
  assert(
    Array.isArray(FULFILLMENT_STATUSES) &&
      FULFILLMENT_STATUSES.length === SHIPPED_STATUSES.length + 1 &&
      SHIPPED_STATUSES.every((v) => FULFILLMENT_STATUSES.includes(v)) &&
      FULFILLMENT_STATUSES.includes("ready_for_pickup") &&
      !FULFILLMENT_STATUSES.includes("processing"),
    "FULFILLMENT_STATUSES is SHIPPED_STATUSES plus ready_for_pickup (no revert to processing)"
  );

  /* ------------------------------------------------ GET /api/unfulfilled-orders: auth */
  const gh = { calls: [], fail: 0 };
  // Left installed for the whole run on purpose: the Stripe section below
  // captures this as its fall-through, so GitHub verification keeps working
  // there instead of depending on the token cache still being warm.
  installGitHubStub(gh);

  let unauthRes = await handleUnfulfilledOrders(request(), env, ORIGIN);
  assert(unauthRes.status === 401, "unfulfilled-orders rejects missing auth");
  assert(gh.calls.length === 0, "a missing token never reaches GitHub");

  // Anything that is not shaped like a GitHub token the CMS could hold is
  // refused locally, so a flood of junk costs no API calls. GitHub App
  // tokens are well-formed but nobody signs in to the CMS with one.
  for (const junk of [
    "wrong_password",
    "",
    "   ",
    "gho_short",
    "Basic gho_xxxx",
    "undefined",
    "ghu_userToServerTokenAAAAAAAAAAAAAAAAA",
    "ghs_installationTokenAAAAAAAAAAAAAAAAA",
    "github_pat_short"
  ]) {
    const res = await handleUnfulfilledOrders(
      request([["Authorization", "Bearer " + junk]]),
      env,
      ORIGIN
    );
    assert(res.status === 401, `a token of the wrong shape (${JSON.stringify(junk)}) is refused`);
  }
  assert(gh.calls.length === 0, "no wrongly shaped token reached GitHub");

  const revokedRes = await handleUnfulfilledOrders(
    request([["Authorization", "Bearer " + REVOKED_TOKEN]]),
    env,
    ORIGIN
  );
  assert(revokedRes.status === 401, "a token GitHub refuses (401) is refused");

  // The repo is public, so a stranger's token also gets a 200 from GitHub --
  // with push:false. That, not the status code, is the boundary.
  const strangerRes = await handleUnfulfilledOrders(request(STRANGER_AUTH), env, ORIGIN);
  assert(strangerRes.status === 403, "a signed-in stranger without push access gets 403");
  const strangerBody = await strangerRes.json();
  assert(typeof strangerBody.error === "string", "403 carries the usual {error} shape");

  // THE account-vs-token hole: the owner's account can push, but this token
  // was minted with no scopes (any "Sign in with GitHub" site holds one).
  // GitHub still reports push:true on the repo, so the scope decides.
  {
    gh.calls.length = 0;
    const res = await handleUnfulfilledOrders(request(bearer(NO_SCOPE_TOKEN)), env, ORIGIN);
    assert(res.status === 403, "an owner token without public_repo/repo scope is refused (403)");
    assert(
      gh.calls.length === 1 && gh.calls[0].url === "https://api.github.com/user",
      "a token without the scope is refused before the repository is even asked"
    );
  }
  {
    const res = await handleUnfulfilledOrders(request(bearer(PAT_TOKEN)), env, ORIGIN);
    assert(res.status === 200, "a classic PAT scoped `repo` on a push account is accepted");
  }

  /* ------------------------------------------------ fine-grained tokens */
  {
    // How the owner signs in to the CMS. No scopes to read, so the token is
    // asked whether it may write -- with a write that cannot succeed.
    gh.calls.length = 0;
    const res = await handleUnfulfilledOrders(request(bearer(FG_WRITE_TOKEN)), env, ORIGIN);
    assert(res.status === 200, "a fine-grained token that may write the repo is accepted");
    const probe = gh.calls.find((c) => c.url.endsWith("/git/refs"));
    assert(
      probe &&
        probe.url ===
          "https://api.github.com/repos/yallternative-living/yallternative-living/git/refs" &&
        probe.options.method === "POST",
      "a fine-grained token is checked with a write to the configured repo"
    );
    const sent = probe ? JSON.parse(probe.options.body) : {};
    assert(
      sent.sha === "0".repeat(40) && /^refs\/heads\//.test(sent.ref),
      "the write check points a branch at the all-zero SHA, so it can never create anything"
    );
    assert(
      gh.calls.map((c) => c.url.replace("https://api.github.com", "")).join(" ") ===
        "/user /repos/yallternative-living/yallternative-living " +
          "/repos/yallternative-living/yallternative-living/git/refs",
      "identity, then the account's push access, then the token's own write check"
    );
  }
  {
    // The account can push, but this token was made read-only (or for some
    // other repository): the same gap the scope check closes for classic tokens.
    gh.calls.length = 0;
    const res = await handleUnfulfilledOrders(request(bearer(FG_READ_TOKEN)), env, ORIGIN);
    assert(res.status === 403, "a fine-grained token that may not write is refused (403)");
    gh.calls.length = 0;
    await handleUnfulfilledOrders(request(bearer(FG_READ_TOKEN)), env, ORIGIN);
    assert(gh.calls.length === 0, "a refused fine-grained token is cached like any other");
  }
  {
    // A fine-grained token on an account without push never gets to the write.
    gh.calls.length = 0;
    const token = freshOwnerToken({ scopes: null, push: false, contentsWrite: true });
    const fg = "github_pat_" + token.slice(4);
    TOKENS[fg] = TOKENS[token];
    const res = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
    assert(res.status === 403, "a fine-grained token on an account without push gets 403");
    assert(
      !gh.calls.some((c) => c.url.endsWith("/git/refs")),
      "no write is attempted for an account that cannot push"
    );
  }
  {
    // GitHub failing to answer the write check is about us, not the token.
    for (const [fail, label] of [
      [500, "a 5xx"],
      ["rate", "a rate-limited 403"],
      ["secondary", "a secondary-rate-limit 403"]
    ]) {
      gh.probeFail = fail;
      const fg = "github_pat_" + freshOwnerToken().slice(4);
      TOKENS[fg] = { login: "shop-owner", scopes: null, push: true, contentsWrite: true };
      const res = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      assert(res.status === 503, `${label} from the write check answers 503, not 403`);
      gh.probeFail = 0;
      const again = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      assert(again.status === 200, `${label} from the write check is not cached`);
    }
  }

  {
    // A 200 from the repository check that is not JSON is GitHub failing to
    // answer -- not a five-minute refusal of the owner.
    gh.repoNotJson = true;
    const token = freshOwnerToken();
    const res = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(res.status === 503, "a non-JSON 200 from the repository check answers 503");
    gh.repoNotJson = false;
    const again = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(again.status === 200, "a non-JSON 200 from the repository check is not cached");
  }
  {
    // A classic token with the scope, on an account with push, that still
    // cannot write -- another OAuth app the organisation has not approved.
    const token = freshOwnerToken({ contentsWrite: false });
    const res = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(res.status === 403, "a classic token that cannot write is refused (write check)");
  }

  // Absent `permissions` must never be read as permission.
  {
    const token = freshOwnerToken({ noPerms: true });
    const res = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(res.status === 403, "a response with no permissions object is refused");
  }

  // GitHub itself unreachable is a 503 about us, not a verdict on the token.
  {
    gh.fail = 500;
    const token = freshOwnerToken();
    const res = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(res.status === 503, "GitHub being unreachable answers 503, not 200");
    gh.fail = 0;
    const again = await handleUnfulfilledOrders(request(bearer(token)), env, ORIGIN);
    assert(again.status === 200, "a 503 is never cached: the next request asks GitHub again");
  }

  // The verified token is cached: a second call asks GitHub nothing more.
  {
    gh.calls.length = 0;
    await handleUnfulfilledOrders(request(AUTH), env, ORIGIN);
    const afterFirst = gh.calls.length;
    await handleUnfulfilledOrders(request(AUTH), env, ORIGIN);
    assert(
      afterFirst === 3,
      "the first verification asks GitHub three times (/user, the repo, the write check)"
    );
    assert(
      gh.calls.length === 3,
      "a repeat request inside the cache window calls GitHub again 0 times"
    );
    assert(gh.calls[0].url === "https://api.github.com/user", "identity and scopes come first");
    const call = gh.calls[1];
    assert(
      call.url === "https://api.github.com/repos/yallternative-living/yallternative-living",
      "verification reads the configured repo"
    );
    assert(
      call.options.headers["User-Agent"] && call.options.headers.Accept,
      "the GitHub call sends a User-Agent (api.github.com rejects requests without one) and Accept"
    );
    assert(
      gh.calls.every((c) => c.options.headers.Authorization === "Bearer " + OWNER_TOKEN),
      "the caller's own token is what GitHub is asked about"
    );
  }

  // A rejected token is cached too, so a flood of the same bad token is cheap.
  {
    gh.calls.length = 0;
    await handleUnfulfilledOrders(request(STRANGER_AUTH), env, ORIGIN);
    await handleUnfulfilledOrders(request(STRANGER_AUTH), env, ORIGIN);
    assert(gh.calls.length === 0, "a repeated rejection is not re-asked");
  }

  // GITHUB_REPO is honoured, and a different repo is a different verdict.
  {
    gh.calls.length = 0;
    await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      { ...env, GITHUB_REPO: "someone/else" },
      ORIGIN
    );
    assert(
      gh.calls.length === 3 &&
        gh.calls[1].url.endsWith("/repos/someone/else") &&
        gh.calls[2].url.endsWith("/repos/someone/else/git/refs"),
      "GITHUB_REPO picks the repository that is checked"
    );
  }

  /* ------------------------------------------------ the CMS OAuth app pin */
  {
    gh.clientId = "Iv1.cmsapp";
    gh.clientSecret = "s3cret";
    const pinned = { ...env, GITHUB_CLIENT_ID: "Iv1.cmsapp", GITHUB_CLIENT_SECRET: "s3cret" };

    gh.calls.length = 0;
    const ownerRes = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      pinned,
      ORIGIN
    );
    assert(ownerRes.status === 200, "pinned: a token the CMS app issued is accepted");
    const appCall = gh.calls[0];
    assert(
      appCall.url === "https://api.github.com/applications/Iv1.cmsapp/token" &&
        appCall.options.method === "POST" &&
        appCall.options.headers.Authorization === "Basic " + btoa("Iv1.cmsapp:s3cret"),
      "pinned: the token is checked with POST /applications/{client_id}/token as the app"
    );
    assert(
      !gh.calls.some((c) => c.url.endsWith("/user")),
      "pinned: /user is not needed (the app check returns login and scopes)"
    );

    const otherApp = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken({ app: false }))),
      pinned,
      ORIGIN
    );
    assert(
      otherApp.status === 401,
      "pinned: another app's token is refused even with public_repo scope and push access"
    );
    const pat = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken({ app: false, scopes: "repo" }))),
      pinned,
      ORIGIN
    );
    assert(pat.status === 401, "pinned: a classic PAT (issued by no app) is refused");
    const noScope = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken({ scopes: "" }))),
      pinned,
      ORIGIN
    );
    assert(noScope.status === 403, "pinned: the app's own token still needs a push scope");

    gh.calls.length = 0;
    const wrongSecretToken = freshOwnerToken();
    const wrongSecret = await handleUnfulfilledOrders(
      request(bearer(wrongSecretToken)),
      { ...pinned, GITHUB_CLIENT_SECRET: "stale" },
      ORIGIN
    );
    assert(wrongSecret.status === 503, "pinned: wrong app credentials are our problem (503)");
    const afterFix = await handleUnfulfilledOrders(
      request(bearer(wrongSecretToken)),
      pinned,
      ORIGIN
    );
    assert(afterFix.status === 200, "pinned: a 503 from bad app credentials is not cached");

    gh.calls.length = 0;
    const halfConfigured = { ...env, GITHUB_CLIENT_ID: "Iv1.cmsapp" };
    const half = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      halfConfigured,
      ORIGIN
    );
    assert(half.status === 503, "an app id without its secret fails closed (503)");
    assert(gh.calls.length === 0, "half a configuration never asks GitHub");
  }

  let unfulfilledRes = await handleUnfulfilledOrders(request(AUTH), env, ORIGIN);
  assert(unfulfilledRes.status === 200, "unfulfilled-orders returns 200 with auth");
  let unfulfilledJson = await unfulfilledRes.json();
  assert(
    unfulfilledJson.orders && unfulfilledJson.orders.length === 1,
    "finds one processing order"
  );
  assert(
    unfulfilledJson.orders[0].email === "mock@example.com",
    "resolves email from order_signals"
  );
  assert(unfulfilledJson.orders[0].payment_intent === "pi_3TestMock0000", "returns payment intent");
  assert(
    Object.hasOwn(unfulfilledJson.orders[0], "order_note"),
    "unfulfilled-orders includes order_note column"
  );
  await env.STATE_DB.prepare("UPDATE orders SET order_note = ? WHERE session_id = ?")
    .bind("Leave by the fern on the porch", unfulfilledJson.orders[0].session_id)
    .run();
  const withNoteJson = await (await handleUnfulfilledOrders(request(AUTH), env, ORIGIN)).json();
  assert(
    withNoteJson.orders[0].order_note === "Leave by the fern on the porch",
    "unfulfilled-orders returns persisted order_note text"
  );

  /* ------------------------------------------------ rate limiting */
  {
    const limiter = makeLimiter(0); // deny every check
    const limitedEnv = { ...env, RATE_LIMITER: limiter };
    const res = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      limitedEnv,
      ORIGIN
    );
    assert(res.status === 429, "a token not yet verified gets 429 when the limiter denies");
    const body = await res.json();
    assert(
      typeof body.error === "string" && body.error.length > 0,
      "429 carries the usual {error} shape"
    );
    assert(
      limiter.calls.length === 1 && limiter.calls[0] === "admin-auth",
      "limiter key is the one global bucket"
    );

    const postRes = await handleFulfillOrder(
      request(bearer(freshOwnerToken()), { payment_intent: "pi_3TestMock0000", status: "shipped" }),
      limitedEnv,
      ORIGIN
    );
    assert(postRes.status === 429, "fulfill-order answers 429 when the limiter denies");
  }
  {
    // THE LOCKOUT: a full minute's bucket of junk used to leave the owner on
    // 429. Requests that cost nothing (no token, a malformed one, a verdict
    // already cached) are no longer counted, so they cannot spend it.
    const limiter = makeLimiter(ADMIN_AUTH_RATE_LIMIT.limit);
    const limitedEnv = { ...env, RATE_LIMITER: limiter };
    for (let i = 0; i < ADMIN_AUTH_RATE_LIMIT.limit * 2; i++) {
      const headers = i % 2 === 0 ? [] : [["Authorization", "Bearer nope"]];
      await handleUnfulfilledOrders(request(headers), limitedEnv, ORIGIN);
    }
    for (let i = 0; i < 5; i++) {
      await handleUnfulfilledOrders(request(STRANGER_AUTH), limitedEnv, ORIGIN);
    }
    assert(limiter.calls.length === 0, "junk and cached refusals never touch the limiter");
    const owner = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      limitedEnv,
      ORIGIN
    );
    assert(owner.status === 200, "after a flood of free junk the owner still gets in");
    assert(limiter.calls.length === 1, "only the request that reached GitHub was counted");

    // What is left (see the file header): well-formed fake tokens each cost
    // a GitHub round trip and ARE counted, so they can fill the bucket...
    for (let i = 1; i < ADMIN_AUTH_RATE_LIMIT.limit; i++) {
      await handleUnfulfilledOrders(request(bearer(unknownToken(i))), limitedEnv, ORIGIN);
    }
    const coldOwner = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      limitedEnv,
      ORIGIN
    );
    assert(coldOwner.status === 429, "a full bucket still refuses an unverified token");
    // ...but an owner already verified in this isolate is served from cache.
    const warmOwner = await handleUnfulfilledOrders(request(AUTH), limitedEnv, ORIGIN);
    assert(warmOwner.status === 200, "a full bucket does not lock out a cached owner");
  }
  {
    // THE LOCKOUT, second form (red team, 2026-10-08): 30 well-formed fake
    // tokens a minute hold the global bucket for as long as they keep coming,
    // and the owner's cache entry lasts one minute in one isolate. A token
    // GitHub said yes to before -- in ANY isolate, so remembered in D1 -- is
    // counted in a bucket of its own once the global one is full.
    const crypto = require("crypto");
    const digest = (t) => crypto.createHash("sha256").update(t).digest("hex");
    const calls = [];
    const floodedLimiter = {
      calls,
      async limit({ key }) {
        calls.push(key);
        return { success: key !== "admin-auth" };
      }
    };
    const floodedEnv = { ...env, RATE_LIMITER: floodedLimiter };

    // Verified in another isolate: the row is there, this isolate's cache is
    // not. This isolate sees another's yes when it next reloads its set of
    // remembered tokens -- at most a minute later; the reset stands in for
    // that minute.
    const remembered = freshOwnerToken();
    await env.STATE_DB.prepare("INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?)")
      .bind("admin-known:" + digest(remembered), Date.now())
      .run();
    resetAuthMemo("known");
    const owner = await handleUnfulfilledOrders(request(bearer(remembered)), floodedEnv, ORIGIN);
    assert(
      owner.status === 200,
      "a flooded bucket does not lock out a token GitHub verified before"
    );
    assert(
      calls.length === 2 &&
        calls[0] === "admin-auth" &&
        calls[1] === "admin-auth-known:" + digest(remembered),
      "the remembered token is counted in its own bucket, keyed by its digest"
    );

    const stranger = await handleUnfulfilledOrders(
      request(bearer(unknownToken(900))),
      floodedEnv,
      ORIGIN
    );
    assert(stranger.status === 429, "a flooded bucket still refuses a token never verified");

    const stale = freshOwnerToken();
    await env.STATE_DB.prepare("INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?)")
      .bind("admin-known:" + digest(stale), Date.now() - 91 * 24 * 60 * 60 * 1000)
      .run();
    resetAuthMemo("known");
    const staleRes = await handleUnfulfilledOrders(request(bearer(stale)), floodedEnv, ORIGIN);
    assert(staleRes.status === 429, "a yes older than KNOWN_TOKEN_MS is not honoured");

    // Any successful verification is remembered...
    const fresh = freshOwnerToken();
    await handleUnfulfilledOrders(request(bearer(fresh)), env, ORIGIN);
    const row = await env.STATE_DB.prepare("SELECT job FROM job_state WHERE job = ?")
      .bind("admin-known:" + digest(fresh))
      .first();
    assert(row !== null, "a verified token is remembered by its digest");
    const leaked = await env.STATE_DB.prepare("SELECT job FROM job_state WHERE job LIKE ?")
      .bind("%" + fresh + "%")
      .first();
    assert(leaked === null, "the token itself is never written to D1");

    // ...and a token GitHub now refuses is forgotten at once.
    const revoked = freshOwnerToken();
    await env.STATE_DB.prepare("INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?)")
      .bind("admin-known:" + digest(revoked), Date.now())
      .run();
    resetAuthMemo("known");
    delete TOKENS[revoked];
    const revokedRes = await handleUnfulfilledOrders(request(bearer(revoked)), floodedEnv, ORIGIN);
    assert(revokedRes.status === 401, "a remembered token GitHub refuses is still refused");
    const gone = await env.STATE_DB.prepare("SELECT job FROM job_state WHERE job = ?")
      .bind("admin-known:" + digest(revoked))
      .first();
    assert(gone === null, "a refused token loses its remembered row");
  }
  /* ==================================================================
     Red team, 2026-10-09: the remembered-token path, assertion by
     assertion -- each of these was a change to fulfillment.js the suite
     above let through (mutation testing), plus findings A7, A9 and A10.
     ================================================================== */
  {
    const crypto = require("crypto");
    const digest = (t) => crypto.createHash("sha256").update(t).digest("hex");
    const rowOf = (t) =>
      env.STATE_DB.prepare("SELECT job, value, updated_at FROM job_state WHERE job = ?")
        .bind("admin-known:" + digest(t))
        .first();
    const remember = async (t, at = Date.now()) => {
      await env.STATE_DB.prepare(
        "INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?) " +
          "ON CONFLICT(job) DO UPDATE SET updated_at = excluded.updated_at"
      )
        .bind("admin-known:" + digest(t), at)
        .run();
      resetAuthMemo("known"); // another isolate's yes, seen after this one's next reload
    };
    /** Global bucket full; each remembered token's own bucket per `ownOk`. */
    const flooded = (ownOk = () => true) => {
      const calls = [];
      return {
        calls,
        env: {
          ...env,
          RATE_LIMITER: {
            async limit({ key }) {
              calls.push(key);
              return { success: key === "admin-auth" ? false : ownOk(key) };
            }
          }
        }
      };
    };

    /* A8: a remembered token GitHub now answers 403 (the account lost push)
       is forgotten like a 401 -- and so loses its own bucket. */
    {
      const t = freshOwnerToken();
      await remember(t);
      TOKENS[t] = { ...TOKENS[t], push: false };
      const f = flooded();
      const res = await handleUnfulfilledOrders(request(bearer(t)), f.env, ORIGIN);
      assert(res.status === 403, "a remembered token that lost push is refused (403)");
      assert((await rowOf(t)) === null, "...and a 403 forgets the remembered row, like a 401");
      resetAuthMemo("verdicts");
      const again = await handleUnfulfilledOrders(request(bearer(t)), f.env, ORIGIN);
      assert(again.status === 429, "...so in the next flood it waits like any unknown token");
    }

    /* A8: the remembered token's OWN bucket is enforced. */
    {
      const t = freshOwnerToken();
      await remember(t);
      gh.calls.length = 0;
      const f = flooded(() => false);
      const res = await handleUnfulfilledOrders(request(bearer(t)), f.env, ORIGIN);
      assert(res.status === 429, "a remembered token whose own bucket is full gets 429");
      assert(
        f.calls.length === 2 && f.calls[1] === "admin-auth-known:" + digest(t),
        "...after asking its own bucket"
      );
      assert(gh.calls.length === 0, "...and GitHub is never asked");
    }

    /* A8: every use renews the remembered row (ON CONFLICT ... DO UPDATE). */
    {
      const t = freshOwnerToken();
      const old = Date.now() - 80 * 24 * 60 * 60 * 1000;
      await remember(t, old);
      const before = Date.now();
      const res = await handleUnfulfilledOrders(request(bearer(t)), env, ORIGIN);
      assert(res.status === 200, "an 80-day-old remembered token verifies again");
      const row = await rowOf(t);
      assert(
        row && Number(row.updated_at) >= before,
        "...and the yes renews its remembered row (updated_at moves to now)"
      );
    }

    /* A8: a 503 is about GitHub, not the token: never remembered. */
    {
      const t = freshOwnerToken();
      gh.fail = 500;
      const res = await handleUnfulfilledOrders(request(bearer(t)), env, ORIGIN);
      gh.fail = 0;
      assert(res.status === 503, "GitHub down: 503");
      assert((await rowOf(t)) === null, "...and a 503 is never remembered as a yes");
    }

    /* A8: each rate-limit signal on its own makes the write check a 503;
       none of them is a refusal of the token. */
    for (const [fail, label] of [
      ["remaining-only", "X-RateLimit-Remaining: 0 alone"],
      ["retry-after-only", "Retry-After alone"],
      ["message-only", "a 'rate limit' message alone"]
    ]) {
      gh.probeFail = fail;
      const fg = "github_pat_" + freshOwnerToken().slice(4);
      TOKENS[fg] = { login: "shop-owner", scopes: null, push: true, contentsWrite: true };
      const res = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      gh.probeFail = 0;
      assert(res.status === 503, `write check, ${label}: 503, not a refusal`);
      const again = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      assert(again.status === 200, `write check, ${label}: not cached`);
    }
    {
      gh.probeFail = "plain-403";
      const fg = "github_pat_" + freshOwnerToken().slice(4);
      TOKENS[fg] = { login: "shop-owner", scopes: null, push: true, contentsWrite: true };
      const res = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      gh.probeFail = 0;
      assert(res.status === 403, "write check, a 403 with none of the signals: a refusal (403)");
    }

    /* A8: the token itself is in NO column of job_state. */
    {
      const t = freshOwnerToken();
      const res = await handleUnfulfilledOrders(request(bearer(t)), env, ORIGIN);
      assert(res.status === 200, "a fresh token verifies");
      const all = await env.STATE_DB.prepare("SELECT * FROM job_state").all();
      const dump = JSON.stringify(all.results);
      assert(all.results.length > 0 && dump.includes(digest(t)), "...and is remembered");
      assert(!dump.includes(t), "...by digest only: the raw token is in no column of job_state");
    }

    /* A7: a classic token's /user 200 without X-OAuth-Scopes is GitHub not
       answering properly: 503, not cached, and not a reason to forget. */
    {
      const t = freshOwnerToken();
      await remember(t);
      gh.dropScopesHeader = true;
      const res = await handleUnfulfilledOrders(request(bearer(t)), env, ORIGIN);
      gh.dropScopesHeader = false;
      assert(res.status === 503, "/user without X-OAuth-Scopes for a classic token: 503, not 403");
      assert((await rowOf(t)) !== null, "...the remembered row is kept");
      const again = await handleUnfulfilledOrders(request(bearer(t)), env, ORIGIN);
      assert(again.status === 200, "...and nothing was cached: the next request gets in");

      const fg = "github_pat_" + freshOwnerToken().slice(4);
      TOKENS[fg] = { login: "shop-owner", scopes: null, push: true, contentsWrite: true };
      gh.dropScopesHeader = true;
      const fgRes = await handleUnfulfilledOrders(request(bearer(fg)), env, ORIGIN);
      gh.dropScopesHeader = false;
      assert(fgRes.status === 200, "...while a fine-grained token, which never gets one, is fine");
    }

    /* A7: the pinned app check answering 200 without GitHub's JSON. */
    {
      gh.clientId = "Iv1.cmsapp";
      gh.clientSecret = "s3cret";
      const pinned = { ...env, GITHUB_CLIENT_ID: "Iv1.cmsapp", GITHUB_CLIENT_SECRET: "s3cret" };
      for (const [knob, label] of [
        ["appNotJson", "a non-JSON 200"],
        ["appNoScopes", "a 200 with no scopes list"]
      ]) {
        const t = freshOwnerToken();
        await remember(t);
        gh[knob] = true;
        const res = await handleUnfulfilledOrders(request(bearer(t)), pinned, ORIGIN);
        gh[knob] = false;
        assert(res.status === 503, `pinned: ${label} from the app check is a 503, not a 403`);
        assert((await rowOf(t)) !== null, `pinned: ${label} does not forget the remembered row`);
        const again = await handleUnfulfilledOrders(request(bearer(t)), pinned, ORIGIN);
        assert(again.status === 200, `pinned: ${label} is not cached as a refusal`);
      }
    }

    /* A9: during a flood, refused fake tokens cost ONE D1 read a minute,
       not one each; this isolate's own yes and no take effect at once. */
    {
      resetAuthMemo();
      const reads = [];
      const counting = {
        prepare(sql) {
          if (/^\s*SELECT/i.test(sql) && /job_state/.test(sql)) reads.push(sql);
          return env.STATE_DB.prepare(sql);
        }
      };
      const f = flooded();
      const floodEnv = { ...f.env, STATE_DB: counting };
      const owner = freshOwnerToken();
      await remember(owner);
      let refused = 0;
      for (let i = 0; i < 40; i++) {
        const res = await handleUnfulfilledOrders(
          request(bearer(unknownToken(2000 + i))),
          floodEnv,
          ORIGIN
        );
        if (res.status === 429) refused++;
      }
      assert(refused === 40, "a flood of 40 fake tokens is refused (429)");
      assert(reads.length === 1, `...for ONE read of the remembered tokens (got ${reads.length})`);
      const ownerRes = await handleUnfulfilledOrders(request(bearer(owner)), floodEnv, ORIGIN);
      assert(ownerRes.status === 200, "...and the remembered owner still gets in");
      assert(reads.length === 1, "...from memory, with no further read");

      // A yes heard in THIS isolate counts at once, before any reload.
      const fresh = freshOwnerToken();
      const ok = await handleUnfulfilledOrders(
        request(bearer(fresh)),
        { ...env, STATE_DB: counting },
        ORIGIN
      );
      assert(ok.status === 200, "a new sign-in verifies outside the flood");
      resetAuthMemo("verdicts");
      const known = await handleUnfulfilledOrders(request(bearer(fresh)), floodEnv, ORIGIN);
      assert(known.status === 200, "...and is known in the flood straight away");
      assert(reads.length === 1, "...without reloading the set");

      // A refusal heard in THIS isolate takes the token out at once.
      TOKENS[fresh] = { ...TOKENS[fresh], push: false };
      resetAuthMemo("verdicts");
      const lost = await handleUnfulfilledOrders(request(bearer(fresh)), floodEnv, ORIGIN);
      assert(lost.status === 403, "the same token, now without push, is refused");
      resetAuthMemo("verdicts");
      gh.calls.length = 0;
      const out = await handleUnfulfilledOrders(request(bearer(fresh)), floodEnv, ORIGIN);
      assert(out.status === 429, "...and is out of the set at once: the flood refuses it");
      assert(gh.calls.length === 0 && reads.length === 1, "...with no GitHub call and no read");
      resetAuthMemo();
    }

    /* A10: rows older than KNOWN_TOKEN_MS are deleted, by the sweep and by
       the hourly cron that runs it; nothing else in job_state is. */
    {
      assert(typeof sweepKnownTokens === "function", "sweepKnownTokens is exported");
      const now = Date.now();
      const { makeD1: makeEmulatedD1 } = require("./lib/d1-emulator.js");
      const { applyMigrations, resetSchemaMemo } = await import(
        "file://" + process.cwd() + "/workers/migrations-runner.js"
      );
      resetSchemaMemo();
      const db = makeEmulatedD1(new DatabaseSync(":memory:"));
      await applyMigrations(db);
      const put = (job, at) =>
        db
          .prepare("INSERT INTO job_state (job, value, updated_at) VALUES (?, '1', ?)")
          .bind(job, at)
          .run();
      const seed = async () => {
        await put("admin-known:" + "a".repeat(64), now - KNOWN_TOKEN_MS - 1000);
        await put("admin-known:" + "b".repeat(64), now - 24 * 60 * 60 * 1000);
        await put("ship-notice:cursor", now - 400 * 24 * 60 * 60 * 1000);
      };
      const jobs = async () =>
        (await db.prepare("SELECT job FROM job_state ORDER BY job").all()).results.map(
          (r) => r.job
        );
      await seed();
      assert(
        (await sweepKnownTokens(db, now)) === 1,
        "the sweep deletes the one expired remembered row"
      );
      const kept = JSON.stringify(["admin-known:" + "b".repeat(64), "ship-notice:cursor"]);
      assert(
        JSON.stringify(await jobs()) === kept,
        "...keeping the fresh one and every other job's row, however old"
      );

      await db.prepare("DELETE FROM job_state").run();
      await seed();
      const workerModule = await import("file://" + path.join(ROOT, "workers/checkout.js"));
      const worker = workerModule.default || workerModule;
      const pending = [];
      const realFetch = global.fetch;
      const quiet = { log: console.log, warn: console.warn, error: console.error };
      global.fetch = async () => new Response("{}", { status: 404 });
      console.log = console.warn = console.error = () => {};
      try {
        await worker.scheduled(
          { scheduledTime: now },
          { STATE_DB: db },
          { waitUntil: (p) => pending.push(p) }
        );
        await Promise.all(pending);
      } finally {
        global.fetch = realFetch;
        Object.assign(console, quiet);
      }
      assert(pending.length > 0, "the hourly cron ran");
      const afterCron = await jobs();
      assert(
        JSON.stringify(
          afterCron.filter((j) => j !== "retention-sweeps" && j !== "birthday-club")
        ) === kept,
        "...and its known-token sweep deleted the expired remembered row"
      );
      assert(
        afterCron.includes("retention-sweeps"),
        "...and recorded the daily retention-sweeps gate marker"
      );
    }
  }
  {
    // The bucket must not be pickable by the caller: on the workers.dev
    // hostname a client sets X-Forwarded-For freely (routes/http.js), so a
    // per-IP key would hand a guesser a fresh budget per header value.
    const hdrLimiter = makeLimiter();
    const spoofs = [
      [["X-Forwarded-For", "198.51.100.7"]],
      [["X-Forwarded-For", "203.0.113.9, 198.51.100.7"]],
      [["CF-Connecting-IP", "192.0.2.4"]],
      [
        ["CF-Connecting-IP", "192.0.2.4"],
        ["X-Forwarded-For", "10.0.0.1, 192.0.2.4"]
      ]
    ];
    for (const extra of spoofs) {
      await handleUnfulfilledOrders(
        request([...bearer(freshOwnerToken()), ...extra]),
        { ...env, RATE_LIMITER: hdrLimiter },
        ORIGIN
      );
    }
    assert(
      hdrLimiter.calls.length === spoofs.length &&
        hdrLimiter.calls.every((k) => k === "admin-auth"),
      "limiter key ignores X-Forwarded-For and CF-Connecting-IP entirely"
    );
  }
  {
    // Fails OPEN: the credential is a GitHub token, not a guessable secret,
    // so a counter outage must not lock the owner out of shipping.
    // The GitHub check still decides, so an outage is not a way in.
    const noLimiterEnv = { ...env };
    delete noLimiterEnv.RATE_LIMITER;
    const res = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      noLimiterEnv,
      ORIGIN
    );
    assert(res.status === 200, "no rate-limit backend still serves the owner (fail open)");
    const strangerNoLimiter = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken({ push: false }))),
      noLimiterEnv,
      ORIGIN
    );
    assert(
      strangerNoLimiter.status === 403,
      "failing open on the limiter does not admit a caller without push access"
    );
    const anonNoLimiter = await handleUnfulfilledOrders(request(), noLimiterEnv, ORIGIN);
    assert(anonNoLimiter.status === 401, "failing open on the limiter still needs a token");
    // A Durable Object counter that throws is the same case.
    const brokenDoEnv = {
      ...noLimiterEnv,
      RATE_LIMIT_COUNTER: {
        idFromName: (n) => n,
        get: () => ({
          fetch: async () => {
            throw new Error("object reset");
          }
        })
      }
    };
    const errRes = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      brokenDoEnv,
      ORIGIN
    );
    assert(errRes.status === 200, "a counter that throws does not block the owner");
  }

  /* ------------------------------------------------ POST /api/fulfill-order */
  let stripeCalls = [];
  const ogFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (String(url).includes("api.stripe.com")) {
      stripeCalls.push({ url: String(url), options });
      return { ok: true, json: async () => ({ id: "pi_3TestMock0000" }) };
    }
    return ogFetch(url, options);
  };

  async function expectClientError(body, label) {
    const before = stripeCalls.length;
    let status;
    try {
      const res = await handleFulfillOrder(request(AUTH, body), env, ORIGIN);
      status = res.status;
    } catch (err) {
      status =
        err && err.name === "ClientError" ? err.status || 400 : `threw ${err && err.message}`;
    }
    assert(status === 400, `${label} -> 400 (got ${status})`);
    assert(stripeCalls.length === before, `${label}: Stripe never called`);
  }

  try {
    const goodBody = {
      payment_intent: "pi_3TestMock0000",
      tracking_url: "https://track.it/123",
      status: "shipped"
    };

    // Auth on the POST
    let unauthFulfillRes = await handleFulfillOrder(request([], goodBody), env, ORIGIN);
    assert(unauthFulfillRes.status === 401, "fulfill-order rejects missing auth");
    const strangerPost = await handleFulfillOrder(
      request([["Authorization", "Bearer " + STRANGER_TOKEN]], goodBody),
      env,
      ORIGIN
    );
    assert(
      strangerPost.status === 403,
      "fulfill-order refuses a signed-in stranger without push access"
    );
    const noAuthPost = await handleFulfillOrder(request([], goodBody), env, ORIGIN);
    assert(noAuthPost.status === 401, "fulfill-order refuses a request with no token");
    assert(stripeCalls.length === 0, "no Stripe call before auth passes");

    // Validation
    await expectClientError(
      { ...goodBody, payment_intent: "pi_x/cancel" },
      'payment_intent "pi_x/cancel"'
    );
    await expectClientError(
      { ...goodBody, payment_intent: "../refunds" },
      'payment_intent "../refunds"'
    );
    await expectClientError({ ...goodBody, payment_intent: "" }, "empty payment_intent");
    await expectClientError({ ...goodBody, payment_intent: 42 }, "non-string payment_intent");
    await expectClientError(
      { ...goodBody, tracking_url: "javascript:alert(1)" },
      'tracking_url "javascript:alert(1)"'
    );
    await expectClientError(
      { ...goodBody, tracking_url: "not a url" },
      "tracking_url that is not a URL"
    );
    await expectClientError(
      { ...goodBody, tracking_url: "https://track.it/" + "a".repeat(500) },
      "tracking_url over 500 characters"
    );
    await expectClientError({ ...goodBody, status: "hacked" }, 'status "hacked"');
    await expectClientError({ ...goodBody, status: "refunded" }, 'status "refunded"');

    // A non-object body must not blow up in the handler
    {
      let status = null;
      try {
        status = (await handleFulfillOrder(request(AUTH, "just a string"), env, ORIGIN)).status;
      } catch (err) {
        status = err && err.name === "ClientError" ? 400 : `threw ${err && err.message}`;
      }
      assert(status === 400, `string JSON body -> 400 (got ${status})`);
    }
    {
      let status = null;
      try {
        const broken = {
          headers: new Map(AUTH),
          json: async () => {
            throw new SyntaxError("bad");
          },
          arrayBuffer: async () => new TextEncoder().encode("{bad").buffer
        };
        status = (await handleFulfillOrder(broken, env, ORIGIN)).status;
      } catch (err) {
        status = err && err.name === "ClientError" ? 400 : `threw ${err && err.message}`;
      }
      assert(status === 400, `malformed JSON -> 400 (got ${status})`);
    }
    assert(stripeCalls.length === 0, "no Stripe call for any rejected body");

    // The happy path, and the audit line naming who marked it.
    const logged = [];
    const realLog = console.log;
    console.log = (...args) => logged.push(args.join(" "));
    let fulfillRes;
    try {
      fulfillRes = await handleFulfillOrder(request(AUTH, goodBody), env, ORIGIN);
    } finally {
      console.log = realLog;
    }
    assert(fulfillRes.status === 200, "fulfill-order returns 200 with auth");
    assert(
      logged.some((l) => l.includes("shop-owner") && l.includes("pi_3TestMock0000 to shipped")),
      "a fulfilment is logged with the GitHub login that made it"
    );

    assert(stripeCalls.length === 1, "stripePost was called");
    assert(
      stripeCalls[0].url.endsWith("/payment_intents/pi_3TestMock0000"),
      "called correct Stripe URL"
    );
    const sentBody = stripeCalls[0].options.body;
    assert(sentBody.includes("metadata%5Bfulfillment_status%5D=shipped"), "sent status correctly");
    assert(
      sentBody.includes("metadata%5Btracking_url%5D=https%3A%2F%2Ftrack.it%2F123"),
      "sent tracking url correctly"
    );
    assert(
      /metadata%5Bshipped_at%5D=\d{4}-\d{2}-\d{2}/.test(sentBody),
      "sent shipped_at as YYYY-MM-DD"
    );

    // Immediate D1 sync (red-team P0 #1): fulfilling immediately updates D1 so
    // refreshing /admin/ never resurrects the shipped order until the hourly sweep.
    {
      await db
        .prepare(
          `INSERT OR REPLACE INTO orders
             (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at)
           VALUES ('cs_sync_test', 'hash_sync', 'pi_3SyncNow0001', 1764200000000, 2500, 'usd', 'processing', '[]', 1764200000000)`
        )
        .run();
      const syncRes = await handleFulfillOrder(
        request(AUTH, {
          payment_intent: "pi_3SyncNow0001",
          tracking_url: "https://tools.usps.com/go/sync1",
          status: "shipped"
        }),
        env,
        ORIGIN
      );
      assert(syncRes.status === 200, "fulfill-order with matching D1 row returns 200");
      const syncedRow = await db
        .prepare("SELECT status, tracking_url FROM orders WHERE session_id = 'cs_sync_test'")
        .first();
      assert(
        syncedRow &&
          syncedRow.status === "shipped" &&
          syncedRow.tracking_url === "https://tools.usps.com/go/sync1",
        "handleFulfillOrder syncs status and tracking_url to D1 immediately (no 59-min ghost order)"
      );
      const afterList = await (await handleUnfulfilledOrders(request(AUTH), env, ORIGIN)).json();
      assert(
        !afterList.orders.some((o) => o.session_id === "cs_sync_test"),
        "shipped order vanishes immediately from GET /api/unfulfilled-orders"
      );
    }

    // $0 / 100%-gift-card-paid orders have payment_intent = NULL (red-team P0 #3):
    // allow fulfilling by session_id ONLY when payment_intent IS NULL in D1.
    {
      await db
        .prepare(
          `INSERT OR REPLACE INTO orders
             (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at)
           VALUES ('cs_zero_gc_order', 'hash_gc', NULL, 1764200000000, 0, 'usd', 'processing', '[]', 1764200000000)`
        )
        .run();
      const beforeStripe = stripeCalls.length;
      const zeroRes = await handleFulfillOrder(
        request(AUTH, {
          session_id: "cs_zero_gc_order",
          tracking_url: "https://tools.usps.com/go/gc0",
          status: "fulfilled"
        }),
        env,
        ORIGIN
      );
      assert(
        zeroRes.status === 200,
        "$0 order without payment_intent fulfills cleanly by session_id"
      );
      assert(stripeCalls.length === beforeStripe, "$0 session_id fallback does not call Stripe");
      const gcRow = await db
        .prepare("SELECT status, tracking_url FROM orders WHERE session_id = 'cs_zero_gc_order'")
        .first();
      assert(
        gcRow &&
          gcRow.status === "fulfilled" &&
          gcRow.tracking_url === "https://tools.usps.com/go/gc0",
        "$0 order row updated in D1"
      );

      // An order that DOES have a payment_intent cannot bypass Stripe via session_id.
      await db
        .prepare(
          `INSERT OR REPLACE INTO orders
             (session_id, email_hash, payment_intent, created, amount_total, currency, status, line_items_json, updated_at)
           VALUES ('cs_has_pi_order', 'hash_pi', 'pi_3MustUsePi', 1764200000000, 3000, 'usd', 'processing', '[]', 1764200000000)`
        )
        .run();
      await expectClientError(
        { session_id: "cs_has_pi_order", status: "shipped" },
        "session_id fallback refused when order has a real payment_intent"
      );
    }

    // The id is encoded on its way into the path (a regex-valid id never
    // needs it, but the precedent in stripe.js deleteCoupon is kept).
    stripeCalls = [];
    let upperRes = await handleFulfillOrder(
      request(AUTH, { payment_intent: "pi_3Abc9XyZ", status: "DELIVERED" }),
      env,
      ORIGIN
    );
    assert(upperRes.status === 200, "status is case-insensitive");
    assert(
      stripeCalls[0].url.endsWith("/payment_intents/" + encodeURIComponent("pi_3Abc9XyZ")),
      "path is encoded"
    );
    assert(
      stripeCalls[0].options.body.includes("metadata%5Bfulfillment_status%5D=delivered"),
      "status lower-cased"
    );
    assert(
      !stripeCalls[0].options.body.includes("tracking_url"),
      "no tracking_url key sent when none given"
    );

    // "processing" is not a fulfilment the dashboard may write: undoing a
    // shipment happens in the Stripe Dashboard. Refused before Stripe is called.
    stripeCalls = [];
    const revertRes = await handleFulfillOrder(
      request(AUTH, { payment_intent: "pi_3TestMock0000", status: "processing" }),
      env,
      ORIGIN
    ).catch((err) => ({ status: err.status || 400, clientError: true, message: err.message }));
    assert(
      revertRes.status === 400 && revertRes.clientError,
      "status processing is refused with a ClientError"
    );
    assert(stripeCalls.length === 0, "a refused status never reaches Stripe");

    // Stripe refusing the write is a 500, not a success.
    global.fetch = async (url) => {
      if (String(url).includes("api.stripe.com")) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { message: "No such payment_intent" } })
        };
      }
      return ogFetch(url);
    };
    let refusedRes = await handleFulfillOrder(request(AUTH, goodBody), env, ORIGIN);
    assert(refusedRes.status === 500, "a Stripe refusal answers 500");
  } finally {
    global.fetch = ogFetch;
  }

  /* ------------------------------------------------ the dashboard page vs the /admin/* CSP */
  const adminHtml = fs.readFileSync(path.join(ROOT, "admin", "index.html"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "admin", "fulfillment.html"), "utf8");
  const pageScript = fs.readFileSync(path.join(ROOT, "admin", "fulfillment.js"), "utf8");
  const sessionScript = fs.readFileSync(path.join(ROOT, "admin", "admin-session.js"), "utf8");
  const headers = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");

  assert(
    adminHtml.length > 0 && html.length > 0 && pageScript.length > 0 && sessionScript.length > 0,
    "admin/index.html, admin/fulfillment.html, admin/fulfillment.js and admin/admin-session.js exist"
  );
  const adminInlineScripts =
    adminHtml.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
  assert(
    adminInlineScripts.length === 0,
    "admin/index.html has no inline <script> body (the /admin/* CSP would block it)"
  );
  assert(
    /<script\s+src="fulfillment\.js"\s+defer><\/script>/.test(adminHtml) &&
      /id="fulfillment-workspace"/.test(adminHtml) &&
      /id="fulfillment-toggle"/.test(adminHtml),
    "admin/index.html integrates the Orders & Fulfillment workspace and loads fulfillment.js"
  );
  assert(
    !/<[^>]*\son[a-z]+\s*=/i.test(adminHtml) && !/sessionStorage|localStorage/.test(adminHtml),
    "admin/index.html has no inline on*= handlers and never touches web storage"
  );
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
  assert(
    inlineScripts.length === 0,
    "fulfillment.html has no inline <script> body (the /admin/* CSP would block it)"
  );
  assert(
    /<script\s+src="fulfillment\.js"\s+defer><\/script>/.test(html),
    "fulfillment.html loads fulfillment.js"
  );
  assert(
    /data-fulfillment-redirect="true"/.test(html) &&
      /href="\/admin\/\?panel=fulfillment"/.test(html) &&
      !/http-equiv=["']refresh["']/i.test(html),
    "fulfillment.html redirects into unified /admin/?panel=fulfillment without meta-refresh"
  );
  assert(
    !/<[^>]*\son[a-z]+\s*=/i.test(html),
    "fulfillment.html has no inline on*= handler attributes"
  );
  assert(
    !/<script\s+src="(https?:)?\/\//i.test(html),
    "fulfillment.html loads no cross-origin scripts"
  );
  const adminCsp =
    (headers.split("/admin/*")[1] || "")
      .split("\n")
      .find((l) => /^\s*Content-Security-Policy:\s*/.test(l)) || "";
  assert(
    /script-src 'self'/.test(adminCsp),
    "/admin/* CSP allows same-origin scripts (fulfillment.js)"
  );
  assert(
    /style-src [^;]*'unsafe-inline'/.test(adminCsp),
    "/admin/* CSP allows the page's inline <style>"
  );
  assert(
    /connect-src [^;]*'self'/.test(adminCsp),
    "/admin/* CSP allows the same-origin /api fetches"
  );
  // The page holds no secret of its own: it reads the token Sveltia CMS
  // already stored and never writes storage. A setItem here would mean the
  // dashboard had started keeping a credential on the storefront origin.
  assert(
    !/(?:sessionStorage|localStorage)\.setItem/.test(pageScript) &&
      !/sessionStorage/.test(pageScript) &&
      !/(?:sessionStorage|localStorage)\.setItem/.test(sessionScript) &&
      !/sessionStorage/.test(sessionScript),
    "fulfillment.js and admin-session.js never write a credential to web storage"
  );
  assert(
    /YL_ADMIN_SESSION/.test(pageScript) &&
      /readSveltiaToken/.test(pageScript) &&
      /resetSessionAndReload/.test(pageScript),
    "fulfillment.js delegates session reads and resets to YL_ADMIN_SESSION"
  );
  assert(
    /\bgetItem\(/.test(sessionScript) && /sveltia-cms\.user/.test(sessionScript),
    "admin-session.js reads the CMS sign-in from sveltia-cms.user"
  );
  assert(
    /typeof\s+parsed\.token\s*===\s*["']string["']/.test(sessionScript),
    "admin-session.js gates on a string token (Sveltia writes {} on sign-out)"
  );
  // Comments may still explain why the password went away; code may not ask
  // for one, and the Authorization header must carry the GitHub token.
  const scriptCode = pageScript.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert(
    !/localStorage\.(?:getItem|removeItem|setItem)/.test(scriptCode),
    "fulfillment.js code performs no inline localStorage reads, writes, or removals"
  );
  assert(
    !/prompt\(/.test(scriptCode) && !/password/i.test(scriptCode),
    "fulfillment.js code never asks for or handles a password"
  );
  assert(
    /Authorization["']?\s*:\s*["']Bearer ["']\s*\+\s*\(?\s*token/.test(scriptCode),
    "the Authorization header carries the GitHub token"
  );
  assert(
    /href="\/admin\/"/.test(pageScript),
    "fulfillment.js offers a link back to the CMS sign-in"
  );
  assert(!/sessionStorage|localStorage/.test(html), "fulfillment.html never touches web storage");
  assert(
    /addEventListener\(\s*["']submit["']/.test(pageScript),
    "fulfillment.js wires submit with addEventListener"
  );
  assert(
    !/id="lock-btn"/.test(html) && !/lock-btn/.test(pageScript),
    "the Lock button is gone: there is no secret left to forget"
  );
  assert(
    !/\$\{item\.quantity\}/.test(pageScript) && /Number\(item && item\.quantity\)/.test(pageScript),
    "quantity is coerced before render"
  );

  /* ---------------------------------------------- the ROUTER, not the handler
     Every assertion above calls the handler directly, which is how
     /unfulfilled-orders shipped 404ing for a day: the handler was correct,
     the GET branch was correct, and the route was missing from checkout.js's
     ROUTES table, so the router's `known` check refused it before either ran.
     These drive the real fetch() entry point so the wiring itself is covered. */
  const workerModule = await import("file://" + path.join(ROOT, "workers/checkout.js"));
  const worker = workerModule.default || workerModule;
  const routerEnv = { ...env, STATE_DB: null, STRIPE_SECRET_KEY: "" };
  const routerCtx = { waitUntil() {}, passThroughOnException() {} };

  for (const url of [
    "https://yallternativeliving.com/api/unfulfilled-orders",
    "https://yallternative-checkout.workers.dev/unfulfilled-orders"
  ]) {
    const res = await worker.fetch(
      new Request(url, { method: "GET", headers: { Origin: ORIGIN } }),
      routerEnv,
      routerCtx
    );
    assert(res.status !== 404, `the router knows GET ${url} (not a 404)`);
    const body = await res.json();
    assert(
      body && body.error !== "Not Found",
      `GET ${url} is answered by its handler, not the unknown-route branch`
    );
  }

  const postToGetRoute = await worker.fetch(
    new Request("https://yallternativeliving.com/api/unfulfilled-orders", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: "{}"
    }),
    routerEnv,
    routerCtx
  );
  assert(
    postToGetRoute.status === 405,
    "the router keeps /unfulfilled-orders GET-only (405 on POST)"
  );

  // Red-team P1 #6: GET /unfulfilled-orders must reject untrusted Origins before
  // touching the global admin-auth limiter or GitHub.
  const evilOriginGet = await worker.fetch(
    new Request("https://yallternativeliving.com/api/unfulfilled-orders", {
      method: "GET",
      headers: {
        Origin: "https://evil.example",
        Authorization: "Bearer gho_fake0000000000000000000"
      }
    }),
    routerEnv,
    routerCtx
  );
  assert(
    evilOriginGet.status === 403,
    "GET /api/unfulfilled-orders rejects untrusted Origin with 403"
  );

  const fulfillRouted = await worker.fetch(
    new Request("https://yallternativeliving.com/api/fulfill-order", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ payment_intent: "pi_3TestMock0000", status: "shipped" })
    }),
    routerEnv,
    routerCtx
  );
  assert(fulfillRouted.status !== 404, "the router knows POST /api/fulfill-order");

  const resolveHoldRouted = await worker.fetch(
    new Request("https://yallternativeliving.com/api/fulfillment/change-request", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "YL-CR-TEST-0001", status: "resolved" })
    }),
    routerEnv,
    routerCtx
  );
  assert(resolveHoldRouted.status !== 404, "the router knows POST /api/fulfillment/change-request");

  const updateClaimRouted = await worker.fetch(
    new Request("https://yallternativeliving.com/api/fulfillment/claim", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "YL-RC-TEST-0001", status: "under_review" })
    }),
    routerEnv,
    routerCtx
  );
  assert(updateClaimRouted.status !== 404, "the router knows POST /api/fulfillment/claim");

  // ---------------------------------------------------------------------------
  // 14. Live Inventory waitlist counts & ZERO-PII guarantee
  // ---------------------------------------------------------------------------
  console.log("--- 14. Live Inventory restock waitlist counts & zero-PII check ---");
  const { makeD1: makeFullD1 } = require("./lib/d1-emulator.js");
  const { handleFulfillmentInventoryGet } = await import("../workers/routes/fulfillment.js");
  const { addRestockSignup } = await import("../workers/state/restock-signups.js");
  const invDb = makeFullD1(new DatabaseSync(":memory:"));
  await applyMigrations(invDb);
  await invDb
    .prepare(
      `INSERT INTO inventory (product_id, on_hand, reserved, seed_stock, seed_at, synced_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind("sleep-salve", 0, 0, 10, Date.now(), Date.now(), Date.now())
    .run();
  await addRestockSignup(invDb, { productId: "sleep-salve", email: "shopper1@example.com" });
  await addRestockSignup(invDb, { productId: "sleep-salve", email: "shopper2@example.com" });
  await addRestockSignup(invDb, {
    productId: "untracked-spray",
    email: "secret-waiter@example.com"
  });

  const invMockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/user")) {
      return new Response(JSON.stringify({ login: "savanna" }), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "public_repo" }
      });
    }
    if (u.includes("/git/refs")) {
      return new Response(JSON.stringify({ message: "Reference does not exist" }), { status: 422 });
    }
    if (u.includes("/repos/") && !u.includes("/contents/")) {
      return new Response(JSON.stringify({ permissions: { push: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (u.includes("/assets/data/products.json")) {
      return new Response(
        JSON.stringify({
          products: [
            { id: "sleep-salve", name: "Sleep Salve", stock: 0 },
            { id: "untracked-spray", name: "Untracked Spray", inStock: false }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.includes("/assets/data/events.json")) {
      return new Response(JSON.stringify({ upcoming: [], workshops: [], past: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response("Not Found", { status: 404 });
  };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = invMockFetch;
  try {
    const invRes = await handleFulfillmentInventoryGet(
      new Request("https://yallternativeliving.com/api/fulfillment/inventory", {
        method: "GET",
        headers: {
          Origin: ORIGIN,
          Authorization: "Bearer gho_invWaitlistTestToken0001"
        }
      }),
      { STATE_DB: invDb, SITE_ORIGIN: ORIGIN },
      ORIGIN,
      null
    );
    assert(invRes.status === 200, "GET /api/fulfillment/inventory returns 200");
    const invRaw = await invRes.text();
    const invJson = JSON.parse(invRaw);
    const sleepRow = (invJson.inventory || []).find((r) => r.productId === "sleep-salve");
    const untrackedSum = (invJson.restockSummary || []).find(
      (r) => r.productId === "untracked-spray"
    );
    assert(
      sleepRow && sleepRow.restockWaiting === 2,
      "Tracked inventory item includes accurate restockWaiting count (2)"
    );
    assert(
      untrackedSum && untrackedSum.waiting === 1 && untrackedSum.tracked === false,
      "restockSummary reports untracked waitlisted items with waiting count and tracked=false"
    );
    assert(
      !invRaw.includes("shopper1@example.com") &&
        !invRaw.includes("shopper2@example.com") &&
        !invRaw.includes("secret-waiter@example.com"),
      "Red-team PII check: /api/fulfillment/inventory never exposes shopper email addresses"
    );
  } finally {
    globalThis.fetch = savedFetch;
  }

  // ---------------------------------------------------------------------------
  // 15. Sizes counted separately: one row per size, set by its own id
  // ---------------------------------------------------------------------------
  console.log("--- 15. Live Inventory lists and sets a count per size ---");
  const { handleFulfillmentInventorySet } = await import("../workers/routes/fulfillment.js");
  const sizedDb = makeFullD1(new DatabaseSync(":memory:"));
  await applyMigrations(sizedDb);
  const { resetInventoryMemo } = await import("../workers/state/inventory.js");
  resetInventoryMemo();
  await addRestockSignup(sizedDb, { productId: "sized-tee", email: "waiting@example.com" });
  const sizedCatalog = {
    products: [
      {
        id: "sized-tee",
        name: "Sized Tee",
        stock: 99,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, stock: 1 },
            { label: "L", priceDelta: 0, stock: 3 }
          ]
        }
      },
      { id: "plain-salve", name: "Plain Salve", stock: 6 }
    ]
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/assets/data/products.json")) {
      return new Response(JSON.stringify(sizedCatalog), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return invMockFetch(url);
  };
  const sizedEnv = { STATE_DB: sizedDb, SITE_ORIGIN: ORIGIN };
  const setCount = async (productId, onHand) => {
    try {
      const res = await handleFulfillmentInventorySet(
        new Request("https://yallternativeliving.com/api/fulfillment/inventory", {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            Authorization: "Bearer gho_invWaitlistTestToken0001",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ productId, onHand })
        }),
        sizedEnv,
        ORIGIN,
        null
      );
      return { status: res.status, body: await res.json() };
    } catch (err) {
      return { status: err.status || 500, error: err.message };
    }
  };
  try {
    const listRes = await handleFulfillmentInventoryGet(
      new Request("https://yallternativeliving.com/api/fulfillment/inventory", {
        method: "GET",
        headers: { Origin: ORIGIN, Authorization: "Bearer gho_invWaitlistTestToken0001" }
      }),
      sizedEnv,
      ORIGIN,
      null
    );
    const listed = (await listRes.json()) || {};
    const rowsById = new Map((listed.inventory || []).map((r) => [r.productId, r]));
    assert(
      rowsById.has("sized-tee::s") && rowsById.get("sized-tee::s").name === "Sized Tee (S)",
      "A product counted by size is listed one row per size, named with the size"
    );
    assert(
      rowsById.has("sized-tee::l") && rowsById.get("sized-tee::l").available === 3,
      "Each size's row carries that size's own count"
    );
    assert(
      !rowsById.has("sized-tee"),
      "...and there is no product-wide row for it (its stale stock: 99 is ignored)"
    );
    assert(
      rowsById.get("sized-tee::s").restockWaiting === 1,
      "A size's row shows the product's waitlist count"
    );
    const sizedSummary = (listed.restockSummary || []).find((r) => r.productId === "sized-tee");
    assert(
      sizedSummary && sizedSummary.tracked === true,
      "restockSummary reports a product counted by size as tracked"
    );
    assert(
      rowsById.has("plain-salve") && rowsById.get("plain-salve").name === "Plain Salve",
      "A plain product is still listed under its own id"
    );

    const setSize = await setCount("sized-tee::l", 7);
    assert(
      setSize.status === 200 &&
        setSize.body.onHand === 7 &&
        setSize.body.productId === "sized-tee::l",
      "The owner can set one size's count by its row id"
    );
    const sRow = await sizedDb
      .prepare("SELECT on_hand FROM inventory WHERE product_id = ?")
      .bind("sized-tee::s")
      .first();
    assert(sRow && Number(sRow.on_hand) === 1, "...without moving the other size");
    const wholeProduct = await setCount("sized-tee", 5);
    assert(
      wholeProduct.status === 400 && /Unknown catalog product/.test(wholeProduct.error || ""),
      "A product-wide count cannot be set on a product counted by size"
    );
    const noSuchSize = await setCount("sized-tee::xxl", 5);
    assert(
      noSuchSize.status === 400 && /Unknown catalog product/.test(noSuchSize.error || ""),
      "A size the catalogue does not have is refused"
    );
    const plainSet = await setCount("plain-salve", 4);
    assert(
      plainSet.status === 200 && plainSet.body.onHand === 4,
      "A plain product's count is set exactly as before"
    );

    // The market register reads the same count, so an owner correction has
    // to reach it now -- not at the next hourly reconcile (2026-12 audit).
    const { upsertCatalogRows } = await import("../workers/state/square-sync.js");
    await upsertCatalogRows(sizedDb, [
      {
        variationId: "SQ-SALVE",
        sku: "plain-salve",
        itemName: "Plain Salve",
        variationName: "Regular",
        productId: "plain-salve"
      }
    ]);
    const squarePushes = [];
    const withSquare = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith("https://connect.squareup.com/")) {
        if (u.includes("/v2/inventory/changes/batch-create")) {
          squarePushes.push(JSON.parse((opts && opts.body) || "{}"));
        }
        return new Response(JSON.stringify({ counts: [] }), { status: 200 });
      }
      if (u.includes("/assets/data/content.json")) {
        return new Response(JSON.stringify({ site: { enableSquareSync: true } }), { status: 200 });
      }
      return withSquare(url, opts);
    };
    const pending = [];
    const squareCtx = { waitUntil: (p) => pending.push(p) };
    const squareEnv = {
      ...sizedEnv,
      SQUARE_ACCESS_TOKEN: "EAAA-test-token",
      SQUARE_LOCATION_ID: "LOC_TEST"
    };
    const registerRes = await handleFulfillmentInventorySet(
      new Request("https://yallternativeliving.com/api/fulfillment/inventory", {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Authorization: "Bearer gho_invWaitlistTestToken0001",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ productId: "plain-salve", onHand: 2 })
      }),
      squareEnv,
      ORIGIN,
      squareCtx
    );
    while (pending.length) await Promise.allSettled(pending.splice(0));
    globalThis.fetch = withSquare;
    assert(registerRes.status === 200, "With Square connected, the owner's count still saves");
    const pushedSalve = squarePushes
      .flatMap((p) => p.changes || [])
      .find((c) => c.physical_count && c.physical_count.catalog_object_id === "SQ-SALVE");
    assert(
      Boolean(pushedSalve),
      "An owner's count correction is written to the register's variation at once"
    );
    assert(
      pushedSalve && pushedSalve.physical_count.quantity === "2",
      "...with the corrected count"
    );
  } finally {
    globalThis.fetch = savedFetch;
  }

  // M12: GET /api/unfulfilled-orders returns delivery, pickup_market, is_gift_order, hide_prices
  // and includes ready_for_pickup in scope=unfulfilled but not scope=shipped
  {
    const m12Db = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(m12Db);
    await m12Db
      .prepare(
        "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, pickup_market, is_gift_order, hide_prices, line_items_json, updated_at) " +
          "VALUES ('cs_m12_pickup', 'pi_m12', 'hash1', 1700000000, 2000, 'usd', 'processing', 'pickup', 'Landrum Farmers Market', 1, 1, '[]', 1700000000)"
      )
      .run();
    await m12Db
      .prepare(
        "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, pickup_market, is_gift_order, hide_prices, line_items_json, updated_at) " +
          "VALUES ('cs_m12_ready', 'pi_m12_ready', 'hash1', 1700000100, 3200, 'usd', 'ready_for_pickup', 'pickup', 'Greenville Saturday Market', 0, 0, '[]', 1700000100)"
      )
      .run();
    await m12Db
      .prepare(
        "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, pickup_market, is_gift_order, hide_prices, line_items_json, updated_at) " +
          "VALUES ('cs_m12_shipped', 'pi_m12_shipped', 'hash1', 1700000200, 4100, 'usd', 'shipped', 'shipping', NULL, 0, 0, '[]', 1700000200)"
      )
      .run();

    const token = bearer(freshOwnerToken());
    const unfulfilledReq = {
      ...request(token),
      url: "https://yallternativeliving.com/api/fulfillment/orders?scope=unfulfilled"
    };
    const res = await handleUnfulfilledOrders(unfulfilledReq, { ...env, STATE_DB: m12Db }, ORIGIN);
    assert(res.status === 200, "M12: /api/unfulfilled-orders returns 200");
    const body = await res.json();
    const row = body.orders && body.orders.find((o) => o.session_id === "cs_m12_pickup");
    const readyRow = body.orders && body.orders.find((o) => o.session_id === "cs_m12_ready");
    const shippedInUnfulfilled =
      body.orders && body.orders.find((o) => o.session_id === "cs_m12_shipped");
    assert(Boolean(row), "M12: pickup gift order returned");
    assert(row && row.delivery === "pickup", "M12: delivery column returned");
    assert(
      row && row.pickup_market === "Landrum Farmers Market",
      "M12: pickup_market column returned"
    );
    assert(row && Number(row.is_gift_order) === 1, "M12: is_gift_order column returned");
    assert(row && Number(row.hide_prices) === 1, "M12: hide_prices column returned");
    assert(
      Boolean(readyRow) && readyRow.pickup_market === "Greenville Saturday Market",
      "M12: ready_for_pickup row included in scope=unfulfilled with pickup_market"
    );
    assert(!shippedInUnfulfilled, "M12: shipped row excluded from scope=unfulfilled");

    const shippedReq = {
      ...request(token),
      url: "https://yallternativeliving.com/api/fulfillment/orders?scope=shipped"
    };
    const shippedRes = await handleUnfulfilledOrders(
      shippedReq,
      { ...env, STATE_DB: m12Db },
      ORIGIN
    );
    assert(shippedRes.status === 200, "M12: scope=shipped returns 200");
    const shippedBody = await shippedRes.json();
    const readyInShipped =
      shippedBody.orders && shippedBody.orders.find((o) => o.session_id === "cs_m12_ready");
    const shippedInShipped =
      shippedBody.orders && shippedBody.orders.find((o) => o.session_id === "cs_m12_shipped");
    assert(!readyInShipped, "M12: ready_for_pickup row excluded from scope=shipped");
    assert(Boolean(shippedInShipped), "M12: shipped row included in scope=shipped");
  }

  // ---------------------------------------------------------------------------
  // 15. Fulfillment claim status updates & customer Resend emails
  // ---------------------------------------------------------------------------
  console.log("--- 15. Fulfillment claim status updates & customer Resend emails ---");
  {
    const { handleUpdateClaimStatus } = await import("../workers/routes/fulfillment.js");
    const { recordClaim } = await import("../workers/state/claims.js");
    const { hashEmail, recordOrder, suppressEmail } = await import("../workers/state/retention.js");

    const claimDb = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(claimDb);
    const buyerEmail = "buyer-claim-test@example.com";
    const bouncedEmail = "bounced-claim-test@example.com";
    const buyerHash = await hashEmail(buyerEmail);
    const bouncedHash = await hashEmail(bouncedEmail);

    await recordOrder(claimDb, {
      orderId: "cs_claim_wf_1",
      email: buyerEmail,
      placedAt: 1700000000,
      productIds: ["moonlight-salve"]
    });
    await recordOrder(claimDb, {
      orderId: "cs_claim_wf_2",
      email: bouncedEmail,
      placedAt: 1700000000,
      productIds: ["cedar-soak"]
    });
    await suppressEmail(claimDb, bouncedEmail, "bounce");

    for (const [sid, hash] of [
      ["cs_claim_wf_1", buyerHash],
      ["cs_claim_wf_2", bouncedHash],
      ["cs_claim_wf_3", buyerHash]
    ]) {
      await claimDb
        .prepare(
          "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, is_gift_order, hide_prices, line_items_json, updated_at) " +
            "VALUES (?, ?, ?, 1700000000, 3200, 'usd', 'processing', 'shipping', 0, 0, '[]', 1700000000)"
        )
        .bind(sid, `pi_${sid}`, hash)
        .run();
    }

    await recordClaim(claimDb, {
      id: "YL-RC-20261231-AA01",
      sessionId: "cs_claim_wf_1",
      emailHash: buyerHash,
      claimType: "damaged",
      resolution: "replacement",
      items: [{ name: "Moonlight Salve", quantity: 1 }],
      photoCount: 1
    });
    await recordClaim(claimDb, {
      id: "YL-RC-20261231-BB02",
      sessionId: "cs_claim_wf_2",
      emailHash: bouncedHash,
      claimType: "wrong_item",
      resolution: "refund",
      items: [{ name: "Cedar Soak", quantity: 1 }],
      photoCount: 1
    });
    await recordClaim(claimDb, {
      id: "YL-RC-20261231-CC03",
      sessionId: "cs_claim_wf_3",
      emailHash: buyerHash,
      claimType: "exchange",
      resolution: "exchange",
      items: [{ name: "Gift Salve", quantity: 1 }],
      photoCount: 0,
      isGiftRecipient: true
    });

    // GET /api/fulfillment/orders attaches claims via batched query
    const listRes = await handleUnfulfilledOrders(
      request(bearer(freshOwnerToken())),
      { ...env, STATE_DB: claimDb },
      ORIGIN
    );
    assert(listRes.status === 200, "GET /api/fulfillment/orders with claims returns 200");
    const listBody = await listRes.json();
    const order1 = (listBody.orders || []).find((o) => o.session_id === "cs_claim_wf_1");
    assert(
      order1 && Array.isArray(order1.claims) && order1.claims.length === 1,
      "GET /api/fulfillment/orders attaches batched claims to each order"
    );
    assert(
      order1 && order1.claims[0].id === "YL-RC-20261231-AA01",
      "attached claim includes reference id"
    );

    const resendCalls = [];
    const savedClaimFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.resend.com/emails")) {
        const headers = init && init.headers ? init.headers : {};
        resendCalls.push({
          idempotencyKey: headers["Idempotency-Key"] || headers["idempotency-key"] || "",
          body: JSON.parse(String((init && init.body) || "{}"))
        });
        return new Response(JSON.stringify({ id: "email_claim_status_1" }), { status: 200 });
      }
      return savedClaimFetch(url, init);
    };

    try {
      const claimEnv = {
        ...env,
        STATE_DB: claimDb,
        RESEND_API_KEY: "re_test_claim_status_key"
      };
      const ownerTok = freshOwnerToken();
      const postClaim = (payload, tok = ownerTok) =>
        handleUpdateClaimStatus(
          new Request("https://yallternativeliving.com/api/fulfillment/claim", {
            method: "POST",
            headers: {
              Origin: ORIGIN,
              Authorization: `Bearer ${tok}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
          }),
          claimEnv,
          ORIGIN
        );

      // 404 on missing claim
      const missingRes = await postClaim({ id: "YL-RC-20261231-ZZZZ", status: "under_review" });
      assert(
        missingRes.status === 404,
        "POST /api/fulfillment/claim returns 404 for unknown claim"
      );

      // 200 on valid transition + sends neutral-voice Resend email with deterministic key
      const okRes = await postClaim({
        id: "YL-RC-20261231-AA01",
        status: "resolved",
        resolution_note: "Replacement jar packed and ready to ship."
      });
      assert(okRes.status === 200, "POST /api/fulfillment/claim returns 200 on valid update");
      const okBody = await okRes.json();
      assert(
        okBody.ok === true && okBody.claim.status === "resolved",
        "response returns updated claim"
      );
      assert(
        okBody.claim.resolution_note === "Replacement jar packed and ready to ship.",
        "response returns resolution_note"
      );
      assert(okBody.email_sent === true, "buyer status email is sent on transition");
      assert(resendCalls.length === 1, "Resend API called once");
      assert(
        resendCalls[0].idempotencyKey === "claim-status-YL-RC-20261231-AA01-resolved",
        "Resend email uses deterministic Idempotency-Key claim-status-<id>-<status>"
      );
      const sentTo = Array.isArray(resendCalls[0].body.to)
        ? resendCalls[0].body.to[0]
        : resendCalls[0].body.to;
      assert(sentTo === buyerEmail, "Resend email addressed to resolved buyer email");
      assert(
        String(resendCalls[0].body.html || "").includes(
          "Replacement jar packed and ready to ship."
        ),
        "Resend email body includes staff resolution note"
      );

      // 409 when attempting to edit an already-closed claim
      const closedRes = await postClaim({
        id: "YL-RC-20261231-AA01",
        status: "under_review"
      });
      assert(closedRes.status === 409, "POST /api/fulfillment/claim returns 409 for closed claim");
      assert(resendCalls.length === 1, "409 closed claim does not send another email");

      // Hard-bounced buyer address skips Resend
      const bouncedRes = await postClaim({
        id: "YL-RC-20261231-BB02",
        status: "under_review"
      });
      assert(bouncedRes.status === 200, "hard-bounced buyer claim still updates status");
      const bouncedBody = await bouncedRes.json();
      assert(
        bouncedBody.email_sent === false && bouncedBody.email_skipped_reason === "suppressed",
        "hard-bounced buyer email is suppressed"
      );
      assert(resendCalls.length === 1, "Resend API not called for hard-bounced buyer");

      // Gift-recipient claim suppresses buyer email
      const giftRes = await postClaim({
        id: "YL-RC-20261231-CC03",
        status: "approved",
        resolution_note: "Exchange approved."
      });
      assert(giftRes.status === 200, "gift-recipient claim updates status");
      const giftBody = await giftRes.json();
      assert(
        giftBody.email_sent === false && giftBody.email_skipped_reason === "gift_recipient",
        "gift-recipient claim suppresses buyer email"
      );
      assert(resendCalls.length === 1, "Resend API not called for gift-recipient claim");
    } finally {
      globalThis.fetch = savedClaimFetch;
    }
  }

  // ---------------------------------------------------------------------------
  // 15b. Store-credit claim approval: idempotent digital gift-card issuance
  // ---------------------------------------------------------------------------
  console.log("--- 15b. Store-credit claim approval & idempotent digital gift-card issuance ---");
  {
    const { handleUpdateClaimStatus } = await import("../workers/routes/fulfillment.js");
    const { recordClaim } = await import("../workers/state/claims.js");
    const { hashEmail, recordOrder } = await import("../workers/state/retention.js");
    const { listGiftCardDeliveriesForOrders, listReceivedGiftCardsForEmail } =
      await import("../workers/state/gift-card-deliveries.js");
    const { GiftCardLedger, giftCardLedger } = await import("../workers/state/gift-card-ledger.js");
    const { deriveGiftCardCode } = await import("../workers/routes/gift-cards.js");
    const { makeNamespace } = require("./lib/d1-emulator.js");

    const scDb = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(scDb);

    const buyerEmail = "credit-buyer-wf@example.com";
    const giftBuyerEmail = "gift-giver-wf@example.com";
    const giftRecipientEmail = "gift-receiver-wf@example.com";
    const buyerHash = await hashEmail(buyerEmail);
    const giftBuyerHash = await hashEmail(giftBuyerEmail);

    await recordOrder(scDb, {
      orderId: "cs_claim_sc_buyer",
      email: buyerEmail,
      placedAt: 1700000000,
      productIds: ["moonlight-salve"]
    });
    await recordOrder(scDb, {
      orderId: "cs_claim_sc_gift",
      email: giftBuyerEmail,
      placedAt: 1700000000,
      productIds: ["cedar-soak"]
    });
    await recordOrder(scDb, {
      orderId: "cs_claim_sc_retry",
      email: buyerEmail,
      placedAt: 1700000000,
      productIds: ["moonlight-salve"]
    });
    await recordOrder(scDb, {
      orderId: "cs_claim_sc_race",
      email: buyerEmail,
      placedAt: 1700000000,
      productIds: ["moonlight-salve"]
    });

    for (const [sid, hash, amount, isGift] of [
      ["cs_claim_sc_buyer", buyerHash, 4600, 0],
      ["cs_claim_sc_gift", giftBuyerHash, 3200, 1],
      ["cs_claim_sc_retry", buyerHash, 4600, 0],
      ["cs_claim_sc_race", buyerHash, 4600, 0]
    ]) {
      await scDb
        .prepare(
          "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, is_gift_order, hide_prices, line_items_json, updated_at) " +
            "VALUES (?, ?, ?, 1700000000, ?, 'usd', 'delivered', 'shipping', ?, ?, '[]', 1700000000)"
        )
        .bind(sid, `pi_${sid}`, hash, amount, isGift, isGift)
        .run();
    }

    await recordClaim(scDb, {
      id: "YL-RC-20261231-SC01",
      sessionId: "cs_claim_sc_buyer",
      emailHash: buyerHash,
      claimType: "damaged",
      resolution: "store_credit",
      items: [{ name: "Moonlight Salve", quantity: 1 }],
      photoCount: 1
    });
    await recordClaim(scDb, {
      id: "YL-RC-20261231-SC02",
      sessionId: "cs_claim_sc_gift",
      emailHash: giftBuyerHash,
      claimType: "exchange",
      resolution: "store_credit",
      items: [{ name: "Cedar Soak", quantity: 1 }],
      photoCount: 0,
      isGiftRecipient: true
    });
    await recordClaim(scDb, {
      id: "YL-RC-20261231-SC03",
      sessionId: "cs_claim_sc_retry",
      emailHash: buyerHash,
      claimType: "damaged",
      resolution: "store_credit",
      items: [{ name: "Moonlight Salve", quantity: 1 }],
      photoCount: 1
    });
    await recordClaim(scDb, {
      id: "YL-RC-20261231-SC04",
      sessionId: "cs_claim_sc_race",
      emailHash: buyerHash,
      claimType: "damaged",
      resolution: "store_credit",
      items: [{ name: "Moonlight Salve", quantity: 1 }],
      photoCount: 1
    });

    const scResendCalls = [];
    let failNextResend = false;
    const savedScFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.resend.com/emails")) {
        const headers = init && init.headers ? init.headers : {};
        scResendCalls.push({
          idempotencyKey: headers["Idempotency-Key"] || headers["idempotency-key"] || "",
          body: JSON.parse(String((init && init.body) || "{}"))
        });
        if (failNextResend) {
          failNextResend = false;
          return new Response(JSON.stringify({ message: "temporary outage" }), { status: 503 });
        }
        return new Response(JSON.stringify({ id: `email_sc_${scResendCalls.length}` }), {
          status: 200
        });
      }
      return savedScFetch(url, init);
    };

    try {
      const scEnv = {
        ...env,
        STATE_DB: scDb,
        GIFT_CARD_LEDGER: makeNamespace(GiftCardLedger),
        STRIPE_WEBHOOK_SECRET: "whsec_test_store_credit_secret",
        RESEND_API_KEY: "re_test_sc_key"
      };
      const ownerTok = freshOwnerToken();
      const postSc = async (payload, customEnv = scEnv) => {
        try {
          return await handleUpdateClaimStatus(
            new Request("https://yallternativeliving.com/api/fulfillment/claim", {
              method: "POST",
              headers: {
                Origin: ORIGIN,
                Authorization: `Bearer ${ownerTok}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify(payload)
            }),
            customEnv,
            ORIGIN
          );
        } catch (err) {
          if (err && typeof err.status === "number") {
            return new Response(JSON.stringify({ error: err.message }), { status: err.status });
          }
          throw err;
        }
      };

      // Validation: reject <= 0, non-integer, or exceeding order total
      const zeroRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 0
      });
      assert(zeroRes.status === 400, "rejects credit_cents <= 0 with 400");

      const floatRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 12.5
      });
      assert(floatRes.status === 400, "rejects non-integer credit_cents with 400");

      const overCapRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 4601
      });
      assert(overCapRes.status === 400, "rejects credit_cents exceeding order total with 400");

      // Valid buyer store_credit approval mints digital gift card once
      const buyerApproveRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 2400,
        resolution_note: "Issued store credit for the cracked jar."
      });
      assert(buyerApproveRes.status === 200, "buyer store_credit approval returns 200");
      const buyerApproveBody = await buyerApproveRes.json();
      const buyerApproveRaw = JSON.stringify(buyerApproveBody);
      assert(
        buyerApproveBody.ok === true &&
          buyerApproveBody.claim.status === "approved" &&
          buyerApproveBody.claim.credit_cents === 2400 &&
          typeof buyerApproveBody.claim.credit_issued_at === "number",
        "buyer approval persists credit_cents and credit_issued_at"
      );
      assert(
        buyerApproveBody.store_credit &&
          buyerApproveBody.store_credit.issued === true &&
          buyerApproveBody.store_credit.already_issued === false &&
          buyerApproveBody.store_credit.credit_cents === 2400 &&
          typeof buyerApproveBody.store_credit.issued_at === "number",
        "buyer approval returns store_credit summary without leaking code"
      );
      assert(
        !/YALL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.test(buyerApproveRaw),
        "JSON response never leaks plaintext gift card code"
      );
      assert(buyerApproveBody.email_sent === true, "buyer store_credit email sent");
      assert(scResendCalls.length === 1, "Resend called once for buyer store credit");
      assert(
        scResendCalls[0].idempotencyKey === "claim-credit-YL-RC-20261231-SC01",
        "Resend uses deterministic Idempotency-Key claim-credit-<id>"
      );
      const buyerSentTo = Array.isArray(scResendCalls[0].body.to)
        ? scResendCalls[0].body.to[0]
        : scResendCalls[0].body.to;
      assert(buyerSentTo === buyerEmail, "store credit email addressed to buyer");
      const buyerEmailHtml = String(scResendCalls[0].body.html || "");
      const buyerEmailText = String(scResendCalls[0].body.text || "");
      assert(buyerEmailHtml.includes("$24.00"), "store credit email includes formatted amount");
      assert(
        buyerEmailText.includes("I approved claim YL-RC-20261231-SC01") &&
          !/\b(we|our|us|ours)\b/i.test(buyerEmailText) &&
          buyerEmailHtml.includes("Landrum, SC"),
        "store credit email uses solo-maker voice and shared note card + signoff"
      );

      // Delivery row recorded ONCE under receivedGiftCards and NOT duplicated in order.giftCardDeliveries
      const buyerReceived = await listReceivedGiftCardsForEmail(scDb, buyerEmail);
      assert(
        buyerReceived.length === 1 &&
          buyerReceived[0].sessionId === "cs_claim_sc_buyer" &&
          buyerReceived[0].unitKey === "claim-YL-RC-20261231-SC01" &&
          buyerReceived[0].amountCents === 2400,
        "gift_card_deliveries records buyer store credit for Your Orders balance tracking"
      );
      const buyerOrderDeliveries = await listGiftCardDeliveriesForOrders(scDb, buyerHash, [
        "cs_claim_sc_buyer"
      ]);
      assert(
        buyerOrderDeliveries.length === 0,
        "buyer store credit blanks buyer_email_hash so it is NOT duplicated in order.giftCardDeliveries"
      );

      // Idempotent replay of the exact same approval returns 200 without re-minting or re-emailing
      const replayRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 2400
      });
      assert(replayRes.status === 200, "idempotent replay returns 200");
      const replayBody = await replayRes.json();
      assert(
        replayBody.store_credit &&
          replayBody.store_credit.already_issued === true &&
          replayBody.email_sent === false,
        "idempotent replay reports already_issued=true and does not re-send email"
      );
      assert(scResendCalls.length === 1, "idempotent replay does not call Resend again");

      // Mismatched amount on already-issued claim returns 409
      const mismatchRes = await postSc({
        id: "YL-RC-20261231-SC01",
        status: "approved",
        credit_cents: 1800
      });
      assert(mismatchRes.status === 409, "mismatched credit_cents on issued claim returns 409");

      // Gift-recipient store_credit requires recipient_email
      const giftNoEmailRes = await postSc({
        id: "YL-RC-20261231-SC02",
        status: "resolved",
        credit_cents: 2000
      });
      assert(
        giftNoEmailRes.status === 400,
        "gift-recipient store_credit approval without recipient_email returns 400"
      );

      // Gift-recipient store_credit approval emails ONLY recipient, never gift buyer
      const giftApproveRes = await postSc({
        id: "YL-RC-20261231-SC02",
        status: "resolved",
        credit_cents: 2000,
        recipient_email: giftRecipientEmail
      });
      assert(giftApproveRes.status === 200, "gift-recipient store_credit approval returns 200");
      const giftApproveBody = await giftApproveRes.json();
      assert(
        giftApproveBody.store_credit &&
          giftApproveBody.store_credit.issued === true &&
          giftApproveBody.email_sent === true,
        "gift-recipient store_credit issued and emailed"
      );
      assert(scResendCalls.length === 2, "Resend called once for gift recipient");
      assert(
        scResendCalls[1].idempotencyKey === "claim-credit-YL-RC-20261231-SC02",
        "gift-recipient Resend uses deterministic Idempotency-Key claim-credit-<id>"
      );
      const giftSentTo = Array.isArray(scResendCalls[1].body.to)
        ? scResendCalls[1].body.to[0]
        : scResendCalls[1].body.to;
      assert(giftSentTo === giftRecipientEmail, "gift store credit emailed to recipient");
      assert(
        !scResendCalls.some((c) => {
          const to = Array.isArray(c.body.to) ? c.body.to[0] : c.body.to;
          return to === giftBuyerEmail;
        }),
        "gift buyer is NEVER emailed on gift-recipient store_credit approval"
      );

      // Recipient sees card on orders.html, gift buyer does NOT
      const recipCards = await listReceivedGiftCardsForEmail(scDb, giftRecipientEmail);
      const giftBuyerCards = await listReceivedGiftCardsForEmail(scDb, giftBuyerEmail);
      assert(
        recipCards.length === 1 && recipCards[0].amountCents === 2000,
        "gift recipient surfaces store-credit card on Your Orders"
      );
      assert(
        giftBuyerCards.length === 0,
        "gift buyer does not receive gift recipient's store-credit card"
      );
      const giftDelivRow = await scDb
        .prepare("SELECT buyer_email_hash FROM gift_card_deliveries WHERE session_id = ?")
        .bind("cs_claim_sc_gift")
        .first();
      assert(
        giftDelivRow && giftDelivRow.buyer_email_hash === "",
        "gift-recipient store-credit delivery blanks buyer_email_hash"
      );

      // Red-team regression 1: transient Resend 503 failure is recoverable on retry without double-minting
      failNextResend = true;
      const failEmailRes = await postSc({
        id: "YL-RC-20261231-SC03",
        status: "approved",
        credit_cents: 1500
      });
      assert(failEmailRes.status === 200, "approval succeeds even if Resend returns 503");
      const failEmailBody = await failEmailRes.json();
      assert(
        failEmailBody.store_credit &&
          failEmailBody.store_credit.issued === true &&
          failEmailBody.email_sent === false &&
          failEmailBody.email_skipped_reason === "resend_refused",
        "transient Resend 503 reports email_sent=false and resend_refused"
      );
      const retryEmailRes = await postSc({
        id: "YL-RC-20261231-SC03",
        status: "approved",
        credit_cents: 1500
      });
      assert(retryEmailRes.status === 200, "retry after Resend failure returns 200");
      const retryEmailBody = await retryEmailRes.json();
      assert(
        retryEmailBody.store_credit &&
          retryEmailBody.store_credit.already_issued === true &&
          retryEmailBody.email_sent === true,
        "retry after Resend failure delivers the email without double-minting"
      );
      assert(
        scResendCalls[scResendCalls.length - 1].idempotencyKey.startsWith(
          "claim-credit-YL-RC-20261231-SC03-resend-"
        ),
        "Resend retry uses bucketed -resend- idempotency key"
      );
      // Explicit resendEmail: true also works after a successful send
      const explicitResendRes = await postSc({
        id: "YL-RC-20261231-SC03",
        status: "approved",
        credit_cents: 1500,
        resendEmail: true
      });
      assert(explicitResendRes.status === 200, "explicit resendEmail=true returns 200");
      const explicitResendBody = await explicitResendRes.json();
      assert(
        explicitResendBody.store_credit.already_issued === true &&
          explicitResendBody.email_sent === true,
        "explicit resendEmail=true re-sends without double-minting"
      );

      // Red-team regression 2: concurrent close/reject between DO mint and D1 UPDATE immediately voids DO card
      let racedOnce = false;
      const racingDb = {
        prepare(sql) {
          const stmt = scDb.prepare(sql);
          if (/^\s*UPDATE\s+order_claims\b/i.test(sql)) {
            return {
              bind(...args) {
                stmt.bind(...args);
                return {
                  async run() {
                    if (!racedOnce) {
                      racedOnce = true;
                      await scDb
                        .prepare("UPDATE order_claims SET status = 'rejected' WHERE id = ?")
                        .bind("YL-RC-20261231-SC04")
                        .run();
                      return { success: true, meta: { changes: 0 } };
                    }
                    return stmt.run();
                  }
                };
              }
            };
          }
          return stmt;
        },
        batch: scDb.batch ? scDb.batch.bind(scDb) : undefined,
        exec: scDb.exec ? scDb.exec.bind(scDb) : undefined
      };
      const raceRes = await postSc(
        { id: "YL-RC-20261231-SC04", status: "approved", credit_cents: 2200 },
        { ...scEnv, STATE_DB: racingDb }
      );
      assert(
        raceRes.status === 409,
        "raced store_credit approval against concurrent reject returns 409"
      );
      const racedCode = await deriveGiftCardCode(
        "cs_claim_sc_race",
        "claim-YL-RC-20261231-SC04",
        scEnv.STRIPE_WEBHOOK_SECRET
      );
      const racedBalance = await giftCardLedger(scEnv, racedCode).getBalance();
      assert(
        racedBalance.balanceCents === 0 && racedBalance.voidedCents === 2200,
        "raced store_credit DO card is immediately voided to $0 so zero credit leaks"
      );
      const racedDelivery = await scDb
        .prepare("SELECT 1 FROM gift_card_deliveries WHERE session_id = ?")
        .bind("cs_claim_sc_race")
        .first();
      assert(!racedDelivery, "raced store_credit approval writes no gift_card_deliveries row");
    } finally {
      globalThis.fetch = savedScFetch;
    }
  }

  /* --- 16. Direct milestone emails from handleFulfillOrder (PI & $0 fallback) --- */
  {
    const { DELIVERED_NOTICE, orderEmailSent, PICKUP_READY, SHIP_NOTICE } = await import(
      "file://" + process.cwd() + "/workers/state/order-emails.js"
    );
    const { recordOrderRow } = await import("file://" + process.cwd() + "/workers/state/orders.js");
    const { recordOrder } = await import("file://" + process.cwd() + "/workers/state/retention.js");

    const mailEnv = {
      ...env,
      RESEND_API_KEY: "re_test_fulfill",
      SITE_ORIGIN: "https://yallternativeliving.com"
    };

    await recordOrderRow(db, {
      sessionId: "cs_zero_mail_ship",
      email: "zero-ship@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "ship",
      items: []
    });
    await recordOrder(
      db,
      {
        orderId: "cs_zero_mail_ship",
        email: "zero-ship@example.com",
        productIds: "salve",
        categories: "salves"
      },
      1764200000000
    );

    await recordOrderRow(db, {
      sessionId: "cs_zero_mail_pickup",
      email: "zero-pickup@example.com",
      paymentIntent: null,
      amountTotal: 0,
      delivery: "pickup",
      items: []
    });
    await recordOrder(
      db,
      {
        orderId: "cs_zero_mail_pickup",
        email: "zero-pickup@example.com",
        productIds: "salve",
        categories: "salves"
      },
      1764200000000
    );

    const resendSent = [];
    let failNextResend = false;
    const savedMailFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        if (failNextResend) {
          failNextResend = false;
          return new Response(JSON.stringify({ message: "upstream down" }), { status: 502 });
        }
        const payload = JSON.parse(init.body);
        resendSent.push({
          body: payload,
          idempotencyKey: init.headers && init.headers["Idempotency-Key"]
        });
        return new Response(JSON.stringify({ id: "em_fulfill_1" }), { status: 200 });
      }
      if (s.includes("api.stripe.com/v1/payment_intents/pi_3PickupReady01")) {
        return new Response(JSON.stringify({ id: "pi_3PickupReady01", metadata: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions?payment_intent=pi_3PickupReady01")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "cs_pi_pickup_01",
                customer_details: { email: "booth-buyer@example.com" },
                metadata: { pickup_market: "Landrum Farmers Market" }
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions/cs_zero_mail_pickup")) {
        return new Response(
          JSON.stringify({
            id: "cs_zero_mail_pickup",
            customer_details: { email: "zero-pickup@example.com" },
            metadata: { pickup_market: "Greenville Saturday Market" }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (s.includes("api.stripe.com/v1/payment_intents/pi_3Delivered01")) {
        return new Response(JSON.stringify({ id: "pi_3Delivered01", metadata: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("api.stripe.com/v1/checkout/sessions?payment_intent=pi_3Delivered01")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "cs_pi_deliv_01",
                customer_details: { email: "parcel-buyer@example.com" },
                shipping_details: { address: { city: "Landrum", state: "SC", country: "US" } }
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return savedMailFetch(url, init);
    };

    try {
      // 1) PI marked ready_for_pickup -> accepts status & sends PICKUP_READY
      const pickupRes = await handleFulfillOrder(
        request(AUTH, { payment_intent: "pi_3PickupReady01", status: "ready_for_pickup" }),
        mailEnv,
        ORIGIN
      );
      assert(pickupRes.status === 200, "POST /api/fulfill-order accepts ready_for_pickup");
      assert(
        resendSent.length === 1 &&
          resendSent[0].idempotencyKey === "pickup-ready-pi_3PickupReady01" &&
          resendSent[0].body.to === "booth-buyer@example.com" &&
          resendSent[0].body.html.includes("Landrum Farmers Market"),
        "handleFulfillOrder sends PICKUP_READY with market name for pickup order"
      );
      assert(
        await orderEmailSent(db, PICKUP_READY, "pi_3PickupReady01"),
        "PICKUP_READY recorded in order_emails"
      );

      // 2) PI marked shipped then delivered -> sends SHIP_NOTICE then DELIVERED_NOTICE
      const shipRes = await handleFulfillOrder(
        request(AUTH, {
          payment_intent: "pi_3Delivered01",
          tracking_url: "https://tools.usps.com/go/d1",
          status: "shipped"
        }),
        mailEnv,
        ORIGIN
      );
      assert(shipRes.status === 200, "PI shipped update returns 200");
      const delivRes = await handleFulfillOrder(
        request(AUTH, { payment_intent: "pi_3Delivered01", status: "delivered" }),
        mailEnv,
        ORIGIN
      );
      assert(delivRes.status === 200, "PI delivered update returns 200");
      assert(
        resendSent.length === 3 &&
          resendSent[1].idempotencyKey === "ship-notice-pi_3Delivered01" &&
          resendSent[2].idempotencyKey === "delivered-notice-pi_3Delivered01",
        "PI shipped -> delivered sends both SHIP_NOTICE and DELIVERED_NOTICE"
      );
      assert(
        (await orderEmailSent(db, SHIP_NOTICE, "pi_3Delivered01")) &&
          (await orderEmailSent(db, DELIVERED_NOTICE, "pi_3Delivered01")),
        "both SHIP_NOTICE and DELIVERED_NOTICE recorded for PI"
      );

      // 3) $0 gift-card fallback: shipped -> delivered, plus non-fatal retry on Resend error
      failNextResend = true;
      const failRes = await handleFulfillOrder(
        request(AUTH, {
          session_id: "cs_zero_mail_ship",
          tracking_url: "https://tools.usps.com/go/z1",
          status: "shipped"
        }),
        mailEnv,
        ORIGIN
      );
      assert(failRes.status === 200, "$0 fulfill-order stays 200 when Resend refuses delivery");
      assert(
        !(await orderEmailSent(db, SHIP_NOTICE, "cs_zero_mail_ship")),
        "failed $0 send is not recorded so retry sends cleanly"
      );

      const retryZeroShip = await handleFulfillOrder(
        request(AUTH, {
          session_id: "cs_zero_mail_ship",
          tracking_url: "https://tools.usps.com/go/z1",
          status: "shipped"
        }),
        mailEnv,
        ORIGIN
      );
      assert(retryZeroShip.status === 200, "$0 ship retry returns 200");
      assert(
        await orderEmailSent(db, SHIP_NOTICE, "cs_zero_mail_ship"),
        "$0 SHIP_NOTICE recorded by session_id after Resend accepts"
      );

      const zeroDeliv = await handleFulfillOrder(
        request(AUTH, { session_id: "cs_zero_mail_ship", status: "delivered" }),
        mailEnv,
        ORIGIN
      );
      assert(zeroDeliv.status === 200, "$0 delivered returns 200");
      assert(
        await orderEmailSent(db, DELIVERED_NOTICE, "cs_zero_mail_ship"),
        "$0 DELIVERED_NOTICE recorded by session_id"
      );

      // 4) $0 gift-card pickup order marked ready_for_pickup
      const zeroPickup = await handleFulfillOrder(
        request(AUTH, { session_id: "cs_zero_mail_pickup", status: "ready_for_pickup" }),
        mailEnv,
        ORIGIN
      );
      assert(zeroPickup.status === 200, "$0 pickup ready_for_pickup returns 200");
      const lastMail = resendSent[resendSent.length - 1];
      assert(
        lastMail.idempotencyKey === "pickup-ready-cs_zero_mail_pickup" &&
          lastMail.body.html.includes("Greenville Saturday Market"),
        "$0 pickup ready_for_pickup sends PICKUP_READY with market name from Stripe session"
      );
      assert(
        await orderEmailSent(db, PICKUP_READY, "cs_zero_mail_pickup"),
        "$0 PICKUP_READY recorded by session_id"
      );
    } finally {
      globalThis.fetch = savedMailFetch;
    }
  }

  /* --- 17. Pickup market listing, ready_for_pickup unfulfilled scope, and change-request mutations --- */
  {
    const { handleResolveChangeRequest } = await import(
      "file://" + process.cwd() + "/workers/routes/fulfillment.js"
    );
    const { recordChangeRequest } = await import(
      "file://" + process.cwd() + "/workers/state/change-requests.js"
    );
    const { hashEmail, recordOrder } = await import(
      "file://" + process.cwd() + "/workers/state/retention.js"
    );

    const pickupDb = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(pickupDb);
    const pickupBuyerEmail = "pickup-admin@example.com";
    const pickupBuyerHash = await hashEmail(pickupBuyerEmail);
    const initialMarket = "Landrum Farmers Market — Saturday, June 12, 2027 (Landrum, SC)";
    const rescheduledMarket1 =
      "Greenville Saturday Market — Saturday, June 19, 2027 (Greenville, SC)";
    const rescheduledMarket2 = "Tryon Foothills Market — Saturday, June 26, 2027 (Tryon, NC)";

    for (const [sid, status, delivery, market] of [
      ["cs_pick_ready_1", "ready_for_pickup", "pickup", initialMarket],
      ["cs_pick_convert_1", "processing", "pickup", initialMarket],
      ["cs_pick_resched_1", "processing", "pickup", initialMarket],
      ["cs_pick_resched_2", "processing", "pickup", initialMarket],
      ["cs_pick_shipped_1", "shipped", "ship", null]
    ]) {
      await pickupDb
        .prepare(
          "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, pickup_market, is_gift_order, hide_prices, line_items_json, updated_at) " +
            "VALUES (?, ?, ?, 1780000000, 2400, 'usd', ?, ?, ?, 0, 0, '[]', 1780000000)"
        )
        .bind(sid, `pi_${sid}`, pickupBuyerHash, status, delivery, market)
        .run();
      await recordOrder(
        pickupDb,
        { orderId: sid, email: pickupBuyerEmail, productIds: ["sleep-salve"] },
        1780000000000
      );
    }

    const ownerTok = freshOwnerToken();
    const pickupEnv = { ...env, STATE_DB: pickupDb };

    // GET /api/unfulfilled-orders?scope=unfulfilled includes ready_for_pickup and returns pickup_market
    const listRes = await handleUnfulfilledOrders(
      new Request("https://yallternativeliving.com/api/unfulfilled-orders?scope=unfulfilled", {
        method: "GET",
        headers: { Authorization: `Bearer ${ownerTok}` }
      }),
      pickupEnv,
      ORIGIN
    );
    assert(listRes.status === 200, "GET /api/unfulfilled-orders?scope=unfulfilled returns 200");
    const listBody = await listRes.json();
    const listedIds = (listBody.orders || []).map((o) => o.session_id);
    assert(
      listedIds.includes("cs_pick_ready_1"),
      "scope=unfulfilled includes ready_for_pickup orders"
    );
    assert(
      listedIds.includes("cs_pick_convert_1") && listedIds.includes("cs_pick_resched_1"),
      "scope=unfulfilled includes processing pickup orders"
    );
    assert(!listedIds.includes("cs_pick_shipped_1"), "scope=unfulfilled excludes shipped orders");
    const readyOrder = (listBody.orders || []).find((o) => o.session_id === "cs_pick_ready_1");
    assert(
      readyOrder && readyOrder.pickup_market === initialMarket,
      "handleUnfulfilledOrders returns pickup_market for pickup orders"
    );

    // Seed change requests for convert_to_shipping, reschedule_pickup (snake & camelCase), and rejected guard
    await recordChangeRequest(pickupDb, {
      id: "YL-CR-CONV-0001",
      sessionId: "cs_pick_convert_1",
      emailHash: pickupBuyerHash,
      requestType: "convert_to_shipping"
    });
    await recordChangeRequest(pickupDb, {
      id: "YL-CR-RSCH-0001",
      sessionId: "cs_pick_resched_1",
      emailHash: pickupBuyerHash,
      requestType: "reschedule_pickup"
    });
    await recordChangeRequest(pickupDb, {
      id: "YL-CR-RSCH-0002",
      sessionId: "cs_pick_resched_2",
      emailHash: pickupBuyerHash,
      requestType: "reschedule_pickup"
    });
    await recordChangeRequest(pickupDb, {
      id: "YL-CR-REJ1-0001",
      sessionId: "cs_pick_ready_1",
      emailHash: pickupBuyerHash,
      requestType: "convert_to_shipping"
    });

    const postResolve = (payload) =>
      handleResolveChangeRequest(
        new Request("https://yallternativeliving.com/api/fulfillment/change-request", {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            Authorization: `Bearer ${ownerTok}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        }),
        pickupEnv,
        ORIGIN
      );

    // 1) Resolving convert_to_shipping switches delivery='ship' and clears pickup_market=NULL
    const convRes = await postResolve({
      id: "YL-CR-CONV-0001",
      status: "resolved",
      resolution_note: "Switched to USPS Priority Mail."
    });
    assert(convRes.status === 200, "resolving convert_to_shipping returns 200");
    const convOrder = await pickupDb
      .prepare("SELECT delivery, pickup_market FROM orders WHERE session_id = ?")
      .bind("cs_pick_convert_1")
      .first();
    assert(
      convOrder && convOrder.delivery === "ship" && convOrder.pickup_market === null,
      "resolving convert_to_shipping updates orders.delivery = 'ship' and pickup_market = NULL"
    );

    // 2) Resolving reschedule_pickup with pickup_market updates orders.pickup_market
    const rschRes1 = await postResolve({
      id: "YL-CR-RSCH-0001",
      status: "resolved",
      pickup_market: rescheduledMarket1,
      resolution_note: "Moved pickup to Greenville Saturday Market."
    });
    assert(rschRes1.status === 200, "resolving reschedule_pickup with pickup_market returns 200");
    const rschOrder1 = await pickupDb
      .prepare("SELECT delivery, pickup_market FROM orders WHERE session_id = ?")
      .bind("cs_pick_resched_1")
      .first();
    assert(
      rschOrder1 &&
        rschOrder1.delivery === "pickup" &&
        rschOrder1.pickup_market === rescheduledMarket1,
      "resolving reschedule_pickup updates orders.pickup_market from snake_case pickup_market"
    );

    // 3) Resolving reschedule_pickup also accepts camelCase pickupMarket
    const rschRes2 = await postResolve({
      id: "YL-CR-RSCH-0002",
      status: "resolved",
      pickupMarket: rescheduledMarket2
    });
    assert(rschRes2.status === 200, "resolving reschedule_pickup with pickupMarket returns 200");
    const rschOrder2 = await pickupDb
      .prepare("SELECT delivery, pickup_market FROM orders WHERE session_id = ?")
      .bind("cs_pick_resched_2")
      .first();
    assert(
      rschOrder2 &&
        rschOrder2.delivery === "pickup" &&
        rschOrder2.pickup_market === rescheduledMarket2,
      "resolving reschedule_pickup updates orders.pickup_market from camelCase pickupMarket"
    );

    // 4) Rejecting convert_to_shipping leaves orders.delivery and orders.pickup_market unchanged
    const rejRes = await postResolve({
      id: "YL-CR-REJ1-0001",
      status: "rejected",
      resolution_note: "Already packed for booth pickup."
    });
    assert(rejRes.status === 200, "rejecting convert_to_shipping returns 200");
    const untouchedOrder = await pickupDb
      .prepare("SELECT delivery, pickup_market FROM orders WHERE session_id = ?")
      .bind("cs_pick_ready_1")
      .first();
    assert(
      untouchedOrder &&
        untouchedOrder.delivery === "pickup" &&
        untouchedOrder.pickup_market === initialMarket,
      "rejecting convert_to_shipping does not mutate orders.delivery or orders.pickup_market"
    );
  }

  /* --- 18. No-PI Stripe Invoice (in_...) fulfillment: D1 persistence, 409 guards, 500 on dropped writes, idempotency, /invoices/ fallback --- */
  {
    const { orderEmailSent, SHIP_NOTICE } = await import(
      "file://" + process.cwd() + "/workers/state/order-emails.js"
    );
    const { hashEmail } = await import("file://" + process.cwd() + "/workers/state/retention.js");

    const invDb = makeD1(new DatabaseSync(":memory:"));
    await applyMigrations(invDb);
    const invBuyerHash = await hashEmail("renewal-buyer@example.com");

    for (const [sid, status] of [
      ["in_renewal_ship_01", "processing"],
      ["in_renewal_refunded_01", "refunded"],
      ["in_renewal_disputed_01", "disputed"],
      ["in_renewal_lost_01", "disputed_lost"],
      ["in_renewal_dropped_01", "processing"]
    ]) {
      await invDb
        .prepare(
          "INSERT INTO orders (session_id, payment_intent, email_hash, created, amount_total, currency, status, delivery, is_gift_order, hide_prices, line_items_json, updated_at) " +
            "VALUES (?, NULL, ?, 1780000000, 2200, 'usd', ?, 'ship', 0, 0, '[]', 1780000000)"
        )
        .bind(sid, invBuyerHash, status)
        .run();
    }

    const invResendSent = [];
    const stripePathsHit = [];
    const invSavedFetch = globalThis.fetch;
    const invToken = freshOwnerToken();
    const invAuth = [["Authorization", `Bearer ${invToken}`]];
    const invEnv = {
      ...env,
      STATE_DB: invDb,
      RESEND_API_KEY: "re_test_invoice_key"
    };

    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("api.resend.com/emails")) {
        const parsed = JSON.parse((init && init.body) || "{}");
        const idem = (init && init.headers && init.headers["Idempotency-Key"]) || "";
        invResendSent.push({ body: parsed, idempotencyKey: idem });
        return new Response(JSON.stringify({ id: "re_inv_msg_" + invResendSent.length }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (s.includes("api.stripe.com/v1/")) {
        const pathPart = s.split("api.stripe.com/v1")[1];
        stripePathsHit.push(pathPart);
        if (pathPart === "/invoices/in_renewal_ship_01") {
          return new Response(
            JSON.stringify({
              id: "in_renewal_ship_01",
              customer_email: "renewal-buyer@example.com",
              customer_shipping: { address: { city: "Landrum", state: "SC", country: "US" } },
              metadata: {}
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ error: { message: "Not found" } }), {
          status: 404,
          headers: { "Content-Type": "application/json" }
        });
      }
      return invSavedFetch(url, init);
    };

    try {
      const todayIso = new Date().toISOString().split("T")[0];

      // 1) Eligible in_ order updates D1, fetches /invoices/{id} fallback, emails buyer, returns 200
      const invOkRes = await handleFulfillOrder(
        request(invAuth, {
          session_id: "in_renewal_ship_01",
          tracking_url: "https://tools.usps.com/go/inv01",
          status: "shipped"
        }),
        invEnv,
        ORIGIN
      );
      assert(invOkRes.status === 200, "POST /api/fulfill-order for in_ order returns 200");
      const persistedRow = await invDb
        .prepare("SELECT status, tracking_url, shipped_at FROM orders WHERE session_id = ?")
        .bind("in_renewal_ship_01")
        .first();
      assert(
        persistedRow &&
          persistedRow.status === "shipped" &&
          persistedRow.tracking_url === "https://tools.usps.com/go/inv01" &&
          persistedRow.shipped_at === todayIso,
        "in_ fulfillment persists status, tracking_url, and shipped_at in D1"
      );
      assert(
        stripePathsHit.includes("/invoices/in_renewal_ship_01") &&
          !stripePathsHit.some((p) => p.includes("/checkout/sessions/in_renewal_ship_01")),
        "in_ fulfillment uses Stripe /invoices/ fallback instead of /checkout/sessions/"
      );
      assert(
        invResendSent.length === 1 &&
          invResendSent[0].body.to === "renewal-buyer@example.com" &&
          invResendSent[0].idempotencyKey === "ship-notice-in_renewal_ship_01",
        "in_ fulfillment sends SHIP_NOTICE to invoice customer_email"
      );
      assert(
        await orderEmailSent(invDb, SHIP_NOTICE, "in_renewal_ship_01"),
        "in_ SHIP_NOTICE recorded in order_emails"
      );

      // 2) Identical retry succeeds idempotently (200) without sending a duplicate email
      const retryRes = await handleFulfillOrder(
        request(invAuth, {
          session_id: "in_renewal_ship_01",
          tracking_url: "https://tools.usps.com/go/inv01",
          status: "shipped"
        }),
        invEnv,
        ORIGIN
      );
      assert(retryRes.status === 200, "identical in_ fulfillment retry returns 200");
      assert(invResendSent.length === 1, "identical in_ retry sends zero duplicate emails");

      // 3) Refunded, disputed, and disputed_lost in_ orders return HTTP 409 and send zero emails
      for (const [blockedId, blockedStatus] of [
        ["in_renewal_refunded_01", "refunded"],
        ["in_renewal_disputed_01", "disputed"],
        ["in_renewal_lost_01", "disputed_lost"]
      ]) {
        const emailsBefore = invResendSent.length;
        const blockedRes = await handleFulfillOrder(
          request(invAuth, {
            session_id: blockedId,
            tracking_url: "https://tools.usps.com/go/nope",
            status: "shipped"
          }),
          invEnv,
          ORIGIN
        );
        assert(
          blockedRes.status === 409,
          `in_ order with status=${blockedStatus} returns HTTP 409`
        );
        assert(
          invResendSent.length === emailsBefore,
          `in_ order with status=${blockedStatus} sends zero emails`
        );
        const stillBlocked = await invDb
          .prepare("SELECT status, tracking_url FROM orders WHERE session_id = ?")
          .bind(blockedId)
          .first();
        assert(
          stillBlocked &&
            stillBlocked.status === blockedStatus &&
            stillBlocked.tracking_url === null,
          `in_ order with status=${blockedStatus} remains unchanged in D1`
        );
      }

      // 4) Dropped D1 write (0 rows changed on a non-matching row) returns HTTP 500 and sends zero emails
      const droppedWriteDb = {
        prepare(sql) {
          const stmt = invDb.prepare(sql);
          if (/^\s*UPDATE\s+orders\b/i.test(sql)) {
            return {
              bind(...args) {
                stmt.bind(...args);
                return {
                  async run() {
                    return { success: true, meta: { changes: 0 } };
                  }
                };
              }
            };
          }
          return stmt;
        },
        batch: invDb.batch ? invDb.batch.bind(invDb) : undefined,
        exec: invDb.exec ? invDb.exec.bind(invDb) : undefined
      };
      const emailsBeforeDropped = invResendSent.length;
      const droppedRes = await handleFulfillOrder(
        request(invAuth, {
          session_id: "in_renewal_dropped_01",
          tracking_url: "https://tools.usps.com/go/dropped",
          status: "shipped"
        }),
        { ...invEnv, STATE_DB: droppedWriteDb },
        ORIGIN
      );
      assert(
        droppedRes.status === 500,
        "dropped D1 write on non-matching in_ row returns HTTP 500"
      );
      assert(
        invResendSent.length === emailsBeforeDropped,
        "dropped D1 write skips emailSessionFulfillmentNotice and sends zero emails"
      );
    } finally {
      globalThis.fetch = invSavedFetch;
    }
  }

  if (failed === 0) {
    console.log(`✓ worker-fulfillment.test.js passed (${passed} assertions)`);
  } else {
    console.error(`✗ ${failed} tests failed (${passed} passed)`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

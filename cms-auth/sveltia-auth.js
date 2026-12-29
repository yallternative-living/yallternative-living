/**
 * @fileoverview Cloudflare Worker: GitHub OAuth handler for the Sveltia CMS
 * product editor at /admin (see docs/DEVELOPMENT.md section 20).
 *
 * WHY THIS EXISTS -------------------------------------------------------------
 * Sveltia CMS uses a GitHub backend (admin/config.yml). Committing from the
 * browser needs a GitHub access token, and getting one needs an OAuth flow that
 * knows the app's *client secret* -- which can never live in front-end code.
 * That secret has to sit on a tiny server. This Worker is that server.
 *
 * It is the modern replacement for Netlify's "Git Gateway / OAuth", which
 * Netlify DEPRECATED (that is the exact dead end this repo used to send Savanna
 * to). We already run one Cloudflare Worker for checkout (workers/checkout.js),
 * so hosting the CMS login here too means /admin depends on nothing from
 * Netlify and Savanna gets a normal "Sign in with GitHub" button.
 *
 * This implements the same popup handshake Sveltia/Decap/Netlify CMS expect,
 * and is a clean-room reimplementation of the canonical, MIT-licensed
 * "Sveltia CMS Authenticator" (github.com/sveltia/sveltia-cms-auth) -- kept
 * here in-repo, commented, and pinned so an upstream change can't silently
 * alter our login. If Sveltia ever changes the protocol, re-check this against
 * their current authenticator source.
 *
 * WHAT IT DOES ----------------------------------------------------------------
 *   GET /auth (or /oauth/authorize)  -> set a CSRF cookie, redirect the popup
 *                                       to GitHub's authorize screen.
 *   GET /callback (or /oauth/redirect) -> verify CSRF, swap the code GitHub
 *                                       sent back for an access token, then
 *                                       return an HTML page whose script
 *                                       postMessage()s that token to the
 *                                       /admin window that opened the popup.
 *   POST /revoke                     -> called by that same page when the
 *                                       opener turns out NOT to be a trusted
 *                                       origin: hands the just-issued token
 *                                       straight back to GitHub for deletion
 *                                       instead of leaving it live.
 *   anything else                    -> 404.
 *
 * The GitHub scope is fixed at "public_repo" and the caller's `?scope=` is
 * ignored -- see PROVIDERS.github.scope.
 *
 * SETUP (one-time, done by Steven; see workers/README.md "Sign-in Worker") ----
 *   1. GitHub -> Settings -> Developer settings -> OAuth Apps -> New OAuth App
 *      (this is the short "OAuth App" form -- NOT the long "GitHub App" one).
 *        - Application name:  Y'allternative Living CMS login
 *        - Homepage URL:      https://yallternativeliving.com
 *        - Authorization callback URL:  <THIS-WORKER-URL>/callback
 *      Copy the Client ID, then "Generate a new client secret" and copy that.
 *   2. Deploy this folder (cms-auth) to Cloudflare -- see workers/README.md.
 *   3. In the Worker's Cloudflare dashboard, Settings -> Variables and Secrets,
 *      add two Secrets:  GITHUB_CLIENT_ID  and  GITHUB_CLIENT_SECRET.
 *      (ALLOWED_DOMAINS is set in wrangler.toml, not as a secret -- it's not
 *      sensitive.)
 *   4. Put the Worker's URL into admin/config.yml as  backend.base_url,  and
 *      set that same callback URL in the GitHub OAuth App above.
 *
 * NOTHING SECRET IS COMMITTED. GITHUB_CLIENT_SECRET only ever lives as a
 * Cloudflare Secret. This file, and wrangler.toml, are safe in a public repo.
 */

/**
 * OAuth providers this Worker understands. Only GitHub is wired up (the CMS
 * backend is GitHub), but the shape mirrors the upstream authenticator so
 * adding GitLab later would be a one-object change.
 */
const PROVIDERS = {
  github: {
    hostnameEnv: "GITHUB_HOSTNAME", // optional override for GitHub Enterprise
    defaultHostname: "github.com",
    clientIdEnv: "GITHUB_CLIENT_ID",
    clientSecretEnv: "GITHUB_CLIENT_SECRET",
    authorizePath: "/login/oauth/authorize",
    tokenPath: "/login/oauth/access_token",
    // GitHub API host, only needed to build an authorize URL on Enterprise.
    // For github.com the authorize host and API host share the same domain.
    apiBase: (hostname) =>
      hostname === "github.com" ? "https://api.github.com" : `https://${hostname}/api/v3`,
    /**
     * The scope this Worker requests, always -- the `?scope=` query parameter
     * is deliberately ignored.
     *
     * Two reasons. Classic `repo` grants read AND write to EVERY repository
     * the signed-in account can reach, including private ones that have
     * nothing to do with this shop; the CMS only ever commits JSON to this
     * one public repo, so `public_repo` is the whole job. And the parameter
     * was attacker-controlled: anything that could open this popup could ask
     * for a broader grant than the CMS needs and, if the user clicked
     * Authorize, walk away with it.
     *
     * If this repository is ever made private, `public_repo` stops working
     * and this must become `repo` -- there is no narrower classic scope for
     * private repositories.
     */
    scope: "public_repo"
  }
};

/**
 * Escapes characters in a string for safe interpolation into a RegExp source.
 * @param {string} str Raw input string to escape.
 * @return {string} Escaped string safe for regular expression usage.
 */
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Converts comma-separated allowed domain definitions into anchored RegExp patterns matching full origins.
 *
 * The check used to compare `new URL(origin).hostname` only, so
 * `http://yallternativeliving.com` (plaintext, trivially spoofed on a hostile
 * network) and `https://yallternativeliving.com:8443` (a different origin, and
 * postMessage treats it as one) both passed. Patterns are therefore anchored
 * as `^https://<host>$`: https only, and no port, because an explicit port
 * makes `url.origin` carry it and the anchor then fails.
 *
 * A "*" in a pattern becomes "[^:/]+" so "*.yallternativeliving.com" still
 * matches any subdomain but cannot swallow a port, a path or a credential.
 * Returns strings, not RegExp objects, so they serialize into the browser
 * script below.
 *
 * @param {?string|undefined} allowedDomains Comma-separated list of allowed domains or wildcard patterns.
 * @return {!Array<string>} Array of regex pattern source strings matching HTTPS origins.
 */
function domainPatternSources(allowedDomains) {
  return (allowedDomains ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => `^https://${escapeRegExp(s).replaceAll("\\*", "[^:/]+")}$`);
}

/**
 * Escapes HTML special characters so untrusted or dynamic text can never inject markup.
 * @param {*} str Value to escape for safe HTML text or attribute interpolation.
 * @return {string} HTML-escaped string.
 */
export function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Derives an HTTPS /admin recovery link from the first non-wildcard entry in ALLOWED_DOMAINS.
 * Returns null when ALLOWED_DOMAINS is empty or contains only wildcards so the worker stays fail-closed.
 * @param {?string|undefined} allowedDomains Comma-separated list of allowed domains or wildcard patterns.
 * @return {?string} Primary https://<domain>/admin URL, or null when unavailable.
 */
export function primaryAdminUrl(allowedDomains) {
  const host = (allowedDomains ?? "")
    .split(",")
    .map((s) => s.trim())
    .find(
      (s) =>
        s &&
        !s.includes("*") &&
        /^[a-z0-9.-]+$/i.test(s) &&
        !s.startsWith(".") &&
        !s.endsWith(".") &&
        !s.includes("..")
    );
  return host ? `https://${host}/admin` : null;
}

/**
 * Maps GitHub OAuth token exchange error codes to plain-English editor guidance.
 * @param {string} errorCode Raw GitHub OAuth error code.
 * @return {string} Plain-English error message for CMS editors.
 */
function mapTokenError(errorCode) {
  switch (errorCode) {
    case "bad_verification_code":
      return "Your GitHub sign-in code expired or was already used. Please return to the admin page and sign in again.";
    case "incorrect_client_credentials":
    case "redirect_uri_mismatch":
      return "GitHub sign-in isn't configured correctly on the server. Please contact the site administrator.";
    case "unverified_user_email":
      return "Please verify your email address on GitHub, then return to the admin page and sign in again.";
    default:
      return "GitHub couldn't complete your sign-in right now. Please return to the admin page and try again.";
  }
}

/**
 * Serializes values safely for embedding into inline script tags without XSS breakout.
 *
 * Also escapes "<" as unicode so that an embedded "</script>" string cannot terminate
 * the enclosing HTML script element.
 *
 * @param {*} value JavaScript value to serialize into JSON format.
 * @return {string} Escaped JSON string safe for inline script contexts.
 */
function serialize(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

const REVOKE_TICKET_TTL_MS = 2 * 60 * 1000;

async function sha256Base64(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function signRevokeTicket(secret, provider, token, exp) {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`revoke:${provider}:${exp}:${token}`)
  );
  let hex = "";
  for (const b of new Uint8Array(sig)) hex += b.toString(16).padStart(2, "0");
  return `${exp}.${hex}`;
}

async function verifyRevokeTicket(secret, provider, token, ticket) {
  if (typeof ticket !== "string") return false;
  const dot = ticket.indexOf(".");
  if (dot <= 0) return false;
  const exp = Number(ticket.slice(0, dot));
  const hex = ticket.slice(dot + 1);
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const sigBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) sigBytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return globalThis.crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    enc.encode(`revoke:${provider}:${exp}:${token}`)
  );
}

/**
 * Builds the HTML response page that executes the client-side OAuth handshake with the opener window.
 *
 * Its script performs the Sveltia/Decap popup handshake:
 *   1. On load it posts "authorizing:<provider>" to its opener (the /admin
 *      window) with target "*", announcing the popup is ready.
 *   2. When the opener echoes "authorizing:<provider>" back, the popup learns
 *      the opener's real origin from the message event, and -- only if that
 *      origin is trusted -- posts the result to it and closes.
 * The result string is `authorization:<provider>:<status>:<json>` where
 * `<status>` is "success" or "error".
 *
 * @param {!{
 *   provider: string,
 *   status: string,
 *   content: (!Object|undefined),
 *   allowedDomains: (?string|undefined),
 *   clearCsrfCookie: (boolean|undefined),
 *   revokeTicket: (string|undefined)
 * }} options Configuration options for rendering the HTML callback response.
 * @return {!Promise<!Response>} HTML response containing the inline script and appropriate cache/cookie headers.
 */
export async function outputHTML({
  provider,
  status,
  content,
  allowedDomains,
  clearCsrfCookie,
  revokeTicket
}) {
  const script = `
    (() => {
      const provider = ${serialize(provider)};
      const status = ${serialize(status)};
      const content = ${serialize(content)};
      const revokeTicket = ${serialize(revokeTicket || "")};
      const trustedPatterns = ${serialize(domainPatternSources(allowedDomains))};
      const HANDSHAKE_TIMEOUT_MS = 10000;
      let settled = false;
      let revoked = false;
      let handshakeTimer = null;

      const isTrusted = (origin) => {
        // Fail CLOSED: with no ALLOWED_DOMAINS configured, trust NO origin
        // rather than handing a token to anyone (upstream fails open here; we
        // don't). ALLOWED_DOMAINS is set in wrangler.toml, so this only bites a
        // misconfigured deploy -- and then login fails safe instead of leaking
        // a token to any site that opens the popup.
        if (!trustedPatterns.length) return false;
        // Compare the FULL origin -- scheme, host and port -- not just the
        // hostname. postMessage targets an origin, so anything less is a
        // different check than the one that matters.
        let originUrl;
        try { originUrl = new URL(origin); } catch (e) { return false; }
        if (originUrl.protocol !== "https:") return false;
        return trustedPatterns.some((p) => new RegExp(p).test(originUrl.origin));
      };

      const hasOpener = () => {
        try {
          return Boolean(window.opener && !window.opener.closed);
        } catch (e) {
          return false;
        }
      };

      const showFailure = (message) => {
        if (typeof document === "undefined") return;
        document.title = "Sign-in failed";
        const headingEl = document.getElementById("auth-heading");
        const messageEl = document.getElementById("auth-message");
        const recoveryEl = document.getElementById("auth-recovery");
        if (headingEl) {
          headingEl.textContent = "Sign-in couldn't finish";
          headingEl.hidden = false;
        }
        if (messageEl) {
          messageEl.textContent = message;
        }
        if (recoveryEl) {
          recoveryEl.hidden = false;
        }
      };

      const showSuccess = () => {
        if (typeof document === "undefined") return;
        document.title = "Signed in";
        const headingEl = document.getElementById("auth-heading");
        const messageEl = document.getElementById("auth-message");
        const recoveryEl = document.getElementById("auth-recovery");
        if (headingEl) {
          headingEl.hidden = true;
        }
        if (messageEl) {
          messageEl.textContent = "Signed in. You can close this window.";
        }
        if (recoveryEl) {
          recoveryEl.hidden = true;
        }
      };

      /**
       * Hand the token back to GitHub. The token is minted before this page
       * can know who opened the popup, so an untrusted, detached, or
       * unresponsive opener means a live token exists that must never stay
       * usable -- withholding the postMessage is not enough on its own.
       */
      const revoke = (reason) => {
        if (revoked || status !== "success" || !content || !content.token || !revokeTicket) return;
        revoked = true;
        const payload = JSON.stringify({ provider, token: content.token, ticket: revokeTicket, reason });
        try {
          if (
            navigator.sendBeacon &&
            navigator.sendBeacon("/revoke", new Blob([payload], { type: "application/json" }))
          ) {
            return;
          }
        } catch (e) { /* fall through to fetch */ }
        fetch("/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      };

      const send = (origin) => {
        window.opener?.postMessage(
          "authorization:" + provider + ":" + status + ":" + JSON.stringify(content),
          origin
        );
      };

      const cleanup = () => {
        if (handshakeTimer !== null) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        if (typeof window.removeEventListener === "function") {
          window.removeEventListener("message", onMessage);
        }
      };

      const failHandshake = (reason, message) => {
        if (settled) return;
        settled = true;
        cleanup();
        revoke(reason);
        showFailure(message);
      };

      const onMessage = ({ data, origin, source }) => {
        if (settled) return;
        if (window.opener && source !== window.opener) return;
        if (data !== "authorizing:" + provider) return;
        // Only hand a real token to an origin we trust. Errors carry no token,
        // so they may go back to whoever opened the popup for a clear message.
        if (status === "success" && !isTrusted(origin)) {
          failHandshake(
            "untrusted_origin:" + origin,
            "Sign-in was blocked because this request did not come from an authorized admin page. Return to /admin and try again."
          );
          return;
        }
        settled = true;
        cleanup();
        send(origin);
        if (status === "success") {
          showSuccess();
        }
        window.close();
      };

      if (!hasOpener()) {
        if (status === "success") {
          failHandshake(
            "missing_opener",
            "Sign-in couldn't finish because this window disconnected from the admin page. Return to /admin and try again."
          );
        }
        return;
      }

      window.addEventListener("message", onMessage);

      // Announce readiness; the opener replies with the same string.
      try {
        window.opener.postMessage("authorizing:" + provider, "*");
      } catch (e) {
        if (status === "success") {
          failHandshake(
            "missing_opener",
            "Sign-in couldn't finish because this window disconnected from the admin page. Return to /admin and try again."
          );
        }
        return;
      }

      if (status === "success") {
        handshakeTimer = setTimeout(() => {
          failHandshake(
            "handshake_timeout",
            "Sign-in timed out before the admin page could receive your session. Return to /admin and try again."
          );
        }, HANDSHAKE_TIMEOUT_MS);
      }
    })();
  `;

  const scriptHash = await sha256Base64(script);
  const errorMessage =
    content && typeof content.error === "string" && content.error.trim()
      ? `<p>${escapeHtml(content.error)}</p>`
      : "<p>You can close this window and try again.</p>";
  const adminUrl = primaryAdminUrl(allowedDomains);
  const adminLink = adminUrl
    ? `\n    <p><a href="${escapeHtml(adminUrl)}">Return to /admin to try again</a></p>`
    : "";
  const hiddenAdminLink = adminUrl
    ? `\n    <p id="auth-recovery" hidden><a href="${escapeHtml(adminUrl)}">Return to /admin to try again</a></p>`
    : "";
  const pageBody =
    status === "success"
      ? `<h1 id="auth-heading" hidden></h1>\n    <p id="auth-message">Completing sign-in&hellip;</p>${hiddenAdminLink}`
      : `<h1>Sign-in failed</h1>\n    ${errorMessage}${adminLink}`;
  const body = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex" />
    <title>${status === "success" ? "Signing in&hellip;" : "Sign-in failed"}</title>
  </head>
  <body>
    ${pageBody}
    <script>${script}</script>
  </body>
</html>`;

  const headers = {
    "Content-Type": "text/html;charset=UTF-8",
    // The page holds a fresh access token in memory only long enough to
    // postMessage it; never let a proxy or the browser cache it.
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  };

  // The CSRF cookie is single-use: it exists to tie one /auth redirect to one
  // /callback. Leaving it set for its full 10-minute Max-Age leaves a valid
  // `state` value sitting in the browser for a second, unrelated callback to
  // replay.
  if (clearCsrfCookie) {
    headers["Set-Cookie"] = "csrf-token=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure";
  }

  return new Response(body, { headers });
}

/**
 * Handles the OAuth authorization request by generating a CSRF token and redirecting to the provider.
 *
 * @param {!Request} request Incoming HTTP request containing optional provider query parameters.
 * @param {!Object<string, string>} env Worker environment bindings containing client credentials and allowed domains.
 * @return {!Response|!Promise<!Response>} HTTP 302 redirect response with Set-Cookie header, or HTML error page.
 */
function handleAuth(request, env) {
  const { searchParams } = new URL(request.url);
  const provider = searchParams.get("provider") || "github";
  const cfg = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;

  if (!cfg) {
    return outputHTML({
      provider,
      status: "error",
      content: {
        provider,
        error:
          "This sign-in method isn't supported. Please return to the admin page and sign in with GitHub.",
        errorCode: "UNSUPPORTED_PROVIDER"
      },
      allowedDomains: env.ALLOWED_DOMAINS
    });
  }

  const clientId = env[cfg.clientIdEnv];
  if (!clientId) {
    return outputHTML({
      provider,
      status: "error",
      content: {
        provider,
        error:
          "Sign-in is temporarily unavailable because GitHub login isn't configured yet. Please contact the site administrator.",
        errorCode: "MISCONFIGURED"
      },
      allowedDomains: env.ALLOWED_DOMAINS
    });
  }

  // The scope is fixed by the server (PROVIDERS[provider].scope) and the
  // caller's `?scope=` is ignored on purpose -- see the comment on that field.
  const scope = cfg.scope;
  const hostname = env[cfg.hostnameEnv] || cfg.defaultHostname;

  // CSRF token: random, remembered in an HttpOnly cookie, echoed as `state`.
  const csrfToken = globalThis.crypto.randomUUID().replaceAll("-", "");

  const params = new URLSearchParams({ client_id: clientId, scope, state: csrfToken });
  // No redirect_uri sent on purpose -- GitHub uses the OAuth App's registered
  // "Authorization callback URL", which must be <this-worker>/callback.
  const authURL = `https://${hostname}${cfg.authorizePath}?${params.toString()}`;

  return new Response(null, {
    status: 302,
    headers: {
      Location: authURL,
      "Set-Cookie": `csrf-token=${provider}_${csrfToken}; HttpOnly; Path=/; Max-Age=600; SameSite=Lax; Secure`,
      "Cache-Control": "no-store"
    }
  });
}

/**
 * Handles the OAuth callback by validating CSRF tokens and exchanging authorization codes for access tokens.
 *
 * @param {!Request} request Incoming HTTP request containing code, state, and cookies.
 * @param {!Object<string, string>} env Worker environment bindings containing client credentials and allowed domains.
 * @return {!Promise<!Response>} HTML response delivering the token to the trusted opener window or reporting failure.
 */
async function handleCallback(request, env) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const oauthError = searchParams.get("error");

  /* Recover the provider + CSRF token we stashed in the cookie in handleAuth.
     Anchored on a real cookie boundary -- start of the header or "; " -- not
     on \b, which also matches inside another cookie's value: a
     `junk=xcsrf-token=github_<32 hex>` cookie set by any page on the domain
     satisfied the old pattern, and the attacker then knows the `state` they
     need. */
  const [, provider, csrfToken] =
    request.headers
      .get("Cookie")
      ?.match(/(?:^|;\s*)csrf-token=([a-z-]+?)_([0-9a-f]{32})(?:\s*;|\s*$)/) ?? [];

  const cfg = provider && Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;

  const fail = (error, errorCode) =>
    outputHTML({
      provider: provider || "github",
      status: "error",
      content: { provider: provider || "github", error, errorCode },
      allowedDomains: env.ALLOWED_DOMAINS,
      clearCsrfCookie: true
    });

  if (oauthError === "access_denied") {
    return fail(
      "Sign-in was canceled on GitHub. Close this window or return to the admin page to try again.",
      "ACCESS_DENIED"
    );
  }
  if (!cfg) {
    return fail(
      "Your sign-in session expired (sign-in links last 10 minutes) or cookies are blocked. Please return to the admin page and sign in again.",
      "UNSUPPORTED_PROVIDER"
    );
  }
  if (!code || !state) {
    return fail(
      "GitHub didn't complete the sign-in request. Please return to the admin page and try signing in again.",
      "AUTH_CODE_MISSING"
    );
  }
  if (!csrfToken || state !== csrfToken) {
    return fail(
      "This sign-in attempt no longer matches your current session, usually because another sign-in tab was opened. Please close extra sign-in tabs, return to the admin page, and try again.",
      "CSRF_DETECTED"
    );
  }

  const clientId = env[cfg.clientIdEnv];
  const clientSecret = env[cfg.clientSecretEnv];
  if (!clientId || !clientSecret) {
    return fail(
      "Sign-in is temporarily unavailable because GitHub login isn't configured yet. Please contact the site administrator.",
      "MISCONFIGURED"
    );
  }

  const hostname = env[cfg.hostnameEnv] || cfg.defaultHostname;

  let token = "";
  let tokenError = "";
  let rawErrorCode = "";
  let resStatus;
  let networkFailed = false;
  try {
    const res = await fetch(`https://${hostname}${cfg.tokenPath}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ code, client_id: clientId, client_secret: clientSecret })
    });
    resStatus = res.status;
    const data = await res.json();
    token = (data && data.access_token) || "";
    rawErrorCode = data && typeof data.error === "string" ? data.error.slice(0, 100) : "";
    if (!token) {
      tokenError = mapTokenError(rawErrorCode);
    }
  } catch (e) {
    networkFailed = true;
    console.error(`cms-auth: token exchange request failed (${(e && e.name) || "Error"})`);
    tokenError =
      "Couldn't reach GitHub to finish signing in. Check your connection and try again from the admin page.";
  }

  if (!token) {
    if (!networkFailed) {
      console.error(
        `cms-auth: GitHub token exchange failed (error=${rawErrorCode || "unknown"}, status=${resStatus ?? "unknown"})`
      );
    }
    return fail(tokenError || mapTokenError(""), "TOKEN_REQUEST_FAILED");
  }

  const revokeTicket = await signRevokeTicket(
    clientSecret,
    provider,
    token,
    Date.now() + REVOKE_TICKET_TTL_MS
  );
  return outputHTML({
    provider,
    status: "success",
    content: { provider, token },
    allowedDomains: env.ALLOWED_DOMAINS,
    clearCsrfCookie: true,
    revokeTicket
  });
}

/**
 * Handles token revocation when the popup opener fails the origin allowlist verification check.
 *
 * The token is minted at /callback, before anything can know who the opener
 * is, so by the time the origin check fails a usable GitHub token already
 * exists. Refusing to postMessage it is necessary but not sufficient: it lives
 * until someone revokes it. This asks GitHub to delete it immediately
 * (DELETE /applications/{client_id}/token, authenticated with the OAuth app's
 * own client_id:client_secret) and logs the outcome so the attempt is visible
 * in the Worker's logs.
 *
 * Requires a short-lived HMAC-signed `revokeTicket` minted alongside the
 * OAuth callback payload, so a caller cannot revoke an arbitrary token by
 * guessing or replaying someone else's credential.
 *
 * @param {!Request} request Incoming HTTP POST request containing provider, token, revocation reason, and ticket.
 * @param {!Object<string, string>} env Worker environment bindings containing client credentials and allowed domains.
 * @return {!Promise<!Response>} Response indicating whether token revocation succeeded with GitHub.
 */
async function handleRevoke(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response("Bad request", { status: 400 });
  }

  const provider = typeof body.provider === "string" ? body.provider : "github";
  const cfg = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
  const token = typeof body.token === "string" ? body.token : "";
  const ticket = typeof body.ticket === "string" ? body.ticket : "";
  const reason =
    typeof body.reason === "string"
      ? body.reason
          // eslint-disable-next-line no-control-regex
          .replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ")
          .trim()
          .slice(0, 200)
      : "unspecified";

  if (!cfg || !token || !ticket) return new Response("Bad request", { status: 400 });

  const clientId = env[cfg.clientIdEnv];
  const clientSecret = env[cfg.clientSecretEnv];
  if (!clientId || !clientSecret) return new Response("Not configured", { status: 500 });

  const validTicket = await verifyRevokeTicket(clientSecret, provider, token, ticket);
  if (!validTicket) return new Response("Forbidden", { status: 403 });

  const hostname = env[cfg.hostnameEnv] || cfg.defaultHostname;
  const url = `${cfg.apiBase(hostname)}/applications/${encodeURIComponent(clientId)}/token`;

  try {
    const res = await fetch(url, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "yallternative-cms-auth",
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ access_token: token })
    });
    // 204 = revoked, 404 = already gone. Either way the token is dead.
    console.log(
      `cms-auth: revoked a token that was never delivered (reason=${reason}, github status=${res.status})`
    );
    return new Response(null, { status: 204 });
  } catch (e) {
    console.log(`cms-auth: token revocation FAILED (reason=${reason}): ${e && e.message}`);
    return new Response("Revocation failed", { status: 502 });
  }
}

export default {
  /**
   * Main entry point for Cloudflare Worker routing requests to auth endpoints.
   * @param {!Request} request Incoming HTTP request.
   * @param {!Object<string, string>} env Worker environment variables and bindings.
   * @return {!Promise<!Response>} Worker HTTP response.
   */
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const method = request.method;

    if (method === "GET" && ["/auth", "/oauth/authorize"].includes(pathname)) {
      return handleAuth(request, env);
    }
    if (method === "GET" && ["/callback", "/oauth/redirect"].includes(pathname)) {
      return handleCallback(request, env);
    }
    if (method === "POST" && pathname === "/revoke") {
      return handleRevoke(request, env);
    }

    // A friendly root response makes "did my deploy work?" checkable in a
    // browser without exposing anything -- no secrets, no token logic here.
    if (method === "GET" && pathname === "/") {
      return new Response(
        "Y'allternative Living CMS sign-in service. Start at /auth via the /admin login button.",
        { status: 200, headers: { "Content-Type": "text/plain;charset=UTF-8" } }
      );
    }

    return new Response("Not found", { status: 404 });
  }
};

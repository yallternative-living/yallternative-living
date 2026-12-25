/**
 * @fileoverview "Is this address really on the newsletter list?" -- one read
 * against Kit (formerly ConvertKit), for POST /api/welcome-code.
 *
 * WHY
 * The welcome discount is promised to people who subscribe. The newsletter
 * form posts straight from the browser to app.kit.com (the footer form; the
 * Worker never sees a signup), so the Worker's only way to know an address
 * subscribed is to ask Kit. Without this read, /api/welcome-code minted a
 * first-order code for any address anybody typed on welcome.html.
 *
 * API
 * Kit v4: `GET https://api.kit.com/v4/subscribers?email_address=<a>&status=all`
 * with the account's v4 API key in `X-Kit-Api-Key`. The answer is
 * `{ subscribers: [{ email_address, state, ... }], pagination }`; `state` is
 * "active" for a confirmed subscriber (Kit's double opt-in has been clicked)
 * and "inactive", "cancelled", "bounced" or "complained" otherwise. Only
 * "active" counts.
 *
 * The key is a Worker SECRET (`KIT_API_KEY`), never a var: it can read and
 * edit the whole list.
 */

export const KIT_API_BASE = "https://api.kit.com/v4";

/**
 * @param {object} env needs KIT_API_KEY
 * @param {string} email an already-normalised address
 * @returns {Promise<"active"|"not-subscribed"|"unconfigured"|null>} `null`
 *   when Kit could not be asked (network, 5xx, an unreadable body) -- the
 *   caller must not turn that into "not subscribed", or an outage at Kit
 *   would quietly tell every real subscriber their code was on its way.
 */
export async function kitSubscriberStatus(env, email) {
  const key = env && typeof env.KIT_API_KEY === "string" ? env.KIT_API_KEY.trim() : "";
  if (!key) return "unconfigured";
  const wanted = String(email || "")
    .trim()
    .toLowerCase();
  if (!wanted) return "not-subscribed";
  let res;
  try {
    res = await fetch(
      `${KIT_API_BASE}/subscribers?email_address=${encodeURIComponent(wanted)}&status=all`,
      { headers: { Accept: "application/json", "X-Kit-Api-Key": key } }
    );
  } catch {
    return null;
  }
  if (!res || !res.ok) return null;
  let body;
  try {
    body = await res.json();
  } catch {
    return null;
  }
  if (!body || !Array.isArray(body.subscribers)) return null;
  const match = body.subscribers.find(
    (s) =>
      s &&
      typeof s.email_address === "string" &&
      s.email_address.trim().toLowerCase() === wanted &&
      s.state === "active"
  );
  return match ? "active" : "not-subscribed";
}

/**
 * Subscribes an email address to Kit via the v4 API.
 *
 * Calls `POST /v4/subscribers` with `{ email_address }`, and when `KIT_FORM_ID`
 * (or `options.formId`) is configured, also attaches the subscriber to that
 * form via `POST /v4/forms/{id}/subscribers`.
 *
 * @param {object} env needs KIT_API_KEY (and optional KIT_FORM_ID)
 * @param {string} email an already-normalised address
 * @param {{formId?: string}} [options]
 * @returns {Promise<{ok: boolean, state: "active"|"inactive"|"unconfigured"|"error", subscriber?: object}>}
 */
export async function kitSubscribe(env, email, options = {}) {
  const key = env && typeof env.KIT_API_KEY === "string" ? env.KIT_API_KEY.trim() : "";
  if (!key) return { ok: true, state: "unconfigured" };
  const wanted = String(email || "")
    .trim()
    .toLowerCase();
  if (!wanted) return { ok: false, state: "error" };

  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Kit-Api-Key": key
  };

  let res;
  try {
    res = await fetch(`${KIT_API_BASE}/subscribers`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email_address: wanted })
    });
  } catch {
    return { ok: false, state: "error" };
  }
  if (!res || !res.ok) return { ok: false, state: "error" };

  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const subscriber = body && body.subscriber && typeof body.subscriber === "object" ? body.subscriber : null;
  const state =
    subscriber && typeof subscriber.state === "string" && subscriber.state.trim()
      ? subscriber.state.trim().toLowerCase()
      : "active";

  const formIdRaw =
    (options && typeof options.formId === "string" ? options.formId : "") ||
    (env && typeof env.KIT_FORM_ID === "string" ? env.KIT_FORM_ID : "");
  const formId = formIdRaw.trim();
  if (formId) {
    let formRes;
    try {
      formRes = await fetch(`${KIT_API_BASE}/forms/${encodeURIComponent(formId)}/subscribers`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email_address: wanted })
      });
    } catch {
      return { ok: false, state: "error" };
    }
    if (!formRes || !formRes.ok) return { ok: false, state: "error" };
  }

  return {
    ok: true,
    state: state === "inactive" ? "inactive" : "active",
    ...(subscriber ? { subscriber } : {})
  };
}

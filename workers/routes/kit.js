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
export const KIT_FORM_BASE = "https://app.kit.com/forms";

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

function hasKitErrorPayload(body) {
  return Boolean(
    body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      (body.status === "error" ||
        Boolean(body.error) ||
        (Array.isArray(body.errors) ? body.errors.length > 0 : Boolean(body.errors)))
  );
}

function extractSubscriber(body) {
  return body &&
    body.subscriber &&
    typeof body.subscriber === "object" &&
    !Array.isArray(body.subscriber)
    ? body.subscriber
    : null;
}

function normalizeSubscriberState(subscriber) {
  return subscriber && typeof subscriber.state === "string" && subscriber.state.trim()
    ? subscriber.state.trim().toLowerCase()
    : "";
}

/**
 * Subscribes an email address to Kit.
 *
 * When `KIT_API_KEY` is configured, uses the Kit v4 API: calls
 * `POST /v4/subscribers` with `{ email_address }`, and when `KIT_FORM_ID` (or
 * `options.formId`) is also configured, attaches the subscriber to that form
 * via `POST /v4/forms/{id}/subscribers`.
 *
 * When `KIT_API_KEY` is NOT configured but `KIT_FORM_ID` (or `options.formId`)
 * IS set, falls back to Kit's public form endpoint
 * `POST https://app.kit.com/forms/{id}/subscriptions` (the same endpoint the
 * footer form previously submitted to directly) so signups are never silently
 * dropped before `KIT_API_KEY` is provisioned.
 *
 * When neither `KIT_API_KEY` nor `KIT_FORM_ID` is configured, fails closed
 * (`{ ok: false, state: "unconfigured" }`) instead of pretending the signup
 * succeeded.
 *
 * @param {object} env needs KIT_API_KEY and/or KIT_FORM_ID
 * @param {string} email an already-normalised address
 * @param {{formId?: string}} [options]
 * @returns {Promise<{ok: boolean, state: string, subscriber?: object}>}
 */
export async function kitSubscribe(env, email, options = {}) {
  const wanted = String(email || "")
    .trim()
    .toLowerCase();
  if (!wanted) return { ok: false, state: "error" };

  const key = env && typeof env.KIT_API_KEY === "string" ? env.KIT_API_KEY.trim() : "";
  const formIdRaw =
    (options && typeof options.formId === "string" ? options.formId : "") ||
    (env && typeof env.KIT_FORM_ID === "string" ? env.KIT_FORM_ID : "");
  const formId = formIdRaw.trim();

  if (!key) {
    if (!formId) return { ok: false, state: "unconfigured" };
    let formRes;
    try {
      formRes = await fetch(`${KIT_FORM_BASE}/${encodeURIComponent(formId)}/subscriptions`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({ email_address: wanted }).toString()
      });
    } catch {
      return { ok: false, state: "error" };
    }
    if (!formRes || !formRes.ok) return { ok: false, state: "error" };
    try {
      const formBody = await formRes.json();
      if (hasKitErrorPayload(formBody)) {
        return { ok: false, state: "error" };
      }
    } catch {
      // Kit's public form endpoint may answer with non-JSON on 2xx; treat ok status as accepted.
    }
    return { ok: true, state: "form-fallback" };
  }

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
    return { ok: false, state: "error" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || hasKitErrorPayload(body)) {
    return { ok: false, state: "error" };
  }
  let subscriber = extractSubscriber(body);
  let state = normalizeSubscriberState(subscriber) || "active";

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
    let formBody;
    try {
      formBody = await formRes.json();
    } catch {
      return { ok: false, state: "error" };
    }
    if (
      !formBody ||
      typeof formBody !== "object" ||
      Array.isArray(formBody) ||
      hasKitErrorPayload(formBody)
    ) {
      return { ok: false, state: "error" };
    }
    const formSubscriber = extractSubscriber(formBody);
    if (formSubscriber) subscriber = formSubscriber;
    const formState = normalizeSubscriberState(formSubscriber);
    if (formState) state = formState;
  }

  return {
    ok: true,
    state,
    ...(subscriber ? { subscriber } : {})
  };
}

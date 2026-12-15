import { apiError, json } from "../../lib/http.js";
import { cronAuthorized, runUpdatesCheck } from "../../lib/updates-check.js";
import { warmCityCache } from "../../lib/city-cache.js";
import { getSourceEvents } from "../../lib/zz-source-adapters.js";
import {
  subscribe,
  unsubscribe,
  updatesStore,
  validateSubscribe,
} from "../../lib/updates.js";

// Saved Shows stay localStorage-only (no server rows, no owner
// column — see encore-saved-local). This route additionally rides
// the email-updates signup (12-function Hobby cap: no new file):
//   GET  /api/saved?updates=status        -> {configured}
//   POST /api/saved?updates=subscribe     -> capture subscription
//   GET  /api/saved?updates=unsubscribe&token=… -> confirm page
//   POST /api/saved?updates=unsubscribe   -> delete (token in body)
// Emails live only in the Upstash store (lib/updates.js); without
// its env vars every updates action 503s and the client prompt
// never appears. Nothing here logs or returns an email address.

const unconfigured = () =>
  apiError(503, "updates_unconfigured", "Email updates aren't set up yet");

const htmlPage = (body) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>Encore — email updates</title></head>` +
      `<body style="background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:2rem">${body}</body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; form-action 'self'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    },
  );

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const action = url.searchParams.get("updates");
  if (action === "check") {
    // Daily cron only (vercel.json). Requires CRON_SECRET env;
    // Vercel cron sends it as a Bearer token. Never public.
    const auth = cronAuthorized(request, env);
    if (!auth.ok)
      return apiError(auth.reason === "cron_unconfigured" ? 503 : 401,
        auth.reason, "Checker not available");
    const store = updatesStore(env);
    if (!store) return unconfigured();
    try {
      const stats = await runUpdatesCheck({ store, env });
      // Same daily run warms recently-searched cities (Kim: fire
      // it off with the email check) — time-boxed inside
      // warmCityCache so total cron runtime stays sane.
      const cache = await warmCityCache({
        store, env, sourceImpl: getSourceEvents,
      }).catch(() => ({ warmed: 0, failures: 1 }));
      return json({ ok: true, ...stats, cache });
    } catch {
      return apiError(502, "check_failed", "Check failed");
    }
  }
  if (action === "status")
    return json({ configured: Boolean(updatesStore(env)) });
  if (action === "unsubscribe") {
    const token = (url.searchParams.get("token") ?? "").replace(/[^a-f0-9]/gi, "");
    // Confirm page: GET never mutates (mail scanners prefetch links).
    return htmlPage(
      `<h1 style="font-size:1.25rem">Stop Encore email updates?</h1>` +
        `<form method="post" action="/api/saved?updates=unsubscribe">` +
        `<input type="hidden" name="token" value="${token}">` +
        `<button type="submit" style="background:#1db954;border:0;border-radius:999px;padding:.6rem 1.2rem;font-weight:700">Unsubscribe</button>` +
        `</form>`,
    );
  }
  if (!env?.ENCORE_CACHE) return apiError(501, "not_implemented", "Saved sync disabled (no ENCORE_CACHE binding); use localStorage");
  return json({ saved: [], note: "KV read not wired yet" });
}

export async function onRequestPost({ request, env }) {
  const url = new URL(request.url);
  const action = url.searchParams.get("updates");
  const store = updatesStore(env);
  if (action === "subscribe") {
    if (!store) return unconfigured();
    let body;
    try {
      body = await request.json();
    } catch {
      return apiError(400, "validation", "Invalid JSON");
    }
    const valid = validateSubscribe(body);
    if (valid.error) return apiError(400, "validation", valid.error);
    try {
      const result = await subscribe(store, valid);
      return json({ ok: true, status: "pending", subscriptions: result.count });
    } catch {
      return apiError(502, "store_unavailable", "Couldn't save that — try again");
    }
  }
  if (action === "unsubscribe") {
    if (!store) return unconfigured();
    let token = url.searchParams.get("token") ?? "";
    if (!token) {
      const text = await request.text().catch(() => "");
      token = new URLSearchParams(text).get("token") ?? "";
      if (!token) {
        try { token = JSON.parse(text)?.token ?? ""; } catch { /* form body */ }
      }
    }
    try {
      const { removed } = await unsubscribe(store, token);
      if ((request.headers.get("accept") ?? "").includes("text/html")) {
        return htmlPage(
          `<p>${removed ? "You're unsubscribed. No more Encore emails." : "That link didn't match a subscription — you may already be unsubscribed."}</p>`,
        );
      }
      return json({ ok: true, removed });
    } catch {
      return apiError(502, "store_unavailable", "Couldn't unsubscribe — try again");
    }
  }
  return apiError(404, "not_found", "Unknown action");
}

export const onRequestPut = () => apiError(501, "not_implemented", "Saved sync write not wired yet");

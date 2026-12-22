// Vercel adapter: run the Cloudflare Pages Functions handlers in
// functions/api/* unchanged on Vercel's Node runtime, so the two hosts can
// never drift apart. Each api/*.js file is a 3-line wrapper around adapt();
// all logic stays in functions/ + lib/ (Web-standard fetch/Response, which
// Node >=20 provides natively; the `cf:` fetch options in lib/ are ignored
// by Node's fetch — verified locally).
//
// Conversion: Node (req, res) -> Web Request -> handler({request, env,
// params}) -> Web Response -> Node res. Cache-Control and the security
// headers from lib/http.js pass through untouched, so Vercel's CDN caches
// GETs on the same s-maxage/stale-while-revalidate terms as Cloudflare.
import { Readable } from "node:stream";
import { apiError, methodNotAllowed } from "./http.js";
import { recordApiError } from "./observability.js";

const MAX_BODY_BYTES = 64 * 1024; // saved-sync PUT is the only body route

// env for handlers: process.env (server-side only; set in the
// Vercel dashboard, never VITE_-prefixed — full table in README
// "Environment variables"): the four Stage A provider flags
// (ENCORE_ENABLE_ITUNES_PREVIEWS, ENCORE_ENABLE_DEEZER_PREVIEWS,
// ENCORE_ENABLE_SOUNDCLOUD_SCRAPE, ENCORE_ENABLE_BANDCAMP_SCRAPE,
// all false in prod), the rate-limit trio (ENCORE_RATE_LIMIT_MODE,
// ENCORE_API_DEGRADED, ENCORE_RATE_LIMIT_SECRET marked sensitive),
// and optional YOUTUBE_API_KEY (sensitive). The conditional sink
// names (ENCORE_SINK, ENCORE_SINK_ENV, ENCORE_HOST,
// AXIOM_INGEST_TOKEN, AXIOM_DATASET) are documented in README and
// stay unprovisioned until the sink wiring lands (ENCORE_SINK=off
// pre-armed first, production only); VERCEL_ENV is
// platform-provided, never hand-created. ENCORE_CACHE is a
// Cloudflare KV *binding*, not a string: strip it so /api/saved
// stays honestly 501 on Vercel instead of mistaking a stray env
// var for a wired KV store.
function handlerEnv(override) {
  const env = { ...(override ?? process.env) };
  delete env.ENCORE_CACHE;
  return env;
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) return null; // caller -> 413
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// route: a functions/api module ({ onRequestGet, onRequestPut, ... } or
// { onRequest }). opts.params(req, url) supplies Cloudflare-style route
// params (only source/[name] needs it); opts.env overrides process.env
// (tests).
export function adapt(route, opts = {}) {
  return async function vercelHandler(req, res) {
    let response;
    // Cloudflare-style waitUntil: handlers register background work
    // (e.g. stale city-cache revalidation) that must outlive the
    // response. Collected here and awaited after res.end() below —
    // the client/CDN already has the bytes; holding the invocation
    // open is what keeps the platform from killing the refresh.
    const background = [];
    const waitUntil = (p) => { background.push(Promise.resolve(p)); };
    try {
      const method = (req.method || "GET").toUpperCase();
      // No HEAD->GET fallback: HEAD must never run a fan-out handler
      // with the body dropped (zz-rate-limit-spec-1715 §2.3). Routes
      // that answer HEAD export onRequestHead; the rest get 405.
      const handler =
        route[`onRequest${method[0]}${method.slice(1).toLowerCase()}`] ??
        route.onRequest;
      if (!handler) {
        const allow = Object.keys(route)
          .filter((k) => k.startsWith("onRequest") && k !== "onRequest")
          .map((k) => k.slice("onRequest".length).toUpperCase())
          .join(", ");
        response = methodNotAllowed(allow || "GET");
      } else {
        const host = req.headers?.host || "localhost";
        const url = new URL(req.url || "/", `https://${host}`);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers || {})) {
          if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
          else if (v != null) headers.set(k, String(v));
        }
        let body;
        if (method !== "GET" && method !== "HEAD") {
          body = await readBody(req);
          if (body === null) {
            response = apiError(413, "validation", "Request body too large");
          } else if (body.length === 0) {
            body = undefined;
          }
        }
        if (!response) {
          const request = new Request(url, { method, headers, body });
          response = await handler({
            request,
            env: handlerEnv(opts.env),
            params: opts.params ? opts.params(req, url) : {},
            fetchImpl: fetch,
            waitUntil,
          });
        }
      }
    } catch (err) {
      // Never leak stacks/upstream detail to the client — and never
      // log the raw message either: it can embed upstream URLs with
      // query strings (zz-observability-1755 §2.3/§5.3). Count the
      // error class only; the counter API cannot carry the message.
      recordApiError(err);
      response = apiError(500, "internal", "Internal error");
    }

    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (req.method === "HEAD" || response.status === 204 || response.status === 304) {
      res.end();
    } else if (
      response.body &&
      /^audio\//i.test(response.headers.get("content-type") ?? "") &&
      typeof res.write === "function"
    ) {
      // Sampler byte proxy: pipe track bytes through instead of
      // buffering a whole song in function memory.
      await new Promise((resolve) => {
        const nodeStream = Readable.fromWeb(response.body);
        nodeStream.on("error", () => { res.end(); resolve(); });
        res.on?.("close", () => { nodeStream.destroy(); resolve(); });
        nodeStream.pipe(res);
        nodeStream.on("end", resolve);
      });
    } else {
      res.end(Buffer.from(await response.arrayBuffer()));
    }
    if (background.length) await Promise.allSettled(background);
  };
}

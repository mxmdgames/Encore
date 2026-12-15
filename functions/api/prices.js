import { json, requireParams, apiError, rateLimited } from "../../lib/http.js";
import { chargeCaller } from "../../lib/rate-limit.js";
import { vividPrice } from "../../lib/vivid.js";
import { verifyEvent, VERIFY_SOURCES } from "../../lib/verify.js";
// Vivid Seats lowest-price lookup (artifact enrichPrices parity, keyless).
// Unknown stays price:null = "Price not listed", never invented.
//
// verify=1 mode (2026-12-15, "check if it's sold out
// everytime"): live sold-out/price verification of ONE event
// against its source page, bypassing the city cache, result
// cached per event in Redis for exactly 30 minutes. Rides this
// route — Vercel Hobby 12-function cap, no new function file.
// Unknown stays status:"unknown" (couldn't verify), never faked.
export async function onRequestGet({ request, env, now }) {
  const sp = new URL(request.url).searchParams;
  if (sp.get("verify") === "1") {
    const { params, response } = requireParams(request, {
      url: { max: 500 }, source: { max: 20 },
      artist: { required: false }, city: { required: false },
      date: { required: false, max: 10 },
      state: { required: false, max: 2 }, venue: { required: false, max: 200 },
    });
    if (response) return response;
    if (!Object.hasOwn(VERIFY_SOURCES, params.source))
      return apiError(400, "validation", "Invalid query params",
        [{ path: "source", message: "unknown source" }]);
    const gate = await chargeCaller(request, "scrape", 3, env, now ?? Date.now());
    if (!gate.allowed) return rateLimited(gate.retryAfterSec);
    const body = await verifyEvent({
      url: params.url, source: params.source,
      artist: params.artist ?? "", date: params.date ?? null,
      city: params.city ?? null, state: params.state ?? null,
      venue: params.venue ?? "",
    }, { env });
    // Redis holds the 30m verification cache; CDN must not extend
    // it — no-store so every detail open asks, server decides.
    return json(body, {
      cache: "no-store",
      headers: { "X-Encore-Cache": body.cache },
    });
  }
  const { params, response } = requireParams(request, {
    artist: {}, city: { required: false }, date: { required: false, max: 10 },
    state: { required: false, max: 2 }, venue: { required: false, max: 200 },
  });
  if (response) return response;
  const gate = await chargeCaller(request, "scrape", 2, env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);
  const body = await vividPrice({
    artist: params.artist, date: params.date ?? null,
    city: params.city ?? null, state: params.state ?? null,
    venue: params.venue ?? "",
  });
  return json(
    { ...body, prices: body.price != null ? [{ price: body.price, url: body.url }] : [], query: params },
    { cache: body.coverage === "ok"
      ? "public, max-age=60, s-maxage=3600, stale-while-revalidate=600"
      : "public, max-age=60, s-maxage=300" });
}

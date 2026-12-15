// GET /api/lineup?url=&source=&name=&venue=&festival=1
// Detail-page bill backfill: fetch the event's own listing page
// (SSRF-allowlisted hosts only, lib/zz-source-adapters.js
// getEventLineup) and return its structured lineup. Frozen fields
// artists/lineupStatus/lineupSources mirror the artifact contract;
// status/degraded/reason/lineupCount/fetchedAt are additive.
//
// Honest-degrade contract (zz-api-lineup-spec-1715.md): ok/empty/
// unsupported -> 200 with tiered CDN TTLs (listed 1d s-maxage,
// partial/empty 6h, unsupported 6h); down/timeout -> 502 no-store
// with the same body shape, so an outage is never CDN-cached as a
// headliner-only bill and the shim's catch degrades exactly as it
// did when this route 404'd. Validation failures -> 400 no-store.
// No request headers/cookies are passed to the lib; nothing logged.
import { json, requireParams, apiError, rateLimited } from "../../lib/http.js";
import { chargeCaller } from "../../lib/rate-limit.js";
import { getEventLineup } from "../../lib/zz-source-adapters.js";

const SOURCES = ["Songkick", "Ticketmaster", "Eventbrite", "StubHub", "JamBase", "Dice"];
const CACHE = {
  listed: "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600",
  partial: "public, max-age=900, s-maxage=21600, stale-while-revalidate=3600",
  empty: "public, max-age=900, s-maxage=21600, stale-while-revalidate=3600",
  unsupported: "public, max-age=3600, s-maxage=21600",
};

export async function onRequestGet({ request, env, now }) {
  const { params: q, response } = requireParams(request, {
    url: { max: 500 },
    source: { max: 20 },
    name: { required: false, max: 200 },
    venue: { required: false, max: 200 },
    festival: { required: false, max: 1 },
  });
  if (response) return response;
  const issues = [];
  if (!SOURCES.includes(q.source))
    issues.push({ path: "source", message: "unknown source" });
  try { new URL(q.url); } catch { issues.push({ path: "url", message: "must be an absolute URL" }); }
  // festival: only "1" or absent. requireParams omits empty values, so
  // read the raw first value (duplicates: first wins, as everywhere).
  const festival = new URL(request.url).searchParams.get("festival");
  if (festival !== null && festival !== "1")
    issues.push({ path: "festival", message: "must be 1 or absent" });
  if (issues.length) return apiError(400, "validation", "Invalid query params", issues);
  const gate = await chargeCaller(request, "scrape", 4, env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);

  const body = await getEventLineup({
    url: q.url, source: q.source,
    name: q.name ?? "", venue: q.venue ?? "",
    isFestival: festival === "1",
  });
  if (body.status === "down" || body.status === "timeout")
    return json(body, { status: 502, cache: "no-store" });
  const cache = body.status === "ok" ? CACHE[body.lineupStatus] : CACHE[body.status];
  return json(body, { cache });
}

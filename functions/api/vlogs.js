import { apiError, json, requireParams, rateLimited } from "../../lib/http.js";
import { chargeCaller } from "../../lib/rate-limit.js";
import { getVlogs } from "../../lib/youtube.js";
// Per edition year + city token; explicit year required (2000-2100).
// YOUTUBE_API_KEY absent -> keyless search-scrape fallback (artifact parity).
export async function onRequestGet({ request, env, now }) {
  const { params, response } = requireParams(request, {
    festival: {}, year: { max: 4 }, city: { required: false }, state: { required: false, max: 2 },
  });
  if (response) return response;
  if (!/^\d{4}$/.test(params.year) || Number(params.year) < 2000 || Number(params.year) > 2100)
    return apiError(400, "validation", "year must be YYYY (2000-2100)", [{ path: "year", message: "YYYY" }]);
  const gate = await chargeCaller(request, "scrape", 4, env, now ?? Date.now());
  if (!gate.allowed) return rateLimited(gate.retryAfterSec);
  const body = await getVlogs(
    { festival: params.festival, year: params.year, city: params.city ?? null, state: params.state ?? null },
    { apiKey: env?.YOUTUBE_API_KEY });
  return json(body, { cache: body.coverage === "unconfigured"
    ? "public, max-age=60, s-maxage=3600"
    : "public, max-age=60, s-maxage=86400, stale-while-revalidate=3600" });
}

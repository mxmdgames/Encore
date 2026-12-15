import { apiError, json } from "../../../lib/http.js";
import { is2dpCoord, reverseGeocode } from "../../../lib/geo.js";
import { apiDegraded, chargeCaller } from "../../../lib/rate-limit.js";
// POST /api/geocode/reverse  { lat, lng }  (JSON body only)
// The user's 2dp cell travels in the body, never the URL, so it stays
// out of CDN cache keys and host access logs (1622 §5.1, geo-privacy
// step 5). No GET handler: a query-string cell is refused, not served.
// Private/no-store; upstream cf caching is off in lib/geo. Coords are
// re-rounded there as defence-in-depth, but >2dp input is rejected
// here (400) rather than laundered. Values are never echoed or logged.
const MAX_BODY_BYTES = 1024;

export async function onRequestPost({ request, env, now }) {
  const url = new URL(request.url);
  if (url.searchParams.has("lat") || url.searchParams.has("lng"))
    return apiError(400, "validation", "lat/lng must be sent in the request body, not the URL",
      [{ path: "lat", message: "body only" }]);
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type))
    return apiError(400, "validation", "Content-Type must be application/json");
  let text;
  try { text = await request.text(); } catch {
    return apiError(400, "validation", "Unreadable request body");
  }
  if (text.length > MAX_BODY_BYTES)
    return apiError(413, "validation", "Request body too large");
  let body;
  try { body = JSON.parse(text); } catch {
    return apiError(400, "validation", "Body must be JSON { lat, lng }");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return apiError(400, "validation", "Body must be JSON { lat, lng }");
  // Exact contract: { lat, lng } only — extra keys refused, and both
  // values JSON numbers (strings are not laundered into coords).
  const keys = Object.keys(body);
  if (keys.length !== 2 || !keys.includes("lat") || !keys.includes("lng"))
    return apiError(400, "validation", "Body must be exactly { lat, lng }");
  const { lat: rawLat, lng: rawLng } = body;
  if (typeof rawLat !== "number" || typeof rawLng !== "number" ||
      !is2dpCoord(rawLat) || !is2dpCoord(rawLng))
    return apiError(400, "validation", "lat/lng must be numbers rounded to 2 decimal places",
      [{ path: "lat", message: "2dp max" }, { path: "lng", message: "2dp max" }]);
  const lat = Number(rawLat), lng = Number(rawLng);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180)
    return apiError(400, "validation", "lat/lng out of range");
  // Per-caller geocode budget (zz-rate-limit-spec-1715 §4 row 4,
  // shared with forward geocode) + kill switch (§7). The cell is
  // never stored, so the budget is the only minting defense.
  const nowMs = now ?? Date.now();
  if (apiDegraded(env))
    return json({ place: null,
      message: "Location lookup failed — search a city instead.",
      fetchedAt: new Date(nowMs).toISOString() },
      { cache: "private, no-store" });
  const gate = await chargeCaller(request, "geocode", 1, env, nowMs);
  if (!gate.allowed)
    return json({ place: null,
      message: "Location lookup failed — search a city instead.",
      retryAfterSeconds: gate.retryAfterSec,
      fetchedAt: new Date(nowMs).toISOString() },
      { cache: "private, no-store",
        headers: { "Retry-After": String(gate.retryAfterSec) } });
  return json({ ...(await reverseGeocode(lat, lng)), fetchedAt: new Date().toISOString() },
    { cache: "private, no-store" });
}

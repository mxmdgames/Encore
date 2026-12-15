// Shared upstream fetch with manual, same-host-only HTTPS redirects
// (source-security F1, zz-source-security-prelaunch-1633.md §1).
// Web-standard only, imports nothing, so lib/geo.js,
// lib/zz-source-adapters.js, lib/itunes.js, lib/photos.js and
// lib/youtube.js can all use it without an import cycle.
//
// Policy (fail closed): at most `maxRedirects` hops; every hop must stay
// on the exact hostname of the initial request (www.<->apex is NOT
// same-host), https: only, no userinfo, no non-default port. Any policy
// failure throws an Error with `err.reason === "redirect"` and the
// offending target is never fetched. Callers map that reason to their
// own error type / degradation path.
//
// The caller's init (headers, cf cache options, signal) is passed
// unchanged on every hop, except `redirect` which is forced to
// "manual". Create any AbortSignal.timeout once before calling so the
// whole chain shares one time budget.

const FOLLOWABLE = new Set([301, 302, 303, 307, 308]);
// Whitespace/control/DEL/backslash in a Location header: the URL parser
// silently strips tabs/newlines and treats "\" as "/" on special
// schemes, so reject before parsing rather than trusting normalization.
const BAD_LOCATION_RE = /[\s\u0000-\u001f\u007f\\]/;

const redirectError = () => {
  const err = new Error("redirect");
  err.reason = "redirect";
  return err;
};

const cancelBody = (res) => {
  try { res?.body?.cancel?.()?.catch?.(() => {}); } catch { /* mock/closed body */ }
};

// Resolves { res, finalUrl } for the first non-redirect response (any
// status — callers classify http_<status> themselves). Throws
// reason:"redirect" on any redirect-policy failure; fetchImpl's own
// errors (timeout/connect) propagate unchanged.
export async function fetchSameHost(fetchImpl, url, init = {}, maxRedirects = 3) {
  let initial;
  try { initial = new URL(url); } catch { throw redirectError(); }
  // Defense in depth: the initial URL is a hardcoded literal today, but
  // assert the same shape so a future caller cannot widen this.
  if (initial.protocol !== "https:" || initial.username || initial.password || initial.port)
    throw redirectError();
  initial.hash = "";
  const initialHostname = initial.hostname;
  let current = initial.href;
  const visited = new Set([current]);
  let followed = 0;
  for (;;) {
    const res = await fetchImpl(current, { ...init, redirect: "manual" });
    if (!res || !FOLLOWABLE.has(res.status)) return { res, finalUrl: current };
    // A followable status beyond the hop cap is a policy failure, not a
    // response the caller should classify.
    if (followed >= maxRedirects) { cancelBody(res); throw redirectError(); }
    let location = null;
    try { location = res.headers?.get?.("location") ?? null; } catch { location = null; }
    cancelBody(res); // redirect bodies are never read
    if (typeof location !== "string" || location.length === 0 ||
        BAD_LOCATION_RE.test(location))
      throw redirectError();
    let next;
    try { next = new URL(location, current); } catch { throw redirectError(); }
    if (next.protocol !== "https:" || next.hostname !== initialHostname ||
        next.username || next.password || next.port)
      throw redirectError();
    next.hash = ""; // fragment never rides along; Location query is authoritative
    if (visited.has(next.href)) throw redirectError(); // loop dies before re-fetch
    visited.add(next.href);
    current = next.href;
    followed++;
  }
}

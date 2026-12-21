// CORS for the public sampler API (DJ deck cross-origin search/remix).
// Scope is deliberately narrow: only /api/sampler opts in (see
// functions/api/sampler.js). The payload is public catalog data and
// public stream bytes — no credentials, no cookies, no personal
// data — so a wildcard origin is safe and lets any DJ-deck host
// (GitHub Pages, artifact preview) read it. Rate limiting and the
// SoundCloud circuit breaker still gate every request server-side.
export const SAMPLER_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Retry-After, X-Encore-Cache",
  "Access-Control-Max-Age": "86400",
  // Overrides the same-origin/same-site CORP defaults: without this
  // the browser blocks cross-origin reads even with ACAO present.
  "Cross-Origin-Resource-Policy": "cross-origin",
};

// Return a copy of `response` carrying the sampler CORS headers.
// Existing headers are preserved except CORP, which the CORS set
// intentionally replaces.
export function withSamplerCors(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SAMPLER_CORS_HEADERS))
    headers.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function samplerPreflight() {
  return new Response(null, {
    status: 204,
    headers: { ...SAMPLER_CORS_HEADERS, "Cache-Control": "public, max-age=86400" },
  });
}

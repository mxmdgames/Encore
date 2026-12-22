// Aggregate source attribution buckets (Weekly Intent analytics).
//
// Privacy contract: only the bucket enum below is ever counted or
// stored (encore:stats daily hash fields like browses_src_organic).
// The raw referrer, utm values, and landing URL are classified in
// the browser at landing time and never sent or stored; the server
// re-validates the enum and discards anything else. No per-user
// tracking, no IP storage, no cookies. DNT/GPC visitors are not
// counted at all (client skips, server re-checks headers).
//
// Buckets: organic (SEO/search), youtube, instagram, tiktok,
// facebook, share (user shares / other social), email, direct
// (typed/bookmark/unknown), venue (venue pages / distributed links).

export const SOURCE_BUCKETS = [
  "organic", "youtube", "instagram", "tiktok", "facebook",
  "share", "email", "direct", "venue",
];
const BUCKET_SET = new Set(SOURCE_BUCKETS);

/** Valid bucket enum or null. Server-side gate for client input. */
export function validSourceBucket(value) {
  return typeof value === "string" && BUCKET_SET.has(value) ? value : null;
}

// Explicit campaign tags win over referrer heuristics. Values are
// matched against allowlists only; the raw value is never kept.
const TAG_BUCKETS = new Map([
  ["youtube", "youtube"], ["yt", "youtube"],
  ["email", "email"], ["newsletter", "email"], ["mail", "email"],
  ["instagram", "instagram"], ["ig", "instagram"],
  ["tiktok", "tiktok"], ["tt", "tiktok"],
  ["facebook", "facebook"], ["fb", "facebook"],
  ["share", "share"], ["shared", "share"], ["social", "share"],
  ["venue", "venue"], ["venues", "venue"],
  ["organic", "organic"], ["seo", "organic"], ["search", "organic"],
  ["google", "organic"], ["bing", "organic"],
  ["duckduckgo", "organic"], ["yahoo", "organic"],
  ["direct", "direct"],
]);

const SEARCH_HOSTS =
  /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|ecosia\.org|search\.brave\.com|startpage\.com|kagi\.com)$/;
const SOCIAL_HOSTS =
  /(^|\.)(reddit\.com|x\.com|twitter\.com|threads\.net|bsky\.app|mastodon\.social)$/;
const MAIL_HOSTS =
  /(^|\.)(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com|mail\.proton\.me)$/;

/**
 * Classify a landing into one bucket. Pure.
 * Input: { referrer, search, pathname } — all optional strings,
 * read in the browser; nothing here is persisted by callers
 * except the returned enum.
 */
export function classifySourceBucket({ referrer, search, pathname } = {}) {
  let params;
  try {
    params = new URLSearchParams(String(search ?? "").replace(/^\?/, ""));
  } catch {
    params = new URLSearchParams();
  }
  for (const key of ["utm_source", "ref", "src", "source"]) {
    const bucket = TAG_BUCKETS.get(
      String(params.get(key) ?? "").trim().toLowerCase());
    if (bucket) return bucket;
  }
  const medium = String(params.get("utm_medium") ?? "").trim().toLowerCase();
  if (medium === "email") return "email";
  if (medium === "organic" || medium === "seo") return "organic";
  if (medium === "social" || medium === "share") return "share";

  // Venue SEO pages are venue-attributed landings.
  if (/^\/venue\//.test(String(pathname ?? ""))) return "venue";

  let host = "";
  try {
    host = new URL(String(referrer ?? "")).hostname.toLowerCase();
  } catch { /* no/garbled referrer: fall through to link shape */ }
  if (host) {
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return "youtube";
    if (/(^|\.)instagram\.com$/.test(host)) return "instagram";
    if (/(^|\.)tiktok\.com$/.test(host)) return "tiktok";
    if (/(^|\.)facebook\.com$/.test(host)) return "facebook";
    if (MAIL_HOSTS.test(host)) return "email"; // before search: mail.google.com
    if (SEARCH_HOSTS.test(host)) return "organic";
    if (SOCIAL_HOSTS.test(host)) return "share";
    // Same-site referrer: the visitor came through an Encore
    // surface that carries no session bucket (SEO/share pages are
    // static). Attribute to that surface, not "direct": venue
    // pages -> venue, artist share pages -> share, a Hear/play
    // deep link from a guide -> organic (SEO funnel). A plain
    // same-site navigation with no play intent stays direct.
    if (host === "encoreroo.com" || host === "www.encoreroo.com") {
      let refPath = "";
      try { refPath = new URL(String(referrer)).pathname; } catch {}
      if (/^\/venue\//.test(refPath)) return "venue";
      if (/^\/artist\//.test(refPath)) return "share";
      if (params.has("ev") || params.get("play") === "lineup" ||
          params.get("play") === "tonight")
        return "organic";
      return "direct";
    }
  }

  // Encore share-link shape (night/playlist links carry play intent
  // and/or a specific event): a recipient opening one is a share
  // landing even when the messenger stripped the referrer.
  if (params.has("ev") || params.get("play") === "lineup" ||
      params.get("play") === "tonight")
    return "share";

  return "direct";
}

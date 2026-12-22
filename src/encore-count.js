// Aggregate-only product counters: enum label + source bucket
// enum only, no IDs, DNT/GPC skip. The bucket is classified once
// per tab session from the landing referrer/URL (lib/source-
// bucket.js) and kept in sessionStorage as the bare enum — the
// raw referrer/URL is never sent or stored. Session-scoped so a
// save/click later in the same visit attributes to the channel
// that brought the visit; nothing persists across sessions.
import {
  classifySourceBucket, validSourceBucket,
} from "../lib/source-bucket.js";

const BUCKET_KEY = "encore-source-bucket";
let bucketCache = null;

export function sourceBucket() {
  if (bucketCache) return bucketCache;
  try {
    const kept = validSourceBucket(sessionStorage.getItem(BUCKET_KEY));
    if (kept) return (bucketCache = kept);
    const bucket = classifySourceBucket({
      referrer: document.referrer,
      search: window.location.search,
      pathname: window.location.pathname,
    });
    try { sessionStorage.setItem(BUCKET_KEY, bucket); } catch { /* private mode */ }
    return (bucketCache = bucket);
  } catch {
    return (bucketCache = "direct");
  }
}

export function countEvent(k) {
  try {
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl) return;
    fetch("/api/saved?updates=count", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ k, s: sourceBucket() }) }).catch(() => {});
  } catch {}
}

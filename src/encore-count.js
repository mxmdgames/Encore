// Aggregate-only product counters: enum label only, no IDs, DNT/GPC skip.
export function countEvent(k) {
  try {
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl) return;
    fetch("/api/saved?updates=count", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ k }) }).catch(() => {});
  } catch {}
}

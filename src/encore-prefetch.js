// Prefetch selection guardrails (zz-prefetch-expiry-1730.md §§4-5.3).
//
// Hosting is mint-free today: sampler/meta are iTunes-only and no signed
// preview URL is ever produced before a tap. These helpers keep it that
// way when/if a signed-URL provider is wired: prefetch/meta warm durable
// data only, keyed to what is actually displayed, claimed once per artist,
// and the sampler leg is intent-only under Save-Data. Signed URLs must be
// resolved at intent/play (one track ahead), never prefetched for a grid.
//
// Window semantics: only the first `maxArtists` unique artists in
// DISPLAYED order are eligible, and already-attempted artists count
// toward that window. A list-identity change with the same displayed top
// window (e.g. a price-map update re-creating the events array) therefore
// claims nothing new — no re-run fan-out to ranks 13+/37+ — while a
// filter/sort that brings a new artist into the window claims exactly
// that artist. Claiming pre-marks the attempted set synchronously, before
// any await, so overlapping effect runs cannot double-fetch an artist.

export const SAMPLER_PREFETCH_LIMIT = 12;

export function claimDisplayedArtists(displayedEvents, attempted, maxArtists) {
  const limit = Math.max(0, Math.floor(Number(maxArtists)) || 0);
  if (!Array.isArray(displayedEvents) || !(attempted instanceof Set) || limit === 0)
    return [];
  const seen = new Set();
  const claimed = [];
  for (const event of displayedEvents) {
    const artist = typeof event?.artist === "string" ? event.artist : "";
    if (!artist || seen.has(artist)) continue;
    seen.add(artist);
    if (seen.size > limit) break;
    if (attempted.has(artist)) continue;
    attempted.add(artist);
    claimed.push(artist);
  }
  return claimed;
}

// Save-Data profile: sampler prefetch is intent-only at every rank
// (zz-prefetch-expiry-1730.md §4 — also the expiry-correct profile: nothing
// is fetched, let alone minted, before intent). Only an explicit
// saveData === true disables prefetch; a missing/unknown connection API
// keeps today's behaviour. The tap path is untouched either way, so every
// play still fetches and plays audibly on demand. Callers must check this
// BEFORE claiming, so a Save-Data session does not burn the attempted set.
export function samplerPrefetchAllowed(connection) {
  return connection?.saveData !== true;
}

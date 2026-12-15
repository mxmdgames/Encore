import {
  isPlaceholderVenue,
  isPlaceholderPlace,
  displayVenueName,
} from "./encore-placeholder-venue.js";

// Maps search-tier links (zz-maps-fix-1805.md slice 1: §1, §2, §3.1,
// §4, §6). Pure: no DOM, no fetch, no storage, no geolocation.
// Placeholder gating is Tier M of the shared predicate
// (encore-placeholder-venue.js, zz-saved-healing-edge.md §5):
// exact sentinels + punctuation-delimiter suffixes only — a plain
// space after a head word is a name ("TBA Brooklyn", "Unknown
// Pleasures" link), while ambiguous bare words ("Unknown", "NA")
// still suppress the link. Display copy consumes the same tier
// via displayVenueName, re-exported here for existing consumers.
//
// The data model carries no street address, so every link here is a
// venue+city *search*, labelled as a search — never a routing
// endpoint or label (that tier returns only with street data, §7).
//
// Invariants:
// - Eligible => BOTH providers (Google first, Apple second), no
//   platform/UA gating. Ineligible => null, render neither.
// - Destination-only: hrefs are built solely from venue/city/state.
//   Coordinates are deliberately NOT an input, so a TBA venue can
//   never fall back to a (possibly city-centroid or spliced) pin.
//   No origin/saddr/travelmode/ll/z/tracking params, ever.
// - Whole destination through one encodeURIComponent.

export { isPlaceholderVenue, isPlaceholderPlace, displayVenueName };

function cleanText(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/\s+/g, " ");
  return cleaned === "" ? null : cleaned;
}

function validState(state) {
  if (typeof state !== "string") return null;
  const code = state.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

// mapsLinks({venue, city, state}) -> {tier, google, apple} | null
// Decision table (§1): placeholder/missing venue => null regardless
// of anything else; missing/empty/placeholder city => null (no
// venue-only weak search); otherwise the search-tier pair, with the
// state segment appended only when it is a valid 2-letter code (§6).
export function mapsLinks(event) {
  if (!event || typeof event !== "object") return null;
  if (isPlaceholderVenue(event.venue)) return null;
  if (isPlaceholderPlace(event.city)) return null;

  const venue = cleanText(event.venue);
  const city = cleanText(event.city);
  if (venue === null || city === null) return null;
  const state = validState(event.state);

  const dest = [venue, city, ...(state ? [state] : [])].join(", ");
  const encoded = encodeURIComponent(dest);

  return {
    tier: "search",
    google: {
      href: `https://www.google.com/maps/search/?api=1&query=${encoded}`,
      label: `Search for ${venue} in Google Maps ↗`,
      ariaLabel: `Search for ${venue}, ${city} in Google Maps (opens in a new tab)`,
    },
    apple: {
      href: `https://maps.apple.com/?q=${encoded}`,
      label: `Search for ${venue} in Apple Maps ↗`,
      ariaLabel: `Search for ${venue}, ${city} in Apple Maps (opens in a new tab)`,
    },
  };
}

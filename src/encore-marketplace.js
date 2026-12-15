import { isPlaceholderPlace } from "./encore-placeholder-venue.js";

// Facebook Marketplace ticket search (product directive 2026-12-14:
// "Also be able to search Facebook marketplace for tickets").
// Outbound deep link ONLY: a runtime-constructed Marketplace search
// URL built from this event's name + its venue city. No scraping, no
// in-app listings, no prices/counts/availability claims, no login
// handling, no personal info, and no user coordinates/origin — the
// only inputs are the event name and the venue's own city, taken
// verbatim (suburb-truthful: an Avondale show searches "Avondale",
// never the searched metro).
//
// URL pattern (prior swarm reports zz-marketplace-verify-1619 /
// zz-marketplace-decision-0112, evaluated at pattern level):
//   https://www.facebook.com/marketplace/search/?query={name} tickets {city}
// The city-slug variant (/marketplace/<slug>/search/) was ruled
// broken — slugs are undocumented/irregular and a wrong slug
// silently redirects to the visitor's geography — and radius/price
// params are ignored in favour of the account's saved location.
// So the city here is a search keyword only, Facebook controls the
// actual search location, and the copy says exactly that instead of
// claiming "near {city}".
//
// Pure: no DOM, no fetch, no storage, no geolocation. Total: never
// throws. Returns null (render nothing) when the event name or the
// venue city is missing/placeholder — a generic or metro-substituted
// search would mislead, so there is no fallback link.

const MAX_NAME_CHARS = 120;
const MAX_CITY_CHARS = 60;

// Anti-scam / honesty copy shown adjacent to the link. Ticket sales
// on Marketplace are restricted to approved sellers and
// person-to-person payments have no Facebook buyer protection, so
// the warning names both facts plus the screenshot/QR and
// payment-rail scam mechanics — do not trim those sentences as
// redundant with can't-verify. The label names it a peer-to-peer
// resale *search*, without claiming inventory exists.
export const MARKETPLACE_WARNING =
  "Peer-to-peer resale — Encore hasn't checked Marketplace and can't verify any listing, seller, or ticket. " +
  "Ticket sales are restricted to approved sellers, and person-to-person ticket payments aren't covered by Facebook buyer protection. " +
  "Facebook sets the search location and may require login, so confirm city, date, venue, and transfer method. " +
  "A screenshot, PDF, or QR photo isn't proof — don't pay until it's in your official ticket account. " +
  "Never pay by wire, gift card, Zelle, Venmo, Cash App, or crypto, and walk away from pressure to pay fast.";

function cleanText(value, maxChars) {
  if (typeof value !== "string") return null;
  // Strip control characters, collapse whitespace. Diacritics and
  // punctuation in artist names (Björk, AC/DC, Earth, Wind & Fire)
  // are kept verbatim — encodeURIComponent handles them safely and
  // Facebook search matches the real spelling better than an
  // ASCII-folded guess.
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (cleaned === "" || cleaned.length > maxChars) return null;
  // A name/city with no letters or digits cannot be a real search.
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return null;
  return cleaned;
}

// marketplaceTicketSearch({name, artist, city}) ->
//   {href, label, ariaLabel, warning, query} | null
// Event name wins over artist (festivals search by festival name);
// city is the venue's filed city, never a searched-place substitute.
export function marketplaceTicketSearch(event) {
  if (!event || typeof event !== "object") return null;
  // A placeholder name ("TBA", "To be announced", …) is not a real
  // search either; fall through to a real artist, else no link.
  const name =
    [event.name, event.artist]
      .map((value) => cleanText(value, MAX_NAME_CHARS))
      .find((value) => value !== null && !isPlaceholderPlace(value)) ?? null;
  if (name === null) return null;
  if (isPlaceholderPlace(event.city)) return null;
  const city = cleanText(event.city, MAX_CITY_CHARS);
  if (city === null) return null;
  // A coordinate-shaped "city" is never a venue city — suppress
  // rather than put coordinates in the outbound query.
  if (/^-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+$/.test(city)) return null;

  const query = `${name} tickets ${city}`;
  return {
    href: `https://www.facebook.com/marketplace/search/?query=${encodeURIComponent(query)}`,
    label: "Resale search on Facebook Marketplace ↗",
    // Comma, not "in {city}": the city is a search keyword and
    // Facebook sets the actual search location (see warning).
    ariaLabel:
      `Search Facebook Marketplace for ${name} tickets, ${city} — ` +
      "peer-to-peer resale, opens in a new tab, Facebook login may be required",
    warning: MARKETPLACE_WARNING,
    query,
  };
}

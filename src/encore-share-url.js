// Share-URL minting for artist/venue share pages
// (/artist/<city>/<slug>, /venue/<city>/<slug>, rendered server-side
// by lib/seo-pages.js). Pure: no DOM, no fetch, no storage.
//
// Fail-closed by construction: a share path is minted only when the
// browse place maps to a known SEO city (exact, or a named metro
// suburb whose shows are in that city's pool) AND the artist is not
// generic-gated. Otherwise null, and the caller falls back to the
// night link (which preserves autoplay intent). A wrong-city or
// generic-artist share page 404s server-side, so never guess.
//
// slugifyName must match lib/seo-pages.js slugify/normName exactly:
// diacritics stripped, & -> and, leading "the" dropped, punctuation
// collapsed to single spaces, then spaces to hyphens.
import { isGenericArtistName } from "../lib/generic-gate.js";

export const slugifyName = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, "-");

// SEO cities (lib/seo-pages.js CITIES) by "city|ST", plus metro
// suburbs whose listings live in that city's pool. State must match:
// Newport, KY is Cincinnati's river bank; Newport Beach, CA is not.
const SEO_CITY_BY_PLACE = new Map(Object.entries({
  "phoenix|AZ": "phoenix",
  "tempe|AZ": "phoenix", "mesa|AZ": "phoenix", "scottsdale|AZ": "phoenix",
  "chandler|AZ": "phoenix", "glendale|AZ": "phoenix", "peoria|AZ": "phoenix",
  "gilbert|AZ": "phoenix", "surprise|AZ": "phoenix", "avondale|AZ": "phoenix",
  "louisville|KY": "louisville",
  "denver|CO": "denver", "boulder|CO": "denver", "aurora|CO": "denver",
  "lakewood|CO": "denver", "englewood|CO": "denver", "littleton|CO": "denver",
  "tucson|AZ": "tucson", "south tucson|AZ": "tucson",
  "oro valley|AZ": "tucson", "marana|AZ": "tucson",
  "cincinnati|OH": "cincinnati", "newport|KY": "cincinnati",
  "covington|KY": "cincinnati", "norwood|OH": "cincinnati",
  "colorado springs|CO": "colorado-springs",
  "albuquerque|NM": "albuquerque",
  "portland|OR": "portland", "beaverton|OR": "portland",
  "gresham|OR": "portland", "vancouver|WA": "portland",
  "atlanta|GA": "atlanta", "decatur|GA": "atlanta",
  "east point|GA": "atlanta", "marietta|GA": "atlanta",
  "philadelphia|PA": "philadelphia", "camden|NJ": "philadelphia",
  "upper darby|PA": "philadelphia",
  "washington|DC": "washington-dc", "arlington|VA": "washington-dc",
  "alexandria|VA": "washington-dc", "silver spring|MD": "washington-dc",
  "bethesda|MD": "washington-dc",
}));

export function seoCitySlug(place) {
  if (!place || typeof place !== "object") return null;
  const city = String(place.city ?? "").trim().toLowerCase();
  const state = String(place.state ?? "").trim().toUpperCase();
  if (!city || !state) return null;
  return SEO_CITY_BY_PLACE.get(`${city}|${state}`) || null;
}

// eventSharePath(event, place) -> "/artist/<city>/<slug>" |
// "/venue/<city>/<slug>" | null. Artist first (the bill is the
// shareable unit); venue when the artist name is generic-gated but
// the room is real. Placeholder venues never mint.
// Mirrors lib/seo-pages.js NON_CONCERT (share pool strips these, so
// a pretty URL for one would 404). Keep in sync with that list.
const NON_CONCERT = /\b(trivia|karaoke|open mic|lights under|holiday (light|lights|pop[- ]?up)|pop[- ]?up bar|gingerbread|stand[- ]?up comedy|comedy (show|night|special)|paint (and|&|n) sip|sip and paint|bingo|movie (night|screening)|film screening|watch party|light display|christmas lights|craft (fair|market)|farmers market|(ladies|girls|guys) night|theme(d)? (club )?night|dueling pianos|magic show|variety show|volunteer orientation|orientation|workshop|seminar|volunteer (training|shift|meeting))\b/i;

export function eventSharePath(event, place, isPlaceholderVenue, todayIso) {
  // Event's own city first: saved shows can be shared while browsing
  // another city; browse place must not mint a wrong-city 404.
  const citySlug = seoCitySlug(event) || seoCitySlug(place);
  if (!citySlug || !event) return null;
  if (NON_CONCERT.test(`${event.artist || ""} ${event.name && event.name !== event.artist ? event.name : ""}`)) return null;
  // Server pool is today..today+60 in city tz; mint only inside
  // today..today+59 so tz/recipient delay cannot strand the link.
  const today = todayIso || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(event.date || "")) return null;
  const horizon = new Date(`${today}T12:00:00Z`); horizon.setUTCDate(horizon.getUTCDate() + 59);
  const floor = new Date(`${today}T12:00:00Z`); floor.setUTCDate(floor.getUTCDate() - 1);
  // UTC date rolls over during US evening; tonight must still mint.
  if (event.date < floor.toISOString().slice(0, 10) || event.date > horizon.toISOString().slice(0, 10)) return null;
  if (Number.isNaN(Date.parse(`${event.date}T12:00:00Z`))) return null;
  const artist = String(event.artist ?? "").trim();
  if (artist && !isGenericArtistName(artist)) {
    const slug = slugifyName(artist);
    if (slug) return `/artist/${citySlug}/${slug}`;
  }
  const venue = String(event.venue ?? "").trim();
  if (venue && !(typeof isPlaceholderVenue === "function" && isPlaceholderVenue(venue))) {
    const slug = slugifyName(venue);
    if (slug) return `/venue/${citySlug}/${slug}`;
  }
  return null;
}

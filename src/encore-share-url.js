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

// Server share pool is today..today+60 in city tz; mint only
// inside today..today+59 so tz/recipient delay cannot strand the
// link. UTC date rolls over during US evening; the floor is
// today-1 so tonight still mints.
function inShareWindow(date, todayIso) {
  const today = todayIso || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return false;
  if (Number.isNaN(Date.parse(`${date}T12:00:00Z`))) return false;
  const horizon = new Date(`${today}T12:00:00Z`); horizon.setUTCDate(horizon.getUTCDate() + 59);
  const floor = new Date(`${today}T12:00:00Z`); floor.setUTCDate(floor.getUTCDate() - 1);
  return date >= floor.toISOString().slice(0, 10) && date <= horizon.toISOString().slice(0, 10);
}

export function eventSharePath(event, place, isPlaceholderVenue, todayIso) {
  // Event's own city first: saved shows can be shared while browsing
  // another city; browse place must not mint a wrong-city 404.
  const citySlug = seoCitySlug(event) || seoCitySlug(place);
  if (!citySlug || !event) return null;
  if (NON_CONCERT.test(`${event.artist || ""} ${event.name && event.name !== event.artist ? event.name : ""}`)) return null;
  if (!inShareWindow(event.date, todayIso)) return null;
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

// Embed player snippet for an event: the iframe third-party sites
// paste to embed this event's artist/venue player. Fail-closed
// exactly like eventSharePath — the embed route only exists where
// a share page exists (same city/slug/window/generic gates), so a
// null share path mints no snippet. The snippet format is shared
// with the oEmbed endpoint (lib/embed-player.js embedIframeHtml);
// src/encore-share-url.test.mjs pins the two together.
export function embedSnippetFor(event, place, isPlaceholderVenue, todayIso) {
  const path = eventSharePath(event, place, isPlaceholderVenue, todayIso);
  if (!path) return null;
  return `<iframe src="https://encoreroo.com/embed${path}" width="100%" height="166" frameborder="0" allow="autoplay; encrypted-media" title="Encore player"></iframe>`;
}

// Curated venue pages (lib/seo-pages.js VENUES): the bare
// /venue/<slug> route renders for every curated slug regardless of
// current listings — only an unknown slug 404s. Mirror of that map
// (slug, pool city slug, display city, name + aliases); keep in
// sync with seo-pages.js. Keys are slugifyName-spaced so matching
// uses the same normalization as the server's canonicalVenueKey
// for plain house names.
const CURATED_VENUE_PAGES = [
  ["crescent-ballroom", "phoenix", "Phoenix", ["Crescent Ballroom"]],
  ["valley-bar", "phoenix", "Phoenix", ["Valley Bar"]],
  ["the-rebel-lounge", "phoenix", "Phoenix", ["The Rebel Lounge", "Rebel Lounge"]],
  ["the-van-buren", "phoenix", "Phoenix", ["The Van Buren", "Van Buren"]],
  ["marquee-theatre", "phoenix", "Tempe", ["Marquee Theatre", "Marquee Theater"]],
  ["yucca-tap-room", "phoenix", "Tempe", ["Yucca Tap Room"]],
  ["headliners-music-hall", "louisville", "Louisville", ["Headliners Music Hall", "Headliners"]],
  ["mercury-ballroom", "louisville", "Louisville", ["Mercury Ballroom"]],
  ["zanzabar", "louisville", "Louisville", ["Zanzabar"]],
  ["the-whirling-tiger", "louisville", "Louisville", ["The Whirling Tiger", "Whirling Tiger"]],
  ["ogden-theatre", "denver", "Denver", ["Ogden Theatre", "Ogden Theater"]],
  ["larimer-lounge", "denver", "Denver", ["Larimer Lounge", "The Larimer Lounge"]],
  ["mission-ballroom", "denver", "Denver", ["Mission Ballroom"]],
  ["hi-dive", "denver", "Denver", ["Hi-Dive", "Hi Dive"]],
  ["rialto-theatre", "tucson", "Tucson", ["Rialto Theatre", "Rialto Theater"]],
  ["club-congress", "tucson", "Tucson", ["Club Congress"]],
  ["191-toole", "tucson", "Tucson", ["191 Toole", "191 E. Toole", "191 E Toole"]],
  ["groundworks", "tucson", "Tucson", ["Groundworks", "Groundworks Tucson"]],
  ["fox-tucson-theatre", "tucson", "Tucson", ["Fox Tucson Theatre", "Fox Theatre Tucson"]],
  ["la-rosa", "tucson", "Tucson", ["La Rosa", "La Rosa Tucson"]],
  ["century-room", "tucson", "Tucson", ["The Century Room", "Century Room"]],
  ["bogarts", "cincinnati", "Cincinnati", ["Bogart's", "Bogarts"]],
  ["taft-theatre", "cincinnati", "Cincinnati", ["Taft Theatre", "Taft Theater"]],
  ["southgate-house-revival", "cincinnati", "Newport", ["Southgate House Revival", "The Southgate House Revival"]],
  ["ludlow-garage", "cincinnati", "Cincinnati", ["Ludlow Garage"]],
  ["megacorp-pavilion", "cincinnati", "Newport", ["MegaCorp Pavilion", "Megacorp Pavilion"]],
  ["memorial-hall-cincinnati", "cincinnati", "Cincinnati", ["Memorial Hall", "Memorial Hall Cincinnati"]],
  ["northside-tavern", "cincinnati", "Cincinnati", ["Northside Tavern"]],
  ["mississippi-studios", "portland", "Portland", ["Mississippi Studios"]],
  ["wonder-ballroom", "portland", "Portland", ["Wonder Ballroom"]],
  ["holocene", "portland", "Portland", ["Holocene"]],
  ["polaris-hall", "portland", "Portland", ["Polaris Hall"]],
  ["the-earl", "atlanta", "Atlanta", ["The Earl", "Earl"]],
  ["star-community-bar", "atlanta", "Atlanta", ["Star Community Bar", "Star Bar"]],
  ["the-drunken-unicorn", "atlanta", "Atlanta", ["The Drunken Unicorn", "Drunken Unicorn"]],
  ["union-transfer", "philadelphia", "Philadelphia", ["Union Transfer"]],
  ["johnny-brendas", "philadelphia", "Philadelphia", ["Johnny Brenda's", "Johnny Brendas"]],
  ["underground-arts", "philadelphia", "Philadelphia", ["Underground Arts"]],
  ["kung-fu-necktie", "philadelphia", "Philadelphia", ["Kung Fu Necktie"]],
  ["930-club", "washington-dc", "Washington", ["9:30 Club", "930 Club"]],
  ["black-cat", "washington-dc", "Washington", ["Black Cat"]],
  ["songbyrd", "washington-dc", "Washington", ["Songbyrd", "Songbyrd Music House"]],
  ["dc9", "washington-dc", "Washington", ["DC9", "DC9 Nightclub"]],
].map(([slug, citySlug, city, names]) => ({
  slug,
  citySlug,
  cityKey: slugifyName(city).replace(/-/g, " "),
  keys: new Set(names.map((n) => slugifyName(n).replace(/-/g, " "))),
}));

// venuePagePath(event, place) -> "/venue/<slug>" |
// "/venue/<city>/<slug>" | null. The venue page for THIS event's
// room, minted fail-closed: a curated room links to its bare
// /venue/<slug> page only when the event belongs to that room's
// own city (a same-named room in another city is a different
// room); any other room links to its dynamic share page only
// under the same existence rules eventSharePath mints with (known
// SEO city, concert listing, inside the server pool window).
// Placeholder venues never mint. Null = render the name unlinked.
export function venuePagePath(event, place, isPlaceholderVenue, todayIso) {
  if (!event) return null;
  const venue = String(event.venue ?? "").trim();
  if (!venue || (typeof isPlaceholderVenue === "function" && isPlaceholderVenue(venue))) return null;
  const slug = slugifyName(venue);
  if (!slug) return null;
  const key = slug.replace(/-/g, " ");
  const citySlug = seoCitySlug(event) || seoCitySlug(place);
  for (const c of CURATED_VENUE_PAGES) {
    if (!c.keys.has(key)) continue;
    if (citySlug === c.citySlug) return `/venue/${c.slug}`;
    if (!citySlug && slugifyName(event.city ?? "").replace(/-/g, " ") === c.cityKey)
      return `/venue/${c.slug}`;
    return null;
  }
  if (!citySlug) return null;
  if (NON_CONCERT.test(`${event.artist || ""} ${event.name && event.name !== event.artist ? event.name : ""}`)) return null;
  if (!inShareWindow(event.date, todayIso)) return null;
  return `/venue/${citySlug}/${slug}`;
}

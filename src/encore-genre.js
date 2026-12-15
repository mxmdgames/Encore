// Genre filter logic (Kim, 2026-12-15: "We should be able to filter
// by genre"). Options are derived from the genres actually resolved
// for the loaded events — never a hardcoded genre list. The only
// fixed table is a canonicalization map folding near-duplicate
// provider spellings ("Hip Hop" vs "Hip-Hop/Rap") into one chip.
//
// Matching is any-billed-artist: an event matches a selected genre
// when its headliner OR any listed lineup artist resolves to that
// genre. An event with no resolved genre for any billed artist is
// "unknown" — hidden while a genre filter is active unless the user
// opts to include unknowns (mirrors the include-no-price honesty
// pattern); the UI discloses how many unknown shows are hidden.

// Provider spelling variants -> one display genre. Keys are the
// normalized form (lowercase, punctuation collapsed to spaces).
const CANONICAL = {
  "hip hop": "Hip-Hop/Rap",
  "hip hop rap": "Hip-Hop/Rap",
  rap: "Hip-Hop/Rap",
  "r b": "R&B/Soul",
  "r b soul": "R&B/Soul",
  rnb: "R&B/Soul",
  soul: "R&B/Soul",
  edm: "Dance",
  "dance music": "Dance",
  electronica: "Electronic",
  "singer songwriter": "Singer/Songwriter",
  "heavy metal": "Metal",
  metal: "Metal",
  "christian gospel": "Christian & Gospel",
  christian: "Christian & Gospel",
  "childrens music": "Children's Music",
  "children s music": "Children's Music",
  "k pop": "K-Pop",
  "j pop": "J-Pop",
  "afro beats": "Afrobeats",
  afrobeats: "Afrobeats",
  "easy listening": "Easy Listening",
  "new age": "New Age",
};

const normalizeKey = (raw) =>
  String(raw ?? "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");

/** Canonical display genre for a provider genre string, or null. */
export function canonicalGenre(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const key = normalizeKey(raw);
  if (!key) return null;
  if (CANONICAL[key]) return CANONICAL[key];
  // Unknown genre: keep the provider's own spelling (trimmed,
  // whitespace-collapsed) so new genres appear without code changes.
  return raw.trim().replace(/\s+/g, " ");
}

/** Billed artists for an event: headliner first, then lineup, deduped. */
export function eventArtists(event, maxLineup = 12) {
  const seen = new Set();
  const out = [];
  const push = (name) => {
    if (typeof name !== "string") return;
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  push(event?.artist);
  const lineup = Array.isArray(event?.artists) ? event.artists : [];
  let added = 0;
  for (const name of lineup) {
    if (added >= Math.max(0, maxLineup)) break;
    const before = out.length;
    push(name);
    if (out.length > before) added += 1;
  }
  return out;
}

/** Canonical genres resolved for an event's billed artists (may be []). */
export function eventGenres(event, genreMap) {
  const genres = new Set();
  for (const artist of eventArtists(event)) {
    const genre = canonicalGenre(genreMap?.[artist]);
    if (genre) genres.add(genre);
  }
  return [...genres];
}

/**
 * Genre options for the loaded pool: [{ genre, count }] sorted by
 * count desc then name. An event counts once per genre it matches.
 */
export function genreOptions(events, genreMap) {
  const counts = new Map();
  for (const event of events ?? []) {
    for (const genre of eventGenres(event, genreMap)) {
      counts.set(genre, (counts.get(genre) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([genre, count]) => ({ genre, count }))
    .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre));
}

/** Events with no resolved genre for any billed artist. */
export function unknownGenreCount(events, genreMap) {
  let n = 0;
  for (const event of events ?? []) {
    if (eventGenres(event, genreMap).length === 0) n += 1;
  }
  return n;
}

/**
 * Does an event pass the genre filter? No selection = everything
 * passes. With a selection, any billed artist matching passes;
 * unknown-genre events pass only when includeUnknown is on.
 */
export function eventMatchesGenres(event, genreMap, selected, includeUnknown = false) {
  if (!Array.isArray(selected) || selected.length === 0) return true;
  const genres = eventGenres(event, genreMap);
  if (genres.length === 0) return Boolean(includeUnknown);
  const wanted = new Set(selected);
  return genres.some((genre) => wanted.has(genre));
}

/**
 * Artists whose genre still needs resolving for the whole pool,
 * headliners first (event order), then lineup artists, excluding
 * already-attempted names. Pure: caller claims into its attempted set.
 */
export function genreResolutionQueue(events, attempted, maxLineup = 12) {
  const seen = new Set();
  const headliners = [];
  const lineup = [];
  for (const event of events ?? []) {
    const artists = eventArtists(event, maxLineup);
    artists.forEach((artist, i) => {
      if (seen.has(artist) || attempted?.has(artist)) return;
      seen.add(artist);
      (i === 0 ? headliners : lineup).push(artist);
    });
  }
  return [...headliners, ...lineup];
}

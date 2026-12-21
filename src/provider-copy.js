// Provider copy + capability helpers — the ONLY place provider names
// may appear in client copy (Stage A). App.tsx consumes this module;
// scripts/check-flags.mjs fails the build if a provider name appears in
// App.tsx outside comments.
//
// Rules: a disabled provider is never named; `providers: null`
// (capability unknown — both audio legs failed, or no response yet)
// names nobody and claims nothing; all-off intro/footer are omitted
// (null), not replaced with a claim. Per-track labels (sourceLabel)
// follow the stream actually playing, so they name that track's
// provider — playableTracks in App.tsx drops tracks whose provider is
// disabled whenever capability is known, so a label can never name a
// killed provider from stale cache.

export const PROVIDER_SOURCE = {
  itunes: "iTunes",
  deezer: "Deezer",
  soundcloud: "SoundCloud",
  bandcamp: "Bandcamp",
};

const SOURCE_KEY = {
  itunes: "itunes",
  "apple music": "itunes",
  deezer: "deezer",
  soundcloud: "soundcloud",
  bandcamp: "bandcamp",
};

// Map a track's `source`/`altSource` string to a flag key, or null for
// a source outside the four flagged providers (not gated here).
export function providerKeyForSource(source) {
  if (typeof source !== "string") return null;
  return SOURCE_KEY[source.trim().toLowerCase()] ?? null;
}

export const isProviderSource = (source, key) =>
  providerKeyForSource(source) === key;

// Normalize a server-reported providers object; anything malformed is
// unknown (null), never guessed. Only literal true counts as on.
export function normalizeProviders(providers) {
  if (!providers || typeof providers !== "object") return null;
  return {
    itunes: providers.itunes === true,
    deezer: providers.deezer === true,
    soundcloud: providers.soundcloud === true,
    bandcamp: providers.bandcamp === true,
  };
}

export const anyProviderOn = (providers) => {
  const p = normalizeProviders(providers);
  return Boolean(p && (p.itunes || p.deezer || p.soundcloud || p.bandcamp));
};

// Provider keys that are off in `next` and were not already known off in
// `prev` (prev null = first capability sighting: everything off counts,
// so metadata fetched before capability was known cannot linger).
// Drives mid-session kill clearing in App.tsx noteProviders.
export function killedProviders(prev, next) {
  const p = normalizeProviders(prev);
  const n = normalizeProviders(next);
  if (!n) return [];
  return Object.keys(n).filter((k) => !n[k] && p?.[k] !== false);
}

// May a stream from `source` play under known capability? Unknown
// capability (null) does not invent a ban — no tracks were returned in
// that state anyway; unmapped sources are not gated by these flags.
export function sourceAllowed(source, providers) {
  const p = normalizeProviders(providers);
  if (!p) return true;
  const key = providerKeyForSource(source);
  return key === null ? true : p[key];
}

// Per-track label, follows the stream actually playing.
export function sourceLabel(t) {
  if (t.kind === "preview") return `30-second preview · courtesy of ${t.source}`;
  // EDM SoundCloud uploads are often DJ/radio mixes, not songs.
  if (/\b(dj set|mix|radio show|live set)\b/i.test(t.title) || (t.durationSec ?? 0) > 900) {
    return `DJ set / mix · via ${t.source}`;
  }
  if (isProviderSource(t.source, "soundcloud")) return "SoundCloud upload · via SoundCloud";
  return `Full track · via ${t.source}`;
}

const joinNames = (names) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

// Outcome-driven empty state. Precedence: all-off (a deliberate state,
// not a failure) > unavailable (a leg failed; retry wording) >
// checked-empty (searched, nothing exact) > unknown (neutral, claims
// neither a search nor an outage).
export function emptyOutcome({ providers, sourcesChecked, sourcesUnavailable } = {}) {
  const p = normalizeProviders(providers);
  if (p && !anyProviderOn(p)) return "off";
  if (Array.isArray(sourcesUnavailable) && sourcesUnavailable.length > 0) return "unavailable";
  if (Array.isArray(sourcesChecked) && sourcesChecked.length > 0) return "checked";
  return "unknown";
}

export function providerCopy(providers) {
  const p = normalizeProviders(providers);
  const previewNames = p
    ? [p.itunes && "iTunes", p.deezer && "Deezer"].filter(Boolean)
    : [];
  const fullNames = p
    ? [p.soundcloud && "SoundCloud", p.bandcamp && "Bandcamp"].filter(Boolean)
    : [];
  const anyOn = previewNames.length > 0 || fullNames.length > 0;

  const clauses = [];
  if (previewNames.length) clauses.push(`30-second previews courtesy of ${joinNames(previewNames)}`);
  if (fullNames.length) clauses.push(`full tracks via ${joinNames(fullNames)} where available`);

  const footerClauses = [];
  if (previewNames.length) footerClauses.push(`Previews courtesy of ${joinNames(previewNames)}`);
  if (fullNames.length) footerClauses.push(`full tracks via ${joinNames(fullNames)}`);
  if (p?.itunes) footerClauses.push("album info via iTunes");

  const copy = {
    // Detail-page intro clause, or null when no provider is on / unknown.
    intro: anyOn ? `${clauses.join(", ")}. Music plays right here.` : null,
    // Detail footer credit, or null likewise.
    footer: footerClauses.length ? `${footerClauses.join("; ")}.` : null,
    // Home footer clause: provider-neutral while capability is unknown,
    // omitted entirely when every provider is known off.
    homeFooter: !p
      ? "Music previews, where available, are labeled per track"
      : anyOn
        ? `${clauses.join(" and ")}, labeled per track`
        : null,
    // Tri-state capability for feature-promise copy. Promise strings
    // render only when a provider is KNOWN on; unknown and all-off get
    // neutral copy that claims nothing (same rule as intro/homeFooter).
    capability: !p ? "unknown" : anyOn ? "on" : "off",
    audioOn: anyOn,
    homeHero: anyOn
      ? "Tap any show to hear a sampler — or the whole bill's Lineup Mix — before you buy."
      : "Tap any show for dates, venue, and tickets.",
    savedHeader: anyOn
      ? "Shows you saved. Tap one to hear its sampler or Lineup Mix again."
      : "Shows you saved. Tap one for dates, venue, and tickets.",
    // Null = omit the paragraph entirely (the heart line above it stands).
    savedEmpty: anyOn
      ? "Saved shows keep their sampler and Lineup Mix, so you can hear the bill again before you buy."
      : null,
    // Full vlog subcopy; the "music above" clause exists only when on.
    vlogCopy: (isFuture, year) => {
      const tail = anyOn
        ? "Videos open on YouTube; the music above plays right here."
        : "Videos open on YouTube.";
      return isFuture
        ? `Attendee vlogs from past editions — ${year} hasn't happened yet. Lineup and layout change year to year. ${tail}`
        : `Attendee vlogs and recaps from this year's edition and past years. ${tail}`;
    },
    albumsCredit: p?.itunes ? "Album info via iTunes." : null,
    emptyChecked: (artist) => `No previews available for ${artist} yet.`,
    emptyOff: "Music previews aren't available right now.",
    emptyUnavailable: (artist) =>
      `Couldn't check for previews for ${artist} — try again in a moment.`,
    emptyUnknown: "Music previews aren't available right now.",
    // No "(30-second previews)" claim unless a preview provider is on.
    playAria: (label) =>
      previewNames.length ? `${label} (30-second previews)` : label,
    albumAria: (title, year) =>
      `${title}${year ? ` (${year})` : ""}${p?.itunes ? " on Apple Music" : ""}`,
    // Data-gated link labels; null when that provider is off/unknown.
    artistLinkLabel: (artist, key) => {
      if (!p?.[key]) return null;
      if (key === "itunes") return `${artist} on Apple Music ↗`;
      if (key === "deezer") return "Deezer ↗";
      return null;
    },
  };
  copy.emptyFor = (artist, outcomeInfo) => {
    switch (emptyOutcome(outcomeInfo)) {
      case "off": return copy.emptyOff;
      case "unavailable": return copy.emptyUnavailable(artist);
      case "checked": return copy.emptyChecked(artist);
      default: return copy.emptyUnknown;
    }
  };
  return copy;
}

// Listen more outbound links. On-site full tracks stay first in the
// UI; these are secondary (YouTube dim/tertiary). Direct profiles come
// from the server resolver (?listen=1: iTunes exact/dominance Apple,
// Wikidata Apple-ID -> MusicBrainz -> Spotify oEmbed exact) and are
// re-validated here — only a canonical artist-profile URL counts as
// direct, anything else falls back to a search for the actual artist
// name (Spotify /search/<artist>, never a /artists suffix; Apple
// search term=<artist>).
const SPOTIFY_PROFILE_RE = /^https:\/\/open\.spotify\.com\/artist\/[A-Za-z0-9]{22}$/;
const APPLE_PROFILE_RE = /^https:\/\/music\.apple\.com\/[a-z]{2}\/artist\/[^/?#]+\/\d+$/;
export function listenMoreLinks(artist, resolved) {
  const q = encodeURIComponent(String(artist ?? "").trim());
  const direct = (link, re) =>
    link?.direct === true && typeof link.href === "string" && re.test(link.href)
      ? link.href : null;
  const spotify = direct(resolved?.spotify, SPOTIFY_PROFILE_RE);
  const apple = direct(resolved?.apple, APPLE_PROFILE_RE);
  return [
    { label: "Spotify", dim: false, direct: Boolean(spotify),
      href: spotify ?? `https://open.spotify.com/search/${q}` },
    { label: "Apple Music", dim: false, direct: Boolean(apple),
      href: apple ?? `https://music.apple.com/us/search?term=${q}` },
    { label: "YouTube", dim: true, direct: false,
      href: `https://www.youtube.com/results?search_query=${q}` },
  ];
}

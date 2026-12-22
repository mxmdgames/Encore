// Email-updates signup prompt state (client).
//
// Product rule (2026-12-21): EVERY heart press prompts for email
// signup unless the user is already subscribed to that artist or
// venue on this device. No once-per-session gate, no dismissal
// cooldown, no save-only gate — dismissing the prompt means the
// next heart press asks again. The only suppression is an actual
// signup: subscribing to an artist suppresses prompts for that
// artist at any venue, subscribing to a venue suppresses prompts
// for that venue with any artist, and "both" suppresses either.
// State lives in localStorage; the email itself is never stored
// client-side beyond the submit.

export const UPDATES_PROMPT_KEY = "encore:updates-prompt-v2";

const norm = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Stable per-artist/venue key (legacy exact-pair records). */
export function promptKey(artist, venue) {
  return `${norm(artist)}|${norm(venue)}`;
}

const stringList = (v) =>
  Array.isArray(v) ? v.filter((k) => typeof k === "string" && k) : [];

export function readPromptState(storage) {
  try {
    const raw = storage?.getItem(UPDATES_PROMPT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const signedUpKeys = stringList(parsed?.signedUpKeys);
    const signedUpArtists = new Set(stringList(parsed?.signedUpArtists));
    const signedUpVenues = new Set(stringList(parsed?.signedUpVenues));
    // Legacy exact-pair signups (pre scope-aware records: keys only,
    // no artist/venue arrays) count as subscribed to both that
    // artist and that venue. Scope-aware records carry the arrays,
    // so their exact-pair key must NOT expand — an artist-only
    // signup at a venue is not a venue signup (QA 2026-12-21).
    const scopeAware =
      Array.isArray(parsed?.signedUpArtists) ||
      Array.isArray(parsed?.signedUpVenues);
    for (const key of scopeAware ? [] : signedUpKeys) {
      const [artist, venue] = key.split("|");
      if (artist) signedUpArtists.add(artist);
      if (venue) signedUpVenues.add(venue);
    }
    return {
      signedUpKeys,
      signedUpArtists: [...signedUpArtists],
      signedUpVenues: [...signedUpVenues],
    };
  } catch {
    return { signedUpKeys: [], signedUpArtists: [], signedUpVenues: [] };
  }
}

/**
 * Pure gate: may the prompt show for this artist/venue?
 * True unless already subscribed to the artist OR the venue.
 * Session/dismissal state never suppresses.
 */
export function shouldPrompt({ state, artist, venue, key }) {
  const a = norm(artist);
  const v = norm(venue);
  if (a && (state.signedUpArtists ?? []).includes(a)) return false;
  if (v && (state.signedUpVenues ?? []).includes(v)) return false;
  if (key && (state.signedUpKeys ?? []).includes(key)) return false;
  // Legacy callers passing only a key: parse it back apart.
  if (!a && !v && key) {
    const [ka, kv] = key.split("|");
    if (ka && (state.signedUpArtists ?? []).includes(ka)) return false;
    if (kv && (state.signedUpVenues ?? []).includes(kv)) return false;
  }
  return true;
}

function browserStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** May the prompt show for this artist/venue right now? */
export function peekPrompt(artist, venue) {
  const state = readPromptState(browserStorage());
  return shouldPrompt({ state, artist, venue, key: promptKey(artist, venue) });
}

/** Any signup recorded on this device? (button copy only) */
export function hasAnySignup() {
  const state = readPromptState(browserStorage());
  return state.signedUpArtists.length > 0 || state.signedUpVenues.length > 0;
}

/**
 * Record a completed signup so future heart presses for that
 * artist/venue stop prompting. scope: "artist" | "venue" | "both".
 */
export function recordSignup(artist, venue, scope = "both") {
  try {
    const storage = browserStorage();
    const state = readPromptState(storage);
    const a = norm(artist);
    const v = norm(venue);
    if (a && scope !== "venue" && !state.signedUpArtists.includes(a))
      state.signedUpArtists.push(a);
    if (v && scope !== "artist" && !state.signedUpVenues.includes(v))
      state.signedUpVenues.push(v);
    // Exact-pair key only for a both-scope signup; a single-scope
    // key would read back as subscribed to the other side too.
    if (scope === "both") {
      const key = promptKey(artist, venue);
      if (!state.signedUpKeys.includes(key)) state.signedUpKeys.push(key);
    }
    storage?.setItem(UPDATES_PROMPT_KEY, JSON.stringify(state));
  } catch { /* ignore */ }
}

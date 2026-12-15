// Shared placeholder place predicate — two tiers, one definition
// (zz-saved-healing-edge.md §5, zz-placeholder-venue-1840.md §2/§3).
// Pure: no DOM, no fetch, no storage, no Date/random. Total: never
// throws and never calls toString/valueOf on the input.
//
// Why two tiers: the cost of a wrong call differs by consumer.
// - Tier S (storage healing, isUnambiguousPlaceholderPlace): saved
//   validation writes the healed doc back, so a false positive
//   DELETES a real venue/city irreversibly and breaks identityKey
//   matching against the live card. Tier S therefore nulls only
//   strings that cannot plausibly be a real name: no-alphanumeric
//   strings, exact unambiguous sentinels, and unambiguous heads
//   followed by a punctuation delimiter. A bare generic word
//   ("Unknown", "None", "Null", "NA") and any head followed by a
//   plain space ("Unknown Pleasures", "TBA Brooklyn", "None Such
//   Club") are stored verbatim — space alone never suffices.
// - Tier M (maps/display, isPlaceholderVenue): the full 1840 set
//   (Tier S plus the ambiguous bare words), same delimiter rule.
//   A wrong Tier-M call costs a missing maps link / guard copy,
//   never data, so ambiguous strings are suppressed here.
//
// Accepted residual (both tiers): a delimiter-less suffixed
// sentinel ("Venue TBA Main Room") reads as a real name. The root
// fix is adapter-side (emit venue: null, space name in its own
// field); this predicate is defence in depth, not the only line.
// Artist/name/artists[] are never consumers: identity fields must
// not be rewritten by a name-shape guess.

// Exact-match sets in normalised (exactForm) spelling, sorted.
// Tier M is exactly the 1840 §3 set (41 entries); Tier S is that
// set minus the ambiguous bare words {unknown, none, null, na}
// (37 entries). "" is subsumed by the no-alphanumeric rule and is
// listed for set completeness/audit.
export const PLACEHOLDER_VENUE_NAMES = Object.freeze([
  "",
  "address tba",
  "address tbc",
  "address tbd",
  "address to be announced",
  "address to be confirmed",
  "address to be determined",
  "location tba",
  "location tbc",
  "location tbd",
  "location to be announced",
  "location to be confirmed",
  "location to be determined",
  "location unknown",
  "n a",
  "na",
  "none",
  "not announced",
  "not yet announced",
  "null",
  "secret location",
  "secret venue",
  "tba",
  "tba tbd",
  "tbc",
  "tbd",
  "to be announced",
  "to be confirmed",
  "to be determined",
  "undefined",
  "unknown",
  "unknown location",
  "unknown venue",
  "venue not announced",
  "venue tba",
  "venue tbc",
  "venue tbd",
  "venue to be announced",
  "venue to be confirmed",
  "venue to be determined",
  "venue unknown",
]);

const AMBIGUOUS_BARE_WORDS = new Set(["unknown", "none", "null", "na"]);

export const STORAGE_PLACEHOLDER_PLACE_NAMES = Object.freeze(
  PLACEHOLDER_VENUE_NAMES.filter((n) => !AMBIGUOUS_BARE_WORDS.has(n)),
);

const TIER_M_SET = new Set(PLACEHOLDER_VENUE_NAMES);
const TIER_S_SET = new Set(STORAGE_PLACEHOLDER_PLACE_NAMES);

// Delimiter-suffix heads: a set entry at the start, followed by a
// punctuation delimiter — "(", "-", "–", "—", ":" — optionally
// preceded by one space ("Venue TBA (Main Room)", "TBA - Main
// Room", "Location TBA: Warehouse District"). A plain space
// followed by a word is a name, never a suffix. Words inside a
// multiword head may be joined by the exactForm separators
// (- _ : / \ or whitespace), so "Venue: TBA (Main Room)" and
// "to-be-announced - Main Room" match their heads too.
const HEAD_SEPARATOR = "[\\s\\-_:/\\\\]+";
const headPattern = (entry) =>
  new RegExp(
    `^${entry.split(" ").join(HEAD_SEPARATOR)}(?:$| ?[(–—:-])`,
  );
const TIER_M_HEADS = PLACEHOLDER_VENUE_NAMES.filter(Boolean).map(headPattern);
const TIER_S_HEADS = STORAGE_PLACEHOLDER_PLACE_NAMES.filter(Boolean).map(
  headPattern,
);

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const HAS_ALPHANUMERIC_RE = /[\p{L}\p{N}]/u;

// Normalisation for matching only (1840 §2 steps a–e): NFKC, strip
// zero-width, casefold, remove "." / "!" / "…", collapse
// whitespace, trim, repeatedly strip one outer ()/[] pair.
// A kept value is always stored/displayed in its original form.
function delimiterForm(value) {
  let n = value
    .normalize("NFKC")
    .replace(ZERO_WIDTH_RE, "")
    .toLowerCase()
    .replace(/[.!\u2026]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  while (
    n.length >= 2 &&
    ((n.startsWith("(") && n.endsWith(")")) ||
      (n.startsWith("[") && n.endsWith("]")))
  ) {
    n = n.slice(1, -1).replace(/\s+/g, " ").trim();
  }
  return n;
}

// Exact form (step f): - _ : / \ become spaces, so "venue: tba",
// "to-be-announced", and "n/a" exact-match "venue tba",
// "to be announced", and "n a".
function exactForm(delimiter) {
  return delimiter.replace(/[-_:/\\]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Normalised exact form for tests/debugging: null for non-strings,
 * otherwise the exactForm result ("" when nothing alphanumeric
 * remains). Does not strip suffixes. Consumers must call the
 * predicates, never re-implement matching against this form.
 */
export function normalizePlaceName(value) {
  if (typeof value !== "string") return null;
  const n = delimiterForm(value);
  return HAS_ALPHANUMERIC_RE.test(n) ? exactForm(n) : "";
}

function isPlaceholder(value, exactSet, heads) {
  if (typeof value !== "string") return true;
  const n = delimiterForm(value);
  if (!HAS_ALPHANUMERIC_RE.test(n)) return true;
  if (exactSet.has(exactForm(n))) return true;
  return heads.some((re) => re.test(n));
}

/**
 * Tier M — maps/display predicate: true when the value fails to
 * name a real, findable place. Gates maps links and display copy
 * only; never use it to rewrite stored data.
 */
export function isPlaceholderVenue(value) {
  return isPlaceholder(value, TIER_M_SET, TIER_M_HEADS);
}

// City is guarded by the identical Tier-M predicate: a placeholder
// city is a missing city (no venue-only weak search).
export const isPlaceholderPlace = isPlaceholderVenue;
export const isPlaceholderCity = isPlaceholderVenue;

/**
 * Tier S — storage healing predicate: true only for strings that
 * cannot plausibly be a real name (exact unambiguous sentinels,
 * delimiter-suffixed unambiguous heads, no-alphanumeric strings).
 * Saved validation nulls venue/city iff this is true; everything
 * else is stored verbatim and left for Tier M to suppress.
 */
export function isUnambiguousPlaceholderPlace(value) {
  return isPlaceholder(value, TIER_S_SET, TIER_S_HEADS);
}

/**
 * Display copy for a venue slot: the trimmed original when it
 * names a real venue (original casing/spacing preserved), else
 * the guard string. Never renders a raw sentinel or null.
 */
export function displayVenueName(value) {
  return isPlaceholderVenue(value) ? "Venue to be announced" : value.trim();
}

// Reserve-visibility UI disclosure (zz-reserve-ui-spec.md, hosting only).
//
// Exactly three statements are licensed by the landed coverage payload:
//   1. a truncated-count frame "{returned} of {poolSize} shows ..."
//      ("of at least" when poolTruncated is true OR unknown — an
//      exact denominator requires proven-false upstream bounds),
//   2. one suburb sentence, only when the suburb tier is provably
//      starved AND at least one suburb bucket is provably absent from
//      the payload, and
//   3. one Dice sentence (zz-coverage-persource-spec.md §5), only
//      under that spec's five predicates over the credited counts
//      (diceCreditedCards / perSource.dice) — never in artist mode.
// Festival copy is unreachable under current quotas and stays silent
// under every flag combination. Every guard fails silent (null), and
// the caller falls back to today's plain count line — never zero-fill,
// never upgrade a claim from a payload that contradicts itself.
//
// This module is the ONLY reader of `coverage` for copy. No remaining /
// buckets / quota value is ever interpolated into a rendered string;
// those numbers only gate whether the statements may render.

const isCount = (v) => Number.isInteger(v) && v >= 0;
const isBool = (v) => typeof v === "boolean";
const EXITS = new Set(["budget", "exhausted", "cap", "no-progress"]);

function tierValid(tier, quota, flatStarved, { allowNoProgress }) {
  if (!tier || typeof tier !== "object" || Array.isArray(tier)) return false;
  if (!isCount(tier.picks) || !isCount(tier.eligibleNew) ||
      !isCount(tier.remaining)) return false;
  if (!EXITS.has(tier.exit)) return false;
  if (tier.exit === "no-progress" && !allowNoProgress) return false;
  if (!isBool(tier.starved) || !isBool(flatStarved)) return false;
  if (tier.picks > quota) return false;
  if (tier.remaining !== tier.eligibleNew - tier.picks) return false;
  if (tier.starved !== (tier.picks < quota && tier.remaining > 0)) return false;
  if (flatStarved !== tier.starved) return false;
  // Exit must agree with the counts (encore-select.js listExit /
  // suburbExit): budget iff quota spent, exhausted iff nothing
  // eligible remained unpicked, cap/no-progress iff starved.
  if (tier.picks === quota) return tier.exit === "budget";
  if (tier.remaining === 0) return tier.exit === "exhausted";
  return tier.exit === "cap" || tier.exit === "no-progress";
}

// reserveDisclosure(coverage, { city, effectiveQuery, displayedCount,
//   rawCount, isPlaceholderData }) -> { countSegment, denominatorExact,
//   sentence,
//   sentenceParts: { suburb: string | null, dice: string | null },
//   truncated: true,
//   reserveNote: "suburb" | "dice" | "suburb+dice" | null } | null
// `sentence` is the joined render/full-announcement string;
// `sentenceParts` carries the same licensed sentences per note so the
// announcer can speak only a newly added one (never split the joined
// string — city/query can contain periods). `denominatorExact` is the
// count frame's claim strength (true only on proven-false
// poolTruncated; true-or-unknown upstream bounds render "at least"),
// carried explicitly so the announcer can fingerprint an exact ->
// "at least" weakening without parsing countSegment.
//
// Null means: render today's count line and no sentence. That covers
// every guard failure (G1-G5) AND the honest no-truncation case
// (poolSize === returned, including poolTruncated alone): the frame
// must not claim a selection cut that did not happen. A sentence can
// only exist when truncated (starved suburb rows are pool rows left
// unreturned), so non-null always carries the count frame.
export function reserveDisclosure(coverage, {
  city = "",
  effectiveQuery = "",
  displayedCount = 0,
  rawCount = 0,
  isPlaceholderData = false,
  clientNarrowing = false,
} = {}) {
  // G3: placeholder data would print the previous city's pool under
  // the new city's label. G5: results branch only. Client narrowing
  // (festivalsOnly/maxPrice) suppresses both statements even when it
  // removed no rows and counts still match (spec §8.12): the count
  // equality alone cannot prove the screen is the unfiltered list.
  if (isPlaceholderData || clientNarrowing) return null;
  if (!isCount(displayedCount) || displayedCount === 0) return null;
  if (typeof city !== "string" || city.trim() === "") return null;
  if (typeof effectiveQuery !== "string") return null;

  // G1: present, payload-scoped, every count a non-negative integer.
  const c = coverage;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  if (c.scope !== "payload") return null;
  const counts = [
    c.poolSize, c.returned, c.cap,
    c.core, c.festivalReserve, c.suburbReserve, c.diceReserve, c.fill,
    c.festivalCards, c.suburbCards, c.diceCards,
  ];
  if (!counts.every(isCount) || c.cap === 0) return null;
  const q = c.quotas;
  if (!q || typeof q !== "object" || Array.isArray(q)) return null;
  if (![q.core, q.festival, q.suburb, q.dice].every(isCount)) return null;
  // Tri-state: true = proven truncated, false = proven clean,
  // null = unknown. Missing/malformed fails silent (G1).
  if (!(c.poolTruncated === true || c.poolTruncated === false ||
        c.poolTruncated === null)) return null;
  const suburb = c.suburb;
  if (!suburb || typeof suburb !== "object" || Array.isArray(suburb)) return null;
  if (![suburb.buckets, suburb.bucketsPicked, suburb.bucketsInPayload]
    .every(isCount)) return null;

  // G2: the payload must describe the screen exactly. Client narrowing
  // (festivalsOnly / maxPrice) or artist re-filter loss breaks the
  // equality and suppresses both statements, so a filter cut is never
  // misattributed to the list limit.
  if (c.returned !== rawCount || c.returned !== displayedCount) return null;

  // G4: internal invariants. A payload that contradicts itself proves
  // nothing; silence beats a fabricated disclosure.
  if (c.returned !== Math.min(c.poolSize, c.cap)) return null;
  if (c.core > q.core) return null;
  if (c.core + c.festivalReserve + c.suburbReserve + c.diceReserve + c.fill
      !== c.returned) return null;
  if (!tierValid(c.festival, q.festival, c.festivalStarved,
    { allowNoProgress: false })) return null;
  if (!tierValid(suburb, q.suburb, c.suburbStarved,
    { allowNoProgress: true })) return null;
  if (!tierValid(c.dice, q.dice, c.diceStarved,
    { allowNoProgress: false })) return null;
  if (c.festivalReserve !== c.festival.picks) return null;
  if (c.suburbReserve !== suburb.picks) return null;
  if (c.diceReserve !== c.dice.picks) return null;
  if (c.festivalCards < c.festival.picks || c.festivalCards > c.returned) return null;
  if (c.suburbCards < suburb.picks || c.suburbCards > c.returned) return null;
  if (c.diceCards < c.dice.picks || c.diceCards > c.returned) return null;
  if (suburb.bucketsInPayload > suburb.buckets) return null;
  if (suburb.bucketsPicked > suburb.buckets) return null;
  if (suburb.bucketsPicked > suburb.picks) return null;
  if (suburb.bucketsInPayload < suburb.bucketsPicked) return null;
  // A cap exit means the list was already full when the tier stopped,
  // so the final payload is at cap. (No-progress may still fill to cap
  // afterwards, so it carries no such implication.)
  for (const tier of [c.festival, suburb, c.dice]) {
    if (tier.exit === "cap" && c.returned !== c.cap) return null;
  }

  // No selection cut: today's plain count, no denominator. This also
  // covers poolTruncated alone — upstream truncation is the degraded
  // banner's disclosure, not this frame's.
  if (c.poolSize <= c.returned) return null;

  const query = effectiveQuery.trim();
  // A sub-threshold query was never applied; naming it would scope
  // the pool to a search that did not happen.
  if (query && query.length < 2) return null;
  const qualifier = query ? ` for \u201C${query}\u201D` : "";
  const denominatorExact = c.poolTruncated === false;
  const countSegment =
    `${c.returned} of ${denominatorExact ? "" : "at least "}${c.poolSize} ` +
    `shows${qualifier} near ${city}`;
  // Suburb: assert on the flag + absent-bucket proof; never re-derive
  // a second predicate.
  const suburbSentence =
    c.suburbStarved === true && suburb.bucketsInPayload < suburb.buckets
      ? `Some nearby-city shows${qualifier} didn't fit this list.`
      : null;
  // Dice (zz-coverage-persource-spec.md §5): the ONLY licensed Dice
  // sentence, under all five predicates — starved, zero credited AND
  // zero winner-source Dice cards on screen, credited Dice rows proven
  // in the pool, and a lane status proving Dice was attempted and
  // answered (ok/partial; not-covered/empty/down/timeout/unknown are
  // the degraded banner's disclosure, never starvation copy). Artist
  // mode stays silent: the user asked for an artist, not a category
  // census. Absent/malformed credited fields (legacy payload) silence
  // only this sentence — weaker copy, never an upgraded claim — and
  // the credited counts must not contradict each other or the tier
  // (eligibleCredited >= eligibleNew, surviving === diceCreditedCards,
  // returned >= postFilter >= surviving; spec §6 invariants).
  const diceLane = c.perSource?.dice;
  const diceSentence =
    !query &&
    c.diceStarved === true &&
    c.diceCreditedCards === 0 &&
    c.diceCards === 0 &&
    isCount(c.dice.eligibleCredited) &&
    c.dice.eligibleCredited >= c.dice.eligibleNew &&
    diceLane && typeof diceLane === "object" && !Array.isArray(diceLane) &&
    isCount(diceLane.returned) && isCount(diceLane.postFilter) &&
    isCount(diceLane.surviving) &&
    diceLane.postFilter > 0 &&
    diceLane.returned >= diceLane.postFilter &&
    diceLane.postFilter >= diceLane.surviving &&
    diceLane.surviving === c.diceCreditedCards &&
    (diceLane.status === "ok" || diceLane.status === "partial")
      ? `Some Dice club shows near ${city} didn't fit this list.`
      : null;
  const sentences = [suburbSentence, diceSentence].filter(Boolean);
  return {
    countSegment,
    denominatorExact,
    sentence: sentences.length ? sentences.join(" ") : null,
    sentenceParts: { suburb: suburbSentence, dice: diceSentence },
    truncated: true,
    reserveNote: suburbSentence && diceSentence ? "suburb+dice"
      : suburbSentence ? "suburb"
      : diceSentence ? "dice" : null,
  };
}

// Announcer decision (spec §7, on zz-disclosure-a11y-1820.md §§4-5).
// The fingerprint is (identity, scope, truncated, reserveNote,
// denominatorExact): place / date / effective query ride in
// `identity`, client narrowing in `scope`, explicit refresh in
// `refreshGen`. Exact poolSize, remaining, picks and bucket counts are
// excluded, so pool drift on a background refetch never re-speaks the
// line — but a denominator weakening (exact -> "at least", i.e.
// poolTruncated proven-false -> true-or-unknown) is a claim-strength
// change, not drift, and speaks as a delta (audit 0118 G4). The
// reverse strengthening stays silent, like a sentence disappearing:
// new caveats speak, caveat removal does not.
//
// nextReserveAnnouncement(prevState, { identity, scope, refreshGen,
//   disclosure, now }) -> { kind: "full" | "delta" | null, text,
//   state } — pure; the caller stores `state` and speaks `text` via
// the existing polite announcer when kind is non-null. Callers must
// not invoke this for placeholder/loading states (G3/D4): a stale
// fingerprint must never be recorded under a new identity.
export function nextReserveAnnouncement(prev, {
  identity = "",
  scope = "",
  refreshGen = 0,
  disclosure = null,
  now = 0,
} = {}) {
  const truncated = disclosure?.truncated === true;
  const reserveNote = disclosure?.reserveNote ?? null;
  // Claim strength of the count frame; null = no frame recorded (or a
  // hand-made disclosure without the field — unreachable via the
  // builder, which always emits a boolean). Only an explicit
  // true -> false weakening below can speak, so a missing field can
  // never manufacture a delta.
  const denominatorExact = !disclosure ? null
    : disclosure.denominatorExact === true ? true
    : disclosure.denominatorExact === false ? false
    : null;
  const userTriggered = !prev ||
    prev.identity !== identity ||
    prev.scope !== scope ||
    prev.refreshGen !== refreshGen;
  const state = {
    identity,
    scope,
    refreshGen,
    truncated,
    reserveNote,
    denominatorExact,
    flapTimes: userTriggered ? [] : [...(prev?.flapTimes ?? [])],
  };
  if (userTriggered) {
    // User-triggered settle (search, city/date change, refresh,
    // clearing narrowing): the full line once, including an identical
    // fingerprint on explicit refresh. No disclosure -> silence (the
    // plain count line is not this slice's to announce).
    if (!disclosure) return { kind: null, text: null, state };
    const text = disclosure.sentence
      ? `${disclosure.countSegment}. ${disclosure.sentence}`
      : `${disclosure.countSegment}.`;
    return { kind: "full", text, state };
  }
  // Background settle, same identity/scope: only a newly appearing
  // caveat is spoken, as the delta alone — a sentence newly appearing
  // (suburb, Dice, or the second of the two), and/or the denominator
  // weakening exact -> "at least" (the corrected count frame alone;
  // an already-spoken sentence is not repeated). Disappearance and
  // strengthening stay silent (no recovery claim), truncated-only
  // changes and pool drift are silent (D9), and an unchanged
  // fingerprint is silent (D2). No-frame -> "at least" is a
  // truncated appearance, not a weakening: prev must be exact.
  const prevNotes = new Set((prev.reserveNote ?? "").split("+").filter(Boolean));
  const addedNotes = (reserveNote ?? "").split("+")
    .filter((n) => n && !prevNotes.has(n));
  // Sentence delta is the added notes' parts only — when the second
  // sentence joins an already-spoken first one, the first is not
  // re-spoken (zz-reserve-announcer-verify-0106).
  const sentenceDelta = addedNotes.length && disclosure?.sentence
    ? addedNotes
      .map((n) => disclosure?.sentenceParts?.[n])
      .filter(Boolean)
      .join(" ")
    : "";
  const weakened = prev.denominatorExact === true &&
    denominatorExact === false && disclosure?.countSegment;
  const deltaText = [
    weakened ? `${disclosure.countSegment}.` : null,
    sentenceDelta || null,
  ].filter(Boolean).join(" ");
  if (deltaText) {
    const recent = state.flapTimes.filter((t) => now - t < 60_000);
    state.flapTimes = recent;
    // Flap suppression (1820 §5.4): more than 2 background transitions
    // in 60s for the same query suppresses further background deltas
    // until a user-triggered settle (which resets flapTimes above).
    if (recent.length >= 2) return { kind: null, text: null, state };
    state.flapTimes = [...recent, now];
    return { kind: "delta", text: deltaText, state };
  }
  return { kind: null, text: null, state };
}

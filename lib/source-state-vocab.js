// Shared source-state vocabulary (zz-state-vocab-audit.md M2/M3).
//
// ONE scope-reason set + ONE precedence, imported by both classifiers
// that read a lane envelope:
//   - UI state: src/encore-api-shim.js (sourceStates[].state)
//   - counter outcome: lib/observability.js (classifyLaneOutcome)
// Neither consumer may copy-paste the set or re-derive precedence;
// that is exactly how slug_state_mismatch ended up not-covered in
// the UI but empty/none in counters, and how an impure scope
// envelope read partial in the UI but not_covered in counters.
// Web-standard only (no Node APIs): this module ships in the client
// bundle via the shim and runs server-side via observability.

// Scope-limit reasons (zz-tm-slug-state-mismatch-1641 §3): closed
// set. A new scope reason joins only in the same change that mints
// it in the adapter, with a fixture — never by analogy. Every member
// has a real empty-envelope producer in lib/zz-source-adapters.js:
//   no_metro            Songkick: no metro for the city
//   no_dice_city        Dice: no Dice city within range
//   state_required      Eventbrite / JamBase: no state to scope by
//   slug_state_mismatch Ticketmaster: slug served another state only
//   no_venue_calendar   Venue calendars: no registry venue in metro
// Deliberately NOT a member: no_coordinates. Its only envelope
// producer is a thrown down (Dice geocode failure, JamBase festival
// sub-lane note festival_lane_no_coordinates) — resolveCenter
// collapses geocoder outage and city-not-found into the same null,
// so claiming a scope limit ("not covered here") would be a guess.
// It stays a down/partial counter reason in observability, never a
// not-covered state. (Its old observability scope-set membership
// made the empty+no_coordinates -> not_covered branch unreachable.)
export const NOT_COVERED_REASONS = new Set([
  "no_metro",
  "no_dice_city",
  "state_required",
  "slug_state_mismatch",
  "no_venue_calendar",
]);

// Material vs informational notes (1645 §3.1, context-dependent):
// state_resolved_by_geocode is always informational;
// wrong_state_rows:<ST>:<n> is informational ONLY on empty +
// slug_state_mismatch (the pure case's evidence) and material on ok
// (usable rows were dropped). coordless_dropped:<n> is informational
// at n<=5 (a row or two without coords must not banner the lane
// "incomplete listings", 2026-12-15) and material above 5, matching
// the server degraded threshold. Every other note — including
// unknown future codes — is material by default (fail honest).
export const isMaterialNote = (n, status, reason) => {
  const coordless = /^coordless_dropped:([1-9]\d*)$/.exec(n);
  if (coordless) return Number(coordless[1]) > 5;
  return n !== "state_resolved_by_geocode" &&
    !(status === "empty" && reason === "slug_state_mismatch" &&
      /^wrong_state_rows:[A-Z]{2}:[1-9]\d*$/.test(n));
};

// Envelope { status, degraded, reason, notes } -> UI source state
// ("ok" | "empty" | "partial" | "down" | "timeout" | "not-covered"),
// or null when status is outside the envelope vocabulary (the shim's
// malformed-200 row owns that case: partial iff events in hand, else
// unknown; counters never see it from a real adapter).
//
// Precedence (first match wins, shared by UI and counters):
//   1. down/timeout status beats everything — a failed lane is
//      failed whatever reason it carries (incl. a scope reason).
//   2. Degraded/material beats scope: empty + scope reason +
//      degraded (or a material note) is partial, not not-covered.
//      The failure is banner-worthy and the scope fact survives in
//      the reason/copy; scope-beats-partial would hide the failure
//      behind a footnote and undercount partial in counters.
//   3. Pure scope (empty + scope reason, clean) is not-covered.
//   4. ok + degraded/material/scope-reason is partial (a scope
//      reason on ok is a contract violation: rows rendered, but the
//      lane's coverage claim cannot be trusted as complete).
//   5. Otherwise the envelope status stands: ok / empty (genuinely
//      searched). A non-scope reason on a clean envelope (e.g. a
//      future reason, or no_coordinates) does not change the state.
//
// `material` is an optional caller-resolved extra material fact the
// envelope fields alone do not state — the shim passes resolved
// pool truncation (lanePoolTruncated === true, however signalled);
// real adapter envelopes already carry capped as degraded + reason
// + note, so counters need no equivalent. It only ever upgrades
// ok/empty to partial, exactly like a material note.
export function classifyEnvelopeState(envelope = {}) {
  const { status, degraded, reason, notes } = envelope ?? {};
  if (status === "down" || status === "timeout") return status;
  if (status !== "ok" && status !== "empty") return null;
  const material = envelope.material === true ||
    (Array.isArray(notes) ? notes : []).some(
      (n) => typeof n === "string" && isMaterialNote(n, status, reason),
    );
  if (status === "empty" && (degraded || material)) return "partial";
  if (status === "empty" && NOT_COVERED_REASONS.has(reason))
    return "not-covered";
  if (status === "ok" &&
      (degraded || material || NOT_COVERED_REASONS.has(reason)))
    return "partial";
  return status;
}

// UI state -> counter outcome label (audit M1): the one spelling
// bridge. Counter labels are underscore enum tokens, so not-covered
// maps to not_covered; every other shared state is spelled the
// same in both vocabularies. "unknown" is shim-only (transport /
// malformed, never seen server-side) and maps to null, as does any
// non-state input — callers must not mint a counter outcome for it.
export function counterOutcomeForState(state) {
  if (state === "not-covered") return "not_covered";
  if (["ok", "empty", "partial", "down", "timeout"].includes(state))
    return state;
  return null;
}

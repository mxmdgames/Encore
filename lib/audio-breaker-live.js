// Live audio breaker instance + fail-open leg wrappers
// (zz-audio-breaker-1735 §3.4 wiring, packet 0106 §4.1 as amended
// A10.3). One breaker per isolate; cold start = closed (accepted).
// Provider flags stay OFF in prod until a recorded legal decision,
// and flag-off legs short-circuit before any network (lib/itunes.js,
// lib/photos.js) — construction here is one object, no timers, no
// I/O, no env read. Note lib/youtube.js imports normName from
// lib/itunes.js, so this singleton also constructs on that route
// (amendment A8); harmless for the same reason.
import { createAudioBreaker } from "./audio-breaker.js";
import { incrementCounter, classifyError } from "./observability.js";

export const audioBreaker = createAudioBreaker({
  // Enum-only forwarding (§7): labels are closed enums by
  // construction in the breaker; the registry re-validates and
  // collapses anything unknown to "other" (fail-visible). The
  // event's `alert` flag is deliberately not forwarded — alerting
  // derives from to="permanent_open" in the registry series
  // (packet §6.3), one source of truth.
  onEvent: ({ name, labels }) =>
    incrementCounter(name, { ...labels, surface: "hosting" }),
});

// Fail-open: a breaker bug must never take audio down with it.
// Unknown provider / malformed outcome throw in the machine (loud
// in tests); here they degrade to "leg proceeds, no vote" and count
// the error class. Legs pass their injected breaker (tests) or the
// singleton (prod). Assumption (A10.2): a throw inside acquire
// after probe-grant mutation would return the fail-open decision
// (probe:false, probeId:null); that leg's record then mismatches in
// half-open (counted only) and the slot strands until the 60s
// lease. Practically unreachable today — count() swallows onEvent
// throws and incrementCounter never throws.
export function acquireAudioLeg(breaker, provider, flags) {
  try { return breaker.acquire(provider, { flags }); }
  catch (err) {
    incrementCounter("encore_api_error_total",
      { error_class: classifyError(err), surface: "hosting" });
    return Object.freeze({ allowed: true, probe: false, probeId: null,
      state: "closed", reason: "breaker_error" });
  }
}
export function recordAudioLeg(breaker, provider, outcome, flags, probeId = null) {
  try { return breaker.record(provider, outcome, { flags, probeId }); }
  catch (err) {
    incrementCounter("encore_api_error_total",
      { error_class: classifyError(err), surface: "hosting" });
    return null;
  }
}
export const _resetAudioBreakerForTest = () => audioBreaker.reset();

// Stage A provider flags — server-only, fail closed.
//
// Every music provider defaults OFF in prod. A provider is on only when
// its env var is exactly the string "true" (strict ===); unset, empty,
// "false", "1", "TRUE", or any typo means off. Never VITE_-prefix these
// (that would ship them to browsers) and never import this module from
// client code — the client learns capability from API responses
// (`providers` + `flagsFingerprint`), not from env.
//
// Any future provider adapter (Deezer/SoundCloud/Bandcamp) MUST take
// `flags` the same way lib/itunes.js does and return its empty shape
// before any fetch when its flag is off. Setting a flag "true" in prod
// is a recorded legal/product decision (D1-D5), not a config tweak:
// scripts/check-flags.mjs fails the build on any prod "true" until that
// decision exists and the check is updated in the same commit.

export const PROVIDER_FLAG_VARS = {
  itunes: "ENCORE_ENABLE_ITUNES_PREVIEWS",
  deezer: "ENCORE_ENABLE_DEEZER_PREVIEWS",
  soundcloud: "ENCORE_ENABLE_SOUNDCLOUD_SCRAPE",
  bandcamp: "ENCORE_ENABLE_BANDCAMP_SCRAPE",
};

export function providerFlags(env) {
  return {
    itunes: env?.ENCORE_ENABLE_ITUNES_PREVIEWS === "true",
    deezer: env?.ENCORE_ENABLE_DEEZER_PREVIEWS === "true",
    // SoundCloud/Bandcamp embeds: artifact parity, default ON
    // (2026-12-15); env exactly "false" is the kill switch.
    soundcloud: env?.ENCORE_ENABLE_SOUNDCLOUD_SCRAPE !== "false",
    bandcamp: env?.ENCORE_ENABLE_BANDCAMP_SCRAPE !== "false",
  };
}

// Per-source native-playback kill switches (shutdown contingency):
// ENCORE_SC_NATIVE=off / ENCORE_BC_NATIVE=off stops native stream
// resolution for that source only — official embeds + previews carry
// playback. Whole-source removal remains ENCORE_ENABLE_*_SCRAPE=false.
export function nativeFlags(env) {
  return {
    soundcloud: env?.ENCORE_SC_NATIVE !== "off",
    bandcamp: env?.ENCORE_BC_NATIVE !== "off",
  };
}

export const ALL_PROVIDERS_OFF = Object.freeze({
  itunes: false,
  deezer: false,
  soundcloud: false,
  bandcamp: false,
});

// Normalize a caller-supplied flags object: omitted/partial/garbage
// flags fail closed (only literal true counts), so a future caller that
// forgets to pass flags gets all-off, never all-on.
export function normalizeFlags(flags) {
  return {
    itunes: flags?.itunes === true,
    deezer: flags?.deezer === true,
    soundcloud: flags?.soundcloud === true,
    bandcamp: flags?.bandcamp === true,
  };
}

// Cache-bucket key for provider-derived responses. A flag flip changes
// the fingerprint, so edge entries cached under the old fingerprint are
// orphaned instead of served. The client-supplied fp is only ever a
// cache-bucket selector, validated server-side; gating always uses
// server env.
export const flagsFingerprint = (f) => {
  const n = normalizeFlags(f);
  return `i${n.itunes ? 1 : 0}d${n.deezer ? 1 : 0}s${n.soundcloud ? 1 : 0}b${n.bandcamp ? 1 : 0}`;
};

export const isFingerprint = (v) =>
  typeof v === "string" && /^i[01]d[01]s[01]b[01]$/.test(v);

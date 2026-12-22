// Tonight Mix pool selection + shareable night links (
// 2026-12-15: flagship differentiator — "one tap hears your whole
// city tonight; one link shares that night").
//
// Pool rules: the mix draws from the already-filtered browse pool
// (genre/price/festivals/query applied by App). With no date preset
// it prefers tonight; a thin tonight (<3 shows) falls back honestly
// to tonight+tomorrow / this weekend / this week, and the label
// always names the pool it actually drew from. With a date preset
// active the pool is that preset's shows, labeled as such. One show
// per headliner (earliest), capped, date/time ordered.
//
// Share links encode only the view: city/state (never coordinates),
// date preset or specific date, genres, price
// cap, festivals-only, and play=tonight for the mix hero. No user
// identifiers, nothing stored server-side.

export const MIX_MIN_SHOWS = 3;
export const MIX_MAX_SHOWS = 24;

const isoDay = (d) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const parseIso = (iso) => {
  const [y, m, d] = String(iso ?? "").split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
};

const addDays = (iso, n) => {
  const d = parseIso(iso);
  if (!d) return iso;
  d.setDate(d.getDate() + n);
  return isoDay(d);
};

// Weekend (Sat+Sun) containing or following today, as [start, end]
// clamped to start no earlier than today.
export function weekendRange(todayIso) {
  const today = parseIso(todayIso);
  if (!today) return { start: todayIso, end: todayIso };
  const dow = today.getDay();
  const sat = new Date(today);
  if (dow === 0) sat.setDate(sat.getDate() - 1);
  else if (dow !== 6) sat.setDate(sat.getDate() + (6 - dow));
  const sun = new Date(sat);
  sun.setDate(sun.getDate() + 1);
  return {
    // Friday evening is part of the weekend for mix purposes.
    start: isoDay(dow === 0 || dow === 5 || dow === 6 ? today : sat),
    end: isoDay(sun),
  };
}

// An event is "on" a date when it starts that day or is an ongoing
// multi-day event spanning it (festivals sort as today elsewhere).
const onDate = (e, iso) =>
  e.date === iso || (e.date < iso && e.endDate && e.endDate >= iso);
const inRange = (e, start, end) =>
  (e.date >= start && e.date <= end) ||
  (e.date < start && e.endDate && e.endDate >= start);

// One show per headliner (earliest wins), date/time ordered, capped.
function dedupeCap(events, cap = MIX_MAX_SHOWS) {
  const sorted = [...events].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      String(a.time ?? "99:99").localeCompare(String(b.time ?? "99:99")),
  );
  const seen = new Set();
  const out = [];
  for (const e of sorted) {
    const key = String(e.artist ?? "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= cap) break;
  }
  return out;
}

const KIND_LABEL = {
  tonight: "Tonight",
  "tonight-tomorrow": "Tonight & tomorrow",
  tomorrow: "Tomorrow",
  weekend: "This weekend",
  week: "This week",
  month: "This month",
  custom: "These dates",
  upcoming: "Coming up",
};

/**
 * Select the mix pool from the filtered browse events.
 * opts: { todayIso, datePreset } — datePreset "all" runs the
 * tonight-first fallback chain; any other preset pools its own
 * shows. Returns { kind, label, events } (events may be []).
 */
export function selectMixPool(events, { todayIso, datePreset = "all" } = {}) {
  const pool = Array.isArray(events) ? events : [];
  const today = todayIso || isoDay(new Date());
  const make = (kind, list) => ({
    kind,
    label: KIND_LABEL[kind] ?? "Coming up",
    events: dedupeCap(list),
  });

  if (datePreset !== "all") {
    const kind = KIND_LABEL[datePreset] ? datePreset : "custom";
    return make(kind, pool);
  }

  const tonight = pool.filter((e) => onDate(e, today));
  if (dedupeCap(tonight).length >= MIX_MIN_SHOWS) return make("tonight", tonight);

  const tomorrowIso = addDays(today, 1);
  const weekend = weekendRange(today);
  const weekendPool = pool.filter((e) => inRange(e, weekend.start, weekend.end));
  // Weekend fallback only when it actually widens beyond tonight
  // (on Sunday the weekend IS tonight; tomorrow is the widening).
  if (
    weekend.end > today &&
    dedupeCap(weekendPool).length >= MIX_MIN_SHOWS
  ) {
    return make("weekend", weekendPool);
  }

  const twoDay = pool.filter((e) => onDate(e, today) || onDate(e, tomorrowIso));
  if (dedupeCap(twoDay).length >= MIX_MIN_SHOWS) {
    return make(tonight.length > 0 ? "tonight-tomorrow" : "tomorrow", twoDay);
  }

  const week = pool.filter((e) => inRange(e, today, addDays(today, 7)));
  if (dedupeCap(week).length >= 1) {
    // A thin two-day pool still beats a week when it has anything:
    // keep the nearer label honest.
    if (dedupeCap(twoDay).length >= 1) {
      return make(tonight.length > 0 ? "tonight-tomorrow" : "tomorrow", twoDay);
    }
    return make("week", week);
  }
  return make("upcoming", pool);
}

/** Hero title/sublabel naming exactly what the mix drew from. */
export function mixCopy(pool, { city, genres = [], maxPrice = null, festivalsOnly = false } = {}) {
  const n = pool?.events?.length ?? 0;
  const title =
    pool?.kind === "tonight"
      ? `Tonight in ${city}`
      : `${pool?.label ?? "Coming up"} in ${city}`;
  const parts = [pool?.label ?? "Coming up"];
  if (genres.length > 0) parts.push(genres.join(" + "));
  if (festivalsOnly) parts.push("Festivals");
  if (maxPrice !== null && maxPrice !== undefined) parts.push(`Up to $${maxPrice}`);
  parts.push(`${n} show${n === 1 ? "" : "s"}`);
  return { title, sub: parts.join(" · ") };
}

const WHEN_PRESETS = ["tonight", "weekend", "week", "month"];
const cleanShareText = (v) => {
  const t = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ");
  return t.length >= 1 && t.length <= 120 ? t : null;
};
const isIsoDate = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s ?? "") && parseIso(s) !== null &&
  isoDay(parseIso(s)) === s;

// Trip dates: a specific future day or range rides the link as
// when=YYYY-MM-DD or when=YYYY-MM-DD..YYYY-MM-DD (start <= end).
// Returns { start, end } or null for presets/junk.
export function whenRange(when) {
  if (isIsoDate(when)) return { start: when, end: when };
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(when ?? "");
  if (m && isIsoDate(m[1]) && isIsoDate(m[2]) && m[1] <= m[2])
    return { start: m[1], end: m[2] };
  return null;
}

/**
 * Encode a shareable night link (path + query, no origin).
 * state: { city, state, lat, lng, when, genres, maxPrice,
 * festivalsOnly, play } — when is a preset or YYYY-MM-DD.
 */
export function encodeNightLink(state = {}) {
  const params = new URLSearchParams();
  if (state.city) params.set("city", String(state.city).trim());
  if (state.state && /^[A-Za-z]{2}$/.test(String(state.state).trim()))
    params.set("state", String(state.state).trim().toUpperCase());
  // Coordinates are never emitted (city-link privacy invariant);
  // the recipient geocodes city+state on open.
  if (WHEN_PRESETS.includes(state.when) || whenRange(state.when))
    params.set("when", state.when);
  const genres = (Array.isArray(state.genres) ? state.genres : [])
    .map((g) => String(g).trim())
    .filter(Boolean)
    .slice(0, 6);
  if (genres.length > 0) params.set("genre", genres.join(","));
  if (Number.isFinite(Number(state.maxPrice)) && Number(state.maxPrice) > 0)
    params.set("price", String(Math.round(Number(state.maxPrice))));
  if (state.festivalsOnly) params.set("fest", "1");
  // Event playlist share: public listing facts only (name/artist/
  // venue/date above) — never an event id, ticket URL, or coords.
  const evName = cleanShareText(state.event?.name);
  const evArtist = cleanShareText(state.event?.artist);
  const evVenue = cleanShareText(state.event?.venue);
  if (evName) params.set("ev", evName);
  if (evArtist) params.set("artist", evArtist);
  if (evVenue) params.set("venue", evVenue);
  if (state.play === "lineup") params.set("play", "lineup");
  else if (state.play) params.set("play", "tonight");
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

/**
 * Decode a night link query string into view state, or null when it
 * carries no usable night (no city and no when/genre/play). Every
 * field is validated; junk is dropped, never trusted.
 */
export function decodeNightParams(search) {
  let params;
  try {
    params = new URLSearchParams(String(search ?? "").replace(/^\?/, ""));
  } catch {
    return null;
  }
  const cityRaw = (params.get("city") ?? "").trim();
  const city = cityRaw.length >= 2 && cityRaw.length <= 60 ? cityRaw : null;
  const stateRaw = (params.get("state") ?? "").trim();
  const state = /^[A-Za-z]{2}$/.test(stateRaw) ? stateRaw.toUpperCase() : null;
  // lat/lng params are deliberately ignored (never trusted from a
  // share link — they could carry a precise location the encoder
  // never emits); the recipient geocodes city+state on open.
  const coords = null;
  const whenRaw = (params.get("when") ?? "").trim();
  const when = WHEN_PRESETS.includes(whenRaw) || whenRange(whenRaw) ? whenRaw : null;
  const genres = (params.get("genre") ?? "")
    .split(",")
    .map((g) => g.trim())
    .filter((g) => g.length > 0 && g.length <= 40)
    .slice(0, 6);
  const priceNum = Number(params.get("price"));
  const maxPrice =
    Number.isFinite(priceNum) && priceNum > 0 && priceNum <= 10000
      ? Math.round(priceNum)
      : null;
  const festivalsOnly = params.get("fest") === "1";
  const play = params.get("play") === "tonight";
  const playLineup = params.get("play") === "lineup";
  const alerts = params.get("alerts") === "1";
  const alertArtist = alerts ? cleanShareText(params.get("artist")) : null;
  const alertVenue = alerts ? cleanShareText(params.get("venue")) : null;
  const evName = cleanShareText(params.get("ev"));
  const event = evName
    ? {
        name: evName,
        artist: cleanShareText(params.get("artist")),
        venue: cleanShareText(params.get("venue")),
        date: when && isIsoDate(when) ? when : null,
      }
    : null;
  if (!city && !when && genres.length === 0 && !play && !event && !alerts) return null;
  return { city, state, coords, when, genres, maxPrice, festivalsOnly, play, playLineup, event, alerts, alertArtist, alertVenue };
}

const normShare = (v) =>
  String(v ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Find the shared event in a loaded browse pool. Name+date is the
 * identity; artist/venue break ties (same festival name, two
 * cities). Returns the event or null — never a guess below the
 * name+date bar.
 */
export function matchSharedEvent(events, shared) {
  if (!shared?.name || !Array.isArray(events)) return null;
  const name = normShare(shared.name);
  const artist = normShare(shared.artist);
  const venue = normShare(shared.venue);
  let best = null;
  let bestScore = 0;
  for (const e of events) {
    if (normShare(e?.name) !== name) continue;
    const dateOk = !shared.date || e.date === shared.date ||
      (e.date < shared.date && e.endDate && e.endDate >= shared.date);
    if (!dateOk) continue;
    let score = 2;
    if (artist && normShare(e.artist) === artist) score += 1;
    if (venue && normShare(e.venue) === venue) score += 1;
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

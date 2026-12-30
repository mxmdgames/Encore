// Encore "Add to calendar" (.ics) generator — calendar-spec.md (2026-12-14).
//
// Pure serializer core (§12 build order step 1): canonical merged event ->
// RFC 5545 VCALENDAR bytes. No DOM, no network, no dependencies; the
// VTIMEZONE is generated at export time from the runtime's maintained IANA
// tz database (Intl/ICU), never hand-rolled and never cached across exports.
//
// The model (§0): the file carries the venue wall-clock time with the
// venue's IANA TZID, show time as DTSTART, doors as doors, and no time,
// end, or duration the source did not state.
//
// Input is the canonical event (datetime-spec.md §1.1) plus display fields,
// flat on one object:
//   { id, source, name, venue, address, city, state, artists: [name|{name}],
//     ageRestriction, url, isResale, cancelled, postponed, soldOut,
//     originalDate, localStartDate, precision, timeStatus, startLocal,
//     doorsLocal, startUtc, doorsUtc, endUtc, endLocal, endLocalDate,
//     isMultiDay, venueTimezone, tzSource, parseWarnings }
// Aliases accepted: eventName/title, ticketUrl, lineup, status string.
// startLocal/doorsLocal/endLocal are venue wall clock "2027-06-04T20:00"
// (seconds optional); endLocalDate is the INCLUSIVE last local date.
// This module never re-parses source payloads or display strings, and
// never reads the viewer's timezone (DTSTAMP is UTC).

export const CALENDAR_LIMITS_COPY =
  "Calendar entries don't update if the show changes — check the listing before you go.";

export class CalendarExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CalendarExportError";
    this.code = code; // "unavailable" | "invalid" | "vtimezone_failed"
  }
}

// ---------------------------------------------------------------------------
// Small pure helpers (date arithmetic in UTC only — never runtime-local)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const RRULE_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]; // RFC 5545 weekday tokens

function pad(n, w = 2) { return String(n).padStart(w, "0"); }

function isRealDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// "2027-06-04" -> {y,m,d} | null
function parseDateOnly(s) {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  return isRealDate(y, mo, d) ? { y, m: mo, d } : null;
}

function dateOnlyMs({ y, m, d }) { return Date.UTC(y, m - 1, d); }

function addDays(date, n) {
  const t = new Date(dateOnlyMs(date) + n * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function compactDate({ y, m, d }) { return `${y}${pad(m)}${pad(d)}`; }
function isoDate({ y, m, d }) { return `${y}-${pad(m)}-${pad(d)}`; }
function weekdayOf(date) { return WEEKDAYS[new Date(dateOnlyMs(date)).getUTCDay()]; }
function prettyDate(date) { return `${weekdayOf(date)}, ${MONTHS[date.m - 1]} ${date.d}`; }

// Venue wall clock "2027-06-04T20:00[:00]" (or bare "20:00" + fallbackDate)
// -> {date:{y,m,d}, hh, mm, ss} | null
function parseWall(s, fallbackDate = null) {
  if (typeof s !== "string") return null;
  s = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) {
    const date = { y: +m[1], m: +m[2], d: +m[3] };
    if (!isRealDate(date.y, date.m, date.d)) return null;
    const [hh, mm, ss] = [+m[4], +m[5], +(m[6] ?? 0)];
    if (hh > 23 || mm > 59 || ss > 59) return null;
    return { date, hh, mm, ss };
  }
  m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m && fallbackDate) {
    const [hh, mm, ss] = [+m[1], +m[2], +(m[3] ?? 0)];
    if (hh > 23 || mm > 59 || ss > 59) return null;
    return { date: fallbackDate, hh, mm, ss };
  }
  return null;
}

function wallMs(w) { // wall fields read as if UTC — arithmetic only
  return Date.UTC(w.date.y, w.date.m - 1, w.date.d, w.hh, w.mm, w.ss);
}
function compactWall(w) {
  return `${compactDate(w.date)}T${pad(w.hh)}${pad(w.mm)}${pad(w.ss)}`;
}
function time12(w) {
  const ap = w.hh < 12 ? "AM" : "PM";
  const h = w.hh % 12 === 0 ? 12 : w.hh % 12;
  return `${h}:${pad(w.mm)} ${ap}`;
}

function parseInstantMs(s) {
  if (s == null) return null;
  if (s instanceof Date) return Number.isFinite(s.getTime()) ? s.getTime() : null;
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  if (typeof s !== "string") return null;
  // Instants only: require an explicit offset/Z so a naive string is never
  // read as runtime-local (datetime-spec.md §2.1).
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s.trim())) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function cleanText(v) {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ").trim();
  return s === "" ? null : s;
}

// ---------------------------------------------------------------------------
// RFC 5545 encoding (§8)
// ---------------------------------------------------------------------------

export function escapeIcsText(s) {
  return String(s)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

const utf8Len = (s) => new TextEncoder().encode(s).length;

// Fold one logical line to <=75-octet physical lines (CRLF + single space),
// never splitting a multi-byte UTF-8 sequence or a "\" escape pair (§8.2).
export function foldIcsLine(line) {
  if (utf8Len(line) <= 75) return line;
  const chars = [...line]; // code points — surrogate pairs stay together
  const parts = [];
  let cur = "", curBytes = 0, limit = 75;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const b = utf8Len(ch);
    // Keep an escape pair together: don't end a physical line on the "\"
    // of "\,", "\;", "\\", "\n" when the escaped char would not fit.
    const pairBytes = ch === "\\" && i + 1 < chars.length ? b + utf8Len(chars[i + 1]) : b;
    if (curBytes + pairBytes > limit && cur !== "") {
      parts.push(cur);
      cur = " " + ch; curBytes = 1 + b; limit = 75;
    } else {
      cur += ch; curBytes += b;
    }
  }
  if (cur !== "") parts.push(cur);
  return parts.join("\r\n");
}

function serialize(lines) {
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// IANA timezone handling via Intl (the maintained tz database)
// ---------------------------------------------------------------------------

// Returns the canonical IANA name, or null. Abbreviations (MST, PDT) are
// never a TZID (§4.7): Intl silently maps some of them, so require a
// Zone/City form (or UTC) and validate against the database.
export function canonicalTimezone(tz) {
  if (typeof tz !== "string") return null;
  const name = tz.trim();
  if (name !== "UTC" && !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)+$/.test(name)) return null;
  try {
    const canon = new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
    const known = typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone") : null;
    if (known && !known.includes(canon) && canon !== "UTC") return null;
    return canon;
  } catch {
    return null;
  }
}

const dtfCache = new Map(); // formatters only — never generated VTIMEZONEs
function formatter(tz, extra = {}) {
  const key = tz + JSON.stringify(extra);
  if (!dtfCache.has(key)) {
    dtfCache.set(key, new Intl.DateTimeFormat("en-US", { timeZone: tz, ...extra }));
  }
  return dtfCache.get(key);
}

function partsInZone(tz, utcMs) {
  const parts = formatter(tz, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(utcMs));
  const p = {};
  for (const { type, value } of parts) p[type] = value;
  return {
    date: { y: +p.year, m: +p.month, d: +p.day },
    hh: +p.hour % 24, mm: +p.minute, ss: +p.second,
  };
}

// UTC offset (ms) in effect in tz at instant utcMs.
function offsetMsAt(tz, utcMs) {
  const w = partsInZone(tz, utcMs);
  return wallMs(w) - Math.floor(utcMs / 1000) * 1000;
}

function tzNameAt(tz, utcMs) {
  const parts = formatter(tz, { timeZoneName: "short", hour: "2-digit" })
    .formatToParts(new Date(utcMs));
  return parts.find((p) => p.type === "timeZoneName")?.value ?? tz;
}

// Venue wall clock -> instant. Ambiguous (fall-back) defaults to the
// earlier occurrence unless fold:"later"; nonexistent (spring-forward
// gap) uses the pre-transition offset (datetime-spec.md §2.4).
function wallToUtcMs(tz, wall, { fold = "earlier" } = {}) {
  const target = wallMs(wall);
  const offsets = new Set([
    offsetMsAt(tz, target - 12 * 3600e3),
    offsetMsAt(tz, target),
    offsetMsAt(tz, target + 12 * 3600e3),
  ]);
  const candidates = [...offsets].map((o) => target - o);
  const exact = candidates.filter((c) => wallMs(partsInZone(tz, c)) === target);
  if (exact.length) return fold === "later" ? Math.max(...exact) : Math.min(...exact);
  return Math.max(...candidates); // gap: pre-transition offset = latest UTC
}

function formatOffset(offsetMs) {
  const totalMin = Math.round(offsetMs / 60000);
  const sign = totalMin < 0 ? "-" : "+";
  const abs = Math.abs(totalMin);
  return `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

// Transitions of tz in [fromMs, toMs): [{utcMs, fromMs, toMs}] offsets.
// Daily sampling + binary search to the minute; modern transitions are
// never <1 day apart, and a missed pair would fail the sanity check in
// generateVTimezone rather than emit a wrong definition.
function findTransitions(tz, fromMs, toMs) {
  const out = [];
  let prevT = fromMs, prevOff = offsetMsAt(tz, fromMs);
  for (let t = fromMs + DAY_MS; t <= toMs; t += DAY_MS) {
    const off = offsetMsAt(tz, t);
    if (off !== prevOff) {
      let lo = prevT, hi = t; // offset(lo)=prevOff, offset(hi)=off
      while (hi - lo > 60e3) {
        const mid = lo + Math.floor((hi - lo) / 2 / 60e3) * 60e3;
        if (offsetMsAt(tz, mid) === prevOff) lo = mid; else hi = mid;
      }
      out.push({ utcMs: hi, fromMs: prevOff, toMs: off });
      prevOff = off;
    }
    prevT = t;
  }
  return out;
}

// Describe a transition's local onset (wall time under the FROM offset,
// per RFC 5545 observance DTSTART) as a recurrence pattern, if any.
function onsetPattern(tz, tr) {
  const wall = partsInZone(tz, tr.utcMs - 60e3); // just before, FROM offset
  // Onset wall time = transition instant read under the from-offset:
  const onset = new Date(tr.utcMs + tr.fromMs);
  const date = { y: onset.getUTCFullYear(), m: onset.getUTCMonth() + 1, d: onset.getUTCDate() };
  const hh = onset.getUTCHours(), mm = onset.getUTCMinutes(), ss = onset.getUTCSeconds();
  const dow = onset.getUTCDay();
  const nth = Math.ceil(date.d / 7);
  const isLast = addDays(date, 7).m !== date.m;
  return {
    month: date.m, day: date.d, dow, nth, isLast, hh, mm, ss,
    fromMs: tr.fromMs, toMs: tr.toMs,
    name: tzNameAt(tz, tr.utcMs + 60e3),
    wallBefore: wall,
  };
}

function observanceLines(kind, dtstartWall, rrule, fromMs, toMs, name) {
  const lines = [
    `BEGIN:${kind}`,
    `DTSTART:${dtstartWall}`,
  ];
  if (rrule) lines.push(`RRULE:${rrule}`);
  lines.push(
    `TZOFFSETFROM:${formatOffset(fromMs)}`,
    `TZOFFSETTO:${formatOffset(toMs)}`,
    `TZNAME:${escapeIcsText(name)}`,
    `END:${kind}`,
  );
  return lines;
}

// nth (or last) weekday of a month in a given year -> day of month.
function nthWeekdayDay(year, month, dow, nth, isLast) {
  if (isLast) {
    const last = new Date(Date.UTC(year, month, 0));
    return last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7);
  }
  const first = new Date(Date.UTC(year, month - 1, 1));
  return 1 + ((dow - first.getUTCDay() + 7) % 7) + (nth - 1) * 7;
}

// Generate VTIMEZONE logical lines for a canonical IANA zone covering the
// referenced instants (§6). Recurring DST zones get STANDARD/DAYLIGHT
// observances with RRULEs derived from the tz database's transitions
// around the referenced years; zones whose transitions don't follow a
// stable yearly rule (e.g. Ramadan shifts) get explicit observances for
// the window [minYear-1, maxYear+3]. Non-DST zones get one STANDARD.
// Throws on failure — the caller must fail the export, never emit a
// bare TZID (§6.5).
export function generateVTimezone(tz, refUtcMsList = [Date.now()]) {
  const canon = canonicalTimezone(tz);
  if (!canon) throw new CalendarExportError("vtimezone_failed", `Unknown timezone: ${tz}`);
  const refs = refUtcMsList.filter(Number.isFinite);
  const years = refs.map((t) => new Date(t).getUTCFullYear());
  const minYear = Math.min(...years, new Date().getUTCFullYear());
  const maxYear = Math.max(...years, minYear);
  const fromMs = Date.UTC(minYear - 2, 0, 1);
  const toMs = Date.UTC(maxYear + 5, 0, 1);
  const transitions = findTransitions(canon, fromMs, toMs);

  const head = ["BEGIN:VTIMEZONE", `TZID:${canon}`];
  const tail = ["END:VTIMEZONE"];

  if (transitions.length === 0) {
    const off = offsetMsAt(canon, refs[0] ?? Date.now());
    return [...head, ...observanceLines(
      "STANDARD", "19700101T000000", null, off, off,
      tzNameAt(canon, refs[0] ?? Date.now())), ...tail];
  }

  // Try a stable two-transition yearly rule over the central years.
  const byYear = new Map();
  for (const tr of transitions) {
    const y = new Date(tr.utcMs + tr.fromMs).getUTCFullYear();
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(tr);
  }
  const centralYears = [];
  for (let y = minYear - 1; y <= maxYear + 3; y++) centralYears.push(y);
  let rulePatterns = null;
  if (centralYears.every((y) => (byYear.get(y) ?? []).length === 2)) {
    const perYear = centralYears.map((y) =>
      byYear.get(y).map((tr) => onsetPattern(canon, tr))
        .sort((a, b) => a.month - b.month || a.day - b.day));
    const same = (a, b) =>
      a.month === b.month && a.hh === b.hh && a.mm === b.mm && a.ss === b.ss &&
      a.fromMs === b.fromMs && a.toMs === b.toMs && a.name === b.name &&
      ((a.dow === b.dow && ((a.isLast && b.isLast) || a.nth === b.nth)) || a.day === b.day);
    if (perYear.every((pair) => same(pair[0], perYear[0][0]) && same(pair[1], perYear[0][1]))) {
      rulePatterns = perYear[0].map((p, i) => {
        // Prefer weekday rule when it is the stable descriptor; a fixed
        // month-day rule only when the weekday position varies.
        const weekdayStable = perYear.every((pair) =>
          pair[i].dow === p.dow && ((pair[i].isLast && p.isLast) || pair[i].nth === p.nth));
        const byday = p.isLast ? `-1${RRULE_DAYS[p.dow]}` : `${p.nth}${RRULE_DAYS[p.dow]}`;
        const rrule = weekdayStable
          ? `FREQ=YEARLY;BYMONTH=${p.month};BYDAY=${byday}`
          : `FREQ=YEARLY;BYMONTH=${p.month};BYMONTHDAY=${p.day}`;
        const startYear = 1970;
        const startDay = weekdayStable
          ? nthWeekdayDay(startYear, p.month, p.dow, p.nth, p.isLast) : p.day;
        const dtstart = `${startYear}${pad(p.month)}${pad(startDay)}T${pad(p.hh)}${pad(p.mm)}${pad(p.ss)}`;
        const kind = p.toMs > p.fromMs ? "DAYLIGHT" : "STANDARD";
        return { kind, lines: observanceLines(kind, dtstart, rrule, p.fromMs, p.toMs, p.name) };
      });
    }
  }
  if (rulePatterns) {
    // DAYLIGHT first, matching the §6.3 example shape.
    rulePatterns.sort((a, b) => (a.kind === "DAYLIGHT" ? 0 : 1) - (b.kind === "DAYLIGHT" ? 0 : 1));
    return [...head, ...rulePatterns.flatMap((r) => r.lines), ...tail];
  }

  // Explicit observances for the window around the referenced dates,
  // including the observance already in effect at the window start.
  const winFrom = Date.UTC(minYear - 1, 0, 1);
  const winTo = Date.UTC(maxYear + 4, 0, 1);
  const win = transitions.filter((t) => t.utcMs >= winFrom && t.utcMs < winTo);
  const offsets = new Set([offsetMsAt(canon, winFrom), ...win.map((t) => t.toMs)]);
  const minOff = Math.min(...offsets);
  const kindFor = (off) => (off > minOff ? "DAYLIGHT" : "STANDARD");
  const lines = [...head];
  const startOff = offsetMsAt(canon, winFrom);
  const startWall = new Date(winFrom + startOff);
  lines.push(...observanceLines(kindFor(startOff),
    `${startWall.getUTCFullYear()}${pad(startWall.getUTCMonth() + 1)}${pad(startWall.getUTCDate())}T${pad(startWall.getUTCHours())}${pad(startWall.getUTCMinutes())}${pad(startWall.getUTCSeconds())}`,
    null, startOff, startOff, tzNameAt(canon, winFrom)));
  for (const tr of win) {
    const onset = new Date(tr.utcMs + tr.fromMs);
    lines.push(...observanceLines(kindFor(tr.toMs),
      `${onset.getUTCFullYear()}${pad(onset.getUTCMonth() + 1)}${pad(onset.getUTCDate())}T${pad(onset.getUTCHours())}${pad(onset.getUTCMinutes())}${pad(onset.getUTCSeconds())}`,
      null, tr.fromMs, tr.toMs, tzNameAt(canon, tr.utcMs + 60e3)));
  }
  return [...lines, ...tail];
}

// ---------------------------------------------------------------------------
// Event normalization (canonical fields only — §2)
// ---------------------------------------------------------------------------

function normalizeEvent(event) {
  if (!event || typeof event !== "object") {
    throw new CalendarExportError("invalid", "No event to export.");
  }
  const name = cleanText(event.name ?? event.eventName ?? event.title);
  const venue = cleanText(event.venue ?? event.venueName);
  const address = cleanText(event.address ?? event.venueAddress);
  const city = cleanText(event.city);
  const state = cleanText(event.state);
  const source = cleanText(event.source);
  const ticketSource = cleanText(event.ticketSource) ?? source;
  const localStartDate = parseDateOnly(event.localStartDate ?? event.date);
  const startWallRaw = parseWall(event.startLocal, localStartDate);
  const startDate = localStartDate ?? startWallRaw?.date ?? null;

  // A TBD/TBA flag or date precision nulls any placeholder time (§4.2,
  // CAL-12: Ticketmaster's midnight placeholder reaches no property).
  const timeTba = event.precision === "date" ||
    event.timeStatus === "tbd" || event.timeStatus === "tba" ||
    event.timeTBA === true || event.dateTBD === true;
  const startWall = timeTba ? null : startWallRaw;
  const doorsWall = parseWall(event.doorsLocal, startDate);
  const endWall = parseWall(event.endLocal, null);
  const endLocalDate = parseDateOnly(event.endLocalDate ?? event.endDate);

  const artistsRaw = event.artists ?? event.lineup ?? [];
  const artists = (Array.isArray(artistsRaw) ? artistsRaw : [])
    .map((a) => cleanText(typeof a === "string" ? a : a?.name))
    .filter(Boolean);

  const statusStr = typeof event.status === "string" ? event.status.toLowerCase() : "";
  return {
    id: event.id ?? event.mergedId ?? event.sourceEventId ?? null,
    name, venue, address, city, state, source, ticketSource, artists,
    ageRestriction: cleanText(event.ageRestriction ?? event.age),
    doorNote: cleanText(event.doorNote),
    doorNoteSource: cleanText(event.doorNoteSource),
    urlRaw: event.url ?? event.ticketUrl ?? event.listingUrl ?? null,
    // A StubHub ticket link is resale even when a merged festival's
    // listing source is another provider (ticketSource owns the URL).
    isResale: event.isResale === true || event.resale === true ||
      ticketSource === "StubHub",
    cancelled: event.cancelled === true || statusStr === "cancelled" || statusStr === "canceled",
    postponed: event.postponed === true || statusStr === "postponed",
    // Tri-state producer fact (§5): true = a new date is listed (the
    // start fields are that new date), false = postponed with no new
    // date (start fields, if retained, are the OLD date), null/absent
    // = producer did not state it. Never inferred from a retained date.
    postponedNewDateListed: event.postponedNewDateListed === true ? true
      : event.postponedNewDateListed === false ? false : null,
    soldOut: event.soldOut === true || statusStr === "soldout" || statusStr === "sold out",
    originalDate: parseDateOnly(event.originalDate ?? event.rescheduledFrom),
    startDate, startWall, doorsWall, endWall, endLocalDate,
    startUtcMs: parseInstantMs(event.startUtc),
    doorsUtcMs: parseInstantMs(event.doorsUtc),
    endUtcMs: parseInstantMs(event.endUtc),
    venueTimezoneRaw: event.venueTimezone ?? event.timezone ?? null,
    tzSource: event.tzSource ?? null,
    parseWarnings: Array.isArray(event.parseWarnings) ? event.parseWarnings : [],
  };
}

function validHttpUrl(raw) {
  if (typeof raw !== "string" || /[\s\u0000-\u001F\u007F]/.test(raw)) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

// Resolve everything the serializer + helper text need, applying the
// §3–§5 mapping. Throws CalendarExportError when export is unavailable.
function resolve(event, opts = {}) {
  const ev = normalizeEvent(event);
  const nowMs = parseInstantMs(opts.now) ?? (opts.now instanceof Date ? opts.now.getTime() : Date.now());

  if (!ev.name) throw new CalendarExportError("invalid", "Event name is missing.");
  if (ev.cancelled) {
    throw new CalendarExportError("unavailable", "Cancelled — calendar export unavailable.");
  }
  // §5: postponed exports only for a listed NEW date. Evidence is the
  // producer flag, or a stated originalDate different from the start
  // date. A retained start date alone is not evidence — it may be the
  // old date, and exporting it would calendar a show that moved.
  if (ev.postponed && ev.postponedNewDateListed !== true &&
      !(ev.originalDate && ev.startDate &&
        dateOnlyMs(ev.originalDate) !== dateOnlyMs(ev.startDate))) {
    throw new CalendarExportError("unavailable", "Postponed — new date not listed");
  }
  if (!ev.startDate) {
    throw new CalendarExportError("unavailable",
      ev.postponed ? "Postponed — new date not listed" : "Event date not listed.");
  }

  // §4.7: unknown/unresolvable venue timezone => no export, no floating
  // fallback — even though the wall time displays fine on the page.
  const tz = ev.tzSource === "unknown" ? null : canonicalTimezone(ev.venueTimezoneRaw);
  if (!tz) {
    throw new CalendarExportError("unavailable",
      "Calendar export unavailable — venue timezone not listed.");
  }
  // state_map is inferred too (state-majority zone, resolver rung 3b):
  // §4.7 requires the zone be named in DESCRIPTION for every
  // resolved-but-inferred rung, not only the three the spec enumerated
  // before state_map existed.
  const tzInferred = ["city_map", "state_map", "search_metro", "venue_coords"].includes(ev.tzSource);

  // Doors validation (CAL-08): corrupt doors are dropped, never exported.
  // Gap is computed from instants, not wall subtraction (§4.6).
  let doorsWall = ev.doorsWall;
  let doorsUtcMs = ev.doorsUtcMs;
  let startUtcMs = ev.startUtcMs;
  if (ev.startWall && startUtcMs == null) startUtcMs = wallToUtcMs(tz, ev.startWall);
  if (doorsWall && doorsUtcMs == null) doorsUtcMs = wallToUtcMs(tz, doorsWall);
  if (ev.startWall && doorsWall) {
    const gapMs = startUtcMs - doorsUtcMs;
    if (!(gapMs >= 0 && gapMs <= 4 * 3600e3)) { doorsWall = null; doorsUtcMs = null; }
  }

  // End: timed end wall (stated, or derived from the end instant in the
  // venue zone) vs date-only inclusive end — precision decides (§4.5).
  let endWall = ev.endWall;
  let endUtcMs = ev.endUtcMs;
  if (endWall && endUtcMs == null) endUtcMs = wallToUtcMs(tz, endWall, { fold: "later" });
  if (!endWall && endUtcMs != null) endWall = partsInZone(tz, endUtcMs);
  // Corrupt end (not after start) is "no end listed" (CAL-14, §4.3).
  if (ev.startWall && endUtcMs != null && endUtcMs <= startUtcMs) {
    endWall = null; endUtcMs = null;
  }
  const endDate = ev.endLocalDate ?? endWall?.date ?? null;
  const multiDayDates = endDate != null &&
    dateOnlyMs(endDate) > dateOnlyMs(ev.startDate);
  // Late-night end (next date, before 06:00, <12h) is one night (§4.1).
  const lateNight = !!(ev.startWall && endWall && multiDayDates &&
    dateOnlyMs(endDate) - dateOnlyMs(ev.startDate) === DAY_MS &&
    endWall.hh < 6 && endUtcMs - startUtcMs < 12 * 3600e3);
  const isMultiDay = multiDayDates && !lateNight;

  // Past shows get no export (§5). Timed with a known end: past at the
  // end. Timed without: datetime-spec §6.4 grace (start + 2h) so a show
  // in progress can still be added. Date-only: past after its last day.
  const venueToday = partsInZone(tz, nowMs).date;
  let past = false;
  if (ev.startWall) {
    past = endUtcMs != null ? nowMs >= endUtcMs : nowMs > startUtcMs + 2 * 3600e3;
  } else {
    const lastDay = endDate && multiDayDates ? endDate : ev.startDate;
    past = dateOnlyMs(lastDay) < dateOnlyMs(venueToday);
  }
  if (past) throw new CalendarExportError("unavailable", "This show has already happened.");

  // §3 mapping: timed show / doors-only all-day / date-only all-day.
  const timed = ev.startWall != null;
  const doorsOnly = !timed && doorsWall != null;
  let dtstart, dtend = null, status, transp, endNotListed = false;

  if (timed) {
    dtstart = `DTSTART;TZID=${tz}:${compactWall(ev.startWall)}`;
    status = "CONFIRMED"; transp = "OPAQUE";
    if (endWall && ev.endWall != null || endWall && endUtcMs != null && !ev.endLocalDate) {
      dtend = `DTEND;TZID=${tz}:${compactWall(endWall)}`;
    } else if (isMultiDay && ev.endLocalDate && endUtcMs == null) {
      // Mixed precision: timed start, date-only inclusive end (CAL-16).
      endNotListed = true;
    } else if (endWall && endUtcMs != null) {
      dtend = `DTEND;TZID=${tz}:${compactWall(endWall)}`;
    } else {
      endNotListed = true; // §4.3: omit DTEND/DURATION, never invent
    }
  } else if (isMultiDay && ev.endLocalDate && !endWall) {
    // Date-only festival, inclusive end -> exclusive DTEND (§4.5, CAL-15).
    dtstart = `DTSTART;VALUE=DATE:${compactDate(ev.startDate)}`;
    dtend = `DTEND;VALUE=DATE:${compactDate(addDays(ev.endLocalDate, 1))}`;
    status = "CONFIRMED"; transp = "OPAQUE";
  } else {
    // Date-only / TBA / doors-only / mixed date-start (CAL-10/11/17/18).
    dtstart = `DTSTART;VALUE=DATE:${compactDate(ev.startDate)}`;
    if (!isMultiDay && !endWall) {
      dtend = `DTEND;VALUE=DATE:${compactDate(addDays(ev.startDate, 1))}`;
    }
    // Mixed precision (timed end): omit DTEND rather than invent (§4.5).
    status = "TENTATIVE"; transp = "TRANSPARENT";
  }

  return {
    ev, tz, tzInferred, nowMs, timed, doorsOnly, doorsWall, doorsUtcMs,
    startUtcMs, endWall, endUtcMs, endDate, isMultiDay, lateNight,
    dtstart, dtend, status, transp, endNotListed,
  };
}

// ---------------------------------------------------------------------------
// DESCRIPTION / SUMMARY / LOCATION (§7.2)
// ---------------------------------------------------------------------------

function firstDescriptionLine(r) {
  const { ev, tz } = r;
  if (r.timed && r.doorsWall) {
    const doors = r.doorsWall, show = ev.startWall;
    if (isoDate(doors.date) !== isoDate(show.date)) {
      // e.g. genuine midnight show (CAL-13): dates make it unambiguous.
      return `Doors ${prettyDate(doors.date)}, ${time12(doors)} · Show ${prettyDate(show.date)}, ${time12(show)} (${tz})`;
    }
    const base = `Doors ${time12(doors)} · Show ${time12(show)} (${tz})`;
    return r.lateNight ? `${base} — ${WEEKDAYS_FULL[new Date(dateOnlyMs(show.date)).getUTCDay()]} night.` : base;
  }
  if (r.timed && r.isMultiDay && ev.endLocalDate && r.endUtcMs == null) {
    return `Runs ${prettyDate(ev.startDate)}, ${time12(ev.startWall)} through ${prettyDate(ev.endLocalDate)} (${tz}).`;
  }
  if (r.timed) {
    const base = `Show ${time12(ev.startWall)} (${tz})`;
    return r.lateNight ? `${base} — ${WEEKDAYS_FULL[new Date(dateOnlyMs(ev.startWall.date)).getUTCDay()]} night.` : base;
  }
  if (r.doorsOnly && !r.isMultiDay) {
    return `Doors ${time12(r.doorsWall)} (${tz}). Show time not listed.`;
  }
  if (r.isMultiDay && ev.endLocalDate && !r.endWall) {
    const doors = r.doorsWall ? ` Doors ${time12(r.doorsWall)} on ${prettyDate(ev.startDate)}.` : "";
    return `Runs ${prettyDate(ev.startDate)} through ${prettyDate(ev.endLocalDate)} (venue time: ${tz}).${doors}`;
  }
  if (r.isMultiDay && r.endWall) {
    // Date-only start, timed end (CAL-17): end stated in words.
    return `Runs ${prettyDate(ev.startDate)} through ${prettyDate(r.endWall.date)}, ${time12(r.endWall)} (${tz}). Show time not listed yet${ev.source ? ` — confirm with ${ev.source} / the venue` : " — confirm with the venue"}.`;
  }
  if (r.endWall) {
    return `Runs ${prettyDate(ev.startDate)} through ${prettyDate(r.endWall.date)}, ${time12(r.endWall)} (${tz}). Show time not listed yet${ev.source ? ` — confirm with ${ev.source} / the venue` : " — confirm with the venue"}.`;
  }
  return `Show time not listed yet (venue time: ${tz})${ev.source ? ` — confirm with ${ev.source} / the venue` : " — confirm with the venue"}.`;
}

function descriptionLines(r, url) {
  const { ev, tz } = r;
  const lines = [firstDescriptionLine(r)];
  if (r.endNotListed) lines.push("End time not listed.");
  if (r.tzInferred) lines.push(`Times are venue time (${tz}).`);
  if (!ev.venue && (ev.city || ev.state)) lines.push("Venue not listed yet.");
  if (ev.ageRestriction) lines.push(`Age restriction: ${ev.ageRestriction} (as listed)`);
  if (ev.doorNote) lines.push("Door note" + (ev.doorNoteSource ? ` (as listed by ${ev.doorNoteSource})` : "") + `: ${ev.doorNote}`);
  if (ev.artists.length) lines.push(`On the bill, as listed: ${ev.artists.join(", ")}.`);
  if (ev.postponed && ev.originalDate) {
    lines.push(`Rescheduled — originally listed for ${prettyDate(ev.originalDate)}, ${ev.originalDate.y}.`);
  }
  if (ev.parseWarnings.includes("dst_gap") || ev.parseWarnings.includes("dst_ambiguous")) {
    lines.push("Note: the listed time falls in a daylight-saving transition — confirm the start time with the venue.");
  }
  lines.push(ev.source
    ? `Listed by ${ev.source}. Times and lineup can change — confirm with the venue or ${ev.source} before you travel.`
    : "Times and lineup can change — confirm with the venue before you travel.");
  if (url) {
    lines.push(r.ev.isResale
      ? `Resale tickets${ev.ticketSource ? ` via ${ev.ticketSource}` : ""}: ${url}`
      : `Tickets: ${url}`);
  }
  lines.push("Exported from Encore. Encore doesn't sell tickets.");
  return lines;
}

function summaryOf(ev) {
  if (ev.venue && !ev.name.toLowerCase().includes(ev.venue.toLowerCase())) {
    return `${ev.name} at ${ev.venue}`;
  }
  return ev.name;
}

function locationOf(ev) {
  const parts = [ev.venue, ev.address, ev.city, ev.state].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

// Stable UID per merged event (§7.1): same show re-exported = same UID.
export function calendarUid(event) {
  const ev = normalizeEvent(event);
  let basis = ev.id != null ? String(ev.id) : null;
  if (!basis) {
    basis = [ev.source, ev.name, ev.venue, ev.startDate ? isoDate(ev.startDate) : ""]
      .filter(Boolean).join("|");
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < basis.length; i++) {
      h1 = Math.imul(h1 ^ basis.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ basis.charCodeAt(basis.length - 1 - i), 0x85ebca6b) >>> 0;
    }
    basis = `h${h1.toString(16)}${h2.toString(16)}`;
  }
  const safe = basis.replace(/[^A-Za-z0-9._-]/g, "-").replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "") || "event";
  return `encore-${safe}@encore.invalid`;
}

function slugify(s) {
  return String(s ?? "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// {event-slug}-{venue-slug}-{localStartDate}.ics, <=80 chars (§8.6).
export function icsFilename(event) {
  const ev = normalizeEvent(event);
  const date = ev.startDate ? isoDate(ev.startDate) : "date-not-listed";
  const suffix = `-${date}.ics`;
  let slug = [slugify(ev.name) || "event", slugify(ev.venue)].filter(Boolean).join("-");
  const max = 80 - suffix.length;
  if (slug.length > max) slug = slug.slice(0, max).replace(/-+$/, "");
  return `${slug}${suffix}`;
}

function durationTrigger(totalSeconds) {
  const neg = totalSeconds < 0;
  let s = Math.abs(Math.round(totalSeconds));
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const body = `${h ? `${h}H` : ""}${m ? `${m}M` : ""}${s ? `${s}S` : ""}` || "0S";
  return `${neg ? "-" : ""}PT${body}`;
}

function dtstamp(nowMs) {
  const t = new Date(nowMs);
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}Z`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// Build the .ics file. Returns {ics, filename, uid, mimeType}.
// Throws CalendarExportError (code "unavailable" with the §1.5/§5 reason
// text, "invalid", or "vtimezone_failed") — no partial file is produced.
// opts: {now, generateVTimezone} — the generator hook exists so CAL-23
// failure can be tested; production uses the Intl-backed default.
export function buildIcs(event, opts = {}) {
  const r = resolve(event, opts);
  const { ev, tz } = r;
  const url = validHttpUrl(ev.urlRaw);
  const uid = calendarUid(event);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Encore//Concert Calendar Export//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];

  if (r.timed) {
    const refs = [r.startUtcMs, r.endUtcMs].filter(Number.isFinite);
    let vtz;
    try {
      const gen = opts.generateVTimezone ?? generateVTimezone;
      vtz = gen(tz, refs);
      if (!Array.isArray(vtz) || !vtz.some((l) => l === `TZID:${tz}`)) {
        throw new Error("VTIMEZONE missing or mismatched TZID");
      }
    } catch (e) {
      // §6.5: fail the export; a bare TZID fallback is forbidden.
      throw new CalendarExportError("vtimezone_failed",
        "Calendar file couldn't be created. Try again.");
    }
    lines.push(...vtz);
  }

  lines.push(
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dtstamp(r.nowMs)}`,
    r.dtstart,
  );
  if (r.dtend) lines.push(r.dtend);
  lines.push(`SUMMARY:${escapeIcsText(summaryOf(ev))}`);
  const loc = locationOf(ev);
  if (loc) lines.push(`LOCATION:${escapeIcsText(loc)}`);
  lines.push(`DESCRIPTION:${escapeIcsText(descriptionLines(r, url).join("\n"))}`);
  if (url) lines.push(`URL:${url}`);
  lines.push(`STATUS:${r.status}`, `TRANSP:${r.transp}`);

  if (r.timed && r.doorsWall) {
    // §3.1: one alarm, 60 min before doors, relative to show DTSTART.
    const triggerSec = -((r.startUtcMs - r.doorsUtcMs) / 1000 + 3600);
    const alarmText = ev.venue
      ? `Doors ${time12(r.doorsWall)} at ${ev.venue} — show ${time12(ev.startWall)}`
      : `Doors ${time12(r.doorsWall)} — show ${time12(ev.startWall)}`;
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(alarmText)}`,
      `TRIGGER;RELATED=START:${durationTrigger(triggerSec)}`,
      "END:VALARM",
    );
  }

  lines.push("END:VEVENT", "END:VCALENDAR");
  return {
    ics: serialize(lines),
    filename: icsFilename(event),
    uid,
    mimeType: "text/calendar;charset=utf-8",
  };
}

function zoneLabel(r) {
  if (r.ev.city) return r.ev.city;
  const seg = r.tz.split("/").pop() ?? r.tz;
  return seg.replace(/_/g, " ");
}

// UI contract (§1): availability + disabled reason, pre-download honesty
// line, accessible name. Never throws.
export function calendarAvailability(event, opts = {}) {
  let ev;
  try { ev = normalizeEvent(event); } catch { ev = null; }
  const label = "Add to calendar";
  const ariaLabel = ev?.name
    ? `Add ${ev.name}${ev.venue ? ` at ${ev.venue}` : ""} to calendar`
    : label;
  try {
    const r = resolve(event, opts);
    let helperText;
    if (r.timed && r.doorsWall) {
      helperText = `Show ${time12(r.ev.startWall)} · Doors ${time12(r.doorsWall)} (${zoneLabel(r)} time)`;
    } else if (r.timed) {
      helperText = `Show ${time12(r.ev.startWall)} (${zoneLabel(r)} time)` +
        (r.endNotListed ? " · End time not listed" : "");
    } else if (r.doorsOnly && !r.isMultiDay) {
      helperText = `All-day entry — doors ${time12(r.doorsWall)}, show time not listed`;
    } else if (r.isMultiDay) {
      helperText = `All-day entry — ${prettyDate(r.ev.startDate)} through ${prettyDate(r.endDate)}`;
    } else {
      helperText = "All-day entry — show time not listed yet";
    }
    return {
      available: true, reason: null, label, ariaLabel,
      formatHint: "Downloads an .ics file",
      helperText, limitsCopy: CALENDAR_LIMITS_COPY,
    };
  } catch (e) {
    return {
      available: false,
      reason: e instanceof CalendarExportError ? e.message : "Calendar export unavailable.",
      label, ariaLabel, formatHint: "Downloads an .ics file",
      helperText: null, limitsCopy: CALENDAR_LIMITS_COPY,
    };
  }
}

// Browser download mechanics (§1.4, §8.7): generate fresh at click time,
// Blob + object URL, delayed revoke for iOS Safari. UI announces
// `announce` politely and keeps focus on the button. Throws on failure
// so the UI can show the §1.4 error toast with no partial file.
export function downloadIcs(event, opts = {}) {
  const { ics, filename, uid, mimeType } = buildIcs(event, opts);
  const doc = opts.document ?? globalThis.document;
  const urlApi = opts.URL ?? globalThis.URL;
  if (!doc || typeof Blob === "undefined" || !urlApi?.createObjectURL) {
    throw new CalendarExportError("invalid", "Calendar file couldn't be created. Try again.");
  }
  const blob = new Blob([ics], { type: mimeType });
  const objectUrl = urlApi.createObjectURL(blob);
  const a = doc.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  const revoke = () => urlApi.revokeObjectURL(objectUrl);
  if (typeof setTimeout === "function") setTimeout(revoke, 4000); else revoke();
  const ev = normalizeEvent(event);
  return { filename, uid, announce: `Calendar file downloaded for ${ev.name}` };
}

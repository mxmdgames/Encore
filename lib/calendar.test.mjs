// Calendar .ics tests — calendar-spec.md §11 (CAL-01..32 automated;
// CAL-33..38 are manual UI/import checks).
// Run: node --test lib/calendar.test.mjs
// Also under a third runtime zone, per §11: TZ=America/Chicago and TZ=UTC.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildIcs, calendarAvailability, icsFilename, generateVTimezone,
  CalendarExportError,
} from "./calendar.js";

const NOW = "2026-12-14T22:18:00Z";
const unfold = (ics) => ics.replace(/\r\n /g, "");
const lines = (ics) => unfold(ics).split("\r\n").filter(Boolean);
const has = (ics, s) => unfold(ics).includes(s);

// §10.1 fixture: doors 19:00, show 20:00, end 23:00, Phoenix, Fri 2027-06-04.
const base = {
  id: "tm-1A2B3C", source: "Ticketmaster", name: "The National",
  venue: "The Van Buren", city: "Phoenix", state: "AZ",
  artists: ["The National"], ageRestriction: "18+",
  url: "https://example.com/tickets/1A2B3C",
  localStartDate: "2027-06-04", precision: "minute", timeStatus: "known",
  startLocal: "2027-06-04T20:00", doorsLocal: "2027-06-04T19:00",
  startUtc: "2027-06-05T03:00:00Z", doorsUtc: "2027-06-05T02:00:00Z",
  endUtc: "2027-06-05T06:00:00Z", endLocalDate: "2027-06-04",
  venueTimezone: "America/Phoenix", tzSource: "source", parseWarnings: [],
};
const build = (ev, opts = {}) => buildIcs(ev, { now: NOW, ...opts });

test("CAL-01 doors+show+end Phoenix (§10.1 shape)", () => {
  const { ics, filename, uid } = build(base);
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T200000"));
  assert.ok(has(ics, "DTEND;TZID=America/Phoenix:20270604T230000"));
  assert.ok(has(ics, "TRIGGER;RELATED=START:-PT2H"));
  assert.ok(has(ics, "DESCRIPTION:Doors 7:00 PM · Show 8:00 PM (America/Phoenix)\\nAge restriction: 18+ (as listed)\\nOn the bill\\, as listed: The National."));
  assert.ok(has(ics, "SUMMARY:The National at The Van Buren"));
  assert.ok(has(ics, "LOCATION:The Van Buren\\, Phoenix\\, AZ"));
  assert.ok(has(ics, "UID:encore-tm-1A2B3C@encore.invalid"));
  assert.equal(uid, "encore-tm-1A2B3C@encore.invalid");
  assert.ok(has(ics, "DTSTAMP:20261214T221800Z"));
  assert.ok(has(ics, "METHOD:PUBLISH"));
  assert.ok(has(ics, "STATUS:CONFIRMED\r\nTRANSP:OPAQUE"));
  // VTIMEZONE before VEVENT, Phoenix single STANDARD -0700 (§6.4)
  assert.ok(ics.indexOf("BEGIN:VTIMEZONE") < ics.indexOf("BEGIN:VEVENT"));
  assert.ok(has(ics, "TZID:America/Phoenix"));
  assert.ok(has(ics, "TZOFFSETFROM:-0700\r\nTZOFFSETTO:-0700\r\nTZNAME:MST"));
  assert.ok(!/DTSTART[^:\r\n]*:20270604T190000/.test(unfold(ics)), "doors never DTSTART");
  assert.ok(!/DTSTART[^\r\n]*T\d{6}Z/.test(unfold(ics)), "no UTC DTSTART");
  assert.ok(!/^DTSTART:2027/m.test(unfold(ics)), "no floating DTSTART");
  assert.equal(filename, "the-national-the-van-buren-2027-06-04.ics");
});

test("CAL-02 Denver summer: DST observances, MDT -0600", () => {
  const { ics } = build({ ...base, venueTimezone: "America/Denver", city: "Denver", state: "CO",
    startUtc: "2027-06-05T02:00:00Z", doorsUtc: "2027-06-05T01:00:00Z", endUtc: "2027-06-05T05:00:00Z" });
  assert.ok(has(ics, "DTSTART;TZID=America/Denver:20270604T200000"));
  assert.ok(has(ics, "BEGIN:DAYLIGHT"));
  assert.ok(has(ics, "TZOFFSETTO:-0600"));
  assert.ok(has(ics, "TZNAME:MDT"));
  assert.ok(has(ics, "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\n"));
  assert.ok(has(ics, "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\n"));
});

test("CAL-03 viewer/runtime zone independence (NY show)", () => {
  // Same bytes regardless of process TZ — suite is run under TZ=UTC and
  // TZ=America/Chicago; DTSTART is venue wall clock + TZID either way.
  const ev = { ...base, venueTimezone: "America/New_York", city: "New York", state: "NY",
    startUtc: "2027-06-05T00:00:00Z", doorsUtc: "2027-06-04T23:00:00Z", endUtc: "2027-06-05T03:00:00Z" };
  const a = build(ev).ics;
  assert.ok(has(a, "DTSTART;TZID=America/New_York:20270604T200000"));
  assert.ok(has(a, "TZNAME:EDT"));
  assert.equal(build(ev).ics, a);
});

test("CAL-04 doors 19:30 -> -PT1H30M; CAL-06 doors==show -> -PT1H", () => {
  const a = build({ ...base, doorsLocal: "2027-06-04T19:30", doorsUtc: "2027-06-05T02:30:00Z" }).ics;
  assert.ok(has(a, "TRIGGER;RELATED=START:-PT1H30M"));
  const b = build({ ...base, doorsLocal: "2027-06-04T20:00", doorsUtc: base.startUtc }).ics;
  assert.ok(has(b, "Doors 8:00 PM · Show 8:00 PM"));
  assert.ok(has(b, "TRIGGER;RELATED=START:-PT1H"));
});

test("CAL-05 show only: no VALARM, no doors text", () => {
  const { ics } = build({ ...base, doorsLocal: null, doorsUtc: null });
  assert.ok(!has(ics, "VALARM"));
  assert.ok(!/doors/i.test(unfold(ics)));
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T200000"));
  const avail = calendarAvailability({ ...base, doorsLocal: null, doorsUtc: null, endUtc: null }, { now: NOW });
  assert.equal(avail.helperText, "Show 8:00 PM (Phoenix time) · End time not listed");
});

test("CAL-07 late-night Fri 23:00-Sat 02:00", () => {
  const { ics } = build({ ...base, startLocal: "2027-06-04T23:00", doorsLocal: "2027-06-04T22:00",
    startUtc: "2027-06-05T06:00:00Z", doorsUtc: "2027-06-05T05:00:00Z",
    endUtc: "2027-06-05T09:00:00Z", endLocalDate: "2027-06-05" });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T230000"));
  assert.ok(has(ics, "DTEND;TZID=America/Phoenix:20270605T020000"));
  assert.ok(has(ics, "TRIGGER;RELATED=START:-PT2H"));
  assert.ok(!has(ics, "RRULE:FREQ=YEARLY;BYMONTH=6"), "no event RRULE");
  assert.ok(has(ics, "Friday night"));
});

test("CAL-08 corrupt doors dropped, exported as show-only", () => {
  const { ics } = build({ ...base, doorsLocal: "2027-06-04T21:00", doorsUtc: "2027-06-05T04:00:00Z" });
  assert.ok(!has(ics, "VALARM"));
  assert.ok(!has(ics, "9:00 PM"));
});

test("CAL-09 no end listed: no DTEND/DURATION, honest description", () => {
  const { ics } = build({ ...base, endUtc: null, endLocalDate: null });
  assert.ok(!has(ics, "DTEND"));
  assert.ok(!has(ics, "DURATION"));
  assert.ok(has(ics, "End time not listed."));
});

const dateOnly = { ...base, precision: "date", timeStatus: "tba",
  startLocal: null, doorsLocal: null, startUtc: null, doorsUtc: null,
  endUtc: null, endLocalDate: null, source: "Songkick" };

test("CAL-10 date-only TBA (§10.2 shape, string audit)", () => {
  const { ics } = build(dateOnly);
  assert.ok(has(ics, "DTSTART;VALUE=DATE:20270604"));
  assert.ok(has(ics, "DTEND;VALUE=DATE:20270605"));
  assert.ok(has(ics, "STATUS:TENTATIVE"));
  assert.ok(has(ics, "TRANSP:TRANSPARENT"));
  assert.ok(has(ics, "Show time not listed yet (venue time: America/Phoenix) — confirm with Songkick / the venue."));
  for (const bad of ["T000000", "T190000", "T200000", "VALARM", "VTIMEZONE"]) {
    assert.ok(!has(ics, bad), `must not contain ${bad}`);
  }
  assert.equal(calendarAvailability(dateOnly, { now: NOW }).helperText,
    "All-day entry — show time not listed yet");
});

test("CAL-11 doors-only: all-day, doors as text only, no alarm", () => {
  const ev = { ...dateOnly, doorsLocal: "2027-06-04T19:00", doorsUtc: "2027-06-05T02:00:00Z" };
  const { ics } = build(ev);
  assert.ok(has(ics, "DTSTART;VALUE=DATE:20270604"));
  assert.ok(has(ics, "Doors 7:00 PM (America/Phoenix). Show time not listed."));
  assert.ok(!has(ics, "VALARM"));
  assert.ok(!/^(DTSTART|DTEND|TRIGGER)[^\r\n]*190000/m.test(unfold(ics)));
  assert.equal(calendarAvailability(ev, { now: NOW }).helperText,
    "All-day entry — doors 7:00 PM, show time not listed");
});

test("CAL-12 TM TBD midnight placeholder never reaches a property", () => {
  const { ics } = build({ ...base, precision: "date", timeStatus: "tba", timeTBA: true,
    startLocal: "2027-06-04T00:00", doorsLocal: null, endUtc: null, endLocalDate: null });
  assert.ok(has(ics, "DTSTART;VALUE=DATE:20270604"));
  assert.ok(!has(ics, "T000000"));
});

test("CAL-13 genuine corroborated midnight show is timed", () => {
  const { ics } = build({ ...base, startLocal: "2027-06-04T00:00",
    doorsLocal: "2027-06-03T23:00", startUtc: "2027-06-04T07:00:00Z",
    doorsUtc: "2027-06-04T06:00:00Z", endUtc: null, endLocalDate: null });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T000000"));
  assert.ok(has(ics, "TRIGGER;RELATED=START:-PT2H"));
  assert.ok(has(ics, "Doors Thu\\, Jun 3\\, 11:00 PM · Show Fri\\, Jun 4\\, 12:00 AM"));
});

test("CAL-14 corrupt end dropped -> CAL-09 shape", () => {
  const { ics } = build({ ...base, endUtc: "2027-06-05T02:00:00Z", // before start
    parseWarnings: ["end_not_after_start"] });
  assert.ok(!has(ics, "DTEND"));
  assert.ok(has(ics, "End time not listed."));
  assert.ok(!has(ics, "end_not_after_start"));
});

test("CAL-15 festival date-only inclusive end Fri-Sun (§10.3)", () => {
  const { ics } = build({ ...dateOnly, endLocalDate: "2027-06-06", isMultiDay: true });
  assert.ok(has(ics, "DTSTART;VALUE=DATE:20270604"));
  assert.ok(has(ics, "DTEND;VALUE=DATE:20270607"));
  assert.ok(has(ics, "STATUS:CONFIRMED"));
  assert.ok(has(ics, "TRANSP:OPAQUE"));
});

test("CAL-16 timed start + date-only inclusive end: no DTEND", () => {
  const { ics } = build({ ...base, startLocal: "2027-06-04T12:00", doorsLocal: null,
    doorsUtc: null, startUtc: "2027-06-04T19:00:00Z", endUtc: null, endLocalDate: "2027-06-06" });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T120000"));
  assert.ok(!has(ics, "DTEND"));
  assert.ok(has(ics, "Runs Fri\\, Jun 4\\, 12:00 PM through Sun\\, Jun 6 (America/Phoenix)."));
  assert.ok(has(ics, "End time not listed."));
});

test("CAL-17 date-only start + timed end: all-day, no DTEND, end in words", () => {
  const { ics } = build({ ...dateOnly, endLocal: "2027-06-06T23:00",
    endUtc: "2027-06-07T06:00:00Z", endLocalDate: "2027-06-06" });
  assert.ok(has(ics, "DTSTART;VALUE=DATE:20270604"));
  assert.ok(!has(ics, "DTEND"));
  assert.ok(has(ics, "through Sun\\, Jun 6\\, 11:00 PM"));
});

test("CAL-18 single-day end date == start date: next-day DTEND only", () => {
  const { ics } = build({ ...dateOnly, endLocalDate: "2027-06-04" });
  assert.ok(has(ics, "DTEND;VALUE=DATE:20270605"));
  assert.ok(!has(ics, "through"));
});

test("CAL-19 unknown venue timezone: no file, exact reason", () => {
  const ev = { ...base, venueTimezone: null, tzSource: "unknown" };
  assert.throws(() => build(ev), (e) => e instanceof CalendarExportError &&
    e.message === "Calendar export unavailable — venue timezone not listed.");
  const avail = calendarAvailability(ev, { now: NOW });
  assert.equal(avail.available, false);
  assert.equal(avail.reason, "Calendar export unavailable — venue timezone not listed.");
  // Abbreviations are never a TZID (§4.7), even though Intl maps MST.
  assert.throws(() => build({ ...base, venueTimezone: "MST" }), /timezone not listed/);
  assert.throws(() => build({ ...base, venueTimezone: "Not/AZone" }), /timezone not listed/);
});

test("CAL-20 inferred zone exports, zone named, internals absent", () => {
  const { ics } = build({ ...base, tzSource: "city_map", parseWarnings: ["tz_inferred"] });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T200000"));
  assert.ok(has(ics, "Times are venue time (America/Phoenix)."));
  assert.ok(!has(ics, "city_map") && !has(ics, "tz_inferred"));
});

test("CAL-20b state_map is inferred: zone named, internals absent", () => {
  const { ics } = build({ ...base, tzSource: "state_map" });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T200000"));
  assert.ok(has(ics, "Times are venue time (America/Phoenix)."));
  assert.ok(!has(ics, "state_map"));
});

test("CAL-21/22 DST gap and ambiguous wall times preserved + note", () => {
  const gap = build({ ...base, venueTimezone: "America/New_York", city: "New York", state: "NY",
    localStartDate: "2027-03-14", startLocal: "2027-03-14T02:30", doorsLocal: null,
    doorsUtc: null, startUtc: "2027-03-14T07:30:00Z", endUtc: null, endLocalDate: null,
    parseWarnings: ["dst_gap"] }).ics;
  assert.ok(has(gap, "DTSTART;TZID=America/New_York:20270314T023000"));
  assert.ok(has(gap, "daylight-saving transition — confirm the start time with the venue"));
  assert.ok(!has(gap, "dst_gap"));
  const amb = build({ ...base, venueTimezone: "America/New_York", city: "New York", state: "NY",
    localStartDate: "2027-11-07", startLocal: "2027-11-07T01:30", doorsLocal: null,
    doorsUtc: null, startUtc: "2027-11-07T05:30:00Z", endUtc: null, endLocalDate: null,
    parseWarnings: ["dst_ambiguous"] }).ics;
  assert.ok(has(amb, "DTSTART;TZID=America/New_York:20271107T013000"));
  assert.ok(has(amb, "daylight-saving transition"));
});

test("CAL-23 VTIMEZONE failure fails export, no bare TZID", () => {
  assert.throws(
    () => build(base, { generateVTimezone: () => { throw new Error("boom"); } }),
    (e) => e instanceof CalendarExportError && e.code === "vtimezone_failed");
  assert.throws(
    () => build(base, { generateVTimezone: () => ["BEGIN:VTIMEZONE", "END:VTIMEZONE"] }),
    (e) => e.code === "vtimezone_failed");
});

test("CAL-24 diacritics, escaping, folding <=75 octets, CRLF, no BOM", () => {
  const artists = Array.from({ length: 40 }, (_, i) => `Artist ${i} Sigur Rós`);
  const { ics } = build({ ...base, name: "Sigur Rós", venue: "Hall, West; Wing",
    artists });
  assert.ok(has(ics, "Sigur Rós"));
  assert.ok(has(ics, "Hall\\, West\\; Wing"));
  assert.ok(!ics.startsWith("\uFEFF"));
  assert.ok(ics.endsWith("\r\n"));
  assert.ok(!/(?<!\r)\n/.test(ics) && !/\r(?!\n)/.test(ics), "CRLF only");
  for (const phys of ics.split("\r\n")) {
    assert.ok(new TextEncoder().encode(phys).length <= 75, `line >75 octets: ${phys}`);
  }
  // Unfolding reproduces logical lines; no split multi-byte sequence.
  assert.ok(lines(ics).some((l) => l.startsWith("DESCRIPTION:Doors 7:00 PM")));
  assert.ok(!ics.includes("\uFFFD"));
});

test("CAL-25 CRLF injection in venue is inert text", () => {
  const evil = "Venue\r\nDTSTART:20270101T000000Z\r\nBEGIN:VEVENT";
  const { ics } = build({ ...base, venue: evil });
  const ls = lines(ics);
  const vevent = unfold(ics).split("BEGIN:VEVENT")[1];
  assert.equal(vevent.split("\r\n").filter((l) => l.startsWith("DTSTART")).length, 1);
  assert.equal(ls.filter((l) => l === "BEGIN:VEVENT").length, 1);
  assert.ok(has(ics, "DTSTART:20270101T000000Z".replace(":", ":")), "present only escaped");
  assert.ok(unfold(ics).includes("Venue\\nDTSTART:20270101T000000Z"));
});

test("CAL-26 URL verbatim; javascript: URL dropped entirely", () => {
  const url = "https://example.com/t?a=1&b=two%20words";
  const ok = build({ ...base, url }).ics;
  assert.ok(has(ok, `URL:${url}`));
  assert.ok(has(ok, `Tickets: ${url}`));
  const bad = build({ ...base, url: "javascript:alert(1)" }).ics;
  assert.ok(!has(bad, "javascript:"));
  assert.ok(!/^URL:/m.test(unfold(bad)));
  assert.ok(!has(bad, "Tickets:"));
});

test("CAL-27 re-export: identical UID/filename, only DTSTAMP differs", () => {
  const a = build(base);
  const b = buildIcs({ ...base }, { now: "2026-12-15T10:00:00Z" });
  assert.equal(a.uid, b.uid);
  assert.equal(a.filename, b.filename);
  const strip = (s) => unfold(s).replace(/DTSTAMP:[^\r\n]+/, "DTSTAMP:X");
  assert.equal(strip(a.ics), strip(b.ics));
});

test("CAL-28 resale + sold out: allowed, labelled, no price/claim", () => {
  const { ics } = build({ ...base, source: "StubHub", isResale: true, soldOut: true });
  assert.ok(has(ics, "Resale tickets via StubHub: https://example.com/tickets/1A2B3C"));
  assert.ok(has(ics, "STATUS:CONFIRMED"));
  assert.ok(!has(ics, "$") && !/sold out/i.test(unfold(ics)));
});

test("CAL-28b merged festival: StubHub ticketSource is resale via StubHub, not listing source", () => {
  const { ics } = build({ ...base, source: "JamBase", ticketSource: "StubHub" });
  assert.ok(has(ics, "Resale tickets via StubHub: https://example.com/tickets/1A2B3C"));
  assert.ok(has(ics, "Listed by JamBase."));
  assert.ok(!has(ics, "Resale tickets via JamBase"));
  // Plain StubHub listing is resale even without an explicit isResale flag.
  const plain = build({ ...base, source: "StubHub" });
  assert.ok(has(plain.ics, "Resale tickets via StubHub:"));
});

test("CAL-29 cancelled / postponed-no-date / past: no file", () => {
  assert.throws(() => build({ ...base, cancelled: true }), CalendarExportError);
  assert.throws(() => build({ ...base, postponed: true, localStartDate: null,
    startLocal: null, doorsLocal: null }),
    /Postponed — new date not listed/);
  assert.throws(() => build(base, { now: "2027-06-06T00:00:00Z" }), /already happened/);
  assert.equal(calendarAvailability({ ...base, cancelled: true }, { now: NOW }).available, false);
});

test("CAL-30 postponed with new date: note + same UID", () => {
  const ev = { ...base, postponed: true, originalDate: "2027-05-07" };
  const { ics, uid } = build(ev);
  assert.ok(has(ics, "Rescheduled — originally listed for Fri\\, May 7\\, 2027."));
  assert.equal(uid, build(base).uid);
});

test("CAL-29b postponed, retained old date, no new-date evidence: no file", () => {
  assert.throws(
    () => build({ ...base, postponed: true, postponedNewDateListed: false }),
    /Postponed — new date not listed/);
  assert.throws(() => build({ ...base, postponed: true }),
    /Postponed — new date not listed/);
  assert.equal(
    calendarAvailability({ ...base, postponed: true }, { now: NOW }).available,
    false);
  const { ics } = build({ ...base, postponed: true, postponedNewDateListed: true });
  assert.ok(has(ics, "DTSTART;TZID=America/Phoenix:20270604T200000"));
  assert.ok(!has(ics, "Rescheduled"));
  assert.throws(
    () => build({ ...base, cancelled: true, postponed: true, postponedNewDateListed: true }),
    /Cancelled/);
});

test("CAL-31 string audit across fixtures", () => {
  const fixtures = [base, dateOnly,
    { ...dateOnly, endLocalDate: "2027-06-06" },
    { ...base, doorsLocal: null, doorsUtc: null, endUtc: null }];
  for (const f of fixtures) {
    const { ics } = build(f);
    for (const bad of ["ORGANIZER", "ATTENDEE", "full lineup", "all artists",
      "complete bill", "$", "parseWarnings", "tzSource"]) {
      assert.ok(!has(ics, bad), `must not contain ${bad}`);
    }
    // Event RRULE forbidden (VTIMEZONE observance RRULEs are §6, allowed).
    const vevent = unfold(ics).split("BEGIN:VEVENT")[1];
    assert.ok(!vevent.includes("RRULE"));
    assert.equal(lines(ics).filter((l) => l === "BEGIN:VEVENT").length, 1);
  }
});

test("CAL-32 filename: diacritics, slashes, long names", () => {
  assert.equal(icsFilename({ ...base, name: "Sigur Rós / Beyoncé", venue: "A/B Hall" }),
    "sigur-ros-beyonce-a-b-hall-2027-06-04.ics");
  const long = icsFilename({ ...base, name: "X".repeat(120), venue: "Y".repeat(60) });
  assert.ok(long.length <= 80 && long.endsWith("-2027-06-04.ics"));
  assert.ok(!long.includes("/") && !long.startsWith("."));
});

test("VTIMEZONE: southern hemisphere + non-hour offsets + explicit-rule zone", () => {
  const syd = generateVTimezone("Australia/Sydney", [Date.UTC(2027, 5, 4)]).join("\n");
  assert.ok(syd.includes("TZID:Australia/Sydney"));
  assert.ok(syd.includes("TZOFFSETTO:+1100") && syd.includes("TZOFFSETTO:+1000"));
  const ktm = generateVTimezone("Asia/Kathmandu", [Date.UTC(2027, 5, 4)]).join("\n");
  assert.ok(ktm.includes("TZOFFSETTO:+0545"));
  // Casablanca's Ramadan shifts don't follow a stable yearly rule:
  // explicit observances must still cover the referenced date.
  // Last-weekday rules (London/Chatham) must derive RRULEs, not explicit lists.
  const lon = generateVTimezone("Europe/London", [Date.UTC(2027, 5, 4)]).join("\n");
  assert.ok(lon.includes("RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\n"));
  assert.ok(lon.includes("RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\n"));
  const chat = generateVTimezone("Pacific/Chatham", [Date.UTC(2027, 5, 4)]).join("\n");
  assert.ok(chat.includes("BYDAY=-1SU") && chat.includes("TZOFFSETTO:+1345"));
  const casa = generateVTimezone("Africa/Casablanca", [Date.UTC(2027, 5, 4)]);
  assert.ok(casa.some((l) => l === "TZID:Africa/Casablanca"));
  assert.ok(casa.filter((l) => l.startsWith("BEGIN:")).length > 3);
});

test("availability: aria name, format hint, limits copy (§1, §9)", () => {
  const a = calendarAvailability(base, { now: NOW });
  assert.equal(a.available, true);
  assert.equal(a.label, "Add to calendar");
  assert.equal(a.ariaLabel, "Add The National at The Van Buren to calendar");
  assert.equal(a.formatHint, "Downloads an .ics file");
  assert.equal(a.helperText, "Show 8:00 PM · Doors 7:00 PM (Phoenix time)");
  assert.match(a.limitsCopy, /don't update if the show changes/);
});

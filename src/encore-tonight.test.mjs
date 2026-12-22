// Tonight Mix pool/label rules + shareable night link round-trip.
// Run: node --test src/encore-tonight.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeNightParams,
  encodeNightLink,
  matchSharedEvent,
  mixCopy,
  selectMixPool,
  weekendRange,
  whenRange,
} from "./encore-tonight.js";

// 2026-12-15 is a Tuesday; 2026-12-18 Fri, 19 Sat, 20 Sun.
const ev = (artist, date, extra = {}) => ({ artist, date, time: "20:00", ...extra });

test("tonight pool when tonight has >=3 shows, deduped by headliner", () => {
  const pool = selectMixPool(
    [
      ev("A", "2026-12-15"), ev("B", "2026-12-15"), ev("C", "2026-12-15"),
      ev("A", "2026-12-15", { time: "22:00" }), ev("D", "2026-12-16"),
      ev("Fest", "2026-12-14", { endDate: "2026-12-16" }),
    ],
    { todayIso: "2026-12-15" },
  );
  assert.equal(pool.kind, "tonight");
  assert.deepEqual(pool.events.map((e) => e.artist), ["Fest", "A", "B", "C"]);
});

test("thin Tuesday falls back to tonight & tomorrow, labeled honestly", () => {
  const pool = selectMixPool(
    [ev("A", "2026-12-15"), ev("B", "2026-12-16"), ev("C", "2026-12-16"),
     ev("D", "2026-12-25")],
    { todayIso: "2026-12-15" },
  );
  assert.equal(pool.kind, "tonight-tomorrow");
  assert.equal(pool.label, "Tonight & tomorrow");
  assert.equal(pool.events.length, 3);
});

test("thin Friday falls back to this weekend", () => {
  const pool = selectMixPool(
    [ev("A", "2026-12-18"), ev("B", "2026-12-19"), ev("C", "2026-12-20"),
     ev("D", "2026-12-21")],
    { todayIso: "2026-12-18" },
  );
  assert.equal(pool.kind, "weekend");
  assert.deepEqual(pool.events.map((e) => e.artist), ["A", "B", "C"]);
});

test("Sunday thin tonight does not call itself weekend", () => {
  const pool = selectMixPool(
    [ev("A", "2026-12-20"), ev("B", "2026-12-21"), ev("C", "2026-12-21")],
    { todayIso: "2026-12-20" },
  );
  assert.equal(pool.kind, "tonight-tomorrow");
});

test("empty tonight/tomorrow falls to this week; nothing at all is empty", () => {
  const week = selectMixPool([ev("A", "2026-12-19")], { todayIso: "2026-12-15" });
  assert.equal(week.kind, "week");
  const none = selectMixPool([], { todayIso: "2026-12-15" });
  assert.equal(none.events.length, 0);
});

test("active date preset pools its own shows with its label", () => {
  const pool = selectMixPool(
    [ev("A", "2026-12-19"), ev("B", "2026-12-20")],
    { todayIso: "2026-12-15", datePreset: "weekend" },
  );
  assert.equal(pool.kind, "weekend");
  assert.equal(pool.events.length, 2);
  const custom = selectMixPool([ev("A", "2027-01-05")],
    { todayIso: "2026-12-15", datePreset: "custom" });
  assert.equal(custom.label, "These dates");
});

test("pool caps at 24 shows", () => {
  const many = Array.from({ length: 40 }, (_, i) => ev(`Artist ${i}`, "2026-12-15"));
  assert.equal(selectMixPool(many, { todayIso: "2026-12-15" }).events.length, 24);
});

test("weekendRange clamps to today on Sat/Sun", () => {
  assert.deepEqual(weekendRange("2026-12-15"), { start: "2026-12-19", end: "2026-12-20" });
  assert.deepEqual(weekendRange("2026-12-19"), { start: "2026-12-19", end: "2026-12-20" });
  assert.deepEqual(weekendRange("2026-12-20"), { start: "2026-12-20", end: "2026-12-20" });
});

test("mixCopy names pool, genre, price, count", () => {
  const pool = { kind: "tonight", label: "Tonight", events: [1, 2, 3] };
  assert.deepEqual(
    mixCopy(pool, { city: "Phoenix", genres: ["Jazz"], maxPrice: 50 }),
    { title: "Tonight in Phoenix", sub: "Tonight · Jazz · Up to $50 · 3 shows" },
  );
  const wknd = { kind: "weekend", label: "This weekend", events: [1] };
  assert.equal(mixCopy(wknd, { city: "Austin" }).title, "This weekend in Austin");
  assert.equal(mixCopy(wknd, { city: "Austin" }).sub, "This weekend · 1 show");
});

test("share link round-trips city/date/genre/price/play", () => {
  const link = encodeNightLink({
    city: "Phoenix", state: "AZ", lat: 33.4484, lng: -112.074,
    when: "tonight", genres: ["Jazz", "Hip-Hop/Rap"], maxPrice: 50,
    festivalsOnly: true, play: true, playLineup: false, event: null, alerts: false, alertArtist: null, alertVenue: null,
  });
  assert.ok(link.startsWith("/?"));
  const decoded = decodeNightParams(link.slice(1));
  assert.deepEqual(decoded, {
    city: "Phoenix", state: "AZ", coords: null,
    when: "tonight", genres: ["Jazz", "Hip-Hop/Rap"], maxPrice: 50,
    festivalsOnly: true, play: true, playLineup: false, event: null, alerts: false, alertArtist: null, alertVenue: null,
  });
});

test("specific date encodes; junk fields drop on decode", () => {
  const link = encodeNightLink({ city: "Chicago", state: "IL", when: "2026-12-20" });
  assert.equal(decodeNightParams(link.slice(1)).when, "2026-12-20");
  const junk = decodeNightParams(
    "?city=X&state=ZZZ&lat=999&lng=abc&when=whenever&genre=&price=-5&play=yes",
  );
  assert.equal(junk, null);
  assert.equal(decodeNightParams(""), null);
  assert.equal(decodeNightParams("?utm_source=whatever"), null);
});

test("trip date range round-trips; reversed/junk ranges drop", () => {
  const link = encodeNightLink({
    city: "Phoenix", state: "AZ", when: "2027-03-12..2027-03-14",
  });
  assert.equal(decodeNightParams(link.slice(1)).when, "2027-03-12..2027-03-14");
  assert.deepEqual(whenRange("2027-03-12..2027-03-14"),
    { start: "2027-03-12", end: "2027-03-14" });
  assert.deepEqual(whenRange("2027-03-12"),
    { start: "2027-03-12", end: "2027-03-12" });
  assert.equal(whenRange("2027-03-14..2027-03-12"), null);
  assert.equal(whenRange("2027-02-30..2027-03-01"), null);
  assert.equal(whenRange("tonight"), null);
  const junk = decodeNightParams("?city=Phoenix&state=AZ&when=2027-03-14..2027-03-12");
  assert.equal(junk.when, null);
});

test("encode omits unset fields and never emits identifiers", () => {
  assert.equal(encodeNightLink({}), "/");
  const link = encodeNightLink({ city: "Austin", state: "TX", when: "weekend" });
  assert.ok(!/user|token|session|id=/.test(link));
  const withCoords = encodeNightLink({ city: "Austin", state: "TX", lat: 30.27, lng: -97.74 });
  assert.ok(!/lat=|lng=/.test(withCoords));
});

test("event playlist link round-trips and matches the festival", () => {
  const link = encodeNightLink({
    city: "Phoenix", state: "AZ", when: "2026-12-30",
    festivalsOnly: true, play: "lineup",
    event: { name: "Decadence Arizona", artist: "Decadence", venue: "Phoenix Raceway" },
  });
  assert.ok(!/lat=|lng=|token|session/.test(link));
  const decoded = decodeNightParams(link.slice(1));
  assert.equal(decoded.playLineup, true);
  assert.equal(decoded.play, false);
  assert.deepEqual(decoded.event, {
    name: "Decadence Arizona", artist: "Decadence",
    venue: "Phoenix Raceway", date: "2026-12-30",
  });
  const pool = [
    { name: "Decadence Arizona", artist: "Decadence", venue: "Other Grounds", date: "2026-12-30" },
    { name: "Decadence Arizona", artist: "Decadence", venue: "Phoenix Raceway", date: "2026-12-30", endDate: "2026-12-31" },
    { name: "Other Fest", artist: "X", venue: "Phoenix Raceway", date: "2026-12-30" },
  ];
  assert.equal(matchSharedEvent(pool, decoded.event), pool[1]);
  assert.equal(matchSharedEvent(pool, { ...decoded.event, date: "2027-01-05" }), null);
  assert.equal(matchSharedEvent(pool, null), null);
});

test("shared event junk drops; control chars stripped", () => {
  const d = decodeNightParams("?city=Phoenix&ev=" + "x".repeat(200));
  assert.equal(d.event, null);
  const link = encodeNightLink({ event: { name: "A\u0007B" }, play: "lineup" });
  assert.equal(decodeNightParams(link.slice(1)).event.name, "A B");
});

test("alerts deep link decodes prefill, junk drops", () => {
  const d = decodeNightParams("?city=Phoenix&state=AZ&alerts=1&artist=Khruangbin&venue=The%20Van%20Buren");
  assert.equal(d.alerts, true);
  assert.equal(d.alertArtist, "Khruangbin");
  assert.equal(d.alertVenue, "The Van Buren");
  const noAlerts = decodeNightParams("?city=Phoenix&artist=Khruangbin");
  assert.equal(noAlerts.alerts, false);
  assert.equal(noAlerts.alertArtist, null);
});

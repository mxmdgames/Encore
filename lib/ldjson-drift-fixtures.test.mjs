// LD-JSON / structured-data drift fixtures, lane level
// (zz-ldjson-drift-fixtures-0112.md; audits zz-ldjson-parser-1810.md,
// zz-ldjson-fixtures.md, zz-source-genuine-empty-fixtures-1626.md).
//
// Parser-shape pins already live in lib/ldjson-events.vectors.json
// (49 cases, groups A-D) and the JamBase finder silent-empty fix is
// pinned in lib/ldjson-events.test.mjs — neither is duplicated here.
// This file covers what those do not: per-lane classification of
// genuine-empty (GE) vs malformed (MAL) vs schema-drift (DRIFT) vs
// filtered-zero (FZ) vs partial drift, for Songkick / Ticketmaster /
// Eventbrite / JamBase. Synthetic labeled payloads only; mock fetch,
// no network, no personal info.
//
// GREEN tests pin current correct behaviour (loud down, or clean
// genuine/filtered empty). RED tests are node:test `todo`: they run,
// fail with the exact desired assertion, and do not fail the suite
// (verified: todo failure exits 0). A later editor fixes against
// them by removing the todo marker — the test must then pass as-is.
// Desired targets are classification only (empty vs down vs
// degraded+note); note vocabulary is the editor's choice within the
// observability grammar unless an existing note is named.
//
// Flip gates (do not loosen speculatively): GE targets ship only
// with the 1626 live GE capture for that lane; DRIFT loosening
// (parsing a drifted shape instead of degrading) ships only with a
// census/probe observing that shape upstream (1810 §6.3). These
// fixtures define the target classification, not shipping permission.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  getSourceEvents, _resetStateForTest, extractJsonAfter,
} from "./zz-source-adapters.js";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({
  status, ok: status === 200, text: async () => text, body: null,
  headers: { get: () => null },
});
const ld = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const MAL = `<script type="application/ld+json">{"@type":"MusicEvent",}</script>`;
const PAD = `<!--${"x".repeat(2_100_000)}-->`; // > 2MB fetchText cap
const RED = { todo: "RED drift fixture: desired classification, see zz-ldjson-drift-fixtures-0112.md" };

const ev = (host, over = {}) => ({
  "@type": "MusicEvent", name: "Club Act",
  startDate: "2026-12-20T20:00:00", endDate: "2026-12-20T23:00:00",
  url: `https://www.${host}/show/1`, performer: [{ name: "Club Act" }],
  location: { name: "The Venue",
    address: { addressLocality: "Phoenix", addressRegion: "AZ" },
    geo: { latitude: 33.45, longitude: -112.07 } },
  ...over,
});
const itemList = (host) =>
  ld({ "@type": "ItemList", itemListElement: [ev(host)] });
// Field-drift row: startDate renamed to start_date (rawCount > 0,
// every row unusable — today indistinguishable from filtered-zero).
const driftRow = (host) => {
  const { startDate, ...rest } = ev(host);
  return { ...rest, start_date: "2026-12-20" };
};

async function songkick(page1, page2 = page1, search = null) {
  _resetStateForTest();
  const searchBody = search ??
    `<a href="https://www.songkick.com/metro-areas/123-us-phoenix">Phoenix, AZ, US</a>`;
  const fetchImpl = async (url) => String(url).includes("/search")
    ? res(200, searchBody)
    : res(200, String(url).includes("page=2") ? page2 : page1);
  return getSourceEvents("songkick", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
}
async function ticketmaster(page1, page2 = page1, page2Status = 200) {
  _resetStateForTest();
  const fetchImpl = async (url) => String(url).includes("page=2")
    ? res(page2Status, page2) : res(200, page1);
  return getSourceEvents("ticketmaster", { city: "Phoenix", state: "AZ" },
    { fetchImpl, now: NOW });
}
const ebBody = (obj) =>
  `<script>window.__SERVER_DATA__ = ${JSON.stringify(obj)};</script>`;
const ebRec = (over = {}) => ({
  name: "Club Act", url: "https://www.eventbrite.com/e/1",
  start_date: "2026-12-20", start_time: "20:00",
  primary_venue: { name: "The Venue",
    address: { city: "Phoenix", region: "AZ" },
    latitude: 33.45, longitude: -112.07 },
  ...over,
});
async function eventbrite(body) {
  _resetStateForTest();
  return getSourceEvents("eventbrite", { city: "Phoenix", state: "AZ" },
    { fetchImpl: async () => res(200, body), now: NOW });
}
// Flagstaff: no suburb allowlist entry, so browse+finder isolate.
// Caller coords apply the radius, so JB rows must sit in Flagstaff.
const jbEv = (over = {}) => ev("jambase.com", {
  location: { name: "The Venue",
    address: { addressLocality: "Flagstaff", addressRegion: "AZ" },
    geo: { latitude: 35.19, longitude: -111.65 } }, ...over });
const jbFest = (over = {}) => ({
  "@type": "Festival", name: "Winter Lights Festival",
  startDate: "2026-12-30", endDate: "2026-12-31",
  url: "https://www.jambase.com/festival/winter-lights-2026",
  performer: [{ name: "Headliner B" }],
  location: { name: "Big Raceway",
    address: { addressLocality: "Flagstaff", addressRegion: "AZ" },
    geo: { latitude: 35.19, longitude: -111.65 } }, ...over });
async function jambase(browse, finder = ld([]), browse2 = null) {
  _resetStateForTest();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("concerts/finder")) return res(200, finder);
    if (u.includes("/page/2")) return res(200, browse2 ?? browse);
    return res(200, browse);
  };
  return getSourceEvents("jambase",
    { city: "Flagstaff", state: "AZ", lat: 35.19, lng: -111.65 },
    { fetchImpl, now: NOW });
}
beforeEach(() => _resetStateForTest());

// ---------------------------------------------------------- GREEN pins
test("GREEN songkick MAL/DRIFT/typed-chrome total-zero = down/parse, never empty", async () => {
  for (const [label, body] of [
    ["malformed only", MAL],
    ["ItemList drift", itemList("songkick.com")],
    ["typed chrome only", ld([{ "@type": "WebPage", name: "Metro" }])],
    ["no LD at all", "<html>concerts</html>"],
  ]) {
    const r = await songkick(body);
    assert.equal(r.status, "down", label);
    assert.equal(r.reason, "parse", label);
    assert.equal(r.count, 0, label);
  }
});

test("GREEN ticketmaster MAL/DRIFT total-zero = down/parse, never empty", async () => {
  for (const [label, body] of [
    ["malformed only", MAL],
    ["ItemList drift", itemList("ticketmaster.com")],
  ]) {
    const r = await ticketmaster(body);
    assert.equal(r.status, "down", label);
    assert.equal(r.reason, "parse", label);
  }
});

test("GREEN songkick FZ past-only = clean empty (raw rows present, all filtered)", async () => {
  const r = await songkick(ld([ev("songkick.com", {
    startDate: "2026-12-01T20:00:00", endDate: "2026-12-01T23:00:00" })]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.notes, []);
});

test("GREEN songkick metro: genuine no-match = no_metro; zero anchors + challenge = down/challenge", async () => {
  const noMatch = await songkick(ld([ev("songkick.com")]), undefined,
    `<a href="https://www.songkick.com/metro-areas/999-us-tucson">Tucson, AZ, US</a>`);
  assert.equal(noMatch.status, "empty");
  assert.equal(noMatch.reason, "no_metro");
  const challenge = await songkick(ld([ev("songkick.com")]), undefined,
    "<html>Please complete the captcha</html>");
  assert.equal(challenge.status, "down");
  assert.equal(challenge.reason, "challenge");
});

test("GREEN eventbrite GE both results paths = clean empty", async () => {
  for (const obj of [
    { event_data: { category_search: { events: { results: [] } } } },
    { search_data: { events: { results: [] } } },
  ]) {
    const r = await eventbrite(ebBody(obj));
    assert.equal(r.status, "empty");
    assert.equal(r.degraded, false);
    assert.deepEqual(r.notes, []);
  }
});

test("GREEN eventbrite MAL/DRIFT container = down/parse, never empty", async () => {
  for (const [label, body] of [
    ["marker absent", "<html>new markup</html>"],
    ["results renamed both paths", ebBody({
      event_data: { category_search: { events: { resultz: [] } } },
      search_data: { events: { resultz: [] } } })],
    ["results retyped to object", ebBody(
      { search_data: { events: { results: {} } } })],
    ["corrupt JSON after marker",
      `<script>window.__SERVER_DATA__ = {"search_data":};</script>`],
  ]) {
    const r = await eventbrite(body);
    assert.equal(r.status, "down", label);
    assert.equal(r.reason, "parse", label);
  }
});

test("GREEN eventbrite FZ online-only = clean empty", async () => {
  const r = await eventbrite(ebBody({ search_data: { events: {
    results: [ebRec({ is_online_event: true })] } } }));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, false);
});

test("GREEN extractJsonAfter: absent marker / truncated object = null", () => {
  assert.equal(extractJsonAfter("<html></html>", "window.__SERVER_DATA__"), null);
  assert.equal(extractJsonAfter(
    `window.__SERVER_DATA__ = {"a":{"b":1}`, "window.__SERVER_DATA__"), null);
});

// ------------------------------------------- RED: genuine-empty shape
// Today every LD browse lane keys on rawCount===0, so a shape-valid
// empty container (the finder GE shape, ld([])) reads as down/parse
// (Songkick/TM) or browse_parse/suburb_parse (JamBase) — the exact
// conflation 1626 GE vs MUT exists to separate. Ship gated on the
// 1626 live GE capture per lane.
test("RED GE songkick ld([]) both pages = clean empty, not down/parse", RED, async () => {
  const r = await songkick(ld([]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.notes, []);
});

test("RED GE ticketmaster ld([]) both pages = clean empty, not down/parse", RED, async () => {
  const r = await ticketmaster(ld([]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.notes, []);
});

test("RED GE jambase browse ld([]) + finder ld([]) = clean empty, no browse_parse", RED, async () => {
  const r = await jambase(ld([]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, false);
  assert.deepEqual(r.notes, []);
});

test("RED GE jambase suburbs ld([]) = suburbLanes empty, no suburb_parse, not degraded", RED, async () => {
  _resetStateForTest();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("concerts/finder")) return res(200, ld([]));
    if (u.includes("concerts-in-phoenix")) return res(200, ld([ev("jambase.com")]));
    return res(200, ld([])); // every suburb page shape-valid empty
  };
  const r = await getSourceEvents("jambase",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.equal(r.degraded, false, `${r.notes}`);
  assert.ok(!r.notes.includes("suburb_parse"), `${r.notes}`);
  assert.ok(Object.values(r.suburbLanes).every((s) => s === "empty"),
    JSON.stringify(r.suburbLanes));
});

// ---------------------------------------------- RED: partial drift
// rawCount>0 anywhere masks drift everywhere else: a malformed or
// drifted page/block beside valid inventory reports clean ok.
test("RED PARTIAL songkick page2 malformed beside valid page1 = ok + degraded", RED, async () => {
  const r = await songkick(ld([ev("songkick.com")]), MAL);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED PARTIAL ticketmaster page2 malformed beside valid page1 = ok + degraded", RED, async () => {
  const r = await ticketmaster(ld([ev("ticketmaster.com")]), MAL);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED PARTIAL jambase browse page2 malformed beside valid page1 = ok + degraded", RED, async () => {
  const r = await jambase(ld([jbEv()]), ld([]), MAL);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED PARTIAL songkick malformed block beside valid block, same page = ok + degraded", RED, async () => {
  const r = await songkick(MAL + ld([ev("songkick.com")]));
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
});

test("RED PARTIAL songkick ItemList block beside valid block = ok + degraded (drift disclosed, not parsed)", RED, async () => {
  const r = await songkick(itemList("songkick.com") + ld([ev("songkick.com")]));
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
});

test("RED PARTIAL jambase finder malformed block beside Festival = ok + degraded", RED, async () => {
  const r = await jambase(ld([jbEv()]), MAL + ld([jbFest()]));
  assert.equal(r.status, "ok");
  assert.ok(r.events.some((e) => e.isFestival));
  assert.equal(r.degraded, true, `${r.notes}`);
});

// ------------------------------------- RED: all rows field-drifted
// Container parses, rawCount/results > 0, but every row drops on a
// renamed/missing field: today clean empty, identical to FZ.
test("RED DRIFT songkick all rows field-drifted = empty + degraded, not clean FZ", RED, async () => {
  for (const [label, row] of [
    ["start_date rename", driftRow("songkick.com")],
    ["name object", ev("songkick.com", { name: { text: "Club Act" } })],
    ["url only as @id", (() => { const { url, ...rest } = ev("songkick.com");
      return { ...rest, "@id": url }; })()],
  ]) {
    const r = await songkick(ld([row]));
    assert.equal(r.status, "empty", label);
    assert.equal(r.degraded, true, `${label}: ${r.notes}`);
    assert.ok(r.notes.length > 0, label);
  }
});

test("RED DRIFT ticketmaster all rows field-drifted = empty + degraded, not clean FZ", RED, async () => {
  const r = await ticketmaster(ld([driftRow("ticketmaster.com")]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED DRIFT jambase browse all rows field-drifted = empty + degraded, not clean FZ", RED, async () => {
  const { startDate, ...rest } = jbEv();
  const r = await jambase(ld([{ ...rest, start_date: "2026-12-20" }]));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED DRIFT jambase finder Festival rows field-drifted = ok + degraded, festival not silently lost", RED, async () => {
  const { startDate, ...rest } = jbFest();
  const r = await jambase(ld([jbEv()]),
    ld([{ ...rest, start_date: "2026-12-30" }]));
  assert.equal(r.status, "ok");
  assert.ok(!r.events.some((e) => e.isFestival));
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED DRIFT eventbrite all records field-drifted = empty + degraded, not clean FZ", RED, async () => {
  const { start_date, ...rest } = ebRec();
  const r = await eventbrite(ebBody({ search_data: { events: {
    results: [{ ...rest, startDate: "2026-12-20" }] } } }));
  assert.equal(r.status, "empty");
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

// ------------------------------------------------- RED: truncation
// Songkick/Eventbrite/finder disclose truncation; Ticketmaster and
// JamBase browse destructure it away entirely.
test("RED TRUNC ticketmaster truncated valid page = ok + degraded + oversized_partial", RED, async () => {
  const r = await ticketmaster(ld([ev("ticketmaster.com")]) + PAD);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.includes("oversized_partial"), `${r.notes}`);
});

test("RED TRUNC ticketmaster truncated zero-raw = down/oversized, not down/parse", RED, async () => {
  const r = await ticketmaster(ld([]) + PAD);
  assert.equal(r.status, "down");
  assert.equal(r.reason, "oversized");
});

test("RED TRUNC jambase browse truncated valid page = ok + degraded + oversized note", RED, async () => {
  const r = await jambase(ld([jbEv()]) + PAD);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.some((n) => n.includes("oversized")), `${r.notes}`);
});

// ------------------------------------------- RED: pagination / metro
test("RED PAGE ticketmaster page2 404 end-of-pagination = ok, not degraded, no http_404 note", RED, async () => {
  const r = await ticketmaster(ld([ev("ticketmaster.com")]), "not found", 404);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, false, `${r.notes}`);
  assert.deepEqual(r.notes, []);
});

test("RED DRIFT songkick metro single-quoted anchor href = down/parse, not no_metro", RED, async () => {
  const r = await songkick(ld([ev("songkick.com")]), undefined,
    `<a href='https://www.songkick.com/metro-areas/123-us-phoenix'>Phoenix, AZ, US</a>`);
  assert.equal(r.status, "down");
  assert.equal(r.reason, "parse");
});

test("RED DRIFT songkick metro zero anchors, no challenge text = down/parse, not no_metro", RED, async () => {
  // 1626 MUT-songkick-metro. Ship gated on a GE metro-search capture
  // proving what a genuine zero-result search page carries.
  const r = await songkick(ld([ev("songkick.com")]), undefined,
    "<html>search results</html>");
  assert.equal(r.status, "down");
  assert.equal(r.reason, "parse");
});

test("RED DRIFT songkick metro full-state label 'Phoenix, Arizona, US' resolves", RED, async () => {
  const r = await songkick(ld([ev("songkick.com")]), undefined,
    `<a href="https://www.songkick.com/metro-areas/123-us-phoenix">Phoenix, Arizona, US</a>`);
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
});

// ---------------------------------------------- RED: Eventbrite shape
test("RED DRIFT eventbrite primary results retyped, secondary valid = secondary kept + degraded", RED, async () => {
  const r = await eventbrite(ebBody({
    event_data: { category_search: { events: { results: {} } } },
    search_data: { events: { results: [ebRec()] } } }));
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
  assert.equal(r.degraded, true, `${r.notes}`);
});

test("RED DRIFT eventbrite primary results [] beside secondary records = degraded, not clean empty", RED, async () => {
  const r = await eventbrite(ebBody({
    event_data: { category_search: { events: { results: [] } } },
    search_data: { events: { results: [ebRec()] } } }));
  assert.equal(r.degraded, true, `${r.status} ${r.notes}`);
  assert.ok(r.notes.length > 0 || r.count > 0);
});

test("RED DRIFT eventbrite decoy marker mention before real assignment = real data parsed", RED, async () => {
  const r = await eventbrite(
    `<script>window.__SERVER_DATA__</script><script>var x={"a":1};</script>` +
    ebBody({ search_data: { events: { results: [ebRec()] } } }));
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
});

test("RED DRIFT extractJsonAfter array-root returns the array, not its first object", RED, () => {
  assert.deepEqual(
    extractJsonAfter(`window.__SERVER_DATA__ = [{"a":1}];`,
      "window.__SERVER_DATA__"),
    [{ a: 1 }]);
});

// ------------------------------------- RED: silent quality/cap drops
test("RED CAP jambase finder 41st Festival past cap = degraded, cap disclosed", RED, async () => {
  const fests = Array.from({ length: 41 }, (_, i) => jbFest({
    name: `Fest ${i} Festival`,
    url: `https://www.jambase.com/festival/fest-${i}` }));
  const r = await jambase(ld([jbEv()]), ld(fests));
  assert.equal(r.status, "ok");
  assert.equal(r.degraded, true, `${r.notes}`);
  assert.ok(r.notes.length > 0);
});

test("RED DRIFT songkick location-as-array row keeps venue/city/state", RED, async () => {
  const base = ev("songkick.com");
  const r = await songkick(ld([{ ...base, location: [base.location] }]));
  assert.equal(r.count, 1);
  assert.equal(r.events[0].venue, "The Venue");
  assert.equal(r.events[0].city, "Phoenix");
  assert.equal(r.events[0].state, "AZ");
});

test("RED DRIFT songkick geo {lat,lng} naming keeps coordinates", RED, async () => {
  const r = await songkick(ld([ev("songkick.com", { location: {
    name: "The Venue",
    address: { addressLocality: "Phoenix", addressRegion: "AZ" },
    geo: { lat: 33.45, lng: -112.07 } } })]));
  assert.equal(r.count, 1);
  assert.equal(r.events[0].lat, 33.45);
  assert.equal(r.events[0].lng, -112.07);
});

test("RED DRIFT jambase performers-as-plural keeps lineup artists", RED, async () => {
  const { performer, ...rest } = jbEv({ name: "Big Show Night" });
  const r = await jambase(ld([{ ...rest,
    performers: [{ name: "Opener A" }, { name: "Opener B" }] }]));
  assert.equal(r.count, 1);
  assert.ok(r.events[0].artists.includes("Opener A"),
    JSON.stringify(r.events[0].artists));
  assert.ok(r.events[0].artists.includes("Opener B"),
    JSON.stringify(r.events[0].artists));
});

// ------------------------------- RED: malformed vs drift distinction
test("RED CLASS songkick ItemList drift envelope distinguishable from malformed envelope", RED, async () => {
  const mal = await songkick(MAL);
  const drift = await songkick(itemList("songkick.com"));
  const sig = (r) => JSON.stringify(
    { status: r.status, reason: r.reason ?? null, notes: r.notes });
  assert.notEqual(sig(drift), sig(mal),
    `both ${sig(mal)}: census/diagnostic needed (1810 §6.1)`);
});

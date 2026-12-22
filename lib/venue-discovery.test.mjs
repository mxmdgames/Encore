// Venue auto-discovery tests (2026-12-22): flag/canary, seed
// capture, mining, probe/verify, store lifecycle, serving merge,
// river-bug membership, suburb derivation. Mock fetch only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  captureVenueUrl, discoveredVenuesForPlace, discoveryAdminSummary,
  discoveryCities, discoveryMode, fetchDiscoveredCalendar,
  mineCandidates, probeCandidate, runDiscovery,
  verifyDiscoveredRows, DISCOVERY_ROWS_KEY,
} from "./venue-discovery.js";
import {
  getSourceEvents, _buildMembershipPolicyForTest,
  _metroForSuburbForTest, _resetStateForTest, _suburbTuplesForTest,
} from "./zz-source-adapters.js";

const NOW = Date.parse("2026-12-22T17:00:00Z");
const TODAY = "2026-12-22";
beforeEach(() => _resetStateForTest());

const res = (status, text, headers = {}) => ({
  status, ok: status === 200, body: null,
  text: async () => text,
  json: async () => JSON.parse(text),
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
});
const ld = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const router = (routes) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(String(url));
    for (const [needle, reply] of routes)
      if (String(url).includes(needle))
        return typeof reply === "function" ? reply(url, init) : reply;
    return res(404, "not mocked");
  };
  fetchImpl.calls = calls;
  return fetchImpl;
};

// In-memory Upstash REST fake: hash/list/string commands used by
// discovery + approved-shows reads.
function fakeStore() {
  const hashes = new Map(), lists = new Map(), strings = new Map();
  const commands = [];
  const fetchImpl = async (url, init) => {
    const cmd = JSON.parse(init.body);
    commands.push(cmd);
    const [op, key, ...args] = cmd;
    let result = null;
    if (op === "HGETALL") {
      const h = hashes.get(key) ?? new Map();
      result = [...h.entries()].flat();
    } else if (op === "HSET") {
      if (!hashes.has(key)) hashes.set(key, new Map());
      hashes.get(key).set(String(args[0]), String(args[1]));
      result = 1;
    } else if (op === "LPUSH") {
      if (!lists.has(key)) lists.set(key, []);
      lists.get(key).unshift(String(args[0]));
      result = lists.get(key).length;
    } else if (op === "LTRIM") {
      const l = lists.get(key) ?? [];
      lists.set(key, l.slice(Number(args[0]), Number(args[1]) + 1));
      result = "OK";
    } else if (op === "LRANGE") {
      const l = lists.get(key) ?? [];
      const end = Number(args[1]) < 0 ? l.length : Number(args[1]) + 1;
      result = l.slice(Number(args[0]), end);
    } else if (op === "SET") {
      strings.set(key, String(args[0])); result = "OK";
    } else if (op === "GET") {
      result = strings.get(key) ?? null;
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  return {
    store: { url: "https://store.test", token: "test" },
    fetchImpl, hashes, lists, strings, commands,
  };
}
const storeEnv = (extra = {}) => ({
  KV_REST_API_URL: "https://store.test", KV_REST_API_TOKEN: "test",
  ...extra,
});

// ---------------------------------------------------------- flag + canary
test("discovery flag: unset=audit, explicit off/on, invalid fails closed", () => {
  assert.equal(discoveryMode({}), "audit");
  assert.equal(discoveryMode({ ENCORE_VENUE_DISCOVERY: "" }), "audit");
  assert.equal(discoveryMode({ ENCORE_VENUE_DISCOVERY: "off" }), "off");
  assert.equal(discoveryMode({ ENCORE_VENUE_DISCOVERY: " ON " }), "on");
  assert.equal(discoveryMode({ ENCORE_VENUE_DISCOVERY: "audit" }), "audit");
  assert.equal(discoveryMode({ ENCORE_VENUE_DISCOVERY: "yes" }), "off");
  assert.equal(discoveryMode(null), "audit");
});

test("discovery canary: unset=5 thin cities, empty=none, list exact", () => {
  assert.deepEqual(discoveryCities({}),
    ["tucson", "cincinnati", "louisville", "colorado-springs", "albuquerque"]);
  assert.deepEqual(
    discoveryCities({ ENCORE_VENUE_DISCOVERY_CITIES: "" }), []);
  assert.deepEqual(
    discoveryCities({ ENCORE_VENUE_DISCOVERY_CITIES: "tucson, phoenix" }),
    ["tucson", "phoenix"]);
});

// ---------------------------------------------------------- seed capture
test("captureVenueUrl: official seeds keep, junk/ticketing/social/SSRF reject", () => {
  assert.equal(captureVenueUrl("http://www.zanzabarlouisville.com"),
    "https://www.zanzabarlouisville.com/");
  assert.equal(captureVenueUrl(["https://facebook.com/zanzabar",
    "https://zanzabarlouisville.com/events"]),
    "https://zanzabarlouisville.com/events");
  // Tracking query stripped; affiliate redirector rejected.
  assert.equal(captureVenueUrl(
    "https://www.kentuckyperformingarts.org/venues/paristown-hall?utm_source=jambase"),
    "https://www.kentuckyperformingarts.org/venues/paristown-hall");
  assert.equal(captureVenueUrl(
    "https://ticketmaster.evyy.net/c/1/2?u=https%3A%2F%2Fticketmaster.com"),
    null);
  for (const bad of [
    "https://www.songkick.com/venues/1", "https://axs.com/events/1",
    "https://link.dice.fm/abc", "https://instagram.com/venue",
    "https://bit.ly/abc", "https://127.0.0.1/admin",
    "https://169.254.169.254/latest", "https://localhost:3000/",
    "https://venue.example.internal/", "https://user:pass@venue.com/",
    "https://venue.com:8443/", "javascript:alert(1)", "//venue.com",
    "not a url", "", null, undefined, 42, {}, ["https://t.co/x"],
  ]) assert.equal(captureVenueUrl(bad), null, String(bad));
});

// ---------------------------------------------------------- mining
const poolRow = (over = {}) => ({
  venue: "Zanzabar", city: "Louisville", state: "KY",
  date: "2027-01-10", artist: "Act One", lat: 38.23, lng: -85.74,
  venueUrl: "https://zanzabarlouisville.com", ...over,
});
test("mineCandidates: frequency threshold, needs-site, registry/address exclusion", () => {
  const events = [
    poolRow(), poolRow({ date: "2027-01-12", artist: "Act Two" }),
    poolRow({ venue: "One Off Room" }), // below threshold
    poolRow({ venue: "Seedless Club", venueUrl: null }),
    poolRow({ venue: "Seedless Club", venueUrl: null, date: "2027-01-11" }),
    poolRow({ venue: "3741 Alameda Blvd NW" }),
    poolRow({ venue: "3741 Alameda Blvd NW", date: "2027-01-11" }),
    // Headliners Music Hall already has a curated feed.
    poolRow({ venue: "Headliners Music Hall",
      venueUrl: "https://headlinerslouisville.com" }),
    poolRow({ venue: "Headliners Music Hall", date: "2027-01-11",
      venueUrl: "https://headlinerslouisville.com" }),
    poolRow({ date: "2026-12-01" }), // past: ignored
  ];
  const { candidates, needsSite } = mineCandidates(events, {
    citySlug: "louisville",
    place: { city: "Louisville", state: "KY" }, today: TODAY,
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, "Zanzabar");
  assert.equal(candidates[0].slug, "disc-louisville-zanzabar");
  assert.equal(candidates[0].listingCount, 2);
  assert.deepEqual(needsSite.map((n) => n.name), ["Seedless Club"]);
});

// ---------------------------------------------------------- verification
const cand = {
  name: "Zanzabar", city: "Louisville", state: "KY",
  site: "https://zanzabarlouisville.com",
  knownShows: [{ title: "Act One", date: "2027-01-10" }],
};
const feedRow = (title, date) => ({ title, date, url: "https://zanzabarlouisville.com/events/x" });
test("verifyDiscoveredRows: accept >=3 future + identity; reject classes", () => {
  const rows = [feedRow("Act One", "2027-01-10"),
    feedRow("Act Two", "2027-01-12"), feedRow("Act Three", "2027-01-15")];
  const ok = verifyDiscoveredRows(cand, {
    rows, pageText: "Zanzabar Louisville events", today: TODAY,
    finalUrl: "https://zanzabarlouisville.com/events",
  });
  assert.equal(ok.accepted, true);
  // Known-show match alone proves identity.
  assert.equal(verifyDiscoveredRows(cand, {
    rows, pageText: "upcoming shows", today: TODAY,
  }).identity, "known_show_match");
  // Too few future events.
  assert.equal(verifyDiscoveredRows(cand, {
    rows: rows.slice(0, 2), pageText: "Zanzabar Louisville", today: TODAY,
  }).reason, "too_few_future_events");
  // Placeholder horizon rows do not count.
  assert.equal(verifyDiscoveredRows(cand, {
    rows: [...rows.slice(0, 2), feedRow("Far", "2030-01-01")],
    pageText: "Zanzabar Louisville", today: TODAY,
  }).reason, "too_few_future_events");
  // Identity mismatch (parked/rotted seed).
  assert.equal(verifyDiscoveredRows(cand, {
    rows: [feedRow("A", "2027-01-10"), feedRow("B", "2027-01-11"),
      feedRow("C", "2027-01-12")],
    pageText: "Domain for sale", today: TODAY,
  }).reason, "identity_mismatch");
  // Hijacked seed: spam + no identity.
  assert.equal(verifyDiscoveredRows(cand, {
    rows: [feedRow("A", "2027-01-10"), feedRow("B", "2027-01-11"),
      feedRow("C", "2027-01-12")],
    pageText: "Online casino bonus free spins", today: TODAY,
  }).reason, "hijacked_or_spam");
  // Off-domain final host rejects even with identity text.
  assert.equal(verifyDiscoveredRows(cand, {
    rows, pageText: "Zanzabar Louisville", today: TODAY,
    finalUrl: "https://totally-different.example/events",
  }).reason, "off_domain_redirect");
});

// ---------------------------------------------------------- probing
const jsonLdPage = (venue, city) => `<html><head><title>${venue} ${city}</title></head><body>
  <h1>${venue}</h1>${ld([1, 2, 3].map((i) => ({
    "@type": "MusicEvent", name: `Act ${i}`,
    startDate: `2027-01-${10 + i}T20:00:00`,
    url: `https://zanzabarlouisville.com/events/act-${i}`,
    location: { name: venue },
  })))}</body></html>`;

test("probeCandidate: robots-first accept; disallowed path never fetched", async () => {
  const fetchImpl = router([
    ["zanzabarlouisville.com/robots.txt",
      res(200, "User-agent: *\nDisallow: /calendar\n")],
    ["zanzabarlouisville.com/events",
      res(200, jsonLdPage("Zanzabar", "Louisville"))],
  ]);
  const r = await probeCandidate(
    { ...cand, state: "KY" }, { fetchImpl, nowMs: NOW });
  assert.equal(r.accepted, true);
  assert.equal(r.feed.type, "jsonld");
  assert.ok(fetchImpl.calls[0].endsWith("/robots.txt"));
  assert.ok(!fetchImpl.calls.some((u) => u.includes("/calendar")));
});

test("probeCandidate: robots disallow-all rejects without page fetches", async () => {
  const fetchImpl = router([
    ["robots.txt", res(200, "User-agent: *\nDisallow: /\n")],
  ]);
  const r = await probeCandidate(cand, { fetchImpl, nowMs: NOW });
  assert.equal(r.accepted, false);
  assert.equal(r.reason, "robots_disallowed");
  assert.equal(fetchImpl.calls.length, 1);
});

test("probeCandidate: off-host redirect target is never fetched", async () => {
  const fetchImpl = router([
    ["robots.txt", res(200, "")],
    ["zanzabarlouisville.com",
      res(302, "", { location: "https://169.254.169.254/latest/meta-data" })],
  ]);
  const r = await probeCandidate(cand, { fetchImpl, nowMs: NOW });
  assert.equal(r.accepted, false);
  assert.ok(!fetchImpl.calls.some((u) => u.includes("169.254")));
});

test("fetchDiscoveredCalendar: manual redirect validation + robots", async () => {
  const venue = {
    slug: "disc-louisville-zanzabar", name: "Zanzabar",
    city: "Louisville", state: "KY",
    site: "https://zanzabarlouisville.com",
    feed: { type: "jsonld", url: "https://zanzabarlouisville.com/events" },
  };
  const redirecting = router([
    ["robots.txt", res(200, "")],
    ["zanzabarlouisville.com/events",
      res(301, "", { location: "https://evil.example/events" })],
  ]);
  await assert.rejects(
    fetchDiscoveredCalendar(venue, { fetchImpl: redirecting }),
    (err) => err.reason === "redirect");
  assert.ok(!redirecting.calls.some((u) => u.includes("evil.example")));
  const blocked = router([
    ["robots.txt", res(200, "User-agent: *\nDisallow: /events\n")],
  ]);
  await assert.rejects(
    fetchDiscoveredCalendar(venue, { fetchImpl: blocked }),
    (err) => err.reason === "robots_disallowed");
  const okFetch = router([
    ["robots.txt", res(200, "")],
    ["zanzabarlouisville.com/events",
      res(200, jsonLdPage("Zanzabar", "Louisville"))],
  ]);
  const { rows } = await fetchDiscoveredCalendar(venue,
    { fetchImpl: okFetch });
  assert.equal(rows.length, 3);
});

// ---------------------------------------------------------- run lifecycle
test("runDiscovery: flag off skips with zero fetches; audit accepts + audits", async () => {
  const fake = fakeStore();
  const off = await runDiscovery({
    store: fake.store, env: { ENCORE_VENUE_DISCOVERY: "off" },
    fetchImpl: fake.fetchImpl, sourceImpl: async () => {
      throw new Error("must not mine");
    }, nowMs: NOW,
  });
  assert.equal(off.skipped, "flag_off");
  assert.equal(fake.commands.length, 0);

  const probeFetch = router([
    ["store.test", (url, init) => fake.fetchImpl(url, init)],
    ["robots.txt", res(200, "")],
    ["zanzabarlouisville.com/events",
      res(200, jsonLdPage("Zanzabar", "Louisville"))],
    ["zanzabarlouisville.com", res(404, "no")],
  ]);
  const pool = { events: [poolRow(),
    poolRow({ date: "2027-01-12", artist: "Act Two" })] };
  const summary = await runDiscovery({
    store: fake.store,
    env: { ENCORE_VENUE_DISCOVERY_CITIES: "louisville" },
    fetchImpl: probeFetch,
    sourceImpl: async () => pool,
    nowMs: NOW,
  });
  assert.equal(summary.mode, "audit"); // unset default
  assert.equal(summary.accepted, 1);
  const rows = [...fake.hashes.get(DISCOVERY_ROWS_KEY).values()]
    .map((v) => JSON.parse(v));
  assert.equal(rows[0].status, "accepted");
  assert.equal(rows[0].feed.type, "jsonld");
  assert.ok(fake.lists.get("encore:venue-discovery:audit")
    .some((a) => JSON.parse(a).action === "accepted"));
});

test("runDiscovery: rejected candidate negative-caches (no re-probe)", async () => {
  const fake = fakeStore();
  let probes = 0;
  const probeFetch = router([
    ["store.test", (url, init) => fake.fetchImpl(url, init)],
    ["robots.txt", res(200, "")],
    ["zanzabarlouisville.com", () => { probes++; return res(404, "no"); }],
  ]);
  const pool = { events: [poolRow(),
    poolRow({ date: "2027-01-12", artist: "Act Two" })] };
  const args = {
    store: fake.store,
    env: { ENCORE_VENUE_DISCOVERY_CITIES: "louisville" },
    fetchImpl: probeFetch, sourceImpl: async () => pool, nowMs: NOW,
  };
  const first = await runDiscovery(args);
  assert.equal(first.rejected, 1);
  const afterFirst = probes;
  assert.ok(afterFirst > 0);
  const second = await runDiscovery(args);
  assert.equal(second.probed, 0);
  assert.equal(probes, afterFirst);
});

test("discoveredVenuesForPlace: audit/off merge nothing, on+canary only", async () => {
  const fake = fakeStore();
  const row = {
    id: "zanzabarlouisville.com|zanzabar",
    slug: "disc-louisville-zanzabar", name: "Zanzabar",
    city: "Louisville", state: "KY", lat: 38.23, lng: -85.74,
    site: "https://zanzabarlouisville.com",
    feed: { type: "jsonld", url: "https://zanzabarlouisville.com/events" },
    citySlug: "louisville", status: "accepted",
    expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
  };
  fake.hashes.set(DISCOVERY_ROWS_KEY,
    new Map([[row.id, JSON.stringify(row)]]));
  const place = { city: "Louisville", state: "KY" };
  // Audit: [] and the discovery rows key is never read.
  assert.deepEqual(await discoveredVenuesForPlace({
    store: fake.store, env: {}, place, fetchImpl: fake.fetchImpl,
    nowMs: NOW,
  }), []);
  assert.equal(fake.commands.length, 0);
  assert.deepEqual(await discoveredVenuesForPlace({
    store: fake.store, env: { ENCORE_VENUE_DISCOVERY: "off" },
    place, fetchImpl: fake.fetchImpl, nowMs: NOW,
  }), []);
  const on = await discoveredVenuesForPlace({
    store: fake.store, env: { ENCORE_VENUE_DISCOVERY: "on" },
    place, fetchImpl: fake.fetchImpl, nowMs: NOW,
  });
  assert.equal(on.length, 1);
  assert.equal(on[0].discovered, true);
  // Non-canary city and per-venue kill switch both exclude.
  assert.deepEqual(await discoveredVenuesForPlace({
    store: fake.store,
    env: { ENCORE_VENUE_DISCOVERY: "on",
      ENCORE_VENUE_DISCOVERY_CITIES: "tucson" },
    place, fetchImpl: fake.fetchImpl, nowMs: NOW,
  }), []);
  assert.deepEqual(await discoveredVenuesForPlace({
    store: fake.store,
    env: { ENCORE_VENUE_DISCOVERY: "on",
      ENCORE_VENUE_CAL_DISC_LOUISVILLE_ZANZABAR: "off" },
    place, fetchImpl: fake.fetchImpl, nowMs: NOW,
  }), []);
  // Expired row stops serving.
  assert.deepEqual(await discoveredVenuesForPlace({
    store: fake.store, env: { ENCORE_VENUE_DISCOVERY: "on" },
    place, fetchImpl: fake.fetchImpl, nowMs: NOW + 8 * 86_400_000,
  }), []);
});

test("discoveryAdminSummary: mode, counts, rejected reasons", async () => {
  const fake = fakeStore();
  fake.hashes.set(DISCOVERY_ROWS_KEY, new Map([
    ["a", JSON.stringify({ slug: "disc-x-a", name: "A", status: "accepted" })],
    ["b", JSON.stringify({ slug: "disc-x-b", name: "B",
      status: "rejected", reason: "identity_mismatch" })],
  ]));
  const s = await discoveryAdminSummary({
    store: fake.store, env: {}, fetchImpl: fake.fetchImpl,
  });
  assert.equal(s.mode, "audit");
  assert.deepEqual(s.counts,
    { accepted: 1, rejected: 1, expired: 0, total: 2 });
  assert.equal(s.venues.find((v) => v.name === "B").reason,
    "identity_mismatch");
});

// ---------------------------------------------------------- suburb derivation
test("suburb derivation: Louisville IN shore derived, curated preserved", () => {
  assert.deepEqual(_suburbTuplesForTest({ city: "Louisville", state: "KY" }),
    [["Jeffersonville", "IN"], ["New Albany", "IN"],
     ["Clarksville", "IN"], ["St Matthews", "KY"]]);
  // Curated entries keep exact order/count (no derived fill).
  assert.deepEqual(_suburbTuplesForTest({ city: "Cincinnati", state: "OH" }),
    [["Covington", "KY"], ["Newport", "KY"]]);
  assert.deepEqual(_suburbTuplesForTest({ city: "Phoenix", state: "AZ" }),
    [["Tempe", "AZ"], ["Mesa", "AZ"], ["Scottsdale", "AZ"],
     ["Glendale", "AZ"], ["Avondale", "AZ"]]);
  // No metro table entry: honest absence.
  assert.deepEqual(
    _suburbTuplesForTest({ city: "Colorado Springs", state: "CO" }), []);
  assert.deepEqual(
    _suburbTuplesForTest({ city: "Albuquerque", state: "NM" }), []);
  assert.deepEqual(_metroForSuburbForTest(
    { city: "Jeffersonville", state: "IN" }),
    { city: "Louisville", state: "KY" });
  assert.deepEqual(_metroForSuburbForTest({ city: "Chandler", state: "AZ" }),
    { city: "Phoenix", state: "AZ" });
  assert.equal(_metroForSuburbForTest({ city: "Louisville", state: "KY" }),
    null);
  assert.deepEqual(_metroForSuburbForTest(
    { city: "Louisville", state: "CO" }), { city: "Denver", state: "CO" });
});

test("keep-set seeds cross-river suburbs", () => {
  const cin = _buildMembershipPolicyForTest(
    { city: "Cincinnati", state: "OH" });
  assert.ok(cin.coordlessKeepSet.has("newport|KY"));
  assert.ok(cin.coordlessKeepSet.has("covington|KY"));
  const lou = _buildMembershipPolicyForTest(
    { city: "Louisville", state: "KY" });
  assert.ok(lou.coordlessKeepSet.has("jeffersonville|IN"));
  assert.ok(lou.coordlessKeepSet.has("new albany|IN"));
});

// ---------------------------------------------------------- river bug lanes
const nominatim = (lat, lon, city, state) => res(200, JSON.stringify([{
  lat: String(lat), lon: String(lon),
  address: { city, state },
}]));
test("river: TicketWeb Newport KY keeps, far SF row measured out", async () => {
  const twRow = (name, addr) => ({
    "@type": "MusicEvent", name,
    startDate: "2026-12-26T20:00:00",
    url: `https://www.ticketweb.com/event/${name.replace(/ /g, "-")}`,
    location: { name: `${name} Venue`, address: addr },
    performer: [{ name }],
  });
  const fetchImpl = router([
    ["nominatim", (url) => String(url).includes("Newport")
      ? nominatim(39.09, -84.49, "Newport", "Kentucky")
      : String(url).includes("Cincinnati")
        ? nominatim(39.10, -84.51, "Cincinnati", "Ohio")
        : nominatim(37.77, -122.42, "San Francisco", "California")],
    ["ticketweb.com", res(200, ld([
      twRow("River Act", "Newport, KY"),
      twRow("Far Act", "San Francisco, CA"),
      twRow("Home Act", "Cincinnati, OH"),
    ]))],
  ]);
  const r = await getSourceEvents("ticketweb",
    { city: "Cincinnati", state: "OH", lat: 39.10, lng: -84.51 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.events.map((e) => e.city).sort(),
    ["Cincinnati", "Newport"]);
});

test("river: Eventbrite Covington KY keeps; StubHub Newport KY keeps", async () => {
  const ebData = { event_data: { category_search: { events: { results: [{
    name: "River Act", url: "https://www.eventbrite.com/e/river-1",
    start_date: "2026-12-26", start_time: "20:00:00",
    primary_venue: { name: "River Venue", latitude: 39.08,
      longitude: -84.51,
      address: { city: "Covington", region: "KY" } },
  }, {
    name: "Far Act", url: "https://www.eventbrite.com/e/far-1",
    start_date: "2026-12-26", start_time: "20:00:00",
    primary_venue: { name: "Far Venue", latitude: 41.88,
      longitude: -87.63,
      address: { city: "Chicago", region: "IL" } },
  }] } } } };
  const ebFetch = router([["eventbrite.com",
    res(200, `window.__SERVER_DATA__ = ${JSON.stringify(ebData)};`)]]);
  const eb = await getSourceEvents("eventbrite",
    { city: "Cincinnati", state: "OH", lat: 39.10, lng: -84.51 },
    { fetchImpl: ebFetch, now: NOW });
  assert.deepEqual(eb.events.map((e) => e.city), ["Covington"]);

  const shItem = (name, city, st) => ({
    name, url: `https://www.stubhub.com/event/${name.replace(/ /g, "-")}`,
    venueName: `${name} Venue`, venueCity: city, venueStateProvince: st,
    eventMetadata: { common: {
      eventStartDateTime: Date.parse("2026-12-27T01:00:00Z") } },
  });
  const shFetch = router([
    ["nominatim", (url) => String(url).includes("Newport")
      ? nominatim(39.09, -84.49, "Newport", "Kentucky")
      : nominatim(39.96, -82.99, "Columbus", "Ohio")],
    ["stubhub.com", res(200,
      `<script id="index-data">${JSON.stringify({
        eventGrids: { 0: { items: [
          shItem("River Act", "Newport", "KY"),
          shItem("Far Act", "Columbus", "OH"),
        ] } },
      })}</script>`)],
  ]);
  const sh = await getSourceEvents("stubhub",
    { city: "Cincinnati", state: "OH", lat: 39.10, lng: -84.51 },
    { fetchImpl: shFetch, now: NOW });
  assert.deepEqual(sh.events.map((e) => e.city), ["Newport"]);
});

// ---------------------------------------------------------- seed capture lanes
test("seed capture: Songkick sameAs + JamBase offer host become venueUrl", async () => {
  const skEvent = {
    "@type": "MusicEvent", name: "Act One @ Zanzabar",
    startDate: "2027-01-10T20:00:00",
    url: "https://www.songkick.com/concerts/1",
    performer: [{ name: "Act One" }],
    location: { name: "Zanzabar", sameAs: "http://zanzabarlouisville.com",
      address: { addressLocality: "Louisville", addressRegion: "KY" },
      geo: { latitude: 38.23, longitude: -85.74 } },
  };
  const skFetch = router([
    ["songkick.com/search",
      res(200, `<a href="/metro-areas/1-us-louisville">Louisville, KY, US</a>`)],
    ["metro-areas/1", res(200, ld([skEvent]))],
  ]);
  const sk = await getSourceEvents("songkick",
    { city: "Louisville", state: "KY", lat: 38.25, lng: -85.76 },
    { fetchImpl: skFetch, now: NOW });
  assert.equal(sk.events[0].venueUrl, "https://zanzabarlouisville.com/");

  const jbEvent = {
    "@type": "MusicEvent", name: "Act One",
    startDate: "2027-01-10T20:00:00",
    url: "https://www.jambase.com/show/1",
    performer: [{ name: "Act One" }],
    offers: [{ url: "https://www.axs.com/events/1" },
      { url: "https://zanzabarlouisville.com/events/act-one" }],
    location: { name: "Zanzabar",
      address: { addressLocality: "Louisville", addressRegion: "KY" },
      geo: { latitude: 38.23, longitude: -85.74 } },
  };
  const jbFetch = router([
    ["concerts/finder", res(200, ld([]))],
    ["jambase.com/concerts/us/", res(200, ld([jbEvent]) +
      `<a href="/concerts/finder?type-filter=festival&lat=38.25&lng=-85.76">f</a>`)],
  ]);
  const jb = await getSourceEvents("jambase",
    { city: "Louisville", state: "KY", lat: 38.25, lng: -85.76 },
    { fetchImpl: jbFetch, now: NOW });
  const row = jb.events.find((e) => e.venue === "Zanzabar");
  assert.equal(row.venueUrl,
    "https://zanzabarlouisville.com/events/act-one");
});

// ---------------------------------------------------------- venue lane merge
test("venue lane: audit byte-identical, on merges discovered (canary only)", async () => {
  const fake = fakeStore();
  const row = {
    id: "zanzabarlouisville.com|zanzabar",
    slug: "disc-louisville-zanzabar", name: "Zanzabar",
    city: "Louisville", state: "KY", lat: 38.23, lng: -85.74,
    site: "https://zanzabarlouisville.com",
    feed: { type: "jsonld", url: "https://zanzabarlouisville.com/events" },
    citySlug: "louisville", status: "accepted",
    expiresAt: new Date(NOW + 7 * 86_400_000).toISOString(),
  };
  fake.hashes.set(DISCOVERY_ROWS_KEY,
    new Map([[row.id, JSON.stringify(row)]]));
  const headliners = `<html><body>${ld([{
    "@type": "MusicEvent", name: "Headliner Act",
    startDate: "2027-01-09T20:00:00",
    url: "https://headlinerslouisville.com/events/headliner-act",
    location: { name: "Headliners Music Hall" },
  }])}</body></html>`;
  const makeFetch = () => router([
    ["store.test", (url, init) => fake.fetchImpl(url, init)],
    ["robots.txt", res(200, "")],
    ["headlinerslouisville.com", res(200, headliners)],
    ["zanzabarlouisville.com/events",
      res(200, jsonLdPage("Zanzabar", "Louisville"))],
  ]);
  const query = { city: "Louisville", state: "KY", lat: 38.25, lng: -85.76 };

  const off = await getSourceEvents("venue", query,
    { fetchImpl: makeFetch(), now: NOW,
      env: storeEnv({ ENCORE_VENUE_DISCOVERY: "off" }) });
  const auditFetch = makeFetch();
  const audit = await getSourceEvents("venue", query,
    { fetchImpl: auditFetch, now: NOW, env: storeEnv() });
  assert.equal(JSON.stringify(audit.events), JSON.stringify(off.events));
  assert.deepEqual(audit.notes, off.notes);
  assert.ok(!auditFetch.calls.some(
    (u) => u.includes("zanzabarlouisville.com")));

  const on = await getSourceEvents("venue", query,
    { fetchImpl: makeFetch(), now: NOW,
      env: storeEnv({ ENCORE_VENUE_DISCOVERY: "on" }) });
  const discovered = on.events.filter((e) => e.discoveredVenue);
  assert.equal(discovered.length, 3);
  assert.ok(discovered.every((e) => e.venue === "Zanzabar"));
  assert.ok(on.events.some((e) => e.venue === "Headliners Music Hall"));

  // Non-canary city: on-mode still merges nothing there.
  const phx = await getSourceEvents("venue",
    { city: "Phoenix", state: "AZ", lat: 33.45, lng: -112.07 },
    { fetchImpl: makeFetch(), now: NOW,
      env: storeEnv({ ENCORE_VENUE_DISCOVERY: "on" }) });
  assert.ok(!phx.events.some((e) => e.discoveredVenue));
});

test("derived JamBase suburbs: parse/404 is honest empty, no degraded note", async () => {
  // Louisville has no curated allowlist entry; its Indiana-shore
  // tuples are derived. JamBase serves no browse inventory for
  // them (zero JSON-LD): suburbLanes empty, lane not degraded.
  const jbEvent = {
    "@type": "MusicEvent", name: "Home Act",
    startDate: "2027-01-10T20:00:00",
    url: "https://www.jambase.com/show/1",
    performer: [{ name: "Home Act" }],
    location: { name: "Zanzabar",
      address: { addressLocality: "Louisville", addressRegion: "KY" },
      geo: { latitude: 38.23, longitude: -85.74 } },
  };
  const fetchImpl = router([
    ["concerts/finder", res(200, ld([]))],
    ["concerts-in-louisville", res(200, ld([jbEvent]) +
      `<a href="/concerts/finder?type-filter=festival&lat=38.25&lng=-85.76">f</a>`)],
    ["concerts-in-st-matthews", res(200, ld([jbEvent]))],
    ["jambase.com/concerts/us/", res(200, "<html>no inventory</html>")],
  ]);
  const r = await getSourceEvents("jambase",
    { city: "Louisville", state: "KY", lat: 38.25, lng: -85.76 },
    { fetchImpl, now: NOW });
  assert.equal(r.status, "ok");
  assert.equal(r.suburbLanes["Jeffersonville|IN"], "empty");
  assert.equal(r.suburbLanes["New Albany|IN"], "empty");
  assert.ok(!r.notes.some((n) => n.startsWith("suburb_")), r.notes.join(","));
});

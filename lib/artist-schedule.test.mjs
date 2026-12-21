// Global artist schedule: Songkick search parsing, exact-match
// resolution (tribute/similar acts never pose as the artist), and
// calendar parsing (past drop, placeholder-time twin collapse,
// festival + non-US rows, honest null price).
// Run: node --test lib/artist-schedule.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseSongkickArtistSearch,
  resolveArtistCandidates,
  scheduleEventsFromCalendar,
  getArtistSchedule,
  _resetStateForTest,
} from "./zz-source-adapters.js";

const SEARCH_HTML = `
<ul>
<li class="artist">
  <a href="/artists/195357-cake" class="thumb search-link"><img src="//images.sk-static.com/x"></a>
  <div class="subject"><p class="summary">
    <a href="/artists/195357-cake" class="search-link"><strong>Cake</strong></a></p>
    2 upcoming events</div>
</li>
<li class="artist">
  <a href="/artists/999-cake-tribute" class="thumb search-link"></a>
  <div class="subject"><p class="summary">
    <a href="/artists/999-cake-tribute" class="search-link"><strong>Cake Tribute Band</strong></a></p>
    5 upcoming events</div>
</li>
<li class="artist">
  <a href="/artists/195357-cake" class="thumb search-link"></a>
  <div class="subject"><p class="summary">
    <a href="/artists/195357-cake" class="search-link"><strong>Cake</strong></a></p></div>
</li>
</ul>`;

test("parseSongkickArtistSearch extracts id/slug/name/count, dedupes", () => {
  const c = parseSongkickArtistSearch(SEARCH_HTML);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0], { id: "195357", slug: "cake", name: "Cake", upcomingCount: 2 });
  assert.equal(c[1].name, "Cake Tribute Band");
});

test("resolveArtistCandidates: single exact wins over tribute/similar", () => {
  const c = parseSongkickArtistSearch(SEARCH_HTML);
  const r = resolveArtistCandidates("cake", c);
  assert.equal(r.status, "ok");
  assert.equal(r.artist.id, "195357");
});

test("resolveArtistCandidates: multiple exact names are ambiguous", () => {
  const c = [
    { id: "1", slug: "home", name: "Home", upcomingCount: 3 },
    { id: "2", slug: "home-2", name: "HOME", upcomingCount: 1 },
    { id: "3", slug: "home-town", name: "Home Town", upcomingCount: 9 },
  ];
  const r = resolveArtistCandidates("Home", c);
  assert.equal(r.status, "ambiguous");
  assert.equal(r.candidates.length, 2);
});

test("resolveArtistCandidates: no exact returns candidates, never auto-picks", () => {
  const c = [{ id: "9", slug: "cake-tribute", name: "Cake Tribute Band", upcomingCount: 5 }];
  const r = resolveArtistCandidates("Cake", c);
  assert.equal(r.status, "no_exact_match");
  assert.equal(r.artist, null);
  assert.equal(r.candidates.length, 1);
});

test("resolveArtistCandidates: stripThe exactness (National ~ The National)", () => {
  const c = [{ id: "7", slug: "the-national", name: "The National", upcomingCount: 0 }];
  assert.equal(resolveArtistCandidates("National", c).status, "ok");
});

const ld = (obj) =>
  `<script type="application/ld+json">${JSON.stringify([obj])}</script>`;
const ev = (over) => ({
  "@type": "MusicEvent",
  name: "Billy Strings @ Arena",
  url: "https://www.songkick.com/concerts/1-billy-strings-at-arena",
  startDate: "2027-02-04T19:30:00",
  location: {
    "@type": "Place", name: "Arena",
    address: { addressLocality: "Asheville", addressRegion: "NC", addressCountry: "US" },
    geo: { latitude: 35.59, longitude: -82.55 },
  },
  performer: [{ "@type": "MusicGroup", name: "Billy Strings" }],
  offers: [{ "@type": "Offer", url: "http://www.songkick.com/concerts/1" }],
  ...over,
});
const ARTIST = { id: "6565553", slug: "billy-strings", name: "Billy Strings" };
const NOW = Date.parse("2026-12-15T12:00:00Z");

test("scheduleEventsFromCalendar: sorts, drops past, collapses 03:30 twin", () => {
  const html = [
    ld(ev({ startDate: "2027-02-05T19:30:00", url: "https://www.songkick.com/concerts/2-x" })),
    ld(ev({ startDate: "2027-02-04T03:30:00", url: "https://www.songkick.com/concerts/3-x" })),
    ld(ev({})),
    ld(ev({ startDate: "2026-12-01T19:30:00", url: "https://www.songkick.com/concerts/4-x" })),
  ].join("\n");
  const events = scheduleEventsFromCalendar(html, ARTIST, NOW);
  assert.equal(events.length, 2);
  assert.equal(events[0].date, "2027-02-04");
  assert.equal(events[0].time, "19:30");
  assert.equal(events[0].city, "Asheville");
  assert.equal(events[0].state, "NC");
  assert.equal(events[0].price, null);
  assert.match(events[0].url, /^https:\/\/www\.songkick\.com\//);
});

test("scheduleEventsFromCalendar: festival + non-US rows keep city/country", () => {
  const html = ld(ev({
    name: "Billy Strings @ Fair Grounds",
    url: "https://www.songkick.com/festivals/116516-jazz/id/9-fest-2027",
    startDate: "2027-04-22", endDate: "2027-04-25",
    location: {
      "@type": "Place", name: "Fair Grounds",
      address: { addressLocality: "Bogota", addressCountry: "Colombia" },
    },
  }));
  const [e] = scheduleEventsFromCalendar(html, ARTIST, NOW);
  assert.equal(e.city, "Bogota");
  assert.equal(e.state, null);
  assert.equal(e.country, "Colombia");
  assert.equal(e.endDate, "2027-04-25");
  assert.equal(e.isFestival, true); // /festivals/ URL is definitive
  assert.equal(e.name, "Jazz"); // festival name from URL slug
});

test("getArtistSchedule: upstream 403 is down, never empty", async () => {
  const fetchImpl = async () => new Response("blocked", { status: 403 });
  const r = await getArtistSchedule("Billy Strings", { fetchImpl, now: NOW });
  assert.equal(r.status, "down");
  assert.equal(r.events.length, 0);
});

test("getArtistSchedule: resolved artist, zero upcoming is empty", async () => {
  _resetStateForTest(); // clear breaker tripped by the 403 test above
  const fetchImpl = async (url) =>
    new Response(
      String(url).includes("/calendar") ? "<html>no events</html>" : SEARCH_HTML,
      { status: 200 },
    );
  const r = await getArtistSchedule("Cake", { fetchImpl, now: NOW });
  assert.equal(r.status, "empty");
  assert.equal(r.artist.name, "Cake");
});

// ------------------------------------------------ JamBase artist lane
import {
  parseJamBaseArtistPage, unionScheduleEvents, fetchJamBaseArtist,
} from "./zz-source-adapters.js";

const jbGroup = (name = "Mindchatter", events = []) => ld({
  "@type": "MusicGroup", name,
  url: `https://www.jambase.com/band/${name.toLowerCase().replace(/ /g, "-")}`,
  sameAs: ["https://open.spotify.com/artist/x"],
  event: events,
});
const jbEv = (over = {}) => ({
  "@type": "MusicEvent",
  name: "Mindchatter - Phoenix - Walter Where?House - Dec 31, 2026",
  url: "https://www.jambase.com/show/mindchatter-walter-wherehouse-20261231",
  startDate: "2026-12-31T21:00:00-07:00",
  location: { "@type": "Place", name: "Walter Where?House",
    address: { addressLocality: "Phoenix", addressRegion: "AZ", addressCountry: "US" },
    geo: { latitude: "33.456", longitude: "-112.105" } },
  performer: [{ "@type": "MusicGroup", name: "Mindchatter" }],
  offers: [{ "@type": "Offer", url: "https://www.vividseats.com/x" }],
  ...over,
});

test("parseJamBaseArtistPage: exact group + performer gate, festival attachment", () => {
  const fest = jbEv({
    "@type": "Festival", name: "EDSea",
    url: "https://www.jambase.com/festival/edsea-2027",
    startDate: "2027-01-26", endDate: "2027-01-31",
    location: { "@type": "Place", name: "Port of Miami",
      address: { addressLocality: "Miami", addressRegion: "FL", addressCountry: "US" },
      geo: { latitude: "25.785", longitude: "-80.190" } },
    performer: [{ name: "ACRAZE" }, { name: "Mindchatter" }],
  });
  const notPerformer = jbEv({
    name: "Other - Phoenix - Venue - Jan 5, 2027",
    url: "https://www.jambase.com/show/other-venue-20270105",
    startDate: "2027-01-05T20:00:00-07:00",
    performer: [{ name: "Someone Else" }],
  });
  const html = [jbGroup("Mindchatter", [jbEv()]), ld(jbEv()), ld(fest),
    ld(notPerformer)].join("\n");
  const r = parseJamBaseArtistPage(html, "mindchatter", NOW);
  assert.equal(r.status, "ok");
  assert.equal(r.events.length, 2); // nested+standalone dedupe, gate drops other
  assert.equal(r.events[0].source, "JamBase");
  assert.equal(r.events[0].price, null);
  assert.equal(r.events[1].name, "EDSea");
  assert.equal(r.events[1].isFestival, true);
  assert.equal(r.events[1].endDate, "2027-01-31");
});

test("parseJamBaseArtistPage: tribute/similar group never resolves", () => {
  const html = jbGroup("Mindchatter Tribute", [jbEv({
    performer: [{ name: "Mindchatter Tribute" }] })]);
  const r = parseJamBaseArtistPage(html, "mindchatter", NOW);
  assert.equal(r.status, "no_exact_match");
  assert.equal(r.events.length, 0);
});

test("parseJamBaseArtistPage: full list beyond 20 + HTML datecard fallback", () => {
  const many = Array.from({ length: 25 }, (_, i) => jbEv({
    name: `Mindchatter - City${i} - Venue ${i} - 2027`,
    url: `https://www.jambase.com/show/mindchatter-venue-${i}-2027${String(i + 1).padStart(2, "0")}01`,
    startDate: `2027-${String(i % 12 + 1).padStart(2, "0")}-15T20:00:00-07:00`,
    location: { "@type": "Place", name: `Venue ${i}`,
      address: { addressLocality: `City${i}`, addressRegion: "AZ", addressCountry: "US" },
      geo: { latitude: String(33 + i), longitude: "-112.0" } },
  }));
  const card = `<div class="col-date"><small class="month">Dec</small>` +
    `<p class="day"> 9</p><small class="year" style="x">2027</small></div>` +
    `<a href="https://www.jambase.com/show/mindchatter-extra-hall-20271209" class="post-title-wrap">` +
    `<h4 class="post-title">Extra Hall</h4><ul><li class="venue-address-simple text-muted">` +
    `<span><i class="fa fa-map-marker"></i></span> Tempe, AZ</li></ul></a>`;
  const html = [jbGroup("Mindchatter", many), card].join("\n");
  const r = parseJamBaseArtistPage(html, "mindchatter", NOW);
  assert.equal(r.events.length, 26);
  assert.ok(r.events.some((e) => e.venue === "Extra Hall" && e.city === "Tempe"));
});

test("unionScheduleEvents: dedupes venue/city label variants by coords", () => {
  const sk = [{ date: "2027-05-07", time: "19:00", venue: "Rogers Stadium",
    city: "North York", state: null, country: null, lat: 43.752, lng: -79.477,
    artists: ["Harry Styles"], lineupSources: ["Songkick"], lineupCount: 1,
    lineupStatus: "headliner-only", source: "Songkick", image: null, endDate: null }];
  const jb = [{ date: "2027-05-07", time: null, venue: "Rogers Stadium",
    city: "Toronto", state: null, country: "Canada", lat: 43.751, lng: -79.478,
    artists: ["Harry Styles", "Tinashe"], lineupSources: ["JamBase"],
    source: "JamBase", image: "https://www.jambase.com/x.jpg", endDate: null },
  { date: "2027-05-09", time: null, venue: "Elsewhere", city: "Toronto",
    state: null, country: "Canada", lat: 43.7, lng: -79.4,
    artists: ["Harry Styles"], source: "JamBase", image: null, endDate: null }];
  const out = unionScheduleEvents(sk, jb);
  assert.equal(out.length, 2);
  assert.equal(out[0].source, "Songkick");
  assert.deepEqual(out[0].artists, ["Harry Styles", "Tinashe"]);
  assert.equal(out[0].image, "https://www.jambase.com/x.jpg");
});

test("getArtistSchedule: one lane down degrades to the other", async () => {
  _resetStateForTest();
  const jbHtml = [jbGroup("Cake", [jbEv({
    name: "Cake - Phoenix - Venue - Jan 10, 2027",
    url: "https://www.jambase.com/show/cake-venue-20270110",
    startDate: "2027-01-10T20:00:00-07:00",
    performer: [{ name: "Cake" }],
  })])].join("\n");
  // Songkick search down: JamBase-by-name is uncorroborated (could
  // be a same-name act), so it must not answer alone (QA blocker 3).
  let r = await getArtistSchedule("Cake", { now: NOW, fetchImpl: async (url) =>
    String(url).includes("jambase.com")
      ? new Response(jbHtml, { status: 200 })
      : new Response("blocked", { status: 403 }) });
  assert.equal(r.status, "down");
  assert.equal(r.events.length, 0);
  _resetStateForTest();
  // Songkick resolved the act, calendar down, JamBase slug matches:
  // degraded union answer from JamBase alone.
  r = await getArtistSchedule("Cake", { now: NOW, fetchImpl: async (url) => {
    const u = String(url);
    if (u.includes("jambase.com")) return new Response(jbHtml, { status: 200 });
    if (u.includes("/calendar")) return new Response("blocked", { status: 403 });
    return new Response(SEARCH_HTML, { status: 200 });
  } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.sources, ["JamBase"]);
  assert.equal(r.degraded, true);
  assert.equal(r.events.length, 1);
  _resetStateForTest();
  // JamBase down, Songkick answers.
  r = await getArtistSchedule("Cake", { now: NOW, fetchImpl: async (url) => {
    const u = String(url);
    if (u.includes("jambase.com")) return new Response("blocked", { status: 403 });
    return new Response(u.includes("/calendar")
      ? ld(ev({ name: "Cake @ Arena",
          performer: [{ "@type": "MusicGroup", name: "Cake" }] }))
      : SEARCH_HTML, { status: 200 });
  } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.sources, ["Songkick"]);
  assert.equal(r.degraded, true);
  _resetStateForTest();
  // Kill switch: JamBase never fetched.
  let jbFetched = false;
  r = await getArtistSchedule("Cake", { now: NOW,
    env: { ENCORE_JAMBASE_ARTIST: "off" },
    fetchImpl: async (url) => {
      if (String(url).includes("jambase.com")) jbFetched = true;
      return new Response(String(url).includes("/calendar")
        ? "<html>no events</html>" : SEARCH_HTML, { status: 200 });
    } });
  assert.equal(jbFetched, false);
  assert.equal(r.status, "empty");
});

test("fetchJamBaseArtist: KV slug 30d + events 12h cache, then cache hit", async () => {
  _resetStateForTest();
  const kv = new Map(), ttls = new Map();
  let pageFetches = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).startsWith("https://redis.test")) {
      const [cmd, key, value, , ttl] = JSON.parse(opts.body);
      if (cmd === "GET")
        return { ok: true, json: async () => ({ result: kv.get(key) ?? null }) };
      kv.set(key, value); ttls.set(key, Number(ttl));
      return { ok: true, json: async () => ({ result: "OK" }) };
    }
    pageFetches++;
    return new Response(jbGroup("Cake", [jbEv({
      performer: [{ name: "Cake" }],
      url: "https://www.jambase.com/show/cake-venue-20270110",
      startDate: "2027-01-10T20:00:00-07:00",
    })]), { status: 200 });
  };
  const env = { UPSTASH_REDIS_REST_URL: "https://redis.test",
    UPSTASH_REDIS_REST_TOKEN: "t" };
  const first = await fetchJamBaseArtist("Cake", { fetchImpl, now: NOW, env });
  assert.equal(first.status, "ok");
  assert.equal(ttls.get("encore:jbslug:v1:cake"), 30 * 24 * 3600);
  assert.equal(ttls.get("encore:jbartist:v1:cake"), 12 * 3600);
  const second = await fetchJamBaseArtist("Cake", { fetchImpl, now: NOW, env });
  assert.equal(second.status, "ok");
  assert.equal(second.events.length, 1);
  assert.equal(pageFetches, 1); // second answer came from KV
});

test("QA3: picked artist + JamBase same-name slug mismatch never unions", async () => {
  _resetStateForTest();
  const jbHtml = jbGroup("Cake", [jbEv({
    performer: [{ name: "Cake" }],
    url: "https://www.jambase.com/show/cake-venue-20270110",
    startDate: "2027-01-10T20:00:00-07:00",
  })]);
  // User picked Songkick cake-tribute act (slug cake-tribute);
  // JamBase /band/cake is a different act — must not merge.
  const r = await getArtistSchedule("Cake", {
    artistId: "999", artistSlug: "cake-tribute", now: NOW,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("jambase.com")) return new Response(jbHtml, { status: 200 });
      return new Response(ld(ev({ name: "Cake Tribute @ Arena",
        url: "https://www.songkick.com/concerts/9-cake-tribute",
        performer: [{ "@type": "MusicGroup", name: "Cake Tribute" }] })),
        { status: 200 });
    } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.sources, ["Songkick"]);
  assert.ok(r.notes.includes("jambase_identity_mismatch"));
  assert.ok(r.events.every((e) => e.source === "Songkick"));
});

test("QA1: truncated lane is incompleteSources, not seeded source", async () => {
  _resetStateForTest();
  const big = jbGroup("Cake", [jbEv({
    performer: [{ name: "Cake" }],
    url: "https://www.jambase.com/show/cake-venue-20270110",
    startDate: "2027-01-10T20:00:00-07:00",
  })]) + "x".repeat(2_100_000);
  const r = await getArtistSchedule("Cake", { now: NOW,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("jambase.com")) return new Response(big, { status: 200 });
      return new Response(u.includes("/calendar")
        ? "<html>no events</html>" : SEARCH_HTML, { status: 200 });
    } });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.sources, ["Songkick"]);
  assert.deepEqual(r.incompleteSources, ["JamBase"]);
});

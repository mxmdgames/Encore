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

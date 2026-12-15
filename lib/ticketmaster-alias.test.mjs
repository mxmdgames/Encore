// Ticketmaster alias hygiene + resolver tests (zz-tm-alias-evidence-1645
// §6, packet template zz-tm-alias-template-2350.md). Four shipped
// entries (zz-reverse-g2-alias-amend-0205; evidence
// zz-reverse-g2g3-livecheck-0203/-0147 + D1 probe
// zz-reverse-d1-stpaul-probe-0209): the synthetic maps below exercise
// the resolver and hygiene validator only — they are NOT evidence and
// must never be copied into TICKETMASTER_ALIASES. Mock fetch, no network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  getSourceEvents, _resetStateForTest,
  TICKETMASTER_ALIASES, ticketmasterSegment,
  ticketmasterAliasHygieneErrors,
} from "./zz-source-adapters.js";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const res = (status, text) => ({ status, ok: status === 200, text: async () => text, body: null });
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const tmEvent = (city, state, url) => ({
  "@type": "MusicEvent", name: "Synthetic Act",
  startDate: "2026-12-20T20:00:00", endDate: "2026-12-20T23:00:00",
  url, performer: [{ name: "Synthetic Act" }],
  location: { name: "The Venue", address: { addressLocality: city, addressRegion: state } },
});
beforeEach(() => _resetStateForTest());

test("tm alias: shipped map is the 0203 evidence set, frozen, hygiene-clean", () => {
  // First shipped entries (zz-reverse-g2-alias-amend-0205 packet;
  // evidence zz-reverse-g2g3-livecheck-0203/-0147, D1 ACCEPT per
  // zz-reverse-d1-stpaul-probe-0209). Exact-map pin: any added entry
  // must update this pin with its evidence packet in that change.
  assert.deepEqual(TICKETMASTER_ALIASES, {
    "new york|NY": "new-york-city",
    "washington|DC": "washington-dc",
    "st louis|MO": "saint-louis",
    "st paul|MN": "minneapolis",
  });
  assert.ok(Object.isFrozen(TICKETMASTER_ALIASES));
  assert.deepEqual(ticketmasterAliasHygieneErrors(TICKETMASTER_ALIASES), []);
  // Each entry resolves for its city|STATE and only there.
  assert.equal(ticketmasterSegment({ city: "New York", state: "NY" }), "new-york-city");
  assert.equal(ticketmasterSegment({ city: "Washington", state: "DC" }), "washington-dc");
  assert.equal(ticketmasterSegment({ city: "St. Louis", state: "MO" }), "saint-louis");
  assert.equal(ticketmasterSegment({ city: "St Paul", state: "MN" }), "minneapolis");
  assert.equal(ticketmasterSegment({ city: "Washington", state: "PA" }), "washington");
  // Boise accept-unaliased (0205 D2/B1): no evidence-led segment, plain
  // slug stays, never a guessed variant.
  assert.equal(ticketmasterSegment({ city: "Boise", state: "ID" }), "boise");
});

test("tm alias hygiene: synthetic defects each named, clean map passes", () => {
  const bad = {
    "portland": "x-segment",            // no |STATE
    "Portland|ME": "x-segment",         // city not norm-stable
    "portland |ME": "x-segment",        // trailing space, not norm-stable
    "portland|me": "x-segment",         // state not uppercase abbr
    "portland|ZZ": "x-segment",         // unknown state
    "portland|ME": "Portland/ME",       // slash + uppercase segment
    "bangor|ME": "bangor?x=1",          // query in segment
    "augusta|ME": "augusta",            // no-op: equals city slug
    "st paul|MN": "",                   // empty segment
  };
  const errors = ticketmasterAliasHygieneErrors(bad);
  assert.equal(errors.length, Object.keys(bad).length, errors.join("\n"));
  for (const key of Object.keys(bad))
    assert.ok(errors.some((e) => e.startsWith(`${key}:`)), key);
  assert.deepEqual(
    ticketmasterAliasHygieneErrors({ "portland|ME": "synthetic-segment" }), []);
  assert.deepEqual(ticketmasterAliasHygieneErrors(null), []);
  assert.deepEqual(ticketmasterAliasHygieneErrors(undefined), []);
});

test("tm alias resolver: hit, other-state, state-less, variant all fail closed", () => {
  const synthetic = { "portland|ME": "synthetic-segment" }; // test-only
  assert.equal(ticketmasterSegment({ city: "Portland", state: "ME" }, synthetic),
    "synthetic-segment");
  assert.equal(ticketmasterSegment({ city: "Portland", state: "Maine" }, synthetic),
    "synthetic-segment"); // stateAbbr normalization
  // Same city, other state: alias not consulted (1645 §6.2).
  assert.equal(ticketmasterSegment({ city: "Portland", state: "OR" }, synthetic),
    "portland");
  // State-less / invalid state: never hits the map (§6.3).
  assert.equal(ticketmasterSegment({ city: "Portland", state: null }, synthetic),
    "portland");
  assert.equal(ticketmasterSegment({ city: "Portland" }, synthetic), "portland");
  assert.equal(ticketmasterSegment({ city: "Portland", state: "ZZ" }, synthetic),
    "portland");
  // Spelling variant not in map: no analogy hit (§6.4).
  assert.equal(ticketmasterSegment({ city: "Portlandia", state: "ME" }, synthetic),
    "portlandia");
  // Shipped map: St. spelling hits the st paul key via norm (D1 ACCEPT).
  assert.equal(ticketmasterSegment({ city: "St. Paul", state: "MN" }), "minneapolis");
});

test("tm alias: unaliased place fetches exact city slug pages 1-2, no variant probe", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return res(200, ld([tmEvent("Portland", "OR",
      "https://www.ticketmaster.com/event/synthetic-or")]));
  };
  const r = await getSourceEvents("ticketmaster",
    { city: "Portland", state: "ME" }, { fetchImpl, now: NOW });
  // Exactly the two lane fetches, city slug only — a guessed
  // state-suffixed/metro variant would appear here and fail the suite.
  assert.deepEqual(calls, [
    "https://www.ticketmaster.com/discover/portland?categoryId=KZFzniwnSyZfZ7v7nJ",
    "https://www.ticketmaster.com/discover/portland?categoryId=KZFzniwnSyZfZ7v7nJ&page=2",
  ]);
  // Wrong-state rows dropped by the guard; no OR show leaks to ME.
  assert.equal(r.count, 0);
  assert.deepEqual(r.events, []);
});

// Plain-node tests for the hosting shim (no deps): node --test src/encore-api-shim.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi, NOT_COVERED_REASONS, sourceStateCopy, sourceDisclosureLines } from "./encore-api-shim.js";
import { dedupeEvents } from "./encore-merge.js";
import { listSaved, toggleSaved, _resetSavedForTests } from "./encore-saved-local.js";

const ev = (over = {}) => ({
  id: "e1", name: "Show", artist: "The Band", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", date: "2026-12-20", time: "20:00",
  endDate: null, url: "https://www.songkick.com/concerts/123-the-band", source: "Songkick",
  artists: [], lineupStatus: "headliner-only", lineupSources: [],
  lat: null, lng: null, image: null, isFestival: false,
  festivalBasis: "none", festivalSignals: [], lineupCount: null,
  editionYear: null, vlogEligible: false, distanceMiles: null,
  price: null, priceSource: null, priceUrl: null, soldOut: false,
  priceFrom: true, ...over,
});
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
// Per-state grouping derives from sourceStates; the only name-list
// projections getEvents emits beside it are sourcesUsed/Failed/
// Degraded plus header-count's sourcesSearched/sourcesEmpty (1730).
// No sourcesNotCovered/Partial/Down/TimedOut lists, no
// sourceCoverage, no notImplemented — dead fields removed.
const inState = (r, state) =>
  r.sourceStates.filter((e) => e.state === state).map((e) => e.label);

test("dedupe merges same artist/date across sources, keeps price+image", () => {
  const out = dedupeEvents([
    ev(),
    ev({ id: "e2", source: "Ticketmaster", image: "https://img/x.jpg", price: 42, priceSource: "Ticketmaster", priceUrl: "https://tm/t" }),
    ev({ id: "e3", artist: "Other Act", date: "2026-12-21" }),
  ]);
  assert.equal(out.length, 2);
  const merged = out.find((e) => e.date === "2026-12-20");
  assert.equal(merged.image, "https://img/x.jpg");
  assert.equal(merged.price, 42);
});

test("getEvents fans out to 6 sources; 501s degrade with disclosure", async () => {
  const calls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("/source/songkick")) return jsonRes({ status: "ok", events: [ev()], count: 1, degraded: false, notes: [] });
      return jsonRes({ error: { code: "not_implemented", message: "adapter not wired yet" } }, 501);
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(calls.length, 6);
  assert.equal(r.events.length, 1);
  assert.deepEqual(r.sourcesUsed, ["Songkick"]);
  assert.equal(r.sourcesFailed.length, 5);
  assert.deepEqual(r.sourcesDegraded, []);
  assert.equal(r.degraded, true);
});

test("getArtistAudio merges sampler+info; both failing degrades empty", async () => {
  const ok = createApi({
    fetchImpl: async (url) =>
      url.includes("/sampler")
        ? jsonRes({ tracks: [{ id: "t1", source: "iTunes" }], sourcesUsed: ["iTunes"] })
        : jsonRes({ info: { name: "The Band", genre: "Rock", artwork: null, albums: [] } }),
  });
  const r = await ok.getArtistAudio({ artist: "The Band" });
  assert.equal(r.tracks.length, 1);
  assert.equal(r.info.genre, "Rock");
  const down = createApi({ fetchImpl: async () => jsonRes({ error: { code: "not_implemented" } }, 501) });
  assert.deepEqual(await down.getArtistAudio({ artist: "X" }), {
    info: null, tracks: [], sourcesUsed: [],
    providers: null, flagsFingerprint: null,
    sourcesChecked: [], sourcesUnavailable: ["iTunes"],
  });
});

test("geocode/lineup degrade to artifact empty shapes when routes absent", async () => {
  const api = createApi({ fetchImpl: async () => jsonRes({ error: { code: "not_found" } }, 404) });
  assert.deepEqual(await api.geocode({ query: "Austin, TX" }),
    { status: "unavailable", place: null, candidates: [] });
  const rev = await api.reverseGeocode({ lat: 33.448376, lng: -112.074036 });
  assert.equal(rev.place, null);
  assert.match(rev.message, /search a city/);
  // Route absent (404, no lineup body): unchecked, so down — never
  // presented as a genuinely headliner-only bill.
  assert.deepEqual(
    await api.getLineup({ url: "https://www.songkick.com/x", source: "Songkick" }),
    { artists: [], lineupStatus: "headliner-only", lineupSources: [],
      lineupCount: null, status: "down", degraded: true, reason: null, fetchedAt: null },
  );
  const v = await api.getVlogs({ festival: "Decadence", editionYear: 2026 });
  assert.deepEqual(v.videos, []);
  assert.match(v.searchUrl, /youtube\.com\/results/);
});

test("AT-CITYLINK-08 geocode status: pass-through, catch, missing-status honesty", async () => {
  const place = { city: "Austin", state: "TX", label: "Austin, TX", lat: 30.27, lng: -97.74 };
  for (const body of [
    { status: "ok", place, candidates: [place] },
    { status: "not_found", place: null, candidates: [] },
    { status: "unavailable", place: null, candidates: [] },
  ]) {
    const api = createApi({ fetchImpl: async () => jsonRes(body) });
    assert.deepEqual(await api.geocode({ query: "austin, TX" }), body);
  }
  // Transport failure -> unavailable, never a fabricated unknown city.
  const down = createApi({ fetchImpl: async () => { throw new Error("network down"); } });
  assert.deepEqual(await down.geocode({ query: "austin, TX" }),
    { status: "unavailable", place: null, candidates: [] });
  // Missing/invalid status (older deploy): empty proves nothing ->
  // unavailable; candidates in hand prove ok.
  for (const body of [
    { place: null, candidates: [] },
    { status: "bogus", place: null, candidates: [] },
    { status: "not_found-ish", place: null },
  ]) {
    const api = createApi({ fetchImpl: async () => jsonRes(body) });
    assert.deepEqual(await api.geocode({ query: "austin, TX" }),
      { status: "unavailable", place: null, candidates: [] });
  }
  const legacyOk = createApi({ fetchImpl: async () => jsonRes({ place, candidates: [place] }) });
  assert.deepEqual(await legacyOk.geocode({ query: "austin, TX" }),
    { status: "ok", place, candidates: [place] });
});

test("geo-privacy step 5: reverseGeocode POSTs the 2dp cell in the body, never the URL", async () => {
  let seen;
  const api = createApi({
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return jsonRes({ place: { city: "Phoenix" }, message: null });
    },
  });
  const r = await api.reverseGeocode({ lat: 33.448376, lng: -112.074036 });
  assert.equal(r.place.city, "Phoenix");
  assert.equal(r.status, "ok"); // place in hand proves ok (legacy body)
  assert.equal(seen.url, "/api/geocode/reverse"); // no query string at all
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["content-type"], "application/json");
  assert.equal(seen.init.headers.accept, "application/json"); // merged, not replaced
  assert.equal(seen.init.cache, "no-store");
  assert.deepEqual(JSON.parse(seen.init.body), { lat: 33.45, lng: -112.07 });
});

test("enrichPrices returns only found prices, dedupes lookups", async () => {
  let calls = 0;
  const api = createApi({
    fetchImpl: async () => {
      calls++;
      return jsonRes({ price: 55, url: "https://vivid/t" });
    },
  });
  const item = { id: "e1", artist: "The Band", date: "2026-12-20", city: "Phoenix", state: "AZ" };
  const r = await api.enrichPrices({ items: [item, { ...item, id: "e2" }] });
  assert.equal(calls, 1);
  assert.deepEqual(r.prices.map((p) => p.id), ["e1", "e2"]);
});

test("saved shows: localStorage-shaped toggle/list, in-memory fail-open", () => {
  _resetSavedForTests();
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  // Saved-store validation allowlists the ticket URL host per source
  // (example.com is refused as invalid), so use a real Songkick-shaped URL.
  const savedEv = () => ev({ url: "https://www.songkick.com/concerts/123-the-band" });
  try {
    assert.deepEqual(toggleSaved({ event: savedEv() }), { saved: true });
    assert.equal(listSaved().events.length, 1);
    assert.equal(JSON.parse(store.get("encore:saved")).version, 1);
    assert.deepEqual(toggleSaved({ event: savedEv() }), { saved: false });
    assert.equal(listSaved().events.length, 0);
    // Off-allowlist URL must refuse, never save (allowlist is the only
    // gate between stored payloads and the ticket-link sink).
    assert.deepEqual(
      toggleSaved({ event: ev({ url: "https://example.com/t" }) }),
      { saved: false, refused: "invalid" },
    );
    assert.equal(listSaved().events.length, 0);
    // Corrupt storage -> clean, no crash.
    store.set("encore:saved", "{nope");
    _resetSavedForTests();
    assert.equal(listSaved().events.length, 0);
    // Future version -> never clobbered.
    const future = JSON.stringify({ version: 2, items: [] });
    store.set("encore:saved", future);
    _resetSavedForTests();
    toggleSaved({ event: savedEv() });
    assert.equal(store.get("encore:saved"), future);
    assert.equal(listSaved().events.length, 1); // session-only still works
  } finally {
    delete globalThis.localStorage;
    _resetSavedForTests();
  }
});

test("saved shows via shim api: listSaved/toggleSaved wrappers, fixture URL allowlisted", async () => {
  // The test above imports saved-local directly; this pins the shim
  // surface itself (encore-api-shim.js listSaved/toggleSaved) so the
  // async wrappers cannot drift from the store. Fixture URL must be
  // Songkick-shaped: saved validation allowlists the ticket host per
  // source and refuses example.com as invalid (see test above).
  _resetSavedForTests();
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  try {
    const api = createApi({ fetchImpl: async () => { throw new Error("saved must not fetch"); } });
    const savedEv = ev({ url: "https://www.songkick.com/concerts/123-the-band" });
    assert.deepEqual(await api.toggleSaved({ event: savedEv }), { saved: true });
    assert.equal((await api.listSaved()).events.length, 1);
    assert.equal(JSON.parse(store.get("encore:saved")).version, 1);
    assert.deepEqual(
      await api.toggleSaved({ event: ev({ url: "https://example.com/t" }) }),
      { saved: false, refused: "invalid" },
    );
    assert.equal((await api.listSaved()).events.length, 1);
    assert.deepEqual(await api.toggleSaved({ event: savedEv }), { saved: false });
    assert.equal((await api.listSaved()).events.length, 0);
  } finally {
    delete globalThis.localStorage;
    _resetSavedForTests();
  }
});

const cleanEmpty = () => jsonRes({ status: "empty", events: [], degraded: false });

test("getEvents: 200 degraded with events -> named, merged, not failed", async () => {
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/songkick")
        ? jsonRes({ status: "ok", events: [ev()], degraded: true })
        : cleanEmpty(),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.events.length, 1);
  assert.deepEqual(r.sourcesDegraded, ["Songkick"]);
  assert.equal(r.degraded, true);
  assert.deepEqual(r.sourcesFailed, []);
  assert.deepEqual(r.sourcesUsed, ["Songkick"]); // overlap allowed
});

test("getEvents: 200 empty + degraded -> disclosed, not silent", async () => {
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/jambase")
        ? jsonRes({ status: "empty", events: [], degraded: true })
        : cleanEmpty(),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.events.length, 0);
  assert.deepEqual(r.sourcesDegraded, ["JamBase"]);
  assert.equal(r.degraded, true);
  assert.deepEqual(r.sourcesFailed, []);
  assert.deepEqual(r.sourcesUsed, []);
});

test("getEvents TM slug mismatch: pure=not-covered, impure/unknown=partial (1641 §3)", async () => {
  const tmApi = (tm) => createApi({
    fetchImpl: async (url) =>
      url.includes("/source/ticketmaster") ? jsonRes(tm) : cleanEmpty(),
  });
  const tmState = (r) => r.sourceStates.find((s) => s.source === "Ticketmaster");
  // Pure: informational wrong_state note, degraded false.
  let r = await tmApi({ status: "empty", events: [], degraded: false,
    reason: "slug_state_mismatch", notes: ["wrong_state_rows:OR:4"],
    query: { city: "Portland", state: "ME" } })
    .getEvents({ city: "Portland", state: null });
  assert.deepEqual(inState(r, "not-covered"), ["Ticketmaster"]);
  assert.deepEqual(r.sourcesDegraded, []); assert.deepEqual(inState(r, "partial"), []);
  assert.deepEqual(r.sourcesFailed, []); assert.equal(r.degraded, false);
  assert.equal(tmState(r).state, "not-covered");
  assert.equal(tmState(r).placeState, "ME"); // envelope query authority
  assert.equal(r.sourceStates.length, 6);
  // Impure: page note + degraded.
  r = await tmApi({ status: "empty", events: [], degraded: true,
    reason: "slug_state_mismatch",
    notes: ["http_5xx", "wrong_state_rows:OR:1"],
    query: { city: "Portland", state: "ME" } })
    .getEvents({ city: "Portland", state: "ME" });
  assert.deepEqual(inState(r, "not-covered"), []);
  assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
  assert.equal(r.degraded, true); assert.equal(tmState(r).state, "partial");
  assert.equal(tmState(r).reason, "slug_state_mismatch");
  // ok + scope reason = contract violation -> partial, events render.
  r = await tmApi({ status: "ok", events: [ev({ source: "Ticketmaster" })],
    degraded: false, reason: "slug_state_mismatch", notes: [] })
    .getEvents({ city: "Portland", state: "ME" });
  assert.equal(r.events.length, 1);
  assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
  assert.deepEqual(inState(r, "not-covered"), []);
  // unknown_state_dropped material in ok and empty shapes, even if a
  // regressed envelope forgot degraded:true.
  for (const tm of [
    { status: "ok", events: [ev({ source: "Ticketmaster" })], degraded: true,
      notes: ["unknown_state_dropped:1"] },
    { status: "empty", events: [], degraded: true,
      notes: ["unknown_state_dropped:1"] },
    { status: "empty", events: [], degraded: false,
      notes: ["unknown_state_dropped:1"] },
  ]) {
    r = await tmApi(tm).getEvents({ city: "Portland", state: "ME" });
    assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
    assert.deepEqual(inState(r, "not-covered"), []);
    assert.equal(r.degraded, true);
  }
  // wrong_state_rows on ok = material (1645 §3.1 fixture 6): usable
  // rows were dropped, so partial even if degraded was forgotten.
  r = await tmApi({ status: "ok", events: [ev({ source: "Ticketmaster" })],
    degraded: false, notes: ["wrong_state_rows:OR:1"] })
    .getEvents({ city: "Portland", state: "ME" });
  assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
  assert.equal(r.degraded, true);
  assert.equal(tmState(r).state, "partial");
});

test("getEvents: mixed 502 + 200-degraded -> both lists, disjoint", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/source/dice"))
        return jsonRes({ status: "down", events: [], degraded: true }, 502);
      if (url.includes("/source/stubhub"))
        return jsonRes({ status: "ok", events: [ev({ source: "StubHub" })], degraded: true });
      return cleanEmpty();
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  // Exact lists prove disjointness: the 502 body's degraded:true must
  // not double-count Dice into sourcesDegraded.
  assert.deepEqual(r.sourcesFailed, ["Dice"]);
  assert.deepEqual(r.sourcesDegraded, ["StubHub"]);
  assert.equal(r.degraded, true);
  assert.equal(r.events.length, 1);
});

test("getEvents: malformed 200s fail honest (1645 row 5), events still render", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/source/songkick"))
        return jsonRes({ status: "ok", events: [ev()], degraded: false });
      if (url.includes("/source/ticketmaster"))
        return jsonRes([ev({ id: "e2", source: "Ticketmaster", artist: "Other Act", date: "2026-12-21" })]);
      if (url.includes("/source/eventbrite")) return jsonRes({ events: [] });
      if (url.includes("/source/stubhub"))
        return jsonRes({ status: "empty", events: [], degraded: "true" });
      if (url.includes("/source/jambase"))
        return jsonRes({ status: "empty", events: [], degraded: 1 });
      return cleanEmpty();
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.events.length, 2); // bare-array events still render
  assert.equal(r.degraded, true);
  // Bare array with events = partial; no-status / truthy-non-true
  // degraded with no events = unknown. Neither reads as searched.
  assert.deepEqual(r.sourcesDegraded, ["Ticketmaster"]);
  assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
  assert.deepEqual(r.sourcesFailed, ["Eventbrite", "StubHub", "JamBase"]);
  assert.deepEqual(r.sourceStates.map((e) => e.state),
    ["ok", "partial", "unknown", "unknown", "unknown", "empty"]);
});

test("getEvents: degraded source filtered out by date still disclosed (Property B)", async () => {
  const api = createApi({
    fetchImpl: async (url) =>
      url.includes("/source/jambase")
        ? jsonRes({
            status: "ok",
            events: [ev({ id: "jb1", source: "JamBase", date: "2026-12-20", endDate: null })],
            degraded: true,
          })
        : cleanEmpty(),
  });
  const control = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(control.events.length, 1);
  assert.deepEqual(control.sourcesUsed, ["JamBase"]);
  assert.deepEqual(control.sourcesDegraded, ["JamBase"]);
  const r = await api.getEvents({ city: "Phoenix", state: "AZ", startDate: "2026-12-21" });
  assert.equal(r.events.length, 0);
  assert.deepEqual(r.sourcesUsed, []);
  assert.deepEqual(r.sourcesDegraded, ["JamBase"]);
  assert.deepEqual(r.sourcesFailed, []);
  assert.equal(r.degraded, true);
});

test("getEvents: all six down/timeout -> all failed, none degraded", async () => {
  let i = 0;
  const api = createApi({
    fetchImpl: async () =>
      jsonRes(
        { status: i++ % 2 ? "timeout" : "down", events: [], degraded: true, notes: ["x"], reason: "y" },
        502,
      ),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.deepEqual(r.sourcesFailed, ["Songkick", "Ticketmaster", "Eventbrite", "StubHub", "JamBase", "Dice"]);
  assert.deepEqual(r.sourcesDegraded, []);
  assert.deepEqual(r.sourcesUsed, []);
  assert.equal(r.events.length, 0);
  assert.equal(r.degraded, true);
});

test("getEvents: interleaved partition keeps EVENT_SOURCES order in both lists", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/source/songkick"))
        return jsonRes({ status: "down", events: [], degraded: true }, 502);
      if (url.includes("/source/ticketmaster"))
        return jsonRes({ status: "ok", events: [ev({ id: "tm1", source: "Ticketmaster" })], degraded: true });
      if (url.includes("/source/eventbrite"))
        return jsonRes({ status: "timeout", events: [], degraded: true }, 502);
      if (url.includes("/source/jambase"))
        return jsonRes({ status: "empty", events: [], degraded: true });
      if (url.includes("/source/dice"))
        return jsonRes({ status: "ok", events: [ev({ id: "d1", source: "Dice", artist: "Other Act", date: "2026-12-21" })], degraded: false });
      return cleanEmpty(); // StubHub clean empty
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.deepEqual(r.sourcesFailed, ["Songkick", "Eventbrite"]);
  assert.deepEqual(r.sourcesDegraded, ["Ticketmaster", "JamBase"]);
  assert.ok(r.sourcesFailed.length + r.sourcesDegraded.length <= 6);
  assert.deepEqual(r.sourcesFailed.filter((n) => r.sourcesDegraded.includes(n)), []);
  assert.equal(r.degraded, true);
});

test("getEvents: malformed rejections are failed-only, never degraded", async () => {
  const cases = [
    // 502 carrying events + degraded:true: events not merged, Dice failed-only
    { dice: async () => jsonRes({ status: "down", events: [ev({ source: "Dice" })], degraded: true }, 502) },
    // 501 (no source route returns one) is failed/unknown like any non-2xx.
    { dice: async () => jsonRes({ degraded: true, error: { code: "not_implemented" } }, 501) },
    { dice: async () => { throw new Error("network down"); } },
    { dice: async () => ({ ok: true, status: 200, json: async () => null }) },
  ];
  for (const { dice } of cases) {
    const api = createApi({
      fetchImpl: async (url) => (url.includes("/source/dice") ? dice() : cleanEmpty()),
    });
    const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
    assert.deepEqual(r.sourcesFailed, ["Dice"]);
    assert.deepEqual(r.sourcesDegraded, []);
    assert.equal(r.events.length, 0);
    assert.equal(r.degraded, true);
  }
});

// --- getLineupAudio 15s deadline + timeout status (zz-lineup-deadline-1850) ---
const artistOf = (url) => new URLSearchParams(url.split("?")[1] ?? "").get("artist");
const samplerOk = (artist) => jsonRes({ tracks: [{ id: `t-${artist}`, source: "iTunes" }], sourcesUsed: ["iTunes"] });
const infoOk = (artist) => jsonRes({ info: { name: artist, genre: "Rock", artwork: "https://img/a.jpg", albums: [] } });
const hang = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("lineup deadline: all hang -> ~deadline, 18 timeout in order", async (t) => {
  // Deterministic under load (zz-deadline-siblings-apply, same pattern as
  // zz-lineup-flake-fix + siblings): wall-clock, "< 1000" on a 50ms
  // deadline left ~950ms for the deadline timer and its continuation to
  // be scheduled, and would pass a 19x regression. Virtual clock: the
  // hung health bootstrap is provably in flight (the only fetch start;
  // workers wait on the fingerprint race), THEN advance to the deadline.
  // No assertion weakened: return is asserted at exactly the 50ms
  // deadline (was < 1000 wall), plus no return before it and no leg
  // fetch starting after it.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const artists = Array.from({ length: 18 }, (_, i) => `Act ${i}`);
    let starts = 0;
    const api = createApi({
      fetchImpl: () => { starts++; return hang(); },
      lineupDeadlineMs: 50,
    });
    const t0 = Date.now();
    const pending = api.getLineupAudio({ artists });
    let returned = false;
    pending.then(() => { returned = true; });
    // Flush until the fetch-start count is stable: health hangs, workers
    // wait on it. Bounded so a regression fails an assertion below
    // instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (starts === last) stable++;
      else { stable = 0; last = starts; }
    }
    assert.equal(starts, 1,
      "hung health bootstrap must be in flight before deadline (memoized, 1 fetch)");
    assert.equal(returned, false, "must not return before the deadline");
    t.mock.timers.tick(50);
    const { results } = await pending;
    assert.equal(Date.now() - t0, 50, "must return at the deadline, not ~5 waves");
    assert.equal(starts, 1, "no leg fetch may start after the deadline");
    assert.equal(results.length, 18);
    assert.deepEqual(results.map((r) => r.artist), artists);
    assert.ok(results.every((r) => r.status === "timeout" && r.tracks.length === 0 && r.genre === null && r.artwork === null));
  } finally {
    t.mock.timers.reset();
  }
});

test("lineup deadline: partial ok + timeout, no fetch starts after deadline", async (t) => {
  // Deterministic under load (zz-lineup-flake-fix): the wall-clock version
  // flaked pass/fail/pass — the first wave (health bootstrap + 8 legs, all
  // immediately-resolved promises) still needs this process scheduled
  // within 60ms, and under CPU contention the deadline timer fired first,
  // discarding settled-ok artists as "timeout". A virtual clock makes the
  // ordering true by construction: flush microtasks so wave 1 settles and
  // wave 2 dequeues (and hangs), THEN advance to the deadline. No
  // assertion is weakened: starts are virtual ms, so a fetch starting
  // at/after the deadline would still record >= 60, and the post-return
  // check advances 1000ms (was a 100ms sleep) plus a microtask flush.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const artists = Array.from({ length: 18 }, (_, i) => `Act ${i}`);
    const starts = [];
    const t0 = Date.now();
    const api = createApi({
      lineupDeadlineMs: 60,
      fetchImpl: (url) => {
        starts.push(Date.now() - t0);
        const a = artistOf(url);
        if (artists.indexOf(a) < 4) return Promise.resolve(url.includes("/sampler") ? samplerOk(a) : infoOk(a));
        return hang();
      },
    });
    const pending = api.getLineupAudio({ artists });
    // Flush until the fetch-start count is stable: health + wave-1 legs
    // settle, workers dequeue wave 2, whose legs hang. Bounded so a
    // regression fails an assertion below instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (starts.length === last) stable++;
      else { stable = 0; last = starts.length; }
    }
    assert.ok(starts.length >= 16,
      `wave 2 must be in flight before deadline (4 ok + 4 hanging artists x 2 legs, +health): ${starts.length} starts`);
    assert.ok(starts.every((s) => s < 60), `fetch started after deadline: ${starts}`);
    t.mock.timers.tick(60);
    const { results } = await pending;
    assert.deepEqual(results.slice(0, 4).map((r) => r.status), ["ok", "ok", "ok", "ok"]);
    assert.ok(results.slice(0, 4).every((r) => r.tracks.length === 1 && r.genre === "Rock"));
    assert.ok(results.slice(4).every((r) => r.status === "timeout"));
    const callsAtReturn = starts.length;
    assert.ok(starts.every((s) => s < 60), `fetch started after deadline: ${starts}`);
    t.mock.timers.tick(1000);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    assert.equal(starts.length, callsAtReturn, "no dequeue after deadline");
  } finally {
    t.mock.timers.reset();
  }
});

test("lineup deadline: in-flight signals aborted", async (t) => {
  // Deterministic under load (zz-lineup-flake-siblings, same pattern as
  // zz-lineup-flake-fix): wall-clock, signals.length === 8 required the
  // health bootstrap to settle and wave 1 to start within 50ms of real
  // scheduling. Virtual clock: flush microtasks until wave 1 is provably
  // in flight (8 signals, none aborted), THEN advance to the deadline.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const signals = [];
    const api = createApi({
      lineupDeadlineMs: 50,
      // Health bootstrap answers (Stage A fp leg); audio legs hang.
      fetchImpl: (url, init) => url.includes("/health")
        ? Promise.resolve(jsonRes({ flagsFingerprint: "i0d0s0b0" }))
        : (signals.push(init.signal), hang()),
    });
    const pending = api.getLineupAudio({ artists: ["A", "B", "C", "D", "E"] });
    // Flush until the signal count is stable: health settles, wave-1 legs
    // start and hang. Bounded so a regression fails an assertion below
    // instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (signals.length === last) stable++;
      else { stable = 0; last = signals.length; }
    }
    assert.equal(signals.length, 8,
      "wave 1 must be in flight before deadline (health settled, 4 artists x 2 legs)");
    assert.ok(signals.every((s) => s.aborted === false),
      "no signal aborted before deadline");
    t.mock.timers.tick(50);
    const { results } = await pending;
    assert.ok(results.every((r) => r.status === "timeout"));
    assert.equal(signals.length, 8); // first wave only: 4 artists x 2 legs
    assert.ok(signals.every((s) => s.aborted === true));
  } finally {
    t.mock.timers.reset();
  }
});

test("lineup deadline: signal-ignoring fetch cannot delay or mutate result", async (t) => {
  // Deterministic under load (zz-lineup-deadline-flake-0116, same pattern
  // as zz-lineup-flake-fix + siblings): wall-clock, "< 150" on a 50ms
  // deadline left only 100ms for the deadline timer and its continuation
  // to be scheduled, and under full-suite CPU contention that expired
  // before the (correct) deadline race resolved — failed the frozen
  // 916/921 full run, passed targeted/isolated. Virtual clock: legs
  // provably in flight (sleeping 200 virtual ms, ignoring the abort
  // signal), THEN advance to the deadline. No assertion weakened: return
  // is asserted at exactly the 50ms deadline (was < 150 wall), and late
  // completion is advanced 250 virtual ms past it (was sleep(250) wall),
  // beyond the legs' 200ms sleep. Health answers immediately, as in the
  // sibling tests: previously health also slept 200ms, so the
  // fingerprint abort short-circuited before any sampler/info leg
  // started and the signal-ignoring legs this test names never ran.
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    let legStarts = 0;
    const api = createApi({
      lineupDeadlineMs: 50,
      fetchImpl: async (url) => {
        if (url.includes("/health"))
          return jsonRes({ flagsFingerprint: "i0d0s0b0" });
        legStarts++;
        await sleep(200); // ignores init.signal entirely
        const a = artistOf(url);
        return url.includes("/sampler") ? samplerOk(a) : infoOk(a);
      },
    });
    const t0 = Date.now();
    const pending = api.getLineupAudio({ artists: ["A", "B"] });
    let returned = false;
    pending.then(() => { returned = true; });
    // Flush until the leg-start count is stable: health settles, both
    // artists' legs start and sleep. Bounded so a regression fails an
    // assertion below instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (legStarts === last) stable++;
      else { stable = 0; last = legStarts; }
    }
    assert.equal(legStarts, 4,
      "both artists' legs must be in flight before deadline (2 artists x 2 legs)");
    assert.equal(returned, false, "must not return before the deadline");
    t.mock.timers.tick(50);
    const { results } = await pending;
    assert.equal(Date.now() - t0, 50, "must return at the deadline, not when legs settle");
    assert.ok(results.every((r) => r.status === "timeout" && r.tracks.length === 0));
    t.mock.timers.tick(250);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    assert.ok(results.every((r) => r.status === "timeout" && r.tracks.length === 0), "late completion mutated result");
    assert.deepEqual(unhandled, []);
  } finally {
    t.mock.timers.reset();
    process.off("unhandledRejection", onUnhandled);
  }
});

test("lineup deadline: fast failures and genuine empty stay empty, not timeout", async (t) => {
  // Deterministic under load (zz-deadline-siblings-apply): wall-clock,
  // statuses flipped empty -> timeout if the immediately-settling legs
  // were not scheduled within the 5000ms real deadline. Virtual clock:
  // legs settle on microtasks alone, so return at exactly 0 virtual ms
  // proves they beat the deadline by construction. The bounded flush +
  // returned flag is essential: a bare await under fake timers would
  // hang the suite if a regression stalled settlement, since the
  // 5000ms deadline timer never fires.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const api = createApi({
      lineupDeadlineMs: 5000,
      fetchImpl: async (url) => {
        const a = artistOf(url);
        if (a === "Fail502") return url.includes("/sampler") ? jsonRes({ error: { code: "down" } }, 502) : infoOk(a);
        if (a === "Reject") throw new Error("network down");
        return url.includes("/sampler") ? jsonRes({ tracks: [], sourcesUsed: [] }) : infoOk(a);
      },
    });
    const t0 = Date.now();
    const pending = api.getLineupAudio({ artists: ["Fail502", "Reject", "GenuineEmpty"] });
    let returned = false;
    pending.then(() => { returned = true; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true,
      "fast failures must settle on microtasks, without the deadline firing");
    const { results } = await pending;
    assert.equal(Date.now() - t0, 0, "must resolve before any virtual time passes");
    assert.deepEqual(results.map((r) => r.status), ["empty", "empty", "empty"]);
    assert.equal(results[0].genre, "Rock"); // info leg settled -> preserved
    assert.equal(results[0].artwork, "https://img/a.jpg");
    assert.equal(results[2].genre, "Rock");
  } finally {
    t.mock.timers.reset();
  }
});

test("lineup deadline: fast success unchanged, resolves well before deadline", async (t) => {
  // Deterministic under load (zz-deadline-siblings-apply): wall-clock,
  // "< 1000" left ~950ms for the immediately-resolving legs to be
  // scheduled, and a >5s stall flipped ok -> timeout. Virtual clock:
  // legs settle on microtasks alone, so return at exactly 0 virtual ms
  // proves "well before deadline" exactly (was < 1000 wall). The
  // bounded flush + returned flag is essential: a bare await under
  // fake timers would hang the suite if a regression stalled
  // settlement, since the 5000ms deadline timer never fires.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const api = createApi({
      lineupDeadlineMs: 5000,
      fetchImpl: async (url) => { const a = artistOf(url); return url.includes("/sampler") ? samplerOk(a) : infoOk(a); },
    });
    const t0 = Date.now();
    const pending = api.getLineupAudio({ artists: ["A", "B", "C"] });
    let returned = false;
    pending.then(() => { returned = true; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true,
      "fast success must settle on microtasks, without the deadline firing");
    const { results } = await pending;
    assert.equal(Date.now() - t0, 0, "must resolve before any virtual time passes");
    assert.deepEqual(results.map((r) => r.status), ["ok", "ok", "ok"]);
    assert.deepEqual(await api.getLineupAudio({ artists: ["", "  "] }), { results: [] });
    assert.deepEqual(await api.getLineupAudio({ artists: undefined }), { results: [] });
  } finally {
    t.mock.timers.reset();
  }
});

test("lineup deadline: dedupe (The X vs X), cap 18, order with timeouts", async (t) => {
  // Deterministic under load (zz-lineup-flake-siblings, same pattern as
  // zz-lineup-flake-fix): wall-clock, results[0] "ok" required the health
  // bootstrap + The Alpha's legs to settle within 50ms of real scheduling.
  // Virtual clock: flush microtasks until The Alpha has settled and its
  // worker dequeued a hanging artist, THEN advance to the deadline.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const rest = Array.from({ length: 20 }, (_, i) => `Act ${i}`);
    let starts = 0;
    const api = createApi({
      lineupDeadlineMs: 50,
      fetchImpl: (url) => {
        starts++;
        if (url.includes("/health"))
          return Promise.resolve(jsonRes({ flagsFingerprint: "i0d0s0b0" }));
        const a = artistOf(url);
        if (a === "The Alpha") return Promise.resolve(url.includes("/sampler") ? samplerOk(a) : infoOk(a));
        return hang();
      },
    });
    const pending = api.getLineupAudio({ artists: ["The Alpha", "Alpha", ...rest] });
    // Flush until the fetch-start count is stable: health + The Alpha's
    // legs settle, its worker dequeues the next (hanging) artist. Bounded
    // so a regression fails an assertion below instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (starts === last) stable++;
      else { stable = 0; last = starts; }
    }
    // >= 10 = The Alpha's 2 legs + 4 hanging artists x 2 legs (11 with
    // health); 9 would mean The Alpha had not settled/dequeued yet.
    assert.ok(starts >= 10,
      `The Alpha settled and hanging wave in flight before deadline: ${starts} starts`);
    t.mock.timers.tick(50);
    const { results } = await pending;
    assert.equal(results.length, 18);
    assert.deepEqual(results.map((r) => r.artist), ["The Alpha", ...rest.slice(0, 17)]);
    assert.equal(results[0].status, "ok");
    assert.ok(results.slice(1).every((r) => r.status === "timeout"));
  } finally {
    t.mock.timers.reset();
  }
});

test("standalone getArtistAudio unaffected by lineup deadline", async (t) => {
  // Deterministic + fast (zz-deadline-siblings-apply): was the block's
  // only real sleep (~240ms wall, outcome-immune but the slowest
  // deadline test), and its actual claim — elapsed beyond the 50ms
  // lineup deadline — was unasserted. Virtual clock: health sleep
  // (120ms) then parallel leg sleeps (120ms), fetch starts counted
  // between ticks so the sequencing is proven, not assumed; return at
  // exactly 240 virtual ms, explicitly > the 50ms lineup deadline.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    let starts = 0;
    const api = createApi({
      lineupDeadlineMs: 50,
      fetchImpl: async (url) => { starts++; await sleep(120); const a = artistOf(url); return url.includes("/sampler") ? samplerOk(a) : infoOk(a); },
    });
    const t0 = Date.now();
    const pending = api.getArtistAudio({ artist: "Slow But Fine" });
    let returned = false;
    pending.then(() => { returned = true; });
    // Flush until the fetch-start count is stable: health sleep in
    // flight, legs not yet started. Bounded so a regression fails an
    // assertion below instead of hanging the suite.
    let last = -1, stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (starts === last) stable++;
      else { stable = 0; last = starts; }
    }
    assert.equal(starts, 1, "health bootstrap must be in flight first (1 fetch)");
    assert.equal(returned, false, "must not return during the health sleep");
    t.mock.timers.tick(120);
    // Flush until both leg starts are counted (health settled, legs
    // sleeping in parallel).
    last = -1; stable = 0;
    for (let i = 0; i < 1000 && stable < 20; i++) {
      await Promise.resolve();
      if (starts === last) stable++;
      else { stable = 0; last = starts; }
    }
    assert.equal(starts, 3, "both legs must start after health (1 health + 2 legs)");
    assert.equal(returned, false, "must not return during the leg sleeps");
    t.mock.timers.tick(120);
    const r = await pending;
    assert.equal(Date.now() - t0, 240,
      "must take health + leg sleeps, well past the 50ms lineup deadline");
    assert.equal(r.tracks.length, 1);
    assert.equal(r.info.genre, "Rock");
  } finally {
    t.mock.timers.reset();
  }
});

test("getEvents radius contract: measured aggregate, partial, legacy", async () => {
  const scenario = (bodyFor) => createApi({
    fetchImpl: async (url) => bodyFor(url),
  }).getEvents({ city: "Phoenix", state: "AZ" });
  const applied = { radiusApplied: true, radiusMiles: 50,
    festivalRadiusMiles: 100, centerBasis: "centroid" };
  const metro = { radiusApplied: false, radiusMiles: null,
    festivalRadiusMiles: null, centerBasis: "none" };
  const empty = (radius) => jsonRes({ status: "empty", events: [],
    degraded: false, notes: [], ...radius });
  const ok = (radius, event) => jsonRes({ status: "ok", events: [event],
    count: 1, degraded: false, notes: [], ...radius });
  // Product path today: shim forwards no coords, every envelope
  // metro — aggregate is metro with null mileages, never 50/100.
  let r = await scenario(() => empty(metro));
  assert.deepEqual(
    [r.radiusApplied, r.radiusPartial, r.radiusMiles,
     r.festivalRadiusMiles, r.centerBasis, r.radiusScope, r.widened],
    [false, false, null, null, "none", "metro", false]);
  // All envelopes measured applied: tiers pass through verbatim.
  r = await scenario(() => empty(applied));
  assert.deepEqual(
    [r.radiusApplied, r.radiusPartial, r.radiusMiles,
     r.festivalRadiusMiles, r.centerBasis, r.radiusScope],
    [true, false, 50, 100, "centroid", "radius"]);
  // Capped-metro festival tier passes through (no ?? 100 anywhere).
  r = await scenario(() => empty({ ...applied, festivalRadiusMiles: 50 }));
  assert.equal(r.festivalRadiusMiles, 50);
  // Mixed fulfilled envelopes: partial, blanket mileage withdrawn.
  r = await scenario((url) =>
    empty(url.includes("/source/dice") ? metro : applied));
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles],
    [false, true, null]);
  // Legacy envelopes (bare radiusApplied, no tiers/basis; bare
  // array): unproven — metro, never applied, never partial alone.
  r = await scenario(() => jsonRes({ status: "empty", events: [],
    degraded: false, radiusApplied: true }));
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles,
    r.radiusScope], [false, false, null, "metro"]);
  r = await scenario(() => jsonRes([]));
  assert.deepEqual([r.radiusApplied, r.radiusPartial], [false, false]);
  // Legacy mixed with measured applied: partial.
  r = await scenario((url) => url.includes("/source/dice")
    ? jsonRes({ status: "empty", events: [], degraded: false,
        radiusApplied: true })
    : empty(applied));
  assert.deepEqual([r.radiusApplied, r.radiusPartial], [false, true]);
  // Mileage disagreement among applied: smaller tiers + partial.
  r = await scenario((url) => empty(url.includes("/source/dice")
    ? { ...applied, radiusMiles: 25, festivalRadiusMiles: 50 }
    : applied));
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles,
    r.festivalRadiusMiles], [true, true, 25, 50]);
  // Contributing lanes only: an empty metro lane does not veto a
  // measured applied list; a contributing metro lane makes partial.
  r = await scenario((url) => url.includes("/source/songkick")
    ? ok(applied, ev()) : empty(metro));
  assert.equal(r.events.length, 1);
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles],
    [true, false, 50]);
  r = await scenario((url) => url.includes("/source/songkick")
    ? ok(applied, ev())
    : url.includes("/source/dice")
      ? ok(metro, ev({ id: "e2", artist: "Other Act", name: "Other",
          date: "2026-12-21", source: "Dice" }))
      : empty(metro));
  assert.equal(r.events.length, 2);
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles],
    [false, true, null]);
  // No source answered at all: metro, no claim.
  r = await scenario(() => jsonRes({ error: { code: "down" } }, 502));
  assert.deepEqual([r.radiusApplied, r.radiusPartial, r.radiusMiles,
    r.centerBasis, r.radiusScope], [false, false, null, "none", "metro"]);
});
test("getLineup: /api/lineup contract — additive fields pass through, 502 body read, festival param only when festival", async () => {
  const calls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonRes({
        artists: ["Act A", "Act B"], lineupStatus: "listed", lineupSources: ["Songkick"],
        lineupCount: 2, status: "ok", degraded: false, reason: null, fetchedAt: "2026-12-14T18:00:00.000Z",
      });
    },
  });
  assert.deepEqual(
    await api.getLineup({ url: "https://www.songkick.com/x", source: "Songkick", name: "Test Fest", isFestival: true }),
    { artists: ["Act A", "Act B"], lineupStatus: "listed", lineupSources: ["Songkick"],
      lineupCount: 2, status: "ok", degraded: false, reason: null,
      fetchedAt: "2026-12-14T18:00:00.000Z" });
  assert.match(calls[0], /\/lineup\?/);
  assert.match(calls[0], /festival=1/);
  assert.ok(!calls[0].includes("venue="), "empty venue omitted");
  await api.getLineup({ url: "https://www.songkick.com/x", source: "Songkick" });
  assert.ok(!calls[1].includes("festival="), "festival omitted when not a festival");
  assert.ok(!calls[1].includes("name="), "empty name omitted");
  const down = createApi({
    fetchImpl: async () => jsonRes({
      artists: [], lineupStatus: "headliner-only", lineupSources: [], lineupCount: null,
      status: "down", degraded: true, reason: "http_403", fetchedAt: "2026-12-14T18:00:00.000Z",
    }, 502),
  });
  // 502 body is read: down stays down (distinct from empty), with the
  // coarse reason/fetchedAt surfaced for logic, not raw UI copy.
  assert.deepEqual(
    await down.getLineup({ url: "https://www.songkick.com/x", source: "Songkick" }),
    { artists: [], lineupStatus: "headliner-only", lineupSources: [],
      lineupCount: null, status: "down", degraded: true, reason: "http_403",
      fetchedAt: "2026-12-14T18:00:00.000Z" });
});

test("getLineup §8.5: empty/unsupported/timeout passthrough; junk sanitized; failure never empty", async () => {
  const mk = (body, status = 200) =>
    createApi({ fetchImpl: async () => jsonRes(body, status) });
  const args = { url: "https://dice.fm/x", source: "Dice" };
  // Genuine empty (Dice single-name parity) is the only headliner-only proof.
  assert.deepEqual(
    await mk({ artists: ["Solo Act"], lineupStatus: "headliner-only", lineupSources: ["Dice"],
      lineupCount: null, status: "empty", degraded: false, reason: null,
      fetchedAt: "2026-12-14T18:00:00.000Z" }).getLineup(args),
    { artists: ["Solo Act"], lineupStatus: "headliner-only", lineupSources: ["Dice"],
      lineupCount: null, status: "empty", degraded: false, reason: null,
      fetchedAt: "2026-12-14T18:00:00.000Z" });
  // Partial with null count (Dice free-text overflow) passes through as-is.
  const partial = await mk({ artists: ["Act A", "Act B"], lineupStatus: "partial",
    lineupSources: ["Dice"], lineupCount: null, status: "ok", degraded: false,
    reason: null, fetchedAt: "2026-12-14T18:00:00.000Z" }).getLineup(args);
  assert.equal(partial.lineupStatus, "partial");
  assert.equal(partial.lineupCount, null);
  // Unsupported: no fetch server-side, fetchedAt null, not degraded.
  const un = await mk({ artists: [], lineupStatus: "headliner-only", lineupSources: [],
    lineupCount: null, status: "unsupported", degraded: false,
    reason: "unsupported_source", fetchedAt: null }).getLineup(args);
  assert.equal(un.status, "unsupported");
  assert.equal(un.degraded, false);
  assert.equal(un.fetchedAt, null);
  // Timeout 502 body.
  const to = await mk({ artists: [], lineupStatus: "headliner-only", lineupSources: [],
    lineupCount: null, status: "timeout", degraded: true,
    reason: "upstream_timeout", fetchedAt: "2026-12-14T18:00:00.000Z" }, 502).getLineup(args);
  assert.equal(to.status, "timeout");
  assert.equal(to.degraded, true);
  // Network failure / error body claiming ok: unchecked -> down, no
  // invented reason or fetchedAt.
  for (const api of [
    createApi({ fetchImpl: async () => { throw new Error("offline"); } }),
    mk({ artists: ["Act A", "Act B"], status: "ok" }, 502),
    mk({ error: { code: "bad_request" } }, 400),
  ]) {
    const r = await api.getLineup(args);
    assert.equal(r.status, "down");
    assert.equal(r.degraded, true);
    assert.deepEqual(r.artists, []);
    assert.equal(r.reason, null);
    assert.equal(r.fetchedAt, null);
  }
  // Junk additive fields are sanitized to closed sets / null; a 200
  // with <2 artists and no valid status cannot claim empty.
  const junk = await mk({ artists: ["Act A", 42, ""], lineupStatus: "bogus",
    lineupSources: ["Dice", null], lineupCount: -3, status: "bogus",
    degraded: false, reason: "raw upstream text", fetchedAt: "not-a-date" }).getLineup(args);
  assert.deepEqual(junk, { artists: ["Act A"], lineupStatus: "headliner-only",
    lineupSources: ["Dice"], lineupCount: null, status: "down",
    degraded: true, reason: null, fetchedAt: null });
});

// --- Stage A capability + fingerprint (zz-stagea-hosting-2110 §5.3/5.5) ---
const ALL_OFF = { itunes: false, deezer: false, soundcloud: false, bandcamp: false };

test("Stage A shim: fp appended after one memoized health bootstrap", async () => {
  const urls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("/health"))
        return jsonRes({ ok: true, providers: ALL_OFF, flagsFingerprint: "i0d0s0b0" });
      if (url.includes("/sampler"))
        return jsonRes({ tracks: [], sourcesUsed: [], providers: ALL_OFF,
          flagsFingerprint: "i0d0s0b0", sourcesChecked: [], sourcesUnavailable: [] });
      if (url.includes("/artist-info"))
        return jsonRes({ info: null, providers: ALL_OFF, flagsFingerprint: "i0d0s0b0" });
      if (url.includes("/photos")) return jsonRes({ image: null, flagsFingerprint: "i0d0s0b0" });
      return jsonRes({});
    },
  });
  const r = await api.getArtistAudio({ artist: "The Band" });
  assert.deepEqual(r.providers, ALL_OFF);
  assert.equal(r.flagsFingerprint, "i0d0s0b0");
  assert.deepEqual(r.sourcesChecked, []);
  assert.deepEqual(r.sourcesUnavailable, []);
  await api.getArtistAudio({ artist: "Other" });
  await api.getArtistImages({ artists: ["The Band"] });
  await api.getArtistMeta({ artists: ["The Band"] });
  assert.equal(urls.filter((u) => u.includes("/health")).length, 1); // memoized
  for (const leg of ["/sampler", "/artist-info", "/photos"])
    assert.ok(
      urls.filter((u) => u.includes(leg)).every((u) => u.includes("fp=i0d0s0b0")),
      `${leg} urls carry fp: ${urls.join(",")}`,
    );
  // Photo purge epoch rides every /photos request (pv=), nothing else.
  assert.ok(urls.filter((u) => u.includes("/photos")).every((u) => /[?&]pv=\d+/.test(u)),
    `photos urls carry pv: ${urls.join(",")}`);
});

test("Stage A shim: health failure proceeds without fp, capability from legs", async () => {
  const urls = [];
  const api = createApi({
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes("/health")) return jsonRes({ error: { code: "down" } }, 502);
      if (url.includes("/sampler"))
        return jsonRes({ tracks: [], providers: ALL_OFF, flagsFingerprint: "i0d0s0b0",
          sourcesChecked: [], sourcesUnavailable: [] });
      return jsonRes({ info: null, providers: ALL_OFF, flagsFingerprint: "i0d0s0b0" });
    },
  });
  const r = await api.getArtistAudio({ artist: "X" });
  assert.deepEqual(r.providers, ALL_OFF);
  assert.ok(!urls.some((u) => u.includes("fp=")), urls.join(","));
});

test("Stage A shim: rejected sampler leg is unavailable, not checked-empty", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/health")) return jsonRes({ flagsFingerprint: "i1d0s0b0" });
      if (url.includes("/sampler")) return jsonRes({ error: { code: "down" } }, 502);
      return jsonRes({ info: { name: "X", genre: "Rock", albums: [] },
        providers: { ...ALL_OFF, itunes: true }, flagsFingerprint: "i1d0s0b0" });
    },
  });
  const r = await api.getArtistAudio({ artist: "X" });
  assert.deepEqual(r.tracks, []);
  assert.deepEqual(r.sourcesChecked, []);
  assert.deepEqual(r.sourcesUnavailable, ["iTunes"]);
  assert.equal(r.providers.itunes, true); // capability still known via info leg
});

test("Stage A shim: lineup results carry capability per artist", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/health")) return jsonRes({ flagsFingerprint: "i0d0s0b0" });
      if (url.includes("/sampler"))
        return jsonRes({ tracks: [], providers: ALL_OFF, flagsFingerprint: "i0d0s0b0",
          sourcesChecked: [], sourcesUnavailable: [] });
      return jsonRes({ info: null, providers: ALL_OFF, flagsFingerprint: "i0d0s0b0" });
    },
  });
  const { results } = await api.getLineupAudio({ artists: ["A", "B"] });
  for (const r of results) {
    assert.deepEqual(r.providers, ALL_OFF);
    assert.equal(r.flagsFingerprint, "i0d0s0b0");
    assert.deepEqual(r.sourcesChecked, []);
    assert.deepEqual(r.sourcesUnavailable, []);
    assert.equal(r.status, "empty");
  }
});

test("getEvents: fulfilled 200 down/timeout envelope = failed lane, no events, not degraded", async () => {
  const api = createApi({
    fetchImpl: async (url) => {
      if (url.includes("/source/dice"))
        return jsonRes({ status: "down", events: [ev({ source: "Dice" })], degraded: true });
      if (url.includes("/source/stubhub"))
        return jsonRes({ status: "timeout", events: [], degraded: true });
      if (url.includes("/source/songkick"))
        return jsonRes({ status: "ok", events: [ev()], degraded: false });
      return cleanEmpty();
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.deepEqual(r.sourcesFailed, ["StubHub", "Dice"]); // EVENT_SOURCES order
  assert.deepEqual(r.sourcesDegraded, []);
  assert.equal(r.degraded, true);
  assert.equal(r.events.length, 1); // ok lane merges; down lane's events never do
});

// --- Force-refresh honesty (zz-force-refresh-hosted-1645.md §5) ---
const hdrRes = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (n) => headers[n.toLowerCase()] ?? null },
  json: async () => body,
});
const lane = (fetchedAtMs, over = {}) => ({
  status: "empty", events: [], degraded: false,
  fetchedAt: new Date(fetchedAtMs).toISOString(), ...over,
});

test("forceRefresh: force=1 + cache reload on all 6 lanes; plain load sends neither", async () => {
  const seen = [];
  const api = createApi({
    fetchImpl: async (url, init) => {
      seen.push({ url, cache: init?.cache ?? null });
      return hdrRes(lane(Date.now()));
    },
  });
  await api.getEvents({ city: "Phoenix", state: "AZ", forceRefresh: true });
  assert.equal(seen.length, 6);
  for (const c of seen) {
    assert.match(c.url, /[?&]force=1(&|$)/, c.url);
    assert.equal(c.cache, "reload");
  }
  seen.length = 0;
  await api.getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(seen.length, 6);
  for (const c of seen) {
    assert.ok(!c.url.includes("force="), c.url);
    assert.equal(c.cache, null);
  }
});

test("freshness: fetchedAt is the OLDEST answering source, never merge time", async (t) => {
  // Deterministic under load (zz-deadline-freshness): frozen virtual
  // clock, so receipt == capture and ageSec is exact (was a 599-602
  // window, ~2.5s stall budget; >23s also flipped mixed -> cached).
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const now = Date.now();
    const oldest = now - 600_000;
    const api = createApi({
      fetchImpl: async (url) =>
        hdrRes(lane(url.includes("/source/dice") ? oldest : now - 2_000)),
    });
    let returned = false;
    const pending = api.getEvents({ city: "Phoenix", state: "AZ", forceRefresh: true })
      .then((v) => { returned = true; return v; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true, "must resolve on microtasks alone");
    assert.equal(Date.now(), now, "no virtual time may pass");
    const r = await pending;
    assert.equal(r.fetchedAt, new Date(oldest).toISOString());
    assert.equal(r.freshness, "mixed"); // one stored copy, five live
    assert.equal(r.fromCache, true);
    assert.equal(r.sourceFreshness.length, 6);
    const dice = r.sourceFreshness.find((s) => s.source === "Dice");
    assert.equal(dice.cached, true);
    assert.equal(dice.ageSec, 600);
    assert.equal(dice.fetchedAt, new Date(oldest).toISOString());
    for (const s of r.sourceFreshness.filter((s) => s.source !== "Dice")) {
      assert.equal(s.ageSec, 2, s.source);
      assert.equal(s.cached, false, s.source);
      assert.equal(s.fetchedAt, new Date(now - 2_000).toISOString(), s.source);
    }
    assert.equal(r.refreshSuppressed, false);
  } finally {
    t.mock.timers.reset();
  }
});

test("freshness: Age + cf-cache-status HIT cap the time even if envelope looks new", async (t) => {
  // Frozen virtual clock (zz-deadline-freshness): receipt == capture,
  // so the Age cap lands exactly at before - 900s (was a +-5s window).
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const before = Date.now();
    const api = createApi({
      fetchImpl: async () =>
        hdrRes(lane(Date.now()), 200, { age: "900", "cf-cache-status": "HIT" }),
    });
    let returned = false;
    const pending = api.getEvents({ city: "Phoenix", state: "AZ" })
      .then((v) => { returned = true; return v; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true, "must resolve on microtasks alone");
    assert.equal(Date.now(), before, "no virtual time may pass");
    const r = await pending;
    assert.equal(r.freshness, "cached");
    assert.equal(r.fromCache, true);
    assert.equal(r.fetchedAt, new Date(before - 900_000).toISOString());
    assert.equal(r.sourceFreshness[0].cacheStatus, "HIT");
    for (const s of r.sourceFreshness) {
      assert.equal(s.ageSec, 900, s.source);
      assert.equal(s.cached, true, s.source);
      assert.equal(s.cacheStatus, "HIT", s.source);
      assert.equal(s.fetchedAt, r.fetchedAt, s.source);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("freshness: all lanes down => fetchedAt null (no Updated claim), unknown", async () => {
  const api = createApi({
    fetchImpl: async () =>
      hdrRes({ status: "down", events: [], degraded: true, fetchedAt: new Date().toISOString() }),
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ", forceRefresh: true });
  assert.equal(r.fetchedAt, null);
  assert.equal(r.freshness, "unknown");
  assert.equal(r.fromCache, false);
  assert.equal(r.sourcesFailed.length, 6);
  assert.ok(r.sourceFreshness.every((s) => s.fetchedAt === null));
});

test("freshness: an answering lane with no time signal vetoes the aggregate", async (t) => {
  // Frozen virtual clock (zz-deadline-freshness): the five timed lanes
  // are provably age 0 / not cached, so Dice alone vetoes (a >25s stall
  // in the receipt gap flipped unknown -> mixed on the wall clock).
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const now = Date.now();
    const api = createApi({
      fetchImpl: async (url) =>
        url.includes("/source/dice")
          ? hdrRes({ status: "empty", events: [], degraded: false }) // no fetchedAt, no Age
          : hdrRes(lane(Date.now())),
    });
    let returned = false;
    const pending = api.getEvents({ city: "Phoenix", state: "AZ" })
      .then((v) => { returned = true; return v; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true, "must resolve on microtasks alone");
    assert.equal(Date.now(), now, "no virtual time may pass");
    const r = await pending;
    assert.equal(r.fetchedAt, null);
    assert.equal(r.freshness, "unknown");
    assert.equal(r.fromCache, false);
    const dice = r.sourceFreshness.find((s) => s.source === "Dice");
    assert.equal(dice.fetchedAt, null);
    assert.equal(dice.ageSec, null);
    assert.equal(dice.cached, false);
    for (const s of r.sourceFreshness.filter((s) => s.source !== "Dice")) {
      assert.equal(s.ageSec, 0, s.source);
      assert.equal(s.cached, false, s.source);
      assert.equal(s.fetchedAt, new Date(now).toISOString(), s.source);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("freshness: all live lanes => fresh, fromCache false, exact oldest envelope", async (t) => {
  // Frozen virtual clock (zz-deadline-freshness): envelope age is
  // exactly 1s at receipt (was ~24s of slack before the 25s cached
  // threshold flipped fresh -> cached). `at`, not `t`: t is the context.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const now = Date.now();
    const at = now - 1_000;
    const api = createApi({ fetchImpl: async () => hdrRes(lane(at)) });
    let returned = false;
    const pending = api.getEvents({ city: "Phoenix", state: "AZ" })
      .then((v) => { returned = true; return v; });
    for (let i = 0; i < 1000 && !returned; i++) await Promise.resolve();
    assert.equal(returned, true, "must resolve on microtasks alone");
    assert.equal(Date.now(), now, "no virtual time may pass");
    const r = await pending;
    assert.equal(r.freshness, "fresh");
    assert.equal(r.fromCache, false);
    assert.equal(r.fetchedAt, new Date(at).toISOString());
    for (const s of r.sourceFreshness) {
      assert.equal(s.ageSec, 1, s.source);
      assert.equal(s.cached, false, s.source);
      assert.equal(s.fetchedAt, new Date(at).toISOString(), s.source);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("suppressed force: 429 floor falls back to normal lane, discloses, keeps old time", async () => {
  const fallbackAt = Date.now() - 300_000;
  const calls = [];
  const api = createApi({
    fetchImpl: async (url, init) => {
      calls.push(url);
      if (url.includes("force=1"))
        return hdrRes(
          { error: { code: "force_refresh_suppressed", message: "just refreshed", retryAfterSec: 42 } },
          429, { "retry-after": "42" },
        );
      assert.equal(init?.cache ?? null, null); // fallback is the cacheable lane
      return hdrRes(lane(fallbackAt));
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ", forceRefresh: true });
  assert.equal(calls.length, 12); // 6 forced (suppressed) + 6 fallback
  assert.equal(r.refreshSuppressed, true);
  assert.equal(r.retryAfterSec, 42);
  assert.deepEqual(r.sourcesFailed, []); // suppression is not a source failure
  assert.equal(r.degraded, false);
  assert.equal(r.fetchedAt, new Date(fallbackAt).toISOString()); // never advances past data
  assert.equal(r.freshness, "cached");
});

test("non-suppression 429 on force is a lane failure, no fallback fan-out", async () => {
  let calls = 0;
  const api = createApi({
    fetchImpl: async () => {
      calls++;
      return hdrRes({ error: { code: "rate_limited", message: "slow down" } }, 429);
    },
  });
  const r = await api.getEvents({ city: "Phoenix", state: "AZ", forceRefresh: true });
  assert.equal(calls, 6);
  assert.equal(r.sourcesFailed.length, 6);
  assert.equal(r.refreshSuppressed, false);
  assert.equal(r.fetchedAt, null);
});


// --- 1645 §7 fixtures + 1622 §2 aggregates/copy ---
test("1645: NOT_COVERED_REASONS is the closed four-reason set", () => {
  assert.deepEqual([...NOT_COVERED_REASONS].sort(),
    ["no_dice_city", "no_metro", "slug_state_mismatch", "state_required"]);
});

test("1645 fixtures 1-15: pure/impure/mixed/place/copy", async () => {
  const lane = (slug, body, status = 200) => [slug, jsonRes(body, status)];
  const run = async (overrides, args = { city: "Portland", state: null }) => {
    const map = new Map(overrides);
    const api = createApi({ fetchImpl: async (url) => {
      for (const [slug, res] of map) if (url.includes(`/source/${slug}`)) return res;
      return cleanEmpty();
    }});
    return api.getEvents(args);
  };
  const entry = (r, label) => r.sourceStates.find((e) => e.label === label);
  const pureTM = { status: "empty", events: [], count: 0, degraded: false,
    reason: "slug_state_mismatch", notes: ["wrong_state_rows:OR:4"],
    query: { city: "Portland", state: "ME" } };

  // 1 pure: not-covered, footnote copy, state from query.state, not checked
  let r = await run([lane("ticketmaster", pureTM)]);
  assert.equal(entry(r, "Ticketmaster").state, "not-covered");
  assert.equal(entry(r, "Ticketmaster").httpStatus, 200);
  assert.equal(entry(r, "Ticketmaster").count, 0);
  assert.deepEqual(inState(r, "not-covered"), ["Ticketmaster"]);
  assert.deepEqual(r.sourcesFailed, []); assert.equal(r.degraded, false);
  assert.ok(!inState(r, "empty").includes("Ticketmaster"));
  assert.deepEqual(inState(r, "empty"),
    ["Songkick", "Eventbrite", "StubHub", "JamBase", "Dice"]);
  assert.equal(sourceStateCopy(entry(r, "Ticketmaster")),
    "Ticketmaster listings for Portland, ME aren't available here yet.");
  let lines = sourceDisclosureLines(r.sourceStates, "Portland");
  assert.deepEqual(lines.banner, []);
  assert.ok(!lines.checked.includes("Ticketmaster"));
  assert.ok(!JSON.stringify(lines).includes("OR") && !JSON.stringify(lines).includes("slug_state"));
  // 2 informational notes don't flip pure
  r = await run([lane("ticketmaster", { ...pureTM,
    notes: ["state_resolved_by_geocode", "wrong_state_rows:OR:4"] })]);
  assert.equal(entry(r, "Ticketmaster").state, "not-covered");
  // 3 impure degraded + page note; 4 impure degraded + unknown_state_dropped
  for (const notes of [["http_5xx", "wrong_state_rows:OR:4"], ["unknown_state_dropped:2"]]) {
    r = await run([lane("ticketmaster", { ...pureTM, degraded: true, notes })]);
    assert.equal(entry(r, "Ticketmaster").state, "partial");
    assert.equal(entry(r, "Ticketmaster").reason, "slug_state_mismatch");
    assert.deepEqual(inState(r, "partial"), ["Ticketmaster"]);
    assert.equal(r.degraded, true);
    assert.match(sourceStateCopy(entry(r, "Ticketmaster")), /aren't available here yet, and part of its listings couldn't be checked/);
  }
  // 5 ok + scope reason: partial, events render, never unavailable copy
  r = await run([lane("ticketmaster", { status: "ok", count: 1, degraded: false,
    reason: "slug_state_mismatch", notes: [], events: [ev({ source: "Ticketmaster" })] })]);
  assert.equal(entry(r, "Ticketmaster").state, "partial");
  assert.equal(r.events.length, 1);
  assert.ok(!sourceStateCopy(entry(r, "Ticketmaster")).includes("aren't available"));
  // 6 mixed survivors: partial + mixed line, no dropped state/count in copy
  r = await run([lane("ticketmaster", { status: "ok", count: 1, degraded: false,
    notes: ["wrong_state_rows:WA:3"], events: [ev({ source: "Ticketmaster" })],
    query: { city: "Portland", state: "ME" } })]);
  assert.equal(entry(r, "Ticketmaster").state, "partial");
  assert.equal(sourceStateCopy(entry(r, "Ticketmaster")),
    "Some Ticketmaster listings near Portland are filed under another state and were left out — some nearby shows may be missing.");
  // 7 empty degraded unknown_state_dropped, no reason: generic partial
  r = await run([lane("ticketmaster", { status: "empty", events: [], count: 0,
    degraded: true, notes: ["unknown_state_dropped:5"] })]);
  assert.equal(entry(r, "Ticketmaster").state, "partial");
  assert.match(sourceStateCopy(entry(r, "Ticketmaster")), /returned incomplete listings/);
  // 8 no_metro + degraded/material: partial, no metro footnote
  r = await run([lane("songkick", { status: "empty", events: [], count: 0,
    degraded: true, reason: "no_metro", notes: ["http_5xx"] })]);
  assert.equal(entry(r, "Songkick").state, "partial");
  assert.deepEqual(inState(r, "not-covered"), []);
  // 9 future reason clean empty: searched-empty, reason preserved
  r = await run([lane("ticketmaster", { status: "empty", events: [], count: 0,
    degraded: false, reason: "future_scope_limit", notes: [] })]);
  assert.equal(entry(r, "Ticketmaster").state, "empty");
  assert.equal(entry(r, "Ticketmaster").reason, "future_scope_limit");
  assert.ok(inState(r, "empty").includes("Ticketmaster"));
  // 10 malformed query.state discarded to fallback, then to null
  r = await run([lane("ticketmaster", { ...pureTM, query: { city: "Portland", state: "Maine!" } })],
    { city: "Portland", state: "ME" });
  assert.equal(entry(r, "Ticketmaster").placeState, "ME");
  r = await run([lane("ticketmaster", { ...pureTM, query: { city: "Portland", state: "Maine!" } })]);
  assert.equal(entry(r, "Ticketmaster").placeState, null);
  assert.equal(sourceStateCopy(entry(r, "Ticketmaster")),
    "Ticketmaster listings for Portland aren't available here yet.");
  // 11 sources disagree on query.state: per-entry, TM copy uses ME
  r = await run([lane("ticketmaster", pureTM),
    lane("songkick", { status: "empty", events: [], count: 0, degraded: false,
      reason: "no_metro", notes: [], query: { city: "Portland", state: "OR" } })]);
  assert.equal(entry(r, "Ticketmaster").placeState, "ME");
  assert.equal(entry(r, "Songkick").placeState, "OR");
  // 13 pure TM + JamBase 502 down: banner names JamBase, TM footnote
  r = await run([lane("ticketmaster", pureTM),
    lane("jambase", { status: "down", events: [], count: 0, degraded: true,
      reason: "http_5xx", notes: [] }, 502),
    lane("songkick", { status: "ok", count: 1, degraded: false, notes: [],
      events: [ev()] })]);
  assert.equal(entry(r, "JamBase").state, "down");
  assert.equal(entry(r, "JamBase").httpStatus, 502);
  assert.deepEqual(inState(r, "down"), ["JamBase"]);
  lines = sourceDisclosureLines(r.sourceStates, "Portland");
  assert.deepEqual(lines.banner,
    ["JamBase didn't respond, so shows listed only there won't appear."]);
  assert.deepEqual(lines.footnotes,
    ["Ticketmaster listings for Portland, ME aren't available here yet."]);
  // 14 state_required with placeState: never "add a state"
  r = await run([lane("eventbrite", { status: "empty", events: [], count: 0,
    degraded: false, reason: "state_required", notes: [],
    query: { city: "San Juan", state: "PR" } })], { city: "San Juan", state: null });
  assert.equal(entry(r, "Eventbrite").state, "not-covered");
  assert.equal(sourceStateCopy(entry(r, "Eventbrite")),
    "Eventbrite listings for San Juan, PR aren't available here yet.");
  // 15 malformed: empty+events = partial (event renders); missing events = unknown
  r = await run([lane("ticketmaster", { status: "empty", count: 1, degraded: false,
    reason: "slug_state_mismatch", notes: [], events: [ev({ source: "Ticketmaster" })] })]);
  assert.equal(entry(r, "Ticketmaster").state, "partial");
  assert.equal(r.events.length, 1);
  assert.deepEqual(inState(r, "not-covered"), []);
  r = await run([lane("ticketmaster", { status: "empty", degraded: false,
    reason: "slug_state_mismatch", notes: [] })]);
  assert.equal(entry(r, "Ticketmaster").state, "unknown");
  assert.deepEqual(r.sourcesFailed, ["Ticketmaster"]);
});

test("1622 aggregates: all-empty/all-not-covered, down/timeout/unknown split", async () => {
  const mk = (fn) => createApi({ fetchImpl: fn }).getEvents({ city: "Phoenix", state: "AZ" });
  // F10 genuine all-empty
  let r = await mk(async () => cleanEmpty());
  assert.ok(r.sourceStates.every((e) => e.state === "empty"));
  assert.deepEqual(inState(r, "empty"),
    ["Songkick", "Ticketmaster", "Eventbrite", "StubHub", "JamBase", "Dice"]);
  assert.deepEqual(sourceDisclosureLines(r.sourceStates, "Phoenix").checked, inState(r, "empty"));
  // F11b all six not-covered (classifier only: no StubHub producer
  // mints a scope reason, so this shape is unreachable live — which
  // is why App has no all-not-covered heading). Degraded stays false.
  const reasons = { songkick: "no_metro", ticketmaster: "slug_state_mismatch",
    eventbrite: "state_required", stubhub: "state_required",
    jambase: "state_required", dice: "no_dice_city" };
  r = await mk(async (url) => {
    const slug = Object.keys(reasons).find((k) => url.includes(`/source/${k}`));
    return jsonRes({ status: "empty", events: [], count: 0, degraded: false,
      reason: reasons[slug], notes: [], query: { city: "Phoenix", state: null } });
  });
  assert.ok(r.sourceStates.every((e) => e.state === "not-covered"));
  assert.equal(r.degraded, false);
  assert.equal(inState(r, "not-covered").length, 6);
  assert.deepEqual(sourceDisclosureLines(r.sourceStates, "Phoenix").checked, []);
  // F6/F7/F14: 502 down vs timeout vs transport/501 unknown
  r = await mk(async (url) => {
    if (url.includes("/source/ticketmaster"))
      return jsonRes({ status: "down", events: [], count: 0, degraded: true, reason: "http_403", notes: [] }, 502);
    if (url.includes("/source/stubhub"))
      return jsonRes({ status: "timeout", events: [], count: 0, degraded: true, reason: "connect", notes: [] }, 502);
    if (url.includes("/source/dice")) throw new Error("network down");
    if (url.includes("/source/jambase"))
      return jsonRes({ error: { code: "not_implemented" } }, 501);
    return cleanEmpty();
  });
  assert.deepEqual(inState(r, "down"), ["Ticketmaster"]);
  assert.deepEqual(inState(r, "timeout"), ["StubHub"]);
  assert.deepEqual(r.sourcesFailed, ["Ticketmaster", "StubHub", "JamBase", "Dice"]);
  const jambase = r.sourceStates.find((e) => e.label === "JamBase");
  assert.equal(jambase.state, "unknown"); assert.equal(jambase.httpStatus, 501);
  const dice = r.sourceStates.find((e) => e.label === "Dice");
  assert.equal(dice.state, "unknown"); assert.equal(dice.httpStatus, 0);
  assert.equal(dice.count, null);
  const lines = sourceDisclosureLines(r.sourceStates, "Phoenix");
  assert.ok(lines.banner.some((l) => l.startsWith("Ticketmaster didn't respond")));
  assert.ok(lines.banner.some((l) => l.startsWith("StubHub took too long")));
  assert.ok(lines.banner.some((l) => l.startsWith("We couldn't check JamBase and Dice")));
  assert.ok(!JSON.stringify(lines).includes("http_403"));
  // Oracle: partial projection == sourcesDegraded, order preserved
  assert.deepEqual(r.sourcesDegraded,
    r.sourceStates.filter((e) => e.state === "partial").map((e) => e.label));
  // Dead producer-side fields stay removed (zz-dead-branches): no UI
  // ever read them; groupings derive from sourceStates. Exception:
  // sourcesEmpty/sourcesSearched are now read by the header count line
  // (zz-header-count-honesty-1730) and must equal their projections.
  for (const dead of ["sourcesNotCovered", "sourcesPartial", "sourcesDown",
    "sourcesTimedOut", "sourceCoverage", "notImplemented"])
    assert.ok(!(dead in r), `${dead} must not be emitted`);
  assert.deepEqual(r.sourcesEmpty,
    r.sourceStates.filter((e) => e.state === "empty").map((e) => e.label));
  assert.deepEqual(r.sourcesSearched,
    r.sourceStates.filter((e) => ["ok", "empty", "partial"].includes(e.state))
      .map((e) => e.label));
});

// ---- perSource / suburbLanes / Dice credited (zz-coverage-persource-spec) ----
const cleanEmptyEnv = () =>
  ({ status: "empty", events: [], count: 0, degraded: false, notes: [] });
const okEnv = (events, over = {}) =>
  ({ status: "ok", events, count: events.length, degraded: false, notes: [], ...over });
const apiForLanes = (lanes) => createApi({
  fetchImpl: async (url) => {
    for (const slug of ["songkick", "ticketmaster", "eventbrite", "stubhub", "jambase", "dice"])
      if (url.includes(`/source/${slug}`)) {
        const v = lanes[slug];
        return typeof v === "function" ? v() : jsonRes(v ?? cleanEmptyEnv());
      }
    return jsonRes(cleanEmptyEnv());
  },
});
const urow = (i, over = {}) => ev({
  id: `u${i}`, name: `Show ${i}`, artist: `Act ${i}`, venue: `Venue ${i}`, ...over,
});
const assertPerSourceInvariants = (r) => {
  const slugs = ["songkick", "ticketmaster", "eventbrite", "stubhub", "jambase", "dice"];
  assert.deepEqual(Object.keys(r.coverage.perSource), slugs);
  let post = 0, surv = 0;
  for (const slug of slugs) {
    const p = r.coverage.perSource[slug];
    assert.ok(p.surviving <= p.postFilter && p.postFilter <= p.returned,
      `${slug} surviving<=postFilter<=returned`);
    assert.equal(p.status,
      r.sourceStates.find((e) => e.slug === slug).state, `${slug} status join`);
    if (p.status === "ok") assert.ok(p.returned > 0, `${slug} ok => returned>0`);
    if (["empty", "not-covered"].includes(p.status))
      assert.deepEqual([p.returned, p.postFilter, p.surviving], [0, 0, 0]);
    if (["down", "timeout"].includes(p.status)) assert.equal(p.returned, 0);
    post += p.postFilter; surv += p.surviving;
  }
  assert.ok(post >= r.coverage.poolSize, "sum postFilter >= poolSize");
  assert.ok(surv >= r.coverage.returned, "sum surviving >= returned");
  assert.ok(!JSON.stringify(r.events).includes("_srcs"), "no _srcs in result");
};

test("perSource: merged-away Dice credited, forged _srcs overwritten, legacy suburbLanes absent", async () => {
  const skRow = ev({ _srcs: ["dice"] }); // forged tag in envelope
  const r = await apiForLanes({
    songkick: okEnv([skRow], { source: "Songkick" }),
    dice: okEnv([ev({ id: "d1", source: "Dice" })], { source: "Dice" }),
    // jambase: legacy envelope, no suburbLanes field
  }).getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].source, "Songkick"); // winner source
  assert.equal(r.coverage.diceCards, 0);
  assert.equal(r.coverage.diceCreditedCards, 1); // present under SK card
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 1, postFilter: 1, surviving: 1, status: "ok" });
  assert.deepEqual(r.coverage.perSource.songkick,
    { returned: 1, postFilter: 1, surviving: 1, status: "ok" });
  assert.deepEqual(r.coverage.perSource.jambase,
    { returned: 0, postFilter: 0, surviving: 0, status: "empty" });
  assert.ok(!("suburbLanes" in r.coverage), "legacy envelope => key absent, not {}");
  assert.deepEqual(skRow._srcs, ["dice"], "envelope row object not mutated");
  assertPerSourceInvariants(r);
});

test("perSource: row claiming source Dice in Songkick lane earns Songkick credit only", async () => {
  const r = await apiForLanes({
    songkick: okEnv([ev({ source: "Dice" })], { source: "Songkick" }),
  }).getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.coverage.diceCards, 1); // winner-source authority
  assert.equal(r.coverage.diceCreditedCards, 0); // envelope-lane authority
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 0, postFilter: 0, surviving: 0, status: "empty" });
  assert.equal(r.coverage.perSource.songkick.surviving, 1);
  assertPerSourceInvariants(r);
});

test("perSource: cap-cut lane, date-filtered lane, down lane, Dice not-covered", async () => {
  const r = await apiForLanes({
    songkick: okEnv(Array.from({ length: 120 }, (_, i) => urow(i)), { source: "Songkick" }),
    ticketmaster: okEnv(
      Array.from({ length: 5 }, (_, i) =>
        urow(200 + i, { source: "Ticketmaster", date: "2026-12-25" })),
      { source: "Ticketmaster" }),
    eventbrite: okEnv([urow(300, { source: "Eventbrite", date: "2027-02-01" })],
      { source: "Eventbrite" }),
    stubhub: () => jsonRes({ status: "down", events: [urow(400)], count: 1,
      degraded: true, reason: "http_403", notes: [] }, 502),
    jambase: { status: "empty", events: [], count: 0, degraded: true,
      notes: ["suburb_http_5xx"],
      suburbLanes: { "Tempe|AZ": "ok", "Mesa|AZ": "failed" } },
    dice: { status: "empty", events: [], count: 0, degraded: false,
      reason: "no_dice_city", notes: [] },
  }).getEvents({ city: "Phoenix", state: "AZ",
    startDate: "2026-12-01", endDate: "2026-12-31" });
  assert.equal(r.coverage.returned, 120);
  assert.equal(r.coverage.poolSize, 125);
  // Cap-cut: rows reached the pool, cap cut all of them; not empty.
  assert.deepEqual(r.coverage.perSource.ticketmaster,
    { returned: 5, postFilter: 5, surviving: 0, status: "ok" });
  assert.ok(!inState(r, "empty").includes("Ticketmaster"));
  // Filtered: lane worked, every row date-filtered away.
  assert.deepEqual(r.coverage.perSource.eventbrite,
    { returned: 1, postFilter: 0, surviving: 0, status: "ok" });
  // Down envelope rows never merge / never count as returned.
  assert.deepEqual(r.coverage.perSource.stubhub,
    { returned: 0, postFilter: 0, surviving: 0, status: "down" });
  assert.deepEqual(r.coverage.perSource.jambase,
    { returned: 0, postFilter: 0, surviving: 0, status: "partial" });
  assert.deepEqual(r.coverage.suburbLanes, { "Tempe|AZ": "ok", "Mesa|AZ": "failed" });
  // Not-covered never reads as empty or starved; §5 gate stays false.
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 0, postFilter: 0, surviving: 0, status: "not-covered" });
  assert.equal(r.coverage.diceStarved, false);
  assertPerSourceInvariants(r);
});

test("perSource: festival-dense Dice starvation satisfies the §5 gate predicates", async () => {
  const songkick = [
    ...Array.from({ length: 80 }, (_, i) => urow(i)),
    ...Array.from({ length: 20 }, (_, i) => urow(100 + i, { isFestival: true })),
    ...Array.from({ length: 25 }, (_, i) => urow(200 + i, { city: `Suburb ${i}` })),
  ];
  const r = await apiForLanes({
    songkick: okEnv(songkick, { source: "Songkick" }),
    dice: okEnv(Array.from({ length: 15 }, (_, i) =>
      urow(300 + i, { source: "Dice" })), { source: "Dice" }),
  }).getEvents({ city: "Phoenix", state: "AZ" });
  assert.equal(r.coverage.diceStarved, true);
  assert.equal(r.coverage.dice.eligibleNew, 15);
  assert.equal(r.coverage.dice.eligibleCredited, 15);
  assert.equal(r.coverage.diceCards, 0);
  assert.equal(r.coverage.diceCreditedCards, 0);
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 15, postFilter: 15, surviving: 0, status: "ok" });
  // Spec §5 gate, all five predicates (copy itself is not shipped here).
  const gate = r.coverage.diceStarved === true &&
    r.coverage.diceCreditedCards === 0 && r.coverage.diceCards === 0 &&
    r.coverage.perSource.dice.postFilter > 0 &&
    ["ok", "partial"].includes(r.coverage.perSource.dice.status);
  assert.equal(gate, true);
  assertPerSourceInvariants(r);
});

test("perSource: artist mode postFilter describes the artist pool", async () => {
  const r = await apiForLanes({
    songkick: okEnv([
      urow(1, { artist: "Alpha One", name: "Alpha One", venue: "Venue A", date: "2026-12-20" }),
      urow(2, { artist: "Beta Two", name: "Beta Two", venue: "Venue B", date: "2026-12-21" }),
    ], { source: "Songkick" }),
    dice: okEnv([
      urow(3, { artist: "Alpha Three", name: "Alpha Three", venue: "Venue C",
        date: "2026-12-22", source: "Dice" }),
    ], { source: "Dice" }),
  }).getEvents({ city: "Phoenix", state: "AZ", artistQuery: "Alpha" });
  assert.deepEqual(r.coverage.perSource.songkick,
    { returned: 2, postFilter: 1, surviving: 1, status: "ok" });
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 1, postFilter: 1, surviving: 1, status: "ok" });
  assertPerSourceInvariants(r);
});

test("suburbLanes shim: whole-record validation, malformed joins row 5, down envelope contributes", async () => {
  const jb = (body, status = 200) => () => jsonRes(body, status);
  // Malformed value on ok-with-events: omitted, lane partial, rows render.
  let r = await apiForLanes({ jambase: jb(okEnv([urow(1, { source: "JamBase" })],
    { source: "JamBase", suburbLanes: { "Rosemont|IL": "bogus" } })) })
    .getEvents({ city: "Chicago", state: "IL" });
  assert.ok(!("suburbLanes" in r.coverage));
  assert.equal(r.coverage.perSource.jambase.status, "partial");
  assert.equal(r.events.length, 1);
  // Malformed shapes on empty: omitted, lane unknown (never empty/ok).
  for (const bad of [{}, [], { "Rosemont|il": "ok" }, { "RosemontIL": "ok" },
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`City ${i}|IL`, "ok"])),
    "Rosemont|IL", null]) {
    r = await apiForLanes({ jambase: jb({ status: "empty", events: [], count: 0,
      degraded: false, notes: [], suburbLanes: bad }) })
      .getEvents({ city: "Chicago", state: "IL" });
    assert.ok(!("suburbLanes" in r.coverage), `omitted for ${JSON.stringify(bad)}`);
    assert.equal(r.coverage.perSource.jambase.status, "unknown");
  }
  // Valid record on a down envelope still contributes; status stays down.
  r = await apiForLanes({ jambase: jb({ status: "down", events: [], count: 0,
    degraded: true, reason: "http_5xx", notes: [],
    suburbLanes: { "Rosemont|IL": "failed", "Evanston|IL": "timeout" } }, 502) })
    .getEvents({ city: "Chicago", state: "IL" });
  assert.deepEqual(r.coverage.suburbLanes,
    { "Rosemont|IL": "failed", "Evanston|IL": "timeout" });
  assert.deepEqual(r.coverage.perSource.jambase,
    { returned: 0, postFilter: 0, surviving: 0, status: "down" });
  // Non-2xx without a down/timeout envelope contributes nothing.
  r = await apiForLanes({ jambase: jb({ error: { code: "not_implemented" },
    suburbLanes: { "Rosemont|IL": "ok" } }, 501) })
    .getEvents({ city: "Chicago", state: "IL" });
  assert.ok(!("suburbLanes" in r.coverage));
  assert.equal(r.coverage.perSource.jambase.status, "unknown");
  // Valid record on ok lane copies verbatim (cross-state keys intact).
  r = await apiForLanes({ jambase: jb(okEnv([urow(1, { source: "JamBase" })],
    { source: "JamBase",
      suburbLanes: { "Jersey City|NJ": "empty", "Brooklyn|NY": "ok" } })) })
    .getEvents({ city: "New York", state: "NY" });
  assert.deepEqual(r.coverage.suburbLanes,
    { "Jersey City|NJ": "empty", "Brooklyn|NY": "ok" });
  assert.equal(r.coverage.perSource.jambase.status, "ok");
  assertPerSourceInvariants(r);
});

test("perSource: timeout and transport lanes return zero, never merge body rows", async () => {
  const r = await apiForLanes({
    dice: () => jsonRes({ status: "timeout", events: [urow(1)], count: 1,
      degraded: true, reason: "upstream_timeout", notes: [] }, 502),
    songkick: () => { throw new Error("network down"); },
  }).getEvents({ city: "Phoenix", state: "AZ" });
  assert.deepEqual(r.coverage.perSource.dice,
    { returned: 0, postFilter: 0, surviving: 0, status: "timeout" });
  assert.deepEqual(r.coverage.perSource.songkick,
    { returned: 0, postFilter: 0, surviving: 0, status: "unknown" });
  assert.equal(r.events.length, 0);
  assertPerSourceInvariants(r);
});

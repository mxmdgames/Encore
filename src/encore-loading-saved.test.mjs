// 8-case matrix for zz-loading-states-1730.md fixes
// (zz-loading-saved-hosting.md): placeholder disclosure, skeleton a11y,
// saved parse-failure quarantine, cross-tab sync, canonical key.
// node --test src/encore-loading-saved.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  placeholderDisclosure,
  SKELETON_CARDS,
  SKELETON_LINE_CLASSES,
} from "./encore-loading-state.js";
import {
  SAVED_KEY,
  LEGACY_SAVED_KEY,
  SAVED_QUARANTINE_KEY,
  listSaved,
  toggleSaved,
  savedStatus,
  subscribeSaved,
  _resetSavedForTests,
} from "./encore-saved-local.js";

const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
const theme = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

const ev = (over = {}) => ({
  id: "sk:the band|2027-01-20|the van buren|20:00|phoenix|AZ",
  name: "The Band", artist: "The Band", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", date: "2027-01-20", time: "20:00",
  endDate: null, url: "https://www.songkick.com/concerts/123-the-band",
  source: "Songkick", artists: [], lineupStatus: "headliner-only",
  lineupSources: [], lat: null, lng: null, image: null,
  isFestival: false, festivalBasis: "none", festivalSignals: [],
  lineupCount: null, editionYear: null, vlogEligible: false,
  distanceMiles: null, price: null, priceSource: null, priceUrl: null,
  soldOut: false, soldOutSource: null, priceFrom: true, ...over,
});

function mockStorage(seed = {}, { failKeys = new Set() } = {}) {
  const store = new Map(Object.entries(seed));
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      if (failKeys.has(k)) throw new Error("QuotaExceededError");
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
  };
  _resetSavedForTests();
  return store;
}
const teardown = () => { delete globalThis.localStorage; delete globalThis.window; _resetSavedForTests(); };

test("case 1 cold load: skeleton mode, busy, reserved text lines", () => {
  const d = placeholderDisclosure({ isPending: true, isFetching: true, visibleCount: 0, city: "Tucson" });
  assert.equal(d.mode, "skeleton");
  assert.equal(d.ariaBusy, true);
  assert.equal(d.suppressEmpty, true);
  assert.match(d.cueText, /Finding shows near Tucson/);
  assert.equal(SKELETON_CARDS, 10);
  assert.ok(SKELETON_LINE_CLASSES.length >= 5, "name×2+date+venue+price reserved");
});

test("case 2 city change, previous cards: never under new header/count, visible cue", () => {
  const d = placeholderDisclosure({
    isFetching: true, isPlaceholderData: true, visibleCount: 12, city: "Tucson",
  });
  assert.equal(d.mode, "placeholder-cards");
  assert.equal(d.headerText, "Updating shows…");
  assert.ok(!d.headerText.includes("Tucson"));
  assert.equal(d.countText, "12 previous results — updating…");
  assert.ok(!d.countText.includes("Tucson"));
  assert.equal(d.suppressCityClaims, true);
  assert.equal(d.showFetchCue, true);
  assert.match(d.cueText, /previous results.*Tucson/);
  assert.equal(d.dimGrid, true);
  assert.equal(d.ariaBusy, true);
});

test("case 3 empty previous / refetch-empty: never asserts No shows mid-fetch", () => {
  for (const q of [
    { isFetching: true, isPlaceholderData: true, visibleCount: 0, city: "Tucson" },
    { isFetching: true, visibleCount: 0, city: "Phoenix" },
  ]) {
    const d = placeholderDisclosure(q);
    assert.equal(d.suppressEmpty, true);
    assert.equal(d.showFetchCue, true);
    assert.ok(!/No shows|No matches/.test(d.cueText));
  }
  // Settled empty may claim empty again.
  const settled = placeholderDisclosure({ visibleCount: 0, city: "Phoenix" });
  assert.equal(settled.mode, "ready");
  assert.equal(settled.suppressEmpty, false);
  assert.equal(settled.headerText, "Live music near Phoenix");
  // App branch order: updating-empty precedes empty/all-down claims.
  assert.ok(app.indexOf("loading.suppressEmpty && events.length === 0") <
    app.indexOf("allSourcesDown && !loading.isPlaceholder"));
});

test("case 4 corrupt saved: quarantined raw survives a heart tap; status surfaces it", () => {
  const store = mockStorage({ [SAVED_KEY]: "{corrupt-json" });
  try {
    assert.equal(listSaved().events.length, 0);
    assert.equal(savedStatus().quarantined, 1);
    assert.deepEqual(toggleSaved({ event: ev() }), { saved: true });
    const q = JSON.parse(store.get(SAVED_QUARANTINE_KEY));
    assert.equal(q[0].raw, "{corrupt-json");
    assert.equal(q[0].reason, "parse-failure");
    assert.equal(JSON.parse(store.get(SAVED_KEY)).items.length, 1);
    assert.equal(savedStatus().quarantined, 1);
  } finally { teardown(); }
});

test("case 5 invalid rows are not wholesale-overwritten: raw quarantined first", () => {
  const bad = { id: 42, note: "recoverable-ish row" };
  const legacyRaw = JSON.stringify([ev(), bad]);
  const store = mockStorage({ [LEGACY_SAVED_KEY]: legacyRaw });
  try {
    assert.equal(listSaved().events.length, 1); // valid row recovered
    assert.equal(store.has(LEGACY_SAVED_KEY), false); // merged+deleted…
    const q = JSON.parse(store.get(SAVED_QUARANTINE_KEY));
    assert.equal(q[0].raw, legacyRaw); // …but dropped row's raw preserved
    assert.equal(q[0].reason, "invalid-rows");
  } finally { teardown(); }
  // Wrong-shape canonical likewise.
  const store2 = mockStorage({ [SAVED_KEY]: JSON.stringify({ shows: [ev()] }) });
  try {
    assert.equal(listSaved().events.length, 0);
    toggleSaved({ event: ev({ artist: "New", name: "New", id: "sk:new|2027-02-01|v|20:00|phoenix|AZ", date: "2027-02-01" }) });
    const q = JSON.parse(store2.get(SAVED_QUARANTINE_KEY));
    assert.equal(q[0].reason, "wrong-shape");
    assert.match(q[0].raw, /shows/);
  } finally { teardown(); }
});

test("case 6 quarantine write failure blocks destructive overwrite (session-only)", () => {
  const store = mockStorage(
    { [SAVED_KEY]: "{corrupt-json" },
    { failKeys: new Set([SAVED_QUARANTINE_KEY]) },
  );
  try {
    assert.equal(listSaved().events.length, 0);
    assert.equal(savedStatus().quarantineFailed, true);
    toggleSaved({ event: ev() });
    assert.equal(store.get(SAVED_KEY), "{corrupt-json", "source bytes untouched");
    assert.equal(listSaved().events.length, 1, "heart still works in memory");
  } finally { teardown(); }
});

test("case 7 cross-tab + canonical key: subscribeSaved wired in App, no legacy-only path", () => {
  // Store-level: storage event (incl. clear) fires cb and re-reads fresh.
  const store = mockStorage({ [LEGACY_SAVED_KEY]: JSON.stringify([ev()]) });
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
  };
  try {
    assert.equal(listSaved().events.length, 1);
    assert.ok(store.has(SAVED_KEY), "canonical key written");
    let fired = 0;
    const unsub = subscribeSaved(() => { fired += 1; });
    // Other tab clears canonical: this tab must reflect, not resurrect.
    store.delete(SAVED_KEY);
    listeners.get("storage")({ key: null });
    assert.equal(fired, 1);
    assert.equal(listSaved().events.length, 0);
    unsub();
  } finally { teardown(); }
  // App wiring: shared store only, no inline legacy-key read/write.
  assert.match(app, /subscribeSaved\(\(\) => \{/);
  assert.match(app, /toggleSavedLocal\(\{ event \}\)/);
  assert.match(app, /listSavedLocal\(\)\.events/);
  assert.ok(!app.includes("encore-saved-shows-v1"), "App never touches legacy key directly");
  assert.ok(!app.includes("localStorage.getItem"), "no parallel inline saved init");
});

test("case 8 skeleton a11y + reduced motion: aria-hidden/busy, status cue, motion off", () => {
  assert.match(app, /aria-busy=\{loading\.ariaBusy\}/);
  assert.match(app, /aria-hidden="true"\s*\n\s*className="mt-3 grid/);
  assert.match(app, /role="status" className="flex items-center gap-2 text-sm/);
  assert.match(app, /loading\.showFetchCue/);
  assert.ok(!/aria-live=\{\s*allSourcesDown/.test(app), "results grid not live-announced wholesale");
  const reduced = theme.slice(theme.indexOf("prefers-reduced-motion"));
  assert.match(reduced, /\.animate-spin, \.animate-pulse/);
  assert.match(reduced, /animation: none !important/);
});

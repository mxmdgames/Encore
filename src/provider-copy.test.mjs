// node --test src/provider-copy.test.mjs (no network)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  providerCopy, sourceLabel, sourceAllowed, emptyOutcome, normalizeProviders,
  killedProviders, listenMoreLinks,
} from "./provider-copy.js";

const ALL_OFF = { itunes: false, deezer: false, soundcloud: false, bandcamp: false };
const NAMES = /iTunes|Deezer|SoundCloud|Bandcamp|Apple Music/;

test("all-off names nobody; intro/footer/home clause omitted", () => {
  const c = providerCopy(ALL_OFF);
  assert.equal(c.intro, null);
  assert.equal(c.footer, null);
  assert.equal(c.homeFooter, null);
  assert.equal(c.albumsCredit, null);
  assert.equal(c.playAria("Play X sampler"), "Play X sampler");
  assert.equal(c.albumAria("Record", 2024), "Record (2024)");
  assert.equal(c.artistLinkLabel("X", "itunes"), null);
  assert.equal(c.artistLinkLabel("X", "deezer"), null);
  assert.doesNotMatch(c.emptyOff, NAMES);
});

test("providers:null (unknown) names nobody and claims nothing", () => {
  for (const unknown of [null, undefined, "nope", 42]) {
    const c = providerCopy(unknown);
    assert.equal(c.intro, null);
    assert.equal(c.footer, null);
    assert.match(c.homeFooter, /where available/);
    assert.doesNotMatch(c.homeFooter, NAMES);
    assert.equal(c.playAria("Play X sampler"), "Play X sampler");
    assert.equal(c.artistLinkLabel("X", "itunes"), null);
  }
});

test("iTunes-only names only iTunes", () => {
  const c = providerCopy({ ...ALL_OFF, itunes: true });
  assert.match(c.intro, /courtesy of iTunes/);
  assert.doesNotMatch(c.intro, /Deezer|SoundCloud|Bandcamp/);
  assert.match(c.footer, /album info via iTunes/);
  assert.equal(c.albumsCredit, "Album info via iTunes.");
  assert.equal(c.playAria("Play X sampler"), "Play X sampler (30-second previews)");
  assert.equal(c.albumAria("Record", 2024), "Record (2024) on Apple Music");
  assert.equal(c.artistLinkLabel("X", "itunes"), "X on Apple Music ↗");
  assert.equal(c.artistLinkLabel("X", "deezer"), null);
});

test("full-track-only: no preview claim, no album credit", () => {
  const c = providerCopy({ ...ALL_OFF, soundcloud: true, bandcamp: true });
  assert.match(c.intro, /full tracks via SoundCloud and Bandcamp/);
  assert.doesNotMatch(c.intro, /30-second|iTunes|Deezer/);
  assert.equal(c.albumsCredit, null);
  assert.equal(c.playAria("Play X sampler"), "Play X sampler");
});

test("empty copy three-way split (+ unknown)", () => {
  const c = providerCopy(ALL_OFF);
  assert.equal(
    c.emptyFor("X", { providers: ALL_OFF, sourcesChecked: [], sourcesUnavailable: [] }),
    "Music previews aren't available right now.",
  );
  const on = { ...ALL_OFF, itunes: true };
  assert.equal(
    c.emptyFor("X", { providers: on, sourcesChecked: ["iTunes"], sourcesUnavailable: [] }),
    "No previews available for X yet.",
  );
  assert.match(
    c.emptyFor("X", { providers: on, sourcesChecked: ["iTunes"], sourcesUnavailable: ["iTunes"] }),
    /Couldn't check.*try again/,
  );
  // Both legs failed: capability unknown, sampler unavailable.
  assert.match(
    c.emptyFor("X", { providers: null, sourcesChecked: [], sourcesUnavailable: ["iTunes"] }),
    /Couldn't check/,
  );
  assert.equal(emptyOutcome({ providers: null }), "unknown");
  assert.equal(c.emptyFor("X", { providers: null }), c.emptyUnknown);
  // All-off wins over a stale unavailable marker.
  assert.equal(
    emptyOutcome({ providers: ALL_OFF, sourcesUnavailable: ["iTunes"] }),
    "off",
  );
});

test("sourceAllowed gates known-disabled providers only", () => {
  assert.equal(sourceAllowed("iTunes", ALL_OFF), false);
  assert.equal(sourceAllowed("SoundCloud", ALL_OFF), false);
  assert.equal(sourceAllowed("iTunes", { ...ALL_OFF, itunes: true }), true);
  assert.equal(sourceAllowed("iTunes", null), true); // unknown: no invented ban
  assert.equal(sourceAllowed("SomeOtherSource", ALL_OFF), true); // unmapped
  assert.equal(sourceAllowed(null, ALL_OFF), true);
});

test("normalizeProviders: malformed is unknown, only true is on", () => {
  assert.equal(normalizeProviders(null), null);
  assert.equal(normalizeProviders("x"), null);
  assert.deepEqual(normalizeProviders({ itunes: "true" }), ALL_OFF);
  assert.deepEqual(normalizeProviders({ deezer: true }), { ...ALL_OFF, deezer: true });
});

test("sourceLabel follows the playing stream (unchanged behavior)", () => {
  assert.equal(
    sourceLabel({ kind: "preview", title: "Song", durationSec: 200, source: "iTunes" }),
    "30-second preview · courtesy of iTunes",
  );
  assert.equal(
    sourceLabel({ kind: "full", title: "Song", durationSec: 200, source: "SoundCloud" }),
    "SoundCloud upload · via SoundCloud",
  );
  assert.equal(
    sourceLabel({ kind: "full", title: "Big DJ Set", durationSec: 200, source: "Bandcamp" }),
    "DJ set / mix · via Bandcamp",
  );
});

test("wart copy: promise strings only when a provider is known on", () => {
  for (const p of [ALL_OFF, null, undefined]) {
    const c = providerCopy(p);
    assert.equal(c.audioOn, false);
    assert.equal(c.homeHero, "Tap any show for dates, venue, and tickets.");
    assert.equal(c.savedHeader, "Shows you saved. Tap one for dates, venue, and tickets.");
    assert.equal(c.savedEmpty, null);
    assert.equal(
      c.vlogCopy(true, "2027"),
      "Attendee vlogs from past editions — 2027 hasn't happened yet. Lineup and layout change year to year. Videos open on YouTube.",
    );
    assert.equal(
      c.vlogCopy(false, "2026"),
      "Attendee vlogs and recaps from this year's edition and past years. Videos open on YouTube.",
    );
    for (const s of [c.homeHero, c.savedHeader, c.vlogCopy(true, "2027")]) {
      assert.doesNotMatch(s, /sampler|Lineup Mix|plays right here/i);
      assert.doesNotMatch(s, NAMES);
    }
  }
  assert.equal(providerCopy(ALL_OFF).capability, "off");
  assert.equal(providerCopy(null).capability, "unknown");
  assert.equal(providerCopy(undefined).capability, "unknown");
  // Provider-on strings are today's strings verbatim (byte-identical UX).
  const on = providerCopy({ ...ALL_OFF, deezer: true });
  assert.equal(on.capability, "on");
  assert.equal(on.audioOn, true);
  assert.equal(
    on.homeHero,
    "Tap any show to hear a sampler — or the whole bill's Lineup Mix — before you buy.",
  );
  assert.equal(
    on.savedHeader,
    "Shows you saved. Tap one to hear its sampler or Lineup Mix again.",
  );
  assert.equal(
    on.savedEmpty,
    "Saved shows keep their sampler and Lineup Mix, so you can hear the bill again before you buy.",
  );
  assert.equal(
    on.vlogCopy(true, "2027"),
    "Attendee vlogs from past editions — 2027 hasn't happened yet. Lineup and layout change year to year. Videos open on YouTube; the music above plays right here.",
  );
  assert.equal(
    on.vlogCopy(false, "2026"),
    "Attendee vlogs and recaps from this year's edition and past years. Videos open on YouTube; the music above plays right here.",
  );
});

test("killedProviders: transitions and first-sighting only", () => {
  assert.deepEqual(killedProviders(null, ALL_OFF),
    ["itunes", "deezer", "soundcloud", "bandcamp"]);
  assert.deepEqual(killedProviders(ALL_OFF, ALL_OFF), []);
  assert.deepEqual(
    killedProviders({ ...ALL_OFF, itunes: true, deezer: true }, ALL_OFF),
    ["itunes", "deezer"],
  );
  assert.deepEqual(killedProviders(ALL_OFF, { ...ALL_OFF, itunes: true }), []);
  assert.deepEqual(killedProviders(ALL_OFF, null), []);
  assert.deepEqual(killedProviders(null, { ...ALL_OFF, itunes: true }),
    ["deezer", "soundcloud", "bandcamp"]);
});

test("listenMoreLinks fallback: actual artist search, never /artists", () => {
  const links = listenMoreLinks("Earth, Wind & Fire");
  assert.equal(links[0].href,
    "https://open.spotify.com/search/Earth%2C%20Wind%20%26%20Fire");
  assert.equal(links[1].href,
    "https://music.apple.com/us/search?term=Earth%2C%20Wind%20%26%20Fire");
  assert.ok(links.every((l) => !l.direct && !l.href.endsWith("/artists")));
});

test("listenMoreLinks direct profiles only when canonical + flagged", () => {
  const links = listenMoreLinks("Tyla", {
    spotify: { href: "https://open.spotify.com/artist/3SozjO3Lat463tQICI9LcE", direct: true },
    apple: { href: "https://music.apple.com/us/artist/tyla/1552925732", direct: true },
  });
  assert.equal(links[0].direct, true);
  assert.equal(links[1].direct, true);
  // Non-canonical or unflagged resolved hrefs fall back to search.
  const bad = listenMoreLinks("Tyla", {
    spotify: { href: "https://open.spotify.com/search/Tyla/artists", direct: true },
    apple: { href: "https://music.apple.com/us/artist/tyla/1552925732", direct: false },
  });
  assert.equal(bad[0].href, "https://open.spotify.com/search/Tyla");
  assert.equal(bad[1].href, "https://music.apple.com/us/search?term=Tyla");
  assert.ok(bad.every((l) => !l.direct));
});

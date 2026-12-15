// City-link pure module tests (zz-city-links-1850.md §8,
// AT-CITYLINK-01..07). Run: node --test src/encore-city-link.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  slugifyPlace,
  parseCityLink,
  canonicalCityPath,
  buildCityUrl,
  queryForSlug,
  matchCityCandidate,
} from "./encore-city-link.js";

const EV16 = "evAb3dEf7hJk1mNp5q"; // "ev" + 16 base62

test("AT-CITYLINK-01 slugifyPlace table", () => {
  const cases = [
    [{ city: "Phoenix", state: "AZ" }, "phoenix-az"],
    [{ city: "New York", state: "NY" }, "new-york-ny"],
    [{ city: "St. Louis", state: "MO" }, "st-louis-mo"],
    [{ city: "Saint Louis", state: "MO" }, "st-louis-mo"],
    [{ city: "Ft. Worth", state: "TX" }, "fort-worth-tx"],
    [{ city: "Fort Worth", state: "TX" }, "fort-worth-tx"],
    [{ city: "Mt. Vernon", state: "WA" }, "mount-vernon-wa"],
    [{ city: "San José", state: "CA" }, "san-jose-ca"],
    [{ city: "Winston-Salem", state: "NC" }, "winston-salem-nc"],
    [{ city: "Coeur d'Alene", state: "ID" }, "coeur-dalene-id"],
    [{ city: "Kansas City", state: "MO" }, "kansas-city-mo"],
    [{ city: "Kansas City", state: "KS" }, "kansas-city-ks"],
    [{ city: "Portland", state: "OR" }, "portland-or"],
    [{ city: "Portland", state: "ME" }, "portland-me"],
    [{ city: "Washington", state: "DC" }, "washington-dc"],
    [{ city: "Austin", state: "tx" }, "austin-tx"],
    [{ city: "  Austin  ", state: " TX " }, "austin-tx"],
  ];
  for (const [place, slug] of cases) assert.equal(slugifyPlace(place), slug, JSON.stringify(place));
  assert.notEqual(slugifyPlace({ city: "Kansas City", state: "MO" }),
    slugifyPlace({ city: "Kansas City", state: "KS" }));
  assert.notEqual(slugifyPlace({ city: "Portland", state: "OR" }),
    slugifyPlace({ city: "Portland", state: "ME" }));
});

test("AT-CITYLINK-02 slugifyPlace rejects", () => {
  const rejects = [
    { city: "Austin", state: null },
    { city: "Austin", state: "ZZ" },
    { city: "Austin", state: "" },
    { city: "Austin" },
    { city: "78701", state: "TX" },
    { city: "", state: "TX" },
    { city: "   ", state: "TX" },
    { city: null, state: "TX" },
    null, undefined, "Austin", 42,
    // 81-char slug: 26+26+24 letters + 2 hyphens + "-tx" = 81
    { city: `${"a".repeat(26)} ${"b".repeat(26)} ${"c".repeat(24)}`, state: "TX" },
    // token longer than 32 chars
    { city: "a".repeat(33), state: "TX" },
  ];
  for (const place of rejects) assert.equal(slugifyPlace(place), null, JSON.stringify(place));
});

test("AT-CITYLINK-03 parseCityLink kinds, duplicates, junk", () => {
  const cases = [
    ["", "absent", null],
    ["?utm_source=x", "absent", null],
    ["?city=", "absent", null],
    ["?city=%20%20", "absent", null],
    ["?city=austin-tx", "slug", "austin-tx"],
    ["city=austin-tx", "slug", "austin-tx"],
    ["?city=AUSTIN-TX", "slug", "austin-tx"],
    ["?city=%20austin-tx%20", "slug", "austin-tx"],
    ["?city=austin%2Dtx", "slug", "austin-tx"],
    // First occurrence wins, including empty/invalid over later valid.
    ["?city=austin-tx&city=dallas-tx", "slug", "austin-tx"],
    ["?city=&city=austin-tx", "absent", null],
    ["?city=bogus&city=austin-tx", "invalid", null],
    // Junk params ignored for routing, never surface in the result.
    ["?city=austin-tx&utm_source=x&lat=30.27&lng=-97.74&zip=78701&autoplay=1&play=1&t=9&track=2", "slug", "austin-tx"],
    ["?lat=30.27&lng=-97.74&autoplay=1", "absent", null],
  ];
  for (const [search, kind, slug] of cases) {
    assert.deepEqual(parseCityLink(search), { kind, slug, event: null }, search);
  }
  for (const bad of [null, undefined, 42, {}]) {
    assert.deepEqual(parseCityLink(bad), { kind: "absent", slug: null, event: null });
  }
  // Reversed event/city order parses the same.
  assert.deepEqual(parseCityLink(`?event=${EV16}&city=austin-tx`),
    { kind: "slug", slug: "austin-tx", event: EV16 });
});

test("AT-CITYLINK-04 parseCityLink invalids, no throw, no echo", () => {
  const invalids = [
    "?city=78701",
    "?city=austin",
    "?city=austin-zz",
    "?city=austin_tx",
    "?city=austin+tx",
    "?city=austin%20tx",
    `?city=${"a".repeat(500)}-tx`,
    "?city=<script>alert(1)</script>",
    "?city=-austin-tx",
    "?city=austin--tx",
    "?city=austin-tx-",
    `?city=${"a".repeat(33)}-tx`,
  ];
  for (const search of invalids) {
    const result = parseCityLink(search);
    assert.deepEqual(result, { kind: "invalid", slug: null, event: null }, search);
    assert.ok(!JSON.stringify(result).includes("script"), search);
  }
});

test("AT-CITYLINK-05 event preservation", () => {
  const cosmetic = `some-show--${EV16}`;
  assert.equal(parseCityLink(`?city=austin-tx&event=${cosmetic}`).event, cosmetic);
  assert.equal(parseCityLink(`?city=austin-tx&event=${EV16}`).event, EV16);
  // First event occurrence wins too.
  assert.equal(parseCityLink(`?city=austin-tx&event=${EV16}&event=bogus`).event, EV16);
  const malformed = [
    "evShort", `ev${"a".repeat(17)}`, `EV${"a".repeat(16)}`,
    `slug--ev${"a".repeat(15)}`, "<script>", "", "ev!!!!",
    `${"a".repeat(49)}--${EV16}`, // cosmetic slug over 48 chars
  ];
  for (const event of malformed) {
    assert.equal(parseCityLink(`?city=austin-tx&event=${encodeURIComponent(event)}`).event,
      null, event);
  }
  // Exactly 48 cosmetic chars is preserved.
  const at48 = `${"a".repeat(48)}--${EV16}`;
  assert.equal(parseCityLink(`?city=austin-tx&event=${at48}`).event, at48);
});

test("AT-CITYLINK-06 canonicalCityPath / buildCityUrl", () => {
  assert.equal(canonicalCityPath("austin-tx"), "/?city=austin-tx");
  assert.equal(canonicalCityPath("austin-tx", null), "/?city=austin-tx");
  assert.equal(canonicalCityPath("austin-tx", `some-show--${EV16}`),
    `/?city=austin-tx&event=some-show--${EV16}`);
  // Malformed event is omitted, never forwarded.
  assert.equal(canonicalCityPath("austin-tx", "bogus&admin=1"), "/?city=austin-tx");

  assert.equal(buildCityUrl("https://example.com", "austin-tx"),
    "https://example.com/?city=austin-tx");
  assert.equal(buildCityUrl("https://example.com/", "austin-tx"),
    "https://example.com/?city=austin-tx");
  assert.equal(buildCityUrl("http://localhost:5173", "phoenix-az"),
    "http://localhost:5173/?city=phoenix-az");
  for (const origin of ["", "example.com", "/relative", "javascript:alert(1)",
    "file:///etc", "https://user:pass@example.com", "https://example.com/path",
    null, undefined, 42]) {
    assert.equal(buildCityUrl(origin, "austin-tx"), null, String(origin));
  }
  assert.equal(buildCityUrl("https://example.com", "78701"), null);
  assert.equal(buildCityUrl("https://example.com", "austin-zz"), null);
});

test("AT-CITYLINK-07 queryForSlug + matchCityCandidate", () => {
  assert.equal(queryForSlug("austin-tx"), "austin, TX");
  assert.equal(queryForSlug("st-louis-mo"), "st louis, MO");
  assert.equal(queryForSlug("coeur-dalene-id"), "Coeur d'Alene, ID");
  assert.equal(queryForSlug("bogus"), "");
  assert.equal(queryForSlug("austin-zz"), "");

  const austinMN = { city: "Austin", state: "MN", label: "Austin, MN" };
  const austinTX = { city: "Austin", state: "TX", label: "Austin, TX" };
  // Exact match chosen even when not first.
  assert.equal(matchCityCandidate([austinMN, austinTX], "austin-tx"), austinTX);
  // Near-miss only -> null, never substituted.
  assert.equal(matchCityCandidate([austinMN], "austin-tx"), null);
  // Alias-folded match.
  const saintLouis = { city: "Saint Louis", state: "MO" };
  assert.equal(matchCityCandidate([saintLouis], "st-louis-mo"), saintLouis);
  const fortWorth = { city: "Ft. Worth", state: "TX" };
  assert.equal(matchCityCandidate([fortWorth], "fort-worth-tx"), fortWorth);
  // Empty / malformed inputs.
  assert.equal(matchCityCandidate([], "austin-tx"), null);
  assert.equal(matchCityCandidate(null, "austin-tx"), null);
  assert.equal(matchCityCandidate([null, { city: "Austin", state: null }], "austin-tx"), null);
  assert.equal(matchCityCandidate([austinTX], "bogus"), null);
});

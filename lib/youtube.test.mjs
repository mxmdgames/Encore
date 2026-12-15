// Safe-fetch residual tests: node --test lib/youtube.test.mjs
// (mock fetch, no network, fake key). The API key rides in the query,
// so an off-host redirect must never be fetched (default fetch would
// re-send the key to the target).
import { test } from "node:test";
import assert from "node:assert/strict";
import { getVlogs } from "./youtube.js";

const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
const redirectRes = (location) => ({ ok: false, status: 302,
  headers: { get: (h) => (h.toLowerCase() === "location" ? location : null) },
  body: { cancel: async () => {} }, json: async () => ({}) });
const ARGS = { festival: "Decadence", year: 2026, city: "Phoenix" };

test("safe-fetch residual: YouTube off-host redirect never fetched, key not leaked", async () => {
  const urls = [], inits = [];
  const fetchImpl = async (url, init) => { urls.push(String(url)); inits.push(init);
    return redirectRes("https://evil.example/youtube/v3/search"); };
  const r = await getVlogs(ARGS, { apiKey: "FAKE_KEY", fetchImpl });
  assert.deepEqual(r.videos, []);
  assert.deepEqual(r.warnings, ["youtube_unavailable"]);
  assert.equal(urls.length, 1); // evil target never fetched
  assert.match(urls[0], /^https:\/\/www\.googleapis\.com\/youtube\/v3\/search\?/);
  assert.ok(!urls.some((u) => u.includes("evil.example")));
  assert.equal(inits[0].redirect, "manual");
});

test("safe-fetch residual: YouTube same-host redirect followed, key not re-appended", async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url));
    if (urls.length === 1)
      return redirectRes("https://www.googleapis.com/youtube/v3/search?part=snippet");
    return jsonRes({ items: [] }); };
  const r = await getVlogs(ARGS, { apiKey: "FAKE_KEY", fetchImpl });
  assert.deepEqual(r.warnings, []);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes("key=FAKE_KEY"));
  assert.ok(!urls[1].includes("FAKE_KEY")); // Location query is authoritative
});

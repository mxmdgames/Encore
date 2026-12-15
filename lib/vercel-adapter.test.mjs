// Vercel adapter tests: node --test lib/vercel-adapter.test.mjs (no network;
// only routes that answer without an upstream call are exercised here).
import { test } from "node:test";
import assert from "node:assert/strict";
import prices from "../api/prices.js";
import source from "../api/source/[name].js";
import saved from "../api/saved.js";
import health from "../api/health.js";
import notFound from "../api/not-found.js";
import vlogs from "../api/vlogs.js";
import geocode from "../api/geocode.js";
import reverseGeocodeRoute from "../api/geocode/reverse.js";

async function call(handler, { method = "GET", url, body = "", query } = {}) {
  const req = {
    method, url, query,
    headers: { host: "encore.example", "content-type": "application/json" },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body); },
  };
  const res = {
    statusCode: null, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b ? b.toString() : ""; },
  };
  await handler(req, res);
  return { status: res.statusCode, headers: res.headers,
           json: res.body ? JSON.parse(res.body) : null };
}

test("prices: 200 honest null + cache/security headers pass through", async () => {
  const r = await call(prices, { url: "/api/prices?artist=A&city=Phoenix" });
  assert.equal(r.status, 200);
  assert.equal(r.json.price, null);
  assert.match(r.headers["cache-control"], /s-maxage=300/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
});

test("validation: missing required param -> 400 envelope", async () => {
  const r = await call(geocode, { url: "/api/geocode" });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "validation");
});

test("source: wired adapter degrades honest (200 down envelope, 60s negative cache, on upstream 403), unknown 404", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 403, ok: false, body: null, text: async () => "blocked" });
  try {
    const r = await call(source, { url: "/api/source/ticketmaster?city=Phoenix&state=AZ", query: { name: "ticketmaster" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers["cache-control"], "public, max-age=0, s-maxage=60");
    assert.equal(r.json.source, "Ticketmaster");
    assert.equal(r.json.status, "down");
    assert.deepEqual(r.json.events, []);
  } finally { globalThis.fetch = orig; }
  const bad = await call(source, { url: "/api/source/nope?city=Phoenix" }); // pathname fallback
  assert.equal(bad.status, 404);
});

test("saved: 501 on Vercel even if ENCORE_CACHE env var is set; PUT 501", async () => {
  process.env.ENCORE_CACHE = "not-a-kv-binding";
  try {
    const r = await call(saved, { url: "/api/saved" });
    assert.equal(r.status, 501);
  } finally { delete process.env.ENCORE_CACHE; }
  const put = await call(saved, { method: "PUT", url: "/api/saved", body: "{}" });
  assert.equal(put.status, 501);
});

test("method not allowed: POST prices -> 405 with Allow", async () => {
  const r = await call(prices, { method: "POST", url: "/api/prices?artist=A", body: "{}" });
  assert.equal(r.status, 405);
  assert.match(r.headers.allow, /GET/);
});

test("health: vercel runtime label, no cache binding", async () => {
  const r = await call(health, { url: "/api/health" });
  assert.equal(r.status, 200);
  assert.equal(r.json.runtime, "vercel-functions");
  assert.equal(r.json.cacheBinding, false);
});

test("not-found: JSON 404 envelope (rewrite target for /api misses)", async () => {
  const r = await call(notFound, { url: "/api/not-found" });
  assert.equal(r.status, 404);
  assert.equal(r.json.error.code, "not_found");
});

test("vlogs: no YOUTUBE_API_KEY -> degraded 200, never fabricated", async () => {
  delete process.env.YOUTUBE_API_KEY;
  const r = await call(vlogs, { url: "/api/vlogs?festival=Decadence&year=2025&city=Phoenix" });
  assert.equal(r.status, 200);
  assert.equal(r.json.coverage, "unconfigured");
  assert.deepEqual(r.json.videos, []);
});

test("geo-privacy step 5: reverse POST+body on Vercel; GET (cell in URL) is 405", async () => {
  const orig = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => (
      { lat: "33.45", lon: "-112.07", address: { city: "Phoenix", state: "Arizona" } }) };
  };
  try {
    const ok = await call(reverseGeocodeRoute, {
      method: "POST", url: "/api/geocode/reverse",
      body: JSON.stringify({ lat: 33.45, lng: -112.07 }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "private, no-store");
    assert.equal(ok.json.place.city, "Phoenix");
    const get = await call(reverseGeocodeRoute,
      { url: "/api/geocode/reverse?lat=33.45&lng=-112.07" });
    assert.equal(get.status, 405);
    assert.match(get.headers.allow, /POST/);
    assert.equal(get.headers["cache-control"], "no-store");
    const precise = await call(reverseGeocodeRoute, {
      method: "POST", url: "/api/geocode/reverse",
      body: JSON.stringify({ lat: 33.448376, lng: -112.074036 }),
    });
    assert.equal(precise.status, 400);
    assert.equal(calls, 1); // only the valid POST reached upstream
  } finally { globalThis.fetch = orig; }
});

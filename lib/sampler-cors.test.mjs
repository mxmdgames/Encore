// Sampler CORS + DJ-deck byte proxy tests (no network: fetch mocked).
import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet, onRequestOptions } from "../functions/api/sampler.js";
import { parseSoundcloudSound } from "./embeds.js";

const DJ_ORIGIN = "https://mxmdgames.github.io";
const BC_PAGE = "https://venna.bandcamp.com/track/prophet";
const BC_FILE = "https://t4.bcbits.com/stream/abc/mp3-128/123";

function bcHtml() {
  const data = {
    trackinfo: [{
      title_link: "/track/prophet", streaming: 1, duration: 200,
      title: "Prophet", file: { "mp3-128": BC_FILE },
    }],
  };
  return `<div data-tralbum="${JSON.stringify(data).replace(/"/g, "&quot;")}"></div>`;
}

function mockFetch() {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === BC_PAGE)
      return new Response(bcHtml(), { status: 200, headers: { "content-type": "text/html" } });
    if (u === BC_FILE)
      return new Response(new Uint8Array([0xff, 0xfb, 1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg", "content-length": "5" },
      });
    throw new Error(`unexpected fetch ${u}`);
  };
  return () => { globalThis.fetch = orig; };
}

test("preflight: 204 with wildcard CORS + cross-origin CORP", () => {
  const r = onRequestOptions();
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.match(r.headers.get("access-control-allow-methods"), /GET/);
  assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
});

test("search JSON carries CORS even when providers are off", async () => {
  const env = {
    ENCORE_ENABLE_SOUNDCLOUD_SCRAPE: "false",
    ENCORE_ENABLE_BANDCAMP_SCRAPE: "false",
  };
  const r = await onRequestGet({
    request: new Request("https://encoreroo.com/api/sampler?artist=Bonobo", {
      headers: { origin: DJ_ORIGIN },
    }),
    env,
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
  const body = await r.json();
  assert.deepEqual(body.tracks, []);
});

test("cross-origin stream fetch proxies bytes with CORS (no 302 to CDN)", async () => {
  const restore = mockFetch();
  try {
    const r = await onRequestGet({
      request: new Request(
        `https://encoreroo.com/api/sampler?stream=1&url=${encodeURIComponent(BC_PAGE)}`,
        { headers: { origin: DJ_ORIGIN } },
      ),
      env: {},
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.equal(r.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.match(r.headers.get("content-type"), /audio\/mpeg/);
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [0xff, 0xfb, 1, 2, 3]);
  } finally { restore(); }
});

test("no-Origin stream request keeps the cheap 302 (Encore audio element)", async () => {
  const restore = mockFetch();
  try {
    const r = await onRequestGet({
      request: new Request(
        `https://encoreroo.com/api/sampler?stream=1&url=${encodeURIComponent(BC_PAGE)}`,
      ),
      env: {},
    });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), BC_FILE);
  } finally { restore(); }
});

test("progressiveOnly refuses HLS-only SoundCloud sounds", () => {
  const hydration = JSON.stringify([
    { hydratable: "apiClient", data: { id: "cid" } },
    { hydratable: "sound", data: {
      title: "T", user: { username: "u" },
      media: { transcodings: [{
        snipped: false, duration: 1000,
        format: { protocol: "hls" },
        url: "https://api-v2.soundcloud.com/media/x/stream/hls",
      }] },
    } },
  ]);
  const html = `<script>window.__sc_hydration = ${hydration};</script>`;
  assert.equal(parseSoundcloudSound(html)?.streamType, "hls");
  assert.equal(parseSoundcloudSound(html, { progressiveOnly: true }), null);
});

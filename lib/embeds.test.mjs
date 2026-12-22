// Native-stream resolution tests (iOS autoplay fix): fixtures only,
// no network. Bandcamp data-tralbum + SoundCloud hydration parsing,
// transcoding choice (progressive > plain HLS > snipped preview;
// encrypted HLS never), stream-page URL guard, redirect host guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseStreamPageUrl,
  parseBandcampStream,
  parseSoundcloudSound,
  resolveNativeStream,
  streamRedirectUrl,
} from "./embeds.js";

const bcHtml = (trackinfo) =>
  `<div data-tralbum="${JSON.stringify({ trackinfo }).replace(/"/g, "&quot;")}"></div>`;

test("bandcamp: streaming track resolves mp3-128 + real duration", () => {
  const html = bcHtml([
    {
      title: "Prophet",
      title_link: "/track/prophet",
      streaming: 1,
      duration: 296.187,
      file: { "mp3-128": "https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&ts=9&t=x&token=y" },
    },
  ]);
  const r = parseBandcampStream(html, "https://venna.bandcamp.com/track/prophet");
  assert.equal(r.streamType, "mp3");
  assert.equal(r.kind, "full");
  assert.equal(r.durationSec, 296);
  assert.match(r.url, /^https:\/\/t4\.bcbits\.com\//);
});

test("bandcamp: album page picks slug entry; non-streaming stays embed-only", () => {
  const html = bcHtml([
    { title: "A", title_link: "/track/a", streaming: 1, duration: 10,
      file: { "mp3-128": "https://t4.bcbits.com/stream/a/mp3-128/1" } },
    { title: "B", title_link: "/track/b", streaming: 0, duration: 20,
      file: { "mp3-128": "https://t4.bcbits.com/stream/b/mp3-128/2" } },
  ]);
  assert.equal(
    parseBandcampStream(html, "https://x.bandcamp.com/track/b"),
    null,
  );
  assert.equal(
    parseBandcampStream(html, "https://x.bandcamp.com/track/a").title,
    "A",
  );
  // Off-allowlist stream host never resolves.
  const evil = bcHtml([
    { title: "A", title_link: "/track/a", streaming: 1, duration: 10,
      file: { "mp3-128": "https://evil.example/a.mp3" } },
  ]);
  assert.equal(parseBandcampStream(evil, "https://x.bandcamp.com/track/a"), null);
});

const scHtml = (transcodings, extra = {}) =>
  `<script>window.__sc_hydration = ${JSON.stringify([
    { hydratable: "apiClient", data: { id: "CID123" } },
    {
      hydratable: "sound",
      data: {
        title: "Song",
        user: { username: "Artist" },
        media: { transcodings },
        ...extra,
      },
    },
  ])};</script>`;
const tc = (protocol, snipped, duration = 252835) => ({
  url: `https://api-v2.soundcloud.com/media/soundcloud:tracks:1/uuid/${snipped ? "preview/" : ""}${protocol}`,
  preset: "mp3_1_0",
  duration,
  snipped,
  format: { protocol, mime_type: "audio/mpeg" },
});

test("soundcloud: progressive full wins; plain HLS full next", () => {
  const both = parseSoundcloudSound(scHtml([tc("hls", false), tc("progressive", false)]));
  assert.equal(both.streamType, "mp3");
  assert.equal(both.kind, "full");
  assert.equal(both.durationSec, 253);
  const hlsOnly = parseSoundcloudSound(scHtml([tc("hls", false)]));
  assert.equal(hlsOnly.streamType, "hls");
  assert.equal(hlsOnly.kind, "full");
});

test("soundcloud: snipped is an honest 30s preview, never full", () => {
  const r = parseSoundcloudSound(
    scHtml([tc("hls", true, 30000), tc("progressive", true, 30000)]),
  );
  assert.equal(r.kind, "preview");
  assert.equal(r.durationSec, 30);
  assert.equal(r.streamType, "mp3");
});

test("soundcloud: encrypted HLS only = no native stream (DRM untouched)", () => {
  const r = parseSoundcloudSound(
    scHtml([tc("cbc-encrypted-hls", false), tc("ctr-encrypted-hls", false)]),
  );
  assert.equal(r, null);
});

test("stream page guard: exact track shapes only", () => {
  assert.equal(
    parseStreamPageUrl("https://soundcloud.com/khruangbin/texas-sun").provider,
    "soundcloud",
  );
  assert.equal(
    parseStreamPageUrl("https://venna.bandcamp.com/track/prophet").provider,
    "bandcamp",
  );
  for (const bad of [
    "https://soundcloud.com/search/sounds",
    "https://soundcloud.com/khruangbin",
    "https://soundcloud.com/khruangbin/texas-sun/extra",
    "https://evil.example/track/prophet",
    "https://bandcamp.com/track/prophet",
    "http://venna.bandcamp.com/track/prophet",
    "https://venna.bandcamp.com/music",
    "javascript:alert(1)",
    "",
  ])
    assert.equal(parseStreamPageUrl(bad), null, bad);
});

test("resolveNativeStream: SC transcoding exchange + host allowlist", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("api-v2"))
      return {
        ok: true,
        json: async () => ({
          url: "https://playback.media-streaming.soundcloud.cloud/x/playlist.m3u8?expires=1",
        }),
      };
    return { ok: true, text: async () => scHtml([tc("hls", false)]) };
  };
  const r = await resolveNativeStream(
    "https://soundcloud.com/khruangbin/texas-sun",
    { fetchImpl },
  );
  assert.equal(r.streamType, "hls");
  assert.match(calls[1], /client_id=CID123/);

  const evilFetch = async (url) =>
    String(url).includes("api-v2")
      ? { ok: true, json: async () => ({ url: "https://evil.example/x.mp3" }) }
      : { ok: true, text: async () => scHtml([tc("progressive", false)]) };
  assert.equal(
    await resolveNativeStream("https://soundcloud.com/a/b", {
      fetchImpl: evilFetch,
    }),
    null,
  );
});

test("streamRedirectUrl is same-origin sampler shape", () => {
  assert.equal(
    streamRedirectUrl("https://venna.bandcamp.com/track/prophet"),
    "/api/sampler?stream=1&url=https%3A%2F%2Fvenna.bandcamp.com%2Ftrack%2Fprophet",
  );
});

test("one logical SC play votes once against the error breaker", async () => {
  let votes = 0;
  const fetchImpl = async () => ({ ok: false, status: 429, text: async () => "" });
  assert.equal(await resolveNativeStream("https://soundcloud.com/a/b", { fetchImpl, onUpstreamError: () => votes++ }), null);
  assert.equal(votes, 1);
});

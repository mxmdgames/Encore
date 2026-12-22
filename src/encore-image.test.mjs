import { test } from "node:test";
import assert from "node:assert/strict";
import { imageSrcSet } from "./encore-image.js";

test("mzstatic artwork gets size variants, large candidate kept", () => {
  const u = "https://is1-ssl.mzstatic.com/image/thumb/Music/abc/600x600bb.jpg";
  assert.equal(imageSrcSet(u, [96, 192, 600]),
    "https://is1-ssl.mzstatic.com/image/thumb/Music/abc/96x96bb.jpg 96w, " +
    "https://is1-ssl.mzstatic.com/image/thumb/Music/abc/192x192bb.jpg 192w, " +
    "https://is1-ssl.mzstatic.com/image/thumb/Music/abc/600x600bb.jpg 600w");
});

test("wikimedia thumbs get width variants", () => {
  const u = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Name.jpg/320px-Name.jpg";
  assert.equal(imageSrcSet(u, [160, 640]),
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Name.jpg/160px-Name.jpg 160w, " +
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Name.jpg/640px-Name.jpg 640w");
});

test("youtube thumbs get named variants", () => {
  assert.equal(imageSrcSet("https://i.ytimg.com/vi/abc123/hqdefault.jpg"),
    "https://i.ytimg.com/vi/abc123/mqdefault.jpg 320w, " +
    "https://i.ytimg.com/vi/abc123/hqdefault.jpg 480w, " +
    "https://i.ytimg.com/vi/abc123/sddefault.jpg 640w");
});

test("unknown hosts / junk stay untouched (null srcset)", () => {
  for (const u of [
    "https://images.example.com/photo.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/a/ab/Name.jpg", // original, no thumb segment
    "http://is1-ssl.mzstatic.com/x/600x600bb.jpg",
    "", null, undefined, 42,
  ]) assert.equal(imageSrcSet(u), null);
});

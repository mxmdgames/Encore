import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOURCE_BUCKETS, classifySourceBucket, validSourceBucket,
} from "./source-bucket.js";

test("buckets are the nine channels incl per-platform social", () => {
  assert.deepEqual(SOURCE_BUCKETS,
    ["organic", "youtube", "instagram", "tiktok", "facebook", "share", "email", "direct", "venue"]);
  for (const b of SOURCE_BUCKETS) assert.equal(validSourceBucket(b), b);
  for (const junk of ["", "google", "ORGANIC", null, 42, {}, "a".repeat(99)])
    assert.equal(validSourceBucket(junk), null);
});

test("explicit tags win; raw values never pass through", () => {
  assert.equal(classifySourceBucket({ search: "?utm_source=youtube" }), "youtube");
  assert.equal(classifySourceBucket({ search: "?utm_medium=email" }), "email");
  assert.equal(classifySourceBucket({ search: "?ref=venue" }), "venue");
  assert.equal(classifySourceBucket({ search: "?utm_source=some-random-blog" }), "direct");
  // In-app browser leak fix: UTM present, referrer stripped.
  assert.equal(classifySourceBucket({ search: "?utm_source=instagram&utm_medium=bio" }), "instagram");
  assert.equal(classifySourceBucket({ search: "?utm_source=tiktok&utm_medium=pinned" }), "tiktok");
  assert.equal(classifySourceBucket({ search: "?utm_source=facebook&utm_medium=post" }), "facebook");
  assert.equal(classifySourceBucket({ search: "?utm_source=ig" }), "instagram");
  assert.equal(classifySourceBucket({ search: "?utm_medium=social" }), "share");
  // Tag beats a contradictory referrer.
  assert.equal(classifySourceBucket({
    search: "?utm_source=youtube", referrer: "https://www.google.com/",
  }), "youtube");
});

test("referrer host classification", () => {
  const c = (referrer) => classifySourceBucket({ referrer });
  assert.equal(c("https://www.youtube.com/watch?v=x"), "youtube");
  assert.equal(c("https://youtu.be/x"), "youtube");
  assert.equal(c("https://www.google.com/search?q=phoenix+concerts"), "organic");
  assert.equal(c("https://duckduckgo.com/?q=x"), "organic");
  assert.equal(c("https://mail.google.com/mail/u/0/"), "email");
  assert.equal(c("https://www.reddit.com/r/phoenix/"), "share");
  assert.equal(c("https://www.instagram.com/encoreroo/"), "instagram");
  assert.equal(c("https://www.tiktok.com/@x"), "tiktok");
  assert.equal(c("https://m.facebook.com/profile.php?id=1"), "facebook");
  assert.equal(c("https://encoreroo.com/phoenix"), "direct");
  assert.equal(c("https://some-blog.example/post"), "direct");
  assert.equal(c("not a url"), "direct");
  assert.equal(c(""), "direct");
});

test("venue pages and share-link shape", () => {
  assert.equal(classifySourceBucket({ pathname: "/venue/rebel-lounge" }), "venue");
  assert.equal(classifySourceBucket({
    search: "?city=Phoenix&state=AZ&play=lineup&ev=Some+Show",
  }), "share");
  assert.equal(classifySourceBucket({ search: "?city=Phoenix&play=tonight" }), "share");
  // A plain city link with no play/event intent is not claimed as share.
  assert.equal(classifySourceBucket({ search: "?city=Phoenix" }), "direct");
  assert.equal(classifySourceBucket({}), "direct");
});

test("same-site SEO/share surface referrers attribute to that surface", () => {
  const hear = "?city=Phoenix&state=AZ&play=lineup&ev=Some+Show";
  // Guide Hear click: SEO funnel, not direct, not share.
  assert.equal(classifySourceBucket({
    referrer: "https://encoreroo.com/phoenix", search: hear }), "organic");
  assert.equal(classifySourceBucket({
    referrer: "https://encoreroo.com/venue/rebel-lounge", search: hear }),
    "venue");
  assert.equal(classifySourceBucket({
    referrer: "https://encoreroo.com/artist/phoenix/some-band",
    search: hear }), "share");
  // Plain same-site navigation stays direct.
  assert.equal(classifySourceBucket({
    referrer: "https://encoreroo.com/phoenix", search: "?city=Phoenix" }),
    "direct");
});

// Full-track priority: SC/BC full songs before iTunes previews,
// preview twins of full tracks dropped, stable within kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderFullFirst, sprinkleMix } from "./encore-track-order.js";

const t = (kind, title, artist = "A") => ({
  kind, title, artist,
  audioUrl: kind === "full" ? `/api/sampler?stream=1&url=${title}` : "https://audio.example/p.m4a",
  embedUrl: kind === "full" ? "https://w.soundcloud.com/player/?url=x" : null,
});
const embedOnly = (title, artist = "A") => ({
  kind: "full", title, artist, audioUrl: null,
  embedUrl: "https://w.soundcloud.com/player/?url=x", source: "SoundCloud",
});

test("full tracks first, stable order, preview twin dropped", () => {
  const out = orderFullFirst([
    t("preview", "Song One"), t("preview", "Song Two"),
    t("full", "Song Two"), t("full", "Deep Cut"), t("preview", "Song Three"),
  ]);
  assert.deepEqual(out.map((x) => `${x.kind}:${x.title}`), [
    "full:Song Two", "full:Deep Cut", "preview:Song One", "preview:Song Three",
  ]);
});

test("no full tracks = unchanged; same title different artist kept", () => {
  const previews = [t("preview", "X"), t("preview", "Y")];
  assert.deepEqual(orderFullFirst(previews), previews);
  const out = orderFullFirst([t("preview", "Home", "B"), t("full", "Home", "A")]);
  assert.equal(out.length, 2);
  assert.deepEqual(orderFullFirst([]), []);
});

const kinds = (out) => out.map((x) => (x.kind === "full" ? "F" : "P")).join("");
const pool = (f, p) => [
  ...Array.from({ length: f }, (_, i) => t("full", `F${i}`, `Full${i}`)),
  ...Array.from({ length: p }, (_, i) => t("preview", `P${i}`, `Prev${i}`)),
];
const maxPreviewRun = (out) =>
  Math.max(0, ...kinds(out).split("F").map((s) => s.length));

test("sprinkle: mixed ratios interleave, full leads, nobody dropped", () => {
  assert.equal(kinds(sprinkleMix(pool(2, 6))), "FPPPFPPP");
  assert.equal(kinds(sprinkleMix(pool(6, 2))), "FPFFFPFF");
  assert.equal(kinds(sprinkleMix(pool(3, 3))), "FPFPFP");
  assert.equal(kinds(sprinkleMix(pool(5, 1))), "FPFFFF");
  for (const [f, p] of [[2, 6], [6, 2], [1, 9], [9, 1], [4, 7], [7, 4]]) {
    const input = pool(f, p);
    const out = sprinkleMix(input);
    assert.equal(out.length, f + p);
    assert.deepEqual(new Set(out), new Set(input)); // permutation
    assert.equal(out[0].kind, "full");
    // Longest preview run is the minimum possible with a full lead.
    assert.equal(maxPreviewRun(out), Math.ceil(p / f));
  }
});

test("sprinkle: all-full and all-preview unchanged; within-kind order kept", () => {
  assert.deepEqual(sprinkleMix(pool(4, 0)), pool(4, 0));
  assert.deepEqual(sprinkleMix(pool(0, 4)), pool(0, 4));
  const out = sprinkleMix(pool(3, 3));
  assert.deepEqual(out.filter((x) => x.kind === "full").map((x) => x.title), ["F0", "F1", "F2"]);
  assert.deepEqual(out.filter((x) => x.kind !== "full").map((x) => x.title), ["P0", "P1", "P2"]);
});

test("sprinkle: preview-only artists survive cap pressure in a round", () => {
  // A round already trimmed to one track per artist (cap pressure):
  // sprinkling must keep every artist, preview-only included.
  const round = [
    t("preview", "A", "PrevA"), t("preview", "B", "PrevB"),
    t("full", "C", "FullC"), t("preview", "D", "PrevD"),
    t("preview", "E", "PrevE"), t("full", "F", "FullF"),
  ];
  const out = sprinkleMix(round);
  assert.deepEqual(
    new Set(out.map((x) => x.artist)),
    new Set(round.map((x) => x.artist)),
  );
  assert.equal(kinds(out), "FPPFPP");
});

test("embed-only SC full: preview twin kept, native full leads, embed last", () => {
  const out = orderFullFirst([
    t("preview", "Texas Sun"), embedOnly("Texas Sun"),
    t("full", "Time (You and I)"), t("preview", "Maria"),
  ]);
  assert.deepEqual(out.map((x) => `${x.kind}:${x.title}:${x.audioUrl ? "native" : "embed"}`), [
    "full:Time (You and I):native", "preview:Texas Sun:native",
    "preview:Maria:native", "full:Texas Sun:embed",
  ]);
});

test("embed-only SC full with no native full: previews lead, nobody dropped", () => {
  const out = orderFullFirst([embedOnly("Drift"), t("preview", "Kiara"), embedOnly("Cycles")]);
  assert.deepEqual(out.map((x) => x.title), ["Kiara", "Drift", "Cycles"]);
  const mix = sprinkleMix([embedOnly("Drift"), t("preview", "Kiara")]);
  assert.deepEqual(mix.map((x) => x.title), ["Kiara", "Drift"]);
});

test("sprinkle: embed-only fulls are not anchors, permutation preserved", () => {
  const input = [t("full", "Native", "N"), embedOnly("Embed", "E"), t("preview", "Prev", "P")];
  const out = sprinkleMix(input);
  assert.equal(out[0].title, "Native");
  assert.deepEqual(new Set(out), new Set(input));
});

test("non-Latin and live-qualifier titles are not false twins", () => {
  const out = orderFullFirst([
    t("full", "桜"), t("preview", "海"), t("full", "Song (Live)"), t("preview", "Song"),
  ]);
  assert.equal(out.length, 4);
});

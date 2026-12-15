// Full-track priority: SC/BC full songs before iTunes previews,
// preview twins of full tracks dropped, stable within kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderFullFirst } from "./encore-track-order.js";

const t = (kind, title, artist = "A") => ({ kind, title, artist });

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

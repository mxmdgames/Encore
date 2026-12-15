// Email updates: validation, dedupe merge, store round-trip with a
// fake Upstash REST endpoint, unsubscribe by token.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeSubscriptions,
  normalizeEmail,
  sha256Hex,
  subscribe,
  unsubscribe,
  updatesStore,
  validateSubscribe,
} from "./updates.js";

test("normalizeEmail trims/lowercases, rejects junk", () => {
  assert.equal(normalizeEmail("  Fan@Example.COM "), "fan@example.com");
  assert.equal(normalizeEmail("nope"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail(42), null);
});

test("validateSubscribe scopes artist/venue/both with city context", () => {
  const both = validateSubscribe({
    email: "fan@example.com", scope: "both",
    artist: "Khruangbin", venue: "The Van Buren",
    city: "Phoenix", state: "az",
  });
  assert.equal(both.email, "fan@example.com");
  assert.deepEqual(both.subscriptions, [
    { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
    { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
  ]);
  assert.ok(validateSubscribe({ email: "fan@example.com", scope: "artist" }).error);
  assert.ok(validateSubscribe({ email: "bad", scope: "both", artist: "x", venue: "y" }).error);
  assert.ok(validateSubscribe({ email: "fan@example.com", scope: "everything" }).error);
});

test("mergeSubscriptions dedupes by kind+name+city", () => {
  const rec = { subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ", addedAt: "t0" }] };
  const merged = mergeSubscriptions(rec, [
    { kind: "artist", name: "khruangbin", city: "Phoenix", state: "AZ" },
    { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
  ], "t1");
  assert.equal(merged.subscriptions.length, 2);
  assert.equal(merged.updatedAt, "t1");
});

test("updatesStore needs both url and token, either naming", () => {
  assert.equal(updatesStore({}), null);
  assert.equal(updatesStore({ KV_REST_API_URL: "https://x" }), null);
  assert.deepEqual(
    updatesStore({ KV_REST_API_URL: "https://x/", KV_REST_API_TOKEN: "t" }),
    { url: "https://x", token: "t" },
  );
});

function fakeRedis() {
  const map = new Map();
  const fetchImpl = async (_url, opts) => {
    const [cmd, ...args] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "GET") result = map.get(args[0]) ?? null;
    if (cmd === "SET") { map.set(args[0], args[1]); result = "OK"; }
    if (cmd === "DEL") { result = args.filter((k) => map.delete(k)).length; }
    return { ok: true, json: async () => ({ result }) };
  };
  return { map, fetchImpl };
}

test("subscribe stores pending record, merges on repeat, unsubscribe deletes", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  const first = await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  assert.deepEqual(first, { created: true, count: 1 });
  const second = await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [
      { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
      { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
    ],
  }, fetchImpl);
  assert.deepEqual(second, { created: false, count: 2 });

  const record = JSON.parse([...map.values()].find((v) => v.startsWith("{")));
  assert.equal(record.status, "pending");
  assert.equal(record.email, "fan@example.com");
  assert.ok(record.tokenHash && !record.token);

  // Wrong token removes nothing; the stored tokenHash is not a token.
  assert.deepEqual(await unsubscribe(store, "f".repeat(48), fetchImpl), { removed: false });
  assert.deepEqual(await unsubscribe(store, record.tokenHash, fetchImpl), { removed: false });
  assert.equal(map.size, 2);
});

test("unsubscribe with the issued token deletes record + index", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  // Simulate the digest cron rotating in a fresh token before sending.
  const token = "a".repeat(48);
  const emailHash = await sha256Hex("fan@example.com");
  map.set(`encore:updates:tok:${await sha256Hex(token)}`, emailHash);
  assert.deepEqual(await unsubscribe(store, token, fetchImpl), { removed: true });
  assert.equal(map.has(`encore:updates:sub:${emailHash}`), false);
});

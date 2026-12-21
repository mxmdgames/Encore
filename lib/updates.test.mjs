// Email updates: validation, dedupe merge, store round-trip with a
// fake Upstash REST endpoint, unsubscribe by token.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confirmSubscription,
  mergeSubscriptions,
  normalizeEmail,
  prepareToken,
  commitConfirmToken,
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

test("subscribe stores pending record + pendingSubs, merges on repeat, unsubscribe deletes", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  const first = await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  assert.deepEqual(first, { created: true }); // no count oracle
  const second = await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [
      { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
      { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
    ],
  }, fetchImpl);
  assert.deepEqual(second, { created: false });

  const record = JSON.parse([...map.values()].find((v) => v.startsWith("{")));
  assert.equal(record.status, "pending");
  assert.equal(record.email, "fan@example.com");
  assert.ok(record.tokenHash && !record.token);
  // Double opt-in: nothing is a confirmed subscription yet.
  assert.deepEqual(record.subscriptions, []);
  assert.equal(record.pendingSubs.length, 2);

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

test("validateSubscribe strips control chars (CR/LF header injection)", () => {
  const v = validateSubscribe({
    email: "fan@example.com", scope: "both",
    artist: "Evil\r\nBcc: victim@example.com",
    venue: "Club\u0000\u001fX", city: "Phoenix\r\nInjected: 1", state: "AZ",
  });
  for (const sub of v.subscriptions) {
    assert.ok(!/[\u0000-\u001f\u007f]/.test(sub.name), sub.name);
    assert.ok(!/[\u0000-\u001f\u007f]/.test(sub.city), sub.city);
  }
  assert.equal(normalizeEmail("a\r\nb@example.com"), null);
});

test("confirm activates + merges pendingSubs; token is single-use", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  const emailHash = await sha256Hex("fan@example.com");
  const record = JSON.parse(map.get(`encore:updates:sub:${emailHash}`));
  const prepared = await prepareToken();
  assert.equal(prepared.token.length, 48); // 192-bit
  await commitConfirmToken(store, emailHash, record, prepared, fetchImpl);
  map.set(`encore:updates:sub:${emailHash}`, JSON.stringify(record));
  // Unsubscribe token cannot confirm and vice versa (separate indexes).
  assert.deepEqual(await confirmSubscription(store, "f".repeat(48), fetchImpl),
    { confirmed: false });
  const res = await confirmSubscription(store, prepared.token, fetchImpl);
  assert.equal(res.confirmed, true);
  assert.equal(res.emailHash, emailHash);
  assert.equal(res.newlyConfirmed, 1);
  const after = JSON.parse(map.get(`encore:updates:sub:${emailHash}`));
  assert.equal(after.status, "active");
  assert.equal(after.subscriptions.length, 1);
  assert.deepEqual(after.pendingSubs, []);
  // Newly confirmed subs are flagged for the immediate welcome
  // update until that send is confirmed.
  assert.deepEqual(after.welcomePending, ["artist:khruangbin:phoenix"]);
  assert.deepEqual(await confirmSubscription(store, prepared.token, fetchImpl),
    { confirmed: false }); // consumed
});

test("new subs for an ACTIVE record wait in pendingSubs until confirmed", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  const emailHash = await sha256Hex("fan@example.com");
  map.set(`encore:updates:sub:${emailHash}`, JSON.stringify({
    email: "fan@example.com", status: "active", createdAt: "t", updatedAt: "t",
    tokenHash: "x".repeat(64), pendingSubs: [],
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ", addedAt: "t" }],
  }));
  await subscribe(store, {
    email: "fan@example.com",
    subscriptions: [
      { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
      { kind: "venue", name: "Attacker Venue", city: "Phoenix", state: "AZ" },
    ],
  }, fetchImpl);
  const record = JSON.parse(map.get(`encore:updates:sub:${emailHash}`));
  assert.equal(record.status, "active");
  assert.equal(record.subscriptions.length, 1); // attacker sub NOT live
  assert.equal(record.pendingSubs.length, 1);
  assert.equal(record.pendingSubs[0].name, "Attacker Venue");
});

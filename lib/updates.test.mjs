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
  assert.equal(normalizeEmail("  Fan@Encore-Fans.ORG "), "fan@encore-fans.org");
  assert.equal(normalizeEmail("nope"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail(42), null);
});

test("validateSubscribe scopes artist/venue/both with city context", () => {
  const both = validateSubscribe({
    email: "fan@encore-fans.org", scope: "both",
    artist: "Khruangbin", venue: "The Van Buren",
    city: "Phoenix", state: "az",
  });
  assert.equal(both.email, "fan@encore-fans.org");
  assert.deepEqual(both.subscriptions, [
    { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
    { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
  ]);
  assert.ok(validateSubscribe({ email: "fan@encore-fans.org", scope: "artist" }).error);
  assert.ok(validateSubscribe({ email: "bad", scope: "both", artist: "x", venue: "y" }).error);
  assert.ok(validateSubscribe({ email: "fan@encore-fans.org", scope: "everything" }).error);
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
    email: "fan@encore-fans.org",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  assert.deepEqual(first, { created: true, changed: true });
  const second = await subscribe(store, {
    email: "fan@encore-fans.org",
    subscriptions: [
      { kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" },
      { kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" },
    ],
  }, fetchImpl);
  assert.deepEqual(second, { created: false, changed: true }); // new favorite

  const record = JSON.parse([...map.values()].find((v) => v.startsWith("{")));
  assert.equal(record.status, "pending");
  assert.equal(record.email, "fan@encore-fans.org");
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
    email: "fan@encore-fans.org",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  // Simulate the digest cron rotating in a fresh token before sending.
  const token = "a".repeat(48);
  const emailHash = await sha256Hex("fan@encore-fans.org");
  map.set(`encore:updates:tok:${await sha256Hex(token)}`, emailHash);
  assert.deepEqual(await unsubscribe(store, token, fetchImpl), { removed: true });
  assert.equal(map.has(`encore:updates:sub:${emailHash}`), false);
});

test("validateSubscribe strips control chars (CR/LF header injection)", () => {
  const v = validateSubscribe({
    email: "fan@encore-fans.org", scope: "both",
    artist: "Evil\r\nBcc: victim@encore-fans.org",
    venue: "Club\u0000\u001fX", city: "Phoenix\r\nInjected: 1", state: "AZ",
  });
  for (const sub of v.subscriptions) {
    assert.ok(!/[\u0000-\u001f\u007f]/.test(sub.name), sub.name);
    assert.ok(!/[\u0000-\u001f\u007f]/.test(sub.city), sub.city);
  }
  assert.equal(normalizeEmail("a\r\nb@encore-fans.org"), null);
});

test("confirm activates + merges pendingSubs; token is single-use", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  await subscribe(store, {
    email: "fan@encore-fans.org",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }],
  }, fetchImpl);
  const emailHash = await sha256Hex("fan@encore-fans.org");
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
  const emailHash = await sha256Hex("fan@encore-fans.org");
  map.set(`encore:updates:sub:${emailHash}`, JSON.stringify({
    email: "fan@encore-fans.org", status: "active", createdAt: "t", updatedAt: "t",
    tokenHash: "x".repeat(64), pendingSubs: [],
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ", addedAt: "t" }],
  }));
  await subscribe(store, {
    email: "fan@encore-fans.org",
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

// --- 2026-12-21 email fix batch ---

test("normalizeEmail strict syntax; reserved refused at signup", async () => {
  const { isReservedEmail, isUndeliverableEmail } = await import("./updates.js");
  // Valid shapes still pass.
  for (const ok of ["fan@encore-fans.org", "first.last+tag@sub.domain.co.uk",
    "a_b-c@x-y.io", "fan123@mail-server.example-fans.com"])
    assert.equal(normalizeEmail(ok), ok, ok);
  // Resend-rejected shapes the old loose regex stored.
  for (const bad of ["a..b@encore-fans.org", ".a@encore-fans.org",
    "a.@encore-fans.org", "a@b..com", "a@under_score.com",
    "a@-bad.com", "a@bad-.com", "a@domain.123", "a@domain.c",
    "a@@encore-fans.org", "a b@encore-fans.org", "a@.com"])
    assert.equal(normalizeEmail(bad), null, bad);
  // Reserved domains normalize (legacy records addressable)
  // but signup refuses them with a helpful error.
  assert.equal(normalizeEmail("probe@example.com"), "probe@example.com");
  assert.equal(isReservedEmail("probe@example.com"), true);
  assert.equal(isReservedEmail("probe@sub.example.org"), true);
  assert.equal(isReservedEmail("probe@example.net"), true);
  assert.equal(isReservedEmail("fan@encore-fans.org"), false);
  assert.equal(isUndeliverableEmail("probe@example.com"), true);
  assert.equal(isUndeliverableEmail("a..b@encore-fans.org"), true);
  const v = validateSubscribe({ email: "probe@example.com",
    scope: "artist", artist: "Khruangbin", city: "Phoenix", state: "AZ" });
  assert.match(v.error, /can't receive mail/);
  assert.match(validateSubscribe({ email: "a..b@encore-fans.org",
    scope: "artist", artist: "x" }).error, /valid email/);
});

test("changed pending set clears suppression, not attempt budget; unchanged clears neither", async () => {
  const store = { url: "https://fake", token: "t" };
  const { map, fetchImpl } = fakeRedis();
  const emailHash = await sha256Hex("fan@encore-fans.org");
  map.set(`encore:updates:sub:${emailHash}`, JSON.stringify({
    email: "fan@encore-fans.org", status: "pending",
    createdAt: "t", updatedAt: "t", tokenHash: "x".repeat(64),
    subscriptions: [], confirmAttempts: 3, confirmFailures: 1,
    confirmSuppressedAt: "2026-12-21T00:00:00Z",
    pendingSubs: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ", addedAt: "t" }],
  }));
  // Unchanged replay: suppression and attempts stand.
  await subscribe(store, { email: "fan@encore-fans.org",
    subscriptions: [{ kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ" }] }, fetchImpl);
  let record = JSON.parse(map.get(`encore:updates:sub:${emailHash}`));
  assert.ok(record.confirmSuppressedAt);
  assert.equal(record.confirmAttempts, 3);
  // Changed set: cleared.
  await subscribe(store, { email: "fan@encore-fans.org",
    subscriptions: [{ kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" }] }, fetchImpl);
  record = JSON.parse(map.get(`encore:updates:sub:${emailHash}`));
  assert.equal(record.confirmSuppressedAt, undefined);
  // Attempt budget does NOT refill on unauthenticated change
  // (review 2026-12-21); it refills once per 7 days only.
  assert.equal(record.confirmAttempts, 3);
  assert.ok(record.confirmAttemptsResetAt);
  assert.equal(record.pendingSubs.length, 2);
});

test("pending expiry: 30-day boundary, active confirmed subs preserved", async () => {
  const { expirePending, pendingExpired, PENDING_EXPIRY_MS } =
    await import("./updates.js");
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const mk = (over = {}) => ({
    status: "pending", createdAt: new Date(t0).toISOString(),
    pendingUpdatedAt: new Date(t0).toISOString(), subscriptions: [],
    pendingSubs: [{ kind: "artist", name: "X", city: "Phoenix" }], ...over,
  });
  assert.equal(pendingExpired(mk(), t0 + PENDING_EXPIRY_MS - 1), false);
  assert.equal(pendingExpired(mk(), t0 + PENDING_EXPIRY_MS), true);
  const active = mk({ status: "active",
    subscriptions: [{ kind: "venue", name: "V", city: "Phoenix" }] });
  assert.equal(expirePending(active, t0 + PENDING_EXPIRY_MS), true);
  assert.deepEqual(active.pendingSubs, []);
  assert.equal(active.subscriptions.length, 1); // confirmed preserved
  assert.ok(active.pendingExpiredAt);
  const fresh = mk();
  assert.equal(expirePending(fresh, t0 + 1000), false);
  assert.equal(fresh.pendingSubs.length, 1);
});

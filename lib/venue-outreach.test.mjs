import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OUTREACH_AUDIT_KEY, OUTREACH_DAILY_CAP, OUTREACH_RECIPIENTS,
  composeOutreach, handleAdminOutreach, listOutreachOptOuts,
  optOutToken, recordOutreachOptOut,
} from "./venue-outreach.js";
import { handleAdminQueue } from "./admin-stats.js";

const NOW = Date.parse("2026-12-21T18:00:00Z"); // 11 AM Phoenix
const TOKEN = "test-admin-token-0123456789abcdef";
const ENV = {
  ENCORE_ADMIN_TOKEN: TOKEN,
  RESEND_API_KEY: "re_testkey123456",
  UPSTASH_REDIS_REST_URL: "https://fake",
  UPSTASH_REDIS_REST_TOKEN: "fake",
};

function fakeAll() {
  const strings = new Map(), lists = new Map(), sent = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("api.resend.com")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ id: "re_123" }) };
    }
    const [cmd, key, ...rest] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "GET") result = strings.get(key) ?? null;
    else if (cmd === "SET") { strings.set(key, rest[0]); result = "OK"; }
    else if (cmd === "INCR") { result = (Number(strings.get(key)) || 0) + 1; strings.set(key, String(result)); }
    else if (cmd === "DECR") { result = (Number(strings.get(key)) || 0) - 1; strings.set(key, String(result)); }
    else if (cmd === "EXPIRE" || cmd === "LTRIM") result = 1;
    else if (cmd === "LPUSH") { const l = lists.get(key) ?? []; l.unshift(rest[0]); lists.set(key, l); result = l.length; }
    else if (cmd === "LRANGE") { const l = lists.get(key) ?? []; const end = Number(rest[1]) < 0 ? l.length : Number(rest[1]) + 1; result = l.slice(Number(rest[0]), end); }
    else if (cmd === "MGET") result = [key, ...rest].map((k) => strings.get(k) ?? null);
    else if (cmd === "TTL") result = 1800;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  return { fetchImpl, strings, lists, sent };
}
const req = (token) => new Request(
  "https://encoreroo.com/api/saved?updates=admin-outreach",
  { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} });
const call = (fake, opts = {}) => handleAdminOutreach({
  request: req("token" in opts ? opts.token : TOKEN),
  env: opts.env ?? ENV, fetchImpl: fake.fetchImpl, nowMs: NOW,
  body: opts.body ?? { recipientId: "yucca-tap-room" },
});

test("uniform 401 unauthenticated, nothing sent", async () => {
  const fake = fakeAll();
  for (const token of [undefined, "wrong-admin-token-0123456789abcde"])
    assert.equal((await call(fake, { token })).status, 401);
  assert.equal(fake.sent.length, 0);
});

test("allowlist only: arbitrary recipient/body refused", async () => {
  const fake = fakeAll();
  const res = await call(fake, { body: { recipientId: "evil", to: "x@y.z", text: "spam" } });
  assert.equal(res.status, 400);
  assert.equal(fake.sent.length, 0);
});

test("send: server copy, opt-out link, audit, duplicate refused", async () => {
  const fake = fakeAll();
  const res = await call(fake);
  assert.equal(res.status, 200);
  assert.equal(fake.sent.length, 1);
  assert.deepEqual(fake.sent[0].to, [OUTREACH_RECIPIENTS["yucca-tap-room"].email]);
  assert.match(fake.sent[0].text, /outreach-optout/);
  assert.match(fake.sent[0].text, /Reply no/);
  assert.equal(fake.sent[0].reply_to, "hello@encoreroo.com");
  assert.deepEqual(fake.sent[0].tags, [
    { name: "kind", value: "venue-outreach" },
    { name: "recipient", value: "yucca-tap-room" },
  ]);
  assert.ok(!JSON.stringify(fake.sent[0]).includes(ENV.RESEND_API_KEY));
  assert.equal(fake.lists.get("encore:outreach:audit").length, 1);
  assert.equal((await call(fake)).status, 409); // already sent
  assert.equal(fake.sent.length, 1);
});

test("daily cap 5 and kill switch", async () => {
  const fake = fakeAll();
  fake.strings.set("encore:outreach:day:2026-12-21", "5");
  assert.equal((await call(fake)).status, 429);
  assert.equal((await call(fakeAll(), { env: { ...ENV, ENCORE_OUTREACH: "off" } })).status, 503);
});

test("opt-out signed token suppresses future sends", async () => {
  const fake = fakeAll();
  const store = { url: "https://fake", token: "fake" };
  const token = await optOutToken(ENV, "time-out-lounge");
  assert.equal(await recordOutreachOptOut({ env: ENV, store, fetchImpl: fake.fetchImpl, id: "time-out-lounge", token: "bad" }), false);
  assert.equal(await recordOutreachOptOut({ env: ENV, store, fetchImpl: fake.fetchImpl, id: "time-out-lounge", token }), true);
  assert.equal((await call(fake, { body: { recipientId: "time-out-lounge" } })).status, 409);
  assert.equal(fake.sent.length, 0);
});

test("compose: no em dashes, tagline, personalized", () => {
  for (const r of Object.values(OUTREACH_RECIPIENTS)) {
    const m = composeOutreach(r, "https://encoreroo.com/optout");
    assert.ok(!m.text.includes("—") && !m.subject.includes("—"));
    assert.match(m.text, /Music by the people for the people/);
  }
});

// --- admin queue outreach block (GET ?updates=admin-queue) ---
const queueReq = (token) => new Request(
  "https://encoreroo.com/api/saved?updates=admin-queue",
  { headers: token ? { authorization: `Bearer ${token}` } : {} });
const callQueue = (fake, { env = ENV, token = TOKEN } = {}) =>
  handleAdminQueue({ request: queueReq(token), env,
    fetchImpl: fake.fetchImpl, nowMs: NOW });

test("listOutreachOptOuts: one batched pass, allowlist order", async () => {
  const fake = fakeAll();
  const store = { url: "https://fake", token: "fake" };
  assert.deepEqual(await listOutreachOptOuts(store, fake.fetchImpl), []);
  fake.strings.set("encore:outreach:optout:zebulon", "2026-12-22T00:00:00.000Z");
  fake.strings.set("encore:outreach:optout:time-out-lounge", "2026-12-21T00:00:00.000Z");
  assert.deepEqual(await listOutreachOptOuts(store, fake.fetchImpl), [
    { recipientId: "time-out-lounge", venue: "Time Out Lounge", city: "Tempe" },
    { recipientId: "zebulon", venue: "Zebulon", city: "Los Angeles" },
  ]);
});

test("admin queue: outreach audit capped at 50, opt-outs, counts", async () => {
  const fake = fakeAll();
  // 60 stored audit rows, newest first (LPUSH order): 55 sent,
  // 3 failed, 2 opted_out. Display caps at 50; counts.sent is
  // computed over the full stored list.
  const entries = Array.from({ length: 60 }, (_, i) => ({
    at: `2026-12-30T00:${String(59 - i).padStart(2, "0")}:00.000Z`,
    recipientId: "yucca-tap-room", venue: "Yucca Tap Room",
    outcome: i < 55 ? "sent" : i < 58 ? "failed" : "opted_out",
    ...(i < 55
      ? { status: 200, providerId: "re_123", dayCount: 1 }
      : i < 58 ? { status: 500, errorName: "internal_error" } : {}),
  }));
  fake.lists.set(OUTREACH_AUDIT_KEY, entries.map((e) => JSON.stringify(e)));
  fake.strings.set("encore:outreach:optout:time-out-lounge", "2026-12-21T00:00:00.000Z");
  fake.strings.set("encore:outreach:optout:zebulon", "2026-12-22T00:00:00.000Z");
  const res = await callQueue(fake);
  assert.equal(res.status, 200);
  const body = await res.json();
  // The rest of the queue is untouched by the new block.
  assert.equal(body.pendingCount, 0);
  assert.equal(body.doorReportsPendingCount, 0);
  assert.equal(body.outreach.audit.length, 50);
  assert.deepEqual(body.outreach.audit[0], entries[0]); // newest first, as stored
  assert.deepEqual(body.outreach.audit[49], entries[49]);
  assert.deepEqual(body.outreach.optOuts, [
    { recipientId: "time-out-lounge", venue: "Time Out Lounge", city: "Tempe" },
    { recipientId: "zebulon", venue: "Zebulon", city: "Los Angeles" },
  ]);
  assert.deepEqual(body.outreach.counts, {
    allowlist: Object.keys(OUTREACH_RECIPIENTS).length,
    sent: 55, optOutCount: 2, cap: OUTREACH_DAILY_CAP,
  });
});

test("admin queue: outreach reads degrade empty, queue still serves", async () => {
  const fake = fakeAll();
  const flaky = async (url, opts) => {
    const [cmd, key] = JSON.parse(opts.body);
    if (cmd === "MGET") throw new Error("store down");
    if (cmd === "LRANGE" && key === OUTREACH_AUDIT_KEY)
      throw new Error("store down");
    return fake.fetchImpl(url, opts);
  };
  const res = await handleAdminQueue({ request: queueReq(TOKEN), env: ENV,
    fetchImpl: flaky, nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.outreach, {
    audit: [], optOuts: [],
    counts: {
      allowlist: Object.keys(OUTREACH_RECIPIENTS).length,
      sent: 0, optOutCount: 0, cap: OUTREACH_DAILY_CAP,
    },
  });
});

test("admin queue: uniform 401 carries no outreach block", async () => {
  const fake = fakeAll();
  for (const token of [undefined, "wrong-admin-token-0123456789abcde"]) {
    const res = await handleAdminQueue({ request: queueReq(token), env: ENV,
      fetchImpl: fake.fetchImpl, nowMs: NOW });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(),
      { error: { code: "unauthorized", message: "Unauthorized" } });
  }
});

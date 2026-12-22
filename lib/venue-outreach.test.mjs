import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OUTREACH_RECIPIENTS, composeOutreach, handleAdminOutreach,
  optOutToken, recordOutreachOptOut,
} from "./venue-outreach.js";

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

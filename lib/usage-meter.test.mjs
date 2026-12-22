// Usage meter / SoundCloud circuit breaker tests. Fake Upstash
// REST via fetchImpl; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysToDay, composeUsageReport, countUsage, dayBasisFor,
  phoenixDay, readUsageDay, recordScError, runUsageReport,
  STATS_TTL_SEC, USAGE_TTL_SEC, scBreakerState, scDailyCap, usageDay,
  ticketClickTotals, weeklyIntentFromRaw,
} from "./usage-meter.js";

const NOW = Date.parse("2026-12-15T18:00:00Z");

function fakeRedis() {
  const hashes = new Map(), strings = new Map(), lists = new Map();
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com"))
      return { ok: true, json: async () => ({ id: "x" }) };
    const [cmd, key, ...rest] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "HINCRBY") {
      const h = hashes.get(key) ?? new Map(); hashes.set(key, h);
      result = (h.get(rest[0]) ?? 0) + Number(rest[1]);
      h.set(rest[0], result);
    } else if (cmd === "HGET") result = hashes.get(key)?.get(rest[0]) ?? null;
    else if (cmd === "HSETNX") {
      const h = hashes.get(key) ?? new Map(); hashes.set(key, h);
      result = h.has(rest[0]) ? 0 : (h.set(rest[0], rest[1]), 1);
    } else if (cmd === "HGETALL") {
      result = [...(hashes.get(key) ?? new Map())].flatMap(([k, v]) => [k, String(v)]);
    } else if (cmd === "GET") result = strings.get(key) ?? null;
    else if (cmd === "SET") {
      if (rest.includes("NX") && strings.has(key)) result = null;
      else { strings.set(key, rest[0]); result = "OK"; }
    } else if (cmd === "INCR") {
      result = (Number(strings.get(key)) || 0) + 1;
      strings.set(key, String(result));
    } else if (cmd === "DEL") { strings.delete(key); result = 1; }
    else if (cmd === "LPUSH") {
      const l = lists.get(key) ?? []; lists.set(key, l);
      l.unshift(rest[0]); result = l.length;
    } else if (cmd === "LTRIM") result = "OK";
    else if (cmd === "EXPIRE") result = 1;
    return { ok: true, json: async () => ({ result }) };
  };
  return { store: { url: "https://fake", token: "t" }, fetchImpl, lists };
}

test("cap defaults to 1400, env overrides, junk falls back", () => {
  assert.equal(scDailyCap({}), 1400);
  assert.equal(scDailyCap({ ENCORE_SC_DAILY_CAP: "25" }), 25);
  assert.equal(scDailyCap({ ENCORE_SC_DAILY_CAP: "nope" }), 1400);
});

test("forced low cap trips breaker, trip counted once", async () => {
  const { store, fetchImpl } = fakeRedis();
  const env = { ENCORE_SC_DAILY_CAP: "3" };
  await countUsage(store, { sc_streams: 2 }, { nowMs: NOW, fetchImpl });
  assert.equal((await scBreakerState(store, env, { nowMs: NOW, fetchImpl })).open, false);
  await countUsage(store, { sc_streams: 1 }, { nowMs: NOW, fetchImpl });
  const s1 = await scBreakerState(store, env, { nowMs: NOW, fetchImpl });
  assert.deepEqual([s1.open, s1.reason, s1.streams, s1.cap], [true, "cap", 3, 3]);
  await scBreakerState(store, env, { nowMs: NOW, fetchImpl });
  const day = await readUsageDay(store, usageDay(NOW), { fetchImpl });
  assert.equal(day.breaker_trips_cap, 1);
  // Next Phoenix day resets.
  const tomorrow = NOW + 86_400_000;
  assert.equal((await scBreakerState(store, env, { nowMs: tomorrow, fetchImpl })).open, false);
});

test("Phoenix calendar day: Monday evening stays Monday", () => {
  // 2026-12-22 00:53 UTC is Monday 2026-12-21 5:53 PM Phoenix:
  // the exact rollover Kim caught in the admin panel.
  assert.equal(phoenixDay(Date.parse("2026-12-22T00:53:00Z")), "2026-12-21");
  assert.equal(phoenixDay(Date.parse("2026-12-22T06:59:59Z")), "2026-12-21");
  assert.equal(phoenixDay(Date.parse("2026-12-22T07:00:00Z")), "2026-12-22");
  assert.equal(usageDay(Date.parse("2026-12-22T00:53:00Z")), "2026-12-21");
  // Arizona does not observe DST: July is still UTC-7 in Phoenix.
  assert.equal(phoenixDay(Date.parse("2026-07-01T06:30:00Z")), "2026-06-30");
  assert.equal(phoenixDay(Date.parse("2026-07-01T07:00:00Z")), "2026-07-01");
  assert.equal(addDaysToDay("2026-12-21", -1), "2026-12-20");
  assert.equal(addDaysToDay("2026-12-31", 1), "2027-01-01");
  assert.equal(dayBasisFor("2026-12-20"), "legacy-utc");
  assert.equal(dayBasisFor("2026-12-21"), "transition");
  assert.equal(dayBasisFor("2026-12-22"), "transition");
  assert.equal(dayBasisFor("2026-12-23"), "America/Phoenix");
});

test("repeated SC errors trip cooldown breaker, then recover", async () => {
  const { store, fetchImpl } = fakeRedis();
  for (let i = 0; i < 3; i++)
    await recordScError(store, { nowMs: NOW, fetchImpl });
  const s = await scBreakerState(store, {}, { nowMs: NOW, fetchImpl });
  assert.deepEqual([s.open, s.reason], [true, "errors"]);
  const later = NOW + 31 * 60_000;
  // Cooldown value is in the past -> closed (fake has no TTL).
  assert.equal((await scBreakerState(store, {}, { nowMs: later, fetchImpl })).open, false);
  const day = await readUsageDay(store, usageDay(NOW), { fetchImpl });
  assert.equal(day.sc_errors, 3);
  assert.equal(day.breaker_trips_errors, 1);
});

test("no store fails open everywhere", async () => {
  assert.equal((await scBreakerState(null, {})).open, false);
  assert.equal(await countUsage(null, { sc_streams: 1 }), false);
  assert.deepEqual(await recordScError(null), { tripped: false });
});

test("report composes aggregate numbers only", () => {
  const r = composeUsageReport("2026-12-14",
    { sc_streams: 700, breaker_trips_cap: 1, city_cache_hits: 9 },
    { cap: 1400, subscribers: 4 });
  assert.match(r.subject, /analytics/);
  assert.match(r.text, /America\/Phoenix/);
  assert.match(r.text, /50%/);
  assert.match(r.text, /Email subscribers: 4/);
});

test("click totals exclude source-attribution and bot fields", () => {
  const stats = { clicks_stubhub_detail: 10, clicks_dice_price_pill: 2,
    clicks_stubhub_detail_bot: 99, clicks_src_organic: 7,
    clicks_src_email: 5, browses: 100, detail_views: 40 };
  assert.deepEqual(ticketClickTotals(stats),
    { total: 12, detail: 10, bySeller: { stubhub: 10, dice: 2 } });
  const r = composeUsageReport("2026-12-21", {}, { cap: 1400, stats,
    weeklyIntent: weeklyIntentFromRaw([
      { clicks_dice_detail: 5, saves: 3, unsaves: 1,
        signups_confirmed: 2 },
      ...Array.from({ length: 6 }, () => ({})),
      { clicks_stubhub_detail: 10, clicks_src_organic: 10,
        saves: 1, unsaves: 5, signups_confirmed: 1 },
    ]) });
  assert.match(r.text, /Ticket clicks: 12/);
  assert.match(r.text, /CTR detail->click: 25\.0% \(10 detail-surface/);
  assert.match(r.text, /Weekly Intent Actions.*: 11 = 10 ticket clicks \+ 0 net saves \+ 1 confirmed/);
  assert.match(r.text, /Prior 7 days: 9 \(delta \+2, \+22\.2%\)/);
});

test("daily report dry-runs without env, sends with env, once per day", async () => {
  const { store, fetchImpl, lists } = fakeRedis();
  await countUsage(store, { sc_streams: 10 },
    { nowMs: NOW - 86_400_000, fetchImpl });
  const dry = await runUsageReport({ store, env: {}, fetchImpl, nowMs: NOW, subscribers: 2 });
  assert.equal(dry.usageReport, "dry-run");
  assert.equal(dry.usageScStreams, 10);
  assert.equal(lists.get("encore:usage:dryrun").length, 1);
  const again = await runUsageReport({ store, env: {}, fetchImpl, nowMs: NOW });
  assert.equal(again.usageReport, "already-reported");

  const f2 = fakeRedis();
  const sent = await runUsageReport({
    store: f2.store, fetchImpl: f2.fetchImpl, nowMs: NOW,
    env: { USAGE_REPORT_TO: "owner@example.com", RESEND_API_KEY: "k" },
  });
  assert.equal(sent.usageReport, "sent");
});

test("counter retention: usage matches stats at 400 days", async () => {
  assert.equal(USAGE_TTL_SEC, 400 * 24 * 3600);
  assert.equal(STATS_TTL_SEC, USAGE_TTL_SEC);
  const expires = [];
  const fetchImpl = async (url, opts) => {
    const [cmd, key, ...rest] = JSON.parse(opts.body);
    if (cmd === "EXPIRE") expires.push([key, Number(rest[0])]);
    return { ok: true, json: async () => ({ result: 1 }) };
  };
  await countUsage({ url: "https://fake", token: "t" },
    { sc_streams: 1 }, { nowMs: NOW, fetchImpl });
  assert.deepEqual(expires,
    [[`encore:usage:${usageDay(NOW)}`, 400 * 24 * 3600]]);
});

// Admin stats endpoint tests. Fake Upstash REST via fetchImpl;
// no network. Covers uniform-401 auth (unset / too-short /
// missing / wrong), aggregation with bot exclusion and enum
// parsing (vivid_seats), detail-only CTR, days clamp, and the
// pre-auth rate gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adminAuthorized, clampAdminStatsDays, handleAdminStats,
} from "./admin-stats.js";

const NOW = Date.parse("2026-12-21T15:00:00Z"); // 8 AM Phoenix, 2026-12-21
const TOKEN = "test-admin-token-0123456789abcdef"; // 33 chars, fake
const ENV = {
  ENCORE_ADMIN_TOKEN: TOKEN,
  UPSTASH_REDIS_REST_URL: "https://fake",
  UPSTASH_REDIS_REST_TOKEN: "t",
};

function fakeRedis() {
  const hashes = new Map(), strings = new Map();
  const fetchImpl = async (url, opts) => {
    const [cmd, key, ...rest] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "HGETALL")
      result = [...(hashes.get(key) ?? new Map())]
        .flatMap(([k, v]) => [k, String(v)]);
    else if (cmd === "INCR") {
      result = (Number(strings.get(key)) || 0) + 1;
      strings.set(key, String(result));
    } else if (cmd === "EXPIRE") result = 1;
    else if (cmd === "TTL") result = 1800;
    return { ok: true, json: async () => ({ result }) };
  };
  const seed = (key, fields) =>
    hashes.set(key, new Map(Object.entries(fields)));
  return { fetchImpl, seed, strings };
}

const req = ({ token, days, headers = {} } = {}) => new Request(
  `https://encoreroo.com/api/saved?updates=admin-stats${days !== undefined ? `&days=${days}` : ""}`,
  { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } },
);

const call = (fake, { env = ENV, ...rest } = {}) =>
  handleAdminStats({ request: req(rest), env, fetchImpl: fake.fetchImpl, nowMs: NOW });

test("uniform 401: unset, too-short, missing, and wrong token", async () => {
  const fake = fakeRedis();
  const cases = [
    // Unset in env: even presenting a token fails the same way.
    await call(fake, { env: { ...ENV, ENCORE_ADMIN_TOKEN: undefined }, token: TOKEN }),
    // Too short (<32) configured token: matching bearer still 401.
    await call(fake, { env: { ...ENV, ENCORE_ADMIN_TOKEN: "short-token" }, token: "short-token" }),
    // Missing header.
    await call(fake),
    // Wrong token (right length).
    await call(fake, { token: "wrong-admin-token-0123456789abcde" }),
    // Cron secret is not the admin token; never interchangeable.
    await call(fake, {
      env: { ...ENV, CRON_SECRET: "cron-secret-value-0123456789abcdef" },
      token: "cron-secret-value-0123456789abcdef",
    }),
  ];
  const bodies = [];
  for (const res of cases) {
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("vary"), "Authorization");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    bodies.push(await res.json());
  }
  // Identical body every time: no configuration oracle.
  for (const body of bodies)
    assert.deepEqual(body, { error: { code: "unauthorized", message: "Unauthorized" } });
});

test("configured token is trimmed; auth precedes days handling", async () => {
  const fake = fakeRedis();
  const env = { ...ENV, ENCORE_ADMIN_TOKEN: `  ${TOKEN}\n` };
  assert.equal((await adminAuthorized(req({ token: TOKEN }), env)).ok, true);
  // Unauthenticated + out-of-range days: 401, days never evaluated.
  assert.equal((await call(fake, { days: 999 })).status, 401);
  const res = await call(fake, { env, token: TOKEN });
  assert.equal(res.status, 200);
});

test("aggregation: bot exclusion, vivid_seats enum, detail-only CTR", async () => {
  const fake = fakeRedis();
  fake.seed("encore:stats:2026-12-21", {
    browses: 100, detail_views: 40, saves: 5, unsaves: 1,
    signups_submitted: 3, signups_confirmed: 2, unsubscribes: 0,
    shows_submitted: 0, door_reports_submitted: 0,
    clicks_vivid_seats_detail: 4,
    clicks_vivid_seats_price_pill: 2,
    clicks_stubhub_detail: 3,
    clicks_stubhub_detail_bot: 7,
    clicks_ticketmaster_email_bot: 1,
    // Not allowlisted: junk seller / junk surface / stray field
    // must not reach the response or inflate totals.
    clicks_evil_detail: 50,
    clicks_stubhub_evil: 50,
    stray_field: 50,
  });
  fake.seed("encore:usage:2026-12-21", {
    sc_streams: 700, sc_resolutions: 720, sc_errors: 2,
    breaker_trips_cap: 0, breaker_trips_errors: 1, breaker_fallbacks: 9,
    bandcamp_fulls: 30, itunes_previews: 12,
    city_cache_hits: 80, city_cache_misses: 20,
    breaker_cap_tripped: 1, // internal flag, not allowlisted
  });
  fake.seed("encore:stats:2026-12-20", {
    browses: 50, detail_views: 10, clicks_vivid_seats_detail: 1,
    clicks_stubhub_schedule_bot: 2,
  });
  fake.seed("encore:usage:2026-12-20", { sc_streams: 140 });

  const res = await call(fake, { token: TOKEN, days: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("vary"), "Authorization");
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  const text = await res.text();
  assert.ok(!text.includes("stray_field"));
  assert.ok(!text.includes("breaker_cap_tripped"));
  assert.ok(!text.includes("clicks_evil") && !text.includes("stubhub_evil"));
  const body = JSON.parse(text);

  assert.equal(body.ok, true);
  assert.equal(body.generatedAt, "2026-12-21T15:00:00.000Z");
  assert.equal(body.dayBasis, "America/Phoenix");
  assert.equal(body.timeZone, "America/Phoenix");
  assert.equal(body.todayDate, "2026-12-21");
  assert.equal(body.todayLabel, "Monday, December 21, 2026");
  assert.match(body.transitionNote, /legacy UTC/);
  assert.deepEqual(body.days.map((d) => d.basis),
    ["legacy-utc", "transition"]);
  assert.deepEqual(body.yesterday, body.days[0]);
  assert.equal(body.cap, 1400);
  assert.deepEqual(body.days.map((d) => d.day), ["2026-12-20", "2026-12-21"]);
  assert.deepEqual(body.today, body.days[1]);

  const today = body.today;
  assert.deepEqual(today.stats, {
    browses: 100, detail_views: 40, saves: 5, unsaves: 1,
    signups_submitted: 3, signups_confirmed: 2, unsubscribes: 0,
    shows_submitted: 0, door_reports_submitted: 0,
    email_sent: 0, email_failed: 0,
    email_confirm_sent: 0, email_confirm_not_due: 0,
    email_confirm_failed: 0, email_confirm_no_pending: 0,
    email_confirm_unconfigured: 0, email_confirm_threw: 0,
    email_confirm_suppressed: 0, email_confirm_expired: 0, email_failed_fetch: 0, email_failed_400: 0, email_failed_401: 0, email_failed_403: 0, email_failed_422: 0, email_failed_429: 0, email_failed_500: 0,
    clicks_total: 9, // bots and junk excluded
    clicks_bot_total: 8,
    clicks_by_seller: { vivid_seats: 6, stubhub: 3 },
    clicks_by_surface: { detail: 7, price_pill: 2 },
    sources: Object.fromEntries(
      ["organic", "youtube", "instagram", "tiktok", "facebook", "share", "email", "direct", "venue"].map(
        (b) => [b, {
          ticket_clicks: 0, browses: 0, detail_views: 0, saves: 0,
          unsaves: 0, signups_submitted: 0, net_saves: 0,
          intent_actions: 0,
        }])),
  });
  assert.deepEqual(today.usage, {
    sc_streams: 700, sc_resolutions: 720, sc_errors: 2,
    breaker_trips_cap: 0, breaker_trips_errors: 1, breaker_fallbacks: 9,
    bandcamp_fulls: 30, itunes_previews: 12,
    city_cache_hits: 80, city_cache_misses: 20,
  });
  // Detail clicks only (7) / detail views (40); price-pill clicks
  // must not inflate CTR. No plays_total anywhere.
  assert.deepEqual(today.derived, {
    ctr_detail_to_click_pct: 17.5, sc_cap_pct: 50,
    net_saves: 4, intent_actions: 9 + 4 + 2,
  });
  assert.ok(!("plays_total" in body.totals.derived));

  // Totals sum the days array; CTR recomputed from summed detail
  // clicks/views, cap pct averaged over the 2 days.
  assert.equal(body.totals.stats.browses, 150);
  assert.equal(body.totals.stats.clicks_total, 10);
  assert.equal(body.totals.stats.clicks_bot_total, 10);
  assert.deepEqual(body.totals.stats.clicks_by_seller,
    { vivid_seats: 7, stubhub: 3 });
  assert.deepEqual(body.totals.stats.clicks_by_surface,
    { detail: 8, price_pill: 2 });
  assert.equal(body.totals.usage.sc_streams, 840);
  assert.deepEqual(body.totals.derived, {
    ctr_detail_to_click_pct: 16, // 8 / 50
    sc_cap_pct: 30, // 840 / (1400 * 2)
    net_saves: 4, intent_actions: 10 + 4 + 2,
  });
  assert.ok(!("day" in body.totals));
});

test("Monday evening Phoenix does not roll to Tuesday", async () => {
  const fake = fakeRedis();
  fake.seed("encore:stats:2026-12-21", { browses: 11 });
  fake.seed("encore:stats:2026-12-22", { browses: 99 });
  // Monday 5:53 PM Phoenix = Tuesday 00:53 UTC.
  const res = await handleAdminStats({
    request: req({ token: TOKEN, days: 7 }), env: ENV,
    fetchImpl: fake.fetchImpl,
    nowMs: Date.parse("2026-12-22T00:53:00Z"),
  });
  const body = await res.json();
  assert.equal(body.todayDate, "2026-12-21");
  assert.equal(body.todayLabel, "Monday, December 21, 2026");
  assert.equal(body.today.day, "2026-12-21");
  assert.equal(body.today.stats.browses, 11);
  assert.equal(body.yesterday.day, "2026-12-20");
  assert.deepEqual(body.days.map((d) => d.day), [
    "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18",
    "2026-12-19", "2026-12-20", "2026-12-21",
  ]);
});

test("empty days are zeros with null CTR; cap env override applies", async () => {
  const fake = fakeRedis();
  const res = await call(fake, {
    env: { ...ENV, ENCORE_SC_DAILY_CAP: "100" }, token: TOKEN, days: 1,
  });
  const body = await res.json();
  assert.equal(body.cap, 100);
  assert.equal(body.days.length, 1);
  assert.equal(body.today.day, "2026-12-21");
  assert.equal(body.today.stats.browses, 0);
  assert.deepEqual(body.today.stats.clicks_by_seller, {});
  assert.deepEqual(body.today.derived,
    { ctr_detail_to_click_pct: null, sc_cap_pct: 0,
      net_saves: 0, intent_actions: 0 });
});

test("days clamp: default 7, floor 1, ceiling 14, junk defaults", async () => {
  assert.equal(clampAdminStatsDays(null), 7);
  assert.equal(clampAdminStatsDays(""), 7);
  assert.equal(clampAdminStatsDays("abc"), 7);
  assert.equal(clampAdminStatsDays("0"), 1);
  assert.equal(clampAdminStatsDays("-3"), 1);
  assert.equal(clampAdminStatsDays("3.9"), 3);
  assert.equal(clampAdminStatsDays("99"), 14);

  const fake = fakeRedis();
  for (const [days, len] of [[undefined, 7], [1, 1], [0, 1], [99, 14], ["abc", 7]]) {
    const res = await call(fake, { token: TOKEN, days });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.days.length, len);
    assert.equal(body.days[len - 1].day, "2026-12-21");
  }
  const week = await (await call(fake, { token: TOKEN })).json();
  assert.equal(week.days[0].day, "2026-12-15"); // oldest first
});

test("pre-auth rate gate: 429 past 120/hr, fail-closed on store error", async () => {
  const fake = fakeRedis();
  // No trusted platform IP in tests -> shared "unknown" bucket.
  fake.strings.set("encore:rl:win:admin-stats:ip:unknown", "120");
  const limited = await call(fake, { token: TOKEN });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "1800");
  assert.equal(limited.headers.get("vary"), "Authorization");
  assert.equal((await limited.json()).error.code, "rate_limited");
  // Gate runs before auth: wrong token is limited too, not 401.
  assert.equal((await call(fake, { token: "wrong-admin-token-0123456789abcde" })).status, 429);

  // Store error during the gate: fail closed, no stats served
  // even with the right token.
  const down = await handleAdminStats({
    request: req({ token: TOKEN }), env: ENV, nowMs: NOW,
    fetchImpl: async () => { throw new Error("store down"); },
  });
  assert.equal(down.status, 503);
  assert.equal((await down.json()).error.code, "store_unavailable");
});

test("authenticated but store unconfigured: 503, not fake zeros", async () => {
  const fake = fakeRedis();
  const env = { ENCORE_ADMIN_TOKEN: TOKEN };
  const res = await call(fake, { env, token: TOKEN });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, "store_unavailable");
  // Unauthenticated callers still just get the uniform 401.
  assert.equal((await call(fake, { env })).status, 401);
});

// --- admin-subscribers: fake records only, no real addresses ---
import { handleAdminSubscribers } from "./admin-stats.js";

function fakeSubRedis(records) {
  const strings = new Map();
  const fetchImpl = async (url, opts) => {
    const [cmd, key] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "SCAN")
      result = ["0", Object.keys(records)];
    else if (cmd === "GET")
      result = records[key] ?? null;
    else if (cmd === "INCR") {
      result = (Number(strings.get(key)) || 0) + 1;
      strings.set(key, String(result));
    } else if (cmd === "EXPIRE") result = 1;
    else if (cmd === "TTL") result = 1800;
    return { ok: true, json: async () => ({ result }) };
  };
  return { fetchImpl };
}

const subReq = (token) => new Request(
  "https://encoreroo.com/api/saved?updates=admin-subscribers",
  { headers: token ? { authorization: `Bearer ${token}` } : {} },
);

test("admin-subscribers: uniform 401 without/with wrong token", async () => {
  const fake = fakeSubRedis({});
  for (const token of [undefined, "wrong-admin-token-0123456789abcde"]) {
    const res = await handleAdminSubscribers(
      { request: subReq(token), env: ENV, fetchImpl: fake.fetchImpl, nowMs: NOW });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(await res.json(),
      { error: { code: "unauthorized", message: "Unauthorized" } });
  }
});

test("admin-subscribers: allowlist shape, active first, no token hashes", async () => {
  const fake = fakeSubRedis({
    "encore:updates:sub:aaa": JSON.stringify({
      email: "pending@example.com", status: "pending",
      createdAt: "2026-12-21T10:00:00Z", confirmSentAt: null,
      tokenHash: "secret-hash", confirmTokenHash: "secret2",
      subscriptions: [],
      pendingSubs: [{ kind: "artist", name: "Fake Artist", city: "Phoenix", state: "AZ" }],
    }),
    "encore:updates:sub:bbb": JSON.stringify({
      email: "active@example.com", status: "active",
      createdAt: "2026-12-20T10:00:00Z",
      confirmedAt: "2026-12-20T10:05:00Z",
      confirmSentAt: "2026-12-20T10:01:00Z",
      tokenHash: "secret-hash",
      subscriptions: [{ kind: "venue", name: "Fake Venue", city: "Phoenix", state: "AZ" }],
      pendingSubs: [{ kind: "artist", name: "Fake Two", city: "Tempe", state: "AZ" }],
    }),
    "encore:updates:sub:ccc": JSON.stringify({ status: "pending" }),
  });
  const res = await handleAdminSubscribers(
    { request: subReq(TOKEN), env: ENV, fetchImpl: fake.fetchImpl, nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.count, 2);
  assert.equal(body.active, 1);
  assert.equal(body.pending, 1);
  assert.equal(body.subscribers[0].email, "active@example.com");
  assert.equal(body.subscribers[0].favorites.length, 2);
  assert.equal(body.subscribers[0].favorites[0].confirmed, true);
  assert.equal(body.subscribers[0].favorites[1].confirmed, false);
  assert.equal(body.subscribers[1].status, "pending");
  assert.equal(body.subscribers[1].confirmSentAt, null);
  // Reserved-domain fixtures surface as suppressed/invalid in
  // the allowlist (2026-12-21), with health fields present.
  assert.equal(body.suppressed, 2);
  assert.equal(body.subscribers[1].suppressed, true);
  assert.equal(body.subscribers[1].confirmAttempts, 0);
  assert.equal(body.subscribers[1].confirmFailures, 0);
  assert.equal(body.subscribers[1].lastConfirmError, null);
  assert.equal(body.subscribers[0].confirmAttempts, 1); // legacy stamp
  assert.ok(!JSON.stringify(body).includes("secret-hash"));
  assert.ok(!JSON.stringify(body).includes("tokenHash"));
});

test("weeklyIntent: rolling 7 Phoenix days, components, prior, sources", async () => {
  const fake = fakeRedis();
  // NOW is 2026-12-21 Phoenix. Current window: 12-15..12-21.
  fake.seed("encore:stats:2026-12-21", {
    browses: 100, saves: 6, unsaves: 2, signups_confirmed: 3,
    unsubscribes: 1,
    clicks_stubhub_detail: 10, clicks_stubhub_detail_bot: 99,
    browses_src_organic: 40, browses_src_youtube: 20,
    browses_src_evil: 500, // junk bucket ignored
    clicks_src_organic: 4, clicks_src_youtube: 3, clicks_src_email: 3,
    saves_src_organic: 4, unsaves_src_organic: 1,
    signups_submitted_src_youtube: 2,
  });
  fake.seed("encore:stats:2026-12-15", {
    saves: 1, unsaves: 5, signups_confirmed: 1, // net floored per week
    clicks_dice_detail: 2,
  });
  // Prior window: 12-08..12-14.
  fake.seed("encore:stats:2026-12-14", {
    saves: 3, unsaves: 1, signups_confirmed: 2,
    clicks_dice_detail: 5, unsubscribes: 2,
  });
  // Even days=1 returns the full rolling-7 weeklyIntent.
  const res = await call(fake, { token: TOKEN, days: 1 });
  assert.equal(res.status, 200);
  const body = await res.json();
  const w = body.weeklyIntent;
  assert.equal(w.window_days, 7);
  assert.equal(w.from, "2026-12-15");
  assert.equal(w.to, "2026-12-21");
  assert.equal(w.ticket_clicks, 12); // bot 99 excluded
  assert.equal(w.saves, 7);
  assert.equal(w.unsaves, 7);
  assert.equal(w.net_saves, 0); // floored per week, not per day
  assert.equal(w.confirmed_signups, 4);
  assert.equal(w.unsubscribes, 1);
  assert.equal(w.total, 16);
  assert.equal(w.prior.from, "2026-12-08");
  assert.equal(w.prior.total, 5 + 2 + 2);
  assert.equal(w.delta, 7);
  assert.equal(w.sources.organic.browses, 40);
  assert.equal(w.sources.organic.ticket_clicks, 4);
  assert.equal(w.sources.organic.net_saves, 3);
  assert.equal(w.sources.organic.intent_actions, 7);
  assert.equal(w.sources.organic.browse_to_intent_pct, 17.5);
  assert.equal(w.sources.youtube.signups_submitted, 2);
  assert.equal(w.sources.email.ticket_clicks, 3);
  assert.equal(w.sources.venue.browses, 0);
  assert.deepEqual(Object.keys(w.sources).sort(),
    ["direct", "email", "facebook", "instagram", "organic", "share", "tiktok", "venue", "youtube"]);
  // Per-day shape carries unsubscribes + sources + daily intent.
  assert.equal(w.browses, 100);
  assert.equal(w.browse_to_intent_pct, 16);
  assert.equal(w.attributed_intent, 7 + 3 + 3); // organic+youtube+email
  assert.equal(w.unattributed_intent, 16 - 13);
  assert.equal(w.attribution_coverage_pct, 81.3);
  assert.equal(w.prior_partial, false);
  assert.equal(w.daily.length, 7);
  assert.equal(w.daily[6].day, "2026-12-21");
  assert.equal(w.component_delta.ticket_clicks, 12 - 5);
  assert.equal(body.today.stats.unsubscribes, 1);
  assert.equal(body.today.stats.sources.organic.browses, 40);
  assert.equal(body.today.derived.net_saves, 4);
  assert.equal(body.today.derived.intent_actions, 10 + 4 + 3);
  assert.deepEqual(body.counterRetentionDays, { stats: 400, usage: 400 });
});

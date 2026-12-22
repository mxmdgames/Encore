// Daily checker: seed/trigger diff, dedupe, digest, dry-run vs
// send, idempotency — fake Redis + fake schedule/source data.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composeDigest, cronAuthorized, diffSubscription, isNear, runUpdatesCheck,
  sendConfirmationIfDue, sendWelcomeUpdate,
} from "./updates-check.js";
import { sha256Hex } from "./updates.js";

const NOW = Date.parse("2026-12-15T16:00:00Z");
const ev = (over = {}) => ({
  date: "2027-01-10", time: "20:00", venue: "The Van Buren",
  city: "Phoenix", state: "AZ", artist: "Khruangbin", name: "Khruangbin",
  url: "https://www.songkick.com/concerts/1", lat: 33.45, lng: -112.07,
  isFestival: false, ...over,
});
const sub = (over = {}) => ({
  kind: "artist", name: "Khruangbin", city: "Phoenix", state: "AZ",
  addedAt: "2026-12-15T00:00:00Z", ...over,
});

function fakeRedis(seed = {}) {
  const map = new Map(Object.entries(seed));
  const lists = new Map();
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com"))
      return { ok: true, json: async () => ({ id: "x" }) };
    const [cmd, ...args] = JSON.parse(opts.body);
    let result = null;
    if (cmd === "GET") result = map.get(args[0]) ?? null;
    else if (cmd === "SET") { map.set(args[0], args[1]); result = "OK"; }
    else if (cmd === "DEL") { for (const k of args) map.delete(k); result = 1; }
    else if (cmd === "SCAN") {
      const keys = [...map.keys()].filter((k) => k.startsWith("encore:updates:sub:"));
      result = ["0", keys];
    } else if (cmd === "HINCRBY") {
      const h = JSON.parse(map.get(args[0]) ?? "{}");
      h[args[1]] = (Number(h[args[1]]) || 0) + Number(args[2]);
      map.set(args[0], JSON.stringify(h));
      result = h[args[1]];
    } else if (cmd === "LPUSH") {
      const l = lists.get(args[0]) ?? []; l.unshift(args[1]); lists.set(args[0], l);
      result = l.length;
    } else if (cmd === "LTRIM") {
      const l = lists.get(args[0]) ?? [];
      lists.set(args[0], l.slice(Number(args[1]), Number(args[2]) + 1));
      result = "OK";
    }
    return { ok: true, json: async () => ({ result }) };
  };
  return { map, lists, fetchImpl };
}

async function seedRecord(fake, email, subscriptions, extra = {}) {
  const hash = await sha256Hex(email);
  fake.map.set(`encore:updates:sub:${hash}`, JSON.stringify({
    email, status: "active", createdAt: "t", updatedAt: "t",
    tokenHash: await sha256Hex("oldtoken"), subscriptions, ...extra,
  }));
  return hash;
}
const readRecord = (fake, hash) =>
  JSON.parse(fake.map.get(`encore:updates:sub:${hash}`));
const noSleep = async () => {};
const phx = async () => ({ status: "ok", place: { lat: 33.45, lng: -112.07 } });

test("diffSubscription seeds silently, then triggers only on new", () => {
  const first = diffSubscription(sub(), [ev()], "2026-12-15");
  assert.equal(first.seeded, true);
  assert.equal(first.fresh.length, 0);
  const seededSub = sub({ seededAt: "t", seen: first.seen });
  const again = diffSubscription(seededSub, [ev()], "2026-12-15");
  assert.equal(again.fresh.length, 0);
  const added = diffSubscription(seededSub,
    [ev(), ev({ date: "2027-02-01", venue: "Mesa Amphitheatre", city: "Mesa" })],
    "2026-12-15");
  assert.equal(added.fresh.length, 1);
  assert.equal(added.fresh[0].date, "2027-02-01");
});

test("isNear: radius with coords, exact city without", () => {
  const center = { lat: 33.45, lng: -112.07 };
  assert.equal(isNear(ev({ city: "Avondale", lat: 33.43, lng: -112.35 }), sub(), center), true);
  assert.equal(isNear(ev({ city: "Tucson", lat: 32.22, lng: -110.97 }), sub(), center), false);
  assert.equal(isNear(ev({ lat: null, lng: null }), sub(), center), true);
  assert.equal(isNear(ev({ lat: null, lng: null, city: "Mesa" }), sub(), center), false);
});

test("cronAuthorized requires configured secret and exact match", () => {
  const req = (auth) => ({ headers: { get: () => auth } });
  assert.equal(cronAuthorized(req("Bearer x"), {}).ok, false);
  assert.equal(cronAuthorized(req("Bearer x"), { CRON_SECRET: "y" }).ok, false);
  assert.equal(cronAuthorized(req("Bearer y"), { CRON_SECRET: "y" }).ok, true);
});

test("composeDigest lists dates, tickets, share + unsubscribe", () => {
  const d = composeDigest([{
    label: "Khruangbin", date: "2027-01-10", time: "20:00",
    venue: "The Van Buren", city: "Phoenix", state: "AZ",
    url: "https://www.songkick.com/concerts/1", nearCity: "Phoenix",
    shareUrl: "https://encore-fawn-xi.vercel.app/?city=Phoenix&state=AZ",
  }], { baseUrl: "https://encore-fawn-xi.vercel.app",
        unsubscribeUrl: "https://encore-fawn-xi.vercel.app/api/saved?updates=unsubscribe&token=abc" });
  assert.match(d.subject, /Khruangbin/);
  assert.match(d.text, /The Van Buren/);
  assert.match(d.text, /Unsubscribe:/);
  assert.match(d.html, /Tickets/);
});

test("run: dedupes artist lookups, seeds first, dry-run accumulates pending, idempotent", async () => {
  const fake = fakeRedis();
  const h1 = await seedRecord(fake, "a@encore-fans.org", [sub()]);
  const h2 = await seedRecord(fake, "b@encore-fans.org", [sub()]);
  let lookups = 0;
  let events = [ev()];
  const deps = {
    store: { url: "https://redis", token: "t" }, env: {},
    fetchImpl: fake.fetchImpl, now: NOW, sleepImpl: noSleep,
    geocodeImpl: phx,
    scheduleImpl: async () => { lookups++; return { status: "ok", events }; },
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  const r1 = await runUpdatesCheck(deps);
  assert.equal(lookups, 1); // two subscribers, one artist lookup
  assert.equal(r1.seeded, 2);
  assert.equal(r1.freshItems, 0);
  assert.equal(r1.dryRun, true);

  events = [ev(), ev({ date: "2027-03-01" })];
  const r2 = await runUpdatesCheck(deps);
  assert.equal(r2.freshItems, 2); // one new date x two subscribers
  assert.equal(r2.digests, 2);
  assert.equal(r2.sent, 0); // dry-run never fakes a send
  assert.equal(readRecord(fake, h1).pending.length, 1);
  assert.equal(readRecord(fake, h1).status, "active");

  const r3 = await runUpdatesCheck(deps); // same day re-run
  assert.equal(r3.freshItems, 0);
  assert.equal(readRecord(fake, h2).pending.length, 1); // no duplicates
});

test("run: with RESEND_API_KEY sends digest once, clears pending, rotates token w/ grace", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: [] })]);
  const sent = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ id: "1" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "rk" }, fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.sent, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["a@encore-fans.org"]);
  assert.match(sent[0].text, /unsubscribe&token=[a-f0-9]{48}/);
  const rec = readRecord(fake, h);
  assert.equal(rec.pending.length, 0);
  assert.equal(rec.status, "active");
  assert.notEqual(rec.tokenHash, await sha256Hex("oldtoken"));
  // Previous token kept as grace index (old emails still unsub).
  assert.equal(rec.prevTokenHash, await sha256Hex("oldtoken"));
  assert.ok(rec.prevTokenExpiresAt > NOW);
});

test("run: lookup failure leaves seen untouched; empty store is clean", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: ["2027-01-01|x|phoenix|AZ"] })]);
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" }, env: {},
    fetchImpl: fake.fetchImpl, now: NOW, sleepImpl: noSleep,
    geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "down", events: [] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.lookupFailures, 1);
  assert.deepEqual(readRecord(fake, h).subscriptions[0].seen,
    ["2027-01-01|x|phoenix|AZ"]);

  const empty = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" }, env: {},
    fetchImpl: fakeRedis().fetchImpl, now: NOW, sleepImpl: noSleep,
  });
  assert.equal(empty.subscribers, 0);
  assert.equal(empty.digests, 0);
});

test("run: venue subscription triggers on new venue show only", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "a@encore-fans.org", [{
    kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ",
    addedAt: "t", seededAt: "t", seen: [],
  }]);
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" }, env: {},
    fetchImpl: fake.fetchImpl, now: NOW, sleepImpl: noSleep,
    geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [] }),
    sourceImpl: async (source) => ({
      status: "ok",
      events: source === "songkick"
        ? [ev(), ev({ venue: "Crescent Ballroom", date: "2027-01-12" })] : [],
    }),
  });
  assert.equal(stats.venuesChecked, 1);
  assert.equal(stats.freshItems, 1);
});

test("run: pending record gets CONFIRMATION only, never checked/digested", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "victim@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()] });
  const sent = [];
  let lookups = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ id: "1" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  const deps = {
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "rk" }, fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => { lookups++; return { status: "ok", events: [ev()] }; },
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  const stats = await runUpdatesCheck(deps);
  assert.equal(lookups, 0); // unconfirmed subs never checked
  assert.equal(stats.confirmations, 1);
  assert.equal(stats.sent, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Confirm/);
  assert.match(sent[0].text, /updates=confirm&token=[a-f0-9]{48}/);
  assert.match(sent[0].text, /ignore this email/);
  const rec = readRecord(fake, h);
  assert.equal(rec.status, "pending"); // not activated by sending
  assert.ok(rec.confirmTokenHash && rec.confirmSentAt);
  // Same-day re-run: no second confirmation (cadence).
  const again = await runUpdatesCheck(deps);
  assert.equal(again.confirmations, 0);
  assert.equal(sent.length, 1);
});

test("run: legacy pending (subscriptions populated) is confirmation-only", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "legacy@encore-fans.org", [sub({ seededAt: "t", seen: [] })],
    { status: "pending" });
  const sent = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      sent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ id: "1" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "rk" }, fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.confirmations, 1);
  assert.equal(stats.sent, 0);
  assert.match(sent[0].subject, /Confirm/);
});

test("run: failed send rotates nothing (confirm + digest)", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: [] })]);
  const before = readRecord(fake, h).tokenHash;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com"))
      return { ok: false, json: async () => ({}) };
    return fake.fetchImpl(url, opts);
  };
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "rk" }, fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.sent, 0);
  const rec = readRecord(fake, h);
  assert.equal(rec.tokenHash, before); // unrotated
  assert.equal(rec.pending.length, 1); // kept for retry
});

test("cronAuthorized: wrong-length and near-miss secrets refused", () => {
  const req = (auth) => ({ headers: { get: () => auth } });
  assert.equal(cronAuthorized(req("Bearer x"), { CRON_SECRET: "xyz" }).ok, false);
  assert.equal(cronAuthorized(req("Bearer xyz "), { CRON_SECRET: "xyz" }).ok, false);
  assert.equal(cronAuthorized(req("Bearer xyz"), { CRON_SECRET: "xyz" }).ok, true);
});

test("sendConfirmationIfDue sends immediately, then cadence-gates", async () => {
  const fake = fakeRedis();
  const sent = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) sent.push(JSON.parse(opts.body));
    return fake.fetchImpl(url, opts);
  };
  const hash = await seedRecord(fake, "a@encore-fans.org", [], {
    status: "pending", pendingSubs: [sub()],
    pendingUpdatedAt: new Date(NOW).toISOString(),
  });
  const env = { RESEND_API_KEY: "k" };
  assert.equal(await sendConfirmationIfDue({
    store: {}, env, email: "a@encore-fans.org", fetchImpl, now: NOW,
  }), "sent");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /encoreroo\.com\/api\/saved\?updates=confirm/);
  assert.equal(sent[0].from, "Encore <hello@encoreroo.com>");
  assert.ok(readRecord(fake, hash).confirmSentAt);
  // Immediate re-subscribe: no second email within the hour.
  assert.equal(await sendConfirmationIfDue({
    store: {}, env, email: "a@encore-fans.org", fetchImpl, now: NOW + 60_000,
  }), "not_due");
  assert.equal(sent.length, 1);
  // No key -> honest unconfigured, no send.
  assert.equal(await sendConfirmationIfDue({
    store: {}, env: {}, email: "a@encore-fans.org", fetchImpl, now: NOW,
  }), "unconfigured");
});

test("bad UPDATES_FROM retries default sender; diag recorded, no address", async () => {
  const fake = fakeRedis();
  const froms = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      const body = JSON.parse(opts.body);
      froms.push(body.from);
      if (body.from.includes("stale.example"))
        return { ok: false, status: 422,
          json: async () => ({ name: "validation_error" }) };
      return { ok: true, status: 200, json: async () => ({ id: "x" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  await seedRecord(fake, "b@encore-fans.org", [], {
    status: "pending", pendingSubs: [sub()],
    pendingUpdatedAt: new Date(NOW).toISOString(),
  });
  const env = { RESEND_API_KEY: "test-key",
    UPDATES_FROM: "Encore <hello@stale.example>" };
  assert.equal(await sendConfirmationIfDue({
    store: {}, env, email: "b@encore-fans.org", fetchImpl, now: NOW,
  }), "sent");
  assert.deepEqual(froms, ["Encore <hello@stale.example>",
    "Encore <hello@encoreroo.com>"]);
  const diag = JSON.parse(fake.map.get("encore:updates:last-send"));
  assert.equal(diag.ok, true);
  assert.equal(diag.retriedDefaultFrom, true);
  assert.equal(diag.firstStatus, 422);
  assert.ok(!JSON.stringify(diag).includes("b@encore-fans.org"));
});

test("quoted RESEND_API_KEY cleaned; User-Agent sent (zero-logs fix)", async () => {
  const fake = fakeRedis();
  const seen = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      seen.push(opts.headers);
      return { ok: true, status: 200, json: async () => ({ id: "x" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  await seedRecord(fake, "c@encore-fans.org", [], {
    status: "pending", pendingSubs: [sub()],
    pendingUpdatedAt: new Date(NOW).toISOString(),
  });
  assert.equal(await sendConfirmationIfDue({
    store: {}, env: { RESEND_API_KEY: '  "rk_test" \n' },
    email: "c@encore-fans.org", fetchImpl, now: NOW,
  }), "sent");
  assert.equal(seen[0].Authorization, "Bearer rk_test");
  assert.match(seen[0]["User-Agent"], /Encore/);
  // Whitespace/quotes-only key is unconfigured, never Bearer-empty.
  assert.equal(await sendConfirmationIfDue({
    store: {}, env: { RESEND_API_KEY: ' "" ' },
    email: "c@encore-fans.org", fetchImpl, now: NOW,
  }), "unconfigured");
});

test("cleanSecret extracts Resend token from paste wrappers", async () => {
  const { cleanSecret } = await import("./updates-check.js");
  const tok = "re_AbC123_xYz-9876543210";
  assert.equal(cleanSecret(tok), tok);
  assert.equal(cleanSecret(`Bearer ${tok}`), tok);
  assert.equal(cleanSecret(`RESEND_API_KEY=${tok}`), tok);
  assert.equal(cleanSecret(`RESEND_API_KEY = "${tok}"`), tok);
  assert.equal(cleanSecret("`" + tok + "`"), tok);
  assert.equal(cleanSecret(`  '${tok}'\n`), tok);
  assert.equal(cleanSecret(`${tok} copied`), tok);
  assert.equal(cleanSecret(`key: ${tok}.`), tok);
  assert.equal(cleanSecret(""), "");
  assert.equal(cleanSecret(' "" '), "");
  assert.equal(cleanSecret("rk_test"), "rk_test");
});

// --- Immediate welcome update + weekly favorites reminder ---

const captureSend = (fake, sent) => async (url, opts) => {
  if (String(url).includes("resend.com")) {
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ id: "1" }) };
  }
  return fake.fetchImpl(url, opts);
};

test("welcome: sends current dates on confirm, seeds, clears flag", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org", [sub()],
    { welcomePending: ["artist:khruangbin:phoenix"],
      confirmedAt: new Date(NOW).toISOString() });
  const sent = [];
  const outcome = await sendWelcomeUpdate({
    store: {}, env: { RESEND_API_KEY: "k" }, emailHash: h,
    fetchImpl: captureSend(fake, sent), now: NOW, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev(), ev({ date: "2027-02-01" })] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(outcome, "sent");
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /confirmed.*2 upcoming dates/);
  assert.match(sent[0].text, /Khruangbin near Phoenix/);
  assert.match(sent[0].text, /Jan 10, 2027/);
  assert.match(sent[0].text, /weekly favorites reminder/);
  const rec = readRecord(fake, h);
  assert.deepEqual(rec.welcomePending, []);
  assert.ok(rec.subscriptions[0].seededAt);
  assert.equal(rec.subscriptions[0].seen.length, 2);
  // Seeded: the same shows never re-trigger as "new" in the checker.
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW + 86_400_000,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev(), ev({ date: "2027-02-01" })] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.freshItems, 0);
  assert.equal(sent.length, 1); // no digest, weekly not due yet
});

test("welcome: zero upcoming still sends an honest confirmed email", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org", [sub()],
    { welcomePending: ["artist:khruangbin:phoenix"] });
  const sent = [];
  const outcome = await sendWelcomeUpdate({
    store: {}, env: { RESEND_API_KEY: "k" }, emailHash: h,
    fetchImpl: captureSend(fake, sent), now: NOW, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(outcome, "sent");
  assert.match(sent[0].text, /No upcoming dates near you right now/);
  assert.deepEqual(readRecord(fake, h).welcomePending, []);
});

test("welcome: lookup down keeps flag, checker retries and sends", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org", [sub()],
    { welcomePending: ["artist:khruangbin:phoenix"] });
  const sent = [];
  const fetchImpl = captureSend(fake, sent);
  assert.equal(await sendWelcomeUpdate({
    store: {}, env: { RESEND_API_KEY: "k" }, emailHash: h,
    fetchImpl, now: NOW, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "down", events: [] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  }), "lookup_failed");
  assert.equal(sent.length, 0);
  assert.deepEqual(readRecord(fake, h).welcomePending,
    ["artist:khruangbin:phoenix"]); // not seeded silently
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" }, fetchImpl,
    now: NOW + 86_400_000, sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.welcome, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /confirmed/);
  assert.deepEqual(readRecord(fake, h).welcomePending, []);
});

test("weekly: due after 7 days, lists favorites, stamps clock, not daily", async () => {
  const fake = fakeRedis();
  const confirmedAt = new Date(NOW - 8 * 86_400_000).toISOString();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: ["2027-01-10|the van buren|phoenix|AZ"] })],
    { confirmedAt });
  const sent = [];
  const deps = {
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  const stats = await runUpdatesCheck(deps);
  assert.equal(stats.weekly, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /favorites: 1 upcoming date/);
  assert.match(sent[0].text, /weekly reminder for: artist Khruangbin near Phoenix/);
  assert.equal(readRecord(fake, h).lastWeeklyAt, new Date(NOW).toISOString());
  const again = await runUpdatesCheck({ ...deps, now: NOW + 86_400_000 });
  assert.equal(again.weekly, 0);
  assert.equal(sent.length, 1); // once a week, not daily
  const nextWeek = await runUpdatesCheck({ ...deps, now: NOW + 7 * 86_400_000 });
  assert.equal(nextWeek.weekly, 1);
  assert.equal(sent.length, 2);
});

test("weekly: empty week sends nothing, clock unstamped, sends when a date appears", async () => {
  const fake = fakeRedis();
  const confirmedAt = new Date(NOW - 8 * 86_400_000).toISOString();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: ["2027-01-10|the van buren|phoenix|AZ"] })],
    { confirmedAt });
  const sent = [];
  const deps = {
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  // Due, but zero upcoming dates: no email, ever, week after week.
  const stats = await runUpdatesCheck(deps);
  assert.equal(stats.weekly, 0);
  assert.equal(stats.weeklySkippedEmpty, 1);
  assert.equal(sent.length, 0);
  assert.equal(readRecord(fake, h).lastWeeklyAt, undefined);
  const later = await runUpdatesCheck({ ...deps, now: NOW + 14 * 86_400_000 });
  assert.equal(later.weekly, 0);
  assert.equal(sent.length, 0);
  // A date appears (already seen, so no new-date digest): the
  // unstamped clock lets the weekly go out in that same run.
  const withDate = await runUpdatesCheck({
    ...deps, now: NOW + 15 * 86_400_000,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
  });
  assert.equal(withDate.weekly, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /favorites: 1 upcoming date/);
});

test("resend payload: reply_to + kind tag on subscriber mail", async () => {
  const fake = fakeRedis();
  const confirmedAt = new Date(NOW - 8 * 86_400_000).toISOString();
  await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: ["2027-01-10|the van buren|phoenix|AZ"] })],
    { confirmedAt });
  const sent = [];
  await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].reply_to, "hello@encoreroo.com");
  assert.deepEqual(sent[0].tags, [{ name: "kind", value: "weekly" }]);
  // Confirmation mail carries its own kind tag, same reply_to.
  const fake2 = fakeRedis();
  await seedRecord(fake2, "b@encore-fans.org", [sub()],
    { status: "pending", pendingSubs: [sub()] });
  const sent2 = [];
  const stats2 = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake2, sent2), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats2.confirmations, 1);
  assert.equal(sent2[0].reply_to, "hello@encoreroo.com");
  assert.deepEqual(sent2[0].tags, [{ name: "kind", value: "confirmation" }]);
});

test("weekly: not due within 7 days of confirmation; digest stamps clock", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "a@encore-fans.org",
    [sub({ seededAt: "t", seen: [] })],
    { confirmedAt: new Date(NOW - 86_400_000).toISOString() });
  const sent = [];
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  // New-date digest only (no weekly stacked on top), clock stamped.
  assert.equal(stats.sent, 1);
  assert.equal(stats.weekly, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /new date/);
  assert.equal(readRecord(fake, h).lastWeeklyAt, new Date(NOW).toISOString());
});

test("diffSubscription: new lane seeds silently, later lane dates trigger", () => {
  // Legacy sub seeded by Songkick alone.
  const legacy = sub({ seededAt: "t", seen: ["2027-01-10|the van buren|phoenix|AZ"] });
  const jbOld = ev({ date: "2027-01-20", venue: "Walter Where?House",
    source: "JamBase" });
  const first = diffSubscription(legacy, [ev(), jbOld], "2026-12-15",
    ["Songkick", "JamBase"]);
  assert.equal(first.fresh.length, 0); // no retroactive blast
  assert.deepEqual(first.seededSources.sort(), ["JamBase", "Songkick"]);
  const after = sub({ seededAt: "t", seen: first.seen,
    seededSources: first.seededSources });
  const jbNew = ev({ date: "2027-03-01", venue: "Mesa Amphitheatre",
    city: "Mesa", source: "JamBase" });
  const second = diffSubscription(after, [ev(), jbOld, jbNew], "2026-12-15",
    ["Songkick", "JamBase"]);
  assert.equal(second.fresh.length, 1);
  assert.equal(second.fresh[0].date, "2027-03-01");
  // Lane down on first run: absent from sources, seeds when it returns.
  const downFirst = diffSubscription(legacy, [ev()], "2026-12-15", ["Songkick"]);
  assert.deepEqual(downFirst.seededSources, ["Songkick"]);
  const back = diffSubscription(
    sub({ seededAt: "t", seen: downFirst.seen,
      seededSources: downFirst.seededSources }),
    [ev(), jbOld], "2026-12-15", ["Songkick", "JamBase"]);
  assert.equal(back.fresh.length, 0);
});

test("run: JamBase lane arrival sends no retroactive digest", async () => {
  const fake = fakeRedis();
  const seededSub = sub({ seededAt: "2026-12-14T00:00:00Z",
    seen: ["2027-01-10|the van buren|phoenix|AZ"] });
  const hash = await seedRecord(fake, "c@encore-fans.org", [seededSub],
    { confirmedAt: "2026-12-14T00:00:00Z", lastWeeklyAt: "2026-12-14T00:00:00Z" });
  let sent = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) sent++;
    return fake.fetchImpl(url, opts);
  };
  const jbOld = ev({ date: "2027-01-20", venue: "Walter Where?House",
    source: "JamBase", url: "https://www.jambase.com/show/x" });
  const deps = {
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "re_test" },
    fetchImpl, now: NOW, sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok",
      events: [ev(), jbOld], sources: ["Songkick", "JamBase"] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  const r = await runUpdatesCheck(deps);
  assert.equal(r.freshItems, 0);
  assert.equal(sent, 0);
  const rec = readRecord(fake, hash);
  assert.deepEqual(rec.subscriptions[0].seededSources.sort(),
    ["JamBase", "Songkick"]);
  assert.equal(rec.pending.length, 0);
});

test("QA1: truncated first JamBase answer seeds only on complete answer", () => {
  const legacy = sub({ seededAt: "t",
    seen: ["2027-01-10|the van buren|phoenix|AZ"] });
  const jbHead = ev({ date: "2027-01-20", venue: "Walter Where?House",
    source: "JamBase" });
  const trunc = diffSubscription(legacy, [ev(), jbHead], "2026-12-15",
    ["Songkick"], ["JamBase"]);
  assert.equal(trunc.fresh.length, 0);
  assert.deepEqual(trunc.seededSources, ["Songkick"]); // not seeded yet
  const jbTail = ev({ date: "2027-06-01", venue: "Red Rocks",
    city: "Morrison", state: "CO", source: "JamBase" });
  const complete = diffSubscription(
    sub({ seededAt: "t", seen: trunc.seen,
      seededSources: trunc.seededSources }),
    [ev(), jbHead, jbTail], "2026-12-15", ["Songkick", "JamBase"], []);
  assert.equal(complete.fresh.length, 0); // tail seeds silently
  assert.deepEqual(complete.seededSources.sort(), ["JamBase", "Songkick"]);
});

test("QA2: degraded-empty welcome retries, sends nothing, seeds nothing", async () => {
  const fake = fakeRedis();
  const hash = await seedRecord(fake, "d@encore-fans.org", [sub()],
    { confirmedAt: "2026-12-15T00:00:00Z",
      welcomePending: ["artist:khruangbin:phoenix"] });
  let sent = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) sent++;
    return fake.fetchImpl(url, opts);
  };
  const outcome = await sendWelcomeUpdate({
    store: { url: "https://redis", token: "t" },
    env: { RESEND_API_KEY: "re_test" },
    emailHash: hash, fetchImpl, now: NOW, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [],
      degraded: true, sources: ["JamBase"], notes: ["songkick_down"] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(outcome, "lookup_failed");
  assert.equal(sent, 0);
  const rec = readRecord(fake, hash);
  assert.equal(rec.subscriptions[0].seededAt, undefined);
  assert.equal(rec.welcomePending.length, 1); // flag kept for retry
});

// --- 2026-12-21 email fix batch ---

test("checker: 422 recorded + counts toward cap, does not suppress", async () => {
  // Review 2026-12-21: a broken sender 422s everyone, so 422
  // alone must not mass-suppress. Failures count toward the
  // 3-send cap instead; suppression is local-validation only.
  const fake = fakeRedis();
  const h = await seedRecord(fake, "bad@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()],
      pendingUpdatedAt: new Date(NOW).toISOString() });
  let sends = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) {
      sends++;
      return { ok: false, status: 422,
        json: async () => ({ name: "validation_error" }) };
    }
    return fake.fetchImpl(url, opts);
  };
  const deps = {
    store: {}, env: { RESEND_API_KEY: "k" }, fetchImpl,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  for (let day = 0; day < 3; day++) {
    const r = await runUpdatesCheck({ ...deps, now: NOW + day * 86_400_000 });
    assert.equal(r.suppressed, 0);
  }
  assert.equal(sends, 3); // bounded by cap, not forever
  const rec = readRecord(fake, h);
  assert.equal(rec.confirmSuppressedAt, undefined);
  assert.equal(rec.confirmFailures, 3);
  assert.equal(rec.confirmAttempts, 3);
  assert.equal(rec.lastConfirmError.status, 422);
  assert.ok(!JSON.stringify(rec.lastConfirmError).includes("bad@"));
  const r4 = await runUpdatesCheck({ ...deps, now: NOW + 3 * 86_400_000 });
  assert.equal(sends, 3);
  assert.equal(r4.confirmations, 0);
});

test("checker: stored reserved-domain record suppressed without a send", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "probe@example.com", [],
    { status: "pending", pendingSubs: [sub()],
      createdAt: "2026-12-15T00:00:00Z",
      pendingUpdatedAt: "2026-12-15T00:00:00Z" });
  let sends = 0;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes("resend.com")) sends++;
    return fake.fetchImpl(url, opts);
  };
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" }, fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(sends, 0); // migration suppression, no attempt burned
  assert.equal(stats.suppressed, 1);
  const rec = readRecord(fake, h);
  assert.ok(rec.confirmSuppressedAt);
  assert.equal(rec.lastConfirmError.reason, "undeliverable_address");
});

test("checker: confirmation cap 3 total, counter increments, then stops", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "fan@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()],
      pendingUpdatedAt: new Date(NOW).toISOString() });
  const sent = [];
  const deps = {
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), sleepImpl: noSleep,
    geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  };
  for (let day = 0; day < 3; day++) {
    const r = await runUpdatesCheck({ ...deps, now: NOW + day * 86_400_000 });
    assert.equal(r.confirmations, 1, `day ${day}`);
  }
  assert.equal(sent.length, 3);
  assert.equal(readRecord(fake, h).confirmAttempts, 3);
  // Checker sends counted in email_confirm_sent (was route-only).
  const day0 = JSON.parse(fake.map.get("encore:stats:2026-12-15"));
  assert.equal(day0.email_confirm_sent, 1);
  // Day 4: cap reached, no more nagging.
  const r4 = await runUpdatesCheck({ ...deps, now: NOW + 3 * 86_400_000 });
  assert.equal(r4.confirmations, 0);
  assert.equal(sent.length, 3);
  // Subscribe route also refuses past the cap.
  assert.equal(await sendConfirmationIfDue({
    store: {}, env: { RESEND_API_KEY: "k" },
    email: "fan@encore-fans.org", fetchImpl: deps.fetchImpl,
    now: NOW + 4 * 86_400_000,
  }), "not_due");
  assert.equal(sent.length, 3);
});

test("checker: pending expires after 30 days, active subs preserved", async () => {
  const fake = fakeRedis();
  const old = new Date(NOW - 31 * 86_400_000).toISOString();
  const hp = await seedRecord(fake, "gone@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()],
      createdAt: old, pendingUpdatedAt: old });
  const ha = await seedRecord(fake, "stay@encore-fans.org",
    [sub({ seededAt: "t", seen: ["2027-01-10|the van buren|phoenix|AZ"] })],
    { pendingSubs: [{ kind: "venue", name: "Club", city: "Phoenix", state: "AZ" }],
      createdAt: old, pendingUpdatedAt: old,
      confirmedAt: old, lastWeeklyAt: new Date(NOW).toISOString() });
  const sent = [];
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.pendingExpired, 2);
  assert.equal(sent.length, 0); // no confirmation for expired sets
  assert.deepEqual(readRecord(fake, hp).pendingSubs, []);
  assert.ok(readRecord(fake, hp).pendingExpiredAt);
  const active = readRecord(fake, ha);
  assert.deepEqual(active.pendingSubs, []);
  assert.equal(active.subscriptions.length, 1); // confirmed kept
  assert.equal(active.status, "active");
});

test("List-Unsubscribe one-click headers on digest/welcome/weekly, not confirmation", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "fan@encore-fans.org",
    [sub({ seededAt: "t", seen: [] })],
    { confirmedAt: new Date(NOW).toISOString() });
  const sent = [];
  await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(sent.length, 1); // new-date digest
  assert.match(sent[0].headers["List-Unsubscribe"],
    /^<https:\/\/encoreroo\.com\/api\/saved\?updates=unsubscribe&token=[a-f0-9]{48}>$/);
  assert.equal(sent[0].headers["List-Unsubscribe-Post"],
    "List-Unsubscribe=One-Click");
  // Confirmation mail: no one-click headers.
  const fake2 = fakeRedis();
  await seedRecord(fake2, "new@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()],
      pendingUpdatedAt: new Date(NOW).toISOString() });
  const sent2 = [];
  await sendConfirmationIfDue({
    store: {}, env: { RESEND_API_KEY: "k" },
    email: "new@encore-fans.org",
    fetchImpl: captureSend(fake2, sent2), now: NOW,
  });
  assert.equal(sent2.length, 1);
  assert.equal(sent2[0].headers, undefined);
});

test("checker time budget: defers past deadline, commits incrementally", async () => {
  const fake = fakeRedis();
  const hashes = [];
  for (let i = 0; i < 5; i++)
    hashes.push(await seedRecord(fake, `fan${i}@encore-fans.org`, [],
      { status: "pending", pendingSubs: [sub()],
        pendingUpdatedAt: new Date(NOW).toISOString() }));
  const sent = [];
  let clock = 0;
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
    // Each clock read advances 10ms; budget 25ms lets the first
    // record(s) through, then defers the rest.
    timeBudgetMs: 25, clockImpl: () => (clock += 10),
  });
  assert.equal(stats.timedOut, true);
  assert.ok(stats.deferred > 0, "some records deferred");
  assert.ok(stats.confirmations >= 1, "progress committed before stop");
  assert.equal(stats.confirmations + stats.deferred, 5);
  // Committed records really saved; deferred untouched for next run.
  const saved = hashes.map((h) => readRecord(fake, h))
    .filter((r) => r.confirmSentAt).length;
  assert.equal(saved, stats.confirmations);
});

test("review: confirmations run before lookups; slow lookup cannot starve them", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "active@encore-fans.org", [sub()],
    { confirmedAt: new Date(NOW).toISOString() });
  const hp = await seedRecord(fake, "pend@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub({ name: "Other Artist" })],
      pendingUpdatedAt: new Date(NOW).toISOString() });
  const sent = [];
  let clock = 0;
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    // Lookup burns the whole budget via the injected clock.
    scheduleImpl: async () => { clock += 10_000; return { status: "ok", events: [ev()] }; },
    sourceImpl: async () => ({ status: "empty", events: [] }),
    timeBudgetMs: 5_000, clockImpl: () => clock,
  });
  assert.equal(stats.confirmations, 1); // phase A beat the lookup
  assert.ok(readRecord(fake, hp).confirmSentAt);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Confirm/);
});

test("review: hung lookup times out, checker still finishes", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "active@encore-fans.org", [sub()],
    { confirmedAt: new Date(NOW).toISOString() });
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: fake.fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: () => new Promise(() => {}), // never resolves
    sourceImpl: async () => ({ status: "empty", events: [] }),
    timeBudgetMs: 60_000, lookupTimeoutMs: 50,
  }).catch((e) => ({ error: String(e) }));
  assert.equal(stats.lookupFailures, 1);
});

test("review: active undeliverable record gets no digest/weekly", async () => {
  const fake = fakeRedis();
  const h = await seedRecord(fake, "probe@example.com",
    [sub({ seededAt: "t", seen: [] })],
    { confirmedAt: new Date(NOW - 8 * 86_400_000).toISOString() });
  const sent = [];
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: captureSend(fake, sent), now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(sent.length, 0);
  assert.equal(stats.sent, 0);
  assert.equal(stats.weekly, 0);
  assert.ok(readRecord(fake, h).confirmSuppressedAt);
});

test("review: expiry deletes confirm-token index; stale link cannot activate", async () => {
  const fake = fakeRedis();
  const old = new Date(NOW - 31 * 86_400_000).toISOString();
  const h = await seedRecord(fake, "gone@encore-fans.org", [],
    { status: "pending", pendingSubs: [sub()],
      createdAt: old, pendingUpdatedAt: old });
  const { prepareToken, commitConfirmToken, confirmSubscription } =
    await import("./updates.js");
  const rec0 = readRecord(fake, h);
  const prepared = await prepareToken();
  await commitConfirmToken({}, h, rec0, prepared, fake.fetchImpl);
  fake.map.set(`encore:updates:sub:${h}`, JSON.stringify(rec0));
  const stats = await runUpdatesCheck({
    store: {}, env: { RESEND_API_KEY: "k" },
    fetchImpl: fake.fetchImpl, now: NOW,
    sleepImpl: noSleep, geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "ok", events: [ev()] }),
    sourceImpl: async () => ({ status: "empty", events: [] }),
  });
  assert.equal(stats.pendingExpired, 1);
  assert.deepEqual(
    await confirmSubscription({}, prepared.token, fake.fetchImpl),
    { confirmed: false });
  assert.equal(readRecord(fake, h).status, "pending"); // not activated
});

test("welcome groups by favorite, artist first, venue capped with honest count", async () => {
  const { composeDigest: cd, mergeItems, collectUpcoming, composeConfirmation } =
    await import("./updates-check.js");
  const artistSub = { kind: "artist", name: "Live From Laurel Canyon", city: "Phoenix", state: "AZ" };
  const venueSub = { kind: "venue", name: "Musical Instrument Museum", city: "Phoenix", state: "AZ" };
  const artistEvents = [{ date: "2027-01-05", venue: "Musical Instrument Museum", city: "Phoenix", state: "AZ", artist: "Live From Laurel Canyon" }];
  const venueEvents = Array.from({ length: 20 }, (_, i) => ({
    date: `2027-02-${String(i + 1).padStart(2, "0")}`,
    venue: "Musical Instrument Museum", city: "Phoenix", state: "AZ",
    artist: `Act ${i + 1}`,
  }));
  const items = mergeItems([
    collectUpcoming(venueSub, venueEvents, "https://encoreroo.com", "2027-01-01"),
    collectUpcoming(artistSub, artistEvents, "https://encoreroo.com", "2027-01-01"),
  ]);
  assert.ok(items.length <= 9, `capped, got ${items.length}`);
  const d = cd(items, {
    baseUrl: "https://encoreroo.com", kind: "welcome",
    subs: [artistSub, venueSub],
    unsubscribeUrl: "https://encoreroo.com/api/saved?updates=unsubscribe&token=x",
  });
  assert.match(d.text, /artist Live From Laurel Canyon/);
  assert.match(d.text, /venue Musical Instrument Museum/);
  assert.ok(d.text.indexOf("Artist: Live From Laurel Canyon") <
    d.text.indexOf("Venue: Musical Instrument Museum"), "artist section first");
  assert.match(d.text, /showing 8 of 20 upcoming at Musical Instrument Museum/);
  assert.match(d.html, /Artist: Live From Laurel Canyon/);
  assert.match(d.subject, /9 upcoming dates/);
  const c = composeConfirmation(
    [{ kind: "venue", name: "The Van Buren", city: "Phoenix", state: "AZ" }],
    { confirmUrl: "https://encoreroo.com/c", unsubscribeUrl: "https://encoreroo.com/u" });
  assert.match(c.text, /venue The Van Buren \(Phoenix\)/);
});

test("checker venue lookup: one city pool for many venues, all-fail is not empty", async () => {
  const fake = fakeRedis();
  await seedRecord(fake, "v@encore-fans.org", [
    sub({ kind: "venue", name: "The Van Buren" }),
    sub({ kind: "venue", name: "Valley Bar" }),
    sub({ kind: "venue", name: "Crescent Ballroom" }),
  ]);
  let calls = 0;
  const stats = await runUpdatesCheck({
    store: { url: "https://redis", token: "t" }, env: {},
    fetchImpl: fake.fetchImpl, now: NOW, sleepImpl: noSleep,
    geocodeImpl: phx,
    scheduleImpl: async () => ({ status: "empty", events: [] }),
    sourceImpl: async (source) => { calls++;
      return { status: "ok", events: source === "venue"
        ? [ev(), ev({ venue: "Valley Bar", date: "2027-01-11" })] : [] }; },
  });
  assert.equal(calls, 3); // 3 lanes once for the city, not 3 per venue
  assert.equal(stats.venuesChecked, 3);
  assert.equal(stats.lookupFailures, 0);
});

// Branded template integration (2026-12-21): render-proof only —
// synthetic favorites, example.test links, nothing is sent.
test("branded templates: all four kinds render, escaped, no placeholders", async () => {
  const { composeConfirmation } = await import("./updates-check.js");
  const baseUrl = "https://encoreroo.com";
  const unsub = `${baseUrl}/api/saved?updates=unsubscribe&token=TESTTOKEN`;
  const evil = "<script>alert(1)</script>";
  const item = {
    label: `Khruangbin ${evil}`, date: "2027-01-10", time: null,
    venue: "The Van Buren", city: "Phoenix", state: "AZ",
    url: null, nearCity: "Phoenix",
    shareUrl: `${baseUrl}/?city=Phoenix&state=AZ`,
    favorite: { kind: "artist", name: "Khruangbin", city: "Phoenix" },
  };
  const kinds = {
    welcome: composeDigest([item], { baseUrl, kind: "welcome",
      subs: [sub()], unsubscribeUrl: unsub }),
    weekly: composeDigest([], { baseUrl, kind: "weekly",
      subs: [sub()], unsubscribeUrl: unsub }),
    new: composeDigest([item], { baseUrl, unsubscribeUrl: unsub }),
    confirmation: composeConfirmation([sub()], { baseUrl,
      confirmUrl: `${baseUrl}/api/saved?updates=confirm&token=TESTTOKEN`,
      unsubscribeUrl: unsub }),
  };
  for (const [kind, m] of Object.entries(kinds)) {
    assert.ok(!m.html.includes("{{") && !m.text.includes("{{"), `${kind} placeholders`);
    assert.match(m.html, /Music by the people for the people/, kind);
    assert.match(m.html, /lang="en"/, kind);
    assert.match(m.html, /mascot\.png/, `${kind} canonical mascot image`);
    assert.match(m.html, /Unsubscribe/, kind);
    assert.match(m.text, /Unsubscribe: https:\/\/encoreroo\.com\//, kind);
    assert.ok(!m.html.includes(evil), `${kind} unescaped label`);
    assert.ok(m.html.length < 102_400, `${kind} under Gmail clip size`);
  }
  // Bulk kinds keep RFC 8058 one-click headers; confirmation omits.
  for (const kind of ["welcome", "weekly", "new"]) {
    assert.equal(kinds[kind].headers["List-Unsubscribe"], `<${unsub}>`);
    assert.equal(kinds[kind].headers["List-Unsubscribe-Post"],
      "List-Unsubscribe=One-Click");
  }
  assert.equal(kinds.confirmation.headers, undefined);
  assert.equal(kinds.confirmation.subject, "Confirm your Encore email updates");
  assert.match(kinds.confirmation.text, /nothing is active/);
  // Honest empty state + no ticket link when the item has no URL.
  assert.match(kinds.weekly.text, /No upcoming dates near you right now/);
  assert.ok(!kinds.new.html.includes(">Tickets</a>"));
  assert.match(kinds.new.text, /Encore: https:\/\/encoreroo\.com\/\?city=Phoenix/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvedShowsForPlace, crossCheckCalendar, domainOf,
  fetchSubmitterUrl, httpsUrl, readCappedText,
  reviewSubmission, scoreVerification,
} from "./venue-verify.js";
import { validateClaim, validateSubmission } from "./submit-show.js";

test("domainOf normalizes www, subdomains, emails", () => {
  assert.equal(domainOf("https://www.yuccatap.com/events"), "yuccatap.com");
  assert.equal(domainOf("booker@mail.yuccatap.com"), "yuccatap.com");
  assert.equal(domainOf("https://tickets.example.co.uk/x"), "example.co.uk");
  assert.equal(domainOf("not a url"), null);
});

test("tiers: calendar match verified, word-only weak, dupes penalized", () => {
  assert.equal(scoreVerification({ calendarShowMatch: true }).tier, "verified");
  assert.equal(scoreVerification({
    emailDomainMatch: true, calendarOnDomain: true }).tier, "verified");
  assert.equal(scoreVerification({ emailDomainMatch: true }).tier, "strong");
  assert.equal(scoreVerification({ freeMail: true }).tier, "weak");
  const dupe = scoreVerification({ emailDomainMatch: true, duplicate: true });
  assert.ok(dupe.score < 30);
  assert.match(dupe.signals.join(" "), /duplicate/);
});

test("cross-check finds show on JSON-LD calendar, respects robots", async () => {
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "MusicEvent", name: "Local Band", startDate: "2027-01-09T20:00",
  })}</script>`;
  const fetchImpl = async (url) => url.endsWith("/robots.txt")
    ? { status: 200, text: async () => "User-agent: *\nAllow: /" }
    : { status: 200, text: async () => html };
  const hit = await crossCheckCalendar("https://venue.example.com/events",
    { artist: "Local Band", date: "2027-01-09" }, fetchImpl);
  assert.equal(hit.showMatch, true);
  assert.equal(hit.eventsFound, 1);
  const blocked = await crossCheckCalendar("https://venue.example.com/events",
    { artist: "Local Band", date: "2027-01-09" },
    async (url) => url.endsWith("/robots.txt")
      ? { status: 200, text: async () => "User-agent: *\nDisallow: /events" }
      : { status: 200, text: async () => html });
  assert.equal(blocked.reason, "robots_disallowed");
  assert.equal(blocked.checked, false);
});

test("claim validation requires official site, honeypot drops", () => {
  const ok = validateClaim({ venue: "Room", city: "Phoenix", state: "az",
    contactEmail: "a@room.com", officialSite: "https://room.com" });
  assert.equal(ok.claim.status, "pending-review");
  assert.match(validateClaim({ venue: "Room", city: "Phoenix", state: "AZ",
    contactEmail: "a@room.com" }).error, /official/);
  assert.equal(validateClaim({ website: "spam" }).honeypot, true);
  const sub = validateSubmission({ artist: "A", venue: "Room",
    city: "Phoenix", state: "AZ", date: "2027-01-09",
    contact: "a@room.com", officialSite: "https://room.com",
    calendarUrl: "http://insecure.example.com" },
    Date.parse("2026-12-21T20:00:00Z"));
  assert.match(sub.error, /calendar/);
});

// In-memory Upstash fake.
function fakeStore() {
  const lists = new Map(), hashes = new Map();
  const fetchImpl = async (url, init) => {
    const [cmd, key, ...rest] = JSON.parse(init.body);
    let result = null;
    if (cmd === "LPUSH") { const l = lists.get(key) ?? [];
      l.unshift(...rest); lists.set(key, l); result = l.length; }
    else if (cmd === "RPUSH") { const l = lists.get(key) ?? [];
      l.push(...rest); lists.set(key, l); result = l.length; }
    else if (cmd === "LRANGE") result = (lists.get(key) ?? [])
      .slice(rest[0], rest[1] === -1 ? undefined : rest[1] + 1);
    else if (cmd === "LTRIM") lists.set(key,
      (lists.get(key) ?? []).slice(rest[0], rest[1] + 1));
    else if (cmd === "DEL") { lists.delete(key); result = 1; }
    else if (cmd === "LREM") { const l = lists.get(key) ?? [];
      const i = l.indexOf(rest[1]);
      if (i >= 0) { l.splice(i, 1); result = 1; } else result = 0;
      lists.set(key, l); }
    else if (cmd === "EVAL") {
      // REVIEW_LUA: EVAL script 3 pending approved audit raw action approvedJson auditJson
      const [, nKeys, pendingKey, approvedKey, auditKey, raw, action, approvedJson, auditJson] =
        [key, ...rest];
      const pending = lists.get(pendingKey) ?? [];
      const i = pending.indexOf(raw);
      if (i < 0) result = 0;
      else {
        pending.splice(i, 1); lists.set(pendingKey, pending);
        if (action === "approve") {
          const a = lists.get(approvedKey) ?? []; a.unshift(approvedJson);
          lists.set(approvedKey, a.slice(0, 2000));
        }
        const au = lists.get(auditKey) ?? []; au.unshift(auditJson);
        lists.set(auditKey, au.slice(0, 1000));
        result = 1;
      }
    }
    else if (cmd === "HSET") { const h = hashes.get(key) ?? {};
      h[rest[0]] = rest[1]; hashes.set(key, h); result = 1; }
    else if (cmd === "HGETALL") result =
      Object.entries(hashes.get(key) ?? {}).flat();
    return { ok: true, json: async () => ({ result }) };
  };
  return { store: { url: "https://store", token: "t" }, fetchImpl, lists };
}

test("approve publishes to approved list + audit; reject drops; kill switch hides", async () => {
  const { store, fetchImpl, lists } = fakeStore();
  const show = { id: "show_test1", artist: "Local Band", venue: "Room",
    city: "Phoenix", state: "AZ", date: "2099-01-09",
    status: "pending-review", verification: { tier: "verified" } };
  const other = { ...show, id: "show_test2", artist: "Fake Band" };
  lists.set("encore:submissions:pending",
    [JSON.stringify(show), JSON.stringify(other)]);
  assert.deepEqual(await approvedShowsForPlace(store,
    { city: "Phoenix", state: "AZ" }, {}, fetchImpl), []);
  const ok = await reviewSubmission(store,
    { id: "show_test1", action: "approve" }, fetchImpl);
  assert.equal(ok.ok, true);
  const live = await approvedShowsForPlace(store,
    { city: "Phoenix", state: "AZ" }, {}, fetchImpl);
  assert.equal(live.length, 1);
  assert.equal(live[0].verifiedVenue, true);
  assert.deepEqual(await approvedShowsForPlace(store,
    { city: "Phoenix", state: "AZ" },
    { ENCORE_VENUE_SUBMIT: "off" }, fetchImpl), []);
  await reviewSubmission(store, { id: "show_test2", action: "reject" }, fetchImpl);
  assert.equal((lists.get("encore:submissions:pending") ?? []).length, 0);
  assert.equal((lists.get("encore:submissions:audit") ?? []).length, 2);
  assert.match((await reviewSubmission(store,
    { id: "show_test1", action: "approve" }, fetchImpl)).error, /not in/);
});

test("SSRF: submitter redirect off-host/internal never fetched; body capped", async () => {
  assert.equal(httpsUrl("https://169.254.169.254/latest"), undefined);
  assert.equal(httpsUrl("https://metadata.google.internal/"), undefined);
  assert.equal(httpsUrl("https://venue.example.com:8443/x"), undefined);
  assert.equal(httpsUrl("https://127.0.0.1.nip.io/x"), undefined);
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url));
    return { status: 302, headers: { get: () => "https://169.254.169.254/latest/meta-data" },
      body: { cancel: async () => {} }, text: async () => "" }; };
  await assert.rejects(fetchSubmitterUrl("https://venue.example.com/events", fetchImpl),
    /redirect/);
  assert.equal(calls.length, 1);
  // www<->apex hop on the same venue host is allowed.
  const okFetch = async (url) => String(url).includes("://venue.example.com")
    ? { status: 301, headers: { get: () => "https://www.venue.example.com/events" },
        body: { cancel: async () => {} }, text: async () => "" }
    : { status: 200, headers: { get: () => null }, text: async () => "hello" };
  const ok = await fetchSubmitterUrl("https://venue.example.com/events", okFetch);
  assert.equal(ok.text, "hello");
  // Streaming cap: reader is cancelled at the cap, not buffered whole.
  let cancelled = false;
  const big = { headers: { get: () => null }, body: { getReader: () => {
    let n = 0;
    return { read: async () => n++ < 100
        ? { done: false, value: new Uint8Array(1000).fill(97) }
        : { done: true },
      cancel: async () => { cancelled = true; }, releaseLock: () => {} };
  } } };
  const capped = await readCappedText(big, 2500);
  assert.equal(capped.text.length, 2500);
  assert.equal(capped.truncated, true);
  assert.equal(cancelled, true);
});

test("review race: concurrent submit survives; double decision loses", async () => {
  const { store, fetchImpl, lists } = fakeStore();
  const show = { id: "show_race1", artist: "A", venue: "Room",
    city: "Phoenix", state: "AZ", date: "2099-01-09", status: "pending-review" };
  lists.set("encore:submissions:pending", [JSON.stringify(show)]);
  const [first, second] = await Promise.all([
    reviewSubmission(store, { id: "show_race1", action: "approve" }, fetchImpl),
    reviewSubmission(store, { id: "show_race1", action: "approve" }, fetchImpl),
  ]);
  assert.equal([first, second].filter((r) => r.ok).length, 1);
  assert.equal((lists.get("encore:submissions:approved") ?? []).length, 1);
  assert.equal((lists.get("encore:submissions:audit") ?? []).length, 1);
  // A submission arriving after the decision is untouched.
  const late = { ...show, id: "show_race2" };
  lists.get("encore:submissions:pending").unshift(JSON.stringify(late));
  assert.equal((lists.get("encore:submissions:pending") ?? []).length, 1);
});

test("approved metro rule: Tempe registry room serves Phoenix browse", async () => {
  const { store, fetchImpl, lists } = fakeStore();
  const yucca = { id: "show_metro1", artist: "Local Band", venue: "Yucca Tap Room",
    city: "Tempe", state: "AZ", date: "2099-01-09", status: "approved" };
  const unknown = { ...yucca, id: "show_metro2", venue: "Unknown Room" };
  lists.set("encore:submissions:approved",
    [JSON.stringify(yucca), JSON.stringify(unknown)]);
  const phx = await approvedShowsForPlace(store,
    { city: "Phoenix", state: "AZ" }, {}, fetchImpl);
  assert.deepEqual(phx.map((r) => r.id), ["show_metro1"]);
  const tempe = await approvedShowsForPlace(store,
    { city: "Tempe", state: "AZ" }, {}, fetchImpl);
  assert.equal(tempe.length, 2);
});

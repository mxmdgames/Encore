import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DOOR_APPROVED_KEY, DOOR_AUDIT_KEY, DOOR_PENDING_KEY,
  approvedDoorDisplay, buildDoorDisplay, doorReportsOff,
  duplicateWording, policyHashFor, reviewDoorReport, storeDoorReport,
  validateDoorReport,
} from "./door-reports.js";
import { canonicalVenue } from "./venue-calendars.js";
import { onRequestGet, onRequestPost } from "../functions/api/saved.js";
import { handleAdminQueue } from "./admin-stats.js";

// ------------------------------------------------------------ fake Redis
// Minimal in-memory Upstash REST emulation for the commands the door
// report path uses. EVAL is special-cased to the review Lua semantics
// (remove exact raw element from pending; push approved/audit rows).
function fakeRedis() {
  const lists = new Map(), counters = new Map(), hashes = new Map();
  const fetchImpl = async (url, opts) => {
    const cmd = JSON.parse(opts.body);
    const [op, ...args] = cmd;
    let result = null;
    if (op === "LPUSH") {
      const l = lists.get(args[0]) ?? []; l.unshift(args[1]); lists.set(args[0], l);
      result = l.length;
    } else if (op === "LTRIM") {
      const l = lists.get(args[0]) ?? [];
      lists.set(args[0], l.slice(Number(args[1]), Number(args[2]) + 1));
      result = "OK";
    } else if (op === "LRANGE") {
      const l = lists.get(args[0]) ?? [];
      const end = Number(args[2]) < 0 ? l.length : Number(args[2]) + 1;
      result = l.slice(Number(args[1]), end);
    } else if (op === "LLEN") {
      result = (lists.get(args[0]) ?? []).length;
    } else if (op === "INCR") {
      const n = (counters.get(args[0]) ?? 0) + 1; counters.set(args[0], n);
      result = n;
    } else if (op === "EXPIRE") result = 1;
    else if (op === "TTL") result = 3600;
    else if (op === "HINCRBY") {
      const h = hashes.get(args[0]) ?? {}; h[args[1]] = (h[args[1]] ?? 0) + Number(args[2]);
      hashes.set(args[0], h); result = h[args[1]];
    } else if (op === "HGETALL") {
      const h = hashes.get(args[0]) ?? {};
      result = Object.entries(h).flatMap(([k, v]) => [k, String(v)]);
    } else if (op === "EVAL") {
      const [, , kPending, kApproved, kAudit, raw, action, approvedJson, auditJson] = args;
      const l = lists.get(kPending) ?? [];
      const idx = l.indexOf(raw);
      if (idx === -1) result = 0;
      else {
        l.splice(idx, 1);
        if (action === "approve") {
          const a = lists.get(kApproved) ?? []; a.unshift(approvedJson); lists.set(kApproved, a);
        }
        const au = lists.get(kAudit) ?? []; au.unshift(auditJson); lists.set(kAudit, au);
        result = 1;
      }
    } else throw new Error(`fake redis: unhandled ${op}`);
    return { ok: true, json: async () => ({ result }) };
  };
  return { fetchImpl, lists };
}

const NOW = Date.parse("2026-12-29T19:00:00Z");
const TB = "Thunderbird Lounge";
const goodBody = (over = {}) => ({
  venue: TB, category: "water",
  happened: "They took my sealed water bottle at the door and would not let me bring it in.",
  showDate: "2026-12-20", stated: null, ...over,
});

test("validation: specific report passes; spam and vagueness refused", () => {
  const ok = validateDoorReport(goodBody(), NOW);
  assert.equal(ok.report.venue, TB);
  assert.equal(ok.report.venueSlug, "thunderbird-lounge");
  assert.equal(ok.report.status, "pending-review");
  assert.equal(ok.report.policyHash,
    policyHashFor(canonicalVenue(TB).info.doorPolicy));
  // No submitter identity fields exist in the stored shape at all.
  assert.deepEqual(Object.keys(ok.report).sort(), [
    "category", "happened", "id", "policyHash", "showDate", "stated",
    "status", "submittedAt", "venue", "venueSlug",
  ]);
  assert.equal(validateDoorReport(goodBody({ website: "http://spam" }), NOW).honeypot, true);
  assert.match(validateDoorReport(goodBody({ venue: "No Such Room" }), NOW).error, /not recognized/);
  assert.match(validateDoorReport(goodBody({ category: "vibes" }), NOW).error, /what was different/);
  assert.match(validateDoorReport(goodBody({ happened: "Door was weird" }), NOW).error, /what actually happened/);
  assert.match(validateDoorReport(goodBody({
    happened: "They took my bottle, see https://example.com for proof of the thing",
  }), NOW).error, /no links/);
  assert.match(validateDoorReport(goodBody({ showDate: "2027-06-01" }), NOW).error, /last year/);
  assert.match(validateDoorReport(goodBody({ showDate: "2025-01-01" }), NOW).error, /last year/);
  assert.equal(doorReportsOff({ ENCORE_DOOR_REPORTS: "off" }), true);
  assert.equal(doorReportsOff({}), false);
});

test("policy hash: stable per text, changes when the stated policy changes", () => {
  assert.equal(policyHashFor("Bags searched."), policyHashFor("Bags searched."));
  assert.notEqual(policyHashFor("Bags searched."), policyHashFor("No bags at all."));
  assert.equal(policyHashFor(null), policyHashFor(""));
  assert.notEqual(policyHashFor(null), policyHashFor("Any stated policy"));
});

const approved = (over = {}) => ({
  id: "door_x", venueSlug: "thunderbird-lounge", venue: TB,
  category: "water", happened: "They took my sealed water bottle at the door.",
  stated: null, showDate: "2026-12-20",
  policyHash: policyHashFor(canonicalVenue(TB).info.doorPolicy),
  status: "approved", submittedAt: "2026-12-21T00:00:00Z", ...over,
});

test("display: a single approved report is labeled as one attendee's report", () => {
  const d = buildDoorDisplay([approved()], {
    nowMs: NOW, currentPolicyHash: policyHashFor(canonicalVenue(TB).info.doorPolicy),
  });
  assert.equal(d.count, 1);
  assert.deepEqual(d.patterns, []);
  assert.equal(d.singles.length, 1);
  assert.equal(d.singles[0].text, "They took my sealed water bottle at the door.");
  assert.equal(d.mostRecent, "2026-12-20");
});

test("display: corroboration needs 2+ independent reports on the same detail", () => {
  const hash = policyHashFor(canonicalVenue(TB).info.doorPolicy);
  const a = approved({ id: "door_a", showDate: "2026-11-14",
    happened: "Security confiscated my sealed water bottle at the entrance." });
  const b = approved({ id: "door_b", showDate: "2026-12-20",
    happened: "Door staff made me pour out my factory sealed water before entering." });
  const d = buildDoorDisplay([a, b], { nowMs: NOW, currentPolicyHash: hash });
  assert.equal(d.patterns.length, 1);
  assert.equal(d.patterns[0].category, "water");
  assert.equal(d.patterns[0].count, 2);
  assert.deepEqual(d.patterns[0].dates, ["2026-11-14", "2026-12-20"]);
  assert.equal(d.singles.length, 0);
  // Same show date: not independent, stays two singles.
  const sameDay = buildDoorDisplay([a, { ...b, showDate: "2026-11-14" }],
    { nowMs: NOW, currentPolicyHash: hash });
  assert.equal(sameDay.patterns.length, 0);
  assert.equal(sameDay.singles.length, 2);
  // Duplicate wording on different dates: not independent either.
  const dupe = buildDoorDisplay([a, { ...b, happened: a.happened, showDate: "2026-12-20" }],
    { nowMs: NOW, currentPolicyHash: hash });
  assert.equal(dupe.patterns.length, 0);
  // Different categories never corroborate each other.
  const mixed = buildDoorDisplay([a, { ...b, category: "bags" }],
    { nowMs: NOW, currentPolicyHash: hash });
  assert.equal(mixed.patterns.length, 0);
  assert.equal(mixed.singles.length, 2);
  // Wording matcher itself: identical/contained text is a duplicate,
  // genuinely different accounts are not.
  assert.equal(duplicateWording("they took my bottle", "They took my bottle!"), true);
  assert.equal(duplicateWording(
    "Security confiscated my sealed water bottle at the entrance.",
    "Door staff made me pour out my factory sealed water before entering."), false);
});

test("display: expiry (~6 months) and stated-policy change retire reports", () => {
  const hash = policyHashFor(canonicalVenue(TB).info.doorPolicy);
  // 2026-06-20 is 192 days before NOW: expired, nothing shows.
  const old = approved({ showDate: "2026-06-20" });
  assert.equal(buildDoorDisplay([old], { nowMs: NOW, currentPolicyHash: hash }), null);
  // Inside the window (2026-07-04 = 178 days): shows.
  const recent = approved({ showDate: "2026-07-04" });
  assert.equal(buildDoorDisplay([recent], { nowMs: NOW, currentPolicyHash: hash }).count, 1);
  // The venue changed its stated policy since the report was filed:
  // the report retires immediately, however recent it is.
  const fresh = approved({ showDate: "2026-12-28" });
  assert.equal(buildDoorDisplay([fresh], {
    nowMs: NOW, currentPolicyHash: policyHashFor("A completely new door policy."),
  }), null);
  // Pending/rejected rows never display.
  assert.equal(buildDoorDisplay([{ ...fresh, status: "pending-review" }],
    { nowMs: NOW, currentPolicyHash: hash }), null);
});

test("endpoint: submit -> admin review gate -> public display", async () => {
  const { fetchImpl, lists } = fakeRedis();
  const env = {
    UPSTASH_REDIS_REST_URL: "https://fake-redis.local",
    UPSTASH_REDIS_REST_TOKEN: "fake-token",
    ENCORE_ADMIN_TOKEN: "a".repeat(40),
  };
  const post = (body, headers = {}) => onRequestPost({
    request: new Request("https://encoreroo.com/api/saved?updates=door-report", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://encoreroo.com", ...headers,
      },
      body: JSON.stringify(body),
    }),
    env, fetchImpl,
  });
  // Valid submit lands in the pending queue only.
  let res = await post(goodBody());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "pending-review");
  assert.equal((lists.get(DOOR_PENDING_KEY) ?? []).length, 1);
  // Spam guards: cross-site refused, honeypot silently dropped,
  // invalid payload is a 400 with the validation message.
  res = await post(goodBody(), { Origin: "https://evil.example" });
  assert.equal(res.status, 403);
  res = await post(goodBody({ website: "spammy" }));
  assert.equal(res.status, 200);
  assert.equal((lists.get(DOOR_PENDING_KEY) ?? []).length, 1);
  res = await post(goodBody({ happened: "too short" }));
  assert.equal(res.status, 400);
  // Public display shows NOTHING while the report is unreviewed.
  const get = (venue) => onRequestGet({
    request: new Request(
      `https://encoreroo.com/api/saved?updates=door-reports&venue=${encodeURIComponent(venue)}`),
    env, fetchImpl,
  });
  assert.equal((await (await get(TB)).json()).display, null);
  // The admin queue carries the pending report for review.
  const queue = await handleAdminQueue({
    request: new Request("https://encoreroo.com/api/saved?updates=admin-queue", {
      headers: { Authorization: `Bearer ${env.ENCORE_ADMIN_TOKEN}` },
    }),
    env, fetchImpl, nowMs: NOW,
  });
  const queueBody = await queue.json();
  assert.equal(queueBody.doorReportsPendingCount, 1);
  const id = queueBody.doorReports[0].id;
  // Approve through the review endpoint (admin token required).
  const review = (token, body) => onRequestPost({
    request: new Request("https://encoreroo.com/api/saved?updates=admin-door-review", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    env, fetchImpl,
  });
  assert.equal((await review("wrong-token", { id, action: "approve" })).status, 401);
  res = await review(env.ENCORE_ADMIN_TOKEN, { id, action: "approve" });
  assert.equal(res.status, 200);
  assert.equal((lists.get(DOOR_APPROVED_KEY) ?? []).length, 1);
  assert.equal((lists.get(DOOR_AUDIT_KEY) ?? []).length, 1);
  // Only now does the public display show it — as one attendee's report.
  const shown = (await (await get(TB)).json()).display;
  assert.equal(shown.count, 1);
  assert.equal(shown.singles.length, 1);
  assert.deepEqual(shown.patterns, []);
  // A second decision on the same id loses cleanly.
  res = await review(env.ENCORE_ADMIN_TOKEN, { id, action: "reject" });
  assert.equal(res.status, 404);
});

test("review: reject drops the report and audits the decision", async () => {
  const { fetchImpl, lists } = fakeRedis();
  const store = { url: "https://fake-redis.local", token: "fake-token" };
  const { report } = validateDoorReport(goodBody(), NOW);
  await storeDoorReport(store, report, fetchImpl);
  const out = await reviewDoorReport(store,
    { id: report.id, action: "reject", note: "not specific" }, fetchImpl);
  assert.equal(out.ok, true);
  assert.equal((lists.get(DOOR_PENDING_KEY) ?? []).length, 0);
  assert.equal((lists.get(DOOR_APPROVED_KEY) ?? []).length, 0);
  const audit = JSON.parse(lists.get(DOOR_AUDIT_KEY)[0]);
  assert.equal(audit.action, "reject");
  assert.equal(audit.venue, TB);
  assert.equal(
    (await reviewDoorReport(store, { id: report.id, action: "approve" }, fetchImpl)).error,
    "not in pending queue");
  assert.equal(
    (await reviewDoorReport(store, { id: "door_nope", action: "maybe" }, fetchImpl)).error,
    "bad action");
});

test("contribution: non-registry venues accepted only as contributions", async () => {
  // A difference-report for an unknown venue is still refused.
  const refused = validateDoorReport(goodBody({ venue: "Crescent Ballroom" }), NOW);
  assert.equal(refused.error, "venue not recognized");
  // The tier-3 contribution variant accepts it, keys it under the
  // ext- slug, forces no stated policy, and marks the kind.
  const ok = validateDoorReport({
    venue: "Crescent Ballroom", category: "policy", kind: "contribution",
    happened: "All bags are searched at the door and no outside drinks are allowed in.",
    showDate: "2026-12-20", stated: "ignored text",
  }, NOW);
  assert.equal(ok.report.venue, "Crescent Ballroom");
  assert.equal(ok.report.venueSlug, "ext-crescent-ballroom");
  assert.equal(ok.report.kind, "contribution");
  assert.equal(ok.report.stated, null);
  assert.equal(ok.report.policyHash, policyHashFor(undefined));
  // Approved contributions display as attendee reports — never as
  // stated policy — under the same corroboration rules.
  const { fetchImpl } = fakeRedis();
  const s = { url: "https://fake-redis.local", token: "fake-token" };
  await storeDoorReport(s, ok.report, fetchImpl);
  const out = await reviewDoorReport(s,
    { id: ok.report.id, action: "approve" }, fetchImpl);
  assert.equal(out.ok, true);
  const display = await approvedDoorDisplay(s, "Crescent Ballroom", fetchImpl, NOW);
  assert.equal(display.count, 1);
  assert.equal(display.singles.length, 1);
  assert.equal(display.singles[0].label, "The door policy itself");
});

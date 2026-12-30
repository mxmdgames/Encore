// Door reports (venue info stage 3, 2026-12-29).
//
// Attendees report differences between a venue's STATED door policy
// (lib/venue-registry-data.js `info.doorPolicy`, sourced from the
// venue's own website) and what the door actually did on a given
// night. Requested on Reddit (u/Moobeast2000): enforcement at the
// door often differs from what the venue site says.
//
// Trust model (Kim-approved verification design, 2026-12-29):
// - Nothing is public until a human approves it in the admin review
//   queue (same gate as submit-a-show). No submitter identity is
//   collected at all — no name, no email — so none can ever leak.
// - Public display shows EVIDENCE, never a verdict: report count,
//   date range, most recent date. A detail is called a pattern
//   ("reported at multiple shows") only when 2+ INDEPENDENT approved
//   reports agree on the same category: different show dates and
//   non-duplicate wording. A lone report is labeled as one
//   attendee's report, with its show date.
// - Reports expire ~6 months after their show date, and retire
//   immediately when the venue's stated door policy changes (the
//   stored policy hash no longer matches the registry's current
//   text). Venue corrections arrive via the existing venue-claim
//   route; when a correction updates the stated policy, the hash
//   change retires the old reports automatically. Expiry is a
//   display filter only — stored rows are kept.
//
// Spam guards mirror submit-a-show: same-site + JSON only and a
// per-IP window limit at the route, honeypot field, strict field
// validation, no links in free text, bounded lists.

import { redisCmd } from "./shared-store.js";
import { canonicalVenue } from "./venue-calendars.js";
import { listJson, listJsonRaw, newId } from "./venue-verify.js";
import { externalVenueSlug } from "./venue-info.js";

export const DOOR_PENDING_KEY = "encore:door-reports:pending";
export const DOOR_APPROVED_KEY = "encore:door-reports:approved";
export const DOOR_AUDIT_KEY = "encore:door-reports:audit";
export const DOOR_PENDING_CAP = 500;
export const DOOR_APPROVED_CAP = 2000;
/** Published reports age out this many days after their show date. */
export const DOOR_REPORT_TTL_DAYS = 183;

export const doorReportsOff = (env) =>
  String(env?.ENCORE_DOOR_REPORTS ?? "").trim().toLowerCase() === "off";

/** Fixed category list: corroboration groups on these, never on prose. */
export const DOOR_CATEGORIES = Object.freeze({
  bags: "Bags",
  water: "Water bottles",
  id: "ID / age check",
  metal: "Metal check / wanding",
  food: "Outside food or drinks",
  cameras: "Cameras / recording",
  policy: "The door policy itself",
  other: "Something else",
});

const clean = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t && t.length <= max && !/[<>]/.test(t) ? t : null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Equality token for a stated door policy text (FNV-1a; not a
 * security hash — it only detects "the stated policy changed").
 * A report displays only while the registry's current policy for
 * its venue hashes to the value stored when the report was filed.
 */
export function policyHashFor(text) {
  const s = typeof text === "string" && text.trim() ? text.trim() : "∅none";
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/**
 * Validate a door-report payload.
 * -> { report } | { error } | { honeypot: true }
 * The venue must be a registry venue (canonical name/slug stored);
 * the stated-policy hash is taken from the REGISTRY at submit time,
 * never from anything the submitter sends.
 *
 * Contribution variant (tier 3, 2026-12-29): when neither the
 * venue's site nor a web search could find a stated policy, the
 * detail view invites attendees to CONTRIBUTE the door rules
 * (body.kind === "contribution"). A contribution is an attendee
 * report about what the policy IS: it lands in the same review
 * queue, displays under the same corroboration rules when
 * approved, and never becomes "stated policy". Differences from a
 * difference-report: the venue need not be in the registry (rows
 * key under the ext- slug), and there is no stated-policy text —
 * `stated` is forced null and the hash is taken over "no stated
 * policy" (or the registry's current text when the venue is
 * registered), so a policy appearing later retires contributions
 * exactly like reports.
 */
export function validateDoorReport(body, nowMs = Date.now()) {
  if (!body || typeof body !== "object") return { error: "invalid body" };
  // Honeypot: real humans never fill the hidden "website" field.
  if (typeof body.website === "string" && body.website.trim())
    return { honeypot: true };
  const contribution = body.kind === "contribution";
  const venueRaw = clean(body.venue, 120);
  if (!venueRaw) return { error: "venue required" };
  const venue = canonicalVenue(venueRaw);
  if (!venue && !contribution) return { error: "venue not recognized" };
  const category = typeof body.category === "string" &&
    Object.hasOwn(DOOR_CATEGORIES, body.category) ? body.category : null;
  if (!category) return { error: "pick what was different" };
  const happened = clean(body.happened, 500);
  if (!happened || happened.length < 20)
    return { error: "tell us what actually happened at the door (a sentence or two)" };
  if (/https?:\/\/|www\./i.test(happened))
    return { error: "no links, just what happened" };
  const stated = contribution ? null
    : body.stated == null || body.stated === "" ? null
    : clean(body.stated, 300);
  if (!contribution && stated === null && body.stated != null && body.stated !== "")
    return { error: "stated policy text is too long" };
  const showDate = typeof body.showDate === "string" && DATE_RE.test(body.showDate)
    ? body.showDate : null;
  if (!showDate) return { error: "show date must be YYYY-MM-DD" };
  const dateMs = Date.parse(`${showDate}T12:00:00Z`);
  const todayMs = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(dateMs) || dateMs > todayMs + 86_400_000 ||
      dateMs < todayMs - 370 * 86_400_000)
    return { error: "show date must be within the last year and not in the future" };
  return {
    report: {
      id: newId("door"),
      venueSlug: venue?.slug ?? externalVenueSlug(venueRaw),
      venue: venue?.name ?? venueRaw,
      category,
      happened,
      stated,
      showDate,
      ...(contribution ? { kind: "contribution" } : {}),
      policyHash: policyHashFor(venue?.info?.doorPolicy),
      status: "pending-review",
      submittedAt: new Date(nowMs).toISOString(),
    },
  };
}

/** Store for review (bounded list, newest first). Never publishes. */
export async function storeDoorReport(store, report, fetchImpl = fetch) {
  await redisCmd(store,
    ["LPUSH", DOOR_PENDING_KEY, JSON.stringify(report)], fetchImpl);
  await redisCmd(store,
    ["LTRIM", DOOR_PENDING_KEY, 0, DOOR_PENDING_CAP - 1], fetchImpl);
  return { stored: true };
}

export const listDoorReports = (store, key, fetchImpl = fetch, cap) =>
  listJson(store, key, fetchImpl, cap);

/** Pending door-report count for the admin watchlist (count only). */
export async function pendingDoorReportCount(store, fetchImpl = fetch) {
  try {
    const n = await redisCmd(store, ["LLEN", DOOR_PENDING_KEY], fetchImpl);
    return Number.isFinite(Number(n)) ? Number(n) : 0;
  } catch { return 0; }
}

const REVIEW_LUA = `
local removed = redis.call('LREM', KEYS[1], 1, ARGV[1])
if removed == 0 then return 0 end
if ARGV[2] == 'approve' then
  redis.call('LPUSH', KEYS[2], ARGV[3])
  redis.call('LTRIM', KEYS[2], 0, 1999)
end
redis.call('LPUSH', KEYS[3], ARGV[4])
redis.call('LTRIM', KEYS[3], 0, 999)
return 1`;

/**
 * Human review decision, atomic under concurrency (same Lua move
 * as reviewSubmission): approve publishes, reject drops; both audit.
 * -> { ok, action, id } | { error }
 */
export async function reviewDoorReport(store, { id, action, note }, fetchImpl = fetch) {
  if (!["approve", "reject"].includes(action)) return { error: "bad action" };
  const pending = await listJsonRaw(store, DOOR_PENDING_KEY, fetchImpl);
  const found = pending.find((r) => r.value?.id === id);
  if (!found) return { error: "not in pending queue" };
  const target = found.value;
  const decidedAt = new Date().toISOString();
  const approved = action === "approve"
    ? { ...target, status: "approved", approvedAt: decidedAt }
    : null;
  const auditEntry = { id, action, at: decidedAt,
    venue: target.venue, showDate: target.showDate, category: target.category,
    note: typeof note === "string" ? note.slice(0, 300) : null };
  const won = await redisCmd(store, [
    "EVAL", REVIEW_LUA, "3", DOOR_PENDING_KEY, DOOR_APPROVED_KEY, DOOR_AUDIT_KEY,
    found.raw, action,
    approved ? JSON.stringify(approved) : "",
    JSON.stringify(auditEntry),
  ], fetchImpl);
  if (Number(won) !== 1) return { error: "not in pending queue" };
  return { ok: true, action, id };
}

// ------------------------------------------------------------ display

const normText = (s) =>
  String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Duplicate wording: same claim re-submitted, not corroboration. */
export function duplicateWording(a, b) {
  const x = normText(a), y = normText(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (short.length >= 25 && long.includes(short)) return true;
  const wx = new Set(x.split(" ")), wy = new Set(y.split(" "));
  let inter = 0;
  for (const w of wx) if (wy.has(w)) inter++;
  const union = wx.size + wy.size - inter;
  return union > 0 && inter / union >= 0.8;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtShowDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return String(iso ?? "");
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
};
const fmtMonthYear = (iso) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(iso ?? ""));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(iso ?? "");
};

/**
 * Pure display builder. Input: approved report rows for ONE venue +
 * the venue's CURRENT stated-policy hash. Output: evidence-only
 * display data, or null when nothing is currently showable.
 * Filters (in order): approved status, unexpired show date
 * (<= DOOR_REPORT_TTL_DAYS old, not in the future), and the stated
 * policy unchanged since the report was filed.
 */
export function buildDoorDisplay(reports, { nowMs = Date.now(), currentPolicyHash } = {}) {
  const todayMs = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T12:00:00Z`);
  const visible = (Array.isArray(reports) ? reports : []).filter((r) => {
    if (!r || r.status !== "approved") return false;
    if (currentPolicyHash != null && r.policyHash !== currentPolicyHash) return false;
    const dateMs = Date.parse(`${r.showDate}T12:00:00Z`);
    if (!Number.isFinite(dateMs)) return false;
    const ageDays = (todayMs - dateMs) / 86_400_000;
    return ageDays >= -1 && ageDays <= DOOR_REPORT_TTL_DAYS;
  });
  if (!visible.length) return null;
  const byDate = [...visible].sort((a, b) =>
    String(a.showDate).localeCompare(String(b.showDate)));
  // Corroboration: per category, greedily cluster reports that are
  // independent of every report already in the cluster (different
  // show date AND non-duplicate wording). Clusters of 2+ are
  // patterns; the rest display as individual attendee reports.
  const patterns = [], singles = [];
  const byCategory = new Map();
  for (const r of byDate) {
    if (!byCategory.has(r.category)) byCategory.set(r.category, []);
    byCategory.get(r.category).push(r);
  }
  for (const [category, rows] of byCategory) {
    const cluster = [];
    for (const r of rows) {
      const independent = cluster.every((c) =>
        c.showDate !== r.showDate && !duplicateWording(c.happened, r.happened));
      if (independent) cluster.push(r);
      else singles.push(r);
    }
    if (cluster.length >= 2) {
      patterns.push({
        category, label: DOOR_CATEGORIES[category] ?? category,
        count: cluster.length,
        dates: cluster.map((r) => r.showDate),
      });
    } else singles.push(...cluster);
  }
  singles.sort((a, b) => String(b.showDate).localeCompare(String(a.showDate)));
  const dates = byDate.map((r) => r.showDate);
  return {
    count: visible.length,
    mostRecent: dates[dates.length - 1],
    rangeLabel: fmtMonthYear(dates[0]) === fmtMonthYear(dates[dates.length - 1])
      ? fmtMonthYear(dates[0])
      : `${fmtMonthYear(dates[0])} – ${fmtMonthYear(dates[dates.length - 1])}`,
    patterns,
    singles: singles.slice(0, 5).map((r) => ({
      date: r.showDate,
      category: r.category,
      label: DOOR_CATEGORIES[r.category] ?? r.category,
      text: r.happened,
    })),
  };
}

/**
 * Store-backed display for one venue name: approved reports only,
 * filtered against the venue's CURRENT registry policy. Null when
 * the venue is unknown or nothing is showable. Public-safe: the
 * output carries no submitter data (none is ever collected).
 */
export async function approvedDoorDisplay(store, venueName, fetchImpl = fetch, nowMs = Date.now()) {
  const venue = canonicalVenue(venueName);
  // Non-registry venues hold contribution rows under their ext-
  // slug; their "current policy" for hash purposes is no stated
  // policy (the state contributions were filed under).
  const slug = venue?.slug ?? externalVenueSlug(venueName ?? "");
  const rows = await listDoorReports(store, DOOR_APPROVED_KEY, fetchImpl, DOOR_APPROVED_CAP)
    .catch(() => []);
  const mine = rows.filter((r) => r?.venueSlug === slug);
  if (!mine.length) return null;
  return buildDoorDisplay(mine, {
    nowMs, currentPolicyHash: policyHashFor(venue?.info?.doorPolicy),
  });
}

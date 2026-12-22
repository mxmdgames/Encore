// Daily email-updates checker (2026-12-15).
//
// Cron (vercel.json, once daily) -> GET /api/saved?updates=check
// with Authorization: Bearer $CRON_SECRET (Vercel sends this when
// the env var exists). No secret configured = endpoint refuses:
// the checker is never publicly triggerable.
//
// Rules: check ONLY artists/venues someone CONFIRMED a
// subscription to (double opt-in, lib/updates.js); one schedule
// lookup per distinct artist per run
// (deduped across subscribers, sequential with jitter so Songkick
// never sees a burst). Email cadence (2026-12-21): (1) an
// immediate welcome update on confirmation listing the current
// upcoming dates for the just-confirmed favorites (seeds
// seen-dates, so those shows never re-trigger as "new"); (2) a
// new-date digest when a NEW date appears near the subscriber's
// city; (3) a weekly reminder of favorites + their upcoming
// dates, at most once per 7 days, never on top of a digest the
// same run. One email per subscriber per run max; re-running
// the same day is idempotent (seen-dates + pending keys dedupe).
//
// Sending: RESEND_API_KEY present -> Resend API. Records with
// unconfirmed subscriptions get a CONFIRMATION email (first email
// a pending address ever receives — never a digest); only
// status:"active" records are checked or digested. Token rotation
// commits only after a confirmed send, with the previous
// unsubscribe token kept as a grace-window index. Absent (domain
// still merging) -> dry-run for active records: would-send items
// accumulate in record.pending (never marked notified, never
// dropped) and a capped dry-run log in Redis; pending records
// are untouched until sending exists to confirm them.

import {
  CONFIRM_MAX_ATTEMPTS, commitConfirmToken, commitUnsubscribeToken,
  confirmAttempts, expirePending, isUndeliverableEmail,
  listSubscriptions, pendingSubscriptions, prepareToken, redisCmd,
  saveSubscription, sha256Hex, stripControlChars, subscriptionKey,
} from "./updates.js";
import { getArtistSchedule, getSourceEvents, norm } from "./zz-source-adapters.js";
import { geocode } from "./geo.js";
import { affiliateHref, affiliateConfigFromEnv } from "./affiliate.js";
import { haversineMiles, membershipKey } from "./membership.js";
import { recordApiError } from "./observability.js";
import { sameVenue } from "./venue-calendars.js";
import { phoenixDay } from "./usage-meter.js";

export const CHECK_CAPS = {
  artists: 100, venues: 50, emails: 200, dryRunLog: 50, seenPerSub: 300,
};
const CLUB_MILES = 50, FESTIVAL_MILES = 100;

// Env values pasted into dashboards often carry surrounding
// quotes/whitespace, a "Bearer " prefix, a "RESEND_API_KEY="
// label, markdown backticks, or trailing copied text. Any of
// those makes the value an invalid Resend key, and
// unauthenticated requests never appear in that team's logs
// (2026-12-21 zero-logs incident), so normalize before use and
// before every "configured" check. When a Resend-shaped token
// (re_...) is present anywhere in the value, extract the
// longest one and use only that.
export const cleanSecret = (v) => {
  const s = String(v ?? "").trim();
  const tokens = s.match(/re_[A-Za-z0-9_-]{8,}/g);
  if (tokens?.length)
    return tokens.sort((a, b) => b.length - a.length)[0];
  const m = s.match(/^(["'`])([\s\S]*)\1$/);
  return (m ? m[2] : s).trim()
    .replace(/^[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "")
    .replace(/^Bearer\s+/i, "")
    .trim();
};


export const eventKey = (e) =>
  `${e.date}|${norm(e.venue)}|${norm(e.city)}|${e.state ?? e.country ?? ""}`;

const subId = (s) =>
  `${s.kind}:${norm(s.name)}:${norm(s.city ?? "")}:${s.state ?? ""}`;

/** Near subscriber city: coords+radius, else exact city+state. */
export function isNear(event, sub, center) {
  if (center && event.lat != null && event.lng != null) {
    const miles = haversineMiles(center.lat, center.lng, event.lat, event.lng);
    return miles <= (event.isFestival ? FESTIVAL_MILES : CLUB_MILES);
  }
  return Boolean(sub.city && event.city &&
    membershipKey(event.city, event.state) === membershipKey(sub.city, sub.state));
}

/**
 * Diff one subscription against its current near events.
 * Returns {seeded, fresh:[events], seen:[keys]} — seeded=true on
 * first run (no triggers, everything becomes seen).
 */
export function diffSubscription(sub, nearEvents, today, sources = null,
  incompleteSources = []) {
  const seen = new Set(sub.seen ?? []);
  const seeded = !sub.seededAt;
  // Per-source seeding (2026-12-21 JamBase artist lane): a lane that
  // answers for the first time on an already-seeded subscription
  // seeds its existing dates silently — only dates that appear
  // AFTER that lane's first answer can trigger. Legacy artist subs
  // were seeded by Songkick alone; venue subs (sources null) keep
  // the original behavior. A lane that is down is absent from
  // `sources`, so it seeds on its first successful answer instead.
  const seededSources = new Set(sub.seededSources ??
    (sub.kind === "artist" && sub.seededAt ? ["Songkick"] : []));
  const newSources = new Set((sources ?? [])
    .filter((src) => !seededSources.has(src)));
  // Truncated first answer: suppress that lane's dates but do NOT
  // mark it seeded — its tail seeds silently on the first complete
  // answer instead of blasting as new (QA 2026-12-21).
  for (const src of incompleteSources ?? [])
    if (!seededSources.has(src)) newSources.add(src);
  const fresh = [];
  for (const e of nearEvents) {
    const key = eventKey(e);
    if (!seen.has(key) && !seeded && e.date >= today &&
        !newSources.has(e.source)) fresh.push(e);
    seen.add(key);
  }
  for (const src of sources ?? []) seededSources.add(src);
  // Prune past dates so seen stays bounded.
  const kept = [...seen].filter((k) => k.slice(0, 10) >= today)
    .slice(-CHECK_CAPS.seenPerSub);
  return { seeded, fresh, seen: kept,
    seededSources: [...seededSources] };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtDate = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d) ? iso
    : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

// Explicit kind in every label (Reddit feedback 2026-12-21):
// "artist X" / "venue Y", never a bare name the reader has to
// guess at.
export const subLabel = (s) => s.kind === "artist"
  ? `artist ${s.name}${s.city ? ` near ${s.city}` : ""}`
  : `venue ${s.name}${s.city ? ` (${s.city})` : ""}`;

const favoriteOf = (it) => it.favorite ?? {
  kind: it.kind ?? "artist",
  name: it.kind === "venue"
    ? String(it.label ?? "").split(" at ").slice(1).join(" at ") || it.venue || "Venue"
    : it.label ?? "Artist",
  city: it.nearCity ?? it.city ?? null,
};
const favoriteKey = (f) =>
  `${f.kind}:${norm(f.name)}:${norm(f.city ?? "")}`;
export const MAX_PER_FAVORITE = 8;
export const MAX_LISTED_TOTAL = 24;

/**
 * Group digest items by favorite, artist sections first, each
 * capped so one busy venue calendar cannot crowd out an artist
 * (Reddit feedback 2026-12-21: 20 MIM shows buried the artist
 * the user actually hearted). New-date digests list everything
 * (pending items are cleared on send, capping would drop
 * alerts); welcome/weekly cap per favorite with honest counts.
 */
export function groupItems(items, { capPerFavorite = MAX_PER_FAVORITE } = {}) {
  const groups = new Map();
  for (const it of items) {
    const favorite = favoriteOf(it);
    const key = favoriteKey(favorite);
    if (!groups.has(key))
      groups.set(key, { favorite, items: [], total: it.favoriteTotal ?? null });
    const g = groups.get(key);
    g.items.push(it);
    if (it.favoriteTotal != null)
      g.total = Math.max(g.total ?? 0, it.favoriteTotal);
  }
  const ordered = [...groups.values()].sort((a, b) =>
    (a.favorite.kind === b.favorite.kind ? 0
      : a.favorite.kind === "artist" ? -1 : 1));
  for (const g of ordered) {
    g.items.sort((a, b) => a.date.localeCompare(b.date) ||
      String(a.time ?? "").localeCompare(String(b.time ?? "")));
    g.total = Math.max(g.total ?? 0, g.items.length);
    g.shown = capPerFavorite == null
      ? g.items : g.items.slice(0, capPerFavorite);
  }
  return ordered;
}

/**
 * Digest email {subject, text, html} for one subscriber.
 * kind: "new" (new-date digest, default), "welcome" (immediate
 * update on confirmation: current upcoming dates for the
 * just-confirmed favorites), "weekly" (once-a-week reminder of
 * favorites + upcoming dates). subs names the favorites so the
 * welcome/weekly emails are honest even with zero upcoming dates.
 */
export function composeDigest(items, { baseUrl, unsubscribeUrl, affiliateConfig = {}, kind = "new", subs = [] }) {
  const lines = items.map((it) => {
    const where = [it.venue, it.city, it.state].filter(Boolean).join(", ");
    const seller = it.ticketSource ?? it.source;
    const aff0 = it.url ? affiliateHref(it.url, seller, affiliateConfig) : { href: it.url, paid: false };
    const slug = {"StubHub":"stubhub","Vivid Seats":"vivid-seats","Ticketmaster":"ticketmaster","SeatGeek":"seatgeek","Eventbrite":"eventbrite","Dice":"dice","Songkick":"songkick","TicketWeb":"ticketweb","JamBase":"jambase"}[seller] ?? "other";
    const aff = it.url ? { href: `${baseUrl}/out/${slug}/email?u=${encodeURIComponent(it.url)}`, paid: aff0.paid } : aff0;
    return { ...it, url: aff.href, paid: aff.paid, where, when: fmtDate(it.date) };
  });
  const favs = subs.map((x) => stripControlChars(subLabel(x)));
  const groups = groupItems(lines,
    { capPerFavorite: kind === "new" ? null : MAX_PER_FAVORITE });
  const shownCount = groups.reduce((n, g) => n + g.shown.length, 0);
  const groupHeading = (g) => {
    const f = g.favorite;
    const base = `${f.kind === "artist" ? "Artist" : "Venue"}: ${stripControlChars(f.name)}`;
    return g.total > g.shown.length
      ? `${base} (showing ${g.shown.length} of ${g.total} upcoming${f.kind === "venue" ? ` at ${stripControlChars(f.name)}` : ""})`
      : base;
  };
  const heading = kind === "welcome"
    ? "You're in — here's what's coming up"
    : kind === "weekly"
      ? "Your Encore favorites this week"
      : "New shows from your Encore hearts";
  const subject = stripControlChars(kind === "welcome"
    ? (items.length
      ? `You're confirmed — ${shownCount} upcoming ${shownCount === 1 ? "date" : "dates"} for your Encore favorites`
      : "You're confirmed on Encore")
    : kind === "weekly"
      ? (items.length
        ? `Your Encore favorites: ${shownCount} upcoming ${shownCount === 1 ? "date" : "dates"}`
        : "Your Encore favorites this week")
      : items.length === 1
        ? `${items[0].label} — new date near ${items[0].nearCity}`
        : `${items.length} new dates near you on Encore`);
  const intro = kind === "welcome"
    ? [`You're confirmed for updates on: ${favs.join("; ")}.`,
       items.length
         ? "Current upcoming dates near you:"
         : "No upcoming dates near you right now — we'll email you as soon as one is announced."]
    : kind === "weekly"
      ? [`Your weekly reminder for: ${favs.join("; ")}.`,
         items.length
           ? "Upcoming dates near you:"
           : "No upcoming dates near you right now — we'll email you as soon as one is announced."]
      : [];
  const footer = kind === "new"
    ? "You only get this when a new date appears, plus a weekly favorites reminder. No spam."
    : "New-date alerts as they are announced, plus this weekly favorites reminder. No spam.";
  const anyPaid = lines.some((l) => l.paid);
  const text = [
    `${heading}:`, "",
    ...intro.flatMap((l) => [l, ""]),
    ...(anyPaid ? ["Ticket links in this email are paid links: Encore may earn a commission if you buy through them, at no extra cost to you.", ""] : []),
    ...groups.flatMap((g) => [
      groupHeading(g), "",
      ...g.shown.flatMap((l) => [
        `${l.label} — ${l.when}${l.time ? ` ${l.time}` : ""}`,
        `  ${l.where}`,
        ...(l.url ? [`  Tickets: ${l.url}`] : []),
        `  Encore: ${l.shareUrl}`, "",
      ]),
    ]),
    footer,
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");
  const html = `<div style="background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:24px">` +
    `<h1 style="font-size:20px">${esc(heading)}</h1>` +
    intro.map((l) => `<p>${esc(l)}</p>`).join("") +
    (anyPaid ? `<p style="color:#b3b3b3;font-size:13px">Ticket links in this email are paid links: Encore may earn a commission if you buy through them, at no extra cost to you.</p>` : "") +
    groups.map((g) =>
      `<h2 style="font-size:16px;margin:24px 0 4px">${esc(groupHeading(g))}</h2>` +
      g.shown.map((l) =>
        `<p style="margin:16px 0"><strong>${esc(l.label)}</strong><br>${esc(l.when)}${l.time ? ` ${esc(l.time)}` : ""}<br>${esc(l.where)}<br>` +
        (l.url ? `<a href="${esc(l.url)}" style="color:#1db954">Tickets</a> · ` : "") +
        `<a href="${esc(l.shareUrl)}" style="color:#1db954">View on Encore</a></p>`).join("")).join("") +
    `<p style="color:#b3b3b3;font-size:13px">${esc(footer)}<br>` +
    `<a href="${esc(unsubscribeUrl)}" style="color:#b3b3b3">Unsubscribe</a></p></div>`;
  // RFC 8058 one-click unsubscribe for bulk mail (digest,
  // welcome, weekly). The unsubscribe route accepts the token
  // in the query on POST, which is exactly what mail clients
  // send. Confirmation mail deliberately omits these headers:
  // it is transactional, and a client-offered Unsubscribe
  // button there would compete with Confirm.
  const headers = unsubscribeUrl ? {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  } : undefined;
  return { subject, text, html, headers };
}

/** Confirmation email {subject, text, html} for pending subs. */
export function composeConfirmation(subs, { confirmUrl, unsubscribeUrl }) {
  const lines = subs.map((s) => subLabel(s));
  const subject = "Confirm your Encore email updates";
  const text = [
    "Someone (hopefully you) asked Encore to email updates for exactly this:",
    "",
    ...lines.map((l) => `  - ${stripControlChars(l)}`),
    "",
    `Confirm: ${confirmUrl}`,
    "",
    "If this wasn't you, ignore this email — nothing is active",
    "until you confirm, and you won't be emailed again about it.",
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");
  const html = `<div style="background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:24px">` +
    `<h1 style="font-size:20px">Confirm your Encore email updates</h1>` +
    `<p>Someone (hopefully you) asked Encore to email updates for exactly this:</p><ul>` +
    lines.map((l) => `<li>${esc(stripControlChars(l))}</li>`).join("") +
    `</ul><p><a href="${esc(confirmUrl)}" style="background:#1db954;color:#000;padding:10px 18px;border-radius:999px;font-weight:700;text-decoration:none">Confirm updates</a></p>` +
    `<p style="color:#b3b3b3;font-size:13px">If this wasn't you, ignore this email — nothing is active until you confirm.<br>` +
    `<a href="${esc(unsubscribeUrl)}" style="color:#b3b3b3">Unsubscribe</a></p></div>`;
  return { subject, text, html };
}

const shareUrlFor = (baseUrl, sub) => {
  const p = new URLSearchParams();
  if (sub.city) p.set("city", sub.city);
  if (sub.state) p.set("state", sub.state);
  return `${baseUrl}/?${p}`;
};

const toItem = (sub, e, baseUrl) => ({
  key: `${subId(sub)}|${eventKey(e)}`,
  kind: sub.kind,
  favorite: { kind: sub.kind, name: sub.name, city: sub.city ?? null, state: sub.state ?? null },
  label: sub.kind === "artist" ? sub.name : `${e.artist || e.name} at ${sub.name}`,
  date: e.date, time: e.time ?? null, venue: e.venue ?? null,
  city: e.city ?? null, state: e.state ?? null,
  url: typeof e.url === "string" && e.url.startsWith("https://") ? e.url : null,
  ticketSource: e.ticketSource ?? e.source ?? null,
  nearCity: sub.city ?? e.city ?? "you",
  shareUrl: shareUrlFor(baseUrl, sub),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const WEEKLY_MS = 7 * 86_400_000;
const MAX_LISTED = MAX_LISTED_TOTAL;

/** Upcoming near events for one sub -> digest items (sorted). */
export function collectUpcoming(sub, nearEvents, baseUrl, today) {
  return (nearEvents ?? [])
    .filter((e) => e.date >= today)
    .map((e) => toItem(sub, e, baseUrl))
    .sort((a, b) => a.date.localeCompare(b.date) ||
      String(a.time ?? "").localeCompare(String(b.time ?? "")));
}

/**
 * Merge item lists, dedupe same show via artist+venue subs
 * (artist item wins, so the hearted artist keeps the show),
 * cap per favorite then total. Each kept item carries
 * favoriteTotal (deduped count for its favorite before caps)
 * so the email can say "showing 8 of 23 upcoming".
 */
export function mergeItems(lists) {
  const byShow = new Map();
  for (const item of lists.flat()) {
    const k = `${item.date}|${norm(item.venue ?? "")}|${norm(item.city ?? "")}`;
    const prev = byShow.get(k);
    if (!prev || (prev.kind !== "artist" && item.kind === "artist"))
      byShow.set(k, item);
  }
  const totals = new Map();
  for (const item of byShow.values()) {
    const fk = favoriteKey(favoriteOf(item));
    totals.set(fk, (totals.get(fk) ?? 0) + 1);
  }
  const perFavorite = new Map();
  const kept = [];
  const sorted = [...byShow.values()].sort((a, b) =>
    (a.kind === b.kind ? 0 : a.kind === "artist" ? -1 : 1) ||
    a.date.localeCompare(b.date) ||
    String(a.time ?? "").localeCompare(String(b.time ?? "")));
  for (const item of sorted) {
    const fk = favoriteKey(favoriteOf(item));
    const n = perFavorite.get(fk) ?? 0;
    if (n >= MAX_PER_FAVORITE || kept.length >= MAX_LISTED) continue;
    perFavorite.set(fk, n + 1);
    kept.push({ ...item, favoriteTotal: totals.get(fk) });
  }
  return kept;
}

async function centerForSub(sub, geocodeImpl, fetchImpl) {
  if (!sub.city) return null;
  try {
    const res = await geocodeImpl(
      sub.state ? `${sub.city}, ${sub.state}` : sub.city, { fetchImpl });
    const place = res?.place ?? (Array.isArray(res) ? res[0] : res);
    if (place && Number.isFinite(place.lat) && Number.isFinite(place.lng))
      return { lat: place.lat, lng: place.lng };
  } catch { /* exact-city fallback in isNear */ }
  return null;
}

/**
 * Current near events for one subscription, looked up live.
 * Returns events[] or null when the lookup itself failed
 * (down/timeout) — ambiguous/no-exact artist is an honest empty,
 * and seeding then means a later-resolved date triggers a
 * new-date digest instead of being silently swallowed.
 */
async function lookupNearEvents(sub, {
  fetchImpl, now, env, scheduleImpl, sourceImpl, geocodeImpl,
}) {
  if (sub.kind === "artist") {
    let res;
    try {
      res = await withTimeout(
        scheduleImpl(sub.name, { fetchImpl, now, env }), LOOKUP_TIMEOUT_MS);
    } catch { return null; }
    if (res.status === "down" || res.status === "timeout") return null;
    // Degraded-empty is not proof of no dates: one lane empty, the
    // other down. Welcome must retry, never send a false
    // "no upcoming dates" or seed on it (QA 2026-12-21).
    if (res.status === "empty" && res.degraded) return null;
    const events = res.status === "ok" || res.status === "empty"
      ? res.events : [];
    const center = await centerForSub(sub, geocodeImpl, fetchImpl);
    return { events: events.filter((e) => isNear(e, sub, center)),
      sources: res.sources ?? ["Songkick"],
      incompleteSources: res.incompleteSources ?? [] };
  }
  // Venue pools in parallel (sequential 3x8s blew the checker
  // budget); all-fail is a failed lookup, never an honest empty.
  const results = await Promise.all(["songkick", "jambase", "venue"].map(
    async (source) => {
      try {
        const res = await withTimeout(sourceImpl(source,
          { city: sub.city ?? "", state: sub.state ?? undefined },
          { fetchImpl, now, env }), LOOKUP_TIMEOUT_MS);
        return res.status === "ok" || res.status === "empty" ? res : null;
      } catch { return null; }
    }));
  const answered = results.filter(Boolean);
  if (!answered.length) return null;
  const pools = answered.flatMap((r) => r.events);
  const seenKeys = new Set();
  return { sources: null, incompleteSources: [], events: pools.filter((e) => {
    if (!sameVenue(e.venue, sub.name)) return false;
    const k = eventKey(e);
    if (seenKeys.has(k)) return false;
    seenKeys.add(k);
    return true;
  }) };
}

/**
 * Immediate welcome update: email the current upcoming dates
 * for every subscription flagged welcomePending (just
 * confirmed), then seed those subs so the listed shows never
 * re-trigger as "new". Called from the confirm route right
 * after confirmation, and retried by the daily checker when
 * the immediate attempt could not send. On any failure the
 * flags stay set — nothing is seeded silently.
 * Returns "sent" | "none" | "unconfigured" | "lookup_failed" | "failed".
 */
export async function sendWelcomeUpdate({
  store, env = {}, emailHash, fetchImpl = fetch, now = Date.now(),
  scheduleImpl = getArtistSchedule, sourceImpl = getSourceEvents,
  geocodeImpl = geocode, record: givenRecord = null,
  prefetched = null,
} = {}) {
  if (!cleanSecret(env.RESEND_API_KEY)) return "unconfigured";
  let record = givenRecord;
  if (!record) {
    const raw = await redisCmd(store,
      ["GET", `encore:updates:sub:${emailHash}`], fetchImpl);
    if (!raw) return "none";
    record = JSON.parse(raw);
  }
  if (record.confirmSuppressedAt || isUndeliverableEmail(record.email))
    return "suppressed";
  const pendingKeys = new Set(record.welcomePending ?? []);
  const subs = (record.subscriptions ?? [])
    .filter((sub) => pendingKeys.has(subscriptionKey(sub)));
  if (record.status !== "active" || !subs.length) return "none";
  const today = new Date(now).toISOString().slice(0, 10);
  const nowIso = new Date(now).toISOString();
  const baseUrl = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
  const lists = [];
  const nearBySub = new Map();
  for (const sub of subs) {
    let near = prefetched?.get(subscriptionKey(sub));
    if (near === undefined)
      near = await lookupNearEvents(sub, {
        fetchImpl, now, env, scheduleImpl, sourceImpl, geocodeImpl,
      });
    if (near === null) return "lookup_failed"; // retry next run
    if (Array.isArray(near)) near = { events: near, sources: null };
    if (near.degradedEmpty) return "lookup_failed"; // retry, no false empty
    nearBySub.set(sub, near);
    lists.push(collectUpcoming(sub, near.events, baseUrl, today));
  }
  const unsub = await prepareToken();
  const message = composeDigest(mergeItems(lists), {
    baseUrl, kind: "welcome", subs,
    affiliateConfig: affiliateConfigFromEnv(env),
    unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
  });
  const result = await sendResend(env, record.email, message, fetchImpl, store);
  if (!result.ok) return "failed"; // flags kept; checker retries
  await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
  for (const sub of subs) {
    const near = nearBySub.get(sub);
    const { seen, seededSources } = diffSubscription(
      sub, near.events, today, near.sources, near.incompleteSources);
    sub.seen = seen;
    sub.seededSources = seededSources;
    sub.seededAt = sub.seededAt ?? nowIso;
  }
  record.welcomePending = (record.welcomePending ?? [])
    .filter((k) => !pendingKeys.has(k));
  record.lastEmailedAt = nowIso;
  record.updatedAt = nowIso;
  await saveSubscription(store, emailHash, record, fetchImpl);
  return "sent";
}


// Confirmation failure bookkeeping (2026-12-21): every failed
// confirmation send is recorded aggregate-safe on the record
// (status + Resend error name only, never the address) and
// counts toward the attempt cap, so permanent failures stop
// after CONFIRM_MAX_ATTEMPTS sends total. A 422 alone does
// NOT suppress (review 2026-12-21): a broken sender config
// 422s every recipient, and suppressing on that would
// mass-suppress real subscribers. Suppression is reserved
// for addresses that fail local/reserved validation
// (suppressUndeliverable), which a sender fault cannot cause.
function noteConfirmFailure(record, result, nowIso) {
  record.confirmFailures = (Number(record.confirmFailures) || 0) + 1;
  record.confirmAttempts = confirmAttempts(record) + 1;
  record.lastConfirmError = {
    status: result.status || 0,
    errorName: result.errorName ?? null,
    at: nowIso,
  };
}

// Delete the confirm-token index when a pending set expires,
// so a stale confirm link cannot activate anything.
async function deleteConfirmIndex(store, confirmTokenHash, fetchImpl) {
  if (confirmTokenHash)
    await redisCmd(store,
      ["DEL", `encore:updates:ctok:${confirmTokenHash}`],
      fetchImpl).catch(() => {});
}

// Bound one lookup so a single hung source cannot eat the
// whole checker budget (review 2026-12-21).
export const LOOKUP_TIMEOUT_MS = 8_000;
function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("lookup_timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Migration on read: a stored address that can never receive
// mail (reserved domain / now-invalid syntax, stored under the
// old loose validation) is suppressed without burning a send
// attempt. Returns true when the record is suppressed.
function suppressUndeliverable(record, nowIso) {
  if (record.confirmSuppressedAt) return true;
  if (!isUndeliverableEmail(record.email)) return false;
  record.confirmSuppressedAt = nowIso;
  record.lastConfirmError = {
    status: 422, errorName: "validation_error",
    reason: "undeliverable_address", at: nowIso,
  };
  return true;
}

// Checker confirmations count in email_confirm_sent too
// (2026-12-21: the counter previously only incremented on the
// subscribe route, so checker sends were invisible in it).
async function countConfirmSent(store, fetchImpl, now) {
  if (!store) return;
  const day = phoenixDay(now);
  await redisCmd(store, ["HINCRBY", `encore:stats:${day}`,
    "email_confirm_sent", "1"], fetchImpl).catch(() => {});
}

/**
 * Run one check. Deps injectable for tests. Returns counts only —
 * never emails or addresses.
 *
 * Time budget (2026-12-21): the manual run timed out at the
 * platform's 30s after a 422. The checker now works to a
 * deadline (default 20s, leaving headroom for the route's
 * cache-warm/usage-report tail): lookup phases stop starting
 * new lookups past the deadline, and the per-record loop
 * defers unprocessed records to the next run. Progress is
 * committed per record as it goes (each record saves before
 * the next starts), so a budgeted stop loses nothing and
 * one-email-per-subscriber/seeding/caps are unchanged.
 */
export const CHECK_TIME_BUDGET_MS = 20_000;

export async function runUpdatesCheck({
  store, env = {}, fetchImpl = fetch, now = Date.now(),
  scheduleImpl = getArtistSchedule, sourceImpl = getSourceEvents,
  geocodeImpl = geocode, sleepImpl = sleep, randomImpl = Math.random,
  timeBudgetMs = CHECK_TIME_BUDGET_MS, clockImpl = Date.now,
  lookupTimeoutMs = LOOKUP_TIMEOUT_MS,
} = {}) {
  const deadline = clockImpl() + timeBudgetMs;
  const outOfTime = () => clockImpl() >= deadline;
  // A lookup may never outlive the budget: its timeout is capped
  // at the remaining time, not restarted at the full lookup cap.
  const remainingMs = () => Math.max(0, deadline - clockImpl());
  const boundedTimeout = () => Math.min(lookupTimeoutMs, remainingMs());
  const today = new Date(now).toISOString().slice(0, 10);
  const nowIso = new Date(now).toISOString();
  const baseUrl = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
  const canSend = Boolean(cleanSecret(env.RESEND_API_KEY));
  const stats = {
    subscribers: 0, artistsChecked: 0, venuesChecked: 0,
    seeded: 0, freshItems: 0, digests: 0, sent: 0, confirmations: 0,
    welcome: 0, weekly: 0, pendingExpired: 0, suppressed: 0,
    deferred: 0, timedOut: false,
    dryRun: !canSend,
    lookupFailures: 0, capped: false,
  };
  const records = await listSubscriptions(store, fetchImpl);
  stats.subscribers = records.length;
  if (!records.length) return stats;

  // Rotate record order by day (review 2026-12-21): with a
  // time budget, a fixed order starves the tail forever when
  // lookups eat the budget daily. Rotation plus the
  // confirmations-first phase below guarantee every record
  // reaches the front regularly.
  const rotateBy = records.length
    ? Math.floor(now / 86_400_000) % records.length : 0;
  const ordered = [...records.slice(rotateBy), ...records.slice(0, rotateBy)];
  const emailsLeft = () =>
    stats.sent + stats.confirmations + stats.welcome + stats.weekly
      < CHECK_CAPS.emails;
  const confirmSentHashes = new Set();

  // Phase A — expiry, suppression, confirmations FIRST, before
  // any artist/venue lookups (review 2026-12-21): these are
  // cheap, need no source data, and must never be starved by
  // slow lookups. Each record saves incrementally.
  for (const { emailHash, record } of ordered) {
    if (outOfTime()) { stats.timedOut = true; stats.deferred++; continue; }
    let dirty = false;
    const wasSuppressed = Boolean(record.confirmSuppressedAt);
    const preExpireCtok = record.confirmTokenHash;
    if (pendingSubscriptions(record).length &&
        expirePending(record, now)) {
      stats.pendingExpired++;
      dirty = true;
      await deleteConfirmIndex(store, preExpireCtok, fetchImpl);
    } else if (suppressUndeliverable(record, nowIso)) {
      if (!wasSuppressed) { stats.suppressed++; dirty = true; }
    }
    const pendingSubs = pendingSubscriptions(record);
    // Double opt-in gate: at most daily, at most
    // CONFIRM_MAX_ATTEMPTS sends total (failures count), never
    // when suppressed — an ignored confirmation stops nagging.
    if (pendingSubs.length && canSend && emailsLeft() &&
        !record.confirmSuppressedAt &&
        confirmAttempts(record) < CONFIRM_MAX_ATTEMPTS) {
      let sentAt = Date.parse(record.confirmSentAt ?? "") || 0;
      if (sentAt > now + 300_000) sentAt = 0; // corrupt future stamp
      const due = !sentAt || now - sentAt >= 86_400_000;
      if (due) {
        const confirm = await prepareToken();
        const unsub = await prepareToken();
        const email = composeConfirmation(pendingSubs, {
          confirmUrl: `${baseUrl}/api/saved?updates=confirm&token=${confirm.token}`,
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
        });
        const result = await sendResend(env, record.email, email, fetchImpl, store);
        if (result.ok) {
          await commitConfirmToken(store, emailHash, record, confirm, fetchImpl);
          await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
          record.confirmAttempts = confirmAttempts(record) + 1;
          record.confirmSentAt = nowIso;
          record.lastEmailedAt = nowIso;
          stats.confirmations++;
          await countConfirmSent(store, fetchImpl, now);
          confirmSentHashes.add(emailHash);
        } else {
          noteConfirmFailure(record, result, nowIso);
        }
        dirty = true;
      }
    }
    if (dirty) {
      record.updatedAt = nowIso;
      await saveSubscription(store, emailHash, record, fetchImpl);
    }
  }

  // Dedupe lookups: distinct artists, distinct venue+city, city centers.
  const artistNames = new Map(); // norm -> display name
  const venueSubs = new Map(); // norm venue|city|state -> sub sample
  const venueKey = (s) =>
    `${norm(s.name)}|${norm(s.city ?? "")}|${String(s.state ?? "").toUpperCase()}`;
  for (const { record } of ordered) {
    if (record.status !== "active") continue; // unconfirmed: never checked
    for (const s of record.subscriptions ?? []) {
      if (s.kind === "artist") artistNames.set(norm(s.name), s.name);
      else if (s.kind === "venue")
        venueSubs.set(venueKey(s), s);
    }
  }

  const schedules = new Map(); // norm artist -> events[] | null (failed)
  let first = true;
  for (const [key, name] of artistNames) {
    if (outOfTime()) { stats.timedOut = true; break; }
    if (stats.artistsChecked >= CHECK_CAPS.artists) { stats.capped = true; break; }
    if (!first) await sleepImpl(Math.min(250 + randomImpl() * 500, remainingMs())); // jitter, no bursts
    if (outOfTime()) { stats.timedOut = true; break; }
    first = false;
    stats.artistsChecked++;
    try {
      const res = await withTimeout(
        scheduleImpl(name, { fetchImpl, now, env }), boundedTimeout());
      // ambiguous/no_exact/down: cannot attribute dates honestly.
      schedules.set(key, res.status === "ok" || res.status === "empty"
        ? { events: res.events, sources: res.sources ?? ["Songkick"],
            incompleteSources: res.incompleteSources ?? [],
            degradedEmpty: res.status === "empty" && Boolean(res.degraded) }
        : null);
      if (schedules.get(key) === null) stats.lookupFailures++;
    } catch { schedules.set(key, null); stats.lookupFailures++; }
  }

  const venueEvents = new Map(); // venue key -> {events,degradedEmpty} | null
  // One city pool serves every venue sub in that city/state: fetch
  // the three lanes once per city (in parallel), filter per venue.
  const cityPools = new Map(); // city|state -> {events,answered} | null
  for (const [key, s] of venueSubs) {
    if (outOfTime()) { stats.timedOut = true; break; }
    if (stats.venuesChecked >= CHECK_CAPS.venues) { stats.capped = true; break; }
    stats.venuesChecked++;
    const cityKey = `${norm(s.city ?? "")}|${String(s.state ?? "").toUpperCase()}`;
    if (!cityPools.has(cityKey)) {
      const timeout = boundedTimeout();
      const results = timeout > 0
        ? await Promise.all(["songkick", "jambase", "venue"].map(
            async (source) => {
              try {
                const res = await withTimeout(sourceImpl(source,
                  { city: s.city ?? "", state: s.state ?? undefined },
                  { fetchImpl, now, env }), timeout);
                return res.status === "ok" || res.status === "empty" ? res : null;
              } catch { return null; }
            }))
        : [];
      const answered = results.filter(Boolean);
      cityPools.set(cityKey, answered.length
        ? { events: answered.flatMap((r) => r.events),
            incomplete: answered.length < 3 }
        : null);
      if (!answered.length) stats.lookupFailures++;
    }
    const pool = cityPools.get(cityKey);
    if (!pool) { venueEvents.set(key, null); continue; }
    const seenKeys = new Set();
    const events = pool.events.filter((e) => {
      if (!sameVenue(e.venue, s.name)) return false;
      const k = eventKey(e);
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
    venueEvents.set(key, {
      events, sources: null, incompleteSources: [],
      // Empty from an incomplete pool is not proof of no dates.
      degradedEmpty: events.length === 0 && pool.incomplete,
    });
  }

  const centers = new Map();
  const centerFor = async (sub) => {
    const key = `${norm(sub.city ?? "")}|${sub.state ?? ""}`;
    if (!centers.has(key)) {
      let center = null;
      if (sub.city && !outOfTime()) {
        try {
          const res = await withTimeout(geocodeImpl(
            sub.state ? `${sub.city}, ${sub.state}` : sub.city, { fetchImpl }),
            boundedTimeout());
          const p = res?.place ?? (Array.isArray(res) ? res[0] : res);
          if (p && Number.isFinite(p.lat) && Number.isFinite(p.lng))
            center = { lat: p.lat, lng: p.lng };
        } catch { /* exact-city fallback in isNear */ }
      }
      centers.set(key, center);
    }
    return centers.get(key);
  };

  for (const { emailHash, record } of ordered) {
    if (record.status !== "active") continue; // pending handled in phase A
    // One email per subscriber per run: a confirmation sent in
    // phase A defers digest/weekly to the next run.
    if (confirmSentHashes.has(emailHash)) continue;
    if (outOfTime()) { stats.timedOut = true; stats.deferred++; continue; }
    let dirty = false;
    // Suppressed/undeliverable active records get no digest,
    // weekly, or welcome mail (review 2026-12-21); diffing and
    // seeding still run so state stays current if the address
    // is ever fixed by a changed re-subscribe.
    const canEmail = canSend && !record.confirmSuppressedAt &&
      !isUndeliverableEmail(record.email);

    // Near events per subscription from this run's deduped
    // lookups (null = lookup failed/capped: seen untouched,
    // retry tomorrow). Shared by welcome retry, new-date diff,
    // and the weekly reminder — no extra source calls.
    const nearBySub = new Map();
    for (const sub of record.subscriptions ?? []) {
      const found = sub.kind === "artist"
        ? schedules.get(norm(sub.name))
        : venueEvents.get(venueKey(sub));
      if (!found) { nearBySub.set(sub, null); continue; }
      const events = Array.isArray(found) ? found : found.events;
      const center = sub.kind === "artist" ? await centerFor(sub) : null;
      nearBySub.set(sub, {
        events: sub.kind === "artist"
          ? events.filter((e) => isNear(e, sub, center)) : events,
        sources: Array.isArray(found) ? null : found.sources,
        incompleteSources: Array.isArray(found)
          ? [] : found.incompleteSources ?? [],
        degradedEmpty: !Array.isArray(found) && Boolean(found.degradedEmpty),
      });
    }

    // Welcome retry: confirmation-time send could not go out
    // (lookup/send failure). One email per run — a sent welcome
    // defers digest/weekly to the next run. While welcome is
    // still pending, those subs are excluded from the diff so
    // they never seed silently before the welcome lists them.
    const welcomeKeys = new Set(record.welcomePending ?? []);
    if (welcomeKeys.size && canEmail && emailsLeft()) {
      const prefetched = new Map((record.subscriptions ?? [])
        .map((sub) => [subscriptionKey(sub), nearBySub.get(sub) ?? null]));
      const outcome = await sendWelcomeUpdate({
        store, env, emailHash, fetchImpl, now, record, prefetched,
      }).catch(() => "failed");
      if (outcome === "sent") {
        stats.welcome++;
        continue; // sendWelcomeUpdate already saved the record
      }
    }

    const pending = new Map((record.pending ?? []).map((p) => [p.key, p]));
    for (const sub of record.subscriptions ?? []) {
      if (welcomeKeys.has(subscriptionKey(sub))) continue;
      const near = nearBySub.get(sub);
      if (!near || near.degradedEmpty) continue; // no seeding on degraded-empty
      const { seeded, fresh, seen, seededSources } = diffSubscription(
        sub, near.events, today, near.sources, near.incompleteSources);
      if (seeded) { sub.seededAt = nowIso; stats.seeded++; }
      sub.seen = seen;
      sub.seededSources = seededSources;
      dirty = true;
      for (const e of fresh) {
        const item = toItem(sub, e, baseUrl);
        if (!pending.has(item.key)) {
          pending.set(item.key, { ...item, firstSeenAt: nowIso });
          stats.freshItems++;
        }
      }
    }
    // Drop pending items whose date has passed unsent.
    for (const [k, p] of pending) if (p.date < today) pending.delete(k);
    record.pending = [...pending.values()];

    let digestSent = false;
    if (record.pending.length && emailsLeft() && (canEmail || !canSend)) {
      stats.digests++;
      if (canEmail) {
        const unsub = await prepareToken();
        const digest = composeDigest(record.pending, {
          baseUrl, affiliateConfig: affiliateConfigFromEnv(env),
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
        });
        const result = await sendResend(env, record.email, digest, fetchImpl, store);
        if (result.ok) {
          await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
          record.pending = [];
          record.lastEmailedAt = nowIso;
          // A digest counts as this week's reminder: stamp the
          // weekly clock so no second email follows within 7d.
          record.lastWeeklyAt = nowIso;
          stats.sent++;
          digestSent = true;
          dirty = true;
        } // failure: pending kept, token unrotated, retried next run
      } else {
        // Dry-run log: counts + item keys only, no email address.
        await redisCmd(store, ["LPUSH", "encore:updates:dryrun",
          JSON.stringify({ at: nowIso, emailHash, items: record.pending.map((p) => p.key) })],
          fetchImpl).catch(() => {});
        await redisCmd(store, ["LTRIM", "encore:updates:dryrun", "0",
          String(CHECK_CAPS.dryRunLog - 1)], fetchImpl).catch(() => {});
      }
    }
    // Weekly favorites reminder: at most once per 7 days from
    // confirmation (the welcome email covers day 0), listing
    // every favorite's current upcoming dates — honest even
    // when there are none. Never stacked on a digest, a failed
    // digest, or a still-pending welcome; a failed send does
    // not stamp the clock, so tomorrow's run retries.
    const weeklyAnchor = Date.parse(
      record.lastWeeklyAt ?? record.confirmedAt ?? record.createdAt ?? "") || 0;
    const weeklyDue = !weeklyAnchor || now - weeklyAnchor >= WEEKLY_MS;
    if (weeklyDue && canEmail && emailsLeft() && !digestSent &&
        !record.pending.length && !welcomeKeys.size &&
        (record.subscriptions ?? []).length) {
      const lists = [];
      let anyLookupOk = false;
      for (const sub of record.subscriptions ?? []) {
        const near = nearBySub.get(sub);
        if (!near || near.degradedEmpty) continue;
        anyLookupOk = true;
        lists.push(collectUpcoming(sub, near.events, baseUrl, today));
      }
      if (anyLookupOk) {
        const unsub = await prepareToken();
        const message = composeDigest(mergeItems(lists), {
          baseUrl, kind: "weekly", subs: record.subscriptions ?? [],
          affiliateConfig: affiliateConfigFromEnv(env),
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
        });
        const result = await sendResend(env, record.email, message, fetchImpl, store);
        if (result.ok) {
          await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
          record.lastWeeklyAt = nowIso;
          record.lastEmailedAt = nowIso;
          stats.weekly++;
          dirty = true;
        }
      }
    }
    if (dirty) {
      record.updatedAt = nowIso;
      await saveSubscription(store, emailHash, record, fetchImpl);
    }
  }
  return stats;
}

/**
 * Send the double-opt-in confirmation NOW (subscribe route), not
 * just in the daily checker — the UI tells the user to check
 * their email immediately. Cadence gate mirrors the checker's
 * anti-spam rule, tightened for the unauthenticated route: send
 * only if never sent, or the pending set changed since the last
 * send AND >=1h has passed (subscribe rate limits bound it
 * further). Checker remains the retry path on failure.
 * Returns "sent" | "not_due" | "no_pending" | "unconfigured" |
 * "failed" | "suppressed" | "expired". Suppressed (invalid
 * recipient), attempt-capped, and expired pending sets never
 * send from here either; a changed pending set resets all
 * three in subscribe().
 */
export async function sendConfirmationIfDue({
  store, env = {}, email, fetchImpl = fetch, now = Date.now(),
} = {}) {
  if (!cleanSecret(env.RESEND_API_KEY)) return "unconfigured";
  const emailHash = await sha256Hex(email);
  const raw = await redisCmd(store, ["GET", `encore:updates:sub:${emailHash}`], fetchImpl);
  if (!raw) return "no_pending";
  const record = JSON.parse(raw);
  const nowIso = new Date(now).toISOString();
  const preExpireCtok = record.confirmTokenHash;
  if (expirePending(record, now)) {
    await deleteConfirmIndex(store, preExpireCtok, fetchImpl);
    await saveSubscription(store, emailHash, record, fetchImpl);
    return "expired";
  }
  const pendingSubs = pendingSubscriptions(record);
  if (!pendingSubs.length) return "no_pending";
  if (suppressUndeliverable(record, nowIso)) {
    record.updatedAt = nowIso;
    await saveSubscription(store, emailHash, record, fetchImpl);
    return "suppressed";
  }
  if (confirmAttempts(record) >= CONFIRM_MAX_ATTEMPTS) return "not_due";
  let sentAt = Date.parse(record.confirmSentAt ?? "") || 0;
  if (sentAt > now + 300_000) sentAt = 0; // corrupt future stamp
  const changedAt = Date.parse(record.pendingUpdatedAt ?? "") || 0;
  // Explicit re-subscribe is the user asking again (e.g. first
  // confirmation lost/spam): changed pending re-sends after
  // 10 min, unchanged after 1h. Subscribe rate limits (5/hr per
  // email-hash, 10/hr per IP) bound abuse; the old 24h trap made
  // repeat tests silently send nothing.
  const due = !sentAt || now - sentAt >= 3_600_000 ||
    (changedAt > sentAt && now - sentAt >= 600_000);
  if (!due) return "not_due";
  const baseUrl = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
  const confirm = await prepareToken();
  const unsub = await prepareToken();
  const message = composeConfirmation(pendingSubs, {
    confirmUrl: `${baseUrl}/api/saved?updates=confirm&token=${confirm.token}`,
    unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
  });
  const result = await sendResend(env, record.email, message, fetchImpl, store);
  if (!result.ok) {
    // Nothing rotated. Record the failure; 422 validation_error
    // suppresses so neither route nor checker retries it.
    noteConfirmFailure(record, result, nowIso);
    record.updatedAt = nowIso;
    await saveSubscription(store, emailHash, record, fetchImpl);
    return "failed";
  }
  await commitConfirmToken(store, emailHash, record, confirm, fetchImpl);
  await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
  record.confirmAttempts = confirmAttempts(record) + 1;
  record.confirmSentAt = nowIso;
  record.lastEmailedAt = nowIso;
  record.updatedAt = nowIso;
  await saveSubscription(store, emailHash, record, fetchImpl);
  return "sent";
}

const DEFAULT_FROM = "Encore <hello@encoreroo.com>";

// One Resend attempt. Returns {ok, status, errorName} — errorName
// is Resend's machine name only (e.g. validation_error), never the
// recipient or message body, so it is safe to record.
async function resendAttempt(env, to, digest, fetchImpl, from) {
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cleanSecret(env.RESEND_API_KEY)}`,
      "Content-Type": "application/json",
      // Resend rejects requests without a User-Agent (403/1010)
      // before they reach account logs; never rely on runtime UA.
      "User-Agent": "Encore/1.0 (+https://encoreroo.com)",
    },
    body: JSON.stringify({
      from,
      to: [to], subject: stripControlChars(digest.subject), text: digest.text, html: digest.html,
      ...(digest.headers ? { headers: digest.headers } : {}),
    }),
  });
  let errorName = null;
  if (!res.ok) {
    try {
      const body = await res.json();
      if (typeof body?.name === "string")
        errorName = body.name.replace(/[^a-z0-9_]/gi, "").slice(0, 48) || null;
    } catch { /* non-JSON error body: status alone is recorded */ }
  }
  return { ok: res.ok, status: res.status, errorName };
}

async function sendResend(env, to, digest, fetchImpl, store) {
  const customFrom = (env.UPDATES_FROM?.trim() && !env.UPDATES_FROM.includes("is-a.dev"))
    ? env.UPDATES_FROM.trim() : null;
  let result;
  try {
    result = await resendAttempt(env, to, digest, fetchImpl, customFrom ?? DEFAULT_FROM);
    // A stale/malformed UPDATES_FROM must not silently kill all
    // email: one retry from the verified default sender.
    if (!result.ok && customFrom && customFrom !== DEFAULT_FROM) {
      const retry = await resendAttempt(env, to, digest, fetchImpl, DEFAULT_FROM);
      result = { ...retry, retriedDefaultFrom: true, firstStatus: result.status };
    }
  } catch (err) {
    recordApiError(err);
    result = { ok: false, status: 0, errorName: "fetch_failed" };
  }
  if (!result.ok) recordApiError(new Error("resend_rejected"));
  // Diagnostic seam (2026-12-21: sends silently never arrived and
  // Resend showed zero logs): last attempt outcome + daily
  // counters in Redis, aggregate/status only — no address, no
  // subject, no body. Readable in Upstash / admin-stats.
  if (store) {
    const day = phoenixDay();
    const diag = {
      at: new Date().toISOString(), ok: result.ok,
      status: result.status, errorName: result.errorName,
      retriedDefaultFrom: Boolean(result.retriedDefaultFrom),
      ...(result.firstStatus ? { firstStatus: result.firstStatus } : {}),
      fromCustom: Boolean(customFrom),
    };
    await redisCmd(store, ["SET", "encore:updates:last-send",
      JSON.stringify(diag)], fetchImpl).catch(() => {});
    await redisCmd(store, ["HINCRBY", `encore:stats:${day}`,
      result.ok ? "email_sent" : "email_failed", "1"], fetchImpl).catch(() => {});
    if (!result.ok)
      await redisCmd(store, ["HINCRBY", `encore:stats:${day}`,
        `email_failed_${result.status || "fetch"}`, "1"], fetchImpl).catch(() => {});
  }
  // Full result, not just ok: confirmation callers need the
  // status/errorName to suppress permanently-invalid
  // recipients (422 validation_error) instead of retrying
  // them every run forever.
  return result;
}

/** Cron auth: CRON_SECRET must be configured AND match
 *  (constant-time compare; length folded into the diff). */
export function cronAuthorized(request, env) {
  const secret = env?.CRON_SECRET;
  if (!secret) return { ok: false, reason: "cron_unconfigured" };
  const auth = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const enc = new TextEncoder();
  const a = enc.encode(auth), b = enc.encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0
    ? { ok: true } : { ok: false, reason: "unauthorized" };
}

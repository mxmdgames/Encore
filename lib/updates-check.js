// Daily email-updates checker (2026-12-15).
//
// Cron (vercel.json, once daily) -> GET /api/saved?updates=check
// with Authorization: Bearer $CRON_SECRET (Vercel sends this when
// the env var exists). No secret configured = endpoint refuses:
// the checker is never publicly triggerable.
//
// Rules (Kim-approved): check ONLY artists/venues someone
// subscribed to; one schedule lookup per distinct artist per run
// (deduped across subscribers, sequential with jitter so Songkick
// never sees a burst); email ONLY when a NEW date appears near the
// subscriber's city. First run per subscription seeds seen-dates
// silently — only future announcements trigger. One digest per
// subscriber per run max; re-running the same day is idempotent
// (seen-dates + pending keys dedupe).
//
// Sending: RESEND_API_KEY present -> Resend API, pending->active,
// unsubscribe token rotated into the email (hashes only at rest).
// Absent (domain encore.is-a.dev still merging) -> dry-run: would-
// send items accumulate in record.pending (never marked notified,
// never dropped) and a capped dry-run log in Redis; when sending
// activates, still-future pending items go out once.

import {
  listSubscriptions, redisCmd, rotateToken, saveSubscription,
} from "./updates.js";
import { getArtistSchedule, getSourceEvents, norm } from "./zz-source-adapters.js";
import { geocode } from "./geo.js";
import { haversineMiles, membershipKey } from "./membership.js";

export const CHECK_CAPS = {
  artists: 100, venues: 50, emails: 200, dryRunLog: 50, seenPerSub: 300,
};
const CLUB_MILES = 50, FESTIVAL_MILES = 100;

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
export function diffSubscription(sub, nearEvents, today) {
  const seen = new Set(sub.seen ?? []);
  const seeded = !sub.seededAt;
  const fresh = [];
  for (const e of nearEvents) {
    const key = eventKey(e);
    if (!seen.has(key) && !seeded && e.date >= today) fresh.push(e);
    seen.add(key);
  }
  // Prune past dates so seen stays bounded.
  const kept = [...seen].filter((k) => k.slice(0, 10) >= today)
    .slice(-CHECK_CAPS.seenPerSub);
  return { seeded, fresh, seen: kept };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const fmtDate = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d) ? iso
    : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

/** Digest email {subject, text, html} for one subscriber. */
export function composeDigest(items, { baseUrl, unsubscribeUrl }) {
  const lines = items.map((it) => {
    const where = [it.venue, it.city, it.state].filter(Boolean).join(", ");
    return { ...it, where, when: fmtDate(it.date) };
  });
  const subject = items.length === 1
    ? `${items[0].label} — new date near ${items[0].nearCity}`
    : `${items.length} new dates near you on Encore`;
  const text = [
    "New shows from your Encore hearts:", "",
    ...lines.flatMap((l) => [
      `${l.label} — ${l.when}${l.time ? ` ${l.time}` : ""}`,
      `  ${l.where}`,
      ...(l.url ? [`  Tickets: ${l.url}`] : []),
      `  Encore: ${l.shareUrl}`, "",
    ]),
    "You only get this when a new date appears. No spam.",
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");
  const html = `<div style="background:#121212;color:#fff;font-family:system-ui,sans-serif;padding:24px">` +
    `<h1 style="font-size:20px">New shows from your Encore hearts</h1>` +
    lines.map((l) =>
      `<p style="margin:16px 0"><strong>${esc(l.label)}</strong><br>${esc(l.when)}${l.time ? ` ${esc(l.time)}` : ""}<br>${esc(l.where)}<br>` +
      (l.url ? `<a href="${esc(l.url)}" style="color:#1db954">Tickets</a> · ` : "") +
      `<a href="${esc(l.shareUrl)}" style="color:#1db954">View on Encore</a></p>`).join("") +
    `<p style="color:#b3b3b3;font-size:13px">You only get this when a new date appears. No spam.<br>` +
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
  label: sub.kind === "artist" ? sub.name : `${e.artist || e.name} at ${sub.name}`,
  date: e.date, time: e.time ?? null, venue: e.venue ?? null,
  city: e.city ?? null, state: e.state ?? null,
  url: typeof e.url === "string" && e.url.startsWith("https://") ? e.url : null,
  nearCity: sub.city ?? e.city ?? "you",
  shareUrl: shareUrlFor(baseUrl, sub),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run one check. Deps injectable for tests. Returns counts only —
 * never emails or addresses.
 */
export async function runUpdatesCheck({
  store, env = {}, fetchImpl = fetch, now = Date.now(),
  scheduleImpl = getArtistSchedule, sourceImpl = getSourceEvents,
  geocodeImpl = geocode, sleepImpl = sleep, randomImpl = Math.random,
} = {}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const nowIso = new Date(now).toISOString();
  const baseUrl = (env.UPDATES_BASE_URL || "https://encore-fawn-xi.vercel.app").replace(/\/$/, "");
  const canSend = Boolean(env.RESEND_API_KEY);
  const stats = {
    subscribers: 0, artistsChecked: 0, venuesChecked: 0,
    seeded: 0, freshItems: 0, digests: 0, sent: 0, dryRun: !canSend,
    lookupFailures: 0, capped: false,
  };
  const records = await listSubscriptions(store, fetchImpl);
  stats.subscribers = records.length;
  if (!records.length) return stats;

  // Dedupe lookups: distinct artists, distinct venue+city, city centers.
  const artistNames = new Map(); // norm -> display name
  const venueSubs = new Map(); // norm venue|city -> sub sample
  for (const { record } of records)
    for (const s of record.subscriptions ?? []) {
      if (s.kind === "artist") artistNames.set(norm(s.name), s.name);
      else if (s.kind === "venue")
        venueSubs.set(`${norm(s.name)}|${norm(s.city ?? "")}`, s);
    }

  const schedules = new Map(); // norm artist -> events[] | null (failed)
  let first = true;
  for (const [key, name] of artistNames) {
    if (stats.artistsChecked >= CHECK_CAPS.artists) { stats.capped = true; break; }
    if (!first) await sleepImpl(250 + randomImpl() * 500); // jitter, no bursts
    first = false;
    stats.artistsChecked++;
    try {
      const res = await scheduleImpl(name, { fetchImpl, now });
      // ambiguous/no_exact/down: cannot attribute dates honestly.
      schedules.set(key, res.status === "ok" || res.status === "empty" ? res.events : null);
      if (schedules.get(key) === null) stats.lookupFailures++;
    } catch { schedules.set(key, null); stats.lookupFailures++; }
  }

  const venueEvents = new Map(); // venue key -> events[] | null
  for (const [key, s] of venueSubs) {
    if (stats.venuesChecked >= CHECK_CAPS.venues) { stats.capped = true; break; }
    stats.venuesChecked++;
    try {
      const pools = [];
      for (const source of ["songkick", "jambase"]) {
        const res = await sourceImpl(source,
          { city: s.city ?? "", state: s.state ?? undefined },
          { fetchImpl, now, env });
        if (res.status === "ok" || res.status === "empty") pools.push(...res.events);
      }
      const seenKeys = new Set();
      venueEvents.set(key, pools.filter((e) => {
        if (norm(e.venue) !== norm(s.name)) return false;
        const k = eventKey(e);
        if (seenKeys.has(k)) return false;
        seenKeys.add(k);
        return true;
      }));
    } catch { venueEvents.set(key, null); stats.lookupFailures++; }
  }

  const centers = new Map();
  const centerFor = async (sub) => {
    const key = `${norm(sub.city ?? "")}|${sub.state ?? ""}`;
    if (!centers.has(key)) {
      let center = null;
      if (sub.city) {
        try {
          const res = await geocodeImpl(
            sub.state ? `${sub.city}, ${sub.state}` : sub.city, { fetchImpl });
          const p = res?.place ?? (Array.isArray(res) ? res[0] : res);
          if (p && Number.isFinite(p.lat) && Number.isFinite(p.lng))
            center = { lat: p.lat, lng: p.lng };
        } catch { /* exact-city fallback in isNear */ }
      }
      centers.set(key, center);
    }
    return centers.get(key);
  };

  for (const { emailHash, record } of records) {
    let dirty = false;
    const pending = new Map((record.pending ?? []).map((p) => [p.key, p]));
    for (const sub of record.subscriptions ?? []) {
      const events = sub.kind === "artist"
        ? schedules.get(norm(sub.name))
        : venueEvents.get(`${norm(sub.name)}|${norm(sub.city ?? "")}`);
      if (!events) continue; // lookup failed/capped: seen untouched, retry tomorrow
      const center = sub.kind === "artist" ? await centerFor(sub) : null;
      const near = sub.kind === "artist"
        ? events.filter((e) => isNear(e, sub, center)) : events;
      const { seeded, fresh, seen } = diffSubscription(sub, near, today);
      if (seeded) { sub.seededAt = nowIso; stats.seeded++; }
      sub.seen = seen;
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

    if (record.pending.length && stats.digests < CHECK_CAPS.emails) {
      stats.digests++;
      if (canSend) {
        const token = await rotateToken(store, emailHash, record, fetchImpl);
        const digest = composeDigest(record.pending, {
          baseUrl,
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${token}`,
        });
        const ok = await sendResend(env, record.email, digest, fetchImpl);
        if (ok) {
          record.pending = [];
          record.status = "active";
          record.lastEmailedAt = nowIso;
          stats.sent++;
        } // failure: pending kept, retried next run, never marked notified
        dirty = true;
      } else {
        // Dry-run log: counts + item keys only, no email address.
        await redisCmd(store, ["LPUSH", "encore:updates:dryrun",
          JSON.stringify({ at: nowIso, emailHash, items: record.pending.map((p) => p.key) })],
          fetchImpl).catch(() => {});
        await redisCmd(store, ["LTRIM", "encore:updates:dryrun", "0",
          String(CHECK_CAPS.dryRunLog - 1)], fetchImpl).catch(() => {});
      }
    }
    if (dirty) {
      record.updatedAt = nowIso;
      await saveSubscription(store, emailHash, record, fetchImpl);
    }
  }
  return stats;
}

async function sendResend(env, to, digest, fetchImpl) {
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.UPDATES_FROM || "Encore <hello@encore.is-a.dev>",
        to: [to], subject: digest.subject, text: digest.text, html: digest.html,
      }),
    });
    return res.ok;
  } catch { return false; }
}

/** Cron auth: CRON_SECRET must be configured AND match. */
export function cronAuthorized(request, env) {
  const secret = env?.CRON_SECRET;
  if (!secret) return { ok: false, reason: "cron_unconfigured" };
  const auth = request.headers.get("authorization") ?? "";
  return auth === `Bearer ${secret}`
    ? { ok: true } : { ok: false, reason: "unauthorized" };
}
